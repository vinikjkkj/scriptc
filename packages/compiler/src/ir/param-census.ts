/* lab/cpucore: SCRIPTC_PARAMCENSUS=<file> writes every refcounted parameter of the lowered program with the contexts its value is read in. Nothing
 * is decided here and nothing changes in the output: the classification (which parameters could be borrowed) is done on the file. */
import { writeFileSync } from "node:fs";
import { mangleFunction } from "../backend/mangle.js";
import type { IrModule } from "./nodes.js";

const SCALAR = new Set(["f64", "bool", "void", "undefinedT", "nullT"]);
/* A node that hands its operand's value on: the context that matters is the one above it. */
const PASS = new Set(["ternary", "nullish", "orDefault", "logical", "unionNarrow", "unionWrap", "upcast", "downcast", "optChain", "seqExpr", "promiseVoidWiden", "mapEraseView", "assignExpr"]);

export function writeParamCensus(mod: IrModule): void {
  const out = process.env["SCRIPTC_PARAMCENSUS"];
  if (!out) return;
  const asValue = new Set<string>();
  const virtualMethods = new Set<string>();
  const callSites = new Map<string, number>();
  const argKinds = new Map<string, Record<string, number>>();
  const fns: unknown[] = [];
  for (const fn of mod.functions) {
    const params = new Map(
      fn.params
        .filter((p) => !SCALAR.has(p.type.kind))
        .map((p) => [p.localId, { id: p.localId, name: p.name, type: p.type.kind, boxed: fn.locals.some((l) => l.id === p.localId && l.boxed === true), uses: {} as Record<string, number> }]),
    );
    const note = (id: unknown, ctx: string): void => {
      const p = typeof id === "string" ? params.get(id) : undefined;
      if (p) p.uses[ctx] = (p.uses[ctx] ?? 0) + 1;
    };
    const stack: { kind: string; prop: string; node: Record<string, unknown> }[] = [];
    const context = (): string => {
      const parts: string[] = [];
      for (let i = stack.length - 1; i >= 0 && parts.length < 5; i--) {
        const f = stack[i]!;
        let s = `${f.kind}.${f.prop}`;
        if (f.kind === "call") s += `:${String(f.node["callee"])}`;
        if (f.kind === "libCall") s += `:${String(f.node["fn"])}`;
        if (f.kind === "intrinsic" || f.kind.endsWith("Intrinsic")) s += `:${String(f.node["method"] ?? f.node["op"] ?? f.node["name"] ?? f.node["fn"] ?? "")}`;
        parts.push(s);
        if (!PASS.has(f.kind)) break;
      }
      return parts.join(" < ");
    };
    const walk = (n: unknown, prop: string): void => {
      if (n === null || typeof n !== "object") return;
      if (Array.isArray(n)) {
        n.forEach((x, i) => walk(x, prop === "args" ? `args[${i}]` : prop));
        return;
      }
      const rec = n as Record<string, unknown>;
      const kind = typeof rec["kind"] === "string" && "loc" in rec ? (rec["kind"] as string) : typeof rec["kind"] === "string" && "type" in rec ? (rec["kind"] as string) : undefined;
      if (kind === "varRef") {
        note(rec["localId"], context() || `.${prop}`);
        return;
      }
      if (kind === "assign" || kind === "assignExpr" || kind === "incDec" || kind === "forOf" || kind === "varDecl") note(rec["localId"], "WRITTEN");
      if (kind === "closure") {
        asValue.add(String(rec["fnName"]));
        for (const c of (rec["captures"] as string[] | undefined) ?? []) note(c, "CAPTURED");
      }
      if (kind === "virtualCall") virtualMethods.add(String(rec["method"]));
      if (kind === "call") {
        const callee = String(rec["callee"]);
        callSites.set(callee, (callSites.get(callee) ?? 0) + 1);
        ((rec["args"] as Record<string, unknown>[] | undefined) ?? []).forEach((a, i) => {
          const k = `${callee}#${i}`;
          const h = argKinds.get(k) ?? {};
          const ak = String(a?.["kind"]);
          h[ak] = (h[ak] ?? 0) + 1;
          argKinds.set(k, h);
        });
      }
      for (const key in rec) {
        if (key === "type" || key === "loc") continue;
        const child = rec[key];
        if (child === null || typeof child !== "object") continue;
        if (kind !== undefined) stack.push({ kind, prop: key, node: rec });
        walk(child, key);
        if (kind !== undefined) stack.pop();
      }
    };
    walk(fn.body, "body");
    fns.push({ name: fn.name, c: mangleFunction(fn.name), async: fn.async === true, gen: fn.generator !== undefined, captures: fn.captures?.length ?? 0, params: [...params.values()], allParams: fn.params.length });
  }
  writeFileSync(out, JSON.stringify({ functions: fns, asValue: [...asValue], virtualMethods: [...virtualMethods], callSites: Object.fromEntries(callSites), argKinds: Object.fromEntries(argKinds) }));
}
