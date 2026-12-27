/** LAB ONLY: the "compiled server, Node client" case of tls-cipher-order.test.ts, llvm, many times with several at once, on three
 * trees of the ChaCha20/Poly1305 replacements. A hang prints where each process is before it is killed. */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-order");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const alt = join(repoRoot, "packages/runtime/src/mbedtls-alt");
const REPS = 250;

interface Run {
  name: string;
  child: ChildProcess;
  port: Promise<string>;
  done: Promise<string>;
  out: () => string;
  err: () => string;
}

const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 30_000, maxBuffer: 1 << 26 });
  } catch (e) {
    return `${cmd} failed: ${String(e).slice(0, 200)}`;
  }
};

const cdb = "C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe";
let hangs = 0;

function diagnose(rep: string, waiting: string, runs: Run[], port: string): void {
  if (hangs++ >= 6) return console.log(`HANG ${rep} waiting=${waiting} (not dumped)`);
  const lines = [`HANG ${rep} waiting=${waiting}`];
  for (const r of runs) lines.push(`  ${r.name} pid=${r.child.pid} exit=${r.child.exitCode} signal=${r.child.signalCode} out=${JSON.stringify(r.out())} err=${JSON.stringify(r.err().slice(0, 400))}`);
  if (process.platform === "win32") {
    const net = sh("netstat", ["-ano"]).split("\n").filter((l) => l.includes(`:${port} `) || runs.some((r) => l.trim().endsWith(` ${r.child.pid}`)));
    lines.push("  NETSTAT", ...net.slice(0, 40).map((l) => `    ${l.trim()}`));
    for (const r of runs.filter((x) => x.child.exitCode === null)) {
      const ps = `$p=Get-Process -Id ${r.child.pid}; "cpu=$($p.TotalProcessorTime.TotalMilliseconds) handles=$($p.HandleCount)"; $p.Threads | % { "tid=$($_.Id) $($_.ThreadState) $($_.WaitReason)" }`;
      lines.push(`  THREADS ${r.name}`, sh("powershell", ["-NoProfile", "-Command", ps]));
      if (existsSync(cdb)) lines.push(`  STACKS ${r.name}`, sh(cdb, ["-pv", "-p", String(r.child.pid), "-c", "~*kn 24;qd"]).split("\n").filter((l) => /^\s*[0-9a-f]{2} |^[ .#]\s*\d+\s+Id:/.test(l)).slice(0, 80).join("\n"));
    }
  }
  console.log(lines.join("\n"));
}

const failures: string[] = [];

async function oneRep(rep: string, server: string): Promise<void> {
  const runs: Run[] = [];
  const run = (name: string, cmd: string, args: string[]): Run => {
    const child = spawn(cmd, args, { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let seen: (port: string) => void;
    const port = new Promise<string>((resolve) => (seen = resolve));
    child.stdout!.on("data", (c: Buffer) => {
      out += c.toString("utf8");
      const m = /^PORT (\d+)$/m.exec(out);
      if (m) seen(m[1]!);
    });
    child.stderr!.on("data", (c: Buffer) => (err += c.toString("utf8")));
    const done = new Promise<string>((resolve, reject) => {
      child.on("close", (code) => (code === 0 ? resolve(out.replace(/\r/g, "")) : reject(new Error(`${name} exited ${String(code)} ${out} ${err}`))));
    });
    done.catch(() => {});
    const r: Run = { name, child, port, done, out: () => out, err: () => err };
    runs.push(r);
    return r;
  };
  let port = "0";
  /* each wait is named, so a hang says which one it is */
  const wait = async <T>(what: string, p: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        diagnose(rep, what, runs, port);
        reject(new Error(`hang at ${what}`));
      }, 40_000);
    });
    try {
      return await Promise.race([p, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const peer = (name: string, ...args: string[]): Run => run(name, "node", [join(fixtures, "peer.mjs"), ...args]);
  try {
    for (const version of ["TLSv1.3", "TLSv1.2"]) {
      const own = run(`own-server-${version}`, server, []);
      const ns = peer(`node-server-${version}`, "server", version);
      const reference = await wait("node client of the reference pair", peer(`node-ref-client-${version}`, "client", version, await wait("node server PORT", ns.port)).done);
      await wait("node server of the reference pair", ns.done);
      port = await wait("own server PORT", own.port);
      const got = await wait("node client against our server", peer(`node-client-${version}`, "client", version, port).done);
      const served = await wait("our server to exit", own.done);
      if (got !== reference || served.split("\n")[1] + "\n" !== reference) failures.push(`${rep} ${version} mismatch ${got} / ${served}`);
    }
  } catch (e) {
    failures.push(`${rep} ${String(e).slice(0, 300)}`);
  } finally {
    for (const r of runs) if (r.child.exitCode === null) r.child.kill("SIGKILL");
  }
}

const ARMS = ["main", "nochacha", "r2b"] as const;

describe.each(ARMS)("hang (%s)", (arm) => {
  let server: string;
  beforeAll(async () => {
    const config = join(alt, "scr_mbedtls_config.h");
    const chacha = join(alt, "scr_chacha_alt.c");
    const keptConfig = readFileSync(config, "utf8");
    const keptChacha = readFileSync(chacha, "utf8");
    const dir = holdScratch(cacheDir, `tls-hang-${arm}`);
    try {
      if (arm === "nochacha") writeFileSync(config, keptConfig.replace("#define MBEDTLS_CHACHA20_ALT", "").replace("#define MBEDTLS_POLY1305_ALT", ""));
      if (arm === "r2b") writeFileSync(chacha, readFileSync(join(repoRoot, "tests/fixtures/tls-hang/scr_chacha_alt.c.r2b"), "utf8"));
      process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
      server = join(dir, exeName("server"));
      const result = await compile(join(fixtures, "server.ts"), { outPath: server, outDir: dir, backend: "llvm" });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    } finally {
      writeFileSync(config, keptConfig);
      writeFileSync(chacha, keptChacha);
    }
    console.log(`ARM ${arm} size=${statSync(server).size} cpu=${cpus()[0]?.model} threads=${cpus().length}`);
  }, 900_000);

  test("the case, many times", async () => {
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < REPS; i = next++) await oneRep(`${arm}#${i}`, server);
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const mine = failures.filter((f) => f.startsWith(`${arm}#`));
    console.log(`RESULT ${arm} reps=${REPS} failures=${mine.length}\n${mine.slice(0, 12).join("\n")}`);
  }, 1_500_000);
});
