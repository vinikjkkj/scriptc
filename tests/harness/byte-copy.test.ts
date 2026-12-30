/* SCRIPTC_BYTECOPY (ir/byte-copy.ts): rows 28540-28569 answer as Node does with the piece on, the rows built to hit do hit (counted by running),
 * and the audit catches one planted wrong byte. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const rows = readdirSync(corpus).filter((f) => /^285[46]\d-bytecopy-/.test(f));
const mustHit = /^2856[123]-/;

async function run(row: string, backend: "c" | "llvm", mode: "1" | "audit" | "plant") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
  const entry = join(corpus, row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_BYTECOPY"] = mode;
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    if (saved === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = saved;
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let line = "";
  try {
    line = readFileSync(stats, "utf8").trim();
  } catch {}
  console.log(`${row} ${backend} ${mode}: ${line || "no site"}`);
  return { ours, node, hit: Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0), compared: Number(/ compared=(\d+)/.exec(line)?.[1] ?? 0) };
}

describe("byte copy", () => {
  test("byte report", async () => {
    for (const row of ["28561-bytecopy-hit-padded-parameters", "28562-bytecopy-hit-hinted-numbers"]) {
      process.env["SCRIPTC_BYTECOPY"] = "report";
      const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
      const r = await compile(join(corpus, row, "main.cjs"), { outPath: join(dir, exeName("m")), outDir: dir, backend: "c" });
      delete process.env["SCRIPTC_BYTECOPY"];
      expect(r.ok).toBe(true);
    }
  });
  test.each(rows.flatMap((row) => (["c", "llvm"] as const).map((b) => [row, b] as const)))("byte copy %s on %s", async (row, backend) => {
    const { ours, node, hit } = await run(row, backend, "1");
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    if (mustHit.test(row)) expect(hit).toBeGreaterThan(0);
  });
  test.each((["c", "llvm"] as const).flatMap((b) => rows.filter((r) => mustHit.test(r)).map((r) => [r, b] as const)))("byte audit %s on %s", async (row, backend) => {
    const clean = await run(row, backend, "audit");
    expect(clean.ours.stdout).toBe(clean.node.stdout);
    expect(clean.compared).toBeGreaterThan(0);
    const planted = await run(row, backend, "plant");
    expect(planted.ours.status).not.toBe(0);
    expect(planted.ours.stderr).toContain("bytecopy audit");
  });
});
