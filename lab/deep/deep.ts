import assert from "node:assert";

interface MaybeA { a?: number }
interface MaybeB { b?: number }
interface AB { a: number; b: number }
interface BA { b: number; a: number }
interface Num { n: number }
interface Wide { n: number | string }
interface Deep { in: { u?: number; k: number } }
interface Flat { in: { k: number } }
interface When { at: Date }
interface Stamp { at: Date | number }
class Point {
  x: number;
  constructor(x: number) {
    this.x = x;
  }
}
interface Held { p: Point }
interface Plain { p: { x: number } }

const out: string[] = [];
function note(label: string, run: () => void, equal: boolean): void {
  let got = true;
  try {
    run();
  } catch {
    got = false;
  }
  out.push(label + "=" + (got ? "equal" : "differ") + (got === equal ? "" : "(MISMATCH)"));
}

const holds: MaybeA = { a: undefined };
const empty: MaybeB = {};
note("undefkey-vs-empty", () => assert.deepStrictEqual(holds, empty), false);
const ab: AB = { a: 1, b: 2 };
const ba: BA = { b: 2, a: 1 };
note("keyorder", () => assert.deepStrictEqual(ab, ba), true);
const neg: Num = { n: -0 };
const zero: Wide = { n: 0 };
note("negzero", () => assert.deepStrictEqual(neg, zero), false);
const nan1: Num = { n: NaN };
const nan2: Wide = { n: NaN };
note("nan", () => assert.deepStrictEqual(nan1, nan2), true);
const deep: Deep = { in: { u: undefined, k: 1 } };
const flat: Flat = { in: { k: 1 } };
note("nested-undef", () => assert.deepStrictEqual(deep, flat), false);
const when: When = { at: new Date(5) };
const stamp: Stamp = { at: new Date(5) };
const later: Stamp = { at: new Date(6) };
const count: Stamp = { at: 5 };
note("date-same", () => assert.deepStrictEqual(when, stamp), true);
note("date-other", () => assert.deepStrictEqual(when, later), false);
note("date-number", () => assert.deepStrictEqual(when, count), false);
const held: Held = { p: new Point(1) };
const plain: Plain = { p: { x: 1 } };
note("class-vs-plain", () => assert.deepStrictEqual(held, plain), false);
// Planted: the two differ, and the line below claims they do not. It must print MISMATCH.
note("planted", () => assert.deepStrictEqual(ab, { b: 2, a: 3 } as BA), true);
console.log(out.join(" "));
