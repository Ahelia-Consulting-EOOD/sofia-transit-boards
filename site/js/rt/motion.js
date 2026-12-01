// Continuous vehicle motion for the map. A feed reports where a vehicle was
// at a moment (every few seconds); the map shows each vehicle where it was a
// fixed delay ago, interpolated between the two reports around that moment.
// When the trip's shape is known, a report is placed on the shape (its
// distance along it) and the vehicle moves along the shape, never backwards;
// otherwise it moves in a straight line between the reports. Between two
// reports at the same place the vehicle stands. Nothing is extrapolated: when
// the newest report is older than the delay, the vehicle stands at it until
// the next one arrives.
// Pure functions without Leaflet or the DOM; the rules are documented in
// docs/architecture.md, section „Динамичен изглед“.

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

/** A report farther than this from its trip's shape, in metres, is not placed on the shape. */
export const SNAP_M = 40;
/** A report up to this many metres behind the previous one on the same shape counts as standing (GPS noise). */
export const BACK_M = 40;
/** Between two reports farther apart than this, in metres, the vehicle is not moved but jumps. */
export const JUMP_M = 1500;
/**
 * How far behind the present the map shows the vehicles, in seconds, per
 * source. The city feed is read every 5 s and a vehicle's newest report is
 * then up to about 5 s old (9 in 10 reports in the sample of 29.11.2026), so
 * after 12 s there is almost always a newer report to move towards. The metro
 * feed is generated every 5 s with exact timestamps, so 6 s is enough.
 */
export const DELAY_S = { city: 12, metro: 6 };
/** Fastest plausible travel along a shape between two reports, in m/s, to bound the search window. */
const MAX_SPEED = 40;
/** Reports kept per vehicle. */
const KEEP = 8;

