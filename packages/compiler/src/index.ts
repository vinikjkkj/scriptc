import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createReadStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { cDefinedNames, layoutMatchStats, layoutStaleWarning, llvmDefinedNames, parseLayoutOrder, reorderLlvmBlocks, type LayoutOrder } from "./backend/layout-order.js";
import { tapPhase, tapped } from "./phase-tap.js";
import { basename, dirname, join, resolve } from "node:path";
import { cacheRootDir, CcCompileError, compileC, compileLibArchive, layoutLinkOrderingAvailable, resolveCc, targetPlatform, type UnitStore } from "./backend/cc.js";
import { emitModule, emitModuleProgram } from "./backend/emission/emitter.js";
import { coroPlans } from "./ir/coro-plans.js";
import { emitFinalKeyReadWidths, emitFinalNarrowBridges, flushKeyReadCensus, flushNarrowBridgeCensus, keyReadCensusOnly } from "./frontend/lowering/keyread-census.js";
import { emitLlvmBlocks, LlvmUnsupportedError, type LlvmEmitStats } from "./backend/llvm/emitter.js";
import { checkerPanicDiag, ffiNativeBuildDiag, unsupportedDiag, libAsyncExportDiag, libAsyncSurfaceDiag, libExportUnresolvedDiag, libGenericExportDiag, libIntBoundaryDiag, libNpmIneligibleDiag, libSidecarDiag, libUnmappableSignatureDiag, iceDiag, suggestProvenanceSources, twinMissingAdvice, isCheckerPanic, LIB_INBOUND_BYTES_TRAP_CODE, LIB_RUNTIME_TRAP_CODES, type ScrDiagnostic } from "./diagnostics/diagnostic.js";
import { checkLibraryIntegerSlots, classSeed, hasIntSlots, numberCarrierKind, type FnIntSlots, type IntSlotConfig } from "./library/int-infer.js";
import { loadLibraryProfile, profileRemediation, profileTeaching, type LibraryProfile } from "./library/profile.js";
import { decorateLibraryRefusals, evaluateLibraryFences } from "./library/fence-eval.js";
import { assembleTrapTeaching } from "./library/trap-teaching.js";
import {
  buildSidecar,
  canonicalModuleGraph,
  canonicalPath,
  compilerReleaseVersion,
  libraryIdentityHashes,
  type SidecarIntegerSlotFacts,
  type SidecarIrRecordPattern,
  type SidecarIrTypePattern,
} from "./library/sidecar.js";
import { validateSidecar } from "./library/sidecar-validate.js";
import { entryFunctionExports, type EntryExportInfo } from "./frontend/lib-exports.js";
import { entryContractFacts, type ContractFacts } from "./frontend/lib-contract.js";
import { moduleBoxesFunctionLikeValues, moduleUsesDestroyDyn, moduleUsesTimersPromisesValue, moduleUsesHttpDestroyDyn, moduleUsesBufferValue, moduleUsesBytesOwn, moduleUsesDynArrayOps, moduleUsesFrozenArrays, moduleLibAsyncSurface, moduleLibNondeterministicSurface, moduleEmbedsNetIsland, moduleEmbedsCompressedNpm, moduleUsesAbortSignal, moduleUsesEvent, moduleUsesAssert, moduleUsesChildStream, moduleUsesCopying, moduleUsesDc, moduleUsesDgram, moduleUsesDynAsync, moduleBoxesAsyncClassMethod, moduleUsesWebCrypto, moduleUsesDynExt, moduleUsesDynInvoke, moduleUsesEmitter, moduleUsesFetch, moduleUsesFetchBody, moduleUsesFetchStatic, moduleUsesFetchDispatch, moduleUsesFileHandle, moduleUsesFsWatch, moduleUsesAbortHttp, moduleUsesHttpBody, moduleUsesDynAiter, moduleUsesHttpPipe, moduleUsesHttp2, moduleUsesHttpServer, moduleUsesInspect, moduleUsesEngineFn, moduleUsesNet, moduleUsesNodeTest, moduleUsesProcessEvents, moduleUsesQs, moduleUsesRegex, moduleUsesCollate, moduleUsesSearchParams, moduleUsesSqlite, moduleUsesSqliteValue, moduleUsesNodeSqlite, moduleUsesStream, moduleUsesUrl, moduleUsesSymbol, moduleUsesInspColors, moduleUsesWrapWatch, moduleUsesFnText, moduleUsesWeakMap, moduleUsesTls, moduleUsesTlsCa, moduleUsesWsGlobal, moduleUsesWsDispatch, moduleUsesWrtc, moduleUsesDate, moduleUsesOpaque, moduleUsesDynGopd, moduleUsesDynGopdAny, moduleUsesDynProto, moduleUsesUrjReason, moduleUsesPromiseStatics, moduleUsesBigInt, moduleUsesDateDyn, moduleUsesDynView, moduleUsesDynClass, moduleBoxesEmitters, moduleUsesDateFmt, moduleUsesDateTz, moduleUsesDateIntl, moduleIcuUse, type IcuUse, moduleUsesAsym, moduleBoxesUrl, moduleUsesMlkem, moduleUsesRsaPubEnc, moduleUsesCipher, moduleUsesZlib, moduleUsesZlibStream, moduleUsesTextMb, type IrLibSection, type IrModule, type IrRecordShape, type IrType, type SrcLoc, moduleBoxesProcStream, procStreamLibWriteFence, moduleUsesAgentLike, moduleUsesEmitterFork } from "./ir/nodes.js";
import { writeModuleFile } from "./ir/serialize.js";
import { validateModule } from "./ir/validate.js";
import { captureByValue } from "./ir/capture-by-value.js";
import { loopCaptureCopy } from "./ir/loop-capture-copy.js";
import { numSlotPass } from "./ir/num-slot.js";
import { strAsciiSpanPass } from "./ir/str-ascii-span.js";
import { copyAsciiLoopPass } from "./ir/copy-ascii-loop.js";
import { skipEqualLoopPass } from "./ir/skip-equal-loop.js";
import { cbitPass } from "./ir/cbit.js";
import { f64RawPass } from "./ir/f64-raw.js";
import { leanRecordParamsPass } from "./ir/lean-record-params.js";
import { sinkLiteralPass } from "./ir/sink-literal.js";
import { callReusePass } from "./ir/call-reuse.js";
import { byteCopyPass } from "./ir/byte-copy.js";
import { turnSumPass } from "./ir/turn-sum.js";
import { deadInitPass } from "./ir/dead-init.js";
import { lazyInitPass } from "./ir/lazy-init.js";
import { narrowSlotPass, reportNarrowScope } from "./ir/narrow-slot.js";
import { dynamicImportedPackages, canonicalBuiltinModule, checkPreflight, isNodeTypesPath, loadProgram, locOf, requiresOf, resolveNpmImport, type LoadResult } from "./frontend/program.js";
import { DesugarMemo } from "./frontend/ts7/program.js";
import { npmStaticIneligibleReason, npmStaticOffenders, npmStaticPackageOfPath } from "./frontend/npm-static.js";
import { provenanceInstalledCounterpart, provenanceSources } from "./frontend/provenance-registry.js";
import { installedLockState } from "./frontend/provenance-lockfile.js";
import { resolveBareModule } from "./frontend/resolve.js";
import { isCompilerAmbientFile, isJsSourceFileName, isRelativeSpecifier } from "./frontend/shared.js";
import { lowerToIr, type LowerOptions, type LowerResult } from "./frontend/lowering/lowerer.js";
import { twinBackMap } from "./frontend/lowering/emitter-twin.js";
import type { CoverageInput, NpmStaticStatus } from "./coverage/report.js";
import { loadFfiProfile, type FfiProfile } from "./ffi/profile.js";
import { createRequire } from "node:module";
import { FrontendInputTracker, trackedReadFile, trackedRealpath } from "./frontend/input-tracker.js";
import {
  compilerImplementationDir,
  compilerImplementationFingerprint,
  publishEarlyBuildCache,
  writeEmitted,
  readEarlyBuildCache,
  cacheVerifyEnabled,
  cacheVerificationDivergences,
  type CacheVerificationSubject,
  scriptcEnvironmentFingerprint,
  type EarlyBuildCacheOptions,
  type EarlyBuildMetadata,
} from "./frontend/early-cache.js";

export const VERSION = "0.0.1";

export { compileC, runtimeSrcDir, type CcOptions, type UnitStore } from "./backend/cc.js";
export { buildRecorder, type Recorder } from "./backend/recorder.js";
export { layoutLinkOrderingAvailable } from "./backend/cc.js";
export { emitModule } from "./backend/emission/emitter.js";
export { definedFunctionNames, layoutOrderFromProfile, layoutProfileTraffic, mergeLayoutOrder } from "./backend/layout-profile.js";
export { parseLayoutOrder } from "./backend/layout-order.js";
export type { ScrDiagnostic } from "./diagnostics/diagnostic.js";
export { renderAll, renderDiagnostic } from "./diagnostics/render.js";
export { renderCoverage, renderCoverageLines, type CoverageInput } from "./coverage/report.js";
export {
  generateSurfaceManifest,
  renderSurfaceManifest,
  MANIFEST_SCHEMA_VERSION,
  type SurfaceManifest,
  type SurfaceManifestEntry,
} from "./coverage/surface-manifest.js";
export { LIB_FN_SIGS, validateModule } from "./ir/validate.js";
export { resolveLibraryFences, type LibraryFenceDecl, type ResolvedLibraryFence } from "./library/fence-eval.js";
export {
  loadLibraryProfile,
  profileTeaching,
  profileRemediation,
  LIB_PARAM_CLASSES,
  LIB_RETURN_CLASSES,
  type LibraryProfile,
  type LibraryExportEntry,
  type LibrarySidecarConfig,
  type LibParamClass,
  type LibReturnClass,
} from "./library/profile.js";
export {
  loadFfiProfile,
  FFI_PARAM_CLASSES,
  FFI_RETURN_CLASSES,
  type FfiFunction,
  type FfiParamClass,
  type FfiProfile,
  type FfiReturnClass,
} from "./ffi/profile.js";
export {
  assembleTrapTeaching,
  TRAP_TEACHING_MARKER,
  TRAP_TEACHING_SEP,
} from "./library/trap-teaching.js";
export {
  abiExportSuffixes,
  buildSidecar,
  canonicalModuleGraph,
  canonicalPath,
  compilerReleaseVersion,
  libraryIdentityHashes,
  SIDECAR_FORMAT,
  type SidecarDoc,
  type SidecarBuildInput,
  type SidecarBuildResult,
  type TypeRef,
  type PayloadDescriptor,
} from "./library/sidecar.js";
export { validateSidecar } from "./library/sidecar-validate.js";
export { BUILD_ID_SEED, SOURCE_HASH_SEED, hex16, lengthPrefixedStream, wyhash64 } from "./library/wyhash.js";
export { ISLAND_SURFACE, type IslandFnEntry } from "./frontend/lowering/surfaces.js";
export { ambientDtsPath, overridesDtsPath } from "./frontend/program.js";
export { ProvenanceRefusalError, resolveProvenanceSources } from "./frontend/provenance.js";
export {
  setProvenanceSources,
  type ProvenancePackageSource,
  type ProvenanceSources,
} from "./frontend/provenance-registry.js";
export * as ir from "./ir/nodes.js";

/** FNV-1a of a string, hex: a cache-key fold (not a signature). */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

export interface CompileOptions {
  /** Output executable path. Default: <outDir>/<stem>. */
  outPath: string;
  /** Where intermediates (program.c, program.ir.json) land. */
  outDir: string;
  emitIr?: boolean;
  sanitize?: boolean;
  /** --layout-profile: build an INSTRUMENTED binary that records which functions run (sanitizer-coverage guards with the runtime's
   * own callbacks, first execution only, epoch re-arm at the first loop idle) and writes the list to $SCR_LAYOUT_PROFILE_OUT at exit.
   * Off by default: nothing about codegen or linking changes. */
  layoutProfile?: boolean;
  /** --layout-order <file>: write the program TU's functions in the order the file lists them (see backend/layout-order.ts), and
   * hand the same order to a linker that supports an ordering file. Off by default. */
  layoutOrder?: string;
  /** --pgo-run: keep the program units' objects, so that the ordered link after the profiling run compiles none of them (see UnitStore). */
  unitStore?: UnitStore;
  /** Embed the dynamic-island engine (--dynamic). Off = the static default:
   * island constructs are diagnostics and nothing about codegen or linking
   * changes. */
  dynamic?: boolean;
  /** Code generator for the program TU. Unset (the release default): the
   * LLVM backend emits LLVM IR text (.ll) that rides the SAME clang
   * command line in the program-TU seat, and a program outside the LLVM
   * tier falls back to the reference C backend transparently — the IR is
   * backend-agnostic, so only the emit retries; CompileResult records the
   * lane (`backend`, plus `llvmRefusal` when the fallback engaged). ONLY a
   * tier refusal (LlvmUnsupportedError) falls back — every real diagnostic
   * and every ICE fails the build on either lane. Explicit `llvm` is the
   * debugging/CI pin and keeps the fail-loudly contract: an out-of-tier
   * program is diagnostic SC3001 naming the first unsupported construct,
   * never a silent lane change. Explicit `c` pins the C backend. */
  backend?: "c" | "llvm";
  /** --npm-static: package names whose shipped, unminified JS compiles
   * STATICALLY as program modules (inference types the bodies; statements
   * the lowering cannot prove become runtime fences). "auto" opts in every
   * directly-imported package passing the eligibility heuristics (own
   * .d.ts, unminified JS, no build-transform markers). A package whose
   * preflight refuses marks itself an offender and falls back to the
   * island (--dynamic) or the requires-dynamic diagnostic (static builds)
   * — never a silent misbuild. Off by default: nothing changes without
   * the flag. */
  npmStatic?: readonly string[] | "auto";
  /** Outbound native FFI manifest. Its signature-only TypeScript bindings
   * lower to direct C ABI calls, and its archive/system-library inputs are
   * appended to the executable link. */
  ffiProfilePath?: string;
}

export type CompileResult =
  /** `cPath` is the generated program TU next to the binary: the .ll under
   * the LLVM backend (the default lane), the .c under the C backend (same
   * seat, same lifecycle — --keep-c in the CLI governs both). `backend` is
   * the code generator that ACTUALLY emitted the TU; `llvmRefusal` is
   * present iff the default lane fell back to C, carrying the tier
   * refusal's machine-readable kind tag ("npmEmbedding", "stmt:...", ...). */
  | {
      ok: true;
      binaryPath: string;
      cPath: string;
      /** The program's REMAINING translation units, when the emitter split
       * it, and the header they share. Absent for every program under the
       * split threshold. `--no-keep-c` deletes these with `cPath`. */
      cPathParts?: string[];
      cPathHeader?: string;
      irPath?: string;
      backend: "c" | "llvm";
      llvmRefusal?: string;
      /** SC6xxx ADVICE the build produced (see ScrDiagnostic.severity):
       * the program compiled, and these say something true about what it
       * compiled to. Present only when non-empty, and never on the
       * failure branch — an advisory cannot fail a build. `sourceTexts`
       * rides along so the caller can render them with code frames, the
       * same way it renders diagnostics on the failure branch. */
      advisories?: ScrDiagnostic[];
      sourceTexts?: Map<string, string>;
      /** --npm-static: each opted-in package's outcome. Present only when
       * the flag was used. A build that OPTS IN and then falls back to the
       * island otherwise reports nothing at all -- the only line naming the
       * package stays the provenance note ("no provenance attestation
       * published; island path used"), which reads as though the island were
       * used even when the package was compiled in. Measured: the opt-in
       * could be confirmed only by scanning the emitted C for the package's
       * symbols. */
      npmStatic?: NpmStaticStatus[];
      /** The source files the frontend read, or, when the early cache answered, the ones recorded for the entry. */
      sources?: string[];
    }
  | { ok: false; diagnostics: ScrDiagnostic[]; sourceTexts: Map<string, string> };

/** The LLVM backend's tier refusal as a diagnostic. SC3xxx = backend
 * coverage (the program is fine — this backend doesn't compile it yet);
 * the parenthesized kind tag is machine-readable for the differential
 * harness's histogram. */
function llvmRefusalDiag(err: LlvmUnsupportedError, entryPath: string): ScrDiagnostic {
  return {
    code: "SC3001",
    message: err.message,
    loc: err.loc ?? { file: entryPath, start: 0, end: 0 },
  };
}

/** Clang may print every warning from the generated/runtime translation
 * units before the actionable linker failure. Keep the source diagnostic
 * precise by starting at the first portable linker marker; if the driver
 * supplied no recognizable marker, retain only its bounded tail. */
function ffiNativeBuildDetail(err: CcCompileError): string {
  const lines = err.stderr.trim().split(/\r?\n/);
  const linkerMarker = lines.findIndex((line) =>
    /(?:Undefined symbols|undefined reference to|unresolved external symbol|duplicate symbol|library not found for|cannot find -l|unable to find library|file format not recognized|linker command failed|fatal error LNK|lld-link: error)/i.test(line)
  );
  const relevant = linkerMarker >= 0 ? lines.slice(linkerMarker) : lines.slice(-40);
  const output = relevant.join("\n").trim();
  return (
    `${err.driver} ${linkerMarker >= 0 ? "could not link the generated program" : "failed while building the generated program"}` +
    (output.length > 0 ? `:\n${output}` : "")
  );
}

export interface AnalyzeResult {
  coverage: CoverageInput;
  sourceTexts: Map<string, string>;
}

