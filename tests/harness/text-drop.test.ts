/* THE FIRST IDLE SEAM AFTER STARTUP DROPS THE PROGRAM'S OWN EXECUTABLE TEXT ONCE -- AND SAYS SO.
 *
 * scr_async.c's sleep seam calls MADV_DONTNEED on the executable's r-xp mappings once, at the second idle seam (SCR_TEXT_DROP_AFTER_MS = 0 of loop time; it was 200 ms until the REST start-up peak was measured to sit just before the drop) (Linux/glibc only). The pages stay in the page cache and fault back in on use: this lowers the
 * process's resident set, not system memory. The measured effect (redis bench: peak RSS 116.7 -> 104.8 MiB) is in the
 * commit; what is pinned HERE is the mechanism, deterministically:
 *
 *   knob on  -- exactly one `[textdrop] drop #1` line from a 500 ms program (the first drop lands at the second idle seam and the next is due 500 ms later, past the program's end), with a residency after the drop no larger than before;
 *   the repeat interval -- a program with idle seams for ~1.6 s drops again by default (the interval is 500 ms), and exactly once when SCR_TEXT_DROP_EVERY_MS=2000 (the previous default) or 0;
 *   SCR_TEXT_DROP=0 -- prints nothing at all (the negative control: a drop that found nothing still prints);
 *   a short program that exits before the delay pays nothing: no line even with the stat knob on;
 *   stdout is identical in every arm.
 */
import { execFile } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const linux = process.platform === "linux";

/** What Node prints for tests/fixtures/text-drop/wide.ts. */
const WIDE_STDOUT = [
  "{",
  "  \"a\": [",
  "    1,",
  "    2,",
  "    3",
  "  ],",
  "  \"b\": {",
  "    \"c\": \"d\",",
  "    \"e\": 1.5e+300",
  "  }",
  "}",
  "ab-<123> a.b.c. 2026",
  "1970-01-01T00:00:00.000Z 1798538400000 5",
  "1,2,3 6",
  "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824 EfatjsUqKYSrqv18O1FlA3hcIHI= 9dd4e461268c8034f5c8564e155c67a6",
  "b60090e3052297ae 16",
  "secret message",
  "300 zz",
  "got 5",
  "1 2 1267650600228229401496703205376 1234567.89 ff",
  "a 1 {\"b\":2} { deep: [ { n: 1 } ] }",
  "aGVsbG8= STRASSE a%20b%26c ?q=1",
  "wide 3",
  "",
].join("\n");

async function build(name: string): Promise<string> {
  const dir = join(cacheDir, `text-drop-${sanitize ? "san" : "plain"}`);
  mkdirSync(dir, { recursive: true });
  const result = await compile(join(repoRoot, "tests/fixtures/text-drop", `${name}.ts`), {
    outPath: join(dir, exeName(name)),
    outDir: dir,
    sanitize,
  });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return result.binaryPath;
}

/** A copy of the binary on the tmpfs at /dev/shm, in a directory of this file's own; throws when there is none, it is full or it is noexec. */
const TMPFS_MAGIC = 0x01021994;
let shm = "";
function onTmpfs(bin: string): string {
  if (statfsSync("/dev/shm").type !== TMPFS_MAGIC) throw new Error("/dev/shm is not a tmpfs");
  shm = mkdtempSync("/dev/shm/scriptc-textdrop-");
  const copy = join(shm, exeName("wide"));
  copyFileSync(bin, copy);
  chmodSync(copy, 0o755);
  accessSync(copy, constants.X_OK); // fails on a noexec mount
  return copy;
}

