import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";
import { balanceShards, parseShardSpec, recordedTimes } from "./tests/harness/shard.ts";

// Compiled-binary + oracle caches for the test lanes (see cc.ts's cache block
// and tests/harness/README.md). Workers inherit SCRIPTC_CACHE_DIR from here;
// SCRIPTC_NO_CACHE=1 in the caller's environment bypasses every cache in both
// directions (no reads, no writes). Production CLI builds never see this —
// caching is opt-in via the env var, and only vitest sets it.
const cacheDir =
  process.env["SCRIPTC_CACHE_DIR"] ??
  fileURLToPath(new URL("./node_modules/.cache/scriptc-tests/cas", import.meta.url));

// Contention control for concurrent agents: SCRIPTC_TEST_WORKERS caps the vitest
// worker pool (the default — all cores — is unchanged when unset). Full-suite
// runs additionally queue behind an advisory lock; see suite-lock.mjs.
const workers = process.env["SCRIPTC_TEST_WORKERS"];

/** The files that shard their own cases by SCRIPTC_TEST_SHARD. */
const CASE_SHARDED = /^tests\/harness\/(corpus\/|(npm|server|vercel-e2e)\.test\.ts$)/;

/* The corpus parts go FIRST.
 *
 * vitest's default sequencer orders by the previous run's recorded
 * duration, and falls back to FILE SIZE when it has no record — which is
 * every fresh checkout and every CI job. The corpus entry files under
 * tests/harness/corpus/ are four lines each and carry ~230 corpus programs
 * apiece, so by size they sort dead last: the pool would finish the cheap
 * files and then start its most expensive work with nothing left to
 * overlap it, and the split would buy nothing on exactly the runs that
 * need it most. Hoisting them is a stable partition of whatever order the
 * base sequencer produced, so the rest keeps its (duration-aware) order. */
class CorpusFirstSequencer extends BaseSequencer {
  // Default BaseSequencer.shard() hashes each matched file's path, SORTS the
  // whole list by that hash, and SLICES a contiguous window per CI shard
  // index, so adding one spec file shifts every later file and can move an
  // unrelated, failing one into another job (seen 2026-10-20). Here a file is
  // placed by its recorded time instead (shard.ts balanceShards): a new file
  // has no record and moves no recorded one.
  //
  // Under SCRIPTC_TEST_SHARD the case-driven files split themselves by case,
  // so every shard runs them: one invocation then holds a shard's files and
  // its cases, and the workers overlap the two.
  async shard(files: Parameters<BaseSequencer["shard"]>[0]) {
    const { index, count } = this.ctx.config.shard!;
    const byCase = parseShardSpec() === undefined ? () => false : (path: string) => CASE_SHARDED.test(path);
    const paths = files.map((spec) => this.specPath(spec.moduleId));
    const owner = balanceShards(paths.filter((p) => !byCase(p)), recordedTimes("files"), count);
    const mine = files.filter((spec) => {
      const path = this.specPath(spec.moduleId);
      return byCase(path) || owner.get(path) === index;
    });
    // what ran-check.ts holds the run against
    (globalThis as { __scriptcAssigned?: string[] }).__scriptcAssigned = mine.map((spec) => this.specPath(spec.moduleId));
    return mine;
  }

  private specPath(moduleId: string): string {
    const root = this.ctx.config.root.replace(/\\/g, "/");
    return resolvePath(root, moduleId).replace(/\\/g, "/").slice(root.length + 1);
  }

  async sort(files: Parameters<BaseSequencer["sort"]>[0]) {
    const sorted = await super.sort(files);
    const corpus = (f: (typeof sorted)[number]): boolean =>
      f.moduleId.replace(/\\/g, "/").includes("/tests/harness/corpus/");
    // the longest recorded files next: one started last would run alone while the other workers idle
    const times = recordedTimes("files");
    const time = (f: (typeof sorted)[number]): number => times[this.specPath(f.moduleId)] ?? 0;
    return [...sorted.filter(corpus), ...sorted.filter((f) => !corpus(f)).sort((a, b) => time(b) - time(a))];
  }
}

export default defineConfig({
  resolve: {
    alias: {
      // Tests run against compiler source directly — no build step needed.
      "@scriptc/compiler": fileURLToPath(
        new URL("./packages/compiler/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: [
      "tests/harness/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
      "packages/*/test/**/*.test.ts",
    ],
    // Differential tests spawn clang + binaries; give them room. 300s is a
    // hang detector, not a performance bound: under a merge gate sharing
    // the box with lane compiles, a legitimately compile-heavy corpus
    // entry can starve past 120s (1751 timed out twice on 2026-07-20 while
    // passing in 3s isolated and uncached).
    testTimeout: 300_000,
    hookTimeout: 300_000,
    env: { SCRIPTC_CACHE_DIR: cacheDir },
    ...(workers !== undefined && workers !== ""
      ? { maxWorkers: Number(workers), minWorkers: 1 }
      : {}),
    globalSetup: ["./tests/harness/suite-lock.mjs"],
    sequence: { sequencer: CorpusFirstSequencer },
    // scratch-hooks is ALWAYS on: it is the in-run half of the scratch
    // bound (globalSetup's sweep can only reclaim between runs), and a
    // filtered run that cannot reclaim is how the tree fills while the
    // bound looks like it is working.
    // Gate-cost accounting, off unless asked: the collector installs the
    // compiler's phase tap and writes one JSONL row per test.
    setupFiles: [
      "./tests/harness/rpc-yield.ts",
      "./tests/harness/scratch-hooks.ts",
      ...(process.env["SCRIPTC_PHASE_LOG"] ? ["./tests/harness/phase-collect.ts"] : []),
    ],
  },
});
