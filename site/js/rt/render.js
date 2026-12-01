// DOM for the dynamic view: the live departure board of a surface stop, the
// metro platform screens (type f) and the notice cards (type e). Screens and
// cards use the markup and classes of docs/boards-demo.html and boards.css;
// they are A4 landscape (826 × 544 pt) and are scaled to the panel with CSS
// zoom. Every text from a feed goes in through textContent.

const SCREEN_W = 826 * 4 / 3; // px
const SCREEN_H = 544 * 4 / 3;
const MODE_CLASS = { bus: 'bus', tram: 'tram', trolley: 'trolleybus' };

/** Element helper: h('p.dest.small', {lang: 'bg'}, child, 'text', …). */
export function h(sel, attrs, ...children) {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'style') for (const [p, x] of Object.entries(v)) e.style.setProperty(p, x);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}

/** Scales an A4 screen or card to the width of `host`: a wrapper with CSS zoom. */
export function fit(board, host) {
  const wrap = h('div.rt-fit', board);
  const apply = () => {
    const w = host.clientWidth || 440;
    const k = Math.min(1, w / SCREEN_W);
    wrap.style.setProperty('--k', k.toFixed(4));
    wrap.style.width = `${SCREEN_W * k}px`;
    wrap.style.height = `${SCREEN_H * k}px`;
  };
  apply();
  requestAnimationFrame(apply);
  return wrap;
}

/** Age of a feed in words: „преди 12 s“, „преди 3 мин“, „преди 2 ч“. */
export function ageText(ageS) {
  if (ageS === null || ageS === undefined) return '—';
  if (ageS < 90) return `преди ${ageS} s`;
  if (ageS < 5400) return `преди ${Math.round(ageS / 60)} мин`;
  if (ageS < 172800) return `преди ${Math.round(ageS / 3600)} ч`;
  return `преди ${Math.round(ageS / 86400)} дни`;
}

