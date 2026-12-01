// Tests of the dynamic view's pure functions (site/js/rt/): sources and
// status, live departures of a surface stop, the metro platform screens, the
// alert cards and the vehicles. The city feeds are the stored sample in
// site/data/rt-sample/ (captured 29.11.2026 22:39 Sofia time); the metro feed is
// computed from the timetable as the site does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFeed, encodeFeed } from '../site/js/gtfs-rt.js';
import { buildFeeds } from '../site/js/metro-rt.js';
import { selectionStopIds, linesAt } from '../site/js/schedule.js';
import { rtMode, feedUrl, sourceStatus, createSource, protobufLoader, LIVE_BASE } from '../site/js/rt/sources.js';
import { routeFor, tripShape, liveDepartures, scheduledDepartures, mergeDepartures, GRACE_S } from '../site/js/rt/surface.js';
import { stationScreens, screenModels, metroLine } from '../site/js/rt/metro-screens.js';
import { htmlToText, activeAlerts, mergeAlerts, alertsForSelection, when, periodLine, alertCardModel, tickerText } from '../site/js/rt/alerts.js';
import { vehicleItems } from '../site/js/rt/vehicles.js';
import { loadData } from '../tools/metro-rt.mjs';
import { summarize } from '../tools/rt-snapshot.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = loadData();
const { core, services } = data;
const json = (p) => JSON.parse(readFileSync(join(root, 'site', 'data', p), 'utf8'));
const sample = (name) => decodeFeed(new Uint8Array(readFileSync(join(root, 'site', 'data', 'rt-sample', name + '.bin'))));
const vp = sample('vehicle-positions');
const tu = sample('trip-updates');
const al = sample('alerts');
const CAPTURE = 1795984740; // 29.11.2026 22:39:00 Europe/Sofia
const metroRoutes = Object.fromEntries(['M1', 'M2', 'M3', 'M4'].map((id) => [id, json(`route/${id}.json`)]));
const metroTu = (iso) => decodeFeed(buildFeeds(data, Date.parse(iso)).tripUpdates);

// ------------------------------------------------------------------ sources

test('the sample is the stored capture of 29.11.2026 22:39', () => {
  for (const f of [vp, tu, al]) assert.equal(Number(f.header.timestamp), CAPTURE);
});

test('rtMode: ?rt= wins; otherwise ?now= means the sample and no override means live', () => {
  assert.equal(rtMode('?rt=live', 123), 'live');
  assert.equal(rtMode('?rt=sample', null), 'sample');
  assert.equal(rtMode('?rt=bogus', null), 'live');
  assert.equal(rtMode('', null), 'live');
  assert.equal(rtMode('?now=x', 1795984740000), 'sample');
});

test('feedUrl: live feeds on the city server, the sample relative to the page', () => {
  assert.equal(feedUrl('live', 'vehicles'), LIVE_BASE + 'vehicle-positions');
  assert.equal(feedUrl('live', 'alerts'), 'https://gtfs.sofiatraffic.bg/api/v1/alerts');
  assert.equal(feedUrl('sample', 'trips'), 'data/rt-sample/trip-updates.bin');
  assert.throws(() => feedUrl('live', 'nope'));
});

test('sourceStatus: loading, ok, stale only when live, error keeps the old feed visible', () => {
  const feed = { header: { timestamp: 1000 } };
  assert.equal(sourceStatus({ feed: null, error: null }, 0).level, 'loading');
  assert.equal(sourceStatus({ feed: null, error: 'HTTP 500' }, 0).level, 'error');
  assert.deepEqual(sourceStatus({ feed, error: null }, 1030_000), { level: 'ok', ageS: 30, error: null });
  assert.equal(sourceStatus({ feed, error: null }, 1091_000).level, 'stale');
  assert.equal(sourceStatus({ feed, error: null }, 1091_000, { mode: 'sample' }).level, 'ok');
  const err = sourceStatus({ feed, error: 'мрежова грешка' }, 1010_000);
  assert.equal(err.level, 'error');
  assert.equal(err.ageS, 10);
});

function fakeTimers() {
  const q = [];
  return {
    setTimeout: (fn, ms) => { const t = { fn, ms }; q.push(t); return t; },
    clearTimeout: (t) => { const i = q.indexOf(t); if (i >= 0) q.splice(i, 1); },
    async fire() { const t = q.shift(); if (t) await t.fn(); },
    get pending() { return q.length; },
  };
}

