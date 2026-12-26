/* The oracle: every corpus program runs under Node AND as a scriptc-compiled
 * native binary; stdout AND stderr must match byte-for-byte and exit codes
 * must agree (stderr only for exit-0 programs: the uncaught-throw report
 * format is a documented divergence, so `// @exit:` programs keep the
 * historical stdout-only contract).
 * No golden files — Node IS the expected output, so tests can't drift.
 *
 * SCRIPTC_SAN=1 re-runs every program built with ASan + the runtime RC audit,
 * turning the whole corpus into leak/use-after-free tests (default in CI).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import ts5 from "typescript";
import { compile } from "@scriptc/compiler";
import { oracleTextFor, publishOracle } from "./oracle-route.js";
import { isNodeCrash, rerunNodeCrash } from "./node-crash.js";
import { corpusSlice, partOf, partSuffix, shardSuffix } from "./shard.js";
import { defineEmptyShardTest } from "./shard-guard.js";
import { tapPhase } from "../../packages/compiler/src/phase-tap.js";
import { oracleCrashed, reduceNativeReport, reduceNodeReport } from "./uncaught-report.js";
import { oracleIsTrustworthy as oracleTrustworthy } from "./oracle-trust.js";
import { holdScratch } from "./scratch-lease.mjs";
import { normalizeWarningPid } from "./stderr-pid.js";
import { posixOnlySkipReason } from "./posix-only-corpus.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const corpusDir = join(repoRoot, "tests/corpus");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

// Flat single-file tests plus directory tests (<name>/main.<ext> as the
// entry with sibling modules). JavaScript entries (.js/.mjs/.cjs) are
// first-class corpus programs: Node runs them directly (no type strip),
// scriptc compiles them through checkJs inference.
// SCRIPTC_TEST_SHARD="i/n" (CI's matrix) keeps only this shard's slice of
// the corpus — the file is this suite's wall-time monster, so vitest's
// file-granular --shard alone cannot split it. Unset = everything.
const ENTRY_EXTS = ["ts", "js", "mjs", "cjs"];
function allCorpusFiles(): string[] {
  return ENTRY_EXTS.flatMap((ext) => [
    ...globSync(join(corpusDir, `*.${ext}`)),
    ...globSync(join(corpusDir, `*/main.${ext}`)),
  ])
    // LAB (cpucore): only the rows that wait on the event loop's descriptors and timers
    .filter((f) => /-[^/\\]*(net|http|tls|timer|timeout|interval|immediate|child|spawn|exec|socket|server|dgram|h2)[^/\\]*([/\\]main)?\.(ts|js|mjs|cjs)$/i.test(f))
    .sort();
}
const corpusKey = (f: string): string => f.slice(corpusDir.length + 1);
function corpusFiles(part: number, parts: number): string[] {
  // LAB: every job runs the whole filtered set, whatever its shard number
  return parts <= 1 ? allCorpusFiles() : allCorpusFiles().filter((f) => partOf(corpusKey(f), parts) === part);
}
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// The RC audit is a SEPARATE dial from ASan (cc.ts's optAuditArgs): on a
// toolchain that cannot link -fsanitize=address, SCRIPTC_RC_AUDIT=1 still
// turns the corpus into a leak suite. Whichever way it was switched on, the
// runtime's deliberate "audit skipped" note has to be filtered out of the
// stderr comparison below, or every loop-exhaustion program reads as a
// mismatch against Node.
const rcAudit =
  sanitize || !["", "0", undefined].includes(process.env["SCRIPTC_RC_AUDIT"]);

// Both children (node and the native binary) inherit this process's env, so
// corpus programs can read a KNOWN variable value-exactly — not just the
// presence of machine-dependent ones like PATH.
process.env["SCRIPTC_TEST_ENV"] = "from-harness";

interface RunResult {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number;
}

/** The directive head of a corpus program: its first TWO lines, so a
 * program can combine directives (`// @exit: 1` + `// @transform-types`),
 * one per line. */
