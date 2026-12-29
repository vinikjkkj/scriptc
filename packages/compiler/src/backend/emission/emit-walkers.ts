/* Structure-walking helper EMITTERS: interned per-type C helper functions
 * for JSON serialization, dyn matching/validation (dynCheck), dyn value
 * descriptions, and whole-union truthiness/equality. Each helper is emitted
 * once per type shape and cached in the emitter's registries (jsonWriters,
 * dynMatchers, dynBuilders, unionTruthyFns, unionEqFns, walkerProtos/Defs) —
 * interning ORDER is part of the emitted C, so the registries stay on
 * CEmitter and these functions only consult them through it. */
import { uc } from "./union-rep.js";
import type { CEmitter } from "./emitter.js";
import { compressFieldRuns, type FieldBlock } from "./field-loop.js";
import { rcSitesRequested } from "./emitter.js";
import { DYN, viewElemShape, moduleFuncLaneShapes, moduleUsesEngineFn, accessorKeyOrderOf, accessorSlotProp, shapeHasAccessorSlots, VOID, arrayTypeHasLiveView, bytesAliasOnExtract, canConvertToDyn, canDynCheckTo, moduleUsesDynView, moduleInstanceLaneNeedsKg, moduleUsesInstanceRecordLane } from "../../ir/nodes.js";
import { CLASS_PROPS_FIELD, propsTableRoot, EVAL_STATIC_CLASSES, moduleUsesInspColors, dynNeverArm, isBlobArm, armDiscrimLits, dynErrorClassKind, isDynErrorClass, canAdaptDynFuncTo, dynRestApplyable, canBoxClassIntoDyn, canBoxFuncIntoDyn, dynCheckArmOrder, internalSlotFields, isUndefinedArmedUnion, nullProtoRule, OWNMASK_COMPLETED, OWNMASK_SRC_NULL_PROTO, OWNMASK_VALID, ownMaskKeyBit, slotStorageKey, unionHasDiscrim, DYN_BYTES_KINDS, DYN_HANDLE_KINDS, IrType, IrRecordShape, UNION_ARM_JS_OBJECT_KINDS, isRefCounted, strandedFuncReason, typeEquals, typeKey, primitiveCtorBoxOf } from "../../ir/nodes.js";
import { cDecl, cStringLiteral, cType, elemAccess, releaseCallC, retainCallC, vAdapters } from "./emit-types.js";
import { mangleAsyncSpawn, mangleClassStruct, mangleField, mangleFunction, mangleFnClosure, mangleRecordNew, mangleRecordRelease, mangleRecordRetain, mangleRecordStruct } from "../mangle.js";
import type { ClassMeta } from "./emit-shapes.js";
import { RUNTIME_EMITTER_CLASS as RUNTIME_EMITTER_CLASS_W } from "../../ir/nodes.js";
import { isIntegerKeyName } from "../../ir/nodes.js";
import { keyedTable } from "../keyed-table.js";
import { classvalCandidates, dynClassDisplayName, dynDescBase, dynEmitterSlot, dynRuntimeBaseInfo, dynRuntimeRoot, dynEnumerationFenced, dynMemberRows, dynMemberTable, dynStaticTable, isErrorRootedClass } from "../dyn-members.js";
import { EMITTER_MIXIN_FIELD_NAME, ORD_MEMBER, orderRecordPlanCached, numSlotHalf, narrowSlotOf } from "../../ir/nodes.js";
import { KINDGATE_WIDE_KINDS, kindgateInstanceLane, kindgateWideLane, kindgateFuncLane, soleRecordArmWithFuncMember, kindgateJsvalLane, soleArmReachesView, soleValueArm } from "../kindgate.js";
import { KEYIX_MEMBER, KEYLIST_MEMBER, OVERFLOW_MEMBER, OWNMASK_MEMBER, SRCPROTO_MEMBER, TOSTR_MEMBER, VIEW_MEMBER, nullProtoCondC, ownPresentCondC, replaysKeyOrder } from "./emit-shapes.js";

/** The refusal text a dyn-to-record check uses when the receiver carries
 * no INTERNAL SLOT for a field declaredOrder omits (internalSlotFields).
 *
 * It names the RECEIVER rather than the field on purpose. The field is
 * not a key: no program can see it, list it, or supply it, so "expected
 * number at $.%dtype" both leaked the reserved spelling into a
 * user-facing message and told the reader to add a key that would not
 * have helped. Node's answer to the same program is a TypeError as well
 * ("back.isFile is not a function"), so the two lanes agree in KIND;
 * the texts differ, which is the documented uncaught-report divergence.
 *
 * Both backends spell this one constant — llvm/dyn.ts imports it — so a
 * lane cannot invent its own wording. */
export const INTERNAL_SLOT_WANT_TEXT =
  "a value this runtime built (its internal state is missing)";
const INTERNAL_SLOT_WANT = cStringLiteral(Buffer.from(INTERNAL_SLOT_WANT_TEXT, "utf8"));

/** Can a record FIELD of this type end up holding a callable?
 *
 * Only such a field takes the binding member read (an inherited method
 * comes back bound to the receiver, +1); every other field keeps the
 * borrowed one, so the emitted TU pays two extra lines per callable
 * field and nothing anywhere else. Nested records and arrays are NOT
 * included on purpose: each has its own builder, which reads from its
 * own receiver and binds there.
 *
 * `dyn` ('unknown') is not included either, and that is a real gap
 * rather than a decision: an `unknown` field is retained as-is, so an
 * inherited method reached through one is still unbound. Calling it
 * needs a second cast, which lands on a func target with no receiver in
 * hand. Named in tests/fixtures/npm/cases/4061. */
/** The shapes whose key-order tables (sc_ko_<shape>_n/_l/_c) this emitter has already defined. */
const KO_TABLES = new WeakMap<object, Set<string>>();
function keyOrderTablesEmitted(E: object, shapeId: string): boolean {
  let s = KO_TABLES.get(E);
  if (s === undefined) KO_TABLES.set(E, (s = new Set()));
  if (s.has(shapeId)) return true;
  s.add(shapeId);
  return false;
}

function typeMayHoldFunc(E: CEmitter, t: IrType): boolean {
  if (t.kind === "func") return true;
  if (t.kind === "union") {
    const def = E.unionsById.get(t.unionId);
    return def ? def.arms.some((a) => a.kind === "func") : false;
  }
  return false;
}

/** The SCR_DYN_OBJINST boxing descriptor for one class:
 * `static const ScrDynClass sc_dcl_<n>` in the emitted TU, interned per
 * class name and referenced by address from the to-dyn converter.
 *
 * Every field is READ, not restated. `pre`/`post`/`hierarchy` come from
 * the emitter's ClassMeta — the same preorder numbering `instanceof`
 * compares against, so a box can never disagree with a static
 * `x instanceof C`; `retain`/`release` come from vAdapters, i.e. from
 * the rcAdapters table, so a boxed instance is torn down by exactly the
 * pair a container slot would have used (which for a hierarchy class
 * dispatches on the vtable, so a base-typed box still frees the derived
 * object). Nothing here is a second copy of a class fact.
 *
 * The runtime error hierarchy never reaches this — canBoxClassIntoDyn
 * keeps it on the error encoding — and the guard says so out loud rather
 * than emitting a descriptor the OUT direction would refuse to match. */
  export function dynClassDesc(E: CEmitter, className: string): string {
    const existing = E.dynClassDescs.get(className);
    if (existing) return existing;
    if (!canBoxClassIntoDyn(className)) {
      throw new Error(`emitter bug: dyn box descriptor for non-boxable class ${className}`);
    }
    const meta = E.classMeta.get(className);
    if (!meta) throw new Error(`emitter bug: dyn box descriptor for unknown class ${className}`);
    const name = E.namer.name("sc_dcl", className, E.dynClassDescs.size);
    E.dynClassDescs.set(className, name);
    const rc = vAdapters({ kind: "object", className });
    const display = dynClassDisplayName(meta.def);
    // The instance MEMBER TABLE, built before the descriptor that points
    // at it so its own helpers and data are already registered — the
    // dynClassDesc rule one level down. A class the filters empty out
    // carries `NULL, 0` and behaves exactly as it did before the table
    // existed.
    const members = dynClassMembers(E, className, meta);
    const statics = dynClassMembers(E, className, meta, true);
    const staticsOpaque = dynStaticTable(meta, E.fnByName, (id: string) => E.recordsById.get(id), (id: string) => E.unionsById.get(id)).opaque;
    const { opaque, errorRooted, opaqueOwn } = dynMemberTable(meta, E.fnByName, (id: string) => E.recordsById.get(id), (id: string) => E.unionsById.get(id));
    // util.inspect's showHidden over a class value whose chain roots in a runtime class: the trailing fields exist only in a program that can ask
    // for it (-DSCR_INSP_COLORS), so every other program emits the descriptor exactly as before.
    const rtBase = moduleUsesInspColors(E.mod) ? dynRuntimeBaseInfo(meta) : null;
    const rtTail = rtBase === null ? "" : `, ${cStringLiteral(Buffer.from(rtBase.name, "utf8"))}, ${rtBase.layer}, ${opaqueOwn ? 0 : 1}`;
    // A static const with internal linkage, beside the walker prototypes:
    // emitStructDefs has already declared the `_v` thunks by then, and the
    // converters that take its address are emitted after.
    E.walkerData(
      `extern const ScrDynClass ${name};`,
      `${E.link}const ScrDynClass ${name} = { ${cStringLiteral(Buffer.from(display, "utf8"))}, ` +
        `${meta.pre}, ${meta.post}, ${meta.hierarchy ? "true" : "false"}, ` +
        `&${rc.retain}, &${rc.release}, ` +
        `${members === null ? "NULL, 0" : `${members.sym}, ${members.count}`}, ` +
        `${meta.def.fields.some((f) => f.name === CLASS_PROPS_FIELD) || dynEnumerationFenced(meta) ? "true" : "false"}, ${opaque ? "true" : "false"}, ${errorRooted ? "true" : "false"}, ` +
        `${statics === null ? "NULL, 0" : `${statics.sym}, ${statics.count}`}, ${staticsOpaque ? "true" : "false"}, ` +
        `${dynDescBase(E.classMeta, meta) === null ? "NULL" : cStringLiteral(Buffer.from(dynClassDisplayName(dynDescBase(E.classMeta, meta)!.def), "utf8"))}, ` +
        `${dynRuntimeRoot(meta)}, ${E.tracedShapes.has(`object:${className}`) ? 1 : 0}, ` +
        `${dynOrdNord(E, meta)}, ${dynOrdOffsetC(E, meta)}, ${dynEeOffsetC(meta, className)}, ${dynPropsOffsetC(E, meta)}${rtTail} }; ` +
        `/* dyn box: class ${className} */`,
    );
    // A base-typed box can hold a DERIVED instance, and the registry resolves
    // the instance's own class by its preorder position (scr_dyn_objinst_
    // class_of). A descriptor for a subclass nobody boxed AS ITSELF was
    // missing from the registry, so dispatch through the box found the BASE's
    // member table and ran the base's method for an overriding subclass.
    for (const [sub, m] of E.classMeta) {
      if (sub !== className && m.pre > meta.pre && m.pre <= meta.post && canBoxClassIntoDyn(sub)) dynClassDesc(E, sub);
    }
    return name;
  }


