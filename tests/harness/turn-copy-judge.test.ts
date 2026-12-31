/* SCRIPTC_TURNCOPY with the call reuse on, as the line that carries it builds: the mysql2 loops of rows 28630-28632 and 28634 answer as Node does and
 * the number of copied turns is what it was when the rows were judged. The rows themselves only check output, which a loop that stopped
 * qualifying would still pass. */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const MINIMA = ["0", null] as const; // every loop with a window, and the shipped minimum

const COPIED = [
  ["28630-turncopy-mysql2-loops-must-hit", 819],
  ["28631-turncopy-mysql2-loops-fresh-records-between", 960],
  ["28632-turncopy-mysql2-loops-periods-one-to-nine", 735],
  // six activations of 120 turns, all but the first period of three of each
  ["28634-turncopy-record-without-a-member", 702],
] as const;

async function run(row: string, backend: "c" | "llvm", source?: string, turncopy = "1", min: string | null = "0") {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-judge-"));
  let entry = join(corpus, row, "main.cjs");
  if (source !== undefined) {
    copyFileSync(join(corpus, "28634-turncopy-record-without-a-member", "writers.cjs"), join(dir, "writers.cjs"));
    entry = join(dir, "main.cjs");
    writeFileSync(entry, source);
  }
  const env = {
    SCRIPTC_CACHE_DIR: join(dir, "cache"),
    SCRIPTC_CALLREUSE: "1",
    SCRIPTC_CALLREUSE_MIN: "0",
    SCRIPTC_BYTECOPY: "1",
    ...(min === null ? {} : { SCRIPTC_BYTECOPY_MIN: min }),
    SCRIPTC_TURNCOPY: turncopy,
  };
  const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  let text = "";
  try {
    text = readFileSync(stats, "utf8");
  } catch {}
  const line = text.split("\n").reverse().find((l) => l.startsWith("scriptc turncopy:")) ?? "";
  console.log(`${row} ${backend}: ${line || "no turncopy line"}`);
  const n = (name: string): number => Number(new RegExp(` ${name}=(\\d+)`).exec(line)?.[1] ?? 0);
  return { ours, node, hit: n("hit"), shape: n("shape"), writer: n("writer") };
}

describe.each(MINIMA)("turn copy judge rows, minimum %s", (min) => {
  test.each(COPIED.flatMap(([row, turns]) => (["c", "llvm"] as const).map((b) => [row, b, turns] as const)))(
    "%s copies its turns on %s",
    async (row, backend, turns) => {
      const { ours, node, hit } = await run(row, backend, undefined, "1", min);
      expect(ours.stdout).toBe(node.stdout);
      expect(ours.status).toBe(node.status);
      expect(hit).toBe(turns);
    },
  );
});

/* A member the records lack, put on Object.prototype. A compiled program does not see it there (the same with the turn copy off, a defect of
 * its own), so these are no corpus rows: the answer to hold is the one of the build without the turn copy, and the turns must be refused. */
const PRELUDE = `'use strict';
const Packet = require('./writers.cjs');

const P = new Packet(Buffer.alloc(0));

const whole = { type: 3, value: 7, writer: P.writeInt32 };
const real = { type: 5, value: 2.5, writer: P.writeDouble };

const all = [];
for (let i = 0; i < 40; i++) all.push(whole, real);

// mysql2's first loop: unsigned is a member neither record has
function toPacket(allParams) {
  const packet = new Packet(Buffer.alloc(1000));
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
  }
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  return packet;
}

function show(label) {
  const packet = toPacket(all);
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

`;
const PROTO = [
  [
    "getter",
    `show('before');
let reads = 0;
Object.defineProperty(Object.prototype, 'unsigned', { get() { return reads++ % 3 === 0; }, configurable: true });
show('getter');
show('again');
console.log(reads);
`,
    // the types loop of the first call, then none; the values loop of all three
    312,
  ],
  [
    "value",
    `show('before');
Object.prototype.unsigned = false;
show('false');
Object.prototype.unsigned = true;
show('true');
delete Object.prototype.unsigned;
show('gone');
`,
    // the types loop before and after the member is there, the values loop of all four
    468,
  ],
] as const;

describe.each(MINIMA)("turn copy and Object.prototype, minimum %s", (min) => {
  test.each(PROTO.flatMap(([name, tail, turns]) => (["c", "llvm"] as const).map((b) => [name, b, tail, turns] as const)))(
    "a %s on Object.prototype stops the copy on %s",
    async (name, backend, tail, turns) => {
      const off = await run(name, backend, PRELUDE + tail, "0", min);
      const on = await run(name, backend, PRELUDE + tail, "1", min);
      expect(on.ours.stdout).toBe(off.ours.stdout);
      expect(on.ours.status).toBe(off.ours.status);
      expect(on.shape).toBeGreaterThan(0);
      expect(on.hit).toBe(turns);
    },
  );
});

// the byte copy's entry test decides for the turn window too: at the shipped minimum a short array gets none
describe("turn copy of a short array", () => {
  test.each(["c", "llvm"] as const)("gets no window at the shipped minimum on %s", async (backend) => {
    const source = PRELUDE.replace("i < 40", "i < 16") + "show('short');\n";
    const { ours, node, hit } = await run("short", backend, source, "1", null);
    expect(ours.stdout).toBe(node.stdout);
    expect(ours.status).toBe(node.status);
    expect(hit).toBe(0);
  });
});

// trap rows that reach their own rule (28621-28623): the turns copied, and the turns refused under the counter of that rule
const REFUSED = [
  ["28621-turncopy-inherited-getter-on-a-plain-element", 72, "shape", 72],
  ["28622-turncopy-element-changed-by-one-writer-of-many", 192, "writer", 48],
  ["28623-turncopy-buffer-swapped-by-one-writer-of-many", 192, "writer", 48],
] as const;

describe.each(MINIMA)("turn copy trap rows, minimum %s", (min) => {
  test.each(REFUSED.flatMap(([row, turns, why, refused]) => (["c", "llvm"] as const).map((b) => [row, b, turns, why, refused] as const)))(
    "%s holds on %s",
    async (row, backend, turns, why, refused) => {
      const got = await run(row, backend, undefined, "1", min);
      expect(got.ours.stdout).toBe(got.node.stdout);
      expect(got.ours.status).toBe(got.node.status);
      expect(got.hit).toBe(turns);
      expect(got[why]).toBe(refused);
    },
  );
});
