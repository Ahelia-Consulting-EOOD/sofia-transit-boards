// Timetable computations for the boards, from the static files in site/data/.
// Pure functions: they take the parsed JSON objects and never fetch. data.js
// loads and caches the files; app.js and the boards call the functions here.
// The API is documented in docs/architecture.md, section „Сайт“.
//
// Times are seconds from the start of the GTFS service day (they can exceed
// 86 400 for trips after midnight), as in stop/<id>.json. A timetable for a
// date is the timetable of that service day: trips after midnight that belong
// to it come at its end, as on the printed boards.

import { localDate, serviceActive, hms } from './metro-rt.js';

export { localDate, hms };

// ---------------------------------------------------------------- indexes

const coreIndex = new WeakMap();

/**
 * Lookup tables over core.json, built once per core object:
 * stops, stations, routes (by id), poles (stop code → surface stops that share
 * it; one physical pole for bus, tram and trolleybus), dates (YYYYMMDD → k).
 */
export function indexCore(core) {
  let ix = coreIndex.get(core);
  if (ix) return ix;
  const poles = new Map();
  for (const s of core.stops) {
    if (s.station) continue;
    if (!poles.has(s.code)) poles.set(s.code, []);
    poles.get(s.code).push(s);
  }
  ix = {
    stops: new Map(core.stops.map((s) => [s.id, s])),
    stations: new Map(core.stations.map((s) => [s.id, s])),
    routes: new Map(core.routes.map((r, i) => [r.id, i])),
    poles,
    dates: new Map(core.dates.map((d, k) => [d, k])),
  };
  coreIndex.set(core, ix);
  return ix;
}

const TYPE_ORDER = { metro: 0, tram: 1, trolley: 2, bus: 3 };
const numPart = (s) => { const m = /\d+/.exec(s); return m ? +m[0] : Infinity; };

/** Sort order of lines on a board: metro, tram, trolleybus, bus; night lines last; then by number. */
export function compareRoutes(a, b) {
  return (a.night - b.night) || (TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) ||
    (numPart(a.short) - numPart(b.short)) || a.short.localeCompare(b.short, 'bg');
}

/** Route object of core.routes[i] with its index added as `index`. */
export function routeInfo(core, i) {
  return { index: i, ...core.routes[i] };
}

/** Lines serving the given stop ids (union of core.stops[].routes), sorted by compareRoutes. */
export function linesAt(core, stopIds) {
  const ix = indexCore(core);
  const set = new Set();
  for (const id of stopIds) for (const r of ix.stops.get(id)?.routes ?? []) set.add(r);
  return [...set].map((i) => routeInfo(core, i)).sort(compareRoutes);
}

// ---------------------------------------------------------------- dates

/** Index k of a date in core.dates, or -1 when the feed is not valid on it. */
export function dateIndex(core, date) {
  return indexCore(core).dates.get(date) ?? -1;
}

/** "work" or "rest" for a date of the feed (core.dayType), or null outside the feed. */
export function dayType(core, date) {
  const k = dateIndex(core, date);
  return k < 0 ? null : core.dayType[k];
}

/**
 * How far ahead the day selector reaches, in calendar months from today. The
 * city publishes one file for a whole year, but it does not confirm the later
 * dates, so the selector stops here (a decision of the project of 1 December
 * 2026; the site says that later dates are not confirmed by the city).
 */
export const HORIZON_MONTHS = 3;

/**
 * The last date of the horizon for a YYYYMMDD date: the same day of the month
 * `months` calendar months later, or the last day of that month when it is
 * shorter (30.11 + 3 months = 28.02 or 29.02).
 */
