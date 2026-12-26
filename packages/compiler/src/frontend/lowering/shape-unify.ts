/* SHAPE UNIFICATION — the record width copy's identity defect, closed at
 * the layout instead of at the copy.
 *
 * `const n: Narrow = wide` is a RELABEL in TypeScript: `n` and `wide` name
 * the very same object, and a write through either is visible through the
 * other. scriptc's records are monomorphic C structs, so the flow lowers to
 * `%rec.width.N` — a FRESH struct with the destination's fields copied
 * across — and the program then holds two objects where JavaScript holds
 * one. Measured, `exit 0`, no diagnostic beyond SC6004's advice: node prints
 * `9 9` where we print `1 9` (tests/harness/record-width-copy.test.ts).
 *
 * The route taken here is the one that costs NOTHING at runtime. Where the
 * narrow shape can afford to CARRY the wider shape's extra members, the two
 * shapes become ONE shape — same struct, same offsets, all of them still
 * compile-time constants — and the copy that used to stand between them
 * collapses to the identity. Neither backend changes; no instance grows a
 * runtime tag; the pass is a rewrite of the frontend's shape table plus the
 * elision of a call. Its failure mode is exactly today's behaviour: an edge
 * it declines keeps the `%rec.width.N` copy it has now, unchanged.
 *
 * WHERE IT RUNS. Not in interning. `shapes` fills as bodies lower, and
 * recordWidthPlan/recordWidthHelper intern ON DEMAND, so the edge set is not
 * complete until the last body is down. It runs after lowering and before
 * the backend reads `mod.records` — after reconcileKeyOrders (whose
 * declaredOrder decisions are the input to the key-order obligation below)
 * and before reportRecordWidthCopies, so SC6004 falls silent at exactly the
 * sites this closed and keeps speaking at every one it did not.
 *
 * THE CAP IS +2 FIELDS, and it is what makes "carry the extra members"
 * honest. A one-field view of a 62-field message is what gets allocated in
 * a loop; growing it by sixty-one to spare a copy is a trade nobody asked
 * for. The measured components run to +109. Two is the width at which the
 * fix is invisible.
 *
 * ADMISSION IS PER EDGE, greedily, TIGHTEST UNION FIRST — not per component.
 * A component is a transitive closure; one wide member drags every narrow
 * one past the cap and the whole component drops. Taking the tightest edge
 * first grows the components that fit and leaves the rest as they were.
 *
 * AND IT IS A FIXPOINT, because merging changes field TYPES. A field of type
 * `r5` becomes `r_canon`, which can make two fields that disagreed today
 * agree tomorrow — and those are not corner cases: the disagreeing pair is
 * very often ITSELF a width pair this same pass unifies one level down.
 * Judging conflicts on the types as they are PRINTED declines components the
 * pass can serve. So admission and substitution iterate to convergence, and
 * only what survives that is a genuine conflict.
 *
 * TWO OBLIGATIONS THE GROWTH NUMBER HIDES.
 *
 *   OWN KEYS. A grown shape must not start reporting its added fields to
 *   Object.keys, JSON.stringify or Object.hasOwn. `{a: 1}` typed `{a:
 *   number}` has ONE key in JavaScript however wide the struct behind it is.
 *   The existing undefined-arm rule answers this exactly — and only — for an
 *   added field that is OPTIONAL-FLAVORED, because the unset field IS the
 *   undefined arm and every own-key surface already reads it that way. A
 *   required added field (`drop: number`) has no such arm, and the per-
 *   instance own-key MASK cannot stand in for one: byte 0 is a validity flag
 *   that only a dynCheck crossing writes, so an ordinary literal falls
 *   straight back to the undefined-arm rule the required field has no answer
 *   for. Arming the mask on the shape without a writer at every construction
 *   would trade an identity bug for an enumeration bug, which is not a
 *   trade. So THE EDGE IS DECLINED: every field this pass adds to any member
 *   is optional-flavored, and the completion it writes is literally
 *   recordWidthPlan's own `absent`/`absentDyn` arm.
 *   packages/compiler/test/per-instance-keys.test.ts is the oracle.
 *
 *   OWN-KEY ORDER. `JSON.stringify` prints declaredOrder, so the merged
 *   layout has to preserve EVERY member's own field order — the merged order
 *   restricted to a member's own fields must be that member's order, exactly.
 *   That is a topological merge of the members' orders, and a cycle between
 *   two of them (`{a, b}` against `{b, a}`) is a conflict like any other: the
 *   edge is declined. The merge is verified member by member after it is
 *   built, rather than trusted from the algorithm.
 *
 * WHAT IS OUT OF REACH, and stays that way. An edge is a candidate only when
 * every arm of its plan is a straight field copy, a nested width, or an
 * absent completion. Every other arm — `wrap`, `retag`, `arr`, `liftWrap`,
 * `funcAdapt`, `ovfCapture`, `dynIn`, `keyRead:*` — means the two shapes
 * disagree about a field's TYPE, which a shared layout cannot represent, and
 * tuples never relate by width at all. Those keep the copy. So do index-
 * signature shapes (the overflow is not a field list), builtin renderings
 * and shapes carrying internal `%` slots (both are part of a shape's
 * interned identity, and merging would move it).
 */
import { appendFileSync, readFileSync } from "node:fs";
import type { IrExpr, IrFunction, IrRecordShape, IrType, SrcLoc } from "../../ir/nodes.js";
import { BOOL, canConvertToDyn, canDynCheckTo, DYN, internalSlotFields, isJsonSafeType, STRING, typeEquals, typeKey, UNDEFINED_T } from "../../ir/nodes.js";
import type { Lowerer } from "./lowerer.js";
import { dynUndefinedExpr } from "./lowerer.js";
import { rebuildRecordInspect } from "./lower-inspect.js";
import { applyEnumRefill } from "./ir-patch.js";
import { viewShapeKey } from "../types.js";

/** The cap, in FIELDS a member may gain. Decided on measurement: it takes
 * the components where the extra members are a rounding error on the struct
 * and declines the ones where a one-field view would grow by eighty-one. */
const GROWTH_CAP = 2;

/** One candidate edge: an interned `%rec.width.N` whose whole plan is
 * copies, nested widths and absent completions. */
interface Edge {
  from: string;
  to: string;
  /** The interned helper's name — elided when the two ends merge. */
  helper: string;
  /** viewShapeKey of each end BEFORE any merge, so a pair the pass closes can be named by something that survives the rewrite. */
  fromKey: string;
  toKey: string;
}

