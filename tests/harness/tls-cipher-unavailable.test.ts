/* CIPHER LISTS NODE ACCEPTS AND THIS RUNTIME REFUSES -- a documented divergence.
 *
 * mbedTLS has no NULL-encryption, anonymous, SRP or Suite B suites. A list that selects only such suites builds a
 * context under OpenSSL; here createSecureContext throws, so that a connection never offers suites the program did not
 * ask for. A suite asked for by name is named in the error; a list that selects them by class keeps the code a program
 * already tests for. These lists used to sit in corpus 13300 and 13301, when the option was validated and ignored.
 *
 * Both sides are pinned: if Node stops accepting one of these, or the runtime starts to, the test says so.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { nodeStdout } from "./node-crash.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const BY_CLASS = [
  "eNULL", "aNULL", "ADH", "SRP", "AECDH", "COMPLEMENTOFALL", "SUITEB128", "SUITEB192", "SUITEB128ONLY", "!ALL:ECDHE",
];
const BY_NAME = ["NULL-SHA"];

const PROGRAM = [
  "import * as tls from 'node:tls';",
  `for (const ciphers of ${JSON.stringify([...BY_CLASS, ...BY_NAME])}) {`,
  "  try {",
  "    tls.createSecureContext({ ciphers });",
  "    console.log(ciphers, 'ok');",
  "  } catch (e) {",
  "    const err = e as Error & { code?: string };",
  "    console.log(ciphers, err.code, err.message);",
  "  }",
  "}",
  "",
].join("\n");

const REFUSED = [
  ...BY_CLASS.map((c) => `${c} ERR_SSL_NO_CIPHER_MATCH tls: none of the cipher suites the list selects is available in this runtime`),
  ...BY_NAME.map((c) => `${c} undefined tls: the cipher suite ${c} is not available in this runtime`),
];

const lines = (s: string): string[] => s.split("\n").map((l) => l.replace("\r", "")).filter((l) => l.length > 0);

function writeProgram(): { dir: string; entry: string } {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-tls-ciphers-"));
  const entry = join(dir, "ciphers.ts");
  writeFileSync(entry, PROGRAM);
  return { dir, entry };
}

test("Node accepts each of these lists", async () => {
  const { entry } = writeProgram();
  const stdout = await nodeStdout([entry]);
  expect(lines(stdout)).toEqual([...BY_CLASS, ...BY_NAME].map((c) => `${c} ok`));
});

test.each(["c", "llvm"] as const)("the %s backend refuses each of them aloud", async (backend) => {
  const { dir, entry } = writeProgram();
  const result = await compile(entry, { outPath: join(dir, exeName("ciphers")), outDir: dir, sanitize, backend });
  expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
  if (!result.ok) return;
  const { stdout } = await execFileAsync(result.binaryPath);
  expect(lines(stdout)).toEqual(REFUSED);
});
