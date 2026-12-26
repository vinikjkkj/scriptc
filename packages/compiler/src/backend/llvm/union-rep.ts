// How the LLVM backend spells each runtime operation on a union value; the counterpart of ../emission/union-rep.ts.
import type { IrType } from "../../ir/nodes.js";

export type UnionOf = { readonly type: IrType } | null;
export const ANY: UnionOf = null;

export const ul = {
  call: (_of: UnionOf, result: string, op: string, ...args: string[]): string => `call ${result} @scr_union_${op}(${args.join(", ")})`,
};