/** What the pass did, for the report dial and for the tests. */
export interface UnifyOutcome {
  /** Interned record width helpers seen. */
  helpers: number;
  /** ...of those, edges whose every arm the layout can represent. */
  candidates: number;
  /** ...of those, edges admitted (their helper is now the identity). */
  admitted: number;
  /** Merged components, and the members in each. */
  components: string[][];
  /** Declined candidates, by the first rule that blocked them. */
  declined: Record<string, number>;
}

export function unifyWidthShapes(L: Lowerer, functions: IrFunction[]): UnifyOutcome {
  const notes: string[] = [];
  const note = (line: string): void => {
    if (process.env["SCRIPTC_UNIFY_WHY"]) notes.push(line);
  };
  const declined: Record<string, number> = {};
  const decline = (why: string): false => {
    declined[why] = (declined[why] ?? 0) + 1;
    return false;
  };

  // ── the candidate edges ────────────────────────────────────────────────
  // Nodes are shape ids and edges come from the interned width-helper table,
  // not from a re-walk of the program: the table IS the set of pairs the
  // program actually asked to copy.
  const edges: Edge[] = [];
  let helpers = 0;
  // Names a recordLit EVALUATES but does not store (`drop` entries) may not
  // become declared fields — the validator reads that as a silently dropped
  // store, and it is right to. Reserved per shape, before any admission.
  const dropNames = new Map<string, Set<string>>();
  collectDropNames(functions, L, dropNames);

  // Shapes some node reads or writes by a COMPUTED key, a view or an order record: their field slots are read at the slot's
  // own type there, which a retyped slot cannot honor, so a retyped edge never touches them. Computed once, on first need.
  // Field names a retyped edge was admitted for: the only disagreement tryMerge may then resolve to a dyn slot.
  const dynFieldNames = new Set<string>();
  let scan: { keyed: Set<string>; written: Map<string, Set<string>> } | null = null;
  const keyedShapes = (): Set<string> => (scan ??= collectKeyedShapes(functions, L)).keyed;
  const writtenFields = (): Map<string, Set<string>> => (scan ??= collectKeyedShapes(functions, L)).written;

  // The width helpers the program interned, plus the pairs it COMPARES by identity (a record against a union's record arm of
  // another shape) that no helper covers: those have no copy to elide, but the same plan decides whether the shapes can be one.
  const pairs: { key: string; helper: string; from: string; to: string }[] = [];
  for (const [key, helper] of L.widthHelpers) {
    if (!key.startsWith("rec:")) continue;
    const parts = key.split(":");
    if (parts.length !== 3) continue;
    pairs.push({ key, helper, from: parts[1]!, to: parts[2]! });
  }
  for (const x of L.identityEdges) {
    if (x.from === x.to) continue;
    if (L.widthHelpers.has(`rec:${x.from}:${x.to}`) || L.widthHelpers.has(`rec:${x.to}:${x.from}`)) continue;
    if (pairs.some((p) => p.helper === "" && p.from === x.from && p.to === x.to)) continue;
    pairs.push({ key: `rec:${x.from}:${x.to}`, helper: "", from: x.from, to: x.to });
  }
  for (const { helper, from, to } of pairs) {
    helpers++;
    const why = mergeable(L, from) ?? mergeable(L, to);
    if (why !== null) {
      decline(why);
      note(`${from}->${to} ${why}`);
      continue;
    }
    const plan = L.recordWidthPlan(from, to);
    if (plan === null) {
      decline("no-plan");
      continue;
    }
    let ok = true;
    const fs = L.shapes.get(from);
    const ts_ = L.shapes.get(to);
    for (const [armField, arm] of plan) {
      if ("absent" in arm || "absentDyn" in arm) continue;
      if ("keyRead" in arm) {
        ok = decline("arm-keyread");
        break;
      }
      if (arm.lift.how === "dynIn" || arm.lift.how === "dynOut") {
        // RETYPED field, one side a checked-dynamic slot: the two shapes can still be ONE struct if the slot stays dyn and
        // the narrow side's accesses carry the cast/box (dynSlotWhy decides what may). dynIn: source field T, target dyn.
        // dynOut: source dyn, target field T.
        const narrowT = arm.lift.how === "dynOut" ? ts_?.fields.find((f) => f.name === armField)?.type : arm.src;
        const wideT = arm.lift.how === "dynOut" ? arm.src : ts_?.fields.find((f) => f.name === armField)?.type;
        const why2 = narrowT === undefined || wideT === undefined || wideT.kind !== "dyn" ? "arm-dynslot-types" : dynSlotWhy(L, narrowT);
        if (why2 !== null) {
          ok = decline(why2);
          note(`${from}->${to} ${why2}`);
          break;
        }
        const keyed = keyedShapes();
        if (keyed.has(from) || keyed.has(to)) {
          ok = decline("dynslot-keyed-or-view-use");
          break;
        }
        // The alias is only observable where the slot is WRITTEN (through either name) or the two records are compared by
        // identity; a never-written slot copies exactly, and the copy is cheaper than a boxed slot, so it stays a copy.
        const wr = writtenFields();
        const identity = L.identityEdges.some((x) => (x.from === from && x.to === to) || (x.from === to && x.to === from));
        if (!identity && wr.get(from)?.has(armField) !== true && wr.get(to)?.has(armField) !== true) {
          ok = decline("dynslot-never-written");
          break;
        }
        dynFieldNames.add(armField);
        continue;
      }
      if (arm.lift.how !== "copy" && arm.lift.how !== "width") {
        ok = decline(`arm-${arm.lift.how}`);
        break;
      }
    }
    if (!ok) continue;
    edges.push({ from, to, helper, fromKey: fs === undefined ? "" : viewShapeKey(fs.fields, fs.indexValue), toKey: ts_ === undefined ? "" : viewShapeKey(ts_.fields, ts_.indexValue) });
  }

  // ── union-find, greedy, tightest first, to a fixpoint ──────────────────
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    let c = id;
    while (parent.get(c) !== undefined && parent.get(c) !== c) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const members = new Map<string, Set<string>>();
  const seed = (id: string): void => {
    if (parent.has(id)) return;
    parent.set(id, id);
    members.set(id, new Set([id]));
  };
  for (const e of edges) {
    seed(e.from);
    seed(e.to);
  }

  /** A field type's canonical key UNDER THE MERGE SO FAR: a record naming a
   * shape that has already been merged spells its component's root, so two
   * fields that disagree today and agree once the pass is done read equal
   * here. This is the whole reason admission is a fixpoint. */
  const canon = (t: IrType): string => canonKey(L, t, find, 0);
  /** The type's spelling AFTER the substitution this pass will perform: the
   * only thing that moves is a record's shape id, so two field types that
   * differ solely by a merged shape become the SAME type and the merged
   * slot has one type every reader already expects. What this does NOT
   * canonicalize is a union ID -- two unions whose arms become identical
   * keep their separate ids, and a shared slot would then be typed one of
   * them and read as the other. That residue is a conflict, and it is
   * counted apart from a genuine type disagreement. */
  const subst = (t: IrType): string => substKey(t, find, 0);

  const shapeOf = (id: string): IrRecordShape => L.shapes.get(id)!;
  const ownFields = (id: string): { name: string; type: IrType }[] => shapeOf(id).fields;
  const orderOf = (id: string): string[] => {
    const s = shapeOf(id);
    return s.declaredOrder ?? s.fields.map((f) => f.name);
  };

  /** May this member's instances carry a REQUIRED slot they never write? The own-key mask then says the key is absent on
   * every surface (the completed-literal machinery), which holds only if every value of the shape is built by a literal that
   * establishes the mask: no checked crossing builds it, no literal spells it through a spread, no spread copies it and no
   * computed key reads it (an unwritten required slot answers no read). */
  let unmasked: Map<string, string> | null = null;
  const absentSlotBlock = (m: string, component: string[]): string | null => {
    unmasked ??= collectUnmaskedShapes(functions, L);
    const built = unmasked.get(m);
    if (built !== undefined) return built;
    if (component.some((x) => keyedShapes().has(x))) return "computed-key";
    if (component.some((x) => L.restSourceShapes.has(x))) return "rest";
    return component.some((x) => L.completedSpreadSites.some((site) => site.shapeId === x)) ? "spread" : null;
  };

  /** Would merging these two components hold? The answer is a merged field
   * list, or a reason it is not one. */
  const tryMerge = (
    ra: string,
    rb: string,
  ): { fields: { name: string; type: IrType }[]; order: string[] } | string => {
    const ms = [...members.get(ra)!, ...members.get(rb)!];
    // The merged field list, by name, with the first member that declares a
    // name deciding its type — and every other member that declares it
    // having to AGREE, canonically.
    const byName = new Map<string, { name: string; type: IrType }>();
    for (const m of ms) {
      for (const f of ownFields(m)) {
        const had = byName.get(f.name);
        if (had === undefined) {
          byName.set(f.name, f);
          continue;
        }
        // A checked-dynamic slot against a narrow type the edge scan accepted (dynSlotWhy): the merged slot is the dyn one.
        if (canon(had.type) !== canon(f.type) && (had.type.kind === "dyn" || f.type.kind === "dyn")) {
          const narrow = had.type.kind === "dyn" ? f.type : had.type;
          if (narrow.kind !== "dyn" && dynFieldNames.has(f.name) && dynSlotWhy(L, narrow) === null) {
            if (had.type.kind !== "dyn") byName.set(f.name, f);
            continue;
          }
        }
        if (canon(had.type) !== canon(f.type)) return `conflict-field-type ${f.name}: ${canon(had.type)} vs ${canon(f.type)}`;
        if (subst(had.type) !== subst(f.type)) return `conflict-type-spelling ${f.name}: ${subst(had.type)} vs ${subst(f.type)}`;
      }
    }
    const names = [...byName.keys()];
    // THE CAP.
    // A carry shape (a spread literal widened so it drops nothing) is exempt: the cap exists to avoid growing a view to spare a copy,
    // and here the copy is what would lose members.
    const carries = ms.some((m) => L.carryShapes.has(m));
    // A struct-view TARGET (some conversion views another shape's struct as this one: recordSrcView) cannot grow: the view reads its
    // source's fields at identical types, and a carried member would change that type. The carry edge then stays a struct view of the
    // wide struct, which is exact and never crosses the dyn boundary.
    if (carries) for (const m of ms) if (!L.carryShapes.has(m) && L.isStructViewTarget(m) && names.length > ownFields(m).length) return `carry-grows-a-view-target ${m}`;
    for (const m of ms) {
      if (!carries && names.length - ownFields(m).length > GROWTH_CAP) return `over-cap ${m} +${names.length - ownFields(m).length}`;
    }
    // OBLIGATION 1 — every field this adds to any member must be optional-
    // flavored, so the unset slot IS the undefined arm and every own-key
    // surface answers what JavaScript answers.
    for (const m of ms) {
      const have = new Set(ownFields(m).map((f) => f.name));
      const reserved = dropNames.get(m);
      for (const n of names) {
        if (have.has(n)) continue;
        if (reserved?.has(n) === true) return `added-shadows-a-drop-entry ${n}`;
        const t = byName.get(n)!.type;
        if (absentable(L, t)) continue;
        // A required member the own-key mask can hold absent: JSON data (number, boolean, string, record, array of them), whose
        // clear bit is read before the slot on every surface and whose static read throws; never an internal slot (no bit).
        // Other pointers stay out: a shape that gained one could no longer be serialized or printed where the program does.
        const maskable = L.reqAbsentSlotOk(t) && isJsonSafeType(t, (x) => L.shapes.get(x), (x) => L.unions.get(x)) &&
          !n.startsWith("%") && !ms.some((x) => internalSlotFields(shapeOf(x)).includes(n));
        const block = !maskable ? null : valuesCannotHold(L, m, t) ? "values-type" : absentSlotBlock(m, ms);
        if (maskable && block === null) continue;
        // MEASUREMENT ONLY, and REPORT-ONLY by construction (the rewrite
        // below refuses to run under it): what obligation 1 costs, counted
        // instead of assumed. Admitting a required added field needs a
        // per-instance own-key mask WRITER at every record construction --
        // ownPresentCondC falls back to the undefined-arm rule on an
        // instance whose mask byte 0 is zero, and a required field has no
        // arm to fall back to, so it answers "present" for a key the
        // object does not have.
        if (process.env["SCRIPTC_UNIFY_COUNT_REQUIRED"] === "1") continue;
        return `added-field-required ${m}+${n}:${t.kind}${block === null ? "" : ` (${block})`}`;
      }
    }
    // OBLIGATION 2 — one order that restricts to every member's own order.
    // A CARRY component (a spread literal widened to keep what its declared type lacks) has a member whose order nothing
    // witnesses: the declared type's own order, when no literal builds it and nothing baked or indexed it. Its enumeration order
    // IS whatever the carry literal spells (Node's object is that literal's), so it adopts the merged order instead of vetoing it.
    const freeOf = (m: string): boolean =>
      carries && !L.carryShapes.has(m) && !L.shapeOrderEvidence.has(m) && L.shapes.get(m)?.keyOrders === undefined &&
      L.enumOrderBakes.get(m)?.blocked !== true && L.enumOrderBakes.get(m)?.indexable.has("list") !== true;
    const bound = ms.filter((m) => !freeOf(m));
    const order = mergeOrders(bound.map((m) => orderOf(m)), names);
    if (order === null) return `order-cycle ${ms.join(",")}`;
    for (const m of bound) {
      const have = new Set(ownFields(m).map((f) => f.name));
      const restricted = order.filter((n) => have.has(n));
      const want = orderOf(m);
      if (restricted.length !== want.length || restricted.some((n, i) => n !== want[i])) {
        return `order-not-preserved ${m}`;
      }
    }
    const fields = names
      .map((n) => byName.get(n)!)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { fields, order };
  };

  const admitted = new Set<Edge>();
  const merged = new Map<string, { fields: { name: string; type: IrType }[]; order: string[] }>();
  for (;;) {
    let best: { edge: Edge; result: { fields: { name: string; type: IrType }[]; order: string[] } } | null = null;
    for (const e of edges) {
      if (admitted.has(e)) continue;
      const ra = find(e.from);
      const rb = find(e.to);
      if (ra === rb) {
        // Already one component through some other edge: the helper is the
        // identity either way, so the edge is admitted for free.
        admitted.add(e);
        continue;
      }
      const r = tryMerge(ra, rb);
      if (typeof r === "string") continue;
      // TIGHTEST UNION FIRST: the smallest merged field list wins, then the
      // smallest growth, then the edge's own name so the choice is stable.
      if (
        best === null ||
        r.fields.length < best.result.fields.length ||
        (r.fields.length === best.result.fields.length && `${e.from}:${e.to}` < `${best.edge.from}:${best.edge.to}`)
      ) {
        best = { edge: e, result: r };
      }
    }
    if (best === null) break;
    const ra = find(best.edge.from);
    const rb = find(best.edge.to);
    const all = new Set([...members.get(ra)!, ...members.get(rb)!]);
    parent.set(rb, ra);
    members.set(ra, all);
    members.delete(rb);
    merged.delete(rb);
    merged.set(ra, best.result);
    admitted.add(best.edge);
  }

  // Everything that never made it, named by the first rule that blocked it —
  // re-asked once at the fixpoint, so the reasons reported are the ones that
  // actually survived rather than the ones a mid-run state produced.
  for (const e of edges) {
    if (admitted.has(e)) continue;
    const r = tryMerge(find(e.from), find(e.to));
    if (typeof r === "string") {
      decline(r.split(" ")[0]!);
      note(`${e.from}->${e.to} ${r}`);
    }
  }

  const components = [...members.values()].filter((s) => s.size > 1).map((s) => [...s].sort());
  const outcome: UnifyOutcome = {
    helpers,
    candidates: edges.length,
    admitted: admitted.size,
    components,
    declined,
  };
  // MEASUREMENT ONLY: one JSONL row per compilation, never consulted by the
  // compiler. SCRIPTC_UNIFY=0 is the OFF dial for a differential against the
  // copy this pass replaces.
  const report = process.env["SCRIPTC_UNIFY_REPORT"];
  if (report !== undefined && report !== "") {
    try {
      appendFileSync(
        report,
        JSON.stringify({
          prog: process.env["SCRIPTC_WIDTH_CENSUS_PROG"] ?? "",
          remainder: L.remainder,
          ...outcome,
          // The width census's own flows, and how many of them this closed.
          sites: L.allWidthSites.length,
          closedSites: L.allWidthSites.filter((s) => find(s.fromId) === find(s.toId)).length,
          // Every merged shape and the component it landed in, so the
          // width census's own site rows can be joined against it.
          roots: Object.fromEntries(
            components.flatMap((c) => c.map((id) => [id, c[0]!] as const)),
          ),
        }) + "\n",
      );
    } catch {
      /* the report never fails a build */
    }
  }
  if (process.env["SCRIPTC_UNIFY_WHY"]) {
    const prog = process.env["SCRIPTC_WIDTH_CENSUS_PROG"] ?? "";
    for (const e of edges) if (admitted.has(e)) notes.push(`${e.from}->${e.to} ADMITTED`);
    for (const n of notes) console.error(`[unify] ${prog} ${n}`);
  }
  if (process.env["SCRIPTC_UNIFY_WHY"]) {
    const why = new Map<string, string>();
    for (const n of notes) { const at = n.indexOf(" "); if (!why.has(n.slice(0, at))) why.set(n.slice(0, at), n.slice(at + 1)); }
    const callers = new Map<string, { fn: string; loc: SrcLoc }[]>();
    const walk = (node: unknown, fn: string): void => {
      if (Array.isArray(node)) { for (const x of node) walk(x, fn); return; }
      if (node === null || typeof node !== "object") return;
      const o = node as Record<string, unknown>;
      if (o["kind"] === "call" && typeof o["callee"] === "string" && /^%(rec|arr)\./.test(o["callee"])) {
        const list = callers.get(o["callee"]) ?? [];
        list.push({ fn, loc: o["loc"] as SrcLoc });
        callers.set(o["callee"], list);
      }
      for (const v of Object.values(o)) if (v !== null && typeof v === "object") walk(v, fn);
    };
    for (const f of functions) walk(f.body, f.name);
    const texts = new Map<string, string>();
    const at = (loc: SrcLoc): string => {
      let t = texts.get(loc.file);
      if (t === undefined) { try { t = readFileSync(loc.file, "utf8"); } catch { t = ""; } texts.set(loc.file, t); }
      return `${loc.file.replace(/^.*?(provenance\/[0-9a-f]+|npm-trees\/[^/]+)\//, "")}:${t.slice(0, loc.start).split("\n").length}`;
    };
    const sites = (name: string, seen: Set<string>): string[] => {
      if (seen.has(name)) return [];
      seen.add(name);
      return (callers.get(name) ?? []).flatMap((c) => /^%(rec|arr)\./.test(c.fn) ? sites(c.fn, seen).map((s) => `${s}${name.startsWith("%arr") ? "" : " (nested)"}`) : [`${at(c.loc)}${name.startsWith("%arr") ? " [array]" : ""}`]);
    };
    for (const [key, name] of L.widthHelpers) {
      const [kind, from, to] = key.split(":");
      if (kind !== "rec" || find(from!) === find(to!)) continue;
      const fs_ = L.shapes.get(from!);
      const ts2 = L.shapes.get(to!);
      if (fs_ === undefined || ts2 === undefined) continue;
      const have = new Set(ts2.fields.map((f) => f.name));
      const drop = fs_.fields.filter((f) => !have.has(f.name)).map((f) => `${f.name}:${f.type.kind}`);
      if (drop.length === 0) continue;
      console.error(`[copy] ${from}->${to} why=${why.get(`${from}->${to}`) ?? "?"} drop=${drop.join(",")} sites=${[...new Set(sites(name, new Set()))].join(";") || "(none left)"}`);
    }
  }
  if (process.env["SCRIPTC_UNIFY"] === "0") return outcome;
  // The counting dial admits edges this pass cannot correctly rewrite.
  if (process.env["SCRIPTC_UNIFY_COUNT_REQUIRED"] === "1") return outcome;
  if (components.length === 0) return outcome;

  // ── the rewrite ────────────────────────────────────────────────────────
  // One canonical id per component: the member with the most fields, so the
  // widest shape's layout is the one that does not move and the narrow ones
  // point at it. Ties go to the lowest-numbered id, for determinism.
  const remap = new Map<string, string>();
  // The narrow side's accesses of a retyped slot: shape id (BEFORE the remap) -> field -> the type that side declared. Read off
  // the shapes now, before the canonical shape's field list is replaced by the merged one.
  const adapt = new Map<string, Map<string, IrType>>();
  for (const [root, ms] of members) {
    if (ms.size < 2) continue;
    const m = merged.get(root)!;
    for (const id of ms) {
      for (const f of shapeOf(id).fields) {
        const mf = m.fields.find((x) => x.name === f.name);
        if (mf !== undefined && mf.type.kind === "dyn" && f.type.kind !== "dyn") {
          const per = adapt.get(id) ?? new Map<string, IrType>();
          per.set(f.name, f.type);
          adapt.set(id, per);
        }
      }
    }
  }
  // each member's own fields, before the canonical shape takes the merged list
  const before = new Map<string, Set<string>>();
  for (const ms of members.values()) if (ms.size > 1) for (const id of ms) before.set(id, new Set(shapeOf(id).fields.map((f) => f.name)));
  for (const [root, ms] of members) {
    if (ms.size < 2) continue;
    const m = merged.get(root)!;
    const canonId = [...ms].sort((a, b) => {
      const d = shapeOf(b).fields.length - shapeOf(a).fields.length;
      return d !== 0 ? d : idNum(a) - idNum(b);
    })[0]!;
    // The canonical shape maps to ITSELF on purpose: a component whose
    // members disagree about more than one name (`{a,b}` against `{a,c}`)
    // grows the canonical too, and its own literals need completing exactly
    // like the narrow ones. The id rewrite that entry drives is a no-op.
    for (const id of ms) remap.set(id, canonId);
    const shape = shapeOf(canonId);
    // The canonical shape's OWN field types still name pre-merge shapes;
    // substitution below rewrites them in place along with everything else.
    const gains = [...ms].some((id) => m.fields.some((f) => !absentable(L, f.type) && !before.get(id)!.has(f.name)));
    if (gains) L.requiredAbsentTargets.add(canonId);
    if (gains || [...ms].some((x) => L.carryShapes.has(x))) {
      for (const id of ms) {
        if (!gains && (id === canonId || L.carryShapes.has(id))) continue;
        const sh = shapeOf(id);
        sh.fields = m.fields;
        sh.declaredOrder = m.order;
        const bake = L.enumOrderBakes.get(id);
        const before = L.liftedFns.length;
        if (bake?.indexable.has("inspect")) rebuildRecordInspect(L, id);
        for (const refill of bake?.refills ?? []) applyEnumRefill(L, refill, "rebuild");
        // helpers the rebuild interned (nested inspect helpers) exist only in liftedFns; the pass's function list must carry them
        for (let i = before; i < L.liftedFns.length; i++) if (!functions.includes(L.liftedFns[i]!)) functions.push(L.liftedFns[i]!);
      }
    }
    shape.fields = m.fields;
    shape.declaredOrder = m.order;
    // A hidden per-instance slot any member carried, the whole component
    // carries: the members are one struct now.
    for (const id of ms) {
      const s = shapeOf(id);
      if (s.tostr) shape.tostr = true;
      if (s.ownmask) shape.ownmask = true;
      if (s.srcproto) shape.srcproto = true;
      if (s.view) shape.view = true;
    }
  }

  // The helpers whose two ends landed in one component: the copy IS the
  // identity now, so the call goes and the function with it.
  const elided = new Set<string>();
  for (const e of edges) {
    if (find(e.from) === find(e.to)) {
      elided.add(e.helper);
      L.noteUnifiedPair(e.fromKey, e.toKey);
    }
  }

  // A component where some member gains a required slot: its literals leave it unwritten under the mask. The array copies
  // between its members go too: the elements are the same values now, and JavaScript hands on the array itself.
  for (const [root, ms] of members) {
    if (ms.size < 2) continue;
    if (!L.requiredAbsentTargets.has(remap.get(root)!)) continue;
    for (const [key, name] of L.widthHelpers) {
      if (!key.startsWith("arr:")) continue;
      const fn = functions.find((x) => x.name === name);
      const from = fn?.params[0]?.type;
      const to = fn?.returnType;
      if (from?.kind !== "array" || to?.kind !== "array" || from.elem.kind !== "record" || to.elem.kind !== "record") continue;
      if (ms.has(from.elem.shapeId) && ms.has(to.elem.shapeId)) elided.add(name);
    }
  }

  // `'k' in v` over a shape that just gained `k` under the mask: the instance answers. Before the rewrite, which renames the ids.
  for (const g of L.undeclaredInGuards) {
    const canon = remap.get(g.shapeId);
    if (canon === undefined || !L.requiredAbsentTargets.has(canon) || !shapeOf(canon).fields.some((f) => f.name === g.key)) continue;
    delete g.node["value"];
    Object.assign(g.node, { kind: "recordKeyPresent", obj: g.obj, shapeId: g.shapeId, field: g.key });
  }

  // `Object.hasOwn` over a shape that gained a masked member: its membership walk was built from the narrow field list.
  for (const [id, own] of before) {
    const canon = remap.get(id);
    if (canon === undefined || !L.requiredAbsentTargets.has(canon)) continue;
    const name = L.arrHofHelpers.get(`obj.hasOwn:${id}`);
    const fn = name === undefined ? undefined : functions.find((x) => x.name === name);
    if (fn === undefined) continue;
    const loc = fn.loc;
    const rRef: IrExpr = { kind: "varRef", localId: "r.0", type: { kind: "record", shapeId: id }, loc };
    const kRef: IrExpr = { kind: "varRef", localId: "k.0", type: STRING, loc };
    for (const f of shapeOf(canon).fields) {
      if (own.has(f.name) || absentable(L, f.type)) continue;
      fn.body.splice(fn.body.length - 1, 0, {
        kind: "if",
        cond: { kind: "strEq", negated: false, left: kRef, right: { kind: "strLit", value: f.name, type: STRING, loc }, type: BOOL, loc },
        then: [{ kind: "return", value: { kind: "recordKeyPresent", obj: rRef, shapeId: id, field: f.name, type: BOOL, loc }, loc }],
        else_: null,
        loc,
      });
    }
  }

  L.unifyRemap = remap;
  substitute(L, functions, remap, elided, adapt);

  // SC6004 speaks at the sites that still copy, and only those.
  {
    const kept = L.widthCopySites.filter((s) => canonOf(remap, s.fromId) !== canonOf(remap, s.toId));
    L.widthCopySites.length = 0;
    L.widthCopySites.push(...kept);
  }
  // A helper that no longer exists cannot carry a key-enumeration risk.
  for (const name of elided) L.keyRiskHelpers.delete(name);

  return outcome;
}

