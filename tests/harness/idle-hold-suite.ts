/* A message that ends a silence is not followed by a text drop in the middle of its work (scr_async.c, scr_rom_hold); the drop of the next
 * silence happens as before. The drops are read from SCR_TEXT_DROP_STAT=1, one line each, timed against what this process sent.
 *
 * A wake that starts load is not held: with the interval and the fault trigger out of reach (SCR_TEXT_DROP_EVERY_MS=5000, FAULTS=0), a stream
 * of messages with no pause still drops once it has gone on for 300 ms, and a single message does not. A message over 64 KiB is load as well: its
 * text is dropped right away, as without the hold.
 *
 * NEGATIVE CONTROL: the same binary with SCR_TEXT_DROP_HOLD=0 drops the text right after each message, and not inside the stream. */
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
const GAP = 2600;

interface Drop {
  at: number;
  kind: "text" | "rom";
}

// COUNT messages GAP milliseconds apart, after the program's startup drops; then a silence, then the peer closes. With stream > 0 each of
// them is followed by one every 20 ms for that long.
async function feed(binary: string, env: Record<string, string>, stream = 0, size = 200, gap = GAP): Promise<{ sends: number[]; drops: Drop[]; bytes: number }> {
  const sends: number[] = [];
  const drops: Drop[] = [];
  let bytes = 0;
  const send = (socket: import("node:net").Socket) => {
    bytes += size;
    socket.write(Buffer.alloc(size, 97));
  };
  const server = createServer((socket) => {
    void (async () => {
      await sleep(2000);
      for (let i = 0; i < COUNT; i++) {
        sends.push(performance.now());
        send(socket);
        for (const end = performance.now() + stream; performance.now() < end; ) {
          await sleep(20);
          send(socket);
        }
        await sleep(gap);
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
  expect(stdout).toBe(`bytes ${bytes}\n`);
  return { sends, drops, bytes };
}

const within = (drops: Drop[], kind: Drop["kind"], from: number, ms: number) => drops.filter((d) => d.kind === kind && d.at >= from && d.at < from + ms).length;

export function define(backends: readonly ("c" | "llvm")[]): void {
// Linux with glibc is where there is a drop to hold back.
describe.skipIf(process.platform !== "linux")("a message after a silence keeps its code until the next silence", () => {
  test.each(backends)("%s", async (backend) => {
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

    const large = await feed(bin, {}, 0, 200_000);
    expect([2, 3, 4].reduce((n, i) => n + within(large.drops, "text", large.sends[i]!, 400), 0), JSON.stringify(large)).toBeGreaterThanOrEqual(2);

    // load in bursts with pauses between them, each of which follows a quiet drop: the drops go on as without the hold
    const bursts = async (env: Record<string, string>) => {
      const run = await feed(bin, env, 0, 200_000, 700);
      return run.drops.filter((d) => d.at >= run.sends[1]!).length;
    };
    const burstsOff = await bursts({ SCR_TEXT_DROP_HOLD: "0" });
    expect(burstsOff, "the bursts drop without the hold").toBeGreaterThanOrEqual(3);
    expect(await bursts({}), "drops between bursts").toBeGreaterThanOrEqual(burstsOff - 1);

    const far = { SCR_TEXT_DROP_EVERY_MS: "5000", SCR_TEXT_DROP_FAULTS: "0" };
    const inside = (run: Awaited<ReturnType<typeof feed>>) => [2, 3, 4].reduce((n, i) => n + within(run.drops, "text", run.sends[i]!, 1000), 0);
    const busy = await feed(bin, far, 1200);
    expect(inside(busy), JSON.stringify(busy)).toBeGreaterThanOrEqual(2);
    expect(inside(await feed(bin, far)), "single messages").toBe(0);
    expect(inside(await feed(bin, { ...far, SCR_TEXT_DROP_HOLD: "0" }, 1200)), "negative control in the stream").toBe(0);
  }, 480_000);
});
}
