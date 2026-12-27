/* Row 26744 before and after, 200 runs each on Node and on a sanitized binary, eight at a time so the runs contend
 * for the runner's four cores. The old row is the control: its own 15 s clock fires. */
import { mkdtempSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const root = join(import.meta.dirname, "../..");
const RUNS = 200;
const WIDE = 8;

function once(cmd: string, args: string[]): Promise<{ out: string; ms: number; code: number | null }> {
  return new Promise((resolve) => {
    const t = Date.now();
    const p = spawn(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" } });
    let out = "";
    p.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    p.stderr.on("data", () => {});
    const killer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.on("close", (code) => { clearTimeout(killer); resolve({ out, ms: Date.now() - t, code }); });
  });
}

async function many(label: string, cmd: string, args: string[]): Promise<number> {
  const results: { out: string; ms: number; code: number | null }[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: WIDE }, async () => {
    while (next < RUNS) {
      next++;
      results.push(await once(cmd, args));
    }
  }));
  const bad = results.filter((r) => r.out !== "server got 0 -1\n" || r.code !== 0);
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const kinds = new Map<string, number>();
  for (const r of bad) kinds.set(`${JSON.stringify(r.out)} exit ${r.code}`, (kinds.get(`${JSON.stringify(r.out)} exit ${r.code}`) ?? 0) + 1);
  console.log(`${label}: ${bad.length} of ${results.length} wrong; ms median ${ms[RUNS >> 1]} p99 ${ms[Math.floor(RUNS * 0.99)]} max ${ms[RUNS - 1]}; ${JSON.stringify([...kinds])}`);
  return bad.length;
}

for (const [name, file] of [["old", "tests/fixtures/row26744-old.ts"], ["new", "tests/corpus/26744-tls-queued-writes-arrive-whole.ts"]] as const) {
  test(`row 26744 ${name}`, { timeout: 3_000_000 }, async () => {
    const source = join(root, file);
    const wrong: number[] = [await many(`${name} node`, process.execPath, [source])];
    for (const backend of ["c", "llvm"] as const) {
      const outDir = mkdtempSync(join(tmpdir(), "scriptc-row26744-"));
      const result = await compile(source, { outPath: join(outDir, "bin"), outDir, sanitize: true, backend });
      expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
      if (!result.ok) return;
      wrong.push(await many(`${name} ${backend} san`, result.binaryPath, []));
    }
    if (name === "new") expect(wrong).toEqual([0, 0, 0]);
  });
}