/** The shapes some value of which is built without a literal that establishes the own-key mask: a checked crossing's targets,
 * and the literals a spread or a desugaring spells. */
function collectUnmaskedShapes(functions: IrFunction[], L: Lowerer): Map<string, string> {
  const out = new Map<string, string>();
  const types = new Set<string>();
  const reach = (t: IrType): void => {
    if (t.kind === "record") {
      if (types.has(t.shapeId)) return;
      types.add(t.shapeId);
      out.set(t.shapeId, "checked-cast");
      const s = L.shapes.get(t.shapeId);
      for (const f of s?.fields ?? []) reach(f.type);
      if (s?.indexValue) reach(s.indexValue);
    } else if (t.kind === "union") {
      if (types.has(t.unionId)) return;
      types.add(t.unionId);
      for (const a of L.unions.get(t.unionId)?.arms ?? []) reach(a);
    } else if (t.kind === "array") reach(t.elem);
    else if (t.kind === "set") reach(t.elem);
    else if (t.kind === "map") reach(t.value);
  };
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    if (o["kind"] === "dynCheck") reach(o["type"] as IrType);
    if (o["kind"] === "recordLit" && o["presence"] !== true) {
      const t = o["type"] as { kind?: string; shapeId?: string } | undefined;
      if (t?.kind === "record" && t.shapeId !== undefined && !out.has(t.shapeId)) out.set(t.shapeId, "spread-literal");
    }
    for (const [k, v] of Object.entries(o)) if (k !== "loc") walk(v);
  };
  walk(functions);
  walk(L.globalsList);
  return out;
}

