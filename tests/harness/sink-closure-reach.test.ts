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
      test(`${backend}${sanitize ? " sanitized" : ""}: a sunk body calls the flat copy of each of the four closures`, async () => {
        const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `sink-reach-${backend}${sanitize ? "-san" : ""}`);
        await rm(outDir, { recursive: true, force: true });
        const built = await compile(join(repoRoot, "tests/corpus", row, "main.ts"), { outPath: join(outDir, "program"), outDir, backend, sanitize });
        if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
        const units = [built.cPath, ...(built.cPathParts ?? [])];
        const text = (await Promise.all(units.map((p) => readFile(p, "utf8")))).join("\n");
        // A name seen twice proves nothing: a declaration and a definition give two, and so does a wrapper around the body. What counts
        // is a call written inside a sunk second body (%sink), the caller of the flat copies. A borrowing twin ($b) counts as its copy.
        const called = new Set<string>();
        let inside: string | null = null;
        for (const line of text.split("\n")) {
          if (inside === null) {
            // A definition starts at column 0 and opens its body: "define ... @name(...) ... { ; comment" in LLVM, "type name(...) {" in C.
            if (/^(?:define\b.*\{\s*(?:;.*)?|[A-Za-z].*\{\s*(?:\/\*.*)?)$/.test(line)) inside = (/@"?([\w.$%]+)"?\(/.exec(line) ?? /([\w$]+)\(/.exec(line))?.[1] ?? null;
          } else if (line.startsWith("}")) {
            inside = null;
          } else if (/(?:_x25_|%)sink/.test(inside)) {
            for (const [, flat] of line.matchAll(/([\w.$%]*(?:_x25_|%)flat)[\w.$%]*"?\(/g)) called.add(flat!);
          }
        }
        expect(called.size, `flat copies called from a sunk body: ${[...called].join(" ")}`).toBeGreaterThanOrEqual(4);
      }, 600_000);
    }
  }
});
