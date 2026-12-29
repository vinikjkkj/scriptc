/* THE IDLE SEAM ASKS THE OS FOR ITS PAGES BACK — AND MOSTLY DOES NOT GET
 * THEM.
 *
 * scr_async.c's sleep seam now runs a heap trim (HeapCompact, then
 * HeapSetInformation/HeapOptimizeResources) once per SCR_HEAP_TRIM_MS. The
 * measured verdict is in that file's comment and it is a near-null: on
 * this toolchain the Win32 heap already decommits on free(), and what it
 * keeps it keeps because LIVE blocks pin the segments, which no trim can
 * move. 1.5-1.8% of a fragmented 136-165 MiB comes back, in 0.04-0.08 ms.
 *
 * SO THIS FILE PINS THE MECHANISM, NOT THE MEGABYTES. RSS on this host
 * swings far wider than the effect (the working-set trimmer moved an
 * identical fiber-pool arm 6.0-80.2 MiB across six runs), and asserting on
 * a 2% reclaim against that noise would be a coin flip dressed as a test.
 * What is deterministic is the ARMING: both arms run the SAME BINARY and
 * differ only in the env knob.
 *
 * THE ARMS:
 *   trim off (SCR_HEAP_TRIM_MS=0) -- the default, the pre-trim runtime,
 *     and the negative control: the seam must print NOTHING. A trim that
 *     ran and released nothing prints `releasedKiB=0`, so "no lines" and
 *     "no bytes" stay distinguishable readings rather than the same zero.
 *     This is the exact property that let the fiber pool's diagnostic be
 *     trusted when a user's service could not pair.
 *   trim on  -- must print windows, and must not change what the program
 *     prints.
 *   census on -- the FLOOR. busy bytes are what no trim can ever go below.
 *     A run whose census says the heap is nearly all busy is telling you
 *     the retention is a peak problem, not a trim problem.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const src = join(repoRoot, "tests/fixtures/heap-trim/churn.ts");

interface Window {
  readonly before: number;
  readonly after: number;
  readonly released: number;
  readonly largestFree: number;
  readonly us: number;
  readonly trims: number;
}

interface Census {
  readonly busyKiB: number;
  readonly freeKiB: number;
  readonly busyBlocks: number;
}

function parseWindows(stderr: string): Window[] {
  const out: Window[] = [];
  for (const line of stderr.split("\n")) {
    const m =
      /^\[heaptrim] window commitKiB=(\d+)->(\d+) releasedKiB=(\d+) largestFreeKiB=(\d+) us=(\d+) trims=(\d+)/.exec(
        line.trim()
      );
    if (m) {
      out.push({
        before: Number(m[1]),
        after: Number(m[2]),
        released: Number(m[3]),
        largestFree: Number(m[4]),
        us: Number(m[5]),
        trims: Number(m[6]),
      });
    }
  }
  return out;
}

function parseCensus(stderr: string): Census[] {
  const out: Census[] = [];
  for (const line of stderr.split("\n")) {
    const m = /^\[heaptrim] census busyKiB=(\d+) freeKiB=(\d+) uncommittedKiB=(\d+) busyBlocks=(\d+)/.exec(
      line.trim()
    );
    if (m) out.push({ busyKiB: Number(m[1]), freeKiB: Number(m[2]), busyBlocks: Number(m[4]) });
  }
  return out;
}

async function runArm(
  bin: string,
  trimMs: number,
  extra: Readonly<Record<string, string>> = {}
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(bin, [], {
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      SCR_HEAP_TRIM_MS: String(trimMs),
      SCR_HEAP_TRIM_STAT: "1",
      CHURN_BLOCKS: "20000",
      CHURN_TAIL_MS: "1200",
      ...extra,
    },
  });
  return { stdout: stdout.replace(/\r\n/g, "\n"), stderr };
}

describe("the idle seam trims the heap, behind a knob, and says so", () => {
  const key = createHash("sha256")
    .update(readFileSync(src))
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const dir = join(cacheDir, `heap-trim-${key}`);
  let bin = "";
  let expected = "";

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    const result = await compile(src, {
      outPath: join(dir, exeName("churn")),
      outDir: dir,
      sanitize,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    bin = result.binaryPath;
    /* 4 rounds x 20000 blocks, one survivor in twenty. */
    expected = "churn 80000 4000\ndone\n";
  }, 300_000);

  test("trim off prints no windows at all (the negative control)", async () => {
    const { stdout, stderr } = await runArm(bin, 0);
    expect(stdout).toBe(expected);
    expect(parseWindows(stderr)).toEqual([]);
    expect(parseCensus(stderr)).toEqual([]);
  }, 240_000);

  test("trim on runs windows and does not change the program", async () => {
    const { stdout, stderr } = await runArm(bin, 50);
    expect(stdout).toBe(expected);
    const windows = parseWindows(stderr);
    /* The positive control: the seam must actually have been reached, at least
     * once during the work and once after it. */
    expect(windows.length).toBeGreaterThanOrEqual(2);
    /* And the trim is armed by activity, not a periodic timer: a tail of
     * 1200 ms over 50 ms windows would hold two dozen of them. */
    expect(windows.length).toBeLessThanOrEqual(8);
    /* The counter is monotonic and starts at 1, which is what tells a
     * reader that "released 0" means ran-and-found-nothing. */
    expect(windows[0]!.trims).toBe(1);
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i]!.trims).toBe(windows[i - 1]!.trims + 1);
    }
    /* Every window reports a real commit reading, not a failed syscall. */
    for (const w of windows) expect(w.before).toBeGreaterThan(0);
  }, 240_000);

  /* The census is a HeapWalk, and HeapWalk has no counterpart on this
   * platform: scr_async.c keeps the census body inside `#ifdef _WIN32`
   * because no other target keeps allocator accounting (glibc's mallinfo
   * has no per-block walk, and there is no busyBlocks to report). So off
   * Windows the claim is the opposite one, and it is asserted rather than
   * skipped: SCR_HEAP_TRIM_CENSUS asks for a reading that does not exist,
   * the seam prints NO census line (not zeroes), and the window lines still
   * run. */
  test.skipIf(process.platform === "win32")(
    "off Windows the census knob prints no census, and the windows still run",
    async () => {
      const { stdout, stderr } = await runArm(bin, 50, { SCR_HEAP_TRIM_CENSUS: "1" });
      expect(stdout).toBe(expected);
      expect(parseCensus(stderr)).toEqual([]);
      expect(stderr).not.toContain("[heaptrim] census");
      expect(parseWindows(stderr).length).toBeGreaterThanOrEqual(2);
    },
    240_000
  );

  test.skipIf(process.platform !== "win32")("the census reports the floor the trim cannot go below", async () => {
    const { stdout, stderr } = await runArm(bin, 50, { SCR_HEAP_TRIM_CENSUS: "1" });
    expect(stdout).toBe(expected);
    const census = parseCensus(stderr);
    expect(census.length).toBeGreaterThanOrEqual(2);
    /* A heap with a live program in it has busy blocks; a census that says
     * otherwise has walked the wrong heap. */
    for (const c of census) {
      expect(c.busyBlocks).toBeGreaterThan(0);
      expect(c.busyKiB).toBeGreaterThan(0);
    }
    /* And the census must accompany, not replace, the window line. */
    expect(parseWindows(stderr).length).toBeGreaterThanOrEqual(census.length - 1);
  }, 240_000);
});

