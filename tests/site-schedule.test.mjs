// Tests of the site's data layer (site/js/schedule.js, data.js, search.js,
// state.js, clock.js) against the real files in site/data/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  indexCore, selectableDates, dayType, dateIndex, departuresByHead, departuresByDirection,
  hourGrid, headwayBands, METRO_PERIODS, patternStops, metroConnections, surfaceConnections,
  linesAt, selectionStopIds, firstLast, hhmm, weekday, HORIZON_MONTHS, horizonEnd, feedExpired,
  feedNotStarted, resolveDate,
} from '../site/js/schedule.js';
import { validityText, expiredText, expiredTextEn, expiredValidityText, horizonText, rejectedDateText, isCalendarDate } from '../site/js/validity.js';
import { createStore, timetable } from '../site/js/data.js';
import { buildSearchIndex, search } from '../site/js/search.js';
import { servedPoles } from '../site/js/map.js';
import { parseHash, formatHash } from '../site/js/state.js';
import { parseNow } from '../site/js/clock.js';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'data');
const readJson = (p) => {
  const f = join(dataDir, decodeURIComponent(p));
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const core = readJson('core.json');
const services = readJson('services.json');
const connect = readJson('connect.json');
const metro = readJson('metro.json');
const stopFile = (id) => ({ id, file: readJson(`stop/${id}.json`) });
const hmsToS = (s) => { const [h, m, x] = s.split(':').map(Number); return h * 3600 + m * 60 + x; };
const at = (iso) => Date.parse(iso);

test('platform M1 (Сливница) on Monday 30.11.2026: 129 departures of M1 to Бизнес парк and of M4 to Летище София', () => {
  const groups = departuresByHead(core, services, [stopFile('M1')], '20261130');
  const m1 = groups.find((g) => g.route.id === 'M1' && g.head.bg === 'Бизнес парк');
  const m4 = groups.find((g) => g.route.id === 'M4' && g.head.bg === 'Летище София');
  assert.equal(m1.departures.length, 129);
  assert.equal(m1.first, hmsToS('05:03:00'));
  assert.equal(m1.last, hmsToS('23:24:30'));
  assert.equal(m4.departures.length, 129);
  assert.equal(m4.first, hmsToS('04:55:00'));
  assert.equal(m4.last, hmsToS('23:03:00'));
  assert.deepEqual(firstLast(m1.departures), { first: m1.first, last: m1.last });
  assert.equal(groups.length, 2, 'only these two groups leave Сливница');
});

test('metro departures agree with the separate trip list in metro.json on several days', () => {
  // Independent of stop/<id>.json: count trips of metro.json that leave each platform.
  const dateIdx = new Map(core.dates.map((d, k) => [d, k]));
  const active = (sv, date) => ((BigInt('0x' + services.bits[sv]) >> BigInt(dateIdx.get(date))) & 1n) === 1n;
  let checked = 0;
  for (const date of ['20261130', '20261205', '20261224', '20270328', '20270706']) {
    for (const st of core.stations) {
      for (const pid of st.platforms) {
        const sIdx = core.stops.findIndex((s) => s.id === pid);
        const expected = new Map();
        for (const [, p, sv, , dep] of metro.trips) {
          const pat = metro.patterns[p];
          const j = pat.stops.indexOf(sIdx);
          if (j < 0 || j === pat.stops.length - 1 || !active(sv, date)) continue;
          const key = `${core.routes[pat.r].id}|${pat.h}`;
          if (!expected.has(key)) expected.set(key, []);
          expected.get(key).push(dep[j]);
        }
        const got = new Map(departuresByHead(core, services, [stopFile(pid)], date)
          .map((g) => [`${g.route.id}|${g.headIndex}`, g.departures.map((d) => d.t)]));
        assert.deepEqual([...got.keys()].sort(), [...expected.keys()].sort(), `${pid} ${date}`);
        for (const [k, v] of expected) { assert.deepEqual(got.get(k), v.sort((a, b) => a - b), `${pid} ${date} ${k}`); checked += v.length; }
      }
    }
  }
  assert.ok(checked > 20000, `only ${checked} departures compared`);
});

test('the day selector offers today in Europe/Sofia and the later dates up to three months ahead', () => {
  const all = core.dates;
  assert.equal(all.length, 366);
  assert.equal(HORIZON_MONTHS, 3);
  // On the evening of 29.11.2026 in Sofia: from today to 28.02.2027 (three months, February is shorter).
  const first = selectableDates(core, at('2026-11-29T23:30:00+02:00'));
  assert.equal(first[0], '20261129');
  assert.equal(first[first.length - 1], '20270228');
  assert.deepEqual(first, all.filter((x) => x <= '20270228'));
  // 22:30 UTC on 29.11 is already 30.11 in Sofia: 29.11 is past and disappears.
  const d = selectableDates(core, at('2026-11-29T22:30:00Z'));
  assert.equal(d[0], '20261130');
  assert.equal(d[d.length - 1], '20270228');
  // Mid-period: nothing before today, nothing after today + 3 months.
  const mid = selectableDates(core, at('2027-03-28T12:00:00+03:00'));
  assert.equal(mid[0], '20270328');
  assert.equal(mid[mid.length - 1], '20270628');
  assert.equal(mid.length, 93);
  // Near the end the horizon stops at the end of the feed, never after it.
  const late = selectableDates(core, at('2027-10-01T12:00:00+03:00'));
  assert.equal(late[0], '20271001');
  assert.equal(late[late.length - 1], core.feed.end);
  // Before the feed starts: its dates from the start, still only up to today + 3 months.
  const before = selectableDates(core, at('2026-11-01T12:00:00+02:00'));
  assert.equal(before[0], core.feed.start);
  assert.equal(before[before.length - 1], '20270201');
  // Last day and after the feed has expired.
  assert.deepEqual(selectableDates(core, at('2027-11-29T23:59:00+02:00')), ['20271129']);
  assert.deepEqual(selectableDates(core, at('2027-11-30T00:00:01+02:00')), []);
});

test('horizonEnd adds calendar months and keeps the day inside the month', () => {
  assert.equal(horizonEnd('20261201'), '20270301');
  assert.equal(horizonEnd('20261129'), '20270228');
  assert.equal(horizonEnd('20271130'), '20280229', 'leap year');
  assert.equal(horizonEnd('20270531'), '20270831');
  assert.equal(horizonEnd('20271031'), '20280131', 'across the year end');
  assert.equal(horizonEnd('20270115', 1), '20270215');
});

test('feedExpired is true from the day after core.feed.end in Europe/Sofia', () => {
  assert.equal(feedExpired(core, at('2026-12-01T12:00:00+02:00')), false);
  assert.equal(feedExpired(core, at('2027-11-29T23:59:59+02:00')), false);
  assert.equal(feedExpired(core, at('2027-11-29T22:00:01Z')), true, '00:00:01 on 30.11 in Sofia');
  assert.equal(feedExpired(core, at('2027-12-01T10:00:00+02:00')), true);
  assert.equal(feedExpired({ ...core, feed: {} }, at('2030-01-01T00:00:00Z')), false, 'no end date, no expiry');
});

test('the validity line names the start date, the version and the download day from core.feed', () => {
  assert.equal(core.feed.fetched, '2026-11-29T20:39:00Z');
  assert.equal(validityText(core.feed), 'Разписанието е валидно от 29.11.2026 г. по версия 1.2 на файла, изтеглен на 29.11.2026 г.');
  // The download day is the day in Sofia: 23:30 UTC on 29.11 is 30.11 there.
  assert.equal(validityText({ ...core.feed, fetched: '2026-11-29T23:30:00Z' }),
    'Разписанието е валидно от 29.11.2026 г. по версия 1.2 на файла, изтеглен на 30.11.2026 г.');
  // Without a recorded download date the line says so and invents nothing.
  const { fetched, ...noFetch } = core.feed;
  assert.equal(validityText(noFetch), 'Разписанието е валидно от 29.11.2026 г. по версия 1.2 на файла. Датата на изтегляне на файла не е записана.');
});

test('the expiry, horizon and rejected-date sentences', () => {
  assert.equal(expiredText(core.feed), 'Разписанието беше валидно до 29.11.2027 г. и вече е изтекло. Няма актуални данни.');
  assert.equal(expiredTextEn(core.feed), 'The timetable was valid until 29.11.2027 and has expired. No current data is available.');
  assert.equal(expiredValidityText(core.feed), 'Разписанието беше валидно от 29.11.2026 г. до 29.11.2027 г. по версия 1.2 на файла, изтеглен на 29.11.2026 г., и вече е изтекло. Няма актуални данни.');
  const { fetched, ...noFetch } = core.feed;
  assert.equal(expiredValidityText(noFetch), 'Разписанието беше валидно от 29.11.2026 г. до 29.11.2027 г. по версия 1.2 на файла и вече е изтекло. Няма актуални данни.');
  assert.equal(horizonText(), 'Изборът стига до три месеца напред, защото по-късните дати не са потвърдени от града.');
  assert.equal(rejectedDateText('20270601', '20261201'), 'Датата 01.06.2027 г. от адреса не се предлага, затова е показан денят 01.12.2026 г.');
  assert.equal(rejectedDateText('20270601', null), 'Датата 01.06.2027 г. от адреса не се предлага.');
  for (const t of [validityText(core.feed), expiredText(core.feed), horizonText()]) assert.ok(!/["«»]/.test(t), t);
});

test('a date from the address: offered dates are kept, others are replaced and reported', () => {
  const offered = ['20261201', '20261202'];
  assert.deepEqual(resolveDate('20261202', offered), { date: '20261202', rejected: null });
  assert.deepEqual(resolveDate('20261130', offered), { date: '20261201', rejected: '20261130' });
  assert.deepEqual(resolveDate('20269999', offered), { date: '20261201', rejected: '20269999' });
  assert.deepEqual(resolveDate(null, offered), { date: '20261201', rejected: null });
  assert.deepEqual(resolveDate('20261201', []), { date: null, rejected: '20261201' });
  // A value that is not a calendar date is quoted, never shown as a date such as 99.99.2026 г.
  assert.equal(isCalendarDate('20261201'), true);
  assert.equal(isCalendarDate('20280229'), true);
  for (const bad of ['20269999', '20260230', '20261300', '20261200', 'abc']) assert.equal(isCalendarDate(bad), false, bad);
  assert.equal(rejectedDateText('20269999', '20261201'), 'Стойността „20269999“ в адреса не е валидна дата, затова е показан денят 01.12.2026 г.');
  assert.equal(rejectedDateText('20260230', null), 'Стойността „20260230“ в адреса не е валидна дата.');
});

test('the feed has not started before its first date and is valid from that date on', () => {
  assert.equal(feedNotStarted(core, Date.parse('2026-11-28T23:59:00+02:00')), true);
  assert.equal(feedNotStarted(core, Date.parse('2026-11-29T00:00:00+02:00')), false);
  assert.equal(feedNotStarted({ feed: null }, 0), false);
});

test('day type comes from core.dayType', () => {
  assert.equal(dayType(core, '20261130'), 'work');
  assert.equal(dayType(core, '20261205'), 'rest');
  assert.equal(dayType(core, '20261224'), 'rest'); // a Thursday with the rest-day timetable
  assert.equal(dayType(core, '20261101'), null);
  assert.equal(dateIndex(core, '20261129'), 0);
  assert.equal(weekday('20261130'), 1);
});

test('directions group a line by the next stop; short workings join the main direction', () => {
  const routes = Object.fromEntries(['M1', 'M4'].map((id) => [id, readJson(`route/${id}.json`)]));
  for (const date of ['20261130', '20261205']) {
    const files = [stopFile('M5')]; // Константин Величков, shared by M1 and M4
    const heads = departuresByHead(core, services, files, date);
    const dirs = departuresByDirection(core, services, files, date, routes);
    assert.equal(dirs.reduce((n, d) => n + d.departures.length, 0), heads.reduce((n, g) => n + g.departures.length, 0));
    for (const d of dirs) {
      for (const dep of d.departures) {
        const pat = routes[d.route.id].patterns[dep.p];
        assert.equal(pat.stops[dep.i + 1], d.next);
      }
      assert.equal(d.heads.reduce((n, h) => n + h.count, 0), d.departures.length);
      assert.ok(d.departures.every((x, j, a) => j === 0 || a[j - 1].t <= x.t));
    }
    assert.equal(new Set(dirs.map((d) => d.key)).size, dirs.length);
    // Every head group lies inside exactly one direction.
    for (const g of heads) {
      const holders = dirs.filter((d) => d.route.id === g.route.id && d.heads.some((h) => h.headIndex === g.headIndex));
      assert.equal(holders.length, 1, `${g.route.id} → ${g.head.bg}`);
    }
  }
});

test('hour grid: service hours in order, hours past midnight after 23', () => {
  const g = departuresByHead(core, services, [stopFile('M1')], '20261130').find((x) => x.route.id === 'M1');
  const grid = hourGrid(g.departures);
  assert.equal(grid.reduce((n, r) => n + r.items.length, 0), 129);
  assert.equal(grid[0].label, '05');
  assert.deepEqual(grid[0].items[0], { min: 3, sec: 0, dep: g.departures[0] });
  const lastRow = grid[grid.length - 1];
  assert.equal(lastRow.label, '23');
  assert.deepEqual(lastRow.items.at(-1).min, 24);
  assert.equal(lastRow.items.at(-1).sec, 30);
  assert.ok(grid.every((r, j) => j === 0 || grid[j - 1].hour < r.hour));
  // After midnight: hour 24 is labelled 00 and comes last.
  const late = hourGrid([23 * 3600 + 50 * 60, 24 * 3600 + 4 * 60]);
  assert.deepEqual(late.map((r) => r.label), ['23', '00']);
  assert.equal(hhmm(24 * 3600 + 4 * 60 + 30), '00:04');
});

test('metro headway bands by period of the day', () => {
  const g = departuresByHead(core, services, [stopFile('M1')], '20261130').find((x) => x.route.id === 'M1');
  const bands = headwayBands(g.departures, METRO_PERIODS.work);
  assert.deepEqual(bands.map((b) => b.bg), ['Рано сутрин', 'Сутрин', 'През деня', 'Вечер']);
  assert.equal(bands[0].from, g.first);
  assert.equal(bands.at(-1).to, g.last);
  assert.equal(bands.reduce((n, b) => n + b.count, 0), 129);
  // Recompute one band by hand.
  const ts = g.departures.map((d) => d.t);
  const gaps = [];
  for (let j = 0; j + 1 < ts.length; j++) if (ts[j] >= 6.5 * 3600 && ts[j] < 10.5 * 3600) gaps.push(ts[j + 1] - ts[j]);
  assert.equal(bands[1].minS, Math.min(...gaps));
  assert.equal(bands[1].maxS, Math.max(...gaps));
  assert.equal(bands[1].minMin, Math.round(Math.min(...gaps) / 60));
  for (const b of bands) assert.ok(b.minS <= b.maxS && b.minMin <= b.maxMin);
  const rest = headwayBands(departuresByHead(core, services, [stopFile('M1')], '20261205').find((x) => x.route.id === 'M1').departures, METRO_PERIODS.rest);
  assert.deepEqual(rest.map((b) => b.bg), ['Сутрин', 'През деня', 'Вечер']);
  assert.deepEqual(headwayBands([], METRO_PERIODS.work), []);
  // Small fixed example: gaps 600, 720 in the first band, 360 in the second.
  const toy = headwayBands([5 * 3600, 5 * 3600 + 600, 5 * 3600 + 1320, 6.5 * 3600, 6.5 * 3600 + 360], METRO_PERIODS.work);
  assert.deepEqual(toy.map((b) => [b.minS, b.maxS, b.minMin, b.maxMin, b.count]), [[600, 3600 * 1.5 - 1320, 10, Math.round((5400 - 1320) / 60), 3], [360, 360, 6, 6, 2]]);
});

test('pattern stops before and after a stop, with running minutes', () => {
  const g = departuresByHead(core, services, [stopFile('M1')], '20261130').find((x) => x.route.id === 'M1');
  const route = readJson('route/M1.json');
  const { before, after } = patternStops(core, route, g.patterns[0].p, g.patterns[0].i);
  assert.equal(before.length, 0);
  assert.equal(after.length, 15);
  assert.equal(after.at(-1).name, 'Бизнес парк');
  assert.ok(after.every((s, j) => s.offset > 0 && (j === 0 || after[j - 1].offset < s.offset)));
  assert.equal(after[0].min, Math.round(route.patterns[g.patterns[0].p].offs[1] / 60));
  // From the middle of the line: both sides, minutes counted from this stop.
  const mid = patternStops(core, route, g.patterns[0].p, 7);
  assert.equal(mid.before.length, 7);
  assert.equal(mid.after.length, 8);
  assert.ok(mid.before.every((s) => s.offset < 0));
  assert.equal(mid.before[0].name, 'Сливница');
});

test('connections: metro stations of a surface stop and surface stops of a station (connect.json)', () => {
  const ms = metroConnections(core, connect, 'A1063');
  assert.equal(ms.length, 1);
  assert.equal(ms[0].station.id, 'M1St');
  assert.equal(ms[0].letter, 'E');
  assert.deepEqual(ms[0].lines.map((r) => r.short), ['M1', 'M4']);
  const sc = surfaceConnections(core, connect, 'M1St');
  assert.deepEqual(sc.stops.map((s) => s.letter), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(sc.stops.map((s) => s.stop.code), ['1059', '1060', '1062', '1061', '1063']);
  assert.ok(sc.stops.every((s) => s.lines.length > 0 && s.walkM <= connect.params.searchM));
  assert.equal(surfaceConnections(core, connect, 'nope'), null);
  assert.deepEqual(metroConnections(core, connect, 'A2545'), []);
  // Shared board: Орлов мост and СУ have the same record.
  assert.deepEqual(surfaceConnections(core, connect, 'OMSt').stops.map((s) => s.stop.id), surfaceConnections(core, connect, 'SUSt').stops.map((s) => s.stop.id));
});

test('a selection maps to stop ids: a pole joins the stops with one code; a station gives its platforms', () => {
  assert.deepEqual(selectionStopIds(core, 'stop', '0328').sort(), ['A0328', 'TB0328']);
  assert.deepEqual(selectionStopIds(core, 'station', 'M1St'), ['M1']);
  assert.deepEqual(selectionStopIds(core, 'stop', 'nope'), []);
  const lines = linesAt(core, ['A0328', 'TB0328']);
  assert.deepEqual(lines.map((r) => r.type), ['trolley', 'trolley', 'bus', 'bus', 'bus']);
});

test('timetable() loads the files through a store and joins a pole', async () => {
  let reads = 0;
  const store = createStore(async (p) => { reads++; return readJson(p); });
  const tt = await timetable(store, 'stop', '0328', '20261130');
  assert.deepEqual(tt.stopIds.sort(), ['A0328', 'TB0328']);
  assert.equal(tt.dayType, 'work');
  const fromParts = departuresByHead(core, services, tt.stopIds.map(stopFile), '20261130');
  assert.deepEqual(tt.byHead.map((g) => [g.key, g.departures.length]), fromParts.map((g) => [g.key, g.departures.length]));
  assert.ok(tt.byDirection.length > 0);
  assert.ok(Object.keys(tt.routes).length > 0);
  const before = reads;
  await timetable(store, 'stop', '0328', '20261201');
  assert.equal(reads, before, 'every file is read once');
  const st = await timetable(store, 'station', 'M1St', '20261130');
  assert.equal(st.station.id, 'M1St');
  assert.deepEqual(st.surface.stops.map((s) => s.letter), ['A', 'B', 'C', 'D', 'E']);
  const outside = await timetable(store, 'station', 'M1St', '20261101');
  assert.equal(outside.dateIndex, -1);
  assert.deepEqual(outside.byHead, []);
});

test('search by name, English name and stop code', () => {
  const idx = buildSearchIndex(core, servedPoles(core));
  assert.equal(search(idx, '328')[0].code, '0328');
  assert.equal(search(idx, '0328')[0].code, '0328');
  const sl = search(idx, 'сливница');
  assert.equal(sl[0].kind, 'station');
  assert.equal(sl[0].id, 'M1St');
  assert.equal(search(idx, 'Slivnitsa')[0].id, 'M1St');
  assert.ok(search(idx, 'орлов мост').some((e) => e.kind === 'stop' && e.code === '1290'));
  assert.ok(search(idx, 'к величков').some((e) => e.code === '0328'));
  assert.deepEqual(search(idx, '   '), []);
  assert.ok(search(idx, 'бул').length <= 12);
});

test('served poles: one point per stop code with lines', () => {
  const poles = servedPoles(core);
  const ix = indexCore(core);
  assert.equal(new Set(poles.map((p) => p.code)).size, poles.length);
  assert.ok(poles.length > 2500);
  assert.ok(poles.every((p) => p.stops.every((s) => !s.station && s.routes.length && ix.poles.get(p.code).includes(s))));
});

test('URL hash: parse and format', () => {
  const s = parseHash('#view=dynamic&date=20261130&station=M1St');
  assert.deepEqual(s, { view: 'dynamic', date: '20261130', sel: { kind: 'station', id: 'M1St' } });
  assert.equal(formatHash(s), '#view=dynamic&date=20261130&station=M1St');
  assert.deepEqual(parseHash(formatHash({ view: 'static', date: '20261205', sel: { kind: 'stop', id: '0328' } })),
    { view: 'static', date: '20261205', sel: { kind: 'stop', id: '0328' } });
  assert.deepEqual(parseHash('#future=pancho-vladigerov'), { view: 'static', date: null, sel: { kind: 'future', id: 'pancho-vladigerov' } });
  assert.equal(formatHash({ view: 'static', date: null, sel: { kind: 'future', id: 'pancho-vladigerov' } }), '#view=static&future=pancho-vladigerov');
  assert.deepEqual(parseHash(''), { view: 'static', date: null, sel: null });
  // A value that is not eight digits is kept, so that it is reported like any other rejected date.
  assert.deepEqual(parseHash('#view=x&date=2026-11-30'), { view: 'static', date: '2026-11-30', sel: null });
  assert.deepEqual(parseHash('#date='), { view: 'static', date: null, sel: null });
  assert.equal(parseHash('#date=' + 'x'.repeat(100)).date.length, 32);
});

test('URL hash: a date that is not eight digits is rejected with a note', () => {
  const offered = ['20261201', '20261202'];
  for (const bad of ['abc', '2026-13-45', '2026-11-30']) {
    const r = resolveDate(parseHash('#date=' + bad).date, offered);
    assert.deepEqual(r, { date: '20261201', rejected: bad });
    assert.equal(rejectedDateText(r.rejected, r.date), `Стойността „${bad}“ в адреса не е валидна дата, затова е показан денят 01.12.2026 г.`);
  }
});

test('?now= override', () => {
  assert.equal(parseNow('?now=2026-11-30T08:15:00%2B02:00'), at('2026-11-30T06:15:00Z'));
  assert.equal(parseNow('?now=2026-11-30T06:15:00Z'), at('2026-11-30T06:15:00Z'));
  assert.equal(parseNow('?now=garbage'), null);
  assert.equal(parseNow(''), null);
});
