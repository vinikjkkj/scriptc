/* Per-shape C emission: class/record struct definitions and their RC/trace
 * helper families, the hierarchy vtable machinery (slot structs, per-class
 * instances, exact-signature adapter thunks), and the capture-box
 * constructors. Everything here is driven by the class graph (ClassMeta,
 * VtSlot) the emitter builds up front; emission ORDER is part of the C. */
import { uc } from "./union-rep.js";
import { selfcbFields } from "../selfcb.js";
import type { CEmitter } from "./emitter.js";
import type { IrBuiltinRendering, IrFunction, OwnMaskShape } from "../../ir/nodes.js";
import { isBlobArm, storageFields, DYN, IrClassDef, IrType, moduleUsesCtorName, ORD_MEMBER, orderRecordPlanCached, OWNMASK_SRC_NULL_PROTO, RUNTIME_EMITTER_CLASS, RUNTIME_ERROR_CLASSES, RUNTIME_STREAM_CLASSES, funcOf, isRefCounted, mapOf, nullProtoRule, ownMaskBytes, ownMaskKeyBit, STRING } from "../../ir/nodes.js";
import { mangleClassGcFree, mangleClassNew, mangleClassRelease, mangleClassReleaseDirect, mangleClassRetain, mangleClassStruct, mangleClassTrace, mangleCtorThunk, mangleField, mangleFunction, mangleRecordGcFree, mangleRecordNew, mangleRecordRelease, mangleRecordRetain, mangleRecordStruct, mangleRecordTrace, mangleVtAdapter, mangleVtInstance, mangleVtStruct } from "../mangle.js";
import { arrayElemIsRef, boxKindC, cDecl, cType, elemKindC, mapValKindC, rcAdapters, releaseCallC, vAdapters } from "./emit-types.js";

/** The overflow map's C member name on index-signature record structs.
 * User fields mangle to `sc_fld_*`, so no field can collide. */
export const OVERFLOW_MEMBER = "sc_ovf";

/** Declared fields beside a `dyn` overflow: the shape whose key order a reshape may have recorded in the overflow
 * (scr_map_has_order_marks), and whose readers then take it from the record-to-dyn conversion. */
export function replaysKeyOrder(shape: { tuple?: boolean | undefined; indexValue?: { kind: string } | undefined; fields: readonly unknown[] }): boolean {
  return !shape.tuple && shape.indexValue?.kind === "dyn" && shape.fields.length > 0;
}

/** The HIDDEN per-instance toString slot's C member name on shapes that
 * armed it (IrRecordShape.tostr) — a `ScrClosure *` holding a
 * zero-argument string-returning closure, laid out AFTER the declared
 * fields and after the overflow map so no existing member's offset moves.
 * User fields mangle to `sc_fld_*` and the overflow map is `sc_ovf`, so
 * nothing can collide. NULL on every fresh record (calloc / scr_cyc_alloc
 * zero it), which is exactly "this record carries no toString" and is the
 * case where Object.prototype.toString's constant IS Node's answer. */
export const TOSTR_MEMBER = "sc_tostr";

/** The HIDDEN per-instance OWN-KEY mask's C member name on shapes that
 * armed it (IrRecordShape.ownmask) — `1 + ceil(nfields/8)` bytes laid out
 * LAST, after the declared fields, the overflow map and the toString slot,
 * so no existing member's offset moves. Byte 0 is the VALIDITY flag and
 * field `i` owns bit `1 << (i & 7)` of byte `1 + (i >> 3)`.
 *
 * calloc / scr_cyc_alloc zero it, so a fresh record reads "no mask", which
 * is exactly right for every record NOT materialised out of a dynamic
 * value: its own keys really are its shape's, answered by the undefined-arm
 * rule every surface already uses. A dynCheck builder stamps byte 0 and the
 * own bits it observed through scr_dyn_obj_own_data, and from there the
 * enumeration surfaces answer the SOURCE object's own keys instead of the
 * struct's declared field list. It is not refcounted and not traced (plain
 * bytes), so it appears in neither rcMembers nor the trace body. */
export const OWNMASK_MEMBER = "sc_own";
/** The hidden per-instance SOURCE [[Prototype]] slot's C member name
 * (IrRecordShape.srcproto). LAST in the struct, so no existing member's
 * offset moves. */
export const SRCPROTO_MEMBER = "sc_srcproto";
/** The hidden member of a VIEW-capable shape (IrRecordShape.view): the dyn OBJECT the record is a view of,
 * NULL when the record was built any other way. Last in the struct, so no existing member moves. */
export const VIEW_MEMBER = "sc_view";
/** Test control (SCRIPTC_DYNVIEW_MUTANT=nounreg): leave the registry's release hooks out, so SCR_DYNVIEW_CHECK=1 has a missed hook to find. */
const DYNVIEW_NOUNREG = process.env["SCRIPTC_DYNVIEW_MUTANT"] === "nounreg";
/** The hidden member of a shape with several key orders (IrRecordShape.keyOrders): which one this instance was built in.
 * Last in the struct, so no existing member moves; zero (the shape's declaredOrder) on every record built any other way. */
export const KEYIX_MEMBER = "sc_kx";
/** The hidden order record of a shape with a key list (IrRecordShape.keyList): [0] = how many late keys, [1..] = their field
 * ordinals in the order they were first written (the runtime's scr_ord_note / scr_ord_forget). Last in the struct. */
export const KEYLIST_MEMBER = "sc_ol";

/** The C condition under which field `fieldName` of `shape` is one of the
 * receiver's OWN keys — the single question Object.keys, JSON.stringify,
 * the record→dyn walker and Object.hasOwn all ask, spelled once so they
 * cannot drift apart. `utag` is the field's undefined-arm tag, or -1.
 * Null means "unconditionally present" (nothing to emit).
 *
 * On an UNARMED shape this is exactly today's rule — the undefined arm is
 * the presence signal — so a shape no dynCheck materialises emits the same
 * bytes it always has. On an ARMED shape the mask's VALIDITY byte chooses:
 * an instance a crossing wrote answers from the bits it observed on the
 * source object, and every other instance (a literal, a width copy, a
 * fresh record) falls through to the same undefined-arm rule. */
export function ownPresentCondC(
  shape: OwnMaskShape,
  fieldName: string,
  recv: string,
  utag: number,
  fieldType: IrType,
  dropUndefined: boolean,
  orSlot = false,
  /** The FIELD-RUN LOOP's spelling (ir/field-run-loops.ts): the member is read through a table by the loop index, so its slot expression and its mask byte and bit are
   * C expressions, and `hasBit` says whether the run owns a bit at all. Absent for every per-field emission, which is unchanged byte for byte. */
  at?: { fieldRef: string; byte: string; bit: string; hasBit: boolean },
): string | null {
  const armTest = utag >= 0 ? `${uc.tag(fieldType, at !== undefined ? at.fieldRef : `${recv}->${mangleField(fieldName)}`)} != ${utag}` : null;
  // INTERNAL SLOTS take no bit — ownMaskKeyBit carries the whole argument,
  // and it is the one question the builder, this condition, the write side
  // and the record→dyn walker all ask.
  const bit = at !== undefined ? (at.hasBit ? { byte: at.byte, bit: at.bit } : null) : ownMaskKeyBit(shape, fieldName);
  if (!bit) return armTest;
  const m = `${recv}->${OWNMASK_MEMBER}`;
  // `orSlot` is `in`'s question: own OR inherited, and a crossing's
  // inherited member is a clear bit over a value in the slot.
  const maskOwn = orSlot && armTest !== null
    ? `(((${m}[${bit.byte}] & ${bit.bit}) != 0) || (${armTest}))`
    : `((${m}[${bit.byte}] & ${bit.bit}) != 0)`;
  const ownTest = `(${m}[0] ? ${maskOwn} : (${armTest ?? "true"}))`;
  if (!dropUndefined) return ownTest;
  // JSON.stringify drops an undefined-VALUED property even when it is the
  // object's own — `JSON.stringify({a: undefined})` is `{}` — so the two
  // tests are a conjunction here and the mask alone is not enough.
  const ownOnly = `(${m}[0] ? ((${m}[${bit.byte}] & ${bit.bit}) != 0) : true)`;
  return armTest === null ? ownOnly : `((${armTest}) && ${ownOnly})`;
}

