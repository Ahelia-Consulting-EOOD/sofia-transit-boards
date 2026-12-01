// View model of the surface stop board, templates (a) and (b) of Annex 1 to
// Decision No 810 of the Sofia Municipal Council (pages 14 and 15 of the
// scanned annex, which is not part of the public repository). Pure: it takes
// the parsed data files and returns plain objects that render.js turns into the board.

import { departuresByDirection, hourGrid, hhmm, patternStops, indexCore } from '../schedule.js';
import { dayPair, dateLabel, modeClass, transferLines, span, mainPattern } from './common.js';

export const STOP_LABELS = {
  work: { bg: 'Работни дни', en: 'Workdays' },
  rest: { bg: 'Празнични и почивни дни', en: 'Holidays & weekends' },
  night: { bg: 'Всяка нощ', en: 'Every night' },
};

// Geometry of the board in pt, from boards.css (.bs-hours, .route-strip).
const HOURS = { rows: 22, rowH: 13.7, cols: 13, colw: 18.7, nightCols: 8 };
const STRIP = {
  day: { avail: 210, row: 17.8 },     // top 620pt, bottom margin to 830pt
  night: { avail: 404, row: 18.2 },   // top 426pt
  minRow: 11,                         // below this, early stops are left out
  enRow: 14,                          // below this, English names are hidden
};
// Hour rows always shown, as on the originals: 04 … 01 by day, 23 … 06 by night.
const DAY_HOURS = [4, 25];
const NIGHT_HOURS = [23, 30];

const pad = (n) => String(n).padStart(2, '0');

/**
 * The hour rows of one column between service hours from and to (inclusive):
 * [{hour, label, mins ["05", "19", …]}]. Hours without departures stay empty.
 */
export function hourRows(departures, from, to) {
  const grid = new Map(hourGrid(departures).map((r) => [r.hour, r]));
  const out = [];
  for (let h = from; h <= to; h++) {
    out.push({ hour: h, label: pad(h % 24), mins: (grid.get(h)?.items ?? []).map((x) => pad(x.min)) });
  }
  return out;
}

/** The hour range [from, to] that holds every departure of the lists and the fixed range. */
export function hourRange(lists, night) {
  let [from, to] = night ? NIGHT_HOURS : DAY_HOURS;
  for (const deps of lists) {
    for (const d of deps) {
      const h = Math.floor(d.t / 3600);
      if (h < from) from = h;
      if (h > to) to = h;
    }
  }
  return [from, to];
}

/**
 * The route strip „Маршрут от тази спирка“ for pattern p of a route, at
 * position i. Stops before are past, stop i is current with offset „0“ and the
 * stops after are future with „+minutes“. Returns {rows, row, hideEn, trimmed,
 * cols [[item]], turns [{past}]} where an item is {id, name, nameEn, state,
 * offset, transfers [line numbers], gap}.
 */
export function routeStrip(core, connect, routeFile, p, i, night) {
  const ix = indexCore(core);
  const { before, after } = patternStops(core, routeFile, p, i);
  const cur = core.stops[routeFile.patterns[p].stops[i]];
  const item = (s, state, offset) => ({
    id: s.id, name: s.name, nameEn: s.nameEn, state, offset,
    transfers: transferLines(core, connect, s.id), gap: false,
  });
  let items = [
    ...before.map((s) => item(s, 'past', null)),
    item(ix.stops.get(cur.id), 'current', '0'),
    ...after.map((s) => item(s, 'future', '+' + Math.round(s.offset / 60))),
  ];
  const g = night ? STRIP.night : STRIP.day;
  let rows = Math.ceil(items.length / 3);
  let row = g.row, trimmed = 0;
  if (rows * row > g.avail) {
    row = g.avail / rows;
    if (row < STRIP.minRow) {
      const maxRows = Math.floor(g.avail / STRIP.minRow);
      const drop = items.length - maxRows * 3 + 1;
      const cutFrom = (start, end, n) => { items.splice(start, n, { id: null, name: '…', nameEn: '', state: items[start].state, offset: null, transfers: [], gap: true }); };
      const pastCount = before.length;
      if (pastCount - 1 >= drop) cutFrom(1, pastCount, drop);
      else {
        // Not enough early stops: leave out stops before the last one instead.
        cutFrom(items.length - 1 - drop, items.length - 1, drop);
      }
      trimmed = drop;
      rows = maxRows;
      row = g.avail / rows;
    }
  }
  const cols = [items.slice(0, rows), items.slice(rows, 2 * rows), items.slice(2 * rows)];
  const turns = [];
  for (let j = 0; j < 2; j++) {
    if (!cols[j + 1].length) break;
    turns.push({ past: cols[j][cols[j].length - 1].state === 'past' });
  }
  return { rows, row: Math.round(row * 100) / 100, hideEn: row < STRIP.enRow, trimmed, cols, turns };
}

