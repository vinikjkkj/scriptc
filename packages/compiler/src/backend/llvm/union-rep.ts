// How the LLVM backend spells each runtime operation on a union value; the counterpart of ../emission/union-rep.ts.
import { unionCheck, unionCheckLater, unionCheckOn, type UnionOf } from "../union-check.js";
export type { UnionOf };

/** The check of a runtime call: the operand of an accessor, the tag of a construction. */
function checkCall(of: UnionOf, op: string, first: string, out: string): string {
  if (!unionCheckOn) return out;
  const text = first.slice(first.indexOf(" ") + 1);
  const ctor = op === "new_f64" ? "f64" : op === "new_bool" ? "bool" : op === "new_ref" ? "ref" : undefined;
  if (ctor !== undefined) unionCheck(of, undefined, text, ctor);
  else if (op === "new_ref_rt" || op === "new_refd" || op === "new_str") unionCheck(of);
  else unionCheckLater(of, text, out);
  return out;
}

export const ul = {
  tagPtr: (of: UnionOf, box: string): string => {
    const out = `getelementptr inbounds %ScrUnion, ptr ${box}, i64 0, i32 1`;
    unionCheckLater(of, box, out);
    return out;
  },
  slotPtr: (of: UnionOf, box: string): string => {
    const out = `getelementptr inbounds %ScrUnion, ptr ${box}, i64 0, i32 3`;
    unionCheckLater(of, box, out);
    return out;
  },
  call: (of: UnionOf, result: string, op: string, ...args: string[]): string => checkCall(of, op, args[0] ?? "", `call ${result} @scr_union_${op}(${args.join(", ")})`),
};

/** A post-pass over emitted text that only respells a construction some site already made (armvt, strunion): no union is chosen here. */
export const respell = (result: string, op: string, ...args: string[]): string => `call ${result} @scr_union_${op}(${args.join(", ")})`;
