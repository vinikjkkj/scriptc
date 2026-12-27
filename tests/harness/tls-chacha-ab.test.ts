/** LAB ONLY: client CPU under ChaCha20-Poly1305 before and after the SIMD replacement, and Node's, in one job on one machine. "Before"
 * is this tree with the two ALT lines taken out of the mbedTLS config for the build. */
import { spawn, execFile } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const config = join(repoRoot, "packages/runtime/src/mbedtls-alt/scr_mbedtls_config.h");
const exec = promisify(execFile);

test("chacha before and after", async () => {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-ab");
  const bins: Record<string, string> = {};
  const build = async (arm: string, backend: "c" | "llvm"): Promise<void> => {
    const outPath = join(dir, exeName(`cli-${arm}-${backend}`));
    const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, `${arm}-${backend}`), backend });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    bins[`${arm}-${backend}`] = outPath;
    console.log(`SIZE ${process.platform} ${arm} ${backend} ${statSync(outPath).size}`);
  };
  await build("after", "c");
  await build("after", "llvm");
  const original = readFileSync(config, "utf8");
  writeFileSync(config, original.replace("#define MBEDTLS_CHACHA20_ALT\n", "").replace("#define MBEDTLS_POLY1305_ALT\n", ""));
  try {
    await build("before", "c");
  } finally {
    writeFileSync(config, original);
  }
  if (process.platform !== "linux") return;
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const [web, echo] = await new Promise<string[]>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+) (\d+)$/m.exec(out);
    if (m) resolve([m[1]!, m[2]!]);
  }));
  const cases = [["down", 65536, 2000], ["down", 16 * 1024 * 1024, 16], ["up", 65536, 2000], ["up", 16 * 1024 * 1024, 16], ["echo", 200, 100_000]] as const;
  const rows: Record<string, number[]> = {};
  for (let rep = 0; rep < 5; rep++) {
    for (const [mode, size, count] of cases) {
      for (const arm of ["before-c", "after-c", "after-llvm", "node"]) {
        const cmd = arm === "node" ? ["node", join(fixtures, "client.ts")] : [bins[arm]!];
        const file = join(dir, "time.txt");
        const r = await exec("/usr/bin/time", ["-o", file, "-f", "%U %S %e", ...cmd, mode, mode === "echo" ? echo! : web!, String(size), String(count)], { cwd: repoRoot });
        expect(r.stdout).toContain(`got ${size * count}`);
        const [u, s, wall] = readFileSync(file, "utf8").trim().split(" ").map(Number);
        (rows[`${mode} ${size} ${arm} cpu`] ??= []).push(u! + s!);
        (rows[`${mode} ${size} ${arm} wall`] ??= []).push(wall!);
      }
    }
  }
  server.kill();
  const flags = readFileSync("/proc/cpuinfo", "utf8");
  console.log(`CPUINFO avx2=${/\bavx2\b/.test(flags)} avx512f=${/\bavx512f\b/.test(flags)}`);
  for (const [k, v] of Object.entries(rows)) console.log(`CHACHAAB ${k} median=${[...v].sort((a, b) => a - b)[2]!.toFixed(2)} all=${v.map((x) => x.toFixed(2)).join("/")}`);
}, 1_500_000);
