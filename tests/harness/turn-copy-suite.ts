/* SCRIPTC_TURNCOPY (ir/turn-copy.ts): rows 28640-28641 answer as Node does with one pointer a turn on, the loops do hit (counted by running),
 * the audit compares every copied turn and catches the planted byte, and a build with it off is red. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

const corpus = join(import.meta.dirname, "../corpus");
const HIT = "28640-turncopy-hit-both-loops";
const MISS = "28641-turncopy-miss-a-turn-that-writes-a-record";

async function run(row: string, backend: "c" | "llvm", mode: "0" | "1" | "audit" | "plant", min: string | null) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-"));
  const entry = join(corpus, row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = cacheFor(`${mode} ${min}`);
  process.env["SCRIPTC_BYTECOPY"] = "1";
  if (min === null) delete process.env["SCRIPTC_BYTECOPY_MIN"];
  else process.env["SCRIPTC_BYTECOPY_MIN"] = min;
  process.env["SCRIPTC_TURNCOPY"] = mode;
  // at compile time this prints the judgement: a loop that stops qualifying says why in the log
  process.env["SCRIPTC_BYTECOPY_STATS"] = join(dir, "compile.txt");
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_BYTECOPY_MIN"];
    delete process.env["SCRIPTC_TURNCOPY"];
    delete process.env["SCRIPTC_BYTECOPY_STATS"];
    if (saved === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = saved;
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const line = text.split("\n").reverse().find((l) => l.startsWith("scriptc turncopy:")) ?? "";
  console.log(`${row} ${backend} ${mode}: ${line || "no turncopy line"}`);
  const n = (name: string): number => Number(new RegExp(` ${name}=(\\d+)`).exec(line)?.[1] ?? 0);
  return { ours, node, line, hit: n("hit"), compared: n("compared") };
}

const backends = ["c", "llvm"] as const;

export function turnCopySuite(min: string | null): void {
  describe(`turn copy, minimum ${min}`, () => {
    test.each(backends.flatMap((b) => [HIT, MISS].map((row) => [row, b] as const)))("turn copy %s on %s", async (row, backend) => {
      const { ours, node, line, hit } = await run(row, backend, "1", min);
      expect(ours.stdout).toBe(node.stdout);
      expect(ours.status).toBe(node.status);
      expect(line).not.toBe("");
      // both loops of four calls of 40 turns, all but the first period of each
      if (row === HIT) expect(hit).toBeGreaterThan(200);
    });
    test.each(backends)("turn copy audit and plant on %s", async (backend) => {
      const clean = await run(HIT, backend, "audit", min);
      expect(clean.ours.stdout).toBe(clean.node.stdout);
      expect(clean.compared).toBeGreaterThan(200);
      const planted = await run(HIT, backend, "plant", min);
      expect(planted.ours.status).not.toBe(0);
      expect(planted.ours.stderr).toContain("turncopy audit");
    });
    test.each(backends)("turn copy control: built with it off there is no count, %s", async (backend) => {
      const { line } = await run(HIT, backend, "0", min);
      expect(line).toBe("");
    });
  });
}
