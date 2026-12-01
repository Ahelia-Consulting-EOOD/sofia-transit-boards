// Minimal Protocol Buffers wire format (proto2/proto3 binary encoding).
// Runs unchanged in the browser and in Node: no imports, no globals beyond
// TextEncoder/TextDecoder, DataView and BigInt.
//
// Wire types: 0 varint, 1 64-bit, 2 length-delimited, 5 32-bit.
// Groups (3, 4) are deprecated and rejected.

export const VARINT = 0;
export const FIXED64 = 1;
export const LEN = 2;
export const FIXED32 = 5;

const TWO32 = 4294967296;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

export class Reader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.buf = bytes;
    this.pos = start;
    this.end = end;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  eof() { return this.pos >= this.end; }

  // Reads a raw varint as two unsigned 32-bit halves [lo, hi].
  varint64() {
    let lo = 0, hi = 0, shift = 0, b;
    const buf = this.buf;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new Error('pb: truncated varint');
      b = buf[this.pos++];
      if (shift < 28) {
        lo |= (b & 0x7f) << shift;
      } else if (shift === 28) {
        lo |= (b & 0x0f) << 28;
        hi |= (b & 0x7f) >>> 4;
      } else {
        hi |= (b & 0x7f) << (shift - 32);
      }
      shift += 7;
      if (b < 0x80) return [lo >>> 0, hi >>> 0];
    }
    throw new Error('pb: varint longer than 10 bytes');
  }

  uint32() { return this.varint64()[0]; }
  int32() { return this.varint64()[0] | 0; }
  bool() { const [lo, hi] = this.varint64(); return lo !== 0 || hi !== 0; }

  // uint64 as Number when it is a safe integer, otherwise BigInt.
  uint64() {
    const [lo, hi] = this.varint64();
    const n = hi * TWO32 + lo;
    return Number.isSafeInteger(n) ? n : (BigInt(hi) << 32n) | BigInt(lo);
  }

  // int64 (two's complement) as Number when safe, otherwise BigInt.
  int64() {
    const [lo, hi] = this.varint64();
    if (hi & 0x80000000) {
      const n = -((~hi >>> 0) * TWO32 + (~lo >>> 0) + 1);
      return Number.isSafeInteger(n) ? n : BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt(lo));
    }
    const n = hi * TWO32 + lo;
    return Number.isSafeInteger(n) ? n : (BigInt(hi) << 32n) | BigInt(lo);
  }

  // Exact unsigned 64-bit value of a varint as BigInt (used for unknown fields).
  varintBig() {
    const [lo, hi] = this.varint64();
    return (BigInt(hi) << 32n) | BigInt(lo);
  }

  float() { this.need(4); const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  double() { this.need(8); const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  fixed32() { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }

  raw(n) { this.need(n); const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  bytes() { return this.raw(this.uint32()); }
  string() { return dec.decode(this.bytes()); }

  need(n) { if (this.pos + n > this.end) throw new Error('pb: truncated field'); }

  // Returns {field, wire} or null at the end of the message.
  tag() {
    if (this.eof()) return null;
    const t = this.uint32();
    const field = t >>> 3, wire = t & 7;
    if (field === 0) throw new Error('pb: field number 0');
    return { field, wire };
  }

  // Reads a value of any wire type in its raw form:
  // varint -> BigInt, 64-bit -> 8 bytes, length-delimited -> bytes, 32-bit -> 4 bytes.
  rawValue(wire) {
    switch (wire) {
      case VARINT: return this.varintBig();
      case FIXED64: return this.raw(8).slice();
      case LEN: return this.bytes().slice();
      case FIXED32: return this.raw(4).slice();
      default: throw new Error('pb: unsupported wire type ' + wire);
    }
  }

  skip(wire) { this.rawValue(wire); }
}

export class Writer {
  constructor() {
    this.buf = new Uint8Array(256);
    this.len = 0;
  }

  grow(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }

  byte(b) { this.grow(1); this.buf[this.len++] = b; }

  // Writes an unsigned 64-bit varint from two 32-bit halves.
  varint64(lo, hi) {
    this.grow(10);
    lo >>>= 0; hi >>>= 0;
    while (hi !== 0 || lo > 0x7f) {
      this.buf[this.len++] = (lo & 0x7f) | 0x80;
      lo = ((lo >>> 7) | (hi << 25)) >>> 0;
      hi >>>= 7;
    }
    this.buf[this.len++] = lo;
  }

  // Varint of any integer: Number (safe integer, may be negative) or BigInt.
  // Negative values are written as 64-bit two's complement (10 bytes), as
  // protobuf requires for int32 and int64.
  varint(v) {
    if (typeof v === 'number') {
      if (!Number.isInteger(v)) throw new Error('pb: varint needs an integer, got ' + v);
      if (v >= 0 && v <= 0x7fffffff) {
        this.grow(5);
        while (v > 0x7f) { this.buf[this.len++] = (v & 0x7f) | 0x80; v >>>= 7; }
        this.buf[this.len++] = v;
        return;
      }
      v = BigInt(v);
    }
    const u = BigInt.asUintN(64, v);
    this.varint64(Number(u & 0xffffffffn), Number(u >> 32n));
  }

  tag(field, wire) { this.varint(field * 8 + wire); }

  float(v) { this.grow(4); new DataView(this.buf.buffer).setFloat32(this.len, v, true); this.len += 4; }
  double(v) { this.grow(8); new DataView(this.buf.buffer).setFloat64(this.len, v, true); this.len += 8; }
  fixed32(v) { this.grow(4); new DataView(this.buf.buffer).setUint32(this.len, v >>> 0, true); this.len += 4; }

  raw(bytes) { this.grow(bytes.length); this.buf.set(bytes, this.len); this.len += bytes.length; }
  bytes(bytes) { this.varint(bytes.length); this.raw(bytes); }
  string(s) { this.bytes(enc.encode(s)); }

  finish() { return this.buf.slice(0, this.len); }
}

// Splits a message into its fields in wire order, without a schema.
// Returns [{field, wire, value}] with values in raw form (see Reader.rawValue).
export function readFields(bytes) {
  const r = new Reader(bytes);
  const out = [];
  let t;
  while ((t = r.tag())) out.push({ field: t.field, wire: t.wire, value: r.rawValue(t.wire) });
  return out;
}

// Writes one raw field as produced by readFields / Reader.rawValue.
export function writeRawField(w, field, wire, value) {
  w.tag(field, wire);
  switch (wire) {
    case VARINT: w.varint(BigInt(value)); break;
    case FIXED64: case FIXED32: w.raw(value); break;
    case LEN: w.bytes(value); break;
    default: throw new Error('pb: unsupported wire type ' + wire);
  }
}