/** The C expression for "is this record instance a NULL-PROTOTYPE object?"
 * — nullProtoRule's row, in C. A shape no crossing armed folds to the
 * literal `true`/`false` and costs nothing; an armed shape asks the
 * instance's mask byte 0, falling back to the shape's own claim for an
 * instance no crossing wrote (a runtime-built os.userInfo(), which really
 * IS null-prototype). */
export function nullProtoCondC(
  shape: OwnMaskShape & { builtin?: IrBuiltinRendering },
  recv: string,
): string {
  const rule = nullProtoRule(shape);
  if (rule.kind === "const") return rule.value ? "true" : "false";
  const m = `${recv}->${OWNMASK_MEMBER}`;
  return `(${m}[0] ? ((${m}[0] & ${OWNMASK_SRC_NULL_PROTO}) != 0) : ${rule.claim ? "true" : "false"})`;
}

/** True when the class descends from a runtime stream class: its struct
 * embeds the FULL ScrStream prefix (registry, display name, state
 * pointer) and its RC/trace helpers delegate the state block to
 * scr_stream_st_*. */
function streamRooted(meta: ClassMeta): boolean {
  for (let m = meta.base; m; m = m.base) {
    if (RUNTIME_STREAM_CLASSES.has(m.def.name)) return true;
  }
  return false;
}

/** One virtual method slot of a hierarchy: the ROOT-MOST declaring class
 * owns the slot; its declaration's IrFunction fixes the slot's C signature
 * (`this` typed as the declarer — implementations sit behind reinterpreting
 * adapters). Only methods overridden somewhere get slots. */
export interface VtSlot {
  method: string;
  declarer: ClassMeta;
  fn: IrFunction;
  /** The slot's C member name, unique WITHIN its root's vtable struct:
   * sibling branches can each own a slot for the same method name
   * (mangleVtSlot's occurrence ordinal disambiguates). */
  member: string;
}

/** Per-class node of the class graph (see CEmitter.classMeta). `pre`/`post`
 * are the preorder interval over the whole-program class forest — a class's
 * descendants are exactly the classes whose `pre` lies inside it, which is
 * both the instanceof check and the slot-lookup subtree test. */
export interface ClassMeta {
  def: IrClassDef;
  base: ClassMeta | null;
  children: ClassMeta[];
  root: ClassMeta;
  pre: number;
  post: number;
  hierarchy: boolean;
  /** Root classes: the hierarchy's slots in DFS-declaration order. */
  slots: VtSlot[];
}

