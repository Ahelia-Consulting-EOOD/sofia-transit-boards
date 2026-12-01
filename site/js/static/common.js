// Shared helpers of the static boards (pure; tested in Node).
//
// The two day columns of Gergin Borisov's boards ("Работни дни" and "Почивни
// дни") are filled from two real dates: the chosen date in the column of its
// day type, and the nearest date of the other day type in the other column,
// taken from the dates the selector offers, so never a past date (see
// docs/architecture.md, „Статични табла“).

import { dayType, weekday, indexCore, linesAt } from '../schedule.js';

const WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

const dayNumber = (d) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 86400000;

/** "пн 30.11.2026" for a YYYYMMDD date. */
export function dateLabel(date) {
  return `${WEEKDAYS[weekday(date)]} ${date.slice(6, 8)}.${date.slice(4, 6)}.${date.slice(0, 4)}`;
}

/**
 * The date of the other day type nearest to `date`: the smallest distance in
 * days, the later date on a tie. Returns {date, dayType} or null when the date
 * is outside the feed or no date of the other type is left.
 *
 * `offered` is the list of dates the day selector offers (selectableDates).
 * When it is given, the date comes from that list, and when the list has no
 * date of the other type, from the feed's dates on or after its first date;
 * a past date never fills the other column. Without `offered` every date of
 * the feed counts.
 */
export function otherDayDate(core, date, offered = null) {
  const t = dayType(core, date);
  if (!t) return null;
  const want = t === 'work' ? 'rest' : 'work';
  const d0 = dayNumber(date);
  const pick = (allowed) => {
    let best = null, bestDist = Infinity;
    core.dates.forEach((d, k) => {
      if (core.dayType[k] !== want || !allowed(d)) return;
      const dist = Math.abs(dayNumber(d) - d0);
      if (dist < bestDist || (dist === bestDist && d > best)) { best = d; bestDist = dist; }
    });
    return best;
  };
  let best;
  if (offered?.length) {
    const set = new Set(offered);
    best = pick((d) => set.has(d)) ?? pick((d) => d >= offered[0]);
  } else {
    best = pick(() => true);
  }
  return best ? { date: best, dayType: want } : null;
}

/**
 * The two dates behind a board, work first: [{dayType, date, chosen}]. The
 * entry of the other day type has date null when no date of that type is
 * left. `offered` is passed on to otherDayDate.
 */
export function dayPair(core, date, offered = null) {
  const t = dayType(core, date);
  const other = otherDayDate(core, date, offered);
  const chosen = { dayType: t, date, chosen: true };
  const second = { dayType: t === 'work' ? 'rest' : 'work', date: other?.date ?? null, chosen: false };
  return t === 'work' ? [chosen, second] : [second, chosen];
}

/** CSS mode class of a route type: bus, tram, trolleybus (GTFS "trolley"). */
export function modeClass(route) {
  return route.type === 'trolley' ? 'trolleybus' : route.type;
}

/**
 * The text in the body of a board column without departures, {bg, en}. A
 * column whose day type has no date left in the timetable (date null, its
 * label reads „няма дата“) says so; „Не се движи“ would claim that the line
 * does not run on a day that the board does not show.
 */
export function emptyColumnText(date) {
  return date
    ? { bg: 'Не се движи', en: 'No service' }
    : { bg: 'Няма такъв ден до края на разписанието', en: 'No such day left in this timetable' };
}

/** Metro line number 1 … 6 from a short name such as "M1", or null. */
export function metroNumber(route) {
  const m = /^[MМ](\d)$/.exec(route.short ?? '');
  return m ? +m[1] : null;
}

/** The station id of a stop index (core.stops[i].station), or "" for a surface stop. */
export function stationOf(core, stopIndex) {
  return stopIndex >= 0 ? core.stops[stopIndex]?.station ?? '' : '';
}

/**
 * Metro line numbers to show next to a surface stop: the lines of the
 * stations that connect.json links to the stop (rule Р-1), sorted, unique.
 */
export function transferLines(core, connect, stopId) {
  const ix = indexCore(core);
  const out = new Set();
  for (const stId of connect?.stops?.[stopId] ?? []) {
    const st = ix.stations.get(stId);
    if (!st) continue;
    for (const r of linesAt(core, st.platforms)) {
      const n = metroNumber(r);
      if (n) out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** "HH:MM - HH:MM" as on the boards, or null without departures. */
export function span(first, last, hhmm) {
  return first === null || first === undefined ? null : `${hhmm(first)} - ${hhmm(last)}`;
}

/** The most frequent (p, i) among departures, as {p, i}, or null. */
export function mainPattern(departures) {
  const count = new Map();
  for (const d of departures) {
    const k = `${d.p}|${d.i}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  let best = null, bestN = 0;
  for (const [k, n] of count) if (n > bestN) { best = k; bestN = n; }
  if (!best) return null;
  const [p, i] = best.split('|').map(Number);
  return { p, i };
}

/** Id prefixes of the three options of the metro board with the times: A, B and C. */
export const METRO_OPTION_PREFIXES = ['metro-times-', 'metro-hourly-', 'metro-mixed-'];

/**
 * True when the board with this id is to be shown for the parameter ?board=
 * (all boards without it): the id itself or an id prefix. The metro boards
 * with the times (ids „metro-times-…“, „metro-hourly-…“ and „metro-mixed-…“)
 * answer only a parameter that names their option, so that ?board=metro
 * keeps showing the boards with the intervals and ?board=metro-mixed shows
 * the boards of option C.
 */
export function wantedBoard(id, param) {
  if (!param || id === param) return true;
  if (!id.startsWith(param)) return false;
  const prefix = METRO_OPTION_PREFIXES.find((p) => id.startsWith(p));
  return !prefix || param.startsWith(prefix.slice(0, -1));
}
