import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const ROWS = [
  "27585-a-stored-record-returned-as-the-narrower-interface-is-the-same-object",
  "27640-a-viewed-record-target-is-not-grown-by-a-later-width-merge",
  "27802-view-union-arm",
  "27804-view-union-collected",
  "27860-view-narrow-struct-source",
  "27970-a-record-returned-as-a-narrower-type-is-the-same-record",
];

test("hash of the emitted C and LLVM of the named rows", async () => {
  for (const row of ROWS) {
    for (const backend of ["c", "llvm"] as const) {
      const dir = await mkdtemp(join(process.env["TMPDIR"] ?? "/tmp", "emit-"));
      const res = await compile(resolve("tests/corpus", `${row}.ts`), { outPath: join(dir, exeName("program")), outDir: dir, backend });
      const all = (await readdir(dir, { recursive: true })).filter((f) => /\.(c|ll)$/.test(String(f))).sort();
      for (const f of all) {
        const text = (await readFile(join(dir, String(f)), "utf8")).split(dir).join("<dir>");
        if (String(f).endsWith(".c")) console.log(text.split("\n").map((l) => `SRC ${row.slice(0, 5)}|${l}`).join("\n"));
        console.log(`EMIT ${row.slice(0, 5)} ${backend} ${String(f)} ok=${String(res.ok)} lines=${text.split("\n").length} sha=${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
      }
      if (all.length === 0) console.log(`EMIT ${row.slice(0, 5)} ${backend} NO-SOURCE ok=${String(res.ok)}`);
    }
  }
}, 900_000);
