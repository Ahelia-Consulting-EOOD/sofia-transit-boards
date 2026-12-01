// The vehicles on the map: one Leaflet marker per vehicle in its own pane,
// coloured by line (metro) or by mode (surface), with the line number. The
// feeds report a vehicle every few seconds; the layer keeps the reports in a
// tracker (motion.js) and, on every animation frame, puts each marker where
// the tracker says the vehicle was DELAY_S ago: along its trip's shape,
// between the two reports around that moment. Markers outside the visible
// part of the map are not moved, and nothing moves while the map zooms
// (Leaflet repositions the markers itself then). Below SURFACE_LABEL_ZOOM
// the surface vehicles are small dots without numbers.

import { createTracker, DELAY_S } from './motion.js';

const L = globalThis.L;
export const SURFACE_LABEL_ZOOM = 14;
const MODE_COLOR = { tram: '#F7931D', trolley: '#28AAE1', bus: '#BF1E2D', night: '#231F20' };

function color(item) {
  if (item.type === 'metro') return '#' + (item.color ?? '777777');
  return item.night ? MODE_COLOR.night : (MODE_COLOR[item.type] ?? MODE_COLOR.bus);
}
function textColor(item) {
  if (item.type === 'metro') return '#' + (item.text ?? 'FFFFFF');
  return '#fff';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// A marker placed at fractional pixels: Leaflet rounds marker positions to
// whole pixels, which makes slow movement step from pixel to pixel.
const SmoothMarker = L ? L.Marker.extend({
  update() {
    if (this._icon && this._map) this._setPos(this._map.latLngToLayerPoint(this._latlng));
    return this;
  },
  _updateZIndex(offset) {
    if (this._icon) this._icon.style.zIndex = Math.round(this._zIndex + offset);
  },
}) : null;

const MODE_BG = { bus: 'автобус', tram: 'трамвай', trolley: 'тролейбус', metro: 'метро' };
const STATUS_BG = { STOPPED_AT: 'на спирка', INCOMING_AT: 'пристига на спирка', IN_TRANSIT_TO: 'пътува към' };

/**
 * Creates the layer.
 *
 * clock(src)  the present in epoch seconds on the clock of source `src`
 *             ("city" or "metro"); items carry `src`, `ts` and optionally
 *             `track` (motion.js prepareTrack) and `nextStop`
 *
 * Returns {update(items, {stopName}), setFocus(routeIds), setVisible(bool),
 * visible, count, clear(), tracker, map, snapshot()}.
 */
export function createVehicleLayer(map, { clock = () => Date.now() / 1000 } = {}) {
  if (!map.getPane('vehicles')) map.createPane('vehicles').style.zIndex = 445;
  const group = L.layerGroup();
  const markers = new Map();
  const tracker = createTracker();
  let focus = null;
  let visible = false;
  const container = map.getContainer();
  let zooming = false;
  map.on('zoomstart', () => { zooming = true; });
  map.on('zoomend', () => {
    zooming = false;
    container.classList.toggle('rt-veh-small', map.getZoom() < SURFACE_LABEL_ZOOM);
  });
  container.classList.toggle('rt-veh-small', map.getZoom() < SURFACE_LABEL_ZOOM);

  function className(item) {
    const dim = focus && !focus.has(item.routeId);
    return `rt-veh t-${item.type}${item.night ? ' night' : ''}${dim ? ' dim' : ''}`;
  }
  function icon(item) {
    const metro = item.type === 'metro';
    return L.divIcon({
      className: className(item),
      html: `<i class="rt-bearing" style="visibility:hidden"></i><b>${escapeHtml(item.short)}</b>`,
      iconSize: metro ? [30, 30] : [26, 18],
      iconAnchor: metro ? [15, 15] : [13, 9],
    });
  }
  function tooltip(item, stopName) {
    const what = `${MODE_BG[item.type] ?? ''} ${item.short}`.trim();
    const st = item.status && stopName ? `${STATUS_BG[item.status] ?? ''} ${stopName}` : '';
    return `<b>${escapeHtml(what)}</b>${st ? '<br>' + escapeHtml(st) : ''}${item.label && item.type !== 'metro' ? '<br>№ ' + escapeHtml(item.label) : ''}`;
  }
  function paint(m) {
    const el = m.getElement();
    if (!el) return;
    el.style.setProperty('--c', color(m._rtItem));
    el.style.setProperty('--tc', textColor(m._rtItem));
    m._rtArrow = el.querySelector('.rt-bearing');
    m._rtBearing = null;
  }
  function positionOf(m) {
    const it = m._rtItem;
    return tracker.position(m._rtKey, clock(it.src) - (DELAY_S[it.src] ?? 0));
  }
  function place(m, p) {
    const ll = m.getLatLng();
    if (ll.lat !== p.lat || ll.lng !== p.lon) m.setLatLng([p.lat, p.lon]);
    const arrow = m._rtArrow;
    if (arrow && p.bearing !== null && p.bearing !== undefined) {
      const b = Math.round(p.bearing);
      if (b !== m._rtBearing) {
        arrow.style.transform = `rotate(${b}deg)`;
        arrow.style.visibility = '';
        m._rtBearing = b;
      }
    }
  }

  // One loop for all markers. Markers whose old and new places are both
  // outside the padded view are skipped; they are placed when the map moves.
  let raf = 0;
  function frame() {
    raf = 0;
    if (!visible) return;
    raf = requestAnimationFrame(frame);
    if (zooming || !markers.size) return;
    const view = map.getBounds().pad(0.2);
    for (const m of markers.values()) {
      const p = positionOf(m);
      if (!p) continue;
      if (!view.contains([p.lat, p.lon]) && !view.contains(m.getLatLng())) continue;
      place(m, p);
    }
  }
  function startLoop() { if (!raf && visible && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(frame); }
  map.on('moveend', () => {
    for (const m of markers.values()) { const p = positionOf(m); if (p) place(m, p); }
  });

  return {
    tracker,
    map,
    update(items, { stopName = () => null } = {}) {
      const seen = new Set();
      for (const it of items) {
        seen.add(it.key);
        if (it.ts !== null && it.ts !== undefined) {
          tracker.report(it.key, { t: it.ts, lat: it.lat, lon: it.lon, track: it.track ?? null, nextStop: it.stopId, bearing: it.bearing });
        }
        let m = markers.get(it.key);
        const sig = `${it.routeId}|${it.night}|${focus && !focus.has(it.routeId)}`;
        if (!m) {
          m = new SmoothMarker([it.lat, it.lon], { pane: 'vehicles', icon: icon(it), keyboard: false, riseOnHover: true });
          m._rtSig = sig;
          m._rtKey = it.key;
          m._rtItem = it;
          m.bindTooltip(tooltip(it, stopName(it.stopId)), { direction: 'top', offset: [0, -8] });
          m.on('add', () => paint(m));
          m.addTo(group);
          markers.set(it.key, m);
        } else {
          m._rtItem = it;
          if (m._rtSig !== sig) { m.setIcon(icon(it)); m._rtSig = sig; paint(m); }
          m.setTooltipContent(tooltip(it, stopName(it.stopId)));
        }
        const p = positionOf(m);
        if (p) place(m, p);
      }
      for (const [k, m] of markers) if (!seen.has(k)) { m.remove(); markers.delete(k); }
      tracker.retain(seen);
      startLoop();
    },
    setFocus(routeIds) {
      focus = routeIds && routeIds.length ? new Set(routeIds) : null;
      container.classList.toggle('rt-has-focus', !!focus);
      for (const m of markers.values()) {
        const el = m.getElement();
        if (el) el.classList.toggle('dim', !!focus && !focus.has(m._rtItem.routeId));
        m._rtSig = `${m._rtItem.routeId}|${m._rtItem.night}|${!!focus && !focus.has(m._rtItem.routeId)}`;
      }
    },
    setVisible(v) {
      visible = v;
      if (v && !map.hasLayer(group)) group.addTo(map);
      if (!v && map.hasLayer(group)) map.removeLayer(group);
      if (v) startLoop();
    },
    /** Where each marker is drawn now: [{key, short, type, lat, lon}], for checks. */
    snapshot() {
      return [...markers.values()].map((m) => { const ll = m.getLatLng(); return { key: m._rtKey, short: m._rtItem.short, type: m._rtItem.type, lat: ll.lat, lon: ll.lng }; });
    },
    get visible() { return visible; },
    get count() { return markers.size; },
    clear() { group.clearLayers(); markers.clear(); tracker.retain(new Set()); },
  };
}
