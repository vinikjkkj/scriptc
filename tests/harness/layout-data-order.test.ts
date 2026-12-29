/* --layout-order also orders the program's STRING LITERALS (immortal ScrStr constants in .rodata): the literals the ranked functions (and the data
 * tables) mention come first, a literal only an unranked function mentions comes after every other one. The REST app's 2.2 MB of literals is 97%
 * resident because the executed code touches every 64 KiB fault-around window of it; clustering the hot literals leaves the cold ones' windows
 * unmapped (a planted program below reads the residency straight from /proc/<pid>/pagemap).
 *
 *   - THE ORDER: C and LLVM, GNU ld's section ordering and ld.lld's symbol ordering: every hot literal precedes every cold-only literal in
 *     the binary (nm -n), the output is unchanged, and the PLAIN build of the same program does not (the control that the test can tell the
 *     two apart, on each backend);
 *   - THE RESIDENCY: with the LLVM lane the ordered binary maps
 *     fewer literal pages than the plain one while it runs, and a literal no executed code reads is not resident in either (positive control). */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, statfsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { linkerOrders, lldPresent, requireLinkOrder } from "./linker-orders.js";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");

/** `count` functions, each over its own 9 KB literal; the odd ones are called (hot), the even ones never (cold), so the plain order interleaves them.
 * Which half runs is picked at run time from ONE array of all 40: nothing in the source sets a hot function apart from a cold one, so neither
 * backend's plain build can happen to put the hot literals first. */
function program(count = 40): { src: string; hot: string[] } {
  const hot: string[] = [];
  const names: string[] = [];
  const lines: string[] = [];
  let seed = 12345;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed;
  };
  for (let i = 0; i < count; i++) {
    let lit = "";
    for (let k = 0; k < 9000; k++) lit += "abcdefghij"[rnd() % 10];
    const name = "f" + i;
    names.push(name);
    if (i % 2 === 1) hot.push(name);
    lines.push(`function ${name}(): number { return "${lit}".length; }`);
  }
  lines.push("let total = 0;");
  lines.push(`const fns = [${names.join(",")}];`);
  lines.push("for (let i = process.argv.length > 99 ? 0 : 1; i < fns.length; i += 2) total += fns[i]!();");
  lines.push("console.log(total);");
  lines.push('setTimeout(() => { console.log("done"); }, 4000);');
  return { src: lines.join("\n") + "\n", hot };
}

requireLinkOrder();

