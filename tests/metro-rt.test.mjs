import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildFeeds, buildFeedMessages, serviceDayBase, serviceActive, preparePattern, bearing, localDate,
  HORIZON_S, HALF_DWELL_S, INCOMING_S,
} from '../site/js/metro-rt.js';
import { decodeFeed } from '../site/js/gtfs-rt.js';
import { stopArrivals, normalTerminals } from '../site/js/metro-board-data.js';
import { loadData } from '../tools/metro-rt.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = loadData();
const { core, services, metro } = data;
const at = (iso) => Date.parse(iso);
const sec = (iso) => Date.parse(iso) / 1000;
const feedsAt = (iso) => {
  const f = buildFeeds(data, at(iso));
  return { tu: decodeFeed(f.tripUpdates), vp: decodeFeed(f.vehiclePositions) };
};
const stopById = new Map(core.stops.map((s) => [s.id, s]));
const dateIdx = new Map(core.dates.map((d, k) => [d, k]));
// Independent of serviceActive(): the whole mask as one BigInt.
const activeBig = (sv, date) => ((BigInt('0x' + services.bits[sv]) >> BigInt(dateIdx.get(date))) & 1n) === 1n;
const lc = (x) => x.toLocaleLowerCase('bg');
const metroStop = (name) => {
  const s = core.stops.find((x) => x.station && lc(x.name) === lc(name));
  assert.ok(s, 'metro platform ' + name);
  return s;
};

test('service day starts at local noon minus 12 hours (GTFS), also on DST days', () => {
  assert.equal(serviceDayBase('20261130'), sec('2026-11-30T00:00:00+02:00'));
  assert.equal(serviceDayBase('20270715'), sec('2027-07-15T00:00:00+03:00'));
  // spring forward 28 March 2027: noon EEST minus 12 h = 23:00 EET on the 27th
  assert.equal(serviceDayBase('20270328'), sec('2027-03-27T23:00:00+02:00'));
  // fall back 31 October 2027: noon EET minus 12 h = 01:00 EEST on the 31st
  assert.equal(serviceDayBase('20271031'), sec('2027-10-31T01:00:00+03:00'));
  assert.equal(localDate(at('2026-11-30T23:59:59+02:00')), '20261130');
  assert.equal(localDate(at('2026-11-30T22:30:00Z')), '20261201');
});

test('service mask bits agree with a BigInt reading of services.json', () => {
  for (let sv = 0; sv < services.bits.length; sv += 7) {
    for (let k = 0; k < core.dates.length; k += 13) {
      assert.equal(serviceActive(services, sv, k), activeBig(sv, core.dates[k]), `${sv}/${k}`);
    }
  }
});

test('every station lies on its pattern shape', () => {
  for (const p of metro.patterns) {
    const g = preparePattern(p, metro.shapes, core.stops);
    assert.ok(Math.max(...g.offset) < 60, `${p.shape}: station ${Math.max(...g.offset).toFixed(1)} m from shape`);
    for (let i = 1; i < g.at.length; i++) assert.ok(g.at[i] > g.at[i - 1], p.shape);
  }
});

// The oracle is site/data/stop/<id>.json, a separate file built from the same
// GTFS, with explicit UTC offsets instead of the module's time-zone code.
function scheduledDepartures(stopId, fromS, toS, dayIsos) {
  const groups = JSON.parse(readFileSync(join(root, 'site', 'data', 'stop', stopId + '.json'), 'utf8')).g;
  const out = [];
  for (const [date, midnightIso] of dayIsos) {
    const base = sec(midnightIso);
    for (const g of groups) {
      for (const [sv, times] of Object.entries(g.s)) {
        if (!activeBig(+sv, date)) continue;
        for (const t of times) {
          if (base + t >= fromS && base + t <= toS) {
            out.push({ route: core.routes[g.r].id, head: lc(core.heads[g.h].bg), time: base + t });
          }
        }
      }
    }
  }
  return out.sort((a, b) => a.time - b.time || a.route.localeCompare(b.route));
}