async function run(bin: string, env: Record<string, string>): Promise<{ stdout: string; lines: string[] }> {
  const { stdout, stderr } = await execFileAsync(bin, [], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
  return { stdout: stdout.replace(/\r\n/g, "\n"), lines: stderr.split("\n").filter((l) => l.startsWith("[textdrop]")) };
}

describe.skipIf(!linux)("the text drop fires once at the first idle seam, behind a knob", () => {
  let idle = "";
  let short = "";
  let idleLong = "";
  let faultBurst = "";
  let early = "";
  let wide = "";
  beforeAll(async () => {
    idle = await build("idle");
    short = await build("short");
    idleLong = await build("idle-long");
    faultBurst = await build("fault-burst");
    early = await build("early");
    wide = await build("wide");
  }, 300_000);
  afterAll(() => {
    if (shm !== "") rmSync(shm, { recursive: true, force: true }); // the directory this file made above
  });

  test("on: exactly one line, residency does not grow", async () => {
    const r = await run(idle, { SCR_TEXT_DROP_STAT: "1" });
    expect(r.stdout).toBe("done 5\n");
    expect(r.lines).toHaveLength(1);
    const m = /drop #1 mappings=(\d+) exeTextKiB (\d+)->(\d+)/.exec(r.lines[0]!);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(1);
    expect(Number(m![3])).toBeLessThanOrEqual(Number(m![2]));
  });

  /* THE DROP'S RANGES HIT THE PROGRAM: a program that ran much of its text is left with at least 128 KiB (two 64 KiB fault-around windows) less
   * of it resident; a drop that returns nothing reads before == after and fails.
   * Why the earlier form (after < before) went red with a working drop: the fixture's whole executable text was about 164 KiB, all resident at
   * the drop, and `after` is read by a /proc scan whose own code faults back in. On a disk filesystem whose page cache holds the file in large
   * folios one such fault can map the whole segment again, so the line read 164->164. Hence a larger program, run from tmpfs (/dev/shm: small
   * pages, so a fault brings back its 64 KiB window and no more). */
  test("on: a program that ran much of its text is left with less of it resident", async (ctx) => {
    let bin: string;
    try {
      bin = onTmpfs(wide);
    } catch (e) {
      // no other place gives a figure that means anything, so the test does not run there; our CI has tmpfs and a miss there is an error
      const why = `no executable tmpfs to run from: ${(e as Error).message}`;
      if (process.env["GITHUB_ACTIONS"] === "true") throw new Error(why);
      console.warn(`text-drop: residency NOT CHECKED, ${why}`);
      ctx.skip(why);
      return;
    }
    const r = await run(bin, { SCR_TEXT_DROP_STAT: "1" });
    expect(r.stdout).toBe(WIDE_STDOUT);
    const m = /drop #1 mappings=(\d+) exeTextKiB (\d+)->(\d+)/.exec(r.lines[0] ?? "");
    expect(m).not.toBeNull();
    expect(Number(m![3]), r.lines[0]).toBeLessThanOrEqual(Number(m![2]) - 128);
  });

  test("the repeat interval defaults to 500 ms: a 1.6 s program drops again, and 2000 or 0 drops once", async () => {
    const dflt = await run(idleLong, { SCR_TEXT_DROP_STAT: "1" });
    expect(dflt.stdout).toBe("done 16\n");
    expect(dflt.lines.length).toBeGreaterThanOrEqual(2);
    expect(dflt.lines.length).toBeLessThanOrEqual(4);
    expect(dflt.lines[1]).toContain("drop #2");
    for (const every of ["2000", "0"]) {
      const r = await run(idleLong, { SCR_TEXT_DROP_STAT: "1", SCR_TEXT_DROP_EVERY_MS: every });
      expect(r.stdout).toBe("done 16\n");
      expect(r.lines, `SCR_TEXT_DROP_EVERY_MS=${every}`).toHaveLength(1);
    }
  });

  test("a fault burst past the budget drops again between timer intervals, and SCR_TEXT_DROP_FAULTS=0 does not", async () => {
    /* the timer interval is pushed out of reach, so only the fault trigger (default 256 minor faults per drop) can repeat the drop */
    const on = await run(faultBurst, { SCR_TEXT_DROP_STAT: "1", SCR_TEXT_DROP_EVERY_MS: "100000" });
    expect(on.stdout).toBe("done 30 30\n");
    expect(on.lines.length).toBeGreaterThanOrEqual(3);
    expect(on.lines[1]).toContain("drop #2");
    /* the negative control: the same program with the budget off drops once */
    const off = await run(faultBurst, { SCR_TEXT_DROP_STAT: "1", SCR_TEXT_DROP_EVERY_MS: "100000", SCR_TEXT_DROP_FAULTS: "0" });
    expect(off.stdout).toBe("done 30 30\n");
    expect(off.lines).toHaveLength(1);
  });

  test("the first drop does not wait 200 ms: a 150 ms program that idles three times drops once", async () => {
    const r = await run(early, { SCR_TEXT_DROP_STAT: "1" });
    expect(r.stdout).toBe("done 3\n");
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain("drop #1");
    /* the negative control: the old delay, built in, would print nothing for this program; SCR_TEXT_DROP=0 prints nothing now */
    const off = await run(early, { SCR_TEXT_DROP: "0", SCR_TEXT_DROP_STAT: "1" });
    expect(off.lines).toHaveLength(0);
  });

  test("SCR_TEXT_DROP=0 prints nothing (the negative control)", async () => {
    const r = await run(idle, { SCR_TEXT_DROP: "0", SCR_TEXT_DROP_STAT: "1" });
    expect(r.stdout).toBe("done 5\n");
    expect(r.lines).toHaveLength(0);
  });

  test("a short program pays nothing", async () => {
    const r = await run(short, { SCR_TEXT_DROP_STAT: "1" });
    expect(r.stdout).toBe("short\n");
    expect(r.lines).toHaveLength(0);
  });
});