/** The MEMBER TABLE of one boxable class, as emitted C — what `x.get()`
 * and `x.v` read through once the instance is in a dyn slot.
 *
 * WHICH rows exist is not decided here: `dynMemberRows` (backend/
 * dyn-members.ts) decides it once for both lanes, because a name one lane
 * answers and the other refuses is exactly the two-lanes-one-question
 * defect this layer is arranged to avoid. This function renders those
 * rows: one wrapper per row, plus the static array the descriptor points
 * at.
 *
 * A FIELD reads its struct slot through the toDyn walker its type already
 * has. A GETTER runs. A METHOD checks the dyn arguments into its declared
 * parameter types — the dyn call thunk's body exactly — and calls the
 * static function with the instance as the receiver, which is what `this`
 * is on the static side.
 *
 * Answers null when the class has no rows: an empty C array is not a C
 * array, and the descriptor then carries `NULL, 0` and behaves exactly as
 * it did before member tables existed. */
  /** The inferred-field order record of a class's hierarchy (ir/nodes.ts): the
   * number of inferred fields the hierarchy may write (0 = none), and the
   * byte offset of the record in this class's struct (the root's `sc_ord`). */
  /** ScrDynClass.ee_off: 0 for an emitter-rooted class (the instance IS the ScrEmitter), the
   * offset of the hidden slot of a grafted one, -1 for a class that is no emitter. */
  function dynEeOffsetC(meta: ClassMeta, className: string): string {
    const slot = dynEmitterSlot(meta);
    if (slot === null) return "-1";
    if (slot === "prefix") return "0";
    return `offsetof(${mangleClassStruct(className)}, ${mangleField(slot.field)})`;
  }
  /** The byte offset of the instance's run-time property table pointer (CLASS_PROPS_FIELD), or -1 for a class with none: taken from the
   * class propsTableRoot names (ir/nodes.ts: the one decision both emitters share). */
  function dynPropsOffsetC(E: CEmitter, meta: ClassMeta): string {
    const root = propsTableRoot(meta);
    if (root === null) return "-1";
    return `offsetof(${mangleClassStruct(root.def.name)}, ${mangleField(CLASS_PROPS_FIELD)})`;
  }
  function dynOrdNord(E: CEmitter, meta: ClassMeta): string {
    return String(orderRecordPlanCached(E.mod.classes ?? []).namesOf(meta.def.name).length);
  }
  function dynOrdOffsetC(E: CEmitter, meta: ClassMeta): string {
    const plan = orderRecordPlanCached(E.mod.classes ?? []);
    if (plan.recordBytes(meta.def.name) === 0) return "0";
    return `offsetof(${mangleClassStruct(plan.rootOf(meta.def.name)!)}, ${ORD_MEMBER})`;
  }
  function dynClassMembers(E: CEmitter, className: string, meta: ClassMeta, statics = false): { sym: string; count: number } | null {
    const getRec = (id: string) => E.recordsById.get(id);
    const getUni = (id: string) => E.unionsById.get(id);
    const rows = statics
      ? dynStaticTable(meta, E.fnByName, getRec, getUni).rows
      : dynMemberRows(meta, E.fnByName, getRec, getUni);
    if (rows.length === 0) return null;
    const struct = mangleClassStruct(className);
    const defs: string[] = [];
    const entries: string[] = [];

    for (const row of rows) {
      const sym = `sc_dclm_${E.dynClassMemberFns++}`;
      if (row.kind === "shadow") {
        // An own property that shadows a method with a sibling method: present
        // (as the function `target`) while the private flag is set, absent
        // (undefined) otherwise. enumerable 3 = hidden while undefined AND
        // invisible to a lookup by name (the method row answers that).
        E.walkerProtos.push(`${E.link}ScrDyn *${sym}(void *o); /* member get ${className}.${row.name} (own method shadow) */`);
        defs.push(
          `${E.link}ScrDyn *${sym}(void *o) { /* member get ${className}.${row.name} (own method shadow) */`,
          `  if (((${struct} *)o)->${mangleField(row.flag)}) return scr_dyn_shadow_method(${cStringLiteral(Buffer.from(row.target, "utf8"))});`,
          `  return scr_dyn_retain(scr_dyn_undefined());`,
          `}`,
          ``,
        );
        entries.push(
          `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
            `&${sym}, NULL, 3, ${row.ordk} },`,
        );
        continue;
      }
      if (row.kind === "setOnly") {
        // A setter with no getter: the read is undefined; the accessor flags tell util.inspect's showHidden what it is.
        E.walkerProtos.push(`${E.link}ScrDyn *${sym}(void *o); /* member get ${className}.${row.name} (setter only) */`);
        defs.push(
          `${E.link}ScrDyn *${sym}(void *o) { /* member get ${className}.${row.name} (setter only) */`,
          `  (void)o;`,
          `  return scr_dyn_retain(scr_dyn_undefined());`,
          `}`,
          ``,
        );
        entries.push(
          `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
            `&${sym}, NULL, 0, 0, ${row.accl} },`,
        );
        continue;
      }
      if (row.kind === "eeCell") {
        // One of the emitter's own keys on a grafted instance: the registry's value (the runtime reads it from the
        // hidden emitter slot), absent until the order record notes the key (EventEmitter.call(this) ran).
        E.walkerProtos.push(`${E.link}ScrDyn *${sym}(void *o); /* member get ${className}.${row.name} (emitter key) */`);
        defs.push(
          `${E.link}ScrDyn *${sym}(void *o) { /* member get ${className}.${row.name} (emitter key) */`,
          `  ${struct} *self = (${struct} *)o;`,
          `  ScrDyn *box = ${toDynExprC(E, { kind: "object", className }, "self")};`,
          `  ScrDyn *r = scr_ee_cell_get(box, (ScrEmitter *)self->${mangleField(EMITTER_MIXIN_FIELD_NAME)}, self->${ORD_MEMBER}, ${row.ordk - 1}, ${row.cell});`,
          `  scr_dyn_release(box);`,
          `  return r;`,
          `}`,
          ``,
        );
        entries.push(
          `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
            `&${sym}, NULL, 4, ${row.ordk} },`,
        );
        continue;
      }
      if (row.kind === "field") {
        E.walkerProtos.push(`${E.link}ScrDyn *${sym}(void *o); /* member get ${className}.${row.name} */`);
        defs.push(
          `${E.link}ScrDyn *${sym}(void *o) { /* member get ${className}.${row.name} */`,
          // BORROWED: every toDyn walker retains or copies, and the
          // instance stays owned by the box the caller is holding.
          // An array field the view can write back is the SAME array the
          // instance holds, so its copy records that origin (the union
          // arm's twin): a write through the dyn copy reaches the field.
          (() => {
            // A NUMBER-SLOT field (ir/num-slot.ts): the member row answers the raw half when the dyn slot holds the marker.
            const nw = row.type.kind === "dyn" ? narrowSlotOf(E.mod.classes, className, row.name) : undefined;
            if (nw !== undefined) {
              const d = nw.def.narrow!;
              const st = `((${struct} *)o)`;
              if (nw.cold !== undefined) return `  return scr_nc_get(${st}->${mangleField(d.ext)}, ${nw.idx}, ${nw.cold.absent});`;
              return `  return scr_nw_get((const uint32_t *)&${st}->${mangleField(d.lanes[0]!)}, (const uint8_t *)&${st}->${mangleField(d.mask)}, ${st}->${mangleField(d.ext)}, ${nw.idx});`;
            }
            const half = row.type.kind === "dyn" ? numSlotHalf(E.mod.classes, className, row.name) : undefined;
            if (half === undefined) return `  return ${fieldDynC(E, row.type, `((${struct} *)o)->${mangleField(row.name)}`)};`;
            const raw = `((${struct} *)o)->${mangleField(half)}`;
            return `  return scr_numslot_get(((${struct} *)o)->${mangleField(row.name)}, ${raw});`;
          })(),
          `}`,
          ``,
        );
        // Prototype data under the field's name: the row's VALUE function is what an unset field reads (inherited lookup).
        let dataFn = "";
        if (row.data !== undefined) {
          const dsym = `sc_dclv_${E.dynClassMemberFns++}`;
          E.walkerProtos.push(`${E.link}ScrDyn *${dsym}(void); /* member inherited value ${className}.${row.name} */`);
          defs.push(
            `${E.link}ScrDyn *${dsym}(void) { /* member inherited value ${className}.${row.name} */`,
            `  return ${mangleFunction(row.data.name)}();`,
            `}`,
            ``,
          );
          dataFn = `, 0, &${dsym}`;
        }
        entries.push(
          `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
            `&${sym}, NULL, ${row.hidden === true ? 0 : row.absentWhenUndefined ? 2 : row.type.kind === "dyn" ? 4 : 1}, ${row.ordk}${dataFn} },`,
        );
        continue;
      }
      const fn = row.fn;
      // A STATIC row has no receiver at all: the function takes only the
      // checked arguments (the class value's table; `o` is NULL there).
      const isStatic = row.isStatic === true;
      const recvT = isStatic ? null : (fn.params[0]!.type as IrType & { kind: "object" });
      // The receiver is RETAINED into the call: a compiled method consumes
      // its `this` parameter exactly as a constructor does, and the box
      // still holds its own reference afterwards.
      const recv = recvT === null ? "" : retainCallC(recvT, `((${recvT.className === RUNTIME_EMITTER_CLASS_W ? "ScrEmitter" : mangleClassStruct(recvT.className)} *)o)`);
      // An async method is entered through its spawn wrapper, which answers the promise the body settles (the return type the
      // body declares is the promise's payload); the promise boxes by reference like any promise crossing into dyn.
      const callee = fn.async === true ? mangleAsyncSpawn(fn.name) : mangleFunction(fn.name);
      const ret: IrType = fn.async === true ? { kind: "promise", inner: fn.returnType } : fn.returnType;
      const d: string[] = [];
      if (row.kind === "accessor") {
        E.walkerProtos.push(`${E.link}ScrDyn *${sym}(void *o); /* member get ${className}.${row.name} (accessor) */`);
        d.push(`${E.link}ScrDyn *${sym}(void *o) { /* member get ${className}.${row.name} (accessor) */`);
        d.push(`  ${cDecl(ret, "r")} = ${callee}(${recv});`);
        d.push(`  if (scr_exc_pending()) return NULL;`);
        d.push(`  ScrDyn *out = ${toDynExprC(E, ret, "r")};`);
        if (isRefCounted(ret)) d.push(`  ${releaseCallC(ret, "r")};`);
        d.push(`  return out;`);
        d.push(`}`, ``);
        defs.push(...d);
        entries.push(
          `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
            `&${sym}, NULL, ${row.enumerable === true ? "1" : "false"}, 0, ${row.accl ?? 0} },`,
        );
        continue;
      }
      const rest = fn.params.slice(isStatic ? 0 : 1);
      E.walkerProtos.push(
        `${E.link}ScrDyn *${sym}(void *o, ScrDyn *const *args, size_t argc, const char *what); /* member call ${className}.${row.name} */`,
      );
      d.push(
        `${E.link}ScrDyn *${sym}(void *o, ScrDyn *const *args, size_t argc, const char *what) { /* member call ${className}.${row.name} */`,
      );
      d.push(`  (void)args; (void)argc; (void)what;`);
      // Per-argument conversion, the dyn call thunk's body exactly: a
      // MISSING argument IS the undefined dyn value (JS arity), and the
      // parameter's own check decides whether that flies.
      rest.forEach((p, i) => {
        d.push(`  ${cDecl(p.type, `a${i}`)};`);
        d.push(`  {`);
        d.push(`    const ScrDyn *ad = ${i} < argc ? args[${i}] : scr_dyn_undefined();`);
        if (rest.length === 1 && p.name === "%arguments" && p.type.kind === "dyn") {
          // A method that reads `arguments` takes the whole argument list as one dyn array.
          d.push(`    a${i} = scr_dyn_pack_args(args, argc);`);
        } else if (fn.restParam === true && i === rest.length - 1) {
          // A declared REST parameter: every argument from its position on, packed into the one array it binds (an unpacked row handed it the single
          // argument at its index and the body failed on 'args.map is not a function').
          d.push(`    ScrDyn *pk = scr_dyn_pack_args(argc > ${i} ? args + ${i} : args, argc > ${i} ? argc - ${i} : 0);`);
          if (p.type.kind === "dyn") {
            d.push(`    a${i} = pk;`);
          } else {
            d.push(`    ScrDynPath pp = { NULL, NULL, ${i} };`);
            d.push(`    a${i} = ${E.dynCheckHelper(p.type)}(pk, &pp);`);
            d.push(`    scr_dyn_release(pk);`);
            const undo = rest
              .slice(0, i)
              .flatMap((q, j) => (isRefCounted(q.type) ? [`${releaseCallC(q.type, `a${j}`)};`] : []));
            d.push(`    if (scr_exc_pending()) { ${undo.join(" ")}${undo.length > 0 ? " " : ""}return NULL; }`);
          }
        } else if (p.type.kind === "dyn") {
          d.push(`    a${i} = scr_dyn_retain((ScrDyn *)ad);`);
        } else {
          d.push(`    ScrDynPath pp = { NULL, NULL, ${i} };`);
          d.push(`    a${i} = ${E.dynCheckHelper(p.type)}(ad, &pp);`);
          const undo = rest
            .slice(0, i)
            .flatMap((q, j) => (isRefCounted(q.type) ? [`${releaseCallC(q.type, `a${j}`)};`] : []));
          d.push(`    if (scr_exc_pending()) { ${undo.join(" ")}${undo.length > 0 ? " " : ""}return NULL; }`);
        }
        d.push(`  }`);
      });
      const argList = [...(isStatic ? [] : [recv]), ...rest.map((_, i) => `a${i}`)].join(", ");
      if (ret.kind === "void") {
        d.push(`  ${callee}(${argList});`);
        d.push(`  if (scr_exc_pending()) return NULL;`);
        d.push(`  return scr_dyn_retain(scr_dyn_undefined());`);
      } else if (ret.kind === "dyn") {
        d.push(`  ScrDyn *r = ${callee}(${argList});`);
        d.push(`  if (scr_exc_pending()) return NULL;`);
        d.push(`  return r;`);
      } else {
        d.push(`  ${cDecl(ret, "r")} = ${callee}(${argList});`);
        d.push(`  if (scr_exc_pending()) return NULL;`);
        d.push(`  ScrDyn *out = ${toDynExprC(E, ret, "r")};`);
        if (isRefCounted(ret)) d.push(`  ${releaseCallC(ret, "r")};`);
        d.push(`  return out;`);
      }
      d.push(`}`, ``);
      defs.push(...d);
      // The method's VALUE (`o.m` read through the dyn side): the SAME interned
      // unbound thunk the static read `x.m` names (lower-exprs unboundMethodThunk,
      // "%unbound.<Declarer>.<m>%direct"), boxed over its immortal closure, so
      // `o[k] === x.m` compares equal by closure identity (scr_dyn_strict_eq).
      let valueFn = "NULL";
      const thunkName = !isStatic && fn.name.startsWith("%") ? `%unbound.${fn.name.slice(1)}%direct` : null;
      if (thunkName !== null && E.fnByName.has(thunkName)) {
        const tfn = E.fnByName.get(thunkName)!;
        E.fnValues.add(thunkName);
        const box = dynFuncBoxHelper(E, { kind: "func", params: tfn.params.map((q) => q.type), ret: tfn.returnType });
        const vsym = `sc_dclv_${E.dynClassMemberFns++}`;
        E.walkerProtos.push(`${E.link}ScrDyn *${vsym}(void); /* member value ${className}.${row.name} */`);
        defs.push(
          `${E.link}ScrDyn *${vsym}(void) { /* member value ${className}.${row.name} */`,
          `  return ${box}((ScrClosure *)&${mangleFnClosure(thunkName)}, ${cStringLiteral(Buffer.from(row.name, "utf8"))}, NULL);`,
          `}`,
          ``,
        );
        valueFn = `&${vsym}`;
      }
      entries.push(
        `  { ${cStringLiteral(Buffer.from(row.name, "utf8"))}, ${Buffer.byteLength(row.name, "utf8")}, ` +
          `NULL, &${sym}, false, 0, ${row.accl ?? 0}, ${valueFn} },`,
      );
    }

    E.walkerDefs.push(...defs);
    const sym = `sc_dclt_${E.dynClassMemberTbls++}`;
    E.walkerData(
      `extern const ScrDynClassMember ${sym}[];`,
      `${E.link}const ScrDynClassMember ${sym}[] = { /* members of ${className} */`,
      ...entries,
      `};`,
    );
    return { sym, count: rows.length };
  }
/** Short human description of a dynCheck target for error messages
   * ("expected number | string at $.items[2]"). Records read as "object" —
   * the path already says where; the full shape would bloat messages. */
  export function dynDesc(E: CEmitter, t: IrType): string {
    switch (t.kind) {
      case "f64":
        return "number";
      case "string":
        return "string";
      case "bool":
        return "boolean";
      case "record":
        // Tuples read as "array": that IS the JSON representation the
        // caller must supply (arity failures carry their own message).
        return E.recordsById.get(t.shapeId)?.tuple ? "array" : "object";
      case "array":
        return "array";
      case "nullT":
        return "null";
      // Reachable through optional-flavored record fields ("expected
      // string | undefined at $.a" — honest: the fix is a string value OR
      // omitting the key).
      case "undefinedT":
        return "undefined";
      // dyn fields accept any dyn value — only reachable in messages as a
      // sibling of a failing field, never as the failure itself.
      case "dyn":
        return "unknown";
      // "expected bigint at $.v, got number" — the typeof word, since a
      // bigint is a primitive with no class name to give.
      case "bigint":
        return "bigint";
      case "bytes": {
        const bk = DYN_BYTES_KINDS.get(t.elem);
        // The other element widths never reach a dynCheck target (the
        // predicates refuse them), so naming Uint8Array for them would
        // only ever mislead a future reader of this line.
        return bk ? bk.cls : "Uint8Array";
      }
      // A class target — the %Error extraction (an instanceof-Error
      // narrow / cast on an unknown value) or the instance box's
      // interval-checked unwrap: the failure names the class, like
      // caughtCheck's.
      case "object":
        return t.className.replace(/^%/, "");
      // A declared class's VALUE: "expected typeof A at $.x, got ..." (the class's own name).
      case "classval":
        return `typeof ${t.className.replace(/^%/, "")}`;
      case "union": {
        const def = E.unionsById.get(t.unionId);
        if (!def) throw new Error(`emitter bug: dynDesc of unknown union ${t.unionId}`);
        return def.arms.map((a) => E.dynDesc(a)).join(" | ");
      }
      // Function targets (the checked-dynamic function boundary): the
      // failure names the expected callability, not the full signature —
      // the path already says where.
      case "func":
        return "function";
      // A union ARM no dyn value can be (dynNeverArm): named for the
      // refusal text of the union it sits in ("expected string | Date at ...").
      case "date":
        return "Date";
      case "opaque":
        return t.name;
      // Map/Set-valued index signatures (Record<string, Map<K, V>>): only
      // reachable through the keyed-read miss trap's message — no dynCheck
      // ever expects one.
      case "map":
        return "Map";
      case "set":
        return "Set";
      default: {
        // Runtime HANDLE targets name the class ("expected
        // IncomingMessage at $, got string").
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) return h.cls;
        throw new Error(`emitter bug: dynDesc of non-JSON type ${t.kind}`);
      }
    }
  }

/** The per-union ToBoolean helper (interned per unionId): switch on the
   * runtime tag — unit arms false, f64 arms 0/NaN-falsy, string arms
   * empty-falsy, bool arms by payload, BIGINT arms 0n-falsy, ref arms always
   * true (JS objects), jsval arms answered by the engine. Borrows the
   * operand.
   *
   * The ref answer is a CLOSED enumeration (UNION_ARM_JS_OBJECT_KINDS), not
   * an open default. It used to be `default: return true`, and that is what
   * made `0n` in a `bigint | undefined` union report TRUTHY on the C lane
   * while the LLVM lane refused the same shape. Constant-true is Node's
   * answer for a value that IS a JS object, and for nothing else — a
   * primitive arm has to be read. */
  export function unionTruthyHelper(E: CEmitter, unionId: string): string {
    const existing = E.unionTruthyFns.get(unionId);
    if (existing) return existing;
    const def = E.unionsById.get(unionId);
    if (!def) throw new Error(`emitter bug: truthiness of unknown union ${unionId}`);
    const name = E.namer.name("sc_ut", unionId, E.unionTruthyFns.size);
    E.unionTruthyFns.set(unionId, name);
    const sig = `${E.link}bool ${name}(ScrUnion *v)`;
    E.walkerProtos.push(`${sig}; /* ToBoolean ${unionId} */`);
    const d: string[] = [`${sig} { /* ToBoolean ${unionId} */`, `  switch (${uc.tag(unionId, `v`)}) {`];
    def.arms.forEach((arm, i) => {
      switch (arm.kind) {
        case "undefinedT":
        case "nullT":
          d.push(`  case ${i}: return false;`);
          break;
        case "f64":
          d.push(`  case ${i}: { double x = ${uc.getF64(unionId, `v`)}; return x == x && x != 0; }`);
          break;
        case "bool":
          d.push(`  case ${i}: return ${uc.getBool(unionId, `v`)};`);
          break;
        case "string":
          d.push(`  case ${i}: return ((ScrStr *)${uc.peek(unionId, `v`)})->len != 0;`);
          break;
        case "jsval":
          d.push(`  case ${i}: return scr_jsval_truthy((ScrJsval *)${uc.peek(unionId, `v`)}) != 0;`);
          break;
        case "bigint":
          // A bigint is a PRIMITIVE, not an object: `0n` is FALSY and every
          // other value truthy, exactly as the scalar path answers it
          // (emitter.ts's truthyC). This arm used to fall into the object
          // default below and report `0n` truthy — a silent wrong answer on
          // the shipping lane, and the reason that default is now closed.
          d.push(`  case ${i}: return scr_big_truthy((ScrBigInt *)${uc.peek(unionId, `v`)});`);
          break;
        default:
          // Arrays, maps, sets, records, objects, functions, promises,
          // regexes, ...: JS objects are always truthy — [] and {} included.
          // CLOSED: an arm kind with no JS-object guarantee has to be
          // answered above, because a constant here is a wrong answer and
          // not a missing feature. The frontend's checkTruthyUnion fences
          // the kinds that reach a program (dyn/caught/void); this is the
          // backstop that keeps a NEW arm kind from inheriting `true`.
          //
          // The audit that closed it: of the 59 IrType kinds, 4 are not arm
          // kinds at all (void, union, dyn, caught — the last two fenced by
          // checkTruthyUnion), 7 are answered above, and the remaining 48
          // are JS objects (or symbol), for which constant-true IS Node's
          // answer — `[]`, `{}`, `new Date(0)` and a zero-length Buffer all
          // included. bigint was the ONE kind in neither column, and it sat
          // in this default reporting `0n` truthy.
          if (!UNION_ARM_JS_OBJECT_KINDS.has(arm.kind)) {
            throw new Error(
              `emitter bug: ToBoolean of union with a ${arm.kind} arm — ` +
                `not a JS object, so constant-true would be a wrong answer; ` +
                `give the kind its own case or fence it in the frontend`,
            );
          }
          d.push(`  case ${i}: return true; /* ${arm.kind}: a JS object is always truthy */`);
      }
    });
    d.push(
      `  default: ${E.badTagAbortC()};`,
      `  }`,
      `}`,
      ``,
    );
    E.walkerDefs.push(...d);
    return name;
  }

/** The per-union strict-equality helper (interned per unionId, with a
   * separate SameValue variant per unionId when Object.is reaches it):
   * different tags are never equal; equal tags compare the arm values —
   * unit arms equal, f64 with C == (NaN !== NaN, +0 === -0) or SameValue
   * (NaN equals NaN, +0 differs from -0) under the sameValue flag,
   * strings by bytes, bools by value, BIGINT arms by magnitude and sign, ref
   * arms by POINTER identity (JS object equality). Borrows both operands.
   *
   * The ref answer is a CLOSED enumeration (UNION_ARM_JS_OBJECT_KINDS) for
   * the reason unionTruthyHelper's is: identity is Node's `===` only for
   * values that ARE objects. As an open default it swallowed the bigint arm
   * and answered `5n === 5n` FALSE — two heap ScrBigInts at two addresses.
   * That one was live on BOTH backends; the LLVM lane carries the same
   * fix. */
  export function unionEqHelper(E: CEmitter, unionId: string, sameValue: boolean): string {
    const key = sameValue ? `sv:${unionId}` : unionId;
    const existing = E.unionEqFns.get(key);
    if (existing) return existing;
    const def = E.unionsById.get(unionId);
    if (!def) throw new Error(`emitter bug: equality of unknown union ${unionId}`);
    const name = E.namer.name("sc_ue", key, E.unionEqFns.size);
    E.unionEqFns.set(key, name);
    const what = sameValue ? "SameValue" : "strict equality";
    const sig = `${E.link}bool ${name}(ScrUnion *a, ScrUnion *b)`;
    E.walkerProtos.push(`${sig}; /* ${what} ${unionId} */`);
    const d: string[] = [
      `${sig} { /* ${what} ${unionId} */`,
      `  if (${uc.tag(unionId, `a`)} != ${uc.tag(unionId, `b`)}) return false;`,
      `  switch (${uc.tag(unionId, `a`)}) {`,
    ];
    def.arms.forEach((arm, i) => {
      switch (arm.kind) {
        case "undefinedT":
        case "nullT":
          d.push(`  case ${i}: return true;`);
          break;
        case "f64":
          d.push(
            sameValue
              ? `  case ${i}: return scr_num_same_value(${uc.getF64(unionId, `a`)}, ${uc.getF64(unionId, `b`)});`
              : `  case ${i}: return ${uc.getF64(unionId, `a`)} == ${uc.getF64(unionId, `b`)};`,
          );
          break;
        case "bool":
          d.push(`  case ${i}: return ${uc.getBool(unionId, `a`)} == ${uc.getBool(unionId, `b`)};`);
          break;
        case "string":
          d.push(
            `  case ${i}: return scr_str_eq((ScrStr *)${uc.peek(unionId, `a`)}, (ScrStr *)${uc.peek(unionId, `b`)});`,
          );
          break;
        case "bigint":
          // A bigint is a PRIMITIVE: `5n === 5n` is true however the two
          // values were built, and SameValue agrees with strict equality
          // here (a bigint has no NaN and no signed zero). Pointer identity
          // — what the object default below answers — compared two distinct
          // heap ScrBigInts by ADDRESS and said false. Silent wrong answer,
          // on BOTH backends; the LLVM lane carries the same fix.
          d.push(
            `  case ${i}: return scr_big_eq((ScrBigInt *)${uc.peek(unionId, `a`)}, (ScrBigInt *)${uc.peek(unionId, `b`)});`,
          );
          break;
        default:
          // Ref arms: pointer identity, exactly JS object equality.
          // CLOSED, for the reason unionTruthyHelper's default is: identity
          // is the right answer only for values that ARE JS objects. A
          // primitive arm compared by address is a wrong answer, so a kind
          // outside the object set must be answered above or refused here.
          //
          // The audit that closed this default: the frontend's
          // `eqComparableUnion` already refuses dyn, caught and jsval arms,
          // and `void`/`union` are not arm kinds — so the ONLY thing that
          // ever reached the ref default besides a real JS object was
          // bigint, which is why the fix above is one case and not a
          // family. jsval in particular stays a frontend refusal rather
          // than gaining an arm here: the engine's strict equality is a
          // FALLIBLE call (scr_jsval_cmp) and this helper is a leaf bool.
          if (!UNION_ARM_JS_OBJECT_KINDS.has(arm.kind)) {
            throw new Error(
              `emitter bug: ${what} of union with a ${arm.kind} arm — ` +
                `not a JS object, so pointer identity would be a wrong answer; ` +
                `give the kind its own case or fence it in the frontend`,
            );
          }
          d.push(`  case ${i}: return ${uc.peek(unionId, `a`)} == ${uc.peek(unionId, `b`)}; /* ${arm.kind} */`);
      }
    });
    d.push(
      `  default: ${E.badTagAbortC()};`,
      `  }`,
      `}`,
      ``,
    );
    E.walkerDefs.push(...d);
    return name;
  }

/** The per-union ToString helper (interned per unionId): switch on the
   * runtime tag — unit arms return the interned "undefined"/"null" texts,
   * string arms retain the payload, f64/bool arms go through the JS-exact
   * formatters (String(x) semantics). Ref arms never arrive (the frontend
   * fences unions with object arms from string conversion — JS would print
   * "[object Object]"). Borrows the operand; the result is owned (+1). */
  export function unionToStrHelper(E: CEmitter, unionId: string): string {
    const existing = E.unionToStrFns.get(unionId);
    if (existing) return existing;
    const def = E.unionsById.get(unionId);
    if (!def) throw new Error(`emitter bug: ToString of unknown union ${unionId}`);
    const name = E.namer.name("sc_us", unionId, E.unionToStrFns.size);
    E.unionToStrFns.set(unionId, name);
    const sig = `${E.link}ScrStr *${name}(ScrUnion *v)`;
    E.walkerProtos.push(`${sig}; /* ToString ${unionId} */`);
    const d: string[] = [`${sig} { /* ToString ${unionId} */`, `  switch (${uc.tag(unionId, `v`)}) {`];
    def.arms.forEach((arm, i) => {
      switch (arm.kind) {
        case "undefinedT":
        case "nullT": {
          const lit = E.internLiteral(arm.kind === "undefinedT" ? "undefined" : "null");
          d.push(`  case ${i}: return scr_str_retain((ScrStr *)&${lit});`);
          break;
        }
        case "string":
          d.push(`  case ${i}: return scr_str_retain((ScrStr *)${uc.peek(unionId, `v`)});`);
          break;
        case "f64":
          d.push(`  case ${i}: return scr_f64_to_scrstr(${uc.getF64(unionId, `v`)});`);
          break;
        case "bool":
          d.push(`  case ${i}: return scr_bool_to_scrstr(${uc.getBool(unionId, `v`)});`);
          break;
        case "bytes": {
          // Buffer.toString() IS the utf8 decode (Node's default
          // encoding) — the `Buffer | string` chunk idiom.
          const enc = E.internLiteral("utf8");
          d.push(`  case ${i}: return scr_bytes_to_str((ScrBytes *)${uc.peek(unionId, `v`)}, (ScrStr *)&${enc});`);
          break;
        }
        case "record": {
          // A plain data record arm: the shape's HIDDEN per-instance
          // toString slot where it armed one, and Object.prototype
          // .toString's constant otherwise — the SAME branch the
          // LONE-record ToString takes (emit-exprs.ts's `toString` case),
          // which is what makes `${rec}` and `${num | rec}` answer alike.
          // The frontend admits an arm here only when the shape is not a
          // tuple and declares no `toString` FIELD, so the slot (or the
          // constant it defaults to) is the whole answer.
          //
          // This arm is why zapo's `Long.toString` was a refusal: the
          // helper is emitted from the union DEF alone and had no call in
          // it, so the METHOD spelling could not be admitted while the
          // conversion spelling folded the constant. One slot moves both.
          const shape = E.recordsById.get(arm.shapeId);
          if (shape?.tostr === true) {
            d.push(`  case ${i}: return scr_rec_tostr(((${mangleRecordStruct(arm.shapeId)} *)${uc.peek(unionId, `v`)})->${TOSTR_MEMBER});`);
            break;
          }
          const sym = E.internLiteral("[object Object]");
          d.push(`  case ${i}: return scr_str_retain((ScrStr *)&${sym});`);
          break;
        }
        case "map":
        case "set": {
          // Object.prototype.toString's constant, exactly Node's
          // String(new Map()) / String(new Set()).
          const sym = E.internLiteral(arm.kind === "map" ? (arm.weak ? "[object WeakMap]" : "[object Map]") : "[object Set]");
          d.push(`  case ${i}: return scr_str_retain((ScrStr *)&${sym});`);
          break;
        }
        default:
          throw new Error(`emitter bug: ToString of union with a ${arm.kind} arm (frontend fences these)`);
      }
    });
    d.push(
      `  default: ${E.badTagAbortC()};`,
      `  }`,
      `}`,
      ``,
    );
    E.walkerDefs.push(...d);
    return name;
  }

/** The per-union array-join helper (interned per unionId): Array.prototype
   * .join over union elements — undefined/null arms print EMPTY (exactly
   * JS's join, which silences only the nullish elements), every other arm
   * goes through the per-union ToString walker (string arms verbatim,
   * f64/bool via the JS-exact formatters). The frontend admits only unions
   * of f64/string/bool/unit arms here. Borrows the array and separator;
   * the result is owned (+1). */
  export function unionJoinHelper(E: CEmitter, unionId: string): string {
    const existing = E.unionJoinFns.get(unionId);
    if (existing) return existing;
    const def = E.unionsById.get(unionId);
    if (!def) throw new Error(`emitter bug: join of unknown union ${unionId}`);
    const name = E.namer.name("sc_uj", unionId, E.unionJoinFns.size);
    E.unionJoinFns.set(unionId, name);
    const toStr = unionToStrHelper(E, unionId);
    const unitTags = def.arms.flatMap((a, i) =>
      a.kind === "undefinedT" || a.kind === "nullT" ? [i] : [],
    );
    const sig = `${E.link}ScrStr *${name}(ScrArr *a, ScrStr *sep)`;
    E.walkerProtos.push(`${sig}; /* join ${unionId} */`);
    E.walkerDefs.push(
      `${sig} { /* Array#join over ${unionId}: nullish arms print empty */`,
      `  ScrJsonBuf b;`,
      `  scr_jb_init(&b);`,
      `  size_t n = (size_t)scr_arr_len(a);`,
      `  for (size_t i = 0; i < n; i++) {`,
      `    if (i) for (size_t j = 0; j < sep->len; j++) scr_jb_putc(&b, sep->data[j]);`,
      `    ScrUnion *u = (ScrUnion *)scr_arr_get_ref_or(a, (double)i, NULL);`,
      `    if (u == NULL) continue; /* a HOLE joins as empty */`,
      ...(unitTags.length > 0
        ? [`    if (${unitTags.map((t) => `${uc.tag(unionId, `u`)} == ${t}`).join(" || ")}) { ${uc.release(unionId, `u`)}; continue; }`]
        : []),
      `    ScrStr *s = ${toStr}(u);`,
      `    for (size_t j = 0; j < s->len; j++) scr_jb_putc(&b, s->data[j]);`,
      `    scr_str_release(s);`,
      `    ${uc.release(unionId, `u`)};`,
      `  }`,
      `  return scr_jb_finish(&b);`,
      `}`,
      ``,
    );
    return name;
  }

/** The dyn ToString helper pair (interned once, type-independent):
   * Node's String() over a dyn value — "undefined"/"null" texts, bools,
   * JS-exact number formatting (NaN/Infinity spelled out — NOT the JSON
   * null), strings verbatim, arrays via Array.prototype.toString (join
   * with ","; null/undefined ELEMENTS print empty, nested arrays flatten
   * through the recursion — JS-exact), plain objects as
   * "[object Object]". The operand is borrowed; the result is owned (+1). */
  export function dynToStrHelper(E: CEmitter): string {
    if (E.dynToStrFn) return E.dynToStrFn;
    const name = "sc_ds";
    E.dynToStrFn = name;
    E.walkerProtos.push(
      `${E.link}void ${name}_buf(ScrJsonBuf *b, const ScrDyn *d); /* String(unknown) walker */`,
      `${E.link}ScrStr *${name}(const ScrDyn *d); /* String(unknown) */`,
    );
    E.walkerDefs.push(
      `${E.link}void ${name}_buf(ScrJsonBuf *b, const ScrDyn *d) { /* String(unknown), recursive */`,
      `  switch (d->kind) {`,
      `  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); break;`,
      `  case SCR_DYN_NULL: scr_jb_puts(b, "null"); break;`,
      `  case SCR_DYN_BOOL: scr_jb_puts(b, d->v.b ? "true" : "false"); break;`,
      `  case SCR_DYN_NUM: {`,
      `    ScrStr *s = scr_f64_to_scrstr(d->v.num); /* String(n): NaN/Infinity spelled out, not JSON null */`,
      `    for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);`,
      `    scr_str_release(s);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_STR:`,
      `    for (size_t i = 0; i < d->v.str->len; i++) scr_jb_putc(b, d->v.str->data[i]);`,
      `    break;`,
      `  case SCR_DYN_ARR:`,
      `    /* Array.prototype.toString: join(",") — null/undefined ELEMENTS`,
      `     * print empty (unlike top level), nested arrays flatten. An`,
      `     * element's own toString can throw, and JS's join stops there:`,
      `     * the REMAINING elements' toStrings must not run, because they`,
      `     * are user code with side effects Node never executes. The`,
      `     * caller's pending check turns this into the real unwind. */`,
      `    for (size_t i = 0; i < d->v.arr.len; i++) {`,
      `      if (i > 0) scr_jb_putc(b, ',');`,
      `      const ScrDyn *e = d->v.arr.items[i];`,
      `      if (e->kind == SCR_DYN_UNDEF || e->kind == SCR_DYN_NULL) continue;`,
      `      ${name}_buf(b, e);`,
      `      if (scr_exc_pending()) return;`,
      `    }`,
      `    break;`,
      `  case SCR_DYN_OBJ: {`,
      `    /* Object.prototype.toString UNLESS the object's own members or`,
      `     * its PROTOTYPE CHAIN carry a callable toString — \`K.prototype`,
      `     * .toString = fn\` is where JS programs put one — and, failing`,
      `     * that, the checked-dynamic tree's error encoding, whose chain`,
      `     * reaches %Error.prototype% — so the "failing that" is really`,
      `     * Error.prototype.toString found the way JS finds it.`,
      `     * All three live in scr_dyn_to_string in that order, so this arm`,
      `     * DELEGATES rather than repeating any of them: this walker is a`,
      `     * per-program COPY of the runtime's ToString table and a copy`,
      `     * that answers a value differently from the original is one`,
      `     * value with two answers. The error pre-check that used to`,
      `     * sit HERE, ahead of the protocol, was exactly that`,
      `     * disagreement — a caught error carrying its own toString`,
      `     * answered the encoded form through String(e) and the toString`,
      `     * through e.toString(). A throw inside the protocol leaves the`,
      `     * exception pending and appends the empty string, the JSVAL`,
      `     * arm's convention. */`,
      `    ScrStr *s = scr_dyn_to_string(d, NULL);`,
      `    for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);`,
      `    scr_str_release(s);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_BYTES: {`,
      `    /* Buffer-flavored values coerce utf8, a plain Uint8Array joins its`,
      `     * elements, and a DataView is Object.prototype.toString's`,
      `     * "[object DataView]". All three live in scr_dyn_to_string, so`,
      `     * this arm DELEGATES like the OBJ arm: this walker is a`,
      `     * per-program COPY of the runtime ToString table, and the copy`,
      `     * that open-coded the join answered String(dataView) with its`,
      `     * bytes while the runtime's own answered the tag. */`,
      `    ScrStr *s = scr_dyn_to_string(d, NULL);`,
      `    for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);`,
      `    scr_str_release(s);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_FUNC: {`,
      `    /* Function.prototype.toString answers the function's SOURCE`,
      `     * TEXT, which the box carries (fn.src) when the boxing site`,
      `     * could prove the value's creation site. This walker is a`,
      `     * per-program COPY of the runtime's ToString table and a copy`,
      `     * that answers differently from the original is one value with`,
      `     * two answers — so it delegates, exactly as the OBJ and HANDLE`,
      `     * arms do. Never NULL: a box that carries no honest answer`,
      `     * TRAPS inside the renderer rather than leaving a pending`,
      `     * exception this arm's caller would never check. */`,
      `    ScrStr *fs = scr_fn_to_string(d);`,
      `    for (size_t i = 0; i < fs->len; i++) scr_jb_putc(b, fs->data[i]);`,
      `    scr_str_release(fs);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_HANDLE: {`,
      `    /* Object.prototype.toString for the I/O classes`,
      `     * (IncomingMessage/ServerResponse/Socket), but RegExp owns its`,
      `     * own toString — so ask the runtime rather than repeating the`,
      `     * constant here. This walker is a per-program COPY of the`,
      `     * runtime's ToString table, and a copy that answers a kind`,
      `     * differently from the original is the same value giving two`,
      `     * answers depending on which spelling reached it: the OBJ arm`,
      `     * above already delegates for exactly that reason. */`,
      `    ScrStr *hs = scr_dyn_to_string(d, NULL);`,
      `    for (size_t i = 0; i < hs->len; i++) scr_jb_putc(b, hs->data[i]);`,
      `    scr_str_release(hs);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_OBJINST: {`,
      `    /* A class instance may OVERRIDE toString, and the box carries no`,
      `     * member table to dispatch the override through — so the honest`,
      `     * answer is the loud ladder, not "[object Object]". Delegated to`,
      `     * the runtime like the OBJ, HANDLE and FUNC arms: this walker is`,
      `     * a per-program COPY of the ToString table, and the copy having`,
      `     * no arm at all for a kind is how a value came out EMPTY here`,
      `     * while every other spelling threw. The throw is left pending,`,
      `     * the JSVAL arm's convention. */`,
      `    ScrStr *is = scr_dyn_to_string(d, NULL);`,
      `    for (size_t i = 0; i < is->len; i++) scr_jb_putc(b, is->data[i]);`,
      `    scr_str_release(is);`,
      `    break;`,
      `  }`,
      `  case SCR_DYN_PROMISE:`,
      `    /* Object.prototype.toString with the Promise @@toStringTag. */`,
      `    scr_jb_puts(b, "[object Promise]");`,
      `    break;`,
      `  case SCR_DYN_JSVAL:`,
      `    /* Island-held: the engine's own ToString (a bridged failure`,
      `     * leaves the exception pending and appends nothing). */`,
      `    scr_dyn_isl_tostr_buf(b, d);`,
      `    break;`,
      `  default:`,
      `    /* EVERY kind with no arm above — today SCR_DYN_ARRBUF, whose`,
      `     * answer is "[object ArrayBuffer]", and tomorrow whatever gets`,
      `     * appended to ScrDynKind next.`,
      `     *`,
      `     * This default is the point, more than the kind that prompted`,
      `     * it. The switch had none, so a kind the emitter did not know`,
      `     * about appended NOTHING and String(u) quietly answered "" —`,
      `     * while every other spelling of the same question threw or`,
      `     * printed. That is not a missing feature, it is one value with`,
      `     * two answers, and it went unnoticed because a silent wrong`,
      `     * answer has no symptom. A per-program COPY of the runtime's`,
      `     * ToString table must fall back to the ORIGINAL, never to`,
      `     * nothing; then the worst a forgotten kind can cost is the`,
      `     * inlining, not the semantics. */`,
      `    {`,
      `      ScrStr *ds = scr_dyn_to_string(d, NULL);`,
      `      for (size_t i = 0; i < ds->len; i++) scr_jb_putc(b, ds->data[i]);`,
      `      scr_str_release(ds);`,
      `    }`,
      `    break;`,
      `  }`,
      `}`,
      `${E.link}ScrStr *${name}(const ScrDyn *d) { /* String(unknown) -> owned (+1) */`,
      `  if (d->kind == SCR_DYN_STR) return scr_str_retain(d->v.str);`,
      `  ScrJsonBuf b;`,
      `  scr_jb_init(&b);`,
      `  ${name}_buf(&b, d);`,
      `  return scr_jb_finish(&b);`,
      `}`,
      ``,
    );
    return name;
  }

/** The caught→dyn converter (interned once, type-independent): a catch
   * binding flowing into an `unknown` slot — the typed→unknown deep-copy
   * stance over the exception snapshot's runtime kind. Scalar payloads
   * convert exactly; an Error-family OBJ payload becomes the checked-dynamic tree's error
   * encoding — Node's own shape: a [[Prototype]] link to %Error.prototype%
   * plus NON-ENUMERABLE `message` (and `name` only when it was assigned,
   * `code` enumerable like Node's system errors), so `instanceof Error`,
   * the %Error extraction, String() AND every enumeration surface answer
   * like Node; every other payload (REF — records, arrays,
   * closures, unions — and non-Error hierarchy objects, type-erased at
   * runtime) becomes an EMPTY dyn object (SEMANTICS.md 67). Borrows the
   * snapshot; the result is a fresh tree (+1). Never throws. */
  export function caughtToDynHelper(E: CEmitter): string {
    if (E.caughtToDynFn) return E.caughtToDynFn;
    const name = "sc_cd";
    E.caughtToDynFn = name;
    // A caught USER Error subclass crosses as its own instance (the runtime
    // finds its descriptor in the registry by preorder position), so every
    // Error-rooted class needs one interned whether or not a body boxes it.
    for (const [cn, m] of E.classMeta) {
      if (canBoxClassIntoDyn(cn) && isErrorRootedClass(m)) dynClassDesc(E, cn);
    }
    const sig = `${E.link}ScrDyn *${name}(const ScrCaught *c)`;
    E.walkerProtos.push(`${sig}; /* caught -> unknown */`);
    E.walkerDefs.push(
      `${sig} { /* caught -> unknown (+1, fresh tree) */`,
      `  switch (c->kind) {`,
      `  case SCR_EXC_F64: return scr_dyn_new_num(c->f64);`,
      `  case SCR_EXC_BOOL: return scr_dyn_new_bool(c->b);`,
      `  case SCR_EXC_STR: return scr_dyn_new_str((ScrStr *)c->payload); /* _new_str retains */`,
      `  case SCR_EXC_OBJ:`,
      `    if (scr_error_is(c->payload)) {`,
      `      /* The identity-cached crossing (scr_json.c): the SAME error`,
      `       * instance boxes to ONE dyn node however it crosses, so a`,
      `       * caught dyn compares reference-equal to the thrown error's`,
      `       * other boxings, like Node. */`,
      `      return scr_dyn_from_error((const ScrError *)c->payload);`,
      `    }`,
      `    /* FALLTHROUGH: a non-Error hierarchy object is type-erased */`,
      `  case SCR_EXC_REF:`,
      `    /* A thrown dyn value passes back BY REFERENCE (identity with`,
      `     * every other holder of the node — the traced-throw shape). */`,
      `    if (c->retain_fn == scr_dyn_retain_v) return scr_dyn_retain((ScrDyn *)c->payload);`,
      `    /* FALLTHROUGH */`,
      `  default:`,
      `    /* A typed payload whose throw site registered a converter (a thrown record, array, map or set): its dyn value. */`,
      `    { ScrDyn *reg = scr_caught_to_dyn_reg(c); if (reg != NULL) return reg; }`,
      `    /* any other REF and non-Error objects: the "[object Object]"`,
      `     * approximation — truthy, typeof "object", fields unreadable. */`,
      `    return scr_dyn_new_obj();`,
      `  }`,
      `}`,
      ``,
    );
    return name;
  }

/** The pretty-print re-indenter (interned once, type-independent):
   * `JSON.stringify(v, null, space)` output as a REWRITE of the compact
   * serializer text — Node's gap algorithm exactly. Structural '{'/'[' open
   * a newline + one-deeper indent (unless immediately closed: `{}` and `[]`
   * stay inline, like Node), '}'/']' close onto their own line at the outer
   * depth, ',' breaks the line at the current depth, and the key ':' gains
   * one space. String state (with escape skipping) keeps literal braces,
   * commas, and colons inside JSON strings untouched. Compact input is
   * BORROWED; the result is a fresh string (+1). An empty indent (space 0,
   * "", null) never reaches here — the frontend drops the property. */
  export function jsonIndentHelper(E: CEmitter): string {
    if (E.jsonIndentFn) return E.jsonIndentFn;
    const name = "sc_ji";
    E.jsonIndentFn = name;
    const sig = `${E.link}ScrStr *${name}(ScrStr *compact, const char *indent, size_t ilen)`;
    E.walkerProtos.push(`${sig}; /* stringify space re-indent */`);
    E.walkerDefs.push(
      `${sig} { /* stringify space re-indent (Node's gap algorithm) */`,
      `  ScrJsonBuf b;`,
      `  scr_jb_init(&b);`,
      `  const char *s = compact->data;`,
      `  size_t n = compact->len;`,
      `  size_t depth = 0;`,
      `  bool instr = false;`,
      `#define SCR_JI_INDENT() do { \\`,
      `    scr_jb_putc(&b, '\\n'); \\`,
      `    for (size_t td = 0; td < depth; td++) \\`,
      `      for (size_t tk = 0; tk < ilen; tk++) scr_jb_putc(&b, indent[tk]); \\`,
      `  } while (0)`,
      `  for (size_t i = 0; i < n; i++) {`,
      `    char c = s[i];`,
      `    if (instr) {`,
      `      scr_jb_putc(&b, c);`,
      `      if (c == '\\\\' && i + 1 < n) { scr_jb_putc(&b, s[++i]); }`,
      `      else if (c == '"') instr = false;`,
      `      continue;`,
      `    }`,
      `    switch (c) {`,
      `    case '"': instr = true; scr_jb_putc(&b, c); break;`,
      `    case '{': case '[':`,
      `      scr_jb_putc(&b, c);`,
      `      if (i + 1 < n && s[i + 1] == (c == '{' ? '}' : ']')) {`,
      `        scr_jb_putc(&b, s[++i]); /* empty {} / [] stay inline, like Node */`,
      `        break;`,
      `      }`,
      `      depth++;`,
      `      SCR_JI_INDENT();`,
      `      break;`,
      `    case '}': case ']':`,
      `      depth--;`,
      `      SCR_JI_INDENT();`,
      `      scr_jb_putc(&b, c);`,
      `      break;`,
      `    case ',':`,
      `      scr_jb_putc(&b, ',');`,
      `      SCR_JI_INDENT();`,
      `      break;`,
      `    case ':':`,
      `      scr_jb_putc(&b, ':');`,
      `      scr_jb_putc(&b, ' ');`,
      `      break;`,
      `    default:`,
      `      scr_jb_putc(&b, c);`,
      `    }`,
      `  }`,
      `#undef SCR_JI_INDENT`,
      `  return scr_jb_finish(&b);`,
      `}`,
      ``,
    );
    return name;
  }

export function jsonWriteHelper(E: CEmitter, t: IrType): string {
    const key = typeKey(t);
    const existing = E.jsonWriters.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_jw", key, E.jsonWriters.size);
    E.jsonWriters.set(key, name);
    const sig = `${E.link}void ${name}(ScrJsonBuf *b, ${cDecl(t, "v")})`;
    E.walkerProtos.push(`${sig}; /* stringify ${key} */`);
    const d: string[] = [`${sig} { /* stringify ${key} */`];
    switch (t.kind) {
      case "f64":
        d.push(`  scr_jb_put_f64(b, v); /* NaN/Infinity -> null, -0 -> 0, like JS */`);
        break;
      case "bool":
        d.push(`  scr_jb_puts(b, v ? "true" : "false");`);
        break;
      case "string":
        d.push(`  scr_jb_put_json_str(b, v);`);
        break;
      case "date":
        d.push(`  scr_jb_put_date(b, v); /* toJSON: "iso" or null */`);
        break;
      case "record": {
        const shape = E.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`emitter bug: jsonStringify of unknown shape ${t.shapeId}`);
        // VIEW GRANT: a view is the OBJECT, so the object writes itself (its undeclared keys, its class's toJSON).
        if (!shape.tuple && shape.view === true) {
          d.push(`  if (v->${VIEW_MEMBER}) { ScrDyn *vo = scr_rec_view_get(v->${VIEW_MEMBER}); scr_jb_put_dyn(b, vo); scr_dyn_release(vo); return; }`);
        }
        // CYCLE-CAPABLE shapes (recursive record types — the collector-
        // fixpoint set) bracket the walk with the circular-detection
        // stack: a value already being serialized above throws V8's exact
        // circular-structure TypeError (scr_jb_enter). Edge labels stamp
        // only before members whose walk can re-enter (cycle-capable
        // types); acyclic shapes pay nothing.
        const cyclic = E.traceAdapterC(t) !== null;
        const edgeable = (ft: IrType): boolean => cyclic && E.traceAdapterC(ft) !== null;
        // A record whose keys a reshape ordered writes its dyn form, which replays that order.
        if (replaysKeyOrder(shape)) {
          d.push(`  if (scr_map_has_order_marks(v->${OVERFLOW_MEMBER})) { ScrDyn *sc_od = ${E.toDynHelper(t)}(v); scr_jb_put_dyn(b, sc_od); scr_dyn_release(sc_od); return; }`);
        }
        if (cyclic) d.push(`  if (!scr_jb_enter(b, v, ${shape.tuple ? "true" : "false"})) return; /* circular: pending TypeError */`);
        // A tuple serializes as a JSON ARRAY in index order — JS-exact
        // (JSON.stringify(["a", 1]) is `["a",1]`). Every position is
        // required, so labels/commas are static like all-required records.
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          d.push(`  scr_jb_putc(b, '[');`);
          byIndex.forEach((f, i) => {
            if (i > 0) d.push(`  scr_jb_putc(b, ',');`);
            if (edgeable(f.type)) d.push(`  scr_jb_edge_idx(b, ${i});`);
            // A position holding the undefined arm is an array slot, not a
            // droppable key: JSON.stringify([1, undefined]) is `[1,null]`.
            const utag = E.undefinedArmTag(f.type);
            if (utag >= 0) d.push(`  if (${uc.tag(f.type, `v->${mangleField(f.name)}`)} == ${utag}) scr_jb_puts(b, "null"); else`);
            d.push(`  ${E.jsonWriteHelper(f.type)}(b, v->${mangleField(f.name)});`);
          });
          d.push(`  scr_jb_putc(b, ']');`);
          if (cyclic) d.push(`  scr_jb_leave(b);`);
          break;
        }
        // Fields serialize in DECLARED order — JS insertion order, exactly
        // Node for objects constructed in declaration order (SEMANTICS.md
        // 36 documents the divergence when they are not) — never the
        // canonical (sorted) struct order. declaredOrder may omit internal
        // '%'-fields (Dirent's %dtype): those are hidden from JSON exactly
        // like every other key-order surface. Shapes interned WITHOUT an
        // order (the CJS export-table literal, accessor-narrowed JS
        // shapes) keep the canonical order — their construction paths
        // document the divergence.
        // A SYMBOL-keyed member is not a string key: JSON.stringify skips it.
        const order = (shape.declaredOrder ?? shape.fields.map((f) => f.name)).filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@")));
        const inOrder = new Set(order);
        if (shape.fields.some((f) => !inOrder.has(f.name) && !f.name.startsWith("%") && !(f.name.startsWith("__@") && !f.name.startsWith("__@ord@")))) {
          throw new Error(`emitter bug: declaredOrder of shape ${t.shapeId} omits a non-internal field`);
        }
        const byName = new Map(shape.fields.map((f) => [f.name, f]));
        const emitFields = order.map((n) => byName.get(n)).filter((f) => f !== undefined);
        // Optional-flavored fields (undefined-armed unions) DROP from the
        // output while they hold the undefined arm — exactly Node — so as
        // soon as one exists, comma placement turns dynamic (a `first`
        // flag); all-required shapes keep the static prefix labels. An
        // overflow portion forces the dynamic path too (entry count is
        // runtime state).
        // An ARMED shape is droppable by construction: any member can turn
        // out not to have been the source object's own key.
        // A NUMBER field may hold the NaN-marked undefined (scr_runtime.h), which
        // JSON drops like any undefined-valued own property: such a field makes
        // the shape droppable.
        // A DYN field (program-authored `any` member) drops when it holds
        // undefined or a function: scr_dyn_json_dropped, the object-member rule.
        const droppable =
          emitFields.some((f) => E.undefinedArmTag(f.type) >= 0 || f.type.kind === "f64" || f.type.kind === "dyn") ||
          !!shape.indexValue ||
          shape.ownmask === true ||
          shape.keyList === true;
        d.push(`  scr_jb_putc(b, '{');`);
        // One field list per key order. A shape every construction agrees on has one (its declaredOrder): the code below is
        // then the code it always was. A shape with several (IrRecordShape.keyOrders) switches on the instance's order index
        // and writes the fields in that order.
        const orderedFieldLists: (typeof emitFields)[] = shape.keyOrders
          ? shape.keyOrders.map((o) => o.filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@"))).map((n) => byName.get(n)).filter((f) => f !== undefined))
          : [emitFields];
        const fieldCode = (fields: typeof emitFields, out: string[], ind: string, listed = false): void => {
          if (!droppable) {
            fields.forEach((f, i) => {
              const label = cStringLiteral(Buffer.from(`${i > 0 ? "," : ""}"${f.name}":`, "utf8"));
              out.push(`${ind}scr_jb_puts(b, ${label});`);
              if (edgeable(f.type)) out.push(`${ind}scr_jb_edge_prop(b, ${cStringLiteral(Buffer.from(f.name, "utf8"))});`);
              // Refcounted fields are BORROWED straight off the struct (the
              // record itself is borrowed for the whole call).
              out.push(`${ind}${E.jsonWriteHelper(f.type)}(b, v->${mangleField(f.name)});`);
            });
            return;
          }
          for (const f of fields) {
            const label = cStringLiteral(Buffer.from(`"${f.name}":`, "utf8"));
            const utag = E.undefinedArmTag(f.type);
            // The own-key question, one spelling: an undefined-valued
            // field drops like Node, and on a shape a crossing wrote, so
            // does a member the source object only INHERITED.
            let cond = ownPresentCondC(shape, f.name, "v", utag, f.type, true);
            if (f.type.kind === "dyn") {
              const notDropped = `!scr_dyn_json_dropped(v->${mangleField(f.name)})`;
              cond = cond === null ? notDropped : `(${cond}) && ${notDropped}`;
            }
            if (f.type.kind === "f64") {
              const notMarker = `!scr_num_is_undef(v->${mangleField(f.name)})`;
              cond = cond === null ? notMarker : `(${cond}) && ${notMarker}`;
            }
            // A shape with a key list: a key that is IN the order record is written where the record puts it, not here.
            if (shape.keyList && !listed && !isIntegerKeyName(f.name)) {
              const skip = `!scr_ord_has_i(v->${KEYLIST_MEMBER}, ${shape.fields.findIndex((x) => x.name === f.name)})`;
              cond = cond === null ? skip : `(${cond}) && ${skip}`;
            }
            const pad = cond !== null ? ind + "  " : ind;
            if (cond !== null) {
              out.push(`${ind}if (${cond}) { /* not an own key of the value: dropped, like Node */`);
            }
            out.push(`${pad}if (!first) scr_jb_putc(b, ',');`);
            out.push(`${pad}first = false;`);
            out.push(`${pad}scr_jb_puts(b, ${label});`);
            if (edgeable(f.type)) out.push(`${pad}scr_jb_edge_prop(b, ${cStringLiteral(Buffer.from(f.name, "utf8"))});`);
            out.push(`${pad}${E.jsonWriteHelper(f.type)}(b, v->${mangleField(f.name)});`);
            if (cond !== null) out.push(`${ind}}`);
          }
        };
        const putStatic = (noList: boolean): void => {
          if (!shape.keyOrders) {
            fieldCode(emitFields, d, "  ", noList);
          } else {
            d.push(`  switch (v->${KEYIX_MEMBER}) {`);
            orderedFieldLists.forEach((fl, i) => {
              d.push(`  ${i === orderedFieldLists.length - 1 ? "default" : `case ${i}`}: {`);
              fieldCode(fl, d, "    ", noList);
              d.push(`    break;`, `  }`);
            });
            d.push(`  }`);
          }
        };
        const putFields = (): void => {
          // No key written late (the usual instance): the construction-order code alone.
          if (shape.keyList) {
            d.push(`  if (v->${KEYLIST_MEMBER}[0] == 0) {`);
            putStatic(true);
            d.push(`  } else {`);
          }
          putStatic(false);
          // ...then the keys written after construction, in the order they were first written.
          if (shape.keyList) {
            d.push(`  for (size_t sc_li = 1; sc_li <= v->${KEYLIST_MEMBER}[0]; sc_li++) {`);
            d.push(`    switch (v->${KEYLIST_MEMBER}[sc_li]) {`);
            for (const f of emitFields.filter((x) => !isIntegerKeyName(x.name))) {
              d.push(`    case ${shape.fields.findIndex((x) => x.name === f.name)}: {`);
              fieldCode([f], d, "      ", true);
              d.push(`      break;`, `    }`);
            }
            d.push(`    default: break;`, `    }`, `  }`);
            d.push(`  }`);
          }
        };
        if (!droppable) {
          putFields();
        } else {
          d.push(`  bool first = true;`);
          putFields();
          // Overflow entries follow the declared fields, themselves in JS
          // OWN-KEY order — integer-like keys ascending first, then the
          // rest in insertion order (scr_map_keys_js_order, the same
          // enumeration Object.keys answers; number-keyed signatures make
          // integer-like overflow keys ordinary). SEMANTICS.md documents
          // the declared-canonical-then-overflow divergence from JS's one
          // interleaved key order. Keys escape like any JSON string;
          // undefined-valued entries drop, exactly the optional-field rule.
          if (shape.indexValue) {
            const iv = shape.indexValue;
            const m = `v->${OVERFLOW_MEMBER}`;
            d.push(`  {`);
            d.push(`    ScrArr *ks = scr_map_keys_js_order(${m});`);
            d.push(`    for (size_t i = 0; i < ks->len; i++) {`);
            d.push(`      ScrStr *k = (ScrStr *)scr_arr_get_ref(ks, (double)i);`);
            if (iv.kind === "f64" || iv.kind === "bool") {
              d.push(`      ${cDecl(iv, "e")} = 0;`);
              d.push(`      scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(${m}, k, &e);`);
            } else {
              d.push(`      ${cDecl(iv, "e")} = (${cType(iv).trim()})scr_map_get_str_ref(${m}, k);`);
            }
            const skipUndef =
              iv.kind === "dyn"
                ? `e->kind == SCR_DYN_UNDEF`
                : E.undefinedArmTag(iv) >= 0
                  ? `${uc.tag(iv, `e`)} == ${E.undefinedArmTag(iv)}`
                  : null;
            if (skipUndef) {
              d.push(`      if (${skipUndef}) { /* undefined-valued entry: dropped, like Node */`);
              d.push(`        ${releaseCallC(iv, "e")};`);
              d.push(`        scr_str_release(k);`);
              d.push(`        continue;`);
              d.push(`      }`);
            }
            d.push(`      if (!first) scr_jb_putc(b, ',');`);
            d.push(`      first = false;`);
            d.push(`      scr_jb_put_json_str(b, k);`);
            d.push(`      scr_jb_putc(b, ':');`);
            if (edgeable(iv)) d.push(`      scr_jb_edge_key(b, k);`);
            d.push(`      ${E.jsonWriteHelper(iv)}(b, e);`);
            d.push(`      scr_str_release(k);`);
            if (isRefCounted(iv)) d.push(`      ${releaseCallC(iv, "e")};`);
            d.push(`    }`);
            d.push(`    scr_arr_release(ks);`);
            d.push(`  }`);
          }
        }
        d.push(`  scr_jb_putc(b, '}');`);
        if (cyclic) d.push(`  scr_jb_leave(b);`);
        break;
      }
      case "dyn":
        // Overflow values under an `unknown` index signature: the checked-dynamic tree
        // serializes itself (runtime walker) — object members holding
        // undefined drop, array slots holding undefined print null,
        // exactly Node. Bare JSON.stringify of dyn stays frontend-fenced;
        // this writer is reachable only through overflow entries.
        d.push(`  scr_jb_put_dyn(b, v);`);
        break;
      case "array": {
        const elem = t.elem;
        const w = E.jsonWriteHelper(elem);
        // A cycle-capable array (elements can point back at it) joins the
        // circular-detection stack exactly like a cycle-capable record.
        const cyclic = E.traceAdapterC(t) !== null;
        if (cyclic) d.push(`  if (!scr_jb_enter(b, v, true)) return; /* circular: pending TypeError */`);
        d.push(`  scr_jb_putc(b, '[');`);
        d.push(`  for (size_t i = 0; i < v->len; i++) {`);
        d.push(`    if (i > 0) scr_jb_putc(b, ',');`);
        if (cyclic) d.push(`    scr_jb_edge_idx(b, i);`);
        // A HOLE serializes as null (Node: JSON.stringify([,1]) is "[null,1]").
        if (elem.kind !== "bool") d.push(`    if (scr_arr_slot_is_hole(v, i)) { scr_jb_puts(b, "null"); continue; }`);
        if (elem.kind === "f64") {
          d.push(`    ${w}(b, scr_arr_get_f64(v, (double)i));`);
        } else if (elem.kind === "bool") {
          d.push(`    ${w}(b, scr_arr_get_bool(v, (double)i));`);
        } else {
          // _get_ref returns +1; release after writing.
          d.push(`    ${cDecl(elem, "e")} = (${cType(elem).trim()})scr_arr_get_ref(v, (double)i);`);
          d.push(`    ${w}(b, e);`);
          d.push(`    ${releaseCallC(elem, "e")};`);
        }
        d.push(`  }`);
        d.push(`  scr_jb_putc(b, ']');`);
        if (cyclic) d.push(`  scr_jb_leave(b);`);
        break;
      }
      case "union": {
        const def = E.unionsById.get(t.unionId);
        if (!def) throw new Error(`emitter bug: jsonStringify of unknown union ${t.unionId}`);
        d.push(`  switch (${uc.tag(t.unionId, `v`)}) {`);
        def.arms.forEach((arm, i) => {
          if (arm.kind === "nullT") {
            // Payload-less arm: JSON.stringify(null) is the text `null`,
            // exactly like Node.
            d.push(`  case ${i}: scr_jb_puts(b, "null"); break;`);
            return;
          }
          if (arm.kind === "undefinedT") {
            // Reachable only as a record FIELD's serializer (bare
            // undefined-armed unions are fenced from stringify), and the
            // record writer drops the field while it holds this tag before
            // calling — so the tag can never arrive here.
            d.push(`  case ${i}: /* undefined arm: the field dropped at the record level */`);
            d.push(`    ${E.stringifyUndefAbortC()};`);
            return;
          }
          const w = E.jsonWriteHelper(arm);
          if (arm.kind === "f64") {
            d.push(`  case ${i}: ${w}(b, ${uc.getF64(t.unionId, `v`)}); break;`);
          } else if (arm.kind === "bool") {
            d.push(`  case ${i}: ${w}(b, ${uc.getBool(t.unionId, `v`)}); break;`);
          } else {
            // Payload is BORROWED out of the box for the write.
            d.push(`  case ${i}: ${w}(b, (${cType(arm).trim()})${uc.peek(t.unionId, `v`)}); break;`);
          }
        });
        d.push(`  default: ${E.badTagAbortC()};`);
        d.push(`  }`);
        break;
      }
      default:
        throw new Error(`emitter bug: jsonStringify of non-JSON type ${t.kind}`);
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The emitted match predicate for one dynCheck target type:
   * `static bool sc_dm_<n>(const ScrDyn *d)` — does this dyn fit T?
   * Never throws, builds nothing; union builders use it to try arms in
   * canonical order (first FULL match wins). Records are width-tolerant
   * here too: extra keys are ignored, only declared fields are examined. */
  export function dynMatchHelper(E: CEmitter, t: IrType): string {
    const key = typeKey(t);
    const existing = E.dynMatchers.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_dm", key, E.dynMatchers.size);
    E.dynMatchers.set(key, name);
    const sig = `${E.link}bool ${name}(const ScrDyn *d)`;
    E.walkerProtos.push(`${sig}; /* matches ${key} */`);
    const d: string[] = [`${sig} { /* matches ${key} */`];
    switch (t.kind) {
      case "f64":
        d.push(`  return d->kind == SCR_DYN_NUM;`);
        break;
      case "string":
        // A TextEncoder/TextDecoder box is a string slot's value too (the
        // codec is represented by its immortal string): see scr_dyn_str_like.
        d.push(`  return d->kind == SCR_DYN_STR || scr_dyn_is_textcodec(d);`);
        break;
      case "bool":
        d.push(`  return d->kind == SCR_DYN_BOOL;`);
        break;
      case "nullT":
        // JSON null matches exactly the nullT arm (reachable only as a
        // union-arm matcher — bare null is not a valid dynCheck target).
        d.push(`  return d->kind == SCR_DYN_NULL;`);
        break;
      case "opaque":
        // The Blob arm (the one opaque a matcher is asked for).
        d.push(`  return scr_dyn_is_blob(d);`);
        break;
      case "undefinedT":
        // JSON text never parses to undefined, but the checked-dynamic tree can HOLD it now
        // (overflow reads/conversions under `unknown` index signatures):
        // the undefined dyn value matches exactly the undefined arm.
        d.push(`  return d->kind == SCR_DYN_UNDEF;`);
        break;
      case "dyn":
        // An `unknown` target: every dyn value fits, undefined included.
        d.push(`  (void)d;`);
        d.push(`  return true;`);
        break;
      case "bigint":
        // A KIND test, and a sound one for the reason the bytes arm
        // below spells out: bigint is its OWN kind, so no other value
        // can wear its tag. Riding SCR_DYN_NUM with a flag — the cheap
        // alternative — would have let a plain 5 match a `bigint` arm of
        // `bigint | number`, and the union would then have carried a
        // double under a bigint tag.
        d.push(`  return d->kind == SCR_DYN_BIG;`);
        break;
      case "bytes": {
        // A KIND test, and it is a sound one again only because the two
        // admitted element kinds are two kinds. While `bytes<buf>` was
        // going to ride SCR_DYN_BYTES with an element tag, this line was
        // the sharpest hazard in the whole change: an `ArrayBuffer` arm
        // would have matched a `Uint8Array` value, the union would have
        // taken the ArrayBuffer tag, and every later read of it would
        // have been confidently wrong. Distinct kinds make the obvious
        // test the correct one.
        const bk = DYN_BYTES_KINDS.get(t.elem);
        if (!bk) throw new Error(`emitter bug: dynMatch of bytes<${t.elem}>`);
        // The element test: SCR_DYN_BYTES carries every view kind, so the
        // kind alone would let an Int8Array box match a Uint8Array arm.
        d.push(
          t.elem === "buf"
            ? `  return d->kind == ${bk.kind};`
            : `  return scr_dyn_bytes_is(d, SCR_BYTES_${t.elem.toUpperCase()});`,
        );
        break;
      }
      case "record": {
        const shape = E.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`emitter bug: dynCheck of unknown shape ${t.shapeId}`);
        // A tuple matches a JSON ARRAY of EXACTLY its arity whose elements
        // match positionally (arity is part of the type — width tolerance
        // is an object-key concept and does not apply).
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          d.push(`  if (d->kind != SCR_DYN_ARR || d->v.arr.len != ${byIndex.length}) return false;`);
          byIndex.forEach((f, i) => {
            d.push(`  if (!${E.dynMatchHelper(f.type)}(d->v.arr.items[${i}])) return false;`);
          });
          d.push(`  return true;`);
          break;
        }
        d.push(`  if (d->kind != SCR_DYN_OBJ) return false;`);
        // dyn ('unknown') fields match ANY value, present or missing (a
        // missing key builds the undefined dyn value) — no test to emit.
        if (shape.fields.some((f) => f.type.kind !== "dyn")) d.push(`  const ScrDyn *m;`);
        const matchInternal = new Set(internalSlotFields(shape));
        for (const f of shape.fields) {
          if (f.type.kind === "dyn") continue;
          const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
          const keyLen = Buffer.byteLength(f.name, "utf8");
          // An INTERNAL SLOT is not a key, so the predicate asks the slot
          // table — the same question the builder asks, so the two cannot
          // disagree about which values are of this shape.
          if (matchInternal.has(f.name)) {
            // ...under its STORAGE key, which is the Node symbol
            // description when the shape names one (slotStorageKey).
            const sk = slotStorageKey(shape, f.name);
            const slotLit = cStringLiteral(Buffer.from(sk, "utf8"));
            const slotLen = Buffer.byteLength(sk, "utf8");
            d.push(`  m = scr_dyn_obj_slot_get(d, ${slotLit}, ${slotLen}); /* internal slot */`);
            d.push(`  if (!m || !${E.dynMatchHelper(f.type)}(m)) return false;`);
            continue;
          }
          // JS's [[Get]] minus accessors: own data, else the prototype
          // chain. An own-only read made every INHERITED member invisible
          // to the predicate, so a class instance never matched a record
          // arm that named one of its methods — the shape protobufjs's
          // Long has, and the shape every JS class has.
          d.push(`  m = scr_dyn_obj_data_get(d, ${keyLit}, ${keyLen});`);
          if (E.undefinedArmTag(f.type) >= 0) {
            // Optional-flavored field: a MISSING key is the undefined arm
            // (a match); a PRESENT key must fit the union as usual.
            d.push(`  if (m && !${E.dynMatchHelper(f.type)}(m)) return false;`);
          } else {
            d.push(`  if (!m || !${E.dynMatchHelper(f.type)}(m)) return false;`);
          }
        }
        // Index-signature shapes: UNDECLARED keys must fit the overflow
        // value type (the builder CAPTURES them — width tolerance became
        // width capture). A dyn value type accepts anything; concrete
        // types check every extra entry.
        if (shape.indexValue && shape.indexValue.kind !== "dyn") {
          const skip = shape.fields
            .map((f) => {
              const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
              const keyLen = Buffer.byteLength(f.name, "utf8");
              return `(e->key_len == ${keyLen} && memcmp(e->key, ${keyLit}, ${keyLen}) == 0)`;
            })
            .join(" || ");
          d.push(`  for (size_t i = 0; i < d->v.obj.len; i++) {`);
          d.push(`    const ScrDynEntry *e = &d->v.obj.entries[i];`);
          if (shape.fields.length > 0) d.push(`    if (${skip}) continue;`);
          d.push(`    if (!${E.dynMatchHelper(shape.indexValue)}(e->value)) return false;`);
          d.push(`  }`);
        }
        d.push(`  return true;`);
        break;
      }
      case "array": {
        const m = E.dynMatchHelper(t.elem);
        d.push(`  if (d->kind != SCR_DYN_ARR) return false;`);
        d.push(`  for (size_t i = 0; i < d->v.arr.len; i++) {`);
        d.push(`    if (!${m}(d->v.arr.items[i])) return false;`);
        d.push(`  }`);
        d.push(`  return true;`);
        break;
      }
      case "union": {
        const def = E.unionsById.get(t.unionId);
        if (!def) throw new Error(`emitter bug: dynCheck of unknown union ${t.unionId}`);
        // The undefined arm participates: parsed JSON never contains
        // undefined (a MISSING record key was the arm's only source), but
        // the checked-dynamic tree can hold the undefined value now — overflow entries
        // under `unknown` index signatures — and it matches exactly the
        // undefined arm.
        // An arm no dyn value can be (dynNeverArm) has nothing to match.
        const arms = def.arms.filter((a) => !dynNeverArm(a)).sort((a, b) => Number(isBlobArm(a)) - Number(isBlobArm(b))).map((a) => `${E.dynMatchHelper(a)}(d)`);
        d.push(arms.length === 0 ? `  return false;` : `  return ${arms.join(" || ")};`);
        break;
      }
      case "func": {
        // The FUNCTION leaf (a callable record field — the protobuf
        // Long's `toNumber`, a codec's `Reader`). The checked-dynamic
        // tree's function box carries the interned typeKey of the type it
        // was boxed FROM, so "is this dyn a T?" has an exact answer and
        // this asks for exactly that: the identical signature.
        //
        // dynCheckHelper's func builder is more permissive — it will also
        // wrap a DIFFERENT signature in the per-target adapter — and the
        // narrower rule here is deliberate, in both directions that
        // matter:
        //   * match still implies the builder succeeds (the builder's
        //     first branch IS this strcmp), which is the invariant the
        //     union builder relies on: "the matched arm's builder can no
        //     longer fail".
        //   * discrimination stays honest. Matching on callable-KIND
        //     alone would make every function fit every function arm, so
        //     `{a: () => number} | {a: () => string}` would take arm 0 for
        //     a string-returning value and only throw later, inside the
        //     adapter, with the union already wearing the wrong tag. The
        //     signature test picks the arm the value actually is.
        const sigLit = cStringLiteral(Buffer.from(key, "utf8"));
        d.push(`  if (d->kind != SCR_DYN_FUNC) return false;`);
        d.push(`  return strcmp(scr_dyn_fn_sig(d), ${sigLit}) == 0;`);
        break;
      }
      case "map":
      case "set": {
        // The MAP box's matcher, and it is the FUNC arm's argument
        // verbatim: a kind test alone is NOT sound here, because ScrMap
        // names no IR type. `Map<string, number>` and `Set<string>` are
        // the SAME scr_map_new call — SCR_MAP_KEY_STR, SCR_MAP_VAL_F64,
        // all three RC hooks NULL — so a kind-only match would give a
        // union the wrong tag for two values JS does not even give the
        // same methods. The box carries the interned typeKey precisely so
        // this line can be an exact test.
        const tkeyLit = cStringLiteral(Buffer.from(key, "utf8"));
        d.push(`  if (d->kind != SCR_DYN_MAP) return false;`);
        d.push(`  return strcmp(d->v.map.tkey, ${tkeyLit}) == 0;`);
        break;
      }
      case "object": {
        // "Is this dyn an instance of C?" — the SAME preorder-interval
        // test `x instanceof C` compiles to, asked of the box's instance
        // rather than of a static pointer. A hierarchy class reads the
        // instance's OWN vtable inside the runtime helper, so a box made
        // from a base-typed slot still matches the derived arm; a
        // standalone class has no subclasses and matches only itself.
        //
        // %Error keeps the checked-dynamic tree's ERROR ENCODING, so it
        // gets its own arm rather than an interval: scr_dyn_is_error_encoding,
        // which is EXACTLY the test dynCheckHelper's %Error branch performs.
        // Match and check ask the same question, so no union arm can be
        // matched here and then fail to build below — the property the
        // union builder relies on.
        // Before the nested %Error leaf was admitted this line threw
        // "dynMatch of unknown class %Error", because classMeta has no
        // entry for it; a leaf admitted by the predicate and unemittable
        // here would have traded a fence for an emitter crash.
        //
        // The test used to be spelled INLINE, as a lookup of the reserved
        // key "%error" — here, in the dynCheck branch below, and twice
        // more in the LLVM lane. Four copies of a question whose answer
        // was wrong in both directions (a user's own "%error" key passed
        // it; the marker it looked for was an own ENUMERABLE property of
        // every error the program could enumerate) is why it is now one
        // runtime call that the C and LLVM lanes both emit.
        // The ROOT matches on the marker alone — any error encoding is an
        // Error, including an alien object rebuilt through the cache. A
        // SUBCLASS adds the identity cache's interval test, the same
        // question `x instanceof TypeError` asks: scr_dyn_err_instanceof
        // reads the cached error's own vtable, so a user subclass of
        // TypeError matches the TypeError arm and an alien error-shaped
        // object matches neither. Match and check ask the same question
        // here too — the branch below emits the identical call.
        {
          const errKind = dynErrorClassKind(t.className);
          if (errKind !== null) {
            d.push(
              errKind === 0
                ? `  return scr_dyn_is_error_value(d);`
                : `  return scr_dyn_err_instanceof(d, ${errKind});`,
            );
            break;
          }
        }
        const meta = E.classMeta.get(t.className);
        if (!meta) throw new Error(`emitter bug: dynMatch of unknown class ${t.className}`);
        // The descriptor is interned here as well as at the to-dyn site:
        // a program may narrow to a class it never widens FROM (an arm
        // matched out of a union it received), and the accounting stays
        // per class either way.
        E.dynClassDesc(t.className);
        d.push(`  return scr_dyn_objinst_is(d, ${meta.pre}, ${meta.post});`);
        break;
      }
      case "classval": {
        // A declared CLASS VALUE: the function box's descriptor names the class, and only the candidates
        // `classvalCandidates` lists (the class and its same-ABI descendants) are values of this type.
        for (const cn of classvalCandidates(t.className, E.classMeta, E.fnByName)) E.classObjSym(cn);
        E.dynClassDesc(t.className);
        const pres = classvalCandidates(t.className, E.classMeta, E.fnByName).map((cn) => `p == ${E.classMeta.get(cn)!.pre}`);
        d.push(`  { size_t p = scr_dyn_classval_pre(d); return ${pres.length > 0 ? pres.join(" || ") : "false"}; }`);
        break;
      }
      default: {
        // A runtime HANDLE leaf (Symbol, Date, ...): the tag test.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          d.push(`  return scr_dyn_handle_is(d, ${h.tag});`);
          break;
        }
        throw new Error(`emitter bug: dynMatch of non-JSON type ${t.kind}`);
      }
    }
    d.push(`}`, ``);
    // SCRIPTC_KINDGATE_MATCH does NOT live here any more, and where it went
    // is the whole point. Before `block/matcherbuild` merged the matcher
    // into the builder, widening arm selection meant widening THIS function
    // and widening the builder meant editing a different one, so the two
    // halves of the trade were two edits in two places. On the merged shape
    // the arm decision is dynWalkerBody's SOFT body, so the control is one
    // boolean there (`soft ? E.kindgateMatch : E.kindgateWide`) and this
    // generator is left exactly as it was. Only 3 matchers survive on the C
    // lane at all -- the may-hold-a-function member decision, where the raw
    // read and the bound value genuinely differ -- and widening those is not
    // what "widen the matcher" means.
    E.walkerDefs.push(...d);
    return name;
  }

