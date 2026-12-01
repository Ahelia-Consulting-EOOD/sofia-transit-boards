// Tests of what a user needs to reach the surface stops' boards: the first
// timetable departures on the night board (site/js/rt/surface.js
// firstDepartures), the lines that end at a pole and where they leave from
// (site/js/schedule.js endingLines), and the courses drawn on the map for a
// selected stop (site/js/map.js selectionRoutes). The data is the generated
// site data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectionStopIds, linesAt, endingLines } from '../site/js/schedule.js';
import { firstDepartures, scheduledDepartures } from '../site/js/rt/surface.js';
import { selectionRoutes, STOPS_MIN_ZOOM } from '../site/js/map.js';
import { loadData } from '../tools/metro-rt.mjs';
import { createStore } from '../site/js/data.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { core, services } = loadData();
const dataPath = (p) => join(root, 'site', 'data', p);
const json = (p) => (existsSync(dataPath(p)) ? JSON.parse(readFileSync(dataPath(p), 'utf8')) : null);

// The stop files as the site's store returns them: null when nothing leaves from
// the stop. A stop that only ends trips has a file with no groups, so that the
// site does not ask for a missing file.
const store = createStore(async (p) => json(p));
const stopFile = new Map(await Promise.all(core.stops.map(async (s) => [s.id, await store.stop(s.id)])));

test('every stop with lines has a stop file; the store turns an empty one into null', () => {
  const withLines = core.stops.filter((s) => s.routes.length);
  const missing = withLines.filter((s) => !existsSync(dataPath(`stop/${s.id}.json`)));
  assert.deepEqual(missing.map((s) => s.id), []);
  const empty = withLines.filter((s) => json(`stop/${s.id}.json`).g.length === 0);
  assert.ok(empty.length >= 55, `${empty.length} stops that only end trips`); // 70 in the data of 29.11.2026
  assert.ok(empty.every((s) => stopFile.get(s.id) === null));
  assert.ok(withLines.filter((s) => !empty.includes(s)).every((s) => stopFile.get(s.id)?.g.length > 0));
});

// The stop files and the route files of a pole, as the site loads them.
const poleCtx = (code) => {
  const ids = selectionStopIds(core, 'stop', code);
  const routes = Object.fromEntries(linesAt(core, ids).map((r) => [r.id, json(`route/${r.id}.json`)]));
  return { ids, routes, stopFiles: ids.map((id) => ({ id, file: stopFile.get(id) })) };
};
const at = (iso) => Math.floor(Date.parse(iso) / 1000);

test('firstDepartures at бул. К. Величков (0328) at 02:30: every line and head once, in time order', () => {
  const { routes, stopFiles } = poleCtx('0328');
  const refS = at('2026-11-30T02:30:00+02:00');
  // Nothing leaves within the hour: this is the case the night board covers.
  assert.equal(scheduledDepartures(core, services, stopFiles, refS, { routes }).length, 0);
  const rows = firstDepartures(core, services, stopFiles, refS, { routes });
  assert.deepEqual(rows.slice(0, 4).map((r) => [r.route.short, r.head.bg]),
    [['309', 'кв. Бенковски'], ['6', 'ж.к. Лозенец'], ['310', 'пл. Сточна гара'], ['7', 'ж.к. Гоце Делчев']]);
  assert.equal(rows[0].time, at('2026-11-30T05:15:00+02:00'));
  const keys = rows.map((r) => r.routeId + '|' + r.headIndex);
  assert.equal(new Set(keys).size, keys.length);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].time >= rows[i - 1].time);
  for (const r of rows) {
    assert.equal(r.first, true);
    assert.equal(r.source, 'scheduled');
    assert.ok(r.time >= refS);
  }
});

test('firstDepartures is the earliest departure: no departure of the line and head comes between refS and it', () => {
  const { routes, stopFiles } = poleCtx('0328');
  const refS = at('2026-11-30T02:30:00+02:00');
  const rows = firstDepartures(core, services, stopFiles, refS, { routes });
  // Within a day of refS the scheduled departures over a long horizon begin
  // with the first rows.
  const day = scheduledDepartures(core, services, stopFiles, refS, { routes, horizonS: 86400 });
  for (const r of rows.filter((x) => x.time < refS + 86400 - 3 * 3600)) {
    const earliest = day.find((d) => d.routeId === r.routeId && d.headIndex === r.headIndex);
    assert.equal(earliest?.time, r.time, `${r.route.short} → ${r.head.bg}`);
  }
});

