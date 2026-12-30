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
const mustHit = /^2856[123]-/;

async function run(row: string, backend: "c" | "llvm", mode: "1" | "audit" | "plant") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
  const entry = join(corpus, row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_BYTECOPY"] = mode;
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
    const { ours, node, hit } = await run(row, backend, "1");
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    if (mustHit.test(row)) expect(hit).toBeGreaterThan(0);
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

/* mysql2's writers as written, through the values a parameter carries them in: hits, Node's bytes, and a clean audit. */
describe("byte copy, the real shapes", () => {
  const entry = join(import.meta.dirname, "byte-copy-shapes.cjs");
  test.each((["c", "llvm"] as const).flatMap((b) => (["1", "audit"] as const).map((m) => [b, m] as const)))("byte copy shapes on %s, %s", async (backend, mode) => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-shapes-"));
    process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
    process.env["SCRIPTC_BYTECOPY"] = mode;
    const binary = join(dir, exeName("m"));
    try {
      const r = await compile(entry, { outPath: binary, outDir: dir, backend });
      expect(r.ok).toBe(true);
    } finally {
      delete process.env["SCRIPTC_BYTECOPY"];
      delete process.env["SCRIPTC_CACHE_DIR"];
    }
    const stats = join(dir, "stats.txt");
    const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    const line = readFileSync(stats, "utf8").trim();
    console.log(`shapes ${backend} ${mode}: ${line}`);
    expect(ours.stderr).toBe("");
    expect(ours.stdout).toBe(node.stdout);
    expect(Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0)).toBeGreaterThan(0);
  });
});