function haversine(a, b) {
  const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance in metres between two points [lat, lon]. */
export const distanceM = haversine;

/** Initial bearing from a to b in degrees clockwise from north, 0..360. */
export function bearingDeg(a, b) {
  const f1 = a[0] * RAD, f2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

/**
 * A shape prepared for motion: points [[lat, lon]], cumulative distances in
 * metres and the total length. `stops` (optional) are the distances along the
 * shape of the pattern's stops, keyed by stop id, used to place the first
 * report of a vehicle before its next stop.
 */
export function prepareTrack(pts, stops = null) {
  if (!pts || pts.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  return { pts, cum, length: cum[cum.length - 1], stops };
}

/**
 * Distances along the track of the given stops [{id, lat, lon}], each placed at
 * or after the previous one; returns a Map stop id → distance.
 */
export function placeStops(track, stops) {
  const out = new Map();
  let from = 0;
  for (const s of stops) {
    const p = projectOnTrack(track, s.lat, s.lon, from, Infinity);
    if (!p) break;
    out.set(s.id, p.s);
    from = p.s;
  }
  return out;
}

// Closest point to p on segment ab in a local plane around p; t in 0..1.
function projectOnSegment(p, a, b) {
  const kx = Math.cos(p[0] * RAD) * RAD * EARTH_R, ky = RAD * EARTH_R;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
  const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
  return { t, dist: Math.hypot(ax + t * dx, ay + t * dy) };
}

/**
 * The point of the track nearest to (lat, lon) whose distance along the track
 * lies in [fromS, toS]: {s, dist (m from the point)}, or null when the range is
 * empty.
 */
export function projectOnTrack(track, lat, lon, fromS = 0, toS = Infinity) {
  const { pts, cum } = track;
  const p = [lat, lon];
  fromS = Math.max(0, fromS);
  toS = Math.min(track.length, toS);
  if (toS < fromS) return null;
  let best = null;
  for (let j = 0; j < pts.length - 1; j++) {
    const s0 = cum[j], s1 = cum[j + 1];
    if (s1 < fromS || s0 > toS) continue;
    const r = projectOnSegment(p, pts[j], pts[j + 1]);
    let s = s0 + r.t * (s1 - s0);
    let dist = r.dist;
    if (s < fromS || s > toS) {
      s = Math.max(fromS, Math.min(toS, s));
      const q = pointAt(track, s);
      dist = haversine(p, [q.lat, q.lon]);
    }
    if (!best || dist < best.dist) best = { s, dist };
  }
  return best;
}

/** Point and direction of travel at distance s along the track: {lat, lon, bearing}. */
export function pointAt(track, s) {
  const { pts, cum } = track;
  let lo = 0, hi = cum.length - 1;
  s = Math.max(0, Math.min(cum[hi], s));
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid; else hi = mid;
  }
  const L = cum[hi] - cum[lo];
  const t = L > 0 ? (s - cum[lo]) / L : 0;
  const a = pts[lo], b = pts[hi];
  let j = lo;
  while (j < pts.length - 2 && cum[j + 1] - cum[j] === 0) j++;
  return { lat: a[0] + t * (b[0] - a[0]), lon: a[1] + t * (b[1] - a[1]), bearing: bearingDeg(pts[j], pts[j + 1]) };
}

/**
 * Keeps the recent reports of each vehicle and answers where to draw it.
 *
 * report(key, {t, lat, lon, track, nextStop, bearing})
 *   t         report time in seconds (the vehicle's own timestamp)
 *   track     prepared track of the vehicle's trip, or null
 *   nextStop  stop id the vehicle travels to, used for the first placement
 *   bearing   direction from the feed, used when there is no track
 *   A report not newer than the last one of the vehicle is ignored.
 * position(key, T) → {lat, lon, bearing, moving} at time T, or null
 * retain(keys)     forgets the vehicles not in `keys`
 * reports(key)     the kept reports (for tests and diagnostics)
 */
export function createTracker() {
  const hist = new Map();

  function place(last, r) {
    const { track } = r;
    if (!track) return null;
    let from = 0, to = Infinity;
    if (last && last.track === track) {
      from = last.s - BACK_M;
      to = last.s + Math.max(500, (r.t - last.t) * MAX_SPEED);
    } else if (r.nextStop && track.stops?.has(r.nextStop)) {
      to = track.stops.get(r.nextStop) + SNAP_M;
    }
    const p = projectOnTrack(track, r.lat, r.lon, from, to);
    if (!p || p.dist > SNAP_M) return null;
    return last && last.track === track ? Math.max(p.s, last.s) : p.s;
  }

  return {
    report(key, r) {
      let h = hist.get(key);
      if (!h) { h = []; hist.set(key, h); }
      const last = h[h.length - 1];
      if (last && !(r.t > last.t)) return;
      const s = place(last, r);
      let rep;
      if (s !== null) {
        const q = pointAt(r.track, s);
        rep = { t: r.t, lat: q.lat, lon: q.lon, track: r.track, s, bearing: q.bearing };
      } else {
        let b = Number.isFinite(r.bearing) ? r.bearing : null;
        if (b === null && last && haversine([last.lat, last.lon], [r.lat, r.lon]) > 3) b = bearingDeg([last.lat, last.lon], [r.lat, r.lon]);
        rep = { t: r.t, lat: r.lat, lon: r.lon, track: null, s: null, bearing: b ?? last?.bearing ?? null };
      }
      if (last && haversine([last.lat, last.lon], [rep.lat, rep.lon]) > JUMP_M) rep.jump = true;
      h.push(rep);
      if (h.length > KEEP) h.shift();
    },

    position(key, T) {
      const h = hist.get(key);
      if (!h?.length) return null;
      const last = h[h.length - 1];
      if (T <= h[0].t) return at(h[0], false);
      if (T >= last.t) return at(last, false);
      let k = h.length - 2;
      while (k > 0 && h[k].t > T) k--;
      const a = h[k], b = h[k + 1];
      if (b.jump) return at(a, false);
      const f = (T - a.t) / (b.t - a.t);
      if (a.track && a.track === b.track) {
        const moving = b.s - a.s > 0.5;
        const q = pointAt(a.track, a.s + f * (b.s - a.s));
        return { lat: q.lat, lon: q.lon, bearing: moving ? q.bearing : a.bearing, moving };
      }
      const moving = haversine([a.lat, a.lon], [b.lat, b.lon]) > 0.5;
      const bearing = moving ? bearingDeg([a.lat, a.lon], [b.lat, b.lon]) : a.bearing;
      return { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon), bearing, moving };
    },

    retain(keys) {
      for (const k of hist.keys()) if (!keys.has(k)) hist.delete(k);
    },

    reports(key) { return hist.get(key) ?? []; },
  };
}

function at(r, moving) {
  return { lat: r.lat, lon: r.lon, bearing: r.bearing, moving };
}

/**
 * Estimates the offset between a feed's clock and the browser's: the largest
 * (header timestamp − receive time) of the recent fetches, in seconds. A feed
 * header is written at or before the moment it is fetched, so the largest
 * difference is the closest to the true offset.
 */
export function createClockSkew(keep = 12) {
  const xs = [];
  return {
    add(headerS, receivedMs) {
      if (!Number.isFinite(headerS)) return;
      xs.push(headerS - receivedMs / 1000);
      if (xs.length > keep) xs.shift();
    },
    get value() { return xs.length ? Math.max(...xs) : 0; },
  };
}