test('firstDepartures leaves out the last stop of a pattern and finds tomorrow\'s first trip late in the evening', () => {
  // A terminus pole: the trips end there, so there is no first departure.
  const end = poleCtx('1694');
  assert.ok(end.stopFiles.every((f) => f.file === null));
  assert.deepEqual(firstDepartures(core, services, end.stopFiles, at('2026-11-30T02:30:00+02:00'), { routes: end.routes }), []);
  const { routes, stopFiles } = poleCtx('0328');
  const late = at('2026-11-30T23:59:00+02:00');
  const rows = firstDepartures(core, services, stopFiles, late, { routes });
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.time >= late));
  assert.ok(rows.some((r) => r.time >= at('2026-12-01T04:00:00+02:00')), 'a first trip of the next morning');
});

test('endingLines at the terminus Студентски град (1694): all lines end, and they leave from 1693 nearby', () => {
  const { ids, routes, stopFiles } = poleCtx('1694');
  const end = endingLines(core, ids, stopFiles, routes);
  assert.equal(end.all, true);
  assert.deepEqual(end.lines.map((r) => r.short), ['94', '95', '102', '280', '294']);
  assert.equal(end.from.length, 1);
  assert.equal(end.from[0].code, '1693');
  assert.ok(end.from[0].distM < 100);
  assert.deepEqual(end.from[0].lines.map((r) => r.short), end.lines.map((r) => r.short));
});

test('endingLines is null where every line also leaves, and counts the poles with ending lines', () => {
  const p = poleCtx('0328');
  assert.equal(endingLines(core, p.ids, p.stopFiles, p.routes), null);
  // Across the city: every pole without stop files has ending lines, and
  // nearly every ending line has a departure pole within 800 m.
  const codes = [...new Set(core.stops.filter((s) => s.code).map((s) => s.code))];
  let withEnding = 0, onlyEnding = 0, unplaced = 0, noFiles = 0;
  for (const code of codes) {
    const ids = selectionStopIds(core, 'stop', code);
    const lines = linesAt(core, ids).filter((r) => r.type !== 'metro');
    if (!lines.length) continue;
    const stopFiles = ids.map((id) => ({ id, file: stopFile.get(id) }));
    const routes = Object.fromEntries(lines.map((r) => [r.id, json(`route/${r.id}.json`)]));
    const end = endingLines(core, ids, stopFiles, routes);
    const none = stopFiles.every((f) => f.file === null);
    if (none) { noFiles++; assert.ok(end?.all, `${code} has no stop file but no ending lines`); }
    if (!end) continue;
    withEnding++;
    if (end.all) onlyEnding++;
    const placed = new Set(end.from.flatMap((f) => f.lines.map((r) => r.id)));
    unplaced += end.lines.some((r) => !placed.has(r.id)) ? 1 : 0;
  }
  assert.ok(noFiles >= 55, `${noFiles} poles without stop files`); // 62 in the data of 30.11.2026
  assert.ok(withEnding >= noFiles && onlyEnding >= noFiles - 5, `${withEnding} with ending lines, ${onlyEnding} only ending`);
  assert.ok(unplaced <= 5, `${unplaced} poles with an ending line and no departure pole`);
});

test('selectionRoutes draws the surface lines of 0328 in the mode colour, through the stop', () => {
  const { ids, routes } = poleCtx('0328');
  const list = selectionRoutes(core, routes, ids);
  assert.deepEqual(list.map((x) => x.route.short), ['6', '7', 'X43', '309', '310']);
  const color = Object.fromEntries(list.map((x) => [x.route.short, x.color]));
  assert.equal(color['6'], '#28AAE1');
  assert.equal(color['309'], '#BF1E2D');
  const stops = ids.map((id) => core.stops.find((s) => s.id === id));
  for (const { route, shapes } of list) {
    assert.ok(shapes.length > 0);
    // Some point of some shape passes within 60 m of one of the stops.
    const near = shapes.some((pts) => pts.some(([la, lo]) => stops.some((s) => Math.hypot((la - s.lat) * 111320, (lo - s.lon) * 81800) < 60)));
    assert.ok(near, `${route.short} does not pass the stop`);
  }
  // Without route files nothing is drawn; metro lines are never drawn.
  assert.deepEqual(selectionRoutes(core, {}, ids), []);
  const st = core.stops.find((s) => linesAt(core, [s.id]).some((r) => r.type === 'metro'));
  const mids = [st.id];
  const mroutes = Object.fromEntries(linesAt(core, mids).map((r) => [r.id, json(`route/${r.id}.json`)]));
  assert.ok(selectionRoutes(core, mroutes, mids).every((x) => x.route.type !== 'metro'));
  // Night lines are drawn in black.
  const night = core.stops.find((s) => linesAt(core, [s.id]).some((r) => r.night));
  const nids = [night.id];
  const nroutes = Object.fromEntries(linesAt(core, nids).map((r) => [r.id, json(`route/${r.id}.json`)]));
  const n = selectionRoutes(core, nroutes, nids).find((x) => x.route.night);
  assert.equal(n?.color, '#231F20');
});

test('the surface stops show from zoom 11, below the opening zoom 12', () => {
  assert.ok(STOPS_MIN_ZOOM <= 12);
});
