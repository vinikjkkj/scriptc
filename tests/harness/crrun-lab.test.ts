/* LAB ONLY: the hand-made run of conversion hits (scr_cr_run) against Node, and a hint field planted at one element leaving the run there. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const SOURCE = `'use strict';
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
function convert(list, defs, encoding, timezone, json) {
  const n = list.length;
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = toParameter(list[i], encoding, timezone, json, defs[i]);
  return all;
}
function show(all) {
  let types = 0;
  let lengths = 0;
  let odd = [];
  for (let i = 0; i < all.length; i++) {
    types += all[i].type;
    lengths += all[i].length;
    if (all[i].type !== 253) odd.push(i + ':' + all[i].type);
  }
  console.log(all.length, types, lengths, odd.join(' '));
}
const list = [];
const defs = [];
for (let i = 0; i < 751; i++) {
  list.push(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null);
  defs.push(new Def(253, 0));
}
show(convert(list, defs, 'utf8', 'local', false));
defs[500] = new Def(8, 0);
show(convert(list, defs, 'utf8', 'local', false));
defs[500] = new Def(253, 32);
show(convert(list, defs, 'utf8', 'local', false));
`;

test.each(["c", "llvm"] as const)("the run of hits prints what Node prints and leaves at a planted hint, %s", async (backend) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-crrun-"));
  const entry = join(dir, "main.cjs");
  writeFileSync(entry, SOURCE);
  const binary = join(dir, "m");
  // why a site is or is not taken, printed by the compiler
  process.env["SCRIPTC_CALLREUSE"] = "report";
  await compile(entry, { outPath: binary, outDir: dir, backend });
  delete process.env["SCRIPTC_CALLREUSE"];
  const saved = { run: process.env["SCRIPTC_CRRUN"], cache: process.env["SCRIPTC_CACHE_DIR"] };
  process.env["SCRIPTC_CRRUN"] = "1";
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_CRRUN"];
    if (saved.run !== undefined) process.env["SCRIPTC_CRRUN"] = saved.run;
    delete process.env["SCRIPTC_CACHE_DIR"];
    if (saved.cache !== undefined) process.env["SCRIPTC_CACHE_DIR"] = saved.cache;
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_CRRUN_STATS: stats, SCRIPTC_CRRUN_TRACE: "1" } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let line = "";
  try {
    line = readFileSync(stats, "utf8");
  } catch {}
  console.log(backend, line, ours.stderr);
  expect(ours.stdout).toBe(node.stdout);
  expect(ours.status).toBe(0);
  expect(Number(/ elem=(\d+)/.exec(line)?.[1] ?? 0)).toBeGreaterThan(2000);
  expect(ours.stderr).toContain("crrun left at 500\n");
}, 300_000);
