/** `x.forEach(<function written at the call>)` on an untyped receiver: the walk is emitted here, calling the callback's body directly.
 * The generic path boxes the closure and, per element, an index box and a call thunk. The receiver is judged at run time (a plain dyn
 * array; anything else takes the generic path). A thisArg is bound for the whole walk, which the generic array walk does not do.
 * SCRIPTC_FOREACH=0 turns it off. */
import type { IrExpr, IrFunction } from "../ir/nodes.js";

export function directForEach(e: IrExpr & { kind: "dynInvoke" }, fnByName: ReadonlyMap<string, IrFunction>): IrFunction | null {
  if (process.env["SCRIPTC_FOREACH"] === "0") return null;
  if (e.method !== "forEach" || e.methodKey !== undefined || e.args.length < 1 || e.args.length > 2) return null;
  const arg = e.args[0]!;
  if (arg.kind !== "dynFrom" || arg.value.kind !== "closure") return null;
  const type = arg.value.type;
  if (type.kind !== "func" || type.rest === true || type.restIn === true) return null;
  const fn = fnByName.get(arg.value.fnName);
  if (fn === undefined || fn.captures === undefined) return null;
  if (fn.async === true || fn.generator !== undefined || fn.restParam === true) return null;
  if (fn.params.length > 3 || fn.params.some((p) => p.type.kind !== "dyn")) return null;
  const ret = fn.returnType.kind;
  return ret === "void" || ret === "dyn" || ret === "f64" || ret === "bool" ? fn : null;
}
