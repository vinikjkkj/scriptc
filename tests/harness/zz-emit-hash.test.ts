import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const ROWS = [
  "27952-short-concat-chains-join-in-one-pass",
  "27966-ascii-copy-loop-keeps-every-bound-case",
  "27967-a-module-const-is-read-without-taking-a-reference",
];

test("hash of the emitted C and LLVM of the named rows", async () => {
  for (const row of ROWS) {
    for (const backend of ["c", "llvm"] as const) {
      const dir = await mkdtemp(join(process.env["TMPDIR"] ?? "/tmp", "emit-"));
      const res = await compile(resolve("tests/corpus", `${row}.ts`), { outPath: join(dir, exeName("program")), outDir: dir, backend });
      const all = (await readdir(dir, { recursive: true })).filter((f) => /\.(c|ll)$/.test(String(f))).sort();
      for (const f of all) {
        const text = (await readFile(join(dir, String(f)), "utf8")).split(dir).join("<dir>");
        console.log(`EMIT ${row.slice(0, 5)} ${backend} ${String(f)} ok=${String(res.ok)} lines=${text.split("\n").length} sha=${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
      }
      if (all.length === 0) console.log(`EMIT ${row.slice(0, 5)} ${backend} NO-SOURCE ok=${String(res.ok)}`);
    }
  }
}, 900_000);
