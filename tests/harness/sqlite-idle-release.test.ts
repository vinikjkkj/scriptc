/* THE IDLE SEAM HANDS SQLITE'S PAGE CACHE BACK — AND SINCE 2026-10-10 IT
 * DOES SO BY DEFAULT.
 *
 * The feature landed 2026-10-03 (merge 040d22982, gated 6/6) measuring
 * -17.19 MiB private commit and -17.91 MiB working set on a 129.6 MB
 * database, and shipped OFF on the stated principle that a new runtime
 * default arrives after a feature's debut rather than with it. The
 * default was flipped to 1000 ms once that condition was met.
 *
 * WHY THIS FILE EXISTS AT ALL. The knob had no test. Its sibling
 * SCR_HEAP_TRIM_MS has tests/harness/heap-trim.test.ts; this one was
 * defended only by the measurements in its own commit messages, which no
 * gate re-runs. A default that ships ON with nothing exercising it is a
 * default the gate cannot defend, and flipping it without this file would
 * have been the change that most needed a test getting the least.
 *
 * THIS PINS THE MECHANISM, NOT THE MEGABYTES — the same decision
 * heap-trim.test.ts records, for the same reason. The bytes reclaimed
 * depend on the database, the host and the page cache's state; what is
 * deterministic is WHICH DECISION the seam takes, and every arm below
 * runs the SAME BINARY and differs only in environment.
 *
 * THE ARMS, and the middle one is the one that would have been red
 * yesterday:
 *   opted out (SCR_SQLITE_IDLE_RELEASE_MS=0) -- the negative control, and
 *     the pre-2026-10-10 default. The seam must print NOTHING.
 *   DEFAULT (the variable is not set at all) -- must release. This is the
 *     arm that tests the flip itself, and it is a check that HAS come out
 *     red: with the silent tail written as one long sleep it printed
 *     nothing, exactly like the opted-out arm, because the seam never got a
 *     second blocking turn. The fixture chunks the tail for that reason and
 *     its header carries the mechanism. Both directions were observed on
 *     one binary before this file was trusted.
 *   in use -- a connection queried inside the window must be DECLINED and
 *     say so. `released=0 inUse=0` and `released=0 inUse=N` are different
 *     readings, and only the second proves the last-use stamp is read
 *     rather than assumed. That distinction is what 8a507dfc1 found the
 *     feature's first shape could not make.
 *
 * The per-connection lines are gated on the SCR_SQLITE_IDLE_STAT env var
 * alone. The aggregate `window=` line is behind the compile-time
 * SCR_ASYNC_STAT, so nothing here depends on a special build.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const src = join(repoRoot, "tests/fixtures/sqlite-idle/pagecache.ts");

interface Decision {
  readonly idleMs: number;
  readonly released: boolean;
}

function parseDecisions(stderr: string): Decision[] {
  const out: Decision[] = [];
  for (const line of stderr.split("\n")) {
    const m = /^\[sqlidle] db=.* idleMs=(\d+) (RELEASED|IN-USE, kept)$/.exec(line.trim());
    if (m) out.push({ idleMs: Number(m[1]), released: m[2] === "RELEASED" });
  }
  return out;
}

describe("the idle seam releases SQLite's page cache, by default, and says which it kept", () => {
  const key = createHash("sha256")
    .update(readFileSync(src))
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const dir = join(cacheDir, `sqlite-idle-${key}`);
  let bin = "";

  async function runArm(
    tag: string,
    env: Readonly<Record<string, string>>,
    fixture: Readonly<Record<string, string>> = {}
  ): Promise<{ stdout: string; stderr: string }> {
    /* A fresh database per arm: a cache warmed by a previous arm would
     * make "it released something" true for the wrong reason. */
    const db = join(dir, `${tag}.sqlite`);
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(db + suffix, { force: true });
    }
    const { stdout, stderr } = await execFileAsync(bin, [db], {
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        SCR_SQLITE_IDLE_STAT: "1",
        SQLIDLE_ROWS: "4000",
        SQLIDLE_TAIL_MS: "2500",
        SQLIDLE_STEP_MS: "100",
        SQLIDLE_TOUCH_MS: "0",
        ...fixture,
        ...env,
      },
    });
    return { stdout: stdout.replace(/\r\n/g, "\n"), stderr };
  }

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    const result = await compile(src, {
      outPath: join(dir, exeName("pagecache")),
      outDir: dir,
      sanitize,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    bin = result.binaryPath;
  }, 300_000);

  /* GREEN BY CONSTRUCTION, FOR TWO INDEPENDENT REASONS, and this arm does
   * not discriminate between them. win==0 returns before the seam can do
   * anything (scr_async.c:2599) -- that is the opt-out working. But a tail
   * that produced no blocking turn would print nothing EITHER, which is how
   * this file first shipped: the arm below read exactly the same as this one
   * AFTER the flip, not only before it. It is kept because a non-empty
   * stderr here would be a real defect, not because an empty one proves the
   * opt-out. The arm that carries the flip is the next one. */
  test("opted out prints no decisions at all", async () => {
    const { stdout, stderr } = await runArm("off", { SCR_SQLITE_IDLE_RELEASE_MS: "0" });
    expect(stdout).toBe("pagecache 4000 0\ndone\n");
    expect(parseDecisions(stderr)).toEqual([]);
  }, 240_000);

  test("the DEFAULT releases an untouched connection, with no variable set", async () => {
    /* SCR_SQLITE_IDLE_RELEASE_MS is deliberately absent here. Removing it
     * from the inherited environment matters: a parent that exported it
     * would make this arm measure the parent's choice, not the default. */
    const clean: Record<string, string | undefined> = { ...process.env };
    delete clean["SCR_SQLITE_IDLE_RELEASE_MS"];
    const db = join(dir, "default.sqlite");
    for (const suffix of ["", "-wal", "-shm"]) rmSync(db + suffix, { force: true });
    const { stdout, stderr } = await execFileAsync(bin, [db], {
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...clean,
        SCR_SQLITE_IDLE_STAT: "1",
        SQLIDLE_ROWS: "4000",
        SQLIDLE_TAIL_MS: "2500",
        SQLIDLE_STEP_MS: "100",
        SQLIDLE_TOUCH_MS: "0",
      },
    });
    expect(stdout.replace(/\r\n/g, "\n")).toBe("pagecache 4000 0\ndone\n");
    const decisions = parseDecisions(stderr);
    /* A 2500 ms silent tail CHUNKED at 100 ms over the 1000 ms default.
     * The chunk is what makes this arm work at all: the seam only runs on a
     * turn where the loop is about to block, and the first such turn merely
     * arms the deadline, so ONE long sleep yields exactly one blocking turn
     * and zero decisions -- measured, see the fixture header. At 100 ms the
     * tail is 25 blocking turns, the deadline falls due on the tenth, and
     * what the arm depends on is that COUNT, not a latency: under load the
     * turns arrive later and the count is unchanged. The chunk must stay
     * below the window, and the tail at least one chunk above it.
     * One decision is enough to pin the flip; asserting two would be
     * asserting the scheduler. */
    expect(decisions.length).toBeGreaterThanOrEqual(1);
    expect(decisions.every((d) => d.released)).toBe(true);
    /* Nothing was released early: an untouched connection in a 1000 ms
     * window has been idle at least that long. */
    for (const d of decisions) expect(d.idleMs).toBeGreaterThanOrEqual(1000);
  }, 240_000);

  test("a connection queried inside the window is declined, not released", async () => {
    const { stdout, stderr } = await runArm(
      "inuse",
      { SCR_SQLITE_IDLE_RELEASE_MS: "400" },
      { SQLIDLE_TOUCH_MS: "50", SQLIDLE_TAIL_MS: "2000" }
    );
    expect(stdout.startsWith("pagecache 4000 ")).toBe(true);
    expect(stdout.endsWith("done\n")).toBe(true);
    const decisions = parseDecisions(stderr);
    /* The positive control for the stamp: the seam must have been reached
     * AND must have seen the connection as recently used. */
    expect(decisions.length).toBeGreaterThanOrEqual(1);
    const kept = decisions.filter((d) => !d.released);
    expect(kept.length).toBeGreaterThanOrEqual(1);
    /* And a kept connection is kept for the stated reason: it was touched
     * inside the window it was judged against.
     *
     * toBeLessThanOrEqual, NOT toBeLessThan, and the boundary is the whole
     * reason. The branch admits idleMs < 400.0 (scr_sqlite.c:431) but the
     * line prints it through %.0f, which ROUNDS -- so a true 399.6 arrives
     * here as "400" and a strict < would fail on a decision the runtime took
     * correctly. Observed idle is 0 ms (the seam runs in the same turn as
     * the touch), so this boundary is practically unreachable; it is spelled
     * faithfully anyway, because the assertion should fail when the STAMP is
     * broken and never because of a printf. */
    for (const d of kept) expect(d.idleMs).toBeLessThanOrEqual(400);
  }, 240_000);

  /* The quiet release: a silence of one long sleep, so the only turns are the loop's own trim wakes. The connection is released once, 6 s after
   * its last statement and before that trim; a shorter silence and an open transaction are left alone. glibc only, the trim is. */
  const quietLines = (stderr: string): number[] =>
    [...stderr.matchAll(/^\[sqlidle] db=.* idleMs=(\d+) cache=\d+ QUIET-RELEASED$/gm)].map((m) => Number(m[1]));
  const glibc = process.platform === "linux" && !sanitize;

  test.skipIf(!glibc)("a silence of 9 s releases once, 6 s after the last statement", async () => {
    const { stdout, stderr } = await runArm("quiet", {}, { SQLIDLE_TAIL_MS: "9000", SQLIDLE_STEP_MS: "9000" });
    expect(stdout).toBe("pagecache 4000 0\ndone\n");
    const at = quietLines(stderr);
    expect(at).toHaveLength(1);
    expect(at[0]).toBeGreaterThanOrEqual(6000);
  }, 240_000);

  test.skipIf(!glibc)("a silence of 3 s releases nothing on the quiet path", async () => {
    const { stderr } = await runArm("short", {}, { SQLIDLE_TAIL_MS: "3000", SQLIDLE_STEP_MS: "3000" });
    expect(quietLines(stderr)).toEqual([]);
  }, 240_000);

  test.skipIf(!glibc)("a connection inside a transaction is left alone", async () => {
    const { stdout, stderr } = await runArm("txn", {}, { SQLIDLE_TAIL_MS: "9000", SQLIDLE_STEP_MS: "9000", SQLIDLE_HOLD_TXN: "1" });
    expect(stdout).toBe("pagecache 4000 0\ndone\n");
    expect(quietLines(stderr)).toEqual([]);
  }, 240_000);
});
