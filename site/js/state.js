// Screen state kept in the URL hash, so that a link reproduces the screen:
//
//   #view=static&date=20261130&station=M1St
//   #view=dynamic&stop=0328
//
// view     "static" (timetable for a chosen day, the default) or "dynamic" (real time)
// date     YYYYMMDD, the day of the static view (another value is reported as not a date)
// stop     code of a surface stop (one pole; all GTFS stops with this code)
// station  id of a metro station in core.json
// future   id of a future station with a poster (connect.json "future")
//
// Other code reads the state with getState() and follows changes with
// subscribe(); onView() is called only when the view changes.

export const VIEWS = ['static', 'dynamic'];

/** Parses a hash ("#view=…&date=…") into {view, date, sel}; sel is {kind, id} or null. */
export function parseHash(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const view = VIEWS.includes(p.get('view')) ? p.get('view') : 'static';
  // Any non-empty date is kept as typed (at most 32 characters), so that a value
  // that is not a date is reported next to the day selector, like a date that
  // is not offered, instead of being dropped without a word.
  const date = (p.get('date') ?? '').trim().slice(0, 32) || null;
  let sel = null;
  if (p.get('station')) sel = { kind: 'station', id: p.get('station') };
  else if (p.get('stop')) sel = { kind: 'stop', id: p.get('stop') };
  else if (p.get('future')) sel = { kind: 'future', id: p.get('future') };
  return { view, date, sel };
}

/** The hash for a state; the inverse of parseHash. */
export function formatHash(s) {
  const p = new URLSearchParams();
  p.set('view', s.view);
  if (s.date) p.set('date', s.date);
  if (s.sel) p.set(s.sel.kind, s.sel.id);
  return '#' + p.toString();
}

const same = (a, b) => a.view === b.view && a.date === b.date &&
  (a.sel?.kind ?? null) === (b.sel?.kind ?? null) && (a.sel?.id ?? null) === (b.sel?.id ?? null);

let state = { view: 'static', date: null, sel: null };
let normalize = (s) => s;
const listeners = new Set();

/** The current state {view, date, sel}. Do not mutate it; use setState(). */
export function getState() {
  return state;
}

/** Calls fn(state, previous) after every change; returns a function that unsubscribes. */
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Calls fn(view, state) when the view changes ("static" or "dynamic"). */
export function onView(fn) {
  return subscribe((s, prev) => { if (s.view !== prev.view) fn(s.view, s); });
}

function apply(next, { push }) {
  next = normalize(next);
  const prev = state;
  const hash = formatHash(next);
  if (location.hash !== hash) {
    if (push) history.pushState(null, '', hash);
    else history.replaceState(null, '', hash);
  }
  if (same(prev, next)) return;
  state = Object.freeze({ ...next });
  for (const fn of listeners) fn(state, prev);
}

/**
 * Changes the state and writes the hash. A change of selection adds a history
 * entry (so Back returns to the previous stop); other changes replace it.
 */
export function setState(patch) {
  const next = { ...state, ...patch };
  const selChanged = (next.sel?.id ?? null) !== (state.sel?.id ?? null);
  apply(next, { push: selChanged });
}

/**
 * Reads the hash, installs `norm` (which turns any parsed state into a valid
 * one, for example replacing a date the selector does not offer) and follows
 * the hash from then on.
 */
export function initState(norm) {
  if (norm) normalize = norm;
  state = Object.freeze(normalize(parseHash(location.hash)));
  history.replaceState(null, '', formatHash(state));
  addEventListener('hashchange', () => apply(parseHash(location.hash), { push: false }));
  return state;
}
