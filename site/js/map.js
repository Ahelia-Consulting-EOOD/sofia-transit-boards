// The geographic map: OpenStreetMap raster tiles, the metro lines from the
// route shapes, the metro stations, the surface stops (one point per stop code,
// drawn on a canvas and shown from STOPS_MIN_ZOOM, as small dots under the
// metro lines below STOPS_FULL_ZOOM), the courses of the selected stop's lines
// and the future lines from
// future.json, drawn dashed because their course and stations are approximate.
// Leaflet is loaded by index.html as the global L (site/vendor/leaflet/).

import { indexCore, linesAt } from './schedule.js';
import { MODE_COLOR, surfaceKind, surfaceColor } from './mode-colors.js';

const L = globalThis.L;

export const STOPS_MIN_ZOOM = 11;
/** From this zoom the stop points are full size, with a white rim, over the metro lines. */
export const STOPS_FULL_ZOOM = 14;
const CENTER = [42.6977, 23.3219];
const POLE_ORDER = ['tram', 'trolley', 'bus', 'excursion'];

/**
 * Main kind of a pole for its colour (mode-colors.js): tram, trolley, bus,
 * excursion when only excursion lines stop there by day, or night when only
 * night lines stop there.
 */
function poleMode(core, stops) {
  const routes = stops.flatMap((s) => s.routes).map((i) => core.routes[i]);
  const day = routes.filter((r) => !r.night).map(surfaceKind);
  if (!day.length) return 'night';
  return POLE_ORDER.find((m) => day.includes(m)) ?? 'bus';
}

/**
 * Surface poles with service: one entry per stop code that has lines, with the
 * stop that has most lines as its representative (name and position).
 */
export function servedPoles(core) {
  const out = [];
  for (const [code, stops] of indexCore(core).poles) {
    const served = stops.filter((s) => s.routes.length);
    if (!served.length) continue;
    const rep = served.slice().sort((a, b) => b.routes.length - a.routes.length)[0];
    out.push({ code, stops: served, name: rep.name, nameEn: rep.nameEn, lat: rep.lat, lon: rep.lon, mode: poleMode(core, served) });
  }
  return out;
}

/**
 * The courses of the lines that call at a selection, for drawing on the map:
 * for every surface line with a route file, the shapes of its patterns that
 * call at one of `stopIds` (each shape once), in the colour of the line on
 * Gergin Borisov's poster (mode-colors.js). Metro lines are left out (the map always shows
 * them). Returns [{route, color, shapes: [[[lat, lon], …], …]}] in line order.
 */
