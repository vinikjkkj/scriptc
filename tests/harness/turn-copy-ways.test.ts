/* One program per way a turn could be recorded with something nothing had judged in it (ir/turn-copy.ts, scr_bytecopy.c): each answers as Node
 * does, at the shipped minimum, with arrays of 80. And the static half: a turn that does not reach the writer site may stay recorded only because
 * the judge admits nothing with an effect on any path of the body (stmtWhy / listWhy: both arms of an `if` are judged by the same rule). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const PACKET = `'use strict';
class Packet {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }
  writeInt8(n) { this.buffer.writeUInt8(n, this.offset); this.offset++; }
  writeInt16(n) { this.buffer.writeUInt16LE(n, this.offset); this.offset += 2; }
  writeInt32(n) { this.buffer.writeUInt32LE(n, this.offset); this.offset += 4; }
}
module.exports = Packet;
`;
const P0 = `'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}
let n = 0;
const a = rec(7, 3);
a.writer = function (v) { this.writeInt8(v); n = n + 1; };
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
function run(all, packet) {
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
  }
}
const packet = new Packet(Buffer.alloc(400));
run(all, packet);
console.log(n, hex(packet));
`;
const P1 = `'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}

function run(all, a) {
  let flag = false;
  const once = rec(0, null);
  once.t = { valueOf: function () { once.t = 1; a.t = 9; flag = true; return 1; } };
  all[20] = once;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (flag) { flag = false; }
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(packet));
}
const a = rec(7, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
run(all, a);
`;
const P2 = `'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}

function run(all, a, total) {
  let n = total;
  const first = rec(0, null), second = rec(0, null);
  first.t = { valueOf: function () { first.t = 1; a.t = 9; n = '80'; return 1; } };
  second.t = { valueOf: function () { second.t = 1; n = 80; return 1; } };
  all[20] = first;
  all[30] = second;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < n; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(packet));
}
const a = rec(7, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
const lengths = [80, 'x'];
run(all, a, lengths[0]);
`;
const P3 = `'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}

function run(all, a) {
  const once = rec(0, null);
  once.t = { valueOf: function () { once.t = 1; a.t = 9; return 1; } };
  all[20] = once;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(packet));
}
const a = rec(7, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
run(all, a);
`;
const ELSE = `'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}

function run(all) {
  let n = 0;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    else n++;
  }
  console.log(n, hex(packet));
}
const a = rec(1, 3), b = rec(2, null);
const all = [];
for (let i = 0; i < 40; i++) all.push(a, b);
run(all);
`;
const WAYS = [
  ["a writer site in a nested loop", P0],
  ["a skipped branch raised by its own turn", P1],
  ["a bound that stops being a number", P2],
  ["a record tidied by its own turn", P3],
] as const;

async function run(source: string, backend: "c" | "llvm", row?: string, min?: string) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-ways-"));
  writeFileSync(join(dir, "packet.cjs"), PACKET);
  let entry = join(dir, "main.cjs");
  writeFileSync(entry, source);
  if (row !== undefined) entry = join(corpus, row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  const minimum = process.env["SCRIPTC_BYTECOPY_MIN"];
  if (min !== undefined) process.env["SCRIPTC_BYTECOPY_MIN"] = min;
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    if (minimum === undefined) delete process.env["SCRIPTC_BYTECOPY_MIN"];
    else process.env["SCRIPTC_BYTECOPY_MIN"] = minimum;
    if (saved === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = saved;
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const line = text.split("\n").reverse().find((l) => l.startsWith("scriptc turncopy:")) ?? "";
  console.log(`${backend}: ${line || "no turncopy line"}`);
  return { ours, node, line };
}

const backends = ["c", "llvm"] as const;

// every turn-copy row, the attacks among them, with a window on every loop and at the shipped minimum. The counters are printed: a lost side
// effect is invisible to the audit, which compares bytes. 28667 is left out: it differs from Node with the turn copy off too.
const corpus = join(import.meta.dirname, "../corpus");
const ROWS = readdirSync(corpus).filter((f) => /^286\d\d-turncopy/.test(f) && !f.startsWith("28667")).sort();

describe("turn copy ways", () => {
  test.each(WAYS.flatMap(([name, source]) => backends.map((b) => [name, b, source] as const)))("%s, %s", async (_name, backend, source) => {
    const { ours, node } = await run(source, backend);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
  });
  test.each(backends)("an else arm with an effect: the loop is not judged, %s", async (backend) => {
    const { ours, node, line } = await run(ELSE, backend);
    expect(node.status).toBe(0);
    expect(ours.stdout).toBe(node.stdout);
    expect(line).toBe("");
  });
});

describe.each([["0"], ["64"]])("turn copy rows, minimum %s", (min) => {
  test.each(ROWS.flatMap((row) => backends.map((b) => [row, b] as const)))("%s, %s", async (row, backend) => {
    const { ours, node } = await run("", backend, row, min);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
  });
});
