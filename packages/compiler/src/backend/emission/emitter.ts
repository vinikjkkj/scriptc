/* IR → C. Three-address style: every IR expression lands in a fresh C temp.
 * Verbose (clang -O2 erases it) but buys three things: short-circuit
 * emission is trivially correct, reference counting has one mechanical
 * hook point, and the output shape is already close to a CFG lowering.
 *
 * RC ownership discipline (stated here; the LLVM twin is backend/llvm/emitter.ts):
 * - every refcounted temp (isRefCounted kinds) holds an owned (+1) reference;
 * - varDecl/assign/return/call-argument MOVE that ownership (the temp is
 *   struck from its release list); everything else borrows;
 * - each statement releases its remaining refcounted temps when it ends;
 * - each scope releases the refcounted locals declared in it when it exits;
 * - callees own their params and release them on exit (callers pass +1);
 * - `return` first releases pending temps and every in-scope refcounted
 *   local.
 *
 * RC dispatch is type-directed: frames and scopes carry {name, type} so a
 * release always knows which scr_*_release to call. `isRefCounted` in
 * nodes.ts is the membership test — no `kind === "string"` checks here.
 *
 * The generated C is a debugging surface: locals keep their TS names inside
 * the mangled form and every statement carries a `source line` comment.
 */
import { unionCheckModule, unionCheckFunction, unionCheckValue } from "../union-check.js";
import { textBlocks } from "../text-blocks.js";
import { pinnedGlobals } from "../pinned-globals.js";
import { bestRank, cDefinedNames, cPrototype, extractCFunctionChunks, hotFirst, literalRefs, markUsedDefinitions, stableByRank, type LayoutOrder } from "../layout-order.js";
import { strLiteralCap } from "../str-literal-cap.js";
import { canonPlanOf } from "../../ir/num-canon.js";
import { rawReceivers } from "../../ir/f64-raw.js";
import { BORROW_SUFFIX, borrowedParams } from "../../ir/borrow-params.js";
import { CLOSURE_C_STRUCT, closureStaticCInit } from "../closure-layout.js";
import type {
  IrGlobal,
  IrRecordShape,
  IrExpr,
  IrFfiImport,
  IrFunction,
  IrLocal,
  IrModule,
  IrStmt,
  IrType,
  IrUnionDef,
  SrcLoc,
} from "../../ir/nodes.js";
import { DYN, funcOf, moduleBoxesEmitters, moduleUsesEmitter, moduleUsesTextMb, moduleUsesDc, isRefCounted, isUnitType, mapOf, moduleEmbedsCompressedNpm, moduleUsesAbortSignal, moduleUsesChildStream, moduleUsesDgram, moduleUsesDynAsync, moduleEmbedsBuiltin, moduleEmbedsNetIsland, moduleUsesFetch, moduleUsesFetchStatic, moduleUsesFetchDispatch, moduleUsesFetchBody, moduleUsesFsWatch, moduleUsesHttp2, moduleUsesHttpServer, moduleUsesNet, moduleUsesRegex, moduleUsesRegexExecDyn, moduleUsesSymbol, moduleUsesFnText, moduleUsesTls, moduleUsesBigInt, moduleUsesWsGlobal, moduleUsesNodeTest, moduleUsesProcessEvents, moduleUsesStream, RUNTIME_EMITTER_CLASS, STRING, VOID, moduleCreatesPromises, moduleUsesUncaughtListener, moduleUsesDateDyn, moduleUsesDynView, moduleUsesDynClass, moduleUsesBytesOwn, moduleUsesAsym , moduleBoxesUrl, moduleBoxesProcStream, moduleUsesEngineFn} from "../../ir/nodes.js";
import { readKindgateDials } from "../kindgate.js";
import { setDynOrderPlan, setDynInspExt } from "../dyn-members.js";
import { orderRecordPlanCached, isRuntimeRootedClassName, moduleUsesObjectWeakKeys, fnNameTableRows, moduleUsesInspColors } from "../../ir/nodes.js";
import {
  mangleAsyncSpawn,
  mangleGenSpawn,
  mangleClassObj,
  mangleField,
  mangleGlobal,
  mangleFnClosure,
  mangleFunction,
  mangleLocal,
  mangleRawParam,
  mangleVtSlot,
  mangleWrapper,
  setShapeTokens,
} from "../mangle.js";
import { cType, releaseCallC, cStringLiteral, cDecl } from "./emit-types.js";
import { computeMayThrow } from "./may-throw.js";
import { dynDesc, unionTruthyHelper, unionEqHelper, unionToStrHelper, unionJoinHelper, jsonWriteHelper, jsonIndentHelper, dynMatchHelper, dynCheckHelper, dynArmHelper, dynFuncBoxHelper, dynToStrHelper, caughtToDynHelper, toDynHelper, dynClassDesc, recordKeyGetHelper, recordKeySetHelper, recordWideHelper } from "./emit-walkers.js";
import { VtSlot, ClassMeta, emitStructDefs, vtEntriesFor, vtSlotParams, emitVtableDecls, emitVtableInstances, emitVtAdapterDefs, emitHierarchyClassHelpers, emitClassObjs, emitCtorThunkDefs, errorVtStampLines, emitterVtStampLines, streamVtStampLines, traceAdapterC, traceArgC, boxNewC, arrNewC } from "./emit-shapes.js";
import { emitCoroFrames, emitCoroSpawns, coroUnwind } from "./emit-coro.js";
import { coroPlans } from "../../ir/coro-plans.js";
import { genCoroUnwind } from "./emit-gen-coro.js";
import { agenSettleThunkFor, emitterBoxedOnFor, emitterTwinOnFor, emitAsyncScaffolding, childDataThunkFor, childExitThunkFor, childExitThunkFor2, closeBindThunkFor, connectSockThunkFor, closeOverrideWrapFor, dgramMsgThunkFor, dnsLookupThunkFor, fsStatThunkFor, netLookupAnswerThunkFor, emitterInvokeThunkFor, streamCbThunkFor, streamDataThunkFor, promiseAdoptAdapterFor, raceAdapterFor, resolveThunkFor, sniAnswerThunkFor } from "./emit-async.js";
import { emitNpmEmbedding, islandAdapter, islandTypedAdapter } from "./emit-island.js";
import { emitFunction, emitBlock, emitStmts, emitStmt, emitTryCatch, emitSwitch, mergeBrace, emitBranchInto, emitCondition } from "./emit-stmts.js";
import fs from "node:fs";
import { servedSourceText } from "../../source-text.js";
import { emitExpr } from "./emit-exprs.js";
import { HelperNamer } from "../helper-names.js";

/** SCRIPTC_RC_SITES=1 at BUILD time: emit the RC-audit per-SITE table — one
 * row per emitted closure body, carrying the source position it was written
 * at, so the exit audit can resolve a live closure's `fn` pointer to a
 * lambda instead of reporting "8690 closure(s)" and stopping there.
 *
 * A switch and not an `#ifdef` because the table is EMITTED C: with the
 * switch off the TU is byte-identical to an uninstrumented build, which is
 * what makes "the instrument changed nothing" checkable by diff rather than
 * by argument. Same unset/empty/"0" contract as SCRIPTC_RC_AUDIT. */
export function rcSitesRequested(): boolean {
  const v = process.env.SCRIPTC_RC_SITES;
  return v !== undefined && v !== "" && v !== "0";
}

/** file:line for a SrcLoc — the backend holds character offsets, not lines,
 * and no SourceFile, so the file is read once and indexed. Only ever called
 * under rcSitesRequested(); an unreadable file degrades to the offset. */
const rcLineIndex = new Map<string, number[] | null>();

/** Drop the line-index cache. Called at the top of every emission, and it is
 * not an optimisation detail: the cache is keyed by absolute path with no
 * invalidation, and `compile()` is a LIBRARY entry point that a single
 * process calls many times (every test file in this repo does). Two builds
 * of different content at the same path — a fixture rewritten between
 * compiles, which is how the tests here work — would otherwise take the
 * first build's line numbers, and a site that names the wrong line is worse
 * than no site at all. Within ONE emission the file cannot change, so
 * clearing per emission keeps every bit of the sharing that matters and
 * bounds the memory to one program's sources. */
export function resetSrcSiteCache(): void {
  rcLineIndex.clear();
}

function lineStartsOf(file: string): number[] | null {
  let starts = rcLineIndex.get(file);
  if (starts === undefined) {
    try {
      // The text the COMPILER SERVED, when it differs from the disk's — a
      // --provenance-sources tree whose own path-alias specifiers were
      // rewritten per tree before tsgo parsed them. A SrcLoc's offset is an
      // offset into THAT text; indexing the disk bytes instead answers a
      // later line the further into the file the site is.
      const text = servedSourceText(file) ?? fs.readFileSync(file, "utf8");
      starts = [0];
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    } catch {
      starts = null;
    }
    rcLineIndex.set(file, starts);
  }
  return starts;
}

/** `file:line:col` for a SrcLoc, degrading to `file@offset` when the source
 * is no longer readable. The one spelling of a SOURCE SITE inside emitted
 * code — `rcSiteLabel` below appends a name to it, and the keyed-read abort
 * (SC9003) passes it as the argument that makes an otherwise nameless
 * process abort say WHERE it happened. */
export function srcSite(loc: { file: string; start: number } | undefined): string {
  if (!loc) return "<unknown>";
  const starts = lineStartsOf(loc.file);
  if (!starts) return `${loc.file}@${loc.start}`;
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= loc.start) lo = mid; else hi = mid - 1;
  }
  return `${loc.file}:${lo + 1}:${loc.start - starts[lo]! + 1}`;
}

export function rcSiteLabel(loc: { file: string; start: number } | undefined, name: string): string {
  if (!loc) return name;
  return `${srcSite(loc)} ${name}`;
}

export function emitModule(mod: IrModule, sourceText?: string): string {
  setDynInspExt(moduleUsesInspColors(mod));
  resetSrcSiteCache();
  return new CEmitter(mod, sourceText).emit();
}

/** The emission the CLI drives: one translation unit for everything a person
 * writes, several for a program that has swallowed an npm graph, decided by
 * emitted size alone. `headerName` is the basename the units include. */
export function emitModuleProgram(
  mod: IrModule,
  sourceText: string | undefined,
  headerName: string,
  layout?: LayoutOrder,
): EmittedProgram {
  setDynOrderPlan(orderRecordPlanCached(mod.classes ?? []));
  setDynInspExt(moduleUsesInspColors(mod));
  resetSrcSiteCache();
  const E = new CEmitter(mod, sourceText);
  E.headerName = headerName;
  E.layoutOrder = layout;
  return E.emitProgram();
}

/** `dst.push(...src)` for a WHOLE FUNCTION BODY, which is unbounded.
 *
 * A spread call passes one argument per element, and an engine's argument
 * list is finite: V8 throws `RangeError: Maximum call stack size exceeded`
 * somewhere north of a hundred thousand. Every other spread-push in the
 * emitter appends a fixed handful of lines and can never reach that, but a
 * function body's line count is the size of the user's function — and a
 * bundler's module initialiser is ONE function holding the whole module.
 * zapo's shipped `spec/proto/index.js` is 1.87 MB of exactly that, so the
 * emitter aborted the build (no `.c` at all, no diagnostic, a stack trace
 * out of the compiler) at the point where the init finally lowered.
 *
 * A loop has no argument list, so the append is bounded only by memory. */
export function appendLines(dst: string[], src: readonly string[]): void {
  for (const line of src) dst.push(line);
}

// Box construction moved onto CEmitter (boxNewC method): obj-kind boxes now
// also carry the payload type's trace entry point, which is type-directed
// through the emitter's cycle analysis.

/** A declared C value with its IR type — the unit frames and scopes track
 * so releases can be type-directed. */
export interface Temp {
  name: string;
  type: IrType;
  /** The value is an INTERNED STATIC — an immortal whose `rc` is SIZE_MAX
   * for the whole run (the string-literal table, emitted by assemble()).
   * `scr_str_retain` is `if (o && o->rc != SIZE_MAX) o->rc++` and
   * `scr_str_release` is `if (!o || o->rc == SIZE_MAX) return`, so on such a
   * value BOTH are exactly no-ops and the emitter may leave them out. The
   * temp still JOINS its frame, so `moveTemp` and every other part of the
   * ownership discipline see it exactly as before — only `releaseFrame`
   * skips it, which is where the bytes were.
   *
   * It is the frame release that mattered, not the retain: the retain is
   * `static inline` in the header (one predicated increment), while the
   * release is a real call re-listed in EVERY unwind epilogue live at that
   * point. On zapo that is 247,886 of 274,263 `scr_str_release` statements
   * — 90.38% (tests/perf/dynpath/litrel.mjs). */
  immortal?: boolean;
}

/** A scope entry: a refcounted local, either held directly or through a
 * capture box (boxed locals release their BOX; the box frees its contents). */
export interface ScopeEntry extends Temp {
  boxed?: boolean;
  /** Declared inside an expression but owned by a block: the declaration need not run on every pass through the block, so each
   * release leaves NULL behind (runtime releases are NULL-tolerant). */
  reset?: boolean;
  /** The local the entry releases, and whether a seqExpr region owns it. */
  local?: string;
  region?: boolean;
}

/** Above this many bytes of emitted C, the program is split into several
 * translation units so `zig cc` can compile them at once instead of leaving
 * five of six cores idle.
 *
 * Measured on the zapobench app, A/B/A/B on one host state, the part count
 * as the only variable: one unit builds in 689 s / 651 s with 312 s / 312 s
 * of that in cc; the split builds in 438 s / 412 s with 91 s / 66 s of cc.
 * **cc 3.96x, the whole build -36.6%.** The single cc1 it replaces was
 * sampled every five seconds for its whole life at a mean of 0.982 cores
 * and a 7.7 GB peak; seven at once peak at 6.7 GB, so this is cheaper in
 * memory too. And the link is not the other half of the story: lld-link on
 * the resulting 25.7 MB PE is 573 ms.
 *
 * The threshold is not a tuning knob, it is a CONTRACT: under it the emitter
 * produces the same bytes it always has, `compileC` builds the same command
 * line, and the binary is identical. Every corpus program is three orders of
 * magnitude under it, so the size classes those programs anchor cannot move
 * (hello-world measured at 657,408 on both sides of this change, which is
 * STATIC_CLASS_RECORDED to the byte). It is deliberately far above anything
 * a human writes by hand: only a program that has swallowed an npm graph
 * gets here. */
const SPLIT_MIN_BYTES = 24 * 1024 * 1024;
/** Target bytes per part once splitting starts, and the ceiling on parts.
 * Both are functions of the PROGRAM, never of the host: two machines with
 * different core counts must emit the same C or the build cache, the
 * provenance manifest and every byte-comparison in the fleet stop working.
 *
 * MEASURED, not chosen. The zapobench emission was redistributed across
 * unit counts and each set compiled and linked (same C every time, only the
 * distribution moving), on six physical cores:
 *
 *   units    1      2      3      4      7     13     25     49
 *   cc (s) 311.8  220.1  119.8   88.4   91.1   79.5   82.4   92.2
 *   exe    27.115 26.274 26.286 26.288 26.297 26.310 26.371 26.421  (MB)
 *
 * Two things fall out. The binary is essentially FLAT in the part count —
 * 2 units to 13 moves it 35 KB — so the count is a free variable for size
 * and should be chosen purely for speed. And the curve is flat from 13 to
 * 25 and worse at 49, so a 16 MB target (which put this program at the old
 * ceiling of 8, and cost 91 s against 80) was leaving time on the table.
 *
 * The threshold stays at 24 MB; what changes is that 24 MB now yields
 * THREE units rather than two. Two units was the worst bargain on the
 * board: 96% of the size cost for 36% of the available speed, because unit
 * 0 carries the prelude, the walkers, the tables and main on top of its
 * body share and one sibling cannot balance it. */
const SPLIT_PART_BYTES = 8 * 1024 * 1024;
const SPLIT_MAX_PARTS = 16;
/** Defined by unit 0 before it includes the shared header: it DEFINES the
 * program's objects, so it must not also declare them. See `declData`. */
const UNIT0_GUARD = "SCR_PROGRAM_UNIT0";

const COLD_ATTR = "__attribute__((cold, noinline)) ";

/** Drop a file-scope `static ` from one emitted line.
 *
 * Only ever applied to lines the emitter itself wrote at column 0, and the
 * emitted object model puts nothing else there: measured on the zapobench
 * TU, all 67,181 `static` tokens are at the start of a line, none indented.
 * A function-local static would be indented and is therefore never touched. */
function stripStatic(line: string): string {
  if (line.startsWith("static ")) return line.slice(7);
  // a cold function's attribute precedes the linkage token (signature())
  if (line.startsWith(COLD_ATTR + "static ")) return COLD_ATTR + line.slice(COLD_ATTR.length + 7);
  return line;
}

/** One emitted program: the shared header (null when there is a single TU)
 * and the translation units, `units[0]` first. */
export interface EmittedProgram {
  header: string[] | null;
  /** Each unit as text blocks (text-blocks.ts). */
  units: string[][];
}

/** How many translation units a program of this body size is emitted as.
 * A pure function of the byte count, so the emitted C is a function of the
 * PROGRAM and of nothing about the machine that compiled it.
 *
 * SCRIPTC_SPLIT_PARTS forces the count. It is a TEST seam, not a way to
 * get the speed-up: the speed-up is on by default above the threshold and
 * there is no flag to ask for it. What the seam buys is a corpus program
 * small enough to gate quickly that still exercises the split path, which
 * the size gate would otherwise leave untested on every program. */
export function splitPartCount(bodyBytes: number): number {
  const forced = process.env["SCRIPTC_SPLIT_PARTS"];
  if (forced !== undefined && forced !== "") {
    const n = Number(forced);
    if (Number.isInteger(n) && n >= 1) return n;
  }
  if (bodyBytes < SPLIT_MIN_BYTES) return 1;
  return Math.max(2, Math.min(SPLIT_MAX_PARTS, Math.ceil(bodyBytes / SPLIT_PART_BYTES)));
}

/** Where main() (or the library's init) turns on the pairing of an error with its dynamic node, resolved once the text is whole. */
const ERROR_PAIRING_MARK = "  /* error pairing */";

/** Only a program that calls into the dynamic tree can hold an error as a dynamic value; every other one must not link the pairing. */
function stampErrorPairing(out: string[]): void {
  const dynamic = out.some((line) => line.includes("scr_dyn_") || line.includes("scr_caught_to_dyn"));
  for (let i = 0; i < out.length; i++) if (out[i] === ERROR_PAIRING_MARK) out[i] = dynamic ? "  scr_error_pairing_init();" : "";
}

export class CEmitter {
  readonly lines: string[] = [];
  indent = 0;
  tempCounter = 0;
  /** The member tables of the field-run loops (ir/field-run-loops.ts) already declared in the function being emitted: run signature -> the static table's name. */
  readonly fieldRunTables = new Map<string, string>();
  /** The linkage token every FILE-SCOPE definition carries. `"static "` for
   * the historical single TU; `""` once the program is split, because a
   * symbol a sibling TU calls cannot have internal linkage.
   *
   * Chosen AFTER the function bodies are emitted (they are what the size
   * gate weighs), so the bodies' own `static ` headers are rewritten in
   * place rather than the whole program being emitted twice. Everything
   * else in the file is assembled after the decision and reads this. */
  link = "static ";
  /** The shared header, when splitting: a declaration for everything the
   * parts define, so any part may name any of it. Empty for a single TU.
   *
   * A declaration this misses is an `implicit declaration` or `undeclared
   * identifier` at compile time, naming the symbol. That is the reason the
   * header is built by the emitter rather than derived textually from the
   * assembled file: the failure mode is loud. */
  readonly hdr: string[] = [];
  /** The basename every unit `#include`s when the program is split. */
  headerName = "scr_program.h";

  /** The header's DATA externs, which unit 0 skips. See `declData`. */
  readonly hdrData: string[] = [];

  /** Declare something in the shared header. A NO-OP for a single TU: there
   * the definition and the declaration are the same line in the same file,
   * and an extra declaration would change bytes that must not change. */
  decl(...lines: string[]): void {
    if (this.link === "") for (const l of lines) this.hdr.push(l);
  }

  /** Declare a file-scope OBJECT in the shared header — and hide that
   * declaration from unit 0, the unit that defines it.
   *
   * `SCR_STR_LIT(n)` expands to an ANONYMOUS struct, and two anonymous
   * structs are distinct types within one translation unit even when they
   * are spelled identically. So `extern SCR_STR_LIT(2) sc_lit_3;` followed
   * by `SCR_STR_LIT(2) sc_lit_3 = {...}` in the same file is
   * "redefinition with a different type" — 12,097 times over on a program
   * like zapo's. Across units the two ARE compatible (C11 6.2.7), which is
   * exactly the case that matters. The interned closures have the same
   * shape and the same problem.
   *
   * Rather than special-case the anonymous ones, every object extern goes
   * behind the same guard: unit 0 defines the data and needs no
   * declaration of it, and the ordering inside unit 0 is then byte-for-byte
   * the ordering the single-TU file has always had. */
  declData(...lines: string[]): void {
    if (this.link === "") for (const l of lines) this.hdrData.push(l);
  }

  /** A file-scope DATA definition that historically sits in the walker
   * PROTOTYPE block. In one TU it stays exactly there. Split, a definition
   * cannot be in a header eight TUs include — it moves to the definitions
   * unit and the header takes an `extern` for it instead. */
  walkerData(declLine: string, ...defLines: string[]): void {
    if (this.link === "") {
      this.hdrData.push(declLine);
      // NOT walkerDefs: this data sits in the PROTOTYPE block because the
      // converters that take its address are defined below it, and
      // `walkerDefs` is below them. Moved there it became `use of
      // undeclared identifier 'sc_dcl_0'` in the very unit that defines it.
      for (const l of defLines) this.promotedData.push(l);
      return;
    }
    // Interned while the BODIES were being emitted, which is before the
    // split is decided. Remember where it landed so the decision can move
    // it; see `promoteInternedToExternal`.
    this.pendingWalkerData.push({ at: this.walkerProtos.length, count: defLines.length, decl: declLine });
    for (const l of defLines) this.walkerProtos.push(l);
  }

  /** Walker DATA written into the prototype block before the split was
   * decided: `{ at, count }` into `walkerProtos`, plus its declaration. */
  private readonly pendingWalkerData: { at: number; count: number; decl: string }[] = [];

  /** The walker DATA definitions, once they are external: emitted in unit 0
   * at the exact position the prototype block used to hold them, which is
   * above every converter that takes their address. */
  private readonly promotedData: string[] = [];

