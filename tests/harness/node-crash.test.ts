/* Both sides of node-crash.ts: a Node process that fast-fails is run again, a
 * compiled program that exits with the same code is not. The note is replaced
 * everywhere here, so that no line of this file is counted as a real rerun. */
import { spawn } from "node:child_process";
import { describe, expect, test } from "vitest";
import {
  endServerOfDriver,
  isNodeCrash,
  MAX_NODE_CRASH_RERUNS,
  NODE_FAST_FAIL,
  NodeCrash,
  nodeStdout,
  rerunLane,
  rerunNodeCrash,
} from "./node-crash.js";

/** A real process that leaves with the fast-fail code (Windows keeps all 32
 * bits of it; elsewhere an exit status has 8, so these run on Windows). */
function exitWithFastFail(stderr = ""): Promise<{ exitCode: number | null; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ["-e", `process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${NODE_FAST_FAIL}`], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let text = "";
    child.stderr.on("data", (c: Buffer) => (text += c.toString("utf8")));
    child.on("close", (exitCode) => done({ exitCode, stderr: text }));
  });
}

const windows = process.platform === "win32";

describe("node-crash reruns", () => {
  test("only Windows, only that code, only with nothing but harness lines on stderr", () => {
    expect(isNodeCrash(NODE_FAST_FAIL, "", "win32")).toBe(true);
    expect(isNodeCrash(NODE_FAST_FAIL, "PORT 5000\n[driver-trace +1ms pid 1] driver start\n", "win32")).toBe(true);
    expect(isNodeCrash(NODE_FAST_FAIL, "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)\n", "win32")).toBe(false);
    const warned = "(node:3668) MaxListenersExceededWarning: Possible EventEmitter memory leak detected.\r\n(Use `node --trace-warnings ...` to show where the warning was created)\r\n";
    expect(isNodeCrash(NODE_FAST_FAIL, warned, "win32")).toBe(true);
    expect(isNodeCrash(NODE_FAST_FAIL, `${warned}Assertion failed: planted\n`, "win32")).toBe(false);
    /* what a .ts oracle outside a "type": "module" package writes, as the tls-batch client did when it crashed */
    const typeless =
      "(node:9188) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type of file:///D:/a/x/client.ts is not specified and it doesn't parse as CommonJS.\r\n" +
      "Reparsing as ES module because module syntax was detected. This incurs a performance overhead.\r\n" +
      'To eliminate this warning, add "type": "module" to D:\\a\\x\\package.json.\r\n' +
      "(Use `node --trace-warnings ...` to show where the warning was created)\r\n";
    expect(isNodeCrash(NODE_FAST_FAIL, typeless, "win32")).toBe(true);
    expect(isNodeCrash(NODE_FAST_FAIL, "", "linux")).toBe(false);
    expect(isNodeCrash(1, "", "win32")).toBe(false);
    expect(isNodeCrash("SIGKILL", "", "win32")).toBe(false);
  });

  test.runIf(windows)("a fake driver that fast-fails is rerun, at most twice", async () => {
    const notes: number[] = [];
    let runs = 0;
    const last = await rerunNodeCrash(
      "fake driver",
      () => (runs++, exitWithFastFail()),
      (r) => isNodeCrash(r.exitCode, r.stderr),
      (_, attempt) => notes.push(attempt),
    );
    expect(last.exitCode).toBe(NODE_FAST_FAIL);
    expect(runs).toBe(1 + MAX_NODE_CRASH_RERUNS);
    expect(notes).toEqual([1, 2]);
  });

  test.runIf(windows)("a fake compiled program that exits with that code is not rerun and keeps its failure", async () => {
    const server = spawn(process.execPath, ["-e", `process.exitCode = ${NODE_FAST_FAIL}`], { stdio: "ignore" });
    await new Promise((res) => server.once("exit", res));
    const why = new Error("our program exited with the fast-fail code");
    const notes: number[] = [];
    let runs = 0;
    await expect(
      rerunLane(
        "fake compiled program",
        async () => {
          runs++;
          throw await endServerOfDriver(server, false, () => "", { exit: NODE_FAST_FAIL, stderr: "" }, why);
        },
        (_, attempt) => notes.push(attempt),
      ),
    ).rejects.toBe(why);
    expect(runs).toBe(1);
    expect(notes).toEqual([]);
  });

  test("a compiled server left waiting by a fast-failed driver is ended and the lane runs again", async () => {
    const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const why = new Error("driver exited");
    const e = await endServerOfDriver(server, false, () => "", { exit: NODE_FAST_FAIL, stderr: "" }, why, "win32");
    expect(e).toBeInstanceOf(NodeCrash);
  });

  test("an oracle that crashes once and then answers is taken at its second answer", async () => {
    const answers = [{ exitCode: NODE_FAST_FAIL, stderr: "" }, { exitCode: 0, stderr: "" }];
    const notes: number[] = [];
    const last = await rerunNodeCrash(
      "oracle",
      () => Promise.resolve(answers.shift()!),
      (r) => isNodeCrash(r.exitCode, r.stderr, "win32"),
      (_, attempt) => notes.push(attempt),
    );
    expect(last.exitCode).toBe(0);
    expect(notes).toEqual([1]);
  });

  test("a third crash fails the lane with the crash", async () => {
    let runs = 0;
    await expect(
      rerunLane(
        "lane",
        () => (runs++, Promise.reject(new NodeCrash("driver exited"))),
        () => {},
      ),
    ).rejects.toBeInstanceOf(NodeCrash);
    expect(runs).toBe(1 + MAX_NODE_CRASH_RERUNS);
  });

  test.runIf(windows)("nodeStdout reruns a Node that fast-fails, and no other failure", async () => {
    const notes: number[] = [];
    const note = (_: string, attempt: number): void => void notes.push(attempt);
    await expect(nodeStdout(["-e", `process.exitCode = ${NODE_FAST_FAIL}`], {}, note)).rejects.toThrow(String(NODE_FAST_FAIL));
    expect(notes).toEqual([1, 2]);
    await expect(nodeStdout(["-e", "process.exitCode = 1"], {}, note)).rejects.toThrow("exited 1");
    await expect(nodeStdout(["-e", `console.error("Assertion failed: planted"); process.exitCode = ${NODE_FAST_FAIL}`], {}, note)).rejects.toThrow("planted");
    expect(notes).toEqual([1, 2]);
    expect(await nodeStdout(["-e", "process.stdout.write('ok')"], {}, note)).toBe("ok");
  });
});
