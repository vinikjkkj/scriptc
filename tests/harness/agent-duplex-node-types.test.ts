/* An Agent subclass whose connect() answers `Duplex | http.Agent`, or a promise of either (agent-base's declaration):
 * under @types/node a net.Socket is a Duplex, so the slot has to hold a runtime socket and a stream instance alike, each
 * by identity. */
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const execFileAsync = promisify(execFile);
const entry = join(import.meta.dirname, "../fixtures/node-types/agent-duplex.ts");

for (const backend of ["c", "llvm"] as const) {
  test(`node-types: a Duplex answered by an agent keeps its identity on --backend ${backend}`, async () => {
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-agent-duplex-"));
    const result = await compile(entry, {
      outPath: join(outDir, exeName("agent-duplex")),
      outDir,
      backend,
      sanitize: process.env["SCRIPTC_SAN"] === "1",
    });
    expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
    if (!result.ok) return;
    const { stdout } = await execFileAsync(result.binaryPath);
    expect(stdout).toBe((await execFileAsync(process.execPath, [entry])).stdout);
  });
}
