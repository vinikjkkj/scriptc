/** Can a width copy's members that it drops, or its identity, be seen? Not when every use of the copy, followed into the functions it
 * is handed to, is a read of a declared member: then a plain copy answers as the object would, and the copy needs no view grant.
 * Everything else is unknown and keeps the grant: enumeration, `in`, a computed read, a cast, a store, a return, a comparison, a
 * capture, a write through the copy, a method read (a call may bind it), a callee whose body is not at hand.
 *
 * A write to the SOURCE after the copy stays open, as it is on the plain copy this answers for. */
import type { IrFunction, IrType } from "../../ir/nodes.js";

type Node = Record<string, unknown>;
interface Use {
  parent: Node;
  key: string;
  /** Position in `parent[key]` when that is an array. */
  index: number;
}
interface Body {
  fn: IrFunction;
  /** Where each node sits. */
  use: Map<Node, Use>;
  /** The reads of each local. */
  reads: Map<string, Node[]>;
  /** Locals named by a node this does not understand. */
  unknown: Set<string>;
}

const WIDTH = "%rec.width.";

export function readOnlyCopies(functions: readonly IrFunction[], holdsFunction: (t: IrType) => boolean): (helper: string) => boolean {
  const byName = new Map<string, IrFunction>();
  for (const fn of functions) byName.set(fn.name, fn);
  const bodies = new Map<IrFunction, Body>();
  /* every call of a helper, and the helpers named in any other way */
  const calls = new Map<string, { body: Body; call: Node }[]>();
  const named = new Set<string>();

  const index = (fn: IrFunction): Body => {
    let body = bodies.get(fn);
    if (body !== undefined) return body;
    body = { fn, use: new Map(), reads: new Map(), unknown: new Set() };
    bodies.set(fn, body);
    const locals = new Set([...fn.locals, ...fn.params].map((l) => ("id" in l ? l.id : l.localId)));
    const seen = new Set<Node>();
    const visit = (node: Node): void => {
      if (seen.has(node)) return;
      seen.add(node);
      const kind = node["kind"];
      for (const key of Object.keys(node)) {
        if (key === "type" || key === "loc" || key === "spillAfter") continue;
        const v = node[key];
        if (typeof v === "string") {
          if (key === "localId" && kind === "varRef") {
            let list = body!.reads.get(v);
            if (list === undefined) body!.reads.set(v, (list = []));
            list.push(node);
          } else if (locals.has(v) && !(key === "localId" && (kind === "varDecl" || kind === "assign"))) body!.unknown.add(v);
          if (v.startsWith(WIDTH) && !(kind === "call" && key === "callee")) named.add(v);
        } else if (Array.isArray(v)) {
          v.forEach((x: unknown, i) => {
            if (typeof x === "string") {
              if (locals.has(x)) body!.unknown.add(x);
            } else if (x !== null && typeof x === "object") {
              body!.use.set(x as Node, { parent: node, key, index: i });
              visit(x as Node);
            }
          });
        } else if (v !== null && typeof v === "object") {
          body!.use.set(v as Node, { parent: node, key, index: -1 });
          visit(v as Node);
        }
      }
      if (kind === "call" && typeof node["callee"] === "string" && node["callee"].startsWith(WIDTH)) {
        let list = calls.get(node["callee"]);
        if (list === undefined) calls.set(node["callee"], (list = []));
        list.push({ body: body!, call: node });
      }
    };
    for (const s of fn.body) visit(s as unknown as Node);
    return body;
  };
  for (const fn of functions) index(fn);

  const visiting = new Set<string>();
  const readOnlyValue = (body: Body, node: Node): boolean => {
    const u = body.use.get(node);
    if (u === undefined) return false;
    const p = u.parent;
    switch (p["kind"]) {
      case "recordGet":
        return u.key === "obj" && !holdsFunction(p["type"] as IrType);
      case "exprStmt":
        return true;
      case "varDecl":
        return u.key === "init" && readOnlyLocal(body, p["localId"] as string);
      case "assign":
        return u.key === "value" && readOnlyLocal(body, p["localId"] as string);
      case "call": {
        const callee = p["callee"] as string;
        if (u.key !== "args") return false;
        /* a narrower copy of the copy: its own uses are what is seen */
        if (callee.startsWith(WIDTH)) return readOnlyValue(body, p);
        return readOnlyParam(callee, u.index);
      }
      default:
        return false;
    }
  };
  const readOnlyLocal = (body: Body, id: string): boolean => {
    const local = body.fn.locals.find((l) => l.id === id);
    if ((local === undefined && !body.fn.params.some((p) => p.localId === id)) || local?.boxed === true || body.unknown.has(id)) return false;
    return (body.reads.get(id) ?? []).every((r) => readOnlyValue(body, r));
  };
  const readOnlyParam = (callee: string, i: number): boolean => {
    const fn = byName.get(callee);
    const param = fn?.params[i];
    if (fn === undefined || param === undefined) return false;
    const key = `${callee} ${i}`;
    /* a recursion is as read-only as the rest of its uses */
    if (visiting.has(key)) return true;
    visiting.add(key);
    const answer = readOnlyLocal(index(fn), param.localId);
    visiting.delete(key);
    return answer;
  };

  return (helper: string): boolean => {
    const sites = calls.get(helper);
    return sites !== undefined && !named.has(helper) && sites.every((s) => readOnlyValue(s.body, s.call));
  };
}
