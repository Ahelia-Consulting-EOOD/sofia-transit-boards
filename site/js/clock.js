// The current moment for the whole site. A `?now=` query parameter with an ISO
// 8601 timestamp (for example ?now=2026-11-30T08:15:00+02:00) replaces the
// moment of opening the page; the clock then runs on from it, so the dynamic
// view still moves. Every module that needs "now" calls now() from here.

/** Parses a ?now= value; returns epoch milliseconds or null when absent or invalid. */
export function parseNow(search) {
  const v = new URLSearchParams(search).get('now');
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

const hasLocation = typeof location !== 'undefined';
/** Epoch milliseconds given by ?now=, or null. */
export const nowOverride = hasLocation ? parseNow(location.search) : null;
if (hasLocation && new URLSearchParams(location.search).has('now') && nowOverride === null) {
  console.warn('?now= is not an ISO 8601 timestamp; using the real time');
}
const openedReal = Date.now();
const openedAt = nowOverride ?? openedReal;

/** The current moment in epoch milliseconds (the ?now= moment plus the time since opening). */
export function now() {
  return openedAt + (Date.now() - openedReal);
}

/** The moment the page was opened (or the ?now= moment). The day selector is evaluated at it. */
export function openedMoment() {
  return openedAt;
}
