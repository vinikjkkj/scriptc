"use strict";
// d[key] where both sides are untyped: a number key reads the element directly and must answer what the string key answers.
function get(d, k) {
  return d[k];
}
function opt(d, k) {
  return d?.[k];
}
const receivers = {
  buffer: Buffer.from([10, 0, 255]),
  u8: new Uint8Array([1, 2, 3]),
  i8: new Int8Array([-1, -128]),
  f64: new Float64Array([1.5, -0, NaN]),
  u32: new Uint32Array([4294967295]),
  empty: Buffer.alloc(0),
  arr: [1, "two", null],
  str: "abc",
  obj: { 0: "zero", 1: "one", "-1": "neg", "1.5": "frac", NaN: "nan" },
};
const keys = [0, 1, 2, 3, -0, -1, 1.5, NaN, Infinity, 4294967295, 4294967296, 1e21, "0", "1", "01", "length"];
for (const name of Object.keys(receivers)) {
  const out = [];
  for (const k of keys) {
    const v = get(receivers[name], k);
    out.push(Object.is(v, -0) ? "-0" : typeof v + ":" + String(v));
  }
  console.log(name, out.join(" "));
}
const holed = [1, 2, 3];
delete holed[1];
console.log(get(holed, 1), get(holed, 2));
console.log(get(5, 0), get(true, 0), opt(undefined, 0), opt(null, 1));
for (const d of [undefined, null]) {
  try {
    get(d, 0);
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
const calls = [];
const key = {
  toString() {
    calls.push("toString");
    return "1";
  },
};
console.log(get(receivers.buffer, key), get(receivers.arr, key), calls.join(","));
const bad = {
  toString() {
    throw new RangeError("no key");
  },
};
try {
  get(receivers.arr, bad);
} catch (e) {
  console.log(e.constructor.name, e.message);
}
// The byte-at-a-time loop of a protocol decoder.
function decode(chunk) {
  let cursor = chunk.start;
  let number = 0;
  do {
    const byte = chunk.data[cursor];
    if (byte === 13) return number;
    number = number * 10 + byte - 48;
  } while (++cursor < chunk.data.length);
  return -1;
}
console.log(decode({ start: 1, data: Buffer.from(":123456789\r\n") }));
