/* LAB ONLY: attack on the built run of hits. Node, the build without it, the build with it (plain, sanitized, audited), with counters. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { test, vi } from "vitest";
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
  let t = 0;
  let s = '';
  for (let k = 0; k < size > n ? size : n; k++) { t += all[k].type; if (k % 97 === 0) s += ' ' + all[k].value; }
  console.log(i, t + s, effects);
}
function members(ctx, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = conv(ctx.list[i], ctx.opts.enc, ctx.defs[i]);
  let t = 0;
  let s = '';
  for (let k = 0; k < n; k++) { t += all[k].type; if (k % 97 === 0) s += ' ' + all[k].value; }
  console.log(t + s, effects);
}
class Command {
  constructor(list, defs, enc) { this.list = list; this.defs = defs; this.opts = { enc: enc }; this.n = list.length; }
  run() {
    const all = new Array(this.n);
    let i = 0;
    for (i = 0; i < this.n; i++) all[i] = conv(this.list[i], this.opts.enc, this.defs[i]);
    let t = 0;
  let s = '';
  for (let k = 0; k < this.n; k++) { t += all[k].type; if (k % 97 === 0) s += ' ' + all[k].value; }
  console.log(i, t + s, effects);
  }
}
class Opts {
  constructor() { this.k = 0; }
  get enc() { effects++; this.k++; return 'c' + (this.k % 2); }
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
  const p1 = JSON.parse('{"enc":"inherited"}');
  c.opts = Object.create(p1);
  c.run();
  const p2 = JSON.parse('{}');
  Object.defineProperty(p2, 'enc', { get: function () { effects++; return 'proto' + (effects % 2); }, enumerable: true });
  c.opts = Object.create(p2);
  c.run();
  c.opts = {};
  c.run();
  c.defs[300] = { get flags() { effects++; return 32; }, columnType: 253 };
  c.opts = { enc: 'utf8' };
  c.n = 751;
  c.run();
} else if (row === 'literalget') {
  members({ list: list, defs: defs, opts: { get enc() { effects++; return 'l' + (effects % 2); } } }, 751);
} else if (row === 'classget') {
  members({ list: list, defs: defs, opts: new Opts() }, 751);
} else if (row === 'middleget') {
  const inner = { enc: 'm' };
  members({ list: list, defs: defs, get opts() { effects++; return inner; } }, 751);
} else if (row === 'nullpath') {
  members({ list: list, defs: defs, opts: { enc: 'utf8' } }, 751);
  try { members({ list: list, defs: defs, opts: null }, 751); } catch (e) { console.log(e.name); }
  try { members({ list: null, defs: defs, opts: { enc: 'utf8' } }, 751); } catch (e) { console.log(e.name); }
  members({ list: list, defs: defs, opts: 7 }, 751);
}
`;

const TSHEAD = `interface Cfg { enc: string }
function conv(value: any, encoding: any, def: any): any {
  return { value: value === null ? null : String(value) + encoding, type: def.t };
}
const list: any = [];
const defs: any = [];
for (let i = 0; i < 751; i++) { list.push(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null); defs.push({ t: 253 }); }
let reads = 0;
`;
const FILL = `function fill(list: any, defs: any, n: number, cfg: Cfg): void {
  const all: any = [];
  for (let i = 0; i < n; i++) all[i] = conv(list[i], cfg.enc, defs[i]);
  let s = '';
  for (let k = 0; k < n; k += 97) s += ' ' + all[k].value;
  console.log(n, s, reads);
}
fill(list, defs, 751, { enc: 'utf8' });
`;
const REC_LITERAL = TSHEAD + FILL + `fill(list, defs, 751, { get enc(): string { reads++; return 'r' + (reads % 2); } });
`;
const REC_CLASS = TSHEAD + `class G { k = 0; get enc(): string { reads++; return 'g' + (reads % 2); } }
` + FILL + `fill(list, defs, 751, new G());
`;
const REC_UNTYPED = TSHEAD + FILL + `const raw: any = {};
Object.defineProperty(raw, 'enc', { get: function () { reads++; return 'u' + (reads % 2); }, enumerable: true });
fill(list, defs, 751, raw);
`;
const REC_FIELD = TSHEAD + `class G { get enc(): string { reads++; return 'f' + (reads % 2); } }
class Cmd {
  cfg: Cfg;
  constructor(cfg: Cfg) { this.cfg = cfg; }
  fill(list: any, defs: any, n: number): void {
    const all: any = [];
    for (let i = 0; i < n; i++) all[i] = conv(list[i], this.cfg.enc, defs[i]);
    let s = '';
    for (let k = 0; k < n; k += 97) s += ' ' + all[k].value;
    console.log(n, s, reads);
  }
}
new Cmd({ enc: 'utf8' }).fill(list, defs, 751);
new Cmd(new G()).fill(list, defs, 751);
`;
const REC_JSDOC = `'use strict';
let reads = 0;
function conv(value, encoding, def) {
  return { value: value === null ? null : String(value) + encoding, type: def.t };
}
/** @param {{ enc: string }} cfg @param {number} n */
function fill(list, defs, n, cfg) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = conv(list[i], cfg.enc, defs[i]);
  let s = '';
  for (let k = 0; k < n; k += 97) s += ' ' + all[k].value;
  console.log(n, s, reads);
}
const list = [];
const defs = [];
for (let i = 0; i < 751; i++) { list.push(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null); defs.push({ t: 253 }); }
fill(list, defs, 751, { enc: 'utf8' });
fill(list, defs, 751, { get enc() { reads++; return 'j' + (reads % 2); } });
`;
const PROGRAMS: [string, string, string, string[]][] = [
  ["js", "main.cjs", JS, ["base", "late", "grow", "method", "nullpath", "literalget", "classget", "middleget"]],
  ["rec-literal", "main.ts", REC_LITERAL, ["x"]],
  ["rec-class", "main.ts", REC_CLASS, ["x"]],
  ["rec-untyped", "main.ts", REC_UNTYPED, ["x"]],
  ["rec-field", "main.ts", REC_FIELD, ["x"]],
  ["rec-jsdoc", "main.cjs", REC_JSDOC, ["x"]],
];
const BUILDS: [string, Record<string, string>, boolean][] = [
  ["off", {}, false],
  ["on", { SCRIPTC_CRRUN: "1" }, false],
  ["on-san", { SCRIPTC_CRRUN: "1" }, true],
  ["audit", { SCRIPTC_CRRUN: "1", SCRIPTC_CALLREUSE_AUDIT: "1" }, false],
];

test.each(PROGRAMS.flatMap((p) => (["c", "llvm"] as const).map((b) => [p[0], b, p] as const)))("attack %s on %s", async (name, backend, [, file, source, rows]) => {
  {
    // the judgement only: this build rewrites nothing and its binary is never run
    const dir = mkdtempSync(join(tmpdir(), "scriptc-crrun-report-"));
    writeFileSync(join(dir, file), source);
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    });
    Object.assign(process.env, { SCRIPTC_CACHE_DIR: join(dir, "cache"), SCRIPTC_CRRUN: "1", SCRIPTC_CALLREUSE: "report" });
    try {
      await compile(join(dir, file), { outPath: join(dir, exeName("m")), outDir: dir, backend });
    } finally {
      spy.mockRestore();
      delete process.env["SCRIPTC_CACHE_DIR"];
      delete process.env["SCRIPTC_CRRUN"];
      delete process.env["SCRIPTC_CALLREUSE"];
    }
    for (const l of writes.join("").split("\n")) if (/^CALLREUSE (run|miss|summary|qualifies)/.test(l)) console.log(`CODE ${name} ${backend} REPORT ${l.replace(/\/tmp\/[^@ ]+\//, "")}`);
  }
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
        console.log(`CODE ${name} ${backend} ${build} REFUSED ${r.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`);
        continue;
      }
    } finally {
      for (const k of Object.keys(all)) delete process.env[k];
    }
    for (const row of rows) {
      const ours = spawnSync(binary, [row], { encoding: "utf8", env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" } });
      const node = spawnSync(process.execPath, [entry, row], { encoding: "utf8" });
      const text = String(ours.stderr);
      const stderr = text.split("\n").filter((l) => !l.startsWith("scriptc callreuse")).join("\n").trim();
      const pick = (head: string) => text.split("\n").find((l) => l.startsWith(head)) ?? "";
      const total = pick("scriptc callreuse:").split(" ").filter((w) => /^(find|hit|checked|differ)=/.test(w)).join(" ");
      const same = ours.stdout === node.stdout && ours.status === node.status;
      console.log(`CODE ${name} ${backend} ${build} ${row} same=${same} status=${ours.status}/${node.status} ${total} | ${pick("scriptc callreuse run:").slice(23)}` +
        (same ? "" : ` OURS=${JSON.stringify((ours.stdout + stderr).slice(0, 900))} NODE=${JSON.stringify(node.stdout.slice(0, 900))}`) +
        (stderr !== "" && same ? ` ERR=${JSON.stringify(stderr.slice(0, 300))}` : ""));
    }
  }
}, 900_000);
