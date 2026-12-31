/* The traps of turn-copy-judge-suite.ts: what must be refused, with the number of turns refused. */
import { describe, expect, test } from "vitest";
import { PRELUDE } from "./turn-copy-judge-prelude.js";
import { MINIMA, run } from "./turn-copy-judge-suite.js";

const PROTO = [
  [
    "getter",
    `show('before');
let reads = 0;
Object.defineProperty(Object.prototype, 'unsigned', { get() { return reads++ % 3 === 0; }, configurable: true });
show('getter');
show('again');
console.log(reads);
`,
    // the types loop of the first call, then none; the values loop of all three
    312,
  ],
  [
    "value",
    `show('before');
Object.prototype.unsigned = false;
show('false');
Object.prototype.unsigned = true;
show('true');
delete Object.prototype.unsigned;
show('gone');
`,
    // the types loop before and after the member is there, the values loop of all four
    468,
  ],
] as const;

describe.each(MINIMA)("turn copy and Object.prototype, minimum %s", (min) => {
  test.each(PROTO.flatMap(([name, tail, turns]) => (["c", "llvm"] as const).map((b) => [name, b, tail, turns] as const)))(
    "a %s on Object.prototype stops the copy on %s",
    async (name, backend, tail, turns) => {
      const off = await run(name, backend, PRELUDE + tail, "0", min);
      const on = await run(name, backend, PRELUDE + tail, "1", min);
      expect(on.ours.stdout).toBe(off.ours.stdout);
      expect(on.ours.status).toBe(off.ours.status);
      expect(on.shape).toBeGreaterThan(0);
      expect(on.hit).toBe(turns);
    },
  );
});

// trap rows that reach their own rule (28621-28623): the turns copied, and the turns refused under the counter of that rule
const REFUSED = [
  ["28621-turncopy-inherited-getter-on-a-plain-element", 72, "shape", 72],
  ["28622-turncopy-element-changed-by-one-writer-of-many", 192, "writer", 48],
  ["28623-turncopy-buffer-swapped-by-one-writer-of-many", 192, "writer", 48],
] as const;

describe.each(MINIMA)("turn copy trap rows, minimum %s", (min) => {
  test.each(REFUSED.flatMap(([row, turns, why, refused]) => (["c", "llvm"] as const).map((b) => [row, b, turns, why, refused] as const)))(
    "%s holds on %s",
    async (row, backend, turns, why, refused) => {
      const got = await run(row, backend, undefined, "1", min);
      expect(got.ours.stdout).toBe(got.node.stdout);
      expect(got.ours.status).toBe(got.node.status);
      expect(got.hit).toBe(turns);
      expect(got[why]).toBe(refused);
    },
  );
});
