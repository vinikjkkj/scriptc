/* SCRIPTC_CALLREUSE=report (ir/call-reuse.ts): the analysis names the loop sites whose shape allows an earlier call result, and why the others miss.
 * The misses are the positive control of the qualifying ones: the same programs, one thing done with a result that the shape forbids. */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");

/** Where the last report() left its binary. */
let binary = "";

/** The reuse counters of the run of the last compiled row: a site that never hands out a result is a failure nobody sees in the output. */
function hits(): number {
  const r = spawnSync(binary, [], { env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" }, encoding: "utf8" });
  const m = /scriptc callreuse: find=\d+ hit=(\d+) /.exec(r.stderr);
  console.log(r.stderr);
  return m === null ? -1 : Number(m[1]);
}

async function report(row: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-"));
  const entry = join(corpus, `${row}.cjs`);
  const writes: string[] = [];
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_CALLREUSE"] = "report";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  });
  try {
    binary = join(dir, exeName("m"));
    const r = await compile(entry, { outPath: binary, outDir: dir, backend: "c" });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    spy.mockRestore();
    delete process.env["SCRIPTC_CALLREUSE"];
    if (saved === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = saved;
  }
  const lines = writes.join("").split("\n").filter((l) => l.startsWith("CALLREUSE "));
  console.log(`${row}\n${lines.join("\n")}`);
  return lines;
}

// a call through a function value has no name to show
const sites = (lines: string[], kind: "qualifies" | "miss"): string[] => lines.filter((l) => l.startsWith(`CALLREUSE ${kind} `) && /-> (\S*conv|\(not a direct call\))/.test(l));

describe("call reuse report", () => {
  test.each(["28366-d-a-number-a-string-and-the-empty-string-are-three-keys", "28371-the-hinted-integer-shape-gives-the-same-values"])("report qualifies %s", async (row) => {
    const lines = await report(row);
    expect(sites(lines, "qualifies")).toHaveLength(1);
  });
  test("report refuses a loop that jumps out to an outer label", async () => {
    const lines = await report("28373-every-way-out-of-a-loop-with-equal-calls");
    expect(sites(lines, "miss").filter((l) => l.includes("jumps out to the label"))).toHaveLength(1);
    expect(sites(lines, "qualifies")).toHaveLength(3); // break and continue, return, throw
  });
  // rows that guard something other than the key: each one's site, or the reason it has none, so that a wider rule cannot pass in silence
  test.each([
    ["28355-a-call-that-threw-is-called-again", "the loop also does libCall dyn.keySet"],
    ["28357-b-a-captured-variable-changes-between-equal-calls", "not a direct call"],
    ["28364-c-a-closure-in-a-result-keeps-its-own-counter", "an element leaves through a dynInvoke"],
    ["28374-a-loop-with-equal-calls-that-waits-between-them", "the loop also does"],
  ])("report finds no site in %s", async (row, why) => {
    const lines = await report(row);
    expect(sites(lines, "qualifies")).toHaveLength(0);
    expect(sites(lines, "miss")).toHaveLength(1);
    expect(sites(lines, "miss")[0]).toContain(why);
  });
  test.each([
    "28356-b-the-argument-object-changes-between-equal-calls",
    "28363-c-a-buffer-in-a-result-is-written-by-its-reader",
    "28367-d-strings-are-compared-by-content",
    "28375-an-array-in-a-result-is-written-by-its-reader",
    "28376-a-closure-that-counts-is-called-through-a-result",
    "28377-a-call-that-throws-inside-the-loop-body",
  ])("report has a site in %s", async (row) => {
    const lines = await report(row);
    expect(sites(lines, "qualifies")).toHaveLength(1);
  });
  // a program that only links the eval engine keeps its sites: the engine is judged when it runs
  test("report has a site in a program that links the engine without starting it", async () => {
    const lines = await report("28379-a-loop-with-equal-calls-beside-an-eval-that-never-runs");
    expect(sites(lines, "qualifies")).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("CALLREUSE summary sites=1 "))).toHaveLength(1);
  });
  test.each(["28366-d-a-number-a-string-and-the-empty-string-are-three-keys", "28371-the-hinted-integer-shape-gives-the-same-values", "28379-a-loop-with-equal-calls-beside-an-eval-that-never-runs", "28382-a-function-value-called-inside-a-repeated-call", "28383-a-method-held-by-a-result-is-the-one-read-at-the-time-of-the-call"])("report: the run of %s hands out earlier results", async (row) => {
    await report(row);
    expect(hits()).toBeGreaterThan(0);
  });
  test("report: a function made by each call is never handed out again", async () => {
    await report("28384-a-function-made-anew-by-each-call-stays-its-own");
    expect(hits()).toBe(0);
  });
  test("report keys an argument read by name on those values", async () => {
    const lines = await report("28371-the-hinted-integer-shape-gives-the-same-values");
    expect(sites(lines, "qualifies")[0]).toMatch(/key=\[value,fields\((columnType,flags|flags,columnType)\)\]/);
  });
  test.each(["28359-c-two-equal-calls-give-two-objects", "28360-c-a-write-to-one-result-does-not-reach-another", "28361-c-equal-results-are-two-members-of-a-set", "28362-c-a-callback-that-receives-a-result-writes-it"])("report misses %s", async (row) => {
    const lines = await report(row);
    expect(sites(lines, "qualifies")).toHaveLength(0);
    expect(sites(lines, "miss")).toHaveLength(1);
  });
});
