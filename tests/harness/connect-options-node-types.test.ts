/* Node's net / tls connect-option types under REAL @types/node (the fallback declarations have no
 * net.TcpNetConnectOpts): they lower to the checked-dynamic object, on both backends. */
import { mkdtempSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { nodeStdout } from "./node-crash.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
/* POSIX spelling: renderAll reports forward-slash paths on every host. */
const nodeTypesDir = join(repoRoot, "tests/fixtures/node-types").split("\\").join("/");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

async function run(name: string, backend: "c" | "llvm"): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-connect-opts-"));
  const result = await compile(join(nodeTypesDir, `${name}.ts`), { outPath: join(outDir, exeName(name)), outDir, sanitize, backend });
  expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
  if (!result.ok) return "";
  return (await execFileAsync(result.binaryPath)).stdout;
}

for (const backend of ["c", "llvm"] as const) {
  test(`node-types: connect options keep every key and match Node (${backend})`, async () => {
    const oracle = await nodeStdout([join(nodeTypesDir, "connect-options.ts")]);
    expect(await run("connect-options", backend)).toBe(oracle);
  });

  test(`node-types: a typed read of a wrong connect option names it (${backend})`, async () => {
    const note = "(a net / tls connect option: Node does not check its declared type and goes on with the value)";
    expect(await run("connect-options-mismatch", backend)).toBe(
      `5:443 false\nexpected string | undefined at $.host, got number ${note}\nexpected number at $.port, got string ${note}\n`,
    );
  });
}
