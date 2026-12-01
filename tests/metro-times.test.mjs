// Tests of Gergin Borisov's answers 13 and 14 of 1 December 2026 on the metro
// timetable board. Answer 13: the periods are a conditional division, so the
// board keeps the intervals, and a trial variant shows the departure times by
// hour. Answer 14: the intervals are rounded to a whole minute by the
// arithmetic rule, so half a minute goes up. The data is the generated site
// data for Monday 30.11.2026 and Saturday 5.12.2026.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, timetable } from '../site/js/data.js';
import { minutesHalfUp, headwayBands, METRO_PERIODS, hhmm, departuresByDirection } from '../site/js/schedule.js';
import { metroBoards, timesGeometry, hourlyGeometry, mixedRows, mixedUnits, mixedGeometry, HOURLY } from '../site/js/static/metro-model.js';
import { wantedBoard, stationOf } from '../site/js/static/common.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'site', 'data');
const readJson = (p) => {
  const f = join(dataDir, decodeURIComponent(p));
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const store = createStore(async (p) => readJson(p));
const core = await store.core();
const services = await store.services();
const DATE = '20261130';
const files = (ids) => Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) })));

async function boardsOf(station, date = DATE) {
  const tt = await timetable(store, 'station', station, date);
  return metroBoards({ core, services, files: await files(tt.stopIds), routes: tt.routes, station: tt.station, date });
}

/**
 * The boards of a station with the departures of every column, found again
 * independently of metroBoards (as in the first test below): the metro
 * directions of the section's date, matched by line, destination and the next
 * station in the board id. deps[b][s][j] is the list for board b, section s,
 * column j (empty for a terminating line).
 */
async function boardsWithDepartures(station, date = DATE) {
  const tt = await timetable(store, 'station', station, date);
  const stopFiles = await files(tt.stopIds);
  const boards = metroBoards({ core, services, files: stopFiles, routes: tt.routes, station: tt.station, date });
  const dirsOn = new Map();
  const dirsOf = (d) => {
    if (!dirsOn.has(d)) dirsOn.set(d, departuresByDirection(core, services, stopFiles, d, tt.routes).filter((x) => x.route.type === 'metro'));
    return dirsOn.get(d);
  };
  const deps = boards.map((b) => {
    const next = b.id.startsWith('metro-dep-') ? b.id.slice('metro-dep-'.length).replace(/-\d+$/, '') : null;
    return b.sections.map((s) => b.columns.map((col) => {
      if (col.terminus || !s.date) return [];
      const found = dirsOf(s.date).filter((d) => d.route.id === col.route.id && d.heads[0].head.bg === col.dest.bg &&
        (stationOf(core, d.next) || 'end') === next);
      return (found[0]?.departures ?? []).map((d) => d.t);
    }));
  });
  return { boards, deps };
}

test('minutes are rounded by the arithmetic rule: half a minute goes up', () => {
  assert.deepEqual([0, 29, 30, 329, 330, 360, 389, 390, 450, 719, 720].map(minutesHalfUp),
    [0, 0, 1, 5, 6, 6, 6, 7, 8, 12, 12]);
});

test('the headway bands round 5 min 30 s to 6 and 6 min 29 s to 6', () => {
  const t0 = 11 * 3600;   // inside „През деня“ on working days
  const bands = headwayBands([t0, t0 + 330, t0 + 330 + 389], METRO_PERIODS.work);
  assert.deepEqual(bands.map((b) => [b.minS, b.maxS, b.minMin, b.maxMin]), [[330, 389, 6, 6]]);
  const wide = headwayBands([t0, t0 + 329, t0 + 329 + 390], METRO_PERIODS.work);
  assert.deepEqual(wide.map((b) => [b.minMin, b.maxMin]), [[5, 7]]);
});