  /** Turn the thunks and walkers interned DURING body emission external.
   *
   * They are interned lazily, from the body that first needs one, so they
   * are written before the size gate has weighed the bodies and they carry
   * `static `. Left that way, a part that calls one gets the prototype out
   * of the shared header and the linker gets `undefined symbol: sc_jw_0` —
   * loud, and 34 of the corpus's programs hit it the first time this ran.
   *
   * Their DATA entries move too: a definition cannot live in a header eight
   * units include. */
  private promoteInternedToExternal(): void {
    // Reverse order so an earlier splice cannot move a later index.
    // Reverse order so an earlier splice cannot move a later index; the
    // definitions are then put back in their original relative order.
    const moved: string[][] = [];
    for (let i = this.pendingWalkerData.length - 1; i >= 0; i--) {
      const p = this.pendingWalkerData[i]!;
      moved.push(this.walkerProtos.splice(p.at, p.count));
      this.hdrData.push(p.decl);
    }
    for (let i = moved.length - 1; i >= 0; i--) {
      for (const l of moved[i]!) this.promotedData.push(stripStatic(l));
    }
    this.pendingWalkerData.length = 0;
    for (let i = 0; i < this.walkerProtos.length; i++) {
      // A static data PROTOTYPE (`static const T name;`, a tentative definition) becomes an extern declaration: stripped to a bare
      // `const T name;` it would define the object in every unit that includes the header (sc_velem_N, multiple definition).
      const l = this.walkerProtos[i]!;
      this.walkerProtos[i] = /^static const [A-Za-z_][A-Za-z0-9_ *]*;/.test(l) ? `extern ${l.slice(7)}` : stripStatic(l);
    }
    for (let i = 0; i < this.walkerDefs.length; i++) {
      this.walkerDefs[i] = stripStatic(this.walkerDefs[i]!);
    }
  }

  /** Where a PROTOTYPE goes. Splitting moves the whole declaration surface
   * into the shared header; a single TU keeps every prototype exactly where
   * it has always been, so the file is byte-for-byte the historical one. */
  protoOut(out: string[]): string[] {
    return this.link === "" ? this.hdr : out;
  }
  /** Interned string literals: UTF-8 text → static symbol name. */
  readonly literals = new Map<string, string>();
  /** Interned unit-armed union instances: "unionId:tag" → static symbol.
   * A unit arm (undefined/null) has no payload, so every instance of one
   * (union, tag) pair is identical — ONE immortal (rc == SIZE_MAX) static
   * serves them all. Immortals are skipped by retain/release and by the
   * cycle collector's child filter (SCR_CYC_SKIP), so the missing cycle
   * header is fine even when a traced container points at one. */
  readonly unitInstances = new Map<string, string>();
  /** Interned bigint literals: the literal's spelling -> { static symbol, 32-bit limbs, least significant first }. A literal is an
   * immortal static (rc == SIZE_MAX) built here, so evaluating it costs no parse and no allocation. */
  readonly bigInstances = new Map<string, { sym: string; limbs: number[] }>();
  /** Interned regex literals: "<flags>/<pattern>" → static symbol. One
   * immortal (rc == SIZE_MAX) ScrRegex per distinct (pattern, flags) pair —
   * the bytecode slot starts NULL and the runtime compiles it lazily on
   * first use. The source/flags strings ride the ordinary literal table. */
  readonly regexInstances = new Map<string, string>();
  /** Interned tagged-template strings objects: per-site key → symbol +
   * cooked spans. One immortal (rc == SIZE_MAX) ScrArr of interned string
   * literals per template-literal SITE — the spec's per-occurrence
   * identity: the same site evaluated twice hands the tag the same array,
   * two sites never share even with identical text. */
  readonly templateStringsInstances = new Map<string, { sym: string; cooked: string[] }>();
  /** Class objects (classes as first-class values): className → static
   * symbol. One immortal ScrClassObj per class some classRef names —
   * preorder interval baked as constants, the .name string in the literal
   * table, and a per-class construct thunk (void *sc_ct_*) newValue
   * dispatches through. Registered during body emission (the regex
   * pattern); the statics and thunks are assembled around the bodies. */
  readonly classObjs = new Map<string, string>();
  /** Stack of statement frames: refcounted temps not yet released or moved. */
  frames: Temp[][] = [];
  /** Stack of scopes: refcounted locals (with types) declared in each. */
  scopes: ScopeEntry[][] = [];
  /** The function being emitted: local table (for boxedness) and whether
   * each local arrived through the closure environment (env captures are
   * borrowed — never declared, never released here). */
  currentLocals = new Map<string, IrLocal>();
  /** Functions this module lowers to stackless state machines (D1 slice).
   * Empty only under the opt-out SCRIPTC_STACKLESS=0 — the lowering
   * ships ON. */
  coroPlansByFn = new Map<string, import("../../ir/liveness.js").StacklessPlan>();
  /** The plan for the function being emitted, or null for a fiber body. */
  currentCoro: import("../../ir/liveness.js").StacklessPlan | null = null;
  /** The function being emitted. The coroutine await site needs its locals
   * list to know what to spill. */
  currentFn: IrFunction | null = null;
  /** The C local holding the data pointer of Float64Array parameter `localId` in a versioned body (ir/f64-raw.ts). */
  f64DataName(localId: string): string {
    return `sc_fd_${mangleLocal(localId)}`;
  }
  /** Does this arithmetic node skip scr_num_canon (ir/num-canon.ts proves no operand can carry a marker and the result is consumed where NaN bits are unobservable)? */
  canonElided(n: object): boolean {
    return this.currentFn !== null && canonPlanOf(this.currentFn).elided.has(n);
  }
  /** Is this f64 typed-array element read canonicalised at the load (it feeds a marker-free local)? */
  undefLoad(n: object): boolean {
    return this.currentFn !== null && canonPlanOf(this.currentFn).undefLoads.has(n);
  }
  canonLoad(n: object): boolean {
    return this.currentFn !== null && canonPlanOf(this.currentFn).canonLoads.has(n);
  }
  /** Must this typed-array element write canonicalise its value (the value may hold a non-canonical NaN)? */
  canonStore(n: object): boolean {
    return this.currentFn !== null && canonPlanOf(this.currentFn).canonStores.has(n);
  }
  /** The PLAN cursor: how far through `currentCoro.points` the walk has got.
   * It is reset to the start of a `finally` body's point range before each
   * re-emission of that body, because every copy walks the SAME IR nodes and
   * therefore the same plan points. */
  coroPointIndex = 0;
  /** THE STATE TABLE: one entry per EMITTED suspension site, holding the
   * index of the PLAN POINT that site came from.
   *
   * Until D4 these were the same number, because one plan point produced
   * exactly one emitted site, and a single equality
   * (`coroPointIndex === points.length`) pinned emission to plan in both
   * directions. A `finally` body is emitted once per completion path, so a
   * point inside one becomes several sites and the equality cannot hold.
   *
   * The two are separated here rather than the equality weakened in place:
   * `coroPointIndex` stays the ANALYSIS's cursor, `coroStates.length` is the
   * ARTIFACT's state count, and each entry says which point its state serves.
   * That is what lets the two inclusions in emitFunction be checked against
   * `plan.points` — which the analysis produces — instead of against another
   * number the emitter made up. */
  coroStates: number[] = [];
  /** THE PENDING-RETURN SLOT, when it has to survive a park.
   *
   * `sc_pret` holds the value of a `return` that is crossing a `finally`:
   * the value is snapshotted BEFORE the finally body runs, which is what
   * makes a finally's mutation of the returned local invisible, Node-exact.
   *
   * It was an ordinary C local until D4, and correctly so: through shape (2)
   * the park always PRECEDED the write, so nothing could be read back across
   * a suspension. Shape (1) puts an `await` INSIDE the finally body -- which
   * is after the write and before the read -- so the local is dead by the
   * time the pending-return copy resumes and the function returned 0.
   *
   * FOUND BY THE GUARD, not by reasoning: tests/harness/stackless-finally-
   * body.test.ts drove the pending-return path and the two lanes disagreed,
   * 1 against 0. The emitted C shows it exactly -- `double sc_pret = 0;` as a
   * local, the write, then `scr_coro_park` inside the `sc_finret_` copy, then
   * `scr_coro_finish_f64(sc_b, sc_pret)` after it.
   *
   * Set while the body is emitted; read when the frame struct is assembled,
   * which happens afterwards. Null for a function that needs no slot. */
  coroPretType: IrType | null = null;
  /** Per function, the pending-return slot's type, for the frame struct. */
  readonly coroPretByFn = new Map<string, IrType>();
  /** THE FINALLY STASH, when it has to survive a park.
   *
   * `sc_fexc_N` holds the in-flight exception a `finally` body runs on top
   * of: taken out of the pending cell at the exception-path label so the
   * body's own may-throw calls answer for themselves, re-raised after. It
   * was an ordinary C local, declared AT that label -- and a `yield` or
   * `await` inside the finally body parks between the take and the
   * re-raise, so the dispatch's `goto` into the body jumps straight over
   * the initialiser and `scr_rethrow` reads an indeterminate pointer
   * (rc=139, empty stderr, no diagnostic).
   *
   * Same defect and same cure as `sc_pret` above: the declaration is
   * hoisted to the top of the resume function (where it dominates every
   * label) and the slot is spilled and reloaded around every park. The
   * name stays unqualified, so nothing about how a scope entry is spelled
   * changes.
   *
   * Accumulated while the body is emitted. Monotone and never popped,
   * which is what makes it correct without a pre-walk: a park INSIDE the
   * region of stash i is always emitted after i was pushed, and no read of
   * a stash can be reached from a park outside its region without passing
   * through the take that assigns it. */
  coroFinExcIds: number[] = [];
  /** Per function, the finally-stash ids needing a frame slot. */
  readonly coroFinExcByFn = new Map<string, number[]>();
  /** Per function, the emitter TEMPS a park had to put in the frame.
   *
   * A temp is a C local in the resume function, and a park RETURNS to the
   * scheduler, so any temp the RC frames still OWN at that moment is dead
   * by the time the label is reached — its ordinary scope release would
   * then release a dangling pointer. These values have no IrLocal, so the
   * liveness pass cannot name them; they are discovered here, during
   * emission, and the frame struct is emitted afterwards (bodies are
   * emitted into `lines` before the preamble is assembled), which is what
   * makes recording them late workable. */
  coroTempSpills = new Map<string, Temp[]>();
  captureIds = new Set<string>();
  /** Hidden locals whose ENTIRE live range is one seqExpr: released when
   * that seqExpr's value has been produced, not at block exit. See
   * seqScopedLocals — the emitter computes this once per function and the
   * seqExpr case consults it. */
  seqScoped = new Set<string>();
  /** Indices into `scopes` that are seqExpr REGIONS. A region scope owns
   * only the locals seqScoped picked out; anything else declared inside
   * one belongs to the nearest enclosing ordinary scope, exactly where it
   * went before regions existed. */
  readonly seqScopeAt = new Set<number>();
  /** Above zero while statements are emitted in the middle of an expression outside a seqExpr region. */
  inlineStmts = 0;
  /** declaredInExpressions of the function being emitted. */
  exprDeclared = new Set<string>();
  /** Declared functions referenced as values: each needs an env-signature
   * wrapper + an interned immortal closure (so `f === f` holds). */
  readonly fnValues = new Set<string>();
  /** Emitted ref-kind resolve thunks for new Promise, interned per inner
   * typeKey → thunk symbol. */
  readonly resolveThunks = new Map<string, string>();
  readonly genResThunks = new Map<string, string>();
  /** Emitted child exit adapters, interned per union id (childExitThunkFor). */
  readonly childExitThunks = new Map<string, string>();
  /** Emitted child-stream data adapters, interned per union id
   * (childDataThunkFor). */
  readonly childDataThunks = new Map<string, string>();
  /** Emitted bound-close adapters, interned per union id
   * (closeBindThunkFor). */
  readonly closeBindThunks = new Map<string, string>();
  /** Emitted close-override wrappers, interned per (union id, ret kind)
   * (closeOverrideWrapFor). */
  readonly closeOverrideWraps = new Map<string, string>();
  /** Emitted dgram message adapters, interned per rinfo shape id
   * (dgramMsgThunkFor). */
  readonly dgramMsgThunks = new Map<string, string>();
  /** Emitted dns.lookup callback adapters, interned per union id + param
   * count (dnsLookupThunkFor). */
  readonly dnsLookupThunks = new Map<string, string>();
  /** Emitted fs.stat callback adapters, interned per callback arity and
   * error-union id (fsStatThunkFor). */
  readonly fsStatThunks = new Map<string, string>();
  /** Emitted SNI answer-closure thunks, interned per cb func-type key
   * (sniAnswerThunkFor). */
  readonly sniAnswerThunks = new Map<string, string>();
  /** Emitted net.connect lookup answer thunks, interned per cb func-type
   * key (netLookupAnswerThunkFor). */
  readonly netLookupAnswerThunks = new Map<string, string>();
  /** Emitted EventEmitter listener invoke adapters, interned per listener
   * func-type key (emitterInvokeThunkFor). */
  readonly emitterInvokeThunks = new Map<string, string>();
  /** Typed-listener registration wrappers that also carry the listener's dyn box
   * (emitterBoxedOnFor), interned per listener func-type key. */
  readonly emitterBoxedOns = new Map<string, string>();
  readonly emitterTwinOns = new Map<string, string>();
  private emitterBoxesListenersMemo: boolean | undefined;
  /** Does a typed listener registration carry its dyn function box (moduleBoxesEmitters)? */
  get emitterBoxesListeners(): boolean {
    return (this.emitterBoxesListenersMemo ??= moduleBoxesEmitters(this.mod));
  }
  emitterTwinOnFor(cbT: IrType & { kind: "func" }, twT: IrType & { kind: "func" }): string {
    return emitterTwinOnFor(this, cbT, twT);
  }
  emitterBoxedOnFor(cbT: IrType & { kind: "func" }): string {
    return emitterBoxedOnFor(this, cbT);
  }
  /** Emitted stream option-callback invoke adapters (read/write/final/
   * destroy/transform/flush — the leading-`this` closures), interned per
   * (kind, callback func-type) key (streamCbThunkFor). */
  readonly streamCbThunks = new Map<string, string>();
  /** Emitted stream completion-callback closure fns (the `callback` a
   * user's write/final/destroy/transform/flush receives and calls),
   * interned per (kind, done func-type) key (streamDoneFnFor). */
  readonly streamDoneFns = new Map<string, string>();
  /** Emitted CONNECT-listener union-socket adapters, interned per cb
   * func-type key (connectSockThunkFor). */
  readonly connectSockThunks = new Map<string, string>();
  /** Emitted Promise.race fulfillment adapters, interned per
   * `entryInner=>resultInner` typeKey pair (raceAdapterFor). */
  readonly raceThunks = new Map<string, string>();
  /** The globalThis.WebSocket families, interned per construct-signature
   * typeKey (wsGlobalCtorFor). The VALUE is the interned immortal
   * closure this maps to: one per program, so two reads of the global
   * compare equal the way they do in a browser. */
  readonly wsCtors = new Map<string, string>();
  /** Some wsCtor wrapper DELEGATES its init bag to a program dispatcher,
   * so the TU names scr_ws_disp_global_new and needs that unit's header.
   * Set by emit-ws.ts while it emits the wrapper, which is the only place
   * that knows -- the gate in index.ts answers the same question off the
   * IR, and the two must agree or the link fails naming no gate. */
  wsDispatchUsed = false;
  /** setTimeout appeared somewhere: main must run the event loop even in
   * programs with no async functions. */
  usesTimers = false;
  readonly fnByName = new Map<string, IrFunction>();
  /** Manifest-bound native imports, used by ffiCall emission. */
  readonly ffiByName = new Map<string, IrFfiImport>();
  readonly globalsById = new Map<string, IrGlobal>();
  /** Stable names for the interned helpers (helper-names.ts). */
  readonly namer = new HelperNamer((id) => this.recordsById.get(id), (id) => this.unionsById.get(id));
  readonly unionsById = new Map<string, IrUnionDef>();
  /** Active optional-chain bind temps, by chain id (chainRecv reads). */
  readonly chainTemps = new Map<string, Temp>();
  readonly recordsById = new Map<string, IrRecordShape>();
  /** Type-directed JSON walkers, interned per typeKey — one serializer per
   * type used in jsonStringify position (sc_jw_*), one match predicate
   * (sc_dm_*) and one checked builder (sc_dc_*) per type used in dynCheck
   * position. Emitted as prototypes + definitions after the struct block
   * (they reference struct types, per-shape RC helpers, and each other, so
   * the prototypes make definition order irrelevant). */
  readonly jsonWriters = new Map<string, string>();
  /** The pretty-print re-indenter (type-independent, interned once):
   * emitted on the first `JSON.stringify(v, null, space)` site. */
  jsonIndentFn: string | null = null;
  /** The dyn ToString pair (type-independent, interned once): emitted on
   * the first String(unknown) / `${unknown}` site. */
  dynToStrFn: string | null = null;
  /** The caught→dyn converter (type-independent, interned once): emitted
   * on the first catch binding flowing into an `unknown` slot. */
  caughtToDynFn: string | null = null;
  /** Interned per-union helpers: unionId → emitted function name. */
  readonly unionTruthyFns = new Map<string, string>();
  readonly unionEqFns = new Map<string, string>();
  readonly unionToStrFns = new Map<string, string>();
  readonly unionJoinFns = new Map<string, string>();
  readonly dynMatchers = new Map<string, string>();
  /** Shapes whose view snapshot has a sync helper: shape id -> emitted name (emit-walkers viewSyncHelper). */
  readonly viewSyncs = new Map<string, string>();
  /** STRUCT VIEW maps: `${sourceShapeId}->${shapeId}` -> the emitted ScrRecSrcMap symbol (emit-walkers recSrcMapC). */
  readonly recSrcMaps = new Map<string, string>();
  /** Union types whose arrays cross as live views: key -> the emitted ScrDynElemOps (emit-walkers viewElemOpsC). */
  readonly viewElemOps = new Map<string, string>();
  readonly dynBuilders = new Map<string, string>();
  /** The MERGED union-arm walkers (sc_da_*), per typeKey — one function
   * that decides an arm and builds it, so no matcher has to be kept in
   * lockstep with a builder. Its own map: the arm form and the checked
   * form of one type are two functions with two names, and interning them
   * apart is what lets a type reached ONLY through an arm never emit the
   * checked form at all. */
  readonly dynArmBuilders = new Map<string, string>();
  /** Record shapes whose WIDE-LANE key table has already been emitted
   * (the sc_kgk_ and sc_kgl_ pair -- a prefix of their own, so a shape
   * table can never collide with dynClassDesc's sc_dcl_<n> descriptors).
   * Interning is per shapeId, not per
   * typeKey: two builders of the same shape share one table. */
  readonly recWideTables = new Set<string>();
  /** Static→dyn converters (sc_td_*), per typeKey; dynamic-keyed record
   * read helpers (sc_rkg_*), per shapeId|result typeKey; dynamic-keyed
   * write helpers (sc_rks_*), per shapeId. */
  readonly toDynFns = new Map<string, string>();
  /** The checked-dynamic function boundary's per-signature helpers (see
   * emit-walkers.ts): call thunks (sc_dfk_*), box builders (sc_dfb_*),
   * and dynCheck adapters (sc_dfa_*), each per func typeKey. */
  readonly dynFuncThunks = new Map<string, string>();
  readonly dynFuncBoxes = new Map<string, string>();
  /** Stranded box builders: a carried function field whose signature has no
   * dyn call thunk (emit-walkers' strandedDynFuncBoxHelper). */
  readonly strandedDynFuncBoxes = new Map<string, string>();
  readonly dynFuncAdapters = new Map<string, string>();
  /** RC-AUDIT per-SITE attribution (SCRIPTC_RC_SITES=1 only): emitted
   * closure body symbol -> the source position it was written at. The exit
   * audit resolves a live closure's `fn` pointer through this table, which
   * turns "8690 closure(s) live at exit" into a list of lambdas. Empty —
   * and the table and its install call unemitted, so the TU is byte-
   * identical — when the switch is off. */
  readonly closureSites = new Map<string, string>();
  /** Emitted closure ENTRY POINT symbol -> the JS `Function.prototype.name`
   * of the function value it backs. Filled at the closure creation sites
   * themselves, so the key is exactly what lands in `ScrClosure.fn` — the
   * only handle a box built by a WALKER has on which function the value
   * is. main() installs it (scr_fn_names_install) and every walker-built
   * box resolves through it; a function this program cannot name has no
   * row, and `[Function (anonymous)]` stays the answer. */
  readonly fnNames = new Map<string, string>();
  /** Emitted closure ENTRY POINT symbol -> the exact Function.prototype
   * .toString text of its function (IrFunction.srcText). Filled at the same
   * creation sites as fnNames; emitted (ScrFnText table, scr_fntext.c) only
   * when the program uses fn.text (moduleUsesFnText). */
  readonly fnTexts = new Map<string, string | null>();
  /** Emitted closure entry point symbol -> its inspect kind code (ir/nodes.ts
   * irFunctionValueCode: async/generator, and no-prototype for an arrow, a
   * method or an async function). Read by the runtime's box constructor
   * through the same ScrFnName row as the name; 0 rows are not emitted. */
  readonly fnCodes = new Map<string, number>();
  /** dyn-promise settle adapters (sc_pda_*), per INNER typeKey: convert a
   * typed fulfillment payload into the boxed destination's dyn payload
   * (scr_dyn_new_promise_adapting's callback — toDynHelper's promise arm). */
  readonly promiseDynAdapters = new Map<string, string>();
  /** SCR_DYN_OBJINST boxing descriptors (sc_dcl_*), interned per class
   * name: one `static const ScrDynClass` per class the program ever boxes
   * into an `unknown` slot. Emitted with the walker prototypes — after
   * emitStructDefs, so the `_v` RC thunks the descriptor points at are
   * already declared. See dynClassDesc (emit-walkers.ts). */
  readonly dynClassDescs = new Map<string, string>();
  /** Counters for the per-class instance MEMBER TABLES (dynClassMembers,
   * emit-walkers.ts): the accessor/method wrappers `sc_dclm_*` and the
   * tables `sc_dclt_*` they fill. Plain counters and not maps, because a
   * wrapper belongs to exactly one (class, member) pair — there is
   * nothing to intern, and the emission order IS the numbering. */
  dynClassMemberFns = 0;
  dynClassMemberTbls = 0;
  readonly recordKeyGetFns = new Map<string, string>();
  readonly recordKeySetFns = new Map<string, string>();
  /** The shared abort helpers, mirroring the LLVM emitter's helperDefs
   * (llvm/emitter.ts): ONE definition per trap message, called from every
   * guard site, instead of the message open-coded at each site. The
   * protection is unchanged — the helper is _Noreturn and its body is the
   * byte-identical scr_trap call the site used to make — but the message
   * text, and the address load that reaches it, stop scaling with the
   * program. Set as a side effect of oomAbortC / badTagAbortC below; read
   * by sharedTrapDefs at assembly time. */
  usesOomHelper = false;
  usesBadTagHelper = false;
  usesStringifyUndefHelper = false;

