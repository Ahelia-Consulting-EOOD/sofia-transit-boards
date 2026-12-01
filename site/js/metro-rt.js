// Schedule-derived GTFS Realtime feeds for the Sofia metro.
// The rules are documented in docs/architecture.md, section „Метро в реално време“.
// Runs unchanged in the browser and in Node; the only platform API used is Intl
// (time zone Europe/Sofia).

import { encodeFeed } from './gtfs-rt.js';

export const TIME_ZONE = 'Europe/Sofia';
/** A trip enters the trip-updates feed this many seconds before its first departure. */
export const HORIZON_S = 3600;
/** A train is shown standing at a station from this many seconds before to this many after its scheduled time. */
export const HALF_DWELL_S = 10;
/** A moving train is INCOMING_AT its next station during this many seconds before the scheduled time. */
export const INCOMING_S = 30;

// ---------------------------------------------------------------- time zone

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function localParts(ms, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(ms))) p[type] = value;
  return p;
}

/** Offset of local time from UTC in milliseconds at instant `ms`. */
export function tzOffsetMs(ms, tz = TIME_ZONE) {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Local calendar date (YYYYMMDD) of instant `ms`. */
export function localDate(ms, tz = TIME_ZONE) {
  const p = localParts(ms, tz);
  return p.year + p.month + p.day;
}

/**
 * Epoch seconds of time 0 of a GTFS service day: local noon minus 12 hours
 * (GTFS Schedule reference, stop_times.txt, arrival_time). This equals local
 * midnight except on the days daylight saving time changes.
 */
export function serviceDayBase(yyyymmdd, tz = TIME_ZONE) {
  const y = +yyyymmdd.slice(0, 4), m = +yyyymmdd.slice(4, 6), d = +yyyymmdd.slice(6, 8);
  const guess = Date.UTC(y, m - 1, d, 12);
  let noon = guess - tzOffsetMs(guess, tz);
  noon = guess - tzOffsetMs(noon, tz);
  return noon / 1000 - 12 * 3600;
}

function addDays(yyyymmdd, n) {
  const t = new Date(Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8) + n));
  return t.toISOString().slice(0, 10).replaceAll('-', '');
}

/** Seconds from service-day start as HH:MM:SS (hours may exceed 23). */
export function hms(s) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

/** True when service `i` runs on `core.dates[k]` (bit k of the hex mask). */
export function serviceActive(services, i, k) {
  const hex = services.bits[i];
  const pos = hex.length - 1 - (k >> 2);
  if (pos < 0) return false;
  return ((parseInt(hex[pos], 16) >> (k & 3)) & 1) === 1;
}

// ---------------------------------------------------------------- geometry

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

