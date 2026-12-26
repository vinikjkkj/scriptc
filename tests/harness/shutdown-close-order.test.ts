/* The RATE half of the shutdown close-order contract.
 *
 * server.test.ts runs every server fixture ONCE against Node. That is the
 * right shape for a deterministic divergence and the wrong shape for this
 * family: the defect this file was written for — a drained server's
 * 'close' emitted after the sweep pass instead of before it — surfaced in
 * http-proxy-pipe as a swap of the last two stdout lines that happened
 * some of the time. Measured on main at 67c6ee82 it reversed 1 run in 100
 * on an idle host, and a block that met it while the host was building
 * three trees at once measured 17 in 100. A single-sample gate scores that
 * as green ~99 times out of 100 here and ~83 out of 100 there, so the red
 * lands on whoever is unlucky and reads as their own regression. Two of
 * them spent an hour on it before it was named.
 *
 * So this file repeats. It takes the Node lane's answer ONCE (Node is the
 * oracle and does not reverse — measured 100/100), then runs the compiled
 * lane REPEATS times and requires every single run to be byte-identical to
 * it across the whole compared triple: the server's stdout, the server's
 * exit code, and the driver's stdout. Bucketing the triple rather than
 * eyeballing the last two lines is deliberate — an event that fires TWICE,
 * an event that never fires at all, and a socket closed while the driver
 * still needed it are each their own outcome here rather than all folding
 * into "reversed".
 *
 * What REPEATS can and cannot do, stated rather than implied: at 15 runs
 * this catches a 17%-per-run defect ~94 times in 100 and a 1%-per-run
 * defect ~14 times in 100. It is a rate net, not a proof. The proof that
 * the mechanism is gone is the deterministic pair in
 * tests/fixtures/server/cases/net-close-order-drained (reversed on EVERY
 * run before the fix) and its non-regression control
 * net-close-order-request; this file is what keeps a future rate from
 * creeping back under them. */
import { spawn } from "node:child_process";
import { endServerOfDriver, isNodeCrash, NodeCrash, rerunLane } from "./node-crash.js";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixturesRoot = join(repoRoot, "tests/fixtures/server/cases");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

/** Runs long enough to net a rate, short enough to keep the file cheap:
 * REPEATS spawns of the compiled lane per case, plus one Node lane. */
const REPEATS = 15;

/* RATE-BOUNDED CASES. None today.
 *
 * net-close-order-drain used to live here as "a low-rate reversal, budget
 * 8 of 90". It was never a rate: it diverged 90/90 on Linux against Node
 * 24.15.0 and 25.9.0, because the native dispatch drain did not run the
 * tick queue between the poller events of one batch (a drained server's
 * 'close' waited for the sweep head, behind a client's 'end' delivered in
 * the same batch). That is fixed in scr_net_dispatch, so the case is an
 * exact match like every other one. The mechanism is kept for a future
 * case that is genuinely intermittent: list it as name -> { repeats,
 * budget } and say, next to it, what has been measured. */
const RATE_BOUNDED: ReadonlyMap<string, { repeats: number; budget: number }> =
  new Map<string, { repeats: number; budget: number }>();

/* ARMING ONLY. A threshold nobody has watched fail is worth what an unarmed
 * guard is worth, and installing one here of all places would be the joke of
 * the day. This injects a mismatch rate so the bound can be shown going red
 * at 17% and staying green at the measured rate. Read once, used nowhere but
 * the bucket key, unset in every real run. */
const FAULT_RATE = Number(process.env["SCRIPTC_DRAIN_FAULT_RATE"] ?? "0");

interface Lane {
  stdout: string;
  exitCode: number | string;
  driverStdout: string;
  driverExit: number | null;
}

/** A file for a driver's stderr (a pipe write is lost when node fast-fails). `take` returns it, echoes it and removes it. */
function driverStderrFile(): { fd: number; take: () => string } {
  mkdirSync(cacheDir, { recursive: true });
  const dir = mkdtempSync(join(cacheDir, "driver-stderr-"));
  const path = join(dir, "stderr");
  return {
    fd: openSync(path, "w"),
    take: () => {
      const text = readFileSync(path, "utf8");
      process.stderr.write(text);
      rmSync(dir, { recursive: true, force: true });
      return text;
    },
  };
}

