import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ccCompile, expectCasesPassed, exeSuffix } from "./cc.js";
import { beforeAll, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_recsrc" + exeSuffix);

const UNITS = [
  join(testDir, "test_recsrc.c"),
  join(testDir, "../src/scr_weak.c"),
  join(testDir, "../src/scr_bytes.c"),
  join(testDir, "../src/scr_string.c"),
  join(testDir, "../src/scr_number.c"),
  join(testDir, "../src/scr_cycle.c"),
  join(testDir, "../src/scr_map.c"),
  join(testDir, "../src/scr_union.c"),
  join(testDir, "../src/scr_array.c"),
  join(testDir, "../src/scr_closure.c"),
  join(testDir, "../src/scr_object.c"),
  join(testDir, "../src/scr_error.c"),
  join(testDir, "../src/scr_exception.c"),
  join(testDir, "../src/scr_json.c"),
];

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await ccCompile([
    "-DSCR_RC_AUDIT", "-o", bin, "-std=c11", "-O1", "-Wall", "-Wextra", "-fsanitize=address",
    ...UNITS,
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
});

test("view registry: removals never lose an entry, churn never grows the table", async () => {
  const { stderr } = await execFileAsync(bin, []);
  expectCasesPassed(stderr);
});
