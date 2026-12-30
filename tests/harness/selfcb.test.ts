/* Callbacks stored on their own object (SCRIPTC_SELFCB=1, off by default): the rows 28500-28507 must answer as Node does with the rule on,
 * both backends, with a pass at every chance (SCR_CYCLE_THRESHOLD=1) and, on Linux, under AddressSanitizer with the reference count audit.
 * REACH: with the rule on the collector frees far less of row 28500. POSITIVE CONTROL: -DSCR_SELFCB_EARLY frees one reference too early and
 * the sanitizer must catch it. */
import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const rows = [
  "28500-selfcb-two-callbacks",
  "28501-selfcb-twice-and-two-fields",
  "28502-selfcb-alias-and-subclass",
  "28503-selfcb-overwrite-and-clear",
  "28504-selfcb-weakmap-owner",
  "28505-selfcb-reject-inside-resolve",
  "28506-selfcb-released-under-a-method",
  "28507-selfcb-held-elsewhere",
];
const backends = ["c", "llvm"] as const;

async function run(row: string, backend: "c" | "llvm", opts: { tag: string; on: boolean; sanitize?: boolean; cflags?: string; env?: Record<string, string> }) {
  const src = join(repoRoot, "tests/corpus", `${row}.ts`);
  const dir = join(cacheDir, `selfcb-${opts.tag}-${backend}-${row}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const set: Record<string, string | undefined> = { SCRIPTC_SELFCB: opts.on ? "1" : undefined, SCRIPTC_PROF_CFLAGS: opts.cflags, SCRIPTC_RC_AUDIT: opts.sanitize ? "1" : undefined };
  const prev = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) delete process.env[k];
      else process.env[k] = x;
    }
  };
  apply(set);
  try {
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize: opts.sanitize ?? false });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = spawnSync(result.binaryPath, [], { encoding: "utf8", env: { ...process.env, ...opts.env } });
    const node = spawnSync(process.execPath, [src], { encoding: "utf8" });
    return { native, node };
  } finally {
    apply(prev);
  }
}

describe("callbacks stored on their own object", () => {
  test.each(rows.flatMap((row) => backends.map((b) => [row, b] as const)))("%s answers as Node (%s)", async (row, backend) => {
    const { native, node } = await run(row, backend, { tag: "plain", on: true, env: { SCR_CYCLE_THRESHOLD: "1" } });
    expect(native.status, native.stderr).toBe(0);
    expect(native.stdout).toBe(node.stdout);
  }, 480_000);

  test.each(backends)("leaves the two-callback objects to the counts, not the collector (%s)", async (backend) => {
    const freed = async (on: boolean) => {
      const { native } = await run("28500-selfcb-two-callbacks", backend, { tag: `reach-${on}`, on, cflags: "-DSCR_CYC_FREED_STAT" });
      expect(native.status, native.stderr).toBe(0);
      return Number(/cycfreed (\d+)/.exec(native.stderr)?.[1] ?? 0);
    };
    const off = await freed(false);
    const onFreed = await freed(true);
    console.log(`selfcb reach ${backend}: collector freed ${off} without the rule, ${onFreed} with it`);
    expect(off).toBeGreaterThan(5000);
    expect(onFreed).toBeLessThan(off / 10);
  }, 480_000);
});

describe.skipIf(process.platform !== "linux")("callbacks stored on their own object under the sanitizer", () => {
  test.each(rows.flatMap((row) => backends.map((b) => [row, b] as const)))("%s (%s)", async (row, backend) => {
    const { native, node } = await run(row, backend, { tag: "san", on: true, sanitize: true, env: { SCR_CYCLE_THRESHOLD: "1" } });
    expect(native.status, native.stderr).toBe(0);
    expect(native.stderr).not.toMatch(/RC audit(?! skipped)/);
    expect(native.stdout).toBe(node.stdout);
  }, 480_000);

  test.each(backends)("the planted early free is caught (%s)", async (backend) => {
    const { native } = await run("28507-selfcb-held-elsewhere", backend, { tag: "planted", on: true, sanitize: true, cflags: "-DSCR_SELFCB_EARLY" });
    expect(native.status).not.toBe(0);
    expect(native.stderr).toMatch(/AddressSanitizer/);
  }, 480_000);
});