/** Per-shape C structs + RC helpers for classes AND record shapes (the
   * layouts are identical: `size_t rc` header + fields). All structs are
   * forward-declared first so fields can reference any shape regardless of
   * order (classes nesting records, records nesting classes, mutual
   * references), and the RC helpers are prototyped before any body so a
   * release can call another shape's release regardless of emission order.
   * The `_v` adapters give boxes untyped RC entry points without UB casts.
   *
   * Cycle-capable shapes (the constructor fixpoint) additionally get a
   * cycle header (scr_cyc_alloc) plus two collector entry points: a trace
   * visiting exactly the cycle-capable fields, and a teardown releasing
   * exactly the other refcounted fields (the trace/teardown complement
   * contract in scr_runtime.h) — and their retain/release feed the
   * candidate-root buffer. Acyclic shapes keep the lean 1-word header. */
  export function emitStructDefs(E: CEmitter, out: string[]): void {
    // Where the DECLARATION half goes: the shared header when the program
    // is emitted as several TUs, and `out` itself otherwise -- so a
    // single-TU file keeps the historical line order byte for byte.
    const decl = E.protoOut(out);
    interface StructShape {
      struct: string;
      newFn: string;
      retain: string;
      release: string;
      trace: string;
      gcFree: string;
      traced: boolean;
      fields: readonly { name: string; type: IrType }[];
      /** Records with a string index signature: the overflow map's VALUE
       * type. The struct carries a trailing `ScrMap *` member the shape's
       * new/release/trace treat as one more (map-typed) field. */
      indexValue?: IrType;
      /** Records that armed the hidden toString slot: one more trailing
       * `ScrClosure *` member, treated as one more (func-typed) field by
       * new/release/trace. Class shapes never carry it (a class keeps its
       * own methods; only MATERIALIZING into a record loses them). */
      tostr?: true;
      /** Records that armed the hidden own-key mask: one more trailing
       * plain-byte member (`ownMaskBytes`), carried by neither the RC
       * members nor the trace. */
      ownmask?: true;
      /** Records that armed the hidden SOURCE [[Prototype]] slot: one more
       * trailing `ScrDyn *` member, treated as one more (dyn-typed) field
       * by new/release/trace. */
      srcproto?: true;
      /** View-capable records (IrRecordShape.view): one more trailing `ScrDyn *`, treated as one more
       * (dyn-typed) field by new/release/trace. */
      view?: true;
      canon?: true;
      /** A record with several key orders (IrRecordShape.keyOrders): one more trailing plain byte, carried by neither the RC
       * members nor the trace. */
      keyOrders?: string[][];
      /** A record with a key list (IrRecordShape.keyList): one more trailing plain-byte record of 1 + fields.length bytes. */
      keyList?: true;
      /** Class shapes whose hierarchy has inferred fields: the bytes of the
       * per-instance order record (ir/nodes.ts ORD_MEMBER), laid out first among
       * the fields so every class of the hierarchy shares its offset. */
      ordBytes?: number;
      comment: string;
      /** Class shapes only; hierarchy members get the vtable machinery. */
      meta: ClassMeta | null;
    }
    // Runtime-provided classes (the builtin Error hierarchy) emit NOTHING
    // here — struct, RC helpers, and vtables live in the runtime. They keep
    // their ClassMeta (preorder numbering, instanceof constants, vtable
    // struct type for user subclasses); main() stamps their intervals.
    const shapes: StructShape[] = [
      ...(E.mod.classes ?? []).filter((cls) => !cls.runtime).map((cls) => ({
        struct: mangleClassStruct(cls.name),
        newFn: mangleClassNew(cls.name),
        retain: mangleClassRetain(cls.name),
        release: mangleClassRelease(cls.name),
        trace: mangleClassTrace(cls.name),
        gcFree: mangleClassGcFree(cls.name),
        traced: E.tracedShapes.has(`object:${cls.name}`),
        fields: storageFields(cls), // the narrow fields (ir/narrow-slot.ts) own no struct storage: the layout list leaves them out
        ordBytes: orderRecordPlanCached(E.mod.classes ?? []).recordBytes(cls.name),
        comment: `class ${cls.name}`,
        meta: E.classMeta.get(cls.name) ?? null,
      })),
      ...(E.mod.records ?? []).map((rec) => ({
        struct: mangleRecordStruct(rec.id),
        newFn: mangleRecordNew(rec.id),
        retain: mangleRecordRetain(rec.id),
        release: mangleRecordRelease(rec.id),
        trace: mangleRecordTrace(rec.id),
        gcFree: mangleRecordGcFree(rec.id),
        traced: E.tracedShapes.has(`record:${rec.id}`),
        fields: rec.fields,
        ...(rec.indexValue ? { indexValue: rec.indexValue } : {}),
        ...(rec.tostr ? { tostr: true as const } : {}),
        ...(rec.ownmask ? { ownmask: true as const } : {}),
        ...(rec.srcproto ? { srcproto: true as const } : {}),
        ...(rec.view ? { view: true as const } : {}),
        ...(rec.canon ? { canon: true as const } : {}),
        ...(rec.keyOrders ? { keyOrders: rec.keyOrders } : {}),
        ...(rec.keyList ? { keyList: true as const } : {}),
        comment: `record ${rec.id} { ${rec.fields.map((f) => f.name).join("; ")}${rec.indexValue ? "; [key: string]" : ""} }`,
        meta: null,
      })),
    ];
    if (shapes.length === 0) return;
    const inHierarchy = (s: StructShape): boolean => s.meta !== null && s.meta.hierarchy;
    // The RC-relevant members of a shape: every field, plus the overflow
    // map on index-signature shapes — release/trace/teardown treat it as
    // one more map-typed member (traceAdapterC's map rule answers whether
    // the record's trace must visit it).
    const rcMembers = (s: StructShape): { member: string; type: IrType; name: string }[] => [
      ...s.fields.map((f) => ({ member: mangleField(f.name), type: f.type, name: f.name })),
      ...(s.indexValue
        ? [{ member: OVERFLOW_MEMBER, type: mapOf(STRING, s.indexValue), name: "[key: string] overflow" }]
        : []),
      // The hidden toString slot is one more refcounted member: released
      // with the record, TRACED as a closure edge (it captures the very
      // instance the projection materialized, so a cycle really can pass
      // through it — the collector's trace/teardown complement contract
      // requires it on the trace side, not the teardown side).
      ...(s.tostr ? [{ member: TOSTR_MEMBER, type: funcOf([], STRING), name: "<toString> slot" }] : []),
      // The hidden SOURCE [[Prototype]] slot is one more refcounted member,
      // and a dyn one: released with the record and TRACED, because a dyn
      // graph really can point back at the shape holding it (the
      // cycle-capability fixpoint's dyn rule says so, and this slot joins
      // that fixpoint the way <overflow> and <toString> do).
      ...(s.srcproto ? [{ member: SRCPROTO_MEMBER, type: DYN, name: "<source prototype> slot" }] : []),
      // The VIEW slot (IrRecordShape.view): the object the record is a view of, one more dyn member, released
      // and traced like the source-prototype slot (a dyn graph can point back at the shape holding it).
      ...(s.view ? [{ member: VIEW_MEMBER, type: DYN, name: "<view> slot" }] : []),
    ];
    // CLASS newFns start every undefined-armed union field at JS's
    // `undefined` — the interned immortal unit instance — instead of the
    // calloc NULL: tsc's strictPropertyInitialization accepts such fields
    // with no initializer and no constructor assignment (undefined is in
    // the type), so a fresh instance is readable before any assignment
    // runs — a method assigns later, a constructor branch skips it, a base
    // constructor's virtual call reads a derived field before super()
    // returns. Node reads `undefined` there; a NULL ScrUnion would be a
    // segfault. Class shapes only: record shapes are fully written at
    // every construction site (literal lowering fills omitted optional
    // fields, the dynCheck/JSON builders fill missing keys), and the
    // immortal instance costs nothing if overwritten (releases skip it).
    const undefFieldInitC = (s: StructShape): string[] =>
      s.meta === null ? [] : s.fields.flatMap((f) => E.undefFieldInitLineC(f.name, f.type, s.meta!.def.absentInit?.includes(f.name) === true));
    // The overflow map's construction call (in the shape's newFn): value
    // handling is type-directed exactly like a user Map's.
    const overflowNewC = (s: StructShape): string => {
      const v = s.indexValue!;
      const valKind = mapValKindC(v);
      if (valKind !== "SCR_MAP_VAL_REF") {
        return `scr_map_new(SCR_MAP_KEY_STR, ${valKind}, NULL, NULL, NULL)`;
      }
      const rc = vAdapters(v);
      return `scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_REF, &${rc.retain}, &${rc.release}, ${E.traceArgC(v)})`;
    };

    for (const s of shapes) {
      decl.push(`typedef struct ${s.struct} ${s.struct}; /* ${s.comment} */`);
    }
    decl.push("");
    for (const s of shapes) {
      decl.push(`struct ${s.struct} { /* ${s.comment} */`, `  size_t rc;`);
      if (inHierarchy(s)) {
        // The hierarchy prefix: base fields follow at identical offsets in
        // every subclass, so vt must sit between rc and the field list.
        decl.push(`  const ScrVt *vt;`);
        if (s.meta!.root.def.name === RUNTIME_EMITTER_CLASS) {
          // Emitter subclasses embed ScrEmitter's remaining prefix (the
          // registry and display-name slots) so an upcast to ScrEmitter*
          // is the usual pointer reinterpret. Carried by the BACKEND —
          // the IR field lists stay empty for it.
          decl.push(
            `  ScrEeReg *sc_eereg; /* EventEmitter registry (ScrEmitter prefix) */`,
            `  const char *sc_eecls; /* EventEmitter display name (ScrEmitter prefix) */`,
          );
          if (streamRooted(s.meta!)) {
            // Stream subclasses embed ScrStream's remaining slot: the
            // state pointer, NULL until the constructor's super(options)
            // reaches scr_stream_init_* — so an upcast to ScrStream* (and
            // on through ScrEmitter*) is the usual pointer reinterpret.
            decl.push(`  ScrStreamState *sc_st; /* stream state (ScrStream prefix) */`);
          }
        }
      }
      if (s.ordBytes !== undefined && s.ordBytes > 0) {
        decl.push(`  uint8_t ${ORD_MEMBER}[${s.ordBytes}]; /* hidden per-instance order record of the inferred fields */`);
      }
      for (const f of s.fields) {
        decl.push(`  ${cDecl(f.type, mangleField(f.name))}; /* ${f.name} */`);
      }
      if (s.indexValue) {
        decl.push(`  ScrMap *${OVERFLOW_MEMBER}; /* [key: string] overflow (string-keyed) */`);
      }
      if (s.tostr) {
        decl.push(`  ScrClosure *${TOSTR_MEMBER}; /* hidden per-instance toString slot (NULL = the constant) */`);
      }
      if (s.ownmask) {
        decl.push(
          `  uint8_t ${OWNMASK_MEMBER}[${ownMaskBytes(s)}]; /* hidden per-instance own-key mask ([0] = valid) */`,
        );
      }
      if (s.srcproto) {
        decl.push(
          `  ScrDyn *${SRCPROTO_MEMBER}; /* hidden per-instance source [[Prototype]] (NULL = no crossing / no chain) */`,
        );
      }
      if (s.view) {
        decl.push(`  ScrDyn *${VIEW_MEMBER}; /* the object this record is a view of (NULL = a plain struct) */`);
      }
      if (s.keyOrders) {
        decl.push(`  uint8_t ${KEYIX_MEMBER}; /* hidden per-instance key-order index (into the shape's ${s.keyOrders.length} orders; 0 = declared) */`);
      }
      if (s.keyList) {
        decl.push(`  uint8_t ${KEYLIST_MEMBER}[${1 + s.fields.length}]; /* hidden per-instance order record of the keys written after construction */`);
      }
      decl.push(`};`);
    }
    decl.push("");
    // Vtable struct typedefs are named after hierarchy ROOTS, which may be
    // a runtime error class (a user `extends Error` subclass's vtable
    // instance is typed by the %Error root's struct) — so typedefs come
    // from the EMITTED hierarchy classes' roots, while adapter prototypes,
    // instances, and helpers stay shapes-only (the runtime owns the
    // builtin classes; a subclass-free Error tree emits nothing at all).
    E.emitVtableDecls(decl, shapes.filter(inHierarchy).map((s) => s.meta!));
    for (const s of shapes) {
      decl.push(
        `${E.link}${s.struct} *${s.retain}(${s.struct} *o);`,
        `${E.link}void ${s.release}(${s.struct} *o);`,
        `${E.link}${s.struct} *${s.newFn}(void);`,
      );
      if (inHierarchy(s)) {
        decl.push(`${E.link}void ${mangleClassReleaseDirect(s.meta!.def.name)}(void *o0);`);
      }
      if (s.traced) {
        decl.push(
          `${E.link}void ${s.trace}(void *o, ScrTraceVisit visit, void *ctx);`,
          `${E.link}void ${s.gcFree}(void *o);`,
        );
      }
      // The void RC adapters have never been prototyped: in one file the
      // definition sits a few hundred lines above the container
      // construction that takes its address. Split, that address is in
      // another TU. E.decl is a no-op for a single TU, so the historical
      // file does not gain a line.
      E.decl(
        `void *${s.retain}_v(void *o);`,
        `void ${s.release}_v(void *o);`,
      );
    }
    decl.push("");
    E.emitVtableInstances(out, shapes.filter(inHierarchy).map((s) => s.meta!));
    for (const s of shapes) {
      if (inHierarchy(s)) {
        E.emitHierarchyClassHelpers(out, s.meta!, s);
        continue;
      }
      // NULL-tolerant: zeroed fields (calloc) and user `null as unknown as C`
      // casts can put NULL where an object is expected.
      if (!s.traced) {
        out.push(
          `${E.link}${s.struct} *${s.retain}(${s.struct} *o) {`,
          `  if (o && o->rc != SIZE_MAX) o->rc++;`,
          `  return o;`,
          `}`,
          `${E.link}void ${s.release}(${s.struct} *o) {`,
          `  if (!o || o->rc == SIZE_MAX) return;`,
          `  if (--o->rc == 0) {`,
        );
        if (s.canon === true && !DYNVIEW_NOUNREG) out.push(`    scr_dynview_unreg(o, o->${VIEW_MEMBER}, (const void *)&${s.release}); /* the one record of its dynamic view leaves the table */`);
        {
          const g = numSlotGhostsC(s.meta?.def);
          if (g !== "") out.push(`    SCR_PROPS_GHOST_SUB(${g});`);
        }
        for (const m of rcMembers(s)) {
          if (!isRefCounted(m.type)) continue;
          const field = `o->${m.member}`;
          out.push(`    if (${field}) ${releaseCallC(m.type, field)};`);
        }
        out.push(
          `    scr_obj_free_note();`,
          `    free(o);`,
          `  }`,
          `}`,
          `${E.link}${s.struct} *${s.newFn}(void) {`,
          `  ${s.struct} *o = calloc(1, sizeof *o);`,
          `  if (!o) { ${E.oomAbortC()}; }`,
          `  o->rc = 1;`,
          ...undefFieldInitC(s),
          ...(s.indexValue ? [`  o->${OVERFLOW_MEMBER} = ${overflowNewC(s)};`] : []),
          `  scr_obj_alloc_note();`,
          `  return o;`,
          `}`,
          `${E.link}void *${s.retain}_v(void *o) { return ${s.retain}((${s.struct} *)o); }`,
          `${E.link}void ${s.release}_v(void *o) { ${s.release}((${s.struct} *)o); }`,
          ``,
        );
        continue;
      }
      // Cycle-capable shape: cycle-headered allocation, root-buffer hooks
      // on release, and the trace/teardown complement pair.
      const lazyGate = lazyCycleGateC(E, s.meta?.def, s.fields);
      // CONTAINER BIT (ir/cbit.ts): a gated instance is a possible cycle root only once a container was stored into it.
      const cbit = s.meta?.def.cbit === true && lazyGate === null;
      const cbitGate = cbit ? `scr_cyc_hdr(o)->blk & SCR_CYC_CBIT` : null;
      const tracedFields = rcMembers(s).filter((m) => E.traceAdapterC(m.type) !== null);
      const untracedRefFields = rcMembers(s).filter(
        (m) => isRefCounted(m.type) && E.traceAdapterC(m.type) === null,
      );
      out.push(
        `${E.link}${s.struct} *${s.retain}(${s.struct} *o) {`,
        `  if (o && o->rc != SIZE_MAX) {`,
        `    o->rc++;`,
        `    scr_cyc_mark_live(o);`,
        `  }`,
        `  return o;`,
        `}`,
        `${E.link}void ${s.release}(${s.struct} *o) {`,
        `  if (!o || o->rc == SIZE_MAX) return;`,
        `  if (--o->rc == 0) {`,
        `    scr_cyc_on_dead(o);`,
      );
      if (s.canon === true && !DYNVIEW_NOUNREG) out.push(`    scr_dynview_unreg(o, o->${VIEW_MEMBER}, (const void *)&${s.release}); /* the one record of its dynamic view leaves the table */`);
      {
        const g = numSlotGhostsC(s.meta?.def);
        if (g !== "") out.push(`    SCR_PROPS_GHOST_SUB(${g});`);
      }
      for (const m of rcMembers(s)) {
        if (!isRefCounted(m.type)) continue;
        const field = `o->${m.member}`;
        out.push(`    if (${field}) ${releaseCallC(m.type, field)};`);
      }
      out.push(
        `    scr_obj_free_note();`,
        `    scr_cyc_free(o);`,
        `  } else${cbitGate !== null ? ` if (${cbitGate})` : lazyGate === null ? "" : ` if (${lazyGate})`} {`,
        ...rootReleaseC(s.struct, s.meta !== undefined ? rcMembers(s) : []),
        `  }`,
        `}`,
        `${E.link}${s.struct} *${s.newFn}(void) {`,
        // The kind index of this (trace, free) pair is looked up once and cached in a function-local static (the 8-byte cycle header's kind, scr_runtime.h).
        `  static uint16_t sc_ck;`,
        `  if (__builtin_expect(sc_ck == 0, 0)) sc_ck = scr_cyc_kind_of(&${s.trace}, &${s.gcFree});`,
        `  ${s.struct} *o = scr_cyc_alloc_k(sizeof *o, sc_ck);`,
        `  o->rc = 1;`,
        ...undefFieldInitC(s),
        ...(s.indexValue ? [`  o->${OVERFLOW_MEMBER} = ${overflowNewC(s)};`] : []),
        `  scr_obj_alloc_note();`,
        `  return o;`,
        `}`,
        `${E.link}void ${s.trace}(void *o0, ScrTraceVisit visit, void *ctx) {`,
        `  ${s.struct} *o = (${s.struct} *)o0;`,
        ...(cbit ? [`  if (!(scr_cyc_hdr(o)->blk & SCR_CYC_CBIT)) return; /* no container ever stored: no edge to visit */`] : []),
        ...tracedFields.map(
          (m) => `  visit(o->${m.member}, ctx); /* ${m.name} */`,
        ),
        `}`,
        `${E.link}void ${s.gcFree}(void *o0) {`,
        ...(s.canon === true && !DYNVIEW_NOUNREG ? [`  scr_dynview_unreg(o0, ((${s.struct} *)o0)->${VIEW_MEMBER}, (const void *)&${s.release}); /* the view pointer is a key here, never read */`] : []),
        ...(untracedRefFields.length > 0 || cbit || numSlotGhostsC(s.meta?.def) !== ""
          ? [
              `  ${s.struct} *o = (${s.struct} *)o0;`,
              ...(numSlotGhostsC(s.meta?.def) !== "" ? [`  SCR_PROPS_GHOST_SUB(${numSlotGhostsC(s.meta?.def)});`] : []),
              // The complement contract, decided per instance: a bit-clear instance was never traced, so the collector did not free its dyn fields; release them here.
              ...(cbit
                ? [
                    `  if (!(scr_cyc_hdr(o)->blk & SCR_CYC_CBIT)) {`,
                    ...tracedFields.map((m) => `    if (o->${m.member}) ${releaseCallC(m.type, `o->${m.member}`)}; /* ${m.name} (bit clear) */`),
                    `  }`,
                  ]
                : []),
              ...untracedRefFields.map((m) => {
                const field = `o->${m.member}`;
                return `  if (${field}) ${releaseCallC(m.type, field)}; /* ${m.name} (acyclic) */`;
              }),
            ]
          : []),
        `  scr_obj_free_note();`,
        `  scr_cyc_free(o0);`,
        `}`,
        `${E.link}void *${s.retain}_v(void *o) { return ${s.retain}((${s.struct} *)o); }`,
        `${E.link}void ${s.release}_v(void *o) { ${s.release}((${s.struct} *)o); }`,
        ``,
      );
    }
  }

