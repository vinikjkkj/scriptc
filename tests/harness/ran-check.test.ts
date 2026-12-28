import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
const reporter = join(import.meta.dirname, "ran-check.ts");
const work = mkdtempSync(join(tmpdir(), "scriptc-ran-check-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function run(tag: string, files: Record<string, string>, given: string[]): { status: number | null; out: string } {
  const dir = mkdtempSync(join(work, `${tag}-`));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body, "utf8");
  writeFileSync(join(dir, "vitest.config.mjs"), "export default { test: { globals: true } };\n", "utf8");
  const r = spawnSync(process.execPath, [vitest, "run", "--root", dir, `--reporter=${reporter}`], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, SCRIPTC_RAN_EXPECT: given.join(",") },
    timeout: 120_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const passing = `test("passes", () => {});\n`;

describe("what ran is what was given", () => {
  test("a clean run, a failing test included, ran everything", () => {
    const r = run("clean", { "a.test.js": passing, "b.test.js": `test("fails", () => { throw new Error("no"); });\n` }, ["a.test.js", "b.test.js"]);
    expect(r.out).toContain("shard-ran: given=2 ran=2 tests=2");
    expect(r.out).not.toContain("NOT RUN");
  }, 180_000);

  test("PLANTED: a file that throws at import is named and the run is red", () => {
    const r = run("import", { "a.test.js": passing, "b.test.js": `throw new Error("planted");\n` }, ["a.test.js", "b.test.js"]);
    expect(r.out).toContain("shard-ran: NOT RUN b.test.js");
    expect(r.status).not.toBe(0);
  }, 180_000);

  // A worker that dies takes vitest's main process down before any reporter is told (ERR_IPC_CHANNEL_CLOSED), so there is nothing to name:
  // what has to hold is that such a run is never green and never claims its files ran.
  test("PLANTED: a worker that dies turns the run red", () => {
    const r = run("dies", { "a.test.js": passing, "b.test.js": `test("dies", () => { process.kill(process.pid, "SIGKILL"); });\n` }, ["a.test.js", "b.test.js"]);
    expect(r.status).not.toBe(0);
    expect(r.out).not.toContain("shard-ran: given=2 ran=2");
  }, 180_000);

  test("PLANTED: a given file that no worker ever saw is named", () => {
    const r = run("absent", { "a.test.js": passing }, ["a.test.js", "gone.test.js"]);
    expect(r.out).toContain("shard-ran: NOT RUN gone.test.js");
    expect(r.status).not.toBe(0);
  }, 180_000);
});
