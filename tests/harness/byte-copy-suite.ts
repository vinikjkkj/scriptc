/* SCRIPTC_BYTECOPY (ir/byte-copy.ts): rows 28540-28572 and 28822 answer as Node does with the piece on, the rows built to hit do hit (counted by running),
 * and the audit catches one planted wrong byte. Split by program into the parts byte-copy-NN.test.ts, as the call-reuse tests are, so that no
 * one file holds up a CI shard. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

// the byte copy alone: a turn read by one pointer (ir/turn-copy.ts) makes no tries, and its counter line would follow this piece's
process.env["SCRIPTC_TURNCOPY"] = "0";

const corpus = join(import.meta.dirname, "../corpus");
const rows = readdirSync(corpus).filter((f) => /^(285[4-7]\d|28822)-bytecopy-/.test(f));
/* Built at the shipped minimum of turns, what each row's counter line has to show. Every other row is built with the minimum at 0, so that the
 * short loops it is written with are copied too. */
const atShipped: Record<string, RegExp> = {
  "28570-bytecopy-one-turn-below-the-minimum": /try=0 hit=0 .* short=[1-9]/,
  "28571-bytecopy-at-the-minimum": /try=[1-9]\d* hit=[1-9]\d* .* short=0 /,
  "28572-bytecopy-a-proxy-as-the-list": /try=0 hit=0 .* short=[1-9]/,
};
const mustHit = /^(2856[1239]|28822)-/;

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
  "28555-bytecopy-buffer-argument-changes",
  "28566-bytecopy-short-width-parameter",
  "28567-bytecopy-short-width-local",
]);

async function run(row: string, backend: "c" | "llvm", mode: "0" | "1" | "audit" | "plant" | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
  const entry = join(corpus, row, "main.cjs");
  // undefined: as shipped, the variable unset
  if (mode !== undefined) process.env["SCRIPTC_BYTECOPY"] = mode;
  if (atShipped[row] === undefined) process.env["SCRIPTC_BYTECOPY_MIN"] = "0";
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_BYTECOPY_MIN"];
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
  if (mode === undefined && atShipped[row] !== undefined) expect(line.split("\n").at(-1)).toMatch(atShipped[row]);
  return { ours, node, hit: Number(/ hit=(\d+)/.exec(line)?.[1] ?? 0), compared: Number(/ compared=(\d+)/.exec(line)?.[1] ?? 0) };
}

type Lane = "plain" | "linux";
type Add = (program: string, name: string, fn: () => unknown, lane?: Lane) => void;
type Cases = [string, (add: Add) => void];
const BACKENDS = ["c", "llvm"] as const;
const CONTROL = "28561-bytecopy-hit-padded-parameters";