function directiveHead(file: string): string[] {
  return readFileSync(file, "utf8").split("\n", 2);
}

/** Expected exit code of a corpus program: 0 unless the entry file's head
 * says otherwise (`// @exit: 1` — uncaught-throw programs exit 1 under
 * Node and under scriptc; stderr is not compared there — the report format
 * is a documented divergence — stdout still is). */
function expectedExitCode(file: string): number {
  for (const line of directiveHead(file)) {
    const m = /^\/\/ @exit:\s*(\d+)\s*$/.exec(line);
    if (m) return Number(m[1]);
  }
  return 0;
}

/** `// @dynamic` in the entry file's directive head: compile with the
 * island engine embedded (--dynamic). The Node side needs no flag — the
 * island shim (island-shim.mjs) makes __island_eval a global indirect
 * eval, so Node stays the oracle for island VALUE results. */
function wantsDynamic(file: string): boolean {
  return directiveHead(file).some((l) => /^\/\/ @dynamic\s*$/.test(l));
}

/** `// @transform-types` in the entry file's directive head: the Node
 * side runs with --experimental-transform-types — for corpus programs
 * using non-erasable TypeScript syntax (namespaces) that Node's default
 * strip-only mode refuses to parse. The transform IS the oracle there:
 * scriptc must match what Node executes under the flag. */
function wantsTransformTypes(file: string): boolean {
  if (directiveHead(file).some((l) => /^\/\/ @transform-types\s*$/.test(l))) return true;
  // Enums are the other lowered construct with a runtime transform: programs
  // declaring one ride the same flag without a directive. The flags stay a
  // pure function of the program bytes, so the oracle cache key needs no
  // extension.
  return programInputs(file).some((f) => /\benum\s+[A-Za-z_$]/.test(readFileSync(f, "utf8")));
}

/** `// @tsc-decorators` in the entry file's directive head: the Node side
 * runs tsc's ES-decorator downlevel of the program (target ES2022) —
 * decorators are the one supported construct Node cannot execute AT ALL
 * (V8 has not shipped the proposal; both strip and transform modes leave
 * `@dec` in place and V8 rejects the syntax), so the reference downlevel
 * every decorator user ships to production IS the oracle. Single-file
 * programs only (the transform materializes one entry beside the cache).
 */
function wantsTscDecorators(file: string): boolean {
  return directiveHead(file).some((l) => /^\/\/ @tsc-decorators\s*$/.test(l));
}

/** The file the Node oracle executes: the program itself, or (decorator
 * programs) its deterministic ES2022 downlevel materialized under the
 * test cache — a pure function of the program bytes and the typescript
 * version (both in the oracle cache key). */
function nodeOracleFile(file: string): string {
  const src = readFileSync(file, "utf8");
  const o = oracleTextFor(file, src, wantsTscDecorators(file));
  if (o === null) return file;
  return publishOracle(cacheDir, `${o.kind}-oracle-${o.key}.${o.ext}`, o.text);
}

/** `// @no-deprecation` in the directive head: the Node oracle runs with
 * --no-deprecation — for programs exercising deprecated-API ERROR paths
 * (new Buffer's ctor ladder) whose DEP warnings carry a pid and can never
 * byte-compare; the compiled runtime emits no process warnings at all. */
function wantsNoDeprecation(file: string): boolean {
  return directiveHead(file).some((l) => /^\/\/ @no-deprecation\s*$/.test(l));
}

/** The Node oracle's argv for a corpus entry (shims + the per-program
 * transform flag). */
function nodeOracleArgs(file: string): string[] {
  const transform = wantsTransformTypes(file)
    ? ["--experimental-transform-types", "--disable-warning=ExperimentalWarning"]
    : [];
  const nodep = wantsNoDeprecation(file) ? ["--no-deprecation"] : [];
  // --require, not --import: an --import makes Node load the ENTRY through the
  // ESM loader, which runs a CommonJS main body inside a promise job (promise
  // jobs before nextTicks). `node file.cjs` runs it synchronously; the oracle
  // must match that. The shims are CommonJS for the same reason.
  return [...transform, ...nodep, "--require", fileURLToPath(comptimeShim), "--require", fileURLToPath(islandShim), nodeOracleFile(file)];
}

