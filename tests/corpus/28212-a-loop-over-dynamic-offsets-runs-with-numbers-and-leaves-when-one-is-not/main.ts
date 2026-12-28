// A loop whose offsets are dynamic numbers (ir/num-loop.ts), over every number a double comparison could get wrong, and over sums that stop
// being numbers inside the loop. tests/harness/num-loop-reach.test.ts checks that the copies are emitted.
import { walk, drain, after } from "./lib.js";

const big = 9007199254740992;
const ranges: [string, unknown, unknown][] = [
  ["plain", 0, 10],
  ["negative", -7, 4],
  ["fraction", 1.5, 11.25],
  ["past the end", 12, 10],
  ["minus zero", -0, 7],
  ["NaN start", NaN, 9],
  ["NaN end", 0, NaN],
  ["infinite end", 0, Infinity],
  ["infinite start", -Infinity, 0],
  ["beyond 2^53", big - 4, big + 12],
  ["string start", "0", 9],
  ["string end", 0, "9"],
  ["null start", null, 8],
  ["no start", undefined, 8],
  ["no end", 0, undefined],
];
const sizes: [string, (at: unknown) => unknown][] = [
  ["three", () => 3],
  ["a fraction", () => 2.25],
  ["one", () => 1],
  ["minus zero", () => -0],
  ["NaN", () => NaN],
  ["infinite", () => Infinity],
  ["a string later", (at) => (Number(at) < 3 ? 3 : "2")],
  ["null later", (at) => (Number(at) < 3 ? 3 : Number(at) < 6 ? null : 4)],
  ["true later", (at) => (Number(at) < 3 ? 3 : true)],
  ["nothing later", (at) => (Number(at) < 3 ? 3 : undefined)],
  ["an array later", (at) => (String(at).length < 2 ? 4 : [1])],
];

for (const [range, start, end] of ranges) {
  for (const [size, f] of sizes) {
    console.log(range, "/", size);
    console.log("  walk", walk(start, end, f).join(" | "));
    console.log("  drain", drain(start, end, f).join(" | "));
    console.log("  after", JSON.stringify(after(start, end, f)));
  }
}
