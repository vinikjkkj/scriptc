/**
 * The attached flags of a CommonJS require cycle (program.ts cycleExportPlanOf): the statement that puts a class (or a member beside one) on
 * `exports` raises a flag, and a read from inside the cycle tests it, so a read that runs first answers as Node does (undefined, or Node's
 * TypeError). Only programs with such a cycle emit any of it.
 */

import * as ts from "../ts7/adapter.js";
import { cycleExportPlanOf, locOf, type CycleExportCheck } from "../program.js";
import { BOOL, DYN, IrExpr, IrStmt, IrType, STRING, UNDEFINED_T, VOID, type SrcLoc } from "../../ir/nodes.js";
import type { Lowerer } from "./lowerer.js";
import { newFnCtx } from "./lowerer.js";

const flags = new WeakMap<Lowerer, Map<string, string>>();

function flagOf(L: Lowerer, key: string): string {
  let byKey = flags.get(L);
  if (byKey === undefined) flags.set(L, (byKey = new Map()));
  let id = byKey.get(key);
  if (id === undefined) {
    id = `%g.cyc${byKey.size}%attached`;
    byKey.set(key, id);
    L.globalsList.push({ id, name: "%attached", type: BOOL, mutable: true });
  }
  return id;
}

/** `%cyccheck(attached, message)`: throws Node's TypeError when the export is not there yet. */
function checkFnOf(L: Lowerer, loc: SrcLoc): string {
  const name = "%cyccheck";
  if (L.liftedFns.some((f) => f.name === name)) return name;
  const fnCtx = newFnCtx(true, null, null, VOID);
  L.fnStack.push(fnCtx);
  try {
    const errT: IrType = { kind: "object", className: "%TypeError" };
    const err = L.declareHiddenLocal("%cycerr", errT);
    L.liftedFns.push({
      name,
      params: [{ localId: "ok.0", name: "ok", type: BOOL }, { localId: "msg.0", name: "msg", type: STRING }],
      returnType: VOID,
      locals: [...L.ctx.locals, { id: "ok.0", name: "ok", type: BOOL, mutable: false }, { id: "msg.0", name: "msg", type: STRING, mutable: false }],
      body: [{
        kind: "if",
        cond: { kind: "varRef", localId: "ok.0", type: BOOL, loc },
        then: [],
        else_: [
          { kind: "varDecl", localId: err.id, init: { kind: "libCall", fn: "error.new", args: [{ kind: "varRef", localId: "msg.0", type: STRING, loc }], type: errT, loc }, loc },
          { kind: "throw", value: { kind: "varRef", localId: err.id, type: errT, loc }, loc },
        ],
        loc,
      }],
      loc,
    });
  } finally {
    L.fnStack.pop();
  }
  return name;
}

/** The statements that raise the flags of an attaching statement, or null. */
export function cycleAttachStmts(L: Lowerer, stmt: ts.Statement): IrStmt[] | null {
  const keys = cycleExportPlanOf(L.program).attaches.get(stmt);
  if (keys === undefined) return null;
  const loc = locOf(stmt);
  return [...keys].map((key): IrStmt => ({ kind: "assign", localId: flagOf(L, key), value: { kind: "boolLit", value: true, type: BOOL, loc }, loc }));
}

const wrapping = new WeakSet<ts.Node>();

/** Lowers `node` through `lower`, with the tests its cycle reads need. */
export function withCycleChecks(L: Lowerer, node: ts.Expression, lower: () => IrExpr): IrExpr {
  const checks = cycleExportPlanOf(L.program).checks.get(node);
  if (checks === undefined || wrapping.has(node)) return lower();
  wrapping.add(node);
  try {
    const loc = locOf(node);
    const attached = (c: CycleExportCheck): IrExpr => ({ kind: "varRef", localId: flagOf(L, c.key), type: BOOL, loc });
    const text = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
    const test = checks[0]!;
    if (test.form === "typeof") return { kind: "ternary", cond: attached(test), then: lower(), else_: text("undefined"), type: STRING, loc };
    if (test.form === "isUndefined" || test.form === "isDefined") {
      const answer: IrExpr = { kind: "boolLit", value: test.form === "isUndefined", type: BOOL, loc };
      return { kind: "ternary", cond: attached(test), then: lower(), else_: answer, type: BOOL, loc };
    }
    if (test.form === "optionalCall") {
      const value = lower();
      const absent: IrExpr = { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc };
      return { kind: "ternary", cond: attached(test), then: L.coerceToExpected(value, DYN), else_: absent, type: DYN, loc };
    }
    const fn = checkFnOf(L, loc);
    const stmts: IrStmt[] = checks.map((c): IrStmt => ({ kind: "exprStmt", expr: { kind: "call", callee: fn, args: [attached(c), text(c.message)], type: VOID, loc }, loc }));
    const value = lower();
    // The callee is read, and retained, ahead of the test: its empty slot must survive that read.
    for (const c of checks) {
      const slot = c.callee !== undefined && ts.isIdentifier(c.callee.name) ? L.globalOf(c.callee.name) : null;
      if (slot !== null) slot.unattached = true;
    }
    if (test.form === "guard") return { kind: "seqExpr", stmts, result: value, type: value.type, loc };
    // After the last argument: JavaScript evaluates the arguments before it finds there is nothing to call.
    const held = L.declareHiddenLocal("%cycarg", value.type);
    return { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: held.id, init: value, loc }, ...stmts], result: { kind: "varRef", localId: held.id, type: value.type, loc }, type: value.type, loc };
  } finally {
    wrapping.delete(node);
  }
}
