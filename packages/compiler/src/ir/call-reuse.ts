/* CALL REUSE, THE ANALYSIS ONLY (SCRIPTC_CALLREUSE=report): which loops have the shape where an earlier result of an equal call may stand for a new one.
 * Nothing in the module is changed and nothing is emitted from it.
 *
 * The shape, with no name in it: a loop whose body only reads values, calls one function and stores the result into an array that the enclosing
 * function created and only ever reads properties from. The other half of the rule is decided when the program runs (the call ran no unknown code and
 * wrote nothing older than itself), so effects of the callee are not a reason here. */
import type { IrFunction, IrModule, SrcLoc } from "./nodes.js";

type Node = Record<string, unknown> & { kind?: string; loc?: SrcLoc };

const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);
const children = (n: Node): unknown[] => Object.entries(n).filter(([k]) => k !== "type" && k !== "loc").map(([, v]) => v);

const STORES = new Set(["dyn.keySet", "dyn.keySetSloppy", "sym.anySet", "sym.anySetSloppy"]);
const LOOPS = new Set(["for", "forOf", "while", "doWhile"]);
/** Expression kinds that run nothing of the program's but what the run-time test sees (an accessor, a conversion). */
const RUNS = new Set(["call", "callValue", "dynCall", "dynInvoke", "virtualCall", "new", "newValue", "dynNew", "closureNew", "closure", "assignExpr"]);

const varOf = (n: unknown): string | null => (isNode(n) && n.kind === "varRef" ? (n["localId"] as string) : null);
const nameOf = (key: unknown): string | null => {
  if (!isNode(key)) return null;
  if (key.kind === "strLit") return key["value"] as string;
  return key.kind === "dynFrom" ? nameOf(key["value"]) : null;
};
const unwrap = (n: unknown): Node | null => {
  if (!isNode(n)) return null;
  return n.kind === "dynFrom" || n.kind === "dynCheck" ? unwrap(n["value"]) : n;
};
/** `x[k]`, whatever k is: the dynamic read and the typed one. */
const elementOf = (n: unknown, arrays: ReadonlySet<string>): boolean => isNode(n) && ((n.kind === "dynKeyGet" && arrays.has(varOf(n["value"]) ?? "")) || (n.kind === "arrayGet" && arrays.has(varOf(n["arr"]) ?? "")));
/** The key or index node of an element read. */
const indexOf = (n: Node): unknown => (n.kind === "arrayGet" ? n["index"] : n["key"]);

function each(n: unknown, f: (node: Node) => void): void {
  if (Array.isArray(n)) {
    for (const x of n) each(x, f);
    return;
  }
  if (!isNode(n)) return;
  f(n);
  for (const c of children(n)) each(c, f);
}

