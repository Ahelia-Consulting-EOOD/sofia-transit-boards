// Tests of the vehicle motion on the map (site/js/rt/motion.js and the tracks
// of site/js/rt/vehicles.js): reports are placed on the trip's shape, the
// drawn position moves along the shape between two reports, never backwards,
// stands where the vehicle stands and is never extrapolated past the newest
// report. The city data is the stored sample of 29.11.2026; the metro feed is
// generated from the timetable as the site does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFeed } from '../site/js/gtfs-rt.js';
import { buildFeeds } from '../site/js/metro-rt.js';
import {
  prepareTrack, placeStops, projectOnTrack, pointAt, distanceM, createTracker, createClockSkew,
  SNAP_M, JUMP_M, DELAY_S,
} from '../site/js/rt/motion.js';
import { vehicleItems, cityTrack, metroTrack } from '../site/js/rt/vehicles.js';
import { loadData } from '../tools/metro-rt.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = loadData();
const { core } = data;
const json = (p) => JSON.parse(readFileSync(join(root, 'site', 'data', p), 'utf8'));
const vp = decodeFeed(new Uint8Array(readFileSync(join(root, 'site', 'data', 'rt-sample', 'vehicle-positions.bin'))));

// An L-shaped street: about 1,110 m east, then about 1,110 m north. The
// straight line between a point on each leg cuts the corner block.
const L_PTS = [[42.7, 23.3], [42.7, 23.3136], [42.71, 23.3136]];
const lTrack = () => prepareTrack(L_PTS);
const at = (track, s) => { const q = pointAt(track, s); return [q.lat, q.lon]; };

test('prepareTrack, pointAt and projectOnTrack agree on an L-shaped street', () => {
  const t = lTrack();
  assert.ok(Math.abs(t.length - 2224) < 10, `length ${t.length}`);
  const q = pointAt(t, 500);
  assert.ok(Math.abs(q.bearing - 90) < 1);
  assert.ok(Math.abs(pointAt(t, 1700).bearing) < 1 || Math.abs(pointAt(t, 1700).bearing - 360) < 1);
  const p = projectOnTrack(t, q.lat, q.lon);
  assert.ok(Math.abs(p.s - 500) < 0.5 && p.dist < 0.5);
  // A window that excludes the true place returns its nearest end.
  assert.ok(Math.abs(projectOnTrack(t, q.lat, q.lon, 800, 900).s - 800) < 0.5);
  assert.equal(projectOnTrack(t, q.lat, q.lon, 900, 800), null);
  assert.equal(prepareTrack([[42.7, 23.3]]), null);
});

test('placeStops places each stop at or after the previous one', () => {
  // Out and back on the same street: the return stop at the start of the
  // street must land on the way back, not on the way out.
  const t = prepareTrack([[42.7, 23.3], [42.7, 23.31], [42.7, 23.3]]);
  const m = placeStops(t, [
    { id: 'a', lat: 42.7, lon: 23.3 }, { id: 'b', lat: 42.7, lon: 23.31 }, { id: 'c', lat: 42.7, lon: 23.302 },
  ]);
  assert.equal(m.get('a'), 0);
  assert.ok(Math.abs(m.get('b') - t.length / 2) < 1);
  assert.ok(m.get('c') > m.get('b'));
});

test('between two reports the vehicle moves along the street, not across the block', () => {
  const t = lTrack();
  const tr = createTracker();
  const s0 = t.cum[1] - 200; // 200 m before the corner, to 200 m after it
  const [a, b] = [at(t, s0), at(t, s0 + 400)];
  tr.report('v', { t: 100, lat: a[0], lon: a[1], track: t });
  tr.report('v', { t: 110, lat: b[0], lon: b[1], track: t });
  for (let T = 100; T <= 110; T += 0.5) {
    const p = tr.position('v', T);
    const on = projectOnTrack(t, p.lat, p.lon);
    assert.ok(on.dist < 0.5, `off the street by ${on.dist} m at ${T}`);
    assert.ok(Math.abs(on.s - (s0 + (T - 100) * 40)) < 1, `at ${T}: s ${on.s}`);
  }
  // Half way it is on the corner, which the straight line misses by about 140 m.
  const mid = tr.position('v', 105);
  const corner = L_PTS[1];
  assert.ok(distanceM([mid.lat, mid.lon], corner) < 2);
  assert.ok(tr.position('v', 105).moving);
});

