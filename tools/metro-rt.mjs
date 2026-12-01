#!/usr/bin/env node
// Writes the schedule-derived metro GTFS Realtime feeds and prints a summary.
//
//   node tools/metro-rt.mjs [--at 2026-11-30T08:15:00+02:00] [--out dir]
//
// --at   instant to compute for (ISO 8601 with offset); default: now
// --out  directory for metro-trip-updates.pb and metro-vehicle-positions.pb;
//        default: the current directory

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFeeds, TIME_ZONE } from '../site/js/metro-rt.js';
import { decodeFeed } from '../site/js/gtfs-rt.js';
import { stopArrivals } from '../site/js/metro-board-data.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const a = { at: null, out: '.' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--at') a.at = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '-h' || k === '--help') { a.help = true; }
    else throw new Error('unknown argument ' + k);
  }
  return a;
}

export function loadData(dir = join(root, 'site', 'data')) {
  const read = (n) => JSON.parse(readFileSync(join(dir, n), 'utf8'));
  return { core: read('core.json'), services: read('services.json'), metro: read('metro.json') };
}

const local = (s) => new Date(s * 1000).toLocaleString('sv-SE', { timeZone: TIME_ZONE });

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node tools/metro-rt.mjs [--at 2026-11-30T08:15:00+02:00] [--out dir]');
    return;
  }
  const nowMs = args.at ? Date.parse(args.at) : Date.now();
  if (Number.isNaN(nowMs)) throw new Error('cannot parse --at ' + args.at);
  const data = loadData();

  const feeds = buildFeeds(data, nowMs);
  mkdirSync(args.out, { recursive: true });
  const tuPath = join(args.out, 'metro-trip-updates.pb');
  const vpPath = join(args.out, 'metro-vehicle-positions.pb');
  writeFileSync(tuPath, feeds.tripUpdates);
  writeFileSync(vpPath, feeds.vehiclePositions);

  // Everything below reads the files back, as a screen would.
  const tu = decodeFeed(new Uint8Array(readFileSync(tuPath)));
  const vp = decodeFeed(new Uint8Array(readFileSync(vpPath)));
  const ts = tu.header.timestamp;
  console.log(`wrote ${tuPath} (${feeds.tripUpdates.length} bytes), ${vpPath} (${feeds.vehiclePositions.length} bytes)`);
  console.log(`feed timestamp ${ts} = ${local(ts)} ${TIME_ZONE}`);

  const perLine = {};
  for (const e of vp.entity ?? []) perLine[e.vehicle.trip.route_id] = (perLine[e.vehicle.trip.route_id] ?? 0) + 1;
  const status = {};
  for (const e of vp.entity ?? []) status[e.vehicle.current_status] = (status[e.vehicle.current_status] ?? 0) + 1;
  const lines = Object.keys(perLine).sort().map((k) => `${k} ${perLine[k]}`).join(', ');
  console.log(`trains running: ${(vp.entity ?? []).length} (${lines || 'none'}); status ${JSON.stringify(status)}`);
  const stuCount = (tu.entity ?? []).reduce((n, e) => n + e.trip_update.stop_time_update.length, 0);
  console.log(`trip updates: ${(tu.entity ?? []).length}, stop time updates: ${stuCount}`);

  const lc = (x) => x.toLocaleLowerCase('bg');
  for (const name of ['Сливница', 'Сердика', 'Орлов мост']) {
    const stop = data.core.stops.find((s) => s.station && lc(s.name) === lc(name));
    if (!stop) { console.log(`\n${name}: no such metro platform in core.json`); continue; }
    const board = stopArrivals(tu, data.core, stop.id, nowMs);
    console.log(`\n${stop.name} (${stop.id})${board.noFurtherTrains ? ': no further trains' : ''}`);
    for (const g of board.groups) {
      const deps = g.departures.map((d) => `${local(d.time).slice(11, 16)} (${d.arriving ? 'arriving' : d.minutes + ' min'})`);
      console.log(`  ${g.short} -> ${g.destination.bg}${g.shortTurn ? ' [short turn]' : ''}: ${deps.join(', ')}`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
