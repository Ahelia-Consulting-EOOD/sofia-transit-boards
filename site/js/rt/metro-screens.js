// The metro platform screens (type f, Annex 1 pages 39-48) in the dynamic
// view. The configuration of the screens comes from the route topology: one
// screen per platform and direction of travel, a direction being the next
// station after the platform. Every figure on a screen comes only from the
// decoded metro trip-updates feed through metro-board-data.js stopArrivals;
// the timetable is never read here. The rules are documented in
// docs/architecture.md, section „Динамичен изглед“.

import { stopArrivals } from '../metro-board-data.js';
import { feedExpired, feedNotStarted } from '../schedule.js';

/**
 * The screens of a station.
 *
 * metroRoutes  {routeId: route file} for the metro routes of core
 *
 * Returns [{key, platformId, nextId, next {bg, en}, lines [{routeId, short,
 * line (1-4), terminal {bg, en}}]}], one per platform and next stop, ordered
 * by the line numbers and then by the next stop's name. A pattern that ends at
 * the platform gives no screen of its own.
 */
export function stationScreens(core, metroRoutes, stationId) {
  const station = core.stations.find((s) => s.id === stationId);
  if (!station) return [];
  const stopIndex = new Map(core.stops.map((s, i) => [s.id, i]));
  const screens = new Map();
  for (const platformId of station.platforms) {
    const pi = stopIndex.get(platformId);
    if (pi === undefined) continue;
    for (const route of core.routes) {
      if (route.type !== 'metro') continue;
      const file = metroRoutes[route.id];
      if (!file) continue;
      // The main terminal of the route in each direction: the head of the pattern with most trips.
      const byNext = new Map();
      for (const p of file.patterns) {
        const at = p.stops.indexOf(pi);
        if (at < 0 || at === p.stops.length - 1) continue;
        const nextId = core.stops[p.stops[at + 1]].id;
        const best = byNext.get(nextId);
        if (!best || (p.n ?? 0) > (best.n ?? 0)) byNext.set(nextId, p);
      }
      for (const [nextId, p] of byNext) {
        const key = platformId + '>' + nextId;
        let sc = screens.get(key);
        if (!sc) {
          const next = core.stops[stopIndex.get(nextId)];
          sc = { key, platformId, nextId, next: { bg: next.name, en: next.nameEn }, lines: [] };
          screens.set(key, sc);
        }
        sc.lines.push({ routeId: route.id, short: route.short, line: metroLine(route), terminal: core.heads[p.h] ?? { bg: '', en: '' } });
      }
    }
  }
  const list = [...screens.values()];
  for (const sc of list) sc.lines.sort((a, b) => a.line - b.line);
  list.sort((a, b) => a.lines[0].line - b.lines[0].line || a.next.bg.localeCompare(b.next.bg, 'bg'));
  return list;
}

/** The line number 1-4 of a metro route (M1 → 1), for the line colour classes. */
export function metroLine(route) {
  const m = /(\d+)/.exec(String(route.short ?? route.id));
  return m ? Number(m[1]) : 0;
}

/**
 * The next stop of every trip after `stopId` in the feed: tripId → stop id,
 * from the trip's own stop time updates.
 */
function nextStops(feed, stopId) {
  const out = new Map();
  for (const e of feed.entity ?? []) {
    const stus = e.trip_update?.stop_time_update ?? [];
    const at = stus.findIndex((u) => u.stop_id === stopId);
    if (at >= 0 && at < stus.length - 1) out.set(e.trip_update.trip.trip_id, stus[at + 1].stop_id);
  }
  return out;
}

/**
 * What each screen shows at nowMs, from the decoded trip-updates feed.
 *
 * Returns [{key, next, from, layout: "single" | "split" | "message" | "expired" | "notstarted", lines [{routeId,
 * short, line, state: "minutes" | "arriving" | "none", minutes (≥ 1 when
 * shown), destination {bg, en}, shortTurn, tripId}]}].
 *
 * A line's row is its earliest train towards the screen's direction. The
 * minutes are rounded down as the feed's stopArrivals gives them and shown as
 * at least 1, because 0 is the state „Пристигащ влак“ (a train within
 * INCOMING_S). A line with no train within the feed's horizon shows „Няма
 * повече влакове“; when no line of the screen has a train, the screen shows
 * the message to leave the station. After the last date of the feed
 * (core.feed.end) every screen has the layout "expired": the generated feed is
 * empty then, and the message to leave the station would be wrong, because
 * the trains have not stopped; only the timetable has expired. Before the first
 * date of the feed (core.feed.start) every screen has the layout "notstarted"
 * for the same reason, and `from` carries that first date for the text.
 */
export function screenModels(screens, tuFeed, core, nowMs) {
  const byPlatform = new Map();
  const out = [];
  const expired = feedExpired(core, nowMs);
  const notStarted = feedNotStarted(core, nowMs);
  for (const sc of screens) {
    let pf = byPlatform.get(sc.platformId);
    if (!pf) {
      pf = {
        arrivals: stopArrivals(tuFeed ?? { entity: [] }, core, sc.platformId, nowMs, { perGroup: 50 }),
        next: nextStops(tuFeed ?? { entity: [] }, sc.platformId),
      };
      byPlatform.set(sc.platformId, pf);
    }
    const lines = sc.lines.map((l) => {
      let best = null;
      for (const g of pf.arrivals.groups) {
        if (g.routeId !== l.routeId) continue;
        for (const d of g.departures) {
          if (pf.next.get(d.tripId) !== sc.nextId) continue;
          if (!best || d.time < best.d.time) best = { g, d };
        }
      }
      if (!best) return { ...l, state: 'none', minutes: null, destination: l.terminal, shortTurn: false, tripId: null };
      return {
        ...l,
        state: best.d.arriving ? 'arriving' : 'minutes',
        minutes: best.d.arriving ? 0 : Math.max(1, best.d.minutes),
        destination: best.g.destination,
        shortTurn: best.g.shortTurn,
        tripId: best.d.tripId,
      };
    });
    const layout = expired ? 'expired' : notStarted ? 'notstarted'
      : lines.every((l) => l.state === 'none') ? 'message' : lines.length > 1 ? 'split' : 'single';
    out.push({ key: sc.key, platformId: sc.platformId, next: sc.next, from: core.feed?.start ?? null, layout, lines });
  }
  return out;
}
