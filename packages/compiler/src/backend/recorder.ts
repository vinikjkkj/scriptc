/* The recorder of `scriptc build --pgo-run` (packages/runtime/tools/scr_record.c): built on the spot with the C compiler the build uses,
 * and asked whether this machine lets it trace a child. A refusal is an answer, not an error: the caller uses the instrumented build. */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveCc, runtimeSrcDir, targetPlatform } from "./cc.js";

const run = promisify(execFile);

export type Recorder = { path: string } | { refusal: string };

export async function buildRecorder(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<Recorder> {
  const driver = resolveCc(env);
  // SCRIPTC_PGO_PLANT=arch: the tests' stand-in for a machine the recorder has no code for
  if (env["SCRIPTC_PGO_PLANT"] === "arch" || process.arch !== "x64") return { refusal: `it covers x86-64 only, not this architecture` };
  if (process.platform !== "linux" || driver.target !== null || targetPlatform(driver) !== "linux") return { refusal: "it covers native Linux builds only" };
  const path = join(dir, "scr_record");
  const plant = env["SCRIPTC_PGO_PLANT"] === "ptrace" || env["SCRIPTC_PGO_PLANT"] === "midway" ? { SCR_RECORD_PLANT: env["SCRIPTC_PGO_PLANT"] } : {};
  try {
    await run(driver.argv[0]!, [...driver.argv.slice(1), "-O1", "-o", path, join(runtimeSrcDir(), "..", "tools", "scr_record.c")], { env });
  } catch (e) {
    return { refusal: `it did not compile: ${firstLine(e)}` };
  }
  try {
    await run(path, ["--probe"], { env: { ...env, ...plant }, timeout: 30_000 });
  } catch (e) {
    return { refusal: firstLine(e) };
  }
  return { path };
}

function firstLine(e: unknown): string {
  const { stderr, message } = e as { stderr?: string; message?: string };
  return (stderr?.trim() || message || String(e)).split("\n")[0]!;
}
