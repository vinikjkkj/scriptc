/* SCRIPTC_BYTECOPY (ir/byte-copy.ts): rows 28540-28569 answer as Node does with the piece on, the rows built to hit do hit (counted by running),
 * and the audit catches one planted wrong byte. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const rows = readdirSync(corpus).filter((f) => /^285[46]\d-bytecopy-/.test(f));
const mustHit = /^2856[1239]-/;

/* The programs the piece rewrites nothing in: they link none of the runtime and print no counter line. Any other program must print one,
 * so a pass that stopped rewriting is red, not silent. */
const NOT_REWRITTEN = new Set([
  "28540-bytecopy-overlapping-stores",
  "28541-bytecopy-utf8write-short",
  "28542-bytecopy-writes-a-field",
  "28543-bytecopy-grows-the-buffer",
  "28545-bytecopy-method-overridden-in-a-subclass",
  "28546-bytecopy-mutable-capture",
  "28549-bytecopy-operand-follows-position",
  "28566-bytecopy-short-width-parameter",
  "28567-bytecopy-short-width-local",
]);

async function run(row: string, backend: "c" | "llvm", mode: "0" | "1" | "audit" | "plant" | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
  const entry = join(corpus, row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  // undefined: as shipped, the variable unset
  if (mode !== undefined) process.env["SCRIPTC_BYTECOPY"] = mode;
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    if (saved === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = saved;
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let line = "";
  try {
    line = readFileSync(stats, "utf8").trim();
  } catch {}
  console.log(`${row} ${backend} ${mode}: ${line || "no site"}`);
  if (NOT_REWRITTEN.has(row)) expect(line, `${row} is listed as not rewritten and printed a counter line`).toBe("");
  // a planted byte ends the run at its first copy, before the line is written
  else if (mode !== "plant") expect(line, `${row}: no counter line`).not.toBe("");
  return { ours, node, hit: Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0), compared: Number(/ compared=(\d+)/.exec(line)?.[1] ?? 0) };
}

describe("byte copy", () => {
  test("byte report", async () => {
    for (const row of ["28561-bytecopy-hit-padded-parameters", "28562-bytecopy-hit-hinted-numbers"]) {
      process.env["SCRIPTC_BYTECOPY"] = "report";
      const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
      const r = await compile(join(corpus, row, "main.cjs"), { outPath: join(dir, exeName("m")), outDir: dir, backend: "c" });
      delete process.env["SCRIPTC_BYTECOPY"];
      expect(r.ok).toBe(true);
    }
  });
  test.each(rows.flatMap((row) => (["c", "llvm"] as const).map((b) => [row, b] as const)))("byte copy %s on %s", async (row, backend) => {
    const { ours, node, hit } = await run(row, backend, undefined);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    if (mustHit.test(row)) expect(hit).toBeGreaterThan(0);
  });
  test.each(["c", "llvm"] as const)("byte control: a rewritten row built with the piece off is red, %s", async (backend) => {
    await expect(run("28561-bytecopy-hit-padded-parameters", backend, "0")).rejects.toThrow(/no counter line/);
  });
  test.each(["c", "llvm"] as const)("byte control: with the call reuse off the piece is off too, %s", async (backend) => {
    process.env["SCRIPTC_CALLREUSE"] = "0";
    try {
      await expect(run("28561-bytecopy-hit-padded-parameters", backend, undefined)).rejects.toThrow(/no counter line/);
    } finally {
      delete process.env["SCRIPTC_CALLREUSE"];
    }
  });
  test.each((["c", "llvm"] as const).flatMap((b) => rows.filter((r) => mustHit.test(r)).map((r) => [r, b] as const)))("byte audit %s on %s", async (row, backend) => {
    const clean = await run(row, backend, "audit");
    expect(clean.ours.stdout).toBe(clean.node.stdout);
    expect(clean.compared).toBeGreaterThan(0);
    const planted = await run(row, backend, "plant");
    expect(planted.ours.status).not.toBe(0);
    expect(planted.ours.stderr).toContain("bytecopy audit");
  });
});

/* A name a writer resolves, changed four ways: the piece must print what the same build prints with it off. Node's output is printed beside, so
 * a door main itself ignores is seen. */
const packet = readFileSync(join(corpus, "28561-bytecopy-hit-padded-parameters", "packet.cjs"), "utf8");
const loop = `'use strict';
const Packet = require('./packet.cjs');
function replace(target, name, fn) { const before = target[name]; target[name] = fn; return before; }
function param(value, writer, byteLength) { return { value: value, writer: writer, byteLength: byteLength, isNull: false }; }
function serialize(packet, all) {
  for (let i = 0; i < all.length; i++) { const p = all[i]; if (!p.isNull) p.writer.call(packet, p.value, p.byteLength); }
  return packet;
}
function show(label, packet) { console.log(label, packet.offset, packet.buffer.toString('hex')); }
const P = new Packet(Buffer.alloc(0));
const all = [];
for (let i = 0; i < 12; i++) all.push(param(4, P.writeInt8), param('ab', P.writeLengthCodedUtf8String, 2));
let seen = 0;
`;
const tail = `for (let r = 0; r < 3; r++) show('turn', serialize(new Packet(Buffer.alloc(96)), all));
console.log('seen', seen);
`;
const changes: [string, string, string?][] = [
  ["inner-method-on-the-prototype", `const proto = Object.getPrototypeOf(P);
const plain = proto.writeInt8;
replace(proto, 'writeInt8', function (n) { seen++; plain.call(this, n ^ 1); });
${tail}`],
  ["own-method-on-the-packet", `for (let r = 0; r < 3; r++) {
  const packet = new Packet(Buffer.alloc(96));
  const plain = packet.writeInt8;
  replace(packet, 'writeInt8', function (n) { seen++; plain.call(this, n ^ 1); });
  show('own', serialize(packet, all));
}
console.log('seen', seen);
`],
  ["subclass-overrides-an-inner-method", `class Sub extends Packet { writeInt8(n) { seen++; super.writeInt8(n ^ 1); } }
for (let r = 0; r < 3; r++) show('sub', serialize(new Sub(Buffer.alloc(96)), all));
console.log('seen', seen);
`],
  ["buffer-prototype-method-replaced", `const plain = Buffer.prototype.writeUInt8;
replace(Buffer.prototype, 'writeUInt8', function (v, o) { seen++; return plain.call(this, v ^ 1, o); });
${tail}`],
];
async function printed(entry: string, backend: "c" | "llvm", mode: "0" | "1") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_BYTECOPY"] = mode;
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) return `refused: ${r.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`;
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_CACHE_DIR"];
  }
  const stats = join(dir, "stats.txt");
  const o = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  if (mode === "1") {
    try {
      console.log(`${entry.slice(-40)} ${backend}: ${readFileSync(stats, "utf8").trim()}`);
    } catch {
      console.log("no site");
    }
  }
  return `${o.status}\n${o.stdout}`;
}
describe("byte copy, names that change", () => {
  test.each(changes.flatMap(([name, body]) => (["c", "llvm"] as const).map((b) => [name, b, body] as const)))("byte copy name %s on %s", async (_name, backend, body) => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-name-"));
    writeFileSync(join(dir, "packet.cjs"), packet);
    writeFileSync(join(dir, "main.cjs"), loop + body);
    const off = await printed(join(dir, "main.cjs"), backend, "0");
    const on = await printed(join(dir, "main.cjs"), backend, "1");
    const node = spawnSync(process.execPath, [join(dir, "main.cjs")], { encoding: "utf8" });
    console.log(`${_name} ${backend}: off ${off === `${node.status}\n${node.stdout}` ? "prints Node's" : `differs from Node: ${off.slice(0, 300)}`}`);
    expect(on).toBe(off);
  });
});