/** The root's slot list as seen by one class: the implementation the
   * class dispatches to, or null outside the slot's declaring subtree (a
   * call through this class's vtable can never reach that slot). An
   * ABSTRACT class whose chain holds only abstract declarations of the
   * slot also answers null — the class never instantiates (tsc), so its
   * own vtable entry can never dispatch. */
  export function vtEntriesFor(E: CEmitter, meta: ClassMeta): { slot: VtSlot; impl: ClassMeta | null }[] {
    return meta.root.slots.map((slot) => {
      if (!(slot.declarer.pre <= meta.pre && meta.pre <= slot.declarer.post)) {
        return { slot, impl: null };
      }
      for (let c: ClassMeta | null = meta; c; c = c.base) {
        if (c.def.methods?.includes(slot.method) && !c.def.abstractMethods?.includes(slot.method)) {
          return { slot, impl: c };
        }
      }
      if (meta.def.abstract === true) return { slot, impl: null };
      throw new Error(`emitter bug: no implementation of ${slot.method} for ${meta.def.name}`);
    });
  }

/** The function a VTABLE ENTRY for (class, method) points at: the
   * synthesized thunk `%C.m%vt` when the frontend made one — the override
   * WIDENED (trailing optional parameters the slot does not carry, or a
   * return the slot's `unknown` boxes), so the implementation is callable
   * at the slot but not spelled at it, or the method is ASYNC (its `%C.m`
   * is the fiber body: it returns the promise's INNER type and runs on the
   * caller's stack, where the slot must hand back the promise the spawn
   * wrapper answers) — and the implementation itself otherwise. Every
   * candidate is spelled at the slot's signature by construction, so the
   * slot's own C type may be read off either. */
  export function vtTargetIr(E: CEmitter, className: string, method: string): string {
    const thunk = `%${className}.${method}%vt`;
    return E.fnByName.has(thunk) ? thunk : `%${className}.${method}`;
  }

