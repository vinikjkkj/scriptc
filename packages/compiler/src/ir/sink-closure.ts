/* The closure half of sink-literal.ts: `const next = () => ...; f({...}, next)` where the sunk body of `f` only CALLS that parameter.
 * The call runs a flat copy of the closure's function that takes the captures as parameters, so no closure has to exist on that path.
 *
 * WHAT QUALIFIES, all of it required:
 *  - the argument is a closure literal, or a local whose one declaration is a closure and whose every other use is a direct call of it
 *    (not stored, returned, captured, reassigned or passed twice): making the closure later, or once per use, is then unobservable;
 *  - the closure's function takes no parameters, is not async or a generator, makes no closure and does not name itself;
 *  - every binding it captures is written at most by its own declaration, in every body that shares it, and is not a forward-captured
 *    const: the value read at the call of `f` is the value the closure would read whenever it ran.
 *
 * In the sunk body (sink-literal.ts cut()), no bail may be reachable after the flat copy ran or after anything else with an effect:
 * that would run it twice. Such a callee is declined here, at compile time.
 *
 * SCRIPTC_SINKCLOSURE=off turns this off. SCRIPTC_SINKCENSUS=<file> appends one line per candidate argument. */
import { appendFileSync } from "node:fs";
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt, IrType } from "./nodes.js";

type Node = Record<string, unknown>;
export type ClosureNode = { kind: "closure"; fnName: string; captures: string[]; type: IrType };

const WRITERS: ReadonlySet<string> = new Set(["assign", "assignExpr", "incDec", "forOf"]);

/** Every node below `n`, with the object that holds it. */
function visit(n: unknown, f: (rec: Node) => void): void {
  if (n === null || typeof n !== "object") return;
  if (Array.isArray(n)) {
    for (const el of n) visit(el, f);
    return;
  }
  const rec = n as Node;
  if (typeof rec["kind"] === "string") f(rec);
  for (const k in rec) {
    if (k === "loc" || k === "type") continue;
    visit(rec[k], f);
  }
}

export function sinkCensus(line: string): void {
  const file = process.env["SCRIPTC_SINKCENSUS"];
  if (file) appendFileSync(file, `sink-closure ${line}\n`);
}

export interface ClosureFacts {
  byName: ReadonlyMap<string, IrFunction>;
  creators: ReadonlyMap<string, { owner: IrFunction; node: ClosureNode }[]>;
}

export function closureFacts(mod: IrModule): ClosureFacts {
  const creators = new Map<string, { owner: IrFunction; node: ClosureNode }[]>();
  for (const f of mod.functions) {
    visit(f.body, (rec) => {
      if (rec["kind"] !== "closure") return;
      const node = rec as unknown as ClosureNode;
      let list = creators.get(node.fnName);
      if (list === undefined) creators.set(node.fnName, (list = []));
      list.push({ owner: f, node });
    });
  }
  return { byName: new Map(mod.functions.map((f) => [f.name, f])), creators };
}

/** Why the binding `id` of `fn` may hold different values at different times, or null. */
function unstable(facts: ClosureFacts, fn: IrFunction, id: string): string | null {
  let owner = fn;
  let own = id;
  for (let hops = 0; hops < 32; hops++) {
    const at = (owner.captures ?? []).findIndex((c) => c.localId === own);
    if (at < 0) break;
    const made = facts.creators.get(owner.name) ?? [];
    if (made.length !== 1) return `the owner of ${own} is not found (${owner.name} is made at ${made.length} sites)`;
    own = made[0]!.node.captures[at]!;
    owner = made[0]!.owner;
  }
  const seen = new Set<string>();
  let why: string | null = null;
  const check = (f: IrFunction, name: string, isOwner: boolean): void => {
    const key = `${f.name}\0${name}`;
    if (why !== null || seen.has(key)) return;
    seen.add(key);
    if (f.locals.find((l) => l.id === name)?.tdz === true) {
      why = `${name} is read before its declaration may have run`;
      return;
    }
    let decls = 0;
    visit(f.body, (rec) => {
      const kind = rec["kind"] as string;
      if ((WRITERS.has(kind) && rec["localId"] === name) || (kind === "tryCatch" && rec["catchLocalId"] === name)) why = `${name} is written in ${f.name}`;
      if (kind === "varDecl" && rec["localId"] === name) {
        decls++;
        if (rec["init"] === null || rec["init"] === undefined) why = `${name} is declared without a value in ${f.name}`;
      }
      if (kind !== "closure") return;
      const c = rec as unknown as ClosureNode;
      c.captures.forEach((cap, k) => {
        if (cap !== name) return;
        const target = facts.byName.get(c.fnName);
        const inner = target?.captures?.[k];
        if (target === undefined || inner === undefined) why = `${name} goes into a body that is not found`;
        else check(target, inner.localId, false);
      });
    });
    if (decls > (isOwner && !f.params.some((p) => p.localId === name) ? 1 : 0)) why = `${name} is declared again in ${f.name}`;
  };
  check(owner, own, true);
  return why;
}

