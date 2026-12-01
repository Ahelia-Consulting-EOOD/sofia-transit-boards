// The model of the editor page (site/editor.html): the rows of a station group,
// the edits written into an overrides object in the format of
// pipeline/overrides.json, the checks the pipeline makes, and the text of the
// saved file. No DOM here, so the tests run it in Node.
//
// Inputs:
//   ed       site/data/editor.json: {maxMatchM, overrides, groups: {gid: {name,
//            stations, stops: [{code, stops, letter, digit, name, nameEn}], problems}}}.
//            The groups are the council list without the corrections.
//   connect  site/data/connect.json; a stop record carries the exits in force and,
//            when a correction replaced them, the computed ones in "auto".
//   core     site/data/core.json; the stops give the codes, GTFS names and positions.
//   ov       the overrides object being edited: {format: 1, names: {}, stations: {}}.
//
// The rules follow docs/architecture.md (format of pipeline/overrides.json) and
// pipeline/council.py: a letter is one Latin capital, a code added to a group
// needs a letter, `remove` takes a stop off the poster, `exits` replaces the
// computed exits and must name exits of the station (pipeline/connectivity.py).

export const LETTER = /^[A-Z]$/;
const NAME_FIELDS = ['name', 'nameEn'];

/** A deep copy of an overrides object with the three parts in place; throws on another format. */
export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== 1) {
    throw new Error('файлът не е във формат 1 на pipeline/overrides.json');
  }
  const ov = JSON.parse(JSON.stringify(raw));
  ov.names = ov.names || {};
  ov.stations = ov.stations || {};
  return ov;
}

