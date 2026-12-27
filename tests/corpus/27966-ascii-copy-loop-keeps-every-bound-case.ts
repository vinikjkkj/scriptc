// A loop that only copies str.charCodeAt(i) into bytes may be done as one memory copy. Every bound case must answer as the loop does.

function writeAscii(out: Uint8Array, off: number, str: string, start: number, end: number): number {
  for (let i = start; i < end; i += 1) {
    out[off + (i - start)] = str.charCodeAt(i);
  }
  return off + (end - start);
}

function atIndex(out: Uint8Array, str: string, start: number, end: number): void {
  for (let i = start; i < end; i++) out[i] = str.charCodeAt(i);
}

function offsetFirst(out: Uint8Array, off: number, str: string, end: number): void {
  for (let i = 0; i < end; i += 1) out[off + i] = str.charCodeAt(i);
}

function offsetLast(out: Uint8Array, off: number, str: string, start: number): void {
  for (let i = start; i < 6; ++i) out[i + off] = str.charCodeAt(i);
}

function show(label: string, out: Uint8Array, extra: number): void {
  console.log(label, extra, Array.from(out).join(","));
}

function fresh(): Uint8Array {
  return new Uint8Array(8).fill(7);
}

const text = "abcdefgh";
const cases: [string, number, string, number, number][] = [
  ["whole", 0, text, 0, 8],
  ["middle", 2, text, 1, 5],
  ["empty", 1, text, 3, 3],
  ["backwards", 1, text, 5, 2],
  ["start NaN", 0, text, NaN, 4],
  ["end NaN", 0, text, 0, NaN],
  ["start -0", 1, text, -0, 3],
  ["start negative", 1, text, -2, 3],
  ["start fractional", 0, text, 0.5, 4],
  ["end fractional", 0, text, 0, 2.5],
  ["start past 2^31", 1, text, 3000000000, 3000000003],
  ["end past length", 0, "abc", 1, 6],
  ["off fractional", 0.5, text, 0, 4],
  ["off NaN", NaN, text, 0, 4],
  ["off negative", -2, text, 0, 5],
  ["off past 2^31", 3000000000, text, 0, 4],
  ["target short", 5, text, 0, 8],
  ["two byte text", 0, "aébcd", 0, 5],
  ["astral text", 0, "a\u{1F600}bc", 0, 5],
  ["range inside a pair", 0, "a\u{1F600}bc", 1, 3],
  ["non ascii outside the range", 0, "abcdé", 0, 4],
];
for (const [label, off, str, start, end] of cases) {
  const out = fresh();
  const next = writeAscii(out, off, str, start, end);
  show(label, out, next);
}

const a = fresh();
atIndex(a, text, 2, 6);
show("index", a, 0);
atIndex(a, text, 6, 12);
show("index past", a, 0);
const b = fresh();
offsetFirst(b, 3, text, 4);
show("offset first", b, 0);
offsetFirst(b, -1, "xyz", 3);
show("offset first negative", b, 0);
const c = fresh();
offsetLast(c, 2, text, 1);
show("offset last", c, 0);

const buf = Buffer.alloc(8, 7);
writeAscii(buf, 1, text, 0, 4);
show("buffer", buf, buf.length);
const whole = fresh();
const view = whole.subarray(2, 6);
writeAscii(view, 2, text, 0, 6);
show("view", view, view.length);
show("under the view", whole, 0);
for (let round = 0; round < 3; round++) {
  const out = fresh();
  writeAscii(out, round, "hello", 0, 5);
  show("again", out, round);
}

// Shapes that are not the plain copy: each must behave as written.
function skips(out: Uint8Array, str: string): void {
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i);
    if (i === 1) i += 2;
  }
}
function leaves(out: Uint8Array, str: string): void {
  for (let i = 0; i < 8; i += 1) {
    if (i === 3) break;
    out[i] = str.charCodeAt(i);
  }
}
function swaps(first: Uint8Array, second: Uint8Array, str: string): void {
  let out = first;
  for (let i = 0; i < 6; i += 1) {
    out[i] = str.charCodeAt(i);
    out = i % 2 === 0 ? second : first;
  }
}
let target = fresh();
function replace(): void {
  target = fresh();
}
function through(str: string): void {
  for (let i = 0; i < 4; i += 1) {
    target[i] = str.charCodeAt(i);
    replace();
  }
}
function fails(out: Uint8Array, str: string): void {
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) throw new Error("stop at " + i);
    out[i] = str.charCodeAt(i);
  }
}
function after(out: Uint8Array, str: string, end: number): number {
  let i = 0;
  for (i = 0; i < end; i += 1) out[i] = str.charCodeAt(i);
  return i;
}
function hoisted(out: Uint8Array, str: string, end: number): number {
  for (var i = 0; i < end; i += 1) out[i] = str.charCodeAt(i);
  return i;
}
function captured(out: Uint8Array, str: string): number[] {
  const reads: (() => number)[] = [];
  for (let i = 0; i < 4; i += 1) {
    out[i] = str.charCodeAt(i);
    reads.push(() => i);
  }
  return reads.map((read) => read());
}
function stepsTwo(out: Uint8Array, str: string): void {
  for (let i = 0; i < 8; i += 2) out[i] = str.charCodeAt(i);
}

const d = fresh();
skips(d, text);
show("skips", d, 0);
const e = fresh();
leaves(e, text);
show("leaves", e, 0);
const f = fresh();
const g = fresh();
swaps(f, g, text);
show("swaps first", f, 0);
show("swaps second", g, 0);
const kept = target;
through(text);
show("through kept", kept, 0);
show("through last", target, 0);
const h = fresh();
try {
  fails(h, text);
} catch (error) {
  console.log((error as Error).message);
}
show("fails", h, 0);
const j = fresh();
show("after", j, after(j, text, 5));
show("after NaN", j, after(j, text, NaN));
show("hoisted", j, hoisted(j, text, 3));
const k = fresh();
console.log("captured", captured(k, text).join(","));
show("captured", k, 0);
const m = fresh();
stepsTwo(m, text);
show("steps two", m, 0);
