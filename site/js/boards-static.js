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
// The metro boards have four variants, the intervals by period and three
// options of the trial with the departure times (A, B and C), and the panel
// has a switch between them.
// Details: docs/architecture.md, „Статични табла“.

import { registerBoard } from './boards.js';
import { indexCore } from './schedule.js';
import { stopBoards } from './static/stop-model.js';
import { metroBoards } from './static/metro-model.js';
import { posterModel, posterStopIds, posterEmptyNote } from './static/poster-model.js';
import { stopBoardEl, metroBoardEls, posterEl, fitText, fontsReady, el } from './static/render.js';
import { validityText } from './validity.js';
import { wantedBoard } from './static/common.js';

const PT = 4 / 3; // CSS px per pt
const SIZE = { 'board-stop': 595.28, 'board-metro': 1190.55, 'board-poster': 1190.55 };

const boardParam = (() => {
  try { return new URLSearchParams(location.search).get('board'); } catch { return null; }
})();
if (boardParam) document.documentElement.classList.add('single-board');

/** True when the board with this id is to be shown (common.js wantedBoard). */
export const wanted = (id, param = boardParam) => wantedBoard(id, param);

// The variant of the metro boards shown in the panel: the intervals or one of
// the options A, B and C of the trial with the departure times (Gergin
// Borisov's answer 13 of 1 December 2026). It lasts while the page is open.
let metroVariant = 'intervals';
// [variant, button label, title suffix, sentence under the switch]
export const METRO_VARIANTS = [
  ['intervals', 'Интервали', '', 'Таблото от файловете на Гергин Борисов: интервалите между влаковете по периоди на деня.'],
  ['times', 'Часове A', ', часове A', 'Вариант A: всеки час е ред с минутите на влаковете, без реда „Първи / Последен влак“; редовете стават по-ниски, когато часовете не се побират.'],
  ['hourly', 'Часове B', ', часове B', 'Вариант B: всеки час е ред с минутите, а над часовете стои редът „Първи / Последен влак“; редовете не се смаляват, затова работните и почивните дни може да са на два отделни листа.'],
  ['mixed', 'Часове C', ', часове C', 'Вариант C: часовете с равен интервал са събрани в един ред с интервала в минути, а останалите часове показват минутите на влаковете.'],
];

/** The switch between the variants of the metro boards; onChange(variant) re-renders. */
function variantSwitch(current, onChange) {
  const wrap = el('div', 'sb-variant-wrap');
  const box = el('div', 'sb-variant');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Вариант на таблата на метрото');
  box.append(el('span', null, 'Таблата показват:'));
  for (const [v, label, , about] of METRO_VARIANTS) {
    const b = el('button', null, label);
    b.type = 'button';
    b.dataset.variant = v;
    b.setAttribute('aria-pressed', String(v === current));
    b.title = about;
    b.addEventListener('click', () => { if (v !== current) onChange(v); });
    box.append(b);
  }
  wrap.append(box, el('p', 'sb-variant-about', METRO_VARIANTS.find(([v]) => v === current)?.[3] ?? ''));
  return wrap;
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

/**
 * Wraps a board in the panel item: title, print button, full-size link, scaled
 * preview. `fullId` is the id the full-size link names (the shared prefix of
 * the two sheets of option B, so that the page shows both).
 */
function panelItem(board, title, fullId = board.id) {
  const item = el('div', 'sb-item');
  item.dataset.boardId = board.id;
  const btn = el('button', 'sb-print', 'Печат / PDF');
  btn.type = 'button';
  btn.title = 'Отпечатва само това табло в реален размер';
  btn.addEventListener('click', () => printOne(item));
  const link = el('a', 'sb-full', 'Цял размер');
  link.href = fullSizeUrl(fullId);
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
  container.append(...shown.map(([board, title, fullId]) => panelItem(board, title, fullId)));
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
    const title = (b) => b.columns.map((c) => `M${c.line} ${c.terminus ? '(последна станция)' : '→ ' + c.dest.bg}`).join(', ');
    const suffix = Object.fromEntries(METRO_VARIANTS.map(([v, , t]) => [v, t]));
    const items = (variant) => boards.flatMap((b) => {
      const els = metroBoardEls(b, tt.station, variant);
      // the two sheets of option B: the title names the day type, the full-size link shows both
      return els.map((e, k) => [e, title(b) + suffix[variant] + (els.length > 1 ? `, ${b.sections[k].label.bg.toLowerCase()}` : ''),
        els.length > 1 ? b.hourlyId : e.id]);
    });
    // A full-size page (?board=) shows the variant its parameter names, see wanted().
    if (boardParam) { await mount(container, METRO_VARIANTS.flatMap(([v]) => items(v)), core); return; }
    const show = async (variant) => {
      metroVariant = variant;
      container.classList.remove('sb-empty');
      container.replaceChildren(variantSwitch(variant, show));
      await mount(container, items(variant), core);
    };
    await show(metroVariant);
  },
});

registerBoard('poster', {
  label: 'Плакат „Градски транспорт от тук“',
  views: ['static'],
  // A future station with a poster (connect.json "future") has no timetable of its own.
  applies: (ctx) => (ctx.sel.kind === 'station' && !!ctx.timetable) || (ctx.sel.kind === 'future' && !!ctx.date),
  async render(container, ctx) {
    const { store, date, sel } = ctx;
    const [core, services, connect] = await Promise.all([store.core(), store.services(), store.connect()]);
    // A station with no stops on the poster still gets it, with the schema only and a note saying why.
    const ids = posterStopIds(connect, sel.id);
    const files = ids.length ? await loadFiles(store, ids) : [];
    const routeIds = new Set();
    for (const { file } of files) for (const g of file?.g ?? []) routeIds.add(core.routes[g.r].id);
    const routes = {};
    await Promise.all([...routeIds].map(async (rid) => { routes[rid] = await store.route(rid); }));
    const model = posterModel({ core, services, connect, stationId: sel.id, date, files, routes });
    const name = model.future ? model.station.name : (indexCore(core).stations.get(sel.id)?.name ?? sel.id);
    await mount(container, [[posterEl(model), `Плакат, ${name}`]], core);
    const empty = posterEmptyNote(connect, sel.id);
    if (empty) {
      container.append(el('p', 'sb-note', empty));
    } else if (model.future) {
      container.append(el('p', 'sb-note', 'Станцията е бъдеща. Спирките и буквите са по Решение № 284 на Столичния общински съвет, а имената и линиите на спирките са днешните. Изходи на плаката няма, защото станцията още не е построена.'));
    } else if (wanted('poster')) {
      container.append(el('p', 'sb-note', 'Номерата на изходите са от Уикипедия; номерът с прекъсната рамка е условен. Буквите на спирките са по Решение № 284 на Столичния общински съвет.'));
    }
  },
});
