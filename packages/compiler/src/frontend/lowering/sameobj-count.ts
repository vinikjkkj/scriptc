// LAB (sameobj): for each width-copy site, the first rule of a cumulative ladder under which the narrowing could be the same object.
//   R1 the narrow record is a prefix (names a subset, identical field types, no hidden slot, families are chains)
//   R2 + hidden slots laid out before the fields
//   R3 + one wider representation for `a?: T` against `a: T`
//   R4 + types compatible recursively (nested record, func, array, union, promise, map, set)
//   R5 + offset tables, so a family need not be a chain
import { readFileSync } from "node:fs";
import { typeKey, internalSlotFields, type IrRecordShape, type IrType } from "../../ir/nodes.js";
import type { Lowerer } from "./lowerer.js";

export function sameObjCount(L: Lowerer): void {
  if (L.widthCopySites.length === 0) return;
  const canon = (id: string): string => L.unifyRemap?.get(id) ?? id;
  const shape = (id: string): IrRecordShape | undefined => L.shapes.get(id);
  const hidden = (s: IrRecordShape): boolean => s.ownmask === true || s.srcproto === true || s.tostr === true || s.view === true || s.keyOrders !== undefined || s.keyList === true;
  const arms = (t: IrType): IrType[] => (t.kind === "union" ? (L.unions.get(t.unionId)?.arms ?? [t]) : [t]);
  type Pairs = Set<string>;
  const edge = (fromId: string, toId: string, level: number, pairs: Pairs): string | null => {
    if (fromId === toId) return null;
    const key = `${fromId}:${toId}`;
    if (pairs.has(key)) return null; // coinductive: a recursive shape is judged once
    pairs.add(key);
    const from = shape(fromId);
    const to = shape(toId);
    if (!from || !to) return "unknown-shape";
    for (const s of [from, to]) {
      if (s.tuple) return "tuple";
      if (s.indexValue !== undefined) return "index-signature";
      if (s.builtin !== undefined) return "builtin";
      if (internalSlotFields(s).length > 0 || s.fields.some((f) => f.name.startsWith("%"))) return "internal-slot";
      if (level < 2 && hidden(s)) return "hidden-slot";
    }
    for (const t of to.fields) {
      const f = from.fields.find((x) => x.name === t.name);
      if (f === undefined) return "absent-member";
      const why = compat(f.type, t.type, level, pairs);
      if (why !== null) return why;
    }
    return null;
  };
  const compat = (a: IrType, b: IrType, level: number, pairs: Pairs): string | null => {
    if (typeKey(a) === typeKey(b)) return null;
    const no = `type:${a.kind}->${b.kind}`;
    if (level < 3) return no;
    const live = (t: IrType): IrType[] => arms(t).filter((x) => x.kind !== "undefinedT");
    const optional = arms(a).length !== live(a).length || arms(b).length !== live(b).length;
    const la = live(a);
    const lb = live(b);
    if (optional && la.length === lb.length && la.every((x) => lb.some((y) => typeKey(x) === typeKey(y)))) return null;
    if (level < 4) return no;
    if (a.kind === "union" || b.kind === "union") {
      if (la.length !== lb.length) return no;
      return la.every((x) => lb.some((y) => x.kind === y.kind && compat(x, y, level, pairs) === null)) ? null : no;
    }
    if (a.kind !== b.kind) return no;
    // Either direction: a parameter is contravariant, and one representation serves both ways.
    const two = (x: IrType, y: IrType): boolean => compat(x, y, level, pairs) === null || compat(y, x, level, pairs) === null;
    const oa = a as unknown as { shapeId: string; params: IrType[]; ret: IrType; elem: IrType; inner: IrType; key: IrType; value: IrType };
    const ob = b as unknown as typeof oa;
    switch (a.kind) {
      case "record":
        return edge(canon(oa.shapeId), canon(ob.shapeId), level, pairs);
      case "func":
        return oa.params.length === ob.params.length && oa.params.every((p, i) => two(p, ob.params[i]!)) && two(oa.ret, ob.ret) ? null : no;
      case "array":
      case "set":
        return two(oa.elem, ob.elem) ? null : no;
      case "promise":
        return two(oa.inner, ob.inner) ? null : no;
      case "map":
        return two(oa.key, ob.key) && two(oa.value, ob.value) ? null : no;
      default:
        return no;
    }
  };
  const names = (id: string): string[] => (shape(id)?.fields ?? []).map((f) => f.name);
  const sites = L.widthCopySites.map((s) => ({ ...s, from: canon(s.fromId), to: canon(s.toId) })).filter((s) => s.from !== s.to);
  const judge = (level: number): { pairs: Pairs; why: string | null }[] => sites.map((s) => {
    const pairs: Pairs = new Set();
    return { pairs, why: edge(s.from, s.to, level, pairs) };
  });
  /** Shapes whose family (joined by every admitted edge, nested ones included) has two member sets that do not nest. */
  const noChain = (judged: { pairs: Pairs; why: string | null }[]): Set<string> => {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      if (!parent.has(x)) parent.set(x, x);
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const j of judged) {
      if (j.why !== null) continue;
      for (const p of j.pairs) {
        const [a, b] = p.split(":") as [string, string];
        parent.set(find(b), find(a));
      }
    }
    const members = new Map<string, string[]>();
    for (const id of [...parent.keys()]) {
      const r = find(id);
      members.set(r, [...(members.get(r) ?? []), id]);
    }
    const bad = new Set<string>();
    for (const ms of members.values()) {
      const sorted = [...ms].sort((x, y) => names(x).length - names(y).length);
      const chain = sorted.every((id, i) => i === 0 || names(sorted[i - 1]!).every((n) => names(id).includes(n)));
      if (!chain) for (const id of ms) bad.add(id);
    }
    return bad;
  };
  const levels = [1, 2, 3, 4, 5].map((level) => {
    const judged = judge(level);
    return { judged, bad: level < 5 ? noChain(judged) : new Set<string>() };
  });
  const texts = new Map<string, string | null>();
  const where = (loc: { file: string; start: number }): string => {
    let t = texts.get(loc.file);
    if (t === undefined) {
      try {
        t = readFileSync(loc.file, "utf8");
      } catch {
        t = null;
      }
      texts.set(loc.file, t);
    }
    const short = loc.file.split("\\").join("/").split("/").slice(-4).join("/");
    return t === null ? `${short}@${loc.start}` : `${short}:${t.slice(0, loc.start).split("\n").length}`;
  };
  sites.forEach((s, i) => {
    const first = levels.findIndex((l) => l.judged[i]!.why === null && !l.bad.has(s.from));
    const why = first >= 0 ? "-" : (levels[4]!.judged[i]!.why ?? "no-chain");
    process.stderr.write(`SO ${where(s.loc)} ${s.fromId}->${s.toId} dropped=${s.dropped.length} first=${first >= 0 ? `R${first + 1}` : "none"} why=${why}\n`);
  });
  process.stderr.write(`SO TOTAL sites=${sites.length}\n`);
}
