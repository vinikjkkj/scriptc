// LAB (sameobj S1): for each width-copy site, can the narrowing be the same object? Counted by the compiler on the program itself.
import { typeKey, internalSlotFields, type IrRecordShape, type IrType } from "../../ir/nodes.js";
import type { Lowerer } from "./lowerer.js";

export function sameObjCount(L: Lowerer): void {
  if (L.widthCopySites.length === 0) return;
  const canon = (id: string): string => L.unifyRemap?.get(id) ?? id;
  const shape = (id: string): IrRecordShape | undefined => L.shapes.get(id);
  const stripped = (t: IrType): string => {
    if (t.kind !== "union") return typeKey(t);
    const arms = (L.unions.get(t.unionId)?.arms ?? []).filter((a) => a.kind !== "undefinedT");
    return arms.length === 1 ? typeKey(arms[0]!) : arms.map((a) => typeKey(a)).sort().join("|");
  };
  const blocked = (s: IrRecordShape): string | null =>
    s.tuple ? "tuple" : s.indexValue !== undefined ? "index-signature" : s.builtin !== undefined ? "builtin" : internalSlotFields(s).length > 0 || s.fields.some((f) => f.name.startsWith("%")) ? "internal-slot" : null;
  /** Every reason the edge is not an identical-type prefix; an empty list is S1 as planned. */
  const reasons = (fromId: string, toId: string, seen: Set<string>): string[] => {
    const key = `${fromId}:${toId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const from = shape(fromId);
    const to = shape(toId);
    if (!from || !to) return ["unknown-shape"];
    const b = blocked(from) ?? blocked(to);
    if (b !== null) return [b];
    const out = new Set<string>();
    for (const t of to.fields) {
      const f = from.fields.find((x) => x.name === t.name);
      if (f === undefined) {
        out.add("narrow-has-absent-member");
        continue;
      }
      if (typeKey(f.type) === typeKey(t.type)) continue;
      if (f.type.kind === "record" && t.type.kind === "record") {
        for (const r of reasons(canon(f.type.shapeId), canon(t.type.shapeId), seen)) out.add(`nested-${r}`);
        continue;
      }
      if (stripped(f.type) === stripped(t.type)) out.add("optional-widening");
      else out.add(`type:${f.type.kind}->${t.type.kind}`);
    }
    return [...out];
  };
  const names = (id: string): Set<string> => new Set((shape(id)?.fields ?? []).map((f) => f.name));
  const sites = L.widthCopySites.map((s) => ({ ...s, from: canon(s.fromId), to: canon(s.toId) })).filter((s) => s.from !== s.to);
  const judged = sites.map((s) => ({ s, why: reasons(s.from, s.to, new Set()) }));
  // Families: the shapes joined by edges that pass the given admission must have nested member sets, or one struct order cannot serve them.
  const chains = (admit: (why: string[]) => boolean): Set<string> => {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const j of judged) {
      if (!admit(j.why)) continue;
      const a = find(j.s.from);
      const b = find(j.s.to);
      parent.set(a, a);
      parent.set(b, a);
      if (!parent.has(j.s.from)) parent.set(j.s.from, a);
      if (!parent.has(j.s.to)) parent.set(j.s.to, a);
    }
    const members = new Map<string, string[]>();
    for (const id of parent.keys()) {
      const r = find(id);
      members.set(r, [...(members.get(r) ?? []), id]);
    }
    const bad = new Set<string>();
    for (const ms of members.values()) {
      const sorted = [...ms].sort((x, y) => names(x).size - names(y).size);
      const chain = sorted.every((id, i) => i === 0 || [...names(sorted[i - 1]!)].every((n) => names(id).has(n)));
      if (!chain) for (const id of ms) bad.add(id);
    }
    return bad;
  };
  const strict = (why: string[]): boolean => why.length === 0;
  const shared = (why: string[]): boolean => why.every((w) => /^(nested-)*optional-widening$/.test(w));
  const badStrict = chains(strict);
  const badShared = chains(shared);
  const hidden = (id: string): string => {
    const s = shape(id);
    return [s?.ownmask ? "ownmask" : "", s?.srcproto ? "srcproto" : "", s?.tostr ? "tostr" : "", s?.view ? "view" : "", s?.keyOrders !== undefined ? "keyorders" : "", s?.keyList ? "keylist" : ""].filter((x) => x !== "").join("+") || "-";
  };
  let n1 = 0;
  let n2 = 0;
  let n1h = 0;
  let n2h = 0;
  const plainLayout = (s: { from: string; to: string }): boolean => hidden(s.from) === "-" && hidden(s.to) === "-";
  for (const { s, why } of judged) {
    const s1 = strict(why) && !badStrict.has(s.from);
    const s2 = shared(why) && !badShared.has(s.from);
    if (s1) n1h++;
    if (s2) n2h++;
    if (s1 && plainLayout(s)) n1++;
    if (s2 && plainLayout(s)) n2++;
    const verdict = s1 ? (plainLayout(s) ? "S1" : "S1-if-slots-move") : s2 ? (plainLayout(s) ? "S1-shared-optional" : "S1-shared-optional-if-slots-move") : why.length === 0 ? "no-chain" : why.join(",");
    process.stderr.write(`SO ${s.loc.file.split("\\").join("/").split("/").slice(-4).join("/")}@${s.loc.start} ${s.from}->${s.to} dropped=${s.dropped.length} hidden=${hidden(s.from)}/${hidden(s.to)} ${verdict}\n`);
  }
  process.stderr.write(`SO TOTAL sites=${judged.length} s1=${n1} s1-shared-optional=${n2} s1-slots-moved=${n1h} s1-shared-optional-slots-moved=${n2h}\n`);
}
