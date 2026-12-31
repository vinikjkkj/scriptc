/* Expression C emission: the whole IrExpr dispatch (emitExpr) — every IR
 * expression lands in a fresh C temp, with RC ownership tracked on the
 * emitter's frames (see the discipline comment in emitter core). */
import { uc } from "./union-rep.js";
import { constantLiteralKeys, distinctKeys } from "../kindgate.js";
import { type Fenced } from "../../ir/suspends.js";
import { absentRecvMember, absentRegexRecvMember } from "./absent-recv.js";
import { emitCoroYield } from "./emit-gen-coro.js";
import { dynFuse } from "../dyn-fuse.js";
import type { CEmitter, Temp } from "./emitter.js";

/* A number-typed result passes through scr_num_canon: arithmetic and libm
 * propagate an operand's NaN payload, and the NaN-marked undefined (scr_runtime.h)
 * must not survive an operation Node answers with a plain NaN. Other types pass
 * through unchanged. */
function canonNum(type: { kind: string }, expr: string, elide = false): string {
  return type.kind === "f64" && !elide ? `scr_num_canon(${expr})` : expr;
}
import { rcSitesRequested, rcSiteLabel } from "./emitter.js";
import { BUFFER_NUM_ACCESSOR_METHODS, dynKeyGetUsesLitTwin, exportMemberCompare, moduleUsesEngineFn, ORD_MEMBER, orderRecordPlanCached, ABSENT_KEY_TRAP_CODE, arrayOf, canBoxFuncIntoDyn, BOOL, BYTES_U8, bytesOf, ownMaskKeyBit, presenceMaskStores, OWNMASK_COMPLETED, OWNMASK_VALID, canMarshalFuncIntoIsland, CHILDSTREAM_T, DYN, dynCopyIsObservable, dynCopyHasLiveView, F64, IrExpr, IrRecordShape, IrType, irFunctionJsName, irFunctionNameRowCode, islandPromisePayloadTag, isRefCounted, WEBSTREAM_T, isUnitType, MAY_THROW_LIB_FNS, RUNTIME_ERROR_CLASSES, settleOrValuePromiseTag, STRING, typeEquals, typeKey, numSlotHalf, narrowSlotOf, CLASS_PROPS_FIELD } from "../../ir/nodes.js";
import { unionKeyClasses, boxAccess, BYTES_NUM_KIND_C, BYTES_NUM_VAR_C, bytesElemKindC, cDecl, cFnPtrCast, cNumberLiteral, cStringLiteral, cType, DV_GET_KIND_C, DV_SET_KIND_C, elemAccess, mapKeyAccess, mapKeyKindC, mapValKindC, retainCallC, vAdapters } from "./emit-types.js";
import { mangleClassNew, mangleClassRetain, mangleClassStruct, mangleField, mangleFnClosure, mangleFunction, mangleGlobal, mangleLocal, mangleRecordNew, mangleRecordStruct, mangleVtStruct, mangleWrapper } from "../mangle.js";
import { KEYIX_MEMBER, KEYLIST_MEMBER, OVERFLOW_MEMBER, OWNMASK_MEMBER, SRCPROTO_MEMBER, TOSTR_MEMBER, VIEW_MEMBER, nullProtoCondC, ownPresentCondC } from "./emit-shapes.js";
import { dynDestrCheckHelper, dynIterNHelper, dynKeyGetHelper, feDirectHelper, originMarkC, recSrcMapC, recSrcSourceC, viewSyncHelper } from "./emit-walkers.js";
import { directForEach } from "../foreach-direct.js";
import { genResultThunkFor } from "./emit-async.js";
import { emitCoroAwait, emitCoroHop, emitCoroUnionSuspend } from "./emit-coro.js";
import { BORROW_SUFFIX } from "../../ir/borrow-params.js";
import { BORROWING_DYN_LIBCALLS, isStableReceiverOperand, operandsKeepBinding } from "../../ir/analysis.js";
import { dynRoundTripShare } from "../../ir/dyn-keep.js";
import { wsGlobalCtorFor } from "./emit-ws.js";






/** SCRIPTC_EMIT_ARM_NOTES=1 — append `/*ARMS=<n>,TAG=<t>*` + `/` to every
 * tag-UNCHECKED payload extraction (`unionNarrow`) in the generated TU.
 *
 * A static soundness census over the emitted C can decide a positive tag
 * test by reading the C alone, but an extraction reached only by RULING
 * ARMS OUT ("no other arm can get here") is decidable only against the arm
 * count of its union — and the emitted C does not carry it. Three separate
 * blocks have now measured that column by patching this one site,
 * rebuilding, censusing and reverting; this switch makes the same
 * measurement a flag.
 *
 * Read once at module load. Unset/anything-but-"1" keeps the generated TU
 * byte-for-byte identical, which is what makes the switch free: the
 * comment is emitted INSIDE the initializer of the extraction's own temp,
 * so an annotated build differs from a plain one only in those lines. */
const ARM_NOTES = process.env["SCRIPTC_EMIT_ARM_NOTES"] === "1";

/** The note for an extraction whose arm is known by TYPE rather than by an
 * explicit tag: the optional-chain / `||` / `??` sites, which are the
 * "reached by ruling the unit arms out" shapes and therefore exactly the
 * ones a census cannot decide without the arm count. "" when the switch is
 * off, so the generated TU is unchanged. */
function armNoteC(E: CEmitter, unionId: string, arm: IrType, tag?: number): string {
  if (!ARM_NOTES) return "";
  const def = E.unionsById.get(unionId);
  const n = def?.arms.length ?? -1;
  const t = tag ?? (def ? def.arms.findIndex((a) => typeEquals(a, arm)) : -1);
  return ` /*ARMS=${n},TAG=${t}*/`;
}

/** Evaluate a container receiver as a BORROW when it is a direct, unboxed
 * binding and every operand evaluated after it is stable. The binding's
 * scope (or the global slot) keeps the value alive for the whole access,
 * so the retain/release pair around every indexed read disappears. In a
 * byte loop that pair is the bulk of the per-iteration cost: the receiver
 * is retained and released once per read, once per write, and once more
 * for the length in the condition.
 *
 * Any shape that is not provably stable falls back to the owned temp, so
 * the conservative answer is always the old behaviour. Boxed bindings are
 * refused outright: a capture box is a shared binding whose contents can
 * be replaced through any other capture, and the box read is itself a +1.
 * A TDZ global is refused because the read has to run its guard. */
/** The Event libCalls (scr_event.c): fn -> runtime entry, arguments in IR order. */
const EVT_C_SYMS: Record<string, string> = {
  "evt.new": "scr_event_new",
  "evt.newMissing": "scr_event_new_missing",
  "evt.newDyn": "scr_event_new_dyn",
  "evt.type": "scr_event_type",
  "evt.defaultPrevented": "scr_event_default_prevented",
  "evt.cancelable": "scr_event_cancelable",
  "evt.bubbles": "scr_event_bubbles",
  "evt.composed": "scr_event_composed",
  "evt.isTrusted": "scr_event_is_trusted",
  "evt.timeStamp": "scr_event_timestamp",
  "evt.eventPhase": "scr_event_phase",
  "evt.cancelBubble": "scr_event_cancel_bubble",
  "evt.returnValue": "scr_event_return_value",
  "evt.target": "scr_event_target",
  "evt.currentTarget": "scr_event_current_target",
  "evt.hasTarget": "scr_event_has_target",
  "evt.hasCurrentTarget": "scr_event_has_current_target",
  "evt.composedPath": "scr_event_composed_path",
  "evt.preventDefault": "scr_event_prevent_default",
  "evt.stopPropagation": "scr_event_stop_propagation",
  "evt.stopImmediate": "scr_event_stop_immediate",
  "evt.setCancelBubble": "scr_event_set_cancel_bubble",
  "evt.setReturnValue": "scr_event_set_return_value",
  "evt.init": "scr_event_init",
  "evt.missingType": "scr_event_missing_type",
};

/** The static constant tables of a field run (ir/field-run-loops.ts). They are declared by `predeclareFieldRunTables` at the loop that owns the run, BEFORE the loop, so
 * every reader in the loop body, in whatever nested block, sees one declaration. `kind` is "off" (member offsets), "bits" (own-mask byte, bit pairs) or "keys". */
function fieldRunTableC(E: CEmitter, shapeId: string, run: string[], kind: "off" | "bits" | "keys" | "kinds"): string {
  const key = `${E.currentFn?.name ?? ""}|${kind}|${shapeId}|${run.join("\u0001")}`;
  const have = E.fieldRunTables.get(key);
  if (have !== undefined) return have;
  const name = `sc_fr${E.tempCounter++}`;
  let ty: string;
  let elems: string[];
  if (kind === "off") {
    ty = "uint32_t";
    elems = run.map((n) => `(uint32_t)__builtin_offsetof(${mangleRecordStruct(shapeId)}, ${mangleField(n)})`);
  } else if (kind === "bits") {
    const shape = E.recordsById.get(shapeId);
    if (!shape) throw new Error(`emitter bug: field run over unknown shape ${shapeId}`);
    ty = "uint8_t";
    elems = run.flatMap((n) => {
      const b = ownMaskKeyBit(shape, n);
      if (b === null) throw new Error(`emitter bug: a field run mixes members with and without an own-mask bit (${shapeId})`);
      return [String(b.byte), String(b.bit)];
    });
  } else if (kind === "kinds") {
    // the mixed run's kind table: `run` carries the kind numbers as text
    ty = "uint8_t";
    elems = run;
  } else {
    ty = "ScrStr *const";
    elems = run.map((n) => `(ScrStr *)&${E.internLiteral(n)}`);
  }
  E.line(`static ${ty} ${name}[] = { ${elems.join(", ")} };`);
  E.fieldRunTables.set(key, name);
  return name;
}

/** Does a recordGetAt over this run carry the required-absent read (the same scoping as recordGet's: a shape a width completion targeted, a member with an own-mask bit,
 * and a type with no undefined arm)? Uniform over a run: the pass only builds runs of one type and one own-mask situation. */
export function fieldRunAbsentCheck(shape: IrRecordShape, run: string[], type: IrType, undefinedArmTag: (t: IrType) => number): boolean {
  return shape.reqabsent === true && ownMaskKeyBit(shape, run[0]!) !== null && undefinedArmTag(type) < 0;
}

/** Declare, ahead of a `for` statement, the tables its body's field-run nodes read (one declaration per table in the function, at the enclosing scope of the loop). */
export function predeclareFieldRunTables(E: CEmitter, body: unknown): void {
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as { kind?: string; shapeId?: string; run?: string[] };
    if (o.kind === "recordGetAt" || o.kind === "recordKeyPresentAt") {
      fieldRunTableC(E, o.shapeId!, o.run!, "off");
      const shape = E.recordsById.get(o.shapeId!);
      if (o.kind === "recordKeyPresentAt" && shape && ownMaskKeyBit(shape, o.run![0]!) !== null) fieldRunTableC(E, o.shapeId!, o.run!, "bits");
      if (o.kind === "recordGetAt" && shape && fieldRunAbsentCheck(shape, o.run!, (o as { type: IrType }).type, (t) => E.undefinedArmTag(t))) {
        fieldRunTableC(E, o.shapeId!, o.run!, "bits");
        fieldRunTableC(E, "", o.run!, "keys");
      }
    } else if (o.kind === "runKeyAt") fieldRunTableC(E, "", o.run!, "keys");
    else if (o.kind === "runKindAt") fieldRunTableC(E, "", (o as unknown as { kinds: number[] }).kinds.map(String), "kinds");
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "type") walk(v);
  };
  walk(body);
}

export function emitStableReceiver(E: CEmitter, receiver: IrExpr, following: IrExpr[]): Temp {
  if (
    receiver.kind === "varRef" &&
    following.every((operand) => isStableReceiverOperand(operand, receiver.localId))
  ) {
    const local = E.currentLocals.get(receiver.localId);
    if (local && !local.boxed) {
      return E.newBorrowedTemp(receiver.type, mangleLocal(receiver.localId));
    }
    const global = !local ? E.globalsById.get(receiver.localId) : undefined;
    if (global && !global.tdz) {
      return E.newBorrowedTemp(receiver.type, mangleGlobal(receiver.localId));
    }
  }
  return E.emitExpr(receiver);
}

/** A BORROWED read of a plain local for an operation that never keeps a reference to it past the operation: the value is read
 * straight out of the binding (no retain, no frame entry, so no release). The binding owns the value for the whole expression, which is
 * only true while nothing can overwrite it: a NON-BOXED local is nameable from this function alone (a capture would have boxed it), so
 * no call and no getter can reassign it, and the writes spelled inside the expression are what `isStableReceiverOperand` rules out in
 * `following` (the operands evaluated after this one). A module `const` (IrGlobal.fixed) has no writer besides its declaration and is
 * borrowed the same way; every other global is refused, since any callee can reassign one. Everything else falls back to the owned temp, so the conservative answer is the old code. */
/** The binding emitBorrowedLocal reads in place, or null when the operand takes the owned path. */
function borrowableName(E: CEmitter, operand: IrExpr, following: IrExpr[]): string | null {
  if (
    operand.kind === "varRef" &&
    !operand.nullTest &&
    isRefCounted(operand.type) &&
    operandsKeepBinding(following, operand.localId)
  ) {
    const local = E.currentLocals.get(operand.localId);
    if (local !== undefined && !local.boxed && !local.tdz && !E.globalsById.has(operand.localId)) return mangleLocal(operand.localId);
    const global = local === undefined ? E.globalsById.get(operand.localId) : undefined;
    if (global?.fixed && !global.tdz && !global.unattached) return mangleGlobal(operand.localId);
  }
  return null;
}

export function emitBorrowedLocal(E: CEmitter, operand: IrExpr, following: IrExpr[]): Temp {
  const name = borrowableName(E, operand, following);
  return name === null ? E.emitExpr(operand) : E.newBorrowedTemp(operand.type, name);
}

/** Like emitBorrowedLocal, for an operation that is PURE: it reads the value and runs no user code at all (kind and truthiness tests,
 * strict equality), so a dyn FIELD of a plain local receiver can be borrowed too. A field is reassignable by any code that holds the
 * object, which is why a consumer that may run a getter or a method never gets this; a pure consumer finishes before anything else
 * can run, so the field cannot be overwritten under it and the retain/release pair around the read disappears. */
export function emitBorrowedPure(E: CEmitter, operand: IrExpr, following: IrExpr[]): Temp {
  if (
    operand.kind === "fieldGet" &&
    !operand.nullTest &&
    !operand.tagTest &&
    operand.type.kind === "dyn" &&
    !RUNTIME_ERROR_CLASSES.has(operand.className) &&
    numSlotHalf(E.mod.classes, operand.className, operand.field) === undefined &&
    narrowSlotOf(E.mod.classes, operand.className, operand.field) === undefined &&
    following.length === 0
  ) {
    const obj = emitBorrowedLocal(E, operand.obj, []);
    return E.newBorrowedTemp(operand.type, `${obj.name}->${mangleField(operand.field)}`);
  }
  return emitBorrowedLocal(E, operand, following);
}

/** A read of an initialised plain (unboxed, non-TDZ) dyn local of the current function: the operation that looks at it can borrow
 * the variable itself instead of a retained copy. */
function borrowedDynLocal(E: CEmitter, a: IrExpr): boolean {
  if (a.kind !== "varRef" || a.nullTest || a.type.kind !== "dyn") return false;
  const local = E.currentLocals.get(a.localId);
  return local !== undefined && !local.boxed && !local.tdz && !E.globalsById.has(a.localId);
}

/** The dynCheck of `e` over its already-evaluated BORROWED dyn operand `dyn` (shared by the dynCheck arm and by the dyn round trip that keeps
 * its node, ir/dyn-keep.ts dynRoundTripShare): the helper call and its pending check, and the two compile-time instruments. */
function dynCheckOn(E: CEmitter, e: Extract<IrExpr, { kind: "dynCheck" }>, dyn: Temp): Temp {
    const helper = E.dynCheckHelper(e.type);
    // SCRIPTC_DC_WHERE=1 — the RUNTIME instrument for this family. The
    // helper is interned per TARGET TYPE (`sc_dc_0` is every check into
    // `string`), so a thrown `expected string at $, got undefined` names
    // the type and not the site, and zapo's TU holds hundreds of them.
    // The path argument is otherwise NULL and renders as the bare root
    // `$`; a one-segment path whose KEY is `file@offset` renders the
    // site into the very message, with no runtime change and no effect
    // on which values pass. Off by default: it is a diagnostic spelling
    // of an error text, not a behaviour.
    const where = process.env["SCRIPTC_DC_WHERE"] === "1"
      ? `&(ScrDynPath){ NULL, ${cStringLiteral(Buffer.from(`${e.loc.file}@${String(e.loc.start)}`, "utf8"))}, 0 }`
      : e.value.kind === "dynKeyGet" && e.value.option === true && e.value.key.kind === "strLit"
        // a connect option: the message names it (scr_dyn_check_fail reads the leading \001)
        ? `&(ScrDynPath){ NULL, ${cStringLiteral(Buffer.from(`\u0001${e.value.key.value}`, "utf8"))}, 0 }`
        : "NULL";
    // SCRIPTC_DC_CENSUS=1 — the COMPILE-TIME instrument for this family,
    // and the twin SCRIPTC_DC_WHERE has no way to be. DC_WHERE renames a
    // path segment in a message only a check that FIRES ever prints, so
    // it can only be read from a run, and only for the sites that failed.
    // This one names every emitted boundary crossing whether it fires or
    // not: the interned helper (`sc_dc_<n>` — one per TARGET TYPE, so the
    // statements the census counts are its arms, not these calls), the
    // target typeKey, and the SOURCE position the crossing came from. It
    // writes to stderr and touches no emitted byte.
    if (process.env["SCRIPTC_DC_CENSUS"] !== undefined) {
      // The position comes off the IR NODE, never off srcComment: that
      // one names the emitter's CURRENT module, which during walker and
      // helper emission is not the module the crossing came from. Reading
      // it here attributed all 1 768 of zapo's crossings to the ENTRY
      // file, which is the shape of a wrong answer that looks tidy.
      const at = `${e.loc.file}@${String(e.loc.start)}`;
      process.stderr.write(
        `DCCENSUS ${helper} ${e.narrowBridge === true ? "narrowBridge" : "check"} ${at} :: ${typeKey(e.type)}\n`,
      );
    }
    return E.fallibleTemp(e.type, `${helper}(${dyn.name}, ${where})`);
}

export function emitExpr(E: CEmitter, e: IrExpr): Temp {
    switch (e.kind) {
      case "numLit":
        return E.newTemp(e.type, cNumberLiteral(e.value));
      case "boolLit":
        return E.newTemp(e.type, e.value ? "true" : "false");
      case "strLit": {
        const sym = E.internLiteral(e.value);
        // The interned literal is an immortal static (rc == SIZE_MAX), so
        // the +1 and every frame release of it are no-ops the emitter can
        // leave out — newImmortalTemp, whose doc carries the argument. The
        // guard is the type: a strLit whose IrType is not `string` is some
        // wrapped spelling whose retain/release are NOT the string pair,
        // and it keeps the ordinary owned-temp path.
        if (e.type.kind === "string") {
          return E.newImmortalTemp(e.type, `(ScrStr *)&${sym}`);
        }
        return E.newTemp(e.type, retainCallC(e.type, `(ScrStr *)&${sym}`));
      }
      case "bigLit": {
        // An immortal static built at compile time: no parse, no allocation, and the +1 and every release are runtime no-ops.
        const bigSym = e.type.kind === "bigint" ? E.internBig(e.text) : null;
        if (bigSym !== null) return E.newImmortalTemp(e.type, `(ScrBigInt *)&${bigSym}`);
        const spelling = Buffer.from(e.text, "utf8");
        return E.newTemp(
          e.type,
          `scr_big_parse(${cStringLiteral(spelling)}, ${spelling.length})`,
        );
      }
      case "unitLit":
        // unitLits are consumed inline by the unionWrap case (a unit arm is
        // tag-only); one reaching the generic dispatch escaped its wrap.
        throw new Error(`emitter bug: bare unitLit '${e.unit}'`);
      case "varRef": {
        const local = E.currentLocals.get(e.localId);
        if (e.nullTest) {
          // "Is the pointer-backed binding NULL": no retain, no TDZ guard.
          if (!local && E.globalsById.has(e.localId)) return E.newTemp(e.type, `(${mangleGlobal(e.localId)} == NULL)`);
          if (local?.boxed) return E.newTemp(e.type, `(${mangleLocal(e.localId)}->slot == 0)`);
          return E.newTemp(e.type, `(${mangleLocal(e.localId)} == NULL)`);
        }
        if (!local && E.globalsById.has(e.localId)) {
          const gname = mangleGlobal(e.localId);
          const gl = E.globalsById.get(e.localId)!;
          if (gl.tdz) {
            // A module-scope binding read from a function created above
            // its declarator: the slot is still the NULL the linker laid
            // down, and retaining it is a null dereference, not a value.
            // The pointer-backed slot IS the sentinel (the boxed local's
            // TDZ guard above, one scope out) — throw Node's exact
            // catchable ReferenceError instead. Interned literals are
            // immortal (rc SIZE_MAX), so the ownership-taking thrower is
            // safe to hand them to.
            const errName = E.internLiteral("ReferenceError");
            const msg = E.internLiteral(`Cannot access '${gl.name}' before initialization`);
            E.line(`if (${gname} == NULL) { /* TDZ: module binding read before initialization */`);
            E.indent++;
            E.line(`scr_throw_error_named((ScrStr *)&${errName}, (ScrStr *)&${msg});`);
            E.emitUnwind();
            E.indent--;
            E.line(`}`);
          }
          if (!isRefCounted(e.type)) return E.newTemp(e.type, gname);
          return E.newTemp(e.type, gl.unattached ? `(${gname} == NULL ? NULL : ${retainCallC(e.type, gname)})` : retainCallC(e.type, gname));
        }
        const name = mangleLocal(e.localId);
        if (local?.boxed) {
          // Reads go through the shared binding; ref kinds come out +1.
          const acc = boxAccess(e.type);
          // A scalar TDZ box stores its value in a one-element ARRAY cell
          // (the raw scalar slot has no spare sentinel state): reads peek
          // the cell through the slot — the box keeps the array alive, so
          // no retain/release pair is needed for the copied-out scalar.
          const read =
            acc === "ref"
              ? `(${cType(e.type).trim()})scr_box_get_ref(${name})`
              : local?.tdz
                ? `scr_arr_get_${acc}((ScrArr *)(uintptr_t)${name}->slot, 0)`
                : `scr_box_get_${acc}(${name})`;
          if (local.tdz) {
            // Forward-captured const: an empty box is the temporal dead
            // zone — throw Node's exact catchable ReferenceError. The test
            // peeks the payload slot BEFORE the retaining read (get_ref on
            // an empty box would dereference NULL; the scalar cell peek
            // would too). Interned literals are immortal (rc SIZE_MAX), so
            // handing them to the ownership-taking thrower is safe.
            const errName = E.internLiteral("ReferenceError");
            const msg = E.internLiteral(`Cannot access '${local.name}' before initialization`);
            E.line(`if (${name}->slot == 0) { /* TDZ: read before initialization */`);
            E.indent++;
            E.line(`scr_throw_error_named((ScrStr *)&${errName}, (ScrStr *)&${msg});`);
            E.emitUnwind();
            E.indent--;
            E.line(`}`);
          }
          return E.newTemp(e.type, read);
        }
        return E.newTemp(e.type, isRefCounted(e.type) ? retainCallC(e.type, name) : name);
      }
      case "bin": {
        const l = E.emitExpr(e.left);
        const r = E.emitExpr(e.right);
        switch (e.op) {
          case "%":
            return E.newTemp(e.type, canonNum(e.type, `fmod(${l.name}, ${r.name})`, E.canonElided(e)));
          // `**` IS Math.pow — one spec operation (Number::exponentiate),
          // so one runtime entry. C pow() is NOT it: pow(1, NaN) and
          // pow(-1, ±Infinity) answer 1.0 where JS answers NaN, and this
          // lane answered the C values until scr_math_pow landed.
          case "**":
            return E.newTemp(e.type, canonNum(e.type, `scr_math_pow(${l.name}, ${r.name})`, E.canonElided(e)));
          // Two number operands: the NaN-marked undefined equals itself
          // (scr_num_same, scr_runtime.h); every other NaN is unequal, as in Node.
          case "===":
            return E.newTemp(e.type, e.left.type.kind === "f64" ? `scr_num_same(${l.name}, ${r.name})` : `${l.name} == ${r.name}`);
          case "!==":
            return E.newTemp(e.type, e.left.type.kind === "f64" ? `!scr_num_same(${l.name}, ${r.name})` : `${l.name} != ${r.name}`);
          // The bitwise six ride runtime helpers (ToInt32/ToUint32 wrap,
          // 5-bit shift masks, exact C-portable arithmetic shifts) -- the
          // `_inl` twins, which are static inline in scr_runtime.h. The
          // out-of-line scr_bit_* symbols still exist and still carry the
          // same semantics, but callgrind priced a CALL to one of them at
          // exactly 30 instructions per AND, 16 of which are the stack
          // frame and the jumps around it. The C compiler sees through the
          // inline form: a literal operand's ToUint32 folds away and an
          // invariant mask hoists. The LLVM backend keeps calling the
          // out-of-line symbol, so only this lane changes.
          case "&":
            return E.newTemp(e.type, `scr_bit_and_inl(${l.name}, ${r.name})`);
          case "|":
            return E.newTemp(e.type, `scr_bit_or_inl(${l.name}, ${r.name})`);
          case "^":
            return E.newTemp(e.type, `scr_bit_xor_inl(${l.name}, ${r.name})`);
          case "<<":
            return E.newTemp(e.type, `scr_bit_shl_inl(${l.name}, ${r.name})`);
          case ">>":
            return E.newTemp(e.type, `scr_bit_shr_inl(${l.name}, ${r.name})`);
          case ">>>":
            return E.newTemp(e.type, `scr_bit_ushr_inl(${l.name}, ${r.name})`);
          default:
            return E.newTemp(e.type, canonNum(e.type, `${l.name} ${e.op} ${r.name}`, E.canonElided(e)));
        }
      }
      case "unary": {
        const v = E.emitExpr(e.operand);
        if (e.op === "~") return E.newTemp(e.type, `scr_bit_not_inl(${v.name})`);
        return E.newTemp(e.type, canonNum(e.type, `${e.op}${v.name}`, E.canonElided(e)));
      }
      case "incDec": {
        // Expression-position ++/--: read, write ±1, yield old (postfix)
        // or new (prefix) — the yielded value is snapshotted into its own
        // temp, so later writes to the binding can't disturb it. Receivers
        // are always f64 (frontend fence), so no RC bookkeeping.
        const local = E.currentLocals.get(e.localId);
        const one = e.op === "+" ? "+ 1" : "- 1";
        if (local?.boxed) {
          const box = mangleLocal(e.localId);
          const old = E.newTemp(e.type, `scr_box_get_${boxAccess(e.type)}(${box})`);
          if (e.prefix) {
            const t = E.newTemp(e.type, canonNum(e.type, `${old.name} ${one}`));
            E.line(`scr_box_set_${boxAccess(e.type)}(${box}, ${t.name});`);
            return t;
          }
          E.line(`scr_box_set_${boxAccess(e.type)}(${box}, ${canonNum(e.type, `${old.name} ${one}`)});`);
          return old;
        }
        if (!local && !E.globalsById.has(e.localId)) {
          throw new Error(`emitter bug: incDec of unknown binding ${e.localId}`);
        }
        const target = local ? mangleLocal(e.localId) : mangleGlobal(e.localId);
        const t = E.newTemp(e.type, e.prefix ? canonNum(e.type, `${target} ${one}`) : target);
        E.line(`${target} = ${e.prefix ? t.name : canonNum(e.type, `${t.name} ${one}`)};`);
        return t;
      }
      case "fieldIncDec": {
        // ++/-- over a class FIELD in expression position: one receiver
        // evaluation, read-modify-write, old/new snapshotted into temps
        // like the local form. f64 fields compute in place; CHECKED-
        // DYNAMIC fields validate the number OUT (dynCheck — the catchable
        // TypeError on non-numbers), compute, and box the result back into
        // the slot. Unlink-then-release like fieldSet: the old box leaves
        // the heap edge before its count is given up (scr_cycle.c).
        const obj = E.emitExpr(e.obj);
        const field = `${obj.name}->${mangleField(e.field)}`;
        const one = e.op === "+" ? "+ 1" : "- 1";
        {
          const ord = orderRecordPlanCached(E.mod.classes ?? []).ordinalOf(e.className, e.field);
          if (ord !== null) E.line(`scr_ord_note(${obj.name}->${ORD_MEMBER}, ${ord});${E.srcComment(e.loc)}`);
        }
        if (!e.fieldDyn) {
          const old = E.newTemp(e.type, field);
          if (e.prefix) {
            const t = E.newTemp(e.type, canonNum(e.type, `${old.name} ${one}`));
            E.line(`${field} = ${t.name};${E.srcComment(e.loc)}`);
            return t;
          }
          E.line(`${field} = ${canonNum(e.type, `${old.name} ${one}`)};${E.srcComment(e.loc)}`);
          return old;
        }
        const helper = E.dynCheckHelper(e.type);
        const old = E.fallibleTemp(e.type, `${helper}(${field}, NULL)`);
        const next = E.newTemp(e.type, canonNum(e.type, `${old.name} ${one}`));
        const oldBox = `sc_t${E.tempCounter++}`;
        E.line(`ScrDyn *${oldBox} = ${field};`);
        E.line(`${field} = scr_dyn_new_num(${next.name});${E.srcComment(e.loc)}`);
        E.releaseValue(oldBox, DYN);
        return e.prefix ? next : old;
      }
      case "assignExpr": {
        // `x = e` in expression position: e evaluates once, the binding takes
        // its OWN reference (retain for ref kinds — the frame keeps the temp's
        // reference for the yielded value, released at statement end as usual),
        // and the temp is the expression's value. Mirrors the `assign`
        // statement's old-value release / boxed-set behavior exactly.
        const local = E.currentLocals.get(e.localId);
        const v = E.emitExpr(e.value);
        if (local?.boxed) {
          // box_set takes ownership of the passed reference, so hand it a
          // retained copy and keep the temp's own reference for the yield.
          const stored = isRefCounted(v.type) ? retainCallC(v.type, v.name) : v.name;
          E.line(`scr_box_set_${boxAccess(local.type)}(${mangleLocal(e.localId)}, ${stored});`);
          return v;
        }
        if (!local && !E.globalsById.has(e.localId)) {
          throw new Error(`emitter bug: assignExpr to unknown binding ${e.localId}`);
        }
        const target = local ? mangleLocal(e.localId) : mangleGlobal(e.localId);
        if (isRefCounted(v.type)) {
          // Old-value release is NULL-tolerant for globals (statics start
          // NULL); locals always hold a live value by definite assignment.
          E.releaseValue(target, v.type);
          E.line(`${target} = ${retainCallC(v.type, v.name)};`);
        } else {
          E.line(`${target} = ${v.name};`);
        }
        return v;
      }
      case "seqExpr": {
        // Statements mid-expression: C emission is linear, so each
        // statement emits in place (its own frame, exactly statement
        // position) and the result is an ordinary temp of the current
        // frame. The validator restricted stmts to straight-line writes —
        // no jump can leave the region.
        //
        // The region owns the hidden locals whose whole live range it is
        // (seqScopedLocals): they are released HERE rather than at block
        // exit. Leaving them in the block scope is what makes every later
        // unwind in that block name them — N property writes in one
        // function costing 1.5N² release lines instead of a constant
        // apiece. It is a SCOPE, not a frame, so an unwind from inside
        // the region still releases the region first and everything
        // outside it after (releaseForJump walks every scope, innermost
        // out). No C braces are introduced: the locals are still declared
        // once at the top of the function, and nothing is rescoped in the
        // emitted C.
        E.scopes.push([]);
        E.seqScopeAt.add(E.scopes.length - 1);
        let out: Temp;
        try {
          for (const s of e.stmts) E.emitStmt(s);
          // The value is produced BEFORE the region is released: a varRef
          // to a refcounted local comes out +1 into the enclosing
          // statement frame, so releasing the region cannot take the
          // expression's value with it.
          out = E.emitExpr(e.result);
        } finally {
          E.seqScopeAt.delete(E.scopes.length - 1);
          E.releaseFrame(E.scopes.pop()!);
        }
        return out;
      }
      case "dynDestrCheck": {
        // RequireObjectCoercible with V8's destructuring TypeError. dyn
        // values check in the runtime helper and pass through unchanged
        // (same temp, same ownership); island values check in the engine
        // (a fresh +1 cell for the same value comes back).
        const v = E.emitExpr(e.value);
        const first = e.firstProp !== undefined ? cStringLiteral(Buffer.from(e.firstProp, "utf8")) : "NULL";
        const spell = cStringLiteral(Buffer.from(e.spelling, "utf8"));
        if (e.value.type.kind === "jsval") {
          return E.fallibleTemp(e.type, `scr_jsval_destr_check(${v.name}, ${spell}, ${first})`);
        }
        const helper = dynDestrCheckHelper(E);
        E.line(`${helper}(${v.name}, ${spell}, ${first});${E.srcComment(e.loc)}`);
        E.emitPendingCheck();
        return v;
      }
      case "dynIterN": {
        // GetIterator + first-N steps as a fresh array (V8's exact
        // not-iterable TypeError on non-iterables): the dyn helper for
        // dyn operands, the engine's real iterator protocol for island
        // ones.
        const v = E.emitExpr(e.value);
        if (e.value.type.kind === "jsval") {
          return E.fallibleTemp(e.type, `scr_jsval_iter_n(${v.name}, ${e.count})`);
        }
        const helper = dynIterNHelper(E);
        return E.fallibleTemp(e.type, `${helper}(${v.name}, ${e.count})`);
      }
      case "dynArrFrom": {
        // Array.from(src) with no mapper over a dyn source: the runtime's
        // array-from walk (borrowed operand, owned fresh array, throws pending).
        const v = E.emitExpr(e.value);
        return E.fallibleTemp(e.type, `scr_dyn_arr_from(${v.name})`);
      }
      case "toBool": {
        // JS ToBoolean. The operand temp (for strings: owned by the current
        // frame) is only read here and released at statement end as usual.
        const v = E.emitExpr(e.operand);
        return E.newTemp(e.type, E.truthyC(v));
      }
      case "logical": {
        // JS value semantics: `a && b` ≡ `toBool(a) ? b : a`, `a || b` ≡
        // `toBool(a) ? a : b` — the result is an operand value, not a bool.
        // The left operand evaluates exactly once and its ownership moves
        // into the result temp; when the branch takes the right operand
        // instead, the stale left value is released first and the right
        // operand runs in its own frame (its leftover temps release inside
        // the branch). Same move/release dance as `ternary`.
        const l = E.emitExpr(e.left);
        E.moveTemp(l);
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)} = ${l.name};`);
        const truthy = E.truthyC({ name, type: e.type });
        E.line(`if (${e.op === "&&" ? truthy : `!(${truthy})`}) {`);
        E.indent++;
        if (isRefCounted(e.type)) E.releaseValue(name, e.type);
        E.emitBranchInto(name, e.right);
        E.indent--;
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        return { name, type: e.type };
      }
      case "ternary": {
        // Exactly one arm evaluates. Each arm runs in its own frame: the
        // chosen value's ownership moves to the result temp, everything
        // else the arm allocated is released inside its branch.
        const c = E.emitExpr(e.cond);
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        const emitArm = (arm: IrExpr) => {
          E.indent++;
          E.emitBranchInto(name, arm);
          E.indent--;
        };
        E.line(`if (${c.name}) {`);
        emitArm(e.then);
        E.line(`} else {`);
        emitArm(e.else_);
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        return { name, type: e.type };
      }
      case "optChain": {
        // `a?.b` / `f?.()`: the nullish test inverted. The receiver
        // evaluates once into an ordinary frame temp (borrowed — the frame
        // releases it at statement end). On a unit tag the result is the
        // interned undefined arm and the body never runs (argument side
        // effects included); otherwise the narrowed payload fills the bind
        // temp (+1, frame-owned, NULL-initialized so the unit path's frame
        // release is a no-op) and the body reads it through chainRecv.
        // Island-handle chain: the nullish test asks the engine value; the
        // unit path result is the engine's undefined (+1 cell), the body
        // runs lazily over the bound handle otherwise.
        if (e.receiver.type.kind === "jsval") {
          const r = E.emitExpr(e.receiver);
          const bind = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, bind)} = NULL;`);
          E.currentFrame().push({ name: bind, type: e.type });
          const name = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, name)};`);
          E.line(`if (scr_jsval_is_nullish(${r.name})) {`);
          E.indent++;
          E.line(`${name} = scr_jsval_undefined();`);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          E.line(`${bind} = scr_jsval_retain(${r.name});`);
          E.chainTemps.set(e.id, { name: bind, type: e.type });
          E.emitBranchInto(name, e.body);
          E.chainTemps.delete(e.id);
          E.indent--;
          E.line(`}`);
          E.currentFrame().push({ name, type: e.type });
          return { name, type: e.type };
        }
        // A dyn (dyn) receiver — the `rawName?.match(re)` step: the nullish
        // test reads the node's kind tag; the unit path is the undefined
        // dyn singleton (dyn results) or nothing (void bodies), the body
        // runs over the bound receiver otherwise (the validated dynamic
        // dispatch, its result converted back into the checked-dynamic tree by the
        // frontend's dynFrom wrap).
        if (e.receiver.type.kind === "dyn") {
          const r = E.emitExpr(e.receiver);
          const test = `(${r.name}->kind == SCR_DYN_UNDEF || ${r.name}->kind == SCR_DYN_NULL)`;
          const bind = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.receiver.type, bind)} = NULL;`);
          E.currentFrame().push({ name: bind, type: e.receiver.type });
          if (e.type.kind === "void") {
            E.line(`if (!${test}) {`);
            E.indent++;
            E.line(`${bind} = scr_dyn_retain(${r.name});`);
            E.chainTemps.set(e.id, { name: bind, type: e.receiver.type });
            E.frames.push([]);
            E.emitExpr(e.body);
            E.releaseFrame(E.frames.pop()!);
            E.chainTemps.delete(e.id);
            E.indent--;
            E.line(`}`);
            return { name: "", type: e.type };
          }
          if (e.type.kind !== "dyn") throw new Error("emitter bug: dyn optChain result kind");
          const name = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, name)};`);
          E.line(`if (${test}) {`);
          E.indent++;
          E.line(`${name} = scr_dyn_retain(scr_dyn_undefined());`);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          E.line(`${bind} = scr_dyn_retain(${r.name});`);
          E.chainTemps.set(e.id, { name: bind, type: e.receiver.type });
          E.emitBranchInto(name, e.body);
          E.chainTemps.delete(e.id);
          E.indent--;
          E.line(`}`);
          E.currentFrame().push({ name, type: e.type });
          return { name, type: e.type };
        }
        if (e.receiver.type.kind !== "union") throw new Error("emitter bug: optChain receiver is not a union");
        const def = E.unionsById.get(e.receiver.type.unionId);
        if (!def) throw new Error(`emitter bug: optChain of unknown union ${e.receiver.type.unionId}`);
        const unitTags = def.arms.flatMap((a, i) => (isUnitType(a) ? [i] : []));
        const narrowIdx = def.arms.findIndex((a) => !isUnitType(a));
        if (unitTags.length === 0 || narrowIdx < 0) throw new Error("emitter bug: optChain union arms");
        // MORE THAN ONE non-unit arm: the guard proves only "not nullish",
        // and what survives it is a SUB-UNION, not one arm — there is no
        // single payload type to peek. The bind is then the RECEIVER BOX
        // itself, retained, still carrying its own tag, and the FRONTEND
        // owns the narrowing (it typed chainRecv as this same receiver
        // union and set the body's checker type to the non-nullable one,
        // so the body's union-property read re-tags into the sub-union
        // through the ordinary narrowedRetagHelper). The shape of the
        // decision is derived from the arms, not carried on the node, so
        // the two ends cannot disagree: the frontend emits a multi-arm
        // optChain ONLY when it typed chainRecv this way.
        const subUnion = def.arms.length - unitTags.length > 1;
        const narrowed: IrType = subUnion ? e.receiver.type : def.arms[narrowIdx]!;
        // A plain local receiver the body cannot rewrite owns the union, and the union owns its payload, for the whole chain: read
        // both where they live. The bind's one reader (chainRecv) takes its own reference.
        const local = isRefCounted(narrowed) ? borrowableName(E, e.receiver, [e.body]) : null;
        const r = local === null ? E.emitExpr(e.receiver) : E.newBorrowedTemp(e.receiver.type, local);
        const bind = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(narrowed, bind)} = ${isRefCounted(narrowed) ? "NULL" : "0"};`);
        /* REGISTERED, AND INERT -- the reason is not the one this site was
         * first given. `narrowed` is NOT always refcounted: `number | null`
         * narrows to f64 and `boolean | null` to bool, so `n?.toFixed(x)` and
         * `b?.toString()` both bind a bare scalar here.
         *
         * What keeps the spill rule from mattering is that the bind has
         * exactly ONE reader -- the chain's `chainRecv` (this file's
         * `case "chainRecv"`), which mints its own temp through `newTemp` and
         * is therefore registered and spilled itself. That read is the
         * LEFTMOST evaluation in the chain body, so the bind is already dead
         * when any park inside the body happens.
         *
         * MEASURED 2026-10-10 on `maybe(4)?.toFixed(await pf(0))`: removing
         * this line leaves the answer `4.0` on both lanes, and the only TU
         * difference is one `double sc_tmp_sc_t3` frame field stored at the
         * park, reloaded after it, and never read. Keep the line -- it is the
         * rule, uniformly applied -- but do not expect a test to arm it, and
         * do not read 7472's two `optchain` lines as cover for it. */
        if (local === null) E.registerTemp({ name: bind, type: narrowed });
        const borrowed = subUnion ? r.name : `(${cType(narrowed).trim()})${uc.peek(r, r.name)}`;
        const test = unitTags.map((t) => `${uc.tag(r, r.name)} == ${t}`).join(" || ");
        const extract = local !== null
          ? borrowed + armNoteC(E, e.receiver.type.unionId, narrowed, narrowIdx)
          : subUnion
          ? retainCallC(narrowed, r.name)
          : (narrowed.kind === "f64"
              ? `${uc.getF64(r, r.name)}`
              : narrowed.kind === "bool"
                ? `${uc.getBool(r, r.name)}`
                : retainCallC(narrowed, `(${cType(narrowed).trim()})${uc.peek(r, r.name)}`)) +
            armNoteC(E, e.receiver.type.unionId, narrowed, narrowIdx);
        if (e.type.kind === "void") {
          // Statement form (cb?.()): no result value at all.
          E.line(`if (!(${test})) {`);
          E.indent++;
          E.line(`${bind} = ${extract};`);
          E.chainTemps.set(e.id, { name: bind, type: narrowed });
          E.frames.push([]);
          E.emitExpr(e.body);
          E.releaseFrame(E.frames.pop()!);
          E.chainTemps.delete(e.id);
          E.indent--;
          E.line(`}`);
          return { name: "", type: e.type };
        }
        // A dyn-typed chain (`pricing?.[key]` over an unknown-valued index
        // signature): the unit path is the undefined dyn value — dyn
        // represents undefined directly, no union wrapper exists.
        if (e.type.kind === "dyn") {
          const name = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, name)};`);
          E.line(`if (${test}) {`);
          E.indent++;
          E.line(`${name} = scr_dyn_retain(scr_dyn_undefined());`);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          E.line(`${bind} = ${extract};`);
          E.chainTemps.set(e.id, { name: bind, type: narrowed });
          E.emitBranchInto(name, e.body);
          E.chainTemps.delete(e.id);
          E.indent--;
          E.line(`}`);
          E.currentFrame().push({ name, type: e.type });
          return { name, type: e.type };
        }
        if (e.type.kind !== "union") throw new Error("emitter bug: optChain result is not a union");
        const undefTag = E.undefinedArmTag(e.type);
        if (undefTag < 0) throw new Error("emitter bug: optChain result lacks its undefined arm");
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        E.line(`if (${test}) {`);
        E.indent++;
        E.line(`${name} = ${E.unitInstanceRef(e.type.unionId, undefTag)};`);
        E.indent--;
        E.line(`} else {`);
        E.indent++;
        E.line(`${bind} = ${extract};`);
        E.chainTemps.set(e.id, { name: bind, type: narrowed });
        E.emitBranchInto(name, e.body);
        E.chainTemps.delete(e.id);
        E.indent--;
        E.line(`}`);
        E.currentFrame().push({ name, type: e.type });
        return { name, type: e.type };
      }
      case "chainRecv": {
        const bound = E.chainTemps.get(e.id);
        if (!bound) throw new Error(`emitter bug: chainRecv "${e.id}" outside its chain`);
        return E.newTemp(
          e.type,
          isRefCounted(e.type) ? retainCallC(e.type, bound.name) : bound.name,
        );
      }
      case "orDefault": {
        // `u || d` narrowed to the single non-unit arm: nullish's dance
        // with the per-union TRUTHY helper as the test — truthy extracts
        // the arm (+1 for ref kinds), falsy releases and runs the default.
        if (e.left.type.kind !== "union") throw new Error("emitter bug: orDefault left is not a union");
        const l = E.emitExpr(e.left);
        E.moveTemp(l);
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        // `negated` is the `&&` mirror: the same test decides, the two
        // arms of the `if` trade places (the left survives when FALSY),
        // so the ownership dance below is untouched.
        const test = `${E.unionTruthyHelper(e.left.type.unionId)}(${l.name})`;
        E.line(`if (${e.negated ? `!${test}` : test}) {`);
        E.indent++;
        if (e.retag !== undefined) {
          // The helper CONSUMES the left box (callees own their params), so
          // no release on this side — the falsy side still owns and frees it.
          // An unwind here produces the NULL dummy and never reaches the
          // frame push below, so the slot needs no early registration.
          E.line(`${name} = ${E.callTargetC(e.retag)}(${l.name});`);
          if (E.mayThrow.has(e.retag)) E.emitPendingCheck();
        } else {
          const arm = e.type;
          const read =
            (arm.kind === "f64"
              ? `${uc.getF64(l, l.name)}`
              : arm.kind === "bool"
                ? `${uc.getBool(l, l.name)}`
                : retainCallC(arm, `(${cType(arm).trim()})${uc.peek(l, l.name)}`)) +
            armNoteC(E, e.left.type.unionId, arm);
          E.line(`${name} = ${read};`);
          E.releaseValue(l.name, e.left.type);
        }
        E.indent--;
        E.line(`} else {`);
        E.indent++;
        E.releaseValue(l.name, e.left.type);
        E.emitBranchInto(name, e.right);
        E.indent--;
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        return { name, type: e.type };
      }
      case "nullish": {
        // `a ?? b`: logical's move/release dance with the left's runtime
        // TAG against its unit arms as the test. The left evaluates exactly
        // once (ownership moves out of the frame, manually managed below);
        // the right runs lazily in its own branch. Pass-through shape: the
        // result IS the left box. Narrowed shape: the single non-unit arm's
        // payload is extracted unionNarrow-style (+1 for ref kinds, the
        // checker proved the tag) and the left box is released.
        if (e.left.type.kind === "jsval") {
          // `a ?? b` on an island value: the engine's nullish test; the
          // right runs lazily in its branch (already jsval-typed).
          const l = E.emitExpr(e.left);
          E.moveTemp(l);
          const name = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, name)};`);
          E.line(`if (scr_jsval_is_nullish(${l.name})) {`);
          E.indent++;
          E.releaseValue(l.name, e.left.type);
          E.emitBranchInto(name, e.right);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          E.line(`${name} = ${l.name};`);
          E.indent--;
          E.line(`}`);
          E.registerTemp({ name, type: e.type });
          return { name, type: e.type };
        }
        if (e.left.type.kind === "dyn") {
          // `a ?? b` on a checked-dynamic left: the runtime kind decides
          // (UNDEF/NULL take the default; a wrapped island value asks the
          // engine); the right runs lazily in its branch (already dyn).
          const l = E.emitExpr(e.left);
          E.moveTemp(l);
          const name = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, name)};`);
          E.line(`if (scr_dyn_is_nullish(${l.name})) {`);
          E.indent++;
          E.releaseValue(l.name, e.left.type);
          E.emitBranchInto(name, e.right);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          E.line(`${name} = ${l.name};`);
          E.indent--;
          E.line(`}`);
          E.registerTemp({ name, type: e.type });
          return { name, type: e.type };
        }
        if (e.left.type.kind !== "union") throw new Error("emitter bug: nullish left is not a union");
        const def = E.unionsById.get(e.left.type.unionId);
        if (!def) throw new Error(`emitter bug: nullish of unknown union ${e.left.type.unionId}`);
        const unitTags = def.arms.flatMap((a, i) => (isUnitType(a) ? [i] : []));
        if (unitTags.length === 0) throw new Error("emitter bug: nullish union lacks unit arms");
        const l = E.emitExpr(e.left);
        E.moveTemp(l);
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        const test = unitTags.map((t) => `${uc.tag(l, l.name)} == ${t}`).join(" || ");
        E.line(`if (${test}) {`);
        E.indent++;
        E.releaseValue(l.name, e.left.type);
        E.emitBranchInto(name, e.right);
        E.indent--;
        E.line(`} else {`);
        E.indent++;
        const leftUnionId = e.left.type.unionId;
        const extractC = (arm: IrType): string =>
          (arm.kind === "f64"
            ? `${uc.getF64(l, l.name)}`
            : arm.kind === "bool"
              ? `${uc.getBool(l, l.name)}`
              : retainCallC(arm, `(${cType(arm).trim()})${uc.peek(l, l.name)}`)) +
          armNoteC(E, leftUnionId, arm);
        if (typeEquals(e.type, e.left.type)) {
          E.line(`${name} = ${l.name};`);
        } else if (e.type.kind === "union") {
          // The RETAGGED shape (lowerNullishCoalesce): the default widened
          // the result union, so the surviving payload moves into the
          // result's matching arm. The extraction is the narrowed shape's
          // (+1 on ref arms) and the wrap is unionWrap's, composed — the
          // +1 is exactly the ownership the new box takes. Unit tags cannot
          // reach here (the test above owns them), so the LAST non-unit arm
          // is the chain's fallthrough and no invalid-tag case exists.
          const resDef = E.unionsById.get(e.type.unionId);
          if (!resDef) throw new Error(`emitter bug: nullish retag into unknown union ${e.type.unionId}`);
          const wrapC = (arm: IrType): string => {
            const dst = resDef.arms.findIndex((b) => typeEquals(b, arm));
            if (dst < 0) throw new Error(`emitter bug: nullish retag arm ${arm.kind} outside the result union`);
            if (arm.kind === "f64") return `${uc.newF64(e.type, dst, extractC(arm))}`;
            if (arm.kind === "bool") return `${uc.newBool(e.type, dst, extractC(arm))}`;
            const rc = vAdapters(arm);
            return `${uc.newRef(e.type, dst, extractC(arm), `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))}`;
          };
          const nonUnit = def.arms.flatMap((a, t) => (isUnitType(a) ? [] : [[a, t] as const]));
          if (nonUnit.length === 0) throw new Error("emitter bug: nullish retag over an all-unit union");
          nonUnit.forEach(([arm, tag], i) => {
            const last = i === nonUnit.length - 1;
            if (last) {
              if (i > 0) {
                E.line(`} else {`);
                E.indent++;
              }
              E.line(`${name} = ${wrapC(arm)};`);
              if (i > 0) {
                E.indent--;
                E.line(`}`);
              }
              return;
            }
            E.line(i === 0 ? `if (${uc.tag(l, l.name)} == ${tag}) {` : `} else if (${uc.tag(l, l.name)} == ${tag}) {`);
            E.indent++;
            E.line(`${name} = ${wrapC(arm)};`);
            E.indent--;
          });
          E.releaseValue(l.name, e.left.type);
        } else {
          E.line(`${name} = ${extractC(e.type)};`);
          E.releaseValue(l.name, e.left.type);
        }
        E.indent--;
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        return { name, type: e.type };
      }
      case "strConcat": {
        // `a + b + c ...` is a LEFT-NESTED chain: three or more operands go to ONE exact-size runtime call (scr_str_concat3..8) instead of a fold
        // that allocates each intermediate and gives every result of 512 bytes or more +50% slack. Operand evaluation order is unchanged.
        const chain = flattenStrConcat(e);
        if (chain.length >= 3) {
          const names = chain.map((x) => E.emitExpr(x).name);
          let acc = names[0]!;
          let i = 1;
          let res: ReturnType<typeof E.newTemp> | undefined;
          while (i < names.length) {
            const take = Math.min(7, names.length - i);
            const group = [acc, ...names.slice(i, i + take)];
            res = E.newTemp(e.type, `${concatFn(group.length)}(${group.join(", ")})`);
            acc = res.name;
            i += take;
          }
          return res!;
        }
        const l = E.emitExpr(e.left);
        const r = E.emitExpr(e.right);
        return E.newTemp(e.type, `scr_str_concat(${l.name}, ${r.name})`);
      }
      case "strEq": {
        const l = emitBorrowedLocal(E, e.left, [e.right]);
        const r = emitBorrowedLocal(E, e.right, []);
        return E.newTemp(e.type, E.mod.absentStrings === true
            ? `${e.negated ? "!" : ""}scr_str_eq_marker(${l.name}, ${r.name})`
            : `${e.negated ? "!" : ""}scr_str_eq(${l.name}, ${r.name})`);
      }
      case "strCmp": {
        const l = emitBorrowedLocal(E, e.left, [e.right]);
        const r = emitBorrowedLocal(E, e.right, []);
        const fn = e.utf16 === true ? "scr_str_cmp_u16" : "scr_str_cmp";
        // A module that can hold the absent string: every relational operator against it is false (undefined -> NaN); the test is two pointer compares.
        if (E.mod.absentStrings === true) {
          return E.newTemp(e.type, `(${l.name} != (ScrStr *)scr_str_absent_sentinel && ${r.name} != (ScrStr *)scr_str_absent_sentinel && ${fn}(${l.name}, ${r.name}) ${e.op} 0)`);
        }
        return E.newTemp(e.type, `${fn}(${l.name}, ${r.name}) ${e.op} 0`);
      }
      case "toString": {
        // String(dyn) only looks at the value (the result is a new string): a plain local dyn is read where it lives.
        const v = e.operand.type.kind === "dyn" ? emitBorrowedLocal(E, e.operand, []) : E.emitExpr(e.operand);
        if (v.type.kind === "union") {
          // The ARM value's ToString via the per-union interned helper
          // (unit arms are interned literals, string arms retain the
          // payload, f64/bool arms format). Box borrowed; result +1.
          const t = E.newTemp(e.type, `${E.unionToStrHelper(v.type.unionId)}(${v.name})`);
          // A RECORD arm whose shape armed the hidden toString slot runs
          // USER CODE inside that helper (scr_rec_tostr), so the result
          // temp joins the frame BEFORE the check, exactly like the dyn
          // arm below and exactly like the LLVM tier's union arm. Without
          // it the throw is DELIVERED LATE: the helper answers "" and the
          // rest of the expression runs, so a `String(x) + x.toString()`
          // over a throwing toString calls it TWICE where Node calls it
          // once and stops.
          const def = E.unionsById.get(v.type.unionId);
          if (def?.arms.some((a) => a.kind === "record" && E.recordsById.get(a.shapeId)?.tostr === true)) {
            E.emitPendingCheck();
          }
          return t;
        }
        if (v.type.kind === "caught") {
          // String(e) over the exception snapshot. Box borrowed; result +1.
          return E.newTemp(e.type, `scr_caught_to_string(${v.name})`);
        }
        if (v.type.kind === "dyn") {
          // String(unknown): dispatch over the dyn kind (dynToStrHelper —
          // Node's String() incl. arrays-join and "[object Object]").
          // The walker runs the value's OWN toString where the tree
          // carries one, so it can leave a catchable exception pending;
          // the result temp joins the frame BEFORE the check so an unwind
          // releases the empty-string dummy the walker returns.
          //
          // `+` asks for ToPrimitive's DEFAULT hint instead, which reads
          // `valueOf` before `toString` — a different runtime entry point
          // because it is a different conversion, not a variant of this
          // one. It answers NULL rather than a dummy on a throw, so the
          // temp is the pending-check's own value either way.
          // The two spellings that differ ONLY for a Symbol: `${u}` throws
          // (ToString), String(u) answers "Symbol(desc)".
          const call = e.hint === "default"
            ? `scr_dyn_to_primitive_string(${v.name})`
            : e.hint === "template"
              ? `scr_dyn_template_to_string(${v.name}, ${E.dynToStrHelper()})`
              : `scr_dyn_string_explicit(${v.name}, ${E.dynToStrHelper()})`;
          const t = E.newTemp(e.type, call);
          E.emitPendingCheck();
          return t;
        }
        if (v.type.kind === "record") {
          // String(record) / `${record}` / record.toString(): the shape's
          // HIDDEN per-instance toString slot where it armed one, and
          // Object.prototype.toString's constant otherwise. The operand
          // temp was emitted above (effects and RC ride the frame like any
          // other statement temp).
          //
          // The slot is NULL on every record nothing carried a toString
          // into — a source literal, a toString-less class — and NULL is
          // exactly when the constant IS Node's answer, so scr_rec_tostr
          // answers the same interned text this used to fold. Where it is
          // filled the call is USER CODE (a class's own toString, or the
          // source object's through the dyn walker) and can throw, so the
          // result temp joins the frame BEFORE the pending check, like the
          // dyn arm above.
          if (E.recordsById.get(v.type.shapeId)?.tostr === true) {
            const t = E.newTemp(e.type, `scr_rec_tostr(${v.name}->${TOSTR_MEMBER})`);
            E.emitPendingCheck();
            return t;
          }
          const sym = E.internLiteral("[object Object]");
          return E.newTemp(e.type, retainCallC(e.type, `(ScrStr *)&${sym}`));
        }
        const fn = v.type.kind === "bool" ? "scr_bool_to_scrstr" : "scr_f64_to_scrstr";
        return E.newTemp(e.type, `${fn}(${v.name})`);
      }
      case "strIntrinsic": {
        // Receiver and string arguments are owned temps in the current
        // frame; every scr_str_* method BORROWS them (frame release at
        // statement end still applies). String-returning methods hand back
        // a +1 reference, which newTemp registers in the frame like any
        // other owned string temp. Omitted optional args get the C-side
        // defaults from the strIntrinsic convention (ir/nodes.ts): indexOf position 0, slice start 0,
        // slice end INFINITY (math.h is always included).
        // Every scr_str_* method only borrows its operands, so a plain local operand is read where it lives (emitBorrowedLocal): no retain,
        // no frame entry, no release.
        const r = emitBorrowedLocal(E, e.receiver, e.args);
        // A module that can hold the absent string: a member use of it is Node's TypeError, before the arguments evaluate (pending check follows).
        const absentMember = E.mod.absentStrings === true ? absentRecvMember(e.method) : undefined;
        if (absentMember !== undefined) emitAbsentMemberCheckC(E, r.name, absentMember);
        const args = e.args.map((a, i) => emitBorrowedLocal(E, a, e.args.slice(i + 1)));
        const method = e.method;
        switch (method) {
          case "length":
            return E.newTemp(e.type, `scr_str_utf16_len(${r.name})`);
          case "charCodeAt": {
            if (e.asciiSpan === undefined) return E.newTemp(e.type, `scr_str_char_code_at(${r.name}, ${args[0]!.name})`);
            const span = E.emitExpr({ kind: "varRef", localId: e.asciiSpan, type: F64, loc: e.loc });
            return E.newTemp(e.type, `scr_str_code_in_span(${r.name}, ${args[0]!.name}, ${span.name})`);
          }
          case "charAt":
            return E.newTemp(e.type, `scr_str_char_at(${r.name}, ${args[0]!.name})`);
          case "indexOf":
            return E.newTemp(
              e.type,
              `scr_str_index_of(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "0"})`,
            );
          case "includes":
            // The position form is indexOf's clamp exactly (the spec
            // routes both through StringIndexOf): found ⇔ index != -1.
            if (args[1]) {
              return E.newTemp(
                e.type,
                `scr_str_index_of(${r.name}, ${args[0]!.name}, ${args[1].name}) != -1`,
              );
            }
            return E.newTemp(e.type, `scr_str_includes(${r.name}, ${args[0]!.name})`);
          case "startsWith":
            if (args[1]) {
              return E.newTemp(
                e.type,
                `scr_str_starts_with_at(${r.name}, ${args[0]!.name}, ${args[1].name})`,
              );
            }
            return E.newTemp(e.type, `scr_str_starts_with(${r.name}, ${args[0]!.name})`);
          case "endsWith":
            return E.newTemp(e.type, `scr_str_ends_with(${r.name}, ${args[0]!.name})`);
          case "slice":
            return E.newTemp(
              e.type,
              `scr_str_slice(${r.name}, ${args[0]?.name ?? "0"}, ${args[1]?.name ?? "INFINITY"})`,
            );
          case "substring":
            return E.newTemp(
              e.type,
              `scr_str_substring(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "INFINITY"})`,
            );
          case "substr":
            return E.newTemp(
              e.type,
              `scr_str_substr(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "INFINITY"})`,
            );
          case "repeat":
            return E.newTemp(e.type, `scr_str_repeat(${r.name}, ${args[0]!.name})`);
          case "trim":
            return E.newTemp(e.type, `scr_str_trim(${r.name})`);
          case "trimStart":
            return E.newTemp(e.type, `scr_str_trim_start(${r.name})`);
          case "trimEnd":
            return E.newTemp(e.type, `scr_str_trim_end(${r.name})`);
          case "split":
            return E.newTemp(e.type, `scr_str_split(${r.name}, ${args[0]!.name})`);
          case "padStart":
            return E.newTemp(
              e.type,
              `scr_str_pad_start(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          case "padEnd":
            return E.newTemp(
              e.type,
              `scr_str_pad_end(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          // The lre-backed pair (scr_regex.c): the IR's presence flips the
          // regex link switch, so the symbols always resolve.
          case "toLowerCase":
            return E.newTemp(e.type, `scr_str_to_lower(${r.name})`);
          case "toUpperCase":
            return E.newTemp(e.type, `scr_str_to_upper(${r.name})`);
          // The well-formedness pair: no-ops over well-formed storage
          // (constant true / retained identity; scr_string.c).
          case "isWellFormed":
            return E.newTemp(e.type, `scr_str_is_well_formed(${r.name})`);
          case "toWellFormed":
            return E.newTemp(e.type, `scr_str_to_well_formed(${r.name})`);
          case "localeCompare":
            return E.newTemp(e.type, `scr_str_locale_compare(${r.name}, ${args[0]!.name})`);
          case "localeCompareMode":
            return E.newTemp(e.type, `scr_str_locale_compare_mode(${r.name}, ${args[0]!.name}, ${args[1]!.name})`);
          case "toLocaleLowerCase":
          case "toLocaleUpperCase":
            // An invalid language tag throws Node's catchable RangeError (pending check after the call, NULL result).
            return E.fallibleTemp(e.type, `scr_str_to_locale_case(${r.name}, ${args[0]!.name}, ${method === "toLocaleLowerCase" ? 1 : 0})`);
          case "normalize":
            // Throws a catchable RangeError for an invalid form: the pending
            // check follows the call (the result is NULL on that path).
            return E.fallibleTemp(e.type, `scr_str_normalize(${r.name}, ${args[0]!.name})`);
          case "cpAt":
            return E.newTemp(e.type, `scr_str_cp_at(${r.name}, ${args[0]!.name})`);
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "regexLit": {
        // One immortal static per (pattern, flags) pair; the +1 retain is a
        // no-op on immortals but keeps the owned-temps discipline uniform.
        // Pattern/flags strings are interned NOW so the literal table is
        // complete when emit() assembles the file.
        const key = `${e.flags}/${e.pattern}`;
        let sym = E.regexInstances.get(key);
        if (!sym) {
          sym = `sc_re_${E.regexInstances.size}`;
          E.regexInstances.set(key, sym);
          E.internLiteral(e.pattern);
          E.internLiteral(e.flags);
        }
        // A /g or /y literal carries lastIndex, and JS builds a NEW RegExp
        // object per evaluation: clone the immortal (a fresh +1 heap regex
        // sharing its bytecode, lastIndex 0). Every other literal stays the
        // immortal immutable static.
        if (/[gy]/.test(e.flags) || e.fresh === true) return E.newTemp(e.type, `scr_regex_clone(&${sym})`);
        return E.newTemp(e.type, `scr_regex_retain(&${sym})`);
      }
      case "templateStrings": {
        // One immortal static string array per template SITE (the key);
        // the +1 retain is a no-op on immortals but keeps the owned-temps
        // discipline uniform. Cooked strings intern NOW so the literal
        // table is complete when emit() assembles the file.
        let inst = E.templateStringsInstances.get(e.key);
        if (!inst) {
          inst = { sym: `sc_tsa_${E.templateStringsInstances.size}`, cooked: e.cooked };
          E.templateStringsInstances.set(e.key, inst);
          for (const s of e.cooked) E.internLiteral(s);
        }
        return E.newTemp(e.type, `scr_arr_retain(&${inst.sym})`);
      }
      case "regexIntrinsic": {
        // Receiver and args are borrowed frame temps; string/array results
        // come back +1 and join the frame via newTemp. replaceAll and split
        // may THROW (catchable) — fallibleTemp emits the pending check.
        const r = E.emitExpr(e.receiver);
        // A module that can hold the absent string: a member use of it is Node's TypeError, before the arguments evaluate.
        const absentAware = E.mod.absentStrings === true;
        if (absentAware && e.receiver.type.kind === "string") {
          const am = absentRegexRecvMember(e.method);
          if (am !== undefined) emitAbsentMemberCheckC(E, r.name, am);
        }
        const args = e.args.map((a) => E.emitExpr(a));
        const method = e.method;
        switch (method) {
          case "test":
            return E.newTemp(e.type, `scr_regex_test(${r.name}, ${args[0]!.name})`);
          case "exec":
          case "match": {
            // +1 string[] or NULL from the runtime; the `string[] | null`
            // union wraps type-directedly, the process.envGet convention.
            if (e.type.kind !== "union") throw new Error("emitter bug: match result not a union");
            const def = E.unionsById.get(e.type.unionId);
            const arrTag = def ? def.arms.findIndex((a) => a.kind === "array") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (arrTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: match union lacks its arms");
            }
            const m = E.newTemp(arrayOf(STRING), `${method === "exec" ? "scr_regex_exec" : "scr_regex_match"}(${r.name}, ${args[0]!.name})`);
            E.moveTemp(m); // moves into the union box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, arrTag, m.name, `&scr_arr_retain_v`, `&scr_arr_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${m.name} ? ${present} : ${absent}`);
          }
          case "matchAll":
            // Every match drained eagerly into a fresh +1 string[][];
            // throws Node's TypeError on a non-global regex (catchable —
            // fallibleTemp's pending check).
            return E.fallibleTemp(e.type, `scr_regex_match_all(${r.name}, ${args[0]!.name})`);
          case "matchAllInto":
            // matchAll's companion-index form: args[1] (a number[]) also
            // receives each match's UTF-16 start index.
            return E.fallibleTemp(
              e.type,
              `scr_regex_match_all_into(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          case "replaceRowsInto":
            return E.fallibleTemp(
              e.type,
              `scr_regex_replace_rows_into(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          case "search":
            // First-match index or -1 — a plain double; never throws.
            return E.newTemp(e.type, `scr_regex_search(${r.name}, ${args[0]!.name})`);
          case "lastIndex":
            return E.newTemp(e.type, `scr_regex_get_last_index(${r.name})`);
          case "setLastIndex":
            E.line(`scr_regex_set_last_index(${r.name}, ${args[0]!.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "execIndexOf":
            return E.newTemp(e.type, `scr_regex_index_of(${r.name})`);
          case "rowAbsent":
            return E.newTemp(e.type, `scr_regex_row_absent(${r.name}, ${args[0]!.name})`);
          case "rowDyn":
            return E.newTemp(e.type, `scr_regex_row_dyn_new(${r.name})`);
          case "inputOf":
            return E.newTemp(e.type, `scr_regex_row_input_new(${r.name})`);
          case "source":
            return E.newTemp(e.type, `scr_regex_source(${r.name})`);
          case "flags":
            return E.newTemp(e.type, `scr_regex_flags(${r.name})`);
          case "replace":
            return E.newTemp(
              e.type,
              `scr_regex_replace(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          case "replaceAll":
            return E.fallibleTemp(
              e.type,
              `scr_regex_replace_all(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
          case "split":
            return E.fallibleTemp(e.type, `scr_regex_split(${r.name}, ${args[0]!.name})`);
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "arrayLit": {
        // Allocate, then push each element in order. Ownership of refcounted
        // plain elements moves into the array (interned literals are
        // immortal, so the array's eventual release of them is a no-op).
        // SPREAD positions hold a same-typed source array (borrowed): its
        // elements copy in — _get_ref returns +1 and _push_ref takes
        // ownership, so the copy loop is RC-balanced; the length is
        // snapshotted before the loop.
        if (e.type.kind !== "array") throw new Error("emitter bug: arrayLit of non-array type");
        const elem = e.type.elem;
        const arr = E.newTemp(e.type, E.arrNewC(elem, e.elems.length));
        const acc = elemAccess(elem);
        const spreadSet = new Set(e.spreads ?? []);
        const holeSet = new Set(e.holes ?? []);
        e.elems.forEach((el, i) => {
          // An elision is a HOLE: the typed placeholder is not evaluated, the slot takes the marker.
          if (holeSet.has(i)) {
            E.line(`scr_arr_push_${acc}(${arr.name}, ${E.holeElemC(elem)});`);
            return;
          }
          // Each element expression gets its OWN release scope, exactly as a
          // record literal's field initializers do. The element VALUE still
          // moves into the array (moveTemp reaches through every frame);
          // what dies here is the expression's leftover intermediates — the
          // retained receiver, the object it was read out of, the read that
          // fed the push — which are dead the moment the element is pushed
          // and which the statement frame would otherwise carry to the end
          // of the literal. A SPREAD's source array is borrowed for the copy
          // loop and dies with the same scope, one element later than the
          // loop that reads it.
          //
          // That accumulation is what made the emission QUADRATIC: every
          // may-throw element emits an `if (scr_exc_pending())` whose unwind
          // releases the whole live frame, so element k's cleanup listed
          // every temp of elements 0..k. With a per-element scope the live
          // frame between two elements is the array and nothing else, so
          // every cleanup block is the same constant size and the emission
          // is linear in the element count.
          //
          // The RELEASES THEMSELVES ARE UNCHANGED in count, in order and in
          // type — they move earlier within the same literal, to the point
          // after which nothing can read them. An unwind still releases
          // everything live: releaseForJump walks all frames.
          E.frames.push([]);
          try {
            const v = E.emitExpr(el);
            if (spreadSet.has(i)) {
              const n = `sc_i${E.tempCounter++}`;
              E.line(`scr_arr_reserve_spread(${arr.name}, ${v.name}, ${e.elems.length - i - 1});`);
              E.line(`for (size_t ${n} = 0, ${n}_len = (size_t)scr_arr_len(${v.name}); ${n} < ${n}_len; ${n}++) {`);
              E.indent++;
              // A COPY: an ABSENT slot copies through as absent (JS spreads
              // holes too), which is what scr_arr_copy_ref does and what
              // scr_arr_get_ref refuses.
              E.line(`scr_arr_push_${acc}(${arr.name}, ${E.copyReadC((v.type as IrType & { kind: "array" }).elem, v.name, `(double)${n}`)});`);
              E.indent--;
              E.line(`}`);
              return;
            }
            if (acc === "ref") E.moveTemp(v);
            E.line(`scr_arr_push_${acc}(${arr.name}, ${v.name});`);
          } finally {
            E.releaseFrame(E.frames.pop()!);
          }
        });
        return arr;
      }
      case "arrayNewLen": {
        // Mapper-less Array.from({ length: n }): a length-n array of
        // ABSENT slots — the interned undefined arm for unions carrying
        // one (immortal: pushing owes no retain), NULL for every other
        // ref element kind (assign before reading — SEMANTICS.md 46). The
        // `i <= n - 1` bound is ToLength for the lengths that terminate:
        // fractions truncate, negative/NaN produce an empty array.
        if (e.type.kind !== "array") throw new Error("emitter bug: arrayNewLen of non-array type");
        const elem = e.type.elem;
        const n = E.emitExpr(e.length);
        if (e.checked === true) {
          // `new Array(n)`: ArrayCreate's length check FIRST, so a bad
          // length is Node's RangeError before anything is allocated.
          E.line(`scr_arr_length_gate(${n.name});`);
          E.emitPendingCheck();
        }
        if (e.zeros === true) return E.newTemp(e.type, `scr_arr_new_zeros(${n.name})`);
        const arr = E.newTemp(e.type, E.arrNewC(elem, 0));
        // The ABSENT value, one spelling for all three producers (this
        // node, setLength's growth arm, and arrayClear's tombstone write).
        // `new Array(n)` (checked) makes HOLES (the in-band marker); the
        // mapper-less Array.from({length: n}) fills explicit undefined.
        // A ref-element hole is a zero word: the slots come zeroed, so the pages nothing writes stay unmapped.
        if (e.checked === true && elemAccess(elem) === "ref") {
          E.line(`scr_arr_set_holes(${arr.name}, ${n.name});`);
          return arr;
        }
        const fill = e.checked === true ? E.holeElemC(elem) : E.absentElemC(elem);
        // SCALAR slots take their zero. They have no absent value that
        // isn't a lie on read, so the frontend only builds this node for
        // them when it has PROVEN every slot is written before any read
        // (the whole-range fill and the counting-loop fill) — the zero is
        // never observed.
        const i = `sc_i${E.tempCounter++}`;
        E.line(`for (double ${i} = 0; ${i} <= ${n.name} - 1; ${i} += 1) {`);
        E.indent++;
        E.line(`scr_arr_push_${elemAccess(elem)}(${arr.name}, ${fill});`);
        E.indent--;
        E.line(`}`);
        return arr;
      }
      case "arrayGet": {
        // The read only looks at the array (a ref element comes back +1, retained by the runtime): a plain local array is read where it lives.
        const arr = emitBorrowedLocal(E, e.arr, [e.index]);
        const idx = E.emitExpr(e.index);
        if (e.arr.type.kind !== "array") throw new Error("emitter bug: arrayGet on non-array");
        // Ref-element reads return +1 (the runtime retains); newTemp
        // registers the owned temp in the frame like any other.
        const acc = elemAccess(e.arr.type.elem);
        if (e.holeOnMiss) return E.newTemp(e.type, `scr_arr_get_f64_hole(${arr.name}, ${idx.name})`);
        // A dyn / undefined-armed union slot can be a HOLE (NULL): it reads as undefined.
        if (acc === "ref" && !e.tryRef) {
          const uh = E.undefHoleReadC(e.arr.type.elem);
          if (uh !== null) return E.newTemp(e.type, `scr_arr_get_ref_or(${arr.name}, ${idx.name}, (void *)${uh})`);
        }
        if (e.nanOnMiss) return E.newTemp(e.type, `scr_arr_get_f64_nan(${arr.name}, ${idx.name})`);
        if (e.tryRef) return E.newTemp(e.type, `scr_arr_try_ref(${arr.name}, ${idx.name})`);
        if (e.inRange && acc === "f64") return E.newTemp(e.type, `scr_arr_nochk_f64(${arr.name}, ${idx.name})`);
        if (e.inRange && acc === "bool") return E.newTemp(e.type, `scr_arr_nochk_bool(${arr.name}, ${idx.name})`);
        return E.newTemp(e.type, `scr_arr_get_${acc}(${arr.name}, ${idx.name})`);
      }
      case "arrIntrinsic": {
        // The per-iteration slot tests read a scalar out without running user code, so a
        // stable binding keeps owning its receiver (no retain/release pair per test).
        const r = e.method === "hasSlot" || e.method === "hasIndex"
          ? emitStableReceiver(E, e.receiver, e.args)
          : e.method === "length"
            ? emitBorrowedLocal(E, e.receiver, e.args)
            : E.emitExpr(e.receiver);
        if (e.receiver.type.kind !== "array") throw new Error("emitter bug: arrIntrinsic on non-array");
        const acc = elemAccess(e.receiver.type.elem);
        const method = e.method;
        switch (method) {
          case "length":
            return E.newTemp(e.type, `scr_arr_len(${r.name})`);
          case "hasHoles":
            return E.newTemp(e.type, `scr_arr_has_holes(${r.name})`);
          case "compactHoles":
            return E.newTemp(e.type, `scr_arr_compact_holes(${r.name})`);
          case "pushAll":
            return E.newTemp(e.type, `scr_arr_push_all(${r.name}, ${E.emitExpr(e.args[0]!).name})`);
          case "clearIndex":
            E.line(`scr_arr_clear_index(${r.name}, ${E.emitExpr(e.args[0]!).name});`);
            return { name: "", type: e.type };
          case "hasSlot":
            return E.newTemp(e.type, `scr_arr_has_slot_${acc}(${r.name}, ${E.emitExpr(e.args[0]!).name})`);
          case "hasIndex":
            return E.newTemp(e.type, `scr_arr_has_index${acc === "ref" ? "_ref" : acc === "f64" ? "_f64" : ""}(${r.name}, ${E.emitExpr(e.args[0]!).name})`);
          case "push": {
            // Variadic like JS: every argument evaluates first (left to
            // right — an argument reading the array sees the pre-push
            // state), then each appends in order. Ownership of refcounted
            // arguments moves into the array; the result is the new length
            // (f64) — the last push's return, or the unchanged length for
            // Node's no-op zero-argument call.
            const vs = e.args.map((a) => E.emitExpr(a));
            if (acc === "ref") vs.forEach((v) => E.moveTemp(v));
            for (let i = 0; i < vs.length - 1; i++) {
              E.line(`scr_arr_push_${acc}(${r.name}, ${vs[i]!.name});`);
            }
            const last = vs[vs.length - 1];
            // The guarded push of a program that freezes arrays of this type (a frozen array throws in any code).
            if (last && e.frozenGuard !== undefined) {
              const gp = E.newTemp(e.type, "0");
              E.line(`if (__builtin_expect(((${r.name})->flags & SCR_ARR_FROZEN) != 0, 0)) {`);
              E.indent++;
              E.line(`${gp.name} = scr_arr_push_${acc}_fz(${r.name}, ${last.name});`);
              E.emitUnwindIf(`${gp.name} < 0`); // -1: the array is frozen and refused the push (exception pending)
              E.indent--;
              E.line(`} else {`);
              E.indent++;
              E.line(`${gp.name} = scr_arr_push_${acc}(${r.name}, ${last.name});`);
              E.indent--;
              E.line(`}`);
              return gp;
            }
            return last
              ? E.newTemp(e.type, `scr_arr_push_${acc}(${r.name}, ${last.name})`)
              : E.newTemp(e.type, `scr_arr_len(${r.name})`);
          }
          case "unshift": {
            // push's mirror at the FRONT. Arguments evaluate LEFT TO RIGHT
            // (JS order — one reading the array sees the pre-unshift
            // state), then unshift RIGHT TO LEFT, which lands them at the
            // head in declaration order. Ownership of refcounted arguments
            // moves into the array, exactly like push; the result is the
            // new length, or the unchanged one for Node's no-op
            // zero-argument call.
            const vs = e.args.map((a) => E.emitExpr(a));
            if (acc === "ref") vs.forEach((v) => E.moveTemp(v));
            for (let i = vs.length - 1; i > 0; i--) {
              E.line(`scr_arr_unshift_${acc}(${r.name}, ${vs[i]!.name});`);
            }
            const first = vs[0];
            return first
              ? E.newTemp(e.type, `scr_arr_unshift_${acc}(${r.name}, ${first.name})`)
              : E.newTemp(e.type, `scr_arr_len(${r.name})`);
          }
          case "reverse":
            // In place, receiver (+1) back — the JS identity a.reverse()
            // === a. No element's refcount moves (slots only swap).
            return E.newTemp(e.type, `scr_arr_reverse(${r.name})`);
          case "copyWithin": {
            // In-place run copy, receiver (+1) back. All three indices are
            // present in the IR (the frontend completes an omitted end
            // with +Infinity), so the runtime's one ladder sees every
            // form.
            const target = E.emitExpr(e.args[0]!);
            const start = E.emitExpr(e.args[1]!);
            const end = E.emitExpr(e.args[2]!);
            return E.newTemp(
              e.type,
              `scr_arr_copy_within(${r.name}, ${target.name}, ${start.name}, ${end.name})`,
            );
          }
          case "fill": {
            // In-place write over the clamped range; answers the receiver
            // (+1) for chaining. The value is BORROWED (the ref form takes
            // its own +1 per slot). Same index defaults as slice.
            const v = E.emitExpr(e.args[0]!);
            const from = e.args[1] ? E.emitExpr(e.args[1]).name : "0";
            const to = e.args[2] ? E.emitExpr(e.args[2]).name : "INFINITY";
            return E.newTemp(e.type, `scr_arr_fill_${acc}(${r.name}, ${v.name}, ${from}, ${to})`);
          }
          case "setLength": {
            // `a.length = n`: shrink drops the tail (the runtime releases
            // refcounted elements), grow appends the ABSENT slot -- the
            // same value arrayNewLen fills with (the interned undefined
            // arm for unions carrying one, NULL otherwise; scalars have
            // none and are fenced in the frontend). Which arm runs is a
            // runtime fact, so both are emitted.
            const want = E.emitExpr(e.args[0]!);
            const elemT = e.receiver.type.elem;
            // STEP 2a: a flagged number[] grows with holes (the marker).
            const fill = E.holeElemC(elemT);
            // ArraySetLength's validity gate FIRST: a negative, fractional,
            // NaN or >= 2^32 length is Node's catchable RangeError and the
            // array is left untouched, so the pending check sits between
            // the gate and the two arms.
            E.line(`scr_arr_length_gate(${want.name});`);
            E.emitPendingCheck();
            E.line(`scr_arr_truncate(${r.name}, ${want.name});`);
            const g = `sc_i${E.tempCounter++}`;
            E.line(`for (double ${g} = scr_arr_len(${r.name}); ${g} <= ${want.name} - 1; ${g} += 1) {`);
            E.indent++;
            E.line(`scr_arr_push_${acc}(${r.name}, ${fill});`);
            E.indent--;
            E.line(`}`);
            return { name: "", type: e.type };
          }
          case "pushSpread": {
            // `a.push(...src)`: append src's elements in order. The source
            // is BORROWED; the count snapshots before the loop so
            // `a.push(...a)` duplicates exactly like JS. _get_ref's +1
            // moves into _push_ref — RC-balanced. Result: the new length.
            const src = E.emitExpr(e.args[0]!);
            const n = `sc_i${E.tempCounter++}`;
            E.line(`for (size_t ${n} = 0, ${n}_len = (size_t)scr_arr_len(${src.name}); ${n} < ${n}_len; ${n}++) {`);
            E.indent++;
            E.line(`scr_arr_push_${acc}(${r.name}, ${E.copyReadC((e.receiver.type as IrType & { kind: "array" }).elem, src.name, `(double)${n}`)});`);
            E.indent--;
            E.line(`}`);
            return E.newTemp(e.type, `scr_arr_len(${r.name})`);
          }
          case "pop":
            // A dyn element pops to a dyn box; an empty array answers undefined.
            if (e.receiver.type.elem.kind === "dyn") return E.newTemp(e.type, `scr_arr_pop_dyn(${r.name})`);
            // Ownership of a refcounted element moves OUT of the array to
            // this temp (+1 to us, the runtime does not release it).
            return E.newTemp(e.type, `scr_arr_pop_${acc}(${r.name})`);
          case "indexOf": {
            // The needle is BORROWED (released with this statement's frame);
            // the ref variant dispatches on the array's element kind
            // (strings by content, arrays by pointer). Strict equality.
            const v = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_arr_index_of_${acc}(${r.name}, ${v.name})`);
          }
          case "includes": {
            // Borrowed needle, SameValueZero (NaN matches NaN).
            const v = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_arr_includes_${acc}(${r.name}, ${v.name})`);
          }
          case "join": {
            // Separator borrowed; the result is an owned (+1) string.
            // Union elements route through the per-union join walker
            // (nullish arms print empty, exactly Array.prototype.join).
            const sep = E.emitExpr(e.args[0]!);
            if (e.receiver.type.kind === "array" && e.receiver.type.elem.kind === "dyn") {
              // Dyn elements: each slot ToString'd with the object protocol (a throw
              // pends; the pending check unwinds). Nullish elements print empty.
              const out = E.newTemp(e.type, `scr_arr_join_dyn(${r.name}, ${sep.name})`);
              E.emitPendingCheck();
              return out;
            }
            if (e.receiver.type.kind === "array" && e.receiver.type.elem.kind === "union") {
              return E.newTemp(
                e.type,
                `${E.unionJoinHelper(e.receiver.type.elem.unionId)}(${r.name}, ${sep.name})`,
              );
            }
            return E.newTemp(e.type, `scr_arr_join(${r.name}, ${sep.name})`);
          }
          case "slice": {
            // Receiver borrowed; the result is a fresh +1 shallow copy
            // (ref elements retained). Omitted indices get the JS
            // defaults, the string-slice convention.
            const start = e.args[0] ? E.emitExpr(e.args[0]).name : "0";
            const end = e.args[1] ? E.emitExpr(e.args[1]).name : "INFINITY";
            return E.newTemp(e.type, `scr_arr_slice(${r.name}, ${start}, ${end})`);
          }
          case "toReversed":
            return E.newTemp(e.type, `scr_arr_to_reversed(${r.name})`);
          case "toSpliced": {
            const start = E.emitExpr(e.args[0]!);
            const count = E.emitExpr(e.args[1]!);
            const items = E.emitExpr(e.args[2]!);
            return E.newTemp(
              e.type,
              `scr_arr_to_spliced(${r.name}, ${start.name}, ${count.name}, ${items.name})`,
            );
          }
          case "with": {
            const index = E.emitExpr(e.args[0]!);
            const value = E.emitExpr(e.args[1]!);
            const out = E.newTemp(
              e.type,
              `scr_arr_with_${acc}(${r.name}, ${index.name}, ${value.name})`,
            );
            E.emitPendingCheck();
            return out;
          }
          case "splice": {
            // The removal splice: the removed elements come back as a
            // fresh +1 array, their ownership MOVED out of the receiver
            // (no retain/release churn). An omitted count removes to the
            // end (+Infinity, the slice convention).
            const start = E.emitExpr(e.args[0]!);
            if (e.args.length === 3) {
              // Insertion: splice(start, deleteCount, ...items), items an array.
              const cnt = E.emitExpr(e.args[1]!);
              const items = E.emitExpr(e.args[2]!);
              return E.newTemp(e.type, `scr_arr_splice_ins(${r.name}, ${start.name}, ${cnt.name}, ${items.name})`);
            }
            const cnt = e.args[1] ? E.emitExpr(e.args[1]).name : "INFINITY";
            return E.newTemp(e.type, `scr_arr_splice(${r.name}, ${start.name}, ${cnt})`);
          }
          case "shift": {
            if (e.type.kind === "dyn") return E.newTemp(e.type, `scr_arr_shift_dyn(${r.name})`);
            // JS shift: undefined on an empty array, else the first
            // element out (ref ownership moves into the union box) with
            // the tail sliding down. Union construction is type-directed
            // here, the envGet convention.
            if (e.type.kind !== "union") throw new Error("emitter bug: shift result is not a union");
            const elemT = e.receiver.type.elem;
            const def = E.unionsById.get(e.type.unionId);
            const tag = def ? def.arms.findIndex((a) => typeEquals(a, elemT)) : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (tag < 0 || undefTag < 0) throw new Error("emitter bug: shift union lacks its arms");
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            const present =
              elemT.kind === "f64"
                ? `${uc.newF64(e.type.unionId, tag, `scr_arr_shift_f64(${r.name})`)}`
                : elemT.kind === "bool"
                  ? `${uc.newBool(e.type.unionId, tag, `scr_arr_shift_bool(${r.name})`)}`
                  : (() => {
                      const rc = vAdapters(elemT);
                      return `${uc.newRef(e.type.unionId, tag, `scr_arr_shift_ref(${r.name})`, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(elemT))}`;
                    })();
            return E.newTemp(e.type, `scr_arr_len(${r.name}) ? ${present} : ${absent}`);
          }
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "bytesNew": {
        // Typed-array/Buffer construction; the SOURCE's static type picks
        // the runtime entry (see the node doc). The source is borrowed;
        // every form hands back +1. Only the f64 (length) form can throw
        // (Node's "Invalid typed array length" RangeError) — pending check
        // after the temp joins its frame.
        if (e.type.kind !== "bytes") throw new Error("emitter bug: bytesNew of non-bytes type");
        const kind = bytesElemKindC(e.type.elem);
        if (!e.source) return E.newTemp(e.type, `scr_bytes_new(${kind}, 0)`);
        const src = E.emitExpr(e.source);
        if (e.source.type.kind === "f64") {
          const t = E.newTemp(e.type, `scr_bytes_new(${kind}, ${src.name})`);
          E.emitPendingCheck();
          return t;
        }
        if (e.source.type.kind === "bytes") {
          return E.newTemp(e.type, `scr_bytes_copy(${src.name})`);
        }
        if (e.source.type.kind === "array") {
          // A bigint[] source builds a bigint view (scr_bigint.c); a number[]
          // one the double form.
          if (e.source.type.elem.kind === "bigint") return E.newTemp(e.type, `scr_bytes_from_bigs(${kind}, ${src.name})`);
          return E.newTemp(e.type, `scr_bytes_from_arr(${kind}, ${src.name})`);
        }
        if (e.source.type.kind === "dyn") {
          // The runtime tag dispatch: number → length (Node's RangeError
          // on a bad one, hence the pending check), typed array → copy,
          // array → element-wise ToNumber, anything else → empty.
          const t = E.newTemp(e.type, `scr_bytes_from_dyn(${kind}, ${src.name})`);
          E.emitPendingCheck();
          return t;
        }
        throw new Error(`emitter bug: bytesNew source of kind ${e.source.type.kind}`);
      }
      case "bytesIntrinsic": {
        // Receiver and args are borrowed frame temps; string/bytes results
        // come back +1. The MAY_THROW methods get the standard pending
        // check after their temp joins its frame.
        //
        // The numeric families first: their kind token (args[0], always a
        // strLit — validated) maps to the runtime tag at COMPILE time and
        // never emits as a value; the remaining args are plain f64s.
        if (e.method === "readNum" || e.method === "writeNum" || e.method === "readNumVar" || e.method === "writeNumVar") {
          const tok = e.args[0]!;
          if (tok.kind !== "strLit") throw new Error(`emitter bug: bytesIntrinsic ${e.method} kind must be a strLit`);
          const r0 = E.emitExpr(e.receiver);
          const rest = e.args.slice(1).map((a) => E.emitExpr(a));
          let call: string;
          if (e.method === "readNum" || e.method === "writeNum") {
            const spec = BYTES_NUM_KIND_C[tok.value];
            if (!spec) throw new Error(`emitter bug: bytes numeric kind '${tok.value}'`);
            call =
              e.method === "readNum"
                ? `scr_bytes_read_num(${r0.name}, ${rest[0]!.name}, ${spec.kind}, ${spec.le})`
                : `scr_bytes_write_num(${r0.name}, ${rest[0]!.name}, ${rest[1]!.name}, ${spec.kind}, ${spec.le})`;
          } else {
            const spec = BYTES_NUM_VAR_C[tok.value];
            if (!spec) throw new Error(`emitter bug: bytes variable-width kind '${tok.value}'`);
            call =
              e.method === "readNumVar"
                ? `scr_bytes_read_var(${r0.name}, ${rest[0]!.name}, ${rest[1]!.name}, ${spec.sign}, ${spec.le})`
                : `scr_bytes_write_var(${r0.name}, ${rest[0]!.name}, ${rest[1]!.name}, ${rest[2]!.name}, ${spec.sign}, ${spec.le})`;
          }
          const t = E.newTemp(e.type, call);
          E.emitPendingCheck();
          return t;
        }
        const method = e.method;
        // length/byteLength/get copy a scalar out without running user
        // code, so a stable binding can keep owning its receiver across
        // the access instead of the emitter taking a reference for it.
        const directElementAccess =
          method === "length" || method === "byteLength" || method === "get" || method === "f64Ok";
        const r = directElementAccess
          ? emitStableReceiver(E, e.receiver, e.args)
          : E.emitExpr(e.receiver);
        const args = e.args.map((a) => E.emitExpr(a));
        switch (method) {
          case "length":
            // scr_bytes_len's entire body is `return (double)b->len`, so
            // the call is a stack frame around a field load. In a byte
            // loop it is the CONDITION, paid once per iteration. The C
            // backend knows the struct (it includes the header), so this
            // is not new layout knowledge -- unlike the LLVM twin, which
            // spells the offset and is pinned by runtime-layout.test.ts.
            return E.newTemp(e.type, `(double)${r.name}->len`);
          case "byteLength":
            return E.newTemp(e.type, `scr_bytes_byte_len(${r.name})`);
          case "f64Ok": {
            // The entry guard of a function versioned by ir/f64-raw.ts: kind and length once, and the data pointer the raw accesses use.
            const min = `(size_t)${args[0]!.name}`;
            // The guard almost always holds (the old body is the rare short or foreign-kind receiver): the hint puts that body out of line.
            if (e.receiver.kind === "varRef") return E.newTemp(e.type, `(${E.f64DataName(e.receiver.localId)} = ${r.name}->data, __builtin_expect(scr_bytes_f64_ok(${r.name}, ${min}), 1))`);
            return E.newTemp(e.type, `__builtin_expect(scr_bytes_f64_ok(${r.name}, ${min}), 1)`);
          }
          case "get":
            if (e.raw === true && e.receiver.kind === "varRef") {
              const raw = `scr_f64_raw_get(${E.f64DataName(e.receiver.localId)}, (size_t)${args[0]!.name})`;
              return E.newTemp(e.type, E.undefLoad(e) || E.canonLoad(e) ? `scr_num_canon(${raw})` : raw);
            }
            // An index naming no element reads NaN here (`undefined` where the plan says it is observed).
            // scr_bytes_get_inl, not scr_bytes_get: the inline arm answers
            // the u8-in-bounds case here and calls the function for
            // everything else, which is the same answer either way (see
            // scr_runtime.h). This is one of exactly two sites that lower
            // `bytes[i]` on this lane.
            // A bigint view's element is a fresh +1 bigint (scr_bigint.c).
            if (e.type.kind === "bigint") return E.newTemp(e.type, `scr_bytes_get_big(${r.name}, ${args[0]!.name})`);
            // An f64 element read straight into a marker-free local is canonicalised here, so the local's arithmetic need not be (ir/num-canon.ts).
            // A read whose value the program can observe as undefined answers the NaN-marked undefined for an index naming no element.
            if (E.undefLoad(e)) return E.newTemp(e.type, `scr_bytes_get_undef_inl(${r.name}, ${args[0]!.name})`);
            if (E.canonLoad(e)) return E.newTemp(e.type, `scr_num_canon(scr_bytes_get_inl(${r.name}, ${args[0]!.name}))`);
            return E.newTemp(e.type, `scr_bytes_get_inl(${r.name}, ${args[0]!.name})`);
          case "fillBig": {
            // A bigint view's fill: the value is BORROWED; the receiver
            // answers +1 for chaining (scr_bigint.c).
            const n = e.args.length - 1;
            return E.newTemp(
              e.type,
              `scr_bytes_fill_big(${r.name}, ${args[0]!.name}, ${n}, ${args[1]?.name ?? "0"}, ${args[2]?.name ?? "0"})`,
            );
          }
          case "toArrayBig":
            return E.newTemp(e.type, `scr_bytes_big_array(${r.name})`);
          case "lastIndexOfBig":
            return E.newTemp(e.type, `scr_bytes_last_index_of_big(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "NAN"})`);
          case "indexOfBig":
          case "includesBig": {
            const call = `scr_bytes_index_of_big(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "NAN"})`;
            return E.newTemp(e.type, method === "includesBig" ? `(${call} != -1)` : call);
          }
          case "sortBig":
            return E.newTemp(e.type, `scr_bytes_sort_big(${r.name})`);
          case "slice":
            // Omitted relative indices default like string slice: start 0,
            // end +Infinity (math.h is always included). Fresh copy, +1.
            return E.newTemp(
              e.type,
              `scr_bytes_slice(${r.name}, ${args[0]?.name ?? "0"}, ${args[1]?.name ?? "INFINITY"})`,
            );
          case "subarray":
            // Same defaults; the result is a +1 VIEW aliasing the
            // receiver's storage (subarray / Buffer's slice).
            return E.newTemp(
              e.type,
              `scr_bytes_subarray(${r.name}, ${args[0]?.name ?? "0"}, ${args[1]?.name ?? "INFINITY"})`,
            );
          case "toReversed":
            return E.newTemp(e.type, `scr_bytes_to_reversed(${r.name})`);
          case "with": {
            const out = E.newTemp(
              e.type,
              `scr_bytes_with(${r.name}, ${args[0]!.name}, ${args[1]!.name})`,
            );
            E.emitPendingCheck();
            return out;
          }
          case "join":
            return E.newTemp(
              e.type,
              `scr_bytes_join(${r.name}, ${args[0]!.name})`,
            );
          case "toArray":
            return E.newTemp(e.type, `scr_bytes_to_arr(${r.name})`);
          case "setFrom": {
            // dst.set(src, offset?) — void; throws Node's RangeError on
            // overflow (may-throw seed).
            E.line(
              `scr_bytes_set_from(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "0"});${E.srcComment(e.loc)}`,
            );
            E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          case "toString":
            // The encoding arg is always present (the frontend completes
            // an omitted one to "utf8"). Never throws; +1 string. Range
            // forms: [enc, start] decodes to the buffer's end; [enc,
            // start, end] clamps the explicit end (negatives empty,
            // Node's slice-then-decode).
            if (args.length === 3) {
              return E.newTemp(e.type, `scr_bytes_to_str_range(${r.name}, ${args[0]!.name}, ${args[1]!.name}, ${args[2]!.name})`);
            }
            if (args.length === 2) {
              return E.newTemp(e.type, `scr_bytes_to_str_range(${r.name}, ${args[0]!.name}, ${args[1]!.name}, (double)${r.name}->len)`);
            }
            return E.newTemp(e.type, `scr_bytes_to_str(${r.name}, ${args[0]!.name})`);
          case "equals":
            return E.newTemp(e.type, `scr_bytes_equals(${r.name}, ${args[0]!.name})`);
          case "compareBuf": {
            // nargs = the PRESENT index args (omitted ones skip Node's
            // validation); the 0 placeholders are never read past nargs.
            const n = e.args.length - 1;
            const idx = [1, 2, 3, 4].map((i) => args[i]?.name ?? "0");
            const t = E.newTemp(
              e.type,
              `scr_bytes_compare(${r.name}, ${args[0]!.name}, ${n}, ${idx.join(", ")})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "indexOf":
          case "lastIndexOf":
          case "includes": {
            // args = [needle, align, byteOffset?]; an omitted byteOffset
            // is NaN — the runtime's search-everything default.
            const fwd = method !== "lastIndexOf";
            const call = `scr_bytes_index_of(${r.name}, ${args[0]!.name}, ${args[2]?.name ?? "NAN"}, ${args[1]!.name}, ${fwd})`;
            return E.newTemp(e.type, method === "includes" ? `(${call} != -1)` : call);
          }
          case "indexOfNum":
          case "lastIndexOfNum":
          case "includesNum": {
            const fwd = method !== "lastIndexOfNum";
            const call = `scr_bytes_index_of_num(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "NAN"}, ${fwd})`;
            return E.newTemp(e.type, method === "includesNum" ? `(${call} != -1)` : call);
          }
          case "fill":
          case "fillNum": {
            const fn = method === "fill" ? "scr_bytes_fill" : "scr_bytes_fill_num";
            const n = e.args.length - 1;
            const t = E.newTemp(
              e.type,
              `${fn}(${r.name}, ${args[0]!.name}, ${n}, ${args[1]?.name ?? "0"}, ${args[2]?.name ?? "0"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "copyWithin":
            // Overlapping in-place move; slice-style index defaults (end
            // omitted is INFINITY, which clamps to the length); receiver +1.
            return E.newTemp(
              e.type,
              `scr_bytes_copy_within(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "0"}, ${args[2]?.name ?? "INFINITY"})`,
            );
          case "fillElem":
            // Per-element TypedArray fill (non-u8): slice-style index
            // defaults, never throws; the receiver comes back +1.
            return E.newTemp(
              e.type,
              `scr_bytes_fill_elem(${r.name}, ${args[0]!.name}, ${args[1]?.name ?? "0"}, ${args[2]?.name ?? "INFINITY"})`,
            );
          case "fillStr": {
            const n = e.args.length - 2;
            const t = E.newTemp(
              e.type,
              `scr_bytes_fill_str(${r.name}, ${args[0]!.name}, ${args[1]!.name}, ${n}, ` +
                `${args[2]?.name ?? "0"}, ${args[3]?.name ?? "0"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "copy": {
            const n = e.args.length - 1;
            const t = E.newTemp(
              e.type,
              `scr_bytes_copy_into(${r.name}, ${args[0]!.name}, ${n}, ` +
                `${args[1]?.name ?? "0"}, ${args[2]?.name ?? "0"}, ${args[3]?.name ?? "0"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "swap16":
          case "swap32":
          case "swap64": {
            const w = method === "swap16" ? 2 : method === "swap32" ? 4 : 8;
            const t = E.newTemp(e.type, `scr_bytes_swap(${r.name}, ${w})`);
            E.emitPendingCheck();
            return t;
          }
          case "writeStr":
          case "writeStrDyn": {
            // writeStrDyn: the encoding is a run-time string, normalised (or
            // refused with ERR_UNKNOWN_ENCODING) inside the runtime.
            const fn = method === "writeStr" ? "scr_bytes_write_str" : "scr_bytes_write_str_dyn";
            const t = E.newTemp(
              e.type,
              `${fn}(${r.name}, ${args[0]!.name}, ${args[1]!.name}, ${args[2]!.name}, ` +
                `${args[3]?.name ?? "0"}, ${args[3] ? "true" : "false"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "byteOffset":
            // 0 for owners, the view's offset into its owner for a
            // DataView. Never throws.
            return E.newTemp(e.type, `scr_bytes_byte_offset(${r.name})`);
          case "arrayBuffer":
            // +1: the one window cached on the owner, so x.buffer === x.buffer.
            return E.newTemp(e.type, `scr_bytes_array_buffer(${r.name})`);
          case "dataViewNew": {
            // new DataView(x.buffer, byteOffset?, byteLength?) — receiver
            // is x itself (the frontend peeled `.buffer`). Omitted offset
            // defaults to 0; the has_len flag keeps an omitted length
            // distinct from every numeric value (the default is "to the
            // end of the buffer"). Throws Node's RangeErrors; +1 view.
            const t = E.newTemp(
              e.type,
              `scr_dataview_new(${r.name}, ${args[0]?.name ?? "0"}, ` +
                `${args[1] ? "true" : "false"}, ${args[1]?.name ?? "0"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "dvGetUint8":
          case "dvGetInt8":
          case "dvGetUint16":
          case "dvGetInt16":
          case "dvGetUint32":
          case "dvGetInt32":
          case "dvGetFloat32":
          case "dvGetFloat64":
          case "dvGetBigUint64Number":
          case "dvGetBigInt64Number": {
            // DataView getters: an omitted littleEndian is big-endian
            // (the JS default). Throw Node's constant RangeError on a bad
            // offset.
            const kind = DV_GET_KIND_C[method];
            const t = E.newTemp(
              e.type,
              `scr_dataview_get(${r.name}, ${args[0]!.name}, ${kind}, ${args[1]?.name ?? "false"})`,
            );
            E.emitPendingCheck();
            return t;
          }
          case "dvSetUint8":
          case "dvSetInt8":
          case "dvSetUint16":
          case "dvSetInt16":
          case "dvSetUint32":
          case "dvSetInt32":
          case "dvSetFloat32":
          case "dvSetFloat64": {
            // DataView setters: [offset, value, littleEndian?] — void;
            // throw the getters' constant RangeError on a bad offset.
            const kind = DV_SET_KIND_C[method];
            E.line(
              `scr_dataview_set(${r.name}, ${args[0]!.name}, ${args[1]!.name}, ${kind}, ` +
                `${args[2]?.name ?? "false"});${E.srcComment(e.loc)}`,
            );
            E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          // AFTER the scalar group's body, never between its labels: these
          // two take a ScrBigInt value and no kind tag, and a label placed
          // one line earlier silently hands every scalar setter's double to
          // scr_dataview_set_big (both bodies return, so nothing in the
          // language complains).
          case "dvSetBigUint64":
          case "dvSetBigInt64": {
            // The BIG setters: the value is a BigInt, and both spellings
            // store the same bits (the modulus is shared) — one runtime
            // entry, no kind tag.
            E.line(
              `scr_dataview_set_big(${r.name}, ${args[0]!.name}, ${args[1]!.name}, ` +
                `${args[2]?.name ?? "false"});${E.srcComment(e.loc)}`,
            );
            E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "mapNew": {
        // A WeakMap rides the same IR node (identical shape: a construction
        // with a key/value type and no seed) but a DIFFERENT runtime. It is
        // not scr_map with a flag -- it does not retain keys, and it is
        // spliced by the key's own free path. Only the VALUE adapters cross
        // over, because only values are held.
        if (e.type.kind === "weakmap") {
          if ((e.seed?.length ?? 0) !== 0) {
            throw new Error("emitter bug: seeded WeakMap construction");
          }
          const wvNew = e.type.value;
          const wrcNew = isRefCounted(wvNew) || wvNew.kind === "dyn" ? vAdapters(wvNew) : null;
          // The key's own stamp. Per-kind because each writes a field only
          // that type has; picking wrong is a stray store, not a bad answer.
          const wkNew = e.type.key;
          let wMark: string;
          if (wkNew.kind === "bytes") {
            wMark = "&scr_bytes_weak_mark";
          } else if (wkNew.kind === "array") {
            // THE FIXPOINT DECIDES THE STAMP, and this is the only place it
            // can: tracedness is decided by traceAdapterC, a MODULE-level
            // answer that the frontend's pure-IrType isSupportedWeakKey
            // cannot reach. It used to decide ADMISSION here too and threw
            // on a traced array, because before the scr_cyc_free hook such
            // a key's collector death was unobserved. That hook exists now,
            // so both shapes are admitted and the only question left is
            // WHICH FIELD the mark goes in:
            //
            //   untraced -> plain malloc, no cycle header. ScrArr::weakkey,
            //               read by scr_arr_release.
            //   traced   -> scr_cyc_alloc. SCR_CYC_WEAKKEY in ScrCycHdr,
            //               read by scr_cyc_free, which is where BOTH its
            //               deaths land (scr_arr_gc_free from the release,
            //               and the collector calling that same teardown).
            //
            // Getting this backwards is a stray store into a struct that
            // has no such field (scr_cyc_weak_mark on a headerless array
            // writes the 6 bytes before it), which is exactly why the stamp
            // is a per-kind function pointer and not a switch in scr_weak.c.
            wMark = E.traceAdapterC(wkNew.elem) !== null
              ? "&scr_cyc_weak_mark"
              : "&scr_arr_weak_mark";
          } else if (wkNew.kind === "dyn") {
            // NO STAMP HERE, and that is the whole difference. A dyn key's
            // kind is a RUNTIME fact (`WeakMap<object, V>` -- object is the
            // NonPrimitive intrinsic, which mapType lowers to the dyn), so
            // nothing static can pick the field to write. The table gets a
            // NULL key_mark (scr_weak_set already tolerates one) and the
            // three intrinsics below route through scr_weak_dyn_*, where
            // one switch derives the key ADDRESS and its stamp together
            // from the value in hand. That locality is what the function
            // pointer was buying: an arm cannot pick a stamp for a struct
            // it did not just read the kind of.
            wMark = "NULL";
          } else if (wkNew.kind === "object") {
            // A CLASS INSTANCE key. The weak-key fixpoint keeps every user
            // class cycle-headed (emitter.ts forceWeakKeyClasses), so the
            // stamp goes in the collector header, read by scr_cyc_free.
            wMark = "&scr_cyc_weak_mark";
          } else {
            throw new Error(`emitter bug: WeakMap key kind ${wkNew.kind} has no stamp`);
          }
          return E.newTemp(
            e.type,
            `scr_weak_new(${wrcNew ? `&${wrcNew.retain}` : "NULL"}, ${wrcNew ? `&${wrcNew.release}` : "NULL"}, ${wMark})`,
          );
        }
        // Empty map: the runtime stores the value kind's RC entry points as
        // function pointers (scalar values pass NULLs). The trace argument
        // doubles as the cycle-capability flag: non-NULL exactly when the
        // value type carries a collector header (record/object/union values
        // can point back at the map) — such maps allocate with the header,
        // scalar/string/array-valued maps stay lean (isSupportedMapValue, ir/nodes.ts).
        if (e.type.kind !== "map") throw new Error("emitter bug: mapNew of non-map type");
        const value = e.type.value;
        const rc = isRefCounted(value) ? vAdapters(value) : null;
        // Object KEYS carry their own RC adapters at construction (the map
        // retains each key), so they take the ref-key constructor.
        const kRc = e.type.key.kind !== "dyn" && mapKeyAccess(e.type.key) === "ref" ? vAdapters(e.type.key) : null;
        const keyUnion = e.type.key.kind === "union" ? E.unionsById.get(e.type.key.unionId) : undefined;
        if (e.type.key.kind === "union" && !keyUnion) throw new Error("emitter bug: map key union has no def");
        const m = E.newTemp(
          e.type,
          e.type.key.kind === "dyn"
            ? // A DYN key: the runtime hashes and compares the box by the value it carries
              // (scr_map_new_dyn), retaining the key on a new entry.
              `scr_map_new_dyn(${mapValKindC(value)}, ${rc ? `&${rc.retain}` : "NULL"}, ` +
              `${rc ? `&${rc.release}` : "NULL"}, ${E.traceArgC(value)})`
            : kRc && keyUnion
            ? // A UNION key: the runtime compares boxes by the value they carry
              // and needs one class byte per arm (scr_map_new_union).
              `scr_map_new_union(${mapValKindC(value)}, &${kRc.retain}, &${kRc.release}, ` +
              `${rc ? `&${rc.retain}` : "NULL"}, ${rc ? `&${rc.release}` : "NULL"}, ${E.traceArgC(value)}, ` +
              `(const ScrStr *)&${E.internLiteral(unionKeyClasses(keyUnion.arms))})`
            : kRc
            ? `scr_map_new_ref(${mapValKindC(value)}, &${kRc.retain}, &${kRc.release}, ` +
              `${rc ? `&${rc.retain}` : "NULL"}, ${rc ? `&${rc.release}` : "NULL"}, ` +
              `${E.traceArgC(value)})`
            : `scr_map_new(${mapKeyKindC(e.type.key)}, ${mapValKindC(value)}, ` +
            `${rc ? `&${rc.retain}` : "NULL"}, ${rc ? `&${rc.release}` : "NULL"}, ${E.traceArgC(value)})`,
        );
        // Seeded construction: set() each pair in source order — exactly
        // the statements the user would write on an empty map, so a
        // repeated key overwrites (the runtime releases the old value).
        for (const pair of e.seed ?? []) {
          const k = E.emitExpr(pair.key);
          const v = E.emitExpr(pair.value);
          if (elemAccess(value) === "ref") E.moveTemp(v); // value MOVES in, like mapIntrinsic set
          E.line(
            `scr_map_set_${mapKeyAccess(e.type.key)}_${elemAccess(value)}(${m.name}, ${k.name}, ${v.name});${E.srcComment(e.loc)}`,
          );
        }
        return m;
      }
      case "mapIntrinsic": {
        // The runtime only borrows the table and the key (it retains what it stores), so plain locals are read where they live.
        const r = e.receiver.type.kind === "weakmap" ? E.emitExpr(e.receiver) : emitBorrowedLocal(E, e.receiver, e.args);
        if (e.receiver.type.kind === "weakmap") {
          // get/set/has ONLY -- the surface zapo-js 1.8.2 uses, and the only
          // surface a weak table can answer honestly. Deliberately no size,
          // no clear and no iteration: entries vanish when their keys die,
          // so a count or an enumeration would be a number the program
          // cannot reason about. JS does not offer them either.
          const wv = e.receiver.type.value;
          if (elemAccess(wv) !== "ref") {
            // Scalar-valued weak maps are frontend-refused: a scalar has no
            // pointer for the table to hold.
            throw new Error("emitter bug: scalar-valued WeakMap reached the emitter");
          }
          // A DYN-KEYED table takes the `_dyn` entry points. Same table,
          // same storage, same value convention -- the only difference is
          // that the key argument arrives as a ScrDyn and the runtime, not
          // this emitter, decides which ADDRESS inside it is the JS value
          // and which stamp that address takes. The three names differ by a
          // suffix on purpose: a dyn key silently taking the raw entry
          // points would key the table on the BOX, which is the one wrong
          // answer this design exists to prevent, and a suffix makes that
          // a link error rather than a cache that never hits.
          const wDyn = e.receiver.type.key.kind === "dyn" ? "_dyn" : "";
          switch (e.method) {
            case "get": {
              const wk = E.emitExpr(e.args[0]!);
              if (e.type.kind === "dyn") {
                // A dyn VALUE: the +1 entry on a hit, the immortal undefined
                // on a miss (the dyn-valued map's convention).
                const wt = E.newTemp(e.type, `(ScrDyn *)scr_weak${wDyn}_get_ref(${r.name}, ${wk.name})`);
                E.line(`if (!${wt.name}) ${wt.name} = scr_dyn_undefined();`);
                return wt;
              }
              if (e.type.kind !== "union") {
                throw new Error("emitter bug: WeakMap get result is not a union");
              }
              const wdef = E.unionsById.get(e.type.unionId);
              const wUndefTag = E.undefinedArmTag(e.type);
              if (!wdef || wUndefTag < 0) {
                throw new Error("emitter bug: WeakMap get union lacks its undefined arm");
              }
              const wAbsent = E.unitInstanceRef(e.type.unionId, wUndefTag);
              if (wv.kind === "union") {
                const wt = E.newTemp(e.type, `(ScrUnion *)scr_weak${wDyn}_get_ref(${r.name}, ${wk.name})`);
                E.line(`if (!${wt.name}) ${wt.name} = ${wAbsent};`);
                return wt;
              }
              const wTag = wdef.arms.findIndex((a) => typeEquals(a, wv));
              if (wTag < 0) throw new Error("emitter bug: WeakMap get union lacks its value arm");
              const wrc = vAdapters(wv);
              const wval = E.newTemp(wv, `(${cType(wv).trim()})scr_weak${wDyn}_get_ref(${r.name}, ${wk.name})`);
              E.moveTemp(wval); // +1 on a hit, moves into the box; NULL on a miss
              const wPresent =
                uc.newRef(e.type.unionId, wTag, wval.name, `&${wrc.retain}`, `&${wrc.release}`, E.traceArgC(wv));
              return E.newTemp(e.type, `${wval.name} ? ${wPresent} : ${wAbsent}`);
            }
            case "set": {
              // Key BORROWED and never retained -- that is the whole point.
              // The value moves in exactly as it does for a map.
              const wk = E.emitExpr(e.args[0]!);
              const wval = E.emitExpr(e.args[1]!);
              // NO moveTemp, unlike scr_map_set_*_ref. scr_weak_set takes the
              // value BORROWED and retains its own reference, so the caller's
              // temp is released normally. Moving it in as well would double
              // count -- the RC audit caught exactly that on corpus 7782 as
              // 43 live objects at exit.
              E.line(`scr_weak${wDyn}_set(${r.name}, ${wk.name}, ${wval.name});${E.srcComment(e.loc)}`);
              // A DYN key can be REFUSED at run time, and only here: set is
              // the one method with a lie to tell (Node throws for a
              // primitive weak key and answers undefined/false on the read
              // side, and scr_weak_dyn_* matches that exactly). So the
              // throw has to be checked, and only for the dyn arm --
              // scr_weak_set itself cannot throw at all.
              if (wDyn !== "") E.emitPendingCheck();
              return { name: "", type: e.type };
            }
            case "has": {
              const wk = E.emitExpr(e.args[0]!);
              return E.newTemp(e.type, `scr_weak${wDyn}_has(${r.name}, ${wk.name})`);
            }
            case "delete": {
              const wk = E.emitExpr(e.args[0]!);
              return E.newTemp(e.type, `scr_weak${wDyn}_delete(${r.name}, ${wk.name})`);
            }
            default:
              throw new Error(`emitter bug: WeakMap.${e.method} reached the emitter`);
          }
        }
        if (e.receiver.type.kind !== "map") throw new Error("emitter bug: mapIntrinsic on non-map");
        const { key, value } = e.receiver.type;
        // A DYN key takes the `_dyn` entry points (scr_map_*_dyn_*): the key is a ScrDyn box.
        const kAcc = key.kind === "dyn" ? "dyn" : mapKeyAccess(key);
        const vAcc = elemAccess(value);
        const method = e.method;
        switch (method) {
          case "get": {
            // The union construction is type-directed HERE, like
            // process.envGet — the runtime knows no tags. Ref values come
            // back +1 (ownership MOVES into the fresh union box on a hit);
            // scalars ride an out-param behind a found flag; a miss is the
            // interned immortal undefined-arm instance. When V is itself a
            // union, the stored box IS the result: `undefined` sorts last
            // in canonical arm order, so V's tags coincide with the result
            // union's and no re-tag exists (validated).
            const k = emitBorrowedLocal(E, e.args[0]!, e.args.slice(1));
            if (value.kind === "dyn") {
              // A dyn-valued map: the stored node comes back +1 on a hit
              // and NULL on a miss, and the miss answers the interned
              // immortal undefined — a VALUE of the checked-dynamic tree,
              // so there is no union box and no tag. Immortal means the
              // release the caller emits is a no-op on that path.
              const t = E.newTemp(e.type, `(ScrDyn *)scr_map_get_${kAcc}_ref(${r.name}, ${k.name})`);
              E.line(`if (!${t.name}) ${t.name} = scr_dyn_undefined();`);
              return t;
            }
            if (e.type.kind !== "union") throw new Error("emitter bug: map get result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const undefTag = E.undefinedArmTag(e.type);
            if (!def || undefTag < 0) throw new Error("emitter bug: map get union lacks its undefined arm");
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            if (value.kind === "union") {
              const t = E.newTemp(
                e.type,
                `(ScrUnion *)scr_map_get_${kAcc}_ref(${r.name}, ${k.name})`,
              );
              E.line(`if (!${t.name}) ${t.name} = ${absent};`);
              return t;
            }
            const valueTag = def.arms.findIndex((a) => typeEquals(a, value));
            if (valueTag < 0) throw new Error("emitter bug: map get union lacks its value arm");
            if (value.kind === "f64" || value.kind === "bool") {
              const out = `sc_t${E.tempCounter++}`;
              const found = `sc_t${E.tempCounter++}`;
              E.line(`${cDecl(value, out)} = 0;`);
              E.line(`bool ${found} = scr_map_get_${kAcc}_${vAcc}(${r.name}, ${k.name}, &${out});`);
              const make = (value.kind === "f64" ? uc.newF64 : uc.newBool)(e.type.unionId, valueTag, out);
              return E.newTemp(e.type, `${found} ? ${make} : ${absent}`);
            }
            const rc = vAdapters(value);
            const v = E.newTemp(value, `(${cType(value).trim()})scr_map_get_${kAcc}_ref(${r.name}, ${k.name})`);
            E.moveTemp(v); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, valueTag, v.name, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(value))}`;
            return E.newTemp(e.type, `${v.name} ? ${present} : ${absent}`);
          }
          case "set": {
            // Key borrowed (the runtime retains stored string keys); the
            // value MOVES in (replacement releases the old value inside).
            const k = emitBorrowedLocal(E, e.args[0]!, e.args.slice(1));
            const v = E.emitExpr(e.args[1]!);
            if (vAcc === "ref") E.moveTemp(v);
            E.line(`scr_map_set_${kAcc}_${vAcc}(${r.name}, ${k.name}, ${v.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "has": {
            const k = emitBorrowedLocal(E, e.args[0]!, e.args.slice(1));
            return E.newTemp(e.type, `scr_map_has_${kAcc}(${r.name}, ${k.name})`);
          }
          case "delete": {
            const k = emitBorrowedLocal(E, e.args[0]!, e.args.slice(1));
            return E.newTemp(e.type, `scr_map_delete_${kAcc}(${r.name}, ${k.name})`);
          }
          case "size":
            return E.newTemp(e.type, `scr_map_size(${r.name})`);
          case "clear":
            E.line(`scr_map_clear(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "iterCount":
            return E.newTemp(e.type, `scr_map_iter_count(${r.name})`);
          case "iterFirst":
            return E.newTemp(e.type, `scr_map_iter_first(${r.name})`);
          case "iterLive": {
            const i = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_map_iter_live(${r.name}, ${i.name})`);
          }
          case "iterKey": {
            // String keys come back +1 (newTemp registers the owned temp).
            const i = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_map_iter_key_${kAcc}(${r.name}, ${i.name})`);
          }
          case "iterValue": {
            const i = E.emitExpr(e.args[0]!);
            const read =
              vAcc === "ref"
                ? `(${cType(value).trim()})scr_map_iter_val_ref(${r.name}, ${i.name})`
                : `scr_map_iter_val_${vAcc}(${r.name}, ${i.name})`;
            return E.newTemp(e.type, read);
          }
          case "iterEnter":
            E.line(`scr_map_iter_enter(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "iterExit":
            E.line(`scr_map_iter_exit(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "setNew": {
        // Empty set: the map runtime with the element as the KEY and the
        // value slot pinned to the scalar kind (every stored value is 0.0,
        // never read back). No RC entry points, no trace: f64/string
        // elements cannot point back, so sets are never cycle-capable and
        // always allocate lean.
        if (e.type.kind !== "set") throw new Error("emitter bug: setNew of non-set type");
        // Handle-kind elements (identity hashing) carry their RC adapters
        // at construction — the scr_arr_new_ref technique.
        const elemAcc = mapKeyAccess(e.type.elem);
        const rcAdapters = elemAcc === "ref" ? vAdapters(e.type.elem) : null;
        const unionDef = e.type.elem.kind === "union" ? E.unionsById.get(e.type.elem.unionId) : undefined;
        if (e.type.elem.kind === "union" && !unionDef) throw new Error("emitter bug: set element union has no def");
        const s = E.newTemp(
          e.type,
          rcAdapters && unionDef
            ? // A UNION element: the runtime compares boxes by the value
              // they carry, and needs one class byte per arm to know how.
              `scr_set_new_union(&${rcAdapters.retain}, &${rcAdapters.release}, ` +
                `${E.traceAdapterC(e.type.elem) !== null ? `&${E.traceAdapterC(e.type.elem)}` : "NULL"}, ` +
                `(const ScrStr *)&${E.internLiteral(unionKeyClasses(unionDef.arms))})`
            : rcAdapters
            ? // A cycle-capable ELEMENT can hold the set back, and a Set
              // keeps its elements on the KEY side -- so the set needs the
              // header and the key-visiting trace, not the plain form.
              (E.traceAdapterC(e.type.elem) !== null
                ? `scr_set_new_ref_traced(&${rcAdapters.retain}, &${rcAdapters.release}, &${E.traceAdapterC(e.type.elem)})`
                : `scr_set_new_ref(&${rcAdapters.retain}, &${rcAdapters.release})`)
            : `scr_map_new(${mapKeyKindC(e.type.elem)}, SCR_MAP_VAL_F64, NULL, NULL, NULL)`,
        );
        // Seeded construction (`new Set(values)`): one borrowed T[] whose
        // elements add() in order — the runtime helper walks the array
        // (duplicates overwrite in place, insertion position preserved).
        if (e.seed) {
          const arr = E.emitExpr(e.seed);
          E.line(`scr_set_add_all(${s.name}, ${arr.name});${E.srcComment(e.loc)}`);
        }
        return s;
      }
      case "setIntrinsic": {
        const r = emitBorrowedLocal(E, e.receiver, e.args);
        if (e.receiver.type.kind !== "set") throw new Error("emitter bug: setIntrinsic on non-set");
        const kAcc = mapKeyAccess(e.receiver.type.elem);
        const method = e.method;
        switch (method) {
          case "add": {
            // Element borrowed (the runtime retains stored strings); the
            // unit value is the constant 0. Re-adding overwrites the unit
            // in place — insertion position preserved, like Map set.
            const k = emitBorrowedLocal(E, e.args[0]!, []);
            E.line(`scr_map_set_${kAcc}_f64(${r.name}, ${k.name}, 0);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "has": {
            const k = emitBorrowedLocal(E, e.args[0]!, []);
            return E.newTemp(e.type, `scr_map_has_${kAcc}(${r.name}, ${k.name})`);
          }
          case "delete": {
            const k = emitBorrowedLocal(E, e.args[0]!, []);
            return E.newTemp(e.type, `scr_map_delete_${kAcc}(${r.name}, ${k.name})`);
          }
          case "size":
            return E.newTemp(e.type, `scr_map_size(${r.name})`);
          case "clear":
            E.line(`scr_map_clear(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "iterCount":
            return E.newTemp(e.type, `scr_map_iter_count(${r.name})`);
          case "iterFirst":
            return E.newTemp(e.type, `scr_map_iter_first(${r.name})`);
          case "iterLive": {
            const i = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_map_iter_live(${r.name}, ${i.name})`);
          }
          case "iterKey": {
            // The ELEMENT read; string elements come back +1.
            const i = E.emitExpr(e.args[0]!);
            return E.newTemp(e.type, `scr_map_iter_key_${kAcc}(${r.name}, ${i.name})`);
          }
          case "iterEnter":
            E.line(`scr_map_iter_enter(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "iterExit":
            E.line(`scr_map_iter_exit(${r.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "toArray":
            // Fresh +1 elem[] of the live entries in insertion order.
            return E.newTemp(e.type, `scr_set_to_arr_${kAcc}(${r.name})`);
          default: {
            const _exhaustive: never = method;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "call": {
        const borrowed = E.borrowed.get(e.callee);
        const args = e.args.map((a, i) => (borrowed?.[i] ? emitBorrowedLocal(E, a, e.args.slice(i + 1)) : E.emitExpr(a)));
        // Callees own their params: ownership of refcounted args moves. A borrowed position keeps its temp in this frame.
        args.forEach((a, i) => {
          if (!borrowed?.[i]) E.moveTemp(a);
        });
        // Async callee: the spawn wrapper runs the body eagerly to its
        // first suspension and returns the promise (+1). The call itself
        // never unwinds — rejections surface at await.
        const call = `${E.callTargetC(e.callee)}${borrowed === undefined ? "" : BORROW_SUFFIX}(${args.map((a) => a.name).join(", ")})`;
        if (e.type.kind === "void") {
          E.line(`${call};${E.srcComment(e.loc)}`);
          if (E.mayThrow.has(e.callee)) E.emitPendingCheck();
          return { name: "", type: e.type };
        }
        const t = E.newTemp(e.type, call);
        // The check runs AFTER the result temp joins the frame: an unwind
        // releases it (the dummy is NULL for refcounted returns).
        if (E.mayThrow.has(e.callee)) E.emitPendingCheck();
        return t;
      }
      case "ffiCall": {
        const entry = E.ffiByName.get(e.import);
        if (!entry) throw new Error(`emitter bug: unknown FFI import ${e.import}`);
        const args = e.args.map((arg) => E.emitExpr(arg));
        const nativeArgs: string[] = [];
        entry.params.forEach((cls, i) => {
          const arg = args[i]!;
          switch (cls) {
            case "f64":
              nativeArgs.push(arg.name);
              break;
            case "bool":
              nativeArgs.push(`(uint8_t)(${arg.name} ? 1 : 0)`);
              break;
            case "u8":
              nativeArgs.push(`(uint8_t)(uint32_t)scr_bit_ushr_inl(${arg.name}, 0.0)`);
              break;
            case "u32":
              nativeArgs.push(`(uint32_t)scr_bit_ushr_inl(${arg.name}, 0.0)`);
              break;
            case "i32":
              nativeArgs.push(`(int32_t)scr_bit_or_inl(${arg.name}, 0.0)`);
              break;
            case "string":
              nativeArgs.push(`(const uint8_t *)${arg.name}->data`, `${arg.name}->len`);
              break;
            case "bytes":
              nativeArgs.push(`(const uint8_t *)${arg.name}->data`, `${arg.name}->len`);
              break;
          }
        });
        const call = `${entry.symbol}(${nativeArgs.join(", ")})`;
        switch (entry.returns) {
          case "void":
            E.line(`${call};${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "f64":
            return E.newTemp(e.type, call);
          case "bool":
            return E.newTemp(e.type, `(${call} != 0)`);
          case "u8":
          case "u32":
          case "i32":
            return E.newTemp(e.type, `(double)${call}`);
        }
      }
      case "closure": {
        const target = E.fnByName.get(e.fnName);
        if (!target) throw new Error(`emitter bug: closure over unknown function ${e.fnName}`);
        if (target.captures === undefined) {
          // Declared function as a value: the interned immortal closure —
          // every mention yields the same pointer, so `f === f` is true.
          E.fnValues.add(e.fnName);
          // Its JS name, keyed by the ENTRY POINT the interned literal
          // stores in `fn` (the env-signature wrapper, not the body) —
          // that pointer is what a walker-built box sees.
          const jsName = irFunctionJsName(target);
          if (jsName !== null) E.fnNames.set(mangleWrapper(e.fnName), jsName);
          if (target.srcText !== undefined) E.fnTexts.set(mangleWrapper(e.fnName), target.srcText);
          else if (target.srcForwardCap0 === true) E.fnTexts.set(mangleWrapper(e.fnName), null);
          if (irFunctionNameRowCode(target) !== 0) E.fnCodes.set(mangleWrapper(e.fnName), irFunctionNameRowCode(target));
          return E.newTemp(
            e.type,
            retainCallC(e.type, `(ScrClosure *)&${mangleFnClosure(e.fnName)}`),
          );
        }
        if (rcSitesRequested()) {
          // RC-audit per-SITE attribution: this closure body's C symbol,
          // against the source position of the lambda that made it.
          E.closureSites.set(E.callTargetC(e.fnName), rcSiteLabel(target.loc, target.name));
        }
        const jsName = irFunctionJsName(target);
        if (jsName !== null) E.fnNames.set(E.callTargetC(e.fnName), jsName);
        if (target.srcText !== undefined) E.fnTexts.set(E.callTargetC(e.fnName), target.srcText);
        else if (target.srcForwardCap0 === true) E.fnTexts.set(E.callTargetC(e.fnName), null);
        if (irFunctionNameRowCode(target) !== 0) E.fnCodes.set(E.callTargetC(e.fnName), irFunctionNameRowCode(target));
        const t = E.newTemp(
          e.type,
          `scr_closure_new((void *)&${E.callTargetC(e.fnName)}, ${e.captures.length})`,
        );
        e.captures.forEach((localId, i) => {
          const capLocal = E.currentLocals.get(localId);
          // A capture whose local is not boxed is held BY VALUE (ir/capture-by-value.ts): the slot carries a counted, tagged pointer.
          if (capLocal !== undefined && capLocal.boxed !== true) {
            if (capLocal.type.kind === "object") {
              const v = vAdapters(capLocal.type);
              E.line(`${t.name}->caps[${i}] = scr_cap_from_obj(${retainCallC(capLocal.type, mangleLocal(localId))}, &${v.retain}, &${v.release}, ${E.traceArgC(capLocal.type)} != NULL);`);
            } else {
              E.line(`${t.name}->caps[${i}] = ${capLocal.type.kind === "func" ? "scr_cap_from_closure" : "scr_cap_from_dyn"}(${mangleLocal(localId)});`);
            }
          } else {
            E.line(`${t.name}->caps[${i}] = scr_box_retain(${mangleLocal(localId)});`);
          }
        });
        return t;
      }
      case "callValue": {
        let callee = E.emitExpr(e.callee);
        if (e.construct === true) callee = E.newTemp(e.callee.type, `scr_dyn_construct_view(${callee.name})`);
        const args = e.args.map((a) => E.emitExpr(a));
        for (const a of args) E.moveTemp(a); // callee owns its params
        if (e.callee.type.kind !== "func") throw new Error("emitter bug: callValue on non-func");
        const cast = cFnPtrCast(e.callee.type);
        const argList = [callee.name, ...args.map((a) => a.name)].join(", ");
        const call = `(${cast}${callee.name}->fn)(${argList})`;
        if (e.type.kind === "void") {
          E.line(`${call};${E.srcComment(e.loc)}`);
          if (E.indirectMayThrow) E.emitPendingCheck();
          return { name: "", type: e.type };
        }
        const t = E.newTemp(e.type, call);
        if (E.indirectMayThrow) E.emitPendingCheck();
        return t;
      }
      case "selfRef":
        // The running closure itself (env is borrowed; the result is owned).
        return E.newTemp(e.type, retainCallC(e.type, "sc_env"));
      case "new": {
        if (e.allocOnly) {
          // Allocation alone (no ctor, no args): the caller writes every
          // own field. Owned +1, nothing can throw.
          return E.newTemp(e.type, `${mangleClassNew(e.className)}()`);
        }
        // Allocate (fields zeroed), then run the ctor. The ctor owns and
        // releases its `this` param like any callee, so it receives a +1
        // distinct from the one this expression returns.
        const t = E.newTemp(e.type, `${mangleClassNew(e.className)}()`);
        const args = e.args.map((a) => E.emitExpr(a));
        for (const a of args) E.moveTemp(a);
        const ctorArgs = [`${mangleClassRetain(e.className)}(${t.name})`, ...args.map((a) => a.name)];
        E.line(`${mangleFunction(`%${e.className}.constructor`)}(${ctorArgs.join(", ")});${E.srcComment(e.loc)}`);
        // A throwing constructor unwinds like any call; the half-built
        // object is in this frame and releases with it.
        if (E.mayThrow.has(`%${e.className}.constructor`)) E.emitPendingCheck();
        return t;
      }
      case "classRef": {
        // The class itself as a value: the immortal class object's
        // address. The +1 retain is a no-op on immortals but keeps the
        // owned-temps discipline uniform (the regexLit pattern).
        const sym = E.classObjSym(e.className);
        return E.newTemp(e.type, `scr_classobj_retain(&${sym})`);
      }
      case "newValue": {
        // Construction through a class VALUE: call the class object's
        // construct thunk. Every value legally in the slot shares the
        // static class's constructor ABI (the frontend's flow rule), so
        // the cast spells exactly that signature; the thunk returns the
        // +1 object as void * and the site reinterprets to the static
        // class (a runtime descendant is the ordinary upcast story).
        if (e.callee.type.kind !== "classval") {
          throw new Error("emitter bug: newValue on non-classval callee");
        }
        const cls = e.callee.type.className;
        const ctor = E.fnByName.get(`%${cls}.constructor`);
        if (!ctor) throw new Error(`emitter bug: newValue on ${cls} without a constructor`);
        const callee = E.emitExpr(e.callee);
        const args = e.args.map((a) => E.emitExpr(a));
        for (const a of args) E.moveTemp(a); // the constructor owns its params
        const paramTypes = ctor.params.slice(1).map((p) => cType(p.type).trim());
        const cast = `(void *(*)(${paramTypes.join(", ") || "void"}))`;
        const call = `(${cast}${callee.name}->ctor)(${args.map((a) => a.name).join(", ")})`;
        const t = E.newTemp(e.type, `(${cType(e.type).trim()})${call}`);
        if (E.newValueMayThrow(cls)) E.emitPendingCheck();
        return t;
      }
      case "instanceOfValue": {
        // The interval check with the target loaded from the class object
        // (same numbering the vtables carry). Frontend guarantees both
        // sides are hierarchy members, so the operand has a vt word.
        const v = E.emitExpr(e.value);
        const target = E.emitExpr(e.classValue);
        return E.newTemp(
          e.type,
          `${v.name}->vt->pre >= ${target.name}->pre && ${v.name}->vt->pre <= ${target.name}->post`,
        );
      }
      case "promiseVoidWiden": {
        // One ScrPromise* either way — ownership transfers, type-only.
        const v = E.emitExpr(e.value);
        E.moveTemp(v);
        return E.newTemp(e.type, v.name);
      }
      case "mapEraseView": {
        // One ScrMap* either way: ownership transfers, type-only (the map's own adapters release whatever it holds).
        const v = E.emitExpr(e.value);
        E.moveTemp(v);
        return E.newTemp(e.type, v.name);
      }
      case "upcast":
      case "downcast": {
        // Prefix layout: both directions are pointer reinterprets of the
        // SAME object — no RC traffic, ownership transfers from the
        // operand temp to the result temp (the operand is struck so the
        // one +1 releases exactly once). Classval upcasts are the same
        // pointer with only the static type changing (one ScrClassObj
        // struct covers every class), so the cast is a no-op spelling.
        const v = E.emitExpr(e.value);
        E.moveTemp(v);
        return E.newTemp(e.type, `(${cType(e.type).trim()})${v.name}`);
      }
      case "instanceOf": {
        // O(1) preorder-interval test against the vtable the object
        // carries; the target's interval is a compile-time constant.
        const v = E.emitExpr(e.value);
        const target = E.classMeta.get(e.className);
        if (!target) throw new Error(`emitter bug: instanceOf against unknown class ${e.className}`);
        return E.newTemp(
          e.type,
          `${v.name}->vt->pre >= ${target.pre} && ${v.name}->vt->pre <= ${target.post}`,
        );
      }
      case "virtualCall": {
        // Dispatch through the receiver's vtable: the slot lives on the
        // method's root-most declaring class (an ancestor of the static
        // class), whose signature the slot pointer carries — the receiver
        // upcasts to it, another prefix-layout reinterpret.
        const meta = E.classMeta.get(e.className);
        if (!meta) throw new Error(`emitter bug: virtualCall on unknown class ${e.className}`);
        const slot = meta.root.slots.find(
          (sl) =>
            sl.method === e.method && sl.declarer.pre <= meta.pre && meta.pre <= sl.declarer.post,
        );
        if (!slot) throw new Error(`emitter bug: no vtable slot for ${e.className}.${e.method}`);
        const args = e.args.map((a) => E.emitExpr(a));
        for (const a of args) E.moveTemp(a); // callees own their params
        const recv = args[0]!.name;
        const recvArg =
          slot.declarer === meta ? recv : `(${mangleClassStruct(slot.declarer.def.name)} *)${recv}`;
        const vtt = mangleVtStruct(meta.root.def.name);
        const argList = [recvArg, ...args.slice(1).map((a) => a.name)].join(", ");
        const call = `((const ${vtt} *)${recv}->vt)->${slot.member}(${argList})`;
        if (e.type.kind === "void") {
          E.line(`${call};${E.srcComment(e.loc)}`);
          if (E.mayThrowMethods.has(e.method)) E.emitPendingCheck();
          return { name: "", type: e.type };
        }
        const t = E.newTemp(e.type, call);
        if (E.mayThrowMethods.has(e.method)) E.emitPendingCheck();
        return t;
      }
      case "fieldGet":
      case "recordGet": {
        // A tag test over a plain local receiver (an instance-override slot's prologue test) reads through the borrowed local: the
        // answer is one compare, so the +1 copy of the receiver and its release are skipped.
        // EVERY field read over a plain local receiver borrows it: the read completes before anything else runs, so the receiver
        // cannot be released under it, and the retain/release pair around `this` (or any local instance) disappears.
        const obj = emitBorrowedLocal(E, e.obj, []);
        // Runtime error classes use ScrError's own member names.
        const member =
          e.kind === "fieldGet" && RUNTIME_ERROR_CLASSES.has(e.className)
            ? e.field === CLASS_PROPS_FIELD ? "props" : e.field
            : mangleField(e.field);
        // A runtime error's property bag is NULL until something is stored: the value read out is then `undefined`, never NULL.
        const field = member === "props" && e.kind === "fieldGet" && e.field === CLASS_PROPS_FIELD
          ? `(${obj.name}->props ? ${obj.name}->props : scr_dyn_undefined())`
          : `${obj.name}->${member}`;
        // THE REQUIRED-ABSENT READ (IrRecordShape.reqabsent). On a shape a
        // width completion targeted, a required field's slot may hold the
        // allocator's zero rather than a value, and the mask is the only
        // thing that knows. Handing the zero out is a NULL dereference for
        // a record and a silent 0 for an f64, where JavaScript answers
        // `undefined`; so the read asks the bit and throws the catchable
        // TypeError instead - `narrow`'s stance, one node over.
        //
        // Scoped twice over. Only `reqabsent` shapes emit it, so every
        // shape armed for a DYNCHECK crossing reads exactly as it did (and
        // must: a clear bit there means the source INHERITED the member,
        // whose value the read still has to return). And only a field with
        // no undefined arm, because a field that has one is already
        // carrying "absent" in the slot where every surface can see it.
        if (e.kind === "recordGet") {
          const shape = E.recordsById.get(e.shapeId);
          const f = shape?.fields.find((x) => x.name === e.field);
          const bit = shape?.reqabsent === true ? ownMaskKeyBit(shape, e.field) : null;
          if (shape && f && bit && E.undefinedArmTag(f.type) < 0) {
            const m = `${obj.name}->${OWNMASK_MEMBER}`;
            const msg = Buffer.from(
              `reading '${e.field}': this value was completed from a narrower record and never carried that key`
                + ` (JavaScript answers undefined here, and ${e.shapeId}.${e.field} has no undefined arm to hold it)`,
              "utf8",
            );
            E.line(
              `if ((${m}[0] & ${OWNMASK_COMPLETED}) && !(${m}[${bit.byte}] & ${bit.bit})) {`
                + ` scr_throw_error_msg_code(SCR_ERR_TYPE, ${cStringLiteral(msg)}, ${msg.length}, "${ABSENT_KEY_TRAP_CODE}"); }`,
            );
            E.emitPendingCheck();
          }
        }
        // A NARROW field (ir/narrow-slot.ts): no struct storage; the value is lane `idx` when its presence bit is set, else the overflow array's entry.
        if (e.kind === "fieldGet" && e.type.kind === "dyn") {
          const nw = narrowSlotOf(E.mod.classes, e.className, e.field);
          if (nw !== undefined) {
            const d = nw.def.narrow!;
            if (nw.cold !== undefined) return E.newTemp(e.type, `scr_nc_get(${obj.name}->${mangleField(d.ext)}, ${nw.idx}, ${nw.cold.absent})`);
            return E.newTemp(e.type, `scr_nw_get((const uint32_t *)&${obj.name}->${mangleField(d.lanes[0]!)}, (const uint8_t *)&${obj.name}->${mangleField(d.mask)}, ${obj.name}->${mangleField(d.ext)}, ${nw.idx})`);
          }
        }
        // A NUMBER-SLOT field (ir/num-slot.ts): the value is the raw half when the dyn slot holds the marker.
        if (e.kind === "fieldGet" && e.type.kind === "dyn") {
          const half = numSlotHalf(E.mod.classes, e.className, e.field);
          if (half !== undefined) {
            const raw = `${obj.name}->${mangleField(half)}`;
            return E.newTemp(e.type, `scr_numslot_get(${field}, ${raw})`);
          }
        }
        if (e.kind === "fieldGet" && e.nullTest) return E.newTemp(e.type, `(${field} == NULL)`);
        if (e.kind === "fieldGet" && e.tagTest) return E.newTemp(e.type, `(${uc.tag(taggedFieldType(E, e), field)} ${e.tagTest.negated ? "!=" : "=="} ${e.tagTest.tag})`);
        return E.newTemp(e.type, isRefCounted(e.type) ? retainCallC(e.type, field) : field);
      }
      case "recordSlotFilled": {
        // `in`'s question on a shape a completion targeted. Only the
        // COMPLETED bit sends it to the mask: a crossing's clear bit is an
        // INHERITED member, which `in` answers true for, and a shape no
        // completion targeted folds to the literal `true` this node
        // replaced.
        const shape = E.recordsById.get(e.shapeId);
        if (!shape) throw new Error(`emitter bug: recordSlotFilled of unknown shape ${e.shapeId}`);
        const bit = shape.reqabsent === true ? ownMaskKeyBit(shape, e.field) : null;
        if (!bit) return E.newTemp(e.type, "true");
        const obj = E.emitExpr(e.obj);
        const m = `${obj.name}->${OWNMASK_MEMBER}`;
        return E.newTemp(
          e.type,
          `(!(${m}[0] & ${OWNMASK_COMPLETED}) || ((${m}[${bit.byte}] & ${bit.bit}) != 0))`,
        );
      }
      case "recordOrd": {
        const obj = E.emitExpr(e.obj);
        const lst = `${obj.name}->${KEYLIST_MEMBER}`;
        if (e.op === "count") return E.newTemp(e.type, `((double)${lst}[0])`);
        if (e.op === "empty") return E.newTemp(e.type, `(${lst}[0] == 0)`);
        if (e.op === "has") return E.newTemp(e.type, `scr_ord_has_i(${lst}, ${e.ord})`);
        if (e.op === "note") return E.newTemp(e.type, `(scr_ord_note(${lst}, ${e.ord}), (bool)1)`);
        const ix = E.emitExpr(e.idx!);
        if (e.op === "isAt") return E.newTemp(e.type, `(${lst}[1 + (size_t)${ix.name}] == ${e.ord})`);
        return E.newTemp(e.type, `((double)${lst}[1 + (size_t)${ix.name}])`);
      }
      case "recordKeyOrderIs": {
        const obj = E.emitExpr(e.obj);
        return E.newTemp(e.type, `(${obj.name}->${KEYIX_MEMBER} == ${e.ix})`);
      }
      case "recordKeyPresent": {
        // The own-key question, one spelling (ownPresentCondC). On an
        // unarmed shape it is the undefined-arm tag test every own-key
        // surface has always emitted, so the C is unchanged byte for byte;
        // on an armed one the instance's mask answers when it carries one.
        const obj = E.emitExpr(e.obj);
        const shape = E.recordsById.get(e.shapeId);
        if (!shape) throw new Error(`emitter bug: recordKeyPresent of unknown shape ${e.shapeId}`);
        const f = shape.fields.find((x) => x.name === e.field);
        if (!f) throw new Error(`emitter bug: recordKeyPresent of unknown field ${e.shapeId}.${e.field}`);
        const cond = ownPresentCondC(shape, e.field, obj.name, E.undefinedArmTag(f.type), f.type, false, e.orSlot === true);
        return E.newTemp(e.type, cond ?? "true");
      }
      case "recordGetAt": {
        // THE FIELD-RUN LOOP's read: recordGet of field run[index], by the member's offset (ir/field-run-loops.ts). The pass only builds it for a run of one type on a shape
        // without the required-absent read, so there is no per-member throw to spell.
        const obj = emitBorrowedLocal(E, e.obj, []);
        const ix = E.emitExpr(e.index);
        const rshape = E.recordsById.get(e.shapeId);
        if (rshape && fieldRunAbsentCheck(rshape, e.run, e.type, (t) => E.undefinedArmTag(t))) {
          // recordGet's required-absent read, over the run's tables: the same test, the same text (scr_throw_absent_key)
          const tb = fieldRunTableC(E, e.shapeId, e.run, "bits");
          const ks = fieldRunTableC(E, "", e.run, "keys");
          const m = `${obj.name}->${OWNMASK_MEMBER}`;
          E.line(
            `if ((${m}[0] & ${OWNMASK_COMPLETED}) && !(${m}[${tb}[2 * (size_t)${ix.name}]] & ${tb}[2 * (size_t)${ix.name} + 1])) {`
              + ` scr_throw_absent_key(${ks}[(size_t)${ix.name}], ${cStringLiteral(Buffer.from(e.shapeId, "utf8"))}); }`,
          );
          E.emitPendingCheck();
        }
        const off = fieldRunTableC(E, e.shapeId, e.run, "off");
        const field = `(*(__typeof__(${obj.name}->${mangleField(e.run[0]!)}) *)((char *)${obj.name} + ${off}[(size_t)${ix.name}]))`;
        return E.newTemp(e.type, isRefCounted(e.type) ? retainCallC(e.type, field) : field);
      }
      case "recordKeyPresentAt": {
        const obj = E.emitExpr(e.obj);
        const shape = E.recordsById.get(e.shapeId);
        if (!shape) throw new Error(`emitter bug: recordKeyPresentAt of unknown shape ${e.shapeId}`);
        const f0 = shape.fields.find((x) => x.name === e.run[0]);
        if (!f0) throw new Error(`emitter bug: recordKeyPresentAt of unknown field ${e.shapeId}.${e.run[0]}`);
        const ix = E.emitExpr(e.index);
        const off = fieldRunTableC(E, e.shapeId, e.run, "off");
        const bits = e.run.map((n) => ownMaskKeyBit(shape, n));
        const hasBit = bits[0] !== null;
        if (bits.some((b) => (b !== null) !== hasBit)) throw new Error(`emitter bug: a recordKeyPresentAt run mixes members with and without an own-mask bit (${e.shapeId})`);
        let byte = "0";
        let bit = "0";
        if (hasBit) {
          const tb = fieldRunTableC(E, e.shapeId, e.run, "bits");
          byte = `${tb}[2 * (size_t)${ix.name}]`;
          bit = `${tb}[2 * (size_t)${ix.name} + 1]`;
        }
        const fieldRef = `(*(__typeof__(${obj.name}->${mangleField(e.run[0]!)}) *)((char *)${obj.name} + ${off}[(size_t)${ix.name}]))`;
        const cond = ownPresentCondC(shape, e.run[0]!, obj.name, E.undefinedArmTag(f0.type), f0.type, false, e.orSlot === true, { fieldRef, byte, bit, hasBit });
        return E.newTemp(e.type, cond ?? "true");
      }
      case "runKeyAt": {
        const ix = E.emitExpr(e.index);
        const keys = fieldRunTableC(E, "", e.run, "keys");
        // an interned literal is an immortal static, like strLit's
        return E.newImmortalTemp(e.type, `${keys}[(size_t)${ix.name}]`);
      }
      case "runKindAt": {
        const ix = E.emitExpr(e.index);
        const tb = fieldRunTableC(E, "", e.kinds.map(String), "kinds");
        return E.newTemp(e.type, `(double)${tb}[(size_t)${ix.name}]`);
      }
      case "recordOvfSpread": {
        const obj = emitStableReceiver(E, e.obj, []);
        const skip = cStringLiteral(Buffer.from(e.skip.map((n) => `${n}\u0001`).join(""), "utf8"));
        const srcs = e.parts.map((p) => {
          if (p.src === null || p.src.type.kind !== "record" || !E.recordsById.get(p.src.type.shapeId)?.indexValue) return null;
          return emitStableReceiver(E, p.src, []).name;
        });
        const marks = e.parts.map((p) => p.names.map((n) => E.emitExpr({ kind: "strLit", value: `__@ord@${n}`, type: STRING, loc: e.loc }).name));
        E.line(`if (${srcs.filter((s) => s !== null).map((s) => `scr_map_size(${s}->${OVERFLOW_MEMBER}) != 0`).join(" || ")}) {`);
        e.parts.forEach((_, i) => {
          const dst = `${obj.name}->${OVERFLOW_MEMBER}`;
          const ovf = srcs[i] === null ? null : `${srcs[i]}->${OVERFLOW_MEMBER}`;
          // A source a reshape built carries its own markers, which replace its declared names.
          if (ovf !== null) E.line(`  if (!scr_map_has_order_marks(${ovf})) {`);
          for (const m of marks[i]!) E.line(`  scr_dyn_ovf_mark(${dst}, ${m});`);
          if (ovf !== null) {
            E.line(`  }`);
            E.line(`  scr_dyn_ovf_spread(${dst}, ${ovf}, ${skip});`);
          }
        });
        E.line(`}`);
        return { name: "", type: e.type };
      }
      case "recordViewSync": {
        const obj = emitStableReceiver(E, e.obj, []);
        E.line(`${viewSyncHelper(E, e.shapeId)}(${obj.name});`);
        E.emitPendingCheck();
        return { name: "", type: e.type };
      }
      case "recordIsView":
      case "recordView": {
        // VIEW GRANT: the view member is the object the record is a view of (NULL when the record
        // was built any other way). recordIsView asks, recordView answers it as an owned dyn.
        // A BORROW when the record is a plain binding: the check runs on every read and write of a view-capable
        // shape, and a retain/release pair around each is most of what it would cost.
        const obj = emitStableReceiver(E, e.obj, []);
        const slot = `${obj.name}->${VIEW_MEMBER}`;
        if (e.kind === "recordIsView") return E.newTemp(e.type, `(${slot} != NULL)`);
        return E.newTemp(e.type, `scr_rec_view_get(${slot})`);
      }
      case "recordHasSrc": {
        // STRUCT VIEW: is this record's view slot a source struct (SCR_DYNH_RECSRC), not a dynamic object?
        const obj = emitStableReceiver(E, e.obj, []);
        return E.newTemp(e.type, `scr_recsrc_is(${obj.name}->${VIEW_MEMBER})`);
      }
      case "recordSrcGet":
      case "recordSrcSet": {
        // The field lives in the SOURCE struct, at the offset the pair's map names. The slot is read and written with the same
        // retain and release discipline as a field of the record itself; a write is an own key of the source, as a recordSet of
        // the source would make it (the map carries the source's mask byte and bit per field).
        const obj = emitStableReceiver(E, e.obj, []);
        const shape = E.recordsById.get(e.shapeId);
        const idx = shape ? shape.fields.findIndex((x) => x.name === e.field) : -1;
        if (!shape || idx < 0) throw new Error(`emitter bug: ${e.kind} of unknown field ${e.shapeId}.${e.field}`);
        const ft = shape.fields[idx]!.type;
        // A field the source struct does not hold (a class method of a class-sourced view, offset < 0) is the record's own slot.
        const slot = `(*(${cType(ft)}*)scr_recsrc_slot_or_i(${obj.name}->${VIEW_MEMBER}, ${idx}, (void *)&${obj.name}->${mangleField(e.field)}))`;
        if (e.kind === "recordSrcGet") return E.newTemp(e.type, isRefCounted(ft) ? retainCallC(ft, slot) : slot);
        const v = E.emitExpr(e.value);
        if (isRefCounted(v.type)) {
          E.moveTemp(v);
          const old = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(v.type, old)} = ${slot};`);
          E.line(`${slot} = ${v.name};${E.srcComment(e.loc)}`);
          E.releaseValue(old, v.type);
        } else {
          E.line(`${slot} = ${v.name};${E.srcComment(e.loc)}`);
        }
        E.line(
          e.unset === true
            ? `scr_recsrc_unown(${obj.name}->${VIEW_MEMBER}, ${idx}); /* delete removes the own key of the source */`
            : `scr_recsrc_own(${obj.name}->${VIEW_MEMBER}, ${idx}); /* a write is an own key of the source */`,
        );
        return { name: "", type: e.type };
      }
      case "recordSrcPresent": {
        // STRUCT VIEW: the own-key question of one field, from the source struct (scr_recsrc_present); the undefined-arm tag is the field's own, as recordKeyPresent passes it.
        const obj = emitStableReceiver(E, e.obj, []);
        const shape = E.recordsById.get(e.shapeId);
        const idx = shape ? shape.fields.findIndex((x) => x.name === e.field) : -1;
        if (!shape || idx < 0) throw new Error(`emitter bug: recordSrcPresent of unknown field ${e.shapeId}.${e.field}`);
        return E.newTemp(e.type, `scr_recsrc_present(${obj.name}->${VIEW_MEMBER}, ${idx}, ${E.undefinedArmTag(shape.fields[idx]!.type)}, ${e.orSlot === true ? "true" : "false"})`);
      }
      case "recordSrcIs":
      case "recordSrcOf": {
        const obj = E.emitExpr(e.obj);
        const src = `${recSrcSourceC(E, e.srcShapeId, e.viewShapeId, e.viewConv)}(${obj.name}->${VIEW_MEMBER})`;
        if (e.kind === "recordSrcIs") return E.newTemp(e.type, `(${src} != NULL)`);
        return E.newTemp(e.type, `(${mangleRecordStruct(e.srcShapeId)} *)${vAdapters({ kind: "record", shapeId: e.srcShapeId }).retain}(${src})`);
      }
      case "recordSrcView": {
        // A record of the target shape whose view slot is a box of the source struct and the pair's map. The source is borrowed
        // here (the box retains it).
        const src = E.emitExpr(e.src);
        const view = E.newTemp(e.type, `${recSrcMapC(E, e.srcShapeId, e.shapeId, e.conv)}_view((void *)${src.name})`);
        // The hidden toString slot, as recordLit fills it: the class's own toString survives the projection.
        if (e.toStr) {
          E.frames.push([]);
          try {
            const v = E.emitExpr(e.toStr);
            E.moveTemp(v);
            E.line(`${view.name}->${TOSTR_MEMBER} = ${v.name};`);
          } finally {
            E.releaseFrame(E.frames.pop()!);
          }
        }
        return view;
      }
      case "recordNullProto": {
        // The null-prototype question, one spelling (nullProtoCondC). An
        // unarmed shape folds to its own claim and emits a literal.
        const obj = E.emitExpr(e.obj);
        const shape = E.recordsById.get(e.shapeId);
        if (!shape) throw new Error(`emitter bug: recordNullProto of unknown shape ${e.shapeId}`);
        return E.newTemp(e.type, nullProtoCondC(shape, obj.name));
      }
      case "recordLit": {
        // Allocate (fields zeroed), then write each field IN SOURCE ORDER —
        // JS evaluates property values in source order. Ownership of
        // refcounted values moves in; the struct is fresh, so there is
        // never an old value to release. OVERFLOW entries (undeclared keys
        // of an index-signature shape) insert into the shape's overflow
        // map in the same interleaved order — the map takes ownership.
        if (e.type.kind !== "record") throw new Error("emitter bug: recordLit of non-record type");
        const rec = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
        // A shape with several key orders: this literal names the one it was written in (0 = declaredOrder, the zeroed default).
        if (e.ordIxExpr) {
          E.frames.push([]);
          try {
            const oi = E.emitExpr(e.ordIxExpr);
            E.line(`${rec.name}->${KEYIX_MEMBER} = (uint8_t)${oi.name}; /* key order of the source */`);
          } finally {
            E.releaseFrame(E.frames.pop()!);
          }
        } else if (e.ordIx) E.line(`${rec.name}->${KEYIX_MEMBER} = ${e.ordIx}; /* key order ${e.ordIx} */`);
        // THE COMPLETED literal (an `as` cast over a literal missing a
        // REQUIRED member) establishes the instance's own-key mask. Byte 0
        // goes first, before any field runs: a field initializer can throw,
        // and the half-built record that unwinds is still released through
        // the mask-aware surfaces, where "no keys yet" is the truthful
        // answer at every point in between. Each written field's bit
        // follows its own store, so an unwind never leaves a bit set over a
        // slot the literal had not reached.
        if (e.ownmask) {
          E.line(
            `${rec.name}->${OWNMASK_MEMBER}[0] = ${OWNMASK_VALID | OWNMASK_COMPLETED};`
              + ` /* completed literal: the bits are the own keys */`,
          );
        }
        for (const f of e.fields) {
          // Each field initializer gets its OWN release scope. The value
          // itself still moves into the struct (moveTemp reaches through
          // every frame); what dies here is the initializer's leftover
          // intermediates — the retained receiver, the retained key
          // literal, the read they fed — which are dead the moment the
          // field is written and which the statement frame would
          // otherwise carry to the end of the literal.
          //
          // That accumulation is what made the emission QUADRATIC: every
          // may-throw field emits an `if (scr_exc_pending())` whose
          // unwind releases the whole live frame, so field k's cleanup
          // listed every temp of fields 0..k. A ~200-field protobuf
          // reshape emitted one 335 881-byte helper. With a per-field
          // scope the live frame between two fields is the record and
          // nothing else, so every cleanup block is the same constant
          // size and the helper is linear in the field count.
          //
          // The RELEASES THEMSELVES ARE UNCHANGED in count, in order and
          // in type — they move earlier within the same literal, to the
          // point after which nothing can read them. An unwind still
          // releases everything live: releaseForJump walks all frames.
          E.frames.push([]);
          try {
            if (f.drop) {
              // A mapping-dropped field (the PromiseSettledResult subset):
              // the initializer runs in its source-order slot — effects and
              // throws included — and the result (if any) releases with the
              // field's scope instead of storing.
              E.emitExpr(f.value);
              continue;
            }
            if (f.viewLazy === true) continue; // read through the view at each access: nothing runs at construction
            const v = E.emitExpr(f.value);
            if (f.viewSlot === true) {
              E.moveTemp(v);
              E.line(`${rec.name}->${VIEW_MEMBER} = ${v.name};`);
              continue;
            }
            if (f.overflow) {
              const lit = E.internLiteral(f.name);
              const acc =
                v.type.kind === "f64" ? "f64" : v.type.kind === "bool" ? "bool" : "ref";
              if (acc === "ref") E.moveTemp(v);
              E.line(
                `scr_map_set_str_${acc}(${rec.name}->${OVERFLOW_MEMBER}, (ScrStr *)&${lit}, ${v.name});`,
              );
              continue;
            }
            if (isRefCounted(v.type)) E.moveTemp(v);
            E.line(`${rec.name}->${mangleField(f.name)} = ${v.name};`);
            // A property the literal WRITES is one of the value's own keys
            // - all of them, whatever the value. Only a completed literal
            // owns the mask; every other literal leaves byte 0 zero and the
            // surfaces read the undefined arm exactly as they always have.
            if (e.ownmask && (!e.presence || f.own === true)) {
              const bit = ownMaskKeyBit(E.recordsById.get(e.type.shapeId)!, f.name);
              if (bit) {
                E.line(`${rec.name}->${OWNMASK_MEMBER}[${bit.byte}] |= ${bit.bit}; /* own key ${f.name} */`);
              }
            }
          } finally {
            E.releaseFrame(E.frames.pop()!);
          }
        }
        // PRESENCE (recordLit.presence): a literal the source wrote in full
        // establishes the mask of an armed shape, after the last field so an
        // unwind through a half-built literal never sees a bit over an
        // unwritten slot. The completed literal above already owns it.
        if (e.presence && !e.ownmask) {
          const stores = presenceMaskStores(E.recordsById.get(e.type.shapeId)!, e.fields);
          if (stores) {
            for (const st of stores) {
              E.line(`${rec.name}->${OWNMASK_MEMBER}[${st.byte}] = ${st.value};${st.byte === 0 ? " /* literal: the bits are the own keys */" : ""}`);
            }
            // The bits a width copy decides at run time (`ownIf`).
            for (const f of e.fields) {
              if (f.ownIf === undefined || f.drop || f.overflow) continue;
              const bit = ownMaskKeyBit(E.recordsById.get(e.type.shapeId)!, f.name);
              if (!bit) continue;
              E.frames.push([]);
              try {
                const c = E.emitExpr(f.ownIf);
                E.line(`if (${c.name}) ${rec.name}->${OWNMASK_MEMBER}[${bit.byte}] |= ${bit.bit}; /* own key ${f.name}: own in the source */`);
              } finally {
                E.releaseFrame(E.frames.pop()!);
              }
            }
          }
        }
        // The hidden per-instance toString slot, written LAST (it is not a
        // field, has no key, and nothing observes its evaluation order —
        // the only expression that ever lands here is a closure
        // construction over the projection helper's own instance param).
        // Ownership moves in like any refcounted field.
        if (e.toStr) {
          E.frames.push([]);
          try {
            const v = E.emitExpr(e.toStr);
            E.moveTemp(v);
            E.line(`${rec.name}->${TOSTR_MEMBER} = ${v.name};`);
          } finally {
            E.releaseFrame(E.frames.pop()!);
          }
        }
        return rec;
      }
      case "recordProtoHasKey": {
        // `in`'s last question: the SOURCE object's [[Prototype]] chain,
        // after the declared names and the overflow map have both said no.
        // A shape that armed nothing has no slot and this folds away.
        const shape = E.recordsById.get(e.shapeId);
        if (!shape) throw new Error(`emitter bug: recordProtoHasKey of unknown shape ${e.shapeId}`);
        if (!shape.srcproto) return E.newTemp(e.type, "false");
        const obj = E.emitExpr(e.obj);
        const key = E.emitExpr(e.key);
        return E.newTemp(e.type, `(scr_dyn_proto_has_str(${obj.name}->${SRCPROTO_MEMBER}, ${key.name}) != 0)`);
      }
      case "recordKeyGet": {
        // Dynamic-keyed record read through the per-(shape, result type)
        // helper — declared-field string switch, then the overflow map.
        // Converted 2026-10-19: a miss on a width with no `undefined` arm
        // now THROWS the catchable SC9003 TypeError instead of aborting
        // (recordKeyGetHelper's own `aborts`/`recordKeyGetAborts`, the
        // SAME population this reads), so the temp has to ride the
        // fallible path — the same `emitPendingCheck` every other
        // may-throw runtime call gets — or an unwind-in-progress NULL/0
        // dummy reads as a real value in whatever this expression feeds.
        // A dyn result or an undefined-armed union is NOT in that
        // population: it only ever answers `undefined`, never throws, and
        // stays on the cheaper plain temp.
        const obj = E.emitExpr(e.obj);
        const key = recordKeyC(E, E.emitExpr(e.key));
        const helper = E.recordKeyGetHelper(e.shapeId, e.type, e.overflowOnly === true);
        // SCRIPTC_RKG_COUNT: one ordinal per emitted call of a THROWING
        // keyed-read helper.  Empty text with the dial off.
        const rkHit = E.rkHitC(helper, e.shapeId, typeKey(e.type));
        if (rkHit !== "") E.line(rkHit.trimEnd());
        // The SITE, for a helper whose miss path throws (SC9003); empty
        // text for one that answers undefined.
        const call = `${helper}(${obj.name}, ${key.name}${E.rkSiteArgC(helper, e.loc)})`;
        return E.recordKeyGetAborts.has(helper) ? E.fallibleTemp(e.type, call) : E.newTemp(e.type, call);
      }
      case "recordOvfKeys": {
        // The overflow map's live keys in JS own-key order — a fresh
        // string[] snapshot (+1); the record is borrowed.
        const obj = E.emitExpr(e.obj);
        return E.newTemp(e.type, `scr_map_keys_js_order(${obj.name}->${OVERFLOW_MEMBER})`);
      }
      case "recordOvfHas": {
        // Own-key membership of the overflow map; both operands borrowed.
        const obj = E.emitExpr(e.obj);
        const key = recordKeyC(E, E.emitExpr(e.key));
        return E.newTemp(e.type, `scr_map_has_str(${obj.name}->${OVERFLOW_MEMBER}, ${key.name})`);
      }
      case "recordOvfSlots": {
        // The same enumeration as LIVE ENTRY SLOTS - a fresh f64[] snapshot
        // (+1); the record is borrowed.
        const obj = E.emitExpr(e.obj);
        return E.newTemp(e.type, `scr_map_slots_js_order(${obj.name}->${OVERFLOW_MEMBER})`);
      }
      case "recordOvfSlotGet": {
        // One entry, addressed by slot: no key lookup, so no miss path. The
        // ref accessors retain (+1), exactly like scr_map_get_str_ref.
        const obj = E.emitExpr(e.obj);
        const slot = E.emitExpr(e.slot);
        const m = `${obj.name}->${OVERFLOW_MEMBER}`;
        if (e.part === "key") {
          return E.newTemp(e.type, `scr_map_iter_key_str(${m}, ${slot.name})`);
        }
        if (e.type.kind === "f64") return E.newTemp(e.type, `scr_map_iter_val_f64(${m}, ${slot.name})`);
        if (e.type.kind === "bool") return E.newTemp(e.type, `scr_map_iter_val_bool(${m}, ${slot.name})`);
        return E.newTemp(e.type, `(${cType(e.type).trim()})scr_map_iter_val_ref(${m}, ${slot.name})`);
      }
      case "dynFrom": {
        // A dyn that is checked into a number and boxed again keeps its node (ir/dyn-keep.ts dynRoundTripShare): the check runs for its throw,
        // then the same node is retained.
        const shared = dynRoundTripShare(e);
        if (shared !== null) {
          const inner = E.emitExpr(shared.value);
          dynCheckOn(E, shared, inner);
          if (process.env["SCRIPTC_DC_CENSUS"] !== undefined) {
            process.stderr.write(`DCSHARE ${shared.loc.file}@${String(shared.loc.start)}\n`);
          }
          return E.newTemp(e.type, `scr_dyn_retain(${inner.name})`);
        }
        // Static value → fresh dyn tree (+1) through the interned per-type
        // converter; the operand stays borrowed (frame-released as usual).
        // Bare unit literals (an `undefined`/`null` stored under an
        // `unknown` index signature) are the dyn unit values directly.
        if (e.value.kind === "unitLit") {
          // THE undefined dyn is ONE immortal static node (scr_json.c:
          // `static ScrDyn undef = { SIZE_MAX, ... }`), so its +1 and every
          // frame release of it are already runtime no-ops — writing them
          // costs a 20-byte inlined retain and an 8.5-byte release call site
          // and buys nothing. newImmortalTemp, exactly the interned-strLit
          // argument one type over. `null` is a fresh allocation and keeps
          // the ordinary owned-temp path.
          if (e.value.unit === "undefined") {
            return E.newImmortalTemp(e.type, "scr_dyn_undefined()");
          }
          return E.newTemp(e.type, "scr_dyn_new_null()");
        }
        // A VOID operand (a void call or `await` of a promise<void> landing
        // in an 'unknown' slot): there is no value to convert — evaluate for
        // EFFECTS, then produce the undefined dyn value, exactly what JS's
        // void result is. The unionWrap void-payload rule, one kind over.
        if (e.value.type.kind === "void") {
          E.emitExpr(e.value);
          return E.newImmortalTemp(e.type, "scr_dyn_undefined()");
        }
        const v = E.emitExpr(e.value);
        if (v.type.kind === "func") {
          // A closure boxes as the checked-dynamic tree's function kind: retained closure +
          // the per-signature call thunk + the interned signature key. The
          // best-effort name rides along for inspect/error rendering (NULL
          // when the lowering had none), and the creation site's SOURCE
          // TEXT rides along for Function.prototype.toString — `"bound"`
          // where the value is a bound function (whose toString really IS
          // the native form), absent where the lowering could not prove a
          // creation site (the box then refuses rather than guessing).
          const name =
            e.fnName !== undefined && e.fnName !== ""
              ? cStringLiteral(Buffer.from(e.fnName, "utf8"))
              : "NULL";
          // A closure value with no creation-site text takes the text its IR function
          // carries (the attach pass sets it where a text-bearing answer needs it).
          const liftedSrc = e.fnSrc === undefined && e.value.kind === "closure" ? E.fnByName.get(e.value.fnName)?.srcText : undefined;
          const src =
            e.fnSrc === undefined ? (liftedSrc !== undefined ? cStringLiteral(Buffer.from(liftedSrc, "utf8")) : "NULL")
            : e.fnSrc === "bound" ? "SCR_FN_SRC_BOUND"
            : cStringLiteral(Buffer.from(e.fnSrc.text, "utf8"));
          const box = `${E.dynFuncBoxHelper(v.type)}(${v.name}, ${name}, ${src})`;
          return E.newTemp(e.type, e.fnCode !== undefined ? `scr_dyn_fn_code_set(${box}, ${e.fnCode}u)` : box);
        }
        const conv = `${E.toDynHelper(v.type)}(${v.name})`;
        // An ARRAY or RECORD the caller still names: the copy the converter
        // just made cannot alias the source (different representations), so
        // a write through it would be silently dropped where Node writes
        // the original. Mark the copy — the mutating dyn entry points
        // (scr_dyn_key_set and the array mutators) then refuse LOUDLY,
        // naming the boundary, instead of accepting a write nobody will
        // ever read. Read-only uses are untouched.
        //
        // ...and the copy REMEMBERS the object it was made from, so the
        // recovery on the way back out (dynCheckHelper's array and record
        // builders) can hand that object back instead of building a second
        // one. That is what makes `back === original` true, a write in
        // either direction visible to the other, and a write made through
        // the original since the crossing present in the recovered value —
        // the four answers a boxed class instance, a Uint8Array, a Map and
        // a closure already give, because each of those recovers as the
        // pointer it boxed. `v.name` is a plain C temp, so naming it twice
        // re-evaluates nothing.
        if (e.noOrigin !== true && (dynCopyIsObservable(e.value) || dynCopyHasLiveView(e.value))) {
          const { retain, release } = vAdapters(v.type);
          const tk = cStringLiteral(Buffer.from(typeKey(v.type), "utf8"));
          // A typed ARRAY read straight from a local: `v` is the retained operand temp, which only the converter and the mark
          // ever read. Release it right after the crossing instead of carrying it (spilled, across a park) to the end of the
          // statement: the mark takes its own reference, so a program that keeps nothing else pointing at the array can then
          // free it as soon as its local dies. When the lowering proved the local dead after this call (srcDead) the runtime
          // also skips the mark when the temp and the local are the array's only references (scr_dyn_origin_mark_own).
          const fromLocalArray = e.value.kind === "varRef" && v.type.kind === "array" && e.value.nullTest !== true;
          const res = E.newTemp(e.type, originMarkC(E, v.type, conv, v.name, tk, retain, release, fromLocalArray && e.srcDead === true));
          if (fromLocalArray) E.line(`scr_arr_release(${v.name}); ${v.name} = NULL;`);
          if (fromLocalArray && e.srcDead === true && e.value.kind === "varRef") {
            const lcl = E.currentLocals.get(e.value.localId);
            if (lcl !== undefined && lcl.boxed !== true) E.line(`#ifdef SCR_RC_AUDIT\n  scr_ownxfer_poison(&${mangleLocal(e.value.localId)});\n#endif`);
          }
          return res;
        }
        return E.newTemp(e.type, conv);
      }
      case "dynFromJsval": {
        // Island value → dyn: the by-reference wrap (scr_dyn_from_jsval
        // retains the cell in; engine scalars normalize to native dyn
        // kinds at wrap time). Operand borrowed, result +1, never throws.
        const v = E.emitExpr(e.value);
        // fnBox: an engine FUNCTION that a static function type reads (a
        // Function-constructor result): the typed-callable SCR_DYN_FUNC box.
        return E.newTemp(e.type, `${e.fnBox ? "scr_jsval_fn_box" : "scr_dyn_from_jsval"}(${v.name})`);
      }
      case "dynCall": {
        // Calling a dyn value: args are already dyn (the lowering boxed or
        // converted them); everything is BORROWED by scr_dyn_call — the
        // boxed thunk builds its own typed copies — so the temps release
        // with the frame as usual. The callee's source spelling rides
        // along for Node's "<name> is not a function" TypeError.
        const callee = emitBorrowedLocal(E, e.callee, e.args);
        const what = cStringLiteral(Buffer.from(e.calleeName, "utf8"));
        if (e.spreads !== undefined && e.spreads.length > 0) {
          // The RUNTIME-ARITY form (`f(...args)`): one fresh dyn array
          // collects the arguments left-to-right — plain args move in
          // (push takes ownership), spread args FLATTEN (push_spread
          // retains elements in and throws V8's spread-call TypeError for
          // non-iterable dyn kinds, checked per spread — JS's
          // ArgumentListEvaluation order) — then apply calls through the
          // array's elements (borrowed, exactly scr_dyn_call).
          const spreadAt = new Map(e.spreads.map((s) => [s.arg, s.what]));
          const pack = E.newTemp(DYN, "scr_dyn_new_arr()");
          e.args.forEach((a, i) => {
            const v = E.emitExpr(a);
            const spreadWhat = spreadAt.get(i);
            if (spreadWhat !== undefined) {
              const w = cStringLiteral(Buffer.from(spreadWhat, "utf8"));
              E.line(`scr_dyn_arr_push_spread(${pack.name}, ${v.name}, ${w});`);
              E.emitPendingCheck();
            } else {
              E.moveTemp(v);
              E.line(`scr_dyn_arr_push(${pack.name}, ${v.name});`);
            }
          });
          return E.fallibleTemp(e.type, `scr_dyn_apply(${callee.name}, ${pack.name}, ${what})`);
        }
        const args = e.args.map((a, i) => emitBorrowedLocal(E, a, e.args.slice(i + 1)));
        let argsExpr = "NULL";
        if (args.length > 0) {
          const arr = `sc_t${E.tempCounter++}`;
          E.line(`ScrDyn *${arr}[${args.length}] = { ${args.map((a) => a.name).join(", ")} };`);
          argsExpr = arr;
        }
        return E.fallibleTemp(
          e.type,
          `scr_dyn_call(${callee.name}, ${argsExpr}, ${args.length}, ${what})`,
        );
      }
      case "dynInvoke": {
        // Prototype-method dispatch on a dyn receiver: everything is
        // BORROWED by scr_dyn_invoke (temps release with the frame); the
        // result is owned and may ride a pending exception.
        const recv = emitBorrowedLocal(E, e.recv, [...(e.methodKey !== undefined ? [e.methodKey] : []), ...e.args]);
        // The ELEMENT spelling evaluates its key between the receiver and
        // the arguments, which is JS's order for `o[k](a)`.
        const keyv = e.methodKey === undefined ? null : E.emitExpr(e.methodKey);
        const method = cStringLiteral(Buffer.from(e.method, "utf8"));
        // JS reads the member BEFORE it evaluates the arguments: a nullish
        // receiver throws here, so no argument runs (the guard reads nothing
        // on a receiver that is not nullish).
        if (e.args.length > 0) {
          if (keyv !== null) E.line(`scr_dyn_invoke_guard_key(${recv.name}, ${keyv.name});`);
          else E.line(`scr_dyn_invoke_guard(${recv.name}, ${method});`);
          E.emitPendingCheck();
        }
        const args = e.args.map((a, i) => emitBorrowedLocal(E, a, e.args.slice(i + 1)));
        let argsExpr = "NULL";
        if (args.length > 0) {
          const arr = `sc_t${E.tempCounter++}`;
          E.line(`ScrDyn *${arr}[${args.length}] = { ${args.map((a) => a.name).join(", ")} };`);
          argsExpr = arr;
        }
        const what = cStringLiteral(Buffer.from(e.calleeName, "utf8"));
        const walk = directForEach(e, E.fnByName);
        if (walk !== null) return E.fallibleTemp(e.type, `${feDirectHelper(E, walk, args.length)}(${recv.name}, ${argsExpr}, ${what})`);
        if (keyv !== null) {
          return E.fallibleTemp(
            e.type,
            `scr_dyn_invoke_key(${recv.name}, ${keyv.name}, ${argsExpr}, ${args.length}, ${what})`,
          );
        }
        return E.fallibleTemp(
          e.type,
          `${BUFFER_NUM_ACCESSOR_METHODS.has(e.method) ? "scr_dyn_invoke_bufnum" : "scr_dyn_invoke"}(${recv.name}, ${method}, ${argsExpr}, ${args.length}, ${what})`,
        );
      }
      case "dynArrLit": {
        // A dyn array built element-by-element: ownership of each dyn
        // element MOVES into the array (scr_dyn_arr_push's contract).
        // A SPREAD element flattens instead (both walks RETAIN what they
        // copy in, so its temp keeps its own reference and releases with
        // the frame) and can throw V8's spread TypeError, so the pending
        // check runs after each one — JS's ArgumentListEvaluation order.
        // A null `what` is the iterator-protocol variant (the spread is
        // not the sole trailing one), whose texts describe the value.
        const spreadAt = new Map((e.spreads ?? []).map((s) => [s.at, s.what]));
        const arr = E.newTemp(e.type, "scr_dyn_new_arr()");
        e.elems.forEach((el, i) => {
          const v = E.emitExpr(el);
          if (spreadAt.has(i)) {
            const what = spreadAt.get(i)!;
            E.line(
              what === null
                ? `scr_dyn_pack_push_spread_iter(${arr.name}, ${v.name});`
                : `scr_dyn_arr_push_spread(${arr.name}, ${v.name}, ${cStringLiteral(Buffer.from(what, "utf8"))});`,
            );
            E.emitPendingCheck();
            return;
          }
          E.moveTemp(v);
          // An elision is a HOLE: the slot takes the absent node (the placeholder undefined is dropped).
          if (e.holes !== undefined && e.holes.includes(i)) E.line(`scr_dyn_arr_push_slot(${arr.name}, scr_dyn_retain(scr_dyn_absent()));`);
          else E.line(`scr_dyn_arr_push(${arr.name}, ${v.name});`);
        });
        return arr;
      }
      case "dynMapNew": {
        // `new Map()` / `new Set()` in untyped JS: a dyn-flavored map box
        // (scr_dyn_new_dynmap). The seed, when present, is drained once at
        // construction; a bad entry throws, so the temp is fallible.
        const flavor = { map: 0, set: 1, weakmap: 2, weakset: 3 }[e.flavor];
        const seed = e.seed !== undefined ? E.emitExpr(e.seed).name : "NULL";
        return E.fallibleTemp(e.type, `scr_dyn_new_dynmap(${flavor}, ${seed})`);
      }
      case "dynArrNew": {
        // `new Array(n)` in the checked-dynamic tier. An f64 operand is
        // the LENGTH (ArrayCreate); a dyn operand is the undecided
        // one-argument form, whose length-or-element question is about the
        // runtime value. Both throw the RangeError for a bad length, so
        // both take the fallible temp.
        const a = E.emitExpr(e.arg);
        const call =
          e.arg.type.kind === "f64"
            ? `scr_dyn_new_arr_len(${a.name})`
            : `scr_dyn_new_arr_ctor1(${a.name})`;
        return E.fallibleTemp(e.type, call);
      }
      case "dynObjLit": {
        // A dyn object built member-by-member: key then value, source
        // order (JS's literal evaluation). scr_dyn_key_set BORROWS all
        // three (the member retains the value in), so key/value temps
        // release with the frame as usual; the receiver is a fresh OBJ,
        // so the non-object throw paths are unreachable here.
        const obj = E.newTemp(e.type, "scr_dyn_new_obj()");
        // The member count is known, so the table is sized once (one member is already exact).
        if ((e.fields?.length ?? 0) >= 2) E.line(`scr_dyn_obj_reserve(${obj.name}, ${e.fields!.length});`);
        const fixed = constantLiteralKeys(e.fields ?? []);
        // Distinct constant keys on a fresh object are appended without a search; a repeated one keeps the store that overwrites.
        const put = fixed !== null && distinctKeys(fixed) ? "scr_dyn_obj_add_lit" : "scr_dyn_obj_set_lit";
        for (const [i, f] of (e.fields ?? []).entries()) {
          if (fixed === null) {
            const k = E.emitExpr(f.key);
            const v = E.emitExpr(f.value);
            E.line(`scr_dyn_key_set(${obj.name}, ${k.name}, ${v.name});`);
          } else {
            const bytes = Buffer.from(fixed[i]!, "utf8");
            const v = E.emitExpr(f.value);
            E.line(`${put}(${obj.name}, ${cStringLiteral(bytes)}, ${bytes.length}, scr_dyn_retain(${v.name}));`);
          }
        }
        // The namespace builders' snapshot: mutating it would write where
        // nothing can observe the write, which is the one answer the
        // static_copy stance ranks below a refusal.
        if (e.staticCopy) E.line(`scr_dyn_mark_module_ns(${obj.name});`);
        return obj;
      }
      case "unionWrap": {
        // Construct a fresh immutable tagged box. Ownership of a refcounted
        // payload MOVES into the union (which stores the arm's _v RC entry
        // points so a generic release can free it); scalars ride the slot.
        // Unit arms (undefined/null) carry NO payload: every wrap yields
        // THE interned immortal instance for this (union, tag) — no
        // allocation, and the frame's release is a no-op (rc == SIZE_MAX,
        // which the RC entry points and the cycle collector both skip).
        const arm = e.value.type;
        if (isUnitType(arm)) {
          // The interned instance IS immortal (emitted `.rc = SIZE_MAX`), as
          // the comment above already says — so the frame release the
          // emitter used to write for it was a call site that could never
          // do anything. newImmortalTemp leaves it out and keeps the temp
          // in its frame for moveTemp and the rest of the discipline.
          return E.newImmortalTemp(e.type, E.unitInstanceRef(e.unionId, e.tag));
        }
        // A VOID payload (a void call wrapping into an undefined arm):
        // evaluate for effects, produce the interned unit instance.
        if (arm.kind === "void") {
          E.emitExpr(e.value);
          return E.newImmortalTemp(e.type, E.unitInstanceRef(e.unionId, e.tag));
        }
        const v = E.emitExpr(e.value);
        // f64 and bool are the only unboxed scalar payloads; every other
        // arm (past the unit/void cases above) is a heap pointer stored by
        // REFERENCE — this mirrors unionNarrow, which peeks-and-retains any
        // non-scalar arm through the generic ref path. Gating on the
        // isRefCounted LIST left the refcounted-but-unlisted families
        // (bigint's ScrBigInt*, keyobj's ScrKeyObject*) falling through to
        // the throw; vAdapters is the single RC-adapter registry that
        // answers for all of them.
        // STEP 2a: a flagged number[] read (or an element read of a typed array, which answers the marker for an index naming no element) wrapped into a union: the marker is
        // Node's undefined, so the union takes its undefined arm, not the number arm.
        if (arm.kind === "f64" && ((e.value.kind === "arrayGet" && e.value.holeOnMiss) || (e.value.kind === "bytesIntrinsic" && e.value.method === "get"))) {
          const undefTag = E.undefinedArmTag({ kind: "union", unionId: e.unionId } as IrType);
          if (undefTag >= 0) {
            return E.newTemp(
              e.type,
              `(scr_num_is_undef(${v.name}) ? (${cType(e.type).trim()})${E.unitInstanceRef(e.unionId, undefTag)} : ${uc.newF64(e.unionId, e.tag, v.name)})`,
            );
          }
        }
        if (arm.kind === "f64") return E.newTemp(e.type, `${uc.newF64(e.unionId, e.tag, v.name)}`);
        if (arm.kind === "bool") return E.newTemp(e.type, `${uc.newBool(e.unionId, e.tag, v.name)}`);
        E.moveTemp(v);
        const rc = vAdapters(arm);
        return E.newTemp(
          e.type,
          `${uc.newRef(e.unionId, e.tag, v.name, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm))}`,
        );
      }
      case "unionNarrow": {
        // Tag-UNCHECKED payload extraction: the frontend emits this only
        // where tsc's control-flow narrowing proved the tag (the unionNarrow node, ir/nodes.ts; ir/validate.ts is the backstop).
        // Ref payloads come out +1 via the arm's CONCRETE retain (statically
        // known here — no need for the stored fn ptr); the union temp itself
        // releases with this statement's frame as usual.
        const u = E.emitExpr(e.value);
        const arm = e.type;
        if (isUnitType(arm)) throw new Error(`emitter bug: unionNarrow to unit arm ${arm.kind}`);
        // The census note (SCRIPTC_EMIT_ARM_NOTES=1); "" by default.
        const NOTE = ARM_NOTES
          ? ` /*ARMS=${E.unionsById.get(e.unionId)?.arms.length ?? -1},TAG=${e.tag}*/`
          : "";
        if (arm.kind === "f64") return E.newTemp(arm, `${uc.getF64(u, u.name)}${NOTE}`);
        if (arm.kind === "bool") return E.newTemp(arm, `${uc.getBool(u, u.name)}${NOTE}`);
        const payload = `(${cType(arm).trim()})${uc.peek(u, u.name)}`;
        return E.newTemp(arm, retainCallC(arm, payload) + NOTE);
      }
      case "unionDisc": {
        // Shared-field read `r.kind` / `spec.config`: switch on the runtime
        // tag and read the (same-typed) field from the concretely-cast
        // payload. Ref-counted results come out retained (+1), owned by
        // this frame.
        const u = E.emitExpr(e.value);
        const def = E.unionsById.get(e.unionId);
        if (!def) throw new Error(`emitter bug: unionDisc of unknown union ${e.unionId}`);
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        E.line(`switch (${uc.tag(u, u.name)}) {`);
        E.indent++;
        def.arms.forEach((arm, i) => {
          if (arm.kind !== "record" && arm.kind !== "object") {
            throw new Error(`emitter bug: unionDisc arm of kind ${arm.kind}`);
          }
          // cType names the arm's struct (incl. the runtime ScrError for
          // builtin error arms, whose members are unmangled).
          const member =
            arm.kind === "object" && RUNTIME_ERROR_CLASSES.has(arm.className)
              ? e.field
              : mangleField(e.field);
          const read = `((${cType(arm).trim()})${uc.peek(u, u.name)})->${member}`;
          const value = isRefCounted(e.type) ? retainCallC(e.type, read) : read;
          E.line(`case ${i}: ${name} = ${value}; break;`);
        });
        E.line(`default: ${E.badTagAbortC()};`);
        E.indent--;
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        return { name, type: e.type };
      }
      case "unionKeyGet": {
        // The unionDisc generalization: switch on the runtime tag; each arm
        // answers at the JOIN type — a declared field reads its slot
        // (wrapping an arm-typed answer into the join), an index-signature
        // arm goes through the shared keyed-read helper (owned result,
        // missing-key policy included), and a unit arm answers the interned
        // undefined arm (the optional-chain tail's short-circuit value).
        // Converted 2026-10-19: the SAME keyed-read-miss throw recordKeyGet
        // picked up applies here too, through the identical shared helper —
        // `sawThrowingArm` below is set when any case actually reaches one,
        // and the switch gets exactly one pending check after it when it
        // does (the whole switch is one statement; checking per-case would
        // duplicate it into every arm for no benefit).
        const u = E.emitExpr(e.value);
        const k = E.emitExpr(e.key);
        const def = E.unionsById.get(e.unionId);
        if (!def) throw new Error(`emitter bug: unionKeyGet of unknown union ${e.unionId}`);
        const resultDef = e.type.kind === "union" ? E.unionsById.get(e.type.unionId) : undefined;
        let sawThrowingArm = false;
        const literal = e.key.kind === "strLit" ? e.key.value : null;
        const name = `sc_t${E.tempCounter++}`;
        E.line(`${cDecl(e.type, name)};`);
        E.line(`switch (${uc.tag(u, u.name)}) {`);
        E.indent++;
        def.arms.forEach((arm, i) => {
          if (isUnitType(arm)) {
            const tag = resultDef?.arms.findIndex((a) => a.kind === "undefinedT") ?? -1;
            if (tag < 0 || e.type.kind !== "union") {
              throw new Error("emitter bug: unionKeyGet unit arm without an undefined result arm");
            }
            E.line(`case ${i}: ${name} = ${E.unitInstanceRef(e.type.unionId, tag)}; break;`);
            return;
          }
          if (arm.kind === "array") {
            // A NUMBER-keyed element read (the chain-tail `u?.split(":")[0]`
            // form): the runtime getter answers owned (+1 for ref
            // elements); invalid indices trap (divergence 4). The result
            // wraps into the join when unit arms widened it.
            const read = `scr_arr_get_${elemAccess(arm.elem)}((${cType(arm).trim()})${uc.peek(u, u.name)}, ${k.name})`;
            if (typeEquals(arm.elem, e.type)) {
              E.line(`case ${i}: ${name} = ${read}; break;`);
              return;
            }
            const tag = resultDef?.arms.findIndex((a) => typeEquals(a, arm.elem)) ?? -1;
            if (tag < 0 || e.type.kind !== "union" || isUnitType(arm.elem)) {
              throw new Error(`emitter bug: unionKeyGet element ${arm.elem.kind} outside the join`);
            }
            const wrapped =
              arm.elem.kind === "f64"
                ? `${uc.newF64(e.type.unionId, tag, read)}`
                : arm.elem.kind === "bool"
                  ? `${uc.newBool(e.type.unionId, tag, read)}`
                  : (() => {
                      const rc = vAdapters(arm.elem);
                      // The element read is already owned (+1) — ownership
                      // MOVES into the union box, no extra retain.
                      return `${uc.newRef(e.type.unionId, tag, read, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(arm.elem))}`;
                    })();
            E.line(`case ${i}: ${name} = ${wrapped}; break;`);
            return;
          }
          if (arm.kind !== "record") throw new Error(`emitter bug: unionKeyGet arm of kind ${arm.kind}`);
          const shape = E.recordsById.get(arm.shapeId);
          if (!shape) throw new Error(`emitter bug: unionKeyGet arm of unknown shape ${arm.shapeId}`);
          const declared = literal !== null ? shape.fields.find((f) => f.name === literal) : undefined;
          if (declared) {
            const ft = declared.type;
            const read = `((${cType(arm).trim()})${uc.peek(u, u.name)})->${mangleField(declared.name)}`;
            if (typeEquals(ft, e.type)) {
              E.line(`case ${i}: ${name} = ${isRefCounted(ft) ? retainCallC(ft, read) : read}; break;`);
              return;
            }
            const tag = resultDef?.arms.findIndex((a) => typeEquals(a, ft)) ?? -1;
            if (tag < 0 || e.type.kind !== "union" || isUnitType(ft)) {
              throw new Error(`emitter bug: unionKeyGet arm answer ${ft.kind} outside the join`);
            }
            const wrapped =
              ft.kind === "f64"
                ? `${uc.newF64(e.type, tag, read)}`
                : ft.kind === "bool"
                  ? `${uc.newBool(e.type, tag, read)}`
                  : (() => {
                      const rc = vAdapters(ft);
                      return `${uc.newRef(e.type, tag, retainCallC(ft, read), `&${rc.retain}`, `&${rc.release}`, E.traceArgC(ft))}`;
                    })();
            E.line(`case ${i}: ${name} = ${wrapped}; break;`);
            return;
          }
          // Index-signature arm (or declared-only shape under a runtime
          // key): the per-(shape, join type) keyed-read helper — a literal
          // key naming no declared field touches only the overflow map.
          const helper = E.recordKeyGetHelper(arm.shapeId, e.type, literal !== null && !!shape.indexValue);
          if (E.recordKeyGetAborts.has(helper)) sawThrowingArm = true;
          // SCRIPTC_RKG_COUNT: the union-arm call site, in the same ordinal
          // space as the direct one.  Empty text with the dial off.
          const rkHit = E.rkHitC(helper, arm.shapeId, typeKey(e.type));
          E.line(`case ${i}: ${rkHit}${name} = ${helper}((${cType(arm).trim()})${uc.peek(u, u.name)}, ${k.name}${E.rkSiteArgC(helper, e.loc)}); break;`);
        });
        E.line(`default: ${E.badTagAbortC()};`);
        E.indent--;
        E.line(`}`);
        E.registerTemp({ name, type: e.type });
        if (sawThrowingArm) E.emitPendingCheck();
        return { name, type: e.type };
      }
      case "unionIsTag": {
        // A pure tag compare — the box is borrowed, no payload is touched.
        const u = emitBorrowedLocal(E, e.value, []);
        return E.newTemp(e.type, `${uc.tag(u, u.name)} ${e.negated ? "!=" : "=="} ${e.tag}`);
      }
      case "dynKeyGet": {
        // Keyed read on the checked-dynamic tree through the one interned helper — the
        // non-optional form throws JS's TypeError on an undefined/null
        // receiver, and HANDLE receivers can throw the loud unmodeled-
        // property ladder on EITHER form, so both ride a fallible temp;
        // the result is owned (+1).
        // A NUMBER index that is not a literal (a literal keeps the one constant key) (`d[i]`, the key lowered as String(i)) reads through scr_dyn_idx_get: an array answers an in-range integer from its slots
        // and any other receiver gets the canonical string key and the general read, so no program pays an allocation per array element read.
        if (e.key.kind === "toString" && e.key.operand.type.kind === "f64" && e.key.operand.kind !== "numLit") {
          const di = emitBorrowedLocal(E, e.value, [e.key.operand]);
          const iv = E.emitExpr(e.key.operand);
          return E.fallibleTemp(e.type, `scr_dyn_idx_get(${di.name}, ${iv.name}, ${e.optional ? "true" : "false"}, ${dynKeyGetHelper(E)})`);
        }
        // `d[key]` with a checked-dynamic key: a number inside it reads the element without formatting a string.
        if (e.key.kind === "toString" && e.key.operand.type.kind === "dyn" && e.key.hint === undefined) {
          const di = emitBorrowedLocal(E, e.value, [e.key.operand]);
          const kv = emitBorrowedLocal(E, e.key.operand, []);
          return E.fallibleTemp(e.type, `scr_dyn_key_idx_get(${di.name}, ${kv.name}, ${e.optional ? "true" : "false"}, ${E.dynToStrHelper()}, ${dynKeyGetHelper(E)})`);
        }
        const d = emitBorrowedLocal(E, e.value, [e.key]);
        const k = emitBorrowedLocal(E, e.key, []);
        // A key that is an emitted string literal (an immortal interned static) takes the literal-key entry; a computed key keeps the general one.
        const helper = dynKeyGetUsesLitTwin(E.mod, e.key) ? dynKeyGetHelper(E, true) : dynKeyGetHelper(E);
        const call = `${helper}(${d.name}, ${k.name}, ${e.optional ? "true" : "false"})`;
        return E.fallibleTemp(e.type, call);
      }
      case "dynHasKey": {
        // `"k" in pkg`: a kind-guarded presence answer, computed against
        // the literal key at compile time — no allocation, borrowed box.
        // An ISLAND-held receiver fences loudly (Node asks the real
        // engine object — `false` would be a silent wrong answer), so
        // the temp rides the fallible path.
        const d = E.emitExpr(e.value);
        const keyBytes = Buffer.from(e.key, "utf8");
        const keyLit = cStringLiteral(keyBytes);
        // `in` is one of the two JS operators that walks the PROTOTYPE
        // CHAIN (`"m" in new F()` is true where Object.hasOwn is false),
        // and it counts ACCESSOR properties too (they ARE properties —
        // only Object.keys skips them, because they are non-enumerable).
        // One runtime call over the same walk the keyed read uses, so
        // presence and the read cannot disagree.
        const objTest = `scr_dyn_obj_key_present(${d.name}, ${keyLit}, ${keyBytes.length})`;
        const arrTest =
          e.key === "length"
            ? "true"
            : /^(0|[1-9][0-9]*)$/.test(e.key) && Number(e.key) <= Number.MAX_SAFE_INTEGER
              ? `scr_dyn_arr_has_index(${d.name}, ${e.key})`
              // any other name: the array's own NAMED properties (an exec
              // result's index/input/groups, an expando)
              : `scr_dyn_arr_has_extra(${d.name}, ${keyLit}, ${keyBytes.length})`;
        // A FUNCTION receiver carries own properties (the closure's
        // property table — assignment and defineProperties both land
        // there), so `in` answers from the same place the keyed READ
        // does. Without this arm the write side would make them
        // disagree: `f.k = 1` then `f.k` answers 1 while `"k" in f`
        // still said false.
        const fnTest = `scr_dyn_fn_has(${d.name}, ${keyLit}, ${keyBytes.length})`;
        // A PROXY answers through its `has` trap (or the target's own answer).
        const proxyTest = `scr_dyn_proxy_has_cstr(${d.name}, ${keyLit}, ${keyBytes.length})`;
        const bytesOwnTest = `scr_dyn_bytes_in(${d.name}, ${keyLit}, ${keyBytes.length})`;
        const stored = `(${d.name}->kind == SCR_DYN_PROXY ? (${proxyTest}) : ${d.name}->kind == SCR_DYN_BYTES ? (${bytesOwnTest}) : ${d.name}->kind == SCR_DYN_OBJ ? (${objTest}) : ${d.name}->kind == SCR_DYN_ARR ? (${arrTest}) : ${d.name}->kind == SCR_DYN_FUNC ? (${fnTest}) : ${d.name}->kind == SCR_DYN_HANDLE ? scr_dyn_handle_has_expando(${d.name}, ${keyLit}, ${keyBytes.length}) : scr_dyn_isl_fence(${d.name}, "'in'"))`;
        // ...and the PROTOTYPE methods that are not stored anywhere:
        // Object.prototype's and every primitive prototype's live as
        // dispatch arms in scr_dyn_invoke.c, so the stored walk above
        // cannot see them. The keyed READ answers them now, and `in`
        // has to report every name the read answers or the close would
        // trade one disagreement for another. Same table, one call.
        const intrinsic = `scr_dyn_has_intrinsic_method(${d.name}, ${keyLit}, ${keyBytes.length})`;
        const test = `(${stored} || ${intrinsic})`;
        return E.fallibleTemp(e.type, e.negated ? `!${test}` : test);
      }
      case "dynScalarEq": {
        // dyn vs scalar strict equality: kind test + payload compare.
        // Operands emit in SOURCE order (JS evaluation order); the dyn
        // side is found by type. Both borrowed, no allocation.
        const l = emitBorrowedPure(E, e.left, [e.right]);
        const member = exportMemberCompare(e);
        if (member !== null) {
          E.inlineStmts++;
          for (const s of member.init) E.emitStmt(s);
          E.inlineStmts--;
          const key = Buffer.from(member.key, "utf8");
          const hit = E.newTemp(e.type, "false");
          E.line("{");
          E.indent++;
          E.line("static uint32_t sc_at;");
          E.line(`int sc_m = scr_dyn_member_num_eq(${l.name}, ${mangleGlobal(member.bag)}, ${cStringLiteral(key)}, ${key.length}, sc_at);`);
          E.line(`if (__builtin_expect(sc_m < 0, 0)) sc_m = scr_dyn_member_strict_eq(${l.name}, ${mangleGlobal(member.bag)}, ${cStringLiteral(key)}, ${key.length}, &sc_at);`);
          E.line(`if (__builtin_expect(sc_m >= 0, 1)) ${hit.name} = sc_m;`);
          E.line("else {");
          E.indent++;
          E.frames.push([]);
          const v = E.emitExpr(member.read);
          const eq = E.fallibleTemp(e.type, `scr_dyn_strict_eq(${l.name}, ${v.name})`);
          E.line(`${hit.name} = ${eq.name};`);
          E.releaseFrame(E.frames.pop()!);
          E.indent--;
          E.line("}");
          E.indent--;
          E.line("}");
          return e.negated ? E.newTemp(e.type, `!${hit.name}`) : hit;
        }
        const r = emitBorrowedPure(E, e.right, []);
        const [d, s, st] = e.left.type.kind === "dyn" ? [l, r, e.right.type] : [r, l, e.left.type];
        // sameValue (Object.is): the number arm is SameValue (NaN equals
        // NaN, +0 differs from -0); every other arm is === already.
        const test =
          st.kind === "dyn"
            ? // dyn vs dyn: whole-dyn strict equality (scalars by value,
              // units by kind, reference kinds by node identity).
              e.sameValue
              ? `scr_dyn_same_value(${l.name}, ${r.name})`
              : `scr_dyn_strict_eq(${l.name}, ${r.name})`
            : st.kind === "string"
            ? `(${d.name}->kind == SCR_DYN_STR && scr_str_eq(${d.name}->v.str, ${s.name}))`
            : st.kind === "f64"
              ? e.sameValue
                ? `(${d.name}->kind == SCR_DYN_NUM && scr_num_same_value(${d.name}->v.num, ${s.name}))`
                : `(${d.name}->kind == SCR_DYN_NUM && ${d.name}->v.num == ${s.name})`
              : `(${d.name}->kind == SCR_DYN_BOOL && ${d.name}->v.b == ${s.name})`;
        // dyn-vs-dyn goes through scr_dyn_strict_eq, which REFUSES two
        // RegExp handles (interned literals make pointer identity a wrong
        // boolean) — so that arm needs the pending check the scalar arms,
        // which cannot throw, do without.
        return st.kind === "dyn"
          ? E.fallibleTemp(e.type, e.negated ? `!${test}` : test)
          : E.newTemp(e.type, e.negated ? `!${test}` : test);
      }
      case "dynTest": {
        // A pure kind compare on the dyn node — borrowed; only the truthy
        // form also reads a scalar payload. ISLAND-held nodes (the jsval
        // kind — engine objects/arrays/functions only, scalars normalize
        // at wrap time) route the tests that depend on the engine's
        // answer through the scr_dyn_isl_* helpers (false on every other
        // kind, so the calls stay unconditional); narrowing never changes
        // representation (SEMANTICS.md).
        const d = emitBorrowedPure(E, e.value, []);
        // `u instanceof C` for a program class C on an unknown value: the
        // boxed instance's OWN preorder position against C's interval (the
        // same test the typed instanceof compiles to); false for every
        // other kind, never throws.
        if (e.test === "class") {
          const meta = E.classMeta.get(e.className!);
          if (!meta) throw new Error(`emitter bug: dynTest of unknown class ${e.className}`);
          E.dynClassDesc(e.className!);
          let t = `scr_dyn_objinst_is(${d.name}, ${meta.pre}, ${meta.post})`;
          if (e.member !== undefined) {
            // The class table must not declare `member` (a user override
            // keeps the call on the dynamic path, which finds it).
            // A class GRAFTED with the emitter API (applyMixin) answers it too (ee_off > 0).
            t = `scr_dyn_objinst_emitter_api(${d.name}, ${meta.pre}, ${meta.post}, ${JSON.stringify(e.member)}, ${e.member.length})`;
          }
          return E.newTemp(e.type, e.negated ? `!(${t})` : t);
        }
        const test =
          e.test === "nullish"
            ? `(${d.name}->kind == SCR_DYN_UNDEF || ${d.name}->kind == SCR_DYN_NULL)`
            : e.test === "object"
              ? // `typeof v === "object"`: the runtime's ONE typeof table
                // (objects, arrays, bytes, handles, class instances,
                // promises, AND null — engine-held values by the engine's
                // own typeof). Spelled inline here for years, which is how
                // a new kind reached `typeof v` and missed this test: the
                // list said "string" for a value scr_dyn_typeof called an
                // object. The LLVM lane calls the same function.
                `scr_dyn_typeof_is_object(${d.name})`
              : e.test === "truthy"
                ? // ToBoolean over the checked-dynamic tree — the runtime's
                  // own scr_dyn_truthy, which is what the LLVM lane has
                  // always called. The inline copy this replaces enumerated
                  // the truthy kinds a second time and had already fallen a
                  // kind behind (a boxed class instance read FALSY here and
                  // true through every other entry point).
                  `scr_dyn_truthy(${d.name})`
                : e.test === "error"
                  ? // `u instanceof Error`: the ONE runtime predicate, which
                    // both backends call so the two keyed lanes cannot
                    // answer differently. Two ways to be an Error — a
                    // [[Prototype]] chain reaching %Error.prototype%, which
                    // caughtToDyn's encoding and a custom error type built
                    // by Object.create(Error.prototype, …) BOTH are, and a
                    // real engine Error held by reference. Never throws.
                    `scr_dyn_instanceof_error(${d.name})`
                  : e.test === "array"
                    ? // Array.isArray: the checked-dynamic tree's array kind, or the engine's
                      // own answer for an engine-held value.
                      `(${d.name}->kind == SCR_DYN_ARR || scr_dyn_isl_is_array(${d.name}))`
                    : e.test === "function"
                      ? `(${d.name}->kind == SCR_DYN_FUNC || scr_dyn_isl_typeof_is(${d.name}, "function"))`
                      : // `bytes` and `arraybuffer` are two kind compares
                        // BECAUSE they are two kinds — DYN_BYTES_KINDS
                        // boxes bytes<u8> as SCR_DYN_BYTES and bytes<buf>
                        // as SCR_DYN_ARRBUF so that neither can answer the
                        // other's `instanceof`. That soundness argument is
                        // the emitter's (dynMatch says it at length), and
                        // it holds only while every PRODUCER of a dyn
                        // ArrayBuffer builds the ARRBUF kind.
                        e.test === "u8array"
                          ? // `instanceof Uint8Array`: the kind compare is
                            // not enough on its own -- a boxed DataView
                            // rides SCR_DYN_BYTES too. One runtime
                            // predicate, shared with the LLVM lane.
                            `scr_dyn_is_u8array(${d.name})`
                          : e.test === "typedarray"
                            ? // `instanceof Int8Array | ... | DataView`: the runtime predicate, shared with the LLVM lane.
                              `scr_dyn_is_typed(${d.name}, ${e.className === "dataview" ? "SCR_ISL_BIN_DATAVIEW" : `SCR_BYTES_${e.className!.toUpperCase()}`})`
                          : e.test === "view" && moduleUsesEngineFn(E.mod)
                            ? // `ArrayBuffer.isView(u)`: the bytes kind, or a typed array / DataView the engine holds.
                              `(${d.name}->kind == SCR_DYN_BYTES || scr_dyn_isl_is_view(${d.name}))`
                            : e.test === "arraybuffer" && moduleUsesEngineFn(E.mod)
                              ? // `u instanceof ArrayBuffer`: the ARRBUF kind, or an ArrayBuffer the engine holds.
                                `(${d.name}->kind == SCR_DYN_ARRBUF || scr_dyn_isl_is_arraybuffer(${d.name}))`
                          : e.test === "map" || e.test === "set" || e.test === "date" || e.test === "regex"
                            ? // `instanceof Map` / `instanceof Set` on an
                              // unknown value: SCR_DYN_MAP is shared by
                              // both, so the kind compare alone cannot
                              // tell them apart -- one runtime predicate
                              // per word, shared with the LLVM lane.
                              `scr_dyn_is_${e.test}(${d.name})`
                            : `${d.name}->kind == ${
                              { string: "SCR_DYN_STR", number: "SCR_DYN_NUM", boolean: "SCR_DYN_BOOL", undefined: "SCR_DYN_UNDEF", null: "SCR_DYN_NULL", bytes: "SCR_DYN_BYTES", view: "SCR_DYN_BYTES", arraybuffer: "SCR_DYN_ARRBUF", bigint: "SCR_DYN_BIG" }[e.test]
                            }`;
        return E.newTemp(e.type, e.negated ? `!(${test})` : test);
      }
      case "unionEq": {
        // Strict equality (or Object.is's SameValue — the f64 arm's
        // compare is the one difference) of the ARM values via the
        // per-union helper (tag compare + per-arm payload compare). Both
        // boxes are borrowed.
        const l = E.emitExpr(e.left);
        const r = E.emitExpr(e.right);
        const call = `${E.unionEqHelper(e.unionId, e.sameValue)}(${l.name}, ${r.name})`;
        return E.newTemp(e.type, e.negated ? `!${call}` : call);
      }
      case "caughtTest": {
        // Kind-tag tests read the snapshot directly; instanceof compares an
        // OBJ payload's vtable preorder against the class's compile-time
        // interval (false for every other payload kind). Box borrowed.
        const c = E.emitExpr(e.value);
        if (e.test === "instanceof") {
          const target = E.classMeta.get(e.className!);
          if (!target) throw new Error(`emitter bug: caughtTest against unknown class ${e.className}`);
          const test = `scr_caught_instanceof(${c.name}, ${target.pre}, ${target.post})`;
          return E.newTemp(e.type, e.negated ? `!${test}` : test);
        }
        const tag = { string: "SCR_EXC_STR", number: "SCR_EXC_F64", boolean: "SCR_EXC_BOOL" }[e.test];
        return E.newTemp(e.type, `${c.name}->kind ${e.negated ? "!=" : "=="} ${tag}`);
      }
      case "caughtCheck": {
        // Checked payload extraction (`e as C`): instanceof match extracts
        // +1, anything else throws the catchable TypeError — the result
        // joins the frame BEFORE the pending check so an unwind releases
        // the NULL dummy harmlessly. Box borrowed.
        const c = E.emitExpr(e.value);
        const target = E.classMeta.get(e.className);
        if (!target) throw new Error(`emitter bug: caughtCheck against unknown class ${e.className}`);
        const display = e.className.startsWith("%") ? e.className.slice(1) : e.className;
        return E.fallibleTemp(
          e.type,
          `(${cType(e.type).trim()})scr_caught_check_obj(${c.name}, ${target.pre}, ${target.post}, ${cStringLiteral(Buffer.from(display, "utf8"))})`,
        );
      }
      case "caughtNarrow": {
        // Checker-trusted extraction (the matching caughtTest was proven by
        // tsc's narrowing): scalars read the snapshot's slots, refcounted
        // payloads come out retained (+1). Box borrowed.
        const c = E.emitExpr(e.value);
        if (e.type.kind === "f64") return E.newTemp(e.type, `${c.name}->f64`);
        if (e.type.kind === "bool") return E.newTemp(e.type, `${c.name}->b`);
        if (e.type.kind === "string") {
          return E.newTemp(e.type, `scr_str_retain((ScrStr *)${c.name}->payload)`);
        }
        if (e.type.kind === "object") {
          return E.newTemp(e.type, `(${cType(e.type).trim()})${c.name}->retain_fn(${c.name}->payload)`);
        }
        throw new Error(`emitter bug: caughtNarrow to ${e.type.kind}`);
      }
      case "caughtToDyn": {
        // The caught snapshot converting to a dyn value (an unknown
        // slot) — the interned runtime-kind dispatch. Box borrowed; the
        // result is a fresh tree (+1). Never throws.
        const c = E.emitExpr(e.value);
        return E.newTemp(e.type, `${E.caughtToDynHelper()}(${c.name})`);
      }
      case "intrinsic": {
        if (e.name === "module.pending") {
          // Whether the dependency has not settled: the module evaluator awaits only then (a settled one continues in this turn).
          const p = E.emitExpr(e.args[0]!);
          return E.newTemp(e.type, `scr_promise_is_pending(${p.name})`);
        }
        if (e.name === "module.await") {
          // The module evaluator's dependency wait: park only while the
          // promise is pending. A settled dependency continues in this
          // turn (no JavaScript-await hop); a rejection rethrows.
          const p = E.emitExpr(e.args[0]!);
          E.line(`scr_module_await(${p.name});${E.srcComment(e.loc)}`);
          E.emitPendingCheck();
          return { name: "", type: e.type };
        }
        if (e.name === "promise.all") {
          // The runtime countdown combinator: a pre-sized values array
          // (filled per INPUT index by the per-kind store helper as
          // entries fulfill) plus one subscription per entry — settled
          // entries settle inline, the first rejection wins, later
          // rejections count as handled. A void inner type passes no
          // values array and the result fulfills void.
          if (e.type.kind !== "promise") throw new Error("emitter bug: promise.all type");
          const entries = e.args[0]!;
          if (entries.type.kind !== "array" || entries.type.elem.kind !== "promise") {
            throw new Error("emitter bug: promise.all argument");
          }
          const ps = E.emitExpr(entries);
          if (e.type.inner.kind === "void") {
            return E.newTemp(e.type, `scr_promise_all(${ps.name}, NULL, NULL)`);
          }
          if (e.type.inner.kind !== "array") throw new Error("emitter bug: promise.all result");
          const elem = e.type.inner.elem;
          const store =
            elem.kind === "f64"
              ? "scr_promise_all_store_f64"
              : elem.kind === "bool"
                ? "scr_promise_all_store_bool"
                : elem.kind === "string"
                  ? "scr_promise_all_store_str"
                  : elem.kind === "dyn"
                    ? "scr_promise_all_store_dyn"
                    : "scr_promise_all_store_typed";
          // Entry array and values array both stay frame-owned; the
          // combinator BORROWS them and retains what it keeps (the race
          // convention).
          const vals = E.newTemp(e.type.inner, E.arrNewC(elem, `(size_t)scr_arr_len(${ps.name})`));
          return E.newTemp(e.type, `scr_promise_all(${ps.name}, ${vals.name}, &${store})`);
        }
        if (e.name === "promise.reject") {
          // A fresh promise rejected through the exception cell: the
          // %Error-rooted reason moves in as the cell's OBJ payload
          // (exactly the thrown-Error representation — catch instanceof
          // and the uncaught printer see a thrown Error), and
          // reject_pending moves the cell into the promise, wakes
          // nothing (no waiters can exist yet), and enters the unhandled
          // ledger until an await/then observes it. The cell is consumed
          // immediately, so no pending check runs in between.
          if (e.type.kind !== "promise") throw new Error("emitter bug: promise.reject type");
          const reason = E.emitExpr(e.args[0]!);
          const t = e.args[0]!.type;
          if (t.kind !== "object" && t.kind !== "dyn") {
            throw new Error("emitter bug: promise.reject reason");
          }
          const p = E.newTemp(e.type, `scr_promise_new()`);
          E.moveTemp(reason); // the cell takes ownership
          const rc = vAdapters(t);
          if (t.kind === "dyn") {
            // The thrown-dyn representation (REF + dyn adapters): catch
            // bindings and the unhandled dispatch see the dyn value
            // itself — identity preserved.
            E.line(
              `scr_throw_ref(${reason.name}, &${rc.retain}, &${rc.release}, NULL);${E.srcComment(e.loc)}`,
            );
          } else {
            E.line(
              `scr_throw_obj(${reason.name}, &${rc.retain}, &${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`,
            );
          }
          E.line(`scr_promise_reject_pending(${p.name});`);
          return p;
        }
        if (e.name === "promise.resolve") {
          // A fresh promise fulfilled immediately: void/f64/bool by
          // value, strings and refs MOVE in (fulfill takes the +1 — the
          // moveTemp keeps the frame from double-releasing), matching the
          // async-return trampoline's fulfill exactly. No waiters exist
          // yet, so the wake is a no-op.
          if (e.type.kind !== "promise") throw new Error("emitter bug: promise.resolve type");
          const p = E.newTemp(e.type, `scr_promise_new()`);
          if (e.args.length === 0) {
            E.line(`scr_promise_fulfill_void(${p.name});${E.srcComment(e.loc)}`);
            return p;
          }
          const v = E.emitExpr(e.args[0]!);
          const t = e.args[0]!.type;
          switch (t.kind) {
            case "f64":
              E.line(`scr_promise_fulfill_f64(${p.name}, ${v.name});${E.srcComment(e.loc)}`);
              break;
            case "bool":
              E.line(`scr_promise_fulfill_bool(${p.name}, ${v.name});${E.srcComment(e.loc)}`);
              break;
            case "string":
              E.moveTemp(v);
              E.line(`scr_promise_fulfill_str(${p.name}, ${v.name});${E.srcComment(e.loc)}`);
              break;
            default: {
              const rc = vAdapters(t);
              E.moveTemp(v);
              E.line(
                `scr_promise_fulfill_ref(${p.name}, ${v.name}, ${rc.retain}, ${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`,
              );
            }
          }
          return p;
        }
        if (e.name === "promise.settled") {
          // The scr_fsp_* shape, one statement wider: the value was
          // produced by a libCall that leaves failures in the PENDING
          // EXCEPTION CELL (deliberately outside MAY_THROW_LIB_FNS, so no
          // pending check ran and nothing unwound), and
          // scr_promise_settled_* is what converts that cell into the
          // rejection. Building the value in between is safe because the
          // only work there is allocation, and settled_ref RELEASES the
          // value it was handed when it rejects.
          if (e.type.kind !== "promise") throw new Error("emitter bug: promise.settled type");
          const v = E.emitExpr(e.args[0]!);
          const t = e.args[0]!.type;
          switch (t.kind) {
            case "void":
              return E.newTemp(e.type, `scr_promise_settled_void()`);
            case "f64":
              return E.newTemp(e.type, `scr_promise_settled_f64(${v.name})`);
            case "bool":
              return E.newTemp(e.type, `scr_promise_settled_bool(${v.name})`);
            case "string":
              E.moveTemp(v);
              return E.newTemp(e.type, `scr_promise_settled_str(${v.name})`);
            default: {
              const rc = vAdapters(t);
              E.moveTemp(v);
              return E.newTemp(
                e.type,
                `scr_promise_settled_ref(${v.name}, ${rc.retain}, ${rc.release}, ${E.traceArgC(t)})`,
              );
            }
          }
        }
        if (e.name === "promise.race") {
          // A fresh result promise + one race_add per entry: settled
          // entries settle it immediately (first add wins), pending ones
          // park a callback waiter. The interned adapter converts each
          // entry's payload to the result's inner type; entry temps stay
          // frame-owned (race_add retains what it keeps).
          if (e.type.kind !== "promise") throw new Error("emitter bug: promise.race type");
          const result = E.newTemp(e.type, `scr_promise_new()`);
          for (const entry of e.args) {
            if (entry.type.kind !== "promise") throw new Error("emitter bug: promise.race entry");
            const p = E.emitExpr(entry);
            const adapter = E.raceAdapterFor(entry.type.inner, e.type.inner);
            E.line(`scr_promise_react(${result.name}, ${p.name}, &${adapter});${E.srcComment(e.loc)}`);
          }
          return result;
        }
        // console.log and its stderr twin console.error share the ScrLogArg
        // packing; only the runtime entry point (stream) differs.
        const args = e.args.map((a) => E.emitExpr(a));
        const arr = `sc_t${E.tempCounter++}`;
        E.line(`ScrLogArg ${arr}[${Math.max(args.length, 1)}];`);
        args.forEach((a, i) => {
          switch (a.type.kind) {
            case "f64":
              E.line(`${arr}[${i}].tag = SCR_ARG_F64; ${arr}[${i}].v.f = ${a.name};`);
              break;
            case "string":
              E.line(`${arr}[${i}].tag = SCR_ARG_STR; ${arr}[${i}].v.s = ${a.name};`);
              break;
            case "bool":
              E.line(`${arr}[${i}].tag = SCR_ARG_BOOL; ${arr}[${i}].v.b = ${a.name};`);
              break;
            default:
              throw new Error(`${e.name} arg of type ${a.type.kind}`);
          }
        });
        const consoleFn = e.name === "console.error" ? "scr_console_error" : "scr_console_log";
        E.line(`${consoleFn}(${args.length}, ${arr});${E.srcComment(e.loc)}`);
        return { name: "", type: e.type };
      }
      case "libCall": {
        // Standard-library call. Args are BORROWED (owned temps of the
        // current frame, released at statement end); refcounted results come
        // back +1 (process.argv: +1 on the runtime's ONE interned array —
        // JS identity — everything else fresh). Throwing members (the
        // may-throw seed set) get the standard pending check, emitted after
        // a result temp joins its frame so an unwind releases it.
        // dyn.invokePack (a spread call on a dyn callee): JS reads the
        // member before it evaluates the argument pack, so the nullish
        // guard runs between the receiver and the pack (see the dynInvoke
        // arm). The method string is a literal: emitting it early is free.
        const fused = dynFuse(e.fn, e.args);
        if (fused !== null) {
          const ops = fused.operands.map((a, i) => (a.type.kind === "dyn" ? emitBorrowedLocal(E, a, fused.operands.slice(i + 1)) : E.emitExpr(a)).name);
          if (fused.lengthRead) ops.push(dynKeyGetHelper(E));
          return E.fallibleTemp(e.type, `${fused.sym}(${ops.join(", ")})`);
        }
        const args: Temp[] = [];
        if (e.fn === "dyn.invokePack") {
          args[0] = E.emitExpr(e.args[0]!);
          args[2] = E.emitExpr(e.args[2]!);
          E.line(`scr_dyn_invoke_guard_key(${args[0].name}, ${args[2].name});`);
          E.emitPendingCheck();
          args[1] = E.emitExpr(e.args[1]!);
          args[3] = E.emitExpr(e.args[3]!);
        } else if (e.fn === "sym.isSym" && borrowedDynLocal(E, e.args[0]!)) {
          // The kind test only looks: a plain local is read where it lives, with no retain / release pair around it.
          args.push({ name: mangleLocal((e.args[0] as { localId: string }).localId), type: e.args[0]!.type });
        } else if (e.fn === "arr.isFrozenNullSafe") {
          // A loop-entry test: only a plain local or an initialised global is read (borrowed -- a retain of a NULL array would crash), anything else is not read at all.
          const a0 = e.args[0]!;
          const lc0 = a0.kind === "varRef" ? E.currentLocals.get(a0.localId) : undefined;
          const gl0 = a0.kind === "varRef" && !lc0 ? E.globalsById.get(a0.localId) : undefined;
          args.push(a0.kind === "varRef" && ((lc0 && !lc0.boxed) || (gl0 && !gl0.tdz)) ? emitStableReceiver(E, a0, []) : { name: "NULL", type: a0.type });
        } else if (BORROWING_DYN_LIBCALLS.has(e.fn)) {
          // The runtime only borrows these operands: a plain local is read where it lives (see emitBorrowedLocal).
          e.args.forEach((a, i) => args.push(emitBorrowedLocal(E, a, e.args.slice(i + 1))));
        } else {
          for (const a of e.args) args.push(E.emitExpr(a));
        }
        const arg = (i: number) => args[i]!.name;
        // Fenced<S>: a raw fragment spelling scr_await_ does not compile here.
        // See ir/suspends.ts.
        const finish = <S extends string>(call: Fenced<S>): Temp => {
          // Math.* propagates a marker operand's NaN payload (libm does); canonicalise.
          const c = e.fn.startsWith("math.") ? canonNum(e.type, call as unknown as string, E.canonElided(e)) : (call as unknown as string);
          if (e.type.kind === "void") {
            E.line(`${c};${E.srcComment(e.loc)}`);
            if (MAY_THROW_LIB_FNS.has(e.fn)) E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          const t = E.newTemp(e.type, c);
          if (MAY_THROW_LIB_FNS.has(e.fn)) E.emitPendingCheck();
          return t;
        };
        // The VOID half of finish(), for the members emitted as a bare
        // statement. finish() is the ONLY place a libCall's pending check
        // was ever placed, so every case that wrote its own E.line() had
        // no check at all: the throw stayed in the cell and the next
        // statement ran on top of it. The LLVM backend never had the
        // hole — its generic LIB_FN_SYMS path checks MAY_THROW_LIB_FNS
        // for every member it lists, which is why six of these were
        // right there and wrong here.
        const stmt = (call: string): Temp => {
          E.line(`${call};${E.srcComment(e.loc)}`);
          if (MAY_THROW_LIB_FNS.has(e.fn)) E.emitPendingCheck();
          return { name: "", type: e.type };
        };
        const fn = e.fn;
        // The Event surface (scr_event.c): every row is a plain call over
        // borrowed arguments; may-throw ones ride finish()'s pending check.
        const evtSym = EVT_C_SYMS[fn];
        if (evtSym !== undefined) return finish(`${evtSym}(${args.map((a) => a.name).join(", ")})`);
        switch (fn) {
          case "island.eval":
            // --dynamic builds only (the frontend fences the intrinsic, so
            // scr_island_eval is always linked when this emits). Borrows
            // the source; returns +1 String(result), or bridges the island
            // exception into the cell (may-throw seed set).
            return finish(`scr_island_eval(${arg(0)})`);
          case "island.import":
            // --dynamic builds only. Loads an EMBEDDED npm module (main
            // registered the table before %main ran) through the island's
            // module loader — cached by the engine, so one evaluation per
            // module — and takes one export as an owned jsval. A package's
            // top-level throw bridges catchably (may-throw seed set), and a
            // MISSING named export throws Node's link-time SyntaxError
            // naming the written specifier (arg 2).
            return finish(`scr_jsval_import(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "island.importDyn":
            // --dynamic builds only. Dynamic import(): the island's module
            // system answers an ENGINE promise of the namespace — load and
            // evaluation failures REJECT it (Node's shape), so the call
            // itself never throws; the frontend's jsBridgePromise carries
            // the settlement across. +1 jsval holding the engine promise.
            return finish(`scr_jsval_import_dyn(${arg(0)})`);
          case "island.castFail":
            // The deferred boundary failure: the island value was
            // evaluated (arg 0 — its side effects are real), the throw is
            // unconditional (catchable TypeError naming the target type),
            // and the typed dummy is a NULL promise the pending check
            // abandons (releases are NULL-tolerant).
            return finish(`(scr_jsval_cast_fail(${arg(0)}, ${arg(1)}), NULL)`);
          case "json.parseRevive":
            // Borrowed text and reviver; +1 result, or a pending throw.
            return finish(`scr_json_parse_revive(${arg(0)}, ${arg(1)})`);
          case "json.parse":
            // Borrows the text; returns +1 on a fresh dyn, or throws a
            // catchable SyntaxError-shaped string (may-throw seed set).
            return finish(`scr_json_parse(${arg(0)})`);
          /* better-sqlite3 (scr_sqlite.c + the vendored amalgamation).
           * Every one borrows and answers +1, and the may-throw members
           * leave NULL with the SqliteError-shaped exception pending. */
          case "nodeSqlite.value":
            return finish(`scr_node_sqlite_value(${arg(0)})`);
          case "nodeSqlite.constructing":
            return finish(`scr_node_sqlite_constructing(${arg(0)})`);
          case "sqlite.open":
            return finish(`scr_sqlite_open(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sqlite.close":
            return finish(`scr_sqlite_close(${arg(0)})`);
          case "sqlite.prepare":
            return finish(`scr_sqlite_prepare(${arg(0)}, ${arg(1)})`);
          case "sqlite.exec":
            return finish(`scr_sqlite_exec(${arg(0)}, ${arg(1)})`);
          case "sqlite.pragma":
            return finish(`scr_sqlite_pragma(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sqlite.dbName":
            return finish(`scr_sqlite_db_name(${arg(0)})`);
          case "sqlite.dbOpen":
            return finish(`scr_sqlite_db_open(${arg(0)})`);
          case "sqlite.dbReadonly":
            return finish(`scr_sqlite_db_readonly(${arg(0)})`);
          case "sqlite.dbMemory":
            return finish(`scr_sqlite_db_memory(${arg(0)})`);
          case "sqlite.dbInTx":
            return finish(`scr_sqlite_db_in_transaction(${arg(0)})`);
          case "sqlite.argsNew":
            return finish(`scr_sqlite_args_new()`);
          case "sqlite.argsPush":
            return finish(`scr_sqlite_args_push(${arg(0)}, ${arg(1)})`);
          case "sqlite.argsPushSpread":
            // A spread argument flattens INTO the list: every element
            // becomes its own argument, which is what the spread means to
            // better-sqlite3's Binder. May throw V8's spread-call
            // TypeError (seed set).
            return finish(`scr_sqlite_args_push_spread(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sqlite.run":
            return finish(`scr_sqlite_run(${arg(0)}, ${arg(1)})`);
          case "sqlite.get":
            return finish(`scr_sqlite_get(${arg(0)}, ${arg(1)})`);
          case "sqlite.all":
            return finish(`scr_sqlite_all(${arg(0)}, ${arg(1)})`);
          case "sqlite.pluck":
            return finish(`scr_sqlite_stmt_pluck(${arg(0)}, ${arg(1)})`);
          case "sqlite.raw":
            return finish(`scr_sqlite_stmt_raw(${arg(0)}, ${arg(1)})`);
          case "sqlite.expand":
            return finish(`scr_sqlite_stmt_expand(${arg(0)}, ${arg(1)})`);
          case "sqlite.safeIntegers":
            return finish(`scr_sqlite_stmt_safe_ints(${arg(0)}, ${arg(1)})`);
          case "sqlite.columns":
            return finish(`scr_sqlite_stmt_columns(${arg(0)})`);
          case "sqlite.stmtSource":
            return finish(`scr_sqlite_stmt_source(${arg(0)})`);
          case "sqlite.stmtReader":
            return finish(`scr_sqlite_stmt_reader(${arg(0)})`);
          case "sqlite.stmtReadonly":
            return finish(`scr_sqlite_stmt_readonly(${arg(0)})`);
          case "sqlite.stmtBusy":
            return finish(`scr_sqlite_stmt_busy(${arg(0)})`);
          /* better-sqlite3 as VALUES (scr_sqlite_value.c). Both mint a
           * callable dyn (+1) and neither can throw: what throws is the
           * CALL, inside the minted thunk. */
          case "sqlite.ctorValue":
            return finish(`scr_sqlite_value_ctor()`);
          case "sqlite.errorClassValue":
            return finish(`scr_sqlite_value_error_class()`);
          case "dyn.defineProps":
            // Object.defineProperties over dyn values: both borrowed,
            // result the target (+1); throws catchably (may-throw seed).
            return finish(`scr_dyn_define_props(${arg(0)}, ${arg(1)})`);
          case "dyn.defineProp":
            // Object.defineProperty over a dyn target — the singular
            // form, and the one an ACCESSOR descriptor arrives in. All
            // three borrowed, result the target (+1); throws catchably.
            return finish(`scr_dyn_define_prop(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.captureStack":
            // Borrowed dyn target; the header is written as a hidden own `stack`.
            return finish(`scr_dyn_capture_stack(${arg(0)})`);
          case "cls.propsEnsure":
            // The `%props` table of a compiled class instance: the field's
            // current value borrowed, the table +1 (the same node when
            // there already is one), so the fieldSet that stores it back
            // balances. Never throws.
            return finish(`scr_cls_props_ensure(${arg(0)})`);
          case "cls.propsDefine":
            // All five borrowed, no result; throws catchably (may-throw
            // seed) for a JS-rejected descriptor and LOUDLY for a shape
            // this table cannot hold.
            return finish(
              `(void)scr_cls_props_define(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`,
            );
          case "cls.propsHas":
            // Both borrowed, no allocation, never throws.
            return finish(`scr_cls_props_has(${arg(0)}, ${arg(1)})`);
          case "cls.propsCount":
            return finish(`scr_cls_props_count(${arg(0)})`);
          case "cls.propsRead":
            // Both borrowed, result +1 (the undefined dyn when absent); an ACCESSOR
            // runs its getter (may-throw seed).
            return finish(`scr_cls_props_read(${arg(0)}, ${arg(1)})`);
          case "ee.member":
            // The name borrowed, the interned function +1 (the undefined dyn for a name the emitter does not have).
            return finish(`scr_ee_member_value(${arg(0)})`);
          case "cls.propsSet":
            // All three borrowed, no result; throws catchably for a read-only or
            // getter-only entry (may-throw seed).
            return finish(`scr_cls_props_set(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "cls.propsKeys":
            // Borrowed table, +1 array of the enumerable keys, never throws.
            return finish(`scr_cls_props_keys(${arg(0)})`);
          case "cls.propsNote":
            // Both borrowed, no result, never throws.
            return finish(`(void)scr_cls_props_note(${arg(0)}, ${arg(1)})`);
          case "cls.propsGet":
            // Both borrowed, result +1; an ACCESSOR runs its getter, so
            // this is in the may-throw seed set.
            return finish(`scr_cls_props_get(${arg(0)}, ${arg(1)})`);
          case "dyn.proxyNew":
            return finish(`scr_dyn_proxy_new(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.invokePack":
            return finish(`scr_dyn_invoke_pack(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "dyn.hasKey":
            // `k in v` with a runtime key: the dyn presence answer (both
            // borrowed, no allocation, never throws). The _full spelling
            // is that stored walk PLUS the prototype methods that are
            // not stored anywhere — Object.prototype's and every
            // primitive prototype's, which live as dispatch arms in
            // scr_dyn_invoke.c. `in` walks the chain, so it has to report
            // every name the keyed READ answers; the literal-key `in`
            // (dynHasKey above) ORs the same table in.
            return finish(`scr_dyn_has_key_full(${arg(0)}, ${arg(1)})`);
          case "dyn.construct":
            // `new f(args)` over a dyn function value: callee, the
            // argument pack (a dyn ARRAY built by dynArrLit) and the
            // source spelling all BORROWED; the instance is owned (+1)
            // and may ride a pending exception (may-throw seed set).
            return finish(`scr_dyn_construct(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.reflectApply":
            // Reflect.apply(target, thisArg, list) over a dyn target: all three
            // BORROWED; the result is owned (+1) and may ride a pending throw.
            return finish(`scr_dyn_reflect_apply(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.reflectConstruct":
            // Reflect.construct(target, list): both borrowed, result owned (+1).
            return finish(`scr_dyn_reflect_construct(${arg(0)}, ${arg(1)})`);
          case "dyn.instanceOf":
            // `v instanceof f`: the prototype-chain identity walk (both
            // borrowed, no allocation). Throws JS's three right-operand
            // TypeErrors — not an object, not callable, non-object
            // `prototype` — so it is in the may-throw seed set and the
            // false it answers on those paths is never read.
            return finish(`scr_dyn_instance_of(${arg(0)}, ${arg(1)})`);
          case "dyn.expandoBind":
            // Binds a lifted member's accessor pair to the function
            // value's closure (see nodes.ts): all four borrowed, the
            // registry takes its own +1 on the two accessor boxes. Never
            // throws — the accessors do, from the keyed read/write.
            return finish(`scr_dyn_expando_bind(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "dyn.keySetSloppy":
            return finish(`scr_dyn_key_set_sloppy(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.keySetLazy":
            // recv[key] = thunk() with the call deferred (see nodes.ts): all borrowed, the fourth is the install-time guard
            return finish(`scr_dyn_key_set_lazy(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "dyn.isPlainData":
            return finish(`scr_dyn_is_plain_data(${arg(0)}, ${arg(1)})`);
          case "dyn.fnSrcIs":
            // install-time guard of a lazy member: borrowed value, borrowed string literal, a bool answer
            return finish(`scr_dyn_fn_src_is(${arg(0)}, ${arg(1)})`);
          case "dyn.keySet":
            // Keyed write on a dyn receiver: all three borrowed (the
            // member retains the value in); throws Node's TypeErrors on
            // non-object receivers (may-throw seed set).
            return finish(`scr_dyn_key_set(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.proxyRevocable":
            return finish(`scr_dyn_proxy_revocable(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.reflectSet":
            return finish(`scr_dyn_reflect_set(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.reflectDelete":
            return finish(`scr_dyn_reflect_delete(${arg(0)}, ${arg(1)})`);
          case "dyn.reflectDefine":
            return finish(`scr_dyn_reflect_define(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.keyDeleteSloppy":
            return finish(`scr_dyn_key_delete_sloppy(${arg(0)}, ${arg(1)})`);
          case "dyn.keyDelete":
            // `delete d[k]` on a dyn receiver: both borrowed, a bool
            // answer, and JS's own-property rule (the chain is never
            // touched). Throws ToObject on a nullish receiver and on the
            // array-element hole (may-throw seed set).
            return finish(`scr_dyn_key_delete(${arg(0)}, ${arg(1)})`);
          case "dyn.iterPack":
            // Destructuring/for-of pack over a dyn source: both borrowed,
            // fresh array +1; throws V8's not-iterable TypeError on
            // non-iterable dyn kinds and drains wrapped engine values
            // through the engine's protocol (may-throw seed set).
            return finish(`scr_dyn_iter_pack(${arg(0)}, ${arg(1)})`);
          case "dyn.arrLen":
            // The for-of pack's length (borrowed; never throws).
            return finish(`scr_dyn_arr_len(${arg(0)})`);
          case "dyn.arrAt":
            // The for-of pack's element at index (+1; never throws — the
            // undefined singleton past the end).
            return finish(`scr_dyn_arr_at(${arg(0)}, ${arg(1)})`);
          case "dyn.iterOpen":
            // for-of over a dyn value: the packed array or a lazy iterator state (+1; may throw).
            return finish(`scr_dyn_iter_open(${arg(0)}, ${arg(1)})`);
          case "dyn.aiterOpen":
            return finish(`scr_dyn_aiter_open(${arg(0)}, ${arg(1)})`);
          case "dyn.aiterNext":
            return finish(`scr_dyn_aiter_next(${arg(0)})`);
          case "dyn.aiterStep":
            return finish(`scr_dyn_aiter_step(${arg(0)}, ${arg(1)})`);
          case "dyn.aiterValue":
            return finish(`scr_dyn_aiter_value(${arg(0)})`);
          case "dyn.aiterLive":
            return finish(`scr_dyn_aiter_live(${arg(0)})`);
          case "dyn.aiterClose":
            return finish(`scr_dyn_aiter_close(${arg(0)})`);
          case "dyn.aiterClosed":
            return finish(`scr_dyn_aiter_closed(${arg(0)}, ${arg(1)})`);
          case "dyn.iterStep":
            return finish(`scr_dyn_iter_step(${arg(0)}, ${arg(1)})`);
          case "dyn.iterVal":
            return finish(`scr_dyn_iter_val(${arg(0)}, ${arg(1)})`);
          case "dyn.iterClose":
            return finish(`scr_dyn_iter_close_b(${arg(0)})`);
          case "dyn.adoptPromise":
            // Promise.resolve(v) for a checked-dynamic entry (+1; borrows v; never throws).
            return finish(`scr_dyn_adopt_promise(${arg(0)})`);
          case "dyn.isThenable":
            return finish(`scr_dyn_is_thenable(${arg(0)})`);
          case "dyn.typeof":
            // Bare typeof on a dyn value: the dyn kind's JS answer (+1).
            return finish(`scr_dyn_typeof(${arg(0)})`);
          case "dyn.toString":
            // Receiver-kind-dispatched toString (+1); throws Node's
            // TypeError on undefined/null and the "is not a function"
            // TypeError on null-prototype dictionaries (may-throw seed
            // set) — args[2] carries the call's source spelling.
            return finish(`scr_dyn_to_string_method(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.toStringRangeDyn":
            return finish(`scr_dyn_to_string_range_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "buffer.fromDynEnc":
            return finish(`scr_bv_from_dyn_enc(${arg(0)}, ${arg(1)})`);
          case "buffer.fromDyn3":
            return finish(`scr_bv_from_dyn3(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.toStringRange":
            // The RANGE form (+1): args[2]/args[3] are the dyn start/end
            // (an omitted end is the undefined literal — the runtime
            // supplies the receiver's length), args[4] the spelling.
            return finish(
              `scr_dyn_to_string_range(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`,
            );
          case "fs.readFileSync":
            // args[1] is the (always-"utf8") encoding: evaluated for
            // JS-exact side-effect order, ignored by the runtime.
            return finish(`scr_fs_read_file(${arg(0)})`);
          case "fs.readFileSyncBuf":
            return finish(`scr_fs_read_file_bytes(${arg(0)})`);
          case "fs.readFileSyncDyn":
            return finish(`scr_fs_read_file_sync_dyn(${arg(0)}, ${arg(1)})`);
          case "fs.writeFileSync":
            return finish(`scr_fs_write_file(${arg(0)}, ${arg(1)})`);
          case "fs.appendFileSync":
            return finish(`scr_fs_append_file(${arg(0)}, ${arg(1)})`);
          case "fs.existsSync":
            return finish(`scr_fs_exists(${arg(0)})`);
          case "fs.mkdirSync":
            return finish(`scr_fs_mkdir(${arg(0)})`);
          case "fs.rmSync":
            return finish(`scr_fs_rm(${arg(0)})`);
          case "fs.rmdirSync":
            return finish(`scr_fs_rmdir(${arg(0)})`);
          case "fs.readdirSync":
            return finish(`scr_fs_readdir(${arg(0)})`);
          case "fs.readdirTypesSync": {
            // Dirent rows assembled inline from one scandir snapshot
            // (scr_lib.c) — the os.networkInterfaces pattern, flat. The
            // frontend/validator pinned the shape ({%dtype, name,
            // parentPath}); lookups here only guard emitter bugs. The
            // snapshot call throws Node's scandir error (may-throw seed
            // set) and answers NULL then, so the pending check runs
            // before any allocation.
            if (e.type.kind !== "array" || e.type.elem.kind !== "record") {
              throw new Error("emitter bug: readdirTypesSync result is not a record array");
            }
            const recT = e.type.elem;
            const snap = `sc_t${E.tempCounter++}`;
            E.line(`ScrScandir *${snap} = scr_fs_scandir(${arg(0)});${E.srcComment(e.loc)}`);
            E.emitPendingCheck();
            const out = E.newTemp(e.type, E.arrNewC(recT, `scr_fs_scandir_count(${snap})`));
            const i = `sc_t${E.tempCounter++}`;
            const n = `sc_t${E.tempCounter++}`;
            E.line(`for (size_t ${i} = 0, ${n} = scr_fs_scandir_count(${snap}); ${i} < ${n}; ${i}++) {`);
            E.indent++;
            const row = `sc_t${E.tempCounter++}`;
            E.line(`${mangleRecordStruct(recT.shapeId)} *${row} = ${mangleRecordNew(recT.shapeId)}();`);
            E.line(`${row}->${mangleField("%dtype")} = scr_fs_scandir_type(${snap}, ${i});`);
            E.line(`${row}->${mangleField("name")} = scr_fs_scandir_name(${snap}, ${i});`);
            E.line(`${row}->${mangleField("parentPath")} = ${retainCallC({ kind: "string" }, arg(0))};`);
            E.line(`scr_arr_push_ref(${out.name}, ${row});`); // push takes ownership of the row
            E.indent--;
            E.line(`}`);
            E.line(`scr_fs_scandir_free(${snap});`);
            return out;
          }
          // node:path (scr_path.c): pure string algorithms, POSIX rules.
          // join/resolve borrow ONE packed string[] (the frontend built it);
          // results are always +1 fresh strings. None of these throw.
          case "path.join":
            return finish(`scr_path_join(${arg(0)})`);
          case "path.resolve":
            return finish(`scr_path_resolve(${arg(0)})`);
          case "path.normalize":
            return finish(`scr_path_normalize(${arg(0)})`);
          case "path.dirname":
            return finish(`scr_path_dirname(${arg(0)})`);
          case "path.basename":
            return finish(`scr_path_basename(${arg(0)}, ${arg(1)})`);
          case "path.extname":
            return finish(`scr_path_extname(${arg(0)})`);
          case "path.isAbsolute":
            return finish(`scr_path_is_absolute(${arg(0)})`);
          case "path.relative":
            return finish(`scr_path_relative(${arg(0)}, ${arg(1)})`);
          case "path.toNamespacedPath":
            return finish(`scr_path_to_namespaced_path(${arg(0)})`);
          // The win32 family (Node v24's path.win32 in scr_path.c): the
          // path.win32 namespace anywhere, and the bare module's binding
          // under a win32 target.
          case "path.win32Join":
            return finish(`scr_path_win32_join(${arg(0)})`);
          case "path.win32Resolve":
            return finish(`scr_path_win32_resolve(${arg(0)})`);
          case "path.win32Normalize":
            return finish(`scr_path_win32_normalize(${arg(0)})`);
          case "path.win32Dirname":
            return finish(`scr_path_win32_dirname(${arg(0)})`);
          case "path.win32Basename":
            return finish(`scr_path_win32_basename(${arg(0)}, ${arg(1)})`);
          case "path.win32Extname":
            return finish(`scr_path_win32_extname(${arg(0)})`);
          case "path.win32IsAbsolute":
            return finish(`scr_path_win32_is_absolute(${arg(0)})`);
          case "path.win32Relative":
            return finish(`scr_path_win32_relative(${arg(0)}, ${arg(1)})`);
          case "path.win32ToNamespacedPath":
            return finish(`scr_path_win32_to_namespaced_path(${arg(0)})`);
          case "os.homedir":
            return finish(`scr_os_homedir()`);
          case "os.type":
            return finish(`scr_os_type()`);
          case "os.totalmem":
            return finish(`scr_os_totalmem()`);
          case "os.release":
            return finish(`scr_os_release()`);
          case "os.userName":
            return finish(`scr_os_user_name()`);
          case "os.userUid":
            return finish(`scr_os_user_uid()`);
          case "os.userGid":
            return finish(`scr_os_user_gid()`);
          case "os.userShell":
            return finish(`scr_os_user_shell()`);
          case "os.userShellNull":
            return finish(`scr_os_user_shell_null()`);
          case "os.userHomedir":
            return finish(`scr_os_user_homedir()`);
          case "os.tmpdir":
            return finish(`scr_os_tmpdir()`);
          case "os.networkInterfaces": {
            // The Dict<NetworkInterfaceInfo[]> record, built inline from a
            // getifaddrs(3) snapshot (scr_lib.c) — the dgram.address
            // pattern scaled up. Every shape/union/tag below comes from
            // the call's own type; the frontend verified the structure
            // (lowerOsNetworkInterfacesCall), so lookups here only guard
            // against emitter bugs. Rows append to their interface's
            // bucket in snapshot order; a first row makes the bucket (a
            // fresh Info[] wrapped into the `Info[] | undefined` union arm
            // the overflow map stores).
            if (e.type.kind !== "record") throw new Error("emitter bug: networkInterfaces result is not a record");
            const dictShape = E.recordsById.get(e.type.shapeId);
            const iv = dictShape?.indexValue;
            if (!dictShape || iv?.kind !== "union") throw new Error("emitter bug: networkInterfaces dict shape");
            const ivDef = E.unionsById.get(iv.unionId);
            const arrTag = ivDef?.arms.findIndex((a) => a.kind === "array") ?? -1;
            const arrT = ivDef?.arms[arrTag];
            if (arrT?.kind !== "array" || arrT.elem.kind !== "union") throw new Error("emitter bug: networkInterfaces bucket type");
            const infoT = arrT.elem;
            const infoDef = E.unionsById.get(infoT.unionId);
            if (!infoDef || infoDef.arms.length !== 2) throw new Error("emitter bug: networkInterfaces Info union");
            const tag6 = infoDef.arms.findIndex(
              (a) => a.kind === "record" && E.recordsById.get(a.shapeId)?.fields.find((f) => f.name === "scopeid")?.type.kind === "f64",
            );
            const tag4 = 1 - tag6;
            const armShape = (tag: number): { t: IrType & { kind: "record" }; shape: IrRecordShape } => {
              const t = infoDef.arms[tag];
              if (t?.kind !== "record") throw new Error("emitter bug: networkInterfaces Info arm");
              const shape = E.recordsById.get(t.shapeId);
              if (!shape) throw new Error("emitter bug: networkInterfaces Info shape");
              return { t, shape };
            };
            const dict = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
            const snap = `sc_t${E.tempCounter++}`;
            const i = `sc_t${E.tempCounter++}`;
            const n = `sc_t${E.tempCounter++}`;
            E.line(`ScrIfaddrs *${snap} = scr_os_ifaddrs();${E.srcComment(e.loc)}`);
            E.line(`for (size_t ${i} = 0, ${n} = scr_os_ifaddrs_count(${snap}); ${i} < ${n}; ${i}++) {`);
            E.indent++;
            const row = `sc_t${E.tempCounter++}`;
            E.line(`ScrUnion *${row};`);
            const emitRow = (tag: number, v6: boolean): void => {
              const { t, shape } = armShape(tag);
              const cidrT = shape.fields.find((f) => f.name === "cidr")?.type;
              const cidrDef = cidrT?.kind === "union" ? E.unionsById.get(cidrT.unionId) : undefined;
              if (cidrT?.kind !== "union" || !cidrDef) throw new Error("emitter bug: networkInterfaces cidr type");
              const cidrStrTag = cidrDef.arms.findIndex((a) => a.kind === "string");
              const cidrNullTag = cidrDef.arms.findIndex((a) => a.kind === "nullT");
              const r = `sc_t${E.tempCounter++}`;
              const struct = mangleRecordStruct(t.shapeId);
              E.line(`${struct} *${r} = ${mangleRecordNew(t.shapeId)}();`);
              E.line(`${r}->${mangleField("address")} = scr_os_ifaddrs_address(${snap}, ${i});`);
              E.line(`${r}->${mangleField("netmask")} = scr_os_ifaddrs_netmask(${snap}, ${i});`);
              E.line(`${r}->${mangleField("family")} = scr_os_ifaddrs_family(${snap}, ${i});`);
              E.line(`${r}->${mangleField("mac")} = scr_os_ifaddrs_mac(${snap}, ${i});`);
              E.line(`${r}->${mangleField("internal")} = scr_os_ifaddrs_internal(${snap}, ${i});`);
              const cs = `sc_t${E.tempCounter++}`;
              E.line(`ScrStr *${cs} = scr_os_ifaddrs_cidr(${snap}, ${i});`);
              E.line(
                `${r}->${mangleField("cidr")} = ${cs} ? ${uc.newRef(cidrT.unionId, cidrStrTag, cs, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)} : ${uc.retain(cidrT.unionId, E.unitInstanceRef(cidrT.unionId, cidrNullTag))};`,
              );
              if (v6) {
                E.line(`${r}->${mangleField("scopeid")} = scr_os_ifaddrs_scopeid(${snap}, ${i});`);
              } else {
                const st = shape.fields.find((f) => f.name === "scopeid")?.type;
                if (st?.kind !== "union") throw new Error("emitter bug: networkInterfaces IPv4 scopeid type");
                const undefTag = E.undefinedArmTag(st);
                E.line(`${r}->${mangleField("scopeid")} = ${uc.retain(st.unionId, E.unitInstanceRef(st.unionId, undefTag))};`);
              }
              const rc = vAdapters(t);
              E.line(`${row} = ${uc.newRef(infoT, tag, r, `&${rc.retain}`, `&${rc.release}`, E.traceArgC(t))};`);
            };
            E.line(`if (scr_os_ifaddrs_ipv6(${snap}, ${i})) {`);
            E.indent++;
            emitRow(tag6, true);
            E.indent--;
            E.line(`} else {`);
            E.indent++;
            emitRow(tag4, false);
            E.indent--;
            E.line(`}`);
            const name = `sc_t${E.tempCounter++}`;
            const cell = `sc_t${E.tempCounter++}`;
            const rows = `sc_t${E.tempCounter++}`;
            E.line(`ScrStr *${name} = scr_os_ifaddrs_name(${snap}, ${i});`);
            E.line(`ScrUnion *${cell} = scr_map_get_str_ref(${dict.name}->${OVERFLOW_MEMBER}, ${name});`);
            E.line(`ScrArr *${rows};`);
            E.line(`if (${cell}) {`);
            E.indent++;
            E.line(`${rows} = scr_arr_retain((ScrArr *)${uc.peek(iv, cell)});`);
            E.line(`${uc.release(iv, cell)};`);
            E.indent--;
            E.line(`} else {`);
            E.indent++;
            E.line(`${rows} = ${E.arrNewC(infoT, 1)};`);
            const arrRc = vAdapters(arrT);
            E.line(
              `scr_map_set_str_ref(${dict.name}->${OVERFLOW_MEMBER}, ${name}, ${uc.newRef(iv, arrTag, `scr_arr_retain(${rows})`, `&${arrRc.retain}`, `&${arrRc.release}`, E.traceArgC(arrT))});`,
            );
            E.indent--;
            E.line(`}`);
            E.line(`scr_arr_push_ref(${rows}, ${row});`); // push takes ownership of the row
            E.line(`scr_arr_release(${rows});`);
            E.line(`scr_str_release(${name});`);
            E.indent--;
            E.line(`}`);
            E.line(`scr_os_ifaddrs_free(${snap});`);
            return dict;
          }
          // Math.max/min over one spread number[] — the JS fold in C
          // (NaN poisons, ±0 order, empty → ∓Infinity). Borrows; no throw.
          case "math.maxArr":
            return finish(`scr_math_max_arr(${arg(0)})`);
          case "math.minArr":
            return finish(`scr_math_min_arr(${arg(0)})`);
          // Math.floor/trunc/ceil — scr_floor/scr_trunc/scr_ceil, which
          // ARE the C functions outside the int64 window and an inline
          // integer-domain rounding inside it (scr_runtime.h). NOT bare
          // floor()/trunc()/ceil(): the shipping target is baseline x86-64
          // with no SSE4.1, so clang cannot lower any of the three to one
          // roundsd and emits a call into mingw's STATICALLY LINKED
          // software routine — 12.4 executed instructions per call more
          // than the inline arm, measured on zapo's feMul carry chain.
          // Borrow nothing; no throw.
          case "math.floor":
            return finish(`scr_floor(${arg(0)})`);
          case "math.trunc":
            return finish(`scr_trunc(${arg(0)})`);
          case "math.ceil":
            return finish(`scr_ceil(${arg(0)})`);
          // Math.pow — scr_math_pow, NOT C pow(): the spec's NaN-exponent
          // and |base|==1-with-infinite-exponent rules are exactly where
          // C disagrees. Math.log — C log() IS the JS operation at every
          // edge (log(±0) = -Infinity, log(negative) = NaN). Math.clz32 —
          // the ToUint32 count (scr_lib.c). Borrow nothing; no throw.
          case "math.pow":
            return finish(`scr_math_pow(${arg(0)}, ${arg(1)})`);
          case "math.log":
            return finish(`log(${arg(0)})`);
          case "math.clz32":
            return finish(`scr_math_clz32(${arg(0)})`);
          // Math.imul — the ToUint32 product as an int32 (scr_lib.c).
          case "math.imul":
            return finish(`scr_math_imul(${arg(0)}, ${arg(1)})`);
          // Math.fround — the binary32 rounding (scr_lib.c). Borrow nothing; no throw.
          case "math.fround":
            return finish(`scr_math_fround(${arg(0)})`);
          // Math.abs — C fabs IS the JS operation. Math.round — the JS
          // half-toward-+Infinity rule (scr_lib.c; C round() differs on
          // halves and naive floor(x+0.5) drifts at the epsilon boundary).
          case "math.abs":
            return finish(`fabs(${arg(0)})`);
          case "math.round":
            return finish(`scr_math_round(${arg(0)})`);
          // The scalar Math.min/max (scr_lib.c — fmin/fmax drop NaN, so
          // these are the JS folds) and Math.random (arc4random-backed
          // uniform [0,1), SEMANTICS.md 62). Borrow nothing; no throw.
          case "math.min":
            return finish(`scr_math_min(${arg(0)}, ${arg(1)})`);
          case "math.max":
            return finish(`scr_math_max(${arg(0)}, ${arg(1)})`);
          case "math.random":
            return finish(`scr_math_random()`);
          // The static global parsers/tests (scr_string.c). Borrow; no throw.
          case "num.parseInt":
            return finish(`scr_parse_int(${arg(0)}, ${arg(1)})`);
          case "num.parseFloat":
            return finish(`scr_parse_float(${arg(0)})`);
          case "num.fromString":
            return finish(`scr_string_to_number(${arg(0)})`);
          case "num.isNaN":
            return finish(`(bool)isnan(${arg(0)})`);
          // The NaN-marked undefined (scr_runtime.h): the bit test, the NaN
          // canonicaliser, and the marker value itself.
          case "num.isUndef":
            return finish(`scr_num_is_undef(${arg(0)})`);
          case "num.canon":
            return finish(`scr_num_canon(${arg(0)})`);
          case "num.undef":
            return finish(`scr_num_undef()`);
          // The URI codecs (scr_string.c). Borrow; results +1. decode
          // throws the spec's catchable URIError on bad hex or invalid
          // UTF-8 octets (may-throw seed set); the encoders never throw.
          case "str.encodeUriComponent":
            return finish(`scr_str_encode_uri_component(${arg(0)})`);
          case "str.decodeUriComponent":
            return finish(`scr_str_decode_uri_component(${arg(0)})`);
          case "str.decodeUri":
            return finish(`scr_str_decode_uri(${arg(0)})`);
          case "str.escape":
            return finish(`scr_str_escape(${arg(0)})`);
          case "str.unescape":
            return finish(`scr_str_unescape(${arg(0)})`);
          case "str.encodeUri":
            return finish(`scr_encode_uri(${arg(0)})`);
          case "str.isAbsent":
            return finish(`scr_str_is_absent(${arg(0)})`);
          // The bytes of an earlier writer call copied (ir/byte-copy.ts). Operands borrowed.
          case "bc.new":
            return finish(`scr_bc_new(${args.map((a) => a.name).join(", ")})`);
          case "bc.try":
            return finish(`scr_bc_try(${args.map((a) => a.name).join(", ")})`);
          case "bc.keep":
            return stmt(`scr_bc_keep(${args.map((a) => a.name).join(", ")})`);
          case "tsum.new":
            return finish(`scr_ts_new(${args.map((a) => a.name).join(", ")})`);
          case "tsum.find":
            return finish(`scr_ts_find(${args.map((a) => a.name).join(", ")})`);
          case "tsum.addend":
            return finish(`scr_ts_addend(${arg(0)})`);
          case "tsum.keep":
            return stmt(`scr_ts_keep(${args.map((a) => a.name).join(", ")})`);
          case "tsum.flush":
            return stmt(`scr_ts_flush(${arg(0)})`);
          case "tc.new":
            return finish(`scr_tc_new(${args.map((a) => a.name).join(", ")})`);
          case "tc.find":
            return finish(`scr_tc_find(${args.map((a) => a.name).join(", ")})`);
          case "tc.site":
            return stmt(`scr_tc_reached(${arg(0)})`);
          case "tc.flush":
            return stmt(`scr_tc_empty(${arg(0)})`);
          case "tc.keep":
            return stmt(`scr_tc_keep(${args.map((a) => a.name).join(", ")})`);
          // The reuse of an earlier call result (ir/call-reuse.ts). Operands borrowed.
          case "cr.new":
            return finish(`scr_cr_new(${arg(0)})`);
          case "cr.hit":
            return finish(`scr_cr_hit(${arg(0)}, ${arg(1)})`);
          case "cr.on":
            return finish(`scr_cr_on(${arg(0)})`);
          case "cr.find":
            return finish(`scr_cr_find(${arg(0)})`);
          case "cr.enter":
            return finish(`scr_cr_enter()`);
          case "cr.mark":
            return stmt(`scr_cr_epoch++`);
          case "cr.audit":
          case "cr.begin":
          case "cr.arg":
          case "cr.obj":
          case "cr.field":
          case "cr.leave":
          case "cr.store":
          case "cr.end":
          case "cr.check":
            return stmt(`scr_cr_${e.fn.slice(3)}(${args.map((a) => a.name).join(", ")})`);
          // RegExp.escape (scr_string.c): total per-code-point escape —
          // borrows, +1 result, never throws.
          case "regexp.escape":
            return finish(`scr_regexp_escape(${arg(0)})`);
          // The WHATWG base64 globals (scr_string.c): dyn arg borrowed
          // (WebIDL ToString in the runtime), +1 string result; malformed
          // input throws the catchable DOMException InvalidCharacterError
          // (may-throw seed set). The zero-argument form always throws
          // Node's TypeError [ERR_MISSING_ARGS].
          case "str.atob":
            return finish(`scr_atob(${arg(0)})`);
          case "str.btoa":
            return finish(`scr_btoa(${arg(0)})`);
          case "str.b64Missing":
            return finish(`scr_b64_missing_arg()`);
          // Number.prototype formatters (scr_lib.c). Borrow nothing;
          // successful results +1; explicit toFixed may throw RangeError.
          case "num.toExponential":
            return finish(`scr_num_to_exponential(${arg(0)})`);
          case "num.toFixed0":
            return finish(`scr_num_to_fixed0(${arg(0)})`);
          case "num.toFixed":
            return finish(`scr_num_to_fixed(${arg(0)}, ${arg(1)})`);
          case "num.toExponentialDigits":
            return finish(`scr_num_to_exponential_digits(${arg(0)}, ${arg(1)})`);
          case "num.toPrecision":
            return finish(`scr_num_to_precision(${arg(0)}, ${arg(1)})`);
          // Number.prototype.toString(radix) (scr_number.c). +1 string; an
          // out-of-range radix raises the JS RangeError.
          case "num.toStringRadix":
            return finish(`scr_num_to_str_radix(${arg(0)}, ${arg(1)})`);
          // Object.is over two numbers — SameValue on doubles. No throw.
          case "num.sameValue":
            return finish(`scr_num_same_value(${arg(0)}, ${arg(1)})`);
          // Intl.NumberFormat("en-US").format / toLocaleString("en-US")
          // with default options (scr_lib.c). +1 string; no throw.
          case "intl.numFormat":
            // +1, or a catchable Range/TypeError (may-throw seed set)
            return finish(`scr_nf_format_num(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "intl.numFormatBig":
            return finish(`scr_nf_format_big(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "intl.numFormatDyn":
            return finish(`scr_nf_format_num_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "intl.numFormatBigDyn":
            return finish(`scr_nf_format_big_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "intl.numFormatEnUs":
            return finish(`scr_intl_num_format_en_us(${arg(0)})`);
          // Intl.DateTimeFormat().resolvedOptions().locale (scr_lib.c):
          // the machine's default locale tag, interned. +1; no throw.
          case "intl.defaultLocale":
            return finish(`scr_intl_default_locale()`);
          // The URL surface (scr_url.c): construction and the two
          // fileURLToPath receiver forms throw catchable TypeErrors
          // (may-throw seed set); the getters are pure reads. Receivers
          // and string args are borrowed; every result is +1.
          // ES symbols (scr_symbol.c — linked exactly when these appear,
          // moduleUsesSymbol). Fresh identities (+1); Symbol.for answers
          // +1 on the registry's interned per-key symbol. None throw.
          case "sym.new":
            return finish(`scr_sym_new(${arg(0)})`);
          case "sym.newTagged":
            return finish(`scr_sym_new_tagged(${arg(0)}, ${arg(1)})`);
          case "sym.newAnonTagged":
            return finish(`scr_sym_new_anon_tagged(${arg(0)})`);
          case "sym.newAnon":
            return finish(`scr_sym_new(NULL)`);
          case "sym.wellKnown":
            return finish(`scr_sym_wellknown(${arg(0)})`);
          case "sym.for":
            return finish(`scr_sym_for(${arg(0)})`);
          case "sym.toString":
            return finish(`scr_sym_to_string(${arg(0)})`);
          // Symbol-keyed properties over a dyn receiver: everything borrowed; the get / key-list results are +1.
          case "sym.dynGet":
            return finish(`scr_dyn_sym_get(${arg(0)}, ${arg(1)})`);
          case "sym.dynAppendSyms":
            return finish(`scr_dyn_sym_append(${arg(0)}, ${arg(1)})`);
          case "sym.dynTag":
            return finish(`scr_dyn_sym_tag(${arg(0)})`);
          case "sym.dynGetOpt":
            return finish(`scr_dyn_sym_get_opt(${arg(0)}, ${arg(1)})`);
          case "sym.dynGetSelf":
            return finish(`scr_dyn_sym_get_self(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.dynSetSelf":
            return finish(`scr_dyn_sym_set_self(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sym.dynSetSelfSloppy":
            return finish(`scr_dyn_sym_set_self_sloppy(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sym.hasAcc":
            return finish(`scr_dyn_sym_has_acc(${arg(0)})`);
          case "sym.isSym":
            return finish(`(${arg(0)}->kind == SCR_DYN_HANDLE && ${arg(0)}->v.handle.tag == SCR_DYNH_SYMBOL)`);
          case "sym.anySet":
            return finish(`scr_dyn_any_set(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sym.anySetSloppy":
            return finish(`scr_dyn_any_set_sloppy(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sym.anyDelete":
            return finish(`scr_dyn_any_delete(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.anyHas":
            return finish(`scr_dyn_any_has(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.anyGetOwnDesc":
            return finish(`scr_dyn_any_get_own_desc(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.dynGetOwnDesc":
            return finish(`scr_dyn_sym_get_own_desc(${arg(0)}, ${arg(1)})`);
          case "sym.anyHasOwn":
            return finish(`scr_dyn_any_has_own(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.anyDefine":
            return finish(`scr_dyn_any_define(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "sym.dynSet":
            return finish(`scr_dyn_sym_set(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.dynSetSloppy":
            return finish(`scr_dyn_sym_set_sloppy(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.dynDeleteSloppy":
            return finish(`scr_dyn_sym_delete_sloppy(${arg(0)}, ${arg(1)})`);
          case "sym.dynHas":
            return finish(`scr_dyn_sym_has(${arg(0)}, ${arg(1)})`);
          case "sym.dynHasOwn":
            return finish(`scr_dyn_sym_has_own(${arg(0)}, ${arg(1)})`);
          case "sym.dynDelete":
            return finish(`scr_dyn_sym_delete(${arg(0)}, ${arg(1)})`);
          case "sym.dynDefine":
            return finish(`scr_dyn_sym_define(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sym.dynOwnKeys":
            return finish(`scr_dyn_sym_own_keys(${arg(0)})`);
          case "sym.dynOwnEnumKeys":
            return finish(`scr_dyn_sym_own_enum_keys(${arg(0)})`);
          case "fn.text":
            return finish(`scr_fn_text(${arg(0)})`);
          case "cr.door":
            return finish(`scr_cr_door_fn(${arg(0)})`);
          case "fn.unbind":
            return finish(`scr_fn_unbind(${arg(0)})`);
          case "sym.desc":
          case "sym.keyFor": {
            // `string | undefined` — the child.stdout pattern with a
            // string arm: the runtime answers a +1 string or NULL.
            if (e.type.kind !== "union") {
              throw new Error(`emitter bug: ${e.fn} result is not a union`);
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
            if (strTag < 0 || undefTag < 0) {
              throw new Error(`emitter bug: ${e.fn} union lacks its arms`);
            }
            const get = e.fn === "sym.desc" ? "scr_sym_desc" : "scr_sym_key_for";
            const raw = E.newTemp(STRING, `${get}(${arg(0)})`);
            E.moveTemp(raw); // ownership passes into the union arm below
            const present = `${uc.newRef(e.type.unionId, strTag, raw.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${raw.name} != NULL ? ${present} : ${absent}`);
          }
          case "url.new":
            return finish(`scr_url_new(${arg(0)})`);
          case "url.newRel":
            return finish(`scr_url_new_rel(${arg(0)}, ${arg(1)})`);
          case "url.protocol":
            return finish(`scr_url_protocol(${arg(0)})`);
          case "url.host":
            return finish(`scr_url_host(${arg(0)})`);
          case "url.origin":
            return finish(`scr_url_origin(${arg(0)})`);
          case "url.hostname":
            return finish(`scr_url_hostname(${arg(0)})`);
          case "url.pathname":
            return finish(`scr_url_pathname(${arg(0)})`);
          case "url.href":
            return finish(`scr_url_href(${arg(0)})`);
          case "url.fileURLToPathUrl":
            return finish(`scr_url_to_path(${arg(0)})`);
          case "url.fileURLToPathStr":
            return finish(`scr_url_str_to_path(${arg(0)})`);
          case "url.pathToFileURL":
          // The win32-target flavor is the SAME entry point (the bridge
          // dispatches by _WIN32) — the distinct name exists for the
          // may-throw seed (the win32 arm's UNC TypeErrors).
          case "url.pathToFileURLWin32":
            return finish(`scr_url_from_path(${arg(0)})`);
          // URLSearchParams (scr_url.c — always linked with the url unit).
          // Constructions come back +1; sp.fromPairs throws Node's
          // ERR_INVALID_TUPLE catchably (may-throw seed set). Mutators are
          // void borrowed-receiver calls; a live view's URL query updates
          // inside the runtime.
          case "sp.new":
            return finish(`scr_sp_new()`);
          case "sp.parse":
            return finish(`scr_sp_parse(${arg(0)})`);
          case "sp.copy":
            return finish(`scr_sp_copy(${arg(0)})`);
          case "sp.fromPairs":
            return finish(`scr_sp_from_pairs(${arg(0)})`);
          case "sp.fromDyn":
            return finish(`scr_sp_from_dyn(${arg(0)})`);
          case "dyn.freezeArr":
            return finish(`scr_dyn_arr_freeze(${arg(0)})`);
          case "arr.freeze":
            return finish(`scr_arr_freeze(${arg(0)})`);
          case "arr.isFrozenNullSafe": {
            // The loop-entry test reads a variable the loop itself may never touch: only a plain local or an initialised global is read (borrowed, no retain, which
            // a NULL would crash); any other receiver answers true, i.e. keeps the loop's per-store tests.
            if (arg(0) === "NULL") return finish("1");
            return finish(`((${arg(0)}) != NULL && (((${arg(0)})->flags & SCR_ARR_FROZEN) != 0))`);
          }
          case "arr.isFrozen":
            // Inline: the guard sits in front of hot stores of a program that freezes an array of this type (ScrArr::flags).
            return finish(`((${arg(0)})->flags & SCR_ARR_FROZEN) != 0`);
          case "arr.frozenFail":
            return finish(`scr_arr_frozen_fail(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "sp.with":
            return finish(`scr_sp_with(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "url.searchParams":
            return finish(`scr_url_search_params(${arg(0)})`);
          case "url.search":
            return finish(`scr_url_search(${arg(0)})`);
          case "url.hash":
            return finish(`scr_url_hash(${arg(0)})`);
          case "url.port":
            return finish(`scr_url_port(${arg(0)})`);
          case "url.username":
            return finish(`scr_url_username(${arg(0)})`);
          case "url.password":
            return finish(`scr_url_password(${arg(0)})`);
          case "url.setProtocol":
            return finish(`scr_url_set_protocol(${arg(0)}, ${arg(1)})`);
          case "url.setPart":
            return finish(`scr_url_set_part(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sp.get": {
            // `string | null` — the sym.desc pattern with a null arm: the
            // runtime answers a +1 string or NULL.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: sp.get result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (strTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: sp.get union lacks its arms");
            }
            const raw = E.newTemp(STRING, `scr_sp_get(${arg(0)}, ${arg(1)})`);
            E.moveTemp(raw); // ownership passes into the union arm below
            const present = `${uc.newRef(e.type.unionId, strTag, raw.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${raw.name} != NULL ? ${present} : ${absent}`);
          }
          case "sp.getAll":
            return finish(`scr_sp_get_all(${arg(0)}, ${arg(1)})`);
          case "sp.append":
            return finish(`scr_sp_append(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sp.set":
            return finish(`scr_sp_set(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sp.delete":
            return finish(`scr_sp_delete(${arg(0)}, ${arg(1)})`);
          case "sp.deleteValue":
            return finish(`scr_sp_delete_value(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sp.has":
            return finish(`scr_sp_has(${arg(0)}, ${arg(1)})`);
          case "sp.hasValue":
            return finish(`scr_sp_has_value(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "sp.sort":
            return finish(`scr_sp_sort(${arg(0)})`);
          case "sp.size":
            return finish(`scr_sp_size(${arg(0)})`);
          case "sp.toString":
            return finish(`scr_sp_to_string(${arg(0)})`);
          case "sp.keyAt":
            return finish(`scr_sp_key_at(${arg(0)}, ${arg(1)})`);
          case "sp.valAt":
            return finish(`scr_sp_val_at(${arg(0)}, ${arg(1)})`);
          // node:querystring (scr_qs.c — linked exactly when parse/
          // stringify/unescape appear, moduleUsesQs). escape IS the
          // component encoder (Node's qsEscape set equals
          // encodeURIComponent's), so it emits the always-linked codec
          // and never pulls the unit. Borrow; string results +1; no throw.
          case "qs.escape":
            return finish(`scr_str_encode_uri_component(${arg(0)})`);
          case "qs.unescape":
            return finish(`scr_qs_unescape(${arg(0)})`);
          case "qs.stringify":
            return finish(`scr_qs_stringify(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "qs.parse": {
            // The ParsedUrlQuery dictionary: a fresh pure-index-signature
            // record whose overflow map the runtime scan fills
            // (scr_qs_parse_into groups repeats into string[] buckets).
            // The frontend verified the shape (lowerQuerystringParseCall);
            // lookups here only guard emitter bugs. Args: qs, sep, eq,
            // maxKeys.
            if (e.type.kind !== "record") throw new Error("emitter bug: qs.parse result is not a record");
            const dictShape = E.recordsById.get(e.type.shapeId);
            const iv = dictShape?.indexValue;
            if (!dictShape || iv?.kind !== "union") throw new Error("emitter bug: qs.parse dict shape");
            const ivDef = E.unionsById.get(iv.unionId);
            const strTag = ivDef?.arms.findIndex((a) => a.kind === "string") ?? -1;
            const arrTag = ivDef?.arms.findIndex((a) => a.kind === "array") ?? -1;
            if (strTag < 0 || arrTag < 0) throw new Error("emitter bug: qs.parse index union lacks its arms");
            const dict = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
            E.line(
              `scr_qs_parse_into(${dict.name}->${OVERFLOW_MEMBER}, ${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${strTag}, ${arrTag});${E.srcComment(e.loc)}`,
            );
            return dict;
          }
          // Stats (scr_lib.c): statSync throws like the other sync fs
          // calls; the getters are pure reads.
          case "fs.openSync":
            // Throws Node-shaped fs errors (may-throw seed set); the fd
            // comes back as f64.
            return finish(`scr_fs_open(${arg(0)}, ${arg(1)})`);
          case "fs.readSync":
            return finish(`scr_fs_read_sync(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fs.closeSync":
            return finish(`scr_fs_close(${arg(0)})`);
          // The fs-backed stream pair (scr_stream.c): never throws — an
          // open(2) failure rides the stream's 'error' event on a later
          // turn, exactly like Node's asynchronous open.
          case "fs.readStream":
            return finish(`scr_fs_read_stream(${arg(0)})`);
          case "fs.writeStream":
            return finish(`scr_fs_write_stream(${arg(0)})`);
          // The options forms DO throw (the start/end/highWaterMark/mode
          // validation Node runs in the constructor), so unlike the pair
          // above they carry the may-throw seed.
          case "fs.readStreamOpts":
            return finish(
              `scr_fs_read_stream_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${arg(8)}, ${arg(9)})`,
            );
          case "fs.writeStreamOpts":
            return finish(
              `scr_fs_write_stream_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${arg(8)}, ${arg(9)})`,
            );
          case "fs.watch":
            // Throws Node-shaped fs errors when the path won't open
            // (may-throw seed set). An open watcher holds the loop:
            // usesTimers.
            E.usesTimers = true;
            return finish(`scr_fs_watch(${arg(0)}, NULL, NULL)`);
          case "fs.watchCb": {
            // The callback MOVES into the watcher's registry; the adapter
            // is runtime-provided per listener shape (zero-param, or the
            // eventType string).
            E.usesTimers = true;
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: fs.watchCb callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_watch_thunk0" : "scr_watch_thunk_event";
            return finish(`scr_fs_watch(${arg(0)}, ${cb.name}, &${adapter})`);
          }
          case "crypto.x509Fingerprint":
            // Throws Node's PEM error on unparseable input (may-throw).
            return finish(`scr_crypto_x509_fingerprint(${arg(0)})`);
          case "crypto.x509FingerprintStr":
            return finish(`scr_crypto_x509_fingerprint_str(${arg(0)})`);
          case "crypto.x509ValidFrom":
            // The Validity walk shares the fingerprint's PEM contract
            // (may-throw); the string is Node's ASN1_TIME_print shape.
            return finish(`scr_crypto_x509_valid_from(${arg(0)})`);
          case "crypto.x509ValidFromStr":
            return finish(`scr_crypto_x509_valid_from_str(${arg(0)})`);
          case "crypto.x509ValidTo":
            return finish(`scr_crypto_x509_valid_to(${arg(0)})`);
          case "crypto.x509ValidToStr":
            return finish(`scr_crypto_x509_valid_to_str(${arg(0)})`);
          case "abort.timeout":
            return finish(`scr_abort_signal_timeout(${arg(0)})`);
          case "abort.any":
            return finish(`scr_abort_signal_any(${arg(0)})`);
          case "abort.newController":
            return finish(`scr_abort_controller_new()`);
          case "abort.signal":
            return finish(`scr_abort_controller_signal(${arg(0)})`);
          case "abort.abort":
            return finish(`scr_abort_controller_abort(${arg(0)}, NULL)`);
          // Cannot leave an exception pending: a throwing listener is
          // reported as uncaught inside the runtime, not propagated.
          // The reason is BORROWED: the runtime retains it into the
          // signal's slot, which is what keeps signal.reason === the very
          // object the caller passed, and .code with it.
          case "abort.abortReason":
            return finish(`scr_abort_controller_abort(${arg(0)}, ${arg(1)})`);
          case "abort.aborted":
            return finish(`scr_abort_signal_aborted(${arg(0)})`);
          case "abort.throwIfAborted":
            return finish(`scr_abort_signal_throw_if_aborted(${arg(0)})`);
          case "abort.reason":
            return finish(`scr_abort_signal_reason(${arg(0)})`);
          // The listener closure MOVES into the signal's vector (the
          // scr_net_ls_add contract), so the temp is not released here.
          // A repeat of the same callback releases it right back — the
          // runtime owns that decision, not the emitter.
          case "abort.on": {
            const cb = args[1]!;
            E.moveTemp(cb);
            return finish(`scr_abort_signal_add(${arg(0)}, ${cb.name}, ${arg(2)})`);
          }
          // removeEventListener BORROWS: it finds the entry by pointer
          // identity and releases the vector's OWN reference.
          case "abort.off":
            return finish(`scr_abort_signal_off(${arg(0)}, ${arg(1)})`);
          // The Event-taking listener: the closure MOVES in like abort.on's
          // (its ABI is (closure, event)); the fourth argument is Node's
          // kResistStopPropagation.
          case "abort.onEv": {
            const cb = args[1]!;
            E.moveTemp(cb);
            return finish(`scr_abort_signal_add_ev(${arg(0)}, ${cb.name}, ${arg(2)}, ${arg(3)})`);
          }
          // ── the static fetch surface (scr_fetch_static.c) ──────────
          // The call never throws: an unparsable URL, a bad scheme and an
          // already-aborted signal all answer an already-REJECTED
          // promise, which is where Node puts every one of them. So these
          // are plain `finish` rows, not fallibleTemp ones.
          // The `body_text` argument carries whether the body was
          // WRITTEN as a string: fetch derives content-type
          // text/plain;charset=UTF-8 from a string BodyInit and derives
          // nothing from a BufferSource, and the distinction cannot
          // survive the encoding to bytes on its own. The lowering
          // records it in the entry-point name.
          case "fetch.go":
            return finish(`scr_fetch_start(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL, false, NULL)`);
          case "fetch.goBody":
            return finish(`scr_fetch_start(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, NULL)`);
          case "fetch.goSignal":
            return finish(`scr_fetch_start(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL, false, ${arg(3)})`);
          case "fetch.goBodySignal":
            return finish(`scr_fetch_start(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          // The RequestInit VALUE, with the same four-way presence split
          // as the call entry points above and for the same reason.
          case "fetch.initNew":
            return finish(`scr_fetch_init_new(${arg(0)}, ${arg(1)}, NULL, false, NULL)`);
          case "fetch.initNewBody":
            return finish(`scr_fetch_init_new(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, NULL)`);
          case "fetch.initNewSignal":
            return finish(`scr_fetch_init_new(${arg(0)}, ${arg(1)}, NULL, false, ${arg(2)})`);
          case "fetch.initNewBodySignal":
            return finish(`scr_fetch_init_new(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "fetch.goInit":
            return finish(`scr_fetch_start_init(${arg(0)}, ${arg(1)})`);
          case "fetch.goInitOpt": {
            const t = e.args[1]!.type;
            if (t.kind !== "union") {
              throw new Error("emitter bug: fetch.goInitOpt init is not a union");
            }
            const def = E.unionsById.get(t.unionId);
            const tag = def ? def.arms.findIndex((a) => a.kind === "requestInit") : -1;
            return finish(`scr_fetch_start_init_opt(${arg(0)}, ${arg(1)}, ${tag})`);
          }
          case "fetch.goUnion":
          case "fetch.goUnionInit": {
            const t = e.args[0]!.type;
            if (t.kind !== "union") {
              throw new Error(`emitter bug: ${e.fn} input is not a union`);
            }
            const def = E.unionsById.get(t.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const urlTag = def ? def.arms.findIndex((a) => a.kind === "url") : -1;
            const init = e.fn === "fetch.goUnionInit" ? arg(1) : "NULL";
            return finish(`scr_fetch_start_union(${arg(0)}, ${strTag}, ${urlTag}, ${init})`);
          }
          case "fetch.goValue": {
            // The value form's two arguments are the ambient signature's
            // unions; the arm tags are read off the union DEFINITION here
            // (headers.get's rule) rather than assumed, so a program whose
            // union interned in another order still dispatches right.
            const tagOf = (t: IrType, kind: string): number => {
              if (t.kind !== "union") return -1;
              const def = E.unionsById.get(t.unionId);
              return def ? def.arms.findIndex((a) => a.kind === kind) : -1;
            };
            const inT = e.args[0]!.type;
            const initT = e.args[1]!.type;
            const strTag = inT.kind === "string" ? -2 : tagOf(inT, "string");
            const urlTag = inT.kind === "url" ? -2 : tagOf(inT, "url");
            const initTag = initT.kind === "requestInit" ? -2 : tagOf(initT, "requestInit");
            if (strTag === -2 || urlTag === -2 || initTag === -2) {
              throw new Error("emitter bug: fetch.goValue argument is not a union");
            }
            return finish(
              `scr_fetch_start_value(${arg(0)}, ${strTag}, ${urlTag}, ${arg(1)}, ${initTag})`,
            );
          }
          case "fetch.initDynDispatch":
            return finish(`scr_fetch_init_with_dyn_dispatch(${arg(0)}, ${arg(1)})`);
          case "fetch.initRedirect":
            return finish(`scr_fetch_init_with_redirect(${arg(0)}, ${arg(1)})`);
          case "fetch.initDispatch": {
            // The dispatcher's own `dispatch` member, read off the record
            // through the ordinary recordGet the lowering built -- the C
            // signature that member is CALLED through is the pair of
            // integer constants beside it, proved by dispatcherCallPlan.
            // Read off the numLit nodes rather than emitted as doubles:
            // the runtime takes ints, and `0.0` in an int slot is a
            // conversion nobody meant to write.
            const kindOf = (i: number): number => {
              const a = e.args[i]!;
              if (a.kind !== "numLit") throw new Error("emitter bug: fetch.initDispatch kind is not a literal");
              return a.value | 0;
            };
            return finish(
              `scr_fetch_init_with_dispatch(${arg(0)}, ${arg(1)}, ${kindOf(2)}, ${kindOf(3)})`,
            );
          }
          case "fetch.headersNorm":
            return finish(`scr_fetch_headers_normalize(${arg(0)})`);
          case "fetch.headersFromDyn":
            return finish(`scr_fetch_headers_from_dyn(${arg(0)})`);
          case "resp.ok":
            return finish(`scr_response_ok(${arg(0)})`);
          case "resp.status":
            return finish(`scr_response_status(${arg(0)})`);
          case "resp.statusText":
            return finish(`scr_response_status_text(${arg(0)})`);
          case "resp.url":
            return finish(`scr_response_url(${arg(0)})`);
          case "resp.redirected":
            return finish(`scr_response_redirected(${arg(0)})`);
          case "resp.bodyUsed":
            return finish(`scr_response_body_used(${arg(0)})`);
          case "resp.headers":
            return finish(`scr_response_headers(${arg(0)})`);
          // The four body consumers THROW on a second read (Node's
          // synchronous TypeError, not a rejection), so each is a
          // fallibleTemp: the emitted pending check is what turns the
          // runtime's NULL into the program's catchable throw.
          case "resp.text":
            return E.fallibleTemp(e.type, `scr_response_text(${arg(0)})`);
          case "resp.json":
            return E.fallibleTemp(e.type, `scr_response_json(${arg(0)})`);
          case "resp.arrayBuffer":
            return E.fallibleTemp(e.type, `scr_response_array_buffer(${arg(0)})`);
          case "resp.bytes":
            return E.fallibleTemp(e.type, `scr_response_bytes(${arg(0)})`);
          case "webstream.locked":
            return finish(`scr_web_stream_locked(${arg(0)})`);
          case "webstream.cancel":
            return finish(`scr_web_stream_cancel(${arg(0)})`);
          case "webstream.getReader":
            return E.fallibleTemp(e.type, `scr_web_stream_get_reader(${arg(0)})`);
          case "webreader.read":
            return finish(`scr_web_reader_read(${arg(0)})`);
          case "webreader.releaseLock":
            return finish(`scr_web_reader_release_lock(${arg(0)})`);
          case "webreader.cancel":
            return finish(`scr_web_reader_cancel(${arg(0)})`);
          case "webreader.closed":
            return finish(`scr_web_reader_closed(${arg(0)})`);
          case "resp.body": {
            // `ReadableStream | null`: headers.get's row over a handle.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: resp.body result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const streamTag = def ? def.arms.findIndex((a) => a.kind === "webStream") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (streamTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: resp.body union lacks its arms");
            }
            const raw = E.newTemp(WEBSTREAM_T, `scr_response_body(${arg(0)})`);
            E.moveTemp(raw);
            const present = `${uc.newRef(e.type.unionId, streamTag, raw.name, `&scr_response_retain_v`, `&scr_response_release_v`, `&scr_response_trace_v`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return finish(`(${raw.name} != NULL ? ${present} : ${absent})`);
          }
          case "headers.get": {
            // `string | null` — sp.get's row exactly: the runtime answers
            // a +1 string or NULL, and NULL takes the null arm.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: headers.get result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (strTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: headers.get union lacks its arms");
            }
            const raw = E.newTemp(STRING, `scr_fetch_headers_get(${arg(0)}, ${arg(1)})`);
            E.moveTemp(raw); // ownership passes into the union arm below
            const present = `${uc.newRef(e.type.unionId, strTag, raw.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${raw.name} != NULL ? ${present} : ${absent}`);
          }
          case "headers.has":
            return finish(`scr_fetch_headers_has(${arg(0)}, ${arg(1)})`);
          case "watcher.close":
            E.line(`scr_watcher_close(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "fs.statSync":
            return finish(`scr_fs_stat(${arg(0)})`);
          case "stats.isSymbolicLink":
            return finish(`scr_stats_is_symlink(${arg(0)})`);
          case "stats.mtimeMs":
            return finish(`scr_stats_mtime_ms(${arg(0)})`);
          case "stats.mode":
            return finish(`scr_stats_mode(${arg(0)})`);
          case "stats.date":
            return finish(`scr_stats_date_of(${arg(0)}, ${arg(1)})`);
          case "stats.field":
            return finish(`scr_stats_field(${arg(0)}, ${arg(1)})`);
          case "stats.isType":
            return finish(`scr_stats_is_type(${arg(0)}, ${arg(1)})`);
          case "stats.isFile":
            return finish(`scr_stats_is_file(${arg(0)})`);
          case "stats.isDirectory":
            return finish(`scr_stats_is_dir(${arg(0)})`);
          case "stats.size":
            return finish(`scr_stats_size(${arg(0)})`);
          // child_process.spawnSync (scr_child.c): blocks until the child
          // is reaped — NEVER throws (spawn failure is data: status null,
          // empty outputs). cmd and args are borrowed; the result is +1.
          case "cp.spawnSync":
            return finish(`scr_spawn_sync(${arg(0)}, ${arg(1)})`);
          case "cp.spawnSyncOpts":
            // The options form: timeout/killSignal/stdio modes. Same
            // never-throws contract — timeout and spawn failure are data
            // on the result (error/signal), exactly Node's spawnSync.
            return finish(
              `scr_spawn_sync_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`,
            );
          case "cp.spawnSyncStdioStr":
            // The runtime maps the type-proven "pipe"/"ignore"/"inherit"
            // string to the three modes; same never-throws contract.
            return finish(
              `scr_spawn_sync_stdio_str(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`,
            );
          case "cp.execSync":
            // Throws Node's exec errors; the +1 stdout result must join
            // the frame BEFORE the pending check (fallibleTemp) so an
            // unwind releases the NULL dummy harmlessly.
            return E.fallibleTemp(
              e.type,
              `scr_exec_sync(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${arg(8)}, ${arg(9)}, ${arg(10)})`,
            );
          case "cp.execCapture":
            // The promisified-execFile core: throws Node's ASYNC exec
            // errors (the interned async helper's fiber makes them the
            // rejection); +1 spawnRes result, same fallible discipline.
            return E.fallibleTemp(
              e.type,
              `scr_exec_capture(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`,
            );
          case "spawnRes.status": {
            // The `number | null` union, constructed type-directedly like
            // process.envGet: the exit code wraps the f64 arm; signal
            // death and spawn failure yield the interned null-arm
            // instance (the runtime exposes a has_status flag + code).
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: spawnRes.status result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const f64Tag = def ? def.arms.findIndex((a) => a.kind === "f64") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (f64Tag < 0 || nullTag < 0) {
              throw new Error("emitter bug: spawnRes.status union lacks its arms");
            }
            const present = `${uc.newF64(e.type.unionId, f64Tag, `scr_spawn_res_status(${arg(0)})`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(
              e.type,
              `scr_spawn_res_has_status(${arg(0)}) ? ${present} : ${absent}`,
            );
          }
          case "spawnRes.stdout":
            return finish(`scr_spawn_res_stdout(${arg(0)})`);
          case "spawnRes.stderr":
            return finish(`scr_spawn_res_stderr(${arg(0)})`);
          case "spawnRes.hasOutput":
            return finish(`scr_spawn_res_has_output(${arg(0)})`);
          case "spawnRes.signal": {
            // The `string | null` union (the termination signal's name,
            // null for a normal exit or spawn failure) — the has/get pair
            // wrapped type-directedly like spawnRes.status.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: spawnRes.signal result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (strTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: spawnRes.signal union lacks its arms");
            }
            const sv = E.newTemp(
              STRING,
              `scr_spawn_res_has_signal(${arg(0)}) ? scr_spawn_res_signal(${arg(0)}) : NULL`,
            );
            E.moveTemp(sv); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, strTag, sv.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${sv.name} ? ${present} : ${absent}`);
          }
          case "spawnRes.error": {
            // The `Error | undefined` union, the envGet convention: a
            // spawn failure hands back a fresh +1 %Error (ownership moves
            // into the union box); otherwise the interned undefined arm.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: spawnRes.error result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const errTag = def ? def.arms.findIndex((a) => a.kind === "object" && a.className === "%Error") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (errTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: spawnRes.error union lacks its arms");
            }
            const errT: IrType = { kind: "object", className: "%Error" };
            const ev = E.newTemp(errT, `scr_spawn_res_error(${arg(0)})`);
            E.moveTemp(ev); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, errTag, ev.name, `&scr_error_retain_v`, `&scr_error_release_v`, E.traceArgC(errT))}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${ev.name} ? ${present} : ${absent}`);
          }
          case "child.pid":
          case "child.exitCode": {
            // pid: `number | undefined` (undefined = spawn failure);
            // exitCode: `number | null` (null while running / signal
            // death) — the spawnRes.status construction over the has/get
            // runtime pairs.
            if (e.type.kind !== "union") {
              throw new Error(`emitter bug: ${e.fn} result is not a union`);
            }
            const def = E.unionsById.get(e.type.unionId);
            const wantUnit = e.fn === "child.pid" ? "undefinedT" : "nullT";
            const f64Tag = def ? def.arms.findIndex((a) => a.kind === "f64") : -1;
            const unitTag = def ? def.arms.findIndex((a) => a.kind === wantUnit) : -1;
            if (f64Tag < 0 || unitTag < 0) {
              throw new Error(`emitter bug: ${e.fn} union lacks its arms`);
            }
            const has = e.fn === "child.pid" ? "scr_child_has_pid" : "scr_child_has_exit_code";
            const get = e.fn === "child.pid" ? "scr_child_pid" : "scr_child_exit_code";
            const present = `${uc.newF64(e.type.unionId, f64Tag, `${get}(${arg(0)})`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, unitTag);
            return E.newTemp(e.type, `${has}(${arg(0)}) ? ${present} : ${absent}`);
          }
          case "child.stdout":
          case "child.stderr": {
            // `Readable | null` — the child.pid pattern with a REF arm:
            // the runtime answers a +1 stream handle or NULL (not piped).
            if (e.type.kind !== "union") {
              throw new Error(`emitter bug: ${e.fn} result is not a union`);
            }
            const def = E.unionsById.get(e.type.unionId);
            const streamTag = def ? def.arms.findIndex((a) => a.kind === "childStream") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (streamTag < 0 || nullTag < 0) {
              throw new Error(`emitter bug: ${e.fn} union lacks its arms`);
            }
            const get = e.fn === "child.stdout" ? "scr_child_stdout" : "scr_child_stderr";
            const raw = E.newTemp(CHILDSTREAM_T, `${get}(${arg(0)})`);
            E.moveTemp(raw); // ownership passes into the union arm below
            const present = `${uc.newRef(e.type.unionId, streamTag, raw.name, `&scr_child_stream_retain_v`, `&scr_child_stream_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${raw.name} != NULL ? ${present} : ${absent}`);
          }
          case "stream.onData": {
            // The callback MOVES into the stream's listener registry; the
            // adapter is per callback shape — runtime-provided for the
            // zero-param and Buffer forms, emitted per union for the
            // `Buffer | string` chunk (the chunk wraps at its Buffer arm).
            E.usesTimers = true; // a flowing stream holds the loop
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: stream.onData callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const param = cbT.params[0];
            const adapter =
              param === undefined
                ? "scr_child_stream_thunk0"
                : param.kind === "union"
                  ? E.childDataThunkFor(param)
                  : "scr_child_stream_thunk_bytes";
            E.line(
              `scr_child_stream_on_data(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`,
            );
            // Node's `this`: the receiver, +1 (the borrowed receiver is retained).
            if (e.type.kind === "void") return { name: "", type: e.type };
            return E.newTemp(e.type, `scr_child_stream_retain(${arg(0)})`);
          }
          case "stream.onEnd": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_child_stream_on_end(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            // Node's `this`: the receiver, +1 (the borrowed receiver is retained).
            if (e.type.kind === "void") return { name: "", type: e.type };
            return E.newTemp(e.type, `scr_child_stream_retain(${arg(0)})`);
          }
          case "procStream.write":
            // The receiver IS the fd scalar; dispatches onto the exact
            // promptly-submitted stdout/stderr paths (ordering identical).
            return finish(`scr_proc_stream_write(${arg(0)}, ${arg(1)})`);
          case "child.killed":
            return finish(`scr_child_killed(${arg(0)})`);
          case "child.kill":
            // Throws the Unknown-signal TypeError on bad names (may-throw).
            return finish(`scr_child_kill(${arg(0)}, ${arg(1)})`);
          case "child.killNum":
            return finish(`scr_child_kill_num(${arg(0)}, ${arg(1)})`);
          case "child.unref":
            return finish(`scr_child_unref(${arg(0)})`);
          // child_process.spawn (scr_child.c + the event loop): the child
          // starts NOW (posix_spawnp); the loop reaps it and fires its
          // listeners. Never throws — spawn failure defers to "error".
          case "cp.spawn":
            E.usesTimers = true; // the loop must run to reap the child
            return finish(`scr_spawn(${arg(0)}, ${arg(1)})`);
          case "cp.spawnOpts":
            // The options form: per-slot stdio (ignore/inherit/fd — the
            // fds dup2 into the child), detached (setsid), env
            // replacement, cwd. Same loop/reap story as cp.spawn.
            E.usesTimers = true;
            return finish(
              `scr_spawn_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${arg(8)}, ${arg(9)}, ${arg(10)})`,
            );
          case "child.onExit": {
            // The callback MOVES into the child's registry; the third
            // ingredient is the ADAPTER — emitted per callback shape,
            // because the `number | null` union's tags are program data
            // (a zero-param listener gets the runtime's ignoring thunk).
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: child.onExit callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0
                ? "scr_child_exit_thunk0"
                : cbT.params.length === 1
                  ? E.childExitThunkFor(cbT.params[0]!)
                  : E.childExitThunkFor2(cbT.params[0]!, cbT.params[1]!);
            E.line(
              `scr_child_on_exit(${arg(0)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`,
            );
            return { name: "", type: e.type };
          }
          // node:net (scr_net.c + the loop's net hook — linked only when
          // these appear on the IR). Receivers and data are borrowed;
          // CALLBACKS MOVE into the handle's registry (released at
          // settlement). listen/connect make the loop live: usesTimers.
          case "net.createServer":
            return finish(`scr_net_create_server(NULL, NULL)`);
          case "net.createServerCb": {
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: net.createServerCb handler not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_net_conn_thunk0" : "scr_net_conn_thunk_sock";
            return finish(`scr_net_create_server(${cb.name}, &${adapter})`);
          }
          case "net.listen":
            E.usesTimers = true; // a listening server holds the loop open
            E.line(`scr_net_listen(${arg(0)}, ${arg(1)}, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.listenCb": {
            E.usesTimers = true;
            const cb = args[2]!;
            E.moveTemp(cb);
            E.line(`scr_net_listen(${arg(0)}, ${arg(1)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.listenNode":
            E.usesTimers = true;
            return stmt(`scr_net_listen_node(${args.map((a) => a.name).join(", ")})`);
          case "net.listenOpts":
            E.usesTimers = true;
            E.line(`scr_net_listen_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.listenOptsCb": {
            E.usesTimers = true;
            // The callback slot may be the `(() => void) | undefined`
            // optional-binding union: unwrap to a nullable closure (the
            // createSecureServerSni pattern).
            const cbT = e.args[4]!.type;
            let cbExpr: string;
            if (cbT.kind === "func") {
              const cb = args[4]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
            } else {
              if (cbT.kind !== "union") throw new Error("emitter bug: net.listenOptsCb callback shape");
              const def = E.unionsById.get(cbT.unionId);
              const funcTag = def ? def.arms.findIndex((a) => a.kind === "func") : -1;
              if (funcTag < 0) throw new Error("emitter bug: net.listenOptsCb union lacks its func arm");
              const u = args[4]!;
              const t = E.newTemp(
                def!.arms[funcTag]!,
                `${uc.tag(u, u.name)} == ${funcTag} ? scr_closure_retain((ScrClosure *)${uc.peek(u, u.name)}) : NULL`,
              );
              E.moveTemp(t);
              cbExpr = t.name;
            }
            E.line(`scr_net_listen_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${cbExpr});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.serverPort":
            return finish(`scr_net_server_port(${arg(0)})`);
          case "net.serverListening":
            return finish(`scr_net_server_listening(${arg(0)})`);
          case "net.serverAddress": {
            // The AddressInfo record from the three runtime reads (the
            // dgram.address materialization; none of these throw).
            if (e.type.kind !== "record") throw new Error("emitter bug: net.serverAddress result is not a record");
            const ip = E.newTemp(STRING, `scr_net_server_addr_ip(${arg(0)})`);
            const rec = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
            E.moveTemp(ip);
            E.line(`${rec.name}->${mangleField("address")} = ${ip.name};`);
            E.line(`${rec.name}->${mangleField("family")} = scr_net_server_addr_family(${arg(0)});`);
            E.line(`${rec.name}->${mangleField("port")} = scr_net_server_port(${arg(0)});`);
            return rec;
          }
          case "net.serverClose":
            E.line(`scr_net_server_close(${arg(0)}, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.serverCloseCb": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_server_close(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.serverCloseBind": {
            // The bound REAL close as a value: an emitted adapter behind
            // a fresh closure whose one env slot holds the +1 server.
            if (e.type.kind !== "func") throw new Error("emitter bug: net.serverCloseBind result not a func");
            const fnSym = E.closeBindThunkFor(e.type.params[0]!, e.type.ret.kind === "netServer");
            const bound = E.newTemp(e.type, `scr_closure_new((void *)&${fnSym}, 1)`);
            E.line(`${bound.name}->caps[0] = scr_box_new_obj(&scr_net_server_retain_v, &scr_net_server_release_v, NULL);`);
            E.line(`scr_box_set_ref(${bound.name}->caps[0], scr_net_server_retain(${arg(0)}));`);
            return bound;
          }
          case "net.serverSetCloseOverride": {
            // The override MOVES into the server's slot behind the
            // emitted zero-arg wrapper (the runtime can't build the
            // callback union — tags are program data).
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: close override not a func");
            const wrapSym = E.closeOverrideWrapFor(cbT.params[0]!, cbT.ret.kind === "netServer");
            const cb = args[1]!;
            E.moveTemp(cb); // ownership moves into the wrapper's env box
            const wrap = E.newTemp(e.args[1]!.type, `scr_closure_new((void *)&${wrapSym}, 1)`);
            E.line(`${wrap.name}->caps[0] = scr_box_new(SCR_BOX_FUNC);`);
            E.line(`scr_box_set_ref(${wrap.name}->caps[0], ${cb.name});`);
            E.moveTemp(wrap); // and the wrapper moves into the server's slot
            E.line(`scr_net_server_set_close_override(${arg(0)}, ${wrap.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.serverOnError":
          case "net.sockOnError": {
            // The child %Error adapters fit exactly (message → %Error).
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} callback not a func`);
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            const fn = e.fn === "net.serverOnError" ? "scr_net_server_on_error" : "scr_net_sock_on_error";
            E.line(`${fn}(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.serverOnClose": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_server_on_close(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.agentLike":
            return finish(`scr_http_agent_like_value(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http.clientEvents":
            return finish(`scr_http_client_events(${arg(0)})`);
          case "http.clientAssignSocket":
            E.line(`scr_http_client_assign_socket(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientOnSocket":
          case "net.serverOnConnection":
          case "net.serverOnSecureConnection": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} callback not a func`);
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_net_conn_thunk0" : "scr_net_conn_thunk_sock";
            const entry = e.fn === "http.clientOnSocket" ? "scr_http_client_on_socket"
              : e.fn === "net.serverOnConnection"
              ? "scr_net_server_on_connection"
              : "scr_net_server_on_secure_connection";
            E.line(`${entry}(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.connect":
            E.usesTimers = true; // a connecting/open socket holds the loop open
            return finish(`scr_net_connect(${arg(0)}, ${arg(1)}, NULL)`);
          case "net.sockConnectAny":
            E.usesTimers = true;
            return finish(`scr_net_sock_connect_any(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "net.connectDyn":
            E.usesTimers = true;
            return finish(`scr_net_connect_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.connectTimed":
            // createConnection({ timeout }): the delay validates before the dial.
            E.usesTimers = true;
            return finish(`scr_net_connect_timed(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL)`);
          case "net.connectTimedCb": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            return finish(`scr_net_connect_timed(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name})`);
          }
          case "net.connectAttempt":
            // The validated autoSelectFamilyAttemptTimeout form: Node's
            // range ladder runs first, the dial follows.
            E.usesTimers = true;
            return finish(`scr_net_connect_attempt(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.connectCb": {
            E.usesTimers = true;
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_net_connect(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "net.connectLookup": {
            // The caller-resolver dial: the runtime invokes the lookup
            // closure with (hostname, dyn undefined, answer-closure); the
            // answer closure's fn is the emitted per-shape thunk (its
            // union tag and record field are program data — the SNI
            // pattern). The lookup moves in.
            E.usesTimers = true;
            const lookupT = e.args[2]!.type;
            if (lookupT.kind !== "func" || lookupT.params[2]?.kind !== "func") {
              throw new Error("emitter bug: net.connectLookup resolver shape (frontend must fence)");
            }
            const thunk = E.netLookupAnswerThunkFor(lookupT.params[2]);
            const lookup = args[2]!;
            E.moveTemp(lookup);
            return finish(`scr_net_connect_lookup(${arg(0)}, ${arg(1)}, ${lookup.name}, (void *)&${thunk})`);
          }
          case "net.sockWrite":
            E.line(`scr_net_sock_write_str(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockWriteBytes":
            E.line(`scr_net_sock_write_bytes(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockEnd":
            E.line(`scr_net_sock_end(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockEndStr":
            E.line(`scr_net_sock_end_str(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockEndBytes":
            E.line(`scr_net_sock_end_bytes(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockWriteDyn":
            return stmt(`scr_net_sock_write_dynv(${arg(0)}, ${arg(1)})`);
          case "net.sockEndDyn":
            return stmt(`scr_net_sock_end_dynv(${arg(0)}, ${arg(1)})`);
          case "net.sockDestroyErr":
            E.line(`scr_net_sock_destroy_errv(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockDestroy":
            E.line(`scr_net_sock_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockPause":
            return finish(`scr_net_sock_pause(${arg(0)})`);
          case "net.sockResume":
            return finish(`scr_net_sock_resume(${arg(0)})`);
          case "net.sockNew":
            // an unconnected socket's queued 'close' needs the loop to run
            E.usesTimers = true;
            return finish(`scr_net_sock_idle_new()`);
          case "net.sockOption":
            return finish(`scr_net_sock_option(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.blockListNew":
            return finish(`scr_net_blocklist_new()`);
          case "net.isBlockList":
            return finish(`scr_net_blocklist_is(${arg(0)})`);
          case "net.sockBlockList":
            return finish(`scr_net_sock_block_list(${arg(0)}, ${arg(1)})`);
          case "net.serverBlockList":
            return finish(`scr_net_server_block_list(${arg(0)}, ${arg(1)})`);
          case "net.sockSetSide":
            return finish(`scr_net_sock_set_side(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.sockConnect":
            E.usesTimers = true; // a dialed socket holds the loop open
            return finish(`scr_net_sock_connect(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.sockConnectCb": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            return finish(`scr_net_sock_connect_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name})`);
          }
          case "net.sockSetKeepAlive":
            return finish(`scr_net_sock_set_keepalive(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.sockRef":
            return finish(`scr_net_sock_ref(${arg(0)})`);
          case "net.sockUnref":
            return finish(`scr_net_sock_unref(${arg(0)})`);
          case "net.serverSetTimeout":
            return finish(`scr_net_server_set_timeout_ret(${arg(0)}, ${arg(1)}, NULL)`);
          case "net.serverSetTimeoutOn": {
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_net_server_set_timeout_ret(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "http.serverKeepAlive":
            return finish(`scr_http_server_keepalive_new_ret(${arg(0)}, ${arg(1)})`);
          case "net.serverKeepAliveSet":
            return finish(`scr_net_server_keepalive_set_ret(${arg(0)}, ${arg(1)})`);
          case "net.serverKeepAliveGet":
            return finish(`scr_net_server_keepalive_get(${arg(0)})`);
          case "net.serverTimeoutGet":
            return finish(`scr_net_server_timeout_get(${arg(0)})`);
          case "net.serverRef":
            return finish(`scr_net_server_ref(${arg(0)})`);
          case "net.serverUnref":
            return finish(`scr_net_server_unref(${arg(0)})`);
          case "net.sockSetNoDelay":
            return finish(`scr_net_sock_set_nodelay(${arg(0)}, ${arg(1)})`);
          case "net.sockDestroySoon":
            E.line(`scr_net_sock_destroy_soon(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockBytesWritten":
            return finish(`scr_net_sock_bytes_written(${arg(0)})`);
          case "net.sockReadable":
            return finish(`scr_net_sock_readable(${arg(0)})`);
          case "net.sockOnFinish": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_sock_on_finish_opt(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockPipe":
            E.line(`scr_net_sock_pipe(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockOnData": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: net.sockOnData callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_net_data_thunk0"
              : cbT.params[0]!.kind === "dyn" ? "scr_net_data_thunk_dyn"
              : cbT.params[0]!.kind === "string" ? "scr_net_data_thunk_str"
              : "scr_net_data_thunk_bytes";
            E.line(`scr_net_sock_on_data(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockOnClose": {
            // The adapter pointer says whether this listener WANTS the
            // `hadError` flag, exactly as the data and error lists say
            // what their listener wants. A zero-parameter listener (and
            // every checked-dynamic one, which adapts through the
            // zero-argument boundary) stores NULL and is called with no
            // arguments — the pre-existing shape, byte for byte.
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: net.sockOnClose callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "NULL"
              : cbT.params[0]!.kind === "dyn" ? "(ScrNetCloseFn)&scr_net_close_thunk_dyn" : "&scr_net_close_thunk_bool";
            E.line(`scr_net_sock_on_close(${arg(0)}, ${cb.name}, ${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockOnEnd":
          case "net.sockOnConnect": {
            const cb = args[1]!;
            E.moveTemp(cb);
            const fn = e.fn === "net.sockOnEnd" ? "scr_net_sock_on_end" : "scr_net_sock_on_connect";
            E.line(`${fn}(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          // node:dgram + node:dns (scr_dgram.c + the loop's dgram hook —
          // linked only when these appear on the IR). The net discipline:
          // receivers/data borrowed, CALLBACKS MOVE into the handle's
          // registry; bind/connect/send make the loop live (usesTimers).
          case "dgram.createSocket":
            return finish(`scr_dgram_create(${arg(0)})`);
          case "dgram.bind":
            E.usesTimers = true; // a bound socket holds the loop open
            return finish(`scr_dgram_bind(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL)`);
          case "dgram.bindCb": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            return finish(`scr_dgram_bind(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name})`);
          }
          case "dgram.connect":
            E.usesTimers = true; // a connected socket holds the loop open
            return finish(`scr_dgram_connect(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL)`);
          case "dgram.connectCb": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            return finish(`scr_dgram_connect(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name})`);
          }
          case "dgram.sendStr":
            E.usesTimers = true; // send implicit-binds; the socket stays open
            return finish(`scr_dgram_send_str(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "dgram.sendBytes":
            E.usesTimers = true;
            return finish(`scr_dgram_send_bytes(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "dgram.sendConnStr":
            E.usesTimers = true; // a connected socket holds the loop
            return finish(`scr_dgram_send_conn_str(${arg(0)}, ${arg(1)})`);
          case "dgram.sendDyn":
            E.usesTimers = true;
            return finish(`scr_dgram_send_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`);
          case "dgram.sendConnBytes":
            E.usesTimers = true;
            return finish(`scr_dgram_send_conn_bytes(${arg(0)}, ${arg(1)})`);
          case "wrtc.newPeer":
            return finish(`scr_rtc_peer_new()`);
          case "wrtc.pcSignalingState":
            return finish(`scr_rtc_peer_signaling_state(${arg(0)})`);
          case "wrtc.pcIceConnectionState":
            return finish(`scr_rtc_peer_ice_connection_state(${arg(0)})`);
          case "wrtc.pcIceGatheringState":
            return finish(`scr_rtc_peer_ice_gathering_state(${arg(0)})`);
          case "wrtc.pcConnectionState":
            return finish(`scr_rtc_peer_connection_state(${arg(0)})`);
          case "wrtc.pcClose":
            return finish(`scr_rtc_peer_close(${arg(0)})`);
          case "wrtc.pcCreateDataChannel":
            return finish(`scr_rtc_peer_create_data_channel(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "wrtc.dcLabel":
            return finish(`scr_rtc_dc_label(${arg(0)})`);
          case "wrtc.dcProtocol":
            return finish(`scr_rtc_dc_protocol(${arg(0)})`);
          case "wrtc.dcOrdered":
            return finish(`scr_rtc_dc_ordered(${arg(0)})`);
          case "wrtc.dcReadyState":
            return finish(`scr_rtc_dc_ready_state(${arg(0)})`);
          case "wrtc.dcBinaryType":
            return finish(`scr_rtc_dc_binary_type(${arg(0)})`);
          case "wrtc.dcBufferedAmount":
            return finish(`scr_rtc_dc_buffered_amount(${arg(0)})`);
          case "wrtc.dcSetBinaryType":
            return finish(`scr_rtc_dc_set_binary_type(${arg(0)}, ${arg(1)})`);
          case "wrtc.dcClose":
            return finish(`scr_rtc_dc_close(${arg(0)})`);
          case "wrtc.pcCreateOffer":
            return finish(`scr_rtc_peer_create_offer(${arg(0)})`);
          case "wrtc.pcSetLocalDesc":
            E.usesTimers = true; // an offered connection holds the loop
            return finish(`scr_rtc_peer_set_local_description(${arg(0)}, ${arg(1)})`);
          case "wrtc.pcSetRemoteDesc":
            E.usesTimers = true; // the handshake is unsettled work
            return finish(`scr_rtc_peer_set_remote_description(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "wrtc.pcOnIceConnectionStateChange": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_peer_on_ice_connection_state_change(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.pcOnIceGatheringStateChange": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_peer_on_ice_gathering_state_change(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.pcOnSignalingStateChange": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_peer_on_signaling_state_change(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.pcOnConnectionStateChange": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_peer_on_connection_state_change(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.dcOnOpen": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_dc_on_open(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.dcOnClose": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_dc_on_close(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.dcOnError": {
            // Registering a handler is what makes this program LOOP-USING:
            // the transitions that fire it are produced by the loop station,
            // and pc.close() alone queues three of them.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rtc_dc_on_error(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.dcOnMessage": {
            // The adapter pointer says whether this listener WANTS the
            // payload — the scr_net_data_thunk_* shape. A zero-parameter
            // handler gets the ignoring thunk rather than a NULL test at
            // every delivery.
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: wrtc.dcOnMessage callback not a func");
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_rtc_msg_thunk0" : "scr_rtc_msg_thunk_bytes";
            E.line(`scr_rtc_dc_on_message(${arg(0)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "wrtc.dcSendStr":
            return finish(`scr_rtc_dc_send_str(${arg(0)}, ${arg(1)})`);
          case "wrtc.dcSendBytes":
            return finish(`scr_rtc_dc_send_bytes(${arg(0)}, ${arg(1)})`);
          case "dgram.address": {
            // The AddressInfo record, built here from runtime parts (the
            // frontend pinned the {address, family, port} shape). The
            // address read is the fallible one — Node's "Not running"
            // throw for a never-bound socket; family/port never throw
            // once it passed.
            if (e.type.kind !== "record") throw new Error("emitter bug: dgram.address result is not a record");
            const ip = E.fallibleTemp(STRING, `scr_dgram_addr_ip(${arg(0)})`);
            const rec = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
            E.moveTemp(ip);
            E.line(`${rec.name}->${mangleField("address")} = ${ip.name};`);
            E.line(`${rec.name}->${mangleField("family")} = scr_dgram_addr_family(${arg(0)});`);
            E.line(`${rec.name}->${mangleField("port")} = scr_dgram_addr_port(${arg(0)});`);
            return rec;
          }
          case "dgram.close":
            return finish(`scr_dgram_close(${arg(0)}, NULL)`);
          case "dgram.closeCb": {
            const cb = args[1]!;
            E.moveTemp(cb);
            return finish(`scr_dgram_close(${arg(0)}, ${cb.name})`);
          }
          case "dgram.unref":
            E.line(`scr_dgram_unref(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "dgram.ref":
            E.line(`scr_dgram_ref(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "dgram.onMessage": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: dgram.onMessage callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_dgram_msg_thunk0"
              : cbT.params.length === 1 ? "scr_dgram_msg_thunk1"
              : E.dgramMsgThunkFor(cbT.params[1]!);
            E.line(`scr_dgram_on_message(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "dgram.onError": {
            // The child %Error adapters fit exactly (message → %Error).
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: dgram.onError callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            E.line(`scr_dgram_on_error(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "dgram.onListening":
          case "dgram.onClose":
          case "dgram.onConnect": {
            const cb = args[1]!;
            E.moveTemp(cb);
            const fn = e.fn === "dgram.onListening" ? "scr_dgram_on_listening"
              : e.fn === "dgram.onClose" ? "scr_dgram_on_close"
              : "scr_dgram_on_connect";
            E.line(`${fn}(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "fs.statCb": {
            // The stat ran at the call inside the runtime; the typed
            // callback (moved in) fires at the next loop turn through its
            // adapter. The pending callback holds the loop open.
            E.usesTimers = true;
            const cbT = e.args[1]!.type;
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = E.fsStatThunkFor(cbT);
            E.line(`scr_fs_stat_cb(${arg(0)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "dns.resolveSrvFnValue":
            E.usesTimers = true; // a pending query holds the loop open
            return finish(`scr_dns_resolve_srv_dyn_value()`);
          case "dns.setServersFnValue":
            return finish(`scr_dns_set_servers_dyn_value()`);
          case "dns.getServersFnValue":
            return finish(`scr_dns_get_servers_dyn_value()`);
          case "dns.resolverCtorFnValue":
            E.usesTimers = true; // a pending query holds the loop open
            return finish(`scr_dns_resolver_ctor_dyn_value()`);
          case "dns.lookupFnValue":
            E.usesTimers = true; // a pending lookup holds the loop open
            return finish(`scr_dns_lookup_dyn_value()`);
          case "dns.lookup": {
            // getaddrinfo runs NOW; the callback (moved in) fires at the
            // next loop turn through its per-shape adapter.
            E.usesTimers = true; // the pending callback holds the loop open
            const cbT = e.args[2]!.type;
            const cb = args[2]!;
            E.moveTemp(cb);
            const adapter = E.dnsLookupThunkFor(cbT);
            E.line(`scr_dns_lookup(${arg(0)}, ${arg(1)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          // node:test (scr_test.c — linked only when these appear on the
          // IR; moduleUsesNodeTest is the switch). Strings borrowed,
          // callbacks MOVE. Registrations keep the loop-run emitted
          // (usesTimers): the runner fiber drains after main returns.
          case "test.register": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            E.line(`scr_test_register(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name}, ${arg(4)}, ${arg(5)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "test.registerEmpty":
            E.usesTimers = true;
            E.line(`scr_test_register(${arg(0)}, ${arg(1)}, ${arg(2)}, NULL, ${arg(3)}, ${arg(4)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "test.suite": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            E.line(`scr_test_suite(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name}, ${arg(4)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "test.hook": {
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_test_hook(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "test.sub": {
            // Starts the subtest inline (to its first suspension); the promise
            // (+1) it answers settles when the subtest finishes.
            const cb = args[4]!;
            E.moveTemp(cb);
            return finish(`scr_test_sub(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${cb.name}, ${arg(5)}, ${arg(6)})`);
          }
          case "test.subEmpty":
            // Fn-less subtest: the settled promise is discarded here (the
            // lowering types it void — nothing consumes it).
            E.line(`scr_promise_release(scr_test_sub(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, NULL, 0, ${arg(4)}));${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "test.ctxSkip":
            E.line(`scr_test_ctx_skip(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "test.ctxTodo":
            E.line(`scr_test_ctx_todo(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "test.ctxDiagnostic":
            E.line(`scr_test_ctx_diagnostic(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "test.ctxName":
            return finish(`scr_test_ctx_name(${arg(0)})`);
          // node:http, the server slice (scr_http.c over scr_net.c).
          case "http.createServer": {
            E.usesTimers = true;
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.createServer handler not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            return finish(`scr_http_create_server(${cb.name}, &${adapter})`);
          }
          case "http.reqUrl":
            return finish(`scr_http_req_url(${arg(0)})`);
          case "http.reqMethod":
            return finish(`scr_http_req_method(${arg(0)})`);
          case "http.reqHttpVersion":
            return finish(`scr_http_req_http_version(${arg(0)})`);
          case "http.reqHttpVersionMajor":
            return finish(`scr_http_req_http_version_major(${arg(0)})`);
          case "http.reqHttpVersionMinor":
            return finish(`scr_http_req_http_version_minor(${arg(0)})`);
          case "http.reqAborted":
            return finish(`scr_http_req_aborted_flag(${arg(0)})`);
          case "http.reqComplete":
            return finish(`scr_http_req_complete(${arg(0)})`);
          case "http.reqHeader": {
            // string|undefined, type-directed exactly like process.envGet:
            // the runtime answers +1 or NULL; NULL takes the undefined arm.
            if (e.type.kind !== "union") throw new Error("emitter bug: http.reqHeader result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: http.reqHeader union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_http_req_header(${arg(0)}, ${arg(1)})`);
            E.moveTemp(s); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          case "http.reqOnData": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.reqOnData callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_net_data_thunk0"
              : cbT.params[0]!.kind === "dyn" ? "scr_net_data_thunk_dyn"
              : cbT.params[0]!.kind === "string" ? "scr_net_data_thunk_str"
              : "scr_net_data_thunk_bytes";
            E.line(`scr_http_req_on_data(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.reqOnEnd": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http_req_on_end(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.resSetHeader":
            return stmt(`scr_http_res_set_header(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http.resWriteHead":
            return stmt(`scr_http_res_write_head(${arg(0)}, ${arg(1)})`);
          case "http.resWriteHeadN":
            return stmt(`scr_http_res_write_head_n(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "http.resWrite":
            return stmt(`scr_http_res_write_str(${arg(0)}, ${arg(1)})`);
          case "http.resWriteBytes":
            return stmt(`scr_http_res_write_bytes(${arg(0)}, ${arg(1)})`);
          case "http.resEnd":
            return stmt(`scr_http_res_end(${arg(0)})`);
          case "http.resEndStr":
            return stmt(`scr_http_res_end_str(${arg(0)}, ${arg(1)})`);
          case "http.resEndBytes":
            return stmt(`scr_http_res_end_bytes(${arg(0)}, ${arg(1)})`);
          case "http.resWriteDyn":
            return stmt(`scr_http_res_write_dynv(${arg(0)}, ${arg(1)})`);
          case "http.resEndDyn":
            return stmt(`scr_http_res_end_dynv(${arg(0)}, ${arg(1)})`);
          case "http.resHeadersSent":
            return finish(`scr_http_res_headers_sent(${arg(0)})`);
          // The server-surface member follow-ups.
          case "http.reqStatusCode": {
            // number | undefined, type-directed like process.columns: the
            // runtime answers a negative status for server requests.
            if (e.type.kind !== "union") throw new Error("emitter bug: http.reqStatusCode result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const f64Tag = def ? def.arms.findIndex((a) => a.kind === "f64") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (f64Tag < 0 || undefTag < 0) {
              throw new Error("emitter bug: http.reqStatusCode union lacks its arms");
            }
            const w = E.newTemp(F64, `scr_http_req_status(${arg(0)})`);
            const present = `${uc.newF64(e.type.unionId, f64Tag, w.name)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${w.name} >= 0 ? ${present} : ${absent}`);
          }
          case "net.sockEncrypted": {
            // boolean | undefined: the true arm iff the socket carries a
            // TLS transport; plain sockets answer the undefined arm (Node
            // types `encrypted` on TLSSocket only).
            if (e.type.kind !== "union") throw new Error("emitter bug: net.sockEncrypted result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const boolTag = def ? def.arms.findIndex((a) => a.kind === "bool") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (boolTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: net.sockEncrypted union lacks its arms");
            }
            const w = E.newTemp(BOOL, `scr_net_sock_encrypted(${arg(0)})`);
            const present = `${uc.newBool(e.type.unionId, boolTag, `true`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${w.name} ? ${present} : ${absent}`);
          }
          case "http.reqSocket":
            return finish(`scr_http_req_socket(${arg(0)})`);
          case "http.reqRawHeaders":
            return finish(`scr_http_req_raw_headers(${arg(0)})`);
          case "http.reqHeaderPairs":
            return finish(`scr_http_req_header_pairs(${arg(0)})`);
          case "http.reqStatusMessage": {
            // string | undefined: a reason phrase on client responses,
            // NULL (the undefined arm) on server requests — the
            // sockRemoteAddress shape.
            if (e.type.kind !== "union") throw new Error("emitter bug: http.reqStatusMessage result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: http.reqStatusMessage union lacks its arms");
            }
            const m = E.newTemp(STRING, `scr_http_req_status_message(${arg(0)})`);
            E.moveTemp(m);
            const present = `${uc.newRef(e.type.unionId, strTag, m.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${m.name} ? ${present} : ${absent}`);
          }
          case "net.sockDestroyed":
            return finish(`scr_net_sock_destroyed(${arg(0)})`);
          case "net.sockWritable":
            return finish(`scr_net_sock_writable(${arg(0)})`);
          case "http.serverOnUpgrade":
          case "http.clientOnUpgrade": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} listener not a func`);
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 3 ? "scr_http_upgrade_thunk3"
              : cbT.params.length === 2 ? "scr_http_upgrade_thunk2"
              : cbT.params.length === 1 ? "scr_http_upgrade_thunk1"
              : "scr_http_upgrade_thunk0";
            const entry = e.fn === "http.serverOnUpgrade"
              ? "scr_http_server_on_upgrade"
              : "scr_http_client_on_upgrade";
            E.line(`${entry}(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.serverOnConnect": {
            // The CONNECT handover: the upgrade adapters fit the plain
            // socket-param shapes; a UNION socket slot (the h2 compat
            // listener) takes the emitted per-shape wrapper — the arm's
            // tag is program data.
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.serverOnConnect listener not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const p1 = cbT.params[1];
            const adapter =
              p1 !== undefined && p1.kind === "union"
                ? E.connectSockThunkFor(cbT)
                : cbT.params.length === 3 ? "scr_http_upgrade_thunk3"
                : cbT.params.length === 2 ? "scr_http_upgrade_thunk2"
                : cbT.params.length === 1 ? "scr_http_upgrade_thunk1"
                : "scr_http_upgrade_thunk0";
            E.line(`scr_http_server_on_connect(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockPipeRes":
            E.line(`scr_http_sock_pipe_res(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqBodyStream":
            // The view's 'end'/'close' ride the stream tick queue, which
            // only drains inside the loop: usesTimers, like every other
            // flowing-stream entry.
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_http_req_body_stream(${arg(0)})`);
          case "http.reqPipeRes":
            E.line(`scr_http_req_pipe_res(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqPipeClient":
            E.line(`scr_http_req_pipe_client(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqPipeSock":
            E.line(`scr_http_req_pipe_sock(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqResume":
            E.line(`scr_http_req_resume(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqDestroy":
            E.line(`scr_http_req_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqOnError": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.reqOnError callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            E.line(`scr_http_req_on_error(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.reqOnClose": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http_req_on_close(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.reqOnAborted": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http_req_on_aborted(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.resDestroyErr":
            E.line(`scr_http_res_destroy_err(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.resDestroy":
            E.line(`scr_http_res_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.resOnClose": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http_res_on_close(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.createServerEmpty":
            E.usesTimers = true;
            return finish(`scr_http_create_server(NULL, NULL)`);
          case "http.serverJoinDupHeaders":
            E.line(`scr_http_server_join_duplicate_headers(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.serverSetTimeouts":
            return finish(`scr_http_server_set_timeouts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "net.serverOnListening": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_server_on_listening(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.resStatusGet":
            return finish(`scr_http_res_status_get(${arg(0)})`);
          case "http.resStatusSet":
            E.line(`scr_http_res_status_set(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.resStatusMsgGet":
            return finish(`scr_http_res_status_msg_get(${arg(0)})`);
          case "http.resStatusMsgSet":
            E.line(`scr_http_res_status_msg_set(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.resGetHeader": {
            // string|undefined, exactly the http.reqHeader emission.
            if (e.type.kind !== "union") throw new Error("emitter bug: http.resGetHeader result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: http.resGetHeader union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_http_res_get_header(${arg(0)}, ${arg(1)})`);
            E.moveTemp(s); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          case "http.resHasHeader":
            return finish(`scr_http_res_has_header_named(${arg(0)}, ${arg(1)})`);
          case "http.resRemoveHeader":
            E.line(`scr_http_res_remove_header(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.resOnFinish": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http_res_on_finish(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.resWriteHeadPairs":
            return stmt(`scr_http_res_write_head_pairs(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http.resWriteHeadDyn":
            return finish(`scr_http_res_write_head_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "net.sockSetEncoding":
            return finish(`scr_net_sock_set_encoding(${arg(0)}, ${arg(1)})`);
          case "http.reqSetEncoding":
            return finish(`scr_http_req_set_encoding(${arg(0)}, ${arg(1)})`);
          case "net.sockSetTimeout":
            // Node's getTimerDuration throws ERR_OUT_OF_RANGE synchronously and
            // answers the socket (`return this`): the pending check and the
            // socket temp come from finish().
            return finish(`scr_net_sock_set_timeout_ret(${arg(0)}, ${arg(1)})`);
          case "net.sockSetTimeoutOn": {
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_net_sock_set_timeout_on(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "net.sockOnTimeout": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_sock_on_timeout(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockOnReadable": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_net_sock_on_readable(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "net.sockRead": {
            // Buffer | null, type-directed like http.reqHeader: NULL (not
            // enough buffered) takes the null arm.
            if (e.type.kind !== "union") throw new Error("emitter bug: net.sockRead result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const bytesTag = def ? def.arms.findIndex((a) => a.kind === "bytes" && a.elem === "u8") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (bytesTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: net.sockRead union lacks its arms");
            }
            const b = E.newTemp(BYTES_U8, `scr_net_sock_read_bytes(${arg(0)}, ${arg(1)})`);
            E.moveTemp(b); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, bytesTag, b.name, `&scr_bytes_retain_v`, `&scr_bytes_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${b.name} ? ${present} : ${absent}`);
          }
          case "tls.sockSessionReused":
            return finish(`scr_tls_sock_session_reused(${arg(0)})`);
          case "tls.sockPeerCert":
            return finish(`scr_tls_sock_peer_cert(${arg(0)}, ${arg(1)})`);
          case "tls.sockGetSession": {
            // Buffer | undefined: +1 bytes or NULL, NULL takes the undefined arm.
            if (e.type.kind !== "union") throw new Error("emitter bug: tls.sockGetSession result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const bytesTag = def ? def.arms.findIndex((a) => a.kind === "bytes" && a.elem === "u8") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (bytesTag < 0 || undefTag < 0) throw new Error("emitter bug: tls.sockGetSession union lacks its arms");
            const b = E.newTemp(BYTES_U8, `scr_tls_sock_get_session(${arg(0)})`);
            E.moveTemp(b); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, bytesTag, b.name, `&scr_bytes_retain_v`, `&scr_bytes_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${b.name} ? ${present} : ${absent}`);
          }
          case "net.sockUnshift":
            E.line(`scr_net_sock_unshift_bytes(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.serverEmitConnection":
            E.line(`scr_net_server_emit_connection(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "net.sockRemoteAddress": {
            // string | undefined, type-directed like http.reqHeader: NULL
            // (closed socket) takes the undefined arm.
            if (e.type.kind !== "union") throw new Error("emitter bug: net.sockRemoteAddress result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: net.sockRemoteAddress union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_net_sock_remote_address(${arg(0)})`);
            E.moveTemp(s);
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          // node:http, the client slice (scr_http.c over the net client).
          case "http.request":
          case "http.requestCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "http.requestCb") {
              const cbT = e.args[7]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: http.requestCb callback not a func");
              const cb = args[7]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            return finish(
              `scr_http_request(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${cbExpr}, ${adapter})`,
            );
          }
          case "http.agentNew":
            E.usesTimers = true; // queued dials hold the loop open
            return finish(
              `scr_http_agent_new(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`,
            );
          case "http.requestAgent":
          case "http.requestAgentCb": {
            E.usesTimers = true;
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "http.requestAgentCb") {
              const cbT = e.args[8]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: http.requestAgentCb callback not a func");
              const cb = args[8]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            return finish(
              `scr_http_request_agent(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${cbExpr}, ${adapter})`,
            );
          }
          case "http.requestOpts":
          case "http.requestOptsCb":
          case "https.requestOpts":
          case "https.requestOptsCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn.endsWith("Cb")) {
              const cbT = e.args[3]!.type;
              if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} callback not a func`);
              const cb = args[3]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            const tlsDial = e.fn.startsWith("https.") ? "(void *)&scr_tls_connect_dyn" : "NULL";
            return finish(`scr_http_request_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cbExpr}, ${adapter}, ${tlsDial})`);
          }
          case "http.requestAny": {
            E.usesTimers = true;
            // the last argument says a TLS dial can be asked for: a literal false keeps a plain program free of the TLS unit
            const tls = e.args[5]!;
            const tlsDial = tls.kind === "boolLit" && !tls.value ? "NULL" : "(void *)&scr_tls_connect_dyn";
            return finish(`scr_http_request_any(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, &scr_http_resp_thunk_res, ${tlsDial})`);
          }
          case "http.requestUrl":
          case "http.requestUrlCb":
          case "https.requestUrl":
          case "https.requestUrlCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            const tls = e.fn.startsWith("https.");
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn.endsWith("Cb")) {
              const cbT = e.args[3]!.type;
              if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} callback not a func`);
              const cb = args[3]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            const entry = tls ? "scr_https_request_url" : "scr_http_request_url";
            return finish(
              `${entry}(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cbExpr}, ${adapter})`,
            );
          }
          // request(url, options[, cb]) — the URL row carrying the middle
          // argument's option slots. The https twin's CA is the
          // https.request expansion: data + len off a ScrStr or ScrBytes.
          case "http.requestUrlOpts":
          case "http.requestUrlOptsCb":
          case "https.requestUrlOpts":
          case "https.requestUrlOptsCb":
          // The agent-threaded twins: the same row with the agent dyn
          // appended, so the whole case differs by one argument and the
          // entry-point name.
          case "http.requestUrlAgent":
          case "http.requestUrlAgentCb":
          case "https.requestUrlAgent":
          case "https.requestUrlAgentCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            const tls = e.fn.startsWith("https.");
            const agented = e.fn.includes("requestUrlAgent");
            const cbIdx = (tls ? 7 : 5) + (agented ? 1 : 0);
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn.endsWith("Cb")) {
              const cbT = e.args[cbIdx]!.type;
              if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} callback not a func`);
              const cb = args[cbIdx]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            const head = `${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}`;
            const tail = agented ? `, ${arg(tls ? 7 : 5)}` : "";
            return finish(
              tls
                ? `scr_https_request_url_${agented ? "agent" : "opts"}(${head}, ${arg(5)}, (const char *)${arg(6)}->data, ${arg(6)}->len${tail}, ${cbExpr}, ${adapter})`
                : `scr_http_request_url_${agented ? "agent" : "opts"}(${head}${tail}, ${cbExpr}, ${adapter})`,
            );
          }
          // The `signal` option: wire the signal into the request the inner
          // row just built and answer that same handle (+1). One entry
          // point for every request row, because Node applies the signal
          // to the ClientRequest rather than to the wire.
          case "http.clientSignal":
            return finish(`scr_http_client_signal(${arg(0)}, ${arg(1)})`);
          case "http.requestConn":
          case "http.requestConnCb": {
            E.usesTimers = true;
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "http.requestConnCb") {
              const cbT = e.args[6]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: http.requestConnCb callback not a func");
              const cb = args[6]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            const dial = args[0]!;
            E.moveTemp(dial);
            return finish(
              `scr_http_request_conn(${dial.name}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${cbExpr}, ${adapter})`,
            );
          }
          // node:tls + node:https (scr_tls.c over scr_net.c/scr_http.c).
          // cert/key/ca PEM arguments are strings OR Buffers — both carry
          // data+len, so one emission shape serves both (the cast covers
          // ScrBytes' uint8_t*).
          case "tls.createServer":
          case "tls.createServerCb": {
            E.usesTimers = true;
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "tls.createServerCb") {
              const cbT = e.args[2]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: tls.createServerCb handler not a func");
              const cb = args[2]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_net_conn_thunk0" : "&scr_net_conn_thunk_sock";
            }
            return finish(
              `scr_tls_create_server((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len, ${cbExpr}, ${adapter})`,
            );
          }
          case "https.createServer": {
            E.usesTimers = true;
            const cbT = e.args[2]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: https.createServer handler not a func");
            const cb = args[2]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            return finish(
              `scr_https_create_server((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len, ${cb.name}, &${adapter})`,
            );
          }
          case "https.createServerNoHandler":
            E.usesTimers = true;
            return finish(
              `scr_https_create_server((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len, NULL, NULL)`,
            );
          // The RUNTIME options records (divergence 66's stance): the dyn
          // walks throw the catchable fence for out-of-bounds members.
          case "tls.pemDyn":
            return finish(`scr_tls_pem_from_dyn(${arg(0)}, ${arg(1)}->data)`);
          case "tls.createServerDyn":
          case "tls.createServerDynCb": {
            E.usesTimers = true;
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "tls.createServerDynCb") {
              const cbT = e.args[1]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: tls.createServerDynCb handler not a func");
              const cb = args[1]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_net_conn_thunk0" : "&scr_net_conn_thunk_sock";
            }
            return finish(`scr_tls_create_server_dyn(${arg(0)}, ${cbExpr}, ${adapter})`);
          }
          case "https.createServerDyn":
            E.usesTimers = true;
            return finish(`scr_https_create_server_dyn(${arg(0)}, NULL, NULL)`);
          case "https.createServerDynCb": {
            E.usesTimers = true;
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: https.createServerDynCb handler not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            return finish(`scr_https_create_server_dyn(${arg(0)}, ${cb.name}, &${adapter})`);
          }
          // The TLSSocket member surface on the socket kind.
          case "tls.sockAuthorized":
            return finish(`scr_tls_sock_authorized(${arg(0)})`);
          case "tls.sockAuthError": {
            // string | null: the verify-failure code string, or the null
            // arm when authorized / never verified (Node's value shape).
            if (e.type.kind !== "union") throw new Error("emitter bug: tls.sockAuthError result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (strTag < 0 || nullTag < 0) {
              throw new Error("emitter bug: tls.sockAuthError union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_tls_sock_auth_error(${arg(0)})`);
            E.moveTemp(s);
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, nullTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          case "tls.sockOnSecureConnect": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_tls_sock_on_secure_connect(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "tls.sockOnSession": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: tls.sockOnSession callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_net_data_thunk0"
              : cbT.params[0]!.kind === "dyn" ? "scr_net_data_thunk_dyn"
              : "scr_net_data_thunk_bytes";
            E.line(`scr_tls_sock_on_session(${arg(0)}, ${cb.name}, (void *)&${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          // tls.connect (the TLS client socket): the callback moves in and
          // fires post-handshake — the conn list's secureConnect timing.
          case "tls.connect":
          case "tls.connectCb": {
            E.usesTimers = true;
            let cbExpr = "NULL";
            if (e.fn === "tls.connectCb") {
              const cb = args[3]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
            }
            return finish(
              `scr_tls_connect_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${cbExpr})`,
            );
          }
          case "http2.createSecureServer":
            // The allowHTTP1 compatibility server (SEMANTICS.md divergence
            // 56): the https server with NO eager handler — 'request'
            // listeners arrive via http.serverOnRequest. ALPN advertises
            // http/1.1 only (scr_tls.c), so h2-capable clients negotiate
            // down and every connection serves HTTP/1.1.
            E.usesTimers = true;
            return finish(
              `scr_https_create_server((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len, NULL, NULL)`,
            );
          case "http2.createSecureServerH2":
            // The REAL h2-over-TLS server (no allowHTTP1): ALPN advertises
            // h2 alone and the h2 session attaches at establishment —
            // 'stream'/'session' listeners, exactly the h2c surface.
            E.usesTimers = true;
            return finish(
              `scr_http2_create_secure_server((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len)`,
            );
          case "http2.createSecureServerReq":
          case "http2.createSecureServerH2Req": {
            // createSecureServer(options, handler): the eager COMPAT
            // handler is the first 'request' listener on either flavor
            // (the createServerReq adapter family).
            E.usesTimers = true;
            const cbT = e.args[2]!.type;
            if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} handler not a func`);
            const cb = args[2]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            const certKey = `(const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len`;
            return finish(
              fn === "http2.createSecureServerReq"
                ? `scr_https_create_server(${certKey}, ${cb.name}, &${adapter})`
                : `scr_http2_create_secure_server_req(${certKey}, ${cb.name}, &${adapter})`,
            );
          }
          case "http2.createSecureServerDyn":
            // The runtime options record: allowHTTP1/cert/key read at
            // runtime (may-throw — the divergence-66 walk).
            E.usesTimers = true;
            return finish(`scr_http2_create_secure_server_dyn(${arg(0)}, NULL, NULL)`);
          case "http2.createSecureServerDynCb": {
            E.usesTimers = true;
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: createSecureServerDynCb handler not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            return finish(`scr_http2_create_secure_server_dyn(${arg(0)}, ${cb.name}, &${adapter})`);
          }
          case "http2.createSecureServerSni": {
            // The SNI form: the runtime parses each connection's
            // ClientHello for server_name BEFORE the handshake, calls the
            // JS SNICallback with (servername, answer-closure), and
            // resumes when the answer arrives. The answer closure's fn is
            // the emitted per-shape thunk (its unions' tags are program
            // data). A union-typed arg is the conditional-spread spelling
            // — the undefined arm passes NULL, exactly the no-SNI server.
            E.usesTimers = true;
            const sniT = e.args[2]!.type;
            let cbFuncT: IrType;
            let cbExpr: string;
            if (sniT.kind === "func") {
              cbFuncT = sniT;
              const cb = args[2]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
            } else {
              if (sniT.kind !== "union") throw new Error("emitter bug: createSecureServerSni callback shape");
              const def = E.unionsById.get(sniT.unionId);
              const funcTag = def ? def.arms.findIndex((a) => a.kind === "func") : -1;
              const funcArm = def?.arms[funcTag];
              if (funcTag < 0 || !funcArm) throw new Error("emitter bug: createSecureServerSni union lacks its func arm");
              cbFuncT = funcArm;
              const u = args[2]!;
              const t = E.newTemp(
                funcArm,
                `${uc.tag(u, u.name)} == ${funcTag} ? scr_closure_retain((ScrClosure *)${uc.peek(u, u.name)}) : NULL`,
              );
              E.moveTemp(t);
              cbExpr = t.name;
            }
            if (cbFuncT.kind !== "func" || cbFuncT.params[1]?.kind !== "func") {
              throw new Error("emitter bug: createSecureServerSni callback shape (frontend must fence)");
            }
            const answer = E.sniAnswerThunkFor(cbFuncT.params[1]);
            return finish(
              `scr_https_create_server_sni((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len, ${cbExpr}, (void *)&${answer})`,
            );
          }
          case "tls.createSecureContext":
            // Parses the PEM pair into the opaque SecureContext handle the
            // SNI answer serves; bad material is the construction-time
            // print-and-die trap, like createServer's.
            return finish(
              `scr_tls_create_secure_context((const char *)${arg(0)}->data, ${arg(0)}->len, (const char *)${arg(1)}->data, ${arg(1)}->len)`,
            );
          case "tls.createSecureContextDyn":
            // The runtime option-bag form: Node's typed validations, then
            // the pem walk (throws catchably on both ladders).
            return finish(`scr_tls_create_secure_context_dyn(${arg(0)})`);
          case "tlsca.getDyn":
            return finish(`scr_tls_ca_get_dyn(${arg(0)})`);
          // tls.checkServerIdentity(hostname, cert): Node's identity algorithm
          // (scr_tls.c). May-throw: the malformed-altnames format error.
          case "tls.checkServerIdentity":
            return finish(`scr_tls_check_server_identity_dyn(${arg(0)}, ${arg(1)})`);
          // The CA-store introspection unit (scr_tls_ca.c): cached
          // per-type PEM string arrays (+1 retained answers), and the
          // default-set replacement. get/set are may-throw seeds.
          case "tlsca.get":
            return finish(`scr_tls_ca_get(${arg(0)})`);
          case "tlsca.root":
            return finish(`scr_tls_ca_root()`);
          case "tlsca.set":
            return finish(`scr_tls_ca_set_default(${arg(0)})`);
          case "http.serverOnRequest": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.serverOnRequest handler not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            E.line(`scr_http_server_on_request(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.serverOnSessionError":
            // 'sessionError' is an h2 SESSION event and the compatibility
            // server never creates a session: the registration is honest
            // dead weight. Receiver and callback temps evaluate (JS
            // evaluates them) and release through the ordinary temp
            // lifecycle — the closure is built, never installed, never
            // called; no runtime call is emitted at all.
            return { name: "", type: e.type };
          case "http2.streamNoop":
            // `req.stream?.on(...)`: stream is undefined on every
            // connection the allowHTTP1 lowering accepts — the optional
            // chain short-circuits and nothing runs.
            return { name: "", type: e.type };
          case "http2.streamUndefCall":
            // The unguarded form: Node's member read on undefined — the
            // exact catchable TypeError (pending check via the may-throw
            // seed set). Borrows the member-name string.
            return finish(`scr_http2_stream_undef_call(${arg(0)})`);
          // ── the REAL h2c surface (scr_http2.c) ─────────────────────
          // Event registrations take the EMITTED adapter closure (built
          // by the frontend — it owns arity and headers-record building),
          // so the runtime thunk is a fixed passthrough per payload shape.
          case "http2.createServer":
            E.usesTimers = true; // a listening server holds the loop open
            return finish(`scr_http2_create_server()`);
          case "http2.createServerReq": {
            // createServer(handler): the eager COMPAT handler — the first
            // 'request' listener, the http.createServer adapter family.
            E.usesTimers = true;
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http2.createServerReq handler not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 2 ? "scr_http_handler_thunk2"
              : cbT.params.length === 1 ? "scr_http_handler_thunk1"
              : "scr_http_handler_thunk0";
            return finish(`scr_http2_create_server_req(${cb.name}, &${adapter})`);
          }
          case "http2.serverOnStream":
          case "http2.sessionOnStream": {
            const cb = args[1]!;
            E.moveTemp(cb);
            const fn = e.fn === "http2.serverOnStream" ? "scr_http2_server_on_stream" : "scr_http2_session_on_stream";
            E.line(`${fn}(${arg(0)}, ${cb.name}, &scr_http2_stream_thunk, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.serverOnSession": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: serverOnSession listener not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_http2_session_thunk0" : "scr_http2_session_thunk";
            E.line(`scr_http2_server_on_session(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionOnConnect": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: sessionOnConnect listener not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length >= 2 ? "scr_http2_connect_thunk2"
              : cbT.params.length === 1 ? "scr_http2_connect_thunk1"
              : "scr_http2_connect_thunk0";
            E.line(`scr_http2_session_on_connect(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.connect":
            E.usesTimers = true; // an open session holds the loop open
            return finish(
              `scr_http2_connect(${arg(0)}, ${arg(1)}, (const char *)${arg(2)}->data, ${arg(2)}->len, NULL, NULL)`,
            );
          case "http2.connectCb": {
            E.usesTimers = true;
            const cbT = e.args[3]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http2.connectCb listener not a func");
            const cb = args[3]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length >= 2 ? "scr_http2_connect_thunk2"
              : cbT.params.length === 1 ? "scr_http2_connect_thunk1"
              : "scr_http2_connect_thunk0";
            return finish(
              `scr_http2_connect(${arg(0)}, ${arg(1)}, (const char *)${arg(2)}->data, ${arg(2)}->len, ${cb.name}, &${adapter})`,
            );
          }
          case "http2.sessionRequest":
            return finish(`scr_http2_session_request(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http2.sessionClose":
            E.line(`scr_http2_session_close(${arg(0)}, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.sessionCloseCb": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http2_session_close(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionDestroy":
            E.line(`scr_http2_session_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.sessionOnClose": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http2_session_on_close(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionOnError":
          case "http2.streamOnError": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error(`emitter bug: ${e.fn} listener not a func`);
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            const fn = e.fn === "http2.sessionOnError" ? "scr_http2_session_on_error" : "scr_http2_stream_on_error";
            E.line(`${fn}(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionOnGoaway": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: sessionOnGoaway listener not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length >= 2 ? "scr_http2_goaway_thunk2"
              : cbT.params.length === 1 ? "scr_http2_goaway_thunk1"
              : "scr_http2_goaway_thunk0";
            E.line(`scr_http2_session_on_goaway(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionClosed":
            return finish(`scr_http2_session_closed(${arg(0)})`);
          case "http2.sessionDestroyed":
            return finish(`scr_http2_session_destroyed(${arg(0)})`);
          case "http2.sessionEncrypted":
            return finish(`scr_http2_session_encrypted(${arg(0)})`);
          case "http2.sessionType":
            return finish(`scr_http2_session_type(${arg(0)})`);
          case "http2.sessionAlpn":
            return finish(`scr_http2_session_alpn(${arg(0)})`);
          case "http2.sessionSocket":
            return finish(`scr_http2_session_socket(${arg(0)})`);
          case "http2.streamRespond":
            return stmt(`scr_http2_stream_respond(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http2.streamWrite":
            return stmt(`scr_http2_stream_write_str(${arg(0)}, ${arg(1)})`);
          case "http2.streamWriteBytes":
            return stmt(`scr_http2_stream_write_bytes(${arg(0)}, ${arg(1)})`);
          case "http2.streamEnd":
            return stmt(`scr_http2_stream_end(${arg(0)})`);
          case "http2.streamEndStr":
            return stmt(`scr_http2_stream_end_str(${arg(0)}, ${arg(1)})`);
          case "http2.streamEndBytes":
            return stmt(`scr_http2_stream_end_bytes(${arg(0)}, ${arg(1)})`);
          case "http2.streamClose":
            E.line(`scr_http2_stream_close(${arg(0)}, ${arg(1)}, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.streamCloseCb": {
            const cb = args[2]!;
            E.moveTemp(cb);
            E.line(`scr_http2_stream_close(${arg(0)}, ${arg(1)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.streamDestroy":
            E.line(`scr_http2_stream_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.sessionSettings0":
            E.line(`scr_http2_session_settings(${arg(0)}, NULL, NULL, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.sessionSettings":
            E.line(`scr_http2_session_settings(${arg(0)}, ${arg(1)}, NULL, NULL);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.sessionSettingsDynCb":
            return stmt(`scr_http2_session_settings_dyncb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http2.sessionSettingsCb0": {
            const cb = args[2]!;
            E.moveTemp(cb);
            E.line(`scr_http2_session_settings(${arg(0)}, ${arg(1)}, ${cb.name}, &scr_http2_settings_thunk0);${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionOnSettingsDyn":
            return stmt(`scr_http2_session_on_settings_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "http2.sessionOnSettings0": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http2_session_on_settings(${arg(0)}, ${cb.name}, &scr_http2_settings_thunk0, ${arg(2)}, ${arg(3)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.sessionSettingsGet":
            return finish(`scr_http2_session_settings_get(${arg(0)}, ${arg(1)})`);
          case "http2.sessionPendingSettingsAck":
            return finish(`scr_http2_session_pending_settings_ack(${arg(0)})`);
          case "http2.getDefaultSettings":
            return finish(`scr_http2_get_default_settings()`);
          case "http2.streamSetEncoding":
            return stmt(`scr_http2_stream_set_encoding(${arg(0)}, ${arg(1)})`);
          case "http2.streamSetEncodingRet":
            // the chaining spelling: same write, answers the receiver +1
            return finish(`scr_http2_stream_set_encoding_ret(${arg(0)}, ${arg(1)})`);
          case "http2.streamResume":
            E.line(`scr_http2_stream_resume(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.streamPause":
            E.line(`scr_http2_stream_pause(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http2.streamOnData": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: streamOnData callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_net_data_thunk0"
              : cbT.params[0]!.kind === "dyn" ? "scr_net_data_thunk_dyn"
              : cbT.params[0]!.kind === "string" ? "scr_net_data_thunk_str"
              : "scr_net_data_thunk_bytes";
            E.line(`scr_http2_stream_on_data(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.streamOnEnd":
          case "http2.streamOnClose":
          case "http2.streamOnAborted": {
            const cb = args[1]!;
            E.moveTemp(cb);
            const fn = e.fn === "http2.streamOnEnd" ? "scr_http2_stream_on_end"
              : e.fn === "http2.streamOnClose" ? "scr_http2_stream_on_close"
              : "scr_http2_stream_on_aborted";
            E.line(`${fn}(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.streamOnResponse": {
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_http2_stream_on_response(${arg(0)}, ${cb.name}, &scr_http2_resp_thunk, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http2.streamId":
            return finish(`scr_http2_stream_id(${arg(0)})`);
          case "http2.streamRstCode":
            return finish(`scr_http2_stream_rst_code(${arg(0)})`);
          case "http2.streamDestroyed":
            return finish(`scr_http2_stream_destroyed(${arg(0)})`);
          case "http2.streamClosed":
            return finish(`scr_http2_stream_closed(${arg(0)})`);
          case "http2.streamAborted":
            return finish(`scr_http2_stream_aborted(${arg(0)})`);
          case "http2.streamPending":
            return finish(`scr_http2_stream_pending(${arg(0)})`);
          case "http2.streamSession":
            return finish(`scr_http2_stream_session(${arg(0)})`);
          case "error.msgDyn":
            return finish(`scr_error_message_dyn(${arg(0)})`);
          case "dyn.toStringCoerce":
            // +1 string or NULL with the exception pending (user
            // toString/valueOf throws propagate). Borrows the dyn.
            return finish(`scr_dyn_string_coerce_js(${arg(0)})`);
          case "error.nodeThrow":
            // The compiler-resolved Node-parity throw (always throws —
            // the typed dummy is abandoned by the pending check's
            // unwind; releases are NULL-tolerant). Borrows both strings.
            return finish(
              `(scr_throw_node_coded(${arg(0)}, ${arg(1)}, ${arg(2)}), ${isRefCounted(e.type) ? `(${cType(e.type).trim()})NULL` : "0"})`,
            );
          case "global.esmRequireThrow":
            // An ES module's require read: the ReferenceError plus the
            // decoration Node's uncaught report appends (borrows both strings).
            return finish(
              `(scr_undef_global_read_esm(${arg(0)}, ${arg(1)}), ${isRefCounted(e.type) ? `(${cType(e.type).trim()})NULL` : "0"})`,
            );
          case "global.undefRead":
            // A declare-d const nothing defines: Node's catchable
            // ReferenceError at the access (always throws — the typed
            // dummy is abandoned by the pending check's unwind; releases
            // are NULL-tolerant). Borrows the name string.
            return finish(
              `(scr_undef_global_read(${arg(0)}), ${isRefCounted(e.type) ? `(${cType(e.type).trim()})NULL` : "0"})`,
            );
          case "https.request":
          case "https.requestCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "https.requestCb") {
              const cbT = e.args[9]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: https.requestCb callback not a func");
              const cb = args[9]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            return finish(
              `scr_https_request(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, (const char *)${arg(8)}->data, ${arg(8)}->len, ${cbExpr}, ${adapter})`,
            );
          }
          case "https.requestAgent":
          case "https.requestAgentCb": {
            E.usesTimers = true; // an in-flight request holds the loop open
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "https.requestAgentCb") {
              const cbT = e.args[10]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: https.requestAgentCb callback not a func");
              const cb = args[10]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            return finish(
              `scr_https_request_agent(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, (const char *)${arg(8)}->data, ${arg(8)}->len, ${arg(9)}, ${cbExpr}, ${adapter})`,
            );
          }
          case "https.requestFn":
          case "https.requestFnCb": {
            // The requestFn binding's runtime dial: arg 0 picks the client
            // — a C ternary between the two real entry points over the
            // SAME evaluated argument temps (only one side runs; the cb
            // moves into whichever). The https row's reject/ca args are
            // simply unused on the plain side, like Node's http.request
            // with TLS options.
            E.usesTimers = true; // an in-flight request holds the loop open
            let cbExpr = "NULL";
            let adapter = "NULL";
            if (e.fn === "https.requestFnCb") {
              const cbT = e.args[10]!.type;
              if (cbT.kind !== "func") throw new Error("emitter bug: https.requestFnCb callback not a func");
              const cb = args[10]!;
              E.moveTemp(cb);
              cbExpr = cb.name;
              adapter = cbT.params.length === 0 ? "&scr_http_resp_thunk0" : "&scr_http_resp_thunk_res";
            }
            return finish(
              `(${arg(0)} ? scr_https_request(${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${arg(8)}, (const char *)${arg(9)}->data, ${arg(9)}->len, ${cbExpr}, ${adapter}) : scr_http_request_ex(${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)}, ${arg(7)}, ${cbExpr}, ${adapter}, 80, NULL, NULL))`,
            );
          }
          case "http.clientWrite":
            E.line(`scr_http_client_write_str(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientWriteBytes":
            E.line(`scr_http_client_write_bytes(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientSetTimeout":
            return finish(`scr_http_client_set_timeout_ret(${arg(0)}, ${arg(1)}, NULL)`);
          case "http.clientSetTimeoutOn": {
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_http_client_set_timeout_ret(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "http.reqSetTimeout":
            return finish(`scr_http_req_set_timeout_ret(${arg(0)}, ${arg(1)}, NULL)`);
          case "http.reqSetTimeoutOn": {
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_http_req_set_timeout_ret(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "http.resSetTimeout":
            return finish(`scr_http_res_set_timeout_ret(${arg(0)}, ${arg(1)}, NULL)`);
          case "http.resSetTimeoutOn": {
            const cb = args[2]!;
            E.moveTemp(cb);
            return finish(`scr_http_res_set_timeout_ret(${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "http.clientEnd":
            E.line(`scr_http_client_end(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientEndStr":
            E.line(`scr_http_client_end_str(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientEndBytes":
            E.line(`scr_http_client_end_bytes(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientWriteDyn":
            return stmt(`scr_http_client_write_dynv(${arg(0)}, ${arg(1)})`);
          case "http.clientEndDyn":
            return stmt(`scr_http_client_end_dynv(${arg(0)}, ${arg(1)})`);
          case "http.clientDestroy":
            E.line(`scr_http_client_destroy(${arg(0)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientDestroyErr":
            E.line(`scr_http_client_destroy_err(${arg(0)}, (ScrError *)${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqDestroyErr":
            E.line(`scr_http_req_destroy_err(${arg(0)}, (ScrError *)${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.reqDestroyDyn":
            E.line(`scr_http_req_destroy_dyn(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientDestroyDyn":
            E.line(`scr_http_client_destroy_dyn(${arg(0)}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          case "http.clientPipeFrom":
            E.usesTimers = true;
            return finish(`scr_http_client_pipe_from((ScrStream *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "http.clientDestroyed":
            return finish(`scr_http_client_destroyed(${arg(0)})`);
          case "http.clientReusedSocket":
            return finish(`scr_http_client_reused_socket(${arg(0)})`);
          case "http.clientOnResponse": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.clientOnResponse callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_http_resp_thunk0" : "scr_http_resp_thunk_res";
            E.line(`scr_http_client_on_response(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.clientOnError": {
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: http.clientOnError callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            E.line(`scr_http_client_on_error(${arg(0)}, ${cb.name}, &${adapter}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "http.clientOnTimeout":
          case "http.clientOnClose": {
            const cb = args[1]!;
            E.moveTemp(cb);
            const fn = e.fn === "http.clientOnTimeout" ? "scr_http_client_on_timeout" : "scr_http_client_on_close";
            E.line(`${fn}(${arg(0)}, ${cb.name}, ${arg(2)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "child.onError": {
            // Both error-listener shapes have runtime-provided adapters
            // (constructing the %Error instance needs no program types).
            const cbT = e.args[1]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: child.onError callback not a func");
            const cb = args[1]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            E.line(
              `scr_child_on_error(${arg(0)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`,
            );
            return { name: "", type: e.type };
          }
          // fs/promises: already-settled promises — failures REJECT (the
          // runtime moves the pending exception into the promise), so no
          // pending check here; the await re-throws catchably. args[1] of
          // readFile is the (always-"utf8") encoding, evaluated for
          // JS-exact side-effect order and ignored by the runtime.
          case "crypto.timingSafeEqual":
            // Constant-time over the two values' bytes; throws the
            // length-mismatch RangeError, hence the pending check the
            // MAY_THROW_LIB_FNS membership emits.
            return finish(`scr_crypto_timing_safe_equal(${arg(0)}, ${arg(1)})`);
          case "crypto.randomUUID":
            return finish(`scr_crypto_random_uuid()`);
          case "crypto.randomBytesToString":
            // May throw Node's RangeError (may-throw seed set).
            return finish(`scr_crypto_random_string(${arg(0)}, ${arg(1)})`);
          case "crypto.randomFillDeferred": {
            // The deferral thunk MOVES: the tick queue takes it, or the
            // range ladder releases it on the way out. A queued tick keeps
            // the loop alive, so main must run it (usesTimers). May throw
            // Node's RangeError ladder (may-throw seed set).
            E.usesTimers = true;
            const done = args[4]!;
            E.moveTemp(done);
            return finish(
              `scr_crypto_random_fill_deferred(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${done.name})`,
            );
          }
          case "crypto.randomInt":
            return finish(`scr_crypto_random_int(${arg(0)}, ${arg(1)})`);
          case "crypto.randomBytesAsync":
            return finish(`scr_crypto_random_bytes_async(${arg(0)})`);
          case "crypto.randomIntAsync":
            return finish(`scr_crypto_random_int_async(${arg(0)}, ${arg(1)})`);
          case "crypto.pbkdf2Sha256":
            return finish(`scr_crypto_pbkdf2_sha256(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "crypto.pbkdf2Sha256Async":
            return finish(`scr_crypto_pbkdf2_sha256_async(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "crypto.hkdfSha256":
            return finish(`scr_crypto_hkdf_sha256(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "crypto.getRandomValues":
            // The argument, filled in place and answered (+1, Node's identity). The runtime checks the element type and the 65,536-byte quota.
            return finish(`scr_crypto_get_random_values(${arg(0)})`);
          case "crypto.randomFillSync":
            return finish(`scr_crypto_random_fill_sync(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "crypto.randomFillSyncDyn":
            return finish(`scr_crypto_random_fill_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "crypto.randomBytes":
            // A real u8 Buffer (+1); same RangeError as the composed form.
            return finish(`scr_crypto_random_bytes(${arg(0)})`);
          case "crypto.hashDigestStr":
            return finish(`scr_crypto_hash_digest_str(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "crypto.hashDigestBytes":
            return finish(`scr_crypto_hash_digest_bytes(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "crypto.hashDigestStrRaw":
            return finish(`scr_crypto_hash_digest_str_raw(${arg(0)}, ${arg(1)})`);
          case "crypto.hashDigestBytesRaw":
            return finish(`scr_crypto_hash_digest_bytes_raw(${arg(0)}, ${arg(1)})`);
          // The materialized handle: construction (+1), the two updates
          // (which answer the SAME handle, retained for the chained
          // value), and the two digests.
          case "crypto.createHash":
            return finish(`scr_hash_new(${arg(0)})`);
          case "crypto.hashUpdateStr":
            return finish(`scr_hash_update_str(${arg(0)}, ${arg(1)})`);
          case "crypto.hashUpdateBytes":
            return finish(`scr_hash_update_bytes(${arg(0)}, ${arg(1)})`);
          case "crypto.hashDigestRaw":
            return finish(`scr_hash_digest_raw_buf(${arg(0)})`);
          case "crypto.hashDigestEnc":
            return finish(`scr_hash_digest_enc(${arg(0)}, ${arg(1)})`);
          case "crypto.createHmacBytes":
            return finish(`scr_hmac_new_bytes(${arg(0)}, ${arg(1)})`);
          case "crypto.createHmacStr":
            return finish(`scr_hmac_new_str(${arg(0)}, ${arg(1)})`);
          // Throws Node's TypeError when the KeyObject is an asymmetric one.
          case "crypto.createHmacKey":
            return finish(`scr_hmac_new_key(${arg(0)}, ${arg(1)})`);
          // The cipher family. Every one may raise one of Node's refusals.
          case "cipher.newBytes":
            return finish(`scr_cipher_new_bytes(${arg(0)}, ${arg(1)}, ${arg(2)}, false)`);
          case "decipher.newBytes":
            return finish(`scr_cipher_new_bytes(${arg(0)}, ${arg(1)}, ${arg(2)}, true)`);
          case "cipher.newKey":
            return finish(`scr_cipher_new_key(${arg(0)}, ${arg(1)}, ${arg(2)}, false)`);
          case "decipher.newKey":
            return finish(`scr_cipher_new_key(${arg(0)}, ${arg(1)}, ${arg(2)}, true)`);
          case "cipher.update":
          case "decipher.update":
            return finish(`scr_cipher_update(${arg(0)}, ${arg(1)})`);
          case "cipher.final":
          case "decipher.final":
            return finish(`scr_cipher_final(${arg(0)})`);
          case "cipher.setAAD":
          case "decipher.setAAD":
            return finish(`scr_cipher_set_aad(${arg(0)}, ${arg(1)})`);
          case "cipher.getAuthTag":
            return finish(`scr_cipher_get_auth_tag(${arg(0)})`);
          case "decipher.setAuthTag":
            return finish(`scr_cipher_set_auth_tag(${arg(0)}, ${arg(1)})`);
          case "crypto.hmacUpdateStr":
            return finish(`scr_hmac_update_str(${arg(0)}, ${arg(1)})`);
          case "crypto.hmacUpdateBytes":
            return finish(`scr_hmac_update_bytes(${arg(0)}, ${arg(1)})`);
          case "crypto.hmacDigestRaw":
            return finish(`scr_hmac_digest_raw_buf(${arg(0)})`);
          case "crypto.hmacDigestEnc":
            return finish(`scr_hmac_digest_enc(${arg(0)}, ${arg(1)})`);
          // The Buffer statics (scr_bytes.c): fromStr decodes Node-
          // leniently (never throws), concat copies its borrowed list.
          case "buffer.fromStr":
            return finish(`scr_bytes_from_str(${arg(0)}, ${arg(1)})`);
          case "buffer.fromDyn":
            return finish(`scr_bv_from_dyn(${arg(0)})`);
          case "crypto.inputBytes":
            return finish(`scr_crypto_input_bytes(${arg(0)})`);
          case "crypto.updateStrEnc":
            return finish(`scr_crypto_update_str_enc(${arg(0)}, ${arg(1)})`);
          case "crypto.updateBytesEnc":
            return finish(`scr_crypto_update_bytes_enc(${arg(0)}, ${arg(1)})`);
          case "crypto.inputBytesEnc":
            return finish(`scr_crypto_input_bytes_enc(${arg(0)}, ${arg(1)})`);
          case "text.decodeDyn":
            // TextDecoder.decode over a checked-dynamic value (scr_json.c): +1 string, NULL with the TypeError pending.
            return finish(`scr_text_decode_dyn(${arg(0)})`);
          case "text.destDyn":
            // encodeInto dest over a checked-dynamic value (scr_json.c): +1 bytes, NULL with the TypeError pending.
            return finish(`scr_text_dest_dyn(${arg(0)})`);
          case "bytes.argChk":
            return finish(`scr_bytes_arg_chk(${arg(0)}, ${arg(1)})`);
          case "buffer.concat":
            return finish(`scr_bytes_concat(${arg(0)})`);
          case "buffer.concatLen":
            return finish(`scr_bytes_concat_len(${arg(0)}, ${arg(1)})`);
          case "array.sortDyn":
            return finish(`scr_arr_sort_dyn_inplace(${arg(0)})`);
          case "array.toF64Dyn":
            return finish(`scr_arr_to_f64_dyn(${arg(0)})`);
          case "array.fromDynIter":
            return finish(`scr_arr_from_dyn_iter(${arg(0)}, ${arg(1)})`);
          case "array.toSortedDyn":
            return finish(`scr_arr_to_sorted_dyn(${arg(0)})`);
          case "buffer.concatDyn":
            return finish(`scr_buffer_concat_dyn(${arg(0)})`);
          case "dyn.dataViewNew":
            return finish(`scr_dyn_dataview_new(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.u8ViewNew":
            return finish(`scr_dyn_u8view_new(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "buffer.concatDynLen":
            return finish(`scr_buffer_concat_dyn_len(${arg(0)}, ${arg(1)})`);
          case "buffer.byteLenStr":
            return finish(`scr_bytes_byte_length_str(${arg(0)}, ${arg(1)})`);
          case "buffer.byteLenDyn":
            return finish(`scr_buffer_byte_length_dyn(${arg(0)}, ${arg(1)})`);
          case "buffer.isEncodingDyn":
            return finish(`scr_buffer_is_encoding_dyn(${arg(0)})`);
          case "buffer.isEncoding":
            return finish(`scr_bytes_is_encoding(${arg(0)})`);
          // The bytes flavor trio (scr_bytes.c): the marks stamp a fresh
          // construction and answer it retained (the libFn convention —
          // borrowed argument, owned result); isBuffer reads the stamp
          // and THROWS when the producer never set one.
          case "bytes.markBuffer":
            return finish(`scr_bytes_mark_buffer(${arg(0)})`);
          case "bytes.markPlain":
            return finish(`scr_bytes_mark_plain(${arg(0)})`);
          // The DataView flavor: the third u8 spelling. isDataView never
          // throws -- one producer, so unstamped means "not one".
          case "bytes.markDataView":
            return finish(`scr_bytes_mark_dataview(${arg(0)})`);
          case "bytes.isDataView":
            return finish(`scr_bytes_is_dataview(${arg(0)})`);
          case "bytes.copyAsciiLoop":
            return finish(`scr_bytes_copy_ascii_loop(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "bytes.skipEqual":
            return finish(`scr_bytes_skip_equal(${[0, 1, 2, 3, 4, 5, 6, 7].map(arg).join(", ")})`);
          case "str.asciiSpan":
            return finish(`scr_str_ascii_span(${arg(0)})`);
          case "bytes.toStringEnc":
            return finish(`scr_bytes_to_str_enc(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "bytes.takesNative":
            return finish(`scr_bytes_takes_native(${arg(0)}, ${arg(1)})`);
          case "bytes.isBuffer":
            return finish(`scr_bytes_is_buffer(${arg(0)}, ${arg(1)})`);
          case "dyn.isBuffer":
            return finish(`scr_dyn_is_buffer(${arg(0)}, ${arg(1)})`);
          case "bytes.isPlainU8":
            return finish(`scr_bytes_is_plain_u8(${arg(0)}, ${arg(1)})`);
          // The checked-dynamic compare/equals validators
          // (scr_bytes_io.c): Node's argument ladders throw catchably
          // (may-throw seed set); all dyn args borrowed.
          case "buffer.compareChk":
            return finish(`scr_buffer_compare_chk(${arg(0)}, ${arg(1)})`);
          case "bytes.equalsChk":
            return finish(`scr_bytes_equals_chk(${arg(0)}, ${arg(1)})`);
          case "bytes.compareChk":
            return finish(`scr_bytes_compare_chk(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "buffer.newStringFail":
            return finish(`scr_buffer_new_string_fail(${arg(0)})`);
          case "fs.toUnixTimestamp":
            return finish(`scr_fs_to_unix_timestamp(${arg(0)})`);
          // The fs argument-validation ladders: the always-throw Chk
          // forms (validation error or the trailing fence) take the
          // error.nodeThrow dummy pattern; mkdtempSyncChk and the lchmod
          // pair answer real results on a validated pass.
          case "fs.existsChk":
            E.usesTimers = true; // the scheduled answer holds the loop open
            return finish(`scr_fs_exists_async(${arg(0)}, ${arg(1)})`);
          case "fs.readFileCb":
            E.usesTimers = true;
            return finish(`scr_fs_read_file_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.writeFileOpts":
            return finish(`scr_fs_write_file_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fsp.writeFileOpts":
            return finish(`scr_fsp_write_file_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fs.writeFileCb":
            E.usesTimers = true;
            return finish(`scr_fs_write_file_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fs.appendFileCb":
            E.usesTimers = true;
            return finish(`scr_fs_append_file_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fs.mkdirCb":
            E.usesTimers = true;
            return finish(`scr_fs_mkdir_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.unlinkCb":
            E.usesTimers = true;
            return finish(`scr_fs_unlink_cb(${arg(0)}, ${arg(1)})`);
          case "fs.renameCb":
            E.usesTimers = true;
            return finish(`scr_fs_rename_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.mkdtempCb":
            E.usesTimers = true;
            return finish(`scr_fs_mkdtemp_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.readdirCb":
            E.usesTimers = true;
            return finish(`scr_fs_readdir_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.readdirDyn":
            return finish(`scr_fs_readdir_dyn(${arg(0)}, ${arg(1)})`);
          case "fs.mkdtempSyncOpts":
            return finish(`scr_fs_mkdtemp_sync_opts(${arg(0)}, ${arg(1)})`);
          case "fs.readCb":
            E.usesTimers = true;
            return finish(`scr_fs_read_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`);
          case "fs.lchmodCb":
            E.usesTimers = true;
            return finish(`scr_fs_lchmod_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.openCb":
            E.usesTimers = true;
            return finish(`scr_fs_open_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "fs.closeCb":
            E.usesTimers = true;
            return finish(`scr_fs_close_cb(${arg(0)}, ${arg(1)})`);
          case "fs.writeCb":
            E.usesTimers = true;
            return finish(`scr_fs_write_cb(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "fs.chmodCb":
            E.usesTimers = true;
            return finish(`scr_fs_chmod_cb(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.lchmodSyncChk":
            return finish(`scr_fs_lchmod_sync_chk(${arg(0)}, ${arg(1)})`);
          case "fsp.lchmodChk":
            return finish(`scr_fsp_lchmod_chk(${arg(0)}, ${arg(1)})`);
          case "fsp.readdirDyn":
            return finish(`scr_fsp_readdir_dyn(${arg(0)}, ${arg(1)})`);
          case "error.argTypeThrow":
            // Always throws with the runtime-rendered Received tail (the
            // error.nodeThrow dummy pattern). Borrows all three.
            return finish(
              `(scr_throw_arg_type(${arg(0)}, ${arg(1)}, ${arg(2)}), ${isRefCounted(e.type) ? `(${cType(e.type).trim()})NULL` : "0"})`,
            );
          case "error.propTypeThrow":
            // The property flavor ("The \"options.x\" property must be
            // ...") — same always-throw dummy pattern.
            return finish(
              `(scr_throw_prop_type(${arg(0)}, ${arg(1)}, ${arg(2)}), ${isRefCounted(e.type) ? `(${cType(e.type).trim()})NULL` : "0"})`,
            );
          // The fs Buffer forms (scr_bytes_io.c): the sync pair throws
          // like the utf8 forms (may-throw seed set); the promise form
          // rejects instead.
          case "fs.readFileSyncBytes":
            return finish(`scr_fs_read_file_bytes(${arg(0)})`);
          case "fs.writeFileSyncBytes":
            return finish(`scr_fs_write_file_bytes(${arg(0)}, ${arg(1)})`);
          case "fsp.readFileBytes":
            return finish(`scr_fsp_read_file_bytes(${arg(0)})`);
          // zlib (scr_zlib.c — linked only when these appear on the IR):
          // inflate throws on corrupt input (may-throw seed set).
          case "zlib.syncDyn":
            // op, data, options: borrowed dyn operands; +1 Buffer or a pending throw.
            return finish(`scr_zlib_sync_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "zlib.cbDyn":
            // op, data, options-or-callback, callback-or-undefined; schedules an immediate.
            E.usesTimers = true; // the scheduled immediate needs the loop
            return finish(`scr_zlib_cb_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "zlib.deflateSync":
            return finish(`scr_zlib_deflate(${arg(0)})`);
          case "zlib.inflateSync":
            return finish(`scr_zlib_inflate(${arg(0)})`);
          case "zlib.gzipSync":
            return finish(`scr_zlib_gzip(${arg(0)})`);
          case "zlib.gunzipSync":
            return finish(`scr_zlib_gunzip(${arg(0)})`);
          case "zlib.unzipSync":
            return finish(`scr_zlib_unzip(${arg(0)})`);
          case "zlib.deflateAsync":
            return finish(`scr_zlib_deflate_async(${arg(0)})`);
          case "zlib.deflateAsyncLevel":
            return finish(`scr_zlib_deflate_async_level(${arg(0)}, ${arg(1)})`);
          case "zlib.unzipAsync":
            return finish(`scr_zlib_unzip_async(${arg(0)})`);
          case "zlib.deflateRawSync":
            return finish(`scr_zlib_deflate_raw(${arg(0)})`);
          case "zlib.inflateRawSync":
            return finish(`scr_zlib_inflate_raw(${arg(0)})`);
          case "zlib.deflateRawAsync":
            return finish(`scr_zlib_deflate_raw_async(${arg(0)})`);
          case "zlib.inflateRawAsync":
            return finish(`scr_zlib_inflate_raw_async(${arg(0)})`);
          // The streaming decompressors (scr_zlib_stream.c). One symbol
          // taking the MODE, the scr_zlib_gunzip/scr_zlib_unzip shape:
          // the mode is a constant of the call site, so it belongs on
          // this side of the boundary rather than on the lib fn.
          case "zlib.createInflate":
            return finish(`scr_zlib_create_inflate()`);
          case "zlib.createInflateRaw":
            return finish(`scr_zlib_create_inflate_raw()`);
          case "zlib.createGunzip":
            return finish(`scr_zlib_create_gunzip()`);
          case "zlib.createUnzip":
            return finish(`scr_zlib_create_unzip()`);
          case "zlib.createStream":
            E.usesTimers = true;
            return finish(`scr_zlib_create_stream(${arg(0)}, ${arg(1)})`);
          case "zlib.flush":
            E.usesTimers = true;
            return finish(`scr_zlib_flush((ScrStream *)${arg(0)}, ${arg(1)}, NULL)`);
          case "zlib.flushCb": {
            E.usesTimers = true;
            const cb = args[2]!;
            E.moveTemp(cb); // the user's callback MOVES
            return finish(`scr_zlib_flush((ScrStream *)${arg(0)}, ${arg(1)}, ${cb.name})`);
          }
          case "zlib.params": {
            E.usesTimers = true;
            const cb = args[3]!;
            E.moveTemp(cb);
            return finish(`scr_zlib_params((ScrStream *)${arg(0)}, ${arg(1)}, ${arg(2)}, ${cb.name})`);
          }
          case "zlib.reset":
            return finish(`scr_zlib_reset((ScrStream *)${arg(0)})`);
          case "zlib.close":
            E.usesTimers = true;
            return finish(`scr_zlib_close((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "zlib.bytesWritten":
            return finish(`scr_zlib_bytes_written((ScrStream *)${arg(0)})`);
          case "process.stdoutWriteBytes":
            return finish(`scr_process_stdout_write_bytes(${arg(0)})`);
          case "process.stderrWriteBytes":
            return finish(`scr_process_stderr_write_bytes(${arg(0)})`);
          case "tp.setTimeout":
            return finish(`scr_tp_set_timeout(${arg(0)})`);
          case "tp.setImmediate":
            return finish(`scr_tp_set_immediate()`);
          case "tp.setTimeoutVoid":
          case "tp.setTimeoutVoidS": {
            // undefined value: no payload, kind 3 (the void resolve).
            const sigV = fn === "tp.setTimeoutVoidS" ? arg(1) : "NULL";
            const refedV = arg(fn === "tp.setTimeoutVoidS" ? 2 : 1);
            return finish(`scr_tp_set_timeout_v(${arg(0)}, 3, 0.0, NULL, NULL, NULL, NULL, ${sigV}, ${refedV})`);
          }
          case "tp.setTimeoutV":
          case "tp.setTimeoutVS": {
            // timers/promises setTimeout(delay, value[, options]) — the value/
            // options form (scr_abort.c). Payload kind by the value's IR type:
            // f64 (0), bool (1), void (3), anything else refcounted (4), whose
            // owned temp moves into the runtime with the type's helpers.
            const vT = e.args[1]!.type;
            const sig = fn === "tp.setTimeoutVS" ? arg(2) : "NULL";
            const refed = arg(fn === "tp.setTimeoutVS" ? 3 : 2);
            if (vT.kind === "f64") {
              return finish(`scr_tp_set_timeout_v(${arg(0)}, 0, ${arg(1)}, NULL, NULL, NULL, NULL, ${sig}, ${refed})`);
            }
            if (vT.kind === "bool") {
              return finish(`scr_tp_set_timeout_v(${arg(0)}, 1, (${arg(1)}) ? 1.0 : 0.0, NULL, NULL, NULL, NULL, ${sig}, ${refed})`);
            }
            if (vT.kind === "void") {
              return finish(`scr_tp_set_timeout_v(${arg(0)}, 3, 0.0, NULL, NULL, NULL, NULL, ${sig}, ${refed})`);
            }
            const va = vAdapters(vT);
            E.moveTemp(args[1]!);
            return finish(
              `scr_tp_set_timeout_v(${arg(0)}, 4, 0.0, (void *)${arg(1)}, (void *(*)(void *))&${va.retain}, (void (*)(void *))&${va.release}, ${E.traceArgC(vT)}, ${sig}, ${refed})`,
            );
          }
          case "tp.intervalOpen":
            return finish(`scr_tp_interval_open(${arg(0)}, ${arg(1)})`);
          case "tp.intervalOpenS":
            return finish(`scr_tp_interval_open_s(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "tp.intervalNext":
            return finish(`scr_tp_interval_next(${arg(0)})`);
          case "tp.intervalClose":
            return finish(`scr_tp_interval_close(${arg(0)})`);
          case "tp.intervalCloseP":
            return finish(`scr_tp_interval_close_p(${arg(0)})`);
          case "tp.intervalAwaitClose":
            return finish(`scr_tp_interval_await_close(${arg(0)})`);
          case "dc.channel":
            return finish(`scr_dc_channel(${arg(0)})`);
          case "dc.channelDyn":
            return finish(`scr_dc_channel_dyn(${arg(0)})`);
          case "dc.tracingChannelDyn":
            return finish(`scr_dc_tracing_channel_dyn(${arg(0)})`);
          case "dc.boxChan":
            return finish(`scr_dc_box_chan(${arg(0)})`);
          case "dc.boxTc":
            return finish(`scr_dc_box_tc(${arg(0)})`);
          case "dc.unboxChan":
            return finish(`scr_dc_unbox_chan(${arg(0)})`);
          case "dc.unboxTc":
            return finish(`scr_dc_unbox_tc(${arg(0)})`);
          case "dc.subscribe":
            return finish(`scr_dc_subscribe(${arg(0)}, ${arg(1)})`);
          case "dc.unsubscribe":
            return finish(`scr_dc_unsubscribe(${arg(0)}, ${arg(1)})`);
          case "dc.hasSubscribers":
            return finish(`scr_dc_has_subscribers(${arg(0)})`);
          case "dc.publish":
            return finish(`scr_dc_publish(${arg(0)}, ${arg(1)})`);
          case "dc.chanSubscribe":
            return finish(`scr_dc_chan_subscribe(${arg(0)}, ${arg(1)})`);
          case "dc.chanUnsubscribe":
            return finish(`scr_dc_chan_unsubscribe(${arg(0)}, ${arg(1)})`);
          case "dc.chanHasSubscribers":
            return finish(`scr_dc_chan_has_subscribers(${arg(0)})`);
          case "dc.chanName":
            return finish(`scr_dc_chan_name(${arg(0)})`);
          case "timers.setImmediateFnValue":
            // Calling the minted value schedules a real immediate — the
            // loop must run to fire it.
            E.usesTimers = true;
            return finish(`scr_set_immediate_dyn_value()`);
          case "timers.setTimeoutFnValue":
            E.usesTimers = true;
            return finish(`scr_set_timeout_dyn_value()`);
          case "timers.setIntervalFnValue":
            E.usesTimers = true;
            return finish(`scr_set_interval_dyn_value()`);
          case "dyn.structuredCloneFnValue":
            return finish(`scr_structured_clone_dyn_value()`);
          case "timers.immediatePromise":
            E.usesTimers = true;
            return finish(`scr_immediate_promise()`);
          case "dc.tracingChannel":
            return finish(`scr_dc_tracing_channel(${arg(0)})`);
          case "dc.tracingChannelOf":
            return finish(`scr_dc_tracing_channel_of(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "dc.tcChannel":
            return finish(`scr_dc_tc_channel(${arg(0)}, ${arg(1)})`);
          case "dc.tcHasSubscribers":
            return finish(`scr_dc_tc_has_subscribers(${arg(0)})`);
          case "dc.tcSubscribe":
            return finish(`scr_dc_tc_subscribe(${arg(0)}, ${arg(1)})`);
          case "dc.tcUnsubscribe":
            return finish(`scr_dc_tc_unsubscribe(${arg(0)}, ${arg(1)})`);
          case "dc.tcTraceSync":
            return finish(`scr_dc_tc_trace_sync(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "dc.tcTraceCallback":
            return finish(`scr_dc_tc_trace_callback(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.expectsErrDyn":
            return finish(`scr_assert_expects_err_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "async.hop":
            E.usesTimers = true;
            if (E.currentCoro !== null) {
              // STACKLESS: the hop is a POINT now, so it draws a state index
              // from the same counter an await does and resumes at its own
              // label. Same bound check, same reason -- a point emitted twice
              // writes a state the dispatch has no case for, and the resume
              // takes default: abort().
              emitCoroHop(
                E,
                E.currentFn!,
                E.currentCoro,
                E.coroDrawState(E.currentFn!.name, E.currentCoro.points.length),
              );
              // No pending check: a hop carries no operand, so there is no
              // rejection for it to re-throw. The fiber arm emits none either.
              return finish(`((void)0)`);
            }
            throw new Error(`emitter bug: ${E.currentFn?.name ?? "?"} holds an async.hop outside a stackless frame (the fiber lane is gone)`);
          case "promise.adaptHas":
            return finish(`scr_promise_adapt_has(${arg(0)}, ${arg(1)})`);
          case "promise.adaptGet":
            return finish(`scr_promise_adapt_get(${arg(0)}, ${arg(1)})`);
          case "promise.adaptPut":
            return finish(`scr_promise_adapt_put(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "promise.claim":
            return finish(`scr_promise_claim(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "promise.asDyn":
            return finish(`scr_promise_as_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "promise.asTyped":
            return finish(`scr_promise_as_typed(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "promise.payloadF64":
            return finish(`scr_promise_payload_f64(${arg(0)})`);
          case "promise.payloadBool":
            return finish(`scr_promise_payload_bool(${arg(0)})`);
          case "promise.payloadStr":
            return finish(`scr_promise_payload_str(${arg(0)})`);
          case "promise.payloadRef":
            return finish(`(${cType(e.type).trim()})scr_promise_payload_as(${arg(0)}, ${e.type.kind === "dyn" ? "SCR_REPR_DYN" : "SCR_REPR_TYPED"})`);
          case "async.awaitDyn":
            throw new Error("emitter bug: async.awaitDyn has no lowering (it was fiber-only and nothing mints it any more)");
          case "als.new":
            return finish(`scr_als_new()`);
          case "als.get":
            return finish(`scr_als_get(${arg(0)})`);
          case "als.run":
            return finish(`scr_als_run(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "als.exitRun":
            return finish(`scr_als_exit_run(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "als.enterWith":
            return finish(`scr_als_enter_with(${arg(0)}, ${arg(1)})`);
          case "als.disable":
            return finish(`scr_als_disable(${arg(0)})`);
          case "dc.chanBindStore":
            return finish(`scr_dc_chan_bind_store(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dc.chanUnbindStore":
            return finish(`scr_dc_chan_unbind_store(${arg(0)}, ${arg(1)})`);
          case "dc.chanRunStores":
            return finish(`scr_dc_chan_run_stores(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "dc.tcTracePromise":
            // The reaction fiber needs the loop to drain it.
            E.usesTimers = true;
            return finish(`scr_dc_tc_trace_promise(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "process.onWarning":
            return finish(`scr_process_on_warning(${arg(0)})`);
          case "process.offWarning":
            return finish(`scr_process_off_warning(${arg(0)})`);
          case "cjs.cycleLoading":
            return finish(`${E.mod.lib === undefined ? "scr_proc_cycle_loading" : "scr_dyn_cycle_loading"}(${arg(0)})`);
          case "cjs.cycleLoaded":
            return finish(`scr_dyn_cycle_loaded(${arg(0)})`);
          case "process.emitWarning":
            return finish(`scr_process_emit_warning(${arg(0)})`);
          case "util.deprecationWarn":
            return finish(`scr_util_deprecation_warn(${arg(0)})`);
          case "process.onUnhandledRejection":
            // The completed-checkpoint report dispatches the listeners.
            E.usesTimers = true;
            return finish(`scr_process_on_unhandled_rejection(${arg(0)}, ${arg(1)})`);
          case "process.offUnhandledRejection":
            return finish(`scr_process_off_unhandled_rejection(${arg(0)})`);
          case "process.onRejectionHandled":
            // Fires after a reported promise gains a handler — the loop
            // must be live for the checkpoint report to run.
            E.usesTimers = true;
            return finish(`scr_process_on_rejection_handled(${arg(0)}, ${arg(1)})`);
          case "process.offRejectionHandled":
            return finish(`scr_process_off_rejection_handled(${arg(0)})`);
          case "fsp.readFile":
            return finish(`scr_fsp_read_file(${arg(0)})`);
          case "fsp.writeFile":
            return finish(`scr_fsp_write_file(${arg(0)}, ${arg(1)})`);
          case "fsp.mkdir":
            return finish(`scr_fsp_mkdir(${arg(0)})`);
          case "fsp.mkdirMode":
            return finish(`scr_fsp_mkdir_mode(${arg(0)}, ${arg(1)})`);
          case "fsp.mkdirRecursive":
            return finish(`scr_fsp_mkdir_recursive(${arg(0)})`);
          case "fsp.mkdirRecursiveMode":
            return finish(`scr_fsp_mkdir_recursive_mode(${arg(0)}, ${arg(1)})`);
          case "fsp.unlink":
            return finish(`scr_fsp_unlink(${arg(0)})`);
          case "fsp.rename":
            return finish(`scr_fsp_rename(${arg(0)}, ${arg(1)})`);
          case "fsp.chmod":
            return finish(`scr_fsp_chmod(${arg(0)}, ${arg(1)})`);
          case "fsp.readdir":
            return finish(`scr_fsp_readdir(${arg(0)})`);
          case "fsp.rmOpts":
            return finish(`scr_fsp_rm_opts(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fsp.rm":
            return finish(`scr_fsp_rm(${arg(0)})`);
          case "fsp.stat":
            return finish(`scr_fsp_stat(${arg(0)})`);
          case "fsp.open":
            return finish(`scr_fsp_open(${arg(0)}, ${arg(1)})`);
          case "fh.read":
            return finish(`scr_fh_read_into(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "fh.readCur":
            return finish(`scr_fh_read_cur(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fh.close":
            return finish(`scr_fh_close(${arg(0)})`);
          case "fh.fd":
            return finish(`scr_fh_fd(${arg(0)})`);
          case "process.argv":
            return finish(`scr_process_argv()`);
          case "process.platform":
            return finish(`scr_process_platform()`);
          case "process.cwd":
            return finish(`scr_process_cwd()`);
          case "process.stdoutWrite":
            return finish(`scr_process_stdout_write(${arg(0)})`);
          case "process.stderrWrite":
            return finish(`scr_process_stderr_write(${arg(0)})`);
          case "process.envGet": {
            // getenv(3): +1 fresh string, or NULL when unset. The union
            // construction is type-directed HERE — the runtime knows no
            // tags: present wraps the string arm (ownership of the fresh
            // string MOVES into the box), absent yields the interned
            // immortal undefined-arm instance (releases no-op on it).
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: process.envGet result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: process.envGet union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_env_get(${arg(0)})`);
            E.moveTemp(s); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          case "process.envSet":
            return finish(`scr_env_set(${arg(0)}, ${arg(1)})`);
          case "process.envUnset":
            return finish(`scr_env_unset(${arg(0)})`);
          case "process.envPairs":
            return finish(`scr_env_pairs()`);
          case "process.pid":
            return finish(`scr_process_pid()`);
          case "error.noMessage":
            return finish(`SCR_ERROR_ABSENT_MESSAGE`);
          case "dyn.this":
            return finish(`scr_dyn_this_get()`);
          case "dyn.thisSloppy":
            return finish(`scr_dyn_this_get_sloppy()`);
          case "dyn.fnIsSig":
            return finish(`scr_dyn_fn_is_sig(${arg(0)}, ${arg(1)})`);
          case "dyn.requireFn":
            return finish(`scr_dyn_require_fn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.tostrClosure":
            return finish(`scr_dyn_tostr_closure(${arg(0)})`);
          case "dyn.moduleNsFinish":
            return finish(`scr_dyn_module_ns_finish(${arg(0)})`);
          case "dyn.integrity":
            return finish(`scr_dyn_integrity(${arg(0)}, ${arg(1)})`);
          case "dyn.isAbsent":
            return finish(`scr_dyn_is_absent(${arg(0)})`);
          case "dyn.isGlobalThis":
            return finish(`scr_dyn_is_global_this(${arg(0)})`);
          case "dyn.thisPush":
            // Opens the ambient-receiver window for the wrapper's extent
            // (the value is borrowed here and retained by the runtime for
            // the window). Its `finally` emits the pop.
            return finish(`scr_dyn_this_push_dyn(${arg(0)})`);
          case "dyn.thisPop":
            return finish(`scr_dyn_this_pop()`);
          case "process.getuid":
            return finish(`scr_process_getuid()`);
          case "process.uptime":
            return finish(`scr_process_uptime()`);
          case "perf.now":
            return finish(`scr_perf_now()`);
          case "process.rss":
            return finish(`scr_process_rss()`);
          case "process.availableMemory":
            return finish(`scr_available_memory()`);
          case "process.constrainedMemory":
            return finish(`scr_constrained_memory()`);
          case "process.cpuUser":
            return finish(`scr_cpu_user()`);
          case "process.cpuSystem":
            return finish(`scr_cpu_system()`);
          case "process.cpuUserDiff":
            return finish(`scr_cpu_user_diff(${arg(0)})`);
          case "process.cpuSystemDiff":
            return finish(`scr_cpu_system_diff(${arg(0)})`);
          case "process.threadCpuUser":
            return finish(`scr_thread_cpu_user()`);
          case "process.threadCpuSystem":
            return finish(`scr_thread_cpu_system()`);
          case "process.threadCpuUserDiff":
            return finish(`scr_thread_cpu_user_diff(${arg(0)})`);
          case "process.threadCpuSystemDiff":
            return finish(`scr_thread_cpu_system_diff(${arg(0)})`);
          case "process.cpuPrevValidate":
            // MAY THROW: negative/non-finite prev fields raise Node's
            // ERR_INVALID_ARG_VALUE RangeError (finish emits the check).
            return finish(`scr_cpu_prev_validate(${arg(0)}, ${arg(1)})`);
          case "process.rusage":
            return finish(`scr_process_rusage(${arg(0)})`);
          case "process.activeResources":
            // The loop's bookkeeping needs the loop linked.
            E.usesTimers = true;
            return finish(`scr_active_resources()`);
          case "process.getgid":
            return finish(`scr_process_getgid()`);
          case "process.execPath":
            return finish(`scr_process_exec_path()`);
          case "process.arch":
            return finish(`scr_process_arch()`);
          case "process.version":
            return finish(`scr_process_version()`);
          case "process.versionsNode":
            return finish(`scr_process_versions_node()`);
          case "process.versionsOpenssl":
            return finish(`scr_process_versions_openssl()`);
          case "process.umask":
            return finish(`scr_process_umask(${arg(0)})`);
          case "process.chdir":
            return finish(`scr_process_chdir(${arg(0)})`);
          case "process.exiting":
            return finish(`scr_process_exiting()`);
          case "net.getAutoSelTimeout":
            return finish(`scr_net_get_autosel_timeout()`);
          case "net.setAutoSelTimeout":
            return finish(`scr_net_set_autosel_timeout(${arg(0)})`);
          case "navigator.userAgent":
            return finish(`scr_navigator_user_agent()`);
          case "navigator.platform":
            return finish(`scr_navigator_platform()`);
          case "navigator.hardwareConcurrency":
            return finish(`scr_navigator_hardware_concurrency()`);
          case "netaddr.isIP":
            return finish(`scr_netaddr_is_ip(${arg(0)})`);
          case "netaddr.isIPv4":
            return finish(`scr_netaddr_is_ipv4(${arg(0)})`);
          case "netaddr.isIPv6":
            return finish(`scr_netaddr_is_ipv6(${arg(0)})`);
          case "fs.realpathSync":
            return finish(`scr_fs_realpath(${arg(0)})`);
          case "process.kill":
            // Throws Node's kill errors (bad pid TypeError, unknown-signal
            // TypeError, ESRCH/EPERM Error); the pending check comes from
            // the may-throw set.
            return finish(`scr_process_kill_named(${arg(0)}, ${arg(1)})`);
          case "process.killNum":
            return finish(`scr_process_kill(${arg(0)}, ${arg(1)})`);
          case "process.exit":
            // Flushes stdout and _Exit()s — never returns (exit handlers,
            // including the RC audit, deliberately do not run).
            return finish(`scr_process_exit(${arg(0)})`);
          case "process.exitDyn":
            return finish(`scr_process_exit_dyn(${arg(0)})`);
          case "process.onUncaught":
            // An escaped throw in a later turn reaches the listener, so the loop must run.
            E.usesTimers = true;
            return finish(`scr_process_on_uncaught_exception(${arg(0)}, ${arg(1)})`);
          case "process.offUncaught":
            return finish(`scr_process_off_uncaught_exception(${arg(0)})`);
          case "process.exitDefault":
            return finish(`scr_process_exit_default()`);
          case "process.exitCodeSetF64":
            return finish(`scr_process_exitcode_set_f64(${arg(0)})`);
          case "process.exitCodeSet":
            return finish(`scr_process_exitcode_set(${arg(0)})`);
          case "process.depFlagGet":
            return finish(`scr_process_dep_flag_get(${arg(0)})`);
          case "process.depFlagSet":
            return finish(`scr_process_dep_flag_set(${arg(0)}, ${arg(1)})`);
          case "process.nextTickDyn":
            return finish(`scr_process_next_tick_dyn(${arg(0)}, ${arg(1)})`);
          case "process.noDeprecationIsTrue":
            return finish(`scr_process_no_deprecation_is_true()`);
          case "process.exitCodeGet":
            return finish(`scr_process_exitcode_get()`);
          case "timers.setTimeout": {
            // The loop owns the callback until it fires.
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_set_timeout(${cb.name}, ${arg(1)})`);
          }
          case "timers.setInterval": {
            // The loop owns the callback until clearInterval; the f64
            // handle comes back. A live interval keeps the loop alive.
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_set_interval(${cb.name}, ${arg(1)})`);
          }
          case "timers.clearInterval":
            return finish(`scr_clear_interval(${arg(0)})`);
          case "timers.setTimeoutHandle": {
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_set_timeout_handle(${cb.name}, ${arg(1)})`);
          }
          case "timers.clearTimeout":
            return finish(`scr_clear_interval(${arg(0)})`);
          case "timers.unref":
            // Returns the handle for chaining (comma expr: bookkeep, yield).
            return E.newTemp(e.type, `(scr_timer_unref(${arg(0)}), ${arg(0)})`);
          case "timers.ref":
            return E.newTemp(e.type, `(scr_timer_ref(${arg(0)}), ${arg(0)})`);
          case "timers.hasRef":
            return finish(`scr_timer_has_ref(${arg(0)})`);
          case "timers.refresh":
            return E.newTemp(e.type, `(scr_timer_refresh(${arg(0)}), ${arg(0)})`);
          case "timers.setImmediate": {
            // The loop owns the callback until the check phase fires it.
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_set_immediate(${cb.name})`);
          }
          case "timers.queueMicrotask": {
            // The envelope owns the callback until the drain runs it; the
            // loop must run so a main-queued microtask fires after %main.
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_queue_microtask(${cb.name})`);
          }
          case "timers.queueMicrotaskDyn":
            // Borrowed dyn; a non-function throws ERR_INVALID_ARG_TYPE
            // synchronously (may-throw seed set).
            E.usesTimers = true;
            return finish(`scr_queue_microtask_dyn(${arg(0)})`);
          case "timers.clearImmediate":
            return finish(`scr_clear_immediate(${arg(0)})`);
          case "process.nextTick": {
            // The tick queue owns the callback until the drain fires it;
            // ticks run before promise jobs at every loop checkpoint and
            // keep the loop alive while queued, so main runs the loop.
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_next_tick(${cb.name})`);
          }
          case "timers.immediateUnref":
            return E.newTemp(e.type, `(scr_immediate_unref(${arg(0)}), ${arg(0)})`);
          case "timers.immediateRef":
            return E.newTemp(e.type, `(scr_immediate_ref(${arg(0)}), ${arg(0)})`);
          case "timers.immediateHasRef":
            return finish(`scr_immediate_has_ref(${arg(0)})`);
          case "timers.clearNoop":
            // clearTimeout(null) and friends: Node silently ignores
            // non-handles — nothing runs.
            return { name: "", type: e.type };
          case "js.voidOperand":
            // `void e`'s value: the operand already ran as the enclosing
            // seqExpr's statement, so the leaf itself emits nothing. The
            // consumer (unionWrap's VOID-payload rule) produces the
            // interned `undefined` instance.
            return { name: "", type: e.type };
          case "process.onSignal": {
            // The registry owns the callback (zero-param — frontend-pinned)
            // until off/once removes it. The loop dispatches deliveries.
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            return finish(`scr_signal_on(${arg(0)}, ${cb.name}, ${arg(2)})`);
          }
          case "process.offSignal":
            // Borrowed callback: removal is by pointer identity.
            return finish(`scr_signal_off(${arg(0)}, ${arg(1)})`);
          case "process.onExit": {
            // Runtime adapters cover both shapes (the code is a plain
            // double); the registry owns the callback.
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: process.onExit callback not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter = cbT.params.length === 0 ? "scr_exit_thunk0" : "scr_exit_thunk_code";
            E.line(`scr_process_on_exit(${cb.name}, &${adapter}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "process.offExit":
            return finish(`scr_process_off_exit(${arg(0)})`);
          case "stdin.onData": {
            // A data listener is a consumer: the loop watches fd 0 and
            // stays alive until EOF, so main must run it.
            E.usesTimers = true;
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: stdin.onData callback not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_stdin_data_thunk0" : "scr_stdin_data_thunk_bytes";
            E.line(`scr_stdin_on_data(${cb.name}, &${adapter}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "stdin.onEnd": {
            E.usesTimers = true;
            const cb = args[0]!;
            E.moveTemp(cb);
            return finish(`scr_stdin_on_end(${cb.name}, ${arg(1)})`);
          }
          case "stdin.onError": {
            // The child error adapters fit exactly (message → %Error).
            E.usesTimers = true;
            const cbT = e.args[0]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: stdin.onError callback not a func");
            const cb = args[0]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
            E.line(`scr_stdin_on_error(${cb.name}, &${adapter}, ${arg(1)});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          case "stdin.nextChunk":
            // +1 promise of the next chunk (empty = EOF); the await parks
            // the fiber while the loop watches fd 0.
            E.usesTimers = true;
            return finish(`scr_stdin_next_chunk()`);
          case "error.new": {
            // Which builtin the runtime constructs is named by the RESULT
            // type; the message is borrowed (the runtime retains its copy).
            // Never throws.
            if (e.type.kind !== "object") throw new Error("emitter bug: error.new result is not a class");
            const rec = RUNTIME_ERROR_CLASSES.get(e.type.className);
            if (!rec) throw new Error(`emitter bug: error.new of ${e.type.className}`);
            return finish(`scr_error_new(${rec.kind}, ${arg(0)})`);
          }
          case "error.ctor": {
            // super(message) into the builtin base: stamps name/message on
            // the receiver (borrowed, like the message). The RECEIVER'S
            // static class names which builtin name to stamp.
            const recvT = e.args[0]!.type;
            if (recvT.kind !== "object") throw new Error("emitter bug: error.ctor receiver is not a class");
            const rec = RUNTIME_ERROR_CLASSES.get(recvT.className);
            if (!rec) throw new Error(`emitter bug: error.ctor on ${recvT.className}`);
            return finish(`scr_error_init(${arg(0)}, ${rec.kind}, ${arg(1)})`);
          }
          case "error.toString":
            // Borrowed receiver; +1 "name: message" (Node's toString rules).
            return finish(`scr_error_to_string(${arg(0)})`);
          case "error.propSet":
            // Borrowed receiver (any error-hierarchy struct: the ScrError
            // prefix leads every subclass), key and dyn value.
            return finish(`scr_error_prop_set((ScrError *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "error.setCause":
            // Borrowed receiver and dyn value: the error's own hidden `cause`.
            return finish(`scr_error_set_cause((ScrError *)${arg(0)}, ${arg(1)})`);
          case "error.installOptions":
            // Borrowed receiver and dyn options (InstallErrorCause): the
            // [[HasProperty]] / [[Get]] of `cause` run in the runtime.
            return finish(`scr_error_install_options((ScrError *)${arg(0)}, ${arg(1)})`);
          case "error.installRequiredCause":
            // Borrowed receiver and dyn options: the cause member is present by type.
            return finish(`scr_error_install_required_cause((ScrError *)${arg(0)}, ${arg(1)})`);
          case "error.propGet":
            // +1 dyn value (the dyn undefined when absent).
            return finish(`scr_error_prop_get((ScrError *)${arg(0)}, ${arg(1)})`);
          case "error.captureStack":
            // Borrowed %Error receiver: forget the memoised stack header.
            return finish(`scr_error_capture_stack((ScrError *)${arg(0)})`);
          case "error.stack":
            // Borrowed receiver; +1 the MEMOISED header. The receiver may be
            // a user subclass struct -- the %stack slot sits in its ScrError
            // prefix, like %code.
            return finish(`scr_error_stack((ScrError *)${arg(0)})`);
          case "error.newDom":
            // new DOMException(message?, nameOrOptions?) — both dyn args
            // borrowed (WebIDL resolution runs in the runtime); +1
            // %DOMException. Never throws.
            return finish(`scr_domex_new(${arg(0)}, ${arg(1)})`);
          case "error.domCode":
            // The WebIDL legacy numeric code (0 off-table). Borrowed.
            return finish(`scr_domex_code(${arg(0)})`);
          case "error.domHasCause":
            // `'cause' in e` — the options form's own-property record.
            return finish(`scr_domex_has_cause(${arg(0)})`);
          case "error.ext":
            return finish(`scr_error_ext_dyn((ScrError *)${arg(0)}, ${arg(1)})`);
          case "error.domCause":
            // +1 cause dyn value (the dyn undefined when absent).
            return finish(`scr_domex_cause(${arg(0)})`);
          case "error.domClone":
            // WebIDL serialization: name/message copy, code re-derives.
            // Borrowed receiver + borrowed options; +1 %DOMException.
            // Option errors throw (may-throw seed set).
            return finish(`scr_domex_clone(${arg(0)}, ${arg(1)})`);
          // The JS operator conversions over dyn operands (scr_json.c):
          // args borrowed, +1 on the dyn result, and the reference kinds
          // take the loud dynCheck throw (may-throw seed set).
          case "dyn.toNumber":
            return finish(`scr_dyn_to_number(${arg(0)})`);
          case "dyn.numberOf":
            return finish(`scr_dyn_number_of(${arg(0)})`);
          case "dyn.add":
            return finish(`scr_dyn_add(${arg(0)}, ${arg(1)})`);
          case "dyn.lt":
            return finish(`scr_dyn_lt(${arg(0)}, ${arg(1)})`);
          case "dyn.le":
            return finish(`scr_dyn_le(${arg(0)}, ${arg(1)})`);
          case "dyn.gt":
            return finish(`scr_dyn_gt(${arg(0)}, ${arg(1)})`);
          case "dyn.ge":
            return finish(`scr_dyn_ge(${arg(0)}, ${arg(1)})`);
          case "dyn.sinkIs": {
            const callee = arg(0);
            const fnName = (e.args[1] as { value: string }).value;
            const tests = [`scr_dyn_is_closure_of(${callee}, (void *)&${E.callTargetC(fnName)})`];
            for (let i = 2; i + 1 < e.args.length; i += 2) {
              tests.push(`scr_dyn_in_mask(${arg(i + 1)}, ${(e.args[i] as { value: number }).value}u)`);
            }
            return finish(tests.join(" && "));
          }
          case "dyn.sinkCall": {
            const fnName = (e.args[1] as { value: string }).value;
            const passed = e.args.slice(2).map((a, i) => (isRefCounted(a.type) ? retainCallC(a.type, arg(i + 2)) : arg(i + 2)));
            const t = E.newTemp(e.type, `${E.callTargetC(fnName)}(${[`scr_dyn_closure_of(${arg(0)})`, ...passed].join(", ")})`);
            E.emitPendingCheck();
            return t;
          }
          case "dyn.sinkBail":
            return finish(`scr_dyn_sink_bail()`);
          case "dyn.sinkBailed":
            return finish(`scr_dyn_is_sink_bail(${arg(0)})`);
          case "dyn.looseEqNum":
            return finish(`scr_dyn_loose_eq_num(${arg(0)}, ${arg(1)})`);
          case "dyn.looseEq":
            return finish(`scr_dyn_loose_eq(${arg(0)}, ${arg(1)})`);
          case "dyn.objKeys":
            return finish(`scr_dyn_obj_keys(${arg(0)})`);
          case "dyn.assign":
            // Object.assign over dyn values: own members copy, the target
            // returns (+1); non-object receivers throw like Node.
            return finish(`scr_dyn_assign(${arg(0)}, ${arg(1)})`);
          case "dyn.restOf":
            // `{ a, ...rest } = o` over a dyn object: every other own property, in order.
            return finish(`scr_dyn_rest_of(${arg(0)}, ${arg(1)})`);
          case "dyn.packPush":
            // Variadic Object.assign's source pack: a plain source
            // retains in (both args borrowed). Never throws.
            return finish(`scr_dyn_pack_push(${arg(0)}, ${arg(1)})`);
          case "dyn.packPushSpread":
            // A spread source flattens through the spread-call walk —
            // V8's exact TypeError texts (may-throw seed set); the string
            // spells the spread expression for the nullish form.
            return finish(`scr_dyn_pack_push_spread(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.packPushSpreadIter":
            // The non-last/multi-spread positions: V8's iterator-protocol
            // failure texts describe the value (may-throw seed set).
            return finish(`scr_dyn_pack_push_spread_iter(${arg(0)}, ${arg(1)})`);
          case "dyn.assignAll":
            // The flattened pack copies onto the target left to right;
            // the target returns (+1). Nullish targets throw like Node.
            return finish(`scr_dyn_assign_all(${arg(0)}, ${arg(1)})`);
          case "dyn.objCreateNullProto":
            // Object.create(null): the fresh null-prototype dictionary
            // (+1). Never throws.
            return finish(`scr_dyn_new_obj_null_proto()`);
          case "dyn.u8Proto":
            // `Uint8Array.prototype`: the same process singleton the
            // constructor's `prototype` is pinned to (+1). Never throws.
            return finish(`scr_dyn_uint8array_prototype()`);
          case "dyn.u8From":
            // `Uint8Array.from`: the process singleton function object,
            // the same box a keyed read off the constructor answers
            // (+1). Never throws — the CALL is where Node's TypeErrors
            // live.
            return finish(`scr_dyn_uint8array_from()`);
          case "dyn.u8Of":
            // `Uint8Array.of`, likewise (+1). Never throws.
            return finish(`scr_dyn_uint8array_of()`);
          case "dyn.webCrypto":
            // `globalThis.crypto` as a value: the WebCrypto process singleton (+1).
            return finish(`scr_dyn_web_crypto()`);
          case "dyn.u8Ctor":
            // `Uint8Array` as a value: the process singleton constructor
            // object (+1 per read, one node per process — the pinned
            // `prototype` and `===` both depend on identity). Never
            // throws.
            return finish(`scr_dyn_uint8array_ctor()`);
          case "dyn.promiseCtor":
            // `Promise` as a value in a JavaScript source: the process singleton function
            // object (+1 per read). Never throws.
            return finish(`scr_dyn_promise_ctor()`);
          case "dyn.bufferValue":
            // A builtin buffer-module member or the Buffer class as a value (+1).
            return finish(`scr_dyn_buffer_value(${arg(0)})`);
          case "dyn.errorClass":
            // A builtin error class as a VALUE (`TypeError` in a JS source): the kind's box (+1).
            return finish(`scr_dyn_error_class_value(${arg(0)})`);
          case "dyn.errorProto":
            // `Error.prototype`: the process singleton (+1 per read, one
            // node per process — identity is what the chain walk and
            // `===` depend on). Never throws.
            return finish(`scr_dyn_error_prototype()`);
          case "dyn.objCreateProto":
            // Object.create(<proto>): a fresh OBJ linked to the borrowed
            // prototype (+1); a primitive argument throws Node's
            // catchable TypeError (may-throw seed set).
            return finish(`scr_dyn_obj_create_proto(${arg(0)})`);
          case "dyn.cloneOwn":
            // Object.create(getPrototypeOf(x), getOwnPropertyDescriptors(x)) over a dyn x:
            // borrowed in, +1 out; a class instance answers its own %dynClone member.
            return finish(`scr_dyn_clone_own(${arg(0)})`);
          case "cls.ordCopy": {
            const t = e.args[0]!.type;
            const bytes = t.kind === "object" ? orderRecordPlanCached(E.mod.classes ?? []).recordBytes(t.className) : 0;
            return finish(bytes > 0 ? `memcpy(${arg(0)}->${ORD_MEMBER}, ${arg(1)}->${ORD_MEMBER}, ${bytes})` : `(void)0`);
          }
          case "cls.propsClone":
            // The field's current property table borrowed, the copy +1 (undefined stays undefined).
            return finish(`scr_cls_props_clone(${arg(0)})`);
          case "dyn.objCreateDescs":
            // Object.create(<proto>, <descriptors>): create, then run
            // ObjectDefineProperties over the map through the EXACT
            // installer (+1 on the created object). Both borrowed; a bad
            // prototype, a bad descriptor and every refusal the
            // installer names all throw catchably (may-throw seed set).
            return finish(`scr_dyn_obj_create_descs(${arg(0)}, ${arg(1)})`);
          case "dyn.objCreateNullDescs":
            // Object.create(null, <descriptors>): the same, over the
            // null-prototype dictionary.
            return finish(`scr_dyn_obj_create_null_descs(${arg(0)})`);
          case "dyn.ownNamesFence":
            // Object.getOwnPropertyNames's guard: void, borrowed, and a
            // throw only for a receiver carrying non-enumerable own
            // properties (may-throw seed set).
            return finish(`scr_dyn_own_names_fence(${arg(0)})`);
          case "dyn.ownNamesCtor":
            // …and its other half: prepend the minted prototype's own
            // `constructor` to the list the keys walk produced. Void,
            // both borrowed, never throws.
            return finish(`scr_dyn_own_names_ctor(${arg(0)}, ${arg(1)})`);
          case "dyn.getOwnPropDesc":
            // Object.getOwnPropertyDescriptor over a dyn receiver: both borrowed, the descriptor object or undefined +1; throws on nullish.
            return finish(`scr_dyn_get_own_desc(${arg(0)}, ${arg(1)})`);
          case "dyn.hasOwn":
            // Object.hasOwn over a dyn receiver (throws on nullish, like
            // Node's ToObject).
            return finish(`scr_dyn_has_own(${arg(0)}, ${arg(1)})`);
          case "dyn.forInKeys":
            // for-in's key list: Object.keys, plus an EventEmitter-rooted instance's inherited enumerable keys.
            return finish(`scr_dyn_forin_keys(${arg(0)})`);
          case "dyn.forInCertain":
            return finish(`scr_dyn_forin_certain(${arg(0)}, ${arg(1)})`);
          case "dyn.forInPlain":
            return finish(`scr_dyn_forin_plain(${arg(0)}, ${arg(1)})`);
          case "dyn.forInAccessor":
            // An own enumerable accessor key of a dyn object (for-in visits it without running the getter).
            return finish(`scr_dyn_for_in_accessor(${arg(0)}, ${arg(1)})`);
          case "dyn.objectToString":
            // Object.prototype.toString.call over a dyn operand; +1 string.
            return finish(`scr_dyn_object_to_string(${arg(0)})`);
          case "dyn.objValues":
            return finish(`scr_dyn_obj_values(${arg(0)})`);
          case "dyn.objEntries":
            return finish(`scr_dyn_obj_entries(${arg(0)})`);
          case "dyn.errInstanceof":
            // The from_error cache resolves the dyn value to its runtime
            // error; the class's stamped interval answers. Never throws.
            return finish(`scr_dyn_err_instanceof(${arg(0)}, ${arg(1)})`);
          case "tls.dynInstanceOf":
            // `u instanceof tls.TLSSocket` on an unknown value: the net-socket handle's
            // TLS transport answers it (scr_tls.c). Borrowed; never throws.
            return finish(`scr_tls_dyn_instanceof(${arg(0)})`);
          case "url.dynInstanceOf":
            return finish(`scr_url_dyn_instanceof(${arg(0)})`);
          case "url.dynIsSearchParams":
            return finish(`scr_url_dyn_is_search_params(${arg(0)})`);
          case "stream.dynInstanceOf":
            // `u instanceof Stream` on an unknown value (scr_stream.c). Borrowed; never throws.
            return finish(`scr_stream_dyn_instanceof(${arg(0)}, ${arg(1)})`);
          case "dyn.structuredClone":
            // Deep dyn clone (+1); option/DataClone/cycle errors throw
            // (may-throw seed set). Both args borrowed.
            return finish(`scr_structured_clone(${arg(0)}, ${arg(1)})`);
          case "dyn.cloneMissing":
            // Always throws ERR_MISSING_ARGS; the result never exists.
            return finish(`scr_structured_clone_missing()`);
          case "dyn.cloneTransferFail":
            // Always throws DataCloneError; the result never exists.
            return finish(`scr_structured_clone_transfer_fail()`);
          case "regex.new":
            // Eager compile: bad patterns/flags throw catchable
            // SyntaxError (may-throw seed set). Borrowed strings; +1.
            return finish(`scr_regex_new(${arg(0)}, ${arg(1)})`);
          // node:events EventEmitter (scr_events_emitter.c — linked
          // exactly when these appear, moduleUsesEmitter). Receivers are
          // borrowed and reinterpret to the runtime's ScrEmitter prefix;
          // the chaining forms answer the receiver +1 (Node's `return
          // this`), cast back to the receiver's static struct.
          case "emitter.new":
            // +1 bare emitter, collector-headered (the registry owns
            // listener closures — unconditionally cycle-capable).
            return finish(`scr_emitter_new()`);
          case "emitter.ctor":
            // super() into the prefix: the allocation already initialized
            // it (registry NULL, display name stamped by the newFn).
            return finish(`scr_emitter_init(${arg(0)})`);
          case "emitter.on": {
            // (recv, name, cb /moves/, once, prepend): the listener rides
            // the registry with its emitted per-signature invoke adapter.
            // May-throw: 'newListener' meta listeners run inside.
            const cbT = e.args[2]!.type;
            const cb = args[2]!;
            E.moveTemp(cb);
            if (
              E.emitterBoxesListeners && cbT.kind === "func" &&
              canBoxFuncIntoDyn(cbT, (id: string) => E.recordsById.get(id), (id: string) => E.unionsById.get(id))
            ) {
              const w = E.emitterBoxedOnFor(cbT);
              return finish(
                `(${cType(e.type).trim()})${w}((ScrEmitter *)${arg(0)}, ${arg(1)}, ${cb.name}, ${arg(3)}, ${arg(4)})`,
              );
            }
            const thunk = E.emitterInvokeThunkFor(cbT);
            return finish(
              `(${cType(e.type).trim()})scr_emitter_on((ScrEmitter *)${arg(0)}, ${arg(1)}, ${cb.name}, &${thunk}, ${arg(3)}, ${arg(4)})`,
            );
          }
          case "emitter.onTwin": {
            // (recv, name, cb /moves/, once, prepend, twin /moves/): emitter.on for a listener a dynamic
            // emit can reach; the ERASED TWIN's dyn box is what such an emit calls.
            const cbT = e.args[2]!.type;
            const twT = e.args[5]!.type;
            if (cbT.kind !== "func" || twT.kind !== "func") throw new Error("emitter bug: emitter.onTwin listener/twin not a func");
            const cb = args[2]!;
            const tw = args[5]!;
            E.moveTemp(cb);
            E.moveTemp(tw);
            const w = E.emitterTwinOnFor(cbT, twT);
            return finish(
              `(${cType(e.type).trim()})${w}((ScrEmitter *)${arg(0)}, ${arg(1)}, ${cb.name}, ${tw.name}, ${arg(3)}, ${arg(4)})`,
            );
          }
          case "emitter.off":
            // (recv, name, cb /borrowed — identity match/). May-throw:
            // 'removeListener' meta listeners run inside.
            return finish(
              `(${cType(e.type).trim()})scr_emitter_off((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)})`,
            );
          case "http.statusCodes":
            return finish(`scr_http_status_codes()`);
          case "emitter.bindNextThis":
            return finish(`scr_emitter_bind_next_this(${arg(0)})`);
          case "emitter.setOwner":
            return finish(`scr_emitter_set_owner((ScrEmitter *)${arg(0)}, ${arg(1)})`);
          case "emitter.checkListener":
            // Node's registration-family listener type check: a
            // non-function dyn throws the catchable ERR_INVALID_ARG_TYPE
            // TypeError (may-throw seed).
            return finish(`scr_emitter_check_listener(${arg(0)})`);
          case "emitter.onDyn": {
            // (recv, name, cb /borrowed dyn — the identity/, adapter
            // /moves/, once, prepend): the ADAPTER (the frontend's
            // dynCheck value — it boxes the tuple to dyn and calls the
            // original) rides the registry with its own invoke thunk; the
            // runtime keeps the original as the entry's identity.
            const adT = e.args[3]!.type;
            const adapter = args[3]!;
            E.moveTemp(adapter);
            const dynThunk = E.emitterInvokeThunkFor(adT);
            return finish(
              `(${cType(e.type).trim()})scr_emitter_on_dyn((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)}, ${adapter.name}, &${dynThunk}, ${arg(4)}, ${arg(5)})`,
            );
          }
          case "emitter.onData": {
            // The stream-'data' registration: same runtime entry as
            // emitter.on, but the DATA invoke thunk (the two-slot payload
            // ABI — see scr_stream_emit_data).
            const cbT = e.args[2]!.type;
            const cb = args[2]!;
            E.moveTemp(cb);
            const thunk = E.streamDataThunkFor(cbT);
            return finish(
              `(${cType(e.type).trim()})scr_emitter_on((ScrEmitter *)${arg(0)}, ${arg(1)}, ${cb.name}, &${thunk}, ${arg(3)}, ${arg(4)})`,
            );
          }
          case "emitter.onDataDyn": {
            // The dyn-listener flavor: the frontend's adapter takes ONE
            // dyn parameter; the data thunk boxes the payload by tag.
            const adT = e.args[3]!.type;
            const adapter = args[3]!;
            E.moveTemp(adapter);
            const dynThunk = E.streamDataThunkFor(adT);
            return finish(
              `(${cType(e.type).trim()})scr_emitter_on_dyn((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)}, ${adapter.name}, &${dynThunk}, ${arg(4)}, ${arg(5)})`,
            );
          }
          case "emitter.emitData": {
            // A user emit('data', chunk) on a stream-rooted receiver:
            // fill the matching payload slot, NULL the other.
            const chunkT = e.args[2]!.type;
            const both =
              chunkT.kind === "string"
                ? `(ScrBytes *)NULL, ${arg(2)}`
                : `${arg(2)}, (ScrStr *)NULL`;
            return finish(`scr_emitter_emit((ScrEmitter *)${arg(0)}, ${arg(1)}, ${both})`);
          }
          case "emitter.offDyn":
            // (recv, name, cb /borrowed dyn/): identity is the dyn box's
            // underlying closure. May-throw ('removeListener' meta).
            return finish(
              `(${cType(e.type).trim()})scr_emitter_off_dyn((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)})`,
            );
          case "emitter.removeAll":
            return finish(
              `(${cType(e.type).trim()})scr_emitter_remove_all((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)})`,
            );
          case "emitter.emit":
            // The variadic dispatch: the event's unified tuple rides the
            // C variadic tail, every argument borrowed (the invoke
            // adapters retain each callee's +1). May-throw (listeners).
            return finish(
              `(scr_ee_pending_argc = ${e.args.length - 2}, scr_emitter_emit((ScrEmitter *)${arg(0)}, ${arg(1)}${e.args.slice(2).map((_, i) => `, ${arg(i + 2)}`).join("")}))`,
            );
          case "emitter.fromDyn":
            // The emitter (+1) of a dyn-boxed emitter instance (the emitterApi test held).
            return finish(`scr_dyn_emitter_of(${arg(0)})`);
          case "emitter.emitDyn":
            // emit.apply(this, arr): the runtime reads the name and the listener
            // arguments from one dyn array (may-throw: listeners and unhandled error).
            return finish(`scr_emitter_emit_dyn_array((ScrEmitter *)${arg(0)}, ${arg(1)})`);
          case "emitter.emitError":
            // emit('error', err): unhandled ⇒ the runtime throws the
            // payload through the exception cell (may-throw seed).
            return finish(
              `scr_emitter_emit_error((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)})`,
            );
          case "emitter.count":
            return finish(`scr_emitter_listener_count((ScrEmitter *)${arg(0)}, ${arg(1)})`);
          case "emitter.countFn":
            return finish(`scr_emitter_listener_count_fn((ScrEmitter *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "emitter.names":
            // +1 string[] in first-registration order.
            return finish(`scr_emitter_event_names((ScrEmitter *)${arg(0)})`);
          case "emitter.listeners":
            // +1 closure array (originals — once wrappers are runtime-
            // internal; SEMANTICS.md documents the rawListeners stance).
            return finish(`scr_emitter_listeners((ScrEmitter *)${arg(0)}, ${arg(1)})`);
          case "emitter.setMax":
            return finish(
              `(${cType(e.type).trim()})scr_emitter_set_max((ScrEmitter *)${arg(0)}, ${arg(1)})`,
            );
          case "emitter.setMaxChk":
            // The checked-dynamic ladder (may throw); +1 receiver back.
            return finish(
              `(${cType(e.type).trim()})scr_emitter_set_max_chk((ScrEmitter *)${arg(0)}, ${arg(1)})`,
            );
          case "emitter.fork":
            return finish(`(${cType(e.type).trim()})scr_emitter_fork((ScrEmitter *)${arg(0)})`);
          case "emitter.getMax":
            return finish(`scr_emitter_get_max((ScrEmitter *)${arg(0)})`);
          case "emitter.setDefaultMax":
            return finish(`scr_emitter_set_default_max(${arg(0)})`);
          case "emitter.setDefaultMaxChk":
            return finish(`scr_emitter_set_default_max_chk(${arg(0)}, ${arg(1)})`);
          case "emitter.getDefaultMax":
            return finish(`scr_emitter_get_default_max()`);
          // node:stream (scr_stream.c — linked exactly when these appear,
          // moduleUsesStream). Receivers reinterpret to the shared
          // ScrStream layout (the ScrEmitter prefix plus the stream-state
          // pointer); chaining forms answer the receiver +1 cast back to
          // its static class. Any operation that can run user code holds
          // the loop open (deferred next-tick emissions): usesTimers.
          case "readable.new":
          case "writable.new":
          case "duplex.new":
          case "transform.new":
          case "passthrough.new":
          case "readable.init":
          case "writable.init":
          case "duplex.init":
          case "transform.init":
          case "passthrough.init": {
            E.usesTimers = true;
            // Head args then flags then the PRESENT callbacks in canonical
            // order — the flags literal names which; absent ones emit NULL.
            // The .init forms (a subclass constructor's super(options))
            // carry the BORROWED receiver at arg 0 and shift everything by
            // one; scr_stream_init_* fills the already-allocated struct.
            const base = fn.slice(0, fn.indexOf("."));
            const isInit = fn.endsWith(".init");
            const off = isInit ? 1 : 0;
            const duplexShape = base !== "readable" && base !== "writable";
            const headLen = duplexShape ? 8 : 4;
            const flagsArg = e.args[off + headLen - 1]!;
            if (flagsArg.kind !== "numLit") throw new Error(`emitter bug: ${fn} flags not a literal`);
            const flags = flagsArg.value;
            const canonical: { name: string; kind: "r" | "w" | "f" | "d" | "t" | "l" }[] =
              base === "readable"
                ? [{ name: "read", kind: "r" }, { name: "destroy", kind: "d" }]
                : base === "writable"
                  ? [{ name: "write", kind: "w" }, { name: "final", kind: "f" }, { name: "destroy", kind: "d" }]
                  : base === "duplex"
                    ? [{ name: "read", kind: "r" }, { name: "write", kind: "w" }, { name: "final", kind: "f" }, { name: "destroy", kind: "d" }]
                    : [{ name: "transform", kind: "t" }, { name: "flush", kind: "l" }, { name: "destroy", kind: "d" }];
            const cbArgs: string[] = [];
            let at = off + headLen;
            for (let i = 0; i < canonical.length; i++) {
              if ((flags & (1 << i)) === 0) {
                cbArgs.push("NULL", "NULL");
                continue;
              }
              const cb = args[at]!;
              const cbT = e.args[at]!.type;
              E.moveTemp(cb); // the callback closure MOVES into the stream
              cbArgs.push(cb.name, `&${E.streamCbThunkFor(canonical[i]!.kind, cbT)}`);
              at++;
            }
            const entry = isInit ? `scr_stream_init_${base}` : `scr_stream_new_${base}`;
            const headIdx = duplexShape ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2];
            const head = headIdx.map((i) => arg(off + i)).join(", ");
            if (isInit) {
              return finish(`${entry}((ScrStream *)${arg(0)}, ${head}, ${cbArgs.join(", ")})`);
            }
            return finish(`(${cType(e.type).trim()})${entry}(${head}, ${cbArgs.join(", ")})`);
          }
          case "stream.hookOwn":
            E.usesTimers = true;
            return finish(`scr_stream_hook_own((ScrStream *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "stream.setRead":
          case "stream.setWrite":
          case "stream.setFinal":
          case "stream.setDestroy":
          case "stream.setTransform":
          case "stream.setFlush": {
            // The underscore-method assignment surface: the runtime slot
            // swaps its closure (+1 moves in) and invoke thunk — the next
            // _read/_write/... dispatch uses it, Node's timing.
            E.usesTimers = true;
            const kindOf: Record<string, "r" | "w" | "f" | "d" | "t" | "l"> = {
              "stream.setRead": "r", "stream.setWrite": "w", "stream.setFinal": "f",
              "stream.setDestroy": "d", "stream.setTransform": "t", "stream.setFlush": "l",
            };
            const symOf: Record<string, string> = {
              "stream.setRead": "scr_stream_set_read", "stream.setWrite": "scr_stream_set_write",
              "stream.setFinal": "scr_stream_set_final", "stream.setDestroy": "scr_stream_set_destroy",
              "stream.setTransform": "scr_stream_set_transform", "stream.setFlush": "scr_stream_set_flush",
            };
            const cb = args[1]!;
            const cbT = e.args[1]!.type;
            E.moveTemp(cb); // the callback closure MOVES into the stream
            return finish(`${symOf[fn]!}((ScrStream *)${arg(0)}, ${cb.name}, &${E.streamCbThunkFor(kindOf[fn]!, cbT)})`);
          }
          case "stream.finished":
          case "stream.finishedDyn": {
            // finished(s, cb): the +1 cleanup closure answers. Typed
            // callbacks ride the "e" thunk (this + Error|null prefix);
            // dyn values ride the runtime's own inv.
            E.usesTimers = true;
            if (fn === "stream.finishedDyn") {
              return finish(`(${cType(e.type).trim()})scr_stream_finished_dyn((ScrStream *)${arg(0)}, ${arg(1)})`);
            }
            const cb = args[1]!;
            E.moveTemp(cb); // the watcher closure MOVES into the stream
            const thunk = E.streamCbThunkFor("e", e.args[1]!.type);
            return finish(`(${cType(e.type).trim()})scr_stream_finished((ScrStream *)${arg(0)}, ${cb.name}, &${thunk})`);
          }
          case "stream.pipeline":
          case "stream.pipelineDyn": {
            // pipeline(count, s1..sn, cb): the destination answers +1.
            E.usesTimers = true;
            const countArg = e.args[0]!;
            if (countArg.kind !== "numLit") throw new Error(`emitter bug: ${fn} count not a literal`);
            const n = countArg.value;
            const list = Array.from({ length: n }, (_, i) => `(ScrStream *)${arg(1 + i)}`).join(", ");
            if (fn === "stream.pipelineDyn") {
              return finish(
                `(${cType(e.type).trim()})scr_stream_pipeline_dyn(${n}, (ScrStream *[]){ ${list} }, ${arg(1 + n)})`,
              );
            }
            const cb = args[1 + n]!;
            E.moveTemp(cb);
            const thunk = E.streamCbThunkFor("e", e.args[1 + n]!.type);
            return finish(
              `(${cType(e.type).trim()})scr_stream_pipeline(${n}, (ScrStream *[]){ ${list} }, ${cb.name}, &${thunk})`,
            );
          }
          case "sp.finished":
            // The stream/promises form: a +1 pending promise the terminal
            // watcher settles — no callback, no cleanup exposure.
            E.usesTimers = true;
            return finish(`scr_sp_finished((ScrStream *)${arg(0)})`);
          case "sp.pipeline": {
            // pipeline(count, s1..sn) settling a void promise; the stream
            // list rides the callback form's compound literal.
            E.usesTimers = true;
            const countArg = e.args[0]!;
            if (countArg.kind !== "numLit") throw new Error(`emitter bug: ${fn} count not a literal`);
            const n = countArg.value;
            const list = Array.from({ length: n }, (_, i) => `(ScrStream *)${arg(1 + i)}`).join(", ");
            return finish(`scr_sp_pipeline(${n}, (ScrStream *[]){ ${list} })`);
          }
          case "sc.text":
            // stream/consumers: +1 pending promises the accumulate-and-
            // settle machinery resolves or rejects (the stream's
            // error / premature close / json's SyntaxError).
            E.usesTimers = true;
            return finish(`scr_sc_text((ScrStream *)${arg(0)})`);
          case "sc.json":
            E.usesTimers = true;
            return finish(`scr_sc_json((ScrStream *)${arg(0)})`);
          case "sc.buffer":
            E.usesTimers = true;
            return finish(`scr_sc_buffer((ScrStream *)${arg(0)})`);
          case "readable.newDyn":
          case "writable.newDyn":
          case "duplex.newDyn":
          case "transform.newDyn":
          case "passthrough.newDyn": {
            // The dyn-options constructor: the runtime walks the record
            // (borrowed). MAY THROW (NULL result with the exception
            // pending — the seed set carries these).
            E.usesTimers = true;
            const base = fn.slice(0, fn.indexOf("."));
            return finish(`(${cType(e.type).trim()})scr_stream_new_${base}_dyn(${arg(0)})`);
          }
          case "readable.initDyn":
          case "writable.initDyn":
          case "duplex.initDyn":
          case "transform.initDyn":
          case "passthrough.initDyn": {
            // The dyn-options super(options): borrowed receiver + record,
            // then the FALLBACK underscore-method wrappers in canonical
            // order (flags names which; absent ones emit NULL — exactly
            // the .init callback ABI; wrappers MOVE).
            E.usesTimers = true;
            const base = fn.slice(0, fn.indexOf("."));
            const flagsArg = e.args[2]!;
            if (flagsArg.kind !== "numLit") throw new Error(`emitter bug: ${fn} flags not a literal`);
            const flags = flagsArg.value;
            const canonical: { name: string; kind: "r" | "w" | "f" | "d" | "t" | "l" }[] =
              base === "readable"
                ? [{ name: "read", kind: "r" }, { name: "destroy", kind: "d" }]
                : base === "writable"
                  ? [{ name: "write", kind: "w" }, { name: "final", kind: "f" }, { name: "destroy", kind: "d" }]
                  : base === "duplex"
                    ? [{ name: "read", kind: "r" }, { name: "write", kind: "w" }, { name: "final", kind: "f" }, { name: "destroy", kind: "d" }]
                    : [{ name: "transform", kind: "t" }, { name: "flush", kind: "l" }, { name: "destroy", kind: "d" }];
            const cbArgs: string[] = [];
            let at = 3;
            for (let i = 0; i < canonical.length; i++) {
              if ((flags & (1 << i)) === 0) {
                cbArgs.push("NULL", "NULL");
                continue;
              }
              const cb = args[at]!;
              const cbT = e.args[at]!.type;
              E.moveTemp(cb);
              cbArgs.push(cb.name, `&${E.streamCbThunkFor(canonical[i]!.kind, cbT)}`);
              at++;
            }
            return finish(`scr_stream_init_${base}_dyn((ScrStream *)${arg(0)}, ${arg(1)}, ${cbArgs.join(", ")})`);
          }
          case "readable.push":
            E.usesTimers = true;
            return finish(`scr_stream_push((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.pushStr":
            E.usesTimers = true;
            return finish(`scr_stream_push_str((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.pushStrEnc":
            // push(chunk, enc) with a literal non-utf8 encoding.
            E.usesTimers = true;
            return finish(`scr_stream_push_str_enc((ScrStream *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "readable.pushEncoding":
            // The defaultEncoding option's push side (chaining, +1).
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_set_push_encoding((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.pushNull":
            E.usesTimers = true;
            return finish(`scr_stream_push_null((ScrStream *)${arg(0)})`);
          case "readable.pushU":
          case "writable.writeU": {
            // Union-typed chunk: dispatch by tag (bytes / string / null
            // arms — the frontend admitted exactly those).
            E.usesTimers = true;
            const t = e.args[1]!.type;
            if (t.kind !== "union") throw new Error(`emitter bug: ${fn} chunk not a union`);
            const def = E.unionsById.get(t.unionId);
            if (!def) throw new Error(`emitter bug: ${fn} union unknown`);
            const bytesTag = def.arms.findIndex((a) => a.kind === "bytes");
            const strTag = def.arms.findIndex((a) => a.kind === "string");
            const nullTag = def.arms.findIndex((a) => a.kind === "nullT");
            const u = arg(1);
            const recv = `(ScrStream *)${arg(0)}`;
            const pushing = fn === "readable.pushU";
            const ucb = !pushing && e.args.length > 2 ? args[2]! : null;
            if (ucb) E.moveTemp(ucb); // exactly one arm runs and takes it
            const cbName = ucb ? ucb.name : "NULL";
            const onBytes = pushing
              ? `scr_stream_push(${recv}, (ScrBytes *)${uc.peek(t.unionId, u)})`
              : `scr_stream_write(${recv}, (ScrBytes *)${uc.peek(t.unionId, u)}, ${cbName})`;
            const onStr = pushing
              ? `scr_stream_push_str(${recv}, (ScrStr *)${uc.peek(t.unionId, u)})`
              : `scr_stream_write_str(${recv}, (ScrStr *)${uc.peek(t.unionId, u)}, ${cbName})`;
            const onNull = pushing
              ? `scr_stream_push_null(${recv})`
              : `scr_stream_write_null(${recv})`;
            const present: { tag: number; expr: string }[] = [
              ...(nullTag >= 0 ? [{ tag: nullTag, expr: onNull }] : []),
              ...(strTag >= 0 ? [{ tag: strTag, expr: onStr }] : []),
              ...(bytesTag >= 0 ? [{ tag: bytesTag, expr: onBytes }] : []),
            ];
            if (present.length === 0) throw new Error(`emitter bug: ${fn} union lacks its arms`);
            const tail = present[present.length - 1]!.expr;
            const chain = present.slice(0, -1).map((a) => `${uc.tag(t.unionId, u)} == ${a.tag} ? ${a.expr}`);
            return finish(chain.length > 0 ? `(${chain.join(" : ")} : ${tail})` : tail);
          }
          case "readable.pushDyn":
            E.usesTimers = true;
            return finish(`scr_stream_push_dyn((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.unshift":
            E.usesTimers = true;
            return finish(`scr_stream_unshift((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.unshiftStr":
            E.usesTimers = true;
            return finish(`scr_stream_unshift_str((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.read": {
            // +1 Buffer or NULL → the `Buffer | null` union, constructed
            // type-directedly (the error.code pattern).
            E.usesTimers = true;
            if (e.type.kind !== "union") throw new Error("emitter bug: readable.read result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const bytesTag = def ? def.arms.findIndex((a) => a.kind === "bytes") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (bytesTag < 0 || nullTag < 0) throw new Error("emitter bug: readable.read union lacks its arms");
            const b = E.newTemp(bytesOf("u8"), `scr_stream_read((ScrStream *)${arg(0)}, ${arg(1)})`);
            E.emitPendingCheck();
            E.moveTemp(b); // moves into the union arm when present
            const present = `${uc.newRef(e.type.unionId, bytesTag, b.name, `&scr_bytes_retain_v`, `&scr_bytes_release_v`, `NULL`)}`;
            return E.newTemp(e.type, `${b.name} ? ${present} : ${uc.retain(e.type.unionId, E.unitInstanceRef(e.type.unionId, nullTag))}`);
          }
          case "readable.pause":
            return finish(`(${cType(e.type).trim()})scr_stream_pause((ScrStream *)${arg(0)})`);
          case "readable.setEncoding":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_set_encoding((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.nextChunk":
            // +1 promise; may run the user _read synchronously (may-throw).
            E.usesTimers = true;
            return finish(`scr_stream_next_chunk((ScrStream *)${arg(0)})`);
          case "readable.nextChunkDyn":
            E.usesTimers = true;
            return finish(`scr_stream_next_chunk_dyn((ScrStream *)${arg(0)})`);
          case "readable.fromArr":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_from_arr(${arg(0)}, ${arg(1)})`);
          case "readable.fromAgen":
            // The generator is borrowed (the stream takes its own ref);
            // the pump is the runtime's native async-generator consumer.
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_from_agen(${arg(0)}, ${arg(1)})`);
          case "readable.resume":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_resume((ScrStream *)${arg(0)})`);
          case "readable.isPaused":
            return finish(`scr_stream_is_paused((ScrStream *)${arg(0)})`);
          case "readable.pipe":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_pipe((ScrStream *)${arg(0)}, (ScrStream *)${arg(1)}, ${arg(2)})`);
          case "readable.unpipe":
            E.usesTimers = true;
            return finish(
              e.args.length > 1
                ? `(${cType(e.type).trim()})scr_stream_unpipe((ScrStream *)${arg(0)}, (ScrStream *)${arg(1)})`
                : `(${cType(e.type).trim()})scr_stream_unpipe((ScrStream *)${arg(0)}, NULL)`,
            );
          case "readable.flowing": {
            // -1 (null: never kicked) / 0 / 1 → the `boolean | null` union.
            if (e.type.kind !== "union") throw new Error("emitter bug: readable.flowing result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const boolTag = def ? def.arms.findIndex((a) => a.kind === "bool") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (boolTag < 0 || nullTag < 0) throw new Error("emitter bug: readable.flowing union lacks its arms");
            const f = E.newTemp({ kind: "f64" }, `scr_stream_flowing((ScrStream *)${arg(0)})`);
            return E.newTemp(
              e.type,
              `${f.name} < 0 ? ${uc.retain(e.type.unionId, E.unitInstanceRef(e.type.unionId, nullTag))} : ${uc.newBool(e.type.unionId, boolTag, `${f.name} > 0`)}`,
            );
          }
          case "writable.writeDyn":
            E.usesTimers = true;
            return finish(`scr_stream_write_dyn((ScrStream *)${arg(0)}, ${arg(1)}, NULL)`);
          case "writable.write":
          case "writable.writeStr": {
            E.usesTimers = true;
            const entry = fn === "writable.write" ? "scr_stream_write" : "scr_stream_write_str";
            if (e.args.length > 2) {
              const cb = args[2]!;
              E.moveTemp(cb); // the user's completion callback MOVES
              return finish(`${entry}((ScrStream *)${arg(0)}, ${arg(1)}, ${cb.name})`);
            }
            return finish(`${entry}((ScrStream *)${arg(0)}, ${arg(1)}, NULL)`);
          }
          case "writable.end": {
            // (recv, flags[, chunk][, cb]) — flags: 1 bytes chunk, 2 string
            // chunk, 4 callback.
            E.usesTimers = true;
            const flagsArg = e.args[1]!;
            if (flagsArg.kind !== "numLit") throw new Error("emitter bug: writable.end flags not a literal");
            const flags = flagsArg.value;
            let at = 2;
            let chunkB = "NULL";
            let chunkS = "NULL";
            let chunkD: string | null = null;
            if (flags & 1) chunkB = arg(at++);
            else if (flags & 2) chunkS = arg(at++);
            else if (flags & 8) chunkD = arg(at++); // dyn chunk: write first
            let cbName = "NULL";
            if (flags & 4) {
              const cb = args[at]!;
              E.moveTemp(cb);
              cbName = cb.name;
            }
            const endCall = `(${cType(e.type).trim()})scr_stream_end((ScrStream *)${arg(0)}, ${chunkB}, ${chunkS}, ${cbName})`;
            if (chunkD !== null) {
              // end(chunk) with a checked-dynamic chunk: write, then end
              // (exactly Node's end(chunk) decomposition).
              return finish(`(scr_stream_write_dyn((ScrStream *)${arg(0)}, ${chunkD}, NULL), ${endCall})`);
            }
            return finish(endCall);
          }
          case "writable.cork":
            return finish(`scr_stream_cork((ScrStream *)${arg(0)})`);
          case "writable.uncork":
            E.usesTimers = true;
            return finish(`scr_stream_uncork((ScrStream *)${arg(0)})`);
          case "stream.destroy":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_destroy((ScrStream *)${arg(0)}, NULL)`);
          case "stream.destroyErr":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_destroy((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "stream.destroyDyn":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_destroy_dyn((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "stream.dynThis":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_set_dyn_this((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.objectMode":
            E.usesTimers = true;
            return finish(`(${cType(e.type).trim()})scr_stream_set_objmode((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "readable.readDyn":
            E.usesTimers = true;
            return finish(`scr_stream_read_dyn((ScrStream *)${arg(0)}, ${arg(1)})`);
          case "stream.prop": {
            // The property NAME is a compile-time literal; args[1]'s
            // emitted temp is unused (released with the statement's frame).
            const nameArg = e.args[1]!;
            if (nameArg.kind !== "strLit") throw new Error("emitter bug: stream.prop name not a literal");
            const c = `scr_stream_prop((ScrStream *)${arg(0)}, "${nameArg.value}")`;
            return finish(e.type.kind === "bool" ? `(${c} != 0)` : c);
          }
          case "stream.errored": {
            // +1 error or NULL → the `Error | null` union (error.code's
            // construction pattern).
            if (e.type.kind !== "union") throw new Error("emitter bug: stream.errored result is not a union");
            const def = E.unionsById.get(e.type.unionId);
            const errTag = def ? def.arms.findIndex((a) => a.kind === "object") : -1;
            const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
            if (errTag < 0 || nullTag < 0) throw new Error("emitter bug: stream.errored union lacks its arms");
            const er = E.newTemp({ kind: "object", className: "%Error" }, `scr_stream_errored((ScrStream *)${arg(0)})`);
            E.moveTemp(er);
            const present = `${uc.newRef(e.type.unionId, errTag, er.name, `&scr_error_retain_v`, `&scr_error_release_v`, `scr_error_trace_arg()`)}`;
            return E.newTemp(e.type, `${er.name} ? ${present} : ${uc.retain(e.type.unionId, E.unitInstanceRef(e.type.unionId, nullTag))}`);
          }
          case "error.code": {
            // `string | undefined`, constructed type-directedly like
            // process.envGet: a stamped code wraps the string arm (+1
            // moves into the box); absent yields the interned
            // undefined-arm instance. The receiver may be a user subclass
            // struct — the code slot sits in its ScrError prefix, so the
            // cast is the ordinary upcast reinterpret.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: error.code result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (strTag < 0 || undefTag < 0) {
              throw new Error("emitter bug: error.code union lacks its arms");
            }
            const s = E.newTemp(STRING, `scr_error_code((ScrError *)${arg(0)})`);
            E.moveTemp(s); // moves into the box when present; NULL otherwise
            const present = `${uc.newRef(e.type.unionId, strTag, s.name, `&scr_str_retain_v`, `&scr_str_release_v`, `NULL`)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${s.name} ? ${present} : ${absent}`);
          }
          // node:assert (scr_assert.c; match in scr_regex.c): all args
          // borrowed; failures throw the catchable AssertionError (the
          // may-throw seed runs the pending check after each).
          case "assert.ok":
            return finish(`scr_assert_ok(${arg(0)}, ${arg(1)})`);
          case "assert.eqF64":
            return finish(`scr_assert_eq_f64(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.eqStr":
            return finish(`scr_assert_eq_str(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.eqBool":
            return finish(`scr_assert_eq_bool(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.eqSym":
            // Symbol strict equality: pointer identity, v24's
            // "Symbol(desc)" stacked-diff messages (scr_symbol.c).
            return finish(`scr_assert_eq_sym(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.eqDyn":
            // The quartet over checked-dynamic operands: SameValue /
            // dyn-walk deep equality, assertion_error.js messages.
            return finish(`scr_assert_eq_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.deepResult":
            return finish(`scr_assert_deep_result(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "assert.deqEnter":
            return finish(`scr_assert_deq_enter(${arg(0)}, ${arg(1)})`);
          case "assert.deqLeave":
            return finish(`scr_assert_deq_leave()`);
          case "assert.sameValue":
            return finish(`scr_assert_same_value_f64(${arg(0)}, ${arg(1)})`);
          case "assert.match":
            return finish(`scr_assert_match(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "assert.throwsNone":
            return finish(`scr_assert_throws_none(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "assert.throwsMismatch":
            return finish(`scr_assert_throws_mismatch(${arg(0)}, (ScrError *)${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "assert.throwsRegex":
            // assert.throws(fn, /re/): Node tests String(error)
            // (scr_regex.c — the regex argument keeps the link switch on).
            return finish(`scr_assert_throws_regex(${arg(0)}, (ScrError *)${arg(1)}, ${arg(2)}, ${arg(3)})`);
          // The throws(fn, {shape}) accumulator: begin/slot calls never
          // throw; shapeEnd throws the byte-exact Comparison diff on
          // mismatch.
          case "assert.shapeBegin":
            return finish(`scr_assert_shape_begin((ScrError *)${arg(0)})`);
          case "assert.shapeStr":
            return finish(`scr_assert_shape_str(${arg(0)}, ${arg(1)})`);
          case "assert.shapeRe":
            return finish(`scr_assert_shape_re(${arg(0)}, ${arg(1)})`);
          case "assert.shapeEnd":
            return finish(`scr_assert_shape_end(${arg(0)}, ${arg(1)})`);
          case "assert.regexErrTest":
            return finish(`scr_assert_regex_err_test(${arg(0)}, (ScrError *)${arg(1)})`);
          case "assert.unwantedRejection":
            return finish(`scr_assert_unwanted_rejection((ScrError *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          // assert.ifError's per-type throws (always throw — Node rejects
          // falsy values too; null/undefined never reach the runtime).
          case "assert.ifErrorErr":
            return finish(`scr_assert_iferror_err((ScrError *)${arg(0)})`);
          case "assert.ifErrorF64":
            return finish(`scr_assert_iferror_f64(${arg(0)})`);
          case "assert.ifErrorStr":
            return finish(`scr_assert_iferror_str(${arg(0)})`);
          case "assert.ifErrorBool":
            return finish(`scr_assert_iferror_bool(${arg(0)})`);
          case "assert.ifErrorDyn":
            // The checked-dynamic argument (test/common's mustSucceed):
            // units pass quietly, error-encoded objects throw with the
            // error's message, everything else with the inspection.
            return finish(`scr_assert_iferror_dyn(${arg(0)})`);
          case "assert.refEqBytes":
            // strictEqual/notStrictEqual over bytes: pointer identity,
            // Node's object-comparison headers (brands_eq is the static
            // brand agreement — it shapes only the failure header).
            return finish(`scr_assert_ref_eq_bytes(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          case "assert.refEqFn":
            // strictEqual/notStrictEqual over functions: pointer identity,
            // the object-comparison headers.
            return finish(`scr_assert_ref_eq_fn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "assert.bytesDeepEq":
            // deepStrictEqual's verdict: static brand agreement AND
            // content equality. Never throws.
            return finish(`scr_assert_bytes_deep_eq(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          // util.inspect (scr_inspect.c): all args borrowed; string
          // results +1. Only insp.jsval throws (composite island values —
          // the may-throw seed runs the pending check).
          case "insp.f64":
            return finish(`scr_insp_f64(${arg(0)})`);
          case "insp.jsonDyn":
            return finish(`scr_dyn_format_j(${arg(0)})`);
          case "insp.str":
            return finish(`scr_insp_str(${arg(0)})`);
          case "insp.regex":
            return finish(`scr_insp_regex(${arg(0)})`);
          case "insp.date":
            return finish(`scr_insp_date(${arg(0)})`);
          case "insp.buffer":
            return finish(`scr_insp_buffer(${arg(0)})`);
          case "insp.typed":
            return finish(`scr_insp_typed(${arg(0)}, ${arg(1)})`);
          case "insp.typedBig":
            return finish(`scr_insp_typed_big(${arg(0)}, ${arg(1)})`);
          case "insp.error":
            // The receiver may be a user subclass struct — its ScrError
            // prefix carries the name/message/code slots (the error.code
            // precedent).
            return finish(`scr_insp_error((ScrError *)${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "insp.errorx":
            // An error subclass with declared fields: arg 3 is their rendered entries joined by 0x1F.
            return finish(`scr_insp_error_x((ScrError *)${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "insp.dyn":
            return finish(`scr_insp_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "insp.dynH":
            return finish(`scr_insp_dyn_h(${arg(0)}, ${arg(1)})`);
          case "insp.dynS":
            return finish(`scr_insp_dyn_s(${arg(0)}, ${arg(1)})`);
          case "insp.fmtS":
            return finish(`scr_insp_fmt_s(${arg(0)}, ${arg(1)})`);
          case "big.str":
            return finish(`scr_big_to_str(${arg(0)}, ${arg(1)})`);
          // crypto.publicEncrypt (scr_rsa_pubenc.c): one runtime entry, the
          // label variant passes the label, the other passes NULL. Key, data
          // and label are checked-dynamic values, so Node's ladder runs in
          // the runtime. IN MAY_THROW_LIB_FNS: the RSA key is a remote peer's
          // (a MySQL server's), so bad key material, a non-RSA key, or an
          // input the padding cannot hold throws a catchable Error.
          case "rsa.publicEncrypt":
            return finish(`scr_rsa_public_encrypt(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, NULL)`);
          case "rsa.publicEncryptLabel":
            return finish(`scr_rsa_public_encrypt(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "key.fromPkcs8":
            return finish(`scr_key_from_pkcs8(${arg(0)})`);
          case "key.fromSpki":
            return finish(`scr_key_from_spki(${arg(0)})`);
          // Throws Node's RangeError on an empty key, like the two DER
          // parsers above throw on a framing they do not know — the whole
          // key.* family sits outside MAY_THROW_LIB_FNS together.
          case "key.secretBytes":
            return finish(`scr_key_secret_bytes(${arg(0)})`);
          case "key.secretStr":
            return finish(`scr_key_secret_str(${arg(0)})`);
          case "key.dh":
            return finish(`scr_key_dh(${arg(0)}, ${arg(1)})`);
          case "key.sign":
            return finish(`scr_key_sign(${arg(0)}, ${arg(1)})`);
          case "key.verify":
            return finish(`scr_key_verify(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "key.pubRaw":
            return finish(`scr_key_pub_raw(${arg(0)})`);
          case "key.raw":
            return finish(`scr_key_raw(${arg(0)})`);
          case "key.gen":
            return finish(`scr_key_gen(${arg(0)}, ${arg(1)})`);
          case "key.jwkX":
            return finish(`scr_key_jwk_x(${arg(0)})`);
          case "key.jwkD":
            return finish(`scr_key_jwk_d(${arg(0)})`);
          case "key.isPriv":
            return finish(`scr_key_is_priv(${arg(0)})`);
          case "key.crv":
            return finish(`scr_key_crv(${arg(0)})`);
          case "key.signAsync":
            return finish(`scr_key_sign_async(${arg(0)}, ${arg(1)})`);
          case "key.verifyAsync":
            return finish(`scr_key_verify_async(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "key.exportDer":
            return finish(`scr_key_export_der(${arg(0)}, ${arg(1)})`);
          case "key.curveNamed":
            return finish(`scr_key_curve_named(${arg(0)})`);
          case "key.encap":
            return finish(`scr_key_encap(${arg(0)}, ${arg(1)})`);
          case "key.decap":
            return finish(`scr_key_decap(${arg(0)}, ${arg(1)})`);
          case "key.genAsync":
            return finish(`scr_key_gen_async(${arg(0)}, ${arg(1)})`);
          case "big.add":
            return finish(`scr_big_add(${arg(0)}, ${arg(1)})`);
          case "big.sub":
            return finish(`scr_big_sub(${arg(0)}, ${arg(1)})`);
          case "big.mul":
            return finish(`scr_big_mul(${arg(0)}, ${arg(1)})`);
          case "big.div":
            return finish(`scr_big_div(${arg(0)}, ${arg(1)})`);
          case "big.rem":
            return finish(`scr_big_rem(${arg(0)}, ${arg(1)})`);
          case "big.pow":
            return finish(`scr_big_pow(${arg(0)}, ${arg(1)})`);
          case "big.shl":
            return finish(`scr_big_shl(${arg(0)}, ${arg(1)})`);
          case "big.shr":
            return finish(`scr_big_shr(${arg(0)}, ${arg(1)})`);
          case "big.and":
            return finish(`scr_big_and(${arg(0)}, ${arg(1)})`);
          case "big.or":
            return finish(`scr_big_or(${arg(0)}, ${arg(1)})`);
          case "big.xor":
            return finish(`scr_big_xor(${arg(0)}, ${arg(1)})`);
          case "big.neg":
            return finish(`scr_big_neg(${arg(0)})`);
          case "big.not":
            return finish(`scr_big_not(${arg(0)})`);
          case "big.cmp":
            return finish(`(double)scr_big_cmp(${arg(0)}, ${arg(1)})`);
          case "big.eq":
            return finish(`scr_big_eq(${arg(0)}, ${arg(1)})`);
          case "big.fromF64":
            return finish(`scr_big_from_f64(${arg(0)})`);
          case "big.fromDyn":
            return finish(`scr_big_from_dyn(${arg(0)})`);
          case "big.toBigInt":
            return finish(`scr_big_to_bigint(${arg(0)})`);
          case "big.fromStr":
            return finish(`scr_big_from_str(${arg(0)})`);
          case "big.toF64":
            return finish(`scr_big_to_f64(${arg(0)})`);
          case "big.asIntN":
            return finish(`scr_big_as_n(${arg(1)}, ${arg(0)}, true)`);
          case "big.asUintN":
            return finish(`scr_big_as_n(${arg(1)}, ${arg(0)}, false)`);
          case "big.asIntNDyn":
            return finish(`scr_big_as_n_dyn(${arg(0)}, ${arg(1)}, true)`);
          case "big.asUintNDyn":
            return finish(`scr_big_as_n_dyn(${arg(0)}, ${arg(1)}, false)`);
          case "insp.dynSpread":
            return finish(`scr_insp_dyn_spread(${arg(0)})`);
          case "insp.format":
            return finish(`scr_insp_format(${arg(0)})`);
          case "insp.jsval":
            return finish(`scr_insp_jsval(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "insp.begin":
            return finish(`scr_insp_begin(${arg(0)})`);
          case "insp.optsPush":
            return finish(`scr_insp_opts_push(${arg(0)})`);
          case "insp.optsPop":
            return finish(`scr_insp_opts_pop()`);
          case "insp.customRegister":
            return finish(`scr_insp_custom_register(${arg(0)}, ${arg(1)})`);
          case "insp.customOpts":
            return finish(`scr_insp_custom_opts(${arg(0)})`);
          case "insp.customResult":
            return finish(`scr_insp_custom_result(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "insp.styles":
            // util.inspect.styles: the live table the colored renderer reads (+1).
            return finish(`scr_insp_styles_table()`);
          case "insp.colorTable":
            return finish(`scr_insp_colors_table()`);
          case "dyn.getPrototypeOf":
            return finish(`scr_dyn_get_prototype_of(${arg(0)})`);
          case "dyn.objectPrototype":
            return finish(`scr_dyn_object_prototype()`);
          case "dyn.primInstanceOf":
            // `v instanceof String|Number|Boolean` over a dyn (arg 1 = 0 / 1 / 2): false when no wrapper object can exist in the program.
            return finish(`scr_dyn_prim_instanceof(${arg(0)}, ${arg(1)})`);
          case "https.caText":
            return finish(`scr_https_ca_text(${arg(0)})`);
          case "http.isNativeAgent":
            return finish(`scr_http_is_native_agent(${arg(0)}, ${arg(1)})`);
          case "dyn.primPrototype":
            // String / Number / Boolean .prototype as a value (arg 0 / 1 / 2), +1.
            return finish(`scr_dyn_prim_prototype(${arg(0)})`);
          case "dyn.primInit":
            // `super(x)` of a String / Number / Boolean subclass on the object `new` allocated; answers it (+1).
            return finish(`scr_dyn_prim_init_ret(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "dyn.unwrapPrimStr":
            // String-method receiver over a dyn that holds a subclass wrapper (+1; may throw).
            return finish(`scr_dyn_unwrap_prim_str(${arg(0)})`);
          case "dyn.setPrototypeOf":
            // Object.setPrototypeOf(o, proto): borrowed in, +1 (o) out; may throw.
            return finish(`scr_dyn_set_prototype_of(${arg(0)}, ${arg(1)})`);
          case "dyn.toObject":
            return finish(`scr_dyn_to_object(${arg(0)})`);
          case "dyn.unwrapPrim":
            return finish(`scr_dyn_unwrap_prim(${arg(0)})`);
          case "dyn.objectCtor":
            return finish(`scr_dyn_object_ctor_value()`);
          case "dyn.builtinCtor":
            return finish(`scr_dyn_builtin_ctor_value(${arg(0)})`);
          case "insp.optDepth":
            return finish(`scr_insp_opt_depth()`);
          case "insp.shown":
            return finish(`scr_insp_shown(${arg(0)})`);
          case "insp.rem":
            return finish(`scr_insp_rem(${arg(0)})`);
          // Circular references over cycle-capable composites: check/push/
          // wrap drive Node's seen/circular machinery (scr_inspect.c).
          case "insp.circCheck":
            return finish(`scr_insp_circ_check(${arg(0)})`);
          case "insp.seenPush":
            return finish(`scr_insp_seen_push(${arg(0)})`);
          case "insp.refWrap":
            return finish(`scr_insp_ref_wrap(${arg(0)}, ${arg(1)})`);
          case "insp.circular":
            return finish(`scr_insp_circular(${arg(0)})`);
          case "insp.entry":
            return finish(`scr_insp_entry(${arg(0)}, ${arg(1)})`);
          case "insp.clsProps":
            return finish(`scr_cls_props_inspect(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "insp.key":
            return finish(`scr_insp_key(${arg(0)})`);
          case "insp.moreItems":
            return finish(`scr_insp_more_items(${arg(0)})`);
          case "insp.end":
            return finish(`scr_insp_end(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)})`);
          // node:readline (scr_readline.c, the events gate): an OPEN
          // interface is a stdin consumer — the loop must run.
          case "rl.create":
            E.usesTimers = true;
            return finish(`scr_rl_create()`);
          case "rl.question": {
            E.usesTimers = true;
            const cbT = e.args[2]!.type;
            if (cbT.kind !== "func") throw new Error("emitter bug: rl.question callback not a func");
            const cb = args[2]!;
            E.moveTemp(cb);
            const adapter =
              cbT.params.length === 0 ? "scr_rl_answer_thunk0" : "scr_rl_answer_thunk_str";
            // Throws Node's use-after-close error; the pending check comes
            // from the may-throw seed.
            E.line(`scr_rl_question(${arg(0)}, ${arg(1)}, ${cb.name}, &${adapter});${E.srcComment(e.loc)}`);
            E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          case "rl.close":
            return finish(`scr_rl_close(${arg(0)})`);
          case "rl.onClose": {
            E.usesTimers = true;
            const cb = args[1]!;
            E.moveTemp(cb);
            E.line(`scr_rl_on_close(${arg(0)}, ${cb.name});${E.srcComment(e.loc)}`);
            return { name: "", type: e.type };
          }
          // The StringDecoder trio (scr_bytes.c): pure functions over the
          // canonical encoding name + packed-f64 pending state; never
          // throw.
          case "strdec.write":
            return finish(`scr_strdec_write(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "strdec.next":
            return finish(`scr_strdec_next(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "strdec.end":
            return finish(`scr_strdec_end(${arg(0)}, ${arg(1)})`);
          // new StringDecoder(enc) over a run-time value: Node's normalization (+1), throws ERR_UNKNOWN_ENCODING.
          case "strdec.encOf":
            return finish(`scr_strdec_enc_of(${arg(0)})`);
          // Array.prototype.<m>.call(recv): the array-like a generic method reads (+1).
          case "arrlike.from":
            return finish(`scr_arrlike_from(${arg(0)})`);
          case "arrlike.fromRead":
            return finish(`scr_arrlike_from_read(${arg(0)})`);
          // The Number statics (scr_lib.c): pure f64 → bool, never throw.
          case "number.isFinite":
            return finish(`scr_num_is_finite(${arg(0)})`);
          case "number.isNaN":
            return finish(`scr_num_is_nan(${arg(0)})`);
          case "number.isInteger":
            return finish(`scr_num_is_integer(${arg(0)})`);
          case "number.isSafeInteger":
            return finish(`scr_num_is_safe_integer(${arg(0)})`);
          case "date.now":
            // Node's integer milliseconds since epoch. Never throws.
            return finish(`scr_date_now()`);
          case "opaque.promiseCtor":
            // The immortal PromiseConstructor singleton; retain/release are no-ops on it.
            return finish(`scr_opaque_promise_ctor()`);
          case "date.toISOString":
            // +1 string, or Node's "Invalid time value" RangeError
            // (may-throw seed set).
            return finish(`scr_date_to_iso(${arg(0)})`);
          case "date.parseGetTime":
            // V8's date-string parse (scr_lib.c); NaN where V8 says NaN.
            // Never throws.
            return finish(`scr_date_parse_get_time(${arg(0)})`);
          case "date.utc":
            // MakeDay/MakeTime/TimeClip over seven completed number
            // arguments; NaN outside the time range. Never throws.
            return finish(
              `scr_date_utc(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`,
            );
          case "date.getHours":
            // HourFromTime(LocalTime(t)) through the HOST's zone
            // database; NaN outside Date's range or the platform's
            // time_t. Never throws.
            return finish(`scr_date_get_hours(${arg(0)})`);
          case "date.new":
            // A Date VALUE: +1 handle over the TimeClipped milliseconds.
            return finish(`scr_date_new(${arg(0)})`);
          case "date.newParts":
            // new Date(y, mo, d, h, mi, s, ms): +1 handle, local wall time.
            return finish(
              `scr_date_new_parts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`,
            );
          case "date.set":
            // A setter: mutates the borrowed receiver, answers the new time value.
            return finish(
              `scr_date_set(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)}, ${arg(5)}, ${arg(6)})`,
            );
          case "date.newStr":
            // Same, from the date-string parser date.parseGetTime runs --
            // an unparseable string is an invalid Date.
            return finish(`scr_date_new_str(${arg(0)})`);
          case "date.value":
            // getTime()/valueOf(): the time value itself, borrowed receiver.
            return finish(`scr_date_value(${arg(0)})`);
          // The seven UTC field reads -- pure arithmetic over the time
          // value, no host state, NaN on an invalid Date. Never throw.
          case "date.getUTCFullYear":
            return finish(`scr_date_utc_full_year(${arg(0)})`);
          case "date.getUTCMonth":
            return finish(`scr_date_utc_month(${arg(0)})`);
          case "date.getUTCDate":
            return finish(`scr_date_utc_date(${arg(0)})`);
          case "date.getUTCHours":
            return finish(`scr_date_utc_hours(${arg(0)})`);
          case "date.getUTCMinutes":
            return finish(`scr_date_utc_minutes(${arg(0)})`);
          case "date.getUTCSeconds":
            return finish(`scr_date_utc_seconds(${arg(0)})`);
          case "date.getUTCMilliseconds":
            return finish(`scr_date_utc_ms(${arg(0)})`);
          case "date.getUTCDay":
            return finish(`scr_date_utc_day(${arg(0)})`);
          // LocalTime(t) and getTimezoneOffset read the HOST zone database;
          // NaN on an invalid Date. Never throw.
          case "date.localTime":
            return finish(`scr_date_local_time(${arg(0)})`);
          case "date.tzOffset":
            return finish(`scr_date_tz_offset(${arg(0)})`);
          case "date.format":
            // toDateString/toTimeString/toUTCString/toLocale*String; +1, never throws.
            return finish(`scr_date_format(${arg(0)}, ${arg(1)})`);
          case "date.formatOpts":
            // toLocale*String(locale, options), en-US; +1, or a catchable Range/TypeError.
            return finish(`scr_date_format_opts(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "date.formatOptsDyn":
            // the same with the options read from a checked-dynamic value; +1, or a catchable Range/TypeError.
            return finish(`scr_date_format_opts_dyn(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "date.toString":
            // Date.prototype.toString; +1 string, or a catchable Error for a
            // zone whose long name needs ICU data (may-throw seed set).
            return finish(`scr_date_to_string(${arg(0)})`);
          case "bytes.jsString":
            // String(bytes) by flavor; +1 string, or a catchable Error for an
            // unstamped value (may-throw seed set).
            return finish(`scr_bytes_js_string(${arg(0)})`);
          case "text.decode":
            // WHATWG utf-8 decode with the leading BOM stripped
            // (scr_bytes.c). Borrowed bytes; +1 string; never throws.
            return finish(`scr_text_decode(${arg(0)})`);
          case "text.encoder":
            // The immortal string new TextEncoder() evaluates to (scr_json.c);
            // scr_dyn_new_str boxes it as a handle. Never throws.
            return finish(`scr_text_encoder_value()`);
          case "text.decoder":
            return finish(`scr_text_decoder_value()`);
          // The flagged decoder (fatal bit 0, ignoreBOM bit 1): an immortal string per flags.
          case "text.decoderOpt":
            return finish(`scr_text_decoder_opt(${arg(0)})`);
          case "text.decoderNamed":
            return finish(`scr_text_decoder_named(${arg(0)}, ${arg(1)})`);
          case "text.codecEncoding":
            return finish(`scr_text_codec_encoding(${arg(0)})`);
          // decode on a decoder with flags (scr_json.c): fatal validation throws
          // the TypeError ERR_ENCODING_INVALID_ENCODED_DATA, so the pending check runs.
          case "text.decodeOpt":
            return finish(`scr_text_decode_opt(${arg(0)}, ${arg(1)})`);
          case "text.decodeOptDyn":
            return finish(`scr_text_decode_opt_dyn(${arg(0)}, ${arg(1)})`);
          case "text.decodeView":
            return finish(`scr_text_decode_view(${arg(0)}, ${arg(1)})`);
          case "text.decoderNew":
            return finish(`scr_text_decoder_new(${arg(0)}, ${arg(1)})`);
          case "text.decodeState":
            return finish(`scr_text_decode_state(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "text.decodeStateDyn":
            return finish(`scr_text_decode_state_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "text.decodeEnd":
            return finish(`scr_text_decode_end(${arg(0)}, ${arg(1)})`);
          case "text.decodeFresh":
            return finish(`scr_text_decode_fresh(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "text.decodeFreshDyn":
            return finish(`scr_text_decode_fresh_dyn(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "text.decoderFatal":
            return finish(`scr_text_decoder_fatal(${arg(0)})`);
          case "text.decoderIgnoreBOM":
            return finish(`scr_text_decoder_ignore_bom(${arg(0)})`);
          // The fs option forms (scr_lib.c) — all in the may-throw seed,
          // like the rest of sync fs.
          case "fs.mkdirRecursiveSync":
            return finish(`scr_fs_mkdir_recursive(${arg(0)})`);
          case "fs.rmOptsSync":
            return finish(`scr_fs_rm_opts(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.rmRetrySync":
            return finish(`scr_fs_rm_opts_retry(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)}, ${arg(4)})`);
          case "fs.mkdtempSync":
            return finish(`scr_fs_mkdtemp(${arg(0)})`);
          case "fs.accessSync":
            return finish(`scr_fs_access(${arg(0)}, ${arg(1)})`);
          // The wider sync fs slice (scr_lib.c): syscall wrappers with
          // Node's errno message shapes, `.code` stamped like the rest.
          case "fs.unlinkSync":
            return finish(`scr_fs_unlink(${arg(0)})`);
          case "fs.renameSync":
            return finish(`scr_fs_rename(${arg(0)}, ${arg(1)})`);
          case "fs.chmodSync":
            return finish(`scr_fs_chmod(${arg(0)}, ${arg(1)})`);
          case "fs.chownSync":
            return finish(`scr_fs_chown(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.copyFileSync":
            return finish(`scr_fs_copyfile(${arg(0)}, ${arg(1)})`);
          case "fs.lstatSync":
            return finish(`scr_fs_lstat(${arg(0)})`);
          case "fs.writeFileModeSync":
            return finish(`scr_fs_write_file_mode(${arg(0)}, ${arg(1)}, ${arg(2)})`);
          case "fs.mkdirModeSync":
            return finish(`scr_fs_mkdir_mode(${arg(0)}, ${arg(1)})`);
          case "fs.mkdirRecursiveModeSync":
            return finish(`scr_fs_mkdir_recursive_mode(${arg(0)}, ${arg(1)})`);
          // Atomics.wait — the synchronous-sleep idiom (scr_lib.c): a
          // real nanosleep; +1 string result; never throws.
          case "atomics.wait":
            return finish(`scr_atomics_wait(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "fs.readFdSync":
            // args[1] is the (always-"utf8") encoding: evaluated for
            // JS-exact side-effect order, ignored by the runtime.
            return finish(`scr_fs_read_fd(${arg(0)})`);
          case "fs.readFdSyncBytes":
            return finish(`scr_fs_read_fd_bytes(${arg(0)})`);
          case "process.isTTY":
            return finish(`scr_process_is_tty(${arg(0)})`);
          case "process.columns": {
            // ioctl(TIOCGWINSZ): a non-negative width wraps the f64 arm;
            // a non-TTY stream (or an ioctl refusal) comes back negative
            // and yields the interned undefined-arm instance — Node's
            // missing `.columns`. Type-directed union construction, like
            // process.envGet.
            if (e.type.kind !== "union") {
              throw new Error("emitter bug: process.columns result is not a union");
            }
            const def = E.unionsById.get(e.type.unionId);
            const f64Tag = def ? def.arms.findIndex((a) => a.kind === "f64") : -1;
            const undefTag = E.undefinedArmTag(e.type);
            if (f64Tag < 0 || undefTag < 0) {
              throw new Error("emitter bug: process.columns union lacks its arms");
            }
            const w = E.newTemp(F64, `scr_process_columns(${arg(0)})`);
            const present = `${uc.newF64(e.type.unionId, f64Tag, w.name)}`;
            const absent = E.unitInstanceRef(e.type.unionId, undefTag);
            return E.newTemp(e.type, `${w.name} >= 0 ? ${present} : ${absent}`);
          }
          case "string.fromCharCode":
            // One packed f64[] (the frontend built it) or one bytes value
            // (the spread-typed-array form); +1 string.
            return finish(
              e.args[0]!.type.kind === "bytes"
                ? `scr_str_from_char_code_bytes(${arg(0)})`
                : `scr_str_from_char_code(${arg(0)})`,
            );
          case "string.lastIndexOf":
            return finish(`scr_str_last_index_of(${arg(0)}, ${arg(1)})`);
          case "string.replaceStr":
            // s.replace(str, str) / s.replaceAll(str, str); +1 string. A module that can hold the absent string: a member use of it is Node's TypeError.
            if (E.mod.absentStrings === true) emitAbsentMemberCheckC(E, arg(0), e.args[3]?.kind === "boolLit" && e.args[3].value ? "replaceAll" : "replace");
            return finish(`scr_str_replace_str(${arg(0)}, ${arg(1)}, ${arg(2)}, ${arg(3)})`);
          case "string.raw":
            // Raw literals + pre-stringified substitutions; +1 string.
            return finish(`scr_str_raw(${arg(0)}, ${arg(1)})`);
          case "process.stdinDestroy":
            // A deliberate no-op (SEMANTICS.md).
            return finish(`scr_process_stdin_destroy()`);
          case "process.stdinSetRawMode":
            // TTY: termios raw mode (libuv's UV_TTY_MODE_RAW set). Non-TTY:
            // Node's exact catchable TypeError (the may-throw seed).
            return finish(`scr_process_stdin_set_raw_mode(${arg(0)})`);
          case "class.name":
            // `X.name` through a class value: the class object's stored
            // .name string (+1 — a no-op retain on the interned immortal).
            return finish(`scr_classobj_name(${arg(0)})`);
          case "error.stackLimitGet":
            return finish(`scr_error_stack_limit_get()`);
          case "error.stackLimitSet":
            return finish(`scr_error_stack_limit_set(${arg(0)})`);
          case "class.instanceName": {
            // `obj.constructor.name`: a hierarchy instance answers through its
            // vtable's stamped class name; a class outside every hierarchy has no
            // vtable and no dynamic class — its own name is the answer (the
            // frontend cannot tell the two apart: subclasses may collect later).
            // +1 either way — an interned immortal, so the retain is a no-op.
            const at = e.args[0]!.type;
            const meta = at.kind === "object" ? E.classMeta.get(at.className) : undefined;
            if (meta !== undefined && !meta.hierarchy && !meta.def.runtime) {
              return finish(`scr_str_retain((ScrStr *)&${E.internLiteral(meta.def.jsName ?? "")})`);
            }
            return finish(`scr_object_ctor_name(${arg(0)})`);
          }
          // Answered by EVT_C_SYMS above the switch; never reaches here.
          case "evt.new":
          case "evt.newMissing":
          case "evt.newDyn":
          case "evt.type":
          case "evt.defaultPrevented":
          case "evt.cancelable":
          case "evt.bubbles":
          case "evt.composed":
          case "evt.isTrusted":
          case "evt.timeStamp":
          case "evt.eventPhase":
          case "evt.cancelBubble":
          case "evt.returnValue":
          case "evt.target":
          case "evt.currentTarget":
          case "evt.hasTarget":
          case "evt.hasCurrentTarget":
          case "evt.composedPath":
          case "evt.preventDefault":
          case "evt.stopPropagation":
          case "evt.stopImmediate":
          case "evt.setCancelBubble":
          case "evt.setReturnValue":
          case "evt.init":
          case "evt.missingType":
            throw new Error(`emitter bug: ${fn} missing from EVT_C_SYMS`);
          default: {
            const _exhaustive: never = fn;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "jsonStringify": {
        // Type-directed serialization: the STATIC type picks an emitted
        // serializer (interned per type) — no dyn, no runtime dispatch. The
        // value temp is BORROWED (released with this statement's frame);
        // the result string is owned (+1). Throws only over CYCLE-CAPABLE
        // types (recursive records — the circular-structure TypeError) and
        // dyn roots; everything else keeps the throw-free path.
        const v = E.emitExpr(e.value);
        // A dyn root: the runtime's dyn walker (scr_dyn_format_j — the %j
        // serializer IS JSON.stringify over the checked-dynamic tree: number/string/bool/
        // null/array/object exact, dropped members omitted, a dropped ROOT
        // becomes the text "undefined", a runtime handle inside the tree
        // throws) — fallible, so the pending-exception check runs.
        const compact =
          e.value.type.kind === "dyn"
            ? E.fallibleTemp(e.type, `scr_dyn_format_j(${v.name})`)
            : (() => {
                const helper = E.jsonWriteHelper(e.value.type);
                const buf = `sc_t${E.tempCounter++}`;
                E.line(`ScrJsonBuf ${buf}; scr_jb_init(&${buf});${E.srcComment(e.loc)}`);
                E.line(`${helper}(&${buf}, ${v.name});`);
                const t = E.newTemp(e.type, `scr_jb_finish(&${buf})`);
                // A cycle-capable root can throw the circular-structure
                // TypeError mid-walk: finish still runs (frees the buffer,
                // the partial string joins the frame and releases on
                // unwind), then the pending check unwinds.
                if (E.traceAdapterC(e.value.type) !== null) E.emitPendingCheck();
                return t;
              })();
        // A pretty-print form (`stringify(v, null, 2)`): the frontend
        // resolved the space to a compile-time indent string (Node's
        // clamp/truncate rules) riding as an extra property; the interned
        // re-indenter rewrites the compact text with Node's gap algorithm.
        // Compact temp stays frame-owned; the pretty string is a fresh +1.
        const indent = (e as { indent?: string }).indent;
        if (!indent) return compact;
        const bytes = Buffer.from(indent, "utf8");
        return E.newTemp(
          e.type,
          `${E.jsonIndentHelper()}(${compact.name}, ${cStringLiteral(bytes)}, ${bytes.length})`,
        );
      }
      case "dynCheck": {
        // The dynamic boundary: validate the checked-dynamic tree against the target type
        // and BUILD the typed value (+1) — or throw a catchable
        // TypeError-shaped, path-annotated string. The dyn temp is BORROWED;
        // the result joins the frame BEFORE the pending check so an unwind
        // releases the dummy (NULL for refcounted targets) harmlessly.
        return dynCheckOn(E, e, E.emitExpr(e.value));
      }
      case "yieldExpr": {
        // Park the operand in the generator's OUT slot (moved in, typed by
        // the function's yield channel) and switch back to the resumer.
        // Control returns at the next resume — possibly with an injected
        // .throw payload or the GENRET sentinel pending, hence the check.
        // The result is the .next(v) argument, moved out of the IN slot.
        const gen = E.currentGenerator;
        if (!gen) throw new Error("emitter bug: yieldExpr outside a generator body");
        if (e.value === null) throw new Error("emitter bug: yieldExpr with no operand (frontend fills undefined)");
        const v = E.emitExpr(e.value);
        const yt = e.value.type;
        if (E.currentCoro !== null) {
          // STACKLESS: spill, hand the value to the OUT slot, and RETURN to
          // the consumer. No park and no ready push -- a synchronous yield
          // costs no microtask turn in JS, so charging one would put a turn
          // where the oracle has none.
          //
          // BOUNDED AGAINST THE DISPATCH, by the same counter and the same
          // check as the await arm, because both suspension kinds share ONE
          // state dispatch. A yield emitted twice would write a state with
          // no case and the resume would take default: abort(). Deriving the
          // bound from the plan rather than trusting two counters to stay in
          // step is the error shape this front has already paid for.
          // THROUGH THE SAME ALLOCATOR AS EVERY OTHER SUSPENSION. This arm used
          // to advance `coroPointIndex` by hand, which was right while the
          // cursor and the state number were the same quantity. D4 split them:
          // the cursor is the ANALYSIS's position and the dispatch is sized
          // from the STATE TABLE, so a yield that advanced the cursor without
          // recording a state left its own plan point unserved -- inclusion I1
          // fails by name, and without I1 the dispatch would simply have had
          // no case for the yield's label and the resume would have taken
          // `default: abort()`.
          const yIdx = E.coroDrawState(E.currentFn!.name, E.currentCoro.points.length);
          const sent = emitCoroYield(E, E.currentFn!, E.currentCoro, yIdx, v, yt, e.type, e.async === true);
          E.emitPendingCheck();
          return { name: sent, type: e.type };
        }
        throw new Error(`emitter bug: ${E.currentFn?.name ?? "?"} holds a yield outside a stackless frame (the fiber lane is gone)`);
      }
      case "genResume": {
        // One consumer resume: park the sent value (typed per mode), hop
        // into the fiber, propagate a body exception (pending check), and
        // build the IteratorResult record through the interned helper.
        const genT = e.gen.type;
        if (genT.kind !== "generator") throw new Error("emitter bug: genResume on a non-generator");
        if (e.type.kind !== "record") throw new Error("emitter bug: genResume result is not a record");
        const g = E.emitExpr(e.gen); // borrowed for the calls below
        const sendArg = (store: (a: Temp) => string): void => {
          const a = E.emitExpr(e.arg!);
          if (isRefCounted(e.arg!.type)) E.moveTemp(a); // the slot takes ownership
          E.line(store(a));
        };
        if (e.mode === "next") {
          if (e.arg === null) {
            // Valueless resume: dyn channels read JS's undefined; unit
            // channels have nothing to read.
            if (genT.nextT.kind === "dyn") {
              E.line(`scr_gen_in_ref(${g.name}, scr_dyn_retain(scr_dyn_undefined()), scr_dyn_release_v);${E.srcComment(e.loc)}`);
            } else {
              E.line(`scr_gen_in_none(${g.name});${E.srcComment(e.loc)}`);
            }
          } else {
            const nt = e.arg.type;
            sendArg((a) =>
              nt.kind === "f64" ? `scr_gen_in_f64(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : nt.kind === "bool" ? `scr_gen_in_bool(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : `scr_gen_in_ref(${g.name}, ${a.name}, ${vAdapters(nt).release});${E.srcComment(e.loc)}`);
          }
          E.line(`scr_gen_resume(${g.name});`);
        } else if (e.mode === "return") {
          if (e.arg === null) {
            E.line(`scr_gen_ret_none(${g.name});${E.srcComment(e.loc)}`);
          } else {
            const rt = e.arg.type;
            sendArg((a) =>
              rt.kind === "f64" ? `scr_gen_ret_f64(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : rt.kind === "bool" ? `scr_gen_ret_bool(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : `scr_gen_ret_ref(${g.name}, ${a.name}, ${vAdapters(rt).release});${E.srcComment(e.loc)}`);
          }
          E.line(`scr_gen_resume_return(${g.name});`);
        } else {
          // .throw(e): park the payload in the CALLER's cell (the throw
          // statement's exact kind dispatch), then resume — the runtime
          // moves it into the fiber, or leaves it pending (non-suspended
          // generators: the .throw call itself throws at the check below).
          if (e.arg === null) throw new Error("emitter bug: genResume throw with no payload");
          if (e.arg.type.kind === "caught") {
            // A caught snapshot forwarded by yield*: re-raise it into the caller's cell (the rethrow statement's call).
            if (e.arg.kind !== "varRef") throw new Error("emitter bug: genResume throw of a non-binding caught value");
            E.line(`scr_rethrow(${mangleLocal(e.arg.localId)});${E.srcComment(e.loc)}`);
            E.line(`scr_gen_resume_throw(${g.name});`);
            const helperC = genResultThunkFor(E, genT, e.type);
            return E.fallibleTemp(e.type, `${helperC}(${g.name})`);
          }
          const a = E.emitExpr(e.arg);
          const t = e.arg.type;
          if (isRefCounted(t)) E.moveTemp(a); // the cell takes ownership
          if (t.kind === "f64") {
            E.line(`scr_throw_f64(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "bool") {
            E.line(`scr_throw_bool(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "string") {
            E.line(`scr_throw_str(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "object" && E.classMeta.get(t.className)?.hierarchy) {
            const rc = vAdapters(t);
            E.line(`scr_throw_obj(${a.name}, &${rc.retain}, &${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`);
          } else {
            const rc = vAdapters(t);
            E.line(`scr_throw_ref(${a.name}, &${rc.retain}, &${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`);
          }
          E.line(`scr_gen_resume_throw(${g.name});`);
        }
        const helper = genResultThunkFor(E, genT, e.type);
        // The record builds before the check so an unwind (a propagated
        // body exception) releases it as the frame's never-read dummy.
        return E.fallibleTemp(e.type, `${helper}(${g.name})`);
      }
      case "agenResume": {
        // One consumer resume of an ASYNC generator. The argument parking
        // is byte-for-byte the synchronous protocol (the same IN/RET slots
        // and the same caller-cell throw), because the two flavours share
        // one ScrGen. What differs is the answer: a PROMISE, settled by
        // the body when it reaches its next yield or completes — which is
        // why there is no pending check here. An async generator reports a
        // body failure by rejecting that promise, so the throw surfaces at
        // the awaitExpr wrapped around this node, not at this call site.
        const genT = e.gen.type;
        if (genT.kind !== "asyncGenerator") throw new Error("emitter bug: agenResume on a non-async-generator");
        if (e.type.kind !== "promise") throw new Error("emitter bug: agenResume result is not a promise");
        const g = E.emitExpr(e.gen); // borrowed for the calls below
        const sendArg = (store: (a: Temp) => string): void => {
          const a = E.emitExpr(e.arg!);
          if (isRefCounted(e.arg!.type)) E.moveTemp(a); // the slot takes ownership
          E.line(store(a));
        };
        let call: string;
        if (e.mode === "next") {
          if (e.arg === null) {
            if (genT.nextT.kind === "dyn") {
              E.line(`scr_gen_in_ref(${g.name}, scr_dyn_retain(scr_dyn_undefined()), scr_dyn_release_v);${E.srcComment(e.loc)}`);
            } else {
              E.line(`scr_gen_in_none(${g.name});${E.srcComment(e.loc)}`);
            }
          } else {
            const nt = e.arg.type;
            sendArg((a) =>
              nt.kind === "f64" ? `scr_gen_in_f64(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : nt.kind === "bool" ? `scr_gen_in_bool(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : `scr_gen_in_ref(${g.name}, ${a.name}, ${vAdapters(nt).release});${E.srcComment(e.loc)}`);
          }
          call = `scr_agen_next(${g.name})`;
        } else if (e.mode === "return") {
          if (e.arg === null) {
            E.line(`scr_gen_ret_none(${g.name});${E.srcComment(e.loc)}`);
          } else {
            const rt = e.arg.type;
            sendArg((a) =>
              rt.kind === "f64" ? `scr_gen_ret_f64(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : rt.kind === "bool" ? `scr_gen_ret_bool(${g.name}, ${a.name});${E.srcComment(e.loc)}`
              : `scr_gen_ret_ref(${g.name}, ${a.name}, ${vAdapters(rt).release});${E.srcComment(e.loc)}`);
          }
          call = `scr_agen_return(${g.name})`;
        } else {
          if (e.arg === null) throw new Error("emitter bug: agenResume throw with no payload");
          if (e.arg.type.kind === "caught") {
            // A caught snapshot forwarded by yield*: re-raise it into the caller's cell (the rethrow statement's call), then resume.
            if (e.arg.kind !== "varRef") throw new Error("emitter bug: agenResume throw of a non-binding caught value");
            E.line(`scr_rethrow(${mangleLocal(e.arg.localId)});${E.srcComment(e.loc)}`);
            return E.newTemp(e.type, `scr_agen_throw(${g.name})`);
          }
          const a = E.emitExpr(e.arg);
          const t = e.arg.type;
          if (isRefCounted(t)) E.moveTemp(a); // the cell takes ownership
          if (t.kind === "f64") {
            E.line(`scr_throw_f64(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "bool") {
            E.line(`scr_throw_bool(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "string") {
            E.line(`scr_throw_str(${a.name});${E.srcComment(e.loc)}`);
          } else if (t.kind === "object" && E.classMeta.get(t.className)?.hierarchy) {
            const rc = vAdapters(t);
            E.line(`scr_throw_obj(${a.name}, &${rc.retain}, &${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`);
          } else {
            const rc = vAdapters(t);
            E.line(`scr_throw_ref(${a.name}, &${rc.retain}, &${rc.release}, ${E.traceArgC(t)});${E.srcComment(e.loc)}`);
          }
          call = `scr_agen_throw(${g.name})`;
        }
        return E.newTemp(e.type, call);
      }
      case "awaitExpr": {
        if (E.currentCoro !== null) {
          // STACKLESS: spill the frame, park, return to the scheduler, and
          // resume at a label. ONE scr_coro_park per await, which is one
          // scr_ready_push per await on exactly one of its two arms -- the
          // invariant is countable by grepping the emitted TU.
          const pr0 = E.emitExpr(e.value);
          // BOUNDED against the dispatch. coroDispatch emits
          // `case 1..plan.points.length` plus `default: abort()`, and this
          // index is what writes sc_b->state. Nothing tied the two together:
          // if a suspension node is emitted TWICE, the second park writes a
          // state with no case and the resume takes the abort(). Trusting two
          // counters to stay in step is a parallel assertion about the system
          // rather than one derived from it, which is the error shape this
          // front has paid for repeatedly.
          //
          // LATENT TODAY WITH A NAMED ARMING CONDITION: a sweep of the
          // corpus found 16 nodes emitted more than once, in six functions,
          // and ZERO of them are admitted -- all media-upload and retry
          // paths. A park-vs-case scan over all 990 converted bodies of the
          // user's program found no mismatch, which is the right answer to
          // that question and NOT evidence the mechanism is absent. Any one
          // of those six becoming admissible arms the abort().
          //
          // Any port that reuses coroPointIndex inherits this; the LLVM plan
          // already carries the note.
          const idx = E.coroDrawState(E.currentFn!.name, E.currentCoro.points.length);
          const nm = emitCoroAwait(E, E.currentFn!, E.currentCoro, idx, pr0, e.type, e.value.kind === "libCall" && e.value.fn === "dyn.adoptPromise", e);
          E.emitPendingCheck();
          return { name: nm, type: e.type };
        }
        throw new Error(`emitter bug: ${E.currentFn?.name ?? "?"} holds an await outside a stackless frame (the fiber lane is gone)`);
      }
      case "awaitUnionExpr": {
        // Await of a promise-or-absent union: the promise arm awaits like
        // awaitExpr (parks, re-throws rejections); a unit arm takes exactly
        // one microtask hop (JS: await of a non-thenable) and yields
        // itself. The union temp is borrowed; a value-carrying result joins
        // the frame BEFORE the pending check so an unwind releases the
        // dummy (a union box holding the never-read NULL payload, or NULL)
        // harmlessly.
        if (e.value.type.kind !== "union") {
          throw new Error("emitter bug: awaitUnion of a non-union");
        }
        const def = E.unionsById.get(e.value.type.unionId);
        const promiseArm = def?.arms[e.promiseTag];
        if (!def || promiseArm?.kind !== "promise") {
          throw new Error("emitter bug: awaitUnion arm is not a promise");
        }
        const inner = promiseArm.inner;
        const u = E.emitExpr(e.value);
        const peek = `(ScrPromise *)${uc.peek(u, u.name)}`;
        if (E.currentCoro !== null) {
          // STACKLESS: ONE point, ONE state, TWO ways in. emitCoroUnionSuspend
          // emits both arms and the single shared resume label; the resume
          // tells them apart by sc_awaited, which the park arm sets and the
          // hop arm nulls. The index is drawn ONCE for the pair -- drawing it
          // twice runs past the dispatch (the bound check below catches that
          // loudly), and drawing it zero times would collide two points on one
          // state, which nothing would catch, so the pair is emitted by a
          // single call that cannot do either.
          const idx = E.coroDrawState(E.currentFn!.name, E.currentCoro.points.length);
          if (e.type.kind === "void") {
            emitCoroUnionSuspend(E, E.currentFn!, E.currentCoro, idx, u.name, u.type, e.promiseTag, peek);
            // The promise is BORROWED from the union, so the take is followed
            // by no release -- the union still owns it and the union temp is
            // itself in the frame.
            E.line(`if (sc_f->sc_awaited) scr_coro_take_void(sc_b, sc_f->sc_awaited);`);
            E.line(`sc_f->sc_awaited = NULL;`);
            E.emitPendingCheck();
            return { name: "", type: e.type };
          }
          if (e.type.kind !== "union") {
            throw new Error("emitter bug: awaitUnion result is neither void nor a union");
          }
          const rd = E.unionsById.get(e.type.unionId);
          if (!rd) throw new Error("emitter bug: awaitUnion result union unknown");
          const rTag = (arm: (typeof rd.arms)[number]): number => {
            const t = rd.arms.findIndex((a) => typeEquals(a, arm));
            if (t < 0) throw new Error("emitter bug: awaitUnion result arm missing");
            return t;
          };
          const iTag = rTag(inner);
          const nm = `sc_t${E.tempCounter++}`;
          E.line(`${cDecl(e.type, nm)} = NULL;${E.srcComment(e.loc)}`);
          E.currentFrame().push({ name: nm, type: e.type });
          emitCoroUnionSuspend(E, E.currentFn!, E.currentCoro, idx, u.name, u.type, e.promiseTag, peek);
          E.line(`if (sc_f->sc_awaited) {`);
          E.indent++;
          let cw: string;
          switch (inner.kind) {
            case "f64":
              cw = `${uc.newF64(e.type.unionId, iTag, `scr_coro_take_f64(sc_b, sc_f->sc_awaited)`)}`;
              break;
            case "bool":
              cw = `${uc.newBool(e.type.unionId, iTag, `scr_coro_take_bool(sc_b, sc_f->sc_awaited)`)}`;
              break;
            case "string":
              cw = `${uc.newRef(e.type.unionId, iTag, `scr_coro_take_as(sc_b, sc_f->sc_awaited, SCR_REPR_TYPED)`, `scr_str_retain_v`, `scr_str_release_v`, `NULL`)}`;
              break;
            default: {
              const va = vAdapters(inner);
              cw = `${uc.newRef(e.type.unionId, iTag, `scr_coro_take_as(sc_b, sc_f->sc_awaited, ${inner.kind === "dyn" ? "SCR_REPR_DYN" : "SCR_REPR_TYPED"})`, va.retain, va.release, E.traceArgC(inner))}`;
            }
          }
          E.line(`${nm} = ${cw};`);
          E.line(`sc_f->sc_awaited = NULL;`);
          E.indent--;
          E.line(`} else {`);
          E.indent++;
          const uTags = def.arms.flatMap((a, i) => (isUnitType(a) ? [i] : []));
          if (uTags.length === 1) {
            E.line(`${nm} = ${E.unitInstanceRef(e.type.unionId, rTag(def.arms[uTags[0]!]!))};`);
          } else {
            E.line(`switch (${uc.tag(u, u.name)}) {`);
            for (const t of uTags) {
              E.line(`case ${t}: ${nm} = ${E.unitInstanceRef(e.type.unionId, rTag(def.arms[t]!))}; break;`);
            }
            E.line(`default: break;`);
            E.line(`}`);
          }
          E.indent--;
          E.line(`}`);
          E.emitPendingCheck();
          return { name: nm, type: e.type };
        }
        throw new Error(`emitter bug: ${E.currentFn?.name ?? "?"} holds an await union outside a stackless frame (the fiber lane is gone)`);
      }
      case "newPromise": {
        // Pending promise + resolve closure, executor run synchronously
        // (its throw rejects — handled inside the runtime helper, so no
        // pending check here). Executor/resolve temps are frame-owned.
        if (e.type.kind !== "promise") throw new Error("emitter bug: newPromise type");
        const inner = e.type.inner;
        const p = E.newTemp(e.type, `scr_promise_new()`);
        // Zero-param executor: no resolve exists — a forever-pending
        // promise unless the executor throws (which rejects it).
        if (e.executor.type.kind === "func" && e.executor.type.params.length === 0) {
          const exec0 = E.emitExpr(e.executor);
          E.line(
            `scr_promise_run_executor0(${p.name}, ${exec0.name});${E.srcComment(e.loc)}`,
          );
          return p;
        }
        // The ADOPTING form (lower-classes.ts, executorResolveAdoptionUnion):
        // the resolve parameter is the settle-or-value union, so the executor
        // may resolve with a promise and this promise has to FOLLOW it.
        //
        // The executor is handed a second promise `sc_q` instead — the spec's
        // resolving-function capability — whose payload is that union. Its
        // own settled state IS the spec's `alreadyResolved` flag, and that is
        // the whole reason for the indirection: resolve-with-a-pending-promise
        // must LOCK the outcome, so a later resolve(), a later reject() and a
        // throw escaping the executor are all no-ops exactly as in JS. Then
        // this promise follows `sc_q` through the adopt adapter: a data arm
        // fulfills it now (same turn as today's direct fulfill), a promise arm
        // makes it follow that promise, and a rejection copies straight
        // across.
        const execT = e.executor.type.kind === "func" ? e.executor.type : undefined;
        const resolveT = execT?.params[0];
        const adoptTag =
          resolveT !== undefined && resolveT.kind === "func" && resolveT.params.length === 1
            ? settleOrValuePromiseTag(resolveT.params[0]!, inner, (id) => E.unionsById.get(id)?.arms)
            : -1;
        if (adoptTag >= 0 && resolveT?.kind === "func") {
          const sov = resolveT.params[0]!;
          const q = E.newTemp({ kind: "promise", inner: sov }, `scr_promise_new()`);
          const resolveA = E.newTemp(
            { kind: "func", params: [sov], ret: { kind: "void" } },
            `scr_make_resolve_fn(${q.name}, (void *)&${E.resolveThunkFor(sov)})`,
          );
          const twoArg = execT !== undefined && execT.params.length === 2;
          const rejectA = twoArg
            ? E.newTemp(
                { kind: "func", params: [{ kind: "dyn" }], ret: { kind: "void" } },
                `scr_make_reject_dyn(${q.name})`,
              )
            : undefined;
          const execA = E.emitExpr(e.executor);
          E.moveTemp(resolveA);
          if (rejectA) E.moveTemp(rejectA);
          E.line(
            rejectA
              ? `scr_promise_run_executor2(${q.name}, ${execA.name}, ${resolveA.name}, ${rejectA.name});${E.srcComment(e.loc)}`
              : `scr_promise_run_executor(${q.name}, ${execA.name}, ${resolveA.name});${E.srcComment(e.loc)}`,
          );
          E.line(
            `scr_promise_race_add(${p.name}, ${q.name}, &${E.promiseAdoptAdapterFor(sov, inner)});`,
          );
          return p;
        }
        let mk: string;
        switch (inner.kind) {
          case "f64":
            mk = `scr_make_resolve(${p.name}, 0)`;
            break;
          case "bool":
            mk = `scr_make_resolve(${p.name}, 1)`;
            break;
          case "string":
            mk = `scr_make_resolve(${p.name}, 2)`;
            break;
          case "void":
            mk = `scr_make_resolve(${p.name}, 3)`;
            break;
          default:
            mk = `scr_make_resolve_fn(${p.name}, (void *)&${E.resolveThunkFor(inner)})`;
        }
        const resolve = E.newTemp(
          { kind: "func", params: inner.kind === "void" ? [] : [inner], ret: { kind: "void" } },
          mk,
        );
        // Two-param executor: reject is a runtime-provided closure rejecting
        // the promise with its Error reason (OBJ payload — catch instanceof
        // and the uncaught printer see exactly a thrown Error). First settle
        // wins in the runtime; both closures' +1 move into the call.
        if (e.executor.type.kind === "func" && e.executor.type.params.length === 2) {
          const reject = E.newTemp(
            { kind: "func", params: [{ kind: "dyn" }], ret: { kind: "void" } },
            `scr_make_reject_dyn(${p.name})`,
          );
          const exec2 = E.emitExpr(e.executor);
          E.moveTemp(resolve);
          E.moveTemp(reject);
          E.line(
            `scr_promise_run_executor2(${p.name}, ${exec2.name}, ${resolve.name}, ${reject.name});${E.srcComment(e.loc)}`,
          );
          return p;
        }
        const exec = E.emitExpr(e.executor);
        // The executor is a compiled closure and OWNS its params (it
        // releases them on exit) — resolve's +1 moves into the call. The
        // executor closure itself is borrowed (frame-released here).
        E.moveTemp(resolve);
        E.line(
          `scr_promise_run_executor(${p.name}, ${exec.name}, ${resolve.name});${E.srcComment(e.loc)}`,
        );
        return p;
      }
      case "wsCtor": {
        // globalThis.WebSocket: the address of ONE immortal closure per
        // construct signature — never an allocation, because the global
        // has identity (`globalThis.WebSocket === globalThis.WebSocket`).
        // Retained like every interned function value — a no-op at
        // rc == SIZE_MAX, and the frame's release is one too.
        return E.newTemp(
          e.type,
          retainCallC(e.type, `(ScrClosure *)&${wsGlobalCtorFor(E, e.type, e.site)}`),
        );
      }
      case "promiseWithResolvers": {
        // The newPromise pieces without an executor: a pending promise,
        // its runtime resolve closure (typed per the inner kind), and
        // the reject closure, written into the fresh record. Closure +1s
        // move into the record's fields; never throws.
        if (e.type.kind !== "record") throw new Error("emitter bug: promiseWithResolvers type");
        const shape = E.recordsById.get(e.type.shapeId);
        const promT = shape?.fields.find((f) => f.name === "promise")?.type;
        const resolveT = shape?.fields.find((f) => f.name === "resolve")?.type;
        const rejectT = shape?.fields.find((f) => f.name === "reject")?.type;
        if (!shape || promT?.kind !== "promise" || !resolveT || !rejectT) {
          throw new Error("emitter bug: promiseWithResolvers record shape");
        }
        const inner = promT.inner;
        const p = E.newTemp(promT, `scr_promise_new()`);
        let mk: string;
        switch (inner.kind) {
          case "f64":
            mk = `scr_make_resolve(${p.name}, 0)`;
            break;
          case "bool":
            mk = `scr_make_resolve(${p.name}, 1)`;
            break;
          case "string":
            mk = `scr_make_resolve(${p.name}, 2)`;
            break;
          case "void":
            mk = `scr_make_resolve(${p.name}, 3)`;
            break;
          default:
            mk = `scr_make_resolve_fn(${p.name}, (void *)&${E.resolveThunkFor(inner)})`;
        }
        const resolve = E.newTemp(resolveT, mk);
        const reject = E.newTemp(rejectT, `scr_make_reject_dyn(${p.name})`);
        const rec = E.newTemp(e.type, `${mangleRecordNew(e.type.shapeId)}()`);
        // The promise's +1 moves into the record; the record's own read
        // of it at the call site retains per field access as usual.
        E.moveTemp(p);
        E.moveTemp(resolve);
        E.moveTemp(reject);
        E.line(`${rec.name}->${mangleField("promise")} = ${p.name};`);
        E.line(`${rec.name}->${mangleField("resolve")} = ${resolve.name};`);
        E.line(`${rec.name}->${mangleField("reject")} = ${reject.name};`);
        return rec;
      }
      case "jsMarshal": {
        // Static → island (--dynamic only). Primitives by value; JSON-safe
        // composites deep-copy through the emitted type-directed serializer
        // and the engine's JSON parser (documented aliasing divergence).
        // Operand borrowed; result +1. from_json cannot fail on this
        // machine-produced JSON but reports engine surprises via NULL +
        // pending — check like a may-throw so the dummy unwinds cleanly.
        const v = E.emitExpr(e.value);
        switch (e.value.type.kind) {
          case "f64":
            return E.newTemp(e.type, `scr_jsval_from_f64(${v.name})`);
          case "bool":
            return E.newTemp(e.type, `scr_jsval_from_bool(${v.name})`);
          case "string":
            return E.newTemp(e.type, `scr_jsval_from_str(${v.name})`);
          case "dyn":
            // A CHECKED-DYNAMIC (dyn) value entering the island: deep
            // copy, data kinds only — boxed functions/handles/promises
            // throw the catchable TypeError in the runtime.
            return E.fallibleTemp(e.type, `scr_jsval_from_dyn(${v.name})`);
          case "bytes":
            // A typed array crossing IN: an engine typed array of the same
            // element kind — a COPY (the boundary's copy stance).
            return E.fallibleTemp(e.type, `scr_jsval_from_bytes(${v.name})`);
          case "url":
            // A URL crossing IN: an engine URL instance built from href.
            return E.fallibleTemp(e.type, `scr_jsval_from_url(${v.name})`);
          case "promise": {
            // A STATIC promise crossing IN: a real engine thenable
            // settled when the scriptc promise settles (the async-
            // callback return bridge). from_promise takes ownership of a
            // +1 — retain past the borrowed frame temp.
            const tag = islandPromisePayloadTag(e.value.type.inner);
            if (!tag) throw new Error("emitter bug: jsMarshal of a promise outside the bridge payload domain");
            const tagC = {
              void: "SCR_ISLP_VOID", f64: "SCR_ISLP_F64", bool: "SCR_ISLP_BOOL",
              string: "SCR_ISLP_STR", jsval: "SCR_ISLP_JSVAL", jsvalArr: "SCR_ISLP_JSVAL_ARR",
            }[tag];
            return E.fallibleTemp(e.type, `scr_jsval_from_promise(scr_promise_retain(${v.name}), ${tagC})`);
          }
          case "func": {
            // A closure entering the island as a host function (the
            // package-callback pattern). from_closure retains the closure;
            // the engine's finalizer releases it at teardown — which runs
            // before the RC audit. The per-signature adapter gives the
            // runtime one uniform call shape over the closure ABI: the
            // interned (arity, return) adapters for the all-'any' shape,
            // or a typed adapter converting each incoming argument to the
            // param's static type through the exit machinery.
            const fn = e.value.type;
            const adapter = canMarshalFuncIntoIsland(fn)
              ? E.islandAdapter(
                  fn.params.length,
                  fn.ret.kind as "void" | "jsval" | "f64" | "bool" | "string",
                )
              : E.islandTypedAdapter(fn);
            // ISLAND-REST closures encode a NEGATIVE arity: the wrapper
            // pads the leading declared params and hands the trailing
            // slot the ENGINE array of the surplus arguments.
            const arity = fn.rest === true && fn.restAbi === "jsval" ? -fn.params.length : fn.params.length;
            return E.newTemp(
              e.type,
              `scr_jsval_from_closure(${v.name}, ${arity}, ${adapter})`,
            );
          }
          default: {
            const helper = E.jsonWriteHelper(e.value.type);
            const buf = `sc_t${E.tempCounter++}`;
            E.line(`ScrJsonBuf ${buf}; scr_jb_init(&${buf});${E.srcComment(e.loc)}`);
            E.line(`${helper}(&${buf}, ${v.name});`);
            const json = E.newTemp(STRING, `scr_jb_finish(&${buf})`);
            return E.fallibleTemp(e.type, `scr_jsval_from_json(${json.name})`);
          }
        }
      }
      case "jsOp": {
        // Island operation: JS semantics via the engine (prelude helper
        // closures), never C reimplementations. jsval args are borrowed
        // frame temps; jsval/string results +1. Engine exceptions bridge
        // into the cell — pending checks after every fallible op.
        const args = e.args.map((a) => E.emitExpr(a));
        const a = (i: number) => args[i]!.name;
        const nameSym = () => `(ScrStr *)&${E.internLiteral(e.name!)}`;
        const finishFallible = (call: string): Temp => E.fallibleTemp(e.type, call);
        const argPack = (list: string[]): string => {
          if (list.length === 0) return "NULL";
          const arr = `sc_t${E.tempCounter++}`;
          E.line(`ScrJsval *${arr}[] = { ${list.join(", ")} };`);
          return arr;
        };
        switch (e.op) {
          case "add": case "sub": case "mul": case "div": case "mod": case "pow": {
            const c = `SCR_JSOP_${e.op.toUpperCase()}`;
            return finishFallible(`scr_jsval_binop(${c}, ${a(0)}, ${a(1)})`);
          }
          case "lt": case "le": case "gt": case "ge": case "eq": case "neq": {
            const c = `SCR_JSOP_${e.op.toUpperCase()}`;
            return finishFallible(`(scr_jsval_cmp(${c}, ${a(0)}, ${a(1)}) == 1)`);
          }
          case "instanceOf":
            return finishFallible(`(scr_jsval_instance_of(${a(0)}, ${a(1)}) == 1)`);
          case "neg":
            return finishFallible(`scr_jsval_neg(${a(0)})`);
          case "plus":
            return finishFallible(`scr_jsval_plus(${a(0)})`);
          case "truthy":
            return E.newTemp(e.type, `(scr_jsval_truthy(${a(0)}) != 0)`);
          case "not":
            return E.newTemp(e.type, `(scr_jsval_truthy(${a(0)}) == 0)`);
          case "typeof":
            return E.newTemp(e.type, `scr_jsval_typeof(${a(0)})`);
          case "toStr":
            return finishFallible(`scr_jsval_to_str(${a(0)})`);
          case "getProp":
            return finishFallible(`scr_jsval_get_prop(${a(0)}, ${nameSym()})`);
          case "globalGet":
            return finishFallible(`scr_jsval_global_get(${nameSym()})`);
          case "setProp":
            E.line(`scr_jsval_set_prop(${a(0)}, ${nameSym()}, ${a(1)});${E.srcComment(e.loc)}`);
            E.emitPendingCheck();
            return { name: "", type: e.type };
          case "getIdx":
            return finishFallible(`scr_jsval_get_idx(${a(0)}, ${a(1)})`);
          case "iterNew":
            return finishFallible(`scr_jsval_iter_new(${a(0)})`);
          case "setIdx":
            E.line(`scr_jsval_set_idx(${a(0)}, ${a(1)}, ${a(2)});${E.srcComment(e.loc)}`);
            E.emitPendingCheck();
            return { name: "", type: e.type };
          case "optCallMethod": {
            const pack = argPack(args.slice(1).map((x) => x.name));
            return finishFallible(
              `scr_jsval_opt_call_method(${a(0)}, ${nameSym()}, ${args.length - 1}, ${pack})`,
            );
          }
          case "callMethod": {
            const pack = argPack(args.slice(1).map((x) => x.name));
            return finishFallible(
              `scr_jsval_call_method(${a(0)}, ${nameSym()}, ${args.length - 1}, ${pack})`,
            );
          }
          case "callFn": {
            const pack = argPack(args.slice(1).map((x) => x.name));
            return finishFallible(`scr_jsval_call(${a(0)}, ${args.length - 1}, ${pack})`);
          }
          case "callSpread":
            // Spread application (`f(...pre, ...s)`): the prelude helper's
            // real spread syntax — iterator protocols are the engine's
            // own, the guards front-run V8's spread-call TypeError texts
            // (the name literal is the spread expression's spelling).
            return finishFallible(`scr_jsval_call_spread(${a(0)}, ${a(1)}, ${a(2)}, ${nameSym()})`);
          case "construct": {
            // `new X(...)` on an island callee: JS_CallConstructor.
            const pack = argPack(args.slice(1).map((x) => x.name));
            return finishFallible(`scr_jsval_construct(${a(0)}, ${args.length - 1}, ${pack})`);
          }
          case "objLit": {
            const pack = argPack(args.map((x) => x.name));
            return E.newTemp(e.type, `scr_jsval_obj_lit(${args.length / 2}, ${pack})`);
          }
          case "tplStrings": {
            const pack = argPack(args.map((x) => x.name));
            return E.newTemp(e.type, `scr_jsval_tpl_strings(${args.length / 2}, ${pack})`);
          }
          case "objSpread":
            // Spread completion: engine CopyDataProperties (getters can
            // throw — fallible); answers the target (+1).
            return finishFallible(`scr_jsval_obj_spread(${a(0)}, ${a(1)})`);
          case "defineGetter":
            // Getter completion for an island literal: defines key (a(1))
            // on obj (a(0)) as an engine getter invoking a(2); answers the
            // object (+1) for chaining.
            return E.newTemp(e.type, `scr_jsval_define_getter(${a(0)}, ${a(1)}, ${a(2)})`);
          case "arrLit": {
            const pack = argPack(args.map((x) => x.name));
            return E.newTemp(e.type, `scr_jsval_arr_lit(${args.length}, ${pack})`);
          }
          case "undefLit":
            return E.newTemp(e.type, `scr_jsval_undefined()`);
          case "nullLit":
            return E.newTemp(e.type, `scr_jsval_null()`);
          default: {
            const _exhaustive: never = e;
            void _exhaustive;
            throw new Error("unreachable");
          }
        }
      }
      case "jsExit": {
        // Island → static validated exit. Primitives extract strictly (no
        // coercion — a non-number refuses to exit as number); composites
        // round-trip engine JSON.stringify → json.parse → the existing
        // dynCheck walker, inheriting its width tolerance and path-annotated
        // failures. Every step is a may-throw with the standard pending
        // discipline; intermediate temps are frame-owned.
        const v = E.emitExpr(e.value);
        switch (e.type.kind) {
          case "f64":
          case "bool": {
            const name = `sc_t${E.tempCounter++}`;
            const ctype = e.type.kind === "f64" ? "double" : "bool";
            const fn = e.type.kind === "f64" ? "scr_jsval_exit_f64" : "scr_jsval_exit_bool";
            E.line(`${ctype} ${name} = 0;${E.srcComment(e.loc)}`);
            E.line(`${fn}(${v.name}, &${name});`);
            E.emitPendingCheck();
            return { name, type: e.type };
          }
          case "string":
            return E.fallibleTemp(e.type, `scr_jsval_exit_str(${v.name})`);
          case "bytes":
            // Uint8Array exit: kind-checked, copied out (+1) — engine
            // Buffers pass (they ARE Uint8Arrays). The frontend only
            // emits u8 targets (canExitIslandToType).
            return E.fallibleTemp(e.type, `scr_jsval_exit_bytes(${v.name})`);
          default: {
            // `any[]`-declared slot: the engine array exits Array.isArray-
            // gated, elements BY REFERENCE (identity crosses; the spine is
            // a snapshot copy). JSON-safe element types keep the round
            // trip below.
            if (e.type.kind === "array" && e.type.elem.kind === "jsval") {
              return E.fallibleTemp(e.type, `scr_jsval_exit_jsval_arr(${v.name})`);
            }
            // An undefined-armed union target: the engine's undefined takes
            // the undefined arm FIRST — JSON cannot spell it (to_json would
            // refuse the exit) — then null and data ride the round trip
            // into the union's dynCheck like any composite (or, for the
            // `any[] | undefined` defaulted-parameter spelling, the
            // jsval-element array exit wrapped into the data arm).
            const undefTag = e.type.kind === "union" ? E.undefinedArmTag(e.type) : -1;
            if (e.type.kind === "union" && undefTag >= 0) {
              const name = `sc_t${E.tempCounter++}`;
              E.line(`${cDecl(e.type, name)};`);
              E.line(`if (scr_jsval_is_undefined(${v.name})) {`);
              E.indent++;
              E.line(`${name} = ${E.unitInstanceRef(e.type.unionId, undefTag)};`);
              E.indent--;
              E.line(`} else {`);
              E.indent++;
              E.frames.push([]);
              const unionDef = E.unionsById.get(e.type.unionId);
              const dataArms = unionDef ? unionDef.arms.flatMap((a, i) => (isUnitType(a) ? [] : [{ a, i }])) : [];
              const jsvalArr = dataArms.length === 1 && dataArms[0]!.a.kind === "array" && dataArms[0]!.a.elem.kind === "jsval" ? dataArms[0]! : null;
              if (jsvalArr) {
                // The `any[] | undefined` defaulted-parameter spelling:
                // the engine array exits BY REFERENCE into the data arm.
                const arr = E.fallibleTemp(jsvalArr.a, `scr_jsval_exit_jsval_arr(${v.name})`);
                E.moveTemp(arr);
                E.line(`${name} = ${uc.newRef(e.type.unionId, jsvalArr.i, arr.name, `&scr_arr_retain_v`, `&scr_arr_release_v`, `NULL`)};`);
              } else {
                const json = E.fallibleTemp(STRING, `scr_jsval_to_json(${v.name})`);
                const dom = E.fallibleTemp(DYN, `scr_json_parse(${json.name})`);
                const out = E.fallibleTemp(e.type, `${E.dynCheckHelper(e.type)}(${dom.name}, NULL)`);
                E.moveTemp(out);
                E.line(`${name} = ${out.name};`);
              }
              E.releaseFrame(E.frames.pop()!);
              E.indent--;
              E.line(`}`);
              E.currentFrame().push({ name, type: e.type });
              return { name, type: e.type };
            }
            const json = E.fallibleTemp(STRING, `scr_jsval_to_json(${v.name})`);
            const dom = E.fallibleTemp(DYN, `scr_json_parse(${json.name})`);
            return E.fallibleTemp(e.type, `${E.dynCheckHelper(e.type)}(${dom.name}, NULL)`);
          }
        }
      }
      case "jsBridgePromise": {
        // Island → static promise bridge: a fresh pending ScrPromise the
        // engine promise settles (fulfillment = retained jsval cell or
        // void; rejection = the bridged reason). Operand borrowed; the +1
        // promise joins the frame. Fails only on an engine-level surprise
        // minting the subscription — pending check like other island ops.
        const v = E.emitExpr(e.value);
        const payload =
          e.type.kind === "promise" && e.type.inner.kind === "void"
            ? "SCR_ISLP_VOID"
            : e.type.kind === "promise" && e.type.inner.kind === "array" && e.type.inner.elem.kind === "jsval"
              ? "SCR_ISLP_JSVAL_ARR" // `any[]` fulfillment: the Array.isArray-gated by-reference exit at settle
              : "SCR_ISLP_JSVAL";
        return E.fallibleTemp(e.type, `scr_jsval_bridge_promise(${v.name}, ${payload})`);
      }
      default: {
        const _exhaustive: never = e;
        void _exhaustive;
        throw new Error("unreachable");
      }
    }
  }

/** The operands of a left-nested `strConcat` chain, in evaluation order (a + b + c -> [a, b, c]). */
export function flattenStrConcat(e: Extract<IrExpr, { kind: "strConcat" }>): IrExpr[] {
  const out: IrExpr[] = [];
  let n: IrExpr = e;
  while (n.kind === "strConcat") {
    out.push(n.right);
    n = n.left;
  }
  out.push(n);
  return out.reverse();
}

/** The runtime entry for a group of `n` operands: the binary scr_str_concat for two, scr_str_concat3..8 above. */
export function concatFn(n: number): string {
  return n === 2 ? "scr_str_concat" : `scr_str_concat${n}`;
}

/** A member use of a string receiver in a module that can hold the absent string: Node's TypeError, before the arguments evaluate. The test is one
 * inline pointer compare (cold branch); the pending exception unwinds exactly like a fallible runtime call's. */
function emitAbsentMemberCheckC(E: CEmitter, recv: string, member: string): void {
  E.line(`if (__builtin_expect(${recv} == (ScrStr *)scr_str_absent_sentinel, 0)) {`);
  E.indent++;
  E.line(`scr_str_absent_member(${JSON.stringify(member)});`);
  E.emitPendingCheck();
  E.indent--;
  E.line(`}`);
}

/** The property key of a record in a module that can hold the absent string: `obj[x]` ToStrings its key, so the marker (Node's undefined) names the
 * property "undefined" (the Map/Set/includes identity of scr_str_eq must not apply to a record's overflow map). One inline select. */
export function recordKeyC(E: CEmitter, key: Temp): Temp {
  if (E.mod.absentStrings !== true || key.type.kind !== "string") return key;
  return { ...key, name: `(${key.name} == (ScrStr *)scr_str_absent_sentinel ? (ScrStr *)scr_str_undefined_key : ${key.name})` };
}

/** The union type of the field a tag test reads. */
function taggedFieldType(E: CEmitter, e: Extract<IrExpr, { kind: "fieldGet" | "recordGet" }>): IrType {
  const fields = e.kind === "recordGet" ? E.recordsById.get(e.shapeId)?.fields : E.mod.classes!.find((c) => c.name === e.className)?.fields;
  return fields!.find((f) => f.name === e.field)!.type;
}
