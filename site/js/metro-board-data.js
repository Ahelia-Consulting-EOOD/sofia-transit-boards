// Data for the metro platform screens, computed only from a decoded GTFS
// Realtime trip-updates feed and core.json (never from the timetable).
// The rules are documented in docs/architecture.md, section „Метро в реално време“.

import { HALF_DWELL_S, INCOMING_S } from './metro-rt.js';

const coreIndex = new WeakMap();
function index(core) {
  let ix = coreIndex.get(core);
  if (!ix) {
    ix = {
      stops: new Map(core.stops.map((s) => [s.id, s])),
      routes: new Map(core.routes.map((r) => [r.id, r])),
    };
    coreIndex.set(core, ix);
  }
  return ix;
}

const norm = (s) => String(s).trim().toLocaleLowerCase('bg');

/**
 * The normal terminals of a route: the distinct names in its long name, split
 * at a spaced hyphen or dash („Бизнес парк – Сливница – Бизнес парк“ gives
 * Бизнес парк and Сливница). Names are compared without regard to case.
 */
export function normalTerminals(route) {
  const names = String(route?.long ?? '').split(/\s+[-\u2013\u2014]\s+/).map(norm).filter(Boolean);
  return new Set(names);
}

/**
 * Upcoming departures from platform stop `stopId` at instant `nowMs`.
 *
 * feed     decoded trip-updates FeedMessage (decodeFeed result)
 * core     parsed core.json
 * options  perGroup (default 3): departures kept per group
 *          terminals: {routeId: [names]} to override normalTerminals()
 *
 * Returns {stopId, now, noFurtherTrains, groups[]}; each group is one route
 * and destination: {routeId, short, color, text, destinationId, destination
 * {bg, en}, shortTurn, departures[{tripId, time, secondsUntil, minutes,
 * arriving}]}. Groups are ordered by route and then by the first departure.
 */
export function stopArrivals(feed, core, stopId, nowMs, options = {}) {
  const perGroup = options.perGroup ?? 3;
  const nowS = Math.floor(nowMs / 1000);
  const ix = index(core);
  const groups = new Map();
  for (const e of feed.entity ?? []) {
    const tu = e.trip_update;
    if (!tu || e.is_deleted || tu.trip?.schedule_relationship === 'CANCELED') continue;
    const stus = tu.stop_time_update ?? [];
    const at = stus.findIndex((u) => u.stop_id === stopId);
    if (at < 0 || at === stus.length - 1) continue; // not served, or the train terminates here
    const u = stus[at];
    if (u.schedule_relationship === 'SKIPPED' || u.schedule_relationship === 'NO_DATA') continue;
    const time = Number(u.departure?.time ?? u.arrival?.time);
    if (!Number.isFinite(time) || time + HALF_DWELL_S < nowS) continue; // already left
    const last = stus[stus.length - 1];
    const routeId = tu.trip.route_id;
    const key = routeId + '\u0000' + last.stop_id;
    let g = groups.get(key);
    if (!g) {
      const route = ix.routes.get(routeId);
      const dest = ix.stops.get(last.stop_id);
      const ends = options.terminals?.[routeId]
        ? new Set(options.terminals[routeId].map(norm)) : normalTerminals(route);
      g = {
        routeId,
        short: route?.short ?? routeId,
        color: route?.color,
        text: route?.text,
        destinationId: last.stop_id,
        destination: { bg: dest?.name ?? last.stop_id, en: dest?.nameEn ?? last.stop_id },
        shortTurn: ends.size >= 2 && dest ? !ends.has(norm(dest.name)) : false,
        departures: [],
      };
      groups.set(key, g);
    }
    const secondsUntil = time - nowS;
    g.departures.push({
      tripId: tu.trip.trip_id,
      time,
      secondsUntil,
      minutes: Math.max(0, Math.floor(secondsUntil / 60)),
      arriving: secondsUntil <= INCOMING_S,
    });
  }
  const list = [...groups.values()];
  for (const g of list) {
    g.departures.sort((a, b) => a.time - b.time);
    g.departures = g.departures.slice(0, perGroup);
  }
  list.sort((a, b) => a.short.localeCompare(b.short, 'bg') || a.departures[0].time - b.departures[0].time);
  return { stopId, now: nowS, noFurtherTrains: list.length === 0, groups: list };
}
