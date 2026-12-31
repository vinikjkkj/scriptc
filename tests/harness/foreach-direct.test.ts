/* The compiled forEach walk (backend/foreach-direct.ts): its rows against Node with the walk on and off, and the emitted code showing
 * which of the two was built. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { describe, expect, test } from "vitest";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

const ROWS = ["28800-untyped-array-walk-takes-the-length-once.ts", "28801-untyped-foreach-walk-compiled-at-the-call.ts"];

async function run(row: string, backend: "c" | "llvm", mode: "1" | "0") {
  const entry = join(import.meta.dirname, "../corpus", row);
  const dir = mkdtempSync(join(tmpdir(), "scriptc-foreach-"));
  const set: Record<string, string> = { SCRIPTC_CACHE_DIR: cacheFor(`foreach-${mode}`), SCRIPTC_FOREACH: mode };
  const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const emitted = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.(c|h|ll)$/.test(f));
  const direct = emitted.some((f) => readFileSync(join(dir, f), "utf8").includes("scr_dyn_fe_begin"));
  return { ours: spawnSync(binary, [], { encoding: "utf8" }), node: spawnSync(process.execPath, [entry], { encoding: "utf8" }), direct };
}

// The thisArg row answers as Node only with the compiled walk: the generic array walk drops thisArg.
const THIS_ROW = "28804-untyped-foreach-walk-binds-thisarg.ts";
const WAYS = [
  ...ROWS.flatMap((row) => (["c", "llvm"] as const).flatMap((b) => (["1", "0"] as const).map((mode) => [row, b, mode] as const))),
  ...(["c", "llvm"] as const).map((b) => [THIS_ROW, b, "1"] as const),
];

describe("compiled forEach walk", () => {
  test.each(WAYS)("%s answers as Node, %s, SCRIPTC_FOREACH=%s", async (row, backend, mode) => {
    const { ours, node, direct } = await run(row, backend, mode);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(direct).toBe(mode === "1");
  });
});
