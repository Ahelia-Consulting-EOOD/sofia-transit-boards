// Tests of the static boards' models (site/js/static/*-model.js, common.js)
// against the real files in site/data/, for Monday 30.11.2026.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, timetable } from '../site/js/data.js';
import { dayType, selectableDates } from '../site/js/schedule.js';
import { otherDayDate, dayPair, dateLabel, modeClass, metroNumber, span, emptyColumnText } from '../site/js/static/common.js';
import { stopBoards, hourRows, hourRange, STOP_LABELS } from '../site/js/static/stop-model.js';
import { metroBoards, headwayText } from '../site/js/static/metro-model.js';
import { posterModel, posterStopIds, posterSchema } from '../site/js/static/poster-model.js';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'data');
const readJson = (p) => {
  const f = join(dataDir, decodeURIComponent(p));
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const store = createStore(async (p) => readJson(p));
const core = await store.core();
const services = await store.services();
const connect = await store.connect();
const DATE = '20261130';
const files = (ids) => Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) })));

async function stopBoardsOf(code, date = DATE) {
  const tt = await timetable(store, 'stop', code, date);
  return stopBoards({ core, services, connect, files: await files(tt.stopIds), routes: tt.routes, date });
}
async function metroBoardsOf(station, date = DATE) {
  const tt = await timetable(store, 'station', station, date);
  return metroBoards({ core, services, files: await files(tt.stopIds), routes: tt.routes, station: tt.station, date });
}
async function posterOf(station, date = DATE) {
  const ids = posterStopIds(connect, station);
  const pf = await files(ids);
  const routes = {};
  for (const { file } of pf) for (const g of file?.g ?? []) routes[core.routes[g.r].id] = await store.route(core.routes[g.r].id);
  return posterModel({ core, services, connect, stationId: station, date, files: pf, routes });
}

test('the other day type: nearest date, and the pair is ordered work first', () => {
  assert.equal(dayType(core, DATE), 'work');
  assert.deepEqual(otherDayDate(core, DATE), { date: '20261129', dayType: 'rest' });
  assert.deepEqual(otherDayDate(core, '20261129'), { date: '20261130', dayType: 'work' });
  assert.equal(otherDayDate(core, '20200101'), null);
  assert.deepEqual(dayPair(core, DATE), [
    { dayType: 'work', date: DATE, chosen: true },
    { dayType: 'rest', date: '20261129', chosen: false },
  ]);
  assert.deepEqual(dayPair(core, '20261129').map((x) => [x.dayType, x.chosen]), [['work', false], ['rest', true]]);
  assert.equal(dateLabel(DATE), 'пн 30.11.2026');
});

test('the other day type never falls on a past date: it comes from the offered dates', () => {
  const at = Date.parse('2026-12-01T09:00:00+02:00');
  const offered = selectableDates(core, at);
  assert.equal(offered[0], '20261201');
  // Without the offered dates the nearest rest day is the past Sunday 29.11.2026.
  assert.equal(otherDayDate(core, '20261201').date, '20261129');
  assert.deepEqual(otherDayDate(core, '20261201', offered), { date: '20261205', dayType: 'rest' });
  assert.equal(dayPair(core, '20261201', offered)[1].date, '20261205');
  // When the offered dates hold no date of the other type, a later feed date fills the column, never an earlier one.
  assert.equal(otherDayDate(core, '20261201', ['20261201']).date, '20261205');
  for (const d of offered) {
    const o = otherDayDate(core, d, offered);
    assert.ok(o && o.date >= offered[0], d);
  }
});

test('a column without a date of its day type does not claim „Не се движи“', () => {
  // 29.11.2027 is the last day of the feed and a working day; no rest day is left.
  const last = core.dates[core.dates.length - 1];
  assert.equal(last, '20271129');
  assert.equal(dayType(core, last), 'work');
  const pair = dayPair(core, last, [last]);
  assert.deepEqual(pair.map((x) => [x.dayType, x.date]), [['work', last], ['rest', null]]);
  assert.deepEqual(emptyColumnText(null), { bg: 'Няма такъв ден до края на разписанието', en: 'No such day left in this timetable' });
  assert.deepEqual(emptyColumnText(last), { bg: 'Не се движи', en: 'No service' });
  const render = readFileSync(join(dataDir, '..', 'js', 'static', 'render.js'), 'utf8');
  assert.ok(!render.includes("'Не се движи'"), 'render.js takes the text of an empty column from emptyColumnText');
});

test('small helpers: mode class, metro number, time span, headway text', () => {
  assert.equal(modeClass({ type: 'trolley' }), 'trolleybus');
  assert.equal(modeClass({ type: 'bus' }), 'bus');
  assert.equal(metroNumber({ short: 'M4' }), 4);
  assert.equal(metroNumber({ short: '204' }), null);
  assert.equal(span(19140, 83580, (t) => `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}`), '5:19 - 23:13');
  assert.equal(headwayText({ minMin: 6, maxMin: 6 }), '6');
  assert.equal(headwayText({ minMin: 10, maxMin: 12 }), '10-12');
  assert.equal(headwayText({ minMin: null, maxMin: null }), '–');
});

test('hour rows: every hour of the range, minutes padded, hours after midnight', () => {
  const deps = [{ t: 5 * 3600 + 19 * 60 }, { t: 5 * 3600 + 47 * 60 }, { t: 24 * 3600 + 5 * 60 }];
  const [from, to] = hourRange([deps], false);
  assert.deepEqual([from, to], [4, 25]);
  const rows = hourRows(deps, from, to);
  assert.equal(rows.length, 22);
  assert.deepEqual(rows[1], { hour: 5, label: '05', mins: ['19', '47'] });
  assert.deepEqual(rows[20], { hour: 24, label: '00', mins: ['05'] });
  assert.deepEqual(rows[0].mins, []);
  assert.deepEqual(hourRange([[{ t: 3 * 3600 }]], false), [3, 25]);
});