/** The platform the BUILD is for — the SCRIPTC_TARGET triple's OS under a
 * cross compile, the host's otherwise. The frontend needs it too (the
 * whole program compiles for ONE platform, so path.sep / os.EOL literals
 * and the path-module binding are compile-time constants); a malformed
 * SCRIPTC_CC/SCRIPTC_TARGET combination reports at compileC exactly as
 * before, so analysis falls back to the host here rather than throwing. */
export function buildTargetPlatform(env: NodeJS.ProcessEnv = process.env): string {
  try {
    return targetPlatform(resolveCc(env));
  } catch {
    return process.platform;
  }
}

export interface AnalyzeOptions {
  /** Analyze as a --dynamic build (island constructs lower instead of
   * producing requires-dynamic diagnostics). */
  dynamic?: boolean;
  /** --npm-static (see CompileOptions.npmStatic): the analysis compiles
   * opted-in packages' JS as program modules and the coverage report
   * carries each package's static/fallback status. */
  npmStatic?: readonly string[] | "auto";
  /** Analyze with the outbound native bindings from this FFI manifest. */
  ffiProfilePath?: string;
}

/* ── the frontend, one pipeline shape ───────────────────────────────────
 * Load → preflight → lowering all ride the ONE tsgo program (program.ts +
 * lowering/ over the ts7 adapter) — the native TypeScript compiler is the
 * only frontend since the phase-4 flip retired the 5.9.3 pipeline
 * (typescript@5.9.3 survives solely as the sanctioned islands: npm.ts's
 * parse scan and lower-comptime's transpileModule). Everything after
 * lowering is IR-world, so analyze() and compile() consume this one
 * Frontend shape. */
export interface Frontend {
  preflight: ScrDiagnostic[];
  /** The entry source file's text (emitModule's header comment input). */
  entryText: () => string;
  /** Library mode's resolution input: the entry file's exported function
   * declarations (call before dispose — it reads the ts7 AST). */
  entryExports: () => Map<string, EntryExportInfo>;
  /** The contract sidecar's projection input: the entry file's exported
   * function signatures and convention consts, plus the whole graph's
   * exported type declarations, in declaration order (call before
   * dispose — it reads the ts7 AST). */
  entryContract: () => ContractFacts;
  sourceTexts: () => Map<string, string>;
  lower: (opts: LowerOptions) => LowerResult;
  /** --npm-static: each requested (or auto-detected) package's outcome —
   * compiled statically, or fallen back with the first refusal reason. */
  npmStatic: NpmStaticStatus[];
  /** Library mode only (empty otherwise): each judged npm package's first
   * import site, the anchor for the SC4020 static-or-refuse teaching. */
  npmImportSites: ReadonlyMap<string, SrcLoc>;
  /** Releases the frontend's resources (the spawned tsgo server). Call
   * exactly once, after the last lower(). */
  dispose: () => void;
}

/** --npm-static=auto (and library mode's mandatory twin): one throwaway
 * load finds every bare npm import the program's own modules make, then
 * the eligibility heuristics (npm-static.ts) pick the packages whose
 * shipped JS is worth attempting. Rejected candidates report their reason
 * so the coverage output says why auto skipped them.
 *
 * "lib" widens the scan to the STATIC-OR-REFUSE posture (a fallback
 * status is a build-stopping SC4020 there, never an island note):
 *   - opted-in packages' OWN files are scanned too — import statements
 *     and top-level requires alike — so runFrontend's fixpoint loop
 *     judges every bare edge the growing graph exposes (the executable
 *     lane leaves a package's deps to the island; the library lane has
 *     no island);
 *   - a bare specifier no TYPES resolution answers but whose runtime JS
 *     resolves (a package with no own .d.ts) is judged instead of
 *     skipped — it fails the bar by name, not as a generic import fence;
 *   - `judged` dedups across fixpoint iterations and `sites` records
 *     each package's first import site, the SC4020 anchor. */
function detectAutoPackages(
  load: LoadResult,
  statuses: NpmStaticStatus[],
  mode: "auto" | "lib" = "auto",
  judged?: Set<string>,
  sites?: Map<string, SrcLoc>,
): string[] {
  // package → the resolved types file AND the file whose import found it:
  // the runtime-JS probe below must resolve from the SAME importing file,
  // or a package visible only to a nested package.json realm (a pnpm
  // monorepo's packages/*/node_modules, unreachable from the entry's own
  // walk-up) answers "no runtime JS" for perfectly ordinary installs.
  const seen = new Map<string, { typesFile: string; fromFile: string }>();
  for (const sf of [...load.moduleOrder, load.entry]) {
    if (mode === "auto" && sf.fileName.includes("/node_modules/") && !isCompilerAmbientFile(sf.fileName)) continue;
    const edges: { spec: string; loc: SrcLoc }[] = [];
    for (const stmt of sf.statements) {
      if (ts7IsImportWithStringSpec(stmt)) {
        edges.push({ spec: (stmt as { moduleSpecifier: { text: string } }).moduleSpecifier.text, loc: locOf(stmt) });
      } else if (mode === "lib") {
        // CJS packages spell their dep edges as top-level requires; the
        // import-statement scan alone would miss every one of them.
        for (const req of requiresOf(stmt)) edges.push({ spec: req.spec, loc: locOf(req.node) });
      }
    }
    for (const { spec, loc } of edges) {
      if (isRelativeSpecifier(spec) || spec.startsWith("node:") || spec.startsWith("#")) continue;
      // Bare builtin names ("fs", "path") are the builtin machinery's
      // business (and the SC4005 async_free gate's, in library mode) —
      // never npm candidates. Auto keeps its original path (the
      // @types/node answer skips them below), byte-for-byte.
      if (mode === "lib" && canonicalBuiltinModule(spec) !== null) continue;
      const npm = resolveNpmImport(sf.fileName, spec);
      if (npm !== null && isNodeTypesPath(npm.typesFile)) continue;
      if (npm === null) {
        if (mode !== "lib") continue;
        const js = resolveBareModule(sf.fileName, spec, "js-only");
        if (js === null || judged!.has(js.packageName)) continue;
        judged!.add(js.packageName);
        sites!.set(js.packageName, loc);
        statuses.push({ package: js.packageName, status: "fallback", detail: "it ships no own .d.ts declaration surface" });
        continue;
      }
      if (judged?.has(npm.packageName)) continue;
      if (!seen.has(npm.packageName)) {
        seen.set(npm.packageName, { typesFile: npm.typesFile, fromFile: sf.fileName });
        sites?.set(npm.packageName, loc);
      }
    }
  }
  const chosen: string[] = [];
  for (const [pkg, { typesFile, fromFile }] of seen) {
    judged?.add(pkg);
    const jsEntry = resolveBareModule(fromFile, pkg, "js-only");
    const reason = npmStaticIneligibleReason(
      pkg,
      typesFile,
      jsEntry !== null && isJsSourceFileName(jsEntry.typesFile) ? jsEntry.typesFile : null,
    );
    if (reason === null) chosen.push(pkg);
    else statuses.push({ package: pkg, status: "fallback", detail: mode === "lib" ? reason : `auto: ${reason}` });
  }
  return chosen;
}

/** Duck-typed import-declaration test (the ts7 AST types stay inside the
 * frontend; this file only needs the specifier text). */
function ts7IsImportWithStringSpec(stmt: unknown): stmt is { moduleSpecifier: { text: string } } {
  const s = stmt as { kind?: unknown; moduleSpecifier?: { text?: unknown } };
  return typeof s.moduleSpecifier?.text === "string";
}

/** The opted-in packages a consumer-anchored tsc message NAMES: module
 * specifiers in `Module '"spec"'` phrasings, and resolved file paths in
 * `import("…")` type spellings — the two ways the checker points at an
 * import surface from the importer's side. */
function packagesNamedByDiag(message: string, optedIn: ReadonlySet<string>): Set<string> {
  const hits = new Set<string>();
  for (const m of message.matchAll(/Module '"([^"]+)"'/g)) {
    const spec = m[1]!;
    const parts = spec.split("/");
    const prefix = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
    if (optedIn.has(prefix)) hits.add(prefix);
  }
  for (const m of message.matchAll(/import\("([^"]+)"\)/g)) {
    const pkg = npmStaticPackageOfPath(m[1]!);
    if (pkg !== null && optedIn.has(pkg)) hits.add(pkg);
  }
  return hits;
}

/** The one frontend, three npm postures: `undefined`/explicit package
 * lists and `"auto"` are the executable lane's (--npm-static; fallback =
 * island). `"lib"` is library mode's mandatory auto twin — the same
 * eligibility bar and the same opt-in machinery, but every fallback
 * status the shared loops record becomes compileLibrary's SC4020
 * static-or-refuse teaching, and the detection closes over the opted-in
 * packages' own bare edges (no island exists to serve a dep from). */
