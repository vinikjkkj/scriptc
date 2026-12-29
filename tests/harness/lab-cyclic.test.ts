/* LAB (rootwalk): a plain cyclic program that makes many small unpaid passes, CPU and peak, floor 4096 (base) against 1024, both backends. */
import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const cacheDir = join(import.meta.dirname, "../..", "node_modules/.cache/scriptc-tests");
const program = `
interface Link { next: Link | null; id: number }
const live: Link[] = [];
for (let i = 0; i < 2000; i++) live.push({ next: null, id: i });
for (let i = 0; i < 2000; i++) live[i]!.next = live[(i + 1) % 2000]!;
const holder: { at: Link | null } = { at: null };
let cursor = 0;
let sum = 0;
async function main(): Promise<void> {
  for (let t = 0; t < 40000; t++) {
    for (let i = 0; i < 40; i++) {
      holder.at = live[cursor % 2000]!;
      sum += holder.at.id;
      holder.at = null;
      cursor++;
    }
    const a: Link = { next: null, id: 1 };
    const b: Link = { next: a, id: 1 };
    a.next = b;
    sum += a.id;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  console.log(sum);
}
main();
`;

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;

describe.skipIf(process.platform !== "linux")("lab: many small unpaid passes", () => {
  test.each(["c", "llvm"] as const)("cpu and peak, 4096 against 1024 (%s)", async (backend) => {
    const build = async (tag: string, cflags: string) => {
      const dir = join(cacheDir, `lab-cyclic-${backend}-${tag}`);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      const src = join(dir, "main.ts");
      await writeFile(src, program);
      process.env["SCRIPTC_PROF_CFLAGS"] = cflags;
      const result = await compile(src, { outPath: join(dir, "program"), outDir: dir, backend });
      if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      return result.binaryPath;
    };
    const arms = { base: await build("base", "-DSCR_CYC_COSTLY=4096u"), cand: await build("cand", ""), base2: await build("base2", "-DSCR_CYC_COSTLY=4096u ") };
    for (const [tag, cflags] of [["base", "-DSCR_CYC_PASS_STAT -DSCR_CYC_COSTLY=4096u"], ["cand", "-DSCR_CYC_PASS_STAT"]] as const) {
      const r = spawnSync(await build(`stat-${tag}`, cflags), [], { encoding: "utf8", maxBuffer: 256 << 20 });
      console.log(`CYCLIC ${backend} ${tag}: passes=${r.stderr.split("\n").filter((l) => l.startsWith("[cycpass]")).length}`);
    }
    delete process.env["SCRIPTC_PROF_CFLAGS"];
    const got: Record<string, { cpu: number; peak: number }[]> = { base: [], cand: [], base2: [] };
    const names = ["base", "cand", "base2"] as const;
    for (let rep = 0; rep < 18; rep++) {
      const turned = names.map((_, i) => names[(i + rep) % 3]!);
      for (const name of Math.floor(rep / 3) % 2 ? turned.reverse() : turned) {
        const r = spawnSync("/usr/bin/time", ["-f", "%U %S %M", arms[name]], { encoding: "utf8" });
        expect(r.status, r.stderr).toBe(0);
        const [user, sys, peak] = r.stderr.trim().split("\n").at(-1)!.split(" ").map(Number);
        got[name]!.push({ cpu: user! + sys!, peak: peak! });
      }
    }
    const paired = (name: "cand" | "base2", k: "cpu" | "peak") =>
      median(got[name]!.map((v, i) => (k === "cpu" ? v.cpu / got["base"]![i]!.cpu : v.peak - got["base"]![i]!.peak)));
    for (const name of names) console.log(`CYCLIC ${backend} ${name}: cpu median ${median(got[name]!.map((v) => v.cpu)).toFixed(2)} s peak median ${median(got[name]!.map((v) => v.peak))} kB`);
    console.log(`CYCLIC ${backend} paired: cand/base cpu ${paired("cand", "cpu").toFixed(3)} peak ${paired("cand", "peak")} kB | A/A base2/base cpu ${paired("base2", "cpu").toFixed(3)} peak ${paired("base2", "peak")} kB`);
  }, 900_000);
});
