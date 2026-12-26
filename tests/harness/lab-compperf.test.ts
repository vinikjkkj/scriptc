/* LAB ONLY (lab/compperf-time, never land): analyze() of row 26480 cut to 25/50/100 classes, with the checker calls counted and timed. */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { createHash } from "node:crypto";
import { analyze, buildTargetPlatform, runFrontend } from "@scriptc/compiler";
import { emitModuleProgram } from "../../packages/compiler/src/backend/emission/emitter.js";
import { emitLlvmModule } from "../../packages/compiler/src/backend/llvm/emitter.js";
import { CheckerFacade } from "../../packages/compiler/src/frontend/ts7/checker.js";

const corpus = join(import.meta.dirname, "../corpus");
const src = readFileSync(join(corpus, readdirSync(corpus).find((n) => n.startsWith("26480-"))!), "utf8").split("\n");
function cut(n: number): string {
  const out: string[] = [];
  let skip = false;
  for (const l of src) {
    const m = /^class C(\d+)\b/.exec(l);
    if (m) skip = Number(m[1]) >= n;
    const p = /^objs\.push\(new C(\d+)\(\)\)/.exec(l);
    if (!skip && !(p && Number(p[1]) >= n)) out.push(l.replace("objs[99]", `objs[${n - 1}]`));
    if (skip && l === "}") skip = false;
  }
  return out.join("\n");
}
/* CPU ms of the live child processes (the TypeScript server), Linux only */
function childCpu(): number {
  try {
    let t = 0;
    for (const p of readdirSync("/proc")) {
      if (!/^\d+$/.test(p)) continue;
      try {
        const s = readFileSync(`/proc/${p}/stat`, "utf8");
        const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
        if (Number(f[1]) === process.pid) t += (Number(f[11]) + Number(f[12])) * 10;
      } catch { /* gone */ }
    }
    return t;
  } catch { return -1; }
}
test("row 26480 frontend cost by class count", () => {
  const stats: Record<string, { n: number; ms: number; max: number; first: number[]; last: number[] }> = {};
  let calls = 0, cpuPeak = 0;
  const proto = CheckerFacade.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const m of ["getSignatureFromDeclaration", "getReturnTypeOfSignature", "getTypeAtLocation", "getSymbolAtLocation", "getPropertiesOfType", "getPropertyOfType"]) {
    const o = proto[m]!;
    proto[m] = function (this: unknown, ...a: unknown[]) {
      const t = performance.now();
      try { return o.apply(this, a); } finally {
        const d = performance.now() - t;
        const s = (stats[m] ??= { n: 0, ms: 0, max: 0, first: [], last: [] });
        s.n++; s.ms += d; if (d > s.max) s.max = d;
        if (s.first.length < 4) s.first.push(Math.round(d));
        s.last.push(Math.round(d * 10) / 10); if (s.last.length > 4) s.last.shift();
        if (++calls % 200 === 0) cpuPeak = Math.max(cpuPeak, childCpu());
      }
    };
  }
  const dir = mkdtempSync(join(tmpdir(), "scriptc-lab-compperf-"));
  for (const n of [25, 25, 50, 100]) {
    const f = join(dir, `n${n}.js`);
    writeFileSync(f, cut(n), "utf8");
    for (const k of Object.keys(stats)) delete stats[k];
    calls = 0; cpuPeak = 0;
    const t = Date.now(), u = process.cpuUsage();
    const r = analyze(f);
    const c = process.cpuUsage(u);
    process.stderr.write(`LABC n=${n} wall=${Date.now() - t} node_cpu=${Math.round((c.user + c.system) / 1000)} child_cpu=${cpuPeak} diags=${r.coverage.diagnostics.length} statements=${r.coverage.stats.statementsTotal} ${JSON.stringify(stats, (_, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v))}\n`);
  }
}, 1_200_000);

function outputHash(file: string): string {
  const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 16);
  let fe: ReturnType<typeof runFrontend> | undefined;
  try {
    fe = runFrontend(file, undefined);
    if (fe.preflight.length > 0) return `preflight:${sha(JSON.stringify(fe.preflight))}`;
    const low = fe.lower({ dynamic: false, targetPlatform: buildTargetPlatform() });
    if (low.module === null) return `diags=${low.diagnostics.length}:${sha(JSON.stringify(low.diagnostics))}`;
    let ll: string;
    try { ll = sha(emitLlvmModule(low.module, undefined, false)); } catch (e) { ll = "llerr:" + sha(String((e as Error).message)); }
    const c = emitModuleProgram(low.module, readFileSync(file, "utf8"), "p.h", undefined);
    return `c=${sha(c.units.join("\0") + (c.header ?? ""))} ll=${ll}`;
  } catch (e) {
    return "threw:" + sha(String((e as Error).message));
  } finally {
    fe?.dispose?.();
  }
}
test("output hashes over the corpus sample", async () => {
  const names = readdirSync(corpus, { withFileTypes: true }).map((d) => (d.isDirectory() ? `${d.name}/main.ts` : d.name)).sort();
  const js = names.filter((n) => /\.(js|cjs|mjs)$/.test(n));
  const other = names.filter((n) => /\.ts$/.test(n)).filter((_, i) => i % 8 === 0);
  const sample = [...js, ...other];
  process.stderr.write(`LABH sample js=${js.length} other=${other.length}\n`);
  for (const n of sample) {
    process.stderr.write(`LABH ${n.slice(0, 90)} ${outputHash(join(corpus, n))}\n`);
    await new Promise((r) => setImmediate(r));
  }
  /* positive control: with the computed installs switched off, the facade row must not hash the same */
  process.env["LAB_NO_COMPUTED"] = "1";
  for (const n of js.filter((x) => /^1115[01]-|^1080[01]-/.test(x))) process.stderr.write(`LABPLANT ${n.slice(0, 90)} ${outputHash(join(corpus, n))}\n`);
  delete process.env["LAB_NO_COMPUTED"];
}, 3_000_000);