export function runFrontend(entryPath: string, npmStatic?: readonly string[] | "auto" | "lib", dynamicPackages = true): Frontend {
  // ONE COMPILE'S desugar memo (ts7/program.ts DesugarMemo): every load of this frontend shares it, the next compile starts empty.
  const desugarMemo = new DesugarMemo();
  const statuses: NpmStaticStatus[] = [];
  const npmSites = new Map<string, SrcLoc>();
  const judged = new Set<string>();
  let requested: string[] = [];
  if (npmStatic === "auto" || npmStatic === "lib") {
    const scout = loadProgram(entryPath, { desugarMemo });
    try {
      checkPreflight(scout);
      requested =
        npmStatic === "lib"
          ? detectAutoPackages(scout, statuses, "lib", judged, npmSites)
          : detectAutoPackages(scout, statuses);
    } finally {
      scout.dispose();
    }
  } else if (npmStatic !== undefined) {
    requested = [...new Set(npmStatic)];
  }

  // The all-or-nothing fallback loop: a preflight diagnostic ANCHORED in
  // an opted-in package's files (an unsupported require form, a builtin
  // fence) — or an offender the resolution itself reported — drops that
  // package from the set and the whole frontend reloads without it, so
  // its import takes the ordinary island path. Static compilation of a
  // package must never turn a working --dynamic build into a build
  // failure.
  //
  // CONSUMER-anchored attribution (the second source): an opted-in
  // package whose inferred export surface breaks the typecheck reports at
  // its IMPORT SITES — errors in program files no path-shaped attribution
  // reaches, but whose MESSAGES name the package ("Module '"pkg"' has no
  // exported member", "typeof import("…/pkg/dist/index")"). Bundle-shaped
  // dists carry surfaces inference can only partly reach (type-only
  // re-exports have no JS value to chase), and the ratified behavior is
  // graceful PER-PACKAGE degradation: the named package drops to the
  // island with a note, never a failed gate. Explicit opt-ins degrade
  // exactly like auto's — "the user asked for these packages" buys the
  // attempt, not a broken build.
  let load = loadProgram(entryPath, { desugarMemo, npmStatic: requested });
  let preflight = checkPreflight(load);
  // Library mode's fixpoint: the opted-in packages' files joined the
  // program just now, and THEIR bare edges (import statements and
  // top-level requires) name packages the scout could not see. Judge each
  // by the same bar — eligible ones join the set and the frontend
  // reloads; ineligible ones record the fallback status compileLibrary
  // refuses on. Bounded by the dependency count (every iteration settles
  // at least one new package for good).
  if (npmStatic === "lib") {
    for (;;) {
      const grown = detectAutoPackages(load, statuses, "lib", judged, npmSites);
      if (grown.length === 0) break;
      requested = [...requested, ...grown];
      load.dispose();
      load = loadProgram(entryPath, { desugarMemo, npmStatic: requested });
      preflight = checkPreflight(load);
    }
  }
  // A static build has no engine to load a package with: an installed package that an `import()` names by a constant joins the compiled set, and a
  // refusal in it stays a build error (it is never dropped to fallback). Its own files are scanned in the next round.
  const dynamicSites = new Map<string, SrcLoc>();
  // The installed packages a constant import() reaches. One the program did not opt in answers to the project's lockfile.
  const dynamicReached = new Map<string, SrcLoc>();
  const explicit = new Set(requested);
  if (dynamicPackages && npmStatic !== "lib") {
    for (;;) {
      const found = dynamicImportedPackages(load);
      for (const [p, site] of found) dynamicReached.set(p, site);
      const grown = [...found].filter(([p]) => !requested.includes(p));
      if (grown.length === 0) break;
      for (const [p, site] of grown) dynamicSites.set(p, site);
      requested = [...requested, ...grown.map(([p]) => p)];
      load.dispose();
      load = loadProgram(entryPath, { desugarMemo, npmStatic: requested });
      preflight = checkPreflight(load);
    }
  }
  const effective = new Set(requested);
  while (effective.size > 0) {
    const reasons = new Map<string, string>(npmStaticOffenders());
    for (const d of preflight) {
      const pkg = npmStaticPackageOfPath(d.loc.file);
      if (pkg !== null && !reasons.has(pkg)) reasons.set(pkg, `${d.code}: ${d.message}`);
    }
    if (![...reasons.keys()].some((p) => effective.has(p))) {
      const named = new Map<string, number>();
      for (const d of preflight) {
        if (d.code !== "SC0001") continue;
        for (const pkg of packagesNamedByDiag(d.message, effective)) {
          named.set(pkg, (named.get(pkg) ?? 0) + 1);
          // The count in the note says HOW MANY sites the inferred surface
          // could not type; it never said WHICH names, and the names are
          // what decides whether a package is one declaration away or a
          // rewrite away. Off by default, printed to stderr, same shape as
          // SCRIPTC_ABSENTGLOBAL_WHY.
          if (process.env["SCRIPTC_NPMSTATIC_WHY"] !== undefined) {
            console.error(`[npmstatic] ${pkg} breaks ${d.loc.file}:${d.loc.start} ${d.message}`);
          }
        }
      }
      for (const [pkg, count] of named) {
        reasons.set(
          pkg,
          `its inferred export surface breaks ${count} import site${count === 1 ? "" : "s"} in program files${npmStatic === "lib" ? "" : " — the package serves from the island instead"} (bundler-emitted surfaces type only as far as inference reaches)`,
        );
      }
    }
    const dropping = [...reasons.keys()].filter((p) => effective.has(p) && !dynamicSites.has(p));
    if (dropping.length === 0) break;
    for (const p of dropping) {
      effective.delete(p);
      statuses.push({ package: p, status: "fallback", detail: reasons.get(p)! });
    }
    load.dispose();
    load = loadProgram(entryPath, { desugarMemo, npmStatic: effective });
    preflight = checkPreflight(load);
  }
  // The last resort, ALL modes: an opt-in can change the PROGRAM's OWN
  // typecheck through errors that name no package at all (the inferred
  // surface replaces the shipped .d.ts — the commander name()/description()
  // chaining shape, or a .d.ts type-GUARD an inferred JS function cannot
  // reproduce, so every catch-clause narrowing site reports "'err' is of
  // type 'unknown'"). Those SC0001s anchor in USER files no offender or
  // message attribution reaches, so each remaining package is probed
  // ALONE-dropped (n is the opt-in count — a handful of extra analysis
  // loads); culprits whose removal clears the errors fall back with a
  // note, and if no subset typechecks, everything drops. Explicit opt-ins
  // degrade the same way — the ratified stance for bundle-shaped dists is
  // graceful per-package degradation, never a failed gate the user cannot
  // act on (the note carries the why).
  if (effective.size > 0 && preflight.some((d) => d.code === "SC0001")) {
    const dropWithNote = (p: string): void => {
      effective.delete(p);
      statuses.push({
        package: p,
        status: "fallback",
        detail:
          npmStatic === "auto"
            ? "auto: the program does not typecheck against its inferred surface"
            : npmStatic === "lib"
              ? "the program does not typecheck against its inferred surface (type-only declarations and .d.ts type guards have no JS value inference can chase)"
              : "the program does not typecheck against its inferred surface (type-only declarations and .d.ts type guards have no JS value inference can chase) — the package serves from the island instead",
      });
    };
    // Attribute per package by probing each SOLO (culprits are almost
    // always independent — each package's inferred surface breaks its own
    // import sites), then reload with the survivors; interaction effects
    // that still fail drop everything left.
    for (const p of [...effective]) {
      if (dynamicSites.has(p)) continue;
      const probe = loadProgram(entryPath, { desugarMemo, npmStatic: [p] });
      const probeDiags = checkPreflight(probe);
      probe.dispose();
      if (probeDiags.some((d) => d.code === "SC0001")) dropWithNote(p);
    }
    load.dispose();
    load = loadProgram(entryPath, { desugarMemo, npmStatic: effective });
    preflight = checkPreflight(load);
    if (preflight.some((d) => d.code === "SC0001") && effective.size > 0) {
      for (const p of [...effective]) if (!dynamicSites.has(p)) dropWithNote(p);
      load.dispose();
      load = loadProgram(entryPath, { desugarMemo, npmStatic: effective });
      preflight = checkPreflight(load);
    }
  }
  for (const [pkg, reason] of npmStaticOffenders()) {
    const site = dynamicSites.get(pkg);
    if (site === undefined || preflight.some((d) => npmStaticPackageOfPath(d.loc.file) === pkg)) continue;
    preflight = [...preflight, { code: "SC1010", message: `import() of the installed package '${pkg}' cannot be compiled: ${reason}`, loc: site, milestone: "M4" }];
  }
  for (const [pkg, site] of dynamicReached) {
    // An opted-in package compiles the same installed source for a static import of it, which checks no lockfile.
    if (explicit.has(pkg)) continue;
    const lock = installedLockState(provenanceInstalledCounterpart(site.file) ?? site.file, pkg);
    if (lock.state === "mismatch") {
      preflight = [...preflight, {
        code: "SC1010",
        message:
          `import() of the package '${pkg}' compiles its installed source, and ${lock.lockfile} does not lock that version: ` +
          (lock.locked.length === 0 ? `it locks no version of '${pkg}'` : `it locks ${pkg}@${lock.locked.join(", ")}`) +
          `, ${pkg}@${lock.installed} is installed`,
        loc: site,
        milestone: "M4",
      }];
    } else if (lock.state === "no-lockfile") {
      // As a static import of the same package without --npm-static: it does not compile into the binary.
      preflight = [...preflight, {
        code: "SC2013",
        message:
          `import() of the package '${pkg}' compiles its installed source, and there is no lockfile to check ${pkg}@${lock.installed} against; ` +
          `add one, or opt the package in as a static import of it needs (--npm-static ${pkg})`,
        loc: site,
        milestone: "M4",
      }];
    }
  }
  for (const p of requested) {
    if (effective.has(p)) statuses.push({ package: p, status: "static" });
  }

  const finalLoad = load;
  // The pins the first load decided ride to the reloads of this same compile (loadProgram: THE PIN HAND-OVER).
  const decidedPins = finalLoad.decidedPins;
  let pinnedLoad: (LoadResult & { dispose: () => void }) | null = null;
  // What the frontend answers about the FIRST load (entry text, exports, source texts). A reload (pin, twin) frees that load before
  // the next program loads, so the answers are taken first and memoised: the peak holds one program, not up to three.
  const firstAnswers: { entryText?: string; entryExports?: ReturnType<typeof entryFunctionExports>; sourceTexts?: Map<string, string> } = {};
  const answerEntryText = (): string => (firstAnswers.entryText ??= finalLoad.entry.text);
  const answerEntryExports = (): ReturnType<typeof entryFunctionExports> => (firstAnswers.entryExports ??= entryFunctionExports(finalLoad.entry));
  const answerSourceTexts = (): Map<string, string> =>
    (firstAnswers.sourceTexts ??= new Map<string, string>(
      [finalLoad.entry, ...finalLoad.moduleOrder, ...finalLoad.program.getSourceFiles().filter((sf) => !sf.isDeclarationFile)].map(
        (sf) => [sf.fileName, sf.text],
      ),
    ));
  let finalFreed = false;
  const freeFinalLoad = (): void => {
    if (finalFreed) return;
    answerEntryText();
    answerEntryExports();
    answerSourceTexts();
    finalFreed = true;
    finalLoad.dispose();
  };
  /** SCRIPTC_TWIN_WHY: the served text around the diagnostics of a refused twin load (the text the checker refused, not the author's source). */
  const twinWhy = (l: LoadResult, ds: readonly { code: string; message: string; loc: SrcLoc }[]): string =>
    ds.slice(0, 3).map((d) => {
      const f = d.loc.file.split("\\").join("/");
      const t = l.program.getSourceFiles().find((x) => x.fileName.split("\\").join("/") === f)?.text ?? "";
      return `${d.code} @${f.split("/").slice(-2).join("/")}:${d.loc.start} [${JSON.stringify(t.slice(Math.max(0, d.loc.start - 160), d.loc.start))} <<HERE>> ${JSON.stringify(t.slice(d.loc.start, d.loc.start + 80))}]`;
    }).join(" | ");
  // THE FOLDED TWIN: SCRIPTC_TWIN_FOLD=off keeps today's sequential pin reload then twin reload; "verify" runs the sequential path but
  // first builds the folded program and compares its twinned files byte for byte with the sequential reload's (prints [twinfold]).
  const foldMode = process.env["SCRIPTC_TWIN_FOLD"] ?? "on";
  const foldWhy = (msg: string): void => {
    if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) process.stderr.write(`[twinfold] ${msg}\n`);
  };
  let foldVerifyTexts: Map<string, string> | null = null;
  const normFile = (f: string): string => f.split("\\").join("/");
  const tryFold = (first: LowerResult, opts: LowerOptions): LowerResult | null => {
    const pins = first.pinReload!;
    const applied = first.twinFold!;
    foldWhy(`attempt: ${[...pins.values()].reduce((n, l) => n + l.length, 0)} pin(s), ${[...applied.values()].reduce((n, l) => n + l.filter((e) => e.text.startsWith("/*@sctwin")).length, 0)} twin marker(s)`);
    pinnedLoad?.dispose();
    pinnedLoad = null;
    freeFinalLoad();
    let load: (LoadResult & { dispose: () => void }) | null = null;
    try {
      load = loadProgram(entryPath, { desugarMemo, npmStatic: effective, textEdits: pins, twinEdits: applied, ...(decidedPins !== undefined ? { decidedPins } : {}) });
      const pre = checkPreflight(load);
      if (pre.length > 0) {
        foldWhy(`fallback: preflight of the folded program is not clean (${pre.length}: ${twinWhy(load, pre)})`);
        return null;
      }
      const again = lowerToIr(load.program, load.entry, load.moduleOrder, {
        ...opts,
        startupCrash: load.startupCrash ?? null,
        noPinReload: true,
        noTwinReload: true,
        twinFoldApplied: applied,
      });
      const bad = again.module === null ? [] : validateModule(again.module);
      if (again.module === null || again.diagnostics.length > 0 || bad.length > 0) {
        foldWhy(`fallback: the folded program does not lower clean (${again.diagnostics.length} diagnostic(s): ${twinWhy(load, again.diagnostics)}${bad[0] !== undefined ? ` invalid: ${bad[0].message}` : ""})`);
        return null;
      }
      if (again.foldCheck?.ok !== true) {
        foldWhy(`fallback: check failed: ${again.foldCheck?.why ?? "no check ran"}`);
        return null;
      }
      foldWhy(`folded: ${again.foldCheck.why}`);
      if (first.twinFoldSkipped !== undefined) again.twinSkipped = first.twinFoldSkipped;
      if (foldMode === "verify") {
        const texts = new Map<string, string>();
        for (const sf of load.program.getSourceFiles()) if (applied.has(sf.fileName) || applied.has(normFile(sf.fileName))) texts.set(normFile(sf.fileName), sf.text);
        foldVerifyTexts = texts;
        return null;
      }
      const edits = applied;
      for (const d of again.advisories) {
        const es = edits.get(d.loc.file) ?? edits.get(normFile(d.loc.file));
        if (es !== undefined) {
          const m = twinBackMap(es);
          d.loc = { ...d.loc, start: m(d.loc.start), end: m(d.loc.end) };
        }
      }
      return again;
    } catch (e) {
      foldWhy(`fallback: ${(e as Error).message}`);
      return null;
    } finally {
      load?.dispose();
    }
  };
  const lowerPinned = (opts: LowerOptions): { result: LowerResult; pins?: NonNullable<LowerResult["pinReload"]>; folded?: true } => {
      const first = lowerToIr(finalLoad.program, finalLoad.entry, finalLoad.moduleOrder, { ...opts, startupCrash: finalLoad.startupCrash ?? null });
      if (first.pinReload === undefined) return { result: first };
      if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) process.stderr.write("[pin] reload\n");
      if (first.twinFold !== undefined && foldMode !== "off") {
        const folded = tryFold(first, opts);
        if (folded !== null) return { result: folded, pins: first.pinReload, folded: true };
      }
      // Class fields untyped code writes another type (DynPins): load the
      // program again with those initializers cast to `any`, and lower THAT
      // (its first pass is final: noPinReload). The first load stays the
      // one preflight, the contract and the identity hashes read.
      pinnedLoad?.dispose();
      freeFinalLoad();
      pinnedLoad = loadProgram(entryPath, { desugarMemo, npmStatic: effective, textEdits: first.pinReload, ...(decidedPins !== undefined ? { decidedPins } : {}) });
      checkPreflight(pinnedLoad);
      const second = lowerToIr(pinnedLoad.program, pinnedLoad.entry, pinnedLoad.moduleOrder, {
        ...opts,
        startupCrash: pinnedLoad.startupCrash ?? null,
        noPinReload: true,
      });
      // The second lowering's locations are offsets into the EDITED text; a
      // diagnostic renders its source line off the file as the author wrote
      // it, so they map back (the edits only insert).
      const edits = first.pinReload;
      const back = (l: SrcLoc): SrcLoc => {
        const es = edits.get(l.file) ?? edits.get(l.file.split("\\").join("/"));
        if (es === undefined) return l;
        const map = (p: number): number => {
          let shift = 0;
          for (const e of [...es].sort((a, b) => a.start - b.start)) {
            const pre = e.ts ? 1 : "/** @type {any} */ (".length;
            const post = e.ts ? " as any)".length : 1;
            const S = e.start + shift; // where the pre text begins, edited
            if (p < S) break;
            if (p < S + pre) return e.start;
            const innerEnd = S + pre + (e.end - e.start);
            if (p < innerEnd) return p - shift - pre;
            if (p < innerEnd + post) return e.end;
            shift += pre + post;
          }
          return p - shift;
        };
        return { ...l, start: map(l.start), end: map(l.end) };
      };
      for (const d of [...second.diagnostics, ...second.advisories]) d.loc = back(d.loc);
      if (second.twinSkipped !== undefined) for (const x of second.twinSkipped) x.loc = back(x.loc);
      return { result: second, pins: first.pinReload };
  };

  return {
    preflight,
    entryText: answerEntryText,
    entryExports: answerEntryExports,
    // The contract scans the PROGRAM's source files, not the runtime
    // module order: a type-only module (nothing but exported types) has no
    // runtime edge and never joins moduleOrder, yet its declarations are
    // contract surface. Declaration files (default libs, @types) stay out,
    // and so do statically-compiled npm packages' files: their .d.ts is
    // dropped by construction (inference types the bodies), so no npm
    // declaration can name a wire-contract type — the contract vocabulary
    // is authored program surface only, and a workspace-linked package's
    // shipped .ts must not smuggle same-name declarations into the type
    // table.
    entryContract: () =>
      entryContractFacts(
        finalLoad.entry,
        finalLoad.program.getSourceFiles().filter((sf) => !sf.isDeclarationFile && npmStaticPackageOfPath(sf.fileName) === null),
      ),
    // Runtime evaluation order first, then any type-only program modules
    // (no runtime edge, so absent from moduleOrder — but they are contract
    // surface now, and the library identity hashes cover the WHOLE module
    // graph; the Map dedups by fileName). Statically-compiled npm modules
    // are in moduleOrder like any program module, so their bytes join the
    // library identity hashes (source_hash/build_id) — compiled code is
    // identity, whatever directory it came from.
    sourceTexts: answerSourceTexts,
    lower: (opts) => {
      const done = lowerPinned(opts);
      // The listeners the generator skipped keep the typed body behind the checked boundary: say so (SC6005), on whichever result is kept.
      const skippedAdvice: ScrDiagnostic[] = (done.result.twinSkipped ?? []).map((x) => twinMissingAdvice(x.why, x.loc));
      if (process.env["SCRIPTC_TWIN_WHY"] !== undefined && skippedAdvice.length > 0) {
        const byWhy = new Map<string, number>();
        for (const a of skippedAdvice) byWhy.set(a.message, (byWhy.get(a.message) ?? 0) + 1);
        for (const [m, n] of byWhy) process.stderr.write(`[twin] skipped ${n} listener(s): ${m}\n`);
      }
      if (done.folded === true) {
        done.result.advisories.push(...skippedAdvice);
        return done.result;
      }
      if (done.result.twinReload === undefined) {
        if (foldVerifyTexts !== null) process.stderr.write("[twinfold] verify DIFFER: the sequential path made no twin reload\n");
        done.result.advisories.push(...skippedAdvice);
        return done.result;
      }
      // THE TWIN RELOAD (emitter-twin.ts): the lowering is complete, and a dynamic emit can reach typed
      // listeners it registers. Load the program again with the erased twins inserted and lower THAT. A
      // load or lowering that does not come out clean keeps the complete first result: the twin is an
      // improvement of what a dynamic emit hands a typed listener. A twin load that does not come out clean is an INTERNAL ERROR: the
      // pin-only result it would fall back to hands a typed listener a value outside its declared type through the checked boundary
      // (a TypeError where Node carries on), so keeping it silently ships a program that may be wrong. The generator must build every
      // twin it decides on, and a reload it cannot is a compiler defect to report, not a program to compile.
      const keep = done.result;
      const refuseTwin = (what: string, loc: SrcLoc): LowerResult => ({
        ...keep,
        module: null,
        diagnostics: [
          ...keep.diagnostics,
          iceDiag(`the erased twins of ${[...keep.twinReload!.values()].reduce((n, l) => n + l.filter((e) => e.text.startsWith("/*@sctwin")).length, 0)} typed emitter listener(s) could not be built (${what}), and the typed listeners would be left on the checked boundary`, loc),
        ],
      });
      const edits = keep.twinReload!;
      if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) process.stderr.write(`[twin] reload: ${[...edits.values()].reduce((n, l) => n + l.filter((e) => e.text.startsWith("/*@sctwin")).length, 0)} listener(s)\n`);
      let twinLoad: (LoadResult & { dispose: () => void }) | null = null;
      try {
        // the first and the pinned programs are not read again: free them before the third loads
        pinnedLoad?.dispose();
        pinnedLoad = null;
        freeFinalLoad();
        twinLoad = loadProgram(entryPath, { desugarMemo, npmStatic: effective, ...(done.pins !== undefined ? { textEdits: done.pins } : {}), twinEdits: edits, ...(decidedPins !== undefined ? { decidedPins } : {}) });
        const twinPre = checkPreflight(twinLoad);
        if (twinPre.length > 0) {
          if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) process.stderr.write(`[twin] reload refused by preflight: ${twinWhy(twinLoad, twinPre)}\n`);
          return refuseTwin(`the twin program fails preflight: ${twinPre[0]!.code} ${twinPre[0]!.message.slice(0, 120)}`, twinBack(twinPre[0]!.loc));
        }
        if (foldVerifyTexts !== null) {
          const diff: string[] = [];
          const seq = new Map<string, string>();
          for (const sf of twinLoad.program.getSourceFiles()) if (edits.has(sf.fileName) || edits.has(normFile(sf.fileName))) seq.set(normFile(sf.fileName), sf.text);
          for (const [f, t] of seq) if (foldVerifyTexts.get(f) !== t) diff.push(f);
          for (const f of foldVerifyTexts.keys()) if (!seq.has(f)) diff.push(f);
          process.stderr.write(`[twinfold] verify ${diff.length === 0 ? "EQUAL" : "DIFFER"}: ${seq.size} twinned file(s) compared byte for byte${diff.length > 0 ? `; differ: ${diff.join(", ")}` : ""}\n`);
        }
        const again = lowerToIr(twinLoad.program, twinLoad.entry, twinLoad.moduleOrder, {
          ...opts,
          startupCrash: twinLoad.startupCrash ?? null,
          noPinReload: true,
          noTwinReload: true,
        });
        const bad = again.module === null ? [] : validateModule(again.module);
        if (again.module === null || again.diagnostics.length > 0 || bad.length > 0) {
          if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) {
            for (const d of again.diagnostics.slice(0, 5)) process.stderr.write(`[twin] reload refused: ${d.code} ${d.message}\n`);
            process.stderr.write(`[twin] refused at: ${twinWhy(twinLoad, again.diagnostics)}\n`);
            for (const v of bad.slice(0, 5)) process.stderr.write(`[twin] reload invalid: ${v.message}\n`);
          }
          const d0 = again.diagnostics[0];
          if (d0 !== undefined && bad.length === 0) {
            // The copy's body needs a dynamic operation the compiler does not lower yet (a refusal the program's own `any` code would get too): the
            // listeners stay on the checked boundary and the build says so, naming the first refusal. A form that compiles today does not stop compiling.
            keep.advisories.push(...skippedAdvice);
            for (const d of again.diagnostics.slice(0, 3)) keep.advisories.push(twinMissingAdvice(`its erased copy does not lower: ${d.code} ${d.message.slice(0, 140)}`, twinBack(d.loc)));
            return keep;
          }
          return refuseTwin(d0 !== undefined ? `the twin program does not lower: ${d0.code} ${d0.message.slice(0, 120)}` : bad[0] !== undefined ? `the twin IR is invalid: ${bad[0].message.slice(0, 120)}` : "the twin program lowers to no module", d0 !== undefined ? twinBack(d0.loc) : { file: entryPath, start: 0, end: 0 });
        }
        for (const d of again.advisories) d.loc = twinBack(d.loc);
        again.advisories.push(...skippedAdvice);
        return again;
      } catch (e) {
        if (process.env["SCRIPTC_TWIN_WHY"] !== undefined) process.stderr.write(`[twin] reload failed: ${(e as Error).message}\n`);
        return refuseTwin(`the twin reload threw: ${(e as Error).message.slice(0, 160)}`, { file: entryPath, start: 0, end: 0 });
      } finally {
        twinLoad?.dispose();
      }
      function twinBack(l: SrcLoc): SrcLoc {
        const es = edits.get(l.file) ?? edits.get(l.file.split("\\").join("/"));
        if (es === undefined) return l;
        const m = twinBackMap(es);
        return { ...l, start: m(l.start), end: m(l.end) };
      }
    },
    npmStatic: statuses,
    npmImportSites: npmSites,
    dispose: () => {
      pinnedLoad?.dispose();
      pinnedLoad = null;
      if (!finalFreed) {
        finalFreed = true;
        finalLoad.dispose();
      }
    },
  };
}

