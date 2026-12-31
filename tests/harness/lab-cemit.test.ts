/* LAB: the emitted-code comparator on one small program, pass on against off, on both backends. Not for main. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

async function emitted(row: string, backend: "c" | "llvm", mode: "report" | "1" | "0"): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "lab-cemit-"));
  process.env["SCRIPTC_CALLREUSE"] = mode;
  process.env["SCRIPTC_CALLREUSE_MIN"] = "0";
  try {
    const r = await compile(join(import.meta.dirname, "../corpus", `${row}.cjs`), { outPath: join(dir, "m"), outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_CALLREUSE"];
    delete process.env["SCRIPTC_CALLREUSE_MIN"];
  }
  const ext = backend === "c" ? ".c" : ".ll";
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(ext) && !f.includes("cache")).sort();
  expect(files.length).toBeGreaterThan(0);
  const all = join(dir, `all.${backend}`);
  writeFileSync(all, files.map((f) => readFileSync(join(dir, f), "utf8")).join("").replaceAll(dir, "/out/X"));
  return all;
}

test.each(["c", "llvm"] as const)("every body is compared and the rewritten loop is in the difference, %s", async (backend) => {
  const row = "28446-many-different-values-before-a-long-repeating-tail";
  process.env["SCRIPTC_CALLREUSE"] = "report";
  const off = await emitted(row, backend, "0");
  const on = await emitted(row, backend, "1");
  const r = spawnSync("python3", ["-I", join(import.meta.dirname, "lab-fncmp.py"), off, on, "row"], { env: { ...process.env, CEMIT_BE: backend }, encoding: "utf8" });
  console.log(r.stdout.split("\n").filter((l) => /^CEMIT (COVER|BLIND|UNSEEN|DIFF|MASKED|H) /.test(l)).join("\n"));
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
});
