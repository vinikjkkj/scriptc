/* --provenance-sources: a redeclared inherited field without an initializer means two different things, and the package's
 * own build config says which. Published for ES2020 there is no statement for it, so the value super() stored survives;
 * published for ES2022 the field is defined again and reads undefined. The two packages are the same source apart from
 * that target, and the compiled binary must print what Node prints for their published JavaScript, on both backends. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { compile, resolveProvenanceSources, setProvenanceSources } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/provenance");
const manifest = join(fixtureDir, "manifest-fieldsemantics.json");
const entry = join(fixtureDir, "cases/fields-semantics/main.ts");
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/provenance-field-semantics", flavor);
// Recorded from Node (v24.15.0) running the program against the published fieldsassign and fieldsdefine.
const EXPECTED = "kept\nundefined\n";
const PRIOR = process.env["SCRIPTC_PROVENANCE_MANIFEST"];

afterEach(() => {
  setProvenanceSources(null);
  if (PRIOR === undefined) delete process.env["SCRIPTC_PROVENANCE_MANIFEST"];
  else process.env["SCRIPTC_PROVENANCE_MANIFEST"] = PRIOR;
});

describe("provenance: class field semantics come from the package's build config", () => {
  for (const backend of ["c", "llvm"] as const) {
    test(`matches Node on --backend ${backend}`, async () => {
      process.env["SCRIPTC_PROVENANCE_MANIFEST"] = manifest;
      setProvenanceSources(await resolveProvenanceSources(entry));
      mkdirSync(outDir, { recursive: true });
      const outPath = join(outDir, process.platform === "win32" ? `main-${backend}.exe` : `main-${backend}`);
      const result = await compile(entry, { outPath, outDir, dynamic: false, backend });
      if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const { stdout } = await execFileAsync(outPath, [], { encoding: "utf8" });
      expect(stdout).toBe(EXPECTED);
    });
  }
});
