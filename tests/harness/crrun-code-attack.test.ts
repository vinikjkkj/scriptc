/* LAB ONLY: attack on the built run of hits. Node, the build without it, the build with it (plain, sanitized, audited), with counters. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { test } from "vitest";
import { exeName } from "./exe.js";

const JS = `'use strict';
class Def {
  constructor(columnType, flags) { this.columnType = columnType; this.flags = flags; }
}
let effects = 0;
function conv(value, encoding, def) {
  let type = 253;
  let text = null;
  if (value !== null && value !== undefined) {
    if (def && def.columnType === 8) type = 8;
    if (def && def.flags === 32) type += 1000;
    text = String(value) + encoding;
  }
  return { value: text, type: type, isNull: value === null };
}
function sum(all) {
  let t = 0;
  let s = '';
  for (let k = 0; k < all.length; k++) { t += all[k].type; if (k % 97 === 0) s += ' ' + all[k].value; }
  return all.length + ' ' + t + s;
}
function make(n, distinct) {
  const list = [];
  const defs = [];
  for (let i = 0; i < n; i++) {
    list.push(i < distinct ? 'u' + i : i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null);
    defs.push(new Def(253, 0));
  }
  return { list: list, defs: defs };
}
function plain(list, defs, n, size) {
  const all = new Array(size);
  let i = 0;
  for (i = 0; i < n; i++) all[i] = conv(list[i], 'utf8', defs[i]);
  console.log(i, sum(all), effects);
}
function members(ctx, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = conv(ctx.list[i], ctx.opts.enc, ctx.defs[i]);
  console.log(sum(all), effects);
}
class Command {
  constructor(list, defs, enc) { this.list = list; this.defs = defs; this.opts = { enc: enc }; this.n = list.length; }
  run() {
    const all = new Array(this.n);
    let i = 0;
    for (i = 0; i < this.n; i++) all[i] = conv(this.list[i], this.opts.enc, this.defs[i]);
    console.log(i, sum(all), effects);
  }
}
const row = process.argv[2];
const m = make(751, row === 'late' ? 40 : 0);
const list = m.list;
const defs = m.defs;
if (row === 'base' || row === 'late') plain(list, defs, 751, 751);
else if (row === 'grow') { plain(list, defs, 751, 5); plain(list, defs, 751, 0); plain(list, defs, 751, 400); }
else if (row === 'method') {
  const c = new Command(list, defs, 'utf8');
  c.run();
  c.opts = { enc: 'latin1' };
  c.run();
  Object.defineProperty(c.opts, 'enc', { get: function () { effects++; return 'got' + (effects % 2); }, enumerable: true, configurable: true });
  c.run();
  c.n = 12;
  c.opts = Object.create({ enc: 'inherited' });
  c.run();
  c.opts = Object.create({ get enc() { effects++; return 'proto' + (effects % 2); } });
  c.run();
  c.opts = {};
  c.run();
  Object.defineProperty(c.defs[300], 'flags', { get: function () { effects++; return 32; }, enumerable: true, configurable: true });
  c.opts = { enc: 'utf8' };
  c.n = 751;
  c.run();
} else if (row === 'nullpath') {
  members({ list: list, defs: defs, opts: { enc: 'utf8' } }, 751);
  try { members({ list: list, defs: defs, opts: null }, 751); } catch (e) { console.log(e.name); }
  try { members({ list: null, defs: defs, opts: { enc: 'utf8' } }, 751); } catch (e) { console.log(e.name); }
  members({ list: list, defs: defs, opts: 7 }, 751);
}
`;

const TS = `interface Cfg { enc: string }
function conv(value: any, encoding: any, def: any): any {
  return { value: value === null ? null : String(value) + encoding, type: def.t };
}
function fill(list: any[], defs: any[], n: number, cfg: Cfg): void {
  const all: any = new Array(n);
  for (let i = 0; i < n; i++) all[i] = conv(list[i], cfg.enc, defs[i]);
  let s = '';
  for (let k = 0; k < n; k += 97) s += ' ' + all[k].value;
  console.log(n, s);
}
const list: any[] = [];
const defs: any[] = [];
for (let i = 0; i < 751; i++) { list.push(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null); defs.push({ t: 253 }); }
let reads = 0;
const raw: any = {};
Object.defineProperty(raw, 'enc', { get: function () { reads++; return 'r' + (reads % 2); }, enumerable: true });
const row = process.argv[2];
fill(list, defs, 751, { enc: 'utf8' });
if (row === 'record') { fill(list, defs, 751, raw as Cfg); console.log(reads); }
`;

const PROGRAMS: [string, string, string[]][] = [
  ["main.cjs", JS, ["base", "late", "grow", "method", "nullpath"]],
  ["main.ts", TS, ["record"]],
];
const BUILDS: [string, Record<string, string>, boolean][] = [
  ["off", {}, false],
  ["on", { SCRIPTC_CRRUN: "1" }, false],
  ["on-san", { SCRIPTC_CRRUN: "1" }, true],
  ["audit", { SCRIPTC_CRRUN: "1", SCRIPTC_CALLREUSE_AUDIT: "1" }, false],
];

test.each(PROGRAMS.flatMap((p) => (["c", "llvm"] as const).map((b) => [p[0], b, p] as const)))("attack %s on %s", async (_n, backend, [file, source, rows]) => {
  for (const [build, env, sanitize] of BUILDS) {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-crrun-code-"));
    const entry = join(dir, file);
    writeFileSync(entry, source);
    const binary = join(dir, exeName("m"));
    const all = { SCRIPTC_CACHE_DIR: join(dir, "cache"), ...env };
    Object.assign(process.env, all);
    try {
      const r = await compile(entry, { outPath: binary, outDir: dir, backend, sanitize });
      if (!r.ok) {
        console.log(`CODE ${file} ${backend} ${build} REFUSED ${r.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`);
        continue;
      }
    } finally {
      for (const k of Object.keys(all)) delete process.env[k];
    }
    for (const row of rows) {
      const stats = join(dir, `${row}.stats`);
      rmSync(stats, { force: true });
      const ours = spawnSync(binary, [row], { encoding: "utf8", env: { ...process.env, SCRIPTC_CALLREUSE_STATS: stats } });
      const node = spawnSync(process.execPath, [entry, row], { encoding: "utf8" });
      let text = "";
      try {
        text = readFileSync(stats, "utf8");
      } catch {}
      const pick = (head: string) => text.split("\n").find((l) => l.startsWith(head)) ?? "";
      const total = pick("scriptc callreuse:").split(" ").filter((w) => /^(find|hit|checked|differ)=/.test(w)).join(" ");
      const same = ours.stdout === node.stdout && ours.status === node.status;
      console.log(`CODE ${file} ${backend} ${build} ${row} same=${same} status=${ours.status}/${node.status} ${total} | ${pick("scriptc callreuse run:").slice(23)}` +
        (same ? "" : ` OURS=${JSON.stringify((ours.stdout + ours.stderr).slice(0, 900))} NODE=${JSON.stringify(node.stdout.slice(0, 900))}`) +
        (ours.stderr !== "" && same ? ` ERR=${JSON.stringify(ours.stderr.slice(0, 300))}` : ""));
    }
  }
}, 900_000);