  /** SCRIPTC_DC_COUNT=1 — the RUNTIME execution counter for the DYNCHECK
   * family, and the one instrument this tree did not have. `SCRIPTC_DC_WHERE`
   * renames a path segment inside a message only a FAILING check prints, and
   * `SCRIPTC_DC_CENSUS` is compile-time: between them they can say how many
   * checks EXIST and which one FAILED, and neither can say how many ever RAN.
   * On a healthy run that is 100% of the population.
   *
   * With the dial on, every emitted `scr_dyn_check_fail` guard is preceded by
   * `SC_DC_HIT(k)` — one ordinal per emitted statement, so the ordinals are in
   * exact 1:1 correspondence with the census's DYNCHECK count — and the
   * failing arm carries `SC_DC_FAIL(k)`. A `/*DCSITE ...*\/` marker beside each
   * one names the interned validator and the emitter shape, so the dump is
   * attributable without a side file that could drift from the TU.
   *
   * OFF is the default and off emits NOTHING: dcSite() answers -1 and both
   * emitters answer the empty string, so the TU is byte-identical. That is
   * asserted, not assumed — a guard added with probeLower once interned an
   * extra helper into zapo's TU and was caught only by a byte diff. */
  readonly dcCount = process.env["SCRIPTC_DC_COUNT"] === "1";
  readonly labConv: { name: string; key: string; nf: number }[] = [];
  /** The kind-gate dials, read from ../kindgate.js — the ONE definition
   * both backends take them from. `backend/llvm/dyn.ts` reads the same
   * module and asks the same `kindgateWideLane`, so the hard/soft split
   * cannot be spelled differently on the two lanes. */
  readonly kindgateDials = readKindgateDials();
  /** SCRIPTC_KINDGATE_MATCH=1: the CONTROL that widens the record gate in
   * the SOFT (arm-walker) body as well as the hard one. Off by default
   * and off in every shipped build - it exists so the union-tag
   * population can be run both ways and the wrong tags counted rather
   * than asserted. See dynWalkerBody in emit-walkers.ts. */
  readonly kindgateMatch = this.kindgateDials.match;
  /** SCRIPTC_KINDGATE_WIDE=1: the record BUILDER reads a non-OBJ
   * receiver's declared members instead of refusing at the kind gate.
   * Off by default, and the measurement in estado-kindgate.md is why:
   * a checked record cast MATERIALIZES, so a widened array answers its
   * `length` right and then answers Array.isArray, typeof, String() and
   * JSON.stringify wrong - 11 new SILENT divergences over a generated
   * 35-case surface population, against 9 loud refusals turned correct.
   * SCRIPTC_KINDGATE_MATCH implies it (the matcher control reuses the
   * same projector). Off, neither dial emits one byte. */
  readonly kindgateWide = this.kindgateDials.wide;
  dcSites = 0;
  private dcOpen = -1;
  /** The increment for a guard about to be EVALUATED, plus its marker; it
   * ALLOCATES the ordinal, so it must be spelled before its dcFailC in the
   * same template literal (JS evaluates literal holes left to right). The
   * pairing is enforced rather than trusted: a second dcHitC before the
   * matching dcFailC, or a dcFailC without one, throws while emitting. */
  dcHitC(validator: string, shape: string): string {
    if (!this.dcCount) return "";
    if (this.dcOpen >= 0) throw new Error(`emitter bug: dc site ${this.dcOpen} has no dcFailC`);
    const k = this.dcSites++;
    this.dcOpen = k;
    return `SC_DC_HIT(${k}); /*DCSITE k=${k} v=${validator} s=${shape}*/ `;
  }
  /** The increment for the arm that actually REFUSED, closing the site. */
  dcFailC(): string {
    if (!this.dcCount) return "";
    if (this.dcOpen < 0) throw new Error("emitter bug: dcFailC without a dcHitC");
    const k = this.dcOpen;
    this.dcOpen = -1;
    return `SC_DC_FAIL(${k}); `;
  }
  /** The counter table and its exit dump, spliced beside the shared trap
   * helpers. Empty unless the dial is on AND the program emitted a check. */
  labConvDefs(): string[] {
    const q = (s: string): string => JSON.stringify(s.replace(/[^\x20-\x7e]/g, "?"));
    return [
      String.raw`
#include <time.h>
typedef struct { uintptr_t a, b; uint64_t fp; uint32_t v; } ScLabSlot;
typedef struct { ScLabSlot *s; size_t cap, len; } ScLabMap;
typedef struct { int id; uintptr_t ra; unsigned long calls, cont, again, againSame, any, anySame, copy, inst; char sample[160]; } ScLabRow;
static ScLabMap sc_lab_rows, sc_lab_seen, sc_lab_any;
static ScLabRow *sc_lab_row; static size_t sc_lab_nrow, sc_lab_caprow;
static unsigned long sc_lab_total; static double sc_lab_last;
static size_t sc_lab_h(uintptr_t a, uintptr_t b) { uint64_t h = (uint64_t)a * 0x9E3779B97F4A7C15ull ^ (uint64_t)b * 0xC2B2AE3D27D4EB4Full; return (size_t)(h ^ (h >> 29)); }
static ScLabSlot *sc_lab_get(ScLabMap *m, uintptr_t a, uintptr_t b, int *fresh) {
  if (m->len * 2 >= m->cap) {
    size_t nc = m->cap ? m->cap * 2 : 4096; ScLabSlot *ns = (ScLabSlot *)calloc(nc, sizeof *ns);
    if (!ns) abort();
    for (size_t i = 0; i < m->cap; i++) if (m->s[i].a) { size_t j = sc_lab_h(m->s[i].a, m->s[i].b) & (nc - 1); while (ns[j].a) j = (j + 1) & (nc - 1); ns[j] = m->s[i]; }
    free(m->s); m->s = ns; m->cap = nc;
  }
  size_t j = sc_lab_h(a, b) & (m->cap - 1);
  while (m->s[j].a) { if (m->s[j].a == a && m->s[j].b == b) { *fresh = 0; return &m->s[j]; } j = (j + 1) & (m->cap - 1); }
  m->s[j].a = a; m->s[j].b = b; m->len++; *fresh = 1; return &m->s[j];
}
static void sc_lab_dump(void) {
  const char *p = getenv("LAB_CONV_OUT"); if (!p) return;
  FILE *f = fopen(p, "a"); if (!f) return;
  struct timespec ts; clock_gettime(CLOCK_REALTIME, &ts);
  fprintf(f, "SNAP %.3f %lu %llx\n", ts.tv_sec + ts.tv_nsec * 1e-9, sc_lab_total, (unsigned long long)(uintptr_t)&sc_lab_dump);
  for (size_t i = 0; i < sc_lab_nrow; i++) { ScLabRow *r = &sc_lab_row[i];
    fprintf(f, "R %d %llx %lu %lu %lu %lu %lu %lu %lu %lu %s\n", r->id, (unsigned long long)r->ra, r->calls, r->cont, r->again, r->againSame, r->any, r->anySame, r->copy, r->inst, r->sample); }
  fclose(f);
}
static void sc_lab_conv(int id, const ScrDyn *d, void *ra) {
  int fresh;
  ScLabSlot *rs = sc_lab_get(&sc_lab_rows, (uintptr_t)ra, (uintptr_t)id + 1, &fresh);
  if (fresh) {
    if (sc_lab_nrow == sc_lab_caprow) { sc_lab_caprow = sc_lab_caprow ? sc_lab_caprow * 2 : 1024; sc_lab_row = (ScLabRow *)realloc(sc_lab_row, sc_lab_caprow * sizeof *sc_lab_row); if (!sc_lab_row) abort(); }
    ScLabRow *n = &sc_lab_row[sc_lab_nrow]; memset(n, 0, sizeof *n); n->id = id; n->ra = (uintptr_t)ra;
    int w = snprintf(n->sample, sizeof n->sample, "k%d", (int)d->kind);
    if (d->kind == SCR_DYN_OBJ) for (uint32_t i = 0; i < d->v.obj.len && w > 0 && w < (int)sizeof n->sample - 24; i++) if (d->v.obj.entries[i].key) w += snprintf(n->sample + w, sizeof n->sample - (size_t)w, ",%.20s", d->v.obj.entries[i].key);
    rs->v = (uint32_t)sc_lab_nrow++;
  }
  const uint32_t ri = rs->v; ScLabRow *r = &sc_lab_row[ri];
  r->calls++; sc_lab_total++;
  if (d->static_copy) r->copy++;
  if (d->kind == SCR_DYN_OBJ || d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_OBJINST) {
    r->cont++;
    uint64_t fp = 1469598103934665603ull;
    uintptr_t src = (uintptr_t)d;
    if (d->kind == SCR_DYN_OBJ) for (uint32_t i = 0; i < d->v.obj.len; i++) { fp = (fp ^ (uintptr_t)d->v.obj.entries[i].value) * 1099511628211ull; fp = (fp ^ (uintptr_t)d->v.obj.entries[i].key) * 1099511628211ull; }
    else if (d->kind == SCR_DYN_ARR) for (uint32_t i = 0; i < d->v.arr.len; i++) fp = (fp ^ (uintptr_t)d->v.arr.items[i]) * 1099511628211ull;
    else { r->inst++; src = (uintptr_t)d->v.inst.o; }
    int f1, f2;
    ScLabSlot *a = sc_lab_get(&sc_lab_seen, src, (uintptr_t)ri + 1, &f1);
    if (!f1) { r->again++; if (a->fp == fp) r->againSame++; }
    a->fp = fp;
    ScLabSlot *b = sc_lab_get(&sc_lab_any, src, 1, &f2);
    if (!f2) { r->any++; if (b->fp == fp) r->anySame++; } else (void)scr_dyn_retain((ScrDyn *)d); /* held for the whole run, so an address names one object */
    b->fp = fp;
  }
  if ((sc_lab_total & 1023) == 0) { struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts); double t = ts.tv_sec + ts.tv_nsec * 1e-9; if (t - sc_lab_last >= 1.0) { sc_lab_last = t; sc_lab_dump(); } }
}
`,
      `static const char *const sc_lab_names[] __attribute__((used)) = {`,
      ...this.labConv.map((w, i) => `  ${q(`LABW|${i}|${w.name}|${w.nf}|${w.key}|`)},`),
      `  0 };`,
      ``,
    ];
  }

  dcCountDefs(): string[] {
    if (!this.dcCount || this.dcSites === 0) return [];
    const n = this.dcSites;
    return [
      `/* SCRIPTC_DC_COUNT=1: ${n} emitted dyn-check statements, one ordinal each. */`,
      `${this.link}unsigned long sc_dc_hits[${n}];`,
      `${this.link}unsigned long sc_dc_fails[${n}];`,
      `#define SC_DC_HIT(k) (sc_dc_hits[k]++)`,
      `#define SC_DC_FAIL(k) (sc_dc_fails[k]++)`,
      `__attribute__((destructor)) ${this.link}void sc_dc_count_dump(void) {`,
      `  unsigned long th = 0, tf = 0;`,
      `  size_t ran = 0, failed = 0;`,
      `  for (size_t i = 0; i < ${n}; i++) {`,
      `    th += sc_dc_hits[i]; tf += sc_dc_fails[i];`,
      `    if (sc_dc_hits[i]) ran++;`,
      `    if (sc_dc_fails[i]) failed++;`,
      `  }`,
      `  fprintf(stderr, "DCCOUNT-TOTAL sites=${n} executed=%zu evaluations=%lu failing-sites=%zu failures=%lu\\n",`,
      `          ran, th, failed, tf);`,
      `  for (size_t i = 0; i < ${n}; i++) {`,
      `    if (sc_dc_hits[i] || sc_dc_fails[i]) {`,
      `      fprintf(stderr, "DCCOUNT %zu %lu %lu\\n", i, sc_dc_hits[i], sc_dc_fails[i]);`,
      `    }`,
      `  }`,
      `}`,
      ``,
    ];
  }

  /** SCRIPTC_RKG_COUNT=1 - the RUNTIME execution counter for the keyed-read
   * ABORT family (ABORT.real), and the twin of SCRIPTC_DC_COUNT for the one
   * population that had no runtime instrument at all.
   *
   * `scripts/real-aborts.mjs` says how many call sites of an ABORTING
   * `sc_rkg_` helper a TU CONTAINS and which source function hosts each.
   * Nothing could say which of them a run ever REACHES - and unlike the
   * DYNCHECK family the miss path here is a process abort, so "it never
   * fired" is true of every site on every healthy run and tells you nothing.
   * The question that decides what matters is the other one: which sites are
   * on a path the program actually walks, and how often.
   *
   * With the dial on, every emitted CALL of a helper whose miss path traps is
   * preceded by `SC_RK_HIT(k)` - one ordinal per emitted CALL SITE, which is
   * `real-aborts.mjs`'s unit and not the statement unit that read 24 on both
   * sides of a fix - and a `/*RKSITE ...*\/` marker names the helper, the
   * shape and the result width so the dump is attributable from the TU alone,
   * with no side file that could drift.
   *
   * A helper that can answer `undefined` (a dyn result, an undefined-armed
   * union) is NOT counted: it cannot abort, so its call sites are not in this
   * population and counting them would inflate the denominator.
   *
   * OFF is the default and off emits NOTHING - asserted as byte equality of
   * the whole TU in `rkg-count-dial.test.ts`, because a probe is not free. */
  readonly rkCount = process.env["SCRIPTC_RKG_COUNT"] === "1";
  rkSites = 0;
  /** The `sc_rkg_` helpers whose MISS path is `scr_trap_fmt` - filled by
   * recordKeyGetHelper as it emits each one, so a call site can ask whether
   * the helper it just interned is in the aborting population. */
  readonly recordKeyGetAborts = new Set<string>();
  /** The increment for one emitted call of an ABORTING keyed-read helper.
   * Empty string unless the dial is on and the helper can trap, so the
   * ordinary emitter path is unchanged text. */
  rkHitC(helper: string, shapeId: string, width: string): string {
    if (!this.rkCount || !this.recordKeyGetAborts.has(helper)) return "";
    const k = this.rkSites++;
    return `SC_RK_HIT(${k}); /*RKSITE k=${k} h=${helper} s=${shapeId} t=${width}*/ `;
  }
  /** The trailing `, "<file>:<line>:<col>"` argument an ABORTING keyed-read
   * helper takes, and nothing at all for one that answers `undefined`.
   *
   * The helper is interned per (shape, result type), so it is shared by
   * every read of that pair and cannot name the site itself; the site has
   * to arrive from the call. This is the whole reason the aborting and the
   * non-aborting helper have different signatures — the ones that can
   * never die pay nothing, in text or in code, and on zapo that is 25 of
   * the 34 helpers and every one of their call sites.
   *
   * NOT behind a dial. `SCRIPTC_RKG_COUNT` answers "which sites does a run
   * REACH", which is a question you ask while investigating; this answers
   * "where did this process just abort", which is the question the abort
   * itself asks, and an instrument you have to have turned on beforehand
   * cannot answer it. */
  rkSiteArgC(helper: string, loc: { file: string; start: number } | undefined): string {
    if (!this.recordKeyGetAborts.has(helper)) return "";
    return `, ${cStringLiteral(Buffer.from(srcSite(loc), "utf8"))}`;
  }
  /** The counter table and its exit dump, spliced beside the shared trap
   * helpers. Empty unless the dial is on AND the program emitted a site.
   * NOTE: a destructor, so `process.exit()` (which takes `_Exit`) skips it,
   * exactly as it skips the RC audit and the DCCOUNT dump. */
  rkCountDefs(): string[] {
    if (!this.rkCount || this.rkSites === 0) return [];
    const n = this.rkSites;
    return [
      `/* SCRIPTC_RKG_COUNT=1: ${n} emitted ABORTABLE keyed-read call sites, one ordinal each. */`,
      `${this.link}unsigned long sc_rk_hits[${n}];`,
      // FIRST-HIT PRINT, and the reason it is not only a table.
      // `process.exit()` takes `_Exit`, which skips atexit AND the
      // destructor below - zapo's own entry ends in `process.exit(0)`, so
      // the dump never printed and the reachability question went
      // unanswered on the run that mattered. One line per site the first
      // time it executes is immune to that: it is already on stderr when
      // the process dies, however it dies.
      `#define SC_RK_HIT(k) ((sc_rk_hits[k]++ == 0) ? (void)fprintf(stderr, "RKFIRST %zu\\n", (size_t)(k)) : (void)0)`,
      `__attribute__((destructor)) ${this.link}void sc_rk_count_dump(void) {`,
      `  unsigned long th = 0;`,
      `  size_t ran = 0;`,
      `  for (size_t i = 0; i < ${n}; i++) {`,
      `    th += sc_rk_hits[i];`,
      `    if (sc_rk_hits[i]) ran++;`,
      `  }`,
      `  fprintf(stderr, "RKCOUNT-TOTAL sites=${n} executed=%zu evaluations=%lu\\n", ran, th);`,
      `  for (size_t i = 0; i < ${n}; i++) {`,
      `    if (sc_rk_hits[i]) {`,
      `      fprintf(stderr, "RKCOUNT %zu %lu\\n", i, sc_rk_hits[i]);`,
      `    }`,
      `  }`,
      `}`,
      ``,
    ];
  }

  readonly walkerProtos: string[] = [];
  /** --layout-order: the profile order the function definitions are written in (undefined: the module's own order). */
  layoutOrder: LayoutOrder | undefined;
  readonly walkerDefs: string[] = [];
  /** Island host-call adapters, interned per (arity, void-ness): the one
   * uniform shape scr_jsval_from_closure calls — unpack the cell array,
   * call the closure through its real ABI (which CONSUMES its params, so
   * each cell is retained in), return the +1 result cell or NULL for void.
   * Definitions ride walkerDefs (self-contained over the closure ABI). */
  readonly islandAdapters = new Map<string, string>();
  /** TYPED island host-call adapters, interned per full signature (param
   * typeKeys + return classification): each incoming engine argument
   * converts to the param's static type through the exit machinery before
   * the closure runs — see islandTypedAdapter (emit-island.ts). */
  readonly islandTypedAdapters = new Map<string, string>();
  /** Enclosing break/continue targets. An unlabeled `break` binds to the
   * innermost loop-or-switch entry (labeled BLOCK entries are skipped); an
   * unlabeled `continue` searches inward-out for the innermost LOOP,
   * skipping switches and blocks. A LABELED jump binds to the entry whose
   * `labels` contains its label: `break lbl` jumps to the target's
   * endLabel (loops allocate one lazily via `usedEnd` — a C `break` only
   * exits the innermost loop), `continue lbl` to the target loop's
   * continueLabel. Loops: `continueLabel` is null when C `continue` is
   * correct (unlabeled while/forOf); for/do-while loops need a goto label
   * so `continue` still runs the update/condition, and LABELED loops of
   * every shape allocate one up front (a labeled continue from a nested
   * loop needs a goto). Switches are emitted as goto chains — never as C
   * `switch` — so a C `break`/`continue` inside an emitted switch region
   * still binds to the enclosing C loop; a break targeting the switch
   * itself jumps to `endLabel` instead. Labeled blocks carry only an
   * endLabel (`break lbl` is the only jump that can target them).
   * `scopeDepth` = scopes.length at entry — a break/continue releases
   * every scope pushed after that before jumping. `frameDepth` =
   * frames.length at entry: statements the jump exits may still hold
   * pending refcounted temps in their frames (a switch's discriminant,
   * most notably), whose normal end-of-statement releases sit on the
   * fall-through path the jump bypasses — the jump releases every frame
   * pushed after the target's own before jumping. */
  jumpTargets: (
    | {
        kind: "loop";
        continueLabel: string | null;
        usedContinue: boolean;
        endLabel: string | null;
        usedEnd: boolean;
        labels?: string[];
        scopeDepth: number;
        frameDepth: number;
      }
    | { kind: "switch"; endLabel: string; usedEnd: boolean; labels?: string[]; scopeDepth: number; frameDepth: number }
    | { kind: "block"; endLabel: string; usedEnd: boolean; labels: string[]; scopeDepth: number; frameDepth: number }
  )[] = [];
  labelCounter = 0;
  readonly returnTypeByFn = new Map<string, IrType>();
  lineStarts: number[] | null = null;
  /** May-throw analysis results (computeMayThrow): pending-exception checks
   * are emitted only after calls that can actually raise. */
  readonly mayThrow: Set<string>;
  readonly indirectMayThrow: boolean;
  /** Enclosing try contexts, innermost last — the compile-time analogue of
   * the jump-target stack for UNWINDING: a pending check (or `throw`) inside
   * a try releases frames/scopes down to the recorded depths and jumps to
   * `label` (the catch, or the exception-path finally) instead of returning
   * out of the function. Purely compile-time: entering a try emits no code. */
  tryStack: { label: string; used: boolean; frameDepth: number; scopeDepth: number }[] =
    [];
  /** THE SHARED UNWIND LADDER (unwind1). Per unwind target ("" = out of the function, else the try label): the cascades already written, each a descending run of
   * entry sequence numbers with a label at every rung boundary, so a later exit whose release list ENDS with a suffix of one jumps into it instead of writing the whole
   * list again. Entries are numbered on first sight (older = smaller, scopes outer to inner, then frames outer to inner); releases then run in DESCENDING number,
   * i.e. newest first, which is also what makes the suffix property hold. */
  unwindLadders: Map<string, { seqs: string[]; labels: string[] }[]> = new Map();
  unwindSeq: Map<object, number> = new Map();
  unwindCounter = 0;
  /** Enclosing try-with-FINALLY regions, innermost last — the pending-
   * return analogue of tryStack: a `return` inside one snapshots its value
   * into the function's pending-return slot (sc_pret), releases down to
   * the region's depths, and jumps to `label` (the region's pending-return
   * finally copy), whose tail dispatches to the next region out or emits
   * the actual return. Spans tryBody and catchBody; the finally body
   * itself is outside (the frontend fences jumps there). */
  finallyStack: { label: string; used: boolean; frameDepth: number; scopeDepth: number }[] =
    [];
  /** Return type of the function being emitted — the unwind path returns a
   * dummy of this type (never read: callers check the pending flag first). */
  currentReturnType: IrType = VOID;
  /** The generator channels of the function being emitted (null outside
   * generator bodies): yieldExpr emission reads them, and emitTryCatch's
   * catch prologue emits the GENRET sentinel re-unwind exactly here. */
  currentGenerator: { yieldT: IrType; nextT: IrType } | null = null;
  /** Cycle-capable shapes ("object:<name>" / "record:<id>") and unions
   * (unionId): instances get a cycle header + emitted trace/teardown, and
   * fields/payloads of these types are visited by container traces.
   * Computed as a greatest fixpoint in the constructor — see there. */
  readonly tracedShapes = new Set<string>();
  readonly tracedUnions = new Set<string>();
  /** The class graph (single inheritance): base/children links, hierarchy
   * membership (extends anywhere ⇒ vtable word + dynamic release), the
   * whole-program preorder numbering behind O(1) instanceof, and the
   * per-hierarchy virtual slot lists (root classes only). Computed once in
   * the constructor. */
  readonly classMeta = new Map<string, ClassMeta>();
  /** Method names with at least one may-throw implementation: a
   * virtualCall's pending check keys on this (same over-approximation as
   * computeMayThrow's callee cover). */
  readonly mayThrowMethods = new Set<string>();
  /** Vtable slot adapters to define after the function signatures (they
   * call sc_f_* bodies): dedupe key "implClass.method". */
  readonly vtAdapters = new Map<string, { impl: ClassMeta; slot: VtSlot }>();

