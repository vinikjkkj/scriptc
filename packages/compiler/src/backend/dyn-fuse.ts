import type { IrExpr } from "../ir/nodes.js";

/** A checked-dynamic operator whose operand is a box made only to be read by it, or whose dyn result is made only to be
 * converted to a number. Each has a runtime entry that takes the raw double (or answers one), so no box is made; both
 * backends ask here so the two lanes cannot choose differently. */
export interface DynFused {
  /** The runtime entry. */
  sym: string;
  /** Its operands, in source evaluation order. */
  operands: IrExpr[];
  /** The last operand is the receiver of a `.length` read: the entry also takes the keyed-read helper. */
  lengthRead: boolean;
}

const REL: Readonly<Record<string, string>> = { "dyn.lt": "scr_dyn_lt", "dyn.le": "scr_dyn_le", "dyn.gt": "scr_dyn_gt", "dyn.ge": "scr_dyn_ge" };

/** The double a `dynFrom` boxes, or null when the expression is not a boxed number. */
function boxedNumber(e: IrExpr): IrExpr | null {
  return e.kind === "dynFrom" && e.value.type.kind === "f64" ? e.value : null;
}

/** The receiver of a plain `x.length` read on a dyn value, or null. */
function lengthReceiver(e: IrExpr): IrExpr | null {
  return e.kind === "dynKeyGet" && !e.optional && e.key.kind === "strLit" && e.key.value === "length" ? e.value : null;
}

export function dynFuse(fn: string, args: readonly IrExpr[]): DynFused | null {
  const rel = REL[fn];
  if (rel !== undefined || fn === "dyn.add") {
    const [a, b] = args as [IrExpr, IrExpr];
    const sym = rel ?? "scr_dyn_add";
    const x = boxedNumber(a);
    const y = boxedNumber(b);
    if (x !== null && y === null) {
      const obj = rel !== undefined ? lengthReceiver(b) : null;
      return obj !== null ? { sym: `${sym}_f_len`, operands: [x, obj], lengthRead: true } : { sym: `${sym}_fd`, operands: [x, b], lengthRead: false };
    }
    if (y !== null && x === null) return { sym: `${sym}_df`, operands: [a, y], lengthRead: false };
    return null;
  }
  if (fn !== "dyn.toNumber") return null;
  const of = args[0]!;
  const obj = lengthReceiver(of);
  if (obj !== null) return { sym: "scr_dyn_length_num", operands: [obj], lengthRead: true };
  if (of.kind !== "libCall" || of.fn !== "dyn.add") return null;
  const [a, b] = of.args as [IrExpr, IrExpr];
  const x = boxedNumber(a);
  const y = boxedNumber(b);
  if (x !== null && y === null) return { sym: "scr_dyn_add_num_fd", operands: [x, b], lengthRead: false };
  if (y !== null && x === null) return { sym: "scr_dyn_add_num_df", operands: [a, y], lengthRead: false };
  return { sym: "scr_dyn_add_num", operands: [a, b], lengthRead: false };
}
