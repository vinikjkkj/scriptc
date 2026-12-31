/* A program fed paced messages keeps its code resident between them (scr_async.c, "keeping the code between paced events"), and everything else
 * drops as before. The drops are read from SCR_TEXT_DROP_STAT=1, one line each, timed against what this process sent.
 *
 * NEGATIVE CONTROL: the same binary with SCR_IDLE_KEEP=0 drops between the same messages. */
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

interface Run {
  sends: number[];
  drops: number[];
}

// count messages of size bytes, gap milliseconds apart, after the program's startup drops; then a silence, then the peer closes
// With burst, that many more messages follow 40 ms apart: load with no pause in it. With big, ten messages of that size follow, gap apart:
// load that pauses as often as paced messages do.
async function feed(binary: string, count: number, size: number, gap: number, env: Record<string, string>, mode: string[] = [], burst = 0, big = 0): Promise<Run> {
  const sends: number[] = [];
  const drops: number[] = [];
  const server = createServer((socket) => {
    void (async () => {
      await sleep(1500);
      for (let i = 0; i < count; i++) {
        if (i > 0) await sleep(gap);
        sends.push(performance.now());
        socket.write(Buffer.alloc(size, 97));
      }
      for (let i = 0; i < burst; i++) {
        await sleep(i === 0 ? gap : 40);
        sends.push(performance.now());
        socket.write(Buffer.alloc(size, 97));
      }
      for (let i = 0; i < (big > 0 ? 10 : 0); i++) {
        await sleep(gap);
        sends.push(performance.now());
        socket.write(Buffer.alloc(big, 97));
      }
      // timers of the program's own: nothing is sent, the window below is theirs
      if (count === 0) {
        sends.push(performance.now());
        await sleep(gap);
        sends.push(performance.now());
      }
      await sleep(4500);
      socket.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const child = spawn(binary, [String(port), ...mode], { env: { ...process.env, SCR_TEXT_DROP_STAT: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let partial = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => {
    const at = performance.now();
    const lines = (partial + d.toString()).split("\n");
    partial = lines.pop()!;
    for (const l of lines) {
      if (l.startsWith("[textdrop] drop") || l.startsWith("[romdrop] drop")) drops.push(at);
      else stderr += l + "\n";
    }
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  server.close();
  expect(code, stderr).toBe(0);
  expect(stdout).toBe(`bytes ${(count + burst) * size + (big > 0 ? 10 * big : 0)}\nticked ${mode.includes("timer")}\n`);
  return { sends, drops };
}

const between = (run: Run, from: number, to: number) => run.drops.filter((t) => t > from && t < to).length;
const last = (run: Run) => run.sends[run.sends.length - 1]!;
// from the fifth message to just after the last one: three events have passed whatever the order of a turn's steps
const during = (run: Run) => between(run, run.sends[4]!, last(run) + 300);
const firstAfter = (run: Run) => Math.min(...run.drops.filter((t) => t > last(run) + 300)) - last(run);

export function define(backends: readonly ("c" | "llvm")[]): void {
// Linux with glibc is where there is a drop to hold back.
describe.skipIf(process.platform !== "linux")("paced messages keep the code resident", () => {
  test.each(backends)("%s", async (backend) => {
    const dir = join(cacheDir, `idle-keep-${backend}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const src = join(dir, "main.ts");
    await writeFile(src, await readFile(join(repoRoot, "tests/fixtures/idle-keep/client.ts"), "utf8"));
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const bin = result.binaryPath;

    const paced = await feed(bin, 10, 200, 700, {});
    expect(during(paced), "drops between paced messages").toBe(0);
    // the silence afterwards ends in a drop, once the keep time has passed
    expect(firstAfter(paced)).toBeGreaterThanOrEqual(1800);
    expect(firstAfter(paced)).toBeLessThan(4400);

    const off = await feed(bin, 10, 200, 700, { SCR_IDLE_KEEP: "0" });
    expect(during(off), "negative control").toBeGreaterThanOrEqual(4);

    // under the line: a keepalive reply's worth of bytes
    const small = await feed(bin, 10, 40, 700, {});
    expect(during(small), "drops between keepalives").toBeGreaterThanOrEqual(4);

    // two events are not three: the drop after them does not wait for the keep time
    const two = await feed(bin, 2, 200, 700, {});
    expect(between(two, last(two) + 80, last(two) + 1800), JSON.stringify(two)).toBeGreaterThanOrEqual(1);

    // further apart than the keep time: a drop in every gap, as before
    const slow = await feed(bin, 6, 200, 2700, {});
    for (let i = 3; i < slow.sends.length; i++) expect(between(slow, slow.sends[i - 1]!, slow.sends[i]!), `gap ${i}`).toBeGreaterThanOrEqual(1);

    // paced messages, then load: the drops come back within the busy limit, long before the keep time
    const load = await feed(bin, 8, 200, 700, {}, [], 100);
    const start = load.sends[8]!;
    expect(between(load, load.sends[4]!, start), "drops between paced messages").toBe(0);
    expect(between(load, start, start + 1200), JSON.stringify(load.drops.map((t) => Math.round(t - start)))).toBeGreaterThanOrEqual(1);

    // paced messages, then load in bursts: the drops go on, however regular the bursts are. Counted over eight gaps, not one by one: without the
    // keep a gap can be empty too (the quiet drop backs off past it and the last drop is too recent for the next message's).
    const bursts = await feed(bin, 8, 200, 700, {}, [], 0, 200_000);
    expect(between(bursts, bursts.sends[4]!, bursts.sends[8]!), "drops between paced messages").toBe(0);
    expect(between(bursts, bursts.sends[9]!, bursts.sends[17]!), JSON.stringify(bursts.drops.map((t) => Math.round(t - bursts.sends[9]!)))).toBeGreaterThanOrEqual(4);

    // the program's own timer reads nothing
    const timer = await feed(bin, 0, 0, 6000, {}, ["timer"]);
    expect(between(timer, timer.sends[0]! + 2000, timer.sends[1]!), "drops between timer ticks").toBeGreaterThanOrEqual(2);
  }, 480_000);
});
}
