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

import { departuresByDirection, headwayBands, METRO_PERIODS, hhmm, indexCore, compareRoutes, routeInfo } from '../schedule.js';
import { dayPair, dateLabel, metroNumber, stationOf, span, mainPattern } from './common.js';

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
 * The metro boards of a station on `date`.
 *
 * files   [{id, file}] stop files of the platforms; routes {routeId: route file}
 *
 * Every board: {id, single, columns [{route, line, dest {bg, en}, terminus}],
 * sections [{dayType, date, dateLabel, chosen, label {bg, en}, periods, cols
 * [{terminus, times, rows [{bg, en, range, headway}], none}]}]}. Work comes
 * first, then rest; the section of the chosen date has chosen = true, the
 * other one shows the nearest date of the other day type.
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
        return {
          dayType: x.dayType, date: x.date, dateLabel: x.date ? dateLabel(x.date) : null, chosen: x.chosen,
          label: METRO_LABELS[x.dayType], periods: periods.length,
          cols: part.map((c) => {
            if (c.terminus) return { terminus: true, times: null, rows: [], none: false };
            const dir = x.chosen ? c.dir : otherDirs.get(c.dir.key);
            const deps = dir?.departures ?? [];
            if (!deps.length) return { terminus: false, times: null, rows: [], none: true };
            return {
              terminus: false, none: false,
              times: span(deps[0].t, deps[deps.length - 1].t, hhmm),
              rows: headwayBands(deps, periods).map((band) => ({
                bg: band.bg, en: band.en, range: `${hhmm(band.from)} - ${hhmm(band.to)}`, headway: headwayText(band),
              })),
            };
          }),
        };
      });
      out.push({ id: `metro-${b.key}${s ? '-' + (s / 2 + 1) : ''}`, single: columns.length === 1, columns, sections });
    }
  }
  // Departure boards first, in the order of their first line; then boards of terminating lines.
  return out.sort((a, b) => (a.id.startsWith('metro-arr') - b.id.startsWith('metro-arr')) ||
    compareRoutes(a.columns[0].route, b.columns[0].route) ||
    (a.columns[0].dest?.bg ?? '').localeCompare(b.columns[0].dest?.bg ?? '', 'bg'));
}
