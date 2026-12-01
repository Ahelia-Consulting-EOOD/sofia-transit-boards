// The dynamic view: vehicles on the map, the live departure board of a
// surface stop, the metro platform screens and the notice cards, all from
// GTFS Realtime feeds. The city feeds (vehicle positions, trip updates,
// alerts) come from gtfs.sofiatraffic.bg or from the bundled sample; the metro
// feeds are generated in the browser from the timetable for now()
// (metro-rt.js), and the metro screens read only that feed. The rules are
// documented in docs/architecture.md, section „Динамичен изглед“.
//
// Query parameters: ?rt=live|sample chooses the city feeds (see
// rt/sources.js); ?now= sets the moment (clock.js); ?alerts opens the list
// of all notices.

import { registerBoard } from './boards.js';
import { getState, subscribe } from './state.js';
import { now, nowOverride } from './clock.js';
import { whenMap } from './map.js';
import { decodeFeed } from './gtfs-rt.js';
import { buildFeeds } from './metro-rt.js';
import { indexCore, linesAt, selectionStopIds, surfaceConnections, feedExpired } from './schedule.js';
import { expiredText } from './validity.js';
import { createStore } from './data.js';
import { rtMode, feedUrl, createSource, protobufLoader, sourceStatus, REFRESH_MS } from './rt/sources.js';
import { liveDepartures, scheduledDepartures, mergeDepartures, firstDepartures, MAX_ROWS, HORIZON_S } from './rt/surface.js';
import { stationScreens, screenModels } from './rt/metro-screens.js';
import { activeAlerts, mergeAlerts, alertCardModel, alertsForSelection, tickerText } from './rt/alerts.js';
import { vehicleItems, cityTrack, metroTrack } from './rt/vehicles.js';
import { createClockSkew } from './rt/motion.js';
import { createVehicleLayer } from './rt/vehicle-layer.js';
import { h, fit, ageText, dayHm, hm, departureBoard, metroScreen, noticeCard, cardDetails } from './rt/render.js';

const hasDom = typeof document !== 'undefined';
const search = hasDom ? location.search : '';
const MODE = rtMode(search, nowOverride);
const store = createStore();
const LABEL = { vehicles: 'Превозни средства', trips: 'Пристигания', alerts: 'Съобщения', metro: 'Метро (изчислено)' };

// ---------------------------------------------------------------- hub

let hub = null;
/** The sources and shared data, created on first use. */
function getHub() {
  if (hub) return hub;
  const city = {};
  for (const key of ['vehicles', 'trips', 'alerts']) {
    city[key] = createSource({ load: protobufLoader(feedUrl(MODE, key), decodeFeed), intervalMs: MODE === 'live' ? REFRESH_MS[key] : 0 });
  }
  const metroData = Promise.all([store.core(), store.services(), store.metro()]).then(([core, services, metro]) => ({ core, services, metro }));
  const metro = createSource({
    intervalMs: REFRESH_MS.metro,
    clock: now,
    load: async () => {
      const f = buildFeeds(await metroData, now());
      const tu = decodeFeed(f.tripUpdates);
      return { header: tu.header, tu, vp: decodeFeed(f.vehiclePositions) };
    },
  });
  hub = { ...city, metro, sources: { ...city, metro } };
  return hub;
}

function setRunning(on) {
  if (!hub && !on) return;
  for (const s of Object.values(getHub().sources)) on ? s.start() : s.stop();
}

/** Reference instant for the city feeds, in epoch seconds: the capture moment of a sample, the real present for the live feeds. */
function cityRefS(feed) {
  if (MODE === 'sample' && feed?.header?.timestamp) return Number(feed.header.timestamp);
  return Math.floor(Date.now() / 1000);
}

/** One line about a city source for a board footer. */
function sourceNote(key) {
  const s = getHub()[key].state;
  const st = sourceStatus(s, Date.now(), { mode: MODE });
  const ts = s.feed?.header?.timestamp;
  if (!s.feed) return st.level === 'error' ? `${LABEL[key]}: емисията не отговаря (${st.error}).` : `${LABEL[key]}: зареждане…`;
  const when = MODE === 'sample' ? `запис от ${dayHm(Number(ts))}` : `емисия на живо, данни ${ageText(st.ageS)}`;
  const err = st.level === 'error' ? ` Последното обновяване не успя (${st.error}); показани са последните получени данни.` : '';
  const stale = st.level === 'stale' ? ' Данните са остарели.' : '';
  return `${LABEL[key]}: ${when}.${stale}${err}`;
}

