// Vehicles for the map from a decoded vehicle-positions feed (the city feed
// for buses, trams and trolleybuses, the generated feed for the metro).
// Pure function; the rules are documented in docs/architecture.md, section
// „Динамичен изглед“.

import { routeFor, tripShape } from './surface.js';
import { prepareTrack, placeStops } from './motion.js';

/**
 * Map items of the vehicles in a feed:
 * [{key, src, lat, lon, routeId, short, type, night, color, text, status,
 * stopId, ts, bearing (degrees or null), label, tripId}].
 * `src` is the source name given in the options ("city" or "metro"); ts falls
 * back to the feed header timestamp when the vehicle has none.
 * A vehicle without a position is left out. The key is the vehicle id when
 * the feed gives one and the trip id otherwise, so a marker follows the same
 * vehicle from one update to the next.
 */
export function vehicleItems(feed, core, { src = 'city' } = {}) {
  const out = [];
  const headerTs = feed?.header?.timestamp ? Number(feed.header.timestamp) : null;
  for (const e of feed?.entity ?? []) {
    const v = e.vehicle;
    const pos = v?.position;
    if (!v || e.is_deleted || !pos || !Number.isFinite(pos.latitude) || !Number.isFinite(pos.longitude)) continue;
    if (pos.latitude === 0 && pos.longitude === 0) continue;
    const routeId = v.trip?.route_id ?? null;
    const r = routeId ? routeFor(core, routeId) : { short: '?', type: 'bus', night: false, excursion: false, color: null, text: null };
    out.push({
      key: v.vehicle?.id || v.trip?.trip_id || e.id,
      src,
      lat: pos.latitude,
      lon: pos.longitude,
      routeId,
      short: r.short,
      type: r.type,
      night: !!r.night,
      excursion: !!r.excursion,
      color: r.color ?? null,
      text: r.text ?? null,
      status: v.current_status ?? null,
      stopId: v.stop_id ?? null,
      ts: v.timestamp ? Number(v.timestamp) : headerTs,
      bearing: Number.isFinite(pos.bearing) ? pos.bearing : null,
      label: v.vehicle?.label || v.vehicle?.id || null,
      tripId: v.trip?.trip_id ?? null,
    });
  }
  return out;
}

// ---------------------------------------------------------------- tracks

const cityTracks = new WeakMap();
/**
 * The track (motion.js prepareTrack) of a city trip: the shape named in its
 * trip id (surface.js tripShape) from the route file, with the stops of the
 * longest pattern on that shape placed along it. Null when the route file or
 * the shape is unknown. Cached per route file and shape.
 */
export function cityTrack(core, routeFile, tripId) {
  const shape = tripId ? tripShape(tripId) : null;
  if (!shape || !routeFile?.shapes?.[shape]) return null;
  let m = cityTracks.get(routeFile);
  if (!m) { m = new Map(); cityTracks.set(routeFile, m); }
  if (!m.has(shape)) {
    const t = prepareTrack(routeFile.shapes[shape]);
    const pat = routeFile.patterns.filter((p) => p.shape === shape).sort((a, b) => b.stops.length - a.stops.length)[0];
    if (t && pat) t.stops = placeStops(t, pat.stops.map((i) => core.stops[i]));
    m.set(shape, t);
  }
  return m.get(shape);
}

const metroTracks = new WeakMap();
/**
 * The track of a metro trip of the generated feed: the shape of the trip's
 * pattern in metro.json, with the pattern's stations placed along it. Null
 * for an unknown trip id. Cached per pattern.
 */
export function metroTrack(core, metro, tripId) {
  let c = metroTracks.get(metro);
  if (!c) {
    c = { byTrip: new Map(metro.trips.map((t) => [t[0], t[1]])), tracks: new Map() };
    metroTracks.set(metro, c);
  }
  const p = c.byTrip.get(tripId);
  if (p === undefined) return null;
  if (!c.tracks.has(p)) {
    const pat = metro.patterns[p];
    const t = prepareTrack(metro.shapes[pat.shape]);
    if (t) t.stops = placeStops(t, pat.stops.map((i) => core.stops[i]));
    c.tracks.set(p, t);
  }
  return c.tracks.get(p);
}
