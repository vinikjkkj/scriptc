/* A class evaluated per call and dropped must be freed by plain reference counting: the runtime's cache of its class value owns
 * nothing (scr_dyn_class.c), so no ring waits for the cycle collector. The collector's freed count is printed by -DSCR_CYC_FREED_STAT.
 *
 * POSITIVE CONTROL: the same program with -DSCR_EVALBOX_OWNED (the evaluation owns every box) leaves every class to the collector. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

async function freed(tag: string, backend: "c" | "llvm", cflags: string): Promise<number> {
  const dir = join(cacheDir, `evalclass-dead-${tag}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const src = join(dir, "main.ts");
  await writeFile(src, await readFile(join(repoRoot, "tests/fixtures/evalclass-dead/main.ts"), "utf8"));
  const prev = process.env["SCRIPTC_PROF_CFLAGS"];
  process.env["SCRIPTC_PROF_CFLAGS"] = cflags;
  try {
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const r = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("108902");
    return Number(/cycfreed (\d+)/.exec(r.stderr)?.[1] ?? 0);
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

describe("a class evaluated per call and dropped", () => {
  test.each(["c", "llvm"] as const)("leaves nothing to the cycle collector (%s)", async (backend) => {
    expect(await freed(backend, backend, "-DSCR_CYC_FREED_STAT")).toBeLessThan(100);
  }, 480_000);

  test("waits for the collector when the evaluation owns its class value", async () => {
    expect(await freed("planted", "c", "-DSCR_CYC_FREED_STAT -DSCR_EVALBOX_OWNED")).toBeGreaterThan(20000);
  }, 480_000);
});