/** `r12` → 12, for a deterministic tie-break. */
function idNum(id: string): number {
  const n = Number(id.slice(1));
  return Number.isFinite(n) ? n : 0;
}

function canonOf(remap: Map<string, string>, id: string): string {
  return remap.get(id) ?? id;
}

/** A shape this pass may move at all. Tuples are positional and never width-
 * relate; an index signature carries an overflow map that is not a field
 * list; a builtin RENDERING and the internal `%` slot set are both part of a
 * shape's interned identity, and merging would move it under a value the
 * runtime itself builds. */
function mergeable(L: Lowerer, id: string): string | null {
  const s = L.shapes.get(id);
  if (!s) return "not-mergeable-unknown-shape";
  if (s.tuple) return "not-mergeable-tuple";
  // The target of a CLASS VIEW (`%obj.cview.<n>`): the helper was built, and its bound-method closures and own slots filled, for the shape as it stands;
  // growing the shape here (an optional member another literal carried) would leave the view with members nothing fills.
  for (const h of L.classViewHelpers.values()) if (h.toId === id) return "not-mergeable-class-view-target";
  // A shape some literal COMPLETED a required field of. Two reasons, and
  // each is on its own sufficient.
  //
  // The rewrite below completes every field a merged literal did not name,
  // and a completed literal's unnamed fields are exactly the ones no value
  // can spell -- absentValue throws on them, which is how this rule was
  // found rather than reasoned.
  //
  // And the arming runs AFTER this pass: requiredAbsentTargets holds the id
  // the LOWERING recorded, so a merge that elided that id would leave the
  // completed literal building a shape whose mask was never armed -- a store
  // past the end of the struct, silently, at the one construction that most
  // needs the bytes.
  if (L.requiredAbsentTargets.has(id)) return "not-mergeable-completed-literal";
  if (s.indexValue !== undefined) return "not-mergeable-index-signature";
  if (s.builtin !== undefined) return "not-mergeable-builtin-rendering";
  // A shape the order pass gave several key orders names each instance's order in a hidden byte, and its literals store it
  // (recordLit.ordIx). Merging it into another shape would move those literals under a struct without the byte, so it keeps
  // its own copy like the other shapes whose identity the runtime or the order pass depends on.
  if (s.keyOrders !== undefined) return "not-mergeable-several-key-orders";
  // ...and a shape with a key list carries the hidden order record its writes maintain.
  if (s.keyList === true) return "not-mergeable-key-list";
  if (internalSlotFields(s).length > 0 || s.fields.some((f) => f.name.startsWith("%"))) {
    return "not-mergeable-internal-slot";
  }
  return null;
}

