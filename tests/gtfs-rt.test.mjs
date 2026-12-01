import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFeed, encodeFeed, translated } from '../site/js/gtfs-rt.js';
import { readFields, Writer, VARINT, LEN } from '../site/js/pb.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const snap = (n) => new Uint8Array(readFileSync(join(root, 'site', 'data', 'rt-sample', n + '.bin')));
const hasUnknown = (o) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v)).includes('"_unknown"');

// The expected counts were taken once from a separate decoder written in Python, not from
// site/js/gtfs-rt.js, so that this test checks the JavaScript decoder against an outside reading.
test('vehicle positions snapshot: 219 vehicles', () => {
  const f = decodeFeed(snap('vehicle-positions'));
  assert.equal(f.header.gtfs_realtime_version, '2.0');
  assert.equal(f.header.incrementality, 'FULL_DATASET');
  assert.equal(f.header.timestamp, 1795984740);
  const vp = f.entity.filter((e) => e.vehicle);
  assert.equal(vp.length, 219);
  assert.equal(vp.filter((e) => e.vehicle.trip?.trip_id).length, 219);
  for (const e of vp) {
    const p = e.vehicle.position;
    assert.ok(p.latitude > 42.4 && p.latitude < 43 && p.longitude > 23 && p.longitude < 23.7, e.id);
    assert.ok(typeof e.vehicle.stop_id === 'string');
    assert.ok(['INCOMING_AT', 'STOPPED_AT', 'IN_TRANSIT_TO'].includes(e.vehicle.current_status));
  }
  assert.equal(hasUnknown(f), false);
});

test('trip updates snapshot: 436 trips with 7,901 stop time updates', () => {
  const f = decodeFeed(snap('trip-updates'));
  const tu = f.entity.filter((e) => e.trip_update);
  assert.equal(tu.length, 436);
  const stus = tu.flatMap((e) => e.trip_update.stop_time_update);
  assert.equal(stus.length, 7901);
  assert.equal(stus.filter((u) => u.arrival?.time).length, 7901);
  assert.equal(stus.filter((u) => u.departure?.time).length, 7901);
  assert.equal(hasUnknown(f), false);
});

test('alerts snapshot: 32 alerts in Bulgarian and English', () => {
  const f = decodeFeed(snap('alerts'));
  const al = f.entity.filter((e) => e.alert);
  assert.equal(al.length, 32);
  const causes = {};
  for (const e of al) causes[e.alert.cause] = (causes[e.alert.cause] ?? 0) + 1;
  assert.deepEqual(causes, { MAINTENANCE: 21, OTHER_CAUSE: 8, WEATHER: 3 });
  for (const e of al) {
    assert.ok(e.alert.active_period.length >= 1);
    assert.ok(e.alert.informed_entity.every((s) => typeof s.route_id === 'string'));
    assert.deepEqual(e.alert.description_text.translation.map((t) => t.language), ['bg', 'en']);
  }
  assert.match(translated(al[0].alert.url, 'en'), /^https:\/\/sofiatraffic\.bg\//);
  assert.equal(hasUnknown(f), false);
});

test('entity counts agree with a schema-less parse', () => {
  for (const n of ['vehicle-positions', 'trip-updates', 'alerts']) {
    const raw = readFields(snap(n)).filter((x) => x.field === 2).length;
    assert.equal(decodeFeed(snap(n)).entity.length, raw, n);
  }
});

test('round trip decode -> encode -> decode preserves content (and bytes)', () => {
  for (const n of ['vehicle-positions', 'trip-updates', 'alerts']) {
    const bytes = snap(n);
    const a = decodeFeed(bytes);
    const again = encodeFeed(a);
    assert.deepEqual(decodeFeed(again), a, n);
    // the Sofia feeds write fields in field-number order, so even the bytes match
    assert.equal(Buffer.compare(Buffer.from(again), Buffer.from(bytes)), 0, n);
  }
});

test('unknown fields (e.g. extensions) survive a round trip', () => {
  const w = new Writer();
  const header = new Writer();
  header.tag(1, LEN); header.string('2.0');
  header.tag(1000, VARINT); header.varint(7); // extension range of FeedHeader
  w.tag(1, LEN); w.bytes(header.finish());
  const f = decodeFeed(w.finish());
  assert.equal(f.header.gtfs_realtime_version, '2.0');
  assert.deepEqual(f.header._unknown.map((u) => [u.field, u.wire, u.value]), [[1000, 0, 7n]]);
  assert.deepEqual(decodeFeed(encodeFeed(f)), f);
});

test('negative delays and enum names encode correctly', () => {
  const feed = {
    header: { gtfs_realtime_version: '2.0', incrementality: 'FULL_DATASET', timestamp: 1796019300 },
    entity: [{
      id: 't1',
      trip_update: {
        trip: { trip_id: 't1', start_date: '20261130', start_time: '25:01:00', schedule_relationship: 'SCHEDULED' },
        stop_time_update: [{ stop_sequence: 2, stop_id: 'M7', arrival: { delay: -45, time: 1796019255 }, schedule_relationship: 'SKIPPED' }],
      },
    }, {
      id: 'v1',
      vehicle: { current_status: 'STOPPED_AT', position: { latitude: 42.5, longitude: 23.25, bearing: 90, speed: 0 }, occupancy_status: 5 },
    }],
  };
  const back = decodeFeed(encodeFeed(feed));
  assert.equal(back.entity[0].trip_update.stop_time_update[0].arrival.delay, -45);
  assert.equal(back.entity[0].trip_update.stop_time_update[0].schedule_relationship, 'SKIPPED');
  assert.equal(back.entity[1].vehicle.occupancy_status, 'FULL');
  assert.equal(back.entity[1].vehicle.position.speed, 0);
  assert.throws(() => encodeFeed({ header: { incrementality: 'SOMETIMES' } }), /unknown Incrementality/);
  assert.throws(() => encodeFeed({ header: { gtfs_realtime_version: '2.0', colour: 1 } }), /no field colour/);
});
