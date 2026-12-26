// LAB (width-copy observers): for each width-copy site, does the narrowed shape reach an operation that sees members the type does not
// declare? Type based: a value of shape D can only sit in a slot whose type is or contains D, so "no" is a proof; "reaches" can mix
// unrelated values of the same shape.
import { readFileSync } from "node:fs";
import type { IrFunction } from "../../ir/nodes.js";

type Node = Record<string, unknown>;
interface Shapes { get(id: string): { fields: { name: string; type: unknown }[]; indexValue?: unknown } | undefined }
interface Site { fromId: string; toId: string; dropped: string[]; loc: { file: string; start: number } }

const HELPER_BODIES = /^%(obj\.|util\.|keylist\.|rec\.width|arr\.width|json)/;

export function observeCensus(functions: IrFunction[], shapes: Shapes, unions: { id: string; arms: unknown[] }[], sites: Site[]): void {
  const arms = new Map(unions.map((u) => [u.id, u.arms]));
  const memo = new Map<string, Set<string>>();
  const records = (t: unknown, out: Set<string>, seen: Set<string>): void => {
    if (t === null || typeof t !== "object") return;
    const o = t as Node;
    if (typeof o["shapeId"] === "string") {
      const id = o["shapeId"] as string;
      if (seen.has(id)) return;
      seen.add(id);
      out.add(id);
      const s = shapes.get(id);
      for (const f of s?.fields ?? []) records(f.type, out, seen);
      records(s?.indexValue, out, seen);
      return;
    }
    if (typeof o["unionId"] === "string") {
      const id = o["unionId"] as string;
      if (seen.has(id)) return;
      seen.add(id);
      for (const a of arms.get(id) ?? []) records(a, out, seen);
      return;
    }
    for (const v of Object.values(o)) if (Array.isArray(v)) v.forEach((x) => records(x, out, seen)); else records(v, out, seen);
  };
  const closure = (t: unknown): Set<string> => {
    const key = JSON.stringify(t);
    let r = memo.get(key);
    if (r === undefined) memo.set(key, (r = new Set()));
    else return r;
    records(t, r, new Set());
    return r;
  };
  // shape -> operation -> first places
  const observed = new Map<string, Map<string, Set<string>>>();
  const chain = new Map<string, Set<string>>();
  const lines = new Map<string, number[] | null>();
  const where = (loc: { file: string; start: number } | undefined, fn: string): string => {
    if (!loc) return fn;
    let l = lines.get(loc.file);
    if (l === undefined) {
      try {
        const text = readFileSync(loc.file, "utf8");
        l = [0];
        for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) l.push(i + 1);
      } catch {
        l = null;
      }
      lines.set(loc.file, l);
    }
    const short = loc.file.replace(/\\/g, "/").split("/").slice(-4).join("/");
    if (l === null) return `${short}@${loc.start}`;
    let lo = 0;
    let hi = l.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (l[m]! <= loc.start) lo = m;
      else hi = m - 1;
    }
    return `${short}:${lo + 1}`;
  };
  const note = (e: unknown, op: string, at: string): void => {
    const type = (e as Node | undefined)?.["type"];
    if (type === undefined) return;
    for (const id of closure(type)) {
      let m = observed.get(id);
      if (!m) observed.set(id, (m = new Map()));
      let s = m.get(op);
      if (!s) m.set(op, (s = new Set()));
      if (s.size < 3) s.add(at);
    }
  };
  for (const fn of functions) {
    const helper = HELPER_BODIES.test(fn.name);
    let at = fn.name;
    const walk = (n: unknown): void => {
      if (n === null || typeof n !== "object") return;
      if (Array.isArray(n)) {
        for (const x of n) walk(x);
        return;
      }
      const o = n as Node;
      const prev = at;
      if (o["loc"] !== undefined) at = where(o["loc"] as { file: string; start: number }, fn.name);
      const kind = o["kind"];
      if (kind === "call" && typeof o["callee"] === "string") {
        const c = o["callee"] as string;
        const args = (o["args"] ?? []) as Node[];
        if (/^%(rec|arr)\.width/.test(c)) {
          for (const a of args) {
            const from = (a["type"] as Node | undefined);
            const to = o["type"] as unknown;
            const t = [...closure(to)][0];
            const f = [...closure(from)][0];
            if (t && f) (chain.get(f) ?? chain.set(f, new Set()).get(f)!).add(t);
          }
        } else if (!helper) {
          const m = /^%(obj\.keys|obj\.values|obj\.entries|obj\.hasOwn|util\.insp)/.exec(c);
          if (m) note(args[0], m[1]!, at);
          else if (c.startsWith("%obj.assign")) args.slice(1).forEach((a) => note(a, "obj.assign", at));
          else if (c.startsWith("%keylist.copy")) args.slice(1).forEach((a) => note(a, "spread/rest", at));
          else if (c.startsWith("%json")) args.forEach((a) => note(a, "json", at));
        }
      } else if (!helper) {
        if (kind === "jsonStringify") for (const v of Object.values(o)) { if (v && typeof v === "object" && !Array.isArray(v) && (v as Node)["type"] !== o["type"]) note(v, "stringify", at); }
        else if (kind === "dynFrom") for (const [k, v] of Object.entries(o)) { if (k !== "type" && k !== "loc") note(v, "dyn", at); }
      }
      for (const [k, v] of Object.entries(o)) if (k !== "type" && k !== "loc") walk(v);
      at = prev;
    };
    walk(fn.body);
  }
  const done = new Set<string>();
  for (const s of sites) {
    if (s.dropped.length === 0) continue;
    const site = where(s.loc, "");
    const key = `${site}|${s.fromId}|${s.toId}`;
    if (done.has(key)) continue;
    done.add(key);
    const ids = [s.toId];
    for (let i = 0; i < ids.length; i++) for (const t of chain.get(ids[i]!) ?? []) if (!ids.includes(t)) ids.push(t);
    const ops = new Map<string, string>();
    for (const id of ids) for (const [op, ats] of observed.get(id) ?? []) if (!ops.has(op)) ops.set(op, [...ats].join(","));
    const direct = [...ops.keys()].filter((o) => o !== "dyn");
    const verdict = direct.length > 0 ? "REACHES" : ops.has("dyn") ? "UNKNOWN" : "NO";
    process.stderr.write(`WO ${verdict} ${site} ${s.fromId}->${s.toId} dropped=${s.dropped.slice(0, 12).join(",")}${s.dropped.length > 12 ? `,+${s.dropped.length - 12}` : ""} ${[...ops].map(([o, a]) => `${o}[${a}]`).join(" ")}\n`);
  }
}
