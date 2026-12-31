import { appendFileSync } from "node:fs";
import * as ts from "./ts7/adapter.js";
import { evalStaticClassName } from "./eval-class-syntax.js";
import type { IrBuiltinRendering, IrRecordShape, IrType, IrUnionDef } from "../ir/nodes.js";
import { BYTES_ELEM_NAMES, ABORTCONTROLLER_T, ABORTSIGNAL_T, EVENT_T, BIGINT, HEADERS_T, REQUEST_T, REQUESTINIT_T, RESPONSE_T, WEBREADER_T, WEBSTREAM_T, arrayOf, BOOL, bytesOf, canConvertToDyn, CHILD_T, DYN, F64, funcOf, isRefCounted, isSupportedIndexValue, isSupportedMapKey, isSupportedMapValue, isSupportedSetElem, isSupportedWeakKey, isSupportedWeakValue, isIntegerKeyName, isUnitType, JSVAL, mapOf, weakMapOf, weakRideMapOf, NULL_T, PROCSTREAM_T, RUNTIME_EMITTER_CLASS, RUNTIME_ERROR_CLASSES, RUNTIME_STREAM_CLASSES, setOf, STRING, SYMBOL_T, typeEquals, typeKey, UNDEFINED_T, VOID } from "../ir/nodes.js";

import { isJsSourceFile } from "./program.js";
import { JSDOC_PARAM_PLANS, JSDOC_WIDENED_RETURNS } from "./jsdoc-param-plan.js";
import { dynBuiltinFnType, dynBuiltinSigOfType } from "./dyn-builtin-sigs.js";
import { isCompilerAmbientFile, isSqliteTypesPath, workspacePackageOfPath } from "./shared.js";
import { isProvenanceSourceFile } from "./provenance-registry.js";
import { bytesRefinementProven, type StdlibBufferTypes } from "./buffer-refinement.js";
import { ambientCodecName } from "./codec-shadow.js";
import { accessorSlotProp, armDiscrimLits, armLitsConflict, builtinRenderingKey, internalFieldNamesOf, mergeArmLitSets, wsGlobalPlan } from "../ir/nodes.js";
// typeKey moved to ir/nodes.ts (the backend needs it too, for per-type
// helper interning); re-exported here so frontend call sites keep their
// import path.
export { typeKey };

/** The island-backed ambient TYPE names of the fetch slice: standard-
 * library interfaces whose VALUES live in the embedded engine (the
 * engine's fetch mints the Response; AbortSignal.timeout mints the
 * signal), so under --dynamic they map to island handles (jsval) exactly
 * like npm-declared types. Checked with declaration provenance in mapType;
 * consumed by the lowerer's badType for the static-build wording.
 *
 * It is a --dynamic list ONLY now. Every name on it has a static
 * representation of its own in a static build — AbortSignal first,
 * Response and Headers with the static fetch, RequestInit with the init
 * VALUE — so the arms above this one in mapType claim all four before the
 * jsval-or-nothing row at the bottom is reached, and badType's
 * island-ambient wording is unreachable for them there. The list stays
 * because the DYNAMIC lane still needs exactly these four to become
 * jsval. */
export const ISLAND_AMBIENT_TYPES = ["Response", "RequestInit", "AbortSignal", "Headers"] as const;

/** The shapes a double assertion RESHAPES INTO, named by a pass-stable
 * structural key (see overflowShapeKey). A shape in this set is interned
 * WITH a `dyn` overflow portion, so the members the asserted type does not
 * name ride along instead of being dropped — which is what Node does,
 * and what `JSON.stringify` / `Object.keys` then agree with.
 *
 * WHY A SET AND NOT A MUTATION. `indexValue` is part of a shape's interned
 * IDENTITY, so it cannot be added to a shape that already exists: every
 * `recordLit`, every interned key-walk helper and every width helper built
 * before the mutation would describe a struct the emitter no longer emits.
 * The set is populated by the DISCOVERY pass (which lowers under the same
 * rules as emit and therefore sees every reachable cast) and consulted by
 * the EMIT pass's registry, so the grant is in place before emit interns
 * anything. lowerToIr clears it per compilation.
 *
 * The key is field NAMES plus each field's IR type KIND — never a shape
 * id, because ids are per-registry and the two passes mint their own. Two
 * genuinely different types with the same names and the same top-level
 * kinds share a key and are granted together; the cost of that is one
 * pointer per value, never an answer. */
export const overflowShapeKeys = new Set<string>();
/** Object spreads seen as (source shape key, literal shape key): a granted source grants the literal it is spread into, so
 * no runtime key is lost on the way (closed over before the emit pass, lowerer.ts). Keyed by the pair. */
export const overflowSpreadEdges = new Map<string, { from: string; to: string }>();

/** THE VIEW GRANT (value model, 2026-11-03). A record shape named by `viewShapeKeys` carries one
 * extra hidden member (IrRecordShape.view, a dyn): the OBJECT the record is a view of. A checked cast from a
 * dynamic value (a plain object, a class instance) to such a shape stores that object there, and
 * every read and write of a declared member goes through it (viewRewrite, lowering): the record is
 * the object seen through a type, not a copy of it. A record built by a literal leaves the slot
 * empty and is the plain struct it always was.
 *
 * The same discovery-to-emit hand-off as overflowShapeKeys, for the same reason (the member is part
 * of the shape's interned identity, so it cannot be added after the fact): the DISCOVERY pass fills
 * the set from every checked cast it lowers, the EMIT pass's registry consults it while interning.
 * lowerToIr clears it per compilation. */
export const viewShapeKeys = new Set<string>();

/** Shape keys the grant must NOT apply to, even though some cast asked for
 * it. DENY WINS, and it is order-independent on purpose: the same shape key
 * can be reached by two casts, one of which moves a member the overflow
 * cannot carry in the right ORDER.
 *
 * The one rule so far, and it is a wrong answer if it is missing.
 * JavaScript lists ARRAY-INDEX-like own keys FIRST, ahead of every string
 * key, across the whole object. The overflow representation walks the
 * declared fields and then the overflow map, so an integer-like key in the
 * overflow would come out LAST:
 *
 *     interface Small { a: string }
 *     interface Big { a: string; "0": string }
 *     const small = { a: "x", "0": "z" } as Big as unknown as Small;
 *     Object.keys(small)   node 0,a      granted (wrong) a,0
 *
 * objectIterOverIndexShape already fences a DECLARED integer-like name for
 * exactly this reason; a runtime overflow key it cannot see. What it CAN
 * see is the cast's dropped-member list, so the grant declines there and
 * the cast keeps the old behaviour (the members drop, and SC6001 says so
 * in the old words). */
export const overflowShapeKeysDenied = new Set<string>();

/** Every shape key the grant was CONSULTED about, whatever it answered.
 *
 * The third state, and the one a cache cannot do without. The grant answers
 * GRANTED, DENIED, or neither, and a lowering fragment that recorded only the
 * first two would replay happily into a build where a key that was previously
 * NEITHER has since become denied -- and the shape would carry an overflow
 * the program must not have.
 *
 * It is the same rule input-tracker.ts applies to failed probes: a cache that
 * records only what it FOUND is wrong, because the absence of an answer is
 * part of the answer. Recording only the positives is exactly how a stale
 * fragment looks correct.
 *
 * Cleared per compilation beside the other two (lowerToIr). */
export const overflowShapeKeysAsked = new Set<string>();

/** JS's array-index key test — the same one objectIterOverIndexShape
 * applies to declared field names. */
/** True when a function-like's body reads `this` (nested arrow functions
 * count, a nested `function`/class/method rebinds it and does not). */
function functionBodyReadsThis(fn: ts.Node): boolean {
  if (!ts.isFunctionLike(fn)) return false;
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (body === undefined) return false;
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      found = true;
      return;
    }
    if (
      ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) ||
      ts.isClassDeclaration(n) || ts.isClassExpression(n)
    ) {
      return;
    }
    n.forEachChild(walk);
  };
  walk(body);
  return found;
}

export function isArrayIndexKey(name: string): boolean {
  return /^(0|[1-9][0-9]{0,9})$/.test(name) && Number(name) <= 4294967294;
}

/** The pass-stable structural key of a field list (see overflowShapeKeys). */
export function overflowShapeKey(fields: readonly { name: string; type: IrType }[]): string {
  return fields
    .map((f) => `${f.name}:${f.type.kind}`)
    .sort()
    .join(",");
}

/** The key a shape is named by in viewShapeKeys: its member names and kinds, and for a PURE index-signature shape
 * (no declared member) the value type too, since the empty field list alone would name every such shape (the KIND only: shape ids differ between the passes). */
export function viewShapeKey(fields: readonly { name: string; type: IrType }[], indexValue?: IrType): string {
  const k = overflowShapeKey(fields);
  return fields.length === 0 && indexValue !== undefined ? `[${indexValue.kind}]` : k;
}

/** A registry id's index in its own array (`r17` -> 17). Exact, and it
 * stays exact, because neither registry ever truncates: an id at or above a
 * speculative attempt's mark was minted BY that attempt. */
function idIndex(id: string): number {
  return Number(id.slice(1));
}

/* MINT ORDER — which PHASE of lowering minted each positional id.
 *
 * The question it answers is whether a per-module lowering cache can replay
 * the numbering a from-scratch build produces, or whether it has to re-mint
 * into a canonical order and accept that every program's emitted TU is
 * renamed relative to today.
 *
 * The emit pass walks file parts in moduleOrder, so ids minted while a
 * file's bodies lower ought to form a CONTIGUOUS run per module and replay
 * exactly. The phases after the file loop -- the monomorphization fixpoint,
 * class expressions, lifted functions -- drain queues that interleave across
 * modules, and ids minted there cannot be attributed to one module at all.
 * The size of that tail is the whole answer.
 *
 * SCRIPTC_MINT_ORDER=<path> appends one line per lowerToIr. Off by default,
 * nothing reads it back, and a flush cannot fail a build -- the stance the
 * lowering profile already sets. Note for anyone measuring with a cache
 * directory set: this is a SCRIPTC_* variable, so it is inside the early
 * cache key (early-cache.ts CACHE_ONLY_ENV is a blanket with four
 * exemptions), and an instrumented build therefore cannot be served by an
 * uninstrumented entry.
 */
let mintPhase = "?";
const mintLog: { id: string; phase: string; key: string }[] = [];

/* THE FRAGMENT'S PHASE INVARIANT, asserted rather than documented.
 *
 * A per-module lowering fragment can replay today's positional-id numbering
 * only because the emit pass mints in a shape a fragment can reproduce:
 *
 *   1. COLLECTION first, as ONE whole-program phase. Its ids belong to NO
 *      MODULE. They are REPRODUCED on every build -- collection runs
 *      whether or not anything was cached -- and must never be replayed out
 *      of a fragment. A fragment that owned them would be wrong the first
 *      time somebody added a module, and wrong SILENTLY.
 *   2. Then the file loops, in moduleOrder, each (loop, file) phase entered
 *      exactly ONCE, so its mints form one unbroken run.
 *   3. Then the tail, as a pure SUFFIX.
 *
 * Measured on zapo-rest/app182: 3,210 collection ids, 2,283 across 198
 * files in 201 contiguous (loop, file) runs, and a 105-id tail beginning at
 * index 5,493 of 5,598. That is not a property of that program -- the emit
 * pass is `for (const fp of parts)` twice over moduleOrder -- but it is a
 * property a future change can break, and breaking it DOES NOT FAIL. It
 * renumbers, and a renumbered fragment emits a valid program that is not
 * the program.
 *
 * So it is checked on every build, not only under the measurement flag: one
 * Set lookup per phase change. It throws, because the alternative is
 * shipping the wrong binary quietly.
 */
const STAGE: Record<string, number> = { discovery: 0, collect: 1, main: 2 };
function stageOf(phase: string): number {
  if (phase.startsWith("body:") || phase.startsWith("init:")) return 2;
  if (phase.startsWith("tail:")) return 3;
  return STAGE[phase] ?? 0;
}
let mintStage = 0;
const mintPhasesSeen = new Set<string>();
export function setMintPhase(phase: string): void {
  const stage = stageOf(phase);
  // A pass beginning resets the invariant: lowerToIr runs discovery, emit
  // and (under coverage) remainder, each a fresh registry numbering from r0.
  if (stage <= 1) {
    mintStage = stage;
    mintPhasesSeen.clear();
    mintPhase = phase;
    return;
  }
  if (stage < mintStage) {
    throw new Error(
      `compiler bug: lowering minted ids in phase '${phase}' after reaching stage ${mintStage}. ` +
        `The emit pass must mint collection, then the file loops, then the tail, in that order -- ` +
        `a per-module cache replays the numbering on that assumption (frontend/types.ts)`,
    );
  }
  if (stage === 2 && mintPhasesSeen.has(phase)) {
    throw new Error(
      `compiler bug: lowering re-entered mint phase '${phase}'. Each (loop, file) phase must be ` +
        `entered exactly once so its minted ids form one unbroken run; a split run cannot be ` +
        `replayed from a per-module fragment and would renumber every id after it ` +
        `(frontend/types.ts)`,
    );
  }
  mintStage = stage;
  mintPhasesSeen.add(phase);
  mintPhase = phase;
}
/** Drop what an earlier pass minted.
 *
 * lowerToIr runs TWO full lowerings over two Lowerers, each with its own
 * ShapeRegistry, and each numbering from r0. Concatenating them would make
 * the sequence restart mid-log and every contiguity answer meaningless. The
 * emit pass calls this as it starts, so the log always holds exactly the
 * pass whose ids reach the emitted TU. (With coverage on, the remainder
 * pass runs after emit and would clear it again -- it emits no module, so
 * there is nothing to measure there.) */
export function resetMintLog(): void {
  mintLog.length = 0;
}
/* POSITIVE CONTROL for the phase buckets, kept rather than deleted.
 *
 * The tail measurement reported `tail:lifted 0` and `tail:passes 0`, and a
 * zero that comes out of an instrument is the shape that has already fooled
 * this investigation once (the "3 extra switches" that were the analyser
 * folding two loops onto one file name). A bucket reads zero identically
 * whether nothing minted in that phase or the phase marker was never
 * active there -- and the second reading would make "the cross-module
 * passes are numbering-neutral" a claim about my instrument.
 *
 * SCRIPTC_MINT_CONTROL=1 mints one throwaway shape at each phase whose
 * count is being trusted at zero. If the buckets move to 1, the zeros are
 * measured. If they stay at zero, the marker is not live there and the
 * conclusion drawn from them is void.
 *
 * It perturbs the program it is enabled on, by design -- a control that did
 * not would not be controlling anything. Never set it on a build whose
 * output matters.
 */
let mintControlSeq = 0;
export function mintPhaseControl(shapes: ShapeRegistry): void {
  if (process.env["SCRIPTC_MINT_CONTROL"] !== "1") return;
  // A field name unique per call, so the structural key is always fresh and
  // the intern always MINTS rather than answering from byKey.
  shapes.intern([{ name: `%mintcontrol.${mintControlSeq++}`, type: F64 }]);
}

export function noteMint(id: string, key: string): void {
  if (process.env["SCRIPTC_MINT_ORDER"] === undefined) return;
  // The STRUCTURAL key, not just the number: comparing two builds' tails by
  // id says only that they renumbered, while comparing them by what was
  // minted says whether the drain ORDER moved.
  mintLog.push({ id, phase: mintPhase, key });
}
/** The emit pass's mint log, for the fragment producer.
 *
 * Returned as a copy: the log is cleared per pass, and a consumer holding the
 * live array would see it emptied under itself by the next lowering in the
 * same process. */
export function mintLogSnapshot(): { id: string; phase: string; key: string }[] {
  return mintLog.map((m) => ({ ...m }));
}

/** True when the mint log is being kept at all.
 *
 * noteMint is gated on SCRIPTC_MINT_ORDER, so without it the log is EMPTY
 * rather than partial — and an empty log would make the fragment census
 * report every module as having minted nothing, which is a measured-looking
 * zero from an instrument that was never on. The producer asks this and
 * refuses to report rather than reporting zeros. */
export function mintLogActive(): boolean {
  const v = process.env["SCRIPTC_MINT_ORDER"];
  return v !== undefined && v !== "";
}

export function flushMintOrder(program: string): void {
  const path = process.env["SCRIPTC_MINT_ORDER"];
  if (path === undefined || path === "") return;
  try {
    appendFileSync(path, JSON.stringify({ program, mints: mintLog }) + String.fromCharCode(10));
  } catch { /* never fails a build */ }
  mintLog.length = 0;
}

/** The frontend's record-shape interner. Records are monomorphic structural
 * shapes: fields sorted by name form the canonical identity, and two types
 * with the same canonical field list share one shapeId (and later one C
 * struct). Owned by the Lowerer; `mapType` needs it to intern the object
 * types it encounters, which is why it is threaded through as a parameter. */
export class ShapeRegistry {
  private readonly byKey = new Map<string, string>();
  private readonly byId = new Map<string, IrRecordShape>();
  /** Shape ids whose index-signature portion came from the OVERFLOW GRANT
   * (see dialIndexValue / grantedOverflow), not from the program. */
  private readonly granted = new Set<string>();
  /** All interned shapes in first-seen (`r0`, `r1`, ...) order. */
  readonly shapes: IrRecordShape[] = [];
  /** The interface declarations (interfaceKeyOf) whose type interned as each shape id: what the lowering consults to learn WHICH interface a record
   * slot came from when a class instance reaches it. A shape shared by structurally equal interfaces lists them all. */
  readonly interfaceKeys = new Map<string, Set<string>>();
  /** Interface declarations (interfaceKeyOf) that mapped to a class's own object type, by class name: what the lowering consults when a plain record
   * reaches such a slot (the interface then has two kinds of source and maps to the boxed object instead). */
  readonly objectInterfaceKeys = new Map<string, Set<string>>();
  /** ts.Types currently being mapped — a BACK-REFERENCE to one of these is
   * the recursive knot (`interface TreeNode { children: TreeNode[] }`):
   * mapType answers a NAMED RECURSIVE SHAPE (recursiveRef) whose fields
   * fill in when the outer frame completes. */
  readonly inProgress = new Set<ts.Type>();
  /** RECURSIVE shape ids, keyed by CHECKER TYPE identity: one shapeId per
   * declaration site (the checker canonicalizes interface/alias types per
   * declaration, and caches generic instantiations, so the same spelling
   * is the same ts.Type). Cross-declaration structural unification exists
   * only through the byKey registration finalizeRecursive performs — a
   * one-level unfolding that references the same knot (`{ next: T }` where
   * `type T = { next: T }`) folds into the knot's id; two INDEPENDENT
   * structurally identical recursive declarations intern as distinct
   * shapes, so values of one fence at the other's slots with the ordinary
   * shape-mismatch diagnostic (tsc admits the assignment; the exact-shape
   * stance reports it — the documented v1 width/assignability consequence
   * of per-declaration identity). */
  private readonly recIds = new Map<ts.Type, string>();
  /** Placeholder ids minted but not yet finalized: mid-construction, or
   * permanently pending when the outer mapping failed (such shapes are
   * referenced by nothing reachable and prune at module assembly). */
  private readonly pendingRec = new Set<string>();
  /** Placeholder ids POISONED by a failed frame (the record mapping that minted
   * them returned null). id -> the checker type's text, for the named refusal
   * a leaked reference gets at module assembly (never an internal error). */
  private readonly poisonedRec = new Map<string, string>();

  /** THE OVERFLOW GRANT. A record shape named by `overflowShapeKeys` gets
   * a `dyn` overflow portion, so a reshape INTO it (`x as unknown as T`)
   * keeps the members `T` does not name instead of dropping them — the
   * capture and the JSON/keys append already exist for hybrid shapes, and
   * the only thing missing was granting the flag to a shape the program
   * did not declare with an index signature. Applied inside the registry,
   * BEFORE keyOf, so both registration paths agree and the shape's
   * INTERNED IDENTITY is the granted one (see IrRecordShape.indexValue:
   * the flag is part of that identity, which is exactly why the grant has
   * to happen here and not by mutation afterwards).
   *
   * Declines: tuples (positional), EMPTY field lists (a PURE index shape
   * has its own delete/live-presence semantics — granting it here would
   * turn every `{}` into one), and shapes already carrying an index value.
   *
   * SCRIPTC_OVERFLOW_ALL=1 is the MEASUREMENT dial, not a shipping mode:
   * it grants the portion to every ordinary record shape, which is how
   * the price of a universal grant was counted (estado-indexvalue.md). */
  /** The view grant (viewShapeKeys): does this field list intern as a VIEW-capable shape? False for every
   * shape the grant does not name, so no other key moves. A builtin rendering declines (its layout belongs to
   * the library lowering that made it). */
  private viewGranted(fields: { name: string; type: IrType }[], tuple: boolean, builtin?: IrBuiltinRendering, indexValue?: IrType): boolean {
    if (tuple || viewShapeKeys.size === 0 || builtin !== undefined) return false;
    // The empty record is granted too: a dynamic object converted into it has no member to copy, so without the view it is lost.
    if (fields.some((f) => f.name.startsWith("%") || accessorSlotProp(f.name) !== null)) return false;
    return viewShapeKeys.has(viewShapeKey(fields, indexValue));
  }

  private dialIndexValue(fields: { name: string; type: IrType }[], tuple: boolean, indexValue?: IrType): IrType | undefined {
    if (indexValue !== undefined || tuple) return indexValue;
    if (fields.length === 0) return indexValue;
    const key = overflowShapeKey(fields);
    // Recorded BEFORE any answer is returned, so the "asked and answered
    // neither" case is captured too -- the early returns below would
    // otherwise record only the keys that got a positive answer.
    overflowShapeKeysAsked.add(key);
    if (overflowShapeKeysDenied.has(key)) return indexValue;
    if (process.env["SCRIPTC_OVERFLOW_ALL"]) return DYN;
    return overflowShapeKeys.has(key) ? DYN : indexValue;
  }

  /** True when THIS shape's index-signature portion came from the grant
   * rather than from an index signature the program wrote. The two are
   * indistinguishable afterwards — the flag is the flag — and exactly one
   * rule needs to tell them apart: SC6001, which describes what the grant
   * did to a double assertion's members and must not say it about a
   * `Record<string, unknown>` the author declared. */
  grantedOverflow(shapeId: string): boolean {
    return this.granted.has(shapeId);
  }

  /** The interning key of a canonical field list — shared by intern and
   * finalizeRecursive so the two registration paths can never disagree. */
  private keyOf(
    fields: { name: string; type: IrType }[],
    tuple: boolean,
    indexValue?: IrType,
    declaredOrder?: string[],
    builtin?: IrBuiltinRendering,
    keyOrder?: string[],
    view = false,
    genResult = false,
  ): string {
    // The INTERNAL field set (the names declaredOrder omits) is part of
    // the identity — internalFieldNamesOf carries the whole argument. The
    // empty set contributes NOTHING to the key, so every shape that has no
    // internal fields keeps the exact key it had before.
    const internal = internalFieldNamesOf(fields.map((f) => f.name), declaredOrder, tuple);
    // The builtin RENDERING joins the identity for the same reason the
    // internal set did: a user literal structurally equal to fs.Dirent's
    // row shares the field list, and whichever was interned first would
    // otherwise decide, for BOTH, whether util.inspect prints a `Dirent`
    // prefix and a `Symbol(type)` line. An absent rendering spells "" and
    // contributes nothing, so no existing shape's key moves.
    const render = builtinRenderingKey(builtin);
    // An accessor shape's full key order IS identity: the same members with
    // the getter declared first and last are two different objects.
    const ord = keyOrder !== undefined && fields.some((f) => accessorSlotProp(f.name) !== null)
      ? `ord<${keyOrder.join(",")}>!`
      : "";
    return (
      (tuple ? "tuple!" : "") +
      (view ? "view!" : "") +
      (genResult ? "genres!" : "") +
      ord +
      (indexValue ? `idx<${typeKey(indexValue)}>!` : "") +
      (internal.length > 0 ? `int<${[...internal].sort().join(",")}>!` : "") +
      (render ? `bi<${render}>!` : "") +
      JSON.stringify(fields.map((f) => [f.name, typeKey(f.type)]))
    );
  }

  /** The shape id a back-reference to an in-progress type resolves to:
   * reuses the type's persistent recursive id or mints a PLACEHOLDER
   * entry (empty fields) the outer frame finalizes. */
  /** Frames of a proven structural run (all but the outermost), mapped to the outermost frame whose shape they complete as. */
  readonly structFold = new Map<ts.Type, ts.Type>();
  /** The signature (and the horizon verdict) of a type under a family, computed once: levels of a chain share their probes. */
  readonly structSigs = new Map<string, Map<ts.Type, string | null>>();
  /** Proven families per generic symbol: the signature every level has, and the outermost frame whose shape they all are. A type
   * mapped LATER on its own (a value typed as level 4) joins the family by the same exact test instead of starting a new chain.
   * Per registry: the target is a type of THIS registry's shapes. */
  readonly structFamilies = new Map<ts.Symbol, { sig: string; target: ts.Type; family: ts.Symbol[] }[]>();

  recursiveRef(t: ts.Type): string {
    let id = this.recIds.get(t);
    if (id === undefined) {
      id = `r${this.shapes.length}`;
      noteMint(id, "%rec");
      const shape: IrRecordShape = { id, fields: [] };
      this.byId.set(id, shape);
      this.shapes.push(shape);
      this.recIds.set(t, id);
      this.pendingRec.add(id);
      if (process.env["SCRIPTC_REC_TRACE"]) process.stderr.write(`REC mint ${id}
`);
    }
    return id;
  }

  /** Undo actions for mutations a speculative attempt made to state that
   * ALREADY EXISTED when it started (see rollback). Recorded only while an
   * attempt is open, and only for pre-mark ids: anything the attempt minted
   * itself is abandoned wholesale and needs no undo. */
  private readonly undoLog: (() => void)[] = [];
  /** The open attempts' (shapes.length, undoLog.length) at mark time, LIFO. */
  private readonly openMarks: { shapes: number; undo: number }[] = [];
  private recordUndo(id: string, f: () => void): void {
    const open = this.openMarks[this.openMarks.length - 1];
    if (open === undefined || idIndex(id) >= open.shapes) return;
    this.undoLog.push(f);
  }

  /** Opens a SPECULATIVE mapping. Every open mark must be closed exactly
   * once, by `rollback` (the attempt failed) or `commit` (it succeeded) —
   * the call sites pair them in a `finally`. */
  mark(): number {
    this.openMarks.push({ shapes: this.shapes.length, undo: this.undoLog.length });
    return this.shapes.length;
  }

  /** Closes an attempt that SUCCEEDED: everything it did stands. */
  commit(): void {
    this.openMarks.pop();
    if (this.openMarks.length === 0) this.undoLog.length = 0;
  }

  /** AUDIT ONLY (SCRIPTC_SPEC_AUDIT): is a speculative attempt open? */
  speculating(): boolean {
    return this.openMarks.length > 0;
  }

  /** AUDIT ONLY (SCRIPTC_SPEC_AUDIT): the mutable side tables a rollback
   * would have to reach, snapshotted for a before/after diff. */
  auditState(): { granted: string[]; pending: string[]; len: number } {
    return { granted: [...this.granted], pending: [...this.pendingRec], len: this.shapes.length };
  }

  /** RETRACTS a failed speculative attempt.
   *
   * What it must undo is everything a LATER mapping could find: the recIds
   * bindings (the reason this machinery exists — an abandoned placeholder
   * another frame picks up reaches the validator as a shape with no fields),
   * and any verdict the attempt stamped on state that predates it.
   *
   * What it must NOT do is TRUNCATE. Shape ids are positional, so discarding
   * the array hands the very same id to the next unrelated shape — and the
   * ids the attempt minted are not confined to the attempt. mapType's memo
   * is a WeakMap: it cannot be enumerated and therefore cannot be purged, so
   * every answer it cached during the descent still names those ids. On main
   * `fd2d121e` that aliasing was not theoretical and not gated by any dial:
   *
   *     interface Nest { readonly a: string; readonly b: { c: number } }
   *     const f: <A extends Nest, B>(x: A, y: B) => void = (_x, _y) => {};
   *     void f;
   *     const n: Nest = { a: "s", b: { c: 42 } };
   *     console.log(n.b.c);
   *
   * five lines, no dynamic anything, the DEFAULT lane, both backends: the
   * constraint-erasure attempt maps `Nest` (interning `{c:number}` as r0),
   * fails on the unconstrained `B`, truncates — and the next mapping reads
   * the memo's `{c:number} -> r0` for a shape that no longer exists. The
   * compiler died with `Cannot read properties of undefined (reading
   * 'fields')`, a Node stack trace and no diagnostic. With SCRIPTC_NO_MEMO=1
   * the same program reports the honest SC1090 refusal, which is what pins
   * the memo as the carrier.
   *
   * So the minted shapes STAY, keeping their ids and their (correct — the
   * speculative ctx decides only whether a refusal is written, never what an
   * answer is) contents. Nothing references them once the bindings are gone,
   * and moduleArtifacts is a reachability walk, so they cost nothing in the
   * emitted program. */
  rollback(mark: number): void {
    const open = this.openMarks.pop();
    const undoTo = open?.undo ?? this.undoLog.length;
    for (let i = this.undoLog.length - 1; i >= undoTo; i--) this.undoLog[i]!();
    this.undoLog.length = undoTo;
    if (this.openMarks.length === 0) this.undoLog.length = 0;
    if (mark >= this.shapes.length) return;
    const abandoned = new Set<string>();
    for (let i = mark; i < this.shapes.length; i++) abandoned.add(this.shapes[i]!.id);
    // The recIds bindings go: a later mapping of the same checker type must
    // walk it again on its own merits, not resume an abandoned frame's
    // placeholder. A byKey binding is left alone — it names a COMPLETE shape
    // (only intern and finalizeRecursive write byKey), so honouring it keeps
    // the structural-dedup invariant IrModule.records states.
    for (const [t, id] of [...this.recIds]) if (abandoned.has(id)) this.recIds.delete(t);
  }

  /** The FINALIZED recursive shape for a checker type — undefined while
   * never mapped, mid-construction, or permanently failed. */
  /** True while `id` is a placeholder no frame has finalized. */
  isPending(id: string): boolean {
    return this.pendingRec.has(id);
  }

  recursiveShapeFor(t: ts.Type): string | undefined {
    const id = this.recIds.get(t);
    return id !== undefined && !this.pendingRec.has(id) ? id : undefined;
  }

  /** True when a back-reference minted a placeholder for `t` that the
   * outer frame has not (yet) finalized. */
  recursivePending(t: ts.Type): boolean {
    const id = this.recIds.get(t);
    return id !== undefined && this.pendingRec.has(id);
  }

  /** The checker type whose frame owns the still-pending placeholder `id`, for
   * diagnostics only (the trace names WHICH enclosing mapping a member's slot
   * is waiting on). */
  /** POISONS the unfinalized placeholder minted for `t` when the frame that would
   * have completed it returned null (the shape twin of UnionRegistry's
   * poisonPendingPlaceholder). Anything that still reaches the id is refused at
   * module assembly with a named diagnostic. Rollback-safe like the union version. */
  poisonPendingShape(t: ts.Type, text: string): void {
    const id = this.recIds.get(t);
    if (id === undefined || !this.pendingRec.has(id)) return;
    this.recordUndo(id, () => {
      this.poisonedRec.delete(id);
      this.pendingRec.add(id);
      this.recIds.set(t, id);
    });
    this.pendingRec.delete(id);
    this.recIds.delete(t);
    this.poisonedRec.set(id, text);
  }

  /** The text of the poisoned type behind `id`, or undefined when not poisoned. */
  poisonedText(id: string): string | undefined {
    return this.poisonedRec.get(id);
  }

  ownerOfPending(id: string): ts.Type | undefined {
    for (const [t, rid] of this.recIds) if (rid === id && this.pendingRec.has(id)) return t;
    return undefined;
  }

  /** The ids of every still-pending placeholder owned by a frame that is IN
   * PROGRESS right now (the record being built and every record enclosing it on
   * the mapping stack). Each of those frames finalizes its placeholder when it
   * completes. */
  pendingIdsInProgress(): Set<string> {
    const out = new Set<string>();
    for (const t of this.inProgress) {
      const id = this.recIds.get(t);
      if (id !== undefined && this.pendingRec.has(id)) out.add(id);
    }
    return out;
  }

  /** Completes a recursive placeholder with its computed field list and
   * registers the structural key (first writer wins — the key may already
   * belong to a structurally identical shape; the recursive id stays
   * authoritative for its own checker type either way). */
  finalizeRecursive(t: ts.Type, fields: { name: string; type: IrType }[], indexValue?: IrType, declaredOrder?: string[], keyOrder?: string[]): string {
    const id = this.recIds.get(t);
    if (id === undefined) throw new Error("shape registry bug: finalizeRecursive without a placeholder");
    const declaredIndexValue = indexValue;
    indexValue = this.dialIndexValue(fields, false, indexValue);
    const view = this.viewGranted(fields, false, undefined, indexValue);
    if (indexValue !== declaredIndexValue && !this.granted.has(id)) {
      this.recordUndo(id, () => this.granted.delete(id));
      this.granted.add(id);
    }
    if (this.pendingRec.has(id)) {
      const shape = this.byId.get(id)!;
      // A placeholder minted BEFORE an open speculative attempt is not the
      // attempt's to complete: the attempt walks under a ctx that can change
      // answers (the constraint-erased one sets indexUnionOk and
      // restTupleFromErasure), and finalizeRecursive is first-writer-wins —
      // the owning frame's later, authoritative call would be a no-op.
      this.recordUndo(id, () => {
        shape.fields = [];
        delete shape.indexValue;
        delete shape.declaredOrder;
        this.pendingRec.add(id);
      });
      shape.fields = fields;
      if (indexValue) shape.indexValue = indexValue;
      if (declaredOrder) shape.declaredOrder = declaredOrder;
      if (keyOrder) shape.keyOrder = keyOrder;
      if (view) shape.view = true;
      this.pendingRec.delete(id);
      const key = this.keyOf(fields, false, indexValue, declaredOrder, undefined, keyOrder, view);
      if (process.env["SCRIPTC_REC_TRACE"]) {
        const owner = this.byKey.get(key);
        process.stderr.write(
          `REC final ${id} key=${key.slice(0, 90)} ${owner === undefined ? "CLAIMS" : `LOSES-TO ${owner}`}
`,
        );
      }
      // The KEY claim goes with the finalization: undoing one without the
      // other would leave a structural key pointing at a placeholder that is
      // pending again, and the next intern of that field list would answer
      // with an empty shape.
      if (!this.byKey.has(key)) {
        this.byKey.set(key, id);
        this.recordUndo(id, () => this.byKey.delete(key));
      }
    }
    return id;
  }

  /** Interns a canonical (name-sorted) field list, returning its shapeId.
   * `tuple` shapes (fields "0".."n-1" from a tuple type) intern SEPARATELY
   * from structurally identical numeric-keyed object records: the flag is
   * part of the identity because the two serialize differently (a tuple is
   * a JSON array, an object a JSON object). A string index signature's
   * value type (`indexValue`) is part of the identity too: the same
   * declared fields with and without an overflow portion — or with
   * differently-typed ones — are different structs. */
  intern(fields: { name: string; type: IrType }[], tuple = false, indexValue?: IrType, declaredOrder?: string[], builtin?: IrBuiltinRendering, keyOrder?: string[], genResult = false): string {
    const declaredIndexValue = indexValue;
    indexValue = this.dialIndexValue(fields, tuple, indexValue);
    const view = this.viewGranted(fields, tuple, builtin, indexValue);
    const key = this.keyOf(fields, tuple, indexValue, declaredOrder, builtin, keyOrder, view, genResult);
    let id = this.byKey.get(key);
    if (id !== undefined && indexValue !== declaredIndexValue && !this.granted.has(id)) {
      this.recordUndo(id, () => this.granted.delete(id!));
      this.granted.add(id);
    }
    if (id === undefined) {
      id = `r${this.shapes.length}`;
      noteMint(id, key);
      const shape: IrRecordShape = {
        id,
        fields,
        ...(tuple ? { tuple: true as const } : {}),
        ...(indexValue ? { indexValue } : {}),
        // First-seen declaration order — metadata, NOT identity (see the
        // IrRecordShape doc): a later structurally-equal type keeps the
        // first one's order.
        ...(declaredOrder ? { declaredOrder } : {}),
        ...(keyOrder && fields.some((f) => accessorSlotProp(f.name) !== null) ? { keyOrder } : {}),
        // ...and the builtin rendering, which IS identity (keyOf).
        ...(builtinRenderingKey(builtin) ? { builtin: builtin! } : {}),
        ...(view ? { view: true as const } : {}),
        ...(genResult ? { genResult: true as const } : {}),
      };
      this.byKey.set(key, id);
      this.byId.set(id, shape);
      this.shapes.push(shape);
      if (indexValue !== declaredIndexValue) this.granted.add(id);
    }
    return id;
  }

  get(shapeId: string): IrRecordShape | undefined {
    return this.byId.get(shapeId);
  }
}

/** The frontend's union interner — mirrors ShapeRegistry. A union's
 * canonical identity is its typeKey-sorted arm list; two ts unions whose
 * arms map to the same IR types share one unionId (and later one runtime
 * tag numbering: an arm's index in the canonical list IS its tag). Owned by
 * the Lowerer; threaded through mapType exactly like ShapeRegistry. */
export class UnionRegistry {
  private readonly byKey = new Map<string, string>();
  private readonly byId = new Map<string, IrUnionDef>();
  /** All interned unions in first-seen (`u0`, `u1`, ...) order. */
  readonly unions: IrUnionDef[] = [];
  /** ts.Types currently being mapped — a back-reference to one is the
   * recursive knot passing through a union (`type Tree = Leaf | Branch`
   * whose Branch arm carries `Tree[]`, the optional field `a?: A` of a
   * mutually recursive pair): mapType answers a NAMED RECURSIVE UNION
   * (recursiveRef) whose arms fill in when the outer frame completes. */
  readonly inProgress = new Set<ts.Type>();
  /** Recursive union ids, keyed by checker type identity — the
   * ShapeRegistry.recIds story exactly (per-declaration identity, byKey
   * folding one-level unfoldings in). */
  private readonly recIds = new Map<ts.Type, string>();
  private readonly pendingRec = new Set<string>();
  /** Placeholders whose frame FAILED: unmappable, never `undefined`. */
  private readonly poisoned = new Set<string>();
  /** Union ids whose per-arm literal table a later ts union ERASED by
   * disagreeing with it. Remembered so a third site cannot put it back:
   * two ts unions share one def, the constraint has to hold for BOTH,
   * and interning order must not decide which one is believed. */
  private readonly litsErased = new Set<string>();

  /** The union id a back-reference to an in-progress union resolves to:
   * reuses the type's persistent recursive id or mints a PLACEHOLDER
   * entry (empty arms) the outer frame finalizes. */
  recursiveRef(t: ts.Type): string {
    let id = this.recIds.get(t);
    if (id === undefined) {
      id = `u${this.unions.length}`;
      noteMint(id, "%rec");
      const def: IrUnionDef = { id, arms: [] };
      this.byId.set(id, def);
      this.unions.push(def);
      this.recIds.set(t, id);
      this.pendingRec.add(id);
    }
    return id;
  }

  /** ShapeRegistry's undo journal, for the same three reasons. */
  private readonly undoLog: (() => void)[] = [];
  private readonly openMarks: { unions: number; undo: number }[] = [];
  private recordUndo(id: string, f: () => void): void {
    const open = this.openMarks[this.openMarks.length - 1];
    if (open === undefined || idIndex(id) >= open.unions) return;
    this.undoLog.push(f);
  }

  /** Opens a SPECULATIVE mapping — ShapeRegistry.mark's twin, closed the
   * same way (exactly once, by `rollback` or `commit`, from a `finally`). */
  mark(): number {
    this.openMarks.push({ unions: this.unions.length, undo: this.undoLog.length });
    return this.unions.length;
  }

  /** Closes an attempt that SUCCEEDED. */
  commit(): void {
    this.openMarks.pop();
    if (this.openMarks.length === 0) this.undoLog.length = 0;
  }

  /** AUDIT ONLY (SCRIPTC_SPEC_AUDIT): see ShapeRegistry.speculating. */
  speculating(): boolean {
    return this.openMarks.length > 0;
  }

  /** AUDIT ONLY (SCRIPTC_SPEC_AUDIT): see ShapeRegistry.auditState. */
  auditState(): { poisoned: string[]; litsErased: string[]; pending: string[]; len: number } {
    return {
      poisoned: [...this.poisoned],
      litsErased: [...this.litsErased],
      pending: [...this.pendingRec],
      len: this.unions.length,
    };
  }

  /** RETRACTS a failed speculative attempt — ShapeRegistry.rollback's twin,
   * and the long argument for why this does not truncate is written there.
   *
   * The reason the machinery exists at all is on this side: a failed attempt
   * can mint a recursive PLACEHOLDER nothing will ever finalize, and a later
   * successful mapping picking it up through recIds carries a union with no
   * arms into the program. Dropping the BINDING is what fixes that; dropping
   * the ID was what broke everything else. */
  rollback(mark: number): void {
    const open = this.openMarks.pop();
    const undoTo = open?.undo ?? this.undoLog.length;
    for (let i = this.undoLog.length - 1; i >= undoTo; i--) this.undoLog[i]!();
    this.undoLog.length = undoTo;
    if (this.openMarks.length === 0) this.undoLog.length = 0;
    if (mark >= this.unions.length) return;
    const abandoned = new Set<string>();
    for (let i = mark; i < this.unions.length; i++) abandoned.add(this.unions[i]!.id);
    for (const [t, id] of [...this.recIds]) if (abandoned.has(id)) this.recIds.delete(t);
  }

  /** The FINALIZED recursive union for a checker type — undefined while
   * never mapped, mid-construction, or permanently failed. */
  /** True while `id` is a placeholder no frame has finalized. */
  isPending(id: string): boolean {
    return this.pendingRec.has(id);
  }

  /** POISONS the unfinalized placeholder minted for `t` — the frame that
   * would have filled it in failed, so nothing ever will. The def stays in
   * `unions` (ids are positional and later ones are already handed out) and
   * keeps its empty arms: inventing arms would hand every stale reference a
   * type the program never had, trading a loud ICE for a silent wrong one.
   * Instead the id is marked, and mapType refuses any type that reaches it
   * (isPoisoned) — the reference fences honestly. */
  poisonPendingPlaceholder(t: ts.Type): void {
    const id = this.recIds.get(t);
    if (id === undefined || !this.pendingRec.has(id)) return;
    // A verdict a DISCARDED attempt reached is not a verdict. Poisoning a
    // placeholder that predates the attempt would refuse the union for the
    // rest of the run over a frame that no longer exists — which is exactly
    // what this rollback's own comment always said it must not do, and what
    // it only ever did for the ids it was about to drop.
    this.recordUndo(id, () => {
      this.poisoned.delete(id);
      this.pendingRec.add(id);
      this.recIds.set(t, id);
    });
    this.pendingRec.delete(id);
    this.recIds.delete(t);
    this.poisoned.add(id);
  }

  /** True for a placeholder whose frame failed: anything reaching it is
   * unmappable, not `undefined`. */
  isPoisoned(id: string): boolean {
    return this.poisoned.has(id);
  }

  recursiveUnionFor(t: ts.Type): string | undefined {
    const id = this.recIds.get(t);
    return id !== undefined && !this.pendingRec.has(id) ? id : undefined;
  }

  /** True when a back-reference minted a placeholder for `t` that the
   * outer frame has not (yet) finalized. */
  recursivePending(t: ts.Type): boolean {
    const id = this.recIds.get(t);
    return id !== undefined && this.pendingRec.has(id);
  }

  /** Completes a recursive placeholder with its canonical arm list and
   * registers the structural key (first writer wins, like shapes). */
  finalizeRecursive(t: ts.Type, arms: IrType[], armLits?: Record<string, string[]>[]): string {
    const id = this.recIds.get(t);
    if (id === undefined) throw new Error("union registry bug: finalizeRecursive without a placeholder");
    if (this.pendingRec.has(id)) {
      const def = this.byId.get(id)!;
      // See ShapeRegistry.finalizeRecursive: a placeholder older than the
      // open attempt is not the attempt's to complete.
      this.recordUndo(id, () => {
        def.arms.length = 0;
        delete def.armLits;
        this.pendingRec.add(id);
      });
      def.arms.push(...arms);
      this.pendingRec.delete(id);
      const key = JSON.stringify(arms.map(typeKey));
      // See ShapeRegistry.finalizeRecursive: the key claim is part of the
      // finalization, not separate from it.
      if (!this.byKey.has(key)) {
        this.byKey.set(key, id);
        this.recordUndo(id, () => this.byKey.delete(key));
      }
      this.foldArmLits(def, armLits);
    }
    return id;
  }

  /** Folds one site's per-arm STRING-LITERAL observation into a def.
   * The first site with a CONFLICTING table sets it; a later site
   * INTERSECTS, because two ts unions with the same arm list share one
   * def and a constraint has to hold for every value either of them
   * admits. An intersection that no longer conflicts is dropped and the
   * id remembered, so the erasure is permanent rather than a race.
   *
   * `undefined` is NO OBSERVATION and deliberately does not weaken. It
   * is what a SYNTHETIC intern passes -- an arm list assembled out of IR
   * types (a ternary join, stripUndefinedArm) by a caller that never saw
   * a ts.Type and so knows nothing about literals either way. Every
   * ts-level mapping passes an explicit table, so a union that genuinely
   * has no discriminant erases through its OWN mapping, not through a
   * join's silence. */
  private foldArmLits(def: IrUnionDef, armLits?: Record<string, string[]>[]): void {
    if (armLits === undefined) return;
    if (this.litsErased.has(def.id)) {
      if (
        process.env["SCRIPTC_DISCRIM_WHY"] !== undefined &&
        armLits.some((m) => Object.keys(m).length > 0)
      ) {
        console.error(
          `DISCRIM REFUSED ${def.id}: an earlier ts union with the same arms is told apart by nothing`,
        );
      }
      return;
    }
    if (armLits.length !== def.arms.length) return;
    const next =
      def.armLits === undefined
        ? armLits
        : def.armLits.map((m, i) => mergeArmLitSets(m, armLits[i] ?? {}));
    if (armLitsConflict(next)) {
      const prev = def.armLits;
      this.recordUndo(def.id, () => {
        if (prev === undefined) delete def.armLits;
        else def.armLits = prev;
      });
      def.armLits = next;
      return;
    }
    // NO CONFLICT is a verdict, not a shrug. This site's own arms are told
    // apart by nothing, so its values can hold any string in any of these
    // fields -- and they reach the very same def. Remembering that is what
    // stops a LATER ts union with the same arms and a real discriminant
    // from imposing constraints on them: the first pass would then read
    // this site's value against literals it never had, and could prefer a
    // narrower arm over the wider one the value actually is.
    const had = def.armLits !== undefined;
    // The erasure is permanent by design, which is precisely why a discarded
    // attempt must not be the one to reach it.
    if (!this.litsErased.has(def.id)) {
      const prev = def.armLits;
      this.recordUndo(def.id, () => {
        this.litsErased.delete(def.id);
        if (prev !== undefined) def.armLits = prev;
      });
    }
    delete def.armLits;
    this.litsErased.add(def.id);
    if (had && process.env["SCRIPTC_DISCRIM_WHY"] !== undefined) {
      console.error(`DISCRIM ERASES ${def.id}: a later ts union with the same arms disagrees`);
    }
  }

  /** Interns a canonical (typeKey-sorted, deduplicated) arm list, returning
   * its unionId. `armLits` is the calling site's per-arm literal
   * observation (foldArmLits); omit it when there is none to make. */
  intern(arms: IrType[], armLits?: Record<string, string[]>[]): string {
    // A union ARM that is itself a union is the same set: `undefined | (A | B)`
    // IS `undefined | A | B`. Synthetic joins (a ternary, a flow-merged `let`)
    // intern their arms without the ts-level splice, so a nested arm reached
    // the table and every arm test compared the outer arms only: a value of
    // `string[] | null` into `undefined | (string[] | null)` refused with
    // SC2003 (measured: JS `let match; match = re.exec(s)`, result.js:32).
    // A nested arm with no finalized arm list (a pending recursive placeholder)
    // stays as it is. Spliced arms carry no literal observation (undefined).
    const flat = spliceNestedUnionArms(arms, this);
    if (flat !== arms) armLits = undefined;
    arms = flat;
    const key = JSON.stringify(arms.map(typeKey));
    let id = this.byKey.get(key);
    if (id === undefined) {
      id = `u${this.unions.length}`;
      noteMint(id, key);
      const def: IrUnionDef = { id, arms };
      this.byKey.set(key, id);
      this.byId.set(id, def);
      this.unions.push(def);
    }
    this.foldArmLits(this.byId.get(id)!, armLits);
    return id;
  }

  get(unionId: string): IrUnionDef | undefined {
    return this.byId.get(unionId);
  }
}

/** The flat arm list of a union whose arms may themselves be unions (see
 * UnionTable.intern). Returns the input array itself when no arm is a
 * spliceable union, so the common path allocates nothing. */
function spliceNestedUnionArms(arms: IrType[], unions: { get(id: string): IrUnionDef | undefined; isPending(id: string): boolean }): IrType[] {
  if (!arms.some((a) => a.kind === "union")) return arms;
  const out: IrType[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  const add = (arm: IrType): void => {
    if (arm.kind === "union") {
      const inner = unions.get(arm.unionId);
      if (inner !== undefined && inner.arms.length > 0 && !unions.isPending(arm.unionId) && !visiting.has(arm.unionId)) {
        visiting.add(arm.unionId);
        for (const x of inner.arms) add(x);
        visiting.delete(arm.unionId);
        return;
      }
    }
    const k = typeKey(arm);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(arm);
    }
  };
  for (const a of arms) add(a);
  return out;
}

/** Human-readable rendering of an IrType for diagnostics (records expand to
 * their canonical field list, unions to their arms; `checker.typeToString`
 * can't — it never sees IR types). `seen` breaks recursive shapes/unions:
 * a back-reference renders as "..." instead of expanding forever.
 *
 * BUDGETED. Recursion is not the only way a spelling runs away: a wide
 * shape whose fields are themselves wide expands multiplicatively without
 * ever repeating a shape, and a generated protobuf message did exactly
 * that -- 19.5 MB in ONE diagnostic, which no reader can use and which
 * made the coverage report unprintable. Past the budget the rest of the
 * spelling collapses to "…", so the head a reader actually reads survives
 * intact. */
const FORMAT_BUDGET = 4000;

/** Renders `items` left to right and STOPS once what it has already built
 * reaches FORMAT_BUDGET characters.
 *
 * The budget above bounded the OUTPUT and not the work: formatIrTypeInner
 * expanded every field of every record, joined them, and only then sliced to
 * 4000. The 19.5 MB spelling its comment describes was still CONSTRUCTED --
 * only its printing was fixed. On generated protobuf shapes that is the
 * single largest term in the frontend.
 *
 * OUTPUT-IDENTICAL, which is the whole point. Each level renders
 * `prefix + items.join(sep) + suffix` and the wrapper keeps the first
 * FORMAT_BUDGET characters of it. Once the accumulation has reached that
 * mark, every later item lies entirely beyond it and is discarded, so not
 * rendering it cannot change the kept prefix. A spelling that would have
 * fitted never reaches the mark and is unaffected.
 *
 * Stated by the property rather than the case it was found in: a budget that
 * bounds output must bound the work that produces the output. */
function budgetedMap<T>(items: readonly T[], render: (x: T) => string): string[] {
  const out: string[] = [];
  let len = 0;
  for (const it of items) {
    const s = render(it);
    out.push(s);
    len += s.length + 2; // "; "
    if (len >= FORMAT_BUDGET) break;
  }
  return out;
}

function budgetedJoin<T>(items: readonly T[], render: (x: T) => string, sep: string): string {
  const out: string[] = [];
  let len = 0;
  for (const it of items) {
    const s = render(it);
    out.push(s);
    len += s.length + sep.length;
    if (len >= FORMAT_BUDGET) break;
  }
  return out.join(sep);
}

export function formatIrType(t: IrType, shapes: ShapeRegistry, unions: UnionRegistry, seen: Set<string> = new Set()): string {
  const s = formatIrTypeInner(t, shapes, unions, seen);
  return s.length > FORMAT_BUDGET ? s.slice(0, FORMAT_BUDGET) + "…" : s;
}

function formatIrTypeInner(t: IrType, shapes: ShapeRegistry, unions: UnionRegistry, seen: Set<string> = new Set()): string {
  switch (t.kind) {
    case "f64":
      return "number";
    case "string":
      return "string";
    case "bool":
      return "boolean";
    case "dyn":
      return "unknown";
    case "caught":
      // What tsc calls the binding; the fence messages carry the real story.
      return "unknown";
    case "void":
      return "void";
    case "undefinedT":
      return "undefined";
    case "nullT":
      return "null";
    case "array": {
      // Union/func elements need the parens TS syntax would ("(number |
      // string)[]" — without them the [] reads as binding to the last arm).
      const elem = formatIrType(t.elem, shapes, unions, seen);
      return t.elem.kind === "union" || t.elem.kind === "func" ? `(${elem})[]` : `${elem}[]`;
    }
    case "bytes":
      // The u8 kind reads as Uint8Array (Buffer, DataView and
      // ArrayBufferView map here too — one runtime representation; the
      // message stays honest either way). Every OTHER elem names its own
      // view: a fall-through default made a Float64Array read
      // "Float32Array" in every diagnostic that formatted one.
      return BYTES_ELEM_NAMES[t.elem];
    case "map":
      return `${t.weak ? "WeakMap" : "Map"}<${formatIrType(t.key, shapes, unions, seen)}, ${formatIrType(t.value, shapes, unions, seen)}>`;
    case "set":
      return `Set<${formatIrType(t.elem, shapes, unions, seen)}>`;
    case "func":
      // The SPELLED rest slot prints as one (`(...unknown) => void`). It is
      // a different calling convention from a fixed parameter of the same
      // type — the packed array is one argument, not a positional list — so
      // a refusal between the two printed both sides identically and named
      // nothing the reader could act on.
      return `(${budgetedJoin(
        t.params.map((p, i) => ({ p, i })),
        ({ p, i }) =>
          t.restIn === true && i === t.params.length - 1
            ? `...${formatIrType(p, shapes, unions, seen)}`
            : formatIrType(p, shapes, unions, seen),
        ", ",
      )}) => ${formatIrType(t.ret, shapes, unions, seen)}`;
    case "object":
      // Runtime-provided error classes carry '%'-prefixed IR names
      // ("%Error") so user classes can never collide; diagnostics show the
      // source-level name.
      return t.className.startsWith("%") ? t.className.slice(1) : t.className;
    case "classval":
      // The static side, in TS's own spelling.
      return `typeof ${t.className.startsWith("%") ? t.className.slice(1) : t.className}`;
    case "record": {
      const shape = shapes.get(t.shapeId);
      if (!shape) return `{ /* unknown shape ${t.shapeId} */ }`;
      if (seen.has(t.shapeId)) return "..."; // the recursive knot
      seen.add(t.shapeId);
      try {
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          return `[${budgetedJoin(byIndex, (f) => formatIrType(f.type, shapes, unions, seen), ", ")}]`;
        }
        const members = budgetedMap(shape.fields, (f) => {
          // Accessor slots print in TS's accessor spelling, not the
          // reserved '%'-field encoding.
          const slot = accessorSlotProp(f.name);
          if (slot && f.type.kind === "func") {
            return slot.kind === "get"
              ? `get ${slot.prop}(): ${formatIrType(f.type.ret, shapes, unions, seen)}`
              : `set ${slot.prop}(${formatIrType(f.type.params[0] ?? VOID, shapes, unions, seen)})`;
          }
          return `${f.name}: ${formatIrType(f.type, shapes, unions, seen)}`;
        });
        // Appended after the members, so once they have already filled the
        // budget this one lies beyond the kept prefix too.
        if (shape.indexValue && members.join("; ").length < FORMAT_BUDGET) {
          members.push(`[key: string]: ${formatIrType(shape.indexValue, shapes, unions, seen)}`);
        }
        if (members.length === 0) return "{}";
        return `{ ${members.join("; ")} }`;
      } finally {
        seen.delete(t.shapeId); // sibling occurrences still expand
      }
    }
    case "union": {
      const def = unions.get(t.unionId);
      if (!def) return `/* union ${t.unionId} */`;
      if (seen.has(t.unionId)) return "..."; // the recursive knot
      seen.add(t.unionId);
      try {
        return budgetedJoin(def.arms, (a) => formatIrType(a, shapes, unions, seen), " | ");
      } finally {
        seen.delete(t.unionId);
      }
    }
    case "jsval":
      return "any";
    case "regex":
      return "RegExp";
    case "url":
      return "URL";
    case "searchParams":
      return "URLSearchParams";
    case "symbol":
      return "symbol";
    case "stats":
      return "Stats";
    case "fileHandle":
      return "FileHandle";
    case "spawnRes":
      return "SpawnSyncReturns";
    case "child":
      return "ChildProcess";
    case "netServer":
      return "Server";
    case "netSocket":
      return "Socket";
    case "http2Session":
      return "Http2Session";
    case "http2Stream":
      return "Http2Stream";
    case "dgramSocket":
      return "dgram.Socket";
    case "testCtx":
      return "TestContext";
    case "httpReq":
      return "IncomingMessage";
    case "httpRes":
      return "ServerResponse";
    case "httpClientReq":
      return "ClientRequest";
    case "secureCtx":
      return "SecureContext";
    case "fsWatcher":
      return "FSWatcher";
    case "sqliteDb":
      return "Database";
    case "sqliteStmt":
      return "Statement";
    case "childStream":
      return "Readable";
    case "procStream":
      return "WriteStream";
    case "bigint":
      return "bigint";
    case "keyobj":
      return "KeyObject";
    case "hash":
      return "Hash";
    case "hmac":
      return "Hmac";
    case "cipher":
      return "Cipher";
    case "decipher":
      return "Decipher";
    case "abortSignal":
      return "AbortSignal";
    case "abortController":
      return "AbortController";
    case "event":
      return "Event";
    case "response":
      return "Response";
    case "headers":
      return "Headers";
    case "requestInit":
      return "RequestInit";
    case "webStream":
      return "ReadableStream<Uint8Array>";
    case "webReader":
      return "ReadableStreamDefaultReader<Uint8Array>";
    case "request":
      return "Request";
    case "date":
      return "Date";
    case "opaque":
      return t.name;
    case "rtcPeerConnection":
      return "RTCPeerConnection";
    case "rtcDataChannel":
      return "RTCDataChannel";
    case "weakmap":
      return `WeakMap<${formatIrType(t.key, shapes, unions, seen)}, ${formatIrType(t.value, shapes, unions, seen)}>`;
    case "promise":
      return `Promise<${formatIrType(t.inner, shapes, unions, seen)}>`;
    case "generator":
      return `Generator<${formatIrType(t.yieldT, shapes, unions, seen)}, ${formatIrType(t.retT, shapes, unions, seen)}, ${formatIrType(t.nextT, shapes, unions, seen)}>`;
    case "asyncGenerator":
      return `AsyncGenerator<${formatIrType(t.yieldT, shapes, unions, seen)}, ${formatIrType(t.retT, shapes, unions, seen)}, ${formatIrType(t.nextT, shapes, unions, seen)}>`;
    default: {
      const _exhaustive: never = t;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** True when the declaration sits inside `declare module "<name>"` (or
 * its node:-prefixed twin) — the disambiguator for builtin-module type
 * names that repeat across modules (net.Server vs http.Server). Both
 * @types/node and the shipped fallback declare builtins this way. */
/** ES OrdinaryOwnPropertyKeys order over string keys: canonical array
 * indices (the exact string spelling of an integer in [0, 2^32-1)) come
 * first in ascending numeric order, everything else follows in the given
 * (insertion/declaration) order. This is JS's enumeration order for the
 * objects records model — Object.keys, JSON.stringify, spread, inspect. */
export function esOwnKeyOrder(names: string[]): string[] {
  const isArrayIndex = (name: string): boolean => {
    const n = Number(name);
    return Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === name;
  };
  const indices = names.filter(isArrayIndex).sort((a, b) => Number(a) - Number(b));
  return indices.length === 0 ? names : [...indices, ...names.filter((n) => !isArrayIndex(n))];
}

/** The runtime stream class one stdlib CLASS symbol names (`%Readable`,
 * `%Writable`, `%Duplex`, `%Transform`, `%PassThrough`) — null for
 * everything else.
 *
 * THE ONE provenance test for "this symbol is a node:stream class", used
 * by both the TYPE mapping (mapType, for values whose declared type is
 * `Readable`) and the VALUE mapping (builtinStreamInfoOf, for `new
 * Readable(...)` / `x instanceof Writable`). It used to be written twice,
 * once in each place, and the copies had to agree about declaration
 * provenance forever; streams-under-@types/node is exactly the drift that
 * bug produced. Accounted for by the "EVERY class in
 * RUNTIME_STREAM_CLASSES maps under @types/node" case in
 * tests/harness/stream-node-types.test.ts, which walks the registry so it
 * cannot go stale against a class added later.
 *
 * Both declaration sources answer: the shipped fallback declarations'
 * `declare module "stream"` classes and @types/node's same-named classes
 * (which sit in `namespace internal` inside its own `declare module
 * "stream"` — the ambient-module walk passes through the namespace).
 *
 * These no longer collide with child stdio. The fallback types
 * ChildProcess.stdout as NodeJS.ReadableStream, which is a separate
 * branch; @types/node types it as stream.Readable, which this claims, and
 * the child-stdio spoke keys off the producing syntax instead. */
export function runtimeStreamClassOf(
  decls: readonly ts.Node[],
  symbolName: string | undefined,
  isStdlibFile: (sf: ts.SourceFile) => boolean,
): string | null {
  if (symbolName === undefined) return null;
  let irName: string | null = null;
  for (const [ir, rec] of RUNTIME_STREAM_CLASSES) {
    if (rec.lib === symbolName) irName = ir;
  }
  if (irName === null) return null;
  const declared = decls.some(
    (d) =>
      ts.isClassDeclaration(d) &&
      isStdlibFile(d.getSourceFile()) &&
      isDeclaredInAmbientModule(d, "stream"),
  );
  return declared ? irName : null;
}

/** The runtime stream class node:fs's OWN two stream classes map to —
 * `fs.ReadStream` → `%Readable`, `fs.WriteStream` → `%Writable` — null
 * for everything else.
 *
 * A TYPE mapping ONLY, deliberately separate from runtimeStreamClassOf.
 * Node declares these as `class ReadStream extends stream.Readable` /
 * `class WriteStream extends stream.Writable`, and the runtime backs
 * fs.createReadStream/createWriteStream with exactly those values (native
 * _read/_write/_destroy over the shared machinery — scr_fs_read_stream),
 * so the honest static type IS the base class: every stream operation a
 * ReadStream supports is a Readable operation. The fs-only surface
 * (`path`, `bytesRead`, `close()`, the 'open'/'ready' events) is not
 * implemented and keeps fencing at its use site.
 *
 * It is NOT joined to runtimeStreamClassOf because that function also
 * drives the VALUE mapping (`new Readable(...)`, `x instanceof
 * Writable`). Answering there would make `new fs.ReadStream(path)`
 * compile as the options-object Readable constructor and `x instanceof
 * ReadStream` answer true for any Readable — a quiet wrong answer in
 * both directions. Constructing and testing fs.ReadStream keep their
 * fences.
 *
 * The ambient module must be "fs": `tty.ReadStream` (process.stdin) and
 * `NodeJS.WriteStream` (process.stdout) share the two names and are not
 * these values. */
export function fsStreamClassOf(
  decls: readonly ts.Node[],
  symbolName: string | undefined,
  isStdlibFile: (sf: ts.SourceFile) => boolean,
): string | null {
  const irName = symbolName === "ReadStream" ? "%Readable"
    : symbolName === "WriteStream" ? "%Writable"
    : null;
  if (irName === null) return null;
  const declared = decls.some(
    (d) =>
      ts.isClassDeclaration(d) &&
      isStdlibFile(d.getSourceFile()) &&
      isDeclaredInAmbientModule(d, "fs"),
  );
  return declared ? irName : null;
}

/** node:zlib's STREAMING decompressor classes -> `%Transform`, the same
 * type-only claim fsStreamClassOf makes for fs.ReadStream and for the
 * same reason. Node declares `class Unzip extends Transform` (via
 * ZlibBase) and the runtime backs createUnzip with exactly that value:
 * a Transform with native _transform/_flush/_destroy over the shared
 * machinery (scr_zlib_create_unzip). Every stream operation an Unzip
 * supports is a Transform operation, so the honest static type IS the
 * base class.
 *
 * Separate from runtimeStreamClassOf for the reason spelled out there:
 * that function also drives the VALUE mapping, and answering from it
 * would make `new Unzip()` compile as the options-object Transform
 * constructor and `x instanceof Unzip` answer true for any Transform --
 * a quiet wrong answer in both directions. Constructing and testing
 * these four keep their fences; only createUnzip and friends mint one.
 *
 * The zlib-only surface Node hangs on them (bytesWritten, close(),
 * flush(), params(), reset()) lowers in lower-zlib-stream.ts.
 *
 * The ambient module must be "zlib": nothing else declares these four
 * names, but the check costs one walk and keeps the rule uniform. */
export function zlibStreamClassOf(
  decls: readonly ts.Node[],
  symbolName: string | undefined,
  isStdlibFile: (sf: ts.SourceFile) => boolean,
): string | null {
  if (
    symbolName !== "Unzip" && symbolName !== "Gunzip" &&
    symbolName !== "Inflate" && symbolName !== "InflateRaw" &&
    symbolName !== "Deflate" && symbolName !== "DeflateRaw" && symbolName !== "Gzip"
  ) {
    return null;
  }
  const declared = decls.some(
    (d) =>
      ts.isClassDeclaration(d) &&
      isStdlibFile(d.getSourceFile()) &&
      isDeclaredInAmbientModule(d, "zlib"),
  );
  return declared ? "%Transform" : null;
}

export function isDeclaredInAmbientModule(d: ts.Declaration, name: string): boolean {
  let node: ts.Node | undefined = d.parent;
  while (node) {
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      const spec = node.name.text;
      return spec === name || spec === `node:${name}`;
    }
    node = node.parent;
  }
  return false;
}

/** A declaration of Node's `node:sqlite` typings, or the module itself
 * (the type of its namespace object). */
export function isNodeSqliteDeclaration(d: ts.Node): boolean {
  if (ts.isModuleDeclaration(d) && ts.isStringLiteral(d.name)) return d.name.text === "node:sqlite";
  return isDeclaredInAmbientModule(d as ts.Declaration, "sqlite");
}

/** True when the declaration's nearest enclosing namespace is `name`
 * (`declare global { namespace NodeJS { ... } }` — the NodeJS-global
 * interfaces @types/node declares outside any ambient module). */
function isDeclaredInAmbientNamespace(d: ts.Declaration, name: string): boolean {
  let node: ts.Node | undefined = d.parent;
  while (node) {
    if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) {
      return node.name.text === name;
    }
    node = node.parent;
  }
  return false;
}

/** True when a type contains a record anywhere (the trigger for the
 * shape-mismatch diagnostic SC2002 — non-record mismatches are tsc's or
 * the validator's business). */
export function containsRecord(t: IrType): boolean {
  switch (t.kind) {
    case "record":
      return true;
    case "array":
      return containsRecord(t.elem);
    case "func":
      return t.params.some(containsRecord) || containsRecord(t.ret);
    default:
      // Unions deliberately return false: a union-involving mismatch has its
      // own diagnostic (SC2003 via containsUnion), not the record one.
      return false;
  }
}

/** True when a type contains a union anywhere reachable without a registry
 * (the trigger for the union-mismatch diagnostic SC2003 — e.g. a value
 * narrowed to a SUB-union flowing into the full union's slot, which would
 * need a runtime re-tag). */
export function containsUnion(t: IrType): boolean {
  switch (t.kind) {
    case "union":
      return true;
    case "array":
      return containsUnion(t.elem);
    case "func":
      return t.params.some(containsUnion) || containsUnion(t.ret);
    default:
      return false;
  }
}

/** ts.Type → IrType. Returns null for anything outside the supported
 * surface; the caller (badType) classifies the shape and reports the
 * matching type fence — SC2005 generic signatures, SC2006 index
 * signatures, SC2007 overloads, SC2008 intersections, SC2009 component
 * fences, SC2020 library types, SC2001 for the remainder — with
 * checker.typeToString.
 *
 * Literal types are widened FIRST (`const x = 1` has type `1`, `true` has
 * type `true`; internally `boolean` is the union `true | false`) — mapping
 * without widening is the classic bug this function exists to centralize.
 *
 * `ctx.shapes` is the Lowerer's shape registry: object types over data
 * properties intern their canonical shape there and map to
 * `{ kind: "record", shapeId }`.
 */
/** Computes the program-wide IR name for a class declaration. Injected by
 * the Lowerer so type mapping and lowering agree on qualified names in
 * multi-file programs (two files may each declare `class Point`). */
export type ClassNamer = (decl: ts.ClassLikeDeclaration) => string;

/** Resolves a type-parameter ts.Type to a concrete IR type, or null when it
 * isn't one / isn't bound. Injected by the Lowerer while it instantiates a
 * generic function body (monomorphization): inside the body the checker
 * reports the UNSUBSTITUTED types (`T`, `T[]`, `{ v: T }`), so the
 * substitution has to happen inside mapType's recursion — carried by the
 * TypeMapperCtx exactly like ClassNamer. */
export type TypeParamResolver = (t: ts.Type) => IrType | null;

/** Resolves a type-parameter ts.Type to the CHECKER type it is bound to in
 * the current instantiation, or null. The ts-level twin of
 * TypeParamResolver, needed where the IR type has already lost information
 * mapType's widening discipline drops: `T[K]` inside a generic body resolves
 * through the BOUND checker types (K's literal names the property), which no
 * IrType binding can carry. */
export type TypeParamTsResolver = (t: ts.Type) => ts.Type | null;

/** Resolves a SYMBOLIC checker type — one written in terms of a generic's
 * own type parameters, which the checker leaves unresolved inside the body
 * — to the RESOLVED checker type the current instantiation's call site
 * already computed for it. See collectSymbolicResolutions (lower-calls.ts)
 * for how the pairing is built and why it cannot mis-pair. */
export type SymbolicResolver = (t: ts.Type) => ts.Type | null;

/** Everything mapType needs besides the type itself: the checker, the two
 * interners (owned by the Lowerer), and the Lowerer-injected hooks. Built
 * once per Lowerer and threaded through the recursion — adding a hook means
 * one new field here, not a new parameter at every call site. */
export interface TypeMapperCtx {
  checker: ts.TypeChecker;
  /** The program joins the Agent port: a `Duplex` there is whatever an agent's connect() answered, a runtime socket as
   * often as a stream instance, so the TYPE is the checked-dynamic value that holds either one by identity. */
  agentSockets?: boolean | undefined;
  shapes: ShapeRegistry;
  unions: UnionRegistry;
  classNamer: ClassNamer;
  resolveTypeParam?: TypeParamResolver;
  /** The ts-level twin of resolveTypeParam (bound CHECKER types), consulted
   * only where literal identity matters — indexed accesses (`T[K]`) inside
   * generic bodies whose K is bound to a literal key. */
  resolveTypeParamTs?: TypeParamTsResolver;
  /** The ARMS a constraint-erased parameter is bound to, when the binding
   * came from the program's own instantiations rather than a written
   * constraint. There is no single checker type to hand back — 7's checker
   * has no union CONSTRUCTOR — so the arms travel as a list, and the only
   * reader is the filtering-conditional resolver, which needs them one at a
   * time for its assignability test anyway. */
  resolveTypeParamTsArms?: ((t: ts.Type) => readonly ts.Type[] | null) | undefined;
  /** The types this program instantiates an UNCONSTRAINED type parameter at
   * (Lowerer.unconstrainedTpArms), or null when the set could not be closed.
   * Consulted ONLY by constraintErasedCtx, and only for a parameter with
   * neither constraint nor default: a written constraint always wins. */
  unconstrainedTpArms?: ((tpDecl: ts.TypeParameterDeclaration) => readonly ts.Type[] | null) | undefined;
  /** The instantiation's symbolic→resolved side table (SymbolicResolver):
   * a type the checker keeps SYMBOLIC inside a generic body, answered with
   * the resolved type the CALL SITE already holds for it. Consulted only
   * for types the symbolic-candidate gate admits, and only ever populated
   * with pairs whose symbolic side does not map on its own — so a refusal
   * is exactly today's answer. Inert outside call-keyed instantiation. */
  resolveSymbolic?: SymbolicResolver;
  /** Constraint-erased VALUE mapping: an indexed access whose index is a
   * UNION of literal keys answers the UNION of those property types. Set
   * only by constraintErasedCtx — a monomorphized body keeps the stricter
   * one-key rule. */
  indexUnionOk?: boolean | undefined;
  /** Inside a CONSTRAINT-erased instantiation. Marks the context, not the
   * type: once the checker resolves `Parameters<M[K]>` its origin is gone
   * from the type itself, and widening every tuple-typed rest instead
   * changed the calling convention of 30 corpus programs. */
  restTupleFromErasure?: boolean | undefined;
  /** Inside a UNION ARM attempt (mapTypeInner's union rule), for exactly one
   * purpose: a plain callable arm (one call signature, no construct
   * signature, no properties) whose declared RETURN type is `any` maps the
   * return position as `unknown` (DYN) instead of refusing. mysql2's
   * `TypeCast = ((field: Field, next: Next) => any) | boolean` is the
   * motivating case — `any` is a library author's laziness here, not an
   * unchecked hole the program created, and the two non-function arms
   * (`boolean`) give the union a real discriminant to carry a DYN-returning
   * closure beside.
   *
   * Scoped to the union-arm call site ONLY, not threaded into the general
   * `any`-flagged branch at mapTypeInner's top (ctx.dynamic ? JSVAL : null):
   * that branch is the global `any` decline and stays exactly as it is for
   * every OTHER position — a standalone variable, parameter, or return of
   * type `any` is unaffected; only a function TYPE's return, and only while
   * mapType is attempting one constituent of a union, reads this flag. */
  unionArmAnyReturn?: boolean | undefined;
  /** Mapping a CALLABLE MEMBER of a body-less .d.ts class instance (set only
   * by mapRecordTypeInner's member loop for such an owner). Inside it, the
   * library author's lazy `any` reads as the checked-dynamic tier wherever
   * the existing .d.ts carve-outs already read it so for a bare callable
   * literal — and that includes types the standard library declares and the
   * class merely INHERITS (EventEmitter's `(...args: any[]) => void`
   * listener, `Function` returns). Restricted to types declared in
   * declaration files, so a program-authored type that reaches the member
   * through a type argument keeps every refusal. Part of the memo key. */
  declMember?: boolean | undefined;
  /** Map an `any` member as the checked-dynamic slot (DYN) instead of refusing it. Set only for a literal that is handed to a print call (lowering/inspect-any-literal.ts). Part of the memo key. */
  anyDyn?: boolean | undefined;
  /** This mapping is an ATTEMPT whose failure is discarded by the caller.
   * Refusals collected under it are not the types' own answer and must not
   * reach the memo — the caller's rollback restores registries and the
   * sensitivity counters, but a WeakMap entry survives it. */
  speculative?: boolean | undefined;
  /** GENERIC program classes (monomorphization by flow): the mapping of a
   * concrete instantiation reference (`Box<number>`) — the Lowerer
   * registers/reuses the instantiation (`Box%0`) and answers its object
   * type; null when a type argument doesn't map, the cap tripped, or the
   * family never collected. Absent in checkers with no lowering attached
   * (generic instance types stay unmapped there). */
  genericClassInstance?: (decl: ts.ClassLikeDeclaration, typeRef: ts.Type) => IrType | null;
  /** Reasons a generic class reference has no object type, keyed by the reference's spelling (see Lowerer.classRejections). */
  classRejections?: ReadonlyMap<string, string>;
  /** MIXIN class nodes (the class inside a mixin function): one shared
   * AST node, one instantiation per call site — the node's instance type
   * resolves to the instantiation CURRENTLY collecting/lowering (`this`
   * inside members, self-referential member types), null outside any
   * mixin context (the type alone cannot name a call site). */
  mixinClassInstance?: (decl: ts.ClassLikeDeclaration) => IrType | null;
  /** Class expressions INSIDE a function whose every evaluation the lowering
   * represents as an object of the class's synthetic static-side class
   * (eval-class-syntax.ts, lowering/lower-evalclass.ts). Absent in checkers
   * with no lowering attached (those expressions stay unmapped). */
  evalClassNode?: (decl: ts.ClassLikeDeclaration) => boolean;
  /** RECOGNIZED PROTOTYPE-CLASSES: a JavaScript pre-class constructor
   * (`function S(b) { this.buf = b }` plus `S.prototype.m = function...`)
   * whose instances the frontend synthesizes a class for. The checker
   * already types such a function's instances nominally -- `this` inside the
   * constructor, the result of `new S(b)`, a parameter the flow narrows --
   * and every one of those types resolves to the FUNCTION's declaration, so
   * this is the single place that turns them into the synthesized class's
   * object type. Without it the class exists and nothing is typed at it:
   * `this.buf = b` inside the constructor falls to "assignment to
   * non-variables" (measured) and every `inst.m()` stays a dynInvoke.
   * Null for a function that is not one, or one the consumer refused.
   * Absent in checkers with no lowering attached. */
  protoClassInstance?: ((decl: ts.Node) => IrType | null) | undefined;
  /** MIXIN instance INTERSECTIONS (`Tagged.C & Derived` — values built
   * through a mixin result): resolved by chain structure to the unique
   * pinned instantiation they describe; null when ambiguous or when no
   * part names a mixin class node (lower-mixins.ts). */
  mixinIntersectionInstance?: (widened: ts.Type) => IrType | null;
  /** The standard library's global Buffer (instance and value types), or null
   * when the program has none. Read by the byte-refinement proof
   * (buffer-refinement.ts): an intersection of a byte view with members the
   * global Buffer provably has maps to the native Buffer representation. */
  stdlibBuffer?: (() => StdlibBufferTypes | null) | undefined;
  /** True for the STANDARD LIBRARY's files — the shipped ambient .d.ts or a
   * lib.*.d.ts bundled with typescript (program.isSourceFileDefaultLibrary).
   * Map/RegExp/Promise recognition needs declaration provenance: the name
   * alone proves nothing (a user's own `interface Map` maps as a record). */
  isStdlibFile: (sf: ts.SourceFile) => boolean;
  /** True for an npm package's shipped .d.ts — a declaration file under
   * node_modules that is NOT the standard library (typescript's own lib
   * files live under node_modules too). Types declared there map to jsval
   * under --dynamic: the package's implementation runs in the embedded
   * engine, so its values are island handles. */
  isNpmFile: (sf: ts.SourceFile) => boolean;
  /** True for a DATA property some literal satisfies with a getter: the
   * field carries an accessor slot so both producers share one layout. */
  accessorProducerProp?: (sym: ts.Symbol) => boolean;
  /** True for a PROMISE-typed data property some object literal in this
   * program initializes with `Promise.resolve(null as never)` -- a promise
   * the checker types `Promise<never>` and that nevertheless FULFILS, with
   * `null`, at a slot whose declared payload cannot hold one. The field's
   * payload becomes VOID: node's value there is unrepresentable at the
   * declared type, so the honest slot is one that carries NO payload and
   * refuses every attempt to read one, rather than one that carries a
   * plausible stand-in. Decided over the whole program
   * (Lowerer.nullPayloadPromiseProp) for the same reason
   * accessorProducerProp is -- a shape is interned from the TYPE, long
   * before any producer is seen, and two values of one interface must
   * share a layout. */
  nullPayloadPromiseProp?: (sym: ts.Symbol) => boolean;
  /** The OPTIONAL members a cast in this program reads off a record type that does not declare them: `(store as { destroy?: () => void })
   * .destroy?.()` over a `store: AuthStore` whose interface lacks `destroy`. TypeScript lets the cast through, and the value behind
   * it (a class instance, a wider literal) HAS the member, so the record shape of the source type carries it as an optional slot:
   * the producers that hold it (the class witness, a width copy off a wider literal) then keep it, and the cast reads it back instead
   * of an always-undefined completion. Decided over the whole program (Lowerer.demandedOptionalMembers) because a shape is interned
   * from the TYPE before any cast is seen. Only the source types of such a cast are touched; every other shape is unchanged. */
  demandedOptionalMembers?: (t: ts.Type) => readonly { name: string; type: ts.Type }[] | undefined;
  /** --dynamic: `any` maps to the island handle type (jsval). Off, `any`
   * stays unmapped and the requires-dynamic diagnostic fires per site. */
  dynamic: boolean;
  /** True for files the Lowerer actually compiles (its module order). A
   * class type can reach the entry through the TYPE world alone — a jsdoc
   * `typeof import('./mod')` over a module never imported at value level
   * pulls the file into the ts.Program without ever entering the lowered
   * program, so its classes never register and an object type naming one
   * would ICE the validator. Such instance types stay unmapped (null):
   * callers fence them like any other unsupported type. */
  isProgramFile: (sf: ts.SourceFile) => boolean;
  /** True when a DECLARATION file's values come from a module this build
   * COMPILED — the `.js` beside it is in the lowered set. Resolution hands a
   * compiler the `.d.ts` (the type surface) and leaves the body behind; when
   * the body was picked up too, the declaration is a trustworthy face for
   * values that DO exist in the binary. */
  declFileHasCompiledImpl?: (sf: ts.SourceFile) => boolean;
  /** The program class a declaration-file type's values are instances of
   * (lower-twin-witness.ts), or null. */
  dtsWitnessClass?: (t: ts.Type) => ts.ClassDeclaration | ts.FunctionDeclaration | null;
  /** The instance type of a constructor function a declaration-file class is paired
   * with through `export =` (lower-twin-witness.ts), or null. */
  pairedProtoInstance?: (decl: ts.FunctionDeclaration) => IrType | null;
  /** The COMPILED twin's class behind a class declared in a declaration file
   * (`export declare class Box` beside the `class Box` the `.js` twin
   * defines), or null. The declaration keeps the type surface; the twin's
   * class IS the class the binary holds, so both halves are ONE class: the
   * instance type, the static side, construction, methods and `instanceof`
   * all answer for the twin's declaration. */
  declTwinClassDecl?: (d: ts.ClassDeclaration) => ts.ClassDeclaration | null;
}


/** lower-calls.ts's bodyReadsArguments, duplicated here (types.ts must not
 * import from lowering/ — that edge is a module cycle): does the function's
 * OWN body read `arguments`? Nested plain functions/methods own theirs
 * (skipped); arrows see the enclosing one (descended). */
function bodyReadsArgumentsLocal(fn: { body?: ts.Node | undefined }): boolean {
  let found = false;
  if (fn.body === undefined) return false;
  // Iterative walk (walkPreorder): function bodies can hold pathologically
  // deep expression chains that a recursive visit would die on.
  ts.walkPreorder(fn.body, (n) => {
    if (ts.isIdentifier(n) && n.text === "arguments" && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      found = true;
      return "stop";
    }
    if ((ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && (n as unknown) !== fn) {
      return "skip"; // own `arguments` scope
    }
    return undefined;
  });
  return found;
}

/** A generator type's normalized value channels (Generator<T, TReturn,
 * TNext> and the IteratorResult alias share this):
 * - yield: `never` (a generator that never yields) rides the VOID
 *   sentinel; any/unknown ride dyn; undefined-only yields have no C value
 *   form (null); else the mapped type.
 * - return: void/undefined/never carry no value (VOID — the done-value is
 *   the undefined arm); any/unknown are DEFAULTS (`Generator<number>` is
 *   Generator<number, any, any>), and a defaulted return channel means
 *   "no modeled return value" — VOID, not dyn (a dyn return channel would
 *   force the yield channel dyn too; bodies that `return v` under a
 *   defaulted TReturn keep their fence at the return site).
 * - next: void/undefined/never mean valueless resumes (the undefined
 *   unit); any/unknown ride dyn; else the mapped type (`.next(v)` then
 *   requires its argument — fenced at the call site).
 * Mixed dyn/concrete value channels stay unmapped (the shared result
 * record's value slot is one representation). */
/** The generator types a program GATED into the dyn done-value representation: `G:<generator type>` for the declared
 * type of a generator whose body returns a value under TReturn any/unknown, and `R:<yield type>` for the matching
 * IteratorResult<Y, any>. Set once per lowering (Lowerer.run), before any type is mapped; empty means no generator in the
 * program changes. */
let genGateKeys: ReadonlySet<string> = new Set();
export function setGenGateKeys(keys: ReadonlySet<string>): void {
  genGateKeys = keys;
}
function genGateHit(kind: "G" | "R", typeText: string): boolean {
  return genGateKeys.size > 0 && genGateKeys.has(`${kind}:${typeText}`);
}
/** `AsyncIterable<T> | Iterable<U>`, U being T or Promise<T>: the value `for await` consumes through whichever protocol it has. It is a union of the
 * representations a value of those types can have here: an array (which is what Iterable<U> maps to), a live sync generator, an async generator.
 * The generator channels are the lib's defaults for both interfaces (TReturn unused, TNext any). Null for every other union. */
function iterableSourceUnion(parts: readonly ts.Type[], ctx: TypeMapperCtx): IrType | null {
  const units: IrType[] = [];
  let asyncArg: ts.Type | undefined;
  let syncArg: ts.Type | undefined;
  for (const part of parts) {
    if (part.flags & ts.TypeFlags.Undefined) units.push(UNDEFINED_T);
    else if (part.flags & ts.TypeFlags.Null) units.push(NULL_T);
    else {
      const sym = part.getSymbol();
      if (sym === undefined || (sym.name !== "AsyncIterable" && sym.name !== "Iterable")) return null;
      const stdlib = ctx.checker.declarationsOf(sym).some((d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()));
      const arg = ctx.checker.getTypeArguments(part as ts.TypeReference)[0];
      if (!stdlib || arg === undefined) return null;
      if (sym.name === "AsyncIterable") {
        if (asyncArg !== undefined) return null;
        asyncArg = arg;
      } else {
        if (syncArg !== undefined) return null;
        syncArg = arg;
      }
    }
  }
  if (asyncArg === undefined || syncArg === undefined) return null;
  const t = mapType(asyncArg, ctx);
  const u = mapType(syncArg, ctx);
  if (!t || !u || t.kind === "void" || u.kind === "void" || isUnitType(t) || isUnitType(u)) return null;
  if (!typeEquals(u, t) && !(u.kind === "promise" && typeEquals(u.inner, t))) return null;
  if (!genResultRecord(t, VOID, ctx.shapes, ctx.unions) || !genResultRecord(u, VOID, ctx.shapes, ctx.unions)) return null;
  const arms: IrType[] = [
    arrayOf(u),
    { kind: "generator", yieldT: u, retT: VOID, nextT: DYN },
    { kind: "asyncGenerator", yieldT: t, retT: VOID, nextT: DYN },
    ...units,
  ];
  return { kind: "union", unionId: ctx.unions.intern(arms) };
}

function genChannels(
  yieldTs: ts.Type | undefined,
  retTs: ts.Type | undefined,
  nextTs: ts.Type | undefined,
  ctx: TypeMapperCtx,
  dynRet = false,
): { yieldT: IrType; retT: IrType; nextT: IrType } | null {
  if (!yieldTs) return null;
  const UNITISH = ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never;
  const ANYISH = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  // A generator type whose TReturn is any/unknown and whose done value is observed (a body somewhere returns one): the
  // done value has no static form, so BOTH channels are checked-dynamic and the result record's value slot is dyn
  // (genGateKeys). Only the types the program gated take this arm; every other generator type maps as before.
  if (dynRet && retTs !== undefined && (retTs.flags & ANYISH) !== 0) {
    const nt = nextTs === undefined || nextTs.flags & UNITISH
      ? UNDEFINED_T
      : nextTs.flags & ANYISH ? DYN : mapType(nextTs, ctx);
    if (!nt || nt.kind === "void" || nt.kind === "nullT") return null;
    return { yieldT: DYN, retT: DYN, nextT: nt };
  }
  let yieldT: IrType | null;
  if (yieldTs.flags & ts.TypeFlags.Never) yieldT = VOID;
  else if (yieldTs.flags & ANYISH) yieldT = DYN;
  else {
    yieldT = mapType(yieldTs, ctx);
    if (yieldT?.kind === "void" || (yieldT && isUnitType(yieldT))) yieldT = null;
  }
  if (!yieldT) return null;
  const retT = retTs === undefined || retTs.flags & (UNITISH | ANYISH)
    ? VOID
    : mapType(retTs, ctx);
  if (!retT || (retT.kind !== "void" && isUnitType(retT))) return null;
  const nextT = nextTs === undefined || nextTs.flags & UNITISH
    ? UNDEFINED_T
    : nextTs.flags & ANYISH ? DYN : mapType(nextTs, ctx);
  if (!nextT || nextT.kind === "void" || nextT.kind === "nullT") return null;
  const dynMix =
    (yieldT.kind === "dyn" && retT.kind !== "dyn" && retT.kind !== "void") ||
    (retT.kind === "dyn" && yieldT.kind !== "dyn" && yieldT.kind !== "void");
  if (dynMix) return null;
  return { yieldT, retT, nextT };
}

/** SELF-REFERENTIAL types recurse through mapType with no structural floor:
 * `function somefn() { return somefn; }` maps the return type by mapping the
 * function's own type again (the 15-stack-overflow-self-return signature),
 * and `new.target` in a class-field function expression builds the same
 * loop through the containing class. Legitimate types bottom out fast —
 * anything this deep is cyclic (or pathological), and unmappable (null) is
 * the honest answer: every call site already owns a fence or checked-dyn
 * fallback for it. */
const MAP_TYPE_MAX_DEPTH = 64;
let mapTypeDepth = 0;
/** Bumped whenever mapType resolves a type through CONTEXT-SENSITIVE hooks
 * (a generic body's type parameter, a mixin instantiation) — mappings that
 * make the same ts.Type answer differently across instantiation contexts.
 * The recursive-shape machinery keys shape identity by checker type, which
 * is sound only for context-FREE mappings: a recursive frame that observes
 * a bump between entry and exit stays fenced (recursive generic-open types
 * stay fenced instead of interning a per-context-wrong shape). */
let contextResolutions = 0;

/** Context sensitivity the MEMO must see but the recursive-shape fencing must
 * not. Two answers depend on the current instantiation without contextResolutions
 * moving, and both were measured leaking wrong cache hits (a generic class
 * instantiated at two record types compiled its second instantiation against the
 * first one's fields):
 *
 *   - a type PARAMETER whose binding is absent. The bump below lives inside
 *     `if (bound)`, so "no binding yet" — collection running before the
 *     instantiation exists — records `null` as if it were context-free, and the
 *     later bound answer never displaces it.
 *   - a generic class's INSTANCE type, which genericClassInstance resolves to
 *     whichever instantiation is current (monomorphization by flow).
 *
 * Kept apart from contextResolutions on purpose: that counter also drives the
 * recursive-shape fence, where an extra bump means an extra FENCE — a new
 * blocker, not a slower cache. This one only ever costs a cache miss. */
let memoSensitivity = 0;

/** SCRIPTC_FLATTEN_WHY probe: how many union frames have spliced a nested
 * union arm in (mapTypeInner's union rule). The trace line carries the
 * running count, so the LAST line of a run is the total — read in the same
 * run as the result, because "nothing changed" and "the branch never ran"
 * are otherwise indistinguishable. */
let unionArmFlattens = 0;

/** SCRIPTC_VOIDUNION_WHY probe: how many types mapped through the
 * valueless-union rule (`void | undefined` IS the standalone void mapping).
 * Same discipline as the flatten counter — the running count rides the trace
 * line so a run can tell "nothing changed" from "the branch never ran". */
let voidUnionMappings = 0;

/** Context-FREE mapping results, keyed by checker-type identity.
 *
 * The checker is a separate process: every property read, signature query and
 * declaration walk mapType performs is a round trip. The same ts.Type is mapped
 * again at every site that mentions it, so a large dependency turns into
 * millions of redundant crossings — measured at ~29 CPU-minutes across the two
 * processes for one entry file, with neither side saturated (each waiting on
 * the other).
 *
 * Only context-FREE results are cached, and a frame qualifies only when BOTH
 * sensitivity counters stand still across it: contextResolutions (already
 * tracked for the recursive-shape fence) plus memoSensitivity (the two answers
 * above it, which move with the instantiation without moving that fence).
 * A frame neither counter moved for produced an answer depending on nothing but
 * the type, which is exactly the condition for reusing it. The registries are
 * per-run, so the cache is too.
 *
 * SCRIPTC_MEMO_AUDIT recomputes on every hit and reports answers that differ —
 * the check that found both leaks. It compares the mapped ANSWER, not the
 * type's rendering: a type parameter renders identically under every
 * instantiation, so a typeToString probe is blind to precisely this bug.
 * SCRIPTC_NO_MEMO bypasses the cache entirely, for A/B against it. */
const mapTypeMemo = new WeakMap<ts.Type, Map<string, { ctx: TypeMapperCtx; result: IrType | null }>>();

/** SCRIPTC_NO_MEMO / SCRIPTC_MEMO_AUDIT, read once instead of on every mapType call: `process.env` is a getenv through a C++ interceptor, and
 * mapType runs millions of times per build (it measured 9% of the lowerer's own CPU on a one-file profile). The two flags are read at module
 * load and re-read by refreshMapTypeEnv(), which lowerToIr calls on entry and which the one in-process writer of them (the DYNWHY
 * diagnostic, lowerer.ts) calls after each write, so the cached values always equal what a per-call read would answer. */
let mapTypeMemoOff = false;
let mapTypeMemoAudit = false;
export function refreshMapTypeEnv(): void {
  mapTypeMemoOff = !!process.env.SCRIPTC_NO_MEMO;
  mapTypeMemoAudit = !!process.env.SCRIPTC_MEMO_AUDIT;
}
refreshMapTypeEnv();

/** ONE SLOT PER MAPPING MODE, not one slot per type.
 *
 * memoUsableUnder already names the three mode flags as things that must
 * agree before a stored answer may be reused, because they gate whole rules
 * and can decline without moving a sensitivity counter. What the single-slot
 * map did with that was throw the answer away: a frame under one mode
 * OVERWROTE the entry a frame under another had just stored, and the next
 * frame under the first mode found an entry it had to refuse.
 *
 * Measured on zapo-rest's frontend, that is 251,221 refused entries - hits
 * the existing rule already considered legitimate and the storage shape
 * could not keep. Keying the slot by the same three flags keeps them.
 *
 * THIS WIDENS NOTHING. memoUsableUnder still runs on every hit, so a wrong
 * key can only cost a recomputation, never produce a reused answer the old
 * predicate would have rejected. The sensitivity guard below - the one that
 * decides whether an answer may be STORED at all, and the one whose two
 * leaks are named above - is untouched. `undefined` and `false` get different
 * characters because memoUsableUnder compares them with ===. */
function memoModeKey(ctx: TypeMapperCtx): string {
  const f = (v: boolean | undefined): string => (v === undefined ? "u" : v ? "t" : "f");
  return f(ctx.dynamic) + f(ctx.indexUnionOk) + f(ctx.restTupleFromErasure) + f(ctx.unionArmAnyReturn) + f(ctx.declMember) + f(ctx.anyDyn);
}

/* ── SCRIPTC_SPEC_AUDIT ────────────────────────────────────────────────────
 * What a failed speculative attempt leaves behind, per attempt, on a real
 * program. This is the instrument that found the five leaks the retraction
 * had; it stays because four of the five are invariants no unit test can
 * observe at zapo's scale, and a dial that can report "nothing" is the only
 * way to tell "still clean" from "never ran".
 *
 * `memoRefs` is the one column that is EXPECTED to be non-zero: it counts the
 * answers mapType cached during the descent that name ids the attempt minted.
 * The memo is a WeakMap — unenumerable, therefore unpurgeable — so those
 * references cannot be retracted, which is exactly why the retraction no
 * longer truncates and the ids stay spent. Every other column is a leak and
 * must read empty.
 *
 * Off, it costs one boolean per memo store. On, the store log is bounded to
 * the open attempt: nothing is recorded outside a speculative ctx, and each
 * report clears what it read. */
const specAuditOn = process.env["SCRIPTC_SPEC_AUDIT"] !== undefined;
const specAuditLog: { key: string; shapeIds: string[]; unionIds: string[]; sr: ShapeRegistry; ur: UnionRegistry }[] = [];
function collectIds(t: IrType, unions: UnionRegistry, shapes: ShapeRegistry, sOut: Set<string>, uOut: Set<string>): void {
  switch (t.kind) {
    case "union": {
      if (uOut.has(t.unionId)) return;
      uOut.add(t.unionId);
      for (const arm of unions.get(t.unionId)?.arms ?? []) collectIds(arm, unions, shapes, sOut, uOut);
      return;
    }
    case "record": {
      if (sOut.has(t.shapeId)) return;
      sOut.add(t.shapeId);
      const sh = shapes.get(t.shapeId);
      for (const f of sh?.fields ?? []) collectIds(f.type, unions, shapes, sOut, uOut);
      if (sh?.indexValue) collectIds(sh.indexValue, unions, shapes, sOut, uOut);
      return;
    }
    case "array": collectIds(t.elem, unions, shapes, sOut, uOut); return;
    case "func": {
      for (const q of t.params) collectIds(q, unions, shapes, sOut, uOut);
      collectIds(t.ret, unions, shapes, sOut, uOut);
      return;
    }
    default: return;
  }
}
function specAuditRecordStore(type: ts.Type, result: IrType | null, ctx: TypeMapperCtx): void {
  if (!specAuditOn || result === null) return;
  // Only while an attempt is OPEN, asked of the registries rather than of the
  // ctx. A ctx-flag filter reads plausibly and is wrong: constraintErasedCtx
  // maps its constraints under the ORIGINAL ctx, so exactly the stores that
  // the constraint-erasure site is about would go unrecorded — the column
  // would read 0 on the very program that motivated it.
  if (!ctx.shapes.speculating() && !ctx.unions.speculating()) return;
  const sOut = new Set<string>();
  const uOut = new Set<string>();
  collectIds(result, ctx.unions, ctx.shapes, sOut, uOut);
  if (sOut.size === 0 && uOut.size === 0) return;
  specAuditLog.push({
    key: ctx.checker.typeToString(type).slice(0, 60),
    shapeIds: [...sOut],
    unionIds: [...uOut],
    sr: ctx.shapes,
    ur: ctx.unions,
  });
}
function idNum(id: string): number { return Number(id.slice(1)); }
/** Reports what a rollback to (sMark,uMark) leaves behind. */
export function specAuditReport(
  tag: string,
  unions: UnionRegistry,
  shapes: ShapeRegistry,
  sMark: number,
  uMark: number,
  before: { s: ReturnType<ShapeRegistry["auditState"]>; u: ReturnType<UnionRegistry["auditState"]>; log: number },
): void {
  if (!specAuditOn) return;
  let memoAlias = 0;
  let example = "";
  // Only entries this ATTEMPT stored, against THESE registries: the log and
  // the memo outlive a single Lowerer (the discovery pass has its own
  // registries), and an id number from another pass means nothing here.
  for (let i = before.log; i < specAuditLog.length; i++) {
    const e = specAuditLog[i]!;
    if (e.sr !== shapes || e.ur !== unions) continue;
    const bad = e.shapeIds.find((x) => idNum(x) >= sMark) ?? e.unionIds.find((x) => idNum(x) >= uMark);
    if (bad !== undefined) {
      memoAlias++;
      if (example === "") example = `${e.key} -> ${bad}`;
    }
  }
  const after = { s: shapes.auditState(), u: unions.auditState() };
  const grantedLeak = after.s.granted.filter((x) => idNum(x) >= sMark);
  // Side tables the rollback DOES reach only for dropped ids: a change to a
  // PRE-mark id survives the rollback permanently.
  const beforeP = new Set(before.u.poisoned);
  const poisonLeak = after.u.poisoned.filter((x) => idNum(x) < uMark && !beforeP.has(x));
  const beforeL = new Set(before.u.litsErased);
  const litsLeak = after.u.litsErased.filter((x) => idNum(x) < uMark && !beforeL.has(x));
  const afterSP = new Set(after.s.pending);
  const shapeFinal = before.s.pending.filter((x) => idNum(x) < sMark && !afterSP.has(x));
  const afterUP = new Set(after.u.pending);
  const unionFinal = before.u.pending.filter((x) => idNum(x) < uMark && !afterUP.has(x));
  specAuditLog.length = 0;
  if (memoAlias === 0 && grantedLeak.length === 0 && poisonLeak.length === 0 && litsLeak.length === 0
      && shapeFinal.length === 0 && unionFinal.length === 0) {
    return;
  }
  console.error(
    `[specleak] ${tag} shapes ${sMark}->${after.s.len} unions ${uMark}->${after.u.len}`
    + ` memoRefs=${memoAlias}${example ? ` (${example})` : ""}`
    + ` granted=${grantedLeak.length}`
    + ` poison=${poisonLeak.join(",")} lits=${litsLeak.join(",")}`
    + ` shapeFinalized=${shapeFinal.join(",")} unionFinalized=${unionFinal.join(",")}`,
  );
}

/** Whether a cached answer may be READ under this context.
 *
 * What the entry needs is the guarantee the store side already established:
 * the frame that produced it consulted nothing but the type, since neither
 * sensitivity counter moved across it. The RESOLVERS — the whole reason a
 * derived context exists — therefore cannot matter to it, and demanding the
 * same context OBJECT throws away every hit for no soundness gained. What
 * must still agree is what a context-free frame can nonetheless read: the
 * REGISTRIES the answer's ids point into (per run, so this is the run check
 * the identity test was really performing), and the mapping-MODE flags,
 * which gate whole rules and can decline without bumping a counter on the
 * way out.
 *
 * `speculative` is deliberately absent: it decides only whether a refusal is
 * WRITTEN, never what any answer is.
 *
 * A derived context is minted fresh at every generic-member attempt and at
 * every constraint erasure, so under the identity test those walks were
 * unmemoizable by construction — each one re-crossed the checker for the
 * whole member type graph. */
function memoUsableUnder(entry: TypeMapperCtx, ctx: TypeMapperCtx): boolean {
  return (
    entry === ctx ||
    (entry.unions === ctx.unions &&
      entry.shapes === ctx.shapes &&
      entry.checker === ctx.checker &&
      entry.dynamic === ctx.dynamic &&
      entry.indexUnionOk === ctx.indexUnionOk &&
      entry.restTupleFromErasure === ctx.restTupleFromErasure &&
      entry.unionArmAnyReturn === ctx.unionArmAnyReturn &&
      entry.declMember === ctx.declMember &&
      entry.anyDyn === ctx.anyDyn)
  );
}

/* MEASUREMENT ONLY (block jsredund): the mapTypeMemo's own hit/miss split.
 * A memo's VALUE is its hit rate and a memo's HEADROOM is how often a stored
 * answer is present but declined; neither is visible from outside. Inert
 * unless a --require preload installed the sink. */
const redundNote = (globalThis as { __REDUND_NOTE__?: (op: string, key?: unknown) => void })
  .__REDUND_NOTE__;

/** Unions whose dyn-array probe is on the stack (see the probe in mapTypeInner's union rule). */
const dynArrayProbing = new Set<ts.Type>();

/** Set once per program load (program.ts): true when some TypeScript source
 * writes an untyped `new WeakMap()`. Only then does the untyped table shape
 * (WeakMap<WeakKey, any>) and the class-instance / any-valued shapes that go
 * with it get the weak representation. In every other program the mapping is
 * exactly the base one, so JavaScript's own `new WeakMap()` (typed the same
 * way by the checker) keeps its dyn-flavoured route. */
let tsUntypedWeakAdmission = false;
export function tsUntypedWeakAdmissionOn(): boolean {
  return tsUntypedWeakAdmission;
}
export function setTsUntypedWeakAdmission(on: boolean): void {
  tsUntypedWeakAdmission = on;
}
export function programHasTsUntypedWeakNew(program: ts.Program): boolean {
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || /\.(m|c)?jsx?$/.test(sf.fileName)) continue;
    if (/new\s+WeakMap\s*\(\s*\)/.test(sf.text)) return true;
  }
  return false;
}

/** The weak table a `WeakMap<K, V>` lowers to, or null (refused or strong).
 * `mapOne` maps one type argument. With no admission flag, or for any shape
 * that is not the untyped / any-valued one, this is the base predicate
 * verbatim. The untyped shape is `WeakKey` keys or `any` values; under the
 * flag it also admits class-instance keys and dyn values (the refused
 * shapes). A class-instance key with a concrete value stays on the strong
 * Map it always rode. */
export function admitWeakTableIr(
  checker: ts.TypeChecker,
  keyTs: ts.Type,
  valTs: ts.Type,
  mapOne: (t: ts.Type) => IrType | null,
): { key: IrType; value: IrType } | null {
  const keyIsWeakKey = checker.typeToString(keyTs) === "WeakKey";
  const valIsAny = (valTs.flags & ts.TypeFlags.Any) !== 0;
  if (tsUntypedWeakAdmission && (keyIsWeakKey || valIsAny)) {
    const key = keyIsWeakKey ? DYN : mapOne(keyTs);
    const value = valIsAny ? DYN : mapOne(valTs);
    if (key && isSupportedWeakKey(key) && value && isSupportedWeakValue(value)) {
      return { key, value };
    }
    return null;
  }
  const key = mapOne(keyTs);
  const value = mapOne(valTs);
  if (key && (key.kind === "bytes" || key.kind === "array" || key.kind === "dyn") && value &&
      isSupportedMapValue(value) && isRefCounted(value)) {
    return { key, value };
  }
  return null;
}

/* AN OBJECT THAT TAKES `Object.defineProperty`. A record has no per-property attributes, so an interface whose values are
 * defineProperty's target (socks-proxy-agent hides `userId` and `password` from enumeration this way) is checked-dynamic
 * everywhere: one object, the same properties and attributes wherever it travels. A record copy of it would make the
 * hidden members enumerable again. Keyed by the declaration; decided on the final load.
 *
 * Only a DATA shape: an interface with methods, or one that extends a class (`interface Client extends ClientImpl`, the
 * class instance under its public face), stays what it was - untyped, its `client.emit.bind(client)` has no body to name. */
let definedOn: ReadonlySet<ts.Node> = new Set();

function shapeDeclarationOf(checker: ts.TypeChecker, type: ts.Type): ts.Node | undefined {
  const symbol = type.getSymbol();
  if (symbol === undefined || !(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral))) return undefined;
  return checker.declarationsOf(symbol).find((d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d));
}

/* A JAVASCRIPT LITERAL'S MEMBER A LATER WRITE FILLS WITH ANYTHING. `const r = { host: name(), port }` types `host` as a
 * string, and `r.host = options.ipaddress` then stores whatever that untyped value is - `undefined` included, with no error.
 * Such a member is checked-dynamic. Keyed by the property's declaration in the literal. */
let writtenUntyped: ReadonlySet<ts.Node> = new Set();

export function scanDefinePropertyShapes(program: ts.Program, isStdlibFile: (sf: ts.SourceFile) => boolean): void {
  const found = new Set<ts.Node>();
  const written = new Set<ts.Node>();
  let checker: ts.TypeChecker | null = null;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !/\.[cm]?jsx?$/.test(sf.fileName)) continue;
    ts.walkPreorder(sf, (node) => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
        checker ??= program.getTypeChecker();
        const symbol = checker.getSymbolAtLocation(node.left.name);
        const literal = symbol === undefined ? [] : checker.declarationsOf(symbol).filter((d) =>
          (ts.isPropertyAssignment(d) || ts.isShorthandPropertyAssignment(d)) && /\.[cm]?jsx?$/.test(d.getSourceFile().fileName));
        if (literal.length !== 0 && checker.getTypeAtLocation(node.right).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
          for (const d of literal) written.add(d);
        }
      }
    });
  }
  writtenUntyped = written;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !/\.[cm]?tsx?$/.test(sf.fileName) || !sf.text.includes("defineProperty")) continue;
    ts.walkPreorder(sf, (node) => {
      if (ts.isCallExpression(node) && node.arguments.length === 3 && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "defineProperty" && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Object") {
        checker ??= program.getTypeChecker();
        const type = checker.getNonNullableType(checker.getTypeAtLocation(node.arguments[0]!));
        const declaration = shapeDeclarationOf(checker, type);
        if (declaration !== undefined && !isStdlibFile(declaration.getSourceFile()) &&
          checker.getCallSignatures(type).length === 0 && checker.getConstructSignatures(type).length === 0 &&
          isDataShape(checker, type)) found.add(declaration);
      }
    });
  }
  definedOn = found;
}

function isDataShape(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.getSymbol()!.flags & ts.SymbolFlags.Class) return false;
  return checker.getPropertiesOfType(type).every((property) => !(property.flags & ts.SymbolFlags.Method) &&
    !checker.declarationsOf(property).some((d) => (ts.isClassDeclaration(d.parent) || ts.isClassExpression(d.parent))));
}

export function mapType(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  if (definedOn.size !== 0) {
    const declaration = shapeDeclarationOf(ctx.checker, type);
    if (declaration !== undefined && definedOn.has(declaration)) return DYN;
  }
  if (mapTypeDepth >= MAP_TYPE_MAX_DEPTH) return null;
  const slots = mapTypeMemoOff ? undefined : mapTypeMemo.get(type);
  const hit = slots?.get(memoModeKey(ctx));
  if (redundNote) {
    const tid = (type as unknown as { id?: number }).id;
    redundNote("mapType.call", tid);
    if (hit === undefined) redundNote("mapType.absent", tid);
    else if (memoUsableUnder(hit.ctx, ctx)) redundNote("mapType.hit", tid);
    else redundNote("mapType.declined", tid);
  }
  // Same run, same registries, same mapping mode: see memoUsableUnder.
  if (hit !== undefined && memoUsableUnder(hit.ctx, ctx)) {
    if (mapTypeMemoAudit) {
      // Recompute and compare the ANSWER, not the type's rendering: a type
      // parameter renders the same under every instantiation, so comparing
      // typeToString cannot see the unsoundness we are hunting.
      mapTypeDepth++;
      let fresh: IrType | null = null;
      try { fresh = mapTypeInner(type, ctx); } finally { mapTypeDepth--; }
      const a = hit.result ? typeKey(hit.result) : "<null>";
      const b = fresh ? typeKey(fresh) : "<null>";
      if (a !== b) {
        console.error(`MEMOBAD ${ctx.checker.typeToString(type)} cached=${a.slice(0, 70)} fresh=${b.slice(0, 70)}`);
      }
    }
    return hit.result;
  }
  mapTypeDepth++;
  const sensitivityAtEntry = contextResolutions;
  const memoSensitivityAtEntry = memoSensitivity;
  try {
    // Asked first: a refused ordinary attempt leaves half-built recursive shapes behind.
    const result = (type.isIntersectionType() ? mapDeclaredRefinement(type, ctx) : null) ?? mapTypeInner(type, ctx);
    if (result === null && type.isIntersectionType() && process.env["SCRIPTC_ISECT_WHY"] !== undefined) {
      isectWhy(type, ctx);
    }
    // A REFUSAL reached under a constraint-erased attempt is not the type's
    // own answer — the attempt walks places the ordinary mapping never
    // does, and caching its null hands that verdict to the legitimate
    // mapping that comes later. Successes still cache: they are the type's
    // answer either way.
    const speculativeRefusal = result === null && (ctx.restTupleFromErasure === true || ctx.speculative === true);
    if (redundNote) {
      const tid = (type as unknown as { id?: number }).id;
      if (speculativeRefusal) redundNote("mapType.nostore.speculative", tid);
      else if (contextResolutions !== sensitivityAtEntry) redundNote("mapType.nostore.contextRes", tid);
      else if (memoSensitivity !== memoSensitivityAtEntry) redundNote("mapType.nostore.memoSens", tid);
      else redundNote("mapType.stored", tid);
    }
    if (
      !speculativeRefusal &&
      contextResolutions === sensitivityAtEntry &&
      memoSensitivity === memoSensitivityAtEntry
    ) {
      let bucket = mapTypeMemo.get(type);
      if (bucket === undefined) {
        bucket = new Map<string, { ctx: TypeMapperCtx; result: IrType | null }>();
        mapTypeMemo.set(type, bucket);
      }
      bucket.set(memoModeKey(ctx), { ctx, result });
      specAuditRecordStore(type, result, ctx);
    }
    return result;
  } finally {
    mapTypeDepth--;
  }
}

/** True when a class expression can NEVER register a lowering: one
 * enclosed by a function-like body or a class static block mints a
 * DISTINCT class per evaluation, which lowerClassExpressionInfo always
 * fences. Its instance/static types must stay UNMAPPED — an object type
 * naming a struct that will never be emitted is the invalid-C escape
 * family (every SITE using the value already carries its own fence). */
function classExprNeverRegisters(decl: ts.ClassLikeDeclaration): boolean {
  if (!ts.isClassExpression(decl)) return false;
  for (let p: ts.Node = decl.parent; !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isClassStaticBlockDeclaration(p)) return true;
  }
  return false;
}

/** The INSTANCE type of the program class an interface merely RE-TYPES, or
 * null. See the call site for the shape and why it is the class.
 *
 * Deliberately narrow, because each condition is what keeps the answer
 * sound rather than merely convenient:
 *
 *  - every declaration of the symbol is an interface (a merged VALUE would
 *    make the name mean something else too),
 *  - they agree on ONE `extends`, naming a program class by bare identifier
 *    with NO type arguments (`extends Base<T>` would need the instantiated
 *    base, not the declared one, and the interface's own type parameters
 *    could then reach the runtime shape),
 *  - the interface adds no call/construct/index signature, and
 *  - EVERY member it declares already exists on the class. A member the
 *    class does not have would be a real widening: the published type
 *    would promise something no instance carries. */
function interfaceRetypingClassInstance(
  checker: TypeMapperCtx["checker"],
  iface: ts.Type,
  sym: ts.Symbol | undefined,
  ctx: TypeMapperCtx,
): ts.Type | null {
  if (!sym) return null;
  // SCRIPTC_RETYPE_TRACE: one line per refusal, naming the condition. The
  // shape has many ways to not-quite-match and the diagnostic only says
  // "record", so the reason has to be observable.
  const trace = process.env["SCRIPTC_RETYPE_TRACE"] ? (why: string) => {
    process.stderr.write(`RETYPE ${checker.typeToString(iface)}: ${why}\n`);
    return null;
  } : () => null;
  if (process.env["SCRIPTC_RETYPE_TRACE"]) process.stderr.write(`RETYPE-IN ${checker.typeToString(iface)}\n`);
  const decls = checker.declarationsOf(sym);
  // A CLASS merged under the name means the type already IS a class type —
  // the ordinary class path below owns that, and must not be pre-empted.
  if (decls.some((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d))) return trace("merged class");
  // The published shape merges the interface with the `const C = Impl as
  // unknown as CCtor` VALUE declaration. Only the interface declarations
  // matter here: in TYPE position the name always means the interface (a
  // const contributes a type only through `typeof`), so the value side
  // cannot change what this type maps to.
  const ifaces = decls.filter((d) => ts.isInterfaceDeclaration(d));
  if (ifaces.length === 0) return trace("no interface declaration");

  let baseSym: ts.Symbol | undefined;
  for (const d of ifaces) {
    const clauses = d.heritageClauses ?? [];
    if (clauses.length !== 1) return trace(`heritage clauses = ${clauses.length}`);
    const clause = clauses[0]!;
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword || clause.types.length !== 1) return trace("not a single extends");
    const ref = clause.types[0]!;
    if (ref.typeArguments !== undefined) return trace("base has type arguments");
    if (!ts.isIdentifier(ref.expression)) return trace("base is not a bare identifier");
    const s = checker.getSymbolAtLocation(ref.expression);
    if (!s) return trace("base identifier has no symbol");
    if (baseSym !== undefined && baseSym !== s) return trace("declarations disagree on base");
    baseSym = s;
  }
  if (baseSym === undefined) return trace("no base symbol");

  const baseDecl = checker.valueDeclarationOf(baseSym);
  if (
    baseDecl === undefined ||
    !(ts.isClassDeclaration(baseDecl) || ts.isClassExpression(baseDecl)) ||
    baseDecl.getSourceFile().isDeclarationFile ||
    !ctx.isProgramFile(baseDecl.getSourceFile())
  ) {
    return null;
  }

  const baseInstance = checker.getDeclaredTypeOfSymbol(baseSym);
  // Compared on the TYPE side rather than by walking declaration members:
  // the instantiated interface is what is being mapped, and inherited
  // members trivially pass (they came from the class), so anything the
  // check rejects is genuinely ADDED.
  // Both sides enumerated the SAME way, and compared as name sets. A
  // by-name getPropertyOfType lookup would work for ordinary members and
  // silently fail for SYMBOL-keyed ones (they enumerate under a mangled
  // `__@sym@id` name that no lookup resolves), so a class inheriting one —
  // every EventEmitter subclass inherits captureRejectionSymbol — would
  // look like it were being widened by an interface that adds nothing.
  const baseNames = new Set(checker.getPropertiesOfType(baseInstance).map((p) => p.name));
  for (const p of checker.getPropertiesOfType(iface)) {
    if (!baseNames.has(p.name)) return trace(`added member ${p.name}`);
  }
  if (checker.getCallSignatures(iface).length > checker.getCallSignatures(baseInstance).length) return null;
  if (checker.getConstructSignatures(iface).length > checker.getConstructSignatures(baseInstance).length) {
    return null;
  }
  if (checker.getIndexInfosOfType(iface).length > checker.getIndexInfosOfType(baseInstance).length) return null;
  if (process.env["SCRIPTC_RETYPE_TRACE"]) {
    process.stderr.write(`RETYPE-OK ${checker.typeToString(iface)} -> ${checker.typeToString(baseInstance)}\n`);
  }
  return baseInstance;
}

/** True when `t` is a type parameter bound (through the instantiation) to `any`, or a union of
 * such parameters beside undefined. Plain `any` is NOT this case. */
function elemViaTypeParamAny(t: ts.Type, ctx: TypeMapperCtx): boolean {
  const bound = (x: ts.Type): boolean => {
    if ((x.flags & ts.TypeFlags.TypeParameter) === 0) return false;
    const b = ctx.resolveTypeParamTs?.(x) ?? null;
    return b !== null && (b.flags & ts.TypeFlags.Any) !== 0;
  };
  if (bound(t)) return true;
  if (!t.isUnionType()) return false;
  const parts = ts.constituentTypes(t).filter((c) => (c.flags & ts.TypeFlags.Undefined) === 0);
  return parts.length > 0 && parts.every(bound);
}

/** @types/node's (and the fallback's) net / tls CONNECT-OPTION interfaces. A value typed by one is the
 * checked-dynamic object, not a record: net.connect / tls.connect read whatever keys it carries, a program may
 * leave one absent, set it to undefined, delete it or add its own, and a fixed shape keeps none of that (and its
 * entry from a run-time object threw on values Node accepts). http / https RequestOptions and AgentOptions are
 * NOT in the set, although @types/node builds some of them from these. */
export const NODE_CONNECT_OPTION_INTERFACES: ReadonlyMap<string, "net" | "tls"> = new Map([
  ["SocketConstructorOpts", "net"],
  ["TcpSocketConnectOpts", "net"],
  ["IpcSocketConnectOpts", "net"],
  ["TcpNetConnectOpts", "net"],
  ["IpcNetConnectOpts", "net"],
  ["ConnectionOptions", "tls"],
]);

/** Primitives, literals, units and unions of those: a member the dynamic object carries without loss. */
function isPlainDataType(t: ts.Type): boolean {
  if (t.isUnionType()) return ts.constituentTypes(t).every(isPlainDataType);
  const plain = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  return (t.flags & plain) !== 0;
}

/** A member a program adds to Node's connect options that leaves them Node's object: an optional plain member, a
 * literal tag (`secureEndpoint: false`), or a Node member declared again. A required data member of its own, a
 * function or an object makes the interface the program's record.
 * OPEN: a plain extension with only optional extras, used in a union with a class, is refused (the dynamic object
 * cannot share that union). */
function isAddedOptionMember(m: ts.TypeElement, checker: ts.TypeChecker, isNodeMember: (name: string) => boolean): boolean {
  if (!ts.isPropertySignature(m) || m.type === undefined) return false;
  const t = checker.getTypeAtLocation(m.type);
  if (!isPlainDataType(t)) return false;
  const tag = ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  return m.postfixToken?.kind === ts.SyntaxKind.QuestionToken || (t.flags & (tag | ts.TypeFlags.BooleanLiteral)) !== 0 ||
    ((ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && isNodeMember(m.name.text));
}

/** True for those interfaces as @types/node declares them, the mapped types over them (Partial / Readonly /
 * Required / Pick / Omit, a spread of one), and an interface or intersection over them that adds only what
 * isAddedOptionMember admits (agent-base's `secureEndpoint` / `protocol`). Any other addition (ioredis's
 * RedisOptions) makes it the package's record, not Node's object. */
function isNodeConnectOptions(t: ts.Type, ctx: Pick<TypeMapperCtx, "checker" | "isStdlibFile">, seen: Set<ts.Type> = new Set()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  const { checker } = ctx;
  if (t.flags & ts.TypeFlags.Intersection) return ts.constituentTypes(t).every((p) => isNodeConnectOptions(p, ctx, seen));
  if (!(t.flags & ts.TypeFlags.Object)) return false;
  const alias = t.getAliasSymbol();
  if (alias && (alias.name === "Partial" || alias.name === "Readonly" || alias.name === "Required" || alias.name === "Pick" || alias.name === "Omit")) {
    const arg = t.getAliasTypeArguments()?.[0];
    if (arg !== undefined && checker.declarationsOf(alias).some((d) => ctx.isStdlibFile(d.getSourceFile()))) {
      return isNodeConnectOptions(arg, ctx, seen);
    }
  }
  const symbol = t.getSymbol();
  const declarations = symbol ? checker.declarationsOf(symbol) : [];
  // No interface or class of its own: what a spread of one of these (or a mapped type over it) answers.
  if (!declarations.some((d) => ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d))) return holdsOnlyConnectOptions(t, ctx);
  const module = NODE_CONNECT_OPTION_INTERFACES.get(symbol!.name);
  const interfaces = declarations.filter(ts.isInterfaceDeclaration);
  // Node's own, by where it is declared; what a library declaration extends does not carry it in.
  if (module !== undefined && interfaces.some((d) => ctx.isStdlibFile(d.getSourceFile()) && isDeclaredInAmbientModule(d, module))) return true;
  const own = interfaces.filter((d) => !ctx.isStdlibFile(d.getSourceFile()));
  // `interface X extends TcpNetConnectOpts { secureEndpoint: false }`: every base is one, and little is added.
  if (own.length !== interfaces.length) return false;
  const bases = own.flatMap((d) => (d.heritageClauses ?? []).flatMap((clause) => [...clause.types]));
  const inBase = (name: string): boolean => bases.some((b) => checker.getPropertyOfType(checker.getTypeAtLocation(b), name) !== undefined);
  if (!own.every((d) => d.members.every((m) => isAddedOptionMember(m, checker, inBase)))) return false;
  return bases.length > 0 && bases.every((base) => isNodeConnectOptions(checker.getTypeAtLocation(base), ctx, seen));
}

/** An anonymous object type whose library members all come from the connect-option interfaces (and the two bases
 * ConnectionOptions is made of), with at least one from the interfaces themselves. One member of AgentOptions,
 * RequestOptions or any other library declaration keeps the type a record. */
function holdsOnlyConnectOptions(t: ts.Type, ctx: Pick<TypeMapperCtx, "checker" | "isStdlibFile">): boolean {
  const { checker } = ctx;
  let own = false;
  for (const p of checker.getPropertiesOfType(t)) {
    for (const d of checker.declarationsOf(p)) {
      // The program's own plain members beside Node's: a spread of an extending interface, or one set over it.
      if (!ctx.isStdlibFile(d.getSourceFile())) {
        const added = ts.isPropertySignature(d)
          ? isAddedOptionMember(d, checker, () => false)
          : isPlainDataType(checker.getTypeOfSymbol(p));
        if (added) continue;
        return false;
      }
      const holder = d.parent;
      if (holder === undefined || !ts.isInterfaceDeclaration(holder) || holder.name === undefined) return false;
      const name = holder.name.text;
      const module = NODE_CONNECT_OPTION_INTERFACES.get(name);
      if (module !== undefined && isDeclaredInAmbientModule(holder, module)) own = true;
      else if (!((name === "SecureContextOptions" || name === "CommonConnectionOptions") && isDeclaredInAmbientModule(holder, "tls"))) return false;
    }
  }
  return own;
}

/** An instance of node:net's BlockList class. */
function isNetBlockListType(t: ts.Type, ctx: Pick<TypeMapperCtx, "checker" | "isStdlibFile">): boolean {
  const sym = t.getSymbol();
  if (sym === undefined || sym.name !== "BlockList") return false;
  return ctx.checker.declarationsOf(sym).some(
    (d) => ts.isClassDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()) && isDeclaredInAmbientModule(d, "net"));
}

/** A value of one of the connect-option types, possibly absent: what a spread of it must copy key by key. */
export function isNodeConnectOptionsValue(t: ts.Type, ctx: { checker: ts.TypeChecker; isStdlibFile: (sf: ts.SourceFile) => boolean }): boolean {
  const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
  return parts.some((p) => isNodeConnectOptions(p, ctx));
}

function mapTypeInner(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  if (process.env["SCRIPTC_INNER_WHY"] !== undefined && ctx.checker.typeToString(type).includes("keyof EvMap")) {
    console.error(`[innerwhy] enter: ${ctx.checker.typeToString(type).slice(0, 90)}`);
  }
  const { checker, unions, classNamer, resolveTypeParam } = ctx;
  if (resolveTypeParam && type.flags & ts.TypeFlags.TypeParameter) {
    const bound = resolveTypeParam(type);
    // Consulting the bindings is itself context-dependent, bound or not.
    memoSensitivity++;
    if (bound) {
      contextResolutions++;
      return bound;
    }
  }
  // `keyof T` in a body instantiated with a checked-dynamic T: a property key of an object nothing else is known about.
  if (resolveTypeParam && type.isIndexType()) {
    const target = type.getTarget();
    if (target.flags & ts.TypeFlags.TypeParameter) {
      memoSensitivity++;
      if (resolveTypeParam(target)?.kind === "dyn") {
        contextResolutions++;
        return DYN;
      }
    }
  }
  // `T & { servername: string }` in a body instantiated with a checked-dynamic T: the same untyped object with a member set
  // on it, never a fresh record of only the named members.
  if (resolveTypeParam && type.isIntersectionType()) {
    const parts = ts.constituentTypes(type);
    const param = parts.find((p) => p.flags & ts.TypeFlags.TypeParameter);
    if (param !== undefined && parts.every((p) => p === param || (p.flags & ts.TypeFlags.Object) !== 0)) {
      memoSensitivity++;
      if (resolveTypeParam(param)?.kind === "dyn") {
        contextResolutions++;
        return DYN;
      }
    }
  }
  // Narrowed type parameters: `!== undefined` / `!== null` / truthiness on
  // a `T | undefined`-flavored value inside a generic body leaves the
  // SYMBOLIC forms `T & {}`, `T & ({} | null)`, `(T & {}) | (T & null)`
  // (concrete types compute the intersection away; only generic bodies see
  // them). Each companion is an ALLOWANCE over the binding's arms — `{}`
  // admits every non-unit arm, a null/undefined companion its unit — and
  // the mapping is the binding filtered to what the narrowing kept.
  if (resolveTypeParam) {
    const viaNarrowedParam = mapNarrowedTypeParam(type, ctx);
    if (viaNarrowedParam !== undefined) {
      contextResolutions++;
      return viaNarrowedParam;
    }
    // `Awaited<T>` over a bound type parameter (an async generic body's
    // `await fn()` result): a CONDITIONAL type the checker keeps symbolic
    // inside the body — the object-gated utility-alias hook below never
    // sees it, so it resolves here, before the flag dispatch.
    const viaAwaited = mapGenericAwaitedAlias(type, ctx);
    if (viaAwaited !== null) {
      contextResolutions++;
      return viaAwaited;
    }
    // `T[K]` over a bound parameter: like Awaited, a form the checker
    // keeps symbolic inside the body. Two resolvers, tried in order: the
    // structural read against the record binding, then the bound-checker
    // route for a K naming one concrete key (mapBoundIndexedAccess).
    const viaIndexed = mapGenericIndexedAccess(type, ctx) ?? mapBoundIndexedAccess(type, ctx);
    if (viaIndexed !== null) {
      contextResolutions++;
      return viaIndexed;
    }
    // A FILTERING conditional over a bound parameter (`NonPromise<T>`) —
    // the third form the checker keeps symbolic while T is open. Tried
    // AFTER the two above and only ever ANSWERS where they returned null,
    // so it can turn a refusal into a mapping and never change one.
    const viaCond = mapBoundFilteringConditional(type, ctx);
    if (viaCond !== null) {
      contextResolutions++;
      return viaCond;
    }
    // `Parameters<M[K]>` over a bound K — the emitter idiom's rest. Also a
    // form the checker keeps symbolic, and answered HERE rather than at
    // each place that meets it: the signature walk, the instance's
    // parameter list and the body's own typing of the identifier all ask
    // mapType, so one answer serves all three. The rest stays an ARRAY
    // (the body indexes it); only the element widens, to the union of
    // every position's type across the named handlers.
    // Behind the SAME switch as the slot: these only exist to serve it,
    // and left always-on they fire inside ordinary generic bodies (the
    // corpus caught 30 programs changing behaviour that way).
    const viaParamsAlias = mapRestTupleUnion(type, ctx) ?? mapParametersAliasOverBoundKey(type, ctx);
    if (viaParamsAlias !== null) {
      contextResolutions++;
      return viaParamsAlias;
    }
  }
  // The instantiation's symbolic→resolved side table. LAST of the
  // context-sensitive hooks on purpose: it only ever holds pairs whose
  // symbolic side mapped to null at collection time, so every rule above
  // that could answer already has, and a refusal here leaves today's
  // diagnostic exactly where it was.
  {
    const viaSideTable = mapResolvedSymbolic(type, ctx);
    if (viaSideTable !== null) {
      contextResolutions++;
      return viaSideTable;
    }
  }
  // `this["k"]` over the polymorphic `this` of a class (bson's abstract
  // BSONValue: `get [bsonType](): this["_bsontype"]`). The checker keeps it
  // symbolic in the declaring class; the class is registered only if its
  // members map, so one such annotation rejected the whole base and every
  // subclass then refused "extending classes not declared in the program".
  const viaThisIndexed = mapThisIndexedAccess(type, ctx);
  if (viaThisIndexed !== null) return viaThisIndexed;
  const widened = checker.getBaseTypeOfLiteralType(type);
  const flags = widened.flags;
  if (!ctx.dynamic && (flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0 && isNodeConnectOptions(widened, ctx)) return DYN;
  // net.BlockList is a handle in the checked-dynamic tree (scr_net.c): its members dispatch there.
  if (!ctx.dynamic && (flags & ts.TypeFlags.Object) !== 0 && isNetBlockListType(widened, ctx)) return DYN;

  // node:sqlite is served in the checked-dynamic tree (scr_node_sqlite.c):
  // its classes, constants, functions, option and value types are dyn, and
  // so is a row, `Record<string, SQLOutputValue>` (a null-prototype object
  // a record copy would not keep).
  if (!ctx.dynamic) {
    const ofNodeSqlite = (s: ts.Symbol | undefined): boolean =>
      s !== undefined &&
      checker.declarationsOf(s).some((d) => ctx.isStdlibFile(d.getSourceFile()) && isNodeSqliteDeclaration(d));
    const rowArg = widened.getAliasSymbol()?.name === "Record" ? (widened.getAliasTypeArguments() ?? [])[1] : undefined;
    if (ofNodeSqlite(widened.getAliasSymbol() ?? widened.getSymbol()) || ofNodeSqlite(rowArg?.getAliasSymbol())) return DYN;
  }

  if (flags & ts.TypeFlags.Number) return F64;
  if (flags & ts.TypeFlags.String) return STRING;
  if (flags & ts.TypeFlags.Boolean || flags & ts.TypeFlags.BooleanLiteral) return BOOL;
  // The lib's BOXED wrapper interfaces used as TYPES (`const n: Number =
  // 5`): every value such a slot can hold IS the primitive — `new
  // Number(...)` construction is fenced, so no box object ever exists —
  // and the interface members are exactly the primitive's lowered surface.
  // Provenance-gated: a user's own `interface Number` maps as a record.
  {
    const boxSym = widened.getSymbol();
    if (
      boxSym &&
      (boxSym.name === "Number" || boxSym.name === "String" || boxSym.name === "Boolean") &&
      checker.declarationsOf(boxSym).some((d) => ctx.isStdlibFile(d.getSourceFile()))
    ) {
      return boxSym.name === "Number" ? F64 : boxSym.name === "String" ? STRING : BOOL;
    }
  }
  // The two stdlib FUNCTIONS that had no value form on main (Array.isArray,
  // JSON.stringify) map to their DYN signature (dyn-builtin-sigs.ts). Only
  // the keys in DYN_MAPPED_KEYS: every other builtin keeps the mapping it
  // had, because a typed value row on main depends on that mapping.
  {
    const dynRow = dynBuiltinSigOfType(
      checker.getCallSignatures(widened),
      (sig) => checker.signatureDeclaration(sig) as ts.Node | undefined,
      (d) => ctx.isStdlibFile(d.getSourceFile()),
    );
    if (dynRow !== null) return dynBuiltinFnType(dynRow);
  }
  // The lib's PRIMITIVE-CONSTRUCTOR interfaces as TYPES (`typeof String`,
  // a `type: StringConstructor` record field — the CLI option-table
  // idiom): the VALUE is the interned coercion closure (lower-exprs mints
  // one per program), so the type maps to that closure's one concrete
  // signature — the string-coercion form `(value: string) => primitive`.
  // String(s) is identity on strings, Number(s) the ECMA StringToNumber,
  // Boolean(s) emptiness — the parsed-token shape every stored-constructor
  // call feeds. Calls passing other argument types fence at their site
  // (the func param coercion), exactly like any other typed closure slot.
  // Provenance-gated like the boxed wrappers above: a user's own
  // `interface StringConstructor` maps as a record.
  {
    const ctorSym = widened.getSymbol();
    if (
      ctorSym &&
      (ctorSym.name === "StringConstructor" ||
        ctorSym.name === "NumberConstructor" ||
        ctorSym.name === "BooleanConstructor") &&
      checker.declarationsOf(ctorSym).some((d) => ctx.isStdlibFile(d.getSourceFile()))
    ) {
      return funcOf(
        [STRING],
        ctorSym.name === "StringConstructor" ? STRING : ctorSym.name === "NumberConstructor" ? F64 : BOOL,
      );
    }
  }
  // `symbol` and `unique symbol` (the type of `const k = Symbol(...)` —
  // getBaseTypeOfLiteralType widens unique symbols, but check both flags)
  // map to the symbol identity kind.
  if (flags & (ts.TypeFlags.ESSymbol | ts.TypeFlags.UniqueESSymbol)) return SYMBOL_T;
  // STANDALONE undefined (and void) map to VOID: return-type mapping flows
  // through here, and `(): void | undefined` functions must stay void.
  // Inside a union, undefined becomes the undefinedT unit ARM instead (see
  // the union branch below). VALUE positions that today receive VOID
  // (record fields, tuple/array elements, variable slots) substitute the
  // unit-only union themselves (isUnitOnlyTsType + unitOnlyUnion) — the
  // position knows it wants a value; this mapping cannot.
  if (flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return VOID;
  // THE SAME STANDALONE RULE, SPELLED AS A UNION. `void | undefined` is not
  // a choice between two values — both parts are inhabited by exactly
  // `undefined`, so the type carries no value at all and IS the standalone
  // mapping above. The checker hands it out wherever a valueless callback
  // meets a valueless promise: `Promise<void>.catch(() => undefined)` binds
  // TResult = undefined and yields `Promise<void | undefined>`, which the
  // union branch below cannot represent (both parts fold to the undefinedT
  // arm, and a lone unit arm has no union representation — it fenced).
  // `never` parts come along because they are uninhabited: `T | never ≡ T`,
  // the same elision the union branch performs.
  // NULL is deliberately NOT here: `null` and `undefined` are DISTINGUISHABLE
  // values with separate tags, so `null | undefined` is a real two-arm union
  // and keeps its existing home.
  if (
    widened.isUnionType() &&
    ts.constituentTypes(widened).some((p) => p.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) &&
    ts.constituentTypes(widened)
      .every((p) => p.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never))
  ) {
    voidUnionMappings++;
    if (process.env["SCRIPTC_VOIDUNION_WHY"] !== undefined) {
      console.error(
        `[voidunionwhy] #${voidUnionMappings} ${checker.typeToString(widened).slice(0, 70)}`,
      );
    }
    return VOID;
  }
  // Standalone `null` (a `const x = null` binding, a `{ value: null }`
  // field, a `(): null` return): the unit-only union — the value is always
  // THE interned null instance, comparisons are tag tests, JSON serializes
  // null. Inside a union, null keeps becoming the nullT ARM (the union
  // branch below never recurses here for null parts).
  if (flags & ts.TypeFlags.Null) return unitOnlyUnion(unions);
  // `never` VALUES are uninhabited — the checker only types dead reads
  // this way (`for (const v of [])`'s loop var, the empty literal's
  // `never[]` element) — so any representation is unobservable; f64 is the
  // cheapest slot. Return positions never reach here (declaredReturnType
  // and the signature branches map never returns to VOID first), and
  // construction sites cannot exist (nothing has type never to feed them).
  if (flags & ts.TypeFlags.Never) return F64;
  // `unknown` is a VALUE with a runtime representation (the dyn JSON dyn —
  // JSON.parse results and unknown-typed locals/params/returns).
  // `bigint` and bigint LITERAL types: one compiled kind (ScrBigInt), never
  // interchangeable with f64 — JS itself refuses to mix them in arithmetic,
  // so no implicit conversion can be right.
  if (flags & ts.TypeFlags.BigIntLike) return BIGINT;
  if (flags & ts.TypeFlags.Unknown) return DYN;
  // `object` (the NonPrimitive intrinsic) is a TOP type over non-primitive
  // values — tsc admits every record, array, function, or class instance
  // into an `object` slot, so no exact record shape can hold it. It lowers
  // like `unknown` (the dyn): assignments convert at the site (sources
  // outside the checked-dynamic tree fence there, same as unknown), reads narrow back out
  // through the same checked casts. Member accesses tsc allows on `object`
  // (the Object.prototype surface) fence at their use sites.
  if (flags & ts.TypeFlags.NonPrimitive) return DYN;
  // `any` is the island handle type under --dynamic (the type-hole becomes
  // dynamically-executed code); without the flag it stays unmapped and the
  // per-site diagnostic tells the user about --dynamic and the static
  // alternative (`unknown` + a checked cast).
  if (flags & ts.TypeFlags.Any) return ctx.dynamic ? JSVAL : ctx.anyDyn === true ? DYN : null;
  // Enum types and enum member literal types: an enum VALUE at runtime IS
  // its underlying primitive (tsc's own emit stores plain numbers/strings
  // on the enum object; const enums inline them), so the enum type maps to
  // number/string — comparisons, switch dispatch, arithmetic, and template
  // formatting all take their ordinary primitive lowerings. A member
  // literal type (`E.A` in type position) widens to the whole enum first
  // (getBaseTypeOfLiteralType), so both spellings land here. Heterogeneous
  // enums map to the number|string union (each member READ produces one
  // exact arm; the slot re-tags like any literal-into-union assignment).
  // A union MIXING enum literals with non-enum arms (`E | undefined`)
  // falls through to the general union branch below, whose per-part
  // recursion re-enters here with the pure enum parts.
  if (flags & ts.TypeFlags.EnumLike) {
    const parts = widened.isUnionType() ? ts.constituentTypes(widened) : [widened];
    if (parts.every((p) => p.flags & ts.TypeFlags.EnumLike)) {
      let hasNum = false;
      let hasStr = false;
      for (const p of parts) {
        if (p.flags & ts.TypeFlags.StringLiteral) hasStr = true;
        // NumberLiteral members, and the non-literal `Enum` flavor (an
        // enum with computed members is a NUMERIC enum type — string
        // members would make it a literal enum by definition).
        else hasNum = true;
      }
      if (hasNum && hasStr) {
        const arms = [F64, STRING];
        arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
        return { kind: "union", unionId: unions.intern(arms) };
      }
      return hasStr ? STRING : F64;
    }
  }
  // A declaration-file type whose values are instances of a class the
  // build COMPILES (the code half of the same module): it IS that class.
  // INSTANCE side only: the witness is keyed by the class symbol, which the
  // static side (`typeof C`, a type with construct signatures) shares, and
  // answering an object there types the class VALUE as an instance (`new
  // rs.C()` then refuses). The static side maps as the twin's classval in the
  // class arm below (declTwinClassDecl), which is the value half of the same
  // pairing: the witness owns the instance TYPE, declTwinClassDecl owns what
  // the witness cannot say (the class value) and the symbol re-point.
  if (checker.getConstructSignatures(widened).length === 0) {
    const witness = ctx.dtsWitnessClass?.(widened);
    if (witness !== undefined && witness !== null) {
      if (ts.isFunctionDeclaration(witness)) {
        const viaPair = ctx.pairedProtoInstance?.(witness);
        if (viaPair) return viaPair;
      } else {
        return { kind: "object", className: classNamer(witness) };
      }
    }
  }
  // Types DECLARED by a shipped .d.ts — an npm package's, or a LOCAL
  // declaration file describing sibling JS the program loads dynamically
  // (an Emscripten factory's .d.mts): the .d.ts is trusted as the type
  // surface, but the values behind it live in the embedded engine — under
  // --dynamic they are island handles (jsval), and every operation on them
  // rides the engine ops with validated exits at typed boundaries.
  // Primitives/arrays/etc. REACHED THROUGH such types keep their
  // structural mapping (they were handled above or recurse normally); this
  // rule fires only when the type's own identity is declaration-file-
  // declared — interfaces, classes, type literals, and aliases from the
  // .d.ts. The standard library's declaration files are carved out (their
  // surfaces have static lowerings), and the program's own compiled
  // modules are never declaration files. Without --dynamic it stays
  // unmapped; badType reports the per-package requires-dynamic diagnostic
  // for node_modules types and the generic story otherwise.
  const npmSym = widened.getAliasSymbol() ?? widened.getSymbol();
  const npmDecls = npmSym ? checker.declarationsOf(npmSym) : undefined;
  // INFILE_CALLABLE_LITERAL_MARKER: set when `widened` ITSELF is admitted
  // below as a bare callable type literal from an uncompiled .d.ts (see
  // isPlainCallableTypeLiteral's own comment). Consulted much further
  // down, in the "Function types" section's parameter/return mapping,
  // to let a bare `any` I/O position of THIS SPECIFIC shape read as DYN
  // instead of refusing — mysql2's `queryFormat?: (query: string, values:
  // any) => void` and `authSwitchHandler?: (data: any, callback: () =>
  // void) => any` are the motivating cases, one layer deeper than
  // infileStreamFactory's own (which has no `any` anywhere and needs only
  // the carve-out below). `widened` is a single `const` for this whole
  // mapTypeInner call, so this flag describes exactly the one type being
  // mapped, never a type reached from a sibling recursive call.
  let fromUncompiledCallableLiteral = false;
  if (
    npmDecls &&
    npmDecls.length > 0 &&
    npmDecls.every((d) => {
      const sf = d.getSourceFile();
      return (
        sf.isDeclarationFile &&
        !ctx.isStdlibFile(sf) &&
        // ... unless its implementation twin was compiled into this build.
        !(ctx.declFileHasCompiledImpl?.(sf) ?? false)
      );
    })
  ) {
    // A PURE-DATA interface/type-literal from the .d.ts is the EXCEPTION:
    // the values behind an ordinary declaration-file type live in the
    // engine, BUT a data-only shape (a protobuf message — `interface
    // IADVSignedDeviceIdentity extends $Properties` whose members are all
    // Uint8Array/number/nested-data, no methods) is one the PROGRAM builds
    // from its own decoded bytes, and the only way to get a value FROM the
    // uncompiled module — a value read / method call like
    // `proto.X.decode(...)` — fences at its own value-import gate. So the
    // STRUCTURAL shape maps (falling through to the record path below);
    // only the module's VALUES are refused, exactly where they cross. A
    // method-bearing type (an engine object's surface) keeps the fence:
    // a call signature needs a body the .d.ts lacks. Classes keep their
    // nominal fence too — only interfaces/type-literals fall through.
    // STATIC builds only: the soundness rests on the value-import gate
    // fencing every value that would cross FROM the uncompiled module
    // (`proto.X.decode(...)` → SC1090). Under --dynamic that import does
    // NOT fence — it becomes a jsval island handle — so a data-only shape
    // must stay JSVAL there too, or a program-built record and an
    // island-imported handle would disagree on representation.
    const dataInterface =
      !ctx.dynamic &&
      npmDecls.every(
        (d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d) || ts.isTypeAliasDeclaration(d),
      ) &&
      isDataOnlyObjectType(widened, checker);
    // INFILE_CALLABLE_LITERAL_MARKER: a bare function-type LITERAL (not a
    // method on an interface, not an overload set, not a class) makes no
    // promise about a body the .d.ts would need to carry — see
    // isPlainCallableTypeLiteral's own comment for why this is a DIFFERENT
    // claim than dataInterface's, not a widening of it.
    const callableLiteral =
      !ctx.dynamic &&
      (isPlainCallableTypeLiteral(widened, npmDecls, checker) ||
        isPlainDeclMethodType(widened, npmDecls, checker) ||
        (ctx.declMember === true && isDeclMemberCallable(widened, npmDecls, checker)));
    if (callableLiteral) fromUncompiledCallableLiteral = true;
    // A data record whose ONLY non-data members are ORDINARY (non-generic,
    // single-signature, non-constructable) methods -- exactly the shape
    // mapRecordTypeInner's own member loop already knows how to carry as
    // plain func-kind fields once it gets a chance to run. mysql2's Field
    // (Type & { ...data..., string(), buffer(), geometry() }) is the
    // motivating case: isDataOnlyObjectType correctly refuses it (it DOES
    // have methods), but nothing downstream ever gets to decide whether
    // those methods are individually representable, because this gate
    // refuses the WHOLE type first. This is independent of callableLiteral
    // above: callableLiteral admits a bare function-type literal ITSELF;
    // this admits a data interface whose MEMBERS happen to be ordinary
    // methods.
    const dataWithOrdinaryMethods =
      !ctx.dynamic &&
      npmDecls.every(
        (d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d) || ts.isTypeAliasDeclaration(d),
      ) &&
      checker.getPropertiesOfType(widened).every((p) => {
        const pt = checker.getTypeOfSymbol(p);
        const cs = checker.getCallSignatures(pt);
        if (cs.length === 0) return checker.getConstructSignatures(pt).length === 0;
        // Generic signatures are admitted here as well (the same gate as
        // recordProvenanceOk's): the member loop maps each at its constraint
        // or leaves a failing one out with a GENMEMBER trace line.
        return cs.length >= 1 && checker.getConstructSignatures(pt).length === 0 &&
          (cs.every((s) => s.getTypeParameters().length === 0) || !hasStdlibSignature(pt, checker, ctx));
      });
    // The gate above refuses the whole type, and before this line it said
    // nothing: the member that failed it was invisible under SCRIPTC_MAP_TRACE.
    if (!dataWithOrdinaryMethods && !ctx.dynamic && npmDecls.every(
      (d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d) || ts.isTypeAliasDeclaration(d),
    )) {
      // The gate passes only when no member carries a construct signature.
      const offender = checker.getPropertiesOfType(widened).find(
        (p) => checker.getConstructSignatures(checker.getTypeOfSymbol(p)).length !== 0,
      );
      mapTrace(`DATAMETHODS ${checker.typeToString(widened).slice(0, 60)} -> member ${offender?.name ?? "?"} is neither data nor an ordinary method`);
    }
    // A body-less .d.ts CLASS instance whose members are all slots a record
    // can carry or decline (see isBodylessDeclClassInstance). The class
    // keeps no nominal identity here: no program-built `new C()` of a
    // non-program class exists, so the only values of the type are records
    // the program writes structurally.
    const bodylessClass = isBodylessDeclClassInstance(widened, checker, ctx);
    // A UNION spelled through a type alias declared in the .d.ts
    // (`type QueryResult = OkPacket | ResultSetHeader | RowDataPacket[] | ...`)
    // is the same type as the union written out inline, which maps. The alias
    // makes no claim about engine values of its own: every ARM is mapped
    // through this same gate by its own symbol, and the union rule decides
    // whether the arms share a home. Two spellings of one type must map alike.
    const declUnionAlias =
      !ctx.dynamic && widened.isUnionType() && npmDecls.every((d) => ts.isTypeAliasDeclaration(d));
    if (!dataInterface && !callableLiteral && !dataWithOrdinaryMethods && !bodylessClass && !declUnionAlias) return ctx.dynamic ? JSVAL : null;
  }
  // A callable type declared in a declaration file (the standard library's
  // included) while mapping a member of a body-less .d.ts class instance:
  // the lazy-`any` carve-outs below apply to it exactly as they do to a bare
  // callable literal from an uncompiled package (see ctx.declMember).
  if (
    ctx.declMember === true &&
    !ctx.dynamic &&
    !fromUncompiledCallableLiteral &&
    checker.getCallSignatures(widened).length === 1 &&
    checker.getConstructSignatures(widened).length === 0 &&
    checker.getPropertiesOfType(widened).length === 0
  ) {
    const dd = npmDecls ?? [];
    if (dd.length > 0 && dd.every((d) => d.getSourceFile().isDeclarationFile)) fromUncompiledCallableLiteral = true;
  }
  // NOTE on module NAMESPACE types (`typeof import("./x.mjs")` — what a
  // dynamic import resolves to): non-stdlib ones fall under the rule
  // above (their declarations are the .d.ts SourceFiles themselves).
  // Stdlib `declare module` namespaces ("fs", "path") deliberately stay
  // unmapped: their members have STATIC lowerings keyed off import
  // bindings (builtinImportOf), and a handle mapping would reroute
  // `import * as path` member calls into the engine — dynamic imports of
  // builtins get their handles from the import lowering's IR type
  // instead.
  // T[]: monomorphic arrays, recursively (number[][] works). An element type
  // that doesn't map (never from a context-free `[]`) makes the whole array
  // unsupported — null propagates. Record/object/union elements ride the
  // runtime's REF element kind (per-array RC entry points, the map-value
  // technique), and PROMISE elements ride it too (Promise<T>[] is
  // Promise.all's food: promises are refcounted, cycle-headered values
  // with `_v` adapters like any other ref element — they just never
  // JSON-serialize or cross the island boundary, which the safety
  // predicates already refuse). FUNCTION elements ride REF too (closure
  // `_v` adapters + scr_closure_trace_v — closures are cycle-headered):
  // `f === f` identity through indexOf/includes is sound because a
  // function VALUE is one ScrClosure for its whole life — top-level
  // declarations intern one immortal closure, and inner closures are
  // allocated once at their definition's evaluation and flow by
  // reference, exactly JS's function identity. map/set/regex/url/dyn and
  // the other opaque handles stay unsupported.
  if (checker.isArrayType(widened)) {
    const elemTs = checker.getTypeArguments(widened as ts.TypeReference)[0];
    if (!elemTs) return null;
    let elem = mapType(elemTs, ctx);
    // `any[]` inside a member of a body-less .d.ts class instance (mysql2's
    // `writeTextResult(rows?: any[], columns?: any[])`): the library author's
    // lazy `any`, one array layer out, reads as the checked-dynamic array
    // exactly like `unknown[]` does (dyn). See ctx.declMember.
    if (elem === null && ctx.declMember === true && (elemTs.flags & ts.TypeFlags.Any) !== 0) return DYN;
    // `any[]` in a program or provenance source (no library member, no
    // --dynamic build): a STATIC array of checked dyn boxes. Each element is
    // one refcounted ScrDyn* (scr_dyn_retain_v/release_v, the same adapters
    // a dyn promise payload uses), so `new Array(n)` holes read as the
    // immortal undefined, element writes box the compiled value, and the
    // array releases its elements. The dyn-element rule further down still
    // answers `unknown[]` (and `object[]`) with the whole-array dyn value.
    // A static dyn-element array only where the element is `any` THROUGH a generic binding
    // (`(K | undefined)[]` with K bound to any): TypeScript collapses that to any[] at the
    // instance. A plain any[] keeps its established mapping (a whole dyn array in JS sources,
    // a refusal in TypeScript): the global static rule regressed 16 corpus programs vs main.
    const anyDynElems = (elem === null || elem.kind === "dyn") && !ctx.dynamic && elemViaTypeParamAny(elemTs, ctx);
    if (anyDynElems) elem = DYN;
    // `undefined[]` (sparse literals — `[,]` — and explicit annotations):
    // the element rides the unit-only union like a record field would; the
    // VOID mapping is a return-position artifact, not a value.
    if (elem?.kind === "void" && isUnitOnlyTsType(elemTs)) elem = unitOnlyUnion(unions);
    // A jsval element ABSORBS the array — with one carve-out. An array
    // type entangled with package-declared ('npm-jsval') elements
    // (`GeneratedFile[]`, `ModelMessage[]`) describes ISLAND values: the
    // handles those APIs produce are engine arrays, never the static
    // ScrArr this mapping would otherwise claim, so the whole array is
    // one handle and every operation on it is an engine op. The carve-out
    // is literal `any[]`: an EXPLICIT static array of dynamic values —
    // the messages-building pattern (`const content: any[] = []`) — which
    // keeps its static array-of-handles representation.
    if (elem?.kind === "jsval" && !(elemTs.flags & ts.TypeFlags.Any)) return JSVAL;
    // RegExp elements ride REF (scr_regex_retain_v/release_v, no trace —
    // a regex holds only its bytecode and source): the derived-pattern
    // idiom `[bases].map(ps => new RegExp(...))` builds real regex
    // arrays, elements flow into the regex intrinsics unchanged, and
    // indexOf/includes/=== are the REF kind's pointer identity — exactly
    // JS object identity for RegExp values.
    if (
      !elem ||
      elem.kind === "void" ||
    // Map/Set elements ride REF like every other refcounted element
    // (scr_map_retain_v/release_v — the SAME adapters a Map VALUE and an
    // index-signature overflow value already use, and ScrArr stores every
    // non-scalar element as a ref). The trace fixpoint that propagates an
    // inner container's cycle capability is the one the nested-container
    // Map value rides; an array holding them is the identical storage
    // under a different spelling — the argument isSupportedMapValue makes
    // for `Map<string, Set<T>>`, one container out.
      elem.kind === "url" ||
      elem.kind === "searchParams" ||
      elem.kind === "stats" ||
      elem.kind === "fileHandle" ||
      elem.kind === "spawnRes" ||
      elem.kind === "dgramSocket" ||
      elem.kind === "testCtx" ||
      elem.kind === "httpReq" ||
      elem.kind === "httpRes" ||
      elem.kind === "secureCtx" ||
      elem.kind === "fsWatcher" ||
      elem.kind === "sqliteDb" ||
      elem.kind === "sqliteStmt" ||
      elem.kind === "childStream" ||
      elem.kind === "procStream"
    ) {
      return null; // ScrArr has no closure/map/regex/url element kinds yet
    }
    // A dyn ELEMENT makes the WHOLE array the checked-dynamic value:
    // `unknown[]`, `object[]`, and the collapsed `(string | object)[]`
    // (the plugins-slot shape) — the checked-dynamic tree has real arrays, so length/
    // index/push/iteration ride the keyed-dyn paths, while a dyn-element
    // STATIC array has no backend representation (ScrArr has no dyn
    // element kind). This is dynFallbackType's JS stance promoted into
    // the mapping itself; construction sites build dynArrLit (the checked-dynamic tree
    // array literal) and typed sources convert per element at the slot.
    if (elem.kind === "dyn" && !anyDynElems) return DYN;
    // ChildProcess[] (the running-apps list) and Server[] (the [...set]
    // drain of the auxiliary-server registries): handles are ordinary
    // refcounted REF elements (their `_v` adapters, no trace — both drop
    // their closures at their terminal event).
    if (process.env["SCRIPTC_ORDER_WHY"] !== undefined && elem.kind === "union") {
      const arms = unions.get(elem.unionId)?.arms ?? [];
      if (arms.length >= 2 && arms.every((a) => a.kind === "record")) {
        console.error(
          `ORDER arr ${checker.typeToString(widened).slice(0, 80)} -> ${typeKey(arrayOf(elem)).slice(0, 100)}` +
          ` rest=${String(ctx.restTupleFromErasure)} idxU=${String(ctx.indexUnionOk)}`,
        );
      }
    }
    return arrayOf(elem);
  }
  // Tuples: `[string, string]` maps to an interned RECORD shape flagged
  // `tuple`, with one field per position named by its index ("0", "1", ...)
  // — fixed shape, literal-index access, length = the arity constant
  // (SEMANTICS.md). The flag keeps tuple shapes distinct from numeric-keyed
  // object records (JSON must serialize a tuple as an ARRAY) and is why
  // interning happens through the tuple-aware path. Optional/rest elements
  // have no fixed shape and stay unmapped; element types follow record-field
  // rules (no void/dyn).
  if (checker.isTupleType(widened)) {
    const ref = widened as ts.TupleTypeReference;
    // elementFlags live on the tuple SHAPE: a direct tuple type carries
    // them itself; a REFERENCE to one (isTupleType still answers true —
    // the facade's 5.9.3 contract) reads them off its target.
    const tupleShape = (ref.elementFlags as ts.ElementFlags[] | undefined) !== undefined
      ? ref
      : (ref.getTarget() as ts.TupleType | undefined);
    // The empty tuple `[]` — a declared annotation, or the facade edge
    // where isTupleType answers true with NO element flags on the shape or
    // its target (the empty-array arm of `''.match(/x/) || []`; the
    // declared `[]` reads the same way, 0 type arguments and no flags). A
    // zero-field tuple SHAPE would violate the IR's tuple invariant
    // (positional fields "0".."n-1", n >= 1), but the type needs no shape
    // at all — its only inhabitant is the empty array. It rides the ARRAY
    // representation over the unit-only element (the `undefined[]` rule):
    // length reads the runtime 0 and no element is ever written (push
    // takes `never`; indexed reads are out of range for tsc). Element-
    // FACING surfaces (JSON.stringify, spread, for-of) keep their
    // unit-element fences: no element exists, but the type-directed checks
    // see the unit arm.
    const args = checker.getTypeArguments(ref);
    if (args.length === 0) return arrayOf(unitOnlyUnion(unions));
    if (tupleShape?.elementFlags === undefined) return null;
    // Optional/rest elements (`[string?, number?]`, `[string, ...number[]]`)
    // have no fixed shape — the ARITY is a runtime fact. Under --dynamic
    // the value lives in the engine, a real JS array carrying its true
    // length (reads, destructuring, JSON, .length all exact); static
    // builds stay unmapped and badType tells the dynamic-tier story.
    // A static build spells the variable-length value as the checked-dynamic
    // slot: its positional types are checked by the checker at each use and
    // read back through the dyn checks, the way every other value the static
    // tier cannot lay out (`unknown[]`) is read. Refusing it instead left
    // ioredis's `cluster` callback (`[start, end, ...nodes]`) unmappable.
    if (tupleShape.elementFlags.some((f) => !(f & ts.ElementFlags.Required))) {
      mapTrace(`TUPLEVAR ${checker.typeToString(widened).slice(0, 70)} -> variable-length tuple is dyn`);
      return ctx.dynamic ? JSVAL : DYN;
    }
    // A UNIFORM readonly tuple — every position the SAME mapped element
    // type, the `as const` const-table idiom (SINGLE_BYTE_TOKENS, the
    // ~600-string binary token dictionaries) — rides the ARRAY
    // representation rather than a fixed positional record. A runtime index
    // (`TOKENS[i]` in a loop), `.length`, and a same-type function parameter
    // (`dicts.map(d => …)`, where `d` is one dictionary) all want an array;
    // literal-index reads and destructuring work over an array too. tsc's
    // `readonly` marks the idiom, and the array aliases as the one `as const`
    // object does in JS. Mixed-type tuples keep the positional record below.
    const roA = (tupleShape as { readonly?: boolean }).readonly === true;
    const roB = ((ref.getTarget?.() as { readonly?: boolean } | undefined)?.readonly) === true;
    if ((roA || roB) && args.length > 0) {
      const elem0 = mapType(args[0]!, ctx);
      if (
        elem0 !== null && elem0.kind !== "void" && elem0.kind !== "jsval" && elem0.kind !== "dyn" &&
        args.every((a) => {
          const e = mapType(a, ctx);
          return e !== null && typeEquals(e, elem0);
        })
      ) {
        return arrayOf(elem0);
      }
    }
    const fields: { name: string; type: IrType }[] = [];
    for (let i = 0; i < args.length; i++) {
      let et = mapType(args[i]!, ctx);
      // A library member's `any` element (lru.min's `entries(): IterableIterator<
      // [any, any]>`): the library author's lazy any, the checked-dynamic slot,
      // the same reading the array element takes under declMember.
      if (et === null && ctx.declMember === true && (args[i]!.flags & ts.TypeFlags.Any) !== 0) et = DYN;
      // A unit-only element (`[number, undefined]`) rides the unit-only
      // union, the record-field rule.
      if (et?.kind === "void" && isUnitOnlyTsType(args[i]!)) et = unitOnlyUnion(unions);
      // dyn ELEMENTS map now — `[string, unknown]`, the Object.entries
      // tuple over an `unknown`-valued index signature (the pricing-table
      // normalizer shape): the slot has the overflow map's RC/JSON/dyn
      // plumbing, values arrive dyn or convert via dynFrom.
      if (!et || et.kind === "void") return null;
      et = undefSlotWiden(et, args[i]!, ctx, checker);
      // A jsval MEMBER absorbs the tuple (bare jsval fields have no shape
      // slot — the record-field rule), exactly like record fields below.
      if (et.kind === "jsval") return JSVAL;
      fields.push({ name: String(i), type: et });
    }
    fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const tupleId = ctx.shapes.intern(fields, true);
    if (process.env["SCRIPTC_ORDER_WHY"] !== undefined && fields.length >= 2) {
      console.error(
        `ORDER tup ${checker.typeToString(widened).slice(0, 80)} -> #${tupleId}` +
        ` rest=${String(ctx.restTupleFromErasure)} idxU=${String(ctx.indexUnionOk)}`,
      );
    }
    return { kind: "record", shapeId: tupleId };
  }
  // Class instances: the type's symbol is a class declared in the user's
  // file. The class NAME as a value has the *constructor* type — same
  // REFINED handle intersections — @types/node's idioms: `ServerResponse<
  // IncomingMessage> & { req: IncomingMessage }` (RequestListener's
  // inferred res param — every unannotated http.createServer handler) and
  // the cast shape `Socket & { encrypted?: boolean }`. The VALUE is the
  // handle; the refinement's extra members are type-level decoration whose
  // uses fence per site (they are not stdlib members). Exactly one
  // constituent must map to an opaque builtin-handle kind; every other
  // part must be a plain object refinement — no call/construct signatures,
  // no class identity of its own.
  if (widened.isIntersectionType()) {
    // BYTE REFINEMENT (bson's `ArrayBufferView & Uint8Array & { write(...);
    // swap32(...) }`): a byte view refined by members the global Buffer
    // provably has. The value IS a Buffer (a u8 bytes value); the refinement
    // is type-level only. The proof checks that every member name the
    // refinement lists is a Buffer member (or a byte-view member) with the same
    // callability, and that toStringTag is typed string | undefined; see
    // buffer-refinement.ts for what is and is not re-proven.
    if (ctx.stdlibBuffer !== undefined) {
      const isBytes = (p: ts.Type): boolean => {
        const m = mapType(p, ctx);
        return m !== null && m.kind === "bytes" && m.elem === "u8";
      };
      if (bytesRefinementProven(widened, checker, isBytes, ctx.stdlibBuffer())) {
        return bytesOf("u8");
      }
    }
    // `string & {}` — the literal-union-with-autocomplete idiom
    // (`'NONE' | 'CAPPED' | (string & {})`, written so editors still
    // suggest the named members while any string is accepted). The empty
    // object type only removes null/undefined, which the primitive
    // already excludes, so the intersection IS the primitive: no runtime
    // distinction exists to model. Deliberately narrow -- every non-
    // primitive part must be EMPTY, so a branded `string & { tag: 'x' }`
    // keeps whatever the rules below decide for it.
    {
      const parts = ts.constituentTypes(widened);
      const PRIM =
        ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike;
      const prims = parts.filter((p) => (p.flags & PRIM) !== 0);
      const emptyShape = (t: ts.Type): boolean =>
        (t.flags & ts.TypeFlags.Object) !== 0 &&
        checker.getPropertiesOfType(t).length === 0 &&
        checker.getCallSignatures(t).length === 0 &&
        checker.getConstructSignatures(t).length === 0 &&
        checker.getIndexInfosOfType(t).length === 0;
      if (prims.length === 1 && parts.every((p) => p === prims[0] || emptyShape(p))) {
        return mapType(prims[0]!, ctx);
      }
    }
    // A class instance narrowed by a plain restating type, or a primitive intersected with a class instance (mapClassNarrowing).
    {
      const viaClass = mapClassNarrowing(widened, ctx);
      if (viaClass) return viaClass;
    }
    const HANDLE_KINDS = new Set([
      "netServer", "netSocket", "httpReq", "httpRes", "httpClientReq", "dgramSocket",
      // process.stdout's own type IS the refined intersection
      // `WriteStream & { fd: 1 }` — the scalar stream kind rides the same
      // refinement rule.
      "procStream",
    ]);
    let handle: IrType | null = null;
    let refined = true;
    for (const part of ts.constituentTypes(widened)) {
      const mapped = mapType(part, ctx);
      if (mapped && HANDLE_KINDS.has(mapped.kind)) {
        if (handle !== null && handle.kind !== mapped.kind) {
          refined = false;
          break;
        }
        handle = mapped;
        continue;
      }
      const partSym = part.getSymbol();
      if (
        (part.flags & ts.TypeFlags.Object) === 0 ||
        checker.getCallSignatures(part).length > 0 ||
        checker.getConstructSignatures(part).length > 0 ||
        (partSym !== undefined && (partSym.flags & ts.SymbolFlags.Class) !== 0)
      ) {
        refined = false;
        break;
      }
    }
    if (refined && handle !== null) return handle;
    // ERROR-ROOTED REFINEMENT: `Error & { errors: Error[] }` (mongodb's
    // AggregateError guard) and `Error & { cause?: unknown }` (ioredis's
    // cause), over a builtin error class or a user class that extends one.
    // The VALUE is the error object, so the type maps to that class; the
    // refinement's members that the Error part does not declare live in the
    // error's expando bag (error.propGet / error.propSet), typed per access
    // (lower-exprs.ts errorRefinementMember). Every other constituent must
    // be a plain object refinement: no call or construct signature, no
    // class identity, no index signature.
    {
      const parts = ts.constituentTypes(widened);
      const errParts = parts.filter((p) => isErrorRootedType(p, ctx, 0));
      if (errParts.length === 1 && parts.every((p) => p === errParts[0] || isPlainObjectRefinement(p, checker))) {
        return mapType(errParts[0]!, ctx);
      }
    }
    // THE WEBSOCKET GLOBAL's cast intersection. A program with no lib.dom
    // reaches the global the only way it can:
    //
    //   (globalThis as typeof globalThis & { WebSocket?: Ctor }).WebSocket
    //
    // and with @types/node adopted `typeof globalThis` ALREADY declares
    // WebSocket, so the property's type is `typeof WebSocket & Ctor` —
    // undici's class object (prototype, the four readyState statics, a
    // construct signature over its own interface: nothing that maps)
    // intersected with the shape the cast was written to assert. The
    // VALUE is one object and exactly one constituent describes it in
    // terms this compiler can build, which is the same reasoning as the
    // handle refinement above, one level up.
    //
    // Deliberately keyed on wsGlobalPlan and nothing weaker: the rule
    // fires only for a construct signature over the full WebSocket API
    // record, and only when every OTHER constituent is unmappable — so
    // it can never DISCARD a representable half. Members the discarded
    // parts contribute keep fencing at their own sites.
    {
      const parts = ts.constituentTypes(widened);
      const mappedParts = parts.map((p) => mapType(p, ctx));
      const wsParts = mappedParts.filter(
        (m) =>
          m !== null &&
          m.kind === "func" &&
          wsGlobalPlan(m, (id) => ctx.shapes.get(id), (id) => ctx.unions.get(id)) !== null,
      );
      if (wsParts.length === 1 && mappedParts.every((m) => m === null || m === wsParts[0])) {
        return wsParts[0]!;
      }
    }
    // A BASE's loosest signature intersected with a NARROWER re-declaration
    // of the same member: `(ctx: Ctx) => unknown` -- all a base interface can
    // promise before it knows the type -- intersected with `(ctx: Ctx) => T`
    // from a generic helper's return type. That is the shape every
    // `defineX<K, T>()` helper produces, and zapo's `defineWaClientPlugin`
    // is one:
    //
    //   function define<K extends string, T, E = {}>(...): Definition & {
    //     readonly exposeAs: K
    //     readonly setup: (ctx: Ctx) => T      // Definition.setup is
    //     readonly __pluginEvents?: E          //   (ctx: Ctx) => unknown
    //   }
    //
    // The OUTER intersection is an ordinary record merge and resolves fine.
    // It failed only because it could not intern the `setup` FIELD, whose
    // type is this nested function intersection -- so the whole plugin value
    // reported SC2008 "this intersection resolves to no runtime shape", and
    // that one construct was the entire remaining distance between
    // @zapo-js/wam and a build (measured: 2 blockers left at its entry, this
    // and its SC2004 cascade, over 46,036 statements).
    //
    // `unknown` constrains nothing, so `(P) => unknown` is the TOP function
    // type over its parameter list: every value of the intersection is a
    // function of the OTHER signature, and keeping that one discards no
    // information about the value. Node stores one closure; this names it.
    //
    // Deliberately narrow, because the general rule needs an assignability
    // query this facade does not carry:
    //   - every constituent is a PLAIN function type (one call signature, no
    //     properties, no construct signature), so the chalk
    //     function-with-properties shape and every branded intersection are
    //     untouched;
    //   - exactly ONE constituent returns something other than `unknown`;
    //   - the parameter lists are IDENTICAL as mapped IR, so nothing is
    //     silently widened or narrowed on the way in.
    // `any` is deliberately NOT admitted: it is a different question (an
    // unchecked hole, not a top type) and the dyn rules own it.
    {
      const parts = ts.constituentTypes(widened);
      const plainFn = (t: ts.Type): boolean =>
        checker.getCallSignatures(t).length === 1 &&
        checker.getConstructSignatures(t).length === 0 &&
        checker.getPropertiesOfType(t).length === 0;
      if (parts.length >= 2 && parts.every(plainFn)) {
        const rets = parts.map((t) => checker.getReturnTypeOfSignature(checker.getCallSignatures(t)[0]!));
        const keepIdx = rets.findIndex((r) => (r.flags & ts.TypeFlags.Unknown) === 0);
        const onlyOne = rets.filter((r) => (r.flags & ts.TypeFlags.Unknown) === 0).length === 1;
        if (keepIdx >= 0 && onlyOne) {
          const mappedFns = parts.map((t) => mapType(t, ctx));
          const keep = mappedFns[keepIdx];
          if (
            keep !== null && keep !== undefined && keep.kind === "func" &&
            mappedFns.every(
              (m) =>
                m !== null && m.kind === "func" && m.params.length === keep.params.length &&
                m.params.every((q, i) => typeEquals(q, keep.params[i]!)),
            )
          ) {
            return keep;
          }
        }
      }
    }
    // MIXIN instance intersections (`Tagged.C & Derived` — values built
    // through a mixin result): the chain structure names the unique
    // pinned instantiation; ambiguity stays unmapped (the hook's rules).
    {
      const viaMixin = ctx.mixinIntersectionInstance?.(widened);
      if (viaMixin) {
        contextResolutions++;
        return viaMixin;
      }
    }
    // A CLASS INSTANCE intersected with a PROTOCOL interface the class already satisfies: `Readable & AsyncIterable<T>` (mongodb's
    // AbstractCursor.stream()), `Server & EventEmitter`-style spellings. When the one mappable constituent is assignable to every other
    // constituent, the set of values of the intersection IS the set of values of that constituent (P <= Q makes P & Q = P), so the
    // intersection maps to it: the value is the class instance, its protocol members are the class's own (a Readable already has
    // [Symbol.asyncIterator]). The test is the checker's own assignability, not a name match, so a class that does not provide a member
    // of the interface, or provides it with an incompatible type, is NOT claimed here and keeps its refusal.
    {
      const parts = ts.constituentTypes(widened);
      const mappedAll = parts.map((p) => ({ p, m: (p.flags & ts.TypeFlags.Object) !== 0 ? mapType(p, ctx) : null }));
      const objectish = mappedAll.every((x) => (x.p.flags & ts.TypeFlags.Object) !== 0 && checker.getConstructSignatures(x.p).length === 0);
      if (objectish) {
        // the constituent every other one is assignable FROM: it alone carries the value (the interface parts may map to a lossy
        // shape of their own, as Iterable<T> does to an array, or to none)
        // ... and it must also CARRY every member the others name: assignability alone admits a part whose extra members are all
        // optional (an options interface the value merely lacks), and mapping to the carrier would silently drop those members.
        const nameOf = (q: ts.Symbol): string => (q as unknown as { escapedName?: string }).escapedName ?? q.name;
        const carries = (x: ts.Type, y: ts.Type): boolean => {
          const have = new Set(checker.getPropertiesOfType(x).map(nameOf));
          // an index signature is a member too (`{ $ref: string } & Document`: the literal does not carry Document's open keys)
          if (checker.getIndexInfosOfType(y).length > checker.getIndexInfosOfType(x).length) return false;
          return checker.getPropertiesOfType(y).every((q) => have.has(nameOf(q)));
        };
        const dom = mappedAll.find(
          (x) =>
            x.m !== null && x.m.kind !== "dyn" &&
            mappedAll.every((y) => y === x || (checker.isTypeAssignableTo(x.p, y.p) && carries(x.p, y.p))),
        );
        if (dom !== undefined) return dom.m;
      }
    }
    // A PRIMITIVE intersected with an object that has real members, and
    // nothing above claimed it: `number & { low: number; high: number;
    // unsigned: boolean }` -- how protobuf typings spell "a number, or the
    // Long object this becomes past 2^53". The value really is one or the
    // other at runtime, so the checked-dynamic tree is what represents it:
    // members read through the dyn, arithmetic exits through a dynCheck,
    // and a lying value throws instead of being misread.
    //
    // Mapping it to the PRIMITIVE instead would be simpler and wrong -- a
    // Long object read as an f64 is garbage, silently. Last resort on
    // purpose: the empty-object refinement above still answers first, so a
    // branded `string & { tag }` keeps whatever the rules there decide.
    {
      const parts = ts.constituentTypes(widened);
      const PRIM2 =
        ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike;
      const prims = parts.filter((p) => (p.flags & PRIM2) !== 0);
      const objs = parts.filter((p) => (p.flags & ts.TypeFlags.Object) !== 0);
      if (
        prims.length === 1 &&
        objs.length === parts.length - 1 &&
        objs.length > 0 &&
        objs.every(
          (o) =>
            checker.getPropertiesOfType(o).length > 0 &&
            checker.getCallSignatures(o).length === 0 &&
            checker.getConstructSignatures(o).length === 0,
        )
      ) {
        return DYN;
      }
    }
  }
  // symbol, but with construct signatures — that is the STATIC side, and
  // it maps to classval below.
  const widenedSym = widened.getSymbol();
  // An interface that EXTENDS a program class and whose OWN members all
  // SHADOW members the class already declares is a pure RE-TYPING of it:
  // nothing new exists at runtime, so an instance of that interface IS an
  // instance of the class. This is the shape a package uses to publish a
  // class behind an interface --
  //
  //     class Impl extends EventEmitter { … }        // unexported
  //     export interface C<E = {}> extends Impl {
  //       on<K extends keyof E>(event: K, l: E[K]): this   // re-typed
  //     }
  //     export const C = Impl as unknown as CCtor
  //
  // -- typically to give `on`/`emit` event-map-typed overloads the class
  // itself cannot express. Mapping the interface STRUCTURALLY instead
  // would make the published type a record that no instance of the class
  // can satisfy, so every use of the published surface fences.
  {
    const viaRetyping = interfaceRetypingClassInstance(checker, widened, widenedSym, ctx);
    if (viaRetyping) return mapType(viaRetyping, ctx);
  }
  // A JavaScript PRE-CLASS CONSTRUCTOR the frontend recognized as a class.
  // Checked before the ClassDeclaration arm because the declaration here is a
  // FunctionDeclaration/FunctionExpression, which that arm does not admit --
  // the instance type would otherwise fall through to the structural mapping
  // and the synthesized class would type nothing.
  // The property test comes FIRST so this costs one comparison, not two
  // signature queries per object type, whenever the arm is off (the Lowerer
  // installs the hook only when it is on).
  if (ctx.protoClassInstance !== undefined) {
    const protoDecl = widenedSym ? checker.valueDeclarationOf(widenedSym) : undefined;
    if (
      protoDecl &&
      (ts.isFunctionDeclaration(protoDecl) || ts.isFunctionExpression(protoDecl) ||
        ts.isVariableDeclaration(protoDecl)) &&
      !protoDecl.getSourceFile().isDeclarationFile &&
      // The INSTANCE type, never the constructor function's own type: a call
      // signature here means `typeof Box` (or `Box.prototype`, which the
      // checker answers as the function type -- measured), and mapping that
      // to the instance would type a function value as an object.
      checker.getConstructSignatures(widened).length === 0 &&
      checker.getCallSignatures(widened).length === 0 &&
      ctx.isProgramFile(protoDecl.getSourceFile())
    ) {
      const viaProto = ctx.protoClassInstance?.(protoDecl);
      if (viaProto) {
        contextResolutions++;
        return viaProto;
      }
    }
  }
  const classDecl0 = widenedSym ? checker.valueDeclarationOf(widenedSym) : undefined;
  // One class across the declaration/twin boundary: a class declared in a
  // `.d.ts` whose `.js` twin was compiled maps as the TWIN's class.
  const classDecl =
    classDecl0 && ts.isClassDeclaration(classDecl0) && classDecl0.getSourceFile().isDeclarationFile
      ? (ctx.declTwinClassDecl?.(classDecl0) ?? classDecl0)
      : classDecl0;
  if (
    classDecl &&
    (ts.isClassDeclaration(classDecl) || ts.isClassExpression(classDecl)) &&
    // Nameless class DECLARATIONS are legal only as `export default class
    // {}` — classNamer spells them "%anon" (unique per file), the same
    // name their collection registered.
    !classDecl.getSourceFile().isDeclarationFile &&
    checker.getConstructSignatures(widened).length === 0
  ) {
    // Declared OUTSIDE the lowered program (reached through the type world
    // alone — jsdoc `typeof import()` over a never-required module): the
    // class will never register, so the instance type is unmappable, not
    // an object type naming a struct that cannot exist.
    if (!ctx.isProgramFile(classDecl.getSourceFile())) return null;
    // The class inside a MIXIN function: per-call-site instantiations
    // share this one node — the CURRENT instantiation (collecting or
    // lowering) is the answer; outside any mixin context the node's type
    // stays unmapped (nothing names a call site).
    {
      const viaMixin = ctx.mixinClassInstance?.(classDecl);
      if (viaMixin) {
        contextResolutions++;
        return viaMixin;
      }
    }
    // A class expression inside a function/static block mints a distinct
    // class per evaluation: its INSTANCE type is the one IR class the body
    // lowers to when the shape is covered (evalClassNode), unmappable
    // otherwise.
    if (ctx.evalClassNode?.(classDecl) !== true && classExprNeverRegisters(classDecl)) return null;
    // A GENERIC class's instance type (`Box<number>`) maps to the concrete
    // INSTANTIATION's class (`Box%0`), registered on demand — the Lowerer
    // hook owns the instance table (monomorphization by flow).
    if (classDecl.typeParameters) {
      memoSensitivity++;
      return ctx.genericClassInstance ? ctx.genericClassInstance(classDecl, widened) : null;
    }
    return { kind: "object", className: classNamer(classDecl) };
  }
  // The class STATIC side (`typeof C` — the class name as a value): the
  // same symbol WITH its construct signatures. Program classes only; lib
  // and package statics keep their fences.
  if (
    classDecl &&
    (ts.isClassDeclaration(classDecl) || ts.isClassExpression(classDecl)) &&
    !classDecl.getSourceFile().isDeclarationFile &&
    checker.getConstructSignatures(widened).length > 0
  ) {
    if (!ctx.isProgramFile(classDecl.getSourceFile())) return null;
    // The MIXIN class node's static side (`typeof C` inside the mixin):
    // the current instantiation's classval, like the instance type above.
    {
      const viaMixin = ctx.mixinClassInstance?.(classDecl);
      if (viaMixin?.kind === "object") {
        contextResolutions++;
        return { kind: "classval", className: viaMixin.className };
      }
    }
    // The static side of an evaluated class is the per-evaluation OBJECT.
    if (ctx.evalClassNode?.(classDecl) === true) {
      return { kind: "object", className: evalStaticClassName(classNamer(classDecl)) };
    }
    if (classExprNeverRegisters(classDecl)) return null;
    // A GENERIC class's static side: only an INSTANTIATED one maps — an
    // instantiation expression's type (`Box<number>` as a value) carries a
    // construct signature returning the concrete instance, which maps to
    // the instantiation's classval. Uninstantiated `typeof Box` keeps the
    // type parameter in the construct signature's return — unmapped (the
    // family has no thunk and no single constructor ABI).
    if (classDecl.typeParameters) {
      const ctorSigs = checker.getConstructSignatures(widened);
      if (ctorSigs.length !== 1) return null;
      const inst = mapType(checker.getReturnTypeOfSignature(ctorSigs[0]!), ctx);
      return inst?.kind === "object" ? { kind: "classval", className: inst.className } : null;
    }
    return { kind: "classval", className: classNamer(classDecl) };
  }
  // Constructor-signature TYPES (`new (…) => T`, an interface with one
  // construct signature): slots typed as constructables hold class
  // values whose instance type is T — classval of T's class. The spelled
  // signature is not part of the IR type: every value legally in the slot
  // shares the class's own completed constructor ABI (the upcast rule),
  // which is what newValue completes against. Only single-signature
  // constructables over PROGRAM class instances map; overload sets and
  // lib/package constructables stay unmapped (their fences name them).
  {
    const ctorSigs = checker.getConstructSignatures(widened);
    if (ctorSigs.length === 1 && checker.getCallSignatures(widened).length === 0) {
      const inst = mapType(checker.getReturnTypeOfSignature(ctorSigs[0]!), ctx);
      if (
        inst?.kind === "object" &&
        !RUNTIME_ERROR_CLASSES.has(inst.className) &&
        inst.className !== RUNTIME_EMITTER_CLASS &&
        !RUNTIME_STREAM_CLASSES.has(inst.className)
      ) {
        return { kind: "classval", className: inst.className };
      }
      // A constructable whose instance type is an INTERFACE rather
      // than a program class (`new (url: string) => RawWebSocket` —
      // the injection point a transport keeps for its socket
      // implementation). There is no class to name, but a
      // constructor IS a callable producing the instance, so the
      // slot maps to that function type: records holding one
      // compile, which is what an OPTIONAL injection point needs,
      // and it is almost always optional and unset.
      //
      // The VALUE side is not opened by this: assigning a class to
      // the slot needs a classval-to-thunk conversion, and `new`
      // through the slot needs the construct path — both keep
      // their fences, so nothing can be built or called through it
      // while only the type is here.
      if (inst?.kind === "record") {
        const sigDecl = checker.signatureDeclaration(ctorSigs[0]!);
        // Both spellings: `interface C { new (…): T }` gives a construct
        // SIGNATURE, `type C = new (…) => T` a constructor TYPE node.
        const sigParams =
          sigDecl !== undefined &&
          (ts.isConstructSignatureDeclaration(sigDecl) || ts.isConstructorTypeNode(sigDecl))
            ? sigDecl.parameters
            : undefined;
        if (sigParams !== undefined) {
          const params: IrType[] = [];
          let ok = true;
          for (const prm of sigParams) {
            const pt = mapType(checker.getTypeAtLocation(prm.name), ctx);
            if (!pt) { ok = false; break; }
            params.push(pt);
          }
          if (ok) return funcOf(params, inst);
        }
      }
    }
  }
  // Map<K, V>: a reference to the standard library's Map interface —
  // provenance, not the name (a user's own `interface Map` maps as a record
  // like any other). Keys are fenced to f64/string (SameValueZero hashing),
  // values to the supported kinds (see isSupportedMapValue); anything
  // outside stays unmapped — callers report the component fence (SC2009)
  // naming the offending half, as does the `new Map` lowering per site.
  const psym = widened.getSymbol();
  const isStdlibInterface = (name: string): boolean =>
    psym?.name === name &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    );
  // `Readonly<Uint8Array>` and friends: the homomorphic mapped type erases
  // the interface identity into an anonymous index signature, so every
  // named-interface test below misses and the value reports as an
  // unsupported index shape. A typed array's readonly-ness is a
  // COMPILE-TIME modifier over a runtime representation that carries no
  // per-element mutability of its own -- `Readonly<T>` IS a T at runtime --
  // so the alias unwraps to the same bytes kind. Deliberately narrow: only
  // the stdlib alias (provenance-checked, never a user's shadowing
  // `Readonly`), only over an argument that maps to bytes. Record and
  // type-parameter arguments keep their existing paths
  // (mapGenericUtilityAlias, the mapped-shape branch), so nothing that
  // mapped before changes.
  {
    const alias = widened.getAliasSymbol();
    const aliasArgs = widened.getAliasTypeArguments() ?? [];
    const inner = aliasArgs[0];
    if (
      alias?.name === "Readonly" &&
      aliasArgs.length === 1 &&
      inner !== undefined &&
      checker.declarationsOf(alias).some(
        (d) => ts.isTypeAliasDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
      )
    ) {
      const mapped = mapType(inner, ctx);
      if (mapped?.kind === "bytes") return mapped;
    }
  }
  // The builtin Error classes: references to the LIB's Error/TypeError/
  // RangeError/SyntaxError interfaces map to the runtime-provided class
  // hierarchy (provenance, not the name — a user's own `class Error`
  // resolved through the class-instance branch above, and a user
  // `interface Error` maps as a record). The '%'-prefixed IR names are the
  // RUNTIME_ERROR_CLASSES table's; the Lowerer registers the matching
  // ClassInfos eagerly, so every consumer of the class name finds them.
  for (const [irName, rec] of RUNTIME_ERROR_CLASSES) {
    if (isStdlibInterface(rec.lib)) return { kind: "object", className: irName };
  }
  // The lib's `Object` interface is a TOP type: tsc admits every
  // non-nullish value into an `Object` slot (`const x: Object = "s"`), so
  // it lowers like `unknown` (the dyn) — the same rule as `object` and
  // the empty object type, provenance-checked so a user's own `interface
  // Object` still maps as a record. Its Object.prototype member surface
  // (`x.toString()`) fences at each use site, never silently.
  if (isStdlibInterface("Object")) return DYN;
  // events.EventEmitter: the runtime-provided emitter base class (the
  // Error-hierarchy precedent — user subclasses resolved through the
  // class-instance branch above). Both type layers declare it in the
  // "events" ambient module — the fallback as a class, @types/node as a
  // (generic) class plus a same-named interface — and @types/node's
  // NodeJS.EventEmitter interface (the structural surface net.Socket
  // et al. extend) is the same runtime value. Provenance-checked.
  if (
    psym?.name === "EventEmitter" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        (isDeclaredInAmbientModule(d, "events") || isDeclaredInAmbientNamespace(d, "NodeJS")),
    )
  ) {
    return { kind: "object", className: RUNTIME_EMITTER_CLASS };
  }
  // readline.Interface: the interface value is an f64 handle into the
  // runtime's registry (the Timeout-id precedent). The NAME is generic,
  // so the provenance check adds the enclosing ambient module, like
  // net.Server (@types/node also declares Interface in
  // readline/promises — that one stays unmapped and fences).
  if (
    psym?.name === "Interface" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "readline"),
    )
  ) {
    return F64;
  }
  // diagnostics_channel.Channel: the channel value is an f64 handle into
  // the runtime's channel registry (the readline.Interface precedent —
  // Node's channels are process-lived too, its WeakRef machinery aside).
  // Provenance: the name is specific enough that stdlib-file provenance
  // plus the ambient module suffices for both the fallback declarations
  // and @types/node's class Channel<StoreType, ContextType>.
  if (
    psym?.name === "Channel" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "diagnostics_channel"),
    )
  ) {
    return DYN; /* a HANDLE box (scr_dc.c): identity survives every dyn crossing */
  }
  // async_hooks.AsyncLocalStorage: the store value is an f64 handle into
  // the runtime's store id space (the Channel story — stores are
  // process-lived; contexts ride the fiber machinery).
  if (
    psym?.name === "AsyncLocalStorage" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "async_hooks"),
    )
  ) {
    return F64;
  }
  // diagnostics_channel.TracingChannel: the same f64-handle story over the
  // runtime's tracing registry (five event channels per entry).
  if (
    psym?.name === "TracingChannel" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "diagnostics_channel"),
    )
  ) {
    return DYN; /* a HANDLE box (scr_dc.c): identity survives every dyn crossing */
  }
  // dns.Resolver: the runtime's own resolver object (scr_dgram.c), held as a
  // checked-dynamic value like a diagnostics_channel Channel; `new` goes
  // through dyn.construct and the member calls through the Resolver method
  // lowering (lower-dgram.ts), which fences every member the object does not
  // answer. dns/promises' class of the same name is a different module.
  if (
    psym?.name === "Resolver" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "dns"),
    )
  ) {
    return DYN;
  }
  // string_decoder.StringDecoder: the decoder value is a two-field record
  // — the CANONICAL encoding name (construction normalizes aliases; the
  // `.encoding` property reads it) and the f64 packing the pending
  // partial sequence (the %strdec helpers' state cell). Provenance-
  // checked like Stats; construction and the write/end methods are
  // special-cased in lowerNew / lowerStringDecoderMethodCall.
  //
  // The encoding field is named `encoding` and IS in declaredOrder,
  // because that is Node's own answer: `Object.keys(new
  // StringDecoder("utf8"))` is `["encoding"]` and `JSON.stringify` of one
  // is `{"encoding":"utf8"}` (v25.9.0, measured). The field already held
  // exactly that value under the private name `%enc`, so the visible key
  // costs nothing and buys the whole enumeration surface; hiding both
  // fields instead would have answered `[]` and `{}`, which is Node's
  // answer for neither. `%pending` stays out of declaredOrder — it is
  // Node's `Symbol(kNativeDecoder)`, an internal slot with no key — and
  // travels through the dyn boundary in the slot table
  // (internalSlotFields). Before that it was an ordinary member and a
  // decoder crossing into `unknown` printed
  // {"%enc":"utf8","%pending":8577538} — the packed partial-sequence
  // bytes, on stdout, as a number.
  if (
    psym?.name === "StringDecoder" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "%pending", type: F64 },
          { name: "encoding", type: STRING },
        ],
        false,
        undefined,
        ["encoding"],
        // Node prints `StringDecoder { encoding: 'utf8',
        // Symbol(kNativeDecoder): <Buffer 00 00 00 00 00 00 01> }`. The
        // PREFIX is exact; the symbol is deliberately NOT named here
        // (IrBuiltinRendering) -- Node's value under it is the seven-byte
        // native decoder state and this tier holds a packed f64, so the
        // rendering stays short of Node's by that one line rather than
        // printing the compiler's own number in its place.
        { ctorName: "StringDecoder" },
      ),
    };
  }
  // Promise.withResolvers's return type — `{ promise, resolve, reject }`
  // from the overrides declaration (or es2024's PromiseWithResolvers,
  // the same shape): a real data record, but its anonymous literal lives
  // in a declaration file, which recordProvenanceOk rightly refuses for
  // lib type worlds. Map it manually with the executor's own scriptc
  // field shapes (plain-value resolve — () => void for Promise<void> —
  // and the Error-pinned reject), so both the destructured and the
  // record-holding binding forms compile. User-declared literals with
  // these member names keep the ordinary record path (their declarations
  // are not in declaration files).
  if (
    flags & ts.TypeFlags.Object &&
    (psym ? checker.declarationsOf(psym).length : 0) > 0 &&
    (psym ? checker.declarationsOf(psym) : []).every((d) => d.getSourceFile().isDeclarationFile)
  ) {
    const props = checker.getPropertiesOfType(widened);
    if (
      props.length === 3 &&
      ["promise", "resolve", "reject"].every((n) => props.some((p) => p.name === n))
    ) {
      const promProp = props.find((p) => p.name === "promise")!;
      const promT = mapType(checker.getTypeOfSymbol(promProp), ctx);
      if (promT?.kind === "promise") {
        const inner = promT.inner;
        return {
          kind: "record",
          shapeId: ctx.shapes.intern(
            [
              { name: "promise", type: promT },
              {
                name: "reject",
                type: { kind: "func", params: [{ kind: "dyn" }], ret: VOID },
              },
              {
                name: "resolve",
                type: { kind: "func", params: inner.kind === "void" ? [] : [inner], ret: VOID },
              },
            ],
            false,
            undefined,
            ["promise", "resolve", "reject"],
          ),
        };
      }
    }
  }
  // NodeJS.ErrnoException (@types/node): an Error with optional
  // code/errno/syscall/path members. The VALUE is a plain runtime error
  // (fs/exec throw sites stamp `code`), so the type maps to the %Error
  // root — `err as NodeJS.ErrnoException` from an Error-typed value is a
  // no-op cast, error-typed listener params accept it, and the `.code`
  // read has its own lowering, as do errno/syscall/path/dest (error.ext).
  if (isStdlibInterface("ErrnoException")) return { kind: "object", className: "%Error" };
  // The fetch ambient slice (Response, RequestInit, AbortSignal): island-
  // backed ambient TYPES — the values behind them live in the embedded
  // engine (fetch's Response, AbortSignal.timeout's signal), so under
  // --dynamic they map to island handles exactly like npm-declared types,
  // and every operation on them rides the engine ops with validated exits
  // at typed boundaries. Provenance, not names: a user's own `interface
  // Response` maps as a record like any other. Without the flag they stay
  // unmapped; the use sites report the per-site requires-dynamic story
  // (the fetch/AbortSignal.timeout lowerings' SC2012, badType's naming
  // for a bare value of the type).
  // Interface OR class declarations (the shipped fallback declares
  // interfaces; @types/node's undici-types declares Response as a class).
  // AbortSignal has a STATIC representation of its own (the abortSignal
  // handle), so it leaves the island group before the check below sends
  // the rest of that group to jsval-or-nothing. It is overwhelmingly an
  // optional field on an options record that the program never touches,
  // and having no type at all is what stops those records — and every
  // class holding one — from compiling. The value surface (the statics,
  // the instance members, AbortController) is not lowered yet and fences
  // per site, so nothing can build or observe a signal from here.
  if (
    psym?.name === "AbortSignal" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return ctx.dynamic ? JSVAL : ABORTSIGNAL_T;
  }
  // AbortController rides the same static representation, and ONLY the
  // static one: under --dynamic the island owns the class and every
  // spelling keeps its existing per-site story, so nothing about that lane
  // moves here. Provenance, not names: a user's own class AbortController
  // maps like any other class.
  if (
    !ctx.dynamic &&
    psym?.name === "AbortController" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return ABORTCONTROLLER_T;
  }
  // Event: Node's global Event (scr_event.c). The value an 'abort' listener
  // receives and what `new Event(type)` builds. Provenance, not names — a
  // user's own `class Event` maps as a class like any other. Static lane
  // only, like AbortController.
  if (
    !ctx.dynamic &&
    psym?.name === "Event" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return EVENT_T;
  }
  // EventTarget: the only EventTarget with a native representation is the
  // AbortSignal, so the stdlib EventTarget type (Event.target /
  // Event.currentTarget, and a parameter typed by it) is that handle. A
  // value of any other EventTarget (a WebSocket, a MessagePort) meeting a
  // slot typed this way fails the exact-type check at the crossing rather
  // than mis-converting.
  if (
    !ctx.dynamic &&
    psym?.name === "EventTarget" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return ABORTSIGNAL_T;
  }
  // Response and Headers leave the island group for the same reason
  // AbortSignal did, and now with a value surface behind them: a STATIC
  // build has its own fetch (scr_fetch_static.c) whose promise fulfills
  // with an ScrResponse. Under --dynamic nothing moves — the island still
  // mints the Response, so the handle stays jsval and every existing
  // engine-op dispatch keeps working.
  if (
    !ctx.dynamic &&
    (psym?.name === "Response" || psym?.name === "Headers") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return psym.name === "Response" ? RESPONSE_T : HEADERS_T;
  }
  // RequestInit and Request leave the island group last, and together,
  // because separating them puts a refusal back where the other one was.
  //
  // `RequestInit` has a VALUE surface (an object literal in a RequestInit
  // slot builds an ScrFetchInit through the same key walk the call site
  // takes, and fetch(url, init) unpacks it), with NO member reads: what
  // the value holds is the folded request head, so a read would answer
  // something other than what the program wrote — lower-fetch.ts's
  // requestInitMemberFence says it at each site.
  //
  // `Request` is a TYPE with no values at all — the AbortSignal
  // precedent, one step further. It is an arm of the ambient fetch
  // signature's input union and nothing else, and mapping it is precisely
  // what makes an options record carrying `typeof fetch` compile.
  // Constructing one is still a refusal, so nothing can build or observe
  // a Request from here.
  //
  // Under --dynamic nothing moves: the island owns both surfaces and
  // RequestInit keeps its jsval row below.
  if (
    !ctx.dynamic &&
    (psym?.name === "RequestInit" || psym?.name === "Request") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return psym.name === "RequestInit" ? REQUESTINIT_T : REQUEST_T;
  }
  if (
    psym &&
    (ISLAND_AMBIENT_TYPES as readonly string[]).includes(psym.name) &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return ctx.dynamic ? JSVAL : null;
  }
  // ReadonlyMap/ReadonlySet are the SAME runtime values as Map/Set — the
  // readonly-ness is a checker-only view (no mutating members on the
  // interface), so both map to the identical IR kinds and the read-side
  // method lowerings (.has/.get/.size/iteration) dispatch unchanged.
  // A WeakMap whose key kind the runtime can watch dying gets REAL weak
  // semantics (ScrWeakMap, scr_weak.c): the table does not retain the key,
  // and the entry is removed inside the key's own free path.
  //
  // isSupportedWeakKey is the fence, and it is narrower than "has identity"
  // on purpose. It admits only kinds whose death passes through a chokepoint
  // this runtime owns ON EVERY ROUTE: `bytes` and untraced arrays through
  // their own releases, and TRACED arrays through scr_cyc_free, where a
  // cycle-headered object's release-side and collector-side deaths converge.
  // Records and class instances stay on the strong ride below, for reasons
  // that are no longer about the collector hook — see isSupportedWeakKey.
  //
  // `object` — the NonPrimitive intrinsic, which lands here as the DYN —
  // is admitted too, and it is the one key type whose safety is settled at
  // RUN time. Its table is keyed on the value's payload rather than on the
  // ScrDyn box (scr_dyn_strict_eq's rule, arm for arm), the stamp switches
  // on the runtime kind in scr_weak.c, and the kinds with no address are
  // refused by set() with Node's own TypeError. What the type admits, the
  // ARGUMENT check narrows again: weakKeyArgIsIdentity refuses a key whose
  // static type already says the runtime would, so a record or a number
  // reaching one of these tables is a diagnostic and not a throw.
  if (isStdlibInterface("WeakMap")) {
    const wargs = checker.getTypeArguments(widened as ts.TypeReference);
    if (wargs.length === 2) {
      const admitted = admitWeakTableIr(checker, wargs[0]!, wargs[1]!, (t) => mapType(t, ctx));
      if (admitted) return weakMapOf(admitted.key, admitted.value);
    }
  }
  // KNOWN LIVE DEFECT, and it predates this change rather than being
  // introduced by it. A WeakMap whose key is a CLASS INSTANCE or a RECORD
  // still rides the ordinary identity-keyed Map, which RETAINS its keys —
  // so such a WeakMap leaks exactly the objects it exists to release, for
  // the whole life of the map. It compiles, and it behaves correctly in
  // every observable way except memory, which is why nothing has caught it.
  //
  // The previous comment here called that "a documented divergence in
  // footprint, not in behaviour" on the grounds that a compiled program
  // cannot observe collection. That reasoning is why the defect survived:
  // for a cache keyed by a long-lived object the divergence is unbounded
  // growth, and "cannot observe it" is not the same as "it does not
  // matter".
  //
  // The collector hook these two were waiting on LANDED (scr_cyc_free), and
  // it was not enough for either of them. A RECORD width-coerces, so the
  // weak entry would be keyed on the copy's address and not the caller's. A
  // CLASS INSTANCE does not coerce, but an ACYCLIC class is emitted with
  // `calloc` and a lean header, never reaches scr_cyc_free at all, and
  // whether a given class is traced is a module-level fixpoint no predicate
  // here can see. Traced ARRAYS are the kind the hook did free up, and they
  // are admitted above. So this note narrows rather than disappears, and it
  // stands for records and class instances until each has its own answer.
  if (
    isStdlibInterface("Map") ||
    isStdlibInterface("ReadonlyMap") ||
    isStdlibInterface("WeakMap")
  ) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    if (args.length !== 2) return null;
    const key = mapType(args[0]!, ctx);
    if (!key || !isSupportedMapKey(key)) return null;
    // A DYN key is a Map over the dynamic tier; a WeakMap keeps its own fence (its keys must be
    // objects, and a strong table would silently hold them).
    if (key.kind === "dyn" && isStdlibInterface("WeakMap")) return null;
    const value = mapType(args[1]!, ctx);
    if (!value || !isSupportedMapValue(value)) return null;
    return isStdlibInterface("WeakMap") ? weakRideMapOf(key, value) : mapOf(key, value);
  }
  // Set<T>: Map's sibling — same provenance rule, elements fenced to Map's
  // KEY kinds (f64/string, SameValueZero). Anything else stays unmapped;
  // the `new Set` lowering names the offending element type specifically.
  if (isStdlibInterface("Set") || isStdlibInterface("ReadonlySet")) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    if (args.length !== 1) return null;
    const elem = mapType(args[0]!, ctx);
    if (!elem || !isSupportedSetElem(elem)) return null;
    return setOf(elem);
  }
  // RegExp: a reference to the lib RegExp interface — provenance, not the
  // name (a user's own `interface RegExp` maps as a record). Regex values
  // are literals interned as immortal statics; the kind is fenced out of
  // array elements, union arms, and Map keys/values above/below.
  if (isStdlibInterface("RegExp")) {
    return { kind: "regex" };
  }
  // Typed arrays: references to the lib's Uint8Array/Uint32Array/
  // Float32Array interfaces (provenance, not names). The es2022+ lib
  // declares them generic over the backing buffer (`Uint8Array<ArrayBuffer>`
  // in error text) — the type argument is irrelevant here: no views exist,
  // every value owns its storage. The other TypedArray flavors stay
  // unmapped (the record path's index-signature check rejects them).
  // RegExpMatchArray (s.match's result) IS a string[] here — the honest
  // slice: [whole match, ...captures] (a nonparticipating capture reads
  // "" — SEMANTICS.md). The `.index`/`.input`/`.groups` extras fence per
  // member like any other unlowered array property.
  if (isStdlibInterface("RegExpMatchArray")) return arrayOf(STRING);
  // TemplateStringsArray (a tag function's first parameter): a string[] —
  // the cooked spans the templateStrings site value carries. The `.raw`
  // extra fences per member like RegExpMatchArray's `.index`/`.input`.
  if (isStdlibInterface("TemplateStringsArray")) return arrayOf(STRING);
  // RegExpExecArray (matchAll's row type): the same honest slice.
  if (isStdlibInterface("RegExpExecArray")) return arrayOf(STRING);
  // RegExpStringIterator<RegExpExecArray> (matchAll's checker result): the
  // VALUE-position spelling of the eager drain — the intrinsic already
  // materializes string[][] (lazy vs eager is unobservable: strings are
  // immutable and the spec clones the regex at the call), so a stored
  // `const urlMatches = output.matchAll(re)` types as exactly that array.
  if (isStdlibInterface("RegExpStringIterator")) return arrayOf(arrayOf(STRING));
  // NodeJS.Timeout / the fallback `Timeout` interface (setTimeout's return)
  // maps to F64 — the numeric timer handle. The `.ref`/`.unref`/`.hasRef`
  // methods lower over that handle (loop-liveness bookkeeping); `Timeout |
  // null` becomes `number | null`, and clearTimeout/clearInterval take the
  // handle. Provenance-checked like the other named interfaces.
  if (isStdlibInterface("Timeout")) return F64;
  // NodeJS.Immediate / the fallback `Immediate` (setImmediate's return):
  // the same numeric-handle story over the check-phase queue — its own id
  // space, so clearTimeout of an Immediate no-ops like Node.
  if (isStdlibInterface("Immediate")) return F64;
  // TextEncoder is STATELESS — its only observable state is the constant
  // `encoding` ("utf-8"); encode() is a pure string→bytes transform. So it
  // maps to that encoding STRING, the Timeout-handle idiom (an opaque
  // stdlib object represented by the one value it carries). The checker
  // keeps the surfaces apart, so nothing can do string operations on a
  // TextEncoder; `encoding` reads the value itself and encode() ignores
  // the receiver. Divergence: inspecting one prints "utf-8" rather than
  // `TextEncoder {}`.
  // TextDecoder joins it on the SAME footing, because the constructor
  // fences on every argument: the options that would give an instance
  // state of its own (fatal, ignoreBOM) cannot be spelled, and the only
  // constructible decoder is the default utf-8 one. So it too carries
  // nothing but its `encoding`.
  // (@types/node declares them as CLASSES, so this one checks both forms.)
  if (
    (psym?.name === "TextEncoder" || psym?.name === "TextDecoder") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return STRING;
  }
  // A program's ambient `declare const TextDecoder` with a module type alias of the
  // same name (bson's shape): the alias symbol names the type, and the proven shape
  // (codec-shadow.ts) makes it the codec's string, not a record.
  if (ambientCodecName({ checker, isStdlibFile: ctx.isStdlibFile }, widened.getAliasSymbol()) !== null) {
    return STRING;
  }
  // ArrayBuffer: the OPAQUE bytes flavor. It rides the same ScrBytes
  // representation as the typed arrays -- which is what makes the VIEW
  // relationship work for free: `new Uint8Array(buf)` is the ordinary
  // backing alias DataView/subarray/Buffer.slice already use (chain depth
  // 1), and `.buffer` hands back the owner. It is a DISTINCT IR type from
  // bytes<u8> so that `x instanceof Uint8Array` can still discriminate an
  // `ArrayBuffer | Uint8Array` arm -- the test that rules out mapping the
  // two to one type. Members lower per-member like any stdlib surface.
  // SharedArrayBuffer only as a TYPE: no lowering builds one as a value, so
  // lib's `ArrayBufferLike` (what `buf.buffer` is declared) is an ArrayBuffer.
  if (isStdlibInterface("ArrayBuffer") || isStdlibInterface("SharedArrayBuffer")) return bytesOf("buf");
  if (isStdlibInterface("Uint8Array")) return bytesOf("u8");
  if (isStdlibInterface("Uint8ClampedArray")) return bytesOf("u8c");
  if (isStdlibInterface("Float16Array")) return bytesOf("f16");
  if (isStdlibInterface("BigInt64Array")) return bytesOf("i64");
  if (isStdlibInterface("BigUint64Array")) return bytesOf("u64");
  if (isStdlibInterface("Uint32Array")) return bytesOf("u32");
  // Int32Array: the signed 32-bit kind (element reads sign-extend, writes
  // ToInt32-wrap) — the Atomics.wait sleep idiom constructs one over a
  // SharedArrayBuffer, and the i32 semantics hold for every other use.
  if (isStdlibInterface("Int32Array")) return bytesOf("i32");
  if (isStdlibInterface("Float32Array")) return bytesOf("f32");
  // Float64Array: the element IS the runtime's own double, so reads and
  // writes are exact — no coercion step, unlike every other kind.
  if (isStdlibInterface("Float64Array")) return bytesOf("f64");
  // Int8Array: the signed 8-bit kind — reads sign-extend, writes ToInt8-wrap.
  if (isStdlibInterface("Int8Array")) return bytesOf("i8");
  // The 16-bit pair. Int16Array is PCM audio's element — zapo's own audio
  // path (voip/media) is typed in it — and Uint16Array is its unsigned
  // twin. Reads sign- or zero-extend; the WRITE is one store for both
  // (ToInt16 and ToUint16 are the same 16 bits of ToUint32's residue),
  // so `new Int16Array([70000])[0]` is 4464 and `new Uint16Array([-1])[0]`
  // is 65535 without a second coercion path.
  if (isStdlibInterface("Int16Array")) return bytesOf("i16");
  if (isStdlibInterface("Uint16Array")) return bytesOf("u16");
  // ArrayBufferView: the ABSTRACT byte-view base ({ buffer, byteLength,
  // byteOffset } — no index signature). Every typed array and DataView
  // satisfies it, and it appears only as an opaque "some byte view" handle
  // (e.g. a `ArrayBufferView | Uint8Array` field that is a Uint8Array at
  // every value). It rides the u8 view representation like DataView: the
  // abstract type exposes no elements (no index signature), so a concrete
  // flavor is only ever observed after an `instanceof` narrow, which
  // re-establishes it. `.buffer` hands back the owner; `.byteLength`/
  // `.byteOffset` are the numeric extents. Distinct from bytes<buf>
  // (ArrayBuffer) so `instanceof Uint8Array` still discriminates the
  // `ArrayBuffer | ArrayBufferView | Uint8Array` union into its two
  // representations, and the two u8-view arms collapse (same IR type).
  if (isStdlibInterface("ArrayBufferView")) return bytesOf("u8");
  // DataView: the ONE view kind — a u8 bytes value whose runtime
  // representation borrows (aliases) its owner's storage, so reads through
  // it see writes to the source exactly like JS. The checker keeps the
  // DataView and typed-array member surfaces apart; at the IR level both
  // are bytes<u8>.
  if (isStdlibInterface("DataView")) return bytesOf("u8");
  // Node's Buffer IS a Uint8Array subclass — ONE runtime representation
  // (the u8 bytes kind). Declared `interface Buffer` by the shipped
  // fallback and by @types/node (whose NonSharedBuffer alias resolves to
  // the same symbol); provenance-checked like URL.
  if (
    psym?.name === "Buffer" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return bytesOf("u8");
  }
  // URL: the WHATWG URL instance type — declared as a global `interface
  // URL` (the shipped fallback, and @types/node's globals) AND as `class
  // URL` in @types/node's "url" module (`new URL(x)` types as the class's
  // instance type). Provenance, not the name: a user's own URL maps as a
  // record/class like any other.
  if (
    psym?.name === "URL" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "url" };
  }
  // URLSearchParams: the WHATWG live query view — declared as a global
  // interface by the shipped fallback and by @types/node (plus `class
  // URLSearchParams` in the "url" module). Provenance-checked like URL.
  if (
    psym?.name === "URLSearchParams" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "searchParams" };
  }
  // fs.Stats: @types/node's `class Stats` (module "fs") or the fallback
  // declarations' interface. Provenance-checked like URL.
  if (
    psym?.name === "Stats" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "stats" };
  }
  // child_process.SpawnSyncReturns: @types/node's generic interface (the
  // Buffer/string split is re-checked at the stdout/stderr READ — status
  // reads work either way) or the fallback declarations' plain interface.
  // Provenance-checked like Stats.
  if (
    psym?.name === "SpawnSyncReturns" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "spawnRes" };
  }
  // child_process.ChildProcess: @types/node's class or the fallback
  // declarations' interface. Provenance-checked like Stats.
  // generateKeyPair(Sync)'s result pair — two KeyObjects, nothing else.
  if (
    psym?.name === "KeyPairKeyObjectResult" &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern([
        { name: "privateKey", type: { kind: "keyobj" } },
        { name: "publicKey", type: { kind: "keyobj" } },
      ]),
    };
  }

  // The JWK of an X25519/Ed25519 key. @types/node spells JsonWebKey as
  // every JWK member across every algorithm plus a string index signature;
  // for these two curves Node fills exactly kty, crv, x, and (private only)
  // d. Mapping to that fixed shape lets the export compile; a read of any
  // OTHER member — an RSA n/e, an EC y — fences at the read instead of
  // answering undefined, which is the honest failure for a key that could
  // never carry one.
  if (
    psym?.name === "JsonWebKey" &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    const optStr = withUndefinedArm(STRING, ctx.unions);
    if (!optStr) return null;
    return {
      kind: "record",
      // Every member keeps the undefined arm @types/node declares: only `d`
      // is genuinely absent for a public key, but a shape that promised
      // `string` where the checker says `string | undefined` would disagree
      // with tsc at every read.
      shapeId: ctx.shapes.intern([
        { name: "crv", type: optStr },
        { name: "d", type: optStr },
        { name: "kty", type: optStr },
        { name: "x", type: optStr },
      ]),
    };
  }

  // node:crypto KeyObject — the opaque handle createPrivateKey/
  // createPublicKey/generateKeyPair produce and diffieHellman/sign/verify
  // consume. Only X25519 and Ed25519 keys can live in one here; the runtime
  // refuses any other DER framing at construction.
  if (
    psym?.name === "KeyObject" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "keyobj" };
  }

  // node:crypto Hash — the handle createHash mints. The FUSED chain
  // (createHash(a).update(d).digest(e)) is still lowered as one libCall
  // with no handle in sight; this mapping is what lets the handle exist
  // as an ordinary value when the chain is broken up — bound to a
  // variable, handed to a function, updated in a loop, returned.
  // Module-checked like SecureContext: @types/node declares `class Hash`
  // inside `declare module "crypto"` and the shipped fallback mirrors it
  // as an interface.
  if (
    psym?.name === "Hash" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "crypto"),
    )
  ) {
    return { kind: "hash" };
  }

  // node:crypto Cipher / Decipher. SEVERAL names map, not two: @types/node
  // gives createCipheriv an overload per mode family, so an aes-256-gcm
  // call is typed `CipherGCM` while an aes-256-cbc call takes the GENERIC
  // overload — the same runtime handle either way, and the GCM-only
  // members are fenced by the runtime state, not by the name.
  //
  // The generic overload's result is spelled `Cipheriv` by the real
  // @types/node (a class extending stream.Transform) and `Cipher` by the
  // packaged fallback ambient, so BOTH have to be listed. Only `Cipher`
  // was, which is why an aes-256-gcm call compiled while the cbc and ctr
  // calls beside it did not: the CALL lowered, and then the local's own
  // declared type had no mapping.
  //
  // Adding the generic name cannot widen what compiles to a wrong cipher.
  // Nothing but a lowered createCipheriv/createDecipheriv call produces
  // this handle, and that lowering already requires the ALGORITHM to be a
  // string literal in LOWERED_CIPHER_ALGS (the three AES-256 modes) —
  // so `createCipheriv('aes-128-cbc', ...)`, also typed `Cipheriv`, still
  // refuses at the call. `CipherChaCha20Poly1305` is deliberately NOT
  // here: its algorithm is refused at the call too, and mapping the name
  // would only serve a declared parameter, for which answering "the
  // AES-256 handle" would be a lie.
  if (
    (psym?.name === "Cipher" || psym?.name === "Cipheriv" || psym?.name === "CipherGCM" ||
      psym?.name === "CipherCCM" || psym?.name === "CipherOCB") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "crypto"),
    )
  ) {
    return { kind: "cipher" };
  }
  if (
    (psym?.name === "Decipher" || psym?.name === "Decipheriv" || psym?.name === "DecipherGCM" ||
      psym?.name === "DecipherCCM" || psym?.name === "DecipherOCB") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "crypto"),
    )
  ) {
    return { kind: "decipher" };
  }

  // node:crypto Hmac — Hash's twin, same story, same module check.
  if (
    psym?.name === "Hmac" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "crypto"),
    )
  ) {
    return { kind: "hmac" };
  }

  // ChildProcess, and the SAME handle under the name @types/node gives it
  // when spawn's stdio is a tuple. `spawn(cmd, args, { stdio: ["ignore",
  // "pipe", "pipe"] })` selects an overload whose return type is
  // `ChildProcessByStdio<I, O, E>`, an interface that `extends ChildProcess`
  // and only NARROWS stdin/stdout/stderr/stdio from `X | null` to the slot
  // types the tuple pins. There is no second runtime object: it is the same
  // child handle, so it maps to the same kind.
  //
  // Matching only "ChildProcess" made the whole async child surface
  // unreachable for every program typed by real @types/node, while the
  // corpus -- which compiles against the SHIPPED FALLBACK declarations,
  // where spawn returns a plain ChildProcess -- passed. Measured, on one
  // program (tests/corpus/1565-spawn-pipe-streams.ts's shape): 0 refusal
  // sites under the fallback, 4 under @types/node 24.13.3, three of them
  // reading `'ChildProcessByStdio<null, Readable, Readable>...' is typed by
  // @types/node but has no scriptc lowering yet`.
  if (
    (psym?.name === "ChildProcess" || psym?.name === "ChildProcessByStdio") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "child" };
  }
  // net.Server / net.Socket: @types/node's classes or the fallback
  // declarations' interfaces. The NAME is ambiguous across builtin
  // modules (http.Server, tls.Socket share it), so the provenance check
  // adds the ENCLOSING AMBIENT MODULE: both @types/node and the fallback
  // declare these inside `declare module "net"` — a declaration outside
  // that module (http's Server) stays unmapped and fences at its use
  // site.
  if (
    (psym?.name === "Server" || psym?.name === "Socket" || psym?.name === "TLSSocket") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        (isDeclaredInAmbientModule(d, "net") ||
          // http.Server extends net.Server in @types/node — and tls.Server
          // / https.Server extend it transitively: same lowered surface
          // (listen/close/address/'error'), same handle kind. tls.TLSSocket
          // extends net.Socket the same way: post-handshake it IS a net
          // socket to every lowered member.
          (psym.name === "Server" &&
            (isDeclaredInAmbientModule(d, "http") ||
              isDeclaredInAmbientModule(d, "tls") ||
              isDeclaredInAmbientModule(d, "https"))) ||
          (psym.name === "TLSSocket" && isDeclaredInAmbientModule(d, "tls"))),
    )
  ) {
    return psym.name === "Server" ? { kind: "netServer" } : { kind: "netSocket" };
  }
  // tls.SecureContext: the opaque parsed-cert/key handle SNI callbacks
  // answer with (tls.createSecureContext({ cert, key }) mints it; the TLS
  // server's handshake consumes it). Module-checked like net.Server —
  // @types/node declares `interface SecureContext` inside `declare module
  // "tls"`, and the shipped fallback mirrors it.
  if (
    psym?.name === "SecureContext" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "tls"),
    )
  ) {
    return { kind: "secureCtx" };
  }
  // tls.PeerCertificate: the certificate Node passes checkServerIdentity
  // (getPeerCertificate is fenced). The runtime builds it as a checked-dynamic
  // object (scr_tls.c, scr_tls_peer_cert_dyn), carrying the members the
  // identity check reads. As a record, a callback's declared parameter would
  // dyn-check EVERY required member (ca, bits, raw, ...) at each handshake and
  // refuse the partial object; the dyn kind is the representation it has.
  // DetailedPeerCertificate (what @types/node's getPeerCertificate(true)
  // returns) extends it with a self-typed issuerCertificate: as a record the
  // dyn check would recurse forever on the self-issued certificate.
  if (
    (psym?.name === "PeerCertificate" || psym?.name === "DetailedPeerCertificate") &&
    checker.declarationsOf(psym).some(
      (d) =>
        ts.isInterfaceDeclaration(d) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "tls"),
    )
  ) {
    return DYN;
  }
  // fs.FSWatcher: the fs.watch handle (scr_watch.c). Module-checked like
  // net.Server — @types/node declares `interface FSWatcher extends
  // EventEmitter` inside `declare module "fs"`, and the shipped fallback
  // mirrors it.
  if (
    psym?.name === "FSWatcher" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "fs"),
    )
  ) {
    return { kind: "fsWatcher" };
  }
  // better-sqlite3's Database and Statement — the ONE npm package the
  // static lane serves itself (packages/runtime/src/scr_sqlite.c over the
  // vendored amalgamation; the ambient declarations' header says why).
  //
  // Provenance takes BOTH declaration sources, because both are real: the
  // shipped ambient module (a stdlib file here, and the one that ships
  // when the project installs nothing), and better-sqlite3's own or
  // DefinitelyTyped's declarations under node_modules (which WIN
  // resolution when they exist, so the ambient module stands down and
  // this arm is the only one left). The module/package check is what
  // keeps some other library's `Database` interface from capturing the
  // kind — the name is common enough that an unqualified match would.
  if (
    (psym?.name === "Database" || psym?.name === "Statement") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ((ctx.isStdlibFile(d.getSourceFile()) &&
          isDeclaredInAmbientModule(d, "better-sqlite3")) ||
          isSqliteTypesPath(d.getSourceFile().fileName)),
    )
  ) {
    return psym.name === "Database" ? { kind: "sqliteDb" } : { kind: "sqliteStmt" };
  }
  // The WebRTC data-channel pair. Unlike Database/Statement above these
  // are GLOBAL interfaces, not module-scoped ones: a DOM program gets
  // them from lib.dom.d.ts, and @roamhq/wrtc's own .d.ts re-exports the
  // globals rather than declaring them. So the provenance check is the
  // plain isStdlibFile one URL uses, with no enclosing-module half --
  // and it is the whole check: a user's own RTCPeerConnection maps as a
  // record or class like any other.
  //
  // Mapping them is what gives a record FIELD typed
  // `RTCPeerConnection | null` a representation. Every member still
  // refuses by name through stdlibMemberFence -- nothing constructs
  // either handle yet (packages/runtime/src/scr_wrtc.c) -- so this arm
  // buys the SHAPES, not the behaviour.
  // Date. The same stance and the same provenance check: a GLOBAL
  // interface, so the plain isStdlibFile test is the whole check and a
  // user's own `Date` maps as a record or class like any other.
  //
  // Mapping it is what gives a record MEMBER typed `Date | undefined` a
  // representation. Before this arm existed, zapo voip's `CallStateData`
  // (`connectedAt?: Date`) reported SC2009 on the RECORD TYPE -- a
  // type-level stop (a build error), and the last error between voip's
  // package entry and a binary.
  //
  // This arm now buys the SHAPE *and* the behaviour -- unlike the WebRTC
  // pair below, which still buys only the shape.
  //
  // `new Date(...)` CONSTRUCTS: the zero-argument clock form, a number of
  // milliseconds, a date STRING, and the copy constructor all lower to a
  // ScrDate (scr_date.c allocates; the struct is no longer a shape over
  // nothing). Members read off that value lower too -- getTime, valueOf,
  // toISOString and the seven getUTC* reads, all pure functions of the
  // time value.
  //
  // What STILL refuses by name through stdlibMemberFence: the LOCAL field
  // reads (getFullYear..getMilliseconds, getDay, getTimezoneOffset) and
  // the `new Date(y, m, d, ...)` field constructor, both because their
  // answers need the run host's zone HISTORY. That is a measured refusal,
  // not a gap -- lower-classes.ts's constructor note carries the numbers.
  //
  // NOTE the asymmetry this leaves, which is pre-existing and NOT closed
  // here: the check below keys on `psym.name === "Date"`, so a plain
  // `Date` maps while `Readonly<Date>` does not and still reports SC2001
  // on the TYPE (tests/diagnostics/utility-types.ts:22 is the live case).
  if (
    psym?.name === "Date" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "date" };
  }
  if (
    (psym?.name === "RTCPeerConnection" || psym?.name === "RTCDataChannel") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return psym.name === "RTCPeerConnection"
      ? { kind: "rtcPeerConnection" }
      : { kind: "rtcDataChannel" };
  }
  // fs/promises FileHandle: the handle fsPromises.open() resolves to.
  // Module-checked like FSWatcher — @types/node declares
  // `interface FileHandle` inside `declare module "fs/promises"`, and the
  // name is common enough (any library may export its own FileHandle)
  // that the enclosing-module check is what keeps this from capturing
  // one. Deliberately NOT mapped to the raw fd: see the IrType comment —
  // a closed-then-reopened descriptor number reads the wrong file with
  // no error, and only an owned handle can answer Node's
  // `EBADF: file closed`.
  if (
    psym?.name === "FileHandle" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "fs/promises"),
    )
  ) {
    return { kind: "fileHandle" };
  }
  // The piped child-output stream, under BOTH spellings @types/node uses
  // for it: stream.Readable (ChildProcess.stdout's declared type — the
  // class inside `declare module "stream"`) and NodeJS.ReadableStream
  // (the global-namespace interface real code writes in its own
  // signatures — the portless prefixStream/NgrokChildProcess idiom). In
  // a static program every value of either type ARISES from
  // child.stdout/stderr — anything else producing one fences at its
  // producing site. The NodeJS namespace check keeps the web
  // ReadableStream (undici-types' whatwg stream, generic, no ambient
  // namespace) unmapped.
  // The process output streams as first-class VALUES, under the two
  // spellings @types/node uses: tty.WriteStream (process.stdout's own
  // intersection base — `WriteStream & { fd: 1 }` resolves through the
  // handle-refinement path below) and NodeJS.WritableStream (the
  // global-namespace interface real code writes in its own signatures —
  // prefixStream's `output` param). The representation is the raw fd
  // scalar; the lowered surface is write(string).
  // `NodeJS.WriteStream` is the global-namespace spelling @types/node uses
  // for process.stdout/stderr's base (`interface WriteStream extends
  // tty.WriteStream {}` inside `namespace NodeJS`): process.stderr's
  // declared type is `NodeJS.WriteStream & { fd: 2 }`, so a binding that
  // holds it (`var w = process.stderr`) needs this spelling too.
  if (
    (psym?.name === "WriteStream" &&
      checker.declarationsOf(psym).some(
        (d) =>
          (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
          ctx.isStdlibFile(d.getSourceFile()) &&
          (isDeclaredInAmbientModule(d, "tty") || isDeclaredInAmbientNamespace(d, "NodeJS")),
      )) ||
    (psym?.name === "WritableStream" &&
      checker.declarationsOf(psym).some(
        (d) =>
          ts.isInterfaceDeclaration(d) &&
          ctx.isStdlibFile(d.getSourceFile()) &&
          isDeclaredInAmbientNamespace(d, "NodeJS"),
      ))
  ) {
    return PROCSTREAM_T;
  }
  // The static node:stream classes, under BOTH declaration sources: the
  // shipped fallback's `declare module "stream"` classes and @types/node's
  // same-named classes inside its own. Checked BEFORE the childStream
  // branch — see runtimeStreamClassOf for why the two no longer collide.
  {
    const irName = psym
      ? runtimeStreamClassOf(checker.declarationsOf(psym), psym.name, ctx.isStdlibFile) ??
        // node:fs's own two — the base class they extend (fsStreamClassOf
        // explains why this is a type-only claim).
        fsStreamClassOf(checker.declarationsOf(psym), psym.name, ctx.isStdlibFile) ??
        // node:zlib's four streaming decompressors -- the Transform they
        // extend, the fsStreamClassOf claim applied to zlib.
        zlibStreamClassOf(checker.declarationsOf(psym), psym.name, ctx.isStdlibFile)
      : null;
    if (irName === "%Duplex" && ctx.agentSockets) return { kind: "dyn" };
    if (irName) return { kind: "object", className: irName };
  }
  // The WEB ReadableStream and its default reader (undici-types' / stream/web's
  // and the fallback's global interfaces, never NodeJS.ReadableStream): the
  // body of a static fetch Response. Only a stream of bytes (or the untyped
  // `ReadableStream<any>` that `Response.body` is declared as) has this
  // representation; every other element type stays unmapped.
  if (
    !ctx.dynamic &&
    (psym?.name === "ReadableStream" || psym?.name === "ReadableStreamDefaultReader") &&
    checker.declarationsOf(psym).some(
      (d) =>
        ts.isInterfaceDeclaration(d) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        !isDeclaredInAmbientNamespace(d, "NodeJS"),
    )
  ) {
    const elem = checker.getTypeArguments(widened as ts.TypeReference)[0];
    const mapped = elem === undefined ? DYN : mapType(elem, ctx);
    if (mapped !== null && (mapped.kind === "dyn" || (mapped.kind === "bytes" && typeEquals(mapped, bytesOf("u8"))))) {
      return psym.name === "ReadableStream" ? WEBSTREAM_T : WEBREADER_T;
    }
  }
  // The piped child-output stream. ONE spelling now: NodeJS.ReadableStream,
  // the global-namespace interface the shipped fallback gives
  // ChildProcess.stdout/stderr. @types/node spells those slots
  // `stream.Readable`, which the branch above claims for the runtime class
  // — child stdio under @types/node keeps working because its lowering
  // spoke keys off the PRODUCING SYNTAX (child.stdout/child.stderr), not
  // off this type mapping. See lowerChildStreamMethodCall.
  if (
    psym?.name === "ReadableStream" &&
    checker.declarationsOf(psym).some(
      (d) =>
        ts.isInterfaceDeclaration(d) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientNamespace(d, "NodeJS"),
    )
  ) {
    return { kind: "childStream" };
  }
  // dgram.Socket: the same ambiguous "Socket" name disambiguated by its
  // enclosing ambient module — @types/node's `class Socket extends
  // EventEmitter` and the fallback declarations' interface both live
  // inside `declare module "dgram"`.
  if (
    psym?.name === "Socket" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "dgram"),
    )
  ) {
    return { kind: "dgramSocket" };
  }
  // node:test's TestContext — the test-body parameter (`test('x', (t) =>
  // ...)`). @types/node's `class TestContext` and the fallback
  // declarations' interface both live inside `declare module "node:test"`
  // (isDeclaredInAmbientModule answers for both spellings).
  if (
    psym?.name === "TestContext" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "test"),
    )
  ) {
    return { kind: "testCtx" };
  }
  // NodeJS.ErrnoException: @types/node's `interface ErrnoException extends
  // Error` (dns/fs callback error types). It IS an Error at runtime — map
  // it to the runtime %Error hierarchy like the lib Error interfaces
  // above; the optional errno/code/path/syscall extras fence per member
  // (the .stack stance). Provenance-checked like the rest.
  if (
    psym?.name === "ErrnoException" &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "object", className: "%Error" };
  }
  // CryptoKey and its KeyAlgorithm are the runtime's WebCrypto unit values
  // (scr_webcrypto.c), reached through the dyn tree. The TYPE maps to dyn, so a
  // typed binding of a key (`const k = await crypto.subtle.importKey(...)`) keeps
  // the key object itself: a typed record would copy its fields and lose the key
  // kind that sign() checks. The SubtleCrypto and Crypto types map to dyn too:
  // the WebCrypto singleton and its `.subtle` are runtime values reached through
  // the dyn tree (dyn.webCrypto), so a binding, parameter or field the checker
  // types SubtleCrypto / Crypto (a TypeScript annotation, a `crypto.subtle`
  // alias, or a JSDoc `@type SubtleCrypto` that @types/node 26 resolves because
  // it declares the global interface) holds that value and its member calls take
  // the dynInvoke route; the served members and the compile-time refusals of the
  // rest stay keyed on the declared type (lower-exprs.ts webCryptoKindOf).
  if (
    (psym?.name === "CryptoKey" || psym?.name === "KeyAlgorithm" ||
      psym?.name === "SubtleCrypto" || psym?.name === "Crypto") &&
    checker.declarationsOf(psym).some(
      (d) => (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) && ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return { kind: "dyn" };
  }
  // http.Agent / https.Agent — the Agent VALUE is a checked-dynamic
  // handle (new http.Agent lowers to the dyn handle whose members
  // dispatch through the handle ops), so the TYPE maps to dyn: a typed
  // binding, parameter, or field carrying an Agent stays usable instead
  // of fencing at the declaration. Module-checked like the rest (https'
  // Agent extends http's; both live in their ambient modules).
  if (
    psym?.name === "Agent" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        (isDeclaredInAmbientModule(d, "http") || isDeclaredInAmbientModule(d, "https")),
    )
  ) {
    return { kind: "dyn" };
  }
  // http.IncomingMessage / http.ServerResponse — module-checked like
  // net.Server (the names repeat nowhere today, but provenance stays the
  // rule).
  if (
    (psym?.name === "IncomingMessage" || psym?.name === "ServerResponse") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "http"),
    )
  ) {
    return psym.name === "IncomingMessage" ? { kind: "httpReq" } : { kind: "httpRes" };
  }
  // http2's compatibility surface (the allowHTTP1 lowering): the secure
  // server IS a net server (listen/close/address/emit ride the same
  // handle), and Http2ServerRequest/Response ARE the http req/res kinds —
  // every connection the lowering accepts is HTTP/1.1, exactly the case
  // where Node hands the compatibility objects the http.IncomingMessage /
  // ServerResponse surface. h2-only members (stream, session) fence per
  // member at their use sites (lower-server.ts). Module-checked like the
  // rest.
  if (
    (psym?.name === "Http2SecureServer" ||
      psym?.name === "Http2ServerRequest" ||
      psym?.name === "Http2ServerResponse") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "http2"),
    )
  ) {
    return psym.name === "Http2SecureServer"
      ? { kind: "netServer" }
      : psym.name === "Http2ServerRequest"
        ? { kind: "httpReq" }
        : { kind: "httpRes" };
  }
  // The REAL h2 surface (scr_http2.c): the h2c server is a net server
  // like the secure one; sessions and streams are first-class handle
  // kinds (client and server flavors share a kind — the runtime handle
  // carries the role). Module-checked like the rest.
  if (
    (psym?.name === "Http2Server" || psym?.name === "Http2Session" ||
      psym?.name === "ClientHttp2Session" || psym?.name === "ServerHttp2Session" ||
      psym?.name === "ClientHttp2Stream" || psym?.name === "ServerHttp2Stream") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "http2"),
    )
  ) {
    return psym.name === "Http2Server"
      ? { kind: "netServer" }
      : psym.name === "ClientHttp2Stream" || psym.name === "ServerHttp2Stream"
        ? { kind: "http2Stream" }
        : { kind: "http2Session" };
  }
  // http.ClientRequest (http.request/http.get results) — module-checked
  // like IncomingMessage.
  if (
    psym?.name === "ClientRequest" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "http"),
    )
  ) {
    return { kind: "httpClientReq" };
  }
  // NodeJS.ProcessEnv: @types/node's interface (Dict<string> plus a TZ?
  // member) maps to the PURE index-signature shape it structurally is —
  // `{ [k: string]: string | undefined }` (TZ is just another
  // string-or-undefined key and reads through the overflow like the rest).
  // What makes `process.env` as a VALUE representable (the snapshot
  // record) and ProcessEnv-typed parameters mappable. The fallback
  // declarations' anonymous env type takes the pureIndexShape path below
  // and interns the SAME shape.
  if (
    psym?.name === "ProcessEnv" &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    const value = withUndefinedArm(STRING, ctx.unions);
    if (!value) return null;
    return { kind: "record", shapeId: ctx.shapes.intern([], false, value, []) };
  }
  // Promise<T>: a reference to the lib Promise interface. The inner type
  // maps recursively; promise-of-unmappable stays unmappable.
  //
  // PromiseLike<T> maps to THE SAME promise slot, and the boundary that
  // makes that honest is stated here because nothing downstream restates
  // it. In TypeScript `PromiseLike<T>` is *any thenable* — `{ then(cb) {
  // cb(1) } }` inhabits it and is not a promise — so answering "promise"
  // for the type is only true if every VALUE that can reach such a slot in
  // this program is a real promise. It is, and by construction rather than
  // by hope:
  //
  //   - scriptc compiles a closed program. A `PromiseLike<T>`-typed slot is
  //     filled by an expression this compiler lowered, and the only IR type
  //     it hands out for a thing you can `.then`/`await` is `promise`.
  //   - every OTHER inhabitant of PromiseLike<T> maps to something else —
  //     an object literal with a `then` member is a `record`, a class with
  //     one is a class instance, a function with one is a `func`. None of
  //     those is type-equal to `promise<T>`, so the assignment, argument or
  //     return that would put it here is refused where it is written, with
  //     the site's own coercion diagnostic. Nothing silently becomes a
  //     promise.
  //   - the surface that could hand back a foreign thenable without the
  //     compiler seeing its construction is package surface, and package
  //     values are already fenced on their own terms (SC2013 / the island
  //     boundary) before this mapping is consulted.
  //
  // So the admission is exactly "PromiseLike here means Promise", and the
  // refusal outside it is the pre-existing structural one: a bare thenable
  // has no lowering (lower-assert.ts, and `Promise.resolve(<thenable>)` in
  // lower-builtins.ts, both already say so in those words). This mapping
  // does not widen that stance — it lets the TYPE be spelled while every
  // non-promise VALUE keeps the refusal it already had.
  //
  // What this deliberately does NOT do: narrow a `dyn`/`unknown` value to
  // PromiseLike<T> through a user-written type predicate. `value is
  // PromiseLike<T>` over an `unknown` parameter would claim a promise
  // handle for an arbitrary object; that narrowing is refused separately
  // (dynNarrowToPromiseRefused) rather than answered.
  if (isStdlibInterface("Promise") || isStdlibInterface("PromiseLike")) {
    const arg = checker.getTypeArguments(widened as ts.TypeReference)[0];
    if (!arg) return null;
    // Promise<never> — a throw-only async function's inference. Like sync
    // `never` in return position (declaredReturnType), the honest reading
    // is "void with a stronger guarantee": the promise only ever rejects,
    // so no await can observe a fulfillment value. `never` VALUES outside
    // a promise stay unmapped.
    if (arg.flags & ts.TypeFlags.Never) return { kind: "promise", inner: VOID };
    // Promise<any> in a STATIC build (untyped JS entries: `new
    // Promise((resolve) => ...)` infers any): the settled value rides the
    // dyn arm exactly like Promise<unknown> — every use of the awaited
    // value is checked-dynamic, the same honesty `unknown` gets. Dynamic
    // builds keep the jsval mapping below (an engine promise is one
    // handle).
    if (arg.flags & ts.TypeFlags.Any && !ctx.dynamic) return { kind: "promise", inner: DYN };
    const inner = mapType(arg, ctx);
    // `Promise<any[]>` (Promise.all over promises of any, a `Promise<any[]>`
    // annotation, an async method's declared payload): the element `any`
    // maps to no static type, so the array has no static mapping of its
    // own, and the promise would vanish with it. The payload is the
    // checked-dynamic array: the collapse every dyn-element array takes
    // (`unknown[]` is DYN here, the same payload `Promise<any>` takes
    // above), and what the Promise.all countdown over dyn entries resolves
    // to. Narrow by design: only an array whose ELEMENT is bare `any`.
    if (!inner) {
      const elemTs = checker.isArrayType(arg)
        ? checker.getTypeArguments(arg as ts.TypeReference)[0]
        : undefined;
      if (elemTs && (elemTs.flags & ts.TypeFlags.Any) !== 0 && !ctx.dynamic) {
        return { kind: "promise", inner: DYN };
      }
      return null;
    }
    return { kind: "promise", inner };
  }
  // Iterable<T> — the structural iterable interface, whose ONLY member is
  // [Symbol.iterator](). A value of this type can be iterated and nothing
  // else: it publishes no length, no index, no method a consumer could call.
  // The representation is therefore an ARRAY SNAPSHOT of the elements, which
  // is what `[...it]` already builds; the producer side is where the snapshot
  // is taken, and every producer admitted there is one whose drain runs no
  // user code (arrays are the identity, and the map/set iterator methods
  // drain in place — lowerMapIterDrainCall). Chosen over the `generator`
  // kind deliberately: an Iterable may be iterated TWICE and an array gets
  // that right where a one-shot pull handle would silently answer nothing
  // the second time (lab case r1h: 202 on Node).
  //
  // The DIVERGENCE this buys, stated so nobody has to rediscover it: the
  // elements are read where the value is converted, not lazily as the
  // consumer pulls. A consumer that stops early still pays the full drain
  // (work, never a wrong answer), and a consumer that could mutate the
  // SOURCE mid-iteration would observe the snapshot rather than a live
  // iterator — which needs a second binding to the source, because
  // Iterable<T> itself exposes no mutator. That is the same stance the
  // three immediate-drain contexts already take.
  // The lib spells it `Iterable<T, TReturn = any, TNext = any>` (three
  // parameters since TS 5.6). Only T is read: the RETURN and NEXT channels
  // describe the iterator's done-value and its resume argument, and `for-of`
  // — the one thing an Iterable permits — observes neither (it discards the
  // done-value and sends nothing), so the snapshot loses nothing a consumer
  // of this type could have seen.
  if (isStdlibInterface("Iterable")) {
    const iterElem = checker.getTypeArguments(widened as ts.TypeReference)[0];
    if (!iterElem) return null;
    const el = mapType(iterElem, ctx);
    if (!el) {
      mapTrace(`ITERABLE ${checker.typeToString(type).slice(0, 46)} -> ${checker.typeToString(iterElem).slice(0, 40)}`);
      return null;
    }
    return arrayOf(el);
  }
  // Generator<T, TReturn, TNext> (and the lib's IterableIterator<T, ...>,
  // the older annotation spelling — Generator extends it): the sync
  // generator kind. Channel normalization keeps the runtime honest:
  //   yield channel  — T must be a real value type (a generator that could
  //                    only yield undefined has no C value form); `never`
  //                    (a generator that never yields) rides the VOID
  //                    sentinel — the suspended branch is unreachable.
  //   return channel — void/undefined/never carry no value (VOID: the
  //                    done-value is the undefined arm); any/unknown ride
  //                    dyn; else the mapped type.
  //   next channel   — void/undefined/never mean valueless resumes (the
  //                    undefined UNIT: `.next()` sends nothing, yields are
  //                    statement-position); any/unknown ride dyn (`.next(v)`
  //                    boxes; the yield expression reads checked-dynamic);
  //                    else the mapped type (`.next(v)` requires its
  //                    argument — fenced at the call).
  // Mixed dyn/concrete channels stay unmapped: the shared result record's
  // value slot would need a dyn union arm, which does not exist.
  if (isStdlibInterface("Generator") || isStdlibInterface("IterableIterator")) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    const channels = genChannels(args[0], args[1], args[2], ctx, genGateHit("G", checker.typeToString(widened)));
    if (!channels) return null;
    // The result record must exist too (its union must be legal), or
    // `.next()` could never answer — mapped generators always resume.
    if (!genResultRecord(channels.yieldT, channels.retT, ctx.shapes, unions)) return null;
    return { kind: "generator", ...channels };
  }

  // AsyncGenerator<T, TReturn, TNext> — what an `async function*` call
  // answers. Channel normalization is IDENTICAL to the synchronous kind
  // (the same genChannels, so the two can never disagree about what a
  // channel means); only the kind differs, and it differs because
  // `.next()` answers a promise over the shared IteratorResult record
  // rather than the record itself.
  //
  // AsyncIterator and AsyncIterableIterator ride the SAME mapping, for
  // the same reason the synchronous Generator shares it with
  // IterableIterator: the three channels are all a resume needs, and the
  // handle a resume drives is a ScrGen either way. The worry that kept
  // them refused — that an AsyncIterator-typed value need not be a
  // generator object, so mapping the type would hand a plain object a
  // ScrGen handle it does not have — is answered where it actually
  // arises, at the COERCION: a record (an object literal, a class
  // instance with a `next` method) into an async-generator slot is
  // rejected by the record/generator kind mismatch (SC2002), exactly as
  // it already is for IterableIterator. So the only values that reach an
  // AsyncIterator slot are the ones that really carry a ScrGen: an
  // `async function*` call, and a stream's `[Symbol.asyncIterator]()`.
  // AsyncIterable is NOT here: it has no `next`, only the protocol
  // method, and nothing could resume it.
  if (
    isStdlibInterface("AsyncGenerator") ||
    isStdlibInterface("AsyncIterator") ||
    isStdlibInterface("AsyncIterableIterator")
  ) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    const channels = genChannels(args[0], args[1], args[2], ctx, genGateHit("G", checker.typeToString(widened)));
    if (!channels) return null;
    if (!genResultRecord(channels.yieldT, channels.retT, ctx.shapes, unions)) return null;
    return { kind: "asyncGenerator", ...channels };
  }
  // IteratorResult<T, TReturn> — the checker's type of `g.next()` (an
  // alias for IteratorYieldResult<T> | IteratorReturnResult<TReturn>):
  // maps to the SAME interned record genResume answers, so `const r =
  // g.next()` binds without an annotation and reads flow.
  {
    const alias = widened.getAliasSymbol();
    if (
      alias?.name === "IteratorResult" &&
      checker.declarationsOf(alias).some(
        (d) => ts.isTypeAliasDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
      )
    ) {
      const targs = widened.getAliasTypeArguments() ?? [];
      const channels = genChannels(targs[0], targs[1], undefined, ctx, targs[0] !== undefined && genGateHit("R", checker.typeToString(targs[0])));
      if (!channels) return null;
      return genResultRecord(channels.yieldT, channels.retT, ctx.shapes, unions);
    }
  }
  // ReadableStreamReadResult<T> (the answer of `reader.read()`), and its two
  // narrowed halves: the SAME {value, done} record an iterator answers.
  if (!ctx.dynamic) {
    const alias = widened.getAliasSymbol();
    const sym = alias?.name === "ReadableStreamReadResult" ? alias : psym;
    if (
      (sym?.name === "ReadableStreamReadResult" || sym?.name === "ReadableStreamReadValueResult" ||
        sym?.name === "ReadableStreamReadDoneResult") &&
      checker.declarationsOf(sym).some((d) => ctx.isStdlibFile(d.getSourceFile()))
    ) {
      const targs = sym === alias
        ? widened.getAliasTypeArguments() ?? []
        : checker.getTypeArguments(widened as ts.TypeReference);
      const elem = targs[0] === undefined ? DYN : mapType(targs[0], ctx);
      if (elem !== null && (elem.kind === "dyn" || typeEquals(elem, bytesOf("u8")))) {
        return genResultRecord(elem, VOID, ctx.shapes, unions);
      }
    }
  }
  // PromiseSettledResult<T>'s parts: the lib's PromiseFulfilledResult<T> /
  // PromiseRejectedResult interfaces map to the documented HONEST SUBSET
  // record { status: string } — `value` (T) and `reason` (any) have no
  // record-field representation here (void fields don't exist; a jsval
  // field would absorb the record), and the manual-allSettled pattern this
  // mapping exists for (pMap) discards them. Construction literals still
  // EVALUATE a dropped initializer for its effects — the awaited mapper —
  // via the object-literal lowering's drop path. Both interfaces intern
  // the SAME shape, so the settled union collapses to one record arm and
  // status keeps its string reads/comparisons. SEMANTICS.md 46.
  // net/dgram AddressInfo and dgram RemoteInfo: stdlib interfaces over
  // data properties, interned EXPLICITLY (the record path's provenance
  // fence keeps .d.ts shapes out of the structural walk — the
  // PromiseFulfilledResult precedent). RemoteInfo's 'IPv4' | 'IPv6'
  // family widens to string here; the runtime only ever answers "IPv4"
  // (udp4 is the one lowered socket type).
  // child_process.ExecFileSyncOptionsWithStringEncoding: the exec-options
  // interface interned explicitly on the AddressInfo pattern, so a TYPED
  // options value (`const commandOptions: ExecFileSyncOptions... = {...}`,
  // a runner function's options parameter) flows to execFileSync/execSync
  // as a runtime record — the windows-ca command-runner idiom. The fields
  // are the members the exec lowering honestly implements: encoding
  // (required — the "WithStringEncoding" refinement), cwd/input/timeout,
  // stdio (the "pipe"/"ignore" string or 3-tuple forms — a runtime array
  // is string[]; unsupported runtime modes throw at the call), and the
  // accepted-but-inert maxBuffer/windowsHide. Members outside this set
  // (env, killSignal, shell, uid, ...) keep the shape unmatched — their
  // literals fence at the shape check instead of silently dropping.
  if (isStdlibInterface("ExecFileSyncOptionsWithStringEncoding")) {
    const optStr = withUndefinedArm(STRING, ctx.unions);
    const optNum = withUndefinedArm(F64, ctx.unions);
    const optBool = withUndefinedArm(BOOL, ctx.unions);
    const stdioArms = [arrayOf(STRING), STRING, UNDEFINED_T].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    const stdio: IrType = { kind: "union", unionId: ctx.unions.intern(stdioArms) };
    if (!optStr || !optNum || !optBool) return null;
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "cwd", type: optStr },
          { name: "encoding", type: STRING },
          { name: "input", type: optStr },
          { name: "maxBuffer", type: optNum },
          { name: "stdio", type: stdio },
          { name: "timeout", type: optNum },
          { name: "windowsHide", type: optBool },
        ],
        false,
        undefined,
        ["encoding", "cwd", "input", "timeout", "stdio", "maxBuffer", "windowsHide"],
      ),
    };
  }
  if (isStdlibInterface("AddressInfo")) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "address", type: STRING },
          { name: "family", type: STRING },
          { name: "port", type: F64 },
        ],
        false,
        undefined,
        ["address", "family", "port"],
      ),
    };
  }
  // fs.Dirent (readdirSync's withFileTypes rows): interned explicitly on
  // the AddressInfo pattern. The VISIBLE fields are Node's own keys (name,
  // parentPath — Object.keys order matches Node via declaredOrder); the
  // hidden %dtype field carries the entry kind (libuv's UV_DIRENT
  // encoding) that the isFile/isDirectory/isSymbolicLink call lowerings
  // read (lowerDirentMethodCall — the StringDecoder pattern, so the
  // %-field never surfaces through the lowered Dirent surface itself).
  //
  // The line that stood here said "JSON.stringify of a Dirent would show
  // it — the documented internal-shape edge", and it was prose the code
  // had drifted from in both directions. The STATIC JSON writer reads
  // declaredOrder and never showed it; what DID show it was every surface
  // on the other side of the dyn boundary, which the note did not mention
  // and which nobody was looking at because the note read like the state
  // of affairs. Both sides answer Node exactly now: the field is an
  // INTERNAL SLOT (internalSlotFields), it travels in ScrDyn's slot table
  // rather than its member table, and node keeps the same cell under
  // Symbol(type). @types/node declares Dirent<Name> generic over
  // the name's encoding — only the string instantiation maps (the
  // encoding:'buffer' readdir form has no lowering); the shipped fallback
  // declares it concrete (an interface; @types/node uses a class — both
  // provenance-checked, the Buffer/URL pattern).
  if (
    psym?.name === "Dirent" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    if (args.length > 1) return null;
    if (args.length === 1) {
      const t = args[0] && mapType(args[0], ctx);
      if (!t || t.kind !== "string") return null;
    }
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "%dtype", type: F64 },
          { name: "name", type: STRING },
          { name: "parentPath", type: STRING },
        ],
        false,
        undefined,
        ["name", "parentPath"],
        // Node v25.9.0, measured: `Dirent { name: 'a.txt', parentPath:
        // 'kd', Symbol(type): 1 }`. The prefix is the constructor name and
        // the trailing line is THIS cell -- Node keeps the same libuv
        // entry kind under Symbol(type), which is why the slot travels
        // under that description rather than under its field name.
        { ctorName: "Dirent", slotSymbols: { "%dtype": "type" } },
      ),
    };
  }
  // os.UserInfo (os.userInfo()'s result): a stdlib data interface interned
  // explicitly, the AddressInfo pattern. The shipped fallback declares it
  // concrete; @types/node declares UserInfo<T>, where only the string
  // instantiation maps (UserInfo<Buffer> — the encoding:'buffer' option —
  // stays unmapped; the call-site lowering fences the option form anyway).
  // shell is the declared `string | null` union; POSIX always answers the
  // string arm. Key order is Node's runtime insertion order (node_os.cc
  // builds uid, gid, username, homedir, shell), so Object.keys over the
  // record answers exactly Node.
  if (isStdlibInterface("UserInfo")) {
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    if (args.length > 1) return null;
    if (args.length === 1) {
      const t = args[0] && mapType(args[0], ctx);
      if (!t || t.kind !== "string") return null;
    }
    const shellArms = [NULL_T, STRING].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    const shell: IrType = { kind: "union", unionId: ctx.unions.intern(shellArms) };
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "gid", type: F64 },
          { name: "homedir", type: STRING },
          { name: "shell", type: shell },
          { name: "uid", type: F64 },
          { name: "username", type: STRING },
        ],
        false,
        undefined,
        ["uid", "gid", "username", "homedir", "shell"],
        // node_os.cc builds the result with Object.create(null), so Node
        // renders it `[Object: null prototype] { uid: ..., ... }` and
        // deepStrictEqual against a plain literal FAILS on the prototype.
        // Both already exist here behind ScrDyn.null_proto; the record
        // converter simply never raised it.
        { nullProto: true },
      ),
    };
  }
  // crypto.X509Certificate — the Dirent-style data record: THREE visible
  // fields (fingerprint and the validFrom/validTo validity window, all
  // computed at construction by the new-expression lowering). Module-
  // checked like SecureContext; @types/node declares the class inside
  // `declare module "crypto"`, the shipped fallback mirrors it.
  // JSON.stringify of one shows the three fields where Node's
  // internal-slot object shows {} — the Dirent %dtype edge's cousin.
  if (
    psym?.name === "X509Certificate" &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()) &&
        isDeclaredInAmbientModule(d, "crypto"),
    )
  ) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "fingerprint", type: STRING },
          { name: "validFrom", type: STRING },
          { name: "validTo", type: STRING },
        ],
        false,
        undefined,
        ["fingerprint", "validFrom", "validTo"],
      ),
    };
  }
  // process.cpuUsage()/threadCpuUsage()'s {user, system} microsecond
  // record and resourceUsage()'s getrusage record — stdlib data
  // interfaces interned explicitly (the RemoteInfo pattern; declared
  // order is Node's own construction order, so Object.keys agrees).
  if (isStdlibInterface("CpuUsage")) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "system", type: F64 },
          { name: "user", type: F64 },
        ],
        false,
        undefined,
        ["user", "system"],
      ),
    };
  }
  if (isStdlibInterface("ResourceUsage")) {
    const names = [
      "userCPUTime", "systemCPUTime", "maxRSS", "sharedMemorySize",
      "unsharedDataSize", "unsharedStackSize", "minorPageFault",
      "majorPageFault", "swappedOut", "fsRead", "fsWrite", "ipcSent",
      "ipcReceived", "signalsCount", "voluntaryContextSwitches",
      "involuntaryContextSwitches",
    ];
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [...names].sort().map((name) => ({ name, type: F64 })),
        false,
        undefined,
        names,
      ),
    };
  }
  if (isStdlibInterface("RemoteInfo")) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [
          { name: "address", type: STRING },
          { name: "family", type: STRING },
          { name: "port", type: F64 },
          { name: "size", type: F64 },
        ],
        false,
        undefined,
        ["address", "family", "port", "size"],
      ),
    };
  }
  // os.NetworkInterfaceInfoIPv4/IPv6 (the arms of networkInterfaces()'s
  // NetworkInterfaceInfo union): stdlib data interfaces interned explicitly,
  // the AddressInfo pattern. The family literal types widen to string
  // (RemoteInfo's rule); IPv4's optional scopeid is the undefined-armed
  // union (holding undefined at runtime — Node omits the key), IPv6's is a
  // plain number. Declared order is Node's runtime insertion order
  // (lib/os.js builds address..cidr then appends scopeid), so Object.keys
  // over a row answers exactly Node.
  if (isStdlibInterface("NetworkInterfaceInfoIPv4") || isStdlibInterface("NetworkInterfaceInfoIPv6")) {
    const v6 = psym!.name === "NetworkInterfaceInfoIPv6";
    const cidrArms = [NULL_T, STRING].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    const cidr: IrType = { kind: "union", unionId: ctx.unions.intern(cidrArms) };
    const scopeid = v6 ? F64 : withUndefinedArm(F64, ctx.unions);
    if (!scopeid) return null;
    const fields = [
      { name: "address", type: STRING },
      { name: "cidr", type: cidr },
      { name: "family", type: STRING },
      { name: "internal", type: BOOL },
      { name: "mac", type: STRING },
      { name: "netmask", type: STRING },
      { name: "scopeid", type: scopeid },
    ];
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(fields, false, undefined, [
        "address", "netmask", "family", "mac", "internal", "cidr", "scopeid",
      ]),
    };
  }
  // PromiseSettledResult<T>'s two parts, mapped WHOLE. They used to intern
  // one shared `{ status: string }` — the honest subset — because `value`
  // and `reason` had no field representation: a `void` value has no slot,
  // and an `any` reason would have absorbed the record as an island handle.
  // Neither still holds in the static tier: `any` is dyn there and dyn
  // FIELDS map (the record walk's own rule), and a void value is the unit
  // it actually is at runtime — `undefined` — which rides the unit-only
  // union exactly like a `{ v: undefined }` field.
  //
  // Keeping them apart is what makes the union a real discriminated pair
  // (`r.status === "fulfilled"` narrows to the arm carrying `value`), which
  // is the whole point of Promise.allSettled's result.
  if (isStdlibInterface("PromiseFulfilledResult")) {
    const targ = checker.getTypeArguments(widened as ts.TypeReference)[0];
    const mapped = targ ? mapType(targ, ctx) : null;
    // An `any` payload (`Promise.allSettled(untypedValues)` types its
    // results `PromiseSettledResult<any>`) settles with a checked-dynamic
    // value, exactly as Promise<any> does in the static tier above: the
    // value is a dyn, and every read of it is checked.
    const anyValue = mapped === null && targ !== undefined && (targ.flags & ts.TypeFlags.Any) !== 0 && !ctx.dynamic;
    const valueT = mapped?.kind === "void" ? unitOnlyUnion(unions) : anyValue ? DYN : mapped;
    if (!valueT) return null;
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [{ name: "status", type: STRING }, { name: "value", type: valueT }],
        false,
        undefined,
        ["status", "value"],
      ),
    };
  }
  // `Function` (EventEmitter's `listeners(): Function[]`,
  // `listenerCount(name, listener?: Function)`, a record's `query: Function`):
  // a function of no stated signature is the universal variadic function,
  // `(...args: unknown[]) => unknown`. Any closure flows in through
  // funcCoerceAdapter's checked unpack, and a call through it takes and
  // answers dyn. NOT scoped to a body-less class member: the value flows out
  // of such a member into ordinary expressions (`c.listeners("x").length`),
  // whose checker type `Function[]` is mapped again there with no member
  // context, so the mapping has to hold everywhere or the member's own slot
  // is unusable.
  if (!ctx.dynamic && isStdlibInterface("Function")) {
    return { kind: "func", params: [DYN], ret: DYN, restIn: true };
  }
  // `Blob`, `File` and `PromiseConstructor` values are function-object instances of the checked-dynamic tree: the runtime's Blob and File
  // classes (scr_buffer_val.c) carry every member, and the one Promise constructor is a value like every other function object.
  if (
    !ctx.dynamic &&
    psym !== undefined &&
    (psym.name === "Blob" || psym.name === "File" || psym.name === "PromiseConstructor") &&
    checker.declarationsOf(psym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isVariableDeclaration(d)) &&
        ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    return DYN;
  }
  if (isStdlibInterface("PromiseRejectedResult")) {
    return {
      kind: "record",
      shapeId: ctx.shapes.intern(
        [{ name: "reason", type: DYN }, { name: "status", type: STRING }],
        false,
        undefined,
        ["status", "reason"],
      ),
    };
  }
  // Function types: exactly one call signature, no generics, and every
  // parameter positional — the supported closure surface. OPTIONAL
  // parameters (`ctx?: T` — no initializer, no rest) map as their
  // checker-given `T | undefined` union: optionality lives entirely in the
  // parameter TYPE, exactly the optional-record-field rule, and a call
  // that omits the argument completes it with the undefined arm (the
  // lowerer's trailing completion). DEFAULTED parameters (`x: T = e`) map
  // the same way — the completed-signature contract: the TYPE spells
  // `T | undefined`, the default's VALUE lives in the closure body's own
  // prologue (declareParams), and the undefined arm is what triggers it.
  // Rest parameters keep the fence (a rest signature is never spellable
  // as one completed arity).
  // The chalk-style FUNCTION-WITH-PROPERTIES hybrid: an intersection of
  // exactly one callable part with plain data-property parts (`F & { bold:
  // F }` — Object.assign(fn, {...})'s type) maps to a RECORD carrying the
  // callable in a reserved `%call` field ('%' cannot appear in a TS
  // property name, so no user field collides). Calls through the value
  // read the slot (lowerRecordFieldCall / the call-value path), extraction
  // into a plain F slot reads it too (coerceToExpected), and Object.assign
  // constructs the record. Intersections that don't fit fall through to
  // the plain-func mapping below (historic behavior: the properties drop
  // from the type).
  if (widened.isIntersectionType() && checker.getConstructSignatures(widened).length === 0) {
    const hybrid = mapHybridCallableIntersection(widened, ctx);
    if (hybrid) return hybrid;
  }
  const callSigs = checker.getCallSignatures(widened);
  const mapOneSig = (sig: ts.Signature, ctx: TypeMapperCtx): IrType | null => {
    // A GENERIC signature has no single calling convention of its own, but
    // one instantiation is always honest: every type parameter bound to
    // its CONSTRAINT. The body type-checks for every type satisfying the
    // constraint, so the constraint itself is among them — the rule
    // genericCallInstance already applies to an overload-selected call.
    // That makes the emitter idiom (`<K extends keyof M>(e: K, p: M[K])
    // => void` held in a record slot and called through it) a concrete
    // func type. Both resolvers are installed: the ts-level twin is what
    // lets an indexed access `M[K]` resolve (see TypeParamTsResolver).
    // An UNCONSTRAINED parameter has no widest honest binding — unmapped,
    // exactly as before.
    if (sig.getTypeParameters().length) {
      // Mapping the CONSTRAINTS is itself speculative: one may map (minting
      // a recursive placeholder) and a later one fail, and the null answer
      // would leave that placeholder for another mapping to pick up.
      const uMark = ctx.unions.mark();
      const sMark = ctx.shapes.mark();
      const auditBefore = specAuditOn
        ? { s: ctx.shapes.auditState(), u: ctx.unions.auditState(), log: specAuditLog.length }
        : null;
      // The mark is closed EXACTLY ONCE, including on a throw. It has to be
      // a `finally`: mapType runs inside this attempt and a PoisonError out
      // of it is CAUGHT and the compile CONTINUES (lowerer.ts's generic
      // instance and emit-override loops), so an attempt left open would
      // sit on the registries' LIFO stack and be popped by somebody else's
      // rollback, undoing a range that was never speculative.
      let erased: TypeMapperCtx | null = null;
      try {
        erased = constraintErasedCtx(sig, ctx);
      } finally {
        if (erased === null) {
          if (auditBefore) specAuditReport("CONSTRAINT", ctx.unions, ctx.shapes, sMark, uMark, auditBefore);
          ctx.unions.rollback(uMark);
          ctx.shapes.rollback(sMark);
        } else {
          // The constraints mapped, so what the attempt interned stands.
          ctx.unions.commit();
          ctx.shapes.commit();
        }
      }
      if (erased === null) return null;
      ctx = erased;
    }
    // A SYNTHESIZED rest param (tsc's JS inference for a function body
    // reading `arguments` — `(...args: any[]) => any` whose args symbol
    // has no declaration): the dotDotDot check below can't see it, and a
    // fixed-arity func mapping would LIE about the value's calling
    // convention. Detected by the param-count mismatch against the
    // signature's own declaration; unmappable like spelled rest.
    {
      const sigDecl = checker.signatureDeclaration(sig);
      // A declared `this: T` pseudo-parameter is in the declaration's list but
      // never in the signature's own (it is the receiver annotation, not an
      // argument), so it is not the count mismatch this detector looks for.
      const declParams = sigDecl !== undefined && ts.isFunctionLike(sigDecl)
        ? sigDecl.parameters.filter((dp) => !(ts.isIdentifier(dp.name) && dp.name.text === "this"))
        : undefined;
      if (declParams !== undefined && declParams.length !== sig.getParameters().length) {
        return null;
      }
      // tsgo never SYNTHESIZES that rest param into the inferred signature
      // (5.9.3 did — the count mismatch above was the whole detector
      // there), so the declaration's own body answers directly.
      if (sigDecl !== undefined && ts.isFunctionLike(sigDecl) && bodyReadsArgumentsLocal(sigDecl as { body?: ts.Node })) {
        return null;
      }
    }
    const params: IrType[] = [];
    let sawRestIn = false;
    for (const p of sig.getParameters()) {
      const decl = checker.valueDeclarationOf(p);
      if (decl && ts.isParameter(decl) && decl.dotDotDotToken) {
        // The TRAILING rest slot IS an array in the compiled calling
        // convention — a declared `function f(...xs: T[])` already takes
        // one (ParamShape's "rest" mode). Spelling it here lets the
        // SIGNATURE map too, so a rest function can flow as a value;
        // callers pack the surplus arguments (restPackArity). A rest bound
        // to a TUPLE has no single element type and keeps the fence.
        let restT = mapType(checker.getTypeOfSymbol(p), ctx);
        // The stdlib's own variable-length rest tuples keep their fence: the
        // dyn pack would shadow the native lowering of the same member.
        const restDeclInStdlib = (() => {
          const d = checker.signatureDeclaration(sig);
          return d !== undefined && ctx.isStdlibFile(d.getSourceFile());
        })();
        if (restT?.kind === "dyn" && checker.isTupleType(checker.getTypeOfSymbol(p)) && restDeclInStdlib) {
          return null;
        }
        // A rest bound to a VARIABLE-LENGTH tuple takes mapType's variable-length
        // tuple rule: the checked-dynamic pack, the slot `(...args: unknown[])` takes.
        // A `...args: any[]` rest slot of a callable the uncompiled .d.ts
        // spells (`listener: (...args: any[]) => void`, EventEmitter's and
        // mysql2's own listener type): the same library-author `any` the
        // bare-`any` PARAMETER rule just below reads as DYN, one array
        // layer out. The slot is the dyn PACK the `unknown[]` spelling maps to
        // (mapType answers dyn for `unknown[]`: measured, a user-spelled
        // `(...args: unknown[]) => void` reads params [dyn] with restIn), so
        // a callable spelled either way is ONE type and the pack ABI,
        // funcCoerceAdapter's unpack and the dyn call thunks all agree. Fires only when the ENCLOSING function type
        // cleared the .d.ts callable gate, like that rule.
        if (restT === null && fromUncompiledCallableLiteral) {
          const restTs = checker.getTypeOfSymbol(p);
          if (checker.isArrayType(restTs)) {
            const el = checker.getTypeArguments(restTs as ts.TypeReference)[0];
            if (el !== undefined && (el.flags & ts.TypeFlags.Any) !== 0) restT = DYN;
          }
        }
        if (process.env["SCRIPTC_REST_WHY"] !== undefined) {
          console.error(`[restwhy] ${p.name}: ts=${checker.typeToString(checker.getTypeOfSymbol(p)).slice(0,70)} -> ir=${restT?.kind ?? "null"}`);
        }
        // A rest bound to a TUPLE of known length is FIXED ARITY in
        // disguise: `...args: Parameters<M[K]>` over a key map whose
        // handlers all take the same count spells exactly that many
        // positional parameters. Expand them — one slot per position,
        // union-per-position when the erasure left a union of tuples — so
        // the signature keeps a calling convention instead of fencing.
        // Tuples of DIFFERING length keep the fence: there is no single
        // honest arity to compile.
        if (restT !== null && restT.kind !== "array" && restT.kind !== "dyn") {
          const positional = tupleArityExpansion(restT, ctx);
          if (positional === null) return null;
          params.push(...positional);
          continue;
        }
        if (!restT || (restT.kind !== "array" && restT.kind !== "dyn")) return null;
        params.push(restT);
        // MARK it. The slot and a fixed parameter of the same type have the
        // same ABI, so the mapped signature used to be identical for
        // `(...a: unknown[]) => T` and `(x: unknown) => T` -- and anything
        // that has to BUILD the arguments from outside the compiler must
        // tell them apart or it packs an array where the callee wanted the
        // first argument. See IrType.restIn.
        sawRestIn = true;
        continue;
      }
      const optional =
        decl !== undefined &&
        ts.isParameter(decl) &&
        (decl.questionToken !== undefined || decl.initializer !== undefined);
      let pt = mapType(checker.getTypeOfSymbol(p), ctx);
      // INFILE_CALLABLE_LITERAL_MARKER: a bare `any` PARAMETER of a
      // callable type literal already admitted above (fromUncompiledCallableLiteral
      // — see isPlainCallableTypeLiteral's own comment) reads as DYN
      // instead of refusing. mysql2's `queryFormat?: (query: string,
      // values: any) => void` and `authSwitchHandler?: (data: any,
      // callback: () => void) => any` are the motivating cases: the SAME
      // "library-author laziness, not a program's own unchecked hole"
      // reasoning the bare-`any` RECORD MEMBER carve-out already applies
      // (see mapRecordTypeInner's own member loop), one syntactic layer
      // deeper — a PARAMETER of a .d.ts-only callable literal instead of
      // the record member itself. Scoped tightly: only fires when the
      // ENCLOSING function type already cleared isPlainCallableTypeLiteral
      // (one call signature, no properties, no construct signature, the
      // declaration itself nothing but the arrow-spelled type syntax), so
      // a program-authored `(x: any) => void` is completely untouched —
      // fromUncompiledCallableLiteral is only ever true for THIS call's
      // own `widened`.
      if (pt === null && fromUncompiledCallableLiteral && (checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Any) !== 0) {
        pt = DYN;
      }
      // A SPELLED `any` parameter of a function type in program source
      // (pg-protocol's `valueMapper?: (value: any, index: number) => ...`,
      // and the union `((...) => T) | undefined` that carries it): the
      // checked-dynamic slot, the same stance the bare `any` parameter of
      // a function declaration already takes.
      if (pt === null && !ctx.dynamic && (checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Any) !== 0 &&
          decl !== undefined && ts.isParameter(decl) && decl.type !== undefined &&
          !ctx.isStdlibFile(decl.getSourceFile())) {
        pt = DYN;
      }
      // An UNTYPED parameter of authored JavaScript (no annotation, no
      // JSDoc type: the checker's `any` is implicit, not a spelled hole).
      // A compiled JS function with such a parameter already takes a
      // checked-dynamic slot (implicitDefaultInstance), so the function
      // TYPE of a value built from one (an object-literal method table
      // a module exports) says the same thing instead of refusing.
      //
      // A function whose body reads `this` is NOT mapped this way: its table
      // is a dyn OBJECT (the method runs with the object as `this`, and a
      // record would hand it a copy), which is what an unmappable function
      // type has always meant.
      if (pt === null && decl !== undefined && ts.isParameter(decl) && decl.type === undefined &&
          (checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Any) !== 0 &&
          isJsSourceFile(decl.getSourceFile()) && !functionBodyReadsThis(decl.parent)) {
        pt = DYN;
      }
      // A bare `any` PARAMETER written in a PACKAGE's declaration file
      // (mysql2's `execute(parameters: any | any[] | {...})`): the library
      // author's lazy any, the checked-dynamic tier -- the same reading
      // callable literals and body-less class members already give it. A
      // program-authored `any` parameter keeps every refusal.
      if (pt === null && decl !== undefined && ts.isParameter(decl) && decl.type !== undefined &&
          (checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Any) !== 0 &&
          decl.getSourceFile().isDeclarationFile && !ctx.isStdlibFile(decl.getSourceFile())) {
        pt = DYN;
      }
      // An options bag defaulted to `{}` in authored JavaScript: the same
      // checked-dynamic slot the lowering of the function gives it (paramShape).
      if (decl !== undefined && ts.isParameter(decl) && decl.type === undefined &&
          decl.initializer !== undefined && ts.isObjectLiteralExpression(decl.initializer) &&
          decl.initializer.properties.length === 0 && isJsSourceFile(decl.getSourceFile())) {
        pt = DYN;
      }
      // A JSDoc scalar claim the program's flow does not prove (jsdoc-param-plan.ts): the function's own parameter takes the representation of the
      // flow, and so does every function VALUE built from it (a slot the function is stored in spells the same parameter types).
      if (pt !== null && decl !== undefined && ts.isParameter(decl)) {
        const plan = JSDOC_PARAM_PLANS.get(decl);
        if (plan !== undefined) pt = DYN;
      }
      // Belt and braces for non-strict type worlds: an optional param's
      // ABI slot is always the undefined-armed union (strictNullChecks
      // already spells it that way; arm it here if the world didn't).
      //
      // A `dyn` slot is ALREADY that union and cannot be widened into one:
      // `undefined` is an inhabitant of the dynamic tier, and withUnitArm
      // refuses a dyn precisely because a union may not carry a dyn ARM.
      // Arming it therefore turned a representable optional parameter into
      // a mapping failure — and that failure was not academic: it is what
      // made `run(sql: string, params?: readonly unknown[])` unmappable in
      // zapo's `WaSqliteConnection` (`readonly unknown[] | undefined` maps
      // to dyn), which took the whole record type down with it, while the
      // SAME parameter spelled `params: readonly unknown[] | undefined`
      // mapped. Two spellings of one type must map alike. The value side
      // already agreed: requireExactArityValue exempts an omittable
      // dyn/jsval slot on the stated ground that "their ABI slot IS the
      // declared param type (no synthesized union)".
      if (optional && pt && pt.kind !== "void" && pt.kind !== "jsval" && pt.kind !== "dyn") {
        const armed = withUndefinedArm(pt, ctx.unions);
        if (!armed) {
          mapTrace(
            `FNPARAMARM ${checker.typeToString(type).slice(0, 46)} . ${p.name} : ` +
              `optional slot of kind '${pt.kind}' admits no undefined arm`,
          );
          return null;
        }
        pt = armed;
      }
      if (!pt) {
        mapTrace(`FNPARAM ${checker.typeToString(type).slice(0, 46)} . ${p.name} : ${checker.typeToString(checker.getTypeOfSymbol(p)).slice(0, 60)}`);
        return null;
      }
      // `(value: void) => void` (Promise<void>'s resolve) is callable with
      // no arguments — a void param is dropped, not a mapping failure.
      if (pt.kind === "void") continue;
      params.push(pt);
    }
    const retT = checker.getReturnTypeOfSignature(sig);
    // `() => never` (a throw-only lambda's inferred type) is assignable to
    // `() => void` and its calls never produce a value — map the return
    // like declaredReturnType does for declarations.
    // UNIONARM_ANY_RETURN_MARKER / INFILE_CALLABLE_LITERAL_MARKER: two
    // independent admissions share this one return-position carve-out, and
    // neither widens the other. (1) under ctx.unionArmAnyReturn (set only
    // by the union-arm loop below, for exactly one constituent being
    // attempted) an `any`-flagged return reads as `unknown` instead of
    // taking the global `any` decline — see the ctx field's own comment.
    // (2) fromUncompiledCallableLiteral (set above, only for a bare
    // callable type literal from an uncompiled .d.ts — see
    // isPlainCallableTypeLiteral's own comment) admits the same return
    // position for the same reason, one syntactic layer deeper; mysql2's
    // `authSwitchHandler?: (data: any, callback: () => void) => any` is its
    // motivating case. Either condition alone is sufficient — and the two
    // routinely hold TOGETHER on mysql2's own shapes (TypeCast's and
    // authSwitchHandler's callable arms are both union-arm attempts whose
    // arm is ALSO a bare .d.ts callable-type-literal), which is harmless
    // precisely because both conditions gate the SAME consequent (DYN):
    // the OR only ever picks between "admitted for reason (1)", "reason
    // (2)", or "both reasons at once", never a different outcome in the
    // overlap. This is a plain OR, not a new, wider rule: a call site that
    // is neither a union-arm attempt nor mapping a bare .d.ts callable
    // literal still takes the global `any` decline exactly as before.
    // LIBRARY-AUTHOR any RETURN (the return-position twin of the bare-`any`
    // PARAMETER rule above): a signature declared in a package's .d.ts whose
    // return resolves to `any` -- spelled, or by instantiating a declared
    // type parameter (lru.min's `get(key: Key): Value | undefined` with
    // Value = any, the record member that blocked mysql2's createLRU) -- is
    // the library's lazy `any`: the checked-dynamic tier. The stdlib and the
    // program's own declarations keep the global `any` decline.
    // The package's own SOURCE (a provenance-attested tree, compiled from its
    // implementation rather than its .d.ts) is the same library author.
    const sigDeclForRet = checker.signatureDeclaration(sig);
    const libraryAnyReturn =
      !ctx.dynamic &&
      sigDeclForRet !== undefined &&
      ((sigDeclForRet.getSourceFile().isDeclarationFile && !ctx.isStdlibFile(sigDeclForRet.getSourceFile())) ||
        isProvenanceSourceFile(sigDeclForRet.getSourceFile().fileName));
    const ret =
      retT.flags & ts.TypeFlags.Never
        ? VOID
        : (ctx.unionArmAnyReturn === true || fromUncompiledCallableLiteral || libraryAnyReturn || (!ctx.dynamic && spellsAnyReturn(sigDeclForRet)) || (!ctx.dynamic && truthinessCallbackReturn(sigDeclForRet))) && (retT.flags & ts.TypeFlags.Any) !== 0
          ? DYN
          : mapType(retT, ctx);
    if (!ret) {
      mapTrace(`FNRET ${checker.typeToString(type).slice(0, 46)} -> ${checker.typeToString(retT).slice(0, 60)}`);
      return null;
    }
    // A JS function whose JSDoc scalar return the body contradicts (jsdoc-param-plan.ts): every function VALUE built from it answers the scalar OR undefined too.
    const widenedRetDecl = checker.signatureDeclaration(sig);
    const retOut =
      widenedRetDecl !== undefined && ts.isFunctionDeclaration(widenedRetDecl) && JSDOC_WIDENED_RETURNS.has(widenedRetDecl) &&
      (ret.kind === "f64" || ret.kind === "string" || ret.kind === "bool")
        ? (withUndefinedArm(ret, ctx.unions) ?? ret)
        : ret;
    return sawRestIn ? { kind: "func" as const, params, ret: retOut, restIn: true as const } : funcOf(params, retOut);
  };
  if (callSigs.length === 1) return mapOneSig(callSigs[0]!, ctx);
  // AN OVERLOAD SET as a member of a body-less .d.ts class instance
  // (mysql2's `Connection.end`, `escapeId`, `query`, `execute`). A record
  // field holds ONE closure, so the member is the MERGED signature: every
  // overload maps on its own (a generic one at its constraint), parameter
  // `i` is the union of the types the overloads give position `i` (a dyn if
  // any overload spells `any` there; undefined-armed when some overload stops
  // short of it), and the result must be the SAME type in every overload —
  // true of every overloaded member mysql2 declares. Callers see the
  // overloads (the checker resolves the call to one of them) and the argument
  // coerces into that overload's slice of the merged parameter. Overloads
  // whose results differ keep the refusal: a merged result would hand the
  // caller a wider type than the overload it called promised.
  if (callSigs.length > 1 && ctx.declMember === true && !ctx.dynamic && checker.getConstructSignatures(widened).length === 0) {
    const stdlibSet = hasStdlibSignature(widened, checker, ctx);
    const fns: (IrType & { kind: "func" })[] = [];
    for (const sg of callSigs) {
      const f = mapOneSig(sg, ctx);
      if (f === null || f.kind !== "func" || f.rest === true || (stdlibSet && f.restIn === true)) {
        mapTrace(`OVERLOAD ${checker.typeToString(type).slice(0, 60)} -> an overload does not map on its own`);
        return null;
      }
      fns.push(f);
    }
    const ret0 = fns[0]!.ret;
    // The overloads answer different types: the closure answers DYN (the
    // checked-dynamic value). Each call site narrows the result to the type
    // of the overload tsc RESOLVED (reconcileOverloadReturn's dyn rule,
    // lower-calls.ts), so a call of one overload reads exactly its own type.
    // A stdlib overload set with differing returns is refused, as before
    // overload sets were admitted: its own lowering answers those calls.
    if (stdlibSet && !fns.every((f) => typeEquals(f.ret, ret0))) return null;
    const retOut: IrType = fns.every((f) => typeEquals(f.ret, ret0)) ? ret0 : DYN;
    // A REST overload (`call(...args: [cmd: string, ...rest: T[]])`, the
    // variadic-tuple spelling of ioredis RedisCommander) cannot merge by
    // position: its surplus arguments are one trailing array. The merged
    // closure is the checked-dynamic pack, the slot each rest overload maps
    // to on its own (mapType's variable-length tuple rule).
    if (!stdlibSet && fns.some((f) => f.restIn === true)) {
      return { kind: "func" as const, params: [DYN], ret: retOut, restIn: true as const };
    }
    const width = Math.max(...fns.map((f) => f.params.length));
    const mergedParams: IrType[] = [];
    for (let i = 0; i < width; i++) {
      const armsByKey = new Map<string, IrType>();
      let anyDyn = false;
      let short = false;
      for (const f of fns) {
        const pt = f.params[i];
        if (pt === undefined) {
          short = true;
          continue;
        }
        if (pt.kind === "dyn") {
          anyDyn = true;
          continue;
        }
        let parts: readonly IrType[] = [pt];
        if (pt.kind === "union") {
          const u = ctx.unions.get(pt.unionId);
          if (u === undefined || ctx.unions.isPending(pt.unionId) || u.arms.length === 0) return null;
          parts = u.arms;
        }
        for (const part of parts) armsByKey.set(typeKey(part), part);
      }
      if (anyDyn) {
        mergedParams.push(DYN);
        continue;
      }
      if (short) armsByKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
      const sorted = [...armsByKey.values()].sort((x, y) => (typeKey(x) < typeKey(y) ? -1 : 1));
      if (sorted.length === 1) {
        mergedParams.push(sorted[0]!);
        continue;
      }
      if (!unionArmsHaveHomes(sorted, ctx.unions)) {
        mapTrace(`OVERLOAD ${checker.typeToString(type).slice(0, 60)} -> parameter ${i} arms have no union home`);
        return null;
      }
      mergedParams.push({ kind: "union", unionId: ctx.unions.intern(sorted) });
    }
    return funcOf(mergedParams, retOut);
  }
  // Records: object types whose members are all data properties (shorthand
  // methods in type position count — they're func-typed fields) with
  // mappable types; no call/construct signatures, no index signatures, not
  // a tuple, and declared in USER code (lib interfaces like
  // Function/Object/Iterable stay unmapped — the standard-library types are
  // a type world, not data shapes). Optional properties (`a?: T`) need no special handling: under
  // strictNullChecks the checker types them `T | undefined`, so the field
  // maps to an undefined-armed union — optionality lives entirely in the
  // field TYPE, which is also what keeps `{a: string}` and `{a?: string}`
  // distinct interned shapes (and makes `{a?: string}` and
  // `{a: string | undefined}` deliberately the SAME shape, matching tsc's
  // mutual assignability without exactOptionalPropertyTypes). Two
  // structurally identical types intern to one shapeId.
  //
  // Mapped-type results (`Partial<Config>`, `Record<"a" | "b", number>`,
  // Pick/Omit spellings) and intersections of object types resolve through
  // the SAME path: the member walk below asks the checker for the resolved
  // property list, so a utility type interns the identical shape its
  // longhand spelling would. Intersections are a distinct TypeFlag, hence
  // the widened condition.
  // A USER-declared child-process-shaped interface (the ngrok
  // NgrokChildProcess idiom — `spawn(...) as NgrokChildProcess`, declared
  // so tests can hand in mocks): every member is named on the lowered
  // ChildProcess surface AND at least two are the handle-defining ones
  // (kill/on/stdout/stderr/unref/exitCode — a data record like
  // `{ pid: number }` never qualifies). The TYPE maps to the child
  // handle: in a compiled program the only VALUE producer is spawn
  // itself (a mock object literal in this slot fences at its
  // construction site), and every member the interface may declare is
  // exactly a lowered child member, so uses typecheck against the
  // interface and lower against the handle.
  if (
    flags & ts.TypeFlags.Object &&
    callSigs.length === 0 &&
    psym !== undefined &&
    checker.declarationsOf(psym).length > 0 &&
    checker.declarationsOf(psym).every(
      (d) => ts.isInterfaceDeclaration(d) && !ctx.isStdlibFile(d.getSourceFile()),
    )
  ) {
    const CHILD_SURFACE = new Set([
      "pid", "exitCode", "killed", "kill", "on", "once", "off",
      "removeListener", "unref", "ref", "stdout", "stderr",
    ]);
    const CHILD_CORE = new Set(["kill", "on", "stdout", "stderr", "unref", "exitCode"]);
    const props = checker.getPropertiesOfType(widened);
    let core = 0;
    const childShaped =
      props.length > 0 &&
      props.every((p) => {
        if (!CHILD_SURFACE.has(p.name)) return false;
        if (CHILD_CORE.has(p.name)) core++;
        return true;
      });
    if (childShaped && core >= 2) return CHILD_T;
  }
  if (flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) && callSigs.length === 0) {
    const viaAlias = mapGenericUtilityAlias(widened, ctx);
    if (viaAlias) return viaAlias;
    const viaClass = mapClassNarrowing(widened, ctx);
    if (viaClass) return viaClass;
    const record = mapRecordType(widened, ctx);
    if (record) return record;
  }
  // Unions. `boolean` is internally `true | false`, and narrowing produces
  // literal unions like `"a" | "b"` — parts that map to the SAME IR type
  // collapse (deduplicated by typeKey), so a single surviving arm is just
  // that type. Two or more distinct arms become a TAGGED union: the
  // typeKey-sorted arm list is interned (its identity), and an arm's index
  // in that list is its runtime tag. `undefined` and `null` PARTS become
  // the unit arms undefinedT/nullT — strictNullChecks spells optionality
  // as exactly these unions (`string | undefined`, `number | null`), and
  // union membership is the only position where the units are
  // representable. Deliberately unmapped: any other unmappable part
  // (poisons the union), void parts, func arms (closure identity vs tag
  // interplay, later). RECURSIVE unions (`type Tree = Leaf | { children:
  // Tree[] }`, the optional-field spelling `a?: A` of a mutually recursive
  // pair) map as NAMED RECURSIVE UNIONS: a back-reference to an in-progress
  // union answers a placeholder id whose arms fill in when this frame
  // completes — the ShapeRegistry knot, mirrored (identity per checker
  // type; context-sensitive frames stay fenced).
  if (widened.isUnionType()) {
    // `AsyncIterable<T> | Iterable<T>` (with or without null/undefined): the source of a `for await` that takes either protocol.
    {
      const source = iterableSourceUnion(ts.constituentTypes(widened), ctx);
      if (source !== null) return source;
    }
    // Every arm a TUPLE over one element type: the union is an ARRAY of
    // that type. A table of fixed-length literal rows is what this is in
    // practice, and the only thing the arms disagree on is LENGTH, which
    // the array representation carries at runtime anyway. Each arm maps
    // on its own already; without this the union of them had none, so
    // reading a row out of such a table fenced on a value whose every
    // possible shape was compilable.
    {
      const rows = uniformTupleUnionElem(widened, ctx);
      if (rows !== null) return arrayOf(rows);
    }
    // Inside a member of a body-less .d.ts class (ctx.declMember), a union with
    // an array-of-unknown constituent (`({} | null | undefined)[]`, which maps
    // to the dyn array) is the library author saying "any value": mysql2's
    // `QueryValues` is `string | number | bigint | boolean | Date | null |
    // undefined | Blob | Buffer | Uint8Array | Raw | ({} | null | undefined)[] |
    // { [key: string]: QueryValues }`. A union cannot carry a dyn arm beside
    // typed ones, and the dyn collapse below wants every arm convertible, which
    // `Date`, `Blob` and `Buffer` are not and which the recursive record arm
    // cannot even be asked before its own placeholder is minted. The union is
    // the checked-dynamic tier. A value that tier cannot hold is refused at
    // its coercion site, loudly.
    // The same author-says-any-value reading holds for a union a PACKAGE's
    // declaration file spells (the interface member `values?: QueryValues` of
    // mysql2's QueryOptions is not a class member, and is the same type): one
    // of its named constituents (`Raw`, `TypedParameterValue`...) is declared
    // in a declaration file that is not the standard library's.
    const aliasInDts = (): boolean =>
      ts.constituentTypes(widened).some((c) => {
        const s = c.getSymbol();
        return (
          s !== undefined &&
          checker.declarationsOf(s).some((d) => d.getSourceFile().isDeclarationFile && !ctx.isStdlibFile(d.getSourceFile()))
        );
      });
    // The probe maps each ARRAY arm on its own, which for a RECURSIVE union
    // (`type V = string | V[] | { [k: string]: V }`, mysql2's ExecuteValues)
    // re-enters this very union before its in-progress guard below exists:
    // the descent repeated until the depth cap, the array arm answered null,
    // and every member naming the union left its shape. A union already being
    // probed is not probed again; its recursion is the guard's to answer.
    if ((ctx.declMember === true || aliasInDts()) && !ctx.dynamic && !dynArrayProbing.has(widened)) {
      dynArrayProbing.add(widened);
      try {
        for (const part of ts.constituentTypes(widened)) {
          if (checker.isArrayType(part) && mapType(part, ctx)?.kind === "dyn") return DYN;
        }
      } finally {
        dynArrayProbing.delete(widened);
      }
    }
    const knownRecursive = unions.recursiveUnionFor(widened);
    if (knownRecursive !== undefined) {
      // A placeholder whose frame failed is POISONED, not empty: refuse the
      // type rather than answer a union the program never had.
      if (unions.isPoisoned(knownRecursive)) return null;
      return { kind: "union", unionId: knownRecursive };
    }
    if (unions.inProgress.has(widened)) {
      return { kind: "union", unionId: unions.recursiveRef(widened) };
    }
    unions.inProgress.add(widened);
    const sensitivityAtEntry = contextResolutions;
    // A FAILED union frame is the one moment its placeholder is known to be
    // orphaned: no later frame will finalize it, and anything interned
    // during the attempt reached the program only through this union. Mark
    // here and roll back on failure — a during-mapping test cannot tell an
    // orphan from a legitimately in-flight placeholder (ordinary fields
    // hold those constantly), so the distinction has to be made where the
    // failure is observed.
    // Rolling the whole frame back is too broad: shapes interned while it
    // ran are reachable from elsewhere, and discarding them makes this very
    // union stop mapping. Only the placeholder THIS frame left behind is
    // known to be garbage.
    const hadPlaceholder = unions.recursivePending(widened);
    let frameOk = false;
    try {
      // The unit-literal value a type pins, or null if it is not one. Two
      // arms that pin DIFFERENT unit values are mutually exclusive — the
      // discriminant witness an uninhabited intersection turns on.
      const unitValue = (t: ts.Type): string | null =>
        t.isStringLiteralType() ? `s:${t.value}` : t.isNumberLiteralType() ? `n:${t.value}` : null;
      // An intersection is UNINHABITED when two of its object constituents
      // require the same property at disjoint unit-literal types — the
      // classic `DiscriminatedUnion & { kind: 'x' }` after distribution,
      // where the non-matching members become `{ kind: 'a' } & { kind: 'x'
      // }`. The checker keeps that as an Intersection (not a `never` flag)
      // and drops the contradictory key, so getPropertiesOfType is empty
      // and only the constituents carry the witness. REQUIRED occurrences
      // only: an optional side can be satisfied by omission. Conservative —
      // it never reports an inhabited type uninhabited, so a miss just
      // keeps the existing fence.
      const intersectionUninhabited = (part: ts.Type): boolean => {
        if (!part.isIntersectionType()) return false;
        const pinned = new Map<string, string>();
        for (const member of ts.constituentTypes(part)) {
          for (const p of checker.getPropertiesOfType(member)) {
            if (p.flags & ts.SymbolFlags.Optional) continue;
            const v = unitValue(checker.getTypeOfSymbol(p));
            if (v === null) continue;
            const prev = pinned.get(p.name);
            if (prev !== undefined && prev !== v) return true;
            pinned.set(p.name, v);
          }
        }
        return false;
      };
      // WHAT THE ARMS PIN. `operation: 'set'` maps to the plain `string`
      // slot like any other property, and this frame is the last place
      // that still knows the literal -- so record it here, per PART, and
      // hand the finished table to the registry with the arms.
      //
      // Buffered rather than computed inline: getPropertiesOfType is a
      // checker round trip (this file's memo exists because those are the
      // compiler's dominant cost), and a union with fewer than two record
      // arms can carry no discriminant that separates anything. A part
      // spliced in from a nested union contributes `null` -- the arms are
      // already IR types there, so nothing is known about them either way,
      // and 'nothing known' has to WEAKEN a sibling part's claim.
      const armObs: { part: ts.Type | null; arm: IrType; lits?: Record<string, string[]> }[] = [];
      const byKey = new Map<string, IrType>();
      for (const part of ts.constituentTypes(widened)) {
        // An UNINHABITED arm contributes no runtime value — `T | never ≡ T`
        // — so elide it rather than fence (or, for a bare `never`, rather
        // than pollute the union with never's f64 placeholder slot).
        if (part.flags & ts.TypeFlags.Never || intersectionUninhabited(part)) {
          continue;
        }
        // A `void` PART is inhabited only by undefined (`Promise<void> |
        // void` return types, `string | void`): it becomes the undefinedT
        // unit arm, exactly like an undefined part — the value either
        // exists or is undefined, and the union tag is the test. Standalone
        // void stays VOID (the return-position mapping above).
        if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
          byKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
          continue;
        }
        if (part.flags & ts.TypeFlags.Null) {
          byKey.set(typeKey(NULL_T), NULL_T);
          continue;
        }
        // UNIONARM_ANY_RETURN_MARKER: this ARM, and only this arm's own
        // mapType attempt, is let off the global `any`-return decline — see
        // isAnyReturningPlainCallable and the ctx field's own comment.
        // Pre-filtered (not just passed unconditionally) so the flag never
        // rides into a RECORD arm's nested member mapping: a part that is
        // itself a plain callable with an `any` return gets the lenient
        // ctx; every other arm (including one that happens to be a record
        // whose OWN field is such a callable) maps under the ordinary ctx,
        // exactly as before.
        const armCtx: TypeMapperCtx = isAnyReturningPlainCallable(part, checker)
          ? { ...ctx, unionArmAnyReturn: true }
          : ctx;
        const mapped = mapType(part, armCtx);
        // A jsval PART absorbs the union: `GeneratedFile | undefined` (a
        // package-declared arm) is one island handle — the engine's
        // undefined/null ARE handle values, and any data sibling is
        // representable in the engine too, so the handle is the one
        // runtime representation. Exactly tsc's own collapse for `any | T`
        // (which never even reaches here as a union). Sibling arms that
        // already mapped don't matter — and ones that would NOT map on
        // their own don't block the absorb either: a STATIC value of such
        // an arm flowing in still fences per-site at the marshal
        // (jsvalIn's boundary message).
        if (mapped?.kind === "jsval") return JSVAL;
        if (!mapped) {
          // Before failing the whole union, let a LATER jsval part absorb.
          for (const rest of ts.constituentTypes(widened)) {
            if (mapType(rest, ctx)?.kind === "jsval") return JSVAL;
          }
          mapTrace(
            `UNIONARM ${checker.typeToString(widened).slice(0, 60)} . arm ` +
              `${checker.typeToString(part).slice(0, 90)}`,
          );
          return null;
        }
        // A UNION arm is a nested union. That is a shape the IR has no slot
        // for, but it is NOT an ambiguity: `(A | B) | C` IS `A | B | C`, and
        // ts flattens exactly that for every union it can SEE. What reaches
        // here is a SUBSTITUTED arm — a type parameter bound to a union
        // (mapTypeInner's resolveTypeParam hook), an intersection or a
        // narrowed parameter that mapped to one — which no ts-level
        // flattening can reach, because the nesting only exists after the
        // binding is applied. Splice its arms in, so the home rules below
        // judge the FLAT arm set: that set is exactly what a runtime tag has
        // to tell apart, and it is the same set the caller's own union
        // already carries.
        // A PENDING placeholder is the one union that cannot be flattened:
        // a back-reference minted its id and the frame that fills its arms
        // is still running, so there is nothing to splice. It keeps the
        // fence.
        if (mapped.kind === "union") {
          const inner = unions.get(mapped.unionId);
          if (inner !== undefined && !unions.isPending(mapped.unionId) && inner.arms.length > 0) {
            unionArmFlattens++;
            if (process.env["SCRIPTC_FLATTEN_WHY"] !== undefined) {
              console.error(
                `[flattenwhy] #${unionArmFlattens} ${checker.typeToString(widened).slice(0, 70)}` +
                  ` . arm ${checker.typeToString(part).slice(0, 40)} -> ${inner.arms.length} arms`,
              );
            }
            inner.arms.forEach((innerArm, j) => {
              byKey.set(typeKey(innerArm), innerArm);
              // The inner union already answered this question for its own
              // arms; splicing them in must not throw that away, or a
              // substituted arm would silently unconstrain everything it
              // is spliced beside.
              armObs.push({ part: null, arm: innerArm, lits: armDiscrimLits(inner, j) });
            });
            continue;
          }
        }
        byKey.set(typeKey(mapped), mapped);
        armObs.push({ part, arm: mapped });
      }
      const arms = [...byKey.values()];
      // Every arm elided as uninhabited: the union itself is `never`. It has
      // no reachable value (the checker would have flagged a spelled-out
      // never before this), so the f64 placeholder — never's standalone
      // slot — stands in for the unobservable value.
      if (arms.length === 0) return F64;
      // A single surviving UNIT arm cannot stand alone (degenerate — the
      // checker collapsed everything else away); anything else single is
      // just that type. A single arm UNDER A MINTED PLACEHOLDER cannot
      // stand either: back-references already handed out the union id, and
      // a one-armed union has no representation — fence the degenerate
      // recursive spelling honestly.
      if (arms.length === 1 && isUnitType(arms[0]!)) return null;
      if (arms.length === 1) {
        if (unions.recursivePending(widened)) return null;
        return arms[0]!;
      }
      // SEVERAL PROMISE ARMS BESIDE THEIR OWN SETTLED VALUES COLLAPSE INTO ONE
      // SETTLE-OR-VALUE PROMISE. mysql2's AuthPlugin returns `Promise<string>
      // | string | Buffer | Promise<Buffer> | null`: the value, or a promise
      // of it, or nothing. The union-home rules below refuse a second
      // promise arm (two promises are both `typeof "object"`), and the
      // all-promise collapse right after this block does not apply because
      // the data arms are there too.
      //
      // The same argument as the all-promise collapse carries over: no
      // operation can observe WHICH promise arm a value came from, only
      // what it settles to, so the promise arms are one `Promise<P>`. Here
      // P is the union of their payloads AND of every non-promise arm. The
      // second half widens a promise's payload by the arms the data side
      // already holds, which is the covariance `Promise<string>` ->
      // `Promise<string | Buffer | null>` TypeScript itself grants, and it
      // is not observable either: the data arms keep their own tags (a
      // `null` arm stays a `null` arm, never a promise settling to null),
      // and `await` yields payload plus those arms either way. What it buys
      // is exactly the shape the one-promise rule already compiles
      // (settleOrValueArms: the non-promise arms ARE the payload's arms, so
      // the union's own tag picks the branch and `await` needs no test).
      //
      // Applies only when it lands on that shape: at least TWO promise arms
      // (a single one keeps today's rule untouched), every promise over a
      // non-promise payload, and every promise payload arm also a
      // non-promise arm (`Promise<number> | string` has no such home and
      // keeps its refusal).
      if (
        !unions.recursivePending(widened)
      ) {
        const promiseArms = arms.filter((a): a is IrType & { kind: "promise" } => a.kind === "promise");
        const dataArms = arms.filter((a) => a.kind !== "promise");
        if (promiseArms.length >= 2 && dataArms.length >= 1 && promiseArms.every((a) => a.inner.kind !== "promise")) {
          const dataKeys = new Set(dataArms.map((a) => typeKey(a)));
          let spliceable = true;
          const payloadByKey2 = new Map<string, IrType>();
          for (const pa of promiseArms) {
            if (pa.inner.kind === "union") {
              const inner = unions.get(pa.inner.unionId);
              if (inner === undefined || unions.isPending(pa.inner.unionId) || inner.arms.length === 0) {
                spliceable = false;
                break;
              }
              for (const ia of inner.arms) payloadByKey2.set(typeKey(ia), ia);
            } else {
              payloadByKey2.set(typeKey(pa.inner), pa.inner);
            }
          }
          if (spliceable && [...payloadByKey2.keys()].every((k) => dataKeys.has(k))) {
            for (const da of dataArms) payloadByKey2.set(typeKey(da), da);
            const payloadArms2 = [...payloadByKey2.values()];
            if (payloadArms2.length >= 2 && unionArmsHaveHomes(payloadArms2, unions)) {
              const sorted2 = [...payloadArms2].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
              const merged: IrType = { kind: "promise", inner: { kind: "union", unionId: unions.intern(sorted2) } };
              mapTrace(
                `PROMISESETTLEUNION ${checker.typeToString(widened).slice(0, 70)} -> ` +
                  `${dataArms.length} data arms + promise<${payloadArms2.length} arms>`,
              );
              arms.splice(0, arms.length, ...dataArms, merged);
            }
          }
        }
      }
      // ALL-PROMISE UNIONS COLLAPSE INTO ONE PROMISE. A ternary whose two
      // arms are promises types as `Promise<A> | Promise<B>` — the shape
      // `cond ? Promise.resolve(null) : requirePreKey(...)` takes, and one
      // of the commonest ways to spell an optional async lookup. The
      // union-home rules below refuse a second promise arm, and rightly:
      // two promises are both `typeof "object"`, so no runtime test could
      // tell the arms apart.
      //
      // But nothing ever has to tell them apart. `Promise<A> | Promise<B>`
      // and `Promise<A | B>` have the SAME inhabitants — a promise that
      // settles to an A or to a B — and the same consumers: a promise is
      // write-only from the producer and read-only through `await`/`then`,
      // so no operation can observe WHICH arm a value came from, only what
      // it settles to. Collapsing to one promise over the union of the
      // payloads is therefore not a widening; it is the same type spelled
      // so the IR can hold it.
      //
      // The payload union comes from the checker (`getAwaitedType`
      // distributes over the union), NOT from stitching the mapped arms
      // together: that way the payload takes the ORDINARY union mapping
      // with every one of its home rules intact, so a payload union that
      // genuinely has no representation (`Promise<Map<K,V>> |
      // Promise<string>`) still fences instead of being smuggled in
      // through the promise.
      //
      // Gated on every arm being a promise over a NON-promise payload:
      // getAwaitedType unwraps recursively, so a nested promise arm would
      // have its payload flattened past a level the IR does keep.
      if (
        arms.length >= 2 &&
        arms.every((a) => a.kind === "promise" && a.inner.kind !== "promise") &&
        !unions.recursivePending(widened)
      ) {
        // The payload arms, deduped by key exactly as the outer union
        // deduped its own. (`getAwaitedType` cannot answer here: the ts7
        // facade cannot BUILD a union type, so a union whose arms unwrap
        // to more than one distinct type returns undefined by design. The
        // arms are already mapped, so the payload set is in hand.)
        //
        // Computed PART BY PART, under the same unit rule the outer union
        // loop uses a hundred lines up: a `null` PART contributes the NULL_T
        // arm, an `undefined`/`void` PART the UNDEFINED_T one. That symmetry
        // is load-bearing here. STANDALONE `null` maps to the unit-only
        // union (`null | undefined`), because a lone unit arm has no home of
        // its own; splicing THAT mapping in as `Promise<null>`'s payload
        // gives `Promise<null> | Promise<boolean>` the payload
        // `bool | null | undefined`, while `Promise<boolean | null>` — the
        // same type, one spelling apart — gets `bool | null`. Two IR types
        // for one type is what made `Promise.all`'s tuple-field comparison
        // decline zapo's `cond ? Promise.resolve(null) : requirePreKey(...)`
        // (SignalProtocol.ts:441): the collapse landed, the payload was one
        // arm wider than the position the checker typed, and the entry could
        // not be matched against its own result tuple.
        //
        // Only NULL and UNDEFINED payloads take the part-wise rule. A `void`
        // payload keeps whatever its standalone mapping gives, so
        // `Promise<void> | Promise<T>` refuses exactly as it did before.
        const payloadByKey = new Map<string, IrType>();
        let payloadSpliceable = true;
        for (const part of ts.constituentTypes(widened)) {
          if (part.flags & ts.TypeFlags.Never || intersectionUninhabited(part)) continue;
          const awaited = checker.getAwaitedType(part);
          if (awaited !== undefined && (awaited.flags & ts.TypeFlags.Undefined) !== 0) {
            payloadByKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
            continue;
          }
          if (awaited !== undefined && (awaited.flags & ts.TypeFlags.Null) !== 0) {
            payloadByKey.set(typeKey(NULL_T), NULL_T);
            continue;
          }
          const a = mapType(part, ctx);
          if (a === null || a.kind !== "promise") {
            payloadSpliceable = false;
            break;
          }
          // Mirror the outer branch's nested-union SPLICE. A payload is
          // often ALREADY a union — `Promise<A | B>` beside `Promise<C>` is
          // a three-arm payload. `(A | B) | C` IS `A | B | C`, and the flat
          // set is exactly what a runtime tag has to tell apart. A PENDING
          // placeholder cannot be spliced (the frame filling its arms is
          // still running), so it keeps the fence rather than contributing
          // an empty arm set.
          if (a.inner.kind === "union") {
            const inner = unions.get(a.inner.unionId);
            if (inner === undefined || unions.isPending(a.inner.unionId) || inner.arms.length === 0) {
              payloadSpliceable = false;
              break;
            }
            for (const innerArm of inner.arms) payloadByKey.set(typeKey(innerArm), innerArm);
            continue;
          }
          payloadByKey.set(typeKey(a.inner), a.inner);
        }
        if (!payloadSpliceable) return null;
        const payloadArms = [...payloadByKey.values()];
        let payload: IrType | null = null;
        if (payloadArms.length === 1) {
          // Distinct promise types over the SAME payload: `Promise<T>` in
          // two spellings. One promise, no union needed.
          payload = payloadArms[0]!;
        } else if (unionArmsHaveHomes(payloadArms, unions)) {
          // The payload earns its union home under the SAME rules a union
          // spelled directly must satisfy — arriving inside a promise
          // grants nothing.
          const sorted = [...payloadArms].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
          payload = { kind: "union", unionId: unions.intern(sorted) };
        }
        if (process.env["SCRIPTC_PROMUNION_WHY"] !== undefined) {
          console.error(
            `PROMUNION ${checker.typeToString(widened).slice(0, 70)} arms=${arms.length}` +
              ` -> ${payload === null ? "<refused>" : `promise<${typeKey(payload).slice(0, 60)}>`}`,
          );
        }
        if (payload === null) return null;
        mapTrace(`PROMISEUNION ${checker.typeToString(widened).slice(0, 70)} -> promise<${typeKey(payload).slice(0, 50)}>`);
        return { kind: "promise", inner: payload };
      }
      // The `string | object`-family COLLAPSE (world unification lane 3):
      // a union with an 'object'/'unknown'/`{}`-flavored arm (dyn) beside
      // arms the checked-dynamic representation FAITHFULLY holds maps to
      // DYN WHOLESALE — the checked-dynamic tree's scalar kinds ARE the scalar arms (===,
      // typeof, switch dispatch all exact), typeof/Array.isArray/unit
      // narrowing on dyn already dispatches natively (dynTest +
      // maybeNarrow's validated scalar extraction), and engine-valued
      // arms ride the island kind (SCR_DYN_JSVAL), so no per-arm runtime
      // tag is ever needed and the component fence retires at these
      // sites. The domain is dynSubsumableUnionArm's: scalars, units, dyn
      // itself, and records/arrays inside the dynFrom conversion domain
      // (those enter as dyn data — the deep-copy stance, so identity and
      // mutation coupling with the source value end at the slot;
      // SEMANTICS.md). Arms with real typed representations whose
      // semantics would DEGRADE under the collapse — class instances,
      // Maps/Sets, functions (closure identity, `x === String`
      // narrowing), promises, regexes, generators, handles — keep their
      // existing union homes and fences below. A pending recursive
      // placeholder cannot collapse (back-references already hold the
      // union id); the degenerate recursive spelling keeps its fence.
      if (
        arms.some((a) => a.kind === "dyn") &&
        // A promise of a checked-dynamic value rides too: boxed, it is still adopted by `await` and `then`.
        arms.every((a) => (a.kind === "promise" && a.inner.kind === "dyn") || dynSubsumableUnionArm(a, ctx)) &&
        !unions.recursivePending(widened)
      ) {
        return DYN;
      }
      // A union that cannot collapse (a typed arm, or a recursive spelling: mysql2's `ExecuteValues`) gives `Blob` an arm of
      // its own, holding the Blob's dyn value under its own tag (isBlobArm).
      const dynAt = arms.findIndex((a) => a.kind === "dyn");
      if (dynAt >= 0) {
        const dynParts = ts.constituentTypes(widened).filter((p) => mapType(p, ctx)?.kind === "dyn");
        if (dynParts.length > 0 && dynParts.every((p) => isStdlibBlob(p, ctx))) {
          arms.splice(dynAt, 1, { kind: "opaque", name: "Blob" });
        }
      }
      if (!unionArmsHaveHomes(arms, unions)) {
        return null;
      }
      arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
      // The per-arm literal table, aligned with the CANONICAL arm order
      // (an arm's index there is its runtime tag). Two parts that mapped
      // to the SAME arm intersect: the arm holds both their values, so
      // only a literal they agree on constrains it.
      const armLits = ((): Record<string, string[]>[] => {
        if (armObs.filter((o) => o.arm.kind === "record").length < 2) return arms.map(() => ({}));
        const litsOfPart = (part: ts.Type, arm: IrType): Record<string, string[]> => {
          if (arm.kind !== "record") return {};
          const shape = ctx.shapes.get(arm.shapeId);
          if (shape === undefined) return {};
          const pinned: Record<string, string[]> = {};
          for (const p of checker.getPropertiesOfType(part)) {
            // REQUIRED properties only -- an optional one is satisfied by
            // omission, so it constrains no value of the arm.
            if (p.flags & ts.SymbolFlags.Optional) continue;
            const f = shape.fields.find((x) => x.name === p.name);
            // Only a plain `string` SLOT can be tested: that is where the
            // literal went, and it is what the emitted predicate reads.
            if (f === undefined || f.type.kind !== "string") continue;
            const pt = checker.getTypeOfSymbol(p);
            // A NUL inside the literal has no C-string constant to be
            // compared against (the LLVM lane interns a NUL-terminated
            // one), and no source spells one on purpose. Not recorded
            // rather than mis-compared.
            if (pt.isStringLiteralType() && !pt.value.includes("\u0000")) pinned[p.name] = [pt.value];
          }
          return pinned;
        };
        const byArm = new Map<string, Record<string, string[]>>();
        for (const o of armObs) {
          if (o.arm.kind !== "record") continue;
          const k = typeKey(o.arm);
          // Two PARTS that mapped to the same arm: the arm holds the
          // values of both, so the sets UNION. (Intersecting them was the
          // fourth fence in front of zapo's appstate rows: several schema
          // keys share one IR shape, and asking for a single agreed value
          // left that arm pinning nothing at all.)
          const seen = o.lits ?? (o.part === null ? {} : litsOfPart(o.part, o.arm));
          const prev = byArm.get(k);
          byArm.set(k, prev === undefined ? seen : mergeArmLitSets(prev, seen));
        }
        return arms.map((a) => byArm.get(typeKey(a)) ?? {});
      })();
      if (process.env["SCRIPTC_DISCRIM_WHY"] !== undefined && armLits.some((m) => Object.keys(m).length > 0)) {
        console.error(
          `DISCRIM ${checker.typeToString(widened).slice(0, 70)} -> ` +
            armLits.map((m) => JSON.stringify(m)).join(" | ").slice(0, 600),
        );
      }
      if (unions.recursivePending(widened)) {
        // The knot closed through this union. A frame that resolved
        // through context-sensitive hooks (generic type parameters, mixin
        // instantiations) cannot intern by checker-type identity — the
        // same ts.Type answers differently per instantiation — so
        // recursive generic-open unions stay fenced.
        if (contextResolutions !== sensitivityAtEntry) {
          // The frame refuses to CACHE by checker-type identity (the same
          // ts.Type answers differently per instantiation), so the type
          // stays fenced. But the placeholder was already handed to a
          // back-reference, and `arms` above are this frame's real,
          // fully-mapped arms — fill it in with them. Leaving it empty
          // would strand a degenerate union in whatever already holds it;
          // inventing arms would strand a false one.
          if (arms.length >= 2) {
            const id = unions.finalizeRecursive(widened, arms, armLits);
            const answer: IrType = { kind: "union", unionId: id };
            if (referencesPendingPlaceholder(answer, unions, ctx.shapes) !== null) return null;
            frameOk = true;
            return answer;
          }
          return null;
        }
        frameOk = true;
        return { kind: "union", unionId: unions.finalizeRecursive(widened, arms, armLits) };
      }
      frameOk = true;
      return { kind: "union", unionId: unions.intern(arms, armLits) };
    } finally {
      unions.inProgress.delete(widened);
      // A frame that failed AFTER a back-reference minted its placeholder
      // leaves an id nothing will ever finalize; whatever already holds it
      // would reach the validator as a union with no arms. Discard it here
      // — the one moment the orphaning is observable.
      if (!frameOk && !hadPlaceholder && unions.recursivePending(widened)) {
        unions.poisonPendingPlaceholder(widened);
      }
    }
  }
  return null;
}

/** The narrowed-type-parameter recognizer behind mapType's early return:
 * a union/intersection over exactly ONE type parameter whose companions
 * are all `{}`-empty shapes or the null/undefined units. Returns the
 * bound type filtered to the arms the companions allow, null when the
 * pattern matches but cannot map (unbound parameter, nothing left), and
 * undefined when the type is not this pattern at all (the caller falls
 * through to the ordinary mapping). */
/** The SETTLE-OR-VALUE union around a promise arm: every other arm is one of
 * the promise's own PAYLOAD arms, and together they are exactly that payload.
 * `Promise<T> | T` is the two-arm case; `Promise<T | null> | T | null` — what
 * a persistence hook takes — is the same contract with a union payload.
 *
 * `await` is the only consumer such a union has, and it needs no narrowing
 * test: the union's tag picks the branch, and the data branch re-tags its arm
 * into the payload (the Lowerer's settleOrValueAwait). Nothing else can tell
 * the arms apart, which is why the shape must match EXACTLY rather than merely
 * overlap. */
export function settleOrValueArms(
  promiseArm: IrType & { kind: "promise" },
  arms: readonly IrType[],
  unions: UnionRegistry,
): boolean {
  const payload = promiseArm.inner;
  const payloadArms =
    payload.kind === "union" ? (unions.get(payload.unionId)?.arms ?? []) : [payload];
  const others = arms.filter((c) => c !== promiseArm);
  return (
    payloadArms.length > 0 &&
    others.length === payloadArms.length &&
    others.every((c) => payloadArms.some((q) => typeEquals(q, c)))
  );
}

/** How deep the symbolic-candidate gate looks through type arguments. A
 * type parameter buried deeper than this reads as "not symbolic" — the
 * conservative direction: the gate declining costs today's diagnostic. */
const SYMBOLIC_GATE_DEPTH = 3;

/** Is this a type that could need the instantiation side table — i.e. a
 * type written in terms of a generic's own type parameters, which the
 * checker therefore keeps symbolic inside the body?
 *
 * Deliberately SYNTACTIC and cheap: alias and reference type ARGUMENTS
 * only, no property walks, no signature queries. Two reasons.
 *
 *  - It runs on every type mapped inside an instantiated body, and the
 *    memo exists because checker round trips are the compiler's dominant
 *    cost (see mapTypeMemo). A gate that queried properties would pay that
 *    cost back at every site.
 *  - Admitting a type here BUMPS memoSensitivity, which costs a cache
 *    entry. Narrow is cheap; wide is a global slowdown.
 *
 * Bare type PARAMETERS are excluded: mapTypeInner's own first branch owns
 * them and has already answered by the time this runs. */
function symbolicCandidate(type: ts.Type, checker: TypeMapperCtx["checker"], depth = 0): boolean {
  if (type.flags & ts.TypeFlags.TypeParameter) return depth > 0;
  if (depth > SYMBOLIC_GATE_DEPTH) return false;
  const aliasArgs = type.getAliasTypeArguments() ?? [];
  for (const a of aliasArgs) if (symbolicCandidate(a, checker, depth + 1)) return true;
  if (type.isTypeReference()) {
    for (const a of checker.getTypeArguments(type)) {
      if (symbolicCandidate(a, checker, depth + 1)) return true;
    }
  }
  return false;
}

/** The STRICT gate, for the collector that BUILDS the table
 * (lower-calls.ts). The cheap gate above is deliberately a SUPERSET of this
 * one — it runs on every type mapped inside an instantiated body, so it has
 * to stay syntactic, and a lookup it admits that the table never held
 * simply misses. Admission to the TABLE is the expensive, exact question,
 * asked once per instantiation.
 *
 * What it asks is the finding itself: does the checker hand mapType
 * literally NOTHING for this type? No properties, no index signature, no
 * call or construct signatures. That is true of `IndexArgsForSchema<S>` and
 * false of everything that already has machinery — `T[]` has the array
 * members, `Promise<T>` has then/catch/finally, `Partial<T>` over a
 * constrained parameter has the constraint's members. Those forms resolve
 * inside the body through resolveTypeParam and its siblings, and recording
 * them would be worse than useless: their resolutions would enter the
 * instance KEY and split instances that a call and a pinned value are
 * supposed to share (`const f: (xs: number[]) => number = len`), which is
 * exactly what a looser gate was measured doing to corpus 2020. */
export function isSymbolicCandidateType(type: ts.Type, checker: TypeMapperCtx["checker"]): boolean {
  if (!symbolicCandidate(type, checker)) return false;
  return (
    checker.getPropertiesOfType(type).length === 0 &&
    checker.getIndexInfosOfType(type).length === 0 &&
    checker.getCallSignatures(type).length === 0 &&
    checker.getConstructSignatures(type).length === 0
  );
}

/** A type the checker keeps SYMBOLIC inside a generic body, answered with
 * the RESOLVED type the instantiation's call site already computed.
 *
 * `IndexArgsForSchema<S>` — a key-remapped mapped type over
 * `S['indexParts'][number]` — is the shape this exists for. Asked directly,
 * the checker hands it nothing: no properties, no index signature, no
 * constraint, an apparent type equal to itself. There is no layout to read
 * and inventing one would be the plausible-shape-wrong-field failure, so
 * refusing is correct. But the SAME type resolves perfectly three frames up,
 * at the call site that created the instantiation — `IndexArgsForSchema<{
 * concrete }>` with its properties present — and that answer is what this
 * carries down.
 *
 * Two things keep a resolved layout from reaching the wrong instantiation:
 *
 *  - the table lives on the GenericInstance and is installed only while
 *    that instance's body lowers, exactly the discipline tsBindings uses;
 *  - every resolution it holds is folded into the instance KEY
 *    (symbolicResolutionKey), so two call sites that resolve the same
 *    symbolic type differently can never share one instance — which is the
 *    only way one could answer for the other.
 *
 * The memo bump comes BEFORE the refusal, not inside the hit: consulting an
 * instantiation is context-dependent whether or not the table has an entry,
 * and caching the "no entry yet" answer as if it were context-free is the
 * leak memoSensitivity was introduced for (corpus 907's `Partial<T>`). */
function mapResolvedSymbolic(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { resolveSymbolic, checker } = ctx;
  if (!resolveSymbolic) return null;
  if (!symbolicCandidate(type, checker)) return null;
  memoSensitivity++;
  const resolved = resolveSymbolic(type);
  if (!resolved || resolved === type) return null;
  return mapType(resolved, ctx);
}

/** `Declared & Refinement` where a data-only class or interface of a declaration file names every property the other parts name: the parts only
 * narrow field types (protobufjs 7.5's `decode(): X & X.$Shape` and the `X.$Properties & X.$Shape` a field of it reads as, whose `$Shape` restates
 * the fields with `$Shape` types and oneof variants), so the value is the declared shape. An interface is taken only beside type literals. */
function mapDeclaredRefinement(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker } = ctx;
  if (ctx.dynamic || !type.isIntersectionType()) return null;
  const parts = ts.constituentTypes(type);
  if (!parts.every((p) => (p.flags & ts.TypeFlags.Object) !== 0 && checker.getCallSignatures(p).length === 0 && checker.getConstructSignatures(p).length === 0)) {
    return null;
  }
  const names = parts.map((p) => checker.getPropertiesOfType(p).map((q) => q.name));
  for (const [i, base] of parts.entries()) {
    const sym = base.getSymbol();
    if (!sym || !(sym.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) continue;
    if (!(sym.flags & ts.SymbolFlags.Class) && !parts.every((p) => p === base || ((p.getSymbol()?.flags ?? 0) & ts.SymbolFlags.TypeLiteral) !== 0)) continue;
    const decls = checker.declarationsOf(sym);
    if (decls.length === 0 || !decls.every((d) => d.getSourceFile().isDeclarationFile) || !isDataOnlyObjectType(base, checker)) continue;
    const own = new Set(names[i]);
    if (!names.every((list) => list.every((name) => own.has(name)))) continue;
    const mapped = mapType(base, ctx);
    if (mapped?.kind === "record") return mapped;
  }
  return null;
}

function mapNarrowedTypeParam(type: ts.Type, ctx: TypeMapperCtx): IrType | null | undefined {
  const { checker, unions, resolveTypeParam } = ctx;
  if (!resolveTypeParam) return undefined;
  const isEmptyShape = (t: ts.Type): boolean =>
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getCallSignatures(t).length === 0 &&
    checker.getConstructSignatures(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0;
  let tp: ts.Type | null = null;
  let allowNonUnit = false;
  let allowUndefined = false;
  let allowNull = false;
  const visitCompanion = (c: ts.Type): boolean => {
    if (isEmptyShape(c)) return (allowNonUnit = true);
    if (c.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return (allowUndefined = true);
    if (c.flags & ts.TypeFlags.Null) return (allowNull = true);
    // A companion UNION (`T & ({} | null)`): each part is an allowance.
    if (c.isUnionType()) return ts.constituentTypes(c).every(visitCompanion);
    return false;
  };
  const visitPart = (part: ts.Type): boolean => {
    if (!part.isIntersectionType()) return false;
    for (const p of ts.constituentTypes(part)) {
      if (p.flags & ts.TypeFlags.TypeParameter) {
        if (tp && tp !== p) return false; // two different parameters: not this pattern
        tp = p;
        continue;
      }
      if (!visitCompanion(p)) return false;
    }
    return true;
  };
  const parts: readonly ts.Type[] = type.isUnionType() ? ts.constituentTypes(type) : [type];
  if (!parts.every(visitPart) || !tp) return undefined;
  const bound = resolveTypeParam(tp);
  if (!bound) return null;
  if (bound.kind !== "union") return allowNonUnit ? bound : null;
  const def = unions.get(bound.unionId);
  if (!def) return null;
  const arms = def.arms.filter((a) =>
    a.kind === "undefinedT" ? allowUndefined : a.kind === "nullT" ? allowNull : allowNonUnit,
  );
  if (arms.length === 0) return null;
  if (arms.length === 1) return isUnitType(arms[0]!) ? null : arms[0]!;
  // Filtering preserves the canonical (typeKey-sorted) arm order.
  return { kind: "union", unionId: unions.intern(arms) };
}

/** A FILTERING conditional alias over a bound type parameter, resolved
 * through the instantiation's BOUND checker type — zapo's
 * `NonPromise<T> = T extends PromiseLike<unknown> ? never : T`.
 *
 * Like `Awaited<T>` and `T[K]`, the checker keeps a conditional symbolic
 * while its check type is open, so nothing downstream maps it and the whole
 * signature it sits in fails. That is a second, independent reason a generic
 * member leaves a record shape: `runInTransaction<T>(run: () =>
 * NonPromise<T>): Promise<NonPromise<T>>` has no closure slot even when T
 * DOES carry a constraint, because the payload is a conditional.
 *
 * Deliberately narrow — the FILTER idiom only. Each branch must be either
 * `never` (the arm is dropped) or the check parameter itself (the arm passes
 * through unchanged), which is the whole of what a "reject these, keep the
 * rest" alias spells. A branch that computes anything else has a result this
 * cannot name, and answers null so the existing refusal stands.
 *
 * Distributes over the bound union arm by arm, which is what a conditional
 * with a bare type-parameter check type does in the checker. */
function mapBoundFilteringConditional(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker, resolveTypeParamTs } = ctx;
  if (!type.isConditionalType()) return null;
  const check = type.getCheckType();
  if ((check.flags & ts.TypeFlags.TypeParameter) === 0) return null;
  // The binding arrives either as ONE checker type (a written constraint)
  // or as the ARM LIST of a learned instantiation union — 7 has no union
  // constructor, so the second form cannot be collapsed into the first.
  const bound = resolveTypeParamTs?.(check) ?? null;
  const learned = bound === null ? ctx.resolveTypeParamTsArms?.(check) ?? null : null;
  if (bound === null && learned === null) return null;
  // The check parameter, recognised by SYMBOL as well as by identity: the
  // client dedupes types by server handle, but a branch reached through a
  // different alias expansion need not be the same object.
  const isCheckParam = (b: ts.Type): boolean =>
    b === check ||
    ((b.flags & ts.TypeFlags.TypeParameter) !== 0 &&
      b.getSymbol() !== undefined &&
      b.getSymbol() === check.getSymbol());
  const branchKind = (b: ts.Type): "drop" | "pass" | null =>
    (b.flags & ts.TypeFlags.Never) !== 0 ? "drop" : isCheckParam(b) ? "pass" : null;
  const onTrue = branchKind(type.getTrueType());
  const onFalse = branchKind(type.getFalseType());
  if (onTrue === null || onFalse === null) return null;
  const extendsT = type.getExtendsType();
  const arms = bound === null ? learned! : bound.isUnionType() ? ts.constituentTypes(bound) : [bound];
  // The filter must keep EVERY arm. A dropped arm would need this to
  // rebuild the union arm by arm, and a per-arm rebuild does not reproduce
  // the normalization mapType applies to a union as a whole (an
  // `undefined` arm mapped alone is a unit, not a union member — it ICEd
  // the validator with "arm is void"). A filter that actually rejects
  // something answers null, and the existing refusal stands.
  if (arms.some((arm) => (checker.isTypeAssignableTo(arm, extendsT) ? onTrue : onFalse) === "drop")) {
    return null;
  }
  // Nothing filtered: the conditional IS its check type at this binding.
  // For a written constraint that means mapping the BOUND type whole — the
  // same request the declared-constraint path makes, so the two spellings
  // cannot disagree. For a LEARNED binding the union was already interned
  // by constraintErasedCtx, and asking resolveTypeParam for it reuses that
  // one answer instead of re-deriving it arm by arm (which loses the
  // normalization a whole-union mapping applies).
  return bound === null ? ctx.resolveTypeParam?.(check) ?? null : mapType(bound, ctx);
}

/** `T[K]` inside a generic body, resolved through the instantiation's BOUND
 * checker types (the checker keeps indexed accesses over type parameters
 * symbolic). Object and index sides each resolve through resolveTypeParamTs
 * when they are type parameters; when the index lands on ONE literal key
 * (`K extends keyof T` bound to `"a"` — inference preserves the literal
 * there), the named property's type maps like a concrete member read. A
 * non-literal index (K bound to `string` or a key union) answers null: the
 * access has no one property type, and the per-site keyed-read machinery
 * (or its fences) owns the story. */
function mapBoundIndexedAccess(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker, resolveTypeParamTs } = ctx;
  if (!resolveTypeParamTs || !type.isIndexedAccessType()) return null;
  const resolveSide = (t: ts.Type): ts.Type | null =>
    t.flags & ts.TypeFlags.TypeParameter ? resolveTypeParamTs(t) : t;
  const objT = resolveSide(type.getObjectType());
  const idxT = resolveSide(type.getIndexType());
  if (!objT || !idxT) return null;
  const key = idxT.isStringLiteralType()
    ? idxT.value
    : idxT.isNumberLiteralType()
      ? String(idxT.value)
      : null;
  if (key === null) {
    // A CONSTRAINT-ERASED value slot indexes by the whole key union
    // (`M[K]` with K bound to `keyof M`): the parameter's honest type is
    // the UNION of the named property types — what a caller may pass. A
    // monomorphized BODY keeps the stricter one-key rule above, where a
    // single read must name a single field.
    if (ctx.indexUnionOk !== true || !idxT.isUnionType()) return null;
    const arms: IrType[] = [];
    for (const k of ts.constituentTypes(idxT)) {
      const kn = k.isStringLiteralType() ? k.value : k.isNumberLiteralType() ? String(k.value) : null;
      if (kn === null) return null;
      const kprop = checker.getPropertyOfType(objT, kn);
      if (!kprop) return null;
      const armT = mapType(checker.getTypeOfSymbol(kprop), ctx);
      if (!armT || armT.kind === "void") return null;
      arms.push(armT);
    }
    // intern() takes a CANONICAL arm list — deduplicated and typeKey-sorted.
    // Distinct keys routinely carry the same payload type (an emitter whose
    // events share a shape), and passing the repeats through would mint a
    // union with identical arms, which the validator rejects as an ICE.
    const byKey = new Map<string, IrType>();
    for (const a of arms) byKey.set(typeKey(a), a);
    const canonical = [...byKey.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, a]) => a);
    if (canonical.length === 0) return null;
    return canonical.length === 1 ? canonical[0]! : { kind: "union", unionId: ctx.unions.intern(canonical) };
  }
  const prop = checker.getPropertyOfType(objT, key);
  if (!prop) return null;
  return mapType(checker.getTypeOfSymbol(prop), ctx);
}

/** `Partial<T>` / `Readonly<T>` where T is a STILL-GENERIC type parameter —
 * the one mapped-type spelling a monomorphized body can contain that the
 * checker cannot resolve for us (`keyof T` is unknown inside the body, so
 * getPropertiesOfType returns nothing). The lowerer's binding can: Readonly
 * maps exactly like T (writes are tsc errors, trusted), and Partial arms
 * every field of T's record with undefined — precisely what the longhand
 * optional spelling produces, so the result interns to the same shape as
 * the concrete `Partial<Config>` at the call boundary. Other utility
 * aliases (Pick, Omit, Record, Required) need literal KEYS or the
 * optional/required distinction, which IR types deliberately do not carry
 * (`{a?: string}` and `{a: string | undefined}` are ONE shape) — those stay
 * unmapped inside generic bodies; their concrete uses resolve structurally
 * through mapRecordType. */
/** `Awaited<T>` where T is a STILL-GENERIC type parameter, resolved against
 * the lowerer's binding: promise kinds unwrap recursively (the alias's own
 * recursion), everything else is already its awaited self — including
 * jsval (the engine's await handles thenables natively). Null off the
 * shape (not the lib's Awaited over a bound parameter). */
/** True for a TypeNode spelling the `const` assertion (`e as const`). */
export function isConstAssertionTypeNode(t: ts.TypeNode): boolean {
  return (
    t.kind === ts.SyntaxKind.TypeReference &&
    ts.isIdentifier((t as ts.TypeReferenceNode).typeName) &&
    ((t as ts.TypeReferenceNode).typeName as ts.Identifier).text === "const"
  );
}

/** True when `n` sits inside a const assertion with only literal
 * structure between (object/array literals, property assignments,
 * parens) — the positions `as const` makes deeply readonly. */
export function underConstAssertion(n: ts.Node): boolean {
  for (let cur: ts.Node = n; cur !== undefined && !ts.isSourceFile(cur); cur = cur.parent) {
    if (ts.isAsExpression(cur)) return isConstAssertionTypeNode(cur.type);
    if (
      !ts.isPropertyAssignment(cur) &&
      !ts.isObjectLiteralExpression(cur) &&
      !ts.isArrayLiteralExpression(cur) &&
      !ts.isParenthesizedExpression(cur)
    ) {
      return false;
    }
  }
  return false;
}

/** The `aliases: []`-under-`as const` shape (see the member walk's tsgo
 * panic repair): a property symbol declared by a property assignment whose
 * initializer is an EMPTY array literal inside a const assertion — its
 * type is provably `readonly []`, whatever the panicked query answered. */
function constAssertedEmptyArrayProp(p: ts.Symbol, ctx: TypeMapperCtx): boolean {
  const d = ctx.checker.valueDeclarationOf(p);
  if (d === undefined || !ts.isPropertyAssignment(d)) return false;
  const init = d.initializer;
  // `a: [] as const` pins the field type by itself, wherever the literal sits.
  if (ts.isAsExpression(init) && isConstAssertionTypeNode(init.type)) {
    return ts.isArrayLiteralExpression(init.expression) && init.expression.elements.length === 0;
  }
  if (!ts.isArrayLiteralExpression(init) || init.elements.length > 0) return false;
  return underConstAssertion(d);
}

function mapGenericAwaitedAlias(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { resolveTypeParam } = ctx;
  if (!resolveTypeParam) return null;
  const alias = type.getAliasSymbol();
  if (!alias || alias.name !== "Awaited") return null;
  const aliasArgs = type.getAliasTypeArguments();
  const arg = aliasArgs[0];
  if (aliasArgs.length !== 1 || !arg) return null;
  if (!(arg.flags & ts.TypeFlags.TypeParameter)) return null;
  // Provenance: the STANDARD LIBRARY's alias, not a user's shadowing one.
  const isLibAlias = ctx.checker.declarationsOf(alias).some(
    (d) => ts.isTypeAliasDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
  );
  if (!isLibAlias) return null;
  const bound = resolveTypeParam(arg);
  if (!bound) return null;
  let r = bound;
  while (r.kind === "promise") r = r.inner;
  return r;
}

/** `T[K]` where T is a STILL-GENERIC type parameter, resolved against the
 * lowerer's binding — the checker keeps the access symbolic inside a
 * generic body (the mockable-clock module shape: a JSDoc-generic factory
 * whose declared return carries `implementation: T[K]` members). The
 * binding decides which field types the access can name: a string-LITERAL
 * index picks its one declared field (the index signature's value type for
 * an undeclared name); an all-keys index — `keyof T` over the same
 * parameter, or an index parameter whose own binding widened to plain
 * string — covers every declared field. The mapping answers only when
 * every covered field agrees on ONE IR type (the call boundary resolved
 * the same access against the concrete T, so the shapes intern equal);
 * disagreeing fields would need a union whose arms this relation cannot
 * vouch for — those stay unmapped, keeping their fences. */
/** `this["k"]` over the polymorphic `this` of a class declaration, where k
 * names a member of that class. Every subclass override is a subtype of the
 * declared member (TypeScript's override rule), so the declared member's type
 * bounds every value the read can name. Answered only when that member maps to
 * a primitive representation (string, number, boolean): every subtype of such
 * a member shares that representation, so no upcast is involved. Object-typed
 * members keep refusing. */
function mapThisIndexedAccess(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker } = ctx;
  if (!type.isIndexedAccessType()) return null;
  const obj = type.getObjectType();
  if (!(obj.flags & ts.TypeFlags.TypeParameter)) return null;
  const idx = type.getIndexType();
  if (!idx.isStringLiteralType()) return null;
  const sym = obj.getSymbol();
  if (!sym) return null;
  // The this-type's symbol IS the class symbol; a named type parameter's
  // symbol declares a TypeParameter node, which this rule must not claim.
  const decls = checker.declarationsOf(sym);
  if (decls.length === 0 || !decls.every((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d))) return null;
  const prop = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(sym), idx.value);
  if (!prop) return null;
  const memberT = mapType(checker.getTypeOfSymbol(prop), ctx);
  if (memberT === null) return null;
  return memberT.kind === "string" || memberT.kind === "f64" || memberT.kind === "bool" ? memberT : null;
}

function mapGenericIndexedAccess(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { resolveTypeParam, shapes } = ctx;
  if (!resolveTypeParam || !type.isIndexedAccessType()) return null;
  const obj = type.getObjectType();
  if (!(obj.flags & ts.TypeFlags.TypeParameter)) return null;
  const bound = resolveTypeParam(obj);
  if (!bound || bound.kind !== "record") return null;
  const shape = shapes.get(bound.shapeId);
  if (!shape || shape.tuple) return null;
  const idx = type.getIndexType();
  let covered: IrType[] | null = null;
  if (idx.isStringLiteralType()) {
    const f = shape.fields.find((x) => x.name === idx.value);
    covered = f ? [f.type] : shape.indexValue ? [shape.indexValue] : null;
  } else {
    const allKeys =
      (idx.flags & ts.TypeFlags.TypeParameter && resolveTypeParam(idx)?.kind === "string") ||
      (idx.isIndexType() && idx.getTarget() === obj);
    if (allKeys) {
      covered = shape.fields.map((f) => f.type);
      if (shape.indexValue) covered.push(shape.indexValue);
    }
  }
  if (!covered || covered.length === 0) return null;
  const first = covered[0]!;
  return covered.every((t) => typeEquals(t, first)) ? first : null;
}

function mapGenericUtilityAlias(widened: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { resolveTypeParam, shapes, unions } = ctx;
  if (!resolveTypeParam) return null;
  const alias = widened.getAliasSymbol();
  if (!alias || (alias.name !== "Partial" && alias.name !== "Readonly")) return null;
  const aliasArgs = widened.getAliasTypeArguments();
  const arg = aliasArgs[0];
  if (aliasArgs.length !== 1 || !arg) return null;
  if (!(arg.flags & ts.TypeFlags.TypeParameter)) return null;
  // Provenance: the STANDARD LIBRARY's alias, not a user's shadowing one.
  const isLibAlias = ctx.checker.declarationsOf(alias).some(
    (d) => ts.isTypeAliasDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
  );
  if (!isLibAlias) return null;
  // This answer depends on the CURRENT instantiation, so it must move the
  // sensitivity counters exactly like mapTypeInner's own type-parameter
  // branch and every sibling hook (Awaited<T>, T[K], Parameters<M[K]>) —
  // which bump at their call sites. This one did not, and `Partial<T>` is
  // a whole ts.Type of its own: the memo is keyed by type identity, so the
  // FIRST instantiation's shape was handed to every later one. `stash<A>`
  // then `stash<B>` compiled B's body against A's fields and the second
  // call silently answered `{}` (corpus 907, and SCRIPTC_MEMO_AUDIT prints
  // `MEMOBAD Partial<T> cached=record:r0 fresh=record:r2` on it).
  //
  // Consulting the bindings is context-dependent whether or not a binding
  // exists — an absent one is the collection-order leak memoSensitivity
  // documents — so that counter moves first, before the refusals. A bound
  // answer is additionally a context RESOLUTION, which is what keeps a
  // recursive frame from interning this shape by checker-type identity.
  memoSensitivity++;
  const bound = resolveTypeParam(arg);
  if (!bound || bound.kind !== "record") return null;
  contextResolutions++;
  if (alias.name === "Readonly") return bound;
  const shape = shapes.get(bound.shapeId);
  if (!shape) return null;
  // Partial over an index-signature shape would need `V | undefined`
  // overflow arming; no generic body needs it yet — stay unmapped.
  if (shape.indexValue) return null;
  const fields: { name: string; type: IrType }[] = [];
  for (const f of shape.fields) {
    const armed = withUndefinedArm(f.type, unions);
    if (!armed) return null;
    fields.push({ name: f.name, type: armed });
  }
  // Fields inherit the source shape's canonical (name-sorted) order — and
  // its declaration order (mapped types preserve property order in TS).
  return { kind: "record", shapeId: shapes.intern(fields, false, undefined, shape.declaredOrder) };
}

/** The UNIT-ONLY slot type: the interned `null | undefined` union, the one
 * representation the IR already has for values that are nothing but units.
 * Bindings and fields whose CHECKER type is a bare unit (`null`,
 * `undefined`, `void` in value position, or unions of only those) ride it:
 * the runtime value is always one of the two interned unit instances, the
 * tag is the narrowing test (`x === null`, `typeof x === "undefined"`),
 * and JSON keeps Node's split (null serializes, undefined omits). The type
 * admits an arm the checker may not spell (a `null`-typed slot gets an
 * undefined arm too) — the representation is coarser than the TS type,
 * exactly like literal widening, and tsc has already rejected every write
 * that could inhabit the extra arm. */
export function unitOnlyUnion(unions: UnionRegistry): IrType {
  const arms = [NULL_T, UNDEFINED_T];
  arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
  return { kind: "union", unionId: unions.intern(arms) };
}

/** The IteratorResult record of a generator's value channels: `{ done:
 * boolean, value: V }` where V is dyn (an any/unknown channel) or the
 * canonical union of the yield arms, the return arms (when the return
 * channel carries a value), and `undefined` (an exhausted `.next()`
 * answers undefined). ONE shape per channel pair — `g.next()`'s lowering,
 * `.return()`, `.throw()`, the for-of desugar, and mapType's
 * IteratorResult alias mapping all intern through here, so reads agree.
 * Null when the combined union would be illegal (a func/set arm beside
 * data arms, a map/regex arm — kinds with no narrowing test): such
 * generators stay unmapped. */
export function genResultRecord(
  yieldT: IrType,
  retT: IrType,
  shapes: ShapeRegistry,
  unions: UnionRegistry,
): (IrType & { kind: "record" }) | null {
  let valueT: IrType;
  if (yieldT.kind === "dyn" || retT.kind === "dyn") {
    valueT = DYN;
  } else {
    const byKey = new Map<string, IrType>();
    const add = (t: IrType): boolean => {
      if (t.kind === "void") return true; // no value on this channel
      if (t.kind === "union") {
        for (const a of unions.get(t.unionId)?.arms ?? []) byKey.set(typeKey(a), a);
        return true;
      }
      if (t.kind === "map" || t.kind === "regex" || t.kind === "jsval" || t.kind === "generator") {
        return false; // no legal union arm exists for these kinds
      }
      byKey.set(typeKey(t), t);
      return true;
    };
    if (!add(yieldT) || !add(retT)) return null;
    byKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
    const arms = [...byKey.values()];
    // func/set arms are legal only beside unit arms (no narrowing test
    // against data siblings — the union rule).
    if (
      arms.some(
        (a) => (a.kind === "func" || a.kind === "set") && !arms.every((b) => b === a || isUnitType(b)),
      )
    ) {
      return null;
    }
    if (arms.every(isUnitType) && arms.length < 2) {
      // The degenerate no-value generator (never yields, void return):
      // the slot still needs a readable undefined — the unit-only union.
      valueT = unitOnlyUnion(unions);
    } else {
      arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
      valueT = { kind: "union", unionId: unions.intern(arms) };
    }
  }
  return {
    kind: "record",
    // Node builds the result as `{ value, done }`: the own-key order every key-order surface (inspect, Object.keys,
    // JSON) shows. Canonical field order is `done` first; declaredOrder is the metadata that carries the real one.
    shapeId: shapes.intern([
      { name: "done", type: BOOL },
      { name: "value", type: valueT },
    ], false, undefined, ["value", "done"], undefined, undefined, true),
  };
}

/** True when a checker type is inhabited ONLY by the unit values —
 * undefined (or `void`, whose runtime inhabitant is undefined) and null,
 * or a union of just those. The positions that today fence VOID (record
 * fields, tuple/array elements, variable slots) substitute unitOnlyUnion
 * for these; RETURN positions keep the VOID mapping (a void return is not
 * a value). */
/** Element type names of the arrays a library declaration file spells as a
 * TUPLE position (`[T, FieldPacket[]]`): the arrays its implementation may
 * answer undefined for. Filled once per program load (program.ts). */
export const undefArrayElemNames = new Set<string>();

/** True when `t` is an array of the library-declared element a tuple position answers undefined for
 * (undefArrayElemNames). */
export function isUndefWidenedArray(t: ts.Type, ctx: TypeMapperCtx, checker: ts.TypeChecker): boolean {
  return undefArrayElemNames.size > 0 && packageDeclaredArray(t, checker, ctx) && undefArrayElemNames.has(arrayElemName(t, checker));
}

/** A slot typed by a library-declared array that Node's implementation may
 * leave undefined (undefArrayElemNames) takes the undefined arm. */
export function undefSlotWiden(ir: IrType, t: ts.Type, ctx: TypeMapperCtx, checker: ts.TypeChecker): IrType {
  if (ir.kind !== "array" || undefArrayElemNames.size === 0) return ir;
  if (!packageDeclaredArray(t, checker, ctx) || !undefArrayElemNames.has(arrayElemName(t, checker))) return ir;
  return withUndefinedArm(ir, ctx.unions) ?? ir;
}

function arrayElemName(t: ts.Type, checker: ts.TypeChecker): string {
  const elem = checker.getTypeArguments(t as ts.TypeReference)[0];
  const sym = elem?.getAliasSymbol() ?? elem?.getSymbol();
  return sym?.name ?? "";
}

/** Scan the program's library declaration files for tuple types whose
 * element is `Name[]`, recording the names. */
export function scanUndefArrayElems(program: ts.Program): void {
  undefArrayElemNames.clear();
  const visit = (n: ts.Node): void => {
    if (ts.isTupleTypeNode(n)) {
      for (const e of n.elements) {
        const t = ts.isNamedTupleMember(e) ? e.type : e;
        if (ts.isArrayTypeNode(t) && ts.isTypeReferenceNode(t.elementType) && ts.isIdentifier(t.elementType.typeName)) {
          undefArrayElemNames.add(t.elementType.typeName.text);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  for (const sf of program.getSourceFiles()) {
    if (!sf.isDeclarationFile || sf.fileName.includes("/@types/node/") || /\/typescript\/lib\//.test(sf.fileName)) continue;
    visit(sf);
  }
}

/** An array type whose element is declared by a library's own declaration
 * file (not the compiler lib, not @types/node). */
function packageDeclaredArray(t: ts.Type, checker: ts.TypeChecker, ctx: TypeMapperCtx): boolean {
  if (!checker.isArrayType(t)) return false;
  const elem = checker.getTypeArguments(t as ts.TypeReference)[0];
  const sym = elem?.getAliasSymbol() ?? elem?.getSymbol();
  const decls = sym ? checker.declarationsOf(sym) : [];
  if (decls.length === 0) return false;
  return decls.every((d) => {
    const f = d.getSourceFile();
    return f.isDeclarationFile && !ctx.isStdlibFile(f) && !f.fileName.includes("/@types/node/");
  });
}

export function isUnitOnlyTsType(t: ts.Type): boolean {
  const UNIT = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null;
  const parts: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
  return parts.every((p) => (p.flags & UNIT) !== 0);
}

/** The question isUnitOnlyTsType is standing in for, asked of the spelling
 * the CHECKER hands out INSIDE a generic body. `Awaited<T>` and a bare `T`
 * carry no Void FLAG however the instantiation binds them -- the checker
 * keeps both symbolic while T is open -- so the flag test reads false for a
 * parameter bound at `void`, and a value position fences on a slot whose
 * only inhabitant is `undefined`. This asks the live BINDING instead, which
 * is the same answer mapType already computed for the slot: reaching here
 * at all means the IR mapping resolved to void, and it resolved through
 * this very resolver.
 *
 * Tried only where the flag test said no, so it can turn a refusal into the
 * unit-only substitution and can never change one. Inert outside a generic
 * instantiation (no resolver, nothing to resolve) and inert for every
 * concrete spelling: the two arms self-gate on a TypeParameter and on
 * mapGenericAwaitedAlias's own shape test (the STANDARD LIBRARY's
 * single-argument `Awaited` over a bound parameter). */
export function isUnitOnlyBoundTsType(t: ts.Type, ctx: TypeMapperCtx): boolean {
  if (!ctx.resolveTypeParam) return false;
  if ((t.flags & ts.TypeFlags.TypeParameter) !== 0) {
    return ctx.resolveTypeParam(t)?.kind === "void";
  }
  return mapGenericAwaitedAlias(t, ctx)?.kind === "void";
}

/** IR-level `t | undefined`, canonicalized and fenced exactly like the
 * ts-union branch of mapType (typeKey-sorted arms, deduplicated; map/
 * regex/dyn/void arms unrepresentable; a func arm IS representable — the
 * result is exactly the nullable-callback shape mapType's union branch
 * admits, `(() => void) | undefined`) so the interned union is IDENTICAL
 * to what mapping the checker's own `T | undefined` produces. */
export function withUndefinedArm(t: IrType, unions: UnionRegistry): IrType | null {
  return withUnitArm(t, UNDEFINED_T, unions);
}

/** The same canonicalizer for EITHER unit arm. `withUndefinedArm` is this
 * with `undefined`; `?? null` needs it with `null` (the honest type of
 * `attrs.k ?? null` is `string | null`, because JS guarantees `null` IS the
 * value when an absent key makes the left nullish — see
 * `lowerNullishCoalesce`'s dyn rung). Returns `t` unchanged when the arm is
 * already there, so a caller can tell "already admits it" from "widened"
 * by identity on the union id. */
export function withUnitArm(t: IrType, unit: IrType, unions: UnionRegistry): IrType | null {
  if (!isUnitType(unit)) return null;
  if (t.kind === "union") {
    const def = unions.get(t.unionId);
    if (!def) return null;
    if (def.arms.some((a) => a.kind === unit.kind)) return t;
    const arms = [...def.arms, unit];
    arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    return { kind: "union", unionId: unions.intern(arms) };
  }
  if (
    t.kind === "void" || t.kind === "map" || t.kind === "dyn" ||
    // A bare unit field type cannot occur (units live only inside unions),
    // but guard against constructing a single-arm union from one.
    isUnitType(t)
  ) {
    return null;
  }
  const arms = [t, unit];
  arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
  return { kind: "union", unionId: unions.intern(arms) };
}

/** The chalk-shape recognizer behind mapType's hybrid branch: an
 * intersection with ONE call signature whose callable part maps to a func
 * and whose other parts are plain object refinements over data properties
 * (no construct signatures, no class identity, no index signatures). The
 * result interns a record of the data properties plus the reserved
 * `%call` slot holding the callable. `declaredOrder` lists only the DATA
 * properties — Object.keys over the hybrid answers the enumerable
 * assigned keys, which is also Node's answer for Object.assign(fn, obj)
 * (a function's own length/name are non-enumerable). Null whenever the
 * shape doesn't fit — the caller falls through to the plain-func mapping. */
function mapHybridCallableIntersection(widened: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker, shapes } = ctx;
  if (!widened.isIntersectionType()) return null;
  if (checker.getCallSignatures(widened).length !== 1) return null;
  let funcPart: ts.Type | null = null;
  for (const part of ts.constituentTypes(widened)) {
    if (checker.getCallSignatures(part).length > 0) {
      if (funcPart) return null; // exactly one callable part
      funcPart = part;
      continue;
    }
    const partSym = part.getSymbol();
    if (
      (part.flags & ts.TypeFlags.Object) === 0 ||
      checker.getConstructSignatures(part).length > 0 ||
      (partSym !== undefined && (partSym.flags & ts.SymbolFlags.Class) !== 0) ||
      checker.getIndexInfosOfType(part).length > 0
    ) {
      return null;
    }
  }
  if (!funcPart) return null;
  const fn = mapType(funcPart, ctx);
  if (!fn || fn.kind !== "func") return null;
  const fields: { name: string; type: IrType }[] = [{ name: "%call", type: fn }];
  const declaredOrder: string[] = [];
  for (const p of checker.getPropertiesOfType(widened)) {
    if (p.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) return null;
    const pt = mapType(checker.getTypeOfSymbol(p), ctx);
    // No jsval absorb here: an island-entangled hybrid is not this shape.
    if (!pt || pt.kind === "void" || pt.kind === "jsval") return null;
    fields.push({ name: p.name, type: pt });
    declaredOrder.push(p.name);
  }
  if (fields.length === 1) return null; // no properties — it is just F
  fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { kind: "record", shapeId: shapes.intern(fields, false, undefined, declaredOrder) };
}

/** True when a checker type is an error object of the runtime's Error
 * hierarchy (`Error`, `TypeError`, ...) or a class whose declared bases reach
 * one (`class E extends Error`), mapped as an object. DOMException keeps its
 * own read surface and is excluded. */
function isErrorRootedType(t: ts.Type, ctx: TypeMapperCtx, depth: number): boolean {
  if (depth > 32) return false;
  const direct = mapType(t, ctx);
  if (direct?.kind === "object" && direct.className !== "%DOMException" && RUNTIME_ERROR_CLASSES.has(direct.className)) {
    return true;
  }
  if (direct?.kind !== "object") return false;
  const sym = t.getSymbol();
  if (sym === undefined || (sym.flags & ts.SymbolFlags.Class) === 0) return false;
  for (const d of ctx.checker.declarationsOf(sym)) {
    if (!ts.isClassDeclaration(d) && !ts.isClassExpression(d)) continue;
    const ext = d.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
    const baseExpr = ext?.types[0]?.expression;
    if (baseExpr === undefined) continue;
    let baseSym = ctx.checker.getSymbolAtLocation(baseExpr);
    if (baseSym === undefined) continue;
    if ((baseSym.flags & ts.SymbolFlags.Alias) !== 0) baseSym = ctx.checker.getAliasedSymbol(baseSym);
    if (isErrorRootedType(ctx.checker.getDeclaredTypeOfSymbol(baseSym), ctx, depth + 1)) return true;
  }
  return false;
}

/** A plain object refinement: an object type with no call or construct
 * signature, no class identity and no index signature. */
function isPlainObjectRefinement(t: ts.Type, checker: ts.TypeChecker): boolean {
  if ((t.flags & ts.TypeFlags.Object) === 0) return false;
  const sym = t.getSymbol();
  return (
    (sym === undefined || (sym.flags & ts.SymbolFlags.Class) === 0) &&
    checker.getCallSignatures(t).length === 0 &&
    checker.getConstructSignatures(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

/** True for MAPPED-type results — `Partial<Config>`, `Record<"a", n>`,
 * whatever `Pick`/`Omit` reduce to. Their shape is computed by the checker,
 * not declared anywhere: the only declaration behind them is the utility
 * type's `{ [P in keyof T]: ... }` machinery in lib.es5.d.ts. */
function isMappedShape(t: ts.Type): boolean {
  return (
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0
  );
}

/** The record path's provenance fence. Declared shapes (object literals,
 * interfaces, type literals) must come from user code, never a .d.ts — the
 * empty ambient interfaces (Object, Function, Boolean, ...) exist only to
 * satisfy tsc and must not become zero-field records. Checker-COMPUTED
 * shapes (mapped-type results, intersections) have no user declaration to
 * point at: mapped types pass here and get per-MEMBER provenance in the
 * field walk instead; an intersection passes when every part is itself an
 * ordinary provenance-passing object type (class parts keep their nominal
 * identity and never flatten into a struct). */
function recordProvenanceOk(
  t: ts.Type,
  checker: ts.TypeChecker,
  ctx?: TypeMapperCtx,
): boolean {
  if (t.isIntersectionType()) {
    return ts.constituentTypes(t).every(
      (part) => {
        const partSym = part.getSymbol();
        // Class parts normally keep their nominal identity and never
        // flatten into a struct — EXCEPT a data-only class INSTANCE
        // declared in a .d.ts (a protobufjs message: encode/decode are
        // static, instances are all data), which flattens soundly in a
        // static build exactly like the data-only interface rule below
        // (`ADVSignedDeviceIdentity & $Shape` from a decode return type).
        // TWO shapes of that exception, and the second one is why this is
        // not a single call: isDataOnlyDeclFileClassInstance describes the
        // declaration-only module (no implementation compiled), which is
        // the only case that needed the extra data-only argument. When the
        // declaration file's implementation twin WAS compiled, the shape
        // has code behind it and recordProvenanceOk's own non-intersection
        // path admits it outright — so the class part of the intersection
        // must admit it too, or the same class is a record alone and no
        // record inside `X & X.$Shape`.
        const classPartOk =
          !(partSym && partSym.flags & ts.SymbolFlags.Class) ||
          isDataOnlyDeclFileClassInstance(part, checker, ctx) ||
          isDataOnlyDeclFileClassWithImpl(part, checker, ctx);
        return (part.flags & ts.TypeFlags.Object) !== 0 &&
          classPartOk &&
          checker.getCallSignatures(part).length === 0 &&
          checker.getConstructSignatures(part).length === 0 &&
          recordProvenanceOk(part, checker, ctx);
      },
    );
  }
  if (isMappedShape(t)) return true;
  const tSym = t.getSymbol();
  const decls = tSym ? checker.declarationsOf(tSym) : undefined;
  if (!decls || decls.length === 0) return false;
  // A declaration file is normally the wrong half of a module — types with no
  // body behind them — which is why a record declared there cannot be built.
  // When the implementation twin WAS compiled (declTwinOf put it into module
  // order), the shape does have code behind it and the record is buildable.
  const declFileNoImpl = decls.some((d) => {
    const sf = d.getSourceFile();
    return sf.isDeclarationFile && !(ctx?.declFileHasCompiledImpl?.(sf) ?? false);
  });
  if (!declFileNoImpl) return true;
  // A PURE-DATA interface declared in a .d.ts (a protobuf message shape —
  // `interface IADVSignedDeviceIdentity extends $Properties` whose members
  // are all Uint8Array/number/nested-data, no methods) IS buildable: the
  // program constructs the value from its OWN decoded bytes, and the ONE
  // way to obtain a value FROM the declaration-only module — a value read
  // or method call like `proto.X.decode(...)` — fences separately (its own
  // value-import gate). So mapping the STRUCTURAL shape is sound; only the
  // uncompiled module's VALUES are refused, exactly where they cross.
  // A method-bearing declaration (an engine object's surface — DOM, a Node
  // handle) keeps the fence: a call signature needs a body the .d.ts lacks.
  // STATIC builds only: under --dynamic that module import is a jsval
  // island handle rather than a fence, so a data-only shape must stay
  // JSVAL there (a program-built record and an island handle would
  // disagree on representation).
  if (ctx?.dynamic) return false;
  const isInterfaceLike = decls.every(
    (d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d) || ts.isTypeAliasDeclaration(d),
  );
  // The SAME dataWithOrdinaryMethods carve-out as mapTypeInner's own
  // npmSym gate — duplicated here because recordProvenanceOk is a
  // SEPARATE, independent re-check inside mapRecordTypeInner enforcing the
  // identical "pure data only" restriction. Patching only the first gate
  // (mapTypeInner) is NOT sufficient: a Field-shaped type still refuses
  // here, before ever reaching mapRecordTypeInner's per-member loop.
  // mapTypeInner's OWN gate is entered only when EVERY decl's source file
  // is a declaration file AND NOT the standard library (its ~2294 `!
  // ctx.isStdlibFile(sf)` conjunct) -- this re-check has no such enclosing
  // gate, so without repeating the exclusion here it silently admits
  // stdlib interfaces of the identical data+ordinary-method shape, like
  // lib.es5.d.ts's ConcatArray<T> (length + an index signature + ordinary
  // join()/slice()). Admitting ConcatArray makes mapRecordTypeInner
  // actually build it as a record instead of leaving it unmapped, and a
  // later stage then refuses the now-fully-resolved stdlib type with
  // SC2020 ("part of the standard library types but has no scriptc
  // lowering yet") on ordinary, previously-silent Array#concat(array)
  // calls -- see tests/corpus/1983-array-tuple-surfaces.ts and
  // tests/corpus/7411-a-served-package-value-fills-a-driver-shaped-record.ts.
  const isDataWithOrdinaryMethods =
    isInterfaceLike &&
    decls.every((d) => !(ctx?.isStdlibFile?.(d.getSourceFile()) ?? false)) &&
    checker.getPropertiesOfType(t).every((p) => {
      const pt = checker.getTypeOfSymbol(p);
      const cs = checker.getCallSignatures(pt);
      if (cs.length === 0) return checker.getConstructSignatures(pt).length === 0;
      return cs.length >= 1 && checker.getConstructSignatures(pt).length === 0;
    });
  const admitted =
    (isInterfaceLike && isDataOnlyObjectType(t, checker)) ||
    isDataWithOrdinaryMethods ||
    isDataOnlyDeclFileClassInstance(t, checker, ctx) ||
    isBodylessDeclClassInstance(t, checker, ctx);
  // Admission is the GATE a declaration-only record must pass before the
  // member loop ever sees its members, so a refusal here printed nothing and
  // hid the member that caused it (ioredis's ChainableCommander: SC2011 with
  // no MAPFAIL line). Name the member whose shape the gate rejects.
  if (!admitted) {
    mapTrace(`RECORDPROV ${checker.typeToString(t).slice(0, 60)} -> declaration-file admission refused`);
  }
  return admitted;
}

/** An INSTANCE of a `declare class` from a non-stdlib .d.ts whose
 * implementation this build did not compile, when every member is a slot a
 * record can carry (a data property, or one ordinary non-generic single-
 * signature method) or one the member loop DECLINES by name (a generic
 * method, a pure overload set — the same predicates that already exclude
 * those from an interface's shape).
 *
 * mysql2's `Connection` is the case: `AuthPlugin`'s parameter names it, so
 * `PoolOptions.authPlugins` failed on a class that is only ever a TYPE here.
 * Nothing in a static build can produce a value of this class — `new C()` of
 * a non-program class and every value read from the uncompiled module fence
 * at their own gates — so the values of the type are exactly the records a
 * program writes, which is the argument isDataOnlyDeclFileClassInstance and
 * the data-with-ordinary-methods rule already make for protobuf messages and
 * for Field, one declaration kind over (and one step further: methods).
 * What stays refused: a class with a call/construct signature on the
 * instance, a class whose own declarations include a compiled twin or the
 * standard library, anything under --dynamic (there the same type is an
 * island handle and a record would disagree with it), and a class with a
 * member whose type has a construct signature. */
function isBodylessDeclClassInstance(
  t: ts.Type,
  checker: ts.TypeChecker,
  ctx?: TypeMapperCtx,
): boolean {
  if (ctx?.dynamic) return false;
  const sym = t.getSymbol();
  if (!sym) return false;
  const isClass = (sym.flags & ts.SymbolFlags.Class) !== 0;
  // An INTERFACE in the .d.ts that extends such a class is a VIEW of it:
  // mysql2's public `Pool` is `export interface Pool extends BasePool {}` over
  // the body-less `declare class Pool`, so the type every program names is the
  // interface, and its members are the class's. Same argument, same members.
  const isClassView = !isClass && (sym.flags & ts.SymbolFlags.Interface) !== 0;
  if (!isClass && !isClassView) return false;
  const decls = checker.declarationsOf(sym);
  if (decls.length === 0) return false;
  const bodyless = decls.every((d) => {
    const sf = d.getSourceFile();
    return (
      (isClass ? d.kind === ts.SyntaxKind.ClassDeclaration : ts.isInterfaceDeclaration(d)) &&
      sf.isDeclarationFile &&
      !(ctx?.isStdlibFile?.(sf) ?? true) &&
      !(ctx?.declFileHasCompiledImpl?.(sf) ?? false)
    );
  });
  if (!bodyless) return false;
  if (isClassView) {
    const viaClass = decls.some(
      (d) =>
        ts.isInterfaceDeclaration(d) &&
        (d.heritageClauses ?? []).some(
          (h) =>
            h.token === ts.SyntaxKind.ExtendsKeyword &&
            h.types.some((ht) => isBodylessDeclClassInstance(checker.getTypeAtLocation(ht), checker, ctx)),
        ),
    );
    if (!viaClass) return false;
  }
  if (checker.getCallSignatures(t).length > 0 || checker.getConstructSignatures(t).length > 0) return false;
  // A class whose OWN declaration advertises a constructor is one programs
  // build with `new` (mathkit's `Calc`: `constructor(seed: number)`). The
  // argument for reading the instance as a record is that nothing in a static
  // build can produce a value of the class; a declared constructor says the
  // author intends exactly that production, and a record has no constructor
  // to run. Such a class keeps the nominal fence, so the type of the `new`
  // result still refuses at its own declaration site instead of being quietly
  // admitted ahead of the construction refusal. Only the class's OWN members
  // count: a constructor INHERITED from a base (EventEmitter's
  // `constructor(options?)`, which every emitter subclass carries) says
  // nothing about whether this class is built by a program.
  if (
    isClass &&
    decls.some((d) =>
      (d as ts.ClassDeclaration).members.some((m) => m.kind === ts.SyntaxKind.Constructor),
    )
  ) {
    return false;
  }
  return checker.getPropertiesOfType(t).every((p) => {
    const pt = checker.getTypeOfSymbol(p);
    if (checker.getConstructSignatures(pt).length > 0) return false;
    const cs = checker.getCallSignatures(pt);
    if (cs.length === 0) return true;
    if (cs.length === 1 && cs[0]!.getTypeParameters().length === 0) return true;
    return isDeclinableCallableMember(pt, checker);
  });
}

/** The member loop's decline test: a generic callable, a pure overload set,
 * or either one made OPTIONAL (`m?<K>(...)` — @types/node's EventEmitter
 * spells `[captureRejectionSymbol]?` that way, so every EventEmitter
 * subclass carries it). The optional spelling is the same member plus an
 * `undefined` arm; with that arm stripped it IS the callable, and it leaves
 * the shape for the same reason the bare spelling does (no single closure
 * slot holds a generic function or an overload set). */
function isDeclinableCallableMember(t: ts.Type, checker: ts.TypeChecker): boolean {
  if (isGenericCallableMemberType(t, checker) || isNonGenericOverloadSetMember(t, checker)) return true;
  if (!t.isUnionType()) return false;
  const arms = ts.constituentTypes(t).filter((a) => (a.flags & ts.TypeFlags.Undefined) === 0);
  return (
    arms.length === 1 &&
    arms.length < ts.constituentTypes(t).length &&
    (isGenericCallableMemberType(arms[0]!, checker) || isNonGenericOverloadSetMember(arms[0]!, checker))
  );
}

/** A protobufjs-style message CLASS instance whose members are all data
 * (no instance methods — encode/decode are STATIC, on `typeof Class`, not
 * the instance): the instance IS a struct the program builds. Its
 * construction (`new C(...)` on a non-program class) and its from-module
 * values (`C.decode(...)`) fence at their own gates, so flattening the
 * instance to a record is sound in a STATIC build — the data-only
 * interface rule, one declaration kind over. */
function isDataOnlyDeclFileClassInstance(
  t: ts.Type,
  checker: ts.TypeChecker,
  ctx?: TypeMapperCtx,
): boolean {
  if (ctx?.dynamic) return false;
  const sym = t.getSymbol();
  if (!sym || !(sym.flags & ts.SymbolFlags.Class)) return false;
  const decls = checker.declarationsOf(sym);
  if (decls.length === 0) return false;
  const declFileNoImpl = decls.every((d) => {
    const sf = d.getSourceFile();
    return sf.isDeclarationFile && !(ctx?.declFileHasCompiledImpl?.(sf) ?? false);
  });
  // No instance call signatures either (a callable class instance is not
  // the pure-data message shape).
  return (
    declFileNoImpl &&
    checker.getCallSignatures(t).length === 0 &&
    isDataOnlyObjectType(t, checker)
  );
}

/** The SAME protobufjs message shape as above, for the declaration file
 * whose implementation twin this build COMPILED — `X & X.$Shape`, the
 * return type of every generated `decode`, when the generated `index.js`
 * sits beside `index.d.ts` and joined module order (declTwinOf).
 *
 * Split out rather than folded into the predicate above because the two
 * rest on different arguments. There, the module has no code at all, so
 * the soundness argument is that every way to obtain a value FROM it
 * fences at its own gate and only program-built values reach the record.
 * Here the code IS compiled, which is strictly BETTER provenance: the
 * non-intersection path of recordProvenanceOk admits such a shape outright
 * (`if (!declFileNoImpl) return true`), with no data-only test and no
 * --dynamic exclusion, because a compiled twin is not an island handle.
 * The class part of an intersection was reaching only the no-implementation
 * predicate, whose `declFileNoImpl` is FALSE exactly when the twin exists —
 * so the better-supported shape was the one refused, and `X` mapped to a
 * record alone while `X & X.$Shape` mapped to nothing.
 *
 * What this does NOT relax: the declarations must ALL be in declaration
 * files. A program class keeps its nominal identity (its instances are
 * `object(C)`, not a struct) and must never flatten into an intersection.
 * Data-only is still required, for the reason it always was — flattening a
 * method-bearing instance would drop the methods. */
function isDataOnlyDeclFileClassWithImpl(
  t: ts.Type,
  checker: ts.TypeChecker,
  ctx?: TypeMapperCtx,
): boolean {
  const sym = t.getSymbol();
  if (!sym || !(sym.flags & ts.SymbolFlags.Class)) return false;
  const decls = checker.declarationsOf(sym);
  if (decls.length === 0) return false;
  const declFileWithImpl = decls.every((d) => {
    const sf = d.getSourceFile();
    return sf.isDeclarationFile && (ctx?.declFileHasCompiledImpl?.(sf) ?? false);
  });
  const ok =
    declFileWithImpl &&
    checker.getCallSignatures(t).length === 0 &&
    isDataOnlyObjectType(t, checker);
  // Counted in the same run that reads the result: a branch that never
  // fires and a branch that fires and changes nothing are indistinguishable
  // from the trap count alone.
  if (ok && process.env["SCRIPTC_ISECT_WHY"] !== undefined) {
    console.error(`ISECTIMPL ${checker.typeToString(t)}`);
  }
  return ok;
}

/** Every property of an object type is a DATA slot — its type carries no
 * call or construct signature (a method / constructor a .d.ts declares but
 * cannot supply a body for). Nested object-typed fields are NOT walked here
 * (the record field walk recurses through recordProvenanceOk for each), so
 * this is a single-level method check; index signatures count as data. */
function isDataOnlyObjectType(t: ts.Type, checker: ts.TypeChecker): boolean {
  const props = checker.getPropertiesOfType(t);
  for (const p of props) {
    const pt = checker.getTypeOfSymbol(p);
    // A property whose type is itself callable/constructable is a method or
    // a callback slot whose behavior a declaration file cannot back.
    if (checker.getCallSignatures(pt).length > 0 || checker.getConstructSignatures(pt).length > 0) {
      return false;
    }
  }
  return true;
}

/** A GENERIC-callable member type (`m<T>(x: T): T` / `f: <T>(x: T) => T` in
 * an object type): pure function-shaped — call signatures only, every one
 * carrying its own type parameters — with no data properties, no construct
 * signatures, no index signatures. Such members are EXCLUDED from record
 * shapes instead of failing them: no single closure slot can hold a generic
 * function, so the shape keeps its data fields and calls of the member
 * monomorphize per call site against the defining declaration (see
 * lower-calls.ts, lowerObjLitGenericMethodCall). Node's JSON.stringify drops
 * function-valued properties, so serialization of the shape stays exact;
 * Object.keys over such a shape omits the member (a pin — every excluded
 * member is a function the key walk would name). */
/** A mapper context whose type-parameter resolvers bind every parameter of
 * `sig` to its CONSTRAINT — the one instantiation a generic signature can
 * honestly wear as a value. Null when any parameter is unconstrained or
 * its constraint does not map, which keeps the signature unmapped. The
 * outer resolvers stay reachable so a parameter of an ENCLOSING
 * instantiation still resolves through them. */
/** `Parameters<F>` where F is an INDEXED ACCESS over a bound key (`M[K]`
 * with K erased to its constraint): the union of each named handler's
 * parameter tuple, as IR. The checker keeps `Parameters<M[K]>` symbolic —
 * substituting K is not something its API exposes — but the pieces are
 * reachable without substitution: K's binding names the keys, each key
 * names a handler, and a handler's own signature already lists its
 * parameters. Null for any other spelling, so nothing else changes. */
/** `Parameters<M[K]>` while the checker still keeps it SYMBOLIC — the
 * signature frame, where K is not yet bound. (The body frame sees the same
 * parameter already resolved to a union of tuples; mapRestTupleUnion takes
 * that one. The two forms are disjoint, so both routes are tried.) The
 * pieces are reachable without substitution: K's binding names the keys,
 * each key names a handler, and the handler's signature lists its
 * parameters. Answers the same array-of-union shape. */

/** The FUNCTION TYPE NODE a key-map handler spells, following NAMED type
 * aliases. The arity read below is deliberately SYNTACTIC — asking the
 * checker for a handler's signature pulls the whole payload across the
 * facade's synchronous channel, which on a wide event map kills the sidecar
 * — and a member written `readonly mutation: WaAppStateMutationListener`
 * lists no parameters of its own. Its alias does, and following the alias
 * declaration is still syntax: one symbol lookup, no type payload.
 *
 * A GENERIC alias, or one spelled with type arguments, keeps the fence: its
 * parameters are written against arguments this walk does not substitute.
 * The hop budget bounds an alias cycle the checker would have rejected. */
export function handlerFnTypeNodeOf(node: ts.TypeNode | undefined, checker: ts.TypeChecker): ts.FunctionTypeNode | null {
  let t: ts.TypeNode | undefined = node;
  for (let hops = 0; t !== undefined && hops < 8; hops++) {
    while (t !== undefined && ts.isParenthesizedTypeNode(t)) t = t.type;
    if (t === undefined) return null;
    if (ts.isFunctionTypeNode(t)) return t;
    if (!ts.isTypeReferenceNode(t) || t.typeArguments !== undefined) return null;
    let sym = checker.getSymbolAtLocation(t.typeName);
    if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0) sym = checker.getAliasedSymbol(sym);
    const alias = sym === undefined
      ? undefined
      : checker.declarationsOf(sym).find((d) => ts.isTypeAliasDeclaration(d));
    if (alias === undefined || !ts.isTypeAliasDeclaration(alias) || alias.typeParameters !== undefined) return null;
    t = alias.type;
  }
  return null;
}

export function mapParametersAliasOverBoundKey(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { checker, resolveTypeParamTs } = ctx;
  const pwhy = (r: string): null => {
    if (process.env["SCRIPTC_PARAMS_WHY"] !== undefined) console.error(`[paramswhy] ${r}`);
    return null;
  };
  if (!resolveTypeParamTs) return null;
  if (type.getAliasSymbol()?.name !== "Parameters") return null;
  const args = type.getAliasTypeArguments();
  if (args === undefined || args.length !== 1) return null;
  const fnT = args[0]!;
  if (!fnT.isIndexedAccessType()) return null;
  const objT = fnT.getObjectType();
  const rawIdx = fnT.getIndexType();
  const idxT = (rawIdx.flags & ts.TypeFlags.TypeParameter) !== 0 ? resolveTypeParamTs(rawIdx) : rawIdx;
  if (idxT === null || idxT === undefined) return null;
  const keys = idxT.isUnionType() ? ts.constituentTypes(idxT) : [idxT];
  // ONE crossing per DISTINCT handler, not per key. A wide event map
  // repeats a handful of handler shapes across dozens of names, and
  // walking per key is what floods the checker facade's synchronous
  // channel (measured: the sidecar dies mid-build on zapo). Caching is
  // not an option — the answer depends on the bindings, so it cannot
  // outlive the context — but the crossings themselves collapse.
  // An ALIASED handler (`on: WaHandler` rather than a spelled function type)
  // is followed to its declaration, like the generic-member rule this serves.
  //
  // Both used to sit behind SCRIPTC_GENERIC_SLOT, default OFF, on the ground
  // that the generic-member gate's speculative descent had an incomplete
  // rollback. The rollback is now complete (see the gate, and both
  // registries' `rollback`), and — the part that made the switch the wrong
  // instrument all along — the identical descent already ran UNGATED at the
  // constraint-erasure site, so the default lane never had the protection the
  // switch was there to provide. Two `process.env` reads are gone from a hot
  // type-mapping path with it.
  //
  // What the switch was measured to cost, and what it actually did:
  //   - f1abe027 (2026-08-04) recorded "ungated, zapo's neutral build goes
  //     385 traps to 387". Re-measured on main efaf24b5 (2026-08-21) that
  //     population no longer exists: the TU census reported 7 refusals ON and
  //     28 OFF. Not +2 — MINUS 21, and a strict subset (nothing refused ON
  //     that did not also refuse OFF).
  //   - The whole delta was SC1090 on `emitEvent` (19 -> 1) plus three
  //     refusals downstream of it (SC1031, SC2004, SC2005).
  //   - With it OFF the zapo binary did not run at all: it threw one of those
  //     deferred SC1090s as an uncaught error 129ms after boot and exited 1,
  //     five runs out of five, never paired, zero stanzas. The lane the
  //     compiler shipped by default had never been executed.
  const arities = new Set<number>();
  const handlerNodes: ts.FunctionTypeNode[] = [];
  // ONE crossing for the whole property table, indexed locally. Asking
  // getPropertyOfType per key is what still made this O(keys) after the
  // per-handler collapse — and O(keys) crossings of the synchronous
  // channel is what kills the sidecar on a wide event map.
  const props = new Map(checker.getPropertiesOfType(objT).map((q) => [q.name, q]));
  for (const k of keys) {
    const name = k.isStringLiteralType() ? k.value : k.isNumberLiteralType() ? String(k.value) : null;
    if (name === null) return null;
    const prop = props.get(name);
    if (prop === undefined) return null;
    // ARITY FIRST, and syntactically. Deciding it from the DECLARATION
    // costs nothing, while asking the checker for a handler's signature
    // pulls the whole payload across the synchronous channel — on zapo's
    // `message` event (every WhatsApp content variant, deeply recursive)
    // that single query kills the sidecar. Types are mapped only once
    // every handler agrees on the count, and a handler whose declaration
    // does not say plainly keeps the fence.
    const decl = checker.valueDeclarationOf(prop);
    const fnNode = decl !== undefined && ts.isPropertySignature(decl)
      ? handlerFnTypeNodeOf(decl.type, checker)
      : null;
    if (fnNode === null) return pwhy(`no fn type node for ${name}`);
    if (fnNode.parameters.some((x) => x.dotDotDotToken !== undefined)) return pwhy(`rest handler ${name}`);
    arities.add(fnNode.parameters.length);
    if (arities.size > 1) return pwhy(`arity split at ${name}`);
    handlerNodes.push(fnNode);
  }
  // One shape agreed on by every handler: NOW ask for types, once per
  // distinct parameter node.
  // SPECULATIVE ctx. This walk reaches types the ordinary mapping never
  // visits, and a refusal it collects is not those types' own answer —
  // cached against the real ctx it hands that verdict to the legitimate
  // mapping that comes later (measured: zapo's WaClientOptions stopped
  // mapping and the wall regressed 618 -> 242). mapType only withholds
  // speculative refusals from the memo when the ctx says so; build it
  // once so successes still share a memo among these crossings.
  const specCtx: TypeMapperCtx = { ...ctx, restTupleFromErasure: true };
  const rows: IrType[][] = [];
  for (const fnNode of handlerNodes) {
    const row: IrType[] = [];
    for (const q of fnNode.parameters) {
      const mapped = mapType(checker.getTypeAtLocation(q), specCtx);
      if (!mapped || mapped.kind === "void") {
        return pwhy(`param does not map: ${checker.typeToString(checker.getTypeAtLocation(q)).slice(0, 70)}`);
      }
      row.push(mapped);
    }
    rows.push(row);
  }
  if (rows.length === 0) return pwhy("no rows");
  const arity = rows[0]!.length;
  if (arity === 0 || !rows.every((r) => r.length === arity)) return pwhy(`bad arity ${arity}`);
  // FLATTEN: an element that is itself a union contributes its ARMS, not
  // itself — a union holding a union as an arm is rejected outright.
  const byKey = new Map<string, IrType>();
  for (const r of rows) {
    for (const x of r) {
      if (x.kind === "union") {
        for (const a of ctx.unions.get(x.unionId)?.arms ?? []) byKey.set(typeKey(a), a);
      } else byKey.set(typeKey(x), x);
    }
  }
  const distinct = [...byKey.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, t]) => t);
  const answer = arrayOf(distinct.length === 1 ? distinct[0]! : { kind: "union", unionId: ctx.unions.intern(distinct) });
  return answer;
}

export function mapRestTupleUnion(type: ts.Type, ctx: TypeMapperCtx): IrType | null {
  if (ctx.restTupleFromErasure !== true) return null;
  const { checker } = ctx;
  // ONLY inside an instantiation that BOUND a type parameter. Without
  // this the rule fires for every tuple-typed rest in the program and
  // silently changes their calling convention — measured: 30 corpus
  // programs broke (destructuring, spread, for-of projections, key
  // order). The case this serves only ever arises under an erased
  // instantiation, so gate on exactly that.
  if (!ctx.resolveTypeParamTs) return null;
  // A rest whose type is a TUPLE — or a union of tuples of the SAME
  // length, which is what `Parameters<M[K]>` becomes once the checker has
  // resolved it — is an array in the compiled calling convention, with the
  // element widened to the union of every position's type. The body keeps
  // indexing `args`; only the element type loses per-position precision.
  // Differing lengths keep the fence: no single arity is honest there.
  const arms = type.isUnionType() ? ts.constituentTypes(type) : [type];
  const rows: IrType[][] = [];
  for (const arm of arms) {
    if (!checker.isTupleType(arm)) return null;
    const row: IrType[] = [];
    for (const el of checker.getTypeArguments(arm as ts.TypeReference)) {
      const mapped = mapType(el, ctx);
      if (!mapped || mapped.kind === "void") return null;
      // A position the library's implementation may leave undefined (undefArrayElemNames) keeps the undefined arm in the
      // array's element union, as the tuple form of the same position does.
      row.push(undefSlotWiden(mapped, el, ctx, checker));
    }
    rows.push(row);
  }
  if (rows.length === 0) return null;
  const arity = rows[0]!.length;
  if (arity === 0 || !rows.every((r) => r.length === arity)) return null;
  // FLATTEN: an element that is itself a union contributes its ARMS, not
  // itself — a union holding a union as an arm is rejected outright.
  const byKey = new Map<string, IrType>();
  for (const r of rows) {
    for (const x of r) {
      if (x.kind === "union") {
        for (const a of ctx.unions.get(x.unionId)?.arms ?? []) byKey.set(typeKey(a), a);
      } else byKey.set(typeKey(x), x);
    }
  }
  const distinct = [...byKey.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, t]) => t);
  const answer = arrayOf(distinct.length === 1 ? distinct[0]! : { kind: "union", unionId: ctx.unions.intern(distinct) });
  if (process.env.SCRIPTC_SHAPE_WHY) {
    console.error(`SHAPE restTuple FIRES on ${checker.typeToString(type).slice(0, 100)}`);
  }
  return answer;
}
/** The POSITIONAL parameter list a tuple-typed rest stands for, or null.
 * A tuple maps to a record of numeric fields, so its arity and per-slot
 * types are already known; a UNION of tuples answers position-wise unions,
 * but only when every arm has the SAME length — differing lengths have no
 * single arity a compiled signature could wear. */
function tupleArityExpansion(restT: IrType, ctx: TypeMapperCtx): IrType[] | null {
  const numericFields = (t: IrType): { name: string; type: IrType }[] | null => {
    if (t.kind !== "record") return null;
    const shape = ctx.shapes.get(t.shapeId);
    if (shape === undefined || shape.indexValue !== undefined) return null;
    if (shape.fields.length === 0) return [];
    if (!shape.fields.every((f) => /^\d+$/.test(f.name))) return null;
    return [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
  };
  const arms = restT.kind === "union" ? (ctx.unions.get(restT.unionId)?.arms ?? []) : [restT];
  if (arms.length === 0) return null;
  const perArm = arms.map(numericFields);
  if (perArm.some((f) => f === null)) return null;
  const lens = new Set(perArm.map((f) => f!.length));
  if (lens.size !== 1) return null;
  const arity = perArm[0]!.length;
  const out: IrType[] = [];
  for (let i = 0; i < arity; i++) {
    const byKey = new Map<string, IrType>();
    for (const f of perArm) byKey.set(typeKey(f![i]!.type), f![i]!.type);
    const distinct = [...byKey.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, t]) => t);
    out.push(distinct.length === 1 ? distinct[0]! : { kind: "union", unionId: ctx.unions.intern(distinct) });
  }
  return out;
}

/** The IR union a LEARNED instantiation set erases to. Shared by the SLOT
 * (constraintErasedCtx) and the PRODUCER (contextualConstraintErasure in
 * lower-calls), so the two cannot disagree about the slot's width — the
 * same discipline the written-constraint path already keeps by reading one
 * declaration from both sides. */
export function erasedUnionOfArms(arms: readonly ts.Type[], ctx: TypeMapperCtx): IrType | null {
  const mapped: IrType[] = [];
  for (const arm of arms) {
    const m = mapType(arm, ctx);
    if (m === null) return null;
    // `void` and `undefined` instantiations both reach the slot as the
    // undefined VALUE — awaiting a void promise answers undefined in Node —
    // and `void` is not a union arm any backend can represent.
    mapped.push(m.kind === "void" ? UNDEFINED_T : m);
  }
  if (mapped.length === 0) return null;
  // FLATTEN: an arm that is itself a union contributes its ARMS, not itself.
  // A union holding a union is not a representation any backend has — the
  // validator says so ("union uN: arm K is union"), and an instantiation at
  // a union type (`T` bound to `Row | null` at one call site and to
  // `number` at another) reaches here as exactly that. Same rule
  // restTupleFromErasure already keeps one function up.
  const byKey = new Map<string, IrType>();
  for (const m of mapped) {
    if (m.kind === "union") {
      const inner = ctx.unions.get(m.unionId)?.arms ?? [];
      // A union id with no arms is a placeholder nothing finalized; keeping
      // a reference to one is the empty-union the validator rejects.
      if (inner.length === 0) return null;
      for (const a of inner) byKey.set(typeKey(a), a);
    } else byKey.set(typeKey(m), m);
  }
  const distinct = [...byKey.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, t]) => t);
  if (distinct.length === 1) return distinct[0]!;
  // A union is not a bag of types: the validator's own membership rules
  // decide what may sit beside what, and an instantiation set is free to
  // contain things no union holds (zapo's stores return a Map from one
  // transaction and an array from another — "map arm beside non-unit
  // arms"). Checked HERE, against the same predicate the validator uses,
  // so an illegal set is a REFUSAL at the erasure and never an ICE three
  // passes later.
  for (const arm of distinct) {
    if (arm.kind === "void" || arm.kind === "union" || arm.kind === "dyn" || arm.kind === "jsval" ||
        arm.kind === "generator" || arm.kind === "asyncGenerator") {
      return null;
    }
  }
  return { kind: "union", unionId: ctx.unions.intern(distinct) };
}

/** The constraint a type parameter carries AT THIS SIGNATURE, which is not
 * always the type its declaration's `extends` clause spells.
 *
 * A member of a GENERIC type reached through an instantiation
 * (`Client<TP = {}>['on']`) hands back an INSTANTIATED signature — its
 * parameter and return types have `TP` substituted — while the type
 * parameter's own declaration node is still the one written inside the
 * generic declaration, where `TP` is abstract. Resolving that node answers
 * `keyof Events | keyof TP`, an index type over an open parameter that no
 * representation maps; the member then leaves every record shape it appears
 * in, and every call of it through an interface-typed receiver refuses for
 * a constraint the program never had. zapo-js's `WaClientPluginContext.on`
 * (declared `readonly on: WaClient['on']`, where
 * `WaClient<TPluginEvents = {}>` redeclares `on<K extends keyof
 * (WaClientEventMap & TPluginEvents)>`) is exactly that shape, and it is
 * why @zapo-js/wam's 14 `on`/`off` subscriptions did not compile.
 *
 * The declaration keeps the question it actually answers — was a constraint
 * WRITTEN — because the checker query answers undefined both for "no
 * constraint" and for a parameter that carries only a default, and those
 * two must not collapse (the learned-arms path below depends on telling
 * them apart). Only when a constraint was written is the checker's
 * instantiated answer preferred, and a checker that declines (or panics)
 * leaves the previous behaviour exactly in place. */
export function instantiatedConstraint(
  checker: ts.TypeChecker,
  tp: ts.Type,
  tpDecl: ts.TypeParameterDeclaration | undefined,
  src: ts.TypeNode,
): ts.Type {
  if (tpDecl?.constraint !== undefined) {
    const instantiated = checker.constraintOfTypeParameter(tp);
    if (instantiated !== undefined) return instantiated;
  }
  return checker.getTypeFromTypeNode(src);
}

/** True when no parameter type and no return type of `sig` mentions the type
 * parameter `tp` (a PHANTOM parameter). Walks the checker's own types, so an
 * alias or conditional the checker already resolved does not count. */
function sigDeclNamesNoTypeParam(tp: ts.Type, sig: ts.Signature, ctx: TypeMapperCtx): boolean {
  const { checker } = ctx;
  const seen = new Set<ts.Type>();
  const mentions = (t: ts.Type, depth: number): boolean => {
    if (t === tp) return true;
    if (seen.has(t) || depth > 6) return depth > 6;
    seen.add(t);
    if (t.isUnionType() || t.isIntersectionType()) return ts.constituentTypes(t).some((x) => mentions(x, depth + 1));
    if ((t.flags & ts.TypeFlags.Object) !== 0) {
      const args = checker.getTypeArguments(t as ts.TypeReference);
      if (args !== undefined && args.some((x) => mentions(x, depth + 1))) return true;
      if (checker.isArrayType(t)) return false;
      for (const s of checker.getCallSignatures(t)) {
        if (s.getParameters().some((p) => mentions(checker.getTypeOfSymbol(p), depth + 1))) return true;
        if (mentions(checker.getReturnTypeOfSignature(s), depth + 1)) return true;
      }
      return false;
    }
    return (t.flags & (ts.TypeFlags.Conditional | ts.TypeFlags.IndexedAccess | ts.TypeFlags.Index | ts.TypeFlags.Substitution)) !== 0;
  };
  return !(
    sig.getParameters().some((p) => mentions(checker.getTypeOfSymbol(p), 0)) ||
    mentions(checker.getReturnTypeOfSignature(sig), 0)
  );
}

function constraintErasedCtx(sig: ts.Signature, ctx: TypeMapperCtx): TypeMapperCtx | null {
  const why = (r: string): null => {
    if (process.env["SCRIPTC_ERASE_WHY"] !== undefined) console.error(`[erasewhy] ${r}`);
    return null;
  };
  const tps = sig.getTypeParameters();
  if (!tps || tps.length === 0) return why("no type params");
  // WHETHER a constraint was written is read off the DECLARATION (the idiom
  // constraintTypeParamBindings uses): a base-constraint query widens a
  // bare parameter instead of answering that it has none. WHAT the
  // constraint is comes from the checker — see instantiatedConstraint.
  const sigDecl = ctx.checker.signatureDeclaration(sig);
  const tpDecls = sigDecl !== undefined && ts.isFunctionLike(sigDecl) ? sigDecl.typeParameters : undefined;
  if (tpDecls === undefined || tpDecls.length !== tps.length) return why("no tp declarations");
  const irByTp = new Map<ts.Type, IrType>();
  const tsByTp = new Map<ts.Type, ts.Type>();
  const tsArmsByTp = new Map<ts.Type, readonly ts.Type[]>();
  for (const [i, tp] of tps.entries()) {
    const tpDecl = tpDecls[i];
    const src = tpDecl?.constraint ?? tpDecl?.defaultType;
    if (!src) {
      // NO declared constraint and no default — but the program still
      // instantiates the parameter somewhere, and the union of THOSE types
      // is a widest binding just as honest as a written one: every value
      // that reaches the slot is one of them by construction. The Lowerer
      // computes the set once over the whole program (scanUnconstrainedTpArms)
      // because a record shape interns from the TYPE, long before any call
      // site is lowered.
      //
      // The alternative — erasing to `unknown` — is a WRONG ANSWER, not a
      // wider one: an array or record crossing the dyn boundary COPIES
      // (estado-aliasing §0.4), so `back === original` reads false where
      // Node says true and a write through the original is never seen. A
      // union arm keeps the value's own representation, so identity and
      // mutation are the caller's.
      //
      // A set that is too NARROW cannot go wrong silently either: a call
      // site whose type argument is not an arm fails to coerce into the
      // slot, which is a refusal.
      // ...but ONLY for a SIGNATURE-ONLY member. A declaration with a BODY
      // — an object-literal method, a function, a class method — already
      // monomorphizes per call site, which is strictly better than any
      // slot: each instance is typed at its own argument, with no union to
      // narrow back out of. Erasing those too took `const lit = { tx<T>(f:
      // () => T): T { return f() } }` off the monomorphization path it was
      // already on and onto a slot its producer could not fill (no
      // contextual type exists for an inferred literal), turning a working
      // program into a fence. A MethodSignature has no body, so
      // monomorphization was never available for it and the slot is the
      // only home there is.
      // A METHOD DECLARATION with no body — an ambient class's member, which is
      // how @types/node spells every EventEmitter method (`on<K>(...): this;`
      // in `class EventEmitter`) — is signature-only in exactly this sense:
      // there is no body to monomorphize per call site.
      const signatureOnly =
        sigDecl !== undefined &&
        (sigDecl.kind === ts.SyntaxKind.MethodSignature ||
          (sigDecl.kind === ts.SyntaxKind.MethodDeclaration &&
            (sigDecl as ts.MethodDeclaration).body === undefined &&
            sigDecl.getSourceFile().isDeclarationFile));
      if (!signatureOnly) {
        return why(`type param without constraint or default (declaration kind ${sigDecl === undefined ? "none" : ts.SyntaxKind[sigDecl.kind]})`);
      }
      const arms = tpDecl === undefined ? null : ctx.unconstrainedTpArms?.(tpDecl) ?? null;
      if (arms === null || arms.length === 0) {
        // No instantiation anywhere in the program. That is a PHANTOM
        // parameter when the signature never names it: @types/node's
        // EventEmitter spells `on<K>(eventName: Key<K, T>, ...)`, and with
        // the default event map the checker has already resolved
        // `Key<K, T>` to `string | symbol`, so no K survives into any
        // parameter or the return. Binding nothing is then the honest
        // answer: the parameter stays unbound in the resolvers below, so a
        // signature that DOES mention it still fails to map exactly as it
        // did before (resolveTypeParam answers null for it).
        if (sigDeclNamesNoTypeParam(tp, sig, ctx)) continue;
        return why("type param without constraint or default (and the signature names it)");
      }
      const union = erasedUnionOfArms(arms, ctx);
      if (union === null) return why("an instantiation does not map");
      if (process.env["SCRIPTC_ERASE_WHY"] !== undefined) {
        console.error(`[erasewhy] learned ${ctx.checker.typeToString(tp)} := ${arms.map((a) => ctx.checker.typeToString(a)).join(" | ")}`);
      }
      irByTp.set(tp, union);
      tsArmsByTp.set(tp, arms);
      continue;
    }
    const constraint = instantiatedConstraint(ctx.checker, tp, tpDecl, src);
    const mapped = mapType(constraint, ctx);
    if (!mapped || mapped.kind === "void") {
      return why(`constraint does not map: ${ctx.checker.typeToString(constraint).slice(0,60)}`);
    }
    irByTp.set(tp, mapped);
    tsByTp.set(tp, constraint);
  }
  const outerIr = ctx.resolveTypeParam;
  const outerTs = ctx.resolveTypeParamTs;
  const outerArms = ctx.resolveTypeParamTsArms;
  return {
    ...ctx,
    resolveTypeParam: (t) => irByTp.get(t) ?? outerIr?.(t) ?? null,
    resolveTypeParamTs: (t) => tsByTp.get(t) ?? outerTs?.(t) ?? null,
    resolveTypeParamTsArms: (t) => tsArmsByTp.get(t) ?? outerArms?.(t) ?? null,
    indexUnionOk: true,
    restTupleFromErasure: true,
  };
}

/** The id of a recursive placeholder this IR type reaches that NO frame has
 * finalized, or null. A placeholder is normally transient — the outer frame
 * fills it in — so this answers a question worth asking only where a type is
 * about to be KEPT while its own construction may still fail: a kept
 * reference to a never-finalized id reaches the validator as a union with no
 * arms (or a shape with no fields). Walks structurally with a visited set,
 * since the very types in question are cyclic. */
export function referencesPendingPlaceholder(
  t: IrType,
  unions: UnionRegistry,
  shapes: ShapeRegistry,
  seen: Set<string> = new Set(),
  /** Placeholder ids that do not count: those of frames still IN PROGRESS (the
   * enclosing frame's own record and every record enclosing it), each of which
   * finalizes its placeholder when it completes. */
  allowPending?: ReadonlySet<string>,
): string | null {
  switch (t.kind) {
    case "union": {
      if (unions.isPending(t.unionId)) return t.unionId;
      if (seen.has(`u:${t.unionId}`)) return null;
      seen.add(`u:${t.unionId}`);
      for (const arm of unions.get(t.unionId)?.arms ?? []) {
        const hit = referencesPendingPlaceholder(arm, unions, shapes, seen, allowPending);
        if (hit) return hit;
      }
      return null;
    }
    case "record": {
      if (shapes.isPending(t.shapeId)) return allowPending?.has(t.shapeId) === true ? null : t.shapeId;
      if (seen.has(`r:${t.shapeId}`)) return null;
      seen.add(`r:${t.shapeId}`);
      for (const f of shapes.get(t.shapeId)?.fields ?? []) {
        const hit = referencesPendingPlaceholder(f.type, unions, shapes, seen, allowPending);
        if (hit) return hit;
      }
      return null;
    }
    case "array":
      return referencesPendingPlaceholder(t.elem, unions, shapes, seen, allowPending);
    case "func": {
      for (const p of t.params) {
        const hit = referencesPendingPlaceholder(p, unions, shapes, seen, allowPending);
        if (hit) return hit;
      }
      return referencesPendingPlaceholder(t.ret, unions, shapes, seen, allowPending);
    }
    default:
      return null;
  }
}

// INFILE_CALLABLE_LITERAL_MARKER
/** True when EVERY declaration behind a type's symbol is a bare, INLINE
 * function-type-literal node (`(path: string) => Readable` — the
 * arrow-spelled type syntax, `ts.isFunctionTypeNode`), with exactly one
 * non-generic call signature and no other shape surface (no construct
 * signature, no properties, no index signatures). mysql2's
 * `infileStreamFactory?: (path: string) => Readable` is the motivating
 * case — MEASURED to fail one step earlier than the optional/union
 * wrapping around it: `checker.getAliasSymbol() ?? checker.getSymbol()`
 * of the bare function-type ARM (not the `| undefined` union) answers a
 * synthetic `__type` symbol declared at that exact inline syntax node,
 * and the caller just above (the "a .d.ts type's values need --dynamic
 * unless it is pure data" rule) declines it for having a call signature
 * at all, before the union/optionality machinery, before
 * mapRecordTypeInner's member loop, and before any of this file's other
 * callable-member predicates ever run — confirmed by direct trace
 * instrumentation against the live provenance-fetched mysql2 checkout:
 * mapTypeInner enters the bare arm, never reaches the "Function types"
 * section below, and the earlier `npmDecls`-gated check is exactly where
 * it returns null (SCRIPTC_NO_MEMO=1 ruled out a memo artifact; the
 * entry trace fired on every pass).
 *
 * WHY THE RULE ABOVE MUST NOT CLAIM THIS SHAPE TOO: that rule's own
 * comment states the reason plainly — "a call signature needs a body the
 * .d.ts lacks" — which is true of an ENGINE OBJECT'S METHOD (the
 * uncompiled module owns the implementation the .d.ts merely promises)
 * but is NOT true of a bare function-type literal used as a field's
 * type. Such a literal makes no promise about what the function DOES —
 * it describes the SHAPE of a closure value the caller/program supplies,
 * exactly like `infileStreamFactory: (p) => Readable.from([p])` in an
 * object literal the PROGRAM writes. There is no body for the .d.ts to
 * lack, because the .d.ts never claimed to carry one; the value always
 * arrives from outside the declaring module, .d.ts-declared or not. A
 * class, an interface with other methods or properties, or an overload
 * set (Pool.on) all keep the fence — this predicate requires the
 * declaration node ITSELF be nothing but the arrow-spelled function-type
 * syntax, one signature, non-generic, no other surface, so none of those
 * wider shapes are touched. Scoped to the SAME one call site as
 * `dataInterface` just above (mapTypeInner's `.d.ts`-without-compiled-
 * impl decline) — nowhere else in this file. */
export function isPlainCallableTypeLiteral(
  t: ts.Type,
  decls: readonly ts.Node[],
  checker: ts.TypeChecker,
): boolean {
  if (decls.length === 0 || !decls.every((d) => ts.isFunctionTypeNode(d))) return false;
  const sigs = checker.getCallSignatures(t);
  if (sigs.length !== 1) return false;
  if (sigs[0]!.getTypeParameters().length > 0) return false; // generic literal: a different question, untouched here
  return (
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

/** A METHOD member's own type — `end(): void` declared as a method
 * signature in an interface, or as a method declaration in a `declare
 * class` — when every declaration behind it is such a method node, with one
 * non-generic call signature and no other shape surface.
 *
 * isPlainCallableTypeLiteral admits the arrow-spelled `end: () => void`
 * and refuses the IDENTICAL type spelled `end(): void`: the symbol behind a
 * method's type is the method itself, whose declaration is a MethodSignature
 * or MethodDeclaration, not a FunctionTypeNode. The two spellings are one
 * type to the checker, so the spelling decided admission. Reaching this
 * predicate means the ENCLOSING record already cleared its own gates (a
 * data-with-ordinary-methods interface, or a body-less .d.ts class instance),
 * and a record's method slot is a closure the program supplies when it
 * builds the value; the only way to obtain such a value FROM the uncompiled
 * module is a value import, which fences at its own gate. The standard
 * library is excluded by the caller, and an overload set or a generic
 * signature never reaches here (they keep the decline predicates). */
export function isPlainDeclMethodType(
  t: ts.Type,
  decls: readonly ts.Node[],
  checker: ts.TypeChecker,
): boolean {
  if (decls.length === 0 || !decls.every((d) => d.kind === ts.SyntaxKind.MethodSignature || d.kind === ts.SyntaxKind.MethodDeclaration)) return false;
  const sigs = checker.getCallSignatures(t);
  if (sigs.length !== 1) return false;
  if (sigs[0]!.getTypeParameters().length > 0) return false;
  return (
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

/** A callable member of a body-less .d.ts class instance that is not a plain
 * single-signature method: an OVERLOAD SET, a GENERIC method, or both, every
 * declaration a method signature / method declaration / function type node
 * with no other shape surface. Reached only under ctx.declMember, where the
 * member loop has already established the owner is a class no program
 * constructs; the merged-signature and constraint-erasure rules in
 * mapTypeInner decide whether the member then actually maps. */
export function isDeclMemberCallable(
  t: ts.Type,
  decls: readonly ts.Node[],
  checker: ts.TypeChecker,
): boolean {
  if (
    decls.length === 0 ||
    !decls.every(
      (d) =>
        d.kind === ts.SyntaxKind.MethodSignature ||
        d.kind === ts.SyntaxKind.MethodDeclaration ||
        ts.isFunctionTypeNode(d),
    )
  ) {
    return false;
  }
  return (
    checker.getCallSignatures(t).length > 0 &&
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

export function isGenericCallableMemberType(t: ts.Type, checker: ts.TypeChecker): boolean {
  const sigs = checker.getCallSignatures(t);
  // ANY generic signature disqualifies the slot, not only an all-generic
  // overload set: an emitter subclass declaring `emit<K extends keyof M>`
  // over a base declaring `emit(name: string | symbol, ...args: any[])`
  // merges to two signatures, one generic and one not, and no single
  // closure slot holds that either. Such members already failed — mapType
  // fences an overload set, taking the whole enclosing shape down with it
  // — so treating them as excluded members is strictly more permissive,
  // and reading one AS a value still fences (SC1090).
  if (sigs.length === 0 || !sigs.some((s) => s.getTypeParameters().length > 0)) return false;
  return (
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

// WALLB_OVERLOAD_DECLINE_MARKER
/** True for a callable member whose declared type is a PURE overload set —
 * two or more call signatures, NONE of them generic — with no other shape
 * surface (no construct signatures, no data properties, no index
 * signatures). mysql2's `Pool.on` (4 overloads) and `Pool.escapeId` (2
 * overloads) are the motivating case.
 *
 * mapTypeInner's function-value mapping only ever succeeds for EXACTLY one
 * call signature (the `callSigs.length === 1` gate); every subsequent
 * branch in that function is gated on `callSigs.length === 0` instead, so
 * an overload set of two or more falls through everything to the
 * function's terminal `return null`, unconditionally — regardless of
 * genericity. Declining such a member — dropping it from the record shape
 * rather than failing the WHOLE shape — is sound for exactly the reason
 * isGenericCallableMemberType's own comment already gives for the generic
 * case: the member already fails to map either way, so excluding it is
 * strictly more permissive, and a read/call of it still fences (SC1090)
 * at its own use site instead of taking an otherwise-representable class
 * down with it.
 *
 * Deliberately kept SEPARATE from isGenericCallableMemberType rather than
 * folded into it: that function's other callers (lower-calls.ts,
 * lower-classes.ts, lower-exprs.ts) drive GENERIC monomorphization
 * machinery (lowerObjLitGenericMethodCall and its siblings) that has no
 * sound story for a non-generic overload set — there is no type parameter
 * to specialize a call site against. This predicate is wired ONLY into
 * the two record-shape ADMISSION sites (mapRecordTypeInner,
 * describeRecordMemberBlocker) — see WALLB-RESULTS.txt for the consumer
 * sweep this scoping was chosen to avoid needing.
 *
 * NARROWED 2026-10-19, after tests/harness/diagnostics.test.ts >
 * function-intersection-unrelated-returns.ts went from refused to
 * silently compiling: a TRUE INTERSECTION of two distinct function-typed
 * properties with incompatible signatures (unrelated return types, or
 * different parameter lists) is, to checker.getCallSignatures alone,
 * STRUCTURALLY INDISTINGUISHABLE from a genuine overload set -- confirmed
 * by direct instrumentation: that fixture's "StringBase &
 * { setup: (ctx) => Coord }".setup reads sigCount=2, every signature
 * non-generic, exactly the shape this predicate was admitting (compile
 * went from refusing to ok=true). The discriminator IS structural, not
 * heuristic: that field's OWN type carries ts.TypeFlags.Intersection
 * ((t.flags & ts.TypeFlags.Intersection) !== 0 reads true on the exact
 * failing member), because it is synthesized from TWO DIFFERENT
 * declarations being ANDed together, not from one symbol's own overload
 * list. Confirmed on the motivating real type too, via the checker API
 * directly against the installed mysql2 promise.d.ts: Pool.on reads
 * sigCount=4, Pool.escapeId reads sigCount=2, and BOTH read
 * isIntersectionFlag=false -- the exclusion below touches neither. The
 * fixture's own comment states the stake directly: "If this file ever
 * compiles, the rule has been widened past what makes it sound" -- that
 * refusal must keep firing for a true intersection; this predicate must
 * not let it reach that rule.
 */
/** True when one of `t`'s call signatures is declared in the standard
 * library. Those members keep the lowering they had before overload sets
 * were admitted: the stdlib's own routes (Object.entries, Array#filter,
 * TextDecoder) must not be shadowed by a merged closure, so the strict rules
 * apply to them (equal returns, no rest overloads, no generic admission). */
export function hasStdlibSignature(t: ts.Type, checker: ts.TypeChecker, ctx: TypeMapperCtx): boolean {
  return checker.getCallSignatures(t).some((sg) => {
    const d = checker.signatureDeclaration(sg);
    return d !== undefined && ctx.isStdlibFile(d.getSourceFile());
  });
}

/** Any overload set of a callable member: two or more call signatures, with
 * no construct signature, data property or index signature of its own (the
 * same surface isNonGenericOverloadSetMember checks), GENERIC signatures
 * included. Such a member is one closure slot: the merged signature built
 * by mapTypeInner's declMember overload branch, where each overload maps at
 * its own constraint instantiation (mapOneSig). A failure is loud (the
 * record refuses), never a speculative drop: see the member loop. */
export function isOverloadSetMember(t: ts.Type, checker: ts.TypeChecker): boolean {
  if ((t.flags & ts.TypeFlags.Intersection) !== 0) return false;
  if (checker.getCallSignatures(t).length <= 1) return false;
  return (
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

export function isNonGenericOverloadSetMember(t: ts.Type, checker: ts.TypeChecker): boolean {
  if ((t.flags & ts.TypeFlags.Intersection) !== 0) return false; // true intersection, not one symbol's own overload list
  const sigs = checker.getCallSignatures(t);
  if (sigs.length <= 1) return false;
  if (sigs.some((s) => s.getTypeParameters().length > 0)) return false; // isGenericCallableMemberType's turf
  return (
    checker.getConstructSignatures(t).length === 0 &&
    checker.getPropertiesOfType(t).length === 0 &&
    checker.getIndexInfosOfType(t).length === 0
  );
}

// UNIONARM_ANY_RETURN_MARKER
/** True for a callable type with exactly ONE, non-generic call signature,
 * no construct signature, no data properties, whose declared RETURN type is
 * `any` — mysql2's `TypeCast`'s function arm (`(field: Field, next: Next) =>
 * any`) is the motivating case. Consulted ONLY at the union-arm mapping
 * site in mapTypeInner, to decide whether THIS ARM gets attempted with
 * ctx.unionArmAnyReturn set — see that field's own comment for why the
 * return position alone, and only there, is let off the global `any`
 * decline. A member failing for any OTHER reason (a bad parameter type, an
 * overload set, a generic signature) is untouched: this predicate answers
 * `false` for every shape it does not name, and the ordinary mapType call
 * runs for everything else exactly as it did before. */
export function isAnyReturningPlainCallable(t: ts.Type, checker: ts.TypeChecker): boolean {
  const sigs = checker.getCallSignatures(t);
  if (sigs.length !== 1) return false;
  const sig = sigs[0]!;
  if (sig.getTypeParameters().length > 0) return false; // leave generics to their own speculative rule
  if (
    checker.getConstructSignatures(t).length !== 0 ||
    checker.getPropertiesOfType(t).length !== 0
  ) {
    return false;
  }
  return (checker.getReturnTypeOfSignature(sig).flags & ts.TypeFlags.Any) !== 0;
}

/** The computed pieces of a record shape mapRecordTypeInner hands back for
 * the OUTER frame to intern — or, when a back-reference minted a recursive
 * placeholder for the type mid-construction, to finalize INTO that
 * placeholder (the named-recursive-shape knot). */
interface RecordShapeParts {
  fields: { name: string; type: IrType }[];
  indexValue?: IrType;
  declaredOrder?: string[];
  keyOrder?: string[];
  /** Members whose mapping moved the context-sensitivity counters and were
   * kept (see mapRecordTypeInner's counter restore). A recursive record
   * refused for that reason names them. */
  sensitiveMembers?: readonly string[];
}
/** Per record type: the members that made its recursive frame context-
 * sensitive, recorded when the frame refuses to intern (the knot branch in
 * mapRecordType). describeRecordMemberBlocker reads it: that refusal is
 * otherwise silent. */
const knotSensitiveMembers = new WeakMap<ts.Type, readonly string[]>();

/** The in-progress ancestor `T` is a structural repeat of, with the frames between them, or null.
 *
 * A generic whose members name another instantiation of itself with a deeper argument (`Filter<T>` -> `$and: Filter<WithId<T>>[]`)
 * never repeats a checker type: each level is a new one, so the identity-keyed knot (shapes.inProgress) never closes and the walk
 * runs to the depth cap. When every level is equal in each member but those self-instantiations, the levels are ONE shape.
 *
 * Conservative on purpose, and exact:
 *  - only the SAME generic symbol, in a run of at least three nested frames whose member signatures are all equal to `T`'s;
 *  - the signature compares member names, optionality and index signatures, each member type identical (by checker type id) apart
 *    from occurrences of the symbol's own instantiations, which compare equal to each other. Never assignability: `{ _id: ObjectId }`
 *    and `{ _id: any }` are mutually assignable and different shapes. A type the facade gives no id for answers null;
 *  - the self-instantiation `T` names is followed PROBE_LEVELS more levels and each must have the same signature, so a conditional
 *    type that changes the members within that horizon keeps the levels apart (and the walk refuses at the depth cap as before).
 *    A change beyond the horizon cannot be seen by looking: that is the one residual, shared with the checker's own deep-nesting
 *    rule, and it is stated in the tests.
 *
 * `target` is the outermost frame of the run: every frame in `fold` (the rest of the run) completes as `target`'s shape. */
/** SCRIPTC_STRUCT_STATS=1 prints, at exit, how many record mappings asked the tie and how long that took. SCRIPTC_STRUCT_TIE=off
 * disables the tie for a before/after measurement on the same build. Both are measurement switches and nothing else reads them. */
const structStats = { on: process.env["SCRIPTC_STRUCT_STATS"] !== undefined, calls: 0, ties: 0, family: 0, ms: 0, symMs: 0, symCalls: 0, sigMs: 0, sigs: 0, ancMs: 0 };
if (structStats.on) {
  process.on("exit", () => console.error(`[structstats] mappings=${structStats.calls} ties=${structStats.ties} familyJoins=${structStats.family} ms=${structStats.ms.toFixed(1)} symLookups=${structStats.symCalls} symMs=${structStats.symMs.toFixed(1)} sigs=${structStats.sigs} sigMs=${structStats.sigMs.toFixed(1)}`));
}
const STRUCT_TIE_ON = process.env["SCRIPTC_STRUCT_TIE"] !== "off";
const STRUCT_MIN_DEPTH = 9;
/** SCRIPTC_STRUCT_ARGS=ignore compares a family occurrence as its bare marker (the weak form this file started with). It exists only
 * so tests/structural-tie.test.ts can show the weak form merging shapes that differ; nothing else sets it. */
const structIgnoreArgs = (): boolean => process.env["SCRIPTC_STRUCT_ARGS"] === "ignore";

interface StructTools {
  symOf(x: ts.Type): ts.Symbol | undefined;
  /** The exact signature of `x` for the family, or null when the facade cannot name a member's type. */
  sig(x: ts.Type): string | null;
}

/** `family` is every generic symbol that nests in the walk (a mutually recursive pair such as `Filter` and `RootFilterOperators`
 * is one family): an occurrence of any of them inside a member compares as that symbol's marker, whatever its argument. */
let structSymSeq = 0;
const structSymIds = new WeakMap<ts.Symbol, number>();
function structSymId(s: ts.Symbol): number {
  let id = structSymIds.get(s);
  if (id === undefined) { id = ++structSymSeq; structSymIds.set(s, id); }
  return id;
}

function structTools(family: readonly ts.Symbol[], ctx: TypeMapperCtx): StructTools {
  const { checker } = ctx;
  const famKey = family.map(structSymId).join(",");
  let sigCache = ctx.shapes.structSigs.get(famKey);
  if (sigCache === undefined) ctx.shapes.structSigs.set(famKey, (sigCache = new Map()));

  const symOf = (x: ts.Type): ts.Symbol | undefined => x.getAliasSymbol() ?? x.getSymbol();
  const idOf = (x: ts.Type): number | undefined => (x as unknown as { id?: number }).id;
  const marker = new Map<ts.Symbol, string>();
  family.forEach((s, i) => marker.set(s, "#" + i));
  let unknown = false;
  /** The first self-instantiation of a type whose signature is cached (the probe follows it). */

  /** The type arguments of a family occurrence: an alias's, or an interface/class reference's. */
  const argsOf = (x: ts.Type): readonly ts.Type[] => {
    const al = x.getAliasTypeArguments();
    if (al !== undefined && al.length > 0) return al;
    return (x.flags & ts.TypeFlags.Object) !== 0 && ((x as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
      ? checker.getTypeArguments(x as ts.TypeReference)
      : [];
  };
  /** A type compared by what it IS: a leaf by its checker id, anything with members by those members (names, optionality, member
   * types, index signatures), recursively. Two arguments that are different types with the same members are the same here - that
   * is the point: `WithId<WithId<Document>>` and `WithId<Document>` are one shape - while `string` and `number`, or `T[]` and
   * `T[][]`, are not. */
  const canonStruct = (x: ts.Type, depth: number): string => {
    if (depth > 6) { unknown = true; return "?"; }
    const own = symOf(x);
    if (own !== undefined && marker.has(own)) return canon(x, depth);
    // An intersection is compared by the members it resolves to, not by its constituents: `WithId<WithId<T>>` is `T & {_id} & {_id}`
    // in the checker and one set of members in the program.
    if (x.isUnionType() || checker.isArrayType(x)) return canon(x, depth);
    if ((x.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) === 0) return canon(x, depth);
    if (checker.getCallSignatures(x).length > 0 || checker.getConstructSignatures(x).length > 0) return canon(x, depth);
    const props = [...checker.getPropertiesOfType(x)].sort((a, c) => (a.name < c.name ? -1 : a.name > c.name ? 1 : 0));
    const parts = props.map((pr) => `${pr.name}${(pr.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : ""}:${canon(checker.getTypeOfSymbol(pr), depth + 1)}`);
    for (const info of checker.getIndexInfosOfType(x)) parts.push(`[${canon(info.keyType, depth + 1)}]:${canon(info.valueType, depth + 1)}`);
    return "O{" + parts.join(";") + "}";
  };
  const canon = (x: ts.Type, depth: number): string => {
    const own = symOf(x);
    const mk = own === undefined ? undefined : marker.get(own);
    if (mk !== undefined) {
      if (structIgnoreArgs()) return mk;
      if (depth > 6) { unknown = true; return "?"; }
      // The occurrence's ARGUMENTS stay part of what it is: two members naming `B<string>` and `B<number>` are different members.
      const args = argsOf(x).map((a) => canonStruct(a, depth + 1)).join(",");
      return `${mk}<${args}>`;
    }
    if (depth > 6) { unknown = true; return "?"; }
    if (x.isUnionType()) return "U(" + ts.constituentTypes(x).map((c) => canon(c, depth + 1)).sort().join("|") + ")";
    if (x.isIntersectionType()) return "I(" + ts.constituentTypes(x).map((c) => canon(c, depth + 1)).sort().join("&") + ")";
    if (checker.isArrayType(x)) {
      const el = checker.getTypeArguments(x as ts.TypeReference)[0];
      if (el === undefined) { unknown = true; return "?"; }
      return "A(" + canon(el, depth + 1) + ")";
    }
    // A function type: its parameter and return types, structurally. The `this` type is not part of a compiled signature, so a
    // member like `$where?: (this: TSchema) => boolean` is the same function at every level.
    const sigs = checker.getCallSignatures(x);
    if (sigs.length === 1 && checker.getPropertiesOfType(x).length === 0) {
      const sg = sigs[0]!;
      const ps = sg.getParameters().map((p) => canon(checker.getTypeOfSymbol(p), depth + 1));
      return "F(" + ps.join(",") + ")=>" + canon(checker.getReturnTypeOfSignature(sg), depth + 1);
    }
    // An ANONYMOUS or MAPPED object type is a bag of members, not a name: its checker id differs per instantiation while its members
    // do not (`{ [P in keyof WithId<T>]?: Condition<...> }` at two levels). Named types (classes, interfaces) keep identity.
    if ((x.flags & ts.TypeFlags.Object) !== 0 && ((x as ts.ObjectType).objectFlags & (ts.ObjectFlags.Mapped | ts.ObjectFlags.Anonymous)) !== 0 &&
        checker.getConstructSignatures(x).length === 0) {
      return canonStruct(x, depth + 1);
    }
    const id = idOf(x);
    if (id === undefined) { unknown = true; return "?"; }
    return "t" + id;
  };
  /** A family instance IS its symbol applied to its arguments: two instances of one symbol whose arguments are structurally the
   * same are the same type, whatever their checker ids, because every member is that argument pushed through the declaration.
   * So the signature is the symbol and its arguments, compared by the members THEY resolve to; the instance's own (large,
   * lazily resolved) member list is never enumerated. No arguments, no signature: a generic with none cannot grow. */
  const sig = (x: ts.Type): string | null => {
    const hit = sigCache!.get(x);
    if (hit !== undefined) return hit;
    const own = symOf(x);
    const mk = own === undefined ? undefined : marker.get(own);
    let out: string | null = null;
    if (mk !== undefined) {
      if (structIgnoreArgs()) out = mk;
      else {
        const args = argsOf(x);
        if (args.length > 0) {
          unknown = false;
          const parts = args.map((a) => canonStruct(a, 1));
          out = unknown ? null : `${mk}<${parts.join(",")}>`;
        }
      }
    }
    sigCache!.set(x, out);
    return out;
  };
  return { symOf, sig };
}

/** The run of nested frames `T` closes: the outermost frame (target) and the rest (fold), or null.
 *
 * A generic whose members name another instantiation of itself with a deeper argument (`Filter<T>` -> `$and: Filter<WithId<T>>[]`,
 * through the pair `Filter`/`RootFilterOperators`) never repeats a checker type: each level is a new one, so the identity-keyed knot
 * (shapes.inProgress) never closes and the walk runs to the depth cap. The levels are ONE shape when their arguments are the same.
 *
 * Conservative on purpose, and exact:
 *  - only the SAME generic symbol, in a run of at least three nested frames, once the walk is STRUCT_MIN_DEPTH deep;
 *  - a level's signature is its symbol applied to its arguments, each argument compared by the members it resolves to (names,
 *    optionality, member types, index signatures, recursively; occurrences of the family inside carry their own arguments, and
 *    function types compare by parameter and return types). Never assignability: `{ _id: ObjectId }` and `{ _id: any }` are
 *    mutually assignable and different shapes, and `B<string>` and `B<number>` are different arguments. Equal arguments mean an
 *    equal instance, because every member is the argument pushed through the declaration; so a conditional type that changes the
 *    members at any depth cannot be tied (its argument differs at that depth too) and no horizon is needed;
 *  - anything the facade cannot name, or that nests deeper than the comparison depth, answers null (no tie, the walk refuses at
 *    the depth cap as before). A generic with no arguments has no signature. */
function structuralAncestorOf(
  t: ts.Type,
  inProgress: ReadonlySet<ts.Type>,
  ctx: TypeMapperCtx,
): { target: ts.Type; fold: ts.Type[]; sym: ts.Symbol; sig: string; family: ts.Symbol[] } | null {
  const symOf = (x: ts.Type): ts.Symbol | undefined => x.getAliasSymbol() ?? x.getSymbol();
  const sym = symOf(t);
  if (sym === undefined) return null;
  // A chain of three nested levels is never shallower than this: the gate costs an integer compare on the other mappings.
  if (mapTypeDepth < STRUCT_MIN_DEPTH) return null;
  const counts = new Map<ts.Symbol, number>();
  for (const a of inProgress) {
    const s = symOf(a);
    if (s !== undefined) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  if ((counts.get(sym) ?? 0) < 3) return null;
  // The family: every symbol nested three deep or more (the mutually recursive partners of `sym`), in a deterministic order.
  const family = [...counts.entries()].filter(([, n]) => n >= 3).map(([s]) => s);
  if (!family.includes(sym)) family.push(sym);
  family.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const tools = structTools(family, ctx);
  const same: ts.Type[] = [];
  for (const a of inProgress) if (symOf(a) === sym) same.push(a);
  const mine = tools.sig(t);
  if (mine === null) {
    if (process.env["SCRIPTC_MAP_TRACE"]) mapTrace(`STRUCTNO ${ctx.checker.typeToString(t).slice(0, 50)} nested=${same.length} -> probe/sig unproven`);
    return null;
  }
  let from = same.length;
  while (from > 0) {
    const s = tools.sig(same[from - 1]!);
    if (s === null) return null;
    if (s !== mine) break;
    from--;
  }
  const run = same.slice(from);
  if (run.length < 3) return null;
  return { target: run[0]!, fold: run.slice(1), sym, sig: mine, family };
}

/** A type mapped on its own that belongs to a family already proven (structFamilies): that family's outermost frame, or null. */
function structFamilyOf(t: ts.Type, ctx: TypeMapperCtx): ts.Type | null {
  if (ctx.shapes.structFamilies.size === 0) return null;
  const ts0 = structStats.on ? performance.now() : 0;
  const sym = t.getAliasSymbol() ?? t.getSymbol();
  if (structStats.on) { structStats.symMs += performance.now() - ts0; structStats.symCalls++; }
  if (sym === undefined) return null;
  const fams = ctx.shapes.structFamilies.get(sym);
  if (fams === undefined) return null;
  const tools = structTools(fams[0]!.family, ctx);
  // One signature first: the horizon walk is only worth its cost for a type that already looks like a member of a proven family.
  const first = tools.sig(t);
  if (first === null || !fams.some((f) => f.sig === first)) return null;
  const mine = tools.sig(t);
  if (mine === null) return null;
  for (const f of fams) if (f.sig === mine) return f.target;
  return null;
}

/** `{ level: Lvl } & ReadConcern`: a class instance narrowed by a plain object type that only restates (a subtype of) members the class
 * already has. The values of the intersection are exactly the instances of the class, so it is the class: every member the plain
 * part names exists on the class and maps to the SAME IR type (the narrowing lives in the checker's literal types alone). Anything
 * else - an extra member, a member of another IR type, two classes - is not this rule and keeps its refusal. */
function mapClassNarrowing(widened: ts.Type, ctx: TypeMapperCtx): IrType | null {
  if (!widened.isIntersectionType()) return null;
  const { checker } = ctx;
  const parts = ts.constituentTypes(widened);
  let cls: IrType | null = null;
  let clsTs: ts.Type | undefined;
  const plain: ts.Type[] = [];
  let prim: ts.Type | undefined;
  const PRIM = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike;
  for (const p of parts) {
    if ((p.flags & PRIM) !== 0) {
      if (prim !== undefined) return null;
      prim = p;
      continue;
    }
    const sym = p.getSymbol();
    const isClass = sym !== undefined && (sym.flags & ts.SymbolFlags.Class) !== 0 && (p.flags & ts.TypeFlags.Object) !== 0;
    if (isClass) {
      if (clsTs !== undefined) return null;
      const m = mapType(p, ctx);
      if (m === null || m.kind !== "object") return null;
      cls = m;
      clsTs = p;
    } else if ((p.flags & ts.TypeFlags.Object) !== 0 && checker.getCallSignatures(p).length === 0 &&
        checker.getConstructSignatures(p).length === 0 && checker.getIndexInfosOfType(p).length === 0) {
      plain.push(p);
    } else return null;
  }
  // A PRIMITIVE intersected with a class instance (`"local" & ReadConcern`, an arm of the distribution of `(Level | Cfg) & Cfg`): at run
  // time the value is the primitive - a primitive cannot carry the class's members - so the arm is the primitive's own arm. A cast
  // that puts `"local"` there flows exactly as in Node, instead of trapping where Node answers.
  if (prim !== undefined) return cls !== null && plain.length === 0 ? mapType(prim, ctx) : null;
  if (cls === null || clsTs === undefined || plain.length === 0) return null;
  for (const pl of plain) {
    for (const prop of checker.getPropertiesOfType(pl)) {
      const onClass = checker.getPropertyOfType(clsTs, prop.name);
      if (onClass === undefined) return null;
      const a = mapType(checker.getTypeOfSymbol(prop), ctx);
      const c = mapType(checker.getTypeOfSymbol(onClass), ctx);
      if (a === null || c === null || !typeEquals(a, c)) return null;
    }
  }
  return cls;
}

function mapRecordType(widened: ts.Type, ctx: TypeMapperCtx): IrType | null {
  const { shapes } = ctx;
  // A type whose recursive shape already finalized answers its id straight
  // off the registry (identity is per checker type; remapping would walk
  // the same members to the same answer).
  const knownRecursive = shapes.recursiveShapeFor(widened);
  if (knownRecursive !== undefined) return { kind: "record", shapeId: knownRecursive };
  // A BACK-REFERENCE to a shape currently being mapped (`interface
  // TreeNode { label: string; children: TreeNode[] }` reaching TreeNode
  // through its own field walk — directly or through arrays, unions,
  // optionals, Maps): the recursive knot. Answer a NAMED RECURSIVE SHAPE —
  // a placeholder shape-table entry whose fields fill in when the outer
  // frame completes (finalizeRecursive below). Backends represent records
  // as heap references, so the self-reference is an ordinary pointer.
  if (shapes.inProgress.has(widened)) {
    return { kind: "record", shapeId: shapes.recursiveRef(widened) };
  }
  // A STRUCTURAL back-reference: an instantiation of a generic that is already nested in the walk, and whose members are exactly an
  // ancestor's (structuralAncestorOf). It is that ancestor's shape, so the knot closes there instead of at the depth cap.
  {
    const t0 = structStats.on ? performance.now() : 0;
    const member = STRUCT_TIE_ON ? structFamilyOf(widened, ctx) : null;
    if (member !== null) {
      if (structStats.on) { structStats.ms += performance.now() - t0; structStats.family++; }
      return { kind: "record", shapeId: shapes.recursiveRef(member) };
    }
    const tied = STRUCT_TIE_ON ? structuralAncestorOf(widened, shapes.inProgress, ctx) : null;
    if (structStats.on) { structStats.ms += performance.now() - t0; structStats.calls++; if (tied !== null) structStats.ties++; }
    if (tied !== null) {
      mapTrace(`STRUCTTIE ${ctx.checker.typeToString(widened).slice(0, 60)} -> ${ctx.checker.typeToString(tied.target).slice(0, 40)}`);
      // Every level of the run is this shape: the frames still running complete as the target's placeholder.
      for (const f of tied.fold) shapes.structFold.set(f, tied.target);
      const fam = shapes.structFamilies.get(tied.sym) ?? [];
      if (!fam.some((x) => x.sig === tied.sig)) fam.push({ sig: tied.sig, target: tied.target, family: tied.family });
      shapes.structFamilies.set(tied.sym, fam);
      return { kind: "record", shapeId: shapes.recursiveRef(tied.target) };
    }
  }
  shapes.inProgress.add(widened);
  const sensitivityAtEntry = contextResolutions;
  try {
    const inner = mapRecordTypeInner(widened, ctx);
    const widenedSym0 = widened.getSymbol();
    const foldedInto = shapes.structFold.get(widened);
    if (foldedInto !== undefined) {
      shapes.structFold.delete(widened);
      // A level of a proven run: the shape its fields describe IS the run's outermost shape (equal signatures), which finalizes
      // with the outermost frame. Nothing minted for this type stands on its own.
      if (inner === null) return null;
      return { kind: "record", shapeId: shapes.recursiveRef(foldedInto) };
    }
    if (inner === null) {
      if (process.env["SCRIPTC_DOORS"] !== undefined && shapes.recursivePending(widened)) console.error("[doors] saiu por inner===null");
      // A back-reference minted a placeholder for this type while its frame ran;
      // the frame failed, so nothing will complete it. Poison it: a reference that
      // leaked into a memoised sub-result is refused by name at module assembly.
      if (shapes.recursivePending(widened)) shapes.poisonPendingShape(widened, ctx.checker.typeToString(widened));
      return null;
    } // a pending placeholder, if minted, stays unfinalized (prunes as unreachable)
    if (!("fields" in inner)) {
      // A whole-type answer (the jsval/dyn absorbs, the header-family
      // canonical shape). If a back-reference minted a placeholder for
      // this very type meanwhile, the two answers disagree — fence rather
      // than leave references to a shape that is not this type's mapping.
      if (shapes.recursivePending(widened) && inner.kind !== "jsval" && inner.kind !== "dyn") {
        shapes.poisonPendingShape(widened, ctx.checker.typeToString(widened));
        return null;
      }
      return inner;
    }
    if (shapes.recursivePending(widened)) {
      // The knot closed through this shape. Context-sensitive frames
      // (generic type parameters, mixin instantiations) cannot intern by
      // checker-type identity — fence recursive generic-open shapes.
      if (contextResolutions !== sensitivityAtEntry) {
        if (inner.sensitiveMembers !== undefined) {
          knotSensitiveMembers.set(widened, inner.sensitiveMembers);
          mapTrace(`KNOT ${ctx.checker.typeToString(widened).slice(0, 60)} -> context-sensitive through ${inner.sensitiveMembers.join(", ")}`);
        }
        // The frame refuses to cache by ts.Type identity, but `inner.fields`
        // are its REAL, fully-mapped fields and a back-reference already took
        // the placeholder. Fill it before refusing — the union frame does
        // exactly this. Leaving it empty strands a fieldless record in
        // whatever holds it.
        if (process.env["SCRIPTC_DOORS"] !== undefined) console.error("[doors] saiu pela SENSIVEL (finalizou)");
        shapes.finalizeRecursive(widened, inner.fields, inner.indexValue, inner.declaredOrder, inner.keyOrder);
        return null;
      }
      const recId = shapes.finalizeRecursive(widened, inner.fields, inner.indexValue, inner.declaredOrder, inner.keyOrder);
      if (widenedSym0 !== undefined && (widenedSym0.flags & ts.SymbolFlags.Interface) !== 0) {
        const keys = shapes.interfaceKeys.get(recId) ?? new Set<string>();
        keys.add(interfaceKeyOf(widenedSym0, ctx));
        shapes.interfaceKeys.set(recId, keys);
      }
      return { kind: "record", shapeId: recId };
    }
    {
      const id = shapes.intern(inner.fields, false, inner.indexValue, inner.declaredOrder, undefined, inner.keyOrder);
      if (widenedSym0 !== undefined && (widenedSym0.flags & ts.SymbolFlags.Interface) !== 0) {
        const keys = shapes.interfaceKeys.get(id) ?? new Set<string>();
        keys.add(interfaceKeyOf(widenedSym0, ctx));
        shapes.interfaceKeys.set(id, keys);
      }
      if (process.env["SCRIPTC_ORDER_WHY"] !== undefined) {
        const f = inner.fields.find((x) => x.name === "indexParts");
        if (f) {
          console.error(
            `ORDER rec#${id} ${ctx.checker.typeToString(widened).slice(0, 60)}` +
            ` indexParts=${typeKey(f.type).slice(0, 90)}` +
            ` rest=${String(ctx.restTupleFromErasure)} idxU=${String(ctx.indexUnionOk)}` +
            ` rtp=${ctx.resolveTypeParam !== undefined}`,
          );
        }
      }
      return { kind: "record", shapeId: id };
    }
  } finally {
    shapes.inProgress.delete(widened);
  }
}

/** Why a composite REFUSED, one line per level, under SCRIPTC_MAP_TRACE.
 *
 * A diagnostic names the outermost type that failed and the member it blames,
 * and stops there — the member's own reason is another mapType frame, and the
 * chain behind a real dependency runs deep (a client option to a store to a
 * sub-store to one method's callback return). Tracing it by hand cost whole
 * rounds; the trace prints the whole chain from one build, and reading it
 * bottom-up lands on the LEAF, which is the only level worth fixing.
 *
 * Diagnostics stay silent about it: this is a compiler-development facility,
 * not something to widen a user-facing message with. */
/** SCRIPTC_ISECT_WHY — one line per REFUSED intersection, naming every
 * constituent and the answer each one gets on its own. Measurement only:
 * the question "how many distinct shapes are behind the intersection
 * fence, and do they share a form" cannot be answered from the diagnostic,
 * which names only the outermost type. */
let isectWhyBusy = false;
function isectWhy(t: ts.UnionOrIntersectionType, ctx: TypeMapperCtx): void {
  if (isectWhyBusy) return;
  isectWhyBusy = true;
  try {
    const { checker } = ctx;
    const parts = ts.constituentTypes(t).map((p) => {
      const sym = p.getSymbol();
      const decls = sym ? checker.declarationsOf(sym) : [];
      const kind =
        sym === undefined ? "anon"
          : sym.flags & ts.SymbolFlags.Class ? "class"
          : sym.flags & ts.SymbolFlags.Interface ? "iface"
          : sym.flags & ts.SymbolFlags.TypeAlias ? "alias"
          : "other";
      const dfile = decls.some((d) => d.getSourceFile().isDeclarationFile) ? "dts" : "src";
      const twin = decls.some((d) => ctx.declFileHasCompiledImpl?.(d.getSourceFile()) === true) ? "+impl" : "";
      const m = mapType(p, ctx);
      const dataOnly = isDataOnlyDeclFileClassInstance(p, checker, ctx);
      return `${checker.typeToString(p)}[${kind}/${dfile}${twin}` +
        `/props=${checker.getPropertiesOfType(p).length}` +
        `/call=${checker.getCallSignatures(p).length}` +
        `/ctor=${checker.getConstructSignatures(p).length}` +
        `/dataOnlyClass=${dataOnly}` +
        `/maps=${m === null ? "null" : m.kind}]`;
    });
    console.error(
      `ISECTWHY ${checker.typeToString(t).slice(0, 120)}` +
      ` || provOk=${recordProvenanceOk(t, checker, ctx)}` +
      ` || idx=${checker.getIndexInfosOfType(t).map((i) => `[${checker.typeToString(i.keyType)}]:${checker.typeToString(i.valueType)}`).join(",")}` +
      ` || dyn=${ctx.dynamic === true} spec=${ctx.speculative === true}` +
      ` || ${parts.join(" & ")}`,
    );
  } catch (e) {
    console.error(`ISECTWHY <threw> ${String(e).slice(0, 120)}`);
  } finally {
    isectWhyBusy = false;
  }
}

function mapTrace(message: string): void {
  if (!process.env.SCRIPTC_MAP_TRACE) return;
  // INDENTED BY FRAME DEPTH. Failures print leaf-first as the stack
  // unwinds, so in a flat list two adjacent lines look like cause and
  // effect whether or not they belong to the same chain — and reading them
  // that way sends the hunt after the wrong leaf. With the indent the
  // relation is visible instead of inferred: a DEEPER line is the cause of
  // the shallower one that follows it, and a shallower line that follows
  // nothing deeper failed on its own.
  console.error(`MAPFAIL ${"  ".repeat(Math.max(0, mapTypeDepth))}${message}`);
}

/** A mapped-type alias the checker kept SYMBOLIC because a type parameter
 * inside it is still abstract: `Record<B, V>` under an open `B` publishes no
 * index signature and no properties, so the ordinary record walk sees an
 * empty object and refuses. Inside a monomorphized body the binding says
 * what B is, but substitution lives in the checker and its API exposes no
 * way to perform it (getBaseConstraintOfType widens a bare parameter, not a
 * reference CARRYING one) — so the shape is read off the ALIAS instead.
 *
 * Only two aliases, both stdlib, both erasure at the IR level:
 *   - `Readonly<T>` — readonly-ness has no IR, so this is T.
 *   - `Record<K, V>` with K bound to string or number — exactly the
 *     index-signature domain the hybrid shape already compiles.
 * Anything else answers undefined and takes the ordinary path.
 *
 * Gated on the object being symbolic (no properties, no index infos, no
 * signatures): a RESOLVED `Record<"a", V>` still walks its real members, so
 * this never displaces an answer the checker was able to give. */
/** What the recovery found: the store's value type, and whether the
 * literal's DECLARED members have to ride that store instead of taking
 * struct slots (`fold`) because a named property sits AFTER a spread and
 * only an insertion-ordered store can spell JS's key order there. */
type SpreadErasedIndex = { value: IrType; fold: boolean };

/** True when every arm of the MEMBER type is an arm of the index-signature
 * slot: the test that lets a folded member ride the store. The value
 * stored is a slot-typed union carrying the member's own arm, and the
 * read narrows back exactly as a canonicalized header member does. */
function fitsWithinSlot(member: IrType, slot: IrType, ctx: TypeMapperCtx): boolean {
  if (slot.kind !== "union") return false;
  const slotArms = ctx.unions.get(slot.unionId)?.arms;
  if (!slotArms) return false;
  const memberArms = member.kind === "union" ? ctx.unions.get(member.unionId)?.arms : [member];
  if (!memberArms) return false;
  return memberArms.every((a) => slotArms.some((b) => typeEquals(a, b)));
}

/** The index signature tsc ERASED when it inferred an object literal's
 * type, or undefined when nothing was erased (the ordinary path).
 *
 * `{ jid, ...groupAttrs }` over `Record<string, string>` infers as
 * `{ jid: string }`: tsc keeps the named members and drops the source's
 * signature. The compiled record then has no overflow store, so a merge
 * into it can only DROP the source's runtime keys — the silent wrong
 * answer the spread desugar fences on today. Reading the signature back
 * off the literal's own spread sources restores the store, and with it
 * the ability to compile the right answer.
 *
 * ONLY for types inferred from object literals. A declared type means what
 * it says: the drop is divergence 68 there, the shape's identity is
 * published, and widening it would invent a store the author never wrote.
 *
 * Answers undefined — leaving today's mapping byte-for-byte unchanged —
 * whenever any condition fails, so this can never take away an answer. */
function spreadErasedIndexValue(
  widened: ts.Type,
  ctx: TypeMapperCtx,
): SpreadErasedIndex | undefined {
  const { checker } = ctx;
  const sym = widened.getSymbol();
  if (!sym) return undefined;
  const decls = checker.declarationsOf(sym);
  // Every declaration an object literal: this is a type tsc INFERRED from
  // literal syntax, never one the program declared under a name.
  if (decls.length === 0 || !decls.every((d) => ts.isObjectLiteralExpression(d))) return undefined;
  let value: IrType | null = null;
  let sawSpread = false;
  /** At least one spread source PUBLISHES a string/number signature —
   * the whole reason to recover anything. Without one the literal is an
   * ordinary spread the desugar handles, and the recovery must stay out
   * of its way. */
  let sawIndexSource = false;
  /** The sources cannot agree on ONE narrow slot: a fixed-shape source
   * beside a keyed one, two signatures with different value types, or a
   * declared member that is no arm of either. The store then holds the
   * checked-dynamic value type, which holds all of them. */
  let widenToDyn = false;
  let fold = false;
  for (const decl of decls as ts.ObjectLiteralExpression[]) {
    // KEY ORDER decides whether the recovered store can answer at all.
    // A hybrid record enumerates DECLARED fields (in declared order) and
    // THEN its overflow — the documented canonical-then-overflow order.
    // JS enumerates by INSERTION, so the two agree exactly while every
    // spread sits AFTER every named property: `{ jid, ...attrs }` is
    // jid-then-attrs both ways. `{ ...attrs, jid }` is not — JS says
    // `zeta,alpha,jid` and the struct can only say `jid,zeta,alpha`.
    // Recovering there would trade a LOUD fence for a silently reordered
    // object, so the recovery there does NOT keep the struct slots: it
    // FOLDS every declared member into the store as well, and the shape
    // becomes a PURE index-signature record. The store is insertion-
    // ordered and overwrites in place, exactly like a JS object's own key
    // list, so `{ ...attrs, id }` enumerates attrs's keys in their order
    // with `id` at whichever position JS puts it — the one arrangement a
    // declared-then-overflow struct can never spell. `fold` is what the
    // caller checks; the hybrid (named-props-first) shape is unchanged.
    const firstSpread = decl.properties.findIndex((p) => ts.isSpreadAssignment(p));
    if (firstSpread >= 0 && !decl.properties.slice(firstSpread).every((p) => ts.isSpreadAssignment(p))) {
      fold = true;
    }
    for (const prop of decl.properties) {
      if (!ts.isSpreadAssignment(prop)) continue;
      sawSpread = true;
      // A spread source with NO signature erased nothing of its own, but
      // it contributes keys this shape would claim to store, and its
      // fields may not fit the slot the keyed source offers. That used to
      // refuse the whole recovery — which is what kept zapo's
      // appstate-mutation rows refused after everything else answered:
      // `{ schema, operation, ...indexArgs, ...base }` mixes a
      // `Record<string, string|boolean|null>` with a fixed `as const`
      // object carrying `version: number`. The honest answer is not
      // "refuse" and not "claim a slot one source cannot fill": it is a
      // store whose value type holds EVERY contributor, and the checked-
      // dynamic one does. The source's own members are already merged
      // into `widened`'s properties, so they are checked below with the
      // literal's own.
      const srcT = checker.getTypeAtLocation(prop.expression);
      const srcImplicit = implicitLiteralIndex(srcT, ctx);
      const srcInfos = checker.getIndexInfosOfType(srcT);
      if (srcInfos.length === 0) {
        widenToDyn = true;
        continue;
      }
      for (const info of srcInfos) {
        if (
          !(info.keyType.flags & ts.TypeFlags.String) &&
          !(info.keyType.flags & ts.TypeFlags.Number)
        ) {
          return undefined;
        }
        const iv = srcImplicit ? mapType(info.valueType, ctx) : mapIndexSignatureValue(info.valueType, ctx);
        if (!iv || !isSupportedIndexValue(iv)) return undefined;
        sawIndexSource = true;
        // Two signatures that disagree have no common narrow slot; the
        // widened one holds both.
        if (value !== null && !typeEquals(value, iv)) widenToDyn = true;
        else value = iv;
      }
    }
  }
  if (!sawSpread || !sawIndexSource || value === null) return undefined;
  // A DECLARED member that only fits the slot as a SUBSET forces the FOLD.
  //
  // The member loop below asks two different questions of the two shapes
  // this recovery can produce. The HYBRID keeps a struct slot per declared
  // member, so a keyed read that COLLIDES with a declared name has to come
  // back out of that slot at the signature's own type -- which is why the
  // hybrid demands exact equality. The FOLD has no struct slots at all:
  // every member rides the insertion-ordered store, and a member whose type
  // is a SUBSET of the slot reads back through the same narrowing the
  // header family already uses (fieldTarget's canonicalized()).
  //
  // Those are two answers to "can this member live here", and the
  // arrangement of the literal was deciding which one got asked. A literal
  // whose spreads all sit LAST took the hybrid question and was REFUSED for
  // a member the fold would have taken without complaint -- zapo's
  // appstate-mutation rows exactly: `{ schema, operation, ...indexArgs }`,
  // where `schema: string` is one arm of the `string | boolean | null` slot
  // `indexArgs` publishes and the literal is not the least bit ambiguous.
  //
  // So when a member only fits as a subset, take the shape that can hold
  // it. The fold is order-correct for EVERY arrangement (its store is
  // insertion-ordered, which is what a JS object's key list is); the hybrid
  // is the narrower spelling that happens to be available when the spreads
  // are last. Nothing that maps today can move: a member reaching this test
  // fails `typeEquals` and so made the loop below `return undefined` -- the
  // recovery declined the literal outright, and the desugar fenced at the
  // spread. The fold's own guards (accessor, array-index-like name) are
  // enforced by that same loop, now that `fold` is decided before it runs.
  if (!fold && !widenToDyn) {
    for (const p of checker.getPropertiesOfType(widened)) {
      const pt = mapType(checker.getTypeOfSymbol(p), ctx);
      if (!pt) return undefined;
      if (!typeEquals(pt, value) && fitsWithinSlot(pt, value, ctx)) {
        fold = true;
        break;
      }
    }
  }
  // A DECLARED member that is no arm of the sources' slot widens too. It
  // is the same question the loop above asks, with the third answer
  // spelled out: exactly -> the hybrid keeps a struct slot; as a SUBSET
  // -> only the fold can hold it; NOT AT ALL -> nothing the sources offer
  // can, so widen. Before this the third answer was `return undefined`,
  // and the literal refused at its spread.
  if (!widenToDyn) {
    for (const p of checker.getPropertiesOfType(widened)) {
      const pt = mapType(checker.getTypeOfSymbol(p), ctx);
      if (!pt) return undefined;
      if (!typeEquals(pt, value) && !fitsWithinSlot(pt, value, ctx)) {
        widenToDyn = true;
        break;
      }
    }
  }
  if (widenToDyn) {
    // The WIDENED store is a checked-dynamic one, and it FOLDS: a member
    // whose home is the store has no struct slot to keep. Every
    // contributor must be able to enter the tree — the same
    // canConvertToDyn domain the dynFrom conversion uses everywhere else
    // — or the recovery declines and the literal keeps the fence it has
    // today.
    const getRecord = (id: string): IrRecordShape | undefined => ctx.shapes.get(id);
    const getUnion = (id: string): IrUnionDef | undefined => ctx.unions.get(id);
    if (!canConvertToDyn(value, getRecord, getUnion)) return undefined;
    for (const p of checker.getPropertiesOfType(widened)) {
      const pt = mapType(checker.getTypeOfSymbol(p), ctx);
      if (!pt || !canConvertToDyn(pt, getRecord, getUnion)) return undefined;
    }
    value = DYN;
    fold = true;
  }
  // Every DECLARED member must fit the recovered slot. A member the
  // overflow could not hold would make the shape claim a uniform value
  // type it does not have — and every undeclared key read would answer at
  // a type the struct cannot produce. The FOLDING shape needs it twice
  // over: there the member's only home IS the store.
  for (const p of checker.getPropertiesOfType(widened)) {
    if (fold) {
      // An ACCESSOR member has no data slot to fold (its value is a call),
      // and an ARRAY-INDEX-like name would have to enumerate FIRST across
      // the whole object while the store can only place it where it was
      // written — the same rule overflowShapeKeysDenied encodes.
      if (p.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) return undefined;
      if (p.name.startsWith("%") || isArrayIndexKey(p.name)) return undefined;
    }
    const pt = mapType(checker.getTypeOfSymbol(p), ctx);
    if (!pt) return undefined;
    // The FOLDING shape stores the member IN the slot, so a member whose
    // type is a SUBSET of a union slot rides it as an arm and reads back
    // through the same narrowing the header family already uses
    // (fieldTarget's canonicalized()). The hybrid keeps exact
    // equality: there the member has a struct slot of its own, and the
    // merge helper stores declared names RAW.
    // The WIDENED store admits every member the dynFrom conversion
    // admits — checked just above, and re-stated here because this loop
    // is the one gate the two shapes share.
    if (
      !typeEquals(pt, value) &&
      !(fold && fitsWithinSlot(pt, value, ctx)) &&
      !(fold && value.kind === "dyn" && canConvertToDyn(pt, (id) => ctx.shapes.get(id), (id) => ctx.unions.get(id)))
    ) {
      return undefined;
    }
  }
  if (process.env["SCRIPTC_SPREADIX_WHY"] !== undefined) {
    console.error(`SPREADIX-RECOVER ${checker.typeToString(widened)} idx=${typeKey(value)} fold=${String(fold)}`);
  }
  return { value, fold };
}

function mapSymbolicMappedAlias(
  widened: ts.Type,
  ctx: TypeMapperCtx,
): IrType | null | undefined {
  const { checker } = ctx;
  if (!ctx.resolveTypeParam) return undefined;
  const alias = widened.getAliasSymbol();
  if (!alias) return undefined;
  const aliasDecls = checker.declarationsOf(alias);
  if (aliasDecls.length === 0 || !aliasDecls.every((d) => ctx.isStdlibFile(d.getSourceFile()))) {
    return undefined;
  }
  if (
    checker.getPropertiesOfType(widened).length > 0 ||
    checker.getIndexInfosOfType(widened).length > 0 ||
    checker.getCallSignatures(widened).length > 0 ||
    checker.getConstructSignatures(widened).length > 0
  ) {
    return undefined;
  }
  const args = widened.getAliasTypeArguments();
  if (alias.name === "Readonly" && args.length === 1 && args[0]) {
    return mapType(args[0], ctx);
  }
  if (alias.name !== "Record" || args.length !== 2) return undefined;
  const [keyT, valueT] = args;
  if (!keyT || !valueT || (keyT.flags & ts.TypeFlags.TypeParameter) === 0) return undefined;
  // The binding must be the BROAD domain, read at the checker level. An IR
  // binding is not enough: mapType widens a literal to string, but a
  // literal-bound instantiation is one the checker resolves on its own —
  // `Record<"sqlite", V>` is a record with a `sqlite` FIELD, and the caller's
  // ABI carries exactly that. Answering an index shape there would hand the
  // body a receiver shaped unlike its own slot.
  const keyTs = ctx.resolveTypeParamTs?.(keyT);
  if (!keyTs || (keyTs.flags & (ts.TypeFlags.String | ts.TypeFlags.Number)) === 0) return undefined;
  const keyIr = ctx.resolveTypeParam(keyT);
  if (!keyIr || (keyIr.kind !== "string" && keyIr.kind !== "f64")) return undefined;
  const indexValue = mapIndexSignatureValue(valueT, ctx);
  if (indexValue?.kind === "jsval") return JSVAL;
  if (!indexValue || !isSupportedIndexValue(indexValue)) {
    mapTrace(`INDEXVALUE ${checker.typeToString(valueT).slice(0, 60)}`);
    return null;
  }
  return { kind: "record", shapeId: ctx.shapes.intern([], false, indexValue) };
}

/** The ARRAY a `.d.ts`-declared TUPLE field is actually built as, or null.
 *
 * A generated module ships types in `X.d.ts` and values in `X.js`, and when
 * this build compiles the twin (declFileHasCompiledImpl) the twin is the
 * only producer any consumer of that declaration can see. The twin writes
 * JS: it builds the field with an ARRAY literal, whose inferred type is
 * `readonly (A|B)[]` and which maps to an array. The declaration's
 * `readonly [A, B]` describes the very same runtime value more precisely,
 * but a MIXED tuple maps to a positional RECORD — so the declaration and
 * its implementation disagree about the representation and the value
 * cannot enter its own declared slot (zapo's WA_APPSTATE_SCHEMAS: three
 * SC2002, `indexParts: readonly [{type;value},{name;type}]` declared,
 * `readonly ({type;value}|{name;type})[]` built).
 *
 * A UNIFORM readonly tuple already rides the array representation by
 * mapTypeInner's own rule, which is exactly why the one-position schemas
 * there agree today and the two-position ones do not. This extends that
 * agreement to the mixed case on the one provenance where it is forced:
 * the answer is the element union of the positions, the widening the
 * producer already performed. Everything outside a compiled twin keeps the
 * positional record — a tuple written and consumed in TypeScript has a
 * producer that can build one.
 *
 * Null unless the field ALREADY mapped to a positional tuple record (so a
 * uniform tuple, an array, or anything else is untouched), the field type
 * is a real tuple, and every declaration of the property lives in a
 * declaration file whose implementation this build compiled. */
function declTwinTupleAsArray(
  p: ts.Symbol,
  fieldTs: ts.Type,
  mapped: IrType | null,
  ctx: TypeMapperCtx,
): IrType | null {
  if (mapped === null || mapped.kind !== "record") return null;
  const shape = ctx.shapes.get(mapped.shapeId);
  if (shape === undefined || !shape.tuple) return null;
  const { checker } = ctx;
  if (!checker.isTupleType(fieldTs)) return null;
  const decls = checker.declarationsOf(p);
  if (decls.length === 0) return null;
  for (const d of decls) {
    const sf = d.getSourceFile();
    if (!sf.isDeclarationFile) return null;
    if (!(ctx.declFileHasCompiledImpl?.(sf) ?? false)) return null;
  }
  const args = checker.getTypeArguments(fieldTs as ts.TypeReference);
  if (args.length === 0) return null;
  // The element is the union of every POSITION, arms flattened and
  // deduplicated by typeKey — the same widening mapRestTupleUnion performs,
  // and the same one the twin's array literal already performed.
  const byKey = new Map<string, IrType>();
  for (const a of args) {
    const e = mapType(a, ctx);
    if (e === null || e.kind === "void" || e.kind === "jsval" || e.kind === "dyn") return null;
    if (e.kind === "union") {
      for (const arm of ctx.unions.get(e.unionId)?.arms ?? []) byKey.set(typeKey(arm), arm);
    } else {
      byKey.set(typeKey(e), e);
    }
  }
  const distinct = [...byKey.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([, t]) => t);
  if (distinct.length === 0) return null;
  const answer = arrayOf(
    distinct.length === 1 ? distinct[0]! : { kind: "union", unionId: ctx.unions.intern(distinct) },
  );
  if (process.env["SCRIPTC_ORDER_WHY"] !== undefined) {
    console.error(
      `ORDER twin ${p.name}: ${checker.typeToString(fieldTs).slice(0, 70)}` +
      ` -> ${typeKey(answer).slice(0, 90)}`,
    );
  }
  return answer;
}

/** The value type of an index SIGNATURE, mapped. Identical to mapType
 * except for one type: a bare `any`.
 *
 * mapType answers `null` for `any` in a static build and JSVAL under
 * --dynamic, because `any` in a VALUE slot is a type hole: nothing tells
 * the compiler what representation to give the slot. An index signature's
 * value is not that slot. It is the OVERFLOW STORE's value, and the
 * overflow store already has exactly one representation for a value whose
 * type is not known statically -- the checked-dynamic one, which is what
 * `[k: string]: unknown` compiles to today. `any` and `unknown` describe
 * the SAME runtime store (they intern to one shape); they differ only in
 * what tsc lets a READ of it flow into without a cast, and that difference
 * is settled at the read, not here.
 *
 * Settled at the read is the whole soundness argument. Mapping the store
 * to dyn does not widen any use site: an `any`-typed read produces a dyn
 * IR value and meets the ordinary dyn rules -- a checked conversion where
 * the target is dyn-checkable, a fence where it is not. What tsc would
 * have allowed silently (`const n: number = doc.x`) the lowering still
 * has to answer for, and answers with a path-carrying TypeError. */
/** True when a function type's declaration SPELLS its return type as `any`
 * (`(v: any) => any`): an annotation, never the checker's inferred `any` of an
 * unannotated JavaScript function. */
function spellsAnyReturn(decl: ts.Node | undefined): boolean {
  if (decl === undefined || !ts.isFunctionLike(decl)) return false;
  let tn: ts.TypeNode | undefined = decl.type;
  while (tn !== undefined && ts.isParenthesizedTypeNode(tn)) tn = tn.type;
  return tn !== undefined && tn.kind === ts.SyntaxKind.AnyKeyword;
}

/** An UNANNOTATED arrow or function expression that is the callback of an
 * array predicate whose result is only ever TESTED for truthiness (find,
 * findIndex, findLast, findLastIndex, some, every, filter). Its `any` return is the
 * value the predicate's ToBoolean reads, and the find-like lowering takes
 * the ToBoolean of a dyn result (a dynTest truthy, JS-exact for every kind),
 * so the callback maps with a DYN return instead of refusing its `any`. A
 * body that is itself a static value is boxed to dyn at its return. */
const TRUTHINESS_CALLBACK_METHODS = new Set(["find", "findIndex", "findLast", "findLastIndex", "some", "every", "filter"]);
function truthinessCallbackReturn(decl: ts.Node | undefined): boolean {
  if (decl === undefined || !(ts.isArrowFunction(decl) || ts.isFunctionExpression(decl))) return false;
  if (decl.type !== undefined) return false;
  const call = decl.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== decl) return false;
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && TRUTHINESS_CALLBACK_METHODS.has(callee.name.text);
}

// Spelled `any` members (`any`, `any | undefined`, `any[]`, `Array<any>`): the checked-dynamic slot.
// EXTENSION (mgresp, 2026-10-29): bare `any` joins the array spellings; it was refused before.
function declSpellsAny(decls: readonly ts.Node[]): boolean {
  if (decls.length === 0) return false;
  return decls.every((d) => {
    if (!(ts.isPropertySignature(d) || ts.isPropertyDeclaration(d))) return false;
    let tn: ts.TypeNode | undefined = d.type;
    while (tn !== undefined && ts.isParenthesizedTypeNode(tn)) tn = tn.type;
    if (tn === undefined) return false;
    // `any` / `any | undefined` spelled as a member: the checked-dynamic slot,
    // the same reading a spelled `any` binding takes (dynFallbackType).
    if (tn.kind === ts.SyntaxKind.AnyKeyword) return true;
    if (ts.isUnionTypeNode(tn)) {
      const arms = tn.types.map((a) => a.kind);
      return arms.includes(ts.SyntaxKind.AnyKeyword) &&
        arms.every((k) => k === ts.SyntaxKind.AnyKeyword || k === ts.SyntaxKind.UndefinedKeyword || k === ts.SyntaxKind.NullKeyword);
    }
    // `readonly any[]` is the same slot as `any[]`: readonly-ness has no IR.
    if (ts.isTypeOperatorNode(tn) && tn.operator === ts.SyntaxKind.ReadonlyKeyword) tn = tn.type;
    if (ts.isArrayTypeNode(tn)) return tn.elementType.kind === ts.SyntaxKind.AnyKeyword;
    return (
      ts.isTypeReferenceNode(tn) && ts.isIdentifier(tn.typeName) && (tn.typeName.text === "Array" || tn.typeName.text === "ReadonlyArray") &&
      tn.typeArguments?.length === 1 && tn.typeArguments[0]!.kind === ts.SyntaxKind.AnyKeyword
    );
  });
}

/** A member whose DECLARED annotation resolves to `any` without spelling the
 * keyword: `pool: Pool` where `Pool` is an alias of `any`, or a type the
 * checker could not resolve (a package whose types are hidden under
 * provenance/npm-static: the error type is `any`), or `Pool | PoolConfig`
 * with every arm resolving to `any`. The author wrote an annotation, so the
 * slot is the same checked-dynamic one a spelled `any` takes; an object
 * LITERAL's member (no declared annotation) keeps its refusal. Callers pass
 * the member's already-resolved type and require its Any flag.
 *
 * REQUIRED members only (no `?`): a required key is present on every value, so
 * the dyn slot answers `in`, inspect and Object.keys exactly. An OPTIONAL dyn
 * member needs absent-vs-undefined presence tracking that no surface has for a
 * dyn slot (MEASURED: spelled `h?: any` prints `h: undefined` and answers
 * `'h' in o` true where Node omits it), so an optional alias-any member keeps
 * its refusal rather than reach that divergence. */
function declAnnotatedAny(fieldTs: ts.Type, decls: readonly ts.Node[]): boolean {
  if ((fieldTs.flags & ts.TypeFlags.Any) === 0 || decls.length === 0) return false;
  return decls.every(
    (d) => (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d)) && d.type !== undefined && (d as { questionToken?: unknown }).questionToken === undefined,
  );
}

function mapIndexSignatureValue(t: ts.Type, ctx: TypeMapperCtx): IrType | null {
  if ((t.flags & ts.TypeFlags.Any) !== 0 && !ctx.dynamic) return DYN;
  return mapType(t, ctx);
}

/** The ONE `any`-valued index info that must NOT become the store.
 *
 * tsgo hands the type it infers for an EMPTY OBJECT LITERAL an implicit
 * `[x: string]: any` -- the assignability affordance that lets `{}` flow
 * into a `Record<string, T>` slot. No program wrote it, and reading it as
 * a signature turns every `const o = {}` into a PURE INDEX SHAPE: a
 * different thing, with the delete/live-presence semantics that carries
 * (THE OVERFLOW GRANT declines empty field lists for exactly this reason)
 * and a named fence over it in the rest-binding lowering, which is how
 * corpus 2081 caught it -- `const { ...empty } = {}` stopped compiling.
 *
 * Recognised the way `anonymousEmpty` below recognises the same type: NO
 * symbol and NO declared properties. Every signature a program actually
 * wrote has a symbol -- an interface, an anonymous type literal, and the
 * `Record<string, any>` alias all carry one -- and a `{}` ANNOTATION (or
 * `interface Empty {}`) publishes no index info at all, so neither the
 * admitted shapes nor the empty-as-top-type rule move. Here the value
 * takes mapType's answer, which for `any` is the pre-change null. */
function implicitLiteralIndex(widened: ts.Type, ctx: TypeMapperCtx): boolean {
  // An INTERSECTION is never the implicit literal affordance: that type is a fresh object-literal type, and an intersection
  // (`Readonly<Partial<T>> & Record<string, any>`) is something a program wrote, whose index signature is its own.
  return widened.getSymbol() === undefined && (widened.flags & ts.TypeFlags.Intersection) === 0 &&
    ctx.checker.getPropertiesOfType(widened).length === 0;
}

/** The names `x.name = <value>` assigns in a JavaScript file with a value that is NOT an empty object literal, memoized per file. An empty literal that is
 * the value of a property (`{ e: {} }`, the placeholder idiom) is the top type only when the file really assigns that property something else
 * (`exports.errorObj.e = err`): that write is what the empty record could not hold. An options literal that merely CONTAINS `{}`
 * (`createSocket({ type: 'udp4', signal: {} })`) keeps its static shape. Over-approximate by name within one file, never across files. */
const jsPropertyWrites = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
const jsUnknownWrites = new WeakMap<ts.SourceFile, Map<string, ts.BinaryExpression[]>>();

/** True when property `p`, declared by an object literal of a JavaScript file, is assigned a value that file types as
 * `any`/`unknown` or possibly undefined. */
function jsPropertyTakesUnknown(checker: ts.TypeChecker, p: ts.Symbol): boolean {
  const decl = checker.declarationsOf(p)[0];
  if (decl === undefined || !(ts.isPropertyAssignment(decl) || ts.isShorthandPropertyAssignment(decl)) || !isJsSourceFile(decl.getSourceFile())) return false;
  const sf = decl.getSourceFile();
  let writes = jsUnknownWrites.get(sf);
  if (writes === undefined) {
    const found = new Map<string, ts.BinaryExpression[]>();
    ts.walkPreorder(sf, (n) => {
      if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(n.left)) return;
      const list = found.get(n.left.name.text);
      if (list === undefined) found.set(n.left.name.text, [n]);
      else list.push(n);
    });
    writes = found;
    jsUnknownWrites.set(sf, writes);
  }
  const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Undefined;
  return (writes.get(p.name) ?? []).some((write) => {
    const target = checker.getSymbolAtLocation((write.left as ts.PropertyAccessExpression).name);
    if (target === undefined || checker.declarationsOf(target)[0] !== decl) return false;
    const value = checker.getTypeAtLocation(write.right);
    return (value.flags & open) !== 0 || (value.isUnionType() && ts.constituentTypes(value).some((t: ts.Type) => (t.flags & ts.TypeFlags.Undefined) !== 0));
  });
}

function jsFileAssignsProperty(sf: ts.SourceFile, name: string): boolean {
  let names = jsPropertyWrites.get(sf);
  if (names === undefined) {
    const found = new Set<string>();
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        ts.isIdentifier(n.left.name) &&
        !(ts.isObjectLiteralExpression(n.right) && n.right.properties.length === 0)
      ) {
        found.add(n.left.name.text);
      }
      n.forEachChild((c) => {
        stack.push(c);
      });
    }
    names = found;
    jsPropertyWrites.set(sf, names);
  }
  return names.has(name);
}

/** Interfaces (by declaration) that a class instance has flowed into during THIS compilation's discovery passes. They map to the boxed object
 * (mapRecordTypeInner). Filled by the lowering (requireExactShape), per compilation. */
export const CLASS_FED_INTERFACES = new Map<string, string>();
/** The class name that stands for "more than one source": a second class, or a plain record, reached the interface. */
export const CLASS_FED_MIXED = "*";
/** Set when CLASS_FED_INTERFACES grew since discovery last ran, so the lowering runs discovery again before emitting. */
let classFedInterfacesGrew = false;
export function classFedInterfacesNoted(): boolean { return classFedInterfacesGrew; }
export function clearClassFedInterfaces(): void { CLASS_FED_INTERFACES.clear(); classFedInterfacesGrew = false; }
export function noteClassFedInterface(key: string, className: string): void {
  const had = CLASS_FED_INTERFACES.get(key);
  if (had === undefined) { CLASS_FED_INTERFACES.set(key, className); classFedInterfacesGrew = true; }
  else if (had !== className && had !== CLASS_FED_MIXED) { CLASS_FED_INTERFACES.set(key, CLASS_FED_MIXED); classFedInterfacesGrew = true; }
}
export function resetClassFedInterfacesGrew(): void { classFedInterfacesGrew = false; }

/** The identity of an interface DECLARATION (every instantiation of a generic interface shares it): the first declaration's file and position. */
function interfaceKeyOf(sym: ts.Symbol, ctx: TypeMapperCtx): string {
  const d = ctx.checker.declarationsOf(sym).find((x) => ts.isInterfaceDeclaration(x));
  return d === undefined ? `${sym.name}` : `${d.getSourceFile().fileName}@${d.pos}`;
}


/** True for a declaration file that belongs to a resolved package, by what the compiler already records: a registered provenance package tree, a file
 * under a `node_modules` path segment, or a registered workspace-linked package (the same notion as Lowerer.isNpmFile). A project's own declaration file is
 * none of these whatever its directory is called. */
function isPackageDeclarationFile(sf: ts.SourceFile): boolean {
  if (!sf.isDeclarationFile || isCompilerAmbientFile(sf.fileName)) return false;
  const name = sf.fileName.split("\\").join("/");
  return isProvenanceSourceFile(name) || name.includes("/node_modules/") || workspacePackageOfPath(name) !== null;
}

/** True for an interface an installed package's declaration file spells whole (methods and data members alike), where some method has a rest parameter or several signatures. */
function restMethodOnlyInterface(widened: ts.Type, ctx: TypeMapperCtx): boolean {
  const props = ctx.checker.getPropertiesOfType(widened);
  if (props.length === 0) return false;
  // User-declared interfaces keep their record (a program's own rest member is covered by the member-level slot): remapping them changed which branches of
  // zapo's transport are live (WaProxyDispatcher), so only package declaration files qualify.
  let declOnly = true;
  let hard = false;
  for (const p of props) {
    const decls = ctx.checker.declarationsOf(p);
    if (decls.length === 0) return false;
    // Type-only declarations (the stdlib, @types packages, *-types packages such as undici-types) describe values the runtime builds itself: never remapped.
    if (decls.some((d) => ctx.isStdlibFile(d.getSourceFile()) || /[\\/](@types|[^\\/]*-types)[\\/]/.test(d.getSourceFile().fileName))) return false;
    if (!decls.every((d) => isPackageDeclarationFile(d.getSourceFile()))) declOnly = false;
    const sigs = ctx.checker.getCallSignatures(ctx.checker.getTypeOfSymbol(p));
    if (sigs.length > 1) hard = true;
    for (const sg of sigs) {
      const d = ctx.checker.signatureDeclaration(sg);
      if (d !== undefined && ts.isFunctionLike(d) && d.parameters.some((x) => x.dotDotDotToken !== undefined)) hard = true;
    }
  }
  return hard && declOnly;
}
function mapRecordTypeInner(widened: ts.Type, ctx: TypeMapperCtx): IrType | RecordShapeParts | null {
  const { checker, shapes } = ctx;
  if (checker.getConstructSignatures(widened).length > 0) return null;
  if (checker.isTupleType(widened) || checker.isArrayLikeType(widened)) return null;
  // ENUM OBJECTS (`typeof e` — the enum used as a first-class value) look
  // exactly like a number-keyed hybrid (member fields + the reverse-map
  // index signature), but the VALUE has no lowering: an enum identifier in
  // value position resolves to nothing. Mapping the type would strand the
  // reference sites, so the enum-object type stays unmapped and badType
  // names the construct.
  const widenedSym = widened.getSymbol();
  if (widenedSym !== undefined && (widenedSym.flags & ts.SymbolFlags.Enum) !== 0) return null;
  // An interface a CLASS INSTANCE has flowed into (discovered by the lowering, which records the interface when a class instance reaches a slot of its
  // record shape: classFedInterfaces): its values are the objects themselves, boxed, whatever the interface's size, so identity and the class's
  // methods are kept and a plain literal flowing into the same slot becomes a dynamic object. Every other interface stays a record.
  if (widenedSym !== undefined && (widenedSym.flags & ts.SymbolFlags.Interface) !== 0 && CLASS_FED_INTERFACES.has(interfaceKeyOf(widenedSym, ctx))) {
    const key = interfaceKeyOf(widenedSym, ctx);
    const only = CLASS_FED_INTERFACES.get(key)!;
    // Exactly one class has flowed in and nothing else: the interface's values ARE that class's instances, so they keep the class's own object type
    // and every call binds to the class's method (or its prototype table) with no lookup by name. A second source makes the values boxed objects.
    if (only === CLASS_FED_MIXED) return DYN;
    ctx.shapes.objectInterfaceKeys.set(only, new Set([...(ctx.shapes.objectInterfaceKeys.get(only) ?? []), key]));
    return { kind: "object", className: only };
  }
  // A package-declared interface whose methods take rest parameters or are overloaded (ioredis' ChainableCommander): the value
  // is an OBJECT whose methods read their own instance (`this`, the instance-assigned `exec` of a MULTI pipeline), which a projected record copy cannot
  // carry -- a method called off the copy runs with no receiver. It stays a dynamic object and members are called by name through the value (the
  // member-level DYN slot below covers the same signatures inside records that also hold data fields).
  if (widenedSym !== undefined && (widenedSym.flags & ts.SymbolFlags.Interface) !== 0 && !ctx.dynamic && restMethodOnlyInterface(widened, ctx)) return DYN;
  {
    const viaSymbolicAlias = mapSymbolicMappedAlias(widened, ctx);
    if (viaSymbolicAlias !== undefined) return viaSymbolicAlias;
  }
  // An index signature maps to a hybrid shape: declared fields keep
  // struct slots, undeclared keys ride the shape's overflow map, valued
  // uniformly by the signature's value type (`unknown` AND `any` — the dyn;
  // mapIndexSignatureValue is where the two spellings meet — a model-pricing table's
  // ModelPricing; `Record<string, T>` resolves here too, declared-field-
  // free). STRING and NUMBER key domains both compile — JS object keys ARE
  // strings (`o[1]` reads `o["1"]`), so a number-keyed signature is the
  // same string-keyed store with every access canonicalized through the
  // JS-exact number formatter (the access lowerings own that step). The
  // `string & {}` key — the special-intersection idiom mapped types use to
  // keep a literal-key union wide (`Record<(string & {}) | "left", T>`) —
  // is a string key: every part is string-flavored or the empty refinement.
  // BOTH signatures at once (string + number) collapse into the one store
  // when their value types intern identically (tsc requires only
  // assignability; unequal slots would need a per-key answer the store
  // cannot give). The value domain is the overflow store's
  // (isSupportedIndexValue): the map-value kinds plus 'unknown', functions
  // (the command-registry pattern), Maps/Sets, and nested index-signature
  // records; everything else stays unmapped.
  let indexValue: IrType | undefined;
  const indexInfos = checker.getIndexInfosOfType(widened);
  if (indexInfos.length > 0) {
    const stringKey = (k: ts.Type): boolean =>
      (k.flags & ts.TypeFlags.String) !== 0 ||
      (k.isIntersectionType() &&
        ts.constituentTypes(k).every(
          (p) =>
            (p.flags & ts.TypeFlags.String) !== 0 ||
            ((p.flags & ts.TypeFlags.Object) !== 0 &&
              checker.getPropertiesOfType(p).length === 0 &&
              checker.getCallSignatures(p).length === 0 &&
              checker.getConstructSignatures(p).length === 0 &&
              checker.getIndexInfosOfType(p).length === 0),
        ));
    // PATTERN KEYS (`[key: \`aws:${string}\`]: Cfg`): a template-literal key names every string that matches it, so the shape's
    // overflow store holds them, and since each pattern types its own prefix the one slot is the checked-dynamic one - a read is a
    // checked read of the dyn (the contract tsc already states for that key), a write converts the value in. Declared members keep
    // their own types beside it.
    const isPattern = (k: ts.Type): boolean => (k.flags & ts.TypeFlags.TemplateLiteral) !== 0;
    const patternInfos = indexInfos.filter((i) => isPattern(i.keyType));
    if (patternInfos.length > 0 && !ctx.dynamic) {
      if (indexInfos.length !== patternInfos.length) return null; // a plain index beside patterns: not this rule
      indexValue = DYN;
    } else {
    // `{ [K in keyof T]: T[K] }` over an `any` T: every property key, symbols included, holding anything - the checked-dynamic
    // object, which is what the value built into it is.
    if (indexInfos.some((i) => i.keyType.flags & ts.TypeFlags.ESSymbol) && indexInfos.every((i) => i.valueType.flags & ts.TypeFlags.Any) &&
      checker.getPropertiesOfType(widened).length === 0) return DYN;
    if (indexInfos.length > 2) return null;
    // The implicit affordance on an inferred literal type takes mapType's
    // answer for its value; a signature the program wrote takes the store's.
    const implicit = implicitLiteralIndex(widened, ctx);
    let v: IrType | null = null;
    for (const info of indexInfos) {
      if (!stringKey(info.keyType) && !(info.keyType.flags & ts.TypeFlags.Number)) return null;
      let iv = implicit ? mapType(info.valueType, ctx) : mapIndexSignatureValue(info.valueType, ctx);
      // A signature whose value type is exactly `undefined`: what the checker reports for the intersection of an optional-`never`
      // signature with another one (`{ readonly [k: string]?: never } & Record<string, number | undefined>`, mongodb's
      // OnlyFieldsOfType over an untyped schema). The store holds no value but undefined, which the checked-dynamic slot holds
      // exactly; a typed read narrows back through the dyn check to the `undefined` the checker states.
      if ((info.valueType.flags & ts.TypeFlags.Undefined) !== 0) iv = DYN;
      // A jsval-valued signature absorbs the shape: `Record<string,
      // JSONValue>` (a package's own JSON alias) and `Record<string, any>`
      // are one island object — the overflow map has no handle slot, and
      // island objects hold arbitrary engine values natively.
      if (iv?.kind === "jsval") return JSVAL;
      if (!iv || !isSupportedIndexValue(iv)) return null;
      if (v !== null && !typeEquals(v, iv)) return null;
      v = iv;
    }
    indexValue = v!;
    }
  }
  // THE SPREAD-ERASED INDEX SIGNATURE, RECOVERED. tsc DISCARDS a spread
  // source's index signature when it infers an object literal's type:
  // `{ jid, ...groupAttrs }` over a `Record<string, string>` source types
  // as `{ jid: string }`, even though the VALUE carries every key the
  // source had. The literal's own inferred type is then what an enclosing
  // literal passes down as contextual type, so the shape the merge builds
  // at has no overflow store — and a merge into it must DROP the runtime
  // keys. Dropping is divergence 68 (honest) when a DECLARED type says
  // those keys do not belong; here the type is only what tsc inferred for
  // this literal, so dropping is a silent wrong answer and the desugar
  // rightly fenced (`dropsAreHonest`). Recovering the signature is what
  // lets the RIGHT answer compile: the shape keeps the overflow map the
  // emitter already builds for every index-signature record, the runtime
  // keys land in it, and enumeration/serialization see them.
  //
  // Deliberately narrow — each condition is what keeps it sound:
  //  - the type must be ANONYMOUS-FROM-A-LITERAL (its symbol's only
  //    declarations are object literal expressions). A type the program
  //    DECLARED means what it says; widening it would invent a store the
  //    author did not ask for and change a declared shape's identity.
  //  - the literal must actually SPREAD something (no spread, nothing was
  //    erased), and EVERY spread source must publish a string/number index
  //    signature. A fixed-shape source erases nothing, and mixing one in
  //    would claim an overflow wider than any source can fill.
  //  - all sources must agree on the value type, and it must be a
  //    supported overflow value — the same domain the declared path takes.
  //
  // A source whose signature does not qualify answers `undefined` and the
  // type maps EXACTLY as it does today (a plain record; the desugar fences
  // at the spread). Recovery only ever ADDS a store when every condition
  // holds — it can never turn a type that maps today into one that does
  // not.
  let spreadErasedFold = false;
  if (indexValue === undefined) {
    const recovered = spreadErasedIndexValue(widened, ctx);
    if (recovered !== undefined) {
      indexValue = recovered.value;
      spreadErasedFold = recovered.fold;
    }
  }
  // THE ROW TYPE OF AN UNKNOWN STORE: `interface Row extends Record<string, unknown> { a: unknown; b: unknown }`. Every declared
  // member holds exactly what the signature holds, so a struct slot for it adds nothing and makes the type a different
  // representation from `Record<string, unknown>`: a generic `all<T extends Record<string, unknown>>` answers the constraint and
  // every `Row[]` use then rebuilds each element (a copy Node does not make, so writes and identity are lost too). One pure
  // index-signature record holds both: the members are keys of the store, in the order the value was built.
  if (indexValue?.kind === "dyn" && !ctx.dynamic && indexInfos.length === 1 &&
      (indexInfos[0]!.keyType.flags & ts.TypeFlags.String) !== 0 && (indexInfos[0]!.valueType.flags & ts.TypeFlags.Unknown) !== 0) {
    const declared = checker.getPropertiesOfType(widened);
    if (declared.length > 0 && declared.every((p) =>
      (p.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) === 0 && !isIntegerKeyName(p.name) &&
      (checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Unknown) !== 0)) {
      return { kind: "record", shapeId: shapes.intern([], false, indexValue) };
    }
  }
  // The HEADER-FAMILY canonicalization: an index-signature shape whose
  // slot carries a `string[]` arm (alongside string/number/undefined —
  // nothing else) is the http header world: @types/node's
  // IncomingHttpHeaders and OutgoingHttpHeaders both declare ~60 OPTIONAL
  // well-known members over a Dict slot, and every literal SPREAD of them
  // (`{ ...req.headers, host }`) inherits those phantom members — struct
  // slots they are not; they are well-known KEYS of the slot. All such
  // shapes intern as ONE pure index-signature record over the canonical
  // OUTGOING slot `number | string | string[] | undefined` (numbers join
  // type-level only — parsed header values are strings), provided every
  // declared member's type fits inside the slot. Identical shapes make
  // the proxy's forwarded-header build (`{ ...req.headers }` into an
  // outgoing literal) a plain copy instead of an arm-wise re-tag the
  // merge machinery cannot do.
  if (indexValue?.kind === "union") {
    const slotDef = ctx.unions.get(indexValue.unionId);
    const armOk = (a: IrType): boolean =>
      a.kind === "f64" || a.kind === "string" || a.kind === "undefinedT" ||
      (a.kind === "array" && a.elem.kind === "string");
    // ...and a `string` ARM is what says "header world" rather than
    // "some record whose values happen to be string arrays". Every
    // member of the family carries one, because a parsed header value IS
    // a string and the array arm is only the repeated-header case:
    // `IncomingHttpHeaders` is `Dict<string | string[]>`,
    // `OutgoingHttpHeaders` is `Dict<number | string | string[]>`, and a
    // literal spreading either inherits the same slot. WITHOUT this the
    // gate swept in every `Record<string, string[] | undefined>` ever
    // written and handed its keyed reads a slot two arms WIDER than the
    // declaration -- `string[] | number | string | undefined` where the
    // program (and tsc) say `string[] | undefined`. Nothing reads a
    // number or a string out of that store at runtime, so the widening
    // was never a wrong VALUE; it was a wrong TYPE, and the type is what
    // the rest of the compiler reasons with. It cost zapo-js 1.8.2's
    // `client/events/privacy.ts:114` an SC1090: `SETTING_VALUES[name]?.
    // includes(v)` over `Readonly<Record<string, readonly string[] |
    // undefined>>`, where `?.` leaves ONE non-unit arm at the declared
    // width and THREE at the canonical one -- a sub-union the guard
    // cannot prove, refused for a shape the program never wrote.
    // Under-approximating on purpose: a slot with no `string` arm loses
    // nothing but the widening, because the canonicalization's only
    // product is a shared shape and nothing outside the header family
    // shares a shape with it.
    if (
      slotDef !== undefined &&
      slotDef.arms.some((a) => a.kind === "array" && a.elem.kind === "string") &&
      slotDef.arms.some((a) => a.kind === "string") &&
      slotDef.arms.every(armOk)
    ) {
      const armsRaw = [F64, STRING, arrayOf(STRING), UNDEFINED_T];
      armsRaw.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
      const canonical: IrType = { kind: "union", unionId: ctx.unions.intern(armsRaw) };
      const fits = (t: IrType | null): boolean => {
        if (!t) return false;
        if (t.kind === "union") {
          const def = ctx.unions.get(t.unionId);
          return def !== undefined && def.arms.every(armOk);
        }
        return armOk(t);
      };
      if (checker.getPropertiesOfType(widened).every((p) => fits(mapType(checker.getTypeOfSymbol(p), ctx)))) {
        return { kind: "record", shapeId: shapes.intern([], false, canonical, []) };
      }
    }
  }
  // THE FOLDING RECOVERY, applied. A named property AFTER a spread can
  // only keep JS's key order if EVERY member rides the insertion-ordered
  // store, so the shape is the PURE index-signature record over the
  // recovered slot — no struct slots at all. `spreadErasedIndexValue` has
  // already proved every declared member fits the slot, that none is
  // an accessor, and that none is array-index-like, so nothing is lost by
  // the fold and nothing enumerates out of order. Reached only where the
  // recovery answered, which is only for object-literal-inferred types
  // that actually spread an index-signature source — every one of which
  // the spread desugar refuses today.
  if (spreadErasedFold && indexValue !== undefined) {
    return { kind: "record", shapeId: shapes.intern([], false, indexValue) };
  }
  // Provenance keeps LIB type worlds out — but a PURE string index
  // signature with no declared members is structurally Record<string, V>
  // wherever it is declared (the lib's Object.fromEntries return type
  // `{ [k: string]: T }` — a data shape, not an API surface). Members, if
  // any, still walk the per-member provenance below.
  const pureIndexShape = indexValue !== undefined && checker.getPropertiesOfType(widened).length === 0;
  // The ANONYMOUS empty object type (`var v: {}` — the checker's shared
  // `{}` intrinsic carries a declaration-less `__type` symbol, so
  // declaration provenance has nothing to inspect): structurally the empty
  // record. tsc admits ANY non-nullish assignment into a `{}` slot;
  // non-record values fence at their assignment site (the exact-shape
  // stance), records of other shapes at theirs — the declaration itself is
  // representable.
  const anonSym = widened.getSymbol();
  const anonymousEmpty =
    (anonSym === undefined || checker.declarationsOf(anonSym).length === 0) &&
    !widened.isIntersectionType() &&
    indexValue === undefined &&
    checker.getPropertiesOfType(widened).length === 0;
  if (!recordProvenanceOk(widened, checker, ctx) && !pureIndexShape && !anonymousEmpty) return null;
  // Checker-computed shapes (no user declaration) need two extra fences in
  // the member walk below; see the comments there.
  const computed = widened.isIntersectionType() || isMappedShape(widened);
  {
    const props = checker.getPropertiesOfType(widened);
    // A computed shape with NO members is not a real empty record: inside a
    // generic body `Partial<T>` resolves to no members at all (keyof T is
    // still unknown there) — interning `{}` would be silently wrong. The
    // degenerate empties (`Partial<{}>`, `Omit<C, keyof C>`) go with it.
    // An INDEX-SIGNATURE shape is exempt: `Record<string, T>` legitimately
    // has zero declared members — the signature is the shape.
    // ...unless the shape is fully INSTANTIATED. The danger above is a
    // generic BODY, where `keyof T` is not known yet and the emptiness is
    // an artifact of not having the argument. Once every type argument is
    // a concrete type, an empty result is the answer, not a gap:
    // `WaAppstateIndexArgs<"TimeFormat">` has no index parts because that
    // schema declares none. Refusing it there fails the whole intersection
    // it sits in, and with it every union arm, field and class above.
    const mentionsTypeParam = (t: ts.Type, depth: number): boolean => {
      if (depth > 4) return true; // give up conservatively: keep the refusal
      if (t.flags & ts.TypeFlags.TypeParameter) return true;
      const args: readonly ts.Type[] = t.getAliasTypeArguments() ?? [];
      return args.some((a) => mentionsTypeParam(a, depth + 1));
    };
    if (computed && props.length === 0 && !indexValue && mentionsTypeParam(widened, 0)) {
      return null;
    }
    // A DECLARED empty object type — `{}` (spelled or the checker's shared
    // intrinsic), `interface Empty {}` — is tsc's TOP type over non-nullish
    // values: every number, string, record, array, function, or class
    // instance is assignable into the slot, so the exact-record stance
    // cannot hold it. It lowers like `unknown` (the dyn), the same rule
    // as `object` and the lib's `Object`: assignments convert at the site
    // (sources outside the checked-dynamic tree fence there, exactly as unknown does), reads
    // narrow back out through the same checked casts. The type INFERRED
    // from an empty object literal (`const o = {}`) stays the empty record
    // — it describes a value the program built, not an annotation that
    // admits everything — and computed empties (`Partial<T>` in a generic
    // body) returned null above. Empty shapes WITH an index signature
    // (`Record<string, T>`) are not empty: the signature is the shape.
    if (
      props.length === 0 &&
      indexValue === undefined &&
      checker.getCallSignatures(widened).length === 0 &&
      checker.getConstructSignatures(widened).length === 0 &&
      // ...and the empty literal that is the VALUE OF A PROPERTY of another literal in authored JavaScript (`{ e: {} }`, the
      // placeholder idiom: the property is assigned the real value later) is the same top type: the slot is assigned things
      // the empty record cannot hold (standard-as-callback's `errorObj.e = <Error>` stored an empty record and lost the Error).
      !(anonSym !== undefined && checker.declarationsOf(anonSym).some((d) => ts.isObjectLiteralExpression(d) && !(ts.isPropertyAssignment(d.parent) && ts.isObjectLiteralExpression(d.parent.parent) && isJsSourceFile(d.getSourceFile()) && ts.isIdentifier(d.parent.name) && jsFileAssignsProperty(d.getSourceFile(), d.parent.name.text))))
    ) {
      return DYN;
    }
    const fields: { name: string; type: IrType }[] = [];
    const sensitiveMembers: string[] = [];
    const bodylessOwner = isBodylessDeclClassInstance(widened, checker, ctx);
    // An OPTIONS-BAG interface the standard library declares (node:stream's
    // WritableOptions: `write?: ((this: T, chunk: any, ...) => void) | undefined`).
    // Its callable members are the library author's own signatures, so a bare
    // `any` parameter in one is the same lazy `any` a body-less .d.ts class
    // member carries (ctx.declMember): the checked-dynamic slot. Members
    // declared in the standard library's interfaces only; the program's own
    // interfaces keep their refusal.
    for (const p of props) {
      // ...or a DATA property that some literal in this program satisfies
      // with a getter. One layout has to serve both producers, so the slot
      // is decided over the whole program (accessorProducerProp) rather
      // than from this declaration alone.
      const producerAccessor =
        (p.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) === 0 &&
        ctx.accessorProducerProp?.(p) === true;
      if (p.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor) || producerAccessor) {
        // OBJECT-LITERAL get/set accessors (TS sources): the property has
        // no data slot — the shape carries reserved closure fields instead
        // (`%get:x` invoked per read, `%set:x` per write; see
        // accessorSlotProp in ir/nodes.ts). Type-literal and interface
        // accessor MEMBERS map the same way so accessor records cross
        // annotated boundaries (`function f(p: { get x(): number })`) —
        // tsc lets a plain DATA property satisfy such a member, but the
        // exact-shape stance turns that into a loud shape-mismatch fence
        // at the literal, never a silent split. JS-file literals keep
        // their existing paths (the CJS export-table narrowing and the
        // checked-dynamic fallback), and .d.ts declarations stay out with
        // the rest of the lib's type worlds.
        const decls = checker.declarationsOf(p);
        const getDecl = decls.find((d) => ts.isGetAccessorDeclaration(d));
        const setDecl = decls.find((d) => ts.isSetAccessorDeclaration(d));
        const accessorOwned =
          decls.length > 0 &&
          decls.every(
            (d) =>
              (ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d)) &&
              d.parent !== undefined &&
              (ts.isObjectLiteralExpression(d.parent) ||
                ts.isInterfaceDeclaration(d.parent) ||
                d.parent.kind === ts.SyntaxKind.TypeLiteral) &&
              !d.getSourceFile().isDeclarationFile &&
              !isJsSourceFile(d.getSourceFile()),
          );
        if (!producerAccessor && (!accessorOwned || (!getDecl && !setDecl))) return null;
        // Symbol-keyed accessors have no foldable literal name to fill at
        // the literal — no slot to make.
        if (p.name.startsWith("__@")) return null;
        // An index-signature shape stores accessor NAMES nowhere the keyed
        // read/walk machinery can answer (the overflow would miss where
        // Node dispatches the getter) — those shapes stay unmapped.
        if (indexValue !== undefined) return null;
        let readT: IrType | null = null;
        if (getDecl || producerAccessor) {
          readT = mapType(checker.getTypeOfSymbol(p), ctx);
          if (readT === null || readT.kind === "jsval") return null;
        }
        let writeT: IrType | null = null;
        if (setDecl) {
          const param = (setDecl as ts.SetAccessorDeclaration).parameters[0];
          if (!param) return null;
          writeT = mapType(checker.getTypeAtLocation(param), ctx);
          // A void/unit-typed write slot has no value form; DIVERGENT
          // getter/setter types stay out too (one property, one type —
          // the class-accessor stance).
          if (writeT === null || writeT.kind === "void" || writeT.kind === "jsval" || isUnitType(writeT)) return null;
          if (readT !== null && typeKey(readT) !== typeKey(writeT)) return null;
        }
        if (readT !== null || getDecl) fields.push({ name: `%get:${p.name}`, type: funcOf([], readT ?? VOID) });
        if (writeT !== null) fields.push({ name: `%set:${p.name}`, type: funcOf([writeT], VOID) });
        continue;
      }
      // Computed shapes carry provenance per MEMBER: a utility type over a
      // lib interface (`Readonly<Date>`) is still the lib's type world, not
      // a data shape. Synthesized members (a literal-key Record's) have no
      // declarations and pass. EXCEPT a pure-DATA member from a .d.ts (a
      // protobuf message's `details?: Uint8Array | null`) in a STATIC
      // build: it is buildable exactly like the data-only interface rule,
      // one member down — the intersection `ADVSignedDeviceIdentity &
      // $Shape` reaches here per field. A member whose type is callable
      // (a method / engine surface like `Readonly<Date>`'s getTime) keeps
      // the fence; --dynamic keeps the island-handle representation.
      if (computed && checker.declarationsOf(p).some((d) => d.getSourceFile().isDeclarationFile)) {
        const memberTs = checker.getTypeOfSymbol(p);
        const dataMember =
          ctx.dynamic !== true &&
          checker.getCallSignatures(memberTs).length === 0 &&
          checker.getConstructSignatures(memberTs).length === 0;
        // An ORDINARY (non-generic, single-signature, non-constructable)
        // callable member from a .d.ts, inside a computed/intersection
        // shape, falls through to the ordinary generic/overload-exclusion
        // machinery just below instead of refusing the WHOLE record here
        // unconditionally. mysql2's Field (Type & {...,
        // string()/buffer()/geometry()}) is the motivating case. EXCLUDING
        // the standard library here too, same as recordProvenanceOk's own
        // isDataWithOrdinaryMethods carve-out: a computed shape over a lib
        // interface (`Readonly<Date>`'s getTime, a single ordinary
        // zero-arg signature) is still the lib's type world per this
        // function's own comment two paragraphs up, not a data shape --
        // without this exclusion it would ALSO pass as "ordinary", not
        // just methods declared in a third-party package's .d.ts.
        const ordinaryCallableMember =
          ctx.dynamic !== true &&
          checker.getCallSignatures(memberTs).length === 1 &&
          checker.getCallSignatures(memberTs)[0]!.getTypeParameters().length === 0 &&
          checker.getConstructSignatures(memberTs).length === 0 &&
          // A member that is a standard-library MODULE's own function (`Pick<typeof os, "release">`: `function release(): string`
          // in `declare module "os"`) is not the lib interface's type world: it is a function value the module exports, which
          // the builtin member-value machinery (lower-fnvalue.ts) answers. Its shape is a record of function fields.
          checker.declarationsOf(p).every((d) => !ctx.isStdlibFile(d.getSourceFile()) || ts.isFunctionDeclaration(d));
        if (!dataMember && !ordinaryCallableMember) return null;
      }
      const fieldTs = checker.getTypeOfSymbol(p);
      // A scalar field an authored-JavaScript literal starts with, that the file later assigns a value of unknown kind
      // (socks: `remoteHost.host = this.options.proxy.ipaddress`): Node stores whatever it is, so the slot is the dyn.
      if (fieldTs.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike) && jsPropertyTakesUnknown(checker, p)) {
        fields.push({ name: p.name, type: DYN });
        continue;
      }
      // GENERIC-callable members leave the shape (no single closure slot
      // can hold them — see isGenericCallableMemberType): the shape keeps
      // its data fields, and calls of the member monomorphize per call
      // site against the defining object literal's declaration.
      // ...unless the signature maps at its CONSTRAINT instantiation, which
      // gives it an ordinary closure slot (mapTypeInner's generic-value
      // rule). Only a member that still fails to map leaves the shape.
      // The attempt for a GENERIC member is SPECULATIVE — the member leaves
      // the shape if it fails — so it runs under a rollback point: a failed
      // walk can mint a recursive placeholder nothing will finalize, and a
      // later mapping reaching the same checker type through recIds would
      // carry that empty union/shape into the program.
      // WALLB_OVERLOAD_DECLINE_MARKER: a pure non-generic overload set
      // (Pool.on/.escapeId) rides the SAME speculative-decline path as a
      // generic member below — see isNonGenericOverloadSetMember's own
      // comment for why mapType can never succeed on it and why dropping
      // the member (not failing the whole shape) is sound either way.
      // A METHOD of a body-less .d.ts class instance whose signature does
      // not map (mysql2's `Connection.promise(impl?: PromiseConstructor)`:
      // a parameter that is the standard library's own constructor value)
      // is walked speculatively too and leaves the shape if it fails, for
      // the reason a generic member does: no closure slot of this program
      // can hold it. The class has no producer in a static build (see
      // isBodylessDeclClassInstance), so nothing can hold a value whose
      // method is missing; a program that names the member is refused at
      // that site, never later.
      // A non-stdlib overload set is one merged closure (declMember below); a
      // stdlib one stays on the speculative path it had before, so its native
      // lowering is the route its calls take.
      const admittedOverloadSet = isOverloadSetMember(fieldTs, checker) && !hasStdlibSignature(fieldTs, checker, ctx);
      const generic =
        (isDeclinableCallableMember(fieldTs, checker) && !admittedOverloadSet) ||
        (bodylessOwner && checker.getCallSignatures(fieldTs).length > 0);
      if (process.env["SCRIPTC_MEMBER_WHY"] !== undefined) {
        const cs = checker.getCallSignatures(fieldTs);
        console.error(`[memberwhy] ${checker.typeToString(widened).slice(0,40)} . ${p.name}`
          + ` generic=${generic} sigs=${cs.length} tps=${cs.map((x) => x.getTypeParameters()?.length ?? 0).join("/")}`);
      }
      // A GENERIC callable member is walked SPECULATIVELY: it leaves the
      // shape if it fails, so the attempt runs under a rollback point.
      //
      // This used to sit behind SCRIPTC_GENERIC_SLOT, default OFF, and the
      // reason given for keeping it off was that "the rollback does not undo
      // everything the descent touches". That was true, and the flag was not
      // the fix — the same rollback runs UNGATED at the constraint-erasure
      // site (mapTypeInner's generic-signature rule), so the default lane was
      // never protected from it. It leaked three ways, all now closed in the
      // registries: it TRUNCATED the id arrays, handing a discarded shape's
      // id to the next unrelated one while mapType's un-purgeable WeakMap
      // memo still named it (ShapeRegistry.rollback carries the five-line
      // program that ICEd the compiler on main in the DEFAULT lane); it left
      // every verdict it stamped on state OLDER than the attempt standing
      // (poison, the permanent armLits erasure, a placeholder finalized out
      // from under its owning frame); and the second of its own two failure
      // paths forgot to restore the sensitivity counters the first one
      // restores on purpose.
      const uMark = generic ? ctx.unions.mark() : 0;
      const sMark = generic ? shapes.mark() : 0;
      const ctxResAtTry = contextResolutions;
      const memoSensAtTry = memoSensitivity;
      let specOpen = generic;
      /** Closes the attempt exactly once — `keep` commits, otherwise every
       * trace of it is retracted. */
      const closeSpec = (keep: boolean): void => {
        if (!specOpen) return;
        specOpen = false;
        if (keep) {
          ctx.unions.commit();
          shapes.commit();
          return;
        }
        ctx.unions.rollback(uMark);
        shapes.rollback(sMark);
        // The sensitivity counters are GLOBAL and drive two decisions outside
        // this frame: the recursive fence (a frame whose counter moved
        // refuses to intern by type identity) and the memo cache. A
        // speculative walk that gets thrown away must not move them, or an
        // ENCLOSING legitimate frame judges itself context-sensitive and
        // gives up over work that no longer exists.
        contextResolutions = ctxResAtTry;
        memoSensitivity = memoSensAtTry;
      };
      const auditBefore = generic && specAuditOn
        ? { s: shapes.auditState(), u: ctx.unions.auditState(), log: specAuditLog.length }
        : null;
      // ...and the MEMO, which the rollback below cannot reach. A generic
      // member's attempt descends where the ordinary walk never goes (on
      // zapo: into WaClientPluginContext, down to an open `keyof
      // TPluginEvents`); every refusal it meets on the way was landing in
      // the memo against the real ctx, so the legitimate mapping of
      // WaClientPluginDefinition later read back a null it never earned
      // and WaClientOptions stopped mapping entirely.
      let pt: IrType | null = null;
      let outerResolverHit = false;
      // The attempt is closed EXACTLY ONCE, on every path out of this block
      // including a throw: the `continue`s below retract it, the finally
      // keeps it. An unclosed mark would leave the registry journaling for
      // the rest of the run.
      try {
        // Tag every answer the ENCLOSING mapping's type-parameter resolvers
        // give during this attempt (see the counter restore below): a hit
        // means the attempt depended on an outer instantiation.
        const tagOuter = <A, R>(f: ((a: A) => R | null) | undefined): ((a: A) => R | null) | undefined =>
          f === undefined
            ? undefined
            : (a: A): R | null => {
                const r = f(a);
                if (r !== null) outerResolverHit = true;
                return r;
              };
        // An ADMITTED overload set is tagged the same way as a generic member:
        // its generic overloads bind their own type parameters at the
        // constraint (resolveTypeParam), and that binding is not the enclosing
        // frame's context (see the counter restore below).
        const tagOuterCtx = (c: TypeMapperCtx): TypeMapperCtx => ({
          ...c,
          ...(ctx.resolveTypeParam !== undefined ? { resolveTypeParam: tagOuter(ctx.resolveTypeParam)! } : {}),
          ...(ctx.resolveTypeParamTs !== undefined ? { resolveTypeParamTs: tagOuter(ctx.resolveTypeParamTs)! } : {}),
          ...(ctx.resolveTypeParamTsArms !== undefined ? { resolveTypeParamTsArms: tagOuter(ctx.resolveTypeParamTsArms)! } : {}),
        });
        const tryCtx: TypeMapperCtx = generic
          ? {
              ...tagOuterCtx(ctx),
              speculative: true,
              ...(bodylessOwner ? { declMember: true } : {}),
            }
          : ctx.declMember !== true && (libBagMember(p, ctx) || libraryOwnedMember(p, ctx)) && hasCallablePart(fieldTs, checker)
            ? { ...ctx, declMember: true }
            : admittedOverloadSet
              ? { ...tagOuterCtx(ctx), declMember: true }
              : ctx;
        pt = mapType(fieldTs, tryCtx);
        if (pt !== null) pt = undefSlotWiden(pt, fieldTs, tryCtx, checker);
        // A field DECLARED in a `.d.ts` whose IMPLEMENTATION twin this build
        // COMPILES: the twin is the only producer the slot can ever have, and
        // it writes JS — an array literal, whose own inferred type is
        // `readonly (A|B)[]`. A mixed TUPLE in the declaration is the precise
        // spelling of that same runtime array, but it maps to a positional
        // RECORD, so declaration and implementation disagree about the
        // REPRESENTATION and every read across the boundary fences. Map the
        // declaration the way its implementation builds it.
        {
          const viaTwin = declTwinTupleAsArray(p, fieldTs, pt, ctx);
          if (viaTwin !== null) pt = viaTwin;
        }
        if (pt === null && generic) {
          // The member leaves the shape — say so. An exclusion that prints
          // nothing makes the NEXT failure invisible exactly where this
          // change acts (it hid the rest-tuple fence for several rounds).
          mapTrace(`GENMEMBER ${checker.typeToString(widened).slice(0, 40)} . ${p.name} : ${checker.typeToString(fieldTs).slice(0, 70)}`);
          if (auditBefore) specAuditReport(`GENMEMBER ${p.name}`, ctx.unions, shapes, sMark, uMark, auditBefore);
          closeSpec(false);
          continue;
        }
        if (pt !== null && process.env["SCRIPTC_PENDING_WHY"] !== undefined) {
          const anyPend = referencesPendingPlaceholder(pt, ctx.unions, shapes);
          if (anyPend !== null) {
            console.error(
              `[pendwhy] ${generic ? "GEN" : "plain"} ${checker.typeToString(widened).slice(0, 80)} . ${p.name} -> ${anyPend}`,
            );
          }
        }
        if (generic && pt !== null) {
          const pend = referencesPendingPlaceholder(pt, ctx.unions, shapes, new Set(), shapes.pendingIdsInProgress());
          if (pend !== null) {
            // The slot would keep a placeholder whose own frame may still
            // fail; the member leaves the shape instead, exactly as it did
            // before it could map at all.
            if (auditBefore) specAuditReport(`PENDMEMBER ${p.name}`, ctx.unions, shapes, sMark, uMark, auditBefore);
            mapTrace(`PENDMEMBER ${checker.typeToString(widened).slice(0, 40)} . ${p.name} : ${checker.typeToString(fieldTs).slice(0, 70)} -> reaches pending ${pend} (owner ${((o) => (o === undefined ? "?" : checker.typeToString(o).slice(0, 40)))(shapes.ownerOfPending(pend))})`);
            closeSpec(false);
            continue;
          }
        }
      } finally {
        closeSpec(true);
      }
      // A KEPT generic-member attempt resolved type parameters, and each
      // resolution bumped the sensitivity counters. When no resolver of the
      // ENCLOSING mapping answered during the attempt (outerResolverHit), every
      // one of those came from the member's own constraint erasure (constraintErasedCtx binds only the
      // signature's parameters), which is closed: the answer depends on the
      // member's declaration and on nothing about the instantiation that
      // reached this record. Leaving the counters moved made the recursive-
      // shape fence read the frame as context-sensitive, so a record with a
      // `this`-returning member AND a generic one (every EventEmitter
      // subclass) finalized its placeholder and then refused. A failed attempt
      // already restores them; a kept one restores them too, but only when no
      // OUTER resolver answered, so nothing but the closed erasure moved them.
      if ((generic || admittedOverloadSet) && pt !== null && !outerResolverHit) {
        contextResolutions = ctxResAtTry;
        memoSensitivity = memoSensAtTry;
      }
      if (contextResolutions !== ctxResAtTry) sensitiveMembers.push(p.name);
      // tsgo PANICS computing `readonly []` through the symbol-type query
      // (the TupleType conversion — the facade's panic fence answers
      // `any`), which would absorb the whole shape into the dynamic tier.
      // The declaration pins the truth syntactically: a property whose
      // initializer is an EMPTY array literal inside a const assertion IS
      // the empty tuple — map it exactly as the tuple branch does (the
      // unit-element array; see the `[] as const` rule there).
      if ((pt === null || pt.kind === "jsval") && (fieldTs.flags & ts.TypeFlags.Any) !== 0 && constAssertedEmptyArrayProp(p, ctx)) {
        pt = arrayOf(unitOnlyUnion(ctx.unions));
      }
      // Unit-only FIELDS (`{ msg?: undefined }` — the discriminated-union
      // absent-field idiom — and `{ p: undefined }` spellings): the
      // unit-only union. The runtime value is the interned unit, JSON
      // omits the undefined arm exactly like an omitted optional.
      if (pt?.kind === "void" && isUnitOnlyTsType(fieldTs)) pt = unitOnlyUnion(ctx.unions);
      // PROBE(anymember): a bare `any` FIELD declared in a SHIPPED .d.ts
      // (a package's, or a local ambient one) — never one the PROGRAM
      // itself wrote — reads exactly like mapIndexSignatureValue's own
      // `any` exception just above in this file: the slot has exactly one
      // declared name and exactly one runtime store either way, and
      // `any`/`unknown` already intern to the SAME checked-dynamic
      // representation — they differ only in what tsc lets a READ flow
      // into without a cast, settled at the read, not here (see
      // mapIndexSignatureValue's own comment for the full soundness
      // argument).
      //
      // The declaration-file gate is NOT incidental: tests/diagnostics/
      // any-outside-an-index-signature-still-has-no-representation.ts is a
      // committed, pinned-snapshot regression proving the opposite answer
      // for a PROGRAM-authored member (`const rec = { item: {} as any,
      // width: "10px" }` keeps its SC2011 pair on purpose) — the hint
      // there is "restate the type inside the static surface", advice only
      // the type's AUTHOR can act on. A library's own lazy `.d.ts` member
      // (mysql2's `PoolOptions.debug: any`) has no author the program can
      // reach: nothing the caller writes changes the declaration, so the
      // same refusal has no actionable fix behind it and buys nothing by
      // staying a refusal. Every declaration must be in a declaration file
      // (`.every`, not `.some`) so a merged program-side augmentation of an
      // ambient interface still refuses.
      //
      // Does NOT touch mapTypeInner's `any` branch (`ctx.dynamic ? JSVAL :
      // null`) — every OTHER position (a parameter, a local, a return, an
      // array element, and a program-authored record member) still
      // refuses a bare `any` exactly as before. Only a field inside THIS
      // shape-building loop, and only when every declaration of that
      // field is .d.ts-shipped, gets the DYN reading — and only after
      // mapType's ordinary attempt already answered null for being bare
      // `any`.
      if (
        pt === null &&
        (fieldTs.flags & ts.TypeFlags.Any) !== 0 &&
        !ctx.dynamic &&
        checker.declarationsOf(p).length > 0 &&
        checker.declarationsOf(p).every((d) => d.getSourceFile().isDeclarationFile)
      ) {
        pt = DYN;
      }
      // A member that SPELLS `any` / `any[]` in a property declaration
      // (`type BindOpts = { values?: any[] }`): the declared slot is the
      // checked-dynamic one. An object LITERAL's member (`{ item: {} as
      // any }`) is not a spelled declaration and keeps its refusal.
      if (pt === null && !ctx.dynamic && (declSpellsAny(checker.declarationsOf(p)) || declAnnotatedAny(fieldTs, checker.declarationsOf(p)))) {
        pt = DYN;
      }
      // An INTERFACE / type-literal member named `constructor` declares what every plain object inherits from
      // Object.prototype (mysql2's `RowDataPacket { constructor: { name: 'RowDataPacket' } }`): the member is not own
      // data, so a check-and-extract that demanded it as an own key rejected every real row ("expected array | ... at
      // $[0], got array"), while Node never looks. The slot is the checked-dynamic one: the builder reads it through the
      // member walk (the inherited function when no own key exists) and the matcher accepts any value. A class's own
      // `constructor` is a method declaration, not a property signature, and is untouched.
      if (
        pt !== null &&
        pt.kind === "record" &&
        p.name === "constructor" &&
        !ctx.dynamic &&
        checker.declarationsOf(p).length > 0 &&
        checker.declarationsOf(p).every((d) => ts.isPropertySignature(d))
      ) {
        pt = DYN;
      }
      // dyn FIELDS map now (`{ v: unknown }`, `[string, unknown]` tuples):
      // the slot carries a dyn value exactly like an `unknown`-valued
      // overflow entry — same RC adapters, same dynFrom conversion on the
      // way in, same checked casts on the way out. (JSON.stringify of a
      // dyn-field-bearing shape keeps its fence: jsonSafe stays false.)
      if (!pt || pt.kind === "void") {
        mapTrace(`MEMBER ${checker.typeToString(widened).slice(0, 46)} . ${p.name} : ${checker.typeToString(fieldTs).slice(0, 60)}`);
        return null;
      }
      // A DATA property spelled like a reserved accessor slot (`{ "%get:x":
      // v }` — a string-literal key): mapping it would collide with the
      // accessor dispatch, so the shape stays unmapped.
      if (accessorSlotProp(p.name) !== null) return null;
      // A bare jsval FIELD absorbs the record: shapes have no handle slot
      // (the IR forbids jsval fields — no JSON story), while an island
      // OBJECT holds engine values natively — `{ model: gateway(id),
      // prompt }` is one island object, built field by field (jsval
      // members as the same handle, static members marshaled). jsval-
      // BEARING composite fields (`content: any[]`) keep their static
      // shape — the lift covers them.
      if (pt.kind === "jsval") return JSVAL;
      if (writtenUntyped.size !== 0 && checker.declarationsOf(p).some((d) => writtenUntyped.has(d))) pt = DYN;
      // A promise field some literal fills with `Promise.resolve(null as
      // never)`: node's promise FULFILS with `null` there, at a slot whose
      // declared payload is a record. No representation holds that, so the
      // field's payload becomes VOID -- the promise stays a promise (it
      // settles, and a rejection still propagates), and every attempt to
      // READ the fulfillment value refuses at compile time instead of
      // answering. A null ARM was tried first and rejected: it makes the
      // await's value a union that the checker still calls the record, so
      // the checker-trusted extraction throws where node answers `null`.
      // Refusing is the only answer that is never wrong.
      if (pt.kind === "promise" && ctx.nullPayloadPromiseProp?.(p) === true) {
        pt = { kind: "promise", inner: VOID };
      }
      fields.push({ name: p.name, type: pt });
    }
    // getPropertiesOfType yields DECLARATION order (interface/alias/literal
    // source order) — captured before the canonical sort so Object.keys/
    // entries/values can emit it (SEMANTICS.md 36). Two rules compose:
    // accessor slots stay out like every '%'-field (key-order surfaces
    // over accessor-carrying shapes fence by name at their lowerings),
    // and JS's own-key order applies — integer-like keys (canonical array
    // indices, from folded numeric computed keys and quoted numeric keys)
    // enumerate FIRST ascending, then string keys in insertion order
    // (OrdinaryOwnPropertyKeys) — Object.keys/JSON/inspect all read it.
    // The optional members a cast reads off this type though it does not declare them (see TypeMapperCtx.demandedOptionalMembers).
    // Each is an undefined-armed slot, so a value that never sets it reads undefined exactly as before.
    for (const d of ctx.demandedOptionalMembers?.(widened) ?? []) {
      if (fields.some((f) => f.name === d.name)) continue;
      const dt = mapType(d.type, ctx);
      if (dt !== null && dt.kind === "union") fields.push({ name: d.name, type: dt });
    }
    const ownOrder = fields.filter((f) => accessorSlotProp(f.name) === null).map((f) => f.name);
    // A module namespace object lists its names sorted, not in source order (`typeof import("./m")`, held as a record).
    const declaredOrder = esOwnKeyOrder((widened.getSymbol()?.flags ?? 0) & ts.SymbolFlags.ValueModule ? ownOrder.sort() : ownOrder);
    // The full literal order with each accessor placed where it is declared
    // (its getter and setter slots collapse to one property name).
    const keyOrderAll: string[] = [];
    for (const f of fields) {
      const acc = accessorSlotProp(f.name);
      const n = acc !== null ? acc.prop : f.name;
      if (!keyOrderAll.includes(n)) keyOrderAll.push(n);
    }
    const keyOrder = fields.some((f) => accessorSlotProp(f.name) !== null) ? esOwnKeyOrder(keyOrderAll) : undefined;
    fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return {
      fields,
      ...(indexValue ? { indexValue } : {}),
      declaredOrder,
      ...(keyOrder ? { keyOrder } : {}),
      ...(sensitiveMembers.length > 0 ? { sensitiveMembers } : {}),
    };
  }
}

/* ── Component-fence classification (SC2009) ───────────────────────────────
 * badType's post-hoc classifiers: given a type mapType REJECTED, decide
 * whether the failure lives in a COMPONENT of an otherwise supported shape
 * — and if so, name it. Pure description: these run only on the failure
 * path (the build already carries a diagnostic for the site), mirror
 * mapType's own rules, and never change what maps. Probing through mapType
 * here is safe for the same reason badType's dynamic probe is: anything
 * interned on the way belongs to a build that is not emitted. */

/** The recognized stdlib containers and the slot name each type-argument
 * position plays in their messages. */
const STDLIB_CONTAINERS: Record<string, { role: (i: number) => string }> = {
  Map: { role: (i) => (i === 0 ? "key" : "value") },
  ReadonlyMap: { role: (i) => (i === 0 ? "key" : "value") },
  Set: { role: () => "element" },
  ReadonlySet: { role: () => "element" },
  Promise: { role: () => "value" },
  Generator: { role: (i) => ["yield", "return", "next"][i] ?? "channel" },
  AsyncGenerator: { role: (i) => ["yield", "return", "next"][i] ?? "channel" },
  AsyncIterator: { role: (i) => ["yield", "return", "next"][i] ?? "channel" },
  AsyncIterableIterator: { role: (i) => ["yield", "return", "next"][i] ?? "channel" },
};

/** The `string | object`-family collapse domain (mapTypeInner's union
 * rule): arms the checked-dynamic representation holds FAITHFULLY, so a
 * union carrying a dyn arm beside only these maps to DYN wholesale.
 * Scalars and units are the checked-dynamic tree's own kinds (value-exact ===/typeof);
 * records and arrays qualify exactly when the dynFrom conversion can
 * build them (canConvertToDyn — JSON-safe data plus bytes-bearing
 * composites), entering as dyn data under the documented deep-copy
 * stance. Everything else — class instances, Maps/Sets, functions
 * (closure identity and `x === String` narrowing live in the typed union
 * machinery), promises, regexes, generators, handles, nested unions —
 * would DEGRADE (identity, methods, dispatch) riding dyn, so those arms
 * keep their existing homes and fences. */
/** The standard library's `Blob` (mysql2's `ExecuteValues` names it). */
function isStdlibBlob(t: ts.Type, ctx: TypeMapperCtx): boolean {
  const sym = t.getSymbol();
  return sym?.name === "Blob" && ctx.checker.declarationsOf(sym).some((d) => ctx.isStdlibFile(d.getSourceFile()));
}

export function dynSubsumableUnionArm(arm: IrType, ctx: TypeMapperCtx): boolean {
  switch (arm.kind) {
    case "dyn":
    case "f64":
    case "string":
    case "bool":
    case "undefinedT":
    case "nullT":
      return true;
    case "record":
    case "array":
      return canConvertToDyn(arm, (id) => ctx.shapes.get(id), (id) => ctx.unions.get(id));
    default:
      return false;
  }
}

/** True when `typeof` on this arm answers something OTHER than "object", so a
 * `typeof` test tells it apart from a promise sibling (typeofAnswer in
 * lower-exprs is the authority on the answers; this is the object/non-object
 * split it induces). */
function typeofSplitsFromObject(arm: IrType): boolean {
  switch (arm.kind) {
    case "f64":
    case "string":
    case "bool":
    case "func":
    case "symbol":
    case "bigint":
      return true;
    default:
      return false;
  }
}

/** Whether every arm of a candidate compiled union has a runtime home —
 * mapTypeInner's union rule, lifted so the PAYLOAD of an all-promise union
 * can be judged by exactly the same rules as a union spelled directly.
 * Sharing the predicate is the point: a payload that has no representation
 * on its own must not acquire one by arriving inside a promise. */
function unionArmsHaveHomes(arms: IrType[], unions: UnionRegistry): boolean {
  return !arms.some(
    (a) =>
      a.kind === "void" || a.kind === "union" ||
      // MAP and SET arms map anywhere, in any number: `instanceof Map` /
      // `instanceof Set` lower to the runtime TAG compare (an OR over the
      // arms when several share the constructor), and members dispatch on
      // the tag (lowerUnionContainerDispatch). REGEX arms map anywhere
      // too: `x instanceof RegExp` is their narrowing test (the
      // skip-utility `string | RegExp` shape), and the arm rides the ref
      // machinery like array regex elements.
      a.kind === "dyn" ||
      // Generator arms follow the map/set rule: no narrowing test.
      a.kind === "generator" ||
      // Func arms map beside ANY sibling: `typeof x === "function"`
      // is the narrowing against data arms (typeofAnswer knows every
      // arm kind), unit TAG tests cover the nullable-callback shape
      // (cb !== null, cb ?? f, cb?.()), and against FUNC siblings
      // (`StringConstructor | NumberConstructor` — the option-table
      // field) closures compare by pointer identity per tag
      // (unionEq), so `x === String` narrows. No restriction left.
      // Promise arms follow the func rule (typeof gives no test
      // against sibling data arms): only the promise-or-absent shape
      // maps — `Promise<T> | undefined`, and `Promise<T> | void`
      // return types whose void part became the undefined arm above.
      // Promise arms need a narrowing test against every sibling DATA
      // arm. `typeof` supplies one whenever the sibling answers
      // something other than "object" — `typeof v === "string"` splits
      // `string | Promise<string>` exactly, which is the shape a
      // resolver option takes (`T | (() => T | Promise<T>)`).
      //
      // Against another "object" answer `typeof` gives nothing, and
      // exactly one shape survives that: the SETTLE-OR-VALUE contract
      // `T | Promise<T>`, whose sole consumer is `await` — which needs
      // no test, because the union's own TAG picks the branch
      // (lower-exprs' await lowering). Any other object-flavored
      // sibling, and a second promise arm, stay refused: there the
      // value would have to be told apart to be used at all.
      (a.kind === "promise" &&
        !arms.every((c) => c === a || isUnitType(c) || typeofSplitsFromObject(c)) &&
        !settleOrValueArms(a, arms, unions)),
  );
}

/** Arm kinds with no home in a compiled union (mapTypeInner's union rule):
 * no runtime narrowing test exists against sibling data arms. */
function armHasUnionHome(arm: IrType): boolean {
  switch (arm.kind) {
    case "void":
    case "union":
    case "regex":
    case "generator":
    case "dyn":
      return false;
    // Map and Set arms: anywhere, in any number (`instanceof Map` / `Set` is
    // the tag test, an OR over the arms; members dispatch on the tag).
    // Falls to the default with every other kind that has a home. MUST stay
    // in lockstep with unionArmsHaveHomes.
    // Promise arms map beside unit siblings (the promise-or-absent shape)
    // and beside exactly ONE data sibling that IS their payload (the
    // settle-or-value contract `T | Promise<T>`, whose only consumer is
    // `await` — see mapTypeInner's union rule). Anything else has no
    // narrowing test against them.
    // Promise arms: the mapper's union rule checked the settle-or-value
    // shape exactly, and the explainer cannot see the payload from here, so
    // it defers — an arm that reached this point already passed that rule.
    case "promise":
      return true;
    default:
      return true;
  }
}

/** When an unmapped type is a SUPPORTED container/composite whose failure
 * lives in a component, answer a message tail naming the component (the
 * SC2009 story); null when the shape itself is the blocker (the caller
 * falls through to the other fences). Stdlib container heads (Map, Set,
 * Promise, generators) ALWAYS answer — their shapes have lowerings, so a
 * later "no lowering" claim about them would be false. */
export function describeComponentBlocker(widened: ts.Type, ctx: TypeMapperCtx): string | null {
  const { checker } = ctx;
  const text = (t: ts.Type): string => checker.typeToString(t);

  // Stdlib container references (provenance, not the name — a user's own
  // `interface Map` is a record shape and keeps the record stories).
  const psym = widened.getSymbol();
  const container =
    psym !== undefined &&
    Object.prototype.hasOwnProperty.call(STDLIB_CONTAINERS, psym.name) &&
    checker.declarationsOf(psym).some(
      (d) => ts.isInterfaceDeclaration(d) && ctx.isStdlibFile(d.getSourceFile()),
    )
      ? psym.name
      : undefined;
  if (container !== undefined) {
    const spec = STDLIB_CONTAINERS[container]!;
    const args = checker.getTypeArguments(widened as ts.TypeReference);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      const role = spec.role(i);
      const mapped = mapType(arg, ctx);
      if (!mapped) {
        return `the ${container} shape is supported, but its ${role} type '${text(arg)}' does not compile`;
      }
      if ((container === "Map" || container === "ReadonlyMap") && i === 0 && !isSupportedMapKey(mapped)) {
        return `the ${container} shape is supported, but keys are limited to numbers and strings — '${text(arg)}' is outside that domain`;
      }
      if ((container === "Map" || container === "ReadonlyMap") && i === 1 && !isSupportedMapValue(mapped)) {
        return `the ${container} shape is supported, but '${text(arg)}' values have no Map slot yet (symbols, bigints, generators and the runtime handle types stay out)`;
      }
      if ((container === "Set" || container === "ReadonlySet") && !isSupportedSetElem(mapped)) {
        return `the ${container} shape is supported, but elements are limited to numbers and strings — '${text(arg)}' is outside that domain`;
      }
    }
    // Every argument passed the per-slot checks and the type still failed:
    // a composition rule the slots alone don't show (a generator's channel
    // interplay, a promise wrapper rule). Still the container's story.
    return `the ${container} shape is supported, but this instantiation's type arguments are outside the supported set`;
  }

  // Arrays: the element is the failure by construction (a mappable element
  // makes the array map).
  if (checker.isArrayType(widened)) {
    const elemTs = checker.getTypeArguments(widened as ts.TypeReference)[0];
    if (elemTs === undefined) return null;
    const elem = mapType(elemTs, ctx);
    if (!elem) {
      return `the array shape is supported, but its element type '${text(elemTs)}' does not compile`;
    }
    return `the array shape is supported, but '${text(elemTs)}' elements have no array representation yet`;
  }

  // Tuples: name the first element whose type does not map. Optional/rest
  // tuples in static builds are dynamic-representable and never get here
  // (badType's dynamic probe speaks first).
  if (checker.isTupleType(widened)) {
    for (const arg of checker.getTypeArguments(widened as ts.TypeReference)) {
      const et = mapType(arg, ctx);
      if (et?.kind === "void" && isUnitOnlyTsType(arg)) continue;
      if (!et || et.kind === "void") {
        return `the tuple shape is supported, but its element type '${text(arg)}' does not compile`;
      }
    }
    return null;
  }

  // Unions: name the first arm that does not compile, or the first mapped
  // arm kind with no union home. Unions have no symbol, so a null answer
  // falls through to the residual fence, never to a false lib claim.
  if (widened.isUnionType()) {
    const parts = ts.constituentTypes(widened);
    const UNIT = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null;
    const dataArms = parts.filter((p) => (p.flags & UNIT) === 0);
    // A union carrying an 'object'/'unknown'-flavored arm rides the
    // checked-dynamic representation WHOLESALE when every sibling is
    // dyn-subsumable (mapTypeInner's collapse) — so when such a union
    // still failed, the story is the sibling that CANNOT ride the
    // collapse, never the dyn arm itself.
    const mappedArms = dataArms.map((p) => ({ p, mapped: mapType(p, ctx) }));
    if (mappedArms.some(({ mapped }) => mapped?.kind === "dyn")) {
      const blocker = mappedArms.find(
        ({ mapped }) => mapped !== null && !dynSubsumableUnionArm(mapped, ctx),
      );
      if (blocker) {
        return `the union shape is supported, and unions in the 'string | object' family ride the checked-dynamic representation wholesale, but '${text(blocker.p)}' arms have a typed representation whose semantics (identity, methods, dispatch) do not survive that collapse`;
      }
      // Every sibling subsumable and the union STILL failed: the
      // recursive-placeholder fence (a degenerate spelling) — no per-arm
      // story is true, so the residual fence speaks.
      return null;
    }
    for (const { p: part, mapped } of mappedArms) {
      if (!mapped) {
        return `the union shape is supported, but its arm '${text(part)}' does not compile`;
      }
      // Mirror the mapper's nested-union SPLICE: a substituted arm that
      // mapped to a finalized union is flattened before the home rules run,
      // so it is never itself the blocker — the honest story is one of the
      // arms it contributed, and the loop keeps looking. Only a PENDING
      // placeholder (no arms to splice) is still blamed here, which is
      // exactly what the mapper refused.
      if (mapped.kind === "union") {
        const inner = ctx.unions.get(mapped.unionId);
        if (inner !== undefined && !ctx.unions.isPending(mapped.unionId) && inner.arms.length > 0) {
          continue;
        }
      }
      if (!armHasUnionHome(mapped)) {
        return `the union shape is supported, but '${text(part)}' arms have no home in a compiled union yet (no runtime narrowing test exists against sibling arms)`;
      }
    }
    return null;
  }

  // Single-signature, non-generic function types: rest parameters, a
  // parameter type, or the return type carries the failure. (Generic and
  // overloaded signatures have their own fences — SC2005/SC2007 — and
  // badType runs those first.)
  const callSigs = checker.getCallSignatures(widened);
  if (callSigs.length === 1) {
    const sig = callSigs[0]!;
    if (sig.getTypeParameters().length > 0) return null;
    const sigDecl = checker.signatureDeclaration(sig);
    if (
      sigDecl !== undefined &&
      ts.isFunctionLike(sigDecl) &&
      (sigDecl.parameters.filter((dp) => !(ts.isIdentifier(dp.name) && dp.name.text === "this")).length !== sig.getParameters().length ||
        bodyReadsArgumentsLocal(sigDecl as { body?: ts.Node }))
    ) {
      return `the function shape is supported, but its signature is variadic ('arguments'-reading), and a compiled signature is fixed-arity`;
    }
    for (const p of sig.getParameters()) {
      const decl = checker.valueDeclarationOf(p);
      if (decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined) {
        return `the function shape is supported, but its rest parameter '${p.name}' has no compiled calling convention yet (a compiled signature is fixed-arity)`;
      }
      const pTs = checker.getTypeOfSymbol(p);
      if (!mapType(pTs, ctx)) {
        return `the function shape is supported, but its parameter '${p.name}' has type '${text(pTs)}', which does not compile`;
      }
    }
    const retTs = checker.getReturnTypeOfSignature(sig);
    if ((retTs.flags & ts.TypeFlags.Never) === 0 && !mapType(retTs, ctx)) {
      return `the function shape is supported, but its return type '${text(retTs)}' does not compile`;
    }
    return null;
  }

  return null;
}

/** A library-interface member (`Readonly<Date>`-style bag, see
 * mapRecordTypeInner): a property or method signature declared in the
 * standard library's interfaces. Shared by the record walk and its blocker
 * description so the two agree on which members are declMember closures. */
function libBagMember(p: ts.Symbol, ctx: TypeMapperCtx): boolean {
  if (ctx.dynamic) return false;
  const ds = ctx.checker.declarationsOf(p);
  return ds.length > 0 && ds.every(
    (d) =>
      (ts.isPropertySignature(d) || d.kind === ts.SyntaxKind.MethodSignature) &&
      ts.isInterfaceDeclaration(d.parent) &&
      d.getSourceFile().isDeclarationFile &&
      (ctx.isStdlibFile?.(d.getSourceFile()) ?? false),
  );
}
/** A member whose declarations are all in a package's own code: its .d.ts
 * (not the standard library) or its provenance-attested source. Its `any`
 * positions are the library author's lazy `any` (see ctx.declMember), so the
 * member's signature maps under declMember. A program-authored member keeps
 * every refusal. */
function libraryOwnedMember(p: ts.Symbol, ctx: TypeMapperCtx): boolean {
  if (ctx.dynamic) return false;
  const ds = ctx.checker.declarationsOf(p);
  return ds.length > 0 && ds.every((d) => {
    const sf = d.getSourceFile();
    return (sf.isDeclarationFile && !ctx.isStdlibFile(sf)) || isProvenanceSourceFile(sf.fileName);
  });
}
function hasCallablePart(t: ts.Type, checker: ts.TypeChecker): boolean {
  return checker.getCallSignatures(t).length > 0 ||
    (t.isUnionType() && ts.constituentTypes(t).some((c) => checker.getCallSignatures(c).length > 0));
}

/** WHY a type that only the dynamic mapping accepts has no static one: the path from the type to the first part the static mapping
 * refuses, `readonly AnyBulkWriteOperation<S>[] > { deleteOne: DeleteOneModel<S> } > deleteOne > DeleteOneModel<S> > filter > Filter<S>`.
 * It descends the array element, the first union arm, the first intersection part and the first record member that maps to nothing
 * statically, and stops at the first type with no part to blame (the leaf). Null when the type itself maps. Probing is safe: a
 * diagnostic means this build already failed. */
export function describeStaticBlockerPath(type: ts.Type, ctx: TypeMapperCtx): string | null {
  const { checker } = ctx;
  const steps: string[] = [];
  const seen = new Set<ts.Type>();
  const refuses = (t: ts.Type): boolean => mapType(t, ctx) === null;
  let cur = type;
  for (let depth = 0; depth < 12; depth++) {
    if (!refuses(cur) || seen.has(cur)) return steps.length > 0 ? steps.join(" > ") : null;
    seen.add(cur);
    steps.push(checker.typeToString(cur));
    let next: ts.Type | undefined;
    if (checker.isArrayLikeType(cur) && !checker.isTupleType(cur)) {
      const args = checker.getTypeArguments(cur as ts.TypeReference);
      next = args.find(refuses);
    } else if (cur.isUnionType() || cur.isIntersectionType()) {
      next = ts.constituentTypes(cur).find(refuses);
    } else if ((cur.flags & ts.TypeFlags.Object) !== 0 && checker.getCallSignatures(cur).length === 0) {
      for (const p of checker.getPropertiesOfType(cur)) {
        const pt = checker.getTypeOfSymbol(p);
        if (refuses(pt)) {
          steps.push(p.name);
          next = pt;
          break;
        }
      }
    }
    if (next === undefined) return steps.join(" > ");
    cur = next;
  }
  return steps.join(" > ");
}

/** The record-member arm of the component fence: a USER record shape
 * blocked by ONE member's type. Runs AFTER badType's stdlib/npm/index-
 * signature routing, so what reaches it is a plain data shape; a null
 * answer (no member pinpointed — provenance fences, accessor rules, shape
 * knots) keeps the residual SC2001 story. */
export function describeRecordMemberBlocker(widened: ts.Type, ctx: TypeMapperCtx): string | null {
  const { checker } = ctx;
  if ((widened.flags & ts.TypeFlags.Object) === 0) return null;
  if (checker.getCallSignatures(widened).length > 0) return null;
  if (checker.getConstructSignatures(widened).length > 0) return null;
  if (checker.isTupleType(widened) || checker.isArrayLikeType(widened)) return null;
  if (checker.getIndexInfosOfType(widened).length > 0) return null;
  const widenedSym = widened.getSymbol();
  if (widenedSym !== undefined && (widenedSym.flags & ts.SymbolFlags.Enum) !== 0) return null;
  const computed = isMappedShape(widened);
  for (const p of checker.getPropertiesOfType(widened)) {
    // Accessor members and symbol-keyed members have their own multi-shaped
    // rules (mapRecordTypeInner) — no single-member claim is honest there.
    if ((p.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) !== 0) continue;
    if (p.name.startsWith("__@")) continue;
    // Computed shapes over LIBRARY members (`Readonly<Date>`): the record
    // fence there is per-member PROVENANCE (mapRecordTypeInner's rule), not
    // any one member's type — that story stays with the residual fence.
    if (computed && checker.declarationsOf(p).some((d) => d.getSourceFile().isDeclarationFile)) {
      return null;
    }
    const fieldTs = checker.getTypeOfSymbol(p);
    // WALLB_OVERLOAD_DECLINE_MARKER: mirror mapRecordTypeInner's admission
    // (same two predicates) so the blocker DESCRIPTION agrees with what
    // the shape builder actually does.
    // Map the member the way mapRecordTypeInner's member walk maps it: a
    // library-bag callable or an admitted overload set is a declMember there
    // (its own signature is the closure, see tryCtx). Mapping it with the
    // bare context refuses every ordinary method, so the first method of the
    // interface was named as the blocker whatever the real one was.
    const descAdmittedOverloadSet = isOverloadSetMember(fieldTs, checker) && !hasStdlibSignature(fieldTs, checker, ctx);
    const descCtx: TypeMapperCtx =
      ctx.declMember !== true && (((libBagMember(p, ctx) || libraryOwnedMember(p, ctx)) && hasCallablePart(fieldTs, checker)) || descAdmittedOverloadSet)
        ? { ...ctx, declMember: true }
        : ctx;
    // A GENERIC callable member leaves the shape speculatively (its mapping
    // is never the blocker), UNLESS it is an admitted overload set: that is
    // one merged closure the walk maps and can refuse (ioredis's vsim).
    if (isGenericCallableMemberType(fieldTs, checker) && !descAdmittedOverloadSet) continue;
    let pt = mapType(fieldTs, descCtx);
    if (pt?.kind === "void" && isUnitOnlyTsType(fieldTs)) pt = unitOnlyUnion(ctx.unions);
    // PROBE(anymember): mirror mapRecordTypeInner's bare-`any` member
    // carve-out (same file, see its own comment, including why it is
    // gated on every declaration being .d.ts-shipped) so this DESCRIPTION
    // agrees with what the shape builder actually admits — otherwise a
    // record with a bare-`any` member AND a separately-blocked member
    // would misattribute the blame to the (now-admitted) `any` field
    // instead of the real blocker.
    if (
      pt === null &&
      (fieldTs.flags & ts.TypeFlags.Any) !== 0 &&
      !ctx.dynamic &&
      checker.declarationsOf(p).length > 0 &&
      checker.declarationsOf(p).every((d) => d.getSourceFile().isDeclarationFile)
    ) {
      continue;
    }
    if (pt === null && !ctx.dynamic && (declSpellsAny(checker.declarationsOf(p)) || declAnnotatedAny(fieldTs, checker.declarationsOf(p)))) continue;
    if (!pt || pt.kind === "void") {
      const fieldText = checker.typeToString(fieldTs);
      // A generic class reference inside the member that has no object type says why (Lowerer.classRejections): without it the
      // blocker is a class the diagnostics never mention.
      let because = "";
      if (ctx.classRejections !== undefined) {
        for (const [ref, why] of ctx.classRejections) {
          if (fieldText.includes(ref)) { because = ` - the class instance '${ref}' has no form: ${why}`; break; }
        }
      }
      return `the record shape is supported, but its member '${p.name}' has type '${fieldText}', which does not compile${because}`;
    }
  }
  // No member refuses on its own: the record refers back to itself through a
  // member whose mapping depends on the enclosing context (mapRecordType's
  // knot branch). That refusal printed nothing before; name the member.
  const knot = knotSensitiveMembers.get(widened);
  if (knot !== undefined && knot.length > 0) {
    return `the record shape is supported, but its member '${knot[0]}' depends on a type parameter of the context it is used in and refers back to the record, so the recursive shape cannot be interned`;
  }
  return null;
}
/** The shared element type of a union whose every arm is a tuple, or null.
 * Only spelled when the arms are ALL tuples and every element maps to the
 * same IR type -- a literal row table. Anything heterogeneous keeps the
 * ordinary union treatment, where the arms carry their own shapes. */
function uniformTupleUnionElem(t: ts.UnionType, ctx: TypeMapperCtx): IrType | null {
  const parts = ts.constituentTypes(t);
  if (parts.length < 2) return null;
  const checker = ctx.checker;
  let elem: IrType | null = null;
  for (const part of parts) {
    if (!checker.isTupleType(part)) return null;
    const args = checker.getTypeArguments(part as ts.TypeReference);
    if (args.length === 0) return null;
    for (const a of args) {
      const mapped = mapType(a, ctx);
      if (mapped === null || mapped.kind === "void") return null;
      if (elem === null) elem = mapped;
      else if (typeKey(elem) !== typeKey(mapped)) return null;
    }
  }
  return elem;
}
