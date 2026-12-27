/** LAB ONLY: client CPU under ChaCha20-Poly1305 before and after the SIMD replacement, and Node's, in one job on one machine. "Before"
 * is this tree with the two ALT lines taken out of the mbedTLS config for the build. */
import { spawn, execFile, execSync } from "node:child_process";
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
const source = join(repoRoot, "packages/runtime/src/mbedtls-alt/scr_chacha_alt.c");
const exec = promisify(execFile);
/* leaf 7 EBX: AVX-512 F, DQ, IFMA, CD, BW, VL */
const NO_AVX512 = ":~0xD0230000";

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
  const kernels = readFileSync(source, "utf8");
  writeFileSync(source, "#define SCR_CHACHA_NO_AVX2\n" + kernels);
  try {
    await build("ssse3", "c");
  } finally {
    writeFileSync(source, kernels);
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
      for (const arm of ["before-c", "after-c", "after-llvm", "ssse3-c", "node", "node-noavx512"]) {
        const cmd = arm.startsWith("node") ? ["node", join(fixtures, "client.ts")] : [bins[arm]!];
        const env = arm === "node-noavx512" ? { ...process.env, OPENSSL_ia32cap: NO_AVX512 } : process.env;
        const file = join(dir, "time.txt");
        const r = await exec("/usr/bin/time", ["-o", file, "-f", "%U %S %e", ...cmd, mode, mode === "echo" ? echo! : web!, String(size), String(count)], { cwd: repoRoot, env });
        expect(r.stdout).toContain(`got ${size * count}`);
        const [u, s, wall] = readFileSync(file, "utf8").trim().split(" ").map(Number);
        (rows[`${mode} ${size} ${arm} cpu`] ??= []).push(u! + s!);
        (rows[`${mode} ${size} ${arm} wall`] ??= []).push(wall!);
      }
    }
  }
  execSync("sudo apt-get update -qq && (sudo apt-get install -y -qq linux-tools-$(uname -r) || sudo apt-get install -y -qq linux-tools-azure) >/dev/null", { stdio: "inherit" });
  const sh = (cmd: string, env = process.env): string => execSync(cmd, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 26, env });
  const perf = sh("ls /usr/lib/linux-tools-*/perf /usr/lib/linux-tools/*/perf 2>/dev/null | head -1").trim();
  sh("sudo sysctl -q kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0");
  for (const [name, cmd, env] of [["node", `node ${join(fixtures, "client.ts")}`, process.env], ["node-noavx512", `node ${join(fixtures, "client.ts")}`, { ...process.env, OPENSSL_ia32cap: NO_AVX512 }], ["after", bins["after-c"]!, process.env]] as const) {
    const data = join(dir, `${name}.data`);
    sh(`${perf} record -q -F 4000 -o ${data} -- ${cmd} down ${web} 16777216 16`, env);
    console.log(`PERFSYM ${name}\n` + sh(`${perf} report -i ${data} --no-children --sort symbol 2>/dev/null | grep -iE "chacha|poly1305|scr_p_|scr_cc_" | head -8`));
  }
  server.kill();
  const flags = readFileSync("/proc/cpuinfo", "utf8");
  console.log(`CPUINFO ${/^model name\s*:\s*(.*)$/m.exec(flags)?.[1]} flags:${/^flags\s*:\s*(.*)$/m.exec(flags)?.[1]}`);
  for (const [k, v] of Object.entries(rows)) console.log(`CHACHAAB ${k} median=${[...v].sort((a, b) => a - b)[2]!.toFixed(2)} all=${v.map((x) => x.toFixed(2)).join("/")}`);
}, 1_500_000);
