// View model of the metro timetable board, type (c), after Gergin Borisov's
// design files 01-slivnitsa.ai, 06-bulgaria.ai and 08-tsentralna-gara.ai,
// which are not part of the public repository. Pure.
//
// One board per side of the station: the directions that leave towards the
// same next station share a board, one column per line (Сливница page 2: M1 to
// Бизнес парк and M4 to Летище София). A line whose trips end here gets the
// column „Последна станция … Моля, не се качвайте!“ on the board of the trains
// that arrive from the same previous station, or on a board of its own when
// no train leaves from that side (Сливница page 1).

import { departuresByDirection, headwayBands, METRO_PERIODS, hhmm, indexCore, compareRoutes, routeInfo, minutesHalfUp } from '../schedule.js';
import { dayPair, dateLabel, metroNumber, stationOf, span, mainPattern } from './common.js';
import { hourRows } from './stop-model.js';

// Geometry in pt of the variant with the times (boards.css, .bm-hours): the
// height left for the hour rows of both day sections, the widest row, the
// column of the hour and the widest column of a minute.
// A section without departures keeps the message box of the interval board
// (.bm-terminus, 170.1 pt).
const TIMES = { avail: 456, maxRowH: 13.7, width: 538.7, label: 22, maxColw: 30, emptySection: 170.1 };

// Option B keeps the row „Първи / Последен влак“ (.bm-fl, 62.2 pt) above the
// hours and the row height of the stop board. Both day sections share one
// sheet when they fit in TIMES.avail; otherwise each goes on a sheet of its
// own, which has the height of the second day heading (42.1 pt) and its rule
// (1 pt) more.
export const HOURLY = { rowH: 13.7, fl: 62.2, oneSheet: TIMES.avail, perSheet: TIMES.avail + 43.1 };

// Option C: a joined row of steady hours takes the height of two hour rows,
// and only runs of at least two steady hours are joined.
export const MIXED = { spanUnits: 2, minHours: 2 };

const pad2 = (n) => String(n).padStart(2, '0');

export const METRO_LABELS = {
  work: { bg: 'Работни дни', en: 'Workdays' },
  rest: { bg: 'Почивни дни и празници', en: 'Weekends and holidays' },
};

/** "6" or "10-12" from a headway band; "–" when the band has one departure. */
export function headwayText(band) {
  if (band.minMin === null) return '–';
  return band.minMin === band.maxMin ? String(band.minMin) : `${band.minMin}-${band.maxMin}`;
}

/**
 * Lines whose trips end at the station: patterns (with trips) whose last stop is
 * one of its platforms, arriving from a previous station from which no train
 * of the same line continues. Returns [{route, prevStation}], one per line and
 * previous station.
 */
export function terminatingFlows(core, station, routes, departingDirs) {
  const platforms = new Set(station.platforms);
  const ix = indexCore(core);
  const continuing = new Set();
  for (const dir of departingDirs) {
    for (const d of dir.departures) {
      const pat = routes[dir.route.id]?.patterns[d.p];
      if (pat && d.i > 0) continuing.add(`${dir.route.index}|${stationOf(core, pat.stops[d.i - 1])}`);
    }
  }
  const out = new Map();
  for (const [rid, file] of Object.entries(routes)) {
    const ri = ix.routes.get(rid);
    for (const pat of file?.patterns ?? []) {
      if (!(pat.n > 0) || pat.stops.length < 2) continue;
      const last = core.stops[pat.stops[pat.stops.length - 1]];
      if (!platforms.has(last.id)) continue;
      const prev = stationOf(core, pat.stops[pat.stops.length - 2]);
      const key = `${ri}|${prev}`;
      if (continuing.has(key) || out.has(key)) continue;
      out.set(key, { route: routeInfo(core, ri), prevStation: prev });
    }
  }
  return [...out.values()];
}

function prevStationOf(core, routes, dir) {
  const m = mainPattern(dir.departures);
  const pat = m && routes[dir.route.id]?.patterns[m.p];
  return pat && m.i > 0 ? stationOf(core, pat.stops[m.i - 1]) : '';
}

/**
 * The hour range [from, to] of a day section with the times: the hours of all
 * its departures, or null when it has none.
 */
function sectionHours(lists) {
  let from = Infinity, to = -Infinity;
  for (const deps of lists) for (const d of deps) {
    const h = Math.floor(d.t / 3600);
    if (h < from) from = h;
    if (h > to) to = h;
  }
  return from === Infinity ? null : [from, to];
}

/**
 * Row height and minute column width of the variant with the times, from the
 * hour rows of both sections and the most departures in one hour. All rows of
 * a board get the same height, at most that of the stop board (13.7 pt); a
 * section without departures takes the height of the message box instead.
 */
export function timesGeometry(sections) {
  const rows = sections.reduce((n, s) => n + (s.hours ? s.hours[1] - s.hours[0] + 1 : 0), 0);
  const avail = TIMES.avail - TIMES.emptySection * sections.filter((s) => !s.hours).length;
  const rowH = rows ? Math.min(TIMES.maxRowH, avail / rows) : TIMES.maxRowH;
  return { rows, ...minuteColumns(sections), rowH: Math.floor(rowH * 100) / 100 };
}

