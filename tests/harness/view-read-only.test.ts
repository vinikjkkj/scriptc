/** Which narrowed copies take the view grant (frontend/lowering/view-read-only.ts): none for a copy that is only read by member,
 * every one for a copy something can look at. The output of the same program is row 27833. */
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");

test("a copy that is only read takes no view grant, a copy that is looked at does", async () => {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "view-read-only");
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  process.env["SCRIPTC_VIEW_EDGE_WHY"] = "1";
  try {
    const entry = join(repoRoot, "tests/corpus/27833-a-narrowed-record-that-is-only-read-or-is-looked-at.ts");
    const result = await compile(entry, { outPath: join(dir, exeName("row")), outDir: dir, backend: "c" });
    expect(result.ok, JSON.stringify(result)).toBe(true);
  } finally {
    delete process.env["SCRIPTC_VIEW_EDGE_WHY"];
    spy.mockRestore();
  }
  const verdict = (members: string): string[] => [...new Set(lines.filter((l) => l.startsWith("[viewedge] ") && l.endsWith(` ${members}`)).map((l) => l.split(" ")[1]!))];
  expect(verdict("id,name")).toEqual(["read-only"]);
  for (const looked of ["id,a", "id,b", "id,c", "id,d", "id,e", "id,f", "id,g"]) expect(verdict(looked), looked).toEqual(["grant"]);
}, 600_000);
