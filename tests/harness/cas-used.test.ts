import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const script = join(import.meta.dirname, "cas-used.mjs");
const work = mkdtempSync(join(tmpdir(), "scriptc-cas-used-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const HOUR = 3_600_000;
function plant(cas: string, name: string, age: number): string {
  const path = join(cas, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x");
  const at = new Date(Date.now() + age);
  utimesSync(path, at, at);
  return path;
}

function run(tag: string, files: Record<string, number>, mark = true, args: string[] = []): Record<string, boolean> {
  const cas = join(work, tag, "cas");
  const stamp = join(work, tag, "stamp");
  mkdirSync(cas, { recursive: true });
  if (mark) execFileSync(process.execPath, [script, "mark", stamp]);
  const paths = Object.entries(files).map(([name, age]) => [name, plant(cas, name, age)] as const);
  execFileSync(process.execPath, [script, "prune", cas, stamp, ...args]);
  return Object.fromEntries(paths.map(([name, path]) => [name, existsSync(path)]));
}

describe("the cache a CI run carries forward", () => {
  test("entries the run did not touch go; touched and new ones stay", () => {
    expect(run("used", { "bin/old": -HOUR, "bin/used": HOUR, "oracle/old.json": -HOUR, "early-build/k/stamp.json": HOUR, "obj/a/old.o": -HOUR, "obj/a/used.o": HOUR }))
      .toEqual({ "bin/old": false, "bin/used": true, "oracle/old.json": false, "early-build/k/stamp.json": true, "obj/a/old.o": false, "obj/a/used.o": true });
  });
  test("runtime objects stay when the run touched none", () => {
    expect(run("noobj", { "bin/old": -HOUR, "obj/a/old.o": -HOUR })).toEqual({ "bin/old": false, "obj/a/old.o": true });
  });
  test("a dropped directory goes even when the run used it", () => {
    expect(run("drop", { "bin/used": HOUR, "early-build/k/stamp.json": HOUR, "obj/a/used.o": HOUR, "oracle/used.json": HOUR }, true, ["--drop=bin,early-build"]))
      .toEqual({ "bin/used": false, "early-build/k/stamp.json": false, "obj/a/used.o": true, "oracle/used.json": true });
  });
  test("without a stamp nothing is removed", () => {
    expect(run("nomark", { "bin/old": -HOUR }, false)).toEqual({ "bin/old": true });
  });
});
