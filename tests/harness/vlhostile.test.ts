/* Lab only: programs written to make call reuse (ir/call-reuse.ts) hand out a wrong result. Each must answer as Node with the pass on, with the
 * pass under its audit, both backends, plain and (Linux) sanitized. The stats line says whether a hit was tried; a difference is re-run with the
 * pass off, which separates a defect of the pass from one the compiler has without it. */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const corpus = join(repoRoot, "tests/corpus");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const rows = readdirSync(corpus).filter((f) => /^2859[3-7]-/.test(f) && /\.(cjs|ts)$/.test(f)).sort();
const cases = rows.flatMap((row) => (["c", "llvm"] as const).map((b) => [row, b] as const));

async function run(row: string, backend: "c" | "llvm", tag: string, set: Record<string, string | undefined>, sanitize: boolean) {
  const src = join(corpus, row);
  const dir = join(cacheDir, `vlhostile-${tag}-${backend}-${row}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const all: Record<string, string | undefined> = { SCRIPTC_CALLREUSE: undefined, SCRIPTC_CALLREUSE_AUDIT: undefined, SCRIPTC_RC_AUDIT: sanitize ? "1" : undefined, ...set };
  const prev = Object.fromEntries(Object.keys(all).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) delete process.env[k];
      else process.env[k] = x;
    }
  };
  const writes: string[] = [];
  apply(all);
  const spy = set["SCRIPTC_CALLREUSE"] === "report" ? vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (writes.push(String(chunk)), true)) : null;
  try {
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize });
    spy?.mockRestore();
    if (!result.ok) return { error: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"), report: writes.join(""), stdout: "", stderr: "", status: null };
    const native = spawnSync(result.binaryPath, [], { encoding: "utf8", timeout: 60_000, env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" } });
    return { error: null, report: writes.join(""), stdout: native.stdout, stderr: native.stderr, status: native.status };
  } finally {
    spy?.mockRestore();
    apply(prev);
    await rm(dir, { recursive: true, force: true });
  }
}

const node = (row: string) => spawnSync(process.execPath, [join(corpus, row)], { encoding: "utf8" }).stdout;
const firstDifference = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i}: node ...${a.slice(Math.max(0, i - 40), i + 60)} | native ...${b.slice(Math.max(0, i - 40), i + 60)}`;
};

async function judge(row: string, backend: "c" | "llvm", sanitize: boolean) {
  const want = node(row);
  const lane = `${backend} ${sanitize ? "san" : "plain"}`;
  const bad: string[] = [];
  for (const audit of [false, true]) {
    const got = await run(row, backend, `${sanitize}-${audit}`, audit ? { SCRIPTC_CALLREUSE_AUDIT: "1" } : {}, sanitize);
    const name = `${row} ${lane}${audit ? " audit" : ""}`;
    if (got.error !== null) {
      bad.push(`${name}: REFUSED ${got.error.slice(0, 300)}`);
      continue;
    }
    console.log(`VLH ${name}: status=${got.status} same=${got.stdout === want} ${got.stderr.split("\n").filter((l) => l.includes("callreuse")).join(" / ").slice(0, 400)}`);
    const complained = /callreuse audit|AddressSanitizer|RC audit(?! skipped)/.test(got.stderr);
    if (got.status !== 0 || got.stdout !== want || complained) bad.push(`${name}: status=${got.status} ${firstDifference(want, got.stdout)} ${got.stderr.slice(0, 600)}`);
  }
  if (bad.length > 0 || /^2859[89]/.test(row)) {
    const off = await run(row, backend, `${sanitize}-off`, { SCRIPTC_CALLREUSE: "0" }, sanitize);
    console.log(`VLH ${row} ${lane} PASS-OFF: status=${off.status} same=${off.stdout === want} ${off.error ?? ""}`);
  }
  expect(bad).toEqual([]);
}

describe("vlhostile: call reuse against hostile programs", () => {
  test.each(rows)("%s: what the pass says of its sites", async (row) => {
    const { report } = await run(row, "c", "report", { SCRIPTC_CALLREUSE: "report" }, false);
    console.log(`VLH ${row}\n${report.split("\n").filter((l) => /^CALLREUSE (qualifies|miss)/.test(l) && !/node_modules/.test(l)).join("\n").slice(0, 1500)}`);
  }, 480_000);

  test.each(cases)("%s answers as Node (%s)", async (row, backend) => {
    await judge(row, backend, false);
  }, 900_000);
});

describe.skipIf(process.platform !== "linux")("vlhostile: under the sanitizer", () => {
  test.each(cases)("%s (%s)", async (row, backend) => {
    await judge(row, backend, true);
  }, 900_000);
});
