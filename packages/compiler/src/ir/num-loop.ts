/* NUMBER LOOP: `while (end - start >= 3) { ...; start += n }` where `start` and `end` are dynamic locals that hold numbers.
 *
 * The loop gets a second, whole copy in front of it in which the two are f64 locals, entered when both hold numbers. Every other operation of
 * the body is the same, and a use that needs the dynamic value boxes it there. The loop as written stays behind the copy and runs from
 * wherever the copy stopped: after a normal end its condition is already false.
 *
 * The copy stops early in one place only, at the `+=`, when what is added is not a number: it makes the full dynamic addition, leaves the
 * result in the local and breaks. Nothing is run twice.
 *
 * WHAT QUALIFIES, all of it required (anything else is left as it is):
 *  - the loop has no label, is in no `try`, and its condition compares numbers made of literals, `+`, `-` and dynamic locals read as numbers;
 *  - each of those locals is plain (not captured by a closure, not a global), and the body writes it only with `+=`, as the last thing an
 *    iteration does (reached through trailing `if` arms and blocks), or does not write it at all;
 *  - at least one of them is written;
 *  - the body has no `break`, `continue`, `await`, `yield` or `try`, and no closure in it captures one of those locals. */
import { appendFileSync } from "node:fs";
import { BOOL, DYN, F64, type IrExpr, type IrFunction, type IrModule, type IrStmt, type SrcLoc } from "./nodes.js";

type Node = Record<string, unknown>;

const REFUSED: ReadonlySet<string> = new Set(["break", "continue", "awaitExpr", "awaitUnionExpr", "yieldExpr", "tryCatch"]);
const COMPARES: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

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

/** The dynamic locals a number expression reads, or false when it holds anything else. */
function numberReads(e: Node, into: Set<string>): boolean {
  if (e["kind"] === "numLit") return true;
  if (e["kind"] === "bin" && (e["op"] === "+" || e["op"] === "-")) return numberReads(e["left"] as Node, into) && numberReads(e["right"] as Node, into);
  if (e["kind"] !== "libCall" || e["fn"] !== "dyn.toNumber") return false;
  const x = (e["args"] as Node[])[0]!;
  if (x["kind"] !== "varRef") return false;
  into.add(x["localId"] as string);
  return true;
}

/** `id += added`: the added expression, or null when `st` is something else. */
function addedBy(st: IrStmt, id: string): IrExpr | null {
  if (st.kind !== "assign" || st.localId !== id) return null;
  const v = st.value as unknown as Node;
  if (v["kind"] !== "libCall" || v["fn"] !== "dyn.add") return null;
  const [l, r] = v["args"] as [Node, Node];
  return l["kind"] === "varRef" && l["localId"] === id ? (r as unknown as IrExpr) : null;
}

/** The assignments that end an iteration: the last statement, or the last ones of the arms of a trailing `if` or block. */
function tails(stmts: IrStmt[], into: Set<IrStmt>): void {
  const last = stmts[stmts.length - 1];
  if (last === undefined) return;
  if (last.kind === "if") {
    tails(last.then, into);
    if (last.else_ !== null) tails(last.else_, into);
  } else if (last.kind === "block") {
    tails(last.body, into);
  } else if (last.kind === "assign") {
    into.add(last);
  }
}

interface Plan {
  /** The dynamic locals of the condition. */
  locals: string[];
  written: ReadonlySet<string>;
}

function plan(fn: IrFunction, loop: IrStmt & { kind: "while" }): Plan | null {
  if (loop.labels !== undefined) return null;
  const cond = loop.cond as unknown as Node;
  if (cond["kind"] !== "bin" || !COMPARES.has(cond["op"] as string)) return null;
  const reads = new Set<string>();
  if (!numberReads(cond["left"] as Node, reads) || !numberReads(cond["right"] as Node, reads) || reads.size === 0) return null;
  for (const id of reads) {
    const l = fn.locals.find((x) => x.id === id);
    if (l === undefined || l.type.kind !== "dyn" || l.boxed === true || l.tdz === true) return null;
    if ((fn.captures ?? []).some((c) => c.localId === id)) return null;
  }
  const ends = new Set<IrStmt>();
  tails(loop.body, ends);
  const written = new Set<string>();
  let refused = false;
  visit(loop.body, (rec) => {
    const kind = rec["kind"] as string;
    if (REFUSED.has(kind)) refused = true;
    // A closure is made in both copies alike; one that holds an offset would need the dynamic local itself.
    if (kind === "closure" && (rec["captures"] as string[]).some((c) => reads.has(c))) refused = true;
    const id = rec["localId"] as string;
    if (typeof id !== "string" || !reads.has(id)) return;
    if (kind === "varRef") {
      if (rec["nullTest"] !== undefined) refused = true;
    } else if (kind === "assign" && ends.has(rec as unknown as IrStmt) && addedBy(rec as unknown as IrStmt, id) !== null) {
      written.add(id);
    } else {
      refused = true;
    }
  });
  return refused || written.size === 0 ? null : { locals: [...reads], written };
}

let copies = 0;