/* The PORT protocol and the three compared legs, exactly as
 * server.test.ts's runLane defines them — kept a separate copy on purpose:
 * this file must not change behavior if that harness's spawn shape moves,
 * or a rate measured here would silently be a rate of something else. */
function runLaneOnce(cmd: string, args: string[], driver: string | null): Promise<Lane> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let errText = "";
    let driverStdout = "";
    let driverStarted = false;
    let driverCrashed = false;
    let driverDone: Promise<number | null> = Promise.resolve(null);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server program timed out\nstderr so far:\n${errText}`));
    }, 60_000);
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => {
      errText += c.toString("utf8");
      if (driver !== null && !driverStarted) {
        const m = /^PORT (\d+)$/m.exec(errText);
        if (m) {
          driverStarted = true;
          driverDone = new Promise<number | null>((res) => {
            const derr = driverStderrFile();
            const d = spawn("node", [driver, m[1]!], { stdio: ["ignore", "pipe", derr.fd] });
            closeSync(derr.fd);
            d.stdout.on("data", (c: Buffer) => (driverStdout += c.toString("utf8")));
            d.on("close", (code) => {
              const stderr = derr.take();
              if (!isNodeCrash(code, stderr)) {
                res(code);
                return;
              }
              // The server waits for a peer that is gone: end it now.
              driverCrashed = true;
              clearTimeout(timer);
              const why = new Error(`driver exited ${code}`);
              void endServerOfDriver(child, cmd === "node", () => errText, { exit: code, stderr }, why).then(reject);
            });
          });
        }
      }
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (driverCrashed) return;
      if (cmd === "node" && isNodeCrash(code, errText)) {
        reject(new NodeCrash(`node server program exited ${code}`));
        return;
      }
      if (signal) {
        reject(new Error(`server program died to ${signal}\nstderr:\n${errText}`));
        return;
      }
      if (driver !== null && !driverStarted) {
        reject(new Error(`server program exited without a PORT line\nstderr:\n${errText}`));
        return;
      }
      driverDone.then(
        (dcode) =>
          resolve({
            stdout: Buffer.concat(out).toString("utf8"),
            exitCode: code ?? 0,
            driverStdout,
            driverExit: dcode,
          }),
        reject,
      );
    });
  });
}

/** A lane whose Node driver (or Node server) fast-failed is run again; see node-crash.ts. */
function runLane(cmd: string, args: string[], driver: string | null): Promise<Lane> {
  return rerunLane(`lane ${driver ?? args[0] ?? cmd}`, () => runLaneOnce(cmd, args, driver));
}

/* THE ORACLE IS SAMPLED, NOT TRUSTED ONCE.
 *
 * This file used to take ONE Node run as the truth. On 2026-10-21 (classj's
 * Windows job 118990191010) that one run was Node itself dying with exit
 * 3221226505 (0xC0000409) and empty stdout, so net-close-order-tick-between
 * read "0/15 runs matched Node" while all 15 compiled runs printed the order
 * the fixture documents -- and the same case matched 15/15 on three other
 * Windows runs (39524914232, 39533627417, 39535065116). The curry run's
 * http-proxy-pipe failure was likewise a 60 s "server program timed out" in a
 * lane the harness does not name, not an ordering. A crashed or hung ORACLE
 * run is not an answer, so it is not used as one.
 *
 * Only Node is re-sampled; the compiled lane is never retried and must still
 * match a CLEAN Node answer on every one of its REPEATS runs. Three clean
 * samples must agree (a Node that answers two different things is not an
 * oracle, and that fails loudly), out of at most MAX_ORACLE_RUNS attempts
 * (a Node that cannot produce three clean runs fails loudly too). ARMING
 * ONLY: SCRIPTC_ORACLE_FAULT=n makes the first n oracle attempts report the
 * observed crash, to show both arms. */
const CLEAN_ORACLE_RUNS = 3;
const MAX_ORACLE_RUNS = 8;
const ORACLE_FAULT = Number(process.env["SCRIPTC_ORACLE_FAULT"] ?? "0");

async function oracleAnswer(entry: string, driver: string | null): Promise<string> {
  const clean = new Map<string, number>();
  const unclean: string[] = [];
  let cleanN = 0;
  for (let i = 0; i < MAX_ORACLE_RUNS && cleanN < CLEAN_ORACLE_RUNS; i++) {
    let lane: Lane;
    try {
      lane = await runLane("node", [entry], driver);
    } catch (e) {
      unclean.push(String((e as Error).message).split("\n")[0]!);
      continue;
    }
    if (i < ORACLE_FAULT) lane = { ...lane, stdout: "", exitCode: 3221226505 };
    if (lane.exitCode !== 0 || (driver !== null && lane.driverExit !== 0)) {
      unclean.push(JSON.stringify(lane));
      continue;
    }
    const k = JSON.stringify(lane);
    clean.set(k, (clean.get(k) ?? 0) + 1);
    cleanN++;
  }
  if (cleanN < CLEAN_ORACLE_RUNS) {
    expect.unreachable(
      `${entry}: the Node oracle gave only ${cleanN}/${CLEAN_ORACLE_RUNS} clean runs in ${MAX_ORACLE_RUNS} attempts; unclean:\n  ${unclean.join("\n  ")}`,
    );
  }
  if (clean.size !== 1) {
    expect.unreachable(
      `${entry}: the Node oracle is not deterministic:\n  ${[...clean.entries()].map(([k, n]) => `${n}x ${k}`).join("\n  ")}`,
    );
  }
  return [...clean.keys()][0]!;
}

async function build(entry: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(entry).update(readFileSync(entry));
  /* The suite name is IN THE KEY, and it has to be. server.test.ts builds
   * the same fixtures from the same absolute paths, and its key is
   * `entry + bytes + (sanitize ? "san" : "plain")` -- which in the default
   * flavor is byte-for-byte this one. Two vitest workers therefore shared
   * one `server-<key>` directory: each compile() relinked `program.exe`
   * while the other lane might be executing it, and both spawned a binary
   * of the SAME BASENAME, so fs fixtures deriving their scratch path from
   * tail(process.argv[1]) collided as well. That is the failure
   * llvm-differential-suite.ts already names and keys around after CI run
   * 29965245855. server.test.ts globs every fixture under
   * tests/fixtures/server/cases (79 of them) and this file names 12, so
   * ALL TWELVE of this file's cases collided. It showed up as
   * net-close-order-drain failing with valid-but-reordered output --
   * "14/15 runs matched Node", alternating which suite lost the race --
   * which read as a load flake and was not: given the interleaving it is
   * deterministic. (upgrade-read-fairness fails the same way under load
   * and is NOT this: it is only in server.test.ts's glob, so it never had
   * a second writer.)
   *
   * The basename is disjoint for the second half of that reason -- a
   * unique key alone still leaves two `program.exe` processes racing over
   * a scratch path derived from the name. */
  const key = hash.update("plain").update("shutdown-close-order").digest("hex").slice(0, 16);
  const outDir = holdScratch(cacheDir, `shutdown-${key}`);
  const result = await compile(entry, {
    outPath: join(outDir, exeName("shutdown-program")),
    outDir,
    sanitize: false,
    // Pinned to the C lane for the same reason server.test.ts pins it: a
    // moving default backend would turn a rate into a lane change.
    backend: "c",
  });
  if (!result.ok) {
    throw new Error(
      "fixture failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  return result.binaryPath;
}

const cases = [
  // The one that carried the defect as a RATE.
  "http-proxy-pipe",
  // The same program with the coincidence pinned, so it carried the defect
  // on every run instead of some of them.
  "http-proxy-close-order",
  // The one that carries it deterministically; repeated here too, so a
  // future defect that makes IT intermittent is caught by the same net.
  "net-close-order-drained",
  // The non-regression control: close-request order among servers that
  // were all drained already.
  "net-close-order-request",
  // The socket-vs-server queue: two busy servers drained in one turn with
  // a drained one between them, and the three cases that pin the close
  // PHASE itself -- that it comes last, that it is LIFO, and that a socket
  // destroyed inside its own event closes an iteration ahead.
  "net-close-order-two-busy",
  "net-close-order-many",
  "net-close-order-phase",
  "net-close-order-self",
  // The guard on the other side: a server closed while a client socket is
  // still draining, where the socket's 'close' comes FIRST because it
  // belonged to an earlier loop iteration.
  "net-close-order-drain",
  "net-close-order-last-conn",
  // Both queues at once: a tick between two close callbacks, and a second
  // server draining in the poll phase of the iteration between them.
  "net-close-order-tick-between",
  // The same program with the resume() taken back OUT: it hung on both
  // sides until a consumer-less socket started noticing its peer's FIN,
  // and it is the case that proves the FIN lands in the right loop
  // iteration rather than merely eventually.
  "net-read-arm-tick-between",
];

describe(`shutdown close order (${REPEATS} runs per case)`, () => {
  test.for(cases)(
    "%s",
    async (name) => {
      const entry = join(fixturesRoot, name, "main.ts");
      const driverPath = join(fixturesRoot, name, "driver.mjs");
      const driver = existsSync(driverPath) ? driverPath : null;
      const binary = await build(entry);

      const want = await oracleAnswer(entry, driver);

      const bound = RATE_BOUNDED.get(name);
      const runs = bound?.repeats ?? REPEATS;
      const budget = bound?.budget ?? 0;

      const buckets = new Map<string, number>();
      for (let i = 0; i < runs; i++) {
        const got = await runLane(binary, [], driver);
        let k = JSON.stringify(got);
        if (FAULT_RATE > 0 && Math.random() < FAULT_RATE) k = k + "/INJECTED";
        buckets.set(k, (buckets.get(k) ?? 0) + 1);
      }
      const matched = buckets.get(want) ?? 0;
      const missed = runs - matched;
      const others = [...buckets.entries()].filter(([k]) => k !== want);

      /* ALWAYS, green or red. A bound nobody can read is an alarm, not an
       * instrument: under the old code a green run said only "missed <= 8",
       * which cannot tell a rate of 0 from a rate of 8/90 -- the difference
       * between "the defect is gone" and "one run from red". The gate keeps
       * each shard's stdout verbatim in <tag>.log, so this is the series,
       * and it is the only way a future fix to the OPEN defect above can be
       * told apart from a lucky run.
       *
       * A raw stdout write and NOT console.log, on purpose: vitest's default
       * reporter prefixes intercepted console output with ANSI reset bytes
       * ON THE SAME LINE, so `^SHUTDOWN-RATE` would never match in the very
       * log this exists for (measured, not assumed). The leading newline
       * keeps the marker at column 0 whatever precedes it.
       *
       * fault= rides along because an ARMING run produces real-looking
       * numbers from an injected population, and a series that cannot tell
       * those apart is worse than no series. EVERY case emits, not just the
       * rate-bounded ones: a future entry in RATE_BOUNDED is then
       * instrumented by existing, not by someone remembering to add it. */
      process.stdout.write(
        `\nSHUTDOWN-RATE case=${name} missed=${missed} runs=${runs} ` +
          `budget=${budget} others=${others.length} fault=${FAULT_RATE}\n`,
      );

      if (missed > budget) {
        // The failure message carries the RATE and every distinct wrong
        // answer, because "it failed once" is the least useful thing a
        // rate defect can tell you.
        const detail = others
          .map(([k, n]) => `  ${n}/${runs} ${k}`)
          .join("\n");
        const how = budget > 0
          ? `${missed}/${runs} runs diverged, budget ${budget} (a RATE BOUND, not perfection -- see the header)`
          : `${matched}/${runs} runs matched Node`;
        expect.unreachable(
          `${name}: ${how}.\nNode:\n  ${want}\nothers:\n${detail}`,
        );
      }
      expect(missed).toBeLessThanOrEqual(budget);
    },
    240_000,
  );
});
