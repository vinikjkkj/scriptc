/* NARROW SLOTS, SCOPE ANALYSIS (report only; nothing is rewritten). Which standalone classes would take narrow numeric slots, by the rule the F1 design uses:
 * the number-slot facts (ir/num-slot.ts) with the SOURCE restriction relaxed, because a narrow slot stores whatever kind arrives (a non-number goes to the
 * overflow block), so a call result or a parameter qualifies once a read proves the field numeric.
 *
 *  - the class is standalone (no base, nobody extends it) and not runtime-provided;
 *  - the field is a dyn-typed declared field the class owns (not `%`/`#`/`__@`), with no absent/hidden/prototype-data treatment;
 *  - EVERY write is a fieldSet in the owner's constructor, or the synthesized `%C.%dynSet` / `%C.%dynClone` of a boxed class; at least one constructor write;
 *  - NUMERIC by use: some read of the field is an operand of dyn arithmetic / comparison / a number check / a strict equality against a number literal, or a constructor
 *    write is an arithmetic / large-literal store, a property read of a property the program writes as a number, or a copy of an eligible field of `this`;
 *  - no struct view (`%class:<C>`) names the class, no unionDisc names the field.
 * A class is worth a narrow block when it has at least NARROW_MIN_FIELDS such fields (the mask word and the overflow pointer cost 16 B).
 * COLD fields ride the same block: a dyn field that no constructor writes and that starts as the ABSENT marker (`absentInit`: prototype data under an instance name, a lazily
 *    filled cache) owns no struct word and no lane; it is an entry of the overflow array (after the lane fields) and reads as the absent marker until a write (ir/nodes.ts narrowSlotOf). A class with
 *    at least NARROW_MIN_FIELDS cold fields is narrowed even without lane fields.
 * SCRIPTC_NARROW_WHY=1 prints one `NARROW class <name> fields=<n> [<list>]` line per class with at least one eligible field, and a refusal line per
 * constructor-written dyn field of an otherwise standalone class that failed a condition, with the reason. */
import type { IrClassDef, IrExpr, IrFunction, IrModule, IrUnionDef } from "./nodes.js";

export const NARROW_MIN_FIELDS = 4;
const NUM_USE_FNS: ReadonlySet<string> = new Set(["dyn.add", "dyn.lt", "dyn.le", "dyn.gt", "dyn.ge", "dyn.toNumber", "dyn.numberOf"]);
const ARITH_OPS: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%"]);

interface Facts {
  ctorWrites: IrExpr[];
  other: boolean;
  numericUse: boolean;
  /** a `fieldIncDec` writes it (never allowed for a cold field: the narrow emitters have no read-modify-write form) */
  incDec: boolean;
}

export interface NarrowScope {
  className: string;
  eligible: string[];
  /** COLD fields: dyn fields the constructor never writes that start as the absent marker (absent until written); they take no lane and no struct word */
  cold: string[];
  refused: { field: string; reason: string }[];
}