function rewrite(fn: IrFunction, loop: IrStmt & { kind: "while" }, p: Plan): IrStmt {
  const loc: SrcLoc = loop.loc;
  const n = copies++;
  const ref = (localId: string, type: IrExpr["type"]): IrExpr => ({ kind: "varRef", localId, type, loc }) as IrExpr;
  const box = (value: IrExpr): IrExpr => ({ kind: "dynFrom", value, type: DYN, loc }) as IrExpr;
  const num = (value: IrExpr): IrExpr => ({ kind: "dynCheck", value, type: F64, loc }) as IrExpr;
  const isNum = (value: IrExpr): IrExpr => ({ kind: "dynTest", test: "number", value, type: BOOL, loc }) as IrExpr;
  const set = (localId: string, value: IrExpr): IrStmt => ({ kind: "assign", localId, value, loc }) as IrStmt;
  const declare = (id: string, type: IrExpr["type"]): string => {
    fn.locals.push({ id, name: id, type, mutable: true });
    return id;
  };
  const typed = new Map(p.locals.map((id) => [id, declare(`${id}.n${n}`, F64)]));
  const whole = declare(`whole.n${n}`, BOOL);
  const flag = (value: boolean): IrExpr => ({ kind: "boolLit", value, type: BOOL, loc }) as IrExpr;

  /** A node of the copy: the typed local wherever the dynamic one was read. */
  const copy = (node: unknown): unknown => {
    if (node === null || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.flatMap((el) => [copy(el)]);
    const rec = node as Node;
    if (rec["kind"] === "assign" && typed.has(rec["localId"] as string)) {
      const id = rec["localId"] as string;
      const st = node as IrStmt & { kind: "assign" };
      const added = copy(addedBy(st, id)) as IrExpr;
      const f = typed.get(id)!;
      const plus = (r: IrExpr): IrExpr => ({ kind: "bin", op: "+", left: ref(f, F64), right: r, type: F64, loc }) as IrExpr;
      if (added.type.kind === "f64") return set(f, plus(added));
      const t = declare(`added.n${copies++}`, DYN);
      const full = { ...(st.value as unknown as Node), args: [box(ref(f, F64)), ref(t, DYN)] } as unknown as IrExpr;
      return {
        kind: "block",
        loc,
        body: [
          { kind: "varDecl", localId: t, init: added, loc },
          {
            kind: "if",
            loc,
            cond: isNum(ref(t, DYN)),
            then: [set(f, plus(num(ref(t, DYN))))],
            else_: [set(id, full), set(whole, flag(false)), { kind: "break", loc }],
          },
        ],
      };
    }
    if (rec["kind"] === "varRef" && typed.has(rec["localId"] as string)) return box(ref(typed.get(rec["localId"] as string)!, F64));
    const out: Node = {};
    for (const [k, v] of Object.entries(rec)) out[k] = k === "type" || k === "loc" ? v : copy(v);
    // What only boxed to unbox again reads the typed local directly.
    const inner =
      out["kind"] === "libCall" && out["fn"] === "dyn.toNumber" ? (out["args"] as Node[])[0] : out["kind"] === "dynCheck" && (out["type"] as { kind: string }).kind === "f64" ? (out["value"] as Node) : undefined;
    if (inner !== undefined && inner["kind"] === "dynFrom") {
      const v = inner["value"] as Node;
      if (v["kind"] === "varRef" && [...typed.values()].includes(v["localId"] as string)) return v;
    }
    return out;
  };

  const back = [...p.written].map((id) => set(id, box(ref(typed.get(id)!, F64))));
  let entry: IrStmt[] = [
    ...p.locals.map((id) => set(typed.get(id)!, num(ref(id, DYN)))),
    set(whole, flag(true)),
    { kind: "while", cond: copy(loop.cond) as IrExpr, body: copy(loop.body) as IrStmt[], loc } as IrStmt,
    { kind: "if", cond: ref(whole, BOOL), then: back, else_: null, loc } as IrStmt,
  ];
  for (const id of p.locals) entry = [{ kind: "if", cond: isNum(ref(id, DYN)), then: entry, else_: null, loc } as IrStmt];
  return { kind: "block", loc, body: [...entry, { ...loop }] } as IrStmt;
}

export function numLoopPass(mod: IrModule): void {
  for (const fn of mod.functions) {
    const found: (IrStmt & { kind: "while" })[] = [];
    const walk = (n: unknown): void => {
      if (n === null || typeof n !== "object") return;
      if (Array.isArray(n)) {
        for (const el of n) walk(el);
        return;
      }
      const rec = n as Node;
      if (rec["kind"] === "tryCatch") return;
      for (const [k, v] of Object.entries(rec)) if (k !== "loc" && k !== "type") walk(v);
      if (rec["kind"] === "while") found.push(rec as unknown as IrStmt & { kind: "while" });
    };
    walk(fn.body);
    for (const loop of found) {
      const p = plan(fn, loop);
      const lg = process.env["NUMLOOP_LOG"];
      if (lg !== undefined && /executeStart|walk/.test(fn.name)) {
        const kinds: string[] = [];
        visit(loop.body, (r) => { if (REFUSED.has(r["kind"] as string) || r["kind"] === "closure" || r["kind"] === "assign" || r["kind"] === "assignExpr" || r["kind"] === "incDec") kinds.push(`${r["kind"]}:${String(r["localId"] ?? "")}:${String((r["captures"] as string[] | undefined) ?? "")}`); });
        appendFileSync(lg, `NUMLOOP ${fn.name} plan=${p === null ? "no" : "yes"} labels=${String(loop.labels)} cond=${JSON.stringify(loop.cond, (key, v: unknown) => (key === "loc" || key === "type" ? undefined : v))} locals=${JSON.stringify(fn.locals.filter((l) => /start|end/.test(l.id)))} kinds=${kinds.join(" ")}\n`);
      }
      if (p === null) continue;
      const next = rewrite(fn, loop, p) as unknown as Node;
      const node = loop as unknown as Node;
      for (const k of Object.keys(node)) delete node[k];
      Object.assign(node, next);
    }
  }
}