test('every metro board has both variants from the same departures', async () => {
  // The departures of each column are found again here, independently of
  // metroBoards: the metro directions of the section's date, matched by line,
  // destination and the next station in the board id. The times variant must
  // list exactly these departures, and the interval variant must be the
  // headway bands of the same list.
  let checked = 0;
  for (const st of core.stations) {
    const tt = await timetable(store, 'station', st.id, DATE);
    const stopFiles = await files(tt.stopIds);
    const boards = metroBoards({ core, services, files: stopFiles, routes: tt.routes, station: tt.station, date: DATE });
    const dirsOn = new Map();
    const dirsOf = (date) => {
      if (!dirsOn.has(date)) dirsOn.set(date, departuresByDirection(core, services, stopFiles, date, tt.routes).filter((d) => d.route.type === 'metro'));
      return dirsOn.get(date);
    };
    for (const b of boards) {
      assert.equal(b.timesId, b.id.replace(/^metro-/, 'metro-times-'));
      const next = b.id.startsWith('metro-dep-') ? b.id.slice('metro-dep-'.length).replace(/-\d+$/, '') : null;
      for (const s of b.sections) {
        const periods = METRO_PERIODS[s.dayType];
        b.columns.forEach((col, j) => {
          const c = s.cols[j];
          const where = `${st.id} ${b.id} ${s.dayType} ${col.line}`;
          if (c.terminus) { assert.ok(col.terminus, where); assert.equal(c.hours, null, where); return; }
          const found = s.date ? dirsOf(s.date).filter((d) => d.route.id === col.route.id && d.heads[0].head.bg === col.dest.bg &&
            (stationOf(core, d.next) || 'end') === next) : [];
          assert.ok(found.length <= 1, `${where}: ${found.length} directions match`);
          const deps = found[0]?.departures ?? [];
          if (!deps.length) { assert.ok(c.none, where); assert.equal(c.hours, null, where); return; }
          // the times variant lists every departure once, in order, under its hour
          const shown = c.hours.flatMap((r) => r.mins.map((m) => `${r.label}:${m}`));
          assert.deepEqual(shown, deps.map((d) => hhmm(d.t)), `${where}: times`);
          assert.deepEqual(c.hours.map((r) => r.hour), Array.from({ length: s.hours[1] - s.hours[0] + 1 }, (_, k) => s.hours[0] + k), `${where}: hour rows`);
          // the interval variant is computed from the same departures
          assert.deepEqual(c.rows.map((r) => r.headway), headwayBands(deps, periods).map((band) => band.minMin === null ? '–'
            : band.minMin === band.maxMin ? String(band.minMin) : `${band.minMin}-${band.maxMin}`), `${where}: intervals`);
          assert.equal(c.times, `${shown[0]} - ${shown[shown.length - 1]}`, `${where}: first and last train`);
          checked++;
        });
      }
    }
  }
  assert.ok(checked > 50, `only ${checked} columns checked`);
});

test('the hour rows count the departures of the direction', async () => {
  const tt = await timetable(store, 'station', 'M1St', DATE);
  const dir = tt.byDirection.find((d) => d.route.type === 'metro');
  const board = (await boardsOf('M1St')).find((b) => b.columns.some((c) => !c.terminus && c.dest.bg === dir.heads[0].head.bg && c.route.id === dir.route.id));
  const j = board.columns.findIndex((c) => !c.terminus && c.route.id === dir.route.id);
  const cell = board.sections.find((s) => s.chosen).cols[j];
  assert.equal(cell.hours.reduce((n, r) => n + r.mins.length, 0), dir.departures.length);
  assert.equal(hhmm(dir.departures[0].t).slice(3), cell.hours.find((r) => r.mins.length).mins[0]);
});

test('the times fit on the A3 board at every station, on a working day and on a rest day', async () => {
  for (const date of [DATE, '20261205']) {
    for (const st of core.stations) {
      for (const b of await boardsOf(st.id, date)) {
        const g = b.geometry;
        const empty = b.sections.filter((s) => !s.hours).length;
        assert.ok(g.rows * g.rowH + empty * 170.1 <= 456 + 0.01, `${st.id} ${date} ${b.timesId}: too tall`);
        assert.ok(g.cols * g.colw + 22 <= 538.7 + 0.01, `${st.id} ${date} ${b.timesId}: too wide`);
        assert.ok(g.rowH >= 10, `${st.id} ${date} ${b.timesId}: rows of ${g.rowH} pt`);
      }
    }
  }
});

