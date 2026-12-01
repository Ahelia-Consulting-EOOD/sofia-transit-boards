#!/usr/bin/env node
// Fetches the three city GTFS Realtime feeds once, stores them as the sample of
// the dynamic view and prints what they hold.
//
//   node tools/rt-snapshot.mjs [--dry-run]
//
// The feeds are written to site/data/rt-sample/<name>.bin, which the site
// reads with ?rt=sample or ?now= and the tests decode. --dry-run fetches and
// prints without writing.
// No header other than Accept is sent.

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFeed } from '../site/js/gtfs-rt.js';
import { LIVE_BASE, CITY_FEEDS } from '../site/js/rt/sources.js';
import { activeAlerts, mergeAlerts } from '../site/js/rt/alerts.js';
import { TIME_ZONE } from '../site/js/metro-rt.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const local = (s) => new Date(s * 1000).toLocaleString('sv-SE', { timeZone: TIME_ZONE });

/** Counts for one decoded feed, by kind. */
export function summarize(key, feed) {
  const entity = feed.entity ?? [];
  const out = { entities: entity.length, timestamp: Number(feed.header?.timestamp ?? 0) };
  if (key === 'vehicles') {
    out.withTrip = entity.filter((e) => e.vehicle?.trip?.route_id).length;
    out.withBearing = entity.filter((e) => e.vehicle?.position?.bearing !== undefined).length;
    out.routes = new Set(entity.map((e) => e.vehicle?.trip?.route_id).filter(Boolean)).size;
  } else if (key === 'trips') {
    const stus = entity.flatMap((e) => e.trip_update?.stop_time_update ?? []);
    out.stopTimeUpdates = stus.length;
    out.withDelay = stus.filter((u) => u.arrival?.delay || u.departure?.delay).length + entity.filter((e) => e.trip_update?.delay).length;
    out.relationships = Object.fromEntries([...stus.reduce((m, u) => m.set(u.schedule_relationship ?? 'SCHEDULED', (m.get(u.schedule_relationship ?? 'SCHEDULED') ?? 0) + 1), new Map())]);
  } else if (key === 'alerts') {
    out.merged = mergeAlerts(activeAlerts(feed, out.timestamp)).length;
    out.withHeader = entity.filter((e) => (e.alert?.header_text?.translation ?? []).some((t) => t.text?.trim())).length;
    out.withStop = entity.filter((e) => (e.alert?.informed_entity ?? []).some((x) => x.stop_id)).length;
  }
  return out;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const dir = join(root, 'site', 'data', 'rt-sample');
  if (!dry) mkdirSync(dir, { recursive: true });
  let failed = 0;
  for (const [key, name] of Object.entries(CITY_FEEDS)) {
    const url = LIVE_BASE + name;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/x-protobuf' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const feed = decodeFeed(bytes);
      const sum = summarize(key, feed);
      if (!dry) writeFileSync(join(dir, name + '.bin'), bytes);
      console.log(`${name}: ${bytes.length} bytes, header ${sum.timestamp} = ${local(sum.timestamp)} ${TIME_ZONE}${dry ? ' (not written)' : ''}`);
      console.log('  ' + JSON.stringify(sum));
    } catch (err) {
      failed++;
      console.error(`${name}: ${url} failed: ${err.message ?? err}`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
