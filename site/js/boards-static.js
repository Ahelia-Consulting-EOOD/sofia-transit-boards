// Табла в статичния изглед (разписание за избран ден).
//
// For the chosen date and the selected stop or metro station, the panel shows
// the boards in Gergin Borisov's format, built from the GTFS Schedule data:
//   stop-boards   one surface stop board per line and direction (template a/b)
//   metro-boards  the metro timetable boards of the station (type c)
//   poster        „Градски транспорт от тук“ with the connected stops (type d)
//
// In the panel every board is scaled to the panel width and has a „Печат / PDF“
// button that prints that board alone on its own paper size. The query
// parameter ?board=<id> (or an id prefix such as ?board=metro) shows only the
// matching boards at full size, ready to print; tools/print-boards.mjs uses it.
// Details: docs/architecture.md, „Статични табла“.

import { registerBoard } from './boards.js';
import { indexCore } from './schedule.js';
import { stopBoards } from './static/stop-model.js';
import { metroBoards } from './static/metro-model.js';
import { posterModel, posterStopIds } from './static/poster-model.js';
import { stopBoardEl, metroBoardEl, posterEl, fitText, fontsReady, el } from './static/render.js';
import { validityText } from './validity.js';

const PT = 4 / 3; // CSS px per pt
const SIZE = { 'board-stop': 595.28, 'board-metro': 1190.55, 'board-poster': 1190.55 };

const boardParam = (() => {
  try { return new URLSearchParams(location.search).get('board'); } catch { return null; }
})();
if (boardParam) document.documentElement.classList.add('single-board');

/** True when the board with this id is to be shown (all of them without ?board=). */
export function wanted(id, param = boardParam) {
  return !param || id === param || id.startsWith(param);
}

/** URL of the full-size view of one board: the current address plus ?board=id. */
function fullSizeUrl(id) {
  const u = new URL(location.href);
  u.searchParams.set('board', id);
  return u.href;
}

function boardWidthPt(board) {
  for (const [cls, w] of Object.entries(SIZE)) if (board.classList.contains(cls)) return w;
  return 595.28;
}

/** Scales every board preview to the width of the panel. */
function scaleAll(root = document) {
  if (boardParam) return;
  for (const z of root.querySelectorAll('.sb-zoom')) {
    const board = z.firstElementChild;
    const avail = z.parentElement.clientWidth;
    if (!board || !avail) continue;
    z.style.zoom = String(Math.min(1, avail / (boardWidthPt(board) * PT)));
  }
}
let resizeTimer = 0;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => scaleAll(), 100); });

function printOne(item) {
  const root = document.documentElement;
  item.classList.add('print-target');
  root.classList.add('print-one');
  const done = () => {
    item.classList.remove('print-target');
    root.classList.remove('print-one');
    removeEventListener('afterprint', done);
  };
  addEventListener('afterprint', done);
  window.print();
}

/** Wraps a board in the panel item: title, print button, full-size link, scaled preview. */
function panelItem(board, title) {
  const item = el('div', 'sb-item');
  item.dataset.boardId = board.id;
  const btn = el('button', 'sb-print', 'Печат / PDF');
  btn.type = 'button';
  btn.title = 'Отпечатва само това табло в реален размер';
  btn.addEventListener('click', () => printOne(item));
  const link = el('a', 'sb-full', 'Цял размер');
  link.href = fullSizeUrl(board.id);
  link.target = '_blank';
  link.rel = 'noopener';
  item.append(el('div', 'sb-tools', el('span', 'sb-title', title), btn, link), el('div', 'sb-zoom', board));
  return item;
}

/** Adds the validity line (validity.js) at the foot of a board, so that it prints with it. */
export function addValidity(board, feed) {
  board.append(el('p', 'board-validity', validityText(feed)));
  return board;
}

async function mount(container, items, core) {
  const shown = items.filter(([board]) => wanted(board.id));
  if (!shown.length) { container.classList.add('sb-empty'); return; }
  for (const [board] of shown) addValidity(board, core.feed);
  container.append(...shown.map(([board, title]) => panelItem(board, title)));
  await fontsReady();
  for (const [board] of shown) fitText(board);
  scaleAll(container);
}

const loadFiles = (store, ids) => Promise.all(ids.map(async (id) => ({ id, file: await store.stop(id) })));

registerBoard('stop-boards', {
  label: 'Табла на спирката',
  views: ['static'],
  applies: (ctx) => ctx.sel.kind === 'stop' && !!ctx.timetable,
  async render(container, ctx) {
    const { store, timetable: tt, date, offered } = ctx;
    const [core, services, connect] = await Promise.all([store.core(), store.services(), store.connect()]);
    const files = await loadFiles(store, tt.stopIds);
    const boards = stopBoards({ core, services, connect, files, routes: tt.routes, date, offered });
    if (!boards.length) {
      // A pole with lines and no departures is the last stop of all its lines (see „Крайна спирка“ above the boards).
      // A pole without lines is not on the map; it can only be reached by typing its code into the address.
      const terminus = files.every((f) => !f.file);
      container.append(el('p', 'muted', !tt.lines.length
        ? 'През тази спирка не минава нито една линия.'
        : terminus
          ? 'Спирката е последна за линиите си и от нея не тръгват курсове. Таблата са на спирките, от които линиите тръгват.'
          : 'На този ден от спирката не тръгват курсове.'));
      return;
    }
    await mount(container, boards.map((b) => [stopBoardEl(b), `${b.route.short} → ${b.dest.bg}`]), core);
  },
});

registerBoard('metro-boards', {
  label: 'Разписание на метрото',
  views: ['static'],
  applies: (ctx) => ctx.sel.kind === 'station' && !!ctx.timetable,
  async render(container, ctx) {
    const { store, timetable: tt, date, offered } = ctx;
    const [core, services] = await Promise.all([store.core(), store.services()]);
    const files = await loadFiles(store, tt.stopIds);
    const boards = metroBoards({ core, services, files, routes: tt.routes, station: tt.station, date, offered });
    if (!boards.length) { container.append(el('p', 'muted', 'На този ден от станцията не тръгват влакове.')); return; }
    await mount(container, boards.map((b) => [metroBoardEl(b, tt.station),
      b.columns.map((c) => `M${c.line} ${c.terminus ? '(последна станция)' : '→ ' + c.dest.bg}`).join(', ')]), core);
  },
});

registerBoard('poster', {
  label: 'Плакат „Градски транспорт от тук“',
  views: ['static'],
  applies: (ctx) => ctx.sel.kind === 'station' && !!ctx.timetable,
  async render(container, ctx) {
    const { store, date, sel } = ctx;
    const [core, services, connect] = await Promise.all([store.core(), store.services(), store.connect()]);
    const ids = posterStopIds(connect, sel.id);
    if (!ids.length) { container.append(el('p', 'muted', 'По правило Р-1 няма наземни спирки до станцията.')); return; }
    const files = await loadFiles(store, ids);
    const routeIds = new Set();
    for (const { file } of files) for (const g of file?.g ?? []) routeIds.add(core.routes[g.r].id);
    const routes = {};
    await Promise.all([...routeIds].map(async (rid) => { routes[rid] = await store.route(rid); }));
    const model = posterModel({ core, services, connect, stationId: sel.id, date, files, routes });
    const name = indexCore(core).stations.get(sel.id)?.name ?? sel.id;
    await mount(container, [[posterEl(model), `Плакат, ${name}`]], core);
    if (wanted('poster')) {
      container.append(el('p', 'sb-note', 'Номерата на изходите и буквените индекси на спирките са условни; липсват в GTFS.'));
    }
  },
});
