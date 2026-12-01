// The site shell: header (view switch, day selector, search), map and side
// panel. State lives in the URL hash (state.js); the boards render into #boards
// through boards.js.

import { createStore, timetable } from './data.js';
import { now, nowOverride, openedMoment } from './clock.js';
import { initState, getState, setState, subscribe } from './state.js';
import { indexCore, localDate, selectableDates, feedExpired, resolveDate, dayType, weekday, linesAt, metroConnections, surfaceConnections, selectionStopIds, endingLines } from './schedule.js';
import { createMap, selectionRoutes } from './map.js';
import { buildSearchIndex, search } from './search.js';
import { renderBoards } from './boards.js';
import { validityText, expiredText, expiredValidityText, horizonText, rejectedDateText } from './validity.js';
import './boards-static.js';
import './boards-dynamic.js';

const $ = (sel) => document.querySelector(sel);
const WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const DAY_TYPE = { work: 'Работен ден', rest: 'Почивен ден' };
const fmtDate = (d) => `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function lineChip(r) {
  const c = el('span', `chip t-${r.type}${r.night ? ' night' : ''}`, r.short);
  c.style.setProperty('--c', '#' + r.color);
  c.style.setProperty('--tc', '#' + r.text);
  c.title = `${r.long}`;
  return c;
}

export const store = createStore();

async function main() {
  const [core, future, connect0] = await Promise.all([store.core(), store.future().catch(() => null), store.connect()]);
  const futurePosters = connect0.future ?? {};
  const ix = indexCore(core);
  const metroIds = core.routes.filter((r) => r.type === 'metro').map((r) => r.id);
  const metroRoutes = Object.fromEntries(await Promise.all(metroIds.map(async (id) => [id, await store.route(id)])));

  // The selector's dates and the expiry of the feed are computed at the moment
  // the page is opened (with ?now= at that moment), never at build time. A
  // page left open past the end of the feed switches to the expired state
  // (markExpired below), so the header never says valid over expired boards.
  const dates = selectableDates(core, openedMoment());
  const dateSet = new Set(dates);
  let expired = feedExpired(core, openedMoment());
  // A date in the address that the selector does not offer (past, beyond the
  // horizon, outside the feed or not a date) is replaced by the first offered
  // date, and the note next to the selector says so until another date is
  // chosen, in the selector or in the address.
  let rejected = null;
  const single = document.documentElement.classList.contains('single-board');

  const validSel = (sel) => {
    if (!sel) return null;
    if (sel.kind === 'station') return ix.stations.has(sel.id) ? sel : null;
    if (sel.kind === 'future') return Object.hasOwn(futurePosters, sel.id) ? sel : null;
    return ix.poles.has(sel.id) ? sel : null;
  };
  initState((s) => {
    const r = resolveDate(s.date, dates);
    if (r.rejected) rejected = r.rejected;
    else if (s.date && s.date !== getState().date) rejected = null;
    return { view: s.view, date: r.date, sel: validSel(s.sel) };
  });

  // ---------------------------------------------------------------- notice and validity
  const validityEl = $('#validity');
  const showExpiry = () => {
    validityEl.textContent = expired ? expiredValidityText(core.feed) : validityText(core.feed);
    validityEl.classList.toggle('expired', expired);
    document.body.classList.toggle('feed-expired', expired);
  };
  showExpiry();

  // ---------------------------------------------------------------- header
  const viewBtns = document.querySelectorAll('[data-view-btn]');
  for (const b of viewBtns) b.addEventListener('click', () => setState({ view: b.dataset.viewBtn }));

  const dateSel = $('#date');
  if (!dates.length) {
    dateSel.append(new Option(expired ? 'Разписанието е изтекло' : 'Няма валидно разписание', ''));
    dateSel.disabled = true;
  }
  const dayNote = $('#day-note');
  const showDayNote = () => {
    const shown = getState().date;
    dayNote.textContent = expired ? 'Няма дни за избор, защото разписанието е изтекло.'
      : rejected ? rejectedDateText(rejected, shown) : horizonText();
    dayNote.classList.toggle('warn', expired || !!rejected);
  };
  const today = localToday();
  for (const d of dates) {
    const label = `${d === today ? 'Днес, ' : ''}${WEEKDAYS[weekday(d)]} ${fmtDate(d)} · ${dayType(core, d) === 'rest' ? 'почивен' : 'работен'}`;
    dateSel.append(new Option(label, d));
  }
  dateSel.addEventListener('change', () => { rejected = null; setState({ date: dateSel.value }); showDayNote(); });
  showDayNote();
  // A date typed into the address that is replaced by the date already shown
  // changes no state, so no listener runs; the note must still say so.
  addEventListener('hashchange', () => showDayNote());

  function localToday() {
    return localDate(openedMoment());
  }

  if (nowOverride !== null) {
    const b = $('#sim');
    b.hidden = false;
    b.title = 'Моментът е зададен с ?now= в адреса';
  }
  const clockEl = $('#clock');
  const tick = () => {
    clockEl.textContent = new Intl.DateTimeFormat('bg-BG', { timeZone: 'Europe/Sofia', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now());
  };
  tick();
  setInterval(tick, 1000);

  // ---------------------------------------------------------------- map
  const mapApi = createMap($('#map'), { core, future, futurePosters, metroRoutes, onSelect: (sel) => setState({ sel }) });

  // ---------------------------------------------------------------- search
  const sIndex = buildSearchIndex(core, mapApi.poles);
  const input = $('#search');
  const list = $('#search-results');
  let results = [], active = -1;
  function showResults() {
    list.replaceChildren();
    results.forEach((e, i) => {
      const li = el('li', i === active ? 'active' : '');
      li.setAttribute('role', 'option');
      li.id = 'sr-' + i;
      li.append(el('span', `sr-kind ${e.kind}`, e.kind === 'station' ? 'М' : ''));
      const t = el('span', 'sr-text');
      t.append(el('span', 'sr-name', e.name), el('span', 'sr-en', e.nameEn));
      // The lines tell apart the poles that share a name (six are „Студентски град“).
      const lines = linesAt(core, selectionStopIds(core, e.kind, e.id));
      const chips = el('span', 'sr-lines');
      chips.append(...lines.slice(0, 8).map(lineChip));
      if (lines.length > 8) chips.append(el('span', 'muted', ` +${lines.length - 8}`));
      t.append(chips);
      li.append(t);
      if (e.code) li.append(el('span', 'sr-code', e.code));
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); choose(i); });
      list.append(li);
    });
    list.hidden = !results.length;
    input.setAttribute('aria-expanded', String(!!results.length));
    if (active >= 0) input.setAttribute('aria-activedescendant', 'sr-' + active); else input.removeAttribute('aria-activedescendant');
  }
  function choose(i) {
    const e = results[i];
    if (!e) return;
    results = []; active = -1; showResults();
    input.value = '';
    input.blur();
    setState({ sel: { kind: e.kind, id: e.id } });
    mapApi.focus({ kind: e.kind, id: e.id });
  }
  input.addEventListener('input', () => { results = search(sIndex, input.value); active = results.length ? 0 : -1; showResults(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { active = Math.min(active + 1, results.length - 1); showResults(); ev.preventDefault(); }
    else if (ev.key === 'ArrowUp') { active = Math.max(active - 1, 0); showResults(); ev.preventDefault(); }
    else if (ev.key === 'Enter') { choose(active); ev.preventDefault(); }
    else if (ev.key === 'Escape') { results = []; active = -1; showResults(); }
  });
  input.addEventListener('blur', () => { results = []; active = -1; showResults(); });

  // ---------------------------------------------------------------- panel
  $('#panel-close').addEventListener('click', () => setState({ sel: null }));
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && document.activeElement !== input && getState().sel) setState({ sel: null }); });

  let panelToken = 0;
  let shownRoutesFor = null; // the pole whose lines are drawn on the map
  let lastSel; // the selection the panel shows, undefined before the first render
  async function renderPanel(s) {
    const token = ++panelToken;
    const panel = $('#panel');
    document.body.classList.toggle('has-selection', !!s.sel);
    mapApi.map.invalidateSize();
    mapApi.highlight(s.sel);
    if (s.sel?.kind !== 'stop' || s.sel.id !== shownRoutesFor) { mapApi.showRoutes(null); shownRoutesFor = null; }
    if (!s.sel) { panel.hidden = true; lastSel = null; return; }
    panel.hidden = false;
    // On a phone the page scrolls (app.css, „narrow screens“): a new selection
    // brings the map to the top of the screen, with the panel below it. The
    // first selection, from the address at page load, leaves the page at its top.
    const selKey = s.sel.kind + ':' + s.sel.id;
    if (lastSel !== undefined && selKey !== lastSel && matchMedia('(max-width: 800px)').matches) {
      $('.layout').scrollIntoView({ block: 'start' });
    }
    lastSel = selKey;
    if (s.sel.kind === 'future') { await renderFuture(s, token); return; }
    const ids = selectionStopIds(core, s.sel.kind, s.sel.id);
    const stops = ids.map((id) => ix.stops.get(id));
    const head = s.sel.kind === 'station' ? ix.stations.get(s.sel.id) : stops[0];
    $('#p-kind').textContent = s.sel.kind === 'station' ? 'Метростанция' : 'Спирка';
    $('#p-name').textContent = head.name;
    $('#p-name-en').textContent = head.nameEn;
    $('#p-code').textContent = s.sel.kind === 'station'
      ? `Код ${head.id} · перон ${head.platforms.map((p) => ix.stops.get(p)?.code || p).join(', ')}`
      : `Код ${s.sel.id}`;
    const lines = $('#p-lines');
    lines.replaceChildren(...linesAt(core, ids).map(lineChip));
    if (!lines.childElementCount) lines.append(el('span', 'muted', 'Няма линии в периода на разписанието.'));

    const conn = $('#p-conn');
    conn.replaceChildren();
    const connect = await store.connect();
    if (token !== panelToken) return;
    if (s.sel.kind === 'stop') {
      // Lines that end here: the last stop of a trip has no departures, so
      // its boards would be empty; say so and point to where the lines start.
      const files = await Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) })));
      const lineList = linesAt(core, ids);
      const routes = Object.fromEntries(await Promise.all(lineList.map(async (r) => [r.id, await store.route(r.id)])));
      if (token !== panelToken) return;
      if (shownRoutesFor !== s.sel.id) { mapApi.showRoutes(selectionRoutes(core, routes, ids)); shownRoutesFor = s.sel.id; }
      const end = endingLines(core, ids, files, routes);
      if (end) {
        const names = end.lines.map((r) => r.short).join(', ');
        const one = end.lines.length === 1;
        conn.append(el('h3', null, end.all ? 'Крайна спирка' : (one ? 'Линия, която завършва тук' : 'Линии, които завършват тук')));
        conn.append(el('p', 'small', end.all
          ? `Тук завършва${one ? ' линия' : 'т линиите'} ${names}. От тази спирка не тръгват курсове${end.from.length ? '; линиите тръгват от:' : '.'}`
          : `${one ? 'Линия' : 'Линиите'} ${names} завършва${one ? '' : 'т'} на тази спирка и не тръгва${one ? '' : 'т'} от нея${end.from.length ? '. Тръгва' + (one ? '' : 'т') + ' от:' : '.'}`));
        if (end.from.length) {
          const ul = el('ul', 'conn');
          for (const x of end.from) {
            const li = el('li');
            const a = el('button', 'link', x.name);
            a.addEventListener('click', () => { setState({ sel: { kind: 'stop', id: x.code } }); mapApi.focus({ kind: 'stop', id: x.code }); });
            li.append(a, el('span', 'muted', ` ${x.code} · ${x.distM} м`), ' ', ...x.lines.map(lineChip));
            ul.append(li);
          }
          conn.append(ul);
        }
      }
      const seen = new Set();
      const ms = ids.flatMap((id) => metroConnections(core, connect, id)).filter((m) => !seen.has(m.station.id) && seen.add(m.station.id));
      if (ms.length) {
        conn.append(el('h3', null, 'Метро наблизо'));
        const ul = el('ul', 'conn');
        for (const m of ms) {
          const li = el('li');
          const a = el('button', 'link', m.station.name);
          a.addEventListener('click', () => { setState({ sel: { kind: 'station', id: m.station.id } }); mapApi.focus({ kind: 'station', id: m.station.id }); });
          li.append(a, ' ', ...m.lines.map(lineChip), el('span', 'muted', ` ${m.walkM} м · ${Math.round(m.walkS / 60)} мин`));
          ul.append(li);
        }
        conn.append(ul);
      }
    } else {
      const sc = surfaceConnections(core, connect, s.sel.id);
      if (sc?.stops.length) {
        conn.append(el('h3', null, 'Наземни спирки наблизо'));
        const ul = el('ul', 'conn');
        const byCode = new Map();
        for (const x of sc.stops) {
          const k = x.stop.code;
          if (!byCode.has(k)) byCode.set(k, { ...x, lines: [] });
          byCode.get(k).lines.push(...x.lines);
        }
        for (const x of byCode.values()) {
          const li = el('li');
          li.append(el('span', 'letter', x.letter));
          const a = el('button', 'link', x.stop.name);
          a.addEventListener('click', () => { setState({ sel: { kind: 'stop', id: x.stop.code } }); mapApi.focus({ kind: 'stop', id: x.stop.code }); });
          li.append(a, el('span', 'muted', ` ${x.stop.code} · ${x.walkM} м · изход ${x.exits.join(', ')}`), el('br'));
          const seenR = new Set();
          li.append(...x.lines.filter((r) => !seenR.has(r.index) && seenR.add(r.index)).map(lineChip));
          ul.append(li);
        }
        conn.append(ul);
        conn.append(el('p', 'muted small', 'Спирките и буквите са по Решение № 284 на Столичния общински съвет; разстоянието е пътят пеша от най-близкия изход. Номерата на изходите са от Уикипедия.'));
      }
    }

    // offered: the dates of the selector, so the other day column never shows a past date.
    const ctx = { sel: s.sel, view: s.view, date: s.date, offered: dates, store, now, timetable: null };
    const pDay = $('#p-day');
    // In the dynamic view the boards themselves say that the timetable has expired.
    pDay.classList.toggle('expired', expired && s.view === 'static');
    if (expired && s.view === 'static') pDay.textContent = expiredText(core.feed);
    else if (s.view !== 'static') pDay.textContent = expired ? '' : 'В реално време';
    else pDay.textContent = s.date
      ? `${WEEKDAYS[weekday(s.date)]} ${fmtDate(s.date)} · ${DAY_TYPE[dayType(core, s.date)]}`
      : 'В следващите месеци няма валидно разписание.';
    if (s.view === 'static' && s.date) ctx.timetable = await timetable(store, s.sel.kind, s.sel.id, s.date);
    if (token !== panelToken) return;
    const host = $('#boards');
    await renderBoards(host, ctx);
    if (token !== panelToken) return;
    // The full-size page of one board (?board=) hides the panel around the
    // boards; when no board is shown it says why instead of staying empty.
    if (single && s.view === 'static' && [...host.children].every((c) => c.classList.contains('sb-empty'))) {
      host.append(el('p', 'sb-missing', expired
        ? `${expiredText(core.feed)} Затова таблото не се показва.`
        : 'За избрания ден няма табло с означението от адреса.'));
    }
  }

  /**
   * The panel of a future station with a poster (connect.json "future"): the
   * council's stops with their letters and the poster. The station is not in
   * GTFS, so there are no exits, walking times or metro timetables.
   */
  async function renderFuture(s, token) {
    const f = futurePosters[s.sel.id];
    $('#p-kind').textContent = 'Бъдеща метростанция';
    $('#p-name').textContent = f.name;
    $('#p-name-en').textContent = f.nameEn;
    $('#p-code').textContent = 'Станцията се строи; мястото на картата е приблизително.';
    const lines = $('#p-lines');
    const ls = f.lines.map((l) => `M${l}`);
    lines.replaceChildren(el('span', 'muted', `Бъдеща станция на ${ls.length > 1 ? 'линиите' : 'линия'} ${ls.join(' и ')}. Метрото тук още няма разписание.`));
    const conn = $('#p-conn');
    conn.replaceChildren(el('h3', null, 'Наземни спирки по списъка на съвета'));
    const ul = el('ul', 'conn');
    const seen = new Set();
    for (const x of f.stops) {
      const stop = ix.stops.get(x.stop);
      if (!stop || seen.has(stop.code)) continue;
      seen.add(stop.code);
      const li = el('li');
      li.append(el('span', 'letter', x.letter));
      const a = el('button', 'link', stop.name);
      a.addEventListener('click', () => { setState({ sel: { kind: 'stop', id: stop.code } }); mapApi.focus({ kind: 'stop', id: stop.code }); });
      li.append(a, el('span', 'muted', ` ${stop.code}`), el('br'), ...linesAt(core, selectionStopIds(core, 'stop', stop.code)).map(lineChip));
      ul.append(li);
    }
    conn.append(ul, el('p', 'muted small', 'Спирките и буквите са по Решение № 284 на Столичния общински съвет; новите имена на спирките важат от откриването на станцията. Изходите и пътят пеша още не са известни.'));
    const pDay = $('#p-day');
    pDay.classList.toggle('expired', expired && s.view === 'static');
    if (s.view !== 'static') pDay.textContent = 'Таблата в реално време са само за работещите станции и спирки.';
    else if (expired) pDay.textContent = expiredText(core.feed);
    else pDay.textContent = s.date
      ? `${WEEKDAYS[weekday(s.date)]} ${fmtDate(s.date)} · ${DAY_TYPE[dayType(core, s.date)]}`
      : 'В следващите месеци няма валидно разписание.';
    const host = $('#boards');
    await renderBoards(host, { sel: s.sel, view: s.view, date: s.date, offered: dates, store, now, timetable: null });
    if (token !== panelToken) return;
    if (single && s.view === 'static' && [...host.children].every((c) => c.classList.contains('sb-empty'))) {
      host.append(el('p', 'sb-missing', expired
        ? `${expiredText(core.feed)} Затова таблото не се показва.`
        : 'За избрания ден няма табло с означението от адреса.'));
    }
  }

  /** The feed has ended while the page was open: the same state as a page opened after the end. */
  function markExpired() {
    expired = true;
    dates.length = 0;
    dateSet.clear();
    rejected = null;
    dateSel.replaceChildren(new Option('Разписанието е изтекло', ''));
    dateSel.disabled = true;
    showExpiry();
    const before = getState();
    setState({ date: null });
    if (getState() === before) { renderHeader(before); renderPanel(before); }
  }

  function renderHeader(s) {
    for (const b of viewBtns) b.setAttribute('aria-pressed', String(b.dataset.viewBtn === s.view));
    document.body.dataset.view = s.view;
    if (s.date) dateSel.value = s.date;
    showDayNote();
    const dt = s.date ? dayType(core, s.date) : null;
    const badge = $('#daytype');
    badge.textContent = dt ? DAY_TYPE[dt] : '';
    badge.className = 'daytype ' + (dt ?? '');
  }

  subscribe((s, prev) => {
    renderHeader(s);
    renderPanel(s);
    if (s.sel && (s.sel.id !== prev.sel?.id)) mapApi.focus(s.sel, { minZoom: mapApi.map.getZoom() });
  });
  const s0 = getState();
  renderHeader(s0);
  if (s0.sel) mapApi.focus(s0.sel);
  await renderPanel(s0);
  document.body.classList.add('ready');
  // The dynamic boards follow the running clock; the header and the static view follow it too.
  setInterval(() => { if (!expired && feedExpired(core, now())) markExpired(); }, 1000);
}

main().catch((err) => {
  console.error(err);
  const p = el('p', 'fatal', 'Данните не можаха да се заредят: ' + err.message);
  document.body.append(p);
});