/** Analysis without codegen: how much of the program compiles statically.
 * Unlike compile(), lowering diagnostics are data here, not failure. */
export function analyze(entryPath: string, opts: AnalyzeOptions = {}): AnalyzeResult {
  let ffi: FfiProfile | null = null;
  if (opts.ffiProfilePath !== undefined) {
    const loaded = loadFfiProfile(opts.ffiProfilePath);
    if (!loaded.ok) {
      return {
        coverage: {
          file: entryPath,
          dynamic: opts.dynamic ?? false,
          stats: { statementsTotal: 0, statementsFailed: 0, statementsIsland: 0, functionsSkipped: 0 },
          diagnostics: loaded.diagnostics,
          preflightFailed: true,
        },
        sourceTexts: new Map(),
      };
    }
    ffi = loaded.profile;
  }
  const fe = runFrontend(entryPath, opts.npmStatic, opts.dynamic !== true);
  try {
    const emptyStats = { statementsTotal: 0, statementsFailed: 0, statementsIsland: 0, functionsSkipped: 0 };

    const preflight = fe.preflight;
    // Import-FORM fences don't stop the analysis: the module graph is still
    // computable (a fenced import contributes no edges), the imported
    // bindings poison at their use sites, and the fences join the blockers
    // list beside statement-level ones — the report shows a statement
    // percentage instead of stopping at the import lines. Everything else —
    // tsc errors, config incompatibilities, circular imports — still stops
    // at preflight (no trustworthy program to lower). Builds are unchanged:
    // compile() fails on every preflight diagnostic exactly as before.
    const IMPORT_FENCES = new Set(["SC1010", "SC1012", "SC1013", "SC1014", "SC1015"]);
    if (preflight.some((d) => !IMPORT_FENCES.has(d.code))) {
      return {
        coverage: {
          file: entryPath,
          dynamic: opts.dynamic ?? false,
          stats: emptyStats,
          diagnostics: preflight,
          ...(fe.npmStatic.length > 0 ? { npmStatic: fe.npmStatic } : {}),
          preflightFailed: true,
        },
        sourceTexts: fe.sourceTexts(),
      };
    }
    // Coverage is whole-program by design: builds stop at what the entry
    // reaches, but the analysis additionally lowers the unreached remainder
    // (throwaway) so the report covers everything the source declares — with
    // the unreached share in its own group.
    const lowered = fe.lower({
      dynamic: opts.dynamic ?? false,
      coverage: true,
      targetPlatform: buildTargetPlatform(),
      ...(ffi !== null ? { ffiImports: ffi.functions } : {}),
    });
    const provenance = provenanceSources();
    // THE VERDICT IS A BUILD CLAIM, so it runs the check a build runs.
    // Until this line the analysis stopped at lowering and compile()
    // alone ran validateModule, which meant a program whose lowering
    // succeeded and whose IR the validator rejects was reported "fully
    // static" while `scriptc build` on the same file printed SC9001. The
    // gap is structural, not one shape: NONE of validate.ts's 487 err()
    // sites could reach a coverage report. `module` is non-null exactly
    // when `diagnostics` is empty — i.e. exactly in the case that renders
    // a green verdict — so this costs one IR walk on the programs whose
    // verdict it can change, and nothing at all on the ones it cannot.
    const ice =
      lowered.module !== null
        ? validateModule(lowered.module).map((v) => iceDiag(v.message, v.loc))
        : [];
    return {
      coverage: {
        file: entryPath,
        dynamic: opts.dynamic ?? false,
        stats: lowered.stats,
        // The import fences report as blockers alongside the statement-level
        // ones (use sites of the fenced bindings emit matching diagnostics,
        // which the report groups with these).
        diagnostics: [...preflight, ...lowered.diagnostics],
        ...(lowered.advisories.length > 0 ? { advisories: lowered.advisories } : {}),
        ...(lowered.unreached ? { unreached: lowered.unreached } : {}),
        ...(lowered.npmBuiltins ? { npmBuiltins: lowered.npmBuiltins } : {}),
        ...(lowered.npmLazyTraps ? { npmLazyTraps: lowered.npmLazyTraps } : {}),
        ...(fe.npmStatic.length > 0 ? { npmStatic: fe.npmStatic } : {}),
        // --provenance-sources: the per-package attribution inputs (the
        // report aggregates statsByFile under each package's source dir).
        ...(provenance !== null ? { provenance } : {}),
        ...(lowered.statsByFile ? { statsByFile: lowered.statsByFile } : {}),
        ...(lowered.provenanceElided ? { provenanceElided: lowered.provenanceElided } : {}),
        ...(ice.length > 0 ? { ice } : {}),
        preflightFailed: false,
      },
      sourceTexts: fe.sourceTexts(),
    };
  } finally {
    fe.dispose();
  }
}

/** The whole pipeline: load → preflight → lower → validate → emit C → clang. */
/** Every native link/feature gate the program TU implies, derived from the
 * lowered IR. ONE place, on purpose: the early build cache stores this
 * record verbatim in its stamp, because a cache hit has skipped lowering and
 * has no IrModule left to ask. A flag added here is cached automatically; a
 * flag added straight into the compileC call would be invisible to the stamp
 * and a hit would link the wrong runtime units.
 *
 * Boolean-valued only. `linkInputs`/`systemLibraries` come from the FFI
 * profile, which the cache key already covers by path and bytes. */
export type ProgramNativeFeatures = Record<string, boolean>;

/** `coroLowered` is how many coroutines the EMITTER lowered for this build --
 * zero on the C lane, which does not need it, and the LLVM emitter's own count
 * otherwise. It is a parameter rather than something recomputed here because
 * the only honest source for it is the emitter: see the scr_coro.c switch
 * below. */
function icuFeatureFlags(use: IcuUse): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!use.nf && !use.date) return out;
  out["icuNf"] = use.nf;
  out["icuDate"] = use.date;
  out["icuCurr"] = use.curr;
  out["icuUnit"] = use.unit;
  out["icuZone"] = use.zone;
  const all = use.langs === null || use.langs.includes("");
  out["icuAll"] = all;
  if (!all) for (const l of use.langs!) out[`icuLang.${l}`] = true;
  return out;
}

/** The members of scr_dyn_invoke.c that emitted walkers and thunks call directly. */
/** The literal-key class-instance read (scr_dyn_oim.c): its own unit, linked only by a program whose emitted code names it. */
const DYN_LIT_REF = /\bscr_dyn_objinst_member_get_lit\b/;
/** The process-stream box (scr_proc_dyn.c): a to-dyn converter or a thunk for a type that mentions a process stream names it even where no value is ever boxed,
 * so the link gate reads the emitted text as well as the IR (a function the linker drops from a plain link stays in a profile link). */
const PROC_STREAM_REF = /\bscr_proc_stream_box\b/;
const DYN_DISPATCH_REF = /\bscr_dyn_(?:objinst_member_get(?:_lit)?|objinst_miss|intrinsic_method_get|proxy_get)\b/;

function programNativeFeatures(
  mod: IrModule,
  backend: "c" | "llvm",
  coroLowered: number,
): ProgramNativeFeatures {
  return {
    // The link switch for scr_regex.c + libregexp: detected on the IR, so
    // regex-free programs keep the historical (pinned) command line.
    regex: moduleUsesRegex(mod),
    // The CLDR root collation unit (localeCompare); it rides the regex switch's normalizer.
    collate: moduleUsesCollate(mod),
    // Array copying methods and the typed-array bridges live in one
    // optional TU, linked only when one of their IR intrinsics survives.
    copying: moduleUsesCopying(mod),
    // The link switch for scr_fetch.c (the native bridge over scr_net +
    // scr_tls + scr_http's client parser + zlib — cc.ts implies those
    // units into the link): embedded npm code that references fetch gets
    // the bridge; everything else keeps its exact link line.
    fetch: moduleUsesFetch(mod),
    // The island's node:http/https client bridge: embedded graphs that
    // import those builtins pull scr_net_island.c + the socket units.
    netIsland: moduleEmbedsNetIsland(mod),
    // The link switch for scr_zlib.c + libz: zlib.* libCalls on the IR,
    // node:zlib in the embedded graph, or COMPRESSED embedded module text
    // (emit-island.ts stores big npm sources as raw DEFLATE; the emitted
    // main installs scr_zlib_inflate_exact on the same predicate).
    bigint: moduleUsesBigInt(mod),
    asym: moduleUsesAsym(mod),
    mlkem: moduleUsesMlkem(mod),
    rsaPubEnc: moduleUsesRsaPubEnc(mod),
    cipher: moduleUsesCipher(mod),
    zlib: moduleUsesZlib(mod) || moduleEmbedsCompressedNpm(mod),
    // The link switch for scr_zlib_stream.c, the createUnzip bridge.
    // Narrower than `zlib` above on purpose: it is the only gate that
    // also pulls scr_stream.c, so a gunzipSync program keeps its exact
    // link line.
    zlibStream: moduleUsesZlibStream(mod),
    // The link switch for scr_text_mb.c: a constant multi-byte codec label (gbk, big5, ...) on the IR.
    textMb: moduleUsesTextMb(mod),
    streamDyn: moduleUsesDestroyDyn(mod),
    httpDyn: moduleUsesHttpDestroyDyn(mod),
    // The link switch for scr_assert.c: assert.* libCalls on the IR (the
    // regex switch also pulls it — scr_regex.c calls the assert helpers).
    assert: moduleUsesAssert(mod),
    // The link switch for scr_inspect.c: insp.* libCalls on the IR.
    inspect: moduleUsesInspect(mod) || moduleUsesHttpDestroyDyn(mod) || moduleBoxesEmitters(mod),
    // The SCR_ENGINE switch: a non-foldable Function site runs on the engine.
    engine: moduleUsesEngineFn(mod),
    // The engine marshals a class instance only in a program that hands one to engine code.
    islInst: moduleUsesEngineFn(mod) && moduleBoxesFunctionLikeValues(mod),
    // The link switch for scr_dyn_invoke.c: dynInvoke nodes or
    // dyn.defineProp(s) libCalls on the IR.
    // scr_buffer_val.c (a buffer value, or a direct Buffer.from over an untyped operand) calls the
    // dispatch unit (scr_dyn_objinst_member_get), so it implies this gate.
    dynInvoke: moduleUsesDynInvoke(mod) || moduleUsesBufferValue(mod) || moduleUsesAgentLike(mod),
    dynClass: moduleUsesDynClass(mod),
    // The link switch for scr_dyn_ext.c: its libCalls on the IR.
    // scr_buffer_val.c calls scr_dyn_is_buffer, scr_buffer_concat_dyn and the other ext helpers.
    dynExt: moduleUsesDynExt(mod) || moduleUsesBufferValue(mod),
    // The link switch for scr_array_dyn.c: a dyn-element array operation on the IR.
    dynArr: moduleUsesDynArrayOps(mod),
    // The link switch for scr_array_frozen.c: a frozen array or a guarded write of one on the IR.
    frozenArr: moduleUsesFrozenArrays(mod),
    // The link switch for scr_buffer_val.c: a buffer module value (Buffer, its members, Blob, File).
    bufferVal: moduleUsesBufferValue(mod),
    bytesOwn: moduleUsesBytesOwn(mod),
    // The link switch for scr_dc.c: dc.* libCalls on the IR (the
    // diagnostics_channel registry and pub/sub).
    dc: moduleUsesDc(mod),
    // The link switch for scr_async_dyn.c: the checked-dynamic async
    // surfaces (cc.ts also pulls it under the dynInvoke/dc gates).
    // scr_buffer_val.c's Blob methods return promises (scr_dyn_new_promise).
    // A class a dyn box can hold with an async method boxes that method's Promise (scr_dyn_new_promise_adapting) in its member wrappers.
    // The link switch for scr_dyn_aiter.c: `for await` over a checked-dynamic value. Its stream steps answer boxed promises.
    dynAiter: moduleUsesDynAiter(mod),
    dynAsync: moduleUsesDynAsync(mod) || moduleUsesBufferValue(mod) || moduleBoxesAsyncClassMethod(mod) || moduleUsesDynAiter(mod),
    // The link switch for scr_webcrypto.c: the dyn.webCrypto libCall (the
    // WebCrypto object and its SubtleCrypto surface). Its promises and the
    // SHA-3 warning come from scr_async_dyn.c, which cc.ts links alongside.
    webCrypto: moduleUsesWebCrypto(mod),
    // The link switch for scr_events.c: process signal/exit listeners and
    // the stdin event surface on the IR.
    events: moduleUsesProcessEvents(mod),
    // The link switch for scr_events_emitter.c: the node:events
    // EventEmitter surface on the IR (emitter.* libCalls or the
    // %EventEmitter class def).
    emitter: moduleUsesEmitter(mod),
    // The link switch for scr_symbol.c: sym.* libCalls or a symbol-kind
    // type anywhere on the IR.
    symbol: moduleUsesSymbol(mod),
    wrapWatch: moduleUsesWrapWatch(mod),
    // The link switch for scr_callreuse.c: a loop was rewritten to reuse a call result (ir/call-reuse.ts).
    callReuse: mod.callReuse !== undefined,
    byteCopy: mod.byteCopy !== undefined || mod.turnSum === true,
    eeShared: moduleUsesEmitterFork(mod),
    inspColors: moduleUsesInspColors(mod),
    fntext: moduleUsesFnText(mod),
    weak: moduleUsesWeakMap(mod),
    // The link switch for scr_url.c: url.* libCalls or a url-kind type
    // on the IR. The unit used to be unconditional and cost every
    // binary in the project four win32 pages it could not reach.
    // The link switch for scr_coro.c, and it is ASYMMETRIC between the lanes
    // on purpose.
    //
    // THE C LANE keys on `coroPlans`, which is the same call the C emitter
    // makes and is empty only under the opt-out SCRIPTC_STACKLESS=0. That is
    // exactly
    // right there, because the C emitter lowers EVERY function the plan
    // admits: plan membership and lowering are the same set.
    //
    // THE LLVM LANE CANNOT. Its emitter lowers a strict subset of the plan
    // (backend/llvm/coro.ts's admission predicate), so a function can be in
    // the plan and refused -- and `coroPlans` is backend-INDEPENDENT, so it
    // cannot tell. Keying this on the plan would link scr_coro.c into a .ll
    // that calls nothing in it: 4,608 dead bytes and a cache-key flip for no
    // change in behaviour, which is precisely the "link line disagrees with
    // the emitted TU" failure cc.ts names at coreRuntimeSources. Keying it on
    // a backend NAME would re-open the same hole the day a third lane
    // appears. So it keys on a COUNT THE EMITTER PRODUCED, threaded back
    // through LlvmEmitStats above -- the link line and the emitted TU cannot
    // disagree because one is derived from the other.
    //
    // NOTE IT LANDS WITH THE EMITTER WORK AND HAS NO SAFE STANDALONE
    // POSITION: lifting it before the lowering exists is the dead-bytes
    // failure, lifting it after is unresolved externals for every scr_coro_*
    // the .ll now calls. Both are loud; neither is a lowering bug, and both
    // look like one.
    //
    // IT SIMPLIFIES ITSELF AWAY. When the LLVM lane lowers everything the
    // plan admits, the two expressions converge and the count can go.
    coro:
      backend === "c"
        ? coroPlans(mod.functions, mod).size > 0
        : coroLowered > 0,
    url: moduleUsesUrl(mod),
    // The link switch for scr_url_params.c: sp.* libCalls, the
    // url.searchParams getter, or a searchParams-kind type on the IR.
    searchParams: moduleUsesSearchParams(mod),
    // The link switch for scr_qs.c: the qs.* libCalls that live there
    // (parse/stringify/unescape; escape rides the always-linked encoder).
    qs: moduleUsesQs(mod),
    // The link switch for scr_stream.c: the node:stream class surface on
    // the IR (stream libCalls or the %Readable-family class defs).
    stream: moduleUsesStream(mod) || moduleUsesHttpDestroyDyn(mod),
    // The link switch for scr_net.c: net.* (or http.* — http rides on
    // net) libCalls on the IR.
    net: moduleUsesNet(mod),
    // Pulls scr_dyn_handle.c in for the child-stdio dyn ops: a
    // childStream-typed slot anywhere on the IR.
    childStream: moduleUsesChildStream(mod),
    // The link switch for scr_http.c: http.* libCalls on the IR.
    http: moduleUsesHttpServer(mod),
    http2: moduleUsesHttp2(mod),
    // The link switch for scr_dgram.c: dgram.* or dns.* libCalls on the IR.
    dgram: moduleUsesDgram(mod),
    // The link switch for scr_watch.c: fs.watch/watcher.* libCalls on the IR.
    watch: moduleUsesFsWatch(mod),
    fileHandle: moduleUsesFileHandle(mod),
    // The link switch for scr_http_pipe.c: the http.clientPipeFrom
    // libCall on the IR (a Readable piped into a ClientRequest).
    httpPipe: moduleUsesHttpPipe(mod),
    // The link switch for scr_http_body.c: the http.reqBodyStream
    // libCall on the IR (an IncomingMessage in a Readable slot). It
    // implies the two units it bridges, which cc.ts ORs in rather than
    // trusting moduleUsesStream to have answered true beside it.
    httpBody: moduleUsesHttpBody(mod),
    // The link switch for scr_abort_http.c: the http.clientSignal libCall
    // on the IR (an AbortSignal wired into a client request). It implies
    // the two units it bridges, which cc.ts ORs in rather than trusting
    // the two detectors to have answered true independently.
    abortHttp: moduleUsesAbortHttp(mod),
    // The link switch for scr_http_agentlike.c: the http.agentLike libCall.
    agentLike: moduleUsesAgentLike(mod),
    // The link switch for scr_test.c: test.* libCalls on the IR.
    nodeTest: moduleUsesNodeTest(mod),
    // The link switch for scr_tls.c + the vendored mbedTLS archive:
    // tls.* or https.* libCalls on the IR.
    tls: moduleUsesTls(mod),
    // The link switch for scr_tls_ca.c (the CA-store introspection unit
    // — plain PEM bookkeeping, no mbedTLS): tlsca.* libCalls on the IR.
    // cc.ts also compiles it under the tls gate (scr_tls.c consults the
    // unit's default-set override for its trust anchors).
    tlsCa: moduleUsesTlsCa(mod),
    // The link switch for the WebSocket client family (scr_websocket.c
    // + scr_ws_client.c + scr_ws_global.c): a wsCtor node on the IR,
    // i.e. the program took globalThis.WebSocket as a value. Implies
    // net AND tls in cc.ts -- the codec dials over scr_net, and wss://
    // is most of what a WebSocket is for.
    wsGlobal: moduleUsesWsGlobal(mod),
    // The link switch for scr_ws_dispatch.c: a wsCtor whose init bag
    // carries a dispatcher this compiler DELEGATES to. Apart from the
    // wsGlobal gate on purpose -- the delegation drags the whole
    // checked-dynamic object surface, and a WebSocket program with no
    // dispatcher must not pay for it.
    wsDispatch: moduleUsesWsDispatch(mod),
    // The link switch for scr_fetch_dispatch.c, apart from fetchStatic
    // for the same reason wsDispatch is apart from wsGlobal.
    fetchDispatch: moduleUsesFetchDispatch(mod),
    fetchBody: moduleUsesFetchBody(mod),
    // The link switch for scr_abort.c: an abortSignal-typed slot
    // anywhere on the IR. The unit was unconditional until the value
    // surface made its size matter -- see cc.ts's CcOptions comment.
    abortSignal: moduleUsesAbortSignal(mod),
    event: moduleUsesEvent(mod),
    tpValue: moduleUsesTimersPromisesValue(mod),
    // The link switch for scr_fetch_static.c and the whole
    // net/http/tls/url/zlib stack under it: a static-fetch value
    // anywhere on the IR. A program that never writes `fetch` links
    // none of it, mbedTLS included.
    fetchStatic: moduleUsesFetchStatic(mod),
    // The gate that keeps 269,649 lines of vendored SQLite out of every
    // binary that does not use it (see CcOptions.sqlite).
    sqlite: moduleUsesSqlite(mod),
    // ...and the narrower gate for the package's VALUE surface, which
    // only a program reaching it through an untyped namespace mints.
    sqliteValue: moduleUsesSqliteValue(mod),
    // node:sqlite (scr_node_sqlite.c over the same vendored engine).
    nodeSqlite: moduleUsesNodeSqlite(mod),
    // The link gate for the WebRTC handles: a declared shape emits
    // release calls even though nothing constructs one.
    wrtc: moduleUsesWrtc(mod),
    // The same gate for the Date handle: a declared shape emits release
    // calls even though nothing constructs one.
    date: moduleUsesDate(mod),
    dateFmt: moduleUsesDateFmt(mod),
    dateTz: moduleUsesDateTz(mod),
    dateIntl: moduleUsesDateIntl(mod),
    // The ICU locale data the program carries (cc.ts rebuilds the slice from these flags): the number formatter,
    // which packages it reads, and one flag per literal language; icuAll when a locale is computed or defaulted.
    ...icuFeatureFlags(moduleIcuUse(mod)),
    dateDyn: moduleUsesDateDyn(mod),
    procDyn: moduleBoxesProcStream(mod),
    urlDyn: moduleBoxesUrl(mod),
    dynView: moduleUsesDynView(mod),
    opaque: moduleUsesOpaque(mod),
    dynProto: moduleUsesDynProto(mod),
    urjReason: moduleUsesUrjReason(mod),
    dynGopd: moduleUsesDynGopd(mod),
    dynGopdAny: moduleUsesDynGopdAny(mod),
    promiseStatics: moduleUsesPromiseStatics(mod),
  };
}

