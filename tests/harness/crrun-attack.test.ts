/* LAB ONLY: three programs the hand-made run of hits may answer wrongly, against Node and the same build without it. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const HEAD = `'use strict';
class Def {
  constructor(columnType, flags) {
    this.columnType = columnType;
    this.flags = flags;
  }
}
function toParameter(value, encoding, timezone, json, def) {
  let type = 253;
  let length = 0;
  let text = null;
  if (value !== null) {
    if (def && def.columnType === 8) type = 8;
    if (def && def.flags === 32) type += 1000;
    text = String(value) + encoding + timezone + json;
    length = text.length;
  }
  return { value: text, type: type, length: length, isNull: value === null };
}
const list = [];
const defs = [];
for (let i = 0; i < 300; i++) {
  list.push(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : 12);
  defs.push(new Def(253, 0));
}
`;
const PROGRAMS: Record<string, string> = {
  destread: `function convert(list, defs, timezone, json) {
  const n = list.length;
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = 0;
  for (let i = 0; i < n; i++) all[i] = toParameter(list[i], all[40].type, timezone, json, defs[i]);
  let lengths = 0;
  for (let i = 0; i < all.length; i++) lengths += all[i].length;
  console.log(all.length, lengths);
}
convert(list, defs, 'local', false);
convert(list, defs, 'local', false);
`,
  steptwo: `function convert(list, defs, encoding, timezone, json) {
  const n = list.length;
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = 0;
  for (let i = 0; i < n; i += 2) all[i] = toParameter(list[i], encoding, timezone, json, defs[i]);
  let untouched = 0;
  for (let i = 0; i < all.length; i++) if (all[i].type === undefined) untouched++;
  console.log(all.length, untouched);
}
convert(list, defs, 'utf8', 'local', false);
convert(list, defs, 'utf8', 'local', false);
`,
  second: `function convert(list, defs, encoding, timezone, json) {
  const n = list.length;
  const all = new Array(n);
  let seen = 0;
  for (let i = 0; i < n; i++, seen++) all[i] = toParameter(list[i], encoding, timezone, json, defs[i]);
  let lengths = 0;
  for (let i = 0; i < all.length; i++) lengths += all[i].length;
  console.log(all.length, lengths, seen);
}
convert(list, defs, 'utf8', 'local', false);
convert(list, defs, 'utf8', 'local', false);
`,
};

const CASES = Object.keys(PROGRAMS).flatMap((p) => (["c", "llvm"] as const).map((b) => [p, b] as const));

test.each(CASES)("attack %s on %s", async (name, backend) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-crrun-attack-"));
  const entry = join(dir, "main.cjs");
  writeFileSync(entry, HEAD + PROGRAMS[name]);
  const out: Record<string, string> = {};
  for (const run of ["0", "1"]) {
    const binary = join(dir, `m${run}`);
    process.env["SCRIPTC_CRRUN"] = run;
    process.env["SCRIPTC_CACHE_DIR"] = join(dir, `cache${run}`);
    try {
      const r = await compile(entry, { outPath: binary, outDir: dir, backend });
      if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    } finally {
      delete process.env["SCRIPTC_CRRUN"];
      delete process.env["SCRIPTC_CACHE_DIR"];
    }
    const stats = join(dir, `stats${run}.txt`);
    const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_CRRUN_STATS: stats } });
    let line = "";
    try {
      line = readFileSync(stats, "utf8").trim();
    } catch {}
    out[run] = ours.stdout;
    console.log(`ATTACK ${name} ${backend} run=${run} status=${ours.status} out=${JSON.stringify(ours.stdout)} ${line}`);
  }
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  console.log(`ATTACK ${name} ${backend} node out=${JSON.stringify(node.stdout)}`);
  expect(out["0"]).toBe(node.stdout);
  expect(out["1"]).toBe(node.stdout);
}, 300_000);
