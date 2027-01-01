/* The cycle collector's work buffers are cut back after a large pass (scr_cycle.c, SCR_CYC_SCRATCH_KEEP). The program is
 * tests/fixtures/cycle-scratch/main.ts; -DSCR_CYC_PASS_STAT prints the buffers' bytes at the end of every pass, before and after the cut.
 *
 * POSITIVE CONTROL: with -DSCR_CYC_SCRATCH_KEEP=SIZE_MAX nothing is cut and the large size stays for the small passes. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const fixture = join(repoRoot, "tests/fixtures/cycle-scratch/main.ts");
const KEPT = 2 * 8192 * 8; // two buffers of KEEP pointers
const LARGE = 1_000_000;

async function run(tag: string, backend: "c" | "llvm", cflags: string, sanitize = false) {
  const dir = join(cacheDir, `cycle-scratch-${tag}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const src = join(dir, "main.ts");
  await writeFile(src, await readFile(fixture, "utf8"));
  const prev = process.env["SCRIPTC_PROF_CFLAGS"];
  if (cflags === "") delete process.env["SCRIPTC_PROF_CFLAGS"];
  else process.env["SCRIPTC_PROF_CFLAGS"] = cflags;
  try {
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const r = spawnSync(result.binaryPath, [], { encoding: "utf8", maxBuffer: 64 << 20 });
    expect(r.status, r.stderr.slice(-4000)).toBe(0);
    const passes = [...r.stderr.matchAll(/\[cycscratch\] before=(\d+) after=(\d+)/g)].map((m) => ({ before: Number(m[1]), after: Number(m[2]) }));
    return { stdout: r.stdout.replace(/\r\n/g, "\n"), passes };
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

const node = () => spawnSync(process.execPath, [fixture], { encoding: "utf8" }).stdout.replace(/\r\n/g, "\n");
const most = (passes: { before: number; after: number }[], key: "before" | "after") => Math.max(...passes.map((p) => p[key]));

describe("the collector's work buffers", () => {
  test.each(["c", "llvm"] as const)("are cut back after a large pass (%s)", async (backend) => {
    const { stdout, passes } = await run(backend, backend, "-DSCR_CYC_PASS_STAT");
    console.log(`cycle scratch ${backend}: passes=${passes.length} before=${most(passes, "before")} after=${most(passes, "after")}`);
    expect(stdout).toBe(node());
    expect(most(passes, "before")).toBeGreaterThanOrEqual(LARGE);
    expect(most(passes, "after")).toBeLessThanOrEqual(KEPT);
  }, 480_000);

  test("stay at the large size when nothing is cut", async () => {
    const { passes } = await run("planted", "c", "-DSCR_CYC_PASS_STAT -DSCR_CYC_SCRATCH_KEEP=SIZE_MAX");
    console.log(`cycle scratch planted: passes=${passes.length} after=${most(passes, "after")}`);
    expect(passes.at(-1)!.after).toBeGreaterThanOrEqual(LARGE);
  }, 480_000);

  // zig cc on Windows builds no sanitizer lane
  test.skipIf(process.platform === "win32").each(["c", "llvm"] as const)("are clean under the sanitizer (%s)", async (backend) => {
    const { stdout } = await run(`san-${backend}`, backend, "", true);
    expect(stdout).toBe(node());
  }, 480_000);
});
