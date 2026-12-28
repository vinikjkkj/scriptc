/** The suites a compiled program offers and picks when it is given no `ciphers`: Node's, in Node's order, both directions. */
import { spawn, type ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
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

/** A one-connection server and one client for it. A connection can die before the server's handshake completes while the
 * client has already succeeded (seen on Windows under load at about one pair in twenty, in Node's own pair too). The server
 * then says LOST instead of waiting for ever. Every loss is printed, so a green log shows it, and the pair is run again:
 * Node's own pair fails on its third loss; a pair with compiled code fails on its second, which Node's rate does not explain. */
async function pair(which: string, serve: () => Run, connect: (port: string) => Run): Promise<{ client: string; server: string }> {
  const allowed = which === "Node's own pair" ? 2 : 1;
  for (let lost = 1; ; lost++) {
    const s = serve();
    const client = await connect(await s.port).done;
    const server = await s.done;
    if (!/^LOST /m.test(server)) return { client, server };
    console.log(`LOST ${lost} in ${which}; client:\n${client}server:\n${server}`);
    if (lost > allowed) throw new Error(`${which}: connection lost ${lost} times\n${server}`);
  }
}

describe.each(["c", "llvm"] as const)("tls cipher order against Node (%s)", (backend) => {
  let client: string;
  let server: string;
  const peer = (...args: string[]): Run => run("node", [join(fixtures, "peer.mjs"), ...args]);
  /** Node's own answer for the pair: the reference every compiled end is compared with. */
  const nodePair = async (version: string): Promise<string> =>
    (await pair("Node's own pair", () => peer("server", version), (port) => peer("client", version, port))).client;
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
    const ours = await pair(`compiled ${backend} client, Node server, ${version}`, () => peer("server", version), (port) => run(client, [port]));
    const reference = await nodePair(version);
    expect(ours.client).toBe(reference);
    expect(ours.server.split("\n").at(-2) + "\n").toBe(reference);
  }, 120_000);

  test("compiled server, Node client: TLSv1.3 and TLSv1.2", async () => {
    for (const version of ["TLSv1.3", "TLSv1.2"]) {
      const reference = await nodePair(version);
      const ours = await pair(`compiled ${backend} server, Node client, ${version}`, () => run(server, []), (port) => peer("client", version, port));
      expect(ours.client).toBe(reference);
      expect(ours.server.split("\n").at(-2) + "\n").toBe(reference);
    }
  }, 120_000);

  test("a server whose connection dies before the handshake says so and ends, as Node's", async () => {
    for (const own of [run(server, ["5000"]), peer("server", "TLSv1.3", "5000")]) {
      const socket = createConnection({ host: "127.0.0.1", port: Number(await own.port) }, () => socket.end());
      socket.on("error", () => {});
      expect(await own.done).toContain("LOST no handshake within 5000");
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
