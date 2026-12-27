/** LAB ONLY: what the kernel share of a https upload and download under ChaCha20-Poly1305 is made of, ours and Node: CPU in seconds,
 * system calls and their sizes, page faults. strace slows the client, which changes how the socket drains: its counts are of that run. */
import { spawn, execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-cpu");
const sh = (cmd: string): string => execSync(cmd, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 });

function syscalls(file: string): string {
  const calls = new Map<string, { n: number; bytes: number; err: number; sizes: Map<string, number> }>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\d+\s+(?:<\.\.\. (\w+) resumed|(\w+)\()/.exec(line);
    const r = /= (-?\d+)(?: E[A-Z]+ \(.*\)| \(.*\))?$/.exec(line);
    if (!m || !r) continue;
    const name = (m[1] ?? m[2])!;
    const c = calls.get(name) ?? { n: 0, bytes: 0, err: 0, sizes: new Map<string, number>() };
    calls.set(name, c);
    c.n++;
    const v = Number(r[1]);
    if (v < 0) c.err++;
    else if (/^(sendto|sendmsg|write|writev|recvfrom|recvmsg|read|readv)$/.test(name)) {
      c.bytes += v;
      const b = v === 0 ? "0" : `<=${2 ** Math.ceil(Math.log2(v))}`;
      c.sizes.set(b, (c.sizes.get(b) ?? 0) + 1);
    }
  }
  return [...calls].sort((a, b) => b[1].n - a[1].n).slice(0, 14).map(([k, c]) =>
    `SYS ${k} calls=${c.n} err=${c.err} bytes=${c.bytes} ${[...c.sizes].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, n]) => `${s}:${n}`).join(" ")}`).join("\n");
}

test("syscalls of a chacha upload and download", async () => {
  sh("sudo apt-get update -qq && (sudo apt-get install -y -qq linux-tools-$(uname -r) || sudo apt-get install -y -qq linux-tools-azure) >/dev/null && sudo apt-get install -y -qq strace >/dev/null");
  const perf = sh("ls /usr/lib/linux-tools-*/perf /usr/lib/linux-tools/*/perf 2>/dev/null | head -1").trim();
  sh("sudo sysctl -q kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 kernel.yama.ptrace_scope=0");
  const cpu = readFileSync("/proc/cpuinfo", "utf8");
  console.log(`CPUINFO ${/^model name\s*:\s*(.*)$/m.exec(cpu)?.[1]} avx512f=${/\bavx512f\b/.test(cpu)}`);
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-sys");
  const outPath = join(dir, exeName("cli"));
  const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: dir, backend: "c" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const port = await new Promise<string>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+) (\d+)$/m.exec(out);
    if (m) resolve(m[1]!);
  }));
  for (const mode of ["up", "down"]) {
    for (const [name, cmd] of [["ours", outPath], ["node", `node ${join(fixtures, "client.ts")}`]] as const) {
      const run = `${cmd} ${mode} ${port} 16777216 32`;
      const time = join(dir, "time.txt");
      const times: string[] = [];
      for (let i = 0; i < 3; i++) {
        sh(`/usr/bin/time -o ${time} -f "user=%U sys=%S wall=%e minflt=%R majflt=%F vcs=%w ivcs=%c maxrss=%M" ${run}`);
        times.push(readFileSync(time, "utf8").trim());
      }
      console.log(`TIME ${mode} ${name} 32x16MB\n` + times.join("\n"));
      const trace = join(dir, `${mode}-${name}.strace`);
      sh(`strace -f -o ${trace} ${run}`);
      console.log(`STRACE ${mode} ${name}\n${syscalls(trace)}`);
      const data = join(dir, `${mode}-${name}.data`);
      sh(`sudo ${perf} record -q -F 8000 -o ${data} -- ${run}`);
      console.log(`KDSO ${mode} ${name}\n` + sh(`sudo ${perf} report -i ${data} --no-children --sort dso 2>/dev/null | grep -v '^#' | head -5`));
      console.log(`KSYM ${mode} ${name}\n` + sh(`sudo ${perf} report -i ${data} --no-children --dsos '[kernel.kallsyms]' --percentage relative --sort symbol 2>/dev/null | grep -v '^#' | head -30`));
    }
  }
  server.kill();
}, 900_000);
