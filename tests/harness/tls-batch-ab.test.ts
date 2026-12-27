/** LAB ONLY: a https upload with the write batch off, 64, 128 and 256 KB, and Node: CPU user and system, peak, sends; and the echo of
 * small messages, which must not move. */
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
const sh = (cmd: string): string => execSync(cmd, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 });

test("batched writes before and after", async () => {
  sh("sudo apt-get update -qq && sudo apt-get install -y -qq strace >/dev/null");
  sh("sudo sysctl -q kernel.yama.ptrace_scope=0");
  const cpu = readFileSync("/proc/cpuinfo", "utf8");
  console.log(`CPUINFO ${/^model name\s*:\s*(.*)$/m.exec(cpu)?.[1]} avx512f=${/\bavx512f\b/.test(cpu)}`);
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-batchab");
  const original = readFileSync(source, "utf8");
  const bins: Record<string, string> = {};
  try {
    for (const kb of [0, 64, 128, 256]) {
      writeFileSync(source, `#define SCR_TLS_BATCH (${kb}u * 1024u)\n` + original);
      const outPath = join(dir, exeName(`cli-${kb}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, `${kb}`), backend: "c" });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      bins[`b${kb}`] = outPath;
    }
    /* "w1": the tree without the send buffer and without batches (writeerr-r1's three files) */
    const names = ["scr_tls.c", "scr_net.c", "scr_runtime.h"].map((n) => join(repoRoot, "packages/runtime/src", n));
    const kept = names.map((n) => readFileSync(n, "utf8"));
    try {
      for (const n of names) writeFileSync(n, readFileSync(join(repoRoot, "tests/fixtures/tls-w1", n.split("/").at(-1)!), "utf8"));
      const outPath = join(dir, exeName("cli-w1"));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, "w1"), backend: "c" });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      bins["w1"] = outPath;
    } finally {
      names.forEach((n, i) => writeFileSync(n, kept[i]!));
    }
  } finally {
    writeFileSync(source, original);
  }
  for (const [arm, path] of Object.entries(bins)) console.log(`SIZE ${arm} ${statSync(path).size}`);
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const [web, echo] = await new Promise<string[]>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+) (\d+)$/m.exec(out);
    if (m) resolve([m[1]!, m[2]!]);
  }));
  const cases = [["up", 16 * 1024 * 1024, 32], ["up", 65536, 2000], ["echo", 200, 100_000]] as const;
  const arms = ["w1", "b0", "b64", "b128", "b256", "node"];
  const rows: Record<string, number[]> = {};
  const time = join(dir, "time.txt");
  const run = (arm: string, mode: string, size: number, count: number): string =>
    `${arm === "node" ? `node ${join(fixtures, "client.ts")}` : bins[arm]} ${mode} ${mode === "echo" ? echo : web} ${size} ${count}`;
  for (let rep = 0; rep < 5; rep++) {
    for (const [mode, size, count] of cases) {
      for (const arm of arms) {
        sh(`/usr/bin/time -o ${time} -f "%U %S %e %M" ${run(arm, mode, size, count)}`);
        const [u, s, wall, peak] = readFileSync(time, "utf8").trim().split(" ").map(Number);
        for (const [k, v] of [["user", u!], ["sys", s!], ["wall", wall!], ["peakKB", peak!]] as const) (rows[`${mode} ${size} ${arm} ${k}`] ??= []).push(v);
      }
    }
  }
  for (const [k, v] of Object.entries(rows)) console.log(`BATCHAB ${k} median=${[...v].sort((a, b) => a - b)[2]!} all=${v.join("/")}`);
  for (const arm of arms) {
    const trace = join(dir, `${arm}.strace`);
    sh(`strace -f -e trace=sendto,write,writev,sendmsg -o ${trace} ${run(arm, "up", 16 * 1024 * 1024, 32)}`);
    const calls = readFileSync(trace, "utf8").split("\n").filter((l) => /(sendto|write|writev|sendmsg)(\(| resumed)/.test(l) && /= \d+$/.test(l));
    console.log(`SENDS ${arm} ${calls.length}`);
  }
  server.kill();
}, 1_500_000);
