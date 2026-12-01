#!/usr/bin/env node
// Prints static boards to PDF with headless Google Chrome, from the site
// served locally (no backend: a small static file server for site/).
//
//   node tools/print-boards.mjs            -> out/pdf/*.pdf
//   node tools/print-boards.mjs --screens  -> also out/screens/static-*.png
//
// Every page is opened with ?board=<id> (one board or an id prefix at full
// size, see docs/architecture.md, „Статични табла“), the date 30.11.2026 and the
// moment ?now=2026-11-30T08:15:00+02:00, so the output does not depend on the
// clock. Chrome takes the paper size from the boards' named @page rules.

import { createServer } from 'node:http';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join, normalize, extname, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NOW = '2026-11-30T08:15:00%2B02:00';
const DATE = '20261130';

export const JOBS = [
  { out: 'out/pdf/stop-0328.pdf', board: 'stop', hash: `view=static&date=${DATE}&stop=0328` },
  { out: 'out/pdf/metro-M1St.pdf', board: 'metro', hash: `view=static&date=${DATE}&station=M1St` },
  // the three options of the trial with the departure times (Gergin Borisov's answer 13 of 1 December 2026)
  { out: 'out/pdf/metro-M1St-times.pdf', board: 'metro-times', hash: `view=static&date=${DATE}&station=M1St` },
  { out: 'out/pdf/metro-M1St-hourly.pdf', board: 'metro-hourly', hash: `view=static&date=${DATE}&station=M1St` },
  { out: 'out/pdf/metro-M1St-mixed.pdf', board: 'metro-mixed', hash: `view=static&date=${DATE}&station=M1St` },
  { out: 'out/pdf/poster-M204St.pdf', board: 'poster', hash: `view=static&date=${DATE}&station=M204St` },
];
const SCREENS = [
  { out: 'out/screens/static-stop.png', hash: `view=static&date=${DATE}&stop=0328` },
  { out: 'out/screens/static-station.png', hash: `view=static&date=${DATE}&station=M204St` },
];

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.pbf': 'application/x-protobuf', '.txt': 'text/plain; charset=utf-8',
};

function serve() {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(SITE, path.endsWith('/') ? path + 'index.html' : path));
    if (!file.startsWith(SITE)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function chrome(args) {
  return new Promise((ok, fail) => {
    execFile(CHROME, args, { timeout: 120000 }, (err, stdout, stderr) => (err ? fail(Object.assign(err, { stderr })) : ok()));
  });
}

async function main() {
  const screens = process.argv.includes('--screens');
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const profile = await mkdtemp(join(tmpdir(), 'print-boards-'));
  const common = ['--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--virtual-time-budget=10000'];
  try {
    for (const job of JOBS) {
      const file = join(ROOT, job.out);
      await mkdir(dirname(file), { recursive: true });
      const url = `${base}?now=${NOW}&board=${job.board}#${job.hash}`;
      await chrome([...common, `--print-to-pdf=${file}`, '--no-pdf-header-footer', url]);
      console.log(`${job.out}  <-  ${url}`);
    }
    if (screens) {
      for (const job of SCREENS) {
        const file = join(ROOT, job.out);
        await mkdir(dirname(file), { recursive: true });
        const url = `${base}?now=${NOW}#${job.hash}`;
        await chrome([...common, '--window-size=1600,1000', `--screenshot=${file}`, url]);
        console.log(`${job.out}  <-  ${url}`);
      }
    }
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  main().catch((err) => { console.error(err.stderr || err); process.exit(1); });
}