/** Runs a binary, tolerating an expected nonzero exit (execFile rejects on
 * any nonzero code; a signal death or missing stdout still throws). The
 * child's stdin closes immediately: corpus programs may read fd 0 to EOF
 * (readFileSync(0)), and the default open pipe would block both sides
 * forever — this way Node and the native binary see the same empty,
 * closed stream. */
async function runBinary(cmd: string, args: string[]): Promise<RunResult> {
  // Linux fork/exec race (observed on the sandbox lane, llvm flavor): a
  // sibling worker's fork can inherit the freshly-linked binary's write
  // fd across its own spawn window, and exec answers ETXTBSY until that
  // fd closes. The condition is transient by construction — retry
  // briefly, the npm/cargo stance. (No-op on macOS: exec there never
  // answers ETXTBSY.)
  for (let attempt = 0; ; attempt++) {
    const pending = execFileAsync(cmd, args, { encoding: "buffer" });
    pending.child.stdin?.end();
    try {
      const { stdout, stderr } = await pending;
      return { stdout, stderr, exitCode: 0 };
    } catch (err) {
      const e = err as { code?: unknown; stdout?: Buffer; stderr?: Buffer };
      if (e.code === "ETXTBSY" && attempt < 10) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      if (typeof e.code !== "number" || !Buffer.isBuffer(e.stdout) || !Buffer.isBuffer(e.stderr)) {
        throw err;
      }
      return { stdout: e.stdout, stderr: e.stderr, exitCode: e.code };
    }
  }
}

/** The native lane's stderr, normalized for comparison: sanitized builds
 * may append the RC-audit skip notice for deliberately abandoned fibers
 * (scriptc-only diagnostics, not program output) — dropped before the
 * byte comparison. Linux ASan additionally prints a once-per-process
 * warning at the first fiber swapcontext (no off switch in the
 * interceptor; Apple's ASan never intercepts ucontext) — same treatment.
 *
 * The coroutine counterpart (scr_console.c's `scr_rc_audit_at_exit`, added
 * by f9ba8ec2d) is the SAME kind of scriptc-only diagnostic as the fiber
 * skip notice above — Node can never print it, by construction — but
 * f9ba8ec2d's own design deliberately does NOT `return` after printing it
 * (unlike the fiber branch): the audit "keeps looking, keeps measuring"
 * past an abandoned coroutine rather than exempting everything else too,
 * so an UNRELATED leak sharing the same exit is still caught. That means
 * this line, unlike the skip notice, was never exempted from the byte
 * comparison, and every corpus program with an abandoned coroutine (one
 * nobody resumes at loop exhaustion — Node exits 0 there too) failed the
 * differential on a stderr mismatch alone, even when nothing else was
 * live and the exit code already agreed with Node's. Measured directly
 * (classd probe, 2026-10-20): 2014-generators-values.ts and
 * 2019-generators-loops.ts print exactly this line and exit 0, matching
 * Node's exit code already — only the line itself diverged. Dropping it
 * here is the same treatment already given the fiber skip notice and the
 * ASan warning, for the same reason: it is scriptc's own instrumentation
 * text, not program output. This does NOT touch the separate case where
 * the abandoned coroutine's own frame is ALSO counted as a live closure
 * and trips `_Exit(99)` (1024-async-pending-exit.ts) — that is a real
 * exit-code mismatch no stderr filter can paper over, and is unfixed. */
function comparableStderr(stderr: Buffer): Buffer {
  if (!rcAudit) return stderr;
  const lines = stderr.toString("utf8").split("\n");
  const kept = lines.filter(
    (l) =>
      !l.startsWith("scriptc RC audit skipped:") &&
      !/^scriptc RC audit: \d+ coroutine\(s\) abandoned$/.test(l) &&
      !/^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext/.test(l),
  );
  return Buffer.from(kept.join("\n"), "utf8");
}

