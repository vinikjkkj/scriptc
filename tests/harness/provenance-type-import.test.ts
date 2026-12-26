/* A package compiled from its own JavaScript, with its declarations in a
 * separate tree: the names a consumer uses only as types come from those
 * declarations, found the way TypeScript finds them, and a declaration that
 * lies about a value fails loudly where the value crosses into the type. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { compile, resolveProvenanceSources, setProvenanceSources } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/provenance");
const entry = join(fixtureDir, "cases/typeimport/main.ts");
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/provenance-type-import", flavor);
const PRIOR = process.env["SCRIPTC_PROVENANCE_MANIFEST"];

afterEach(() => {
  setProvenanceSources(null);
  if (PRIOR === undefined) delete process.env["SCRIPTC_PROVENANCE_MANIFEST"];
  else process.env["SCRIPTC_PROVENANCE_MANIFEST"] = PRIOR;
});

const EXPECTED = "81\n81\n81\n" + "expected number at $.port, got string\n".repeat(3) + "expected number at $[0].port, got string\n";

describe("provenance: type names from a package's own declarations", () => {
  test.each(["c", "llvm"] as const)("every spelling of types resolves and a lie throws (%s)", async (backend) => {
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest-typeimport.json");
    setProvenanceSources(await resolveProvenanceSources(entry));
    mkdirSync(outDir, { recursive: true });
    const outPath = join(outDir, process.platform === "win32" ? `${backend}.exe` : backend);
    const result = await compile(entry, { outPath, outDir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const { stdout } = await execFileAsync(outPath, [], { encoding: "utf8" });
    expect(stdout).toBe(EXPECTED);
  });
});
