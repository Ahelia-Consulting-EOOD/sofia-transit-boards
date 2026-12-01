// View model of the poster „Градски транспорт от тук“, type (d)
// after Gergin Borisov's design file 05-han-kubrat.ai, which is not part of
// the public repository. Pure.
//
// The metro map sits on top. The table lists the surface stops that
// connect.json links to the station (rule Р-1): letter, stop code, name, the
// exit(s) and the lines leaving the stop on the chosen date with the main
// destination of each direction. Letters and exit numbers are conditional
// (docs/architecture.md, „Условни данни“).

import { departuresByDirection, indexCore } from '../schedule.js';
import { modeClass } from './common.js';

// Geometry in pt, from boards.css (.board-poster).
export const POSTER = {
  tableTop: 1069.2,
  pageH: 1683.78,
  bottom: 30,              // free margin under the table
  headH: 42.8,
  rowH: 39.9,
  rowGap: 2.6,
  subRow: 22,              // extra height of every further line of items
  dayCols: [0, 177.8, 355.6],
  nightCol: 583.3,
  itemTop: 11.85,
};

// The schematic map: the drawing made for Хан Кубрат (with the station marked
// and the end piece under it), otherwise the general network map with lines 5 and 6.
export function posterSchema(stationId) {
  if (stationId === 'M204St') {
    return { src: 'assets/schema/poster-han-kubrat-schema.svg', end: 'assets/schema/poster-han-kubrat-schema-end.svg', left: 0, width: 1190.55, height: 960, marked: true };
  }
  return { src: 'assets/schema/metro-schema-v3.svg', end: null, left: (1190.55 - 960) / 2, width: 960, height: 960, marked: false };
}

/**
 * The poster of a metro station on `date`.
 *
 * files   [{id, file}] stop files of the connected surface stops
 * routes  {routeId: route file} for the lines at those stops
 *
 * Returns {stationId, station {name, nameEn}, schema, rows [{letter, code,
 * name, nameEn, exits, items [{mode, night, short, dest {bg, en}, left, top}],
 * lines, height}], height, scale}. `scale` (≤ 1) shrinks the table when it is
 * taller than the space under the map.
 */
export function posterModel({ core, services, connect, stationId, date, files, routes }) {
  const ix = indexCore(core);
  const station = ix.stations.get(stationId);
  const rec = connect?.stations?.[stationId];
  const byLetter = new Map();
  for (const x of rec?.stops ?? []) {
    const stop = ix.stops.get(x.stop);
    if (!stop) continue;
    if (!byLetter.has(x.letter)) byLetter.set(x.letter, { letter: x.letter, code: stop.code, name: stop.name, nameEn: stop.nameEn, exits: new Set(), ids: [] });
    const row = byLetter.get(x.letter);
    row.ids.push(x.stop);
    for (const e of x.exits ?? []) row.exits.add(e);
  }
  const fileOf = new Map(files.map((f) => [f.id, f]));
  const rows = [];
  for (const row of [...byLetter.values()].sort((a, b) => a.letter.localeCompare(b.letter))) {
    const own = row.ids.map((id) => fileOf.get(id) ?? { id, file: null });
    const dirs = departuresByDirection(core, services, own, date, routes);
    const day = dirs.filter((d) => !d.route.night);
    const night = dirs.filter((d) => d.route.night);
    const item = (d) => ({ mode: modeClass(d.route), night: !!d.route.night, short: d.route.short, dest: { bg: d.heads[0].head.bg, en: d.heads[0].head.en } });
    const items = [];
    day.forEach((d, k) => items.push({ ...item(d), left: POSTER.dayCols[k % 3], top: POSTER.itemTop + Math.floor(k / 3) * POSTER.subRow }));
    night.forEach((d, k) => items.push({ ...item(d), left: POSTER.nightCol, top: POSTER.itemTop + k * POSTER.subRow }));
    const lines = Math.max(1, Math.ceil(day.length / 3), night.length);
    rows.push({
      letter: row.letter, code: row.code, name: row.name, nameEn: row.nameEn,
      exits: [...row.exits].sort((a, b) => a - b), items, lines,
      height: POSTER.rowH + (lines - 1) * POSTER.subRow,
    });
  }
  const height = POSTER.headH + rows.reduce((s, r) => s + r.height + POSTER.rowGap, 0);
  const avail = POSTER.pageH - POSTER.tableTop - POSTER.bottom;
  return {
    stationId,
    station: station ? { name: station.name, nameEn: station.nameEn } : null,
    schema: posterSchema(stationId),
    rows,
    height: Math.round(height * 10) / 10,
    scale: height > avail ? Math.floor(avail / height * 1000) / 1000 : 1,
  };
}

/** The stop ids whose files the poster needs (all stops connect.json links to the station). */
export function posterStopIds(connect, stationId) {
  return (connect?.stations?.[stationId]?.stops ?? []).map((x) => x.stop);
}
