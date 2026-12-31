/* The dyn (ScrDyn) helper EMITTERS for the LLVM backend — the .ll
 * mirror of emit-walkers.ts's dyn slice: per-type match predicates
 * (dynMatchHelper), checked builders (dynCheckHelper), static→dyn
 * converters (toDynHelper), the type-independent singletons (String
 * (unknown), caught→dyn, the keyed read, the destructuring
 * RequireObjectCoercible, GetIterator+N), and the checked-dynamic
 * function boundary's thunk/box/adapter triple. Every helper follows the
 * C emitter's semantics EXACTLY — same runtime entry points, same
 * ownership, same path-annotated failure texts — so the differential
 * suite's byte-parity contract holds through either backend.
 *
 * dyn layout facts this file compiles against (scr_runtime.h):
 *   ScrDyn   { size_t rc; ScrDynKind kind; bool buffer; union v; }
 *            kind at +8 (i32), buffer at +12 (i8), v at +16.
 *            v.num double | v.b i8 | v.str/v.bytes ptr at +16;
 *            v.arr { len +16 (i32), cap +20 (i32), items +24 };
 *            v.obj { len +16 (i32), cap +20 (i32), entries +24, ext +32 };
 *            v.fn  { clo +16, thunk +24, sig/name/src at +32/+36/+40 as
 *                    32-bit offsets from an anchor, arity +44 }.
 *            len and cap are uint32 and the three FUNC literals are
 *            offsets because the payload union is 32 bytes wide instead
 *            of 56 for it. The three literals are NOT read here: they go
 *            through @scr_dyn_fn_sig_of and its siblings, because a
 *            hardcoded copy of a layout this file does not own is what
 *            made the 16-byte cycle header three bugs instead of one.
 *   ScrDynEntry { char *key; uint32_t key_len; uint32_t key_static:1,
 *                 value_borrowed:1; ScrDyn *value; } — 24 bytes, key +0,
 *                 key_len +8 (i32), value +16.
 *   ScrDynKind: NULL=0 BOOL=1 NUM=2 STR=3 ARR=4 OBJ=5 UNDEF=6 BYTES=7
 *               FUNC=8 HANDLE=9.
 *   ScrBytes { rc +0; len +8; elem +16; data +24 }.
 *   ScrDynPath { parent, key, index } — the %ScrDynPath type. */
import { ul } from "./union-rep.js";
import type { IrBytesElem, IrClassDef, IrFunction, IrLeanThunk, IrRecordShape, IrType } from "../../ir/nodes.js";
import { EMITTER_MIXIN_FIELD_NAME, RUNTIME_EMITTER_CLASS, accessorKeyOrderOf, accessorSlotProp, shapeHasAccessorSlots, VOID, viewElemShape, arrayTypeHasLiveView, bytesAliasOnExtract, canConvertToDyn, canDynCheckTo, dynErrorClassKind, isDynErrorClass } from "../../ir/nodes.js";
import { armDiscrimLits, dynNeverArm, isBlobArm, canAdaptDynFuncTo, dynRestApplyable, canBoxFuncIntoDyn, dynCheckArmOrder, internalSlotFields, isUndefinedArmedUnion, slotStorageKey, unionHasDiscrim, DYN_BYTES_KINDS, DYN_HANDLE_KINDS, isRefCounted, strandedFuncReason, typeKey, primitiveCtorBoxOf } from "../../ir/nodes.js";
import { DYN, EVAL_STATIC_CLASSES } from "../../ir/nodes.js";
import { isIntegerKeyName } from "../../ir/nodes.js";
import { nullProtoRule, OWNMASK_COMPLETED, OWNMASK_SRC_NULL_PROTO, OWNMASK_VALID, ownMaskKeyBit as maskKeyBit } from "../../ir/nodes.js";
import { INTERNAL_SLOT_WANT_TEXT } from "../emission/emit-walkers.js";
import { mangleAsyncSpawn, mangleClassRelease, mangleClassRetain, mangleClassStruct, mangleFnClosure, mangleFunction, mangleRecordNew, mangleRecordRelease, mangleRecordRetain, mangleRecordStruct } from "../mangle.js";
import { dynMemberRows, dynStaticTable, type DynMemberClass } from "../dyn-members.js";
import { classFieldIndex, type LlClassMeta } from "./classes.js";
import { KINDGATE_WIDE_KINDS, kindgateJsvalLane, soleRecordArmWithFuncMember, soleArmReachesView, soleValueArm, kindgateFuncLane, kindgateInstanceLane, kindgateWideLane, readKindgateDials } from "../kindgate.js";
import { BlockBuilder } from "./blocks.js";
import { keyIxSlotIndex, keyListSlotIndex, arrNewCall, elemAccess, llFieldType, ownMaskSlotIndex, releaseSym, srcProtoSlotIndex, toStrSlotIndex, traceAdapter, traceArg, vAdapters, viewSlotIndex } from "./shapes.js";
import { LlvmUnsupportedError } from "./unsupported.js";
import type { WalkerHost } from "./walkers.js";
import { HelperNamer } from "../helper-names.js";
import { fieldLoopMin } from "../emission/field-loop.js";

/** The layout of one dyn object member, ScrDynEntry in scr_runtime.h. EVERY number the entry reads below comes from here, and
 * test/dyn-entry-layout.test.ts parses the header's own _Static_assert line and compares, so a change to the struct that this file
 * does not follow fails a test instead of reading the wrong bytes. */
export const DYN_ENTRY_SIZE = 24;
export const DYN_ENTRY_KEYLEN_OFF = 8;
export const DYN_ENTRY_VALUE_OFF = 16;

/** The SCR_DYN_FUNC box (ScrDyn::v.fn in scr_runtime.h): the closure and a pointer to its ScrFnDesc, whose FIRST member is the thunk.
 * test/dyn-fn-layout.test.ts parses the header's _Static_assert and compares. */
export const DYN_FN_CLO_OFF = 16;
export const DYN_FN_DESC_OFF = 24;

/** A member key as operands (a loop reads them from its table row): the pointer and the length (an i64 operand). A string means "the literal key of this member". */
export interface LlKeyOp {
  ptr: string;
  len: string;
}

/** The operands of one member of the dynCheck record builder (see LlMemberAcc): the key (a name or operands), its pointer and length, the own-mask bit it stamps
 * (undefined: ask the shape; null: none), how its path node is set, and how its value is stored into the record being built. */
export interface LlDcAcc {
  keyArg: () => string | LlKeyOp;
  keyPtr: () => string;
  klen: string;
  own: () => { byte: string; bit: string } | null | undefined;
  setPath: () => void;
  store: (ft: IrType, value: string) => void;
}

/** What one member of a record walker's per-member code reads that differs from the next member: where its value is loaded from, its key and the key's
 * length, and the own-mask byte and bit it owns. The unrolled code passes the constants it always did (so a record that does not loop emits the same
 * .ll as before); a table loop passes values loaded from its row. Everything else the per-member code does is the same for every member of a run. */
export interface LlMemberAcc {
  /** The member's key as a ptr operand (lazy: an unrolled member interns its key only when the code reaches for it). */
  key: () => string;
  /** The key length as an i64 operand. */
  klen: string;
  /** The member's loaded value (i1 for a bool). */
  load: () => string;
  /** The own-mask byte index (an i64 operand) and bit (an i8 operand) for a member that owns one. */
  byte: (bit: { byte: number; bit: number | string }) => string;
  bit: (bit: { byte: number; bit: number | string }) => string;
}

/** ScrDynKind values (scr_runtime.h). */
/** ScrDynHandleTag numeric values (scr_runtime.h's enum order). */
export const DYN_HANDLE_TAG_NUM: Record<string, number> = {
  httpReq: 0,
  httpRes: 1,
  netSocket: 2,
  netServer: 3,
  // Every row of DYN_HANDLE_KINDS needs a number here (the enum of scr_runtime.h, by position): a missing one sends the build to
  // the C emitter, and a WRONG one is a mis-tagged handle rather than a build error. See dynHandleTagNum.
  http2Session: 4,
  http2Stream: 5,
  httpClientReq: 6,
  regex: 8,
  childStream: 9,
  date: 10,
  symbol: 11,
  // SCR_DYNH_SECURE_CTX (scr_runtime.h: after SCR_DYNH_TRACING).
  secureCtx: 15,
  keyobj: 16,
  // SCR_DYNH_STATS (scr_runtime.h: after SCR_DYNH_KEYOBJ).
  stats: 17,
  // SCR_DYNH_PROC_STREAM (scr_runtime.h: after SCR_DYNH_STATS). The handle pointer is the fd.
  procStream: 18,
  url: 19,
  searchParams: 20,
};

/** The tag's numeric value, or the LLVM lane's honest miss.
 *
 * The C backend writes the tag by NAME, so the enum answers it; this lane
 * writes the number, and a kind the table has no row for used to
 * interpolate `undefined` straight into the IR — text that only fails at
 * llc parse time, with a message naming a token rather than a construct.
 * A miss is the lane's own gap, which is exactly what
 * LlvmUnsupportedError spells: the build falls back to the C emitter and
 * the note names the kind. */
export function dynHandleTagNum(kind: string): number {
  const n = DYN_HANDLE_TAG_NUM[kind];
  if (n === undefined) throw new LlvmUnsupportedError(`dyn-handle-tag:${kind}`);
  return n;
}

/** ScrBytesElem (scr_runtime.h): U8, U32, F32, I32, F64, I8, BUF. */
/* The ScrBytesElem ORDINALS, and the reason the runtime enum appends new
 * kinds at the end rather than beside their neighbours: these numbers are
 * emitted literally into the .ll and read by the C enum. */
export const BYTES_ELEM_NUM: Record<IrBytesElem, number> = { u8: 0, u32: 1, f32: 2, i32: 3, f64: 4, i8: 5, buf: 6, i16: 7, u16: 8, u8c: 9, f16: 10, i64: 11, u64: 12 };
export const DK = {
  NULL: 0,
  BOOL: 1,
  NUM: 2,
  STR: 3,
  ARR: 4,
  OBJ: 5,
  UNDEF: 6,
  BYTES: 7,
  FUNC: 8,
  HANDLE: 9,
  PROMISE: 10,
  JSVAL: 11, /* SCR_DYN_JSVAL — island values held by reference */
  OBJINST: 12, /* SCR_DYN_OBJINST — class instances held by reference */
  ARRBUF: 13, /* SCR_DYN_ARRBUF — ArrayBuffer, payload shared by reference */
  BIG: 14, /* SCR_DYN_BIG — a bigint, the digits shared by reference and
            * compared BY VALUE (a primitive, unlike the four above) */
  PROXY: 16, /* SCR_DYN_PROXY — a Proxy: target and handler, traps run on every property operation */
  MAP: 15, /* SCR_DYN_MAP — a Map or Set, the ScrMap shared by reference
            * beside the interned typeKey that identifies its IR type
            * (ScrMap itself names none: Map<string,number> and
            * Set<string> are the identical scr_map_new call) */
} as const;

/** What the dyn helpers need beyond the walker host: interned immortal
 * unit instances (undefined-armed dynCheck targets build them). */
export interface DynHost extends WalkerHost {
  /** The closures with a second body for a plain-object argument (ir/lean-record-params.ts). */
  readonly leanThunks: readonly IrLeanThunk[];
  /** A loop was rewritten to reuse a call result (ir/call-reuse.ts): the class member rows bump its epoch. */
  readonly callReuse: boolean;
  /** `scr_cr_epoch++` into `B`. */
  emitCallReuseMark(B: BlockBuilder): void;
  /** Whether taking this lean twin has to bump the reuse epoch (ir/call-reuse.ts). */
  crDoorAt(leanName: string): boolean;
  /** The symbol a closure over `fnName` holds. */
  callTarget(fnName: string): string;
  /** The module links the live array view (moduleUsesDynView): the keyed read then consults it. */
  readonly usesDynView: boolean;
  /** moduleUsesInstanceRecordLane: the record builder's instance lane is emitted. */
  readonly usesInstanceRecordLane: boolean;
  /** presenceTestedShapes: the shapes whose instance views fill the own-key mask. */
  readonly presenceShapes: ReadonlySet<string>;
  /** moduleBoxesFunctionLikeValues: a function value can reach a record cast. */
  readonly funcLaneShapes: ReadonlySet<string>;
  /** moduleUsesEngineFn: engine-held objects can reach a record cast. */
  readonly engineModule: boolean;
  /** moduleInstanceLaneNeedsKg: the instance lane reads through the emitted keyed read. */
  readonly instanceLaneNeedsKg: boolean;
  unitInstanceRef(unionId: string, tag: number): string;
  /** Records a closure entry symbol as a name-table WRAPPER row (SCR_FNK_ADAPTER): its name is the wrapped function's, read at run time. */
  noteAdapterEntry(sym: string): void;
  /** The two-array key table one record shape's WIDE lane projects
   * through — `@sc_kgk_<shapeId>` (the NUL-terminated key bytes) and
   * `@sc_kgl_<shapeId>` (their lengths), interned once per shape. The C
   * lane's own `sc_kgk_`/`sc_kgl_` pair, same prefix on purpose: a shape
   * table can never collide with `dynClassDesc`'s `sc_dcl_<n>`, on either
   * lane. Only reached with a kind-gate dial ON; off, nothing asks for
   * one and no global is emitted. */
  recWideTable(shapeId: string, fields: readonly { name: string }[]): { keys: string; lens: string };
  /** `@sc_kgf_<shapeId>`: one byte per declared member, 1 where the member's type is a function (or may hold one) - the table
   * scr_dyn_rec_from_jsval_fn reads an engine function through as the method of its receiver. */
  recFnFlagTable(shapeId: string, flags: readonly boolean[]): string;
  /** `@`-ref of the interned SCR_DYN_OBJINST descriptor for a class. */
  dynClassDesc(className: string): string;
  /** Interns the descriptor of every boxable Error-rooted user class. */
  internErrorRootedDynClasses(): void;
  /** Registers one module-level constant (a boxed Map/Set's conversion
   * table, `@sc_mo_<n>`), emitted beside the other interned globals. */
  dynMapOpsGlobal(sym: string, body: string): void;
  /** The class's preorder interval and hierarchy membership — the same
   * numbers `instanceof` compares against. */
  classInterval(className: string): { pre: number; post: number };
  classvalCandidateObjs(className: string): { pre: number; sym: string }[];
  /** Every class carrying a run-time `%props` table whose BASE does not,
   * as the three things [[Get]] over a boxed instance needs: the `@`-ref
   * of its SCR_DYN_OBJINST descriptor, its struct spelling and the
   * field's GEP index. Hierarchy classes are INCLUDED: the box proves
   * itself through scr_dyn_objinst_ptr_of, which tests the instance's
   * run-time preorder position (read from its vtable, the same one
   * `instanceof` reads) against the descriptor's interval, so no answer
   * depends on the static type of the slot the value passed through. A
   * class whose base already has the field is skipped because the base's
   * interval covers it at the same index -- unreachable today, since the
   * frontend refuses a table on a class that has a subclass and every
   * table-carrying class is therefore a leaf. emit-walkers.ts's arm
   * carries the full reasoning and both lanes spell the gates once each. */
  classPropsTables(): { desc: string; struct: string; index: number }[];
  /** The class graph node one class name resolves to — what the shared
   * member-row decision (backend/dyn-members.ts) walks for the base
   * chain. */
  classMetaFor(className: string): DynMemberClass;
  /** The module's functions by IR name — the member rows name the
   * implementation each class actually has, and a dead-stripped body is
   * a row that is not there. */
  readonly fnByName: ReadonlyMap<string, IrFunction>;
  /** Marks a declared function as used as a value (its interned closure is emitted). */
  noteFnValue(name: string): void;
  /** The GEP index of a declared field inside the class's own struct
   * (the hierarchy prefix already counted). */
  classFieldGep(className: string, field: string): number;
  /** The hidden f64 half of a number-slot field (ir/num-slot.ts), or undefined. */
  numSlotHalfOf(className: string, field: string): string | undefined;
  narrowSlotOf(className: string, field: string): { def: IrClassDef; idx: number; cold?: { absent: boolean } } | undefined;
  /** The GEP index of a class's per-instance order record (-1 when its hierarchy has none). */
  classOrdGep(className: string): number;
}

/** Exact double literal (the emitter's f64Lit — the walkers' copy). */
function f64Lit(n: number): string {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, n);
  return `0x${[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

const FN_ATTRS = "#0";

/** i64 spelling of (SIZE_MAX - 9) / 10 — the canonical-index overflow
 * guard the C helpers compare against. */
const IDX_MAX_DIV10 = "1844674407370955160";

export class LlDyn {
  /** Counters for the per-class instance MEMBER TABLES: the wrappers
   * `sc_dclm_*` and the tables `sc_dclt_*` they fill. Plain counters and
   * not maps for the C twin's reason: a wrapper belongs to exactly one
   * (class, member) pair, so there is nothing to intern.
   * The names match the C lane's so a diff of the two TUs reads. */
  private classMemberFns = 0;
  private classMemberTbls = 0;
  private readonly dynMatchers = new Map<string, string>();
  private readonly dynBuilders = new Map<string, string>();
  /** The MERGED walkers (sc_da_), interned in their own map: a soft body
   * and a hard body for the same type are two functions, and one ordinal
   * space each keeps `sc_da_0` and `sc_dc_0` from meaning each other. */
  private readonly dynArmBuilders = new Map<string, string>();
  private readonly toDynFns = new Map<string, string>();
  private readonly dynFuncThunks = new Map<string, string>();
  private readonly dynFuncBoxes = new Map<string, string>();
  private readonly strandedDynFuncBoxes = new Map<string, string>();
  private readonly dynFuncAdapters = new Map<string, string>();
  private readonly promiseDynAdapters = new Map<string, string>();
  private dynToStrFn: string | null = null;
  private caughtToDynFn: string | null = null;
  /** The kind-gate dials, from backend/kindgate.ts — the SAME module the
   * C emitter reads. Read once, at construction, exactly as CEmitter
   * reads them, so a dial flipped mid-compile cannot make the two lanes
   * answer differently. */
  private readonly kindgateDials = readKindgateDials();
  /** Emitted function definitions, in interning order. */
  readonly defs: string[] = [];

  constructor(private readonly host: DynHost) {}
  private get namer(): HelperNamer {
    return this.host.namer;
  }

  /** The value LLVM type of a dynCheck result / toDyn operand for `t`. */
  private valTy(t: IrType): string {
    // procStream is the scalar fd double (emitter.ts valTy), not a pointer.
    return t.kind === "f64" || t.kind === "procStream" ? "double" : t.kind === "bool" ? "i1" : "ptr";
  }

  /* ── dyn node plumbing ─────────────────────────────────────────────── */

  /** Loads a dyn node's kind tag (i32 at +8). */
  private kindOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const k = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 8 ; ->kind`);
    B.line(`${k} = load i32, ptr ${p}`);
    return k;
  }

  /** Loads the 8-byte payload slot at +16 as the given LLVM type. */
  private payloadOf(B: BlockBuilder, d: string, ty: "double" | "ptr" | "i64"): string {
    const p = B.tmp();
    const v = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v`);
    B.line(`${v} = load ${ty}, ptr ${p}`);
    return v;
  }

  /** Loads v.b (i8 at +16) as i1. */
  private boolOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const raw = B.tmp();
    const b = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v.b`);
    B.line(`${raw} = load i8, ptr ${p}`);
    B.line(`${b} = trunc i8 ${raw} to i1`);
    return b;
  }

  /** Loads v.arr/v.obj length (i64 at +16). */
  private lenOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const n = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v.arr.len`);
    const w = B.tmp();
    B.line(`${w} = load i32, ptr ${p}`);
    B.line(`${n} = zext i32 ${w} to i64`);
    return n;
  }

  /** Loads v.arr.items / v.obj.entries (ptr at +24 — len and cap are
   * uint32 now, so the buffer sits one word earlier than it did). */
  private itemsOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const it = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 24 ; ->v.arr.items`);
    B.line(`${it} = load ptr, ptr ${p}`);
    return it;
  }

  /** Loads items[i] (borrowed ScrDyn *). */
  private itemAt(B: BlockBuilder, items: string, i: string): string {
    const p = B.tmp();
    const e = B.tmp();
    B.line(`${p} = getelementptr inbounds ptr, ptr ${items}, i64 ${i}`);
    B.line(`${e} = load ptr, ptr ${p}`);
    return e;
  }

  /** Object entry field addresses: entries + i*DYN_ENTRY_SIZE (+0 key, +DYN_ENTRY_KEYLEN_OFF key_len, +DYN_ENTRY_VALUE_OFF value; the
   * two flag bits share the word at +12). The member's VALUE is not loaded here: only the match walk reads it inline (entryValue), and a
   * convert walk hands the entry to the runtime (scr_dyn_obj_entry_read), so an inline value load there was dead.
   *
   * `key_len` is a 32-bit field, not a 64-bit one: ScrDynEntry spends the other four bytes on two one-bit flags (a literal key stored
   * by pointer and never freed, a non-owning value). This and entryValue are the ONLY places in this backend that read the entry layout. */
  private entryAt(B: BlockBuilder, entries: string, i: string): { key: string; keyLen: string; base: string } {
    const off = B.tmp();
    const base = B.tmp();
    B.line(`${off} = mul i64 ${i}, ${DYN_ENTRY_SIZE} ; sizeof(ScrDynEntry)`);
    B.line(`${base} = getelementptr inbounds i8, ptr ${entries}, i64 ${off}`);
    const key = B.tmp();
    B.line(`${key} = load ptr, ptr ${base}`);
    const klp = B.tmp();
    const keyLen = B.tmp();
    B.line(`${klp} = getelementptr inbounds i8, ptr ${base}, i64 ${DYN_ENTRY_KEYLEN_OFF}`);
    const keyLen32 = B.tmp();
    B.line(`${keyLen32} = load i32, ptr ${klp} ; ScrDynEntry.key_len is 32-bit`);
    B.line(`${keyLen} = zext i32 ${keyLen32} to i64`);
    return { key, keyLen, base };
  }

  /** The (borrowed) value of the entry at `base`. */
  private entryValue(B: BlockBuilder, base: string): string {
    const vp = B.tmp();
    const value = B.tmp();
    B.line(`${vp} = getelementptr inbounds i8, ptr ${base}, i64 ${DYN_ENTRY_VALUE_OFF}`);
    B.line(`${value} = load ptr, ptr ${vp} ; ScrDynEntry.value`);
    return value;
  }

  /** An ScrStr's (len, data) pair — len via the %ScrStr header (a u32,
   * widened to i64 for every consumer), data the flexible tail at +12. */
  private strParts(B: BlockBuilder, s: string): { len: string; data: string } {
    const lp = B.tmp();
    const rawLen = B.tmp();
    const len = B.tmp();
    const data = B.tmp();
    B.line(`${lp} = getelementptr inbounds %ScrStr, ptr ${s}, i64 0, i32 1`);
    B.line(`${rawLen} = load i32, ptr ${lp}`);
    B.line(`${len} = zext i32 ${rawLen} to i64`);
    B.line(`${data} = getelementptr inbounds i8, ptr ${s}, i64 12 ; ->data`);
    return { len, data };
  }

  /** `call ptr @scr_dyn_retain_v(x)` (+1; immortals skip). */
  private retainDyn(B: BlockBuilder, x: string): string {
    this.host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_dyn_retain_v(ptr ${x})`);
    return t;
  }

  /** THE immortal undefined dyn value (borrowed — retain to own). */
  private undef(B: BlockBuilder): string {
    this.host.declare(`declare ptr @scr_dyn_undefined()`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_dyn_undefined()`);
    return t;
  }

  /** scr_dyn_obj_get with a compile-time key: borrowed member or null. */
  private objGetLit(B: BlockBuilder, d: string, key: string): string {
    this.host.declare(`declare ptr @scr_dyn_obj_get(ptr, ptr, i64)`);
    const t = B.tmp();
    const len = Buffer.byteLength(key, "utf8");
    B.line(`${t} = call ptr @scr_dyn_obj_get(ptr ${d}, ptr ${this.host.cstr(key)}, i64 ${len}) ; .${key}`);
    return t;
  }

  /** The record walkers' member read: JS's [[Get]] minus accessors — own
   * data, else the prototype chain. The C backend's walkers call the same
   * runtime symbol, so the two lanes cannot disagree about where a member
   * lives — the split that scr_dyn_obj_key_get already prevents for the
   * keyed read. objGetLit stays, for the own-only readers. */
  private keyOp(key: string | LlKeyOp): LlKeyOp {
    return typeof key === "string" ? { ptr: this.host.cstr(key), len: String(Buffer.byteLength(key, "utf8")) } : key;
  }

  private dataGetLit(B: BlockBuilder, d: string, key: string | LlKeyOp): string {
    this.host.declare(`declare ptr @scr_dyn_obj_data_get(ptr, ptr, i64)`);
    const t = B.tmp();
    const k = this.keyOp(key);
    B.line(`${t} = call ptr @scr_dyn_obj_data_get(ptr ${d}, ptr ${k.ptr}, i64 ${k.len}) ; .${typeof key === "string" ? key : "member"}`);
    return t;
  }

  /** scriptc's INTERNAL-SLOT read: the `slots` table and nothing else —
   * no own-data walk, no prototype, no accessor probe, because a slot is
   * not a property. Borrowed, NULL when the receiver carries none. Both
   * lanes call the same runtime symbol, so neither can decide on its own
   * where an internal cell lives. */
  private slotGetLit(B: BlockBuilder, d: string, key: string): string {
    this.host.declare(`declare ptr @scr_dyn_obj_slot_get(ptr, ptr, i64)`);
    const t = B.tmp();
    const len = Buffer.byteLength(key, "utf8");
    B.line(`${t} = call ptr @scr_dyn_obj_slot_get(ptr ${d}, ptr ${this.host.cstr(key)}, i64 ${len}) ; slot ${key}`);
    return t;
  }

  /** Stamp field `key`'s bit in the record's hidden own-key mask when the
   * SOURCE object carries it as an own, enumerable member — the .ll twin
   * of emit-walkers.ts's `if (scr_dyn_obj_get(...)) r->sc_own[b] |= bit;`.
   * scr_dyn_obj_get is the member table alone: the prototype chain is what
   * the mask exists to exclude, and the hidden table's non-enumerable own
   * properties are not Object.keys answers either.
   *
   * There is NO '%'-spelling test here, and there used to be. An INTERNAL
   * SLOT leaves the builder's loop before this call (internalSlotFields),
   * so a field that reaches this line is a KEY however it is spelled —
   * including a user's own "%dtype", whose bit the record-to-dyn walker
   * reads. The builder and the walker have to ask internalSlotFields the
   * SAME question: a key the builder skips and the walker masks is demoted
   * to the prototype on every crossing, silently. */
  private stampOwnBit(B: BlockBuilder, shape: IrRecordShape, key: string | LlKeyOp, d: string, r: string, own?: { byte: string; bit: string } | null): void {
    // `own` undefined: the unrolled member, asked of the shape by its key; an object or null: a table loop's own-mask operands (null = this run owns none).
    const mb = own === undefined ? maskKeyBit(shape, key as string) : null;
    const bit = own !== undefined ? own : mb ? { byte: String(mb.byte), bit: String(mb.bit) } : null;
    if (!bit) return;
    this.host.declare(`declare ptr @scr_dyn_obj_get(ptr, ptr, i64)`);
    const k = this.keyOp(key);
    const g = B.tmp();
    B.line(`${g} = call ptr @scr_dyn_obj_get(ptr ${d}, ptr ${k.ptr}, i64 ${k.len}) ; own .${typeof key === "string" ? key : "member"}`);
    const has = B.tmp();
    B.line(`${has} = icmp ne ptr ${g}, null`);
    const lSet = B.newLabel("own.s");
    const lEnd = B.newLabel("own.e");
    B.condBr(has, lSet, lEnd);
    B.startBlock(lSet);
    const mp = B.tmp();
    B.line(
      `${mp} = getelementptr inbounds %${mangleRecordStruct(shape.id)}, ptr ${r}, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 ${bit.byte}`,
    );
    const mv = B.tmp();
    B.line(`${mv} = load i8, ptr ${mp}`);
    const mo = B.tmp();
    B.line(`${mo} = or i8 ${mv}, ${bit.bit}`);
    B.line(`store i8 ${mo}, ptr ${mp}`);
    B.br(lEnd);
    B.startBlock(lEnd);
  }

  /** The record BUILDER's read for a field that can hold a function:
   * the same walk, +1, an INHERITED callable bound to the receiver. */
  private memberGetLit(B: BlockBuilder, d: string, key: string | LlKeyOp): string {
    this.host.declare(`declare ptr @scr_dyn_obj_member_get(ptr, ptr, i64)`);
    const t = B.tmp();
    const k = this.keyOp(key);
    B.line(`${t} = call ptr @scr_dyn_obj_member_get(ptr ${d}, ptr ${k.ptr}, i64 ${k.len}) ; .${typeof key === "string" ? key : "member"}`);
    return t;
  }

  /** Can a record FIELD of this type end up holding a callable? Only such
   * a field takes the binding (+1) read; see emit-walkers.ts. */
  private mayHoldFunc(t: IrType): boolean {
    if (t.kind === "func") return true;
    if (t.kind === "union") {
      const def = this.host.unionsById.get(t.unionId);
      return def ? def.arms.some((a) => a.kind === "func") : false;
    }
    return false;
  }

  /** Appends an ScrStr's bytes into a ScrJsonBuf (walkers' putScrStr). */
  private putScrStr(B: BlockBuilder, buf: string, s: string): void {
    this.host.declare(`declare void @scr_jb_putc(ptr, i8)`);
    const { len, data } = this.strParts(B, s);
    const jSlot = B.slot();
    B.entryAllocas.push(`${jSlot} = alloca i64`);
    B.line(`store i64 0, ptr ${jSlot}`);
    const lc = B.newLabel("dps.c");
    const lb = B.newLabel("dps.b");
    const le = B.newLabel("dps.e");
    B.br(lc);
    B.startBlock(lc);
    const j = B.tmp();
    const cont = B.tmp();
    B.line(`${j} = load i64, ptr ${jSlot}`);
    B.line(`${cont} = icmp ult i64 ${j}, ${len}`);
    B.condBr(cont, lb, le);
    B.startBlock(lb);
    const cp = B.tmp();
    const c = B.tmp();
    B.line(`${cp} = getelementptr inbounds i8, ptr ${data}, i64 ${j}`);
    B.line(`${c} = load i8, ptr ${cp}`);
    B.line(`call void @scr_jb_putc(ptr ${buf}, i8 ${c})`);
    const j2 = B.tmp();
    B.line(`${j2} = add i64 ${j}, 1`);
    B.line(`store i64 ${j2}, ptr ${jSlot}`);
    B.br(lc);
    B.startBlock(le);
  }

  private puts(B: BlockBuilder, buf: string, text: string): void {
    this.host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr ${this.host.cstr(text)}) ; ${JSON.stringify(text)}`);
  }

  /** An i64 counting loop: emits header/body, calls `body(i)`, closes.
   * The body must not terminate its final block. */
  private i64Loop(B: BlockBuilder, hint: string, limit: string, body: (i: string, brNext: () => void, next: string) => void): void {
    const iSlot = B.slot();
    B.entryAllocas.push(`${iSlot} = alloca i64`);
    B.line(`store i64 0, ptr ${iSlot}`);
    const lc = B.newLabel(`${hint}.c`);
    const lb = B.newLabel(`${hint}.b`);
    const ln = B.newLabel(`${hint}.n`);
    const le = B.newLabel(`${hint}.e`);
    B.br(lc);
    B.startBlock(lc);
    const i = B.tmp();
    const cont = B.tmp();
    B.line(`${i} = load i64, ptr ${iSlot}`);
    B.line(`${cont} = icmp ult i64 ${i}, ${limit}`);
    B.condBr(cont, lb, le);
    B.startBlock(lb);
    body(i, () => B.br(ln), ln);
    B.br(ln);
    B.startBlock(ln);
    const i2 = B.tmp();
    B.line(`${i2} = add i64 ${i}, 1`);
    B.line(`store i64 ${i2}, ptr ${iSlot}`);
    B.br(lc);
    B.startBlock(le);
  }

  /** Emit the standard in-helper pending check: on a pending exception
   * run `cleanup` and return `dummy`. */
  private pendingBail(B: BlockBuilder, hint: string, cleanup: () => void, dummy: string): void {
    this.host.declare(`declare zeroext i1 @scr_exc_pending()`);
    const p = B.tmp();
    B.line(`${p} = call zeroext i1 @scr_exc_pending()`);
    const lu = B.newLabel(`${hint}.u`);
    const lk = B.newLabel(`${hint}.k`);
    B.condBr(p, lu, lk);
    B.startBlock(lu);
    cleanup();
    B.terminate(`ret ${dummy}`);
    B.startBlock(lk);
  }

  /* ── dynDesc (ported verbatim — pure strings) ──────────────────────── */

  /** Short human description of a dynCheck target for error messages. */
  dynDesc(t: IrType): string {
    switch (t.kind) {
      case "f64":
        return "number";
      case "string":
        return "string";
      case "bool":
        return "boolean";
      case "record":
        return this.host.recordsById.get(t.shapeId)?.tuple ? "array" : "object";
      case "array":
        return "array";
      case "nullT":
        return "null";
      case "undefinedT":
        return "undefined";
      case "dyn":
        return "unknown";
      case "bytes":
        return "Uint8Array";
      case "bigint":
        return "bigint";
      case "object":
        return t.className.replace(/^%/, "");
      case "classval":
        return `typeof ${t.className.replace(/^%/, "")}`;
      case "union": {
        const def = this.host.unionsById.get(t.unionId);
        if (!def) throw new Error(`llvm emitter bug: dynDesc of unknown union ${t.unionId}`);
        return def.arms.map((a) => this.dynDesc(a)).join(" | ");
      }
      case "func":
        return "function";
      // A union ARM no dyn value can be (dynNeverArm), named for the refusal
      // text of the union it sits in.
      case "date":
        return "Date";
      case "opaque":
        return t.name;
      // "expected Map at $.ids, got Set" — the C emitter's arm
      // (emit-walkers.ts's dynDesc), which has carried these two words
      // since before a Map could reach a dynCheck target at all.
      case "map":
        return "Map";
      case "set":
        return "Set";
      default: {
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) return h.cls;
        throw new Error(`llvm emitter bug: dynDesc of non-JSON type ${t.kind}`);
      }
    }
  }

  /* ── dynMatchHelper (emit-walkers.ts, ported) ──────────────────────── */

  /** `sc_dm_<n>(ptr d) -> i1` — does this dyn fit T? Never throws. */
  dynMatchHelper(t: IrType): string {
    const key = typeKey(t);
    const existing = this.dynMatchers.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_dm", key, this.dynMatchers.size);
    this.dynMatchers.set(key, name);
    const B = new BlockBuilder();
    const kindIs = (k: number): void => {
      const kd = this.kindOf(B, "%d");
      const r = B.tmp();
      B.line(`${r} = icmp eq i32 ${kd}, ${k}`);
      B.terminate(`ret i1 ${r}`);
    };
    switch (t.kind) {
      case "f64":
        kindIs(DK.NUM);
        break;
      case "string": {
        // The C twin's note: a TextEncoder/TextDecoder box is a string
        // slot's value too.
        const kd = this.kindOf(B, "%d");
        const isStr = B.tmp();
        B.line(`${isStr} = icmp eq i32 ${kd}, ${DK.STR}`);
        const lYes = B.newLabel("dm.sy");
        const lNo = B.newLabel("dm.sn");
        B.condBr(isStr, lYes, lNo);
        B.startBlock(lYes);
        B.terminate(`ret i1 true`);
        B.startBlock(lNo);
        this.host.declare(`declare zeroext i1 @scr_dyn_is_textcodec(ptr)`);
        const tc = B.tmp();
        B.line(`${tc} = call zeroext i1 @scr_dyn_is_textcodec(ptr %d)`);
        B.terminate(`ret i1 ${tc}`);
        break;
      }
      case "bool":
        kindIs(DK.BOOL);
        break;
      case "nullT":
        kindIs(DK.NULL);
        break;
      case "undefinedT":
        kindIs(DK.UNDEF);
        break;
      case "opaque": {
        // The Blob arm (the C twin's case).
        this.host.declare(`declare zeroext i1 @scr_dyn_is_blob(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_is_blob(ptr %d)`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "dyn":
        // An `unknown` target: every dyn value fits, undefined included.
        B.terminate(`ret i1 true`);
        break;
      case "bigint":
        // A KIND test — bigint is its own kind, so nothing else wears
        // the tag. The C twin's note has the argument.
        kindIs(DK.BIG);
        break;
      case "bytes": {
        // A KIND test, sound because `u8` and `buf` are two kinds — the
        // C twin's note has the argument.
        const bk = DYN_BYTES_KINDS.get(t.elem);
        if (!bk) throw new Error(`llvm emitter bug: dynMatch of bytes<${t.elem}>`);
        if (t.elem === "buf") {
          kindIs(DK[bk.dk]);
          break;
        }
        // The element test, the C twin's scr_dyn_bytes_is: SCR_DYN_BYTES
        // carries every view kind, so the kind alone is not the answer.
        this.host.declare(`declare zeroext i1 @scr_dyn_bytes_is(ptr, i32)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_bytes_is(ptr %d, i32 ${BYTES_ELEM_NUM[t.elem]})`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "record": {
        const shape = this.host.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`llvm emitter bug: dynCheck of unknown shape ${t.shapeId}`);
        const fail = B.newLabel("dm.f");
        const kd = this.kindOf(B, "%d");
        // A tuple matches a JSON ARRAY of EXACTLY its arity, positionally.
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const isArr = B.tmp();
          B.line(`${isArr} = icmp eq i32 ${kd}, ${DK.ARR}`);
          const l1 = B.newLabel("dm.a");
          B.condBr(isArr, l1, fail);
          B.startBlock(l1);
          const len = this.lenOf(B, "%d");
          const lenOk = B.tmp();
          B.line(`${lenOk} = icmp eq i64 ${len}, ${byIndex.length}`);
          const l2 = B.newLabel("dm.l");
          B.condBr(lenOk, l2, fail);
          B.startBlock(l2);
          const items = this.itemsOf(B, "%d");
          for (const [i, f] of byIndex.entries()) {
            const e = this.itemAt(B, items, `${i}`);
            const m = B.tmp();
            B.line(`${m} = call zeroext i1 @${this.dynMatchHelper(f.type)}(ptr ${e})`);
            const ln = B.newLabel("dm.i");
            B.condBr(m, ln, fail);
            B.startBlock(ln);
          }
          B.terminate(`ret i1 true`);
          B.startBlock(fail);
          B.terminate(`ret i1 false`);
          break;
        }
        const isObj = B.tmp();
        B.line(`${isObj} = icmp eq i32 ${kd}, ${DK.OBJ}`);
        const l0 = B.newLabel("dm.o");
        B.condBr(isObj, l0, fail);
        B.startBlock(l0);
        // dyn ('unknown') fields match ANY value, present or missing.
        const matchInternal = new Set(internalSlotFields(shape));
        for (const f of shape.fields) {
          if (f.type.kind === "dyn") continue;
          // An INTERNAL SLOT is not a key, so the predicate asks the slot
          // table — emit-walkers.ts's row exactly, and the same
          // internalSlotFields answer, so the lanes cannot disagree about
          // which values are of this shape.
          if (matchInternal.has(f.name)) {
            const ms = this.slotGetLit(B, "%d", slotStorageKey(shape, f.name));
            const hasS = B.tmp();
            B.line(`${hasS} = icmp ne ptr ${ms}, null`);
            const lS = B.newLabel("dm.s");
            B.condBr(hasS, lS, fail);
            B.startBlock(lS);
            const okS = B.tmp();
            B.line(`${okS} = call zeroext i1 @${this.dynMatchHelper(f.type)}(ptr ${ms})`);
            const lSn = B.newLabel("dm.sn");
            B.condBr(okS, lSn, fail);
            B.startBlock(lSn);
            continue;
          }
          const m = this.dataGetLit(B, "%d", f.name);
          const has = B.tmp();
          B.line(`${has} = icmp ne ptr ${m}, null`);
          const lTest = B.newLabel("dm.t");
          const lNext = B.newLabel("dm.n");
          if (this.host.undefinedArmTag(f.type) >= 0) {
            // Optional-flavored field: a MISSING key is the undefined arm
            // (a match); a PRESENT key must fit the union as usual.
            B.condBr(has, lTest, lNext);
          } else {
            B.condBr(has, lTest, fail);
          }
          B.startBlock(lTest);
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @${this.dynMatchHelper(f.type)}(ptr ${m})`);
          B.condBr(ok, lNext, fail);
          B.startBlock(lNext);
        }
        // Index-signature shapes: UNDECLARED keys must fit the overflow
        // value type. A dyn value type accepts anything.
        if (shape.indexValue && shape.indexValue.kind !== "dyn") {
          this.host.declare(`declare i32 @memcmp(ptr, ptr, i64)`);
          const n = this.lenOf(B, "%d");
          const entries = this.itemsOf(B, "%d");
          this.i64Loop(B, "dm.ov", n, (i, brNext) => {
            const ent = this.entryAt(B, entries, i);
            // Skip declared keys.
            for (const f of shape.fields) {
              const klen = Buffer.byteLength(f.name, "utf8");
              const lenEq = B.tmp();
              B.line(`${lenEq} = icmp eq i64 ${ent.keyLen}, ${klen}`);
              const lCmp = B.newLabel("dm.kc");
              const lNo = B.newLabel("dm.kn");
              B.condBr(lenEq, lCmp, lNo);
              B.startBlock(lCmp);
              const c = B.tmp();
              const same = B.tmp();
              B.line(`${c} = call i32 @memcmp(ptr ${ent.key}, ptr ${this.host.cstr(f.name)}, i64 ${klen}) ; ${f.name}`);
              B.line(`${same} = icmp eq i32 ${c}, 0`);
              const lNo2 = B.newLabel("dm.kn");
              const skip = B.newLabel("dm.ks");
              B.condBr(same, skip, lNo2);
              B.startBlock(skip);
              brNext();
              B.startBlock(lNo2);
              B.br(lNo);
              B.startBlock(lNo);
            }
            const ok = B.tmp();
            B.line(`${ok} = call zeroext i1 @${this.dynMatchHelper(shape.indexValue!)}(ptr ${this.entryValue(B, ent.base)})`);
            const lOk = B.newLabel("dm.vo");
            B.condBr(ok, lOk, fail);
            B.startBlock(lOk);
          });
        }
        B.terminate(`ret i1 true`);
        B.startBlock(fail);
        B.terminate(`ret i1 false`);
        break;
      }
      case "array": {
        const m = this.dynMatchHelper(t.elem);
        const fail = B.newLabel("dm.f");
        const kd = this.kindOf(B, "%d");
        const isArr = B.tmp();
        B.line(`${isArr} = icmp eq i32 ${kd}, ${DK.ARR}`);
        const l0 = B.newLabel("dm.a");
        B.condBr(isArr, l0, fail);
        B.startBlock(l0);
        const n = this.lenOf(B, "%d");
        const items = this.itemsOf(B, "%d");
        this.i64Loop(B, "dm.el", n, (i) => {
          const e = this.itemAt(B, items, i);
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @${m}(ptr ${e})`);
          const lOk = B.newLabel("dm.eo");
          B.condBr(ok, lOk, fail);
          B.startBlock(lOk);
        });
        B.terminate(`ret i1 true`);
        B.startBlock(fail);
        B.terminate(`ret i1 false`);
        break;
      }
      case "union": {
        const def = this.host.unionsById.get(t.unionId);
        if (!def) throw new Error(`llvm emitter bug: dynCheck of unknown union ${t.unionId}`);
        // Arms in canonical order; any full match answers true.
        const yes = B.newLabel("dm.y");
        for (const arm of [...def.arms].sort((a, b) => Number(isBlobArm(a)) - Number(isBlobArm(b)))) {
          // An arm no dyn value can be (dynNeverArm) has nothing to match.
          if (dynNeverArm(arm)) continue;
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @${this.dynMatchHelper(arm)}(ptr %d)`);
          const ln = B.newLabel("dm.n");
          B.condBr(ok, yes, ln);
          B.startBlock(ln);
        }
        B.terminate(`ret i1 false`);
        B.startBlock(yes);
        B.terminate(`ret i1 true`);
        break;
      }
      case "func": {
        // The FUNCTION leaf: the dyn function box carries the interned
        // typeKey it was boxed FROM, so the exact signature IS the match
        // test (emit-walkers.ts's func case, ported — the reasoning for
        // being narrower than the builder lives there).
        const fail = B.newLabel("dm.f");
        const kd = this.kindOf(B, "%d");
        const isFn = B.tmp();
        B.line(`${isFn} = icmp eq i32 ${kd}, ${DK.FUNC}`);
        const l0 = B.newLabel("dm.fn");
        B.condBr(isFn, l0, fail);
        B.startBlock(l0);
        this.host.declare(`declare i32 @strcmp(ptr, ptr)`);
        const sig = B.tmp();
        const cmp = B.tmp();
        const same = B.tmp();
        this.host.declare(`declare ptr @scr_dyn_fn_sig_of(ptr)`);
        B.line(`${sig} = call ptr @scr_dyn_fn_sig_of(ptr %d) ; ->v.fn.sig`);
        B.line(`${cmp} = call i32 @strcmp(ptr ${sig}, ptr ${this.host.cstr(key)})`);
        B.line(`${same} = icmp eq i32 ${cmp}, 0`);
        B.terminate(`ret i1 ${same}`);
        B.startBlock(fail);
        B.terminate(`ret i1 false`);
        break;
      }
      case "object": {
        // %Error keeps the checked-dynamic tree's ERROR ENCODING, so it
        // gets scr_dyn_is_error_encoding rather than an interval — EXACTLY
        // the test the dynCheck builder above performs, so match and check
        // ask the same question and no arm matched here can fail to build.
        // The C walker's arm, and now literally the same runtime call
        // rather than the same open-coded key lookup written twice per
        // lane. (Before the nested %Error leaf was admitted,
        // classInterval("%Error") was unreachable and untested; a
        // predicate that admits the leaf without this arm trades a fence
        // for an emitter crash.)
        // The ROOT matches on the marker; a SUBCLASS matches on the
        // identity cache's preorder interval — dynErrorClassKind states
        // why that is exact and why %DOMException stays out. The C
        // walker's arm, call for call.
        {
          const errKind = dynErrorClassKind(t.className);
          if (errKind !== null) {
            const has = B.tmp();
            if (errKind === 0) {
              this.host.declare(`declare zeroext i1 @scr_dyn_is_error_value(ptr)`);
              B.line(`${has} = call zeroext i1 @scr_dyn_is_error_value(ptr %d)`);
            } else {
              this.host.declare(`declare zeroext i1 @scr_dyn_err_instanceof(ptr, double)`);
              B.line(`${has} = call zeroext i1 @scr_dyn_err_instanceof(ptr %d, double ${errKind}.0)`);
            }
            B.terminate(`ret i1 ${has}`);
            break;
          }
        }
        // "Is this dyn an instance of C?" — the same preorder-interval
        // test `x instanceof C` compiles to, run inside the runtime helper
        // so both lanes ask it exactly once. The C walker's arm.
        this.host.declare(`declare zeroext i1 @scr_dyn_objinst_is(ptr, i64, i64)`);
        this.host.dynClassDesc(t.className); // interned even when only matched
        const iv = this.host.classInterval(t.className);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_objinst_is(ptr %d, i64 ${iv.pre}, i64 ${iv.post})`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "classval": {
        // "Is this dyn a declared class's VALUE of this type?" -- the C walker's arm: the descriptor's
        // preorder position against the candidates (the class and its same-ABI descendants).
        this.host.declare(`declare i64 @scr_dyn_classval_pre(ptr)`);
        const cands = this.host.classvalCandidateObjs(t.className);
        const p = B.tmp();
        B.line(`${p} = call i64 @scr_dyn_classval_pre(ptr %d)`);
        let acc = "false";
        for (const c of cands) {
          const q = B.tmp();
          B.line(`${q} = icmp eq i64 ${p}, ${c.pre}`);
          const o = B.tmp();
          B.line(`${o} = or i1 ${acc}, ${q}`);
          acc = o;
        }
        B.terminate(`ret i1 ${acc}`);
        break;
      }
      case "map":
      case "set": {
        // "Is this dyn a Map/Set of exactly THIS type?" — the interned
        // typeKey strcmp, run inside the runtime helper so both lanes ask
        // it exactly once. The C walker's arm, and the func arm's
        // argument: a kind test alone cannot tell a Map<string,number>
        // from a Set<string>, because ScrMap names no IR type and the two
        // are the identical scr_map_new call.
        this.host.declare(`declare zeroext i1 @scr_dyn_map_is(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_map_is(ptr %d, ptr ${this.host.cstr(key)})`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      default: {
        // A runtime HANDLE leaf (Symbol, Date, ...): the tag test, the C
        // walker's arm.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          this.host.declare(`declare zeroext i1 @scr_dyn_handle_is(ptr, i32)`);
          const r = B.tmp();
          B.line(`${r} = call zeroext i1 @scr_dyn_handle_is(ptr %d, i32 ${dynHandleTagNum(t.kind)})`);
          B.terminate(`ret i1 ${r}`);
          break;
        }
        throw new LlvmUnsupportedError(`dynMatch:${t.kind}`);
      }
    }
    this.defs.push(
      `define internal zeroext i1 @${name}(ptr %d) ${FN_ATTRS} { ; matches ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** `sc_dlit_<n>(ptr d) -> i1` — the STRING-LITERAL DISCRIMINANT
   * predicate for one union arm (emit-walkers.ts's dynLitHelper, ported):
   * does this dyn hold exactly the strings the arm pins? Never throws,
   * builds nothing, and reads the same scr_dyn_obj_data_get walk the
   * match predicate uses. Interned by the (field, value) pairs, not by a
   * typeKey — the constraint belongs to an ARM, not to a type. */
  dynLitHelper(lits: Record<string, string[]>): string {
    const names = Object.keys(lits).sort();
    const pairs = names.map((n) => [n, lits[n]]);
    const memoKey = `%dlit:${JSON.stringify(pairs)}`;
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = this.namer.name("sc_dlit", memoKey, this.dynBuilders.size);
    this.dynBuilders.set(memoKey, name);
    this.host.declare(`declare i32 @memcmp(ptr, ptr, i64)`);
    const B = new BlockBuilder();
    const fail = B.newLabel("dl.f");
    const kd = this.kindOf(B, "%d");
    const isObj = B.tmp();
    B.line(`${isObj} = icmp eq i32 ${kd}, ${DK.OBJ}`);
    const l0 = B.newLabel("dl.o");
    B.condBr(isObj, l0, fail);
    B.startBlock(l0);
    for (const n of names) {
      const vs = lits[n];
      if (vs === undefined || vs.length === 0) continue;
      const m = this.dataGetLit(B, "%d", n);
      const has = B.tmp();
      B.line(`${has} = icmp ne ptr ${m}, null`);
      const lHas = B.newLabel("dl.h");
      B.condBr(has, lHas, fail);
      B.startBlock(lHas);
      const mk = this.kindOf(B, m);
      const isStr = B.tmp();
      B.line(`${isStr} = icmp eq i32 ${mk}, ${DK.STR}`);
      const lStr = B.newLabel("dl.s");
      B.condBr(isStr, lStr, fail);
      B.startBlock(lStr);
      const s = this.payloadOf(B, m, "ptr");
      const lenp = B.tmp();
      const rawLen = B.tmp();
      const len = B.tmp();
      B.line(`${lenp} = getelementptr inbounds i8, ptr ${s}, i64 4 ; ScrStr->len`);
      B.line(`${rawLen} = load i32, ptr ${lenp}`);
      B.line(`${len} = zext i32 ${rawLen} to i64`);
      const datap = B.tmp();
      B.line(`${datap} = getelementptr inbounds i8, ptr ${s}, i64 12 ; ScrStr->data`);
      // SET membership: one length-and-memcmp per member of the arm's own
      // value set, any hit continuing to the next field. The C twin's
      // `||` chain, spelled as blocks.
      const lField = B.newLabel("dl.n");
      vs.forEach((v, vi) => {
        const vlen = Buffer.byteLength(v, "utf8");
        const lenOk = B.tmp();
        B.line(`${lenOk} = icmp eq i64 ${len}, ${vlen}`);
        const lCmp = B.newLabel("dl.c");
        const lElse = B.newLabel("dl.e");
        B.condBr(lenOk, lCmp, lElse);
        B.startBlock(lCmp);
        const c = B.tmp();
        const same = B.tmp();
        B.line(`${c} = call i32 @memcmp(ptr ${datap}, ptr ${this.host.cstr(v)}, i64 ${vlen}) ; ${n}`);
        B.line(`${same} = icmp eq i32 ${c}, 0`);
        B.condBr(same, lField, lElse);
        B.startBlock(lElse);
        if (vi === vs.length - 1) B.br(fail);
      });
      B.startBlock(lField);
    }
    B.terminate(`ret i1 true`);
    B.startBlock(fail);
    B.terminate(`ret i1 false`);
    // A line comment ends at the newline, and JSON.stringify escapes
    // every newline in a literal — but not a stray carriage return in
    // the source spelling, so both are removed before the note is used.
    const note = JSON.stringify(pairs).replace(/[\r\n]/g, " ");
    this.defs.push(
      `define internal zeroext i1 @${name}(ptr %d) ${FN_ATTRS} { ; pins ${note}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── dynCheckHelper (emit-walkers.ts, ported) ──────────────────────── */

  /** `sc_dc_<n>(ptr d, ptr path) -> T` — validate the checked-dynamic tree against T and
   * BUILD the typed value (+1), or throw the catchable path-annotated
   * TypeError and return a dummy with the pending flag set. */
  /** The converters of a live view of an array of UNIONS (ScrDynElemOps, the C twin is viewElemOpsC): `null` when the
   * union cannot be both boxed and checked, else the global holding { box, fits, unbox }. */
  private viewElemOps(arr: IrType): string {
    if (arr.kind !== "array" || arr.elem.kind !== "union") return "null";
    const u = arr.elem;
    const getRec = (id: string) => this.host.recordsById.get(id);
    const getUni = (id: string) => this.host.unionsById.get(id);
    if (!canConvertToDyn(u, getRec, getUni) || !canDynCheckTo(u, getRec, getUni)) return "null";
    const key = typeKey(u);
    const memo = this.viewElemOpsNames.get(key);
    if (memo !== undefined) return `@${memo}`;
    const name = this.namer.name("sc_velem", key, this.viewElemOpsNames.size);
    this.viewElemOpsNames.set(key, name);
    const box = this.toDynHelper(u);
    const fits = this.dynMatchHelper(u);
    const check = this.dynCheckHelper(u);
    this.defs.push(
      `define internal ptr @${name}_unbox(ptr %d) ${FN_ATTRS} {`,
      `  %r = call ptr @${check}(ptr %d, ptr null)`,
      `  ret ptr %r`,
      `}`,
      `@${name} = internal constant { ptr, ptr, ptr } { ptr @${box}, ptr @${fits}, ptr @${name}_unbox } ; live view of ${key}[]`,
      ``,
    );
    return `@${name}`;
  }
  private readonly viewElemOpsNames = new Map<string, string>();

  /** The sync of a VIEW's snapshot (recordViewSync; the C twin is viewSyncHelper): read the object again with the
   * checked builder and exchange the fresh contents in. Emitted once per shape. */
  viewSyncHelper(shapeId: string): string {
    const memo = this.viewSyncNames.get(shapeId);
    if (memo !== undefined) return memo;
    const name = this.namer.name("sc_vsync", shapeId, this.viewSyncNames.size);
    this.viewSyncNames.set(shapeId, name);
    const host = this.host;
    const shape = host.recordsById.get(shapeId)!;
    const struct = mangleRecordStruct(shapeId);
    const dc = this.dynCheckHelper({ kind: "record", shapeId });
    host.declare(`declare void @scr_rec_swap_body(ptr, ptr, i64)`);
    host.declare(`declare zeroext i1 @scr_recsrc_is(ptr)`);
    const fill: string[] = [];
    if (shape.indexValue?.kind === "dyn") {
      host.declare(`declare zeroext i1 @scr_dyn_view_lazy(ptr)`);
      host.declare(`declare void @scr_dyn_view_fill(ptr, ptr, ptr, ptr, i64)`);
      let tables = "ptr null, ptr null";
      const count = shape.fields.length;
      if (count > 0) {
        const keys = host.addGlobal("sc_vk", (sym) => `@${sym} = internal constant [${count} x ptr] [${shape.fields.map((f) => `ptr ${host.cstr(f.name)}`).join(", ")}]`);
        const lens = host.addGlobal("sc_vl", (sym) => `@${sym} = internal constant [${count} x i32] [${shape.fields.map((f) => `i32 ${Buffer.byteLength(f.name, "utf8")}`).join(", ")}]`);
        tables = `ptr ${keys}, ptr ${lens}`;
      }
      fill.push(
        `  %lz = call zeroext i1 @scr_dyn_view_lazy(ptr %v)`,
        `  br i1 %lz, label %fill, label %filled`,
        `fill:`,
        `  %op = getelementptr inbounds %${struct}, ptr %r, i64 0, i32 ${shape.fields.length + 1}`,
        `  %om = load ptr, ptr %op`,
        `  call void @scr_dyn_view_fill(ptr %om, ptr %v, ${tables}, i64 ${count})`,
        `  br label %filled`,
        `filled:`,
      );
    }
    this.defs.push(
      `define internal void @${name}(ptr %r) ${FN_ATTRS} { ; refresh the view's snapshot of ${shapeId}`,
      `  %vp = getelementptr inbounds %${struct}, ptr %r, i64 0, i32 ${viewSlotIndex(shape)}`,
      `  %v = load ptr, ptr %vp`,
      `  %isv0 = icmp ne ptr %v, null`,
      `  br i1 %isv0, label %chk, label %done`,
      `chk:`,
      `  %isrs = call zeroext i1 @scr_recsrc_is(ptr %v)`,
      `  br i1 %isrs, label %done, label %go`,
      `go:`,
      `  %t = call ptr @${dc}(ptr %v, ptr null)`,
      `  %tn = icmp eq ptr %t, null`,
      `  br i1 %tn, label %done, label %swap`,
      `swap:`,
      `  call void @scr_rec_swap_body(ptr %r, ptr %t, i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 1) to i64))`,
      ...fill,
      `  call void @${mangleRecordRelease(shapeId)}(ptr %t)`,
      `  br label %done`,
      `done:`,
      `  ret void`,
      `}`,
      ``,
    );
    return name;
  }
  private readonly viewSyncNames = new Map<string, string>();

  /** emit-walkers.ts edgesC's twin. */
  private recSrcEdges(name: string, srcT: IrType, from: IrRecordShape | undefined, to: IrRecordShape, conv: readonly { field: string; fn: string }[]): void {
    const host = this.host;
    const traced = (t: IrType): boolean => (t.kind === "record" && host.tracedShapes.has(`record:${t.shapeId}`)) || (t.kind === "object" && host.tracedShapes.has(`object:${t.className}`));
    const held = [
      { at: -1, t: srcT },
      ...conv.map((c) => ({ at: to.fields.findIndex((f) => f.name === c.field), t: from!.fields.find((f) => f.name === c.field)!.type })),
    ];
    const body = (keep: boolean, act: (v: string) => string): string[] =>
      held.filter((h) => traced(h.t) === keep).flatMap((h, i) => [
        ...(h.at < 0
          ? [`  %a${i} = getelementptr inbounds { i64, ptr, ptr, ptr }, ptr %r, i64 0, i32 1`]
          : [`  %n${i}p = getelementptr inbounds { i64, ptr, ptr, ptr }, ptr %r, i64 0, i32 3`, `  %n${i} = load ptr, ptr %n${i}p`, `  %a${i} = getelementptr inbounds ptr, ptr %n${i}, i64 ${h.at}`]),
        `  %v${i} = load ptr, ptr %a${i}`,
        `  %z${i} = icmp eq ptr %v${i}, null`,
        `  br i1 %z${i}, label %d${i}, label %c${i}`,
        `c${i}:`,
        keep ? act(`%v${i}`) : `  call void ${vAdapters(host, h.t).release}(ptr %v${i})`,
        `  br label %d${i}`,
        `d${i}:`,
      ]);
    this.defs.push(
      `define internal void @${name}_edges(ptr %r, ptr %visit, ptr %ctx) ${FN_ATTRS} {`,
      ...body(true, (v) => `  call void %visit(ptr ${v}, ptr %ctx)`),
      `  ret void`,
      `}`,
      `define internal void @${name}_gcdrop(ptr %r) ${FN_ATTRS} {`,
      ...body(false, () => ""),
      `  ret void`,
      `}`,
    );
  }

  /** The refresh and drop functions of a pair's converted fields (emit-walkers.ts convertersC's twin). ScrRecSrc is { rc, src, map, seen }. */
  private recSrcConverters(name: string, st: string, from: IrRecordShape, to: IrRecordShape, conv: readonly { field: string; fn: string }[]): void {
    const host = this.host;
    const rows = conv.map((c) => {
      const idx = to.fields.findIndex((f) => f.name === c.field);
      const at = from.fields.findIndex((f) => f.name === c.field);
      return { c, idx, at: at + 1, s: vAdapters(host, from.fields[at]!.type), d: vAdapters(host, to.fields[idx]!.type), self: vAdapters(host, { kind: "record", shapeId: from.id }) };
    });
    const seenOf = (out: string, idx: number): string[] => [
      `  ${out}p = getelementptr inbounds ptr, ptr %seen, i64 ${idx}`,
      `  ${out} = load ptr, ptr ${out}p`,
    ];
    const releaseIf = (v: string, release: string, tag: string): string[] => [
      `  %${tag}n = icmp eq ptr ${v}, null`,
      `  br i1 %${tag}n, label %${tag}done, label %${tag}rel`,
      `${tag}rel:`,
      `  call void ${release}(ptr ${v})`,
      `  br label %${tag}done`,
      `${tag}done:`,
    ];
    this.defs.push(
      `define internal void @${name}_refresh(ptr %rs, i64 %idx, ptr %own) ${FN_ATTRS} {`,
      `  %sp = getelementptr inbounds { i64, ptr, ptr, ptr }, ptr %rs, i64 0, i32 1`,
      `  %s = load ptr, ptr %sp`,
      `  %np = getelementptr inbounds { i64, ptr, ptr, ptr }, ptr %rs, i64 0, i32 3`,
      `  %seen = load ptr, ptr %np`,
      `  switch i64 %idx, label %out [ ${rows.map((r) => `i64 ${r.idx}, label %f${r.idx}`).join(" ")} ]`,
      ...rows.flatMap(({ c, idx, at, s, d, self }) => [
        `f${idx}:`,
        `  %cp${idx} = getelementptr inbounds %${st}, ptr %s, i64 0, i32 ${at}`,
        `  %cur${idx} = load ptr, ptr %cp${idx}`,
        ...seenOf(`%was${idx}`, idx),
        `  %same${idx} = icmp eq ptr %cur${idx}, %was${idx}`,
        `  br i1 %same${idx}, label %out, label %conv${idx}`,
        `conv${idx}:`,
        `  %in${idx} = call ptr ${self.retain}(ptr %s)`,
        `  %v${idx} = call ptr @${mangleFunction(c.fn)}(ptr %in${idx})`,
        `  %old${idx} = load ptr, ptr %own`,
        `  store ptr %v${idx}, ptr %own`,
        `  %null${idx} = icmp eq ptr %cur${idx}, null`,
        `  br i1 %null${idx}, label %keep${idx}, label %ret${idx}`,
        `ret${idx}:`,
        `  %kept${idx} = call ptr ${s.retain}(ptr %cur${idx})`,
        `  br label %keep${idx}`,
        `keep${idx}:`,
        `  store ptr %cur${idx}, ptr %was${idx}p`,
        ...releaseIf(`%old${idx}`, d.release, `o${idx}`),
        ...releaseIf(`%was${idx}`, s.release, `w${idx}`),
        `  br label %out`,
      ]),
      `out:`,
      `  ret void`,
      `}`,
      `define internal void @${name}_drop(ptr %seen) ${FN_ATTRS} {`,
      ...rows.flatMap(({ idx, s }) => [...seenOf(`%was${idx}`, idx), ...releaseIf(`%was${idx}`, s.release, `w${idx}`)]),
      `  ret void`,
      `}`,
    );
  }

  /** STRUCT VIEW (emit-walkers.ts recSrcMapC's twin): the static ScrRecSrcMap of the pair (source shape -> target shape). */
  recSrcMap(srcShapeId: string, shapeId: string, fills: readonly { field: string; fn: string }[] = []): string {
    const key = `${srcShapeId}->${shapeId}`;
    const memo = this.recSrcMapNames.get(key);
    if (memo !== undefined) return memo;
    const name = this.namer.name("sc_rsm", key, this.recSrcMapNames.size);
    this.recSrcMapNames.set(key, name);
    const host = this.host;
    // A CLASS source ("%class:<Name>", emit-walkers.ts recSrcMapC's twin): the instance struct's data fields, -1 for a method slot.
    const classSrc = srcShapeId.startsWith("%class:") ? srcShapeId.slice(7) : undefined;
    const classMeta = classSrc !== undefined ? host.classMetaFor(classSrc) : undefined;
    const from = classSrc === undefined ? host.recordsById.get(srcShapeId) : undefined;
    const to = host.recordsById.get(shapeId);
    if ((classSrc === undefined && !from) || (classSrc !== undefined && classMeta === undefined) || !to) throw new Error(`llvm emitter bug: struct view over unknown shapes ${key}`);
    const st = classSrc !== undefined ? mangleClassStruct(classSrc) : mangleRecordStruct(srcShapeId);
    const srcT: IrType = classSrc !== undefined ? { kind: "object", className: classSrc } : { kind: "record", shapeId: srcShapeId };
    const { retain, release } = vAdapters(host, srcT);
    const boxable = canConvertToDyn(srcT, (id) => host.recordsById.get(id), (id) => host.unionsById.get(id));
    const conv = boxable ? this.toDynHelper(srcT) : "";
    host.declare(`declare ptr @scr_dyn_origin_mark(ptr, ptr, ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_origin_mark_t(ptr, ptr, ptr, ptr, ptr)`);
    const offOf = (idx: number): string => `i64 ptrtoint (ptr getelementptr inbounds (%${st}, ptr null, i64 0, i32 ${idx}) to i64)`;
    const offs = to.fields.map((f) => {
      if (classMeta !== undefined) {
        if (!classMeta.def.fields.some((x) => x.name === f.name)) return "i64 -1";
        return offOf(classFieldIndex(classMeta as unknown as LlClassMeta, f.name).index);
      }
      const i = from!.fields.findIndex((x) => x.name === f.name);
      if (i < 0) throw new Error(`llvm emitter bug: struct view field ${f.name} missing from ${srcShapeId}`);
      return fills.some((c) => c.field === f.name) ? "i64 -1" : offOf(i + 1);
    });
    if (fills.length > 0 && from !== undefined) this.recSrcConverters(name, st, from, to, fills);
    this.recSrcEdges(name, srcT, from, to, fills);
    const bits = to.fields.map((f) => (from === undefined ? null : maskKeyBit(from, f.name)));
    const n = to.fields.length;
    const ownOff = from !== undefined && from.ownmask === true ? offOf(ownMaskSlotIndex(from)) : "i64 -1";
    this.defs.push(
      `@${name}_off = internal constant [${Math.max(n, 1)} x i64] [${n === 0 ? "i64 0" : offs.map((o) => o).join(", ")}]`,
      `@${name}_ob = internal constant [${Math.max(n, 1)} x i8] [${n === 0 ? "i8 0" : bits.map((x) => `i8 ${x ? x.byte : 0}`).join(", ")}]`,
      `@${name}_obit = internal constant [${Math.max(n, 1)} x i8] [${n === 0 ? "i8 0" : bits.map((x) => `i8 ${x ? x.bit : 0}`).join(", ")}]`,
      ...(boxable ? [
        `define internal ptr @${name}_snap(ptr %p) ${FN_ATTRS} {`,
        `  %r = call ptr @${conv}(ptr %p)`,
        `  ret ptr %r`,
        `}`,
        `define internal ptr @${name}_cross(ptr %p) ${FN_ATTRS} {`,
        `  %t = call ptr @${conv}(ptr %p)`,
        `  %m = call ptr @scr_dyn_origin_mark${(srcT.kind === "record" && host.tracedShapes.has(`record:${srcT.shapeId}`)) || (srcT.kind === "object" && host.tracedShapes.has(`object:${srcT.className}`)) ? "_t" : ""}(ptr %t, ptr %p, ptr ${host.cstr(typeKey(srcT))}, ptr ${retain}, ptr ${release})`,
        `  ret ptr %m`,
        `}`,
      ] : []),
      `@${name} = internal constant { i64, ptr, i64, ptr, ptr, ptr, ptr, ptr, ptr, ptr, ptr, ptr, ptr } { i64 ${n}, ptr @${name}_off, ${ownOff}, ptr @${name}_ob, ptr @${name}_obit, ptr ${retain}, ptr ${release}, ptr ${boxable ? `@${name}_snap` : "null"}, ptr ${boxable ? `@${name}_cross` : "null"}, ptr ${fills.length > 0 ? `@${name}_refresh` : "null"}, ptr ${fills.length > 0 ? `@${name}_drop` : "null"}, ptr @${name}_edges, ptr @${name}_gcdrop }`,
      `define internal ptr @${name}_view(ptr %p) ${FN_ATTRS} { ; the one view of this source in this shape`,
      `  %f = call ptr @scr_recsrc_find(ptr %p, ptr @${name})`,
      `  %has = icmp ne ptr %f, null`,
      `  br i1 %has, label %reuse, label %make`,
      `reuse:`,
      `  %rr = call ptr ${vAdapters(host, { kind: "record", shapeId }).retain}(ptr %f)`,
      `  ret ptr %rr`,
      `make:`,
      `  %r = call ptr @${mangleRecordNew(shapeId)}()`,
      `  %box = call ptr @scr_recsrc_box(ptr %p, ptr @${name})`,
      `  %vp = getelementptr inbounds %${mangleRecordStruct(shapeId)}, ptr %r, i64 0, i32 ${viewSlotIndex(to)}`,
      `  store ptr %box, ptr %vp`,
      `  call void @scr_recsrc_register(ptr %r, ptr %p, ptr @${name})`,
      `  ret ptr %r`,
      `}`,
      ``,
    );
    host.declare(`declare ptr @scr_recsrc_find(ptr, ptr)`);
    host.declare(`declare ptr @scr_recsrc_box(ptr, ptr)`);
    host.declare(`declare void @scr_recsrc_register(ptr, ptr, ptr)`);
    return name;
  }
  private readonly recSrcMapNames = new Map<string, string>();

  /** scr_dyn_origin_mark over an array crossing - with the converters a union-element array carries. */
  originMarkCall(B: BlockBuilder, t: IrType, conv: string, obj: string, retain: string, release: string, own = false): string {
    const host = this.host;
    const m = B.tmp();
    const sfx = own ? "_own" : "";
    if (t.kind === "array" && t.elem.kind === "union") {
      host.declare(`declare ptr @scr_dyn_origin_mark_elem${sfx}(ptr, ptr, ptr, ptr, ptr, ptr)`);
      B.line(`${m} = call ptr @scr_dyn_origin_mark_elem${sfx}(ptr ${conv}, ptr ${obj}, ptr ${host.cstr(typeKey(t))}, ptr ${retain}, ptr ${release}, ptr ${this.viewElemOps(t)})`);
      return m;
    }
    // An origin that is a cycle node (a record or class of a traced shape) is flagged at birth, so the collector follows the copy -> origin edge.
    const traced = (t.kind === "record" && host.tracedShapes.has(`record:${t.shapeId}`)) || (t.kind === "object" && host.tracedShapes.has(`object:${t.className}`));
    const fn = `scr_dyn_origin_mark${traced ? "_t" : sfx}`;
    host.declare(`declare ptr @${fn}(ptr, ptr, ptr, ptr, ptr)`);
    B.line(`${m} = call ptr @${fn}(ptr ${conv}, ptr ${obj}, ptr ${host.cstr(typeKey(t))}, ptr ${retain}, ptr ${release})`);
    return m;
  }

  dynCheckHelper(t: IrType): string {
    const key = typeKey(t);
    const existing = this.dynBuilders.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_dc", key, this.dynBuilders.size);
    this.dynBuilders.set(key, name);
    const B = new BlockBuilder();
    this.dynWalkerBody(t, name, B, false);
    const retTy = this.valTy(t);
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(ptr %d, ptr %path) ${FN_ATTRS} { ; check ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** The C twin's instanceViewLines test: `%d` is a boxed class instance (`isInst`) or was built by a constructor function. */
  private takesViewNow(B: BlockBuilder, isInst: string): string {
    this.host.declare(`declare zeroext i1 @scr_dyn_is_ctor_instance(ptr)`);
    const ctor = B.tmp();
    B.line(`${ctor} = call zeroext i1 @scr_dyn_is_ctor_instance(ptr %d)`);
    const either = B.tmp();
    B.line(`${either} = or i1 ${isInst}, ${ctor}`);
    return either;
  }

  /** The C twin's instanceViewLines: ends the current block by returning the view of `%d`. */
  private emitInstanceView(B: BlockBuilder, t: IrType & { kind: "record" }, shape: IrRecordShape): void {
    const host = this.host;
    const struct = mangleRecordStruct(t.shapeId);
    B.line(`%rl = call ptr @${mangleRecordNew(t.shapeId)}()`);
    const vlp = B.tmp();
    B.line(`${vlp} = getelementptr inbounds %${struct}, ptr %rl, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
    B.line(`store ptr ${this.retainDyn(B, "%d")}, ptr ${vlp}`);
    if (shape.tostr) {
      host.declare(`declare ptr @scr_dyn_tostr_closure(ptr)`);
      const ts = B.tmp();
      const tsp = B.tmp();
      B.line(`${ts} = call ptr @scr_dyn_tostr_closure(ptr %d)`);
      B.line(`${tsp} = getelementptr inbounds %${struct}, ptr %rl, i64 0, i32 ${toStrSlotIndex(shape)}`);
      B.line(`store ptr ${ts}, ptr ${tsp}`);
    }
    // the own-key mask of the C twin (instanceViewLines): a presence test on this record never reaches an empty slot
    if (shape.ownmask === true && this.host.presenceShapes.has(t.shapeId)) {
      host.declare(`declare void @scr_dyn_inst_own_mask(ptr, ptr, i64, ptr)`);
      const names = shape.fields.map((f) => (maskKeyBit(shape, f.name) ? f.name : "")).join("\0");
      const mp = B.tmp();
      B.line(`${mp} = getelementptr inbounds %${struct}, ptr %rl, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 0`);
      B.line(`call void @scr_dyn_inst_own_mask(ptr %d, ptr ${host.cstr(names)}, i64 ${shape.fields.length}, ptr ${mp})`);
    }
    if (shape.canon === true) {
      host.declare(`declare ptr @scr_dynview_canon(ptr, ptr, ptr, i64, i64, ptr, ptr)`);
      const lcv = B.tmp();
      const lvv = B.tmp();
      B.line(`${lvv} = load ptr, ptr ${vlp}`);
      B.line(`${lcv} = call ptr @scr_dynview_canon(ptr %rl, ptr ${lvv}, ptr @${mangleRecordRelease(t.shapeId)}, i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 1) to i64), i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 0, i32 ${viewSlotIndex(shape)}) to i64), ptr @${mangleRecordRetain(t.shapeId)}, ptr @${mangleRecordRelease(t.shapeId)})`);
      B.terminate(`ret ptr ${lcv}`);
    } else {
      B.terminate(`ret ptr %rl`);
    }
  }

  /** The emitted ARM walker for one union-arm type — the MERGE of the
   * match predicate and the checked builder into ONE function:
   * `sc_da_<n>(ptr d, ptr path, ptr ok) -> T`, with `ok` a `ptr` to the
   * caller's `i1` flag. The C lane's dynArmHelper, ported; its comment
   * carries the full argument and this one only records the differences
   * a reader of the IR needs.
   *
   * It walks the value ONCE. A type mismatch stores `false` through `ok`
   * and returns the dummy WITHOUT touching the exception cell, so the
   * union simply tries the next arm; a success returns the built value
   * (+1) with `ok` untouched (the caller stores `true` before the call).
   * A HARD failure reached through the two paths that still have one
   * stores `false` as well and leaves the exception pending, so ONE test
   * at the call site separates "next arm" from "propagate".
   *
   * The decision it makes is the MATCHER's, statement for statement, and
   * not the builder's — a func arm keeps the exact-signature strcmp, a
   * REQUIRED record member is the data read alone, an OPTIONAL member
   * keeps both halves including the accessor's throw, and a member that
   * may hold a FUNCTION keeps its matcher call because
   * scr_dyn_obj_member_get hands an inherited method back BOUND. */
  /** Whether the checked cast of this record shape takes a class instance as a view of it, reading nothing at the cast. */
  private takesInstanceView(shape: IrRecordShape): boolean {
    return (
      shape.tuple !== true &&
      kindgateInstanceLane(shape, this.host.usesInstanceRecordLane) !== null &&
      shape.view === true &&
      shape.indexValue === undefined &&
      !shape.fields.some((f) => this.mayHoldFunc(f.type))
    );
  }

  dynArmHelper(t: IrType, wantSole = false): string {
    const sole = wantSole && soleArmReachesView(t, this.host.recordsById, this.host.unionsById, (s) => this.takesInstanceView(s));
    const key = sole ? `${typeKey(t)} sole` : typeKey(t);
    const existing = this.dynArmBuilders.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_da", key, this.dynArmBuilders.size);
    this.dynArmBuilders.set(key, name);
    const B = new BlockBuilder();
    const retTy = this.valTy(t);
    if (sole && t.kind === "record") {
      // The C twin's sole record walker: the instance view, or the ordinary walker.
      const plain = this.dynArmHelper(t);
      const isInst = B.tmp();
      B.line(`${isInst} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DK.OBJINST}`);
      const lView = B.newLabel("dcr.vl");
      const lPlain = B.newLabel("dcr.ve");
      B.condBr(this.takesViewNow(B, isInst), lView, lPlain);
      B.startBlock(lView);
      this.emitInstanceView(B, t, this.host.recordsById.get(t.shapeId)!);
      B.startBlock(lPlain);
      const r = B.tmp();
      B.line(`${r} = call ${retTy} @${plain}(ptr %d, ptr %path, ptr %ok)`);
      B.terminate(`ret ${retTy} ${r}`);
    } else {
      this.dynWalkerBody(t, name, B, true, sole);
    }
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(ptr %d, ptr %path, ptr %ok) ${FN_ATTRS} { ; arm ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** The ONE body generator behind both walkers above. `soft` picks the
   * failure discipline and nothing else, so the hard form and the arm
   * form cannot drift from each other the way the matcher and the builder
   * could: a hard body refuses with the path-annotated catchable
   * TypeError (scr_dyn_check_fail), a soft one stores `false` through
   * `%ok` and returns. Every recursive edge follows the mode it is in. */
  private dynWalkerBody(t: IrType, name: string, B: BlockBuilder, soft: boolean, sole = false): void {
    const key = typeKey(t);
    const host = this.host;
    const retTy = this.valTy(t);
    const dummy = retTy === "double" ? `double ${f64Lit(0)}` : retTy === "i1" ? "i1 false" : "ptr null";
    host.declare(`declare void @scr_dyn_check_fail(ptr, ptr, ptr)`);
    const want = host.cstr(this.dynDesc(t));
    /** `*ok = false` — the soft body's whole failure vocabulary. */
    const notOk = (): void => {
      B.line(`store i1 false, ptr %ok`);
    };
    /** One refusal, in whichever discipline this body is emitted for. A
     * soft body plants no scr_dyn_check_fail because it plants no way to
     * die: it reports a miss and the caller tries its next arm. */
    const failRet = (cleanup?: () => void, wantX: string = want, valX = "%d", pathX = "%path"): void => {
      if (soft) notOk();
      else B.line(`call void @scr_dyn_check_fail(ptr ${pathX}, ptr ${wantX}, ptr ${valX})`);
      if (cleanup) cleanup();
      B.terminate(`ret ${dummy}`);
    };
    /** kind test with the standard fail path (got = %d). */
    const requireKind = (k: number, hint: string): void => {
      const kd = this.kindOf(B, "%d");
      const ok = B.tmp();
      B.line(`${ok} = icmp eq i32 ${kd}, ${k}`);
      const lo = B.newLabel(`${hint}.k`);
      const lf = B.newLabel(`${hint}.f`);
      B.condBr(ok, lo, lf);
      B.startBlock(lf);
      failRet();
      B.startBlock(lo);
    };
    /** THE ORIGIN RECOVERY — emit-walkers.ts's `originRecover`, asked at
     * the identical point of the array and record builders.
     *
     * When this dyn value is a boundary COPY of a live static object of
     * exactly this type, the object itself is the answer, so identity, a
     * write in either direction and a write made through the original
     * since the crossing all agree with Node. A miss — no origin, a
     * different static type, a parsed value — falls through to the fresh
     * build that has always happened, so this refuses nothing and can
     * redden nothing.
     *
     * Both lanes spell it because both lanes emit their own builders; the
     * runtime call and the retain pair are the same in each, which is what
     * keeps the two from answering the same cast differently. */
    const originRecover = (hint: string): void => {
      const { retain } = vAdapters(host, t);
      host.declare(`declare ptr @scr_dyn_origin_take(ptr, ptr)`);
      // The `static_copy` byte, INLINE, with the call behind it — the C
      // twin's shape, and see its comment for the measurement: inlining the
      // test is strictly less work but is NOT what makes the miss path
      // cheap (the call and this form measure the same).
      //
      // Offset 14 is the third of ScrDyn's four flag bools, which sit in
      // the padding between `kind` (+8) and the payload union (+16);
      // `buffer` at +12 is already read exactly this way further down this
      // file, and `->v.arr.len` at +16 pins the union's start.
      const fp = B.tmp();
      const fb = B.tmp();
      const isc = B.tmp();
      B.line(`${fp} = getelementptr inbounds i8, ptr %d, i64 14 ; ->static_copy`);
      B.line(`${fb} = load i8, ptr ${fp}`);
      B.line(`${isc} = icmp ne i8 ${fb}, 0`);
      const lAsk = B.newLabel(`${hint}.mayorig`);
      const lMiss = B.newLabel(`${hint}.noorig`);
      B.condBr(isc, lAsk, lMiss);
      B.startBlock(lAsk);
      const o = B.tmp();
      B.line(`${o} = call ptr @scr_dyn_origin_take(ptr %d, ptr ${host.cstr(typeKey(t))})`);
      const hit = B.tmp();
      B.line(`${hit} = icmp ne ptr ${o}, null`);
      const lHit = B.newLabel(`${hint}.orig`);
      B.condBr(hit, lHit, lMiss);
      B.startBlock(lHit);
      const r = B.tmp();
      B.line(`${r} = call ptr ${retain}(ptr ${o})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lMiss);
    };
    /** A recursive edge, in this body's own mode. */
    const childC = (ct: IrType): string => (soft ? this.dynArmHelper(ct) : this.dynCheckHelper(ct));
    const childArg = soft ? ", ptr %ok" : "";
    /** After a recursive edge: a soft child reports BOTH failure kinds
     * through `*ok`, so one test covers the miss and the throw. */
    const afterChild = (hint: string, cleanup: () => void, dummyR: string): void => {
      if (!soft) {
        this.pendingBail(B, hint, cleanup, dummyR);
        return;
      }
      const o = B.tmp();
      B.line(`${o} = load i1, ptr %ok`);
      const lk = B.newLabel(`${hint}.k`);
      const lu = B.newLabel(`${hint}.u`);
      B.condBr(o, lk, lu);
      B.startBlock(lu);
      cleanup();
      B.terminate(`ret ${dummyR}`);
      B.startBlock(lk);
    };
    /** After a HARD edge inside a soft body (the optional-accessor and
     * may-hold-func paths): the throw is real and propagates, and `*ok`
     * carries it out so the caller needs one test, not two. */
    const afterHard = (hint: string, cleanup: () => void, dummyR: string): void => {
      host.declare(`declare zeroext i1 @scr_exc_pending()`);
      const p = B.tmp();
      B.line(`${p} = call zeroext i1 @scr_exc_pending()`);
      const lu = B.newLabel(`${hint}.u`);
      const lk = B.newLabel(`${hint}.k`);
      B.condBr(p, lu, lk);
      B.startBlock(lu);
      if (soft) notOk();
      cleanup();
      B.terminate(`ret ${dummyR}`);
      B.startBlock(lk);
    };
    /** The SOFT form's pre-test in front of a leaf whose refusal lives
     * inside a runtime unbox (bigint, ArrayBuffer, Map/Set, a class
     * interval): the match predicate's own test, verbatim, so the unbox
     * behind it can no longer fail. A no-op in the hard form, where the
     * unbox's own throw is the refusal. */
    const softPre = (hint: string, cond: () => string): void => {
      if (!soft) return;
      const c = cond();
      const lk = B.newLabel(`${hint}.k`);
      const lf = B.newLabel(`${hint}.f`);
      B.condBr(c, lk, lf);
      B.startBlock(lf);
      notOk();
      B.terminate(`ret ${dummy}`);
      B.startBlock(lk);
    };
    const kindEq = (k: number): string => {
      const kd = this.kindOf(B, "%d");
      const r = B.tmp();
      B.line(`${r} = icmp eq i32 ${kd}, ${k}`);
      return r;
    };
    switch (t.kind) {
      case "f64": {
        requireKind(DK.NUM, "dc");
        const v = this.payloadOf(B, "%d", "double");
        B.terminate(`ret double ${v}`);
        break;
      }
      case "bool": {
        requireKind(DK.BOOL, "dc");
        const v = this.boolOf(B, "%d");
        B.terminate(`ret i1 ${v}`);
        break;
      }
      case "string": {
        // A TextEncoder/TextDecoder box is a string slot's value (the C
        // walker's note): a plain string takes the inline path, anything
        // else asks scr_dyn_is_textcodec before the standard failure.
        const kd = this.kindOf(B, "%d");
        const isStr = B.tmp();
        B.line(`${isStr} = icmp eq i32 ${kd}, ${DK.STR}`);
        const lStr = B.newLabel("dcs.s");
        const lOther = B.newLabel("dcs.o");
        const lCodec = B.newLabel("dcs.c");
        const lFail = B.newLabel("dcs.f");
        B.condBr(isStr, lStr, lOther);
        B.startBlock(lOther);
        host.declare(`declare zeroext i1 @scr_dyn_is_textcodec(ptr)`);
        const tc = B.tmp();
        B.line(`${tc} = call zeroext i1 @scr_dyn_is_textcodec(ptr %d)`);
        B.condBr(tc, lCodec, lFail);
        B.startBlock(lFail);
        failRet();
        B.startBlock(lCodec);
        host.declare(`declare ptr @scr_dyn_str_value(ptr)`);
        host.declare(`declare ptr @scr_str_retain_v(ptr)`);
        const cv = B.tmp();
        const cr = B.tmp();
        B.line(`${cv} = call ptr @scr_dyn_str_value(ptr %d)`);
        B.line(`${cr} = call ptr @scr_str_retain_v(ptr ${cv})`);
        B.terminate(`ret ptr ${cr}`);
        B.startBlock(lStr);
        host.declare(`declare ptr @scr_str_retain_v(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_str_retain_v(ptr ${s})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "dyn": {
        // An `unknown` slot: the checked-dynamic tree subtree passes through as-is.
        const r = this.retainDyn(B, "%d");
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "opaque": {
        // The Blob arm: the value itself, retained (the C twin's case).
        host.declare(`declare zeroext i1 @scr_dyn_is_blob(ptr)`);
        const is = B.tmp();
        B.line(`${is} = call zeroext i1 @scr_dyn_is_blob(ptr %d)`);
        const lYes = B.newLabel("blob.y");
        const lNo = B.newLabel("blob.n");
        B.condBr(is, lYes, lNo);
        B.startBlock(lNo);
        failRet();
        B.startBlock(lYes);
        const r = this.retainDyn(B, "%d");
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bigint": {
        // `u as bigint`: the SAME digits back, retained. The runtime does
        // the kind check and the throw, so there is no requireKind here —
        // the ARRBUF arm's shape, and the C twin's note has the reason a
        // bigint shares rather than copies.
        softPre("dab", () => kindEq(DK.BIG));
        host.declare(`declare ptr @scr_dyn_big_unbox(ptr, ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_big_unbox(ptr %d, ptr %path, ptr ${want})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "map":
      case "set": {
        // `u as Map<K,V>`: the SAME ScrMap back, retained, after the
        // typeKey strcmp. The runtime does the kind check, the key check
        // and the throw, so there is no requireKind here — the ARRBUF and
        // bigint arms' shape, and the C twin carries the reasoning. In
        // the arm form the pre-test is the match predicate verbatim (a
        // kind test alone cannot tell a Map<string,number> from a
        // Set<string>, so the typeKey strcmp is part of it).
        softPre("dam", () => {
          host.declare(`declare zeroext i1 @scr_dyn_map_is(ptr, ptr)`);
          const r = B.tmp();
          B.line(`${r} = call zeroext i1 @scr_dyn_map_is(ptr %d, ptr ${host.cstr(key)})`);
          return r;
        });
        host.declare(`declare ptr @scr_dyn_map_unbox(ptr, ptr, ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_map_unbox(ptr %d, ptr ${host.cstr(key)}, ptr %path, ptr ${want})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bytes": {
        const bk = DYN_BYTES_KINDS.get(t.elem);
        if (!bk) throw new Error(`llvm emitter bug: dynCheck of bytes<${t.elem}>`);
        if (bk.dk === "ARRBUF") {
          // `u as ArrayBuffer`: the SAME payload back, retained. The
          // runtime does the kind check and the throw, so there is no
          // requireKind here — see the C twin.
          if (host.engineModule) {
            // An ENGINE ArrayBuffer: its bytes COPY out as a fresh native ArrayBuffer. The C twin's branch.
            host.declare(`declare i32 @scr_dyn_isl_bin(ptr)`);
            host.declare(`declare ptr @scr_dyn_isl_exit_bin(ptr)`);
            const bk2 = B.tmp();
            B.line(`${bk2} = call i32 @scr_dyn_isl_bin(ptr %d)`);
            const isB = B.tmp();
            B.line(`${isB} = icmp eq i32 ${bk2}, -2`);
            const lB = B.newLabel("dc.jb");
            const lNB = B.newLabel("dc.nb");
            B.condBr(isB, lB, lNB);
            B.startBlock(lB);
            const jb = B.tmp();
            B.line(`${jb} = call ptr @scr_dyn_isl_exit_bin(ptr %d)`);
            if (soft) {
              const nn = B.tmp();
              B.line(`${nn} = icmp ne ptr ${jb}, null`);
              B.line(`store i1 ${nn}, ptr %ok`);
            }
            B.terminate(`ret ptr ${jb}`);
            B.startBlock(lNB);
          }
          softPre("daa", () => kindEq(DK[bk.dk]));
          host.declare(`declare ptr @scr_dyn_arrbuf_unbox(ptr, ptr, ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_arrbuf_unbox(ptr %d, ptr %path, ptr ${want})`);
          B.terminate(`ret ptr ${r}`);
          break;
        }
        // An ENGINE Uint8Array (a value the embedded engine built): its bytes COPY out as a fresh native u8 value, the
        // boundary's aliasing stance. The C twin's branch.
        if (host.engineModule) {
          const u8 = t.elem === "u8";
          const exitFn = u8 ? "scr_dyn_isl_exit_u8" : "scr_dyn_isl_exit_bin";
          host.declare(`declare ptr @${exitFn}(ptr)`);
          const isU = B.tmp();
          if (u8) {
            host.declare(`declare zeroext i1 @scr_dyn_isl_is_u8(ptr)`);
            B.line(`${isU} = call zeroext i1 @scr_dyn_isl_is_u8(ptr %d)`);
          } else {
            host.declare(`declare i32 @scr_dyn_isl_bin(ptr)`);
            const bk3 = B.tmp();
            B.line(`${bk3} = call i32 @scr_dyn_isl_bin(ptr %d)`);
            B.line(`${isU} = icmp eq i32 ${bk3}, ${BYTES_ELEM_NUM[t.elem]}`);
          }
          const lU = B.newLabel("dc.ju");
          const lNU = B.newLabel("dc.nu");
          B.condBr(isU, lU, lNU);
          B.startBlock(lU);
          const ju = B.tmp();
          B.line(`${ju} = call ptr @${exitFn}(ptr %d)`);
          if (soft) {
            const nn = B.tmp();
            B.line(`${nn} = icmp ne ptr ${ju}, null`);
            B.line(`store i1 ${nn}, ptr %ok`);
          }
          B.terminate(`ret ptr ${ju}`);
          B.startBlock(lNU);
        }
        // `u as Uint8Array` / `u as Buffer`: kind check, then the SAME
        // payload back, retained. The C twin, verbatim, including the
        // dial: see bytesAliasOnExtract and the ARRBUF arm above.
        // The element test, the C twin's: a kind test alone would hand an
        // Int8Array box back as a Uint8Array.
        {
          host.declare(`declare zeroext i1 @scr_dyn_bytes_is(ptr, i32)`);
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @scr_dyn_bytes_is(ptr %d, i32 ${BYTES_ELEM_NUM[t.elem]})`);
          const lo = B.newLabel("dc.k");
          const lf = B.newLabel("dc.f");
          B.condBr(ok, lo, lf);
          B.startBlock(lf);
          failRet();
          B.startBlock(lo);
        }
        const ub = bytesAliasOnExtract() ? "scr_dyn_bytes_unbox" : "scr_dyn_bytes_copy_out";
        host.declare(`declare ptr @${ub}(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @${ub}(ptr %d)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "classval": {
        // The OUT direction of a declared class's VALUE: the class's immortal class object, picked by the
        // preorder position of the descriptor the function box carries. The C walker's arm.
        host.declare(`declare i64 @scr_dyn_classval_pre(ptr)`);
        const cands = host.classvalCandidateObjs(t.className);
        const p = B.tmp();
        B.line(`${p} = call i64 @scr_dyn_classval_pre(ptr %d)`);
        for (const c of cands) {
          const q = B.tmp();
          B.line(`${q} = icmp eq i64 ${p}, ${c.pre}`);
          const yes = B.newLabel("cv.y");
          const no = B.newLabel("cv.n");
          B.condBr(q, yes, no);
          B.startBlock(yes);
          B.terminate(`ret ptr @${c.sym}`);
          B.startBlock(no);
        }
        failRet();
        break;
      }
      case "object": {
        // The %Error extraction (an instanceof-Error narrow on unknown):
        // validate the checked-dynamic tree's error encoding — the reserved "%error" marker
        // caughtToDyn builds — and extract through the runtime's IDENTITY
        // CACHE (scr_error_from_dyn): a dyn error that came from a runtime
        // ScrError answers that very instance, so out-and-back crossings
        // compare reference-equal (the tracing suite's shape); alien
        // %error objects rebuild once and cache the pair. The C walker's
        // arm exactly.
        if (!isDynErrorClass(t.className)) {
          // The interval-checked REFERENCE unwrap: the same pointer back
          // (+1), so identity survives the round trip. The C walker's arm.
          host.declare(`declare ptr @scr_dyn_objinst_unbox(ptr, i64, i64, ptr, ptr)`);
          host.dynClassDesc(t.className); // interned even when only narrowed to
          const iv = host.classInterval(t.className);
          // The arm form's pre-test is the SAME preorder interval the
          // unwrap would have refused on — the match predicate verbatim.
          softPre("dao", () => {
            host.declare(`declare zeroext i1 @scr_dyn_objinst_is(ptr, i64, i64)`);
            const q = B.tmp();
            B.line(`${q} = call zeroext i1 @scr_dyn_objinst_is(ptr %d, i64 ${iv.pre}, i64 ${iv.post})`);
            return q;
          });
          const r = B.tmp();
          B.line(
            `${r} = call ptr @scr_dyn_objinst_unbox(ptr %d, i64 ${iv.pre}, i64 ${iv.post}, ` +
              `ptr %path, ptr ${want})`,
          );
          B.terminate(`ret ptr ${r}`);
          break;
        }
        // The ROOT validates the marker; a SUBCLASS validates the identity
        // cache's interval, which subsumes it (no cache entry, no class).
        // The extraction is the same call either way — every builtin error
        // shares the ScrError layout and the pointer that comes back is the
        // instance the value was built from.
        const errKind = dynErrorClassKind(t.className)!;
        const hasMarker = B.tmp();
        if (errKind === 0) {
          host.declare(`declare zeroext i1 @scr_dyn_is_error_value(ptr)`);
          B.line(`${hasMarker} = call zeroext i1 @scr_dyn_is_error_value(ptr %d)`);
        } else {
          host.declare(`declare zeroext i1 @scr_dyn_err_instanceof(ptr, double)`);
          B.line(`${hasMarker} = call zeroext i1 @scr_dyn_err_instanceof(ptr %d, double ${errKind}.0)`);
        }
        const lFail = B.newLabel("dce.f");
        const lGo = B.newLabel("dce.g");
        B.condBr(hasMarker, lGo, lFail);
        B.startBlock(lFail);
        failRet();
        B.startBlock(lGo);
        host.declare(`declare ptr @scr_error_from_dyn(ptr)`);
        const e = B.tmp();
        B.line(`${e} = call ptr @scr_error_from_dyn(ptr %d)`);
        B.terminate(`ret ptr ${e}`);
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`llvm emitter bug: dynCheck of unknown shape ${t.shapeId}`);
        const struct = mangleRecordStruct(t.shapeId);
        const fieldIndex = new Map(shape.fields.map((f, i) => [f.name, i + 1]));
        // The wide lane owns a PROJECTION that every exit has to release.
        // `releaseR` is the one spelling every early return already goes
        // through, so the release rides it rather than being repeated at
        // nine return sites and forgotten at the tenth — the C twin's
        // `projRel`, and the same reasoning. Null until the lane is
        // actually taken (a tuple shape returns above it), and the slot
        // holds NULL on the OBJ path, which scr_dyn_release tolerates.
        let projSlot: string | null = null;
        const releaseR = (): void => {
          B.line(`call void ${releaseSym(host, t)}(ptr %r0)`);
          if (projSlot !== null) {
            const p = B.tmp();
            B.line(`${p} = load ptr, ptr ${projSlot}`);
            B.line(`call void @scr_dyn_release(ptr ${p}) ; the wide lane's projection`);
          }
        };
        // One shared path node, restored per use (lives only during the
        // nested call).
        const pathSlot = "%dcp";
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const setPath = (keyText: string | null, index: string): void => {
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr ${keyText === null ? "null" : host.cstr(keyText)}, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store i64 ${index}, ptr ${ip}`);
        };
        const setPathKeyPtr = (keyPtr: string): void => {
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr ${keyPtr}, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store i64 0, ptr ${ip}`);
        };
        const storeInto = (fieldName: string, ft: IrType, value: string): void => {
          const idx = fieldIndex.get(fieldName)!;
          const p = B.tmp();
          B.line(`${p} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${idx} ; .${fieldName}`);
          if (llFieldType(ft) === "i8") {
            const z = B.tmp();
            B.line(`${z} = zext i1 ${value} to i8`);
            B.line(`store i8 ${z}, ptr ${p}`);
          } else {
            B.line(`store ${llFieldType(ft)} ${value}, ptr ${p}`);
          }
        };
        // Tuple targets: a JSON ARRAY of exactly the arity.
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const arityWant = host.cstr(`array of length ${byIndex.length}`);
          requireKind(DK.ARR, "dct");
          const len = this.lenOf(B, "%d");
          const lenOk = B.tmp();
          B.line(`${lenOk} = icmp eq i64 ${len}, ${byIndex.length}`);
          const lGo = B.newLabel("dct.g");
          const lAr = B.newLabel("dct.a");
          B.condBr(lenOk, lGo, lAr);
          B.startBlock(lAr);
          failRet(undefined, arityWant);
          B.startBlock(lGo);
          originRecover("dct");
          B.line(`%r0 = call ptr @${mangleRecordNew(t.shapeId)}()`);
          const items = this.itemsOf(B, "%d");
          byIndex.forEach((f, i) => {
            setPath(null, `${i}`);
            const e = this.itemAt(B, items, `${i}`);
            const v = B.tmp();
            B.line(`${v} = call ${this.valTy(f.type)} @${childC(f.type)}(ptr ${e}, ptr ${pathSlot}${childArg})`);
            storeInto(f.name, f.type, v);
            afterChild("dct", releaseR, "ptr null");
          });
          B.terminate(`ret ptr %r0`);
          break;
        }
        // The KIND GATE, and the WIDE LANE beside it — emit-walkers.ts's
        // record row, in IR, asking backend/kindgate.ts the identical
        // question at the identical point.
        //
        // WHICH DISCIPLINE THE LANE IS EMITTED IN IS THE WHOLE CONTROL,
        // and on this shape it is one boolean. Before the matcher and the
        // builder became one walk — on THIS lane as of `88f8646e`, on the
        // C lane a merge earlier — a union arm was picked by `sc_dm_` and
        // built by `sc_dc_`, so editing the builder's gate COULD NOT
        // reach arm selection. Now both come out of this generator and
        // `soft` is the only thing that separates them, so the same edit
        // reaches the arm decision unless it says not to. It says not to
        // in ONE place, `kindgateWideLane`, for both backends.
        //
        // Everything else about the gate is unchanged: still one
        // `record.kind` refusal in the hard body and none in the soft one,
        // still the same catchable path-annotated TypeError naming the
        // ORIGINAL receiver (the projection is not what failed), and a
        // shape that cannot take the lane meets the bare kind test.
        // Ahead of the kind gate and the wide lane both — the C twin's
        // placement, and for its reason: an origin is by construction an
        // OBJ copy of this exact shape, so neither has anything to decide
        // about it and a recovered record never pays for a projection it
        // would throw away.
        originRecover("dcr");
        // The C twin's host-object view: no declared member, so the view alone answers every key.
        if (!soft && shape.view === true && shape.fields.length === 0 && shape.indexValue !== undefined) {
          const kh = this.kindOf(B, "%d");
          const isH = B.tmp();
          B.line(`${isH} = icmp eq i32 ${kh}, ${DK.HANDLE}`);
          const lH = B.newLabel("dcr.hv");
          const lN = B.newLabel("dcr.hn");
          B.condBr(isH, lH, lN);
          B.startBlock(lH);
          B.line(`%rh = call ptr @${mangleRecordNew(t.shapeId)}()`);
          const vhp = B.tmp();
          B.line(`${vhp} = getelementptr inbounds %${struct}, ptr %rh, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
          B.line(`store ptr ${this.retainDyn(B, "%d")}, ptr ${vhp}`);
          B.terminate(`ret ptr %rh`);
          B.startBlock(lN);
        }
        let dRef = "%d";
        // THE INSTANCE LANE (kindgateInstanceLane), the C twin's `inst`: a boxed class
        // instance reads through the record type by KIND, ahead of the dial lane, in
        // both disciplines.
        const inst = kindgateInstanceLane(shape, host.usesInstanceRecordLane);
        const dialWide = kindgateWideLane(this.kindgateDials, soft, shape);
        const funcOnly = !dialWide && host.funcLaneShapes.has(t.shapeId) && kindgateFuncLane(soft, shape);
        const dial = dialWide || funcOnly;
        const jsv = kindgateJsvalLane(shape, host.engineModule);
        if (dial || inst || jsv) {
          const proj = dial ? this.recordWideHelper() : null;
          const tbl = shape.fields.length > 0 ? host.recWideTable(t.shapeId, shape.fields) : null;
          host.declare(`declare void @scr_dyn_release(ptr)`);
          projSlot = "%dckgp";
          const dSlot = "%dckgd";
          B.entryAllocas.push(`${projSlot} = alloca ptr`);
          B.entryAllocas.push(`${dSlot} = alloca ptr`);
          B.line(`store ptr null, ptr ${projSlot}`);
          B.line(`store ptr %d, ptr ${dSlot}`);
          const kd = this.kindOf(B, "%d");
          const isObj = B.tmp();
          B.line(`${isObj} = icmp eq i32 ${kd}, ${DK.OBJ}`);
          let gateOk = isObj;
          let isInst = "";
          if (inst) {
            isInst = B.tmp();
            const g = B.tmp();
            B.line(`${isInst} = icmp eq i32 ${kd}, ${DK.OBJINST}`);
            B.line(`${g} = or i1 ${gateOk}, ${isInst}`);
            gateOk = g;
          }
          let isJsv = "";
          if (jsv) {
            isJsv = B.tmp();
            const g = B.tmp();
            B.line(`${isJsv} = icmp eq i32 ${kd}, ${DK.JSVAL}`);
            B.line(`${g} = or i1 ${gateOk}, ${isJsv}`);
            gateOk = g;
          }
          if (dial) {
            const canWide = B.tmp();
            const g = B.tmp();
            if (funcOnly) B.line(`${canWide} = icmp eq i32 ${kd}, ${DK.FUNC}`);
            else B.line(`${canWide} = call zeroext i1 @sc_dyn_rec_wideable(ptr %d)`);
            B.line(`${g} = or i1 ${gateOk}, ${canWide}`);
            gateOk = g;
          }
          const lk = B.newLabel("dcr.k");
          const lf = B.newLabel("dcr.f");
          B.condBr(gateOk, lk, lf);
          B.startBlock(lf);
          failRet();
          B.startBlock(lk);
          // VIEW GRANT, INSTANCE RECEIVER (hard builder only) - emit-walkers.ts's row: the record is a view of
          // the instance and nothing is read at the cast (a getter runs at each READ of the member).
          if (!soft && this.takesInstanceView(shape)) {
            const lLazy = B.newLabel("dcr.vl");
            const lEager = B.newLabel("dcr.ve");
            B.condBr(this.takesViewNow(B, isInst), lLazy, lEager);
            B.startBlock(lLazy);
            this.emitInstanceView(B, t, shape);
            B.startBlock(lEager);
          }
          const lObj = B.newLabel("dcr.wo");
          const lWide = B.newLabel("dcr.ww");
          const lJoin = B.newLabel("dcr.wj");
          B.condBr(isObj, lObj, lWide);
          B.startBlock(lWide);
          const pSlot = "%dckgq";
          B.entryAllocas.push(`${pSlot} = alloca ptr`);
          const callInst = (): void => {
            host.declare(
              `declare ptr @scr_dyn_rec_wide_inst(ptr, ptr, ptr, i64, i1 zeroext, ptr)`,
            );
            const kgFn = host.instanceLaneNeedsKg ? `@${this.dynKeyGetHelper()}` : "null";
            const pi = B.tmp();
            B.line(
              `${pi} = call ptr @scr_dyn_rec_wide_inst(ptr %d, ptr ${tbl ? tbl.keys : "null"}, ptr ${tbl ? tbl.lens : "null"}, i64 ${shape.fields.length}, i1 zeroext ${inst!.allOwn ? "true" : "false"}, ptr ${kgFn})`,
            );
            B.line(`store ptr ${pi}, ptr ${pSlot}`);
          };
          const callDial = (): void => {
            const pd = B.tmp();
            B.line(
              `${pd} = call ptr @${proj!}(ptr %d, ptr ${tbl!.keys}, ptr ${tbl!.lens}, i64 ${shape.fields.length})`,
            );
            B.line(`store ptr ${pd}, ptr ${pSlot}`);
          };
          const lProj = B.newLabel("dcr.wp");
          if (jsv) {
            // THE ENGINE LANE (kindgateJsvalLane): an engine-held object's declared members, read by the engine's [[Get]].
            const lJ = B.newLabel("dcr.wj2");
            const lNJ = B.newLabel("dcr.wn");
            B.condBr(isJsv, lJ, lNJ);
            B.startBlock(lJ);
            const fnFlags = shape.fields.map((f) => this.mayHoldFunc(f.type));
            const pj = B.tmp();
            if (fnFlags.some((x) => x)) {
              // Function-typed members read an engine function as the method of its receiver (scr_dyn_rec_from_jsval_fn).
              host.declare(`declare ptr @scr_dyn_rec_from_jsval_fn(ptr, ptr, ptr, i64, i1 zeroext, ptr)`);
              const flags = host.recFnFlagTable(t.shapeId, fnFlags);
              B.line(
                `${pj} = call ptr @scr_dyn_rec_from_jsval_fn(ptr %d, ptr ${tbl ? tbl.keys : "null"}, ptr ${tbl ? tbl.lens : "null"}, i64 ${shape.fields.length}, i1 zeroext ${jsv.allOwn ? "true" : "false"}, ptr ${flags})`,
              );
            } else {
              host.declare(`declare ptr @scr_dyn_rec_from_jsval(ptr, ptr, ptr, i64, i1 zeroext)`);
              B.line(
                `${pj} = call ptr @scr_dyn_rec_from_jsval(ptr %d, ptr ${tbl ? tbl.keys : "null"}, ptr ${tbl ? tbl.lens : "null"}, i64 ${shape.fields.length}, i1 zeroext ${jsv.allOwn ? "true" : "false"})`,
              );
            }
            B.line(`store ptr ${pj}, ptr ${pSlot}`);
            B.br(lProj);
            B.startBlock(lNJ);
            if (!inst && !dial) B.terminate("unreachable");
          }
          if (!jsv || inst || dial) {
          if (inst && dial) {
            const lI = B.newLabel("dcr.wi");
            const lD = B.newLabel("dcr.wd");
            B.condBr(isInst, lI, lD);
            B.startBlock(lI);
            callInst();
            B.br(lProj);
            B.startBlock(lD);
            callDial();
            B.br(lProj);
          } else {
            if (inst) callInst();
            else callDial();
            B.br(lProj);
          }
          }
          B.startBlock(lProj);
          const p = B.tmp();
          const pNull = B.tmp();
          B.line(`${p} = load ptr, ptr ${pSlot}`);
          B.line(`${pNull} = icmp eq ptr ${p}, null`);
          const lThrew = B.newLabel("dcr.wt");
          const lOk = B.newLabel("dcr.wk");
          B.condBr(pNull, lThrew, lOk);
          B.startBlock(lThrew);
          // The read threw: the exception is already pending, so this is
          // a propagation, not a refusal — a soft body still has to say
          // so through `*ok`, which is what afterHard does elsewhere.
          if (soft) notOk();
          B.terminate(`ret ptr null`);
          B.startBlock(lOk);
          B.line(`store ptr ${p}, ptr ${projSlot}`);
          B.line(`store ptr ${p}, ptr ${dSlot}`);
          B.br(lJoin);
          B.startBlock(lObj);
          B.br(lJoin);
          B.startBlock(lJoin);
          const dw = B.tmp();
          B.line(`${dw} = load ptr, ptr ${dSlot}`);
          dRef = dw;
        } else {
          requireKind(DK.OBJ, "dcr");
        }
        B.line(`%r0 = call ptr @${mangleRecordNew(t.shapeId)}()`);
        // A shape with several key orders: the dynamic object's own keys say which one this instance has (emit-walkers.ts's row).
        if (shape.keyOrders) {
          const flat = shape.keyOrders.flatMap((o) => o);
          const tbl = `@sc_ko_${t.shapeId}`;
          const nm = flat.map((n) => host.cstr(n));
          host.declare(`declare i64 @scr_dyn_keyorder_index(ptr, ptr, ptr, ptr, i64)`);
          host.dynMapOpsGlobal(`sc_ko_${t.shapeId}_n`, `[${flat.length} x ptr] [ ${nm.map((x) => `ptr ${x}`).join(", ")} ]`);
          host.dynMapOpsGlobal(`sc_ko_${t.shapeId}_l`, `[${flat.length} x i64] [ ${flat.map((n) => `i64 ${Buffer.byteLength(n, "utf8")}`).join(", ")} ]`);
          host.dynMapOpsGlobal(`sc_ko_${t.shapeId}_c`, `[${shape.keyOrders.length} x i64] [ ${shape.keyOrders.map((o) => `i64 ${o.length}`).join(", ")} ]`);
          const ki = B.tmp();
          B.line(`${ki} = call i64 @scr_dyn_keyorder_index(ptr ${dRef ?? "%d"}, ptr ${tbl}_n, ptr ${tbl}_l, ptr ${tbl}_c, i64 ${shape.keyOrders.length})`);
          const k8 = B.tmp();
          B.line(`${k8} = trunc i64 ${ki} to i8`);
          const kp = B.tmp();
          B.line(`${kp} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${keyIxSlotIndex(shape)} ; key order`);
          B.line(`store i8 ${k8}, ptr ${kp}`);
        }
        // VIEW GRANT: the record is a VIEW of the object it was read off - emit-walkers.ts's row. The ORIGINAL
        // value (%d), not the projection the instance lane reads the members from.
        if (shape.view === true) {
          const vsp = B.tmp();
          B.line(`${vsp} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
          B.line(`store ptr ${this.retainDyn(B, "%d")}, ptr ${vsp}`);
        }
        // The HIDDEN per-instance OWN-KEY MASK's validity byte —
        // emit-walkers.ts's row. This builder is the one point that holds
        // both the member's VALUE (read through [[Get]], prototype chain
        // included) and whether the source object carried the key itself.
        if (shape.ownmask) {
          const vp = B.tmp();
          B.line(
            `${vp} = getelementptr inbounds %${mangleRecordStruct(t.shapeId)}, ptr %r0, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 0`,
          );
          // Byte 0 also carries the SOURCE object's own
          // [[Prototype]]-is-null fact — the C lane's row. A record shape
          // is structural and this is the last point that still holds it.
          host.declare(`declare i32 @scr_dyn_is_null_proto(ptr)`);
          const np = B.tmp();
          B.line(`${np} = call i32 @scr_dyn_is_null_proto(ptr ${dRef})`);
          const npb = B.tmp();
          B.line(`${npb} = icmp ne i32 ${np}, 0`);
          const npv = B.tmp();
          B.line(`${npv} = select i1 ${npb}, i8 ${OWNMASK_VALID | OWNMASK_SRC_NULL_PROTO}, i8 ${OWNMASK_VALID}`);
          B.line(`store i8 ${npv}, ptr ${vp} ; own-mask written`);
        }
        // ...and the source object's own [[Prototype]] LINK — the C lane's
        // row. IrRecordShape.srcproto carries the whole argument.
        if (shape.srcproto) {
          host.declare(`declare ptr @scr_dyn_obj_proto_ref(ptr)`);
          const pr = B.tmp();
          B.line(`${pr} = call ptr @scr_dyn_obj_proto_ref(ptr ${dRef})`);
          const prp = B.tmp();
          B.line(
            `${prp} = getelementptr inbounds %${mangleRecordStruct(t.shapeId)}, ptr %r0, i64 0, i32 ${srcProtoSlotIndex(shape)}`,
          );
          B.line(`store ptr ${pr}, ptr ${prp} ; the SOURCE's [[Prototype]]`);
        }
        // The HIDDEN per-instance toString slot — emit-walkers.ts's row
        // exactly. MATERIALIZING is what loses a JS object's toString, and
        // scr_dyn_tostr_closure captures the SOURCE object, answering NULL
        // unless it really carries a callable toString and no valueOf of
        // its own.
        if (shape.tostr) {
          host.declare(`declare ptr @scr_dyn_tostr_closure(ptr)`);
          const ts = B.tmp();
          const tsp = B.tmp();
          let tsSrc = dRef;
          if (inst) {
            // An instance receiver: the closure captures the INSTANCE (the C twin's
            // `sc_orig`), the projection carries no toString of the class's.
            const isI = B.tmp();
            const sel = B.tmp();
            B.line(`${isI} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DK.OBJINST}`);
            B.line(`${sel} = select i1 ${isI}, ptr %d, ptr ${dRef}`);
            tsSrc = sel;
          }
          B.line(`${ts} = call ptr @scr_dyn_tostr_closure(ptr ${tsSrc})`);
          B.line(`${tsp} = getelementptr inbounds %${mangleRecordStruct(t.shapeId)}, ptr %r0, i64 0, i32 ${toStrSlotIndex(shape)}`);
          B.line(`store ptr ${ts}, ptr ${tsp}`);
        }
        const buildInternal = new Set(internalSlotFields(shape));
        const emitDcMember = (f: { name: string; type: IrType }, mem: LlDcAcc): void => {
          const fieldWant = host.cstr(this.dynDesc(f.type));
          const utag = f.type.kind === "union" ? host.undefinedArmTag(f.type) : -1;
          const bind = this.mayHoldFunc(f.type);
          const klen = mem.klen;
          // An INTERNAL SLOT reads from the slot table and from nowhere
          // else, and its refusal names the RECEIVER rather than the field
          // — the field is not a key any program can see or supply. Same
          // constant as the C lane (INTERNAL_SLOT_WANT_TEXT), same path
          // (`%path`, not a field path), so the two texts are one text.
          if (buildInternal.has(f.name)) {
            const ms = this.slotGetLit(B, dRef, slotStorageKey(shape, f.name));
            const hasS = B.tmp();
            B.line(`${hasS} = icmp ne ptr ${ms}, null`);
            const lHaveS = B.newLabel("dcs.h");
            const lMissS = B.newLabel("dcs.m");
            B.condBr(hasS, lHaveS, lMissS);
            B.startBlock(lMissS);
            failRet(releaseR, host.cstr(INTERNAL_SLOT_WANT_TEXT), dRef, "%path");
            B.startBlock(lHaveS);
            const vS = B.tmp();
            B.line(`${vS} = call ${this.valTy(f.type)} @${childC(f.type)}(ptr ${ms}, ptr %path${childArg})`);
            mem.store(f.type, vS);
            afterChild("dcs", releaseR, "ptr null");
            return;
          }
          // The own-key stamp goes HERE, below the internal-slot arm: a
          // field that reaches this line is a KEY, and the record-to-dyn
          // walker masks exactly the same set.
          this.stampOwnBit(B, shape, mem.keyArg(), dRef, "%r0", mem.own());
          if (soft && f.type.kind !== "dyn") {
            // The ARM form's decision, and it is the MATCHER's, not the
            // builder's — dynArmHelper's comment says why the two differ
            // and why this half has to be the predicate's. Ported from
            // emit-walkers.ts row for row.
            const softMiss = (): void => {
              notOk();
              releaseR();
              B.terminate(`ret ptr null`);
            };
            let mm: string;
            if (bind) {
              // The value comes from the BINDING read below, which hands
              // an inherited method back wrapped (signature "()"); the
              // DECISION has to stay on the raw member, which is what the
              // predicate tested. The one place a matcher call survives.
              const raw = this.dataGetLit(B, dRef, mem.keyArg());
              const hasRaw = B.tmp();
              B.line(`${hasRaw} = icmp ne ptr ${raw}, null`);
              const lChk = B.newLabel("dar.c");
              const lMiss = B.newLabel("dar.m");
              const lPass = B.newLabel("dar.p");
              B.condBr(hasRaw, lChk, utag >= 0 ? lPass : lMiss);
              B.startBlock(lChk);
              const okm = B.tmp();
              B.line(`${okm} = call zeroext i1 @${this.dynMatchHelper(f.type)}(ptr ${raw})`);
              B.condBr(okm, lPass, lMiss);
              B.startBlock(lMiss);
              softMiss();
              B.startBlock(lPass);
              mm = this.memberGetLit(B, dRef, mem.keyArg());
            } else {
              mm = this.dataGetLit(B, dRef, mem.keyArg());
            }
            const dropBind = (): void => {
              if (!bind) return;
              host.declare(`declare void @scr_dyn_release(ptr)`);
              B.line(`call void @scr_dyn_release(ptr ${mm})`);
            };
            if (utag >= 0 && f.type.kind === "union") {
              // Optional, and the two halves part company HERE: a key
              // present as DATA is what the predicate tested, so it is
              // decided softly; a key only an ACCESSOR provides is what
              // the predicate never saw, so it keeps the builder's answer
              // — including its throw.
              const unit = host.unitInstanceRef(f.type.unionId, utag);
              const hasM = B.tmp();
              B.line(`${hasM} = icmp ne ptr ${mm}, null`);
              const lPres = B.newLabel("dao.p");
              const lAcc = B.newLabel("dao.a");
              const lEnd = B.newLabel("dao.e");
              B.condBr(hasM, lPres, lAcc);
              B.startBlock(lPres);
              mem.setPath();
              {
                const v = B.tmp();
                // A BOUND member keeps the hard builder (the value is the
                // wrapper, and the decision above was made on the raw
                // read); a plain data member takes the soft edge.
                if (bind) {
                  B.line(`${v} = call ptr @${this.dynCheckHelper(f.type)}(ptr ${mm}, ptr ${pathSlot})`);
                  mem.store(f.type, v);
                  dropBind();
                  afterHard("dao", releaseR, "ptr null");
                } else {
                  B.line(`${v} = call ptr @${childC(f.type)}(ptr ${mm}, ptr ${pathSlot}${childArg})`);
                  mem.store(f.type, v);
                  afterChild("dao", releaseR, "ptr null");
                }
              }
              B.br(lEnd);
              B.startBlock(lAcc);
              host.declare(`declare ptr @scr_dyn_obj_accessor_get(ptr, ptr, i64)`);
              const acc = B.tmp();
              B.line(`${acc} = call ptr @scr_dyn_obj_accessor_get(ptr ${dRef}, ptr ${mem.keyPtr()}, i64 ${klen}) ; .${f.name} accessor`);
              afterHard("dao", releaseR, "ptr null");
              const hasAcc = B.tmp();
              B.line(`${hasAcc} = icmp ne ptr ${acc}, null`);
              const lGot = B.newLabel("dao.g");
              const lNone = B.newLabel("dao.n");
              B.condBr(hasAcc, lGot, lNone);
              B.startBlock(lGot);
              mem.setPath();
              {
                const v = B.tmp();
                B.line(`${v} = call ptr @${this.dynCheckHelper(f.type)}(ptr ${acc}, ptr ${pathSlot})`);
                mem.store(f.type, v);
                host.declare(`declare void @scr_dyn_release(ptr)`);
                B.line(`call void @scr_dyn_release(ptr ${acc})`);
                afterHard("dao", releaseR, "ptr null");
              }
              B.br(lEnd);
              B.startBlock(lNone);
              mem.store(f.type, unit); // absent key -> the undefined arm
              B.br(lEnd);
              B.startBlock(lEnd);
              return;
            }
            // Required, and no accessor probe: the predicate demands the
            // key present as DATA, so an arm whose member only a getter
            // provides never matched and the probe sat behind a condition
            // that could not hold.
            const hasM = B.tmp();
            B.line(`${hasM} = icmp ne ptr ${mm}, null`);
            const lHave = B.newLabel("dar.h");
            const lGone = B.newLabel("dar.g");
            B.condBr(hasM, lHave, lGone);
            B.startBlock(lGone);
            softMiss();
            B.startBlock(lHave);
            mem.setPath();
            const v = B.tmp();
            if (bind) {
              B.line(`${v} = call ${this.valTy(f.type)} @${this.dynCheckHelper(f.type)}(ptr ${mm}, ptr ${pathSlot})`);
              mem.store(f.type, v);
              dropBind();
              afterHard("dar", releaseR, "ptr null");
            } else {
              B.line(`${v} = call ${this.valTy(f.type)} @${childC(f.type)}(ptr ${mm}, ptr ${pathSlot}${childArg})`);
              mem.store(f.type, v);
              afterChild("dar", releaseR, "ptr null");
            }
            return;
          }
          const m0 = bind ? this.memberGetLit(B, dRef, mem.keyArg()) : this.dataGetLit(B, dRef, mem.keyArg());
          // ... and, ONLY when that read missed, the ACCESSOR half of
          // [[Get]] the borrow-only read cannot answer — emit-walkers.ts's
          // row exactly, block for block. A field a getter provides read as
          // ABSENT: a required one threw where Node answers, an OPTIONAL
          // one built the undefined arm SILENTLY. The probe sits on the
          // MISS path alone, so a field the data read answered runs no
          // getter. Two entry allocas rather than a phi: the accessor call
          // can bail mid-block, so the incoming edge of a phi would not be
          // the block the call started in.
          host.declare(`declare ptr @scr_dyn_obj_accessor_get(ptr, ptr, i64)`);
          const mSlot = B.tmp();
          const accSlot = B.tmp();
          B.entryAllocas.push(`${mSlot} = alloca ptr`, `${accSlot} = alloca ptr`);
          B.line(`store ptr ${m0}, ptr ${mSlot}`);
          B.line(`store ptr null, ptr ${accSlot}`);
          {
            const hasD = B.tmp();
            B.line(`${hasD} = icmp ne ptr ${m0}, null`);
            const lAcc = B.newLabel("dca.a");
            const lJoin = B.newLabel("dca.j");
            B.condBr(hasD, lJoin, lAcc);
            B.startBlock(lAcc);
            const acc = B.tmp();
            B.line(`${acc} = call ptr @scr_dyn_obj_accessor_get(ptr ${dRef}, ptr ${mem.keyPtr()}, i64 ${klen}) ; .${f.name} accessor`);
            afterHard("dca", releaseR, "ptr null");
            B.line(`store ptr ${acc}, ptr ${mSlot}`);
            B.line(`store ptr ${acc}, ptr ${accSlot}`);
            B.br(lJoin);
            B.startBlock(lJoin);
          }
          const m = B.tmp();
          B.line(`${m} = load ptr, ptr ${mSlot}`);
          // +1 in the binding case: released after the field is built and
          // BEFORE the pending check, exactly as the C lane orders it (the
          // absent arms never reach here — `m` is null there). In that case
          // `m` IS the accessor result when the data read missed, so this
          // one release covers both and dropAcc stays out of the way.
          const dropM = () => {
            if (!bind) return;
            host.declare(`declare void @scr_dyn_release(ptr)`);
            B.line(`call void @scr_dyn_release(ptr ${m})`);
          };
          /** The +1 the accessor read owes, in the NON-binding case. */
          const dropAcc = () => {
            if (bind) return;
            host.declare(`declare void @scr_dyn_release(ptr)`);
            const a = B.tmp();
            B.line(`${a} = load ptr, ptr ${accSlot}`);
            const nz = B.tmp();
            B.line(`${nz} = icmp ne ptr ${a}, null`);
            const lRel = B.newLabel("dca.r");
            const lKeep = B.newLabel("dca.k");
            B.condBr(nz, lRel, lKeep);
            B.startBlock(lRel);
            B.line(`call void @scr_dyn_release(ptr ${a})`);
            B.br(lKeep);
            B.startBlock(lKeep);
          };
          if (f.type.kind === "dyn") {
            // An `unknown` field: a present key passes through, a missing
            // one IS the undefined dyn value.
            const has = B.tmp();
            B.line(`${has} = icmp ne ptr ${m}, null`);
            const sel = B.tmp();
            const u = this.undef(B);
            B.line(`${sel} = select i1 ${has}, ptr ${m}, ptr ${u}`);
            mem.store(f.type, this.retainDyn(B, sel));
            dropAcc();
          } else if (utag >= 0 && f.type.kind === "union") {
            const unit = host.unitInstanceRef(f.type.unionId, utag);
            const has = B.tmp();
            B.line(`${has} = icmp ne ptr ${m}, null`);
            const lp = B.newLabel("dcr.p");
            const la = B.newLabel("dcr.a");
            const lj = B.newLabel("dcr.j");
            B.condBr(has, lp, la);
            B.startBlock(la);
            mem.store(f.type, unit); // absent key -> the undefined arm
            B.br(lj);
            B.startBlock(lp);
            mem.setPath();
            const v = B.tmp();
            B.line(`${v} = call ptr @${this.dynCheckHelper(f.type)}(ptr ${m}, ptr ${pathSlot})`);
            mem.store(f.type, v);
            dropM();
            dropAcc();
            afterHard("dcr", releaseR, "ptr null");
            B.br(lj);
            B.startBlock(lj);
          } else {
            const has = B.tmp();
            B.line(`${has} = icmp ne ptr ${m}, null`);
            const lp = B.newLabel("dcr.p");
            const la = B.newLabel("dcr.a");
            B.condBr(has, lp, la);
            B.startBlock(la);
            mem.setPath();
            failRet(releaseR, fieldWant, "null", pathSlot);
            B.startBlock(lp);
            mem.setPath();
            const v = B.tmp();
            B.line(`${v} = call ${this.valTy(f.type)} @${this.dynCheckHelper(f.type)}(ptr ${m}, ptr ${pathSlot})`);
            mem.store(f.type, v);
            dropM();
            dropAcc();
            afterHard("dcr", releaseR, "ptr null");
          }
        };
        const dcAcc = (f: { name: string; type: IrType }): LlDcAcc => ({
          keyArg: () => f.name,
          keyPtr: () => host.cstr(f.name),
          klen: String(Buffer.byteLength(f.name, "utf8")),
          own: () => undefined,
          setPath: () => setPath(f.name, "0"),
          store: (ft, v) => storeInto(f.name, ft, v),
        });
        // Interchangeable members: not an internal slot, and decided by their type and by owning an own-mask bit (the C twin compares the emitted text).
        const dcSig = (f: { name: string; type: IrType }): string | null => {
          if (buildInternal.has(f.name)) return null;
          return `${typeKey(f.type)}|${maskKeyBit(shape, f.name) === null ? "n" : "m"}`;
        };
        const emitDcLoop = (fs: { name: string; type: IrType }[]): void => {
          const f0 = fs[0]!;
          const hasBit = maskKeyBit(shape, f0.name) !== null;
          const pool = host.cstr(fs.map((f) => f.name).join("\0"));
          let ko = 0;
          const rows = fs.map((f) => {
            const kl = Buffer.byteLength(f.name, "utf8");
            const mb = maskKeyBit(shape, f.name);
            const row = `{ i32, i32, i32, i8, i8 } { i32 ${ko}, i32 ${kl}, i32 trunc (i64 ptrtoint (ptr getelementptr inbounds (%${struct}, ptr null, i32 0, i32 ${fieldIndex.get(f.name)!}) to i64) to i32), i8 ${mb ? mb.byte : 0}, i8 ${mb ? mb.bit : 0} }`;
            ko += kl + 1;
            return row;
          });
          const tab = host.addGlobal("sc_ft", (sym) => `@${sym} = internal constant [${fs.length} x { i32, i32, i32, i8, i8 }] [${rows.join(", ")}] ; ${fs.length} members of one kind`);
          const iSlot = B.slot();
          B.entryAllocas.push(`${iSlot} = alloca i64`);
          B.line(`store i64 0, ptr ${iSlot}`);
          const lHead = B.newLabel("dcf.h");
          const lBody = B.newLabel("dcf.b");
          const lEnd = B.newLabel("dcf.e");
          B.br(lHead);
          B.startBlock(lHead);
          const i = B.tmp();
          B.line(`${i} = load i64, ptr ${iSlot}`);
          const more = B.tmp();
          B.line(`${more} = icmp ult i64 ${i}, ${fs.length}`);
          B.condBr(more, lBody, lEnd);
          B.startBlock(lBody);
          const rp = B.tmp();
          B.line(`${rp} = getelementptr inbounds [${fs.length} x { i32, i32, i32, i8, i8 }], ptr ${tab}, i64 0, i64 ${i}`);
          const col = (idx: number, ty: string): string => {
            const p = B.tmp();
            B.line(`${p} = getelementptr inbounds { i32, i32, i32, i8, i8 }, ptr ${rp}, i32 0, i32 ${idx}`);
            const v = B.tmp();
            B.line(`${v} = load ${ty}, ptr ${p}`);
            return v;
          };
          const koV = col(0, "i32");
          const klV = col(1, "i32");
          const offV = col(2, "i32");
          const byteV = hasBit ? col(3, "i8") : "0";
          const bitV = hasBit ? col(4, "i8") : "0";
          const ko64 = B.tmp();
          B.line(`${ko64} = zext i32 ${koV} to i64`);
          const kl64 = B.tmp();
          B.line(`${kl64} = zext i32 ${klV} to i64`);
          const off64 = B.tmp();
          B.line(`${off64} = zext i32 ${offV} to i64`);
          const byte64 = hasBit ? B.tmp() : "0";
          if (hasBit) B.line(`${byte64} = zext i8 ${byteV} to i64`);
          const keyP = B.tmp();
          B.line(`${keyP} = getelementptr inbounds i8, ptr ${pool}, i64 ${ko64}`);
          emitDcMember(f0, {
            keyArg: () => ({ ptr: keyP, len: kl64 }),
            keyPtr: () => keyP,
            klen: kl64,
            own: () => (hasBit ? { byte: byte64, bit: bitV } : null),
            setPath: () => setPathKeyPtr(keyP),
            store: (ft, v) => {
              const p = B.tmp();
              B.line(`${p} = getelementptr inbounds i8, ptr %r0, i64 ${off64}`);
              if (llFieldType(ft) === "i8") {
                const z = B.tmp();
                B.line(`${z} = zext i1 ${v} to i8`);
                B.line(`store i8 ${z}, ptr ${p}`);
              } else {
                B.line(`store ${llFieldType(ft)} ${v}, ptr ${p}`);
              }
            },
          });
          const ni = B.tmp();
          B.line(`${ni} = add i64 ${i}, 1`);
          B.line(`store i64 ${ni}, ptr ${iSlot}`);
          B.br(lHead);
          B.startBlock(lEnd);
        };
        {
          const min = fieldLoopMin();
          let at = 0;
          while (at < shape.fields.length) {
            const sig = dcSig(shape.fields[at]!);
            let to = at + 1;
            if (sig !== null) while (to < shape.fields.length && dcSig(shape.fields[to]!) === sig) to++;
            if (sig !== null && min > 0 && to - at >= min) {
              emitDcLoop(shape.fields.slice(at, to));
            } else {
              for (let k = at; k < to; k++) emitDcMember(shape.fields[k]!, dcAcc(shape.fields[k]!));
            }
            at = to;
          }
        }
        // Index-signature shapes CAPTURE undeclared keys into the
        // overflow map.
        if (shape.indexValue) {
          const iv = shape.indexValue;
          host.declare(`declare i32 @memcmp(ptr, ptr, i64)`);
          host.declare(`declare ptr @scr_str_new(ptr, i64)`);
          host.declare(`declare void @scr_str_release(ptr)`);
          const ovfp = B.tmp();
          const ovf = B.tmp();
          B.line(`${ovfp} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${shape.fields.length + 1}`);
          B.line(`${ovf} = load ptr, ptr ${ovfp} ; overflow map`);
          const len = this.lenOf(B, dRef);
          let n = len;
          // The C twin's lazy view: a view over a plain object takes no snapshot of its undeclared keys.
          if (shape.view === true && iv.kind === "dyn") {
            host.declare(`declare zeroext i1 @scr_dyn_view_lazy(ptr)`);
            host.declare(`declare void @scr_map_mark_unfilled(ptr)`);
            let lazy = B.tmp();
            B.line(`${lazy} = call zeroext i1 @scr_dyn_view_lazy(ptr ${dRef})`);
            if (dRef !== "%d") {
              const same = B.tmp();
              const both = B.tmp();
              B.line(`${same} = icmp eq ptr ${dRef}, %d`);
              B.line(`${both} = and i1 ${lazy}, ${same}`);
              lazy = both;
            }
            const lMark = B.newLabel("dcv.lm");
            const lGo = B.newLabel("dcv.lg");
            B.condBr(lazy, lMark, lGo);
            B.startBlock(lMark);
            B.line(`call void @scr_map_mark_unfilled(ptr ${ovf})`);
            B.br(lGo);
            B.startBlock(lGo);
            n = B.tmp();
            B.line(`${n} = select i1 ${lazy}, i64 0, i64 ${len}`);
          }
          const entries = this.itemsOf(B, dRef);
          this.i64Loop(B, "dcv", n, (i, brNext) => {
            const ent = this.entryAt(B, entries, i);
            for (const f of shape.fields) {
              const klen = Buffer.byteLength(f.name, "utf8");
              const lenEq = B.tmp();
              B.line(`${lenEq} = icmp eq i64 ${ent.keyLen}, ${klen}`);
              const lCmp = B.newLabel("dcv.kc");
              const lNo = B.newLabel("dcv.kn");
              B.condBr(lenEq, lCmp, lNo);
              B.startBlock(lCmp);
              const c = B.tmp();
              const same = B.tmp();
              B.line(`${c} = call i32 @memcmp(ptr ${ent.key}, ptr ${host.cstr(f.name)}, i64 ${klen}) ; ${f.name}`);
              B.line(`${same} = icmp eq i32 ${c}, 0`);
              const skip = B.newLabel("dcv.ks");
              const lNo2 = B.newLabel("dcv.kn");
              B.condBr(same, skip, lNo2);
              B.startBlock(skip);
              brNext();
              B.startBlock(lNo2);
              B.br(lNo);
              B.startBlock(lNo);
            }
            // `entries` is not a table of values: an own ENUMERABLE
            // ACCESSOR lives there as a position SLOT whose descriptor is
            // in `hidden`. The C lane's rule, over the same runtime entry
            // point — it RUNS the getter, reports a tombstone as a skip,
            // and reports a throwing getter as NULL with the exception
            // pending.
            host.declare(`declare ptr @scr_dyn_obj_entry_read(ptr, ptr, ptr)`);
            const skSlot = B.slot();
            B.entryAllocas.push(`${skSlot} = alloca i1`);
            B.line(`store i1 false, ptr ${skSlot}`);
            const rv = B.tmp();
            B.line(`${rv} = call ptr @scr_dyn_obj_entry_read(ptr ${dRef}, ptr ${ent.base}, ptr ${skSlot}) ; +1, runs a getter`);
            const sk = B.tmp();
            B.line(`${sk} = load i1, ptr ${skSlot}`);
            const lTomb = B.newLabel("dcv.tomb");
            const lLive = B.newLabel("dcv.live");
            B.condBr(sk, lTomb, lLive);
            B.startBlock(lTomb);
            brNext();
            B.startBlock(lLive);
            const isNull = B.tmp();
            B.line(`${isNull} = icmp eq ptr ${rv}, null`);
            const lThrew = B.newLabel("dcv.thr");
            const lOk = B.newLabel("dcv.ok");
            B.condBr(isNull, lThrew, lOk);
            B.startBlock(lThrew);
            releaseR();
            if (soft) notOk();
            B.terminate(`ret ptr null`);
            B.startBlock(lOk);
            let ev: string;
            if (iv.kind === "dyn") {
              ev = rv; /* the read already owns +1 */
            } else {
              setPathKeyPtr(ent.key);
              ev = B.tmp();
              B.line(`${ev} = call ${this.valTy(iv)} @${childC(iv)}(ptr ${rv}, ptr ${pathSlot}${childArg})`);
              B.line(`call void @scr_dyn_release(ptr ${rv})`);
              afterChild("dcv", releaseR, "ptr null");
            }
            const ek = B.tmp();
            B.line(`${ek} = call ptr @scr_str_new(ptr ${ent.key}, i64 ${ent.keyLen})`);
            if (iv.kind === "f64") {
              host.declare(`declare void @scr_map_set_str_f64(ptr, ptr, double)`);
              B.line(`call void @scr_map_set_str_f64(ptr ${ovf}, ptr ${ek}, double ${ev})`);
            } else if (iv.kind === "bool") {
              host.declare(`declare void @scr_map_set_str_bool(ptr, ptr, i1 zeroext)`);
              B.line(`call void @scr_map_set_str_bool(ptr ${ovf}, ptr ${ek}, i1 ${ev})`);
            } else {
              host.declare(`declare void @scr_map_set_str_ref(ptr, ptr, ptr)`);
              B.line(`call void @scr_map_set_str_ref(ptr ${ovf}, ptr ${ek}, ptr ${ev}) ; v moves in`);
            }
            B.line(`call void @scr_str_release(ptr ${ek})`);
          });
        }
        if (projSlot !== null) {
          // The SUCCESS exit — the only one `releaseR` does not cover,
          // because it does not release `%r0`. The C twin's
          // `if (sc_proj) scr_dyn_release(sc_proj);` before `return r;`.
          const p = B.tmp();
          B.line(`${p} = load ptr, ptr ${projSlot}`);
          B.line(`call void @scr_dyn_release(ptr ${p}) ; the wide lane's projection`);
        }
        if (shape.canon === true) {
          // DYN VIEW IDENTITY: one record per (object, shape) - the C twin's scr_dynview_canon return.
          host.declare(`declare ptr @scr_dynview_canon(ptr, ptr, ptr, i64, i64, ptr, ptr)`);
          const cvp = B.tmp();
          const cvv = B.tmp();
          const cvr = B.tmp();
          B.line(`${cvp} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
          B.line(`${cvv} = load ptr, ptr ${cvp}`);
          B.line(`${cvr} = call ptr @scr_dynview_canon(ptr %r0, ptr ${cvv}, ptr @${mangleRecordRelease(t.shapeId)}, i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 1) to i64), i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 0, i32 ${viewSlotIndex(shape)}) to i64), ptr @${mangleRecordRetain(t.shapeId)}, ptr @${mangleRecordRelease(t.shapeId)})`);
          B.terminate(`ret ptr ${cvr}`);
        } else {
          B.terminate(`ret ptr %r0`);
        }
        break;
      }
      case "array": {
        const elem = t.elem;
        const c = sole ? this.dynArmHelper(elem, true) : childC(elem);
        requireKind(DK.ARR, "dca");
        originRecover("dca");
        // The typed array this dyn array was built from, while the two still agree element for element (scr_dyn_arr_note_source).
        const srcShape = viewElemShape(host.recordsById, elem);
        if (srcShape !== null) {
          const { retain } = vAdapters(host, elem);
          host.declare(`declare ptr @scr_dyn_arr_source_take(ptr, ptr, i64)`);
          const struct = mangleRecordStruct(srcShape.id);
          const got = B.tmp();
          B.line(`${got} = call ptr @scr_dyn_arr_source_take(ptr %d, ptr ${retain}, i64 ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 0, i32 ${viewSlotIndex(srcShape)}) to i64))`);
          const hit = B.tmp();
          B.line(`${hit} = icmp ne ptr ${got}, null`);
          const lHit = B.newLabel("dca.src");
          const lMiss = B.newLabel("dca.nosrc");
          B.condBr(hit, lHit, lMiss);
          B.startBlock(lHit);
          B.terminate(`ret ptr ${got}`);
          B.startBlock(lMiss);
        }
        const n = this.lenOf(B, "%d");
        const a = B.tmp();
        B.line(`${a} = ${arrNewCall(host, elem, n)}`);
        const items = this.itemsOf(B, "%d");
        const pathSlot = "%dcp";
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const acc = elemAccess(elem);
        const accTy = acc === "f64" ? "double" : acc === "bool" ? "i1" : "ptr";
        host.declare(
          `declare double @scr_arr_push_${acc}(ptr, ${acc === "bool" ? "i1 zeroext" : accTy})`,
        );
        this.i64Loop(B, "dca", n, (i) => {
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr null, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store i64 ${i}, ptr ${ip}`);
          const e = this.itemAt(B, items, i);
          const v = B.tmp();
          B.line(`${v} = call ${this.valTy(elem)} @${c}(ptr ${e}, ptr ${pathSlot}${childArg})`);
          afterChild("dca", () => {
            host.declare(`declare void @scr_arr_release(ptr)`);
            B.line(`call void @scr_arr_release(ptr ${a})`);
          }, "ptr null");
          const pushed = B.tmp();
          B.line(`${pushed} = call double @scr_arr_push_${acc}(ptr ${a}, ${accTy} ${v})`);
        });
        B.terminate(`ret ptr ${a}`);
        break;
      }
      case "union": {
        const def = host.unionsById.get(t.unionId);
        if (!def) throw new Error(`llvm emitter bug: dynCheck of unknown union ${t.unionId}`);
        // An arm used to be spelled `if (sc_dm_T(d)) return union_new(i,
        // sc_dc_T(d, path))` — one walk to DECIDE, a second to BUILD, and
        // the builder's own refusals kept alive by an invariant that two
        // INDEPENDENTLY GENERATED functions had to maintain between them.
        // It is ONE walk now: the arm walker decides while it builds and
        // reports a miss through `aok`, so the next arm is tried with no
        // second opinion to disagree with. The C lane's union arm, ported;
        // dynArmHelper's comment carries the argument.
        //
        // And the CHECKED form of a union is that arm walker plus its
        // refusal, not a second copy of the chain — legitimate for unions
        // and for nothing else, because a union's refusal names the UNION
        // at the union's OWN path (`expected number | string at $.items[2]`)
        // and never the arm that got furthest, so the message the wrapper
        // writes is the message the chain wrote, byte for byte. A record
        // could not do this (its refusal names the MEMBER, at the member's
        // path) and neither could an array (the element index).
        if (!soft) {
          const a = this.dynArmHelper(t, soleValueArm(def.arms) !== null);
          const okSlot = "%dcuok";
          B.entryAllocas.push(`${okSlot} = alloca i1`);
          B.line(`store i1 true, ptr ${okSlot}`);
          const v = B.tmp();
          B.line(`${v} = call ptr @${a}(ptr %d, ptr %path, ptr ${okSlot})`);
          const o = B.tmp();
          B.line(`${o} = load i1, ptr ${okSlot}`);
          const lY = B.newLabel("dcu.y");
          const lM = B.newLabel("dcu.m");
          B.condBr(o, lY, lM);
          B.startBlock(lY);
          B.terminate(`ret ptr ${v}`);
          B.startBlock(lM);
          host.declare(`declare zeroext i1 @scr_exc_pending()`);
          const pe = B.tmp();
          B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
          const lP = B.newLabel("dcu.p");
          const lF = B.newLabel("dcu.f");
          B.condBr(pe, lP, lF);
          B.startBlock(lP);
          B.terminate(`ret ptr null`);
          B.startBlock(lF);
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
          B.terminate(`ret ptr null`);
          break;
        }
        // Arms MOST SPECIFIC FIRST, first FULL match wins (dynCheckArmOrder —
        // the C emitter takes the same order from the same helper).
        const order = dynCheckArmOrder(def, (id) => host.recordsById.get(id));
        // TWO PASSES when the union carries STRING-LITERAL DISCRIMINANTS,
        // one otherwise — the C emitter's shape, from the same helpers, so
        // the two lanes cannot disagree about which arm a value takes.
        // Pass 1 additionally requires each arm's pinned literals; pass 2 is
        // the old chain verbatim, so a value contradicting every arm still
        // lands where it landed before.
        const armOk = "%aok";
        B.entryAllocas.push(`${armOk} = alloca i1`);
        // THE INSTANCE PASS — the C lane's, ahead of both passes: a boxed class instance takes a
        // CLASS arm before any record arm reads it (kindgateInstanceLane), so `Rec | Hdr` keeps
        // handing the instance itself back for the value that took the class arm before the
        // record lane existed. Emitted only for a union with both kinds of arm.
        if (
          host.usesInstanceRecordLane &&
          def.arms.some((a) => a.kind === "record" && host.recordsById.get(a.shapeId)?.tuple !== true) &&
          def.arms.some((a) => a.kind === "object" && !isDynErrorClass(a.className))
        ) {
          const lInst = B.newLabel("dau.io");
          const lNoInst = B.newLabel("dau.ni");
          B.condBr(kindEq(DK.OBJINST), lInst, lNoInst);
          B.startBlock(lInst);
          order.forEach((i) => {
            const arm = def.arms[i]!;
            if (arm.kind !== "object" || isDynErrorClass(arm.className)) return;
            const a = this.dynArmHelper(arm);
            B.line(`store i1 true, ptr ${armOk}`);
            const av = B.tmp();
            B.line(`${av} = call ptr @${a}(ptr %d, ptr %path, ptr ${armOk})`);
            const aok = B.tmp();
            B.line(`${aok} = load i1, ptr ${armOk}`);
            const lTook = B.newLabel("dau.ik");
            const lMiss = B.newLabel("dau.im");
            B.condBr(aok, lTook, lMiss);
            B.startBlock(lTook);
            const rc = vAdapters(host, arm);
            host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
            const u = B.tmp();
            B.line(
              `${u} = ${ul.call(t.unionId, `ptr`, `new_ref`, `i32 ${i}`, `ptr ${av}`, `ptr ${rc.retain}`, `ptr ${rc.release}`, `ptr ${traceArg(host, arm)}`)}`,
            );
            B.terminate(`ret ptr ${u}`);
            B.startBlock(lMiss);
            host.declare(`declare zeroext i1 @scr_exc_pending()`);
            const pe = B.tmp();
            B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
            const lProp = B.newLabel("dau.ip");
            const lGo = B.newLabel("dau.in");
            B.condBr(pe, lProp, lGo);
            B.startBlock(lProp);
            notOk();
            B.terminate(`ret ptr null`);
            B.startBlock(lGo);
          });
          B.br(lNoInst);
          B.startBlock(lNoInst);
        }
        // THE SOLE RECORD ARM WITH A FUNCTION MEMBER (the C lane's twin, emit-walkers.ts): the checked record walker
        // takes an object, so a callable of another signature adapts and a refusal names the member.
        const soleRecordFn = soleRecordArmWithFuncMember(def, host.recordsById, host.unionsById);
        if (soleRecordFn !== null) {
          const arm = def.arms[soleRecordFn]!;
          const lObj = B.newLabel("dau.o");
          const lRest = B.newLabel("dau.r");
          B.condBr(kindEq(DK.OBJ), lObj, lRest);
          B.startBlock(lObj);
          const sv = B.tmp();
          const sTy = this.valTy(arm) === "i1" ? "zeroext i1" : this.valTy(arm);
          B.line(`${sv} = call ${sTy} @${this.dynCheckHelper(arm)}(ptr %d, ptr %path)`);
          host.declare(`declare zeroext i1 @scr_exc_pending()`);
          const spe = B.tmp();
          B.line(`${spe} = call zeroext i1 @scr_exc_pending()`);
          const lSProp = B.newLabel("dau.sp");
          const lSTook = B.newLabel("dau.st");
          B.condBr(spe, lSProp, lSTook);
          B.startBlock(lSProp);
          notOk();
          B.terminate(`ret ptr null`);
          B.startBlock(lSTook);
          const src = vAdapters(host, arm);
          host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
          const su = B.tmp();
          B.line(`${su} = ${ul.call(t.unionId, `ptr`, `new_ref`, `i32 ${soleRecordFn}`, `ptr ${sv}`, `ptr ${src.retain}`, `ptr ${src.release}`, `ptr ${traceArg(host, arm)}`)}`);
          B.terminate(`ret ptr ${su}`);
          B.startBlock(lRest);
        }
        const passes = unionHasDiscrim(def) ? [true, false] : [false];
        for (const withLits of passes) {
          order.forEach((i) => {
            const arm = def.arms[i]!;
            // No dyn value is a Date or a named stdlib handle: the arm can
            // never be taken, so it is not walked (dynNeverArm).
            if (dynNeverArm(arm)) return;
            const lits = withLits ? armDiscrimLits(def, i) : {};
            const litFn = Object.keys(lits).length > 0 ? this.dynLitHelper(lits) : null;
            // PASS 1 is the discriminant pass: a RECORD arm that pins no literal is left to pass 2. Walked here it would take, by width alone, a value
            // whose literal discriminant names a narrower sibling (an all-optional catch-all such as zapo's Proto.IMessage is the widest arm of
            // WaSendMessageContent and matched every `{ type: 'text', text }` before the `text` arm was tried, so the guard that followed threw the
            // stranded-arm TypeError). A value no literal arm claims still reaches pass 2, the old chain verbatim.
            if (withLits && litFn === null && arm.kind === "record") return;
            if (arm.kind === "undefinedT" || arm.kind === "nullT") {
              // A matched unit arm builds nothing: THE interned immortal
              // instance (rc == SIZE_MAX — no retain owed). The kind test
              // is inline because the whole of the predicate for these two
              // arms WAS that kind test.
              const k = arm.kind === "nullT" ? DK.NULL : DK.UNDEF;
              let hit = kindEq(k);
              if (litFn) {
                const lp = B.tmp();
                B.line(`${lp} = call zeroext i1 @${litFn}(ptr %d)`);
                const both = B.tmp();
                B.line(`${both} = and i1 ${hit}, ${lp}`);
                hit = both;
              }
              const lHit = B.newLabel("dau.h");
              const lNext = B.newLabel("dau.n");
              B.condBr(hit, lHit, lNext);
              B.startBlock(lHit);
              B.terminate(`ret ptr ${host.unitInstanceRef(t.unionId, i)}`);
              B.startBlock(lNext);
              return;
            }
            // The literal predicate is tested BEFORE the arm is walked
            // rather than after, which is the same answer and strictly
            // less work: an arm whose discriminant contradicts the value
            // is no longer walked at all.
            let lAfter: string | null = null;
            if (litFn) {
              const lp = B.tmp();
              B.line(`${lp} = call zeroext i1 @${litFn}(ptr %d)`);
              const lTry = B.newLabel("dau.t");
              lAfter = B.newLabel("dau.s");
              B.condBr(lp, lTry, lAfter);
              B.startBlock(lTry);
            }
            const a = this.dynArmHelper(arm, sole && soleValueArm(def.arms) !== null);
            B.line(`store i1 true, ptr ${armOk}`);
            const av = B.tmp();
            // `zeroext` at the call site, matching the callee's own return
            // attribute and the spelling the matcher/builder pair used
            // here: an i1 arm value that loses it is a missed guarantee
            // about the upper bits, not a difference this ABI shows.
            const avTy = this.valTy(arm) === "i1" ? "zeroext i1" : this.valTy(arm);
            B.line(`${av} = call ${avTy} @${a}(ptr %d, ptr %path, ptr ${armOk})`);
            const aok = B.tmp();
            B.line(`${aok} = load i1, ptr ${armOk}`);
            const lTook = B.newLabel("dau.k");
            const lMiss = B.newLabel("dau.m");
            B.condBr(aok, lTook, lMiss);
            B.startBlock(lTook);
            if (arm.kind === "f64") {
              host.declare(`declare ptr @scr_union_new_f64(i32, double)`);
              const u = B.tmp();
              B.line(`${u} = ${ul.call(t.unionId, `ptr`, `new_f64`, `i32 ${i}`, `double ${av}`)}`);
              B.terminate(`ret ptr ${u}`);
            } else if (arm.kind === "bool") {
              host.declare(`declare ptr @scr_union_new_bool(i32, i1 zeroext)`);
              const u = B.tmp();
              B.line(`${u} = ${ul.call(t.unionId, `ptr`, `new_bool`, `i32 ${i}`, `i1 ${av}`)}`);
              B.terminate(`ret ptr ${u}`);
            } else {
              const rc = vAdapters(host, arm);
              host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
              const u = B.tmp();
              B.line(
                `${u} = ${ul.call(t.unionId, `ptr`, `new_ref`, `i32 ${i}`, `ptr ${av}`, `ptr ${rc.retain}`, `ptr ${rc.release}`, `ptr ${traceArg(host, arm)}`)}`,
              );
              B.terminate(`ret ptr ${u}`);
            }
            B.startBlock(lMiss);
            // A THROW inside a matched arm still propagates: `aok` false
            // with an exception pending is not a miss.
            host.declare(`declare zeroext i1 @scr_exc_pending()`);
            const pe = B.tmp();
            B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
            const lProp = B.newLabel("dau.p");
            const lGo = lAfter ?? B.newLabel("dau.n");
            B.condBr(pe, lProp, lGo);
            B.startBlock(lProp);
            notOk();
            B.terminate(`ret ptr null`);
            B.startBlock(lGo);
          });
        }
        // ── the FUNCTION-ADAPT pass ───────────────────────────────────
        // The C lane's last pass, ported line for line (emit-walkers.ts
        // carries the soundness argument): after every exact pass, a
        // callable takes the first ADAPTABLE func arm in canonical order
        // and rides its adapter. A value that ever WAS one of the arms has
        // already taken that arm by signature above, so the two lanes
        // still tell `(() => number) | (() => string)` apart for every
        // value either of them was boxed from.
        for (const i of order.filter((j) => {
          const arm = def.arms[j]!;
          return (
            arm.kind === "func" &&
            canAdaptDynFuncTo(arm, (id: string) => host.recordsById.get(id), (id: string) => host.unionsById.get(id))
          );
        })) {
          const arm = def.arms[i]! as IrType & { kind: "func" };
          const lTry = B.newLabel("dau.fa");
          const lSkip = B.newLabel("dau.fn");
          B.condBr(kindEq(DK.FUNC), lTry, lSkip);
          B.startBlock(lTry);
          const adapter = this.dynFuncAdapterHelper(arm);
          host.declare(`declare ptr @scr_closure_new(ptr, i64)`);
          host.declare(`declare ptr @scr_box_new(i32)`);
          host.declare(`declare void @scr_box_set_ref(ptr, ptr)`);
          host.declare(`declare void @scr_box_set_thunk_fn(ptr, ptr)`);
          host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
          host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
          const ad = B.tmp();
          B.line(`${ad} = call ptr @scr_closure_new(ptr @${adapter}, i64 2)`);
          const cap0 = B.tmp();
          B.line(`${cap0} = getelementptr inbounds %ScrClosure, ptr ${ad}, i64 1 ; caps[0]`);
          const fbox = B.tmp();
          B.line(`${fbox} = call ptr @scr_box_new(i32 4) ; SCR_BOX_FUNC — traced`);
          B.line(`store ptr ${fbox}, ptr ${cap0}`);
          const clo = B.tmp();
          const rclo = B.tmp();
          {
          const cflag = B.tmp();
          const cnz = B.tmp();
          const cnp = B.tmp();
          const cnd = B.tmp();
          const cnl = B.tmp();
          B.line(`${cflag} = getelementptr inbounds i8, ptr %d, i64 12 ; isdyn: this value IS the closure`);
          B.line(`${cnz} = load i8, ptr ${cflag}`);
          B.line(`${cnp} = icmp ne i8 ${cnz}, 0`);
          B.line(`${cnd} = getelementptr inbounds i8, ptr %d, i64 ${DYN_FN_CLO_OFF} ; ->v.fn.clo (stand-alone node)`);
          B.line(`${cnl} = load ptr, ptr ${cnd}`);
          B.line(`${clo} = select i1 ${cnp}, ptr %d, ptr ${cnl}`);
          }
          B.line(`${rclo} = call ptr @scr_closure_retain_v(ptr ${clo})`);
          B.line(`call void @scr_box_set_ref(ptr ${fbox}, ptr ${rclo})`);
          const cap1 = B.tmp();
          B.line(`${cap1} = getelementptr inbounds ptr, ptr ${cap0}, i64 1 ; caps[1]`);
          const tbox = B.tmp();
          B.line(`${tbox} = call ptr @scr_box_new(i32 0) ; SCR_BOX_F64 — the call descriptor`);
          B.line(`store ptr ${tbox}, ptr ${cap1}`);
          const th = B.tmp();
          {
          const wv = B.tmp();
          const dm = B.tmp();
          const dp = B.tmp();
          B.line(`${dp} = getelementptr inbounds i8, ptr %d, i64 ${DYN_FN_DESC_OFF} ; ->v.fn.desc (a closure keeps it in w, at the same offset)`);
          B.line(`${wv} = load i64, ptr ${dp}`);
          B.line(`${dm} = and i64 ${wv}, -4 ; bits 0 and 1 of w are flags (ext, alias)`);
          B.line(`${dm}.p = inttoptr i64 ${dm} to ptr`);
          B.line(`${th} = load ptr, ptr ${dm}.p ; the descriptor's first member is the thunk`);
          }
          B.line(`call void @scr_box_set_thunk_fn(ptr ${tbox}, ptr ${th})`);
          host.declare(`declare void @scr_dyn_fn_share_props(ptr, ptr)`);
          B.line(`call void @scr_dyn_fn_share_props(ptr ${ad}, ptr %d) ; the adapter is the same function to JS: one own-property table`);
          const rc = vAdapters(host, arm);
          const u = B.tmp();
          B.line(
            `${u} = ${ul.call(t.unionId, `ptr`, `new_ref`, `i32 ${i}`, `ptr ${ad}`, `ptr ${rc.retain}`, `ptr ${rc.release}`, `ptr ${traceArg(host, arm)}`)}`,
          );
          B.terminate(`ret ptr ${u}`);
          B.startBlock(lSkip);
        }
        // No arm survived. The refusal belongs to the CHECKED form above,
        // which is the only caller that has a message to write; here the
        // union reports the miss and the caller tries its own next arm.
        notOk();
        B.terminate(`ret ptr null`);
        break;
      }
      case "func": {
        // The checked-dynamic function boundary, OUT direction: an
        // IDENTICAL boxed signature unwraps the closure directly;
        // anything else wraps in the per-target adapter closure whose
        // caps[0] obj-box owns the dyn value (untraced). NON-adaptable
        // targets have no adapter: exact unwrap or the path-annotated
        // TypeError (the frontend's unwrap-only cast semantics).
        const sigLit = host.cstr(key);
        if (!soft && host.engineModule) {
          // An ENGINE function (a callback the embedded engine hands a typed parameter, a method of an engine-built object) is a
          // function value too: box it so its call is the engine's, then take the ordinary adapter path below.
          host.declare(`declare zeroext i1 @scr_dyn_isl_is_function(ptr)`);
          host.declare(`declare ptr @scr_dyn_isl_fn_box(ptr)`);
          host.declare(`declare void @scr_dyn_release(ptr)`);
          const isJf = B.tmp();
          B.line(`${isJf} = call zeroext i1 @scr_dyn_isl_is_function(ptr %d)`);
          const lJf = B.newLabel("dcf.jf");
          const lNJf = B.newLabel("dcf.nj");
          B.condBr(isJf, lJf, lNJf);
          B.startBlock(lJf);
          const jb = B.tmp();
          const jr = B.tmp();
          B.line(`${jb} = call ptr @scr_dyn_isl_fn_box(ptr %d)`);
          B.line(`${jr} = call ptr @${name}(ptr ${jb}, ptr %path)`);
          B.line(`call void @scr_dyn_release(ptr ${jb})`);
          B.terminate(`ret ptr ${jr}`);
          B.startBlock(lNJf);
        }
        requireKind(DK.FUNC, "dcf");
        host.declare(`declare i32 @strcmp(ptr, ptr)`);
        const sig = B.tmp();
        host.declare(`declare ptr @scr_dyn_fn_sig_of(ptr)`);
        B.line(`${sig} = call ptr @scr_dyn_fn_sig_of(ptr %d) ; ->v.fn.sig`);
        const cmp = B.tmp();
        const same = B.tmp();
        B.line(`${cmp} = call i32 @strcmp(ptr ${sig}, ptr ${sigLit})`);
        B.line(`${same} = icmp eq i32 ${cmp}, 0`);
        const lSame = B.newLabel("dcf.s");
        const lWrap = B.newLabel("dcf.w");
        B.condBr(same, lSame, lWrap);
        B.startBlock(lSame);
        host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
        const clo = B.tmp();
        const r = B.tmp();
        {
        const cflag = B.tmp();
        const cnz = B.tmp();
        const cnp = B.tmp();
        const cnd = B.tmp();
        const cnl = B.tmp();
        B.line(`${cflag} = getelementptr inbounds i8, ptr %d, i64 12 ; isdyn: this value IS the closure`);
        B.line(`${cnz} = load i8, ptr ${cflag}`);
        B.line(`${cnp} = icmp ne i8 ${cnz}, 0`);
        B.line(`${cnd} = getelementptr inbounds i8, ptr %d, i64 ${DYN_FN_CLO_OFF} ; ->v.fn.clo (stand-alone node)`);
        B.line(`${cnl} = load ptr, ptr ${cnd}`);
        B.line(`${clo} = select i1 ${cnp}, ptr %d, ptr ${cnl}`);
        }
        B.line(`${r} = call ptr @scr_closure_retain_v(ptr ${clo})`);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lWrap);
        if (soft) {
          // The ARM form is the PREDICATE's rule and stops at the exact
          // signature: the adapter below would make every function fit
          // every function arm, so `{a: () => number} | {a: () => string}`
          // would take arm 0 for a string-returning value and only throw
          // later, inside the adapter, with the union already wearing the
          // wrong tag. Behind a match the adapter branch was unreachable
          // anyway -- the predicate had already demanded this strcmp.
          notOk();
          B.terminate(`ret ptr null`);
          break;
        }
        // A TARGET with a SPELLED rest slot whose boxed signature is not
        // the same one: the adapter's single parameter IS the packed array
        // and the thunk wants positional arguments, so the pack would have
        // to be SPREAD at the adapter's own runtime arity — which its
        // fixed-size argument vector cannot express. The C lane refuses
        // here for the same reason and with the same wording; the
        // exact-signature fast path above is untouched.
        if ((t.restIn === true && !dynRestApplyable(t)) ||
            !canAdaptDynFuncTo(t, (id: string) => host.recordsById.get(id), (id: string) => host.unionsById.get(id))) {
          const w = t.restIn === true
            ? host.cstr(`function with a rest parameter behind fixed ones (only a value boxed at the identical signature '${key}' can fill it — the pack would have to be prepended to the fixed arguments)`)
            : want;
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${w}, ptr %d)`);
          B.terminate(`ret ptr null`);
          break;
        }
        const adapter = this.dynFuncAdapterHelper(t);
        host.declare(`declare ptr @scr_closure_new(ptr, i64)`);
        host.declare(`declare ptr @scr_box_new(i32)`);
        host.declare(`declare void @scr_box_set_ref(ptr, ptr)`);
        host.declare(`declare void @scr_box_set_thunk_fn(ptr, ptr)`);
        host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
        // An engine function (or bound engine method) crossing again is the adapter it crossed as: remembered by the engine value.
        if (host.engineModule) {
          host.declare(`declare ptr @scr_dyn_fn_adapter_find(ptr, ptr)`);
          host.declare(`declare void @scr_dyn_fn_adapter_remember(ptr, ptr, ptr)`);
          const hitFn = B.tmp();
          const hitNull = B.tmp();
          B.line(`${hitFn} = call ptr @scr_dyn_fn_adapter_find(ptr %d, ptr @${adapter})`);
          B.line(`${hitNull} = icmp eq ptr ${hitFn}, null`);
          const lMiss = B.newLabel("dcf.am");
          const lHit = B.newLabel("dcf.ah");
          B.condBr(hitNull, lMiss, lHit);
          B.startBlock(lHit);
          B.terminate(`ret ptr ${hitFn}`);
          B.startBlock(lMiss);
        }
        const a = B.tmp();
        B.line(`${a} = call ptr @scr_closure_new(ptr @${adapter}, i64 ${host.engineModule ? 3 : 2})`);
        const capp = B.tmp();
        // caps[0] is one WHOLE %ScrClosure past the base — never a byte
        // literal: the struct grew a field and every hardcoded 32 in this
        // backend became a write into it instead.
        B.line(`${capp} = getelementptr inbounds %ScrClosure, ptr ${a}, i64 1 ; caps[0]`);
        // caps[0]: the adapted function's CLOSURE in a FUNC box, which the
        // collector traces by construction. The whole ScrDyn used to ride
        // here in an untraced obj-box, and a dyn carries no cycle header —
        // see the C lane's dynCheckHelper for the ring that leaked.
        const fbox = B.tmp();
        B.line(`${fbox} = call ptr @scr_box_new(i32 4) ; SCR_BOX_FUNC`);
        B.line(`store ptr ${fbox}, ptr ${capp}`);
        const clo2 = B.tmp();
        const rclo = B.tmp();
        {
        const cflag = B.tmp();
        const cnz = B.tmp();
        const cnp = B.tmp();
        const cnd = B.tmp();
        const cnl = B.tmp();
        B.line(`${cflag} = getelementptr inbounds i8, ptr %d, i64 12 ; isdyn: this value IS the closure`);
        B.line(`${cnz} = load i8, ptr ${cflag}`);
        B.line(`${cnp} = icmp ne i8 ${cnz}, 0`);
        B.line(`${cnd} = getelementptr inbounds i8, ptr %d, i64 ${DYN_FN_CLO_OFF} ; ->v.fn.clo (stand-alone node)`);
        B.line(`${cnl} = load ptr, ptr ${cnd}`);
        B.line(`${clo2} = select i1 ${cnp}, ptr %d, ptr ${cnl}`);
        }
        B.line(`${rclo} = call ptr @scr_closure_retain_v(ptr ${clo2})`);
        B.line(`call void @scr_box_set_ref(ptr ${fbox}, ptr ${rclo})`);
        // caps[1]: that closure's thunk, in a scalar box — a function
        // pointer owns nothing and no ring can pass through it.
        const capp1 = B.tmp();
        B.line(`${capp1} = getelementptr inbounds ptr, ptr ${capp}, i64 1 ; caps[1]`);
        const tbox = B.tmp();
        B.line(`${tbox} = call ptr @scr_box_new(i32 0) ; SCR_BOX_F64`);
        B.line(`store ptr ${tbox}, ptr ${capp1}`);
        const th = B.tmp();
        {
        const wv = B.tmp();
        const dm = B.tmp();
        const dp = B.tmp();
        B.line(`${dp} = getelementptr inbounds i8, ptr %d, i64 ${DYN_FN_DESC_OFF} ; ->v.fn.desc (a closure keeps it in w, at the same offset)`);
        B.line(`${wv} = load i64, ptr ${dp}`);
        B.line(`${dm} = and i64 ${wv}, -4 ; bits 0 and 1 of w are flags (ext, alias)`);
        B.line(`${dm}.p = inttoptr i64 ${dm} to ptr`);
        B.line(`${th} = load ptr, ptr ${dm}.p ; the descriptor's first member is the thunk`);
        }
        B.line(`call void @scr_box_set_thunk_fn(ptr ${tbox}, ptr ${th})`);
        host.declare(`declare void @scr_dyn_fn_share_props(ptr, ptr)`);
        B.line(`call void @scr_dyn_fn_share_props(ptr ${a}, ptr %d) ; the adapter is the same function to JS: one own-property table`);
        if (host.engineModule) B.line(`call void @scr_dyn_fn_adapter_remember(ptr %d, ptr @${adapter}, ptr ${a})`);
        B.terminate(`ret ptr ${a}`);
        break;
      }
      default: {
        // Runtime HANDLE targets: a tag-checked reference unwrap (+1 —
        // identity, no copy; the runtime throws the path-annotated
        // TypeError on any other kind or tag). No union arm can be one:
        // the match predicate refused these kinds outright, so the arm
        // form refuses them in exactly the same place.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h && soft) {
          // A union ARM / nested leaf: the tag test decides, the unbox cannot
          // then fail.
          host.declare(`declare zeroext i1 @scr_dyn_handle_is(ptr, i32)`);
          softPre("dah", () => {
            const c = B.tmp();
            B.line(`${c} = call zeroext i1 @scr_dyn_handle_is(ptr %d, i32 ${dynHandleTagNum(t.kind)})`);
            return c;
          });
          host.declare(`declare ptr @scr_dyn_handle_unbox(ptr, i32, ptr, ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_handle_unbox(ptr %d, i32 ${dynHandleTagNum(t.kind)}, ptr %path, ptr ${want})`);
          if (t.kind === "procStream") {
            // procStream's LLVM value is the fd double; the box's pointer IS the fd.
            const pi = B.tmp();
            B.line(`${pi} = ptrtoint ptr ${r} to i64`);
            const pd = B.tmp();
            B.line(`${pd} = uitofp i64 ${pi} to double`);
            B.terminate(`ret double ${pd}`);
          } else B.terminate(`ret ptr ${r}`);
          break;
        }
        if (h && !soft) {
          host.declare(`declare ptr @scr_dyn_handle_unbox(ptr, i32, ptr, ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_handle_unbox(ptr %d, i32 ${dynHandleTagNum(t.kind)}, ptr %path, ptr ${want})`);
          if (t.kind === "procStream") {
            // procStream's LLVM value is the fd double; the box's pointer IS the fd.
            const pi = B.tmp();
            B.line(`${pi} = ptrtoint ptr ${r} to i64`);
            const pd = B.tmp();
            B.line(`${pd} = uitofp i64 ${pi} to double`);
            B.terminate(`ret double ${pd}`);
          } else B.terminate(`ret ptr ${r}`);
          break;
        }
        throw new LlvmUnsupportedError(`${soft ? "dynArm" : "type"}:${t.kind}`);
      }
    }
  }

  /* ── toDynHelper (emit-walkers.ts, ported) ─────────────────────────── */

  /** `sc_td_<n>(<T> v) -> ptr` — build a fresh dyn value from a
   * static one (+1), DEEP-COPYING composites. Borrows the operand.
   * Never throws. */
  /** The CONVERSION TABLE a boxed typed Map/Set carries (`ScrDynMapOps`):
   * emit-walkers.ts's dynMapOpsHelper, ported. Returns `@sc_mo_<n>`, or null
   * when a key or value type has no dyn form (no table: the box keeps the
   * loud ladder). The table is a six-pointer constant in the struct's field
   * order: key_to_dyn, val_to_dyn, key_probe, key_check, key_drop,
   * val_check. A slot is the i64 the ScrMap stores: a double's bits, 0/1, or
   * the pointer. */
  dynMapOpsHelper(t: IrType): string | null {
    if (t.kind !== "map" && t.kind !== "set") throw new Error("llvm emitter bug: map ops of a non-map");
    const key = `ops:${typeKey(t)}`;
    const existing = this.toDynFns.get(key);
    if (existing !== undefined) return existing === "" ? null : existing;
    const kt = t.kind === "map" ? t.key : t.elem;
    const vt = t.kind === "map" ? t.value : null;
    const getRec = (id: string) => this.host.recordsById.get(id);
    const getUni = (id: string) => this.host.unionsById.get(id);
    const drivable = (x: IrType): boolean =>
      canConvertToDyn(x, getRec, getUni) && canDynCheckTo(x, getRec, getUni);
    if (!drivable(kt) || (vt !== null && !drivable(vt))) {
      this.toDynFns.set(key, "");
      return null;
    }
    const n = this.toDynFns.size;
    const sym = `@sc_mo_${n}`;
    this.toDynFns.set(key, sym);
    const host = this.host;
    host.declare(`declare void @scr_dyn_check_fail(ptr, ptr, ptr)`);
    host.declare(`declare zeroext i1 @scr_exc_pending()`);
    /** i64 slot -> the type's value (double / i1 / ptr). */
    const slotToVal = (B: BlockBuilder, x: IrType, s: string): string => {
      const r = B.tmp();
      if (x.kind === "f64") B.line(`${r} = bitcast i64 ${s} to double`);
      else if (x.kind === "bool") B.line(`${r} = icmp ne i64 ${s}, 0`);
      else B.line(`${r} = inttoptr i64 ${s} to ptr`);
      return r;
    };
    const valToSlot = (B: BlockBuilder, x: IrType, v: string): string => {
      const r = B.tmp();
      if (x.kind === "f64") B.line(`${r} = bitcast double ${v} to i64`);
      else if (x.kind === "bool") B.line(`${r} = zext i1 ${v} to i64`);
      else B.line(`${r} = ptrtoint ptr ${v} to i64`);
      return r;
    };
    const def = (head: string, B: BlockBuilder): void => {
      this.defs.push(`define internal ${head} ${FN_ATTRS} {`, B.render(), `}`, ``);
    };
    // slot -> dyn
    const toDyn = (suffix: string, x: IrType): string => {
      const B = new BlockBuilder();
      const v = slotToVal(B, x, "%s");
      const r = B.tmp();
      B.line(`${r} = call ptr @${this.toDynHelper(x)}(${this.valTy(x)} ${v})`);
      B.terminate(`ret ptr ${r}`);
      const fname = `sc_${suffix}_${n}`;
      def(`ptr @${fname}(i64 %s)`, B);
      return `ptr @${fname}`;
    };
    const kToDyn = toDyn("mk", kt);
    const vToDyn = vt !== null ? toDyn("mv", vt) : "ptr null";
    // soft probe: false = a miss
    {
      const B = new BlockBuilder();
      const ok = B.tmp();
      B.line(`${ok} = alloca i1`);
      B.line(`store i1 true, ptr ${ok}`);
      const v = B.tmp();
      B.line(`${v} = call ${this.valTy(kt)} @${this.dynArmHelper(kt)}(ptr %d, ptr null, ptr ${ok})`);
      const okv = B.tmp();
      B.line(`${okv} = load i1, ptr ${ok}`);
      const lOk = B.newLabel("mp.ok");
      const lBad = B.newLabel("mp.no");
      B.condBr(okv, lOk, lBad);
      B.startBlock(lBad);
      B.terminate(`ret i1 false`);
      B.startBlock(lOk);
      const s = valToSlot(B, kt, v);
      B.line(`store i64 ${s}, ptr %out`);
      B.terminate(`ret i1 true`);
      def(`zeroext i1 @sc_mp_${n}(ptr %d, ptr %out)`, B);
    }
    // hard check (key, then value)
    const check = (suffix: string, x: IrType): void => {
      const B = new BlockBuilder();
      const v = B.tmp();
      B.line(`${v} = call ${this.valTy(x)} @${this.dynCheckHelper(x)}(ptr %d, ptr null)`);
      const pe = B.tmp();
      B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
      const lBad = B.newLabel("mc.bad");
      const lOk = B.newLabel("mc.ok");
      B.condBr(pe, lBad, lOk);
      B.startBlock(lBad);
      B.terminate(`ret i1 false`);
      B.startBlock(lOk);
      const s = valToSlot(B, x, v);
      B.line(`store i64 ${s}, ptr %out`);
      B.terminate(`ret i1 true`);
      def(`zeroext i1 @sc_${suffix}_${n}(ptr %d, ptr %out)`, B);
    };
    check("mc", kt);
    let kDrop = "ptr null";
    if (isRefCounted(kt)) {
      const B = new BlockBuilder();
      const p = B.tmp();
      B.line(`${p} = inttoptr i64 %s to ptr`);
      B.line(`call void ${vAdapters(host, kt).release}(ptr ${p})`);
      B.terminate(`ret void`);
      def(`void @sc_md_${n}(i64 %s)`, B);
      kDrop = `ptr @sc_md_${n}`;
    }
    let vCheck = "ptr null";
    if (vt !== null) {
      check("mx", vt);
      vCheck = `ptr @sc_mx_${n}`;
    }
    host.dynMapOpsGlobal(
      `sc_mo_${n}`,
      `[6 x ptr] [${kToDyn}, ${vToDyn}, ptr @sc_mp_${n}, ptr @sc_mc_${n}, ${kDrop}, ${vCheck}] ; dyn map ops ${typeKey(t)}`,
    );
    return sym;
  }

  toDynHelper(t: IrType): string {
    const key = typeKey(t);
    const existing = this.toDynFns.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_td", key, this.toDynFns.size);
    this.toDynFns.set(key, name);
    const host = this.host;
    const B = new BlockBuilder();
    switch (t.kind) {
      case "f64": {
        host.declare(`declare ptr @scr_dyn_new_num(double)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_num(double %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bool": {
        host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_bool(i1 %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "string": {
        host.declare(`declare ptr @scr_dyn_new_str_conv(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        // a string held once cannot have another box: one load and compare of its count, no call into the cache (the C twin is the ternary in emit-walkers.ts)
        const rc = B.tmp();
        const shared = B.tmp();
        const lShared = B.newLabel("str.sh");
        const lOnce = B.newLabel("str.once");
        B.line(`${rc} = load i32, ptr %v`);
        B.line(`${shared} = icmp uge i32 ${rc}, 2`);
        B.condBr(shared, lShared, lOnce);
        B.startBlock(lShared);
        const r1 = B.tmp();
        B.line(`${r1} = call ptr @scr_dyn_new_str_conv(ptr %v) ; retains v; a string someone else also holds shares its one box`);
        B.terminate(`ret ptr ${r1}`);
        B.startBlock(lOnce);
        const r2 = B.tmp();
        B.line(`${r2} = call ptr @scr_dyn_new_str(ptr %v) ; retains v`);
        B.terminate(`ret ptr ${r2}`);
        break;
      }
      case "object": {
        // %Error keeps the checked-dynamic tree's ERROR ENCODING; every
        // other class boxes BY REFERENCE through its emitted descriptor —
        // the C walker's arm exactly.
        if (!isDynErrorClass(t.className)) {
          // A per-evaluation STATIC SIDE boxes as a class VALUE (a function
          // object holding the evaluation); the C walker's arm exactly.
          const evalStatic = EVAL_STATIC_CLASSES.has(t.className);
          const ctor = evalStatic ? "scr_dyn_new_evalclass" : "scr_dyn_new_objinst";
          host.declare(`declare ptr @${ctor}(ptr, ptr)`);
          const desc = host.dynClassDesc(t.className);
          const r = B.tmp();
          B.line(`${r} = call ptr @${ctor}(ptr %v, ptr ${desc})`);
          B.terminate(`ret ptr ${r}`);
          break;
        }
        host.declare(`declare ptr @scr_dyn_from_error(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_from_error(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "classval": {
        // A CLASS VALUE boxes as the class's one function object
        // (scr_dyn_class_value resolves the descriptor from the class
        // object's preorder position). The descriptor of the static type's
        // class -- and so of every descendant, which `classval:C` may hold --
        // is interned HERE so the registry the lookup reads has it. The C
        // walker's arm exactly.
        host.dynClassDesc(t.className);
        host.declare(`declare ptr @scr_dyn_class_value(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_class_value(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "dyn": {
        const r = this.retainDyn(B, "%v");
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bigint": {
        // The digits, retained into the box. The constructor is the
        // GATED unit's — it installs the ops table the always-linked dyn
        // core dispatches through — and a program reaching this line
        // necessarily links that unit. The C twin's arm.
        host.declare(`declare ptr @scr_dyn_from_big(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_from_big(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bytes": {
        // Shared by REFERENCE, not copied — see the C emitter's twin: a
        // typed array's static and dyn representations are the same
        // refcounted ScrBytes, so the boundary aliases like Node.
        // bytes<buf> (ArrayBuffer) shares the payload the same way and
        // lands in its OWN kind — the C twin's note has the argument.
        {
          const bk = DYN_BYTES_KINDS.get(t.elem);
          if (!bk) throw new Error(`llvm emitter bug: to-dyn of bytes<${t.elem}>`);
          const fn = bk.dk === "ARRBUF" ? "scr_dyn_new_arrbuf_ref" : "scr_dyn_new_bytes_ref";
          host.declare(`declare ptr @${fn}(ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @${fn}(ptr %v)`);
          B.terminate(`ret ptr ${r}`);
        }
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId);
        if (!shape) throw new Error(`llvm emitter bug: to-dyn of unknown shape ${t.shapeId}`);
        const struct = mangleRecordStruct(t.shapeId);
        const fieldIndex = new Map(shape.fields.map((f, i) => [f.name, i + 1]));
        // VIEW GRANT: a view converts to the OBJECT it is a view of - the same object, not a copy.
        if (!shape.tuple && shape.view === true) {
          const vp = B.tmp();
          B.line(`${vp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
          const vw = B.tmp();
          B.line(`${vw} = load ptr, ptr ${vp}`);
          const isV = B.tmp();
          B.line(`${isV} = icmp ne ptr ${vw}, null`);
          const lV = B.newLabel("tdv.y");
          const lN = B.newLabel("tdv.n");
          B.condBr(isV, lV, lN);
          B.startBlock(lV);
          // A struct view crosses as what its source would be (a copy that remembers its origin); a view of an object is that object.
          host.declare(`declare ptr @scr_rec_view_cross(ptr)`);
          const vx = B.tmp();
          B.line(`${vx} = call ptr @scr_rec_view_cross(ptr ${vw})`);
          B.terminate(`ret ptr ${vx}`);
          B.startBlock(lN);
        }
        const loadFieldOf = (fname: string, ft: IrType): string => {
          const p = B.tmp();
          B.line(`${p} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${fieldIndex.get(fname)!} ; .${fname}`);
          const raw = B.tmp();
          B.line(`${raw} = load ${llFieldType(ft)}, ptr ${p}`);
          if (llFieldType(ft) !== "i8") return raw;
          const b = B.tmp();
          B.line(`${b} = trunc i8 ${raw} to i1`);
          return b;
        };
        host.declare(`declare void @scr_dyn_obj_set(ptr, ptr, i64, ptr)`);
        host.declare(`declare void @scr_dyn_obj_set_member(ptr, ptr, i64, ptr)`);
        host.declare(`declare void @scr_dyn_obj_set_lit(ptr, ptr, i64, ptr)`);
        // CYCLE-CAPABLE shapes guard the deep copy: enter TRAPS on a value
        // already being converted (a cyclic value has no finite dyn copy —
        // SEMANTICS.md; the C emitter's contract exactly).
        const cyclicRec = traceAdapter(host, t) !== null;
        if (cyclicRec) {
          host.declare(`declare void @scr_dyn_from_enter(ptr)`);
          host.declare(`declare void @scr_dyn_from_leave()`);
          B.line(`call void @scr_dyn_from_enter(ptr %v)`);
        }
        if (shape.tuple) {
          // A tuple converts as the JSON ARRAY it is everywhere else.
          host.declare(`declare ptr @scr_dyn_new_arr()`);
          host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const d = B.tmp();
          B.line(`${d} = call ptr @scr_dyn_new_arr()`);
          for (const f of byIndex) {
            const fv = loadFieldOf(f.name, f.type);
            const conv = B.tmp();
            // A FUNCTION field boxes through the closure path — stranded when
          // its signature has no dyn call thunk — since the per-type
          // converter has no case for a closure.
          if (f.type.kind === "func") {
            const fbox = canBoxFuncIntoDyn(f.type, (id: string) => this.host.recordsById.get(id), (id: string) => this.host.unionsById.get(id))
              ? this.dynFuncBoxHelper(f.type)
              : this.strandedDynFuncBoxHelper(f.type, f.name);
            B.line(`${conv} = call ptr @${fbox}(ptr ${fv}, ptr null, ptr null)`);
          } else {
            B.line(`${conv} = call ptr @${this.toDynHelper(f.type)}(${this.valTy(f.type)} ${fv})`);
          }
            B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${conv})`);
          }
          if (cyclicRec) B.line(`call void @scr_dyn_from_leave()`);
          B.terminate(`ret ptr ${d}`);
          break;
        }
        // The C lane's row: a shape interned from a BUILTIN carries how
        // Node renders it, and both halves already existed in the dyn
        // encoding (ScrDyn.null_proto, ScrDyn.v.obj.cname).
        const d = B.tmp();
        // emit-walkers.ts carries the whole argument for both halves,
        // including why an ARMED shape asks the INSTANCE rather than
        // folding the claim away for the whole shape (which was a silent
        // PASS on deepStrictEqual).
        const npRule = nullProtoRule(shape);
        if (npRule.kind === "const") {
          if (npRule.value) {
            host.declare(`declare ptr @scr_dyn_new_obj_null_proto()`);
            B.line(`${d} = call ptr @scr_dyn_new_obj_null_proto()`);
          } else {
            host.declare(`declare ptr @scr_dyn_new_obj()`);
            B.line(`${d} = call ptr @scr_dyn_new_obj()`);
          }
        } else {
          host.declare(`declare ptr @scr_dyn_new_obj_flavor(i32)`);
          const mi = ownMaskSlotIndex(shape);
          const vp = B.tmp();
          B.line(`${vp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${mi}, i64 0 ; own-mask byte 0`);
          const v0 = B.tmp();
          B.line(`${v0} = load i8, ptr ${vp}`);
          const valid = B.tmp();
          B.line(`${valid} = icmp ne i8 ${v0}, 0`);
          const srcAnd = B.tmp();
          B.line(`${srcAnd} = and i8 ${v0}, ${OWNMASK_SRC_NULL_PROTO}`);
          const srcNp = B.tmp();
          B.line(`${srcNp} = icmp ne i8 ${srcAnd}, 0`);
          const chosen = B.tmp();
          B.line(`${chosen} = select i1 ${valid}, i1 ${srcNp}, i1 ${npRule.claim ? "true" : "false"}`);
          const flag = B.tmp();
          B.line(`${flag} = zext i1 ${chosen} to i32`);
          B.line(`${d} = call ptr @scr_dyn_new_obj_flavor(i32 ${flag})`);
        }
        if (shape.builtin?.ctorName) {
          host.declare(`declare void @scr_dyn_obj_set_ctor_name(ptr, ptr)`);
          B.line(`call void @scr_dyn_obj_set_ctor_name(ptr ${d}, ptr ${host.cstr(shape.builtin.ctorName)})`);
        }
        // The INHERITED half of an armed shape's members, built lazily and
        // linked as the fresh object's [[Prototype]] at the end. An alloca
        // rather than a register because the block structure below has
        // several predecessors reaching the link.
        const protoSlot = B.slot();
        if (shape.ownmask) {
          B.entryAllocas.push(`${protoSlot} = alloca ptr`);
          B.line(`store ptr null, ptr ${protoSlot}`);
        }
        // Keys insert in DECLARED order (JS insertion order); fields
        // declaredOrder OMITS are INTERNAL SLOTS and never become keys —
        // emit-walkers.ts carries the whole argument.
        const byName = new Map(shape.fields.map((f) => [f.name, f]));
        // An ACCESSOR-carrying shape lists its full literal order (see
        // emit-walkers.ts, the C row): each accessor sits among the data keys,
        // and its %get:/%set: slots are not internal slots.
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
        // The members every value of this shape certainly has (emit-walkers.ts's row): the table is sized for them once.
        if (!shape.ownmask && !accShape) {
          const certain = dynFields.filter(
            (f) => !internal.has(f.name) && !f.name.startsWith("__@") && !isUndefinedArmedUnion(f.type, (id: string) => this.host.unionsById.get(id)),
          ).length;
          if (certain >= 2) {
            host.declare(`declare void @scr_dyn_obj_reserve(ptr, i64)`);
            B.line(`call void @scr_dyn_obj_reserve(ptr ${d}, i64 ${certain})`);
          }
        }
        const emitMember = (f: { name: string; type: IrType }, acc: LlMemberAcc): void => {
          const klen = acc.klen;
          if (accProps.has(f.name) && !byName.has(f.name)) {
            // An ACCESSOR property: the getter and setter closures boxed like
            // any func field, installed through the runtime's accessor define
            // (both halves BORROWED, the key's position recorded). An absent
            // half is the undefined singleton.
            const getF = shape.fields.find((x) => x.name === `%get:${f.name}`);
            const setF = shape.fields.find((x) => x.name === `%set:${f.name}`);
            const boxOf = (sf: { name: string; type: IrType } | undefined): string | null => {
              if (!sf || sf.type.kind !== "func") return null;
              const fp = B.tmp();
              B.line(`${fp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${fieldIndex.get(sf.name)!} ; .${sf.name}`);
              const fc = B.tmp();
              B.line(`${fc} = load ptr, ptr ${fp}`);
              const fbox = canBoxFuncIntoDyn(sf.type, (id: string) => this.host.recordsById.get(id), (id: string) => this.host.unionsById.get(id))
                ? this.dynFuncBoxHelper(sf.type)
                : this.strandedDynFuncBoxHelper(sf.type, sf.name);
              const bx = B.tmp();
              B.line(`${bx} = call ptr @${fbox}(ptr ${fc}, ptr null, ptr null)`);
              return bx;
            };
            const g = boxOf(getF);
            const s = boxOf(setF);
            const undef = this.undef(B);
            const gSel = g ?? undef;
            const sSel = s ?? undef;
            host.declare(`declare void @scr_dyn_obj_define_accessor(ptr, ptr, i64, ptr, ptr, i1, i1)`);
            host.declare(`declare void @scr_dyn_release(ptr)`);
            B.line(`call void @scr_dyn_obj_define_accessor(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${gSel}, ptr ${sSel}, i1 true, i1 true) ; accessor ${f.name}`);
            if (g) B.line(`call void @scr_dyn_release(ptr ${g}) ; the getter box`);
            if (s) B.line(`call void @scr_dyn_release(ptr ${s}) ; the setter box`);
            return;
          }
          // THE ABSENT SLOT IS NOT READABLE - emit-walkers.ts's row, and
          // here the branch has to come before the LOAD as well as before
          // the conversion. On a shape a literal COMPLETED a required field
          // of, that slot holds the allocator's zero and the toDyn call one
          // line down dereferences it. Folds away on every shape no
          // completion targeted, so a crossing-armed shape's .ll is
          // unchanged.
          const liveBit = shape.reqabsent === true ? maskKeyBit(shape, f.name) : null;
          let liveEnd: string | null = null;
          if (liveBit) {
            const lvp = B.tmp();
            B.line(
              `${lvp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 0 ; ${f.name} completed?`,
            );
            const lv0 = B.tmp();
            B.line(`${lv0} = load i8, ptr ${lvp}`);
            const lcm = B.tmp();
            B.line(`${lcm} = and i8 ${lv0}, ${OWNMASK_COMPLETED}`);
            const notC = B.tmp();
            B.line(`${notC} = icmp eq i8 ${lcm}, 0`);
            const lbp = B.tmp();
            B.line(
              `${lbp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 ${liveBit.byte}`,
            );
            const lbv = B.tmp();
            B.line(`${lbv} = load i8, ptr ${lbp}`);
            const lan = B.tmp();
            B.line(`${lan} = and i8 ${lbv}, ${liveBit.bit}`);
            const lset = B.tmp();
            B.line(`${lset} = icmp ne i8 ${lan}, 0`);
            const live = B.tmp();
            B.line(`${live} = or i1 ${notC}, ${lset}`);
            const lY = B.newLabel("tdl.y");
            liveEnd = B.newLabel("tdl.e");
            B.condBr(live, lY, liveEnd);
            B.startBlock(lY);
          }
          const fv = acc.load();
          const conv = B.tmp();
          // Same rule as the ordered pass above: a FUNCTION field boxes
          // through the closure path, stranded when its signature has no
          // dyn call thunk.
          if (f.type.kind === "func") {
            const fbox = canBoxFuncIntoDyn(f.type, (id: string) => this.host.recordsById.get(id), (id: string) => this.host.unionsById.get(id))
              ? this.dynFuncBoxHelper(f.type)
              : this.strandedDynFuncBoxHelper(f.type, f.name);
            B.line(`${conv} = call ptr @${fbox}(ptr ${fv}, ptr null, ptr null)`);
          } else {
            B.line(`${conv} = call ptr @${this.toDynHelper(f.type)}(${this.valTy(f.type)} ${fv})`);
          }
          // The C emitter's rule, same reasoning: an undefined-armed
          // field's key exists exactly when its run-time tag is not the
          // undefined arm, so the store is presence-gated. See
          // scr_dyn_obj_set_present in scr_json.c.
          // An INTERNAL SLOT is not a key and takes neither rule.
          if (internal.has(f.name)) {
            const sk = slotStorageKey(shape, f.name);
            host.declare(`declare void @scr_dyn_obj_set_slot(ptr, ptr, i64, ptr)`);
            B.line(`call void @scr_dyn_obj_set_slot(ptr ${d}, ptr ${host.cstr(sk)}, i64 ${Buffer.byteLength(sk, "utf8")}, ptr ${conv}) ; slot ${sk}`);
            return;
          }
          // A SYMBOL-KEYED member (`__@name@id`): hidden non-enumerable, the C
          // lane's row (emit-walkers.ts).
          if (f.name.startsWith("__@") && liveEnd === null) {
            host.declare(`declare void @scr_dyn_obj_set_symkey(ptr, ptr, i64, ptr, i1 zeroext)`);
            const absentOk = isUndefinedArmedUnion(f.type, (id: string) => this.host.unionsById.get(id));
            B.line(`call void @scr_dyn_obj_set_symkey(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}, i1 ${absentOk ? "true" : "false"}) ; ${f.name}`);
            return;
          }
          // No '%'-spelling test: internalSlotFields above is the whole
          // exemption, and it is the STRICTER one - a user's own "%dtype"
          // IS in its shape's declaredOrder, so it is an ordinary key and
          // takes the mask like any other. emit-walkers.ts's row.
          const maskBitF = maskKeyBit(shape, f.name);
          const setPresent = (): void => {
            if (isUndefinedArmedUnion(f.type, (id: string) => this.host.unionsById.get(id))) {
              host.declare(`declare void @scr_dyn_obj_set_present_lit(ptr, ptr, i64, ptr)`);
              B.line(`call void @scr_dyn_obj_set_present_lit(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}) ; ${f.name}`);
            } else {
              B.line(`call void @scr_dyn_obj_set_lit(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}) ; ${f.name}`);
            }
          };
          if (maskBitF === null) {
            setPresent();
          } else {
            // The crossing MATERIALISES the key list, so it is the last
            // place the source object's own keys can still be told from
            // the shape's declared field list — emit-walkers.ts's row. An
            // instance a dynCheck builder wrote answers from its mask;
            // every other one falls through to the undefined-arm rule.
            host.declare(`declare void @scr_dyn_release(ptr)`);
            const bit = maskBitF;
            const vp = B.tmp();
            B.line(
              `${vp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 0`,
            );
            const v0 = B.tmp();
            B.line(`${v0} = load i8, ptr ${vp}`);
            const valid = B.tmp();
            B.line(`${valid} = icmp ne i8 ${v0}, 0`);
            const lM = B.newLabel("tdm.m");
            const lB = B.newLabel("tdm.b");
            const lE = B.newLabel("tdm.e");
            B.condBr(valid, lM, lB);
            B.startBlock(lM);
            const bp = B.tmp();
            B.line(
              `${bp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${ownMaskSlotIndex(shape)}, i64 ${acc.byte(bit)}`,
            );
            const bv = B.tmp();
            B.line(`${bv} = load i8, ptr ${bp}`);
            const an = B.tmp();
            B.line(`${an} = and i8 ${bv}, ${acc.bit(bit)}`);
            const own = B.tmp();
            B.line(`${own} = icmp ne i8 ${an}, 0`);
            const lS = B.newLabel("tdm.s");
            const lD = B.newLabel("tdm.d");
            B.condBr(own, lS, lD);
            B.startBlock(lS);
            B.line(`call void @scr_dyn_obj_set_lit(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}) ; ${f.name}`);
            B.br(lE);
            B.startBlock(lD);
            // AN INHERITED MEMBER IS DEMOTED, NOT DELETED — emit-walkers.ts
            // carries the whole argument. Dropping it made Object.keys
            // right and broke every READ on the far side (zapo's app-state
            // sync lost its keys); JS keeps it reachable through the
            // prototype chain, so the conversion rebuilds that chain.
            {
              host.declare(`declare ptr @scr_dyn_new_obj()`);
              const pv = B.tmp();
              B.line(`${pv} = load ptr, ptr ${protoSlot}`);
              const kd = this.kindOf(B, conv);
              const isUndef = B.tmp();
              B.line(`${isUndef} = icmp eq i32 ${kd}, ${DK.UNDEF}`);
              const lDrop = B.newLabel("tdp.x");
              const lKeep = B.newLabel("tdp.k");
              const lHave = B.newLabel("tdp.h");
              const lMake = B.newLabel("tdp.m");
              const lPut = B.newLabel("tdp.p");
              B.condBr(isUndef, lDrop, lKeep);
              B.startBlock(lDrop);
              B.line(`call void @scr_dyn_release(ptr ${conv}) ; absent on the source object entirely`);
              B.br(lE);
              B.startBlock(lKeep);
              if (!shape.srcproto) {
                // A shape armed for OPTIONAL members only (no crossing built
                // it) has no inherited members to demote: a value in the
                // slot under a clear bit is a member whose bit nobody set,
                // and dropping it to a synthesised prototype would lose the
                // key. It is own (emit-walkers.ts's row).
                B.line(`call void @scr_dyn_obj_set_lit(ptr ${d}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}) ; ${f.name}`);
                B.br(lE);
              } else {
              if (shape.srcproto) {
                // The SOURCE's own chain still answers this member, so
                // linking it at the tail IS the demotion and there is
                // nothing to synthesise — which is what keeps [[Prototype]]
                // identity across the crossing (emit-walkers.ts's row).
                host.declare(`declare i32 @scr_dyn_proto_has(ptr, ptr, i64)`);
                const sp = B.tmp();
                B.line(
                  `${sp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${srcProtoSlotIndex(shape)}`,
                );
                const spv = B.tmp();
                B.line(`${spv} = load ptr, ptr ${sp}`);
                const hs = B.tmp();
                B.line(`${hs} = call i32 @scr_dyn_proto_has(ptr ${spv}, ptr ${acc.key()}, i64 ${klen})`);
                const hsb = B.tmp();
                B.line(`${hsb} = icmp ne i32 ${hs}, 0`);
                const lChain = B.newLabel("tdp.c");
                const lSynth = B.newLabel("tdp.s");
                B.condBr(hsb, lChain, lSynth);
                B.startBlock(lChain);
                B.line(`call void @scr_dyn_release(ptr ${conv}) ; the source's own chain carries it`);
                B.br(lE);
                B.startBlock(lSynth);
              }
              const hasP = B.tmp();
              B.line(`${hasP} = icmp ne ptr ${pv}, null`);
              B.condBr(hasP, lHave, lMake);
              B.startBlock(lMake);
              const np = B.tmp();
              B.line(`${np} = call ptr @scr_dyn_new_obj() ; inherited members`);
              B.line(`store ptr ${np}, ptr ${protoSlot}`);
              B.br(lPut);
              B.startBlock(lHave);
              B.br(lPut);
              B.startBlock(lPut);
              const pp = B.tmp();
              B.line(`${pp} = load ptr, ptr ${protoSlot}`);
              B.line(`call void @scr_dyn_obj_set_lit(ptr ${pp}, ptr ${acc.key()}, i64 ${klen}, ptr ${conv}) ; inherited .${f.name}`);
              B.br(lE);
              }
            }
            B.startBlock(lB);
            setPresent();
            B.br(lE);
            B.startBlock(lE);
          }
          if (liveEnd !== null) {
            B.br(liveEnd);
            B.startBlock(liveEnd);
          }
        };
        // The unrolled spelling of one member's operands: the constants the code always used.
        const memberAcc = (f: { name: string; type: IrType }): LlMemberAcc => ({
          key: () => host.cstr(f.name),
          klen: String(Buffer.byteLength(f.name, "utf8")),
          load: () => loadFieldOf(f.name, f.type),
          byte: (b) => String(b.byte),
          bit: (b) => String(b.bit),
        });
        // A member is INTERCHANGEABLE with its neighbours when nothing below depends on it but its operands: not an accessor, an internal slot, a symbol
        // key, a function (its box helper is named by the member) or one that tests the completion bit; then its handling is decided by its type and by
        // whether it owns an own-mask bit, which is the signature. (The C twin compares the emitted text of the blocks instead: field-loop.ts.)
        const memberSig = (f: { name: string; type: IrType }): string | null => {
          if (accProps.has(f.name) && !byName.has(f.name)) return null;
          if (internal.has(f.name) || f.name.startsWith("__@") || f.type.kind === "func") return null;
          if (shape.reqabsent === true && maskKeyBit(shape, f.name) !== null) return null;
          return `${typeKey(f.type)}|${maskKeyBit(shape, f.name) === null ? "n" : "m"}`;
        };
        const emitMemberLoop = (fs: { name: string; type: IrType }[]): void => {
          const f0 = fs[0]!;
          const hasBit = maskKeyBit(shape, f0.name) !== null;
          const keys = fs.map((f) => f.name);
          const pool = host.cstr(keys.join("\0"));
          let ko = 0;
          const rows = fs.map((f) => {
            const kl = Buffer.byteLength(f.name, "utf8");
            const mb = maskKeyBit(shape, f.name);
            const row = `{ i32, i32, i32, i8, i8 } { i32 ${ko}, i32 ${kl}, i32 trunc (i64 ptrtoint (ptr getelementptr inbounds (%${struct}, ptr null, i32 0, i32 ${fieldIndex.get(f.name)!}) to i64) to i32), i8 ${mb ? mb.byte : 0}, i8 ${mb ? mb.bit : 0} }`;
            ko += kl + 1;
            return row;
          });
          const tab = host.addGlobal("sc_ft", (sym) => `@${sym} = internal constant [${fs.length} x { i32, i32, i32, i8, i8 }] [${rows.join(", ")}] ; ${fs.length} members of one kind`);
          const iSlot = B.slot();
          B.entryAllocas.push(`${iSlot} = alloca i64`);
          B.line(`store i64 0, ptr ${iSlot}`);
          const lHead = B.newLabel("tdf.h");
          const lBody = B.newLabel("tdf.b");
          const lEnd = B.newLabel("tdf.e");
          B.br(lHead);
          B.startBlock(lHead);
          const i = B.tmp();
          B.line(`${i} = load i64, ptr ${iSlot}`);
          const more = B.tmp();
          B.line(`${more} = icmp ult i64 ${i}, ${fs.length}`);
          B.condBr(more, lBody, lEnd);
          B.startBlock(lBody);
          const rp = B.tmp();
          B.line(`${rp} = getelementptr inbounds [${fs.length} x { i32, i32, i32, i8, i8 }], ptr ${tab}, i64 0, i64 ${i}`);
          const col = (idx: number, ty: string): string => {
            const p = B.tmp();
            B.line(`${p} = getelementptr inbounds { i32, i32, i32, i8, i8 }, ptr ${rp}, i32 0, i32 ${idx}`);
            const v = B.tmp();
            B.line(`${v} = load ${ty}, ptr ${p}`);
            return v;
          };
          const koV = col(0, "i32");
          const klV = col(1, "i32");
          const offV = col(2, "i32");
          const byteV = hasBit ? col(3, "i8") : "0";
          const bitV = hasBit ? col(4, "i8") : "0";
          const ko64 = B.tmp();
          B.line(`${ko64} = zext i32 ${koV} to i64`);
          const kl64 = B.tmp();
          B.line(`${kl64} = zext i32 ${klV} to i64`);
          const off64 = B.tmp();
          B.line(`${off64} = zext i32 ${offV} to i64`);
          const byte64 = hasBit ? B.tmp() : "0";
          if (hasBit) B.line(`${byte64} = zext i8 ${byteV} to i64`);
          const keyP = B.tmp();
          B.line(`${keyP} = getelementptr inbounds i8, ptr ${pool}, i64 ${ko64}`);
          emitMember(f0, {
            key: () => keyP,
            klen: kl64,
            load: () => {
              const fp = B.tmp();
              B.line(`${fp} = getelementptr inbounds i8, ptr %v, i64 ${off64}`);
              const raw = B.tmp();
              B.line(`${raw} = load ${llFieldType(f0.type)}, ptr ${fp}`);
              if (llFieldType(f0.type) !== "i8") return raw;
              const b1 = B.tmp();
              B.line(`${b1} = trunc i8 ${raw} to i1`);
              return b1;
            },
            byte: () => byte64,
            bit: () => bitV,
          });
          const ni = B.tmp();
          B.line(`${ni} = add i64 ${i}, 1`);
          B.line(`store i64 ${ni}, ptr ${iSlot}`);
          B.br(lHead);
          B.startBlock(lEnd);
        };
        {
          const min = fieldLoopMin();
          let at = 0;
          while (at < dynFields.length) {
            const sig = memberSig(dynFields[at]!);
            let to = at + 1;
            if (sig !== null) while (to < dynFields.length && memberSig(dynFields[to]!) === sig) to++;
            if (sig !== null && min > 0 && to - at >= min) {
              emitMemberLoop(dynFields.slice(at, to));
            } else {
              for (let k = at; k < to; k++) emitMember(dynFields[k]!, memberAcc(dynFields[k]!));
            }
            at = to;
          }
        }
        };
        // One fill per key order. A shape every construction agrees on has one (its declaredOrder); a shape with several
        // (IrRecordShape.keyOrders) inserts the keys in the order the instance was built in.
        // A shape with a KEY LIST (IrRecordShape.keyList): the keys the construction wrote, then the ones written after it in the
        // order they were first written (the C twin is emit-walkers.ts's fillListed).
        const fillListed = (ord: string[]): void => {
          if (!shape.keyList) { fillFor(ord); return; }
          host.declare(`declare zeroext i1 @scr_ord_has(ptr, i8)`);
          const lpp = B.tmp();
          B.line(`${lpp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${keyListSlotIndex(shape)}, i64 0 ; key list`);
          const ordOf = (n: string): number => shape.fields.findIndex((x) => x.name === n);
          const listable = ord.filter((n) => byName.has(n) && !internal.has(n) && !isIntegerKeyName(n));
          // No key written late (the usual instance): the construction-order code alone.
          const c0 = B.tmp();
          B.line(`${c0} = load i8, ptr ${lpp}`);
          const c0z = B.tmp();
          B.line(`${c0z} = icmp eq i8 ${c0}, 0`);
          const lPlain = B.newLabel("dkl.p");
          const lFull = B.newLabel("dkl.f");
          const lDone = B.newLabel("dkl.d");
          B.condBr(c0z, lPlain, lFull);
          B.startBlock(lPlain);
          fillFor(ord);
          B.br(lDone);
          B.startBlock(lFull);
          for (const n of ord) {
            if (!listable.includes(n)) { fillFor([n], false); continue; }
            const inL = B.tmp();
            B.line(`${inL} = call zeroext i1 @scr_ord_has(ptr ${lpp}, i8 ${ordOf(n)})`);
            const lDo = B.newLabel("dkl.s");
            const lSk = B.newLabel("dkl.k");
            B.condBr(inL, lSk, lDo);
            B.startBlock(lDo);
            fillFor([n], false);
            B.br(lSk);
            B.startBlock(lSk);
          }
          const cnt8 = B.tmp();
          B.line(`${cnt8} = load i8, ptr ${lpp}`);
          const cnt = B.tmp();
          B.line(`${cnt} = zext i8 ${cnt8} to i32`);
          const liSlot = B.slot();
          B.entryAllocas.push(`${liSlot} = alloca i32`);
          B.line(`store i32 1, ptr ${liSlot}`);
          const lHead = B.newLabel("dkl.h");
          const lBody = B.newLabel("dkl.b");
          const lEnd = B.newLabel("dkl.e");
          B.br(lHead);
          B.startBlock(lHead);
          const li = B.tmp();
          B.line(`${li} = load i32, ptr ${liSlot}`);
          const more = B.tmp();
          B.line(`${more} = icmp ule i32 ${li}, ${cnt}`);
          B.condBr(more, lBody, lEnd);
          B.startBlock(lBody);
          const ep = B.tmp();
          B.line(`${ep} = getelementptr inbounds i8, ptr ${lpp}, i32 ${li}`);
          const ord8 = B.tmp();
          B.line(`${ord8} = load i8, ptr ${ep}`);
          const ord32 = B.tmp();
          B.line(`${ord32} = zext i8 ${ord8} to i32`);
          const caseLabels = listable.map((_, i) => B.newLabel(`dkl.c${i}`));
          const lNext = B.newLabel("dkl.n");
          B.switchTerm(ord32, lNext, listable.map((n, i) => [ordOf(n), caseLabels[i]!] as [number, string]));
          listable.forEach((n, i) => {
            B.startBlock(caseLabels[i]!);
            fillFor([n], false);
            B.br(lNext);
          });
          B.startBlock(lNext);
          const li2 = B.tmp();
          B.line(`${li2} = add i32 ${li}, 1`);
          B.line(`store i32 ${li2}, ptr ${liSlot}`);
          B.br(lHead);
          B.startBlock(lEnd);
          if (shape.fields.some((f) => internal.has(f.name))) fillFor([], true);
          B.br(lDone);
          B.startBlock(lDone);
        };
        if (!shape.keyOrders) {
          fillListed(order);
        } else {
          const kp = B.tmp();
          B.line(`${kp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${keyIxSlotIndex(shape)} ; key order`);
          const k8 = B.tmp();
          B.line(`${k8} = load i8, ptr ${kp}`);
          const k32 = B.tmp();
          B.line(`${k32} = zext i8 ${k8} to i32`);
          const arms = shape.keyOrders.map((_, i) => B.newLabel(`dko${i}`));
          const join = B.newLabel("dko.j");
          B.switchTerm(k32, arms[arms.length - 1]!, arms.slice(0, -1).map((l, i) => [i, l] as [number, string]));
          shape.keyOrders.forEach((ko, i) => {
            B.startBlock(arms[i]!);
            fillListed(ko);
            B.br(join);
          });
          B.startBlock(join);
        }
        if (shape.indexValue) {
          const iv = shape.indexValue;
          host.declare(`declare ptr @scr_map_keys_js_order_all(ptr)`);
          host.declare(`declare double @scr_arr_len(ptr)`);
          host.declare(`declare ptr @scr_arr_get_ref(ptr, double)`);
          host.declare(`declare void @scr_str_release(ptr)`);
          host.declare(`declare void @scr_arr_release(ptr)`);
          const ovfp = B.tmp();
          const ovf = B.tmp();
          B.line(`${ovfp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${shape.fields.length + 1}`);
          B.line(`${ovf} = load ptr, ptr ${ovfp} ; overflow map`);
          const ks = B.tmp();
          const len = B.tmp();
          B.line(`${ks} = call ptr @scr_map_keys_js_order_all(ptr ${ovf})`);
          B.line(`${len} = call double @scr_arr_len(ptr ${ks})`);
          const iSlot = B.slot();
          B.entryAllocas.push(`${iSlot} = alloca double`);
          B.line(`store double ${f64Lit(0)}, ptr ${iSlot}`);
          const lc = B.newLabel("tdo.c");
          const lb = B.newLabel("tdo.b");
          const le = B.newLabel("tdo.e");
          B.br(lc);
          B.startBlock(lc);
          const i = B.tmp();
          const cont = B.tmp();
          B.line(`${i} = load double, ptr ${iSlot}`);
          B.line(`${cont} = fcmp olt double ${i}, ${len}`);
          B.condBr(cont, lb, le);
          B.startBlock(lb);
          const k = B.tmp();
          B.line(`${k} = call ptr @scr_arr_get_ref(ptr ${ks}, double ${i}) ; key (+1)`);
          const { len: klen, data: kdata } = this.strParts(B, k);
          if (iv.kind === "f64" || iv.kind === "bool") {
            const outTy = iv.kind === "f64" ? "double" : "i8";
            const outSlot = B.slot();
            B.entryAllocas.push(`${outSlot} = alloca ${outTy}`);
            B.line(`store ${outTy} ${iv.kind === "f64" ? f64Lit(0) : "0"}, ptr ${outSlot}`);
            host.declare(`declare zeroext i1 @scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(ptr, ptr, ptr)`);
            const found = B.tmp();
            B.line(`${found} = call zeroext i1 @scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(ptr ${ovf}, ptr ${k}, ptr ${outSlot})`);
            const raw = B.tmp();
            B.line(`${raw} = load ${outTy}, ptr ${outSlot}`);
            let val = raw;
            if (iv.kind === "bool") {
              val = B.tmp();
              B.line(`${val} = trunc i8 ${raw} to i1`);
            }
            const boxed = B.tmp();
            if (iv.kind === "f64") {
              host.declare(`declare ptr @scr_dyn_new_num(double)`);
              B.line(`${boxed} = call ptr @scr_dyn_new_num(double ${val})`);
            } else {
              host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
              B.line(`${boxed} = call ptr @scr_dyn_new_bool(i1 ${val})`);
            }
            B.line(`call void @scr_dyn_obj_set_member(ptr ${d}, ptr ${kdata}, i64 ${klen}, ptr ${boxed})`);
          } else if (iv.kind === "dyn") {
            // get_str_ref returns +1 — exactly the ownership obj_set takes.
            host.declare(`declare ptr @scr_map_get_str_ref(ptr, ptr)`);
            const hit = B.tmp();
            B.line(`${hit} = call ptr @scr_map_get_str_ref(ptr ${ovf}, ptr ${k})`);
            B.line(`call void @scr_dyn_obj_set_member(ptr ${d}, ptr ${kdata}, i64 ${klen}, ptr ${hit})`);
          } else {
            host.declare(`declare ptr @scr_map_get_str_ref(ptr, ptr)`);
            const hit = B.tmp();
            B.line(`${hit} = call ptr @scr_map_get_str_ref(ptr ${ovf}, ptr ${k})`);
            const conv = B.tmp();
            B.line(`${conv} = call ptr @${this.toDynHelper(iv)}(ptr ${hit})`);
            B.line(`call void @scr_dyn_obj_set_member(ptr ${d}, ptr ${kdata}, i64 ${klen}, ptr ${conv})`);
            B.line(`call void ${releaseSym(host, iv)}(ptr ${hit})`);
          }
          B.line(`call void @scr_str_release(ptr ${k})`);
          const i2 = B.tmp();
          B.line(`${i2} = fadd double ${i}, ${f64Lit(1)}`);
          B.line(`store double ${i2}, ptr ${iSlot}`);
          B.br(lc);
          B.startBlock(le);
          // A granted destination's markers replay the SOURCE's key order.
          host.declare(`declare void @scr_dyn_obj_apply_key_order(ptr, ptr)`);
          B.line(`call void @scr_dyn_obj_apply_key_order(ptr ${d}, ptr ${ks})`);
          B.line(`call void @scr_arr_release(ptr ${ks})`);
        }
        // The [[Prototype]] link, once, after every member has been placed
        // (emit-walkers.ts's row): set_proto RETAINS, so the builder's own
        // +1 is released here and the chain is owned by `d` alone.
        if (shape.ownmask) {
          host.declare(`declare void @scr_dyn_obj_set_proto(ptr, ptr)`);
          host.declare(`declare void @scr_dyn_release(ptr)`);
          const pv = B.tmp();
          B.line(`${pv} = load ptr, ptr ${protoSlot}`);
          const hasP = B.tmp();
          B.line(`${hasP} = icmp ne ptr ${pv}, null`);
          const lLink = B.newLabel("tdl.y");
          const lSkip = B.newLabel("tdl.n");
          const lJoin = B.newLabel("tdl.j");
          B.condBr(hasP, lLink, lSkip);
          B.startBlock(lLink);
          if (shape.srcproto) {
            // The SOURCE's chain goes BEHIND the synthesised object, so a
            // member on neither table is still reachable and every
            // inherited one still resolves to the object it came from.
            const sp = B.tmp();
            B.line(`${sp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${srcProtoSlotIndex(shape)}`);
            const spv = B.tmp();
            B.line(`${spv} = load ptr, ptr ${sp}`);
            B.line(`call void @scr_dyn_obj_set_proto(ptr ${pv}, ptr ${spv}) ; NULL is a no-op`);
          }
          B.line(`call void @scr_dyn_obj_set_proto(ptr ${d}, ptr ${pv}) ; the members the source only INHERITED`);
          B.line(`call void @scr_dyn_release(ptr ${pv})`);
          B.br(lJoin);
          B.startBlock(lSkip);
          if (shape.srcproto) {
            // ...and with nothing synthesised the chain IS the source's,
            // one object, which restores [[Prototype]] identity.
            const sp2 = B.tmp();
            B.line(`${sp2} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${srcProtoSlotIndex(shape)}`);
            const spv2 = B.tmp();
            B.line(`${spv2} = load ptr, ptr ${sp2}`);
            B.line(`call void @scr_dyn_obj_set_proto(ptr ${d}, ptr ${spv2}) ; the SOURCE's own chain, one object`);
          }
          B.br(lJoin);
          B.startBlock(lJoin);
        }
        // VIEW GRANT, PROMOTION - emit-walkers.ts's row: once the record has crossed, it IS the object.
        if (shape.view === true) {
          host.declare(`declare void @scr_rec_view_promote(ptr, ptr)`);
          const vp2 = B.tmp();
          B.line(`${vp2} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${viewSlotIndex(shape)} ; <view>`);
          B.line(`call void @scr_rec_view_promote(ptr ${vp2}, ptr ${d})`);
        }
        if (cyclicRec) B.line(`call void @scr_dyn_from_leave()`);
        B.terminate(`ret ptr ${d}`);
        break;
      }
      case "array": {
        const elem = t.elem;
        host.declare(`declare ptr @scr_dyn_new_arr()`);
        host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
        host.declare(`declare double @scr_arr_len(ptr)`);
        // Cycle-capable arrays guard the deep copy like records above.
        const cyclicArr = traceAdapter(host, t) !== null;
        if (cyclicArr) {
          host.declare(`declare void @scr_dyn_from_enter(ptr)`);
          host.declare(`declare void @scr_dyn_from_leave()`);
          B.line(`call void @scr_dyn_from_enter(ptr %v)`);
        }
        const d = B.tmp();
        B.line(`${d} = call ptr @scr_dyn_new_arr()`);
        const len = B.tmp();
        B.line(`${len} = call double @scr_arr_len(ptr %v)`);
        // The length is known: size the buffer once (a no-op for 0 and 1 elements, which are already exact).
        host.declare(`declare void @scr_dyn_arr_reserve(ptr, i64)`);
        const lenI = B.tmp();
        B.line(`${lenI} = fptoui double ${len} to i64`);
        B.line(`call void @scr_dyn_arr_reserve(ptr ${d}, i64 ${lenI})`);
        const iSlot = B.slot();
        B.entryAllocas.push(`${iSlot} = alloca double`);
        B.line(`store double ${f64Lit(0)}, ptr ${iSlot}`);
        const lc = B.newLabel("tda.c");
        const lb = B.newLabel("tda.b");
        const le = B.newLabel("tda.e");
        B.br(lc);
        B.startBlock(lc);
        const i = B.tmp();
        const cont = B.tmp();
        B.line(`${i} = load double, ptr ${iSlot}`);
        B.line(`${cont} = fcmp olt double ${i}, ${len}`);
        B.condBr(cont, lb, le);
        B.startBlock(lb);
        // A HOLE crosses as the dyn array's hole (the absent node), not as undefined.
        const tdInc = B.newLabel("tda.inc");
        if (elem.kind !== "bool") {
          host.declare(`declare zeroext i1 @scr_arr_hole_at(ptr, double)`);
          host.declare(`declare ptr @scr_dyn_absent()`);
          host.declare(`declare void @scr_dyn_arr_push_slot(ptr, ptr)`);
          const hole = B.tmp();
          const lHole = B.newLabel("tda.hole");
          const lElem = B.newLabel("tda.elem");
          B.line(`${hole} = call zeroext i1 @scr_arr_hole_at(ptr %v, double ${i})`);
          B.condBr(hole, lHole, lElem);
          B.startBlock(lHole);
          const ab = B.tmp();
          B.line(`${ab} = call ptr @scr_dyn_absent()`);
          B.line(`call void @scr_dyn_arr_push_slot(ptr ${d}, ptr ${ab})`);
          B.br(tdInc);
          B.startBlock(lElem);
        }
        if (elem.kind === "f64" || elem.kind === "bool") {
          const acc = elem.kind;
          const accTy = elem.kind === "f64" ? "double" : "i1";
          host.declare(`declare ${elem.kind === "bool" ? "zeroext i1" : accTy} @scr_arr_get_${acc}(ptr, double)`);
          const e = B.tmp();
          B.line(`${e} = call ${accTy} @scr_arr_get_${acc}(ptr %v, double ${i})`);
          const boxed = B.tmp();
          if (elem.kind === "f64") {
            host.declare(`declare ptr @scr_dyn_new_num(double)`);
            B.line(`${boxed} = call ptr @scr_dyn_new_num(double ${e})`);
          } else {
            host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
            B.line(`${boxed} = call ptr @scr_dyn_new_bool(i1 ${e})`);
          }
          B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${boxed})`);
        } else {
          host.declare(`declare ptr @scr_arr_get_ref(ptr, double)`);
          const e = B.tmp();
          B.line(`${e} = call ptr @scr_arr_get_ref(ptr %v, double ${i}) ; +1`);
          const conv = B.tmp();
          B.line(`${conv} = call ptr @${this.toDynHelper(elem)}(ptr ${e})`);
          B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${conv})`);
          B.line(`call void ${releaseSym(host, elem)}(ptr ${e})`);
        }
        B.br(tdInc);
        B.startBlock(tdInc);
        const i2 = B.tmp();
        B.line(`${i2} = fadd double ${i}, ${f64Lit(1)}`);
        B.line(`store double ${i2}, ptr ${iSlot}`);
        B.br(lc);
        B.startBlock(le);
        // Every element of a view shape is now a view of d's own items: remember %v, so the cast back hands out this array instead of a new one.
        if (viewElemShape(host.recordsById, elem) !== null) {
          host.declare(`declare void @scr_dyn_arr_note_source(ptr, ptr)`);
          B.line(`call void @scr_dyn_arr_note_source(ptr ${d}, ptr %v)`);
        }
        if (cyclicArr) B.line(`call void @scr_dyn_from_leave()`);
        B.terminate(`ret ptr ${d}`);
        break;
      }
      case "union": {
        const def = host.unionsById.get(t.unionId);
        if (!def) throw new Error(`llvm emitter bug: to-dyn of unknown union ${t.unionId}`);
        const tagp = B.tmp();
        const tag = B.tmp();
        B.line(`${tagp} = ${ul.tagPtr(t.unionId, `%v`)}`);
        B.line(`${tag} = load i32, ptr ${tagp}`);
        const bad = B.newLabel("tdu.bad");
        const labels = def.arms.map(() => B.newLabel("tdu.a"));
        B.terminate(
          `switch i32 ${tag}, label %${bad} [ ${def.arms.map((_, i) => `i32 ${i}, label %${labels[i]}`).join(" ")} ]`,
        );
        def.arms.forEach((arm, i) => {
          B.startBlock(labels[i]!);
          if (arm.kind === "undefinedT") {
            const u = this.undef(B);
            const r = this.retainDyn(B, u);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "nullT") {
            host.declare(`declare ptr @scr_dyn_new_null()`);
            const r = B.tmp();
            B.line(`${r} = call ptr @scr_dyn_new_null()`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "f64") {
            host.declare(`declare double @scr_union_get_f64(ptr)`);
            host.declare(`declare ptr @scr_dyn_new_num_sh(double)`);
            const x = B.tmp();
            const r = B.tmp();
            B.line(`${x} = ${ul.call(t.unionId, `double`, `get_f64`, `ptr %v`)}`);
            B.line(`${r} = call ptr @scr_dyn_new_num_sh(double ${x})`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "bool") {
            host.declare(`declare zeroext i1 @scr_union_get_bool(ptr)`);
            host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
            const x = B.tmp();
            const r = B.tmp();
            B.line(`${x} = ${ul.call(t.unionId, `zeroext i1`, `get_bool`, `ptr %v`)}`);
            B.line(`${r} = call ptr @scr_dyn_new_bool(i1 ${x})`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "string") {
            // The string arm boxes through the shared-empty form (the C twin's note).
            host.declare(`declare ptr @scr_dyn_new_str_sh(ptr)`);
            const pp = B.tmp();
            const p = B.tmp();
            const r = B.tmp();
            B.line(`${pp} = ${ul.slotPtr(t.unionId, `%v`)}`);
            B.line(`${p} = load ptr, ptr ${pp}`);
            B.line(`${r} = call ptr @scr_dyn_new_str_sh(ptr ${p}) ; retains the string`);
            B.terminate(`ret ptr ${r}`);
          } else if (isBlobArm(arm)) {
            // The arm holds the Blob's own dyn value.
            const pp = B.tmp();
            const p = B.tmp();
            B.line(`${pp} = ${ul.slotPtr(t.unionId, `%v`)}`);
            B.line(`${p} = load ptr, ptr ${pp}`);
            const r = this.retainDyn(B, p);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "func") {
            // A boxable function arm crosses through the checked-dynamic
            // function boundary (the dynFrom func special case, sans name).
            const pp = B.tmp();
            const p = B.tmp();
            B.line(`${pp} = ${ul.slotPtr(t.unionId, `%v`)}`);
            B.line(`${p} = load ptr, ptr ${pp}`);
            const r = B.tmp();
            B.line(`${r} = call ptr @${this.dynFuncBoxHelper(arm)}(ptr ${p}, ptr null, ptr null)`);
            B.terminate(`ret ptr ${r}`);
          } else {
            const pp = B.tmp();
            const p = B.tmp();
            B.line(`${pp} = ${ul.slotPtr(t.unionId, `%v`)}`);
            B.line(`${p} = load ptr, ptr ${pp}`);
            const r = B.tmp();
            B.line(`${r} = call ptr @${this.toDynHelper(arm)}(ptr ${p}) ; ${arm.kind}`);
            if (arrayTypeHasLiveView(arm)) {
              // The array arm is the SAME array its other holders name: record
              // the origin so the copy is a live view (the C twin's note).
              const { retain, release } = vAdapters(host, arm);
              const m = this.originMarkCall(B, arm, r, p, retain, release);
              B.terminate(`ret ptr ${m}`);
            } else {
              B.terminate(`ret ptr ${r}`);
            }
          }
        });
        B.startBlock(bad);
        host.needBadTag();
        B.line(`call void @sc_bad_tag()`);
        B.terminate(`unreachable`);
        break;
      }
      case "map":
      case "set": {
        // A Map/Set boxes by REFERENCE (SCR_DYN_MAP — identity is the
        // ScrMap), beside the interned typeKey that makes the box's
        // matcher and its unwrap exact. scr_dyn_new_map_ref retains the
        // borrowed operand. The C twin carries the reasoning.
        const ops = this.dynMapOpsHelper(t);
        const r = B.tmp();
        if (ops === null) {
          host.declare(`declare ptr @scr_dyn_new_map_ref(ptr, ptr)`);
          B.line(`${r} = call ptr @scr_dyn_new_map_ref(ptr %v, ptr ${host.cstr(key)})`);
        } else {
          host.declare(`declare ptr @scr_dyn_new_map_ops(ptr, ptr, ptr)`);
          B.line(`${r} = call ptr @scr_dyn_new_map_ops(ptr %v, ptr ${host.cstr(key)}, ptr ${ops})`);
        }
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "promise": {
        // Promises box by REFERENCE (SCR_DYN_PROMISE — identity is the
        // promise): promise<dyn> carries its ScrPromise directly (the
        // payload is already a dyn value); any other inner boxes an
        // ADAPTER promise whose settle callback converts the payload
        // (rejections copy raw inside the runtime's cb-waiter machinery).
        if (t.inner.kind === "dyn") {
          host.declare(`declare ptr @scr_dyn_new_promise(ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_new_promise(ptr %v)`);
          B.terminate(`ret ptr ${r}`);
          break;
        }
        host.declare(`declare ptr @scr_dyn_new_promise_adapting(ptr, ptr)`);
        const adapter = this.promiseDynAdapterHelper(t.inner);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_promise_adapting(ptr %v, ptr @${adapter})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "func": {
        // A function ELEMENT of an array or index-signature value: the C
        // twin's arm (see emit-walkers.ts's toDynHelper).
        const r = B.tmp();
        B.line(`${r} = call ptr @${this.dynFuncBoxHelper(t)}(ptr %v, ptr null, ptr null)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      default: {
        // Runtime HANDLE kinds box by REFERENCE (identity — no copy):
        // scr_dyn_new_handle retains the borrowed operand through the
        // tag's installed ops.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          host.declare(`declare ptr @scr_dyn_new_handle(ptr, i32)`);
          const r = B.tmp();
          if (t.kind === "procStream") {
            host.declare(`declare ptr @scr_proc_stream_box(double)`);
            B.line(`${r} = call ptr @scr_proc_stream_box(double %v)`);
          } else {
            B.line(`${r} = call ptr @scr_dyn_new_handle(ptr %v, i32 ${dynHandleTagNum(t.kind)})`);
          }
          B.terminate(`ret ptr ${r}`);
          break;
        }
        throw new LlvmUnsupportedError(`type:${t.kind}`);
      }
    }
    this.defs.push(
      `define internal ptr @${name}(${this.valTy(t)} %v) ${FN_ATTRS} { ; to-dyn ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** The checked-dynamic tree-promise settle adapter for one fulfillment payload type —
   * promiseDynAdapterHelper (emit-walkers.ts), ported:
   * `void sc_pda_<n>(ptr %dst, ptr %src)` reads src's fulfilled payload
   * by its compile-time kind, converts it to a dyn value, and fulfills
   * dst with it (scr_dyn_new_promise_adapting's callback; rejections
   * never reach an adapter — the runtime copies them raw). Interned per
   * inner typeKey. */
  private promiseDynAdapterHelper(inner: IrType): string {
    const key = typeKey(inner);
    const existing = this.promiseDynAdapters.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_pda", key, this.promiseDynAdapters.size);
    this.promiseDynAdapters.set(key, name);
    const host = this.host;
    const B = new BlockBuilder();
    host.declare(`declare void @scr_promise_fulfill_ref(ptr, ptr, ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    host.declare(`declare void @scr_dyn_release_v(ptr)`);
    host.declare(`declare void @scr_dyn_trace_v(ptr, ptr, ptr)`);
    const fulfill = (dv: string): void => {
      B.line(
        `call void @scr_promise_fulfill_ref(ptr %dst, ptr ${dv}, ptr @scr_dyn_retain_v, ptr @scr_dyn_release_v, ptr @scr_dyn_trace_v)`,
      );
    };
    switch (inner.kind) {
      case "void":
      case "undefinedT": {
        const u = this.undef(B);
        fulfill(this.retainDyn(B, u));
        break;
      }
      case "nullT": {
        host.declare(`declare ptr @scr_dyn_new_null()`);
        const dv = B.tmp();
        B.line(`${dv} = call ptr @scr_dyn_new_null()`);
        fulfill(dv);
        break;
      }
      case "f64": {
        host.declare(`declare double @scr_promise_payload_f64(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_num(double)`);
        const x = B.tmp();
        const dv = B.tmp();
        B.line(`${x} = call double @scr_promise_payload_f64(ptr %src)`);
        B.line(`${dv} = call ptr @scr_dyn_new_num(double ${x})`);
        fulfill(dv);
        break;
      }
      case "bool": {
        host.declare(`declare zeroext i1 @scr_promise_payload_bool(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
        const x = B.tmp();
        const dv = B.tmp();
        B.line(`${x} = call zeroext i1 @scr_promise_payload_bool(ptr %src)`);
        B.line(`${dv} = call ptr @scr_dyn_new_bool(i1 ${x})`);
        fulfill(dv);
        break;
      }
      case "string": {
        host.declare(`declare ptr @scr_promise_payload_str(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const s = B.tmp();
        const dv = B.tmp();
        B.line(`${s} = call ptr @scr_promise_payload_str(ptr %src) ; +1`);
        B.line(`${dv} = call ptr @scr_dyn_new_str(ptr ${s}) ; retains s`);
        B.line(`call void @scr_str_release(ptr ${s})`);
        fulfill(dv);
        break;
      }
      default: {
        // Ref-payload inners (records, arrays, bytes, %Error, unions,
        // nested promises, handles): extract (+1 via the stored retain),
        // convert through the shared to-dyn spelling, release the extract.
        host.declare(`declare ptr @scr_promise_payload_as(ptr, i32)`);
        const pv = B.tmp();
        B.line(`${pv} = call ptr @scr_promise_payload_as(ptr %src, i32 ${inner.kind === "dyn" ? 1 : 0}) ; +1`);
        const dv = this.toDynExpr(B, inner, pv);
        if (isRefCounted(inner)) B.line(`call void ${releaseSym(host, inner)}(ptr ${pv})`);
        fulfill(dv);
        break;
      }
    }
    B.terminate(`ret void`);
    this.defs.push(
      `define internal void @${name}(ptr %dst, ptr %src) ${FN_ATTRS} { ; dyn-box settle adapter for promise<${key}>`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── the dyn ToString pair (dynToStrHelper, ported) ────────────────── */

  /** Node's String() over a dyn value — sc_ds (+1 result) over the
   * recursive sc_ds_buf walker. Borrowed operand; never throws. */
  dynToStrHelper(): string {
    if (this.dynToStrFn) return this.dynToStrFn;
    const name = "sc_ds";
    this.dynToStrFn = name;
    const host = this.host;
    host.declare(`declare void @scr_jb_init(ptr)`);
    host.declare(`declare ptr @scr_jb_finish(ptr)`);
    host.declare(`declare void @scr_jb_putc(ptr, i8)`);
    host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    host.declare(`declare ptr @scr_f64_to_scrstr(double)`);
    host.declare(`declare void @scr_str_release(ptr)`);
    host.declare(`declare ptr @scr_dyn_to_string(ptr, ptr)`);

    // The recursive buffer walker.
    {
      const B = new BlockBuilder();
      const kd = this.kindOf(B, "%d");
      const done = B.newLabel("ds.d");
      // The switch's DEFAULT used to be `done` — a kind with no arm
      // appended nothing and String(u) answered "" while every other
      // spelling of the question threw or printed. It now falls back to
      // the runtime's own ToString, the C twin's fix and for the same
      // reason: this walker is a per-program COPY of that table, and a
      // copy must degrade to the original rather than to silence.
      // SCR_DYN_ARRBUF is the first kind to arrive through it.
      const dflt = B.newLabel("ds.dflt");
      const labels = new Map<number, string>();
      for (const k of [DK.NULL, DK.BOOL, DK.NUM, DK.STR, DK.ARR, DK.OBJ, DK.UNDEF, DK.BYTES, DK.FUNC, DK.HANDLE, DK.PROMISE, DK.JSVAL, DK.OBJINST]) {
        labels.set(k, B.newLabel(`ds.k${k}`));
      }
      B.terminate(
        `switch i32 ${kd}, label %${dflt} [ ${[...labels].map(([k, l]) => `i32 ${k}, label %${l}`).join(" ")} ]`,
      );
      B.startBlock(dflt);
      {
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.JSVAL)!);
      {
        // Island-held: the engine's own ToString (a bridged failure
        // leaves the exception pending and appends nothing).
        host.declare(`declare void @scr_dyn_isl_tostr_buf(ptr, ptr)`);
        B.line(`call void @scr_dyn_isl_tostr_buf(ptr %b, ptr %d)`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.UNDEF)!);
      this.puts(B, "%b", "undefined");
      B.br(done);
      B.startBlock(labels.get(DK.NULL)!);
      this.puts(B, "%b", "null");
      B.br(done);
      B.startBlock(labels.get(DK.BOOL)!);
      {
        const bv = this.boolOf(B, "%d");
        const s = B.tmp();
        B.line(`${s} = select i1 ${bv}, ptr ${host.cstr("true")}, ptr ${host.cstr("false")}`);
        B.line(`call void @scr_jb_puts(ptr %b, ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.NUM)!);
      {
        // String(n): NaN/Infinity spelled out, not the JSON null.
        const x = this.payloadOf(B, "%d", "double");
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_f64_to_scrstr(double ${x})`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.STR)!);
      {
        const s = this.payloadOf(B, "%d", "ptr");
        this.putScrStr(B, "%b", s);
        B.br(done);
      }
      B.startBlock(labels.get(DK.ARR)!);
      {
        // Array.prototype.toString: join(",") — null/undefined ELEMENTS
        // print empty (unlike top level), nested arrays flatten. An
        // element's own toString can throw, and JS's join stops there:
        // the remaining elements' toStrings are user code Node never
        // runs (emit-walkers.ts's C twin carries the same bail).
        const n = this.lenOf(B, "%d");
        const items = this.itemsOf(B, "%d");
        this.i64Loop(B, "ds.ar", n, (i, brNext) => {
          const nz = B.tmp();
          B.line(`${nz} = icmp ugt i64 ${i}, 0`);
          const lcm = B.newLabel("ds.cm");
          const lel = B.newLabel("ds.el");
          B.condBr(nz, lcm, lel);
          B.startBlock(lcm);
          B.line(`call void @scr_jb_putc(ptr %b, i8 44)`);
          B.br(lel);
          B.startBlock(lel);
          const e = this.itemAt(B, items, i);
          const ek = this.kindOf(B, e);
          const isU = B.tmp();
          const isN = B.tmp();
          const unit = B.tmp();
          B.line(`${isU} = icmp eq i32 ${ek}, ${DK.UNDEF}`);
          B.line(`${isN} = icmp eq i32 ${ek}, ${DK.NULL}`);
          B.line(`${unit} = or i1 ${isU}, ${isN}`);
          const lSkip = B.newLabel("ds.sk");
          const lRec = B.newLabel("ds.rc");
          B.condBr(unit, lSkip, lRec);
          B.startBlock(lSkip);
          brNext();
          B.startBlock(lRec);
          B.line(`call void @sc_ds_buf(ptr %b, ptr ${e})`);
          this.pendingBail(B, "ds.ap", () => {}, "void");
        });
        B.br(done);
      }
      B.startBlock(labels.get(DK.OBJ)!);
      {
        // JS ToString over an object: an OWN or INHERITED callable
        // `toString` runs (`K.prototype.toString = fn` is where JS
        // programs put one), a caught error renders its encoded
        // name/message, and everything else is the
        // "[object Object]" constant. All three live in
        // scr_dyn_to_string, so this arm DELEGATES rather than
        // repeating them: this walker is a per-program COPY of the
        // runtime ToString table, and a copy that answers a value
        // differently from the original is one value with two answers.
        // It used to pre-check the "%error" marker HERE, ahead of the
        // protocol, so an error carrying its own toString answered the
        // encoded form through String(e) and the toString through
        // e.toString(); the runtime orders the two the way JS does
        // (Error.prototype.toString is only a fallback), so the
        // pre-check was the disagreement, not the fix.
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.BYTES)!);
      {
        // Buffer-flavored values coerce utf8, a plain Uint8Array joins its
        // elements, and a DataView is "[object DataView]": all three live
        // in scr_dyn_to_string, so this arm DELEGATES like the OBJ arm
        // (the C walker's twin). The open-coded join answered
        // String(dataView) with its bytes.
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.FUNC)!);
      {
        // Function.prototype.toString answers the function's SOURCE TEXT,
        // which the box carries; this walker delegates to the runtime's
        // one renderer exactly as the OBJ and HANDLE arms do, rather than
        // open-coding a native-code stub that would make one value answer
        // two ways depending on the spelling that reached it. Never NULL:
        // a box with no honest answer traps inside the renderer.
        this.host.declare(`declare ptr @scr_fn_to_string(ptr)`);
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_fn_to_string(ptr %d)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DK.HANDLE)!);
      // The I/O classes inherit Object.prototype.toString, but RegExp owns
      // its own — so this arm delegates to the runtime entry point exactly
      // as the OBJ arm above does, rather than repeating a constant that
      // is right for some tags and wrong for others.
      {
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
      }
      B.br(done);
      B.startBlock(labels.get(DK.OBJINST)!);
      // A class instance may OVERRIDE toString and the box carries no
      // member table to dispatch it through, so the runtime's arm is the
      // loud ladder rather than "[object Object]". Delegated for the same
      // reason the HANDLE arm above is: the copy must not answer a kind
      // differently from the original.
      {
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
      }
      B.br(done);
      B.startBlock(labels.get(DK.PROMISE)!);
      // Object.prototype.toString with the Promise @@toStringTag.
      this.puts(B, "%b", "[object Promise]");
      B.br(done);
      B.startBlock(done);
      B.terminate(`ret void`);
      this.defs.push(
        `define internal void @${name}_buf(ptr %b, ptr %d) ${FN_ATTRS} { ; String(unknown), recursive`,
        B.render(),
        `}`,
        ``,
      );
    }

    // The +1 wrapper with the string fast path.
    {
      const B = new BlockBuilder();
      const kd = this.kindOf(B, "%d");
      const isStr = B.tmp();
      B.line(`${isStr} = icmp eq i32 ${kd}, ${DK.STR}`);
      const lFast = B.newLabel("ds.f");
      const lSlow = B.newLabel("ds.s");
      B.condBr(isStr, lFast, lSlow);
      B.startBlock(lFast);
      host.declare(`declare ptr @scr_str_retain_v(ptr)`);
      const s = this.payloadOf(B, "%d", "ptr");
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_str_retain_v(ptr ${s})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lSlow);
      const buf = "%dsb";
      B.entryAllocas.push(`${buf} = alloca %ScrJsonBuf`);
      B.line(`call void @scr_jb_init(ptr ${buf})`);
      B.line(`call void @${name}_buf(ptr ${buf}, ptr %d)`);
      const out = B.tmp();
      B.line(`${out} = call ptr @scr_jb_finish(ptr ${buf})`);
      B.terminate(`ret ptr ${out}`);
      this.defs.push(
        `define internal ptr @${name}(ptr %d) ${FN_ATTRS} { ; String(unknown) -> owned (+1)`,
        B.render(),
        `}`,
        ``,
      );
    }
    return name;
  }

  /* ── caughtToDyn (emit-walkers.ts, ported) ─────────────────────────── */

  /** A catch binding flowing into an `unknown` slot: the typed→unknown
   * deep-copy stance over the exception snapshot's runtime kind. */
  caughtToDynHelper(): string {
    if (this.caughtToDynFn) return this.caughtToDynFn;
    const name = "sc_cd";
    this.caughtToDynFn = name;
    const host = this.host;
    // The C twin's registry rule: every Error-rooted user class is interned
    // so a caught instance finds its descriptor (see emit-walkers.ts).
    host.internErrorRootedDynClasses();
    const B = new BlockBuilder();
    const kp = B.tmp();
    const kd = B.tmp();
    B.line(`${kp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 1`);
    B.line(`${kd} = load i32, ptr ${kp}`);
    const lF64 = B.newLabel("cd.f");
    const lBool = B.newLabel("cd.b");
    const lStr = B.newLabel("cd.s");
    const lObj = B.newLabel("cd.o");
    const lDef = B.newLabel("cd.d");
    // SCR_EXC_F64=1, BOOL=2, STR=3, REF=4 (default), OBJ=5.
    B.terminate(
      `switch i32 ${kd}, label %${lDef} [ i32 1, label %${lF64} i32 2, label %${lBool} i32 3, label %${lStr} i32 5, label %${lObj} ]`,
    );
    B.startBlock(lF64);
    host.declare(`declare ptr @scr_dyn_new_num(double)`);
    {
      const xp = B.tmp();
      const x = B.tmp();
      const r = B.tmp();
      B.line(`${xp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 2`);
      B.line(`${x} = load double, ptr ${xp}`);
      B.line(`${r} = call ptr @scr_dyn_new_num(double ${x})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lBool);
    host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
    {
      const xp = B.tmp();
      const raw = B.tmp();
      const x = B.tmp();
      const r = B.tmp();
      B.line(`${xp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 3`);
      B.line(`${raw} = load i8, ptr ${xp}`);
      B.line(`${x} = trunc i8 ${raw} to i1`);
      B.line(`${r} = call ptr @scr_dyn_new_bool(i1 ${x})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lStr);
    host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
    {
      const pp = B.tmp();
      const p = B.tmp();
      const r = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      B.line(`${r} = call ptr @scr_dyn_new_str(ptr ${p}) ; _new_str retains`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lObj);
    host.declare(`declare zeroext i1 @scr_error_is(ptr)`);
    {
      const pp = B.tmp();
      const p = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      const isErr = B.tmp();
      B.line(`${isErr} = call zeroext i1 @scr_error_is(ptr ${p})`);
      const lErr = B.newLabel("cd.e");
      B.condBr(isErr, lErr, lDef);
      B.startBlock(lErr);
      // The identity-cached crossing (scr_json.c): one error instance,
      // one dyn node — the C walker's arm exactly.
      host.declare(`declare ptr @scr_dyn_from_error(ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_from_error(ptr ${p})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lDef);
    // SCR_EXC_REF: a thrown dyn value passes back BY REFERENCE (identity
    // with every other holder — the dyn adapters discriminate); non-dyn
    // REF and non-Error objects keep the "[object Object]" approximation
    // — truthy, typeof "object", fields unreadable.
    host.declare(`declare ptr @scr_dyn_new_obj()`);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    {
      const rfp = B.tmp();
      const rf = B.tmp();
      B.line(`${rfp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 5`);
      B.line(`${rf} = load ptr, ptr ${rfp}`);
      const isDyn = B.tmp();
      B.line(`${isDyn} = icmp eq ptr ${rf}, @scr_dyn_retain_v`);
      const lRef = B.newLabel("cd.r");
      const lPlain = B.newLabel("cd.p");
      B.condBr(isDyn, lRef, lPlain);
      B.startBlock(lRef);
      const pp = B.tmp();
      const p = B.tmp();
      const r = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${p})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lPlain);
      // A typed payload whose throw site registered a converter (a thrown record, array, map or set): its dyn value.
      host.declare(`declare ptr @scr_caught_to_dyn_reg(ptr)`);
      const reg = B.tmp();
      B.line(`${reg} = call ptr @scr_caught_to_dyn_reg(ptr %c)`);
      const hasReg = B.tmp();
      B.line(`${hasReg} = icmp ne ptr ${reg}, null`);
      const lReg = B.newLabel("cd.g");
      const lEmpty = B.newLabel("cd.n");
      B.condBr(hasReg, lReg, lEmpty);
      B.startBlock(lReg);
      B.terminate(`ret ptr ${reg}`);
      B.startBlock(lEmpty);
      const e = B.tmp();
      B.line(`${e} = call ptr @scr_dyn_new_obj()`);
      B.terminate(`ret ptr ${e}`);
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %c) ${FN_ATTRS} { ; caught -> unknown (+1, fresh tree)`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── the record WIDE lane (recordWideHelper, ported) ───────────────── */

  /** `sc_dyn_rec_wideable(ptr d) -> i1` and
   * `sc_dyn_rec_wide(ptr d, ptr keys, ptr lens, i64 n) -> ptr` — the
   * emit-walkers.ts pair, in IR. The whole argument for what they admit
   * and what they refuse lives beside the C twin (`recordWideHelper`) and
   * in backend/kindgate.ts; this is the same two functions, called from
   * the same point of the same body generator, gated by the same
   * `kindgateWideLane`.
   *
   * The projection: for each declared key, `sc_dyn_key_get(d, k, false)`
   * — the very entry point the JS lane's `d[k]` takes — written into a
   * plain object the ordinary OBJ body below then validates. A NULL read
   * is the getter's exception (or the `constructor` fence) and rides out
   * as a NULL projection; an UNDEFINED answer IS JS's absent-property
   * read, so the key is simply not written and the OBJ body's own absent
   * handling decides it.
   *
   * Ownership, and it is the one thing this lane has already got wrong
   * once on the C side: `scr_dyn_obj_set` OWNS the value it is handed, so
   * the +1 the read answered MOVES IN on the write path and is dropped by
   * hand on the other. Releasing as well freed the projection's members
   * under it. */
  recordWideHelper(): string {
    const memoKey = "%recWide";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_rec_wide";
    this.dynBuilders.set(memoKey, name);
    const host = this.host;
    const kg = this.dynKeyGetHelper();
    host.declare(`declare ptr @scr_dyn_new_obj()`);
    host.declare(`declare void @scr_dyn_obj_set_lit(ptr, ptr, i64, ptr)`);
    host.declare(`declare ptr @scr_str_new(ptr, i64)`);
    host.declare(`declare void @scr_str_release(ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    // sc_dyn_rec_wideable — the shared kind predicate. The admitted kinds
    // come from KINDGATE_WIDE_KINDS, so this list and the C switch's are
    // the same list.
    {
      const B = new BlockBuilder();
      const kd = this.kindOf(B, "%d");
      let acc: string | null = null;
      for (const k of KINDGATE_WIDE_KINDS) {
        const one = B.tmp();
        B.line(`${one} = icmp eq i32 ${kd}, ${DK[k]} ; SCR_DYN_${k}`);
        if (acc === null) {
          acc = one;
        } else {
          const o = B.tmp();
          B.line(`${o} = or i1 ${acc}, ${one}`);
          acc = o;
        }
      }
      B.terminate(`ret i1 ${acc!}`);
      this.defs.push(
        `define internal zeroext i1 @sc_dyn_rec_wideable(ptr %d) ${FN_ATTRS} { ; record builder: a receiver whose members can be read`,
        B.render(),
        `}`,
        ``,
      );
    }
    // sc_dyn_rec_wide — the projection itself.
    {
      const B = new BlockBuilder();
      const o = B.tmp();
      B.line(`${o} = call ptr @scr_dyn_new_obj()`);
      this.i64Loop(B, "kgw", "%n", (i, brNext) => {
        const kp = B.tmp();
        const kdata = B.tmp();
        const lp = B.tmp();
        const l32 = B.tmp();
        const klen = B.tmp();
        B.line(`${kp} = getelementptr inbounds ptr, ptr %keys, i64 ${i}`);
        B.line(`${kdata} = load ptr, ptr ${kp}`);
        B.line(`${lp} = getelementptr inbounds i32, ptr %lens, i64 ${i}`);
        B.line(`${l32} = load i32, ptr ${lp}`);
        B.line(`${klen} = zext i32 ${l32} to i64`);
        const k = B.tmp();
        const v = B.tmp();
        B.line(`${k} = call ptr @scr_str_new(ptr ${kdata}, i64 ${klen})`);
        // `false` crosses this call as an i1 and the callee's parameter is
        // `zeroext`: spelled, not inherited, because a bool whose high
        // bits are undefined reads true from garbage on this ABI.
        B.line(`${v} = call ptr @${kg}(ptr %d, ptr ${k}, i1 zeroext false)`);
        B.line(`call void @scr_str_release(ptr ${k})`);
        const threw = B.tmp();
        B.line(`${threw} = icmp eq ptr ${v}, null`);
        const lT = B.newLabel("kgw.t");
        const lL = B.newLabel("kgw.l");
        B.condBr(threw, lT, lL);
        B.startBlock(lT);
        B.line(`call void @scr_dyn_release(ptr ${o})`);
        B.terminate(`ret ptr null ; the read threw`);
        B.startBlock(lL);
        const vk = this.kindOf(B, v);
        const isU = B.tmp();
        B.line(`${isU} = icmp eq i32 ${vk}, ${DK.UNDEF}`);
        const lD = B.newLabel("kgw.d");
        const lS = B.newLabel("kgw.s");
        B.condBr(isU, lD, lS);
        B.startBlock(lD);
        B.line(`call void @scr_dyn_release(ptr ${v}) ; absent -> the OBJ body decides`);
        brNext();
        B.startBlock(lS);
        B.line(`call void @scr_dyn_obj_set_lit(ptr ${o}, ptr ${kdata}, i64 ${klen}, ptr ${v}) ; takes ownership; the key table is static`);
      });
      B.terminate(`ret ptr ${o}`);
      this.defs.push(
        `define internal ptr @${name}(ptr %d, ptr %keys, ptr %lens, i64 %n) ${FN_ATTRS} { ; record builder: the non-OBJ receiver's declared members`,
        B.render(),
        `}`,
        ``,
      );
    }
    return name;
  }

  /* ── the keyed read (dynKeyGetHelper, ported) ──────────────────────── */

  /** The OBJINST arm of the keyed read in IR: the %props tables, the member table read through `memberFn`, then the miss. One body for
   * the general helper (scr_dyn_objinst_member_get, any key) and the literal-key helper (scr_dyn_objinst_member_get_lit); the C
   * emitter's objinstArmC is its twin. Falls through (a fresh block) when the receiver is not a class instance. */
  private objinstArmLL(B: BlockBuilder, kd: string, memberFn: string): void {
    const host = this.host;
    // OBJINST: a class instance's DECLARED members are struct fields the
    // box has no table for. Falling through to the undefined tail would be
    // a SILENT wrong answer for a property Node reads fine, so those stay
    // the loud ladder — the C emitter's arm, same runtime entry point.
    //
    // The run-time-keyed properties Object.defineProperty put in the
    // instance's %props table DO answer, and must: `in`, util.inspect's
    // frame and the enumerable count all read that table already, and
    // [[Get]] was the one surface that did not — which is why
    // scr_cls_props_get shipped end to end with no caller. The gates and
    // their reasons are emit-walkers.ts's, spelled once in
    // host.classPropsTables().
    {
      const isCi = B.tmp();
      B.line(`${isCi} = icmp eq i32 ${kd}, ${DK.OBJINST}`);
      const lCi = B.newLabel("kg.ci");
      const lNext = B.newLabel("kg.n");
      B.condBr(isCi, lCi, lNext);
      B.startBlock(lCi);
      const tables = host.classPropsTables();
      if (tables.length > 0) {
        // ONE runtime call finds the instance's run-time property table (the C emitter's arm, same entry point), whatever the number of
        // table-carrying classes; a class with none answers null, which scr_cls_props_get takes as "no such key".
        host.declare(`declare ptr @scr_dyn_objinst_props_table(ptr)`);
        host.declare(`declare ptr @scr_cls_props_get(ptr, ptr)`);
        host.declare(`declare zeroext i1 @scr_exc_pending()`);
        const tbl = B.tmp();
        B.line(`${tbl} = call ptr @scr_dyn_objinst_props_table(ptr %d)`);
        const pv = B.tmp();
        B.line(`${pv} = call ptr @scr_cls_props_get(ptr ${tbl}, ptr %k)`);
        // NULL is "no such key" AND "the getter threw", and only the pending exception tells them apart. Reading the miss as a throw
        // swallows a real one into the fence's message; reading the throw as a miss REPLACES it with the fence -- louder, and wrong.
        const hit = B.tmp();
        B.line(`${hit} = icmp ne ptr ${pv}, null`);
        const lHit = B.newLabel("kg.ch");
        const lMaybe = B.newLabel("kg.cm");
        const lSkip = B.newLabel("kg.cs");
        B.condBr(hit, lHit, lMaybe);
        B.startBlock(lHit);
        B.terminate(`ret ptr ${pv}`);
        B.startBlock(lMaybe);
        const pe = B.tmp();
        B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
        const lThrew = B.newLabel("kg.ce");
        B.condBr(pe, lThrew, lSkip);
        B.startBlock(lThrew);
        B.terminate(`ret ptr null`);
        B.startBlock(lSkip);
      }
      // The class's own MEMBER TABLE, ahead of the fence: a declared field
      // reads its slot and a METHOD reads as a bound function box, minted
      // over the very dispatch `x.get()` takes. The C lane's arm, and the
      // same position in the ladder -- after %props (a run-time
      // defineProperty write is an OWN property, and cls.propsDefine
      // refuses a collision with a declared member, so the two key sets are
      // disjoint), before the fence (which is now the answer for a class
      // with NO table only -- the shape that behaves exactly as it did).
      {
        host.declare(`declare ptr @${memberFn}(ptr, ptr)`);
        host.declare(`declare zeroext i1 @scr_exc_pending()`);
        const cm = B.tmp();
        B.line(`${cm} = call ptr @${memberFn}(ptr %d, ptr %k)`);
        const hit = B.tmp();
        B.line(`${hit} = icmp ne ptr ${cm}, null`);
        const lHit = B.newLabel("kg.mh");
        const lMiss = B.newLabel("kg.mm");
        B.condBr(hit, lHit, lMiss);
        B.startBlock(lHit);
        B.terminate(`ret ptr ${cm}`);
        B.startBlock(lMiss);
        // NULL is a miss AND a throw, and only the pending exception tells
        // them apart -- the %props arm's rule above, for its reason.
        const pe = B.tmp();
        B.line(`${pe} = call zeroext i1 @scr_exc_pending()`);
        const lThrew = B.newLabel("kg.me");
        const lGo = B.newLabel("kg.mg");
        B.condBr(pe, lThrew, lGo);
        B.startBlock(lThrew);
        B.terminate(`ret ptr null`);
        B.startBlock(lGo);
      }
      // The miss (scr_dyn_objinst_miss): an Object.prototype method,
      // undefined for a class whose member set is fully known, the loud
      // ladder for an opaque one. The C lane's arm.
      host.declare(`declare ptr @scr_dyn_objinst_miss(ptr, ptr)`);
      const missv = B.tmp();
      B.line(`${missv} = call ptr @scr_dyn_objinst_miss(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${missv}`);
      B.startBlock(lNext);
    }
  }

  /** `sc_dyn_key_get(ptr d, ptr k, i1 opt) -> ptr` — d[k] on a dyn value.
   * Result +1; throws on non-optional nullish receivers. `lit` is the literal-key twin sc_dyn_key_get_lit (the C emitter's twin
   * too): the same body with the class-instance member read through scr_dyn_objinst_member_get_lit. */
  dynKeyGetHelper(lit = false): string {
    const memoKey = lit ? "%dynKeyGetLit" : "%dynKeyGet";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = lit ? "sc_dyn_key_get_lit" : "sc_dyn_key_get";
    this.dynBuilders.set(memoKey, name);
    const host = this.host;
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    const kParts = this.strParts(B, "%k");
    const retainUndef = (): void => {
      const u = this.undef(B);
      const r = this.retainDyn(B, u);
      B.terminate(`ret ptr ${r}`);
    };
    // The literal twin tests the class-instance arm FIRST: the arms answer one kind each, so the order is free, and the other kinds lose
    // nothing (the test moves, it is not added).
    /* The MISS answer, everywhere the walk for a kind has come up empty:
     * ask the dispatch unit whether the receiver's PROTOTYPE has this
     * name before settling for undefined. Object.prototype's methods and
     * every primitive prototype's live as C branches in scr_dyn_invoke.c
     * rather than as a stored chain, which is why `o[k]("hasOwnProperty")`
     * answered true while `typeof o[k]` answered undefined. The C emitter
     * splices the same call at the same points, so the two lanes cannot
     * answer a member differently. NOT used on the `?.` nullish arm: that
     * undefined is the optional step's own answer, not a miss. */
    const intrinsicOrUndef = (): void => {
      host.declare(`declare ptr @scr_dyn_intrinsic_method_get(ptr, ptr)`);
      const im = B.tmp();
      B.line(`${im} = call ptr @scr_dyn_intrinsic_method_get(ptr %d, ptr %k)`);
      const hasIm = B.tmp();
      B.line(`${hasIm} = icmp ne ptr ${im}, null`);
      const lIm = B.newLabel("kg.im");
      const lU = B.newLabel("kg.iu");
      B.condBr(hasIm, lIm, lU);
      B.startBlock(lIm);
      B.terminate(`ret ptr ${im}`);
      B.startBlock(lU);
      retainUndef();
    };
    if (lit) this.objinstArmLL(B, kd, "scr_dyn_objinst_member_get_lit");
    // undefined/null receivers: opt answers undefined; otherwise throw
    // Node's TypeError with the key spliced in.
    {
      const isU = B.tmp();
      const isN = B.tmp();
      const unit = B.tmp();
      B.line(`${isU} = icmp eq i32 ${kd}, ${DK.UNDEF}`);
      B.line(`${isN} = icmp eq i32 ${kd}, ${DK.NULL}`);
      B.line(`${unit} = or i1 ${isU}, ${isN}`);
      const lUnit = B.newLabel("kg.u");
      const lNext = B.newLabel("kg.n");
      B.condBr(unit, lUnit, lNext);
      B.startBlock(lUnit);
      const lOpt = B.newLabel("kg.o");
      const lThrow = B.newLabel("kg.t");
      B.condBr("%opt", lOpt, lThrow);
      B.startBlock(lOpt);
      retainUndef();
      B.startBlock(lThrow);
      host.declare(`declare ptr @scr_str_new(ptr, i64)`);
      host.declare(`declare ptr @scr_str_concat(ptr, ptr)`);
      host.declare(`declare void @scr_str_release(ptr)`);
      host.declare(`declare void @scr_throw_error(i32, ptr)`);
      const baseU = "Cannot read properties of undefined (reading '";
      const baseN = "Cannot read properties of null (reading '";
      const base = B.tmp();
      B.line(`${base} = select i1 ${isU}, ptr ${host.cstr(baseU)}, ptr ${host.cstr(baseN)}`);
      const baseLen = B.tmp();
      B.line(`${baseLen} = select i1 ${isU}, i64 ${Buffer.byteLength(baseU)}, i64 ${Buffer.byteLength(baseN)}`);
      const head = B.tmp();
      B.line(`${head} = call ptr @scr_str_new(ptr ${base}, i64 ${baseLen})`);
      const withKey = B.tmp();
      B.line(`${withKey} = call ptr @scr_str_concat(ptr ${head}, ptr %k)`);
      B.line(`call void @scr_str_release(ptr ${head})`);
      const tail = B.tmp();
      B.line(`${tail} = call ptr @scr_str_new(ptr ${host.cstr("')")}, i64 2)`);
      const msg = B.tmp();
      B.line(`${msg} = call ptr @scr_str_concat(ptr ${withKey}, ptr ${tail})`);
      B.line(`call void @scr_str_release(ptr ${withKey})`);
      B.line(`call void @scr_str_release(ptr ${tail})`);
      B.line(`call void @scr_throw_error(i32 1, ptr ${msg}) ; SCR_ERR_TYPE; takes ownership`);
      B.terminate(`ret ptr null`);
      B.startBlock(lNext);
    }
    // PROXY receivers: the get trap (or the target's own answer).
    {
      const isPx = B.tmp();
      B.line(`${isPx} = icmp eq i32 ${kd}, ${DK.PROXY}`);
      const lPx = B.newLabel("kg.px");
      const lNext = B.newLabel("kg.n");
      B.condBr(isPx, lPx, lNext);
      B.startBlock(lPx);
      host.declare(`declare ptr @scr_dyn_proxy_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_proxy_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // ISLAND-held receivers: o[k] reads the REAL engine property (getters
    // included, throws bridged catchably) and the result wraps back
    // scalar-normalized — the routed keyed read that retired the fence.
    {
      const isJv = B.tmp();
      B.line(`${isJv} = icmp eq i32 ${kd}, ${DK.JSVAL}`);
      const lJv = B.newLabel("kg.jv");
      const lNext = B.newLabel("kg.n");
      B.condBr(isJv, lJv, lNext);
      B.startBlock(lJv);
      host.declare(`declare ptr @scr_dyn_isl_key_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_isl_key_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // OBJ: JS's [[Get]], whole, in ONE runtime entry point — the own
    // member, the own ACCESSOR (its getter called with `this` bound to
    // the receiver), the same two up the PROTOTYPE CHAIN, and the
    // `constructor` fence. The C emitter's arm calls the same function
    // (scr_dyn_obj_key_get), which is the only way the two lanes stay
    // incapable of answering a property differently — the split
    // estado-protochain.md §2e found by building both by hand.
    {
      const isObj = B.tmp();
      B.line(`${isObj} = icmp eq i32 ${kd}, ${DK.OBJ}`);
      const lObj = B.newLabel("kg.ob");
      const lNext = B.newLabel("kg.n");
      B.condBr(isObj, lObj, lNext);
      B.startBlock(lObj);
      host.declare(`declare ptr @scr_dyn_obj_key_get(ptr, ptr, i64)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_obj_key_get(ptr %d, ptr ${kParts.data}, i64 ${kParts.len})`);
      // The walk missed (or threw) — a NULL is the getter's exception or
      // the `constructor` fence and rides out; an UNDEF is the miss, and
      // the question left is Object.prototype's, which lives in the
      // dispatch unit rather than in a stored chain.
      const isNull = B.tmp();
      B.line(`${isNull} = icmp eq ptr ${r}, null`);
      const lOut = B.newLabel("kg.obo");
      const lLive = B.newLabel("kg.obl");
      B.condBr(isNull, lOut, lLive);
      B.startBlock(lOut);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lLive);
      const rk = this.kindOf(B, r);
      const wasUndef = B.tmp();
      B.line(`${wasUndef} = icmp eq i32 ${rk}, ${DK.UNDEF}`);
      const lMiss = B.newLabel("kg.obm");
      const lHit = B.newLabel("kg.obh");
      B.condBr(wasUndef, lMiss, lHit);
      B.startBlock(lHit);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lMiss);
      host.declare(`declare ptr @scr_dyn_intrinsic_method_get(ptr, ptr)`);
      host.declare(`declare void @scr_dyn_release(ptr)`);
      const oim = B.tmp();
      B.line(`${oim} = call ptr @scr_dyn_intrinsic_method_get(ptr %d, ptr %k)`);
      const hasOim = B.tmp();
      B.line(`${hasOim} = icmp ne ptr ${oim}, null`);
      const lOim = B.newLabel("kg.obi");
      const lKeep = B.newLabel("kg.obk");
      B.condBr(hasOim, lOim, lKeep);
      B.startBlock(lOim);
      B.line(`call void @scr_dyn_release(ptr ${r})`);
      B.terminate(`ret ptr ${oim}`);
      B.startBlock(lKeep);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // BIG: a primitive with a real prototype — (5n).toString is a
    // function and (5n).nope is undefined, and the box has no table to
    // tell them apart. The undefined tail would answer undefined for the
    // methods Node returns, so the read is the loud ladder. The C
    // emitter's arm, same runtime entry point.
    {
      const isBg = B.tmp();
      B.line(`${isBg} = icmp eq i32 ${kd}, ${DK.BIG}`);
      const lBg = B.newLabel("kg.bg");
      const lNext = B.newLabel("kg.n");
      B.condBr(isBg, lBg, lNext);
      B.startBlock(lBg);
      host.declare(`declare zeroext i1 @scr_dyn_big_fence(ptr, ptr)`);
      B.line(`call zeroext i1 @scr_dyn_big_fence(ptr %d, ptr ${host.cstr("a property read")})`);
      B.terminate(`ret ptr null`);
      B.startBlock(lNext);
    }
    if (!lit) this.objinstArmLL(B, kd, "scr_dyn_objinst_member_get");
    // MAP: a Map's entries are internal slots and its size/get/has/add
    // live on a prototype the box carries no table for. The undefined tail
    // would answer undefined for every one of them — the OBJINST arm's
    // silent wrong answer, one kind over. scr_dyn_map_key_get answers `size`
    // for every map, undefined for a non-member and the loud ladder for a
    // method read as a value; same runtime entry point as the C emitter's arm.
    //
    // It must also come before any v.obj read: v.map OVERLAYS v.obj in the
    // payload union, so an unguarded load of ->v.obj.len on a MAP box
    // reads the ScrMap pointer as a length.
    {
      const isMp = B.tmp();
      B.line(`${isMp} = icmp eq i32 ${kd}, ${DK.MAP}`);
      const lMp = B.newLabel("kg.mp");
      const lNext = B.newLabel("kg.n");
      B.condBr(isMp, lMp, lNext);
      B.startBlock(lMp);
      host.declare(`declare ptr @scr_dyn_map_key_get(ptr, ptr)`);
      const mr = B.tmp();
      B.line(`${mr} = call ptr @scr_dyn_map_key_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${mr}`);
      B.startBlock(lNext);
    }
    // HANDLE: the tag's modeled properties through the installed ops.
    {
      const isH = B.tmp();
      B.line(`${isH} = icmp eq i32 ${kd}, ${DK.HANDLE}`);
      const lH = B.newLabel("kg.h");
      const lNext = B.newLabel("kg.n");
      B.condBr(isH, lH, lNext);
      B.startBlock(lH);
      host.declare(`declare ptr @scr_dyn_handle_key_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_handle_key_get(ptr %d, ptr %k)`);
      // The C twin: a modeled property answers, a throw (NULL) returns, and
      // a miss (the undefined singleton) falls on to the intrinsic-method
      // tail so a method NAME the handle's dispatch implements reads as a
      // bound function.
      const hasR = B.tmp();
      B.line(`${hasR} = icmp ne ptr ${r}, null`);
      const lSome = B.newLabel("kg.hs");
      const lNull = B.newLabel("kg.hn");
      B.condBr(hasR, lSome, lNull);
      B.startBlock(lNull);
      B.terminate(`ret ptr null`);
      B.startBlock(lSome);
      const rk = this.kindOf(B, r);
      const rUndef = B.tmp();
      B.line(`${rUndef} = icmp eq i32 ${rk}, ${DK.UNDEF}`);
      const lMissH = B.newLabel("kg.hm");
      const lRetH = B.newLabel("kg.hr");
      B.condBr(rUndef, lMissH, lRetH);
      B.startBlock(lRetH);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lMissH);
      intrinsicOrUndef();
      B.startBlock(lNext);
    }
    // ARRBUF: 'byteLength' answers; 'length' and every index are
    // undefined, which is Node. The C twin's arm.
    {
      const isAb = B.tmp();
      B.line(`${isAb} = icmp eq i32 ${kd}, ${DK.ARRBUF}`);
      const lAb = B.newLabel("kg.ab");
      const lNext = B.newLabel("kg.n");
      B.condBr(isAb, lAb, lNext);
      B.startBlock(lAb);
      host.declare(`declare ptr @scr_dyn_arrbuf_key_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_arrbuf_key_get(ptr %d, ptr %k)`);
      // The C twin: a property answers, and the undefined singleton falls
      // on to the intrinsic-method tail so a method NAME reads as a function.
      const rk = this.kindOf(B, r);
      const rUndef = B.tmp();
      B.line(`${rUndef} = icmp eq i32 ${rk}, ${DK.UNDEF}`);
      const lMissA = B.newLabel("kg.abm");
      const lRetA = B.newLabel("kg.abr");
      B.condBr(rUndef, lMissA, lRetA);
      B.startBlock(lRetA);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lMissA);
      intrinsicOrUndef();
      B.startBlock(lNext);
    }
    // The canonical-index parse, shared by BYTES/ARR/STR: digits only,
    // no leading zero. Leaves (digits, idx).
    const parseIndex = (): { digits: string; idx: string } => {
      const digitsSlot = B.slot();
      const idxSlot = B.slot();
      B.entryAllocas.push(`${digitsSlot} = alloca i1`, `${idxSlot} = alloca i64`);
      B.line(`store i1 false, ptr ${digitsSlot}`);
      B.line(`store i64 0, ptr ${idxSlot}`);
      // k->len > 0 && !(k->len > 1 && k->data[0] == '0')
      const nz = B.tmp();
      B.line(`${nz} = icmp ugt i64 ${kParts.len}, 0`);
      const lGo = B.newLabel("kg.ix");
      const lOut = B.newLabel("kg.io");
      B.condBr(nz, lGo, lOut);
      B.startBlock(lGo);
      const multi = B.tmp();
      B.line(`${multi} = icmp ugt i64 ${kParts.len}, 1`);
      const c0 = B.tmp();
      B.line(`${c0} = load i8, ptr ${kParts.data}`);
      const isZero = B.tmp();
      B.line(`${isZero} = icmp eq i8 ${c0}, 48`);
      const leading = B.tmp();
      B.line(`${leading} = and i1 ${multi}, ${isZero}`);
      const lParse = B.newLabel("kg.ip");
      B.condBr(leading, lOut, lParse);
      B.startBlock(lParse);
      B.line(`store i1 true, ptr ${digitsSlot}`);
      this.i64Loop(B, "kg.id", kParts.len, (i) => {
        const cp = B.tmp();
        const c = B.tmp();
        B.line(`${cp} = getelementptr inbounds i8, ptr ${kParts.data}, i64 ${i}`);
        B.line(`${c} = load i8, ptr ${cp}`);
        const lt0 = B.tmp();
        const gt9 = B.tmp();
        B.line(`${lt0} = icmp ult i8 ${c}, 48`);
        B.line(`${gt9} = icmp ugt i8 ${c}, 57`);
        const cur = B.tmp();
        B.line(`${cur} = load i64, ptr ${idxSlot}`);
        const over = B.tmp();
        B.line(`${over} = icmp ugt i64 ${cur}, ${IDX_MAX_DIV10}`);
        const bad0 = B.tmp();
        const bad = B.tmp();
        B.line(`${bad0} = or i1 ${lt0}, ${gt9}`);
        B.line(`${bad} = or i1 ${bad0}, ${over}`);
        const lBad = B.newLabel("kg.ib");
        const lStep = B.newLabel("kg.is");
        B.condBr(bad, lBad, lStep);
        B.startBlock(lBad);
        B.line(`store i1 false, ptr ${digitsSlot}`);
        B.br(lOut);
        B.startBlock(lStep);
        const ten = B.tmp();
        const digit = B.tmp();
        const digit64 = B.tmp();
        const nx = B.tmp();
        B.line(`${ten} = mul i64 ${cur}, 10`);
        B.line(`${digit} = sub i8 ${c}, 48`);
        B.line(`${digit64} = zext i8 ${digit} to i64`);
        B.line(`${nx} = add i64 ${ten}, ${digit64}`);
        B.line(`store i64 ${nx}, ptr ${idxSlot}`);
      });
      B.br(lOut);
      B.startBlock(lOut);
      const digits = B.tmp();
      const idx = B.tmp();
      B.line(`${digits} = load i1, ptr ${digitsSlot}`);
      B.line(`${idx} = load i64, ptr ${idxSlot}`);
      return { digits, idx };
    };
    // `k` is exactly this literal. One shape, so the two keys the BYTES
    // arm tests below cannot drift apart in how they compare.
    const isKey = (lit: string, tag: string): string => {
      host.declare(`declare i32 @memcmp(ptr, ptr, i64)`);
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca i1`);
      B.line(`store i1 false, ptr ${slot}`);
      const lenEq = B.tmp();
      B.line(`${lenEq} = icmp eq i64 ${kParts.len}, ${lit.length}`);
      const lCmp = B.newLabel(`kg.${tag}c`);
      const lj = B.newLabel(`kg.${tag}j`);
      B.condBr(lenEq, lCmp, lj);
      B.startBlock(lCmp);
      const c = B.tmp();
      const same = B.tmp();
      B.line(`${c} = call i32 @memcmp(ptr ${kParts.data}, ptr ${host.cstr(lit)}, i64 ${lit.length})`);
      B.line(`${same} = icmp eq i32 ${c}, 0`);
      B.line(`store i1 ${same}, ptr ${slot}`);
      B.br(lj);
      B.startBlock(lj);
      const out = B.tmp();
      B.line(`${out} = load i1, ptr ${slot}`);
      return out;
    };
    const isLength = (): string => isKey("length", "l6");
    // Parse once up front (pure), branch per kind below — C parses per
    // branch, but the computation is effect-free and identical.
    const lenHit = isLength();
    const { digits, idx } = parseIndex();
    // BYTES: ONE runtime body for both lanes (scr_dyn_bytes_key_get,
    // scr_json.c): length, byteLength, byteOffset, BYTES_PER_ELEMENT,
    // `constructor` and the canonical-index reads, with a DataView
    // answering byteLength/byteOffset only. NULL with an exception
    // pending is a throw (the `constructor` refusal); NULL with nothing
    // pending is a miss, which takes the intrinsic-method tail.
    {
      const isB = B.tmp();
      B.line(`${isB} = icmp eq i32 ${kd}, ${DK.BYTES}`);
      const lB = B.newLabel("kg.by");
      const lNext = B.newLabel("kg.n");
      B.condBr(isB, lB, lNext);
      B.startBlock(lB);
      host.declare(`declare ptr @scr_dyn_bytes_key_get(ptr, ptr)`);
      host.declare(`declare zeroext i1 @scr_exc_pending()`);
      const bk = B.tmp();
      B.line(`${bk} = call ptr @scr_dyn_bytes_key_get(ptr %d, ptr %k)`);
      const hasBk = B.tmp();
      B.line(`${hasBk} = icmp ne ptr ${bk}, null`);
      const lHit = B.newLabel("kg.bh");
      const lMiss = B.newLabel("kg.bm");
      B.condBr(hasBk, lHit, lMiss);
      B.startBlock(lHit);
      B.terminate(`ret ptr ${bk}`);
      B.startBlock(lMiss);
      const pend = B.tmp();
      B.line(`${pend} = call zeroext i1 @scr_exc_pending()`);
      const lThrow = B.newLabel("kg.bt");
      const lTail = B.newLabel("kg.bu");
      B.condBr(pend, lThrow, lTail);
      B.startBlock(lThrow);
      B.terminate(`ret ptr null`);
      B.startBlock(lTail);
      intrinsicOrUndef();
      B.startBlock(lNext);
    }
    // FUNC: own props (defineProperties writes), then name/length.
    {
      const isF = B.tmp();
      B.line(`${isF} = icmp eq i32 ${kd}, ${DK.FUNC}`);
      const lF = B.newLabel("kg.fn");
      const lNext = B.newLabel("kg.n");
      B.condBr(isF, lF, lNext);
      B.startBlock(lF);
      host.declare(`declare ptr @scr_dyn_fn_get(ptr, ptr, i64)`);
      const m = B.tmp();
      B.line(`${m} = call ptr @scr_dyn_fn_get(ptr %d, ptr ${kParts.data}, i64 ${kParts.len})`);
      const has = B.tmp();
      B.line(`${has} = icmp ne ptr ${m}, null`);
      const lHit = B.newLabel("kg.fh");
      const lMiss = B.newLabel("kg.fm");
      B.condBr(has, lHit, lMiss);
      B.startBlock(lHit);
      B.terminate(`ret ptr ${m}`);
      B.startBlock(lMiss);
      intrinsicOrUndef();
      B.startBlock(lNext);
    }
    // ARR / STR: length + canonical-index element/char reads.
    {
      const isA = B.tmp();
      const isS = B.tmp();
      const either = B.tmp();
      B.line(`${isA} = icmp eq i32 ${kd}, ${DK.ARR}`);
      B.line(`${isS} = icmp eq i32 ${kd}, ${DK.STR}`);
      B.line(`${either} = or i1 ${isA}, ${isS}`);
      const lAS = B.newLabel("kg.as");
      const lNext = B.newLabel("kg.n");
      B.condBr(either, lAS, lNext);
      B.startBlock(lAS);
      // A LIVE ARRAY VIEW (a boundary copy of a static number[] / boolean[] /
      // string[]): an index or `length` read answers from the origin, so a
      // mutation either side made is seen. Tested inside the array arm so no
      // other receiver kind pays for it; the `static_copy` byte (offset 14)
      // is read inline and the call behind it is the runtime's single body
      // (scr_dyn_view_key_get), which the C emitter's twin arm also calls.
      if (host.usesDynView) {
        const lVa = B.newLabel("kg.va");
        const lVn = B.newLabel("kg.vn");
        B.condBr(isA, lVa, lVn);
        B.startBlock(lVa);
        const fp = B.tmp();
        const fb = B.tmp();
        const isc = B.tmp();
        B.line(`${fp} = getelementptr inbounds i8, ptr %d, i64 14 ; ->static_copy`);
        B.line(`${fb} = load i8, ptr ${fp}`);
        B.line(`${isc} = icmp ne i8 ${fb}, 0`);
        const lAsk = B.newLabel("kg.vq");
        B.condBr(isc, lAsk, lVn);
        B.startBlock(lAsk);
        host.declare(`declare ptr @scr_dyn_view_key_get(ptr, ptr) cold`);
        const vr = B.tmp();
        B.line(`${vr} = call ptr @scr_dyn_view_key_get(ptr %d, ptr %k)`);
        const vHit = B.tmp();
        B.line(`${vHit} = icmp ne ptr ${vr}, null`);
        const lVHit = B.newLabel("kg.vh");
        B.condBr(vHit, lVHit, lVn);
        B.startBlock(lVHit);
        B.terminate(`ret ptr ${vr}`);
        B.startBlock(lVn);
      }
      host.declare(`declare double @scr_str_utf16_len(ptr)`);
      host.declare(`declare ptr @scr_dyn_new_num(double)`);
      const lLen = B.newLabel("kg.al");
      const lIdx = B.newLabel("kg.ai");
      B.condBr(lenHit, lLen, lIdx);
      B.startBlock(lLen);
      {
        const lArr = B.newLabel("kg.aa");
        const lStr = B.newLabel("kg.asr");
        B.condBr(isA, lArr, lStr);
        B.startBlock(lArr);
        const n = this.lenOf(B, "%d");
        const nd = B.tmp();
        const r = B.tmp();
        B.line(`${nd} = uitofp i64 ${n} to double`);
        B.line(`${r} = call ptr @scr_dyn_new_num(double ${nd})`);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lStr);
        const s = this.payloadOf(B, "%d", "ptr");
        const n2 = B.tmp();
        const r2 = B.tmp();
        B.line(`${n2} = call double @scr_str_utf16_len(ptr ${s})`);
        B.line(`${r2} = call ptr @scr_dyn_new_num(double ${n2})`);
        B.terminate(`ret ptr ${r2}`);
      }
      B.startBlock(lIdx);
      {
        const lTry = B.newLabel("kg.at");
        const lMiss = B.newLabel("kg.am");
        B.condBr(digits, lTry, lMiss);
        B.startBlock(lTry);
        const lArr = B.newLabel("kg.ae");
        const lStr = B.newLabel("kg.ac");
        B.condBr(isA, lArr, lStr);
        B.startBlock(lArr);
        const n = this.lenOf(B, "%d");
        const inR = B.tmp();
        B.line(`${inR} = icmp ult i64 ${idx}, ${n}`);
        const lHit = B.newLabel("kg.ah");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const items = this.itemsOf(B, "%d");
        const e = this.itemAt(B, items, idx);
        const r = this.retainDyn(B, e);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lStr);
        host.declare(`declare ptr @scr_str_char_at(ptr, double)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const n2 = B.tmp();
        B.line(`${n2} = call double @scr_str_utf16_len(ptr ${s})`);
        const idxD = B.tmp();
        B.line(`${idxD} = uitofp i64 ${idx} to double`);
        const inR2 = B.tmp();
        B.line(`${inR2} = fcmp olt double ${idxD}, ${n2}`);
        const lHit2 = B.newLabel("kg.ash");
        B.condBr(inR2, lHit2, lMiss);
        B.startBlock(lHit2);
        const ch = B.tmp();
        B.line(`${ch} = call ptr @scr_str_char_at(ptr ${s}, double ${idxD})`);
        const r2 = B.tmp();
        B.line(`${r2} = call ptr @scr_dyn_new_str(ptr ${ch})`);
        B.line(`call void @scr_str_release(ptr ${ch})`);
        B.terminate(`ret ptr ${r2}`);
        B.startBlock(lMiss);
        // An ARRAY's own NAMED properties (an exec result's index/input/
        // groups, or any `a.k = v`): the C walker's arm, after the element
        // reads and before the intrinsic-method tail. A string answers NULL.
        host.declare(`declare ptr @scr_dyn_arr_key_get(ptr, ptr)`);
        const xr = B.tmp();
        B.line(`${xr} = call ptr @scr_dyn_arr_key_get(ptr %d, ptr %k)`);
        const hasXr = B.tmp();
        B.line(`${hasXr} = icmp ne ptr ${xr}, null`);
        const lXr = B.newLabel("kg.ax");
        const lNoXr = B.newLabel("kg.an");
        B.condBr(hasXr, lXr, lNoXr);
        B.startBlock(lXr);
        B.terminate(`ret ptr ${xr}`);
        B.startBlock(lNoXr);
        intrinsicOrUndef();
      }
      B.startBlock(lNext);
    }
    intrinsicOrUndef();
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %k, i1 zeroext %opt) ${FN_ATTRS} { ; d[k] on dyn`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── destructuring RequireObjectCoercible (ported) ─────────────────── */

  dynDestrCheckHelper(): string {
    const memoKey = "%dynDestrCheck";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_destr_check";
    this.dynBuilders.set(memoKey, name);
    const host = this.host;
    host.declare(`declare void @scr_jb_init(ptr)`);
    host.declare(`declare ptr @scr_jb_finish(ptr)`);
    host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    host.declare(`declare void @scr_throw_error(i32, ptr)`);
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    const isU = B.tmp();
    const isN = B.tmp();
    const unit = B.tmp();
    B.line(`${isU} = icmp eq i32 ${kd}, ${DK.UNDEF}`);
    B.line(`${isN} = icmp eq i32 ${kd}, ${DK.NULL}`);
    B.line(`${unit} = or i1 ${isU}, ${isN}`);
    const lThrow = B.newLabel("ddc.t");
    const lOk = B.newLabel("ddc.o");
    B.condBr(unit, lThrow, lOk);
    B.startBlock(lOk);
    B.terminate(`ret void`);
    B.startBlock(lThrow);
    const buf = "%ddb";
    B.entryAllocas.push(`${buf} = alloca %ScrJsonBuf`);
    B.line(`call void @scr_jb_init(ptr ${buf})`);
    const hasProp = B.tmp();
    B.line(`${hasProp} = icmp ne ptr %firstProp, null`);
    const lProp = B.newLabel("ddc.p");
    const lBare = B.newLabel("ddc.b");
    const lTail = B.newLabel("ddc.e");
    B.condBr(hasProp, lProp, lBare);
    B.startBlock(lProp);
    this.puts(B, buf, "Cannot destructure property '");
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr %firstProp)`);
    this.puts(B, buf, "' of '");
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr %spell)`);
    this.puts(B, buf, "' as it is ");
    B.br(lTail);
    B.startBlock(lBare);
    this.puts(B, buf, "Cannot destructure '");
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr %spell)`);
    this.puts(B, buf, "' as it is ");
    B.br(lTail);
    B.startBlock(lTail);
    const tail = B.tmp();
    B.line(`${tail} = select i1 ${isU}, ptr ${host.cstr("undefined.")}, ptr ${host.cstr("null.")}`);
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr ${tail})`);
    const msg = B.tmp();
    B.line(`${msg} = call ptr @scr_jb_finish(ptr ${buf})`);
    B.line(`call void @scr_throw_error(i32 1, ptr ${msg}) ; SCR_ERR_TYPE`);
    B.terminate(`ret void`);
    this.defs.push(
      `define internal void @${name}(ptr %d, ptr %spell, ptr %firstProp) ${FN_ATTRS} { ; destructuring RequireObjectCoercible`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── GetIterator + first-N steps (dynIterNHelper, ported) ──────────── */

  dynIterNHelper(): string {
    const memoKey = "%dynIterN";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_iter_n";
    this.dynBuilders.set(memoKey, name);
    const host = this.host;
    host.declare(`declare void @scr_jb_init(ptr)`);
    host.declare(`declare ptr @scr_jb_finish(ptr)`);
    host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    host.declare(`declare void @scr_throw_error(i32, ptr)`);
    host.declare(`declare ptr @scr_dyn_new_arr()`);
    host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_new_num(double)`);
    host.declare(`declare ptr @scr_f64_to_scrstr(double)`);
    host.declare(`declare void @scr_str_release(ptr)`);
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    // ISLAND-held sources: an engine array IS iterable — the not-iterable
    // TypeError below would be a wrong claim. Loud fence (lane
    // dyn-routing-ops).
    {
      const isJv = B.tmp();
      B.line(`${isJv} = icmp eq i32 ${kd}, ${DK.JSVAL}`);
      const lJv = B.newLabel("din.jv");
      const lNotJv = B.newLabel("din.njv");
      B.condBr(isJv, lJv, lNotJv);
      B.startBlock(lJv);
      host.declare(`declare zeroext i1 @scr_dyn_isl_fence(ptr, ptr)`);
      const f = B.tmp();
      B.line(`${f} = call zeroext i1 @scr_dyn_isl_fence(ptr %d, ptr ${host.cstr("iteration")})`);
      B.terminate(`ret ptr null`);
      B.startBlock(lNotJv);
    }
    const okA = B.tmp();
    const okS = B.tmp();
    const okB = B.tmp();
    const ok01 = B.tmp();
    const ok = B.tmp();
    B.line(`${okA} = icmp eq i32 ${kd}, ${DK.ARR}`);
    B.line(`${okS} = icmp eq i32 ${kd}, ${DK.STR}`);
    B.line(`${okB} = icmp eq i32 ${kd}, ${DK.BYTES}`);
    B.line(`${ok01} = or i1 ${okA}, ${okS}`);
    B.line(`${ok} = or i1 ${ok01}, ${okB}`);
    const lGo = B.newLabel("din.g");
    const lThrow = B.newLabel("din.t");
    B.condBr(ok, lGo, lThrow);
    // V8's exact not-iterable TypeError.
    B.startBlock(lThrow);
    const buf = "%dib";
    B.entryAllocas.push(`${buf} = alloca %ScrJsonBuf`);
    B.line(`call void @scr_jb_init(ptr ${buf})`);
    const lU = B.newLabel("din.u");
    const lN = B.newLabel("din.n");
    const lB2 = B.newLabel("din.b");
    const lNum = B.newLabel("din.m");
    const lF = B.newLabel("din.f");
    const lDef = B.newLabel("din.d");
    const lTail = B.newLabel("din.e");
    B.terminate(
      `switch i32 ${kd}, label %${lDef} [ i32 ${DK.UNDEF}, label %${lU} i32 ${DK.NULL}, label %${lN} i32 ${DK.BOOL}, label %${lB2} i32 ${DK.NUM}, label %${lNum} i32 ${DK.FUNC}, label %${lF} ]`,
    );
    B.startBlock(lU);
    this.puts(B, buf, "undefined");
    B.br(lTail);
    B.startBlock(lN);
    this.puts(B, buf, "object null");
    B.br(lTail);
    B.startBlock(lB2);
    {
      const bv = this.boolOf(B, "%d");
      const s = B.tmp();
      B.line(`${s} = select i1 ${bv}, ptr ${host.cstr("boolean true")}, ptr ${host.cstr("boolean false")}`);
      B.line(`call void @scr_jb_puts(ptr ${buf}, ptr ${s})`);
      B.br(lTail);
    }
    B.startBlock(lNum);
    {
      this.puts(B, buf, "number ");
      const x = this.payloadOf(B, "%d", "double");
      const s = B.tmp();
      B.line(`${s} = call ptr @scr_f64_to_scrstr(double ${x})`);
      this.putScrStr(B, buf, s);
      B.line(`call void @scr_str_release(ptr ${s})`);
      B.br(lTail);
    }
    B.startBlock(lF);
    this.puts(B, buf, "function");
    B.br(lTail);
    B.startBlock(lDef);
    this.puts(B, buf, "object");
    B.br(lTail);
    B.startBlock(lTail);
    this.puts(B, buf, " is not iterable (cannot read property Symbol(Symbol.iterator))");
    const msg = B.tmp();
    B.line(`${msg} = call ptr @scr_jb_finish(ptr ${buf})`);
    B.line(`call void @scr_throw_error(i32 1, ptr ${msg}) ; SCR_ERR_TYPE`);
    B.terminate(`ret ptr null`);
    B.startBlock(lGo);
    const out = B.tmp();
    B.line(`${out} = call ptr @scr_dyn_new_arr()`);
    this.i64Loop(B, "din", "%n", (i) => {
      const itemSlot = B.slot();
      B.entryAllocas.push(`${itemSlot} = alloca ptr`);
      const lArr = B.newLabel("din.ia");
      const lBy = B.newLabel("din.ib");
      const lStr = B.newLabel("din.is");
      const lPush = B.newLabel("din.ip");
      const lNotA = B.newLabel("din.na");
      B.condBr(okA, lArr, lNotA);
      B.startBlock(lNotA);
      B.condBr(okB, lBy, lStr);
      // ARR: item = i < len ? retain(items[i]) : retain(undefined)
      B.startBlock(lArr);
      {
        const n = this.lenOf(B, "%d");
        const inR = B.tmp();
        B.line(`${inR} = icmp ult i64 ${i}, ${n}`);
        const lHit = B.newLabel("din.ah");
        const lMiss = B.newLabel("din.am");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const items = this.itemsOf(B, "%d");
        const e = this.itemAt(B, items, i);
        const r = this.retainDyn(B, e);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      // BYTES: by byte.
      B.startBlock(lBy);
      {
        const bts = this.payloadOf(B, "%d", "ptr");
        const blenp = B.tmp();
        const blen = B.tmp();
        B.line(`${blenp} = getelementptr inbounds i8, ptr ${bts}, i64 8 ; ->len`);
        B.line(`${blen} = load i64, ptr ${blenp}`);
        const inR = B.tmp();
        B.line(`${inR} = icmp ult i64 ${i}, ${blen}`);
        const lHit = B.newLabel("din.bh");
        const lMiss = B.newLabel("din.bm");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const bdatap = B.tmp();
        const bdata = B.tmp();
        B.line(`${bdatap} = getelementptr inbounds i8, ptr ${bts}, i64 24 ; ->data`);
        B.line(`${bdata} = load ptr, ptr ${bdatap}`);
        const bp = B.tmp();
        const bv = B.tmp();
        const bd = B.tmp();
        const r = B.tmp();
        B.line(`${bp} = getelementptr inbounds i8, ptr ${bdata}, i64 ${i}`);
        B.line(`${bv} = load i8, ptr ${bp}`);
        B.line(`${bd} = uitofp i8 ${bv} to double`);
        B.line(`${r} = call ptr @scr_dyn_new_num(double ${bd})`);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      // STR: whole code POINTS (the string iterator, not charAt).
      B.startBlock(lStr);
      {
        host.declare(`declare double @scr_str_utf16_len(ptr)`);
        host.declare(`declare ptr @scr_str_cp_at(ptr, double)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const len = B.tmp();
        B.line(`${len} = call double @scr_str_utf16_len(ptr ${s})`);
        const atSlot = B.slot();
        const stepSlot = B.slot();
        B.entryAllocas.push(`${atSlot} = alloca double`, `${stepSlot} = alloca i64`);
        B.line(`store double ${f64Lit(0)}, ptr ${atSlot}`);
        B.line(`store i64 0, ptr ${stepSlot}`);
        const lc = B.newLabel("din.sc");
        const lb = B.newLabel("din.sb");
        const le = B.newLabel("din.se");
        B.br(lc);
        B.startBlock(lc);
        const st = B.tmp();
        const at = B.tmp();
        const c1 = B.tmp();
        const c2 = B.tmp();
        const cont = B.tmp();
        B.line(`${st} = load i64, ptr ${stepSlot}`);
        B.line(`${at} = load double, ptr ${atSlot}`);
        B.line(`${c1} = icmp ult i64 ${st}, ${i}`);
        B.line(`${c2} = fcmp olt double ${at}, ${len}`);
        B.line(`${cont} = and i1 ${c1}, ${c2}`);
        B.condBr(cont, lb, le);
        B.startBlock(lb);
        const cp = B.tmp();
        const cpl = B.tmp();
        const at2 = B.tmp();
        B.line(`${cp} = call ptr @scr_str_cp_at(ptr ${s}, double ${at})`);
        B.line(`${cpl} = call double @scr_str_utf16_len(ptr ${cp})`);
        B.line(`${at2} = fadd double ${at}, ${cpl}`);
        B.line(`store double ${at2}, ptr ${atSlot}`);
        B.line(`call void @scr_str_release(ptr ${cp})`);
        const st2 = B.tmp();
        B.line(`${st2} = add i64 ${st}, 1`);
        B.line(`store i64 ${st2}, ptr ${stepSlot}`);
        B.br(lc);
        B.startBlock(le);
        const atF = B.tmp();
        B.line(`${atF} = load double, ptr ${atSlot}`);
        const inR = B.tmp();
        B.line(`${inR} = fcmp olt double ${atF}, ${len}`);
        const lHit = B.newLabel("din.sh");
        const lMiss = B.newLabel("din.sm");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const cp2 = B.tmp();
        const r = B.tmp();
        B.line(`${cp2} = call ptr @scr_str_cp_at(ptr ${s}, double ${atF})`);
        B.line(`${r} = call ptr @scr_dyn_new_str(ptr ${cp2})`);
        B.line(`call void @scr_str_release(ptr ${cp2})`);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      B.startBlock(lPush);
      const item = B.tmp();
      B.line(`${item} = load ptr, ptr ${itemSlot}`);
      B.line(`call void @scr_dyn_arr_push(ptr ${out}, ptr ${item}) ; push takes ownership`);
    });
    B.terminate(`ret ptr ${out}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, i64 %n) ${FN_ATTRS} { ; destructuring GetIterator + N steps`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /* ── the checked-dynamic function boundary (ported) ────────────────── */

  /** The dyn argument spelling of one static value: dyn passes through
   * (+1), funcs box anonymously, everything else rides toDyn. `expr` is
   * BORROWED in every arm. Emits into the given builder. */
  private toDynExpr(B: BlockBuilder, t: IrType, expr: string): string {
    if (t.kind === "dyn") return this.retainDyn(B, expr);
    if (t.kind === "func") {
      const box = this.dynFuncBoxHelper(t);
      const r = B.tmp();
      B.line(`${r} = call ptr @${box}(ptr ${expr}, ptr null, ptr null)`);
      return r;
    }
    if (t.kind === "jsval") {
      // An island value wraps by reference (scalar-normalizing) — the
      // jsval-returning callback shape of the routed-dispatch lane.
      this.host.declare(`declare ptr @scr_dyn_from_jsval(ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_from_jsval(ptr ${expr})`);
      return r;
    }
    const r = B.tmp();
    B.line(`${r} = call ptr @${this.toDynHelper(t)}(${this.valTy(t)} ${expr})`);
    return r;
  }

  /** The call thunk for one closure signature: validate each dyn arg
   * into the declared param type, call through the closure, convert the
   * result back to a dyn value (+1). */
  /** The head of a thunk with a second body: the closure it holds is the one
   * analysed and the argument is a plain object of the right kinds. */
  private leanBranch(B: BlockBuilder, t: IrType & { kind: "func" }, lean: IrLeanThunk): void {
    const host = this.host;
    const params = t.params.map((p, j) => (j === lean.param ? DYN : p));
    const other = this.dynFuncThunkHelper({ ...t, params }, host.callTarget(lean.leanName));
    const rows = lean.members.map((m) => `{ ptr, i32, i32 } { ptr ${host.cstr(m.name)}, i32 ${Buffer.byteLength(m.name, "utf8")}, i32 ${m.mask} }`);
    const table = host.addGlobal("sc_pm", (sym) => `@${sym} = internal constant [${rows.length} x { ptr, i32, i32 }] [${rows.join(", ")}]`);
    host.declare(`declare zeroext i1 @scr_dyn_plain_shape(ptr, ptr, i64)`);
    const lArgs = B.newLabel("dfk.ln");
    const lShape = B.newLabel("dfk.ls");
    const lTake = B.newLabel("dfk.lt");
    const lNext = B.newLabel("dfk.lx");
    const fnp = B.tmp();
    const fn = B.tmp();
    const same = B.tmp();
    B.line(`${fnp} = getelementptr inbounds %ScrClosure, ptr %c, i64 0, i32 6`);
    B.line(`${fn} = load ptr, ptr ${fnp}`);
    B.line(`${same} = icmp eq ptr ${fn}, @${host.callTarget(lean.fnName)}`);
    B.condBr(same, lArgs, lNext);
    B.startBlock(lArgs);
    const has = B.tmp();
    B.line(`${has} = icmp ugt i64 %argc, ${lean.param}`);
    B.condBr(has, lShape, lNext);
    B.startBlock(lShape);
    const ap = B.tmp();
    const av = B.tmp();
    const ok = B.tmp();
    B.line(`${ap} = getelementptr inbounds ptr, ptr %args, i64 ${lean.param}`);
    B.line(`${av} = load ptr, ptr ${ap}`);
    B.line(`${ok} = call zeroext i1 @scr_dyn_plain_shape(ptr ${av}, ptr ${table}, i64 ${lean.members.length})`);
    B.condBr(ok, lTake, lNext);
    B.startBlock(lTake);
    if (host.crDoorAt(lean.leanName)) host.emitCallReuseMark(B);
    const r = B.tmp();
    B.line(`${r} = call ptr @${other}(ptr %c, ptr %args, i64 %argc)`);
    B.terminate(`ret ptr ${r}`);
    B.startBlock(lNext);
  }

  /** The walk of backend/foreach-direct.ts for one callback body (the C twin is emit-walkers.ts feDirectHelper). */
  feDirectHelper(fn: IrFunction, argc: number): string {
    const key = `foreach over ${fn.name} with ${argc}`;
    const existing = this.dynFuncThunks.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_fe", key, this.dynFuncThunks.size);
    this.dynFuncThunks.set(key, name);
    const host = this.host;
    const B = new BlockBuilder();
    host.declare(`declare i64 @scr_dyn_fe_begin(ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_fe_item(ptr, ptr, i64)`);
    host.declare(`declare ptr @scr_dyn_invoke(ptr, ptr, ptr, i64, ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    const cloSlot = B.slot();
    B.entryAllocas.push(`${cloSlot} = alloca ptr`);
    const iSlot = B.slot();
    B.entryAllocas.push(`${iSlot} = alloca i64`);
    const fnv = B.tmp();
    B.line(`${fnv} = load ptr, ptr %args`);
    B.line(`store ptr null, ptr ${cloSlot}`);
    const len = B.tmp();
    B.line(`${len} = call i64 @scr_dyn_fe_begin(ptr %recv, ptr ${fnv}, ptr ${cloSlot})`);
    const generic = B.tmp();
    B.line(`${generic} = icmp eq i64 ${len}, -1`);
    const lg = B.newLabel("fe.g");
    const lw = B.newLabel("fe.w");
    const lc = B.newLabel("fe.c");
    const lb = B.newLabel("fe.b");
    const lx = B.newLabel("fe.x");
    const lk = B.newLabel("fe.k");
    const le = B.newLabel("fe.e");
    B.condBr(generic, lg, lw);
    B.startBlock(lg);
    const g = B.tmp();
    B.line(`${g} = call ptr @scr_dyn_invoke(ptr %recv, ptr ${host.cstr("forEach")}, ptr %args, i64 ${argc}, ptr %what)`);
    B.terminate(`ret ptr ${g}`);
    B.startBlock(lw);
    const c = B.tmp();
    B.line(`${c} = load ptr, ptr ${cloSlot}`);
    if (argc > 1) {
      host.declare(`declare void @scr_dyn_this_push_dyn(ptr)`);
      host.declare(`declare void @scr_dyn_this_pop()`);
      const tp = B.tmp();
      const tv = B.tmp();
      B.line(`${tp} = getelementptr inbounds ptr, ptr %args, i64 1`);
      B.line(`${tv} = load ptr, ptr ${tp}`);
      B.line(`call void @scr_dyn_this_push_dyn(ptr ${tv})`);
    }
    B.line(`store i64 0, ptr ${iSlot}`);
    B.br(lc);
    B.startBlock(lc);
    const i = B.tmp();
    const more = B.tmp();
    B.line(`${i} = load i64, ptr ${iSlot}`);
    B.line(`${more} = icmp ult i64 ${i}, ${len}`);
    B.condBr(more, lb, le);
    B.startBlock(lb);
    const item = B.tmp();
    const none = B.tmp();
    B.line(`${item} = call ptr @scr_dyn_fe_item(ptr %recv, ptr ${c}, i64 ${i})`);
    B.line(`${none} = icmp eq ptr ${item}, null`);
    B.condBr(none, lk, lx);
    B.startBlock(lx);
    const n = fn.params.length;
    const args = [`ptr ${c}`];
    if (n > 0) args.push(`ptr ${item}`);
    if (n > 1) {
      host.declare(`declare ptr @scr_dyn_new_num(double)`);
      const d = B.tmp();
      B.line(`${d} = uitofp i64 ${i} to double`);
      const idx = B.tmp();
      B.line(`${idx} = call ptr @scr_dyn_new_num(double ${d})`);
      args.push(`ptr ${idx}`);
    }
    if (n > 2) args.push(`ptr ${this.retainDyn(B, "%recv")}`);
    const ret = fn.returnType.kind === "void" ? "void" : this.valTy(fn.returnType);
    const r = fn.returnType.kind === "void" ? null : B.tmp();
    B.line(`${r === null ? "" : `${r} = `}call ${ret} @${host.callTarget(fn.name)}(${args.join(", ")})`);
    if (n === 0) B.line(`call void @scr_dyn_release(ptr ${item})`);
    this.pendingBail(B, "fe", () => { if (argc > 1) B.line(`call void @scr_dyn_this_pop()`); }, "ptr null");
    if (fn.returnType.kind === "dyn") B.line(`call void @scr_dyn_release(ptr ${r})`);
    B.br(lk);
    B.startBlock(lk);
    const next = B.tmp();
    B.line(`${next} = add i64 ${i}, 1`);
    B.line(`store i64 ${next}, ptr ${iSlot}`);
    B.br(lc);
    B.startBlock(le);
    if (argc > 1) B.line(`call void @scr_dyn_this_pop()`);
    const u = this.undef(B);
    B.terminate(`ret ptr ${this.retainDyn(B, u)}`);
    this.defs.push(`define internal ptr @${name}(ptr %recv, ptr %args, ptr %what) ${FN_ATTRS} { ; ${key}`, B.render(), `}`, ``);
    return name;
  }

  dynFuncThunkHelper(t: IrType & { kind: "func" }, callee?: string): string {
    const key = callee === undefined ? typeKey(t) : `${typeKey(t)} via ${callee}`;
    const existing = this.dynFuncThunks.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_dfk", key, this.dynFuncThunks.size);
    this.dynFuncThunks.set(key, name);
    const host = this.host;
    const B = new BlockBuilder();
    const argNames: string[] = [];
    for (const lean of callee === undefined ? host.leanThunks : []) {
      if (lean.sigKey === key) this.leanBranch(B, t, lean);
    }
    // The LAST parameter of a restIn signature IS the pack (`...args:
    // unknown[]`), not a positional: the call's arguments from that index
    // on go INTO it. Taking args[L] alone bound the callee's `args` to the
    // first argument, so `args.length` read the first argument's length —
    // the C lane's dynFuncThunkHelper carries the same rule and the same
    // note.
    const restInAt = t.restIn === true ? t.params.length - 1 : -1;
    t.params.forEach((p, i) => {
      if (i === restInAt) {
        host.declare(`declare ptr @scr_dyn_new_arr()`);
        host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
        const rp = B.tmp();
        B.line(`${rp} = call ptr @scr_dyn_new_arr()`);
        const riSlot = B.slot();
        B.entryAllocas.push(`${riSlot} = alloca i64`);
        B.line(`store i64 ${i}, ptr ${riSlot}`);
        const lc = B.newLabel("dfk.pc");
        const lb = B.newLabel("dfk.pb");
        const le = B.newLabel("dfk.pe");
        B.br(lc);
        B.startBlock(lc);
        const ri = B.tmp();
        const cont = B.tmp();
        B.line(`${ri} = load i64, ptr ${riSlot}`);
        B.line(`${cont} = icmp ult i64 ${ri}, %argc`);
        B.condBr(cont, lb, le);
        B.startBlock(lb);
        const pap = B.tmp();
        const pav = B.tmp();
        B.line(`${pap} = getelementptr inbounds ptr, ptr %args, i64 ${ri}`);
        B.line(`${pav} = load ptr, ptr ${pap}`);
        const prv = this.retainDyn(B, pav);
        B.line(`call void @scr_dyn_arr_push(ptr ${rp}, ptr ${prv})`);
        const ri2 = B.tmp();
        B.line(`${ri2} = add i64 ${ri}, 1`);
        B.line(`store i64 ${ri2}, ptr ${riSlot}`);
        B.br(lc);
        B.startBlock(le);
        if (p.kind === "dyn") {
          argNames.push(rp);
        } else {
          // A TYPED rest slot (`...xs: string[]`) keeps its element check:
          // the pack is validated through the array's own dynCheck.
          const pathSlot = B.slot();
          B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
          const pp = B.tmp();
          const kp2 = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr null, ptr ${pp}`);
          B.line(`${kp2} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr null, ptr ${kp2}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store i64 ${i}, ptr ${ip}`);
          const a = B.tmp();
          B.line(`${a} = call ${this.valTy(p)} @${this.dynCheckHelper(p)}(ptr ${rp}, ptr ${pathSlot})`);
          host.declare(`declare void @scr_dyn_release(ptr)`);
          B.line(`call void @scr_dyn_release(ptr ${rp})`);
          this.pendingBail(B, "dfk", () => {
            t.params.slice(0, i).forEach((q, j) => {
              if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${argNames[j]})`);
            });
          }, "ptr null");
          argNames.push(a);
        }
        return;
      }
      // JS arity: a missing argument IS the undefined dyn value.
      const adSlot = B.slot();
      B.entryAllocas.push(`${adSlot} = alloca ptr`);
      const has = B.tmp();
      B.line(`${has} = icmp ult i64 ${i}, %argc`);
      const lHas = B.newLabel("dfk.h");
      const lMiss = B.newLabel("dfk.m");
      const lj = B.newLabel("dfk.j");
      B.condBr(has, lHas, lMiss);
      B.startBlock(lHas);
      const ap = B.tmp();
      const av = B.tmp();
      B.line(`${ap} = getelementptr inbounds ptr, ptr %args, i64 ${i}`);
      B.line(`${av} = load ptr, ptr ${ap}`);
      B.line(`store ptr ${av}, ptr ${adSlot}`);
      B.br(lj);
      B.startBlock(lMiss);
      const u = this.undef(B);
      B.line(`store ptr ${u}, ptr ${adSlot}`);
      B.br(lj);
      B.startBlock(lj);
      const ad = B.tmp();
      B.line(`${ad} = load ptr, ptr ${adSlot}`);
      if (p.kind === "dyn") {
        argNames.push(this.retainDyn(B, ad));
      } else if (p.kind === "jsval") {
        // A checker-'any' param: the dyn argument enters the island —
        // wrapped cells unwrap by reference, data deep-copies, boxed
        // functions cross through the host shim; a kind with no crossing
        // throws the catchable TypeError (null + pending).
        host.declare(`declare ptr @scr_jsval_from_dyn(ptr)`);
        const a = B.tmp();
        B.line(`${a} = call ptr @scr_jsval_from_dyn(ptr ${ad})`);
        const isNull = B.tmp();
        B.line(`${isNull} = icmp eq ptr ${a}, null`);
        const lFail = B.newLabel("dfk.jf");
        const lOk = B.newLabel("dfk.jo");
        B.condBr(isNull, lFail, lOk);
        B.startBlock(lFail);
        t.params.slice(0, i).forEach((q, j) => {
          if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${argNames[j]})`);
        });
        B.terminate(`ret ptr null`);
        B.startBlock(lOk);
        argNames.push(a);
      } else {
        const pathSlot = B.slot();
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const pp = B.tmp();
        const kp2 = B.tmp();
        const ip = B.tmp();
        B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
        B.line(`store ptr null, ptr ${pp}`);
        B.line(`${kp2} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
        B.line(`store ptr null, ptr ${kp2}`);
        B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
        B.line(`store i64 ${i}, ptr ${ip}`);
        const a = B.tmp();
        B.line(`${a} = call ${this.valTy(p)} @${this.dynCheckHelper(p)}(ptr ${ad}, ptr ${pathSlot})`);
        this.pendingBail(B, "dfk", () => {
          t.params.slice(0, i).forEach((q, j) => {
            if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${argNames[j]})`);
          });
        }, "ptr null");
        argNames.push(a);
      }
    });
    // VARIADIC (rest-marked) signatures: one extra trailing dyn-array
    // param carries the call's arguments from index params.length on.
    let rest: string | null = null;
    if (t.rest) {
      host.declare(`declare ptr @scr_dyn_new_arr()`);
      host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
      rest = B.tmp();
      B.line(`${rest} = call ptr @scr_dyn_new_arr()`);
      const riSlot = B.slot();
      B.entryAllocas.push(`${riSlot} = alloca i64`);
      B.line(`store i64 ${t.params.length}, ptr ${riSlot}`);
      const lc = B.newLabel("dfk.rc");
      const lb = B.newLabel("dfk.rb");
      const le = B.newLabel("dfk.re");
      B.br(lc);
      B.startBlock(lc);
      const ri = B.tmp();
      const cont = B.tmp();
      B.line(`${ri} = load i64, ptr ${riSlot}`);
      B.line(`${cont} = icmp ult i64 ${ri}, %argc`);
      B.condBr(cont, lb, le);
      B.startBlock(lb);
      const ap = B.tmp();
      const av = B.tmp();
      B.line(`${ap} = getelementptr inbounds ptr, ptr %args, i64 ${ri}`);
      B.line(`${av} = load ptr, ptr ${ap}`);
      const rv = this.retainDyn(B, av);
      B.line(`call void @scr_dyn_arr_push(ptr ${rest}, ptr ${rv})`);
      const ri2 = B.tmp();
      B.line(`${ri2} = add i64 ${ri}, 1`);
      B.line(`store i64 ${ri2}, ptr ${riSlot}`);
      B.br(lc);
      B.startBlock(le);
    }
    // The closure CONSUMES its params (+1 each moved in).
    const fnp = B.tmp();
    const fn = B.tmp();
    B.line(`${fnp} = getelementptr inbounds %ScrClosure, ptr %c, i64 0, i32 6`);
    B.line(`${fn} = load ptr, ptr ${fnp}`);
    const target = callee === undefined ? fn : `@${callee}`;
    const retTy = t.ret.kind === "void" ? "void" : this.valTy(t.ret);
    const callArgs = [
      `ptr %c`,
      ...t.params.map((p, i) => `${this.valTy(p)} ${argNames[i]}`),
      ...(rest !== null ? [`ptr ${rest}`] : []),
    ].join(", ");
    if (t.ret.kind === "void") {
      B.line(`call void ${target}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null");
      const u = this.undef(B);
      const r = this.retainDyn(B, u);
      B.terminate(`ret ptr ${r}`);
    } else if (t.ret.kind === "dyn") {
      const r = B.tmp();
      B.line(`${r} = call ptr ${target}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null");
      B.terminate(`ret ptr ${r}`);
    } else {
      const r = B.tmp();
      B.line(`${r} = call ${retTy} ${target}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null");
      let out = this.toDynExpr(B, t.ret, r);
      if (arrayTypeHasLiveView(t.ret)) {
        // The C twin's note: a returned array stays one array with its other holders.
        const { retain, release } = vAdapters(host, t.ret);
        out = this.originMarkCall(B, t.ret, out, r, retain, release);
      }
      if (isRefCounted(t.ret)) B.line(`call void ${releaseSym(host, t.ret)}(ptr ${r})`);
      B.terminate(`ret ptr ${out}`);
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %c, ptr %args, i64 %argc) ${FN_ATTRS} { ; dyn call thunk for ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }


  /** The MEMBER TABLE of one boxable class, as .ll — the C lane's
   * dynClassMembers, rendered here.
   *
   * WHICH rows exist is not decided in either backend: `dynMemberRows`
   * (backend/dyn-members.ts) decides it once, because a name one lane
   * answers and the other refuses is exactly the two-lanes-one-question
   * defect this layer is arranged to avoid. This renders those rows —
   * one internal wrapper per row, plus the constant array the descriptor
   * points at.
   *
   * Answers null for a class with no rows: the descriptor then carries
   * `ptr null, i64 0` and behaves exactly as it did before member tables
   * existed. */
  classMemberTable(className: string, statics = false): { sym: string; count: number } | null {
    const host = this.host;
    const meta = host.classMetaFor(className);
    const getRec = (id: string) => host.recordsById.get(id);
    const getUni = (id: string) => host.unionsById.get(id);
    const rows = statics
      ? dynStaticTable(meta, host.fnByName, getRec, getUni).rows
      : dynMemberRows(meta, host.fnByName, getRec, getUni);
    if (rows.length === 0) return null;
    const struct = mangleClassStruct(className);
    const entries: string[] = [];

    for (const row of rows) {
      const sym = `sc_dclm_${this.classMemberFns++}`;
      const nameLit = host.cstr(row.name);
      const nameLen = Buffer.byteLength(row.name, "utf8");
      if (row.kind === "shadow") {
        // The C twin's rule (emit-walkers.ts): the function `target` while the
        // private flag is set, undefined otherwise; enumerable 3.
        const B = new BlockBuilder();
        const idx = host.classFieldGep(className, row.flag);
        const p = B.tmp();
        B.line(`${p} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${idx} ; .${row.flag}`);
        const raw = B.tmp();
        B.line(`${raw} = load i8, ptr ${p}`);
        const on = B.tmp();
        B.line(`${on} = trunc i8 ${raw} to i1`);
        const lOn = B.newLabel("dclm.on");
        const lOff = B.newLabel("dclm.off");
        B.condBr(on, lOn, lOff);
        B.startBlock(lOn);
        this.host.declare(`declare ptr @scr_dyn_shadow_method(ptr)`);
        const fnBox = B.tmp();
        B.line(`${fnBox} = call ptr @scr_dyn_shadow_method(ptr ${host.cstr(row.target)})`);
        B.terminate(`ret ptr ${fnBox}`);
        B.startBlock(lOff);
        const u = this.undef(B);
        const r = this.retainDyn(B, u);
        B.terminate(`ret ptr ${r}`);
        this.defs.push(
          `define internal ptr @${sym}(ptr %o) ${FN_ATTRS} { ; member get ${className}.${row.name} (own method shadow)`,
          B.render(),
          `}`,
          ``,
        );
        entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr @${sym}, ptr null, i8 3, i8 ${row.ordk}, i16 0, ptr null }`);
        continue;
      }
      if (row.kind === "setOnly") {
        // The C twin's rule (emit-walkers.ts): a setter with no getter reads undefined.
        const B = new BlockBuilder();
        const u = this.undef(B);
        const r = this.retainDyn(B, u);
        B.terminate(`ret ptr ${r}`);
        this.defs.push(
          `define internal ptr @${sym}(ptr %o) ${FN_ATTRS} { ; member get ${className}.${row.name} (setter only)`,
          B.render(),
          `}`,
          ``,
        );
        entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr @${sym}, ptr null, i8 0, i8 0, i16 ${row.accl}, ptr null }`);
        continue;
      }
      if (row.kind === "eeCell") {
        // The C twin's rule (emit-walkers.ts): the registry's value of one emitter key, absent until the order
        // record notes it. The instance is boxed for the read (the once wrappers of the _events view keep it).
        const B = new BlockBuilder();
        const objTy: IrType = { kind: "object", className };
        const box = B.tmp();
        B.line(`${box} = call ptr @${this.toDynHelper(objTy)}(ptr %o)`);
        const ep = B.tmp();
        B.line(`${ep} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${host.classFieldGep(className, EMITTER_MIXIN_FIELD_NAME)} ; .${EMITTER_MIXIN_FIELD_NAME}`);
        const em = B.tmp();
        B.line(`${em} = load ptr, ptr ${ep}`);
        const rp = B.tmp();
        B.line(`${rp} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${host.classOrdGep(className)}`);
        host.declare(`declare ptr @scr_ee_cell_get(ptr, ptr, ptr, i32, i32)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_ee_cell_get(ptr ${box}, ptr ${em}, ptr ${rp}, i32 ${row.ordk - 1}, i32 ${row.cell})`);
        host.declare(`declare void @scr_dyn_release(ptr)`);
        B.line(`call void @scr_dyn_release(ptr ${box})`);
        B.terminate(`ret ptr ${r}`);
        this.defs.push(
          `define internal ptr @${sym}(ptr %o) ${FN_ATTRS} { ; member get ${className}.${row.name} (emitter key)`,
          B.render(),
          `}`,
          ``,
        );
        entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr @${sym}, ptr null, i8 4, i8 ${row.ordk}, i16 0, ptr null }`);
        continue;
      }
      if (row.kind === "field") {
        const B = new BlockBuilder();
        const nwRow = row.type.kind === "dyn" ? host.narrowSlotOf(className, row.name) : undefined;
        // A narrow field owns no struct slot (ir/narrow-slot.ts): nothing to GEP or load here, the accessor below reads the lane.
        const raw = B.tmp();
        if (nwRow === undefined) {
          const idx = host.classFieldGep(className, row.name);
          const p = B.tmp();
          B.line(`${p} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${idx} ; .${row.name}`);
          B.line(`${raw} = load ${llFieldType(row.type)}, ptr ${p}`);
        } else {
          B.line(`${raw} = bitcast ptr null to ptr`);
        }
        let v = raw;
        // A `bool` field is STORED as i8 and passed as i1 — the record
        // walker's own trunc, for the same reason.
        if (llFieldType(row.type) === "i8") {
          const b = B.tmp();
          B.line(`${b} = trunc i8 ${raw} to i1`);
          v = b;
        }
        // An error's `code` on the runtime slot is NULL until assigned (the C twin is in emit-walkers.ts).
        if (row.nullIsAbsent === true) {
          host.declare(`declare ptr @scr_dyn_undefined()`);
          const unset = B.tmp();
          const lUnset = B.newLabel("code.unset");
          const lSet = B.newLabel("code.set");
          B.line(`${unset} = icmp eq ptr ${raw}, null`);
          B.condBr(unset, lUnset, lSet);
          B.startBlock(lUnset);
          const und = B.tmp();
          B.line(`${und} = call ptr @scr_dyn_undefined()`);
          B.terminate(`ret ptr ${und}`);
          B.startBlock(lSet);
        }
        // A NUMBER-SLOT field (ir/num-slot.ts): the row answers the raw half when the dyn slot holds the marker.
        let slotOut: string | null = null;
        if (nwRow !== undefined) {
          // A NARROW field (ir/narrow-slot.ts): lane `idx` when its presence bit is set, else the overflow array's entry.
          const d = nwRow.def.narrow!;
          const gp = (name: string): string => {
            const t = B.tmp();
            B.line(`${t} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${host.classFieldGep(className, name)} ; .${name}`);
            return t;
          };
          if (nwRow.cold !== undefined) {
            const xp = gp(d.ext);
            const xv = B.tmp();
            B.line(`${xv} = load ptr, ptr ${xp}`);
            slotOut = B.tmp();
            host.declare(`declare ptr @scr_nc_get_v(ptr, i32, i32)`);
            B.line(`${slotOut} = call ptr @scr_nc_get_v(ptr ${xv}, i32 ${nwRow.idx}, i32 ${nwRow.cold.absent ? 1 : 0})`);
          } else {
          const lp = gp(d.lanes[0]!);
          const mp = gp(d.mask);
          const xp = gp(d.ext);
          const xv = B.tmp();
          B.line(`${xv} = load ptr, ptr ${xp}`);
          slotOut = B.tmp();
          host.declare(`declare ptr @scr_nw_get_v(ptr, ptr, ptr, i32)`);
          B.line(`${slotOut} = call ptr @scr_nw_get_v(ptr ${lp}, ptr ${mp}, ptr ${xv}, i32 ${nwRow.idx})`);
          }
        }
        const slotHalf = nwRow === undefined && row.type.kind === "dyn" ? host.numSlotHalfOf(className, row.name) : undefined;
        if (slotHalf !== undefined) {
          const hp = B.tmp();
          B.line(`${hp} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${host.classFieldGep(className, slotHalf)} ; .${slotHalf}`);
          const hv = B.tmp();
          B.line(`${hv} = load double, ptr ${hp}`);
          slotOut = B.tmp();
          host.declare(`declare ptr @scr_numslot_get_v(ptr, double)`);
          B.line(`${slotOut} = call ptr @scr_numslot_get_v(ptr ${raw}, double ${hv})`);
        }
        // BORROWED: every toDyn walker retains or copies, and the instance
        // stays owned by the box the caller is holding.
        const out = slotOut !== null ? slotOut : row.type.kind === "func"
          ? (() => {
              const box = canBoxFuncIntoDyn(row.type, (id: string) => host.recordsById.get(id), (id: string) => host.unionsById.get(id))
                ? this.dynFuncBoxHelper(row.type)
                : this.strandedDynFuncBoxHelper(row.type, row.name);
              const r = B.tmp();
              B.line(`${r} = call ptr @${box}(ptr ${v}, ptr null, ptr null)`);
              return r;
            })()
          : (() => {
              const r = B.tmp();
              B.line(`${r} = call ptr @${this.toDynHelper(row.type)}(${this.valTy(row.type)} ${v})`);
              if (!arrayTypeHasLiveView(row.type) && row.type.kind !== "record") return r;
              // The array or record field is the SAME object the instance holds:
              // the copy records it as its origin (the C twin is fieldDynC).
              const { retain, release } = vAdapters(host, row.type);
              return this.originMarkCall(B, row.type, r, v, retain, release);
            })();
        B.terminate(`ret ptr ${out}`);
        this.defs.push(
          `define internal ptr @${sym}(ptr %o) ${FN_ATTRS} { ; member get ${className}.${row.name}`,
          B.render(),
          `}`,
          ``,
        );
        // Prototype data under the field's name: the row's VALUE function is what an unset field reads (inherited lookup).
        let dataRef = "null";
        if (row.data !== undefined) {
          const dsym = `sc_dclv_${this.classMemberFns++}`;
          this.defs.push(
            `define internal ptr @${dsym}() ${FN_ATTRS} { ; member inherited value ${className}.${row.name}`,
            `  %r = call ptr @${mangleFunction(row.data.name)}()`,
            `  ret ptr %r`,
            `}`,
            ``,
          );
          dataRef = `@${dsym}`;
        }
        entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr @${sym}, ptr null, i8 ${row.hidden === true ? 0 : row.absentWhenUndefined ? 2 : row.type.kind === "dyn" ? 4 : 1}, i8 ${row.ordk}, i16 0, ptr ${dataRef} }`);
        continue;
      }

      const fn = row.fn;
      // A STATIC row has no receiver (the class value's table passes a null
      // `o` and the function takes only the checked arguments).
      const isStatic = row.isStatic === true;
      const recvT = isStatic ? null : (fn.params[0]!.type as IrType & { kind: "object" });
      // An async method is entered through its spawn wrapper (the C twin's rule): it answers the promise the body settles.
      const callee = `@${fn.async === true ? mangleAsyncSpawn(fn.name) : mangleFunction(fn.name)}`;
      const ret: IrType = fn.async === true ? { kind: "promise", inner: fn.returnType } : fn.returnType;
      const retTy = ret.kind === "void" ? "void" : this.valTy(ret);
      const B = new BlockBuilder();
      // The receiver is RETAINED into the call: a compiled method consumes
      // its `this` parameter exactly as a constructor does, and the box
      // still holds its own reference afterwards.
      // No `declare` for the RC pair: they are DEFINED in this same
      // module (emitClassShapes), and a declare beside a define is
      // "invalid redefinition" from llc rather than a link-time nicety.
      if (host.callReuse) host.emitCallReuseMark(B);
      const recv = B.tmp();
      if (recvT !== null) B.line(`${recv} = call ptr @${this.eeRecvRc(recvT.className, "retain")}(ptr %o)`);

      if (row.kind === "accessor") {
        const callArgs = recvT === null ? "" : `ptr ${recv}`;
        if (ret.kind === "void") {
          // A getter with no value is not a getter; dynMemberRows keeps
          // the shape reachable only through a declared accessor, so this
          // is a compiler bug rather than a program's.
          throw new Error(`llvm emitter bug: void accessor ${className}.${row.name}`);
        }
        const r = B.tmp();
        B.line(`${r} = call ${retTy} ${callee}(${callArgs})`);
        this.pendingBail(B, "dclm", () => {}, "ptr null");
        const out = ret.kind === "dyn" ? r : this.toDynExpr(B, ret, r);
        if (ret.kind !== "dyn" && isRefCounted(ret)) {
          B.line(`call void ${releaseSym(host, ret)}(ptr ${r})`);
        }
        B.terminate(`ret ptr ${out}`);
        this.defs.push(
          `define internal ptr @${sym}(ptr %o) ${FN_ATTRS} { ; member get ${className}.${row.name} (accessor)`,
          B.render(),
          `}`,
          ``,
        );
        entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr @${sym}, ptr null, i8 ${row.enumerable === true ? 1 : 0}, i8 0, i16 ${row.accl ?? 0}, ptr null }`);
        continue;
      }

      // Per-argument conversion, the dyn call thunk's body exactly: a
      // MISSING argument IS the undefined dyn value (JS arity), and the
      // parameter's own check decides whether that flies.
      const rest = fn.params.slice(isStatic ? 0 : 1);
      const argNames: string[] = [];
      const undoAll = (upto: number): void => {
        if (recvT !== null) B.line(`call void @${this.eeRecvRc(recvT.className, "release")}(ptr ${recv})`);
        rest.slice(0, upto).forEach((q, j) => {
          if (isRefCounted(q.type)) B.line(`call void ${releaseSym(host, q.type)}(ptr ${argNames[j]})`);
        });
      };
      rest.forEach((p, i) => {
        if (rest.length === 1 && p.name === "%arguments" && p.type.kind === "dyn") {
          // A method that reads `arguments` takes the whole argument list as one dyn array (the C twin's row).
          host.declare(`declare ptr @scr_dyn_pack_args(ptr, i64)`);
          const packed = B.tmp();
          B.line(`${packed} = call ptr @scr_dyn_pack_args(ptr %args, i64 %argc)`);
          argNames.push(packed);
          return;
        }
        if (fn.restParam === true && i === rest.length - 1) {
          // A declared REST parameter: every argument from its position on, packed into the one array it binds (the C twin's row).
          host.declare(`declare ptr @scr_dyn_pack_args(ptr, i64)`);
          const more = B.tmp();
          const from = B.tmp();
          const n = B.tmp();
          const base = B.tmp();
          const packedRest = B.tmp();
          B.line(`${more} = icmp ugt i64 %argc, ${i}`);
          B.line(`${from} = select i1 ${more}, i64 ${i}, i64 0`);
          B.line(`${n} = sub i64 %argc, ${i}`);
          const cnt = B.tmp();
          B.line(`${cnt} = select i1 ${more}, i64 ${n}, i64 0`);
          B.line(`${base} = getelementptr inbounds ptr, ptr %args, i64 ${from}`);
          B.line(`${packedRest} = call ptr @scr_dyn_pack_args(ptr ${base}, i64 ${cnt})`);
          if (p.type.kind === "dyn") {
            argNames.push(packedRest);
            return;
          }
          const rpathSlot = B.slot();
          B.entryAllocas.push(`${rpathSlot} = alloca %ScrDynPath`);
          const rp0 = B.tmp();
          const rp1 = B.tmp();
          const rp2 = B.tmp();
          B.line(`${rp0} = getelementptr inbounds %ScrDynPath, ptr ${rpathSlot}, i64 0, i32 0`);
          B.line(`store ptr null, ptr ${rp0}`);
          B.line(`${rp1} = getelementptr inbounds %ScrDynPath, ptr ${rpathSlot}, i64 0, i32 1`);
          B.line(`store ptr null, ptr ${rp1}`);
          B.line(`${rp2} = getelementptr inbounds %ScrDynPath, ptr ${rpathSlot}, i64 0, i32 2`);
          B.line(`store i64 ${i}, ptr ${rp2}`);
          const ra = B.tmp();
          B.line(`${ra} = call ${this.valTy(p.type)} @${this.dynCheckHelper(p.type)}(ptr ${packedRest}, ptr ${rpathSlot})`);
          host.declare(`declare void @scr_dyn_release(ptr)`);
          B.line(`call void @scr_dyn_release(ptr ${packedRest})`);
          this.pendingBail(B, "dclm", () => undoAll(i), "ptr null");
          argNames.push(ra);
          return;
        }
        const adSlot = B.slot();
        B.entryAllocas.push(`${adSlot} = alloca ptr`);
        const has = B.tmp();
        B.line(`${has} = icmp ult i64 ${i}, %argc`);
        const lHas = B.newLabel("dclm.h");
        const lMiss = B.newLabel("dclm.m");
        const lj = B.newLabel("dclm.j");
        B.condBr(has, lHas, lMiss);
        B.startBlock(lHas);
        const ap = B.tmp();
        const av = B.tmp();
        B.line(`${ap} = getelementptr inbounds ptr, ptr %args, i64 ${i}`);
        B.line(`${av} = load ptr, ptr ${ap}`);
        B.line(`store ptr ${av}, ptr ${adSlot}`);
        B.br(lj);
        B.startBlock(lMiss);
        const u = this.undef(B);
        B.line(`store ptr ${u}, ptr ${adSlot}`);
        B.br(lj);
        B.startBlock(lj);
        const ad = B.tmp();
        B.line(`${ad} = load ptr, ptr ${adSlot}`);
        if (p.type.kind === "dyn") {
          argNames.push(this.retainDyn(B, ad));
          return;
        }
        const pathSlot = B.slot();
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const pp = B.tmp();
        const kp = B.tmp();
        const ip = B.tmp();
        B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
        B.line(`store ptr null, ptr ${pp}`);
        B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
        B.line(`store ptr null, ptr ${kp}`);
        B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
        B.line(`store i64 ${i}, ptr ${ip}`);
        const a = B.tmp();
        B.line(`${a} = call ${this.valTy(p.type)} @${this.dynCheckHelper(p.type)}(ptr ${ad}, ptr ${pathSlot})`);
        this.pendingBail(B, "dclm", () => undoAll(i), "ptr null");
        argNames.push(a);
      });

      const callArgs = [...(recvT === null ? [] : [`ptr ${recv}`]), ...rest.map((p, i) => `${this.valTy(p.type)} ${argNames[i]}`)].join(", ");
      if (ret.kind === "void") {
        B.line(`call void ${callee}(${callArgs})`);
        this.pendingBail(B, "dclmr", () => {}, "ptr null");
        const u = this.undef(B);
        const r = this.retainDyn(B, u);
        B.terminate(`ret ptr ${r}`);
      } else if (ret.kind === "dyn") {
        const r = B.tmp();
        B.line(`${r} = call ptr ${callee}(${callArgs})`);
        this.pendingBail(B, "dclmr", () => {}, "ptr null");
        B.terminate(`ret ptr ${r}`);
      } else {
        const r = B.tmp();
        B.line(`${r} = call ${retTy} ${callee}(${callArgs})`);
        this.pendingBail(B, "dclmr", () => {}, "ptr null");
        const out = this.toDynExpr(B, ret, r);
        if (isRefCounted(ret)) B.line(`call void ${releaseSym(host, ret)}(ptr ${r})`);
        B.terminate(`ret ptr ${out}`);
      }
      this.defs.push(
        `define internal ptr @${sym}(ptr %o, ptr %args, i64 %argc, ptr %what) ${FN_ATTRS} { ; member call ${className}.${row.name}`,
        B.render(),
        `}`,
        ``,
      );
      // The method's VALUE (`o.m` read through the dyn side): a box over the interned
      // unbound thunk the static `x.m` read names (lower-exprs unboundMethodThunk), the
      // C emitter's twin (emit-walkers dynClassMembers), so identity holds across the boundary.
      let valueRef = "null";
      const thunkName = !isStatic && fn.name.startsWith("%") ? `%unbound.${fn.name.slice(1)}%direct` : null;
      if (thunkName !== null && host.fnByName.has(thunkName)) {
        const tfn = host.fnByName.get(thunkName)!;
        host.noteFnValue(thunkName);
        const box = this.dynFuncBoxHelper({ kind: "func", params: tfn.params.map((q) => q.type), ret: tfn.returnType });
        const vsym = `sc_dclv_${this.classMemberFns++}`;
        this.defs.push(
          `define internal ptr @${vsym}() ${FN_ATTRS} { ; member value ${className}.${row.name}`,
          `  %r = call ptr @${box}(ptr @${mangleFnClosure(thunkName)}, ptr ${nameLit}, ptr null)`,
          `  ret ptr %r`,
          `}`,
          ``,
        );
        valueRef = `@${vsym}`;
      }
      entries.push(`  { ptr ${nameLit}, i64 ${nameLen}, ptr null, ptr @${sym}, i8 0, i8 0, i16 ${row.accl ?? 0}, ptr ${valueRef} }`);
    }

    const sym = `sc_dclt_${this.classMemberTbls++}`;
    this.defs.push(
      `@${sym} = internal constant [${entries.length} x %ScrDynClassMember] [`,
      entries.map((e) => `  %ScrDynClassMember ${e.trim()}`).join(",\n"),
      `] ; members of ${className}`,
      ``,
    );
    return { sym, count: entries.length };
  }

  /** The box builder dynFrom emits for one closure signature. */
  /** The box builder for a CARRIED function field whose signature has no dyn
   * call thunk — the LLVM twin of emit-walkers' stranded box. The field is
   * still boxed, so the object keeps the key and `"m" in v` answers what Node
   * answers; only CALLING it through the dyn side throws. Record fields only:
   * a bare function or a union arm keeps the compile-time fence. */
  strandedDynFuncBoxHelper(t: IrType & { kind: "func" }, field: string): string {
    const key = typeKey(t);
    // Interned per (SIGNATURE, FIELD NAME) — the C twin's rule and its
    // reason (emit-walkers.ts): the field name is the only attribution this
    // site has, and it is worthless if two fields share one message.
    const ikey = `${key}\u0000${field}`; // the C twin's separator, exactly
    const existing = this.strandedDynFuncBoxes.get(ikey);
    if (existing) return existing;
    const name = this.namer.name("sc_dfs", ikey, this.strandedDynFuncBoxes.size);
    this.strandedDynFuncBoxes.set(ikey, name);
    const host = this.host;
    const thunk = `${name}_thunk`;
    // The message and its SC2009 code are the C twin's, built by the ONE
    // shared reason function so the two lanes cannot drift (emit-walkers.ts
    // has the note on why it carries a code and no bracket).
    const msg =
      `a '${key}' function carried into 'unknown' in field '${field}' cannot be called through it: ` +
      strandedFuncReason(t, (id: string) => this.host.recordsById.get(id), (id: string) => this.host.unionsById.get(id));
    const msgLit = host.cstr(msg);
    host.declare(`declare void @scr_throw_error_msg_code(i32, ptr, i64, ptr)`);
    host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
    host.declare(`declare ptr @scr_dyn_new_func_src(ptr, ptr, i32, ptr, ptr, ptr)`);
    this.defs.push(
      `define internal ptr @${thunk}(ptr %c, ptr %args, i64 %argc) ${FN_ATTRS} { ; stranded dyn call thunk for ${key}`,
      `entry:`,
      `  call void @scr_throw_error_msg_code(i32 1, ptr ${msgLit}, i64 ${Buffer.byteLength(msg, "utf8")}, ptr ${host.cstr("SC2009")})`,
      `  ret ptr null`,
      `}`,
      ``,
    );
    const sigLit = host.cstr(key);
    this.defs.push(
      `define internal ptr @${name}(ptr %v, ptr %fname, ptr %fsrc) ${FN_ATTRS} { ; box ${key} into dyn (uncallable)`,
      `entry:`,
      `  %c = call ptr @scr_closure_retain_v(ptr %v)`,
      `  %r = call ptr @scr_dyn_new_func_src(ptr %c, ptr @${thunk}, i32 ${t.params.length}, ptr ${sigLit}, ptr %fname, ptr %fsrc)`,
      `  ret ptr %r`,
      `}`,
      ``,
    );
    return name;
  }

  /** The retain / release symbol a member-row wrapper uses for its receiver class: the runtime emitter class has no
   * emitted adapters of its own (the runtime's _v pair stands in). */
  eeRecvRc(className: string, which: "retain" | "release"): string {
    if (className === RUNTIME_EMITTER_CLASS) {
      this.host.declare(which === "retain" ? `declare ptr @scr_emitter_retain_v(ptr)` : `declare void @scr_emitter_release_v(ptr)`);
      return which === "retain" ? "scr_emitter_retain_v" : "scr_emitter_release_v";
    }
    return which === "retain" ? mangleClassRetain(className) : mangleClassRelease(className);
  }

  dynFuncBoxHelper(t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = this.dynFuncBoxes.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_dfb", key, this.dynFuncBoxes.size);
    this.dynFuncBoxes.set(key, name);
    const host = this.host;
    const thunk = this.dynFuncThunkHelper(t);
    host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
    host.declare(`declare ptr @scr_dyn_new_func_src(ptr, ptr, i32, ptr, ptr, ptr)`);
    const sigLit = host.cstr(key);
    // The program's `String` / `Number` / `Boolean` taken as a value boxes as the runtime's one builtin function box (ir/nodes.ts primitiveCtorBoxOf).
    const prim = primitiveCtorBoxOf(t, host.fnByName);
    if (prim.length > 0) host.declare(`declare ptr @scr_dyn_builtin_ctor_value(double)`);
    for (const p of prim) host.noteFnValue(p.fnName);
    this.defs.push(
      `define internal ptr @${name}(ptr %v, ptr %fname, ptr %fsrc) ${FN_ATTRS} { ; box ${key} into dyn`,
      `entry:`,
      ...prim.flatMap((p, i) => [
        `  %isb${i} = icmp eq ptr %v, @${mangleFnClosure(p.fnName)}`,
        `  br i1 %isb${i}, label %bi${i}, label %go${i}`,
        `bi${i}:`,
        `  %bb${i} = call ptr @scr_dyn_builtin_ctor_value(double ${f64Lit(p.which)})`,
        `  ret ptr %bb${i}`,
        `go${i}:`,
      ]),
      `  %c = call ptr @scr_closure_retain_v(ptr %v)`,
      `  %r = call ptr @scr_dyn_new_func_src(ptr %c, ptr @${thunk}, i32 ${t.params.length}, ptr ${sigLit}, ptr %fname, ptr %fsrc)`,
      `  ret ptr %r`,
      `}`,
      ``,
    );
    return name;
  }

  /** The adapter closure body for one TARGET signature: caps[0] is an
   * untraced obj-box owning the dyn function value. */
  dynFuncAdapterHelper(t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = this.dynFuncAdapters.get(key);
    if (existing) return existing;
    const name = this.namer.name("sc_dfa", key, this.dynFuncAdapters.size);
    this.dynFuncAdapters.set(key, name);
    const host = this.host;
    host.noteAdapterEntry(name);
    const B = new BlockBuilder();
    host.declare(`declare ptr @scr_box_get_ref(ptr)`);
    host.declare(`declare ptr @scr_box_get_thunk_fn(ptr)`);
    host.declare(`declare void @scr_closure_release(ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    const retTy = t.ret.kind === "void" ? "void" : this.valTy(t.ret);
    const dummy =
      t.ret.kind === "void" ? "void" : retTy === "double" ? `double ${f64Lit(0)}` : retTy === "i1" ? "i1 false" : "ptr null";
    // caps[0] is the adapted function's CLOSURE (a FUNC box — traced),
    // caps[1] its thunk. See dynCheckHelper's func arm.
    const capp = B.tmp();
    const box = B.tmp();
    B.line(`${capp} = getelementptr inbounds %ScrClosure, ptr %sc_env, i64 1 ; caps[0]`);
    B.line(`${box} = load ptr, ptr ${capp}`);
    const fnv = B.tmp();
    B.line(`${fnv} = call ptr @scr_box_get_ref(ptr ${box}) ; +1`);
    const capp1 = B.tmp();
    const tbox = B.tmp();
    const thunk = B.tmp();
    B.line(`${capp1} = getelementptr inbounds ptr, ptr ${capp}, i64 1 ; caps[1]`);
    B.line(`${tbox} = load ptr, ptr ${capp1}`);
    B.line(`${thunk} = call ptr @scr_box_get_thunk_fn(ptr ${tbox})`);
    // A REST target whose pack IS the whole argument list: the pack's own
    // items are the positional vector the boxed thunk wants, so the
    // SPREAD is one call and no allocation (scr_dyn_thunk_apply, and the
    // C lane's dynFuncAdapterHelper carries the same note). The adapter
    // still owns and releases the pack.
    if (dynRestApplyable(t)) {
      host.declare(`declare ptr @scr_dyn_thunk_apply(ptr, ptr, ptr)`);
      const ar = B.tmp();
      B.line(`${ar} = call ptr @scr_dyn_thunk_apply(ptr ${fnv}, ptr ${thunk}, ptr %a0)`);
      B.line(`call void @scr_closure_release(ptr ${fnv})`);
      B.line(`call void @scr_dyn_release(ptr %a0)`);
      this.pendingBail(B, "dfa", () => {}, dummy === "void" ? "void" : dummy);
      if (t.ret.kind === "void") {
        B.line(`call void @scr_dyn_release(ptr ${ar})`);
        B.terminate(`ret void`);
      } else if (t.ret.kind === "dyn") {
        B.terminate(`ret ptr ${ar}`);
      } else {
        const aout = B.tmp();
        B.line(`${aout} = call ${this.valTy(t.ret)} @${this.dynCheckHelper(t.ret)}(ptr ${ar}, ptr null)`);
        B.line(`call void @scr_dyn_release(ptr ${ar})`);
        B.terminate(`ret ${this.valTy(t.ret)} ${aout}`);
      }
      this.defs.push(
        `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(ptr %sc_env, ptr %a0) ${FN_ATTRS} { ; dyn fn adapter to ${key}`,
        B.render(),
        `}`,
        ``,
      );
      return name;
    }
    // The adapter OWNS its params (closure ABI); each converts to a dyn
    // argument (borrowed by the conversion) and releases.
    let argsPtr = "null";
    const argVals: string[] = [];
    if (t.params.length > 0) {
      const arr = B.slot();
      B.entryAllocas.push(`${arr} = alloca [${t.params.length} x ptr]`);
      t.params.forEach((p, i) => {
        const v = this.toDynExpr(B, p, `%a${i}`);
        argVals.push(v);
        const slotp = B.tmp();
        B.line(`${slotp} = getelementptr inbounds [${t.params.length} x ptr], ptr ${arr}, i64 0, i64 ${i}`);
        B.line(`store ptr ${v}, ptr ${slotp}`);
        if (isRefCounted(p)) B.line(`call void ${releaseSym(host, p)}(ptr %a${i})`);
      });
      argsPtr = arr;
    }
    // The kind WAS FUNC by construction, which is why the dyn value is
    // not kept: scr_dyn_call's only remaining work on a FUNC dyn was this
    // thunk call, and its "not a function" arm was unreachable from here.
    const r = B.tmp();
    B.line(`${r} = call ptr ${thunk}(ptr ${fnv}, ptr ${argsPtr}, i64 ${t.params.length})`);
    B.line(`call void @scr_closure_release(ptr ${fnv})`);
    for (const v of argVals) B.line(`call void @scr_dyn_release(ptr ${v})`);
    this.pendingBail(B, "dfa", () => {}, dummy === "void" ? "void" : dummy);
    if (t.ret.kind === "void") {
      B.line(`call void @scr_dyn_release(ptr ${r})`);
      B.terminate(`ret void`);
    } else if (t.ret.kind === "dyn") {
      B.terminate(`ret ptr ${r}`);
    } else {
      // Validate the dyn result into the target's return type — a lying
      // wrapper throws the catchable TypeError here (path "$").
      const out = B.tmp();
      B.line(`${out} = call ${this.valTy(t.ret)} @${this.dynCheckHelper(t.ret)}(ptr ${r}, ptr null)`);
      B.line(`call void @scr_dyn_release(ptr ${r})`);
      B.terminate(`ret ${this.valTy(t.ret)} ${out}`);
    }
    const params = ["ptr %sc_env", ...t.params.map((p, i) => `${this.valTy(p)} %a${i}`)].join(", ");
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(${params}) ${FN_ATTRS} { ; dyn fn adapter to ${key}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }
}