test('the position never goes backwards, and a vehicle reported in place stands', () => {
  const t = lTrack();
  const tr = createTracker();
  const seq = [[0, 400], [5, 450], [10, 430], [15, 430], [20, 500]];
  for (const [dt, s] of seq) { const p = at(t, s); tr.report('v', { t: 1000 + dt, lat: p[0], lon: p[1], track: t }); }
  let prev = -1;
  for (let T = 1000; T <= 1020; T += 0.25) {
    const p = tr.position('v', T);
    const s = projectOnTrack(t, p.lat, p.lon).s;
    assert.ok(s >= prev - 0.01, `backwards at ${T}: ${s} < ${prev}`);
    prev = s;
  }
  // 430 after 450 is GPS noise: the vehicle stands at 450 from 5 to 15 s.
  const s5 = projectOnTrack(t, tr.position('v', 1005).lat, tr.position('v', 1005).lon).s;
  const s12 = tr.position('v', 1012);
  assert.ok(Math.abs(projectOnTrack(t, s12.lat, s12.lon).s - s5) < 0.01);
  assert.equal(s12.moving, false);
});

test('nothing is extrapolated: before the first and after the newest report the vehicle holds', () => {
  const t = lTrack();
  const tr = createTracker();
  const [a, b] = [at(t, 100), at(t, 200)];
  tr.report('v', { t: 50, lat: a[0], lon: a[1], track: t });
  tr.report('v', { t: 60, lat: b[0], lon: b[1], track: t });
  assert.ok(distanceM([tr.position('v', 10).lat, tr.position('v', 10).lon], a) < 0.5);
  assert.ok(distanceM([tr.position('v', 600).lat, tr.position('v', 600).lon], b) < 0.5);
  assert.equal(tr.position('v', 600).moving, false);
  assert.equal(tr.position('nobody', 55), null);
  // An older or repeated report is ignored.
  tr.report('v', { t: 55, lat: a[0], lon: a[1], track: t });
  tr.report('v', { t: 60, lat: a[0], lon: a[1], track: t });
  assert.equal(tr.reports('v').length, 2);
  tr.retain(new Set());
  assert.equal(tr.reports('v').length, 0);
});

test('a report far off its shape is kept as it is, and a jump is not animated', () => {
  const t = lTrack();
  const tr = createTracker();
  const a = at(t, 300);
  tr.report('v', { t: 0, lat: a[0], lon: a[1], track: t });
  tr.report('v', { t: 5, lat: a[0] + 0.001, lon: a[1], track: t }); // about 111 m north of the street
  const r = tr.reports('v');
  assert.equal(r[1].track, null);
  assert.ok(r[1].lat > a[0] + 0.0009);
  assert.ok(111 > SNAP_M);
  const far = [a[0] + 0.03, a[1]]; // about 3.3 km away
  tr.report('v', { t: 10, lat: far[0], lon: far[1], track: null });
  assert.equal(tr.reports('v')[2].jump, true);
  assert.ok(distanceM(a, far) > JUMP_M);
  // Between the second and the third report it stays at the second until the jump.
  const p = tr.position('v', 9.9);
  assert.ok(Math.abs(p.lat - r[1].lat) < 1e-9);
});

