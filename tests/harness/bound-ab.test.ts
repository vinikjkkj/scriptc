/** LAB ONLY: a https upload with the runtime before and after the early-response repair, and on Node: CPU and wall of each
 * run from wait4, arms interleaved, seven reps, a fast reader and a slow one. */
import { spawn, execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const runtime = join(repoRoot, "packages/runtime/src");

test("bound before and after", async () => {
  console.log(`CPUINFO ${/^model name\s*:\s*(.*)$/m.exec(readFileSync("/proc/cpuinfo", "utf8"))?.[1]}`);
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-bound");
  const files = ["scr_net.c", "scr_tls.c", "scr_runtime.h"];
  const originals = files.map((f) => readFileSync(join(runtime, f), "utf8"));
  const bins: Record<string, string> = { node: `node ${join(fixtures, "client.ts")}` };
  try {
    for (const arm of ["after", "before"]) {
      if (arm === "before") for (const f of files) writeFileSync(join(runtime, f), readFileSync(join(fixtures, "before", f)));
      const outPath = join(dir, exeName(`cli-${arm}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, arm), backend: "c" });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      bins[arm] = outPath;
    }
  } finally {
    files.forEach((f, i) => writeFileSync(join(runtime, f), originals[i]!));
  }
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const port = await new Promise<string>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+)$/m.exec(out);
    if (m) resolve(m[1]!);
  }));
  const cases = [["fast16M", "up", 16 * 1024 * 1024, 20], ["slow16M", "slow", 16 * 1024 * 1024, 3], ["fast64K", "up", 65536, 4000]] as const;
  const names = ["total_us", "user_us", "sys_us", "wall_us", "peakKB"];
  const rows: Record<string, number[]> = {};
  const arms = ["before", "after", "node"];
  for (let rep = 0; rep < 7; rep++) {
    for (const [name, mode, size, count] of cases) {
      for (let k = 0; k < arms.length; k++) {
        const arm = arms[(rep + k) % arms.length]!;
        const got = execSync(`python3 ${join(fixtures, "rusage.py")} ${bins[arm]} ${mode} ${port} ${size} ${count}`, { encoding: "utf8" }).trim().split(" ").map(Number);
        names.forEach((n, i) => (rows[`${name} ${arm} ${n}`] ??= []).push(got[i]!));
      }
    }
  }
  for (const [k, v] of Object.entries(rows)) console.log(`BOUNDAB ${k} median=${[...v].sort((a, b) => a - b)[3]!} all=${v.join("/")}`);
  server.kill();
}, 1_500_000);
