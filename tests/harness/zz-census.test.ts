// lab only: the accounting program's emitted C, and the old and new census over it
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

test("censusdiag", async () => {
  const PROGRAM = /const PROGRAM = `([\s\S]*?)`;\n/.exec(readFileSync(join(import.meta.dirname, "payload-alias-accounting.test.ts"), "utf8"))![1]!;
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/censusdiag");
  rmSync(outDir, { recursive: true, force: true });
  const { mkdirSync } = await import("node:fs");
  mkdirSync(outDir, { recursive: true });
  const src = join(outDir, "payload-alias-input.ts");
  writeFileSync(src, PROGRAM);
  const r = await compile(src, { outPath: join(outDir, "program"), outDir, backend: "c" });
  if (!r.ok) throw new Error("compile");
  const c = readFileSync(r.cPath, "utf8").split("\n");
  for (let i = 0; i < c.length; i++) {
    if (!/^static [^;]*(applyContextInfo|pickContextInfoTarget)[^;]*\{/.test(c[i]!)) continue;
    let j = i;
    while (j < c.length && c[j] !== "}") j++;
    for (const l of c.slice(i, j + 1).filter((x, k) => k === 0 || /sc_dc_|sc_da_|contextInfo|pickContext|union_narrow|origin_mark|return /.test(x))) console.log("CDIAG " + l.replace(/\/\*.*\*\//, "").slice(0, 200));
  }
  for (const which of ["census-old.mjs", "dyn-recover-census.mjs"]) {
    for (const args of [[r.cPath], ["--selftest"]]) {
      let out = "";
      try {
        out = execFileSync(process.execPath, [join(repoRoot, "scripts", which), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        const x = e as { stdout?: string; stderr?: string; status?: number };
        out = `${x.stdout ?? ""}${x.stderr ?? ""} exit ${x.status}`;
      }
      for (const l of out.split("\n").filter((x) => /CALL SITES|LOST WRITES|ZERO|planted facts|FAIL|<-|exit/.test(x))) console.log(`CDIAG ${which} ${args[0] === "--selftest" ? "selftest" : "tu"} | ${l.trim()}`);
    }
  }
  expect(c.length).toBeGreaterThan(0);
}, 600_000);
