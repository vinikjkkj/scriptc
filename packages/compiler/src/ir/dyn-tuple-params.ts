/**
 * A tuple parameter that only hands its `unknown` elements on keeps the dynamic object.
 *
 * `rows(await pool.execute(q))`, with `function rows(out: [unknown, Field[]]) { return out[0] as Row[] }`,
 * converts the whole result into a tuple (every row, every field description) so that the callee
 * can read one element that it takes as `unknown` anyway. Node converts nothing. The parameter
 * becomes dynamic, and its reads become property reads of the object, when all of this holds:
 *
 *  1. every mention of the parameter in the function is a read of a constant element whose static
 *     type is `unknown` (any other mention, of any node kind, keeps the tuple);
 *  2. the function is only ever called directly, and is not a class member;
 *  3. every call passes a dynamic-to-tuple conversion there, so nothing is boxed to reach it.
 *
 * The conversion's TypeErrors go with it: Node raises none of them.
 * `SCRIPTC_TUPLE_PARAM_WHY=1` prints what was rewritten and what was not.
 */
import type { IrExpr, IrFunction, IrModule, IrType } from "./nodes.js";

type Node = Record<string, unknown>;

const DYN: IrType = { kind: "dyn" };

/** Every object node below `v`, with `v` itself. */
function eachNode(v: unknown, visit: (node: Node) => void): void {
  if (v === null || typeof v !== "object") return;
  if (Array.isArray(v)) {
    for (const item of v) eachNode(item, visit);
    return;
  }
  visit(v as Node);
  for (const item of Object.values(v)) eachNode(item, visit);
}

/** How many times `name` appears as a string anywhere below `v`, a string literal's text aside. */
function mentions(v: unknown, name: string): number {
  let n = 0;
  eachNode(v, (node) => {
    for (const [key, value] of Object.entries(node)) {
      if (node.kind === "strLit" && key === "value") continue;
      if (value === name) n++;
      else if (Array.isArray(value)) n += value.filter((item) => item === name).length;
    }
  });
  return n;
}

export interface TupleParamVerdict {
  fn: string;
  param: string;
  tuple: boolean;
  /** "rewritten", or why not. */
  verdict: string;
}

export function dynTupleParamsPass(mod: IrModule): TupleParamVerdict[] {
  const verdicts: TupleParamVerdict[] = [];
  const why = process.env.SCRIPTC_TUPLE_PARAM_WHY === "1";
  const shapes = new Map((mod.records ?? []).map((r) => [r.id, r]));
  const calls = new Map<string, Node[]>();
  /** Function names mentioned by anything but a direct call. */
  const escaped = new Set<string>();
  const names = new Set(mod.functions.map((f) => f.name));
  eachNode(mod, (node) => {
    if (node.kind === "call" && typeof node.callee === "string") {
      const list = calls.get(node.callee);
      if (list === undefined) calls.set(node.callee, [node]);
      else list.push(node);
    }
    if (node.kind === "strLit") return;
    for (const [key, value] of Object.entries(node)) {
      // A function's own name, and the display names boxes and fields carry, call nothing.
      if (key === "name" || key === "jsName" || key === "field" || (key === "callee" && node.kind === "call")) continue;
      if (typeof value === "string" && names.has(value)) escaped.add(value);
      else if (Array.isArray(value)) for (const item of value) if (typeof item === "string" && names.has(item)) escaped.add(item);
    }
  });
  const classPrefixes = (mod.classes ?? []).map((c) => `${c.name}.`);

  for (const fn of mod.functions) {
    for (let index = 0; index < fn.params.length; index++) {
      const param = fn.params[index]!;
      if (param.type.kind !== "record") continue;
      const shape = shapes.get(param.type.shapeId);
      if (shape === undefined) continue;
      const dynFields = new Set(shape.fields.filter((f) => f.type.kind === "dyn").map((f) => f.name));
      if (dynFields.size === 0) continue;
      const kept = refusal(fn, index, dynFields, calls.get(fn.name), escaped, classPrefixes);
      // A record that is not a tuple is only reported: what the same proof would add.
      const tuple = shape.tuple === true;
      const verdict = kept ?? (tuple ? "rewritten" : "not a tuple, the proof holds");
      verdicts.push({ fn: fn.name, param: param.name, tuple, verdict });
      if (why) process.stderr.write(`[tupleparam] ${fn.name}(${param.name}) ${tuple ? "tuple" : "record"}: ${verdict}\n`);
      if (kept === null && shape.tuple === true) rewrite(fn, index, calls.get(fn.name)!);
    }
  }
  return verdicts;
}

/** Null when the three conditions hold, else the one that does not. */
function refusal(
  fn: IrFunction,
  index: number,
  dynFields: ReadonlySet<string>,
  calls: Node[] | undefined,
  escaped: ReadonlySet<string>,
  classPrefixes: readonly string[],
): string | null {
  const param = fn.params[index]!;
  let reads = 0;
  eachNode(fn.body, (node) => {
    if (elementRead(node, param.localId) && dynFields.has(node.field as string)) reads++;
  });
  if (reads === 0 || mentions(fn.body, param.localId) !== reads) return "used otherwise than by reading an unknown element";
  if (fn.locals.some((l) => l.id === param.localId && (l as { boxed?: boolean }).boxed === true)) return "captured by a closure";
  if (calls === undefined || escaped.has(fn.name)) return "not only called directly";
  if (fn.params[0]?.name === "this" || classPrefixes.some((p) => fn.name.startsWith(p))) return "a class member";
  const type = param.type as { shapeId: string };
  const converted = calls.every((call) => {
    const arg = (call.args as IrExpr[])[index];
    return arg !== undefined && arg.kind === "dynCheck" && arg.narrowBridge !== true && arg.value.type.kind === "dyn"
      && arg.type.kind === "record" && arg.type.shapeId === type.shapeId;
  });
  return converted ? null : "a call passes something else than a converted dynamic value";
}

function elementRead(node: Node, localId: string): boolean {
  if (node.kind !== "recordGet") return false;
  const obj = node.obj as Node;
  return obj.kind === "varRef" && obj.localId === localId;
}

function rewrite(fn: IrFunction, index: number, calls: Node[]): void {
  const param = fn.params[index]!;
  eachNode(fn.body, (node) => {
    if (!elementRead(node, param.localId)) return;
    const obj = node.obj as Node;
    obj.type = DYN;
    const loc = node.loc;
    const key = node.field as string;
    delete node.obj;
    delete node.field;
    delete node.shapeId;
    node.kind = "dynKeyGet";
    node.key = { kind: "strLit", value: key, type: { kind: "string" }, loc };
    node.value = obj;
    node.type = DYN;
  });
  param.type = DYN;
  for (const local of fn.locals) if (local.id === param.localId) local.type = DYN;
  for (const call of calls) {
    const args = call.args as IrExpr[];
    args[index] = (args[index] as Extract<IrExpr, { kind: "dynCheck" }>).value;
  }
}
