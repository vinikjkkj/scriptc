/* `scriptc build --pgo-run` with the recorder (packages/runtime/tools/scr_record.c): the plain program is profiled from outside and its own
 * objects are linked again. Rows: both backends end to end (threads and a spawned child on the way); the ordered binary's code is the plain
 * one's, moved; nothing is left behind; the program's exit status and --pgo-timeout come through; and each way the recorder can be refused,
 * planted, ends in the instrumented build with one line that says so. */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");
const here = process.platform === "linux" && process.arch === "x64";

const SRC = `import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
function steady(x: number): number {
  return x * 3 + 1;
}
function startup(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += i;
  return s;
}
function late(s: string): string {
  return s.toUpperCase();
}
function other(s: string): string {
  return s + "?";
}
// called through a table at a runtime index, so no call site can inline them and each keeps its own symbol
const pick = process.argv.length > 9 ? 1 : 0;
const starts = [startup, steady];
const steps = [steady, startup];
const lates = [late, other];
async function main(): Promise<void> {
  console.log("boot", starts[pick]!(100));
  const self = await readFile(process.argv[1]!);
  console.log("read", self.length > 0);
  console.log("child", execFileSync("/bin/echo", ["hi"]).toString().trim());
  console.log("ready");
  await new Promise<void>((r) => setTimeout(r, 1500));
  let acc = 0;
  for (let i = 0; i < 20000000; i++) acc = (acc + steps[pick]!(i)) % 1000003;
  console.log(lates[pick]!("done"), acc);
}
void main();
`;

