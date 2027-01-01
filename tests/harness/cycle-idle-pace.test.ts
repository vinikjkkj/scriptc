/* The idle pace (scr_cycle.c, SCR_CYC_IDLE_PACE): the between-turns pass waits for live / 40 candidates. The program is
 * tests/fixtures/cycle-idle-pace/main.ts; -DSCR_CYC_PASS_STAT prints one line a cycle pass, and the passes of its turns are counted.
 *
 * POSITIVE CONTROL: the same program with -DSCR_CYC_IDLE_PACE=64 waits for fewer candidates and passes more often than the bound. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const fixture = join(repoRoot, "tests/fixtures/cycle-idle-pace/main.ts");

async function run(tag: string, backend: "c" | "llvm", cflags: string, sanitize = false) {
  const dir = join(cacheDir, `cycle-idle-pace-${tag}`);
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
    let counting = false;
    let passes = 0;
    for (const line of r.stderr.split(/\r?\n/)) {
      if (line.startsWith("[mark ")) counting = line === "[mark turns]";
      else if (counting && line.startsWith("[cycpass] ")) passes++;
    }
    return { stdout: r.stdout.replace(/\r\n/g, "\n"), passes };
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

const node = () => spawnSync(process.execPath, [fixture], { encoding: "utf8" }).stdout;

// the window of the count at 40; at 64 the same turns pass more often than its top
const LEAST = 130;
const MOST = 200;

describe("the pace of the passes between turns", () => {
  test.each(["c", "llvm"] as const)("waits for live / 40 candidates (%s)", async (backend) => {
    const { stdout, passes } = await run(backend, backend, "-DSCR_CYC_PASS_STAT");
    console.log(`idle pace ${backend}: ${passes} passes`);
    expect(stdout).toBe(node());
    expect(passes).toBeGreaterThanOrEqual(LEAST);
    expect(passes).toBeLessThanOrEqual(MOST);
  }, 480_000);

  test("passes more often at a pace of 64", async () => {
    const { passes } = await run("planted", "c", "-DSCR_CYC_PASS_STAT -DSCR_CYC_IDLE_PACE=64");
    console.log(`idle pace planted 64: ${passes} passes`);
    expect(passes).toBeGreaterThan(MOST);
  }, 480_000);

  // zig cc cannot link ASan, the only C compiler of the Windows lane
  test.skipIf(process.platform === "win32").each(["c", "llvm"] as const)("is clean under the sanitizer (%s)", async (backend) => {
    const { stdout } = await run(`san-${backend}`, backend, "", true);
    expect(stdout).toBe(node());
  }, 480_000);
});