  constructor(
    readonly mod: IrModule,
    sourceText?: string,
  ) {
    for (const fn of mod.functions) {
      this.returnTypeByFn.set(fn.name, fn.returnType);
      this.fnByName.set(fn.name, fn);
    }
    for (const entry of mod.ffiImports ?? []) this.ffiByName.set(entry.name, entry);
    const mt = computeMayThrow(mod);
    this.mayThrow = mt.fns;
    this.indirectMayThrow = mt.indirect;
    for (const g of mod.globals ?? []) this.globalsById.set(g.id, g);
    for (const u of mod.unions ?? []) this.unionsById.set(u.id, u);
    unionCheckModule(this.unionsById);
    for (const r of mod.records ?? []) this.recordsById.set(r.id, r);
    setShapeTokens(this.namer.shapeTokens(mod.records ?? []));
    // The class graph. Link base/children, number the forest in preorder
    // (roots and children in module class order — deterministic), and
    // compute each hierarchy's virtual slots: a class's method gets a slot
    // iff no ancestor declares it (root-most) AND some strict descendant
    // redeclares it — never-overridden methods stay direct calls
    // everywhere (whole-program devirtualization).
    for (const cls of mod.classes ?? []) {
      const meta: ClassMeta = {
        def: cls,
        base: null,
        children: [],
        root: undefined as unknown as ClassMeta,
        pre: 0,
        post: 0,
        hierarchy: false,
        slots: [],
      };
      this.classMeta.set(cls.name, meta);
    }
    for (const meta of this.classMeta.values()) {
      if (meta.def.base === undefined) continue;
      const base = this.classMeta.get(meta.def.base);
      if (!base) throw new Error(`emitter bug: undeclared base class ${meta.def.base}`);
      meta.base = base;
      base.children.push(meta);
    }
    let preCounter = 0;
    const number = (meta: ClassMeta, root: ClassMeta): void => {
      meta.root = root;
      meta.pre = preCounter++;
      for (const c of meta.children) number(c, root);
      meta.post = preCounter - 1; // max pre in the subtree (inclusive)
    };
    for (const meta of this.classMeta.values()) {
      if (meta.base === null) number(meta, meta);
      // The runtime emitter class is ALWAYS a hierarchy member: ScrEmitter
      // carries its vtable word whether or not the program subclasses it.
      meta.hierarchy = meta.base !== null || meta.children.length > 0 ||
        meta.def.name === RUNTIME_EMITTER_CLASS;
    }
    const declares = (m: ClassMeta, method: string): boolean =>
      m.def.methods?.includes(method) ?? false;
    const declaredBelow = (m: ClassMeta, method: string): boolean =>
      m.children.some((c) => declares(c, method) || declaredBelow(c, method));
    const collectSlots = (m: ClassMeta, root: ClassMeta, seen: Map<string, number>): void => {
      for (const method of m.def.methods ?? []) {
        let inherited = false;
        for (let a = m.base; a; a = a.base) inherited ||= declares(a, method);
        if (!inherited && declaredBelow(m, method)) {
          // The SLOT's own signature is read off whatever the declarer's
          // vtable ENTRY is, and that is the synthesized thunk `%C.m%vt`
          // wherever the frontend made one (a widened override, or an ASYNC
          // method — whose `%C.m` is the fiber body, returning the promise's
          // inner type and running on the caller's stack, while the thunk
          // is the spawn spelled at the slot). Reading the raw function here
          // would type an async slot at the AWAITED value.
          let fn = this.fnByName.get(`%${m.def.name}.${method}%vt`) ??
            this.fnByName.get(`%${m.def.name}.${method}`);
          if (!fn && m.def.abstractMethods?.includes(method)) {
            // An ABSTRACT declarer has no function; the slot's ABI
            // signature comes from any concrete descendant implementation
            // (the frontend's override exactness makes them identical).
            // No concrete implementation anywhere in the subtree means no
            // instance can dispatch the slot (only abstract classes
            // declare it, and abstract classes never instantiate) — skip.
            // A WIDENED implementation is not spelled at the slot — its
            // synthesized thunk `%C.m%vt` is, and so is every unwidened
            // implementation, so whichever the walk reaches first types the
            // slot identically. Preferring the thunk is what makes that
            // true; reading the raw function here would type the slot at
            // one subclass's extra optional parameter.
            const findImpl = (c: ClassMeta): IrFunction | undefined => {
              for (const child of c.children) {
                const f = declares(child, method) && !child.def.abstractMethods?.includes(method)
                  ? this.fnByName.get(`%${child.def.name}.${method}%vt`) ??
                    this.fnByName.get(`%${child.def.name}.${method}`)
                  : undefined;
                const found = f ?? findImpl(child);
                if (found) return found;
              }
              return undefined;
            };
            fn = findImpl(m);
            if (!fn) continue;
          }
          if (!fn) throw new Error(`emitter bug: missing method function %${m.def.name}.${method}`);
          // Sibling branches can each own a slot for the same method name
          // (each root-most in its own subtree — mixin layers make this
          // routine): the member name disambiguates by occurrence.
          const occurrence = seen.get(method) ?? 0;
          seen.set(method, occurrence + 1);
          root.slots.push({ method, declarer: m, fn, member: mangleVtSlot(method, occurrence) });
        }
      }
      for (const c of m.children) collectSlots(c, root, seen);
    };
    for (const meta of this.classMeta.values()) {
      if (meta.base === null && meta.hierarchy) collectSlots(meta, meta, new Map());
    }
    for (const cls of mod.classes ?? []) {
      for (const m of cls.methods ?? []) {
        if (this.mayThrow.has(`%${cls.name}.${m}`)) this.mayThrowMethods.add(m);
      }
    }
    // Cycle capability, as a greatest fixpoint over shapes and unions:
    // start optimistic (everything cycle-capable), then repeatedly drop
    // shapes with no cycle-capable field and unions with no cycle-capable
    // arm until stable. Closures and promises are always cycle-capable
    // (a captured box can hold anything; a rejection payload is an
    // arbitrary thrown value); strings never are, and arrays/maps inherit
    // their element/value type's capability (a record element can point
    // back at the array holding it). The optimistic start is what keeps
    // self- and mutually-recursive classes traced (`class A { next: A }`).
    const shapeDefs = [
      // The emitter class carries a synthetic closure-typed pseudo-field:
      // its runtime registry OWNS listener closures, so the emitter
      // hierarchy is unconditionally cycle-capable — the fixpoint must
      // never drop it (the pseudo-field never reaches struct emission;
      // runtime classes emit no structs).
      ...(mod.classes ?? []).map((c) => ({
        key: `object:${c.name}`,
        fields: c.name === RUNTIME_EMITTER_CLASS
          ? [...c.fields, { name: "<listeners>", type: funcOf([], VOID) }]
          : c.fields,
      })),
      // An index-signature shape's overflow map participates like a field
      // of map type: the shape is cycle-capable when the overflow VALUE
      // type is (a record/object/union value in the map can point back at
      // the record embedding it) — cycleCapable's map rule answers that.
      // A shape that ARMED the hidden toString slot carries one more
      // member — a `() => string` closure — and a closure is
      // unconditionally cycle-capable (it can capture the very record
      // holding it: the class→record projection's closure captures the
      // instance, and a self-referential class reaches the record back).
      // So the slot joins the fixpoint exactly like <overflow> does; a
      // shape whose only cycle-capable member is the slot would otherwise
      // get no header and its trace would visit an edge on a node the
      // collector does not know.
      ...(mod.records ?? []).map((r) => ({
        key: `record:${r.id}`,
        fields: [
          ...r.fields,
          ...(r.indexValue ? [{ name: "<overflow>", type: mapOf(STRING, r.indexValue) }] : []),
          ...(r.tostr ? [{ name: "<toString>", type: funcOf([], STRING) }] : []),
          // ...and the hidden SOURCE [[Prototype]] slot, a dyn member, for
          // the same reason: a dyn value carries a collector header of its
          // own and its members can point back at the shape holding it, so
          // a shape whose ONLY cycle-capable member is this slot must get a
          // header or its trace would visit an edge on a node the collector
          // does not know.
          ...(r.srcproto ? [{ name: "<srcproto>", type: DYN }] : []),
          ...(r.view ? [{ name: "<view>", type: DYN }] : []),
        ],
      })),
    ];
    for (const s of shapeDefs) this.tracedShapes.add(s.key);
    // A hierarchy is ONE unit of cycle capability: a base-typed slot can
    // hold any subclass and retain touches the cycle header, so header
    // presence must be uniform across an extends-hierarchy — it is
    // cycle-capable iff ANY member is. Standalone classes and records are
    // singleton units (today's behavior exactly).
    const unitKeyOf = (key: string): string => {
      if (!key.startsWith("object:")) return key;
      const meta = this.classMeta.get(key.slice("object:".length));
      return meta && meta.hierarchy ? `object:${meta.root.def.name}` : key;
    };
    const units = new Map<string, typeof shapeDefs>();
    for (const s of shapeDefs) {
      const unit = unitKeyOf(s.key);
      let members = units.get(unit);
      if (!members) units.set(unit, (members = []));
      members.push(s);
    }
    for (const u of mod.unions ?? []) this.tracedUnions.add(u.id);
    // A weak table keyed on a dyn or an object can receive any user class
    // instance, so every user class stays cycle-headed (see the note on
    // moduleUsesObjectWeakKeys). Runtime-laid-out classes are excluded.
    const forceWeakKeyClasses = moduleUsesObjectWeakKeys(mod);
    const isUserClassKey = (key: string): boolean =>
      key.startsWith("object:") && !isRuntimeRootedClassName(key.slice("object:".length));
    const cycleCapable = (t: IrType): boolean => {
      switch (t.kind) {
        case "func":
        case "promise":
        // The abort pair carries a collector header of its own: a listener
        // closure stored on a signal can capture the record or object
        // holding that signal, so the containing shape is cycle-capable
        // through the handle.
        case "abortSignal":
        case "abortController":
        // A socket carries one too: its listeners and own properties are edges.
        case "netSocket":
        case "httpClientReq":
        // An Event holds signals (collector header, traced edges).
        case "event":
        // A dyn value carries a collector header of its own (scr_json.c's
        // scr_dyn_trace) and its members, [[Prototype]] link and accessor
        // table all point at further dyn values, so an `unknown`-typed
        // field can hold a graph that points back at the shape holding it.
        // Missing here was the SHAPE-LEVEL face of the untraced-dyn defect:
        // traceAdapterC now answers `scr_dyn_trace_v` for a dyn field, but
        // a shape whose ONLY cycle-capable field is dyn was still dropped
        // from tracedShapes by this fixpoint and got no header at all — so
        // the ring was invisible because the NODE was not a node. Twelve of
        // zapo's 2120 shapes were in exactly that state.
        case "dyn":
          return true;
        case "object":
          return this.tracedShapes.has(`object:${t.className}`);
        case "record":
          return this.tracedShapes.has(`record:${t.shapeId}`);
        case "union":
          return this.tracedUnions.has(t.unionId);
        // A map is cycle-capable exactly when its VALUE type is: a record/
        // object/union value can hold the map that owns it, while string/
        // array/scalar values cannot point back. Map-valued maps (an
        // index-signature overflow over `Map<K, V>` values) recurse on the
        // inner value. Terminates: IrTypes are finite trees, and the
        // record/union cases read the fixpoint sets.
        case "map":
          return cycleCapable(t.value);
        // An array is cycle-capable exactly when its ELEMENT type is —
        // record/object/union elements (and cycle-capable inner arrays)
        // can point back at the array. Terminates: element types are
        // finite trees, and the record/union cases read the fixpoint sets.
        case "array":
          return cycleCapable(t.elem);
        // A Set of FUNCTION values: a registered closure can capture the set (or a shape holding it) that registers it, and the
        // set owns its elements as keys, so it is cycle-capable (the set's key trace visits them).
        case "set":
          return t.elem.kind === "func";
        default:
          return false;
      }
    };
    let shrunk = true;
    while (shrunk) {
      shrunk = false;
      for (const members of units.values()) {
        if (
          this.tracedShapes.has(members[0]!.key) &&
          !members.some((s) => s.fields.some((f) => cycleCapable(f.type))) &&
          !(forceWeakKeyClasses && members.some((s) => isUserClassKey(s.key)))
        ) {
          for (const s of members) this.tracedShapes.delete(s.key);
          shrunk = true;
        }
      }
      for (const u of mod.unions ?? []) {
        if (this.tracedUnions.has(u.id) && !u.arms.some(cycleCapable)) {
          this.tracedUnions.delete(u.id);
          shrunk = true;
        }
      }
    }
    if (sourceText !== undefined) {
      this.lineStarts = [0];
      for (let i = 0; i < sourceText.length; i++) {
        if (sourceText[i] === "\n") this.lineStarts.push(i + 1);
      }
    }
  }

  /** The OOM abort, as a CALL to the shared helper. Every raw allocation
   * the emitter plants guards its result with this on the very next
   * statement; the guard is what stands between a NULL calloc and the
   * `o->rc = 1` one line down, so it is never elided — only the message
   * moves out of the site. */
  oomAbortC(): string {
    this.usesOomHelper = true;
    return "sc_oom()";
  }

  /** The invalid-union-tag abort, as a CALL to the shared helper. Closes a
   * `switch (v->tag)` whose case labels are exactly the union's arms; C
   * needs the default for definite assignment and a corrupt tag must stay
   * loud, so the arm stays — only the message moves out of it. */
  badTagAbortC(): string {
    this.usesBadTagHelper = true;
    return "sc_bad_tag()";
  }

  /** The stringify-undefined-arm abort, as a CALL to the shared helper. */
  stringifyUndefAbortC(): string {
    this.usesStringifyUndefHelper = true;
    return "sc_stringify_undef()";
  }

  /** The definitions for whichever shared abort helpers the TU referenced,
   * spliced in just below the includes so every later definition can call
   * them. Emitted only when referenced: an unused static would warn. */
  sharedTrapDefs(): string[] {
    const defs: string[] = [];
    // Spelled over THREE lines, like every other emitted definition: the
    // TU's line-oriented readers (tu-census.mjs, structural-aborts.mjs,
    // tests/perf/imagesize/*) all take "a definition opens at column 0 and
    // closes with `}` at column 0" as given, and a one-liner would hide the
    // helper's body from every one of them.
    const def = (name: string, msg: string): void => {
      this.decl(`_Noreturn void ${name}(void);`);
      defs.push(`${this.link}_Noreturn void ${name}(void) {`, `  scr_trap(${msg});`, `}`);
    };
    if (this.usesOomHelper) def("sc_oom", '"scriptc: out of memory\\n"');
    if (this.usesBadTagHelper) {
      def("sc_bad_tag", '"scriptc: internal error: invalid union tag\\n"');
    }
    if (this.usesStringifyUndefHelper) {
      def("sc_stringify_undef", '"scriptc: internal error: stringify reached an undefined arm\\n"');
    }
    if (defs.length > 0) defs.push("");
    return defs;
  }

  /** The historical single-string emission. Identical to `emitProgram()`
   * whenever that answers one unit, which is every program under the split
   * threshold — i.e. all of them but the npm-graph-sized ones. */
  emit(): string {
    const p = this.emitProgram();
    if (p.header !== null || p.units.length !== 1) {
      throw new Error("emit(): this program is emitted as several TUs — use emitProgram()");
    }
    return p.units[0]!.join("\n");
  }

