// Numbers that cross into untyped slots may share one box per small integer. Nothing about a number's identity may show:
// -0 stays apart from 0, NaN and the infinities and fractions keep their values, both edges of the range behave like the middle.
"use strict";
const probe = [];

function put(value) {
  probe.push(value);
}

const bytes = new Uint8Array([0, 1, 127, 128, 255]);
const raw = bytes;
for (let i = 0; i < raw.length; i++) put(raw[i]);
put(raw.length);

for (const n of [-129, -128, -1, 0, -0, 1, 1023, 1024, 0.5, -0.5, NaN, Infinity, -Infinity, 2 ** 53]) put(n);

console.log(probe.map((v) => (Object.is(v, -0) ? "-0" : String(v))).join(","));
console.log(probe.map((v) => 1 / v).join(","));

const a = 7;
const b = bytes.length + 2;
console.log(a === b, Object.is(a, b), a !== b);

const seen = new Map();
for (const v of probe) seen.set(v, (seen.get(v) ?? 0) + 1);
console.log(seen.size, seen.get(0), seen.get(NaN), seen.get(1023), seen.get(-128));

// arithmetic on shared boxes must not change the box another slot holds
const cursor = { at: raw[1], step: raw[1] };
let at = cursor.at;
for (let i = 0; i < 1030; i++) {
  at++;
  cursor.at += cursor.step;
}
console.log(at, cursor.at, cursor.step, raw[1] + raw[1], probe[1]);

let neg = 0;
neg = -neg;
const holder = { z: neg };
holder.z += 0;
console.log(Object.is(neg, -0), Object.is(holder.z, 0), Object.is(neg * -1, 0));
