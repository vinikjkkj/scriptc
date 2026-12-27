/** LAB ONLY: client CPU of an https download under each suite. */
import { spawn, execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const exec = promisify(execFile);
const SUITES = ["TLS_CHACHA20_POLY1305_SHA256", "TLS_AES_256_GCM_SHA384"];

test("client CPU per suite", async () => {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-cpu");
  const bins: Record<string, string> = {};
  for (const backend of ["c", "llvm"] as const) {
    const outPath = join(dir, exeName(`cpu-${backend}`));
    const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: dir, backend });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    bins[backend] = outPath;
  }
  const rows: Record<string, number[]> = {};
  const seen: Record<string, string> = {};
  for (let rep = 0; rep < 5; rep++) {
    for (const suite of SUITES) {
      const server = spawn("node", [join(fixtures, "server.mjs"), suite], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      const port = await new Promise<string>((resolve) => server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /^PORT (\d+)$/m.exec(out);
        if (m) resolve(m[1]!);
      }));
      for (const [size, count] of [[65536, 2000], [16 * 1024 * 1024, 16]] as const) {
        for (const arm of ["c", "llvm", "node"]) {
          const cmd = arm === "node" ? ["node", join(fixtures, "client.ts")] : [bins[arm]!];
          const file = join(dir, "time.txt");
          const r = await exec("/usr/bin/time", ["-o", file, "-f", "%U %S", ...cmd, port, String(size), String(count)], { cwd: repoRoot });
          expect(r.stdout).toContain(`got ${size * count}`);
          const [u, s] = readFileSync(file, "utf8").trim().split(" ").map(Number);
          (rows[`${size} ${arm} ${suite}`] ??= []).push(u! + s!);
        }
      }
      seen[suite] = /SUITE (\S+)/.exec(out)![1]!;
      server.kill();
    }
  }
  console.log("CPUINFO aes=" + /\baes\b/.test(readFileSync("/proc/cpuinfo", "utf8")));
  console.log("SUITES " + JSON.stringify(seen));
  for (const [k, v] of Object.entries(rows)) console.log(`SUITECPU ${k} median=${[...v].sort((a, b) => a - b)[2]!.toFixed(2)} all=${v.map((x) => x.toFixed(2)).join("/")}`);
}, 1_200_000);
