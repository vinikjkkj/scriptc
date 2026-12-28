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

// Windows caps the sleep at about 1 ms while sockets are watched, so only the sleeps of a program without them reach the window there; the row
// has none, but the counts are asserted on Linux, where the loop's sleep is the one the benches run.
describe.skipIf(process.platform !== "linux")("a quiet loop collects its dead rings", () => {
  test.each(["c", "llvm"] as const)("once, and backs off when a quiet pass frees nothing (%s)", async (backend) => {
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

  const quietPasses = async (name: string, expected: string, backend: "c" | "llvm") => {
    const dir = join(cacheDir, `idle-collect-${name.slice(0, 5)}-${backend}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const src = join(dir, "main.ts");
    await writeFile(src, await readFile(join(repoRoot, "tests/corpus", name), "utf8"));
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return (extra: Record<string, string>) => {
      const r = spawnSync(result.binaryPath, [], { encoding: "utf8", env: { ...process.env, SCR_IDLE_COLLECT_STAT: "1", ...extra } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(expected);
      return [...r.stderr.matchAll(/\[idlecollect\] roots=\d+ freed=(\d+) live=(\d+) /g)].map((m) => ({ freed: Number(m[1]), live: Number(m[2]) }));
    };
  };

  test.each(["c", "llvm"] as const)("when few candidates hold what piled up since the last pass (%s)", async (backend) => {
    const run = await quietPasses("27985-dead-cluster-behind-one-candidate-collected-when-quiet.ts", "burst 1 199999\nburst 2 399999\nburst 3 599999\ndone\n", backend);
    const freed = run({}).map((p) => p.freed);
    // every burst's cluster goes in the silence after it
    expect(freed.filter((n) => n >= 100_000).length, String(freed)).toBe(3);
    expect(run({ SCR_IDLE_COLLECT: "0" })).toEqual([]);
  }, 480_000);

  test.each(["c", "llvm"] as const)("a geometric number of times over data that only grows (%s)", async (backend) => {
    const run = await quietPasses("27986-growing-live-data-is-walked-a-geometric-number-of-times.ts", "grown 1000000 462512\n", backend);
    const passes = run({});
    const walked = passes.reduce((sum, p) => sum + p.live, 0);
    console.log(`growing data: ${passes.length} quiet passes, at most ${walked} nodes walked`);
    // 40 silences, 1,000,000 nodes
    expect(passes.length).toBeGreaterThanOrEqual(5);
    expect(passes.length).toBeLessThanOrEqual(12);
    expect(walked).toBeLessThanOrEqual(6_000_000);
  }, 480_000);
});
