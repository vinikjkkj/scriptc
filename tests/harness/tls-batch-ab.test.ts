/** LAB ONLY: a https upload without the write batch, with 64 KB and with 128 KB, on the same tree: CPU of each run from wait4 in
 * microseconds, arms interleaved, seven reps. */
import { spawn, execSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const source = join(repoRoot, "packages/runtime/src/scr_tls.c");

test("batched writes before and after", async () => {
  const cpu = readFileSync("/proc/cpuinfo", "utf8");
  console.log(`CPUINFO ${/^model name\s*:\s*(.*)$/m.exec(cpu)?.[1]} avx512f=${/\bavx512f\b/.test(cpu)}`);
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-batchns");
  const original = readFileSync(source, "utf8");
  const arms = ["w1", "v1", "v2"];
  const bins: Record<string, string> = {};
  try {
    for (const [arm, kb, variant] of [["w1", 0, 1], ["v1", 64, 1], ["v2", 64, 2]] as const) {
      writeFileSync(source, `#define SCR_TLS_BATCH (${kb}u * 1024u)\n#define SCR_TLS_VARIANT ${variant}\n` + original);
      const outPath = join(dir, exeName(`cli-${arm}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, arm), backend: "c" });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      bins[arm] = outPath;
    }
  } finally {
    writeFileSync(source, original);
  }
  for (const [arm, path] of Object.entries(bins)) console.log(`SIZE ${arm} ${statSync(path).size}`);
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const web = await new Promise<string>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+) (\d+)$/m.exec(out);
    if (m) resolve(m[1]!);
  }));
  const cases = [["up16M", 16 * 1024 * 1024, 60], ["up256K", 262144, 3200], ["up64K", 65536, 10_000], ["up16K1", 16385, 20_000]] as const;
  const names = ["total_us", "user_us", "sys_us", "wall_us", "peakKB"];
  const rows: Record<string, number[]> = {};
  for (let rep = 0; rep < 7; rep++) {
    for (const [name, size, count] of cases) {
      /* the order turns with the rep, so no arm always runs after the same one */
      for (let k = 0; k < arms.length; k++) {
        const arm = arms[(rep + k) % arms.length]!;
        const got = execSync(`python3 ${join(fixtures, "rusage.py")} ${bins[arm]} up ${web} ${size} ${count}`, { encoding: "utf8" }).trim().split(" ").map(Number);
        names.forEach((n, i) => (rows[`${name} ${arm} ${n}`] ??= []).push(got[i]!));
      }
    }
  }
  for (const [k, v] of Object.entries(rows)) console.log(`BATCHNS ${k} median=${[...v].sort((a, b) => a - b)[3]!} all=${v.join("/")}`);
  server.kill();
}, 1_500_000);