export function horizonEnd(today, months = HORIZON_MONTHS) {
  const y = +today.slice(0, 4), m = +today.slice(4, 6) - 1 + months, d = +today.slice(6, 8);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, m, Math.min(d, last)));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}`;
}

/**
 * The dates the day selector offers at instant nowMs: today in Europe/Sofia and
 * the later dates of core.dates up to horizonEnd(today), never after the end of
 * the feed. Past dates and dates outside the feed never appear; the list is
 * empty when the feed has expired.
 */
export function selectableDates(core, nowMs) {
  const today = localDate(nowMs);
  const last = horizonEnd(today);
  return core.dates.filter((d) => d >= today && d <= last && (!core.feed?.end || d <= core.feed.end));
}

/**
 * The date to show for a date asked in the address: the asked date when the
 * selector offers it, otherwise the first offered date (null when none is
 * offered). `rejected` is the asked date when it was replaced, else null.
 */
export function resolveDate(asked, offered) {
  if (asked && offered.includes(asked)) return { date: asked, rejected: null };
  return { date: offered[0] ?? null, rejected: asked || null };
}

/** True when today in Europe/Sofia is before the first date of the feed (core.feed.start). */
export function feedNotStarted(core, nowMs) {
  return !!core.feed?.start && localDate(nowMs) < core.feed.start;
}

/** True when today in Europe/Sofia is after the last date of the feed (core.feed.end). */
export function feedExpired(core, nowMs) {
  return !!core.feed?.end && localDate(nowMs) > core.feed.end;
}

/** Day of the week of a YYYYMMDD date, 0 = Sunday … 6 = Saturday. */
export function weekday(date) {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))).getUTCDay();
}

/** Indexes of the services active on core.dates[k] (bit k of services.bits[i]). */
export function activeServices(services, k) {
  const out = new Set();
  if (k < 0) return out;
  for (let i = 0; i < services.bits.length; i++) if (serviceActive(services, i, k)) out.add(i);
  return out;
}

const activeCache = new WeakMap();
function activeFor(services, k) {
  let m = activeCache.get(services);
  if (!m) { m = new Map(); activeCache.set(services, m); }
  if (!m.has(k)) m.set(k, activeServices(services, k));
  return m.get(k);
}

// ---------------------------------------------------------------- departures

/**
 * All departures on a date from one or more stops, grouped by line and
 * destination.
 *
 * stopFiles  [{id, file}] where file is the parsed stop/<id>.json (or null
 *            when the stop has no file, i.e. no departures)
 *
 * Returns groups sorted by line (compareRoutes) and then by destination name:
 * {key, stopId, route (routeInfo), head ({bg, en}), headIndex, patterns
 * [{p, i}], next (stop index after this stop, or -1), departures
 * [{t, head, p, i, service}] sorted by t, first, last (seconds or null)}.
 * Groups with no departure on the date are left out.
 */
export function departuresByHead(core, services, stopFiles, date) {
  const k = dateIndex(core, date);
  const active = activeFor(services, k);
  const groups = new Map();
  for (const { id, file } of stopFiles) {
    for (const g of file?.g ?? []) {
      const key = `${id}|${g.r}|${g.h}`;
      let grp = groups.get(key);
      if (!grp) {
        grp = { key, stopId: id, route: routeInfo(core, g.r), head: core.heads[g.h], headIndex: g.h, patterns: [], departures: [] };
        groups.set(key, grp);
      }
      grp.patterns.push({ p: g.p, i: g.i });
      for (const [sv, times] of Object.entries(g.s)) {
        if (!active.has(+sv)) continue;
        for (const t of times) grp.departures.push({ t, head: g.h, p: g.p, i: g.i, service: +sv });
      }
    }
  }
  const out = [];
  for (const grp of groups.values()) {
    if (!grp.departures.length) continue;
    grp.departures.sort((a, b) => a.t - b.t);
    grp.first = grp.departures[0].t;
    grp.last = grp.departures[grp.departures.length - 1].t;
    out.push(grp);
  }
  return out.sort((a, b) => compareRoutes(a.route, b.route) || a.head.bg.localeCompare(b.head.bg, 'bg'));
}

/**
 * The same departures grouped by line and direction. A direction is the set of
 * patterns of one line that leave this stop towards the same next stop, so a
 * short working (for example M1 to Младост I) is in the same direction as the
 * full trip it shares the track with. Needs the route files to know the next
 * stop.
 *
 * routes  {routeId: parsed route/<id>.json}
 *
 * Returns {key, stopId, route, next, heads [{head, headIndex, count}] (most
 * departures first; heads[0] is the main destination), departures (with
 * `head` on each), first, last}.
 */
export function departuresByDirection(core, services, stopFiles, date, routes) {
  const byHead = departuresByHead(core, services, stopFiles, date);
  const dirs = new Map();
  for (const grp of byHead) {
    const route = routes[grp.route.id];
    for (const d of grp.departures) {
      const pat = route?.patterns[d.p];
      const next = pat && d.i + 1 < pat.stops.length ? pat.stops[d.i + 1] : -1;
      const key = `${grp.stopId}|${grp.route.index}|${next}`;
      let dir = dirs.get(key);
      if (!dir) { dir = { key, stopId: grp.stopId, route: grp.route, next, headCount: new Map(), departures: [] }; dirs.set(key, dir); }
      dir.departures.push(d);
      dir.headCount.set(d.head, (dir.headCount.get(d.head) ?? 0) + 1);
    }
  }
  const out = [];
  for (const dir of dirs.values()) {
    dir.departures.sort((a, b) => a.t - b.t);
    dir.heads = [...dir.headCount].map(([h, count]) => ({ head: core.heads[h], headIndex: h, count }))
      .sort((a, b) => b.count - a.count || a.headIndex - b.headIndex);
    delete dir.headCount;
    dir.first = dir.departures[0].t;
    dir.last = dir.departures[dir.departures.length - 1].t;
    out.push(dir);
  }
  return out.sort((a, b) => compareRoutes(a.route, b.route) || a.heads[0].head.bg.localeCompare(b.heads[0].head.bg, 'bg'));
}

/** First and last departure of a list ({t} objects or seconds), or nulls when empty. */
export function firstLast(departures) {
  if (!departures.length) return { first: null, last: null };
  const t = (d) => (typeof d === 'number' ? d : d.t);
  return { first: t(departures[0]), last: t(departures[departures.length - 1]) };
}

/** "HH:MM" of service seconds, with hours past 24 wrapped (25:10 → "01:10"); seconds are dropped. */
export function hhmm(t) {
  const h = Math.floor(t / 3600) % 24, m = Math.floor((t % 3600) / 60);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

/**
 * The hour-by-minute grid of a timetable board. Rows are service hours in
 * order (hour 24 and later come after 23); `label` is the clock hour (24 → "00").
 * Each entry keeps the departure object and its minute and second.
 *
 * Returns [{hour, label, items [{min, sec, dep}]}], only hours that have departures.
 */
export function hourGrid(departures) {
  const rows = new Map();
  for (const dep of departures) {
    const t = typeof dep === 'number' ? dep : dep.t;
    const hour = Math.floor(t / 3600);
    if (!rows.has(hour)) rows.set(hour, { hour, label: String(hour % 24).padStart(2, '0'), items: [] });
    rows.get(hour).items.push({ min: Math.floor((t % 3600) / 60), sec: t % 60, dep });
  }
  return [...rows.values()].sort((a, b) => a.hour - b.hour);
}

/**
 * Periods of the day on the metro timetable board, from Gergin Borisov's board
 * for Сливница (his design file 01-slivnitsa.ai, page 1, which is not part of
 * the public repository): four on working days, three on rest days.
 * `from`/`to` are service seconds; null means the first or the last departure.
 */
export const METRO_PERIODS = {
  work: [
    { bg: 'Рано сутрин', en: 'Early mornings', from: null, to: 6.5 * 3600 },
    { bg: 'Сутрин', en: 'Mornings', from: 6.5 * 3600, to: 10.5 * 3600 },
    { bg: 'През деня', en: 'During the day', from: 10.5 * 3600, to: 20.5 * 3600 },
    { bg: 'Вечер', en: 'Late nights', from: 20.5 * 3600, to: null },
  ],
  rest: [
    { bg: 'Сутрин', en: 'Mornings', from: null, to: 8.5 * 3600 },
    { bg: 'През деня', en: 'During the day', from: 8.5 * 3600, to: 20.5 * 3600 },
    { bg: 'Вечер', en: 'Late nights', from: 20.5 * 3600, to: null },
  ],
};

/**
 * Whole minutes of a duration in seconds, rounded by the arithmetic rule:
 * below half a minute down, from half a minute up (5 min 29 s → 5,
 * 5 min 30 s → 6). The rule is Gergin Borisov's answer 14 of 1 December 2026.
 */
export function minutesHalfUp(seconds) {
  return Math.floor((seconds + 30) / 60);
}

/**
 * Headway bands for the metro board. For each period, the intervals between
 * consecutive departures whose earlier departure falls in [from, to) give the
 * smallest and largest headway. Minutes are rounded to a whole minute by the
 * arithmetic rule, so that half a minute goes up (minutesHalfUp, Gergin
 * Borisov's answer 14 of 1 December 2026); minS and maxS keep the exact seconds.
 *
 * departures  sorted departures ({t} or seconds) of one direction
 * periods     METRO_PERIODS.work, METRO_PERIODS.rest or own list
 *
 * Returns [{bg, en, from, to, minS, maxS, minMin, maxMin, count}] where from/to
 * are the actual band limits (first or last departure at the ends) and count is
 * the number of departures in the band. A period without departures is left out.
 */
export function headwayBands(departures, periods) {
  const ts = departures.map((d) => (typeof d === 'number' ? d : d.t));
  if (!ts.length) return [];
  const first = ts[0], last = ts[ts.length - 1];
  const out = [];
  for (const p of periods) {
    const lo = p.from ?? -Infinity, hi = p.to ?? Infinity;
    let minS = Infinity, maxS = -Infinity, count = 0;
    for (let j = 0; j < ts.length; j++) {
      if (ts[j] < lo || ts[j] >= hi) continue;
      count++;
      if (j + 1 < ts.length) {
        const gap = ts[j + 1] - ts[j];
        if (gap < minS) minS = gap;
        if (gap > maxS) maxS = gap;
      }
    }
    if (!count) continue;
    if (minS === Infinity) minS = maxS = null;
    out.push({
      bg: p.bg, en: p.en,
      from: p.from === null ? first : Math.max(p.from, first),
      to: p.to === null ? last : Math.min(p.to, last),
      minS, maxS,
      minMin: minS === null ? null : minutesHalfUp(minS),
      maxMin: maxS === null ? null : minutesHalfUp(maxS),
      count,
    });
  }
  return out;
}

// ---------------------------------------------------------------- patterns

/**
 * The stops of pattern p of a route before and after position i, with running
 * time from route/<id>.json `offs`.
 *
 * Returns {before, after}: lists of {index, id, code, name, nameEn, station,
 * offset (signed seconds relative to stop i), min (rounded absolute minutes)};
 * `before` runs from the first stop of the pattern, `after` to the last.
 */
export function patternStops(core, route, p, i) {
  const pat = route.patterns[p];
  const at = pat.offs[i];
  const item = (j) => {
    const s = core.stops[pat.stops[j]];
    const offset = pat.offs[j] - at;
    return { index: pat.stops[j], id: s.id, code: s.code, name: s.name, nameEn: s.nameEn, station: s.station, offset, min: Math.round(Math.abs(offset) / 60) };
  };
  const before = [], after = [];
  for (let j = 0; j < i; j++) before.push(item(j));
  for (let j = i + 1; j < pat.stops.length; j++) after.push(item(j));
  return { before, after };
}

// ---------------------------------------------------------------- connections

/**
 * Metro stations connected to a surface stop by rule Р-1 (connect.json).
 * Returns [{station (core station), letter, exits, walkM, walkS, lines}].
 */
export function metroConnections(core, connect, stopId) {
  const ix = indexCore(core);
  const out = [];
  for (const stId of connect.stops[stopId] ?? []) {
    const station = ix.stations.get(stId);
    const rec = connect.stations[stId]?.stops.find((x) => x.stop === stopId);
    if (!station || !rec) continue;
    out.push({ station, letter: rec.letter, exits: rec.exits, walkM: rec.walkM, walkS: rec.walkS, lines: linesAt(core, station.platforms) });
  }
  return out;
}

/**
 * Surface stops connected to a metro station by rule Р-1 (connect.json), in the
 * order of their letters. Returns {exits, group, stops [{stop (core stop),
 * letter, exits, walkM, walkS, lines}]}, or null when the station is unknown.
 */
export function surfaceConnections(core, connect, stationId) {
  const ix = indexCore(core);
  const rec = connect.stations[stationId];
  if (!rec) return null;
  return {
    exits: rec.exits,
    group: rec.group ?? null,
    stops: rec.stops.map((x) => {
      const stop = ix.stops.get(x.stop);
      return { stop, letter: x.letter, exits: x.exits, walkM: x.walkM, walkS: x.walkS, lines: linesAt(core, [x.stop]) };
    }),
  };
}

// ---------------------------------------------------------------- selection

/**
 * The stop ids behind a selection: a surface pole (all stops with this code)
 * or a metro station (its platforms). kind is "stop" or "station".
 */
export function selectionStopIds(core, kind, id) {
  const ix = indexCore(core);
  if (kind === 'station') return ix.stations.get(id)?.platforms ?? [];
  return (ix.poles.get(id) ?? []).map((s) => s.id);
}

// ---------------------------------------------------------------- termini

function metresBetween(a, b) {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k), y = (b.lat - a.lat) * k;
  return Math.hypot(x, y) * 6371008.8;
}

/**
 * The lines that end at a pole: they stop at one of `stopIds` but no trip
 * leaves from there (the last stop of a trip has no departures and therefore
 * no stop file). For each such line, the nearest first stop of its patterns
 * within maxM metres is where its trips start; these are grouped by pole.
 *
 * files   [{id, file}] the stop files of stopIds (file null when missing)
 * routes  {routeId: route file} for the lines at the pole
 *
 * Returns null when every line at the pole also leaves from it, otherwise
 * {all (true when nothing leaves from the pole), lines (the ending lines),
 * from: [{code, name, nameEn, distM, lines}] sorted by distance}.
 */
export function endingLines(core, stopIds, files, routes, { maxM = 800 } = {}) {
  const ix = indexCore(core);
  const departing = new Set();
  for (const { file } of files) for (const g of file?.g ?? []) departing.add(g.r);
  const all = linesAt(core, stopIds).filter((r) => r.type !== 'metro');
  const lines = all.filter((r) => !departing.has(ix.routes.get(r.id)));
  if (!lines.length) return null;
  const here = ix.stops.get(stopIds[0]);
  const own = new Set(stopIds);
  const poles = new Map();
  for (const r of lines) {
    let best = null;
    for (const p of routes[r.id]?.patterns ?? []) {
      const s = core.stops[p.stops[0]];
      if (!s || own.has(s.id)) continue;
      const d = metresBetween(here, s);
      if (d <= maxM && (!best || d < best.d)) best = { s, d };
    }
    if (!best) continue;
    const code = best.s.code;
    if (!poles.has(code)) poles.set(code, { code, name: best.s.name, nameEn: best.s.nameEn, distM: Math.round(best.d), lines: [] });
    poles.get(code).lines.push(r);
  }
  return { all: departing.size === 0, lines, from: [...poles.values()].sort((a, b) => a.distM - b.distM) };
}
