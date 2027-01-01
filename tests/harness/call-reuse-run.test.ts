/* The run of hits (ir/call-reuse.ts): a counted loop whose whole body is a qualified site, its hits stored by one runtime
 * loop. Each row is one run of one program, compared with Node, with the counters of that run: a row the run is meant to take shows turns
 * taken, a row it is meant to leave shows why. The refused shapes are the compiler's report. The audit rows are the positive control. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { exeName } from "./exe.js";

const SOURCE = `'use strict';
class Def {
  constructor(columnType, flags) {
    this.columnType = columnType;
    this.flags = flags;
  }
}
let effects = 0;
class GetterDef {
  get columnType() { return 8; }
  get flags() { effects++; return 0; }
}
class GetterContext {
  constructor(list, defs) {
    this.list = list;
    this.defs = defs;
  }
  get opts() {
    effects++;
    return u({ encoding: 'utf8' });
  }
}
// every value through here is untyped to the compiler, as a server's rows are
function u(x) {
  return JSON.parse('[0]').map(function () { return x; })[0];
}
function conv(value, encoding, def) {
  if (value === 'boom') throw new Error('boom');
  let type = 253;
  let text = null;
  if (value !== null && value !== undefined) {
    if (def && def.columnType === 8) type = 8;
    if (def && def.flags === 32) type += 1000;
    text = String(value) + encoding + (Object.is(value, -0) ? 'neg' : '');
  }
  return { value: text, type: type, isNull: value === null };
}
function make(n) {
  const list = u([]);
  const defs = u([]);
  for (let i = 0; i < n; i++) {
    list.push(u(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null));
    defs.push(u(new Def(253, 0)));
  }
  return { list: list, defs: defs };
}
function plain(list, defs, n, encoding) {
  const all = new Array(n);
  let i = 0;
  let failed = '';
  try {
    for (i = 0; i < n; i++) all[i] = conv(list[i], encoding, defs[i]);
  } catch (e) {
    failed = e.message;
  }
  let types = 0;
  let text = '';
  const done = failed === '' ? n : i;
  for (let k = 0; k < done; k++) {
    types += all[k].type;
    if (k % 50 === 0 || all[k].type !== 253 || (k > 495 && k < 520)) text += ' ' + k + ':' + all[k].type + ':' + all[k].value;
  }
  console.log(n, i, failed, types, effects, text);
}
function bylength(list, defs, encoding) {
  const all = new Array(list.length);
  let i = 0;
  for (; i < list.length; i++) all[i] = conv(list[i], encoding, defs[i]);
  let text = '';
  for (let k = 0; k < list.length; k += 25) text += ' ' + all[k].value;
  console.log(i, text);
}
function members(ctx, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = conv(ctx.list[i], ctx.opts.encoding, ctx.defs[i]);
  let text = '';
  for (let k = 0; k < n; k++) if (k % 50 === 0 || all[k].type !== 253) text += ' ' + k + ':' + all[k].type + ':' + all[k].value;
  console.log(n, effects, text);
}
function twice(list, defs, n, filled) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = filled;
  for (let i = 0; i < n; i++) all[i] = conv(list[i], 'utf8', defs[i]);
  let a = 0;
  for (let k = 0; k < n; k++) a += all[k].type;
  for (let k = 300; k < n; k++) defs[k] = u(new Def(8, 0));
  for (let i = 0; i < n; i++) all[i] = conv(list[i], 'utf8', defs[i]);
  let b = 0;
  for (let k = 0; k < n; k++) b += all[k].type;
  console.log(a, b);
}
function destread(list, defs, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = 0;
  for (let i = 0; i < n; i++) all[i] = conv(list[i], 'utf8', all[40].type);
  console.log(all[39].value, all[41].value, all[n - 1].value);
}
function aliasread(list, defs, n) {
  const all = new Array(n);
  const other = all;
  for (let i = 0; i < n; i++) all[i] = 0;
  for (let i = 0; i < n; i++) all[i] = conv(list[i], 'utf8', other[40].type);
  console.log(all[39].value, all[41].value, all[n - 1].value);
}
function destsource(list, defs, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = list[i];
  for (let i = 0; i < n; i++) all[i] = conv(all[i], 'utf8', defs[i]);
  console.log(all[0].value, all[n - 1].value);
}
function destbound(list, defs, n) {
  const all = new Array(n);
  for (let i = 0; i < all.length; i++) all[i] = conv(list[i], 'utf8', defs[i]);
  console.log(all[0].value, all[n - 1].value);
}
function bytwo(list, defs, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i += 2) all[i] = conv(list[i], 'utf8', defs[i]);
  console.log(all[0].value, all[2].value);
}
function counted(list, defs, n) {
  const all = new Array(n);
  let seen = 0;
  for (let i = 0; i < n; i++, seen++) all[i] = conv(list[i], 'utf8', defs[i]);
  console.log(seen, all[n - 1].value);
}
const row = process.argv[2];
const m = make(751);
const list = m.list;
const defs = m.defs;
if (row === 'changed') defs[501] = u(new Def(8, 32));
if (row === 'replaced') defs[501] = u({ columnType: 8, flags: 0 });
if (row === 'frozen') defs[501] = u(Object.freeze({ columnType: 8, flags: 0 }));
if (row === 'getter') {
  defs[501] = u({ columnType: 253 });
  Object.defineProperty(defs[501], 'flags', { get: function () { effects++; return 32; }, enumerable: true });
}
if (row === 'proxy') defs[501] = new Proxy(u({ columnType: 8, flags: 0 }), { get: function (t, k) { effects++; return t[k]; } });
if (row === 'hole') delete list[501];
if (row === 'classhint') defs[501] = u(new GetterDef());
if (row === 'accessor') list[501] = u({ toString: function () { effects++; return 'got'; } });
if (row === 'bigint') list[501] = u(10n);
if (row === 'nan') { list[501] = u(NaN); list[502] = u(0); list[503] = u(-0); list[504] = u(0); }
if (row === 'throw') list[501] = u('boom');
if (row === 'zero') plain(list, defs, 0, 'utf8');
else if (row === 'one') plain(list, defs, 1, 'utf8');
else if (row === 'nine') plain(list, defs, 9, 'utf8');
else if (row === 'ten') plain(list, defs, 10, 'utf8');
else if (row === 'bound') { plain(list, defs, 751, 'utf8'); plain(list, defs, 100, 'utf8'); plain(list, defs, 760, 'utf8'); }
else if (row === 'length') { bylength(list, defs, 'utf8'); bylength(list.slice(0, 200), defs, 'latin1'); }
else if (row === 'view') {
  const typed = [];
  for (let i = 0; i < 751; i++) typed.push(i % 2 === 0 ? 'x' : 'y');
  plain(typed, defs, 751, 'utf8');
} else if (row === 'members') members(u({ list: list, opts: { encoding: 'utf8' }, defs: defs }), 751);
else if (row === 'membergetter') {
  const opts = u({});
  Object.defineProperty(opts, 'encoding', { get: function () { effects++; return 'utf8'; }, enumerable: true });
  members(u({ list: list, opts: opts, defs: defs }), 751);
} else if (row === 'memberproxy') members(new Proxy(u({ list: list, opts: { encoding: 'utf8' }, defs: defs }), { get: function (t, k) { effects++; return t[k]; } }), 751);
else if (row === 'classgetter') members(u(new GetterContext(list, defs)), 751);
else if (row === 'twice') twice(list, defs, 751, 0);
else if (row === 'oldobject') twice(list, defs, 751, u({ type: 1 }));
else if (row === 'refused') { destread(list, defs, 751); aliasread(list, defs, 751); destsource(list, defs, 751); destbound(list, defs, 751); bytwo(list, defs, 751); counted(list, defs, 751); }
else plain(list, defs, 751, 'utf8');
`;

/* row, and the counters that must be above zero; "turn" alone is a row the run takes whole or nearly */
const ROWS: [string, string[]][] = [
  ["base", ["turn"]],
  ["changed", ["turn", "miss"]],
  ["replaced", ["turn"]],
  ["frozen", ["turn"]],
  ["getter", ["turn", "field"]],
  ["proxy", ["turn", "elem"]],
  ["hole", ["turn", "elem"]],
  ["accessor", ["turn", "elem"]],
  ["bigint", ["turn", "elem"]],
  ["nan", ["turn", "elem"]],
  ["throw", ["turn", "miss"]],
  ["zero", []],
  ["one", []],
  ["nine", []],
  ["ten", []],
  ["bound", ["turn"]],
  ["length", ["turn"]],
  ["view", ["turn"]],
  ["members", ["turn"]],
  ["classgetter", ["operand"]],
  ["classhint", ["turn", "field"]],
  ["membergetter", ["operand"]],
  ["memberproxy", ["operand"]],
  ["twice", ["turn"]],
  ["oldobject", ["slot"]],
  ["refused", []],
];