/** The C parameter list of a slot (declaring-class `this` first). */
  export function vtSlotParams(E: CEmitter, slot: VtSlot, named: boolean): string[] {
    const thisParam = named
      ? `${mangleClassStruct(slot.declarer.def.name)} *o`
      : `${mangleClassStruct(slot.declarer.def.name)} *`;
    const rest = slot.fn.params
      .slice(1)
      .map((p, i) => (named ? cDecl(p.type, `sc_a${i}`) : cType(p.type).trim()));
    return [thisParam, ...rest];
  }

/** Vtable struct typedefs + adapter prototypes (the definitions call
   * function bodies, so they flush after the signature block — see emit). */
  export function emitVtableDecls(E: CEmitter, out: string[], hierarchyClasses: ClassMeta[]): void {
    // Roots of the EMITTED classes' hierarchies — a runtime root (%Error)
    // counts exactly when some emitted subclass needs its vtable type.
    const roots = [...new Set(hierarchyClasses.map((m) => m.root))];
    for (const root of roots) {
      const vtt = mangleVtStruct(root.def.name);
      out.push(`typedef struct ${vtt} { /* vtable: hierarchy rooted at ${root.def.name} */`);
      out.push(`  ScrVt head;`);
      for (const slot of root.slots) {
        const ret = cType(slot.fn.returnType).trim();
        out.push(
          `  ${ret} (*${slot.member})(${E.vtSlotParams(slot, false).join(", ")}); /* ${slot.method} */`,
        );
      }
      out.push(`} ${vtt};`);
    }
    if (roots.length > 0) out.push("");
    for (const meta of hierarchyClasses) {
      for (const { slot, impl } of E.vtEntriesFor(meta)) {
        if (impl === null) continue;
        const key = `${impl.def.name}.${slot.method}`;
        if (E.vtAdapters.has(key)) continue;
        E.vtAdapters.set(key, { impl, slot });
        const ret = cType(slot.fn.returnType).trim();
        out.push(
          `${E.link}${ret} ${mangleVtAdapter(impl.def.name, slot.method)}(${E.vtSlotParams(slot, false).join(", ")});`,
        );
      }
    }
    if (E.vtAdapters.size > 0) out.push("");
  }

/** One static const vtable per hierarchy class: interval, direct
   * release, and the class's dispatch entry for every slot. */
  export function emitVtableInstances(E: CEmitter, out: string[], hierarchyClasses: ClassMeta[]): void {
    // Class names ride the vtable only in a module that reads
    // `obj.constructor.name` (IR class.instanceName): every other program keeps
    // its vtable heads, and its literal table, exactly as they were.
    const stampNames = moduleUsesCtorName(E.mod);
    for (const meta of hierarchyClasses) {
      const vtt = mangleVtStruct(meta.root.def.name);
      const nameField = stampNames ? `, (const struct ScrStr *)&${E.internLiteral(meta.def.jsName ?? "")}` : "";
      const head = `{ ${meta.pre}, ${meta.post}, &${mangleClassReleaseDirect(meta.def.name)}${nameField} }`;
      const entries = E.vtEntriesFor(meta).map(({ slot, impl }) =>
        impl === null
          ? `0 /* ${slot.method}: outside the declaring subtree */`
          : `&${mangleVtAdapter(impl.def.name, slot.method)} /* ${slot.method} */`,
      );
      // A constructor body in another part stamps `o->vt = &sc_vt_X.head`.
      E.declData(`extern const ${vtt} ${mangleVtInstance(meta.def.name)};`);
      out.push(
        `${E.link}const ${vtt} ${mangleVtInstance(meta.def.name)} = { /* class ${meta.def.name} */`,
        `  ${[head, ...entries].join(",\n  ")}`,
        `};`,
      );
    }
    if (hierarchyClasses.length > 0) out.push("");
  }

/** Adapter definitions (flushed after the signature block): the impl
   * class's method behind the slot's declaring-class signature. */
  export function emitVtAdapterDefs(E: CEmitter, out: string[]): void {
    for (const { impl, slot } of E.vtAdapters.values()) {
      const ret = cType(slot.fn.returnType).trim();
      const recv =
        impl === slot.declarer ? "o" : `(${mangleClassStruct(impl.def.name)} *)o`;
      const args = [recv, ...slot.fn.params.slice(1).map((_, i) => `sc_a${i}`)].join(", ");
      const call = `${mangleFunction(vtTargetIr(E, impl.def.name, slot.method))}(${args})`;
      out.push(
        ``,
        `${E.link}${ret} ${mangleVtAdapter(impl.def.name, slot.method)}(${E.vtSlotParams(slot, true).join(", ")}) {`,
        slot.fn.returnType.kind === "void" ? `  ${call};` : `  return ${call};`,
        `}`,
      );
    }
  }

