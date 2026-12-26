/* ONE MODULE-INIT CALL PER PATH. A `require` compiles to a call of the module's `%init.<i>`, which starts with `if (%loaded) return; %loaded = true;`. The flag is
 * set on entry and nothing ever clears it, so a call that is reached only after another call of the same init in the same function body does nothing at all,
 * whatever happened in between and even if the first one threw. Such calls are removed. The case that pays is `switch (x) { case Types.A: ... }` over a
 * required object: every case compare carried its own call.
 *
 * DOMINANCE, conservatively. A fact ("this init has been entered") flows forward only through what certainly runs: the statements of one list, the condition of an
 * `if` (into both arms and past it), the statements of a sequence expression, the left side of `&&`/`||`, both operands of a dyn scalar compare in order, and
 * the receiver of a keyed read. Every other node hands its children a copy of the facts and lets nothing back out, so a form this pass does not know costs only
 * the removal. An async module's init returns a promise and is not of type void: it is never touched. SCRIPTC_INITONCE=off keeps every call. */
import type { IrModule } from "./nodes.js";

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

export function initOncePass(mod: IrModule): void {
  if (process.env["SCRIPTC_INITONCE"] === "off") return;
  const guarded = new Set<string>();
  for (const f of mod.functions) {
    if (!f.name.startsWith("%init.")) continue;
    const head = (f.body as unknown as Node[])[0];
    const cond = head?.["kind"] === "if" ? (head["cond"] as Node) : undefined;
    if (cond?.["kind"] === "varRef" && String(cond["localId"]).endsWith("%loaded")) guarded.add(f.name);
  }
  if (guarded.size === 0) return;

  const initCall = (s: unknown): string | null => {
    if (!isNode(s) || s["kind"] !== "exprStmt") return null;
    const e = s["expr"] as Node;
    if (e["kind"] !== "call" || (e["type"] as Node)["kind"] !== "void") return null;
    const callee = e["callee"];
    return typeof callee === "string" && guarded.has(callee) && (e["args"] as unknown[]).length === 0 ? callee : null;
  };

  /** A statement list run in order; `seen` grows with what certainly ran. */
  const list = (stmts: unknown[], seen: Set<string>): void => {
    let out = 0;
    for (const s of stmts) {
      const init = initCall(s);
      if (init !== null) {
        if (seen.has(init)) continue;
        seen.add(init);
      } else walk(s, seen);
      stmts[out++] = s;
    }
    stmts.length = out;
  };

  const walk = (v: unknown, seen: Set<string>): void => {
    if (Array.isArray(v)) {
      // A list of statements or of expressions outside the known forms: each may or may not run after its neighbour.
      if (v.some((x) => initCall(x) !== null)) list(v, new Set(seen));
      else for (const x of v) walk(x, new Set(seen));
      return;
    }
    if (!isNode(v)) return;
    switch (v["kind"]) {
      case "exprStmt":
        walk(v["expr"], seen);
        return;
      case "if":
        walk(v["cond"], seen);
        list(v["then"] as unknown[], new Set(seen));
        if (v["else_"] !== null && v["else_"] !== undefined) list(v["else_"] as unknown[], new Set(seen));
        return;
      case "seqExpr":
        list(v["stmts"] as unknown[], seen);
        walk(v["result"], seen);
        return;
      case "logical":
        walk(v["left"], seen);
        walk(v["right"], new Set(seen));
        return;
      case "dynScalarEq":
        walk(v["left"], seen);
        walk(v["right"], seen);
        return;
      case "dynKeyGet":
        walk(v["value"], seen);
        walk(v["key"], new Set(seen));
        return;
      default:
        for (const k of Object.keys(v)) if (k !== "type" && k !== "loc") walk(v[k], new Set(seen));
    }
  };

  for (const f of mod.functions) list(f.body as unknown as unknown[], new Set());
}