/* Both passes in one program: the call reuse (the toParameter loop) and the byte copy (the loop that calls the writers). */
const PARAMS = `'use strict';
const Packet = require('./packet.cjs');
const P = new Packet(Buffer.alloc(0));
function writeCounted(n) {
  this.last = n;
  this.writeInt8(n);
}
function toParameter(value) {
  let writer = P.writeInt8;
  let byteLength;
  if (typeof value === 'string') {
    byteLength = Buffer.byteLength(value, 'utf8');
    writer = P.writeLengthCodedUtf8String;
  }
  if (value === 9) writer = writeCounted;
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}
module.exports = { toParameter: toParameter };
`;
const HEAD = `'use strict';
const Packet = require('./packet.cjs');
const { toParameter } = require('./params.cjs');
function serialize(packet, all) {
  for (let i = 0; i < all.length; i++) { const p = all[i]; if (!p.isNull) p.writer.call(packet, p.value, p.byteLength); }
  return packet;
}
`;
const execute = (period: string): string => `${HEAD}
function execute(values) {
  const all = new Array(values.length);
  for (let i = 0; i < values.length; i++) all[i] = toParameter(values[i]);
  // in this function, as in mysql2's toPacket: an array handed to another is one the reuse refuses
  const packet = new Packet(Buffer.alloc(512));
  for (let i = 0; i < all.length; i++) { const p = all[i]; if (!p.isNull) p.writer.call(packet, p.value, p.byteLength); }
  console.log(packet.offset, packet.last, packet.buffer.toString('hex'));
}
const period = ${period};
const values = [];
for (let i = 0; i < 48; i++) values.push(period[i % period.length]);
for (let r = 0; r < 3; r++) execute(values);
`;
/* A copy inside a call the reuse could keep a result across: probe('w') writes the position the other keys read. */
const BETWEEN = `${HEAD}
const shared = new Packet(Buffer.alloc(8192));
const inner = [];
for (let i = 0; i < 24; i++) inner.push(toParameter(i % 2 ? 'ab' : 4));
function probe(key) {
  if (key === 'w') serialize(shared, inner);
  return { at: shared.offset, key: key };
}
function run() {
  const keys = ['r', 'r', 'r', 'w', 'r', 'r', 'w', 'r', 'r', 'w', 'r'];
  const out = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) out[i] = probe(keys[i]);
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].at + ',';
  console.log(s);
}
run();
run();
`;
/* The writer loop's body has a second call, and that call holds the reused loop: real write, record kept, copy, record looked up. */
const REREAD = `const shared = new Packet(Buffer.alloc(8192));
let log = '';
function probe(key) {
  return { at: shared.offset, key: key };
}
function note() {
  const keys = ['r', 'r', 'r'];
  const out = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) out[i] = probe(keys[i]);
  log += out[0].at + ':' + out[2].at + ',';
}
`;
const SECOND = `${HEAD}${REREAD}
function fill(all) {
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) p.writer.call(shared, p.value, p.byteLength);
    note();
  }
}
const all = [];
for (let i = 0; i < 24; i++) all.push(toParameter(i % 2 ? 'ab' : 4));
fill(all);
fill(all);
console.log(log);
`;
/* The same loop reached between two turns by a getter of the value the next writer call takes. */
const GETTER = `${HEAD}${REREAD}
const all = [];
for (let i = 0; i < 24; i++) {
  const p = toParameter(i % 2 ? 'ab' : 4);
  all.push({
    get value() {
      note();
      return p.value;
    },
    writer: p.writer,
    byteLength: p.byteLength,
    isNull: false,
  });
}
serialize(shared, all);
serialize(shared, all);
console.log(log);
`;
const together: [string, string, boolean][] = [
  // [name, program, whether the copy must refuse some writer the reuse accepts]
  ["both-hit", execute("['ab', 4, 'ab', 4]"), false],
  ["a-writer-only-the-reuse-accepts", execute("['ab', 4, 9, 4]"), true],
  ["a-copy-between-two-reused-calls", BETWEEN, false],
  ["a-second-call-in-the-writer-loop-that-reuses", SECOND, false],
  ["a-getter-of-the-value-that-reuses", GETTER, false],
];
async function paired(source: string, backend: "c" | "llvm", mode: "1" | "nobump", sanitize = false) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-both-"));
  writeFileSync(join(dir, "packet.cjs"), packet);
  writeFileSync(join(dir, "params.cjs"), PARAMS);
  writeFileSync(join(dir, "main.cjs"), source);
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_BYTECOPY"] = mode;
  process.env["SCRIPTC_CALLREUSE"] = "1";
  process.env["SCRIPTC_CALLREUSE_MIN"] = "0";
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(join(dir, "main.cjs"), { outPath: binary, outDir: dir, backend, sanitize });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_CACHE_DIR"];
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_CALLREUSE"];
    delete process.env["SCRIPTC_CALLREUSE_MIN"];
  }
  const stats = join(dir, "stats.txt");
  const own = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats, SCRIPTC_CALLREUSE_STATS: "1" } });
  const node = spawnSync(process.execPath, [join(dir, "main.cjs")], { encoding: "utf8" });
  expect(node.status).toBe(0);
  const line = readFileSync(stats, "utf8").trim();
  const reuse = /scriptc callreuse: find=(\d+) hit=(\d+) .*?flush=(\d+) .*?epoch=(\d+)/.exec(own.stderr);
  expect(reuse, `no reuse line: ${own.stderr.slice(0, 500)}`).not.toBeNull();
  const n = (name: string): number => Number(new RegExp(` ${name}=(\\d+)`).exec(line)?.[1] ?? NaN);
  const got = { same: own.stdout === node.stdout && own.status === 0, hit: n("hit"), unknown: n("unknown"), reused: Number(reuse![2]), flush: Number(reuse![3]), epoch: Number(reuse![4]) };
  console.log(`BOTH ${backend}${sanitize ? " san" : ""} ${mode}: ${JSON.stringify(got)}`);
  return got;
}
describe("byte copy beside the call reuse", () => {
  test.each(together.flatMap(([name, source, refuses]) => (["c", "llvm"] as const).map((b) => [name, b, source, refuses] as const)))("byte copy both %s on %s", async (name, backend, source, refuses) => {
    const got = await paired(source, backend, "1");
    expect(got.same).toBe(true);
    // a getter is no data slot: whether the turn is copied is the runtime's choice, the output is what is held
    if (!name.includes("getter")) expect(got.hit).toBeGreaterThan(0);
    expect(got.reused).toBeGreaterThan(0);
    if (refuses) expect(got.unknown).toBeGreaterThan(0);
  });
  test.runIf(process.platform === "linux").each(together.flatMap(([name, source]) => (["c", "llvm"] as const).map((b) => [name, b, source] as const)))("byte copy both %s on %s, sanitized", async (name, backend, source) => {
    const got = await paired(source, backend, "1", true);
    expect(got.same).toBe(true);
    if (!name.includes("getter")) expect(got.hit).toBeGreaterThan(0);
  });
  // the control of the epoch a copy moves: without it the counter is lower; whether the program can tell is printed
  test.each(together.filter(([name]) => !name.includes("getter")).flatMap(([name, source]) => (["c", "llvm"] as const).map((b) => [name, b, source] as const)))("byte copy both, %s on %s: the epoch count is lower without the bump (no control of the output)", async (name, backend, source) => {
    const moved = await paired(source, backend, "1");
    const still = await paired(source, backend, "nobump");
    expect(still.epoch).toBeLessThan(moved.epoch);
    console.log(`NOBUMP ${name} ${backend}: ${still.same ? "prints Node's" : "differs from Node"}, reused ${still.reused} against ${moved.reused}`);
  });
});
