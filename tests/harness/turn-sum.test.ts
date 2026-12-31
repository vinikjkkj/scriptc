/* The turn-sum replay (ir/turn-sum.ts), off unless SCRIPTC_TURNSUM: its row against Node with the replay on, audited and planted, at both
 * minimums, with the counters that show it was reached. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { describe, expect, test } from "vitest";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

const ENTRY = join(import.meta.dirname, "../corpus/28710-turnsum-addition-a-turn/main.cjs");

async function run(backend: "c" | "llvm", mode: string, min: string) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turnsum-"));
  const set: Record<string, string> = { SCRIPTC_CACHE_DIR: cacheFor(`turnsum-${mode}-${min}`), SCRIPTC_TURNSUM: mode, SCRIPTC_BYTECOPY_MIN: min, SCRIPTC_BYTECOPY_STATS: join(dir, "compile-stats.txt") };
  const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(ENTRY, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [ENTRY], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const line = text.split("\n").reverse().find((l) => l.startsWith("scriptc turnsum:")) ?? "";
  console.log(`${backend} ${mode} ${min}: ${line || "no turnsum line"}`);
  const count = (name: string): number => Number(new RegExp(` ${name}=(\\d+)`).exec(line)?.[1] ?? -1);
  return { ours, node, count };
}

const WAYS = (["c", "llvm"] as const).flatMap((b) => ["0", "64"].map((min) => [b, min] as const));

describe("turn sum", () => {
  test.each(WAYS)("replays as Node does, %s, minimum %s", async (backend, min) => {
    const { ours, node, count } = await run(backend, "1", min);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(count("hit")).toBeGreaterThan(500);
    expect(count("shape")).toBeGreaterThan(0);
    expect(count("addend")).toBeGreaterThan(0);
  });
  test.each(WAYS)("audit agrees with every body, %s, minimum %s", async (backend, min) => {
    const { ours, node, count } = await run(backend, "audit", min);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(count("compared")).toBeGreaterThan(500);
  });
  test.each(WAYS)("a planted record is caught, %s, minimum %s", async (backend, min) => {
    const { ours } = await run(backend, "plant", min);
    expect(ours.status).not.toBe(0);
    expect(ours.stderr).toContain("turnsum audit");
  });
});