function feedDepartures(tu, stopId, nowS, toS) {
  const b = stopArrivals(tu, core, stopId, nowS * 1000, { perGroup: Infinity });
  return b.groups.flatMap((g) => g.departures.map((d) => ({ route: g.routeId, head: lc(g.destination.bg), time: d.time })))
    .filter((d) => d.time <= toS)
    .sort((a, b) => a.time - b.time || a.route.localeCompare(b.route));
}

const DAYS_NOV30 = [['20261129', '2026-11-29T00:00:00+02:00'], ['20261130', '2026-11-30T00:00:00+02:00']];

test('next M1 train from Сливница towards Бизнес парк equals the timetable', () => {
  const iso = '2026-11-30T08:15:00+02:00';
  const nowS = sec(iso);
  const { tu } = feedsAt(iso);
  const sched = scheduledDepartures('M1', nowS - HALF_DWELL_S, nowS + 7200, DAYS_NOV30)
    .filter((d) => d.route === 'M1' && d.head === 'бизнес парк');
  const board = stopArrivals(tu, core, 'M1', at(iso));
  const g = board.groups.find((x) => x.routeId === 'M1' && lc(x.destination.bg) === 'бизнес парк');
  assert.ok(g, 'group M1 -> Бизнес парк');
  assert.equal(g.departures[0].time, sched[0].time);
  assert.equal(g.departures[0].minutes, Math.floor((sched[0].time - nowS) / 60));
  assert.equal(g.shortTurn, false);
});

test('all departures within the next hour equal the timetable at several stations and moments', () => {
  const moments = [
    '2026-11-30T05:10:00+02:00', '2026-11-30T08:15:00+02:00', '2026-11-30T13:47:31+02:00',
    '2026-11-30T21:05:00+02:00', '2026-11-30T23:40:00+02:00',
  ];
  const stops = ['Сливница', 'Сердика', 'Сердика II', 'Орлов мост', 'Бизнес парк', 'Горна баня', 'Летище София', 'Витоша'];
  let compared = 0;
  for (const iso of moments) {
    const nowS = sec(iso);
    const { tu } = feedsAt(iso);
    for (const name of stops) {
      const id = metroStop(name).id;
      const toS = nowS + HORIZON_S;
      const exp = scheduledDepartures(id, nowS - HALF_DWELL_S, toS, [...DAYS_NOV30, ['20261201', '2026-12-01T00:00:00+02:00']]);
      const got = feedDepartures(tu, id, nowS, toS);
      assert.deepEqual(got, exp, `${name} at ${iso}`);
      compared += exp.length;
    }
  }
  assert.ok(compared > 300, `compared ${compared} departures`);
});

test('nothing is produced in the night gap', () => {
  for (const iso of ['2026-11-30T01:30:00+02:00', '2026-11-30T02:30:00+02:00', '2026-12-01T03:00:00+02:00']) {
    const { tu, vp } = feedsAt(iso);
    assert.equal(tu.entity, undefined, iso);
    assert.equal(vp.entity, undefined, iso);
    assert.equal(tu.header.timestamp, sec(iso));
    const board = stopArrivals(tu, core, metroStop('Сердика').id, at(iso));
    assert.equal(board.noFurtherTrains, true);
  }
});

test('trains after midnight belong to the previous service day', () => {
  const iso = '2026-12-01T00:30:00+02:00'; // Monday night, local date already Tuesday
  const { tu, vp } = feedsAt(iso);
  assert.ok(tu.entity.length > 0 && vp.entity.length > 0);
  for (const e of tu.entity) assert.equal(e.trip_update.trip.start_date, '20261130');
  assert.ok(tu.entity.some((e) => e.trip_update.trip.start_time >= '24:00:00'), 'a trip starting after 24:00');
  // the times are those of the 30 November timetable, shifted by its own midnight
  const nowS = sec(iso);
  let compared = 0;
  for (const stop of core.stops.filter((x) => x.station)) {
    const exp = scheduledDepartures(stop.id, nowS - HALF_DWELL_S, nowS + HORIZON_S,
      [['20261130', '2026-11-30T00:00:00+02:00'], ['20261201', '2026-12-01T00:00:00+02:00']]);
    assert.deepEqual(feedDepartures(tu, stop.id, nowS, nowS + HORIZON_S), exp, stop.name);
    compared += exp.length;
  }
  assert.ok(compared > 0);
});

