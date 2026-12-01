// Departures from a surface stop for the live board: the trips of the city
// trip-updates feed that call at the stop (live), completed with the timetable
// for the lines and destinations the feed does not yet cover (scheduled).
// Pure functions; the rules are documented in docs/architecture.md, section
// „Динамичен изглед“.

import { indexCore, routeInfo, departuresByHead, dateIndex, compareRoutes } from '../schedule.js';
import { localDate, serviceDayBase } from '../metro-rt.js';

/** How far ahead the board looks, in seconds. */
export const HORIZON_S = 3600;
/** A departure stays on the board this many seconds after its time. */
export const GRACE_S = 30;
/** Rows on the board. */
export const MAX_ROWS = 12;
/** A scheduled departure of a line and destination is shown only this many seconds after its last live one. */
export const AFTER_LIVE_S = 60;

const MODE_BY_PREFIX = [['TM', 'tram'], ['TB', 'trolley'], ['A', 'bus'], ['M', 'metro']];

/** The core route for a feed route id, or a stand-in built from the id when core does not know it. */
export function routeFor(core, routeId) {
  const i = indexCore(core).routes.get(routeId);
  if (i !== undefined) return routeInfo(core, i);
  const type = MODE_BY_PREFIX.find(([p]) => String(routeId).startsWith(p))?.[1] ?? 'bus';
  return { id: routeId, short: String(routeId).replace(/^(TM|TB|A|M)/, ''), type, night: false, excursion: false, color: null, text: null, unknown: true };
}

/**
 * The shape id inside a city trip id. The city feed builds trip ids as
 * <route>-<shape>-…, for example A84-A2228-4-17-5907013010; null when the id
 * has another form.
 */
export function tripShape(tripId) {
  const parts = String(tripId).split('-');
  return parts.length >= 3 && parts[1] ? parts[1] : null;
}

/** Head index of a trip from its shape and the route file, or null. */
function headOfTrip(routeFile, tripId) {
  const shape = tripShape(tripId);
  if (!shape || !routeFile) return null;
  const p = routeFile.patterns.find((x) => x.shape === shape);
  return p ? p.h : null;
}

/**
 * Live departures from the stops `stopIds` (the GTFS stops of one pole) in the
 * trip-updates feed, at reference instant refS (epoch seconds).
 *
 * routes  {routeId: route file}, used to name the destination as the
 *         timetable does (the head sign of the trip's pattern); without it,
 *         or when the trip id has no known shape, the destination is the
 *         trip's last stop in the feed.
 *
 * A trip that ends at the stop, a skipped stop and a cancelled trip give no
 * row. Returns rows {source: "live", tripId, routeId, route, headIndex,
 * head {bg, en}, stopId, time, secondsUntil, minutes}.
 */
export function liveDepartures(tuFeed, core, stopIds, refS, { routes = {}, horizonS = HORIZON_S } = {}) {
  const ix = indexCore(core);
  const ids = new Set(stopIds);
  const out = [];
  for (const e of tuFeed?.entity ?? []) {
    const tu = e.trip_update;
    if (!tu || e.is_deleted || tu.trip?.schedule_relationship === 'CANCELED') continue;
    const stus = tu.stop_time_update ?? [];
    const at = stus.findIndex((u) => ids.has(u.stop_id));
    if (at < 0 || at === stus.length - 1) continue;
    const u = stus[at];
    if (u.schedule_relationship === 'SKIPPED' || u.schedule_relationship === 'NO_DATA') continue;
    const time = Number(u.departure?.time ?? u.arrival?.time);
    if (!Number.isFinite(time) || time < refS - GRACE_S || time > refS + horizonS) continue;
    const routeId = tu.trip.route_id;
    const route = routeFor(core, routeId);
    const h = headOfTrip(routes[routeId], tu.trip.trip_id);
    let head;
    if (h !== null && core.heads[h]) head = core.heads[h];
    else {
      const last = ix.stops.get(stus[stus.length - 1].stop_id);
      head = { bg: last?.name ?? stus[stus.length - 1].stop_id, en: last?.nameEn ?? '' };
    }
    out.push(row('live', { tripId: tu.trip.trip_id, routeId, route, headIndex: h, head, stopId: u.stop_id, time }, refS));
  }
  return out.sort(byTime);
}

