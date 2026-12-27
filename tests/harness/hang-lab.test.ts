/** LAB ONLY: the cipher-order test's compiled server against a Node client, sixty times, saying what a hang looked like. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-order");

function run(cmd: string, args: string[]) {
  const child = spawn(cmd, args, { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SCR_HTRACE: "1" } });
  const state = { out: "", err: "" };
  let seen: (port: string) => void;
  const port = new Promise<string>((resolve) => (seen = resolve));
  child.stdout!.on("data", (c: Buffer) => {
    state.out += c.toString("utf8");
    const m = /^PORT (\d+)\r?$/m.exec(state.out);
    if (m) seen(m[1]!);
  });
  child.stderr!.on("data", (c: Buffer) => (state.err += c.toString("utf8")));
  const done = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, 20_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
  return { state, port, done, child };
}

test("hang repeated", async () => {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "hang-lab");
  const server = join(dir, exeName("server"));
  const result = await compile(join(fixtures, "server.ts"), { outPath: server, outDir: dir, backend: "llvm" });
  if (!result.ok) throw new Error(JSON.stringify(result));
  const peer = (...args: string[]) => run("node", [join(fixtures, "peer.mjs"), ...args]);
  let hangs = 0;
  for (let rep = 0; rep < 60; rep++) {
    for (const version of ["TLSv1.3", "TLSv1.2"]) {
      const own = run(server, []);
      const s = peer("server", version);
      await peer("client", version, await s.port).done;
      await s.done;
      const client = peer("client", version, await own.port);
      const clientOk = await client.done;
      const serverOk = await own.done;
      if (clientOk && serverOk) continue;
      hangs++;
      console.log(`HANG rep=${rep} ${version} clientExit=${clientOk} serverExit=${serverOk}`);
      console.log(`client out: ${client.state.out}\nclient err: ${client.state.err}`);
      console.log(`server out: ${own.state.out}\nserver err (tail):\n${own.state.err.split("\n").slice(-60).join("\n")}`);
      break;
    }
  }
  console.log(`HANGLAB hangs ${hangs}/60 reps`);
}, 1_500_000);
