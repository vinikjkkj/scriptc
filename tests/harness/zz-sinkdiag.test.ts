// lab only: what the sink and the borrow did on row 28303
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

test("sinkdiag", async () => {
  for (const row of ["28303-a-sunk-closure-called-where-parameters-are-borrowed", "28210-a-closure-handed-to-a-callback-that-only-calls-it-need-not-exist"]) {
    const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/sinkdiag-" + row.slice(0, 5));
    await rm(outDir, { recursive: true, force: true });
    const r = await compile(join(repoRoot, "tests/corpus", row, "main.ts"), { outPath: join(outDir, "p"), outDir, backend: "c" });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => d.message).join("\n"));
    const lines = readFileSync(r.cPath, "utf8").split("\n");
    const hits = lines.filter((l) => /flat|x25_sink/.test(l) && /\(/.test(l));
    console.log("SINKDIAG", row.slice(0, 5), "lines naming flat or sink:", hits.length);
    for (const l of hits.slice(0, 40)) console.log("SINKDIAG |", l.trim().slice(0, 220));
    expect(lines.length).toBeGreaterThan(0);
  }
}, 600_000);
