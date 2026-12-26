// SCRIPTC_UNION_CHECK=1: verifies the union each box operation names (union-rep.ts of both backends) against what is otherwise known at the site: that a
// construction's tag is an arm of that union of the constructor's kind, and that a value an expression emitted is operated on under its own union.
import type { IrType, IrUnionDef } from "../ir/nodes.js";

export type UnionOf = string | IrType | { readonly type: IrType };

export const unionCheckOn = process.env["SCRIPTC_UNION_CHECK"] === "1";
let defs: ReadonlyMap<string, IrUnionDef> = new Map();
// Emitted names are unique only within one BlockBuilder of the LLVM backend (walker helpers restart at %t0, sometimes in the middle of a function), so a value is
// remembered under the builder that emitted it and looked up under the builder that minted a name last. The C backend has one scope.
const moduleScope = {};
let active: object = moduleScope;
let values = new WeakMap<object, Map<string, string>>();

export function unionCheckModule(unions: ReadonlyMap<string, IrUnionDef>): void {
  defs = unions;
  active = moduleScope;
  values = new WeakMap();
}
export function unionCheckFunction(): void {
  values = new WeakMap();
}
export function unionCheckMint(builder: object): void {
  active = builder;
}
export function unionCheckValue(name: string, type: IrType, scope: object = moduleScope): void {
  let names = values.get(scope);
  if (!names) values.set(scope, (names = new Map()));
  if (type.kind === "union") names.set(name, type.unionId);
  else names.delete(name);
}

function idOf(of: UnionOf): string {
  if (typeof of === "string") return of;
  const t = "kind" in of ? of : of.type;
  if (t.kind !== "union") throw new Error(`union check: a box operation names a ${t.kind}, not a union`);
  return t.unionId;
}

/** `value` is the operand's emitted text; `tag` and `ctor` describe a construction. */
export function unionCheck(of: UnionOf, value?: string, tag?: string | number, ctor?: "f64" | "bool" | "ref"): void {
  if (!unionCheckOn) return;
  const id = idOf(of);
  const def = defs.get(id);
  if (!def) throw new Error(`union check: unknown union ${id}`);
  const known = value === undefined ? undefined : values.get(active)?.get(value);
  if (known !== undefined && known !== id) throw new Error(`union check: ${value} is ${known}, the site names ${id}`);
  if (ctor === undefined) return;
  const arm = def.arms[Number(tag)];
  const kind = arm === undefined ? undefined : arm.kind === "f64" || arm.kind === "bool" ? arm.kind : arm.kind === "undefinedT" || arm.kind === "nullT" ? "unit" : "ref";
  if (kind !== ctor) throw new Error(`union check: ${id} arm ${tag} is ${arm?.kind}, built with the ${ctor} constructor`);
}
