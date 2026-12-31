/* Builds and runs one program of the turn-copy attack tests, beside what Node answers. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { cacheFor } from "./turn-copy-cache.js";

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
export async function runWay(source: string, backend: "c" | "llvm", row?: string, min?: string) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-ways-"));
  writeFileSync(join(dir, "packet.cjs"), PACKET);
  let entry = join(dir, "main.cjs");
  writeFileSync(entry, source);
  if (row !== undefined) entry = join(import.meta.dirname, "../corpus", row, "main.cjs");
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = cacheFor(`${min}`);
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
