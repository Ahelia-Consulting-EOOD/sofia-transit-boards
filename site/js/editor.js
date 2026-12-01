// The editor page (site/editor.html): shows the stops of one station group and
// writes the corrections into an overrides object, which the page saves as
// pipeline/overrides.json. The rules are in editor-model.js.

import { fetchJson } from './data.js';
import {
  normalize, groupList, exitList, groupRows, edit, addStop, candidates, parseExits, validate, serialize, LETTER,
} from './editor-model.js';

const $ = (id) => document.getElementById(id);
const read = fetchJson();
const [ed, connect, core] = await Promise.all([read('editor.json'), read('connect.json'), read('core.json')]);

let ov = normalize(ed.overrides);
let savedText = serialize(ov);
let gid = new URLSearchParams(location.search).get('station');
const groups = groupList(ed);
if (!ed.groups[gid]) gid = groups[0].id;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

const list = (xs) => (xs && xs.length ? xs.join(', ') : '');

function field(row, name, value, base, cls = '') {
  const inp = el('input', { type: 'text', value: value ?? '', class: cls, disabled: row.removed,
                            'aria-label': `${name} на спирка ${row.code}` });
  if (JSON.stringify(value) !== JSON.stringify(base) && !row.added) inp.classList.add('changed');
  return inp;
}

function apply(code, name, value) {
  edit(ed, connect, core, ov, gid, code, name, value);
  render();
}

function renderRows() {
  const body = $('rows');
  body.replaceChildren();
  for (const r of groupRows(ed, connect, core, ov, gid)) {
    const letter = field(r, 'буква', r.cur.letter, r.base.letter, 'letter');
    letter.maxLength = 1;
    if (r.added) letter.classList.add('changed');
    if (r.cur.letter && !LETTER.test(r.cur.letter)) letter.classList.add('bad');
    letter.addEventListener('change', () => apply(r.code, 'letter', letter.value.trim().toUpperCase()));

    const name = field(r, 'име', r.cur.name, r.base.name);
    name.addEventListener('change', () => apply(r.code, 'name', name.value.trim()));
    const nameEn = field(r, 'английско име', r.cur.nameEn, r.base.nameEn);
    nameEn.addEventListener('change', () => apply(r.code, 'nameEn', nameEn.value.trim()));
    const note = field(r, 'бележка', r.cur.note, r.cur.note);
    note.disabled = r.removed || (r.cur.name === r.base.name && r.cur.nameEn === r.base.nameEn);
    note.addEventListener('change', () => apply(r.code, 'note', note.value.trim()));

    const exits = field(r, 'изходи', list(r.cur.exits), list(r.base.exits));
    const hint = el('div', { class: 'hint' },
      r.base.exits ? `изчислени: ${list(r.base.exits)}` : 'изчисляват се при следващото изграждане');
    exits.addEventListener('change', () => {
      try {
        apply(r.code, 'exits', parseExits(exits.value));
      } catch (e) {
        exits.classList.add('bad');
        hint.textContent = e.message;
      }
    });

    const rm = el('input', { type: 'checkbox', checked: r.removed, 'aria-label': `махни спирка ${r.code}` });
    rm.addEventListener('change', () => apply(r.code, 'remove', rm.checked));

    const tr = el('tr', { class: [r.removed ? 'removed' : '', r.added ? 'added' : ''].join(' ').trim() },
      el('td', {}, letter),
      el('td', {}, r.code, r.digit ? el('div', { class: 'hint' }, `цифра ${r.digit}`) : null,
        r.added ? el('div', { class: 'hint' }, 'добавена') : null),
      el('td', {}, name), el('td', {}, nameEn), el('td', {}, note), el('td', {}, exits, hint), el('td', {}, rm));
    body.append(tr);
  }
}

function renderSide() {
  const g = ed.groups[gid];
  $('title').textContent = `Спирки при ${g.name}`;
  $('exits').replaceChildren(...exitList(connect, gid).map((e) =>
    el('li', {}, el('span', { class: e.conditional ? 'num cond' : 'num' }, String(e.num)), e.names.join('; '))));
  if (!$('exits').children.length) $('exits').append(el('li', {}, 'Станцията няма изходи в GTFS.'));
  $('council').replaceChildren(...g.problems.map((p) =>
    el('li', {}, `${p.letter || 'без буква'}, код ${p.code}: ${p.kind}. ${p.text}`)));
  if (!g.problems.length) $('council').append(el('li', {}, 'Няма такива редове.'));
  $('cand').replaceChildren(...candidates(ed, connect, core, ov, gid).map((c) =>
    el('option', { value: c.code }, `${c.code} ${c.name} (${c.distM} м)`)));
}

function renderState() {
  const probs = validate(ed, connect, core, ov);
  const errors = probs.filter((p) => p.level === 'error');
  const label = (p) => `${p.gid ? ed.groups[p.gid]?.name || p.gid : 'имена'}${p.code ? `, ${p.code}` : ''}: ${p.text}`;
  $('problems').replaceChildren(...probs.map((p) => el('li', { class: p.level }, label(p))));
  $('save').disabled = errors.length > 0;
  $('save').title = errors.length ? 'Файлът не се записва, докато има грешки.' : '';
  const dirty = serialize(ov) !== savedText;
  $('state').textContent = dirty ? 'Има незаписани поправки.' : 'Няма незаписани поправки.';
  $('state').classList.toggle('dirty', dirty);
}

function render() {
  renderRows();
  renderSide();
  renderState();
}

const sel = $('group');
sel.replaceChildren(...groups.map((g) => el('option', { value: g.id }, g.name)));
sel.value = gid;
sel.addEventListener('change', () => {
  gid = sel.value;
  history.replaceState(null, '', `?station=${encodeURIComponent(gid)}`);
  render();
});

$('add').addEventListener('click', () => {
  const code = $('cand').value;
  const letter = $('cand-letter').value.trim().toUpperCase();
  if (!code) return;
  addStop(ed, connect, core, ov, gid, code, letter);
  $('cand-letter').value = '';
  render();
});

$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const f = $('file').files[0];
  if (!f) return;
  try {
    ov = normalize(JSON.parse(await f.text()));
    savedText = serialize(ov);
    render();
  } catch (e) {
    alert(`Файлът не се чете: ${e.message}`);
  }
  $('file').value = '';
});

$('save').addEventListener('click', () => {
  const text = serialize(ov);
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: 'overrides.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  savedText = text;
  renderState();
});

addEventListener('beforeunload', (e) => {
  if (serialize(ov) !== savedText) e.preventDefault();
});

render();
