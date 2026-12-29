import assert from "node:assert";

// Two static types, both plain data: the deep forms answer as Node does.
interface MaybeA { a?: number }
interface MaybeB { b?: number }
interface AB { a: number; b: number }
interface BA { b: number; a: number }
interface Num { n: number }
interface Wide { n: number | string }
interface Deep { in: { u?: number; k: number } }
interface Flat { in: { k: number } }

function note(label: string, run: () => void): void {
  let got = "equal";
  try {
    run();
  } catch {
    got = "differ";
  }
  console.log(label + " " + got);
}

const holds: MaybeA = { a: undefined };
const empty: MaybeB = {};
note("undefined-key-vs-empty", () => assert.deepStrictEqual(holds, empty));
note("negated", () => assert.notDeepStrictEqual(holds, empty));
const ab: AB = { a: 1, b: 2 };
const ba: BA = { b: 2, a: 1 };
note("key-order", () => assert.deepStrictEqual(ab, ba));
note("one-value-differs", () => assert.deepStrictEqual(ab, { b: 3, a: 1 } as BA));
const neg: Num = { n: -0 };
const zero: Wide = { n: 0 };
note("negative-zero", () => assert.deepStrictEqual(neg, zero));
const nan1: Num = { n: NaN };
const nan2: Wide = { n: NaN };
note("nan", () => assert.deepStrictEqual(nan1, nan2));
const text: Wide = { n: "1" };
note("number-vs-text", () => assert.deepStrictEqual({ n: 1 } as Num, text));
const deep: Deep = { in: { u: undefined, k: 1 } };
const flat: Flat = { in: { k: 1 } };
note("nested-undefined", () => assert.deepStrictEqual(deep, flat));
const nums: number[] = [1, 2];
const texts: string[] = ["a", "b"];
note("numbers-vs-strings", () => assert.deepStrictEqual(nums, texts));
const maybe: number[] | null | undefined = nums.length > 0 ? [1, 2] : null;
note("nullable-array", () => assert.deepStrictEqual(maybe, nums));
const none: number[] | null = nums.length > 5 ? [1] : null;
note("null-vs-array", () => assert.deepStrictEqual(none, nums));
const sparse: (number | undefined)[] = [1, undefined];
note("trailing-undefined", () => assert.deepStrictEqual(sparse, [1]));
const rows: MaybeA[] = [{ a: undefined }];
const bare: MaybeB[] = [{}];
note("in-an-array", () => assert.deepStrictEqual(rows, bare));
const pair: [number, string] = [1, "x"];
const list: (number | string)[] = [1, "x"];
note("tuple-vs-array", () => assert.deepStrictEqual(pair, list));
