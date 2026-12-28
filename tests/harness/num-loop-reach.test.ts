// Corpus 28212 compares output only, and its output is the same when no loop is copied: this looks for the copies themselves, in the emitted
// C and LLVM (ir/num-loop.ts).
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const row = "28212-a-loop-over-dynamic-offsets-runs-with-numbers-and-leaves-when-one-is-not";

describe("the number loop", () => {
  for (const backend of ["c", "llvm"] as const) {
    test(`${backend}: each of the three loops has a copy over numbers`, async () => {
      const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `num-loop-${backend}`);
      await rm(outDir, { recursive: true, force: true });
      const built = await compile(join(repoRoot, "tests/corpus", row, "main.ts"), { outPath: join(outDir, "program"), outDir, backend });
      if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
      const units = [built.cPath, ...(built.cPathParts ?? [])];
      const text = (await Promise.all(units.map((p) => readFile(p, "utf8")))).join("\n");
      // The flag each copy declares.
      const flags = new Set([...text.matchAll(/sc_l_whole\w*|%[\w.]*whole[\w.]*/g)].map((m) => m[0]));
      expect(flags.size, `flags: ${[...flags].join(" ")}`).toBeGreaterThanOrEqual(3);
    }, 600_000);
  }
});