test('timesGeometry: the row height of the stop board at most, smaller rows when there are many hours', () => {
  const sec = (from, to, mins) => ({ hours: [from, to], cols: [{ hours: [{ mins }] }] });
  assert.deepEqual(timesGeometry([sec(5, 10, ['01', '31'])]), { rows: 6, cols: 2, rowH: 13.7, colw: 30 });
  const g = timesGeometry([sec(4, 25, Array(15).fill('00')), sec(4, 25, ['00'])]);
  assert.equal(g.rows, 44);
  assert.equal(g.rowH, Math.floor((456 / 44) * 100) / 100);
  assert.equal(g.colw, 30);   // 15 minutes fit at the widest column
  assert.equal(timesGeometry([sec(4, 5, Array(20).fill('00'))]).colw, Math.floor(((538.7 - 22) / 20) * 100) / 100);
  // a section without departures keeps the height of the message box
  assert.equal(timesGeometry([sec(4, 25, ['00']), { hours: null, cols: [{ hours: null }] }]).rowH, Math.floor(((456 - 170.1) / 22) * 100) / 100);
});

test('?board= shows the interval boards for „metro“ and each option with the times only when named', () => {
  const ids = ['metro-dep-M2St', 'metro-arr-M2St', 'metro-times-dep-M2St', 'metro-times-arr-M2St',
    'metro-hourly-dep-M2St-work', 'metro-hourly-dep-M2St-rest', 'metro-mixed-dep-M2St', 'poster'];
  assert.deepEqual(ids.filter((id) => wantedBoard(id, null)), ids);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro')), ['metro-dep-M2St', 'metro-arr-M2St']);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-times')), ['metro-times-dep-M2St', 'metro-times-arr-M2St']);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-times-arr-M2St')), ['metro-times-arr-M2St']);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-dep')), ['metro-dep-M2St']);
  // the two sheets of option B answer the id of the board they split
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-hourly')), ['metro-hourly-dep-M2St-work', 'metro-hourly-dep-M2St-rest']);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-hourly-dep-M2St')), ['metro-hourly-dep-M2St-work', 'metro-hourly-dep-M2St-rest']);
  assert.deepEqual(ids.filter((id) => wantedBoard(id, 'metro-mixed')), ['metro-mixed-dep-M2St']);
});

// ---------- Option B: one row per hour under the first/last train row ----------

test('option B shows every departure of the day exactly once, at the full row height', async () => {
  let checked = 0;
  for (const date of [DATE, '20261205']) {
    for (const st of core.stations) {
      const { boards, deps: all } = await boardsWithDepartures(st.id, date);
      boards.forEach((b, bi) => {
        assert.equal(b.hourlyId, b.id.replace(/^metro-/, 'metro-hourly-'));
        assert.equal(b.hourly.rowH, 13.7, `${st.id} ${b.hourlyId}: rows shrink`);
        b.sections.forEach((s, si) => {
          s.cols.forEach((c, j) => {
            const deps = all[bi][si][j];
            const where = `${st.id} ${date} ${b.hourlyId} ${s.dayType} ${j}`;
            if (!c.hours) { assert.equal(deps.length, 0, where); return; }
            // option B draws the hour rows (render.js, metroTimesCell) under the first/last train row
            const shown = c.hours.flatMap((r) => r.mins.map((m) => `${r.label}:${m}`));
            assert.deepEqual(shown, deps.map(hhmm), `${where}: every departure once, in order`);
            assert.equal(c.times, `${hhmm(deps[0])} - ${hhmm(deps[deps.length - 1])}`, `${where}: first and last train`);
            checked++;
          });
        });
      });
    }
  }
  assert.ok(checked > 100, `only ${checked} columns checked`);
});