/** Outputs a previous build of the same program may have left in outDir
 * whose shape this build does not reproduce: the other backend's TU, a header
 * a now-unsplit program does not need, and every part slot past the last one
 * written. Run on BOTH paths — a cache hit restores a TU and must leave the
 * directory in exactly the state a real build would. */
async function sweepStaleOutputs(
  outDir: string,
  stem: string,
  backend: "c" | "llvm",
  partCount: number,
  hasHeader: boolean,
): Promise<void> {
  for (let i = partCount + 1; i <= 32; i++) {
    await rm(join(outDir, `${stem}.part${i}.c`), { force: true });
  }
  if (!hasHeader) await rm(join(outDir, `${stem}.scrh`), { force: true });
  await rm(join(outDir, `${stem}${backend === "llvm" ? ".c" : ".ll"}`), { force: true });
}

/** Only the sources an advisory actually points at. sourceTexts holds the
 * WHOLE input — 13 MB on the zapo-rest lane — and the renderer needs the
 * handful of files the advisories name. */
function advisorySourceSubset(
  advisories: readonly ScrDiagnostic[],
  sourceTexts: Map<string, string>,
): Record<string, string> {
  const subset: Record<string, string> = {};
  for (const advisory of advisories) {
    const text = sourceTexts.get(advisory.loc.file);
    if (text !== undefined) subset[advisory.loc.file] = text;
  }
  return subset;
}

/** Report the frontend's input snapshot: the probe census under
 * SCRIPTC_CACHE_DEBUG, the full JSON under SCRIPTC_INPUT_SNAPSHOT.
 *
 * Called the moment the frontend is done and BEFORE the census-only exit, so
 * the probe count is obtainable from the frontend-only lane
 * (SCRIPTC_KEYREAD_CENSUS_ONLY=1) without paying for codegen, clang and the
 * link. That split matters operationally: a COUNT is deterministic and
 * tolerates a loaded machine, while a CLOCK needs an empty one — and on a
 * shared box a measurement that only works empty is a measurement that may
 * never happen.
 *
 * Never a build failure: this is an instrument. */
async function reportFrontendInputs(inputs: FrontendInputTracker | null): Promise<void> {
  if (inputs === null) return;
  const snapshot = inputs.snapshot();
  if (process.env["SCRIPTC_CACHE_DEBUG"] === "1") {
    const byOp = new Map<string, number>();
    for (const probe of snapshot.probes) byOp.set(probe.op, (byOp.get(probe.op) ?? 0) + 1);
    process.stderr.write(
      `scriptc: frontend input probes ${snapshot.probes.length} stable=${snapshot.stable} ` +
        [...byOp].sort().map(([op, n]) => `${op}=${n}`).join(" ") +
        "\n",
    );
  }
  const path = process.env["SCRIPTC_INPUT_SNAPSHOT"];
  if (path !== undefined && path !== "") {
    await writeFile(path, `${JSON.stringify(snapshot, null, 2)}\n`).catch(() => undefined);
  }
}

/** Realpath the handful of paths that SELECT a dependency tree, so the input
 * snapshot records what each one actually resolved to.
 *
 * Resolution only calls realpath where it needs a canonical module key — npm
 * package directories, tsgo's lib files — so an entry reached through a
 * junction or a workspace symlink produces no realpath probe of its own.
 * Verified, not assumed: a build through a directory junction recorded eleven
 * probes under the linked path and not one realpath among them.
 *
 * Content still invalidates the cache either way; what these probes add is the
 * AUDIT. Both failures this project has written down were silent at exit 0 —
 * a workspace symlink compiling an attested package's published source instead
 * of the working tree, and an entry path selecting the other version of its
 * dependency graph — and in both the problem was never the fix, it was that
 * there was no signal. A snapshot that names the resolved target is the
 * signal. The cost is a few realpath calls per build, not one per file. */
function recordResolutionAnchors(entryPath: string): void {
  trackedRealpath(entryPath);
  trackedRealpath(dirname(resolve(entryPath)));
  // The typechecker's own version. tsgo is SPAWNED, not read, so nothing else
  // puts it in the snapshot: measured, the only typescript-package paths
  // recorded by a build are the 76 lib.*.d.ts files it reads. Those do change
  // across most releases, which covers the usual case by accident — but a
  // release that changes only the Go binary would leave every probe matching
  // while the lowering it produced changed. Reading the manifest costs one
  // file and removes the accident.
  try {
    trackedReadFile(createRequire(import.meta.url).resolve("typescript/package.json"));
  } catch {
    // A layout that does not expose the manifest is not a build failure; the
    // lib files still carry most of the signal.
  }
  const provenance = provenanceSources();
  if (provenance === null) return;
  for (const pkg of provenance.packages) {
    trackedRealpath(pkg.dir);
    if (pkg.installedDir !== undefined) trackedRealpath(pkg.installedDir);
  }
}

/** One stderr line, once per process, when an order file names mostly functions this program no longer has (see layoutStaleWarning). */
let layoutStaleWarned = false;
/** Whether a build of this process applied an order file that is mostly stale: what the CLI re-records a project's order on. */
export function layoutOrderWentStale(): boolean {
  return layoutStaleWarned;
}
async function warnIfLayoutOrderStale(
  orderPath: string,
  order: ReturnType<typeof parseLayoutOrder>,
  backend: "c" | "llvm",
  programPath: string,
  programUnits: readonly string[],
  outDir: string,
): Promise<void> {
  if (layoutStaleWarned) return;
  const defined = new Set<string>();
  try {
    if (backend === "llvm") {
      for (const line of await fileLines(programPath)) for (const n of llvmDefinedNames(line)) defined.add(n);
    } else {
      for (const file of [programPath, ...programUnits.map((u) => (u.includes("/") || u.includes("\\") ? u : join(outDir, u)))]) {
        for (const n of cDefinedNames(await fileLines(file))) defined.add(n);
      }
    }
  } catch {
    return; // a warning must never fail a build
  }
  const warning = layoutStaleWarning(orderPath, layoutMatchStats(order, defined));
  if (warning !== null) {
    layoutStaleWarned = true;
    process.stderr.write(`${warning}\n`);
  }
}

/** Everything that is an input to this build and is NOT a file. See
 * frontend/early-cache.ts for why the SCRIPTC_* env rule is a blanket. */
async function earlyCacheOptionsFor(
  entryPath: string,
  opts: CompileOptions,
  emitOrdered: boolean,
): Promise<EarlyBuildCacheOptions> {
  const compileOptions = JSON.stringify({
    emitIr: opts.emitIr ?? false,
    sanitize: opts.sanitize ?? false,
    // layoutProfile is NOT here: it only adds a compile-only coverage flag and the profiler unit at the native stage (no emitter, IR or
    // lowering code reads it), and compileC's own key carries it, so a profiled build reuses the lowering of its unprofiled twin.
    // the order file's BYTES, not its name: editing the file must miss the cache
    // Only when the emitters order the TU: where the linker applies the order (layoutLinkOrderingAvailable) the TU is the same for every
    // order file, so the entry is shared and an order edit costs the native compile and link only.
    layoutOrder: opts.layoutOrder === undefined || !emitOrdered ? null : fnv1a(readFileSync(opts.layoutOrder, "utf8")),
    dynamic: opts.dynamic ?? false,
    backend: opts.backend ?? null,
    npmStatic:
      opts.npmStatic === undefined
        ? null
        : opts.npmStatic === "auto"
          ? "auto"
          : [...opts.npmStatic].sort(),
    ffiProfilePath: opts.ffiProfilePath === undefined ? null : resolve(opts.ffiProfilePath),
  });
  return {
    entryPath,
    outDir: opts.outDir,
    outPath: opts.outPath,
    compileOptions,
    // The resolved provenance source set is compiler STATE, not a file the
    // tracker can see: it decides which tree every attested package compiles
    // from. It is plain JSON and fully determined before compile() is called,
    // so it goes in the key verbatim. Upstream instead DISABLES their early
    // cache whenever provenance is active — which would leave our headline
    // lane exactly as slow as it is today.
    provenance: JSON.stringify(provenanceSources()),
    target: `${process.env["SCRIPTC_TARGET"] ?? "native"}:${buildTargetPlatform()}:${process.arch}`,
    cc: process.env["SCRIPTC_CC"] ?? "",
    nodeVersion: process.version,
    implementation: await compilerImplementationFingerprint(),
    environment: scriptcEnvironmentFingerprint(),
    cwd: process.cwd(),
  };
}

export async function compile(entryPath: string, opts: CompileOptions): Promise<CompileResult> {
  // The census lanes stop after the frontend and report a failed compile with
  // no artifact. They must neither read nor write an entry.
  const root = keyReadCensusOnly() ? null : cacheRootDir();
  // SCRIPTC_INPUT_SNAPSHOT turns the tracker on WITHOUT caching anything: the
  // snapshot is a machine-readable record of every file this build read, every
  // candidate it probed and missed, and every path it resolved through a
  // symlink. That record is the signal whose absence has cost this project
  // real time twice — a workspace-symlinked dependency compiling the published
  // source instead of the working tree, and an entry path selecting the other
  // version of its dependency graph, both at exit 0 with no diagnostic. It is
  // deliberately independent of SCRIPTC_CACHE_DIR: auditing a build must not
  // require opting into a cache.
  const snapshotPath = process.env["SCRIPTC_INPUT_SNAPSHOT"];
  if (root === null && snapshotPath === undefined) {
    return compileTracked(entryPath, opts, null, null);
  }
  const tracker = new FrontendInputTracker();
  return tracker.run(() => compileTracked(entryPath, opts, root, tracker));
}