// `comptime(fn)` in plain JS semantics is just `fn()` — the shim defines it
// globally so Node stays the oracle for comptime programs (the compile-time
// result must equal what Node computes at runtime); inert for the rest.
const comptimeShim = pathToFileURL(join(import.meta.dirname, "comptime-shim.cjs")).href;
// `__island_eval(code)` in plain JS semantics is a global indirect eval +
// String() — the island shim defines it so Node stays the oracle for island
// programs too; inert for the rest.
const islandShim = pathToFileURL(join(import.meta.dirname, "island-shim.cjs")).href;

/** Entry file plus siblings for directory tests — every byte a program run
 * depends on, shared by the oracle cache key and the compile cache key.
 * Directory tests hash RECURSIVELY (nested modules like common/index.js)
 * plus the configs that steer both sides (tsconfig.json adoption,
 * package.json module-format detection). */
function programInputs(file: string): string[] {
  // SEPARATOR-AGNOSTIC on purpose. globSync returns BACKSLASH paths on
  // Windows, so a forward-slash-only test never matched and this
  // degenerated to [file] for all 99 directory tests — silently. It cost
  // 1890-ns-imports its oracle: wantsTransformTypes could not see the
  // `enum` in a SIBLING module, so Node ran without
  // --experimental-transform-types, died in strip-only mode, and the
  // program read as a stdout divergence. It also cost BOTH cache keys
  // their sibling bytes, so editing a nested module did not invalidate
  // the remembered verdict — the comment above promises otherwise.
  if (!/[\\/]main\.(ts|js|mjs|cjs)$/.test(file)) return [file];
  return [
    ...ENTRY_EXTS.flatMap((ext) => globSync(join(file, `../**/*.${ext}`))),
    ...globSync(join(file, "../**/tsconfig.json")),
    ...globSync(join(file, "../**/package.json")),
  ].sort();
}

// ---- oracle result cache ---------------------------------------------------
// Node's verdict for a corpus program is a pure function of the program bytes,
// the shims, and the Node build (corpus stdout is deterministic by
// construction — it must match a non-Node native binary byte-for-byte). So
// cache it, keyed by all of those plus the invocation shape (SCRIPTC_TEST_ENV
// and the cwd). Only the SPAWN is skipped: the native side always runs live
// and the comparison itself never changes. SCRIPTC_NO_CACHE=1 (or an unset
// SCRIPTC_CACHE_DIR) disables the cache in both directions — no reads, no writes.
// Storage shares the compile cache's root and its LRU sweep (see cc.ts).
const oracleDir =
  process.env["SCRIPTC_NO_CACHE"] !== "1" && process.env["SCRIPTC_NO_BIN_CACHE"] !== "1" && process.env["SCRIPTC_CACHE_DIR"]
    ? join(process.env["SCRIPTC_CACHE_DIR"], "oracle")
    : null;
if (oracleDir !== null) mkdirSync(oracleDir, { recursive: true });

let oracleKeyBaseMemo: Promise<string> | null = null;
function oracleKeyBase(): Promise<string> {
  // The spawned `node` comes from PATH, so ask IT for its version rather than
  // trusting process.version (vitest's own node could differ).
  oracleKeyBaseMemo ??= execFileAsync("node", ["--version"]).then(({ stdout }) =>
    createHash("sha256")
      .update("oracle-v1\0")
      .update(stdout.trim()).update("\0")
      // Decorator programs run tsc's downlevel on the Node side — its
      // emitter version is part of the verdict.
      .update(ts5.version).update("\0")
      .update(readFileSync(fileURLToPath(comptimeShim))).update("\0")
      .update(readFileSync(fileURLToPath(islandShim))).update("\0")
      .update(process.env["SCRIPTC_TEST_ENV"] ?? "").update("\0")
      .update(process.cwd()).update("\0")
      .digest("hex"),
  );
  return oracleKeyBaseMemo;
}