test('option B fits: both days on one sheet when they fit, otherwise one sheet per day type', async () => {
  let splits = 0;
  for (const date of [DATE, '20261205']) {
    for (const st of core.stations) {
      for (const b of await boardsOf(st.id, date)) {
        const g = b.hourly;
        const where = `${st.id} ${date} ${b.hourlyId}`;
        const total = g.heights.reduce((a, h) => a + h, 0);
        assert.equal(g.split, total > HOURLY.oneSheet + 0.01, where);
        if (g.split) { splits++; for (const h of g.heights) assert.ok(h <= HOURLY.perSheet + 0.01, `${where}: sheet too tall`); }
        else assert.ok(total <= HOURLY.oneSheet + 0.01, `${where}: too tall`);
        assert.ok(g.cols * g.colw + 22 <= 538.7 + 0.01, `${where}: too wide`);
      }
    }
  }
  assert.ok(splits > 0, 'no board of option B needs two sheets, so the split is not tested');
});

test('hourlyGeometry: the first/last row and 13.7 pt per hour, split above 456 pt', () => {
  const sec = (from, to) => ({ hours: [from, to], cols: [{ hours: [{ mins: ['00'] }] }] });
  const one = hourlyGeometry([sec(5, 10), sec(6, 9)]);
  assert.deepEqual(one.heights, [62.2 + 6 * 13.7, 62.2 + 4 * 13.7].map((h) => Math.round(h * 100) / 100));
  assert.equal(one.split, false);
  const two = hourlyGeometry([sec(5, 23), sec(5, 23)]);
  assert.equal(two.split, true);
  assert.equal(two.rowH, 13.7);
  assert.equal(hourlyGeometry([sec(5, 23), { hours: null, cols: [{ hours: null }] }]).heights[1], 62.2 + 170.1);
});

// ---------- Option C: steady hours joined into one row with the interval ----------

test('mixedRows joins two or more steady hours with the same rounded interval, never the first or last hour', () => {
  const H = 3600;
  // 05:54 first train; 06:00..07:54 every 6 min; 08:00..08:50 every 10 min; 09:00 and 09:30, the last
  const ts = [5 * H + 54 * 60];
  for (let t = 6 * H; t < 8 * H; t += 360) ts.push(t);
  for (let t = 8 * H; t < 9 * H; t += 600) ts.push(t);
  ts.push(9 * H, 9 * H + 1800);
  const show = (rows) => rows.map((r) => (r.kind === 'span' ? `${r.range}/${r.interval}/${r.count}` : `${r.label}:${r.mins.length}`));
  // hour 05 is the first and 09 the last; 08 starts with a gap of 6 min and goes on with 10, so it is not steady
  assert.deepEqual(show(mixedRows(ts, 5, 9)), ['05:1', '06:00 - 08:00/6/20', '08:6', '09:2']);
  // gaps of 5 min 30 s round up to 6 (answer 14) and join with gaps of 6 min
  const half = [5 * H + 54 * 60];
  for (let t = 6 * H, k = 0; t < 8 * H; t += k++ % 2 ? 360 : 330) half.push(t);
  half.push(8 * H + 5 * 60);
  assert.deepEqual(show(mixedRows(half, 5, 8)).slice(1, 2), ['06:00 - 08:00/6/' + half.filter((t) => t >= 6 * H && t < 8 * H).length]);
  // a single steady hour stays a minutes row
  const lone = [5 * H + 50 * 60, 6 * H, 6 * H + 1200, 6 * H + 2400, 7 * H, 7 * H + 600, 8 * H];
  assert.deepEqual(show(mixedRows(lone, 5, 8)), ['05:1', '06:3', '07:2', '08:1']);
  // hours without departures between from and to stay as empty minutes rows
  assert.deepEqual(show(mixedRows([], 5, 6)), ['05:0', '06:0']);
});

