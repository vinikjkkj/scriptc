// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A class instance, an encoder taken by type, a closure over captures that are never written, a spread and a BigInt: nothing here may change.
'use strict';

class Typed {
  constructor(type, value, unsigned) {
    this.type = type;
    this.value = value;
    this.unsigned = unsigned;
  }
}
// The hints are instances that also hold a property of their own, as a server's column descriptions do.
class Column {
  constructor(columnType, flags, name) {
    this.columnType = columnType;
    this.flags = flags;
    this[name] = 'id';
  }
}
const BYTES = { 3: 4, 8: 8 };
const UP = new Set([3, 8]);
function hinted(x, type, unsigned) {
  if (!BYTES[type] || !UP.has(type) || typeof x !== 'number') return null;
  return new Typed(type, BigInt(x), unsigned);
}
function encoderFor(type) {
  const bytes = BYTES[type];
  return (value, unsigned) => {
    const wire = BigInt.asUintN(bytes * 8, value);
    return {
      value: bytes === 8 ? wire : Number(wire),
      length: bytes,
      writer(v) {
        return this.tag + ':' + bytes + ':' + v;
      },
    };
  };
}
function conv(x, h) {
  if (h) {
    const t = hinted(x, h.columnType, Boolean(h.flags & 32));
    if (t) return { ...encoderFor(t.type)(t.value, t.unsigned), type: t.type, unsigned: t.unsigned };
  }
  return { value: x, length: 1, type: 253, unsigned: false, writer: (v) => 's:' + v };
}
function run(src, hints) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], hints[i % 3]);
  const sink = { tag: 'p' };
  const seen = [];
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    seen.push([p.type, p.length, p.unsigned, String(p.value), p.writer.call(sink, p.value)].join(' '));
  }
  console.log(seen.join('\n'));
}
run(['', '', -1, '', '', -1, 7, 'u', -1], [new Column(253, 0, 'db'), new Column(253, 0, 'db'), new Column(8, 0, 'table')]);