async function compileTracked(
  entryPath: string,
  opts: CompileOptions,
  cacheRoot: string | null,
  inputs: FrontendInputTracker | null,
): Promise<CompileResult> {
  let ffi: FfiProfile | null = null;
  if (opts.ffiProfilePath !== undefined) {
    const loaded = loadFfiProfile(opts.ffiProfilePath);
    if (!loaded.ok) {
      return { ok: false, diagnostics: loaded.diagnostics, sourceTexts: new Map() };
    }
    ffi = loaded.profile;
  }

  // The early cache is consulted HERE: before runFrontend, before tsgo, before
  // lowering. That placement is the whole point — cc.ts's key needs the
  // emitted TU's bytes, so it cannot exist until the work it would save has
  // already been done.
  if (inputs !== null) recordResolutionAnchors(entryPath);
  // Who applies --layout-order: the linker when it can (the TU stays in natural order and shares one cache entry across order files), the
  // emitters otherwise (zig cc, binutils < 2.43 without lld).
  const emitOrdered = opts.layoutOrder !== undefined && !(await layoutLinkOrderingAvailable());
  const earlyOptions = cacheRoot === null ? null : await earlyCacheOptionsFor(entryPath, opts, emitOrdered);
  if (process.env["SCRIPTC_CACHE_DEBUG"] === "1") {
    process.stderr.write(
      `scriptc: compiler implementation ${compilerImplementationDir()}` +
        (earlyOptions === null ? " (early cache off)" : ` impl=${earlyOptions.implementation.slice(0, 12)}`) +
        "\n",
    );
  }
  // Non-null only in verify mode, and only after a hit: it carries the bytes
  // the cache handed back, to be compared against what this build emits.
  let pendingVerification: CacheVerificationSubject | null = null;
  if (cacheRoot !== null && earlyOptions !== null) {
    const hit = await readEarlyBuildCache(cacheRoot, earlyOptions);
    if (hit !== null && cacheVerifyEnabled()) {
      // Verify mode: keep the cached bytes, then fall through and build for
      // real. The comparison happens at the publish site below. Reading the
      // bytes HERE is not optional -- a hit installs the cached artifacts
      // into outDir, and the build about to run overwrites them in place.
      pendingVerification = await verificationSubjectFromPaths(hit.meta, {
        "program.tu": hit.cPath,
        "program.header": hit.cPathHeader,
        "program.ir.json": hit.irPath,
      }, hit.cPathParts);
      process.stderr.write("scriptc: early cache hit -- VERIFY MODE, building anyway to compare\n");
    } else if (hit !== null) {
      const stem = basename(entryPath).replace(/\.(ts|js|mjs|cjs)$/, "");
      await sweepStaleOutputs(
        opts.outDir,
        stem,
        hit.meta.backend,
        hit.cPathParts.length,
        hit.cPathHeader !== undefined,
      );
      // Loud on purpose. This repo has already recorded a false finding from a
      // cached artifact's mtime, and a silent hit is indistinguishable from a
      // build that did the work.
      process.stderr.write("scriptc: early cache hit (frontend and codegen skipped)\n");
      if (opts.layoutOrder !== undefined) {
        await warnIfLayoutOrderStale(
          opts.layoutOrder,
          parseLayoutOrder(readFileSync(opts.layoutOrder, "utf8")),
          hit.meta.backend,
          hit.cPath,
          hit.cPathParts,
          opts.outDir,
        );
      }
      const linked = await linkProgram(
        entryPath,
        opts,
        ffi,
        {
          cPath: hit.cPath,
          programUnits: hit.cPathParts,
          programHeader: hit.cPathHeader,
          irPath: hit.irPath,
          backend: hit.meta.backend,
          llvmRefusal: hit.meta.llvmRefusal ?? undefined,
          features: hit.meta.features,
          advisories: hit.meta.advisories,
          advisorySourceTexts: hit.meta.advisorySourceTexts,
          npmStatic: hit.meta.npmStatic,
        },
        // A hit has no frontend, so the only source text it can render is what
        // the advisories named. An FFI LINK failure rendered on this path
        // therefore loses its code frame; the message itself is unchanged.
        new Map(Object.entries(hit.meta.advisorySourceTexts)),
      );
      // a hit ran no frontend: the sources are the ones recorded when the entry was built
      return linked.ok ? { ...linked, sources: hit.sources } : linked;
    }
  }

  const fe = tapped("fe.load", () => runFrontend(entryPath, opts.npmStatic, opts.dynamic !== true));
  let lowered: LowerResult;
  let entryText: string;
  let sourceTexts: Map<string, string>;
  let npmStaticStatuses: NpmStaticStatus[] = [];
  // The frontend (and its tsgo server) is released as soon as lowering
  // ends — clang and the link never hold it open.
  try {
    const fail = (diagnostics: ScrDiagnostic[]): CompileResult => ({
      ok: false,
      diagnostics: suggestProvenanceSources(diagnostics, provenanceSources() !== null),
      sourceTexts: fe.sourceTexts(),
    });

    if (fe.preflight.length > 0) return fail(fe.preflight);

    try {
      lowered = tapped("fe.lower", () =>
        fe.lower({
          dynamic: opts.dynamic ?? false,
                targetPlatform: buildTargetPlatform(),
          ...(ffi !== null ? { ffiImports: ffi.functions } : {}),
        }),
      );
    } catch (e) {
      // The last-resort panic fence: an upstream tsgo panic that crossed a
      // checker call no statement/collection fence wrapped still becomes a
      // clean failed compile (anchored at the entry), never a crashed CLI.
      if (!isCheckerPanic(e)) throw e;
      return fail([
        checkerPanicDiag(e.message.split("\n", 1)[0]!, { file: entryPath, start: 0, end: 0 }),
      ]);
    }
    if (lowered.module === null) return fail(lowered.diagnostics);

    lazyInitPass(lowered.module!);
    loopCaptureCopy(lowered.module!); // before captureByValue, which may unbox the copy it declares
    captureByValue(lowered.module!);
    deadInitPass(lowered.module!);
    reportNarrowScope(lowered.module!);
    copyAsciiLoopPass(lowered.module!);
    skipEqualLoopPass(lowered.module!);
    narrowSlotPass(lowered.module!);
    numSlotPass(lowered.module!);
    cbitPass(lowered.module!);
    strAsciiSpanPass(lowered.module!);
    tapped("fe.f64raw", () => f64RawPass(lowered.module!));
    tapped("fe.leanparams", () => leanRecordParamsPass(lowered.module!));
    tapped("fe.sinklit", () => sinkLiteralPass(lowered.module!));
    // ir/call-reuse.ts: a loop that makes the same call every few turns takes the earlier result (SCRIPTC_CALLREUSE=0 turns it off)
    const reuse = tapped("fe.callreuse", () => callReusePass(lowered.module!));
    if (process.env["SCRIPTC_CALLREUSE"] === "report") for (const l of reuse) process.stderr.write(`${l}\n`);
    // ir/byte-copy.ts: a writer call copies the bytes an earlier one wrote, on where the call reuse is (SCRIPTC_BYTECOPY=0 turns it off)
    const copies = tapped("fe.bytecopy", () => byteCopyPass(lowered.module!));
    if (process.env["SCRIPTC_BYTECOPY"] === "report" || process.env["SCRIPTC_TURNCOPY"] === "report" || process.env["SCRIPTC_BYTECOPY_STATS"] !== undefined) for (const l of copies) process.stderr.write(`${l}\n`);
    // ir/turn-sum.ts: a loop that only adds replays the addition of an earlier turn over the same object (SCRIPTC_TURNSUM=1; off by default)
    const sums = tapped("fe.turnsum", () => turnSumPass(lowered.module!));
    if (process.env["SCRIPTC_TURNSUM"] === "report" || process.env["SCRIPTC_BYTECOPY_STATS"] !== undefined) for (const l of sums) process.stderr.write(`${l}\n`);
    const validation = tapped("fe.validate", () => validateModule(lowered.module!));
    if (validation.length > 0) {
      return fail(validation.map((v) => iceDiag(v.message, v.loc)));
    }
    entryText = fe.entryText();
    sourceTexts = fe.sourceTexts();
    // Captured BEFORE dispose: the frontend owns these and the return is
    // built long after the tsgo server is released.
    npmStaticStatuses = fe.npmStatic;
  } finally {
    fe.dispose();
  }

  await reportFrontendInputs(inputs);

  // SCRIPTC_KEYREAD_CENSUS_ONLY: the keyed-read destination census wants
  // the FRONTEND only. Stopping here — after lowering and validation,
  // before any codegen, cc invocation or output file — is what keeps the
  // instrument from ever racing a build: it writes its rows and reports a
  // failed compile with no artifact, so nothing downstream can mistake a
  // census run for a build.
  if (process.env["SCRIPTC_KEYREAD_CENSUS"]) {
    emitFinalKeyReadWidths(lowered.module, process.env["SCRIPTC_KEYREAD_CENSUS"] + ".final.tsv");
  }
  if (process.env["SCRIPTC_NBRIDGE_CENSUS"]) {
    emitFinalNarrowBridges(lowered.module, process.env["SCRIPTC_NBRIDGE_CENSUS"] + ".final.tsv");
  }
  if (keyReadCensusOnly()) {
    flushKeyReadCensus();
    flushNarrowBridgeCensus();
    return {
      ok: false,
      diagnostics: [{
        code: "SC0000",
        message: "SCRIPTC_KEYREAD_CENSUS_ONLY=1: stopped after the frontend, before codegen",
        loc: { file: entryPath, start: 0, end: 0 },
      }],
      sourceTexts,
    };
  }

  await mkdir(opts.outDir, { recursive: true });
  const stem = basename(entryPath).replace(/\.(ts|js|mjs|cjs)$/, "");
  const layoutOrder = opts.layoutOrder === undefined ? undefined : parseLayoutOrder(readFileSync(opts.layoutOrder, "utf8"));
  // What the emitters get: nothing when the linker orders the program (see emitOrdered above).
  const emitLayout = emitOrdered ? layoutOrder : undefined;
  // Both backends hang off the same in-memory IrModule (never the JSON
  // dump); the LLVM backend's .ll takes the .c's seat on the exact clang
  // command line below — compileC accepts either. The default lane tries
  // LLVM first; a tier refusal retries ONLY the emit with the C backend
  // (the frontend ran once, the IR is backend-agnostic — nothing recompiles).
  let cPath = join(opts.outDir, `${stem}.c`);
  let backend: "c" | "llvm" = "c";
  let llvmRefusal: string | undefined;
  // THE RETURN CHANNEL for the scr_coro.c link switch. The LLVM emitter
  // reports how many coroutines it ACTUALLY lowered, which the driver cannot
  // recompute: `coroPlans` reads only the IR and is backend-independent, while
  // the LLVM emitter lowers a strict subset of the plan. Stays zero on the C
  // lane, which never fills it -- and must, because the C expression below is
  // already exactly right for that lane.
  const llStats: LlvmEmitStats = { coroLowered: 0 };
  // The emitted text is the honest source for one more link switch: a walker
  // that reads a class box's members calls into scr_dyn_invoke.c whatever
  // the IR-level predicates said.
  let emittedReadsObjinstMembers = false;
  let emittedReadsLitKey = false;
  let emittedReadsProcStream = false;
  if (opts.backend !== "c") {
    try {
      const llPath = join(opts.outDir, `${stem}.ll`);
      const llRead = await emitLlvmFile(lowered.module!, llStats, llPath, opts.sanitize ?? false, emitLayout);
      emittedReadsObjinstMembers = llRead.members;
      emittedReadsLitKey = llRead.lit;
      emittedReadsProcStream = llRead.procStream;
      cPath = llPath;
      backend = "llvm";
    } catch (err) {
      if (!(err instanceof LlvmUnsupportedError)) throw err;
      // Explicit backend "llvm" keeps the fail-loudly contract (the
      // debugging/CI pin): SC3001, never a silent lane change.
      if (opts.backend === "llvm") {
        return { ok: false, diagnostics: [llvmRefusalDiag(err, entryPath)], sourceTexts };
      }
      llvmRefusal = err.kind;
    }
  }
  // The rest of a SPLIT program, and the header its units share. Empty for
  // every program the emitter answers one unit for, which is everything
  // under its size threshold — the .c beside the binary is then the same
  // file it has always been.
  let programUnits: string[] = [];
  let programHeader: string | undefined;
  const headerName = `${stem}.scrh`;
  if (backend === "c") {
    const written = await emitCFiles(lowered.module!, entryText, headerName, cPath, opts.outDir, stem, emitLayout);
    programHeader = written.programHeader;
    programUnits = written.programUnits;
    emittedReadsObjinstMembers = written.readsObjinstMembers;
    emittedReadsLitKey = written.readsLitKey;
    emittedReadsProcStream = written.readsProcStream;
  }
  // A previous build of the same program may have been split when this one
  // is not (an edit that shrank it, or a threshold change). Its parts would
  // survive in outDir and, worse, still be compiled if anything globbed
  // them. Sweep any part beyond the ones just written.
  // Kept-TU honesty: outDir persists across builds (the CLI's .scriptc/),
  // so a lane change would leave the PREVIOUS lane's TU beside the fresh
  // one — remove the loser so the surviving TU is always the one the
  // binary below was linked from. The same sweep runs on a cache hit, from
  // the same helper, so the two paths cannot leave different directories.
  await sweepStaleOutputs(opts.outDir, stem, backend, programUnits.length, programHeader !== undefined);
  if (layoutOrder !== undefined) await warnIfLayoutOrderStale(opts.layoutOrder!, layoutOrder, backend, cPath, programUnits, opts.outDir);

  const features = programNativeFeatures(lowered.module!, backend, llStats.coroLowered);
  if (emittedReadsObjinstMembers) features.dynInvoke = true;
  if (emittedReadsLitKey) features.dynOim = true;
  if (emittedReadsProcStream) features.procDyn = true;
  let irPath: string | undefined;
  if (opts.emitIr) {
    irPath = join(opts.outDir, `${stem}.ir.json`);
    writeModuleFile(irPath, lowered.module);
  }

  const plan: ProgramBuildPlan = {
    cPath,
    programUnits,
    programHeader,
    irPath,
    backend,
    llvmRefusal,
    features,
    advisories: lowered.advisories,
    advisorySourceTexts: advisorySourceSubset(lowered.advisories, sourceTexts),
    npmStatic: npmStaticStatuses,
  };
  if (cacheRoot !== null && earlyOptions !== null && inputs !== null) {
    const meta: EarlyBuildMetadata = {
      backend: plan.backend,
      llvmRefusal: plan.llvmRefusal ?? null,
      features: plan.features,
      advisories: plan.advisories,
      advisorySourceTexts: plan.advisorySourceTexts,
      npmStatic: plan.npmStatic,
    };
    if (pendingVerification !== null) {
      // The build just ran with a hit already in hand. If they disagree, the
      // cache handed back something this source no longer produces, and every
      // downstream number taken from it was measured on the wrong artifact.
      const fresh = await verificationSubjectFromPaths(
        meta,
        { "program.tu": plan.cPath, "program.header": plan.programHeader, "program.ir.json": plan.irPath },
        plan.programUnits,
      );
      const divergences = cacheVerificationDivergences(pendingVerification, fresh);
      if (divergences.length > 0) {
        throw new Error(
          `scriptc: STALE CACHE HIT for ${entryPath}\n  ` + divergences.join("\n  "),
        );
      }
      process.stderr.write("scriptc: early cache verified (cached artifact matches a fresh build)\n");
    }
    await publishEarlyBuildCache(cacheRoot, earlyOptions, {
      cPath: plan.cPath,
      cPathParts: plan.programUnits,
      cPathHeader: plan.programHeader,
      irPath: plan.irPath,
      meta,
      frontend: inputs.snapshot(),
    });
  }
  // Everything the native stage needs is in `plan` (paths, features, advisories). The lowered IR and the lowerings behind it would
  // otherwise stay alive in this frame through the whole clang run and the link.
  lowered = undefined as never;
  return linkProgram(entryPath, opts, ffi, plan, sourceTexts);
}

/** Whether any block of an emitted text (backend/text-blocks.ts) names what `ref` matches: a symbol never spans a line. */
function textNames(blocks: readonly string[], ref: RegExp): boolean {
  return blocks.some((block) => ref.test(block));
}

/** The lines of a file, read without ever holding it as one string. */
async function fileLines(path: string): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity })) lines.push(line);
  return lines;
}

/** The LLVM unit, written; the emitted text is local to this call so it does not outlive the write in the caller's frame. Answers
 * whether the text reads class-box members (the dyn dispatch unit must then link). */
/** Whether the build's target takes the two-clone numeric kernels (SCR_KERNEL_CLONES decides the same for the C lane): x86-64 with glibc. */
function kernelClonesTarget(): boolean {
  const triple = process.env["SCRIPTC_TARGET"];
  if (triple !== undefined && triple !== "") return /^x86_64.*linux.*gnu/.test(triple);
  if (process.platform !== "linux" || process.arch !== "x64") return false;
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  return report.header?.glibcVersionRuntime !== undefined;
}

async function emitLlvmFile(mod: IrModule, llStats: LlvmEmitStats, llPath: string, audit: boolean, layout?: LayoutOrder): Promise<{ members: boolean; lit: boolean; procStream: boolean }> {
  let ll = tapped("emit.llvm", () => emitLlvmBlocks(mod, llStats, audit, kernelClonesTarget()));
  if (layout !== undefined) ll = reorderLlvmBlocks(ll, layout);
  await writeEmitted(llPath, ll);
  return { members: textNames(ll, DYN_DISPATCH_REF), lit: textNames(ll, DYN_LIT_REF), procStream: textNames(ll, PROC_STREAM_REF) };
}

/** The C units (and the header a split program shares), written; the emitted text stays local to this call. */
async function emitCFiles(
  mod: IrModule,
  entryText: string,
  headerName: string,
  cPath: string,
  outDir: string,
  stem: string,
  layout?: LayoutOrder,
): Promise<{ programUnits: string[]; programHeader: string | undefined; readsObjinstMembers: boolean; readsLitKey: boolean; readsProcStream: boolean }> {
  const program = tapped("emit.c", () => emitModuleProgram(mod, entryText, headerName, layout));
  await writeEmitted(cPath, program.units[0]!);
  const names = (ref: RegExp): boolean => program.units.some((u) => textNames(u, ref)) || (program.header !== null && textNames(program.header, ref));
  const readsObjinstMembers = names(DYN_DISPATCH_REF);
  const readsLitKey = names(DYN_LIT_REF);
  const readsProcStream = names(PROC_STREAM_REF);
  let programHeader: string | undefined;
  let programUnits: string[] = [];
  if (program.header !== null) {
    programHeader = join(outDir, headerName);
    await writeEmitted(programHeader, program.header);
    programUnits = program.units.slice(1).map((_, i) => join(outDir, `${stem}.part${i + 1}.c`));
    await Promise.all(programUnits.map((p, i) => writeEmitted(p, program.units[i + 1]!)));
  }
  return { programUnits, programHeader, readsObjinstMembers, readsLitKey, readsProcStream };
}

/** Read a verification subject off disk. `roles` maps an artifact's role name
 * to its path (undefined where the build has no such artifact); `parts` are
 * the numbered program units, which keep their positional names. */
async function verificationSubjectFromPaths(
  meta: EarlyBuildMetadata,
  roles: Record<string, string | undefined>,
  parts: string[],
): Promise<CacheVerificationSubject> {
  const artifacts = new Map<string, Uint8Array>();
  for (const [name, path] of Object.entries(roles)) {
    if (path === undefined) continue;
    const bytes = await readFile(path).catch(() => null);
    if (bytes !== null) artifacts.set(name, bytes);
  }
  for (const [index, path] of parts.entries()) {
    const bytes = await readFile(path).catch(() => null);
    if (bytes !== null) artifacts.set(`program.part${index}`, bytes);
  }
  return { meta, artifacts };
}

/** Everything the native stage and the CompileResult need, and the exact set
 * a cache hit must be able to reproduce without an IrModule. */
interface ProgramBuildPlan {
  cPath: string;
  programUnits: string[];
  programHeader: string | undefined;
  irPath: string | undefined;
  backend: "c" | "llvm";
  llvmRefusal: string | undefined;
  features: ProgramNativeFeatures;
  advisories: ScrDiagnostic[];
  advisorySourceTexts: Record<string, string>;
  npmStatic: NpmStaticStatus[];
}

/** What a kept build directory needs besides the emitted files to be linked again: which backend wrote them, the split parts and header, and
 * the native link gates derived from the IR (ProgramNativeFeatures), which a C or .ll file alone cannot answer. Written next to the program
 * TU as `<stem>.keep.json` by every build and read by `scriptc build --from-kept`, so a variant that changes only C-compiler flags re-runs
 * just clang and the link, from the directory a build already left behind. Paths are relative to the file. */
interface KeepFile {
  version: 1;
  backend: "c" | "llvm";
  program: string;
  parts: string[];
  header: string | null;
  features: ProgramNativeFeatures;
  /** A program built with --ffi links libraries this file does not name: it cannot be re-linked from here. */
  ffi: boolean;
  /** Whether the build was --sanitize: the LLVM emitter writes audit-only code for it, so the kept IR only suits the same setting. */
  sanitize: boolean;
}

