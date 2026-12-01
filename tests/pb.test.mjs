import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Reader, Writer, readFields, writeRawField, VARINT, FIXED64, LEN, FIXED32 } from '../site/js/pb.js';

const hex = (b) => Buffer.from(b).toString('hex');
const enc = (fn) => { const w = new Writer(); fn(w); return w.finish(); };

test('varint vectors from the protobuf encoding guide', () => {
  // field 1 = 150 -> 08 96 01 (protobuf.dev/programming-guides/encoding)
  assert.equal(hex(enc((w) => { w.tag(1, VARINT); w.varint(150); })), '089601');
  assert.equal(hex(enc((w) => w.varint(0))), '00');
  assert.equal(hex(enc((w) => w.varint(127))), '7f');
  assert.equal(hex(enc((w) => w.varint(128))), '8001');
  assert.equal(hex(enc((w) => w.varint(300))), 'ac02');
  assert.equal(hex(enc((w) => w.varint(2 ** 32))), '8080808010');
  // negative int32 is sign-extended to 10 bytes
  assert.equal(hex(enc((w) => w.varint(-1))), 'ffffffffffffffffff01');
  assert.equal(hex(enc((w) => w.varint(2n ** 64n - 1n))), 'ffffffffffffffffff01');
});

test('varint decoding of signed, unsigned and large values', () => {
  const values = [0, 1, 127, 128, 300, 2 ** 31 - 1, 2 ** 31, 2 ** 32, 1795984740, Number.MAX_SAFE_INTEGER];
  for (const v of values) {
    const r = new Reader(enc((w) => w.varint(v)));
    assert.equal(r.uint64(), v);
  }
  for (const v of [-1, -2, -300, -(2 ** 31)]) {
    const b = enc((w) => w.varint(v));
    assert.equal(new Reader(b).int32(), v);
    assert.equal(new Reader(b).int64(), v);
  }
  assert.equal(new Reader(enc((w) => w.varint(2n ** 63n))).uint64(), 2n ** 63n);
  assert.equal(new Reader(enc((w) => w.varint(-(2n ** 62n)))).int64(), -(2n ** 62n));
  assert.equal(new Reader(enc((w) => w.varint(2n ** 64n - 1n))).varintBig(), 2n ** 64n - 1n);
  assert.equal(new Reader(enc((w) => w.varint(1))).bool(), true);
  assert.equal(new Reader(enc((w) => w.varint(0))).bool(), false);
});

test('fixed-width and length-delimited values', () => {
  const b = enc((w) => {
    w.tag(1, FIXED32); w.float(42.68569564819336);
    w.tag(2, FIXED64); w.double(23.344280242919922);
    w.tag(3, FIXED32); w.fixed32(0xdeadbeef);
    w.tag(4, LEN); w.string('Сливница „M1“');
  });
  const r = new Reader(b);
  assert.deepEqual(r.tag(), { field: 1, wire: FIXED32 });
  assert.equal(r.float(), Math.fround(42.68569564819336));
  assert.deepEqual(r.tag(), { field: 2, wire: FIXED64 });
  assert.equal(r.double(), 23.344280242919922);
  r.tag();
  assert.equal(r.fixed32(), 0xdeadbeef);
  r.tag();
  assert.equal(r.string(), 'Сливница „M1“');
  assert.equal(r.tag(), null);
});

test('schema-less fields read and write back identically', () => {
  const b = enc((w) => {
    w.tag(1, VARINT); w.varint(-5);
    w.tag(2, LEN); w.string('x');
    w.tag(1000, FIXED64); w.double(1.5);
    w.tag(7, FIXED32); w.float(2.5);
  });
  const fields = readFields(b);
  assert.deepEqual(fields.map((f) => [f.field, f.wire]), [[1, 0], [2, 2], [1000, 1], [7, 5]]);
  const w = new Writer();
  for (const f of fields) writeRawField(w, f.field, f.wire, f.value);
  assert.equal(hex(w.finish()), hex(b));
});

test('malformed input is rejected', () => {
  assert.throws(() => new Reader(Uint8Array.from([0x80])).uint32(), /truncated/);
  assert.throws(() => readFields(Uint8Array.from([0x0a, 0x05, 0x01])), /truncated/);
  assert.throws(() => readFields(Uint8Array.from([0x0b])), /wire type 3/);
  assert.throws(() => new Reader(Uint8Array.from(Array(11).fill(0xff))).uint32(), /10 bytes/);
});

test('writer grows past its initial buffer', () => {
  const s = 'а'.repeat(5000);
  const r = new Reader(enc((w) => w.string(s)));
  assert.equal(r.string(), s);
});
