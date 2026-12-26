/* A constant table cast to a wider Record is read through, not converted (ir/widened-alias.ts). The corpus rows 27320/27321 pin the behaviour against Node, which is the
 * same with and without the rule; this file pins that the rule fires where it should and nowhere else. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "..", "corpus");

async function helpers(row: string): Promise<number> {
  const out = mkdtempSync(join(tmpdir(), "scriptc-widened-"));
  const r = await compile(join(corpus, row), { outPath: join(out, exeName("m")), outDir: out, backend: "c" });
  if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return new Set(readFileSync(r.cPath, "utf8").match(/x25_widen_\d+/g) ?? []).size;
}

describe("widened casts of a constant table", () => {
  test("member reads go through the table", async () => {
    expect(await helpers("27320-widened-const-table-read-through.ts")).toBe(1);
  });
  test("a use that could tell the copy apart keeps the cast; the one plain use in the same program is read through", async () => {
    expect(await helpers("27321-widened-const-table-kept-as-a-copy.ts")).toBe(1);
  });
});
