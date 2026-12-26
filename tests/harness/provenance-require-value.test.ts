/* --provenance-sources: a package takes the module.exports object of a second package it `require`s as a VALUE
 * (debug under tsc's __importDefault). The bare-specifier lookup consulted only --npm-static packages, so it refused
 * with "module namespace objects as values" (SC1090). Identity, evaluation order and single evaluation are Node's.
 * Both backends, byte-compared with Node.
 */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { compile, resolveProvenanceSources, setProvenanceSources } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/provenance");
const entry = join(fixtureDir, "cases/reqvalue/main.ts");
const manifest = join(fixtureDir, "manifest-reqvalue.json");
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/provenance-reqvalue", flavor);
const EXPECTED = 'before\nleaf evaluated\nafter\nd:m,true,c:m,tag,true,i:m,function,plain:u,true,untyped\n';
const PRIOR = process.env["SCRIPTC_PROVENANCE_MANIFEST"];

afterEach(() => {
  setProvenanceSources(null);
  if (PRIOR === undefined) delete process.env["SCRIPTC_PROVENANCE_MANIFEST"];
  else process.env["SCRIPTC_PROVENANCE_MANIFEST"] = PRIOR;
});

describe("provenance: a require() binding of another package used as a value", () => {
  for (const backend of ["c", "llvm"] as const) {
    test(`${backend}: compiles static and the binary matches Node`, async () => {
      process.env["SCRIPTC_PROVENANCE_MANIFEST"] = manifest;
      setProvenanceSources(await resolveProvenanceSources(entry));
      mkdirSync(outDir, { recursive: true });
      const outPath = join(outDir, process.platform === "win32" ? `reqvalue-${backend}.exe` : `reqvalue-${backend}`);
      const result = await compile(entry, { outPath, outDir, dynamic: false, backend });
      if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const { stdout } = await execFileAsync(outPath, [], { encoding: "utf8" });
      expect(stdout).toBe(EXPECTED);
    }, 300_000);
  }
});