/** The root branch of a traced release: buffer the survivor as a possible cycle root, unless it was held only by its own callbacks. */
  function rootReleaseC(struct: string, fields: readonly { member: string; type: IrType }[]): string[] {
    const root = "scr_cyc_on_release(o); /* possible cycle root; may collect */";
    const self = selfcbFields(fields);
    if (self === null) return [`    ${root}`];
    const offs = self.fields.map((f) => `offsetof(${struct}, ${f.member})`).join(", ");
    const dyn = self.dynMask === 0 ? "NULL" : "&scr_dyn_release_v";
    return [`    if (!scr_selfcb_free(o, o->rc, (const size_t[]){${offs}}, ${self.dynMask}u, ${self.fields.length}u, ${dyn})) ${root}`];
  }

/** NUMBER SLOTS (ir/num-slot.ts): the pacing weight a dying instance gives back, one term per slot field that still holds the marker (empty when the class has none). */
  function numSlotGhostsC(def: IrClassDef | undefined): string {
    return [
      ...(def?.numSlots ?? []).map((x) => `SCR_NUMSLOT_GHOSTS(o->${mangleField(x.field)})`),
      ...(def?.narrow !== undefined ? [`SCR_NW_GHOSTS(&o->${mangleField(def.narrow.mask)})`] : []),
    ].join(" + ");
  }

  /** The C condition under which a release that left rc > 0 may be a cycle root, for a class whose ONLY cycle-capable fields are
   * instance-override slots (IrClassDef.lazyCycle): some slot holds a function. Null when the class buffers every release (the
   * ordinary case: another traced field, or no such slots). */
  export function lazyCycleGateC(E: CEmitter, def: IrClassDef | undefined, fields: readonly { name: string; type: IrType }[]): string | null {
    const lazy = def?.lazyCycle;
    if (lazy === undefined || lazy.length === 0) return null;
    const traced = fields.filter((f) => isRefCounted(f.type) && E.traceAdapterC(f.type) !== null);
    if (traced.length === 0 || traced.some((f) => !lazy.includes(f.name))) return null;
    const terms: string[] = [];
    for (const f of traced) {
      const t = E.undefinedArmTag(f.type);
      if (t < 0) return null;
      terms.push(`${uc.tag(f.type, `o->${mangleField(f.name)}`)} != ${t}`);
    }
    return terms.join(" || ");
  }

  /** RC helpers of one hierarchy class. Retain is layout-generic (rc sits
   * at offset 0 in every subclass); the PUBLIC release dispatches through
   * the object's vtable so a base-typed release tears down the derived
   * object; the DIRECT release (the vtable entry) does the class's own
   * teardown. Cycle capability is hierarchy-uniform (constructor fixpoint),
   * and the cycle header's trace/teardown are stamped with the concrete
   * class's functions at allocation — the collector needs no vtable. */
  export function emitHierarchyClassHelpers(E: CEmitter, out: string[],
    meta: ClassMeta,
    s: {
      struct: string;
      newFn: string;
      retain: string;
      release: string;
      trace: string;
      gcFree: string;
      traced: boolean;
      fields: readonly { name: string; type: IrType }[];
    },): void {
    const reld = mangleClassReleaseDirect(meta.def.name);
    const emitterRooted = meta.root.def.name === RUNTIME_EMITTER_CLASS;
    const isStreamRooted = streamRooted(meta);
    // The display name Node's leak warning prints ([My]) — the source
    // class name, without the module qualifier.
    const displayName = meta.def.name.includes(".")
      ? meta.def.name.slice(meta.def.name.lastIndexOf(".") + 1)
      : meta.def.name;
    out.push(
      `${E.link}${s.struct} *${s.retain}(${s.struct} *o) {`,
      ...(s.traced
        ? [`  if (o && o->rc != SIZE_MAX) {`, `    o->rc++;`, `    scr_cyc_mark_live(o);`, `  }`]
        : [`  if (o && o->rc != SIZE_MAX) o->rc++;`]),
      `  return o;`,
      `}`,
      `${E.link}void ${s.release}(${s.struct} *o) {`,
      `  if (!o || o->rc == SIZE_MAX) return;`,
      `  o->vt->release(o); /* the DYNAMIC class's teardown */`,
      `}`,
      `${E.link}void ${reld}(void *o0) {`,
      `  ${s.struct} *o = (${s.struct} *)o0;`,
      `  if (--o->rc == 0) {`,
      ...(s.traced ? [`    scr_cyc_on_dead(o);`] : []),
    );
    // NUMBER SLOTS (ir/num-slot.ts): each field still holding the marker stops counting the number node it never had (pacing weight).
    const slotGhosts = numSlotGhostsC(meta.def);
    if (slotGhosts !== "") out.push(`    SCR_PROPS_GHOST_SUB(${slotGhosts});`);
    for (const f of s.fields) {
      if (!isRefCounted(f.type)) continue;
      const field = `o->${mangleField(f.name)}`;
      out.push(`    if (${field}) ${releaseCallC(f.type, field)};`);
    }
    if (emitterRooted) {
      out.push(`    scr_emitter_reg_drop(o->sc_eereg); /* EventEmitter prefix */`);
      if (isStreamRooted) {
        out.push(`    scr_stream_st_release(o->sc_st); /* stream state (ScrStream prefix) */`);
      }
    }
    out.push(
      `    scr_obj_free_note();`,
      s.traced ? `    scr_cyc_free(o);` : `    free(o);`,
      ...(s.traced
        ? [`  } else${lazyCycleGateC(E, meta.def, s.fields) === null ? "" : ` if (${lazyCycleGateC(E, meta.def, s.fields)})`} {`, ...rootReleaseC(s.struct, s.fields.map((f) => ({ member: mangleField(f.name), type: f.type }))), `  }`]
        : [`  }`]),
      `}`,
      `${E.link}${s.struct} *${s.newFn}(void) {`,
      ...(s.traced
        ? [
            `  static uint16_t sc_ck;`,
            `  if (__builtin_expect(sc_ck == 0, 0)) sc_ck = scr_cyc_kind_of(&${s.trace}, &${s.gcFree});`,
            `  ${s.struct} *o = scr_cyc_alloc_k(sizeof *o, sc_ck);`,
          ]
        : [
            `  ${s.struct} *o = calloc(1, sizeof *o);`,
            `  if (!o) { ${E.oomAbortC()}; }`,
          ]),
      `  o->rc = 1;`,
      `  o->vt = &${mangleVtInstance(meta.def.name)}.head;`,
      ...(emitterRooted
        ? [`  o->sc_eecls = ${JSON.stringify(displayName)}; /* EventEmitter prefix (reg stays NULL) */`]
        : []),
      // Undefined-admitting fields start as JS's undefined, not NULL — see
      // undefFieldInitLineC. s.fields is the FLATTENED layout (base prefix
      // + own), so a derived allocation covers inherited fields too.
      ...s.fields.flatMap((f) => E.undefFieldInitLineC(f.name, f.type, meta.def.absentInit?.includes(f.name) === true)),
      `  scr_obj_alloc_note();`,
      `  return o;`,
      `}`,
    );
    if (s.traced) {
      const tracedFields = s.fields.filter((f) => E.traceAdapterC(f.type) !== null);
      const untracedRefFields = s.fields.filter(
        (f) => isRefCounted(f.type) && E.traceAdapterC(f.type) === null,
      );
      out.push(
        `${E.link}void ${s.trace}(void *o0, ScrTraceVisit visit, void *ctx) {`,
        `  ${s.struct} *o = (${s.struct} *)o0;`,
        ...(emitterRooted
          ? [`  scr_emitter_reg_trace(o->sc_eereg, visit, ctx); /* listener closures */`]
          : []),
        ...(isStreamRooted
          ? [`  scr_stream_st_trace(o->sc_st, visit, ctx); /* stream state closures/pipes */`]
          : []),
        ...tracedFields.map((f) => `  visit(o->${mangleField(f.name)}, ctx); /* ${f.name} */`),
        `}`,
        `${E.link}void ${s.gcFree}(void *o0) {`,
        ...(untracedRefFields.length > 0 || emitterRooted || slotGhosts !== ""
          ? [`  ${s.struct} *o = (${s.struct} *)o0;`]
          : []),
        ...(slotGhosts !== "" ? [`  SCR_PROPS_GHOST_SUB(${slotGhosts});`] : []),
        ...(emitterRooted
          ? [`  scr_emitter_reg_gcfree(o->sc_eereg); /* EventEmitter prefix */`]
          : []),
        ...(isStreamRooted
          ? [`  scr_stream_st_gcfree(o->sc_st); /* stream state (ScrStream prefix) */`]
          : []),
        ...untracedRefFields.map((f) => {
          const field = `o->${mangleField(f.name)}`;
          return `  if (${field}) ${releaseCallC(f.type, field)}; /* ${f.name} (acyclic) */`;
        }),
        `  scr_obj_free_note();`,
        `  scr_cyc_free(o0);`,
        `}`,
      );
    }
    out.push(
      `${E.link}void *${s.retain}_v(void *o) { return ${s.retain}((${s.struct} *)o); }`,
      `${E.link}void ${s.release}_v(void *o) { ${s.release}((${s.struct} *)o); }`,
      ``,
    );
  }