/**
 * Runs draw() now and after every update of the given sources and every
 * `everyMs`, until the slot leaves the page.
 */
function live(slot, keys, draw, everyMs = 0) {
  const offs = [];
  let timer = null;
  const stop = () => { offs.forEach((f) => f()); if (timer) clearInterval(timer); };
  const run = () => {
    if (!slot.isConnected) { stop(); return; }
    try { draw(); } catch (err) { console.error(err); slot.replaceChildren(h('p.muted', 'Таблото не можа да се покаже.')); }
  };
  for (const k of keys) offs.push(getHub()[k].subscribe(run));
  if (everyMs) timer = setInterval(run, everyMs);
  run();
}

// ---------------------------------------------------------------- boards

registerBoard('rt-departures', {
  label: 'Заминавания в реално време',
  views: ['dynamic'],
  applies: (ctx) => ctx.sel.kind === 'stop',
  async render(slot, ctx) {
    slot.append(h('p.muted', 'Зареждане…'));
    const [core, services] = await Promise.all([store.core(), store.services()]);
    const ids = selectionStopIds(core, 'stop', ctx.sel.id);
    const stops = ids.map((id) => indexCore(core).stops.get(id));
    const lines = linesAt(core, ids);
    const [routeFiles, stopFiles] = await Promise.all([
      Promise.all(lines.map(async (r) => [r.id, await store.route(r.id)])).then(Object.fromEntries),
      Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) }))),
    ]);
    const stop = { name: stops[0].name, nameEn: stops[0].nameEn, code: ctx.sel.id };
    if (!lines.length) {
      // A pole without lines is not on the map; it can only be reached by typing its code into the address.
      slot.replaceChildren(h('p.muted', 'През тази спирка не минава нито една линия.'));
      return;
    }
    if (stopFiles.every((f) => !f.file)) {
      // The last stop of all its lines: no trip leaves from here (see „Крайна спирка“ above the board).
      slot.replaceChildren(h('p.muted', 'Спирката е последна за линиите си и от нея не тръгват курсове. Заминаванията са на спирките, от които линиите тръгват.'));
      return;
    }
    live(slot, ['trips'], () => {
      // After the end of the feed the timetable has no trips and the live trip
      // ids no longer match it, so the board says that plainly instead of
      // showing an empty board.
      if (feedExpired(core, now())) { slot.replaceChildren(h('p.rt-expired', expiredText(core.feed))); return; }
      const feed = getHub().trips.state.feed;
      // With ?now= the board is for that moment: a sample captured at another
      // time then contributes no live rows (liveDepartures keeps only trips
      // within the hour after refS) and the rows come from the timetable.
      const refS = nowOverride !== null ? Math.floor(now() / 1000) : cityRefS(feed);
      const frozen = MODE === 'sample' && nowOverride === null;
      const liveRows = feed ? liveDepartures(feed, core, ids, refS, { routes: routeFiles }) : [];
      const sched = scheduledDepartures(core, services, stopFiles, refS, { routes: routeFiles });
      const rows = mergeDepartures(liveRows, sched);
      const first = rows.length ? [] : firstDepartures(core, services, stopFiles, refS, { routes: routeFiles }).slice(0, MAX_ROWS);
      const board = departureBoard({ stop, rows, refS, frozen, first });
      const notes = [sourceNote('trips')];
      if (!feed) notes.push('Докато няма данни в реално време, таблото показва разписанието.');
      if (frozen) notes.push('Минутите са спрямо момента на записа.');
      if (MODE === 'sample' && !frozen && feed && Math.abs(cityRefS(feed) - refS) > HORIZON_S) notes.push('Записът не е от зададения момент, затова редовете са по разписание.');
      if (!rows.length && !first.length) notes.push('Разписанието няма курсове от тази спирка в следващите дни.');
      slot.replaceChildren(board, h('p.rt-source', notes.join(' ')));
    }, 15000);
  },
});

