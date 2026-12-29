/* A message that ends a silence is not followed by a text drop in the middle of its work (scr_async.c, scr_rom_hold); the drop of the next
 * silence happens as before. The drops are read from SCR_TEXT_DROP_STAT=1, one line each, timed against what this process sent.
 *
 * NEGATIVE CONTROL: the same binary with SCR_TEXT_DROP_HOLD=0 drops the text right after each message. */
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const COUNT = 6;
const GAP = 1800;

interface Drop {
  at: number;
  kind: "text" | "rom";
}

// COUNT messages GAP milliseconds apart, after the program's startup drops; then a silence, then the peer closes
async function feed(binary: string, env: Record<string, string>): Promise<{ sends: number[]; drops: Drop[] }> {
  const sends: number[] = [];
  const drops: Drop[] = [];
  const server = createServer((socket) => {
    void (async () => {
      await sleep(2000);
      for (let i = 0; i < COUNT; i++) {
        sends.push(performance.now());
        socket.write(Buffer.alloc(200, 97));
        await sleep(GAP);
      }
      socket.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const child = spawn(binary, [String(port)], { env: { ...process.env, SCR_TEXT_DROP_STAT: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let partial = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => {
    const at = performance.now();
    const lines = (partial + d.toString()).split("\n");
    partial = lines.pop()!;
    for (const l of lines) {
      if (l.startsWith("[textdrop] drop")) drops.push({ at, kind: "text" });
      else if (l.startsWith("[romdrop] drop")) drops.push({ at, kind: "rom" });
      else stderr += l + "\n";
    }
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  server.close();
  expect(code, stderr).toBe(0);
  expect(stdout).toBe(`bytes ${COUNT * 200}\n`);
  return { sends, drops };
}

const within = (drops: Drop[], kind: Drop["kind"], from: number, ms: number) => drops.filter((d) => d.kind === kind && d.at >= from && d.at < from + ms).length;

// Linux with glibc is where there is a drop to hold back.
describe.skipIf(process.platform !== "linux")("a message after a silence keeps its code until the next silence", () => {
  test.each(["c", "llvm"] as const)("%s", async (backend) => {
    const dir = join(cacheDir, `idle-hold-${backend}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const src = join(dir, "main.ts");
    await writeFile(src, await readFile(join(repoRoot, "tests/fixtures/idle-hold/client.ts"), "utf8"));
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const bin = result.binaryPath;

    const held = await feed(bin, {});
    const off = await feed(bin, { SCR_TEXT_DROP_HOLD: "0" });
    let textHeld = 0;
    let textOff = 0;
    // from the second message: the first one may still meet the startup's state
    for (let i = 1; i < COUNT; i++) {
      textHeld += within(held.drops, "text", held.sends[i]!, 60);
      textOff += within(off.drops, "text", off.sends[i]!, 60);
      // the silence after each message still ends in the quiet drop
      expect(within(held.drops, "rom", held.sends[i]!, GAP), `quiet drop after message ${i}`).toBeGreaterThanOrEqual(1);
    }
    expect(textHeld, JSON.stringify(held)).toBe(0);
    expect(textOff, "negative control").toBeGreaterThanOrEqual(COUNT - 2);
  }, 480_000);
});