const fmtHm = new Intl.DateTimeFormat('bg-BG', { timeZone: 'Europe/Sofia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDayHm = new Intl.DateTimeFormat('bg-BG', { timeZone: 'Europe/Sofia', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const hm = (s) => fmtHm.format(new Date(s * 1000));
export const dayHm = (s) => fmtDayHm.format(new Date(s * 1000)).replace(' г.', '');

/** Colour class of a line besides its mode: night lines black, excursion lines dark green (answer 12). */
const kindClass = (night, excursion) => (night ? '.night' : excursion ? '.excursion' : '');
function modeIcon(type, night, size, excursion = false) {
  return h(`i.mode.${MODE_CLASS[type] ?? 'bus'}${kindClass(night, excursion)}`, size ? { style: { '--size': size } } : null);
}
function routeNo(r) {
  return h(`b.route-no.${MODE_CLASS[r.type] ?? 'bus'}${kindClass(r.night, r.excursion)}`, r.short);
}

// ---------------------------------------------------------------- departures

/**
 * The live departure board of a surface stop.
 * stop {name, nameEn, code}; rows from surface.js mergeDepartures;
 * refS the reference instant; note: a line under the rows (data source);
 * first: rows from surface.js firstDepartures, shown with their clock time
 * when `rows` is empty (nothing leaves within the hour).
 */
export function departureBoard({ stop, rows, refS, note, frozen, first = [] }) {
  const sched = h('i.clock', { title: 'по разписание', 'aria-label': 'по разписание' });
  const line = (r) => [h('div.rt-line', modeIcon(r.route.type, r.route.night, undefined, r.route.excursion), routeNo(r.route)),
    h('p.rt-dest', h('span.bg', r.head.bg), h('span.en', r.head.en))];
  let list;
  if (rows.length) {
    list = rows.map((r) => h(`div.rt-row${r.source === 'live' ? '.live' : '.sched'}`, line(r),
      h('p.rt-min',
        r.source === 'live' ? h('i.rt-live', { title: 'по данни в реално време', 'aria-label': 'в реално време' }) : sched.cloneNode(),
        r.minutes < 1 ? h('span.num.now', 'сега') : h('span.num', String(r.minutes)),
        h('span.unit', r.minutes < 1 ? 'now' : 'мин/min'))));
  } else {
    list = [h('p.rt-empty', h('span.bg', 'Няма заминавания в следващия час.'), h('span.en', 'No departures in the next hour.'))];
    if (first.length) {
      list.push(h('p.rt-first', h('span.bg', 'Първи курсове по разписание'), h('span.en', 'First scheduled departures')));
      const today = dayOf(refS);
      for (const r of first) {
        const d = dayOf(r.time);
        const unit = d === today ? 'ч/h' : d === dayOf(refS + 86400) ? 'утре/tomorrow' : d.slice(0, 5);
        list.push(h('div.rt-row.sched.first', line(r),
          h('p.rt-min', sched.cloneNode(), h('span.num.hm', hm(r.time)), h('span.unit', unit))));
      }
    }
  }
  return h('section.board.rt-board.r810', { lang: 'bg' },
    h('header.rt-head',
      h('p.rt-stop', h('span.bg', stop.name), h('span.en', stop.nameEn)),
      h('p.rt-code', h('span', 'код'), h('b.num', stop.code)),
      h('p.rt-clock', { title: frozen ? 'Моментът на записа на емисията' : 'Текущ час' }, h('span.num', hm(refS)))),
    h('div.rt-rows', list),
    h('footer.rt-legend',
      h('span', h('i.rt-live'), ' в реално време / live'),
      h('span', h('i.clock'), ' по разписание / scheduled'),
      note ? h('span.rt-note', note) : null));
}

const fmtDay = new Intl.DateTimeFormat('bg-BG', { timeZone: 'Europe/Sofia', day: '2-digit', month: '2-digit', year: 'numeric' });
/** The Sofia calendar day of an instant as „dd.mm.yyyy“. */
function dayOf(s) {
  return fmtDay.format(new Date(s * 1000)).replace(' г.', '');
}

// ---------------------------------------------------------------- metro screens

function marks(line) {
  return [h('i.metro-logo'), h(`span.bullet.line-${line.line}`, String(line.line))];
}
function dest(bg, en) {
  return h('p.dest', h('span.bg', bg), h('span.en', en));
}
function headway(minutes) {
  return h('p.headway', h('span.num', String(minutes)), h('span.unit', 'мин/min'));
}

/** One row of a split screen, or the content of a single screen, for a line's state. */
function linePanel(l, layout) {
  const big = layout === 'single';
  if (l.state === 'none') {
    return h('div.panel.dark', big
      ? h('div.big', h('div.marks', marks(l)), dest('Няма повече влакове', 'No further trains'))
      : h('div.row', marks(l), dest('Няма повече влакове', 'No further trains')));
  }
  if (l.state === 'arriving') {
    return h('div.panel.light', big
      ? h('div.big.incoming', h('div.marks', marks(l)), dest('Пристигащ влак', 'Train incoming'))
      : h('div.row', marks(l), dest('Пристигащ влак', 'Train incoming')));
  }
  if (l.shortTurn) {
    // The originals' short-turn names are short; a longer one is set smaller so the minutes stay on the screen.
    const long = !big && l.destination.bg.length > 14;
    const d = h(`p.dest.small${long ? '.rt-long-name' : ''}`, h('span.bg', `до ${l.destination.bg}`), h('span.en', 'trains terminate at'), h('span.en', l.destination.en));
    return h('div.panel.hazard-left', big
      ? h('div.big', h('div.marks', marks(l)), headway(l.minutes), d)
      : h('div.row', marks(l), d, headway(l.minutes)));
  }
  return h('div.panel', big
    ? h('div.big', h('div.marks', marks(l)), headway(l.minutes), dest(l.destination.bg, l.destination.en))
    : h('div.row', marks(l), dest(l.destination.bg, l.destination.en), headway(l.minutes)));
}

/** A platform screen for a model from metro-screens.js screenModels. ticker: {bg, en} or null. */
export function metroScreen(model, ticker) {
  const parts = [];
  if (model.layout === 'message' || model.layout === 'expired' || model.layout === 'notstarted') {
    const l = model.lines[0];
    const from = model.from ? `${model.from.slice(6, 8)}.${model.from.slice(4, 6)}.${model.from.slice(0, 4)}` : '';
    const text = model.layout === 'expired'
      ? [h('span.bg', 'Разписанието е изтекло.'), h('span.bg', 'Няма актуални данни.'),
        h('span.en', 'The timetable has expired.'), h('span.en', 'No current data is available.')]
      : model.layout === 'notstarted'
      ? [h('span.bg', `Разписанието е валидно от ${from} г.`), h('span.bg', 'Няма актуални данни.'),
        h('span.en', `The timetable is valid from ${from}.`), h('span.en', 'No current data is available.')]
      : [h('span.bg', 'Не се очакват повече влакове.'), h('span.bg', 'Моля, напуснете станцията!'),
        h('span.en', 'No further trains.'), h('span.en', 'Please leave the station!')];
    parts.push(h(`div.band.line-${l.line}`), h('div.panel', h('div.message',
      h('div.marks', model.lines.flatMap((x, i) => (i === 0 ? marks(x) : [h(`span.bullet.line-${x.line}`, String(x.line))]))),
      ...text)));
  } else {
    for (const l of model.lines) parts.push(h(`div.band.line-${l.line}`), linePanel(l, model.layout));
  }
  if (ticker) parts.push(h('p.ticker', h('span', `${ticker.bg} ${ticker.en}`)));
  return h('section.board.screen.r810', { lang: 'bg', 'data-screen': model.key }, parts);
}

// ---------------------------------------------------------------- notice cards

const CARD_HEAD = {
  bg: ['Столична община', 'Център за градска мобилност'],
  en: ['Sofia Municipality', 'Sofia Urban Mobility Center'],
};

/** The lines row of a card: a mode circle (or the metro logo) before each mode's numbers. */
function cardLines(lines) {
  const out = [];
  for (const type of ['metro', 'tram', 'trolley', 'bus']) {
    for (const night of [false, true]) {
      const ls = lines.filter((l) => l.type === type && l.night === night);
      if (!ls.length) continue;
      if (type === 'metro') out.push(h('i.metro-logo'), ...ls.map((l) => h(`span.bullet.line-${l.metro}`, String(l.metro))));
      else out.push(modeIcon(type, night), ...ls.map(routeNo));
    }
  }
  return out;
}

/**
 * A notice card for a model from alerts.js alertCardModel. Text longer than
 * the card holds is cut on the card (class rt-long) and given in full in the
 * <details> that the caller places below it (cardDetails).
 */
export function noticeCard(m) {
  const text = [m.header, ...m.paragraphs].filter(Boolean);
  // More than two line numbers do not fit at the size of the originals: the
  // numbers are set smaller (rt-many), and from eight on they take two rows,
  // which leaves less room for text (rt-crowd).
  const long = text.join(' ').length > 80 || m.lines.length > 2;
  const many = m.lines.length > 2;
  const crowd = m.lines.length > 7;
  const head = CARD_HEAD[m.lang];
  const cls = `section.board.card.${m.kind}.r810${long ? '.rt-long' : ''}${many ? '.rt-many' : ''}${crowd ? '.rt-crowd' : ''}`;
  return h(cls, { lang: m.lang },
    h(`div.stripe${m.kind === 'alert' ? '.hazard' : ''}`),
    h('header.card-head', h('span', h('i.arms'), head[0]), h('span', h('i.cgm'), head[1])),
    h('div.card-body',
      m.lines.length ? h('div.card-lines', cardLines(m.lines)) : null,
      h('h2', m.title),
      h('div.card-text',
        m.period ? h('p', m.period) : null,
        m.header ? h('p', h('b', m.header)) : null,
        m.paragraphs.map((p) => h('p', p)))));
}

/** The full text of a card and what the feed lacks, for under the card. */
export function cardDetails(m) {
  const en = m.lang === 'en';
  const facts = [];
  if (m.cause) facts.push(h('li', `${en ? 'Cause' : 'Причина'}: ${m.cause}`));
  if (m.stops.length) facts.push(h('li', `${en ? 'Stops' : 'Спирки'}: ${m.stops.join(', ')}`));
  if (!m.current) facts.push(h('li', en ? 'Not yet in force.' : 'Още не е в сила.'));
  if (m.fallback) facts.push(h('li', en ? 'The feed has no English text; the text in another language is shown.' : 'Емисията няма текст на български; показан е текстът на друг език.'));
  if (!m.header) facts.push(h('li.muted', en ? 'The feed gives no header; the title is the name of the effect.' : 'Емисията не дава заглавие; заглавието е името на последствието.'));
  return h('details.rt-details',
    h('summary', en ? 'Full text and source' : 'Пълен текст и източник'),
    m.header ? h('p', h('b', m.header)) : null,
    m.paragraphs.map((p) => h('p', p)),
    facts.length ? h('ul', facts) : null,
    m.url ? h('p', h('a', { href: m.url, target: '_blank', rel: 'noopener' }, m.url)) : null);
}
