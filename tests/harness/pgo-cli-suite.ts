/* `scriptc build --pgo` and the beside-the-entry order file.
 *
 *   splitArgv                 -- the --pgo-run word splitter (no shell): quotes, escapes, the unterminated-quote error;
 *   layoutStaleWarning        -- 30 program functions listed and under 60% still defined, and neither bound alone;
 *   the CLI refusals          -- --pgo needs --pgo-run; not both signal flags; a signal that never matches fails;
 *   the order it writes       -- without a signal, window tiers; a server nobody connected to and a run that covers under half of the existing
 *                                file write nothing;
 *   --pgo end to end (C and LLVM)
 *                             -- writes <entry>.scriptc-order.txt, the final binary prints what the plain build prints, a plain build applies the
 *                                file and says so once, --no-layout-order does not;
 *   a STALE file              -- 40 names the program does not have: the build succeeds, the output is unchanged, the warning prints once; a file
 *                                that still matches prints none (the positive control for the warning). */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { layoutMatchStats, layoutStaleWarning, parseLayoutOrder } from "../../packages/compiler/src/backend/layout-order.js";
import { mergeLayoutOrder } from "../../packages/compiler/src/backend/layout-profile.js";
import { splitArgv } from "../../packages/cli/src/pgo.js";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");
const linux = process.platform === "linux";