/** Every function's instructions with the addresses taken out: what a reordering may not change. */
function code(bin: string): Map<string, string> {
  const out = new Map<string, string[]>();
  let cur: string[] | null = null;
  const text = execFileSync("objdump", ["-d", "--no-show-raw-insn", bin], { encoding: "utf8", maxBuffer: 1 << 29 });
  for (const line of text.split("\n")) {
    const head = /^[0-9a-f]+ <(.+)>:$/.exec(line);
    if (head !== null) {
      cur = [];
      out.set(`${head[1]!}#${out.has(`${head[1]!}#0`) ? out.size : 0}`, cur);
      continue;
    }
    const insn = /^\s*[0-9a-f]+:\s+(.*)$/.exec(line);
    if (cur === null || insn === null) continue;
    const t = insn[1]!
      .replace(/\s*#.*$/, "") // the comment names the address a %rip operand reaches
      .replace(/-?0x[0-9a-f]+\(%rip\)/g, "R(%rip)")
      .replace(/\b[0-9a-f]+ <([^>+]+)(\+0x[0-9a-f]+)?>/g, "<$1$2>")
      .replace(/\$0x[0-9a-f]{5,}/g, "$A"); // a fixed-address link's immediates are addresses
    if (!/^(nop|int3|cs nopw|xchg\s+%ax,%ax|data16)/.test(t)) cur.push(t.replace(/\s+/g, " "));
  }
  return new Map([...out].map(([k, v]) => [k.replace(/#\d+$/, ""), v.join("\n")]));
}

/** The bytes of every section the loader maps, the build id aside: what "the same binary" means here. */
function loaded(bin: string): Map<string, string> {
  const bytes = readFileSync(bin);
  const out = new Map<string, string>();
  for (const line of execFileSync("readelf", ["-SW", bin], { encoding: "utf8" }).split("\n")) {
    const m = /^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+([0-9a-f]+)\s+[0-9a-f]+\s+([A-Za-z]*)\s/.exec(line);
    if (m === null || !m[5]!.includes("A") || m[2] === "NOBITS" || m[1] === ".note.gnu.build-id") continue;
    const at = parseInt(m[3]!, 16);
    out.set(m[1]!, createHash("sha256").update(bytes.subarray(at, at + parseInt(m[4]!, 16))).digest("hex"));
  }
  expect(out.has(".text")).toBe(true);
  return out;
}

export function define(part: "e2e" | "rest"): void {
describe.skipIf(!here)("--pgo-run with the recorder", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-rec-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const project = (name: string, src: string): { sub: string; entry: string; tmp: string; env: NodeJS.ProcessEnv } => {
    const sub = join(dir, name);
    const tmp = join(sub, "tmp");
    mkdirSync(tmp, { recursive: true });
    const entry = join(sub, "app.ts");
    writeFileSync(entry, src);
    return { sub, entry, tmp, env: { ...process.env, TMPDIR: tmp } };
  };
  const build = (args: string[], env: NodeJS.ProcessEnv, cwd: string): { status: number | null; stderr: string } => {
    const r = spawnSync(process.execPath, [cli, "build", ...args], { cwd, env, encoding: "utf8", timeout: 600_000 });
    return { status: r.status, stderr: r.stderr };
  };

  if (part === "e2e") for (const backend of ["c", "llvm"] as const) {
    test(`built once, recorded from outside, linked again, ${backend}`, { timeout: 900_000 }, () => {
      const p = project(`e2e-${backend}`, SRC);
      const plain = join(p.sub, "plain.bin");
      const ordered = join(p.sub, "ordered.bin");
      let r = build([p.entry, "--backend", backend, "--no-layout-order", "-o", plain], p.env, p.sub);
      expect(r.status, r.stderr).toBe(0);
      r = build([p.entry, "--backend", backend, "--pgo-run", "{bin}", "--pgo-signal", "^ready", "-o", ordered], p.env, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/pgo: 2\/3 profiling run, recorded from outside/);
      expect(r.stderr).not.toMatch(/instrumented build instead/);
      expect(r.stderr).toMatch(/scr_record: \d+ of \d+ functions ran \(\d+ stops, 2 epochs\)/);
      expect(r.stderr).toMatch(/pgo: [1-9]\d* program unit\(s\) linked from the first build, 0 compiled again/);
      const order = readFileSync(join(p.sub, "app.scriptc-order.txt"), "utf8");
      expect(order).toMatch(/^# scriptc layout order: \d+ functions/);
      // what ran after the signal is the first tier: the late function, after a sleep in which the program could give its pages back
      const steadyTier = order.slice(order.indexOf("# tier: last executed in epoch 1"), order.indexOf("# tier: last executed in epoch 0"));
      expect(steadyTier).toMatch(/late/);
      expect(steadyTier).not.toMatch(/startup/);
      expect(order).toMatch(/startup/);
      expect(execFileSync(ordered, [], { encoding: "utf8" })).toBe(execFileSync(plain, [], { encoding: "utf8" }));

      // the same code, moved
      const a = code(plain);
      const b = code(ordered);
      expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
      expect([...a.keys()].filter((k) => a.get(k) !== b.get(k))).toEqual([]);
      expect(readFileSync(ordered).equals(readFileSync(plain))).toBe(false); // and something did move

      // the relinked binary is the one the normal path builds with this order file
      const again = join(p.sub, "again.bin");
      r = build([p.entry, "--backend", backend, "-o", again], { ...p.env, SCRIPTC_NO_BIN_CACHE: "1" }, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/layout order applied/);
      expect(loaded(ordered)).toEqual(loaded(again));

      // nothing left: no profiled binary, no work directory, no object
      expect(existsSync(`${ordered}.pgo-prof`)).toBe(false);
      expect(readdirSync(p.tmp).filter((n) => n.startsWith("scriptc-pgo-"))).toEqual([]);
    });
  }

  // In a tsconfig project the frontend lists the directory: what a recording leaves or passes through there (the profiled binary beside the
  // output, the order file beside the entry) must not read as a changed source, or the relink and every later build redo the frontend.
  if (part === "rest") for (const backend of ["c", "llvm"] as const) {
    test(`beside a tsconfig, an unchanged build after a recording hits the early cache, ${backend}`, { timeout: 900_000 }, () => {
      const p = project(`tsconfig-${backend}`, SRC);
      writeFileSync(join(p.sub, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "esnext", "noEmit": true } }\n`);
      writeFileSync(join(p.sub, "package.json"), `{ "type": "module" }\n`);
      // TMPDIR outside the project: the build's work directory inside it would itself be a change to the listing
      const tmp = join(dir, `tmp-${backend}`);
      mkdirSync(tmp);
      const env = { ...p.env, TMPDIR: tmp, SCRIPTC_NO_CACHE: "0", SCRIPTC_NO_BIN_CACHE: "0", SCRIPTC_CACHE_DIR: join(dir, `cache-${backend}`) };
      const out = join(p.sub, "app");
      let r = build([p.entry, "--backend", backend, "--pgo-run", "{bin}", "--pgo-no-signal", "-o", out], env, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/pgo: 3\/3 ordered link/);
      // the relink runs no frontend at all: it links the first build's files again
      expect(r.stderr, "the relink").toMatch(/0 compiled again/);
      r = build([p.entry, "--backend", backend, "-o", out], env, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr, "the unchanged build").toMatch(/early cache hit/);
    });
  }

  if (part === "rest") for (const [plant, why] of [
    ["ptrace", /ptrace is refused/],
    ["arch", /x86-64 only/],
    ["midway", /did not finish its record/],
  ] as const) {
    test(`planted ${plant}: one line says why and the instrumented build does the job`, { timeout: 900_000 }, () => {
      const p = project(`plant-${plant}`, SRC);
      const bin = join(p.sub, "app.bin");
      const r = build([p.entry, "--pgo-run", "{bin}", "--pgo-no-signal", "-o", bin], { ...p.env, SCRIPTC_PGO_PLANT: plant }, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(why);
      expect(r.stderr.match(/instrumented build instead/g)?.length).toBe(1);
      expect(r.stderr).toMatch(/pgo: 4\/4 ordered build/);
      expect(readFileSync(join(p.sub, "app.scriptc-order.txt"), "utf8")).toMatch(/^# scriptc layout order: \d+ functions/);
      expect(execFileSync(bin, [], { encoding: "utf8" })).toMatch(/^DONE \d+$/m);
    });
  }

  if (part === "rest") test("planted eintr: every interrupted call is made again and the recorder does the job", { timeout: 900_000 }, () => {
    const p = project("plant-eintr", SRC);
    const bin = join(p.sub, "app.bin");
    const r = build([p.entry, "--pgo-run", "{bin}", "--pgo-no-signal", "-o", bin], { ...p.env, SCRIPTC_PGO_PLANT: "eintr" }, p.sub);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toMatch(/instrumented build instead/);
    expect(r.stderr).toMatch(/pgo: 3\/3 ordered link/);
    expect(execFileSync(bin, [], { encoding: "utf8" })).toMatch(/^DONE \d+$/m);
  });

  if (part === "rest") test("the code of the idle drops is in the order: the training run leaves out only the system call", { timeout: 900_000 }, () => {
    const p = project("drops", `async function main(): Promise<void> {\n  for (let i = 0; i < 4; i++) {\n    await new Promise<void>((r) => setTimeout(r, 700));\n    console.log("tick", i);\n  }\n}\nvoid main();\n`);
    const r = build([p.entry, "--pgo-run", "{bin}", "--pgo-no-signal", "-o", join(p.sub, "app.bin")], p.env, p.sub);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/pgo: 3\/3 ordered link/);
    const order = readFileSync(join(p.sub, "app.scriptc-order.txt"), "utf8").split("\n");
    // the two callbacks the drops give to the loader: never inlined, and run only by a drop
    expect(order).toContain("scr_text_object");
    expect(order).toContain("scr_rom_object");
  });

  if (part === "rest") for (const [what, edit] of [["gone", "rm -f"], ["edited", "echo '//' >>"]] as const) {
    test(`the first build's files ${what} during the run: a full build, not a stale link`, { timeout: 900_000 }, () => {
      const p = project(`files-${what}`, SRC);
      const bin = join(p.sub, "app.bin");
      const r = build([p.entry, "--backend", "c", "--pgo-run", `sh -c '${edit} ${join(p.sub, "app.c")}; exec {bin}'`, "-o", bin], p.env, p.sub);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/emitted files changed during the profiling run; building again/);
      expect(r.stderr).toMatch(/layout order applied/);
      expect(execFileSync(bin, [], { encoding: "utf8" })).toMatch(/^DONE \d+$/m);
    });
  }

  if (part === "rest") test("Ctrl-C during the run leaves no work directory, no profiled binary and no program", { timeout: 900_000 }, async () => {
    const p = project("interrupt", `console.log("pid", process.pid);\nsetInterval(() => {}, 200);\n`);
    const bin = join(p.sub, "x.bin");
    const child = spawn(process.execPath, [cli, "build", p.entry, "--pgo-run", "{bin}", "-o", bin], { cwd: p.sub, env: p.env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const pid = await new Promise<number>((resolve, reject) => {
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString();
        const m = /^pid (\d+)$/m.exec(stderr);
        if (m !== null) resolve(Number(m[1]));
      });
      child.on("close", () => reject(new Error(stderr)));
    });
    expect(readdirSync(p.tmp).some((n) => n.startsWith("scriptc-pgo-"))).toBe(true); // positive control: it was there
    const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
    child.kill("SIGINT");
    expect(await closed).toBe(130);
    expect(readdirSync(p.tmp).filter((n) => n.startsWith("scriptc-pgo-"))).toEqual([]);
    expect(existsSync(`${bin}.pgo-prof`)).toBe(false);
    for (let i = 0; i < 50 && existsSync(`/proc/${pid}`); i++) await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(`/proc/${pid}`)).toBe(false);
  });

  if (part === "rest") test("the program's exit status is the run's, and --pgo-timeout stops it through the recorder", { timeout: 900_000 }, () => {
    const p = project("status", `console.log("up");\nprocess.exit(3);\n`);
    let r = build([p.entry, "--pgo-run", "{bin}", "-o", join(p.sub, "x.bin")], p.env, p.sub);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--pgo-run exited with status 3/);
    expect(existsSync(join(p.sub, "app.scriptc-order.txt"))).toBe(false);

    const q = project("timeout", `console.log("pid", process.pid);\nsetInterval(() => {}, 200);\n`);
    r = build([q.entry, "--pgo-run", "{bin}", "--pgo-timeout", "3", "-o", join(q.sub, "x.bin")], q.env, q.sub);
    expect(r.stderr).toMatch(/reached --pgo-timeout \(3s\)/);
    const pid = Number(/pid (\d+)/.exec(r.stderr)?.[1]);
    expect(pid).toBeGreaterThan(1);
    expect(existsSync(`/proc/${pid}`)).toBe(false); // the program did not outlive the build
  });
});
}