function firstTripOn(date) {
  let best = null;
  for (const t of metro.trips) if (activeBig(t[2], date) && (!best || t[4][0] < best[4][0])) best = t;
  return best;
}
function lastArrivalOn(date) {
  return Math.max(...metro.trips.filter((t) => activeBig(t[2], date)).map((t) => t[3][t[3].length - 1]));
}
const clock = (s) => [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');

test('daylight saving changes keep wall-clock times', () => {
  // spring forward: the first train of 28 March 2027 runs at its timetable clock time in EEST
  for (const [date, isoDay, off] of [['20270328', '2027-03-28', '+03:00'], ['20271031', '2027-10-31', '+02:00']]) {
    const first = firstTripOn(date);
    const expected = sec(`${isoDay}T${clock(first[4][0])}${off}`);
    const m = buildFeedMessages(data, (expected - 600) * 1000);
    const e = m.tripUpdates.entity.find((x) => x.id === first[0]);
    assert.ok(e, `${date}: first trip in feed`);
    assert.equal(e.trip_update.stop_time_update[0].departure.time, expected, date);
  }
  // the last train of 30 October 2027 arrives after midnight, still in EEST
  const last = lastArrivalOn('20271030');
  const expectedLast = sec(`2027-10-31T${clock(last)}+03:00`);
  const m = buildFeedMessages(data, (expectedLast - 60) * 1000);
  const times = m.tripUpdates.entity.flatMap((e) => e.trip_update.stop_time_update.map((u) => u.arrival?.time ?? 0));
  assert.equal(Math.max(...times), expectedLast);
});

test('vehicle positions follow the timetable', () => {
  const iso = '2026-11-30T08:15:00+02:00';
  const nowS = sec(iso);
  const { tu, vp } = feedsAt(iso);
  // independent count of trains on the line: first departure - dwell <= now <= last arrival + dwell
  let expected = 0;
  for (const t of metro.trips) {
    for (const [date, mid] of DAYS_NOV30) {
      if (!activeBig(t[2], date)) continue;
      const base = sec(mid);
      if (base + t[4][0] - HALF_DWELL_S <= nowS && nowS <= base + t[3][t[3].length - 1] + HALF_DWELL_S) expected++;
    }
  }
  assert.equal(vp.entity.length, expected);
  assert.ok(expected > 30);
  const tuIds = new Set(tu.entity.map((e) => e.id));
  for (const e of vp.entity) {
    const v = e.vehicle;
    assert.ok(tuIds.has(e.id), 'every running train has a trip update');
    assert.equal(v.timestamp, nowS);
    const trip = metro.trips.find((t) => t[0] === v.trip.trip_id);
    const pat = metro.patterns[trip[1]];
    const idx = v.current_stop_sequence - 1;
    assert.equal(v.stop_id, core.stops[pat.stops[idx]].id);
    const t = sec('2026-11-30T00:00:00+02:00') + trip[4][idx];
    const stop = stopById.get(v.stop_id);
    if (v.current_status === 'STOPPED_AT') {
      assert.ok(Math.abs(nowS - t) <= HALF_DWELL_S);
      assert.equal(v.position.speed, 0);
      const d = Math.hypot((v.position.latitude - stop.lat) * 111195, (v.position.longitude - stop.lon) * 81800);
      assert.ok(d < 60, `standing train ${d.toFixed(0)} m from its station`);
    } else {
      assert.ok(t > nowS, 'moving towards a station still ahead');
      assert.equal(v.current_status, t - nowS <= INCOMING_S ? 'INCOMING_AT' : 'IN_TRANSIT_TO');
      assert.ok(v.position.speed > 3 && v.position.speed < 30, `speed ${v.position.speed}`);
      // heading roughly towards the next station
      const toStop = bearing([v.position.latitude, v.position.longitude], [stop.lat, stop.lon]);
      const diff = Math.abs(((v.position.bearing - toStop + 540) % 360) - 180);
      assert.ok(diff < 90, `bearing off by ${diff.toFixed(0)} degrees`);
    }
    assert.ok(v.position.bearing >= 0 && v.position.bearing < 360);
  }
});

test('trip updates list only the remaining stops, in order', () => {
  const iso = '2026-11-30T17:42:13+02:00';
  const nowS = sec(iso);
  const { tu } = feedsAt(iso);
  for (const e of tu.entity) {
    const u = e.trip_update;
    assert.equal(u.timestamp, nowS);
    assert.equal(u.trip.schedule_relationship, 'SCHEDULED');
    const trip = metro.trips.find((t) => t[0] === u.trip.trip_id);
    const n = trip[3].length;
    const stus = u.stop_time_update;
    assert.equal(stus[stus.length - 1].stop_sequence, n, 'the terminal is always present');
    assert.equal(stus[stus.length - 1].departure, undefined);
    let prev = -Infinity;
    for (const s of stus) {
      const time = s.departure?.time ?? s.arrival.time;
      assert.ok(time + HALF_DWELL_S >= nowS, 'no departed stops');
      assert.ok(time > prev);
      prev = time;
      if (s.stop_sequence === 1) assert.equal(s.arrival, undefined);
      if (s.arrival && s.departure) assert.equal(s.arrival.time, s.departure.time);
    }
    const first = sec('2026-11-30T00:00:00+02:00') + trip[4][0];
    assert.ok(first - nowS <= HORIZON_S);
  }
});

test('short-turn trains are flagged and normal terminals are not', () => {
  assert.deepEqual([...normalTerminals(core.routes.find((r) => r.id === 'M1'))], ['бизнес парк', 'сливница']);
  // an M3 trip to Овча купел on 30 November, watched from its second station
  const pat = metro.patterns.findIndex((p) => lc(core.heads[p.h].bg) === 'овча купел');
  const trip = metro.trips.find((t) => t[1] === pat && activeBig(t[2], '20261130') && t[4][0] > 6 * 3600);
  const stopId = core.stops[metro.patterns[pat].stops[1]].id;
  const depS = sec('2026-11-30T00:00:00+02:00') + trip[4][1];
  const { tu } = feedsAt(new Date((depS - 120) * 1000).toISOString());
  const board = stopArrivals(tu, core, stopId, (depS - 120) * 1000, { perGroup: 10 });
  const st = board.groups.find((g) => lc(g.destination.bg) === 'овча купел');
  assert.ok(st && st.shortTurn, 'Овча купел is a short turn');
  assert.ok(st.departures.some((d) => d.tripId === trip[0]));
  for (const g of board.groups) if (lc(g.destination.bg) !== 'овча купел') assert.equal(g.shortTurn, false, g.destination.bg);
});

test('arriving flag and minutes', () => {
  const iso = '2026-11-30T08:15:00+02:00';
  const { tu } = feedsAt(iso);
  const g = stopArrivals(tu, core, 'M1', at(iso)).groups.find((x) => x.routeId === 'M1');
  const t = g.departures[0].time;
  const b1 = stopArrivals(tu, core, 'M1', (t - 20) * 1000).groups.find((x) => x.routeId === 'M1');
  assert.equal(b1.departures[0].arriving, true);
  assert.equal(b1.departures[0].minutes, 0);
  const b2 = stopArrivals(tu, core, 'M1', (t - 90) * 1000).groups.find((x) => x.routeId === 'M1');
  assert.equal(b2.departures[0].arriving, false);
  assert.equal(b2.departures[0].minutes, 1);
  // gone once the dwell after the scheduled time is over
  const b3 = stopArrivals(tu, core, 'M1', (t + HALF_DWELL_S + 1) * 1000).groups.find((x) => x.routeId === 'M1');
  assert.notEqual(b3.departures[0].time, t);
});

test('a train terminating at the stop is not shown as a departure', () => {
  const iso = '2026-11-30T08:15:00+02:00';
  const { tu } = feedsAt(iso);
  const board = stopArrivals(tu, core, 'M1', at(iso), { perGroup: Infinity });
  assert.ok(board.groups.every((g) => g.destinationId !== 'M1'));
});