/* THE TRIM GATE (glibc). A due trim may be put off for a program that does next to nothing, never dropped: what was freed since the last
 * trim comes back within 16 windows of quiet. The tests hold the ways a gate goes wrong: one that never lets a trim through or drops a
 * refused one, one that always does, and one that keeps waking a silent program. SCR_HEAP_TRIM_GATE=0 is the control: the same binary
 * trims every due window. */
describe.skipIf(process.platform !== "linux")("the trim gate", () => {
  const sources = {
    drop: join(repoRoot, "tests/fixtures/heap-trim/drop.ts"),
    listen: join(repoRoot, "tests/fixtures/heap-trim/listen.ts"),
    ticks: join(repoRoot, "tests/fixtures/heap-trim/ticks.ts"),
    statm: join(repoRoot, "tests/fixtures/heap-trim/statm.ts"),
  };
  const bins: Record<string, string> = {};

  beforeAll(async () => {
    for (const [name, file] of Object.entries(sources)) {
      const key = createHash("sha256")
        .update(readFileSync(file))
        .update(sanitize ? "san" : "plain")
        .digest("hex")
        .slice(0, 16);
      const dir = join(cacheDir, `heap-trim-gate-${key}`);
      mkdirSync(dir, { recursive: true });
      const result = await compile(file, { outPath: join(dir, exeName(name)), outDir: dir, sanitize });
      if (!result.ok) {
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      }
      bins[name] = result.binaryPath;
    }
  }, 600_000);

  /* The one descriptor kept on statm: above the program's own numbers, absent in a spawned child, and when the program closes it and
   * opens a file of its own at that number, the file is left alone and every window still reads a resident size. */
  test("keeps one statm descriptor out of the program's way, and opens another when the program takes it", async () => {
    const own = join(cacheDir, `heap-trim-statm-own-${sanitize ? "san" : "plain"}.txt`);
    const env = { ...process.env, SCR_HEAP_TRIM_MS: "200", SCR_HEAP_TRIM_STAT: "1" };
    const go = `${own}.go`;
    rmSync(go, { force: true });
    const child = spawn(bins["statm"]!, [own, go, "60000"], { env, timeout: 180_000 });
    let stdout = "";
    let pending = "";
    let taken = false;
    let first = 0;
    const later: ReturnType<typeof parseWindows> = [];
    child.stdout.on("data", (d: Buffer) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      const lines = (pending + String(d)).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "taken") taken = true;
        const windows = parseWindows(line);
        if (!taken) first += windows.length;
        else if (windows.length > 0) {
          later.push(...windows);
          writeFileSync(go, "");
        }
      }
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(stdout).toBe(
      "churned 20000\nkept 1 true\nchild 0 false\ntook true\nchurned 20000\nwindow true\nown 3 own\nagain 1 true\n"
    );
    expect(code).toBe(0);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(later.length).toBeGreaterThanOrEqual(1);
    for (const w of later) expect(w.before).toBeGreaterThan(0);
    /* the negative control: with the trim off nothing reads statm and there is no descriptor to find */
    const off = await execFileAsync(bins["statm"]!, [own, go, "1000"], { encoding: "utf8", timeout: 120_000, env: { ...env, SCR_HEAP_TRIM_MS: "0" } });
    expect(off.stdout).toBe("churned 20000\nkept 0 false\n");
  }, 300_000);

  /* Not under ASan: its allocator gives nothing back to malloc_trim, so no window can show a release. */
  test.skipIf(sanitize)("returns what was freed after the last trim within 16 windows of quiet", async () => {
    const win = 200;
    const env = { ...process.env, SCR_HEAP_TRIM_MS: String(win), SCR_HEAP_TRIM_STAT: "1", CHURN_TAIL_MS: "10000" };
    const child = spawn(bins["drop"]!, [], { env });
    let dropped = 0;
    const released: { at: number; kib: number }[] = [];
    let pending = "";
    child.stdout.on("data", (d: Buffer) => {
      if (String(d).includes("dropped")) dropped = Date.now();
    });
    child.stderr.on("data", (d: Buffer) => {
      const lines = (pending + String(d)).split("\n");
      pending = lines.pop() ?? "";
      for (const w of parseWindows(lines.join("\n"))) released.push({ at: Date.now(), kib: w.released });
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(code).toBe(0);
    expect(dropped).toBeGreaterThan(0);
    /* The bound, plus what a loaded runner may add; the program's own next wake is 10 s out. */
    const after = released.filter((r) => r.at >= dropped && r.at <= dropped + 16 * win + 3000);
    expect(Math.max(0, ...after.map((r) => r.kib))).toBeGreaterThanOrEqual(1024);
  }, 240_000);

  /* The same, for a server that goes quiet with no timer of its own: the owed trim has nothing to ride on but the loop's own sleep.
   * Not under ASan, for the reason above: ASan's allocator returns nothing to the OS on malloc_trim. */
  test.skipIf(sanitize)("returns it within the bound when only a listening socket is pending", async () => {
    const win = 200;
    const env = { ...process.env, SCR_HEAP_TRIM_MS: String(win), SCR_HEAP_TRIM_STAT: "1" };
    const child = spawn(bins["listen"]!, [], { env });
    const released: { at: number; kib: number }[] = [];
    let pending = "";
    child.stderr.on("data", (d: Buffer) => {
      const lines = (pending + String(d)).split("\n");
      pending = lines.pop() ?? "";
      for (const w of parseWindows(lines.join("\n"))) released.push({ at: Date.now(), kib: w.released });
    });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let out = "";
        child.stdout.on("data", (d: Buffer) => {
          out += String(d);
          const m = /port (\d+)\n/.exec(out);
          if (m) resolve(Number(m[1]));
        });
        child.on("close", (code) => reject(new Error(`the server ended early: ${String(code)}`)));
      });
      const ask = (): Promise<string> =>
        new Promise((resolve, reject) => {
          let reply = "";
          const socket = connect(port, "127.0.0.1", () => socket.write("go"));
          socket.on("data", (d: Buffer) => {
            reply += String(d);
          });
          socket.on("close", () => resolve(reply));
          socket.on("error", reject);
        });
      expect(await ask()).toBe("held 200\n");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const dropped = Date.now();
      expect(await ask()).toBe("dropped\n");
      await new Promise((resolve) => setTimeout(resolve, 16 * win + 3000));
      expect(Math.max(0, ...released.filter((r) => r.at >= dropped).map((r) => r.kib))).toBeGreaterThanOrEqual(1024);
    } finally {
      child.kill();
    }
  }, 240_000);

  test("a silent program with nothing owed wakes no more than without the gate", async () => {
    const run = async (gate: string): Promise<{ wakes: number; trims: number }> => {
      const env = { ...process.env, SCR_HEAP_TRIM_GATE: gate, SCR_HEAP_TRIM_STAT: "1", CHURN_TAIL_MS: "90000" };
      const child = spawn(bins["drop"]!, [], { env });
      let lines = 0;
      child.stdout.resume();
      child.stderr.on("data", (d: Buffer) => {
        lines += parseWindows(String(d)).length;
      });
      const switches = (): number =>
        Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(readFileSync(`/proc/${child.pid!}/status`, "utf8"))![1]);
      /* From 25 s the owed trim (16 s at the default window) has run; the program's own timer fires at 91 s. */
      await new Promise((resolve) => setTimeout(resolve, 25_000));
      const from = { wakes: switches(), trims: lines };
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      const out = { wakes: switches() - from.wakes, trims: lines - from.trims };
      await new Promise((resolve) => child.on("close", resolve));
      return out;
    };
    const [open, gated] = await Promise.all([run("0"), run("1")]);
    expect(gated.trims).toBe(0);
    expect(gated.wakes).toBeLessThanOrEqual(open.wakes + 2);
  }, 240_000);

  test("holds back the trims of a program that only ticks (an open gate fails here)", async () => {
    const open = await runArm(bins["ticks"]!, 30, { SCR_HEAP_TRIM_GATE: "0" });
    const gated = await runArm(bins["ticks"]!, 30);
    expect(open.stdout).toBe("ticks 30\n");
    expect(gated.stdout).toBe("ticks 30\n");
    /* The control: the ticks do arm a trim each. With the gate, 3 s of ticks hold at most one trim per 16 windows of 30 ms, plus startup. */
    expect(parseWindows(open.stderr).length).toBeGreaterThanOrEqual(20);
    expect(parseWindows(gated.stderr).length).toBeLessThanOrEqual(15);
  }, 240_000);
});
