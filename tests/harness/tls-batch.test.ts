/** Large TLS writes, which leave in batches of records (scr_tls.c): the bytes, the callbacks and the order of events against Node, into
 * a peer that reads late, directly and with the TLS running through a CONNECT tunnel. */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";
import { nodeStdout } from "./node-crash.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-batch");
const exec = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
/** The command's output; a failure says the exit code or signal it ended with, which a native crash does not print itself. */
const output = async (cmd: string, args: string[]): Promise<string> => {
  try {
    return (await exec(cmd, args, { cwd: repoRoot, timeout: 60_000 })).stdout.replace(/\r/g, "");
  } catch (error) {
    const e = error as { code?: number; signal?: string; stdout?: string; stderr?: string };
    throw new Error(`${cmd} ${args.join(" ")} exited ${String(e.code)} signal ${String(e.signal)}\n${e.stdout ?? ""}\n${e.stderr ?? ""}`);
  }
};
let server: ChildProcess;
let ports: string[];

beforeAll(async () => {
  server = spawn("node", [join(fixtures, "peer.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  ports = await new Promise<string[]>((resolve) => server.stdout!.on("data", (c: Buffer) => {
    out += c.toString();
    const m = /^PORT (\d+) (\d+)/m.exec(out);
    if (m) resolve([m[1]!, m[2]!]);
  }));
});
afterAll(() => void server.kill());

describe.each(["c", "llvm"] as const)("tls batched writes (%s)", (backend) => {
  let client: string;
  beforeAll(async () => {
    const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), `tls-batch-${backend}`);
    client = join(dir, exeName("client"));
    const result = await compile(join(fixtures, "client.ts"), { outPath: client, outDir: dir, backend, sanitize });
    expect(result.ok, JSON.stringify(result)).toBe(true);
  }, 600_000);

  test.each(["direct", "tunnel"])("%s: a slow peer gets every byte and the events Node gives", async (route) => {
    const args = [ports[0]!, route === "tunnel" ? ports[1]! : "0"];
    const node = (await nodeStdout([join(fixtures, "client.ts"), ...args], { cwd: repoRoot, timeout: 60_000 })).replace(/\r/g, "");
    expect(await output(client, args)).toBe(node);
  }, 180_000);
});
