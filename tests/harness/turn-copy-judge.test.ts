/* SCRIPTC_TURNCOPY with the call reuse on, as the line that carries it builds: the mysql2 loops of rows 28630-28632 and 28634 answer as Node does and
 * the number of copied turns is what it was when the rows were judged. The rows themselves only check output, which a loop that stopped
 * qualifying would still pass. */
import { describe, expect, test } from "vitest";
import { PRELUDE } from "./turn-copy-judge-prelude.js";
import { MINIMA, run } from "./turn-copy-judge-suite.js";

const COPIED = [
  ["28630-turncopy-mysql2-loops-must-hit", 819],
  ["28631-turncopy-mysql2-loops-fresh-records-between", 960],
  ["28632-turncopy-mysql2-loops-periods-one-to-nine", 735],
  // six activations of 120 turns, all but the first period of three of each
  ["28634-turncopy-record-without-a-member", 702],
] as const;

describe.each(MINIMA)("turn copy judge rows, minimum %s", (min) => {
  test.each(COPIED.flatMap(([row, turns]) => (["c", "llvm"] as const).map((b) => [row, b, turns] as const)))(
    "%s copies its turns on %s",
    async (row, backend, turns) => {
      const { ours, node, hit } = await run(row, backend, undefined, "1", min);
      expect(ours.stdout).toBe(node.stdout);
      expect(ours.status).toBe(node.status);
      expect(hit).toBe(turns);
    },
  );
});

// the byte copy's entry test decides for the turn window too: at the shipped minimum a short array gets none
describe("turn copy of a short array", () => {
  test.each(["c", "llvm"] as const)("gets no window at the shipped minimum on %s", async (backend) => {
    const source = PRELUDE.replace("i < 40", "i < 16") + "show('short');\n";
    const { ours, node, hit } = await run("short", backend, source, "1", null);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(hit).toBe(0);
  });
});
