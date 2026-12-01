// Tests of the line colours by Gergin Borisov's answer 12 of 1 December 2026:
// buses dark red, excursion bus lines dark green, night lines black,
// trolleybuses light blue, trams orange; the metro lines keep their own
// colours. The excursion lines are X43 and X50, which the city data tells
// apart only by their colour 006838 (pipeline/build_data.py). The data is the
// generated site data for Saturday 5.12.2026.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, timetable } from '../site/js/data.js';
import { selectionStopIds, linesAt } from '../site/js/schedule.js';
import { MODE_COLOR, surfaceKind, surfaceColor } from '../site/js/mode-colors.js';
import { selectionRoutes, servedPoles } from '../site/js/map.js';
import { stopBoards } from '../site/js/static/stop-model.js';
import { posterModel, posterStopIds } from '../site/js/static/poster-model.js';
import { vehicleItems } from '../site/js/rt/vehicles.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'site', 'data');
const readJson = (p) => {
  const f = join(dataDir, decodeURIComponent(p));
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const store = createStore(async (p) => readJson(p));
const core = await store.core();
const services = await store.services();
const connect = await store.connect();
const DATE = '20261205';   // Saturday: X43 runs on rest days only
const files = (ids) => Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) })));
const route = (short, type = null) => core.routes.find((r) => r.short === short && (!type || r.type === type));

test('the colour of each kind of surface line', () => {
  assert.deepEqual(MODE_COLOR, { tram: '#F7931D', trolley: '#28AAE1', bus: '#BF1E2D', excursion: '#006838', night: '#231F20' });
  assert.deepEqual([route('X43'), route('X50'), route('X1'), route('309'), route('N2'), route('6', 'trolley'), route('7', 'tram')]
    .map(surfaceKind), ['excursion', 'excursion', 'bus', 'bus', 'night', 'trolley', 'tram']);
  // the dark green of the boards is the colour of the excursion lines in the city data
  assert.equal(surfaceColor(route('X43')), '#' + route('X43').color);
  assert.equal(surfaceColor({ type: 'bus', night: true, excursion: true }), MODE_COLOR.night);
});

test('the stylesheet colours an excursion line dark green, on the R810 boards too', () => {
  const css = readFileSync(join(root, 'site', 'css', 'boards.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /--p-excursion:\s*#006838;/);
  const rule = /([^{}]+)\{\s*--mode:\s*var\(--p-excursion\);\s*\}/.exec(css);
  assert.ok(rule, 'no rule sets the excursion colour');
  const sels = rule[1].split(',').map((s) => s.trim());
  for (const s of ['.excursion', '.bus.excursion', '.r810 .bus.excursion']) assert.ok(sels.includes(s), s);
  // the excursion rule comes after the R810 bus rule of the same specificity
  assert.ok(css.indexOf(rule[0]) > css.indexOf('.r810 .bus, .r810.bus'));
});

test('map: the course of X43 at 0328 is dark green and the pole of X43 alone is an excursion pole', () => {
  const ids = selectionStopIds(core, 'stop', '0328');
  const routes = Object.fromEntries(linesAt(core, ids).map((r) => [r.id, readJson(`route/${r.id}.json`)]));
  const color = Object.fromEntries(selectionRoutes(core, routes, ids).map((x) => [x.route.short, x.color]));
  assert.equal(color.X43, MODE_COLOR.excursion);
  assert.equal(color['309'], MODE_COLOR.bus);
  const poles = new Map(servedPoles(core).map((p) => [p.code, p.mode]));
  assert.equal(poles.get('6439'), 'excursion', 'пл. Св. Александър Невски: X43 by day, N3 and N4 by night');
  assert.equal(poles.get('1059'), 'bus', 'МС Сливница 05: X43 with the buses 81 and 309');
});

test('stop board of X43 at МС Сливница 05 (1059): the band and the line are dark green', async () => {
  const tt = await timetable(store, 'stop', '1059', DATE);
  const boards = stopBoards({ core, services, connect, files: await files(tt.stopIds), routes: tt.routes, date: DATE });
  const x = boards.filter((b) => b.route.short === 'X43');
  assert.ok(x.length > 0);
  assert.ok(x.every((b) => b.excursion && b.mode === 'bus' && !b.night));
  assert.ok(boards.filter((b) => b.route.short !== 'X43').every((b) => !b.excursion));
});

test('poster of Сливница (M1St): the X43 items are excursion items', async () => {
  const ids = posterStopIds(connect, 'M1St');
  const pf = await files(ids);
  const routes = {};
  for (const { file } of pf) for (const g of file?.g ?? []) routes[core.routes[g.r].id] = await store.route(core.routes[g.r].id);
  const m = posterModel({ core, services, connect, stationId: 'M1St', date: DATE, files: pf, routes });
  const items = m.rows.flatMap((r) => r.items);
  assert.ok(items.some((it) => it.short === 'X43'));
  assert.ok(items.every((it) => it.excursion === (it.short === 'X43')));
});

test('vehicle markers carry the excursion flag', () => {
  const x = route('X43');
  const feed = { header: { timestamp: 1764500000 }, entity: [
    { id: '1', vehicle: { trip: { route_id: x.id }, position: { latitude: 42.7, longitude: 23.3 }, vehicle: { id: 'v1' } } },
    { id: '2', vehicle: { trip: { route_id: route('309').id }, position: { latitude: 42.7, longitude: 23.31 }, vehicle: { id: 'v2' } } },
  ] };
  const items = vehicleItems(feed, core);
  assert.deepEqual(items.map((it) => [it.short, it.excursion, surfaceColor(it)]),
    [['X43', true, MODE_COLOR.excursion], ['309', false, MODE_COLOR.bus]]);
});
