// Loading and caching of the files in site/data/, and the one-call timetable
// for a selection. Runs in the browser (fetch, relative URLs, so the site works
// under a sub-path such as GitHub Pages) and in Node (tests pass their own
// reader). The API is documented in docs/architecture.md, section „Сайт“.

import {
  indexCore, dateIndex, dayType, departuresByHead, departuresByDirection,
  linesAt, metroConnections, surfaceConnections, selectionStopIds,
} from './schedule.js';

/**
 * A reader for the browser: fetches `<base><path>` relative to the page and
 * returns the parsed JSON, or null when the file does not exist (404).
 */
export function fetchJson(base = 'data/') {
  return async (path) => {
    const res = await fetch(new URL(base + path, document.baseURI));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  };
}

/**
 * A store over site/data/. `read(path)` returns a promise of the parsed JSON or
 * null; every file is read at most once.
 *
 *   core(), services(), connect(), future(), metro()  the shared files
 *   stop(id)    stop/<id>.json, or null when the stop has no departures. A stop
 *               without lines in core.json has no file and is not asked for; a
 *               stop with lines that only ends trips has a file with no groups,
 *               {"g": []}, which is returned as null too
 *   route(id)   route/<id>.json
 */
export function createStore(read = fetchJson()) {
  const cache = new Map();
  const get = (path) => {
    if (!cache.has(path)) {
      const p = Promise.resolve().then(() => read(path));
      p.catch(() => cache.delete(path));
      cache.set(path, p);
    }
    return cache.get(path);
  };
  return {
    read: get,
    core: () => get('core.json'),
    services: () => get('services.json'),
    connect: () => get('connect.json'),
    future: () => get('future.json'),
    metro: () => get('metro.json'),
    stop: async (id) => {
      const s = indexCore(await get('core.json')).stops.get(id);
      if (!s?.routes.length) return null;
      const f = await get(`stop/${encodeURIComponent(id)}.json`);
      return f?.g?.length ? f : null;
    },
    route: (id) => get(`route/${encodeURIComponent(id)}.json`),
  };
}

/**
 * Everything a board needs for a selection on a date, in one call.
 *
 * kind  "stop" (a surface pole, id = stop code) or "station" (id = station id)
 *
 * Returns {kind, id, date, dateIndex, dayType, stopIds, stops (core stops),
 * station (core station or null), lines, byHead, byDirection, routes
 * ({routeId: route file}), metro (metroConnections per stop id, for a pole),
 * surface (surfaceConnections, for a station)}.
 * byHead and byDirection are the groups of departuresByHead and
 * departuresByDirection; empty when the date is outside the feed.
 */
export async function timetable(store, kind, id, date) {
  const [core, services, connect] = await Promise.all([store.core(), store.services(), store.connect()]);
  const ix = indexCore(core);
  const stopIds = selectionStopIds(core, kind, id);
  const files = await Promise.all(stopIds.map(async (sid) => ({ id: sid, file: await store.stop(sid) })));
  const routeIds = new Set();
  for (const { file } of files) for (const g of file?.g ?? []) routeIds.add(core.routes[g.r].id);
  const routes = {};
  await Promise.all([...routeIds].map(async (rid) => { routes[rid] = await store.route(rid); }));
  const k = dateIndex(core, date);
  const result = {
    kind, id, date, dateIndex: k, dayType: dayType(core, date),
    stopIds, stops: stopIds.map((s) => ix.stops.get(s)),
    station: kind === 'station' ? ix.stations.get(id) ?? null : null,
    lines: linesAt(core, stopIds),
    byHead: k < 0 ? [] : departuresByHead(core, services, files, date),
    byDirection: k < 0 ? [] : departuresByDirection(core, services, files, date, routes),
    routes,
    metro: kind === 'stop' ? Object.fromEntries(stopIds.map((s) => [s, metroConnections(core, connect, s)])) : null,
    surface: kind === 'station' ? surfaceConnections(core, connect, id) : null,
  };
  return result;
}
