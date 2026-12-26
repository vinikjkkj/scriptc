// How the LLVM backend spells each runtime operation on a union value; the counterpart of ../emission/union-rep.ts.
import type { IrType } from "../../ir/nodes.js";

/** The union a site works on: its id, its IR type, or the emitted value that carries the type. */
export type UnionOf = string | IrType | { readonly type: IrType };

export const ul = {
  tagPtr: (_of: UnionOf, box: string): string => `getelementptr inbounds %ScrUnion, ptr ${box}, i64 0, i32 1`,
  slotPtr: (_of: UnionOf, box: string): string => `getelementptr inbounds %ScrUnion, ptr ${box}, i64 0, i32 3`,
  call: (_of: UnionOf, result: string, op: string, ...args: string[]): string => `call ${result} @scr_union_${op}(${args.join(", ")})`,
};

/** A post-pass over emitted text that only respells a construction some site already made (armvt, strunion): no union is chosen here. */
export const respell = (result: string, op: string, ...args: string[]): string => `call ${result} @scr_union_${op}(${args.join(", ")})`;