/** Class objects (classes as first-class values): one immortal
   * ScrClassObj static per class some classRef in the module names, plus
   * the construct-thunk PROTOTYPES their `ctor` slots take the address of
   * (definitions land later with the other synthesized bodies —
   * emitCtorThunkDefs). The interval constants are the same numbering the
   * vtables carry, so instanceOfValue agrees with compiled instanceOf. */
  export function emitClassObjs(E: CEmitter, out: string[]): void {
    if (E.classObjs.size === 0) return;
    out.push("");
    for (const [className, sym] of E.classObjs) {
      const meta = E.classMeta.get(className);
      if (!meta) throw new Error(`emitter bug: class object for unknown class ${className}`);
      // A generic-class INSTANTIATION's class object carries its FAMILY's
      // interval: at runtime JS has ONE `Box`, so instanceof through the
      // value must answer for the whole family (every instantiation and
      // their subclasses) — IrClassDef.genericOf. Construction still
      // dispatches the instantiation's own thunk.
      const intervalMeta = meta.def.genericOf !== undefined
        ? E.classMeta.get(meta.def.genericOf)
        : meta;
      if (!intervalMeta) throw new Error(`emitter bug: class object for ${className} names unknown family ${meta.def.genericOf ?? ""}`);
      const nameSym = E.internLiteral(meta.def.jsName ?? "");
      // Both halves are named from bodies: the class object by every
      // classRef that takes its address, the thunk by newValue's dispatch.
      E.declData(`extern ScrClassObj ${sym};`);
      out.push(
        `${E.link}void *${mangleCtorThunk(className)}(${ctorThunkParams(E, className).decls || "void"});`,
        `${E.link}ScrClassObj ${sym} = { SIZE_MAX, ${intervalMeta.pre}, ${intervalMeta.post}, ` +
          `(void *)&${mangleCtorThunk(className)}, (const ScrStr *)&${nameSym} }; /* class ${className} */`,
      );
    }
  }

/** The construct thunk's parameter list: the constructor's completed ABI
   * minus the `this` the thunk allocates itself. */
  function ctorThunkParams(E: CEmitter, className: string): { decls: string; names: string[] } {
    const ctor = E.fnByName.get(`%${className}.constructor`);
    if (!ctor) throw new Error(`emitter bug: class object for ${className} without a constructor`);
    const params = ctor.params.slice(1);
    return {
      decls: params.map((p, i) => cDecl(p.type, `sc_a${i}`)).join(", "),
      names: params.map((_, i) => `sc_a${i}`),
    };
  }

/** Construct-thunk definitions (`void *sc_ct_C(args…)`): allocate, run
   * the constructor over a +1 `this` like the inline `new` emission, and
   * hand the remaining +1 out as `void *` — the one well-defined
   * function-pointer shape every class in a classval slot shares (the
   * frontend's ABI flow rule makes the parameter lists agree). A throwing
   * constructor leaves the pending flag set: the thunk releases the
   * half-built object and returns NULL (a dummy the checked call site
   * never reads). */
  export function emitCtorThunkDefs(E: CEmitter, out: string[]): void {
    for (const className of E.classObjs.keys()) {
      const { decls, names } = ctorThunkParams(E, className);
      const struct = mangleClassStruct(className);
      const lines = [
        ``,
        `${E.link}void *${mangleCtorThunk(className)}(${decls || "void"}) {`,
        `  ${struct} *o = ${mangleClassNew(className)}();`,
        `  ${mangleFunction(`%${className}.constructor`)}(${[`${mangleClassRetain(className)}(o)`, ...names].join(", ")});`,
      ];
      if (E.mayThrow.has(`%${className}.constructor`)) {
        lines.push(
          `  if (scr_exc_pending()) {`,
          `    ${mangleClassRelease(className)}(o);`,
          `    return NULL;`,
          `  }`,
        );
      }
      lines.push(`  return (void *)o;`, `}`);
      out.push(...lines);
    }
  }

/** main()'s stamping of the runtime error vtables: preorder intervals
   * from THIS module's numbering, plus the traced-mode switch when the
   * cycle fixpoint marked the Error hierarchy (a user subclass holds
   * cycle-capable fields — capability is hierarchy-uniform, so the
   * runtime's own allocations need collector headers too). Empty for
   * hand-written IR without the builtin defs. */
  export function errorVtStampLines(E: CEmitter): string[] {
    const lines: string[] = [];
    for (const [name, rec] of RUNTIME_ERROR_CLASSES) {
      const meta = E.classMeta.get(name);
      if (!meta) return [];
      lines.push(
        `  scr_error_vts[${rec.kind}].pre = ${meta.pre}; scr_error_vts[${rec.kind}].post = ${meta.post}; /* ${rec.lib} */`,
      );
    }
    if (E.tracedShapes.has("object:%Error")) {
      lines.push(`  scr_error_set_traced();`);
    }
    return lines;
  }

/** main()'s stamping of the runtime emitter vtable: its preorder
   * interval from THIS module's numbering (the errorVtStampLines story).
   * Empty when the program never touches the emitter surface — the class
   * def only rides modules that reference it. */
  export function emitterVtStampLines(E: CEmitter): string[] {
    const meta = E.classMeta.get(RUNTIME_EMITTER_CLASS);
    if (!meta) return [];
    return [
      `  scr_emitter_vt.pre = ${meta.pre}; scr_emitter_vt.post = ${meta.post}; /* EventEmitter */`,
    ];
  }

/** main()'s stamping of the runtime stream vtables (Readable/Writable/
   * Duplex/Transform/PassThrough) — the emitterVtStampLines story: each
   * def rides the module only when the program touches the stream
   * surface, and instanceof needs their preorder intervals under the
   * emitter root. */
  export function streamVtStampLines(E: CEmitter): string[] {
    const lines: string[] = [];
    for (const [name, rec] of RUNTIME_STREAM_CLASSES) {
      const meta = E.classMeta.get(name);
      if (!meta) continue;
      const vt = `scr_${rec.lib.toLowerCase()}_vt`;
      lines.push(`  ${vt}.pre = ${meta.pre}; ${vt}.post = ${meta.post}; /* ${rec.lib} */`);
    }
    return lines;
  }