/** Can an UNSET slot of this type spell "this instance does not have this
 * key"? Exactly recordWidthPlan's absent rule: an undefined-armed union, or
 * a dyn holding the dyn undefined. Nothing else, because nothing else is a
 * value every own-key surface already reads as absence. */
/** Does an `Object.values` / `Object.entries` helper built over shape `id` have an element type a member of type `t` cannot be?
 * (TypeScript types that result by the narrow members alone, so the helper could not be rebuilt over the merged shape.) */
function valuesCannotHold(L: Lowerer, id: string, t: IrType): boolean {
  return (L.enumOrderBakes.get(id)?.refills ?? []).some((r) => {
    const v = r.valueT;
    if (v === undefined || v === null || typeEquals(t, v)) return false;
    if (v.kind === "dyn") return !L.dynConvertible(t);
    return !(v.kind === "union" && t.kind !== "union" && L.armTag(v.unionId, t) >= 0);
  });
}

function absentable(L: Lowerer, t: IrType): boolean {
  if (t.kind === "dyn") return true;
  if (t.kind !== "union") return false;
  const def = L.unions.get(t.unionId);
  return def !== undefined && def.arms.some((a) => a.kind === "undefinedT");
}

/** The undefined value for an absentable slot — recordWidthPlan's `absent`
 * and `absentDyn` arms, written at a literal instead of at a copy. */
