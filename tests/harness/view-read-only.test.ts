/** Which narrowed copies take the view grant (frontend/lowering/view-read-only.ts): none for a copy that is only read by member,
 * every one for a copy something can look at. The output of the same program is row 27833. */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");

async function verdicts(row: string): Promise<{ lines: string[]; verdict: (members: string) => string[] }> {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "view-read-only");
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  process.env["SCRIPTC_VIEW_EDGE_WHY"] = "1";
  try {
    const result = await compile(join(repoRoot, "tests/corpus", row), { outPath: join(dir, exeName("row")), outDir: dir, backend: "c" });
    expect(result.ok, JSON.stringify(result)).toBe(true);
  } finally {
    delete process.env["SCRIPTC_VIEW_EDGE_WHY"];
    spy.mockRestore();
  }
  /* by the set of members: a shape lists them in its own order */
  const sorted = (members: string): string => members.split(",").sort().join();
  const verdict = (members: string): string[] => [...new Set(lines.filter((l) => l.startsWith("[viewedge] ") && sorted(l.split(" ")[3] ?? "") === sorted(members)).map((l) => l.split(" ")[1]!))];
  return { lines, verdict };
}

test("a copy that is only read takes no view grant, a copy that is looked at does", async () => {
  const { lines, verdict } = await verdicts("27833-a-narrowed-record-that-is-only-read-or-is-looked-at.ts");
  expect(verdict("id,name"), lines.join("\n")).toEqual(["read-only"]);
  for (const looked of ["id,a", "id,b", "id,c", "id,d", "id,e", "id,f", "id,g"]) expect(verdict(looked), `${looked}\n${lines.join("\n")}`).toEqual(["grant"]);
}, 600_000);

test("a copy read at the top grants nothing for itself and everything for what is narrowed inside it", async () => {
  const { lines, verdict } = await verdicts("27834-a-narrowed-record-read-at-the-top-keeps-its-nested-objects.ts");
  expect(verdict("id,inner,list"), lines.join("\n")).toEqual(["read-only"]);
  expect(verdict("p")).toEqual(["grant"]);
  expect(verdict("r")).toEqual(["grant"]);
}, 600_000);

test("every listed use is decided as listed", async () => {
  const { lines, verdict } = await verdicts("27835-every-use-of-a-narrowed-record.ts");
  const expected: [string, "read-only" | "grant"][] = [
    ["01", "read-only"],
    ["02", "read-only"],
    ["03", "read-only"],
    ["04", "read-only"],
    ["05", "read-only"],
    ["06", "read-only"],
    ["07", "read-only"],
    ["08", "read-only"],
    ["09", "grant"],
    ["10", "grant"],
    ["11", "grant"],
    ["12", "grant"],
    ["13", "grant"],
    ["14", "grant"],
    ["15", "grant"],
    ["16", "grant"],
    ["17", "grant"],
    ["18", "grant"],
    ["19", "grant"],
    ["20", "grant"],
    ["21", "grant"],
    ["22", "grant"],
    ["23", "grant"],
    ["24", "grant"],
  ];
  const got = expected.map(([n]) => `${n} ${verdict(`id,k${n}`).join()}`);
  expect(got, lines.join("\n")).toEqual(expected.map(([n, v]) => `${n} ${v}`));
}, 600_000);

/* A pair that shape unification merges has no copy at all, so the rows are run again with it off: there every narrowing copies and
 * only the view grant keeps the object. */
async function printed(row: string, env: Record<string, string>): Promise<{ node: string; own: string }> {
  const path = join(repoRoot, "tests/corpus", row);
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "view-read-only-copies");
  const out = join(dir, exeName("copies"));
  Object.assign(process.env, env);
  try {
    const result = await compile(path, { outPath: out, outDir: dir, backend: "c" });
    expect(result.ok, JSON.stringify(result)).toBe(true);
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
  const run = (cmd: string, args: string[]): string => spawnSync(cmd, args, { encoding: "utf8", timeout: 60_000 }).stdout.replace(/\r/g, "");
  return { node: run(process.execPath, [path]), own: run(out, []) };
}

test.each([
  "27833-a-narrowed-record-that-is-only-read-or-is-looked-at.ts",
  "27834-a-narrowed-record-read-at-the-top-keeps-its-nested-objects.ts",
  "27835-every-use-of-a-narrowed-record.ts",
])("%s prints what Node prints with every narrowing a copy", async (row) => {
  const { node, own } = await printed(row, { SCRIPTC_UNIFY: "0" });
  expect(node).toContain("x");
  expect(own).toBe(node);
}, 600_000);

/* The rows' own positive control: a proof told that every copy is only read must change what a program prints. */
test("the rows see a proof that answers read-only for everything", async () => {
  const { node, own } = await printed("27833-a-narrowed-record-that-is-only-read-or-is-looked-at.ts", { SCRIPTC_UNIFY: "0", SCRIPTC_VIEW_PROOF_BLIND: "1" });
  expect(node).toContain("x");
  expect(own).not.toBe(node);
}, 600_000);

/* The same control in the shipped configuration, on a pair unification refuses. */
test("with the shipped flags the object is kept by the grant alone", async () => {
  const row = "27836-a-narrowed-record-that-unification-leaves-a-copy.ts";
  const on = await printed(row, {});
  expect(on.node).toContain("prev");
  expect(on.own).toBe(on.node);
  const blind = await printed(row, { SCRIPTC_VIEW_PROOF_BLIND: "1" });
  expect(blind.own).not.toBe(blind.node);
}, 600_000);
