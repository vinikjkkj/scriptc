/* A dead ring that owns a large Buffer must come back even while the cycle collector waits longer after passes that free nothing: new Buffer
 * storage counts as heap growth, so the peak stays near what it was (tests/fixtures/cycle-dead-rings/main.ts, resident size under 300 MB).
 *
 * This runs plain only, not as a corpus row: under --sanitize the resident size says nothing, because AddressSanitizer keeps freed blocks in a
 * quarantine of 256 MB by default. Linux only: the resident size is read from /proc/self/status.
 *
 * POSITIVE CONTROL: the same program with -DSCR_CYC_BYTES_FORCE=0x7fffffffu (Buffer storage never forces a pass) must grow past the bound. */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

async function run(tag: string, backend: "c" | "llvm", cflags: string | undefined): Promise<string> {
  const dir = join(cacheDir, `cycle-dead-rings-${tag}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const src = join(dir, "main.ts");
  await writeFile(src, await readFile(join(repoRoot, "tests/fixtures/cycle-dead-rings/main.ts"), "utf8"));
  const prev = process.env["SCRIPTC_PROF_CFLAGS"];
  if (cflags === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
  else process.env["SCRIPTC_PROF_CFLAGS"] = cflags;
  try {
    const result = await compile(src, { outPath: join(dir, exeName("program")), outDir: dir, backend });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const r = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prev;
  }
}

describe.skipIf(process.platform !== "linux")("dead rings that own large buffers", () => {
  test.each(["c", "llvm"] as const)("stay under the resident bound (%s)", async (backend) => {
    expect(await run(backend, backend, undefined)).toMatch(/^\d+\n600 bounded\n20000 flat\n$/);
  }, 480_000);

  test("grow past it when new Buffer storage never forces a pass", async () => {
    expect(await run("planted", "c", "-DSCR_CYC_BYTES_FORCE=0x7fffffffu")).toMatch(/\n600 grew \d+\n/);
  }, 480_000);
});
