"use strict";
// Comparisons, `+` and `.length` over untyped values with one side still a number: no box is made, and every answer,
// conversion order and throw stays what the boxed operator gave.
const pool = { list: [] };
for (const x of [0, -0, 1, 2.5, -3, NaN, Infinity, "2", "a", "", true, false, null, undefined]) pool.list.push(x);
pool.list.push([2], [], {});
const values = pool.list;
const show = (v) => (Object.is(v, -0) ? "-0" : typeof v === "string" ? JSON.stringify(v) : String(v));
function ops(v, i) {
  const n = i - 2;
  return [
    n < v, v < n, n <= v, v <= n, n > v, v > n, n >= v, v >= n,
    show(v + i * 1), show(i * 1 + v),
    show((v + i * 1) * 1), show((i * 1 + v) - 0), show((v + v) * 1),
  ].join(" ");
}
for (let i = 0; i < values.length; i++) {
  console.log(show(values[i]), "|", ops(values[i], 2), "|", ops(values[i], 3));
}
// valueOf runs once per use, in source order, and can throw.
const log = [];
const obj = (name, value) => ({ valueOf: () => (log.push(name), value) });
function order(a, b, i) {
  return [i * 1 < a, b < i * 1, (a + i * 1) * 2, (i * 1 + b) * 2, (a + b) * 1];
}
console.log(order(obj("a", 5), obj("b", "7"), 3).join(" "), log.join(""));
const boom = { valueOf() { throw new RangeError("boom"); } };
for (const f of [(v, i) => i * 1 < v, (v, i) => v >= i * 1, (v, i) => (v + i * 1) * 1, (v, i) => v + i * 1]) {
  try {
    f(boom, 1);
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
function below(i, v) {
  return [i * 1 < v.length, i * 1 <= v.length, i * 1 > v.length, i * 1 >= v.length, v.length * 1, v.length - 1];
}
const withExtra = Buffer.from([1, 2]);
let reads = 0;
const receivers = [
  [1, 2, 3], [], "héllo", "😀", Buffer.from("abc"), new Uint32Array(5), withExtra,
  { length: 4 }, { length: "2" }, { get length() { reads++; return 2; } }, {}, function (a, b) {}, 7,
];
for (const r of receivers) console.log(below(2, r).join(" "));
console.log(reads);
for (const r of [undefined, null]) {
  for (const f of [(v) => 1 < v.length, (v) => v.length * 1]) {
    try {
      const i = 1;
      f(r, i);
    } catch (e) {
      console.log(e.constructor.name, e.message);
    }
  }
  try {
    below(1, r);
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
function walk(data) {
  let cursor = data.start;
  let number = 0;
  do {
    number = number * 10 + data.bytes[cursor] - 48;
  } while (++cursor < data.bytes.length);
  return number;
}
console.log(walk({ start: 0, bytes: Buffer.from("9876543210") }));
