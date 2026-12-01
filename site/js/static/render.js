// DOM builders of the static boards. They turn the view models of
// stop-model.js, metro-model.js and poster-model.js into the markup of
// docs/boards-demo.html, styled by css/boards.css (and css/boards-print.css for
// the additions of the static view).

import { emptyColumnText } from './common.js';
import { POSTER } from './poster-model.js';

/** Creates an element; children are nodes or strings, null/false are skipped. */
export function el(tag, cls, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

const bgEn = (cls, bg, en, fit) => {
  const p = el('p', cls);
  const b = el('span', 'bg', bg);
  const e = el('span', 'en', en);
  if (fit) { b.dataset.fit = ''; e.dataset.fit = ''; }
  p.append(b, e);
  return p;
};
const labelEn = (bg, en) => [bg + ' ', el('span', 'en', '/ ' + en)];
const bullet = (n) => el('span', `bullet line-${n}`, String(n));

// ---------------------------------------------------------------- stop board

function hoursList(rows, hours) {
  const ol = el('ol', 'bs-hours');
  if (hours.rowH !== 13.7) ol.style.setProperty('--rowh', hours.rowH + 'pt');
  if (hours.colw !== 18.7) {
    ol.style.setProperty('--cols', String(hours.cols));
    ol.style.setProperty('--colw', hours.colw + 'pt');
    ol.style.setProperty('--minpad', Math.max(1, Math.min(4.6, hours.colw - 10.5)).toFixed(2) + 'pt');
  }
  for (const r of rows) ol.append(el('li', null, el('b', null, r.label), ...r.mins.map((m) => el('span', null, m))));
  return ol;
}

function dayColumn(col, hours) {
  const day = el('div', 'bs-day' + (col.chosen ? ' chosen' : '') + (col.count ? '' : ' none'));
  day.dataset.dayType = col.dayType;
  if (col.date) day.dataset.date = col.date;
  day.append(el('h2', null, ...labelEn(col.label.bg, col.label.en)));
  const fl = el('div', 'bs-fl',
    el('i', 'clock'),
    bgEn('lbl', 'Първи / Последен курс', 'First / Last service'),
    el('p', 'times', col.times ?? '–'),
    el('span', 'bs-date' + (col.chosen ? ' chosen' : ''), col.dateLabel ?? 'няма дата'));
  day.append(fl, hoursList(col.rows, hours));
  if (!col.count) {
    const t = emptyColumnText(col.date);
    day.append(el('p', 'bs-none', el('span', 'bg', t.bg), el('span', 'en', t.en)));
  }
  return day;
}

function stripItem(it) {
  const li = el('li', it.state + (it.transfers.length ? ' has-transfer' : '') + (it.gap ? ' gap' : ''));
  if (it.offset !== null) li.append(el('span', 'offset', it.offset));
  if (it.transfers.length) {
    li.style.setProperty('--tw', 11 + 9 * it.transfers.length + 'pt');
    li.append(el('span', 'transfer', el('i', 'metro-logo'), ...it.transfers.map(bullet)));
  }
  const name = el('span', 'stop-name', it.name);
  name.dataset.fit = '';
  li.append(name);
  if (it.nameEn) {
    const en = el('span', 'stop-en', it.nameEn);
    en.dataset.fit = '';
    li.append(en);
  }
  return li;
}

function routeStripEl(strip) {
  const box = el('div', 'route-strip' + (strip.hideEn ? ' no-en' : ''));
  box.style.setProperty('--rows', String(strip.rows));
  box.style.setProperty('--row', strip.row + 'pt');
  strip.cols.forEach((col, j) => {
    if (!col.length) return;
    if (j > 0) box.append(el('div', 'route-turn' + (strip.turns[j - 1]?.past ? ' past' : '')));
    box.append(el('ol', 'route-col', ...col.map(stripItem)));
  });
  return box;
}

/** Surface stop board, template (a), or the night template (b). */
export function stopBoardEl(b) {
  const sec = el('section', `board board-stop r810${b.night ? ' night' : ''}${b.letter ? '' : ' no-letter'}`);
  sec.id = b.id;
  sec.lang = 'bg';
  const name = el('h1', 'name', el('span', 'bg', b.stop.name), el('span', 'en', b.stop.nameEn));
  for (const s of name.children) s.dataset.fit = '';
  sec.append(
    el('div', `bs-band ${b.night ? 'night' : b.mode}${b.excursion ? ' excursion' : ''}`, b.letter ? el('span', 'stop-letter', b.letter) : null, name),
    el('p', 'bs-labels', el('span', null, ...labelEn('Линия', 'Line')), el('span', 'towards', ...labelEn('направление', 'towards'))),
    el('div', `bs-line ${b.mode}${b.night ? ' night' : ''}${b.excursion ? ' excursion' : ''}`,
      el('i', 'mode'), el('b', 'route-no', b.route.short), el('i', 'arrow'), bgEn('dest', b.dest.bg, b.dest.en, true)),
    el('div', 'bs-days', ...b.columns.map((c) => dayColumn(c, b.hours))),
  );
  if (b.night) sec.append(el('p', 'bs-control', el('span', 'bg', 'Линия с постоянен', el('br'), 'контрол'), el('span', 'en', 'On-board ticket inspection')));
  if (b.strip) {
    sec.append(el('h2', 'bs-route-title', ...labelEn('Маршрут от тази спирка', 'Route from this stop')), routeStripEl(b.strip));
  }
  return sec;
}

// ---------------------------------------------------------------- metro board

function terminusEl(line, rows3) {
  return el('div', 'bm-terminus' + (rows3 ? ' rows-3' : ''),
    el('span', 'bg', 'Последна станция за ', el('i', 'metro-logo'), el('span', 'bullet', String(line))),
    el('span', 'bg', 'Моля, не се качвайте!'),
    el('span', 'en', 'All ', el('i', 'metro-logo'), el('span', 'bullet', String(line)), ' trains terminate here.'),
    el('span', 'en', 'Please do not board these trains!'));
}

function metroCell(col, cell, section) {
  const box = el('div', `line-${col.line}`);
  if (cell.terminus) {
    box.append(el('div', 'bm-fl'), terminusEl(col.line, section.periods === 3));
    return box;
  }
  if (cell.none) {
    const t = emptyColumnText(section.date);
    box.append(el('div', 'bm-fl'), el('div', 'bm-terminus bm-none' + (section.periods === 3 ? ' rows-3' : ''),
      el('span', 'bg', t.bg), el('span', 'en', t.en)));
    return box;
  }
  box.append(
    el('div', 'bm-fl', el('i', 'clock'), bgEn('lbl', 'Първи / Последен влак', 'First / Last train'), el('p', 'times', cell.times)),
    el('div', 'bm-table', ...cell.rows.map((r) => el('div', 'bm-row',
      bgEn('period', r.bg, r.en), el('span', 'range', r.range), el('span', 'headway', r.headway), bgEn('unit', 'минути', 'minutes')))));
  return box;
}

/**
 * Cell of the variant with the times: the hour rows of the departures, laid
 * out like the minutes of the stop board. A terminating or empty column keeps
 * its message box, as high as the hour rows of the other column.
 */
function metroTimesCell(col, cell, section, g, variant) {
  const box = el('div', `line-${col.line}`);
  const hourly = variant === 'hourly';
  if (cell.terminus || cell.none) {
    const t = cell.none ? emptyColumnText(section.date) : null;
    const msg = cell.terminus ? terminusEl(col.line, false)
      : el('div', 'bm-terminus bm-none', el('span', 'bg', t.bg), el('span', 'en', t.en));
    // next to a column with hours the box is as high as its rows; otherwise it keeps its own height
    const units = variant === 'mixed' ? section.mixedUnits : section.hours ? section.hours[1] - section.hours[0] + 1 : 0;
    if (section.hours) msg.style.height = (units * g.rowH).toFixed(2) + 'pt';
    if (hourly) box.append(el('div', 'bm-fl'));
    box.append(msg);
    return box;
  }
  if (hourly) box.append(el('div', 'bm-fl', el('i', 'clock'), bgEn('lbl', 'Първи / Последен влак', 'First / Last train'), el('p', 'times', cell.times)));
  const ol = el('ol', 'bm-hours');
  for (const r of variant === 'mixed' ? cell.mixed : cell.hours) {
    if (r.kind === 'span') {
      // a run of steady hours: the hour range and the interval in whole minutes
      ol.append(el('li', 'span', el('b'), el('span', 'range', r.range),
        bgEn('every', 'на всеки', 'every'), el('span', 'headway', String(r.interval)), bgEn('unit', 'минути', 'minutes')));
    } else {
      ol.append(el('li', null, el('b', null, r.label), ...r.mins.map((m) => el('span', null, m))));
    }
  }
  box.append(ol);
  return box;
}

/**
 * The variants of the metro board: the intervals of the design files and the
 * three options of the trial with the departure times (Gergin Borisov's
 * answer 13 of 1 December 2026), with the id field and the geometry of each.
 */
export const METRO_VARIANT_KEYS = {
  intervals: { id: 'id', geometry: null },
  times: { id: 'timesId', geometry: 'geometry' },     // option A
  hourly: { id: 'hourlyId', geometry: 'hourly' },     // option B
  mixed: { id: 'mixedId', geometry: 'mixedGeometry' }, // option C
};

/**
 * Metro timetable board, type (c). `station` gives the destination of a
 * terminating column. `variant` is a key of METRO_VARIANT_KEYS: 'intervals'
 * (headways by period, the board of the design files), or one of the options
 * of the trial with the departure times, 'times' (A), 'hourly' (B) and
 * 'mixed' (C). `only` limits the board to one day section (k of b.sections);
 * option B uses it for its two sheets, whose ids end in the day type.
 */
export function metroBoardEl(b, station, variant = 'intervals', only = null) {
  const v = METRO_VARIANT_KEYS[variant] ?? METRO_VARIANT_KEYS.intervals;
  const times = variant !== 'intervals';
  const sec = el('section', 'board board-metro' + (b.single ? ' single' : '') + (times ? ` times ${variant}` : '') +
    (only !== null ? ' one-day' : ''));
  sec.id = b[v.id] + (only !== null ? '-' + b.sections[only].dayType : '');
  sec.dataset.variant = variant;
  if (times) {
    const g = b[v.geometry];
    sec.style.setProperty('--rowh', g.rowH + 'pt');
    sec.style.setProperty('--cols', String(g.cols));
    sec.style.setProperty('--colw', g.colw + 'pt');
  }
  sec.lang = 'bg';
  sec.append(el('header', 'bm-head', el('i', 'timetable-icon'), el('h1', null, el('span', 'bg', 'Разписание'), el('span', 'en', 'Timetable'))));
  const body = el('div', 'bm-body');
  body.append(el('div', 'bm-dirs', ...b.columns.map((c) => {
    const dest = c.terminus ? { bg: station.name, en: station.nameEn } : c.dest;
    return el('div', `line-${c.line}`,
      el('p', 'bm-labels', el('span', null, ...labelEn('Линия', 'Line')), el('span', 'towards', ...labelEn('направление', 'towards'))),
      el('div', 'bm-line', el('i', 'metro-logo'), el('span', 'bullet', String(c.line)), el('i', 'arrow'), bgEn('dest', dest.bg, dest.en, true)));
  })));
  b.sections.forEach((s, k) => {
    if (only !== null && k !== only) return;
    body.append(
      el('h2', 'bm-day' + (k ? ' weekend' : '') + (s.chosen ? ' chosen' : ''), ...labelEn(s.label.bg, s.label.en),
        el('span', 'bm-date' + (s.chosen ? ' chosen' : ''), s.dateLabel ?? 'няма дата')),
      el('div', 'bm-grid', ...b.columns.map((c, j) => (times ? metroTimesCell(c, s.cols[j], s, b[v.geometry], variant) : metroCell(c, s.cols[j], s)))));
  });
  sec.append(body);
  return sec;
}

/**
 * The sheets of a metro board in a variant: one element, or for option B
 * two when both day types do not fit on one sheet (b.hourly.split).
 */
export function metroBoardEls(b, station, variant = 'intervals') {
  if (variant === 'hourly' && b.hourly.split) return b.sections.map((_, k) => metroBoardEl(b, station, variant, k));
  return [metroBoardEl(b, station, variant)];
}

// ---------------------------------------------------------------- poster

/**
 * Poster „Градски транспорт от тук“, type (d). A station with no stops in the
 * council list shows only the schema (Gergin Borisov's answer of 1 December
 * 2026): no title, no mode icons and no table.
 */
export function posterEl(m) {
  const sec = el('section', 'board board-poster' + (m.rows.length ? '' : ' schema-only'));
  sec.id = 'poster';
  sec.lang = 'bg';
  const schema = el('img', 'bp-schema' + (m.schema.marked ? '' : ' generic'));
  schema.src = m.schema.src;
  schema.alt = '';
  if (!m.schema.marked) { schema.style.left = m.schema.left + 'pt'; schema.style.width = m.schema.width + 'pt'; }
  sec.append(schema);
  if (m.schema.end) {
    const end = el('img', 'bp-schema-end');
    end.src = m.schema.end;
    end.alt = '';
    sec.append(end);
  } else if (m.station) {
    // One line per station of a shared poster; each line shrinks to the box.
    const st = el('p', 'bp-station' + (m.station.parts.length > 1 ? ' two' : ''));
    for (const part of m.station.parts) {
      const b = el('span', 'bg', part);
      b.dataset.fit = '';
      st.append(b);
    }
    const en = el('span', 'en', m.station.nameEn);
    en.dataset.fit = '';
    st.append(en);
    if (m.future) st.append(el('span', 'future', 'бъдеща станция · future station'));
    sec.append(st);
  }
  if (!m.rows.length) return sec;
  const modes = el('div', 'bp-modes');
  [['tram', 0], ['trolleybus', 67.9], ['bus', 136]].forEach(([mode, left]) => {
    const img = el('img');
    img.src = `assets/icons/mode-${mode}.svg`;
    img.alt = '';
    img.style.left = left + 'pt';
    modes.append(img);
  });
  sec.append(modes,
    el('h1', 'bp-title', el('span', 'bg', 'Градски транспорт от тук'), el('span', 'en', 'Public transport from here')),
    el('div', 'bp-rule'));
  const table = el('div', 'bp-table');
  if (m.scale < 1) {
    // zoom also scales the offsets, so they are divided back to keep the table under the rule.
    table.style.zoom = String(m.scale);
    table.style.top = POSTER.tableTop / m.scale + 'pt';
    table.style.left = POSTER.tableLeft / m.scale + 'pt';
  }
  table.append(el('div', 'bp-head',
    el('div', 'c-stop', 'Спирка', el('span', 'en', 'Stop')),
    el('div', 'c-exit', 'Изход', el('span', 'en', 'Exit')),
    el('div', 'c-lines', 'Линии с направление', el('span', 'en', 'Lines towards'))));
  for (const r of m.rows) {
    const row = el('div', 'bp-row');
    row.style.height = r.height + 'pt';
    const name = bgEn('stop-name', r.name, r.nameEn, true);
    row.append(el('span', 'stop-letter', r.letter), el('span', 'code', r.code), name);
    r.exits.forEach((x, j) => {
      const e = el('span', r.cond?.includes(x) ? 'exit cond' : 'exit', String(x));
      if (r.cond?.includes(x)) e.title = 'Условен номер: Уикипедия не го потвърждава';
      if (j) e.style.left = 200.2 + j * 24.3 + 'pt';
      row.append(e);
    });
    const lines = el('div', 'lines');
    lines.style.height = r.height + 'pt';
    for (const it of r.items) {
      // The last item on a line may use the free slot to its right for a long name.
      const last = !r.items.some((o) => o.top === it.top && o.left > it.left);
      const item = el('div', `bp-item ${it.mode}${it.night ? ' night' : ''}${it.excursion ? ' excursion' : ''}${last ? ' last' : ''}`,
        el('i', 'mode'), el('b', 'route-no', it.short), bgEn('dest', it.dest.bg, it.dest.en, true));
      item.style.left = it.left + 'pt';
      item.style.top = it.top + 'pt';
      lines.append(item);
    }
    if (!r.items.length) {
      lines.append(el('p', 'bp-none', el('span', 'bg', 'Не се движи в избрания ден'), el('span', 'en', 'No service on the selected day')));
    }
    row.append(lines);
    table.append(row);
  }
  sec.append(table);
  return sec;
}

// ---------------------------------------------------------------- text fitting

/**
 * Shrinks text that is wider than its box. Every element with data-fit is a
 * block of definite width; its text is wrapped in an inline-block span.fit-in
 * that gets `zoom` = box width / text width when the text is wider. The ratio
 * does not depend on a zoom set on an ancestor (the panel preview).
 */
export function fitText(root) {
  for (const box of root.querySelectorAll('[data-fit]')) {
    let inner = box.firstElementChild?.classList.contains('fit-in') ? box.firstElementChild : null;
    if (!inner) {
      inner = el('span', 'fit-in');
      inner.append(...box.childNodes);
      box.append(inner);
    }
    inner.style.zoom = '';
    const avail = box.clientWidth;
    const need = inner.offsetWidth;
    if (avail > 0 && need > avail) inner.style.zoom = String(Math.floor(avail / need * 1000) / 1000);
  }
}

/** Waits for the board fonts, so that fitText measures the final glyphs. */
export async function fontsReady() {
  if (!document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load('400 12pt "Sofia Sans"', 'Аа'),
      document.fonts.load('700 12pt "Sofia Sans"', 'Аа'),
      document.fonts.load('900 12pt "Lato"', '0'),
    ]);
    await document.fonts.ready;
  } catch { /* fall back to whatever font is there */ }
}
