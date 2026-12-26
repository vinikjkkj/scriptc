/* The small-number boxes are shared by the whole program. The RC audit build checks at exit that each still holds its
 * value; -DSCR_SMALLINT_PLANT writes one of them, and the check must report it. */
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const PROGRAM = `const a: unknown = JSON.parse("[7, 3]");
console.log((a as number[])[1]);
`;

async function run(backend: "c" | "llvm", flags: string): Promise<{ status: number | null; stderr: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-smallint-"));
  await writeFile(join(dir, "main.ts"), PROGRAM);
  const prevAudit = process.env["SCRIPTC_RC_AUDIT"];
  const prevFlags = process.env["SCRIPTC_PROF_CFLAGS"];
  process.env["SCRIPTC_RC_AUDIT"] = "1";
  process.env["SCRIPTC_PROF_CFLAGS"] = flags;
  try {
    const built = await compile(join(dir, "main.ts"), { outPath: join(dir, exeName("program")), outDir: dir, backend });
    expect(built.ok, (built.diagnostics ?? []).map((d) => d.message).join("\n")).toBe(true);
    const r = spawnSync(built.binaryPath!, [], { encoding: "utf8", timeout: 60_000 });
    return { status: r.status, stderr: r.stderr };
  } finally {
    if (prevAudit === undefined) delete process.env["SCRIPTC_RC_AUDIT"];
    else process.env["SCRIPTC_RC_AUDIT"] = prevAudit;
    if (prevFlags === undefined) delete process.env["SCRIPTC_PROF_CFLAGS"];
    else process.env["SCRIPTC_PROF_CFLAGS"] = prevFlags;
  }
}

describe.each(["c", "llvm"] as const)("the shared number box audit (%s)", (backend) => {
  test("passes a program that writes no box", async () => {
    const r = await run(backend, "");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  }, 600_000);

  test("reports a planted write", async () => {
    const r = await run(backend, "-DSCR_SMALLINT_PLANT");
    expect(r.stderr).toContain("the shared number box 7 was written (it holds 8)");
    expect(r.status).toBe(99);
  }, 600_000);
});