test('createSource: polls, keeps the last good feed on failure, recovers, stops', async () => {
  const timers = fakeTimers();
  const answers = [{ header: { timestamp: 1 } }, new Error('HTTP 503'), { header: { timestamp: 3 } }];
  let clock = 0;
  const src = createSource({
    load: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; },
    intervalMs: 15000, clock: () => ++clock, timers,
  });
  const seen = [];
  src.subscribe((s) => seen.push([s.feed?.header.timestamp ?? null, s.error]));
  src.start();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, [[1, null]]);
  assert.equal(timers.pending, 1);
  await timers.fire();
  assert.deepEqual(seen.at(-1), [1, 'HTTP 503']);
  assert.equal(src.state.count, 1);
  await timers.fire();
  assert.deepEqual(seen.at(-1), [3, null]);
  assert.equal(src.state.count, 2);
  src.stop();
  assert.equal(timers.pending, 0);
  assert.equal(src.running, false);
  src.notify();
  assert.equal(seen.length, 4, 'notify calls the subscribers without loading');
});

test('createSource: concurrent refreshes share one load', async () => {
  let loads = 0;
  const src = createSource({ load: async () => { loads++; await new Promise((r) => setImmediate(r)); return { header: {} }; } });
  await Promise.all([src.refresh(), src.refresh()]);
  assert.equal(loads, 1);
});

test('protobufLoader: decodes a good answer and names failures in Bulgarian', async () => {
  const bytes = encodeFeed({ header: { gtfs_realtime_version: '2.0', timestamp: 42 }, entity: [] });
  const ok = protobufLoader('u', decodeFeed, { fetchFn: async () => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }) });
  assert.equal(Number((await ok()).header.timestamp), 42);
  const http = protobufLoader('u', decodeFeed, { fetchFn: async () => ({ ok: false, status: 502 }) });
  await assert.rejects(http, /HTTP 502/);
  const net = protobufLoader('u', decodeFeed, { fetchFn: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(net, /мрежова грешка/);
  const empty = protobufLoader('u', decodeFeed, { fetchFn: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }) });
  await assert.rejects(empty, /празен отговор/);
  const slow = protobufLoader('u', decodeFeed, {
    timeoutMs: 10,
    fetchFn: (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
  });
  await assert.rejects(slow, /няма отговор/);
});

// ------------------------------------------------------------------ surface

test('tripShape and routeFor read the city ids', () => {
  assert.equal(tripShape('A84-A2228-4-17-5907013010'), 'A2228');
  assert.equal(tripShape('x'), null);
  const r = routeFor(core, 'A84');
  assert.equal(r.short, '204');
  assert.equal(r.type, 'bus');
  const u = routeFor(core, 'TB999');
  assert.deepEqual([u.short, u.type, u.unknown], ['999', 'trolley', true]);
});

const stopCtx = (code) => {
  const ids = selectionStopIds(core, 'stop', code);
  const lines = linesAt(core, ids);
  return { ids, routes: Object.fromEntries(lines.map((r) => [r.id, json(`route/${r.id}.json`)])), stopFiles: ids.map((id) => ({ id, file: json(`stop/${id}.json`) })) };
};

test('liveDepartures at hotel Pliska (2326) in the sample', () => {
  const { ids, routes } = stopCtx('2326');
  const live = liveDepartures(tu, core, ids, CAPTURE, { routes });
  assert.equal(live.length, 23);
  assert.deepEqual([live[0].route.short, live[0].head.bg, live[0].minutes, live[0].source], ['204', 'ж.к. Дружба II', 1, 'live']);
  for (const r of live) {
    assert.ok(ids.includes(r.stopId));
    assert.ok(r.time >= CAPTURE - GRACE_S && r.time <= CAPTURE + 3600);
    assert.notEqual(r.headIndex, null, 'every trip id of the sample names a known shape');
  }
  for (let i = 1; i < live.length; i++) assert.ok(live[i - 1].time <= live[i].time);
});