function haversine(a, b) {
  const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b in degrees clockwise from true north, 0..360. */
export function bearing(a, b) {
  const f1 = a[0] * RAD, f2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

// Closest point to p on segment ab, in a local plane around p.
// Returns {t (0..1 along ab), dist (m)}.
function projectOnSegment(p, a, b) {
  const kx = Math.cos(p[0] * RAD) * RAD * EARTH_R, ky = RAD * EARTH_R;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
  const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L > 0 ? -(ax * dx + ay * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy;
  return { t, dist: Math.hypot(x, y) };
}

/**
 * Prepares a metro pattern for interpolation: cumulative shape distances and
 * the distance along the shape of each station, found by projecting the
 * stations onto the shape in order (each station at or after the previous one).
 */
export function preparePattern(pattern, shapes, stops) {
  const pts = shapes[pattern.shape];
  if (!pts || pts.length < 2) throw new Error('metro-rt: pattern without shape ' + pattern.shape);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  const at = [], offset = [];
  let seg = 0, prevD = -1;
  for (const si of pattern.stops) {
    const p = [stops[si].lat, stops[si].lon];
    let best = null;
    for (let j = seg; j < pts.length - 1; j++) {
      const r = projectOnSegment(p, pts[j], pts[j + 1]);
      const d = cum[j] + r.t * (cum[j + 1] - cum[j]);
      if (d < prevD) continue;
      if (!best || r.dist < best.dist - 1e-9) best = { j, d, dist: r.dist };
    }
    if (!best) throw new Error('metro-rt: cannot place station on shape ' + pattern.shape);
    seg = best.j;
    prevD = best.d;
    at.push(best.d);
    offset.push(best.dist);
  }
  return { pts, cum, at, offset };
}

// Point and direction of travel at distance d along a prepared shape.
function pointAt(geo, d) {
  const { pts, cum } = geo;
  let lo = 0, hi = cum.length - 1;
  d = Math.max(0, Math.min(cum[hi], d));
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid; else hi = mid;
  }
  const L = cum[hi] - cum[lo];
  const t = L > 0 ? (d - cum[lo]) / L : 0;
  const a = pts[lo], b = pts[hi];
  // direction: first segment of non-zero length at or after this point
  let j = lo;
  while (j < pts.length - 2 && cum[j + 1] - cum[j] === 0) j++;
  return { lat: a[0] + t * (b[0] - a[0]), lon: a[1] + t * (b[1] - a[1]), bearing: bearing(pts[j], pts[j + 1]) };
}

const prepared = new WeakMap();
function geometry(data) {
  let g = prepared.get(data.metro);
  if (!g) {
    g = data.metro.patterns.map((p) => preparePattern(p, data.metro.shapes, data.core.stops));
    prepared.set(data.metro, g);
  }
  return g;
}

// ---------------------------------------------------------------- feeds

/**
 * Lists the trip instances relevant at `nowS` (epoch seconds): trips of the
 * service days yesterday, today and tomorrow (local dates) that start within
 * HORIZON_S and have not yet ended (last arrival + HALF_DWELL_S).
 */
export function activeTrips(data, nowS) {
  const { core, services, metro } = data;
  const dateIdx = new Map(core.dates.map((d, k) => [d, k]));
  const today = localDate(nowS * 1000);
  const out = [];
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    const k = dateIdx.get(date);
    if (k === undefined) continue;
    const base = serviceDayBase(date);
    for (const trip of metro.trips) {
      const [tripId, p, sv, arr] = trip;
      const first = base + arr[0], last = base + arr[arr.length - 1];
      if (first - nowS > HORIZON_S || nowS > last + HALF_DWELL_S) continue;
      if (!serviceActive(services, sv, k)) continue;
      out.push({ tripId, pattern: p, date, base, trip });
    }
  }
  out.sort((a, b) => (a.base + a.trip[3][0]) - (b.base + b.trip[3][0]) || (a.tripId < b.tripId ? -1 : 1));
  return out;
}

function tripDescriptor(data, t) {
  const pat = data.metro.patterns[t.pattern];
  return {
    trip_id: t.tripId,
    start_time: hms(t.trip[4][0]),
    start_date: t.date,
    schedule_relationship: 'SCHEDULED',
    route_id: data.core.routes[pat.r].id,
  };
}

function tripUpdateEntity(data, t, nowS) {
  const pat = data.metro.patterns[t.pattern];
  const [, , , arr, dep] = t.trip;
  const n = arr.length;
  const stu = [];
  for (let i = 0; i < n; i++) {
    if (nowS > t.base + dep[i] + HALF_DWELL_S && i < n - 1) continue; // departed
    if (i === n - 1 && nowS > t.base + arr[i] + HALF_DWELL_S) continue;
    const u = { stop_sequence: i + 1, stop_id: data.core.stops[pat.stops[i]].id };
    if (i > 0) u.arrival = { delay: 0, time: t.base + arr[i] };
    if (i < n - 1) u.departure = { delay: 0, time: t.base + dep[i] };
    u.schedule_relationship = 'SCHEDULED';
    stu.push(u);
  }
  return {
    id: t.tripId,
    trip_update: { trip: tripDescriptor(data, t), stop_time_update: stu, timestamp: nowS },
  };
}

/** Where a trip's train is at `nowS`, or null when it is not on the line. */
export function vehicleState(geo, t, nowS) {
  const times = t.trip[4].map((s) => t.base + s);
  const n = times.length;
  if (nowS < times[0] - HALF_DWELL_S || nowS > times[n - 1] + HALF_DWELL_S) return null;
  for (let i = 0; i < n; i++) {
    if (Math.abs(nowS - times[i]) <= HALF_DWELL_S) {
      const pt = pointAt(geo, geo.at[i]);
      return { ...pt, speed: 0, status: 'STOPPED_AT', index: i };
    }
    const start = times[i] + HALF_DWELL_S, end = times[i + 1] - HALF_DWELL_S;
    if (i < n - 1 && nowS > start && nowS < end) {
      const frac = (nowS - start) / (end - start);
      const dist = geo.at[i + 1] - geo.at[i];
      const pt = pointAt(geo, geo.at[i] + frac * dist);
      const status = times[i + 1] - nowS <= INCOMING_S ? 'INCOMING_AT' : 'IN_TRANSIT_TO';
      return { ...pt, speed: dist / (end - start), status, index: i + 1 };
    }
  }
  // Only reachable when two scheduled times are closer than 2 * HALF_DWELL_S:
  // the train stands at the station whose time is nearest.
  let best = 0;
  for (let i = 1; i < n; i++) if (Math.abs(nowS - times[i]) < Math.abs(nowS - times[best])) best = i;
  return { ...pointAt(geo, geo.at[best]), speed: 0, status: 'STOPPED_AT', index: best };
}

/**
 * Builds the two FeedMessage objects (not yet encoded) for instant `nowMs`.
 * `data` = {core, services, metro}: the parsed site/data JSON files.
 */
export function buildFeedMessages(data, nowMs) {
  const nowS = Math.floor(nowMs / 1000);
  const header = { gtfs_realtime_version: '2.0', incrementality: 'FULL_DATASET', timestamp: nowS };
  const geo = geometry(data);
  const trips = activeTrips(data, nowS);
  const tu = [], vp = [];
  for (const t of trips) {
    const e = tripUpdateEntity(data, t, nowS);
    if (e.trip_update.stop_time_update.length) tu.push(e);
    const v = vehicleState(geo[t.pattern], t, nowS);
    if (v) {
      const pat = data.metro.patterns[t.pattern];
      vp.push({
        id: t.tripId,
        vehicle: {
          trip: tripDescriptor(data, t),
          position: { latitude: v.lat, longitude: v.lon, bearing: Math.round(v.bearing * 10) / 10, speed: v.speed },
          current_stop_sequence: v.index + 1,
          current_status: v.status,
          timestamp: nowS,
          stop_id: data.core.stops[pat.stops[v.index]].id,
        },
      });
    }
  }
  return {
    tripUpdates: { header, entity: tu },
    vehiclePositions: { header: { ...header }, entity: vp },
  };
}

/** Builds the metro feeds for instant `nowMs` as GTFS Realtime protobuf bytes. */
export function buildFeeds(data, nowMs) {
  const m = buildFeedMessages(data, nowMs);
  return { tripUpdates: encodeFeed(m.tripUpdates), vehiclePositions: encodeFeed(m.vehiclePositions) };
}