function absentValue(L: Lowerer, t: IrType, loc: SrcLoc): IrExpr {
  if (t.kind === "dyn") return dynUndefinedExpr(loc);
  if (t.kind !== "union") throw new Error("shape-unify bug: absent completion of a non-absentable field");
  const def = L.unions.get(t.unionId)!;
  const tag = def.arms.findIndex((a) => a.kind === "undefinedT");
  return {
    kind: "unionWrap",
    unionId: t.unionId,
    tag,
    value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
    type: t,
    loc,
  };
}

/** A type's spelling after the record substitution, with union ids left
 * exactly where they are — the test for "will these two type objects be
 * structurally identical once this pass has run?". */
function substKey(t: IrType, find: (id: string) => string, depth: number): string {
  if (depth > 32) return "…";
  switch (t.kind) {
    case "record":
      return `rec<${find(t.shapeId)}>`;
    case "array":
      return `array<${substKey(t.elem, find, depth + 1)}>`;
    case "map":
      return `map<${substKey(t.key, find, depth + 1)},${substKey(t.value, find, depth + 1)}>`;
    case "set":
      return `set<${substKey(t.elem, find, depth + 1)}>`;
    case "promise":
      return `promise<${substKey(t.inner, find, depth + 1)}>`;
    default:
      return typeKey(t);
  }
}