test('stop 0328: one board per line and direction, both day columns dated', async () => {
  const boards = await stopBoardsOf('0328');
  const lines = boards.map((b) => `${b.route.short} ${b.dest.bg}`);
  assert.deepEqual(lines.slice().sort(), ['309 кв. Бенковски', '310 пл. Сточна гара', '6 ж.к. Лозенец', '7 ж.к. Гоце Делчев'].sort());
  assert.equal(new Set(boards.map((b) => b.id)).size, boards.length, 'board ids are unique');
  for (const b of boards) {
    assert.ok(b.id.startsWith(`stop-${b.route.id}-`));
    assert.equal(b.stop.name, 'бул. К. Величков');
    assert.equal(b.night, false);
    assert.equal(b.letter, null, 'stop 0328 is not linked to a metro station');
    assert.deepEqual(b.columns.map((c) => [c.dayType, c.chosen, c.date]), [['work', true, DATE], ['rest', false, '20261129']]);
    assert.equal(b.columns[0].label, STOP_LABELS.work);
    for (const c of b.columns) assert.match(c.times, /^\d\d:\d\d - \d\d:\d\d$/);
    assert.ok(b.columns[0].count > 20, `${b.route.short} has many departures on a working day`);
    for (const c of b.columns) {
      assert.equal(c.rows[0].hour, b.hours.from);
      assert.equal(c.rows.at(-1).hour, b.hours.to);
      assert.ok(c.rows.every((r) => r.mins.length <= b.hours.cols), 'the minute columns hold every departure');
    }
    const strip = b.strip;
    const items = strip.cols.flat().filter((x) => !x.gap);
    const current = items.filter((x) => x.state === 'current');
    assert.equal(current.length, 1);
    assert.equal(current[0].offset, '0');
    for (const x of items.filter((y) => y.state === 'future')) assert.match(x.offset, /^\+\d+$/);
    assert.ok(strip.cols.every((c) => c.length <= strip.rows));
  }
  const tb6 = boards.find((b) => b.route.short === '6');
  assert.equal(tb6.mode, 'trolleybus');
  assert.equal(tb6.columns[0].times, '05:21 - 23:13');
  const knyaz = tb6.strip.cols.flat().find((x) => x.name === 'ул. Княз Борис I');
  assert.deepEqual(knyaz?.transfers, [2], 'the stop by Serdika II has a metro bullet of line 2');
});

test('night stop 2662: N2 is a night board with one column', async () => {
  const boards = await stopBoardsOf('2662');
  const n2 = boards.filter((b) => b.night);
  assert.ok(n2.length >= 1);
  for (const b of n2) {
    assert.equal(b.columns.length, 1);
    assert.equal(b.columns[0].chosen, true);
    assert.ok(b.hours.from >= 20 && b.hours.to <= 31);
  }
  assert.equal(boards[0].letter, 'D', 'the letter comes from connect.json');
});

test('metro M1St: a departure board with M1 and M4 and a terminus board', async () => {
  const boards = await metroBoardsOf('M1St');
  assert.equal(boards.length, 2);
  const [dep, arr] = boards;
  assert.ok(dep.id.startsWith('metro-dep-'));
  assert.deepEqual(dep.columns.map((c) => [c.line, c.terminus]), [[1, false], [4, false]]);
  assert.equal(dep.columns[0].dest.bg, 'Бизнес парк');
  assert.equal(dep.sections.length, 2);
  assert.deepEqual(dep.sections.map((s) => [s.dayType, s.chosen]), [['work', true], ['rest', false]]);
  const work = dep.sections[0];
  assert.equal(work.periods, 4);
  for (const col of work.cols) {
    assert.equal(col.rows.length, 4);
    for (const r of col.rows) assert.match(r.headway, /^(\d+(-\d+)?|–)$/);
  }
  assert.ok(arr.id.startsWith('metro-arr-'));
  assert.ok(arr.columns.every((c) => c.terminus));
});

test('metro M204St (Han Kubrat): two single boards, last trains after midnight', async () => {
  const boards = await metroBoardsOf('M204St');
  assert.equal(boards.length, 2);
  assert.ok(boards.every((b) => b.single && b.columns.length === 1 && b.columns[0].line === 2));
  assert.deepEqual(boards.map((b) => b.columns[0].dest.bg).sort(), ['Витоша', 'Обеля']);
  const vit = boards.find((b) => b.columns[0].dest.bg === 'Витоша');
  assert.match(vit.sections[0].cols[0].times, / - 00:\d\d$/);
});

test('poster M204St: rows by letter with exits, codes and the lines of the day', async () => {
  const m = await posterOf('M204St');
  assert.equal(posterSchema('M204St').marked, true);
  assert.equal(posterSchema('M1St').marked, false);
  assert.deepEqual(m.rows.map((r) => r.letter), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(m.rows.map((r) => r.code), ['2810', '2808', '2663', '2662', '2661', '2477']);
  assert.deepEqual(m.rows.map((r) => r.exits), [[4], [3], [2], [1], [2], [2]]);
  const d = m.rows.find((r) => r.letter === 'D');
  assert.deepEqual(d.items.map((i) => i.short), ['26', '86', '285', 'N2']);
  assert.equal(d.items.at(-1).night, true);
  assert.deepEqual(m.rows.find((r) => r.letter === 'F').items.map((i) => [i.short, i.mode]), [['7', 'tram']]);
  assert.ok(m.scale > 0 && m.scale <= 1);
});
