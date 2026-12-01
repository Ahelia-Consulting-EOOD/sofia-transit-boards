// The sentences about the validity of the timetable: the line in the header
// and on every printed board, the message after the end of the feed, and the
// note next to the day selector. Pure functions over core.json's `feed`
// ({version, start, end, fetched?}); app.js and the boards put the text on the
// page. See docs/architecture.md, „Валидност на разписанието“.

import { HORIZON_MONTHS, localDate } from './schedule.js';

/** DD.MM.YYYY г. for a YYYYMMDD date. */
export const fmtDay = (d) => `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)} г.`;

/**
 * The validity line: since when the timetable is valid, which version of the
 * file it comes from and on which day (Europe/Sofia) the file was downloaded.
 * Without feed.fetched the line says that the download date is not recorded.
 */
export function validityText(feed) {
  const base = `Разписанието е валидно от ${fmtDay(feed.start)} по версия ${feed.version} на файла`;
  const t = feed.fetched ? Date.parse(feed.fetched) : NaN;
  if (Number.isNaN(t)) return `${base}. Датата на изтегляне на файла не е записана.`;
  return `${base}, изтеглен на ${fmtDay(localDate(t))}`;
}

/** The message after the end of the feed, in Bulgarian. */
export function expiredText(feed) {
  return `Разписанието беше валидно до ${fmtDay(feed.end)} и вече е изтекло. Няма актуални данни.`;
}

/**
 * The header line after the end of the feed: the whole validity period, the
 * version and the download day in one sentence, then that no current data exist.
 */
export function expiredValidityText(feed) {
  const t = feed.fetched ? Date.parse(feed.fetched) : NaN;
  const file = Number.isNaN(t) ? `на файла` : `на файла, изтеглен на ${fmtDay(localDate(t))},`;
  return `Разписанието беше валидно от ${fmtDay(feed.start)} до ${fmtDay(feed.end)} по версия ${feed.version} ${file} и вече е изтекло. Няма актуални данни.`;
}

/** The same message in English, for the bilingual metro screens. */
export function expiredTextEn(feed) {
  const d = feed.end;
  return `The timetable was valid until ${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)} and has expired. No current data is available.`;
}

const MONTHS_BG = { 1: 'един месец', 2: 'два месеца', 3: 'три месеца', 4: 'четири месеца', 5: 'пет месеца', 6: 'шест месеца' };

/** The note next to the day selector. */
export function horizonText(months = HORIZON_MONTHS) {
  return `Изборът стига до ${MONTHS_BG[months] ?? `${months} месеца`} напред, защото по-късните дати не са потвърдени от града.`;
}

/** True when a YYYYMMDD string names a real calendar date (20260230 and 20269999 do not). */
export function isCalendarDate(d) {
  if (!/^\d{8}$/.test(d ?? '')) return false;
  const y = +d.slice(0, 4), m = +d.slice(4, 6), day = +d.slice(6, 8);
  const t = new Date(Date.UTC(y, m - 1, day));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}

/**
 * The note shown when the date in the address is not offered. A value that is
 * not a calendar date is quoted as typed, never formatted as a date.
 */
export function rejectedDateText(asked, shown) {
  const what = isCalendarDate(asked)
    ? `Датата ${fmtDay(asked)} от адреса не се предлага`
    : `Стойността „${asked}“ в адреса не е валидна дата`;
  return shown ? `${what}, затова е показан денят ${fmtDay(shown)}` : `${what}.`;
}