export function narrowSlotScope(mod: IrModule): NarrowScope[] {
  const classes = mod.classes ?? [];
  const byName = new Map<string, IrClassDef>(classes.map((c) => [c.name, c]));
  const extended = new Set<string>();
  for (const c of classes) if (c.base !== undefined) extended.add(c.base);
  const facts = new Map<string, Facts>();
  const factsOf = (cls: string, field: string): Facts => {
    const k = `${cls}\0${field}`;
    let f = facts.get(k);
    if (f === undefined) facts.set(k, (f = { ctorWrites: [], other: false, numericUse: false, incDec: false }));
    return f;
  };
  const viewed = new Set<string>();
  const unionsOf = new Map<string, IrUnionDef>((mod.unions ?? []).map((u) => [u.id, u]));
  /** is `field` read through a union that has class `cls` as an arm? */
  const unionReadsClass = (cls: string, field: string): boolean => {
    for (const id of unionRead.get(field) ?? []) if (unionsOf.get(id)?.arms.some((a) => a.kind === "object" && a.className === cls) !== false) return true;
    return false;
  };
  // field name -> the unions some `unionDisc` reads it through: a field is blocked for a class only when one of those unions HAS that class as an arm (a tagged union of unrelated
  // records that happens to use the name `type` cannot read this class's storage)
  const unionRead = new Map<string, Set<string>>();
  const numericProps = new Set<string>();
  for (const c of classes) for (const f of c.fields) if (f.type.kind === "f64" && !f.name.startsWith("%")) numericProps.add(f.name);

  const noteRead = (e: IrExpr): void => {
    if (e.kind === "fieldGet" && e.type.kind === "dyn") factsOf(e.className, e.field).numericUse = true;
  };
  const isThis = (e: IrExpr): boolean => e.kind === "varRef" && e.localId.startsWith("this.");
  const numericSource = (w: IrExpr): boolean => {
    if (w.kind === "dynFrom") {
      const x = w.value;
      if (x.kind === "numLit") return true;
      return x.kind === "bin" && ARITH_OPS.has(x.op) && x.type.kind === "f64";
    }
    if (w.kind === "libCall" && w.fn === "dyn.add") return true;
    if (w.kind === "dynKeyGet" && w.key.kind === "strLit" && !isThis(w.value)) return numericProps.has(w.key.value);
    if (w.kind === "fieldGet" && w.type.kind === "dyn" && !isThis(w.obj)) return numericProps.has(w.field);
    return false;
  };

  const walk = (n: unknown, fn: IrFunction): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x, fn);
      return;
    }
    const node = n as Record<string, unknown>;
    const kind = node["kind"];
    if (kind === "fieldIncDec") numericProps.add(node["field"] as string);
    else if (kind === "fieldSet" && node["unset"] !== true) {
      const wv = node["value"] as IrExpr;
      if (numericSource(wv) || wv.type.kind === "f64") numericProps.add(node["field"] as string);
    }
    if (kind === "fieldSet" || kind === "fieldIncDec") {
      const cls = node["className"] as string;
      const field = node["field"] as string;
      const f = factsOf(cls, field);
      if (kind === "fieldIncDec") f.incDec = true;
      if (kind === "fieldSet" && node["unset"] !== true && fn.name === `%${cls}.constructor`) f.ctorWrites.push(node["value"] as IrExpr);
      else if (kind === "fieldSet" && node["unset"] !== true && (fn.name.endsWith(".%dynSet") || fn.name.endsWith(".%dynClone"))) void 0;
      else f.other = true;
    } else if (kind === "dynScalarEq") {
      // `x === 31` / `x !== 0`: a strict equality against a number literal is a numeric use of the other operand (it can only be true for a number).
      const l = node["left"] as IrExpr, r = node["right"] as IrExpr;
      if (r.kind === "numLit") noteRead(l);
      else if (l.kind === "numLit") noteRead(r);
    } else if (kind === "dynKeyGet" && node["indexKey"] === true && (node["key"] as IrExpr).kind === "toString") {
      // An untyped array indexed by the field: the same numeric use as indexing a typed one.
      noteRead((node["key"] as IrExpr & { kind: "toString" }).operand);
    } else if (kind === "unionDisc" && typeof node["field"] === "string") {
      const ids = unionRead.get(node["field"]) ?? new Set<string>();
      ids.add(node["unionId"] as string);
      unionRead.set(node["field"], ids);
    } else if (kind === "libCall" && NUM_USE_FNS.has(node["fn"] as string)) for (const a of node["args"] as IrExpr[]) noteRead(a);
    else if (kind === "dynCheck" && (node["type"] as { kind: string }).kind === "f64") noteRead(node["value"] as IrExpr);
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (typeof v === "string") {
        if (v.startsWith("%class:")) viewed.add(v.slice(7));
      } else if (v !== null && typeof v === "object") walk(v, fn);
    }
  };
  for (const fn of mod.functions) walk(fn.body, fn);
  {
    const d = (n: any, k: number): string => {
      if (n === null || typeof n !== "object") return "";
      if (Array.isArray(n)) return n.map((x) => d(x, k)).filter((x) => x !== "").join(";");
      if (n.kind === "fieldGet") return `.${n.field}:${n.type.kind}`;
      if (n.kind === "varRef") return `v${String(n.localId).slice(-5)}`;
      if (n.kind === "strLit") return `'${String(n.value).slice(0, 6)}'`;
      if (k > 7) return "~";
      const sub = Object.keys(n).filter((x) => x !== "type" && x !== "loc").map((x) => (x === "localId" ? String(n[x]).slice(-5) + "=" : x === "fn" ? String(n[x]) : x === "kind" ? "" : d(n[x], k + 1))).filter((x) => x !== "").join(",");
      return `${n.kind ?? ""}${n.indexKey ? "!" : ""}${n.type?.kind !== undefined ? ":" + n.type.kind.slice(0, 3) : ""}(${sub})`;
    };
    const has = (n: any): boolean => n !== null && typeof n === "object" && ((n.kind === "fieldGet" && n.field === "columnType") || Object.values(n).some(has));
    const out: string[] = [];
    const find = (n: any): void => {
      if (n === null || typeof n !== "object") return;
      if (n.kind === "seqExpr" && n.stmts.some((st: any) => st.kind === "varDecl" && st.init?.kind === "fieldGet" && st.init.field === "columnType")) out.push(d(n, 0));
      Object.values(n).forEach(find);
    };
    for (const fn of mod.functions) if (fn.name.includes("inspect.custom") && has(fn.body)) find(fn.body);
    if (out.length > 0) throw new Error(`NDBG ${out.length} ${out[0]!.slice(0, 280)}`);
  }

  const out: NarrowScope[] = [];
  for (const c of classes) {
    if (c.runtime === true || c.base !== undefined || extended.has(c.name) || byName.get(c.name) === undefined) continue;
    const eligible: string[] = [];
    const refused: { field: string; reason: string }[] = [];
    const cold: string[] = [];
    for (const f of c.fields) {
      if (f.type.kind !== "dyn" || f.name.startsWith("%") || f.name.startsWith("#") || f.name.startsWith("__@")) continue;
      const ff = facts.get(`${c.name}\0${f.name}`);
      if (ff === undefined || ff.ctorWrites.length === 0) {
        // COLD: absent until written (the IR says so: `absentInit`), written by no constructor and by no read-modify-write, not hidden/absent-declared, not read through a
        // union arm or a struct view. Its value is the absent marker until a write replaces it, which the overflow array answers for an unwritten entry.
        if (c.absentInit?.includes(f.name) === true && ff?.incDec !== true && c.absentFields?.includes(f.name) !== true && c.hiddenFields?.includes(f.name) !== true && !unionReadsClass(c.name, f.name) && !viewed.has(c.name)) cold.push(f.name);
        continue;
      }
      const no = (reason: string): void => void refused.push({ field: f.name, reason });
      if (ff.other) no("written outside the constructor");
      else if (c.absentInit?.includes(f.name) || c.absentFields?.includes(f.name) || c.hiddenFields?.includes(f.name) || c.dynFieldData?.some((d) => d.name === f.name)) no("absent/hidden/prototype-data field");
      else if (unionReadsClass(c.name, f.name)) no("read through a union arm");
      else if (viewed.has(c.name)) no("a struct view reads the class");
      else if (!ff.numericUse && !ff.ctorWrites.some(numericSource)) no("no numeric use of any read and no numeric source");
      else eligible.push(f.name);
    }
    // A field whose every constructor write copies an ELIGIBLE field of `this` (`this.type = this.columnType`) is numeric by source: iterate to a fixed point, then restore the
    // class's field order (the lane index is the position in this list).
    for (let changed = true; changed; ) {
      changed = false;
      for (let i = refused.length - 1; i >= 0; i--) {
        const r = refused[i]!;
        if (r.reason !== "no numeric use of any read and no numeric source") continue;
        const ff = facts.get(`${c.name}\0${r.field}`)!;
        if (ff.ctorWrites.every((w) => w.kind === "fieldGet" && w.type.kind === "dyn" && isThis(w.obj) && eligible.includes(w.field))) {
          eligible.push(r.field);
          refused.splice(i, 1);
          changed = true;
        }
      }
    }
    const order = new Map(c.fields.map((f, i) => [f.name, i] as const));
    eligible.sort((x, y) => order.get(x)! - order.get(y)!);
    if (eligible.length > 0 || refused.length > 0 || cold.length > 0) out.push({ className: c.name, eligible, cold, refused });
  }
  return out;
}

