/* A module that implements a value runs before an importer reads it, once and in Node's order, however the name reaches
 * the importer. Under --provenance-sources a relative `.d.ts` with its `.js` beside it is a module in two halves; an
 * importer header that called the declaration half for a re-export left the implementation without a caller, and the
 * program read a NULL export at start-up. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { compile, resolveProvenanceSources, setProvenanceSources } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/provenance");
const manifest = join(fixtureDir, "manifest-authoredjs.json");
/* The plain and SCRIPTC_SAN=1 suites may run concurrently, so they never share a build dir. */
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/provenance-reexport-init", flavor);

const PRIOR = process.env["SCRIPTC_PROVENANCE_MANIFEST"];
afterEach(() => {
  setProvenanceSources(null);
  if (PRIOR === undefined) delete process.env["SCRIPTC_PROVENANCE_MANIFEST"];
  else process.env["SCRIPTC_PROVENANCE_MANIFEST"] = PRIOR;
});

describe.each(["reexport-init", "reexport-init-bundle", "reexport-init-star-as"])("provenance: %s", (name) => {
  const entry = join(fixtureDir, "cases", name, "main.ts");

  test.each(["c", "llvm"] as const)("%s: the binary prints what Node prints", async (backend) => {
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = manifest;
    const node = await execFileAsync(process.execPath, [entry], { encoding: "utf8" });
    setProvenanceSources(await resolveProvenanceSources(entry));
    const dir = join(outDir, `${name}-${backend}`);
    mkdirSync(dir, { recursive: true });
    const outPath = join(dir, process.platform === "win32" ? "main.exe" : "main");
    const result = await compile(entry, {
      outPath,
      outDir: dir,
      dynamic: false,
      backend,
      sanitize: process.platform === "linux" && process.env["SCRIPTC_SAN"] === "1",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(outPath, [], { encoding: "utf8" });
    expect(native.stdout).toBe(node.stdout);
  });
});