describe.skipIf(!linkerOrders)("data literals follow the layout order", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-dataorder-test-"));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  const { src, hot } = program();
  const entry = join(dir, "app.ts");
  writeFileSync(entry, src);
  const order = join(dir, "order.txt");
  writeFileSync(order, hot.map((h) => `sc_f_${h}`).join("\n") + "\nsc_f__x25_main\nsc_f__x25_init_0\n");
  const build = (backend: "c" | "llvm", out: string, ordered: boolean, env: Record<string, string> = {}, from = { entry, order }): void => {
    const r = spawnSync(process.execPath, [cli, "build", from.entry, "--backend", backend, ...(ordered ? ["--layout-order", from.order] : []), "-o", out], {
      cwd: dir,
      encoding: "utf8",
      timeout: 600_000,
      env: { ...process.env, SCRIPTC_NO_CACHE: "0", SCRIPTC_CACHE_DIR: cache, ...env },
    });
    expect(r.status, r.stderr).toBe(0);
  };
  /** Literal symbols (the 9 KB ones) in address order, tagged by what the program's source says about them: lengths are all 9000, so the tag
   * comes from the order of definition: cold literals are interned from functions f0, f2, ... and hot ones from f1, f3, ... */
  const literalOrder = (bin: string): { sym: string; n: number }[] =>
    execFileSync("nm", ["-n", "-S", "-t", "d", bin], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.split(" "))
      .filter((p) => p.length === 4 && /^sc_lit_\d+$/.test(p[3]!) && Number(p[1]) >= 9000)
      .map((p) => ({ sym: p[3]!, n: Number(/\d+/.exec(p[3]!.slice(7))![0]) }));
  // interning order is the module's function order: literal k belongs to function k (cold for even k, hot for odd k)
  const isHot = (n: number): boolean => n % 2 === 1;
  const hotBeforeCold = (bin: string): boolean => {
    const seq = literalOrder(bin);
    expect(seq.length).toBe(40);
    const lastHot = seq.map((s) => isHot(s.n)).lastIndexOf(true);
    const firstCold = seq.map((s) => isHot(s.n)).indexOf(false);
    return lastHot < firstCold;
  };
  const kinds: [string, Record<string, string>][] = [["GNU ld section ordering (or lld when ld is old)", {}]];
  if (lldPresent) kinds.push(["ld.lld symbol ordering", { SCRIPTC_LAYOUT_FORCE_LLD: "1" }]);
  kinds.push(["GNU ld linker script", { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1" }]);

  for (const backend of ["c", "llvm"] as const) {
    for (const [label, env] of kinds) {
      test(`${backend}: ${label}: every hot literal precedes every cold-only one, which the plain build does not do, the output is unchanged`, () => {
        const plain = join(dir, `plain-${backend}-${label.length}`);
        const ord = join(dir, `ord-${backend}-${label.length}`);
        build(backend, plain, false, env);
        build(backend, ord, true, env);
        const o1 = spawnSync(plain, [], { encoding: "utf8", timeout: 60_000 });
        const o2 = spawnSync(ord, [], { encoding: "utf8", timeout: 60_000 });
        expect(o2.stdout).toBe(o1.stdout);
        expect(o2.status).toBe(0);
        expect(hotBeforeCold(plain), "control: the plain build does not already put the hot literals first").toBe(false);
        expect(hotBeforeCold(ord)).toBe(true);
      }, 600_000);
    }
  }

  /** The pages from the first 9 KB literal to the last, in a running process: [resident, total], read from /proc/<pid>/pagemap while it waits in setTimeout. */
  const residency = async (bin: string): Promise<{ resident: number; pages: number }> => {
    const lits = execFileSync("nm", ["-n", "-S", "-t", "d", bin], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.split(" "))
      .filter((p) => p.length === 4 && /^sc_lit_\d+$/.test(p[3]!) && Number(p[1]) >= 9000);
    const first = Number(lits[0]![0]);
    const end = Number(lits[lits.length - 1]![0]) + Number(lits[lits.length - 1]![1]);
    const child = spawn(bin, [], { stdio: "ignore", env: { ...process.env, SCR_IDLE_ROM: "0" } });
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const maps = readFileSync(`/proc/${child.pid}/maps`, "utf8").split("\n");
      const name = bin.split("/").pop()!;
      const head = maps.map((l) => /^([0-9a-f]+)-[0-9a-f]+ \S+ 0+ \S+ \S+\s+(.*)$/.exec(l)).find((m) => m !== null && m[2]!.endsWith(name));
      expect(head, "the first mapping of the binary").toBeTruthy();
      const base = parseInt(head![1]!, 16);
      const bias = first >= base ? 0 : base; // nm prints offsets for a position-independent binary
      const fd = openSync(`/proc/${child.pid}/pagemap`, "r");
      let resident = 0;
      let pages = 0;
      const buf = Buffer.alloc(8);
      for (let va = Math.floor((bias + first) / 4096) * 4096; va < bias + end; va += 4096) {
        readSync(fd, buf, 0, 8, (va / 4096) * 8);
        pages++;
        if ((buf.readBigUInt64LE(0) >> 63n) & 1n) resident++;
      }
      return { resident, pages };
    } finally {
      child.kill("SIGTERM");
    }
  };
  /* THE RESIDENCY FIGURE IS READ FROM TMPFS, over 120 literals. On a disk file system the page cache may hold the file in large folios and one fault
   * maps a whole folio, cold literals included (measured: the ordered binary of the 40-literal program read 78 pages of 89 from disk, 56..71 from
   * tmpfs). On tmpfs a fault maps at most its own 64 KiB window, and the arithmetic of the worst case is: 60 hot literals x 9 KB = 540 KB = 132
   * pages, about 10 pages of other data the program reads between them and the cold ones, and at most 15 pages of window rounding at each end:
   * 172 of about 265 pages, under the limit of 75% (198). The plain build has a hot literal in every window and maps all 265. */
  const TMPFS_MAGIC = 0x01021994;
  let shm = "";
  /** A copy of the binary on the tmpfs at /dev/shm, in a directory of this file's own; throws when there is none, it is full or it is noexec. */
  const onTmpfs = (bin: string): string => {
    if (statfsSync("/dev/shm").type !== TMPFS_MAGIC) throw new Error("/dev/shm is not a tmpfs");
    if (shm === "") shm = mkdtempSync("/dev/shm/scriptc-dataorder-");
    const copy = join(shm, bin.split("/").pop()!);
    copyFileSync(bin, copy);
    chmodSync(copy, 0o755);
    accessSync(copy, constants.X_OK); // fails on a noexec mount
    return copy;
  };
  afterAll(() => {
    if (shm !== "") rmSync(shm, { recursive: true, force: true }); // the directory this file made above
  });
  test("residency (LLVM lane): the ordered binary maps fewer literal pages than the plain one, and the plain one maps them all (positive control)", async (ctx) => {
    const many = program(120);
    const from = { entry: join(dir, "many.ts"), order: join(dir, "many-order.txt") };
    writeFileSync(from.entry, many.src);
    writeFileSync(from.order, many.hot.map((h) => `sc_f_${h}`).join("\n") + "\nsc_f__x25_main\nsc_f__x25_init_0\n");
    const plain = join(dir, "res-plain");
    const ord = join(dir, "res-ord");
    build("llvm", plain, false, {}, from);
    build("llvm", ord, true, {}, from);
    let plainRun: string;
    let ordRun: string;
    try {
      plainRun = onTmpfs(plain);
      ordRun = onTmpfs(ord);
    } catch (e) {
      // no other place gives a figure that means anything, so the test does not run there; our CI has tmpfs and a miss there is an error
      const why = `no executable tmpfs to run from: ${(e as Error).message}`;
      if (process.env["GITHUB_ACTIONS"] === "true") throw new Error(why);
      console.warn(`layout-data-order: residency NOT CHECKED, ${why}`);
      ctx.skip(why);
      return;
    }
    const a = await residency(plainRun);
    const b = await residency(ordRun);
    // plain: the alternating cold/hot literals put a touched literal in every 64 KiB window, so fault-around maps all of their pages
    expect(a.resident).toBe(a.pages);
    // ordered: the hot literals share the first windows; the cold ones (never read) stay unmapped
    expect(b.resident, `${b.resident} of ${b.pages} pages, plain ${a.resident}`).toBeLessThan(a.resident * 0.75);
  }, 600_000);
});

/* Outside the block above: it needs nm and no linker that can order, so it runs on every Linux lane. */
describe.skipIf(process.platform !== "linux")("string literals are constant data", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-constlit-test-"));
  const entry = join(dir, "app.ts");
  writeFileSync(entry, program().src);
  for (const backend of ["c", "llvm"] as const) {
    test(`${backend}: every literal symbol is read-only data (nm: r), none in a writable section`, () => {
      const bin = join(dir, `const-${backend}`);
      const r = spawnSync(process.execPath, [cli, "build", entry, "--backend", backend, "-o", bin], { cwd: dir, encoding: "utf8", timeout: 600_000, env: { ...process.env, SCRIPTC_CACHE_DIR: join(dir, "cache") } });
      expect(r.status, r.stderr).toBe(0);
      const kinds = execFileSync("nm", [bin], { encoding: "utf8" })
        .split("\n")
        .map((l) => l.split(" "))
        .filter((p) => p.length === 3 && /^sc_lit_\d+$/.test(p[2]!))
        .map((p) => p[1]!.toLowerCase());
      expect(kinds.length).toBeGreaterThanOrEqual(40);
      expect([...new Set(kinds)]).toEqual(["r"]);
    }, 600_000);
  }
});
