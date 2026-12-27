/** Which narrowed copies take the view grant (frontend/lowering/view-read-only.ts): none for a copy that is only read by member,
 * every one for a copy something can look at. The output of the same program is row 27833. */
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
  console.log([...new Set(lines.filter((l) => l.startsWith("[ir]")))].join("\n"));
  expect(verdict("id,name"), lines.join("\n")).toEqual(["read-only"]);
  for (const looked of ["id,a", "id,b", "id,c", "id,d", "id,e", "id,f", "id,g"]) expect(verdict(looked), `${looked}\n${lines.join("\n")}`).toEqual(["grant"]);
}, 600_000);

test("a copy read at the top grants nothing for itself and everything for what is narrowed inside it", async () => {
  const { lines, verdict } = await verdicts("27834-a-narrowed-record-read-at-the-top-keeps-its-nested-objects.ts");
  expect(verdict("id,inner,list"), lines.join("\n")).toEqual(["read-only"]);
  expect(verdict("p")).toEqual(["grant"]);
  expect(verdict("r")).toEqual(["grant"]);
}, 600_000);