export function keepFilePath(cPath: string): string {
  return `${cPath.replace(/\.(c|ll)$/, "")}.keep.json`;
}

async function writeKeepFile(plan: ProgramBuildPlan, ffi: boolean, sanitize: boolean): Promise<void> {
  const dir = dirname(plan.cPath);
  const keep: KeepFile = {
    version: 1,
    backend: plan.backend,
    program: basename(plan.cPath),
    parts: plan.programUnits.map((p) => basename(p)),
    header: plan.programHeader === undefined ? null : basename(plan.programHeader),
    features: plan.features,
    ffi,
    sanitize,
  };
  // an auxiliary record, not part of the build's result: an unwritable directory must not fail a build that is otherwise complete
  await writeFile(join(dir, basename(keepFilePath(plan.cPath))), `${JSON.stringify(keep, null, 2)}\n`).catch(() => undefined);
}

export interface CompileKeptOptions {
  outPath: string;
  sanitize?: boolean;
  dynamic?: boolean;
  layoutProfile?: boolean;
  /** --layout-order for a linker that orders by itself (layoutLinkOrderingAvailable): the kept files are linked in that order. Where the
   * linker cannot, the emitters order the program and only a real build can. */
  layoutOrder?: string;
  unitStore?: UnitStore;
}

/** Re-runs ONLY the native stage (clang and the link) from a kept build directory: no frontend, no lowering, no emission. The C-compiler
 * flags come from the environment as in any build (SCRIPTC_PROF_CFLAGS, SCRIPTC_OPT_LEVEL ...). Whatever changes the EMITTED program
 * (--layout-order, any emission switch, the backend) needs a real build, because the kept files were emitted without it; the caller
 * refuses those. */
export async function compileKept(keepPath: string, opts: CompileKeptOptions): Promise<void> {
  const raw: unknown = JSON.parse(await readFile(keepPath, "utf8"));
  const k = raw as Partial<KeepFile> | null;
  if (k === null || typeof k !== "object" || k.version !== 1 || (k.backend !== "c" && k.backend !== "llvm") || typeof k.program !== "string" ||
      !Array.isArray(k.parts) || k.features === null || typeof k.features !== "object") {
    throw new Error(`${keepPath}: not a scriptc keep file (version 1)`);
  }
  if ((k.sanitize === true) !== (opts.sanitize === true)) {
    throw new Error(`${keepPath}: the kept build was ${k.sanitize === true ? "" : "not "}--sanitize and this one ${opts.sanitize === true ? "is" : "is not"}: the emitted program differs, rebuild it`);
  }
  if (k.ffi === true) throw new Error(`${keepPath}: the program was built with --ffi, whose libraries a keep file does not record; rebuild it`);
  const dir = dirname(resolve(keepPath));
  const cPath = join(dir, k.program);
  const programUnits = k.parts.map((p) => join(dir, p));
  const programHeader = typeof k.header === "string" ? join(dir, k.header) : undefined;
  for (const f of [cPath, ...programUnits, ...(programHeader === undefined ? [] : [programHeader])]) {
    await readFile(f).catch(() => {
      throw new Error(`${keepPath}: kept file ${f} is missing (a build with --no-keep-c removes them)`);
    });
  }
  await mkdir(dirname(opts.outPath), { recursive: true });
  await compileC({
    cPath,
    ...(programUnits.length > 0 ? { programUnits } : {}),
    ...(programHeader !== undefined ? { programHeader } : {}),
    outPath: opts.outPath,
    sanitize: opts.sanitize ?? false,
    dynamic: opts.dynamic ?? false,
    ...(opts.layoutProfile ? { layoutProfile: true } : {}),
    ...(opts.layoutOrder !== undefined ? { layoutOrder: opts.layoutOrder } : {}),
    ...(opts.unitStore !== undefined ? { unitStore: opts.unitStore } : {}),
    ...(k.features as ProgramNativeFeatures),
  });
}

/** The native stage, shared by a real build and by a cache hit. compileC
 * re-derives its OWN key from the restored TU's bytes, so the binary's
 * identity chain stays entirely in cc.ts's hands — this cache never copies an
 * executable. */
async function linkProgram(
  entryPath: string,
  opts: CompileOptions,
  ffi: FfiProfile | null,
  plan: ProgramBuildPlan,
  sourceTexts: Map<string, string>,
): Promise<CompileResult> {
  const { cPath, programUnits, programHeader, irPath, backend, llvmRefusal, features } = plan;
  await mkdir(dirname(opts.outPath), { recursive: true });
  await writeKeepFile(plan, ffi !== null, opts.sanitize ?? false);
  try {
    const ccT0 = performance.now();
    await compileC({
      cPath,
      ...(programUnits.length > 0 ? { programUnits } : {}),
      ...(programHeader !== undefined ? { programHeader } : {}),
      outPath: opts.outPath,
      sanitize: opts.sanitize ?? false,
      dynamic: opts.dynamic ?? false,
      ...(opts.layoutProfile ? { layoutProfile: true } : {}),
      ...(opts.layoutOrder !== undefined ? { layoutOrder: opts.layoutOrder } : {}),
      ...(opts.unitStore !== undefined ? { unitStore: opts.unitStore } : {}),
      ...features,
      ...(ffi !== null
        ? {
            linkInputs: ffi.libraries,
            systemLibraries: ffi.systemLibraries,
          }
        : {}),
    });
    tapPhase("cc", performance.now() - ccT0);
  } catch (err) {
    if (ffi !== null && err instanceof CcCompileError) {
      return {
        ok: false,
        diagnostics: [
          ffiNativeBuildDiag(
            ffiNativeBuildDetail(err),
            opts.ffiProfilePath ?? entryPath,
          ),
        ],
        sourceTexts,
      };
    }
    throw err;
  }
  return {
    ok: true,
    binaryPath: opts.outPath,
    cPath,
    ...(programUnits.length > 0 ? { cPathParts: programUnits, cPathHeader: programHeader! } : {}),
    backend,
    ...(irPath !== undefined ? { irPath } : {}),
    ...(llvmRefusal !== undefined ? { llvmRefusal } : {}),
    ...(plan.advisories.length > 0 ? { advisories: plan.advisories, sourceTexts } : {}),
    ...(plan.npmStatic.length > 0 ? { npmStatic: plan.npmStatic } : {}),
    sources: [...sourceTexts.keys()],
  };
}

/* ── library emission mode ───────────────────────────────────────────────
 * `scriptc build --lib --profile <file>`: compile the profile's ONE entry module
 * to a linkable static archive (<name>.lib.a) exporting exactly the
 * profile-declared C-ABI symbols — no main, no event loop, no signal
 * handlers, traps to the host's registered sink. The profile pins the
 * emission; there is no fallback concept on this path (an out-of-tier
 * program under emission "llvm" is SC3001, fail-loudly). */

export interface CompileLibraryOptions {
  profilePath: string;
  /** Where the archive and the kept program TU land. */
  outDir: string;
  /** Archive path. Default: <outDir>/<stem>.lib.a. */
  outPath?: string;
  emitIr?: boolean;
  sanitize?: boolean;
}

export type CompileLibraryResult =
  /** `sidecarPath` is present exactly when the profile declares a
   * `sidecar` section: the contract JSON written beside the archive by
   * the same invocation (ask 2). */
  | { ok: true; archivePath: string; cPath: string; backend: "c" | "llvm"; irPath?: string; sidecarPath?: string }
  | { ok: false; diagnostics: ScrDiagnostic[]; sourceTexts: Map<string, string> };

/** The marshalling-class fit over IR types (design §4.2 + the ratified
 * integer plumbing classes): number is every f64-backed class, bool/string
 * map directly, bytes is the u8 element kind. */
function libClassFits(cls: string, t: IrType): boolean {
  switch (cls) {
    case "bool":
      return t.kind === "bool";
    case "string":
      return t.kind === "string";
    case "bytes":
      return t.kind === "bytes" && t.elem === "u8";
    default: // f64 and the u8/u32/i32 plumbing classes
      return t.kind === "f64";
  }
}

/** Resolve the profile's export map against the entry module — SC4002/
 * SC4004/SC4007 from the declaration facts, SC4003 from the lowered IR
 * signatures — and land the library section on the module. */
function resolveLibrarySection(
  profile: LibraryProfile,
  entryInfo: Map<string, EntryExportInfo>,
  mod: IrModule,
  entryPath: string,
): { lib: IrLibSection } | { diagnostics: ScrDiagnostic[] } {
  const diagnostics: ScrDiagnostic[] = [];
  const entryLoc = { file: entryPath, start: 0, end: 0 };
  const fnByName = new Map(mod.functions.map((f) => [f.name, f]));
  const exports: IrLibSection["exports"] = [];
  for (const e of profile.exports) {
    const info = entryInfo.get(e.export);
    if (info === undefined) {
      diagnostics.push(
        libExportUnresolvedDiag(e.export, "the entry module has no exported function declaration by that name", entryLoc),
      );
      continue;
    }
    if (info.generic) {
      diagnostics.push(libGenericExportDiag(e.export, info.loc));
      continue;
    }
    if (info.async || info.generator) {
      diagnostics.push(libAsyncExportDiag(e.export, info.async ? "async" : "generator", info.loc));
      continue;
    }
    const fn = fnByName.get(e.export);
    if (fn === undefined) {
      diagnostics.push(
        libExportUnresolvedDiag(e.export, "the export did not lower to a compiled function", info.loc),
      );
      continue;
    }
    if (fn.params.length !== e.params.length) {
      diagnostics.push(
        libUnmappableSignatureDiag(
          e.export,
          "signature",
          `has ${fn.params.length} parameter(s) but the profile declares ${e.params.length} marshalling class(es)`,
          info.loc,
        ),
      );
      continue;
    }
    let bad = false;
    e.params.forEach((cls, i) => {
      if (!libClassFits(cls, fn.params[i]!.type)) {
        bad = true;
        diagnostics.push(
          libUnmappableSignatureDiag(
            e.export,
            `parameter ${i + 1} ('${fn.params[i]!.name}')`,
            `has IR type '${fn.params[i]!.type.kind}', which does not fit the declared marshalling class '${cls}'`,
            info.loc,
          ),
        );
      }
    });
    if (e.returns === "void" ? fn.returnType.kind !== "void" : !libClassFits(e.returns, fn.returnType)) {
      bad = true;
      diagnostics.push(
        libUnmappableSignatureDiag(
          e.export,
          "the return",
          `has IR type '${fn.returnType.kind}', which does not fit the declared marshalling class '${e.returns}'`,
          info.loc,
        ),
      );
    }
    if (!bad) {
      const resolvedExport: IrLibSection["exports"][number] = {
        symbol: e.symbol,
        fnName: e.export,
        params: e.params,
        returns: e.returns,
      };
      if (e.params.includes("bytes")) {
        // The wrapper's one host-contract trap (an inbound bytes length
        // past the marshalling class's range) is assembled HERE, once, as
        // the structured trap-teaching message: the profile's teaching for
        // SC4012 (or the mode's default text), the code, the trapping
        // export's C symbol exactly as the host linked it, and the
        // profile's remediation when supplied — so both backends emit the
        // same bytes and the sink sees one canonical message.
        resolvedExport.inboundBytesTrap = assembleTrapTeaching(
          profileTeaching(profile, LIB_INBOUND_BYTES_TRAP_CODE) ??
            "scriptc: library inbound bytes length out of range\n",
          LIB_INBOUND_BYTES_TRAP_CODE,
          e.symbol,
          profileRemediation(profile, LIB_INBOUND_BYTES_TRAP_CODE),
        );
      }
      if (e.params.includes("i64") || e.params.includes("u64")) {
        // The sibling host-contract trap for inbound declared-integer
        // parameters (ask 4): a value past ±(2^53−1) cannot ride f64
        // exactly, and silent rounding is a coercion the author never
        // wrote. Same code (SC4012 — one host-contract story), same
        // assembly-once discipline.
        resolvedExport.inboundIntTrap = assembleTrapTeaching(
          profileTeaching(profile, LIB_INBOUND_BYTES_TRAP_CODE) ??
            "scriptc: library inbound integer parameter out of range\n",
          LIB_INBOUND_BYTES_TRAP_CODE,
          e.symbol,
          profileRemediation(profile, LIB_INBOUND_BYTES_TRAP_CODE),
        );
      }
      exports.push(resolvedExport);
    }
  }
  if (diagnostics.length > 0) return { diagnostics };
  // The runtime detected-trap overlay rows: one per family code the profile
  // declares teaching or remediation text for, in the registry family's
  // order. Both backends emit exactly these rows as the program TU's
  // overlay table, so the funnel-assembled sink message is
  // emission-invariant by construction. (SC4012 stays compile-time
  // assembled into the wrapper's message above and never reaches the
  // funnel's assembly path.)
  const trapOverlays: IrLibSection["trapOverlays"] = [];
  for (const code of LIB_RUNTIME_TRAP_CODES) {
    const teaching = profileTeaching(profile, code);
    const remediation = profileRemediation(profile, code);
    if (teaching !== undefined || remediation !== undefined) {
      trapOverlays.push({
        code,
        ...(teaching !== undefined ? { teaching } : {}),
        ...(remediation !== undefined ? { remediation } : {}),
      });
    }
  }
  return {
    lib: {
      profileName: profile.name,
      prefix: profile.prefix,
      initSymbol: profile.initSymbol,
      sinkRegisterSymbol: profile.sinkRegisterSymbol,
      collectSymbol: profile.collectSymbol,
      resultResetSymbol: profile.resultResetSymbol,
      exports,
      trapOverlays,
    },
  };
}

/** The export map's integer-slot obligations (ask 4): i64/u64 params and
 * returns become declared boundary slots keyed `exports.<name>.params[i]`
 * / `exports.<name>.return`; the u8/u32/i32 plumbing classes contribute
 * their proven inbound shapes as parameter seeds (the wrapper's coercion
 * contract), tightening the intraprocedural analysis at zero declaration
 * cost. Sidecar-declared slots (record fields, msg arms, helper params
 * and returns) merge into the same config at sidecar build. */
function libraryIntSlotConfig(profile: LibraryProfile): IntSlotConfig {
  const cfg: IntSlotConfig = { fns: new Map(), records: new Map() };
  for (const e of profile.exports) {
    const params = e.params.map((c) => (c === "i64" || c === "u64" ? c : null));
    const ret = e.returns === "i64" || e.returns === "u64" ? e.returns : null;
    const paramSeeds = e.params.map((c) => (c === "u8" || c === "u32" || c === "i32" ? classSeed(c) : null));
    if (params.every((p) => p === null) && ret === null && paramSeeds.every((s) => s === null)) continue;
    const slots: FnIntSlots = {
      fnName: e.export,
      params,
      paramPaths: e.params.map((c, i) => (c === "i64" || c === "u64" ? `exports.${e.export}.params[${i}]` : null)),
      ret,
      retPath: ret !== null ? `exports.${e.export}.return` : null,
      paramSeeds,
    };
    cfg.fns.set(e.export, slots);
  }
  return cfg;
}

/** Match the sidecar syntax's exact structural type projection against the
 * frontend's interned IR registries. The pattern deliberately mirrors
 * ShapeRegistry's identity: every field name and recursively mapped field
 * type participates. Tagged payload records additionally accept omission
 * of their `kind` field because the lowering may carry that discriminant
 * only in the surrounding union tag. */
function sidecarRecordMatcher(
  mod: IrModule,
): (pattern: SidecarIrRecordPattern, shape: IrRecordShape) => boolean {
  const records = new Map((mod.records ?? []).map((shape) => [shape.id, shape]));
  const unions = new Map((mod.unions ?? []).map((union) => [union.id, union]));

  const recordMatches = (
    pattern: SidecarIrRecordPattern,
    shape: IrRecordShape,
  ): boolean => {
    if (shape.tuple === true || shape.indexValue !== undefined) return false;
    const variants = [pattern.fields];
    if (pattern.kindMayBeOmitted === true) {
      variants.push(pattern.fields.filter((field) => field.name !== "kind"));
    }
    return variants.some(
      (fields) =>
        fields.length === shape.fields.length &&
        fields.every((field) => {
          const actual = shape.fields.find((candidate) => candidate.name === field.name);
          return actual !== undefined && typeMatches(field.type, actual.type);
        }),
    );
  };

  const unionMatches = (
    patterns: SidecarIrTypePattern[],
    actual: IrType[],
  ): boolean => {
    if (patterns.length !== actual.length) return false;
    const used = new Set<number>();
    const visit = (index: number): boolean => {
      if (index === patterns.length) return true;
      for (let i = 0; i < actual.length; i++) {
        if (used.has(i) || !typeMatches(patterns[index]!, actual[i]!)) continue;
        used.add(i);
        if (visit(index + 1)) return true;
        used.delete(i);
      }
      return false;
    };
    return visit(0);
  };

  const typeMatches = (
    pattern: SidecarIrTypePattern,
    actual: IrType,
  ): boolean => {
    switch (pattern.kind) {
      case "f64":
      case "string":
      case "bool":
      case "nullT":
      case "undefinedT":
      case "dyn":
        return actual.kind === pattern.kind;
      case "bytes":
        return actual.kind === "bytes" && actual.elem === pattern.elem;
      case "array":
        return actual.kind === "array" && typeMatches(pattern.elem, actual.elem);
      case "record": {
        if (actual.kind !== "record") return false;
        const shape = records.get(actual.shapeId);
        return shape !== undefined && recordMatches(pattern, shape);
      }
      case "union": {
        if (actual.kind !== "union") return false;
        const union = unions.get(actual.unionId);
        return union !== undefined && unionMatches(pattern.arms, union.arms);
      }
    }
  };

  return (pattern, shape) => recordMatches(pattern, shape);
}

