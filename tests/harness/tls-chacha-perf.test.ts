/** LAB ONLY: where an https download under ChaCha20-Poly1305 spends its CPU, ours and Node. */
import { spawn, execSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const sh = (cmd: string): string => execSync(cmd, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 26 });

test("perf of a chacha download", async () => {
  sh("sudo apt-get update -qq && (sudo apt-get install -y -qq linux-tools-$(uname -r) || sudo apt-get install -y -qq linux-tools-azure) >/dev/null");
  const perf = sh("ls /usr/lib/linux-tools-*/perf /usr/lib/linux-tools/*/perf 2>/dev/null | head -1").trim();
  sh("sudo sysctl -q kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0");
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-perf");
  const outPath = join(dir, exeName("cli"));
  const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: dir, backend: "c" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const server = spawn("node", [join(fixtures, "server.mjs"), "TLS_CHACHA20_POLY1305_SHA256"], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const port = await new Promise<string>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+)$/m.exec(out);
    if (m) resolve(m[1]!);
  }));
  for (const [name, cmd] of [["ours", outPath], ["node", `node ${join(fixtures, "client.ts")}`]] as const) {
    const data = join(dir, `${name}.data`);
    sh(`${perf} record -q -F 4000 -o ${data} -- ${cmd} ${port} 16777216 32`);
    console.log(`PERFDSO ${name}\n` + sh(`${perf} report -i ${data} --no-children --sort dso 2>/dev/null | grep -v '^#' | head -8`));
    console.log(`PERFSYM ${name}\n` + sh(`${perf} report -i ${data} --no-children --sort dso,symbol 2>/dev/null | grep -v '^#' | head -30`));
  }
  server.kill();
}, 900_000);
