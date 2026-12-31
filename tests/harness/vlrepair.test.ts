/* Lab only: programs written to make the copy of a whole turn (ir/turn-copy.ts) print something Node does not. Each runs with the piece off,
 * as shipped and under its audit, on C and LLVM, plain and (Linux) sanitized; the counter line says whether a copy happened. */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const corpus = join(repoRoot, "tests/corpus");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
type Mode = "off" | "on" | "audit" | "min0";
const rows = readdirSync(corpus).filter((f) => /^28(693|694|701|703)-turnrepair/.test(f)).sort();

async function run(row: string, backend: "c" | "llvm", mode: Mode, sanitize: boolean) {
  const dir = join(cacheDir, `vlrepair-${backend}-${mode}-${sanitize}-${row}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const set: Record<string, string | undefined> = { SCRIPTC_TURNCOPY: mode === "off" ? "0" : mode === "audit" ? "audit" : undefined, SCRIPTC_BYTECOPY_MIN: mode === "min0" ? "0" : undefined, SCRIPTC_BYTECOPY: undefined, SCRIPTC_CALLREUSE: undefined, SCRIPTC_RC_AUDIT: sanitize ? "1" : undefined };
  const prev = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) delete process.env[k];
      else process.env[k] = x;
    }
  };
  apply(set);
  try {
    const result = await compile(join(corpus, row, "main.cjs"), { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize });
    if (!result.ok) return { stdout: "", stderr: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" "), status: null, line: "REFUSED" };
    const stats = join(dir, "stats.txt");
    const native = spawnSync(result.binaryPath, [], { encoding: "utf8", timeout: 60_000, env: { ...process.env, SCRIPTC_BYTECOPY_STATS: stats } });
    let line = "no site";
    try {
      line = readFileSync(stats, "utf8").trim().replace(/\n/g, " || ");
    } catch {}
    return { stdout: native.stdout, stderr: native.stderr, status: native.status, line };
  } finally {
    apply(prev);
    await rm(dir, { recursive: true, force: true });
  }
}

const first = (a: string, b: string) => {
  const [x, y] = [a.split("\n"), b.split("\n")];
  for (let l = 0; l < Math.max(x.length, y.length); l++) {
    if (x[l] === y[l]) continue;
    const [p, q] = [x[l] ?? "", y[l] ?? ""];
    let i = 0;
    while (i < p.length && p[i] === q[i]) i++;
    return `line ${l + 1} col ${i}: node ...${p.slice(Math.max(0, i - 30), i + 60)} | ours ...${q.slice(Math.max(0, i - 30), i + 60)}`;
  }
  return "";
};

const lanes = rows.flatMap((r) => (["c", "llvm"] as const).flatMap((b) => (process.platform === "linux" ? [false, true] : [false]).map((s) => [r, b, s] as const)));

describe("vlrepair", () => {
  test.each(lanes)("vlrepair %s %s san=%s", async (row, backend, sanitize) => {
    const node = spawnSync(process.execPath, [join(corpus, row, "main.cjs")], { encoding: "utf8" }).stdout;
    const bad: string[] = [];
    let off = "";
    for (const mode of ["off", "on", "audit", "min0"] as const) {
      const got = await run(row, backend, mode, sanitize);
      const name = `VLR ${row.slice(0, 5)} ${backend} ${sanitize ? "san" : "plain"} ${mode}`;
      if (mode === "off") off = got.stdout;
      const complained = /copy audit|AddressSanitizer|RC audit FAILED/.test(got.stderr);
      console.log(`${name} status=${got.status} same=${got.stdout === node} sameAsOff=${got.stdout === off}${complained ? " COMPLAINED" : ""} ${got.line.replace(/scriptc /g, "")}`);
      if (got.status !== 0 || got.stdout !== node || complained) {
        console.log(`${name} DIFF ${first(node, got.stdout)} ERR ${got.stderr.slice(0, 500).replaceAll("\n", " / ")}`);
        bad.push(name);
      }
    }
    expect(bad).toEqual([]);
  }, 900_000);
});
