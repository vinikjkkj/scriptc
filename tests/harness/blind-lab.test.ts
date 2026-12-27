/** LAB ONLY: what a blind proof changes in row 27833. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");

test("blind", async () => {
  const row = join(repoRoot, "tests/corpus/27833-a-narrowed-record-that-is-only-read-or-is-looked-at.ts");
  console.log("ENV", Object.keys(process.env).filter((k) => k.startsWith("SCRIPTC_")).join());
  for (const env of [
    { SCRIPTC_VIEW_PROOF_BLIND: "1", SCRIPTC_UNIFY: "0" },
    { SCRIPTC_VIEW_PROOF_BLIND: "1" },
    { SCRIPTC_UNIFY: "0" },
  ] as Record<string, string>[]) {
    const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "blind-lab");
    const out = join(dir, exeName("row"));
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
    Object.assign(process.env, env, { SCRIPTC_VIEW_EDGE_WHY: "1", SCRIPTC_NO_BIN_CACHE: "1", SCRIPTC_CACHE_DIR: join(dir, "cache") });
    const result = await compile(row, { outPath: out, outDir: dir, backend: "c" });
    for (const k of Object.keys(env)) delete process.env[k];
    spy.mockRestore();
    const c = result.ok ? spawnSync(out, [], { encoding: "utf8" }).stdout : JSON.stringify(result);
    console.log("ARM", JSON.stringify(env), "\n" + lines.filter((l) => /viewedge|pair|granted/.test(l)).join("\n"), "\nOUT\n" + c);
    try {
      const gen = readFileSync(join(dir, "row.c"), "utf8").split("\n");
      console.log("GEN", gen.filter((l) => /rec_width.*\(|obj_keys/.test(l)).slice(0, 40).join("\n"));
    } catch (e) {
      console.log("GEN none", String(e));
    }
  }
}, 600_000);