/** The groups as [{id, name}], in Bulgarian alphabetical order. */
export function groupList(ed) {
  return Object.entries(ed.groups)
    .map(([id, g]) => ({ id, name: g.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'bg'));
}

/** The exits of a group as [{num, names, conditional}], by number. */
export function exitList(connect, gid) {
  const by = new Map();
  for (const e of connect.stations[gid]?.exits || []) {
    const x = by.get(e.num) || { num: e.num, names: [], conditional: false };
    if (!x.names.includes(e.name)) x.names.push(e.name);
    x.conditional = x.conditional || !!e.conditional;
    by.set(e.num, x);
  }
  return [...by.values()].sort((a, b) => a.num - b.num);
}

function stopsByCode(core) {
  const by = new Map();
  for (const s of core.stops) {
    if (s.station || !s.code) continue;
    if (!by.has(s.code)) by.set(s.code, []);
    by.get(s.code).push(s);
  }
  return by;
}

const codeIndex = new WeakMap();
function codes(core) {
  if (!codeIndex.has(core)) codeIndex.set(core, stopsByCode(core));
  return codeIndex.get(core);
}

/** The computed exits of a code in a group from connect.json, or null before a rebuild. */
function autoExits(connect, gid, ids) {
  for (const rec of connect.stations[gid]?.stops || []) {
    if (ids.includes(rec.stop)) return rec.auto || rec.exits;
  }
  return null;
}

/** The values a stop has without any correction. */
function baseOf(ed, connect, core, gid, code) {
  const row = ed.groups[gid]?.stops.find((x) => x.code === code);
  if (row) {
    return { code, ids: row.stops, digit: row.digit, added: false, letter: row.letter,
             name: row.name, nameEn: row.nameEn, exits: autoExits(connect, gid, row.stops) };
  }
  const cand = codes(core).get(code) || [];
  const s = cand[0];
  return { code, ids: cand.map((x) => x.id), digit: '', added: true, letter: '',
           name: s ? (s.gtfsName || s.name) : '', nameEn: s ? (s.gtfsNameEn || s.nameEn) : '',
           exits: autoExits(connect, gid, cand.map((x) => x.id)) };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The rows of a group: the council stops and the codes the corrections add. Each
 * row is {code, digit, added, removed, base: {letter, name, nameEn, exits},
 * cur: {letter, name, nameEn, exits, note}}. `cur.exits` is the correction or
 * the computed exits; `base.exits` is null for a stop that is not yet in connect.json.
 */
export function groupRows(ed, connect, core, ov, gid) {
  const list = ed.groups[gid].stops.map((x) => x.code);
  for (const code of Object.keys(ov.stations[gid]?.stops || {})) {
    if (!list.includes(code)) list.push(code);
  }
  const rows = list.map((code) => {
    const b = baseOf(ed, connect, core, gid, code);
    const st = ov.stations[gid]?.stops?.[code] || {};
    const n = ov.names[code] || {};
    return {
      code, digit: b.digit, added: b.added, removed: !!st.remove,
      base: { letter: b.letter, name: b.name, nameEn: b.nameEn, exits: b.exits },
      cur: { letter: st.letter ?? b.letter, name: n.name ?? b.name, nameEn: n.nameEn ?? b.nameEn,
             exits: st.exits ?? b.exits, note: n.note ?? '' },
    };
  });
  return rows.sort((a, b) => (a.cur.letter || '~').localeCompare(b.cur.letter || '~') || a.code.localeCompare(b.code));
}

function stationStop(ov, gid, code) {
  const g = (ov.stations[gid] = ov.stations[gid] || { stops: {} });
  g.stops = g.stops || {};
  return (g.stops[code] = g.stops[code] || {});
}

function tidy(ov) {
  for (const [gid, g] of Object.entries(ov.stations)) {
    for (const [code, st] of Object.entries(g.stops || {})) {
      if (!Object.keys(st).length) delete g.stops[code];
    }
    if (!Object.keys(g.stops || {}).length) delete ov.stations[gid];
  }
  for (const [code, n] of Object.entries(ov.names)) {
    if (!NAME_FIELDS.some((f) => f in n)) delete ov.names[code];
  }
}

/**
 * Writes one edit into `ov`, keeping only what differs from the values without
 * a correction. field is 'letter', 'exits' (an array of numbers, or null for
 * the computed exits), 'name', 'nameEn', 'note' or 'remove' (true or false).
 * A note is kept only while the name or the English name is corrected.
 */
export function edit(ed, connect, core, ov, gid, code, field, value) {
  const b = baseOf(ed, connect, core, gid, code);
  if (field === 'letter') {
    const st = stationStop(ov, gid, code);
    if (b.added) st.letter = value || '';          // an added stop always carries its letter
    else if (!value || value === b.letter) delete st.letter;
    else st.letter = value;
  } else if (field === 'exits') {
    const st = stationStop(ov, gid, code);
    if (value == null || same(value, b.exits)) delete st.exits;
    else st.exits = [...value];
  } else if (field === 'remove') {
    if (b.added) {
      if (value) delete ov.stations[gid]?.stops?.[code];
    } else if (value) {
      stationStop(ov, gid, code);
      ov.stations[gid].stops[code] = { remove: true };
    } else {
      delete stationStop(ov, gid, code).remove;
    }
  } else if (NAME_FIELDS.includes(field)) {
    const n = (ov.names[code] = ov.names[code] || {});
    if (value === b[field] || value === '') delete n[field];
    else n[field] = value;
  } else if (field === 'note') {
    const n = (ov.names[code] = ov.names[code] || {});
    if (value) n.note = value;
    else delete n.note;
  } else {
    throw new Error('непознато поле ' + field);
  }
  tidy(ov);
}

/** Adds a code to a group with a letter; a council stop that was removed comes back. */
export function addStop(ed, connect, core, ov, gid, code, letter) {
  const b = baseOf(ed, connect, core, gid, code);
  if (!b.added) {
    edit(ed, connect, core, ov, gid, code, 'remove', false);
    if (letter) edit(ed, connect, core, ov, gid, code, 'letter', letter);
    return;
  }
  stationStop(ov, gid, code).letter = letter;
}

const toRad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const x = toRad(b.lon - a.lon) * Math.cos(toRad((a.lat + b.lat) / 2));
  const y = toRad(b.lat - a.lat);
  return 6371008.8 * Math.hypot(x, y);
}

/**
 * The codes that can be added to a group: stops in core.json within
 * ed.maxMatchM of a station of the group and not yet on the poster, as
 * [{code, name, distM}] by distance.
 */
export function candidates(ed, connect, core, ov, gid) {
  const sts = core.stations.filter((s) => ed.groups[gid].stations.includes(s.id));
  const taken = new Set(groupRows(ed, connect, core, ov, gid).filter((r) => !r.removed).map((r) => r.code));
  const out = [];
  for (const [code, list] of codes(core)) {
    if (taken.has(code)) continue;
    const d = Math.min(...list.flatMap((s) => sts.map((t) => distM(s, t))));
    if (d <= ed.maxMatchM) out.push({ code, name: list[0].gtfsName || list[0].name, distM: Math.round(d) });
  }
  return out.sort((a, b) => a.distM - b.distM || a.code.localeCompare(b.code));
}

/** Parses the text of an exits field: null when empty, else an array of whole numbers; throws on other text. */
export function parseExits(text) {
  const parts = String(text).split(/[\s,;]+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.map((p) => {
    if (!/^\d+$/.test(p)) throw new Error(`„${p}“ не е номер на изход`);
    return Number(p);
  });
}

/**
 * The problems of `ov` as [{gid, code, level, text}]. level 'error' marks what
 * would stop the pipeline; 'warn' marks a letter used twice in one group.
 */
export function validate(ed, connect, core, ov) {
  const out = [];
  const err = (gid, code, text) => out.push({ gid, code, level: 'error', text });
  for (const [gid, g] of Object.entries(ov.stations)) {
    if (!ed.groups[gid]) { err(gid, '', `непозната група ${gid}`); continue; }
    const nums = new Set(exitList(connect, gid).map((e) => e.num));
    for (const [code, st] of Object.entries(g.stops || {})) {
      if (!codes(core).has(code)) { err(gid, code, `кодът ${code} го няма в GTFS`); continue; }
      if (st.remove) continue;
      const added = !ed.groups[gid].stops.some((x) => x.code === code);
      if (added && !st.letter) err(gid, code, `добавената спирка ${code} няма буква`);
      if ('letter' in st && !LETTER.test(st.letter)) err(gid, code, `буквата „${st.letter}“ не е една главна латинска буква`);
      if ('exits' in st) {
        if (!Array.isArray(st.exits) || !st.exits.length) err(gid, code, 'списъкът на изходите е празен');
        const bad = (st.exits || []).filter((n) => !nums.has(n));
        if (bad.length) err(gid, code, `станцията няма изход ${bad.join(', ')}`);
      }
    }
  }
  for (const code of Object.keys(ov.names)) {
    if (!codes(core).has(code)) err('', code, `поправка на име за код ${code}, който го няма в GTFS`);
  }
  for (const gid of Object.keys(ed.groups)) {
    const seen = new Map();
    for (const r of groupRows(ed, connect, core, ov, gid)) {
      if (r.removed || !r.cur.letter) continue;
      if (seen.has(r.cur.letter)) {
        out.push({ gid, code: r.code, level: 'warn', text: `буквата ${r.cur.letter} е и на спирка ${seen.get(r.cur.letter)}` });
      } else seen.set(r.cur.letter, r.code);
    }
  }
  return out;
}

const ORDER = ['letter', 'exits', 'remove', 'name', 'nameEn', 'note'];
const byOrder = (a, b) => ORDER.indexOf(a) - ORDER.indexOf(b);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// JSON with one-space indent, as Python's json.dump(indent=1, ensure_ascii=False)
// writes it. Objects are [key, value] lists, because a JavaScript object puts keys
// that look like whole numbers (codes such as "2662") before the others.
function dump(v, pad = '') {
  const inner = pad + ' ';
  if (v && v.entries === true) {
    if (!v.list.length) return '{}';
    return '{\n' + v.list.map(([k, x]) => inner + JSON.stringify(k) + ': ' + dump(x, inner)).join(',\n') + '\n' + pad + '}';
  }
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return '[\n' + v.map((x) => inner + dump(x, inner)).join(',\n') + '\n' + pad + ']';
  }
  return JSON.stringify(v);
}
const obj = (o, order, fn = (x) => x) => ({ entries: true, list: Object.keys(o).sort(order).map((k) => [k, fn(o[k])]) });

/** The text of pipeline/overrides.json: keys in a fixed order, one-space indent, a final newline. */
export function serialize(ov) {
  const leaf = (x) => obj(x, byOrder);
  const group = (g) => ({ entries: true, list: [['stops', obj(g.stops || {}, byText, leaf)]] });
  return dump({
    entries: true,
    list: [['format', 1], ['names', obj(ov.names, byText, leaf)], ['stations', obj(ov.stations, byText, group)]],
  }) + '\n';
}