const rowCases: Cases = ["byte copy", (add) => {
  add(CONTROL, "byte report", async () => {
    for (const row of ["28561-bytecopy-hit-padded-parameters", "28562-bytecopy-hit-hinted-numbers"]) {
      process.env["SCRIPTC_BYTECOPY"] = "report";
      const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-"));
      const r = await compile(join(corpus, row, "main.cjs"), { outPath: join(dir, exeName("m")), outDir: dir, backend: "c" });
      delete process.env["SCRIPTC_BYTECOPY"];
      expect(r.ok).toBe(true);
    }
  });
  for (const row of rows) {
    for (const backend of BACKENDS) {
      add(row, `byte copy ${row} on ${backend}`, async () => {
        const { ours, node, hit } = await run(row, backend, undefined);
        expect(ours.stdout).toBe(node.stdout);
        expect(ours.status).toBe(node.status);
        if (mustHit.test(row)) expect(hit).toBeGreaterThan(0);
      });
      if (!mustHit.test(row)) continue;
      add(row, `byte audit ${row} on ${backend}`, async () => {
        const clean = await run(row, backend, "audit");
        expect(clean.ours.stdout).toBe(clean.node.stdout);
        expect(clean.compared).toBeGreaterThan(0);
        const planted = await run(row, backend, "plant");
        expect(planted.ours.status).not.toBe(0);
        expect(planted.ours.stderr).toContain("bytecopy audit");
      });
    }
  }
  for (const backend of BACKENDS) {
    add(CONTROL, `byte control: a rewritten row built with the piece off is red, ${backend}`, async () => {
      await expect(run(CONTROL, backend, "0")).rejects.toThrow(/no counter line/);
    });
    add(CONTROL, `byte control: with the call reuse off the piece is off too, ${backend}`, async () => {
      process.env["SCRIPTC_CALLREUSE"] = "0";
      try {
        await expect(run(CONTROL, backend, undefined)).rejects.toThrow(/no counter line/);
      } finally {
        delete process.env["SCRIPTC_CALLREUSE"];
      }
    });
  }
}];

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
  process.env["SCRIPTC_BYTECOPY"] = mode;
  process.env["SCRIPTC_BYTECOPY_MIN"] = "0";
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) return `refused: ${r.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`;
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_BYTECOPY_MIN"];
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
const nameCases: Cases = ["byte copy, names that change", (add) => {
  for (const [change, body] of changes) {
    for (const backend of BACKENDS) {
      add(change, `byte copy name ${change} on ${backend}`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-name-"));
        writeFileSync(join(dir, "packet.cjs"), packet);
        writeFileSync(join(dir, "main.cjs"), loop + body);
        const off = await printed(join(dir, "main.cjs"), backend, "0");
        const on = await printed(join(dir, "main.cjs"), backend, "1");
        const node = spawnSync(process.execPath, [join(dir, "main.cjs")], { encoding: "utf8" });
        console.log(`${change} ${backend}: off ${off === `${node.status}\n${node.stdout}` ? "prints Node's" : `differs from Node: ${off.slice(0, 300)}`}`);
        expect(on).toBe(off);
      });
    }
  }
}];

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
const built = new Map<string, Promise<string>>();
function pairedBuild(source: string, backend: "c" | "llvm", mode: "1" | "nobump", sanitize: boolean): Promise<string> {
  const key = JSON.stringify([source, backend, mode, sanitize]);
  let dir = built.get(key);
  if (dir === undefined) built.set(key, (dir = buildBoth(source, backend, mode, sanitize)));
  return dir;
}
async function buildBoth(source: string, backend: "c" | "llvm", mode: "1" | "nobump", sanitize: boolean): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-bytecopy-both-"));
  writeFileSync(join(dir, "packet.cjs"), packet);
  writeFileSync(join(dir, "params.cjs"), PARAMS);
  writeFileSync(join(dir, "main.cjs"), source);
  process.env["SCRIPTC_BYTECOPY"] = mode;
  process.env["SCRIPTC_CALLREUSE"] = "1";
  process.env["SCRIPTC_CALLREUSE_MIN"] = "0";
  process.env["SCRIPTC_BYTECOPY_MIN"] = "0";
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(join(dir, "main.cjs"), { outPath: binary, outDir: dir, backend, sanitize });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    delete process.env["SCRIPTC_BYTECOPY"];
    delete process.env["SCRIPTC_CALLREUSE"];
    delete process.env["SCRIPTC_CALLREUSE_MIN"];
    delete process.env["SCRIPTC_BYTECOPY_MIN"];
  }
  return dir;
}
async function paired(source: string, backend: "c" | "llvm", mode: "1" | "nobump", sanitize = false) {
  const dir = await pairedBuild(source, backend, mode, sanitize);
  const binary = join(dir, exeName("m"));
  // a build is read by more than one test: its counter file starts empty each time
  const stats = join(dir, "stats.txt");
  rmSync(stats, { force: true });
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
const bothCases: Cases = ["byte copy beside the call reuse", (add) => {
  for (const [name, source, refuses] of together) {
    for (const backend of BACKENDS) {
      add(name, `byte copy both ${name} on ${backend}`, async () => {
        const got = await paired(source, backend, "1");
        expect(got.same).toBe(true);
        // a getter is no data slot: whether the turn is copied is the runtime's choice, the output is what is held
        if (!name.includes("getter")) expect(got.hit).toBeGreaterThan(0);
        expect(got.reused).toBeGreaterThan(0);
        if (refuses) expect(got.unknown).toBeGreaterThan(0);
      });
      add(name, `byte copy both ${name} on ${backend}, sanitized`, async () => {
        const got = await paired(source, backend, "1", true);
        expect(got.same).toBe(true);
        if (!name.includes("getter")) expect(got.hit).toBeGreaterThan(0);
      }, "linux");
      // the control of the epoch a copy moves: without it the counter is lower; whether the program can tell is printed
      if (name.includes("getter")) continue;
      add(name, `byte copy both, ${name} on ${backend}: the epoch count is lower without the bump (no control of the output)`, async () => {
        const moved = await paired(source, backend, "1");
        const still = await paired(source, backend, "nobump");
        expect(still.epoch).toBeLessThan(moved.epoch);
        console.log(`NOBUMP ${name} ${backend}: ${still.same ? "prints Node's" : "differs from Node"}, reused ${still.reused} against ${moved.reused}`);
      });
    }
  }
}];

/* One part of `parts`: the programs are dealt out in the order of their names. */
export function defineByteCopySuite(part: number, parts: number): void {
  const all = [rowCases, nameCases, bothCases];
  const programs = new Set<string>();
  for (const [, body] of all) body((program) => programs.add(program));
  const mine = new Set([...programs].sort().filter((_, i) => i % parts === part - 1));
  for (const [title, body] of all) {
    const selected: [string, () => unknown, Lane][] = [];
    body((program, name, fn, lane = "plain") => {
      if (mine.has(program)) selected.push([name, fn, lane]);
    });
    if (selected.length === 0) continue;
    describe(title, () => {
      for (const [name, fn, lane] of selected) {
        test.runIf(lane === "plain" || process.platform === "linux")(name, async () => {
          await fn();
        });
      }
    });
  }
}
