// Corpus 28211 compares output only, and its output is the same when no closure is sunk: this looks for the flat copies themselves, in the
// emitted C and LLVM (ir/sink-closure.ts).
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const row = "28211-a-sunk-closure-hands-out-what-it-captured";
const sanitized = process.platform === "linux" ? [false, true] : [false];

describe("the sunk closure path", () => {
  for (const backend of ["c", "llvm"] as const) {
    for (const sanitize of sanitized) {
      test(`${backend}${sanitize ? " sanitized" : ""}: each of the four closures has a flat copy that is called`, async () => {
        const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `sink-reach-${backend}${sanitize ? "-san" : ""}`);
        await rm(outDir, { recursive: true, force: true });
        const built = await compile(join(repoRoot, "tests/corpus", row, "main.ts"), { outPath: join(outDir, "program"), outDir, backend, sanitize });
        if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
        const units = [built.cPath, ...(built.cPathParts ?? [])];
        const text = (await Promise.all(units.map((p) => readFile(p, "utf8")))).join("\n");
        const uses = new Map<string, number>();
        for (const [name] of text.matchAll(/[\w.$]+(?:_x25_|%)flat\b/g)) uses.set(name, (uses.get(name) ?? 0) + 1);
        // A definition and at least one call each.
        expect([...uses.values()].filter((n) => n >= 2).length, `flat names: ${[...uses].join(" ")}`).toBeGreaterThanOrEqual(4);
      }, 600_000);
    }
  }
});