test('liveDepartures leaves out a trip that ends at the stop, a skipped stop and a cancelled trip', () => {
  const stu = (stop_id, time, extra = {}) => ({ stop_id, arrival: { time }, departure: { time }, ...extra });
  const feed = {
    entity: [
      { id: '1', trip_update: { trip: { trip_id: 'A84-A2228-1', route_id: 'A84' }, stop_time_update: [stu('A1', CAPTURE + 60), stu('A2326', CAPTURE + 120)] } },
      { id: '2', trip_update: { trip: { trip_id: 'A84-A2228-2', route_id: 'A84' }, stop_time_update: [stu('A2326', CAPTURE + 120, { schedule_relationship: 'SKIPPED' }), stu('A1', CAPTURE + 300)] } },
      { id: '3', trip_update: { trip: { trip_id: 'A84-A2228-3', route_id: 'A84', schedule_relationship: 'CANCELED' }, stop_time_update: [stu('A2326', CAPTURE + 120), stu('A1', CAPTURE + 300)] } },
      { id: '4', trip_update: { trip: { trip_id: 'A84-A2228-4', route_id: 'A84' }, stop_time_update: [stu('A2326', CAPTURE + 120), stu('A1', CAPTURE + 300)] } },
    ],
  };
  const rows = liveDepartures(feed, core, ['A2326'], CAPTURE);
  assert.deepEqual(rows.map((r) => r.tripId), ['A84-A2228-4']);
  assert.equal(rows[0].minutes, 2);
});

test('scheduledDepartures and the merge at 2326: every row of the sample is live', () => {
  const { ids, routes, stopFiles } = stopCtx('2326');
  const live = liveDepartures(tu, core, ids, CAPTURE, { routes });
  const sched = scheduledDepartures(core, services, stopFiles, CAPTURE, { routes });
  assert.ok(sched.length > 0);
  for (const r of sched) assert.ok(r.time >= CAPTURE && r.time <= CAPTURE + 3600);
  const rows = mergeDepartures(live, sched);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((r) => r.source === 'live'));
});

test('mergeDepartures keeps a timetable row only without a live trip of its line and head, or after the last one', () => {
  const r = (source, routeId, headIndex, time) => ({ source, routeId, headIndex, head: { bg: 'x' }, time });
  const live = [r('live', 'A1', 1, 100), r('live', 'A1', 1, 400)];
  const sched = [r('scheduled', 'A1', 1, 130), r('scheduled', 'A1', 1, 440), r('scheduled', 'A1', 1, 470), r('scheduled', 'A1', 2, 120), r('scheduled', 'A2', 1, 50)];
  const rows = mergeDepartures(live, sched);
  assert.deepEqual(rows.map((x) => `${x.source[0]}${x.routeId}/${x.headIndex}@${x.time}`), ['sA2/1@50', 'lA1/1@100', 'sA1/2@120', 'lA1/1@400', 'sA1/1@470']);
  assert.equal(mergeDepartures(live, sched, { max: 2 }).length, 2);
});

// ------------------------------------------------------------------ metro

test('stationScreens: one screen per platform direction, with the lines that go there', () => {
  const jc = stationScreens(core, metroRoutes, 'M10St');
  assert.equal(jc.length, 2);
  for (const s of jc) assert.deepEqual(s.lines.map((l) => l.short), ['M1', 'M4']);
  const vitosha = stationScreens(core, metroRoutes, 'M212St');
  assert.equal(vitosha.length, 1, 'a terminus has one screen');
  assert.equal(metroLine({ short: 'M3' }), 3);
});

test('screenModels at 08:15 on Monday 30.11.2026: minutes for both lines, never 0', () => {
  const at = '2026-11-30T08:15:00+02:00';
  const models = screenModels(stationScreens(core, metroRoutes, 'M6St'), metroTu(at), core, Date.parse(at));
  assert.equal(models.length, 2);
  for (const m of models) {
    assert.equal(m.layout, 'split');
    for (const l of m.lines) {
      assert.ok(l.state === 'minutes' || l.state === 'arriving');
      if (l.state === 'minutes') assert.ok(l.minutes >= 1 && l.minutes <= 15);
    }
  }
  const toSlivnitsa = models.find((m) => m.next.bg === 'Константин Величков');
  assert.deepEqual(toSlivnitsa.lines.map((l) => l.destination.bg), ['Сливница', 'Сливница']);
});

test('screenModels late in the evening: short turn, one line ended, then the leave-the-station message', () => {
  const t1 = '2026-11-30T23:30:00+02:00';
  const m1 = screenModels(stationScreens(core, metroRoutes, 'M10St'), metroTu(t1), core, Date.parse(t1));
  const west = m1.find((m) => m.next.bg === 'Стадион Васил Левски');
  const m4 = west.lines.find((l) => l.short === 'M4');
  assert.equal(m4.shortTurn, true);
  assert.equal(m4.destination.bg, 'Константин Величков');
  const t2 = '2026-11-30T23:50:00+02:00';
  const m2 = screenModels(stationScreens(core, metroRoutes, 'M10St'), metroTu(t2), core, Date.parse(t2));
  const w2 = m2.find((m) => m.next.bg === 'Стадион Васил Левски');
  assert.deepEqual(w2.lines.map((l) => l.state), ['none', 'minutes']);
  assert.equal(w2.layout, 'split');
  const e2 = m2.find((m) => m.next.bg === 'Г. М. Димитров');
  assert.equal(e2.layout, 'message');
});