const REFUSED: [string, RegExp][] = [
  ["destread", /operand 2 reads the destination/],
  ["aliasread", /operand 2 reads the destination/],
  ["destbound", /the bound reads the destination/],
];

async function build(backend: "c" | "llvm", env: Record<string, string>): Promise<{ binary: string; entry: string; dir: string; report: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-crrun-"));
  const entry = join(dir, "main.cjs");
  writeFileSync(entry, SOURCE);
  const binary = join(dir, exeName("m"));
  const writes: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  });
  // SCRIPTC_CALLREUSE=report only judges: it rewrites nothing, so the program that runs is built without it
  const set = { ...env };
  Object.assign(process.env, set);
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend, sanitize: process.platform === "linux" && process.env["SCRIPTC_SAN"] === "1" });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message} ${JSON.stringify(d, (k, v) => (k === "sourceFile" || (typeof v === "string" && v.length > 200) ? undefined : v))}`).join("\n"));
  } finally {
    spy.mockRestore();
    for (const k of Object.keys(set)) delete process.env[k];
  }
  return { binary, entry, dir, report: writes.join("").split("\n").filter((l) => l.startsWith("CALLREUSE ")) };
}

function run(built: { binary: string; entry: string; dir: string }, row: string): { ours: ReturnType<typeof spawnSync>; node: ReturnType<typeof spawnSync>; counters: Record<string, number>; line: string } {
  const ours = spawnSync(built.binary, [row], { encoding: "utf8", env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" } });
  const node = spawnSync(process.execPath, [built.entry, row], { encoding: "utf8" });
  const text = String(ours.stderr);
  const line = text.split("\n").find((l) => l.startsWith("scriptc callreuse run:")) ?? "";
  const counters = Object.fromEntries([...line.matchAll(/(\w+)=(\d+)/g)].map((x) => [x[1]!, Number(x[2])]));
  console.log(row, `status=${ours.status} signal=${ours.signal}`, text.trim() || "(no stats)");
  return { ours, node, counters, line };
}

describe.each(["c", "llvm"] as const)("the run of hits, %s", (backend) => {
  let built: Awaited<ReturnType<typeof build>>;
  let report: string[] = [];
  beforeAll(async () => {
    report = (await build(backend, { SCRIPTC_CALLREUSE: "report" })).report;
    console.log(report.join("\n"));
    built = await build(backend, {});
  }, 600_000);

  test("the shapes that are refused say why", () => {
    for (const [fn, why] of REFUSED) expect(report.filter((l) => l.includes(` in ${fn} `) && l.includes("run miss")).join("\n"), fn).toMatch(why);
    // the call reuse itself does not take a loop that feeds an element back to the callee
    expect(report.filter((l) => l.startsWith("CALLREUSE miss") && l.includes(" in destsource ")).length).toBe(1);
    for (const fn of ["bytwo", "counted", "destsource"]) expect(report.filter((l) => l.includes(` in ${fn} `) && l.includes("run qualifies")), fn).toEqual([]);
    for (const fn of ["plain", "bylength", "members", "twice"]) expect(report.filter((l) => l.includes(` in ${fn} `) && l.includes("run qualifies")).length, fn).toBeGreaterThan(0);
  });

  test.each(ROWS)("%s prints what Node prints", (row, above) => {
    const r = run(built, row);
    expect(r.node.status).toBe(0);
    expect(r.ours.stdout).toBe(r.node.stdout);
    expect(r.ours.status).toBe(0);
    for (const name of above) expect(r.counters[name] ?? 0, `${name} in ${r.line}`).toBeGreaterThan(0);
  });

  test("audit: every matched turn is run as written and agrees", async () => {
    const audited = await build(backend, { SCRIPTC_CALLREUSE_AUDIT: "1" });
    for (const row of ["base", "changed", "members", "twice"]) {
      const r = run(audited, row);
      expect(r.ours.stdout).toBe(r.node.stdout);
      expect(r.counters["audited"] ?? 0, r.line).toBeGreaterThan(500);
      expect(r.counters["turn"] ?? -1).toBe(0);
      expect(r.ours.stderr).not.toContain("RESULT differs");
      expect(r.ours.stderr).not.toContain("another entry");
    }
  }, 600_000);

  test("audit: one planted entry is caught", async () => {
    const planted = await build(backend, { SCRIPTC_CALLREUSE_AUDIT: "entry" });
    const r = run(planted, "base");
    expect(r.ours.stderr).toContain("RESULT differs");
  }, 600_000);
});
