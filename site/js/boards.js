// The place for the boards in the side panel. A board module registers itself
// here and app.js calls it whenever the selection, the view or the date changes:
//
//   import { registerBoard } from './boards.js';
//   registerBoard('metro', {
//     label: 'Разписание на метрото',
//     views: ['static'],                       // views in which it is shown
//     applies: (ctx) => ctx.sel.kind === 'station',
//     render(container, ctx) { … },            // may be async
//   });
//
// ctx = {sel, view, date, store, now, timetable}; timetable is the result of
// data.js timetable() for the static view and null for the dynamic view.
// Every board gets its own <section class="board-slot" data-board="name"> inside
// #boards, which is the only part of the page that is printed.
//
// The static boards are in boards-static.js, the real-time boards in
// boards-dynamic.js.

const registry = new Map();

/** Registers (or replaces) a board renderer under `name`. */
export function registerBoard(name, def) {
  registry.set(name, { views: ['static', 'dynamic'], applies: () => true, label: name, ...def });
}

/** Removes a board renderer. */
export function unregisterBoard(name) {
  registry.delete(name);
}

let renderToken = 0;

/** Renders every applicable board into `host` (#boards). Called by app.js. */
export async function renderBoards(host, ctx) {
  const token = ++renderToken;
  host.replaceChildren();
  host.dataset.view = ctx.view;
  for (const [name, def] of registry) {
    if (!def.views.includes(ctx.view) || !def.applies(ctx)) continue;
    const slot = document.createElement('section');
    slot.className = 'board-slot';
    slot.dataset.board = name;
    slot.setAttribute('aria-label', def.label);
    host.append(slot);
    try {
      await def.render(slot, ctx);
    } catch (err) {
      console.error(err);
      if (token === renderToken) slot.textContent = 'Таблото не можа да се покаже.';
    }
    if (token !== renderToken) return;
  }
}
