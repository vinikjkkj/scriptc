/* A record parameter that stays dynamic until the whole value is handed on (ir/lean-record-params.ts): which closures the
 * rule takes and why it keeps the others. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program.js";
import { lowerToIr } from "../src/frontend/lowering/lowerer.js";
import { validateModule } from "../src/ir/validate.js";
import { leanRecordParamsPass } from "../src/ir/lean-record-params.js";

const SOURCE = `
interface Field { type: string; length: number; string: () => string | null }
type Cast = (field: Field, next: () => unknown) => unknown;
function make(user: Cast | undefined, log: (s: string) => void): Cast[] {
  return [
    (field, next) => (log(""), field.type),
    function (field, next) {
      if (field.type === "A") return field.length;
      if (typeof user === "function") return user(field, next);
      return next();
    },
    function (field, next) {
      const before = field.type;
      next();
      log(before + field.type);
      return 0;
    },
    function (field, next) {
      log("x");
      if (typeof user === "function") return user(field, next);
      return field.type;
    },
    function (field, next) {
      const held = field.string;
      log("y");
      return held();
    },
    function (field, next) {
      log(next.toString());
      return next();
    },
  ];
}
const all: any = make(undefined, (s) => console.log(s));
console.log(all[0]({ type: "A", length: 1, string: () => null }, () => 1));
`;

test("the rule takes a body only when every read comes before other code", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-leanparam-"));
  writeFileSync(join(dir, "main.ts"), SOURCE);
  const load = loadProgram(join(dir, "main.ts"));
  try {
    const mod = lowerToIr(load.program, load.entry, load.moduleOrder).module!;
    leanRecordParamsPass(mod);
    // Of the six closures only the one with the store's shape is taken.
    expect(mod.leanThunks?.map((t) => [t.param, t.members.map((m) => m.name).sort()])).toEqual([[0, ["length", "string", "type"]]]);
    expect(validateModule(mod)).toEqual([]);
  } finally {
    load.dispose();
  }
});