registerBoard('rt-metro', {
  label: 'Екрани на перона',
  views: ['dynamic'],
  applies: (ctx) => ctx.sel.kind === 'station',
  async render(slot, ctx) {
    slot.append(h('p.muted', 'Зареждане…'));
    const [core, connect] = await Promise.all([store.core(), store.connect()]);
    const metroIds = core.routes.filter((r) => r.type === 'metro').map((r) => r.id);
    const metroRoutes = Object.fromEntries(await Promise.all(metroIds.map(async (id) => [id, await store.route(id)])));
    const screens = stationScreens(core, metroRoutes, ctx.sel.id);
    const sc = surfaceConnections(core, connect, ctx.sel.id);
    const aroundStops = sc?.stops.map((x) => x.stop.id) ?? [];
    const aroundRoutes = [...new Set(sc?.stops.flatMap((x) => x.lines.map((r) => r.id)) ?? [])];
    const ix = indexCore(core);
    live(slot, ['metro', 'alerts'], () => {
      const m = getHub().metro.state;
      const nowMs = now();
      const tu = m.feed?.tu ?? null;
      const models = screenModels(screens, tu, core, nowMs);
      const al = getHub().alerts.state.feed;
      const ticker = al ? tickerText(alertsForSelection(mergeAlerts(activeAlerts(al, cityRefS(al)).filter((x) => x.current)), core, aroundStops, aroundRoutes), core) : null;
      const out = [];
      if (feedExpired(core, nowMs)) out.push(h('p.rt-expired', expiredText(core.feed)));
      for (const model of models) {
        const platform = ix.stops.get(model.platformId);
        out.push(h('figure.rt-screen',
          h('figcaption', `Перон ${platform?.code || model.platformId} · към ${model.next.bg}`),
          fit(metroScreen(model, ticker), slot)));
      }
      if (!models.length) out.push(h('p.muted', 'Станцията няма перон с влакове в емисията.'));
      const age = m.feed ? `изчислен за ${hm(Number(m.feed.header.timestamp))}` : (m.error ? `грешка: ${m.error}` : 'изчисляване…');
      out.push(h('p.rt-source', `Метро: поток GTFS Realtime, изчислен в браузъра от разписанието (${age}); екраните четат само него.${ticker ? ' Лентата отдолу е от съобщенията за наземните линии около станцията.' : ''}`));
      slot.replaceChildren(...out);
    });
  },
});

let cardLang = 'bg';
registerBoard('rt-alerts', {
  label: 'Съобщения',
  views: ['dynamic'],
  async render(slot, ctx) {
    slot.append(h('p.muted', 'Зареждане…'));
    const [core, connect] = await Promise.all([store.core(), store.connect()]);
    let stopIds, routeIds;
    if (ctx.sel.kind === 'station') {
      const sc = surfaceConnections(core, connect, ctx.sel.id);
      stopIds = [...selectionStopIds(core, 'station', ctx.sel.id), ...(sc?.stops.map((x) => x.stop.id) ?? [])];
      routeIds = [...new Set([...linesAt(core, selectionStopIds(core, 'station', ctx.sel.id)).map((r) => r.id), ...(sc?.stops.flatMap((x) => x.lines.map((r) => r.id)) ?? [])])];
    } else {
      stopIds = selectionStopIds(core, 'stop', ctx.sel.id);
      routeIds = linesAt(core, stopIds).map((r) => r.id);
    }
    live(slot, ['alerts'], () => {
      const feed = getHub().alerts.state.feed;
      const head = h('div.rt-cards-head',
        h('h3', ctx.sel.kind === 'station' ? 'Съобщения за линиите около станцията' : 'Съобщения за линиите на спирката'),
        langSwitch());
      if (!feed) { slot.replaceChildren(head, h('p.rt-source', sourceNote('alerts'))); return; }
      const merged = alertsForSelection(mergeAlerts(activeAlerts(feed, cityRefS(feed))), core, stopIds, routeIds);
      const cards = merged.map((m) => cardBlock(alertCardModel(m, core, cardLang), slot));
      if (!cards.length) cards.push(h('p.muted', 'В емисията няма съобщения за тези линии.'));
      slot.replaceChildren(head, ...cards, h('p.rt-source', sourceNote('alerts')));
    });
  },
});