/**
 * One stop board per line and direction leaving the stop on `date`.
 *
 * files    [{id, file}] stop files of the pole (data.js timetable() loads them)
 * routes   {routeId: route file}
 *
 * Every board: {id, stopId, stop {name, nameEn, code}, letter, mode, night,
 * route, dest {bg, en}, heads, columns [{dayType, date, dateLabel, chosen,
 * label {bg, en}, times, rows, count}], hours {from, to, cols, colw, rowH},
 * strip (routeStrip)}. A day board has two columns (work, rest); the column
 * of the chosen date is the one with chosen = true. A night board has one
 * column, the chosen date, labelled „Всяка нощ“ when the departures on the
 * nearest date of the other day type are the same.
 */
export function stopBoards({ core, services, connect, files, routes, date, offered = null }) {
  const ix = indexCore(core);
  const pair = dayPair(core, date, offered);
  const chosenDirs = departuresByDirection(core, services, files, date, routes);
  const other = pair.find((x) => !x.chosen);
  const otherDirs = other.date ? new Map(departuresByDirection(core, services, files, other.date, routes).map((d) => [d.key, d])) : new Map();
  const letters = new Map();
  for (const st of Object.values(connect?.stations ?? {})) for (const x of st.stops) if (!letters.has(x.stop)) letters.set(x.stop, x.letter);

  return chosenDirs.map((dir) => {
    const stop = ix.stops.get(dir.stopId);
    const night = !!dir.route.night;
    const otherDir = otherDirs.get(dir.key) ?? null;
    const depsOf = (x) => (x.chosen ? dir.departures : otherDir?.departures ?? []);
    const [from, to] = hourRange(night ? [dir.departures] : [dir.departures, otherDir?.departures ?? []], night);

    let columns;
    if (night) {
      const same = !!otherDir && otherDir.departures.length === dir.departures.length &&
        otherDir.departures.every((d, k) => d.t === dir.departures[k].t);
      const t = pair.find((x) => x.chosen).dayType;
      columns = [{
        dayType: t, date, dateLabel: dateLabel(date), chosen: true, everyNight: same,
        label: same ? STOP_LABELS.night : STOP_LABELS[t],
        times: span(dir.first, dir.last, hhmm), rows: hourRows(dir.departures, from, to), count: dir.departures.length,
      }];
    } else {
      columns = pair.map((x) => {
        const deps = depsOf(x);
        return {
          dayType: x.dayType, date: x.date, dateLabel: x.date ? dateLabel(x.date) : null, chosen: x.chosen, everyNight: false,
          label: STOP_LABELS[x.dayType],
          times: deps.length ? span(deps[0].t, deps[deps.length - 1].t, hhmm) : null,
          rows: hourRows(deps, from, to), count: deps.length,
        };
      });
    }

    const perHour = Math.max(0, ...columns.flatMap((c) => c.rows.map((r) => r.mins.length)));
    const baseCols = night ? HOURS.nightCols : HOURS.cols;
    const width = baseCols * HOURS.colw;
    const cols = Math.max(baseCols, perHour);
    const nRows = to - from + 1;
    const hours = {
      from, to, cols,
      colw: Math.round((cols > baseCols ? width / cols : HOURS.colw) * 100) / 100,
      rowH: Math.round((nRows > HOURS.rows ? HOURS.rowH * HOURS.rows / nRows : HOURS.rowH) * 100) / 100,
    };

    const main = mainPattern(dir.departures.filter((d) => d.head === dir.heads[0].headIndex)) ?? mainPattern(dir.departures);
    const routeFile = routes[dir.route.id];
    const strip = routeFile && main ? routeStrip(core, connect, routeFile, main.p, main.i, night) : null;
    const nextId = dir.next >= 0 ? core.stops[dir.next].id : 'end';

    return {
      id: `stop-${dir.route.id}-${nextId}`,
      stopId: dir.stopId,
      stop: { name: stop.name, nameEn: stop.nameEn, code: stop.code },
      letter: letters.get(dir.stopId) ?? null,
      mode: modeClass(dir.route),
      night,
      excursion: !!dir.route.excursion,
      route: dir.route,
      dest: { bg: dir.heads[0].head.bg, en: dir.heads[0].head.en },
      heads: dir.heads.map((h) => ({ bg: h.head.bg, en: h.head.en, count: h.count })),
      columns,
      hours,
      strip,
    };
  });
}
