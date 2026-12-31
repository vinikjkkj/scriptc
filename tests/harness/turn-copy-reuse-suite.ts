/* SCRIPTC_TURNCOPY beside the call reuse, which is what hands the same object back: one program with the three passes on, and the same under
 * the sanitizers. Both passes must show hits by running. */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

const rows = join(import.meta.dirname, "../corpus");
const PARAMS = `'use strict';
const Packet = require('./packet.cjs');
const P = new Packet(Buffer.alloc(0));
function toParameter(value) {
  let writer = P.writeInt8;
  let type = 1;
  let byteLength;
  if (typeof value === 'string') {
    byteLength = Buffer.byteLength(value, 'utf8');
    writer = P.writeLengthCodedUtf8String;
    type = 253;
  }
  return { value: value, type: type, unsigned: false, writer: writer, byteLength: byteLength, isNull: false };
}
module.exports = { toParameter: toParameter };
`;
// the array is made, filled and read in one function, as in mysql2's toPacket: one handed to another is one the reuse refuses
const MAIN = `'use strict';
const Packet = require('./packet.cjs');
const { toParameter } = require('./params.cjs');
function execute(values) {
  const all = new Array(values.length);
  for (let i = 0; i < values.length; i++) all[i] = toParameter(values[i]);
  const packet = new Packet(Buffer.alloc(1024));
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    packet.writeInt8(p.type);
    packet.writeInt8(p.unsigned ? 0x80 : 0);
  }
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) p.writer.call(packet, p.value, p.byteLength);
  }
  console.log(packet.offset, packet.buffer.toString('hex'));
}
const period = ['ab', 4, '', 5];
const values = [];
for (let i = 0; i < 96; i++) values.push(period[i % period.length]);
for (let r = 0; r < 3; r++) execute(values);
`;

async function run(backend: "c" | "llvm", sanitize: boolean, min: string | null) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-reuse-"));
  copyFileSync(join(rows, "28640-turncopy-hit-both-loops", "packet.cjs"), join(dir, "packet.cjs"));
  writeFileSync(join(dir, "params.cjs"), PARAMS);
  writeFileSync(join(dir, "main.cjs"), MAIN);
  const env = {
    SCRIPTC_CACHE_DIR: cacheFor(`${min} ${sanitize}`),
    SCRIPTC_BYTECOPY: "1",
    ...(min === null ? {} : { SCRIPTC_BYTECOPY_MIN: min }),
    SCRIPTC_TURNCOPY: "1",
    SCRIPTC_CALLREUSE: "1",
    SCRIPTC_CALLREUSE_MIN: "0",
    SCRIPTC_BYTECOPY_STATS: join(dir, "compile.txt"),
  };
  const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const binary = join(dir, exeName("m"));
  try {
    const r = await compile(join(dir, "main.cjs"), { outPath: binary, outDir: dir, backend, sanitize });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const stats = join(dir, "stats.txt");
  const ours = spawnSync(binary, [], { encoding: "utf8", env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats, SCRIPTC_CALLREUSE_STATS: "1" } });
  const node = spawnSync(process.execPath, [join(dir, "main.cjs")], { encoding: "utf8" });
  const text = readFileSync(stats, "utf8");
  const turns = Number(/scriptc turncopy: .*? hit=(\d+)/.exec(text)?.[1] ?? 0);
  const reused = Number(/scriptc callreuse: find=\d+ hit=(\d+)/.exec(ours.stderr)?.[1] ?? 0);
  console.log(`TURNREUSE ${backend}${sanitize ? " san" : ""}: turn hits ${turns}, reused ${reused}`);
  expect(ours.stdout).toBe(node.stdout);
  expect(ours.status, ours.stderr.slice(0, 1500)).toBe(0);
  expect(turns).toBeGreaterThan(0);
  expect(reused).toBeGreaterThan(0);
}

export function reuseSuite(min: string | null): void {
  describe(`turn copy beside the call reuse, minimum ${min}`, () => {
    test.each(["c", "llvm"] as const)("turn copy with the reuse on %s", async (backend) => {
      await run(backend, false, min);
    });
    test.runIf(process.platform === "linux").each(["c", "llvm"] as const)("turn copy with the reuse on %s, sanitized", async (backend) => {
      await run(backend, true, min);
    });
  });
}
