// Tests of the editor's model (site/js/editor-model.js) against the real files
// in site/data/ and pipeline/overrides.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalize, groupList, exitList, groupRows, edit, addStop, candidates, parseExits, validate, serialize,
} from '../site/js/editor-model.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const ed = json('site/data/editor.json');
const connect = json('site/data/connect.json');
const core = json('site/data/core.json');
const HK = 'M204St';   // Хан Кубрат: A 2662, B 2661, C 2477; exits 1 to 4
const fresh = () => normalize(ed.overrides);

test('the saved text of the current file is the file itself', () => {
  const text = readFileSync(join(root, 'pipeline/overrides.json'), 'utf8');
  assert.equal(serialize(normalize(JSON.parse(text))), text);
  assert.deepEqual(normalize(ed.overrides), normalize(JSON.parse(text)));
});

test('another format is refused', () => {
  assert.throws(() => normalize({ format: 2 }));
  assert.throws(() => normalize(null));
});

test('groups and exits', () => {
  const gs = groupList(ed);
  assert.equal(gs.length, Object.keys(ed.groups).length);
  assert.ok(gs.some((g) => g.id === HK));
  assert.deepEqual(exitList(connect, HK).map((e) => e.num), [1, 2, 3, 4]);
});

test('rows of a group without corrections', () => {
  const rows = groupRows(ed, connect, core, fresh(), HK);
  assert.deepEqual(rows.map((r) => [r.cur.letter, r.code, r.cur.exits]),
    [['A', '2662', [3]], ['B', '2661', [4]], ['C', '2477', [4]]]);
  assert.ok(rows.every((r) => !r.added && !r.removed));
});

test('an edit equal to the value without a correction leaves no trace', () => {
  const ov = fresh();
  const before = serialize(ov);
  edit(ed, connect, core, ov, HK, '2662', 'letter', 'D');
  edit(ed, connect, core, ov, HK, '2662', 'exits', [3, 1]);
  assert.deepEqual(ov.stations[HK].stops['2662'], { letter: 'D', exits: [3, 1] });
  edit(ed, connect, core, ov, HK, '2662', 'letter', 'A');
  edit(ed, connect, core, ov, HK, '2662', 'exits', [3]);
  assert.equal(serialize(ov), before);
  edit(ed, connect, core, ov, HK, '2662', 'exits', [1]);
  edit(ed, connect, core, ov, HK, '2662', 'exits', null);
  assert.equal(serialize(ov), before);
});

test('names and notes', () => {
  const ov = fresh();
  const base = groupRows(ed, connect, core, ov, HK)[0].base;
  edit(ed, connect, core, ov, HK, '2662', 'nameEn', 'Khan Kubrat metro station 01');
  edit(ed, connect, core, ov, HK, '2662', 'note', 'проба');
  assert.deepEqual(ov.names['2662'], { nameEn: 'Khan Kubrat metro station 01', note: 'проба' });
  assert.equal(groupRows(ed, connect, core, ov, HK)[0].cur.nameEn, 'Khan Kubrat metro station 01');
  // the note goes with the last corrected name
  edit(ed, connect, core, ov, HK, '2662', 'nameEn', base.nameEn);
  assert.equal(ov.names['2662'], undefined);
  // a note without a corrected name is not kept
  edit(ed, connect, core, ov, HK, '2662', 'note', 'сама');
  assert.equal(ov.names['2662'], undefined);
});