test('screenModels with the empty metro feed of the night: every screen asks to leave', () => {
  const at = '2026-12-01T01:30:00+02:00';
  const feed = metroTu(at);
  assert.equal(feed.entity?.length ?? 0, 0);
  const models = screenModels(stationScreens(core, metroRoutes, 'M10St'), feed, core, Date.parse(at));
  assert.ok(models.every((m) => m.layout === 'message'));
  assert.deepEqual(vehicleItems(decodeFeed(buildFeeds(data, Date.parse(at)).vehiclePositions), core), []);
});

test('screenModels after the end of the feed: every screen says the timetable has expired, none asks to leave', () => {
  const at = '2027-12-01T10:00:00+02:00';
  const feed = metroTu(at);
  assert.equal(feed.entity?.length ?? 0, 0, 'the generated feed is empty after the end of the feed');
  for (const st of ['M1St', 'M10St', 'M212St']) {
    const models = screenModels(stationScreens(core, metroRoutes, st), feed, core, Date.parse(at));
    assert.ok(models.length > 0);
    assert.ok(models.every((m) => m.layout === 'expired'), st);
  }
  // On the last day of the feed the screens still work as usual.
  const last = '2027-11-29T12:00:00+02:00';
  const ok = screenModels(stationScreens(core, metroRoutes, 'M6St'), metroTu(last), core, Date.parse(last));
  assert.ok(ok.every((m) => m.layout === 'split'));
});

test('screenModels before the start of the feed: no screen asks passengers to leave, each gives the start date', () => {
  const at = '2026-11-28T10:00:00+02:00';
  assert.ok(core.feed.start > '20261128', 'the moment lies before the first date of the feed');
  const feed = metroTu(at);
  for (const st of ['M1St', 'M10St', 'M212St']) {
    const models = screenModels(stationScreens(core, metroRoutes, st), feed, core, Date.parse(at));
    assert.ok(models.length > 0);
    assert.ok(models.every((m) => m.layout === 'notstarted' && m.from === core.feed.start), st);
  }
  // On the first day of the feed the screens work as usual.
  const first = `${core.feed.start.slice(0, 4)}-${core.feed.start.slice(4, 6)}-${core.feed.start.slice(6, 8)}T12:00:00+02:00`;
  const ok = screenModels(stationScreens(core, metroRoutes, 'M6St'), metroTu(first), core, Date.parse(first));
  assert.ok(ok.every((m) => m.layout === 'split'));
});

// ------------------------------------------------------------------ alerts

test('htmlToText: block tags end paragraphs, entities are decoded, other tags dropped', () => {
  assert.deepEqual(htmlToText('<p>Ред <b>1</b>&nbsp;и&amp;</p><p>Ред&#160;2<br>още</p>'), ['Ред 1 и&', 'Ред 2 още']);
  assert.deepEqual(htmlToText(''), []);
  assert.deepEqual(htmlToText('&bdquo;Спирка&ldquo; &#x41;'), ['„Спирка“ A']);
});

test('when: a UTC day edge is a calendar date; any other bound is Sofia time', () => {
  assert.equal(when(1795564800), '25.11.2026');
  assert.equal(when(1796083199, true), '30.11.2026');
  assert.equal(when(CAPTURE), '29.11.2026 22:39');
  assert.equal(when(1803368400, true), '23.02.2027 09:40');
  assert.equal(periodLine({ start: 1795564800, end: 1796083199 }, 'bg'), 'От 25.11.2026 до 30.11.2026:');
  assert.equal(periodLine({ start: 1795564800, end: null }, 'en'), 'From 25.11.2026:');
  assert.equal(periodLine({ start: null, end: null }, 'bg'), '');
});

test('mergeAlerts: the 32 entities of the sample are 10 notices', () => {
  const act = activeAlerts(al, CAPTURE);
  assert.equal(act.length, 32);
  const merged = mergeAlerts(act);
  assert.equal(merged.length, 10);
  assert.equal(merged.reduce((n, m) => n + m.ids.length, 0), 32);
  const big = merged.find((m) => m.ids.length === 12);
  assert.equal(big.alert.effect, 'DETOUR');
  assert.equal(big.routeIds.length, 12);
  assert.ok(merged.every((m) => m.stopIds.length === 0), 'the sample names no stops');
});