/** Real-time programs are EXCLUDED from the oracle cache: a timer-interleave
 * program's stdout is only deterministic in the sense that Node and the
 * native binary agree when they run under the SAME instantaneous load
 * (the harness runs them concurrently). Caching Node's verdict from one run
 * and comparing it against a live native run later decouples the two sides —
 * a load-skewed interleave recorded once would keep failing until evicted
 * (observed with 1430-promise-race.ts). Those programs — 18 of 298 — always
 * spawn Node live. VOLATILE-HOST programs ride the same exclusion:
 * os.networkInterfaces output changes under the harness's feet (macOS
 * rotates the awdl0/llw0 link-local address), so a cached Node verdict
 * goes stale against a live native read (observed with 1480). */
/** What makes a Node verdict a fact about the MACHINE or the CLOCK, not about the program: timers and races, and the host's own
 * answers (the kernel release a runner reports, its hostname, cpus, memory, uptime, load, home directory, user, `uname`, /proc).
 * The cache is seeded on one runner and read on another, so a cached `os.release()` of 7.0.0-1014-aws failed against a live
 * 7.0.0-1017-azure. Over-matching only costs a live Node spawn. */
const VOLATILE_HOST_OR_TIME = new RegExp(
  [
    "set(Timeout|Interval)",
    "Promise\\.(race|any)",
    "networkInterfaces",
    "\\bos\\.(release|version|hostname|cpus|totalmem|freemem|uptime|loadavg|homedir|userInfo|availableParallelism|machine)\\b",
    "\\b(hostname|cpus|totalmem|freemem|uptime|loadavg|homedir|userInfo|availableParallelism)\\s*\\(",
    "\\buname\\b",
    "/proc/",
  ].join("|"),
);

function usesRealTime(inputs: string[]): boolean {
  return inputs.some((f) =>
    VOLATILE_HOST_OR_TIME.test(readFileSync(f, "utf8")),
  );
}

/** The oracle-cache trust guard (oracle-trust.ts), bound to this suite's
 * `// @exit:` reader. It moved out of this file so it could be pinned by a
 * test: it is the only thing standing between the cache and a record that
 * describes a run Node never really finished, and a wrong TRUE there reads
 * as a compiler regression for every later run in the directory. */
function oracleIsTrustworthy(res: { exitCode: number; stdout: Buffer; stderr: Buffer }, file: string): boolean {
  return oracleTrustworthy(res, expectedExitCode(file));
}

