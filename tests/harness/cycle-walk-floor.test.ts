/* A walk of a few thousand nodes that frees almost nothing is backed off like a large one (scr_cycle.c, SCR_CYC_COSTLY); one that frees a lot is
 * not, and what a backed-off trigger leaves waiting is bounded and still freed, in traffic and in silence. The program is
 * tests/fixtures/cycle-walk-floor/main.ts; -DSCR_CYC_PASS_STAT prints one line a cycle pass.
 *
 * POSITIVE CONTROL: the same program with -DSCR_CYC_COSTLY=4096u passes every other turn over the live ring for the few dead links of those turns. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const fixture = join(repoRoot, "tests/fixtures/cycle-walk-floor/main.ts");

async function run(tag: string, backend: "c" | "llvm", cflags: string, sanitize = false) {
  const dir = join(cacheDir, `cycle-walk-floor-${tag}`);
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
    const phases: Record<string, number[]> = {};
    let at = "start";
    for (const line of r.stderr.split("\n")) {
      const mark = /^\[mark (\w+)\]/.exec(line);
      if (mark) at = mark[1]!;
      const pass = /^\[cycpass\] visits=\d+ freed=(\d+)/.exec(line);
      if (pass) (phases[at] ??= []).push(Number(pass[1]));
    }
    return { stdout: r.stdout, phases };
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

const node = () => spawnSync(process.execPath, [fixture], { encoding: "utf8" }).stdout;
const sum = (passes: number[] = []) => passes.reduce((a, b) => a + b, 0);
const figures = (phases: Record<string, number[]>) =>
  JSON.stringify(Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, { passes: v.length, freed: sum(v), most: Math.max(...v) }])));

describe.skipIf(process.platform !== "linux")("a small walk that frees almost nothing", () => {
  test.each(["c", "llvm"] as const)("is backed off, and its garbage still comes back (%s)", async (backend) => {
    const { stdout, phases } = await run(backend, backend, "-DSCR_CYC_PASS_STAT");
    console.log(`walk floor ${backend}: ${figures(phases)}`);
    expect(stdout).toBe(node());
    for (const name of ["sparse", "backed", "again"]) {
      // 400 turns: backed off to a pass every few of them (70 measured, against 200 at a floor of 4096)
      expect(phases[name]!.length, name).toBeLessThanOrEqual(120);
      // what waits for a pass stays a few turns' worth
      expect(Math.max(...phases[name]!), name).toBeLessThanOrEqual(200);
    }
    // a pass that frees a lot of what it walked keeps its pace
    expect(phases["paying"]!.length).toBeGreaterThanOrEqual(300);
    // real garbage right after a backoff is collected as it comes: no pass finds more than a few turns of it
    expect(Math.max(...phases["burst"]!)).toBeLessThanOrEqual(10_000);
    // everything dead has been freed by the end of the silence, all but what too few candidates hold; the collector counts two nodes a link here
    const made = 400 * 2 + 400 * 64 + 400 * 2 + 100 * 500 + 400 * 2;
    const freed = sum(["sparse", "paying", "backed", "burst", "again", "silence"].flatMap((name) => phases[name] ?? []));
    expect(freed).toBeGreaterThanOrEqual(2 * made - 1000);
  }, 480_000);

  test("passes every other turn when the floor is 4096", async () => {
    const { phases } = await run("planted", "c", "-DSCR_CYC_PASS_STAT -DSCR_CYC_COSTLY=4096u");
    console.log(`walk floor planted: ${figures(phases)}`);
    expect(phases["sparse"]!.length).toBeGreaterThanOrEqual(180);
  }, 480_000);

  test.each(["c", "llvm"] as const)("is clean under the sanitizer (%s)", async (backend) => {
    const { stdout } = await run(`san-${backend}`, backend, "", true);
    expect(stdout).toBe(node());
  }, 480_000);
});
