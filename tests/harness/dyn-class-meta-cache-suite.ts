/* The per-class member caches of the dyn class machinery (scr_json.c): scr_dyn_objinst_row_scan finds a class's index through a direct-mapped cache
 * (instead of a walk of the list of built indexes), a (class, key address) hint answers a repeated lookup without the hash probe, and scr_dyn_objinst_meta answers the synthesized `%props` and `%dynSet` rows from a per-class
 * cache. Row 26480 (100 classes, half of them EventEmitter-rooted, with different member layouts, called by computed name, written through untyped
 * receivers, a key naming a method shadowing it) must match Node on both backends, plain and sanitized, and -DSCR_OBJ_NOIDX (the pure scans) too.
 *
 * THE CONTROLS THAT FIRE (-DSCR_OBJ_PLANT_BUG=<n>): 11 makes a hit of the index cache answer with the first class's index, unchecked; 12 makes the meta
 * cache answer the other synthesized row; 13 makes the (class, key address) hint answer without comparing the name. A row that does not move under its plant never reached the mechanism. */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const rowFile = (id: string): string => readdirSync(join(repoRoot, "tests/corpus")).find((n) => n.startsWith(id + "-"))!;
const rowSrcOf = (id: string): string => readFileSync(join(repoRoot, "tests/corpus", rowFile(id)), "utf8");
const IDS = ["26480"] as const;

interface Run { stdout: string; exitCode: number }
function run(cmd: string, args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("dyn-class-meta-cache row timed out")); }, 180_000);
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.on("close", (code) => { clearTimeout(timer); resolve({ stdout: out, exitCode: code ?? 0 }); });
  });
}

let work = "";
const nodeOut: Record<string, string> = {};
beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "scriptc-dyn-class-meta-"));
  const dir = join(work, "node");
  mkdirSync(dir, { recursive: true });
  for (const id of IDS) {
    writeFileSync(join(dir, `${id}.js`), rowSrcOf(id), "utf8");
    nodeOut[id] = (await run(process.execPath, [join(dir, `${id}.js`)], dir)).stdout;
  }
}, 120_000);

async function build(id: string, name: string, backend: "c" | "llvm", flags: string, sanitize: boolean): Promise<string> {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "main.js"), rowSrcOf(id), "utf8");
  const prev = process.env["SCRIPTC_PROF_CFLAGS"];
  if (flags === "") delete process.env["SCRIPTC_PROF_CFLAGS"];
  else process.env["SCRIPTC_PROF_CFLAGS"] = flags;
  try {
    const built = await compile(join(dir, "main.js"), { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize });
    expect(built.ok, (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n")).toBe(true);
    return built.binaryPath!;
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

export function declare(backends: readonly ("c" | "llvm")[], what: "rows" | "controls", keep: (row: string) => boolean = () => true): void {
describe.each(backends)("the class member caches (%s)", (backend) => {
  if (what === "rows") test.each(IDS)("row %s: Node's answers, plain, sanitized, and with the indexes compiled out", async (id) => {
    for (const [tag, flags, sanitize] of (process.platform === "win32"
      ? [["plain", "", false], ["noidx", "-DSCR_OBJ_NOIDX", false]]
      : [["plain", "", false], ["san", "", true], ["noidx", "-DSCR_OBJ_NOIDX", false]]) as [string, string, boolean][]) {
      const bin = await build(id, `ok-${id}-${backend}-${tag}`, backend, flags, sanitize);
      const r = await run(bin, [], work);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe(nodeOut[id]);
    }
  }, 900_000);
  if (what === "controls") test.each(([["26480", 11], ["26480", 12], ["26480", 13]] as const).filter(([id, n]) => keep(`${id}:${n}`)))("CONTROL: row %s under planted defect %i differs from Node", async (id, n) => {
    const bin = await build(id, `plant${n}-${id}-${backend}`, backend, `-DSCR_OBJ_PLANT_BUG=${n}`, false);
    const r = await run(bin, [], work);
    expect(r.stdout).not.toBe(nodeOut[id]);
  }, 600_000);
});
}