test('option C: every departure is in a minutes row or in a joined row whose intervals all round to its interval', async () => {
  let spans = 0, checked = 0;
  for (const date of [DATE, '20261205']) {
    for (const st of core.stations) {
      const { boards, deps: all } = await boardsWithDepartures(st.id, date);
      boards.forEach((b, bi) => {
        assert.equal(b.mixedId, b.id.replace(/^metro-/, 'metro-mixed-'));
        b.sections.forEach((s, si) => {
          s.cols.forEach((c, j0) => {
            if (!c.hours) { assert.equal(c.mixed, null); return; }
            const where = `${st.id} ${date} ${b.mixedId} ${s.dayType}`;
            const deps = all[bi][si][j0];
            assert.equal(deps.length, c.hours.reduce((n, r) => n + r.mins.length, 0), `${where}: departures found again`);
            const hourOf = (t) => Math.floor(t / 3600);
            let covered = 0;
            const hoursSeen = [];
            for (const r of c.mixed) {
              if (r.kind === 'mins') {
                const a = c.hours.find((x) => x.hour === r.hour);
                assert.deepEqual(r.mins, a.mins, `${where} ${r.label}: minutes differ from option A`);
                covered += r.mins.length; hoursSeen.push(r.hour);
                continue;
              }
              spans++;
              assert.ok(r.to - r.from + 1 >= 2, `${where} ${r.range}: a joined row of one hour`);
              const inside = deps.map((t, j) => [t, j]).filter(([t]) => hourOf(t) >= r.from && hourOf(t) <= r.to);
              assert.equal(inside.length, r.count, `${where} ${r.range}: count`);
              for (const [t, j] of inside) {
                assert.ok(j > 0, `${where} ${r.range}: holds the first train`);
                assert.notEqual(j, deps.length - 1, `${where} ${r.range}: holds the last train`);
                assert.equal(minutesHalfUp(t - deps[j - 1]), r.interval, `${where} ${r.range}: a gap of ${(t - deps[j - 1]) / 60} min`);
              }
              for (let h = r.from; h <= r.to; h++) {
                assert.ok(inside.some(([t]) => hourOf(t) === h), `${where} ${r.range}: hour ${h} without trains`);
                hoursSeen.push(h);
              }
              assert.equal(r.range, `${String(r.from % 24).padStart(2, '0')}:00 - ${String((r.to + 1) % 24).padStart(2, '0')}:00`, where);
              covered += r.count;
            }
            assert.equal(covered, deps.length, `${where}: departures lost or doubled`);
            assert.deepEqual(hoursSeen, c.hours.map((x) => x.hour), `${where}: hours out of order or missing`);
            checked++;
          });
          assert.equal(s.mixedUnits, s.hours ? Math.max(...s.cols.map((c) => (c.mixed ? mixedUnits(c.mixed) : 0))) : 0);
        });
      });
    }
  }
  assert.ok(checked > 100 && spans > 50, `only ${checked} columns and ${spans} joined rows checked`);
});

test('option C fits on the A3 board at every station, on a working day and on a rest day', async () => {
  for (const date of [DATE, '20261205']) {
    for (const st of core.stations) {
      for (const b of await boardsOf(st.id, date)) {
        const g = b.mixedGeometry;
        const where = `${st.id} ${date} ${b.mixedId}`;
        const empty = b.sections.filter((s) => !s.hours).length;
        assert.ok(g.units * g.rowH + empty * 170.1 <= 456 + 0.01, `${where}: too tall`);
        assert.ok(g.cols * g.colw + 22 <= 538.7 + 0.01, `${where}: too wide`);
        assert.ok(g.rowH >= 10, `${where}: rows of ${g.rowH} pt`);
      }
    }
  }
});

test('mixedGeometry counts the tallest column of each section', () => {
  const g = mixedGeometry([{ hours: [5, 23], mixedUnits: 25, cols: [{ hours: [{ mins: ['00'] }] }] },
    { hours: [5, 23], mixedUnits: 15, cols: [{ hours: [{ mins: ['00'] }] }] }]);
  assert.equal(g.units, 40);
  assert.equal(g.rowH, Math.floor((456 / 40) * 100) / 100);
});