/** The emitted keyed read on a dyn value:
   * `static ScrDyn *sc_dyn_key_get(ScrDyn *d, ScrStr *k, bool opt)` —
   * OBJ answers the member (+1) or the undefined singleton (own-property
   * answer); ARR answers `length` and canonical in-range indices, STR
   * answers `length` (UTF-16-exact via scr_str_utf16_len), both
   * undefined otherwise; NUM/BOOL/BYTES answer undefined. undefined/null
   * receivers THROW the catchable Node-shaped TypeError, or answer the
   * undefined singleton when `opt` is set (a `?.` step). Borrows d and k;
   * the result is +1. Interned once (the memo key can never collide with
   * a typeKey — no IR type spells "%"). */
  /** The emitted STRING-LITERAL DISCRIMINANT predicate for one union
   * arm: `static bool sc_dlit_<n>(const ScrDyn *d)` — does this dyn hold
   * exactly the strings the arm pins? Never throws, builds nothing, and
   * reads the SAME [[Get]]-minus-accessors walk the match predicate uses,
   * so an inherited discriminant answers here too.
   *
   * Interned by the (field, value) pairs rather than by a typeKey: the
   * constraint belongs to a union ARM, not to a type, and two unions
   * pinning `operation` to `set` share one predicate. The memo lives in
   * dynBuilders behind a '%'-prefixed key, which no typeKey can spell
   * (dynDestrCheckHelper below is the precedent). */
  export function dynLitHelper(E: CEmitter, lits: Record<string, string[]>): string {
    const names = Object.keys(lits).sort();
    const pairs = names.map((n) => [n, lits[n]]);
    const memoKey = `%dlit:${JSON.stringify(pairs)}`;
    const existing = E.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = E.namer.name("sc_dlit", memoKey, E.dynBuilders.size);
    E.dynBuilders.set(memoKey, name);
    const sig = `${E.link}bool ${name}(const ScrDyn *d)`;
    // The pairs ride into a C BLOCK comment, so a literal spelling `*/`
    // would end it early and the rest of the predicate would be code no
    // one wrote. Neutralised here rather than trusted not to happen.
    const note = JSON.stringify(pairs).split("*/").join("*\\/");
    E.walkerProtos.push(`${sig}; /* pins ${note} */`);
    const d: string[] = [`${sig} { /* pins ${note} */`];
    d.push(`  const ScrDyn *m;`);
    d.push(`  if (d->kind != SCR_DYN_OBJ) return false;`);
    for (const n of names) {
      const vs = lits[n];
      if (vs === undefined || vs.length === 0) continue;
      const keyLit = cStringLiteral(Buffer.from(n, "utf8"));
      const keyLen = Buffer.byteLength(n, "utf8");
      d.push(`  m = scr_dyn_obj_data_get(d, ${keyLit}, ${keyLen});`);
      d.push(`  if (!m || m->kind != SCR_DYN_STR) return false;`);
      // SET membership: the arm's own values, any one of which is a hit.
      // Several schema keys share one IR shape, so a single value would
      // have to be dropped where a set still separates.
      const tests = vs.map((v) => {
        const valLit = cStringLiteral(Buffer.from(v, "utf8"));
        const valLen = Buffer.byteLength(v, "utf8");
        return `(m->v.str->len == ${valLen} && memcmp(m->v.str->data, ${valLit}, ${valLen}) == 0)`;
      });
      d.push(`  if (!(${tests.join(` || `)})) return false;`);
    }
    d.push(`  return true;`);
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

  /** RequireObjectCoercible with V8's destructuring TypeError (the
   * dynDestrCheck node): nullish throws "Cannot destructure 'SPELL' as it
   * is undefined." (or "…null."), the property form "Cannot destructure
   * property 'PROP' of 'SPELL' …" when firstProp is non-NULL — V8's exact
   * strings, source spelling included. Non-nullish values pass silently. */
  export function dynDestrCheckHelper(E: CEmitter): string {
    const memoKey = "%dynDestrCheck";
    const existing = E.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_destr_check";
    E.dynBuilders.set(memoKey, name);
    const sig = `${E.link}void ${name}(const ScrDyn *d, const char *spell, const char *firstProp)`;
    E.walkerProtos.push(`${sig}; /* destructuring RequireObjectCoercible */`);
    E.walkerDefs.push(
      `${sig} { /* destructuring RequireObjectCoercible */`,
      `  if (d->kind != SCR_DYN_UNDEF && d->kind != SCR_DYN_NULL) return;`,
      `  ScrJsonBuf b;`,
      `  scr_jb_init(&b);`,
      `  if (firstProp) {`,
      `    scr_jb_puts(&b, "Cannot destructure property '");`,
      `    scr_jb_puts(&b, firstProp);`,
      `    scr_jb_puts(&b, "' of '");`,
      `    scr_jb_puts(&b, spell);`,
      `    scr_jb_puts(&b, "' as it is ");`,
      `  } else {`,
      `    scr_jb_puts(&b, "Cannot destructure '");`,
      `    scr_jb_puts(&b, spell);`,
      `    scr_jb_puts(&b, "' as it is ");`,
      `  }`,
      `  scr_jb_puts(&b, d->kind == SCR_DYN_UNDEF ? "undefined." : "null.");`,
      `  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));`,
      `}`,
      ``,
    );
    return name;
  }

  /** GetIterator + first-N steps over a dyn value (the dynIterN node), as
   * array destructuring sees it: arrays step by index, strings by CODE
   * POINT (the string iterator — astral chars arrive unsplit), Buffers by
   * byte; everything else throws V8's exact not-iterable TypeError
   * ("undefined is not iterable …", "object null is not iterable …",
   * "number 1 is not iterable …", "boolean true …", "object …",
   * "function …" — each with the "(cannot read property
   * Symbol(Symbol.iterator))" tail). Returns a fresh +1 dyn array of
   * exactly n elements, undefined-padded past the end. */
  export function dynIterNHelper(E: CEmitter): string {
    const memoKey = "%dynIterN";
    const existing = E.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_iter_n";
    E.dynBuilders.set(memoKey, name);
    const sig = `${E.link}ScrDyn *${name}(const ScrDyn *d, size_t n)`;
    E.walkerProtos.push(`${sig}; /* destructuring GetIterator + N steps */`);
    E.walkerDefs.push(
      `${sig} { /* destructuring GetIterator + N steps */`,
      `  if (d->kind == SCR_DYN_JSVAL) {`,
      `    /* An engine array IS iterable — the not-iterable TypeError below`,
      `     * would be a wrong claim. Loud fence (lane dyn-routing-ops). */`,
      `    scr_dyn_isl_fence(d, "iteration");`,
      `    return NULL;`,
      `  }`,
      `  if (d->kind != SCR_DYN_ARR && d->kind != SCR_DYN_STR && d->kind != SCR_DYN_BYTES) {`,
      `    ScrJsonBuf b;`,
      `    scr_jb_init(&b);`,
      `    switch (d->kind) {`,
      `    case SCR_DYN_UNDEF: scr_jb_puts(&b, "undefined"); break;`,
      `    case SCR_DYN_NULL: scr_jb_puts(&b, "object null"); break;`,
      `    case SCR_DYN_BOOL: scr_jb_puts(&b, d->v.b ? "boolean true" : "boolean false"); break;`,
      `    case SCR_DYN_NUM: {`,
      `      scr_jb_puts(&b, "number ");`,
      `      ScrStr *s = scr_f64_to_scrstr(d->v.num);`,
      `      for (size_t i = 0; i < s->len; i++) scr_jb_putc(&b, s->data[i]);`,
      `      scr_str_release(s);`,
      `      break;`,
      `    }`,
      `    case SCR_DYN_FUNC: scr_jb_puts(&b, "function"); break;`,
      `    default: scr_jb_puts(&b, "object"); break;`,
      `    }`,
      `    scr_jb_puts(&b, " is not iterable (cannot read property Symbol(Symbol.iterator))");`,
      `    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));`,
      `    return NULL;`,
      `  }`,
      `  ScrDyn *out = scr_dyn_new_arr();`,
      `  for (size_t i = 0; i < n; i++) {`,
      `    ScrDyn *item = NULL;`,
      `    if (d->kind == SCR_DYN_ARR) {`,
      `      item = i < d->v.arr.len ? scr_dyn_retain(d->v.arr.items[i]) : scr_dyn_retain(scr_dyn_undefined());`,
      `    } else if (d->kind == SCR_DYN_BYTES) {`,
      `      item = i < d->v.bytes->len ? scr_dyn_new_num((double)d->v.bytes->data[i]) : scr_dyn_retain(scr_dyn_undefined());`,
      `    } else {`,
      `      /* String iteration: whole code POINTS (astral chars arrive`,
      `       * unsplit — the string iterator, not charAt). */`,
      `      double len = scr_str_utf16_len(d->v.str);`,
      `      double at = 0;`,
      `      for (size_t step = 0; step < i && at < len; step++) {`,
      `        ScrStr *cp = scr_str_cp_at(d->v.str, at);`,
      `        at += scr_str_utf16_len(cp);`,
      `        scr_str_release(cp);`,
      `      }`,
      `      if (at < len) {`,
      `        ScrStr *cp = scr_str_cp_at(d->v.str, at);`,
      `        item = scr_dyn_new_str(cp);`,
      `        scr_str_release(cp);`,
      `      } else {`,
      `        item = scr_dyn_retain(scr_dyn_undefined());`,
      `      }`,
      `    }`,
      `    scr_dyn_arr_push(out, item); /* push takes ownership */`,
      `  }`,
      `  return out;`,
      `}`,
      ``,
    );
    return name;
  }

  /** Does any boxable class of the program carry the run-time property table (CLASS_PROPS_FIELD)? Interns each such class's descriptor
   * (and, through it, its subclasses'): the runtime finds an instance's table through the registry, so a table-carrying class must be
   * in it even if nothing else ever boxed it as itself. */
  function propsClasses(E: CEmitter): boolean {
    let any = false;
    for (const [cname, meta] of E.classMeta) {
      if (propsTableRoot(meta)?.def.name !== cname) continue;
      E.dynClassDesc(cname);
      any = true;
    }
    return any;
  }

  /** The OBJINST arm of the emitted keyed read, as C lines: the %props tables, then the member table read through `memberFn`, then the
   * miss. One body for the general helper (memberFn = scr_dyn_objinst_member_get, any key) and the literal-key helper
   * (scr_dyn_objinst_member_get_lit), so the two cannot answer a member differently. */
  function objinstArmC(E: CEmitter, memberFn: string): string[] {
    const d: string[] = [];
    d.push(`  if (d->kind == SCR_DYN_OBJINST) {`);
    d.push(`    /* A class instance's DECLARED members are struct fields the`);
    d.push(`     * box has no table for. Falling through to the undefined tail`);
    d.push(`     * would be a SILENT wrong answer for a property Node reads`);
    d.push(`     * fine, so those stay the loud ladder, named by class.`);
    d.push(`     *`);
    d.push(`     * What the box CAN answer is the run-time-keyed properties`);
    d.push(`     * Object.defineProperty put in the instance's %props table,`);
    d.push(`     * and it must: that table is the receiver row of`);
    d.push(`     * defineProperty, its keys are exactly the ones that name no`);
    d.push(`     * declared member (cls.propsDefine refuses the collision), and`);
    d.push(`     * every other surface over it — \`in\`, util.inspect's frame,`);
    d.push(`     * the enumerable count — already reads it. [[Get]] was the one`);
    d.push(`     * that did not, so scr_cls_props_get shipped end to end with no`);
    d.push(`     * caller while \`c[k]\` refused a property the program had just`);
    d.push(`     * defined on c. */`);
    // The instance's run-time property table, in ONE runtime call (scr_dyn_objinst_props_table reads the class position the box already
    // carries and the offset its descriptor names), however many classes of the program carry such a table; a class with none answers
    // NULL, which scr_cls_props_get takes as "no such key". The arm is emitted only when some class carries the table, as before.
    // Which classes carry one, and why a base's offset serves the classes below it, is dynPropsOffsetC's.
    if (propsClasses(E)) {
      d.push(`    { ScrDyn *pv = scr_cls_props_get(scr_dyn_objinst_props_table(d), k); /* the %props table */`);
      // NULL means two different things -- "no such key" and "the getter threw" -- and only the pending exception tells them apart.
      // Reading the miss as a throw would swallow a real one into the fence's message; reading the throw as a miss would REPLACE it
      // with the fence, which is the louder-but-wrong answer.
      d.push(`      if (pv != NULL || scr_exc_pending()) return pv; }`);
    }
    // The class's own MEMBER TABLE, ahead of the fence: a declared field
    // reads its slot and a METHOD reads as a bound function box, minted
    // over the very dispatch `x.get()` takes. The two spellings are one
    // answer from one body -- the rule the intrinsic-method read below
    // keeps for the modeled prototypes.
    //
    // AFTER %props and BEFORE the fence. %props first because a run-time
    // defineProperty write is an OWN property and shadows nothing the
    // table can hold (cls.propsDefine refuses a collision with a declared
    // member, so the two key sets are disjoint and the order is a
    // statement of intent rather than a tie-break). The fence last
    // because it is now the answer for a class with NO table only -- the
    // shape that behaves exactly as it did.
    d.push(`    { ScrDyn *cm = ${memberFn}(d, k);`);
    d.push(`      if (cm != NULL || scr_exc_pending()) return cm; }`);
    d.push(`    /* The miss: an Object.prototype method, \`undefined\` for a class`);
    d.push(`     * whose member set is fully known, the loud ladder otherwise`);
    d.push(`     * (scr_dyn_objinst_miss). */`);
    d.push(`    return scr_dyn_objinst_miss(d, k);`);
    d.push(`  }`);
    return d;
  }

  /** The keyed read helper. `lit` selects the LITERAL-KEY twin, `sc_dyn_key_get_lit`: the same body with the class-instance member read
   * going through scr_dyn_objinst_member_get_lit (the emitters call it for a key that is an emitted string literal, an immortal
   * interned static). A twin and not a wrapper so that no kind of receiver pays an extra test or call for the split; a program with only
   * one kind of read keeps one copy (the unused static is not emitted by the C compiler). */
  export function dynKeyGetHelper(E: CEmitter, lit = false): string {
    const memoKey = lit ? "%dynKeyGetLit" : "%dynKeyGet";
    const existing = E.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = lit ? "sc_dyn_key_get_lit" : "sc_dyn_key_get";
    E.dynBuilders.set(memoKey, name);
    const sig = `${E.link}ScrDyn *${name}(ScrDyn *d, ScrStr *k, bool opt)`;
    E.walkerProtos.push(`${sig}; /* d[k] on dyn */`);
    // The view read is the cold side of every array read: say so where the call is compiled (the header's prototype stays attribute-free for the ABI scan).
    if (moduleUsesDynView(E.mod)) E.walkerProtos.push(`#if defined(__GNUC__) || defined(__clang__)\n__attribute__((cold)) ScrDyn *scr_dyn_view_key_get(ScrDyn *d, ScrStr *k);\n#endif`);
    const d: string[] = [`${sig} { /* d[k] on dyn */`];
    // The literal twin tests the class-instance arm FIRST: every arm answers one kind (the arms are disjoint), so the order is free, and
    // moving the arm to the front costs the other kinds nothing (their count of tests is unchanged: this one just stops being the tenth).
    if (lit) d.push(...objinstArmC(E, "scr_dyn_objinst_member_get_lit"));
    d.push(`  if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) {`);
    d.push(`    if (opt) return scr_dyn_retain(scr_dyn_undefined());`);
    d.push(`    const char *base = d->kind == SCR_DYN_UNDEF`);
    d.push(`      ? "Cannot read properties of undefined (reading '"`);
    d.push(`      : "Cannot read properties of null (reading '";`);
    d.push(`    ScrStr *head = scr_str_new(base, strlen(base));`);
    d.push(`    ScrStr *withKey = scr_str_concat(head, k);`);
    d.push(`    scr_str_release(head);`);
    d.push(`    ScrStr *tail = scr_str_new("')", 2);`);
    d.push(`    ScrStr *msg = scr_str_concat(withKey, tail);`);
    d.push(`    scr_str_release(withKey);`);
    d.push(`    scr_str_release(tail);`);
    d.push(`    scr_throw_error(SCR_ERR_TYPE, msg); /* takes ownership */`);
    d.push(`    return NULL;`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_PROXY) return scr_dyn_proxy_get(d, k); /* the get trap, or the target's answer */`);
    d.push(`  if (d->kind == SCR_DYN_OBJ) {`);
    d.push(`    /* JS's [[Get]], whole, in ONE runtime entry point: own`);
    d.push(`     * member, own ACCESSOR (its getter called with \`this\` = d),`);
    d.push(`     * then the same two up the PROTOTYPE CHAIN, then the`);
    d.push(`     * \`constructor\` fence. The LLVM backend calls the same`);
    d.push(`     * function, so the two lanes cannot answer differently.`);
    d.push(`     * Own-only consumers (Object.keys, hasOwn, JSON,`);
    d.push(`     * structuredClone) call scr_dyn_obj_get directly and are`);
    d.push(`     * unaffected — an accessor is not in the member table. */`);
    d.push(`    ScrDyn *m = scr_dyn_obj_key_get(d, k->data, k->len);`);
    d.push(`    if (m == NULL || m->kind != SCR_DYN_UNDEF) return m;`);
    d.push(`    /* The walk MISSED, so the question left is Object.prototype's,`);
    d.push(`     * which this runtime holds as C branches in scr_dyn_invoke.c`);
    d.push(`     * and not as a stored chain — the reason \`o[k]("hasOwnProperty")\``);
    d.push(`     * answered true while \`typeof o[k]\` answered undefined. */`);
    d.push(`    { ScrDyn *im = scr_dyn_intrinsic_method_get(d, k); if (im) { scr_dyn_release(m); return im; } }`);
    d.push(`    return m;`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_JSVAL) {`);
    d.push(`    /* Island-held: o[k] reads the REAL engine property (getters`);
    d.push(`     * included, throws bridged catchably) and the result wraps`);
    d.push(`     * back scalar-normalized — the routed keyed read that retired`);
    d.push(`     * the fence (and before it, the fence box's .length -> 0). */`);
    d.push(`    return scr_dyn_isl_key_get(d, k);`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_HANDLE) {`);
    d.push(`    /* Native handles: the tag's modeled properties (req.url,`);
    d.push(`     * res.statusCode, ...) answer boxed values through the`);
    d.push(`     * installed ops; the rest is the undefined singleton or the`);
    d.push(`     * loud not-supported ladder (scr_json.c). */`);
    // A modeled property answers here; a miss (the undefined singleton)
    // falls on to the intrinsic-method tail below, which answers a method
    // NAME the handle's dispatch implements (`typeof codec.encode`) with
    // a bound function where this arm used to settle for undefined. A
    // throw (NULL, pending) returns as before.
    d.push(`    ScrDyn *hv = scr_dyn_handle_key_get(d, k);`);
    d.push(`    if (hv == NULL || hv->kind != SCR_DYN_UNDEF) return hv;`);
    d.push(`    scr_dyn_release(hv);`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_ARRBUF) {`);
    d.push(`    /* ArrayBuffer: 'byteLength' answers, and 'length' and every`);
    d.push(`     * index answer UNDEFINED — Node's real answers, not a fence`);
    d.push(`     * standing in for one. This is the arm the typed-array`);
    d.push(`     * branch below would have gotten wrong in three ways at`);
    d.push(`     * once had the two shared a kind. */`);
    // byteLength / maxByteLength / resizable / detached answer here; every
    // other name is undefined, which falls on to the intrinsic-method tail
    // so a method NAME (slice, resize, ...) reads as a function.
    d.push(`    ScrDyn *ar = scr_dyn_arrbuf_key_get(d, k);`);
    d.push(`    if (ar == NULL || ar->kind != SCR_DYN_UNDEF) return ar;`);
    d.push(`    scr_dyn_release(ar);`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_BYTES) {`);
    // ONE runtime body for both lanes (scr_json.c): length, byteLength,
    // byteOffset, BYTES_PER_ELEMENT, `constructor` (the %Uint8Array%
    // singleton, which is what makes protobufjs's `new
    // this.buf.constructor(0)` build a typed array; a Buffer, a DataView
    // or a non-u8 element kind refuses by name there) and the canonical
    // index reads -- and, for a DataView, byteLength/byteOffset ONLY,
    // because `length` and the indices are undefined on one in Node. A
    // miss (NULL, nothing pending) falls to the intrinsic-method tail.
    d.push(`    ScrDyn *bk = scr_dyn_bytes_key_get(d, k);`);
    d.push(`    if (bk != NULL || scr_exc_pending()) return bk;`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_BIG) {`);
    d.push(`    /* A primitive with a real prototype: (5n).toString is a`);
    d.push(`     * function and (5n).nope is undefined, and the box carries`);
    d.push(`     * no table to tell those apart. Falling through to the`);
    d.push(`     * undefined tail would answer undefined for the methods`);
    d.push(`     * Node returns — the silent wrong answer the OBJINST arm`);
    d.push(`     * below refuses for the same reason. */`);
    d.push(`    scr_dyn_big_fence(d, "a property read");`);
    d.push(`    return NULL;`);
    d.push(`  }`);
    if (!lit) d.push(...objinstArmC(E, "scr_dyn_objinst_member_get"));
    d.push(`  if (d->kind == SCR_DYN_MAP) {`);
    d.push(`    /* A Map's entries are internal slots and its size/get/has/add`);
    d.push(`     * live on a prototype the box carries no table for. The`);
    d.push(`     * undefined tail would answer undefined for 'size' and for`);
    d.push(`     * every method Node returns — the OBJINST arm's silent wrong`);
    d.push(`     * answer, one kind over. scr_dyn_map_key_get answers 'size'`);
    d.push(`     * (every map), undefined for a non-member, and the loud`);
    d.push(`     * ladder, named Map or Set, for a method read as a value.`);
    d.push(`     *`);
    d.push(`     * Note this arm must come BEFORE any v.obj read: v.map`);
    d.push(`     * OVERLAYS v.obj in the payload union, so an unguarded`);
    d.push(`     * d->v.obj.len on a MAP box reads the ScrMap pointer as a`);
    d.push(`     * length. Every reader below is kind-guarded; this arm keeps`);
    d.push(`     * it that way by construction. */`);
    d.push(`    return scr_dyn_map_key_get(d, k);`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_FUNC) {`);
    d.push(`    /* own props (defineProperties writes), then name/length —`);
    d.push(`     * the function-instance members test/common copies. */`);
    d.push(`    ScrDyn *m = scr_dyn_fn_get(d, k->data, k->len);`);
    d.push(`    if (m) return m;`);
    d.push(`  }`);
    d.push(`  if (d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_STR) {`);
    if (moduleUsesDynView(E.mod)) {
    d.push(`    if (d->kind == SCR_DYN_ARR && SCR_VIEW_COLD(d->static_copy)) {`);
    d.push(`      /* A LIVE ARRAY VIEW (a boundary copy of a static number[] / boolean[] /`);
    d.push(`       * string[]): an index or \`length\` read answers from the origin, so a`);
    d.push(`       * mutation either side made is seen. Tested HERE, inside the array arm,`);
    d.push(`       * so no other kind of receiver pays for it. The LLVM lane emits the same arm. */`);
    d.push(`      ScrDyn *vr = scr_dyn_view_key_get(d, k);`);
    d.push(`      if (vr != NULL) return vr;`);
    d.push(`    }`);
    }
    d.push(`    if (k->len == 6 && memcmp(k->data, "length", 6) == 0) {`);
    d.push(`      return scr_dyn_new_num(d->kind == SCR_DYN_ARR ? (double)d->v.arr.len : scr_str_utf16_len(d->v.str));`);
    d.push(`    }`);
    d.push(`    if (k->len > 0 && !(k->len > 1 && k->data[0] == '0')) {`);
    d.push(`      /* canonical index: digits only, no leading zero — array`);
    d.push(`       * elements, and the string's 1-code-unit char ("abc"[1] is`);
    d.push(`       * "b" in JS; out of range reads as an absent key). */`);
    d.push(`      size_t idx = 0; bool digits = true;`);
    d.push(`      for (size_t i = 0; i < k->len; i++) {`);
    d.push(`        if (k->data[i] < '0' || k->data[i] > '9' || idx > (SIZE_MAX - 9) / 10) { digits = false; break; }`);
    d.push(`        idx = idx * 10 + (size_t)(k->data[i] - '0');`);
    d.push(`      }`);
    d.push(`      if (digits && d->kind == SCR_DYN_ARR && idx < d->v.arr.len) return scr_dyn_retain(d->v.arr.items[idx]);`);
    d.push(`      if (digits && d->kind == SCR_DYN_STR && (double)idx < scr_str_utf16_len(d->v.str)) {`);
    d.push(`        ScrStr *c = scr_str_char_at(d->v.str, (double)idx);`);
    d.push(`        ScrDyn *r = scr_dyn_new_str(c);`);
    d.push(`        scr_str_release(c);`);
    d.push(`        return r;`);
    d.push(`      }`);
    d.push(`    }`);
    d.push(`  }`);
    /* An ARRAY's own NAMED properties: an exec/match result's `index`,
     * `input` and `groups`, or any `a.k = v` (the extras table in
     * scr_json.c). After the element/length reads above, and before the
     * intrinsic-method tail, which only answers a name the array does NOT
     * own. */
    d.push(`  if (d->kind == SCR_DYN_ARR) {`);
    d.push(`    ScrDyn *xr = scr_dyn_arr_key_get(d, k);`);
    d.push(`    if (xr != NULL) return xr;`);
    d.push(`  }`);
    /* The kinds whose PROTOTYPE this runtime models as dispatch arms
     * rather than as a stored chain — a string's trim, an array's push, a
     * number's toString, a promise's then. Each read `undefined` where
     * Node says `function`, which is what makes `if (s[k])` take the
     * wrong branch in silence. Answers only names the CALL also answers
     * or fences loudly by name, so the two spellings agree. */
    d.push(`  { ScrDyn *im = scr_dyn_intrinsic_method_get(d, k); if (im) return im; }`);
    d.push(`  return scr_dyn_retain(scr_dyn_undefined());`);
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

  /** The record builder's WIDE LANE, shared by every record shape that has
   * one, in two emitted functions and a per-shape key table.
   *
   * `as T` is ERASED in JS, so Node answers a DECLARED member from any
   * receiver that has one: `["a","b","c"] as {length:number}` reads 3,
   * `"abcd" as {length:number}` reads 4, `new Uint8Array([1,2,3])` reads 3.
   * The builder's kind gate (`d->kind != SCR_DYN_OBJ`) refused all three
   * before any member was looked at. Over a generated 108-case population
   * (18 receiver kinds x 6 record targets) whose every expectation is
   * Node's own answer, that gate alone accounted for 66 of 96 divergences.
   *
   * The lane PROJECTS the shape's declared keys off the receiver into a
   * plain object and lets the ordinary OBJ body validate THAT, so the
   * per-field types, the `$.k` paths and the refusal messages are the ones
   * the OBJ lane already produces and nothing is written twice. The read is
   * `sc_dyn_key_get` - the very entry point the JS lane's `d[k]` takes - so
   * a widened cast cannot answer a member differently from a plain property
   * read of the same value, on either backend.
   *
   * Three boundaries, each of which is a REFUSAL that stays:
   *
   * - the MATCHER (`dynMatchHelper`) is untouched. Union arms are chosen
   *   there, so `{length:number} | string[]` still gives an array the
   *   `string[]` tag. A builder is only ever reached at a direct cast site,
   *   as a record field's child, as an array element's, or through an arm
   *   its matcher already picked - so widening it is MONOTONE: it can turn
   *   a refusal into an answer and it can change no union tag.
   *
   * - the kinds whose members this runtime cannot ANSWER stay refused:
   *   OBJINST, MAP and BIG carry no member table, and `sc_dyn_key_get`
   *   fences on all three rather than fabricate `undefined` for a property
   *   Node reads fine. Routing them here would trade a catchable
   *   `TypeError: expected object at $, got Holder` for a catchable
   *   `Error: a property read on a dynamic Holder is not supported yet` -
   *   a different loud, not a right answer.
   *
   * - null and undefined stay refused HERE rather than through the read,
   *   because Node's message names the property the program reached for
   *   first and a projection reaches for the shape's first declared field.
   *   `expected object at $, got null` is the documented divergence; a
   *   plausible-looking "Cannot read properties of null (reading 'a')" for
   *   a program that never mentioned `a` would not be. */
  export function recordWideHelper(E: CEmitter): string {
    const memoKey = "%recWide";
    const existing = E.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_rec_wide";
    E.dynBuilders.set(memoKey, name);
    const kg = dynKeyGetHelper(E);
    const okSig = `${E.link}bool sc_dyn_rec_wideable(const ScrDyn *d)`;
    const sig = `${E.link}ScrDyn *${name}(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n)`;
    E.walkerProtos.push(`${okSig}; /* record builder: a receiver whose members can be read */`);
    E.walkerProtos.push(`${sig}; /* record builder: the non-OBJ receiver's declared members */`);
    // The admitted kinds come from backend/kindgate.ts, spelled here as
    // enum names and on the LLVM lane as DK numbers: a kind admitted on
    // one lane cannot be refused on the other, because there is only one
    // list. Three to a row, which is the shape this text always had.
    const kindRows: string[] = [];
    for (let i = 0; i < KINDGATE_WIDE_KINDS.length; i += 3) {
      kindRows.push(
        `    ${KINDGATE_WIDE_KINDS.slice(i, i + 3)
          .map((k) => `case SCR_DYN_${k}:`)
          .join(" ")}`,
      );
    }
    kindRows[kindRows.length - 1] += ` return true;`;
    E.walkerDefs.push(
      `${okSig} { /* record builder: a receiver whose members can be read */`,
      `  switch (d->kind) {`,
      ...kindRows,
      `    default: return false;`,
      `  }`,
      `}`,
      ``,
      `${sig} { /* record builder: the non-OBJ receiver's declared members */`,
      `  ScrDyn *o = scr_dyn_new_obj();`,
      `  for (size_t i = 0; i < n; i++) {`,
      `    ScrStr *k = scr_str_new(keys[i], lens[i]);`,
      `    ScrDyn *v = ${kg}((ScrDyn *)d, k, false);`,
      `    scr_str_release(k);`,
      `    if (v == NULL) { scr_dyn_release(o); return NULL; } /* the read threw */`,
      `    /* An UNDEFINED answer IS JS's absent-property read, and the OBJ`,
      `     * body's own absent handling is exactly what should decide it: a`,
      `     * required field takes the documented "got undefined" refusal, an`,
      `     * optional-flavored one takes the undefined arm. So the key is`,
      `     * simply not written, and no second stance is invented here. */`,
      `    /* scr_dyn_obj_set_lit OWNS the value it is handed (the static->dyn`,
      `     * converters push +1 into it and never release), so the +1 the`,
      `     * read answered moves in on the write path and is dropped by hand`,
      `     * on the other. */`,
      `    if (v->kind != SCR_DYN_UNDEF) scr_dyn_obj_set_lit(o, keys[i], lens[i], v);`,
      `    else scr_dyn_release(v);`,
      `  }`,
      `  return o;`,
      `}`,
      ``,
    );
    return name;
  }

/** The emitted checked builder for one dynCheck target type:
   * `static T sc_dc_<n>(const ScrDyn *d, const ScrDynPath *path)` —
   * validate the checked-dynamic tree against T and BUILD the typed value (+1), or throw a
   * catchable, path-annotated TypeError-shaped string through the exception
   * cell and return a dummy (0/false/NULL) with the pending flag set.
   * Recursive calls propagate a pending exception by releasing the
   * partially-built value and returning — the same pending-check discipline
   * emitted function bodies follow. */
  export function dynCheckHelper(E: CEmitter, t: IrType): string {
    const key = typeKey(t);
    const existing = E.dynBuilders.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_dc", key, E.dynBuilders.size);
    E.dynBuilders.set(key, name);
    const sig = `${E.link}${cType(t)}${cType(t).endsWith("*") ? "" : " "}${name}(const ScrDyn *d, const ScrDynPath *path)`;
    E.walkerProtos.push(`${sig}; /* check ${key} */`);
    const d: string[] = [`${sig} { /* check ${key} */`];
    dynWalkerBody(E, t, name, d, false);
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The emitted ARM walker for one union-arm type — the MERGE of the
   * match predicate and the checked builder into ONE function:
   * `static T sc_da_<n>(const ScrDyn *d, const ScrDynPath *path, bool *ok)`.
   *
   * It walks the value ONCE. A type mismatch sets `*ok = false` and
   * returns the dummy (0/false/NULL) WITHOUT touching the exception cell,
   * so the union builder simply tries the next arm; a success returns the
   * built value (+1) with `*ok` untouched. `*ok` is true on entry, set by
   * the caller.
   *
   * Why this exists at all. A union arm used to be spelled
   * `if (sc_dm_T(d)) return union_new(i, sc_dc_T(d, path))` — a matcher
   * that walked the whole subtree to DECIDE, then a builder that walked
   * the identical subtree again to CONSTRUCT, with the builder's own
   * refusals kept alive only by the invariant "the matched arm's builder
   * can no longer fail". That invariant was maintained by two
   * INDEPENDENTLY GENERATED functions, and this tree has already watched
   * them diverge over the accessor read. One function that decides while
   * it builds cannot disagree with itself: the invariant is not trusted
   * here, it is gone.
   *
   * The decision this function makes is the MATCHER's, statement for
   * statement, and NOT the builder's — deliberately, because the two are
   * not the same rule and the difference decides which union ARM a value
   * takes:
   *   * a func arm tests the exact signature (the matcher's strcmp), NOT
   *     the builder's exact-or-adapt: adapting here would let
   *     `{a: () => number} | {a: () => string}` take arm 0 for a
   *     string-returning value and wear the wrong tag in silence;
   *   * a REQUIRED record member is the data read alone, with no accessor
   *     probe: the matcher demands the key present as DATA, so an arm
   *     whose member only a getter provides was never matched, and the
   *     builder's accessor probe sat behind a condition that could not
   *     hold;
   *   * an OPTIONAL member keeps BOTH halves, because the matcher and the
   *     builder genuinely differ there and today's answer is the
   *     builder's: a present key is decided softly (the matcher tested
   *     it), an accessor-provided one is built by the HARD builder and
   *     still throws — the one documented place where a matched arm's
   *     builder could fail;
   *   * a member that may hold a FUNCTION keeps its matcher call, because
   *     the builder reads it through scr_dyn_obj_member_get, which hands
   *     an INHERITED method back BOUND (signature "()"), while the matcher
   *     tests the raw member's own signature. The decision stays on the
   *     raw read and the value still comes from the bound one.
   *
   * A hard failure reached through those two paths sets `*ok = false` as
   * well and leaves the exception pending, so one test at the call site
   * separates "try the next arm" from "propagate": `!ok` with nothing
   * pending is a soft miss. */
  export function dynArmHelper(E: CEmitter, t: IrType, wantSole = false): string {
    const sole = wantSole && soleArmReachesView(t, E.recordsById, E.unionsById, (s) => takesInstanceView(E, s));
    const key = sole ? `${typeKey(t)} sole` : typeKey(t);
    const existing = E.dynArmBuilders.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_da", key, E.dynArmBuilders.size);
    E.dynArmBuilders.set(key, name);
    const sig = `${E.link}${cType(t)}${cType(t).endsWith("*") ? "" : " "}${name}(const ScrDyn *d, const ScrDynPath *path, bool *ok)`;
    E.walkerProtos.push(`${sig}; /* arm ${key} */`);
    const d: string[] = [`${sig} { /* arm ${key} */`];
    if (sole && t.kind === "record") {
      // A sole RECORD walker differs from the ordinary one in the instance view alone: take it, and leave
      // everything else to that walker rather than emit its whole body a second time.
      const plain = dynArmHelper(E, t);
      d.push(...instanceViewLines(E, t, E.recordsById.get(t.shapeId)!), `  return ${plain}(d, path, ok);`);
    } else {
      dynWalkerBody(E, t, name, d, true, sole);
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** LAB (ram10): the template of one walker. Valid for a source only while the prototype still holds, name and value pointer, what it held. */
  function labTmplDefs(E: CEmitter, name: string, ct: string, fields: { name: string; type: IrType }[]): void {
    const st = ct.replace(/\s*\*$/, "");
    const n = fields.length;
    const plant = process.env["SCRIPTC_LAB_TMPL_PLANT"] === "1";
    E.walkerProtos.push(
      `static void sc_tm_stat_${name}(void);`,
      `static bool sc_tm_begin_${name}(const ScrDyn *d, uint8_t *sk, size_t nsk);`,
      `static void sc_tm_make_${name}(const ScrDyn *d, const ${st} *r);`,
    );
    E.walkerDefs.push(
      `#ifndef SC_TM_OFF`,
      `#define SC_TM_OFF(x) ((size_t)((char *)&(x) - (char *)r) >> 3)`,
      `#define SC_TM_Q(x) (*(__typeof__(x) *)((char *)sc_tmq + ((char *)&(x) - (char *)r)))`,
      `#endif`,
      `static struct { ScrDyn *proto; ${st} *rec; uint32_t n; ScrDyn *val[${n}]; uint32_t ent[${n}]; uint32_t kl[${n}]; uint32_t off[${n}]; const char *key[${n}]; unsigned long hit, other, stale; } sc_tm_${name};`,
      `static void sc_tm_stat_${name}(void) { const char *p = getenv("LAB_TMPL_OUT"); FILE *f = p ? fopen(p, "a") : NULL; if (!f) return; fprintf(f, "TM ${name} hit %lu other %lu stale %lu slots %u bytes %zu\\n", sc_tm_${name}.hit, sc_tm_${name}.other, sc_tm_${name}.stale, sc_tm_${name}.n, sizeof sc_tm_${name} + sizeof *sc_tm_${name}.rec); fclose(f); }`,
      `static bool sc_tm_begin_${name}(const ScrDyn *d, uint8_t *sk, size_t nsk) {`,
      `  memset(sk, 0, nsk);`,
      `  __typeof__(sc_tm_${name}) *t = &sc_tm_${name};`,
      `  if (((t->hit + t->other + t->stale) & 1023) == 1023) sc_tm_stat_${name}();`,
      `  if (!t->rec) return false;`,
      `  if (d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->proto != t->proto || scr_dyn_ext(d)->hidden != NULL) { t->other++; return false; }`,
      `  const ScrDyn *p = t->proto;`,
      `  for (uint32_t i = 0; i < t->n; i++) {`,
      `    const uint32_t x = t->ent[i];`,
      `    if (x >= p->v.obj.len || p->v.obj.entries[x].value != t->val[i]${plant ? "" : " || p->v.obj.entries[x].key_len != t->kl[i] || memcmp(p->v.obj.entries[x].key, t->key[i], t->kl[i]) != 0"}) { t->stale++; return false; }`,
      `  }`,
      `  for (uint32_t i = 0; i < t->n; i++) sk[t->off[i]] = 1;`,
      `  for (size_t j = 0; j < d->v.obj.len; j++)`,
      `    for (uint32_t i = 0; i < t->n; i++)`,
      `      if (d->v.obj.entries[j].key_len == t->kl[i] && memcmp(d->v.obj.entries[j].key, t->key[i], t->kl[i]) == 0) sk[t->off[i]] = 0;`,
      `  t->hit++;`,
      `  return true;`,
      `}`,
      `static void sc_tm_make_${name}(const ScrDyn *d, const ${st} *r) {`,
      `  if (d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->hidden != NULL) return;`,
      `  ScrDyn *p = scr_dyn_ext(d)->proto;`,
      `  if (p == NULL || p->kind != SCR_DYN_OBJ || scr_exc_pending()) return;`,
      `  __typeof__(sc_tm_${name}) *t = &sc_tm_${name};`,
      `  ${st} *q = (${st} *)calloc(1, sizeof *q);`,
      `  if (!q) return;`,
    );
    for (const f of fields) {
      const key = cStringLiteral(Buffer.from(f.name, "utf8"));
      const len = Buffer.byteLength(f.name, "utf8");
      const m = mangleField(f.name);
      E.walkerDefs.push(
        `  if (!scr_dyn_obj_get(d, ${key}, ${len})) for (size_t x = 0; x < p->v.obj.len; x++) {`,
        `    const ScrDynEntry *e = &p->v.obj.entries[x];`,
        `    if (e->key_len != ${len} || memcmp(e->key, ${key}, ${len}) != 0) continue;`,
        `    if (e->value->kind == SCR_DYN_NULL || e->value->kind == SCR_DYN_NUM || e->value->kind == SCR_DYN_BOOL || e->value->kind == SCR_DYN_STR) {`,
        `      t->val[t->n] = scr_dyn_retain(e->value); t->ent[t->n] = (uint32_t)x; t->kl[t->n] = ${len}; t->key[t->n] = ${key};`,
        `      t->off[t->n] = (uint32_t)(((const char *)&r->${m} - (const char *)r) >> 3); t->n++;`,
        `      q->${m} = ${retainCallC(f.type, `r->${m}`)};`,
        `    }`,
        `    break;`,
        `  }`,
      );
    }
    E.walkerDefs.push(`  t->proto = scr_dyn_retain(p);`, `  t->rec = q;`, `  sc_tm_stat_${name}();`, `}`, ``);
  }

/** The instance view of a record target: the record reads through the instance and nothing is read at the cast. */
  function instanceViewLines(E: CEmitter, t: IrType & { kind: "record" }, shape: IrRecordShape): string[] {
    const d: string[] = [];
    d.push(`  if (d->kind == SCR_DYN_OBJINST) {`);
    d.push(`    ${cDecl(t, "r")} = ${mangleRecordNew(t.shapeId)}();`);
    d.push(`    r->${VIEW_MEMBER} = scr_dyn_retain((ScrDyn *)d);`);
    if (shape.tostr) d.push(`    r->${TOSTR_MEMBER} = scr_dyn_tostr_closure(d);`);
    d.push(shape.canon === true ? `    return (${cType(t).trim()})scr_dynview_canon(r, r->${VIEW_MEMBER}, (const void *)&${mangleRecordRelease(t.shapeId)}, sizeof *r, offsetof(${mangleRecordStruct(t.shapeId)}, ${VIEW_MEMBER}), ${mangleRecordRetain(t.shapeId)}_v, ${mangleRecordRelease(t.shapeId)}_v);` : `    return r;`);
    d.push(`  }`);
    return d;
  }

/** Whether the checked cast of this record shape takes a class instance as a view of it, reading nothing at the cast. */
  function takesInstanceView(E: CEmitter, shape: IrRecordShape): boolean {
    return (
      shape.tuple !== true &&
      kindgateInstanceLane(shape, moduleUsesInstanceRecordLane(E.mod)) !== null &&
      shape.view === true &&
      shape.indexValue === undefined &&
      !shape.fields.some((f) => typeMayHoldFunc(E, f.type))
    );
  }

/** The ONE body generator behind both walkers above. `soft` picks the
   * failure discipline and nothing else, so the two can never drift: a
   * hard body refuses with the path-annotated catchable TypeError
   * (scr_dyn_check_fail — the statement the census counts as DYNCHECK), a
   * soft one sets `*ok = false` and returns. Every recursive edge follows
   * the mode it is in. */
  function dynWalkerBody(
    E: CEmitter,
    t: IrType,
    name: string,
    d: string[],
    soft: boolean,
    sole = false,
  ): void {
    const key = typeKey(t);
    const want = cStringLiteral(Buffer.from(E.dynDesc(t), "utf8"));
    /* One refusal, in whichever discipline this body is emitted for. The
     * dial's ordinal is ALLOCATED by dcHitC and closed by dcFailC, so the
     * hard arm spells them in that order inside one template literal and
     * the soft arm spells neither — a soft body plants no census
     * statement because it plants no way to die. */
    const fail = (
      ind: string,
      shape: string,
      cond: string,
      dummy: string,
      rel = "",
      wantX: string = want,
      valX = "d",
      pathX = "path",
    ): string =>
      soft
        ? `${ind}if (${cond}) { *ok = false; ${rel}return ${dummy}; }`
        : `${ind}${E.dcHitC(name, shape)}if (${cond}) { ${E.dcFailC()}scr_dyn_check_fail(${pathX}, ${wantX}, ${valX}); ${rel}return ${dummy}; }`;
    /* A recursive edge, in this body's own mode. */
    const childC = (ct: IrType): string => (soft ? E.dynArmHelper(ct) : E.dynCheckHelper(ct));
    const childArg = soft ? ", ok" : "";
    /* After a recursive edge: a soft child reports BOTH failure kinds
     * through `*ok`, so one test covers the miss and the throw. */
    const afterChild = (ind: string, rel: string, dummy: string): string =>
      soft
        ? `${ind}if (!*ok) { ${rel}return ${dummy}; }`
        : `${ind}if (scr_exc_pending()) { ${rel}return ${dummy}; }`;
    /* After a HARD edge inside a soft body (the optional-accessor and
     * may-hold-func paths): the throw is real and propagates, and `*ok`
     * carries it out so the caller needs one test, not two. */
    const afterHard = (ind: string, rel: string, dummy: string): string =>
      `${ind}if (scr_exc_pending()) { ${soft ? "*ok = false; " : ""}${rel}return ${dummy}; }`;
    /* THE ORIGIN RECOVERY, emitted at the head of the array and record
     * builders — the two whose crossing COPIES.
     *
     * When this dyn value is a boundary copy of a live static object of
     * exactly this type, the object itself is the answer: `back ===
     * original` is true, a write through either side is seen by the
     * other, and a write made through the original since the crossing is
     * already there. Building a second object instead is the silent
     * wrong answer this replaces.
     *
     * It cannot over-refuse, because it refuses nothing: a miss — no
     * origin, a different static type, a parsed value, a temporary whose
     * source is gone — falls through to the fresh build that has always
     * happened, byte for byte. That is the whole difference from the
     * REFUSAL this defect's previous fix planted at these same two exits,
     * which turned 39 corpus programs that answer Node correctly into
     * hard errors: the receiver at a cast cannot tell a copy whose loss
     * matters from one whose loss does not, so the only safe thing to do
     * with the knowledge is to hand back a better VALUE, never to throw.
     *
     * The retain is the same void*-thunk pair a container slot would use
     * for this type, so the recovered object arrives at +1 exactly like
     * the freshly built one and every caller's ownership is unchanged. */
    // The `static_copy` test is INLINE with the call behind it: the common
    // receiver is not a boundary copy at all (a parsed value, a decoded
    // one, anything the program built itself), and the flag is false for
    // every dyn such a program produces — the table is not even allocated
    // then.
    //
    // IT IS NOT WHAT MAKES THE MISS PATH CHEAP, and the measurement says so.
    // On a loop of 400,000 recoveries of JSON.parse output the
    // unconditional call cost +5.48% against base and this inline form
    // costs +5.38% — the same, inside a layout floor of about 2%. So the
    // cost is not the call: it is that anything added to the preamble of
    // `sc_dc_N` / `sc_da_N` perturbs how the C compiler treats these static
    // functions. The teardown half of the change was measured apart and is
    // free (-1.56%, i.e. nothing, on a loop that allocates and frees the
    // same trees and recovers none of them).
    //
    // The trade is worth naming: on a program that DOES cross, the recovery
    // stops building an object at all and the same harness measures -36.7%.
    // The +5.4% is paid only by a program that recovers constantly and
    // crosses nothing.
    const originRecover = (ind: string): string => {
      const { retain } = vAdapters(t);
      const tk = cStringLiteral(Buffer.from(key, "utf8"));
      return `${ind}if (d->static_copy) { void *sc_o = scr_dyn_origin_take(d, ${tk}); if (sc_o != NULL) return (${cType(t).trim()})${retain}(sc_o); }`;
    };
    switch (t.kind) {
      case "f64":
        if (soft) d.push(`  (void)path;`);
        d.push(fail(`  `, "prim.f64", `d->kind != SCR_DYN_NUM`, `0`));
        d.push(`  return d->v.num;`);
        break;
      case "bool":
        if (soft) d.push(`  (void)path;`);
        d.push(fail(`  `, "prim.bool", `d->kind != SCR_DYN_BOOL`, `false`));
        d.push(`  return d->v.b;`);
        break;
      case "string":
        if (soft) d.push(`  (void)path;`);
        // A codec box (TextEncoder/TextDecoder cross as a handle) is the
        // value of a string slot: scr_dyn_str_like / scr_dyn_str_value.
        d.push(fail(`  `, "prim.string", `d->kind != SCR_DYN_STR && !scr_dyn_is_textcodec(d)`, `NULL`));
        d.push(`  return scr_str_retain(d->kind == SCR_DYN_STR ? d->v.str : scr_dyn_str_value(d));`);
        break;
      case "dyn":
        // An `unknown` slot (a dyn record field): the checked-dynamic tree subtree passes
        // through as-is — nothing to validate, nothing to build. The arm
        // form matches every value, exactly as the predicate for `dyn` did.
        d.push(`  (void)path;`);
        if (soft) d.push(`  (void)ok;`);
        d.push(`  return scr_dyn_retain((ScrDyn *)d);`);
        break;
      case "opaque":
        // The Blob arm: the value itself, retained.
        if (soft) d.push(`  (void)path;`);
        d.push(fail(`  `, "handle.blob", `!scr_dyn_is_blob(d)`, `NULL`));
        d.push(`  return scr_dyn_retain((ScrDyn *)d);`);
        break;
      case "bigint":
        // `u as bigint`, and the bigint arm of a checked union: the SAME
        // digits back, retained. Not a copy — the u8 arm below copies
        // because a typed array is mutable and the two sides must not
        // alias, and neither reason applies to an immutable value.
        // The arm form pre-tests exactly the kind the unbox would have
        // refused on, so the unbox behind it can no longer fail.
        if (soft) d.push(`  if (d->kind != SCR_DYN_BIG) { *ok = false; return NULL; }`);
        d.push(`  return scr_dyn_big_unbox(d, path, ${want});`);
        break;
      case "bytes": {
        const bk = DYN_BYTES_KINDS.get(t.elem);
        if (!bk) throw new Error(`emitter bug: dynCheck of bytes<${t.elem}>`);
        if (bk.dk === "ARRBUF") {
          // `u as ArrayBuffer`: the SAME payload back, retained — the
          // opposite of the u8 arm below, and deliberately. A copy would
          // silently detach every view already taken over the buffer,
          // and an ArrayBuffer with no views is a value nobody wants.
          if (moduleUsesEngineFn(E.mod)) {
            // An ENGINE ArrayBuffer: its bytes COPY out as a fresh native ArrayBuffer (the u8 arm below states the stance).
            d.push(`  if (scr_dyn_isl_bin(d) == SCR_ISL_BIN_BUFFER) { /* an engine ArrayBuffer: its bytes, copied */`);
            d.push(`    ScrBytes *sc_jb = scr_dyn_isl_exit_bin(d);`);
            if (soft) d.push(`    if (sc_jb == NULL) *ok = false; /* the exception is pending */`);
            d.push(`    return sc_jb;`);
            d.push(`  }`);
          }
          if (soft) d.push(`  if (d->kind != ${bk.kind}) { *ok = false; return NULL; }`);
          d.push(`  return scr_dyn_arrbuf_unbox(d, path, ${want});`);
          break;
        }
        // An ENGINE Uint8Array (a value the embedded engine built): its bytes COPY out as a fresh native u8 value, the
        // boundary's aliasing stance (scr_jsval_exit_bytes). Only the u8 view has an engine exit.
        if (moduleUsesEngineFn(E.mod)) {
          d.push(t.elem === "u8" ? `  if (scr_dyn_isl_is_u8(d)) { /* an engine Uint8Array: its bytes, copied */` : `  if (scr_dyn_isl_bin(d) == SCR_BYTES_${t.elem.toUpperCase()}) { /* an engine typed array of this element: its bytes, copied */`);
          d.push(t.elem === "u8" ? `    ScrBytes *sc_jb = scr_dyn_isl_exit_u8(d);` : `    ScrBytes *sc_jb = scr_dyn_isl_exit_bin(d);`);
          if (soft) d.push(`    if (sc_jb == NULL) *ok = false; /* the exception is pending */`);
          d.push(`    return sc_jb;`);
          d.push(`  }`);
        }
        // `u as Uint8Array` / `u as Buffer`: kind check, then the SAME
        // payload back, retained. The ARRBUF arm above states the reason
        // and this arm used to contradict it: the inbound direction has
        // always aliased (scr_dyn_new_bytes_ref), so a copy here made the
        // round trip lose the object. `(u as Buffer) === b` answered
        // false against Node's true, a write through the recovered value
        // landed on a copy, and a subarray came back detached from its
        // backing buffer.
        if (soft) d.push(`  (void)path;`);
        d.push(
          fail(
            `  `,
            "prim.bytes",
            `!scr_dyn_bytes_is(d, SCR_BYTES_${t.elem.toUpperCase()})`,
            `NULL`,
          ),
        );
        d.push(
          `  return ${bytesAliasOnExtract() ? "scr_dyn_bytes_unbox" : "scr_dyn_bytes_copy_out"}(d);`,
        );
        break;
      }
      case "map":
      case "set": {
        // `u as Map<K, V>` / a map-typed record field validated out of a
        // dyn: kind test, typeKey strcmp, then a RETAINED unwrap (+1 —
        // the SAME ScrMap, no copy, so `unbox(box(m)) === m`, which is
        // the half of this kind that makes it worth having). A miss —
        // including a map of a DIFFERENT element type, which is the case
        // a kind-only test would get silently wrong — is the usual
        // path-annotated catchable TypeError; in the arm form the
        // pre-test is the match predicate verbatim and the miss is soft.
        const tkeyLit = cStringLiteral(Buffer.from(key, "utf8"));
        if (soft) {
          d.push(
            `  if (d->kind != SCR_DYN_MAP || strcmp(d->v.map.tkey, ${tkeyLit}) != 0) { *ok = false; return NULL; }`,
          );
        }
        d.push(`  return scr_dyn_map_unbox(d, ${tkeyLit}, path, ${want});`);
        break;
      }
      case "classval": {
        // The OUT direction of a declared class's VALUE: the class's immortal class object, picked by the
        // descriptor the function box carries (candidates: the class and its same-ABI descendants).
        const cands = classvalCandidates(t.className, E.classMeta, E.fnByName);
        E.dynClassDesc(t.className);
        d.push(`  size_t p = scr_dyn_classval_pre(d);`);
        for (const cn of cands) {
          d.push(`  if (p == ${E.classMeta.get(cn)!.pre}) return (${cType(t).trim()})scr_classobj_retain((ScrClassObj *)&${E.classObjSym(cn)});`);
        }
        if (soft) d.push(`  *ok = false; return NULL;`);
        else d.push(`  scr_dyn_check_fail(path, ${want}, d); return NULL;`);
        break;
      }
      case "object":
        // A CLASS TARGET, two representations apart. Everything but
        // %Error is the instance box's interval-checked unwrap;
        // %Error is the checked-dynamic tree's error encoding, whose
        // story is on its own branch below.
        if (!isDynErrorClass(t.className)) {
          // Every other class: an interval-checked REFERENCE unwrap. The
          // pointer that comes back is the one that went in (+1), so
          // `unbox(box(x)) === x` — which is the half of this kind that
          // makes it worth having. A miss is the usual path-annotated
          // TypeError, and the arm form's pre-test is the SAME preorder
          // interval the unwrap would have refused on.
          const meta = E.classMeta.get(t.className);
          if (!meta) throw new Error(`emitter bug: dynCheck of unknown class ${t.className}`);
          E.dynClassDesc(t.className);
          if (soft) {
            d.push(
              `  if (!scr_dyn_objinst_is(d, ${meta.pre}, ${meta.post})) { *ok = false; return NULL; }`,
            );
          }
          d.push(
            `  return (${cType(t).trim()})scr_dyn_objinst_unbox(d, ${meta.pre}, ${meta.post}, path, ${want});`,
          );
          break;
        }
        // The %Error extraction (an instanceof-Error narrow on unknown):
        // validate the checked-dynamic tree's error encoding — its
        // [[Prototype]] link to %Error.prototype%, which is what
        // scr_dyn_is_error_encoding reads — and extract through the
        // runtime's IDENTITY CACHE (scr_error_from_dyn): a dyn error that
        // came from a runtime ScrError answers that very instance, so
        // out-and-back crossings compare reference-equal (the tracing
        // suite's shape); alien error objects rebuild once and cache the
        // pair.
        if (soft) d.push(`  (void)path;`);
        {
          // The ROOT validates the marker; a SUBCLASS validates the
          // identity cache's interval instead, which SUBSUMES the marker
          // (no cache entry, no class, so a non-error and an alien
          // error-shaped object both fail). Either way the extraction is
          // the same call: every builtin error shares the ScrError layout,
          // and the pointer that comes back is the very instance the value
          // was built from, so an out-and-back crossing compares
          // reference-equal.
          const errKind = dynErrorClassKind(t.className)!;
          d.push(
            fail(
              `  `,
              `class.${t.className.slice(1)}`,
              errKind === 0
                ? `!scr_dyn_is_error_value(d)`
                : `!scr_dyn_err_instanceof(d, ${errKind})`,
              `NULL`,
            ),
          );
        }
        d.push(`  return scr_error_from_dyn(d);`);
        break;
      case "record": {
        const shape = E.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`emitter bug: dynCheck of unknown shape ${t.shapeId}`);
        // The wide lane owns a projection that every exit has to release;
        // `rel` is the one spelling every early return already goes
        // through, so the release rides it rather than being repeated at
        // seven return sites and forgotten at the eighth. Empty until the
        // lane is actually taken (a tuple shape returns above it).
        let projRel = "";
        const rel = (v: string) => `${releaseCallC(t, v)}${projRel}`;
        // Tuple targets: a JSON ARRAY of exactly the arity, validated and
        // extracted positionally with index paths ("$.pairs[3][1]").
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const arityWant = cStringLiteral(
            Buffer.from(`array of length ${byIndex.length}`, "utf8"),
          );
          d.push(fail(`  `, "array.kind", `d->kind != SCR_DYN_ARR`, `NULL`));
          d.push(
            fail(`  `, "tuple.arity", `d->v.arr.len != ${byIndex.length}`, `NULL`, ``, arityWant),
          );
          d.push(originRecover(`  `));
          d.push(`  ${cDecl(t, "r")} = ${mangleRecordNew(t.shapeId)}();`);
          byIndex.forEach((f, i) => {
            d.push(`  {`);
            d.push(`    ScrDynPath p = { path, NULL, ${i} };`);
            d.push(
              `    r->${mangleField(f.name)} = ${childC(f.type)}(d->v.arr.items[${i}], &p${childArg});`,
            );
            d.push(afterChild(`    `, `${rel("r")}; `, `NULL`));
            d.push(`  }`);
          });
          d.push(`  return r;`);
          break;
        }
        // The KIND GATE, and the WIDE LANE beside it (recordWideHelper
        // above carries the whole argument). A receiver whose kind is not
        // SCR_DYN_OBJ but whose members this runtime can read has its
        // DECLARED keys projected into a plain object, and the body below
        // validates that projection - so `["a","b","c"] as {length:number}`
        // answers 3 the way Node does instead of refusing at the first
        // statement.
        //
        // WHICH DISCIPLINE THE LANE IS EMITTED IN IS THE WHOLE CONTROL, and
        // on this shape it is one boolean. Before the matcher and the
        // builder became one walk, a union arm was picked by `sc_dm_` and
        // built by `sc_dc_`, so editing the builder's gate COULD NOT reach
        // arm selection: widening it was monotone by construction. Now both
        // come out of this generator and `soft` is the only thing that
        // separates them - so the same edit reaches the arm decision unless
        // it says not to, and the SAFE edit is the one that has to be
        // spelled out:
        //
        //   SCRIPTC_KINDGATE_WIDE   the HARD body only (!soft) - the
        //                           builder. Cannot move a union tag,
        //                           because the arm walker is untouched.
        //   SCRIPTC_KINDGATE_MATCH  the SOFT body as well - the arm
        //                           decision. This is what manufactures a
        //                           silently wrong union tag, and it is a
        //                           control, never a shipped default.
        //
        // Everything else about the gate is unchanged: the statement is
        // still one `record.kind` site in the hard body and none in the
        // soft one, the refusal is still the same catchable path-annotated
        // TypeError, and a shape that cannot take the lane (a tuple, an
        // index signature, a fieldless shape) still meets
        // `d->kind != SCR_DYN_OBJ` alone.
        // The split itself is NOT spelled here any more: `kindgateWideLane`
        // in backend/kindgate.ts is the one definition, and
        // backend/llvm/dyn.ts asks the identical question at the identical
        // point of its own record body. Restating `soft ? match : wide` in
        // two files is exactly the drift this gate is a warning about.
        const dialWide = kindgateWideLane(E.kindgateDials, soft, shape);
        const funcOnly = !dialWide && moduleFuncLaneShapes(E.mod).has(t.shapeId) && kindgateFuncLane(soft, shape);
        const wide = dialWide || funcOnly ? E.recordWideHelper() : null;
        // Ahead of the kind gate and the wide lane both: an origin is by
        // construction an OBJ copy of this exact shape, so neither has
        // anything to decide about it, and taking it here means a
        // recovered record never pays for a projection it would throw
        // away.
        d.push(originRecover(`  `));
        // THE INSTANCE LANE (kindgateInstanceLane): a boxed class instance reads through
        // the record type the way Node reads it, its getters and methods and inherited
        // members included. It is taken by KIND, ahead of the dial lane, and it is on
        // in both disciplines.
        const inst = kindgateInstanceLane(shape, moduleUsesInstanceRecordLane(E.mod));
        const jsv = kindgateJsvalLane(shape, moduleUsesEngineFn(E.mod));
        // `socket as unknown as Record<string, unknown>` over a host object (a socket, a server): a view with no declared
        // member reads every key off the object itself, so nothing is copied and any handle answers.
        if (!soft && shape.view === true && shape.fields.length === 0 && shape.indexValue !== undefined) {
          d.push(`  if (d->kind == SCR_DYN_HANDLE) {`);
          d.push(`    ${cDecl(t, "r")} = ${mangleRecordNew(t.shapeId)}();`);
          d.push(`    r->${VIEW_MEMBER} = scr_dyn_retain((ScrDyn *)d);`);
          d.push(`    return r;`);
          d.push(`  }`);
        }
        if (wide || inst || jsv) {
          const keysName = `sc_kgk_${t.shapeId}`;
          const lensName = `sc_kgl_${t.shapeId}`;
          if (shape.fields.length > 0 && !E.recWideTables.has(t.shapeId)) {
            E.recWideTables.add(t.shapeId);
            E.walkerData(
              `extern const char *const ${keysName}[];`,
              `${E.link}const char *const ${keysName}[] = { ${shape.fields
                .map((f) => cStringLiteral(Buffer.from(f.name, "utf8")))
                .join(", ")} };`,
            );
            E.walkerData(
              `extern const unsigned ${lensName}[];`,
              `${E.link}const unsigned ${lensName}[] = { ${shape.fields
                .map((f) => String(Buffer.byteLength(f.name, "utf8")))
                .join(", ")} };`,
            );
          }
          d.push(`  ScrDyn *sc_proj = NULL;`);
          d.push(`  const ScrDyn *sc_orig = d; (void)sc_orig;`);
          // The refusal rides `fail`, so the dial ordinal, the message and
          // the hard/soft discipline all come from the shared helper and
          // this lane cannot invent a second stance for any of them. The
          // condition is the base condition AND "the kind cannot answer",
          // so a shape with no wide lane emits the base statement verbatim.
          const kindOk = [
            `d->kind != SCR_DYN_OBJ`,
            ...(inst ? [`d->kind != SCR_DYN_OBJINST`] : []),
            ...(jsv ? [`d->kind != SCR_DYN_JSVAL`] : []),
            ...(wide ? [funcOnly ? `d->kind != SCR_DYN_FUNC` : `!sc_dyn_rec_wideable(d)`] : []),
          ].join(" && ");
          d.push(fail(`  `, "record.kind", kindOk, `NULL`));
          // VIEW GRANT, INSTANCE RECEIVER (hard builder only): the record is a view of the instance and
          // nothing is read at the cast - a getter runs at each READ of the member, not here (a union arm
          // walker, which must read the members to pick an arm, keeps the eager build below, and so does a
          // shape with a METHOD member: the eager build binds the method to the instance, which a read of the
          // function value through the dyn path would not).
          if (!soft && takesInstanceView(E, shape)) d.push(...instanceViewLines(E, t, shape));
          d.push(`  if (d->kind != SCR_DYN_OBJ) {`);
          if (jsv) {
            const kt0 = shape.fields.length > 0 ? keysName : "NULL";
            const lt0 = shape.fields.length > 0 ? lensName : "NULL";
            d.push(`    if (d->kind == SCR_DYN_JSVAL) {`);
            // A shape with function-typed members reads an engine function there as the METHOD of its receiver (bound): the
            // member table marks which members those are. A shape without any keeps the plain read and emits no table.
            const fnFlags = shape.fields.map((f) => typeMayHoldFunc(E, f.type));
            if (fnFlags.some((x) => x)) {
              const flagsName = `sc_kgf_${t.shapeId}`;
              if (!E.recWideTables.has(`fn:${t.shapeId}`)) {
                E.recWideTables.add(`fn:${t.shapeId}`);
                E.walkerData(
                  `extern const unsigned char ${flagsName}[];`,
                  `${E.link}const unsigned char ${flagsName}[] = { ${fnFlags.map((x) => (x ? "1" : "0")).join(", ")} };`,
                );
              }
              d.push(`      sc_proj = scr_dyn_rec_from_jsval_fn(d, ${kt0}, ${lt0}, ${shape.fields.length}, ${jsv.allOwn ? "true" : "false"}, ${flagsName});`);
            } else {
              d.push(`      sc_proj = scr_dyn_rec_from_jsval(d, ${kt0}, ${lt0}, ${shape.fields.length}, ${jsv.allOwn ? "true" : "false"});`);
            }
            d.push(`    } else {`);
          }
          if (inst) {
            const kt = shape.fields.length > 0 ? keysName : "NULL";
            const lt = shape.fields.length > 0 ? lensName : "NULL";
            d.push(`    if (d->kind == SCR_DYN_OBJINST) {`);
            d.push(
              `      sc_proj = scr_dyn_rec_wide_inst(d, ${kt}, ${lt}, ${shape.fields.length}, ${inst.allOwn ? "true" : "false"}, ${moduleInstanceLaneNeedsKg(E.mod) ? `&${dynKeyGetHelper(E)}` : "NULL"});`,
            );
            d.push(`    } else {`);
          }
          if (wide) {
            d.push(`    sc_proj = ${wide}(d, ${keysName}, ${lensName}, ${shape.fields.length});`);
          } else {
            d.push(`    sc_proj = NULL; /* unreachable: no other kind passes the gate */`);
          }
          if (inst) d.push(`    }`);
          if (jsv) d.push(`    }`);
          d.push(
            `    if (sc_proj == NULL) { ${soft ? "*ok = false; " : ""}return NULL; } /* the read threw */`,
          );
          d.push(`    d = sc_proj;`);
          d.push(`  }`);
          projRel = "; if (sc_proj) scr_dyn_release(sc_proj)";
        } else {
          d.push(fail(`  `, "record.kind", `d->kind != SCR_DYN_OBJ`, `NULL`));
        }
        d.push(`  ${cDecl(t, "r")} = ${mangleRecordNew(t.shapeId)}();`);
        // A shape with several key orders: the dynamic object's own keys say which one this instance has (a cast has no
        // literal to name it). An object that follows none of them gets the declared order, as before.
        if (shape.keyOrders) {
          const tbl = `sc_ko_${t.shapeId}`;
          const flat = shape.keyOrders.flatMap((o) => o);
          // The cast builders come in variants (hard, soft, union arm) that all name the same shape, and the tables are
          // per SHAPE: one definition, however many builders read it.
          if (!keyOrderTablesEmitted(E, t.shapeId)) E.walkerDefs.push(
            `static const char *const ${tbl}_n[] = { ${flat.map((n) => cStringLiteral(Buffer.from(n, "utf8"))).join(", ")} };`,
            `static const size_t ${tbl}_l[] = { ${flat.map((n) => Buffer.byteLength(n, "utf8")).join(", ")} };`,
            `static const size_t ${tbl}_c[] = { ${shape.keyOrders.map((o) => o.length).join(", ")} };`,
          );
          d.push(`  r->${KEYIX_MEMBER} = (uint8_t)scr_dyn_keyorder_index((ScrDyn *)d, ${tbl}_n, ${tbl}_l, ${tbl}_c, ${shape.keyOrders.length});`);
        }
        // VIEW GRANT: the record is a VIEW of the object it was read off (the declared members below are its
        // snapshot): the ORIGINAL value, not the projection the instance lane reads the members from.
        if (shape.view === true) {
          d.push(`  r->${VIEW_MEMBER} = scr_dyn_retain((ScrDyn *)${wide || inst || jsv ? "sc_orig" : "d"});`);
        }
        // The HIDDEN per-instance OWN-KEY MASK. This builder is the ONE
        // point that still holds both halves of JS's answer: the member's
        // VALUE (read through [[Get]], so a prototype-carried default is
        // seen — which is what makes protobufjs's Long and every JS class
        // match a record arm at all) and whether the source object carried
        // the key ITSELF. The struct slot can hold one of them, and the
        // undefined arm — a record's only presence signal — is a fact about
        // the VALUE, so writing "absent" there for an inherited member
        // would fix Object.keys and break the read. Byte 0 says the mask
        // was written; the bits say which members were OWN, and the
        // enumeration surfaces read them instead of the declared field
        // list.
        //
        // Byte 0 also carries the SOURCE object's own [[Prototype]]-is-null
        // fact (OWNMASK_SRC_NULL_PROTO), and it belongs here for the same
        // reason the bits do: this is the last point that still holds it.
        // A record shape is STRUCTURAL, so `Object.create(null)`-ness
        // cannot live on the shape — os.userInfo() builds a null-prototype
        // object and `JSON.parse(s) as os.UserInfo` does not, and they
        // share the shape.
        if (shape.ownmask) {
          d.push(
            `  r->${OWNMASK_MEMBER}[0] = scr_dyn_is_null_proto(d) ? ${OWNMASK_VALID | OWNMASK_SRC_NULL_PROTO} : ${OWNMASK_VALID};`,
          );
        }
        // ...and the source object's own [[Prototype]] LINK, which is the
        // one thing a monomorphic struct has nowhere to keep and which the
        // mask made observable: a member the source only INHERITED is no
        // longer written as an own key, so unless the chain travels with
        // the record it stops existing at the crossing. IrRecordShape's
        // srcproto comment carries the whole argument.
        if (shape.srcproto) {
          d.push(`  r->${SRCPROTO_MEMBER} = scr_dyn_obj_proto_ref(d); /* the SOURCE's [[Prototype]] */`);
        }
        // The HIDDEN per-instance toString slot. MATERIALIZING is what
        // loses a JS object's toString: `x as LongLike` is the identity in
        // JS, so String(x) still reaches the prototype method, while this
        // builder copies the declared members into a struct and every
        // later ToString folded Object.prototype's constant over a method
        // that exists. scr_dyn_tostr_closure captures the SOURCE object
        // and answers NULL unless it really carries a callable toString
        // and no valueOf of its own (the one slot is read by `${r}`,
        // String(r), r.toString() AND `r + ""`, and only a valueOf-free
        // value gives those the same answer).
        if (shape.tostr) {
          d.push(`  r->${TOSTR_MEMBER} = scr_dyn_tostr_closure(${wide || inst || jsv ? "(sc_orig->kind == SCR_DYN_OBJINST ? sc_orig : d)" : "d"});`);
        }
        const buildInternal = new Set(internalSlotFields(shape));
        // Each member's emitted block, so a run of interchangeable ones becomes one loop over a table (field-loop.ts). A member on a special path
        // (an internal slot, the soft arm form) is a null entry: it ends a run.
        const buildBlocks: (FieldBlock | null)[] = [];
        /* LAB (ram10), never lands: a template of the fields a wide record's prototype answers with a primitive. */
        const tmFields = process.env["SCRIPTC_LAB_TMPL"] === "1" && !shape.tuple && shape.indexValue === undefined && shape.fields.length >= 100 && buildInternal.size === 0
          ? shape.fields.filter((f) => f.type.kind === "union" && E.undefinedArmTag(f.type) >= 0 && !typeMayHoldFunc(E, f.type))
          : [];
        if (tmFields.length > 0) {
          labTmplDefs(E, name, cType(t).trim(), tmFields);
          d.push(`  uint8_t sc_sk[sizeof *r / 8 + 1];`);
          d.push(`  __typeof__(r) sc_tmq = sc_tm_begin_${name}(d, sc_sk, sizeof sc_sk) ? sc_tm_${name}.rec : r;`);
          d.push(`  (void)sc_tmq;`);
        }
        for (const f of shape.fields) {
          const blockStart = d.length;
          const tmOne = tmFields.includes(f);
          if (tmOne) d.push(`  if (sc_sk[SC_TM_OFF(r->${mangleField(f.name)})]) { r->${mangleField(f.name)} = ${retainCallC(f.type, `SC_TM_Q(r->${mangleField(f.name)})`)}; } else {`);
          const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
          const keyLen = Buffer.byteLength(f.name, "utf8");
          const fieldWant = cStringLiteral(Buffer.from(E.dynDesc(f.type), "utf8"));
          // An INTERNAL SLOT reads from the slot table and from nowhere
          // else: no own-data walk, no prototype, no accessor probe. The
          // failure names the RECEIVER, not the field, because the field
          // is not a key any program can see or supply — a receiver
          // carrying no slot is simply not a value this runtime built,
          // however it is spelled. Node's own answer for the same program
          // is a TypeError too ("back.isFile is not a function"), so the
          // two agree in kind; the texts differ, which is the documented
          // uncaught-report divergence.
          if (buildInternal.has(f.name)) {
            const sk = slotStorageKey(shape, f.name);
            const slotLit = cStringLiteral(Buffer.from(sk, "utf8"));
            const slotLen = Buffer.byteLength(sk, "utf8");
            d.push(`  {`);
            d.push(`    const ScrDyn *ms = scr_dyn_obj_slot_get(d, ${slotLit}, ${slotLen});`);
            d.push(fail(`    `, "record.slot", `!ms`, `NULL`, `${rel("r")}; `, INTERNAL_SLOT_WANT, `d`, `path`));
            d.push(`    r->${mangleField(f.name)} = ${childC(f.type)}(ms, path${childArg});`);
            d.push(afterChild(`    `, `${rel("r")}; `, `NULL`));
            d.push(`  }`);
            { buildBlocks.push(null); continue; }
          }
          // Width tolerance: only declared fields are looked up — extra JSON
          // keys are simply never examined (check-and-extract, not shape
          // equality). A missing field fails as "got undefined" — except
          // optional-flavored fields (undefined-armed unions), where the
          // missing key IS the undefined arm: the interned immortal
          // instance, no retain owed (rc == SIZE_MAX).
          const utag = f.type.kind === "union" ? E.undefinedArmTag(f.type) : -1;
          // A field that can hold a FUNCTION takes the binding read: an
          // inherited method comes back bound to `d`, because the record
          // field is a COPY and calling it would otherwise leave `this`
          // undefined. It answers +1, so the field's read is scoped and
          // released; every other field keeps the borrowed read.
          const bind = typeMayHoldFunc(E, f.type);
          const readFn = bind ? "scr_dyn_obj_member_get" : "scr_dyn_obj_data_get";
          const mDecl = bind ? "ScrDyn *m" : "const ScrDyn *m";
          const drop = bind ? `    scr_dyn_release(m);` : null;
          d.push(`  {`);
          d.push(`    ScrDynPath p = { path, ${keyLit}, 0 };`);
          // The OWN half of the read the field itself takes through
          // [[Get]], asked of the same receiver and stopping before the
          // prototype chain.
          //
          // No '%'-spelling test, and there used to be one. An INTERNAL
          // SLOT left this loop above (buildInternal / internalSlotFields),
          // so a field reaching this line is a KEY however it is spelled —
          // a user's own "%dtype" included, and the record-to-dyn walker
          // masks that key too. The two have to ask internalSlotFields the
          // SAME question: a key the builder never stamps and the walker
          // does mask is DEMOTED to the prototype on every crossing.
          const maskBit = ownMaskKeyBit(shape, f.name);
          const setOwnC = maskBit
            ? `r->${OWNMASK_MEMBER}[${maskBit.byte}] |= ${maskBit.bit};`
            : null;
          if (setOwnC) {
            // scr_dyn_obj_get, NOT scr_dyn_obj_data_get and not
            // scr_dyn_obj_own_data: the member table alone is the OWN and
            // ENUMERABLE set — the prototype chain is what this whole slot
            // exists to exclude, and the `hidden` table holds the
            // NON-enumerable own properties, which Object.keys does not
            // list either. It is also, exactly, the table
            // Object.keys/JSON/assign iterate when the value stays
            // checked-dynamic, so the record's key list and the dyn
            // value's cannot disagree.
            d.push(`    if (scr_dyn_obj_get(d, ${keyLit}, ${keyLen})) ${setOwnC}`);
          }
          if (soft && f.type.kind !== "dyn") {
            // The ARM form's decision, and it is the MATCHER's, not the
            // builder's — dynArmHelper's own comment says why the two
            // differ and why this half has to be the predicate's.
            if (bind) {
              // The value comes from the BINDING read below, which hands
              // an inherited method back wrapped (signature "()"); the
              // DECISION has to stay on the raw member, which is what the
              // predicate tested. The one place a matcher call survives.
              d.push(`    const ScrDyn *raw = scr_dyn_obj_data_get(d, ${keyLit}, ${keyLen});`);
              if (utag >= 0) {
                d.push(
                  `    if (raw && !${E.dynMatchHelper(f.type)}(raw)) { *ok = false; ${rel("r")}; return NULL; }`,
                );
              } else {
                d.push(
                  `    if (!raw || !${E.dynMatchHelper(f.type)}(raw)) { *ok = false; ${rel("r")}; return NULL; }`,
                );
              }
              d.push(`    ${mDecl} = ${readFn}(d, ${keyLit}, ${keyLen});`);
              if (utag >= 0 && f.type.kind === "union") {
                d.push(`    if (!m) {`);
                d.push(`      m = scr_dyn_obj_accessor_get(d, ${keyLit}, ${keyLen});`);
                d.push(afterHard(`      `, `${rel("r")}; `, `NULL`));
                d.push(`    }`);
                d.push(`    if (!m) {`);
                d.push(
                  `      r->${mangleField(f.name)} = ${E.unitInstanceRef(f.type.unionId, utag)}; /* absent key -> the undefined arm */`,
                );
                d.push(`    } else {`);
                d.push(`      r->${mangleField(f.name)} = ${E.dynCheckHelper(f.type)}(m, &p);`);
                if (drop) d.push(`  ${drop}`);
                d.push(afterHard(`      `, `${rel("r")}; `, `NULL`));
                d.push(`    }`);
              } else {
                d.push(`    if (!m) { *ok = false; ${rel("r")}; return NULL; }`);
                d.push(`    r->${mangleField(f.name)} = ${E.dynCheckHelper(f.type)}(m, &p);`);
                if (drop) d.push(drop);
                d.push(afterHard(`    `, `${rel("r")}; `, `NULL`));
              }
            } else if (utag >= 0 && f.type.kind === "union") {
              // Optional, and the two halves part company HERE: a key
              // present as DATA is what the predicate tested, so it is
              // decided softly; a key only an ACCESSOR provides is what
              // the predicate never saw, so it keeps the builder's answer
              // — including its throw.
              d.push(`    ${mDecl} = ${readFn}(d, ${keyLit}, ${keyLen});`);
              d.push(`    if (m) {`);
              d.push(`      r->${mangleField(f.name)} = ${childC(f.type)}(m, &p${childArg});`);
              d.push(afterChild(`      `, `${rel("r")}; `, `NULL`));
              d.push(`    } else {`);
              d.push(`      ScrDyn *acc = scr_dyn_obj_accessor_get(d, ${keyLit}, ${keyLen});`);
              d.push(afterHard(`      `, `${rel("r")}; `, `NULL`));
              d.push(`      if (acc) {`);
              d.push(`        r->${mangleField(f.name)} = ${E.dynCheckHelper(f.type)}(acc, &p);`);
              d.push(`        scr_dyn_release(acc);`);
              d.push(afterHard(`        `, `${rel("r")}; `, `NULL`));
              d.push(`      } else {`);
              d.push(
                `        r->${mangleField(f.name)} = ${E.unitInstanceRef(f.type.unionId, utag)}; /* absent key -> the undefined arm */`,
              );
              d.push(`      }`);
              d.push(`    }`);
            } else {
              // Required, and no accessor probe: the predicate demands the
              // key present as DATA, so an arm whose member only a getter
              // provides never matched and the probe sat behind a
              // condition that could not hold.
              d.push(`    ${mDecl} = ${readFn}(d, ${keyLit}, ${keyLen});`);
              d.push(`    if (!m) { *ok = false; ${rel("r")}; return NULL; }`);
              d.push(`    r->${mangleField(f.name)} = ${childC(f.type)}(m, &p${childArg});`);
              d.push(afterChild(`    `, `${rel("r")}; `, `NULL`));
            }
            d.push(`  }`);
            if (tmOne) d.push(`  }`);
            { buildBlocks.push(null); continue; }
          }
          // The same [[Get]]-minus-accessors read the predicate above
          // takes, and it has to be the same one for the DATA half.
          d.push(`    ${mDecl} = ${readFn}(d, ${keyLit}, ${keyLen});`);
          // ... and, ONLY when that read missed, the ACCESSOR half of
          // [[Get]] the borrow-only read above cannot answer. A field a
          // getter provides read as ABSENT: a required one threw
          // `expected string at $.a, got undefined` where Node answers the
          // getter's value, and an OPTIONAL one built the undefined arm
          // SILENTLY, which is the worse half. The probe sits on the miss
          // path alone, so a field the data read already answered runs no
          // getter and nothing that works today changes.
          d.push(`    ScrDyn *acc = NULL;`);
          d.push(`    if (!m) {`);
          d.push(`      acc = scr_dyn_obj_accessor_get(d, ${keyLit}, ${keyLen});`);
          d.push(afterHard(`      `, `${rel("r")}; `, `NULL`));
          d.push(`      m = acc;`);
          d.push(`    }`);
          // The +1 the accessor read owes, released exactly where the
          // binding read's own +1 is (and never twice: in the binding case
          // `m` IS `acc`, so `drop` is the one release).
          const dropAcc = bind ? null : `    if (acc) scr_dyn_release(acc);`;
          if (f.type.kind === "dyn") {
            // An `unknown` field: a present key passes through, a missing
            // one IS the undefined dyn value (JS's missing-property read).
            d.push(`    (void)p;`);
            d.push(
              `    r->${mangleField(f.name)} = scr_dyn_retain(m ? (ScrDyn *)m : scr_dyn_undefined());`,
            );
            if (dropAcc) d.push(dropAcc);
          } else if (utag >= 0 && f.type.kind === "union") {
            const unit = E.unitInstanceRef(f.type.unionId, utag);
            d.push(`    if (!m) {`);
            d.push(`      r->${mangleField(f.name)} = ${unit}; /* absent key -> the undefined arm */`);
            d.push(`    } else {`);
            d.push(`      r->${mangleField(f.name)} = ${E.dynCheckHelper(f.type)}(m, &p);`);
            if (drop) d.push(`  ${drop}`);
            if (dropAcc) d.push(`  ${dropAcc}`);
            d.push(`      if (scr_exc_pending()) { ${rel("r")}; return NULL; }`);
            d.push(`    }`);
          } else {
            d.push(fail(`    `, "record.field", `!m`, `NULL`, `${rel("r")}; `, fieldWant, `NULL`, `&p`));
            d.push(`    r->${mangleField(f.name)} = ${E.dynCheckHelper(f.type)}(m, &p);`);
            if (drop) d.push(drop);
            if (dropAcc) d.push(dropAcc);
            d.push(`    if (scr_exc_pending()) { ${rel("r")}; return NULL; }`);
          }
          d.push(`  }`);
          if (tmOne) d.push(`  }`);
          {
            const member = mangleField(f.name);
            buildBlocks.push({
              start: blockStart,
              end: d.length,
              base: "r",
              member,
              fieldRef: `r->${member}`,
              keyLit,
              keyLen,
              own: maskBit ?? null,
              ownForms: maskBit
                ? [{ text: `r->${OWNMASK_MEMBER}[${maskBit.byte}] |= ${maskBit.bit}`, make: (e: string) => `r->${OWNMASK_MEMBER}[${e}->byte] |= ${e}->bit` }]
                : [],
            });
          }
        }
        compressFieldRuns(d, buildBlocks);
        if (tmFields.length > 0) d.push(`  if (!sc_tm_${name}.rec) sc_tm_make_${name}(d, r);`);
        // Index-signature shapes CAPTURE undeclared keys into the overflow
        // map (width tolerance became width capture — plain shapes above
        // keep ignoring extras). dyn value types retain the checked-dynamic tree subtree
        // as-is; concrete types validate each entry with its key path.
        if (shape.indexValue) {
          const iv = shape.indexValue;
          const skip = shape.fields
            .map((f) => {
              const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
              const keyLen = Buffer.byteLength(f.name, "utf8");
              return `(e->key_len == ${keyLen} && memcmp(e->key, ${keyLit}, ${keyLen}) == 0)`;
            })
            .join(" || ");
          // `entries` is not a table of values: an own ENUMERABLE
          // ACCESSOR lives there as a position SLOT whose descriptor is in
          // `hidden` (scr_runtime.h's note). Reading `e->value` off one
          // answers the immortal slot node — the "key silently missing
          // from a JSON document" the header names — so the capture asks
          // scr_dyn_obj_entry_read, which RUNS the getter with `this`
          // bound to the receiver, reports a tombstone as a skip, and
          // reports a throwing getter as NULL with the exception pending.
          //
          // Reachable since better-sqlite3's Database and Statement began
          // arriving as VALUES: their five and five getters are own
          // enumerable accessors because Node's are, and before this
          // `(db as Record<string, unknown>)["open"]` read `undefined`
          // where Node reads `true`.
          // A VIEW over a plain object answers its undeclared keys from the object: no snapshot of them is taken
          // (viewSyncHelper takes it for the operations that walk the snapshot's slots).
          const lazy = shape.view === true && iv.kind === "dyn";
          if (lazy) {
            const same = wide || inst || jsv ? " && d == sc_orig" : "";
            d.push(`  bool sc_lazy = scr_dyn_view_lazy(d)${same};`);
            d.push(`  if (sc_lazy) scr_map_mark_unfilled(r->${OVERFLOW_MEMBER});`);
          }
          d.push(`  for (size_t i = ${lazy ? "sc_lazy ? d->v.obj.len : " : ""}0; i < d->v.obj.len; i++) {`);
          d.push(`    const ScrDynEntry *e = &d->v.obj.entries[i];`);
          if (shape.fields.length > 0) d.push(`    if (${skip}) continue;`);
          d.push(`    bool sc_esk = false;`);
          d.push(`    ScrDyn *sc_ev = scr_dyn_obj_entry_read((ScrDyn *)d, e, &sc_esk); /* +1, runs a getter */`);
          d.push(`    if (sc_esk) continue; /* a tombstone: not an own enumerable key */`);
          d.push(`    if (sc_ev == NULL) { ${rel("r")}; ${soft ? "*ok = false; " : ""}return NULL; } /* the getter threw */`);
          if (iv.kind === "dyn") {
            d.push(`    ${cDecl(iv, "ev")} = sc_ev; /* the read already owns +1 */`);
          } else {
            d.push(`    ScrDynPath p = { path, e->key, 0 };`);
            d.push(`    ${cDecl(iv, "ev")} = ${childC(iv)}(sc_ev, &p${childArg});`);
            d.push(`    scr_dyn_release(sc_ev);`);
            d.push(afterChild(`    `, `${rel("r")}; `, `NULL`));
          }
          d.push(`    ScrStr *ek = scr_str_new(e->key, e->key_len);`);
          if (iv.kind === "f64" || iv.kind === "bool") {
            d.push(
              `    scr_map_set_str_${iv.kind === "f64" ? "f64" : "bool"}(r->${OVERFLOW_MEMBER}, ek, ev);`,
            );
          } else {
            d.push(`    scr_map_set_str_ref(r->${OVERFLOW_MEMBER}, ek, ev);`);
          }
          d.push(`    scr_str_release(ek);`);
          d.push(`  }`);
        }
        if (wide || inst || jsv) d.push(`  if (sc_proj) scr_dyn_release(sc_proj);`);
        // DYN VIEW IDENTITY: a view of an object is ONE record per (object, shape), so `===`, Map and Set keys, WeakMap keys and indexOf see
        // JavaScript's one object however often it is read off (scr_dynview_canon: a later build is swapped into the registered record).
        d.push(shape.canon === true ? `  return (${cType(t).trim()})scr_dynview_canon(r, r->${VIEW_MEMBER}, (const void *)&${mangleRecordRelease(t.shapeId)}, sizeof *r, offsetof(${mangleRecordStruct(t.shapeId)}, ${VIEW_MEMBER}), ${mangleRecordRetain(t.shapeId)}_v, ${mangleRecordRelease(t.shapeId)}_v);` : `  return r;`);
        break;
      }
      case "array": {
        const elem = t.elem;
        const c = sole ? E.dynArmHelper(elem, true) : childC(elem);
        d.push(fail(`  `, "array.kind", `d->kind != SCR_DYN_ARR`, `NULL`));
        d.push(originRecover(`  `));
        // The typed array this dyn array was built from, while the two still agree element for element (scr_dyn_arr_note_source).
        const srcShape = viewElemShape(E.recordsById, elem);
        if (srcShape !== null) {
          const { retain } = vAdapters(elem);
          d.push(`  { ScrArr *sc_s = scr_dyn_arr_source_take(d, ${retain}, offsetof(${mangleRecordStruct(srcShape.id)}, ${VIEW_MEMBER})); if (sc_s != NULL) return sc_s; }`);
        }
        d.push(`  ScrArr *a = ${E.arrNewC(elem, "d->v.arr.len")};`);
        d.push(`  for (size_t i = 0; i < d->v.arr.len; i++) {`);
        d.push(`    ScrDynPath p = { path, NULL, i };`);
        d.push(`    ${cDecl(elem, "e")} = ${c}(d->v.arr.items[i], &p${childArg});`);
        d.push(afterChild(`    `, `scr_arr_release(a); `, `NULL`));
        d.push(`    scr_arr_push_${elemAccess(elem)}(a, e);`);
        d.push(`  }`);
        d.push(`  return a;`);
        break;
      }
      case "union": {
        const def = E.unionsById.get(t.unionId);
        if (!def) throw new Error(`emitter bug: dynCheck of unknown union ${t.unionId}`);
        // Arms MOST SPECIFIC FIRST, first FULL match wins (dynCheckArmOrder:
        // a record match ignores extra keys, so an arm whose field set is a
        // SUBSET of another's would shadow it in canonical order).
        //
        // An arm used to be spelled `if (sc_dm_T(d)) return union_new(i,
        // sc_dc_T(d, path))` — one walk to decide, a second to build, and
        // the builder's own refusals kept alive by an invariant that two
        // independently generated functions had to maintain between them.
        // It is ONE walk now: the arm walker decides while it builds and
        // reports a miss through `aok`, so the next arm is tried with no
        // second opinion to disagree with and nothing to keep in lockstep.
        // A THROW inside a matched arm still propagates — `aok` false with
        // an exception pending — and a union with no surviving arm still
        // ends at its own union.nomatch below, so no way to die was
        // removed.
        //
        // And the CHECKED form of a union is now that arm walker plus its
        // refusal, not a second copy of the chain. It can be, for a reason
        // that holds for unions and for nothing else: a union's refusal
        // names the UNION at the union's OWN path — `expected number |
        // string at $.items[2]` — and never the arm that got furthest, so
        // the message a wrapper writes is the message the chain wrote,
        // byte for byte. A record could not do this (its refusal names the
        // MEMBER, at the member's path) and neither could an array (the
        // element index), which is why only this branch delegates.
        //
        // Without the delegation a union reachable BOTH as an arm and
        // directly emitted the whole chain twice, and on zapo that cost
        // more C than the merge saved.
        if (!soft) {
          const a = E.dynArmHelper(t, soleValueArm(def.arms) !== null);
          d.push(`  bool ok = true;`);
          d.push(`  ${cDecl(t, "v")} = ${a}(d, path, &ok);`);
          d.push(`  if (ok) return v;`);
          d.push(`  if (scr_exc_pending()) return NULL;`);
          d.push(
            `  ${E.dcHitC(name, "union.nomatch")}${E.dcFailC()}scr_dyn_check_fail(path, ${want}, d);`,
          );
          d.push(`  return NULL;`);
          break;
        }
        const order = dynCheckArmOrder(def, (id) => E.recordsById.get(id));
        // TWO PASSES when the union carries STRING-LITERAL DISCRIMINANTS,
        // one otherwise.
        //
        // Pass 1 walks the same widest-first order, but an arm that PINS a
        // property to a literal has to match that literal too, so a
        // `remove` value stops being taken by the structurally wider `set`
        // arm whose fields it also fits. Pass 2 is the old chain verbatim:
        // a value contradicting EVERY arm's literals still lands exactly
        // where it landed before, so nothing that compiles today starts
        // throwing on a value the asserted type never described.
        //
        // Which selector wins when the two disagree: inside a pass WIDTH
        // decides, across the passes the DISCRIMINANT does. The literal
        // predicate is tested BEFORE the arm is walked rather than after,
        // which is the same answer and strictly less work: an arm whose
        // discriminant contradicts the value is no longer walked at all.
        // THE INSTANCE PASS, ahead of both: a boxed class instance takes a CLASS arm of the
        // union before any record arm gets to read it (kindgateInstanceLane). The record arm
        // is a COPY of the instance and the class arm is the instance itself, so for `Rec |
        // Hdr` the value that took the class arm before the record lane existed must keep
        // taking it, whatever order the arms are walked in. Emitted only for a union that has
        // both kinds of arm, and only in a module that has the lane.
        if (
          moduleUsesInstanceRecordLane(E.mod) &&
          def.arms.some((a) => a.kind === "record" && E.recordsById.get(a.shapeId)?.tuple !== true) &&
          def.arms.some((a) => a.kind === "object" && !isDynErrorClass(a.className))
        ) {
          d.push(`  if (d->kind == SCR_DYN_OBJINST) {`);
          order.forEach((i) => {
            const arm = def.arms[i]!;
            if (arm.kind !== "object" || isDynErrorClass(arm.className)) return;
            const a = E.dynArmHelper(arm);
            const rc = vAdapters(arm);
            d.push(`    { bool aok = true;`);
            d.push(`      ${cDecl(arm, "av")} = ${a}(d, path, &aok);`);
            d.push(
              `      if (aok) return ${uc.newRef(t, i, `av`, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))};`,
            );
            d.push(`      if (scr_exc_pending()) { *ok = false; return NULL; } }`);
          });
          d.push(`  }`);
        }
        // THE SOLE RECORD ARM WITH A FUNCTION MEMBER (`BindOpts | undefined`): there is no sibling arm for a
        // signature to tell apart, so an object takes the arm through the CHECKED record walker, whose function
        // members adapt a callable of another signature (the arm walker below stops at the exact one) and whose
        // refusals name the member.
        const soleRecordFn = soleRecordArmWithFuncMember(def, E.recordsById, E.unionsById);
        if (soleRecordFn !== null) {
          const arm = def.arms[soleRecordFn]!;
          const rc = vAdapters(arm);
          d.push(`  if (d->kind == SCR_DYN_OBJ) {`);
          d.push(`    ${cDecl(arm, "av")} = ${E.dynCheckHelper(arm)}(d, path);`);
          d.push(`    if (scr_exc_pending()) { *ok = false; return NULL; }`);
          d.push(`    return ${uc.newRef(t, soleRecordFn, `av`, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))};`);
          d.push(`  }`);
        }
        const passes = unionHasDiscrim(def) ? [true, false] : [false];
        for (const withLits of passes) {
          order.forEach((i) => {
            const arm = def.arms[i]!;
            // No dyn value is a Date or a named stdlib handle: the arm can
            // never be taken, so it is not walked (dynNeverArm).
            if (dynNeverArm(arm)) return;
            const lits = withLits ? armDiscrimLits(def, i) : {};
            const litTest = Object.keys(lits).length > 0 ? `${dynLitHelper(E, lits)}(d)` : null;
            // PASS 1 is the discriminant pass: a RECORD arm that pins no literal is left to pass 2. Walked here it would take, by width alone, a value
            // whose literal discriminant names a narrower sibling (an all-optional catch-all such as zapo's Proto.IMessage is the widest arm of
            // WaSendMessageContent and matched every `{ type: 'text', text }` before the `text` arm was tried, so the guard that followed threw the
            // stranded-arm TypeError). A value no literal arm claims still reaches pass 2, the old chain verbatim.
            if (withLits && litTest === null && arm.kind === "record") return;
            if (arm.kind === "undefinedT" || arm.kind === "nullT") {
              // A matched unit arm builds nothing: the result is THE interned
              // immortal instance (rc == SIZE_MAX — RC entry points and the
              // collector both skip it, so no retain is owed). The kind test
              // is inline because the whole of the predicate for these two
              // arms WAS that kind test. Parsed JSON never matches the
              // undefined one (no undefined in JSON text — a MISSING record
              // key builds it in the record builder above), but the
              // undefined dyn value can arrive from `unknown`
              // index-signature overflows.
              const k = arm.kind === "nullT" ? "SCR_DYN_NULL" : "SCR_DYN_UNDEF";
              const test = litTest ? `d->kind == ${k} && ${litTest}` : `d->kind == ${k}`;
              d.push(`  if (${test}) {`);
              d.push(`    return ${E.unitInstanceRef(t.unionId, i)};`);
              d.push(`  }`);
              return;
            }
            const a = E.dynArmHelper(arm, sole && soleValueArm(def.arms) !== null);
            d.push(litTest ? `  if (${litTest}) {` : `  {`);
            d.push(`    bool aok = true;`);
            d.push(`    ${cDecl(arm, "av")} = ${a}(d, path, &aok);`);
            if (arm.kind === "f64") {
              d.push(`    if (aok) return ${uc.newF64(t, i, `av`)};`);
            } else if (arm.kind === "bool") {
              d.push(`    if (aok) return ${uc.newBool(t, i, `av`)};`);
            } else {
              const rc = vAdapters(arm);
              d.push(
                `    if (aok) return ${uc.newRef(t, i, `av`, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))};`,
              );
            }
            d.push(`    if (scr_exc_pending()) { *ok = false; return NULL; }`);
            d.push(`  }`);
          });
        }
        // ── the FUNCTION-ADAPT pass ───────────────────────────────────
        //
        // A LAST pass, over the func arms only, matching a callable by
        // KIND and wrapping it in the arm's adapter. It runs after every
        // exact pass above, and that ORDER is the whole soundness
        // argument: a value boxed from an arm's own type has already
        // taken that arm by signature, so `{a: () => number} | {a: () =>
        // string}` still tells its two arms apart for every value that
        // was ever one of them. What reaches here is a function whose
        // signature is NONE of the arms', which the chain used to end on
        // with `expected function | undefined at $.x, got function` — a
        // refusal that named neither signature and was, for an
        // undefined-armed OPTIONAL member, simply wrong: `f ?? g` on a
        // present function is not a missing member.
        //
        // The widening this adds is exactly the one dynCheckHelper's own
        // func case already makes for a DIRECTLY targeted func slot (its
        // "anything else wraps in the per-target adapter"), which is why
        // an optional `(sql: string) => Row` field could be filled from
        // `unknown` and a required one could not. The adapter validates
        // per call — a callee that answers the wrong shape throws the
        // path-annotated TypeError at the CALL, never a wrong value.
        //
        // Ambiguity is resolved by canonical arm order and is reachable
        // only for a union with TWO adaptable func arms and a value that
        // is neither: the first arm wins and its adapter throws at the
        // call if the callee disagrees. A refusal moved, not a wrong
        // answer introduced.
        {
          const adaptArms = order.filter((i) => {
            const arm = def.arms[i]!;
            return (
              arm.kind === "func" &&
              canAdaptDynFuncTo(arm, (id) => E.recordsById.get(id), (id) => E.unionsById.get(id))
            );
          });
          for (const i of adaptArms) {
            const arm = def.arms[i]! as IrType & { kind: "func" };
            const adapter = dynFuncAdapterHelper(E, arm);
            const rc = vAdapters(arm);
            d.push(`  if (d->kind == SCR_DYN_FUNC) { /* adapt to arm ${i}: ${typeKey(arm)} */`);
            d.push(`    ScrClosure *ad = scr_closure_new((void *)&${adapter}, 2);`);
            d.push(`    ad->caps[0] = scr_box_new(SCR_BOX_FUNC); /* TRACED — the ring closes here */`);
            d.push(`    scr_box_set_ref(ad->caps[0], scr_closure_retain(scr_dyn_fn_clo(d)));`);
            d.push(`    ad->caps[1] = scr_box_new(SCR_BOX_F64); /* the call descriptor: owns nothing */`);
            d.push(`    scr_box_set_thunk(ad->caps[1], scr_dyn_fn_thunk(d));`);
            d.push(`    scr_dyn_fn_share_props(ad, d); /* the adapter is the same function to JS: one own-property table */`);
            d.push(
              `    return ${uc.newRef(t, i, `ad`, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))};`,
            );
            d.push(`  }`);
          }
        }
        // No arm survived. The refusal belongs to the CHECKED form above,
        // which is the only caller that has a message to write; here the
        // union simply reports the miss and the caller tries its own next
        // arm.
        d.push(`  *ok = false;`);
        d.push(`  return NULL;`);
        break;
      }
      case "func": {
        // The checked-dynamic function boundary, OUT direction: a
        // non-function kind fails like any dynCheck; an IDENTICAL boxed
        // signature (the interned typeKey — same key ⇔ same IR type ⇔
        // same ABI) unwraps the closure directly (identity preserved:
        // `mustCall(fn)` handed back to a slot of fn's own type IS fn's
        // wrapper, retained); anything else wraps in the per-target
        // adapter closure, which keeps the two things it needs from the
        // dyn value SEPARATELY: the CLOSURE in a FUNC box (caps[0]) and
        // that closure's thunk in a scalar box (caps[1]).
        //
        // It kept the whole ScrDyn in ONE untraced obj-box until now.
        // ScrDyn carries no cycle header, so that edge was invisible to
        // the collector — and one invisible strong reference is all trial
        // deletion needs to declare a dead ring externally referenced. A
        // listener registered through this adapter had rc 2 (the emitter
        // registry's traced `orig` and the adapter's untraced dyn),
        // markGray reached one of them, scan saw rc > 0 and blackened the
        // whole subgraph: the client graph behind the listener leaked. A
        // FUNC box is traced by construction and a function pointer owns
        // nothing and closes no ring, so both edges are now accounted.
        // NON-adaptable targets have no adapter to wrap in: exact unwrap
        // or the path-annotated TypeError (the frontend's unwrap-only
        // cast semantics — only a value boxed from the slot's own type
        // can honestly fill it).
        const sigLit = cStringLiteral(Buffer.from(key, "utf8"));
        if (soft) {
          // The ARM form is the PREDICATE's rule and stops at the exact
          // signature: the adapter below would make every function fit
          // every function arm, so `{a: () => number} | {a: () => string}`
          // would take arm 0 for a string-returning value and only throw
          // later, inside the adapter, with the union already wearing the
          // wrong tag. Behind a match the adapter branch was unreachable
          // anyway — the predicate had already demanded this strcmp.
          d.push(`  (void)path;`);
          d.push(
            `  if (d->kind != SCR_DYN_FUNC || strcmp(scr_dyn_fn_sig(d), ${sigLit}) != 0) { *ok = false; return NULL; }`,
          );
          d.push(`  return scr_closure_retain(scr_dyn_fn_clo(d));`);
          break;
        }
        // An ENGINE function (a callback the embedded engine hands a typed parameter, a method of an engine-built object) is a
        // function value too: box it so its call is the engine's, then take the ordinary adapter path below.
        if (moduleUsesEngineFn(E.mod)) {
          d.push(`  if (scr_dyn_isl_is_function(d)) { /* an engine function */`);
          d.push(`    ScrDyn *sc_jf = scr_dyn_isl_fn_box(d);`);
          d.push(`    ${cType(t)} sc_jr = ${name}(sc_jf, path);`);
          d.push(`    scr_dyn_release(sc_jf);`);
          d.push(`    return sc_jr;`);
          d.push(`  }`);
        }
        d.push(fail(`  `, "func.kind", `d->kind != SCR_DYN_FUNC`, `NULL`));
        d.push(`  if (strcmp(scr_dyn_fn_sig(d), ${sigLit}) == 0) return scr_closure_retain(scr_dyn_fn_clo(d));`);
        // A TARGET with a SPELLED rest slot (`(...args: unknown[]) => R`)
        // whose boxed signature is not the same one: the adapter's single
        // parameter IS the packed array, and the thunk it forwards to
        // wants POSITIONAL arguments — so the pack has to be SPREAD, with
        // the array's runtime LENGTH deciding the argument count. The
        // adapter's own argument vector is a fixed-size C array sized from
        // the target's arity, so it cannot express that; the pack's items
        // ARE a positional vector, though, so the spread costs one call
        // (scr_dyn_thunk_apply) and no allocation. That works when the
        // pack is the WHOLE argument list -- the `(...args: unknown[])`
        // shape, which is every rest slot the checked-dynamic tier can
        // spell. A rest behind FIXED parameters would have to prepend them
        // into a fresh array, and a TYPED pack is not a dyn array at all;
        // both refuse.
        //
        // It used to hand the whole pack over as argument ZERO: a boxed
        // `(a, b) => …` reached through a `(...args: unknown[]) => void`
        // cast bound `a` to the array's toString ("x,7") and `b` to
        // undefined, at exit 0 with nothing said.
        if ((t.restIn !== true || dynRestApplyable(t)) &&
            canAdaptDynFuncTo(t, (id) => E.recordsById.get(id), (id) => E.unionsById.get(id))) {
          const adapter = dynFuncAdapterHelper(E, t);
          d.push(`  {`);
          // An engine function (or bound engine method) crossing again is the adapter it crossed as: remembered by the engine value.
          const engineFn = moduleUsesEngineFn(E.mod);
          if (engineFn) {
            d.push(`    ScrClosure *sc_hit = scr_dyn_fn_adapter_find(d, (const void *)&${adapter});`);
            d.push(`    if (sc_hit != NULL) return sc_hit;`);
          }
          d.push(`    ScrClosure *a = scr_closure_new((void *)&${adapter}, ${engineFn ? 3 : 2});${engineFn ? " /* caps[2]: the identity table's sentinel */" : ""}`);
          d.push(`    a->caps[0] = scr_box_new(SCR_BOX_FUNC); /* TRACED — the ring closes here */`);
          d.push(`    scr_box_set_ref(a->caps[0], scr_closure_retain(scr_dyn_fn_clo(d)));`);
          d.push(`    a->caps[1] = scr_box_new(SCR_BOX_F64); /* the call descriptor: owns nothing */`);
          d.push(`    scr_box_set_thunk(a->caps[1], scr_dyn_fn_thunk(d));`);
          d.push(`    scr_dyn_fn_share_props(a, d); /* the adapter is the same function to JS: one own-property table */`);
          if (engineFn) d.push(`    scr_dyn_fn_adapter_remember(d, (const void *)&${adapter}, a);`);
          d.push(`    return a;`);
          d.push(`  }`);
        } else {
          const w = t.restIn === true
            ? cStringLiteral(Buffer.from(
                `function with a rest parameter behind fixed ones (only a value boxed at the identical signature '${key}' can fill it — the pack would have to be prepended to the fixed arguments)`,
                "utf8",
              ))
            : want;
          d.push(
            `  ${E.dcHitC(name, t.restIn === true ? "func.restpack" : "func.noadapt")}${E.dcFailC()}scr_dyn_check_fail(path, ${w}, d);`,
          );
          d.push(`  return NULL;`);
        }
        break;
      }
      default: {
        // Runtime HANDLE targets: a tag-checked reference unwrap (+1 —
        // identity, no copy; the runtime throws the path-annotated
        // TypeError on any other kind or tag). No union arm can be one:
        // the match predicate refused these kinds outright, so the arm
        // form refuses them in exactly the same place and with the same
        // shape of message.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h && (!soft || t.kind === "date")) {
          // A DATE arm (the one handle admitted as a union arm): the arm form
          // pre-tests the match predicate verbatim, so the unbox cannot fail.
          if (soft) d.push(`  if (!scr_dyn_handle_is(d, ${h.tag})) { *ok = false; return NULL; }`);
          d.push(t.kind === "procStream" ? `  return (double)(uintptr_t)scr_dyn_handle_unbox(d, ${h.tag}, path, ${want});` : `  return (${cType(t).trim()})scr_dyn_handle_unbox(d, ${h.tag}, path, ${want});`);
          break;
        }
        if (h && soft) {
          // A union ARM / nested leaf: the tag test decides, the unbox cannot
          // then fail (the same retained reference the hard form answers).
          // procStream's arm value is a double: its miss answers 0, not a null pointer.
          d.push(`  if (!scr_dyn_handle_is(d, ${h.tag})) { *ok = false; return ${t.kind === "procStream" ? "0" : "NULL"}; }`);
          d.push(t.kind === "procStream" ? `  return (double)(uintptr_t)scr_dyn_handle_unbox(d, ${h.tag}, path, ${want});` : `  return (${cType(t).trim()})scr_dyn_handle_unbox(d, ${h.tag}, path, ${want});`);
          break;
        }
        throw new Error(`emitter bug: ${soft ? "dynArm" : "dynCheck"} of non-JSON type ${t.kind}`);
      }
    }
  }

/** The emitted static→dyn converter for one type:
   * `static ScrDyn *sc_td_<n>(<T> v)` — build a fresh dyn value from a
   * static one (+1), DEEP-COPYING composites (a dyn value never aliases
   * static storage — the jsMarshal stance; bytes are the ONE exception,
   * see the `bytes` arm). Domain: the JSON-safe kinds
   * plus undefined-armed unions (the undefined arm becomes the undefined
   * dyn singleton) and index-signature records (whose overflow entries
   * copy over). The operand is borrowed. Never throws. */
  /** The CONVERSION TABLE a boxed typed Map/Set carries (`ScrDynMapOps`,
   * scr_runtime.h): the adapters that let the dyn side drive the map's
   * static slots. Returns `&sc_mo_N`, or `NULL` when a key or value type has
   * no dyn form (no table: the box keeps the loud ladder).
   *
   * Every adapter is a one-liner over the walkers the type already has: the
   * to-dyn walker (slot -> dyn), the soft ARM walker (a probe that does not
   * fit the key type is a MISS, not an error) and the hard checked builder
   * (a STORE that does not fit throws the path-annotated TypeError). A slot is
   * the double's bits, 0/1, or the pointer, exactly as the ScrMap stores it. */
  export function dynMapOpsHelper(E: CEmitter, t: IrType): string {
    if (t.kind !== "map" && t.kind !== "set") throw new Error("emitter bug: map ops of a non-map");
    const key = `ops:${typeKey(t)}`;
    const existing = E.toDynFns.get(key);
    if (existing) return existing;
    const kt = t.kind === "map" ? t.key : t.elem;
    const vt = t.kind === "map" ? t.value : null;
    const getRec = (id: string) => E.recordsById.get(id);
    const getUni = (id: string) => E.unionsById.get(id);
    const drivable = (x: IrType): boolean =>
      canConvertToDyn(x, getRec, getUni) && canDynCheckTo(x, getRec, getUni);
    if (!drivable(kt) || (vt !== null && !drivable(vt))) {
      E.toDynFns.set(key, "NULL");
      return "NULL";
    }
    const n = E.toDynFns.size;
    const name = `&sc_mo_${n}`;
    E.toDynFns.set(key, name);
    const slotToVal = (x: IrType, s: string): string =>
      x.kind === "f64" ? `scr_mslot_to_f64(${s})` : x.kind === "bool" ? `(${s} != 0)` : `(${cType(x).trim()})(uintptr_t)${s}`;
    const valToSlot = (x: IrType, v: string): string =>
      x.kind === "f64" ? `scr_mslot_from_f64(${v})` : x.kind === "bool" ? `(uint64_t)(${v} ? 1 : 0)` : `(uint64_t)(uintptr_t)${v}`;
    const defs: string[] = [];
    const protos: string[] = [];
    const fn = (sig: string, body: string[]): void => {
      protos.push(`${E.link}${sig};`);
      defs.push(`${E.link}${sig} {`, ...body, `}`, ``);
    };
    fn(`ScrDyn *sc_mk_${n}(uint64_t s)`, [`  return ${E.toDynHelper(kt)}(${slotToVal(kt, "s")});`]);
    if (vt !== null) fn(`ScrDyn *sc_mv_${n}(uint64_t s)`, [`  return ${E.toDynHelper(vt)}(${slotToVal(vt, "s")});`]);
    fn(`bool sc_mp_${n}(const ScrDyn *d, uint64_t *out)`, [
      `  bool ok = true;`,
      `  ${cDecl(kt, "v")} = ${E.dynArmHelper(kt)}(d, NULL, &ok);`,
      `  if (!ok) return false;`,
      `  *out = ${valToSlot(kt, "v")};`,
      `  return true;`,
    ]);
    fn(`bool sc_mc_${n}(const ScrDyn *d, uint64_t *out)`, [
      `  ${cDecl(kt, "v")} = ${E.dynCheckHelper(kt)}(d, NULL);`,
      `  if (scr_exc_pending()) return false;`,
      `  *out = ${valToSlot(kt, "v")};`,
      `  return true;`,
    ]);
    const kRel = isRefCounted(kt) ? vAdapters(kt).release : null;
    if (kRel !== null) fn(`void sc_md_${n}(uint64_t s)`, [`  ${kRel}((void *)(uintptr_t)s);`]);
    if (vt !== null) {
      fn(`bool sc_mx_${n}(const ScrDyn *d, uint64_t *out)`, [
        `  ${cDecl(vt, "v")} = ${E.dynCheckHelper(vt)}(d, NULL);`,
        `  if (scr_exc_pending()) return false;`,
        `  *out = ${valToSlot(vt, "v")};`,
        `  return true;`,
      ]);
    }
    E.walkerProtos.push(...protos);
    E.walkerDefs.push(...defs);
    E.walkerData(
      `extern const ScrDynMapOps sc_mo_${n};`,
      `${E.link}const ScrDynMapOps sc_mo_${n} = { sc_mk_${n}, ${vt !== null ? `sc_mv_${n}` : "NULL"}, sc_mp_${n}, sc_mc_${n}, ` +
        `${kRel !== null ? `sc_md_${n}` : "NULL"}, ${vt !== null ? `sc_mx_${n}` : "NULL"} }; /* dyn map ops ${typeKey(t)} */`,
    );
    return name;
  }

  export function toDynHelper(E: CEmitter, t: IrType): string {
    const key = typeKey(t);
    const existing = E.toDynFns.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_td", key, E.toDynFns.size);
    E.toDynFns.set(key, name);
    const sig = `${E.link}ScrDyn *${name}(${cDecl(t, "v")})`;
    E.walkerProtos.push(`${sig}; /* to-dyn ${key} */`);
    const d: string[] = [`${sig} { /* to-dyn ${key} */`];
    switch (t.kind) {
      case "f64":
        d.push(`  return scr_dyn_new_num(v);`);
        break;
      case "bool":
        d.push(`  return scr_dyn_new_bool(v);`);
        break;
      case "string":
        d.push(`  return v->rc >= 2u ? scr_dyn_new_str_conv(v) : scr_dyn_new_str(v); /* retains v; a string held once cannot have another box: one load and compare, no call into the cache */`);
        break;
      case "undefinedT":
        // A bare unit field (`x: undefined` in a record — the tls
        // options-record's explicit-absent member): the dyn unit value.
        d.push(`  (void)v; return scr_dyn_retain(scr_dyn_undefined());`);
        break;
      case "nullT":
        d.push(`  (void)v; return scr_dyn_new_null();`);
        break;
      case "object":
        // %Error keeps the checked-dynamic tree's ERROR ENCODING ({%error,
        // name, message, code?}), the representation every caught value
        // and rejection reason already arrives as.
        // Every builtin error converts through the SAME call: the encoding
        // records the name and the identity edge records the class, so a
        // %TypeError going in comes back a %TypeError.
        if (isDynErrorClass(t.className)) {
          d.push(`  return scr_dyn_from_error(v);`);
          break;
        }
        // Every other class instance boxes BY REFERENCE — no copy, so the
        // dyn value and the static one are the same object and a write
        // through either is seen by both (the bytes arm's aliasing, for
        // the same reason: one representation, not two). The descriptor
        // carries the class's own RC pair, so the box's +1 is the
        // ordinary one and the operand stays borrowed.
        // A per-evaluation STATIC SIDE boxes as a class VALUE: a function
        // object that holds the evaluation (scr_dyn_new_evalclass).
        if (EVAL_STATIC_CLASSES.has(t.className)) {
          d.push(`  return scr_dyn_new_evalclass(v, &${E.dynClassDesc(t.className)});`);
          break;
        }
        d.push(`  return scr_dyn_new_objinst(v, &${E.dynClassDesc(t.className)});`);
        break;
      case "classval":
        // A CLASS VALUE boxes as the class's one function object
        // (scr_dyn_class_value resolves the descriptor from the class
        // object's preorder position). The descriptor of the static type's
        // class -- and so of every descendant, which `classval:C` may hold --
        // is interned here so the registry the lookup reads has it.
        E.dynClassDesc(t.className);
        d.push(`  return scr_dyn_class_value(v);`);
        break;
      case "dyn":
        // A dyn member of a converting composite (a dyn record field): the
        // dyn value passes through by reference — already a dyn, already
        // immutable-through-copies.
        d.push(`  return scr_dyn_retain(v);`);
        break;
      case "bigint":
        // The digits, RETAINED rather than copied. Sharing is
        // unobservable here in a way it is not for arrays and records: a
        // bigint is immutable, so there is no write through either side
        // for the other to miss. The constructor lives in the GATED
        // bigint unit (it installs the ops table the always-linked dyn
        // core dispatches through), which is sound because a program
        // that can reach this line necessarily uses bigint and therefore
        // links that unit.
        d.push(`  return scr_dyn_from_big(v);`);
        break;
      case "bytes":
        // bytes<u8> → the checked-dynamic tree's bytes kind, payload SHARED
        // by reference. A typed array is the one composite whose two
        // representations are the SAME object — ScrBytes is refcounted and
        // already aliasable (the `backing` view chain) — so the boundary
        // has no reason to copy, and copying is observably wrong: JS's
        // `write(val, buf, pos) { buf[pos] = val }` writes the CALLER's
        // buffer. Retaining keeps the deep-copy stance's ownership
        // contract (the operand stays borrowed) and adds Node's aliasing.
        // bytes<buf> (ArrayBuffer) shares that argument exactly — same
        // ScrBytes, same aliasing, so `new Uint8Array(buf)` taken on
        // either side sees the other's writes — and lands in its OWN dyn
        // kind rather than this one. Not a stylistic split: an
        // ArrayBuffer has no length, no indices and no elements, and
        // every reader of SCR_DYN_BYTES assumes all three.
        {
          const bk = DYN_BYTES_KINDS.get(t.elem);
          if (!bk) throw new Error(`emitter bug: to-dyn of bytes<${t.elem}>`);
          d.push(bk.dk === "ARRBUF"
            ? `  return scr_dyn_new_arrbuf_ref(v);`
            : `  return scr_dyn_new_bytes_ref(v);`);
        }
        break;
      case "map":
      case "set":
        // A Map/Set boxes BY REFERENCE — the same ScrMap, retained, so a
        // write through either side is seen by both (the bytes and
        // instance arms' aliasing, for the same reason: one
        // representation, not two). The second argument is the interned
        // typeKey of THIS type, the static literal that makes the box's
        // matcher and its unwrap exact; see the kind's comment in
        // scr_runtime.h for the Map<string,number>/Set<string> collision
        // that makes it necessary rather than tidy.
        {
          const ops = dynMapOpsHelper(E, t);
          d.push(
            ops === "NULL"
              ? `  return scr_dyn_new_map_ref(v, ${cStringLiteral(Buffer.from(key, "utf8"))});`
              : `  return scr_dyn_new_map_ops(v, ${cStringLiteral(Buffer.from(key, "utf8"))}, ${ops});`,
          );
        }
        break;
      case "record": {
        const shape = E.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`emitter bug: to-dyn of unknown shape ${t.shapeId}`);
        // CYCLE-CAPABLE shapes guard the deep copy: a cyclic value has no
        // finite dyn copy, so enter TRAPS on re-entry (SEMANTICS.md — Node
        // shares the reference instead of copying).
        // VIEW GRANT: a view converts to the OBJECT it is a view of - the same object, not a copy.
        if (!shape.tuple && shape.view === true) {
          d.push(`  if (v->${VIEW_MEMBER}) return scr_rec_view_cross(v->${VIEW_MEMBER});`);
        }
        const cyclicRec = E.traceAdapterC(t) !== null;
        if (cyclicRec) d.push(`  scr_dyn_from_enter(v);`);
        if (shape.tuple) {
          // A tuple converts as the JSON ARRAY it is everywhere else.
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          d.push(`  ScrDyn *d = scr_dyn_new_arr();`);
          for (const f of byIndex) {
            d.push(`  scr_dyn_arr_push(d, ${E.toDynHelper(f.type)}(v->${mangleField(f.name)}));`);
          }
          if (cyclicRec) d.push(`  scr_dyn_from_leave();`);
          d.push(`  return d;`);
          break;
        }
        // A shape the frontend interned from a BUILTIN carries how Node
        // RENDERS it (IrRecordShape.builtin). Both halves already existed
        // in the dyn encoding and neither was ever set from a record:
        // null_proto is Object.create(null)'s flag, and `cname` is the
        // name `new F()` copies onto its instances and scr_insp_dyn
        // already prints as the `F { ... }` prefix.
        // ...and on an ARMED shape the claim is asked of the INSTANCE
        // (nullProtoRule / nullProtoCondC), not folded away for the whole
        // shape. It used to be folded away, and that was a silent PASS:
        // a module that also MATERIALISES this shape out of a dynamic
        // value armed it, the whole shape stopped claiming a null
        // prototype, and `deepStrictEqual(os.userInfo(), {…the same five
        // members…})` compared EQUAL where Node throws — because
        // scr_assert.c's own-object arm gates on ScrDyn.null_proto first.
        // Mask byte 0 carries the source object's answer
        // (OWNMASK_SRC_NULL_PROTO), so both kinds of instance are right:
        // a runtime-built one keeps the claim, a crossed one answers about
        // its own source. Nothing here can leave null_proto set behind a
        // live [[Prototype]] either — a crossed instance whose source had
        // a chain reports false, and scr_dyn_obj_set_proto now retracts
        // the flag as well, so the two fields cannot disagree.
        {
          const rule = nullProtoRule(shape);
          d.push(
            rule.kind === "const"
              ? rule.value
                ? `  ScrDyn *d = scr_dyn_new_obj_null_proto();`
                : `  ScrDyn *d = scr_dyn_new_obj();`
              : `  ScrDyn *d = scr_dyn_new_obj_flavor(${nullProtoCondC(shape, "v")});`,
          );
        }
        if (shape.builtin?.ctorName) {
          d.push(`  scr_dyn_obj_set_ctor_name(d, ${cStringLiteral(Buffer.from(shape.builtin.ctorName, "utf8"))});`);
        }
        // The INHERITED half of an armed shape's members, built lazily and
        // linked as the fresh object's [[Prototype]] at the end (see the
        // per-field arm below). NULL whenever the value carried no
        // inherited member, which is every record built anywhere but a
        // crossing - those emit nothing extra at all.
        if (shape.ownmask) d.push(`  ScrDyn *sc_proto = NULL;`);
        // Keys insert in DECLARED order — the dyn object's insertion order
        // is observable (Object.keys/for-in over checked-dynamic values,
        // dyn JSON), so it must be JS's (SEMANTICS.md 36's stance, same as
        // the JSON writer above).
        //
        // Fields declaredOrder OMITS are INTERNAL SLOTS and go to
        // scr_dyn_obj_set_slot, not into the member table. They used to be
        // appended to `entries` after the visible keys, deliberately, "so a
        // record→dyn→record round trip keeps their data" — a real
        // requirement met in the one place that could not hold it, because
        // `entries` IS Object.keys, for-in, spread, Object.assign,
        // Object.entries, JSON.stringify, structuredClone and
        // util.inspect at once. Measured: a Dirent through `unknown`
        // listed "%dtype" on thirteen surfaces and printed
        // {"name":…,"parentPath":…,"%dtype":1}. The slot table keeps the
        // round trip and answers none of them — and, in the other
        // direction, a user object that merely SPELLS "%dtype" carries no
        // slot, so it is no longer mistaken for a Dirent.
        {
          const byName = new Map(shape.fields.map((f) => [f.name, f]));
          // An ACCESSOR-carrying shape (accessorShapeCrosses, the converter's
          // gate) lists its FULL literal order, so each accessor sits where it
          // is declared among the data keys. Its %get:/%set: slots are not
          // internal slots: they become one accessor property each below.
          const accShape = shapeHasAccessorSlots(shape);
          const accProps = new Set(accShape ? shape.fields.map((f) => accessorSlotProp(f.name)?.prop).filter((p): p is string => p !== undefined) : []);
          const order = accShape ? accessorKeyOrderOf(shape) : (shape.declaredOrder ?? shape.fields.map((f) => f.name));
          const internal = new Set(internalSlotFields(shape).filter((n) => accessorSlotProp(n) === null));
          const dynFieldsFor = (order: string[], withInternal = true): { name: string; type: IrType }[] => [
            ...order.map((n) => byName.get(n) ?? (accProps.has(n) ? { name: n, type: VOID } : undefined)).filter((f): f is { name: string; type: IrType } => f !== undefined),
            ...(withInternal ? shape.fields.filter((f) => internal.has(f.name)) : []),
          ];
          const fillFor = (ord: string[], withInternal = true): void => {
          const dynFields = dynFieldsFor(ord, withInternal);
          // The members every value of this shape certainly has: a field that cannot be absent, is a plain key (not an internal slot, a
          // symbol-keyed member or an accessor) and is not filtered through a source's own-key mask. The table is sized for exactly
          // those once, instead of doubling up to the next power of two; members beyond them still grow as before.
          if (!shape.ownmask && !accShape) {
            const certain = dynFields.filter(
              (f) => !internal.has(f.name) && !f.name.startsWith("__@") && !isUndefinedArmedUnion(f.type, (id) => E.unionsById.get(id)),
            ).length;
            if (certain >= 2) d.push(`  scr_dyn_obj_reserve(d, ${certain});`);
          }
          // Each member's emitted block, so a run of interchangeable ones becomes one loop over a table (field-loop.ts). A member that takes one of the
          // special paths below (accessor, internal slot, symbol key) is a null entry: it ends a run.
          const fieldBlocks: (FieldBlock | null)[] = [];
          for (const f of dynFields) {
            const blockStart = d.length;
            const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
            const keyLen = Buffer.byteLength(f.name, "utf8");
            if (accProps.has(f.name) && !byName.has(f.name)) {
              // An ACCESSOR property: the getter and setter closures boxed
              // like any func field (a dyn function value that owns its
              // closure), installed through the runtime's accessor define,
              // which BORROWS both halves and records the key's position.
              // An absent half is the undefined singleton, so a one-sided
              // accessor reads and writes exactly as the static record does.
              const getF = shape.fields.find((x) => x.name === `%get:${f.name}`);
              const setF = shape.fields.find((x) => x.name === `%set:${f.name}`);
              const gx = getF && getF.type.kind === "func" ? dynFuncFieldBoxC(E, getF.type, `v->${mangleField(getF.name)}`, getF.name) : "NULL";
              const sx = setF && setF.type.kind === "func" ? dynFuncFieldBoxC(E, setF.type, `v->${mangleField(setF.name)}`, setF.name) : "NULL";
              d.push(`  {`);
              d.push(`    ScrDyn *sc_g = ${gx};`);
              d.push(`    ScrDyn *sc_s = ${sx};`);
              d.push(`    scr_dyn_obj_define_accessor(d, ${keyLit}, ${keyLen}, sc_g ? sc_g : scr_dyn_undefined(), sc_s ? sc_s : scr_dyn_undefined(), true, true);`);
              d.push(`    if (sc_g) scr_dyn_release(sc_g);`);
              d.push(`    if (sc_s) scr_dyn_release(sc_s);`);
              d.push(`  }`);
              { fieldBlocks.push(null); continue; }
            }
            // THE ABSENT SLOT IS NOT READABLE, so the whole per-field
            // emission has to sit BEHIND the question rather than compute
            // the value and ask afterwards. On a shape a literal COMPLETED
            // a required field of, that slot holds the allocator's zero -
            // NULL for a record - and the converter below dereferences it
            // before any mask test runs. Measured: `const u: unknown = bag`
            // over a two-of-three-filled bag was an ACCESS VIOLATION, not a
            // wrong key list.
            //
            // Folds away everywhere else. A shape with no completion emits
            // no guard at all, so a crossing-armed shape's C is unchanged
            // byte for byte, and its clear bit still means "inherited" and
            // still demotes below.
            const liveBit = shape.reqabsent === true ? ownMaskKeyBit(shape, f.name) : null;
            const liveAt = d.length;
            // toDynExprC, not the converter directly: a FUNCTION field boxes
            // through the closure path (anonymous — the static name is gone
            // by the time a field flows through here), which the per-type
            // converter has no case for.
            const fv = f.type.kind === "func"
              ? dynFuncFieldBoxC(E, f.type, `v->${mangleField(f.name)}`, f.name)
              : toDynExprC(E, f.type, `v->${mangleField(f.name)}`);
            // An UNDEFINED-ARMED field's key exists exactly when its
            // run-time tag is not the undefined arm — the same rule the
            // frontend's interned keys helper writes for a record RECEIVER
            // (recordKeysArrayCall's tag test). Setting it unconditionally
            // answered the shape's declared field list instead of the
            // value's own keys: `{a: 1}` widened to `object` listed
            // "a,b,c", and Object.values/entries aborted in the boundary
            // validator on the undefined it then had to walk. The
            // presence-gated store is the whole fix, and it is spelled as a
            // DIFFERENT function rather than a rule inside scr_dyn_obj_set
            // because a checked-dynamic object really can hold an
            // undefined-valued key.
            // Fields declaredOrder OMITS are INTERNAL SLOTS and leave before
            // any of this: not JS keys at all, so they take neither the
            // undefined-arm rule nor the own-key mask, and
            // scr_dyn_obj_set_slot keeps the record-to-dyn-to-record round
            // trip (Dirent's %dtype) without putting them in the member
            // table.
            //
            // THIS TEST USED TO READ f.name.startsWith("%") ON THIS BRANCH,
            // and internalSlotFields is not the same test spelled another
            // way - it is the STRICTER one, and the difference is a real
            // program. A user's own { "%dtype": 7, name: "n" } IS in its
            // shape's declaredOrder, so it is an ordinary key and has to
            // take the mask like any other; the spelling test exempted it,
            // which would have written it unconditionally and re-listed an
            // INHERITED "%dtype" as own after a crossing - this block's own
            // defect, surviving in the one namespace nobody would look at.
            //
            // The slot travels under its STORAGE key, which is the Node
            // symbol description when the shape names one (slotStorageKey,
            // ir/nodes.ts) and the field name otherwise. That is a question
            // about WHERE the cell lives, and the exemption above is still
            // internalSlotFields and nothing else: the two questions look
            // alike and are not, which is the defect the merge above
            // describes, one namespace over.
            if (internal.has(f.name)) {
              const sk = slotStorageKey(shape, f.name);
              const slotLit = cStringLiteral(Buffer.from(sk, "utf8"));
              const slotLen = Buffer.byteLength(sk, "utf8");
              d.push(`  scr_dyn_obj_set_slot(d, ${slotLit}, ${slotLen}, ${fv}); /* internal slot: no key */`);
              { fieldBlocks.push(null); continue; }
            }
            // A SYMBOL-KEYED member (`[Symbol.asyncDispose]`, spelled
            // `__@name@id` by the mapper): the dyn tree has string keys only,
            // and Object.keys / JSON / for-in never list a symbol key, so the
            // member rides the hidden non-enumerable table under its internal
            // name. An absent optional one is simply not there.
            if (f.name.startsWith("__@") && liveBit === null) {
              d.push(`  scr_dyn_obj_set_symkey(d, ${keyLit}, ${keyLen}, ${fv}, ${isUndefinedArmedUnion(f.type, (id) => E.unionsById.get(id)) ? "true" : "false"});`);
              { fieldBlocks.push(null); continue; }
            }
            const setBase = isUndefinedArmedUnion(f.type, (id) => E.unionsById.get(id))
              ? `scr_dyn_obj_set_present_lit(d, ${keyLit}, ${keyLen}, sc_fv);`
              : `scr_dyn_obj_set_lit(d, ${keyLit}, ${keyLen}, sc_fv);`;
            const bit = ownMaskKeyBit(shape, f.name);
            if (!bit) {
              d.push(
                isUndefinedArmedUnion(f.type, (id) => E.unionsById.get(id))
                  ? `  scr_dyn_obj_set_present_lit(d, ${keyLit}, ${keyLen}, ${fv});`
                  : `  scr_dyn_obj_set_lit(d, ${keyLit}, ${keyLen}, ${fv});`,
              );
            } else {
              // The crossing MATERIALISES the key list, so it is the last
              // place the source object's own keys can still be told from
              // the shape's declared field list. An instance a dynCheck
              // builder wrote carries the answer in its mask; every other
              // instance falls through to the undefined-arm rule, which is
              // the line above, unchanged.
              //
              // AND AN INHERITED MEMBER IS NOT DELETED, IT IS DEMOTED. The
              // first cut dropped it, which made Object.keys right and
              // broke every READ on the far side: zapo's own app-state sync
              // lost its keys and a receipt read threw "expected object |
              // undefined at $, got object", because a member the source
              // carried on its prototype simply stopped existing once the
              // value crossed. JS does not lose it — "x as T" is the
              // identity and [[Get]] still walks the chain — so the
              // conversion rebuilds that chain: own members become KEYS of
              // the fresh object, inherited ones become members of a
              // PROTOTYPE object linked behind it (scr_dyn_obj_set_proto,
              // one of the runtime's five set_proto call sites and the only
              // one a crossing reaches). Object.keys, JSON, hasOwn and
              // assign iterate the own entries and see exactly the own set;
              // [[Get]], "in" and the next dynCheck walk the chain and find
              // the value, which is what JavaScript answers.
              const m = `v->${OWNMASK_MEMBER}`;
              d.push(`  {`);
              d.push(`    ScrDyn *sc_fv = ${fv};`);
              d.push(`    if (${m}[0]) {`);
              d.push(`      if (${m}[${bit.byte}] & ${bit.bit}) {`);
              d.push(`        scr_dyn_obj_set_lit(d, ${keyLit}, ${keyLen}, sc_fv);`);
              d.push(`      } else if (sc_fv != NULL && sc_fv->kind != SCR_DYN_UNDEF) {`);
              if (shape.srcproto) {
                // The SOURCE's own chain still answers this member, so
                // linking it below is the whole demotion and there is
                // nothing to synthesise. That is what keeps [[Prototype]]
                // IDENTITY: two crossed values of one shape share one
                // prototype object, which is what deepStrictEqual compares
                // and what Node answers.
                d.push(`        if (scr_dyn_proto_has(v->${SRCPROTO_MEMBER}, ${keyLit}, ${keyLen})) {`);
                d.push(`          scr_dyn_release(sc_fv); /* the source's own chain carries it */`);
                d.push(`        } else {`);
                // A member the source carried as a NON-ENUMERABLE own
                // property is on neither table: not an own key, and not on
                // the chain either. Dropping it would lose a value, so it
                // is demoted the old way and the source's chain is linked
                // BEHIND the synthesised object.
                d.push(`          if (sc_proto == NULL) sc_proto = scr_dyn_new_obj(); /* not on the source's chain */`);
                d.push(`          scr_dyn_obj_set_lit(sc_proto, ${keyLit}, ${keyLen}, sc_fv);`);
                d.push(`        }`);
              } else {
                // A shape armed for OPTIONAL members only (no crossing built
                // it, so no source chain exists) has no inherited members to
                // demote: a value in the slot under a clear bit is a member
                // whose bit nobody set, and demoting it would lose the key.
                // It is own.
                d.push(`        scr_dyn_obj_set_lit(d, ${keyLit}, ${keyLen}, sc_fv); /* no chain: a slot value is own */`);
              }
              d.push(`      } else {`);
              d.push(`        scr_dyn_release(sc_fv); /* absent on the source object entirely */`);
              d.push(`      }`);
              d.push(`    } else {`);
              d.push(`      ${setBase}`);
              d.push(`    }`);
              d.push(`  }`);
            }
            if (liveBit) {
              const m = `v->${OWNMASK_MEMBER}`;
              d.splice(
                liveAt,
                0,
                `  if (!(${m}[0] & ${OWNMASK_COMPLETED}) || (${m}[${liveBit.byte}] & ${liveBit.bit})) { /* ${f.name}: the completed literal may never have written this slot */`,
              );
              d.push(`  }`);
            }
            {
              const mm = `v->${OWNMASK_MEMBER}`;
              const member = mangleField(f.name);
              fieldBlocks.push(
                liveBit
                  ? null
                  : {
                      start: blockStart,
                      end: d.length,
                      base: "v",
                      member,
                      fieldRef: `v->${member}`,
                      keyLit,
                      keyLen,
                      own: bit ?? null,
                      ownForms: bit ? [{ text: `${mm}[${bit.byte}] & ${bit.bit}`, make: (e: string) => `${mm}[${e}->byte] & ${e}->bit` }] : [],
                    },
              );
            }
          }
          compressFieldRuns(d, fieldBlocks);
          };
          // One fill per key order. A shape every construction agrees on has one (its declaredOrder); a shape with several
          // (IrRecordShape.keyOrders) inserts the keys in the order the instance was built in.
          // A shape with a KEY LIST (IrRecordShape.keyList) inserts the keys the construction wrote, then the ones written
          // after it in the order they were first written.
          const fillListed = (ord: string[]): void => {
            if (!shape.keyList) { fillFor(ord); return; }
            const late = (n: string): boolean => {
              const ft = byName.get(n)?.type;
              if (isIntegerKeyName(n)) return false;
              if (ft !== undefined && shape.keyListAll === true) return !internal.has(n) && !accProps.has(n);
              return ft !== undefined && ft.kind === "union" && E.undefinedArmTag(ft) >= 0;
            };
            const lateNames: string[] = [];
            for (const n of ord) {
              const f = byName.get(n);
              if (!f || !late(n)) continue;
              lateNames.push(n);
            }
            for (const f of shape.fields) if (!ord.includes(f.name) && late(f.name) && !f.name.startsWith("__@") && !f.name.startsWith("%")) lateNames.push(f.name);
            // No key written late (the usual instance): the construction-order code alone.
            if (lateNames.length > 0) {
              d.push(`  if (v->${KEYLIST_MEMBER}[0] == 0) {`);
              fillFor(ord, true);
              d.push(`  } else {`);
            }
            for (const n of ord) {
              if (lateNames.includes(n)) {
                d.push(`  if (!scr_ord_has_i(v->${KEYLIST_MEMBER}, ${shape.fields.findIndex((x) => x.name === n)})) {`);
                fillFor([n], false);
                d.push(`  }`);
              } else fillFor([n], false);
            }
            if (lateNames.length > 0) {
              d.push(`  for (size_t sc_li = 1; sc_li <= v->${KEYLIST_MEMBER}[0]; sc_li++) {`);
              d.push(`    switch (v->${KEYLIST_MEMBER}[sc_li]) {`);
              for (const n of lateNames) {
                d.push(`    case ${shape.fields.findIndex((x) => x.name === n)}: {`);
                fillFor([n], false);
                d.push(`      break;`, `    }`);
              }
              d.push(`    default: break;`, `    }`, `  }`);
            }
            // The internal slots last, as the unlisted path does.
            const internalOnly = shape.fields.filter((f) => internal.has(f.name));
            if (internalOnly.length > 0) fillFor([], true);
            if (lateNames.length > 0) d.push(`  }`);
          };
          if (!shape.keyOrders) {
            fillListed(order);
          } else {
            d.push(`  switch (v->${KEYIX_MEMBER}) {`);
            shape.keyOrders.forEach((ko, i) => {
              d.push(`  ${i === shape.keyOrders!.length - 1 ? "default" : `case ${i}`}: {`);
              fillListed(ko);
              d.push(`    break;`, `  }`);
            });
            d.push(`  }`);
          }
        }
        if (shape.indexValue) {
          const iv = shape.indexValue;
          const m = `v->${OVERFLOW_MEMBER}`;
          // JS OWN-KEY order (integer-like keys ascending first) — the same
          // enumeration Object.keys and the JSON writer answer.
          d.push(`  {`);
          d.push(`    ScrArr *ks = scr_map_keys_js_order_all(${m});`);
          d.push(`    for (size_t i = 0; i < ks->len; i++) {`);
          d.push(`      ScrStr *k = (ScrStr *)scr_arr_get_ref(ks, (double)i);`);
          if (iv.kind === "f64" || iv.kind === "bool") {
            d.push(`      ${cDecl(iv, "sv")} = 0;`);
            d.push(`      scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(${m}, k, &sv);`);
            d.push(`      scr_dyn_obj_set_member(d, k->data, k->len, scr_dyn_new_${iv.kind === "f64" ? "num" : "bool"}(sv));`);
          } else if (iv.kind === "dyn") {
            // get_str_ref returns +1 — exactly the ownership obj_set takes.
            d.push(`      scr_dyn_obj_set_member(d, k->data, k->len, (ScrDyn *)scr_map_get_str_ref(${m}, k));`);
          } else {
            d.push(`      ${cDecl(iv, "e")} = (${cType(iv).trim()})scr_map_get_str_ref(${m}, k);`);
            d.push(`      scr_dyn_obj_set_member(d, k->data, k->len, ${E.toDynHelper(iv)}(e));`);
            d.push(`      ${releaseCallC(iv, "e")};`);
          }
          d.push(`      scr_str_release(k);`);
          d.push(`    }`);
          // A granted destination's markers replay the SOURCE's key order.
          d.push(`    scr_dyn_obj_apply_key_order(d, ks);`);
          d.push(`    scr_arr_release(ks);`);
          d.push(`  }`);
        }
        // The [[Prototype]] link, once, after every member has been placed:
        // scr_dyn_obj_set_proto RETAINS, so the builder's own +1 is
        // released here and the chain is owned by `d` alone.
        if (shape.ownmask) {
          d.push(`  if (sc_proto != NULL) {`);
          if (shape.srcproto) {
            // The SOURCE's chain goes BEHIND the synthesised object, so a
            // member that was on neither the member table nor the chain
            // (a non-enumerable own property) is still reachable AND every
            // inherited one still resolves to the one object it came from.
            d.push(`    if (v->${SRCPROTO_MEMBER} != NULL) scr_dyn_obj_set_proto(sc_proto, v->${SRCPROTO_MEMBER});`);
          }
          d.push(`    scr_dyn_obj_set_proto(d, sc_proto); /* the members the source only INHERITED */`);
          d.push(`    scr_dyn_release(sc_proto);`);
          if (shape.srcproto) {
            // ...and with nothing synthesised the chain IS the source's,
            // one object, which is what restores [[Prototype]] identity.
            d.push(`  } else if (v->${SRCPROTO_MEMBER} != NULL) {`);
            d.push(`    scr_dyn_obj_set_proto(d, v->${SRCPROTO_MEMBER}); /* the SOURCE's own chain, one object */`);
          }
          d.push(`  }`);
        }
        // VIEW GRANT, PROMOTION: once the record has crossed into a dynamic slot it IS the object it crossed as
        // (JavaScript has one), so its `%view` now names that object: the callee's writes are the caller's
        // reads, and casting the object back yields a view of it again.
        if (shape.view === true) {
          d.push(`  scr_rec_view_promote(&v->${VIEW_MEMBER}, d);`);
        }
        if (cyclicRec) d.push(`  scr_dyn_from_leave();`);
        d.push(`  return d;`);
        break;
      }
      case "array": {
        const elem = t.elem;
        // Cycle-capable arrays guard the deep copy like records above.
        const cyclicArr = E.traceAdapterC(t) !== null;
        if (cyclicArr) d.push(`  scr_dyn_from_enter(v);`);
        d.push(`  ScrDyn *d = scr_dyn_new_arr();`);
        d.push(`  if (v->len > 1) scr_dyn_arr_reserve(d, v->len); /* the length is known: one allocation, no doubling */`);
        d.push(`  for (size_t i = 0; i < v->len; i++) {`);
        // A HOLE crosses as the dyn array's hole (the absent node), not as undefined.
        if (elem.kind !== "bool") d.push(`    if (scr_arr_slot_is_hole(v, i)) { scr_dyn_arr_push_slot(d, scr_dyn_retain(scr_dyn_absent())); continue; }`);
        if (elem.kind === "f64") {
          d.push(`    scr_dyn_arr_push(d, scr_dyn_new_num(scr_arr_get_f64(v, (double)i)));`);
        } else if (elem.kind === "bool") {
          d.push(`    scr_dyn_arr_push(d, scr_dyn_new_bool(scr_arr_get_bool(v, (double)i)));`);
        } else {
          d.push(`    ${cDecl(elem, "e")} = (${cType(elem).trim()})scr_arr_get_ref(v, (double)i);`);
          d.push(`    scr_dyn_arr_push(d, ${E.toDynHelper(elem)}(e));`);
          d.push(`    ${releaseCallC(elem, "e")};`);
        }
        d.push(`  }`);
        // Every element of a view shape is now a view of d's own items: remember `v`, so the cast back hands out this array instead of a new one.
        if (viewElemShape(E.recordsById, elem) !== null) d.push(`  scr_dyn_arr_note_source(d, v);`);
        if (cyclicArr) d.push(`  scr_dyn_from_leave();`);
        d.push(`  return d;`);
        break;
      }
      case "union": {
        const def = E.unionsById.get(t.unionId);
        if (!def) throw new Error(`emitter bug: to-dyn of unknown union ${t.unionId}`);
        d.push(`  switch (${uc.tag(t.unionId, `v`)}) {`);
        def.arms.forEach((arm, i) => {
          if (arm.kind === "undefinedT") {
            d.push(`  case ${i}: return scr_dyn_retain(scr_dyn_undefined());`);
          } else if (arm.kind === "nullT") {
            d.push(`  case ${i}: return scr_dyn_new_null();`);
          } else if (arm.kind === "f64") {
            d.push(`  case ${i}: return scr_dyn_new_num_sh(${uc.getF64(t.unionId, `v`)});`);
          } else if (arm.kind === "bool") {
            d.push(`  case ${i}: return scr_dyn_new_bool(${uc.getBool(t.unionId, `v`)});`);
          } else if (arm.kind === "string") {
            // The string arm boxes through the shared-empty form: a padded parameter list is hundreds of thousands of the same "".
            d.push(`  case ${i}: return scr_dyn_new_str_sh((ScrStr *)${uc.peek(t.unionId, `v`)});`);
          } else if (isBlobArm(arm)) {
            // The arm holds the Blob's own dyn value.
            d.push(`  case ${i}: return scr_dyn_retain((ScrDyn *)${uc.peek(t.unionId, `v`)});`);
          } else if (arm.kind === "func") {
            // A boxable function arm crosses through the checked-dynamic
            // function boundary (the dynFrom func special case, sans name).
            d.push(`  case ${i}: return ${dynFuncBoxHelper(E, arm)}((ScrClosure *)${uc.peek(t.unionId, `v`)}, NULL, NULL);`);
          } else if (arrayTypeHasLiveView(arm)) {
            // An array arm is the SAME array its other holders name (a map
            // value read out as \`T[] | undefined\`, a field): record the origin
            // so the dyn copy is a live view of it (scr_json.c, "live array
            // views"), exactly as the dynFrom crossing does.
            const { retain, release } = vAdapters(arm);
            const tk = cStringLiteral(Buffer.from(typeKey(arm), "utf8"));
            d.push(`  case ${i}: { ${cType(arm).trim()} sc_a = (${cType(arm).trim()})${uc.peek(t.unionId, `v`)}; return ${originMarkC(E, arm, `${E.toDynHelper(arm)}(sc_a)`, "sc_a", tk, retain, release)}; }`);
          } else {
            d.push(`  case ${i}: return ${E.toDynHelper(arm)}((${cType(arm).trim()})${uc.peek(t.unionId, `v`)});`);
          }
        });
        d.push(`  default: ${E.badTagAbortC()};`);
        d.push(`  }`);
        break;
      }
      case "promise": {
        // Promises box by REFERENCE (SCR_DYN_PROMISE — identity is the
        // promise): promise<dyn> carries its ScrPromise directly (the
        // payload is already a dyn value); any other inner boxes an
        // ADAPTER promise whose settle callback converts the payload
        // (rejections copy raw inside the runtime's cb-waiter machinery).
        if (t.inner.kind === "dyn") {
          d.push(`  return scr_dyn_new_promise(v);`);
          break;
        }
        d.push(`  return scr_dyn_new_promise_adapting(v, &${promiseDynAdapterHelper(E, t.inner)});`);
        break;
      }
      case "func":
        // A function ELEMENT of an array or index-signature value (a
        // `Function[]`, a record of closures): the same checked-dynamic
        // function box a record field or union arm gets. Only a signature
        // canBoxFuncIntoDyn admits reaches here (canConvertToDyn's array
        // and index-value rules ask), so the box is callable, not stranded.
        d.push(`  return ${dynFuncBoxHelper(E, t)}(v, NULL, NULL);`);
        break;
      default: {
        // Runtime HANDLE kinds box by REFERENCE (identity — no copy):
        // scr_dyn_new_handle retains the borrowed operand through the
        // tag's installed ops.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          d.push(t.kind === "procStream" ? `  return scr_proc_stream_box(v);` : `  return scr_dyn_new_handle(v, ${h.tag});`);
          break;
        }
        throw new Error(`emitter bug: to-dyn of unsupported type ${t.kind}`);
      }
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The checked-dynamic tree-promise settle adapter for one fulfillment payload type:
   * `static void sc_pda_<n>(ScrPromise *dst, ScrPromise *src)` — read
   * src's fulfilled payload by its compile-time kind, convert it to a dyn
   * value, and fulfill dst with it (scr_dyn_new_promise_adapting's
   * callback; rejections never reach an adapter — the runtime copies them
   * raw). Interned per inner typeKey. */
  export function promiseDynAdapterHelper(E: CEmitter, inner: IrType): string {
    const key = typeKey(inner);
    const existing = E.promiseDynAdapters.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_pda", key, E.promiseDynAdapters.size);
    E.promiseDynAdapters.set(key, name);
    const sig = `${E.link}void ${name}(ScrPromise *dst, ScrPromise *src)`;
    E.walkerProtos.push(`${sig}; /* dyn-box settle adapter for promise<${key}> */`);
    const d: string[] = [`${sig} { /* dyn-box settle adapter for promise<${key}> */`];
    const fulfill = (expr: string) =>
      `  scr_promise_fulfill_ref(dst, ${expr}, scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);`;
    switch (inner.kind) {
      case "void":
      case "undefinedT":
        d.push(`  (void)src;`);
        d.push(fulfill(`scr_dyn_retain(scr_dyn_undefined())`));
        break;
      case "nullT":
        d.push(`  (void)src;`);
        d.push(fulfill(`scr_dyn_new_null()`));
        break;
      case "f64":
        d.push(fulfill(`scr_dyn_new_num(scr_promise_payload_f64(src))`));
        break;
      case "bool":
        d.push(fulfill(`scr_dyn_new_bool(scr_promise_payload_bool(src))`));
        break;
      case "string":
        d.push(`  ScrStr *s = scr_promise_payload_str(src);`);
        d.push(`  ScrDyn *dv = scr_dyn_new_str(s); /* retains s */`);
        d.push(`  scr_str_release(s);`);
        d.push(fulfill(`dv`));
        break;
      default: {
        // Ref-payload inners (records, arrays, bytes, %Error, unions,
        // nested promises, handles): extract (+1 via the stored retain),
        // convert through the shared to-dyn spelling, release the extract.
        d.push(`  ${cDecl(inner, "pv")} = (${cType(inner).trim()})scr_promise_payload_as(src, ${inner.kind === "dyn" ? "SCR_REPR_DYN" : "SCR_REPR_TYPED"});`);
        d.push(`  ScrDyn *dv = ${toDynExprC(E, inner, "pv")};`);
        if (isRefCounted(inner)) d.push(`  ${releaseCallC(inner, "pv")};`);
        d.push(fulfill(`dv`));
        break;
      }
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/* ── the checked-dynamic function boundary (nodes.ts) ─────────────────
   * Three interned per-signature helpers:
   *
   *   sc_dfk_<n> — the CALL THUNK a dyn-boxed closure carries: validate
   *   each dyn argument into the declared param type (JS arity: extras
   *   ignored, missing args are the undefined dyn value — a param type
   *   the undefined value fails checks throws the path-annotated
   *   TypeError), call through the closure, convert the result back to a
   *   dyn value (+1).
   *
   *   sc_dfb_<n> — the BOX builder dynFrom emits: a fresh SCR_DYN_FUNC
   *   node carrying the retained closure, the thunk, the arity, the
   *   interned signature key (typeKey — dynCheck's exact-unwrap fast
   *   path), and the best-effort name.
   *
   *   sc_dfa_<n> — the ADAPTER a func-targeted dynCheck wraps a
   *   NON-identical boxed signature in: a closure of the TARGET type
   *   whose body converts each typed argument INTO dyn, calls the boxed
   *   thunk, and validates the dyn result into the target's return type.
   */

/** The dyn argument spelling of one static value (thunk results, adapter
   * arguments): dyn passes through (+1 via retain — callers own the
   * result uniformly), funcs box (anonymous — the static name is gone by
   * the time a value flows through an adapter; SEMANTICS.md), everything
   * else rides the toDyn converter. `expr` is BORROWED in every arm. */
  /** The converters of a live view of an array of UNIONS (ScrDynElemOps): the element's box into dyn, the soft
   * match that says a dyn value can be held, and the checked unboxing. `NULL` when the union cannot be both
   * boxed and checked (the crossing then stays the plain copy it was). Emitted once per union type. */
  export function viewElemOpsC(E: CEmitter, arr: IrType): string {
    if (arr.kind !== "array" || arr.elem.kind !== "union") return "NULL";
    const u = arr.elem;
    const getRec = (id: string) => E.recordsById.get(id);
    const getUni = (id: string) => E.unionsById.get(id);
    if (!canConvertToDyn(u, getRec, getUni) || !canDynCheckTo(u, getRec, getUni)) return "NULL";
    const key = typeKey(u);
    const memo = E.viewElemOps.get(key);
    if (memo !== undefined) return `&${memo}`;
    const name = E.namer.name("sc_velem", key, E.viewElemOps.size);
    E.viewElemOps.set(key, name);
    const ct = cType(u).trim();
    E.walkerProtos.push(`static const ScrDynElemOps ${name}; /* live view of ${key}[] */`);
    E.walkerDefs.push(
      `static ScrDyn *${name}_box(void *s) { return ${E.toDynHelper(u)}((${ct})s); }`,
      `static bool ${name}_fits(const ScrDyn *v) { return ${E.dynMatchHelper(u)}(v); }`,
      `static void *${name}_unbox(const ScrDyn *v) { return (void *)${E.dynCheckHelper(u)}(v, NULL); }`,
      `static const ScrDynElemOps ${name} = { ${name}_box, ${name}_fits, ${name}_unbox };`,
      ``,
    );
    return `&${name}`;
  }

  /** The sync of a VIEW's snapshot (recordViewSync): read the object again with the checked builder and exchange the
   * fresh contents in. Emitted once per shape; a no-op on a record that is not a view. */
  export function viewSyncHelper(E: CEmitter, shapeId: string): string {
    const memo = E.viewSyncs.get(shapeId);
    if (memo !== undefined) return memo;
    const name = E.namer.name("sc_vsync", shapeId, E.viewSyncs.size);
    E.viewSyncs.set(shapeId, name);
    const st = mangleRecordStruct(shapeId);
    E.walkerProtos.push(`static void ${name}(${st} *r);`);
    const dc = E.dynCheckHelper({ kind: "record", shapeId });
    const shape = E.recordsById.get(shapeId)!;
    const fill: string[] = [];
    if (shape.indexValue?.kind === "dyn") {
      const keys = shape.fields.map((f) => cStringLiteral(Buffer.from(f.name, "utf8")));
      if (keys.length > 0) {
        E.walkerProtos.push(
          `static const char *const ${name}_k[] = { ${keys.join(", ")} };`,
          `static const uint32_t ${name}_l[] = { ${shape.fields.map((f) => Buffer.byteLength(f.name, "utf8")).join(", ")} };`,
        );
      }
      const tables = keys.length > 0 ? `${name}_k, ${name}_l` : "NULL, NULL";
      fill.push(`  if (scr_dyn_view_lazy(r->${VIEW_MEMBER})) scr_dyn_view_fill(r->${OVERFLOW_MEMBER}, r->${VIEW_MEMBER}, ${tables}, ${keys.length});`);
    }
    E.walkerDefs.push(
      `static void ${name}(${st} *r) { /* refresh the view's snapshot of ${shapeId} */`,
      `  if (!r->${VIEW_MEMBER} || scr_recsrc_is(r->${VIEW_MEMBER})) return; /* a struct view has no snapshot to refresh */`,
      `  ${st} *t = ${dc}(r->${VIEW_MEMBER}, NULL);`,
      `  if (!t) return; /* the read threw: the exception is pending */`,
      `  scr_rec_swap_body(r, t, sizeof *r);`,
      ...fill,
      `  ${mangleRecordRelease(shapeId)}(t);`,
      `}`,
      ``,
    );
    return name;
  }

/** `<map>_src(view)`: the source a view slot boxes under the pair's map (recordSrcIs/Of), emitted only for a pair some node asks. */
export function recSrcSourceC(E: CEmitter, srcShapeId: string, viewShapeId: string, conv?: readonly { field: string; fn: string }[]): string {
  const map = recSrcMapC(E, srcShapeId, viewShapeId, conv);
  const fn = `${map}_src`;
  const proto = `static void *${fn}(ScrDyn *v);`;
  if (!E.walkerProtos.includes(proto)) {
    E.walkerProtos.push(proto);
    E.walkerDefs.push(`static void *${fn}(ScrDyn *v) { return scr_recsrc_src(v, &${map}); }`, ``);
  }
  return fn;
}

  /** STRUCT VIEW: the static ScrRecSrcMap of the pair (source shape -> target shape), emitted once per pair. For each target
   * field (shape order) the byte offset of the same field in the source struct, the source's own-key mask offset and each
   * field's mask byte and bit, the source's retain and release, and the two dynamic copies a struct view hands out where it must
   * (snapshot: a read-only copy for enumeration, JSON and inspect; cross: what the source itself becomes when it crosses
   * into a dynamic slot, a copy that remembers its origin). */
export function recSrcMapC(E: CEmitter, srcShapeId: string, shapeId: string, conv: readonly { field: string; fn: string }[] = []): string {
    const key = `${srcShapeId}->${shapeId}`;
    const memo = E.recSrcMaps.get(key);
    if (memo !== undefined) return memo;
    const name = E.namer.name("sc_rsm", key, E.recSrcMaps.size);
    E.recSrcMaps.set(key, name);
    // A CLASS source ("%class:<Name>"): the instance struct's data fields at their own offsets, a method slot (a target field the
    // class holds no field for) at -1, no own-key mask.
    const classSrc = srcShapeId.startsWith("%class:") ? (E.mod.classes ?? []).find((c) => c.name === srcShapeId.slice(7)) : undefined;
    if (srcShapeId.startsWith("%class:") && classSrc === undefined) throw new Error(`emitter bug: struct view over unknown class ${srcShapeId}`);
    const from = classSrc === undefined ? E.recordsById.get(srcShapeId) : undefined;
    const to = E.recordsById.get(shapeId);
    if ((classSrc === undefined && !from) || !to) throw new Error(`emitter bug: struct view over unknown shapes ${key}`);
    const st = classSrc !== undefined ? mangleClassStruct(classSrc.name) : mangleRecordStruct(srcShapeId);
    const srcT: IrType = classSrc !== undefined ? { kind: "object", className: classSrc.name } : { kind: "record", shapeId: srcShapeId };
    const { retain, release } = vAdapters(srcT);
    const tk = cStringLiteral(Buffer.from(typeKey(srcT), "utf8"));
    const bits = to.fields.map((f) => (from === undefined ? null : ownMaskKeyBit(from, f.name)));
    // A source that cannot become a dynamic value (a member that is a platform object) has no copy to hand out: the map carries
    // no converters and the runtime refuses the surface that asks for one.
    const boxable = canConvertToDyn(srcT, (id) => E.recordsById.get(id), (id) => E.unionsById.get(id));
    E.walkerProtos.push(
      ...(boxable ? [`static ScrDyn *${name}_snap(void *p);`, `static ScrDyn *${name}_cross(void *p);`] : []),
      `static const ScrRecSrcMap ${name};`,
    );
    E.walkerDefs.push(
      `static const long long ${name}_off[] = { ${to.fields.map((f) => (classSrc !== undefined && !classSrc.fields.some((x) => x.name === f.name) ? "-1" : conv.some((c) => c.field === f.name) ? "-1" : `(long long)offsetof(${st}, ${mangleField(f.name)})`)).join(", ") || "0"} };`,
    ...convertersC(E, name, st, from, to, conv),
    ...edgesC(E, name, srcT, from, to, conv),
      `static const unsigned char ${name}_ob[] = { ${bits.map((x) => (x ? x.byte : 0)).join(", ") || "0"} };`,
      `static const unsigned char ${name}_obit[] = { ${bits.map((x) => (x ? x.bit : 0)).join(", ") || "0"} };`,
    ...(boxable ? [
        `static ScrDyn *${name}_snap(void *p) { return ${toDynExprC(E, srcT, `(${st} *)p`)}; }`,
        `static ScrDyn *${name}_cross(void *p) { return ${originMarkC(E, srcT, toDynExprC(E, srcT, `(${st} *)p`), "p", tk, retain, release)}; }`,
      ] : []),
      `static const ScrRecSrcMap ${name} = { ${to.fields.length}, ${name}_off, ${from !== undefined && from.ownmask === true ? `(long long)offsetof(${st}, ${OWNMASK_MEMBER})` : "-1"}, ${name}_ob, ${name}_obit, ${retain}, ${release}, ${boxable ? `${name}_snap, ${name}_cross` : "NULL, NULL"}, ${conv.length > 0 ? `${name}_refresh, ${name}_drop` : "NULL, NULL"}, ${name}_edges, ${name}_gcdrop };`,
      `static ${mangleRecordStruct(shapeId)} *${name}_view(void *p) { /* the one view of this source in this shape */`,
      `  ${mangleRecordStruct(shapeId)} *r = (${mangleRecordStruct(shapeId)} *)scr_recsrc_find(p, &${name});`,
      `  if (r != NULL) return ${vAdapters({ kind: "record", shapeId }).retain}((void *)r);`,
      `  r = ${mangleRecordNew(shapeId)}();`,
      `  r->${VIEW_MEMBER} = scr_recsrc_box(p, &${name});`,
      `  scr_recsrc_register(r, p, &${name});`,
      `  return r;`,
      `}`,
      ``,
    );
    E.walkerProtos.push(`static ${mangleRecordStruct(shapeId)} *${name}_view(void *p);`);
    return name;
  }

  /** The refresh and drop functions of a pair's converted fields (ScrRecSrcMap). */
function convertersC(E: CEmitter, name: string, st: string, from: IrRecordShape | undefined, to: IrRecordShape, conv: readonly { field: string; fn: string }[]): string[] {
  if (conv.length === 0 || from === undefined) return [];
  const rows = conv.map((c) => {
    const idx = to.fields.findIndex((f) => f.name === c.field);
    const src = from.fields.find((f) => f.name === c.field)!.type;
    const dst = to.fields[idx]!.type;
    return { c, idx, dst, s: vAdapters(src), d: vAdapters(dst), self: vAdapters({ kind: "record", shapeId: from.id }) };
  });
  return [
    `static void ${name}_refresh(const ScrRecSrc *r, size_t idx, void *own) {`,
    `  ${st} *s = (${st} *)r->src;`,
    `  switch (idx) {`,
    ...rows.flatMap(({ c, idx, dst, s, d, self }) => [
      `  case ${idx}: {`,
      `    void *cur = (void *)s->${mangleField(c.field)};`,
      `    if (cur == r->seen[${idx}]) return;`,
      `    ${cDecl(dst, "v")} = ${mangleFunction(c.fn)}((${st} *)${self.retain}(s));`,
      `    void *old = *(void **)own, *was = r->seen[${idx}];`,
      `    *(void **)own = (void *)v;`,
      `    r->seen[${idx}] = cur != NULL ? ${s.retain}(cur) : NULL;`,
      `    if (old != NULL) ${d.release}(old);`,
      `    if (was != NULL) ${s.release}(was);`,
      `    return;`,
      `  }`,
    ]),
    `  default: return;`,
    `  }`,
    `}`,
    `static void ${name}_drop(void **seen) {`,
    ...rows.map(({ idx, s }) => `  if (seen[${idx}] != NULL) ${s.release}(seen[${idx}]);`),
    `}`,
  ];
}

/** What the struct view's box holds, split for the cycle collector (ScrRecSrcMap edges and gcdrop). */
function edgesC(E: CEmitter, name: string, srcT: IrType, from: IrRecordShape | undefined, to: IrRecordShape, conv: readonly { field: string; fn: string }[]): string[] {
  const traced = (t: IrType): boolean => (t.kind === "record" && E.tracedShapes.has(`record:${t.shapeId}`)) || (t.kind === "object" && E.tracedShapes.has(`object:${t.className}`));
  const held = [
    { v: "r->src", t: srcT },
    ...conv.map((c) => ({ v: `r->seen[${to.fields.findIndex((f) => f.name === c.field)}]`, t: from!.fields.find((f) => f.name === c.field)!.type })),
  ];
  return [
    `static void ${name}_edges(const ScrRecSrc *r, ScrTraceVisit visit, void *ctx) {`,
    `  (void)r; (void)visit; (void)ctx;`,
    ...held.filter((h) => traced(h.t)).map((h) => `  if (${h.v} != NULL) visit(${h.v}, ctx);`),
    `}`,
    `static void ${name}_gcdrop(const ScrRecSrc *r) {`,
    `  (void)r;`,
    ...held.filter((h) => !traced(h.t)).map((h) => `  if (${h.v} != NULL) ${vAdapters(h.t).release}(${h.v});`),
    `}`,
  ];
}

/** scr_dyn_origin_mark over an array crossing, with the converters a union-element array needs. */
  export function originMarkC(E: CEmitter, t: IrType, conv: string, obj: string, tk: string, retain: string, release: string, own = false): string {
    const sfx = own ? "_own" : "";
    if (t.kind === "array" && t.elem.kind === "union") {
      const ops = viewElemOpsC(E, t);
      return `scr_dyn_origin_mark_elem${sfx}(${conv}, (void *)${obj}, ${tk}, ${retain}, ${release}, ${ops})`;
    }
    // An origin that is a cycle node (a record or class of a traced shape) is flagged at birth, so the collector follows the copy -> origin edge.
    const traced = (t.kind === "record" && E.tracedShapes.has(`record:${t.shapeId}`)) || (t.kind === "object" && E.tracedShapes.has(`object:${t.className}`));
    return `scr_dyn_origin_mark${traced ? "_t" : sfx}(${conv}, (void *)${obj}, ${tk}, ${retain}, ${release})`;
  }

  /** A class FIELD read as dyn: the converter's copy, marked with the field's
   * own record or live-view array as its origin. */
  function fieldDynC(E: CEmitter, t: IrType, expr: string): string {
    const conv = toDynExprC(E, t, expr);
    // A record field is the SAME object the instance holds, like the array: without the origin two reads of it are two
    // boxes that answer false to ===.
    if (!arrayTypeHasLiveView(t) && t.kind !== "record") return conv;
    const { retain, release } = vAdapters(t);
    const tk = cStringLiteral(Buffer.from(typeKey(t), "utf8"));
    return originMarkC(E, t, conv, expr, tk, retain, release);
  }
  function toDynExprC(E: CEmitter, t: IrType, expr: string): string {
    if (t.kind === "dyn") return `scr_dyn_retain(${expr})`;
    if (t.kind === "func") return `${E.dynFuncBoxHelper(t)}(${expr}, NULL, NULL)`;
    // An island value wraps by reference (scalar-normalizing) — the
    // jsval-returning callback shape of the routed-dispatch lane.
    if (t.kind === "jsval") return `scr_dyn_from_jsval(${expr})`;
    return `${E.toDynHelper(t)}(${expr})`;
  }

/** The call thunk for one closure signature (see the block comment). */
  export function dynFuncThunkHelper(E: CEmitter, t: IrType & { kind: "func" }, callee?: string): string {
    const key = callee === undefined ? typeKey(t) : `${typeKey(t)} via ${callee}`;
    const existing = E.dynFuncThunks.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_dfk", key, E.dynFuncThunks.size);
    E.dynFuncThunks.set(key, name);
    const sig = `${E.link}ScrDyn *${name}(ScrClosure *c, ScrDyn *const *args, size_t argc)`;
    E.walkerProtos.push(`${sig}; /* dyn call thunk for ${key} */`);
    const d: string[] = [`${sig} { /* dyn call thunk for ${key} */`];
    if (t.params.length === 0) d.push(`  (void)args;`);
    d.push(`  (void)argc;`);
    // A closure with a second body for a plain-object argument (ir/lean-record-params.ts).
    for (const lean of callee === undefined ? (E.mod.leanThunks ?? []) : []) {
      if (lean.sigKey !== key) continue;
      const other = dynFuncThunkHelper(E, { ...t, params: t.params.map((p, j) => (j === lean.param ? DYN : p)) }, E.callTargetC(lean.leanName));
      const members = `${other}_m`;
      // Data goes through walkerData: split into parts, a definition left in the
      // shared header is defined once per part.
      E.walkerData(
        `extern const ScrPlainMember ${members}[];`,
        `${E.link}const ScrPlainMember ${members}[] = { ${lean.members.map((m) => `{ ${cStringLiteral(Buffer.from(m.name, "utf8"))}, ${Buffer.byteLength(m.name, "utf8")}, ${m.mask} }`).join(", ")} };`,
      );
      d.push(
        `  if (c->fn == (void *)&${E.callTargetC(lean.fnName)} && argc > ${lean.param} && scr_dyn_plain_shape(args[${lean.param}], ${members}, ${lean.members.length})) return ${other}(c, args, argc);`,
      );
    }
    // The LAST parameter of a restIn signature IS the pack (`...args:
    // unknown[]`), not a positional: the call's arguments from that index
    // on go INTO it. Taking `args[L]` alone bound the callee's `args` to
    // the first argument, so `args.length` read the first argument's
    // length — a string's characters for the logger shape. The pack is
    // built as a dyn array (which the `dyn` slot IS) and validated into a
    // typed slot through the array's own dynCheck, so a `...xs: string[]`
    // rest reaching the boundary keeps its element check.
    const restInAt = t.restIn === true ? t.params.length - 1 : -1;
    t.params.forEach((p, i) => {
      if (i === restInAt) {
        d.push(`  ${cDecl(p, `a${i}`)};`);
        d.push(`  {`);
        d.push(`    ScrDyn *rp = scr_dyn_new_arr();`);
        d.push(`    for (size_t ri = ${i}; ri < argc; ri++) {`);
        d.push(`      scr_dyn_arr_push(rp, scr_dyn_retain((ScrDyn *)args[ri]));`);
        d.push(`    }`);
        const undo = t.params
          .slice(0, i)
          .flatMap((q, j) => (isRefCounted(q) ? [`${releaseCallC(q, `a${j}`)};`] : []));
        if (p.kind === "dyn") {
          d.push(`    a${i} = rp;`);
        } else {
          d.push(`    ScrDynPath pp = { NULL, NULL, ${i} };`);
          d.push(`    a${i} = ${E.dynCheckHelper(p)}(rp, &pp);`);
          d.push(`    scr_dyn_release(rp);`);
          d.push(`    if (scr_exc_pending()) { ${undo.join(" ")}${undo.length > 0 ? " " : ""}return NULL; }`);
        }
        d.push(`  }`);
        return;
      }
      // JS arity: a missing argument IS the undefined dyn value; the
      // param's own check decides whether that flies (dyn params take
      // anything; a number param throws the catchable TypeError).
      d.push(`  ${cDecl(p, `a${i}`)};`);
      d.push(`  {`);
      d.push(`    const ScrDyn *ad = ${i} < argc ? args[${i}] : scr_dyn_undefined();`);
      if (p.kind === "dyn") {
        d.push(`    a${i} = scr_dyn_retain((ScrDyn *)ad);`);
      } else if (p.kind === "jsval") {
        // A checker-'any' param: the dyn argument enters the island —
        // wrapped cells unwrap by reference, data deep-copies, boxed
        // functions cross through the host shim; a kind with no crossing
        // throws the catchable TypeError (NULL + pending).
        d.push(`    a${i} = scr_jsval_from_dyn(ad);`);
        const undo = t.params
          .slice(0, i)
          .flatMap((q, j) => (isRefCounted(q) ? [`${releaseCallC(q, `a${j}`)};`] : []));
        d.push(`    if (!a${i}) { ${undo.join(" ")}${undo.length > 0 ? " " : ""}return NULL; }`);
      } else {
        d.push(`    ScrDynPath pp = { NULL, NULL, ${i} };`);
        d.push(`    a${i} = ${E.dynCheckHelper(p)}(ad, &pp);`);
        const undo = t.params
          .slice(0, i)
          .flatMap((q, j) => (isRefCounted(q) ? [`${releaseCallC(q, `a${j}`)};`] : []));
        d.push(`    if (scr_exc_pending()) { ${undo.join(" ")}${undo.length > 0 ? " " : ""}return NULL; }`);
      }
      d.push(`  }`);
    });
    // VARIADIC (rest-marked) signatures: one extra trailing dyn-array
    // param carries the call's arguments from index params.length on —
    // the mustCall wrapper's `arguments`, a JS `...args`. Built fresh per
    // call (+1, moved into the callee like every param).
    if (t.rest) {
      d.push(`  ScrDyn *rest = scr_dyn_new_arr();`);
      d.push(`  for (size_t ri = ${t.params.length}; ri < argc; ri++) {`);
      d.push(`    scr_dyn_arr_push(rest, scr_dyn_retain((ScrDyn *)args[ri]));`);
      d.push(`  }`);
    }
    // The closure CONSUMES its params (+1 each moved in — exactly what the
    // builders above returned).
    const castParams = ["ScrClosure *", ...t.params.map((p) => cType(p).trim()), ...(t.rest ? ["ScrDyn *"] : [])].join(", ");
    const call = `((${cType(t.ret).trim()} (*)(${castParams}))${callee === undefined ? "c->fn" : `&${callee}`})(${["c", ...t.params.map((_, i) => `a${i}`), ...(t.rest ? ["rest"] : [])].join(", ")})`;
    if (t.ret.kind === "void") {
      d.push(`  ${call};`);
      d.push(`  if (scr_exc_pending()) return NULL;`);
      d.push(`  return scr_dyn_retain(scr_dyn_undefined());`);
    } else if (t.ret.kind === "dyn") {
      d.push(`  ScrDyn *r = ${call};`);
      d.push(`  if (scr_exc_pending()) return NULL;`);
      d.push(`  return r;`);
    } else {
      d.push(`  ${cDecl(t.ret, "r")} = ${call};`);
      d.push(`  if (scr_exc_pending()) return NULL;`);
      if (arrayTypeHasLiveView(t.ret)) {
        // An array a boxed closure RETURNS is still the array its other holders
        // name (`o.table()` handing back a module-level list): the dyn copy is a
        // live view of it, as every other crossing of such an array.
        const { retain, release } = vAdapters(t.ret);
        const tk = cStringLiteral(Buffer.from(typeKey(t.ret), "utf8"));
        d.push(`  ScrDyn *out = ${originMarkC(E, t.ret, toDynExprC(E, t.ret, "r"), "r", tk, retain, release)};`);
      } else {
        d.push(`  ScrDyn *out = ${toDynExprC(E, t.ret, "r")};`);
      }
      if (isRefCounted(t.ret)) d.push(`  ${releaseCallC(t.ret, "r")};`);
      d.push(`  return out;`);
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The box builder for a CARRIED function field whose signature has no dyn
   * call thunk — a parameter the checked-dynamic side cannot validate back
   * (a record holding bytes, say). The field is still boxed, so the object
   * keeps the key and `"m" in v` answers what Node answers; only CALLING it
   * through the dyn side throws, which is the stranded stance
   * funcCoerceAdapter already takes for a slot whose pieces cannot convert.
   *
   * Only reachable from the record walker. A bare function, or a union arm,
   * keeps the compile-time fence: there the value exists to be called, and a
   * runtime trap would be a worse answer than a named refusal. */
  function strandedDynFuncBoxHelper(E: CEmitter, t: IrType & { kind: "func" }, field: string): string {
    const key = typeKey(t);
    // Interned per (SIGNATURE, FIELD NAME), not per signature alone. The
    // field name is the only attribution this site has (a shape's fields
    // carry `{ name, type }` and NO loc — IrRecordShape, ir/nodes.ts:1232),
    // and naming it in the message is worthless if two different fields of
    // the same signature share one box and one message: the survivor would
    // name whichever field was emitted first. Keying on both makes each
    // message true of every call site that reaches it. In zapo this is free
    // — its five stranded fields have five distinct signatures, so the box
    // count is 5 either way (measured, block/rank123).
    // NUL, spelled as an escape so it is visible in the source: a typeKey
    // and a field name can each contain any character, so the separator must
    // be one neither can hold.  (This line held a RAW 0x00 for two commits --
    // tsc, both backends and both zapo builds were green with it.)
    const ikey = `${key}\u0000${field}`;
    const existing = E.strandedDynFuncBoxes.get(ikey);
    if (existing) return existing;
    const name = E.namer.name("sc_dfs", ikey, E.strandedDynFuncBoxes.size);
    E.strandedDynFuncBoxes.set(ikey, name);
    const thunkName = `${name}_thunk`;
    const thunkSig = `${E.link}ScrDyn *${thunkName}(ScrClosure *c, ScrDyn *const *args, size_t argc)`;
    // CENSUS: this used to be an UNCODED refusal - scr_throw_error_msg carries
    // no SC code at all, so it was invisible to the bracket census, to the
    // scr_trap census, AND to SCRIPTC_TRAP_TRACE, whose hook
    // (scr_trap_trace_note, called from scr_throw_error_msg_code and nowhere
    // else) returns early unless the code is SC-numeric.  zapo's TU holds
    // five of these, on the pre-key and app-state store members, and no
    // instrument in this project could see any of them.
    //
    // It carries SC2009 now - componentTypeDiag's code, whose own definition
    // already names "function parameters/returns" as one of its slots, so a
    // function shape whose component cannot fill the checked-dynamic slot is
    // exactly what that code is for.  There is still no `[SCxxxx at
    // file:line]` bracket, and there CANNOT be one from here: the record
    // walker is emitted per SHAPE, and a shape's fields carry a name and a
    // type and no location at all.  What the message CAN carry, and now
    // does, is the FIELD the value was carried in - which is what every
    // instrument in this project has had to recover by hand out of the
    // emitted C.
    const msg =
      `a '${key}' function carried into 'unknown' in field '${field}' cannot be called through it: ` +
      strandedFuncReason(t, (id: string) => E.recordsById.get(id), (id: string) => E.unionsById.get(id));
    const msgLit = cStringLiteral(Buffer.from(msg, "utf8"));
    E.walkerProtos.push(`${thunkSig}; /* stranded dyn call thunk for ${key} */`);
    E.walkerDefs.push(
      `${thunkSig} { /* stranded dyn call thunk for ${key} */`,
      `  (void)c; (void)args; (void)argc;`,
      `  scr_throw_error_msg_code(SCR_ERR_TYPE, ${msgLit}, ${Buffer.byteLength(msg, "utf8")}, "SC2009");`,
      `  return NULL;`,
      `}`,
      ``,
    );
    const sig = `${E.link}ScrDyn *${name}(ScrClosure *v, const char *fname, const char *fsrc)`;
    E.walkerProtos.push(`${sig}; /* box ${key} into dyn (uncallable) */`);
    const sigLit = cStringLiteral(Buffer.from(key, "utf8"));
    E.walkerDefs.push(
      `${sig} { /* box ${key} into dyn (uncallable) */`,
      `  return scr_dyn_new_func_src(scr_closure_retain(v), &${thunkName}, ${t.params.length}, ${sigLit}, fname, fsrc);`,
      `}`,
      ``,
    );
    return name;
  }

/** How a record FIELD of function type boxes: the ordinary thunk when the
   * signature has one, the stranded box otherwise.
   *
   * THE `NULL, NULL` IS CORRECT, AND THE STANDING NOTE THAT IT IS AN
   * ATTRIBUTION DEFECT IS WRONG.  estado-todas24.md §2.1/§3.9/§6.1 rank 1
   * reads the two arguments as "the two parameters that exist precisely to
   * name the value's origin", prices filling them at one line, and calls it
   * a change with no behaviour.  Neither half survives reading what the two
   * slots ARE:
   *
   *   fname  is the boxed value's JS `.name` PROPERTY.  Read at
   *          scr_json.c:5154 (the `name` member of a SCR_DYN_FUNC), and by
   *          the inspect walker (scr_inspect.c:845), the assert renderer
   *          (scr_assert.c:646) and the "is not a function" message
   *          (scr_json.c:1472).  Not a location.
   *   fsrc   is the `Function.prototype.toString()` ANSWER — the function's
   *          source TEXT, or one of the SCR_FN_SRC_* sentinel addresses
   *          (scr_fn_to_string, scr_json.c:1354).  Not a location either.
   *
   * So filling them cannot give any row a source location: tu-census.mjs
   * attributes REFUSAL.tagged from a `[SCxxxx at file:line]` bracket in the
   * message TEXT, and these are arguments to the box builder.  And filling
   * them with the field name would be a WRONG ANSWER, measured against Node
   * v25.9.0 rather than argued (block/rank123, repro/fname.ts):
   *
   *     const bag = { inline: (n) => n + 1, aliased: helper, method(n) {...} };
   *     console.log(bag as unknown);
   *
   *     Node    { inline: [Function: inline], aliased: [Function: helper],
   *               method: [Function: method] }
   *     scriptc { inline: [Function (anonymous)], ... }   <- today
   *     "fix"   { inline: [Function: inline],
   *               aliased: [Function: aliased],           <- WRONG, Node says
   *               method: [Function: method] }               `helper`
   *
   * JS names a function at its CREATION site.  The field name agrees for an
   * inline arrow, an inline function expression and a method, and DISAGREES
   * for `{ m: someOtherFn }` and for anything assigned into the field later.
   * This walker is emitted per SHAPE and sees a struct field read, so it
   * cannot tell those apart — the field name here is a guess, and trading
   * `[Function (anonymous)]` (visibly no answer) for a confident wrong name
   * is the direction the standing bar forbids.  `fsrc` has no honest value
   * at all: NULL makes scr_fn_to_string refuse loudly, the field name would
   * make `String(f)` answer `"getOrGenPreKeys"`, and SCR_FN_SRC_NATIVE would
   * be the "silent lie about a function that HAS source" scr_json.c:1356
   * names.
   *
   * The `[Function (anonymous)]` divergence above IS a real bug, and closing
   * it means carrying the name on the CLOSURE from its creation site (where
   * the lowering already proves one — dynFrom's `fnName`/`fnSrc`,
   * ir/nodes.ts:5490-5511) and letting the box fall back to it.  ScrClosure
   * has no such slot today.  That is a runtime-representation change in both
   * backends, not a one-line argument fix.
   *
   * What this site CAN do, and now does, is thread the FIELD NAME into the
   * stranded box's refusal MESSAGE — real attribution, no runtime value
   * changes, and the census categories do not move.  zapo's five rows are
   * getOrGenPreKeys, getOrGenSinglePreKey, getCollectionState,
   * getCollectionStates and setCollectionStates, boxed for
   * `destroyIfSupported(value: unknown)` at src/store/createStore.ts:104,
   * which only ever asks `'destroy' in value`. */
  export function dynFuncFieldBoxC(E: CEmitter, t: IrType & { kind: "func" }, expr: string, field: string): string {
    const boxable = canBoxFuncIntoDyn(t, (id: string) => E.recordsById.get(id), (id: string) => E.unionsById.get(id));
    const helper = boxable ? E.dynFuncBoxHelper(t) : strandedDynFuncBoxHelper(E, t, field);
    return `${helper}(${expr}, NULL, NULL)`;
  }

/** The box builder dynFrom emits for one closure signature. */
  export function dynFuncBoxHelper(E: CEmitter, t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = E.dynFuncBoxes.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_dfb", key, E.dynFuncBoxes.size);
    E.dynFuncBoxes.set(key, name);
    const sig = `${E.link}ScrDyn *${name}(ScrClosure *v, const char *fname, const char *fsrc)`;
    E.walkerProtos.push(`${sig}; /* box ${key} into dyn */`);
    const thunk = dynFuncThunkHelper(E, t);
    const sigLit = cStringLiteral(Buffer.from(key, "utf8"));
    // The program's `String` / `Number` / `Boolean` taken as a value boxes as the runtime's one builtin function box (ir/nodes.ts primitiveCtorBoxOf).
    const prim = primitiveCtorBoxOf(t, E.fnByName);
    for (const p of prim) E.fnValues.add(p.fnName);
    E.walkerDefs.push(
      `${sig} { /* box ${key} into dyn */`,
      ...prim.map((p) => `  if (v == (ScrClosure *)&${mangleFnClosure(p.fnName)}) return scr_dyn_builtin_ctor_value(${p.which}.0);`),
      `  return scr_dyn_new_func_src(scr_closure_retain(v), &${thunk}, ${t.params.length}, ${sigLit}, fname, fsrc);`,
      `}`,
      ``,
    );
    return name;
  }

/** The adapter closure body for one TARGET signature: the emitted C
   * function a func-targeted dynCheck wraps a non-identical boxed
   * signature in. caps[0] is an untraced obj-box owning the dyn function
   * value. */
  export function dynFuncAdapterHelper(E: CEmitter, t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = E.dynFuncAdapters.get(key);
    if (existing) return existing;
    const name = E.namer.name("sc_dfa", key, E.dynFuncAdapters.size);
    E.dynFuncAdapters.set(key, name);
    E.fnCodes.set(name, (E.fnCodes.get(name) ?? 0) | 0x40); /* a name-table WRAPPER row: the adapter's name is the wrapped function's (SCR_FNK_ADAPTER) */
    // RC-audit per-SITE attribution: an adapter has no source position of
    // its own -- its identity is the target signature it adapts to.
    if (rcSitesRequested()) E.closureSites.set(name, `<dyn fn adapter to ${key}>`);
    const params = ["ScrClosure *sc_env", ...t.params.map((p, i) => cDecl(p, `a${i}`))].join(", ");
    const sig = `${E.link}${cType(t.ret)}${cType(t.ret).endsWith("*") ? "" : " "}${name}(${params})`;
    E.walkerProtos.push(`${sig}; /* dyn fn adapter to ${key} */`);
    const dummy =
      t.ret.kind === "void" ? "" : t.ret.kind === "f64" ? "0" : t.ret.kind === "bool" ? "false" : "NULL";
    const d: string[] = [`${sig} { /* dyn fn adapter to ${key} */`];
    // caps[0] is the adapted function's CLOSURE (a FUNC box — traced, so
    // a ring through this adapter is collectable), caps[1] its thunk.
    d.push(`  ScrClosure *sc_fn = (ScrClosure *)scr_box_get_ref(sc_env->caps[0]); /* +1 */`);
    d.push(`  ScrDynThunk sc_th = scr_box_get_thunk(sc_env->caps[1]);`);
    // A REST target: the single parameter IS the packed argument list, so
    // the call is the SPREAD -- the pack's own items are the positional
    // vector the thunk wants (scr_dyn_thunk_apply). Nothing is allocated
    // and nothing is copied; the adapter still owns and releases the pack.
    if (dynRestApplyable(t)) {
      d.push(`  ScrDyn *sc_r = scr_dyn_thunk_apply(sc_fn, sc_th, a0);`);
      d.push(`  scr_closure_release(sc_fn);`);
      d.push(`  scr_dyn_release(a0);`);
      d.push(`  if (scr_exc_pending()) return ${dummy};`.replace("return ;", "return;"));
      if (t.ret.kind === "void") {
        d.push(`  scr_dyn_release(sc_r);`);
        d.push(`  return;`);
      } else if (t.ret.kind === "dyn") {
        d.push(`  return sc_r;`);
      } else {
        d.push(`  ${cDecl(t.ret, "out")} = ${E.dynCheckHelper(t.ret)}(sc_r, NULL);`);
        d.push(`  scr_dyn_release(sc_r);`);
        d.push(`  return out;`);
      }
      d.push(`}`, ``);
      E.walkerDefs.push(...d);
      return name;
    }
    // The adapter OWNS its params (closure ABI); each converts to a dyn
    // argument (toDynExprC borrows) and releases.
    if (t.params.length > 0) {
      d.push(`  ScrDyn *sc_args[${t.params.length}];`);
      t.params.forEach((p, i) => {
        d.push(`  sc_args[${i}] = ${toDynExprC(E, p, `a${i}`)};`);
        if (isRefCounted(p)) d.push(`  ${releaseCallC(p, `a${i}`)};`);
      });
    }
    // The kind was FUNC by construction (the dynCheck that built this
    // adapter tested it), which is exactly why the dyn value itself is
    // not kept: scr_dyn_call's only remaining work on a FUNC dyn is the
    // thunk call, and the "not a function" arm was unreachable from here.
    d.push(
      `  ScrDyn *sc_r = sc_th(sc_fn, ${t.params.length > 0 ? "sc_args" : "NULL"}, ${t.params.length});`,
    );
    d.push(`  scr_closure_release(sc_fn);`);
    t.params.forEach((_, i) => d.push(`  scr_dyn_release(sc_args[${i}]);`));
    d.push(`  if (scr_exc_pending()) return ${dummy};`.replace("return ;", "return;"));
    if (t.ret.kind === "void") {
      d.push(`  scr_dyn_release(sc_r);`);
      d.push(`  return;`);
    } else if (t.ret.kind === "dyn") {
      d.push(`  return sc_r;`);
    } else {
      // Validate the dyn result into the target's return type — a lying
      // wrapper throws the catchable TypeError here (path "$"), exactly
      // the dynCheck stance; the dummy result rides the pending unwind.
      d.push(`  ${cDecl(t.ret, "out")} = ${E.dynCheckHelper(t.ret)}(sc_r, NULL);`);
      d.push(`  scr_dyn_release(sc_r);`);
      d.push(`  return out;`);
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The emitted dynamic-keyed READ helper for one (shape, result type):
   * `static <T> sc_rkg_<n>(<struct> *r, ScrStr *k)` — declared fields
   * answer first (string comparisons in canonical order; the frontend
   * proved each surfaces as T: identity, a to-dyn conversion, or an
   * arm-into-union wrap), then the overflow map on index-signature shapes.
   * A MISSING key yields the undefined dyn value (T dyn), the undefined
   * arm (T undefined-armed union), or THROWS the catchable SC9003 TypeError
   * with the key text (strandedUnitTrap/SC9004's and reqabsent/SC9005's own
   * answer to "no sound value for this slot" — the checker claimed T and no
   * undefined is representable). Borrows both; refcounted results are
   * owned (+1). */
  export function recordKeyGetHelper(E: CEmitter, shapeId: string, t: IrType, overflowOnly = false): string {
    const key = `${shapeId}|${typeKey(t)}${overflowOnly ? "|ovf" : ""}`;
    const existing = E.recordKeyGetFns.get(key);
    if (existing) return existing;
    const shape = E.recordsById.get(shapeId);
    if (!shape) throw new Error(`emitter bug: keyed read of unknown shape ${shapeId}`);
    const name = E.namer.name("sc_rkg", key, E.recordKeyGetFns.size);
    E.recordKeyGetFns.set(key, name);
    const struct = mangleRecordStruct(shapeId);
    // Does the MISS path throw the catchable SC9003 TypeError?  Decided
    // here rather than at the bottom where it is emitted, because a
    // throwing helper carries an extra parameter — the SOURCE SITE of the
    // read — and the signature is written before the body.  The three arms
    // below are the miss ladder at the end of this function, in the same
    // order.  (The name `aborts`/`recordKeyGetAborts` predates the SC9003
    // conversion from abort() to a catchable throw and still names the
    // same population — every helper whose miss path cannot answer
    // `undefined`.)
    const aborts = t.kind !== "dyn" && !(t.kind === "union" && E.undefinedArmTag(t) >= 0);
    if (aborts) E.recordKeyGetAborts.add(name);
    const sig = `${E.link}${cType(t)}${cType(t).endsWith("*") ? "" : " "}${name}(${struct} *r, ScrStr *k${aborts ? ", const char *sc_site" : ""})`;
    E.walkerProtos.push(`${sig}; /* r[k] on ${shapeId} as ${typeKey(t)} */`);
    const d: string[] = [`${sig} { /* r[k] on ${shapeId} as ${typeKey(t)} */`];
    // How a value of type `vt` (a field, or the overflow hit) surfaces as T.
    // `field` is the attribution a stranded func box's thrown message
    // names (see dynFuncFieldBoxC) — the declared field's own name for a
    // struct slot, or "<index>" for an overflow hit, which has no fixed
    // name: the runtime key is a caller-supplied string, not a shape
    // member, so naming the mechanism (an index signature) is the honest
    // answer rather than guessing at one.
    const surface = (vt: IrType, expr: string, owned: boolean, field: string): string => {
      if (typeEquals(vt, t)) {
        return owned || !isRefCounted(vt) ? expr : retainCallC(vt, expr);
      }
      if (t.kind === "dyn") {
        // toDyn borrows — an owned operand would leak; callers pass borrowed.
        // FUNC is its own case: toDynHelper's generic per-kind switch has
        // no "func" arm (it is not a type toDyn's deep-copy/retain-by-
        // reference dispatch ever had to answer for before an index
        // signature's value type could BE one — isSupportedIndexValue
        // admits "func" on the strength of the command-registry pattern,
        // mapRecordTypeInner's own comment names it). dynFuncFieldBoxC is
        // the existing, reviewed boxer for exactly this: boxable per
        // canBoxFuncIntoDyn, or the catchable-TypeError stranded box
        // otherwise — never an uncaught "emitter bug" crash for a
        // signature the type system already let through.
        if (vt.kind === "func") {
          return dynFuncFieldBoxC(E, vt, expr, field);
        }
        return `${E.toDynHelper(vt)}(${expr})`;
      }
      if (t.kind === "union") {
        const def = E.unionsById.get(t.unionId);
        const tag = def?.arms.findIndex((a) => typeEquals(a, vt)) ?? -1;
        if (tag < 0) throw new Error(`emitter bug: keyed read arm for ${typeKey(vt)} in ${typeKey(t)}`);
        if (vt.kind === "f64") return `${uc.newF64(t.unionId, tag, expr)}`;
        if (vt.kind === "bool") return `${uc.newBool(t.unionId, tag, expr)}`;
        const rc = vAdapters(vt);
        const payload = owned ? expr : retainCallC(vt, expr);
        return `${uc.newRef(t.unionId, tag, payload, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(vt))}`;
      }
      throw new Error(`emitter bug: keyed read cannot surface ${typeKey(vt)} as ${typeKey(t)}`);
    };
    // overflowOnly (a literal key naming no declared field): the declared
    // switch can never hit — only the overflow answers.
    const table = !overflowOnly && t.kind === "union" && !aborts ? keyedTable(shape.fields) : null;
    if (table) {
      const ent = table.entries.map((e, i) => `{${e.off},offsetof(${struct},${mangleField(shape.fields[i]!.name)}),${e.cls},${e.len}}`);
      d.push(`  static const unsigned char sc_blob[] = {${table.blob.join(",")}};`);
      d.push(`  static const uint16_t sc_slots[] = {${table.slots.join(",")}};`);
      d.push(`  static const uint16_t sc_disp[] = {${table.disp.join(",")}};`);
      d.push(`  static const ScrKeyEnt sc_ent[] = {${ent.join(",")}};`);
      d.push(`  const ScrKeyEnt *e = scr_keytab_find(k, sc_slots, ${table.slots.length - 1}u, sc_disp, ${table.disp.length - 1}u, sc_ent, sc_blob);`);
      d.push(`  if (e) switch (e->cls) {`);
      table.classes.forEach((vt, i) => {
        d.push(`  case ${i}: return ${surface(vt, `*(${cType(vt).trim()} *)((char *)r + e->field)`, false, "<member>")};`);
      });
      d.push(`  }`);
    }
    for (const f of overflowOnly || table ? [] : shape.fields) {
      const lit = E.internLiteral(f.name);
      d.push(`  if (scr_str_eq(k, (ScrStr *)&${lit})) { /* ${f.name} */`);
      d.push(`    return ${surface(f.type, `r->${mangleField(f.name)}`, false, f.name)};`);
      d.push(`  }`);
    }
    const iv = shape.indexValue;
    if (iv) {
      const m = `r->${OVERFLOW_MEMBER}`;
      if (iv.kind === "f64" || iv.kind === "bool") {
        const acc = iv.kind === "f64" ? "f64" : "bool";
        d.push(`  ${cDecl(iv, "hit")};`);
        d.push(`  if (scr_map_get_str_${acc}(${m}, k, &hit)) {`);
        d.push(`    return ${surface(iv, "hit", true, "<index>")};`);
        d.push(`  }`);
      } else {
        d.push(`  ${cDecl(iv, "hit")} = (${cType(iv).trim()})scr_map_get_str_ref(${m}, k);`);
        d.push(`  if (hit) {`);
        if (typeEquals(iv, t)) {
          d.push(`    return hit; /* get returned +1 */`);
        } else if (t.kind === "union") {
          d.push(`    return ${surface(iv, "hit", true, "<index>")};`);
        } else if (t.kind === "dyn") {
          // A dyn JOIN over a non-dyn overflow (the slot-width read: the
          // key's value converts here instead of one step later, so an
          // ABSENT key can answer undefined below). toDyn BORROWS, and the
          // map get returned +1 — convert, then drop the hit's reference.
          d.push(`    ${cDecl(t, "out")} = ${surface(iv, "hit", false, "<index>")};`);
          d.push(`    ${releaseCallC(iv, "hit")};`);
          d.push(`    return out;`);
        } else {
          throw new Error(`emitter bug: keyed read overflow ${typeKey(iv)} as ${typeKey(t)}`);
        }
        d.push(`  }`);
      }
    }
    // The miss path — and before it, the SOURCE object's [[Prototype]]
    // chain, because `r[k]` is JS's [[Get]] and [[Get]] does not stop at
    // the own keys. A record materialised at a crossing carries that chain
    // (IrRecordShape.srcproto); every other record's slot is NULL and this
    // costs one predictable branch. Only the dyn RESULT takes it: a typed
    // result would have to re-check the prototype's value against the
    // index signature, and the shapes this defect was measured through are
    // all `Record<string, unknown>`.
    if (shape.srcproto && t.kind === "dyn") {
      d.push(`  {`);
      d.push(`    ScrDyn *pm = scr_dyn_proto_get_str(r->${SRCPROTO_MEMBER}, k);`);
      d.push(`    if (pm != NULL) return pm; /* inherited: [[Get]] walks the chain */`);
      d.push(`  }`);
    }
    if (t.kind === "dyn") {
      d.push(`  return scr_dyn_retain(scr_dyn_undefined());`);
    } else if (t.kind === "union" && E.undefinedArmTag(t) >= 0) {
      d.push(`  return ${E.unitInstanceRef(t.unionId, E.undefinedArmTag(t))};`);
    } else {
      // JS would answer undefined; T has no way to say it (the checker
      // claimed T without noUncheckedIndexedAccess) — throw the catchable
      // SC9003 TypeError instead of corrupting a typed slot, the same
      // answer strandedUnitTrap (SC9004) and reqabsent (SC9005) already
      // give the identical "no sound value for this slot" question
      // elsewhere in this compiler (SEMANTICS.md). This USED to trap like
      // an array OOB read (array OOB's own, separate, deliberately
      // uncatchable policy — scr_array.c's scr_arr_trap_oob/
      // scr_arr_trap_absent, untouched by this conversion and still
      // uncatchable); the two were never the same mechanism, only the
      // same shared `scr_trap_fmt` primitive, and this family no longer
      // calls it at all.
      //
      // This helper is in the former-ABORT.real, now-STRAND-classified
      // population (recorded at the signature above, because a throwing
      // helper takes `sc_site`). The abort this replaced used to name
      // NOTHING: no code, no file, no line, only the runtime key — the
      // worst diagnostic shape this project has, and the same one
      // `scr_dyn_new_func`'s NULL `sig` had. The THROW names itself, in
      // three parts:
      //
      //   (SC9003 at <file>:<line>:<col>)  the CALL SITE, passed in — the
      //     helper is shared by every read of this (shape, result type)
      //     pair, so the site cannot be baked into the message.
      //     PARENTHESES and not the brackets every other coded message
      //     uses, and that is not cosmetic: `[SCxxxx at ...]` is this
      //     project's mark for a DEFERRED COMPILE FENCE inside a coded
      //     throw, and two instruments rest on the identity — census.mjs
      //     counts every bracket occurrence in the file as a trap, and
      //     tu-census.mjs FAILS the run when the bracket count and the
      //     tagged-coded-throw count disagree. Nine bracketed aborts in
      //     zapo's TU would have moved a historical number and broken
      //     that accounting, which is a worse outcome than a different
      //     pair of delimiters;
      //   the KEY, which was always there;
      //   and WHY the compiler believed the miss could not happen, which
      //     is a property of the SHAPE and so is baked in.
      //
      // The why is not decoration: it is the whole classification of this
      // abort family, and it is structural rather than guessed. A shape
      // with NO index signature cannot be read at `r[k]` in TypeScript
      // unless the checker proved `k` is one of its declared keys — so
      // its miss path is reachable only through an unchecked cast or a
      // dynamic crossing that validated the key as `string` and not as
      // the literal union. A shape WITH one has a genuinely absent key
      // and a result width with no `undefined` in it; that is a different
      // question with a different answer, and the message says which one
      // the reader is looking at.
      const proven = !shape.indexValue;
      const names = shape.fields.map((f) => f.name);
      const shown = names.length > 6 ? `${names.slice(0, 6).join(", ")}, ... (${names.length} in all)` : names.join(", ");
      const why = proven
        ? `  the shape declares only {${shown}} and has no index signature, so no key outside that set typechecks at this read: an unchecked cast or an unvalidated dynamic crossing reached it`
        : `  the key is absent from the index signature and the result width has no undefined to answer with`;
      const msg =
        `scriptc: TypeError: record has no key '%.*s' (typed '${E.dynDesc(t)}' — no undefined is representable) (SC9003 at %s)\n` +
        `${why}\n`;
      // scr_throw_error_fmt_code is scr_trap_fmt's catchable twin (SC9003):
      // same vararg plumbing, landing in scr_throw_error_msg_code instead
      // of abort() -- the same answer strandedUnitTrap (SC9004) and
      // reqabsent (SC9005) already give the identical "no sound value for
      // this slot" question elsewhere in this compiler, not array-OOB's
      // uncatchable one. The helper now returns normally after throwing
      // (the pending flag is what callers test), so it needs a dummy of
      // its own result type on the fall-through.
      d.push(
        `  scr_throw_error_fmt_code(SCR_ERR_TYPE, "SC9003", ${cStringLiteral(Buffer.from(msg, "utf8"))}, (int)k->len, k->data, sc_site);`,
      );
      const dummy = t.kind === "f64" ? "0" : t.kind === "bool" ? "false" : "NULL";
      d.push(`  return ${dummy};`);
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }

/** The emitted dynamic-keyed WRITE helper for one index-signature shape:
   * `static void sc_rks_<n>(<struct> *r, ScrStr *k, <V> v)` — a declared
   * key writes THROUGH to the struct slot (dyn values validate against the
   * field's type first via the dynCheck walker: a mismatch throws the
   * catchable TypeError and leaves the field untouched — JS would store
   * anything, the documented divergence; typed values store directly),
   * an undeclared key inserts/replaces in the overflow map. Borrows r and
   * k; OWNS v (+1 moves in — released on the validation-failure path). */
  export function recordKeySetHelper(E: CEmitter, shapeId: string, dynFields = false): string {
    const cacheKey = dynFields ? `${shapeId} dyn` : shapeId;
    const existing = E.recordKeySetFns.get(cacheKey);
    if (existing) return existing;
    const shape = E.recordsById.get(shapeId);
    // Signature-free shapes dispatch over their (one-typed) declared
    // fields and TRAP on a miss (scr_record_key_miss — JS would add the
    // property, which a monomorphic struct cannot); overflow shapes keep
    // the map insert tail.
    const iv = dynFields ? DYN : (shape?.indexValue ?? shape?.fields[0]?.type);
    if (!shape || !iv) throw new Error(`emitter bug: keyed write on field-free non-overflow shape ${shapeId}`);
    const name = E.namer.name("sc_rks", shapeId, E.recordKeySetFns.size);
    E.recordKeySetFns.set(cacheKey, name);
    const struct = mangleRecordStruct(shapeId);
    const sig = `${E.link}void ${name}(${struct} *r, ScrStr *k, ${cDecl(iv, "v")})`;
    E.walkerProtos.push(`${sig}; /* r[k] = v on ${shapeId} */`);
    const d: string[] = [`${sig} { /* r[k] = v on ${shapeId} */`];
    for (const f of shape.fields) {
      const lit = E.internLiteral(f.name);
      const member = `r->${mangleField(f.name)}`;
      d.push(`  if (scr_str_eq(k, (ScrStr *)&${lit})) { /* ${f.name} */`);
      // A shape with a KEY LIST: a keyed write of an ABSENT key appends it (recordSet's row, asked before the slot changes).
      const noteList = (): void => {
        if (!shape.keyList) return;
        const ord = shape.fields.findIndex((x) => x.name === f.name);
        const cond = ownPresentCondC(shape, f.name, "r", E.undefinedArmTag(f.type), f.type, false);
        if (cond !== null) d.push(`    if (!(${cond})) scr_ord_note(r->${KEYLIST_MEMBER}, ${ord});`);
      };
      if (iv.kind === "dyn" && (shape.indexValue || dynFields)) {
        const keyLit = cStringLiteral(Buffer.from(f.name, "utf8"));
        d.push(`    ScrDynPath p = { NULL, ${keyLit}, 0 };`);
        d.push(`    ${cDecl(f.type, "nv")} = ${E.dynCheckHelper(f.type)}(v, &p);`);
        d.push(`    scr_dyn_release(v);`);
        d.push(`    if (scr_exc_pending()) return; /* mismatched write: TypeError, field untouched */`);
        noteList();
        d.push(`    ${isRefCounted(f.type) ? `if (${member}) ${releaseCallC(f.type, member)};` : `(void)0;`}`);
        d.push(`    ${member} = nv;`);
      } else {
        // typeEquals(f.type, iv) — the frontend fences everything else.
        noteList();
        if (isRefCounted(f.type)) {
          d.push(`    if (${member}) ${releaseCallC(f.type, member)};`);
        }
        d.push(`    ${member} = v;`);
      }
      // A WRITE creates an own property, and a KEYED write is a write -
      // recordSet's row (emit-stmts), which this helper is the dynamic-key
      // spelling of. Without it the two disagree: `o.a = v` records the key
      // and `o[k] = v` does not, on the same instance and the same field.
      //
      // It is what makes the completed literal usable rather than merely
      // correct-when-empty: `{} as Record<K, V>` starts with every bit
      // clear, and the loop that fills it is exactly this helper. Ignored
      // on an instance whose byte 0 is zero, so every record built any
      // other way is unaffected.
      {
        const bit = ownMaskKeyBit(shape, f.name);
        if (bit) d.push(`    r->${OWNMASK_MEMBER}[${bit.byte}] |= ${bit.bit}; /* a keyed write is an own key */`);
      }
      d.push(`    return;`);
      d.push(`  }`);
    }
    if (!shape.indexValue) {
      // The MISS on a fixed shape: release the moved-in value, throw the
      // catchable TypeError naming the key (JS would add the property —
      // the documented monomorphic-struct divergence).
      if (isRefCounted(iv)) d.push(`  if (v) ${releaseCallC(iv, "v")};`);
      d.push(`  scr_record_key_miss(k);`);
    } else {
      const m = `r->${OVERFLOW_MEMBER}`;
      if (iv.kind === "f64" || iv.kind === "bool") {
        d.push(`  scr_map_set_str_${iv.kind === "f64" ? "f64" : "bool"}(${m}, k, v);`);
      } else {
        d.push(`  scr_map_set_str_ref(${m}, k, v); /* v moves in */`);
      }
    }
    d.push(`}`, ``);
    E.walkerDefs.push(...d);
    return name;
  }
