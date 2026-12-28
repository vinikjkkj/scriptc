/* The quiet drop of code and constant pages (scr_async.c): an idle process drops them once and does not drop again until something arrives. The
 * loop's own wakes (the quiet wake, the 1 s cap on a poll with only descriptors pending) are not arrivals. Default knobs; the program only
 * listens, so every wake of its idle time is the loop's own. Linux with glibc: nothing is dropped elsewhere. */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const glibc = process.platform === "linux" && (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime !== undefined;

const SERVER = `import * as net from "node:net";
const server = net.createServer((socket) => { socket.end("x"); });
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address !== null && typeof address !== "string") console.log("port " + String(address.port));
});
`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!glibc)("the quiet drop in an idle process", () => {
  test("drops once, and again only after something arrives", async () => {
    const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/idle-rom-drop");
    mkdirSync(dir, { recursive: true });
    const src = join(dir, "server.ts");
    writeFileSync(src, SERVER);
    const built = await compile(src, { outPath: join(dir, exeName("server")), outDir: dir });
    if (!built.ok) throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const child = spawn(built.binaryPath, [], { env: { ...process.env, SCR_TEXT_DROP_STAT: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    const drops = (): number => err.split("\n").filter((line) => line === "[romdrop] drop").length;
    try {
      for (let i = 0; i < 100 && !/port \d+\n/.test(out); i++) await sleep(100);
      const port = Number(/port (\d+)\n/.exec(out)![1]);
      await sleep(6000);
      const settled = drops();
      expect(settled).toBeGreaterThanOrEqual(1);
      expect(settled).toBeLessThanOrEqual(2);
      await sleep(4000);
      expect(drops()).toBe(settled);
      await new Promise<void>((resolve, reject) => {
        const client = connect(port, "127.0.0.1");
        client.on("error", reject);
        client.on("close", () => resolve());
        client.resume();
      });
      await sleep(4000);
      expect(drops()).toBeGreaterThan(settled);
    } finally {
      child.kill();
    }
  }, 240_000);
});