export interface Flat {
  /** The function that runs in the closure's place: the captures are its parameters. */
  body: IrFunction;
  captures: IrType[];
}

/** The flat copy of the closure `c` made in `site`, or why there is none. */
export function flatten(facts: ClosureFacts, site: IrFunction, c: ClosureNode): Flat | string {
  const g = facts.byName.get(c.fnName);
  if (g === undefined) return "no body";
  if (g.params.length !== 0 || g.restParam === true) return "the closure takes parameters";
  if (g.async === true || g.generator !== undefined) return "the closure is async or a generator";
  const captures = g.captures ?? [];
  if (captures.length !== c.captures.length) return "captures do not line up";
  let inner: string | null = null;
  visit(g.body, (rec) => {
    const kind = rec["kind"] as string;
    if (kind === "closure") inner = "the closure makes a closure";
    if (kind === "selfClosure") inner = "the closure names itself";
  });
  if (inner !== null) return inner;
  const ids = new Set(captures.map((x) => x.localId));
  const locals: IrLocal[] = g.locals.map((l) => {
    if (!ids.has(l.id)) return l;
    const copy = { ...l };
    delete copy.boxed;
    delete copy.tdz;
    return copy;
  });
  const params: IrFunction["params"] = [];
  for (let k = 0; k < captures.length; k++) {
    const why = unstable(facts, site, c.captures[k]!);
    if (why !== null) return `captures a changing binding: ${why}`;
    const l = locals.find((x) => x.id === captures[k]!.localId);
    if (l === undefined) return "a capture has no local";
    params.push({ localId: l.id, name: l.name, type: l.type });
  }
  const body: IrFunction = { ...g, name: `${g.name}%flat`, params, locals, body: structuredClone(g.body) };
  delete body.captures;
  return { body, captures: params.map((p) => p.type) };
}

/** The closure literal behind an argument, through the dynamic boxing. */
function closureOf(e: IrExpr | null | undefined): ClosureNode | null {
  let x = e as unknown as Node | null | undefined;
  if (x?.["kind"] === "dynFrom") x = x["value"] as Node;
  return x?.["kind"] === "closure" ? (x as unknown as ClosureNode) : null;
}

export interface ClosureArg {
  /** The closure literal. */
  closure: ClosureNode;
  /** The local each capture is read from at the sunk call, in capture order. */
  reads: string[];
  /** What has to be rewritten once the site is sunk: each use makes its own closure, and the declarations only it needed go. */
  materialize(): void;
}

/** How often the local `id` is named below `n`. */
function occurrences(n: unknown, id: string): number {
  if (n === id) return 1;
  if (n === null || typeof n !== "object") return 0;
  let count = 0;
  for (const [key, v] of Object.entries(n as object)) if (key !== "type" && key !== "loc") count += occurrences(v, id);
  return count;
}

/** The one declaration of `id` in `site`, or null. */
function declOf(site: IrFunction, id: string): Node | null {
  const decls: Node[] = [];
  visit(site.body, (rec) => {
    if (rec["kind"] === "varDecl" && rec["localId"] === id) decls.push(rec);
  });
  return decls.length === 1 ? decls[0]! : null;
}