/** Why the array held by `root` is not private to `fn` and property-read only, or null. */
function arrayEscapes(fn: IrFunction, root: string): string | null {
  if (root.startsWith("%g.")) return "the array is module state";
  if (fn.params.some((p) => p.localId === root)) return "the array is a parameter";
  const arrays = new Set([root]);
  const elements = new Set<string>();
  // aliases first: a compound store's receiver temporary, and `const p = a[i]`
  for (let grew = true; grew; ) {
    grew = false;
    each(fn.body, (n) => {
      if (n.kind !== "varDecl" && n.kind !== "assign") return;
      const id = n["localId"] as string;
      const from = n.kind === "varDecl" ? n["init"] : n["value"];
      const into = arrays.has(varOf(from) ?? "") ? arrays : elementOf(from, arrays) ? elements : null;
      if (into === null || into.has(id)) return;
      into.add(id);
      grew = true;
    });
  }
  let why: string | null = null;
  const fail = (s: string): void => void (why ??= s);
  const fresh = (v: unknown): boolean => {
    const u = unwrap(v);
    if (u === null) return v === null;
    if (u.kind === "unitLit" || u.kind === "dynArrNew" || u.kind === "arrayNewLen") return true;
    if ((u.kind === "arrayLit" || u.kind === "dynArrLit") && ((u["elems"] as unknown[] | undefined)?.length ?? 0) === 0) return true;
    return u.kind === "libCall" && (u["args"] as unknown[]).length === 0 && /null|undefined/i.test(u["fn"] as string);
  };
  const visit = (n: unknown, parent: string): void => {
    if (why !== null) return;
    if (Array.isArray(n)) {
      for (const x of n) visit(x, parent);
      return;
    }
    if (typeof n === "string") {
      if (arrays.has(n) || elements.has(n)) fail(`named by a ${parent}`);
      return;
    }
    if (!isNode(n)) return;
    const k = n.kind ?? parent;
    if (k === "libCall" && STORES.has(n["fn"] as string)) {
      const args = n["args"] as unknown[];
      if (arrays.has(varOf(args[0]) ?? "")) return visit(args.slice(1), k);
    }
    if (k === "arraySet" && arrays.has(varOf(n["arr"]) ?? "")) return visit([n["index"], n["value"]], k);
    if (k === "dynKeyGet") {
      const inner = n["value"];
      // a[i].name, p.name, a.length
      if (elementOf(inner, arrays) && nameOf(n["key"]) !== null) return visit(indexOf(inner as Node), k);
      if (elements.has(varOf(inner) ?? "") && nameOf(n["key"]) !== null) return;
      if (arrays.has(varOf(inner) ?? "") && nameOf(n["key"]) === "length") return;
      if (elementOf(n, arrays)) return fail(`an element leaves through a ${parent}`);
    }
    // the typed reads of a field: a[i].name, p.name
    if (k === "fieldGet" || k === "recordGet") {
      const obj = n["obj"];
      if (elementOf(obj, arrays)) return visit(indexOf(obj as Node), k);
      if (elements.has(varOf(obj) ?? "")) return;
    }
    if (k === "arrayGet" && elementOf(n, arrays)) return fail(`an element leaves through a ${parent}`);
    if (k === "arrIntrinsic" && n["method"] === "length" && arrays.has(varOf(n["receiver"] ?? n["arr"]) ?? "")) return;
    if (k === "varDecl" || k === "assign") {
      const id = n["localId"] as string;
      const from = k === "varDecl" ? n["init"] : n["value"];
      if (arrays.has(id)) {
        if (arrays.has(varOf(from) ?? "") || fresh(from)) return;
        return fail(`the array is assigned from ${unwrap(from)?.kind ?? "nothing"}`);
      }
      if (elements.has(id)) {
        if (elementOf(from, arrays)) return visit(indexOf(from as Node), k);
        if (from === null || fresh(from)) return;
        return fail("an element alias is assigned something else");
      }
    }
    if (k === "varRef") {
      const id = n["localId"] as string;
      if (arrays.has(id)) return fail(`the array leaves through a ${parent}`);
      if (elements.has(id)) return fail(`an element leaves through a ${parent}`);
      return;
    }
    for (const c of children(n)) visit(c, k);
  };
  visit(fn.body, "body");
  return why;
}

/** The first thing below `n` that does more than read a value, or null. */
function more(n: unknown): string | null {
  let why: string | null = null;
  each(n, (x) => {
    if (why !== null || x.kind === undefined) return;
    if (RUNS.has(x.kind)) why = x.kind;
    else if (x.kind === "libCall" && !/^dyn\.(add|str|toStr|string|num|idx|get|null|undefined)/i.test(x["fn"] as string)) why = `libCall ${x["fn"] as string}`;
  });
  return why;
}

/** How the callee uses each parameter: by the names it reads from it (the key holds those values), or as a value (the key holds it, primitives only). */
function keyOf(callee: IrFunction): string {
  return callee.params
    .map((p) => {
      const id = p.localId;
      const names = new Set<string>();
      let asValue = false;
      const visit = (n: unknown, inTest: boolean): void => {
        if (Array.isArray(n)) {
          for (const x of n) visit(x, inTest);
          return;
        }
        if (typeof n === "string") {
          if (n === id) asValue = true;
          return;
        }
        if (!isNode(n)) return;
        if (n.kind === "dynKeyGet" && varOf(n["value"]) === id && nameOf(n["key"]) !== null) {
          names.add(nameOf(n["key"])!);
          return;
        }
        if (n.kind === "varRef") {
          if (n["localId"] === id && !inTest) asValue = true;
          return;
        }
        if (n.kind === "toBool" || n.kind === "dynTruthy") return visit(children(n), true);
        if (n.kind === "if" || n.kind === "cond" || n.kind === "ternary") {
          visit(n["cond"], true);
          return visit(Object.entries(n).filter(([k]) => k !== "cond" && k !== "type" && k !== "loc").map(([, v]) => v), false);
        }
        for (const c of children(n)) visit(c, inTest && n.kind !== "call");
      };
      visit(callee.body, false);
      return !asValue && names.size > 0 ? `fields(${[...names].join(",")})` : "value";
    })
    .join(",");
}

