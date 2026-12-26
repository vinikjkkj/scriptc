/* A tuple parameter that only hands its `unknown` elements on (ir/dyn-tuple-params.ts): one positive control, and one case per condition
 * in which the rule must not fire, read from the pass's own list. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program.js";
import { lowerToIr } from "../src/frontend/lowering/lowerer.js";
import { validateModule } from "../src/ir/validate.js";
import { dynTupleParamsPass } from "../src/ir/dyn-tuple-params.js";

const SOURCE = `
type Out = [unknown, number[]];
const source: any = [[1, 2], [3]];

function handsOn(out: Out): number[] { return out[0] as number[]; }
function readsTheOtherElement(out: Out): number { return (out[0] as number[]).length + out[1].length; }
function keepsIt(out: Out): Out { return out; }
function takenAsAValue(out: Out): number[] { return out[0] as number[]; }
function alsoCalledWithATuple(out: Out): number[] { return out[0] as number[]; }

const held: Array<(out: Out) => number[]> = [takenAsAValue];
const typed: Out = [[4], [5]];
console.log(handsOn(source), readsTheOtherElement(source), keepsIt(source)[1], takenAsAValue(source), held.length);
console.log(alsoCalledWithATuple(source), alsoCalledWithATuple(typed));
`;

test("the rule fires only when all three conditions hold", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-tupleparam-"));
  writeFileSync(join(dir, "main.ts"), SOURCE);
  const load = loadProgram(join(dir, "main.ts"));
  try {
    const lowered = lowerToIr(load.program, load.entry, load.moduleOrder);
    const mod = lowered.module!;
    const verdicts = dynTupleParamsPass(mod);
    const of = (name: string): string | undefined => verdicts.find((v) => v.fn.endsWith(name))?.verdict;
    expect(of("handsOn")).toBe("rewritten");
    expect(of("readsTheOtherElement")).toBe("used otherwise than by reading an unknown element");
    expect(of("keepsIt")).toBe("used otherwise than by reading an unknown element");
    expect(of("takenAsAValue")).toBe("not only called directly");
    expect(of("alsoCalledWithATuple")).toBe("a call passes something else than a converted dynamic value");
    expect(validateModule(mod)).toEqual([]);
  } finally {
    load.dispose();
  }
});
