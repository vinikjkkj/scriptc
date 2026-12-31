/* SCRIPTC_TURNCOPY with the call reuse on, as the line that carries it builds: the mysql2 loops of rows 28630-28632 and 28634 answer as Node does and
 * the number of copied turns is what it was when the rows were judged. The rows themselves only check output, which a loop that stopped
 * qualifying would still pass. */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

const corpus = join(import.meta.dirname, "../corpus");
export const MINIMA = ["0", null] as const; // every loop with a window, and the shipped minimum

export async function run(row: string, backend: "c" | "llvm", source?: string, turncopy = "1", min: string | null = "0") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-judge-"));
  let entry = join(corpus, row, "main.cjs");
  if (source !== undefined) {
    copyFileSync(join(corpus, "28634-turncopy-record-without-a-member", "writers.cjs"), join(dir, "writers.cjs"));
    entry = join(dir, "main.cjs");
    writeFileSync(entry, source);
  }
  const env = {
    SCRIPTC_CACHE_DIR: cacheFor(`${turncopy} ${min}`),
    SCRIPTC_CALLREUSE: "1",
    SCRIPTC_CALLREUSE_MIN: "0",
    SCRIPTC_BYTECOPY: "1",
    ...(min === null ? {} : { SCRIPTC_BYTECOPY_MIN: min }),
    SCRIPTC_TURNCOPY: turncopy,
  };
  const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const line = text.split("\n").reverse().find((l) => l.startsWith("scriptc turncopy:")) ?? "";
  console.log(`${row} ${backend}: ${line || "no turncopy line"}`);
  const n = (name: string): number => Number(new RegExp(` ${name}=(\\d+)`).exec(line)?.[1] ?? 0);
  return { ours, node, hit: n("hit"), shape: n("shape"), writer: n("writer") };
}
