import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program.js";
import { lowerToIr } from "../src/frontend/lowering/lowerer.js";
import type { ScrDiagnostic } from "../src/diagnostics/diagnostic.js";

interface Lowered {
  readonly advisories: readonly ScrDiagnostic[];
  readonly diags: readonly ScrDiagnostic[];
  readonly compiled: boolean;
}

function lower(source: string): Lowered {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-keyrisk-"));
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source);
  const load = loadProgram(entry);
  try {
    const r = lowerToIr(load.program, load.entry, load.moduleOrder);
    return { advisories: r.advisories, diags: r.diagnostics, compiled: r.module !== null };
  } finally {
    load.dispose();
  }
}

test("lab why", () => {
  process.env["SCRIPTC_UNIFY_WHY"] = "1";
  const out: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]): void => { out.push(a.join(" ")); };
  const r = lower(`
interface Wide { readonly a: string; readonly b: string; readonly extra: string }
interface Narrow { readonly a: string; readonly b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" };
const narrow: Narrow = wide;
console.log(Object.keys(narrow).join("|"));
`);
  console.error = real;
  process.stdout.write(out.join("\n") + "\n" + r.diags.map((d) => d.message).join("\n") + "\nLABEND\n");
  expect(1).toBe(2);
});