export function callReuseReport(mod: IrModule): string[] {
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const lines: string[] = [];
  const seen = new Set<string>();
  let loops = 0;
  let good = 0;
  let miss = 0;
  const roots = new Set<string>();
  for (const fn of mod.functions) {
    const stmts = (list: unknown, body: unknown[] | null): void => {
      if (Array.isArray(list)) {
        for (const x of list) stmts(x, body);
        return;
      }
      if (!isNode(list)) return;
      const k = list.kind;
      if (k !== undefined && LOOPS.has(k)) {
        loops++;
        stmts(list["body"], list["body"] as unknown[]);
        return;
      }
      if (body !== null) site(list, body);
      for (const c of children(list)) stmts(c, body);
    };
    /** A store into an array element of a call's result, inside the loop whose body is `body`. */
    const site = (n: Node, body: unknown[]): void => {
      let arr: unknown;
      let value: unknown;
      if (n.kind === "libCall" && STORES.has(n["fn"] as string)) {
        const args = n["args"] as unknown[];
        arr = args[0];
        value = args[args.length - 1];
      } else if (n.kind === "arraySet") {
        arr = n["arr"];
        value = n["value"];
      } else return;
      const call = unwrap(value);
      if (call === null || (call.kind !== "call" && call.kind !== "dynCall" && call.kind !== "callValue")) return;
      const callee = call.kind === "call" ? (call["callee"] as string) : "(a function value)";
      const loc = (n.loc ?? call.loc) as (SrcLoc & { file?: string; start?: number }) | undefined;
      const where = `${loc?.file ?? "?"}@${loc?.start ?? "?"} in ${fn.name} -> ${callee}`;
      if (seen.has(where)) return;
      seen.add(where);
      const reasons: string[] = [];
      const root = varOf(arr);
      if (root === null) reasons.push(`the array is a ${unwrap(arr)?.kind ?? "?"}, not a local`);
      else {
        // a compound store goes through a receiver temporary: judge the array it copies
        let real = root;
        each(fn.body, (x) => {
          if ((x.kind === "varDecl" || x.kind === "assign") && x["localId"] === root) real = varOf(x.kind === "varDecl" ? x["init"] : x["value"]) ?? real;
        });
        const why = arrayEscapes(fn, real);
        if (why !== null) reasons.push(why);
      }
      const argWhy = more([call["args"], call.kind === "call" ? null : call["callee"]]);
      if (argWhy !== null) reasons.push(`an argument runs a ${argWhy}`);
      let calls = 0;
      each(body, (x) => {
        if (x.kind !== undefined && RUNS.has(x.kind)) calls++;
      });
      if (calls > 1) reasons.push(`the loop body has ${calls} calls`);
      let other: string | null = null;
      each(body, (x) => {
        if (x.kind === "libCall" && !STORES.has(x["fn"] as string)) other ??= more(x);
        if (x.kind === "fieldSet" || x.kind === "recordSet" || x.kind === "throw" || x.kind === "return") other ??= x.kind;
      });
      if (other !== null) reasons.push(`the loop body also does ${other}`);
      const target = call.kind === "call" ? byName.get(callee) : undefined;
      if (reasons.length === 0) {
        good++;
        if (target !== undefined) roots.add(target.name);
        lines.push(`CALLREUSE qualifies ${where} key=[${target === undefined ? "function value,arguments" : keyOf(target)}]`);
      } else {
        miss++;
        lines.push(`CALLREUSE miss ${where}: ${reasons.join("; ")}`);
      }
    };
    stmts(fn.body, null);
  }
  // what a marking pass has to judge: everything the callees of the qualifying sites can run through direct calls and the closures they make
  for (const root of roots) {
    const reach = new Set<string>([root]);
    const ops = new Map<string, number>();
    const note = (o: string): void => void ops.set(o, (ops.get(o) ?? 0) + 1);
    for (const name of reach) {
      each(byName.get(name)?.body ?? [], (x) => {
        if (x.kind === undefined) return;
        const target = x.kind === "call" ? x["callee"] : x.kind === "closureNew" || x.kind === "closure" ? x["fnName"] : undefined;
        if (typeof target === "string" && byName.has(target)) reach.add(target);
        if (x.kind === "libCall") note(`libCall:${x["fn"] as string}`);
        else if (x.kind === "dynInvoke") note(`invoke:${x["method"] as string}`);
        else note(x.kind);
      });
    }
    lines.push(`CALLREUSE reach ${root}: functions=${reach.size} [${[...reach].join(" ")}]`);
    lines.push(`CALLREUSE ops ${root}: ${[...ops].sort((a, b) => a[0].localeCompare(b[0])).map(([o, n]) => `${o}=${n}`).join(" ")}`);
  }
  lines.push(`CALLREUSE summary loops=${loops} sites=${good + miss} qualify=${good} miss=${miss}`);
  return lines;
}
