/** AES-GCM and ChaCha20-Poly1305 records between a compiled program and Node, both directions, with the version and suite forced on the Node side: the
 * compiled client and server cannot choose them. scriptc's own GCM, ChaCha20 and Poly1305 for mbedTLS (packages/runtime/src/mbedtls-alt) are under all of it. */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-gcm");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const SUITES: [string, string, string][] = [
  ["TLSv1.2", "ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256", "AES_128_GCM"],
  ["TLSv1.2", "ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384", "AES_256_GCM"],
  ["TLSv1.3", "TLS_AES_128_GCM_SHA256", "AES_128_GCM"],
  ["TLSv1.3", "TLS_AES_256_GCM_SHA384", "AES_256_GCM"],
  ["TLSv1.2", "ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-CHACHA20-POLY1305", "CHACHA20_POLY1305"],
  ["TLSv1.3", "TLS_CHACHA20_POLY1305_SHA256", "CHACHA20_POLY1305"],
];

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

describe.each(["c", "llvm"] as const)("tls gcm against Node (%s)", (backend) => {
  let client: string;
  let server: string;
  beforeAll(async () => {
    const dir = holdScratch(cacheDir, `tls-gcm-${backend}`);
    const build = async (name: string): Promise<string> => {
      const outPath = join(dir, exeName(name));
      const result = await compile(join(fixtures, `${name}.ts`), { outPath, outDir: dir, backend, sanitize });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return outPath;
    };
    client = await build("client");
    server = await build("server");
  }, 600_000);

  test.each(SUITES)("compiled client, Node server: %s %s", async (version, ciphers, suite) => {
    const peer = run("node", [join(fixtures, "peer.mjs"), "server", version, ciphers]);
    const out = await run(client, [await peer.port]).done;
    expect(out).toBe("echoed 3208960 true\n");
    expect(await peer.done).toContain(suite);
  }, 120_000);

  test.each(SUITES)("compiled server, Node client: %s %s", async (version, ciphers, suite) => {
    const own = run(server, []);
    const out = await run("node", [join(fixtures, "peer.mjs"), "client", version, ciphers, await own.port]).done;
    expect(out).toContain(suite);
    expect(out).toContain("echoed 3179667 true");
    await own.done;
  }, 120_000);
});
