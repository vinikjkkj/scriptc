import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "../src/index.js";

const PROGRAM = "// A plain record read through a narrower type that then reaches untyped code: a write there reaches the record.\ninterface Stored {\n  name: string;\n  count: number;\n}\ninterface Named {\n  name: string;\n}\n\nconst records = new Map<string, Stored>();\nrecords.set(\"k\", { name: \"a\", count: 1 });\n\nfunction get(): Named | undefined {\n  return records.get(\"k\");\n}\n\nfunction rename(value: unknown): void {\n  (value as Record<string, unknown>)[\"name\"] = \"b\";\n}\n\nconst narrow = get();\nrename(narrow);\nconsole.log(records.get(\"k\")?.name, narrow?.name, records.get(\"k\")?.count);\nif (narrow) console.log(JSON.stringify(narrow));\n";

for (const fix of ["", "1"]) test(`probe ${fix}`, async () => {
  process.env["SCRIPTC_SIGFIX"] = fix;
  process.stderr.write(`PROBE === fix=${fix}\n`);
  const dir = await mkdtemp(join(tmpdir(), "scriptc-eprobe-"));
  const src = join(dir, "e.ts");
  await writeFile(src, PROGRAM, "utf8");
  const res = await compile(src, { outPath: join(dir, "e"), outDir: dir, backend: "c", emitOnly: true });
  if (!res.ok) throw new Error(res.diagnostics[0]?.message ?? "?");
  const tu = await readFile(res.cPath, "utf8");
  for (const m of tu.matchAll(/^[^\n;]*\bsc_f_\w*(retag|get)\w*\([^;\n]*\) \{/gm)) {
    console.log(tu.slice(m.index, tu.indexOf("\n}\n", m.index) + 2).split("\n").map((l) => `PROBE C ${l}`).join("\n"));
  }
  console.log(`PROBE RESULT fix=${fix} copyDc=${String(/sc_dc_/.test(tu))}`);
}, 600_000);