/**
 * Timetable departures from the stops in the next horizonS seconds after
 * refS, from the stop files of the service days today and yesterday (a trip
 * after midnight belongs to the previous service day). Departures at the last
 * stop of a pattern (arrivals) are left out.
 *
 * stopFiles  [{id, file}] as for schedule.js departuresByHead
 * routes     {routeId: route file}, to know whether the stop is a pattern's last
 *
 * Returns rows {source: "scheduled", routeId, route, headIndex, head, stopId,
 * time, secondsUntil, minutes}.
 */
export function scheduledDepartures(core, services, stopFiles, refS, { routes = {}, horizonS = HORIZON_S } = {}) {
  const out = [];
  const today = localDate(refS * 1000);
  const dates = [prevDate(today), today];
  for (const date of dates) {
    if (dateIndex(core, date) < 0) continue;
    const base = serviceDayBase(date);
    for (const g of departuresByHead(core, services, stopFiles, date)) {
      for (const d of g.departures) {
        const time = base + d.t;
        if (time < refS || time > refS + horizonS) continue;
        const pat = routes[g.route.id]?.patterns[d.p];
        if (pat && d.i === pat.stops.length - 1) continue;
        out.push(row('scheduled', { routeId: g.route.id, route: g.route, headIndex: g.headIndex, head: g.head, stopId: g.stopId, time }, refS));
      }
    }
  }
  return out.sort(byTime);
}

/**
 * The next timetable departure of every line and destination at the stops
 * after refS, looking up to `days` service days ahead (today's and
 * yesterday's service days included, as in scheduledDepartures). For the board
 * when nothing leaves within the horizon, typically at night: it then shows
 * when each line's first trip leaves. Departures at the last stop of a pattern
 * are left out. Returns rows as scheduledDepartures, with `first: true`,
 * sorted by time.
 */
export function firstDepartures(core, services, stopFiles, refS, { routes = {}, days = 3 } = {}) {
  const today = localDate(refS * 1000);
  const dates = [prevDate(today), today];
  for (let k = 1; k < days; k++) dates.push(addDays(today, k));
  const best = new Map();
  for (const date of dates) {
    if (dateIndex(core, date) < 0) continue;
    const base = serviceDayBase(date);
    for (const g of departuresByHead(core, services, stopFiles, date)) {
      const key = g.route.id + '|' + g.headIndex;
      for (const d of g.departures) {
        const time = base + d.t;
        if (time < refS) continue;
        if (best.has(key) && best.get(key).time <= time) break; // departures are in time order
        const pat = routes[g.route.id]?.patterns[d.p];
        if (pat && d.i === pat.stops.length - 1) continue;
        best.set(key, row('scheduled', { routeId: g.route.id, route: g.route, headIndex: g.headIndex, head: g.head, stopId: g.stopId, time, first: true }, refS));
        break;
      }
    }
  }
  return [...best.values()].sort(byTime);
}

/**
 * The rows of the board: every live departure, and the scheduled departures of
 * a line and destination that the feed does not cover. The feed carries no
 * scheduled time for its trips, so a timetable departure cannot be matched to
 * a live trip one by one; it is shown only when its line and destination have
 * no live trip, or when it comes more than AFTER_LIVE_S after the last live
 * one. Rows are sorted by time and cut to `max`.
 */
export function mergeDepartures(live, scheduled, { max = MAX_ROWS } = {}) {
  const key = (r) => r.routeId + '|' + (r.headIndex ?? r.head.bg);
  const lastLive = new Map();
  for (const r of live) lastLive.set(key(r), Math.max(lastLive.get(key(r)) ?? -Infinity, r.time));
  const kept = scheduled.filter((r) => {
    const l = lastLive.get(key(r));
    return l === undefined || r.time > l + AFTER_LIVE_S;
  });
  return [...live, ...kept].sort(byTime).slice(0, max);
}

/** The lines of the rows for the board's legend: distinct routes in board order. */
export function linesOfRows(rows) {
  const seen = new Map();
  for (const r of rows) if (!seen.has(r.routeId)) seen.set(r.routeId, r.route);
  return [...seen.values()].sort(compareRoutes);
}

function row(source, fields, refS) {
  const secondsUntil = fields.time - refS;
  return { source, ...fields, secondsUntil, minutes: Math.max(0, Math.floor(secondsUntil / 60)) };
}

function byTime(a, b) {
  return a.time - b.time || String(a.route.short).localeCompare(String(b.route.short), 'bg', { numeric: true });
}

function addDays(yyyymmdd, n) {
  const d = new Date(Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8) + n));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function prevDate(yyyymmdd) {
  return addDays(yyyymmdd, -1);
}
