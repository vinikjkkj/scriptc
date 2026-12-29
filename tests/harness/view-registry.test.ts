/* The registry of record views (one record per dynamic object and shape) holds the views alive: building and dropping a view of each of 400,000
 * objects must not leave a table sized by their number (tests/fixtures/view-registry-churn/main.ts, resident growth under 4 MB; a table that
 * doubles on deleted slots grows by 16 MB and more). The first line shows the views were registered at all: a second read answers the same record.
 *
 * This runs plain only, not as a corpus row: under --sanitize the resident size says nothing, because AddressSanitizer keeps freed blocks in a
 * quarantine. Linux only: the resident size is read from /proc/self/status. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

async function run(fixture: string, backend: "c" | "llvm"): Promise<string> {
  const dir = join(cacheDir, `${fixture}-${backend}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const src = join(dir, "main.ts");
  await writeFile(src, await readFile(join(repoRoot, "tests/fixtures", fixture, "main.ts"), "utf8"));
  const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const r = spawnSync(result.binaryPath, [], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

describe.skipIf(process.platform !== "linux")("the registry of record views", () => {
  test.each(["c", "llvm"] as const)("is sized by the views alive (%s)", async (backend) => {
    expect(await run("view-registry-churn", backend)).toBe("400000 0\nbounded\n");
  }, 480_000);
});

describe.skipIf(process.platform !== "linux")("the table of a WeakMap", () => {
  test.each(["c", "llvm"] as const)("is sized by the keys it holds (%s)", async (backend) => {
    expect(await run("weakmap-churn", backend)).toBe("800000 0\nbounded\n");
  }, 480_000);

  test.each(["c", "llvm"] as const)("forgets the keys that die without a delete (%s)", async (backend) => {
    expect(await run("weakmap-dying", backend)).toBe("1400000\nbounded\n");
  }, 480_000);
});