async function runNode(file: string): Promise<RunResult> {
  const oracleT0 = performance.now();
  let cachePath: string | null = null;
  if (oracleDir !== null && !usesRealTime(programInputs(file))) {
    const h = createHash("sha256").update(await oracleKeyBase());
    for (const f of programInputs(file)) {
      h.update(f.slice(repoRoot.length)).update("\0").update(readFileSync(f)).update("\0");
    }
    cachePath = join(oracleDir, `${h.digest("hex")}.json`);
    try {
      // v2 carries stderr (the harness compares it for exit-0 programs);
      // v1 records read as misses and rewrite themselves.
      const rec = JSON.parse(readFileSync(cachePath, "utf8")) as {
        v?: number;
        exitCode?: number;
        stdout?: string;
        stderr?: string;
      };
      if (
        rec.v === 2 &&
        typeof rec.exitCode === "number" &&
        typeof rec.stdout === "string" &&
        typeof rec.stderr === "string"
      ) {
        const cached = {
          stdout: Buffer.from(rec.stdout, "base64"),
          stderr: Buffer.from(rec.stderr, "base64"),
          exitCode: rec.exitCode,
        };
        // A record an older harness wrote may be a Node that never started
        // (see oracleIsTrustworthy): treat it as a miss and re-spawn.
        if (oracleIsTrustworthy(cached, file)) {
          const now = new Date();
          utimesSync(cachePath, now, now); // LRU bump for the shared sweep
          tapPhase("oracle.hit", performance.now() - oracleT0);
          return cached;
        }
      }
    } catch {
      /* miss (or unreadable record) — spawn Node below */
    }
  }
  // Node 24 strips types natively; the supported subset is erasable by
  // construction — except `// @transform-types` programs (namespaces),
  // which run under Node's transform mode.
  const spawnT0 = performance.now();
  const res = await rerunNodeCrash(
    `oracle ${file}`,
    () => runBinary("node", nodeOracleArgs(file)),
    (r) => isNodeCrash(r.exitCode, r.stderr),
  );
  tapPhase("oracle.spawn", performance.now() - spawnT0);
  if (cachePath !== null && oracleIsTrustworthy(res, file)) {
    try {
      const tmp = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}`;
      writeFileSync(
        tmp,
        JSON.stringify({
          v: 2,
          exitCode: res.exitCode,
          stdout: res.stdout.toString("base64"),
          stderr: res.stderr.toString("base64"),
        }),
      );
      renameSync(tmp, cachePath); // atomic publish; concurrent winners are equivalent
    } catch {
      /* caching is best-effort */
    }
  }
  return res;
}

async function compileAndRun(file: string): Promise<RunResult> {
  // Directory tests hash every sibling file so edits to imports bust the cache.
  const inputs = programInputs(file);
  const dynamic = wantsDynamic(file);
  const hash = createHash("sha256");
  for (const f of inputs) hash.update(f).update(readFileSync(f));
  const key = hash
    .update(sanitize ? "san" : "plain")
    .update(dynamic ? "dyn" : "")
    .digest("hex")
    .slice(0, 16);
  // holdScratch, not mkdirSync: it publishes a LEASE saying this run is
  // using the directory, which the per-test hook releases when the test
  // ends. That release is what lets the sweep reclaim this run's own
  // finished scratch WHILE IT IS STILL RUNNING -- see scratch-lease.mjs.
  const outDir = holdScratch(cacheDir, key);
  const compileT0 = performance.now();
  const result = await compile(file, {
    // Windows will not exec an extensionless file, and the driver writes
    // exactly the name it is given -- the CLI adds the suffix itself, so
    // asking for it here is what makes the produced binary runnable.
    outPath: join(outDir, `program${process.platform === "win32" ? ".exe" : ""}`),
    outDir,
    sanitize,
    dynamic,
    // Pinned: this suite IS the C-reference lane — its meaning is "the C
    // backend matches Node", regardless of what the product default does.
    // llvm-differential.test.ts owns the LLVM lane over the same corpus.
    backend: "c",
  });
  tapPhase("compile.total", performance.now() - compileT0);
  if (!result.ok) {
    throw new Error(
      "corpus program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  const runT0 = performance.now();
  try {
    return await runBinary(result.binaryPath, []);
  } finally {
    tapPhase("native.run", performance.now() - runT0);
  }
}

/** The corpus differential, declared over ONE PART of the corpus. Every
 * part is its own entry file under tests/harness/corpus/ so vitest's
 * file-granular pool can spread them over the workers; the parts partition
 * the corpus exactly (shard.ts's partOf), so the set still runs every
 * program exactly once. Defaults are the historical whole-corpus run. */
export function defineDifferentialSuite(part = 1, parts = 1): void {
  const files = corpusFiles(part, parts);
  // Coverage proof for CI logs: summing this line over the jobs of a lane must
  // give the corpus size, each program once.
  console.log(`corpus programs selected in this job: ${files.length} (differential${shardSuffix()}${partSuffix(part, parts)})`);
  describe(`differential corpus (${files.length} programs${sanitize ? ", sanitized" : ""}${shardSuffix()}${partSuffix(part, parts)})`, () => {
    // retry: absorbs ORACLE-side nondeterminism, not compiler bugs — a
    // deterministic byte mismatch fails both attempts. The concrete driver:
    // live-spawned Node itself can hang under heavy box load (1751's
    // fs.watch stalled five gates on 2026-07-20 while the compiled binary
    // answered in milliseconds every time).
    const universe = allCorpusFiles();
    defineEmptyShardTest({
      what: `corpus programs${partSuffix(part, parts)}`,
      universe,
      scope: parts <= 1 ? universe : universe.filter((f) => partOf(corpusKey(f), parts) === part),
      keyOf: corpusKey,
      selectFor: (spec) => corpusSlice(universe, corpusKey, part, parts, spec),
    });
    test.for(files.map((f) => [f.slice(corpusDir.length + 1), f] as const))(
      "%s",
      { retry: 1 },
      async ([rel, file], ctx) => {
        // Posix-only programs (signal delivery to this process) have no
        // Windows meaning: skipped on win32, run everywhere else.
        const platformSkip = posixOnlySkipReason(rel);
        if (platformSkip) ctx.skip(platformSkip);
        const [nodeRes, nativeRes] = await Promise.all([runNode(file), compileAndRun(file)]);
        // Compare as bytes; decode only for the failure diff.
        if (!nodeRes.stdout.equals(nativeRes.stdout)) {
          expect(nativeRes.stdout.toString("utf8")).toBe(nodeRes.stdout.toString("utf8"));
          expect.unreachable("stdout differed at byte level but not after utf8 decode");
        }
        // Both sides must agree with the declared expectation (default 0) —
        // asserting node's code too keeps `// @exit:` directives honest.
        const expectedExit = expectedExitCode(file);
        // stderr is part of the contract for exit-0 programs (console.error/
        // warn, process.stderr.write); nonzero-exit programs keep stdout-only
        // — their stderr carries the uncaught report, whose format is a
        // documented divergence.
        // The oracle itself DIED on this host: an exit-0 corpus program
        // whose Node run ends in a V8 crash report. The report FORMAT is
        // the documented divergence this suite already exempts for
        // `// @exit:` programs, and the exemption was keyed on the
        // DECLARED exit code, so these landed inside the byte comparison
        // and compared a stack trace against one line. Key it on the
        // OBSERVED report instead and compare the REDUCTION: the program's
        // own stderr before the report, byte-for-byte, and the error's
        // `Name: message`, byte-for-byte. A binary that reports a
        // different error, a different message, or none at all still
        // fails.
        const hostCrash = oracleCrashed(nodeRes.exitCode, expectedExit, nodeRes.stderr);
        if (hostCrash) {
          const want = reduceNodeReport(nodeRes.stderr)!;
          const got = reduceNativeReport(comparableStderr(nativeRes.stderr));
          expect(got?.pre ?? comparableStderr(nativeRes.stderr).toString("utf8")).toBe(want.pre);
          expect(got?.line ?? "<no uncaught report>").toBe(want.line);
        } else if (expectedExit === 0) {
          // Both sides lose the warning pid (node:<pid>): the pid is process
          // identity, so the warning text still compares byte for byte.
          const nativeErr = Buffer.from(normalizeWarningPid(comparableStderr(nativeRes.stderr).toString("utf8")), "utf8");
          const nodeErr = Buffer.from(normalizeWarningPid(nodeRes.stderr.toString("utf8")), "utf8");
          if (!nodeErr.equals(nativeErr)) {
            expect(nativeErr.toString("utf8")).toBe(nodeErr.toString("utf8"));
            expect.unreachable("stderr differed at byte level but not after utf8 decode");
          }
        }
        // The declared code keeps `// @exit:` directives honest — except
        // where the oracle crashed on this host, which says nothing about
        // the directive. There the contract that still means something is
        // that the compiled binary agrees with the oracle.
        if (hostCrash) {
          expect(nativeRes.exitCode).toBe(nodeRes.exitCode);
        } else {
          expect(nodeRes.exitCode).toBe(expectedExit);
          expect(nativeRes.exitCode).toBe(expectedExit);
        }
      },
    );
  });
}