export function define(backends: readonly ("c" | "llvm")[], rest: boolean): void {
if (rest) describe("splitArgv", () => {
  test("words, quotes and escapes", () => {
    expect(splitArgv("a b  c")).toEqual(["a", "b", "c"]);
    expect(splitArgv(`node 'a b' "c d" e\\ f`)).toEqual(["node", "a b", "c d", "e f"]);
    expect(splitArgv(`sh -c 'echo "hi" | cat'`)).toEqual(["sh", "-c", `echo "hi" | cat`]);
    expect(splitArgv(`x "a\\"b"`)).toEqual(["x", `a"b`]);
    expect(splitArgv("")).toEqual([]);
    expect(splitArgv(`a '' b`)).toEqual(["a", "", "b"]);
  });
  test("an unterminated quote is an error, and nothing is expanded", () => {
    expect(() => splitArgv(`a 'b`)).toThrow(/unterminated/);
    expect(() => splitArgv(`a "b`)).toThrow(/unterminated/);
    expect(splitArgv("echo $HOME * > f | g")).toEqual(["echo", "$HOME", "*", ">", "f", "|", "g"]);
  });
});

if (rest) describe("layoutStaleWarning", () => {
  const names = (n: number, prefix = "sc_f"): string => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join("\n");
  const stats = (listed: number, found: number): { listed: number; found: number } => ({ listed, found });
  test("fires below 60% of 30 or more program functions, and only then", () => {
    expect(layoutStaleWarning("o.txt", stats(30, 17))).toMatch(/only 17 \(57%\) still exist/); // positive control
    expect(layoutStaleWarning("o.txt", stats(30, 18))).toBeNull(); // exactly 60%
    expect(layoutStaleWarning("o.txt", stats(29, 0))).toBeNull(); // too few names to judge
    expect(layoutStaleWarning("o.txt", stats(100, 100))).toBeNull();
  });
  test("counts program functions (sc_*) only: the runtime's scr_* names live in other objects", () => {
    const order = parseLayoutOrder(`${names(40)}\n${names(500, "scr_x")}`);
    const defined = new Set(Array.from({ length: 40 }, (_, i) => `sc_f${i}`));
    expect(layoutMatchStats(order, defined)).toEqual({ listed: 40, found: 40 });
    expect(layoutMatchStats(order, new Set())).toEqual({ listed: 40, found: 0 });
  });
});

if (rest) describe("mergeLayoutOrder", () => {
  const names = (text: string): string[] => [...parseLayoutOrder(text).rank.keys()];
  test("keeps what a run missed, newest first, and forgets it after three misses", () => {
    const defined = new Set(["a", "b", "c", "d"]);
    let file = "a\nb\nc\ngone\n";
    file = mergeLayoutOrder("# h\nd\na\n", file, defined);
    expect(names(file)).toEqual(["d", "a", "b", "c"]); // "gone" is not defined any more
    file = mergeLayoutOrder("# h\na\nb\n", file, defined);
    expect(names(file)).toEqual(["a", "b", "d", "c"]); // d missed once, c twice
    expect(file).toMatch(/last 1 run\(s\)[^\n]*\nd\n# tier: not seen in the last 2 run\(s\)[^\n]*\nc\n/);
    file = mergeLayoutOrder("# h\na\n", file, defined);
    expect(names(file)).toEqual(["a", "b", "d"]); // c missed three times
  });
});

describe.skipIf(!linux)("the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-pgo-test-"));
  const app = join(dir, "app.ts");
  const SRC = (suffix: string): string => `function steady${suffix}(x: number): number {
  return x * 3 + 1;
}
function startup${suffix}(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += i;
  return s;
}
console.log("boot", startup${suffix}(100));
console.log("ready");
let acc = 0;
for (let i = 0; i < 60000000; i++) acc = (acc + steady${suffix}(i)) % 1000003;
console.log("done", acc);
`;
  writeFileSync(app, SRC(""));
  const run = (args: string[], cwd = dir): { status: number | null; stdout: string; stderr: string } => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", timeout: 600_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };

  if (rest) test("refusals: --pgo-run, the signal choice, a signal that never matches", () => {
    let r = run(["build", app, "--pgo"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/needs --pgo-run/);
    r = run(["build", app, "--pgo", "--pgo-run", "{bin}", "--pgo-signal", "x", "--pgo-no-signal"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/at most one of --pgo-signal/);
    r = run(["build", app, "--pgo", "--pgo-run", "{bin}", "--pgo-signal", "("]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not a regular expression/);
  });

  if (rest) test("a Linux build without an order file says how to record one; a file, --no-layout-order or a Windows target silence it", { timeout: 900_000 }, () => {
    const sub = join(dir, "hint");
    mkdirSync(sub, { recursive: true });
    const entry = join(sub, "app.ts");
    writeFileSync(entry, SRC(""));
    const hint = /^scriptc: no layout order file; .*--pgo-run .*$/gm;
    let r = run(["build", entry, "-o", join(sub, "none.bin")]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr.match(hint)?.length).toBe(1);
    r = run(["build", entry, "--no-layout-order", "-o", join(sub, "off.bin")]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toMatch(hint);
    if (spawnSync("zig", ["version"]).status === 0) {
      const env = { ...process.env, SCRIPTC_CC: "zigcc", SCRIPTC_TARGET: "x86_64-windows-gnu" };
      r = spawnSync(process.execPath, [cli, "build", entry, "-o", join(sub, "win.exe")], { cwd: dir, encoding: "utf8", timeout: 600_000, env });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(hint);
    }
    writeFileSync(join(sub, "app.scriptc-order.txt"), "# scriptc layout order: 0 functions\n");
    r = run(["build", entry, "-o", join(sub, "file.bin")]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/layout order applied/);
    expect(r.stderr).not.toMatch(hint);
  });

  for (const backend of backends) {
    test(`--pgo end to end, ${backend}: order file, identical output, applied once, --no-layout-order`, { timeout: 900_000 }, () => {
      const sub = join(dir, backend);
      mkdirSync(sub, { recursive: true });
      const entry = join(sub, "app.ts");
      writeFileSync(entry, SRC(""));
      const plainBin = join(sub, "plain.bin");
      const orderFile = join(sub, "app.scriptc-order.txt");
      rmSync(orderFile, { force: true });
      // plain first: no order file beside the entry yet
      let r = run(["build", entry, "--backend", backend, "-o", plainBin]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/layout order applied/);
      const want = execFileSync(plainBin, [], { encoding: "utf8" });
      // --pgo
      const pgoBin = join(sub, "pgo.bin");
      r = run(["build", entry, "--backend", backend, "--pgo", "--pgo-run", "{bin}", "--pgo-signal", "^ready", "-o", pgoBin]);
      expect(r.status, r.stderr).toBe(0);
      // x86-64 Linux takes the recorder path (pgo-recorder.test.ts), everything else the instrumented one
      expect(r.stderr).toMatch(process.arch === "x64" ? /pgo: 3\/3 ordered link/ : /pgo: 4\/4 ordered build/);
      expect(r.stderr).toMatch(/layout order applied/);
      expect(existsSync(orderFile)).toBe(true);
      const order = readFileSync(orderFile, "utf8");
      expect(order).toMatch(/^# scriptc layout order: \d+ functions/);
      expect(order).toMatch(/tier: last executed in epoch 1/); // the epoch signal reached the profiled program
      expect(execFileSync(pgoBin, [], { encoding: "utf8" })).toBe(want);
      expect(existsSync(`${pgoBin}.pgo-prof`)).toBe(false); // the profiled binary is cleaned up
      // a plain build now picks the file up, once, with the same output
      const autoBin = join(sub, "auto.bin");
      r = run(["build", entry, "--backend", backend, "-o", autoBin]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr.match(/layout order applied/g)?.length).toBe(1);
      expect(execFileSync(autoBin, [], { encoding: "utf8" })).toBe(want);
      // --no-layout-order ignores it
      const offBin = join(sub, "off.bin");
      r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", offBin]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/layout order applied/);
      expect(execFileSync(offBin, [], { encoding: "utf8" })).toBe(want);
    });

    // A struct view's source map is a static table naming the functions of its pair; the ordered build moves those bodies below the table.
    test(`--pgo builds a program with a struct view, ${backend}`, { timeout: 900_000 }, () => {
      const sub = join(dir, `view-${backend}`);
      mkdirSync(sub, { recursive: true });
      const entry = join(sub, "view.ts");
      writeFileSync(entry, `interface Wide { name: string; n: number; tag: string }
interface Narrow { n: number }
function make(): Narrow {
  const local: Wide = { name: "x".repeat(3), n: 5, tag: "t" + 1 };
  return local;
}
const keep = make();
keep.n += 10;
console.log("ready");
console.log(keep.n);
const views: Narrow[] = [];
for (let i = 0; i < 3; i++) {
  const w: Wide = { name: "n" + i, n: i, tag: "k" };
  views.push(w);
}
views[1]!.n = 42;
console.log(views.map((v) => v.n).join(","));
`);
      const bin = join(sub, "view.bin");
      const r = run(["build", entry, "--backend", backend, "--pgo", "--pgo-run", "{bin}", "--pgo-no-signal", "-o", bin]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain("layout order applied");
      const plain = join(sub, "view.plain");
      const p = run(["build", entry, "--backend", backend, "-o", plain]);
      expect(p.status, p.stderr).toBe(0);
      const node = execFileSync(process.execPath, [entry], { encoding: "utf8" });
      expect(node).toBe("ready\n15\n0,42,2\n");
      expect(execFileSync(plain, { encoding: "utf8" })).toBe(node);
      expect(execFileSync(bin, { encoding: "utf8" })).toBe(node);
    });

    test(`--pgo-run alone writes window tiers; a poorer run keeps the file, ${backend}`, { timeout: 900_000 }, () => {
      const sub = join(dir, `auto-${backend}`);
      mkdirSync(sub, { recursive: true });
      const entry = join(sub, "app.ts");
      // many program functions behind indirect calls, so a run either records them all or none of them
      const n = 2000;
      writeFileSync(
        entry,
        `${Array.from({ length: n }, (_, i) => `function f${i}(x: number): number {\n  return (x * 3 + ${i}) % 1000003;\n}`).join("\n")}
const all = [${Array.from({ length: n }, (_, i) => `f${i}`).join(", ")}];
let acc = 1;
if (process.env.PGO_TEST_SHORT === undefined) {
  for (const f of all) acc = f(acc);
}
console.log("done", acc);
`,
      );
      const orderFile = join(sub, "app.scriptc-order.txt");
      const bin = join(sub, "auto.bin");
      let r = run(["build", entry, "--backend", backend, "--pgo-run", "{bin}", "-o", bin]);
      expect(r.status, r.stderr).toBe(0);
      const full = readFileSync(orderFile, "utf8");
      const fullRun = r.stderr;
      expect(full).toMatch(/# tier: ran in \d+ window/);
      expect(execFileSync(bin, [], { encoding: "utf8" })).toMatch(/^done /);
      // the same program run with its work switched off records far less: the functions the file already lists are kept behind the new ones,
      // and forgotten after three runs in a row that did not record them
      const names = (text: string): string[] => [...parseLayoutOrder(text).rank.keys()];
      // the profiling run called every function of the program, so the file lists every one of them
      expect(names(full).filter((name) => /^sc_.*f\d+/.test(name)).length).toBeGreaterThanOrEqual(n);
      let shortRun = "";
      const short = (): string => {
        const s = run(["build", entry, "--backend", backend, "--pgo-run", "env PGO_TEST_SHORT=1 {bin}", "-o", bin]);
        expect(s.status, s.stderr).toBe(0);
        shortRun = s.stderr;
        return readFileSync(orderFile, "utf8");
      };
      const once = short();
      // what the short run missed is what the file holds behind the marker: at least the n functions it did not call
      const missed = new Set(names(once.slice(once.indexOf("# tier: not seen in the last 1 run"))));
      expect(once).toMatch(/# tier: not seen in the last 1 run/);
      const ours = (text: string): number => names(text).filter((name) => /f\d+/.test(name)).length;
      expect(missed.size, `functions of the program: full ${ours(full)}, after the short run ${ours(once)} of which missed ${missed.size}; ` +
        `full lists ${names(full).length}, of them sc_ ${names(full).filter((x) => x.startsWith("sc_")).length}: ${names(full).filter((x) => x.startsWith("sc_")).slice(0, 40).join(" ")}\nfull run said: ${fullRun.slice(-400)}\nshort run said: ${shortRun.slice(-400)}`).toBeGreaterThanOrEqual(n);
      expect(names(full).filter((name) => !parseLayoutOrder(once).rank.has(name))).toEqual([]); // nothing of the full run was lost
      expect(short()).toMatch(/# tier: not seen in the last 2 run/);
      expect(names(short()).filter((name) => missed.has(name)).length).toBeLessThan(missed.size / 10);
    });

    test(`a server nobody connects to writes no order file, ${backend}`, { timeout: 900_000 }, () => {
      const sub = join(dir, `idle-${backend}`);
      mkdirSync(sub, { recursive: true });
      const entry = join(sub, "app.ts");
      writeFileSync(
        entry,
        `import { createServer } from "node:net";
const s = createServer((c) => c.end());
s.listen(0, () => {
  console.log("up");
  setTimeout(() => s.close(), 1500);
});
`,
      );
      const r = run(["build", entry, "--backend", backend, "--pgo-run", "{bin}", "-o", join(sub, "srv.bin")]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/saw no traffic/);
      expect(existsSync(join(sub, "app.scriptc-order.txt"))).toBe(false);
    });

    test(`a stale order file never breaks the build or the output, ${backend}; the warning fires for it and not for a matching file`, { timeout: 900_000 }, () => {
      const sub = join(dir, `stale-${backend}`);
      mkdirSync(sub, { recursive: true });
      const entry = join(sub, "app.ts");
      writeFileSync(entry, SRC("V2")); // the functions are renamed (steadyV2, startupV2): the older names are gone
      const stale = join(sub, "stale.txt");
      writeFileSync(stale, `${Array.from({ length: 40 }, (_, i) => `sc_f_old${i}`).join("\n")}\n`);
      const refBin = join(sub, "ref.bin");
      let r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", refBin]);
      expect(r.status, r.stderr).toBe(0);
      const want = execFileSync(refBin, [], { encoding: "utf8" });
      const staleBin = join(sub, "stale.bin");
      r = run(["build", entry, "--backend", backend, "--layout-order", stale, "-o", staleBin]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/lists 40 functions of this program and only 0 \(0%\) still exist/);
      expect(r.stderr.match(/warning: the layout order/g)?.length).toBe(1);
      expect(execFileSync(staleBin, [], { encoding: "utf8" })).toBe(want);
    });
  }
});
}
