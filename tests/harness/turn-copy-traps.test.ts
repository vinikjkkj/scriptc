/* Lab only: rows 28621-28623 with the call reuse and the turn copy on, plain and sanitized, with the turn copy's own counters printed. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const ROWS = [
  ["28621-turncopy-inherited-getter-on-a-plain-element", "shape"],
  ["28622-turncopy-element-changed-by-one-writer-of-many", "writer"],
  ["28623-turncopy-buffer-swapped-by-one-writer-of-many", "writer"],
] as const;
const CASES = ROWS.flatMap(([row, why]) => (["c", "llvm"] as const).flatMap((b) => [false, true].map((san) => [row, b, san, why] as const)));

describe("turn copy traps", () => {
  test.each(CASES)("traps %s on %s san=%s", async (row, backend, sanitize, why) => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-traps-"));
    const entry = join(corpus, row, "main.cjs");
    const env = { SCRIPTC_CACHE_DIR: join(dir, "cache"), SCRIPTC_CALLREUSE: "1", SCRIPTC_CALLREUSE_MIN: "0", SCRIPTC_BYTECOPY: "1", SCRIPTC_TURNCOPY: "1" };
    Object.assign(process.env, env);
    const binary = join(dir, exeName("m"));
    try {
      const r = await compile(entry, { outPath: binary, outDir: dir, backend, sanitize });
      if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
    }
    const stats = join(dir, "stats.txt");
    const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    const line = readFileSync(stats, "utf8").split("\n").reverse().find((l) => l.startsWith("scriptc turncopy:")) ?? "";
    console.log(`TRAP ${row} ${backend} san=${sanitize}: same=${ours.stdout === node.stdout} status=${ours.status} ${line}`);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0)).toBeGreaterThan(0);
    expect(Number(new RegExp(` ${why}=(\\d+)`).exec(line)?.[1] ?? 0)).toBeGreaterThan(0);
  });
});