test('the first report is placed before the next stop, not on the way back', () => {
  // Out along a street and back on a parallel one 11 m away.
  const t = prepareTrack([[42.7, 23.3], [42.7, 23.31], [42.7001, 23.31], [42.7001, 23.3]]);
  t.stops = placeStops(t, [{ id: 'end', lat: 42.7, lon: 23.31 }]);
  const tr = createTracker();
  // 9 m north of the way out, 2 m south of the way back.
  tr.report('v', { t: 0, lat: 42.70008, lon: 23.305, track: t, nextStop: 'end' });
  assert.ok(tr.reports('v')[0].s < t.stops.get('end'));
  const u = createTracker();
  u.report('v', { t: 0, lat: 42.70008, lon: 23.305, track: t });
  assert.ok(u.reports('v')[0].s > t.stops.get('end'));
});

test('city vehicles of the sample lie on the shape of their trip', () => {
  const items = vehicleItems(vp, core);
  let withTrack = 0, near = 0;
  const files = new Map();
  for (const it of items) {
    if (!it.routeId) continue;
    if (!files.has(it.routeId)) {
      const p = `route/${it.routeId}.json`;
      files.set(it.routeId, existsSync(join(root, 'site', 'data', p)) ? json(p) : null);
    }
    const track = cityTrack(core, files.get(it.routeId), it.tripId);
    if (!track) continue;
    withTrack++;
    if (projectOnTrack(track, it.lat, it.lon).dist <= SNAP_M) near++;
    assert.equal(cityTrack(core, files.get(it.routeId), it.tripId), track, 'cached');
  }
  assert.ok(withTrack > 0.9 * items.length, `${withTrack} of ${items.length} have a track`);
  assert.ok(near > 0.9 * withTrack, `${near} of ${withTrack} within ${SNAP_M} m`);
  assert.equal(cityTrack(core, null, 'x'), null);
});

test('metro: interpolating the generated feed reproduces the trains between two feeds', () => {
  const metro = json('metro.json');
  const t0 = Date.parse('2026-11-30T08:15:00+02:00');
  const feedAt = (ms) => vehicleItems(decodeFeed(buildFeeds(data, ms).vehiclePositions), core, { src: 'metro' });
  const tr = createTracker();
  for (const ms of [t0, t0 + 5000, t0 + 10000]) {
    for (const it of feedAt(ms)) {
      assert.equal(it.src, 'metro');
      tr.report(it.key, { t: it.ts, lat: it.lat, lon: it.lon, track: metroTrack(core, metro, it.tripId), nextStop: it.stopId });
    }
  }
  const truth = feedAt(t0 + 7000);
  let worst = 0;
  for (const it of truth) {
    if (tr.reports(it.key).length < 3) continue;
    assert.ok(tr.reports(it.key).every((r) => r.track), `${it.key} off its track`);
    const p = tr.position(it.key, t0 / 1000 + 7);
    worst = Math.max(worst, distanceM([p.lat, p.lon], [it.lat, it.lon]));
  }
  // Trains move at constant speed between stations and stand at them, so the
  // interpolation is exact except where a train starts or stops within the
  // 5 s; at this moment the worst train is 0.3 m off.
  assert.ok(worst < 5, `worst ${worst} m`);
  assert.equal(metroTrack(core, metro, 'no-such-trip'), null);
});

test('vehicleItems falls back to the header time and names its source', () => {
  const feed = { header: { timestamp: 1764448740 }, entity: [{ id: 'e', vehicle: { position: { latitude: 42.7, longitude: 23.3 } } }] };
  const [it] = vehicleItems(feed, core, { src: 'metro' });
  assert.deepEqual([it.ts, it.src, it.key], [1764448740, 'metro', 'e']);
  assert.equal(vehicleItems(feed, core)[0].src, 'city');
  assert.ok(DELAY_S.city > DELAY_S.metro);
});

test('createClockSkew keeps the largest header-minus-receive offset', () => {
  const s = createClockSkew(3);
  assert.equal(s.value, 0);
  s.add(100, 100500); s.add(200, 200900); s.add(NaN, 0);
  assert.equal(s.value, -0.5);
  s.add(300, 300100); s.add(400, 400200); s.add(500, 500300);
  assert.ok(Math.abs(s.value - -0.1) < 1e-9);
});
