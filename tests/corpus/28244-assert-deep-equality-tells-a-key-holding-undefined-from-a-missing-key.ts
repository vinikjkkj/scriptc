import assert from "node:assert";

// Node's strict deep equality compares own keys before values, so a key holding undefined is not a missing key.
interface Opt { a?: number }
interface Box { in: Opt; n: number }
interface Given { a: number | undefined; b?: string }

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
const other: Opt = {};
const also: Opt = { a: undefined };
const one: Opt = { a: 1 };
const uno: Opt = { a: 1 };
console.log("undefined key vs missing: " + verdict(() => assert.deepStrictEqual(holds, empty)));
console.log("missing vs undefined key: " + verdict(() => assert.deepStrictEqual(empty, holds)));
console.log("both missing: " + verdict(() => assert.deepStrictEqual(empty, other)));
console.log("both hold undefined: " + verdict(() => assert.deepStrictEqual(holds, also)));
console.log("same value: " + verdict(() => assert.deepStrictEqual(one, uno)));
console.log("value vs missing: " + verdict(() => assert.deepStrictEqual(one, empty)));
console.log("negated: " + verdict(() => assert.notDeepStrictEqual(holds, empty)));
console.log("negated, both missing: " + verdict(() => assert.notDeepStrictEqual(empty, other)));

const listed: Opt[] = [{ a: undefined }];
const bare: Opt[] = [{}];
console.log("in an array: " + verdict(() => assert.deepStrictEqual(listed, bare)));
const outer: Box = { in: { a: undefined }, n: 1 };
const inner: Box = { in: {}, n: 1 };
console.log("nested: " + verdict(() => assert.deepStrictEqual(outer, inner)));

const full: Given = { a: undefined, b: undefined };
const short: Given = { a: undefined };
console.log("required and optional: " + verdict(() => assert.deepStrictEqual(full, short)));
const short2: Given = { a: undefined };
console.log("required, both: " + verdict(() => assert.deepStrictEqual(short, short2)));

const late: Opt = {};
late.a = undefined;
console.log("written later: " + verdict(() => assert.deepStrictEqual(late, empty)));
const spread: Opt = { ...holds };
console.log("spread keeps the key: " + verdict(() => assert.deepStrictEqual(spread, holds)));
console.log("keys: " + Object.keys(holds).length + " " + Object.keys(empty).length + " " + Object.keys(late).length);