export function reportNarrowScope(mod: IrModule): void {
  if (process.env["SCRIPTC_NARROW_WHY"] !== "1") return;
  for (const s of narrowSlotScope(mod)) {
    if (s.eligible.length > 0) process.stderr.write(`NARROW class ${s.className} fields=${s.eligible.length}${s.eligible.length >= NARROW_MIN_FIELDS ? " WORTH" : ""} [${s.eligible.join(",")}]\n`);
    if (s.cold.length > 0) process.stderr.write(`NARROW class ${s.className} cold=${s.cold.length}${s.eligible.length >= NARROW_MIN_FIELDS || s.cold.length >= NARROW_MIN_FIELDS ? " WORTH" : ""} [${s.cold.join(",")}]\n`);
    for (const r of s.refused) process.stderr.write(`NARROW refuse ${s.className}.${r.field}: ${r.reason}\n`);
  }
}

export const NARROW_MAX_FIELDS = 16; // the presence mask is 16 bits
export const NARROW_MAX_COLD = 16; // the overflow-array size argument carries one absent bit per cold field above its low byte

/** The pass: every standalone class with at least NARROW_MIN_FIELDS eligible fields keeps those fields in its layout list but gives them no storage (IrClassDef.narrow).
 * SCRIPTC_NARROW=off disables it (the A/B arm); a second run over an already narrowed module is a no-op. Returns the picks as "Class.field". */
