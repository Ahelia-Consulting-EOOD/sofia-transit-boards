// View model of the poster „Градски транспорт от тук“, type (d)
// after Gergin Borisov's design file 05-han-kubrat.ai, which is not part of
// the public repository. Pure.
//
// The metro map sits on top. The table lists the surface stops that
// connect.json links to the station (the council list, decision Р-2): letter,
// stop code, name, the exit(s) and the lines leaving the stop on the chosen
// date with the main destination of each direction. Exit numbers come from the
// Wikipedia articles (decision Р-3); a number Wikipedia does not confirm is
// listed in `cond` and drawn as conditional (docs/architecture.md, „Условни данни“).

import { departuresByDirection, indexCore } from '../schedule.js';
import { modeClass } from './common.js';

// Geometry in pt, from boards.css (.board-poster).
export const POSTER = {
  tableTop: 1069.2,
  tableLeft: 34.9,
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
 * The name on the poster. A station of a group with a shared poster (the
 * transfer stations Сердика, СУ and Орлов мост, НДК; `group` in connect.json)
 * shows the names of all stations in the group joined by „ / “, so the poster
 * is the same whichever station is selected. A name that only adds a suffix to
 * an earlier one („Сердика II“ after „Сердика“) is left out.
 */
export function posterStationName(ix, connect, stationId) {
  const fut = connect?.future?.[stationId];
  if (fut) return { name: fut.name, nameEn: fut.nameEn, parts: [fut.name] };
  const ids = connect?.stations?.[stationId]?.group ?? [stationId];
  const parts = [];
  for (const id of ids) {
    const s = ix.stations.get(id);
    if (!s) continue;
    if (parts.some((p) => s.name.startsWith(p.name + ' '))) continue;
    parts.push({ name: s.name, nameEn: s.nameEn });
  }
  if (!parts.length) return null;
  return { name: parts.map((p) => p.name).join(' / '), nameEn: parts.map((p) => p.nameEn).join(' / '), parts: parts.map((p) => p.name) };
}

/**
 * The poster of a metro station on `date`.
 *
 * files   [{id, file}] stop files of the connected surface stops
 * routes  {routeId: route file} for the lines at those stops
 *
 * Returns {stationId, station {name, nameEn}, group [station ids], future, schema, rows [{letter,
 * code, name, nameEn, exits, cond, items [{mode, night, short, dest {bg, en}, left, top}],
 * lines, height}], height, scale}. `scale` (≤ 1) shrinks the table when it is
 * taller than the space under the map.
 *
 * `stationId` may also be the id of a future station in connect.json "future"
 * (Панчо Владигеров, Gergin Borisov's answer 7). Its poster has `future: true`,
 * the council's stops with today's names and lines, and no exit numbers: the
 * station is not built, so its exits and walking times are not known.
 */
export function posterModel({ core, services, connect, stationId, date, files, routes }) {
  const ix = indexCore(core);
  const station = posterStationName(ix, connect, stationId);
  const future = !!connect?.future?.[stationId];
  const rec = future ? connect.future[stationId] : connect?.stations?.[stationId];
  const condNums = new Set((rec?.exits ?? []).filter((e) => e.conditional).map((e) => e.num));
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
    const item = (d) => ({ mode: modeClass(d.route), night: !!d.route.night, excursion: !!d.route.excursion, short: d.route.short, dest: { bg: d.heads[0].head.bg, en: d.heads[0].head.en } });
    const items = [];
    day.forEach((d, k) => items.push({ ...item(d), left: POSTER.dayCols[k % 3], top: POSTER.itemTop + Math.floor(k / 3) * POSTER.subRow }));
    night.forEach((d, k) => items.push({ ...item(d), left: POSTER.nightCol, top: POSTER.itemTop + k * POSTER.subRow }));
    const lines = Math.max(1, Math.ceil(day.length / 3), night.length);
    rows.push({
      letter: row.letter, code: row.code, name: row.name, nameEn: row.nameEn,
      exits: [...row.exits].sort((a, b) => a - b), items, lines,
      cond: [...row.exits].filter((n) => condNums.has(n)).sort((a, b) => a - b),
      height: POSTER.rowH + (lines - 1) * POSTER.subRow,
    });
  }
  const height = POSTER.headH + rows.reduce((s, r) => s + r.height + POSTER.rowGap, 0);
  const avail = POSTER.pageH - POSTER.tableTop - POSTER.bottom;
  return {
    stationId,
    station,
    group: rec?.group ?? [stationId],
    future,
    schema: posterSchema(stationId),
    rows,
    height: Math.round(height * 10) / 10,
    scale: height > avail ? Math.floor(avail / height * 1000) / 1000 : 1,
  };
}