// The language switch of the cards: one choice for all cards on the page.
function langSwitch() {
  const b = (lang, label) => h(`button.rt-lang${cardLang === lang ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(cardLang === lang), onclick: () => setCardLang(lang) }, label);
  return h('span.rt-langs', b('bg', 'БГ'), b('en', 'EN'));
}
function setCardLang(lang) {
  if (cardLang === lang) return;
  cardLang = lang;
  getHub().alerts.notify(); // every alerts board and the drawer draw again
}

function cardBlock(model, host) {
  return h('figure.rt-card', fit(noticeCard(model), host), cardDetails(model));
}

// ---------------------------------------------------------------- map control and drawer

function statusControl(map) {
  // A <details> that starts closed on a phone, where the open box would
  // cover most of the map strip above the bottom sheet.
  const narrow = matchMedia('(max-width: 800px)').matches;
  const box = h('details.rt-status.dynamic-only', { open: !narrow });
  const summary = h('summary.rt-sum');
  const rows = h('ul');
  const switchHref = () => {
    const u = new URL(location.href);
    u.searchParams.set('rt', MODE === 'live' ? 'sample' : 'live');
    return u.pathname + u.search + u.hash;
  };
  const modeLine = h('p.rt-mode');
  const allBtn = h('button.rt-all', { type: 'button', onclick: () => openDrawer(true) }, 'Всички съобщения');
  box.append(summary, modeLine, rows, allBtn);
  L.DomEvent.disableClickPropagation(box);
  L.DomEvent.disableScrollPropagation(box);
  const Ctl = L.Control.extend({ onAdd: () => box });
  new Ctl({ position: 'topright' }).addTo(map);

  const draw = () => {
    const hb = getHub();
    rows.replaceChildren(...Object.entries(hb.sources).map(([key, s]) => {
      const isMetro = key === 'metro';
      const st = sourceStatus(s.state, isMetro ? now() : Date.now(), { mode: isMetro ? 'live' : MODE });
      const ts = s.state.feed?.header?.timestamp;
      let text;
      if (st.level === 'loading') text = 'зареждане…';
      else if (!s.state.feed) text = 'няма връзка';
      else if (isMetro) text = hm(Number(ts));
      else if (MODE === 'sample') text = hm(Number(ts));
      else text = ageText(st.ageS);
      const n = isMetro ? (s.state.feed?.vp?.entity?.length ?? 0) : (s.state.feed?.entity?.length ?? 0);
      return h(`li.${st.level}`, { title: st.error ?? '' },
        h('i.dot'), h('span.k', LABEL[key]), h('span.v', s.state.feed ? `${n} · ${text}` : text),
        st.level === 'error' && s.state.feed ? h('span.err', '· грешка') : null);
    }));
    const capture = hb.trips.state.feed?.header?.timestamp ?? hb.vehicles.state.feed?.header?.timestamp;
    summary.replaceChildren(h('b', MODE === 'live' ? 'Емисии на живо' : `Запис на емисиите${capture ? ' от ' + dayHm(Number(capture)) : ''}`));
    modeLine.replaceChildren(h('a', { href: switchHref() }, MODE === 'live' ? 'Покажи записа' : 'Покажи живите данни'));
    const al = hb.alerts.state.feed;
    const n = al ? mergeAlerts(activeAlerts(al, cityRefS(al))).length : 0;
    allBtn.textContent = `Всички съобщения (${n})`;
  };
  for (const s of Object.values(getHub().sources)) s.subscribe(draw);
  setInterval(draw, 5000);
  draw();
}

let drawer = null;
function openDrawer(open) {
  if (!drawer) {
    drawer = h('aside.rt-drawer.dynamic-only', { 'aria-label': 'Всички съобщения' });
    document.body.append(drawer);
    getHub().alerts.subscribe(drawDrawer);
  }
  drawer.hidden = !open;
  if (open) drawDrawer();
}
async function drawDrawer() {
  if (!drawer || drawer.hidden) return;
  const core = await store.core();
  const feed = getHub().alerts.state.feed;
  const close = h('button.close', { type: 'button', 'aria-label': 'Затвори', onclick: () => openDrawer(false) }, '×');
  const head = h('header.rt-drawer-head', h('h2', 'Всички съобщения'), langSwitch(), close);
  if (!feed) { drawer.replaceChildren(head, h('p.rt-source', sourceNote('alerts'))); return; }
  const merged = mergeAlerts(activeAlerts(feed, cityRefS(feed)));
  merged.sort((a, b) => (b.current - a.current) || (a.period.start ?? 0) - (b.period.start ?? 0));
  const list = h('div.rt-drawer-list');
  for (const m of merged) list.append(cardBlock(alertCardModel(m, core, cardLang), list));
  drawer.replaceChildren(head,
    h('p.rt-source', `${merged.length} съобщения (${feed.entity?.length ?? 0} записа в емисията; записите с еднакъв текст са обединени). ${sourceNote('alerts')}`),
    list);
  requestAnimationFrame(() => { for (const f of list.querySelectorAll('.rt-fit')) refit(f, list); });
}
function refit(wrap, host) {
  const k = Math.min(1, (host.clientWidth || 440) / (826 * 4 / 3));
  wrap.style.setProperty('--k', k.toFixed(4));
  wrap.style.width = `${826 * 4 / 3 * k}px`;
  wrap.style.height = `${544 * 4 / 3 * k}px`;
}

// ---------------------------------------------------------------- start

if (hasDom) {
  whenMap(async ({ map }) => {
    const hb = getHub();
    const core = await store.core();
    const ix = indexCore(core);
    // The vehicles move continuously between the reports of the feeds (see
    // rt/motion.js): along the shape of the trip when its route file is loaded.
    // The city feed's clock may differ from the browser's; its offset is
    // estimated from the feed headers.
    const skew = createClockSkew();
    const clock = (src) => src === 'metro' ? now() / 1000 : (MODE === 'sample' ? cityRefS(hb.vehicles.state.feed) : Date.now() / 1000 + skew.value);
    const layer = createVehicleLayer(map, { clock });
    globalThis.rtVehicleLayer = layer; // for checks in the browser console (docs/architecture.md, „Проверка“)
    const stopName = (id) => ix.stops.get(id)?.name ?? null;
    const routeFiles = new Map();
    const needRoute = (id) => {
      if (!id || routeFiles.has(id) || !ix.routes.has(id)) return;
      routeFiles.set(id, null);
      store.route(id).then((f) => routeFiles.set(id, f), () => {});
    };
    let metroData = null;
    store.metro().then((m) => { metroData = m; }, () => {});
    const drawVehicles = () => {
      const city = vehicleItems(hb.vehicles.state.feed, core, { src: 'city' });
      for (const it of city) { needRoute(it.routeId); it.track = cityTrack(core, routeFiles.get(it.routeId), it.tripId); }
      const metro = vehicleItems(hb.metro.state.feed?.vp, core, { src: 'metro' });
      if (metroData) for (const it of metro) it.track = metroTrack(core, metroData, it.tripId);
      layer.update([...city, ...metro], { stopName });
    };
    hb.vehicles.subscribe((st) => { if (MODE === 'live' && st.feed && !st.error) skew.add(Number(st.feed.header?.timestamp), st.loadedAt); drawVehicles(); });
    hb.metro.subscribe(drawVehicles);
    statusControl(map);

    // The lines in focus: those at the selected stop, or at a station its
    // metro lines and the surface lines of the stops around it; the other
    // vehicles are dimmed.
    const apply = async (s) => {
      const dyn = s.view === 'dynamic';
      setRunning(dyn);
      layer.setVisible(dyn);
      if (!dyn && drawer) drawer.hidden = true;
      if (!s.sel) { layer.setFocus(null); return; }
      const ids = selectionStopIds(core, s.sel.kind, s.sel.id);
      const focus = linesAt(core, ids).map((r) => r.id);
      if (s.sel.kind === 'station') {
        const sc = surfaceConnections(core, await store.connect(), s.sel.id);
        for (const st of sc?.stops ?? []) for (const r of st.lines) if (!focus.includes(r.id)) focus.push(r.id);
      }
      if (getState().sel?.id === s.sel.id) layer.setFocus(focus);
    };
    subscribe((s, prev) => { if (s.view !== prev.view || s.sel?.id !== prev.sel?.id) apply(s); });
    apply(getState());
    if (new URLSearchParams(location.search).has('alerts') && getState().view === 'dynamic') openDrawer(true);
  });
}
