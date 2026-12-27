/* Lab only: named corpus rows against Node on C and LLVM, stdout, stderr and exit code, RC audit on. */
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const corpus = join(repoRoot, "tests/corpus");
const out = join(repoRoot, "node_modules/.cache/scriptc-tests/wsfinal-rows");
const rows = [27660, 27661, 27662, 27714, 27590, 27594, 14926, 26733];

type Ran = { code: number | string; stdout: string; stderr: string };
const run = (cmd: string, args: string[], audit: boolean): Promise<Ran> =>
  new Promise((resolve) => {
    const env = audit ? { ...process.env, SCRIPTC_RC_AUDIT: "1" } : process.env;
    execFile(cmd, args, { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : (error.code ?? error.signal ?? "killed");
      resolve({ code, stdout, stderr: stderr.replace(/^\(node:\d+\)/gm, "(node:PID)") });
    });
  });

describe("wsfinal rows", () => {
  for (const id of rows) {
    const name = readdirSync(corpus).find((f) => f.startsWith(`${id}-`));
    test(`row ${id}`, { timeout: 900_000 }, async () => {
      expect(name).toBeDefined();
      let src = join(corpus, name!);
      if (statSync(src).isDirectory()) src = join(src, readdirSync(src).find((f) => f.startsWith("main."))!);
      const node = await run(process.execPath, [src], false);
      for (const backend of ["c", "llvm"] as const) {
        const outDir = join(out, String(id), backend);
        mkdirSync(outDir, { recursive: true });
        const built = await compile(src, { outPath: join(outDir, exeName("row")), outDir, sanitize: false, backend });
        if (!built.ok) throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
        expect({ backend, ...(await run(built.binaryPath, [], true)) }).toEqual({ backend, ...node });
      }
    });
  }
});