/** The stop ids whose files the poster needs (all stops connect.json links to the station). */
export function posterStopIds(connect, stationId) {
  return ((connect?.stations?.[stationId] ?? connect?.future?.[stationId])?.stops ?? []).map((x) => x.stop);
}

const km = (m) => (m / 1000).toFixed(1).replace(/\.0$/, '').replace('.', ',');
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} и ${xs.at(-1)}`);
const many = (xs, one, more) => (xs.length === 1 ? one : more);

/** The sentence under a poster that shows the schema only, or null when the poster has stops.
 *  It says why: the station has no rows in the council's list, or every row was set aside
 *  (connect.json stations[id].setAside, written by pipeline/council.py with the reason). */
export function posterEmptyNote(connect, stationId) {
  const st = connect?.stations?.[stationId] ?? connect?.future?.[stationId];
  if (st?.stops?.length) return null;
  const aside = st?.setAside ?? [];
  const tail = 'Затова плакатът показва само схемата.';
  if (!aside.length) return `В списъка на Столичния общински съвет тази станция няма редове със спирки. ${tail}`;
  const letters = aside.map((x) => x.letter).filter((l) => /^[A-Z]$/.test(l));
  const head = `В списъка на Столичния общински съвет към тази станция ${many(aside, 'има един ред', `има ${aside.length} реда`)}`
    + (letters.length ? ` (${many(letters, 'буквата', 'буквите')} ${list(letters)})` : '')
    + `, но ${many(aside, 'той не стига', 'никой от тях не стига')} до плаката.`;
  const by = (kind) => aside.filter((x) => x.kind === kind);
  const codes = (xs) => list(xs.map((x) => x.code));
  const out = [head];
  const far = by('далечен код');
  if (far.length) {
    const ms = far.map((x) => x.m);
    const lo = km(Math.min(...ms)), hi = km(Math.max(...ms));
    out.push(`${many(far, 'Спирката с кода', 'Спирките с кодовете')} ${codes(far)} в данните GTFS ${many(far, 'е', 'са')} на `
      + (lo === hi ? `${lo} км` : `${lo} до ${hi} км`) + ` от станцията, а границата е ${km(far[0].limitM)} км, `
      + `и ${many(far, 'кодът', 'кодовете')} в списъка вероятно ${many(far, 'е грешен', 'са грешни')}.`);
  }
  const missing = by('кодът липсва');
  if (missing.length) out.push(`${many(missing, 'Кода', 'Кодовете')} ${codes(missing)} ${many(missing, 'го', 'ги')} няма в данните GTFS.`);
  const noCode = by('без код');
  if (noCode.length) out.push(`${many(noCode, 'Редът няма', 'Редовете нямат')} код на спирка, защото спирките са нови.`);
  const dup = by('повторен код');
  if (dup.length) out.push(`${many(dup, 'Кодът', 'Кодовете')} ${codes(dup)} вече ${many(dup, 'е', 'са')} на друг ред към станцията.`);
  const noLetter = by('без буква');
  if (noLetter.length) out.push(`${many(noLetter, 'Редът с кода', 'Редовете с кодовете')} ${codes(noLetter)} ${many(noLetter, 'няма', 'нямат')} буква.`);
  const removed = by('махната с поправка');
  if (removed.length) out.push(`${many(removed, 'Спирката с кода', 'Спирките с кодовете')} ${codes(removed)} ${many(removed, 'е махната', 'са махнати')} с поправка в редактора.`);
  out.push(tail);
  return out.join(' ');
}
