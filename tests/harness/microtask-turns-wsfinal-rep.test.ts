/* Lab only: row 27129 five times per backend against Node, one build each. */
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const corpus = join(repoRoot, "tests/corpus");
const out = join(repoRoot, "node_modules/.cache/scriptc-tests/wsfinal-rep");

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    const started = Date.now();
    execFile(cmd, args, { cwd: repoRoot, encoding: "utf8", timeout: 100_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : (error.code ?? error.signal ?? "killed");
      resolve(`code=${code} slow=${Date.now() - started > 20_000}\n${stdout}${stderr}`);
    });
  });

describe("wsfinal repeat", () => {
  const src = join(corpus, readdirSync(corpus).find((f) => f.startsWith("27129-"))!);
  for (const backend of ["c", "llvm"] as const) {
    test(`${backend} five runs`, { timeout: 900_000 }, async () => {
      const outDir = join(out, backend);
      mkdirSync(outDir, { recursive: true });
      const built = await compile(src, { outPath: join(outDir, exeName("row")), outDir, sanitize: false, backend });
      if (!built.ok) throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const node = await run(process.execPath, [src]);
      const results: string[] = [];
      for (let i = 0; i < 5; i++) results.push(await run(built.binaryPath, []));
      expect(results).toEqual(Array(5).fill(node));
    });
  }
});
