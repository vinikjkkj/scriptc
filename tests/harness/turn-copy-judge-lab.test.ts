/* LAB: the judge rows of the turn copy, each with the reuse, the byte copy and the turn copy on: output, judgement and counters per row. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const rows = readdirSync(corpus).filter((f) => /^286[0-3]\d-turncopy-/.test(f)).sort();

// an empty slot: two turns over r, then a hole, which Node reads as undefined and throws on
const HOLE = `'use strict';
const Packet = require('./writers.cjs');
const P = new Packet(Buffer.alloc(0));
const r = { value: 5, writer: P.writeInt8, byteLength: undefined, isNull: false };
function serialize(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    if (!parameter.isNull) parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  return packet;
}
const all = new Array(6);
all[0] = r;
all[1] = r;
all[3] = r;
const packet = new Packet(Buffer.alloc(16));
try {
  serialize(packet, all);
  console.log('no throw');
} catch (e) {
  console.log(e.name);
}
console.log(packet.offset, packet.buffer.toString('hex'));
`;

// trap rows the writer judge turns away before their own rule: the same trap with a writer it accepts, the packet a local as in toPacket
const PROBE = (all: string, body: string): string => `'use strict';
const Packet = require('./writers.cjs');
const P = new Packet(Buffer.alloc(0));
function values(packet, a) {
  for (let i = 0; i < a.length; i++) {
    const e = a[i];
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
}
values(new Packet(Buffer.alloc(8)), [{ value: 1, writer: P.writeInt8, byteLength: undefined, isNull: false }]);
function probe() {
  const packet = new Packet(Buffer.alloc(32));
  const from = ${all};
  const all = new Array(from.length);
  for (let j = 0; j < from.length; j++) all[j] = from[j];
  let seq = 0;
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    ${body}
  }
  console.log(packet.offset, packet.buffer.toString('hex'), seq);
}
probe();
probe();
`;
// the position and byte reading writers as methods of the class, the only place the writer judge looks for them
const METHODS = `  here(v) { this.buffer.writeUInt8(v + this.offset, this.offset); this.offset++; }
  aligned(v) { while (this.offset % 4 !== 0) this.writeInt8(0); this.writeInt8(v); }
  nextByte(v) { this.buffer.writeUInt8(this.buffer[this.offset - 1] + v, this.offset); this.offset++; }
`;
const METHOD = (name: string): string => `'use strict';
const Packet = require('./writers.cjs');
const P = new Packet(Buffer.alloc(0));
const r = { value: 100, writer: P.${name}, byteLength: undefined, isNull: false };
function values(packet, a) {
  for (let i = 0; i < a.length; i++) {
    const e = a[i];
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}
const packet = new Packet(Buffer.alloc(64));
packet.writeInt8(1);
values(packet, [r, r, r, r, r, r]);
console.log(packet.offset, packet.buffer.toString('hex'));
`;
const KEYS = `'use strict';
function toParameter(value) {
  let length;
  let writer = 'b';
  if (value !== null) {
    if (typeof value === 'number') { length = 8; writer = 'd'; }
  } else { value = ''; length = 0; }
  let byteLength;
  if (length === undefined) {
    if (typeof value === 'string') { byteLength = value.length; length = byteLength + 1; }
  }
  return { value, type: 1, length, byteLength, writer, unsigned: false, isNull: value === '' };
}
const all = new Array(3);
const from = [5, null, 'abc'];
for (let i = 0; i < all.length; i++) all[i] = toParameter(from[i]);
for (let i = 0; i < all.length; i++) {
  const p = all[i];
  console.log(Object.keys(p).join(','), 'byteLength' in p, JSON.stringify(p));
}
`;
const PROBES: Record<string, string> = {
  "record-keys": KEYS,
  "method-reads-position": METHOD("here"),
  "method-aligns": METHOD("aligned"),
  "method-reads-bytes": METHOD("nextByte"),
  "empty-slot": HOLE,
  "element-is-the-packet": PROBE("[packet, packet, packet, packet]", "packet.writeInt8(p.offset);"),
  "element-is-the-buffer": PROBE("[packet.buffer, packet.buffer, packet.buffer]", "packet.writeInt8(p.length);"),
  "element-is-a-number": PROBE("[1, 2, 3, 1, 2, 3]", "packet.writeInt8(p);"),
  "index-used": PROBE("[{ t: 7 }, { t: 7 }, { t: 7 }]", "packet.writeInt8(p.t); packet.writeInt8(i);"),
  "value-outlives": PROBE("[{ t: 7 }, { t: 7 }, { t: 7 }]", "packet.writeInt8(p.t); seq++;"),
};

async function run(row: string, mode: "1" | "audit" | "plant", backend: "c" | "llvm", sanitize: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-judge-"));
  let entry = join(corpus, row, "main.cjs");
  if (PROBES[row] !== undefined) {
    let writers = readFileSync(join(corpus, "28600-turncopy-element-is-the-packet", "writers.cjs"), "utf8");
    if (row.startsWith("method-")) writers = writers.replace("  writeInt8(n) {", `${METHODS}  writeInt8(n) {`);
    writeFileSync(join(dir, "writers.cjs"), writers);
    entry = join(dir, "main.cjs");
    writeFileSync(entry, PROBES[row]!);
  }
  const env = { SCRIPTC_CACHE_DIR: join(dir, "cache"), SCRIPTC_BYTECOPY: "1", SCRIPTC_TURNCOPY: mode, SCRIPTC_CALLREUSE: "1", SCRIPTC_BYTECOPY_STATS: join(dir, "compile.txt") };
  Object.assign(process.env, env);
  const binary = join(dir, exeName("m"));
  let said = "";
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((s: string) => ((said += s), true)) as typeof process.stderr.write;
  let built = "";
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend, sanitize });
    if (!r.ok) built = r.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ");
  } finally {
    process.stderr.write = write;
    for (const k of Object.keys(env)) delete process.env[k];
  }
  if (built !== "") return { line: `BUILD REFUSED ${built}`, bad: true };
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const turn = /scriptc turncopy: (.*)/g;
  const counted = [...text.matchAll(turn)].pop()?.[1] ?? "no turn looked at";
  const values = /scriptc bytecopy: try=(\d+) hit=(\d+)/.exec(text);
  const judged = [...new Set(said.split("\n").filter((l) => /^(TURNCOPY (qualifies|refused|skipped)|BYTECOPY (refused (%unbound|[^%])|summary))/.test(l)))].join(" ; ") || "no TURNCOPY line";
  const caught = ours.stderr.includes("turncopy audit");
  const same = ours.stdout === node.stdout && ours.status === node.status;
  const out = same ? "Node's" : mode === "plant" && caught ? "planted byte caught" : `WRONG status=${ours.status} ${ours.stderr.slice(0, 200)}`;
  return { line: `${out} | ${counted} | values ${values?.[1] ?? "-"}/${values?.[2] ?? "-"} | ${judged}`, bad: !same && !(mode === "plant" && caught) };
}

const configs: [string, "1" | "audit" | "plant", "c" | "llvm", boolean][] = [
  ["on-c", "1", "c", false],
  ["on-llvm", "1", "llvm", false],
  ["san-c", "1", "c", true],
  ["san-llvm", "1", "llvm", true],
  ["audit-c", "audit", "c", false],
  ["audit-llvm", "audit", "llvm", false],
  ["plant-c", "plant", "c", false],
  ["plant-llvm", "plant", "llvm", false],
];

describe("turn copy judge", () => {
  test.each(configs)("judge %s", async (name, mode, backend, sanitize) => {
    const bad: string[] = [];
    for (const row of [...rows, ...Object.keys(PROBES)]) {
      const got = await run(row, mode, backend, sanitize);
      console.log(`JUDGE ${name} ${row.slice(0, 40)} :: ${got.line}`);
      if (got.bad) bad.push(row);
    }
    expect(bad).toEqual([]);
  }, 1_800_000);
});
