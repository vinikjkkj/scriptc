/* charCodeAt IN A LOOP. A string value is UTF-8 plus a side index, so each scr_str_char_code_at call finds the string's index entry and
 * compares its UTF-16 length with its byte length before it can load the byte. Inside a loop whose string local nothing writes, that answer
 * is the same on every iteration: this pass asks it once before the loop (str.asciiSpan: the length of an all-ASCII string, else 0) and
 * marks the calls with the local holding it. A marked call loads the byte while 0 <= index < span and takes the ordinary call for every
 * other index (negative, NaN, past the end) and for every string that is not ASCII, so nothing observable changes. Bodies that suspend are
 * left alone: a local added here would have to live in their frame. */
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt } from "./nodes.js";
import { F64, STRING } from "./nodes.js";

type Obj = Record<string, unknown>;
const LOOPS: ReadonlySet<unknown> = new Set(["for", "while", "doWhile"]);

function walk(n: unknown, visit: (o: Obj) => void): void {
  if (n === null || typeof n !== "object") return;
  if (Array.isArray(n)) {
    for (const x of n) walk(x, visit);
    return;
  }
  const o = n as Obj;
  visit(o);
  for (const key in o) if (key !== "loc" && key !== "type") walk(o[key], visit);
}

/** The unmarked charCodeAt calls of one loop, by the local they read, for the locals the loop mentions only as a read (any other
 * appearance of the id, as a declaration, an assignment or an increment, keeps the call). */
function candidates(loop: Obj, locals: ReadonlyMap<string, IrLocal>): Map<string, Obj[]> {
  const calls = new Map<string, Obj[]>();
  const written = new Set<unknown>();
  walk(loop, (o) => {
    if (o["kind"] !== "varRef") {
      for (const key in o) if (key !== "value" && typeof o[key] === "string") written.add(o[key]);
    }
    if (o["kind"] !== "strIntrinsic" || o["method"] !== "charCodeAt" || o["asciiSpan"] !== undefined) return;
    const receiver = o["receiver"] as Obj;
    if (receiver["kind"] !== "varRef") return;
    const id = receiver["localId"] as string;
    const local = locals.get(id);
    if (local === undefined || local.boxed === true || local.type.kind !== "string") return;
    const list = calls.get(id);
    if (list === undefined) calls.set(id, [o]);
    else list.push(o);
  });
  for (const id of calls.keys()) if (written.has(id)) calls.delete(id);
  return calls;
}

function hoist(fn: IrFunction): void {
  const locals = new Map<string, IrLocal>(fn.locals.map((l) => [l.id, l]));
  let next = 0;
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (!Array.isArray(n)) {
      const o = n as Obj;
      for (const key in o) if (key !== "loc" && key !== "type") visit(o[key]);
      return;
    }
    for (let i = 0; i < n.length; i++) {
      const stmt = n[i] as Obj | null;
      if (stmt !== null && typeof stmt === "object" && LOOPS.has(stmt["kind"])) {
        const loc = (stmt as unknown as IrStmt).loc;
        for (const [id, calls] of candidates(stmt, locals)) {
          const span: IrLocal = { id: `%asciiSpan.${next}`, name: `%asciiSpan${next}`, type: F64, mutable: false };
          next++;
          fn.locals.push(span);
          const receiver: IrExpr = { kind: "varRef", localId: id, type: STRING, loc };
          const init: IrExpr = { kind: "libCall", fn: "str.asciiSpan", args: [receiver], type: F64, loc };
          n.splice(i++, 0, { kind: "varDecl", localId: span.id, init, loc } satisfies IrStmt);
          for (const call of calls) call["asciiSpan"] = span.id;
        }
      }
      visit(n[i]);
    }
  };
  visit(fn.body);
}

export function strAsciiSpanPass(mod: IrModule): void {
  if (process.env["SCRIPTC_ASCII_SPAN"] === "0") return;
  for (const fn of mod.functions) if (fn.async !== true && fn.generator === undefined) hoist(fn);
}
