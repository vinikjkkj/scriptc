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

async function run(row: string, mode: "1" | "audit" | "plant", backend: "c" | "llvm", sanitize: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-judge-"));
  let entry = join(corpus, row, "main.cjs");
  if (row === "empty-slot") {
    writeFileSync(join(dir, "writers.cjs"), readFileSync(join(corpus, "28600-turncopy-element-is-the-packet", "writers.cjs")));
    entry = join(dir, "main.cjs");
    writeFileSync(entry, HOLE);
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
  const judged = [...new Set(said.split("\n").filter((l) => /^TURNCOPY (qualifies|refused|skipped serialize)/.test(l)))].join(" ; ") || "no TURNCOPY line";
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
    for (const row of [...rows, "empty-slot"]) {
      const got = await run(row, mode, backend, sanitize);
      console.log(`JUDGE ${name} ${row.slice(0, 40)} :: ${got.line}`);
      if (got.bad) bad.push(row);
    }
    expect(bad).toEqual([]);
  }, 1_800_000);
});