/** A type's identity UNDER a pending merge. Records answer their component's
 * root and stop — which is what terminates this on self-referential shapes —
 * and everything else expands structurally so that a union differing only in
 * a merged arm reads equal to its twin. */
function canonKey(L: Lowerer, t: IrType, find: (id: string) => string, depth: number): string {
  if (depth > 32) return "…";
  switch (t.kind) {
    case "record":
      return `rec<${find(t.shapeId)}>`;
    case "union": {
      const def = L.unions.get(t.unionId);
      if (!def) return `union<${t.unionId}>`;
      return `union[${def.arms.map((a) => canonKey(L, a, find, depth + 1)).join("|")}]`;
    }
    case "array":
      return `array<${canonKey(L, t.elem, find, depth + 1)}>`;
    case "map":
      return `map<${canonKey(L, t.key, find, depth + 1)},${canonKey(L, t.value, find, depth + 1)}>`;
    case "set":
      return `set<${canonKey(L, t.elem, find, depth + 1)}>`;
    case "promise":
      return `promise<${canonKey(L, t.inner, find, depth + 1)}>`;
    default:
      return typeKey(t);
  }
}

/** One order that restricts to every input order. Kahn's algorithm over the
 * precedence pairs the inputs state; null when two of them disagree, which
 * is a conflict like a field-type disagreement and declines the edge. The
 * available node with the earliest first appearance wins, so the merged
 * order reads like the members' own. */
function mergeOrders(orders: string[][], names: string[]): string[] | null {
  const first = new Map<string, number>();
  let seq = 0;
  for (const o of orders) for (const n of o) if (!first.has(n)) first.set(n, seq++);
  for (const n of names) if (!first.has(n)) first.set(n, seq++);
  const after = new Map<string, Set<string>>();
  const indeg = new Map<string, number>();
  for (const n of names) {
    after.set(n, new Set());
    indeg.set(n, 0);
  }
  for (const o of orders) {
    for (let i = 0; i + 1 < o.length; i++) {
      const a = o[i]!;
      const b = o[i + 1]!;
      if (!after.has(a) || !after.has(b)) return null;
      if (after.get(a)!.has(b)) continue;
      after.get(a)!.add(b);
      indeg.set(b, indeg.get(b)! + 1);
    }
  }
  const out: string[] = [];
  const ready = names.filter((n) => indeg.get(n) === 0);
  while (ready.length > 0) {
    ready.sort((a, b) => first.get(a)! - first.get(b)!);
    const n = ready.shift()!;
    out.push(n);
    for (const m of after.get(n)!) {
      indeg.set(m, indeg.get(m)! - 1);
      if (indeg.get(m) === 0) ready.push(m);
    }
  }
  return out.length === names.length ? out : null;
}

/** Every name a recordLit EVALUATES but does not store, per shape. Such a
 * name may not become a declared field of that shape (the validator reads a
 * drop entry over a declared field as a silently dropped store), so it is
 * reserved before admission rather than discovered at rewrite time. */
