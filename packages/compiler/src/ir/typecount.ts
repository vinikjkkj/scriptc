// LAB ONLY (typecount, never landed): wraps every untyped operand in a runtime probe and writes the site table.
import { writeFileSync } from "node:fs";
import type { IrModule, IrStmt, SrcLoc } from "./nodes.js";
import { DYN } from "./nodes.js";
import { mangleFunction } from "../backend/mangle.js";

type Node = Record<string, unknown> & { kind?: string; type?: { kind?: string }; fn?: string; args?: Node[]; loc?: SrcLoc };
const WRITES = new Set(["dyn.keySet", "dyn.keySetSloppy", "dyn.keySetLazy", "dyn.reflectSet", "dyn.defineProp", "dyn.reflectDefine", "sym.dynSet", "sym.dynSetSloppy", "sym.dynSetSelf", "sym.dynSetSelfSloppy"]);
const BINARY = /^dyn\.(add|lt|le|gt|ge|[a-zA-Z]*[Ee]q[a-zA-Z]*)$/;

export function typecountPass(mod: IrModule, tablePath: string): void {
  const rows: string[] = [];
  let next = 1;
  const seen = new WeakSet<object>();
  mod.functions.forEach((f, fnId) => {
    rows.push([0, "fn", fnId, mangleFunction(f.name), "", 0, ""].join("\t"));
    const site = (op: string, loc: SrcLoc | undefined, extra: string): number => {
      const id = next++;
      rows.push([id, op, fnId, mangleFunction(f.name), loc?.file ?? "", loc?.start ?? 0, extra].join("\t"));
      return id;
    };
    const num = (v: number, loc: SrcLoc): Node => ({ kind: "numLit", value: v, type: { kind: "f64" }, loc }) as unknown as Node;
    const probe = (x: Node, fn: string, id: number, loc: SrcLoc): Node =>
      ({ kind: "libCall", fn, args: [x, num(id, loc)], type: DYN, loc }) as unknown as Node;
    const isDyn = (x: unknown): x is Node => typeof x === "object" && x !== null && (x as Node).type?.kind === "dyn";
    const visit = (n: unknown): void => {
      if (typeof n !== "object" || n === null || seen.has(n)) return;
      seen.add(n);
      for (const v of Object.values(n)) visit(v);
      const e = n as Node;
      const loc = e.loc ?? f.loc;
      const wrap = (holder: Record<string, unknown>, key: string | number, op: string, extra = ""): void => {
        const x = holder[key as string];
        if (isDyn(x)) holder[key as string] = probe(x, "tc.probe", site(op, loc, extra), loc);
      };
      switch (e.kind) {
        case "dynKeyGet": {
          const k = e["key"] as Node;
          wrap(e, "value", "read", k.kind === "strLit" ? String(k["value"]).replace(/\s/g, "_").slice(0, 40) : "[computed]");
          break;
        }
        case "dynHasKey": wrap(e, "value", "has"); break;
        case "dynTest": wrap(e, "value", "test", String(e["test"])); break;
        case "dynCheck": wrap(e, "value", "conv", String(e.type?.kind)); break;
        case "dynScalarEq": wrap(e, isDyn(e["left"]) ? "left" : "right", "cmp"); break;
        case "dynCall": wrap(e, "callee", "call"); break;
        case "dynInvoke": wrap(e, "recv", "invoke", String(e["method"])); break;
        case "libCall": {
          const fn = e.fn ?? "";
          const args = e.args as unknown as Record<string, unknown>;
          if (fn.startsWith("tc.") || !(fn.startsWith("dyn.") || fn.startsWith("sym.dyn"))) break;
          const a = e.args ?? [];
          if (BINARY.test(fn) && a.length === 2 && isDyn(a[0]) && isDyn(a[1])) {
            const id = site(fn === "dyn.add" ? "arith" : "cmp", loc, fn);
            a[0] = probe(a[0], "tc.probeL", id, loc);
            a[1] = probe(a[1], "tc.probeR", id, loc);
          } else if (WRITES.has(fn)) {
            wrap(args, 0, "write", fn);
            if (a.length > 2) wrap(args, 2, "writeval", fn);
          } else wrap(args, 0, /toNumber|numberOf|toStr/.test(fn) ? "conv" : "lib", fn);
          break;
        }
        default:
      }
    };
    visit(f.body);
    const pre: Node[] = [{ kind: "exprStmt", expr: { kind: "libCall", fn: "tc.enter", args: [num(fnId, f.loc)], type: { kind: "void" }, loc: f.loc }, loc: f.loc } as unknown as Node];
    for (const p of f.params) {
      if (p.type.kind !== "dyn") continue;
      const ref = { kind: "varRef", localId: p.localId, type: DYN, loc: f.loc } as unknown as Node;
      pre.push({ kind: "exprStmt", expr: probe(ref, "tc.probe", site("param", f.loc, p.name), f.loc), loc: f.loc } as unknown as Node);
    }
    f.body = [...(pre as unknown as IrStmt[]), ...f.body];
  });
  writeFileSync(tablePath, rows.join("\n") + "\n");
}