export function selectionRoutes(core, routeFiles, stopIds) {
  const ix = indexCore(core);
  const want = new Set(stopIds.map((id) => core.stops.indexOf(ix.stops.get(id))).filter((i) => i >= 0));
  const out = [];
  for (const route of linesAt(core, stopIds)) {
    const file = routeFiles?.[route.id];
    if (route.type === 'metro' || !file) continue;
    const ids = new Set(file.patterns.filter((p) => p.stops.some((i) => want.has(i))).map((p) => p.shape));
    const shapes = [...ids].map((id) => file.shapes[id]).filter((pts) => pts && pts.length > 1);
    if (shapes.length) out.push({ route, color: surfaceColor(route), shapes });
  }
  return out;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/**
 * Creates the map in element `el`.
 *
 * core, future      parsed core.json and future.json (future may be null)
 * metroRoutes       {routeId: parsed route/<id>.json} for the metro lines
 * onSelect(sel)     called with {kind: 'stop', id: code}, {kind: 'station', id}
 *                   or {kind: 'future', id} for a future station with a poster
 * futurePosters     {id: {name}} from connect.json "future": the future stations
 *                   whose marker opens the poster (may be absent)
 *
 * Returns {map, poles, highlight(sel), focus(sel), showRoutes(list)}; list is
 * from selectionRoutes, or null to clear.
 */
export function createMap(el, { core, future, futurePosters, metroRoutes, onSelect }) {
  const map = L.map(el, { center: CENTER, zoom: 12, minZoom: 10, maxZoom: 19, zoomControl: false, preferCanvas: false });
  L.control.zoom({ position: 'topleft', zoomInTitle: 'Приближи', zoomOutTitle: 'Отдалечи' }).addTo(map);
  // The map's box changes when the side panel opens or closes and when the
  // window is resized. Leaflet measures its box only when told to, so without
  // this the newly uncovered part stays grey, with no tiles and no routes.
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => map.invalidateSize()).observe(el);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">сътрудниците на OpenStreetMap</a>',
  }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);

  for (const [name, z] of [['future', 410], ['metro', 420], ['routes', 425], ['stops', 430], ['futureStations', 435], ['stations', 440], ['selection', 450]]) {
    map.createPane(name).style.zIndex = z;
  }
  const ix = indexCore(core);

  // Future lines first, so that the existing lines are drawn over them.
  const futureLayer = L.layerGroup().addTo(map);
  const posterOf = new Map(Object.entries(futurePosters ?? {}).map(([id, f]) => [f.name, id]));
  const futurePos = new Map(); // id of a future station with a poster -> [lat, lon]
  for (const line of future?.lines ?? []) {
    const pts = line.stations.map((s) => [s.lat, s.lon]);
    const label = line.kind === 'extension' ? `Удължение на линия ${line.id}` : `Линия ${line.id}`;
    L.polyline(pts, { pane: 'future', color: line.color, weight: 5, opacity: 0.75, dashArray: '2 9', lineCap: 'round' })
      .bindTooltip(`${esc(label)} (бъдеща, трасето е приблизително)`, { sticky: true })
      .addTo(futureLayer);
    for (const s of line.stations) {
      if (s.station && ix.stations.has(s.station)) continue; // existing station, drawn with the metro
      const id = posterOf.get(s.name);
      // The stations sit above the canvas of the surface stops, which would
      // otherwise take their hover and click.
      const m = L.circleMarker([s.lat, s.lon], { pane: 'futureStations', radius: 5, color: line.color, weight: 2, dashArray: '2 3', fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`<b>${esc(s.name)}</b><br>${esc(s.nameEn)}<br><span class="tt-note">${esc(label)}, бъдеща станция; мястото е приблизително${id ? '. Щракнете за плаката със спирките' : ''}</span>`)
        .addTo(futureLayer);
      if (id) {
        futurePos.set(id, [s.lat, s.lon]);
        m.on('click', () => onSelect({ kind: 'future', id }));
      }
    }
  }

  // Metro lines from the shapes of their route files. Lines that share stops
  // (M1 and M4 between Сливница and Цариградско шосе) are drawn side by side:
  // every shape is oriented west to east and shifted sideways by a few pixels,
  // recomputed at each zoom.
  const metro = core.routes.filter((x) => x.type === 'metro');
  const stopSets = new Map(metro.map((r) => [r.id, new Set((metroRoutes[r.id]?.patterns ?? []).flatMap((p) => p.stops))]));
  const sharing = metro.filter((r) => metro.some((o) => o !== r && [...stopSets.get(r.id)].some((s) => stopSets.get(o.id).has(s))));
  const sideOf = new Map(sharing.map((r, k) => [r.id, k - (sharing.length - 1) / 2]));
  const metroLines = [];
  for (const r of metro) {
    const file = metroRoutes[r.id];
    if (!file) continue;
    const used = new Set(file.patterns.map((p) => p.shape));
    for (const id of used) {
      let pts = file.shapes[id];
      if (!pts || pts.length < 2) continue;
      if (pts[0][1] > pts[pts.length - 1][1]) pts = pts.slice().reverse();
      L.polyline(pts, { pane: 'metro', color: '#fff', weight: 9, opacity: 0.9, interactive: false }).addTo(map);
      const line = L.polyline(pts, { pane: 'metro', color: '#' + r.color, weight: sideOf.has(r.id) ? 4 : 5, opacity: 1 })
        .bindTooltip(`Линия ${esc(r.short)}`, { sticky: true });
      metroLines.push({ pts, line, side: sideOf.get(r.id) ?? 0 });
    }
  }
  for (const m of metroLines) m.line.addTo(map); // over all the white casings
  const OFFSET_PX = 4;
  function offsetLatLngs(pts, px) {
    if (!px) return pts;
    const z = map.getZoom();
    const p = pts.map((ll) => map.project(ll, z));
    return p.map((pt, j) => {
      const a = p[Math.max(0, j - 1)], b = p[Math.min(p.length - 1, j + 1)];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      return map.unproject(L.point(pt.x - (dy / len) * px, pt.y + (dx / len) * px), z);
    });
  }
  function placeMetro() {
    for (const m of metroLines) {
      if (!m.side) continue;
      const ll = offsetLatLngs(m.pts, m.side * OFFSET_PX);
      m.line.setLatLngs(ll);
    }
  }

  // Surface stops: one canvas for all points.
  const poles = servedPoles(core);
  const stopsRenderer = L.canvas({ pane: 'stops', padding: 0.3, tolerance: 4 });
  const stopsLayer = L.layerGroup();
  const poleMarkers = new Map();
  let stopStyle = { radius: 4, weight: 1.2 };
  for (const p of poles) {
    const m = L.circleMarker([p.lat, p.lon], {
      renderer: stopsRenderer, radius: 4, color: '#fff', weight: 1.2, fillColor: MODE_COLOR[p.mode], fillOpacity: 1,
    });
    m.bindTooltip(() => `<b>${esc(p.name)}</b> <span class="tt-code">${esc(p.code)}</span><br>${linesAt(core, p.stops.map((s) => s.id)).map((r) => esc(r.short)).join(', ')}`);
    m.on('click', () => onSelect({ kind: 'stop', id: p.code }));
    m.addTo(stopsLayer);
    poleMarkers.set(p.code, m);
  }

  // Metro stations.
  const stationMarkers = new Map();
  for (const st of core.stations) {
    const lines = linesAt(core, st.platforms);
    const color = lines.length === 1 ? '#' + lines[0].color : '#231F20';
    const m = L.circleMarker([st.lat, st.lon], { pane: 'stations', radius: 5, color, weight: 3, fillColor: '#fff', fillOpacity: 1 });
    m.bindTooltip(`<b>${esc(st.name)}</b><br>${esc(st.nameEn)}<br>${lines.map((r) => esc(r.short)).join(', ')}`, { direction: 'top', offset: [0, -6] });
    m.on('click', () => onSelect({ kind: 'station', id: st.id }));
    m.addTo(map);
    stationMarkers.set(st.id, m);
  }

  function onZoom() {
    const z = map.getZoom();
    if (z >= STOPS_MIN_ZOOM) { if (!map.hasLayer(stopsLayer)) stopsLayer.addTo(map); } else if (map.hasLayer(stopsLayer)) map.removeLayer(stopsLayer);
    // Below STOPS_FULL_ZOOM the points are small rimless dots under the metro
    // lines, so that the city's surface network shows without hiding the metro.
    const full = z >= STOPS_FULL_ZOOM;
    const style = { radius: z >= 17 ? 7 : z >= 16 ? 6 : full ? 4 : z >= 12 ? 2.2 : 1.5, weight: full ? 1.2 : 0 };
    if (style.radius !== stopStyle.radius || style.weight !== stopStyle.weight) {
      stopStyle = style;
      for (const m of poleMarkers.values()) m.setStyle(style);
    }
    map.getPane('stops').style.zIndex = full ? 430 : 415;
    const sr = z >= 15 ? 8 : z >= 13 ? 6 : 5;
    for (const m of stationMarkers.values()) m.setRadius(sr);
    placeMetro();
  }
  map.on('zoomend', onZoom);
  onZoom();

  // Legend.
  const legend = L.control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const div = L.DomUtil.create('div', 'legend');
    const metro = core.routes.filter((r) => r.type === 'metro').sort((a, b) => a.short.localeCompare(b.short));
    const fut = (future?.lines ?? []).filter((l) => l.kind === 'new');
    div.innerHTML = `<details${matchMedia('(max-width: 1100px)').matches ? '' : ' open'}>
      <summary class="legend-title">Легенда</summary>
      ${metro.map((r) => `<div class="li"><span class="sw-line" style="--c:#${r.color}"></span>Линия ${esc(r.short)}</div>`).join('')}
      ${fut.map((l) => `<div class="li"><span class="sw-line future" style="--c:${l.color}"></span>Линия ${esc(l.id)} (бъдеща)</div>`).join('')}
      <div class="li"><span class="sw-line future" style="--c:#58595B"></span>Удължение (бъдещо)</div>
      <div class="li"><span class="sw-st"></span>Метростанция</div>
      <div class="li"><span class="sw-st future"></span>Бъдеща станция</div>
      <div class="li"><span class="sw-dot" style="--c:${MODE_COLOR.tram}"></span>Трамвай</div>
      <div class="li"><span class="sw-dot" style="--c:${MODE_COLOR.trolley}"></span>Тролейбус</div>
      <div class="li"><span class="sw-dot" style="--c:${MODE_COLOR.bus}"></span>Автобус</div>
      <div class="li"><span class="sw-dot" style="--c:${MODE_COLOR.excursion}"></span>Само излетни линии</div>
      <div class="li"><span class="sw-dot" style="--c:${MODE_COLOR.night}"></span>Само нощни линии</div>
      <div class="legend-note">Бъдещите линии и станции са приблизителни и нямат разписание.</div></details>`;
    L.DomEvent.disableClickPropagation(div);
    return div;
  };
  legend.addTo(map);

  // A hint over the map until a stop is chosen or the hint is closed: without
  // it, a first look at the map shows the metro and does not say that the
  // dots are the surface stops with their own boards.
  let hintClosed = false;
  try { hintClosed = localStorage.getItem('hint-stops') === 'closed'; } catch { /* storage blocked */ }
  if (!hintClosed) {
    const hint = L.DomUtil.create('div', 'map-hint', el);
    hint.setAttribute('role', 'note');
    const text = L.DomUtil.create('span', '', hint);
    text.innerHTML = `<b>Цветните точки са спирките на трамваите, тролейбусите и автобусите.</b> Изберете точка или метростанция, за да видите таблата ѝ.`;
    const close = L.DomUtil.create('button', 'close', hint);
    close.type = 'button';
    close.setAttribute('aria-label', 'Скрий подсказката');
    close.textContent = '×';
    L.DomEvent.disableClickPropagation(hint);
    close.addEventListener('click', () => {
      hint.remove();
      try { localStorage.setItem('hint-stops', 'closed'); } catch { /* storage blocked */ }
    });
  }

  // Selection ring.
  let ring = null;
  function position(sel) {
    if (!sel) return null;
    if (sel.kind === 'station') { const s = ix.stations.get(sel.id); return s ? [s.lat, s.lon] : null; }
    if (sel.kind === 'future') return futurePos.get(sel.id) ?? null;
    const m = poleMarkers.get(sel.id);
    return m ? m.getLatLng() : null;
  }
  function highlight(sel) {
    if (ring) { ring.remove(); ring = null; }
    const ll = position(sel);
    if (!ll) return;
    ring = L.circleMarker(ll, { pane: 'selection', radius: 13, color: '#2A3890', weight: 4, fill: false, interactive: false }).addTo(map);
  }
  function focus(sel, { minZoom = 16 } = {}) {
    const ll = position(sel);
    if (!ll) return;
    map.setView(ll, Math.max(map.getZoom(), minZoom), { animate: false });
  }

  // The courses of the selected stop's lines (selectionRoutes), under the
  // stops: a white casing and the mode colour, one canvas for all. Lines of
  // different modes often share a street, so buses are drawn widest, then
  // trolleybuses, then trams on top, each narrower: a shared street shows
  // every mode's colour.
  const routesRenderer = L.canvas({ pane: 'routes', padding: 0.3 });
  const routesLayer = L.layerGroup().addTo(map);
  const ROUTE_WEIGHT = { bus: 6, trolley: 3.8, tram: 2 };
  const weightOf = (r) => ROUTE_WEIGHT[r.night ? 'bus' : r.type] ?? ROUTE_WEIGHT.bus;
  function showRoutes(list) {
    routesLayer.clearLayers();
    const ordered = (list ?? []).slice().sort((a, b) => weightOf(b.route) - weightOf(a.route));
    for (const { shapes } of ordered) {
      for (const pts of shapes) L.polyline(pts, { renderer: routesRenderer, color: '#fff', weight: 9, opacity: 0.85, interactive: false }).addTo(routesLayer);
    }
    for (const { route, color, shapes } of ordered) {
      for (const pts of shapes) {
        L.polyline(pts, { renderer: routesRenderer, color, weight: weightOf(route), opacity: 0.9, interactive: false }).addTo(routesLayer);
      }
    }
  }

  const api = { map, poles, highlight, focus, showRoutes };
  for (const fn of mapWaiters.splice(0)) fn(api);
  mapApi = api;
  return api;
}

// Other modules (the dynamic view's vehicle layer) reach the map through
// whenMap: the callback runs once the map exists, at once if it already does.
const mapWaiters = [];
let mapApi = null;
/** Calls fn({map, poles, highlight, focus}) once the map has been created. */
export function whenMap(fn) {
  if (mapApi) fn(mapApi); else mapWaiters.push(fn);
}
