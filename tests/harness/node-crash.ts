/* Node dying on Windows is not an answer about the program under test.
 *
 * A node.exe this harness spawns (the Node oracle, or the driver that talks to
 * a server fixture) sometimes exits 3221226505 (0xC0000409, fast-fail) with
 * nothing on stderr. It happens with no scriptc in the picture: 4 of 1,250
 * runs of the http-proxy-pipe driver against a NODE server died that way,
 * after the POST reply and before /quit (2026-12-26). Such a run is repeated,
 * at most MAX_NODE_CRASH_RERUNS times, and every repeat is one line starting
 * with NODE_CRASH_MARK, in the log and in the job's summary.
 *
 * NEVER for a compiled binary: a scriptc program that exits with that code is
 * a defect of ours. Callers pass only Node runs here. */
import { execFile, type ChildProcess, type ExecFileOptions } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

export const NODE_FAST_FAIL = 3221226505;
export const MAX_NODE_CRASH_RERUNS = 2;
export const NODE_CRASH_MARK = "node-crash-rerun:";

/** Lines a healthy Node writes on stderr under this harness: a server
 * fixture's PORT line, the driver preload's socket trace, and Node's own
 * process warnings (a row that adds an eleventh listener gets one, and a
 * crash after it was not rerun). Anything else (an assertion, a V8 FATAL, a
 * stack) is a message, and the run stands. */
const HARNESS_LINE = /^(PORT \d+|\[driver-trace .*|\(node:\d+\) (\[\w+\] )?\w*Warning: .*|Reparsing as ES module because .*|To eliminate this warning, add "type": "module" to .*|\(Use `node(\.exe)? --trace-[a-z-]+ \.\.\.` to show where the warning was created\))?\r?$/;

export function isNodeCrash(
  exit: number | string | null,
  stderr: string | Buffer,
  platform: string = process.platform,
): boolean {
  return (
    platform === "win32" &&
    exit === NODE_FAST_FAIL &&
    stderr.toString().split("\n").every((line) => HARNESS_LINE.test(line))
  );
}

/** Prints the line a grep counts, and adds it to the step summary with the
 * number of reruns that step has had so far. */
export function noteNodeCrash(what: string, attempt: number): void {
  const line = `${NODE_CRASH_MARK} ${what} exit ${NODE_FAST_FAIL}, rerun ${attempt}/${MAX_NODE_CRASH_RERUNS}`;
  console.log(line);
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary === undefined || summary === "") return;
  let before = 0;
  try {
    before = readFileSync(summary, "utf8").split(NODE_CRASH_MARK).length - 1;
  } catch {
    // first writer of this step
  }
  appendFileSync(summary, `- ${line} (node crash reruns in this step: ${before + 1})\n`);
}

export type NodeCrashNote = (what: string, attempt: number) => void;

/** Runs a Node process again while `crashed` says it fast-failed. The last
 * answer is returned as it is, so a third crash fails the case as before. */
export async function rerunNodeCrash<T>(
  what: string,
  run: () => Promise<T>,
  crashed: (result: T) => boolean,
  note: NodeCrashNote = noteNodeCrash,
): Promise<T> {
  let result = await run();
  for (let attempt = 1; attempt <= MAX_NODE_CRASH_RERUNS && crashed(result); attempt++) {
    note(what, attempt);
    result = await run();
  }
  return result;
}

/** The stdout of `node ...args`, run again while Node fast-fails. It starts Node and nothing else, so a test can use
 * it for its oracle without a way to rerun a compiled binary by mistake. Any other failure is thrown with what the
 * process printed. */
export async function nodeStdout(args: string[], options: ExecFileOptions = {}, note: NodeCrashNote = noteNodeCrash): Promise<string> {
  type Ran = { exit: number | string | null; stdout: string; stderr: string };
  const run = (): Promise<Ran> =>
    new Promise((done) => {
      execFile(process.execPath, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) =>
        done({ exit: error === null ? 0 : (error.code ?? error.signal ?? null), stdout: String(stdout), stderr: String(stderr) }));
    });
  const ran = await rerunNodeCrash(`node ${args.join(" ")}`, run, (r) => isNodeCrash(r.exit, r.stderr), note);
  if (ran.exit !== 0) throw new Error(`node ${args.join(" ")} exited ${String(ran.exit)}\n${ran.stdout}\n${ran.stderr}`);
  return ran.stdout;
}

/** A server lane that failed because a Node process in it fast-failed. */
export class NodeCrash extends Error {}

/** rerunNodeCrash for the server lanes, whose failure is a rejection. */
export async function rerunLane<T>(what: string, run: () => Promise<T>, note: NodeCrashNote = noteNodeCrash): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof NodeCrash) || attempt > MAX_NODE_CRASH_RERUNS) throw e;
      note(what, attempt);
    }
  }
}

/** Ends a server whose driver is gone and says which error the lane has:
 * NodeCrash when the driver fast-failed (or a NODE server did), else `why`.
 * A compiled server that had exited with that code itself keeps `why`. */
export async function endServerOfDriver(
  server: ChildProcess,
  serverIsNode: boolean,
  serverStderr: () => string,
  driver: { exit: number | string | null; stderr: string },
  why: Error,
  platform: string = process.platform,
): Promise<Error> {
  const exited =
    server.exitCode !== null || server.signalCode !== null
      ? Promise.resolve(server.exitCode)
      : new Promise<number | null>((res) => server.once("exit", (code) => res(code)));
  server.kill("SIGKILL");
  const serverExit = await exited;
  if (serverIsNode && isNodeCrash(serverExit, serverStderr(), platform)) return new NodeCrash(why.message);
  if (serverExit === NODE_FAST_FAIL) return why;
  return isNodeCrash(driver.exit, driver.stderr, platform) ? new NodeCrash(why.message) : why;
}
