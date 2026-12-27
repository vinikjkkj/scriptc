/* A resolver's whole answer is dialled, however long. The answer is made by a
 * library preloaded in front of getaddrinfo, which Node's libuv calls too, so
 * the same program under Node is the oracle. */
import { mkdtempSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const fixtures = join(import.meta.dirname, "../fixtures/net-resolver");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

for (const backend of ["c", "llvm"] as const) {
  test.skipIf(process.platform !== "linux")(`a lookup answering twenty addresses is dialled whole (${backend})`, async () => {
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-many-addresses-"));
    const shim = join(outDir, "resolver.so");
    await execFileAsync("cc", ["-shared", "-fPIC", "-O1", "-o", shim, join(fixtures, "many-addresses.c"), "-ldl"]);
    const env = { ...process.env, LD_PRELOAD: shim, ASAN_OPTIONS: `${process.env["ASAN_OPTIONS"] ?? ""}:verify_asan_link_order=0` };
    const program = join(fixtures, "many-addresses.ts");
    const { stdout: oracle } = await execFileAsync(process.execPath, [program], { env });
    expect(oracle).toContain("twentieth data plain");
    expect(oracle).toContain("eighteen refused error AggregateError 18");
    const result = await compile(program, { outPath: join(outDir, "program"), outDir, sanitize, backend });
    expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
    if (!result.ok) return;
    const { stdout } = await execFileAsync(result.binaryPath, [], { env, timeout: 60_000 });
    expect(stdout).toBe(oracle);
  }, 300_000);
}