export function narrowSlotPass(mod: IrModule): string[] {
  const classes = mod.classes ?? [];
  if (process.env["SCRIPTC_NARROW"] === "off" || classes.length === 0) return [];
  if (classes.some((c) => c.narrow !== undefined)) return [];
  const why = process.env["SCRIPTC_NARROW_WHY"] === "1";
  const picks: string[] = [];
  for (const sc of narrowSlotScope(mod)) {
    if (sc.eligible.length < NARROW_MIN_FIELDS && sc.cold.length < NARROW_MIN_FIELDS) continue;
    const def = classes.find((c) => c.name === sc.className);
    if (def === undefined) continue;
    const laneFields = sc.eligible.slice(0, NARROW_MAX_FIELDS);
    const coldFields = sc.cold.slice(0, NARROW_MAX_COLD);
    const fields = [...laneFields, ...coldFields];
    const lanes: string[] = [];
    for (let k = 0; k < Math.ceil(laneFields.length / 2); k++) lanes.push(`%nwl:${def.name}:${k}`);
    // The 16-bit presence mask is two adjacent bytes (bool-typed hidden fields) placed FIRST among the fields: they fill the padding the order record leaves before the
    // first 8-byte field, where an f64 mask word would have taken a word of its own. Accessors read them as one unaligned-safe 16-bit value.
    const mask = `%nwm:${def.name}:0`;
    const maskHi = `%nwm:${def.name}:1`;
    const ext = `%nwx:${def.name}`;
    def.fields = [{ name: mask, type: { kind: "bool" as const } }, { name: maskHi, type: { kind: "bool" as const } }, ...def.fields, ...lanes.map((n) => ({ name: n, type: { kind: "f64" as const } })), { name: ext, type: { kind: "dyn" as const } }];
    def.narrow = { fields, lanes, mask, maskHi, ext, ...(coldFields.length > 0 ? { coldFrom: laneFields.length, coldAbsent: coldFields.filter((f) => def.absentInit?.includes(f) === true) } : {}) };
    for (const f of fields) picks.push(`${def.name}.${f}`);
    if (why) process.stderr.write(`narrow: pick ${def.name} (${laneFields.length} lane fields: ${laneFields.join(",")}${coldFields.length > 0 ? `; ${coldFields.length} cold fields: ${coldFields.join(",")}` : ""})\n`);
  }
  return picks;
}
