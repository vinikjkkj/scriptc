import assert from "node:assert";

interface Opt { a?: number }

function verdict(run: () => void): string {
  try {
    run();
  } catch {
    return "differ";
  }
  return "equal";
}

const holds: Opt = { a: undefined };
const empty: Opt = {};
const m1 = new Map<string, Opt>([["k", { a: undefined }]]);
const m2 = new Map<string, Opt>([["k", {}]]);
console.log("map value: " + verdict(() => assert.deepStrictEqual(m1, m2)));
console.log("map value reversed: " + verdict(() => assert.deepStrictEqual(m2, m1)));
const u1: Opt | string = Math.random() >= 0 ? { a: undefined } : "x";
const u2: Opt | string = Math.random() >= 0 ? {} : "x";
console.log("union arm: " + verdict(() => assert.deepStrictEqual(u1, u2)));
const dynEmpty: unknown = JSON.parse("{}");
console.log("static holds vs parsed empty: " + verdict(() => assert.deepStrictEqual(holds, dynEmpty)));
console.log("parsed empty vs static holds: " + verdict(() => assert.deepStrictEqual(dynEmpty, holds)));
console.log("static empty vs parsed empty: " + verdict(() => assert.deepStrictEqual(empty, dynEmpty)));
const heldDyn: unknown = holds;
const emptyDyn: unknown = empty;
console.log("both unknown: " + verdict(() => assert.deepStrictEqual(heldDyn, emptyDyn)));
console.log("negated unknown: " + verdict(() => assert.notDeepStrictEqual(holds, dynEmpty)));
console.log("nested unknown: " + verdict(() => assert.deepStrictEqual([holds], JSON.parse("[{}]") as unknown)));