/** The most departures in one hour of any column and the width of a minute column. */
function minuteColumns(sections) {
  let cols = 1;
  for (const s of sections) for (const c of s.cols) for (const r of c.hours ?? []) cols = Math.max(cols, r.mins.length);
  const colw = Math.min(TIMES.maxColw, (TIMES.width - TIMES.label) / cols);
  return { cols, colw: Math.floor(colw * 100) / 100 };
}

/**
 * Geometry of option B: rows of 13.7 pt that never shrink, under the row
 * „Първи / Последен влак“. `heights` are the heights of the day sections
 * (first/last row and hour rows, or first/last row and the message box of a
 * section without departures); `split` is true when they do not fit on one
 * A3 sheet together, so that each day type gets a sheet of its own.
 */
export function hourlyGeometry(sections) {
  const heights = sections.map((s) => Math.round((HOURLY.fl +
    (s.hours ? (s.hours[1] - s.hours[0] + 1) * HOURLY.rowH : TIMES.emptySection)) * 100) / 100);
  const split = heights.reduce((a, h) => a + h, 0) > HOURLY.oneSheet + 0.01;
  return { rowH: HOURLY.rowH, ...minuteColumns(sections), heights, split };
}

/**
 * The rows of option C for one column between service hours from and to
 * (inclusive). An hour is steady with interval m when it has departures and
 * every interval that ends with one of its departures, rounded to whole
 * minutes by minutesHalfUp (Gergin Borisov's answer 14), is m. The hours of
 * the first and of the last departure are never steady, so that the first and
 * the last train stay readable. A run of at least MIXED.minHours consecutive
 * steady hours with the same m becomes one joined row {kind: 'span', from, to,
 * interval, count, range}; every other hour is a minutes row {kind: 'mins',
 * hour, label, mins} as in option A.
 */
export function mixedRows(departures, from, to) {
  const ts = departures.map((d) => (typeof d === 'number' ? d : d.t));
  const rows = hourRows(departures, from, to);
  const mins = rows.map((r) => ({ kind: 'mins', ...r }));
  if (!ts.length) return mins;
  const firstH = Math.floor(ts[0] / 3600), lastH = Math.floor(ts[ts.length - 1] / 3600);
  const ending = new Map();
  for (let j = 1; j < ts.length; j++) {
    const h = Math.floor(ts[j] / 3600);
    if (!ending.has(h)) ending.set(h, new Set());
    ending.get(h).add(minutesHalfUp(ts[j] - ts[j - 1]));
  }
  const steady = (h) => (h !== firstH && h !== lastH && ending.get(h)?.size === 1 ? [...ending.get(h)][0] : null);
  const out = [];
  for (let k = 0; k < rows.length;) {
    const m = steady(rows[k].hour);
    let e = k;
    if (m !== null) while (e + 1 < rows.length && steady(rows[e + 1].hour) === m) e++;
    if (m !== null && e - k + 1 >= MIXED.minHours) {
      const a = rows[k].hour, b = rows[e].hour;
      out.push({ kind: 'span', from: a, to: b, interval: m,
        count: rows.slice(k, e + 1).reduce((n, r) => n + r.mins.length, 0),
        range: `${pad2(a % 24)}:00 - ${pad2((b + 1) % 24)}:00` });
      k = e + 1;
    } else {
      out.push(mins[k]);
      k++;
    }
  }
  return out;
}

/** Height of a column of option C in hour rows: a joined row counts MIXED.spanUnits. */
export const mixedUnits = (rows) => rows.reduce((n, r) => n + (r.kind === 'span' ? MIXED.spanUnits : 1), 0);

/**
 * Geometry of option C: like timesGeometry, but a section is as high as its
 * tallest column, counted in hour rows by mixedUnits.
 */
export function mixedGeometry(sections) {
  const units = sections.reduce((n, s) => n + (s.mixedUnits ?? 0), 0);
  const avail = TIMES.avail - TIMES.emptySection * sections.filter((s) => !s.hours).length;
  const rowH = units ? Math.min(TIMES.maxRowH, avail / units) : TIMES.maxRowH;
  return { units, ...minuteColumns(sections), rowH: Math.floor(rowH * 100) / 100 };
}