test('remove and add', () => {
  const ov = fresh();
  edit(ed, connect, core, ov, HK, '2477', 'letter', 'Z');
  edit(ed, connect, core, ov, HK, '2477', 'remove', true);
  assert.deepEqual(ov.stations[HK].stops['2477'], { remove: true });
  assert.ok(groupRows(ed, connect, core, ov, HK).find((r) => r.code === '2477').removed);
  // a removed council stop can be added back
  assert.ok(candidates(ed, connect, core, ov, HK).some((c) => c.code === '2477'));
  addStop(ed, connect, core, ov, HK, '2477', '');
  assert.equal(ov.stations[HK], undefined);

  const cand = candidates(ed, connect, core, ov, HK);
  assert.ok(cand.length > 0 && cand.every((c, i) => i === 0 || cand[i - 1].distM <= c.distM));
  assert.ok(cand.every((c) => c.distM <= ed.maxMatchM && !['2662', '2661', '2477'].includes(c.code)));
  const code = cand[0].code;
  addStop(ed, connect, core, ov, HK, code, 'E');
  const row = groupRows(ed, connect, core, ov, HK).find((r) => r.code === code);
  assert.ok(row.added);
  assert.equal(row.cur.letter, 'E');
  assert.deepEqual(validate(ed, connect, core, ov), []);
  // an added stop keeps its letter field; without a letter it is an error
  edit(ed, connect, core, ov, HK, code, 'letter', '');
  assert.deepEqual(ov.stations[HK].stops[code], { letter: '' });
  assert.ok(validate(ed, connect, core, ov).some((p) => p.level === 'error' && p.code === code));
  edit(ed, connect, core, ov, HK, code, 'remove', true);
  assert.equal(ov.stations[HK], undefined);
});

test('an added stop starts from its names in GTFS, the English one too', () => {
  // core.json keeps the city's names of a renamed stop in gtfsName and gtfsNameEn
  const renamed = new Map(core.stops.filter((s) => s.gtfsNameEn && s.gtfsNameEn !== s.nameEn).map((s) => [s.code, s]));
  const ov = fresh();
  const gid = groupList(ed).map((g) => g.id).find((id) => candidates(ed, connect, core, ov, id).some((c) => renamed.has(c.code)));
  assert.ok(gid, 'no group has a renamed stop among its candidates');
  const code = candidates(ed, connect, core, ov, gid).find((c) => renamed.has(c.code)).code;
  addStop(ed, connect, core, ov, gid, code, 'Z');
  const row = groupRows(ed, connect, core, ov, gid).find((r) => r.code === code);
  const s = renamed.get(code);
  assert.deepEqual([row.base.name, row.base.nameEn], [s.gtfsName, s.gtfsNameEn]);
});

test('the checks of the pipeline', () => {
  const ov = fresh();
  assert.deepEqual(validate(ed, connect, core, ov), []);
  edit(ed, connect, core, ov, HK, '2662', 'exits', [9]);
  edit(ed, connect, core, ov, HK, '2661', 'letter', 'a');
  edit(ed, connect, core, ov, HK, '2477', 'letter', 'A');
  ov.stations.NOPE = { stops: { '2662': { letter: 'A' } } };
  ov.names['00000'] = { name: 'x' };
  const probs = validate(ed, connect, core, ov);
  const errs = probs.filter((p) => p.level === 'error').map((p) => p.code || p.gid);
  assert.deepEqual(errs.sort(), ['00000', '2661', '2662', 'NOPE'].sort());
  assert.ok(probs.some((p) => p.level === 'warn' && p.code === '2662' && p.gid === HK));
});

test('parsing the exits field', () => {
  assert.equal(parseExits(' '), null);
  assert.deepEqual(parseExits('3, 4;5 6'), [3, 4, 5, 6]);
  assert.throws(() => parseExits('3, х'));
});

test('the saved text has a fixed key order', () => {
  const ov = normalize({ format: 1, stations: { M7St: { stops: { '2': { exits: [1], letter: 'B' } } } },
                         names: { '9': { note: 'n', name: 'Б' }, '1': { nameEn: 'A' } } });
  assert.equal(serialize(ov),
    '{\n "format": 1,\n "names": {\n  "1": {\n   "nameEn": "A"\n  },\n  "9": {\n   "name": "Б",\n   "note": "n"\n  }\n },\n'
    + ' "stations": {\n  "M7St": {\n   "stops": {\n    "2": {\n     "letter": "B",\n     "exits": [\n      1\n     ]\n    }\n   }\n  }\n }\n}\n');
});