function collectDropNames(functions: IrFunction[], L: Lowerer, out: Map<string, Set<string>>): void {
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    if (o["kind"] === "recordLit") {
      const t = o["type"] as { kind?: string; shapeId?: string } | undefined;
      const fs = o["fields"];
      if (t?.kind === "record" && typeof t.shapeId === "string" && Array.isArray(fs)) {
        for (const f of fs as { name?: unknown; drop?: unknown }[]) {
          if (f.drop === true && typeof f.name === "string") {
            const s = out.get(t.shapeId) ?? new Set<string>();
            s.add(f.name);
            out.set(t.shapeId, s);
          }
        }
      }
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(functions);
  walk(L.globalsList);
}

/** The whole-IR rewrite: every shape id its component's canonical id, every
 * literal of a shape that grew completed with the undefined arm for what it
 * gained, and every call of a helper whose two ends met replaced by its own
 * argument. Types inside the shape and union tables move too — a merged
 * shape reached only as another shape's FIELD type is otherwise left naming
 * an id the module no longer declares. */
function substitute(L: Lowerer, functions: IrFunction[], remap: Map<string, string>, elided: Set<string>, adapt: Map<string, Map<string, IrType>>): void {
  const seen = new Set<object>();
  /** Returns the node that should stand in this slot — itself, except where
   * an elided helper's call collapses to its argument. */
  const walk = (n: unknown): unknown => {
    if (n === null || typeof n !== "object") return n;
    if (Array.isArray(n)) {
      if (seen.has(n)) return n;
      seen.add(n);
      for (let i = 0; i < n.length; i++) n[i] = walk(n[i]);
      return n;
    }
    if (seen.has(n)) return n;
    seen.add(n);
    const o = n as Record<string, unknown>;
    // The literal's completion has to read the shape it had BEFORE the id
    // moves — the fields it does not name are exactly what it gained.
    if (o["kind"] === "recordLit") {
      const t = o["type"] as { kind?: string; shapeId?: string } | undefined;
      if (t?.kind === "record" && typeof t.shapeId === "string") {
        const to = remap.get(t.shapeId);
        if (to !== undefined) {
          const target = L.shapes.get(to)!;
          const fs = o["fields"] as { name: string; value: IrExpr; overflow?: true; drop?: true }[];
          const named = new Set(fs.filter((f) => f.overflow !== true && f.drop !== true).map((f) => f.name));
          const loc = o["loc"] as SrcLoc;
          for (const f of target.fields) {
            if (named.has(f.name)) continue;
            // a required slot this literal does not have stays unwritten, and the mask says the key is absent
            if (!absentable(L, f.type)) {
              o["ownmask"] = true;
              continue;
            }
            fs.push({ name: f.name, value: absentValue(L, f.type, loc) });
          }
        }
      }
    }
    // A retyped slot: the narrow side's access names the shape it had BEFORE the id moves, and carries the type it declared.
    const origShape = typeof o["shapeId"] === "string" ? (o["shapeId"] as string) : undefined;
    const narrowOf = (field: unknown): IrType | undefined =>
      origShape !== undefined && typeof field === "string" ? adapt.get(origShape)?.get(field) : undefined;
    const litShape = o["kind"] === "recordLit" ? ((o["type"] as { shapeId?: string } | undefined)?.shapeId) : undefined;
    if (litShape !== undefined && adapt.has(litShape)) {
      for (const f of o["fields"] as { name: string; value: IrExpr; overflow?: true; drop?: true }[]) {
        const nt = adapt.get(litShape)!.get(f.name);
        if (nt !== undefined && f.overflow !== true && f.drop !== true) f.value = L.coerceToExpected(walk(f.value) as IrExpr, DYN);
      }
    }
    for (const key of Object.keys(o)) {
      if (key === "loc") continue;
      const v = o[key];
      if ((key === "shapeId" || key === "resultShapeId" || key === "srcShapeId") && typeof v === "string") {
        const to = remap.get(v);
        if (to !== undefined) o[key] = to;
        continue;
      }
      o[key] = walk(v);
    }
    // The retyped slot is a dyn now: a typed read casts what the slot holds, a typed write boxes what it stores. In place, so a
    // node reached through two parents is rewritten once for both.
    if (o["kind"] === "recordGet" && narrowOf(o["field"]) !== undefined) {
      const nt = narrowOf(o["field"])!;
      const inner = { ...o, type: DYN } as IrExpr;
      const cast = L.coerceToExpected(inner, nt);
      for (const k of Object.keys(o)) delete o[k];
      Object.assign(o, cast);
      return o;
    }
    if (o["kind"] === "recordSet" && narrowOf(o["field"]) !== undefined) {
      o["value"] = L.coerceToExpected(o["value"] as IrExpr, DYN);
    }
    // A view of a record whose two shapes became one is the record itself.
    if (o["kind"] === "recordSrcView" && o["srcShapeId"] === o["shapeId"]) return o["src"];
    // The copy that is now the identity. Done AFTER the argument is walked,
    // so the value handed up is fully rewritten.
    if (o["kind"] === "call" && typeof o["callee"] === "string" && elided.has(o["callee"])) {
      const args = o["args"] as IrExpr[];
      if (args.length === 1) return args[0];
    }
    return n;
  };
  walk(functions);
  walk(L.globalsList);
  // Class DEFS carry field types of their own, and moduleArtifacts assembles
  // the module's classes out of them AFTER this pass runs: a shape reached
  // only as a class field's type would otherwise keep naming an id the
  // module no longer declares.
  for (const c of L.classes.values()) walk(c.def);
  for (const f of L.ffiImports) walk(f);
  // Field and index types of every shape, and every union's arms: reached by
  // neither of the two walks above.
  for (const s of L.shapes.shapes) {
    for (const f of s.fields) f.type = walk(f.type) as IrType;
    if (s.indexValue) s.indexValue = walk(s.indexValue) as IrType;
  }
  for (const u of L.unions.unions) {
    for (let i = 0; i < u.arms.length; i++) u.arms[i] = walk(u.arms[i]) as IrType;
  }
  // The registered own-key guards and inspect prefixes name shapes directly.
  for (const g of L.ownKeyGuards) {
    const to = remap.get(g.shapeId);
    if (to !== undefined) g.shapeId = to;
  }
  for (const g of L.slotFilledGuards) {
    const to = remap.get(g.shapeId);
    if (to !== undefined) g.shapeId = to;
  }
  for (const n of L.nullProtoRenderings) {
    const to = remap.get(n.shapeId);
    if (to !== undefined) n.shapeId = to;
  }
  // The elided helpers themselves: nothing calls them any more.
  if (elided.size > 0) {
    const drop = (fns: IrFunction[]): void => {
      for (let i = fns.length - 1; i >= 0; i--) if (elided.has(fns[i]!.name)) fns.splice(i, 1);
    };
    drop(functions);
    drop(L.liftedFns);
  }
}


/** May a field of type `t` ride a checked-dynamic slot? The narrow side reads it back through the validated extraction
 * (dynCheck) and writes it through the box, so the type needs both, and only the kinds whose box keeps IDENTITY qualify: a
 * class instance is the same object, a scalar is a value. Records, arrays and unions would come back as a rebuilt copy, which
 * is the defect this arm closes, so they keep the copy and the SC6004 advice. */
function dynSlotWhy(L: Lowerer, t: IrType): string | null {
  if (t.kind !== "object" && t.kind !== "string" && t.kind !== "f64" && t.kind !== "bool") return `dynslot-kind-${t.kind}`;
  const getR = (id: string): IrRecordShape | undefined => L.shapes.get(id);
  const getU = (id: string) => L.unions.get(id);
  if (!canConvertToDyn(t, getR, getU)) return "dynslot-no-box";
  if (!canDynCheckTo(t, getR, getU)) return "dynslot-no-check";
  return null;
}

/** Shape ids some node reads or writes through a COMPUTED key, an order record, a view, or a null-proto marker. */
function collectKeyedShapes(functions: IrFunction[], L: Lowerer): { keyed: Set<string>; written: Map<string, Set<string>> } {
  const kinds = new Set([
    "recordKeyGet", "recordKeySet", "recordKeyDelete", "recordOrd", "recordProtoHasKey", "recordOvfKeys", "recordOvfHas",
    "recordOvfSlots", "recordOvfSlotGet", "recordHasSrc", "recordSrcGet", "recordSrcPresent",
    "recordSrcSet", "recordSrcView", "recordNullProto", "recordKeyOrderIs",
  ]);
  const out = new Set<string>();
  const written = new Map<string, Set<string>>();
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    if (o["kind"] === "recordSet" && typeof o["shapeId"] === "string" && typeof o["field"] === "string") {
      const s = written.get(o["shapeId"] as string) ?? new Set<string>();
      s.add(o["field"] as string);
      written.set(o["shapeId"] as string, s);
    }
    if (typeof o["kind"] === "string" && kinds.has(o["kind"] as string)) {
      for (const k of ["shapeId", "srcShapeId"]) if (typeof o[k] === "string") out.add(o[k] as string);
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(functions);
  walk(L.globalsList);
  return { keyed: out, written };
}
