// SCRIPTC_UNION_CHECK=1: verifies the union each box operation names (union-rep.ts of both backends) against what is otherwise known at the site: that a
// construction's tag is an arm of that union of the constructor's kind, and that a value an expression emitted is operated on under its own union.
import type { IrType, IrUnionDef } from "../ir/nodes.js";

export type UnionOf = string | IrType | { readonly type: IrType };

export const unionCheckOn = process.env["SCRIPTC_UNION_CHECK"] === "1";
let defs: ReadonlyMap<string, IrUnionDef> = new Map();
// An emitted name says which value only inside the text that holds it: unique per BlockBuilder in the LLVM backend (walker helpers restart at %t0), per function
// in the C backend. So a value is remembered under its builder (C: one scope), and the LLVM backend compares an operand when the operation's text reaches a
// builder. What could not be compared is counted by emitting site, so that "no mismatch" also says how much was not looked at.
const moduleScope = {};
let values = new WeakMap<object, Map<string, string>>();
interface Lookup { readonly id: string; readonly value: string; readonly text: string; readonly site: string }
let pending: Lookup[] = [];
const stats = { compared: 0, unknown: new Map<string, number>(), unplaced: new Map<string, number>() };

const bump = (map: Map<string, number>, site: string): void => void map.set(site, (map.get(site) ?? 0) + 1);

/** The two emitter frames that asked, without the check's own and the spelling modules'. */
function siteOf(): string {
  const frames = (new Error().stack ?? "").split("\n").slice(1).filter((f) => !/union-check|union-rep|unionPeek|unionTag\b/.test(f));
  return frames.slice(0, 2).map((f) => f.trim().replace(/^at /, "").replace(/\(?(?:file:)?[^ ()]*[\\/](?=[^\\/]+:\d+:\d+)/, "(").replace(/:\d+\)?$/, "")).join(" < ");
}

function compare(scope: object, id: string, value: string, site: () => string): void {
  const known = values.get(scope)?.get(value);
  if (known === undefined) return bump(stats.unknown, site());
  stats.compared++;
  if (known !== id) throw new Error(`union check: ${value} is ${known}, the site names ${id}`);
}

function dropPending(): void {
  for (const p of pending) bump(stats.unplaced, p.site);
  pending = [];
}

export function unionCheckStats(): { compared: number; unknown: [string, number][]; unplaced: [string, number][] } {
  dropPending();
  return { compared: stats.compared, unknown: [...stats.unknown], unplaced: [...stats.unplaced] };
}

export function unionCheckModule(unions: ReadonlyMap<string, IrUnionDef>): void {
  dropPending();
  defs = unions;
  values = new WeakMap();
}
export function unionCheckFunction(): void {
  dropPending();
  values = new WeakMap();
}
export function unionCheckValue(name: string, type: IrType, scope: object = moduleScope): void {
  let names = values.get(scope);
  if (!names) values.set(scope, (names = new Map()));
  if (type.kind === "union") names.set(name, type.unionId);
  else names.delete(name);
}

/** LLVM backend: `text` is the operation spelled over `value`; it is compared when a builder takes a line holding it. */
export function unionCheckLater(of: UnionOf, value: string, text: string): void {
  if (!unionCheckOn) return;
  const id = idOf(of);
  if (!defs.has(id)) throw new Error(`union check: unknown union ${id}`);
  pending.push({ id, value, text, site: siteOf() });
}
export function unionCheckLine(builder: object, line: string): void {
  if (pending.length === 0) return;
  pending = pending.filter((p) => {
    if (!line.includes(p.text)) return true;
    compare(builder, p.id, p.value, () => p.site);
    return false;
  });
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
  if (value !== undefined) compare(moduleScope, id, value, siteOf);
  if (ctor === undefined) return;
  const arm = def.arms[Number(tag)];
  const kind = arm === undefined ? undefined : arm.kind === "f64" || arm.kind === "bool" ? arm.kind : arm.kind === "undefinedT" || arm.kind === "nullT" ? "unit" : "ref";
  if (kind !== ctor) throw new Error(`union check: ${id} arm ${tag} is ${arm?.kind}, built with the ${ctor} constructor`);
}
