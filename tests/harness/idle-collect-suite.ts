/* A loop that goes quiet with cycle candidates waiting collects them (scr_cycle.c, "the quiet pass"): the dead rings of the last busy turns do not
 * stay until traffic returns, and a program fed sparsely does not pay a pass after every burst when the passes free nothing. The program is corpus
 * row 27955; the runtime's own count is read from SCR_IDLE_COLLECT_STAT=1.
 *
 * NEGATIVE CONTROL: the same binary with SCR_IDLE_COLLECT=0 makes no quiet pass, and prints the same output. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const row = "tests/corpus/27955-cycle-dead-rings-collected-when-quiet.ts";
const output = "touched 0\nrings 1500\nquiet over\nsparse over 0 128000\n";

export function define(backends: readonly ("c" | "llvm")[], rows: readonly ("once" | "weight" | "geometric")[]): void {
// Windows caps the sleep at about 1 ms while sockets are watched, so only the sleeps of a program without them reach the window there; the row
// has none, but the counts are asserted on Linux, where the loop's sleep is the one the benches run.
describe.skipIf(process.platform !== "linux")("a quiet loop collects its dead rings", () => {
  if (rows.includes("once")) test.each(backends)("once, and backs off when a quiet pass frees nothing (%s)", async (backend) => {
    const dir = join(cacheDir, `idle-collect-${backend}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const src = join(dir, "main.ts");
    await writeFile(src, await readFile(join(repoRoot, row), "utf8"));
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const run = (extra: Record<string, string>) => {
      const r = spawnSync(result.binaryPath, [], { encoding: "utf8", env: { ...process.env, SCR_IDLE_COLLECT_STAT: "1", ...extra } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(output);
      return r.stderr.split("\n").filter((l) => l.startsWith("[idlecollect]")).map((l) => Number(/ freed=(\d+) /.exec(l)![1]));
    };
    const on = run({});
    // the first quiet window finds the 1500 rings; of the six sparse bursts after it at most two are passed over
    expect(on[0], String(on)).toBeGreaterThanOrEqual(3000);
    expect(on.length, String(on)).toBeLessThanOrEqual(3);
    expect(run({ SCR_IDLE_COLLECT: "0" })).toEqual([]);
  }, 480_000);

  const quietPasses = async (file: string, label: string, expected: string, backend: "c" | "llvm") => {
    const dir = join(cacheDir, `idle-collect-${label}-${backend}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const src = join(dir, "main.ts");
    await writeFile(src, await readFile(join(repoRoot, file), "utf8"));
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return (extra: Record<string, string>) => {
      const r = spawnSync(result.binaryPath, [], { encoding: "utf8", env: { ...process.env, SCR_IDLE_COLLECT_STAT: "1", ...extra } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(expected);
      return [...r.stderr.matchAll(/\[idlecollect\] roots=(\d+) freed=(\d+) live=(\d+) next=\d+(?: why=(\w+))?/g)].map((m) => ({ roots: Number(m[1]), freed: Number(m[2]), live: Number(m[3]), why: m[4] ?? "roots" })); // a runtime without the reason printed has the candidate test only
    };
  };

  if (rows.includes("weight")) test.each(backends)("for the weight few candidates hold, seconds into a silence (%s)", async (backend) => {
    const expected = "built 0 599700\nquiet 0 399800\nbuilt 1 599700\nquiet 1 399800\nbuilt 2 599700\nquiet 2 399800\nbuilt 3 599700\nquiet 3 399800\n";
    const run = await quietPasses("tests/corpus/27985-dead-weight-behind-few-candidates-collected-in-a-silence.ts", "weight", expected, backend);
    const passes = run({});
    console.log(`dead weight: ${JSON.stringify(passes)}`);
    // One pass per silence, each freeing that round's dead hubs: the first by the candidate test (the start's own candidates), the three after
    // it by the growth, with far fewer candidates than the candidate test wants (live / 64). Never both in one silence.
    expect(passes.map((p) => p.why)).toEqual(["roots", "weight", "weight", "weight"]);
    for (const p of passes) expect(p.freed).toBeGreaterThanOrEqual(300_000);
    for (const p of passes.slice(1)) expect(p.roots).toBeLessThan(1000);
    expect(run({ SCR_IDLE_COLLECT: "0" })).toEqual([]);
  }, 480_000);

  if (rows.includes("geometric")) test.each(backends)("a geometric number of times over data that only grows (%s)", async (backend) => {
    const run = await quietPasses("tests/fixtures/idle-collect/grow.ts", "grow", "grown 1200000 900018\n", backend);
    const passes = run({}).filter((p) => p.why === "weight");
    const walked = passes.reduce((sum, p) => sum + p.live, 0);
    console.log(`growing data: ${passes.length} weight passes over 12 silences, at most ${walked} nodes walked`);
    expect(passes.length).toBeGreaterThanOrEqual(4);
    expect(passes.length).toBeLessThanOrEqual(9);
    expect(walked).toBeLessThanOrEqual(6_000_000);
    for (const p of passes) expect(p.freed).toBeLessThan(10);
  }, 480_000);
});
}
