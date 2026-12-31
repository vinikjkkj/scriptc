/* SCRIPTC_TURNCOPY with the call reuse on, as the line that carries it builds: the mysql2 loops of rows 28630-28632 and 28634 answer as Node does and
 * the number of copied turns is what it was when the rows were judged. The rows themselves only check output, which a loop that stopped
 * qualifying would still pass. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const COPIED = [
  ["28630-turncopy-mysql2-loops-must-hit", 819],
  ["28631-turncopy-mysql2-loops-fresh-records-between", 960],
  ["28632-turncopy-mysql2-loops-periods-one-to-nine", 368],
  // six activations of 120 turns, all but the first period of three of each
  ["28634-turncopy-record-without-a-member", 702],
] as const;

async function run(row: string, backend: "c" | "llvm") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-judge-"));
  const entry = join(corpus, row, "main.cjs");
  const env = {
    SCRIPTC_CACHE_DIR: join(dir, "cache"),
    SCRIPTC_CALLREUSE: "1",
    SCRIPTC_CALLREUSE_MIN: "0",
    SCRIPTC_BYTECOPY: "1",
    SCRIPTC_TURNCOPY: "1",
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
  return { ours, node, hit: Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0) };
}

describe("turn copy judge rows", () => {
  test.each(COPIED.flatMap(([row, turns]) => (["c", "llvm"] as const).map((b) => [row, b, turns] as const)))(
    "%s copies its turns on %s",
    async (row, backend, turns) => {
      const { ours, node, hit } = await run(row, backend);
      expect(ours.stdout).toBe(node.stdout);
      expect(ours.status).toBe(node.status);
      expect(hit).toBe(turns);
    },
  );
});
