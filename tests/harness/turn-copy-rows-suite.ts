/* Every turn-copy row, the attacks among them, with a window on every loop (SCRIPTC_BYTECOPY_MIN=0); the shipped minimum is what the corpus
 * itself runs. The counters are printed: a lost side effect is invisible to the audit, which compares bytes. 28667 is left out: it differs
 * from Node with the turn copy off too. In parts, so that no test file holds a shard for long. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runWay } from "./turn-copy-ways-suite.js";

const ROWS = readdirSync(join(import.meta.dirname, "../corpus"))
  .filter((f) => /^28[67]\d\d-turn(copy|repair)/.test(f) && !f.startsWith("28667"))
  .sort();

export function rowsPart(part: number, of: number): void {
  const rows = ROWS.filter((_, i) => i % of === part - 1);
  describe(`turn copy rows with every window, part ${part} of ${of}`, () => {
    test.each(rows.flatMap((row) => (["c", "llvm"] as const).map((b) => [row, b] as const)))("%s, %s", async (row, backend) => {
      const { ours, node } = await runWay("", backend, row, "0");
      expect(ours.stdout).toBe(node.stdout);
      expect(ours.status).toBe(node.status);
    });
  });
}