/**
 * The metro boards of a station on `date`.
 *
 * files   [{id, file}] stop files of the platforms; routes {routeId: route file}
 *
 * Every board: {id, timesId, single, columns [{route, line, dest {bg, en},
 * terminus}], sections [{dayType, date, dateLabel, chosen, label {bg, en},
 * periods, hours [from, to] | null, cols [{terminus, times, rows [{bg, en,
 * range, headway}], hours [{hour, label, mins}] | null, none}]}], geometry}.
 * Work comes first, then rest; the section of the chosen date has chosen =
 * true, the other one shows the nearest date of the other day type.
 *
 * Each board has four variants from the same departures (Gergin Borisov's
 * answer 13 of 1 December 2026): the intervals by period (rows, under `id`)
 * and three options of the trial with the departure times, drawn so that he
 * can choose one. Option A shows the minutes of every hour (hours, under
 * `timesId`, with `geometry` from timesGeometry). Option B shows the same
 * hours under the first/last train row at the full row height (under
 * `hourlyId`, with `hourly` from hourlyGeometry, on two sheets when
 * hourly.split). Option C joins the steady hours into one row with the
 * interval (mixed, under `mixedId`, with `mixedGeometry`; each section has
 * `mixedUnits`, the height of its tallest column in hour rows).
 */
export function metroBoards({ core, services, files, routes, station, date, offered = null }) {
  const pair = dayPair(core, date, offered);
  const dirs = departuresByDirection(core, services, files, date, routes).filter((d) => d.route.type === 'metro');
  const other = pair.find((x) => !x.chosen);
  const otherDirs = other.date
    ? new Map(departuresByDirection(core, services, files, other.date, routes).map((d) => [d.key, d]))
    : new Map();

  // Boards of departing trains, keyed by the next station.
  const boards = new Map();
  for (const dir of dirs) {
    const next = stationOf(core, dir.next) || 'end';
    const key = `dep-${next}`;
    if (!boards.has(key)) boards.set(key, { key, prev: prevStationOf(core, routes, dir), cols: [] });
    boards.get(key).cols.push({ dir, route: dir.route, terminus: false });
  }
  // Terminating lines join the board of the trains that arrive from the same side.
  for (const flow of terminatingFlows(core, station, routes, dirs)) {
    let b = [...boards.values()].find((x) => x.prev && x.prev === flow.prevStation);
    if (!b) {
      const key = `arr-${flow.prevStation || 'start'}`;
      if (!boards.has(key)) boards.set(key, { key, prev: flow.prevStation, cols: [] });
      b = boards.get(key);
    }
    if (!b.cols.some((c) => c.terminus && c.route.index === flow.route.index)) b.cols.push({ dir: null, route: flow.route, terminus: true });
  }

  const out = [];
  for (const b of boards.values()) {
    b.cols.sort((x, y) => compareRoutes(x.route, y.route) || (x.terminus - y.terminus));
    // The board has room for two columns; more lines go on further boards.
    for (let s = 0; s < b.cols.length; s += 2) {
      const part = b.cols.slice(s, s + 2);
      const columns = part.map((c) => ({
        route: c.route,
        line: metroNumber(c.route),
        dest: c.terminus ? null : { bg: c.dir.heads[0].head.bg, en: c.dir.heads[0].head.en },
        terminus: c.terminus,
      }));
      const sections = pair.map((x) => {
        const periods = METRO_PERIODS[x.dayType];
        const deps = part.map((c) => (c.terminus ? [] : ((x.chosen ? c.dir : otherDirs.get(c.dir.key))?.departures ?? [])));
        const hours = sectionHours(deps);
        return {
          dayType: x.dayType, date: x.date, dateLabel: x.date ? dateLabel(x.date) : null, chosen: x.chosen,
          label: METRO_LABELS[x.dayType], periods: periods.length, hours,
          cols: part.map((c, j) => {
            if (c.terminus) return { terminus: true, times: null, rows: [], hours: null, mixed: null, none: false };
            const d = deps[j];
            if (!d.length) return { terminus: false, times: null, rows: [], hours: null, mixed: null, none: true };
            return {
              terminus: false, none: false,
              times: span(d[0].t, d[d.length - 1].t, hhmm),
              rows: headwayBands(d, periods).map((band) => ({
                bg: band.bg, en: band.en, range: `${hhmm(band.from)} - ${hhmm(band.to)}`, headway: headwayText(band),
              })),
              hours: hourRows(d, hours[0], hours[1]),
              mixed: mixedRows(d, hours[0], hours[1]),
            };
          }),
        };
      });
      for (const sec of sections) {
        sec.mixedUnits = sec.hours ? Math.max(...sec.cols.map((c) => (c.mixed ? mixedUnits(c.mixed) : 0))) : 0;
      }
      const id = `metro-${b.key}${s ? '-' + (s / 2 + 1) : ''}`;
      const tail = id.replace(/^metro-/, '');
      out.push({ id, timesId: `metro-times-${tail}`, hourlyId: `metro-hourly-${tail}`, mixedId: `metro-mixed-${tail}`,
        single: columns.length === 1, columns, sections,
        geometry: timesGeometry(sections), hourly: hourlyGeometry(sections), mixedGeometry: mixedGeometry(sections) });
    }
  }
  // Departure boards first, in the order of their first line; then boards of terminating lines.
  return out.sort((a, b) => (a.id.startsWith('metro-arr') - b.id.startsWith('metro-arr')) ||
    compareRoutes(a.columns[0].route, b.columns[0].route) ||
    (a.columns[0].dest?.bg ?? '').localeCompare(b.columns[0].dest?.bg ?? '', 'bg'));
}