/** Merge the sidecar-resolved integer slots (ask 4) into the inference
 * config: helper slots key by function name and IR parameter index (the
 * projection already shifted past the model receiver); record-field
 * slots map onto every interned IR shape whose complete structural field
 * signature matches the projected record's. Shapes intern structurally,
 * so a same-shaped second type shares the obligation. DECLARED paths with
 * the same class coalesce while retaining every source path for verdicts;
 * differing classes refuse because one lowered field cannot seed or check
 * two distinct class contracts without arm provenance. A
 * record fact that matches no shape binds nothing: no compiled code
 * constructs the type (the contract surface — init/update/subscriptions
 * and every helper — is force-lowered whenever integer slots are
 * declared, so this is genuine vacuity, not dead-stripping). */
function mergeSidecarIntSlots(
  cfg: IntSlotConfig,
  facts: SidecarIntegerSlotFacts,
  mod: IrModule,
): { ok: true; config: IntSlotConfig } | { ok: false; diagnostic: ScrDiagnostic } {
  const recordMatches = sidecarRecordMatcher(mod);
  for (const h of facts.helpers) {
    const fn = mod.functions.find((f) => f.name === h.fnName);
    const arity = Math.max(fn?.params.length ?? 0, (h.index ?? 0) + 1);
    let slots = cfg.fns.get(h.fnName);
    if (slots === undefined) {
      slots = {
        fnName: h.fnName,
        params: new Array<null>(arity).fill(null),
        paramPaths: new Array<null>(arity).fill(null),
        ret: null,
        retPath: null,
        paramSeeds: new Array<null>(arity).fill(null),
      };
      cfg.fns.set(h.fnName, slots);
    }
    if (h.kind === "param") {
      const i = h.index!;
      while (slots.params.length <= i) {
        slots.params.push(null);
        slots.paramPaths.push(null);
        slots.paramSeeds.push(null);
      }
      slots.params[i] = h.cls;
      slots.paramPaths[i] = h.path;
    } else {
      slots.ret = h.cls;
      slots.retPath = h.path;
    }
  }
  for (const r of facts.records) {
    for (const shape of mod.records ?? []) {
      if (!recordMatches(r.shape, shape)) continue;
      const target = shape.fields.find((f) => f.name === r.targetField);
      if (target === undefined || numberCarrierKind(target.type, mod) === null) continue;
      let m = cfg.records.get(shape.id);
      if (m === undefined) {
        m = new Map();
        cfg.records.set(shape.id, m);
      }
      const existing = m.get(r.targetField);
      if (existing !== undefined && existing.cls !== r.cls) {
        const paths = [
          ...existing.paths.map((path) => `'${path}' (${existing.cls})`),
          `'${r.path}' (${r.cls})`,
        ];
        return {
          ok: false,
          diagnostic: libSidecarDiag(
            `integer slots ${paths.join(" and ")} collapse to the same lowered record field '${r.targetField}' — their proof obligations cannot be kept distinct`,
            r.loc,
            "kind-tagged union arms and structurally identical records may share one lowered shape — same-class declarations coalesce, but differing classes require distinct structural shapes or at most one classified slot",
          ),
        };
      }
      if (existing === undefined) {
        m.set(r.targetField, { cls: r.cls, paths: [r.path] });
      } else if (!existing.paths.includes(r.path)) {
        existing.paths.push(r.path);
      }
    }
  }
  return { ok: true, config: cfg };
}

export async function compileLibrary(opts: CompileLibraryOptions): Promise<CompileLibraryResult> {
  const loadedProfile = loadLibraryProfile(resolve(opts.profilePath));
  if (!loadedProfile.ok) {
    return { ok: false, diagnostics: loadedProfile.diagnostics, sourceTexts: new Map() };
  }
  const profile = loadedProfile.profile;
  const entryPath = profile.entry;

  // Bare npm specifiers in a library graph take the STATIC-OR-REFUSE
  // posture: "lib" runs the same auto-detection and eligibility bar as
  // the executable lane's --npm-static (own .d.ts, unminified shipped JS,
  // no build-transform markers), automatically — the library path has no
  // island/dynamic tier to offer (SC4006's ground), so eligibility needs
  // no flag and a miss is a refusal, never a fallback.
  const fe = runFrontend(entryPath, "lib");
  let lowered: LowerResult;
  let entryText: string;
  let sourceTexts: Map<string, string>;
  let entryInfo: Map<string, EntryExportInfo>;
  let contractFacts: ContractFacts | null;
  try {
    // Every library refusal leaves through the ask-5 teaching decoration:
    // profile text attaches by code, manifest id, or fence coverage as the
    // attributed note (the SC4004/SC4005 rider generalized).
    const fail = (diagnostics: ScrDiagnostic[]): CompileLibraryResult => ({
      ok: false,
      diagnostics: decorateLibraryRefusals(diagnostics, profile),
      sourceTexts: fe.sourceTexts(),
    });
    // The npm verdicts FIRST: whatever the shared frontend would have
    // served from the island — an eligibility miss, an untyped install, a
    // preflight offender inside a package's files, a dropped inferred
    // surface — refuses here with the package and the specific bar it
    // missed. Checked before the general preflight, whose diagnostics for
    // these same imports speak executable-lane teachings (SC1010/SC0001 at
    // the unresolvable edge); the library answer is this one.
    const npmRefused = fe.npmStatic.filter((s) => s.status === "fallback");
    if (npmRefused.length > 0) {
      return fail(
        npmRefused.map((s) =>
          libNpmIneligibleDiag(
            s.package,
            // The one shared offender reason that narrates the executable
            // lane's fallback loses that clause here — no island exists on
            // this path to serve anything.
            (s.detail ?? "its static compilation was refused").replace("; the island serves the package", ""),
            fe.npmImportSites.get(s.package) ?? { file: entryPath, start: 0, end: 0 },
          ),
        ),
      );
    }
    if (fe.preflight.length > 0) return fail(fe.preflight);
    contractFacts = profile.sidecar !== null ? fe.entryContract() : null;
    // Ask 4, contract-surface reachability: when the sidecar declares ANY
    // integer slot, the designated init/update/subscriptions exports and
    // every contract helper (model-first exported function) seed lowering
    // too. They are attested surface — a declared record-field or msg-arm
    // class obligates EVERY write those bodies perform, and a declared
    // helper param is checked at their internal call sites — so the
    // attestation must cover COMPILED bodies, never a dead-stripped
    // vacuity (the bug this closes: a model-slot declaration whose only
    // writers were dead-stripped attested without any proof).
    const contractSurfaceRoots: string[] = [];
    if (profile.sidecar !== null && profile.sidecar.integerSlots.length > 0) {
      const sc = profile.sidecar;
      const fnNames = new Set(contractFacts!.functions.filter((f) => !f.generic).map((f) => f.name));
      for (const name of [sc.initExport, sc.updateExport, sc.subscriptionsExport]) {
        if (fnNames.has(name)) contractSurfaceRoots.push(name);
      }
      for (const fn of contractFacts!.functions) {
        if (fn.generic) continue;
        const first = fn.params[0];
        if (first !== undefined && first.shape !== null && first.shape.k === "ref" && first.shape.name === sc.model) {
          contractSurfaceRoots.push(fn.name);
        }
      }
    }
    try {
      lowered = fe.lower({
        dynamic: false,
        targetPlatform: buildTargetPlatform(),
        // The profile-mapped exports are called from OUTSIDE the graph:
        // they seed reachability beside the entry's top level (an
        // executable build would dead-strip an uncalled export). A helper
        // with a declared integer slot (ask 4) seeds too: its attestation
        // must cover a COMPILED body, never a dead-stripped vacuity — the
        // sidecar advertises the slot's class, so the proof must exist.
        libRoots: [
          ...new Set([
            ...profile.exports.map((e) => e.export),
            ...(profile.sidecar?.integerSlots ?? [])
              .map((s) => /^helpers\.([^.]+)\.(?:params\[\d+\]|return)$/.exec(s.slot)?.[1])
              .filter((n): n is string => n !== undefined),
            ...contractSurfaceRoots,
          ]),
        ],
      });
    } catch (e) {
      if (!isCheckerPanic(e)) throw e;
      return fail([checkerPanicDiag(e.message.split("\n", 1)[0]!, { file: entryPath, start: 0, end: 0 })]);
    }
    if (lowered.module === null) return fail(lowered.diagnostics);
    entryInfo = fe.entryExports();
    entryText = fe.entryText();
    sourceTexts = fe.sourceTexts();
  } finally {
    fe.dispose();
  }
  const mod = lowered.module!;

  const fail = (diagnostics: ScrDiagnostic[]): CompileLibraryResult => ({
    ok: false,
    diagnostics: decorateLibraryRefusals(diagnostics, profile),
    sourceTexts,
  });

  // A library has no event loop: a dynamic process stream write that could carry a callback (or read
  // write as a value) is refused here, before any emission.
  const libWriteFence = procStreamLibWriteFence(mod);
  if (libWriteFence !== null) {
    return fail([unsupportedDiag("SC1090", libWriteFence.loc, "a write with more than one argument (or a write read as a value) on a dynamic process stream value in a library build",
      "a library artifact has no event loop to deliver a write callback on; write the chunk with one argument, or keep the stream out of the dynamic tree")]);
  }

  // Export resolution first (SC4002/SC4003/SC4004/SC4007 anchor at the
  // mapped declaration — a mapped async export reports as SC4004, not the
  // graph-wide gate), then the async_free requirement (ratified, SC4005),
  // then the profile's determinism fences (ask 5, SC4008) over the same
  // compiled graph the attestation scan reads: all refused before anything
  // is emitted, so the narrowed library link set below is structural fact.
  const resolved = resolveLibrarySection(profile, entryInfo, mod, entryPath);
  if ("diagnostics" in resolved) return fail(resolved.diagnostics);
  const asyncSurface = moduleLibAsyncSurface(mod);
  if (asyncSurface !== null) {
    return fail([libAsyncSurfaceDiag(asyncSurface.surface, asyncSurface.loc)]);
  }
  const fenced = evaluateLibraryFences(mod, profile);
  if (fenced.length > 0) return fail(fenced);
  mod.lib = resolved.lib;

  // Ask 4's declared integer slots: the export map's i64/u64 classes
  // seed the config here; sidecar-declared slots (record fields, msg
  // arms, helper params/returns) merge in after the projection resolves
  // them below.
  let intCfg = libraryIntSlotConfig(profile);

  // The ask-2 contract sidecar rides the same invocation. Identity first
  // (schema §2's worked build_id definition over compiler version, profile
  // bytes, and the sorted canonical module graph; source_hash per the
  // profile's "module-graph" contract) — the u64 lands on the IR so both
  // backends emit the identity getters from the ONE value the sidecar
  // records (V12's coherence by construction), then the projection into
  // the schema (declaration orders from the AST) and the V1–V14
  // self-check before anything is written.
  let sidecarJson: string | null = null;
  if (profile.sidecar !== null) {
    const rootDir = dirname(resolve(opts.profilePath));
    const modules = canonicalModuleGraph(rootDir, sourceTexts);
    const { buildId, sourceHash } = libraryIdentityHashes(compilerReleaseVersion(), profile.profileBytes, modules);
    mod.lib.identity = {
      buildIdSymbol: profile.sidecar.buildIdSymbol,
      abiVersionSymbol: profile.sidecar.abiVersionSymbol,
      buildId,
      abiVersion: profile.sidecar.abiVersion,
    };
    const built = buildSidecar({
      profile,
      facts: contractFacts!,
      compilerVersion: compilerReleaseVersion(),
      entry: canonicalPath(rootDir, entryPath),
      buildId,
      sourceHash,
      deterministic: moduleLibNondeterministicSurface(mod) === null,
    });
    if (!built.ok) return fail(built.diagnostics);
    const violations = validateSidecar(built.doc);
    if (violations.length > 0) {
      // The projection above refuses every user-caused shape; a rule
      // violation surviving to here is an emitter bug.
      return fail(violations.map((v) => iceDiag(`sidecar self-check failed — ${v}`, { file: entryPath, start: 0, end: 0 })));
    }
    sidecarJson = built.json;
    const merged = mergeSidecarIntSlots(intCfg, built.integerSlotFacts, mod);
    if (!merged.ok) return fail([merged.diagnostic]);
    intCfg = merged.config;
  }

  // Ask 4: the integer-boundary inference — every value that can reach a
  // profile-declared i64/u64 slot must PROVE representability, wholeness,
  // and range, or the build refuses with the failed obligation, the
  // observed evidence, and the author's fix (SC4021/SC4022/SC4023). Runs
  // only when at least one integer slot is declared; the sidecar (already
  // built above, written only on success) may then attest the classes —
  // §5's invariant that an attested integer class means the proof was
  // discharged holds because no artifact leaves this function otherwise.
  if (hasIntSlots(intCfg)) {
    const refusals = checkLibraryIntegerSlots(mod, intCfg).filter((v) => v.outcome === "refuse");
    if (refusals.length > 0) {
      return fail(refusals.map((v) => libIntBoundaryDiag(v.path, v.cls, v.obligation!, v.detail!, v.fix!, v.loc)));
    }
  }

  loopCaptureCopy(mod);
  captureByValue(mod);
  copyAsciiLoopPass(mod);
  skipEqualLoopPass(mod);
  narrowSlotPass(mod);
  numSlotPass(mod);
  cbitPass(mod);
  strAsciiSpanPass(mod);
  tapped("fe.f64raw", () => f64RawPass(mod));
  tapped("fe.leanparams", () => leanRecordParamsPass(mod));
  tapped("fe.sinklit", () => sinkLiteralPass(mod));
  const validation = validateModule(mod);
  if (validation.length > 0) return fail(validation.map((v) => iceDiag(v.message, v.loc)));

  await mkdir(opts.outDir, { recursive: true });
  const stem = basename(entryPath).replace(/\.(ts|js|mjs|cjs)$/, "");
  let cPath: string;
  if (profile.emission === "llvm") {
    try {
      // The LIBRARY path links scr_coro.c UNCONDITIONALLY (cc.ts's
      // LIB_RUNTIME_SOURCES), because gating it would leave scr_coro.c
      // referencing a ScrPromise window compiled out -- undefined symbols at
      // archive time. So there is no link switch to feed here and no stats
      // object to thread; the omission is deliberate and not an oversight.
      const ll = emitLlvmBlocks(mod, undefined, opts.sanitize ?? false);
      cPath = join(opts.outDir, `${stem}.lib.ll`);
      await writeEmitted(cPath, ll);
    } catch (err) {
      if (!(err instanceof LlvmUnsupportedError)) throw err;
      // The profile PINS the emission — fail-loudly, never a lane change.
      return fail([llvmRefusalDiag(err, entryPath)]);
    }
  } else {
    cPath = join(opts.outDir, `${stem}.lib.c`);
    await writeFile(cPath, emitModule(mod, entryText));
  }
  await rm(join(opts.outDir, `${stem}.lib.${profile.emission === "llvm" ? "c" : "ll"}`), { force: true });

  let irPath: string | undefined;
  if (opts.emitIr) {
    irPath = join(opts.outDir, `${stem}.lib.ir.json`);
    writeModuleFile(irPath, mod);
  }

  const archivePath = opts.outPath ?? join(opts.outDir, `${stem}.lib.a`);
  await compileLibArchive({
    cPath,
    outPath: archivePath,
    sanitize: opts.sanitize ?? false,
    regex: moduleUsesRegex(mod),
    collate: moduleUsesCollate(mod),
    assert: moduleUsesAssert(mod),
    inspect: moduleUsesInspect(mod) || moduleUsesHttpDestroyDyn(mod),
    symbol: moduleUsesSymbol(mod),
    wrapWatch: moduleUsesWrapWatch(mod),
    eeShared: moduleUsesEmitterFork(mod),
    inspColors: moduleUsesInspColors(mod),
    fntext: moduleUsesFnText(mod),
    weak: moduleUsesWeakMap(mod),
    url: moduleUsesUrl(mod),
    searchParams: moduleUsesSearchParams(mod),
    emitter: moduleUsesEmitter(mod),
    bigint: moduleUsesBigInt(mod),
    asym: moduleUsesAsym(mod),
    mlkem: moduleUsesMlkem(mod),
    rsaPubEnc: moduleUsesRsaPubEnc(mod),
    cipher: moduleUsesCipher(mod),
    zlib: moduleUsesZlib(mod),
    copying: moduleUsesCopying(mod),
    abortSignal: moduleUsesAbortSignal(mod),
    event: moduleUsesEvent(mod),
    tpValue: moduleUsesTimersPromisesValue(mod),
    procDyn: moduleBoxesProcStream(mod),
    urlDyn: moduleBoxesUrl(mod),
  });

  // The sidecar lands beside the compiled object, written by the same
  // invocation (profile-declared name; the neutral default when the
  // profile states none is <out>.contract.json).
  let sidecarPath: string | undefined;
  if (sidecarJson !== null) {
    sidecarPath =
      profile.sidecar!.path !== null
        ? resolve(dirname(archivePath), profile.sidecar!.path)
        : `${archivePath}.contract.json`;
    await writeFile(sidecarPath, sidecarJson);
  }
  return {
    ok: true,
    archivePath,
    cPath,
    backend: profile.emission,
    ...(irPath !== undefined ? { irPath } : {}),
    ...(sidecarPath !== undefined ? { sidecarPath } : {}),
  };
}
