/* SCRIPTC_CALLREUSE=report (ir/call-reuse.ts): the analysis names the loop sites whose shape allows an earlier call result, and why the others miss.
 * The misses are the positive control of the qualifying ones: the same programs, one thing done with a result that the shape forbids. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");

/** The same shape over a typed array, and the same with one result leaving it. */
const typed = (leak: string): string => `
interface R { v: string }
function conv(x: string): R { return { v: x }; }
function run(src: string[]): void {
  const out: R[] = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]!);
  let seen = "";
  for (let i = 0; i < out.length; i++) seen += out[i]!.v;
  ${leak}
  console.log(seen);
}
run(["a", "a"]);
`;

async function report(row: string, source?: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-"));
  const entry = source === undefined ? join(corpus, `${row}.cjs`) : join(dir, `${row}.ts`);
  if (source !== undefined) writeFileSync(entry, source);
  const writes: string[] = [];
  const saved = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_CALLREUSE"] = "report";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  });
  try {
    const r = await compile(entry, { outPath: join(dir, exeName("m")), outDir: dir, backend: "c" });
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

const sites = (lines: string[], kind: "qualifies" | "miss"): string[] => lines.filter((l) => l.startsWith(`CALLREUSE ${kind} `) && /-> \S*conv/.test(l));

describe("call reuse report", () => {
  test.each(["28366-d-a-number-a-string-and-the-empty-string-are-three-keys", "28371-the-hinted-integer-shape-gives-the-same-values"])("report qualifies %s", async (row) => {
    const lines = await report(row);
    expect(sites(lines, "qualifies")).toHaveLength(1);
  });
  test("report qualifies a typed array and misses it once a result leaves", async () => {
    expect(sites(await report("typed", typed("")), "qualifies")).toHaveLength(1);
    const left = await report("typed-left", typed("const keep = [out[0]!]; console.log(keep.length);"));
    expect(sites(left, "qualifies")).toHaveLength(0);
    expect(sites(left, "miss")).toHaveLength(1);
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