test('activeAlerts drops ended periods and marks future ones', () => {
  const feed = { entity: [
    { id: 'a', alert: { active_period: [{ start: 10, end: 20 }] } },
    { id: 'b', alert: { active_period: [{ start: 10, end: 20 }, { start: 200, end: 300 }] } },
    { id: 'c', alert: {} },
  ] };
  const act = activeAlerts(feed, 100);
  assert.deepEqual(act.map((x) => [x.id, x.current, x.period.start]), [['b', false, 200], ['c', true, null]]);
});

test('alertCardModel: title from the effect, lines from the feed, period, kind', () => {
  const merged = mergeAlerts(activeAlerts(al, CAPTURE));
  const weather = merged.find((m) => m.alert.effect === 'REDUCED_SERVICE');
  const bg = alertCardModel(weather, core, 'bg');
  assert.equal(bg.title, 'Намалено движение');
  assert.equal(bg.kind, 'alert');
  assert.equal(bg.header, '');
  assert.equal(bg.cause, 'метеорологични условия');
  assert.deepEqual(bg.lines.map((l) => l.short), ['61', '63', '66']);
  assert.equal(bg.period, 'От 29.11.2026 до 29.12.2026:');
  assert.ok(bg.paragraphs[0].startsWith('Поради влошената метеорологична обстановка'));
  const en = alertCardModel(weather, core, 'en');
  assert.equal(en.title, 'Reduced service');
  assert.equal(en.fallback, false);
  const extra = alertCardModel(merged.find((m) => m.alert.effect === 'ADDITIONAL_SERVICE'), core, 'bg');
  assert.equal(extra.kind, 'news');
});

test('alertsForSelection and the ticker for hotel Pliska', () => {
  const merged = mergeAlerts(activeAlerts(al, CAPTURE));
  const ids = selectionStopIds(core, 'stop', '2326');
  const routes = linesAt(core, ids).map((r) => r.id);
  const sel = alertsForSelection(merged, core, ids, routes);
  assert.deepEqual(sel.map((m) => m.alert.effect), ['DETOUR', 'STOP_MOVED']);
  for (const m of sel) assert.ok(m.routeIds.some((id) => routes.includes(id)), 'each notice names a line of the stop');
  const t = tickerText(sel, core);
  assert.ok(t.bg.startsWith('Маршрутни промени: трамвай 3'));
  assert.ok(t.bg.includes('Преместена спирка: автобус 213, автобус 314.'));
  assert.ok(t.en.startsWith('Route alteration: tram 3'));
  assert.equal(tickerText([], core), null);
});

test('the ticker names a metro line by its digit, as sources.html says', () => {
  const m1 = core.routes.find((r) => r.type === 'metro' && r.short === 'M1');
  const t = tickerText([{ alert: { effect: 'REDUCED_SERVICE' }, routeIds: [m1.id] }], core);
  assert.match(t.bg, /: метро 1\.$/);
  assert.match(t.en, /: metro 1\.$/);
});

// ------------------------------------------------------------------ vehicles

test('vehicleItems: every vehicle of the sample has a line, a mode and a colour', () => {
  const items = vehicleItems(vp, core);
  assert.equal(items.length, vp.entity.length);
  assert.ok(items.every((v) => v.color && v.type && v.short && Number.isFinite(v.lat) && Number.isFinite(v.lon)));
  const a = items.find((v) => v.key === 'A3142');
  assert.deepEqual([a.short, a.type, a.stopId, a.bearing], ['204', 'bus', 'A2326', null]);
  assert.deepEqual(vehicleItems(null, core), []);
});

test('metro vehicles at 08:15 carry the metro line colour', () => {
  const at = Date.parse('2026-11-30T08:15:00+02:00');
  const items = vehicleItems(decodeFeed(buildFeeds(data, at).vehiclePositions), core);
  assert.ok(items.length > 30);
  assert.ok(items.every((v) => v.type === 'metro' && /^[0-9A-F]{6}$/i.test(v.color)));
});

// ------------------------------------------------------------------ snapshot tool

test('rt-snapshot summarize counts what the sample lacks', () => {
  assert.deepEqual(summarize('vehicles', vp).withBearing, 0);
  const t = summarize('trips', tu);
  assert.equal(t.withDelay, 0);
  assert.deepEqual(Object.keys(t.relationships), ['SCHEDULED']);
  const a = summarize('alerts', al);
  assert.deepEqual([a.entities, a.merged, a.withHeader, a.withStop], [32, 10, 0, 0]);
});
