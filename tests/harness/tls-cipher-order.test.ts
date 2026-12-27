/** The suites a compiled program offers and picks when it is given no `ciphers`: Node's, in Node's order, both directions. */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-order");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Run {
  child: ChildProcess;
  port: Promise<string>;
  done: Promise<string>;
}

function run(cmd: string, args: string[]): Run {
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
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out\n${out}\n${err}`));
    }, 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.replace(/\r/g, ""));
      else reject(new Error(`${cmd} ${args.join(" ")} exited ${String(code)}\n${out}\n${err}`));
    });
  });
  return { child, port, done };
}

describe.each(["c", "llvm"] as const)("tls cipher order against Node (%s)", (backend) => {
  let client: string;
  let server: string;
  const peer = (...args: string[]): Run => run("node", [join(fixtures, "peer.mjs"), ...args]);
  /** Node's own answer for the pair: the reference every compiled end is compared with. */
  const nodePair = async (version: string): Promise<string> => {
    const s = peer("server", version);
    const out = await peer("client", version, await s.port).done;
    await s.done;
    return out;
  };
  beforeAll(async () => {
    const dir = holdScratch(cacheDir, `tls-order-${backend}`);
    const build = async (name: string): Promise<string> => {
      const outPath = join(dir, exeName(name));
      const result = await compile(join(fixtures, `${name}.ts`), { outPath, outDir: dir, backend, sanitize });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return outPath;
    };
    client = await build("client");
    server = await build("server");
  }, 600_000);

  test.each(["TLSv1.3", "TLSv1.2"])("compiled client, Node server: %s", async (version) => {
    const s = peer("server", version);
    const out = await run(client, [await s.port]).done;
    const reference = await nodePair(version);
    expect(out).toBe(reference);
    expect((await s.done).split("\n")[1] + "\n").toBe(reference);
  }, 120_000);

  test("compiled server, Node client: TLSv1.3 and TLSv1.2", async () => {
    for (const version of ["TLSv1.3", "TLSv1.2"]) {
      const own = run(server, []);
      const reference = await nodePair(version);
      expect(await peer("client", version, await own.port).done).toBe(reference);
      expect((await own.done).split("\n")[1] + "\n").toBe(reference);
    }
  }, 120_000);

  test("the compiled ClientHello keeps Node's order", async () => {
    const offered = async (cmd: string, args: (port: string) => string[]): Promise<string[]> => {
      const s = peer("hello");
      await run(cmd, args(await s.port)).done.catch(() => {});
      return /^HELLO (.*)$/m.exec(await s.done)![1]!.split(" ");
    };
    const theirs = await offered("node", (port) => [join(fixtures, "peer.mjs"), "client", "TLSv1.3", port]);
    const ours = (await offered(client, (port) => [port])).filter((id) => id !== "00ff");
    console.log(`suites Node offers that this build lacks: ${theirs.filter((id) => !ours.includes(id)).join(" ")}`);
    expect(ours).toEqual(theirs.filter((id) => ours.includes(id)));
    expect(ours.slice(0, 3)).toEqual(["1302", "1303", "1301"]);
  }, 120_000);
});
