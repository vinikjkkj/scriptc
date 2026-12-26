/* LAB ONLY (dynmysql): which fields and parameters of mysql2's classes end up untyped, and what is assigned to them. */
import type { IrModule, IrType } from "./nodes.js";

const WANT = /(^|[._%])(PacketParser|Packet|BaseConnection|Connection|PoolConnection|Command|Query|Execute|TextRow|ColumnDefinition)$/;

const show = (t: IrType | undefined): string => {
  if (t === undefined) return "?";
  const x = t as unknown as Record<string, unknown>;
  return `${t.kind}${x["className"] !== undefined ? ":" + String(x["className"]) : ""}${x["shapeId"] !== undefined ? ":" + String(x["shapeId"]) : ""}${x["unionId"] !== undefined ? ":" + String(x["unionId"]) : ""}`;
};
/** What an assigned value is, looking through the boxing into the slot. */
const origin = (e: unknown): string => {
  const v = e as { kind?: string; value?: unknown; type?: IrType; fn?: string; callee?: unknown; className?: string; field?: string; localId?: string };
  if (v === null || typeof v !== "object") return "?";
  if (v.kind === "dynFrom") return `boxed(${origin(v.value)})`;
  const extra = v.kind === "libCall" ? v.fn : v.kind === "call" ? String(v.callee) : v.kind === "fieldGet" ? `${v.className}.${v.field}` : v.kind === "varRef" ? v.localId : "";
  return `${v.kind}${extra ? " " + extra : ""}:${show(v.type)}`;
};

export function labCensus(mod: IrModule): void {
  if (process.env["SCRIPTC_CENSUS"] === undefined) return;
  const out = (s: string): void => console.error(`CENSUS ${s}`);
  const classes = (mod.classes ?? []).filter((c) => WANT.test(c.name));
  const names = new Set(classes.map((c) => c.name));
  out(`classes ${(mod.classes ?? []).length}, wanted ${classes.length}; sample ${(mod.classes ?? []).slice(0, 8).map((c) => c.name).join(" ")}`);
  const sets = new Map<string, Map<string, number>>();
  const calls = new Map<string, Map<string, number>>();
  const closures = new Map<string, number>();
  const bump = (m: Map<string, Map<string, number>>, k: string, v: string): void => {
    const inner = m.get(k) ?? new Map<string, number>();
    inner.set(v, (inner.get(v) ?? 0) + 1);
    m.set(k, inner);
  };
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const walk = (n: unknown, fn: string): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x, fn);
      return;
    }
    const o = n as Record<string, unknown>;
    if (o["kind"] === "fieldSet" && typeof o["className"] === "string" && names.has(o["className"])) {
      bump(sets, `${o["className"]}.${String(o["field"])}`, `${origin(o["value"])} in ${fn}`);
    } else if (o["kind"] === "call" && typeof o["callee"] === "string" && byName.has(o["callee"])) {
      (o["args"] as unknown[]).forEach((a, i) => bump(calls, `${String(o["callee"])}#${i}`, origin(a)));
    } else if (o["kind"] === "closure" && typeof o["fnName"] === "string") {
      closures.set(o["fnName"], (closures.get(o["fnName"]) ?? 0) + 1);
    }
    for (const [k, v] of Object.entries(o)) if (k !== "type" && k !== "loc") walk(v, fn);
  };
  for (const f of mod.functions) walk(f.body, f.name);
  // Fresh object literals handed straight to a function value (sinking candidates).
  const lits = (n: unknown, fn: string): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) lits(x, fn);
      return;
    }
    const o = n as Record<string, unknown>;
    if (o["kind"] === "callValue" || o["kind"] === "dynCall" || o["kind"] === "dynInvoke") {
      (o["args"] as unknown[]).forEach((a, i) => {
        let v = a as Record<string, unknown>;
        while (v["kind"] === "dynFrom") v = v["value"] as Record<string, unknown>;
        if (v["kind"] !== "recordLit" && v["kind"] !== "dynObjLit") return;
        const l = (v["loc"] ?? o["loc"]) as { file?: string; line?: number; start?: number } | undefined;
        const keys = JSON.stringify(v, (k, x) => (k === "type" || k === "loc" || k === "value" ? undefined : x));
        const nm = [...keys.matchAll(/"(?:name|key)":"([^"]*)"/g)].map((m) => m[1]).slice(0, 14);
        out(`lit ${String(o["kind"])} arg${i} ${String(v["kind"])} in ${fn} at ${JSON.stringify(l)} {${nm.join(",")}}`);
      });
    }
    for (const [k, v] of Object.entries(o)) if (k !== "type" && k !== "loc") lits(v, fn);
  };
  for (const f of mod.functions) lits(f.body, f.name);
  const top = (m: Map<string, number> | undefined, n: number): string =>
    m === undefined ? "(never)" : [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} x${v}`).join(" | ");
  for (const c of classes) {
    out(`class ${c.name}`);
    const fields = (c as unknown as { fields: { name: string; type: IrType }[] }).fields;
    for (const f of fields) out(`  field ${c.name}.${f.name} ${show(f.type)} <= ${top(sets.get(`${c.name}.${f.name}`), 6)}`);
    for (const fn of mod.functions) {
      if (!fn.name.includes(`${c.name}.`)) continue;
      const ps = fn.params.map((p, i) => `${p.name}:${show(p.type)}${p.type.kind === "dyn" ? ` <= ${top(calls.get(`${fn.name}#${i}`), 4)}` : ""}`);
      out(`  fn ${fn.name} (${ps.join("; ")}) -> ${show(fn.returnType)}`);
    }
  }
}