  emitProgram(): EmittedProgram {
    const body: string[] = [];
    // Decided once, before any body: emit-async.ts must skip exactly the
    // functions emitted here, or the module gets two spawn wrappers with the
    // same name (or none).
    this.coroPlansByFn = coroPlans(this.mod.functions, this.mod);
    /* NO ASYNC GENERATOR MAY BE IN THE MAP, checked here rather than trusted
     * from liveness.ts -- because the line that holds it there is
     * `fn.generator !== undefined && fn.async === true`, which is precisely
     * the line the hop front deletes to admit them.
     *
     * Every consumer downstream of this map that discriminates a generator
     * does it on `fn.generator !== undefined`, and that is TRUE for an async
     * one. A property test is only immune if the property SPLITS the set the
     * way the body needs, and this one splits a three-way world (not a
     * generator / sync generator / async generator) two ways. So the yield
     * arm would emit the synchronous lowering -- no hop, no settle thunk --
     * genCoroFinish would complete a handle with a request promise in
     * flight, and emitGenScaffolding's own `!fn.async` guard would hand the
     * function to the fibre scaffolding while the frame, the resume function
     * and the frame spawn were emitted around it. One test here turns all of
     * that into a named error at the moment the gate opens.
     *
     * IT CANNOT FIRE TODAY and says so: this is a guard for the next
     * widening, not a control. Nothing about it being green is evidence. */
    // Function bodies are emitted first (into this.lines) so the literal
    // table is complete; the file is then assembled around them.
    // --layout-order: each function's lines are kept as one chunk so the chunks can be ordered once emission is complete. Emission
    // itself runs in the module's own order (it names counter helpers as it goes), so the file is ordered afterwards.
    const layout = this.layoutOrder;
    // The string literals only cold (unranked) functions mention are written after the others, see layout-order.ts (data literals).
    const litHot = new Set<string>();
    const litCold = new Set<string>();
    const noteLits = (lines: readonly string[], ranked: boolean): void => {
      for (const r of literalRefs(lines)) (ranked ? litHot : litCold).add(r);
    };
    const fnChunks: string[][] = [];
    for (const fn of this.mod.functions) {
      this.emitFunction(fn);
      if (layout !== undefined) fnChunks.push(this.lines.slice());
      else appendLines(body, this.lines);
      this.lines.length = 0;
    }
    // The function chunks in profile order. The interned walkers (dyn builders, matchers, adapters) are definitions too and join the pool
    // so the steady set is one contiguous run, but ONLY in a single TU: a walker's static data (key-order tables, descriptors) lives in
    // walkerDefs, which a split program emits in a different part than the bodies, so a walker moved into a body part would name data
    // its part cannot see (clang: use of undeclared identifier sc_ko_*). The split decision weighs the bodies alone, as it always did,
    // so it is taken before the walkers are pooled and never sees them.
    const orderBody = (withWalkers: boolean): void => {
      body.length = 0;
      let pool = fnChunks;
      if (withWalkers) {
        const walkers = extractCFunctionChunks(this.walkerDefs);
        this.walkerDefs.length = 0;
        for (const l of walkers.rest) this.walkerDefs.push(l);
        noteLits(walkers.rest, true);
        pool = [...walkers.chunks, ...fnChunks];
      }
      for (const chunk of stableByRank(pool, (c) => bestRank(layout!, cDefinedNames(c)))) {
        noteLits(chunk, Number.isFinite(bestRank(layout!, cDefinedNames(chunk))));
        appendLines(body, markUsedDefinitions(chunk, layout!));
      }
    };
    if (layout !== undefined) orderBody(false);
    if (layout !== undefined) {
      // Walkers that are not pooled (a split program) are still ordered where they stand: measured on the REST app, 0.51 MiB of the request
      // set was 901 walkers scattered over 7 MiB of walkerDefs. Their data stays first and the sorted bodies follow it.
      const inPlace = extractCFunctionChunks(this.walkerDefs);
      this.walkerDefs.length = 0;
      for (const l of inPlace.rest) this.walkerDefs.push(l);
      noteLits(inPlace.rest, true);
      // A table left in place may name a walker (a struct view's ScrRecSrcMap names its edges): the bodies now follow the data, so those are declared.
      const named = new Set<string>();
      for (const l of inPlace.rest) for (const n of l.matchAll(/\bsc_\w+/g)) named.add(n[0]);
      for (const chunk of inPlace.chunks) if (cDefinedNames(chunk).some((n) => named.has(n))) this.walkerProtos.push(cPrototype(chunk[0]!));
      for (const chunk of stableByRank(inPlace.chunks, (c) => bestRank(layout, cDefinedNames(c)))) {
        noteLits(chunk, Number.isFinite(bestRank(layout, cDefinedNames(chunk))));
        appendLines(this.walkerDefs, markUsedDefinitions(chunk, layout));
      }
    }

    // THE SPLIT DECISION, taken here and nowhere else.
    //
    // The bodies are ~94% of the emitted file, so their byte count is the
    // size gate's input; taking the decision now (rather than before
    // emission, off some IR proxy) means the gate weighs the real thing and
    // the program is still only emitted once. The bodies already carry
    // `static ` on every definition header, so the split rewrites those
    // lines in place — a second emission pass would cost as much as the
    // parallelism buys.
    //
    // The whole file is a little larger than the bodies; the prelude
    // measured 7.1% of the zapobench TU. The gate weighs the bodies alone
    // and is generous enough that the difference cannot matter.
    let bodyBytes = 0;
    for (const line of body) bodyBytes += line.length + 1;
    // LIBRARY mode never splits: its artifact is an archive with a declared
    // external surface, the profile pins the emission, and no library is
    // anywhere near the threshold. One less shape to reason about.
    const nParts = this.mod.lib !== undefined ? 1 : splitPartCount(bodyBytes);
    if (layout !== undefined && nParts <= 1) orderBody(true);
    if (nParts > 1) {
      this.link = "";
      // Every `static ` in the body region is a file-scope definition
      // header at column 0: the emitted object model puts nothing else
      // there (measured on the zapobench TU — 67,181 `static` tokens, not
      // one of them indented). A sibling part calls these, so they lose
      // internal linkage; their declarations are the prototype block the
      // header already carries.
      for (let i = 0; i < body.length; i++) body[i] = stripStatic(body[i]!);
      // The thunks and walkers those bodies interned along the way were
      // written before this decision and carry `static ` too.
      this.promoteInternedToExternal();
    }

    const banner = `/* Generated by scriptc from ${this.mod.sourceFile}. Do not edit. */`;
    const out: string[] = [
      banner,
      `#include "scr_runtime.h"`,
      // Only when the module actually emitted a coroutine: an unconditional
      // include put scr_coro.h in every TU, which the ABI guard catches
      // (HEADER_FILES must cover every header the emitted TU includes) and
      // which made a static hello-world grow. Same predicate as the link
      // switch in cc.ts, decided at line ~1262 above.
      ...(this.coroPlansByFn.size > 0 ? [`#include "scr_coro.h"`] : []),
      // The WebSocket global's API-object glue: its own header, because
      // the synthesized ctor/dispatch thunks name ScrWsGlobal and the
      // SCR_WSG_* event codes. Only when the program took the global:
      // the unit is not in a link line that never did.
      ...(this.wsCtors.size > 0 ? [`#include "scr_ws_global.h"`] : []),
      ...(this.wsDispatchUsed ? [`#include "scr_ws_dispatch.h"`] : []),
      `#include <math.h>`,
      `#include <stdio.h>`,
      `#include <stdlib.h>`,
      ``,
    ];
    // The shared abort helpers land HERE, below the includes and above
    // every definition that calls them. Their flags are only known once the
    // bodies, the struct defs and the walkers have all been emitted, so the
    // lines are spliced into this slot just before the file is joined.
    const trapHelperSlot = out.length;
    // Struct defs render into their own buffer BEFORE the unit-instance
    // table flushes: class newFns point undefined-armed union fields at
    // interned unit instances (fields start as JS's undefined, not NULL),
    // so the instances they intern must both exist in the map by flush
    // time and be DEFINED earlier in the file than the newFn bodies.
    const structDefs: string[] = [];
    this.emitStructDefs(structDefs);
    if (this.layoutOrder !== undefined) {
      // --layout-order: the per-shape record helpers (new/retain/release/trace/gcFree: thousands of tiny functions, measured 0.17 MiB of
      // the REST request set scattered over 8 MiB) are written by emitStructDefs between struct definitions; their bodies move to the end of
      // this buffer in rank order. A body only needs the struct types and prototypes, all of which come earlier.
      const layout = this.layoutOrder;
      const helpers = extractCFunctionChunks(structDefs);
      structDefs.length = 0;
      for (const l of helpers.rest) structDefs.push(l);
      noteLits(helpers.rest, true);
      for (const chunk of stableByRank(helpers.chunks, (c) => bestRank(layout, cDefinedNames(c)))) {
        noteLits(chunk, Number.isFinite(bestRank(layout, cDefinedNames(chunk))));
        appendLines(structDefs, markUsedDefinitions(chunk, layout));
      }
    }
    // ASYNC GENERATOR settle thunks are interned HERE, ahead of the
    // unit-instance flush below, not where the spawn wrappers name them
    // (emitAsyncScaffolding, much further down). Building one interns the
    // IteratorResult record's undefined arm as a unit instance, and this
    // table is already written out by then — a thunk built late would
    // reference an sc_unit_* that no line defines. Interning is
    // idempotent, so the scaffolding's own call just reads the cache.
    for (const fn of this.mod.functions) {
      if (fn.generator === undefined || fn.async !== true) continue;
      agenSettleThunkFor(
        this,
        { kind: "asyncGenerator", yieldT: fn.generator.yieldT, retT: fn.returnType, nextT: fn.generator.nextT },
        { kind: "record", shapeId: fn.generator.resultShapeId! },
      );
    }
    // --layout-order: a literal that only unranked functions mention goes after the rest (a literal also seen in ranked or data text stays hot).
    const litCols = new Set<string>();
    if (layout !== undefined) for (const r of litCold) if (!litHot.has(r)) litCols.add(r);
    const literalEntries = layout === undefined || litCols.size === 0 ? [...this.literals] : hotFirst([...this.literals], (e) => e[1], litCols);
    for (const [text, sym] of literalEntries) {
      // const: nothing writes an immortal string's header or bytes (retain and release test rc first, every other writer holds a string it just
      // allocated or owns alone), so the table belongs in read-only data: pages a quiet loop can drop, and a stray write faults at its own site.
      // The SHAPE is scr_runtime.h's SCR_STR_LIT macro, not a struct spelled
      // out here, and that is deliberate. An ScrStr has a flexible array
      // member, so no literal can be declared with the type itself: every one
      // is an anonymous struct cast to `ScrStr *`, and nothing in C checks
      // that the two agree. This table used to spell `size_t rc; size_t len;
      // size_t cap;` inline, three field widths that had to match a header in
      // another package by hand. When those widths changed, every string
      // literal in every compiled program would have been read at the wrong
      // offset, with no diagnostic from either compiler. The macro makes the
      // layout single-sourced and scr_runtime.h static-asserts it against the
      // real type.
      const bytes = Buffer.from(text, "utf8");
      this.declData(`extern const SCR_STR_LIT(${bytes.length + 1}) ${sym};`);
      out.push(
        `${this.link}const SCR_STR_LIT(${bytes.length + 1}) ${sym} =`,
        `    { SCR_STR_IMMORTAL, ${bytes.length}, ${strLiteralCap(text, bytes.length)}u, ${cStringLiteral(bytes)} };`,
      );
    }
    if (this.literals.size > 0) out.push("");
    for (const [key, sym] of this.unitInstances) {
      // One immortal instance per unit-armed (union, tag): tag set, payload
      // slot and RC entry points zero — retain/release/collector all skip
      // rc == SIZE_MAX, so these never join the RC audit or a trace walk.
      const [unionId, tag] = key.split(":");
      this.declData(`extern ScrUnion ${sym};`);
      out.push(
        `${this.link}ScrUnion ${sym} = { .rc = SIZE_MAX, .tag = ${tag} }; /* ${unionId} unit arm */`,
      );
    }
    if (this.unitInstances.size > 0) out.push("");
    for (const { sym, limbs } of this.bigInstances.values()) {
      const k = Math.max(1, limbs.length);
      this.declData(`extern SCR_BIG_LIT(${k}) ${sym};`);
      out.push(
        `${this.link}SCR_BIG_LIT(${k}) ${sym} = { SIZE_MAX, ${limbs.length === 0 ? 0 : 1}, ${limbs.length}, ${k}, { ${(limbs.length === 0 ? [0] : limbs).map((l) => `${l}u`).join(", ")} } };`,
      );
    }
    if (this.bigInstances.size > 0) out.push("");
    for (const line of structDefs) out.push(line); // program-sized: never spread
    for (const [key, sym] of this.regexInstances) {
      // One immortal ScrRegex per (pattern, flags) literal, pointing at the
      // interned source/flags strings. `.bc` starts NULL: the runtime
      // compiles the pattern lazily on first use and caches it here (and
      // frees it at exit), so unexecuted regexes cost nothing. NOT const —
      // the bc slot mutates.
      const sep = key.indexOf("/");
      const flags = key.slice(0, sep);
      const pattern = key.slice(sep + 1);
      const src = this.internLiteral(pattern);
      const fl = this.internLiteral(flags);
      // "*/" inside the pattern would close the trailing comment.
      const safe = `/${pattern}/${flags}`.split("*/").join("* /");
      this.declData(`extern ScrRegex ${sym};`);
      out.push(
        `${this.link}ScrRegex ${sym} = { .rc = SIZE_MAX, .source = (ScrStr *)&${src}, ` +
          `.flags = (ScrStr *)&${fl}, .bc = NULL }; /* ${safe} */`,
      );
    }
    if (this.regexInstances.size > 0) out.push("");
    for (const [, { sym, cooked }] of this.templateStringsInstances) {
      // One immortal ScrArr per tagged-template site: the data slots point
      // at the interned cooked-string literals (address constants — fully
      // static, no lazy init; reads retain immortal strings, a no-op).
      // len == cap and nothing ever mutates it (TemplateStringsArray is
      // ReadonlyArray, tsc rejects the mutating spellings).
      const slots = cooked.map((s) => `(void *)&${this.internLiteral(s)}`).join(", ");
      this.declData(`extern void *${sym}_data[${cooked.length}];`, `extern ScrArr ${sym};`);
      out.push(
        `${this.link}void *${sym}_data[${cooked.length}] = { ${slots} };`,
        `${this.link}ScrArr ${sym} = { .rc = SIZE_MAX, .len = ${cooked.length}, .cap = ${cooked.length}, ` +
          `.elem = SCR_ELEM_STR, .elem_retain = NULL, .elem_release = NULL, .elem_trace = NULL, ` +
          `.data = (uint64_t *)${sym}_data };`,
      );
    }
    if (this.templateStringsInstances.size > 0) out.push("");
    const embedded = this.mod.embedded;
    emitNpmEmbedding(this, out);
    const globals = this.mod.globals ?? [];
    for (const g of globals) {
      // File-scope statics: zero/NULL-initialized, assigned by %init
      // functions, released (refcounted ones) before the RC audit runs.
      this.declData(`extern ${cDecl(g.type, mangleGlobal(g.id))};`);
      out.push(`${this.link}${cDecl(g.type, mangleGlobal(g.id))}; /* ${g.name} */`);
    }
    if (globals.length > 0) out.push("");
    // Outbound native FFI declarations. string/bytes each expand from one
    // scriptc value to a borrowed pointer+length pair at the C boundary.
    for (const entry of this.mod.ffiImports ?? []) {
      const params = entry.params.flatMap((cls): string[] => {
        switch (cls) {
          case "f64":
            return ["double"];
          case "bool":
          case "u8":
            return ["uint8_t"];
          case "u32":
            return ["uint32_t"];
          case "i32":
            return ["int32_t"];
          case "string":
          case "bytes":
            return ["const uint8_t *", "size_t"];
        }
      });
      const ret =
        entry.returns === "f64" ? "double"
        : entry.returns === "bool" || entry.returns === "u8" ? "uint8_t"
        : entry.returns === "u32" ? "uint32_t"
        : entry.returns === "i32" ? "int32_t"
        : "void";
      this.protoOut(out).push(`extern ${ret} ${entry.symbol}(${params.length > 0 ? params.join(", ") : "void"});`);
    }
    if ((this.mod.ffiImports?.length ?? 0) > 0) out.push("");
    // The forward declarations for every program function. This block IS
    // the shared header's spine once the program is split: it is what lets
    // any part call anything, and it already existed.
    {
      const proto = this.protoOut(out);
      for (const fn of this.mod.functions) {
        proto.push(this.signature(fn) + ";");
        if (this.borrowed.has(fn.name)) proto.push(this.signature(fn, "owning") + ";");
      }
    }
    // Class objects (classes as values): construct-thunk prototypes plus
    // the immortal statics that take their addresses — after the function
    // signatures (the thunks call sc_new_*/the constructors), before
    // anything that references &sc_co_*.
    emitClassObjs(this, out);
    // Vtable slot adapters: prototyped with the vtables (emitStructDefs),
    // defined here where the method bodies they call are declared.
    this.emitVtAdapterDefs(out);
    // Wrappers + interned closures for declared functions used as values.
    // Placed after the forward declarations (they call sc_f_*) and before
    // the bodies (which reference &sc_fc_*).
    emitCoroFrames(this, out, this.coroPlansByFn);
    this.emitAsyncScaffolding(out);
    emitCoroSpawns(this, out, this.coroPlansByFn);
    for (const name of this.fnValues) {
      const fn = this.fnByName.get(name)!;
      const params = ["ScrClosure *sc_env", ...fn.params.map((p) => cDecl(p.type, mangleLocal(p.localId)))];
      const call = `${this.callTargetC(name)}(${fn.params.map((p) => mangleLocal(p.localId)).join(", ")})`;
      const retType = fn.async ? "ScrPromise *" : fn.generator ? "ScrGen *" : cType(fn.returnType);
      // The interned closure is named by every body that uses the function
      // as a value; the wrapper is named by the closure's initialiser.
      this.decl(`${retType}${retType.endsWith("*") ? "" : " "}${mangleWrapper(name)}(${params.join(", ")});`);
      this.declData(
        `extern ${CLOSURE_C_STRUCT} ${mangleFnClosure(name)};`,
      );
      out.push(
        ``,
        `${this.link}${retType}${retType.endsWith("*") ? "" : " "}${mangleWrapper(name)}(${params.join(", ")}) {`,
        `  (void)sc_env;`,
        fn.returnType.kind === "void" && !fn.async && !fn.generator ? `  ${call};` : `  return ${call};`,
        `}`,
        // The field list MIRRORS ScrClosure's, and it has to stay exact:
        // the runtime casts &sc_fc_* to ScrClosure * and writes through
        // it, so a field the literal omits is a write past the object.
        // `implicit_proto` is the prototype object scr_dyn_fn_prototype
        // mints on first demand.
        `${this.link}${CLOSURE_C_STRUCT} ${mangleFnClosure(name)} =`,
        `    ${closureStaticCInit(`&${mangleWrapper(name)}`)};`,
      );
    }
    // Construct-thunk definitions (prototyped with the class objects
    // above): they call sc_new_* and the constructors, both declared.
    emitCtorThunkDefs(this, out);
    // Type-directed JSON walkers (jsonStringify serializers, dynCheck
    // matchers/builders), interned per type during body emission above.
    // The historical gate is `walkerProtos.length > 0` and it stays exactly
    // that for a single TU. Split, walkerData moves DATA definitions out of
    // the proto block and into walkerDefs, so a program whose only walker
    // entry was such a definition would otherwise lose it.
    if (this.link === ""
      ? this.walkerProtos.length > 0 || this.walkerDefs.length > 0 || this.promotedData.length > 0
      : this.walkerProtos.length > 0) {
      const proto = this.protoOut(out);
      out.push("");
      for (const line of this.walkerProtos) proto.push(line);
      out.push("");
      // The data the prototype block used to carry, in its old position.
      for (const line of this.promotedData) out.push(line);
      for (const line of this.walkerDefs) out.push(line);
    }
    // Loop-appended, never spread: `body` scales with the PROGRAM (a large
    // embedded graph emits hundreds of thousands of lines), and a spread
    // push passes every line as a call argument — the engine's stack
    // overflows long before memory matters.
    out.push("");
    const bodyStart = out.length;
    for (const line of body) out.push(line);
    const bodyEnd = out.length;
    if (this.mod.lib !== undefined) {
      // LIBRARY mode: no main(), no scr_init/scr_lib_init, no event
      // loop — the profile-declared external symbols instead. Everything
      // above is unchanged (still all internal linkage).
      this.emitLibEntries(out, globals);
      stampErrorPairing(out);
      out.splice(trapHelperSlot, 0, ...this.labConvDefs(), ...this.dcCountDefs(), ...this.rkCountDefs(), ...this.sharedTrapDefs());
      return { header: null, units: [textBlocks(out)] };
    }
    const refGlobals = globals.filter((g) => isRefCounted(g.type));
    // Interned function-value closures are IMMORTAL (rc == SIZE_MAX), so
    // every lazily-created owned edge hung on one would outlive the RC
    // audit — dropped with the globals through the runtime's one
    // teardown entry point (scr_closure_static_teardown: the
    // own-property table AND the minted implicit prototype). UNGATED on
    // purpose: this used to fire only under moduleUsesDynInvoke, on the
    // premise that Object.defineProperties was the table's only writer.
    // It is not — a keyed write `F.k = v` and a keyed READ of
    // `F.prototype` both reach scr_dyn_fn_props, and the lazily-minted
    // prototype object lives in that table. See the LLVM emitter's note.
    const fnValueProps = [...this.fnValues];
    // Pinned only where the loop runs: a program without one ends right after its entry.
    const pinned = pinnedGlobals(globals, this.tracedShapes);
    if (refGlobals.length > 0 || fnValueProps.length > 0) {
      this.decl(`void sc_release_globals(void);`);
      out.push(`${this.link}void sc_release_globals(void) {`);
      if (pinned.length > 0) out.push(`  scr_cyc_unpin_all();`);
      for (const g of refGlobals) {
        out.push(`  ${releaseCallC(g.type, mangleGlobal(g.id))};`);
      }
      for (const name of fnValueProps) {
        out.push(
          `  scr_closure_static_teardown((ScrClosure *)&${mangleFnClosure(name)});`,
        );
      }
      out.push(`}`, ``);
    }
    const asyncEntry = this.fnByName.get(this.mod.entry)?.async === true;
    const hasAsync = this.mod.functions.some((f) => f.async);
    // Generator programs run the loop too (an empty pass when nothing is
    // pending): its exit accounting notes still-suspended generator
    // fibers as abandoned, so the RC audit downgrades exactly like the
    // async loop-exhaustion story.
    const hasGenerators = this.mod.functions.some((f) => f.generator !== undefined);
    // Embedded npm code can leave island promise chains pending when %main
    // returns (a package function's async work) — the loop's io hook
    // drains the engine's job queue at quiescence, so npm-importing
    // programs always run the loop, like Node always runs its own.
    const usesIsland = embedded !== undefined && embedded.modules.length > 0;
    // A pending module root normally selects Node's exit status 13, but
    // an already-failed node:test run or an embedded process.exitCode has
    // higher precedence. Keep this expression shared with the ordinary
    // successful epilogue so both paths consult the same program verdict.
    const usesNodeTest = moduleUsesNodeTest(this.mod);
    const programExitUsesIsland = !usesNodeTest && usesIsland;
    const programExitCode = usesNodeTest
      ? "scr_test_exit_code()"
      : usesIsland
        ? "scr_island_exit_code()"
        : "0";
    // Exit listeners can read MODULE GLOBALS directly (test/common's
    // runCallChecks over its mustCallChecks ledger — an interned top-level
    // closure, no capture boxes keeping anything alive), so they must run
    // BEFORE sc_release_globals — the atexit half alone would fire after
    // main freed them (observed use-after-free). scr_run_exit_listeners
    // is idempotent (scr_exit_ran), so the atexit becomes a no-op; the
    // code argument is the hint the failure reporters maintain — exactly
    // what the atexit path would have passed.
    const needsRelease = refGlobals.length > 0 || fnValueProps.length > 0;
    const runExitListeners =
      moduleUsesProcessEvents(this.mod) && needsRelease
        ? "scr_run_exit_listeners((double)scr_exit_code_hint_get()); "
        : "";
    const releaseGlobals = needsRelease
      ? `  ${runExitListeners}sc_release_globals();`
      : `  /* no refcounted globals */`;
    const uncaught = (indent: string, releaseTop = false) => [
      `${indent}if (scr_exc_pending()) {`,
      `${indent}  scr_exc_print_uncaught();`,
      `${indent}  ${releaseTop ? "scr_promise_release(sc_top); " : ""}` +
        `${needsRelease ? `${runExitListeners}sc_release_globals(); ` : ""}return 1;`,
      `${indent}}`,
    ];
    // The RC-audit per-SITE table (SCRIPTC_RC_SITES=1 only — see
    // rcSitesRequested). Emitted here, immediately before main, so every
    // closure body it names is already prototyped.
    const rcSiteRows = [...this.closureSites].filter(([sym]) => sym.length > 0);
    if (rcSiteRows.length > 0) {
      out.push(
        `#ifdef SCR_RC_AUDIT`,
        `${this.link}const ScrClosureSite sc_clo_site_tbl[] = {`,
        ...rcSiteRows.map(([sym, site]) =>
          `  { (const void *)&${sym}, ${cStringLiteral(Buffer.from(site, "utf8"))} },`),
        `};`,
        `#endif`,
        ``,
      );
    }
    // The function-name table (scr_runtime.h, ScrFnName). Unlike the
    // RC-audit table above this is unconditional: it is the ANSWER
    // `[Function: name]` needs for every box a WALKER builds, which has
    // only the closure's entry point to go on. Sorted so the TU is a
    // function of the program and not of emission order. Emitted here,
    // with the RC table, for the same reason — the bodies it names are
    // all prototyped by now.
    const fnNameRows = fnNameTableRows(this.fnNames, this.fnCodes);
    if (fnNameRows.length > 0) {
      out.push(
        `${this.link}const ScrFnName sc_fn_name_tbl[] = {`,
        ...fnNameRows.map(([sym, name, code]) =>
          `  { (const void *)&${sym}, ${name === null ? "NULL" : cStringLiteral(Buffer.from(name, "utf8"))}, ${code}u },`),
        `};`,
        ``,
      );
    }
    // The BOXABLE CLASS REGISTRY (scr_dyn_objinst_registry): every class
    // descriptor this program emitted, so the dyn core can resolve a
    // boxed instance's OWN class from its run-time preorder position.
    //
    // It exists for one question the box cannot answer alone: a Derived
    // instance in a Base-typed slot boxes with the BASE's descriptor, so
    // reading `members` off the box's own descriptor would miss every
    // derived method. Sorted by symbol so the TU is a function of the
    // program and not of interning order — the fn-name table's rule, for
    // the same reason.
    //
    // Emitted HERE, after the walker block, because that is where the
    // last descriptor can still be interned: a body emitted earlier is
    // what asks for one.
    const dynClassDescSyms = [...this.dynClassDescs.values()].sort();
    if (dynClassDescSyms.length > 0) {
      out.push(
        `${this.link}const ScrDynClass *const sc_dcl_tbl[] = {`,
        ...dynClassDescSyms.map((s) => `  &${s},`),
        `};`,
        ``,
      );
    }
    // The function-text table (scr_fntext.c, ScrFnText): emitted only when the
    // program converts a function value to its source text. Sorted like the
    // name table, so the TU is a function of the program.
    const usesFnText = moduleUsesFnText(this.mod);
    const fnTextRows = [...this.fnTexts].filter(([sym]) => sym.length > 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (usesFnText) {
      out.push(
        `${this.link}const ScrFnText sc_fn_text_tbl[] = {`,
        // A program that uses fn.text always has a table; with no named
        // closure it holds one NULL row, which the install skips.
        ...(fnTextRows.length > 0
          ? fnTextRows.map(([sym, text]) =>
            `  { (const void *)&${sym}, ${text === null ? "NULL" : cStringLiteral(Buffer.from(text, "utf8"))} },`)
          : [`  { NULL, "" },`]),
        `};`,
        ``,
      );
    }
    out.push(
      // Real argc/argv feed the library's interned process.argv (see
      // scr_lib_init — lazy, so argv-free programs allocate nothing).
      `int main(int argc, char **argv) {`,
      `  scr_init();`,
      // Before anything can box: the registry is read by every keyed
      // access and every method call on a boxed instance.
      ...(dynClassDescSyms.length > 0
        ? [`  scr_dyn_objinst_registry(sc_dcl_tbl, sizeof sc_dcl_tbl / sizeof sc_dcl_tbl[0]);`]
        : []),
      ...(moduleUsesDynClass(this.mod) ? [`  scr_dyn_class_install();`] : []),
      // The dyn view of the EventEmitter API (a boxed emitter instance's on/emit/... members).
      ...(dynClassDescSyms.length > 0 && moduleUsesEmitter(this.mod) ? [`  scr_dyn_ee_install();`] : []),
      ...(this.emitterBoxesListeners ? [`  scr_nonerr_unhandled_fn = &scr_insp_unhandled_nonerr;`] : []),
      ...(fnNameRows.length > 0
        ? [`  scr_fn_names_install(sc_fn_name_tbl, sizeof sc_fn_name_tbl / sizeof sc_fn_name_tbl[0]);`]
        : []),
      ...(fnNameRows.some((r) => (r[2] & 0xc0) !== 0) ? [`  scr_fn_wrap_names_enable();`] : []),
      ...(usesFnText
        ? [`  scr_fn_texts_install(sc_fn_text_tbl, sizeof sc_fn_text_tbl / sizeof sc_fn_text_tbl[0]);`]
        : []),
      ...(rcSiteRows.length > 0
        ? [
            `#ifdef SCR_RC_AUDIT`,
            `  scr_closure_sites_install(sc_clo_site_tbl, sizeof sc_clo_site_tbl / sizeof sc_clo_site_tbl[0]);`,
            `#endif`,
          ]
        : []),
      // The builtin error classes' preorder intervals are program-dependent
      // (they share this module's class-forest numbering, so instanceof and
      // the uncaught printer's Error-range test agree between runtime-made
      // and compiled error objects) — stamp them before any code runs.
      ...this.errorVtStampLines(),
      ERROR_PAIRING_MARK,
      // The runtime emitter vtable's interval, when the program touches
      // node:events (the class def rides the module exactly then).
      ...emitterVtStampLines(this),
      // The runtime stream vtables' intervals, when the program touches
      // node:stream (the emitter story — instanceof and dynamic teardown
      // both dispatch through them).
      ...streamVtStampLines(this),
      `  scr_lib_init(argc, argv);`,
      // Fetch-referencing programs register the native fetch bridge before any
      // island entry (the engine's lazy boot consults it): the ONLY
      // reference to scr_fetch.c, so fetch-free builds never compile or
      // link it (cc.ts gates on the same predicate). moduleUsesFetch is
      // true only for fetch-referencing embedded graphs and for USER-code
      // fetch (the island-backed ambient's globalGet) — both boot the
      // engine before the global is read.
      ...(moduleUsesFetch(this.mod) ? [`  scr_fetch_install();`] : []),
      // A constant multi-byte codec label links scr_text_mb.c (its decoders and index tables): the same predicate.
      ...(moduleUsesTextMb(this.mod) ? [`  scr_text_mb_install();`] : []),
      // Embedded graphs that import node:zlib register the island's zlib
      // bridge before any island entry — the ONLY reference to
      // scr_zlib_island.c (cc.ts compiles it on the same predicate), so
      // zlib-free dynamic builds keep the island's clear refusal.
      ...(moduleEmbedsBuiltin(this.mod, "node:zlib") ? [`  scr_zlib_island_install();`] : []),
      // Embedded graphs that import any of node:http/https/net/tls register
      // the island's socket bridge (scr_net_island.c — cc.ts compiles it
      // and the socket units on the SAME predicate, moduleEmbedsNetIsland;
      // native-fetch builds also register it from scr_fetch_install,
      // idempotently). This line used to test http/https only while the
      // link switch tested all four, so a node:net-only graph linked the
      // bridge and never installed it.
      ...(moduleEmbedsNetIsland(this.mod) ? [`  scr_net_island_install();`] : []),
      // Event-surface programs (signal/exit listeners, stdin events) fill
      // the loop's nullable event hooks before %main — the events unit
      // (scr_events.c) links only when this line is emitted (cc.ts gates
      // on the same predicate, like fetch).
      ...(moduleUsesProcessEvents(this.mod) ? [`  scr_events_install();`] : []),
      // Net-surface programs fill the loop's net hooks before %main — the
      // net unit (scr_net.c) links only when this line is emitted (cc.ts
      // gates on the same predicate, like events). The dyn-install twin
      // stamps the netSocket handle-dispatch ops into the dyn core so
      // sockets can cross the checked-dynamic boundary (SCR_DYN_HANDLE).
      // globalThis.WebSocket rides the same hooks: scr_ws_client.c dials
      // through scr_net_connect and reads through the poller, so without
      // this line the loop never polls and the process exits between the
      // constructor and the handshake (measured).
      // The static fetch rides the same hooks for the same reason
      // globalThis.WebSocket does: scr_fetch_static.c dials through
      // scr_http's client, which reads through the poller — without this
      // line the loop has no pending work at the first turn, so the
      // process exits between the dial and the response head and the
      // program prints NOTHING with exit 0 (measured, and exactly the
      // silent failure a fetch must never have).
      ...(moduleUsesNet(this.mod) || moduleUsesWsGlobal(this.mod) || moduleUsesFetchStatic(this.mod)
        ? [`  scr_net_install();`, `  scr_net_dyn_install();`]
        : []),
      // Http-surface programs additionally stamp the httpReq/httpRes
      // handle-dispatch ops (scr_http.c links exactly when this line is
      // emitted — cc.ts's http gate).
      ...(moduleUsesHttpServer(this.mod) ? [`  scr_http_dyn_install();`] : []),
      // http2-surface programs stamp the h2 session/stream handle-dispatch
      // ops (scr_http2.c links exactly when this line is emitted — cc.ts's
      // http2 gate).
      ...(moduleUsesHttp2(this.mod) ? [`  scr_http2_dyn_install();`] : []),
      // Regex-surface programs stamp the RegExp handle-dispatch ops so a
      // regex can cross into the checked-dynamic tree by reference. The
      // gate is moduleUsesRegex — the SAME switch cc.ts links scr_regex.c
      // on — so the call and the symbol appear together or not at all
      // (a program that boxes a regex necessarily contains one).
      ...(moduleUsesRegex(this.mod) ? [`  scr_regex_dyn_install();`] : []),
      // exec on a dynamic regex: only a program that links the dispatch unit
      // can call it (see moduleUsesRegexExecDyn), so only it installs the body.
      ...(moduleUsesRegexExecDyn(this.mod) ? [`  scr_regex_dyn_exec_install();`] : []),
      // Date-holding programs stamp the Date handle ops (scr_date.c is linked
      // on the same moduleUsesDate switch) so a Date can cross into the
      // checked-dynamic tree by reference.
      ...(moduleUsesDateDyn(this.mod) ? [`  scr_date_dyn_install();`] : []),
      // The live array view's operations, reached by the always-linked dyn units through one pointer.
      ...(moduleUsesDynView(this.mod) ? [`  scr_dyn_view_install();`] : []),
      // The bigint unit's one entry the dyn core reaches by pointer
      // (DataView.getBigInt64/getBigUint64 on a dynamic receiver): installed
      // exactly when scr_bigint.c links (moduleUsesBigInt, cc.ts's gate).
      ...(moduleUsesBigInt(this.mod) ? [`  scr_big_dyn_install();`] : []),
      // The own named-property ops of bytes values (scr_bytes_own.c), exactly when the program can write one.
      ...(moduleUsesBytesOwn(this.mod) ? [`  scr_bytes_own_install();`] : []),
      // Symbol values cross the checked-dynamic tree as handles (SCR_DYNH_SYMBOL): the ops are installed
      // exactly when scr_symbol.c links (moduleUsesSymbol, cc.ts's gate).
      ...(moduleUsesSymbol(this.mod) ? [`  scr_sym_dyn_install();`] : []),
      // SecureContext handles (SCR_DYNH_SECURE_CTX, scr_tls.c): installed exactly when the
      // tls surface links (moduleUsesTls, cc.ts's gate).
      ...(moduleUsesTls(this.mod) ? [`  scr_tls_dyn_install();`] : []),
      ...(moduleUsesAsym(this.mod) ? [`  scr_keyobj_dyn_install();`] : []),
      ...(moduleBoxesUrl(this.mod) ? [`  scr_url_dyn_install();`] : []),
      // The Channel / TracingChannel handle ops (scr_dc.c), whenever dc.* libCalls
      // exist (cc.ts links scr_dc.c on the same predicate).
      ...(moduleUsesDc(this.mod) ? [`  scr_dc_dyn_install();`] : []),
      // Child-stdio programs stamp the child-stream handle-dispatch ops so
      // `child.stdout` can cross into the checked-dynamic tree by
      // reference. scr_child.c is always linked, so this is a plain
      // install gate rather than a link switch.
      ...(moduleUsesChildStream(this.mod) ? [`  scr_child_stream_dyn_install();`] : []),
      // Stream-surface programs fill the loop's stream hook (the deferred
      // next-tick emissions) before %main — scr_stream.c links only when
      // this line is emitted (cc.ts gates on the same predicate).
      ...(moduleUsesStream(this.mod) ? [`  scr_stream_install();`] : []),
      // The static fetch's abort seam: installed only when a program both
      // fetches and holds a signal, which is exactly when cc.ts links
      // scr_fetch_abort.c. It runs BEFORE %main so an already-aborted
      // signal handed to the very first fetch is seen.
      ...(moduleUsesFetchStatic(this.mod) && moduleUsesAbortSignal(this.mod)
        ? [`  scr_fetch_abort_install();`]
        : []),
      // The static fetch's DISPATCHER seam, the same way: installed only
      // when a program writes a dispatcher onto a RequestInit, which is
      // exactly when cc.ts links scr_fetch_dispatch.c.
      ...(moduleUsesFetchDispatch(this.mod) ? [`  scr_fetch_dispatch_install();`] : []),
      // Response.body: cc.ts links scr_fetch_body.c on the same predicate.
      ...(moduleUsesFetchBody(this.mod) ? [`  scr_fetch_body_install();`] : []),
      // Dgram/dns-surface programs fill the loop's dgram hooks the same
      // way — scr_dgram.c links only when this line is emitted.
      ...(moduleUsesDgram(this.mod) ? [`  scr_dgram_install();`] : []),
      // DEP0118 (dns.lookup's empty name) reaches the process warning channel
      // through this hook, installed only when the channel is linked (the
      // dyn-async unit: listeners and the default report live there).
      ...(moduleUsesDgram(this.mod) && moduleUsesDynAsync(this.mod)
        ? [`  scr_dns_set_warn_hook(&scr_emit_warning);`] : []),
      // The core's process warnings (socket timer validation, scr_net.c) reach
      // the dyn channel's emitWarning through this hook, installed only when
      // that unit is linked; otherwise scr_async.c prints the default report.
      ...(moduleUsesDynAsync(this.mod) ? [`  scr_proc_warn_set_hook(&scr_emit_warning);`] : []),
      // fs.watch programs fill the loop's watch hooks the same way —
      // scr_watch.c links only when this line is emitted.
      ...(moduleUsesFsWatch(this.mod) ? [`  scr_watch_install();`] : []),
      // The embedded npm tables must be registered before %main: the %init
      // functions it calls import from them. Static data only — the engine
      // still boots lazily, on the first island entry. Compressed module
      // text (emit-island.ts stores big sources as raw DEFLATE) needs the
      // inflater installed first — scr_zlib.c joins the link on the same
      // moduleEmbedsCompressedNpm predicate (index.ts's zlib switch), so
      // compression-free dynamic builds keep their exact link line.
      ...(embedded && embedded.modules.length > 0
        ? [
            ...(moduleEmbedsCompressedNpm(this.mod)
              ? [`  scr_island_set_inflate(scr_zlib_inflate_exact);`]
              : []),
            `  scr_island_modules(sc_npm_modules, ${embedded.modules.length}, ` +
              `${embedded.edges.length > 0 ? "sc_npm_edges" : "NULL"}, ${embedded.edges.length});`,
          ]
        : []),
      ...(asyncEntry
        ? [`  ScrPromise *sc_top = ${mangleAsyncSpawn(this.mod.entry)}();`]
        : [`  ${mangleFunction(this.mod.entry)}();`]),
      // An ES-module entry's promise jobs queued before a synchronous throw
      // run before its report (Node evaluates the entry inside a job); a
      // CommonJS entry has no job around it. Holds the throw aside itself.
      ...(!asyncEntry && !this.mod.entryCjs && this.mayThrow.has(this.mod.entry) ? [`  scr_entry_throw_jobs();`] : []),
      // An 'uncaughtException' listener consumes the entry's escaped throw
      // (the loop then runs on, like Node).
      ...(!asyncEntry && moduleUsesUncaughtListener(this.mod) ? [`  scr_uncaught_dispatch();`] : []),
      // Uncaught exception from top-level code: Node exits 1.
      ...(this.mayThrow.has(this.mod.entry) && !asyncEntry ? uncaught("  ") : []),
      // The event loop runs to exhaustion (microtasks before timers). A
      // throw escaping a timer callback and unhandled promise rejections
      // both exit 1, like Node.
      ...(hasAsync || hasGenerators || this.usesTimers || usesIsland || moduleUsesEngineFn(this.mod) || moduleCreatesPromises(this.mod) || moduleBoxesProcStream(this.mod)
        ? [
            ...pinned.map((g) => `  scr_cyc_pin((void *)${mangleGlobal(g.id)});`),
            `  bool sc_loop_rejection = ${this.mod.entryCjs ? "scr_loop_run_cjs" : "scr_loop_run"}(${asyncEntry ? "sc_top" : "NULL"});`,
            ...uncaught("  ", asyncEntry),
            `  if (sc_loop_rejection) {`,
            `    scr_discard_unhandled_rejections();`,
            ...(asyncEntry ? [`    scr_promise_release(sc_top);`] : []),
            `    ${needsRelease ? `${runExitListeners}sc_release_globals(); ` : ""}return 1;`,
            `  }`,
            ...(asyncEntry
              ? [
                  `  int sc_top_status = scr_promise_finish_top_level(sc_top);`,
                  `  if (sc_top_status == 1) {`,
                  // Earlier-checkpoint rejections were decided inside the
                  // loop. The fatal module verdict suppresses unrelated
                  // rejections from THIS checkpoint, exactly Node's order.
                  `    scr_discard_unhandled_rejections();`,
                  `    scr_promise_rethrow_top_level(sc_top);`,
                  `    scr_promise_release(sc_top);`,
                  `    scr_exc_print_uncaught();`,
                  `    ${needsRelease ? `${runExitListeners}sc_release_globals(); ` : ""}return 1;`,
                  `  }`,
                  `  scr_promise_release(sc_top);`,
                ]
              : []),
            `  if (scr_report_unhandled_rejections()) {`,
            `    ${needsRelease ? `${runExitListeners}sc_release_globals(); ` : ""}return 1;`,
            `  }`,
            ...(asyncEntry
              ? [
                  `  if (sc_top_status == 13) {`,
                  `    int sc_exit_status = ${programExitCode};`,
                  `    if (sc_exit_status == 0) sc_exit_status = sc_top_status;`,
                  ...(programExitUsesIsland && runExitListeners !== ""
                    ? [`    size_t sc_exit_code_version = scr_island_exit_code_version();`]
                    : []),
                  // finish_top_level initially notes 13; replace that hint
                  // before exit listeners run when a higher-priority
                  // verdict has already selected the process status.
                  `    scr_exit_code_note(sc_exit_status);`,
                  ...(runExitListeners !== "" ? [`    ${runExitListeners.trim()}`] : []),
                  ...(programExitUsesIsland && runExitListeners !== ""
                    ? [
                        `    if (scr_island_exit_code_version() != sc_exit_code_version) {`,
                        `      sc_exit_status = scr_island_exit_code();`,
                        `      scr_exit_code_note(sc_exit_status);`,
                        `    }`,
                      ]
                    : []),
                  ...(needsRelease ? [`    sc_release_globals();`] : []),
                  `    return sc_exit_status;`,
                  `  }`,
                ]
              : []),
          ]
        : []),
      releaseGlobals,
      // node:test programs exit through the runner's verdict (Node's
      // contract: 1 when any non-todo test failed). The loop-run above is
      // guaranteed for these programs — every registration libCall sets
      // usesTimers, so the runner fiber always drains before this line.
      // Island programs exit with process.exitCode when the embedded
      // graph set it (Node's implicit exit status: set it, return
      // normally, exit with it) — 0 when never set.
      `  return ${programExitCode};`,
      `}`,
      ``,
    );
    const trapLines = [...this.labConvDefs(), ...this.dcCountDefs(), ...this.rkCountDefs(), ...this.sharedTrapDefs()];
    out.splice(trapHelperSlot, 0, ...trapLines);
    stampErrorPairing(out);
    if (nParts <= 1) return { header: null, units: [textBlocks(out)] };
    return this.assembleParts(out, banner, out.slice(0, trapHelperSlot),
      bodyStart + trapLines.length, bodyEnd + trapLines.length, nParts);
  }

  /** Cut the assembled file into a shared header and `nParts` translation
   * units.
   *
   * The header is `hdr`: a declaration for everything, built at the
   * emission sites rather than derived from the text here, so a symbol this
   * misses is a compile error naming it and not a silently wrong program.
   *
   * Unit 0 keeps EVERY definition that is not a function body — the literal
   * table, the shapes' RC helpers, the walkers, the thunks, the tables and
   * main — plus a share of the bodies sized so that its extra weight does
   * not make it the long pole. Units 1..n-1 are body slices and nothing
   * else. Cuts land on a top-level `}` so a function is never divided. */
  private assembleParts(
    out: string[],
    banner: string,
    prologue: string[],
    bodyStart: number,
    bodyEnd: number,
    nParts: number,
  ): EmittedProgram {
    const headerName = this.headerName;
    const header = textBlocks([
      banner,
      `/* The shared declarations of a program emitted as ${nParts} translation`,
      `   units. Every unit includes this and nothing else of the program. */`,
      `#ifndef SCR_PROGRAM_DECLS_H`,
      `#define SCR_PROGRAM_DECLS_H`,
      ...prologue.slice(1), // the includes, without a second banner
      ...this.hdr,
      ``,
      `/* The program's file-scope OBJECTS. Unit 0 defines them and skips`,
      `   these: an anonymous-struct type (SCR_STR_LIT, the interned`,
      `   closures) is a DIFFERENT type from a second anonymous struct in`,
      `   the same unit, so the declaration and the definition would not`,
      `   agree. Across units they are compatible, which is the case that`,
      `   matters. */`,
      `#ifndef ${UNIT0_GUARD}`,
      ...this.hdrData,
      `#endif`,
      ``,
      `#endif`,
      ``,
    ]);

    let bodyBytes = 0;
    for (let i = bodyStart; i < bodyEnd; i++) bodyBytes += out[i]!.length + 1;
    let restBytes = 0;
    for (let i = 0; i < out.length; i++) if (i < bodyStart || i >= bodyEnd) restBytes += out[i]!.length + 1;
    // Unit 0 already carries `restBytes` of definitions, so it takes that
    // much less body. A negative share means the definitions alone outweigh
    // an even split; then unit 0 takes no body at all.
    const even = (bodyBytes + restBytes) / nParts;
    const firstShare = Math.max(0, even - restBytes);

    // Cut points: top-level `}` lines, at or after each running target.
    const cuts: number[] = [];
    let acc = 0;
    let target = firstShare;
    for (let i = bodyStart; i < bodyEnd && cuts.length < nParts - 1; i++) {
      acc += out[i]!.length + 1;
      if (out[i] === "}" && acc >= target) {
        cuts.push(i + 1);
        acc = 0;
        target = even;
      }
    }
    cuts.push(bodyEnd);

    const include = `#include "${headerName}"`;
    const unit0: string[] = [];
    for (let i = 0; i < bodyStart; i++) unit0.push(out[i]!);
    for (let i = bodyStart; i < cuts[0]!; i++) unit0.push(out[i]!);
    for (let i = bodyEnd; i < out.length; i++) unit0.push(out[i]!);
    // The include goes after the banner and before anything else: unit 0's
    // own definitions are then checked against the declarations every other
    // unit compiled against, which is the cheapest possible guard against
    // the two drifting.
    unit0.splice(1, 0, `#define ${UNIT0_GUARD} 1`, include);
    // Cut every unit from `out` before any is turned into blocks: textBlocks consumes its lines.
    const unitLines = [unit0];
    for (let k = 0; k < cuts.length - 1; k++) {
      const part: string[] = [
        banner,
        include,
        `/* Translation unit ${k + 2} of ${nParts}: function bodies only. */`,
        ``,
      ];
      for (let i = cuts[k]!; i < cuts[k + 1]!; i++) part.push(out[i]!);
      part.push("");
      unitLines.push(part);
    }
    out.length = 0;
    const units = unitLines.map((lines) => textBlocks(lines));
    return { header, units };
  }

  /* ── library mode ─────────────────────────────────────────────────────
   * The program TU's ONLY external-linkage definitions: the export-map
   * wrappers plus the mode-provided init / sink-registration / reset /
   * collect entries, all delegating their runtime halves to scr_library.c so
   * both backends' emitted bodies are trivially identical. The init entry
   * IS module-graph evaluation: full deterministic reset (program globals
   * released and zeroed — run-once guards included — then the runtime's
   * session reset), the error-vt interval stamps verbatim from today's
   * main, then %main, then the escaped-exception check. */
  emitLibEntries(out: string[], globals: IrGlobal[]): void {
    const lib = this.mod.lib!;
    const autoReset = lib.resultResetSymbol === null;
    out.push(``, `/* ── library-mode entries (profile: ${lib.profileName}) ── */`, ``);
    // Session reset of PROGRAM state: release every refcounted global and
    // zero everything (the run-once module guards included), putting the
    // program back at the not-yet-evaluated state.
    this.decl(`void sc_lib_release_globals(void);`);
    out.push(`${this.link}void sc_lib_release_globals(void) {`);
    for (const g of globals) {
      const name = mangleGlobal(g.id);
      if (isRefCounted(g.type)) {
        out.push(`  ${releaseCallC(g.type, name)}; ${name} = NULL; /* ${g.name} */`);
      } else if (g.type.kind === "bool") {
        out.push(`  ${name} = false; /* ${g.name} */`);
      } else {
        out.push(`  ${name} = 0; /* ${g.name} */`);
      }
    }
    if (globals.length === 0) out.push(`  /* no globals */`);
    out.push(`}`, ``);

    // The runtime detected-trap overlay table (scr_runtime.h declares it,
    // the library trap funnel consults it): flat code/teaching/remediation
    // triples, one per runtime trap code (SC4013–SC4019) the profile
    // declares text for. NULL keeps the funnel's default for that cell;
    // the empty table still defines the symbols the funnel links against.
    if (lib.trapOverlays.length === 0) {
      out.push(`const char *const scr_library_trap_overlays[] = { NULL };`);
    } else {
      const cells = lib.trapOverlays.flatMap((o) => [
        cStringLiteral(Buffer.from(o.code, "utf8")),
        o.teaching !== undefined ? cStringLiteral(Buffer.from(o.teaching, "utf8")) : "NULL",
        o.remediation !== undefined ? cStringLiteral(Buffer.from(o.remediation, "utf8")) : "NULL",
      ]);
      out.push(`const char *const scr_library_trap_overlays[] = { ${cells.join(", ")} };`);
    }
    out.push(`const size_t scr_library_trap_overlays_len = ${lib.trapOverlays.length};`, ``);

    out.push(
      `void ${lib.initSymbol}(void) {`,
      `  scr_library_entry(true, "${lib.initSymbol}"); /* init always resets the result arena */`,
      `  sc_lib_release_globals();`,
      `  scr_library_reset();`,
      ...this.errorVtStampLines(),
      ERROR_PAIRING_MARK,
      ...emitterVtStampLines(this),
      `  ${mangleFunction(this.mod.entry)}();`,
      `  scr_library_check_exc();`,
      `}`,
      ``,
      `void ${lib.sinkRegisterSymbol}(void (*fn)(void *ctx, const uint8_t *msg, size_t msg_len, uint64_t address), void *ctx) {`,
      `  scr_library_set_sink(fn, ctx);`,
      `}`,
      ``,
    );
    if (lib.identity !== undefined) {
      // Profile-declared identity getters (the ask-2 sidecar's boot-time
      // pairing fence): pure data returns with NO entry prologue — exempt
      // from the poisoned guard and every runtime touch (ratified), so a
      // host can read them before init and after a trap.
      out.push(
        `uint64_t ${lib.identity.buildIdSymbol}(void) {`,
        `  return UINT64_C(0x${lib.identity.buildId});`,
        `}`,
        ``,
        `uint32_t ${lib.identity.abiVersionSymbol}(void) {`,
        `  return ${lib.identity.abiVersion}u;`,
        `}`,
        ``,
      );
    }
    if (lib.resultResetSymbol !== null) {
      out.push(
        `void ${lib.resultResetSymbol}(void) {`,
        `  scr_library_entry(false, "${lib.resultResetSymbol}");`,
        `  scr_library_arena_reset();`,
        `}`,
        ``,
      );
    }
    if (lib.collectSymbol !== null) {
      out.push(
        `void ${lib.collectSymbol}(void) {`,
        `  scr_library_entry(false, "${lib.collectSymbol}");`,
        `  scr_library_collect(); /* arena reset + a full cycle collection */`,
        `}`,
        ``,
      );
    }
    for (const e of lib.exports) {
      const params: string[] = [];
      const args: string[] = [];
      e.params.forEach((cls, i) => {
        switch (cls) {
          case "f64":
            params.push(`double a${i}`);
            args.push(`a${i}`);
            break;
          case "bool":
            params.push(`uint8_t a${i}`);
            args.push(`(a${i} != 0)`);
            break;
          case "u8":
            params.push(`uint8_t a${i}`);
            args.push(`(double)a${i}`);
            break;
          case "u32":
            params.push(`uint32_t a${i}`);
            args.push(`(double)a${i}`);
            break;
          case "i32":
            params.push(`int32_t a${i}`);
            args.push(`(double)a${i}`);
            break;
          case "i64":
            // The inbound declared-integer edge (ask 4): the helper
            // converts exactly or delivers the host-contract trap — a
            // value past ±(2^53−1) cannot ride f64 without silent
            // rounding, which is a coercion the author never wrote.
            params.push(`int64_t a${i}`);
            args.push(`scr_library_i64_in(a${i}, ${cStringLiteral(Buffer.from(e.inboundIntTrap!, "utf8"))})`);
            break;
          case "u64":
            params.push(`uint64_t a${i}`);
            args.push(`scr_library_u64_in(a${i}, ${cStringLiteral(Buffer.from(e.inboundIntTrap!, "utf8"))})`);
            break;
          case "string":
            params.push(`const uint8_t *a${i}_ptr`, `size_t a${i}_len`);
            args.push(`scr_library_str_in(a${i}_ptr, a${i}_len)`);
            break;
          case "bytes":
            params.push(`const uint8_t *a${i}_ptr`, `size_t a${i}_len`);
            // The helper's trap message is the compiler-assembled
            // structured trap-teaching form (0x01 text 0x1F SC4012 0x1F
            // symbol [0x1F remediation]) — assembled once at export
            // resolution, identical across both backends.
            args.push(`scr_library_bytes_in(a${i}_ptr, a${i}_len, ${cStringLiteral(Buffer.from(e.inboundBytesTrap!, "utf8"))})`);
            break;
        }
      });
      if (e.returns === "string" || e.returns === "bytes") {
        params.push(`const uint8_t **out`, `size_t *out_len`);
      }
      const retType =
        e.returns === "f64" ? "double"
        : e.returns === "bool" ? "uint8_t"
        : e.returns === "i64" ? "int64_t"
        : e.returns === "u64" ? "uint64_t"
        : "void";
      const call = `${mangleFunction(e.fnName)}(${args.join(", ")})`;
      out.push(`${retType} ${e.symbol}(${params.length > 0 ? params.join(", ") : "void"}) {`);
      // The prologue records this entry's symbol in the funnel's
      // current-entry slot: a detected trap anywhere below names the
      // entry the host called (structured trap-teaching field 2).
      out.push(`  scr_library_entry(${autoReset ? "true" : "false"}, "${e.symbol}");`);
      switch (e.returns) {
        case "void":
          out.push(`  ${call};`, `  scr_library_check_exc();`);
          break;
        case "f64":
          out.push(`  double sc_r = ${call};`, `  scr_library_check_exc();`, `  return sc_r;`);
          break;
        case "i64":
        case "u64":
          // The outbound declared-integer edge (ask 4): every value
          // reaching this return was PROVEN whole and inside the class's
          // range at compile time, so the cast is exact by construction
          // (and the unwind path's 0.0 converts cleanly).
          out.push(
            `  double sc_r = ${call};`,
            `  scr_library_check_exc();`,
            `  return (${retType})sc_r;`,
          );
          break;
        case "bool":
          out.push(`  bool sc_r = ${call};`, `  scr_library_check_exc();`, `  return (uint8_t)(sc_r ? 1 : 0);`);
          break;
        case "string":
          out.push(`  ScrStr *sc_r = ${call};`, `  scr_library_check_exc();`, `  scr_library_str_out(sc_r, out, out_len);`);
          break;
        case "bytes":
          out.push(`  ScrBytes *sc_r = ${call};`, `  scr_library_check_exc();`, `  scr_library_bytes_out(sc_r, out, out_len);`);
          break;
      }
      out.push(`}`, ``);
    }
  }

  emitAsyncScaffolding(out: string[]): void {
    return emitAsyncScaffolding(this, out);
  }

  emitStructDefs(out: string[]): void {
    return emitStructDefs(this, out);
  }

  /* ── vtables (class hierarchies) ──────────────────────────────────────
   * One vtable struct type per hierarchy (named after the root): a ScrVt
   * head — the class's preorder interval for instanceof and its DIRECT
   * release for dynamic teardown — plus one member per virtual slot. Only
   * methods actually overridden somewhere have slots; the slot's signature
   * is the root-most declaring class's, and overriding implementations sit
   * behind reinterpreting adapters (prefix layout makes the `this` cast
   * sound). Each class gets one static const vtable instance stamped into
   * every object it allocates. */

  vtEntriesFor(meta: ClassMeta): { slot: VtSlot; impl: ClassMeta | null }[] {
    return vtEntriesFor(this, meta);
  }

  vtSlotParams(slot: VtSlot, named: boolean): string[] {
    return vtSlotParams(this, slot, named);
  }

  emitVtableDecls(out: string[], hierarchyClasses: ClassMeta[]): void {
    return emitVtableDecls(this, out, hierarchyClasses);
  }

  emitVtableInstances(out: string[], hierarchyClasses: ClassMeta[]): void {
    return emitVtableInstances(this, out, hierarchyClasses);
  }

  emitVtAdapterDefs(out: string[]): void {
    return emitVtAdapterDefs(this, out);
  }

  emitHierarchyClassHelpers(out: string[],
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
    return emitHierarchyClassHelpers(this, out, meta, s);
  }

  /* ── type-directed JSON walkers (jsonStringify / dynCheck) ────────────
   * No dyn is built for stringify and no tags are consulted: the STATIC IR
   * type drives everything, one emitted helper per typeKey (interned, like
   * the array-HOF desugars). dynCheck helpers walk the runtime dyn (ScrDyn)
   * against the target type: match predicates (sc_dm_*) answer "does this
   * dyn fit?" without throwing (union arms are tried in canonical order —
   * first FULL match wins), and builders (sc_dc_*) construct the typed
   * value (+1) or throw a path-annotated TypeError through the exception
   * cell. Recursion terminates because recursive shapes/unions are rejected
   * by the frontend. */

  dynDesc(t: IrType): string {
    return dynDesc(this, t);
  }

  islandAdapter(arity: number, retKind: "void" | "jsval" | "f64" | "bool" | "string"): string {
    return islandAdapter(this, arity, retKind);
  }

  islandTypedAdapter(fn: IrType & { kind: "func" }): string {
    return islandTypedAdapter(this, fn);
  }

  unionTruthyHelper(unionId: string): string {
    return unionTruthyHelper(this, unionId);
  }

  unionEqHelper(unionId: string, sameValue: boolean): string {
    return unionEqHelper(this, unionId, sameValue);
  }

  unionToStrHelper(unionId: string): string {
    return unionToStrHelper(this, unionId);
  }

  unionJoinHelper(unionId: string): string {
    return unionJoinHelper(this, unionId);
  }

  jsonWriteHelper(t: IrType): string {
    return jsonWriteHelper(this, t);
  }

  jsonIndentHelper(): string {
    return jsonIndentHelper(this);
  }

  dynMatchHelper(t: IrType): string {
    return dynMatchHelper(this, t);
  }

  dynCheckHelper(t: IrType): string {
    return dynCheckHelper(this, t);
  }

  dynArmHelper(t: IrType, sole = false): string {
    return dynArmHelper(this, t, sole);
  }

  recordWideHelper(): string {
    return recordWideHelper(this);
  }

  toDynHelper(t: IrType): string {
    return toDynHelper(this, t);
  }

  dynClassDesc(className: string): string {
    return dynClassDesc(this, className);
  }

  dynFuncBoxHelper(t: IrType & { kind: "func" }): string {
    return dynFuncBoxHelper(this, t);
  }

  recordKeyGetHelper(shapeId: string, t: IrType, overflowOnly = false): string {
    return recordKeyGetHelper(this, shapeId, t, overflowOnly);
  }

  recordKeySetHelper(shapeId: string, dynFields = false): string {
    return recordKeySetHelper(this, shapeId, dynFields);
  }

  dynToStrHelper(): string {
    return dynToStrHelper(this);
  }

  caughtToDynHelper(): string {
    return caughtToDynHelper(this);
  }

  /* ── cycle-collection wiring ──────────────────────────────────────────
   * Containers that store a payload's RC entry points as function pointers
   * (obj-kind boxes, union ref arms, promise payloads, the exception cell)
   * also store the payload type's TRACE entry point — non-NULL exactly when
   * the payload type carries a cycle header, which is what the container's
   * own trace keys on (visit when present, release at teardown when not).
   * Closures/unions/promises always carry one (runtime-provided traces);
   * classes/records carry one iff their shape can participate in a cycle
   * (emitted trace); strings/arrays/dyn never can. */

  traceAdapterC(t: IrType): string | null {
    return traceAdapterC(this, t);
  }

  traceArgC(t: IrType): string {
    return traceArgC(this, t);
  }

  boxNewC(t: IrType): string {
    return boxNewC(this, t);
  }

  arrNewC(elem: IrType, capExpr: string | number): string {
    return arrNewC(this, elem, capExpr);
  }

  /* ── plumbing ─────────────────────────────────────────────────────── */

  line(text: string): void {
    this.lines.push("  ".repeat(this.indent) + text);
  }

  /** Allocate ONE emitted coroutine state for the plan point the walk is
   * standing on, and return its STATE index (what the label and
   * `sc_b->state` are numbered by).
   *
   * The three suspension emitters (await, union, hop) all draw through here
   * so that the plan cursor and the state table can never advance
   * independently -- drawing one without the other is exactly the desync the
   * closing assertion was added to catch, and a single draw site means there
   * is one place to get it right rather than three.
   *
   * THE BOUND CHECK STAYS, and still means what it meant: the cursor may not
   * run past the plan. What it no longer implies is that one point yields one
   * state; that is now the business of the two inclusions at the end of the
   * body, which is where multiplicity is judged. */
  coroDrawState(fnName: string, pointCount: number): number {
    if (this.coroPointIndex >= pointCount) {
      throw new Error(
        `emitter bug: coroutine plan cursor ${this.coroPointIndex} is past the ` +
          `plan, which holds ${pointCount} suspension point(s) for ${fnName}. ` +
          `A suspension node was walked more times than the plan accounts for. ` +
          `If this is a body emitted more than once (a finally runs up to three ` +
          `copies), the cursor must be RESET to that body's first point before ` +
          `each copy -- see emitTryFinally -- not allowed to run on.`,
      );
    }
    const planIndex = this.coroPointIndex++;
    this.coroStates.push(planIndex);
    return this.coroStates.length - 1;
  }

  srcComment(loc: SrcLoc): string {
    if (!this.lineStarts) return "";
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= loc.start) lo = mid;
      else hi = mid - 1;
    }
    return ` /* ${this.mod.sourceFile}:${lo + 1} */`;
  }

  /** EVERY temp joins its frame, refcounted or not, and the reason is the
   * coroutine lowering rather than ownership.
   *
   * `emitCoroAwait` spills the frames across a park because the resume
   * function RETURNS to the scheduler: every C local in it dies, and the
   * resume `goto` jumps over the declaration, so a temp written before the
   * park and read after it comes back indeterminate. The frames were the
   * only register of live temps, and they held refcounted ones only -- so a
   * `double` or a `bool` evaluated before a nested suspension was silently
   * lost. Measured, with the knob on and nesting admitted:
   * `j2n(n1(8), await pf(3))` answered NaN for 8004, `new Pair(n1(8), await
   * pf(3))` answered 4, and `n1(8) * 1000 + await pf(3)` answered NaN --
   * right type, right magnitude, wrong answer, which no turn count or
   * structure check can see.
   *
   * It is registered HERE, at the one place that mints a temp and knows its
   * type, rather than enumerated per construct. The alternative on the table
   * was a list of non-lowerable POSITIONS; it would have had to name 16 IR
   * kinds that share the batching shape plus `bin`, which has no `args` at
   * all, and the three that had actually been probed would have admitted
   * `new.args` in silence.
   *
   * OWNERSHIP IS UNCHANGED, and that is what makes this safe: `releaseFrame`
   * asks `isRefCounted` before writing a release, so a non-refcounted entry
   * is spill bookkeeping and nothing else. `moveTemp` already returns early
   * for them, so they simply stay listed until the frame pops.
   *
   * The push is conditional on a frame EXISTING because a non-refcounted
   * temp could previously be minted outside one; a park cannot happen there,
   * and the emitted-C guard in the coro tests covers the claim. */
  newTemp(type: IrType, init: string): Temp {
    const name = `sc_t${this.tempCounter++}`;
    this.line(`${cDecl(type, name)} = ${init};`);
    if (this.frames.length > 0) this.currentFrame().push({ name, type });
    return { name, type };
  }

  /** Register an ALREADY-DECLARED result temp in its frame, on exactly
   * newTemp's terms -- see the note above it for why EVERY temp joins a
   * frame, refcounted or not.
   *
   * newTemp cannot serve the BRANCHING results (`ternary`, `logical`,
   * `nullish`, `orDefault`, `optChain`, `unionDisc`, `unionKeyGet`): their
   * slot is declared BEFORE the arms and written INSIDE them, so there is
   * no initializer to mint it from. All nine sites registered the slot
   * only `if (isRefCounted(...))` -- ownership bookkeeping, which is what
   * the frames used to be for -- and so a `double` or a `bool` branch
   * result was invisible to emitCoroAwait's spill. Measured on the
   * stackless C lane, knob on: `console.log("r", f() ? 7 : 9, await p(8))`
   * answered `r 3.56684903562e-312 8`, `f() && g()` answered false, and
   * `s.kind` over a shared-field union answered 6.95e-310 -- the slot is a
   * C local in the resume function, the park RETURNS to the scheduler, and
   * the resume `goto` jumps over its declaration. 7470 is the corpus
   * program that caught it (`awaited 0 8` for `awaited 7 8`): `await` of a
   * `T | PromiseLike<T>` lowers to a ternary, so TWO of them in one
   * argument list put the first ternary's result across the second's park.
   *
   * OWNERSHIP IS UNCHANGED: releaseFrame skips a non-refcounted entry and
   * moveTemp returns early for one, so this is spill bookkeeping only. The
   * frame-exists guard is newTemp's, and refcounted keeps the historical
   * loud failure -- currentFrame throws when there is no frame to own it. */
  registerTemp(t: Temp): void {
    if (!isRefCounted(t.type) && this.frames.length === 0) return;
    this.currentFrame().push({ name: t.name, type: t.type });
  }

  /** newTemp for a value that IS an interned immortal static (see
   * `Temp.immortal`): the initializer is the address itself rather than a
   * retain of it, and the frame entry is marked so `releaseFrame` writes no
   * release. Every other part of the discipline is unchanged — the temp is
   * in its frame, `moveTemp` finds it, and a consumer that takes ownership
   * of it and releases it later is releasing an immortal, which the runtime
   * already treats as a no-op. */
  newImmortalTemp(type: IrType, init: string): Temp {
    const name = `sc_t${this.tempCounter++}`;
    this.line(`${cDecl(type, name)} = ${init};`);
    // Registered on the same terms as newTemp, so the two cannot drift.
    // `releaseFrame` skips an immortal before it ever asks about refcounting.
    if (this.frames.length > 0) this.currentFrame().push({ name, type, immortal: true });
    return { name, type };
  }

  /** A BORROWED compiler temp: the value is read straight out of the
   * binding that already owns it, with no retain, and it does NOT join the
   * release frame. Only sound where a surrounding operation has proved
   * that nothing evaluated before the temp's last use can overwrite that
   * binding (isStableReceiverOperand).
   *
   * Distinct from newImmortalTemp, and the difference matters: an immortal
   * IS owned (+1 on a value whose rc is SIZE_MAX, so the release is a
   * runtime no-op and may be skipped). A borrow was never +1 at all, so a
   * release of it would really decrement. It therefore stays OUT of the
   * frame entirely rather than joining it with a skip flag. A consumer
   * that later tries to take ownership of one hits moveTemp's "not found
   * in any frame" emitter bug -- loud at compile time, which is the
   * correct failure for an unsound borrow. */
  newBorrowedTemp(type: IrType, init: string): Temp {
    const name = `sc_t${this.tempCounter++}`;
    this.line(`${cDecl(type, name)} = ${init};`);
    return { name, type };
  }

  /** newTemp for a MAY-THROW runtime call: the result joins its frame
   * BEFORE the standard pending check, so an unwind releases the dummy
   * (NULL for refcounted kinds) harmlessly and the value is only read past
   * the check. The shared shape of every fallible boundary call — jsOp,
   * jsExit, composite jsMarshal, dynCheck, await reads. */
  fallibleTemp(type: IrType, call: string): Temp {
    const t = this.newTemp(type, call);
    this.emitPendingCheck();
    return t;
  }

  currentFrame(): Temp[] {
    const frame = this.frames[this.frames.length - 1];
    if (!frame) throw new Error("emitter bug: no active statement frame");
    return frame;
  }

  /** Strike a refcounted temp from its frame: ownership is being moved. */
  moveTemp(t: Temp): void {
    if (!isRefCounted(t.type)) return;
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const idx = this.frames[i]!.findIndex((e) => e.name === t.name);
      if (idx >= 0) {
        this.frames[i]!.splice(idx, 1);
        return;
      }
    }
    throw new Error(`emitter bug: moved temp ${t.name} not found in any frame`);
  }

  /** The release call for one owned refcounted value. */
  releaseValue(name: string, type: IrType): void {
    this.line(`${releaseCallC(type, name)};`);
  }

  /** The scope a `varDecl`'s local belongs to.
   *
   * Without seqExpr regions this was always the innermost scope, and for
   * every local that is not seq-scoped it still is: a region is skipped
   * over, so the local lands in the same scope it landed in before. A
   * seq-scoped local belongs to the region it was declared in, which is
   * the innermost scope at the moment its varDecl emits (its own
   * seqExpr pushed it; nothing else pushes a scope in between). The
   * `seqScopeAt.has` test on the top is a belt-and-braces check: if the
   * innermost scope is somehow NOT a region, the local takes the old
   * path rather than a region that is not its own. */
  declare(localId: string, entry: ScopeEntry): void {
    const scope = this.declScope(localId);
    entry.local = localId;
    entry.region = this.seqScopeAt.has(this.scopes.indexOf(scope));
    if ((this.seqScopeAt.size > 0 || this.inlineStmts > 0) && !entry.region) entry.reset = true;
    scope.push(entry);
  }

  private declScope(localId: string): ScopeEntry[] {
    const top = this.scopes.length - 1;
    if (this.seqScoped.has(localId) && this.seqScopeAt.has(top)) return this.scopes[top]!;
    let i = top;
    while (i > 0 && this.seqScopeAt.has(i)) i--;
    return this.scopes[i]!;
  }

  releaseFrame(frame: ScopeEntry[]): void {
    for (const t of frame) {
      // An interned immortal: its release is a runtime no-op by
      // construction (rc == SIZE_MAX), so writing one costs a call site and
      // buys nothing. Skipped here rather than at the declaration so the
      // temp stays in the frame for moveTemp and the rest of the ownership
      // discipline.
      if (t.immortal) continue;
      // A NON-REFCOUNTED entry is in the frame only so a park can spill it
      // (see newTemp); it owns nothing and there is no release to write.
      // Asking the type rather than carrying a flag keeps this answer and
      // newTemp's from being two copies that can drift.
      if (!t.boxed && !isRefCounted(t.type)) continue;
      this.releaseEntry(t);
    }
  }

  private releaseEntry(t: ScopeEntry): void {
    if (t.local !== undefined && this.exprDeclared.has(t.local) && t.region !== true && t.reset !== true) {
      throw new Error(`internal compiler error: ${t.local} is declared inside an expression and released by a block without being reset`);
    }
    if (t.boxed) this.line(`scr_box_release(${t.name});`);
    else this.releaseValue(t.name, t.type);
    if (t.reset === true) this.line(`${t.name} = NULL;`);
  }

  /** THE release-on-jump path (break/continue/return): pending statement
   * frames and entered scopes down to (and excluding nothing above) the
   * given depths, innermost first — everything whose normal fall-through
   * releases the jump bypasses. The jump target's own frame/scope stay
   * live: a loop's releases after the loop and a switch's after its end
   * label are still on the jump's path (return passes 0/0 — it leaves the
   * whole function). */
  releaseForJump(frameDepth: number, scopeDepth: number): void {
    for (let i = this.frames.length - 1; i >= frameDepth; i--) this.releaseFrame(this.frames[i]!);
    for (let i = this.scopes.length - 1; i >= scopeDepth; i--) this.releaseFrame(this.scopes[i]!);
  }

  /** True when the last statement is a jump — its emission already released
   * everything it had to, and the fall-through releases after it would be
   * dead double-release code. `throw` counts: it unwinds (to a handler or
   * out of the function) through the same release path. */
  endsWithJump(stmts: IrStmt[]): boolean {
    const last = stmts[stmts.length - 1]?.kind;
    return last === "return" || last === "break" || last === "continue" || last === "throw" || last === "rethrow" || last === "runtimeFence";
  }

  /** THE unwind path at a point where an exception is pending: release
   * everything between here and the innermost try handler — or the whole
   * function — via releaseForJump, then jump to the handler / return a
   * dummy value (never read: callers of a may-throw function test the
   * pending flag before using the result). Callers own the surrounding
   * `if (scr_exc_pending())`; a `throw` unwinds unconditionally. */
  emitUnwind(): void {
    const target = this.tryStack[this.tryStack.length - 1];
    const key = target ? target.label : "";
    const fd = target ? target.frameDepth : 0;
    const sd = target ? target.scopeDepth : 0;
    const live: ScopeEntry[] = [];
    for (let i = sd; i < this.scopes.length; i++) live.push(...this.scopes[i]!);
    for (let i = fd; i < this.frames.length; i++) live.push(...this.frames[i]!);
    const owned = live.filter((t) => !t.immortal && (t.boxed === true || isRefCounted(t.type)));
    for (const t of owned) if (!this.unwindSeq.has(t)) this.unwindSeq.set(t, this.unwindCounter++);
    owned.sort((a, b) => this.unwindSeq.get(b)! - this.unwindSeq.get(a)!);
    // an entry's identity at an exit is its number AND the name it is released through: a coroutine resume renames a spilled temp, and a cascade written under the old name must not be entered from there
    const seqs = owned.map((t) => `${this.unwindSeq.get(t)!}:${t.boxed === true ? "b" : "v"}:${t.name}`);
    let list = this.unwindLadders.get(key);
    if (!list) this.unwindLadders.set(key, (list = []));
    let best: { c: { seqs: string[]; labels: string[] }; j: number; len: number } | null = null;
    for (const c of list) {
      for (let j = 0; j <= c.seqs.length; j++) {
        const len = c.seqs.length - j;
        if (len > seqs.length || (best !== null && len <= best.len)) continue;
        let ok = true;
        for (let k = 0; k < len; k++) if (seqs[seqs.length - len + k] !== c.seqs[j + k]) { ok = false; break; }
        if (ok) best = { c, j, len };
      }
    }
    const emitRung = (t: ScopeEntry): void => this.releaseEntry(t);
    if (best !== null) {
      const extras = seqs.length - best.len;
      if (extras > 0) {
        // the new exit is itself a cascade: its extra rungs get labels, and from the shared part on it enters the base cascade's labels
        const label = `sc_ul${this.unwindCounter++}`;
        const labels: string[] = [];
        for (let i = 0; i < extras; i++) labels.push(`${label}_${i}`);
        for (let i = 0; i <= best.len; i++) labels.push(best.c.labels[best.j + i]!);
        list.push({ seqs, labels });
        for (let i = 0; i < extras; i++) {
          this.line(`${labels[i]}:;`);
          emitRung(owned[i]!);
        }
      }
      const enter = best.c.labels[best.j]!;
      if (target) target.used = true;
      this.line(`goto ${enter};`);
      return;
    }
    const label = `sc_ul${this.unwindCounter++}`;
    const labels: string[] = [];
    for (let i = 0; i <= owned.length; i++) labels.push(`${label}_${i}`);
    list.push({ seqs, labels });
    for (let i = 0; i < owned.length; i++) {
      this.line(`${labels[i]}:;`);
      emitRung(owned[i]!);
    }
    this.line(`${labels[owned.length]}:;`);
    if (target) {
      target.used = true;
      this.line(`goto ${target.label};`);
      return;
    }
    if (this.currentCoro !== null) {
      // THE FOURTH COMPLETION PATH, dispatched on the PROPERTY exactly as
      // finishLines in emit-stmts.ts dispatches the other three. A converted
      // GENERATOR owns no promise -- decision 3 leaves base->promise NULL --
      // and coroUnwind's scr_coro_finish_throw rejects it. The three RETURN
      // paths were routed away from coroFinish and this one was not, because
      // it lives in a different file and the count that drove that fix was a
      // count of return paths.
      //
      // For an async body: the frame owns the promise, and an escaping
      // exception settles it as a rejection rather than unwinding past a
      // caller that no longer exists.
      const lifted = this.currentFn?.captures !== undefined;
      const lines =
        this.currentFn?.generator !== undefined ? genCoroUnwind(lifted) : coroUnwind(lifted);
      for (const l of lines) this.line(l);
      return;
    }
    const t = this.currentReturnType;
    if (t.kind === "void") this.line(`return;`);
    // procStream is the scalar fd double (emit-types: "double"), so its
    // default is 0 like f64, not NULL.
    else if (t.kind === "f64" || t.kind === "procStream") this.line(`return 0;`);
    else if (t.kind === "bool") this.line(`return false;`);
    else this.line(`return NULL;`);
  }

  errorVtStampLines(): string[] {
    return errorVtStampLines(this);
  }

  /** The C symbol a direct call or closure enters a function through:
   * async bodies are entered via their emitted spawn wrapper (which runs
   * the fiber eagerly to its first suspension and returns the promise);
   * generator bodies via theirs (which only ALLOCATES the suspended
   * fiber and returns the generator object). */
  callTargetC(fnName: string): string {
    const fn = this.fnByName.get(fnName);
    // ORDER MATTERS: an async GENERATOR sets both flags and enters
    // through the lazy gen-spawn wrapper, never the eager async one.
    if (fn?.generator !== undefined) return mangleGenSpawn(fnName);
    if (fn?.async === true) return mangleAsyncSpawn(fnName);
    return mangleFunction(fnName);
  }

  /** The emitter contract for exceptions: after EVERY call that can throw
   * (per the may-throw analysis), test the pending flag and unwind. */
  emitPendingCheck(): void {
    // the pending branch is the cold arm: no throw is the common case at every one of these sites
    this.line(`if (__builtin_expect(scr_exc_pending(), 0)) {`);
    this.indent++;
    this.emitUnwind();
    this.indent--;
    this.line(`}`);
  }

  /** The unwind branch of a call that ANSWERS whether it threw (the guarded frozen-array entry points): no per-call reload of the exception flag. */
  emitUnwindIf(cond: string): void {
    this.line(`if (${cond}) {`);
    this.indent++;
    this.emitUnwind();
    this.indent--;
    this.line(`}`);
  }

  /** The immortal static for a bigint literal, or null when the spelling is not one BigInt() reads. */
  internBig(text: string): string | null {
    let ent = this.bigInstances.get(text);
    if (!ent) {
      let v: bigint;
      try { v = BigInt(text); } catch { return null; }
      if (v < 0n) return null;
      const limbs: number[] = [];
      for (; v > 0n; v >>= 32n) limbs.push(Number(v & 0xffffffffn));
      ent = { sym: `sc_big_${this.bigInstances.size}`, limbs };
      this.bigInstances.set(text, ent);
    }
    return ent.sym;
  }

  internLiteral(text: string): string {
    let sym = this.literals.get(text);
    if (!sym) {
      sym = `sc_lit_${this.literals.size}`;
      this.literals.set(text, sym);
    }
    return sym;
  }

  /** The class object's static symbol (classes as values), registering it
   * for assembly on first use and interning the .name literal while the
   * literal table is still open (bodies emit before the file assembles —
   * the regex-literal discipline). */
  classObjSym(className: string): string {
    let sym = this.classObjs.get(className);
    if (!sym) {
      const meta = this.classMeta.get(className);
      if (!meta) throw new Error(`emitter bug: classRef to unknown class ${className}`);
      this.internLiteral(meta.def.jsName ?? "");
      sym = mangleClassObj(className);
      this.classObjs.set(className, sym);
    }
    return sym;
  }

  /** True when construction through a classval of `className` can throw:
   * the runtime callee is the static class's constructor or any strict
   * descendant's (classval flows never leave the subtree). */
  newValueMayThrow(className: string): boolean {
    const meta = this.classMeta.get(className);
    if (!meta) throw new Error(`emitter bug: newValue on unknown class ${className}`);
    const any = (m: ClassMeta): boolean =>
      this.mayThrow.has(`%${m.def.name}.constructor`) || m.children.some(any);
    return any(meta);
  }

  /** The undefined arm's tag of a union type, or -1 (not a union / no
   * undefined arm). A record FIELD with such a type is optional-flavored:
   * the JSON serializer DROPS it while it holds the undefined arm and the
   * dynCheck builder produces the undefined arm for a MISSING key — both
   * exactly Node's optional-field behavior. */
  undefinedArmTag(t: IrType): number {
    if (t.kind !== "union") return -1;
    const def = this.unionsById.get(t.unionId);
    return def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
  }

  /** The interned immortal instance for a UNIT arm of a union — asserts the
   * arm really is payload-less (undefined/null). */
  internUnitInstance(unionId: string, tag: number): string {
    const arm = this.unionsById.get(unionId)?.arms[tag];
    if (!arm || !isUnitType(arm)) {
      throw new Error(`emitter bug: unit instance for non-unit arm ${tag} of ${unionId}`);
    }
    const key = `${unionId}:${tag}`;
    let sym = this.unitInstances.get(key);
    if (!sym) {
      sym = `sc_unit_${this.unitInstances.size}`;
      this.unitInstances.set(key, sym);
    }
    return sym;
  }

  /** The C expression for that instance — the one pointer every unit-arm
   * value of this (union, tag) is: rc == SIZE_MAX, so RC entry points and
   * the collector both skip it and no retain is ever owed. */
  unitInstanceRef(unionId: string, tag: number): string {
    return `(ScrUnion *)&${this.internUnitInstance(unionId, tag)}`;
  }

  /** The ABSENT element value for an array slot, in C — the one spelling of
   * it. Three producers push it: arrayNewLen (`Array.from({length: n})`),
   * the growth half of `a.length = n`, and arrayClear (the tombstone write
   * `a[i] = null as unknown as T`). A union carrying an undefined arm holds
   * the interned immortal unit instance, so the slot reads JS-exactly;
   * every other refcounted element kind holds NULL, a hole that
   * scr_arr_get_ref refuses on read. Scalars have no absent value that is
   * not a lie — their zero — so the frontend only builds those nodes where
   * it has proven every slot is written first. */
  /** HOLE (sq5): the in-band marker a hole-making operation (`new Array(n)`,
   * `a.length = n` growth, a write past the end) stores: the HOLE NaN payload
   * for number slots, NULL for every ref slot (bool has none: the frontend
   * refuses a hole-making write on bool[]). Distinct from absentElemC, which is
   * an explicit undefined value for unions and dyn. */
  holeElemC(elem: IrType): string {
    if (elem.kind === "f64") return "scr_num_hole()";
    if (elem.kind === "bool") return "false";
    return "NULL";
  }

  /** The value a HOLE reads as, for element types that have a value for
   * undefined (dyn, undefined-armed unions); null otherwise (a plain read of
   * a ref hole keeps its trap, the documented stance). */
  undefHoleReadC(elem: IrType): string | null {
    if (elem.kind === "dyn") return "scr_dyn_undefined()";
    if (elem.kind === "union") {
      const def = this.unionsById.get(elem.unionId);
      const tag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
      if (tag >= 0) return this.unitInstanceRef(elem.unionId, tag);
    }
    return null;
  }

  /** The COPY read (spread, pushSpread): a hole copies as undefined where the
   * element type has a value for it (iteration yields undefined, not a hole). */
  copyReadC(elem: IrType, arr: string, idx: string): string {
    if (elem.kind === "f64") return `scr_arr_get_f64(${arr}, ${idx})`; /* a HOLE reads as undefined */
    if (elem.kind === "bool") return `scr_arr_get_bool(${arr}, ${idx})`;
    if (elem.kind === "string") return `scr_arr_copy_ref_or(${arr}, ${idx}, (void *)scr_str_absent())`;
    const u = this.undefHoleReadC(elem);
    if (u !== null) return `scr_arr_copy_ref_or(${arr}, ${idx}, (void *)${u})`;
    return `scr_arr_copy_ref(${arr}, ${idx})`;
  }

  /** The for-of element read: iteration yields undefined for a hole where the element type
   * has a value for it (number marker, dyn / undefined-armed union); a string or other ref
   * element keeps the checked read (a hole there refuses loudly, never reads as a value). */
  forOfReadC(elem: IrType, arr: string, idx: string): string {
    const u = this.undefHoleReadC(elem);
    if (u !== null) return `scr_arr_copy_ref_or(${arr}, ${idx}, (void *)${u})`;
    return `scr_arr_get_${elem.kind === "f64" ? "f64" : elem.kind === "bool" ? "bool" : "ref"}(${arr}, ${idx})`;
  }

  absentElemC(elem: IrType): string {
    if (elem.kind === "union") {
      const def = this.unionsById.get(elem.unionId);
      const tag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
      if (tag >= 0) return this.unitInstanceRef(elem.unionId, tag);
    }
    if (elem.kind === "f64") return "0";
    if (elem.kind === "bool") return "false";
    // A dyn slot's hole reads as JS undefined: the runtime's immortal
    // undefined node (scr_json.c), so pushing it and releasing it owe nothing.
    if (elem.kind === "dyn") return "scr_dyn_undefined()";
    return "NULL";
  }

  /** The class-newFn initialization line for a field whose type ADMITS
   * undefined — such fields start as JS's `undefined`, never the calloc
   * NULL: tsc's strictPropertyInitialization accepts them with no
   * initializer and no constructor assignment (undefined is in the type),
   * so a fresh instance is readable before any assignment runs — a method
   * assigns later, a constructor branch skips it, a base constructor's
   * virtual call reads a derived field before super() returns. Node reads
   * `undefined` there; a NULL payload pointer would be a segfault (union
   * fields) or a silent nothing (jsval fields). Undefined-armed unions get
   * the interned immortal unit instance (free; releases skip it); jsval
   * (`any`) fields get an engine undefined cell — such classes exist only
   * in --dynamic builds, and the field's release balances it. Empty for
   * every type that cannot hold undefined (tsc's SPI guards those) and for
   * record shapes' construction paths, which write every field. */
  undefFieldInitLineC(name: string, t: IrType, absent = false): string[] {
    if (absent && t.kind === "dyn") {
      return [`  o->${mangleField(name)} = scr_dyn_absent(); /* ${name} starts absent (no own property yet) */`];
    }
    if (t.kind === "jsval") {
      return [`  o->${mangleField(name)} = scr_jsval_undefined(); /* ${name} starts undefined */`];
    }
    // A CHECKED-DYNAMIC field (`unknown`/`any` without --dynamic, and the
    // `%props` table a run-time-keyed defineProperty needs) admits
    // undefined too, and the calloc NULL was not "undefined": every read
    // of it is a scr_dyn_retain(NULL) — a SEGFAULT, measured on
    // `class C { u?: unknown; n: number; constructor(){ this.n = 1 } }`,
    // where Node answers `true` to `c.u === undefined`. The interned
    // undefined singleton is immortal, so the retain/release pair around
    // the field costs nothing and the store needs no teardown.
    if (t.kind === "dyn") {
      return [`  o->${mangleField(name)} = scr_dyn_undefined(); /* ${name} starts undefined */`];
    }
    const tag = this.undefinedArmTag(t);
    if (tag < 0 || t.kind !== "union") return [];
    return [`  o->${mangleField(name)} = ${this.unitInstanceRef(t.unionId, tag)}; /* ${name} starts undefined */`];
  }

  /* ── functions ────────────────────────────────────────────────────── */

  /** `entry`: the borrowing body of a function with borrowed parameters (ir/borrow-params.ts), else the owning symbol. */
  signature(fn: IrFunction, entry: "body" | "owning" = "body"): string {
    const boxedIds = new Set(fn.locals.filter((l) => l.boxed).map((l) => l.id));
    const parts = fn.params.map((p) =>
      // A boxed param's sc_l_ name is its box; the raw value arrives under
      // a sc_p_ name and is moved into the box in the prologue.
      cDecl(p.type, boxedIds.has(p.localId) ? mangleRawParam(p.localId) : mangleLocal(p.localId)),
    );
    // Lifted functions receive their closure first.
    if (fn.captures !== undefined) parts.unshift("ScrClosure *sc_env");
    const params = parts.length ? parts.join(", ") : "void";
    // A guarded numeric kernel (ir/f64-raw.ts) gets a second machine-code clone with wider vectors, picked once when the program is loaded.
    const kernel = entry === "body" && rawReceivers(fn).length > 0 ? "SCR_KERNEL_CLONES " : "";
    return `${fn.cold ? COLD_ATTR : ""}${this.link}${kernel}${cType(fn.returnType)} ${mangleFunction(fn.name)}${entry === "body" && this.borrowed.has(fn.name) ? BORROW_SUFFIX : ""}(${params})`;
  }

  emitFunction(fn: IrFunction): void {
    unionCheckFunction();
    emitFunction(this, fn);
    const mask = this.borrowed.get(fn.name);
    if (mask !== undefined) this.emitOwningEntry(fn, mask);
  }

  /** The owning symbol of a function with borrowed parameters: call the body, then drop the references the caller moved in. */
  private emitOwningEntry(fn: IrFunction, mask: readonly boolean[]): void {
    const boxedIds = new Set(fn.locals.filter((l) => l.boxed).map((l) => l.id));
    const names = fn.params.map((p) => (boxedIds.has(p.localId) ? mangleRawParam(p.localId) : mangleLocal(p.localId)));
    const call = `${mangleFunction(fn.name)}${BORROW_SUFFIX}(${names.join(", ")})`;
    const isVoid = fn.returnType.kind === "void";
    this.lines.push(`${this.signature(fn, "owning")} {`);
    this.lines.push(isVoid ? `  ${call};` : `  ${cDecl(fn.returnType, "sc_r")} = ${call};`);
    fn.params.forEach((p, i) => {
      if (mask[i]) this.lines.push(`  ${releaseCallC(p.type, names[i]!)};`);
    });
    if (!isVoid) this.lines.push(`  return sc_r;`);
    this.lines.push(`}`, ``);
  }

  /** Function name -> borrowed parameter positions (ir/borrow-params.ts). */
  get borrowed(): ReadonlyMap<string, readonly boolean[]> {
    return borrowedParams(this.mod);
  }

  /* ── statements ───────────────────────────────────────────────────── */

  emitBlock(stmts: IrStmt[], setup?: (scope: ScopeEntry[]) => void): void {
    return emitBlock(this, stmts, setup);
  }

  emitStmts(stmts: IrStmt[]): void {
    return emitStmts(this, stmts);
  }

  emitStmt(s: IrStmt): void {
    return emitStmt(this, s);
  }

  /** A fresh loop jump-target entry. `continueLabel` null means "C
   * continue is correct" (while/forOf) — but a LABELED loop always
   * allocates one (a labeled continue arriving from a nested loop needs a
   * goto), and every labeled loop gets a lazy end label for labeled break
   * (a C break only exits the innermost loop). */
  loopTarget(continueLabel: string | null, labels: string[] | undefined): (typeof this.jumpTargets)[number] & { kind: "loop" } {
    return {
      kind: "loop",
      continueLabel: continueLabel === null && labels !== undefined ? `sc_cont_${this.labelCounter++}` : continueLabel,
      usedContinue: false,
      endLabel: labels !== undefined ? `sc_end_${this.labelCounter++}` : null,
      usedEnd: false,
      ...(labels !== undefined && { labels }),
      scopeDepth: this.scopes.length,
      frameDepth: this.frames.length,
    };
  }

  emitTryCatch(s: IrStmt & { kind: "tryCatch" }): void {
    return emitTryCatch(this, s);
  }

  emitSwitch(s: IrStmt & { kind: "switch" }): void {
    return emitSwitch(this, s);
  }

  mergeBrace(emitBlockFn: () => void): void {
    return mergeBrace(this, emitBlockFn);
  }

  emitBranchInto(target: string, expr: IrExpr): void {
    return emitBranchInto(this, target, expr);
  }

  emitCondition(cond: IrExpr): string {
    return emitCondition(this, cond);
  }

  /** C expression testing JS truthiness of a temp (falsy: 0, -0, NaN, "").
   * `x == x` rejects NaN, `x != 0` rejects both zeros; strings only need
   * their length — no runtime call, no ownership change. */
  truthyC(t: Temp): string {
    switch (t.type.kind) {
      case "bool":
        return t.name;
      case "f64":
        return `${t.name} == ${t.name} && ${t.name} != 0`;
      case "string":
        // A module that can hold the absent string (Node's undefined, text "undefined" with a nonzero length): it is falsy.
        return this.mod.absentStrings === true
          ? `(${t.name}->len != 0 && ${t.name} != (ScrStr *)scr_str_absent_sentinel)`
          : `${t.name}->len != 0`;
      case "jsval":
        // Island truthiness: the engine's ToBoolean (never throws, no
        // ownership change) — jsval operands are legal in `logical`.
        return `(scr_jsval_truthy(${t.name}) != 0)`;
      case "union":
        // The ARM value's ToBoolean, answered by a per-union interned
        // helper (switch on tag: unit arms false, scalar/string arms by
        // value, ref arms true, jsval arms ask the engine).
        return `${this.unionTruthyHelper(t.type.unionId)}(${t.name})`;
      case "array":
      case "map":
      case "set":
      case "regex":
      case "url":
      case "searchParams":
      case "symbol":
      case "stats":
      case "spawnRes":
      case "fileHandle":
      case "child":
      case "netServer":
      case "netSocket":
      case "http2Session":
      case "http2Stream":
      case "dgramSocket":
      case "testCtx":
      case "httpReq":
      case "httpRes":
      case "httpClientReq":
      case "secureCtx":
      case "abortController":
      case "event":
      case "fsWatcher":
      case "sqliteDb":
      case "sqliteStmt":
      case "childStream":
      case "bytes":
      case "func":
      case "object":
      case "classval":
      case "record":
      case "promise":
      case "generator":
      case "asyncGenerator":
        // JS objects are ALWAYS truthy ([] and {} included). These are
        // non-NULL pointers, so the honest constant reads as a pointer
        // test (no unused-value warnings, operand still evaluated).
        return `${t.name} != NULL`;
      case "procStream":
        // A stream value is a JS object (always truthy); the scalar fd
        // representation is 1 or 2, so the honest constant reads as its
        // own non-zero test.
        return `${t.name} != 0`;
      case "dyn":
        // ToBoolean over the dyn kind (scr_dyn_truthy — JS-exact for
        // every kind; borrowed, never throws): `v || dflt` and condition
        // descent on checked-dynamic values.
        return `scr_dyn_truthy(${t.name})`;
      case "undefinedT":
      case "nullT":
      case "caught":
        throw new Error(`emitter bug: truthiness of ${t.type.kind}`);
      case "bigint":
        return `scr_big_truthy(${t.name})`;
      case "keyobj":
      // A Hash or Hmac handle is an object too: truthy whenever it exists.
      case "hash":
      case "hmac":
      case "cipher":
      case "decipher":
      // A signal handle is an object: always truthy when present.
      case "abortSignal":
      // A Response and a Headers view are objects too, and so is a
      // RequestInit (a Request would be one).
      case "response":
      case "headers":
      case "requestInit":
      case "request":
      case "webStream":
      case "webReader":
      // A Date is an object too -- and this case is what keeps
      // `if (new Date(0))` true rather than false.
      case "date":
      // A named stdlib handle (Blob, PromiseConstructor) is an object too.
      case "opaque":
      // A peer connection and a data channel are objects too.
      case "rtcPeerConnection":
      case "rtcDataChannel":
      // A WeakMap is a JS object: always truthy.
      case "weakmap":
        return `${t.name} != NULL`;
      case "void":
        throw new Error("emitter bug: truthiness of void");
      default: {
        const _exhaustive: never = t.type;
        void _exhaustive;
        throw new Error("unreachable");
      }
    }
  }

  /* ── expressions ──────────────────────────────────────────────────── */

  emitExpr(e: IrExpr): Temp {
    const value = emitExpr(this, e);
    unionCheckValue(value.name, value.type);
    return value;
  }

  childExitThunkFor(param: IrType): string {
    return childExitThunkFor(this, param);
  }

  childDataThunkFor(param: IrType): string {
    return childDataThunkFor(this, param);
  }

  closeBindThunkFor(cbUnion: IrType, retServer: boolean): string {
    return closeBindThunkFor(this, cbUnion, retServer);
  }

  closeOverrideWrapFor(cbUnion: IrType, retServer: boolean): string {
    return closeOverrideWrapFor(this, cbUnion, retServer);
  }

  childExitThunkFor2(codeParam: IrType, sigParam: IrType): string {
    return childExitThunkFor2(this, codeParam, sigParam);
  }

  dgramMsgThunkFor(param: IrType): string {
    return dgramMsgThunkFor(this, param);
  }

  dnsLookupThunkFor(cbT: IrType): string {
    return dnsLookupThunkFor(this, cbT);
  }

  fsStatThunkFor(cbT: IrType): string {
    return fsStatThunkFor(this, cbT);
  }

  sniAnswerThunkFor(cbT: IrType): string {
    return sniAnswerThunkFor(this, cbT);
  }

  netLookupAnswerThunkFor(cbT: IrType): string {
    return netLookupAnswerThunkFor(this, cbT);
  }

  emitterInvokeThunkFor(cbT: IrType): string {
    return emitterInvokeThunkFor(this, cbT);
  }

  streamDataThunkFor(cbT: IrType): string {
    return streamDataThunkFor(this, cbT);
  }

  streamCbThunkFor(kind: "r" | "w" | "f" | "d" | "t" | "l" | "e", cbT: IrType): string {
    return streamCbThunkFor(this, kind, cbT);
  }

  connectSockThunkFor(cbT: IrType): string {
    return connectSockThunkFor(this, cbT);
  }

  raceAdapterFor(from: IrType, to: IrType): string {
    return raceAdapterFor(this, from, to);
  }

  resolveThunkFor(inner: IrType): string {
    return resolveThunkFor(this, inner);
  }

  promiseAdoptAdapterFor(sov: IrType, inner: IrType): string {
    return promiseAdoptAdapterFor(this, sov, inner);
  }
}