/** The trace entry point symbol for a payload/field type, or null when
   * the type cannot participate in a cycle (see the constructor fixpoint). */
  export function traceAdapterC(E: CEmitter, t: IrType): string | null {
    switch (t.kind) {
      case "func":
        return "scr_closure_trace_v";
      // The signal's listener vector, and the controller's edge to the
      // signal it owns. Unconditional, unlike the record/object/map/array
      // rules below: a signal can always be given a listener.
      case "abortSignal":
        return "scr_abort_signal_trace_v";
      case "abortController":
        return "scr_abort_controller_trace_v";
      // An Event's target/currentTarget are signals: traced unconditionally.
      case "event":
        return "scr_event_trace_v";
      // A Response holds the parked body-consumer promise a `.text()`
      // before the body ended installs, and a promise reaches arbitrary
      // values — so the edge is traced, unconditionally. A Headers view
      // owns only strings and answers null below (the default).
      case "response":
      case "webStream":
        return "scr_response_trace_v";
      case "webReader":
        return "scr_web_reader_trace_v";
      // A RequestInit holds the AbortSignal the program handed it, and a
      // signal's listener closure can capture the init back — so the edge
      // is traced, unconditionally, exactly as the abortSignal row above
      // is. A Request owns nothing (it is never constructed) and answers
      // null below.
      case "requestInit":
        return "scr_fetch_init_trace_v";
      case "union":
        return E.tracedUnions.has(t.unionId) ? "scr_union_trace_v" : null;
      // A socket holds its listeners and its own properties, and either may name what holds the socket.
      case "netSocket":
        return "scr_net_sock_trace_v";
      case "httpClientReq":
        return "scr_http_client_trace_v";
      case "promise":
        return "scr_promise_trace_v";
      // A dyn value is unconditionally cycle-capable, and it was the one
      // reference kind with no row here at all — so a shape whose only
      // cycle-capable path ran through an `unknown`-typed field fell to
      // `null` below, was graded acyclic, and got NO cycle header: the ring
      // was invisible not because an edge was untraced but because the NODE
      // was not a node. Twelve of zapo's 2120 shapes were in that state.
      // The same row is what puts a trace on the dyn capture boxes boxNewC
      // builds (`traceArgC` reads this function), which is the other and
      // larger half: a closure capturing an `unknown` local held it in an
      // SCR_BOX_OBJ box whose trace argument was NULL.
      // Safe only because ScrDyn now carries a header of its own
      // (scr_json.c's scr_dyn_trace); before that this row would have made
      // the collector read and write the 32 bytes before a dyn allocation.
      case "dyn":
        return "scr_dyn_trace_v";
      case "opaque":
        return isBlobArm(t) ? "scr_dyn_trace_v" : null;
      case "object":
        if (!E.tracedShapes.has(`object:${t.className}`)) return null;
        if (RUNTIME_ERROR_CLASSES.has(t.className)) return "scr_error_trace";
        if (t.className === RUNTIME_EMITTER_CLASS) return "scr_emitter_trace";
        if (RUNTIME_STREAM_CLASSES.has(t.className)) return "scr_stream_trace";
        return mangleClassTrace(t.className);
      case "record":
        return E.tracedShapes.has(`record:${t.shapeId}`) ? mangleRecordTrace(t.shapeId) : null;
      // Cycle-capable exactly when the VALUE type is (mirrors the
      // constructor fixpoint's map rule): such maps allocate with the
      // collector header and their runtime trace visits every live value.
      case "map":
        return E.traceAdapterC(t.value) !== null ? "scr_map_trace_v" : null;
      // Arrays mirror maps: cycle-capable exactly when the ELEMENT type is
      // (a record/object/union element — or a cycle-capable inner array —
      // can point back at the array holding it). Such arrays allocate with
      // the collector header (scr_arr_new_ref with a trace); scalar/
      // string/bytes-element arrays stay lean.
      case "array":
        return E.traceAdapterC(t.elem) !== null ? "scr_arr_trace_v" : null;
      // A Set of function values (the emitter's cycleCapable set rule): headered, its key trace visits the closures.
      case "set":
        return t.elem.kind === "func" ? "scr_map_trace_v" : null;
      default:
        return null;
    }
  }

/** `&<trace>` or `NULL` — the trace argument at a container call site. */
  export function traceArgC(E: CEmitter, t: IrType): string {
    const sym = E.traceAdapterC(t);
    return sym ? `&${sym}` : "NULL";
  }

/** Array construction expression for one element type. Ref elements
   * (records, class instances, unions — and cycle-capable inner arrays,
   * whose SCR_ELEM_ARR spelling would hide them from the outer array's
   * trace) construct through scr_arr_new_ref, which stores the element
   * type's RC entry points once per array (the map-value technique) and
   * allocates with the collector header exactly when the element type
   * carries one (trace non-NULL). Every other element kind keeps the
   * historic scr_arr_new call. */
  export function arrNewC(E: CEmitter, elem: IrType, capExpr: string | number): string {
    // One list, shared with elemKindC and the LLVM backend (arrayElemIsRef):
    // every kind tagged SCR_ELEM_REF constructs through scr_arr_new_ref with
    // its `_v` adapters. A cycle-capable inner ARRAY joins them — its
    // SCR_ELEM_ARR spelling would hide it from the outer array's trace —
    // and that answer needs the emitter's trace fixpoint, so it is decided
    // here rather than in the shared predicate.
    const useRef =
      elem.kind === "array"
        ? E.traceAdapterC(elem) !== null
        : arrayElemIsRef(elem);
    if (!useRef) return `scr_arr_new(${elemKindC(elem)}, ${capExpr})`;
    const v = vAdapters(elem);
    return `scr_arr_new_ref(&${v.retain}, &${v.release}, ${E.traceArgC(elem)}, ${capExpr})`;
  }

/** Box construction expression — object/record/union/promise boxes carry
   * their RC entry points (and the payload's trace) as function pointers
   * (the SCR_BOX_OBJ mechanism: the runtime can't know per-shape layouts). */
  export function boxNewC(E: CEmitter, t: IrType): string {
    // A captured local can be typed by a class the module never collected
    // (a runtime-fenced JS class — e.g. one declared inside a block —
    // whose declaration and every use compile to runtime traps): no
    // instance can ever exist, so the box is an inert placeholder — its
    // RC adapters were never emitted and must not be referenced.
    if (t.kind === "object" && !E.classMeta.has(t.className)) {
      return `scr_box_new(SCR_BOX_F64) /* ${t.className}: uncollected class, all uses trap */`;
    }
    // PLAIN-kind boxes first: the runtime knows these payload shapes
    // itself, so the box carries a tag instead of adapter pointers. An
    // ACYCLIC array is one of them; a cycle-capable array must ride the
    // obj-box below so the box's trace reaches it (SCR_BOX_ARR payloads
    // are never traced). procStream is a bare fd — a scalar box.
    if (
      t.kind === "f64" || t.kind === "bool" || t.kind === "string" ||
      t.kind === "func" || t.kind === "procStream" ||
      (t.kind === "array" && E.traceAdapterC(t) === null)
    ) {
      return `scr_box_new(${boxKindC(t)})`;
    }
    // Everything else that HAS RC adapters rides an obj-box carrying them
    // (plus the payload's trace) as function pointers — the runtime cannot
    // know per-shape layouts. Which kinds those are is rcAdapters', not
    // this list's, question: the hand-written chain here was another copy
    // of it and omitted `bigint`, `keyobj`, `hash`, `hmac`, `cipher` and
    // `decipher`, so a closure capturing a Hash handle reached boxKindC
    // and ABORTED the C emitter with "hash boxes go through boxNewC" —
    // an internal error on a program the value model otherwise supports.
    // A `direct` pair (caught) has no void*-thunk to store, and a catch
    // binding is never captured, so it stays with boxKindC's own throw.
    const rc = rcAdapters(t);
    if (rc !== null && rc.origin !== "direct") {
      const v = vAdapters(t);
      return `scr_box_new_obj(&${v.retain}, &${v.release}, ${E.traceArgC(t)})`;
    }
    return `scr_box_new(${boxKindC(t)})`;
  }
