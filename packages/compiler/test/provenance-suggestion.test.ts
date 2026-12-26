/* A plain build compiles no package from its source: the first refusal about each installed package names --provenance-sources. */
import { describe, expect, test } from "vitest";
import { suggestProvenanceSources, type ScrDiagnostic } from "../src/diagnostics/diagnostic.js";

const at = (file: string, start: number, extra: Partial<ScrDiagnostic> = {}): ScrDiagnostic => ({
  code: "SC1090",
  message: "assignment to non-variables are not supported yet",
  loc: { file, start, end: start + 1 },
  ...extra,
});
const tipped = (diags: ScrDiagnostic[]): number[] => diags.flatMap((d, i) => (d.hint?.includes("--provenance-sources") === true ? [i] : []));

describe("suggestProvenanceSources", () => {
  const inside = [
    at("/p/node_modules/ws/index.js", 40),
    at("/p/node_modules/ws/index.js", 12),
    at("/p/node_modules/ws/lib/sender.js", 3),
    at("C:\\p\\node_modules\\@scope\\pkg\\a.js", 1),
    at("/p/main.ts", 1),
  ];

  test("once per package, at its first site, and never for the program's own files", () => {
    const out = suggestProvenanceSources(inside, false);
    expect(tipped(out)).toEqual([1, 3]);
    expect(out[3]!.hint).toContain("'@scope/pkg'");
  });

  test("a refusal at the program's own import names its package, and an existing hint stays", () => {
    const out = suggestProvenanceSources([at("/p/main.ts", 1, { code: "SC2013", npmPackage: "ws", hint: "kept" })], false);
    expect(out[0]!.hint).toMatch(/^kept; --provenance-sources may compile 'ws'/);
  });

  test("says nothing when the provenance lane already ran", () => {
    expect(tipped(suggestProvenanceSources(inside, true))).toEqual([]);
  });
});
