// Real-time feed sources for the dynamic view. A source fetches one GTFS
// Realtime feed, decodes it and keeps the last good result together with the
// time of the last attempt and the last error, so a board can show both the
// data and how old they are. The rules are documented in docs/architecture.md,
// section „Динамичен изглед“.
//
// Modes (query parameter ?rt=):
//   live    the city feeds from gtfs.sofiatraffic.bg, refreshed periodically
//   sample  the snapshots in site/data/rt-sample/, read once; their capture
//           time (the feed header timestamp) is shown on screen
// Without ?rt= the mode is live, except when ?now= sets the moment: the live
// feeds describe the real present, so the page then uses the sample.
// The metro feed is always generated in the browser for now() (metro-rt.js).

export const LIVE_BASE = 'https://gtfs.sofiatraffic.bg/api/v1/';
export const SAMPLE_BASE = 'data/rt-sample/';
/** The three city feeds: key → file name on the server and in the sample. */
export const CITY_FEEDS = {
  vehicles: 'vehicle-positions',
  trips: 'trip-updates',
  alerts: 'alerts',
};
/**
 * Refresh intervals in milliseconds. The city vehicle positions are read every
 * 5 s, as often as the feed itself changes (each vehicle reports about every
 * 5 s), so that the map can move the vehicles between close reports.
 */
export const REFRESH_MS = { vehicles: 5000, trips: 15000, alerts: 60000, metro: 5000 };
/** A live feed older than this many seconds is shown as stale. */
export const STALE_S = 90;
/** A fetch that takes longer than this is abandoned and counted as an error. */
export const TIMEOUT_MS = 10000;

/** The real-time mode for a query string and the ?now= override: "live" or "sample". */
export function rtMode(search, nowOverride) {
  const v = new URLSearchParams(search).get('rt');
  if (v === 'live' || v === 'sample') return v;
  return nowOverride !== null && nowOverride !== undefined ? 'sample' : 'live';
}

/** URL of a city feed (relative for the sample, so the site works under a sub-path). */
export function feedUrl(mode, key) {
  const name = CITY_FEEDS[key];
  if (!name) throw new Error('unknown feed ' + key);
  return mode === 'live' ? LIVE_BASE + name : SAMPLE_BASE + name + '.bin';
}

/**
 * The status of a source at real instant `realNowMs`, for display:
 * {level: "ok" | "stale" | "error" | "loading", ageS (seconds since the feed
 * header timestamp, or null), error (message or null)}.
 * A sample never goes stale: its age is its capture time, shown as such.
 */
export function sourceStatus(state, realNowMs, { mode = 'live', staleS = STALE_S } = {}) {
  const ts = state.feed?.header?.timestamp;
  const ageS = ts ? Math.max(0, Math.round(realNowMs / 1000 - Number(ts))) : null;
  if (!state.feed) return { level: state.error ? 'error' : 'loading', ageS, error: state.error };
  if (state.error) return { level: 'error', ageS, error: state.error };
  if (mode === 'live' && ageS !== null && ageS > staleS) return { level: 'stale', ageS, error: null };
  return { level: 'ok', ageS, error: null };
}

/**
 * A polling source.
 *
 * load()       async function returning the decoded feed (it may throw)
 * intervalMs   refresh interval; 0 loads once
 * clock()      real time in ms, for the attempt timestamps (default Date.now)
 * timers       {setTimeout, clearTimeout}, replaceable in tests
 *
 * state = {feed, loadedAt, attemptAt, error, errorAt, count}; subscribers are
 * called with the state after every attempt, successful or not. A failed
 * attempt keeps the last good feed.
 */
export function createSource({ load, intervalMs = 0, clock = Date.now, timers = globalThis }) {
  const state = { feed: null, loadedAt: null, attemptAt: null, error: null, errorAt: null, count: 0 };
  const subs = new Set();
  let timer = null, running = false, inflight = null;

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      state.attemptAt = clock();
      try {
        const feed = await load();
        state.feed = feed;
        state.loadedAt = clock();
        state.error = null;
        state.errorAt = null;
        state.count++;
      } catch (err) {
        state.error = String(err?.message ?? err);
        state.errorAt = clock();
      }
      notify();
      return state;
    })();
    try { return await inflight; } finally { inflight = null; }
  }

  function notify() {
    for (const fn of [...subs]) {
      try { fn(state); } catch (e) { console.error(e); }
    }
  }

  function schedule() {
    if (!running || !intervalMs) return;
    timer = timers.setTimeout(async () => { await refresh(); schedule(); }, intervalMs);
  }

  return {
    state,
    refresh,
    /** Calls the subscribers again with the current state, without loading. */
    notify,
    /** Starts polling (the first load happens at once, unless a feed is already loaded and the source only loads once). */
    start() {
      if (running) return;
      running = true;
      if (!intervalMs && state.feed) return;
      refresh().then(schedule);
    },
    /** Stops polling; the last feed stays available. */
    stop() {
      running = false;
      if (timer) timers.clearTimeout(timer);
      timer = null;
    },
    get running() { return running; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

/**
 * A loader for a protobuf feed at `url` with fetch and a timeout; returns the
 * decoded FeedMessage. `decode` is gtfs-rt.js decodeFeed.
 */
export function protobufLoader(url, decode, { fetchFn = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  return async () => {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, { cache: 'no-store', signal: ctl?.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (!buf.byteLength) throw new Error('празен отговор');
      return decode(new Uint8Array(buf));
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`няма отговор за ${Math.round(timeoutMs / 1000)} s`);
      if (err instanceof TypeError) throw new Error('мрежова грешка');
      throw err;
    } finally {
      if (t) clearTimeout(t);
    }
  };
}