/** Turn a declaration into a statement that does nothing. */
function drop(decl: Node): void {
  for (const k of Object.keys(decl)) if (k !== "loc") delete decl[k];
  Object.assign(decl, { kind: "block", body: [] as IrStmt[] });
}

function overwrite(node: Node, value: object): void {
  for (const k of Object.keys(node)) delete node[k];
  Object.assign(node, value);
}

let copies = 0;

/** `arg` as a closure the site may avoid making, or why it may not, or null when it is no closure at all. */
export function closureArg(site: IrFunction, arg: IrExpr): ClosureArg | string | null {
  let closure = closureOf(arg);
  /** The nodes that stand for the closure, and the expression each of them becomes. */
  let targets: Node[] = [];
  let init: Node;
  let decl: Node | null = null;
  if (closure !== null) {
    init = closure as unknown as Node;
    targets = [init];
  } else {
    const boxed = arg as unknown as Node;
    const ref = boxed["kind"] === "dynFrom" ? (boxed["value"] as Node) : boxed;
    if (ref["kind"] !== "varRef") return null;
    const id = ref["localId"] as string;
    if (site.params.some((p) => p.localId === id) || (site.captures ?? []).some((c) => c.localId === id)) return null;
    decl = declOf(site, id);
    closure = decl === null ? null : closureOf(decl["init"] as IrExpr | null);
    if (decl === null || closure === null) return null;
    if (site.locals.find((l) => l.id === id)?.boxed === true) return "the local is captured";
    let calls = 0;
    let written = false;
    const refs: Node[] = [];
    visit(site.body, (rec) => {
      const kind = rec["kind"] as string;
      if (WRITERS.has(kind) && rec["localId"] === id) written = true;
      if (kind === "closure" && (rec["captures"] as string[]).includes(id)) written = true;
      if (kind === "varRef" && rec["localId"] === id) refs.push(rec);
      if ((kind === "callValue" || kind === "dynCall") && (rec["callee"] as Node)["localId"] === id) calls++;
    });
    if (written) return "the local is written or captured";
    // Every mention is the declaration, this argument or the callee of a call.
    if (refs.length !== calls + 1 || occurrences(site.body, id) !== refs.length + 1) return "the closure is also used as a value";
    init = decl["init"] as unknown as Node;
    // The argument may box the local where the declaration already boxes the closure: one boxing is enough.
    targets = refs.map((r) => (r === ref && boxed !== ref && init["kind"] === "dynFrom" ? boxed : r));
  }
  const made = closure;
  // A loop counter copied for this closure alone (loop-capture-copy.ts) is read straight from the counter at the sunk call, which nothing
  // writes past the copy; the copy moves to where a closure is still made, and so does its box.
  const reads = [...made.captures];
  const copied: { k: number; decl: Node }[] = [];
  made.captures.forEach((id, k) => {
    if (!/\.lc\d+$/.test(id) || occurrences(site.body, id) !== 2) return;
    const d = declOf(site, id);
    const from = d?.["init"] as Node | undefined;
    if (d === null || from?.["kind"] !== "varRef") return;
    reads[k] = from["localId"] as string;
    copied.push({ k, decl: d });
  });
  return {
    closure: made,
    reads,
    materialize: () => {
      const template = structuredClone(init);
      const moved = copied.map((c) => ({ id: made.captures[c.k]!, decl: structuredClone(c.decl) }));
      for (const target of targets) {
        const value = structuredClone(template);
        if (moved.length > 0) {
          const inner = (value["kind"] === "dynFrom" ? value["value"] : value) as unknown as ClosureNode;
          const stmts = moved.map((m) => {
            const id = `${m.id}.m${copies++}`;
            const local = site.locals.find((l) => l.id === m.id)!;
            site.locals.push({ ...local, id });
            inner.captures = inner.captures.map((x) => (x === m.id ? id : x));
            return { ...structuredClone(m.decl), localId: id };
          });
          overwrite(target, { kind: "seqExpr", stmts, result: value, type: value["type"], loc: value["loc"] });
        } else if (decl !== null) {
          overwrite(target, value);
        }
      }
      if (decl !== null) drop(decl);
      for (const c of copied) drop(c.decl);
    },
  };
}
