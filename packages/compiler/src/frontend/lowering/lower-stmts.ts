/* Statement lowering: the statement dispatch (lowerStmt), variable
 * declarations including destructuring patterns, scoped blocks, control
 * flow (if/while/for/for-of/do, switch, try/catch, jumps with the
 * finally-crossing fence), and blocked-binding poisoning. */
import { abortHandleRead } from "./lower-abort.js";
import { enumAliasSymbolOf, enumDestructureDecl } from "./lower-enums.js";
import { protoDataAssignStmt } from "./lower-protodata.js";
import { classOfValueNode, lateInstallMark, lateInstallStmt, protoSlotOf, protoSlotWriteStmt } from "./lower-protoslots.js";
import { protoTabReadChain, protoTabWriteStmt } from "./lower-prototab.js";
import { strictAt } from "./lower-protoescape.js";
import { isShadowableMethodRead, lowerUnboundClassMethodValue, dynSymbolKeyOf, classSymbolBag, awaitDynOf } from "./lower-exprs.js";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { handleExpando } from "./handle-expandos.js";
import { lowerCastViewOverrideWrite } from "./lower-instoverride.js";
import { isEmitterMixinStatement } from "./lower-emitter-mixin.js";
import { timersPromisesIntervalCallOf, lowerForAwaitTimersInterval, lowerForAwaitIterableSource, lowerForAwaitAsyncGenerator, lowerForOfGenerator, lowerYieldStarStatement, hasEscapingLabeledJump, genIterableOf, genIterableOpenCall } from "./lower-generators.js";
import { strandTrap, RUNTIME_STREAM_CLASSES, canConvertToDyn, BIGINT, BOOL, isRefCounted, BYTES_U8, bytesValueType, CAUGHT, DYN, F64, IrExpr, IrGlobal, IrLocal, type IrRecordShape, IrStmt, IrType, JSVAL, SEARCH_PARAMS_T, STRING, SrcLoc, UNDEFINED_T, VOID, arrayOf, iterableSourceArms, isUnitType, shapeHasAccessorSlots, typeEquals } from "../../ir/nodes.js";
import { PoisonError, boundIdentifiersOf, dynFallbackType, dynUndefinedExpr, importCallHandleType, neverTaintedJsType, aliasesEvolvingDynArray, noteEvolvingDynArray, nodeThrowExpr, stmtUsesIsland, uncheckedOverloadHandleCall } from "./lowerer.js";
import { dtsTwinOwnedConst, wholeExportRootRebindable } from "./lower-modules.js";
import { builtinImportAwaitSpecOf, builtinImportBindingStmts, dynImportBindingDeclOf, dynImportBindingStmts } from "./lower-island.js";
import { enforceLibBoundary } from "./lib-boundary.js";
import { recordKeyReadRow } from "./keyread-census.js";
import { type CjsKeyedForEach, cjsKeyedForEachOf, cjsExportsGetterDefineOf, cjsExportAssignmentOf, cjsExportDiscardReason, cjsExportTargetLiteral, commaWholeExportRecordOf, isCjsJsFile, resolveImport, isCjsWholeExportAssign, isJsSourceFile, isModuleExportsAccess, locOf, requireSpecOf, topLevelJsStatementOf } from "../program.js";
import { cjsExportRecordOf, cjsExportRecordField, cjsExportRecordWrite, isBareExportsAccess } from "./cjs-export-record.js";
import { COMPOUND_ASSIGN_OPS, CompoundOp, STR_METHODS, UNSUPPORTED_STMT, isStdlibMember, sideEffectFreeOptionValue, stdlibGlobalAliasDecl, stdlibBufferVarAliasDecl, stdlibGlobalNameOf } from "./surfaces.js";
import { builtinFnValueDeclType, timerGlobalDeclType } from "./lower-fnvalue.js";
import { requestInitWriteFence } from "./lower-fetch.js";
import { lowerWrtcWrite } from "./lower-wrtc.js";
import { isProvenanceSourceFile } from "../provenance-registry.js";
import { ambientUndefVarRootOf, lowerImportEquals, nsUndefRead, nsWritableTarget, trapDeclRootOf } from "./lower-namespaces.js";
import { expandoWritableTarget, lowerExpandoAssignStmt } from "./lower-expando.js";
import { bufferSpeciesAliasDecl, ForOfIterProjection, lowerForOfArrayIter, lowerForOfMap, lowerForOfUnionContainer, lowerForOfSearchParams, lowerForOfSet, objectIterOverIndexShape, strCharsCall, lowerNpmStaticSafeIndexRead } from "./lower-containers.js";
import { jsLetWidened, jsWidenedCallBinding, bindingContextualGenericFnNodeOf, bindingGenericFnAliasInfoOf, bindingGenericFnInfoOf, bindingGenericFnNodeOf, deadUnmappableBinding, implicitLocalFnInfoOf, implicitLocalFnNodeOf, islandRestFunctionLiteral, nullishExprUnitOf, nullishGenericBindingUnitOf, recordKeysArrayCall, hasOwnPropertyAliasDecl } from "./lower-calls.js";
import { isMixinFnBinding, mixinResultBindingClassOf } from "./lower-mixins.js";
import type { ClassInfo, ClassIteratorInfo } from "./lower-classes.js";
import { prototypeInstallerSteps, bindingHoldsItsInitializer, genericIfaceBindingKeepsClass, isProvenPrefixTruncation, staticBagWrite, superReturnStmt, lowerSuperFlagStatement } from "./lower-classes.js";
import { lowerStreamUnderscoreAssign, streamClassAliasDecl, streamSidesOf } from "./lower-stream.js";
import { lowerEventPropertyAssignment } from "./lower-event.js";
import { lowerHttpResPropertyAssignment, lowerServerCloseOverrideAssignment, lowerServerTimeoutPropertyAssignment } from "./lower-server.js";
import { namespaceConditionalOf } from "./lower-nsvalue.js";
import { builtinMemberRequireDecl, builtinNamespaceCastAliasOf, builtinNamespaceDestructureModuleOf, createRequireBindingDecl, createRequireCalleeFileOf, createRequireNamespaceDecl, nodeRequireArgumentError, requireFnValueDeclType } from "./lower-builtins.js";
import { lowerEnumDeclaration } from "./lower-enums.js";
import { dynSourceSpelling, lowerDynPattern, type DynSource } from "./lower-dyn-destructure.js";
import { dynReplaceOf, liveDynReplaceStmt, liveCompoundStmtOf, liveExportsOf, liveKeyOf, liveRecvBagOf, liveTableStmt, liveWriteBagOf, dynValueOf, orphanTableWriteOf, liveAccessorTargetOf, liveDefinePropOf, liveBagRef } from "./cjs-live-exports.js";
import { cjsExportsBagOf, cjsModExpOf, cjsMemberOnlyInFunctions, ctorObjectGlobalValue, webCryptoGlobalDestructure, dynAssertionReceiver, errorExpandoReceiver, errorRefinementMember, lowerObjectAssignErrorStatement, lowerUndeclaredMemberWrite, isDynSafeReadWidth, isImmutablePrimitiveWidth, refuseUnloweredWebCryptoPattern, refuseUnloweredWebCryptoAssign, refuseWebCryptoIntrospection } from "./lower-exprs.js";
import { detachedThisWriteFirst, hoistDetachedWriteRhs, keyedAccessOverIndexSignature, localTakesWidenedKeyedRead, narrowBridgeUnion, seqExprSafeStmt, unionFieldReadAt, unitArmsOf, cjsExportAccessorWriteStmt, cjsExportSetterWrite } from "./lower-exprs.js";
import { abstractPropertyDeclOf, aliasTypeofNarrows, checkedJsNumber, compoundCombine, unionNumericCompoundRead, writeTypeOf, fnOwnCounters, fnOwnPropBox, fnOwnRoutableKey, fnOwnWhy, isMatchSliceType, lowerGroupsProjection, matchResultNamedGroupsOf, probeLower, pureReemittable, symbolFieldInfo, tonumWhy } from "./lower-exprs.js";
import { UNSUPPORTED, checkerPanicDiag, isCheckerPanic, requiresDynamicDiag } from "../../diagnostics/diagnostic.js";
import { esOwnKeyOrder, isUnitOnlyBoundTsType, isUnitOnlyTsType, unitOnlyUnion, undefSlotWiden, isNodeConnectOptionsValue } from "../types.js";
import { canonicalBuiltinModule, isRelativeSpecifier } from "../shared.js";
import { probeNodeRequireRefusal } from "../npm.js";
import { lowerAbsentElement, lowerAbsentGlobal, lowerAbsentLocal } from "./lower-absent.js";
import { deadBranchSkippable, relativeRequireRefusal, statementAlwaysThrowsOnRequire } from "../require-throws.js";
import { refusalMessage } from "./lower-requirestack.js";
import { refuseWebCryptoFlowsAt } from "./lower-webcrypto-fence.js";
import { isStringCallAliasDecl } from "./lower-builtins.js";
import { isProvenInertStatement } from "./lower-stream-inert.js";

/** `const X = /* @__PURE__ *\/ makeX()` at a module's top level: every
 * declarator initialized by a call (or `new`) carrying the bundler PURE
 * annotation in its leading trivia — the shape --provenance-sources may
 * elide when the whole statement fences (see the catch path below). */
function pureAnnotatedDeadConst(stmt: ts.Statement, sf: ts.SourceFile): boolean {
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return false;
  if ((stmt.declarationList.flags & ts.NodeFlags.Const) === 0) return false;
  const decls = stmt.declarationList.declarations;
  if (decls.length === 0) return false;
  return decls.every((d) => {
    let init = d.initializer;
    if (init === undefined) return false;
    const trivia = sf.text.slice(init.pos, init.getStart(sf));
    if (!trivia.includes("@__PURE__") && !trivia.includes("#__PURE__")) return false;
    // `as` casts are type-world wrappers (`(() => {...})() as unknown as
    // { new (): any }` — cookie's NullObject shape); the runtime
    // expression under them decides.
    while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init)) init = init.expression;
    return ts.isCallExpression(init) || ts.isNewExpression(init);
  });
}

/** --provenance-sources: true when `decl` is a declarator of a
 * pureAnnotatedDeadConst statement in a FETCHED SOURCE module whose
 * declared type has no static mapping — the declaration ELIDES: no
 * global registers, no code emits, no build diagnostic. The `@__PURE__`
 * annotation is the author's own declaration that dropping the unused
 * initializer is safe (the bundler contract — tree-shaken dists of these
 * packages genuinely ship without it), and a REACHED use of the binding
 * still fails the build through its per-site fence (no storage exists to
 * resolve to), so only genuinely-unused bindings ride this. Third-party
 * fetched source only: the program's own TypeScript keeps its compile
 * fences. The type probe's diagnostics roll back — elision must not leak
 * them onto the build — and the elision records ONCE (by position) into
 * provenanceElided for the coverage report's provenance section. Both
 * collectGlobals and lowerVarDecl gate on this, BEFORE the mixin/alias
 * probes that would otherwise claim (and diagnose) the call-initializer
 * shape. */
export function provenanceElidedConstDecl(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  const sf = decl.getSourceFile();
  if (!isProvenanceSourceFile(sf.fileName)) return false;
  const stmt = decl.parent.parent;
  if (!ts.isVariableStatement(stmt) || !pureAnnotatedDeadConst(stmt, sf)) return false;
  const diagsBefore = L.diags.length;
  let mapped = false;
  try {
    for (const nameNode of boundIdentifiersOf(decl.name)) {
      if (L.mapTypeOf(L.typeOf(nameNode)) !== null) {
        mapped = true;
        break;
      }
    }
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
  }
  L.diags.length = diagsBefore;
  if (mapped) return false;
  const loc = locOf(decl);
  if (!L.provenanceElided.some((d) => d.loc.file === loc.file && d.loc.start === loc.start)) {
    const name = ts.isIdentifier(decl.name) ? `'${decl.name.text}'` : "a destructured";
    L.provenanceElided.push({
      code: "SC2001",
      message: `the ${name} declaration is a '@__PURE__'-annotated const whose type has no static lowering — elided (the bundler contract licenses dropping the unused initializer); any reached use fences per site`,
      loc,
    });
  }
  return true;
}

/** An expression's comma-chain leaves, in evaluation order (just the
   * expression itself when it is not a chain). Mirrors lowerExprStatement
   * exactly: parentheses are transparent, and a comma recurses into both
   * operands. `((a, b), c)` therefore yields [a, b, c] — the identical leaf
   * sequence, visited by the identical call, that the unsplit lowering
   * already produces as block{block{a,b},c}. */
  function commaLeaves(expr: ts.Expression): ts.Expression[] {
    const leaves: ts.Expression[] = [];
    const walk = (e: ts.Expression): void => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
        walk(e.left);
        walk(e.right);
        return;
      }
      leaves.push(e);
    };
    walk(expr);
    return leaves;
  }


/** Lowers statements, one poison catch per statement so one unsupported
   * construct doesn't hide the rest of the file's diagnostics. A single
   * source statement may expand to several IR statements (multi-declaration
   * `let a = 1, b = a + 1;`) but is counted once. A poisoned statement's
   * diagnostics stay on the build: nothing here turns a refusal into a
   * runtime throw. */
  export function lowerStmts(L: Lowerer, stmts: readonly ts.Statement[]): IrStmt[] {
    const out: IrStmt[] = [];
    const sf = stmts[0]?.getSourceFile();
    // Register this list as open for the forward-capture machinery: a
    // nested function lowering mid-list may pre-declare a LATER const of
    // this list as a TDZ box (predeclareForwardCapture), pushing the
    // scope-entry varDecl into `out` before the current statement's IR.
    const entry = {
      stmts,
      index: 0,
      ctx: L.ctx,
      frame: L.scopes[L.scopes.length - 1]!,
      out,
    };
    L.activeStmtLists.push(entry);
    try {
      for (let i = 0; i < stmts.length; i++) {
        const stmt = stmts[i]!;
        entry.index = i;
        if (!L.suppressStats) {
          L.stats.statementsTotal++;
          if (sf !== undefined) L.bumpFileStat(sf.fileName, "total");
        }
        const sink = L.diagSink ?? L.diags;
        const mark = sink.length;
        try {
          const lowered = L.lowerStmt(stmt);
          // The lib-boundary chokepoint (lib-boundary.ts): checked-dynamic
          // arguments that reached builtin-call slots without the checked
          // coercion get their dynCheck here, and the uncoercible ones are
          // refused inside this statement's poison window.
          if (lowered) enforceLibBoundary(L, lowered);
          if (Array.isArray(lowered)) out.push(...lowered);
          else if (lowered) out.push(lowered);
          // Island accounting (--dynamic coverage): a statement that lowered
          // but carries island constructs compiles DYNAMICALLY — its work
          // runs in the embedded engine, and the report says so instead of
          // counting it as static.
          if (!L.suppressStats && lowered && stmtUsesIsland(lowered)) {
            L.stats.statementsIsland++;
            if (sf !== undefined) L.bumpFileStat(sf.fileName, "island");
          }
          // `const bufferUtil = require('bufferutil')` of a package nothing
          // installed is Node's MODULE_NOT_FOUND at that statement: the rest
          // of the block never runs (ws's optional-dependency try body,
          // whose `module.exports.mask = function ...` assignments follow).
          // They are not lowered, unless one declares something that hoists
          // out of the block.
          if (i < stmts.length - 1 && statementAlwaysThrowsOnRequire(L.requireThrowCtx, stmt) && stmts.slice(i + 1).every(deadBranchSkippable)) break;
          // Statements after one that ALWAYS exits (a return/throw, or a branch
          // whose test folded to a constant and whose live arm exits) never run:
          // they are not lowered, so a construct this compiler has no lowering for
          // in a path Node cannot reach (pg's Cloudflare probe after
          // `if (typeof navigator.userAgent === 'string') return ...`) is not a
          // build error. Only when nothing after it hoists out of the list (a
          // function declaration or a `var`), the same rule as the require case.
          if (i < stmts.length - 1 && lowered && irAlwaysExits(lowered) && stmts.slice(i + 1).every(deadBranchSkippable)) break;
        } catch (e) {
          // A Go panic inside tsgo, surfaced by the sync channel as a
          // thrown Error (server intact — the prefetch fence's finding):
          // an upstream checker bug reached through this statement's
          // queries. It poisons the statement under a source-anchored
          // diagnostic — never a crashed CLI.
          if (isCheckerPanic(e)) {
            L.pushDiag(checkerPanicDiag(e.message.split("\n", 1)[0]!, locOf(stmt)));
          } else if (!(e instanceof PoisonError)) {
            throw e;
          }
          if (process.env["SCRIPTC_POISON_WHY"] !== undefined && sf !== undefined) {
            const pw = ts.getLineAndCharacterOfPosition(sf, stmt.getStart(sf));
            console.error(
              `[poison] ${L.reachable === null ? "disco" : "emit"} ${sf.fileName}:${pw.line + 1}`,
            );
          }
          if (!L.suppressStats) {
            L.stats.statementsFailed++;
            if (sf !== undefined) L.bumpFileStat(sf.fileName, "failed");
          }
          L.noteBlockedBindings(stmt);
          L.noteDroppedStatement(locOf(stmt), (L.diagSink ?? L.diags).slice(mark));
        }
      }
    } finally {
      L.activeStmtLists.pop();
    }
    return out;
  }

/** The TDZ kinds: pointer-backed representations, where the box's empty
   * NULL slot IS the not-yet-initialized sentinel — plus the scalars
   * (f64/bool), whose TDZ boxes store a one-element ARRAY cell so the
   * empty-slot sentinel still works (a scalar slot has no spare state:
   * every bit pattern is a legal value — the setTimeout-handle shape,
   * `clearTimeout(timer)` captured above `const timer = setTimeout(...)`).
   * dyn/caught/jsval keep their existing capture fences. Unit-only types
   * never carry a useful forward capture. */
  const TDZ_KINDS = new Set<IrType["kind"]>([
    "func", "string", "array", "record", "object", "union", "map", "set", "regex", "bytes",
    "f64", "bool",
    // The runtime HANDLE kinds — heap, refcounted, pointer-backed like
    // `object`, so the box's NULL sentinel works unchanged. The canonical
    // shape is the const's own initializer capturing the const:
    // `const server = http.createServer(h).listen(0, done)` with `done`
    // reading `server` — a TDZ read until the assign completes, JS exactly.
    "child", "childStream", "netServer", "netSocket", "dgramSocket", "testCtx",
    "httpReq", "httpRes", "httpClientReq",
    // The h2 handles — `const client = http2.connect(url, mustCall(() =>
    // ...client...))` is the suite's canonical self-capturing const.
    "http2Session", "http2Stream",
    // A PROMISE: heap, refcounted, pointer-backed like the handles above,
    // so the NULL sentinel works unchanged. The self-deregistering shape
    // is the canonical one — `const p = work().finally(() => { if (cur ===
    // p) cur = null })`, where the reaction reads the const it is part of
    // initializing, and the read is a TDZ read until the assign completes
    // exactly as in JS.
    "promise",
  ]);

/** True when `id` sits in a WRITE position: an assignment target (through
   * destructuring layers), a ++/-- operand, or a for-in/of cursor. */
  function isWritePosition(id: ts.Identifier): boolean {
    let n: ts.Node = id;
    for (;;) {
      const p: ts.Node | undefined = n.parent;
      if (!p) return false;
      if (ts.isBinaryExpression(p)) {
        const k = p.operatorToken.kind;
        return p.left === n && k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
      }
      if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) {
        return (
          (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken) &&
          p.operand === n
        );
      }
      if (ts.isForInStatement(p) || ts.isForOfStatement(p)) return p.initializer === n;
      if (
        ts.isParenthesizedExpression(p) || ts.isArrayLiteralExpression(p) ||
        ts.isObjectLiteralExpression(p) || ts.isSpreadElement(p) ||
        ts.isSpreadAssignment(p) || ts.isShorthandPropertyAssignment(p) ||
        (ts.isPropertyAssignment(p) && p.initializer === n)
      ) {
        n = p;
        continue;
      }
      return false;
    }
  }

/** Any write to `symbol` written ABOVE `decl` — the dead-zone write a TDZ
   * box cannot model (JS throws; the box would just fill). Scans the
   * declaration's own enclosing function body (or source file), which is
   * the whole of the binding's scope, and only on the rare predeclare
   * path. Conservative by position: a write above the declaration is
   * refused even when it could only ever run later. */
  function writeBeforeDecl(L: Lowerer, symbol: ts.Symbol, decl: ts.VariableDeclaration): boolean {
    let scope: ts.Node = decl;
    while (scope.parent && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope) && !ts.isClassStaticBlockDeclaration(scope)) {
      scope = scope.parent;
    }
    const name = decl.name as ts.Identifier;
    const limit = decl.getStart(decl.getSourceFile());
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found) return;
      // A subtree that begins below the declaration holds no earlier write.
      if (n !== scope && n.getStart(n.getSourceFile()) >= limit) return;
      if (ts.isIdentifier(n) && n.text === name.text && isWritePosition(n)) {
        if (L.checker.getSymbolAtLocation(n) === symbol) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(scope);
    return found;
  }

/** The hoisted-handler shape: a function declared BEFORE a const it
   * captures, in the same (or an enclosing) statement list —
   *
   *   const cleanup = () => { process.removeListener("SIGINT", onSigInt); };
   *   const onSigInt = () => handleSignal("SIGINT");
   *
   * JS hoists the BINDING to scope entry (TDZ) and initializes it at the
   * declaration; a read before initialization throws ReferenceError. Model
   * exactly that: when a reference fails to resolve anywhere on the
   * function stack, look for its declaration LATER in an open statement
   * list — a const with an initializer, pointer-backed type — and
   * pre-declare it there as a TDZ box (varDecl init:null, boxed, tdz),
   * registered in the list's scope frame so resolution finds it and
   * threads captures normally. The source declaration later becomes the
   * initializing `assign` (lowerVarDecl consumes tdzPredeclared). Reads
   * test the box and throw Node's exact catchable ReferenceError while it
   * is empty.
   *
   * The `let x!: T` HALF — the same shape written the other way, when the
   * declaration cannot come first because its own initializer needs the
   * things declared in between:
   *
   *   const coord = makeCoordinator({ publish: (n) => dispatch.publish(n) });
   *   let dispatch!: Dispatch                 // the binding, no value yet
   *   dispatch = new Dispatch({ coord })      // ...and the value
   *
   * The binding hoists to scope entry exactly as a const does, so the box
   * and its ReferenceError are unchanged; only two things differ. The box
   * is MUTABLE (a `let` may be written more than once, and the write at the
   * assignment is an ordinary `assign` into the shared box). And the source
   * declaration has no initializer, so it is not the initializing write —
   * it emits nothing and leaves the box empty (lowerVarDecl's second
   * tdzPredeclared branch).
   *
   * Leaving it empty is where this differs from Node, in exactly one
   * window: `let x;` gives the binding `undefined`, so a read between the
   * DECLARATION and the assignment answers undefined in Node and throws
   * here. Two facts make that the right trade, and both are checked below
   * rather than assumed. The definite-assignment assertion IS the author's
   * statement that no read happens in that window — it exists only to
   * switch tsc's own definite-assignment analysis off, so nothing else
   * guards it either. And the binding's type must have no representation
   * for undefined (unassignedSlotInit answers null): those are precisely
   * the slots the CURRENT lowering of the same declaration leaves as a raw
   * NULL, where a read is a null dereference. A named, catchable throw is
   * strictly safer than that, and Node throws in that window too — one
   * statement later, on the member access. An undefined-armed type keeps
   * today's lowering, because there the undefined is representable and
   * answering it is exact.
   *
   * WRITES in the true dead zone (before the declaration) throw in JS and
   * would merely fill the box here, so any write positioned above the
   * declaration refuses the whole shape (writeBeforeDecl). A write BELOW it
   * cannot run in the dead zone: a closure written below the declaration
   * cannot be called above it. */
  export function predeclareForwardCapture(L: Lowerer, symbol: ts.Symbol): boolean {
    const decl = L.checker.valueDeclarationOf(symbol);
    // `const { socket } = ...` as well: a name of a flat pattern, filled by the pattern's own assignment (bindPatternTarget).
    const element = decl !== undefined && ts.isBindingElement(decl) && ts.isVariableDeclaration(decl.parent.parent) && decl.parent.parent.initializer !== undefined ? decl : null;
    const host = element === null ? decl : element.parent.parent;
    if (!decl || !host || !ts.isVariableDeclaration(host) || (element === null && (decl as ts.VariableDeclaration).name === undefined)) return false;
    const declName = element === null ? (decl as ts.VariableDeclaration).name : element.name;
    if (declName === undefined || !ts.isIdentifier(declName)) return false;
    const flags = ts.getCombinedNodeFlags(host);
    const isConst = (flags & ts.NodeFlags.Const) !== 0;
    // `let x!: T` with no initializer is the second admitted form; every
    // other initializer-less or non-block-scoped spelling stays out.
    const assertedLet =
      !isConst &&
      (flags & ts.NodeFlags.BlockScoped) !== 0 &&
      host.initializer === undefined &&
      (host as ts.VariableDeclaration).exclamationToken !== undefined;
    if (!assertedLet && (!isConst || !(host as ts.VariableDeclaration).initializer)) return false;
    if (element !== null && assertedLet) return false;
    if (L.tdzPredeclared.has(symbol)) return false; // defensive: never twice
    // MODULE-scope consts are pre-registered globals (collectGlobals):
    // references resolve through globalOf after the local search fails, so
    // a TDZ box here would SHADOW the global and never fill (the top-level
    // `const id = setInterval(cb)` self-capture — the global slot is the
    // binding). Function-scope declarations have no global; they predeclare.
    if (L.globalsBySymbol.has(symbol)) return false;
    const varStmt = (host as ts.VariableDeclaration).parent.parent;
    if (!ts.isVariableStatement(varStmt)) return false; // for-initializers stay out
    for (let i = L.activeStmtLists.length - 1; i >= 0; i--) {
      const entry = L.activeStmtLists[i]!;
      const idx = entry.stmts.indexOf(varStmt);
      if (idx < 0) continue;
      // Not forward (already lowered — resolution would have found it) or
      // a direct same-function forward read (tsc's TS2448 rejects those;
      // only reads from NESTED functions belong here). The declaration
      // CURRENTLY lowering counts as forward too: a callback inside the
      // const's own initializer capturing the const (`const server =
      // createServer(h).listen(0, go)` with `go` reading `server`) is a
      // TDZ read until the initializing assign completes — JS exactly.
      if (idx < entry.index || entry.ctx === L.ctx) return false;
      let type = L.irTypeOf(declName);
      // A checked-dynamic CONST (JS infers `any` for a binding whose initializer reads the binding itself: `const p = work().then(() =>
      // p)`): once initialized it is never NULL (the dyn undefined is the immortal instance), so the empty-box sentinel is still the dead
      // zone. A `let x!: T` keeps the fence: a dyn slot there can legitimately hold the unassigned NULL.
      const dynConst = type.kind === "dyn" && isConst && !assertedLet;
      if (!(TDZ_KINDS.has(type.kind) || dynConst) || isUnitType(type)) return false;
      if (assertedLet) {
        // A slot with no representation for undefined is WIDENED to
        // `T | undefined` (bangWidens). The box stays EMPTY (NULL) until the
        // declaration statement runs, so a read in the true dead zone is
        // still Node's ReferenceError; the declaration then writes the
        // undefined arm (lowerVarDecl), so a read between the declaration
        // and the assignment answers undefined, exactly as Node does.
        const widened = L.bangWidens(decl as ts.VariableDeclaration, type, locOf(decl));
        if (widened !== null) {
          type = widened;
        } else if (L.unassignedSlotInit(type, locOf(decl)) !== null) {
          return false;
        }
        // A write above the declaration would be a ReferenceError in JS and
        // a silent fill here.
        if (writeBeforeDecl(L, symbol, decl as ts.VariableDeclaration)) return false;
      }
      const name = declName.text;
      const count = entry.ctx.localCounters.get(name) ?? 0;
      entry.ctx.localCounters.set(name, count + 1);
      const local: IrLocal = { id: `${name}.${count}`, name, type, mutable: assertedLet, boxed: true, tdz: true };
      if (assertedLet && process.env["SCRIPTC_BIND_WHY"]) {
        const dsf = decl.getSourceFile();
        const dl = ts.getLineAndCharacterOfPosition(dsf, decl.getStart(dsf)).line + 1;
        console.error(`BINDTDZLET ${name} ${dsf.fileName}:${dl} type=${type.kind}`);
      }
      entry.ctx.locals.push(local);
      entry.frame.set(symbol, local);
      entry.out.push({ kind: "varDecl", localId: local.id, init: null, loc: locOf(decl) });
      L.tdzPredeclared.set(symbol, local);
      return true;
    }
    return false;
  }

/** SCRIPTC_BIND_WHY=1 — one stderr line per identifier that reached the
   * "binding form with no lowering" fence, naming the DECLARATION form and
   * the first gate of predeclareForwardCapture that refused it. Measurement
   * only: without the variable nothing is written and no IR changes. */
  export function probeBindWhy(L: Lowerer, symbol: ts.Symbol | null, name: string, node: ts.Node): void {
    if (!process.env["SCRIPTC_BIND_WHY"]) return;
    const parts: string[] = [];
    const decl = symbol ? L.checker.valueDeclarationOf(symbol) : undefined;
    const sf = node.getSourceFile();
    const pos = ts.getLineAndCharacterOfPosition(sf, node.getStart(sf));
    parts.push(`BINDWHY ${name} ${sf.fileName}:${pos.line + 1}`);
    if (!symbol) { parts.push("sym=none"); console.error(parts.join(" ")); return; }
    if (!decl) { parts.push("decl=none"); console.error(parts.join(" ")); return; }
    parts.push(`decl=${ts.SyntaxKind[decl.kind]}`);
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) {
      console.error(parts.join(" "));
      return;
    }
    const flags = ts.getCombinedNodeFlags(decl);
    const kw = (flags & ts.NodeFlags.Const) !== 0 ? "const" : (flags & ts.NodeFlags.BlockScoped) !== 0 ? "let" : "var";
    const dsf = decl.getSourceFile();
    const dpos = ts.getLineAndCharacterOfPosition(dsf, decl.getStart(dsf));
    parts.push(`kw=${kw}`, `init=${decl.initializer ? "y" : "n"}`);
    parts.push(`bang=${decl.exclamationToken ? "y" : "n"}`);
    parts.push(`declAt=${dpos.line + 1}`);
    parts.push(`global=${L.globalsBySymbol.has(symbol) ? "y" : "n"}`);
    parts.push(`predeclared=${L.tdzPredeclared.has(symbol) ? "y" : "n"}`);
    const varStmt = decl.parent.parent;
    let where = "notInAnyOpenList";
    if (ts.isVariableStatement(varStmt)) {
      for (let i = L.activeStmtLists.length - 1; i >= 0; i--) {
        const entry = L.activeStmtLists[i]!;
        const idx = entry.stmts.indexOf(varStmt);
        if (idx < 0) continue;
        where = idx < entry.index ? "alreadyLowered" : entry.ctx === L.ctx ? "forwardSameCtx" : "forwardNestedCtx";
        break;
      }
    } else {
      where = "notAVariableStatement";
    }
    parts.push(`where=${where}`);
    try {
      const t = L.irTypeOf(decl.name);
      parts.push(`type=${t.kind}`, `tdzOk=${TDZ_KINDS.has(t.kind) && !isUnitType(t) ? "y" : "n"}`);
      // The two gates the `let x!: T` half adds, so a refusal there names
      // itself instead of looking like the const rule simply not matching.
      parts.push(`undefArm=${L.unassignedSlotInit(t, locOf(decl)) !== null ? "y" : "n"}`);
      parts.push(`writeBefore=${writeBeforeDecl(L, symbol, decl) ? "y" : "n"}`);
    } catch {
      parts.push("type=<throw>");
    }
    console.error(parts.join(" "));
  }

/** The FUNCTION-DECLARATION twin of predeclareForwardCapture: JS hoists a
   * nested `function f() {}` to scope entry — the binding is LIVE from the
   * first statement, so a reference lexically above the declaration in the
   * SAME function lowers the declaration eagerly at the reference (varDecl
   * pushed before the current statement's IR, registered in the list's
   * scope frame) and the statement loop skips the source statement when it
   * arrives (L.hoistedFnDecls). Same-function only: the declaration's own
   * lowering runs under the ctx that owns its statement list, and a
   * cross-function early capture would need lowering under a DIFFERENT
   * ctx than the one currently open — that shape keeps the honest fence. */
  export function predeclareForwardFnDecl(L: Lowerer, symbol: ts.Symbol): boolean {
    const decl = L.checker.valueDeclarationOf(symbol);
    if (!decl || !ts.isFunctionDeclaration(decl) || !decl.body || decl.typeParameters) return false;
    if (L.hoistedFnDecls.has(decl)) return false; // defensive: never twice
    for (let i = L.activeStmtLists.length - 1; i >= 0; i--) {
      const entry = L.activeStmtLists[i]!;
      const idx = entry.stmts.indexOf(decl);
      if (idx < 0) continue;
      // Not forward — already lowered; resolution would have found it.
      if (idx <= entry.index) return false;
      // The declaration may live in an ENCLOSING function's open list (a
      // sibling hoisted function calling a later one — mutual recursion):
      // lower it under the OWNER's lexical environment by truncating the
      // function stack to the owning ctx and its scope stack to the list's
      // frame, so the local declares in the right scope and the body's
      // captures thread from the right parents. Both stacks restore
      // afterwards; the reference that triggered this then resolves the
      // fresh local and threads its own captures normally.
      const depth = L.fnStack.indexOf(entry.ctx);
      const frameIdx = entry.ctx.scopes.indexOf(entry.frame);
      if (depth < 0 || frameIdx < 0) return false;
      L.hoistedFnDecls.add(decl);
      // A declaration being lowered right now (one whose body reached forward to this one) has its local declared but its varDecl is
      // pushed only after the body: a closure of the forward declaration that captures it (mutual recursion) would capture a box that does not
      // exist yet. Give that local its box at scope entry, the declaration then assigns into it.
      // That declaration may itself be a forward-hoisted one (reached from an earlier statement), so every in-flight declaration of this list
      // counts, not only the statement at the loop's index.
      for (const [inFlight, pending] of L.fnDeclInFlight) {
        if (!entry.stmts.includes(inFlight) || L.fnDeclPredeclared.has(pending)) continue;
        pending.boxed = true;
        pending.tdz = true;
        L.fnDeclPredeclared.add(pending);
        entry.out.push({ kind: "varDecl", localId: pending.id, init: null, loc: locOf(inFlight) });
      }
      const fnTail = L.fnStack.splice(depth + 1);
      const scopeTail = entry.ctx.scopes.splice(frameIdx + 1);
      try {
        entry.out.push(L.lowerNestedFunctionDecl(decl));
      } catch (e) {
        L.hoistedFnDecls.delete(decl);
        throw e;
      } finally {
        entry.ctx.scopes.push(...scopeTail);
        L.fnStack.push(...fnTail);
      }
      return true;
    }
    return false;
  }

/** True when `decl` (a variable declaration or a pattern name inside one)
   * was declared with `var` — no const/let/using flag anywhere on its
   * binding chain. */
  export function isVarDeclared(decl: ts.Node): boolean {
    return (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.BlockScoped) === 0;
  }

/** Shared-field WRITE `r.f = v` on a UNION receiver: every arm is a class
   * or record that owns the field at ONE IR type. The receiver and the value
   * evaluate once (receiver first, as JS does), then the runtime tag picks
   * the arm whose slot is written. Null when any arm cannot take the write
   * (the caller's fences stand). */
  function lowerUnionFieldWrite(L: Lowerer, expr: ts.BinaryExpression, left: ts.PropertyAccessExpression): IrStmt | null {
    if (left.questionDotToken) return null;
    const recvT = L.mapTypeOf(L.typeOf(left.expression));
    if (recvT?.kind !== "union") return null;
    const field = left.name.text;
    const loc = locOf(expr);
    const probe = probeLower(L, left.expression);
    if (!probe || probe.type.kind !== "union") return null;
    const def = L.unions.get(probe.type.unionId);
    if (!def) return null;
    let common: IrType | null = null;
    for (const arm of def.arms) {
      let ft: IrType | undefined;
      if (arm.kind === "record") ft = L.shapes.get(arm.shapeId)?.fields.find((f) => f.name === field)?.type;
      else if (arm.kind === "object") ft = L.classes.get(arm.className)?.fields.get(field);
      if (!ft || ft.kind === "void" || (common && !typeEquals(common, ft))) return null;
      common = ft;
    }
    if (!common) return null;
    const recv = L.lowerExpr(left.expression);
    if (recv.type.kind !== "union" || recv.type.unionId !== probe.type.unionId) return null;
    // The property-write destination for recordKeyReadAtUndefinedArm (see lowerAssignment's field branch): an absent index-signature read
    // stored into an undefined-armed field is undefined, not an abort.
    let value: IrExpr;
    if (
      common.kind === "union" && (ts.isPropertyAccessExpression(expr.right) || ts.isElementAccessExpression(expr.right)) &&
      expr.right.questionDotToken === undefined && probeLower(L, expr.right)?.kind === "recordKeyGet"
    ) {
      const raw = L.lowerExpr(expr.right);
      value = L.recordKeyReadAtUndefinedArm(raw, common) ?? L.coerceInto(expr.right, raw, common);
    } else {
      value = L.lowerExprExpecting(expr.right, common);
    }
    const out: IrStmt[] = [];
    const utmp = L.declareHiddenLocal("%uwU", recv.type);
    out.push({ kind: "varDecl", localId: utmp.id, init: recv, loc });
    const vtmp = L.declareHiddenLocal("%uwV", common);
    out.push({ kind: "varDecl", localId: vtmp.id, init: value, loc });
    const uref: IrExpr = { kind: "varRef", localId: utmp.id, type: recv.type, loc };
    const vref: IrExpr = { kind: "varRef", localId: vtmp.id, type: common, loc };
    let chain: IrStmt[] | null = null;
    for (let i = def.arms.length - 1; i >= 0; i--) {
      const arm = def.arms[i]!;
      const narrowed: IrExpr = { kind: "unionNarrow", unionId: recv.type.unionId, tag: i, value: uref, type: arm, loc };
      const write: IrStmt =
        arm.kind === "record"
          ? { kind: "recordSet", obj: narrowed, shapeId: arm.shapeId, field, value: vref, loc }
          : { kind: "fieldSet", obj: narrowed, className: (arm as { className: string }).className, field, value: vref, loc };
      const cond: IrExpr = { kind: "unionIsTag", unionId: recv.type.unionId, tag: i, negated: false, value: uref, type: BOOL, loc };
      chain = [{ kind: "if", cond, then: [write], else_: chain, loc }];
    }
    out.push(...(chain ?? []));
    return { kind: "block", body: out, loc };
  }

/** Does the scope write a member through this binding — `x.p = v`,
   * `x[k] = v`, `x.p += v`, `x.p++`, `delete x.p` — where the binding is a
   * checker-`any` declaration initialized with an object literal? */
  function anyObjectLiteralIsWrittenThrough(L: Lowerer, decl: ts.VariableDeclaration): boolean {
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return false;
    if ((L.typeOf(decl.name).flags & ts.TypeFlags.Any) === 0) return false;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isObjectLiteralExpression(init)) return false;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) return false;
    let scope: ts.Node = decl.parent;
    while (scope.parent && !ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isModuleBlock(scope)) scope = scope.parent;
    let found = false;
    const isAssignOp = (k: ts.SyntaxKind): boolean =>
      k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(n) && n !== decl.name && L.checker.getSymbolAtLocation(n) === sym) {
        const p = n.parent;
        if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n) {
          const gp = p.parent;
          if (
            (ts.isBinaryExpression(gp) && gp.left === p && isAssignOp(gp.operatorToken.kind)) ||
            ((ts.isPrefixUnaryExpression(gp) || ts.isPostfixUnaryExpression(gp)) &&
              (gp.operator === ts.SyntaxKind.PlusPlusToken || gp.operator === ts.SyntaxKind.MinusMinusToken)) ||
            ts.isDeleteExpression(gp)
          ) {
            found = true;
            return;
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    return found;
  }

/** The VariableDeclaration hosting a binding name (walking out of any
   * enclosing binding patterns), or null when the name belongs to some
   * other declaration form — a parameter pattern, a catch binding. */
  function hostVariableDeclarationOf(name: ts.Identifier): ts.VariableDeclaration | null {
    let n: ts.Node = name.parent;
    while (ts.isBindingElement(n) || ts.isArrayBindingPattern(n) || ts.isObjectBindingPattern(n)) {
      n = n.parent;
    }
    return ts.isVariableDeclaration(n) ? n : null;
  }

/** A JS binding whose INITIALIZER is the empty object literal — the
   * EVOLVING-object idiom (`var e = {}; e[0] = "A"`, protobufjs's
   * enum-table factory). tsc's JS expando inference synthesizes the
   * properties of that literal's type from assignments made LATER, so the
   * checker answers a record naming fields the value does not have when
   * the declaration runs. A static struct materializes every declared
   * field at birth — `console.log(e)` before the first write would print
   * them, where Node prints `{}` — and the initializer's own zero-field
   * literal cannot even fill the slot (the width-coercion fence). The
   * value IS an object that grows its own keys in insertion order, which
   * is what the checked-dynamic tree is; the un-evolved `{}` already
   * takes that route for the same reason (tsc admits any later assignment
   * to it), and this is the same declaration with the assignments
   * happening to be visible. */
  export function jsEvolvingObjectLiteralInit(decl: ts.VariableDeclaration | null | undefined): boolean {
    if (!decl || decl.initializer === undefined) return false;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isObjectLiteralExpression(init)) return false;
    return init.properties.length === 0 || emptyArrayMemberRewritten(decl, init);
  }

  /** A JS `const log = []` the program only pushes into and hands, whole, to parameters declared `T[]` (`/** @param {string[]} log *\/`): the value
   * crosses into those parameters BY REFERENCE in JS, so a checked-dynamic array (a different representation from the typed one) would be copied
   * at the first crossing and every later push would land in the copy. Where every use is a member access, an index, or such an argument, and all the
   * argument slots agree on ONE mappable element type that every push fits, the binding takes that typed array instead. Null (the caller keeps the
   * checked-dynamic story) when any use is something else, the slots disagree, or a push does not fit. */
  export function evolvingArrayTypedSlot(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
    if (!ts.isIdentifier(decl.name)) return null;
    const symbol = L.checker.getSymbolAtLocation(decl.name);
    if (!symbol) return null;
    let scope: ts.Node = decl.parent;
    while (scope.parent !== undefined && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    let slot: ts.Type | undefined;
    const pushes: ts.Expression[] = [];
    let ok = true;
    const visit = (n: ts.Node): void => {
      if (!ok) return;
      if (ts.isIdentifier(n) && n !== decl.name && n.text === decl.name.getText() && L.checker.getSymbolAtLocation(n) === symbol) {
        const parent = n.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === n) {
          const call = parent.parent;
          if (parent.name.text === "push" && ts.isCallExpression(call) && call.expression === parent) {
            for (const a of call.arguments) {
              if (ts.isSpreadElement(a)) { ok = false; return; }
              pushes.push(a);
            }
          }
        } else if (ts.isElementAccessExpression(parent) && parent.expression === n) {
          // an index read/write rides the typed array
        } else if (ts.isCallExpression(parent) && parent.arguments.includes(n as ts.Expression) && parent.expression !== n) {
          const ctx = L.checker.getContextualType(n);
          if (!ctx || !L.checker.isArrayType(ctx)) { ok = false; return; }
          if (slot === undefined) slot = ctx;
          else if (L.checker.typeToString(slot) !== L.checker.typeToString(ctx)) { ok = false; return; }
        } else { ok = false; return; }
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    if (!ok || slot === undefined) return null;
    const mapped = L.mapTypeOf(slot);
    if (mapped === null || mapped.kind !== "array") return null;
    const elem = L.checker.getTypeArguments(slot as ts.TypeReference)[0];
    if (elem === undefined) return null;
    for (const a of pushes) if (!L.checker.isTypeAssignableTo(L.typeOf(a), elem)) return null;
    return mapped;
  }

  /** `const output = []; output.push(`${a}`)` in TypeScript: the declaration name answers never[], and a number[] slot would be made of it. The element
   * type is the one the checker's evolving-array analysis spells at a later reference that is not itself a write. */
  function evolvedArraySlot(L: Lowerer, decl: ts.VariableDeclaration, seen?: { type?: ts.Type }): IrType | null {
    if (!ts.isIdentifier(decl.name) || isJsSourceFile(decl.getSourceFile()) || decl.type !== undefined) return null;
    const init = decl.initializer;
    if (init === undefined || !ts.isArrayLiteralExpression(init) || init.elements.length !== 0) return null;
    const own = L.typeOf(decl.name);
    if (!L.checker.isArrayType(own)) return null;
    const ownElem = L.checker.getTypeArguments(own as ts.TypeReference)[0];
    if (ownElem === undefined || (ownElem.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) === 0) return null;
    const symbol = L.checker.getSymbolAtLocation(decl.name);
    if (!symbol) return null;
    let scope: ts.Node = decl.parent;
    while (scope.parent !== undefined && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    const name = decl.name.text;
    let evolved: ts.Type | null = null;
    const visit = (n: ts.Node): void => {
      if (evolved !== null) return;
      if (ts.isIdentifier(n) && n !== decl.name && n.text === name && L.checker.getSymbolAtLocation(n) === symbol) {
        const use = n.parent;
        // `x.push(..)` and `x[i] = ..` are the evolution itself; the checker types the receiver there as the array so far.
        if (ts.isPropertyAccessExpression(use) && use.expression === n && (use.name.text === "push" || use.name.text === "unshift")) return;
        if (ts.isElementAccessExpression(use) && use.expression === n && ts.isBinaryExpression(use.parent) && use.parent.left === use) return;
        const t = L.typeOf(n);
        const elem = L.checker.isArrayType(t) ? L.checker.getTypeArguments(t as ts.TypeReference)[0] : undefined;
        if (elem !== undefined && (elem.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) === 0) evolved = t;
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    if (evolved === null) return null;
    if (seen) seen.type = evolved;
    const mapped = L.mapTypeOf(evolved);
    return mapped?.kind === "array" ? mapped : null;
  }

  /** The same rule for a TypeScript `const a = []` at FILE scope, which held a checked-dynamic array while its function-local twin held a `T[]`.
   * Only where every value pushed or stored fits the evolved element type: a program that goes on to mix types keeps the checked-dynamic slot. */
  export function fileEvolvedArraySlot(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0 || !ts.isIdentifier(decl.name)) return null;
    const seen: { type?: ts.Type } = {};
    const slot = evolvedArraySlot(L, decl, seen);
    if (slot === null) return null;
    const elem = L.checker.getTypeArguments(seen.type as ts.TypeReference)[0];
    const symbol = L.checker.getSymbolAtLocation(decl.name);
    if (elem === undefined || !symbol) return null;
    const name = decl.name.text;
    let fits = true;
    const check = (value: ts.Expression): void => {
      if (ts.isSpreadElement(value) || !L.checker.isTypeAssignableTo(L.typeOf(value), elem)) fits = false;
    };
    const visit = (n: ts.Node): void => {
      if (!fits) return;
      if (ts.isIdentifier(n) && n !== decl.name && n.text === name && L.checker.getSymbolAtLocation(n) === symbol) {
        const use = n.parent;
        if (ts.isPropertyAccessExpression(use) && use.expression === n && (use.name.text === "push" || use.name.text === "unshift")) {
          if (ts.isCallExpression(use.parent) && use.parent.expression === use) for (const a of use.parent.arguments) check(a);
        } else if (ts.isElementAccessExpression(use) && use.expression === n && ts.isBinaryExpression(use.parent) && use.parent.left === use) {
          if (use.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) check(use.parent.right);
        } else if (!ts.isPropertyAccessExpression(use) && !ts.isElementAccessExpression(use)) {
          // The whole array handed to an `any` or `unknown` place is boxed, and a typed one boxes as a copy.
          const into = L.checker.getContextualType(n);
          if (into !== undefined && (into.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) fits = false;
        }
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(decl.getSourceFile());
    return fits ? slot : null;
  }

/** `const [a, b] = cond ? find(tags) : []`: the empty arm binds undefined to every name, so no value of the checker's `[...] | []` union is
 * built (mapping that union over a mapped tuple also crashes tsgo). The filled arm evaluates only when the condition holds. Null for every other shape. */
function conditionalTupleDestructure(L: Lowerer, decl: ts.VariableDeclaration): IrStmt[] | null {
  const pattern = decl.name;
  if (!ts.isArrayBindingPattern(pattern) || decl.initializer === undefined) return null;
  const unwrap = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return e;
  };
  const cond = unwrap(decl.initializer);
  if (!ts.isConditionalExpression(cond)) return null;
  const emptyArm = (e: ts.Expression): boolean => {
    const x = unwrap(e);
    return ts.isArrayLiteralExpression(x) && x.elements.length === 0;
  };
  const whenEmpty = emptyArm(cond.whenFalse);
  if (whenEmpty === emptyArm(cond.whenTrue)) return null;
  const filled = whenEmpty ? cond.whenTrue : cond.whenFalse;
  const names: (ts.Identifier | null)[] = [];
  for (const el of pattern.elements) {
    if (el.name === undefined) { names.push(null); continue; }
    if (!ts.isIdentifier(el.name) || el.dotDotDotToken !== undefined || el.initializer !== undefined) return null;
    names.push(el.name);
  }
  const filledT = L.mapTypeOf(L.typeOf(filled));
  const shape = filledT?.kind === "record" ? L.shapes.get(filledT.shapeId) : undefined;
  if (filledT?.kind !== "array" && !(filledT?.kind === "record" && shape?.tuple)) return null;
  const slots: ({ name: ts.Identifier; index: number; type: IrType } | null)[] = [];
  for (const [index, name] of names.entries()) {
    if (name === null) continue;
    const type = L.mapTypeOf(L.typeOf(name));
    if (type?.kind !== "union" || !L.unions.get(type.unionId)?.arms.some((a) => a.kind === "undefinedT")) return null;
    slots.push({ name, index, type });
  }
  const loc = locOf(decl);
  const out: IrStmt[] = [];
  const test = L.lowerCondition(cond.condition);
  const undefinedFor = (type: IrType): IrExpr => L.coerceToExpected({ kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type);
  const locals = slots.map((slot) => {
    const local = L.declareLocal(slot!.name, slot!.name.text, slot!.type, true);
    out.push({ kind: "varDecl", localId: local.id, init: undefinedFor(slot!.type), loc });
    return local;
  });
  const value = L.lowerExprExpecting(filled, filledT);
  const held = L.declareHiddenLocal("%tuple", filledT);
  const heldRef: IrExpr = { kind: "varRef", localId: held.id, type: filledT, loc };
  const taken: IrStmt[] = [{ kind: "varDecl", localId: held.id, init: value, loc }];
  for (const [k, slot] of slots.entries()) {
    let value: IrExpr;
    if (filledT.kind === "array") {
      const index: IrExpr = { kind: "numLit", value: slot!.index, type: F64, loc };
      const length: IrExpr = { kind: "arrIntrinsic", method: "length", receiver: heldRef, args: [], type: F64, loc };
      const read: IrExpr = { kind: "arrayGet", arr: heldRef, index, type: filledT.elem, loc };
      value = { kind: "ternary", cond: { kind: "bin", op: "<", left: index, right: length, type: BOOL, loc },
        then: L.coerceToExpected(read, slot!.type), else_: undefinedFor(slot!.type), type: slot!.type, loc };
    } else {
      const field = shape!.fields.find((f) => f.name === String(slot!.index));
      if (!field) continue;
      value = L.coerceToExpected({ kind: "recordGet", obj: heldRef, shapeId: (filledT as IrType & { kind: "record" }).shapeId, field: field.name, type: field.type, loc }, slot!.type);
    }
    taken.push({ kind: "assign", localId: locals[k]!.id, value, loc });
  }
  out.push({ kind: "if", cond: whenEmpty ? test : { kind: "unary", op: "!", operand: test, type: BOOL, loc }, then: taken, else_: null, loc });
  return out;
}

  /** `const prev = { subscribe: [], … }` whose empty-array member receives NON-NUMERIC stores elsewhere in the file (`prev.subscribe = x()`,
   * `prev.subscribe.push("a")`): tsc types the literal's `[]` as never[] (the compiler's number[] slot), yet the program keeps arrays of
   * anything there, so the value is the evolving object the checked-dynamic tree holds (ioredis ClusterSubscriber's previousChannels). Syntactic
   * and conservative: a numeric-literal-only store keeps the typed record. */
  function emptyArrayMemberRewritten(decl: ts.VariableDeclaration, init: ts.ObjectLiteralExpression): boolean {
    if (!ts.isIdentifier(decl.name) || !isJsSourceFile(decl.getSourceFile())) return false;
    const names = new Set<string>();
    for (const p of init.properties) {
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue;
      let v: ts.Expression = p.initializer;
      while (ts.isParenthesizedExpression(v)) v = v.expression;
      if (ts.isArrayLiteralExpression(v) && v.elements.length === 0) names.add(p.name.text);
    }
    if (names.size === 0) return false;
    const binding = decl.name.text;
    const numeric = (e: ts.Expression): boolean => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return ts.isNumericLiteral(e) || (ts.isPrefixUnaryExpression(e) && ts.isNumericLiteral(e.operand));
    };
    const isMember = (e: ts.Expression): string | null => {
      if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === binding && names.has(e.name.text)) return e.name.text;
      if (ts.isElementAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === binding && ts.isStringLiteral(e.argumentExpression) && names.has(e.argumentExpression.text)) return e.argumentExpression.text;
      return null;
    };
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isMember(n.left) !== null) {
        // `prev.a = []` re-empties it; a numeric literal array keeps the slot
        if (!(ts.isArrayLiteralExpression(n.right) && n.right.elements.every((el) => numeric(el)))) found = true;
      } else if (
        ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && isMember(n.expression.expression) !== null &&
        ["push", "unshift", "splice", "fill"].includes(n.expression.name.text) && n.arguments.some((a) => !numeric(a))
      ) {
        found = true;
      }
      if (!found) ts.forEachChild(n, visit);
    };
    visit(decl.getSourceFile());
    return found;
  }

/** The arms of a receiver typed as a UNION OF SEVERAL MAPS (or several SETS):
 * each constituent's IR container type and its tag in the lowered union.
 * Null for any other receiver. */
function unionContainerArms(L: Lowerer, recvTs: ts.Type, unionId: string):
  { armIrs: ((IrType & { kind: "map" }) | (IrType & { kind: "set" }))[]; tags: number[] } | null {
  if (!recvTs.isUnionType()) return null;
  const parts = ts.constituentTypes(recvTs);
  const armIrs = parts.map((t: ts.Type) => L.mapTypeOf(t));
  const kind = armIrs[0]?.kind;
  if (parts.length < 2 || (kind !== "map" && kind !== "set")) return null;
  if (!armIrs.every((a: IrType | null) => a !== null && a.kind === kind)) return null;
  const tags = armIrs.map((a: IrType | null) => L.armTag(unionId, a!));
  if (!tags.every((t: number) => t >= 0)) return null;
  return { armIrs: armIrs as never, tags };
}

/** `for (var x of ...)` loop variables: the ONE function-scoped binding
   * every for-of desugar must ASSIGN per iteration instead of declaring a
   * fresh per-pass local — a captured `var` loop variable is shared by
   * every closure made in the loop (where `let` gets a fresh binding per
   * iteration), and it persists after the loop. Returns the write target
   * (a module global for top-level loops, the hoisted function slot
   * otherwise); null when the binding isn't a `var` identifier. */
  export function forOfVarTarget(L: Lowerer, decl: ts.VariableDeclaration): { id: string; type: IrType } | null {
    if (!ts.isIdentifier(decl.name) || !isVarDeclared(decl)) return null;
    const symbol = L.checker.getSymbolAtLocation(decl.name);
    if (!symbol) return null;
    const g = L.globalsBySymbol.get(symbol);
    if (g) return g;
    return hoistVarBinding(L, symbol, decl.name);
  }

/** The `var` symbol's function-scoped binding TYPE — the declared type at
   * the binding name, with the JS-source fallbacks every mutable binding
   * takes (an empty-object-literal type is checked-dynamic because tsc
   * admits ANY later assignment to it; an unmappable strict type in a JS
   * file rides the dyn fallback). Null when no static type can hold the
   * binding. */
  function varBindingType(L: Lowerer, nameNode: ts.Identifier): IrType | null {
    let type = L.mapTypeOf(L.typeOf(nameNode));
    if (type?.kind === "record" && isJsSourceFile(nameNode.getSourceFile())) {
      const shape = L.shapes.get(type.shapeId);
      if (
        shape && !shape.indexValue && !shape.tuple &&
        (shape.fields.length === 0 || jsEvolvingObjectLiteralInit(hostVariableDeclarationOf(nameNode)))
      ) {
        type = DYN;
      }
    }
    if (!type) type = dynFallbackType(L, nameNode, L.typeOf(nameNode));
    // `var p = import("./m")` in a function body: the hoisted slot holds
    // the island promise/handle — the import expression's only production
    // (lowerVarDecl's rule for block-scoped bindings).
    if (L.dynamic && ts.isVariableDeclaration(nameNode.parent) && nameNode.parent.name === nameNode) {
      type =
        importCallHandleType(nameNode.parent.initializer) ??
        // An unchecked-overload call result stores the handle, exactly the
        // let/const rule (see uncheckedOverloadHandleCall).
        (uncheckedOverloadHandleCall(L, nameNode.parent.initializer) ? JSVAL : null) ??
        type;
    }
    if (!type || type.kind === "void") return null;
    return type;
  }

/** `var` declarations hoist to their FUNCTION: the binding exists across
   * the whole enclosing function body regardless of block position, and
   * every same-name `var` in that function is the SAME binding (tsc merges
   * the declarations into one symbol, so symbol-keyed resolution gets the
   * merge for free). This mints the one function-scoped slot on first
   * encounter: an IrLocal registered in the function's ROOT scope frame
   * (never popped by block exits) whose `varDecl` is PUSHED into the
   * function-root statement list at the current position — everything
   * already lowered never referenced the symbol (resolution would have
   * found it), so the position is observationally function entry. Types
   * with an undefined arm initialize to the interned undefined (JS's
   * hoisted value — reads before the first assignment are `undefined`, and
   * tsc's flow analysis rejects such reads for every OTHER type); the rest
   * start empty, their pre-assignment reads impossible by that analysis.
   * A `var` merging with a PARAMETER of the same name (one symbol in JS
   * and in tsc's binder) resolves to the parameter's slot — `var x = 2`
   * simply overwrites the argument, exactly Node. The source declaration
   * lowers to a plain `assign` (see lowerVarDecl), so a declaration inside
   * a loop re-ASSIGNS the one binding per pass and never resets it — the
   * classic capture semantics fall out: closures made in a loop share the
   * single boxed binding, where `let` gets a fresh box per iteration. */
  export function hoistVarBinding(L: Lowerer, symbol: ts.Symbol, nameNode: ts.Identifier): IrLocal {
    const existing = L.ctx.hoistedVars.get(symbol);
    if (existing) return existing;
    // The parameter merge: the symbol already binds a function-root local.
    const bound = L.bindingIn(L.ctx, symbol);
    if (bound) {
      L.ctx.hoistedVars.set(symbol, bound);
      return bound;
    }
    const type = varBindingType(L, nameNode);
    if (!type) L.badType(nameNode, L.typeOf(nameNode));
    const root = L.activeStmtLists.find((e) => e.ctx === L.ctx);
    if (!root) throw new Error("lowerer bug: var hoisting with no open statement list");
    const name = nameNode.text;
    const count = L.ctx.localCounters.get(name) ?? 0;
    L.ctx.localCounters.set(name, count + 1);
    const local: IrLocal = { id: `${name}.${count}`, name, type, mutable: true };
    L.ctx.locals.push(local);
    L.ctx.scopes[0]!.set(symbol, local);
    // A checked-dynamic slot holds the dyn undefined (a NULL dyn is a
    // trap); everything else rides unassignedSlotInit (interned union arm,
    // engine undefined for jsval).
    const wrapped = type.kind === "dyn" ? dynUndefinedExpr(locOf(nameNode)) : L.unassignedSlotInit(type, locOf(nameNode));
    root.out.push({ kind: "varDecl", localId: local.id, init: wrapped, loc: locOf(nameNode) });
    L.ctx.hoistedVars.set(symbol, local);
    return local;
  }

/** The forward twin of hoistVarBinding, entered from resolution failure: a
   * reference to a `var` whose declaration statement has not lowered yet —
   * a read/write lexically above the declaration in the same function
   * (legal under tsc exactly when the type carries `undefined`), or a
   * nested function created above it that captures the binding. JS gives
   * such reads `undefined`, never a TDZ error, so the hoisted slot must
   * hold `undefined` from function entry — which is only honest for
   * undefined-armed union types (the interned arm) and checked-dynamic
   * bindings (the dyn undefined). Everything else returns false
   * and the reference lands on the named fence in rejectUnresolvedSymbol:
   * a slot of a narrower type has no bit pattern for the `undefined` Node
   * would yield if the capture ran early, and guessing "it won't" is the
   * silent-wrong-output sin. */
  export function predeclareForwardVar(L: Lowerer, symbol: ts.Symbol): boolean {
    // A binding that already owns MODULE-GLOBAL storage never predeclares:
    // the global is reachable from every function in the program, the
    // declaration assigns THAT slot, and minting a local here would shadow
    // it with a slot nothing ever writes. Resolution reaches this function
    // before it consults globalOf, so the guard has to be here.
    //
    // Nothing used to depend on it, by accident: every global-backed
    // `var` this could fire on had a type with no representation for
    // `undefined`, so the refusal below turned it away. The widening
    // beneath that refusal removes the accident, and a shadowed global is
    // exactly the shape it would produce — a JS bundler preamble's
    // `var o = Object.getOwnPropertyNames, …, y = mod({...})` reads `o`
    // from inside a module body created above `y`, and `o`'s own global
    // must keep answering that read.
    if (L.globalsBySymbol.has(symbol)) return false;
    const decl = L.checker.valueDeclarationOf(symbol);
    if (!decl || !ts.isVariableDeclaration(decl) || !isVarDeclared(decl)) return false;
    const nameNode = ts.isIdentifier(decl.name) ? decl.name : null;
    if (!nameNode) {
      // Pattern-declared vars forward-hoist per bound NAME; find this
      // symbol's own identifier inside the pattern.
      return false;
    }
    // The owning function: the innermost OPEN statement list containing an
    // ancestor of the declaration (statement lists never cross function
    // boundaries, so its ctx is the var's function).
    const ancestors = new Set<ts.Node>();
    for (let n: ts.Node | undefined = decl; n !== undefined; n = n.parent) ancestors.add(n);
    let owner: (typeof L.activeStmtLists)[number] | null = null;
    for (let i = L.activeStmtLists.length - 1; i >= 0 && owner === null; i--) {
      const entry = L.activeStmtLists[i]!;
      if (entry.stmts.some((s) => ancestors.has(s))) owner = entry;
    }
    if (!owner) return false;
    const ctx = owner.ctx;
    // Already hoisted IN ITS OWN FUNCTION FRAME: resolution would have
    // found it. The frame is the scope of the question — a symbol-keyed
    // check on the Lowerer answers "yes" for a slot minted in a DIFFERENT
    // monomorphization of the same body, and this instance would then get
    // the unresolved-symbol fence where the first instance got a working
    // forward slot (the silent half of the SC9001 hoistVarBinding shared
    // across instances used to produce).
    if (ctx.hoistedVars.has(symbol)) return false;
    // Only a slot that can hold `undefined` can carry the pre-
    // initialization reads: an undefined-armed union (the interned arm),
    // a checked-dynamic binding (the dyn undefined), or a jsval 'any'
    // binding (the engine's undefined).
    const type = varBindingType(L, nameNode);
    if (!type) return false;
    let slot = type;
    let wrapped = type.kind === "dyn" ? dynUndefinedExpr(locOf(decl)) : L.unassignedSlotInit(type, locOf(decl));
    // A JAVASCRIPT `var` whose inferred type has no room for `undefined`
    // (a FUNCTION, overwhelmingly — every bundler preamble is a list of
    // `var thunk = memoize({...})` declarators, and the module bodies
    // registered by the EARLIER declarators call the LATER ones): the slot
    // widens to checked-dynamic, which is the one representation that can
    // hold both states this binding really has.
    //
    // This is not a guess in either direction, and that is the whole
    // argument for it. The refusal above exists because a narrow slot has
    // no bit pattern for the `undefined` Node yields when the read really
    // does run early, so predeclaring one would be the silent-wrong-answer
    // sin. A dyn slot has that pattern: it holds the dyn undefined from
    // function entry and the boxed value from the declarator on, so BOTH
    // readings are exact — an early read answers `undefined` exactly as
    // Node does, and a later one answers the value. Nothing is assumed
    // about WHEN the read runs, which is precisely what no analysis here
    // can prove for a closure.
    //
    // Gated three ways. JAVASCRIPT sources only: a TypeScript annotation
    // is a contract the program wrote, and widening it silently would
    // change what its other uses mean, whereas a JS `var`'s type is
    // inference and the language's own answer for this binding IS "value
    // or undefined". STATIC builds only, matching every other rule that
    // reads the checked-dynamic tree (under --dynamic a JS value is an
    // island handle, not a dyn node). And only when the declarator's own
    // value can ENTER the slot (dynConvertible) — otherwise the widening
    // would just move the fence from the early read onto the declaration,
    // which is a worse place for it.
    if (
      wrapped === null &&
      !L.dynamic &&
      isJsSourceFile(decl.getSourceFile()) &&
      L.dynConvertible(type)
    ) {
      slot = DYN;
      wrapped = dynUndefinedExpr(locOf(decl));
      if (process.env["SCRIPTC_VARWIDEN_WHY"] !== undefined) {
        const l = locOf(decl);
        process.stderr.write(`VARWIDEN ${nameNode.text} : ${L.fmt(type)} -> dyn @ ${l.file}+${l.start}\n`);
      }
    }
    if (!wrapped) return false;
    const root = L.activeStmtLists.find((e) => e.ctx === ctx)!;
    const name = nameNode.text;
    const count = ctx.localCounters.get(name) ?? 0;
    ctx.localCounters.set(name, count + 1);
    const local: IrLocal = { id: `${name}.${count}`, name, type: slot, mutable: true };
    ctx.locals.push(local);
    ctx.scopes[0]!.set(symbol, local);
    root.out.push({ kind: "varDecl", localId: local.id, init: wrapped, loc: locOf(decl) });
    ctx.hoistedVars.set(symbol, local);
    return true;
  }

/** Records the symbols a poisoned DECLARATION statement would have bound
   * (identifier and pattern names alike, for-initializers included) so
   * later references report the SC2004 cascade. Registered bindings win:
   * lowerVarDecl's salvage path declares the local when it can, and
   * resolution checks locals/globals before the fallthroughs consult
   * blockedBindings. */
  export function noteBlockedBindings(L: Lowerer, stmt: ts.Statement): void {
    let list: ts.VariableDeclarationList | null = null;
    if (ts.isVariableStatement(stmt)) list = stmt.declarationList;
    else if (
      (ts.isForStatement(stmt) || ts.isForOfStatement(stmt) || ts.isForInStatement(stmt)) &&
      stmt.initializer !== undefined &&
      ts.isVariableDeclarationList(stmt.initializer)
    ) {
      list = stmt.initializer;
    }
    if (!list) return;
    for (const decl of list.declarations) {
      for (const nameNode of boundIdentifiersOf(decl.name)) {
        const symbol = L.checker.getSymbolAtLocation(nameNode);
        if (symbol) L.blockedBindings.add(symbol);
      }
    }
  }

/** `re.lastIndex = <number>`: a store into the regex object's lastIndex, the
   * one piece of state exec/test on a /g or /y regex read and write
   * (scr_regex_run). A /g or /y literal is cloned per evaluation, so two
   * evaluations never share it. KNOWN DIVERGENCE: an UNFLAGGED literal is
   * still one immortal static per (pattern, flags), so a program that
   * writes lastIndex on an unflagged regex and reads it back through another
   * site of the same literal text would see the write (JS has two
   * objects). zapo's `versionPattern.lastIndex = 0` is the site that
   * motivated the original no-op. */
  function regexLastIndexReset(
    L: Lowerer,
    target: ts.PropertyAccessExpression,
    value: ts.Expression,
    loc: SrcLoc,
  ): IrStmt | null {
    if (target.name.text !== "lastIndex") return null;
    if (L.mapTypeOf(L.typeOf(target.expression))?.kind !== "regex") return null;
    if (!L.isStdlibMember(target)) return null;
    // lastIndex is real state on the regex object (a /g or /y regex reads
    // it in exec/test): the write stores the number.
    const recv = L.lowerExpr(target.expression);
    const v = L.lowerExprExpecting(value, F64);
    return {
      kind: "exprStmt",
      expr: { kind: "regexIntrinsic", method: "setLastIndex", receiver: recv, args: [v], type: VOID, loc },
      loc,
    };
  }

/** True when a reference/assignment fell through resolution because the
   * binding's DECLARATION never compiled: a poisoned declaration statement
   * (blockedBindings) or a deferred-diagnostic declaration (a blocked
   * signature/class/global — deferred now, flushed earlier this pass, or
   * flushed by the emit pass). */
  export function isBlockedBinding(L: Lowerer, symbol: ts.Symbol | null): boolean {
    if (!symbol) return false;
    return (
      L.blockedBindings.has(symbol) ||
      L.deferredDiags.has(symbol) ||
      L.flushedSymbols.has(symbol) ||
      L.alreadyFlushed.has(symbol)
    );
  }

/** Lowers a statement in a fresh lexical scope (if/while/for bodies). */
  export function lowerScopedBlock(L: Lowerer, stmt: ts.Statement): IrStmt[] {
    L.scopes.push(new Map());
    try {
      const stmts = ts.isBlock(stmt) ? L.lowerStmts(stmt.statements) : L.lowerStmts([stmt]);
      return stmts;
    } finally {
      L.scopes.pop();
    }
  }

/** The finally fences. `return` crossing OUT of a try/catch body guarded
   * by a finally is SUPPORTED now (the backend's pending-return path runs
   * every crossed finally inner-to-outer before the function returns, the
   * value snapshotted first — Node-exact); what stays rejected is (a) any
   * jump out of a finally BLOCK itself (a return there would REPLACE a
   * pending completion — clearing a still-propagating exception or
   * abandoning a pending return, a model the emitter doesn't implement),
   * and (b) break/continue crossing a try-with-finally (their targets bind
   * inside the function; the pending-action plumbing exists only for
   * return, the shape real code needs). Rejected, not miscompiled. Plain
   * try/catch is transparent to jumps (it never appears in ctl). A LABELED
   * jump walks outward past every construct (labeled targets can be
   * arbitrarily far out) until the entry carrying its label, applying the
   * same finally fences to everything crossed on the way. */
  export function rejectJumpCrossingFinally(L: Lowerer, kw: "break" | "continue" | "return", stmt: ts.Statement, label?: string): void {
    const ctl = L.ctx.ctl;
    for (let i = ctl.length - 1; i >= 0; i--) {
      const c = ctl[i]!;
      if (c.kind === "finallyBlock") {
        L.unsupported(
          "SC1090",
          stmt,
          `'${kw}' out of a 'finally' block (it would replace the pending completion — restructure so the finally only cleans up)`,
        );
      }
      if (c.kind === "tryFinally") {
        if (kw !== "return") {
          L.unsupported("SC1090", stmt, `'${kw}' crossing a 'finally' block`);
        }
        continue; // return runs the finally on the way out — supported
      }
      if (kw === "return") continue; // return crosses every construct
      if (label !== undefined) {
        if (c.labels?.includes(label)) return; // the labeled target — binds here
        continue; // an inner construct the labeled jump exits
      }
      if (c.kind === "loop" || (kw === "break" && c.kind === "switch")) return; // binds inside the region
    }
  }

/** `lbl: stmt` — labeled statements. A label chain collapses to one name
   * list (`a: b: while ...` — both names target the same loop, JS-exact).
   * Loops and switches take the labels DIRECTLY (a labeled continue needs
   * the loop's own continue point — the condition/update — and a labeled
   * switch-break its end): pendingLabels hands them to the construct's own
   * lowering, which consumes them before lowering anything nested (so an
   * inner loop can never steal them). Every other labeled statement wraps
   * in a labeled BLOCK — `break lbl` exits it (the only jump tsc allows to
   * target a non-loop label), and a label nothing jumps to is just the
   * statement itself. Loop shapes whose lowering is a label-free desugar
   * (container/matchAll/stdin for-ofs, union switches) DROP the labels
   * after consuming them: an unused label costs nothing, and a labeled
   * jump naming one fences by name at the jump site instead of compiling
   * against the wrong target. */
  export function lowerLabeled(L: Lowerer, stmt: ts.LabeledStatement): IrStmt | IrStmt[] | null {
    const labels: string[] = [];
    let inner: ts.Statement = stmt;
    while (ts.isLabeledStatement(inner)) {
      labels.push(inner.label.text);
      inner = inner.statement;
    }
    if (
      ts.isWhileStatement(inner) ||
      ts.isDoStatement(inner) ||
      ts.isForStatement(inner) ||
      ts.isForOfStatement(inner) ||
      ts.isForInStatement(inner) ||
      ts.isSwitchStatement(inner)
    ) {
      L.pendingLabels = labels;
      try {
        return L.lowerStmt(inner);
      } finally {
        // Defensive: a path that never consumed them must not leak labels
        // into whatever lowers next.
        L.pendingLabels = null;
      }
    }
    const body = L.inCtl("block", () => L.lowerScopedBlock(inner), labels);
    return { kind: "block", body, labels, loc: locOf(stmt) };
  }

/** True when `className` is %DOMException or a class under it. Its
 * `.code` is the LEGACY NUMERIC code, kept in a slot BEYOND the ScrError
 * prefix and reached only through the error.dom* libCalls -- the same
 * spelling as ScrError's string `%code` and a different property, so the
 * error-code write arm must not claim it. (`extends DOMException` is itself
 * fenced today, so the walk guards against that changing rather than
 * against a shape in the corpus.) */
function domExceptionRooted(L: Lowerer, className: string): boolean {
  if (className === "%DOMException") return true;
  for (let c = L.classes.get(className)?.base ?? null; c; c = c.base) {
    if (c.def.name === "%DOMException") return true;
  }
  return false;
}

/** True when a statement the compiler has DECIDED never runs may be left
 * unlowered: it declares nothing whose effect outlives the branch. A `var`
 * (or a function declaration) inside hoists to the enclosing function, so
 * skipping it would drop a binding the rest of the function can read; both
 * keep the branch lowered. Nested function bodies are not entered (their
 * own `var`s belong to them). */
/** True when `node` (an IR statement tree) contains `break <label>` for one of `labels`. Labels are unique per construct, so the structural walk needs no
 * scoping: a nested function's own jumps carry other names. */
function irBreaksToLabel(node: unknown, labels: readonly string[]): boolean {
  if (node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((n) => irBreaksToLabel(n, labels));
  const o = node as { kind?: unknown; label?: unknown };
  if (o.kind === "break" && typeof o.label === "string" && labels.includes(o.label)) return true;
  for (const [key, v] of Object.entries(o)) {
    if (key === "loc") continue;
    if (v !== null && typeof v === "object" && irBreaksToLabel(v, labels)) return true;
  }
  return false;
}

/** True when control cannot fall out of the end of this lowered statement:
 * a return or throw, a block ending in one, or an `if` whose live arm does
 * (a constant test picks the arm; otherwise both arms must). Conservative:
 * every other kind (loops, try, switch) answers false. */
export function irAlwaysExits(s: IrStmt | readonly IrStmt[]): boolean {
  if (Array.isArray(s)) return (s as readonly IrStmt[]).some((x) => irAlwaysExits(x));
  const st = s as IrStmt;
  switch (st.kind) {
    case "return":
    case "throw":
      return true;
    case "block":
      // A LABELED block a `break label` leaves from the middle completes normally even when its last statement returns.
      if (st.labels !== undefined && irBreaksToLabel(st.body, st.labels)) return false;
      return irAlwaysExits(st.body);
    case "if":
      if (st.cond.kind === "boolLit") {
        return st.cond.value ? irAlwaysExits(st.then) : st.else_ !== null && irAlwaysExits(st.else_);
      }
      return st.else_ !== null && irAlwaysExits(st.then) && irAlwaysExits(st.else_);
    default:
      return false;
  }
}

export function lowerStmt(L: Lowerer, stmt: ts.Statement): IrStmt | IrStmt[] | null {
    // A module-level optional streaming install nothing in the program can observe (lower-stream-inert): not lowered.
    if (isProvenInertStatement(L, stmt)) return null;
    if (ts.isReturnStatement(stmt)) refuseWebCryptoFlowsAt(L, stmt);
    if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) refuseWebCryptoFlowsAt(L, stmt.expression);
    // `({ encrypt } = subtle);` as a statement: the assignment destructuring is checked here (lower-exprs.ts).
    if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) refuseUnloweredWebCryptoAssign(L, stmt.expression);
    if (ts.isVariableStatement(stmt)) {
      // `declare const` — ambient: no storage, no init (collectGlobals
      // skipped it; reads throw Node's ReferenceError at the access).
      const first = stmt.declarationList.declarations[0];
      if (first && ts.getCombinedModifierFlags(first) & ts.ModifierFlags.Ambient) return null;
      return L.lowerVarStatement(stmt);
    }
    // The recognised applyMixin(Y, EventEmitter) graft: Y already carries the emitter slot (lower-emitter-mixin.ts).
    if (isEmitterMixinStatement(L, stmt)) return null;
    if (ts.isExpressionStatement(stmt)) {
      const superStmt = lowerSuperFlagStatement(L, stmt);
      if (superStmt !== null) return superStmt;
      const assignStmt = lowerObjectAssignErrorStatement(L, stmt.expression);
      if (assignStmt !== null) return assignStmt;
      return L.lowerExprStatement(stmt.expression);
    }
    // `export default <expr>` (top-level only — preflight admitted it):
    // the assignment of the module's pre-registered `default` global.
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      return L.lowerDefaultExport(stmt);
    }
    if (ts.isIfStatement(stmt)) {
      // `if (ctor.prototype.m)` of a keyed forEach key whose class has no such member: the member is undefined, the then-branch is dead.
      if (L.protoMissingReads.has(stmt.expression)) {
        return { kind: "block", body: stmt.elseStatement === undefined ? [] : L.lowerScopedBlock(stmt.elseStatement), loc: locOf(stmt) };
      }
      const cond = L.lowerCondition(stmt.expression);
      // A DECIDED test (the condition lowered to a literal): the branch it
      // rules out never runs, so it is not lowered at all — the statement
      // twin of the ternary/short-circuit folds. Only when the dead branch
      // declares nothing that hoists (see deadBranchSkippable).
      if (cond.kind === "boolLit") {
        const dead = cond.value ? stmt.elseStatement : stmt.thenStatement;
        if (dead === undefined || deadBranchSkippable(dead)) {
          const live = cond.value ? stmt.thenStatement : stmt.elseStatement;
          const lowered = live === undefined
            ? []
            : L.narrowingAliases(aliasTypeofNarrows(L, stmt.expression, cond.value), () => L.lowerScopedBlock(live));
          return cond.value
            ? { kind: "if", cond, then: lowered, else_: null, loc: locOf(stmt) }
            : { kind: "if", cond, then: [], else_: live === undefined ? null : lowered, loc: locOf(stmt) };
        }
      }
      // Aliased-typeof narrows (ms's `var type = typeof val` guard): the
      // then-branch lowers under what a TRUE condition proves, the
      // else-branch under a FALSE one — the var/let alias narrowing the
      // checker only performs for consts (aliasTypeofNarrows).
      const then = L.narrowingAliases(aliasTypeofNarrows(L, stmt.expression, true), () =>
        L.lowerScopedBlock(stmt.thenStatement),
      );
      const else_ = stmt.elseStatement
        ? L.narrowingAliases(aliasTypeofNarrows(L, stmt.expression, false), () =>
            L.lowerScopedBlock(stmt.elseStatement!),
          )
        : null;
      return { kind: "if", cond, then, else_, loc: locOf(stmt) };
    }
    if (ts.isWhileStatement(stmt)) {
      const labels = L.takeLabels();
      const cond = L.lowerCondition(stmt.expression);
      // `while (false)`: the body never runs, so it is not lowered.
      const body = cond.kind === "boolLit" && !cond.value && deadBranchSkippable(stmt.statement)
        ? []
        : L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return { kind: "while", cond, body, ...(labels && { labels }), loc: locOf(stmt) };
    }
    if (ts.isDoStatement(stmt)) {
      // Source order: body first, then the condition.
      const labels = L.takeLabels();
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      const cond = L.lowerCondition(stmt.expression);
      return { kind: "doWhile", body, cond, ...(labels && { labels }), loc: locOf(stmt) };
    }
    if (ts.isSwitchStatement(stmt)) return L.lowerSwitch(stmt);
    if (ts.isForStatement(stmt)) return L.lowerForStatement(stmt);
    if (ts.isForOfStatement(stmt)) return L.lowerForOf(stmt);
    if (ts.isLabeledStatement(stmt)) return lowerLabeled(L, stmt);
    if (ts.isReturnStatement(stmt)) {
      L.rejectJumpCrossingFinally("return", stmt);
      if (L.ctx.superFlag) return superReturnStmt(L, stmt, locOf(stmt));
      // `return a, b, v;` — the returned expression is a COMMA SEQUENCE, so
      // the leading operands run for effect in real statement position and
      // only the tail is the returned value. See returnSequenceOf.
      // `stream._read = function () { return v; }`: Node calls the instance's
      // _read hook and IGNORES its return value (the slot is void). The value
      // runs for effect; the hook returns nothing.
      if (stmt.expression !== undefined && isReadHookAssignedFn(stmt)) {
        // An object literal's value is discarded too: its member values run
        // for effect (in source order), the literal itself is never built.
        const effects: ts.Expression[] = [];
        let v: ts.Expression = stmt.expression;
        while (ts.isParenthesizedExpression(v)) v = v.expression;
        if (ts.isObjectLiteralExpression(v)) {
          for (const prop of v.properties) {
            if (ts.isPropertyAssignment(prop)) effects.push(prop.initializer);
            else if (ts.isShorthandPropertyAssignment(prop)) effects.push(prop.name as ts.Identifier);
            else if (ts.isSpreadAssignment(prop)) effects.push(prop.expression);
          }
        } else {
          effects.push(stmt.expression);
        }
        return {
          kind: "block",
          body: [...effects.map((e) => L.lowerExprStatement(e)), lowerReturnOf(L, stmt, undefined)],
          loc: locOf(stmt),
        };
      }
      if (stmt.expression !== undefined) {
        const seq = returnSequenceOf(stmt.expression);
        if (seq !== null) {
          const body: IrStmt[] = seq.effects.map((leaf) => L.lowerExprStatement(leaf));
          body.push(lowerReturnOf(L, stmt, seq.value));
          return { kind: "block", body, loc: locOf(stmt) };
        }
      }
      return lowerReturnOf(L, stmt, stmt.expression);
    }
    if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
      const kw = ts.isBreakStatement(stmt) ? ("break" as const) : ("continue" as const);
      if (stmt.label) {
        // tsc already validated the label RESOLVES (a matching enclosing
        // labeled statement exists; continue's target is a loop). What can
        // still be missing is OUR side: a labeled statement whose lowering
        // is a desugar that doesn't carry labels (the exotic for-of
        // desugars) never registered them in ctl — fence by name there
        // rather than compile the jump against the wrong target.
        const label = stmt.label.text;
        const target = [...L.ctx.ctl].reverse().find((c) => c.labels?.includes(label));
        if (!target || (kw === "continue" && target.kind !== "loop")) {
          L.unsupported(
            "SC1050",
            stmt,
            `'${kw} ${label}' targeting this statement form (the labeled statement lowers through a desugar that has no label point)`,
          );
        }
        L.rejectJumpCrossingFinally(kw, stmt, label);
        return { kind: kw, label, loc: locOf(stmt) };
      }
      L.rejectJumpCrossingFinally(kw, stmt);
      // An early `break` of a union-typed switch (lowerUnionSwitch's labeled chain): the innermost breakable construct is that switch.
      if (kw === "break") {
        const inner = [...L.ctx.ctl].reverse().find((c) => c.kind === "loop" || c.kind === "switch");
        const lbl = inner?.kind === "switch" ? inner.labels?.[0] : undefined;
        if (lbl !== undefined && lbl.startsWith("usw_")) return { kind: "break", label: lbl, loc: locOf(stmt) };
      }
      // tsc rejects break outside loops/switches and continue outside loops,
      // so the context is always valid here (the validator re-checks).
      return { kind: kw, loc: locOf(stmt) };
    }
    if (ts.isThrowStatement(stmt)) {
      // `throw e` of a catch binding is a RETHROW: the saved exception is
      // re-raised exactly (kind and payload preserved), whatever the
      // checker narrowed e to at this point (same value either way, and
      // the snapshot keeps un-narrowed rethrows working).
      const caughtLocal = L.caughtLocalOf(stmt.expression);
      if (caughtLocal) {
        return { kind: "rethrow", localId: caughtLocal.id, loc: locOf(stmt) };
      }
      // Any supported value type can be thrown; ownership moves into the
      // runtime's exception cell. `throw f()` of a void call has no value —
      // rejected via the type fence.
      let value = L.lowerExpr(stmt.expression);
      if (value.type.kind === "void") L.badType(stmt.expression, L.typeOf(stmt.expression));
      // `throw null` / `throw undefined`: a unit value has no payload cell of its own, so it
      // travels as the checked-dynamic null/undefined (the catch binding reads it back exactly).
      if (value.kind === "unitLit") value = { kind: "dynFrom", value, type: DYN, loc: locOf(stmt) };
      // A dyn throw rides the REF cell arm (scr_throw_ref over the checked-dynamic tree
      // node — identity preserved through catch bindings, caughtToDyn
      // passes it back by reference). The JS-lane traced-call shape:
      // `throw err` where err arrived as a dyn argument. instanceof
      // narrowing over the payload stays false (the checked-dynamic tree's %error encoding
      // is not a hierarchy object — SEMANTICS.md).
      return { kind: "throw", value, loc: locOf(stmt) };
    }
    if (ts.isTryStatement(stmt)) return L.lowerTry(stmt);
    if (ts.isBlock(stmt)) {
      return { kind: "block", body: L.lowerScopedBlock(stmt), loc: locOf(stmt) };
    }
    if (ts.isEmptyStatement(stmt)) return null;
    // Type-world declarations in statement position (an interface/alias
    // inside a block or function — the top-level ones never reach
    // lowerStmt): no runtime artifact; shapes intern on demand at use
    // sites through mapType.
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return null;
    // In a declaration file `export = x` and `export as namespace N` are
    // type-world: they name the module's value (the class its twin's
    // `module.exports` holds, which the twin pairing reads from the checker)
    // and emit nothing of their own.
    if (ts.isExportAssignment(stmt) && stmt.isExportEquals && stmt.getSourceFile().isDeclarationFile) return null;
    if (ts.isNamespaceExportDeclaration(stmt) && stmt.getSourceFile().isDeclarationFile) return null;
    // `export = x` — the CommonJS export-assignment form (tsc only accepts
    // it in CJS-shaped modules/.d.ts): named, not the generic syntax
    // fence.
    if (ts.isExportAssignment(stmt) && stmt.isExportEquals) {
      // The CommonJS whole-export (program.ts exportEqualsModuleView): the
      // same statement lowering a JS `module.exports = e` takes.
      const cjs = cjsExportAssignmentOf(stmt);
      if (cjs !== null) return lowerCjsExportStatement(L, cjs);
      L.unsupported(
        "SC1090",
        stmt,
        "'export =' assignments (use named ESM exports: export function f() {} / export const x = ...)",
      );
    }
    // A body-less nested declaration is an OVERLOAD SIGNATURE (nested
    // `declare` is a parse error, so nothing else is body-less here):
    // type-world, lowers to nothing — the implementation's statement
    // declares the local, and calls flow through its ABI.
    if (ts.isFunctionDeclaration(stmt) && !stmt.body) return null;
    if (ts.isFunctionDeclaration(stmt)) {
      // Already lowered eagerly by the forward-hoisting machinery
      // (predeclareForwardFnDecl) — the varDecl is in the list's output.
      if (L.hoistedFnDecls.has(stmt)) return null;
      return L.lowerNestedFunctionDecl(stmt);
    }
    // Enum declarations: constant-member enums emit nothing (member reads
    // fold at their sites); computed members fence — see lower-enums.ts.
    if (ts.isEnumDeclaration(stmt)) return lowerEnumDeclaration(L, stmt);

    if (ts.isForInStatement(stmt)) return lowerForIn(L, stmt);

    // `import a = A` / `export import a = N.y` (entity form): pure alias
    // plumbing — references resolve through the checker; the require form
    // and mutable-target aliases fence (lower-namespaces.ts).
    if (ts.isImportEqualsDeclaration(stmt)) return lowerImportEquals(L, stmt);

    // A lifted local class (liftedLocalClasses): collected as a module-level
    // class, nothing to evaluate where it was written.
    if (ts.isClassDeclaration(stmt) && L.liftedLocalClasses.has(stmt)) return [];
    const entry = UNSUPPORTED_STMT[stmt.kind];
    if (entry) L.unsupported(entry.code as `SC${number}` & keyof typeof UNSUPPORTED, stmt, entry.feature);
    L.unsupported("SC1090", stmt, `syntax '${ts.SyntaxKind[stmt.kind]}'`);
  }

/** A variable statement may carry several declarators (`let a = 1,
   * b = a + 1;`): each lowers to its own varDecl IN ORDER, so later
   * initializers see earlier bindings (JS-exact). `var` declarators ride
   * the same path — their "declaration" is an assignment into the
   * function-scoped hoisted slot (hoistVarBinding), so the mutability flag
   * passed down covers let AND var. */
  export function lowerVarStatement(L: Lowerer, stmt: ts.VariableStatement): IrStmt[] {
    const list = stmt.declarationList;
    if ((list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
    return list.declarations.flatMap((decl) => lowerOneVarDecl(L, stmt, decl, isConst, isLet));
  }

/** ONE declarator of a variable statement. Split out of lowerVarStatement
   * so the granularity rule (splitPartsOf) can give each declarator its own
   * poison window WITHOUT changing anything about how a declarator lowers:
   * this is the identical body the flatMap always ran, called on the same
   * node, in the same order. (The body keeps its old indentation inside a
   * bare block so the extraction reads as a move, not a rewrite.) */
  function lowerOneVarDecl(
    L: Lowerer,
    stmt: ts.VariableStatement,
    decl: ts.VariableDeclaration,
    isConst: boolean,
    isLet: boolean,
  ): IrStmt[] {
    {
      // CommonJS require declarations (JS files): at the module's top
      // level the BINDINGS are alias plumbing (no storage;
      // resolveValueSymbol routes the reads), but the require itself is
      // Node's inline module evaluation — a relative require lowers to the
      // required module's guarded %init call at exactly this position
      // (first require runs the body, later ones are cache hits; builtins
      // load nothing). Binding requires anywhere else would need lazily-
      // initialized alias storage this model doesn't represent; named
      // fence.
      // ...except when NOTHING INSTALLED resolves the specifier. Node's
      // answer there is a catchable MODULE_NOT_FOUND at the require, and
      // there is no module for the binding to alias, so the declaration
      // takes the ORDINARY variable path and its initializer compiles to
      // that throw (lowerBareRequireCall). Without this the nested form
      // reported the "outside the module's top level" fence, which a
      // program's own try/catch swallowed — a compiler refusal answering
      // where Node answers MODULE_NOT_FOUND, at exit 0.
      if (
        decl.initializer !== undefined &&
        requireSpecOf(decl.initializer) !== null &&
        isJsSourceFile(decl.getSourceFile()) &&
        probeNodeRequireRefusal(decl.getSourceFile().fileName, requireSpecOf(decl.initializer)!) === null &&
        relativeRequireRefusal(L.requireThrowCtx, decl.getSourceFile(), requireSpecOf(decl.initializer)!) === null
      ) {
        if (ts.isSourceFile(stmt.parent)) {
          const init = L.requireInitStmt(requireSpecOf(decl.initializer)!, decl);
          return init ? [init] : [];
        }
        // A nested BUILTIN require (`get inFreeBSDJail() { const { execSync }
        // = require('child_process'); ... }` — test/common's lazy-getter
        // idiom): builtins load nothing, so the statement is PURE alias
        // plumbing wherever it sits — the bindings resolve through the
        // same routing top-level requires use, and no statement remains.
        // Relative requires keep the fence: their module-init-at-position
        // semantics needs storage this model doesn't represent.
        if (canonicalBuiltinModule(requireSpecOf(decl.initializer)!) !== null) {
          return [];
        }
        // A nested relative or PACKAGE require (`const authSwitch = require('./auth_switch')`
        // inside a method -- mysql2's lazy loads; `require('lru.min')`): the bindings are the same
        // alias plumbing a top-level require gives, and the module's guarded
        // %init runs at this position, which is exactly when Node first
        // evaluates it (a later require is a cache hit, and a module a top-level
        // import already ran is a no-op).
        const lazy = L.requireInitStmt(requireSpecOf(decl.initializer)!, decl);
        return lazy ? [lazy] : [];
      }
      // STATIC tier: `const ns = await import("./m.ts")` / `const { a } =
      // await import("./m.ts")` over one of the program's OWN modules.
      // The declaration is ALIAS PLUMBING with no storage — the bindings
      // name the exporter's own symbols (dynNsBindings /
      // dynNsModuleBindings, read back through resolveValueSymbol and
      // moduleNsSourceFileOf), so a class comes out a CLASS and a
      // namespace member read is the same read a static `import * as ns`
      // compiles. What remains at the statement is the module's
      // EVALUATION, and its TIMING is the whole point of the two
      // statements below: Node evaluates a dynamically-imported module
      // after the importer's synchronous code, never at the site, so the
      // fiber parks on a resolved promise FIRST and the guarded %init
      // runs on the continuation. (Divergence: Node's own resolution
      // takes several more microtask turns — five to the evaluation and
      // eleven to the await's resume, measured on v25.9.0, and eight when
      // the module is already cached — so a microtask chain racing the
      // import interleaves differently. The chain is not a contract:
      // those counts move with the loader. What IS observable and
      // matched is that the module body runs after the importer's
      // synchronous code and before the await resumes.)
      if (builtinImportAwaitSpecOf(decl) !== null) return builtinImportBindingStmts(L, decl, locOf(decl));
      {
        const dyn = dynImportBindingDeclOf(L, decl);
        if (dyn !== null) {
          const stmts = dynImportBindingStmts(L, decl, dyn.dep, dyn.call);
          if (stmts !== null) return stmts;
        }
      }
      // `const { NGHTTP2_CANCEL } = http2.constants` — a destructure over
      // the baked constants table: alias plumbing, no storage (uses read
      // their literals via builtinConstantBindingOf; collectGlobals skipped
      // the globals by the same test).
      if (L.builtinConstantsDestructureDecl(decl.name, decl.initializer)) return [];
      if (enumAliasSymbolOf(L, decl.name, decl.initializer) !== null || enumDestructureDecl(L, decl.name, decl.initializer)) return [];
      if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
        // `const { createSign } = crypto` over a builtin NAMESPACE binding:
        // alias plumbing (builtinImportOf routes the reads) — no statement.
        if (builtinNamespaceDestructureModuleOf(L, decl) !== null) return [];
        return L.lowerDestructuringDecl(decl, isLet);
      }
      // STORED protocol values with statically closed representations:
      // numeric value iterators retain source/cursor/done hidden locals; a
      // matchAll drain retains its companion index array so a later
      // for-of can serve `m.index`. Both are const-only interceptions.
      const numericIterator = lowerNumericIteratorDecl(L, decl, isConst);
      if (numericIterator) return numericIterator;
      const drained = lowerMatchAllDrainDecl(L, decl, isConst);
      if (drained) return drained;
      // `const v = xs[i]` / `const v = m.get(k)!` whose value may be Node's
      // undefined: a plain slot plus a shadow "exists" flag (lower-absent.ts).
      if (isConst && ts.isIdentifier(decl.name) && !ts.isSourceFile(stmt.parent)) {
        const dsym = L.checker.getSymbolAtLocation(decl.name);
        if (dsym && !L.globalsBySymbol.has(dsym) && !L.tdzPredeclared.has(dsym)) {
          const absent = lowerAbsentLocal(L, decl);
          if (absent !== null) return absent;
        }
      }
      const lowered = L.lowerVarDecl(decl, isLet);
      return lowered ? [lowered] : [];
    }
  }

/** The numeric indexed source of a built-in value-iterator expression:
   * `numbers.values()` or the equivalent
   * `numbers[Symbol.iterator]()`, where numbers is number[] or one of the
   * represented typed arrays (including Uint8Array). This is deliberately
   * a syntax + provenance test rather than a mapping for the iterator
   * object: it has observable mutable protocol state, represented by
   * hidden locals only while a stored binding stays in one function. */
  export function numericIteratorSourceOf(L: Lowerer, expr: ts.Expression | undefined): ts.Expression | null {
    if (expr === undefined) return null;
    let init = expr;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isCallExpression(init) || init.questionDotToken || init.arguments.length !== 0) return null;

    let receiver: ts.Expression | null = null;
    if (
      ts.isPropertyAccessExpression(init.expression) &&
      !init.expression.questionDotToken &&
      init.expression.name.text === "values" &&
      L.isStdlibMember(init.expression)
    ) {
      receiver = init.expression.expression;
    } else if (
      ts.isElementAccessExpression(init.expression) &&
      !init.expression.questionDotToken &&
      init.expression.argumentExpression !== undefined
    ) {
      let key = init.expression.argumentExpression;
      while (ts.isParenthesizedExpression(key)) key = key.expression;
      if (
        ts.isPropertyAccessExpression(key) &&
        L.stdlibGlobalMember(key, "Symbol") === "iterator"
      ) {
        receiver = init.expression.expression;
      }
    }
    if (receiver === null) return null;
    const sourceT = L.mapTypeOf(L.typeOf(receiver));
    return (
      (sourceT?.kind === "array" && sourceT.elem.kind === "f64") ||
      sourceT?.kind === "bytes"
    ) ? receiver : null;
  }

/** A stored numeric value iterator does not become a first-class IR
   * value. Its standard-library provenance proves the built-in iterator
   * shape, so the declaration snapshots the indexed source and initializes
   * the exact mutable protocol state:
   *
   *   const %source = numbers; let %index = 0; let %done = false;
   *
   * A same-function for-of resolves the binding symbol through
   * numericIterators and drives these locals. Other value uses retain the
   * iterator-object fence. */
  function lowerNumericIteratorDecl(
    L: Lowerer,
    decl: ts.VariableDeclaration,
    isConst: boolean,
  ): IrStmt[] | null {
    if (!isConst || !ts.isIdentifier(decl.name)) return null;
    const sourceNode = numericIteratorSourceOf(L, decl.initializer);
    if (sourceNode === null) return null;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym || L.tdzPredeclared.has(sym)) return null;
    const source = L.lowerExpr(sourceNode);
    if (
      !(
        (source.type.kind === "array" && source.type.elem.kind === "f64") ||
        source.type.kind === "bytes"
      )
    ) {
      L.badType(sourceNode, L.typeOf(sourceNode));
    }
    const loc = locOf(decl);
    const indexedSource = L.declareHiddenLocal("%numiterSource", source.type);
    const index = L.declareHiddenLocal("%numiterIndex", F64);
    const done = L.declareHiddenLocal("%numiterDone", BOOL);
    index.mutable = true;
    done.mutable = true;
    L.numericIterators.set(sym, {
      sourceLocalId: indexedSource.id,
      sourceType: source.type,
      indexLocalId: index.id,
      doneLocalId: done.id,
      ctx: L.ctx,
    });
    return [
      { kind: "varDecl", localId: indexedSource.id, init: source, loc },
      { kind: "varDecl", localId: index.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
      { kind: "varDecl", localId: done.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
    ];
  }

/** The stored-drain interception behind lowerVarStatement: lowers
   * `const rows = s.matchAll(re)` (a direct stdlib matchAll initializer on
   * a plain const identifier local) as the companion-index drain and
   * registers the binding symbol in matchAllDrainIndexes. Null when the
   * shape doesn't apply — the ordinary declaration path owns it. */
  function lowerMatchAllDrainDecl(L: Lowerer, decl: ts.VariableDeclaration, isConst: boolean): IrStmt[] | null {
    if (!isConst || !ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
    const call = directMatchAllCallOf(L, decl.initializer);
    if (!call) return null;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym || L.globalsBySymbol.has(sym) || L.tdzPredeclared.has(sym)) return null;
    const rowsT = arrayOf(arrayOf(STRING));
    const declared = L.mapTypeOf(L.typeOf(decl.name));
    if (!declared || !typeEquals(declared, rowsT)) return null;
    const loc = locOf(decl);
    const access = call.expression as ts.PropertyAccessExpression;
    const receiver = L.lowerExpr(access.expression);
    const re = L.lowerExpr(call.arguments[0]!);
    const idxsT = arrayOf(F64);
    const idxs = L.declareHiddenLocal("%midxs", idxsT);
    const local = L.declareLocal(decl.name, decl.name.text, rowsT, false);
    L.matchAllDrainIndexes.set(sym, { idxsLocalId: idxs.id, ctx: L.ctx });
    L.regexRowsBuilt = true;
    return [
      { kind: "varDecl", localId: idxs.id, init: { kind: "arrayLit", elems: [], type: idxsT, loc }, loc },
      {
        kind: "varDecl",
        localId: local.id,
        init: {
          kind: "regexIntrinsic",
          method: "matchAllInto",
          receiver,
          args: [re, { kind: "varRef", localId: idxs.id, type: idxsT, loc }],
          type: rowsT,
          loc,
        },
        loc,
      },
    ];
  }

/** Destructuring declarations, desugared as sugar over indexed/field
   * reads: the initializer evaluates ONCE into a hidden temp, then each
   * bound name declares (or assigns its pre-registered module global) from
   * a read of that temp — `const [a, b] = arr` reads indices 0 and 1,
   * `const { x, y: z } = rec` reads the fields, nested patterns recurse
   * through their own temps. Sources are arrays and records; array reads
   * inherit the array divergence (a pattern longer than the array traps
   * where JS binds undefined). Defaults, rest elements, and computed keys
   * are fenced — each would need machinery beyond a read (an undefined
   * test, surplus packing, dynamic lookup). */
  export function lowerDestructuringDecl(L: Lowerer, decl: ts.VariableDeclaration, isLet: boolean): IrStmt[] {
    // `const { crypto } = globalThis as {...}` (TypeScript): an alias of the WebCrypto singleton, no storage.
    if (webCryptoGlobalDestructure(L, decl)) return [];
    const loc = locOf(decl);
    // `const { encrypt } = subtle`: a WebCrypto member with no lowering refuses at the binding (lower-exprs.ts).
    if (ts.isObjectBindingPattern(decl.name) && decl.initializer !== undefined) {
      refuseUnloweredWebCryptoPattern(L, decl.name, decl.initializer);
    }
    if (!decl.initializer) {
      // tsc already rejects this (TS1182); defensive.
      L.unsupported("SC1031", decl);
    }
    // A STDLIB-GLOBAL source in a JavaScript file (`const { subtle } =
    // globalThis.crypto`, `const { Console } = console` — the suite's
    // webcrypto/console prologues): each element binds a member IDENTITY
    // TOKEN, the identifier chokepoint's rule one member deep — see
    // stdlibGlobalTokenDestructure. Checked before the initializer
    // lowers: the whole-global spelling would answer the global's own
    // token (a string), and the pattern would meet the string fences
    // below blaming the token's carrier type instead of the global.
    {
      const tokenBound = stdlibGlobalTokenDestructure(L, decl, isLet);
      if (tokenBound !== null) return tokenBound;
    }
    {
      const guarded = conditionalTupleDestructure(L, decl);
      if (guarded !== null) return guarded;
    }
    let init = L.lowerExpr(decl.initializer);
    // A TS `any`-origin source whose lowered value is NOT a destructurable
    // shape (`var { x } = <any>0` — the cast erases to the f64; a dyn
    // value — the checked-dynamic tree has no destructure): JS reads the properties off
    // whatever the value is (a number answers undefined) — engine
    // semantics, the dynamic-family fence. Record and array sources fall
    // through to their lowerings, island handles to theirs (--dynamic
    // owns this construct), and JS files keep their per-site runtime
    // fences unchanged.
    if (
      L.anyOrigin(decl.initializer) &&
      !isJsSourceFile(decl.getSourceFile()) &&
      init.type.kind !== "record" && init.type.kind !== "array" && init.type.kind !== "jsval" && init.type.kind !== "dyn"
    ) {
      L.anyOpFence("destructuring", decl);
    }
    // An IR-string source the CHECKER does not type as a string is a
    // builtin identity token that leaked through a JS local (`const c =
    // globalThis.crypto; const { x } = c` — the local adopted the token's
    // carrier type): the value is a token, not a string — the string
    // lowerings below would read the CARRIER (its length, its code
    // points), numbers and characters Node never sees. The fence names
    // the checker's own type instead of the carrier.
    if (
      init.type.kind === "string" &&
      isJsSourceFile(decl.getSourceFile()) &&
      !checkerStringSource(L, decl.initializer)
    ) {
      L.unsupported(
        "SC1031",
        decl.name,
        ts.isArrayBindingPattern(decl.name)
          ? `array destructuring of non-array values (the source is '${L.checker.typeToString(L.typeOf(decl.initializer))}'-typed)`
          : `object destructuring of non-record values (the source is '${L.checker.typeToString(L.typeOf(decl.initializer))}'-typed)`,
      );
    }
    // PRIMITIVE and unit sources (`let { toString } = 1`, `const [c] =
    // "xy"`, `var [] = null`): JS destructures any value by reading
    // through its wrapper object — prototype members included — or throws
    // its TypeError on null/undefined; both live in the engine. When the
    // pattern has an engine form, --dynamic marshals the value in and
    // runs the REAL pattern (lowerJsvalBindingPattern); a static build
    // reports the dynamic-family choice instead of the dead-end type
    // recitation. STRING sources whose pattern the static path claims
    // whole (staticStringPattern — code-point positions, `length`
    // bindings) skip the gate in STATIC builds: lowerBindingPattern's
    // string branches are exact there, and the diagnostic would report a
    // dynamic-engine dependency the program does not have. --dynamic
    // keeps the engine route for every string pattern — the engine binds
    // undefined past the last code point where the static chars array
    // inherits the array divergence's trap.
    if (
      (init.type.kind === "f64" || init.type.kind === "bool" || init.type.kind === "string" || isUnitType(init.type)) &&
      !isJsSourceFile(decl.getSourceFile()) &&
      !(!L.dynamic && init.type.kind === "string" &&
        staticStringPattern(L, decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern)) &&
      enginePatternSpec(L, decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern) !== null
    ) {
      if (!L.dynamic) {
        L.pushDiag(requiresDynamicDiag(
          `destructuring '${L.fmt(init.type)}' values (the engine reads through JS's wrapper coercion)`,
          locOf(decl),
        ));
        throw new PoisonError();
      }
      init = L.coerceToExpected(init, JSVAL);
    }
    const out: IrStmt[] = [];
    // JS: a union source with exactly ONE destructurable arm beside unit
    // arms (`nameAndArgs.match(re)` — `RegExpMatchArray | null`, the
    // always-matches idiom) destructures through a VALIDATED narrow: the
    // unit arms throw at runtime exactly where Node's TypeError would
    // (the message is the fence's — a unit value here is the failure
    // path either way). TypeScript keeps the fence: narrowing first is
    // the annotated fix.
    if (isJsSourceFile(decl.getSourceFile()) && init.type.kind === "union") {
      const def = L.unions.get(init.type.unionId);
      const dataArms = (def?.arms ?? []).filter((a) => !isUnitType(a));
      const arm = dataArms[0];
      if (
        def !== undefined && dataArms.length === 1 && arm !== undefined &&
        def.arms.every((a) => a === arm || isUnitType(a)) &&
        (arm.kind === "array" || arm.kind === "record")
      ) {
        const tag = def.arms.indexOf(arm);
        const utmp = L.declareHiddenLocal("%destrU", init.type);
        out.push({ kind: "varDecl", localId: utmp.id, init, loc });
        const uref: IrExpr = { kind: "varRef", localId: utmp.id, type: init.type, loc };
        out.push({
          kind: "if",
          cond: { kind: "unionIsTag", unionId: init.type.unionId, tag, negated: true, value: uref, type: BOOL, loc },
          then: [{
            kind: "runtimeFence",
            code: "SC1031",
            message: `destructuring a null/undefined value (Node throws TypeError here)`,
            loc,
          }],
          else_: null,
          loc,
        });
        init = { kind: "unionNarrow", unionId: init.type.unionId, tag, value: uref, type: arm, loc };
      }
    }
    // `const { groups } = re.exec(s)!` / `const { groups: { year } } = m`
    // — every pattern element binds `groups` off a MATCH SLICE whose
    // regex is statically known: the slice has no record shape of its
    // own, so the groups projection (lowerGroupsProjection — the same
    // record `m.groups` reads produce) wraps one level in a synthesized
    // `{ groups: ... }` record and the ordinary record destructure below
    // serves the pattern — aliases and nested patterns included. Only
    // named-group regexes take the wrap: a group-less regex destructures
    // `groups: undefined` in Node (a nested pattern then throws), which
    // the fence reports honestly instead.
    if (
      ts.isObjectBindingPattern(decl.name) &&
      decl.name.elements.length > 0 &&
      isMatchSliceType(L, init.type) &&
      decl.name.elements.every((el) => {
        if (el.dotDotDotToken !== undefined || el.name === undefined) return false;
        const prop = el.propertyName;
        if (prop === undefined) return ts.isIdentifier(el.name) && el.name.text === "groups";
        return (ts.isIdentifier(prop) || ts.isStringLiteral(prop)) && prop.text === "groups";
      })
    ) {
      const groups = matchResultNamedGroupsOf(L, decl.initializer!);
      if (groups !== null && groups.length > 0) {
        const proj = lowerGroupsProjection(L, init, groups, loc);
        const outerShape = L.shapes.intern(
          [{ name: "groups", type: proj.type }],
          false,
          undefined,
          ["groups"],
        );
        init = {
          kind: "recordLit",
          fields: [{ name: "groups", value: proj }],
          type: { kind: "record", shapeId: outerShape },
          loc,
        };
      }
    }
    const tmp = L.declareHiddenLocal("%destr", init.type);
    out.push({ kind: "varDecl", localId: tmp.id, init, loc });
    // V8's destructuring TypeError spells STATIC sources: an identifier
    // source reads "<name> is not iterable", an identifier-callee call
    // "<name> is not a function or its return value is not iterable";
    // everything else (property reads, method calls, parameters) gets the
    // runtime kind wording — exactly V8's CallPrinter behavior. Only the
    // DYN pattern arm consumes this.
    const src = decl.initializer!;
    const dynSpell = ts.isIdentifier(src)
      ? `${src.text} is not iterable`
      : ts.isCallExpression(src) && ts.isIdentifier(src.expression)
        ? `${src.expression.text} is not a function or its return value is not iterable`
        : undefined;
    L.lowerBindingPattern(
      decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern,
      () => ({ kind: "varRef", localId: tmp.id, type: init.type, loc }),
      init.type,
      isLet,
      out,
      dynSpell,
    );
    return out;
  }

  function dynPatternTakesAny(L: Lowerer, pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern): boolean {
    if (ts.isObjectBindingPattern(pattern) && patternDestructuresImportNamespace(pattern)) return false;
    if (isJsSourceFile(pattern.getSourceFile())) return true;
    return (L.typeOf(pattern).flags & ts.TypeFlags.Any) !== 0;
  }

  function dynPatternSource(pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern): DynSource {
    const host = pattern.parent;
    if (ts.isParameter(host)) return { kind: "value" };
    if (ts.isBindingElement(host)) return { kind: "nested" };
    if (ts.isVariableDeclaration(host)) {
      if (ts.isCatchClause(host.parent)) return { kind: "spelled", text: ".catch" };
      if (ts.isForOfStatement(host.parent.parent)) return { kind: "spelled", text: ".for" };
      if (host.initializer !== undefined) return { kind: "spelled", text: dynSourceSpelling(host.initializer) };
    }
    return { kind: "value" };
  }

  function dynPatternIterSpell(pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern, dynSpell: string | undefined): string {
    const source = dynPatternSource(pattern);
    if (source.kind === "spelled" && (source.text === ".for" || source.text === ".catch")) return `${source.text} is not iterable`;
    return dynSpell ?? "";
  }

/** One pattern level: emits a declaration (or global assignment) per
   * bound name, recursing through hidden temps for nested patterns. */
  export function lowerBindingPattern(L: Lowerer, pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
    srcRef: () => IrExpr,
    srcType: IrType,
    isLet: boolean,
    out: IrStmt[],
    dynSpell?: string,): void {
    // An `any` source (every JavaScript source included): the one dynamic engine, full JS semantics. Connect-option values and module
    // namespaces keep the object branch below, which gives their typed bindings the checked exit.
    if (srcType.kind === "dyn" && dynPatternTakesAny(L, pattern)) {
      lowerDynPattern(L, pattern, srcRef, isLet, out, dynPatternSource(pattern), dynPatternIterSpell(pattern, dynSpell));
      return;
    }
    if (ts.isArrayBindingPattern(pattern)) {
      // Tuple sources: each position is a field read of the tuple's record
      // shape — the positional twin of object destructuring below.
      const tupleShape =
        srcType.kind === "record" ? L.shapes.get(srcType.shapeId) : undefined;
      if (srcType.kind === "record" && tupleShape?.tuple) {
        pattern.elements.forEach((el, i) => {
          // Holes: OmittedExpression in 5.9.3, a nameless BindingElement in
          // 7 (parity finding 2) — either way the position is skipped.
          if (ts.isOmittedExpression(el) || el.name === undefined) return;
          const loc = locOf(el);
          if (el.dotDotDotToken) {
            // `[head, ...rest]` over a TUPLE: the tail packs FRESH under
            // the checker's own rest type — a tuple record of the
            // remaining positions, or an array when the checker widens
            // them. JS's surplus packing is a fresh array too, so mutation
            // through the rest binding never reaches the source; nested
            // rest patterns (`[...[a, b]]`) destructure the packed tail.
            L.bindPatternTarget(el.name, tupleRestValue(L, el, srcRef, srcType, tupleShape, i), isLet, out);
            return;
          }
          const fieldType = tupleShape.fields.find((f) => f.name === String(i))?.type;
          if (!fieldType) {
            // tsc rejects patterns longer than the tuple; `as` smuggling
            // lands here — except a DEFAULTED position, where tsc types
            // the binding from the default and JS always takes it (the
            // read past the tuple is undefined).
            if (el.initializer) {
              const bodyT = patternBindingType(L, el.name);
              if (bodyT && bodyT.kind !== "void") {
                L.bindPatternTarget(el.name, L.lowerExprExpecting(el.initializer, bodyT), isLet, out);
                return;
              }
            }
            L.unsupported("SC1031", el, "destructuring past the end of a tuple");
          }
          let value: IrExpr = {
            kind: "recordGet",
            obj: srcRef(),
            shapeId: srcType.shapeId,
            field: String(i),
            type: fieldType,
            loc,
          };
          // Tuple positions always exist, so the default fires exactly
          // when the position holds the undefined arm (JS's rule — null
          // never triggers it); on positions with no undefined arm the
          // default is dead code and never evaluates, exactly JS.
          if (el.initializer) value = applyBindingDefault(L, el, value);
          L.bindPatternTarget(el.name, value, isLet, out);
        });
        return;
      }
      // Class iterables (`var [a, b] = new SymbolIterator`): one protocol
      // step per pattern position, in order — holes consume a step too,
      // exactly JS. The value field binds WITHOUT a done test: a position
      // past a TERMINATING iterator's end binds the final result's value
      // where Node binds undefined (numbered divergence — the corpus
      // shape, `done: false` self-iterators, never terminates).
      {
        const citPat = L.classIteratorOf(srcType);
        if (citPat) {
          const loc = locOf(pattern);
          const it = L.declareHiddenLocal("%dit", citPat.iterT);
          out.push({ kind: "varDecl", localId: it.id, init: L.classIteratorOpenCall(citPat, srcRef(), loc), loc });
          const itRef = (): IrExpr => ({ kind: "varRef", localId: it.id, type: citPat.iterT, loc });
          for (const el of pattern.elements) {
            const stepLoc = locOf(el);
            const step = L.classIteratorNextCall(citPat, itRef(), stepLoc);
            if (ts.isOmittedExpression(el) || el.name === undefined) {
              out.push({ kind: "exprStmt", expr: step, loc: stepLoc });
              continue;
            }
            if (el.dotDotDotToken) {
              // `[a, ...rest]`: the tail drains whatever the OPEN iterator
              // still yields — a fresh array, JS's surplus packing.
              L.bindPatternTarget(el.name, L.classIteratorRestDrainCall(citPat, itRef(), stepLoc), isLet, out);
              continue;
            }
            if (el.initializer) {
              L.unsupported("SC1031", el, "binding defaults over class iterables");
            }
            const rl = L.declareHiddenLocal("%dir", citPat.resultT);
            out.push({ kind: "varDecl", localId: rl.id, init: step, loc: stepLoc });
            const value: IrExpr = {
              kind: "recordGet",
              obj: { kind: "varRef", localId: rl.id, type: citPat.resultT, loc: stepLoc },
              shapeId: citPat.resultT.shapeId,
              field: "value",
              type: citPat.valueT,
              loc: stepLoc,
            };
            L.bindPatternTarget(el.name, value, isLet, out);
          }
          return;
        }
      }
      // STRING sources (`const [a, b] = str`): array destructuring walks
      // the STRING ITERATOR — code points, astral characters whole —
      // which is Array.from(string)'s own machinery (%str.chars), so the
      // source splits once into a hidden chars array and the pattern
      // lowers as an array pattern over string[]. Positions, holes,
      // defaults (with the bounds test), rest (the remaining code points
      // pack fresh — JS's surplus packing builds a new array too), and
      // nested patterns all ride the array machinery below — which also
      // means a position past the LAST code point inherits the array
      // divergence (the read traps where JS binds undefined; a DEFAULTED
      // position carries its bounds test and fires exactly there).
      // Callers vetted the source as a checker-typed string: builtin
      // identity tokens (IR strings the checker types otherwise) fence
      // before reaching here.
      if (srcType.kind === "string") {
        const loc = locOf(pattern);
        const charsT = arrayOf(STRING);
        const chars = L.declareHiddenLocal("%dchars", charsT);
        out.push({ kind: "varDecl", localId: chars.id, init: strCharsCall(L, srcRef(), loc), loc });
        L.lowerBindingPattern(
          pattern,
          () => ({ kind: "varRef", localId: chars.id, type: charsT, loc }),
          charsT,
          isLet,
          out,
        );
        return;
      }
      // DYN sources (`const [a, b] = d` over a dyn value, `([_, code]) =>`
      // params destructuring dyn callback arguments — the suite harness's
      // _expectWarning shapes): the source packs ONCE through the spread
      // walk (dyn.iterPack — arrays element-by-element, strings by code
      // point, bytes by byte; every other kind throws V8's destructuring
      // TypeError, the compile-time spelling when the source has one),
      // then positions bind the pack's index keys as dyn values — reads
      // past the end bind undefined, exactly JS. Defaults fire on the checked-dynamic tree
      // undefined (JS's rule); rest elements keep the fence (surplus
      // packing over the checked-dynamic tree needs a slice the IR does not spell yet).
      if (srcType.kind === "dyn") {
        const loc = locOf(pattern);
        const pack = L.declareHiddenLocal("%dpack", DYN);
        out.push({
          kind: "varDecl",
          localId: pack.id,
          init: {
            kind: "libCall",
            fn: "dyn.iterPack",
            args: [srcRef(), { kind: "strLit", value: dynSpell ?? "", type: STRING, loc }],
            type: DYN,
            loc,
          },
          loc,
        });
        pattern.elements.forEach((el, i) => {
          if (ts.isOmittedExpression(el) || el.name === undefined) return; // hole: the position skips
          const elLoc = locOf(el);
          if (el.dotDotDotToken) {
            L.unsupported("SC1031", el, "rest elements over checked-dynamic sources");
          }
          let value: IrExpr = {
            kind: "dynKeyGet",
            key: { kind: "strLit", value: String(i), type: STRING, loc: elLoc },
            value: { kind: "varRef", localId: pack.id, type: DYN, loc: elLoc },
            type: DYN,
            loc: elLoc,
          };
          if (el.initializer) {
            // The default fires exactly on the dyn undefined (JS's rule),
            // its value converting into the checked-dynamic tree like any dyn-slot value.
            const rl = L.declareHiddenLocal("%delem", DYN);
            out.push({ kind: "varDecl", localId: rl.id, init: value, loc: elLoc });
            const ref = (): IrExpr => ({ kind: "varRef", localId: rl.id, type: DYN, loc: elLoc });
            const dflt = L.coerceToExpected(L.lowerExpr(el.initializer), DYN);
            if (dflt.type.kind !== "dyn") {
              L.unsupported(
                "SC1031",
                el.initializer,
                `defaults of '${L.fmt(dflt.type)}' type over checked-dynamic sources (the value cannot convert into the checked-dynamic tree)`,
              );
            }
            value = {
              kind: "ternary",
              cond: { kind: "dynTest", test: "undefined", value: ref(), type: BOOL, loc: elLoc },
              then: dflt,
              else_: ref(),
              type: DYN,
              loc: elLoc,
            };
          }
          L.bindPatternTarget(el.name, value, isLet, out);
        });
        return;
      }
      // Represented typed arrays are dense numeric iterables. Destructuring
      // reads their elements in index order; a rest binding drains to a
      // fresh number[] (never another typed array), exactly the iterator
      // protocol's Array accumulation.
      if (srcType.kind === "bytes") {
        pattern.elements.forEach((el, i) => {
          if (ts.isOmittedExpression(el) || el.name === undefined) return;
          const loc = locOf(el);
          if (el.dotDotDotToken) {
            if (el.initializer) {
              L.unsupported("SC1031", el, "defaults on rest elements");
            }
            const bigView = srcType.elem === "i64" || srcType.elem === "u64";
            const all: IrExpr = {
              kind: "bytesIntrinsic",
              method: bigView ? "toArrayBig" : "toArray",
              receiver: srcRef(),
              args: [],
              type: arrayOf(bigView ? BIGINT : F64),
              loc,
            };
            const value: IrExpr = {
              kind: "arrIntrinsic",
              method: "slice",
              receiver: all,
              args: [{ kind: "numLit", value: i, type: F64, loc }],
              type: arrayOf(bigView ? BIGINT : F64),
              loc,
            };
            L.bindPatternTarget(el.name, value, isLet, out);
            return;
          }
          let value: IrExpr = {
            kind: "bytesIntrinsic",
            method: "get",
            receiver: srcRef(),
            args: [{ kind: "numLit", value: i, type: F64, loc }],
            type: bytesValueType(srcType.elem),
            loc,
          };
          if (el.initializer) {
            value = arrayPositionDefault(
              L,
              el,
              value,
              srcRef,
              i,
              F64,
              out,
            );
          }
          L.bindPatternTarget(el.name, value, isLet, out);
        });
        return;
      }
      if (srcType.kind !== "array") {
        L.unsupported(
          "SC1031",
          pattern,
          `array destructuring of non-array values (the source is ${srcType.kind}-typed)`,
        );
      }
      pattern.elements.forEach((el, i) => {
        if (ts.isOmittedExpression(el) || el.name === undefined) return; // hole: position skipped, like JS over an array
        const loc = locOf(el);
        // `[current, ...rest]` over an ARRAY source: the rest binds a
        // fresh tail copy — `arr.slice(i)`, exactly the JS surplus packing
        // (tsc pins rest to the last position; an empty tail is `[]`) —
        // and a NESTED rest pattern (`[...[a, b]]`) destructures the copy.
        if (el.dotDotDotToken) {
          if (el.initializer) {
            L.unsupported("SC1031", el, "defaults on rest elements"); // tsc rejects; defensive
          }
          const value: IrExpr = {
            kind: "arrIntrinsic",
            method: "slice",
            receiver: srcRef(),
            args: [{ kind: "numLit", value: i, type: F64, loc }],
            type: srcType,
            loc,
          };
          L.bindPatternTarget(el.name, value, isLet, out);
          return;
        }
        let value: IrExpr = {
          kind: "arrayGet",
          arr: srcRef(),
          index: { kind: "numLit", value: i, type: F64, loc },
          type: srcType.elem,
          loc,
        };
        // An array position may also sit PAST THE END — JS reads undefined
        // there and the default fires, where scriptc's plain array read
        // traps — so a defaulted position carries its own bounds test.
        if (el.initializer) {
          value = arrayPositionDefault(L, el, value, srcRef, i, srcType.elem, out);
        } else if (srcType.kind === "array") {
          if (ts.isIdentifier(el.name)) {
            const flagged = lowerAbsentElement(L, el, srcRef, i, srcType.elem);
            if (flagged) { out.push(...flagged); return; }
            value = arrayPositionMaybeAbsent(L, el, srcRef, i, srcType.elem) ?? value;
          } else {
            out.push(nestedPatternPresent(L, el.name, srcRef, i));
          }
        }
        L.bindPatternTarget(el.name, value, isLet, out);
      });
      return;
    }
    if (pattern.elements.length === 0) {
      // `var {} = e`, `for (const {} of ns)`: RequireObjectCoercible and
      // nothing else — a pure no-op past the source's own evaluation for
      // every statically non-nullish kind, record or not (the assignment
      // path's rule); possibly-nullish sources would throw in JS and keep
      // a fence.
      if (
        isUnitType(srcType) ||
        (srcType.kind === "union" && (L.unions.get(srcType.unionId)?.arms.some(isUnitType) ?? true))
      ) {
        L.unsupported(
          "SC1031",
          pattern,
          "empty-pattern destructuring from a possibly-nullish source (JS throws TypeError when it is null/undefined at runtime — narrow first)",
        );
      }
      return;
    }
    // A CHECKED-DYNAMIC source (`const { x } = anyValue` — the Node-suite
    // subscriber-payload idiom; `const { code, message } = (error ?? {}) as
    // { code?: unknown; message?: unknown }` — zapo's backend-absence
    // classifier): each element is the per-site dyn member read (dynKeyGet
    // — Node's TypeError on a nullish source, the undefined answer for
    // absent members), with the JS default applied exactly when the read
    // answers undefined (lazily, like a defaulted parameter). Bindings are
    // dyn, nested object patterns recurse through this same branch.
    //
    // TYPESCRIPT SOURCES take it too, under dynObjectPatternBindsOnlyDyn.
    // They used to keep the fence on the reasoning that "annotations exist
    // there" — and the annotated fix that reasoning points at is a checked
    // cast, which is the one rewrite that does NOT preserve the semantics:
    // MEASURED against v25.9.0, `const src = (error ?? {}) as { code?:
    // unknown; message?: unknown }; src.code` answers correctly for an
    // object and TRAPS on a number (`TypeError: expected object at $, got
    // number`) where Node reads undefined, because the cast narrows the
    // admitted receiver from "any JS value" to "an object". Destructuring
    // is precisely the construct JS defines over every non-nullish value,
    // so the cast is the wrong shape for it — and it is also unnecessary:
    // the initializer of such a site is ALREADY dyn here (an all-`unknown`
    // object type maps to dyn wholesale, so no dynCheck is on the value),
    // and the dyn reads below answer what Node answers for every receiver
    // kind the runtime can read. The refusal was never protecting the
    // reads; what it protected against is a binding whose own type is not
    // dyn, and that is what the predicate keeps refusing.
    // A connect-option source (types.ts) is checked-dynamic in TypeScript too: each typed binding takes the checked
    // exit, and a rest element copies the other keys the object holds.
    const connectOptions = srcType.kind === "dyn" &&
      isNodeConnectOptionsValue(L.typeOf(pattern), { checker: L.checker, isStdlibFile: (sf) => L.isStdlibFile(sf) });
    if (
      srcType.kind === "dyn" &&
      (connectOptions || isJsSourceFile(pattern.getSourceFile()) || dynObjectPatternBindsOnlyDyn(L, pattern) || patternDestructuresImportNamespace(pattern))
    ) {
      const taken: IrExpr[] = [];
      for (const el of pattern.elements) {
        if (el.name === undefined) continue;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          if (!connectOptions) {
            L.unsupported(
              "SC1031",
              el,
              "rest elements over checked-dynamic sources (the remaining-fields object has no lowering yet)",
            );
          }
          const skip: IrExpr = { kind: "dynArrLit", elems: taken, type: DYN, loc };
          const restOf: IrExpr = { kind: "libCall", fn: "dyn.restOf", args: [srcRef(), skip], type: DYN, loc };
          const restT = ts.isIdentifier(el.name) ? patternBindingType(L, el.name) : null;
          L.bindPatternTarget(el.name, restT !== null && restT.kind !== "dyn" ? L.coerceInto(el, restOf, restT) : restOf, isLet, out);
          continue;
        }
        const prop = el.propertyName ?? el.name;
        const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
          ? patternKeyNameOf(L, prop as ts.PropertyName)
          : null;
        if (propName === null) {
          L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
        }
        if (connectOptions) taken.push(L.coerceInto(el, { kind: "strLit", value: propName, type: STRING, loc }, DYN));
        let value: IrExpr = {
          kind: "dynKeyGet",
          key: { kind: "strLit", value: propName, type: STRING, loc },
          ...(connectOptions ? { option: true as const } : {}),
          value: srcRef(),
          type: DYN,
          loc,
        };
        if (el.initializer) {
          // The default fires exactly on the undefined read, evaluated
          // lazily (the ternary arm), like a defaulted dyn parameter.
          const readTmp = L.declareHiddenLocal("%destr", DYN);
          out.push({ kind: "varDecl", localId: readTmp.id, init: value, loc });
          const readRef: IrExpr = { kind: "varRef", localId: readTmp.id, type: DYN, loc };
          value = {
            kind: "ternary",
            cond: { kind: "dynTest", test: "undefined", value: readRef, type: BOOL, loc },
            then: L.coerceInto(el.initializer, L.lowerExpr(el.initializer), DYN),
            else_: readRef,
            type: DYN,
            loc,
          };
        }
        // `const { Redis } = await import("ioredis")`: the source is a MODULE NAMESPACE, whose member types the checker states, so a binding of
        // another type than dyn takes the member through the same checked extraction every dyn-to-typed read takes: it binds exactly what
        // `const ns = await import(..); const { Redis } = ns` binds, and a member of the wrong kind fails the check at run time like any cast.
        if (ts.isIdentifier(el.name) && (connectOptions || patternDestructuresImportNamespace(pattern))) {
          const bindT = patternBindingType(L, el.name);
          if (bindT !== null && bindT.kind !== "dyn") value = L.coerceInto(el, value, bindT);
        }
        L.bindPatternTarget(el.name, value, isLet, out);
      }
      return;
    }
    // A CLASS-INSTANCE source (`const { previous, next } = path` —
    // the path-walker idiom): the desugar IS JS's — one member read
    // per element, left to right, at the element's pattern position:
    // declared fields read their slots and accessor properties call
    // their getters through the same fieldGetExpr dispatch as dotted
    // reads (base-chain accessors and setter-only rejections resolve
    // identically). Rest elements, methods, and names no class on the
    // chain declares keep named fences (a detached method would lose its
    // receiver silently; JS binds the prototype function).
    if (srcType.kind === "object") {
      const info = L.classes.get(srcType.className);
      if (!info) L.flushDeferredClass(srcType.className);
      if (info) {
        for (const el of pattern.elements) {
          if (el.name === undefined) continue;
          const loc = locOf(el);
          if (el.dotDotDotToken) {
            // `{ a, ...rest }` over a class instance: the remaining
            // instance FIELDS pack fresh (classInstanceRestValue — JS's
            // CopyDataProperties copies own enumerable properties, which
            // for a class instance are exactly the fields).
            const consumed = new Set<string>();
            for (const sib of pattern.elements) {
              if (sib === el || sib.name === undefined || sib.dotDotDotToken) continue;
              const keyNode = sib.propertyName ?? (ts.isIdentifier(sib.name) ? sib.name : null);
              if (keyNode === null) continue; // defensive: a pattern target always carries a propertyName
              const folded = patternKeyNameOf(L, keyNode);
              if (folded === null) {
                L.unsupported("SC1031", el, "rest bindings beside computed keys (the consumed set is a runtime fact)");
              }
              consumed.add(folded);
            }
            L.bindPatternTarget(
              el.name,
              classInstanceRestValue(L, el, srcRef, srcType, info, consumed, patternBindingType(L, el.name)),
              isLet,
              out,
            );
            continue;
          }
          const prop = el.propertyName ?? el.name;
          const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
            ? patternKeyNameOf(L, prop as ts.PropertyName)
            : null;
          if (propName === null) {
            L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
          }
          const fieldType = info.fields.get(propName);
          const getF = fieldType === undefined ? L.findMethodOn(info, `get:${propName}`) : null;
          const setF = fieldType === undefined ? L.findMethodOn(info, `set:${propName}`) : null;
          let value: IrExpr;
          if (fieldType !== undefined) {
            value = L.fieldGetExpr(
              { container: "class", obj: srcRef(), className: srcType.className, field: propName, fieldType },
              loc,
              el,
            );
          } else if (getF || setF) {
            value = L.fieldGetExpr(
              {
                container: "accessor",
                obj: srcRef(),
                className: srcType.className,
                field: propName,
                fieldType: getF ? getF.sig.ret : setF!.sig.params[0]!.type,
              },
              loc,
              el,
            );
            // A defaulted GETTER result lands in a hidden temp first: the
            // default's ternary mentions its operand twice (test + present
            // arm), and JS calls the getter once per element.
            if (el.initializer) {
              const got = L.declareHiddenLocal("%dget", value.type);
              out.push({ kind: "varDecl", localId: got.id, init: value, loc });
              value = { kind: "varRef", localId: got.id, type: value.type, loc };
            }
          } else if (propName === "stack" && L.errorHierarchyClassOf(srcType.className)) {
            // `const { stack } = err`: the same read `err.stack` makes.
            value = { kind: "libCall", fn: "error.stack", args: [L.upcastTo(srcRef(), "%Error")], type: STRING, loc };
          } else {
            L.unsupported(
              "SC1031",
              el,
              L.findMethodOn(info, propName)
                ? `destructuring the method '${propName}' (a detached method loses its receiver — call it through the instance)`
                : `destructuring the property '${propName}' the class '${info.def.jsName ?? info.def.name}' does not declare`,
            );
          }
          if (el.initializer) value = applyBindingDefault(L, el, value);
          L.bindPatternTarget(el.name, value, isLet, out);
        }
        return;
      }
    }
    // A URL source under an OBJECT pattern (`const { hostname, port } = url`):
    // one getter read per bound name — the same libCalls the dot access
    // builds. Methods (detached, they would lose their receiver), setters
    // as reads and unsupported members fence by name; rest fences.
    if (srcType.kind === "url") {
      const URL_GETTERS = ["protocol", "pathname", "href", "host", "hostname", "search", "hash", "port", "username", "password"];
      for (const el of pattern.elements) {
        if (el.name === undefined) continue;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          L.unsupported("SC1031", el, "rest bindings over URL sources (the instance's own properties are accessors on the prototype)");
        }
        const prop = el.propertyName ?? el.name;
        const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
          ? patternKeyNameOf(L, prop as ts.PropertyName)
          : null;
        if (propName === null) {
          L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
        }
        let value: IrExpr;
        if (URL_GETTERS.includes(propName)) {
          value = { kind: "libCall", fn: `url.${propName}` as "url.href", args: [srcRef()], type: STRING, loc };
        } else if (propName === "searchParams") {
          value = { kind: "libCall", fn: "url.searchParams", args: [srcRef()], type: SEARCH_PARAMS_T, loc };
        } else {
          L.unsupported(
            "SC1031",
            el,
            `destructuring the URL member '${propName}' (protocol, pathname, href, host, hostname, search, hash, port, username, password and searchParams are the supported members)`,
          );
        }
        if (el.initializer) value = applyBindingDefault(L, el, value);
        L.bindPatternTarget(el.name, value, isLet, out);
      }
      return;
    }
    // A STRING source under an OBJECT pattern (`const { length } = str`):
    // JS reads through the wrapper object, whose one own DATA property is
    // `length` — the strLen intrinsic, exact, renames and (dead) defaults
    // included (length always exists and is never undefined, so a default
    // never evaluates — JS's rule). Everything else on the wrapper is a
    // prototype METHOD (detached, it loses its receiver) or absent (the
    // read is undefined, which the binding's type cannot hold) — named
    // fences either way; rest packs the wrapper's own INDICES (JS's
    // CopyDataProperties copies one property per code UNIT) and fences
    // naming that. Callers vetted the source as a checker-typed string —
    // builtin identity tokens fence before reaching here.
    if (srcType.kind === "string") {
      for (const el of pattern.elements) {
        if (el.name === undefined) continue;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          L.unsupported(
            "SC1031",
            el,
            "rest bindings over string sources (JS packs the wrapper's per-code-unit indices — split with [...s] instead)",
          );
        }
        const prop = el.propertyName ?? el.name;
        const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
          ? patternKeyNameOf(L, prop as ts.PropertyName)
          : null;
        if (propName === null) {
          L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
        }
        if (propName !== "length") {
          L.unsupported(
            "SC1031",
            el,
            Object.hasOwn(STR_METHODS, propName)
              ? `destructuring the method '${propName}' of a string (a detached method loses its receiver — call it through the value)`
              : `destructuring the property '${propName}' strings do not carry as data ('length' is the one own data property)`,
          );
        }
        let value: IrExpr = { kind: "strIntrinsic", method: "length", receiver: srcRef(), args: [], type: F64, loc };
        if (el.initializer) value = applyBindingDefault(L, el, value);
        L.bindPatternTarget(el.name, value, isLet, out);
      }
      return;
    }
    // A UNION source under an OBJECT pattern (`const { pnJid, username,
    // displayName } = target` over zapo's two-arm `WaBlocklistTarget`):
    // destructuring IS one property read per bound name, and a union
    // RECEIVER already answers a property read — the same-typed arm read
    // (unionDisc), the lifted per-arm join switch, the index-signature
    // keyed read. The kind fence below stood in FRONT of all three: the
    // very same function written as `const pnJid = target.pnJid` compiles
    // and runs Node-exact today, and the destructure spelling of it did
    // not. So each element hands its name to that reader and binds what it
    // answers — the identical IR node the dot access builds, which is why a
    // destructure and the reads it desugars to cannot disagree.
    //
    // What stays fenced is the REST element: `{ a, ...rest }` binds the
    // fields the pattern did not consume, and over a union that set is
    // decided by the TAG at runtime — no one record shape spells it, and
    // the checker's rest type is a union the packing loop has no form for.
    // A whole-pattern fence is the honest answer there, so a rest anywhere
    // in the pattern drops the pattern through to it. Defaults ride along
    // untouched: applyBindingDefault tests the read's undefined arm, and
    // the read's type is the join, so it behaves exactly as it does over a
    // record field of the same type.
    if (
      srcType.kind === "union" &&
      pattern.elements.length > 0 &&
      pattern.elements.every((el) => el.name === undefined || el.dotDotDotToken === undefined)
    ) {
      // Two passes: every element's read resolves BEFORE any of them
      // binds, so a pattern with one unservable name reports that name
      // instead of half-binding the ones ahead of it.
      const reads: { el: ts.BindingElement; value: IrExpr }[] = [];
      for (const el of pattern.elements) {
        if (el.name === undefined) continue;
        const prop = el.propertyName ?? el.name;
        const propName =
          ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
            ? patternKeyNameOf(L, prop as ts.PropertyName)
            : null;
        if (propName === null) {
          L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
        }
        const read = unionFieldReadAt(L, el, srcRef(), propName);
        if (read === null) {
          L.unsupported(
            "SC1031",
            el,
            `destructuring '${propName}' off a union-typed source (every arm must be a record ` +
              `answering '${propName}', exactly as a '.${propName}' read on the same value must — ` +
              `narrow to a single arm first)`,
          );
        }
        reads.push({ el, value: read });
      }
      for (const { el, value } of reads) {
        L.bindPatternTarget(el.name!, el.initializer ? applyBindingDefault(L, el, value) : value, isLet, out);
      }
      return;
    }
    // An AbortController / AbortSignal source: each name is the same handle read the `.signal` / `.aborted` / `.reason` spelling lowers to.
    if (srcType.kind === "abortController" || srcType.kind === "abortSignal") {
      const reads: { el: ts.BindingElement; value: IrExpr }[] = [];
      for (const el of pattern.elements) {
        if (el.name === undefined || el.dotDotDotToken !== undefined || el.initializer !== undefined) break;
        const prop = el.propertyName ?? el.name;
        const name = ts.isIdentifier(prop) || ts.isStringLiteralLike(prop) ? prop.text : null;
        const value = name === null ? null : abortHandleRead(srcRef(), name, locOf(el));
        if (value === null) break;
        reads.push({ el, value });
      }
      if (reads.length === pattern.elements.length) {
        for (const { el, value } of reads) L.bindPatternTarget(el.name!, value, isLet, out);
        return;
      }
    }
    if (srcType.kind !== "record") {
      L.unsupported(
        "SC1031",
        pattern,
        srcType.kind === "object"
          ? "object destructuring of class instances (read the fields directly — accessors make the desugar observable)"
          : `object destructuring of non-record values (the source is ${srcType.kind}-typed)`,
      );
    }
    const shape = L.shapes.get(srcType.shapeId);
    if (!shape) throw new Error(`lowerer bug: destructuring unknown shape ${srcType.shapeId}`);
    for (const el of pattern.elements) {
      if (el.name === undefined) continue; // 7 spells elisions as nameless elements
      // `{ a, ...rest }`: the rest binds a FRESH record of the unconsumed
      // fields (JS's CopyDataProperties makes a fresh object too, own
      // enumerable values copied at destructure time), the checker's own
      // rest type naming exactly which fields remain.
      if (el.dotDotDotToken) {
        L.bindPatternTarget(el.name, objectRestValue(L, el, srcRef, srcType, shape), isLet, out);
        continue;
      }
      const prop = el.propertyName ?? el.name;
      // Identifier keys spell themselves; string/numeric-literal and
      // FOLDABLE computed keys (`{ [k]: v }` where k's checker type
      // spells one property name — pure expressions only) resolve to the
      // same static field name tsc late-bound. Runtime-valued keys fence.
      const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
        ? patternKeyNameOf(L, prop as ts.PropertyName)
        : null;
      if (propName === null) {
        L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
      }
      // An ACCESSOR property (%get:/%set: closure slots): the element's
      // read IS a getter call — once, at the element's pattern position
      // (JS reads destructured properties left to right). A setter-only
      // property keeps the read fence (Node binds undefined, which the
      // property's type cannot hold).
      const getSlotT = shape.fields.find((f) => f.name === `%get:${propName}`)?.type;
      if (getSlotT !== undefined || shape.fields.some((f) => f.name === `%set:${propName}`)) {
        if (getSlotT?.kind !== "func") {
          L.unsupported(
            "SC1031",
            el,
            `destructuring the setter-only property '${propName}' (Node would bind undefined)`,
          );
        }
        const loc = locOf(el);
        const closure: IrExpr = { kind: "recordGet", obj: srcRef(), shapeId: srcType.shapeId, field: `%get:${propName}`, type: getSlotT, loc };
        // The getter call IS the element's read; a default applies to its
        // RESULT exactly like a data field's (undefined-arm test, lazy).
        // The result lands in a hidden temp first: the default's ternary
        // mentions its operand twice (test + present arm), and the getter
        // must run ONCE (JS calls it once per element).
        let accessorValue: IrExpr = { kind: "callValue", callee: closure, args: [], type: getSlotT.ret, loc };
        if (el.initializer) {
          const got = L.declareHiddenLocal("%dget", accessorValue.type);
          out.push({ kind: "varDecl", localId: got.id, init: accessorValue, loc });
          accessorValue = applyBindingDefault(L, el, { kind: "varRef", localId: got.id, type: accessorValue.type, loc });
        }
        L.bindPatternTarget(el.name, accessorValue, isLet, out);
        continue;
      }
      const fieldType = shape.fields.find((f) => f.name === propName)?.type;
      if (!fieldType && shape.indexValue !== undefined && !shape.tuple) {
        // An UNDECLARED key of an INDEX-SIGNATURE shape (`const { m, n, p }
        // = ....groups` over `{ [key: string]: string }` — the groups
        // record, `Record<string, T>` tables generally): the overflow-map
        // read, exactly the dot access's recordKeyGet — a missing key
        // traps when the value type carries no undefined arm (the checker
        // claimed V), or binds the undefined arm (where a default applies
        // like any field's).
        const loc = locOf(el);
        // SCRIPTC_KEYREAD_CENSUS, the FOURTH keyed-read seat: a
        // DESTRUCTURING binding of an undeclared key. It is a real source
        // read with a real miss path and no census hook stood here, so
        // every one of these landed in the study's unattributed pile.
        if (process.env["SCRIPTC_KEYREAD_CENSUS"]) {
          const iv = shape.indexValue;
          const armedRead = iv.kind === "union" && L.armTag(iv.unionId, UNDEFINED_T) >= 0;
          recordKeyReadRow(L.checker as never, el, {
            file: loc.file,
            start: loc.start,
            key: propName,
            shapeId: String(srcType.shapeId),
            valueType: L.fmt(iv),
            readArmed: armedRead,
            abortCapable: !armedRead,
          });
        }
        let value: IrExpr = {
          kind: "recordKeyGet",
          obj: srcRef(),
          shapeId: srcType.shapeId,
          key: { kind: "strLit", value: propName, type: STRING, loc },
          overflowOnly: true,
          type: shape.indexValue,
          loc,
        };
        if (el.initializer) {
          value = indexKeyDefault(L, el, el.initializer, srcRef, srcType.shapeId, shape.indexValue, propName, patternBindingType(L, el.name), loc);
        }
        L.bindPatternTarget(el.name, value, isLet, out);
        continue;
      }
      if (!fieldType) {
        // The pattern names a field the source SHAPE does not carry —
        // `for (let {x = 1} of [{}])` (signature 08): tsc types the binding
        // from the DEFAULT, and under JS the read is always undefined, so
        // the default IS the binding when one exists (nested patterns
        // destructure it). Without a default there is no value these
        // bindings' types can hold — a named fence, never a lowerer-bug
        // throw.
        if (el.initializer) {
          const bodyT = patternBindingType(L, el.name);
          if (bodyT && bodyT.kind !== "void") {
            L.bindPatternTarget(el.name, L.lowerExprExpecting(el.initializer, bodyT), isLet, out);
            continue;
          }
        }
        L.unsupported(
          "SC1031",
          el,
          `destructuring the field '${propName}' the source's shape does not carry`,
        );
      }
      const loc = locOf(el);
      let value: IrExpr = {
        kind: "recordGet",
        obj: srcRef(),
        shapeId: srcType.shapeId,
        field: propName,
        type: fieldType,
        loc,
      };
      // `{ tld = "localhost" }`: the element default applies exactly when
      // the field holds the undefined arm — the same undefined test and
      // narrow/retag as a defaulted parameter's prologue (declareParams).
      // The default evaluates LAZILY (ternary arm), in element order, so
      // it may reference names bound by EARLIER elements (`{ tld =
      // "localhost", tlds = [tld] }` — JS's left-to-right rule; the
      // earlier locals are already declared). A default on a field with
      // no undefined arm is dead code and never evaluates, exactly JS.
      // Nested-pattern targets take the same defaulted value and
      // destructure it (bindPatternTarget recurses).
      if (el.initializer) value = applyBindingDefault(L, el, value);
      L.bindPatternTarget(el.name, value, isLet, out);
    }
  }

/** The type a pattern element binds at — the checker's type of the bound
   * identifier, or of the nested pattern itself (its implied type). Null
   * when the type has no static mapping (the caller fences). */
  function patternBindingType(L: Lowerer, name: ts.BindingName): IrType | null {
    return L.mapTypeOf(L.typeOf(name));
  }

  /** Whether a TypeScript object pattern over a CHECKED-DYNAMIC source
   * binds ONLY dyn — the gate that lets the JS lane's dyn destructure
   * serve TS files too (the branch in lowerBindingPattern).
   *
   * The branch's reads are Node-exact for every receiver kind (measured
   * against v25.9.0: a number, a string, a bool, a function, an array and
   * an absent member all answer `undefined`; an object answers its member;
   * null and undefined throw a TypeError). What is NOT exact is what
   * happens AFTER the read when the binding's own type is something else:
   * bindPatternTarget coerces the dyn into it, which for a concrete type
   * is a dynCheck that TRAPS where JS binds undefined. That is the trade
   * this predicate refuses to make -- a refusal costs a diagnostic, a trap
   * is a wrong answer that ships.
   *
   * So an identifier binding is admitted only when its own checker type
   * maps to dyn (or to nothing at all, which bindPatternTarget's dynStays
   * rule also binds dyn): then `type` is DYN, the coercion is the
   * identity, and no check is inserted. A nested OBJECT pattern recurses.
   * Everything else -- a rest element (fenced inside the branch anyway), a
   * nested ARRAY pattern, a binding the checker types concretely (the
   * `number & { low; high }` protobuf-Long shape is the live one) -- keeps
   * the fence.
   *
   * JavaScript files never consult this: there every binding is `any`, so
   * the answer is uniformly dyn and the branch has served them since it
   * was written. */
  /** The pattern is the left side of `const { a, b } = await import("pkg")` (or the un-awaited promise's result): its source is a module namespace. */
  function patternDestructuresImportNamespace(pattern: ts.ObjectBindingPattern): boolean {
    const decl = pattern.parent;
    if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return false;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isAwaitExpression(init)) return false;
    let inner: ts.Expression = init.expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    return ts.isCallExpression(inner) && inner.expression.kind === ts.SyntaxKind.ImportKeyword;
  }

  function dynObjectPatternBindsOnlyDyn(L: Lowerer, pattern: ts.ObjectBindingPattern): boolean {
    for (const el of pattern.elements) {
      if (el.name === undefined) continue;
      if (el.dotDotDotToken !== undefined) return false;
      if (ts.isIdentifier(el.name)) {
        const t = patternBindingType(L, el.name);
        if (t !== null && t.kind !== "dyn") return false;
        continue;
      }
      if (ts.isObjectBindingPattern(el.name)) {
        if (!dynObjectPatternBindsOnlyDyn(L, el.name)) return false;
        continue;
      }
      return false;
    }
    return true;
  }

/** The STATIC property name of a destructuring key: identifiers spell
   * themselves, string/numeric-literal keys and COMPUTED keys fold through
   * foldedStringKeyOf — pure single-name expressions only (`{ [k]: v }`
   * where k's checker type spells one property name; tsc late-bound the
   * source's field under exactly that name, and pure keys make skipping
   * the evaluation exact). Null for runtime-valued keys — the callers
   * fence, or route island sources to the engine pattern. */
  export function patternKeyNameOf(L: Lowerer, prop: ts.PropertyName): string | null {
    if (ts.isIdentifier(prop) || ts.isPrivateIdentifier(prop)) return prop.text;
    if (ts.isComputedPropertyName(prop)) return L.foldedStringKeyOf(prop.expression);
    // A numeric-literal key spells JS's canonical ToPropertyKey form
    // directly (`{ 2: x }` names the field "2") — a pattern position is
    // not an expression, so the checker-type fold below does not apply.
    if (ts.isNumericLiteral(prop)) return String(Number(prop.text));
    if (ts.isStringLiteral(prop) || ts.isNoSubstitutionTemplateLiteral(prop)) {
      return L.foldedStringKeyOf(prop);
    }
    return null;
  }

/** True when the CHECKER types this expression as a string in every arm
   * (unions of string-likes included). The IR carries builtin IDENTITY
   * TOKENS as strings too (`globalThis.crypto` taken as a value in a JS
   * file, or a local that adopted such a value's carrier type), and those
   * must never reach the string-source destructuring lowerings — the
   * callers fence with the checker's own type name instead. */
  function checkerStringSource(L: Lowerer, e: ts.Expression): boolean {
    const stringLike = (t: ts.Type): boolean => {
      if ((t.flags & ts.TypeFlags.StringLike) !== 0) return true;
      if (t.isUnionType()) return ts.constituentTypes(t).every(stringLike);
      return false;
    };
    return stringLike(L.typeOf(e));
  }

/** True when a pattern over a STRING source lowers statically whole —
   * every element a form the chars-array/wrapper-read desugars carry.
   * Array patterns take positions, holes, defaults, rest (a nested rest
   * pattern must be an ARRAY pattern — it destructures the packed
   * string[]), and nested patterns, whose elements are single code
   * points and recurse through this same test. Object patterns take
   * `length` bindings — shorthand, renamed, or (dead-)defaulted.
   * Anything else — wrapper methods, computed keys, rest over the
   * wrapper — keeps the engine gate (--dynamic runs the real pattern;
   * a static build reports the dynamic-family choice). */
  function staticStringPattern(L: Lowerer, pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern): boolean {
    if (ts.isArrayBindingPattern(pattern)) {
      return pattern.elements.every((el) => {
        if (ts.isOmittedExpression(el) || el.name === undefined) return true;
        if (el.dotDotDotToken) {
          // The rest binds string[]: identifier targets and nested ARRAY
          // patterns ride the array machinery; an object pattern over the
          // packed array keeps its fence.
          return ts.isIdentifier(el.name) || ts.isArrayBindingPattern(el.name);
        }
        if (ts.isIdentifier(el.name)) return true;
        return staticStringPattern(L, el.name);
      });
    }
    return pattern.elements.every((el) => {
      if (el.name === undefined) return true;
      if (el.dotDotDotToken || !ts.isIdentifier(el.name)) return false;
      const prop = el.propertyName ?? el.name;
      const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
        ? patternKeyNameOf(L, prop as ts.PropertyName)
        : null;
      return propName === "length";
    });
  }

/** The stdlib globals whose members destructure to MEMBER identity
   * tokens: the OPAQUE globals — no member of theirs has a lowered
   * surface, so a token binding trades the eager pattern fence for the
   * per-site token rules and loses nothing. Globals with REAL member
   * surfaces (Math.max, JSON.stringify, process.env, console.log) stay
   * OUT: their detached members would ride the token's quiet
   * own-property-undefined reads where the property spelling works, so
   * those patterns keep an eager fence naming the global. `console` is
   * the one split surface: its five CALL members fence by name, while
   * the rest (`Console` — the suite's constructor-identity probe) have
   * no surface to lose and bind tokens. */
  const TOKEN_OPAQUE_GLOBALS: ReadonlySet<string> = new Set(["crypto"]);
  const CONSOLE_CALL_MEMBERS: ReadonlySet<string> = new Set(["log", "info", "debug", "error", "warn"]);

/** `const { subtle } = globalThis.crypto`, `const { Console } = console`,
   * `const { crypto } = globalThis` — an object pattern over a STDLIB
   * GLOBAL in a JavaScript file (the suite's webcrypto/console
   * prologues): the identifier chokepoint's identity-token rule, one
   * member deep. The global taken as a value is an opaque token, and a
   * member taken off an OPAQUE global is the same kind of value — one
   * global, one member, one interned string — so plain elements bind
   * MEMBER tokens (`[builtin crypto.subtle]`), and identity flows agree
   * across destructures of the same member. A member of GLOBALTHIS that
   * is itself a canonical global (`const { crypto } = globalThis` —
   * `declare var` globals are properties of `typeof globalThis`,
   * stdlib-provenance-checked so user script globals stay out) binds the
   * global's OWN token, byte-equal to the bare and property spellings'
   * answers, AND registers in stdlibGlobalAliases — the destructured
   * twin of stdlibGlobalAliasDecl — so receiver-position uses resolve
   * through every surface exactly like the bare global (`const { Math }
   * = globalThis; Math.max(...)` is Math.max). What a token cannot do
   * meets the per-site rules lazily at each USE — member reads answer
   * the wrapper's own-property undefined, calls throw Node-shaped
   * is-not-a-function TypeErrors — at the use's own line, where the
   * pattern-level fence killed the program at the destructure.
   *
   * Everything this rule does NOT claim over a stdlib-global source
   * fences HERE, naming the global — never the token's carrier string
   * type: rest (the member set is not statically enumerable), defaults
   * (member presence is not statically testable), nested patterns,
   * computed keys, members of the SURFACED globals (detached members
   * lose their receiver-keyed lowerings), and `var`/TDZ-predeclared/
   * pre-registered bindings whose slots no token can inhabit. Null only
   * when the source is not a stdlib global at all, or in TypeScript
   * files (the identifier chokepoint fences the global there first). */
  function stdlibGlobalTokenDestructure(L: Lowerer, decl: ts.VariableDeclaration, isLet: boolean): IrStmt[] | null {
    if (decl.initializer === undefined || !isJsSourceFile(decl.getSourceFile())) return null;
    const globalName = stdlibGlobalNameOf(L, decl.initializer);
    if (globalName === null) return null;
    if (!ts.isObjectBindingPattern(decl.name)) {
      L.unsupported(
        "SC1031",
        decl.name,
        `array destructuring of the builtin global '${globalName}' (builtin globals are not iterable)`,
      );
    }
    if (isVarDeclared(decl)) {
      L.unsupported("SC1031", decl.name, `var-declared patterns over the builtin global '${globalName}'`);
    }
    const srcT = L.typeOf(decl.initializer);
    const binds: { name: ts.Identifier; token: string; alias: string | null; g: IrGlobal | undefined }[] = [];
    for (const el of decl.name.elements) {
      if (el.name === undefined) continue;
      if (el.dotDotDotToken) {
        L.unsupported("SC1031", el, `rest bindings over the builtin global '${globalName}' (the member set is not statically enumerable)`);
      }
      if (el.initializer !== undefined) {
        L.unsupported("SC1031", el, `binding defaults over the builtin global '${globalName}' (member presence is not statically testable)`);
      }
      if (!ts.isIdentifier(el.name)) {
        L.unsupported("SC1031", el, `nested patterns over the builtin global '${globalName}'`);
      }
      const prop = el.propertyName ?? el.name;
      const propName = ts.isIdentifier(prop) || ts.isComputedPropertyName(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)
        ? patternKeyNameOf(L, prop as ts.PropertyName)
        : null;
      if (propName === null) {
        L.unsupported("SC1031", el, "destructuring with computed keys that do not fold to one property name");
      }
      let token: string;
      let alias: string | null = null;
      if (globalName === "globalThis") {
        // The member must BE a stdlib global (user script vars are
        // properties of `typeof globalThis` too — their values are real
        // and this rule has none to give).
        const member = L.checker.getPropertyOfType(srcT, propName);
        if (member === undefined || !L.isStdlibSymbol(member)) {
          L.unsupported("SC1031", el, `destructuring the non-builtin member '${propName}' of 'globalThis'`);
        }
        const canonical = member.name === "global" ? "globalThis" : member.name;
        token = `[builtin ${canonical}]`;
        alias = canonical;
      } else if (globalName === "console" && !CONSOLE_CALL_MEMBERS.has(propName)) {
        token = `[builtin console.${propName}]`;
      } else if (TOKEN_OPAQUE_GLOBALS.has(globalName)) {
        token = `[builtin ${globalName}.${propName}]`;
      } else {
        L.unsupported(
          "SC1031",
          el,
          `destructuring the member '${propName}' of the builtin global '${globalName}' (a detached member loses its receiver-keyed lowering — call it through the global)`,
        );
      }
      const symbol = L.checker.getSymbolAtLocation(el.name);
      if (!symbol || L.tdzPredeclared.has(symbol)) {
        L.unsupported("SC1031", el, `bindings with predeclared slots over the builtin global '${globalName}'`);
      }
      const g = L.globalsBySymbol.get(symbol);
      if (g !== undefined && g.type.kind !== "string" && g.type.kind !== "dyn") {
        L.unsupported("SC1031", el, `bindings with '${L.fmt(g.type)}' storage over the builtin global '${globalName}'`);
      }
      binds.push({ name: el.name, token, alias, g });
    }
    const out: IrStmt[] = [];
    for (const b of binds) {
      const loc = locOf(b.name);
      if (b.alias !== null) {
        const symbol = L.checker.getSymbolAtLocation(b.name);
        if (symbol) L.noteStdlibGlobalAlias(symbol, b.alias);
      }
      // A global whose VALUE is a real object rather than a token binds
      // that object here too. `const { Uint8Array } = globalThis` and the
      // bare `Uint8Array` are ONE global; a token here would make
      // `typeof` answer "string" through one spelling and "function"
      // through the other, which is the identity divergence this rule
      // exists to prevent.
      const obj = b.alias !== null ? ctorObjectGlobalValue(L, b.alias, loc) : null;
      const value: IrExpr = obj ?? { kind: "strLit", value: b.token, type: STRING, loc };
      if (b.g !== undefined) {
        out.push({ kind: "assign", localId: b.g.id, value: L.coerceInto(b.name, value, b.g.type), loc });
      } else {
        const local = L.declareLocal(b.name, b.name.text, value.type, isLet);
        out.push({ kind: "varDecl", localId: local.id, init: value, loc });
      }
    }
    return out;
  }

/** `x = dflt` on a pattern position whose source value always EXISTS
   * (tuple positions, record fields): JS evaluates the default exactly
   * when the value is undefined — the undefined-arm ternary, lazy, so
   * earlier elements' bindings are referenceable and a default on a value
   * with no undefined arm is dead code that never evaluates (both JS's
   * rules; null never triggers a default). Returns the defaulted value at
   * the binding's own type — identifier bindings and nested patterns
   * alike (the caller's bindPatternTarget recurses through the latter). */
  function applyBindingDefault(L: Lowerer, el: ts.BindingElement, value: IrExpr): IrExpr {
    const name = el.name!; // callers skip nameless elisions
    if (value.type.kind === "dyn") return dynDefault(L, el, el.initializer!, value, patternBindingType(L, name));
    if (value.type.kind !== "union") return value; // no undefined arm: dead default
    if (L.armTag(value.type.unionId, UNDEFINED_T) < 0) return value;
    const bodyT = patternBindingType(L, name);
    if (!bodyT || bodyT.kind === "void") L.badType(name, L.typeOf(name));
    return undefArmDefault(L, el, el.initializer!, value, bodyT);
  }

/** The undefined-arm default core: `value` (a union carrying an undefined
   * arm) tests for that arm; the default expression fills it, a present
   * value narrows/re-tags into `bodyT`. Shared by pattern elements,
   * destructuring assignment, and the array-position bounds machinery. */
  function undefArmDefault(L: Lowerer, blame: ts.Node, init: ts.Expression, value: IrExpr, bodyT: IrType): IrExpr {
    const fieldType = value.type;
    if (fieldType.kind === "dyn") return dynDefault(L, blame, init, value, bodyT);
    if (fieldType.kind !== "union") return value; // no undefined arm: dead default
    const undefTag = L.armTag(fieldType.unionId, UNDEFINED_T);
    if (undefTag < 0) return value;
    const loc = value.loc;
    const isUndef: IrExpr = { kind: "unionIsTag", unionId: fieldType.unionId, tag: undefTag, negated: false, value, type: BOOL, loc };
    if (typeEquals(bodyT, fieldType)) {
      // The default may ITSELF be undefined-armed: the binding keeps the
      // full union, present values pass through unchanged.
      const dflt = L.lowerExprExpecting(init, bodyT);
      return { kind: "ternary", cond: isUndef, then: dflt, else_: value, type: bodyT, loc };
    }
    let present: IrExpr | null = null;
    if (bodyT.kind === "union") {
      const retag = L.unionRetagHelper(fieldType.unionId, bodyT.unionId, loc);
      if (retag) present = { kind: "call", callee: retag, args: [value], type: bodyT, loc };
    } else {
      // Single-arm binding: sound only when the field is exactly
      // `bodyT | undefined` — a wider field keeps the fence (a narrow
      // would misread a stranded arm).
      const def = L.unions.get(fieldType.unionId);
      const tag = L.armTag(fieldType.unionId, bodyT);
      if (def && def.arms.length === 2 && tag >= 0) {
        present = { kind: "unionNarrow", unionId: fieldType.unionId, tag, value, type: bodyT, loc };
      }
    }
    if (!present) {
      L.unsupported(
        "SC1031",
        blame,
        `defaults binding '${L.fmt(fieldType)}' fields as '${L.fmt(bodyT)}'`,
      );
    }
    const dflt = L.lowerExprExpecting(init, bodyT);
    return { kind: "ternary", cond: isUndef, then: dflt, else_: present, type: bodyT, loc };
  }

/** The default over a checked-dynamic read (a property of a `Record<string, unknown>`, an `unknown` field): it fires on the
   * dyn undefined only (null keeps), and its expression runs only then. The read runs once. */
  function dynDefault(L: Lowerer, blame: ts.Node, init: ts.Expression, value: IrExpr, targetT: IrType | null): IrExpr {
    const loc = value.loc;
    const bodyT = targetT && targetT.kind !== "void" ? targetT : DYN;
    const got = L.declareHiddenLocal("%dflt", DYN);
    const ref = (): IrExpr => ({ kind: "varRef", localId: got.id, type: DYN, loc });
    const dflt = bodyT.kind === "dyn" ? L.coerceToExpected(L.lowerExpr(init), DYN) : L.lowerExprExpecting(init, bodyT);
    if (bodyT.kind === "dyn" && dflt.type.kind !== "dyn") {
      L.unsupported("SC1031", blame, `defaults of '${L.fmt(dflt.type)}' type over checked-dynamic sources (the value cannot convert into the checked-dynamic tree)`);
    }
    const present = bodyT.kind === "dyn" ? ref() : L.coerceInto(blame, ref(), bodyT);
    const cond: IrExpr = { kind: "dynTest", test: "undefined", value: ref(), type: BOOL, loc };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: got.id, init: value, loc }],
      result: { kind: "ternary", cond, then: dflt, else_: present, type: bodyT, loc },
      type: bodyT,
      loc,
    };
  }

/** A defaulted read of a key an index-signature shape does not declare, where the value type carries no `undefined`: a
   * missing key takes the default (the plain keyed read would throw there). An inherited key of a crossed record counts as
   * present. A dyn or undefined-armed value type needs no test: the read itself answers undefined. */
  function indexKeyDefault(L: Lowerer, blame: ts.Node, init: ts.Expression, srcRef: () => IrExpr, shapeId: string,
    valueT: IrType, key: string, targetT: IrType | null, loc: SrcLoc,): IrExpr {
    const keyLit = (): IrExpr => ({ kind: "strLit", value: key, type: STRING, loc });
    const read: IrExpr = { kind: "recordKeyGet", obj: srcRef(), shapeId, key: keyLit(), overflowOnly: true, type: valueT, loc };
    if (valueT.kind === "dyn") return dynDefault(L, blame, init, read, targetT);
    if (!targetT || targetT.kind === "void") L.unsupported("SC1031", blame, `a default for the '${key}' entry whose binding type has no static mapping`);
    if (valueT.kind === "union" && L.armTag(valueT.unionId, UNDEFINED_T) >= 0) return undefArmDefault(L, blame, init, read, targetT);
    const cond: IrExpr = {
      kind: "logical",
      op: "||",
      left: { kind: "recordOvfHas", obj: srcRef(), shapeId, key: keyLit(), type: BOOL, loc },
      right: { kind: "recordProtoHasKey", obj: srcRef(), shapeId, key: keyLit(), type: BOOL, loc },
      type: BOOL,
      loc,
    };
    return { kind: "ternary", cond, then: L.coerceInto(blame, read, targetT), else_: L.lowerExprExpecting(init, targetT), type: targetT, loc };
  }

/** `[a = dflt]` over an ARRAY source: the default fires when the position
   * is past the end OR holds undefined (JS's one rule — both spell the
   * read as undefined there), so the defaulted read carries a bounds test
   * where the plain read would trap (the array divergence's carve-out).
   * Elements with an undefined arm land in a hidden temp first (in-bounds
   * undefined and past-the-end collapse to the same arm), then the
   * ordinary undefined-arm default applies. */
  function arrayPositionDefault(L: Lowerer, el: ts.BindingElement, read: IrExpr,
    srcRef: () => IrExpr,
    index: number,
    elemT: IrType,
    out: IrStmt[],): IrExpr {
    const name = el.name!; // callers skip nameless elisions
    // An any[] element binds as the dyn tier whatever the checker spells
    // (`any` has no static mapping, so patternBindingType would refuse it).
    const bodyT = elemT.kind === "dyn" ? DYN : patternBindingType(L, name);
    if (!bodyT || bodyT.kind === "void") L.badType(name, L.typeOf(name));
    return arrayPositionDefaultValue(L, name, el.initializer!, read, srcRef, index, elemT, bodyT, out);
  }

/** `[p, q] = arr` with no default, `q` possibly past the end (Node binds
   * undefined). The binding takes the answer `const q = arr[1]` takes: a
   * number reads the number-undefined marker, an element type that has
   * undefined (a `T | undefined` union, dyn) reads it, and a binding the
   * program tests against undefined widens to `T | undefined`. Null keeps
   * the plain read, which traps past the end (no representation). */
  function arrayPositionMaybeAbsent(L: Lowerer, el: ts.BindingElement, srcRef: () => IrExpr, index: number, elemT: IrType): IrExpr | null {
    const source = srcRef();
    if (source.type.kind !== "array") return null;
    const arr = source as IrExpr & { type: { kind: "array" } };
    const loc = locOf(el);
    const at: IrExpr = { kind: "numLit", value: index, type: F64, loc };
    if (elemT.kind === "f64") return { kind: "arrayGet", arr, index: at, type: elemT, holeOnMiss: true, loc };
    if (elemT.kind === "dyn" || (elemT.kind === "union" && L.armTag(elemT.unionId, UNDEFINED_T) >= 0)) {
      const miss = L.unassignedSlotInit(elemT, loc);
      if (miss === null) return null;
      const inRange: IrExpr = { kind: "arrIntrinsic", method: "hasIndex", receiver: arr, args: [at], type: BOOL, loc };
      return { kind: "ternary", cond: inRange, then: { kind: "arrayGet", arr, index: at, type: elemT, loc }, else_: miss, type: elemT, loc };
    }
    if (elemT.kind !== "string" && elemT.kind !== "bool" && elemT.kind !== "object" && elemT.kind !== "record") return null;
    const name = el.name as ts.Identifier;
    const symbol = L.checker.getSymbolAtLocation(name);
    if (!symbol) return null;
    // A file-scope binding's slot was decided at registration (lyingElementWidens).
    if (L.globalsBySymbol.has(symbol) ? !L.bangSymbols.has(symbol) : !L.bindHasEvidence(el)) return null;
    const own = L.mapTypeOf(L.typeOf(name));
    if (own === null || !typeEquals(own, elemT)) return null;
    const safe = lowerNpmStaticSafeIndexRead(L, arr, at, loc);
    if (safe === null) return null;
    L.bangSymbols.add(symbol);
    return safe;
  }

/** `[[a], {b}] = arr`: a nested pattern over a position past the end is a
   * catchable TypeError in Node. */
  function nestedPatternPresent(L: Lowerer, pattern: ts.BindingPattern, srcRef: () => IrExpr, index: number): IrStmt {
    const loc = locOf(pattern);
    const first = pattern.elements[0];
    const key = first !== undefined && ts.isObjectBindingPattern(pattern) && ts.isBindingElement(first)
      ? (first.propertyName ?? first.name) : undefined;
    const message = ts.isArrayBindingPattern(pattern)
      ? "undefined is not iterable (cannot read property Symbol(Symbol.iterator))"
      : key !== undefined && ts.isIdentifier(key)
        ? `Cannot read properties of undefined (reading '${key.text}')`
        : "Cannot destructure 'undefined' as it is undefined.";
    const at: IrExpr = { kind: "numLit", value: index, type: F64, loc };
    const inRange: IrExpr = { kind: "arrIntrinsic", method: "hasIndex", receiver: srcRef(), args: [at], type: BOOL, loc };
    return { kind: "if", cond: inRange, then: [], else_: [strandTrap(message, loc)], loc };
  }

/** The array-position default core (the bounds test + undefined-arm
   * machinery), shared with destructuring ASSIGNMENT, whose target type
   * arrives from the existing binding instead of the checker. */
  function arrayPositionDefaultValue(L: Lowerer, blame: ts.Node, init: ts.Expression, read: IrExpr,
    srcRef: () => IrExpr,
    index: number,
    elemT: IrType,
    bodyT: IrType,
    out: IrStmt[],): IrExpr {
    const loc = read.loc;
    // The unit-only element (a declared-empty-tuple source riding the
    // array representation): every read is undefined — the default IS the
    // binding.
    if (isUnitType(elemT)) {
      return L.lowerExprExpecting(init, bodyT);
    }
    const source = srcRef();
    const length: IrExpr = source.type.kind === "bytes"
      ? {
          kind: "bytesIntrinsic",
          method: "length",
          receiver: source,
          args: [],
          type: F64,
          loc,
        }
      : {
          kind: "arrIntrinsic",
          method: "length",
          receiver: source,
          args: [],
          type: F64,
          loc,
        };
    const inRange: IrExpr = {
      kind: "bin",
      op: "<",
      left: { kind: "numLit", value: index, type: F64, loc },
      right: length,
      type: BOOL,
      loc,
    };
    if (elemT.kind === "dyn") {
      // A dyn element: out of range reads undefined, and so does an undefined
      // element; either takes the default (the dyn undefined test).
      const tmp = L.declareHiddenLocal("%delem", DYN);
      out.push({
        kind: "varDecl",
        localId: tmp.id,
        init: { kind: "ternary", cond: inRange, then: read, else_: dynUndefinedExpr(loc), type: DYN, loc },
        loc,
      });
      const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: DYN, loc };
      const dflt = L.lowerExprExpecting(init, DYN);
      return {
        kind: "ternary",
        cond: { kind: "dynTest", test: "undefined", value: ref, type: BOOL, loc },
        then: dflt,
        else_: ref,
        type: DYN,
        loc,
      };
    }
    const undefTag = elemT.kind === "union" ? L.armTag(elemT.unionId, UNDEFINED_T) : -1;
    if (elemT.kind === "union" && undefTag >= 0) {
      const wrapped = L.wrappedUndefined(elemT, loc);
      if (!wrapped) L.badType(blame, L.typeOf(blame)); // defensive: the arm was just found
      const tmp = L.declareHiddenLocal("%delem", elemT);
      out.push({
        kind: "varDecl",
        localId: tmp.id,
        init: { kind: "ternary", cond: inRange, then: read, else_: wrapped, type: elemT, loc },
        loc,
      });
      return undefArmDefault(L, blame, init, { kind: "varRef", localId: tmp.id, type: elemT, loc }, bodyT);
    }
    // No undefined arm in bounds: the default fires exactly past the end. A STRING element can still be the ABSENT string (a
    // regex or split capture that did not participate: Node's undefined), which fires it too.
    return {
      kind: "ternary",
      cond: elemT.kind === "string" && read.type.kind === "string"
        ? { kind: "logical", op: "&&", left: inRange, right: { kind: "unary", op: "!", operand: { kind: "libCall", fn: "str.isAbsent", args: [read], type: BOOL, loc }, type: BOOL, loc }, type: BOOL, loc }
        : inRange,
      then: L.coerceInto(blame, read, bodyT),
      else_: L.lowerExprExpecting(init, bodyT),
      type: bodyT,
      loc,
    };
  }

/** The fresh tail for `[head, ...rest]` over a TUPLE source, packed under
   * the checker's own rest type: an ARRAY of the remaining positions (each
   * read coercing into the element type) or a tuple RECORD when the
   * positions stay heterogeneous. Both are fresh copies — exactly JS's
   * surplus packing, which builds a new array. */
  function tupleRestValue(L: Lowerer, el: ts.BindingElement,
    srcRef: () => IrExpr,
    srcType: IrType & { kind: "record" },
    shape: { fields: readonly { name: string; type: IrType }[] },
    from: number,): IrExpr {
    if (el.initializer) {
      L.unsupported("SC1031", el, "defaults on rest elements"); // tsc rejects; defensive
    }
    const restT = patternBindingType(L, el.name!); // callers skip nameless elisions
    return tupleTailValue(L, el, srcRef, srcType, shape, from, restT);
  }

/** The tuple-tail packing core, shared with destructuring ASSIGNMENT
   * (whose rest type arrives from the existing binding). */
  function tupleTailValue(L: Lowerer, blame: ts.Node,
    srcRef: () => IrExpr,
    srcType: IrType & { kind: "record" },
    shape: { fields: readonly { name: string; type: IrType }[] },
    from: number,
    restT: IrType | null,): IrExpr {
    const loc = locOf(blame);
    const reads: IrExpr[] = [];
    for (let j = from; j < shape.fields.length; j++) {
      const field = shape.fields.find((f) => f.name === String(j));
      if (!field) break; // defensive: tuple shapes are densely positional
      reads.push({ kind: "recordGet", obj: srcRef(), shapeId: srcType.shapeId, field: field.name, type: field.type, loc });
    }
    if (restT?.kind === "array") {
      return {
        kind: "arrayLit",
        elems: reads.map((r) => L.coerceInto(blame, r, restT.elem)),
        type: restT,
        loc,
      };
    }
    if (restT?.kind === "record") {
      const restShape = L.shapes.get(restT.shapeId);
      if (restShape?.tuple && restShape.fields.length === reads.length) {
        return {
          kind: "recordLit",
          fields: reads.map((r, j) => {
            const f = restShape.fields.find((x) => x.name === String(j))!;
            return { name: f.name, value: L.coerceInto(blame, r, f.type) };
          }),
          type: restT,
          loc,
        };
      }
    }
    L.unsupported(
      "SC1031",
      blame,
      restT
        ? `rest elements packing this tuple's tail as '${L.fmt(restT)}'`
        : "rest elements whose packed type has no static mapping",
    );
  }

/** The fresh record for `{ a, ...rest }` over a RECORD source: the
   * checker's rest type names exactly the unconsumed fields, and each
   * copies out of the source at destructure time (JS's CopyDataProperties
   * is a fresh object of copied values too, so mutations through the rest
   * binding never reach the source — and records have no getters to make
   * the copy observable). Index-signature rest types keep a named fence:
   * their entries would need overflow packing, not field reads. */
  function objectRestValue(L: Lowerer, el: ts.BindingElement,
    srcRef: () => IrExpr,
    srcType: IrType & { kind: "record" },
    shape: { fields: readonly { name: string; type: IrType }[]; indexValue?: IrType },): IrExpr {
    const loc = locOf(el);
    const restT = patternBindingType(L, el.name!); // callers skip nameless elisions
    // A DYN rest type is the top-type spelling (`const { ...rest } = src`
    // where the checker's rest type is `{}` — every field consumed, or the
    // empty-source `const { ...empty } = {}`): CopyDataProperties still
    // builds a fresh object of the UNCONSUMED fields, so pack them as the
    // record they are and ride the ordinary record→dyn conversion into the
    // binding. Computed sibling keys would make the consumed set a runtime
    // fact, and reserved accessor slots are closures, not data — both fence.
    if (restT?.kind === "dyn") {
      const pattern = el.parent;
      const consumed = new Set<string>();
      let computedSibling = false;
      if (ts.isObjectBindingPattern(pattern)) {
        for (const sib of pattern.elements) {
          if (sib === el || sib.dotDotDotToken) continue;
          const key = sib.propertyName ?? sib.name;
          if (key && ts.isComputedPropertyName(key)) computedSibling = true;
          else if (key && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key))) consumed.add(key.text);
        }
      }
      const rem = shape.fields.filter((f) => !consumed.has(f.name));
      if (computedSibling || shape.indexValue || rem.some((f) => f.name.startsWith("%"))) {
        L.unsupported(
          "SC1031",
          el,
          computedSibling
            ? "rest bindings beside computed keys (the consumed set is a runtime fact)"
            : "rest bindings over index-signature or accessor shapes (the entries would need overflow packing)",
        );
      }
      const packedOf = (src: () => IrExpr): IrExpr => ({
        kind: "recordLit",
        presence: true,
        fields: rem.map((f) => ({
          name: f.name,
          value: { kind: "recordGet", obj: src(), shapeId: srcType.shapeId, field: f.name, type: f.type, loc } as IrExpr,
          ...restOwn(L, src(), srcType.shapeId, f, loc),
        })),
        type: { kind: "record", shapeId: L.shapes.intern(rem.map((f) => ({ name: f.name, type: f.type }))) },
        loc,
      });
      // VIEW GRANT: a view's rest is the OBJECT's own enumerable keys that no sibling consumed (an undeclared
      // key included), copied onto a table of its own - not the declared fields alone.
      if (L.isViewShape(srcType) && !computedSibling) {
        return L.viewSplit(
          srcRef(),
          DYN,
          (obj) => {
            const t = L.declareHiddenLocal("%rest", DYN);
            const tRef = (): IrExpr => ({ kind: "varRef", localId: t.id, type: DYN, loc });
            return {
              kind: "seqExpr",
              stmts: [
                { kind: "varDecl", localId: t.id, init: { kind: "libCall", fn: "dyn.assign", args: [{ kind: "dynObjLit", fields: [], type: DYN, loc }, obj], type: DYN, loc }, loc },
                ...[...consumed].map((c): IrStmt => ({
                  kind: "exprStmt",
                  expr: { kind: "libCall", fn: "dyn.keyDelete", args: [tRef(), { kind: "strLit", value: c, type: STRING, loc }], type: BOOL, loc },
                  loc,
                })),
              ],
              result: tRef(),
              type: DYN,
              loc,
            };
          },
          (rcv) => L.coerceInto(el, packedOf(() => ({ ...rcv })), DYN),
          loc,
        );
      }
      return L.coerceInto(el, packedOf(srcRef), DYN);
    }
    if (restT?.kind !== "record") {
      L.unsupported(
        "SC1031",
        el,
        restT
          ? `rest bindings packing the remaining fields as '${L.fmt(restT)}' (only plain record types pack)`
          : "rest bindings whose packed type has no static mapping (only plain record types pack)",
      );
    }
    const restShape = L.shapes.get(restT.shapeId);
    if (!restShape) throw new Error(`lowerer bug: rest binding over unknown shape ${restT.shapeId}`);
    if (restShape.indexValue || shape.indexValue) {
      L.unsupported("SC1031", el, "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)");
    }
    const fields = restShape.fields.map((f) => {
      const srcField = shape.fields.find((s) => s.name === f.name);
      if (!srcField) {
        L.unsupported("SC1031", el, `the rest field '${f.name}' the source's shape does not carry`);
      }
      const read: IrExpr = { kind: "recordGet", obj: srcRef(), shapeId: srcType.shapeId, field: srcField.name, type: srcField.type, loc };
      return { name: f.name, value: L.coerceInto(el, read, f.type), ...restOwn(L, srcRef(), srcType.shapeId, srcField, loc) };
    });
    // The packed keys come out in the SOURCE's own-key order (CopyDataProperties). That is the source shape's declared order,
    // and its per-instance key-order index when it has several: the rest literal follows the source instance's index at run time
    // (Lowerer.spreadLiterals), so the source's order is read here like a spread's.
    const srcFull = L.shapes.get(srcType.shapeId);
    const srcRead = srcRef();
    if (srcFull?.declaredOrder && !srcFull.tuple && (srcRead.kind === "varRef" || srcRead.kind === "recordGet" || srcRead.kind === "fieldGet")) {
      const spelled = srcFull.declaredOrder.filter((n) => restShape.fields.some((f) => f.name === n));
      if (spelled.length === restShape.fields.length) {
        L.noteEnumOrderBake(srcType.shapeId, null, "spread");
        L.noteLiteralOrderEvidence(restT.shapeId, loc, esOwnKeyOrder(spelled));
        L.noteSpreadLiteral(loc, { shapeId: restT.shapeId, srcShapeId: srcType.shapeId, srcRef: srcRead, parts: [{ spread: srcType.shapeId, names: spelled }], exclude: [] });
      }
    }
    return { kind: "recordLit", fields, presence: true, type: restT, loc };
  }

/** Which keys a rest record owns (recordLit.presence): what the source owns, so a member written `undefined` stays a key. */
  function restOwn(L: Lowerer, src: IrExpr, shapeId: string, f: { name: string; type: IrType }, loc: SrcLoc): { own: true } | { ownIf: IrExpr } {
    const optional = f.type.kind === "union" && L.armTag(f.type.unionId, UNDEFINED_T) >= 0;
    return optional ? { ownIf: { kind: "recordKeyPresent", obj: src, shapeId, field: f.name, type: BOOL, loc } } : { own: true };
  }

/** The fresh record for `{ a, ...rest }` over a CLASS-INSTANCE source:
   * JS's CopyDataProperties copies the OWN ENUMERABLE properties — the
   * instance FIELDS, base chain included, in property-creation order
   * (base constructors assign theirs first) — and never the prototype
   * members (methods and accessors stay behind; the checker's rest type
   * excludes them too, so the two sides agree). The packed record must
   * agree with the checker's rest type field-for-field — a non-public
   * field IS copied by JS but the rest type cannot name it (silent
   * divergence; fence) — and key-for-key in ORDER: the packed shape's
   * JSON/Object.keys order is first-seen global metadata, and a checker
   * rest type that reorders (own-before-inherited) would make the
   * enumeration surfaces diverge from Node, so it fences instead of
   * silently reordering. Runtime-provided chains (Error/EventEmitter/
   * stream roots) carry runtime-internal state no record copy can
   * reproduce — fenced. ES-#private fields are own but non-enumerable:
   * JS skips them and so does the packing. */
  function classInstanceRestValue(L: Lowerer, blame: ts.Node,
    srcRef: () => IrExpr,
    srcType: IrType & { kind: "object" },
    info: ClassInfo,
    consumed: Set<string>,
    restT: IrType | null,): IrExpr {
    const loc = locOf(blame);
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinError || c.builtinEmitter || c.builtinStream) {
        L.unsupported(
          "SC1031",
          blame,
          "rest bindings over runtime-provided class instances (Error/EventEmitter/stream internals have no record form)",
        );
      }
    }
    if (restT?.kind !== "record") {
      L.unsupported(
        "SC1031",
        blame,
        restT
          ? `rest bindings packing the remaining properties as '${L.fmt(restT)}' (only plain record types pack)`
          : "rest bindings whose packed type has no static mapping (only plain record types pack)",
      );
    }
    const restShape = L.shapes.get(restT.shapeId);
    if (!restShape) throw new Error(`lowerer bug: rest binding over unknown shape ${restT.shapeId}`);
    if (restShape.indexValue || restShape.tuple) {
      L.unsupported("SC1031", blame, "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)");
    }
    const remaining = info.def.fields.filter(
      (f) => !f.name.startsWith("#") && !f.name.startsWith("%") && !consumed.has(f.name),
    );
    for (const f of remaining) {
      if (!restShape.fields.some((rf) => rf.name === f.name)) {
        L.unsupported(
          "SC1031",
          blame,
          `rest bindings over instances of '${info.def.jsName ?? info.def.name}' (JS copies the non-public field '${f.name}' into the rest object, which the rest type cannot name)`,
        );
      }
    }
    for (const rf of restShape.fields) {
      if (!remaining.some((f) => f.name === rf.name)) {
        L.unsupported(
          "SC1031",
          blame,
          `the rest field '${rf.name}' is not an instance field of '${info.def.jsName ?? info.def.name}'`,
        );
      }
    }
    L.noteEnumOrderBake(restT.shapeId, null);
    const emitOrder = restShape.declaredOrder ?? restShape.fields.map((f) => f.name);
    if (emitOrder.length !== remaining.length || emitOrder.some((n, i) => n !== remaining[i]!.name)) {
      L.unsupported(
        "SC1031",
        blame,
        "rest bindings over class instances whose packed key order cannot match Node's (Object.keys/JSON.stringify would enumerate the copied fields in a different order)",
      );
    }
    const fields = remaining.map((f) => {
      const fieldType = info.fields.get(f.name) ?? f.type;
      const read = L.fieldGetExpr(
        { container: "class", obj: srcRef(), className: srcType.className, field: f.name, fieldType },
        loc,
        blame,
      );
      const restFT = restShape.fields.find((rf) => rf.name === f.name)!.type;
      return { name: f.name, value: L.coerceInto(blame, read, restFT), own: true as const }; // a declared field is an own property, `undefined` or not
    });
    return { kind: "recordLit", fields, presence: true, type: restT, loc };
  }

/** The fences the island's element-wise object path shares: no rest
   * (surplus packing over a handle) and no defaults (an engine undefined
   * test) — the static positions now take both through their own
   * machinery above. */
  export function checkBindingElement(L: Lowerer, el: ts.BindingElement, allowDefault = false): void {
    if (el.dotDotDotToken) {
      L.unsupported("SC1031", el, "rest elements in destructuring patterns over island sources");
    }
    if (el.initializer && !allowDefault) {
      L.unsupported("SC1031", el, "defaults in destructuring positions over island sources");
    }
  }

/** The JS source text for a pattern default the ENGINE can evaluate —
   * side-effect-free literal data whose value cannot depend on compiled
   * scope: numeric/string/boolean/null literals (unary minus included),
   * provably-undefined expressions, and array/object literals of those.
   * Null for everything else (a default referencing compiled bindings or
   * calling functions has no honest engine form). */
  function transportableDefaultText(L: Lowerer, e: ts.Expression): string | null {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isNumericLiteral(e)) return e.text;
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) {
      return `-${e.operand.text}`;
    }
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return JSON.stringify(e.text);
    if (e.kind === ts.SyntaxKind.TrueKeyword) return "true";
    if (e.kind === ts.SyntaxKind.FalseKeyword) return "false";
    if (e.kind === ts.SyntaxKind.NullKeyword) return "null";
    // Any pure identifier whose CHECKER type is the undefined type holds
    // undefined (shadowing included — a value of type undefined is
    // undefined).
    if (ts.isIdentifier(e) && (L.typeOf(e).flags & ts.TypeFlags.Undefined) !== 0) return "(void 0)";
    if (ts.isArrayLiteralExpression(e)) {
      const parts: string[] = [];
      for (const elem of e.elements) {
        if (ts.isOmittedExpression(elem)) { parts.push(""); continue; }
        const t = transportableDefaultText(L, elem);
        if (t === null) return null;
        parts.push(t);
      }
      return `[${parts.join(",")}]`;
    }
    if (ts.isObjectLiteralExpression(e)) {
      const parts: string[] = [];
      for (const prop of e.properties) {
        if (!ts.isPropertyAssignment(prop)) return null;
        let key: string;
        if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name)) {
          key = JSON.stringify(prop.name.text);
        } else {
          return null;
        }
        const t = transportableDefaultText(L, prop.initializer);
        if (t === null) return null;
        parts.push(`[${key}]:${t}`);
      }
      return `{${parts.join(",")}}`;
    }
    return null;
  }

/** A declaration pattern rebuilt as ENGINE source with every bound name
   * renamed __0..__n (pattern order): holes, nesting, rest, and
   * transportable defaults all survive verbatim, so the engine runs the
   * REAL pattern — the iterator protocol on array patterns,
   * RequireObjectCoercible on object patterns, JS's own default rule.
   * Null when any element has no engine form (computed keys — a compiled
   * expression the pattern text cannot carry — or untransportable
   * defaults). */
  export function enginePatternSpec(L: Lowerer, pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
  ): { text: string; binds: ts.Identifier[]; extras: ts.Expression[] } | null {
    const binds: ts.Identifier[] = [];
    const extras: ts.Expression[] = [];
    // Every name the pattern itself binds, by text: a default referencing
    // one is JS's earlier-element-in-scope (or TDZ) rule, which the
    // pre-evaluated extras below cannot honor — those defaults have no
    // engine form here.
    const ownNames = new Set<string>();
    const collectOwn = (p: ts.ArrayBindingPattern | ts.ObjectBindingPattern): void => {
      for (const el of p.elements) {
        if (ts.isOmittedExpression(el) || el.name === undefined) continue;
        if (ts.isIdentifier(el.name)) ownNames.add(el.name.text);
        else collectOwn(el.name);
      }
    };
    collectOwn(pattern);
    // A key or default with no literal engine text but a COMPILED-SCOPE
    // form the engine can run exactly:
    // - a plain identifier the pattern does not itself bind (`{ p: {} =
    //   a } = a` with `a: any`) passes in as an extra parameter —
    //   pre-evaluation of a bare variable read is unobservable (no side
    //   effects, and the engine call is atomic);
    // - an identifier bound by an EARLIER element of this pattern spells
    //   its own temp (`[{ ...a }, b = a]` — the engine's mid-pattern
    //   scope IS JS's, so the reference reads the just-bound value);
    //   same-element and later names have no honest form (TDZ vs the
    //   temps' var-undefined) and bail;
    // - a CALL of such an identifier over transportable arguments
    //   (`{ [order(1)]: x } = order(0)` — the evaluation-order corpus)
    //   spells the call itself, so the engine runs it at exactly JS's
    //   pattern position: keys in pattern order, defaults lazily. The
    //   callee marshals through the host-function trampoline.
    // `boundBefore` is the bind count when the current element's key/
    // default began — the earlier-element boundary.
    const tempIndexOf = (name: string, boundBefore: number): number => {
      for (let i = 0; i < boundBefore; i++) {
        if (binds[i]!.text === name) return i;
      }
      return -1;
    };
    const exprText = (init: ts.Expression, boundBefore: number): string | null => {
      const t = transportableDefaultText(L, init);
      if (t !== null) return t;
      let e = init;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isIdentifier(e)) {
        if (ownNames.has(e.text)) {
          const idx = tempIndexOf(e.text, boundBefore);
          return idx >= 0 ? `__${idx}` : null;
        }
        extras.push(e);
        return `__d${extras.length - 1}`;
      }
      if (ts.isCallExpression(e) && !e.questionDotToken && ts.isIdentifier(e.expression) && e.typeArguments === undefined) {
        const callee = exprText(e.expression, boundBefore);
        if (callee === null) return null;
        const args: string[] = [];
        for (const a of e.arguments) {
          if (ts.isSpreadElement(a)) return null;
          const at = exprText(a, boundBefore);
          if (at === null) return null;
          args.push(at);
        }
        return `${callee}(${args.join(",")})`;
      }
      return null;
    };
    const target = (name: ts.BindingName): string | null => {
      if (ts.isIdentifier(name)) {
        binds.push(name);
        return `__${binds.length - 1}`;
      }
      return build(name);
    };
    const build = (p: ts.ArrayBindingPattern | ts.ObjectBindingPattern): string | null => {
      if (ts.isArrayBindingPattern(p)) {
        const parts: string[] = [];
        for (const el of p.elements) {
          if (ts.isOmittedExpression(el) || el.name === undefined) { parts.push(""); continue; }
          const boundBefore = binds.length;
          let sub = target(el.name);
          if (sub === null) return null;
          if (el.initializer) {
            const d = exprText(el.initializer, boundBefore);
            if (d === null) return null;
            sub += `=${d}`;
          }
          parts.push(el.dotDotDotToken ? `...${sub}` : sub);
        }
        return `[${parts.join(",")}]`;
      }
      const parts: string[] = [];
      for (const el of p.elements) {
        if (el.name === undefined) continue;
        if (el.dotDotDotToken) {
          const sub = target(el.name);
          if (sub === null) return null;
          parts.push(`...${sub}`);
          continue;
        }
        const boundBefore = binds.length;
        const prop = el.propertyName ?? el.name;
        let key: string | null = null;
        if (ts.isIdentifier(prop) || ts.isPrivateIdentifier(prop)) {
          key = JSON.stringify(prop.text);
        } else if (ts.isStringLiteral(prop) || ts.isNumericLiteral(prop) || ts.isNoSubstitutionTemplateLiteral(prop)) {
          key = JSON.stringify(prop.text);
        } else if (ts.isComputedPropertyName(prop)) {
          // A computed key: a FOLDABLE one (pure single-name expression)
          // spells its static name; anything else takes the transportable
          // form — extras for compiled-scope identifiers, temps for
          // earlier-bound names, calls run at exactly JS's key position
          // (pattern order, before the element's read).
          const folded = L.foldedStringKeyOf(prop.expression);
          key = folded !== null ? JSON.stringify(folded) : exprText(prop.expression, boundBefore);
        }
        if (key === null) {
          return null; // an unfoldable computed key with no engine form
        }
        let sub = target(el.name);
        if (sub === null) return null;
        if (el.initializer) {
          const d = exprText(el.initializer, boundBefore);
          if (d === null) return null;
          sub += `=${d}`;
        }
        parts.push(`[${key}]:${sub}`);
      }
      return `{${parts.join(",")}}`;
    };
    const text = build(pattern);
    return text === null ? null : { text, binds, extras };
  }

/** Declaration-position destructuring over an ISLAND source: the ENGINE
   * runs the real pattern — a synthesized strict-mode
   * `new Function("v", ...)` exactly like the assignment chain's
   * (lowerJsvalDestructuringChain) — and the extracted values bind the
   * declared names: a name whose declared type is a primitive exits
   * eagerly (the island property-read rule), everything else stays a
   * HANDLE whose use sites dispatch to engine ops. Holes, nesting, empty
   * patterns (the object coercion check and the array iterator get+close
   * both run — destructuring undefined throws Node's TypeError at Node's
   * exit), rest, and transportable defaults all ride. False when the
   * pattern has no engine form (the caller fences). */
  export function lowerJsvalBindingPattern(L: Lowerer, pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
    srcRef: () => IrExpr,
    isLet: boolean,
    out: IrStmt[],): boolean {
    const spec = enginePatternSpec(L, pattern);
    if (!spec) return false;
    const loc = locOf(pattern);
    const temps = spec.binds.map((_, i) => `__${i}`);
    const body =
      `"use strict";` +
      (temps.length > 0 ? `var ${temps.join(",")};` : "") +
      `(${spec.text} = v);return [${temps.join(",")}];`;
    // Compiled-scope defaults (enginePatternSpec's extras) enter the
    // synthesized function as additional parameters __d0..__dn, their
    // values evaluated here and marshaled across.
    const paramNames = ["v", ...spec.extras.map((_, i) => `__d${i}`)];
    const helper: IrExpr = {
      kind: "jsOp",
      op: "construct",
      args: [
        { kind: "jsOp", op: "globalGet", name: "Function", args: [], type: JSVAL, loc },
        ...paramNames.map((p): IrExpr => ({ kind: "jsMarshal", value: { kind: "strLit", value: p, type: STRING, loc }, type: JSVAL, loc })),
        { kind: "jsMarshal", value: { kind: "strLit", value: body, type: STRING, loc }, type: JSVAL, loc },
      ],
      type: JSVAL,
      loc,
    };
    const extraArgs = spec.extras.map((e) => L.jsvalIn(L.lowerExpr(e), e));
    const run: IrExpr = { kind: "jsOp", op: "callFn", args: [helper, srcRef(), ...extraArgs], type: JSVAL, loc };
    if (spec.binds.length === 0) {
      out.push({ kind: "exprStmt", expr: run, loc });
      return true;
    }
    const res = L.declareHiddenLocal("%dres", JSVAL);
    out.push({ kind: "varDecl", localId: res.id, init: run, loc });
    spec.binds.forEach((name, i) => {
      const bindLoc = locOf(name);
      const read: IrExpr = {
        kind: "jsOp",
        op: "getIdx",
        args: [
          { kind: "varRef", localId: res.id, type: JSVAL, loc: bindLoc },
          { kind: "jsMarshal", value: { kind: "numLit", value: i, type: F64, loc: bindLoc }, type: JSVAL, loc: bindLoc },
        ],
        type: JSVAL,
        loc: bindLoc,
      };
      // The island property-read stance: a name the checker declares as a
      // primitive exits eagerly to the static type; everything else stays
      // a handle.
      const declared = L.mapTypeOf(L.typeOf(name));
      const primitive =
        declared &&
        (declared.kind === "f64" || declared.kind === "bool" || declared.kind === "string");
      const value: IrExpr = primitive
        ? { kind: "jsExit", value: read, type: declared, loc: bindLoc }
        : read;
      const symbol = L.checker.getSymbolAtLocation(name);
      const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
      if (g) {
        out.push({ kind: "assign", localId: g.id, value: L.coerceInto(name, value, g.type), loc: bindLoc });
        return;
      }
      // The var test reads the HOST declaration, not the name: inside a
      // binding pattern the identifier carries no block-scope flag of its
      // own, so asking it classifies every `const`/`let` pattern binding as
      // a `var` and routes it through hoistVarBinding -- which caches by
      // SYMBOL. Across monomorphizations of one generic body the symbol is
      // the same node, so the second instantiation would reuse the first
      // instantiation's local, carrying the first's IR type.
      const varHost = hostVariableDeclarationOf(name);
      if (symbol && varHost !== null && isVarDeclared(varHost)) {
        const hoisted = hoistVarBinding(L, symbol, name);
        out.push({ kind: "assign", localId: hoisted.id, value: L.coerceInto(name, value, hoisted.type), loc: bindLoc });
        return;
      }
      const local = L.declareLocal(name, name.text, value.type, isLet);
      out.push({ kind: "varDecl", localId: local.id, init: value, loc: bindLoc });
    });
    return true;
  }

/** Binds one destructured name to its value — the identifier tail of
   * lowerVarDecl (module-global assignment for pre-registered file-scope
   * names, declareLocal otherwise), or a nested pattern through its own
   * hidden temp. */
  /** An island-world ('any'-flavored) checker spelling: bare jsval or an
   * array of jsvals (`(string | object)[]` absorbed by its jsval arm) —
   * the shapes the runtime-world local rule keeps DYN when the value
   * lowered checked-dynamic. */
  function jsvalFlavoredType(t: IrType): boolean {
    return t.kind === "jsval" || (t.kind === "array" && t.elem.kind === "jsval");
  }

  /** `const { options } = this` in a JavaScript file over a checked-dynamic value: the destructured twin of
   * dynAliasBindingName. A record slot would hold a COPY of the object, and an empty shape (`this.options = {}`)
   * would drop every member, so each later read answered undefined. A reassignable binding with a shape that
   * has members keeps its slot, since a later write may rely on it. */
  function destructuredAliasStaysDyn(L: Lowerer, name: ts.Identifier, value: IrExpr, isLet: boolean): boolean {
    if (value.type.kind !== "dyn" || !isJsSourceFile(name.getSourceFile())) return false;
    const mapped = L.mapTypeOf(L.typeOf(name));
    if (mapped?.kind !== "record") return false;
    const shape = L.shapes.get(mapped.shapeId);
    if (shape === undefined || shape.tuple) return false;
    return !isLet || (shape.fields.length === 0 && !shape.indexValue);
  }

  export function bindPatternTarget(L: Lowerer, name: ts.BindingName,
    value: IrExpr,
    isLet: boolean,
    out: IrStmt[],): void {
    const loc = value.loc;
    if (ts.isIdentifier(name)) {
      const symbol = L.checker.getSymbolAtLocation(name);
      const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
      if (g) {
        out.push({ kind: "assign", localId: g.id, value: L.coerceInto(name, value, g.type), loc });
        return;
      }
      // A forward-captured pattern name: the box was pre-declared at scope entry (predeclareForwardCapture); the pattern fills it.
      const box = symbol ? L.tdzPredeclared.get(symbol) : undefined;
      if (box) {
        L.tdzPredeclared.delete(symbol!);
        out.push({ kind: "assign", localId: box.id, value: L.coerceInto(name, value, box.type), loc });
        return;
      }
      // A `var`-declared pattern name assigns its function-scoped hoisted
      // slot — `var [a, b] = pair` writes the same bindings a plain
      // `var a = pair[0]` would (hoistVarBinding merges redeclarations).
      // VariableDeclaration hosts only: parameter patterns (also routed
      // here by declareParams) carry no block-scope flag either, but their
      // bindings are the parameters' own.
      // The var test reads the HOST declaration, not the name: inside a
      // binding pattern the identifier carries no block-scope flag of its
      // own, so asking it classifies every `const`/`let` pattern binding as
      // a `var` and routes it through hoistVarBinding -- which caches by
      // SYMBOL. Across monomorphizations of one generic body the symbol is
      // the same node, so the second instantiation would reuse the first
      // instantiation's local, carrying the first's IR type.
      const varHost = hostVariableDeclarationOf(name);
      if (symbol && varHost !== null && isVarDeclared(varHost)) {
        const hoisted = hoistVarBinding(L, symbol, name);
        out.push({ kind: "assign", localId: hoisted.id, value: L.coerceInto(name, value, hoisted.type), loc });
        return;
      }
      // The runtime-world local rule, dyn side (383(d)'s dispatch stance):
      // a pattern binding whose VALUE lowered checked-dynamic stays dyn
      // where the checker spells an island-world type (`function f({
      // plugins = [] } = {})` over a JSDoc '(string | object)[]=' member —
      // the read is a dyn keyed read whose members may be wrapped island
      // values) or a type with no mapping at all (the varDecl rule's
      // unmappable-declared-type stance, `string | object` bindings
      // included). Marshaling here would fence or deep-copy; the value's
      // world is the honest dispatch.
      const dynStays =
        value.type.kind === "dyn" &&
        (() => {
          const mapped = L.mapTypeOf(L.typeOf(name));
          return mapped === null || (L.dynamic && jsvalFlavoredType(mapped));
        })();
      let type = dynStays || destructuredAliasStaysDyn(L, name, value, isLet) ? DYN : L.irTypeOf(name);
      if (type.kind === "void") L.badType(name, L.typeOf(name));
      // A tuple slot Node may leave undefined (see tupleElementRead), or an
      // array position that may be past the end (arrayPositionMaybeAbsent):
      // the binding keeps the undefined-armed slot width.
      if (
        (value.kind === "recordGet" || (symbol !== undefined && L.bangSymbols.has(symbol))) &&
        value.type.kind === "union" && type.kind !== "union" &&
        L.armTag(value.type.unionId, UNDEFINED_T) >= 0 && typeEquals(L.stripUndefinedArm(value.type), type)
      ) {
        type = value.type;
        if (symbol) L.bangSymbols.add(symbol);
      }
      const coerced = L.coerceInto(name, value, type);
      const local = L.declareLocal(name, name.text, type, isLet);
      out.push({ kind: "varDecl", localId: local.id, init: coerced, loc });
      return;
    }
    const tmp = L.declareHiddenLocal("%destr", value.type);
    out.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    L.lowerBindingPattern(
      name,
      () => ({ kind: "varRef", localId: tmp.id, type: value.type, loc }),
      value.type,
      isLet,
      out,
    );
  }

/** For-loop initializers. let/const stay restricted to ONE declarator (JS
   * per-iteration binding copies for several captured loop variables are
   * not modeled yet); `var` initializers take any number — a `var` is ONE
   * function-scoped binding with no per-iteration copies to model, so
   * `for (var i = 0, n = xs.length; ...)` is just two hoisted-slot
   * assignments (wrapped in a block when several). Statement position goes
   * through lowerVarStatement. */
  export function lowerVarDeclList(L: Lowerer, list: ts.VariableDeclarationList): IrStmt | null {
    if ((list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
    if (!isConst && !isLet) {
      const out = list.declarations.flatMap((decl) => {
        // `for (var {} = {}, [a] = xs; ...)`: pattern declarators ride the
        // declaration desugar (var names assign their hoisted slots).
        if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
          return L.lowerDestructuringDecl(decl, true);
        }
        const lowered = L.lowerVarDecl(decl, true);
        return lowered ? [lowered] : [];
      });
      if (out.length === 0) return null; // `for (var x; ...)` — the hoisted binding needs no init statement
      if (out.length === 1) return out[0]!;
      return { kind: "block", body: out, loc: locOf(list) };
    }
    if (list.declarations.length !== 1) {
      L.unsupported("SC1090", list, "multi-declaration for-loop initializers");
    }
    const decl = list.declarations[0]!;
    if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
      // `for (let [x] = init; ...)`: the desugar is a multi-statement
      // block, and the backend's per-iteration fresh-binding copy (what
      // makes closures in iteration k see iteration k's let) keys off a
      // single varDecl init — a captured destructured head would silently
      // share one binding. `var` heads above have no per-iteration story
      // and lower; let/const keep an honest fence.
      L.unsupported(
        "SC1031",
        decl.name,
        "let/const destructuring in for-loop initializers (declare the pattern before the loop, or use var)",
      );
    }
    const lowered = L.lowerVarDecl(decl, isLet);
    if (!lowered) throw new Error("lowerer bug: for-init declarator resolved to a global");
    return lowered;
  }

/** The independently sequenced parts of `return a, b, v;`.
 *
 * A comma chain associates left, so the returned expression is
 * `((a, b), v)`: every EFFECT lives in the outermost comma's left subtree
 * and the value is its right operand. Null when the expression is not a
 * chain — the statement then lowers exactly as it did before.
 *
 * WHY THE SPLIT IS EXACT, and why it needs none of the guards the sequence-
 * ASSIGNMENT split next to it needs. A ReturnStatement evaluates its
 * Expression and nothing else: there is no target Reference that JS
 * evaluates first and that the split would move past (inertAssignTargetRef's
 * hazard has no analogue here), no sibling operand, no re-evaluation. The
 * comma operator evaluates its left operand, GetValues it, throws the value
 * away, then evaluates the right — so `a; b; return v;` runs the same
 * expressions, in the same order, for the same values, and an abrupt
 * completion in `a` still skips `b` and the return. Nothing is duplicated,
 * nothing is dropped, nothing moves.
 *
 * WHAT IT BUYS, and this is the whole point. Each effect leaf is lowered by
 * `lowerExprStatement` — the IDENTICAL call the value-position comma branch
 * already makes on it (lower-exprs.ts, `const effect =
 * L.lowerExprStatement(expr.left)`), so no leaf lowers differently and no
 * new refusal can appear. What changes is only WHERE the resulting
 * statements land: real statement position instead of inside a seqExpr,
 * whose C emission point is mid-expression and therefore admits only
 * straight-line writes (seqExprSafeStmt). A leaf that needs genuine control
 * flow — a void `cond ? f() : g()`, which lowerExprStatement renders as an
 * `if` — is exactly what that contract had to refuse, and it is what terser
 * leaves behind wherever the source had statements followed by a return.
 *
 * protobufjs's `float.js` is one line of it, and it is the IEEE-754
 * reader/writer install that runs at module load in every protobufjs build
 * before any message type exists:
 *
 *     return "undefined" != typeof Float32Array ? function(){…}() : function(){…}(),
 *            "undefined" != typeof Float64Array ? function(){…}() : function(){…}(),
 *            exports
 */
function returnSequenceOf(
  expr: ts.Expression,
): { readonly effects: readonly ts.Expression[]; readonly value: ts.Expression } | null {
  const leaves = commaLeaves(expr);
  if (leaves.length < 2) return null;
  return { effects: leaves.slice(0, -1), value: leaves[leaves.length - 1]! };
}

/** `return <expr>;` against the enclosing function's return slot, with the
 * returned expression supplied separately: the comma split above hands in
 * the sequence's TAIL, every other caller hands in the statement's own
 * expression (undefined for a bare `return;`). */
/** True when the return statement sits directly in a function expression
 * that is the right-hand side of `<x>._read = ...` (the instance read hook). */
function isReadHookAssignedFn(stmt: ts.ReturnStatement): boolean {
  let fn: ts.Node | undefined = stmt.parent;
  while (fn !== undefined && !ts.isFunctionLike(fn)) fn = fn.parent;
  if (fn === undefined || !ts.isFunctionExpression(fn)) return false;
  const p = fn.parent;
  if (!ts.isBinaryExpression(p) || p.operatorToken.kind !== ts.SyntaxKind.EqualsToken || p.right !== fn) return false;
  return ts.isPropertyAccessExpression(p.left) && p.left.name.text === "_read";
}

function lowerReturnOf(
  L: Lowerer,
  stmt: ts.ReturnStatement,
  retExpr: ts.Expression | undefined,
): IrStmt {
  // Implicit-any instance RETURN INFERENCE (lower-calls'
  // resolveInferredReturn): the value lowers BARE and the statement
  // records itself — the post-pass settles the instance's return type
  // over every recorded return and wraps them in place. A VOID-typed
  // value (`return log(x)`) evaluates for effect and returns JS's
  // undefined: the expression statement plus a recorded bare return.
  if (L.ctx.inferReturn) {
    const value = retExpr ? L.lowerExpr(retExpr) : null;
    if (value !== null && value.type.kind === "void") {
      const bare: IrStmt = { kind: "return", value: null, loc: locOf(stmt) };
      L.ctx.inferReturn.entries.push({ stmt: bare, node: null });
      return {
        kind: "block",
        body: [{ kind: "exprStmt", expr: value, loc: locOf(stmt) }, bare],
        loc: locOf(stmt),
      };
    }
    const rec: IrStmt = { kind: "return", value, loc: locOf(stmt) };
    L.ctx.inferReturn.entries.push({ stmt: rec, node: retExpr ?? null });
    return rec;
  }
  // A bare `return;` in a union-returning function yields undefined
  // (JS), which the undefined arm carries — tsc only allows the bare
  // form when the return type includes undefined/void. A CHECKED-
  // DYNAMIC return slot holds the dyn undefined directly (the
  // appendImplicitUndefinedReturn rule). What remains is JS-only —
  // a JSDoc return claim the body contradicts (ms's parse: `@return
  // {Number}` with a bare early `return;`): no undefined fits the
  // declared representation, so the statement fences honestly (the
  // per-statement JS deferral — the claimed paths still run) instead
  // of slipping an empty return past the validator.
  let value: IrExpr | null = null;
  if (retExpr) {
    const ret = L.lowerReturnStmt(retExpr, locOf(stmt));
    // JS: `return e;` in an ASYNC GENERATOR awaits `e` (one microtask turn) before the completion settles the request and before any finally runs.
    // An async function's `return e;` does not, and a bare `return;` does not either. An explicit hop, like the yield's, so every lane takes it.
    if (L.ctx.generator !== undefined && L.ctx.isAsync === true && ret.kind === "return" && ret.value !== null && ret.value.type.kind !== "void") {
      const loc = locOf(stmt);
      const tmp = L.declareHiddenLocal("%aretv", ret.value.type);
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: tmp.id, init: ret.value, loc },
          { kind: "exprStmt", expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc }, loc },
          { kind: "return", value: { kind: "varRef", localId: tmp.id, type: ret.value.type, loc }, loc },
        ],
        loc,
      };
    }
    return ret;
  } else if (L.ctx.returnType.kind === "union") {
    value = L.wrappedUndefined(L.ctx.returnType, locOf(stmt));
    if (value === null) {
      L.unsupported(
        "SC1090",
        stmt,
        `bare 'return' where the declared return type is '${L.fmt(L.ctx.returnType)}' (JS hands the caller undefined, which this representation cannot hold — return a value, or widen the declared return type with undefined)`,
      );
    }
  } else if (L.ctx.returnType.kind === "dyn") {
    value = dynUndefinedExpr(locOf(stmt));
  } else if (L.ctx.returnType.kind !== "void") {
    L.unsupported(
      "SC1090",
      stmt,
      `bare 'return' where the declared return type is '${L.fmt(L.ctx.returnType)}' (JS hands the caller undefined, which this representation cannot hold — return a value, or widen the declared return type with undefined)`,
    );
  }
  return { kind: "return", value, loc: locOf(stmt) };
}

/** `arrT` when the DECLARED type is a tuple whose every field is the array's
 * element type — the promise combinators' shape, where the checker's tuple
 * overload describes a value the lowering builds as an array. Null for a
 * heterogeneous tuple (the elements genuinely differ, and the array would
 * lose that) and for anything that is not a tuple at all. */
function uniformTupleAsArray(L: Lowerer, declaredTs: ts.Type, arrT: IrType & { kind: "array" }): IrType | null {
  const declared = L.mapTypeOf(declaredTs);
  if (declared?.kind !== "record") return null;
  const shape = L.shapes.get(declared.shapeId);
  if (!shape?.tuple || shape.fields.length === 0) return null;
  return shape.fields.every((f) => typeEquals(f.type, arrT.elem)) ? arrT : null;
}

/** The ARRAY expectation for an initializer whose declared type is a
 * UNIFORM tuple and whose value is an array LITERAL: `const T = ['a', 'b',
 * 'c'] as const`, the shape a lookup table is written in.
 *
 * uniformTupleAsArray already binds a uniform tuple as an array when the
 * initializer LOWERED to one -- but a const-asserted literal lowers to the
 * tuple's record, so the rule never saw an array to adopt. Lowering the
 * literal against the array expectation is what produces one, and it is
 * honest at the value level: `as const` is a type-level assertion, and the
 * thing it asserts over is an array at runtime either way.
 *
 * Scoped to the DECLARATION deliberately. The literal lowering itself must
 * keep building the record, because a uniform tuple still has to satisfy a
 * slot that spells one -- `f(t)` where `f(x: readonly [1, 2])` maps its
 * parameter to a record, and answering an array there would fence a call
 * that compiles today. */
export function uniformTupleArrayExpectation(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
  if (decl.initializer === undefined || !ts.isIdentifier(decl.name)) return null;
  let init: ts.Expression = decl.initializer;
  for (;;) {
    if (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isTypeAssertion(init)) {
      init = init.expression;
      continue;
    }
    // `Object.freeze([...] as const)` is the same table wearing the
    // runtime no-op the source uses to say `readonly` out loud.
    if (
      ts.isCallExpression(init) && init.arguments.length === 1 &&
      ts.isPropertyAccessExpression(init.expression) &&
      ts.isIdentifier(init.expression.expression) && init.expression.expression.text === "Object" &&
      ts.isIdentifier(init.expression.name) && init.expression.name.text === "freeze"
    ) {
      init = init.arguments[0]!;
      continue;
    }
    break;
  }
  if (!ts.isArrayLiteralExpression(init) || init.elements.length === 0) return null;
  if (init.elements.some(ts.isSpreadElement)) return null;
  const declared = L.mapTypeOf(L.typeOf(decl.name));
  if (declared?.kind !== "record") return null;
  const shape = L.shapes.get(declared.shapeId);
  if (!shape?.tuple || shape.fields.length === 0) return null;
  if (shape.fields.length !== init.elements.length) return null;
  const elem = shape.fields[0]!.type;
  return shape.fields.every((f) => typeEquals(f.type, elem)) ? arrayOf(tableElemType(L, elem)) : null;
}

/** A table's element type, with NESTED uniform tuples answered as arrays
 * too: `const DICTS = [D0, D1, D2] as const` over tables that are
 * themselves `as const`.
 *
 * The declared type's fields are the inner TUPLE types, so without this
 * the outer table would be an array of RECORDS while the inner tables are
 * already arrays -- a mismatch the positional copy would paper over,
 * silently turning each inner array back into a record that a computed
 * index cannot read. Recursing keeps the two levels agreeing, and the
 * inner values then fit their slot with no copy at all. */
function tableElemType(L: Lowerer, t: IrType): IrType {
  if (t.kind !== "record") return t;
  const shape = L.shapes.get(t.shapeId);
  if (!shape?.tuple || shape.fields.length === 0 || shape.indexValue) return t;
  const first = shape.fields[0]!.type;
  if (!shape.fields.every((f) => typeEquals(f.type, first))) return t;
  return arrayOf(tableElemType(L, first));
}

/** The mapped type of a declared name, with a library-declared array Node may leave undefined widened (irTypeOf's rule). */
function slotMapped(L: Lowerer, name: ts.Identifier): IrType | null {
  const t = L.typeOf(name);
  const m = L.mapTypeOf(t);
  return m !== null && m.kind === "array" ? undefSlotWiden(m, t, L.typeCtx, L.checker) : m;
}

/** `const id = node.attrs.id; if (!id) return false` — the read is
 * answerable, the LOCAL is not. tsc types an index-signature read by the
 * signature's VALUE type, so the binding it initializes is spelled
 * `string`, and no string width can hold the undefined an absent key
 * answers; the read trapped, one line before the author's own guard.
 *
 * The binding takes the read at DYN width instead, and the destination
 * decides all over again — one level down, at every REFERENCE: tsc
 * narrows each use to the scalar it believes, and maybeNarrow bridges
 * that with a VALIDATED extraction. So a use that needs the value throws
 * the catchable dyn-boundary TypeError where Node would throw its own
 * (`id.length` on undefined), a use that only asks whether the value is
 * there answers it (narrowBridgeDyn — truthiness and the unit
 * comparisons look through the bridge), and a HIT is what it always was.
 * Nothing becomes silent: the read stops trapping and the readers start
 * checking, in the same program.
 *
 * Two restrictions carry the reasoning:
 *
 * - IMMUTABLE PRIMITIVES only. A composite read into a dyn slot is a
 *   `dynFrom` DEEP COPY (estado-recordkey r07), so widening
 *   `Record<string, string[]>` would sever aliasing the binding has
 *   today — a silent wrong answer traded for a loud one. Strings,
 *   numbers and booleans have no identity to lose — and neither does a
 *   UNION of them (isImmutablePrimitiveWidth): `Record<string, string |
 *   boolean>` is the shape zapo's app-state index args have, where
 *   `const arg = args[part.name]` trapped one line before the author's
 *   own `arg === undefined` guard.
 * - The slot must be the READ's OWN width, or that width plus an
 *   undefined arm. The first is the inferred binding (`const id =
 *   attrs.id`); the second is the author who wrote `string | undefined`
 *   and had tsc narrow it away at the declaration, whose readers were
 *   then compiled as bare arm peeks — the r03 SEGFAULT the union-armed
 *   version of this rule produced. Both land on dyn, where every reader
 *   is checked and no peek exists. A DIFFERENT declared type (a wider
 *   union, a supertype) is a conversion the author asked for and keeps
 *   its own coercion. */
function keyedReadLocalAtDynWidth(L: Lowerer, init: IrExpr, slot: IrType): IrExpr | null {
  if (init.kind !== "recordKeyGet") return null;
  // SCRIPTC_UNITARM_OFF=1 ablates the unit-arm widening alone, so the two
  // rungs in this block can be measured apart from each other and from
  // the rule they extend.
  const widthOk = process.env["SCRIPTC_UNITARM_OFF"] === "1"
    ? isImmutablePrimitiveWidth(L, init.type)
    : isDynSafeReadWidth(L, init.type);
  if (!widthOk) return null;
  if (!keyedReadBindingSameWidth(L, slot, init.type)) return null;
  return L.recordKeyReadAtSlotWidth(init, DYN);
}

/** THE SAME BINDING WHEN THE READ CAME OUT OF THE DYN TREE instead of a
 * record -- the second seat of the index-signature rule whose first seat is
 * in `maybeNarrow` (lower-exprs.ts).
 *
 * `(x as Record<string, number>)[k]` and
 * `const t = x as Record<string, number>; t[k]` are the same expression
 * written two ways, and they took two different paths: bound, the widening
 * to the index signature is materialised and the read is a `recordKeyGet`
 * that the whole ladder above serves; indexed in place, the widening is
 * dropped, the receiver boxes to dyn, and the read is a `dynKeyGet` that
 * every rung above declines because each one tests for `recordKeyGet`.
 *
 * `maybeNarrow` now keeps such a read at dyn width, which is what the
 * record path produces too. But the SLOT is still the checker's `number`,
 * because tsc infers the binding from the index signature -- so the
 * initializer met a coercion to a width that cannot say undefined and the
 * miss threw `expected number at $, got undefined` one line before the
 * author's own `typeof value === 'number'` guard. The throw did not move
 * because the bridge was the only seat; it moved because there are two.
 *
 * Same discipline as the rung above, for the same reasons:
 *   - only a `dynKeyGet` that is ALREADY dyn, so nothing is converted and
 *     the deep-copy/aliasing argument that restricts the record rung to
 *     immutable primitives has nothing to bite on here;
 *   - only the scalar widths `maybeNarrow` bridges, which is exactly the
 *     population that was throwing;
 *   - the slot must be the READ's own width or that width plus an
 *     undefined arm (`keyedReadBindingSameWidth`, shared with the rungs
 *     above so the lines cannot drift). A DIFFERENT declared type is a
 *     conversion the author asked for and keeps its own coercion;
 *   - the receiver must really carry an index signature
 *     (`keyedAccessOverIndexSignature`), which is what makes tsc's type a
 *     promise about present keys rather than a proof.
 *
 * Ablated by `SCRIPTC_IDXNARROW_OFF=1` together with its first seat: they
 * are one rule, and ablating half of it would measure neither. */
function keyedDynReadLocalAtDynWidth(
  L: Lowerer,
  decl: ts.VariableDeclaration,
  init: IrExpr,
  slot: IrType,
): IrExpr | null {
  if (process.env["SCRIPTC_IDXNARROW_OFF"] === "1") return null;
  if (init.kind !== "dynKeyGet" || init.type.kind !== "dyn") return null;
  if (slot.kind === "dyn") return null;
  if (decl.initializer === undefined) return null;
  let e: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!keyedAccessOverIndexSignature(L, e)) return null;
  const readT = L.mapTypeOf(L.typeOf(e));
  if (readT === null) return null;
  if (
    readT.kind !== "string" &&
    readT.kind !== "f64" &&
    readT.kind !== "bool" &&
    readT.kind !== "bigint"
  ) {
    return null;
  }
  if (!keyedReadBindingSameWidth(L, slot, readT)) return null;
  if (process.env["SCRIPTC_IDXNARROW_WHY"] !== undefined) {
    const sf = decl.getSourceFile();
    const lc = sf.getLineAndCharacterOfPosition(decl.getStart());
    process.stderr.write(
      `IDXNARROW ${sf.fileName}:${lc.line + 1}:${lc.character + 1} slot-dyn was=${slot.kind}` +
        ` :: ${decl.getText().slice(0, 60).replace(/\s+/g, " ")}\n`,
    );
  }
  return init;
}

/** THE SAME BINDING AT THE ONE WIDTH THE DYN RULE CANNOT TAKE -- a
 * COMPOSITE, held in an undefined-ARMED union instead of a dyn.
 *
 * ```ts
 * const backend = backends[provider]          // Record<string, WaStoreBackend>
 * if (!backend) {
 *     throw new Error(`unknown backend '${provider}' for ${domain}`)
 * }
 * ```
 *
 * zapo `store/createStore.ts:124` (`resolveStore`, generic, fifteen
 * instantiations in the emitted TU). The AUTHOR WROTE THE GUARD. tsc types
 * an index-signature read by the signature's VALUE type, so the read is
 * spelled `WaStoreBackend`, the miss has nowhere to go, and the emitted
 * helper's `scr_trap_fmt` fires ONE LINE BEFORE the catchable throw the
 * program has for exactly this input. Node runs that line and takes the
 * author's branch. Nothing was being protected: the abort pre-empted the
 * program's own error handling.
 *
 * `keyedReadLocalAtDynWidth` cannot serve it and says why: a composite at
 * dyn width is a `dynFrom` DEEP COPY (toDynHelper's record arm builds a
 * fresh ScrDyn object field by field), which severs aliasing the binding
 * has today. That argument is about the DYN representation only. A UNION
 * WRAP RETAINS THE VERY VALUE THE MAP HOLDS -- `recordKeyReadAtUndefinedArm`
 * says so in its own doc, and it is the rung this one offers.
 *
 * THE r03 SEGFAULT, WHICH IS WHY THIS RUNG DID NOT EXIST, IS RETIRED.
 * The claim was that a declared `T | undefined` is narrowed by tsc at the
 * declaration, "so every later use was compiled as a bare arm peek over a
 * stored undefined". It was written on 2026-08-10 at 04:44; SIX HOURS
 * LATER `733f4db9` made every checker-driven narrowing go through
 * `checkedArmBridge` -> `narrowedArmHelper`, which emits an
 * `if (unionIsTag) throw new TypeError(...)` before the payload peek. The
 * claim was never revisited. Measured on both backends
 * (tests/corpus/5090, probe rs-r03): a `string | undefined` and a
 * `Record | undefined` local that tsc narrowed away while holding the
 * undefined arm each answer a CATCHABLE TypeError, exit 0, no segfault.
 * What was NOT retired was the claim's other half -- "`s === undefined`
 * folds to a constant false" -- which was true, silent, and is fixed by
 * `narrowBridgeUnion` in the same series; without that fix this rung
 * would turn the author's guard into a folded lie, which is why the two
 * belong together.
 *
 * The restrictions are the dyn rule's, one clause changed:
 *
 * - the width is exactly the one that rule REFUSES (`!isDynSafeReadWidth`),
 *   so the two rungs partition the widths and can never both fire;
 * - the slot must be the READ's own width, or that width plus an undefined
 *   arm -- `keyedReadBindingSameWidth`, the dyn rule's own predicate, so
 *   the two draw exactly the same line and cannot drift. The first is the
 *   inferred binding (`const backend = backends[provider]`); the SECOND is
 *   the author who wrote `WaStoreBackend | undefined` and had tsc narrow
 *   it away at the declaration -- the shape the r03 claim was literally
 *   about, which aborted at the read while the annotation beside it said
 *   `undefined` in so many words. A DIFFERENT declared type (a wider
 *   union, a supertype) is a conversion the author asked for and keeps its
 *   own coercion;
 * - the width must be one a union ARM can carry. A read that is already a
 *   `dyn` (a `Record<string, unknown>` signature) answers a miss itself and
 *   needs nothing; wrapping it would intern `dyn | undefined`, which is not
 *   a union this IR has (corpus 3291 caught exactly that as an SC9001).
 *   `jsval`, `void`, `caught`, a unit, and a UNION width are out for the
 *   same reason -- a union arm of each is either meaningless or nested;
 * - `recordKeyReadAtUndefinedArm`'s own gate decides the rest: an index
 *   signature, an exact strip, and `recordKeyResultOk` over the shape.
 *
 * What the readers get is the bridge's contract, not a new one: a use that
 * NEEDS the value takes the checked extraction and throws the catchable
 * TypeError where Node throws its own ("Cannot read properties of
 * undefined"); a use that only asks WHETHER it is there -- `!backend`,
 * `backend === undefined`, `typeof backend`, `backend == null` -- answers,
 * because narrowBridgeUnion makes the guards look through the bridge.
 *
 * `SCRIPTC_COMPARM_OFF=1` ablates it, so one binary emits both sides. */
function armCarryableWidth(t: IrType): boolean {
  return (
    t.kind !== "dyn" &&
    t.kind !== "jsval" &&
    t.kind !== "void" &&
    t.kind !== "caught" &&
    t.kind !== "union" &&
    !isUnitType(t)
  );
}

function keyedReadLocalAtUndefinedArm(L: Lowerer, init: IrExpr, slot: IrType): IrExpr | null {
  if (process.env["SCRIPTC_COMPARM_OFF"] === "1") return null;
  if (init.kind !== "recordKeyGet") return null;
  // Exactly the widths the dyn rung refuses -- the two partition, so a
  // width can never take both and the ablations stay independent.
  if (isDynSafeReadWidth(L, init.type)) return null;
  if (!armCarryableWidth(init.type)) return null;
  if (!keyedReadBindingSameWidth(L, slot, init.type)) return null;
  // The author's own annotation when there is one, so the binding keeps the
  // union it was written with; the synthesized arm when the binding was
  // inferred from the read.
  const armed = slot.kind === "union" ? slot : L.withUndefinedArm(init.type);
  return L.recordKeyReadAtUndefinedArm(init, armed);
}

/** "The slot must be the READ's OWN width, or that width plus an
 * undefined arm" — the second of keyedReadLocalAtDynWidth's two
 * restrictions, lifted out so the short-circuit forms below draw exactly
 * the same line and cannot drift from it. */
function keyedReadBindingSameWidth(L: Lowerer, slot: IrType, read: IrType): boolean {
  return (
    typeEquals(slot, read) ||
    (slot.kind === "union" &&
      L.armTag(slot.unionId, UNDEFINED_T) >= 0 &&
      typeEquals(L.stripUndefinedArm(slot), read))
  );
}

/** THE SAME BINDING WHEN THE READ IS INSIDE THE AUTHOR'S OWN MISS
 * HANDLER — `??` and `?:`, the two short circuits whose entire purpose
 * is to say what an absent value becomes.
 *
 * ```ts
 * const type = input.typeOverride ?? input.node.attrs.type   // ack builder
 * if (type) { attrs.type = type }
 * const from = node.attrs.from ? toUserJid(node.attrs.from) : node.attrs.from
 * ```
 *
 * `keyedReadLocalAtDynWidth` matches when the binding's WHOLE value is
 * the read. Here it is one operand of a short circuit, so the rule
 * declined and the read stayed bare — and the abort fires one operator
 * before the guard the author wrote. Both spellings above are live in
 * zapo at `524e9cd3`: the first two are `buildAckNode`/`buildAckOrReceipt`
 * on a `<message>` stanza that carries no `type` and no `participant`,
 * which is the ordinary case, not the edge one.
 *
 * The reasoning is the binding rule's, unchanged — the LOCAL takes dyn,
 * every REFERENCE re-decides, a use that needs the value gets the
 * catchable dyn-boundary TypeError and a use that only asks whether it is
 * there answers. What is new is only WHERE the read sits, so the
 * restrictions carry across literally:
 *
 * - every operand that can reach the binding must be a DYN-SAFE width, so
 *   no `dynFrom` deep-copies a composite and severs aliasing;
 * - the slot must be the READ's own width, or that plus an undefined arm
 *   (`keyedReadBindingSameWidth`);
 * - at least one operand must be a bare index-signature read that
 *   `recordKeyReadAtSlotWidth` will actually serve. A short circuit with
 *   no abortable read in it is not this rule's business and is left
 *   byte-for-byte alone.
 *
 * The `nullish` and `ternary` nodes both accept a dyn left/arms in both
 * emitters and in the validator (`scr_dyn_is_nullish`; the ternary is
 * type-uniform), so this is a re-typing of an existing shape and not a
 * new one.
 *
 * `SCRIPTC_LOCALSC_OFF=1` ablates it. */
function keyedReadLocalShortCircuitAtDynWidth(L: Lowerer, init: IrExpr, slot: IrType): IrExpr | null {
  if (process.env["SCRIPTC_LOCALSC_OFF"] === "1") return null;
  if (init.kind !== "nullish" && init.kind !== "ternary") return null;
  const operands: IrExpr[] = init.kind === "nullish" ? [init.left, init.right] : [init.then, init.else_];
  // The read this rule exists for: a bare keyed read among the operands,
  // whose own width is the binding's. Without one there is nothing to
  // serve and the rung declines, leaving the expression untouched.
  let served = false;
  for (const o of operands) {
    if (o.kind !== "recordKeyGet") continue;
    if (L.recordKeyReadAtSlotWidth(o, DYN) === null) continue;
    if (!isDynSafeReadWidth(L, o.type)) return null;
    if (!keyedReadBindingSameWidth(L, slot, o.type)) return null;
    served = true;
  }
  if (!served) return null;
  // Every operand must survive the widening without a deep copy. An
  // operand that is itself a keyed read widens in place; anything else
  // must already be a dyn-safe width (or dyn/undefined) to take dynFrom.
  const widened: IrExpr[] = [];
  for (const o of operands) {
    const atWidth = o.kind === "recordKeyGet" ? L.recordKeyReadAtSlotWidth(o, DYN) : null;
    if (atWidth !== null) { widened.push(atWidth); continue; }
    if (o.type.kind === "dyn") { widened.push(o); continue; }
    if (!isDynSafeReadWidth(L, o.type) && !isUnitType(o.type)) return null;
    widened.push(L.coerceToExpected(o, DYN));
  }
  if (widened.some((w) => w.type.kind !== "dyn")) return null;
  return init.kind === "nullish"
    ? { kind: "nullish", left: widened[0]!, right: widened[1]!, type: DYN, loc: init.loc }
    : { kind: "ternary", cond: init.cond, then: widened[0]!, else_: widened[1]!, type: DYN, loc: init.loc };
}

/** THE SAME BINDING WHEN THE `??` HAS ALREADY WIDENED ITSELF — the shape
 * `lowerNullishCoalesce` hands back, which the rung above cannot see.
 *
 * ```ts
 * const rawRemoteJidAlt = attrs.sender_pn ?? attrs.sender_lid
 * ```
 *
 * zapo `message/primitives/incoming.ts:66-68`
 * (`extractMessageIdentityAttrs`), and it is the site the SCRIPTC_DC_WHERE
 * instrument names ELEVEN times in one paired run — every inbound decrypt
 * plus one. Both keys are absent on an ordinary 1:1 message, and the
 * author's next line is `...keyIdentity` spreading only the defined ones.
 *
 * `keyedReadLocalShortCircuitAtDynWidth` was written for exactly this
 * spelling and never fires on it, for a reason that is not the reason. Its
 * gate is `init.kind !== "nullish" && init.kind !== "ternary"`, and when the
 * LEFT operand is a bare index-signature read — not a union —
 * `lowerNullishCoalesce`'s own dyn rung has already run first: it widens
 * both operands, builds the `nullish` at dyn width, and then checks the
 * result BACK to the checker's type, returning a `dynCheck` WRAPPING the
 * nullish. So `init.kind` is `dynCheck`, the rung declines, and the
 * validated exit throws `expected string at $, got undefined` where Node
 * prints nothing at all because both keys are simply absent.
 *
 * The rung above fires on `const type = input.typeOverride ?? node.attrs.type`
 * — whose left IS a union, so the `??` takes its union path and hands back a
 * bare `nullish`. That is why the rule reads as working: it does, on the
 * spelling where the left is not itself a keyed read.
 *
 * What this adds is only the ability to see through that wrapper, and the
 * reasoning is the binding rule's, unchanged and quoted from it: the LOCAL
 * takes dyn, every REFERENCE re-decides, a use that needs the value gets the
 * catchable dyn-boundary TypeError and a use that only asks whether it is
 * there answers. Dropping the wrapper drops a VALIDATION and never the
 * operand — the same thing `narrowBridgeDyn` does for a test, and the same
 * thing `lowerNullishCoalesce` itself already does when the enclosing
 * consumer is another `??`.
 *
 * The restrictions carry literally:
 *
 * - the check's own width must be a DYN-SAFE read width, so the operands
 *   inside it were widened without a `dynFrom` deep copy severing aliasing;
 * - the slot must be that width, or that width plus an undefined arm
 *   (`keyedReadBindingSameWidth`);
 * - at least one operand must be an index-signature read the `??` actually
 *   widened — a `recordKeyGet` already AT dyn width over a shape with an
 *   index signature. A short circuit with no such read in it is not this
 *   rule's business and is left byte-for-byte alone;
 * - the wrapper must be the `??`'s own validated exit, not a narrow bridge
 *   and not an `as` cast: the inner node is a `nullish`/`ternary` already
 *   typed dyn, which is the one shape lowerNullishCoalesce's dyn rung
 *   builds, and a written cast's check is the program's own request.
 *
 * `SCRIPTC_LOCALSC2_OFF=1` ablates it. */
function keyedReadLocalShortCircuitAlreadyWidened(L: Lowerer, init: IrExpr, slot: IrType): IrExpr | null {
  if (process.env["SCRIPTC_LOCALSC2_OFF"] === "1") return null;
  // Two shapes, and they are the SAME `??` at two chain lengths. A chain of
  // two comes back WRAPPED in the validated exit (`a ?? b` typed `string`);
  // a chain of three comes back BARE and dyn-typed, because the inner `??`
  // is `nullishTestedByParent` and is handed over at dyn width, which makes
  // the outer `??`'s left a dyn and sends it down lowerNullishCoalesce's
  // dyn arm. Both are the same question about the same binding.
  let inner = init;
  if (init.kind === "dynCheck") {
    if (init.narrowBridge === true) return null;
    // The wrapper's own type must be the read's width, or that plus an
    // undefined arm — the binding rule's second restriction, verbatim.
    if (!keyedReadBindingSameWidth(L, slot, init.type)) return null;
    inner = init.value;
  }
  if (inner.kind !== "nullish" && inner.kind !== "ternary") return null;
  if (inner.type.kind !== "dyn") return null;
  // The width no `dynFrom` deep-copies: the SLOT is the checker's type for
  // the short circuit, so it is the width the operands were widened from.
  const bare = slot.kind === "union" && L.armTag(slot.unionId, UNDEFINED_T) >= 0
    ? L.stripUndefinedArm(slot)
    : slot;
  if (!isDynSafeReadWidth(L, bare)) return null;
  if (!widenedKeyedReadInside(L, inner, 0)) return null;
  return inner;
}

/** Is there an index-signature keyed read ALREADY at dyn width somewhere in
 * this short circuit's operands? That is the "at least one operand must be a
 * read this rule can actually serve" restriction, asked of the widened tree
 * instead of the unwidened one — and it recurses, because a chain of three
 * nests one short circuit inside another. Depth-bounded so a malformed tree
 * cannot spin. */
function widenedKeyedReadInside(L: Lowerer, e: IrExpr, depth: number): boolean {
  if (depth > 8) return false;
  if (e.kind === "recordKeyGet") {
    return e.type.kind === "dyn" && !!L.shapes.get(e.shapeId)?.indexValue;
  }
  if (e.kind === "nullish") {
    return widenedKeyedReadInside(L, e.left, depth + 1) || widenedKeyedReadInside(L, e.right, depth + 1);
  }
  if (e.kind === "ternary") {
    return widenedKeyedReadInside(L, e.then, depth + 1) || widenedKeyedReadInside(L, e.else_, depth + 1);
  }
  return false;
}

/** The same binding at FILE scope, asked from the syntax. A global's type
 * is fixed before any body lowers, so the rule below cannot inspect a
 * lowered read; it asks the checker instead — an index-signature receiver,
 * a key the signature (not a declared field) answers, a primitive value
 * type, and a binding spelled at exactly that width. Answering true only
 * sets the slot to dyn: the declaration then lowers with a DYN
 * expectation, where coerceToExpected's own recordKeyReadAtSlotWidth does
 * the widening and declines anything it cannot serve — so a false positive
 * costs a dyn box and changes no answer. */
export function keyedReadGlobalIsDyn(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return false;
  let e: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  let recv: ts.Expression;
  let key: string | null;
  if (ts.isPropertyAccessExpression(e) && e.questionDotToken === undefined && ts.isIdentifier(e.name)) {
    recv = e.expression;
    key = e.name.text;
  } else if (ts.isElementAccessExpression(e) && e.questionDotToken === undefined) {
    recv = e.expression;
    key = ts.isStringLiteralLike(e.argumentExpression) ? e.argumentExpression.text : null;
  } else {
    return false;
  }
  // The receiver must be a RECORD with an index signature — the same
  // condition recordKeyReadAtSlotWidth checks on the lowered read, asked
  // of the type instead of the node. Arrays, tuples and every other
  // index-like receiver are not this rule's business.
  const recvT = L.typeOf(recv);
  const recvIr = L.mapTypeOf(recvT);
  if (recvIr?.kind !== "record") return false;
  if (L.shapes.get(recvIr.shapeId)?.indexValue === undefined) return false;
  // A DECLARED field always answers, so widening it would box a value that
  // is never absent — and a signature-free shape's keyed read keeps the
  // stranded stance it has today.
  if (key !== null && L.checker.getPropertyOfType(recvT, key) !== undefined) return false;
  const read = L.mapTypeOf(L.typeOf(e));
  if (read === null) return false;
  if (!isImmutablePrimitiveWidth(L, read)) return false;
  const slot = L.mapTypeOf(L.typeOf(decl.name));
  if (slot === null) return false;
  return (
    typeEquals(slot, read) ||
    (slot.kind === "union" &&
      L.armTag(slot.unionId, UNDEFINED_T) >= 0 &&
      typeEquals(L.stripUndefinedArm(slot), read))
  );
}

/** The binding whose initializer names an EXISTING checked-dynamic value —
 * `const a = ns`, where `ns` is a JS file-scope object literal and so holds
 * the dyn object itself (collectGlobals' object-literal rule, which exists
 * precisely so the literal keeps JS's object identity).
 *
 * Without this the identity is lost one statement later. The checker types
 * `a` by INFERENCE over `ns`'s literal, which maps to a closed record, and a
 * record is a monomorphic C struct: the assignment materializes a FRESH
 * instance through the dynCheck builder and copies the declared members into
 * it. So `a === ns` is false, `a.v = 99` lands on the copy, and a write made
 * through `ns` after the binding exists is invisible through `a`. Node has
 * ONE object. This is the dyn face of adoptedInstanceClassOf, whose comment
 * makes the identical argument for a class instance, and of the file-scope
 * object-literal rule itself one declaration along.
 *
 * A record slot cannot be persuaded to alias — its fields ARE struct
 * members — so the only place the copy can be declined is the slot's TYPE,
 * which is what this answers.
 *
 * The dyn-ness is a LOWERING fact, not a checker one: `ns`'s checker type is
 * the very record this refuses, and what makes the value dynamic is the
 * global collectGlobals already registered for it. So the question asked is
 * that global's type, and a name with no registered dyn global answers no.
 *
 * JAVASCRIPT sources only. `dynAliasRootOf` spells the initializers whose
 * value is provably checked-dynamic, each ending at one ROOT identifier that
 * answers for the whole expression:
 *
 *   - a MEMBER CHAIN over an identifier — `ns`, `root.sub`, `root.mid.leaf`,
 *     `root["sub"]`. A member read off a checked-dynamic receiver IS
 *     checked-dynamic, so the chain's value is the object sitting at that key
 *     when the declaration ran. THIS arm is the aliasing one.
 *   - `{ ...src }` and `structuredClone(src)` over such a value. These build
 *     a FRESH object and must keep doing so — what they need the slot for is
 *     the WIDTH: a shallow or deep copy of a dyn value is a dyn value, and a
 *     record slot would re-materialise it and drop exactly the run-time keys
 *     the copy exists to carry.
 *
 * Everything else — a call, an element read at a computed key — has a
 * lowering of its own whose result this cannot predict, and collectGlobals
 * runs before any body lowers. In TypeScript the record is an ANNOTATION the
 * author wrote, and a checked cast into it is what they asked for; the copy
 * is then the promise, not the defect.
 *
 * The chain names the object AT the key, not the key: `root.sub = {...}`
 * after the binding exists REBINDS the key and the binding must keep the
 * object it named. That falls out of reading the member once, which is what
 * the declaration already does — a fix that re-read the key instead would
 * answer the new object where Node answers the old one.
 *
 * `bindingHoldsItsInitializer` is the same proof both adoption arms rest on:
 * a `let` reassigned later could name an unrelated value. */
function dynAliasRootOf(L: Lowerer, e: ts.Expression, depth: number): ts.Identifier | null {
  if (depth > 8) return null;
  let x: ts.Expression = e;
  for (;;) {
    if (ts.isParenthesizedExpression(x)) { x = x.expression; continue; }
    // An OPTIONAL link is out: `root?.sub` yields undefined for a nullish
    // receiver, and a slot that took the dyn value would have to hold that
    // undefined too — a different question with a different answer.
    if (ts.isPropertyAccessExpression(x) && x.questionDotToken === undefined && ts.isIdentifier(x.name)) {
      x = x.expression;
      continue;
    }
    if (
      ts.isElementAccessExpression(x) && x.questionDotToken === undefined &&
      ts.isStringLiteralLike(x.argumentExpression)
    ) {
      x = x.expression;
      continue;
    }
    break;
  }
  if (ts.isIdentifier(x)) return x;
  // `{ ...src }` — a FRESH object, and a checked-dynamic one: with a dyn
  // source the literal builds through lowerDynSpreadObjectLiteral, so the
  // slot has to take a dyn value or the shallow copy is re-materialised into
  // a record and loses the run-time keys it just went to the trouble of
  // copying. The binding does NOT alias here and must not: the aliasing
  // answer belongs to the identifier arm above.
  if (ts.isObjectLiteralExpression(x)) {
    for (const p of x.properties) {
      if (!ts.isSpreadAssignment(p)) continue;
      const r = dynAliasRootOf(L, p.expression, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  // `structuredClone(v)` over a dyn `v` answers a dyn DEEP copy, for the
  // same reason and with the same non-aliasing.
  if (
    ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === "structuredClone" &&
    x.arguments.length >= 1 && L.isStdlibSymbol(L.resolveValueSymbol(x.expression) ?? undefined)
  ) {
    return dynAliasRootOf(L, x.arguments[0]!, depth + 1);
  }
  // `Object.assign(target, ...sources)` — the third spelling of the same
  // width question, and the only one of the three that ALIASES: it mutates
  // the target and answers it, which is why a dyn TARGET carries straight
  // through. A FRESH literal target answers a new object instead, and takes
  // the dyn width from whichever source has it.
  //
  // A target that is neither is deliberately out: `Object.assign(staticRec,
  // dynSrc)` answers staticRec, a slot the value has no dyn representation
  // of, and predicting dyn there would replace an alias with a boxed copy —
  // a silent wrong answer traded for the silent wrong answer above it.
  if (
    ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) &&
    x.expression.name.text === "assign" && L.isStdlibGlobal(x.expression.expression, "Object") &&
    x.arguments.length >= 1 && !x.arguments.some((z) => ts.isSpreadElement(z))
  ) {
    const fromTarget = dynAliasRootOf(L, x.arguments[0]!, depth + 1);
    if (fromTarget !== null) return fromTarget;
    let t: ts.Expression = x.arguments[0]!;
    while (ts.isParenthesizedExpression(t)) t = t.expression;
    if (!ts.isObjectLiteralExpression(t)) return null;
    for (const arg of x.arguments.slice(1)) {
      const r = dynAliasRootOf(L, arg, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  return null;
}

export function dynAliasBindingName(L: Lowerer, decl: ts.VariableDeclaration): ts.Identifier | null {
  // The SYNTAX first, then the checker, then the file walk: this runs at
  // every declaration of every JS source in the program, and
  // bindingHoldsItsInitializer scans the declaring file for writes.
  if (decl.initializer === undefined || decl.type !== undefined) return null;
  if (!ts.isIdentifier(decl.name)) return null;
  const init = dynAliasRootOf(L, decl.initializer, 0);
  if (init === null) return null;
  if (!isJsSourceFile(decl.getSourceFile())) return null;
  // Only where the slot would otherwise COPY. A binding the checker already
  // types `any` is dyn by the ordinary fallback and nothing here fires.
  if (L.mapTypeOf(L.typeOf(decl.name))?.kind !== "record") return null;
  return bindingHoldsItsInitializer(L, decl) ? init : null;
}

/** The FILE-SCOPE half, which has to PREDICT: collectGlobals runs before any
 * body lowers, so it asks the registered global instead of the lowered
 * value. lowerVarDecl's local rung asks the value itself.
 *
 * The prediction reaches a whole member CHAIN through the ROOT identifier,
 * because a member read off a checked-dynamic receiver is checked-dynamic at
 * every link: if `root` holds the dyn object then so does `root.mid.leaf`.
 * A false positive costs a dyn box and no answer — keyedReadGlobalIsDyn's
 * own argument, and the same one here: the declaration then lowers with a
 * DYN expectation, and coerceToExpected widens or declines. */
export function dynAliasBindingIsDyn(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  const init = dynAliasBindingName(L, decl);
  if (init === null) return false;
  const sym = L.checker.getSymbolAtLocation(init);
  if (!sym) return false;
  return L.globalsBySymbol.get(sym)?.type.kind === "dyn";
}

/** The COMPOSITE twin of keyedReadGlobalIsDyn, and the reason it had to be
 * written separately: a FILE-SCOPE declaration never reaches lowerVarDecl's
 * local rung ladder at all. Its slot is fixed by collectGlobals before any
 * body lowers, and the statement is just `assign` of
 * `lowerExprExpecting(initializer, g.type)` — and coerceToExpected
 * deliberately does not offer recordKeyReadAtUndefinedArm. So
 *
 *     function f() { const a: B | undefined = bs["nope"]; ... }  // undefined
 *     const g: B | undefined = bs["nope"]                        // ABORTED
 *
 * diverged on nothing but the scope. The SCALAR case had no such hole only
 * because keyedReadGlobalIsDyn exists as its own syntactic twin; the
 * composite had none. This is that twin.
 *
 * It answers the ARMED slot type (`T | undefined`) rather than a boolean,
 * because unlike the dyn case the slot is not a fixed width: the author's
 * own annotation is kept when there is one, and an INFERRED binding
 * (`const g = bs["nope"]`, which tsc types `B`) gets the synthesized arm —
 * the same two cases keyedReadBindingSameWidth draws for the local.
 *
 * Everything else is keyedReadGlobalIsDyn's, clause for clause: an
 * index-signature receiver, a key the signature and not a declared field
 * answers, and no `?.` on the access itself. The WIDTH clause is the
 * inverse of the dyn twin's, so the two partition and a declaration can
 * never take both.
 *
 * `SCRIPTC_GLOBALARM_OFF=1` ablates this rung alone (and
 * `SCRIPTC_COMPARM_OFF=1` ablates it with its function-scope twin), so one
 * binary emits both sides. */
export function keyedReadGlobalArmedType(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
  if (process.env["SCRIPTC_COMPARM_OFF"] === "1") return null;
  if (process.env["SCRIPTC_GLOBALARM_OFF"] === "1") return null;
  if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
  let e: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  let recv: ts.Expression;
  let key: string | null;
  if (ts.isPropertyAccessExpression(e) && e.questionDotToken === undefined && ts.isIdentifier(e.name)) {
    recv = e.expression;
    key = e.name.text;
  } else if (ts.isElementAccessExpression(e) && e.questionDotToken === undefined) {
    recv = e.expression;
    key = ts.isStringLiteralLike(e.argumentExpression) ? e.argumentExpression.text : null;
  } else {
    return null;
  }
  const recvT = L.typeOf(recv);
  const recvIr = L.mapTypeOf(recvT);
  if (recvIr?.kind !== "record") return null;
  if (L.shapes.get(recvIr.shapeId)?.indexValue === undefined) return null;
  if (key !== null && L.checker.getPropertyOfType(recvT, key) !== undefined) return null;
  const read = L.mapTypeOf(L.typeOf(e));
  if (read === null) return null;
  // Exactly the widths the dyn twin refuses, and only those a union arm
  // can carry (armCarryableWidth's list — a `dyn | undefined` is not a
  // union this IR has).
  if (isDynSafeReadWidth(L, read)) return null;
  if (!armCarryableWidth(read)) return null;
  const slot = L.mapTypeOf(L.typeOf(decl.name));
  if (slot === null) return null;
  if (typeEquals(slot, read)) return L.withUndefinedArm(read);
  if (
    slot.kind === "union" &&
    L.armTag(slot.unionId, UNDEFINED_T) >= 0 &&
    typeEquals(L.stripUndefinedArm(slot), read)
  ) {
    return slot;
  }
  return null;
}

/** The slot type of an initializer-less, unannotated JavaScript `let x;`
 * whose every assignment stores ONE statically-mapped type.
 *
 * `let x;` is an evolving `any`: tsc types each REFERENCE by control flow
 * (the join of what was assigned on the paths reaching it), but the
 * declaration itself has no type, so the lowering gave the binding the
 * checked-dynamic slot — and a checked-dynamic slot cannot hold a URL, a
 * class instance or a Buffer, so ws's `let parsedUrl; if (address
 * instanceof URL) parsedUrl = address; else parsedUrl = new URL(address)`
 * fenced at every use. When every `x = e` in the declaring scope (nested
 * functions included) has an `e` whose checker type maps to the same IR
 * type T, the binding is a slot of `T | undefined`: undefined is the
 * unassigned state JS gives it, reads bridge to the narrowed type tsc
 * assigns at each reference (maybeNarrow, a validated extraction), and
 * writes wrap into the arm. Any OTHER write (compound, ++/--, a
 * destructuring or for-in/of target), a type that does not map, two
 * different types, or no assignment at all keeps the checked-dynamic
 * slot exactly as before. */
function evolvedLetType(L: Lowerer, decl: ts.VariableDeclaration, isLet: boolean): IrType | null {
  if (!isLet || !isJsSourceFile(decl.getSourceFile())) return null;
  if (decl.initializer !== undefined || decl.type !== undefined || !ts.isIdentifier(decl.name)) return null;
  if (!ts.isVariableDeclarationList(decl.parent) || !ts.isVariableStatement(decl.parent.parent)) return null;
  const scope = decl.parent.parent.parent;
  const nameNode = decl.name;
  const sym = L.checker.getSymbolAtLocation(nameNode);
  if (!sym) return null;
  const rhss: ts.Expression[] = [];
  let bad = false;
  const isAssignTargetContainer = (n: ts.Node): boolean => {
    // `n` sits inside a destructuring-assignment pattern: climb the pattern
    // forms to the `=` whose left side the pattern is.
    let cur: ts.Node = n;
    for (;;) {
      const p: ts.Node | undefined = cur.parent;
      if (p === undefined) return false;
      if (ts.isArrayLiteralExpression(p) || ts.isSpreadElement(p) || ts.isParenthesizedExpression(p)) { cur = p; continue; }
      if (ts.isObjectLiteralExpression(p)) { cur = p; continue; }
      if (ts.isPropertyAssignment(p) && p.initializer === cur) { cur = p; continue; }
      if (ts.isShorthandPropertyAssignment(p) || ts.isSpreadAssignment(p)) { cur = p; continue; }
      return ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.left === cur && cur !== n;
    }
  };
  const visit = (n: ts.Node): void => {
    if (bad) return;
    if (ts.isIdentifier(n) && n !== nameNode && n.text === nameNode.text && L.checker.getSymbolAtLocation(n) === sym) {
      const p = n.parent;
      if (ts.isBinaryExpression(p) && p.left === n) {
        const k = p.operatorToken.kind;
        if (k === ts.SyntaxKind.EqualsToken) {
          rhss.push(p.right);
        } else if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
          bad = true;
        }
      } else if (
        (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
        (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        bad = true;
      } else if ((ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === n) {
        bad = true;
      } else if (isAssignTargetContainer(n)) {
        bad = true;
      }
    }
    n.forEachChild(visit);
  };
  visit(scope);
  if (bad || rhss.length === 0) return null;
  let slot: IrType | null = null;
  for (const rhs of rhss) {
    // A monomorphized instance overlays its own argument types on the
    // parameters, which also replaces the checker's flow narrowing of them:
    // inside `if (address instanceof URL) x = address`, the instance
    // `address: string` makes the stored value a string while the checker
    // (and the program's meaning) says URL. That statement is on a path the
    // instance can never take (the condition folds false, and the branch is
    // not lowered — lowerIf's pruning), so it must not vote for the slot.
    {
      const raw = L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(rhs));
      if ((raw.flags & ts.TypeFlags.Any) === 0) {
        const rawIr = L.mapTypeOf(raw);
        const overIr = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.typeOf(rhs)));
        if (rawIr !== null && overIr !== null && !typeEquals(rawIr, overIr)) continue;
      }
    }
    const t = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.typeOf(rhs)));
    if (
      t === null || t.kind === "dyn" || t.kind === "void" || t.kind === "jsval" || t.kind === "caught" ||
      isUnitType(t)
    ) {
      return null;
    }
    if (slot === null) slot = t;
    else if (!typeEquals(slot, t)) return null;
  }
  return slot === null ? null : L.withUndefinedArm(slot);
}

/** `const created = { id, members: [] }; this.state = created` in TypeScript: the literal's own `[]` is never[] (the number[] slot), which no record
 * with a `members: Member[]` field takes, and a copy would split the one object Node has. Every use of the binding that flows it whole into a record
 * slot names that record; the literal is built as it from the start. Null unless the uses agree on one record holding every property. */
function emptyArrayMemberFlowType(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
  if (!ts.isIdentifier(decl.name) || decl.type !== undefined || decl.initializer === undefined || isJsSourceFile(decl.getSourceFile())) return null;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isObjectLiteralExpression(init)) return null;
  const emptyArray = (p: ts.ObjectLiteralElementLike): boolean =>
    ts.isPropertyAssignment(p) && ts.isArrayLiteralExpression(p.initializer) && p.initializer.elements.length === 0;
  if (!init.properties.some(emptyArray)) return null;
  const names: string[] = [];
  for (const p of init.properties) {
    if ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return null;
    names.push(p.name.text);
  }
  const symbol = L.checker.getSymbolAtLocation(decl.name);
  if (!symbol) return null;
  const text = decl.name.text;
  let scope: ts.Node = decl.parent;
  while (scope.parent !== undefined && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  let found: string | null = null;
  let foundTs: ts.Type | null = null;
  let agreed = true;
  const visit = (n: ts.Node): void => {
    if (!agreed) return;
    if (ts.isIdentifier(n) && n !== decl.name && n.text === text && L.checker.getSymbolAtLocation(n) === symbol) {
      const ctx = L.checker.getContextualType(n);
      const slot = ctx ? L.checker.getNonNullableType(ctx) : null;
      const mapped = slot ? L.mapTypeOf(slot) : null;
      if (mapped?.kind !== "record") return;
      const fields = L.shapes.get(mapped.shapeId)?.fields;
      if (!fields || !names.every((name) => fields.some((f) => f.name === name))) return;
      if (found !== null && found !== mapped.shapeId) agreed = false;
      found = mapped.shapeId;
      foundTs = slot;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(scope);
  if (!agreed || found === null || foundTs === null) return null;
  L.literalCtxOverride.set(init, foundTs);
  return { kind: "record", shapeId: found };
}

export function lowerVarDecl(L: Lowerer, decl: ts.VariableDeclaration, isLet: boolean): IrStmt | null {
    if (webCryptoGlobalDestructure(L, decl)) return null;
    refuseWebCryptoFlowsAt(L, decl);
    // A helper unrolled into accessors of a class (registerHelperAccessors): its body is never a value.
    if (L.helperDecls.has(decl)) return null;
    // `const { encrypt } = subtle`: a WebCrypto member with no lowering refuses at the binding (lower-exprs.ts).
    if (ts.isObjectBindingPattern(decl.name) && decl.initializer !== undefined) {
      refuseUnloweredWebCryptoPattern(L, decl.name, decl.initializer);
    }
    // --provenance-sources: an elided pure-annotated dead const emits
    // nothing (collectGlobals registered no global by the same test —
    // see provenanceElidedConstDecl). Checked FIRST: the mixin/alias
    // probes below would otherwise claim the call-initializer shape and
    // put its fences on the build.
    if (provenanceElidedConstDecl(L, decl)) return null;
    // A declaration-file const the compiled twin exports registers no slot, so no statement either (dtsTwinOwnedConst).
    if (dtsTwinOwnedConst(L, decl)) return null;
    // `const f = String.fromCharCode` whose every reference is a call (lower-builtins.ts):
    // the binding has no storage; each call lowers as the member's own call.
    if (isStringCallAliasDecl(L, decl)) return null;

    // A TRAP declaration — the initializer's chain roots at an
    // ambient-undefined name (`declare function factory...; const make =
    // factory<T>()`): Node throws the root's ReferenceError while
    // evaluating the initializer, module init unwinds THERE, and nothing
    // after — including every reference to this binding — ever runs. The
    // statement lowers to exactly that throw; the binding registers as a
    // trap (references lower to the same never-reached shape), and no
    // storage or type mapping is needed for a value that never exists.
    // Written bindings keep ordinary storage (trapDeclRootOf) — the
    // initializer read still lowers to the root's throw below.
    {
      const root = trapDeclRootOf(L, decl);
      if (root !== null) {
        for (const nameNode of boundIdentifiersOf(decl.name)) {
          const sym = L.checker.getSymbolAtLocation(nameNode);
          if (sym) L.trapBindings.add(sym);
        }
        return {
          kind: "exprStmt",
          expr: nsUndefRead(L, root.text, decl.initializer!, F64),
          loc: locOf(decl),
        };
      }
    }
    if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);

    // A NULLISH generic binding (`const i: I<A & B> = null as any` — the
    // declared type has no mapping, the value is provably null/undefined
    // forever): no storage exists; reads know the value (member reads and
    // method calls lower to Node's exact TypeError, nullish-to-nullish
    // flows to nothing), so the declaration emits nothing.
    if (nullishGenericBindingUnitOf(L, L.checker.getSymbolAtLocation(decl.name) ?? null) !== null) {
      return null;
    }

    // A DEAD unmappable binding (`var xs2: typeof Array;`, the write-only
    // `var f2: { <T, U>(x: T, y: U): T }`): never read anywhere in the
    // program, its initializer (if any) a side-effect-free value — Node
    // materializes the value and drops it, zero observable effect — so
    // the declaration emits nothing instead of fencing on a type the
    // program never consumes.
    if (deadUnmappableBinding(L, L.checker.getSymbolAtLocation(decl.name) ?? null, decl)) {
      return null;
    }

    // An initializer-LESS declaration named `module` or `exports` at the
    // top level of an import/export-free TS file shadows the CommonJS
    // wrapper binding: Node hosts such a file as CJS, where
    // `var module: any;` leaves the REAL module object visible (var
    // re-declaration keeps the wrapper's value) — a compiled module would
    // read undefined where Node reads the module object, so the shape
    // fences instead of diverging. Files with ESM syntax have no wrapper
    // and keep the plain-variable lowering.
    if (
      !decl.initializer &&
      (decl.name.text === "module" || decl.name.text === "exports") &&
      ts.isVariableStatement(decl.parent.parent) &&
      ts.isSourceFile(decl.parent.parent.parent) &&
      !isJsSourceFile(decl.getSourceFile()) &&
      !decl.getSourceFile().statements.some(
        (s) =>
          ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || ts.isExportAssignment(s) ||
          (ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true),
      )
    ) {
      L.unsupported(
        "SC1090",
        decl.name,
        `initializer-less top-level declarations named '${decl.name.text}' in an import/export-free file (Node hosts the file as CommonJS, where the wrapper's own binding keeps its value — the declaration reads as the module object there, which has no lowering; rename the variable or give it an initializer)`,
      );
    }

    // `const execFileAsync = promisify(execFile)` — the one lowered
    // util.promisify shape: the binding registers (calls through it lower
    // to the interned async-exec helper; value uses fence) and the
    // declaration itself emits nothing — the promisified function value
    // never exists at runtime. collectGlobals skipped registering a
    // module global for it by the same test.
    if (L.promisifiedExecFileDecl(decl.name, decl.initializer)) return null;

    // `const inspect = require("util").inspect` — a named import in const
    // clothing: builtinImportOf resolves uses through the module tables;
    // the declaration is alias plumbing and emits nothing (collectGlobals
    // skipped its global by the same test).
    if (builtinMemberRequireDecl(decl.name, decl.initializer)) return null;

    // `const require = createRequire(import.meta.url)` — compile-time
    // plumbing: each call through the binding resolves per site
    // (lowerCreateRequireCall); no storage, no code (collectGlobals
    // skipped its global by the same test).
    if (!isLet && createRequireBindingDecl(L, decl.name, decl.initializer)) return null;
    if (!isLet && bufferSpeciesAliasDecl(L, decl.name, decl.initializer)) return null;

    // `const fs = require("node:fs")` through that binding — a builtin
    // namespace import in const clothing: alias plumbing, no storage
    // (builtinNamespaceModuleOf resolves member uses).
    if (!isLet && createRequireNamespaceDecl(L, decl.name, decl.initializer)) return null;
    if (builtinNamespaceCastAliasOf(L, decl.name, decl.initializer) !== null) return null;

    // `const { NGHTTP2_CANCEL } = http2.constants` — a destructure over
    // the baked constants table: alias plumbing, no storage (uses read
    // their literals via builtinConstantBindingOf; collectGlobals skipped
    // the globals by the same test).
    if (L.builtinConstantsDestructureDecl(decl.name, decl.initializer)) return null;
    // `const CODES = ns.SomeEnum` / `const { A } = SomeEnum`: no storage (lower-enums.ts).
    if (enumAliasSymbolOf(L, decl.name, decl.initializer) !== null || enumDestructureDecl(L, decl.name, decl.initializer)) return null;

    // `const Writable = stream.Writable` — a stream class through the
    // namespace binding: alias plumbing, no storage (uses resolve through
    // builtinStreamInfoOf's alias following).
    if (!isLet && streamClassAliasDecl(L, decl.name, decl.initializer)) return null;

    // `const process = globalThis.process` — a stdlib-global snapshot:
    // alias plumbing (see stdlibGlobalAliasDecl), no storage, no code.
    if (!isLet && stdlibGlobalAliasDecl(L, decl.name, decl.initializer)) return null;
    // `var Buffer = require("buffer").Buffer` / `const B = Buffer`: the Buffer class
    // under another name (stdlibBufferVarAliasDecl; never-assigned is checked there).
    if (stdlibBufferVarAliasDecl(L, decl.name, decl.initializer)) return null;

    // `var hasOwnProperty = Object.prototype.hasOwnProperty` — compile-time
    // plumbing: the `.call(o, k)` uses lower to the own-key probe through
    // the binding exactly as they do through the member access, and the
    // READ of Object.prototype (which has no lowering) never happens. The
    // `var` spelling is admitted here because the binding is checked
    // never-reassigned, not because the declaration keyword says so.
    if (hasOwnPropertyAliasDecl(L, decl.name, decl.initializer)) return null;

    // `const f = <T>(x: T) => x` — a generic function value binding: the
    // initializer monomorphizes per call-site-resolved signature exactly
    // like a generic function declaration (bindingGenericFnInfoOf —
    // file-scope declarations registered at collection, block-scoped ones
    // here, before any use in source order can lower), the binding has no
    // runtime value, and the statement emits nothing. Non-qualifying
    // shapes (reassigned bindings, declarations inside functions) fence
    // by name inside; a collection-time report dedupes.
    {
      const gfnNode = bindingGenericFnNodeOf(decl) ?? bindingContextualGenericFnNodeOf(L, decl);
      if (gfnNode) {
        bindingGenericFnInfoOf(L, decl, gfnNode);
        return null;
      }
    }

    // `const h = id` — an ALIAS of a generic function: the alias's symbol
    // registers the target's info (calls and pinned values resolve like
    // the target's own name), the binding has no runtime value, and the
    // statement emits nothing (collectGlobals skipped module-scope
    // globals by the same test; block-scoped aliases register here).
    if (bindingGenericFnAliasInfoOf(L, decl)) return null;

    // `const knownBy = (cmd) => ...` — an IMPLICIT-ANY function-value
    // binding in npm-static JS (function-scope bindings register here, in
    // source order before any use can lower; file-scope ones registered at
    // collection): calls monomorphize per argument types like a generic
    // binding, the binding has no runtime value, and the statement emits
    // nothing. Non-qualifying shapes (captures, reassignment, typed
    // params) answered null and keep today's closure story.
    {
      const implicitNode = implicitLocalFnNodeOf(L, decl);
      if (implicitNode) {
        implicitLocalFnInfoOf(L, decl, implicitNode);
        return null;
      }
    }

    // `const M = (Base: Ctor) => class extends Base {…}` — a NON-generic
    // mixin function binding: no runtime value exists (calls instantiate
    // per site — lower-mixins.ts); the statement emits nothing
    // (collectGlobals skipped its global by the same test).
    if (!isLet && isMixinFnBinding(L, decl)) return null;

    // `const Thing1 = Tagged(Derived)` — a mixin RESULT binding
    // (registered like a class declaration by collectGlobals; block-scoped
    // spellings fence inside the instantiation's position check): the
    // binding IS the instantiation's immortal class object — no storage,
    // no code. The demand here is idempotent (cached per call site) and
    // owns the diagnostics when the instantiation fences.
    if (!isLet && ts.isIdentifier(decl.name) && decl.initializer !== undefined) {
      let init: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isCallExpression(init) && mixinResultBindingClassOf(L, L.checker.getSymbolAtLocation(decl.name))) {
        return null;
      }
    }

    // File-scope declarations were pre-registered as module globals: the
    // "declaration" inside the init function is just the first assignment
    // (statics are zero/NULL-initialized; uninitialized globals need no
    // statement at all).
    const declSymbol = L.checker.getSymbolAtLocation(decl.name);
    const g = declSymbol ? L.globalsBySymbol.get(declSymbol) : undefined;
    if (g) {
      if (!decl.initializer) {
        // `let x: string | undefined;` at file scope: READABLE before any
        // assignment — JS gives undefined, so the slot must hold the
        // interned undefined arm, not stay NULL (a tag test on NULL would
        // fault). Other uninitialized globals need no statement (tsc's
        // definite-assignment analysis guards their reads).
        // `var x: string | undefined;` emits nothing HERE: its undefined
        // arm was assigned at the file init's entry (lowerFileInit's var
        // hoisting), and re-running the statement — a declaration inside
        // a loop — must NOT reset the persisting binding.
        if (isVarDeclared(decl)) return null;
        // Checked-dynamic globals hold the dyn undefined from their
        // declaration statement on; unions and jsval ride
        // unassignedSlotInit's arms.
        const wrapped = g.type.kind === "dyn" ? dynUndefinedExpr(locOf(decl)) : L.unassignedSlotInit(g.type, locOf(decl));
        if (wrapped) return { kind: "assign", localId: g.id, value: wrapped, loc: locOf(decl) };
        return null;
      }
      // The COMPOSITE keyed read at FILE scope. lowerVarDecl's rung ladder
      // below is unreachable from here, and coerceToExpected does not offer
      // recordKeyReadAtUndefinedArm, so the read arrived at the slot as a
      // bare `T` and its miss aborted. The initializer lowers UNEXPECTING
      // (once — the rung needs the raw recordKeyGet, which an expectation
      // has already converted away) and coerces itself if the rung
      // declines; the gate above is syntactic, so no other declaration
      // changes path.
      {
        const af = L.absentFlags.get(declSymbol!);
        if (af?.global) {
          const st = lowerAbsentGlobal(L, decl, g, af.global);
          if (st !== null) return st;
        }
      }
      if (keyedReadGlobalArmedType(L, decl) !== null) {
        const raw = L.lowerExpr(decl.initializer);
        const armed = keyedReadLocalAtUndefinedArm(L, raw, g.type);
        const value = armed ?? L.coerceInto(decl.initializer, raw, g.type);
        L.noteKeyRiskBinding(g.id, value);
        return { kind: "assign", localId: g.id, value, loc: locOf(decl) };
      }
      const init = L.lowerExprExpecting(decl.initializer, g.type);
      L.noteKeyRiskBinding(g.id, init);
      return { kind: "assign", localId: g.id, value: init, loc: locOf(decl) };
    }

    // A forward-captured const pre-declared as a TDZ box (an earlier
    // function in this scope captured it — predeclareForwardCapture): the
    // binding and its scope-entry varDecl already exist; the source
    // declaration is the one initializing `assign` into the shared box.
    const pre = declSymbol ? L.tdzPredeclared.get(declSymbol) : undefined;
    if (pre && decl.initializer) {
      L.tdzPredeclared.delete(declSymbol!);
      const init = L.lowerExprExpecting(decl.initializer, pre.type);
      return { kind: "assign", localId: pre.id, value: init, loc: locOf(decl) };
    }
    // The `let x!: T` half of the same shape: the box already exists at
    // scope entry and there is no initializer to fill it, so the statement
    // emits NOTHING and the box stays empty until the assignment below it.
    // predeclareForwardCapture admitted this only for a slot with no
    // representation for undefined, so leaving the box empty is not losing
    // a value it could have held.
    if (pre && !decl.initializer) {
      L.tdzPredeclared.delete(declSymbol!);
      // A WIDENED `let x!: T` (bangWidens): executing the declaration ends
      // the dead zone with Node's `undefined`.
      if (L.bangSymbols.has(declSymbol!)) {
        const undef = L.unassignedSlotInit(pre.type, locOf(decl));
        if (undef) return { kind: "assign", localId: pre.id, value: undef, loc: locOf(decl) };
      }
      return null;
    }

    // `var x = e` — an ASSIGNMENT into the function-scoped hoisted slot
    // (hoistVarBinding mints it on first encounter and pushes its varDecl
    // at the function root). Hoist-before-init so `var f = function () {
    // f(); }` resolves the self-reference to the binding it initializes.
    // `var x;` alone emits nothing: the binding exists (undefined-armed
    // types already hold the interned undefined arm), and a declaration
    // re-run in a loop must not reset the persisting value.
    if (isVarDeclared(decl) && declSymbol) {
      const local = hoistVarBinding(L, declSymbol, decl.name);
      if (!decl.initializer) return null;
      const init = L.lowerExprExpecting(decl.initializer, local.type);
      return { kind: "assign", localId: local.id, value: init, loc: locOf(decl) };
    }

    if (!decl.initializer) {
      // `let x: number;` — declared, uninitialized. tsc guarantees no read
      // before assignment (TS2454) and rejects uninitialized const (TS1155).
      // Unannotated `let x;` is an evolving `any` — the checked-dynamic
      // binding fallback (irTypeOf → dynFallbackType).
      // Undefined-armed unions (`let x: string | undefined;`) are readable
      // immediately (the type covers the unassigned state), so they
      // initialize to the interned undefined arm like an omitted optional.
      let type = L.irTypeOf(decl.name);
      if (type.kind === "dyn") {
        const evolved = evolvedLetType(L, decl, isLet);
        if (evolved !== null) type = evolved;
      }
      // `var v: void;` / `let x: undefined;` — a unit-only binding rides
      // the unit-only union (its undefined arm is the unassigned state,
      // which is also the only state).
      // A generic body spells its own slot types (`Awaited<T>`, a bare `T`),
      // and no such spelling carries the Void FLAG the test above reads, at
      // any instantiation. The bound-resolver companion answers for the one
      // bound at `void`: the same substitution, the same arms, reached by the
      // only route the flag test cannot take.
      if (
        type.kind === "void" &&
        (isUnitOnlyTsType(L.typeOf(decl.name)) ||
          isUnitOnlyBoundTsType(L.typeOf(decl.name), L.typeCtx))
      ) {
        type = unitOnlyUnion(L.unions);
      }
      if (type.kind === "void") L.badType(decl.name, L.typeOf(decl.name));
      // `let x!: T`: the assertion waives tsc's definite-assignment proof,
      // so a read before the first assignment (a closure, a later-declared
      // function) observes Node's `undefined`. A slot with no representation
      // for it (a NULL pointer, a garbage double) is widened to `T |
      // undefined`; reads go through lyingRead.
      type = L.bangWidens(decl, type, locOf(decl)) ?? type;
      const local = L.declareLocal(decl.name, decl.name.text, type, isLet);
      // tsc's definite-assignment analysis never guards `any` reads, so
      // uninitialized bindings must hold their world's undefined, never
      // NULL: unions the interned arm, dyn the dyn undefined, jsval the
      // engine's — all readable immediately, exactly Node.
      const init = type.kind === "dyn" ? dynUndefinedExpr(locOf(decl)) : L.unassignedSlotInit(type, locOf(decl));
      return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
    }

    // Initializer first: `const f = () => ...` should report the arrow
    // function (with its hint), not the unmappable declared type. If it
    // poisons, still declare the local when its type is representable, so
    // later references to this name don't produce cascading errors.
    let init: IrExpr;
    const flowType = isLet ? null : emptyArrayMemberFlowType(L, decl);
    try {
      const tableExpect = isLet ? null : (uniformTupleArrayExpectation(L, decl) ?? flowType ?? evolvedArraySlot(L, decl));
      init = tableExpect
        ? L.lowerExprExpecting(decl.initializer, tableExpect)
        : L.lowerExpr(decl.initializer);
      if (process.env["SCRIPTC_TABLE_TRACE"] && ts.isIdentifier(decl.name)) {
        process.stderr.write(`TABLE ${decl.name.text}: expect=${tableExpect ? L.fmt(tableExpect) : "-"} got=${init.type.kind}
`);
      }
    } catch (e) {
      if (e instanceof PoisonError) {
        const salvaged = L.mapTypeOf(L.typeOf(decl.name));
        if (salvaged && salvaged.kind !== "void") {
          L.declareLocal(decl.name, decl.name.text, salvaged, isLet);
        }
      }
      throw e;
    }
    // A dyn initializer under an unmappable declared type (`const ws =
    // pkg.workspaces` — the lowering world types the unknown-receiver read
    // `any`, which a static build cannot hold): the VALUE is a dyn
    // subtree, so the local stays dyn — later narrowing tests and checked
    // casts read it like any JSON.parse result.
    // `const p = import("./m")` / `const ns = await import("./m")`: the
    // island promise/handle is the import expression's only production —
    // the binding holds it, whatever the checker's namespace type mapped
    // to (the island-HANDLE local story). Below that: a never-tainted JS
    // binding type (`const cmd = ['pwd', []]` infers (string | never[])[])
    // is inference residue, not element information — unmappable, so the
    // dyn initializer keeps the binding checked-dynamic.
    const bindingTainted = neverTaintedJsType(L, decl.name, L.typeOf(decl.name));
    // SCRIPTC_ADOPT_LET_OFF declines the LET half AFTER its probe has
    // printed, so a census run with it set lists exactly the declarations
    // this change moves while the compiler still behaves like main. That is
    // the positive control the census rests on.
    const adoptLetOff = process.env["SCRIPTC_ADOPT_LET_OFF"] !== undefined;
    // SCRIPTC_ADOPT_WHY names every binding the arm adopts, tagging the LET
    // ones — the half this change adds.
    const adoptWhy = (Lx: Lowerer, d: ts.VariableDeclaration, t: IrType): void => {
      if (process.env["SCRIPTC_ADOPT_WHY"] === undefined) return;
      const l = locOf(d.name);
      console.error(`[adoptwhy${isLet ? "-let" : ""}] ${l.file}:${l.start} ${d.name.getText()}: record -> ${t.kind === "object" ? `object:${t.className}` : t.kind}`);
    };
    let type =
      flowType ??
      // A binding holding a freshly constructed SYNTHESIZED PROTOTYPE-CLASS
      // instance whose checker type maps to NOTHING. The `any` is not
      // information: this world's checker performs no JS constructor-function
      // inference (MEASURED -- TypeScript 5.9.3 answers `Box` for
      // `var b = new Box(7)` under this compiler's own options, and this world
      // answers `any`), so a dyn slot here would box the instance and lose its
      // methods at the first `b.get()`. The initializer's LOWERED type is the
      // proof this scope has, exactly as the record-adopt arm below argues,
      // and the `let` half rests on the same bindingHoldsItsInitializer proof.
      ((!isLet || bindingHoldsItsInitializer(L, decl)) &&
      init.type.kind === "object" && !bindingTainted &&
      L.classes.get(init.type.className)?.protoClass === true &&
      L.mapTypeOf(L.typeOf(decl.name)) === null
        ? init.type
        : null) ??
      (L.dynamic &&
      (init.type.kind === "jsval" ||
        (init.type.kind === "promise" && init.type.inner.kind === "jsval"))
        ? (importCallHandleType(decl.initializer) ??
          // An unchecked-overload call result (the resolved overload's
          // return type was never checked against the jsval-returning
          // implementation): the binding stores the handle — see
          // uncheckedOverloadHandleCall.
          (init.type.kind === "jsval" && uncheckedOverloadHandleCall(L, decl.initializer) ? JSVAL : null))
        : null) ??
      // The runtime-world local rule, dyn side (383(d)'s dispatch stance —
      // the island-HANDLE local rule's mirror): a binding whose
      // INITIALIZER lowered checked-dynamic stays dyn even where the
      // checker spells 'any' (`const parsers = options.parsers ?? {}` over
      // an 'object'-typed bag — the read is a dyn keyed read). Marshaling
      // into the engine here would deep-copy data and sever aliasing; the
      // value's world is the honest dispatch, and every use site already
      // handles dyn (validated exits, routed engine ops for wrapped
      // island members).
      (L.dynamic && init.type.kind === "dyn" && jsvalFlavoredType(L.mapTypeOf(L.typeOf(decl.name)) ?? DYN) ? DYN : null) ??
      // A CONST holding a freshly constructed class instance whose
      // DECLARED type is the interface the class implements (`const x:
      // Iface = new Impl()`, and the same through a construct-signature
      // alias). tsc already proved the instance satisfies the interface,
      // so the interface is erasure over a nominal value: keeping the
      // instance type reads members as the class's own methods instead
      // of demanding a record shape the value never had.
      //
      // `let` qualifies on the SAME proof, not on a weaker one: the arm
      // refuses a reassignable binding because a later assignment could
      // name an unrelated class, and bindingHoldsItsInitializer is the
      // proof that no later assignment exists. A `let` the file never
      // writes is a const the author did not spell, and leaving it on the
      // record route made it a SILENT WRONG ANSWER rather than a fence:
      // the copy loses a mutation made through the class and drops a write
      // made through the binding, on a program that compiles and exits 0.
      ((!isLet || bindingHoldsItsInitializer(L, decl)) &&
      init.type.kind === "object" && !bindingTainted
        ? (L.mapTypeOf(L.typeOf(decl.name))?.kind === "record"
            ? (adoptWhy(L, decl, init.type), isLet && adoptLetOff ? null : init.type)
            : null)
        : null) ??
      // The DYN twin of the arm directly above, for the value the same
      // sentence describes one representation over: `const a = ns` in a JS
      // file, where `ns` holds a checked-dynamic object. The record slot
      // COPIES — its fields are struct members, so the assignment runs the
      // dynCheck builder and materializes a fresh instance — and the copy
      // loses object identity, drops a write made through the binding, and
      // never sees one made through the source. Node has ONE object.
      // dynAliasBindingName carries the gates; the initializer's LOWERED
      // type is the proof this scope has and collectGlobals' twin does not.
      (dynAliasBindingName(L, decl) !== null && init.type.kind === "dyn" && !bindingTainted
        ? (adoptWhy(L, decl, DYN), DYN)
        : null) ??
      // A binding whose INITIALIZER is an ARRAY while the checker spells a
      // UNIFORM TUPLE of the same element: `const rs = await
      // Promise.allSettled([p, q])`, where the tuple overload types the
      // literal but the combinator builds a real array — with one shared
      // element type the tuple IS an array, which is the equivalence the
      // combinators' own lowering already rests on. Keeping the tuple would
      // demand a record the value never had (the shape check is what
      // fenced these bindings, while `const [a, b] = ...` always worked
      // because destructuring never materializes the tuple). The array
      // reads give the same elements — an indexed read answers the element
      // type, not an optional — plus length, iteration and the array
      // methods the tuple has no lowering for.
      (!bindingTainted && init.type.kind === "array"
        ? uniformTupleAsArray(L, L.typeOf(decl.name), init.type)
        : null) ??
      // `const st = setTimeout` in a TypeScript source: the timer global's
      // overloaded declared type maps nowhere (SC2007 at the binding if it is
      // asked), while the initializer lowered to the runtime's dyn function
      // (lower-exprs, and timerGlobalDeclType in lower-fnvalue.ts). The slot is that dyn value.
      (init.type.kind === "dyn" ? timerGlobalDeclType(L, decl.initializer) : null) ??
      (bindingTainted ? null : slotMapped(L, decl.name)) ??
      (init.type.kind === "dyn" ? DYN : null) ??
      // A CONST holding a class reference whose DECLARED type is a
      // construct-signature interface: `export const C = Impl as unknown
      // as CCtor`, the shape a package uses to publish a class while
      // keeping its implementation unexported. The cast is erasure, so
      // the initializer already lowered to the class's static side; the
      // interface is a compile-time claim with no runtime content, and
      // adopting it would lose the only thing that can be constructed.
      // `let` keeps the declared type: a later assignment could name an
      // unrelated class.
      (!isLet && init.type.kind === "classval" ? init.type : null) ??
      // A CONST whose INITIALIZER already lowered to a real function value
      // while its DECLARED type is an OVERLOAD SET. `const dh =
      // diffieHellman` is the shape: the shipped fallback declarations spell
      // crypto.diffieHellman with one signature, real @types/node spells it
      // with two (the synchronous options form and the callback form), so
      // the SAME program mapped its binding under the fallback and fenced on
      // its TYPE under real types -- SC2020 naming @types/node here, SC2007
      // where no node provenance applies. The corpus is entirely in the
      // fallback world and zapo is entirely in the real one, which is why
      // the fence was invisible to the suite.
      //
      // SC2007's rule is "a compiled function value is ONE signature", and
      // that rule is satisfied here rather than bypassed: the initializer
      // lowered, so exactly one compiled signature EXISTS and this adopts
      // it. The overload set is a compile-time claim with no runtime
      // content -- the same argument the classval case above makes. `let`
      // keeps the declared type: a later assignment could pick another arm.
      (!isLet && init.type.kind === "func" && L.checker.getCallSignatures(L.typeOf(decl.name)).length > 1
        ? init.type
        : null) ??
      // `const f = fetch` — a BUILTIN in value position. Same argument as
      // the overload arm above, one step further out: the initializer
      // lowered to a real function value (the interned builtin closure),
      // while the DECLARED type is the builtin's own signature, which maps
      // nowhere — fetch's `init` parameter is a RequestInit, and there is
      // no RequestInit value in this compiler. The slot takes the value's
      // type; a program that wrote its OWN annotation never reaches here
      // (mapTypeOf answered above, and a mismatch is a loud type error at
      // the assignment). Keyed on the initializer's shape, so no other
      // declaration in the program can be affected. See lower-fnvalue.ts.
      (!isLet && init.type.kind === "func"
        ? builtinFnValueDeclType(L, decl) ?? requireFnValueDeclType(L, decl)
        : null);
    // `const _exhaustive: never = backend` — the EXHAUSTIVENESS IDIOM, and
    // the one construction site the never mapping's own comment says
    // cannot exist (types.ts: "construction sites cannot exist (nothing
    // has type never to feed them)"). It exists in every strict-TS switch:
    // tsc narrows the discriminant to never in the default arm, and the
    // declaration is how a program asserts the arms are complete.
    //
    // The value is NOT unobservable, which is the part that makes this a
    // correctness fix rather than a convenience. The default arm RUNS
    // whenever an unsound cast escapes the switch — `describe('bogus' as
    // Backend)` is the shape, and every `never` assertion admits it —
    // and Node then interpolates the REAL value into the message the
    // idiom's next line builds. So the binding takes the INITIALIZER's
    // type, and `${_exhaustive as string}` prints "bogus" exactly as Node
    // does. Held in the f64 slot the never mapping hands out, a string
    // initializer fenced SC1090 ('string' values where 'number' is
    // expected) and every use of the binding inherited SC2004 — which is
    // what the messaging bench's `_store-factory.ts:91,92` are.
    //
    // Numeric discriminants already worked by accident (the f64 slot
    // holds the number), so this arm only ever WIDENS what compiles.
    if (
      type !== null &&
      (L.typeOf(decl.name).flags & ts.TypeFlags.Never) !== 0 &&
      init.type.kind !== "void"
    ) {
      type = init.type;
    }
    // A JS `let x = {}`: TS's empty-object-literal type admits ANY later
    // non-nullish assignment (`envs = {}`, later `envs =
    // Object.fromEntries(...)` — tsc accepts every such write, since
    // everything is assignable to `{}`), so the static EMPTY struct shape
    // cannot hold the binding's future. The binding is checked-dynamic
    // instead (irTypeOf's JS story): writes dynFrom, typed exits dynCheck.
    // Const keeps the static empty record — no reassignment exists.
    //
    // The EVOLVED spelling of the same declaration rides with it: where
    // tsc's JS expando inference has already named the properties later
    // assignments add (`var e = {}; e[0] = "A"` types `e` as
    // `{ 0: string }` — protobufjs's enum-table factory), the record it
    // answers describes the binding's FUTURE, not the empty object the
    // declaration actually creates. See jsEvolvingObjectLiteralInit.
    if ((isLet || (decl.initializer !== undefined && jsEvolvingObjectLiteralInit(decl))) && type?.kind === "record" && isJsSourceFile(decl.getSourceFile())) {
      const shape = L.shapes.get(type.shapeId);
      if (
        shape && !shape.indexValue && !shape.tuple &&
        (shape.fields.length === 0 || jsEvolvingObjectLiteralInit(decl))
      ) {
        type = DYN;
      }
    }
    // A JS `const leaked = [];` (the evolving-array idiom — test/common's
    // leak ledger): tsc types the binding by its LATER pushes, but this
    // frontend answers the declaration name with the uninhabited never[],
    // whose f64-element representation cannot hold the binding's future —
    // pushes of anything non-numeric would fence and typed exits would
    // mismatch the checker's evolved reads downstream. The binding is
    // checked-dynamic instead (the `let x = {}` stance, and lower-modules'
    // file-scope evolving-array rule): pushes ride the dyn array, typed
    // exits dynCheck.
    if ((type === null || type.kind === "array" || type.kind === "dyn") && isJsSourceFile(decl.getSourceFile())) {
      let initExpr: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(initExpr)) initExpr = initExpr.expression;
      if (ts.isArrayLiteralExpression(initExpr) && initExpr.elements.length === 0) {
        const t = L.typeOf(decl.name);
        if (L.checker.isArrayType(t)) {
          const elem = L.checker.getTypeArguments(t as ts.TypeReference)[0];
          if (elem !== undefined && (elem.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0) type = evolvingArrayTypedSlot(L, decl) ?? (type?.kind === "dyn" ? type : DYN);
        }
      }
    }
    if (aliasesEvolvingDynArray(L, decl)) type = DYN;
    if (type?.kind === "dyn") noteEvolvingDynArray(L, decl);
    // A JS binding holding an OOB-SAFE indexed read (`elem | undefined` —
    // the --npm-static last-element probe) where the checker spells the
    // bare element: the binding adopts the union — the idiom's next line
    // is the truthiness guard, which narrows it right back.
    if (
      type !== null && init.type.kind === "union" && isJsSourceFile(decl.getSourceFile()) &&
      L.armTag(init.type.unionId, UNDEFINED_T) >= 0 &&
      typeEquals(L.stripUndefinedArm(init.type), type)
    ) {
      type = init.type;
    }
    // A JS function LITERAL whose rest parameter binds the ENGINE's own
    // arguments array (paramShape's islandRest, --dynamic only): the value
    // takes ONE island argument while tsc spells the rest `any[]`, which
    // maps to an `(any[]) => any` slot. No conversion between the two
    // exists — the slot would demand a static array the engine value never
    // receives — and the VALUE is the truth, exactly like the
    // checked-dynamic rules above. Without this the `(...args) =>
    // f(...args)` forwarding idiom was refused at its own declaration.
    if (
      type?.kind === "func" && init.type.kind === "func" &&
      islandRestFunctionLiteral(L, decl.initializer)
    ) {
      type = init.type;
    }
    // A JS binding whose checker type spells a FUNCTION but whose VALUE is
    // already checked-dynamic (`const cb = mustCall(fn)` — the helper's
    // return rides its own box): keep the box. Extracting into the spelled
    // static signature would wrap an arity-narrowing adapter that DROPS
    // arguments JS would deliver; calls through the dyn binding take the
    // boxed thunk's JS arity instead.
    if (type?.kind === "func" && init.type.kind === "dyn" && isJsSourceFile(decl.getSourceFile())) {
      type = DYN;
    }
    // A checker-`any` CONST whose initializer lowered to a STATIC type
    // (`const name = rawName ? rawName.replace(...) : null` — the
    // dyn-receiver machinery and the any-ternary join answer static IR):
    // adopt the initializer's type. Checker-`any[]` decls take the same
    // rule (`const tlds = Array.isArray(u) ? u : [u]` — tsc's readonly
    // Array.isArray quirk types the ternary any[], while the arms lower
    // to the union's real array arm). Const only — an evolving-`any`
    // `let` may be reassigned a different shape later; genuine `any`
    // only — every other unmappable keeps its own diagnostic.
    // ... EXCEPT a checker-`any` const holding an OBJECT LITERAL that the
    // scope later writes members through (`const message: any = { name };
    // message.mechanisms = []`): adopting the literal's record would fix
    // the member set at the literal's, and the write of an undeclared
    // member (or any write through the `any` receiver, which the record
    // path does not route) has no home. The binding is the checked-dynamic
    // object the annotation says it is.
    if (
      type === null && !isLet &&
      !anyObjectLiteralIsWrittenThrough(L, decl) &&
      ((L.typeOf(decl.name).flags & ts.TypeFlags.Any) !== 0 ||
        // ... and a TUPLE initializer takes it too: `const t = value`
        // inside an Array.isArray guard over a readonly tuple arm, where
        // the checker's type is the `& any[]` residue that maps to
        // nothing while the initializer lowered to the proven tuple arm
        // (maybeNarrow's isArray bridge). isJsArrayType covers the array
        // spelling above it as well as the positional record shape.
        (L.checkerAnyArray(decl.name) && L.isJsArrayType(init.type)) ||
        // JS declarations carry no annotations: an unmappable inferred
        // type (a union with a fence-folded arm — the typeof-'bigint'
        // dual-mode ternary) adopts the initializer's static type, the
        // same rule genuine `any` consts take.
        isJsSourceFile(decl.getSourceFile())) &&
      init.type.kind !== "void" && init.type.kind !== "caught" && init.type.kind !== "jsval" &&
      !isUnitType(init.type)
    ) {
      type = init.type;
    }
    // `const t = cond ? https : http` — a module NAMESPACE chosen at
    // runtime: the initializer lowered to the CONDITION and this binding
    // is the SELECTOR its member calls branch on (lower-nsvalue.ts). The
    // checker spells the unmappable union of two module types; the slot
    // holds a bool, and every use that is not a member call fences.
    if (declSymbol && namespaceConditionalOf(L, declSymbol)) type = init.type;
    // `const f = x.m` of a replaceable method: the read is the actual value, so the binding holds it as the checked-dynamic kind.
    if (decl.initializer !== undefined && init.type.kind === "dyn" && isShadowableMethodRead(L, decl.initializer)) type = init.type;
    // `const o = { ...x ?? {} }` whose spread source is checked-dynamic: the literal lowered to a dyn object (a copy with the source's own keys), so the
    // binding is that object even where the checker describes a closed record: the program deletes and adds keys the record has no slot for.
    if (decl.initializer !== undefined && init.type.kind === "dyn" && isJsSourceFile(decl.getSourceFile()) && type?.kind === "record") {
      let li: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(li)) li = li.expression;
      if (ts.isObjectLiteralExpression(li) && li.properties.some((p) => ts.isSpreadAssignment(p))) type = init.type;
    }
    // A JS `let` whose checker type is one primitive kind while a later write
    // produces another (`let ms = 0; ms = str`): no static slot holds both, so
    // the binding is checked-dynamic. Writes that all agree keep the native
    // kind. See jsLetWidened.
    if ((isLet && jsLetWidened(L, decl)) || jsWidenedCallBinding(L, decl)) type = DYN;
    if (!type) {
      // The JS declaration fallback (irTypeOf's story): the binding holds
      // the checked-dynamic kind when even the initializer's type has no
      // static home.
      const js = dynFallbackType(L, decl.name, L.typeOf(decl.name));
      if (js) type = js;
    }
    if (!type) L.badType(decl.name, L.typeOf(decl.name));
    // `const x: void = undefined` / `let y: undefined = undefined`: the
    // unit-only union — the initializer's unit literal wraps into its arm
    // like any optional completion. Non-literal void initializers (a
    // void CALL's result) keep their fence at the coercion below.
    // A generic body spells its own slot types (`Awaited<T>`, a bare `T`),
    // and no such spelling carries the Void FLAG the test above reads, at
    // any instantiation. The bound-resolver companion answers for the one
    // bound at `void`: the same substitution, the same arms, reached by the
    // only route the flag test cannot take.
    if (
      type.kind === "void" &&
      (isUnitOnlyTsType(L.typeOf(decl.name)) ||
        isUnitOnlyBoundTsType(L.typeOf(decl.name), L.typeCtx))
    ) {
      type = unitOnlyUnion(L.unions);
    }
    if (type.kind === "void") L.badType(decl.name, L.typeOf(decl.name));
    // A PACKAGE promise stored in a local stays an island HANDLE — the
    // engine's promise has no static promise value to coerce into. Awaits
    // and .catch/.finally chains on the local bridge per use site (each
    // bridge is an independent observer of the same settlement).
    if (init.type.kind === "jsval" && type.kind === "promise") type = JSVAL;
    // An island value under an `any[]`-declared LOCAL spelling stays an
    // island HANDLE too (the runtime-world rule): the jsval-element-array
    // exit is a CALL-boundary conversion (the loadPlugins param ABI) —
    // converting a local would strand the engine's own prototypes
    // (join/map/... on a native handle-element array), where the handle
    // routes every use engine-side.
    if (init.type.kind === "jsval" && type.kind === "array" && type.elem.kind === "jsval") {
      type = JSVAL;
    }
    // A STATIC array of island HANDLES under an unannotated declared type
    // spelling evolved elements (`const kept = fns.filter(...)` over an
    // evolving-`any` receiver — the handle-element lowering keeps the
    // elements jsval, while tsc's evolving-array analysis types the
    // result by the pushed elements): the value's element type is the
    // truth, so the binding keeps the handle-element array (the
    // island-HANDLE local story, one level down) and later method calls
    // ride the handle-element lowering. Explicit annotations keep the
    // validated-boundary fence.
    if (
      !decl.type &&
      init.type.kind === "array" && init.type.elem.kind === "jsval" &&
      type.kind === "array" && type.elem.kind !== "jsval"
    ) {
      type = init.type;
    }
    // `const runner = options.runner || defaultRunner`: the checker types
    // the || as the union/merge of two structurally-compatible function
    // types — a signature whose RETURN is the arms' union, or the
    // spawnRes-returning one — while the VALUE the || produced is the
    // record-returning arm every consumer reads. Adopt the init's type
    // when the parameters agree and the declared return either contains
    // the init's return as a union arm or is the opaque spawnRes the
    // adapter converts (nothing coerces INTO either declared form).
    if (type.kind === "func" && init.type.kind === "func" && !typeEquals(type, init.type)) {
      const initFn = init.type;
      const paramsAgree =
        type.params.length === initFn.params.length &&
        type.params.every((p, i) => typeEquals(p, initFn.params[i]!));
      const retUnionArm =
        type.ret.kind === "union" && L.armTag(type.ret.unionId, initFn.ret) >= 0;
      if (paramsAgree && (retUnionArm || L.spawnResFnAdapterPlan(type, initFn) !== null)) {
        type = init.type;
      }
    }
    // The downstream twin: `const result = runner(cmd, args)` where the
    // checker still sees the merged signature — its return union pairs
    // the structural record with the OPAQUE spawnRes, a fiction no read
    // can narrow (spawnRes has no discriminant). The VALUE is statically
    // the record arm, so the local adopts it; flows into the union slot
    // re-wrap via the ordinary arm coercion.
    if (type.kind === "union" && init.type.kind === "record") {
      const arms = L.unions.get(type.unionId)?.arms ?? [];
      if (
        arms.length === 2 &&
        arms.some((a) => a.kind === "spawnRes") &&
        arms.some((a) => typeEquals(a, init.type))
      ) {
        type = init.type;
      }
    }
    // `const r: Repo = new MemRepo()` over an all-generic-method
    // interface: the binding keeps the initializer's CLASS representation
    // (the record shape maps empty and the width copy would drop the
    // class the generic-method calls monomorphize against) — see
    // genericIfaceBindingKeepsClass.
    if (type.kind === "record" && init.type.kind === "object" && genericIfaceBindingKeepsClass(L, decl, type)) {
      type = init.type;
    }
    // `const f = pair[1]` over a tuple whose slot Node may leave undefined
    // (the declaration-file `[rows, FieldPacket[]]` a DDL answers with
    // `[rows, undefined]`): the slot is an undefined-armed union, tsc's
    // binding type is the bare arm. The binding keeps the union; each
    // reference is a checked use, so a dereference throws Node's TypeError
    // and a pass-through carries the undefined.
    if (
      init.kind === "recordGet" && init.type.kind === "union" &&
      L.armTag(init.type.unionId, UNDEFINED_T) >= 0 &&
      type.kind !== "union" && typeEquals(L.stripUndefinedArm(init.type), type)
    ) {
      type = init.type;
      if (declSymbol) L.bangSymbols.add(declSymbol);
    }
    // A TDZ box minted DURING this very initializer (a callback inside it
    // captured this const — predeclareForwardCapture's current-statement
    // case): the binding and its scope-entry varDecl already exist, so
    // this declaration is the initializing `assign` into the shared box,
    // not a fresh local.
    const preSelf = declSymbol ? L.tdzPredeclared.get(declSymbol) : undefined;
    if (preSelf) {
      L.tdzPredeclared.delete(declSymbol!);
      init = L.coerceInto(decl.initializer, init, preSelf.type);
      return { kind: "assign", localId: preSelf.id, value: init, loc: locOf(decl) };
    }
    // `const id = node.attrs.id` — a local whose WHOLE value is an
    // index-signature keyed read: it holds the read at dyn width, so an
    // absent key answers undefined the way JS does instead of trapping.
    {
      const atWidth =
        keyedReadLocalAtDynWidth(L, init, type) ??
        keyedDynReadLocalAtDynWidth(L, decl, init, type) ??
        keyedReadLocalShortCircuitAtDynWidth(L, init, type) ??
        keyedReadLocalShortCircuitAlreadyWidened(L, init, type);
      if (atWidth) { init = atWidth; type = DYN; }
      else {
        // The COMPOSITE width the dyn rungs refuse, held in an
        // undefined-armed union instead (keyedReadLocalAtUndefinedArm).
        const armed = keyedReadLocalAtUndefinedArm(L, init, type);
        if (armed) { init = armed; type = armed.type; }
      }
    }
    // A CONST whose slot is `classval:C` and whose initializer is a direct
    // class reference to C is CLASS-PINNED: the binding cannot be
    // reassigned and the value it was given IS C's class object, never a
    // descendant's. Recorded so the construct-thunk sites can treat a read
    // of it exactly like the classRef they already accept
    // (pinnedClassValueOf). The three facts are all read HERE, where they
    // are still available — `const`, a lowered `classRef`, and the slot
    // this declaration actually took after the whole type chain above
    // (a widening annotation like `const b: typeof Base = Derived` lands
    // on classval:Base and the className test declines it).
    const classPin =
      !isLet &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
      init.kind === "classRef" &&
      type.kind === "classval" &&
      init.type.kind === "classval" &&
      init.type.className === type.className
        ? type.className
        : null;
    // Slot coercion: `const r: A | B = bValue;` wraps implicitly; width
    // subtyping (`const p: {a: number} = wider;`) is rejected, not coerced.
    // The initializer handed back Node's possibly-undefined value as written
    // (lyingRead / lowerOobTolerantIndexRead, because the program tests the
    // binding against undefined): the binding keeps the wider slot, and its
    // reads classify like a `!` binding's.
    {
      // `let x: T = null!` / `= undefined!`: a placeholder for a later
      // assignment; the slot holds the null/undefined meanwhile.
      const phW = L.bangWidens(decl, type, locOf(decl));
      if (phW !== null) type = phW;
    }
    if (ts.isIdentifier(decl.name) && L.lyingResults.has(init) && L.lyingTargetOf(init.type) !== null) {
      const bsym = L.checker.getSymbolAtLocation(decl.name);
      if (bsym) {
        type = init.type;
        L.bangSymbols.add(bsym);
      }
    }
    init = L.coerceInto(decl.initializer, init, type);
    const local = L.declareLocal(decl.name, decl.name.text, type, isLet);
    L.noteKeyRiskBinding(local.id, init);
    if (classPin !== null) {
      L.ctx.classPins.set(local.id, classPin);
      if (process.env["SCRIPTC_CLASSPIN_WHY"] !== undefined) {
        console.error(`[classpin] local ${locOf(decl.name).file}:${locOf(decl.name).start} ${local.id} -> ${classPin}`);
      }
    }
    return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
  }

/** A case test that is syntactically a number: the literal and its negated
 * spelling. Deliberately syntactic — this decides whether a switch pins
 * its discriminant to a number BEFORE the tests lower, so it must not
 * depend on lowering them. */
function isNumericCaseTest(e: ts.Expression): boolean {
  if (ts.isNumericLiteral(e)) return true;
  return (
    ts.isPrefixUnaryExpression(e) &&
    (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(e.operand)
  );
}

/** The FIRST syntactic fence of lowerUnionSwitch, as a question anyone can
 * ask: an unlabeled break at a clause's END exits the switch (the chain's
 * own exit), but a break anywhere else — a conditional early break, or any
 * LABELED break — would rebind to an enclosing loop once the switch is a
 * chain of ifs. Walks each clause's statements without descending into
 * nested breakable constructs or functions (their breaks are their own).
 *
 * Shared with the switch-discriminant rung below so the two can never
 * drift: what lowerUnionSwitch REFUSES, the rung must DECLINE. */
function unionSwitchStrayBreak(clauses: readonly ts.CaseOrDefaultClause[]): ts.Node | null {
  for (const clause of clauses) {
    const exit = clauseExitBreak(clause.statements);
    const walk = (node: ts.Node): ts.Node | null => {
      if (node === exit) return null;
      if (ts.isBreakStatement(node)) return node;
      if (
        ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) ||
        ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isSwitchStatement(node) ||
        ts.isFunctionLike(node)
      ) {
        return null;
      }
      return ts.forEachChild(node, walk) ?? null;
    };
    for (const st of clause.statements) {
      const stray = walk(st);
      if (stray) return stray;
    }
  }
  return null;
}

/** THE CLAUSE'S OWN EXIT BREAK — the one `break` the desugar drops because
 * the chain's if/else IS that exit.
 *
 * `case 'skmsg': break` puts it at the clause's top level, and that is the
 * only spelling the desugar recognised. `case 'skmsg': { …; break }` puts
 * it at the end of a BLOCK, and that is the spelling zapo's own
 * `switch (child.attrs.type)` uses on every one of its four cases — braces
 * are how a case body gets a lexical scope for its `const`s, which is why
 * the braced form is the common one. The block is a scope, not a
 * breakable construct: a `break` at its end still exits the switch and
 * nothing else, so it is the same exit wearing braces. Recursive because
 * nesting is legal (`{ { break } }`) and means the same thing.
 *
 * A break anywhere ELSE inside the clause is still the fence
 * unionSwitchStrayBreak raises: desugared, it would rebind to an
 * enclosing loop.
 *
 * `SCRIPTC_CASEBRACE_OFF=1` restores the pre-brace predicate (a top-level
 * trailing break only), so one binary emits both sides of the A/B. */
function clauseExitBreak(stmts: readonly ts.Statement[]): ts.BreakStatement | null {
  const last = stmts[stmts.length - 1];
  if (!last) return null;
  if (ts.isBreakStatement(last)) return last.label ? null : last;
  if (ts.isBlock(last) && process.env["SCRIPTC_CASEBRACE_OFF"] !== "1") return clauseExitBreak(last.statements);
  return null;
}

/** Does this clause body EXIT, counting a trailing braced body as its own
 * last statement? Same question `clauseExitBreak` asks, widened to the
 * other three exits a case body can end in. */
function clauseExits(stmts: readonly ts.Statement[]): boolean {
  const last = stmts[stmts.length - 1];
  if (!last) return false;
  if (ts.isBlock(last)) return process.env["SCRIPTC_CASEBRACE_OFF"] === "1" ? false : clauseExits(last.statements);
  return (
    (ts.isBreakStatement(last) && !last.label) ||
    ts.isReturnStatement(last) ||
    ts.isThrowStatement(last) ||
    ts.isContinueStatement(last)
  );
}

/** The SECOND syntactic fence of lowerUnionSwitch, same deal: a non-final
 * body that doesn't exit falls into the NEXT body in JS, and no if/else
 * shape reproduces that. An EMPTY non-final default falls through too;
 * empty non-final cases just group with the next clause. */
function unionSwitchClauseFallsThrough(clauses: readonly ts.CaseOrDefaultClause[], i: number): boolean {
  const clause = clauses[i]!;
  const isDefault = ts.isDefaultClause(clause);
  if (i >= clauses.length - 1) return false;
  if (clause.statements.length === 0 && !isDefault) return false;
  return !clauseExits(clause.statements);
}

/** Lowers a case body with its EXIT BREAK removed — the break the chain's
 * own if/else replaces (clauseExitBreak). A break at the clause's top
 * level just drops. A break at the end of a trailing BLOCK drops from
 * INSIDE that block, which therefore has to be lowered here rather than
 * by lowerStmt: the block keeps its own lexical scope (exactly what
 * lowerScopedBlock does for an if/while body), so a `const` declared in a
 * braced case body still cannot be seen by the next case — the shared
 * clause-level scope the switch has is at the STATEMENT level, and braces
 * are a scope in the desugar for the same reason they are one in JS. */
function lowerClauseBodyWithoutExitBreak(L: Lowerer, stmts: readonly ts.Statement[]): IrStmt[] {
  const last = stmts[stmts.length - 1];
  if (last && ts.isBreakStatement(last) && !last.label) {
    return L.lowerStmts(stmts.slice(0, -1));
  }
  if (last && ts.isBlock(last) && process.env["SCRIPTC_CASEBRACE_OFF"] !== "1" && clauseExitBreak([last]) !== null) {
    const head = L.lowerStmts(stmts.slice(0, -1));
    L.scopes.push(new Map());
    try {
      head.push({ kind: "block", body: lowerClauseBodyWithoutExitBreak(L, last.statements), loc: locOf(last) });
    } finally {
      L.scopes.pop();
    }
    return head;
  }
  return L.lowerStmts(stmts.slice());
}

/** THE SWITCH-DISCRIMINANT DESTINATION for recordKeyReadAtUndefinedArm.
 *
 * `switch (child.attrs.type)` — zapo `message/primitives/incoming.ts:541`,
 * where `child` is an `<enc>` element of an INBOUND `<message>` stanza and
 * `child.attrs` is `Record<string, string>`. The checker types an
 * index-signature read by the signature's VALUE type, so the discriminant
 * is spelled `string`; a stanza that omits `type=` therefore reaches a
 * keyed read whose MISS path is `scr_trap_fmt` — a process ABORT with no
 * `[SCxxxx]` tag, past every one of zapo's catch clauses. Node evaluates
 * `switch (undefined)`, matches no case, and takes `default` — which zapo
 * WROTE, `default: continue`, for exactly this input.
 *
 * WHY A SWITCH DISCRIMINANT IS A KEEP-CASE, which is this rung's whole
 * admission rule. The destinations `recordKeyReadAtUndefinedArm` refuses
 * are a DECLARATION, an ASSIGNMENT and a PROPERTY WRITE: tsc narrows the
 * undefined arm away at each, so their later readers were compiled as
 * "definitely the string arm" and a STORED undefined is unsound. A switch
 * discriminant stores nothing and is read by nothing but the switch's own
 * case tests: the value is consumed, here, by equality against the case
 * literals and then discarded. Every one of those tests already
 * discriminates — that is what a case test IS — and the arm that matches
 * none of them is the arm `default` was written for.
 *
 * WHY ONLY STRING-LITERAL CASE TESTS. The widened value falls to
 * `default` because `undefined` equals no case; a literal can never be
 * `undefined`, so the fall is a fact about the program and not a bet
 * about a runtime value. It is also the shape the defect wears — a tag
 * dispatch over wire attributes.
 *
 * WHY THE PREFLIGHT. `lowerUnionSwitch` is the only lowering a
 * union-typed discriminant has, and it REFUSES several clause shapes
 * (early or labeled break, fall-through between bodies) that the
 * primitive switch lowers happily. Widening without asking first would
 * convert a working program into an SC1090 refusal — trading a runtime
 * kill for a compile-time one, which RAISES the refusal census instead of
 * lowering it. So every syntactic fence the desugar raises is asked HERE,
 * through the very predicates the desugar uses, and a shape it would
 * refuse keeps today's lowering unchanged.
 *
 * The read binds to a HIDDEN LOCAL because the desugar's chain re-reads
 * the discriminant at every test and a `recordKeyGet` is not
 * `pureReemittable`. That is not a workaround for the fence: JS evaluates
 * a switch discriminant EXACTLY ONCE, so the binding IS the semantics,
 * and it is the same shape `lowerTypeofArm` builds one file over for the
 * same reason. The general fence stays exactly where it is.
 *
 * `SCRIPTC_SWITCHARM_OFF=1` ablates the rung, so one binary emits both
 * sides; `SCRIPTC_SWITCHARM_WHY` names every site it takes. */
function switchDiscAtUndefinedArm(L: Lowerer, stmt: ts.SwitchStatement, disc: IrExpr): IrExpr | null {
  if (process.env["SCRIPTC_SWITCHARM_OFF"] === "1") return null;
  const why = (verdict: string): null => {
    if (process.env["SCRIPTC_SWITCHARM_WHY"] !== undefined) {
      const l = locOf(stmt.expression);
      console.error(`[switcharm] ${l.file}:${l.start} ${verdict}`);
    }
    return null;
  };
  // Only the ABORTABLE read. A plain field, a varRef, a call: not this
  // rung's business, and silent about it (the WHY dial would otherwise
  // name every switch in the program).
  if (disc.kind !== "recordKeyGet") return null;
  const clauses = stmt.caseBlock.clauses;
  for (const c of clauses) {
    if (ts.isCaseClause(c) && !ts.isStringLiteralLike(c.expression)) return why("declined: a case test is not a string literal");
  }
  if (unionSwitchStrayBreak(clauses) !== null) return why("declined: early or labeled break");
  for (let i = 0; i < clauses.length; i++) {
    if (unionSwitchClauseFallsThrough(clauses, i)) return why("declined: fall-through between case bodies");
  }
  const armedT = L.withUndefinedArmOf(disc.type);
  if (armedT === null || armedT.kind !== "union") return why("declined: no undefined-armed width");
  const armed = L.recordKeyReadAtUndefinedArm(disc, armedT);
  if (armed === null || armed.type.kind !== "union") return why("declined: recordKeyReadAtUndefinedArm");
  if (!L.eqComparableUnion(armed.type.unionId)) return why("declined: union is not eq-comparable");
  if (process.env["SCRIPTC_SWITCHARM_WHY"] !== undefined) {
    const l = locOf(stmt.expression);
    console.error(`[switcharm] ${l.file}:${l.start} widened to ${L.fmt(armed.type)}`);
  }
  return armed;
}


/** THE ASSIGNMENT DESTINATION for recordKeyReadAtUndefinedArm, and the one
 * destination that has to EARN it.
 *
 * `firstEncType = child.attrs.type` — zapo
 * `message/primitives/incoming.ts:538`, one line above the switch of
 * `switchDiscAtUndefinedArm`, inside the same loop over the `<enc>`
 * children of an inbound `<message>`. `firstEncType` is declared
 * `let firstEncType: string | undefined` in so many words, and the read
 * that feeds it is the same index-signature read: the key is absent on a
 * stanza that omits `type=`, the miss path is `scr_trap_fmt`, and the
 * process dies where Node stores `undefined` and the function's own
 * `firstEncType === 'skmsg'` answers it three statements later.
 *
 * WHY THE RUNG REFUSES ASSIGNMENTS BY DEFAULT, in its own words: "tsc
 * narrows `string | undefined` away at a DECLARATION, an ASSIGNMENT and a
 * PROPERTY WRITE — the destinations the rung refuses, because their
 * readers were compiled as 'definitely the string arm' and a stored
 * undefined is the r03 segfault." That is exactly right and it is not a
 * property of assignment as such: it is a property of the READS that
 * follow one. `x = rec[k]` narrows `x` to `string` on the statements
 * that follow in the same flow, and a read there lowers to an UNCHECKED
 * `unionNarrow` — trust-the-checker — which a stored undefined turns
 * into a silent wrong value, the worst outcome this compiler has.
 *
 * THE UNCHECKED NARROW IS THE PART THAT IS NO LONGER TRUE, and the
 * occurrence gate that rested on it is gone. `733f4db9` made every
 * checker-driven union narrowing go through `checkedArmBridge` ->
 * `narrowedArmHelper`, which emits `if (unionIsTag) throw new TypeError`
 * BEFORE the payload peek — so a stored `undefined` behind a narrowed read
 * is not a silent wrong value and has not been one for months. The gate
 * was written against the older stance and was never revisited; measured
 * on 38 spellings generated from the Node oracle (`G:\\asx\\sweep-*`), it
 * declined 37 programs that ABORT the process — 0xC0000409, past every
 * catch clause — and admitted none of them.
 *
 * WHAT THE READERS GET INSTEAD is the DECLARATION rung's contract, word
 * for word: a use that only asks WHETHER there is a value answers (the
 * `=== undefined` / `typeof` / `!v` / `??` / `=== 'lit'` / `switch`
 * look-throughs, each in its own rung), a MEMBER read throws Node's own
 * `Cannot read properties of undefined (reading 'k')`, a string
 * conversion prints `undefined`, and a use that needs the value to keep
 * travelling into a slot that cannot say undefined takes the checked
 * extraction and throws the catchable TypeError. `const t = attrs.type`
 * has behaved exactly that way since before this rung existed; the gate
 * made the same program in the `let`-plus-assignment spelling die
 * instead.
 *
 * Of those 38 spellings: 28 are byte-exact against Node with the rung on
 * and 0 are with it off; 9 trade an uncatchable ABORT for a CATCHABLE
 * TypeError at the point Node would have carried the undefined onward
 * (`sink(t)`, `return t`, `a.push(t)`, `{ v: t }`, `Number(t)`,
 * `m[t]`, `t < 'n'`, `JSON.stringify(t)`, `let u: string|undefined = t`);
 * 1 (`t['length']`) is an SC1090 refusal on BOTH sides, pre-existing. Not
 * one row moves from a right answer to a wrong one, and every row's
 * key-PRESENT answer is identical on both sides.
 *
 * `SCRIPTC_ASSIGNARM_OFF=1` ablates it; `SCRIPTC_ASSIGNARM_WHY` names
 * every site it fires or declines on. */
function keyedReadAtAssignSlot(
  L: Lowerer,
  name: ts.Identifier,
  raw: IrExpr,
  expected: IrType,
): IrExpr | null {
  if (process.env["SCRIPTC_ASSIGNARM_OFF"] === "1") return null;
  const why = (verdict: string, armed: IrExpr | null): IrExpr | null => {
    if (process.env["SCRIPTC_ASSIGNARM_WHY"] !== undefined) {
      const l = locOf(name);
      console.error(`[assignarm] ${l.file}:${l.start} ${name.text} ${verdict}`);
    }
    return armed;
  };
  if (raw.kind !== "recordKeyGet") return null;
  if (expected.kind !== "union") return null;
  const armed = L.recordKeyReadAtUndefinedArm(raw, expected);
  return why(armed ? `widened to ${L.fmt(expected)}` : "declines: recordKeyReadAtUndefinedArm", armed);
}

/** THE SWITCH DISCRIMINANT one binding later - `switchDiscAtUndefinedArm`
 * for a LOCAL that a widened keyed read stored into.
 *
 *     let t: string | undefined
 *     t = child.attrs.type
 *     switch (t) { case 'skmsg': ... default: ... }
 *
 * is the same dispatch as `switch (child.attrs.type)` with a name given to
 * the value, and tsc narrows the assignment to `string`, so the
 * discriminant reaches lowerSwitch as the CHECKED bridge over the widened
 * union - a `string`-typed call. The primitive switch then compares a
 * value the bridge throws on before any case test runs, where Node
 * evaluates `switch (undefined)`, matches no case and takes `default`.
 *
 * Every word of switchDiscAtUndefinedArm's admission rule applies
 * unchanged: a discriminant stores nothing and is read by nothing but the
 * switch's own case tests, each of which already discriminates, and the
 * arm matching none of them is the arm `default` was written for. The
 * string-literal restriction is the same fact about the program.
 *
 * The PREFLIGHT is the same one, through the same predicates, for the same
 * reason: `lowerUnionSwitch` refuses clause shapes the primitive switch
 * lowers happily, and widening without asking would turn a working program
 * into an SC1090 refusal - a compile-time kill traded for a runtime one,
 * which raises the census instead of lowering it.
 *
 * No hidden local: the bridged value is a plain `varRef`, which IS
 * pureReemittable, so the desugar's chain re-reads it exactly as JS reads
 * a variable at each test. (The read happens once in JS too; a variable
 * read has no effects, so the two are the same program.)
 *
 * Scoped to localTakesWidenedKeyedRead: see lower-exprs.ts.
 *
 * `SCRIPTC_SWLOCAL_OFF=1` ablates it; `SCRIPTC_SWLOCAL_WHY` names every
 * site it takes or declines. */
function switchDiscAtBridgedLocal(L: Lowerer, stmt: ts.SwitchStatement, disc: IrExpr): IrExpr | null {
  if (process.env["SCRIPTC_SWLOCAL_OFF"] === "1") return null;
  const armed = narrowBridgeUnion(disc);
  if (armed === null || armed.type.kind !== "union") return null;
  if (unitArmsOf(L, armed.type.unionId).length === 0) return null;
  if (!localTakesWidenedKeyedRead(L, stmt.expression)) return null;
  const why = (verdict: string): null => {
    if (process.env["SCRIPTC_SWLOCAL_WHY"] !== undefined) {
      const l = locOf(stmt.expression);
      console.error(`[swlocal] ${l.file}:${l.start} ${verdict}`);
    }
    return null;
  };
  const clauses = stmt.caseBlock.clauses;
  for (const c of clauses) {
    if (ts.isCaseClause(c) && !ts.isStringLiteralLike(c.expression)) return why("declined: a case test is not a string literal");
  }
  if (unionSwitchStrayBreak(clauses) !== null) return why("declined: early or labeled break");
  for (let i = 0; i < clauses.length; i++) {
    if (unionSwitchClauseFallsThrough(clauses, i)) return why("declined: fall-through between case bodies");
  }
  if (!L.eqComparableUnion(armed.type.unionId)) return why("declined: union is not eq-comparable");
  if (!pureReemittable(armed)) return why("declined: discriminant is not pure-reemittable");
  if (process.env["SCRIPTC_SWLOCAL_WHY"] !== undefined) {
    const l = locOf(stmt.expression);
    console.error(`[swlocal] ${l.file}:${l.start} widened to ${L.fmt(armed.type)}`);
  }
  return armed;
}

/** JS-exact switch (stated here): one shared lexical scope for all case
   * bodies, lazy source-order test evaluation, fall-through. tsc has already
   * checked case-test comparability (TS2678) — the kind check below is the
   * backstop for cases tsc lets through (e.g. `unknown as` casts). */
  export function lowerSwitch(L: Lowerer, stmt: ts.SwitchStatement): IrStmt {
    // Labels consume HERE, before any nested statement can see them; the
    // union desugar drops them (its if/else chain has no switch-end label
    // point — labeled jumps naming this switch fence at the jump).
    const labels = L.takeLabels();
    let disc = L.lowerExpr(stmt.expression);
    // An untyped JS discriminant whose every case test is a NUMERIC
    // literal: the switch itself says the value must be a number, so the
    // checked cast belongs here. `switch (i + 1)` in untyped JS reaches
    // this since `+` answers a dyn (its result kind is a runtime
    // property); the cast is exactly the check its operands used to carry,
    // in the same place and just as loud. Cases of any other shape keep
    // the fence — a checked cast to the wrong kind would only move the
    // refusal, not answer it.
    if (
      disc.type.kind === "dyn" && isJsSourceFile(stmt.getSourceFile()) &&
      stmt.caseBlock.clauses.every((c) => !ts.isCaseClause(c) || isNumericCaseTest(c.expression))
    ) {
      disc = { kind: "dynCheck", value: disc, type: F64, loc: disc.loc };
    }
    // THE SWITCH-DISCRIMINANT DESTINATION for recordKeyReadAtUndefinedArm
    // (switchDiscAtUndefinedArm above): an index-signature keyed read used
    // as a tag discriminant answers a MISS with `undefined` and falls to
    // `default`, exactly as Node does, instead of aborting the process.
    // Declines — including every clause shape the union desugar refuses —
    // keep today's lowering, so nothing that compiles today stops.
    if (labels === undefined || labels.length === 0) {
      const armed = switchDiscAtUndefinedArm(L, stmt, disc);
      if (armed) {
        const tmp = L.declareHiddenLocal("%switchDisc", armed.type);
        const bind: IrStmt = { kind: "varDecl", localId: tmp.id, init: armed, loc: disc.loc };
        const chain = lowerUnionSwitch(L, stmt, {
          kind: "varRef",
          localId: tmp.id,
          type: armed.type,
          loc: disc.loc,
        });
        return { kind: "block", body: [bind, chain], loc: locOf(stmt) };
      }
      // ...and the same dispatch one binding later, through the checker's
      // arm bridge (switchDiscAtBridgedLocal above).
      const local = switchDiscAtBridgedLocal(L, stmt, disc);
      if (local) return lowerUnionSwitch(L, stmt, local);
    }
    const dk = disc.type.kind;
    if (dk === "dyn") {
      // Pin the discriminant to a hidden local when it is not a plain read:
      // the chain re-reads it at every test.
      if (pureReemittable(disc)) return lowerUnionSwitch(L, stmt, disc);
      const tmp = L.declareHiddenLocal("%switchDisc", DYN);
      const bind: IrStmt = { kind: "varDecl", localId: tmp.id, init: disc, loc: disc.loc };
      const chain = lowerUnionSwitch(L, stmt, { kind: "varRef", localId: tmp.id, type: DYN, loc: disc.loc });
      return { kind: "block", body: [bind, chain], loc: locOf(stmt) };
    }
    if (dk === "union") {
      // The same pin for a union: a discriminant that is not a plain read
      // (`switch (process.env.PGSSLMODE)`, `switch (f())`) evaluates ONCE into a
      // hidden local — JS evaluates the switch expression once — and the chain's
      // tests re-read the local.
      if (pureReemittable(disc)) return lowerUnionSwitch(L, stmt, disc);
      const tmp = L.declareHiddenLocal("%switchDisc", disc.type);
      const bind: IrStmt = { kind: "varDecl", localId: tmp.id, init: disc, loc: disc.loc };
      const chain = lowerUnionSwitch(L, stmt, { kind: "varRef", localId: tmp.id, type: disc.type, loc: disc.loc });
      return { kind: "block", body: [bind, chain], loc: locOf(stmt) };
    }
    if (dk !== "f64" && dk !== "string" && dk !== "bool") {
      L.unsupported("SC1090", stmt.expression, "switch on non-primitive values");
    }
    // The whole case-body sequence is ONE lexical scope in JS: a bare `let`
    // in one case is visible in later cases.
    L.scopes.push(new Map());
    try {
      const cases: { test: IrExpr | null; body: IrStmt[] }[] = [];
      for (const clause of stmt.caseBlock.clauses) {
        let test: IrExpr | null = null;
        if (ts.isCaseClause(clause)) {
          test = L.lowerExpr(clause.expression);
          if (test.type.kind !== dk) {
            L.unsupported(
              "SC1090",
              clause.expression,
              "switch case tests of a different type than the discriminant",
            );
          }
        }
        cases.push({ test, body: L.inCtl("switch", () => L.lowerStmts(clause.statements), labels) });
      }
      return { kind: "switch", disc, cases, ...(labels && { labels }), loc: locOf(stmt) };
    } finally {
      L.scopes.pop();
    }
  }

/** Switch on a UNION-typed discriminant (`switch (m.type)` over
   * `string | undefined`): desugared to an if/else-if chain of per-union
   * strict-equality tests (unionEq — the case value wraps into the union,
   * exactly `disc === test`), because the backend switch compares plain
   * primitives only. The desugar is JS-exact for the shape it accepts and
   * fences everything it cannot reproduce:
   * - the discriminant rides every test, so it must be a plain
   *   side-effect-free read (bind it to a const first otherwise);
   * - tests evaluate lazily in source order (the chain's short-circuit IS
   *   the switch's test order — grouped empty cases `case a: case b:` OR
   *   their tests, still in order);
   * - each non-final clause must EXIT (a trailing unconditional break —
   *   dropped, it's the chain's own exit — or a return/throw/continue):
   *   real fall-through between bodies has no if/else shape;
   * - any OTHER unlabeled break binding to this switch (a conditional
   *   early break) is fenced — desugared, it would bind to an enclosing
   *   loop instead;
   * - `default` may sit anywhere in source (JS tests every case first;
   *   the chain's final else reproduces that as long as its body exits or
   *   is last).
   * Case bodies share ONE lexical scope, exactly like the real switch. */
/** THE NON-ALLOCATING CASE TEST — `estado-encswitch.md` §8.4, built.
 *
 * §8.4 records that `unionEq` against a literal ALLOCATES: the plain side
 * wraps into the union, so every `disc === "lit"` emits
 * `scr_union_new_ref(...)` plus a `scr_union_release(...)` around the
 * `sc_ue_N` call. It also records that this is not the widened switch's
 * fault — a hand-written `u === "skmsg"` on a `string | undefined` local
 * emits the same three lines today — but that the widened switch now puts
 * FOUR of them on zapo's inbound `<enc>` path, where the un-widened
 * program had four `scr_str_eq` against static literals. It named the
 * cheaper lowering and left it unbuilt:
 *
 *     unionIsTag(disc, arm) && strEq(unionNarrow(disc, arm), lit)
 *
 * The tag test PROVES the arm, which is exactly the condition a bare
 * `unionNarrow` is documented to require ("inside a switch on `->tag` the
 * compiler wrote, after a `unionIsTag` it wrote"), so the payload comes
 * out without a box and the compare is the same `scr_str_eq` against the
 * same static literal the primitive switch emitted. `&&` short-circuits,
 * so a value carrying another tag never reaches the narrow.
 *
 * The discriminant is re-emitted twice more, which `lowerUnionSwitch` has
 * already asserted is safe (`pureReemittable(disc)` is a refusal above —
 * the chain re-reads it at EVERY test as it is).
 *
 * Scalar literal tests only. A unit literal already takes
 * `lowerUnitComparison` one line down; anything else is a value whose
 * identity `unionEq` compares, and identity is what §8.4's own
 * `m.get("k") === p` paragraph says must not be approximated.
 *
 * `SCRIPTC_CASEEQ_OFF=1` restores the allocating form, so one binary
 * emits both sides. */
function unionCaseLiteralTest(L: Lowerer, disc: IrExpr, test: IrExpr, loc: SrcLoc): IrExpr | null {
  if (process.env["SCRIPTC_CASEEQ_OFF"] === "1") return null;
  if (disc.type.kind !== "union") return null;
  if (test.kind !== "strLit" && test.kind !== "numLit" && test.kind !== "boolLit") return null;
  const t = test.type;
  if (t.kind !== "string" && t.kind !== "f64" && t.kind !== "bool") return null;
  const tag = L.armTag(disc.type.unionId, t);
  if (tag < 0) return null;
  if (!pureReemittable(disc)) return null;
  const payload: IrExpr = { kind: "unionNarrow", unionId: disc.type.unionId, tag, value: disc, type: t, loc };
  const eq: IrExpr = t.kind === "string"
    ? { kind: "strEq", negated: false, left: payload, right: test, type: BOOL, loc }
    : { kind: "bin", op: "===", left: payload, right: test, type: BOOL, loc };
  return {
    kind: "logical",
    op: "&&",
    left: { kind: "unionIsTag", unionId: disc.type.unionId, tag, negated: false, value: disc, type: BOOL, loc },
    right: eq,
    type: BOOL,
    loc,
  };
}

  export function lowerUnionSwitch(L: Lowerer, stmt: ts.SwitchStatement, disc: IrExpr): IrStmt {
    const loc = locOf(stmt);
    if (disc.type.kind !== "union" && disc.type.kind !== "dyn") throw new Error("lowerer bug: non-union disc");
    // A CHECKED-DYNAMIC discriminant (`switch (packet.type)` over an
    // `unknown` / implicit-any value) takes the same chain, its tests the
    // runtime's strict equality against a scalar literal (dynScalarEq):
    // a value of any other kind simply matches no case and reaches default,
    // as in JS.
    const isDyn = disc.type.kind === "dyn";
    const unionType = disc.type as IrType & { kind: "union" };
    if (!pureReemittable(disc) || (!isDyn && !L.eqComparableUnion(unionType.unionId))) {
      L.unsupported(
        "SC1090",
        stmt.expression,
        "switch on union-typed values that aren't plain reads (the tests re-read the discriminant — bind it to a const first, or switch on a discriminant field)",
      );
    }
    const clauses = stmt.caseBlock.clauses;
    // An unlabeled break at a clause's END exits the switch — the chain's
    // own exit; anywhere else (conditional early breaks) the desugar would
    // rebind it to an enclosing loop. Walk each clause's statements without
    // descending into nested breakable constructs or functions (their
    // breaks are their own).
    // An EARLY break (an `if (...) { break; }` inside a case body) exits the switch from the middle of a clause: the chain is wrapped in a
    // labeled block, and those breaks (the unlabeled ones whose innermost breakable is this switch) jump to its end.
    const exitLabel = unionSwitchStrayBreak(clauses) !== null ? `usw_${stmt.pos}` : null;
    // The whole case-body sequence is ONE lexical scope, like the real
    // switch lowering.
    L.scopes.push(new Map());
    try {
      // Group clauses: consecutive test-only cases (empty statements) share
      // the next body, exactly JS's grouped-case idiom.
      const groups: { tests: IrExpr[]; body: IrStmt[]; isDefault: boolean }[] = [];
      let pendingTests: IrExpr[] = [];
      let pendingImpure: ts.Node | null = null;
      for (let i = 0; i < clauses.length; i++) {
        const clause = clauses[i]!;
        if (ts.isCaseClause(clause)) {
          const test = L.lowerExpr(clause.expression);
          // The chain evaluates the tests JS would, in JS's order, each at most
          // once — EXCEPT those of a default-sharing group, which are dropped
          // (the shared body is the final else, so matching them changes
          // nothing when they are pure). Only a dropped test has to be
          // side-effect-free (literals or plain reads); the check runs where
          // the group is known to be one (below).
          if (
            test.kind !== "strLit" && test.kind !== "numLit" &&
            test.kind !== "boolLit" && test.kind !== "unitLit" &&
            !pureReemittable(test) && pendingImpure === null
          ) {
            pendingImpure = clause.expression;
          }
          // A unit-literal test takes the unit-comparison lowering: a tag
          // test when the arm exists, the constant FALSE when the union
          // lacks it (`case null:` on a `number | undefined` — legal TS,
          // never matches; coercing the literal into the union would hit
          // the stranded-arm trap and throw where JS just skips the case).
          if (isDyn) {
            const tl = locOf(clause.expression);
            if (test.kind === "unitLit") {
              pendingTests.push({ kind: "dynTest", test: test.unit, value: disc, type: BOOL, loc: tl });
            } else if (test.type.kind === "f64" || test.type.kind === "string" || test.type.kind === "bool" || test.type.kind === "dyn") {
              pendingTests.push({ kind: "dynScalarEq", left: disc, right: test, type: BOOL, loc: tl });
            } else {
              L.unsupported("SC1090", clause.expression, `case tests of '${L.fmt(test.type)}' in a switch on an 'unknown' value`);
            }
          }
          const unitTest =
            isDyn ? null :
            test.kind === "unitLit"
              ? L.lowerUnitComparison(disc, test, false, locOf(clause.expression))
              : null;
          if (!isDyn) pendingTests.push(
            unitTest ??
            // §8.4's non-allocating form; the allocating one below is
            // what `SCRIPTC_CASEEQ_OFF=1` restores.
            unionCaseLiteralTest(L, disc, test, locOf(clause.expression)) ?? {
              kind: "unionEq",
              unionId: unionType.unionId,
              negated: false,
              sameValue: false,
              left: disc,
              right: L.coerceInto(clause.expression, test, unionType),
              type: BOOL,
              loc: locOf(clause.expression),
            },
          );
        }
        const isDefault = ts.isDefaultClause(clause);
        if (clause.statements.length === 0 && !isDefault && i < clauses.length - 1) {
          continue; // grouped with the next clause
        }
        if (unionSwitchClauseFallsThrough(clauses, i)) {
          // A non-final body that doesn't exit falls into the NEXT body in
          // JS — no if/else shape reproduces that (an EMPTY non-final
          // default falls through too; empty non-final cases just group).
          L.unsupported(
            "SC1090",
            clause,
            "fall-through between case bodies in a union-typed switch (end each case with break/return/throw/continue)",
          );
        }
        if (isDefault && pendingImpure !== null) {
          L.unsupported(
            "SC1090",
            pendingImpure,
            "effectful case tests that share a body with 'default' in a union-typed switch (the shared body is the chain's final else, so the test would never run — bind the test value to a const first)",
          );
        }
        const body = L.inCtl("switch", () => lowerClauseBodyWithoutExitBreak(L, clause.statements), exitLabel !== null ? [exitLabel] : undefined);
        groups.push({ tests: pendingTests, body, isDefault });
        pendingTests = [];
        pendingImpure = null;
      }
      // A default clause anywhere lands in the chain's final else; JS
      // reaches it only after every case test fails, which the chain
      // reproduces because default bodies that don't exit were fenced
      // above (unless last in source, where falling out is falling out).
      const defaultBody = groups.find((g) => g.isDefault)?.body ?? null;
      const caseGroups = groups.filter((g) => !g.isDefault);
      let chain: IrStmt[] = defaultBody ?? [];
      for (let i = caseGroups.length - 1; i >= 0; i--) {
        const g = caseGroups[i]!;
        let cond = g.tests[0];
        if (!cond) continue; // a default-adjacent group with no tests (defensive)
        for (const t of g.tests.slice(1)) {
          cond = { kind: "logical", op: "||", left: cond, right: t, type: BOOL, loc };
        }
        chain = [{ kind: "if", cond, then: g.body, else_: chain.length > 0 ? chain : null, loc }];
      }
      return exitLabel !== null ? { kind: "block", body: chain, labels: [exitLabel], loc } : { kind: "block", body: chain, loc };
    } finally {
      L.scopes.pop();
    }
  }

/** try/catch/finally. Supported subset:
   * - `catch { }` (bindingless) discards the thrown value on entry.
   * - `catch (e)` binds it as a CAUGHT local — a snapshot of the exception
   *   cell, deliberately narrower than dyn: the supported uses are the
   *   narrowing tests (`e instanceof C` over hierarchy classes, `typeof e
   *   === "string"/"number"/"boolean"`), reads under a proven narrow
   *   (caughtRead bridges them with caughtNarrow, trust-the-checker like
   *   unionNarrow), and rethrow (`throw e`). Raw uses, captures, and
   *   assignment are fenced (SC1063 and friends); destructuring patterns
   *   are SC1062. The `: any` / `: unknown` annotations tsc admits both
   *   lower the same way (tsc narrows either through the tests).
   * - `finally` runs on normal completion, on exception paths, and on the
   *   way out of a `return` in the try/catch body (the backend's
   *   pending-return path — inner-to-outer through nested finallys, the
   *   value snapshotted before the finally runs, Node-exact).
   *   break/continue crossing a try-with-finally stay rejected, as does
   *   any jump out of the finally body itself (it would replace a pending
   *   completion — rejectJumpCrossingFinally). Plain try/catch places no
   *   restriction on jumps.
   * Each block is its own lexical scope (the binding lives in a scope
   * WRAPPING the catch block, like the spec's catch environment). */
/** Does any reference to this catch binding sit inside a NESTED FUNCTION
   * of the catch block? That — and only that — is what the caught-capture
   * fence refuses, so it is exactly the question the DYN twin is declared
   * to answer (lowerTry). Syntactic and cheap: one walk of the block,
   * stopping the "am I nested" question at the first function-like node,
   * with the checker resolving each identifier so a same-named inner
   * binding (`catch (e) { const f = (e) => e }`) is NOT mistaken for the
   * catch's own.
   *
   * A CLASS body counts as nested for the same reason a function does:
   * its methods and field initializers are function bodies, and its
   * heritage clause is not — the walk keeps descending and lets the
   * function-like test decide, rather than special-casing containers.
   *
   * Answering `true` when nothing captures would only declare an unused
   * hidden local; answering `false` when something does keeps the fence
   * that stands today. Neither is unsound, so the walk is allowed to be
   * a syntactic over-approximation and is not allowed to be a silent
   * under-one — which is why the identifier test is the CHECKER's symbol
   * comparison and not a name match. */
  function catchBindingEscapesIntoFunction(
    L: Lowerer,
    name: ts.Identifier,
    block: ts.Block,
  ): boolean {
    const symbol = L.checker.getSymbolAtLocation(name);
    if (!symbol) return false;
    let found = false;
    const walk = (n: ts.Node, inFn: boolean): void => {
      if (found) return;
      if (inFn && ts.isIdentifier(n) && L.checker.getSymbolAtLocation(n) === symbol) {
        found = true;
        return;
      }
      const nested = inFn || ts.isFunctionLike(n);
      n.forEachChild((c) => walk(c, nested));
    };
    block.forEachChild((c) => walk(c, false));
    return found;
  }

  export function lowerTry(L: Lowerer, stmt: ts.TryStatement): IrStmt {
    const hasFinally = stmt.finallyBlock !== undefined;
    // `return <promise>` in an async function's try or catch region leaves the region first and adopts the promise after
    // the whole statement (Node: the handlers never see the promise, the finally runs before the result settles).
    const defer = L.ctx.isAsync === true && L.ctx.returnType.kind !== "promise" && tryHasValuedReturn(stmt)
      ? {
          pend: L.declareHiddenLocal("%rpend", BOOL),
          retP: L.declareHiddenLocal("%retp", L.withUndefinedArm({ kind: "promise", inner: L.ctx.returnType } as IrType)),
          label: `%rt.${L.deferLabelCount++}`,
          labelCatch: `%rt.${L.deferLabelCount++}`,
        }
      : null;
    if (defer !== null) {
      defer.pend.mutable = true;
      defer.retP.mutable = true;
    }
    const regionFrames = (label: string): { label: string; pend: IrLocal; retP: IrLocal; used: boolean } => ({ label, pend: defer!.pend, retP: defer!.retP, used: false });
    const frameT = defer !== null ? regionFrames(defer.label) : null;
    const frameC = defer !== null ? regionFrames(defer.labelCatch) : null;
    const withRegion = <T>(frame: { label: string; pend: IrLocal; retP: IrLocal; used: boolean } | null, run: () => T): T => {
      if (frame === null) return run();
      const stack = (L.ctx.deferRet ??= []);
      stack.push(frame);
      try {
        return run();
      } finally {
        stack.pop();
      }
    };
    const wrapRegion = (frame: { label: string; used: boolean } | null, body: IrStmt[]): IrStmt[] =>
      frame !== null && frame.used ? [{ kind: "block", body, labels: [frame.label], loc: locOf(stmt) }] : body;
    // try/catch bodies are jump-fenced only when a finally guards them.
    const lowerGuarded = (block: ts.Block, frame: { label: string; pend: IrLocal; retP: IrLocal; used: boolean } | null): IrStmt[] =>
      withRegion(frame, () =>
        wrapRegion(
          frame,
          hasFinally
            ? L.inCtl("tryFinally", () => L.lowerScopedBlock(block))
            : L.lowerScopedBlock(block),
        ),
      );
    const tryBody = lowerGuarded(stmt.tryBlock, frameT);
    let catchBody: IrStmt[] | null = null;
    let catchLocalId: string | null = null;
    if (stmt.catchClause) {
      const vd = stmt.catchClause.variableDeclaration;
      if (vd && !ts.isIdentifier(vd.name)) {
        // `catch ({ code })`: the thrown value converts into the checked-dynamic tree once, then the pattern reads it.
        const pattern = vd.name;
        L.scopes.push(new Map());
        try {
          const loc = locOf(vd);
          const local = L.declareHiddenLocal("%dcatch", CAUGHT);
          catchLocalId = local.id;
          const tmp = L.declareHiddenLocal("%destr", DYN);
          const binds: IrStmt[] = [
            { kind: "varDecl", localId: tmp.id, init: { kind: "caughtToDyn", value: { kind: "varRef", localId: local.id, type: CAUGHT, loc }, type: DYN, loc }, loc },
          ];
          L.lowerBindingPattern(pattern, () => ({ kind: "varRef", localId: tmp.id, type: DYN, loc }), DYN, true, binds);
          catchBody = [...binds, ...lowerGuarded(stmt.catchClause.block, frameC)];
        } finally {
          L.scopes.pop();
        }
      } else if (vd && ts.isIdentifier(vd.name)) {
        L.scopes.push(new Map());
        try {
          const local = L.declareLocal(vd.name, vd.name.text, CAUGHT, false);
          catchLocalId = local.id;
          // THE LIFT the fence's message asks the source for. A `caught`
          // local may not travel in a capture box, so a closure over the
          // binding was SC1090 "closures capturing catch bindings (narrow
          // into a typed local first)". When the block hands the binding
          // to a nested function, declare that typed local HERE — one
          // hidden DYN twin, initialized with the same caughtToDyn an
          // un-narrowed read produces — and let the capture thread it
          // (resolveKey). One twin, not one per read: JS's `e` is ONE
          // value, and two conversions of one snapshot would be two dyn
          // objects.
          const twinLoc = locOf(vd.name);
          const twin = catchBindingEscapesIntoFunction(L, vd.name, stmt.catchClause.block)
            ? L.declareHiddenLocal(`${vd.name.text}$dyn`, DYN)
            : null;
          if (twin) L.caughtDynTwins.set(local, twin);
          if (twin && process.env["SCRIPTC_CATCHTWIN_WHY"] !== undefined) {
            console.error(`[catchtwin] ${twinLoc.file}:${twinLoc.start} ${vd.name.text}`);
          }
          const lowered = lowerGuarded(stmt.catchClause.block, frameC);
          catchBody = twin
            ? [
                {
                  kind: "varDecl",
                  localId: twin.id,
                  init: {
                    kind: "caughtToDyn",
                    value: { kind: "varRef", localId: local.id, type: CAUGHT, loc: twinLoc },
                    type: DYN,
                    loc: twinLoc,
                  },
                  loc: twinLoc,
                },
                ...lowered,
              ]
            : lowered;
        } finally {
          L.scopes.pop();
        }
      } else {
        catchBody = lowerGuarded(stmt.catchClause.block, frameC);
      }
    }
    const finallyBody = stmt.finallyBlock
      ? L.inCtl("finallyBlock", () => L.lowerScopedBlock(stmt.finallyBlock!))
      : null;
    const tryStmt: IrStmt = {
      kind: "tryCatch",
      tryBody,
      catchBody,
      catchLocalId,
      finallyBody,
      loc: locOf(stmt),
    };
    if (defer === null || !(frameT!.used || frameC!.used)) return tryStmt;
    // After the statement (the handlers have run): when a region set the promise aside, leave an enclosing region the
    // same way, or - outermost - return it through the ordinary returned-promise path (the thenable turn, then the wait).
    const loc = locOf(stmt);
    const outer = L.ctx.deferRet !== undefined && L.ctx.deferRet.length > 0 ? L.ctx.deferRet[L.ctx.deferRet.length - 1]! : null;
    const expected = L.ctx.returnType;
    const promiseT: IrType = { kind: "promise", inner: expected };
    const retUnion = defer.retP.type as IrType & { kind: "union" };
    const promiseTag = L.armTag(retUnion.unionId, promiseT);
    let exit: IrStmt[];
    if (outer !== null) {
      outer.used = true;
      exit = [
        { kind: "assign", localId: outer.retP.id, value: { kind: "varRef", localId: defer.retP.id, type: defer.retP.type, loc }, loc },
        { kind: "assign", localId: outer.pend.id, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
        { kind: "break", label: outer.label, loc },
      ];
    } else {
      const taken: IrExpr = {
        kind: "unionNarrow",
        unionId: retUnion.unionId,
        tag: promiseTag,
        value: { kind: "varRef", localId: defer.retP.id, type: defer.retP.type, loc },
        type: promiseT,
        loc,
      };
      const flat = L.asyncReturnFlatten(taken, expected, true);
      exit = expected.kind === "void"
        ? [{ kind: "exprStmt", expr: flat, loc }, { kind: "return", value: null, loc }]
        : [{ kind: "return", value: L.coerceInto(stmt, flat, expected), loc }];
    }
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: defer.pend.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        { kind: "varDecl", localId: defer.retP.id, init: L.wrappedUndefined(retUnion, loc)!, loc },
        tryStmt,
        {
          kind: "if",
          cond: { kind: "varRef", localId: defer.pend.id, type: BOOL, loc },
          then: exit,
          else_: null,
          loc,
        },
      ],
      loc,
    };
  }

/** Does a try statement hold, in its try block or its catch block and outside any nested function, a `return` with a value? */
  function tryHasValuedReturn(stmt: ts.TryStatement): boolean {
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found || ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
      if (ts.isReturnStatement(n) && n.expression !== undefined) {
        found = true;
        return;
      }
      n.forEachChild(walk);
    };
    walk(stmt.tryBlock);
    if (stmt.catchClause !== undefined) walk(stmt.catchClause.block);
    return found;
  }

/** `delete o.k` — the EFFECT and the ANSWER, separately, because JS's
   * delete is an operator and not a statement form: it evaluates to a
   * boolean, and a minifier writes the guarded spelling as one
   * (`k !== name && delete this[k]` is what terser makes of pbjs's
   * `oneOfSetter`, and there the delete is the right operand of `&&`).
   *
   * The arms: a checked-dynamic receiver → dyn.keyDelete, which IS the
   * answer (own data member, own accessor, or nothing there — JS's
   * [[Delete]]); process.env keys → process.envUnset (unsetenv);
   * pure `Record<string, T>` keys → recordKeyDelete (the overflow Map
   * delete); declared OPTIONAL fields → the undefined-arm write (absence
   * IS the undefined arm; divergence 60). Everything else fences with the
   * honest reason — a required field is a struct slot no runtime can
   * remove.
   *
   * Every arm but the dyn one answers `true`, and that is JS's answer for
   * them: a configurable own property removed, or a name that was not own
   * to begin with. Only [[Delete]] over a real object can ANSWER false,
   * and only the dyn arm has one. */
  function lowerDeleteParts(L: Lowerer, expr: ts.DeleteExpression): { pre: IrStmt[]; result: IrExpr } {
    const loc = locOf(expr);
    let target: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (!ts.isElementAccessExpression(target) && !ts.isPropertyAccessExpression(target)) {
      L.unsupported("SC1090", expr, "'delete' of non-property expressions");
    }
    const lowerKey = (): IrExpr => {
      if (ts.isPropertyAccessExpression(target)) {
        return { kind: "strLit", value: target.name.text, type: STRING, loc: locOf(target.name) };
      }
      const keyNode = (target as ts.ElementAccessExpression).argumentExpression;
      const key = L.lowerExpr(keyNode);
      if (key.type.kind !== "string") {
        L.unsupported(
          "SC1090",
          keyNode,
          `'delete' with '${L.fmt(key.type)}' keys (index-signature and env keys are strings)`,
        );
      }
      return key;
    };
    const yes: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
    if (L.isProcessEnv(target.expression)) {
      return {
        pre: [{
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "process.envUnset", args: [lowerKey()], type: VOID, loc },
          loc,
        }],
        result: yes,
      };
    }
    // `delete (u as Record<string, unknown>)["k"]` — the DELETE twin of the
    // asserted-receiver write.  Lowering the assertion would recover a fresh
    // struct and delete the key out of THAT, leaving the object the program
    // still names untouched and saying nothing; seeing through the assertion
    // hands the dyn arm below the object itself.  dynAssertionReceiver's
    // comment carries the argument.
    const asserted = dynAssertionReceiver(L, target.expression);
    const obj = asserted ?? L.lowerExpr(target.expression);
    // A CHECKED-DYNAMIC receiver (`delete this[names[i]]` — pbjs's oneOf
    // setter clearing its siblings; `this` inside a plain JS function
    // expression is untyped): JS's [[Delete]] over the real object, which
    // is the ONE arm with a false to answer. The key is a property key,
    // so a number or an untyped key stringifies exactly as an indexed
    // READ does (the o[k] === o[String(k)] rule).
    if (obj.type.kind === "object" && ts.isElementAccessExpression(target) && target.questionDotToken === undefined &&
        L.mapTypeOf(L.typeOf(target.argumentExpression))?.kind === "symbol") {
      // `delete inst[sym]` on a class instance that carries the run-time property table
      const cs = classSymbolBag(L, target.expression, target.argumentExpression);
      if (cs !== null) {
        return { pre: cs.stmts, result: { kind: "libCall", fn: strictAt(expr.getSourceFile(), expr.getStart()) ? "sym.dynDelete" : "sym.dynDeleteSloppy", args: [cs.bag(), cs.key!], type: BOOL, loc } };
      }
    }
    if (obj.type.kind === "dyn") {
      // `delete o[sym]`: the runtime's symbol-keyed property table.
      if (ts.isElementAccessExpression(target) && L.mapTypeOf(L.typeOf(target.argumentExpression))?.kind === "symbol") {
        const sk = dynSymbolKeyOf(L, target.argumentExpression);
        if (sk !== null) return { pre: [], result: { kind: "libCall", fn: strictAt(expr.getSourceFile(), expr.getStart()) ? "sym.dynDelete" : "sym.dynDeleteSloppy", args: [obj, sk], type: BOOL, loc } };
      }
      let key: IrExpr = ts.isPropertyAccessExpression(target)
        ? { kind: "strLit", value: target.name.text, type: STRING, loc: locOf(target.name) }
        : L.lowerExpr(target.argumentExpression);
      const keyNode = ts.isPropertyAccessExpression(target) ? target.name : target.argumentExpression;
      if (key.type.kind === "f64" || key.type.kind === "dyn") key = L.ensureString(key, keyNode);
      if (key.type.kind !== "string") {
        L.unsupported(
          "SC1090",
          keyNode,
          `'delete' with '${L.fmt(key.type)}' keys (property keys are strings)`,
        );
      }
      return {
        pre: [],
        result: { kind: "libCall", fn: "dyn.keyDelete", args: [obj, key], type: BOOL, loc },
      };
    }
    if (obj.type.kind === "record") {
      const shape = L.shapes.get(obj.type.shapeId);
      if (shape?.indexValue && shape.fields.length === 0 && !shape.tuple) {
        return {
          pre: [{ kind: "recordKeyDelete", obj, shapeId: obj.type.shapeId, key: lowerKey(), loc }],
          result: yes,
        };
      }
      // `delete r.f` of a declared OPTIONAL field (undefined-armed slot) is
      // the undefined-arm write: a monomorphic shape cannot remove its
      // slot, and absence IS the undefined arm (divergences 37/56), so the
      // observable results — `in` answers false, Object.keys skips it,
      // JSON.stringify drops it — match Node's post-delete answers exactly
      // (divergence 60 documents the delete/`= undefined` collapse).
      // Constant keys only (dot access or a literal bracket); required
      // fields keep the honest fence below.
      const fieldName = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : ts.isStringLiteral(target.argumentExpression)
          ? target.argumentExpression.text
          : null;
      const field = fieldName !== null && !shape?.tuple
        ? shape?.fields.find((f) => f.name === fieldName)
        : undefined;
      if (field) {
        const absent = L.wrappedUndefined(field.type, loc);
        if (absent) {
          return {
            pre: [{ kind: "recordSet", obj, shapeId: obj.type.shapeId, field: field.name, value: absent, unset: true, loc }],
            result: yes,
          };
        }
      }
      if (shape?.indexValue) {
        L.unsupported(
          "SC1090",
          expr,
          "'delete' of hybrid index-signature keys (declared struct slots and overflow entries answer differently — model deletable dynamic keys with a pure Record<string, T>)",
        );
      }
      L.unsupported(
        "SC1090",
        expr,
        "'delete' of required record fields (a monomorphic shape cannot remove its slot — only optional fields delete, becoming the undefined arm)",
      );
    }
    // `delete a[i]` on an ARRAY leaves a HOLE (the in-band marker); bool[] has none.
    if (obj.type.kind === "array" && obj.type.elem.kind !== "bool" && ts.isElementAccessExpression(target) && !target.questionDotToken) {
      const idx = L.lowerExprExpecting(target.argumentExpression, F64);
      return {
        pre: [{
          kind: "exprStmt",
          expr: { kind: "arrIntrinsic", method: "clearIndex", receiver: obj, args: [idx], type: VOID, loc },
          loc,
        }],
        result: yes,
      };
    }
    // `delete this.f` / `delete inst.f` of a declared field of a class instance whose
    // type admits undefined: the record arm's rule on the class side — a class
    // layout cannot remove a slot, and absence IS the undefined arm, so the
    // observable answers (the read, `in`, own-key listings of the field) match
    // Node's post-delete ones (divergence 60: delete and `= undefined` collapse).
    // Constant keys only; a field whose type cannot hold undefined stays refused.
    if (obj.type.kind === "object") {
      const fieldName = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : ts.isStringLiteral(target.argumentExpression)
          ? target.argumentExpression.text
          : null;
      const info = L.classes.get(obj.type.className);
      const ftype = info !== undefined && fieldName !== null ? info.fields.get(fieldName) : undefined;
      if (ftype !== undefined && fieldName !== null) {
        const absent = L.wrappedUndefined(ftype, loc);
        if (absent) {
          return {
            pre: [{ kind: "fieldSet", obj, className: obj.type.className, field: fieldName, value: absent, unset: true, loc }],
            result: yes,
          };
        }
      }
    }
    L.unsupported(
      "SC1090",
      expr,
      `'delete' on '${L.fmt(obj.type)}' receivers (process.env keys, checked-dynamic receivers, pure Record<string, T> keys and class fields that admit undefined delete)`,
    );
  }

/** `delete o.k` as a STATEMENT — the effect, with the answer discarded.
   * A dyn delete has no effect statement of its own (the libCall IS the
   * delete), so it becomes the discarded call; every other arm already
   * WAS a statement. */
  function lowerDeleteStatement(L: Lowerer, expr: ts.DeleteExpression): IrStmt {
    const loc = locOf(expr);
    const parts = lowerDeleteParts(L, expr);
    if (parts.pre.length === 0) return { kind: "exprStmt", expr: parts.result, loc };
    return parts.pre.length === 1 ? parts.pre[0]! : { kind: "block", body: parts.pre, loc };
  }

/** `delete o.k` in VALUE position — the effect, then the boolean. The
   * effect statements are straight-line writes (seqExprSafeStmt's set),
   * and the dyn arm has none at all: it is one call that both deletes and
   * answers. */
  export function lowerDeleteValue(L: Lowerer, expr: ts.DeleteExpression): IrExpr {
    const loc = locOf(expr);
    const parts = lowerDeleteParts(L, expr);
    if (parts.pre.length === 0) return parts.result;
    return { kind: "seqExpr", stmts: parts.pre, result: parts.result, type: BOOL, loc };
  }

/** The exact `Object.defineProperty(exports|module.exports, "__esModule",
 * { value: true })` interop stamp (see the no-op lowering above). */
export function isEsModuleStamp(expr: ts.Expression): boolean {
  if (!ts.isCallExpression(expr) || expr.questionDotToken !== undefined) return false;
  const callee = expr.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object" ||
    !ts.isIdentifier(callee.name) ||
    callee.name.text !== "defineProperty"
  ) {
    return false;
  }
  if (expr.arguments.length !== 3) return false;
  const [recv, nameArg, desc] = expr.arguments as unknown as [ts.Expression, ts.Expression, ts.Expression];
  const isExports =
    (ts.isIdentifier(recv) && recv.text === "exports") ||
    (ts.isPropertyAccessExpression(recv) &&
      ts.isIdentifier(recv.expression) &&
      recv.expression.text === "module" &&
      ts.isIdentifier(recv.name) &&
      recv.name.text === "exports");
  if (!isExports) return false;
  if (!ts.isStringLiteral(nameArg) || nameArg.text !== "__esModule") return false;
  if (!ts.isObjectLiteralExpression(desc) || desc.properties.length !== 1) return false;
  const p = desc.properties[0]!;
  return (
    ts.isPropertyAssignment(p) &&
    ts.isIdentifier(p.name) &&
    p.name.text === "value" &&
    p.initializer.kind === ts.SyntaxKind.TrueKeyword
  );
}

/** `exports.a = exports.b = void 0` (any length, every link a bare `exports.`
 * member): true when the chain ends in undefined. */
function voidExportChainOf(e: ts.Expression): boolean {
  let cur: ts.Expression = e;
  while (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (!ts.isPropertyAccessExpression(cur.left) || !ts.isIdentifier(cur.left.expression) || cur.left.expression.text !== "exports") return false;
    cur = cur.right;
  }
  while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur.kind === ts.SyntaxKind.VoidExpression || (ts.isIdentifier(cur) && cur.text === "undefined");
}

/** True when no statement before `stmt` (a top-level statement of the same
 * file) can observe the export object: each one that mentions `exports` or
 * `module.exports` is a void-chain export write, a value-only
 * `Object.defineProperty(exports, ...)`, or a "use strict" directive. */
function oldExportObjectUnreadBefore(stmt: ts.ExpressionStatement): boolean {
  const sf = stmt.getSourceFile();
  for (const prev of sf.statements) {
    if (prev === stmt) break;
    if (ts.isExpressionStatement(prev) && ts.isStringLiteral(prev.expression)) continue;
    let allowed = false;
    if (ts.isExpressionStatement(prev)) {
      const e = prev.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken && voidExportChainOf(e)) allowed = true;
      if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) &&
          e.expression.expression.text === "Object" && e.expression.name.text === "defineProperty" && e.arguments.length === 3 &&
          ts.isIdentifier(e.arguments[0]!) && (e.arguments[0] as ts.Identifier).text === "exports" &&
          ts.isObjectLiteralExpression(e.arguments[2]!) &&
          e.arguments[2]!.properties.every((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && (p.name.text === "value" || p.name.text === "enumerable" || p.name.text === "configurable" || p.name.text === "writable"))) {
        allowed = true;
      }
    }
    if (!allowed) {
      let mentions = false;
      const walk = (n: ts.Node): void => {
        if (mentions) return;
        if (ts.isIdentifier(n) && n.text === "exports") mentions = true;
        if (ts.isPropertyAccessExpression(n) && isModuleExportsAccess(n)) mentions = true;
        ts.forEachChild(n, walk);
      };
      walk(prev);
      if (mentions) return false;
    }
  }
  return true;
}

/** A top-level CommonJS export statement (see cjsExportAssignmentOf):
   * `exports.f = <expr>` and each expression-valued property of
   * `module.exports = { ... }` assign their pre-registered export globals
   * at this statement's source position (the `export default` shape);
   * identifier/shorthand properties lower to nothing — importers resolve
   * through them to the referenced declarations (resolveValueSymbol).
   * Everything the subset doesn't model keeps a named fence. */
  function lowerCjsExportStatement(
    L: Lowerer,
    cjs: NonNullable<ReturnType<typeof cjsExportAssignmentOf>>,
  ): IrStmt {
    const loc = locOf(cjs.expr);
    // A write to a name this module DEFINES as an accessor
    // (`Object.defineProperty(exports|module.exports, "K", { get, set })`):
    // the member's storage is the accessor, not the module global below, so
    // the write is the lifted setter's call (cjsExportSetterByName). A write
    // to a getter-only accessor fences there.
    if (cjs.kind === "member" && cjs.text !== null) {
      const acc = cjsExportAccessorWriteStmt(L, cjs.expr.getSourceFile(), cjs.text, cjs.expr.right, loc);
      if (acc !== null) return acc;
    }
    // The old export object's members (cjs-export-record.ts): a bare
    // `exports.f =`, or a module-spelled write Node discards, writes the
    // record instead of a module global the importers never read.
    if (cjs.kind === "member" && cjs.text !== null && ts.isExpressionStatement(cjs.expr.parent)) {
      const sfR = cjs.expr.getSourceFile();
      const left = cjs.expr.left;
      const bareWrite = ts.isPropertyAccessExpression(left) && isBareExportsAccess(L, left);
      if (bareWrite || cjsExportDiscardReason(cjs.expr.parent) !== null) {
        const recW = cjsExportRecordOf(L, sfR);
        if (recW !== null && cjsExportRecordField(recW, cjs.text) !== undefined) {
          return cjsExportRecordWrite(L, recW, cjs.expr, cjs.text);
        }
      }
    }
    // The VOID PREAMBLE of an old export object that a later replacement
    // discards (ioredis: `exports.Redis = exports.default = void 0;` above
    // `exports = module.exports = X`). The writes store undefined into the
    // object Node then throws away, and nothing can read that object before
    // the replacement: every earlier statement that mentions `exports` is one
    // of these void writes, a "use strict" directive, or a value-only
    // defineProperty. Then the statement has no observable effect.
    if (cjs.kind === "member" && ts.isExpressionStatement(cjs.expr.parent) && voidExportChainOf(cjs.expr.parent.expression) && oldExportObjectUnreadBefore(cjs.expr.parent)) {
      return { kind: "block", body: [], loc };
    }
    // Statements Node discards (a replaced export object) fence instead of
    // shipping tsc's answer — the checker models them as live exports.
    {
      // The ENCLOSING statement, comma operands included — the discard
      // rules are about a file's statement order, and a minifier's comma
      // does not move the assignment out of the statement it sits in.
      let stmt: ts.Node = cjs.expr;
      while (stmt.parent !== undefined && !ts.isStatement(stmt)) stmt = stmt.parent;
      const discarded = ts.isExpressionStatement(stmt) ? cjsExportDiscardReason(stmt) : null;
      if (discarded !== null) L.unsupported("SC1090", cjs.expr, discarded);
    }
    // `staticName`, when given, is the property name the RECOGNIZER
    // resolved (cjsExportAssignmentOf's `text`) — the element-access
    // spelling's key node carries no symbol of its own, and its `.text` is
    // only the property name because the recognizer's literal gate said so.
    // Callers that pass nothing keep the identifier-node fallback exactly.
    // `module.exports = <const>` with expression-valued entries: the export
    // global of entry `k` assigns `<const>.k` (a record field read off the
    // identifier, evaluated after the declaration). Null when the export
    // target is not a plain identifier or the global is absent.
    const resolvedFieldStore = (nameNode: ts.Identifier | ts.StringLiteral, prop: ts.PropertyAssignment): IrStmt | null => {
      if (!ts.isIdentifier(cjs.expr.right)) return null;
      const symbol = L.checker.getSymbolAtLocation(nameNode) ?? L.cjsModuleExportSymbol(cjs.expr.getSourceFile(), nameNode.text);
      const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
      if (!g) return null;
      const obj = L.lowerExpr(cjs.expr.right);
      const loc = locOf(prop);
      if (obj.type.kind === "record") {
        const read: IrExpr = { kind: "recordGet", obj, shapeId: obj.type.shapeId, field: nameNode.text, type: g.type, loc };
        return { kind: "assign", localId: g.id, value: read, loc };
      }
      // A dyn-held const (a CommonJS object literal's storage): the entry is a
      // checked-dynamic key read, narrowed to the export's own type.
      if (obj.type.kind !== "dyn") return null;
      const dynRead: IrExpr = { kind: "dynKeyGet", key: { kind: "strLit", value: nameNode.text, type: STRING, loc }, optional: true, value: obj, type: DYN, loc };
      const value = g.type.kind === "dyn" ? dynRead : L.coerceInto(prop, dynRead, g.type);
      return { kind: "assign", localId: g.id, value, loc };
    };
    const assignExport = (nameNode: ts.Node, value: ts.Expression, staticName?: string): IrStmt => {
      const symbol =
        L.checker.getSymbolAtLocation(nameNode) ??
        (staticName !== undefined
          ? L.cjsModuleExportSymbol(cjs.expr.getSourceFile(), staticName)
          : ts.isIdentifier(nameNode) || ts.isPrivateIdentifier(nameNode)
            ? L.cjsModuleExportSymbol(cjs.expr.getSourceFile(), nameNode.text)
            : undefined);
      const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
      if (!g) {
        // Registration reported the blocker (or the name form is beyond
        // the subset); re-lower the value so its OWN diagnostic wins.
        L.lowerExpr(value);
        L.badType(value, L.typeOf(value));
      }
      return { kind: "assign", localId: g.id, value: L.lowerExprExpecting(value, g.type), loc: locOf(value) };
    };
    if (cjs.kind === "member") {
      // A private identifier is the one MemberName that names no export,
      // and a non-literal element key never reaches here at all (the
      // recognizer does not admit it). Both keep a fence; only this one is
      // named.
      if (cjs.text === null) {
        L.unsupported("SC1090", cjs.name, "computed or private export names");
      }
      // A member export naming a CLASS declaration is alias plumbing (no
      // storage — collectGlobals skipped it; importers re-resolve through
      // cjsMemberExportClassSymbol): the statement lowers to nothing.
      if (L.cjsMemberExportClassSymbol(cjs.expr) !== null) {
        return { kind: "block", body: [], loc };
      }
      // The tsc VOID-INIT PREAMBLE (`exports.leaf = void 0;` with the real
      // `exports.leaf = leaf;` further down — every tsc-emitted dist file
      // opens its exports this way): the export global takes its value at
      // the REAL assignment, and pushing undefined through a typed slot
      // here would trap at module load. Node's only observable difference
      // is a transient undefined between the two statements — reads in
      // that window are the declaring module's own top-level code, which
      // the real assignment's position already orders. Preambles with no
      // later real assignment keep the ordinary path (the export IS
      // undefined then).
      if (cjs.text !== null) {
        const isExportsMember = (e: ts.Expression): e is ts.PropertyAccessExpression =>
          ts.isPropertyAccessExpression(e) &&
          ts.isIdentifier(e.name) &&
          ((ts.isIdentifier(e.expression) && e.expression.text === "exports") ||
            (ts.isPropertyAccessExpression(e.expression) &&
              ts.isIdentifier(e.expression.expression) &&
              e.expression.expression.text === "module" &&
              ts.isIdentifier(e.expression.name) &&
              e.expression.name.text === "exports"));
        const isVoid = (e: ts.Expression): boolean => {
          while (ts.isParenthesizedExpression(e)) e = e.expression;
          return e.kind === ts.SyntaxKind.VoidExpression || (ts.isIdentifier(e) && e.text === "undefined");
        };
        // chains: `exports.a = exports.b = void 0;` collects every name
        const names: string[] = [cjs.text];
        let tail: ts.Expression = cjs.value;
        while (
          ts.isBinaryExpression(tail) &&
          tail.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          isExportsMember(tail.left)
        ) {
          names.push((tail.left.name as ts.Identifier).text);
          tail = tail.right;
        }
        if (isVoid(tail)) {
          const sfHere = cjs.expr.getSourceFile();
          const myPos = cjs.expr.getStart(sfHere);
          const laterRealOf = (name: string): boolean =>
            sfHere.statements.some((s) => {
              const other = cjsExportAssignmentOf(s);
              if (other?.kind !== "member" || other.text === null) return false;
              if (other.text !== name) return false;
              if (other.expr.getStart(sfHere) <= myPos) return false;
              return !isVoid(other.value);
            });
          if (names.every(laterRealOf)) return { kind: "block", body: [], loc };
        }
      }
      // A member no global holds and no symbol names (a CJS-style TypeScript
      // file: tsc makes no expando symbol there): the file's exports bag, as
      // for a member attached from inside a function.
      if (cjs.text !== null) {
        const msym = L.cjsModuleExportSymbol(cjs.expr.getSourceFile(), cjs.text);
        if ((msym === undefined || !L.globalsBySymbol.has(msym)) && cjsMemberOnlyInFunctions(L, msym) && L.cjsMemberExportClassSymbol(cjs.expr) === null) {
          const bagSf = cjs.expr.getSourceFile();
          // `module.exports.k = v` in a module whose whole export is a run-time value (dynReplaceOf) writes the REPLACEMENT, the
          // dyn slot; `exports.k = v` writes the original object (the bag).
          const onModExp = dynReplaceOf(bagSf) !== null && ts.isPropertyAccessExpression(cjs.expr.left) && isModuleExportsAccess(cjs.expr.left.expression);
          const bag = onModExp ? cjsModExpOf(L, bagSf) : cjsExportsBagOf(L, bagSf);
          const lowered = ts.isNumericLiteral(cjs.value) ? L.lowerExpr(cjs.value) : L.lowerExprExpecting(cjs.value, DYN);
          const value = lowered.type.kind === "dyn" ? lowered : L.coerceInto(cjs.value, lowered, DYN);
          const bagRef = (): IrExpr => ({ kind: "varRef", localId: bag, type: DYN, loc });
          return {
            kind: "block",
            body: [
              ...(onModExp ? [] : [{ kind: "assign" as const, localId: bag, value: { kind: "libCall" as const, fn: "cls.propsEnsure" as const, args: [bagRef()], type: DYN, loc }, loc }]),
              { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.keySet", args: [bagRef(), { kind: "strLit", value: cjs.text, type: STRING, loc }, value], type: VOID, loc }, loc },
            ],
            loc,
          };
        }
      }
      return assignExport(cjs.name, cjs.value, cjs.text);
    }
    let tableObj = cjs.obj;
    let resolvedTarget = false;
    if (!tableObj) {
      // `module.exports = common` / `= new Proxy(common, handler)` — the
      // identifier/Proxy spellings of a table export: the resolved const
      // literal IS the table (alias plumbing + accessor lifts; the Proxy's
      // traps never run — every access is statically resolved, and any
      // access the target's type rejects never compiled). The properties
      // were already evaluated by the const's own declaration, so this
      // statement may not RE-evaluate anything: expression-valued entries
      // (which the direct-table lowering assigns here) keep a fence.
      tableObj = cjsExportTargetLiteral(cjs.expr.right, cjs.expr.getSourceFile());
      resolvedTarget = tableObj !== null;
      if (!tableObj) {
        const single = lowerCjsSingleValueExport(L, cjs.expr, loc);
        if (single) return single;
        // `module.exports = f(...)`: the whole export is the run-time value (cjs-live-exports.ts dynReplaceOf).
        if (dynReplaceOf(cjs.expr.getSourceFile()) === cjs.expr) return liveDynReplaceStmt(L, cjs.expr.getSourceFile(), cjs.expr, loc);
        L.unsupported(
          "SC1090",
          cjs.expr,
          "'module.exports =' with a non-literal value (export a class/function/const identifier, a scalar literal, or a literal table: module.exports = { f, g })",
        );
      }
    }
    const table = tableObj!;
    // A LIVE table export (cjs-live-exports.ts): the entries are stored into the module's bag at this statement.
    if (!resolvedTarget && cjs.kind === "table" && liveExportsOf(L, cjs.expr.getSourceFile())) {
      return liveTableStmt(L, cjs.expr.getSourceFile(), table as ts.ObjectLiteralExpression, loc);
    }
    const body: IrStmt[] = [];
    // Identifier-valued properties are alias plumbing (importers resolve
    // through to the declaration) — EXACT for const/function bindings, a
    // live-binding lie for `let`: Node copies the VALUE into the table at
    // this statement, so later reassignments are invisible to importers.
    // Mutable bindings fence instead of diverging silently.
    const fenceMutable = (nameNode: ts.Identifier): void => {
      const sym = L.resolveValueSymbol(nameNode);
      const g = sym ? L.globalsBySymbol.get(sym) : undefined;
      if (g?.mutable) {
        // ...unless nothing can REBIND it after this statement. The
        // divergence is a later write the copy would not see; a binding
        // whose every write provably runs before the export statement has
        // already taken its final value there, so the copy and the
        // by-reference alias read the same thing forever. That is exactly
        // the soundness condition the WHOLE-export root already answers
        // (wholeExportRootRebindable, the `module.exports = j` arm), and
        // exactly the same question -- the table entry simply never asked
        // it. Writes inside any function body stay rebindable whatever
        // their position, and a top-level write at or below the export is
        // a real live-binding difference; both keep the fence.
        //
        // pg/lib/defaults.js opens with `let user` assigned inside a
        // top-level try and exported as a shorthand entry, so the fence
        // took the whole `pg` package at run time.
        if (wholeExportRootRebindable(L, nameNode, cjs.expr, sym ?? undefined)) {
          L.unsupported(
            "SC1090",
            nameNode,
            `exporting the mutable 'let' binding '${nameNode.text}' by reference (Node copies its VALUE at this statement — declare it const, or export a function that reads it)`,
          );
        }
      }
    };
    for (const prop of table.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        fenceMutable(prop.name as ts.Identifier);
        continue; // alias plumbing
      }
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)) {
        fenceMutable(prop.initializer);
        continue;
      }
      if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
        // A resolved-target table's expression entries were EVALUATED by
        // the const's own declaration; assigning here would re-run them.
        if (resolvedTarget) {
          // The const's own declaration evaluated this entry ONCE. The export
          // global takes the value through the const's record (a field read),
          // never by re-evaluating the initializer: identity and side effects
          // stay those of the declaration.
          const fieldStore = resolvedFieldStore(prop.name, prop);
          if (fieldStore === null) {
            L.unsupported(
              "SC1090",
              prop,
              "expression-valued entries in an exported-const table (module.exports = table — bind the value to its own const and export the name)",
            );
          }
          body.push(fieldStore);
          continue;
        }
        body.push(assignExport(prop.name, prop.initializer, prop.name.text));
        continue;
      }
      // NUMERIC-keyed scalar entries (`0x01: 'TINY'`, mysql2's type and
      // error-code tables): no name can reach them statically, so the
      // entry owns no storage and no code here -- the table value
      // (cjsRequireBindingValueOf) reads the literal off the declaration.
      if (
        ts.isPropertyAssignment(prop) &&
        ts.isNumericLiteral(prop.name) &&
        scalarLiteralInit(prop.initializer)
      ) {
        continue;
      }
      // ACCESSOR entries: no storage and no code here — reads lift the
      // getter as a module-level function and call it per read
      // (cjsExportAccessorRead); writes through the setter keep their
      // fence at the write site.
      if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) continue;
      // `...require('spec')` SPREAD entries are star-re-export plumbing
      // (the bundler-emitted CJS canonical table — npm-static-rewrite.ts):
      // importers of the spread names resolve statically through the
      // TARGET module's own export machinery (the checker chases the
      // spread; explicit member entries carry the values), and the module
      // LOAD itself rides the ordinary import edge preflight collected —
      // so no runtime copy exists to emit and the entry lowers to nothing.
      if (ts.isSpreadAssignment(prop)) {
        let inner: ts.Expression = prop.expression;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (requireSpecOf(inner) !== null) continue;
      }
      L.unsupported(
        "SC1090",
        prop,
        "module.exports table entries beyond plain 'name: value' properties (methods, accessors, spreads, computed names)",
      );
    }
    return { kind: "block", body, loc };
  }

/** A scalar literal initializer: number, string, boolean or negated number. */
  function scalarLiteralInit(init: ts.Expression): boolean {
    let e = init;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return (
      ts.isNumericLiteral(e) ||
      ts.isStringLiteral(e) ||
      ts.isNoSubstitutionTemplateLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand))
    );
  }

/** `module.exports = <single value>` — Node's whole-export REPLACEMENT by a
   * non-table value: the requirer's binding IS the value (`const Countdown =
   * require('./countdown'); new Countdown(...)` constructs the class). An
   * identifier naming a program class, function, or immutable global is pure
   * alias plumbing — tsc's export-assignment model makes requirer bindings
   * alias straight to the original declaration symbol, so the class registry,
   * function signatures, and globals all apply unchanged — and the statement
   * lowers to nothing. A scalar-literal value has no declaration for aliases
   * to land on: it assigns the pre-registered export global keyed by this
   * statement (collectGlobals; requirer aliases resolve to the checker's
   * `export=` symbol, whose declaration node IS this statement — globalOf's
   * node fallback). Mutable `let` bindings fence: Node copies the VALUE at
   * this statement, while alias plumbing would read the live binding — the
   * exported-table lowering's rule. Null for every shape beyond the subset
   * (the caller's generic fence). */
  function lowerCjsSingleValueExport(L: Lowerer, expr: ts.BinaryExpression, loc: SrcLoc): IrStmt | null {
    let rhs: ts.Expression = expr.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    if (ts.isIdentifier(rhs)) {
      const sym = L.resolveValueSymbol(rhs);
      if (!sym) return null;
      if (L.classBySymbol.has(sym) || L.fnSigsBySymbol.has(sym) || L.genericFnsBySymbol.has(sym)) {
        return { kind: "block", body: [], loc };
      }
      const g = L.globalsBySymbol.get(sym);
      if (g && !g.mutable) return { kind: "block", body: [], loc };
      // THE WHOLE-EXPORT ROOT'S STORAGE (collectGlobals): a root the alias
      // path cannot carry — a `var`/`let` binding, or one the file keeps as
      // an init local — got a const export global of its own, and this
      // statement is the assignment that fills it. It is Node's semantics
      // spelled out: `module.exports` holds the value the root has AT THIS
      // STATEMENT, so the copy the separate slot makes is the snapshot,
      // and a later rebinding of the root stays invisible through the
      // export exactly as it is in Node. The mutable-root fence below
      // stands for every root this did NOT register.
      const own = L.globalsByDeclNode.get(expr);
      if (own) {
        return { kind: "assign", localId: own.id, value: L.lowerExprExpecting(rhs, own.type), loc: locOf(rhs) };
      }
      if (g?.mutable) {
        L.unsupported(
          "SC1090",
          rhs,
          `exporting the mutable 'let' binding '${rhs.text}' by reference (Node copies its VALUE at this statement — declare it const, or export a function that reads it)`,
        );
      }
      return null;
    }
    // `module.exports = class …{}` — the whole export IS the class
    // (requirers construct their binding: `const C = require('./x');
    // new C()`). The expression collects as a program class right here —
    // its statics queue at this statement, JS's evaluation point — and the
    // statement itself is pure alias plumbing: requirer bindings and
    // in-file `module.exports` references resolve to the class through
    // its symbols (classBySymbol via the export symbol registered below,
    // or the expression's own symbol through propertyAssignedClassInfoOf),
    // so no storage assigns. NamedEvaluation gives these classes name ""
    // (the LHS is a property, not a binding) — Node's answer exactly.
    if (ts.isClassExpression(rhs)) {
      const info = L.lowerClassExpressionInfo(rhs);
      const exportSym = L.checker.getSymbolAtLocation(expr.left);
      if (exportSym && !L.classBySymbol.has(exportSym)) L.classBySymbol.set(exportSym, info);
      return { kind: "block", body: [], loc };
    }
    // `module.exports = require('./impl')` — this module's export object IS
    // the required module's (Node hands back the same object), so the
    // statement is alias plumbing exactly like `module.exports = common`:
    // requirers resolve through to the implementation's declarations, and the
    // implementation's %init runs at the require edge. Only a literal
    // specifier that resolves to a compiled CommonJS module.
    if (
      ts.isCallExpression(rhs) &&
      ts.isIdentifier(rhs.expression) &&
      rhs.expression.text === "require" &&
      rhs.arguments.length === 1 &&
      ts.isStringLiteral(rhs.arguments[0]!)
    ) {
      const dep = resolveImport(L.program, expr.getSourceFile(), (rhs.arguments[0] as ts.StringLiteral).text);
      const rt = dep !== null && dep !== undefined && dep.isDeclarationFile ? (L.declTwinSourceOf(dep) ?? dep) : dep;
      if (rt !== null && rt !== undefined && L.fileTag.has(rt) && isCjsJsFile(rt)) {
        return L.requireInitStmt((rhs.arguments[0] as ts.StringLiteral).text, rhs) ?? { kind: "block", body: [], loc };
      }
    }
    // `module.exports = require('./impl').member` — the member-of-require
    // spelling of the alias above (ioredis: `exports = module.exports =
    // require("./Redis").default`). Exactly `const R = require('./impl').member;
    // module.exports = R`: the member's value symbol is what requirers resolve
    // through, and the require edge runs the implementation's init here.
    if (
      ts.isPropertyAccessExpression(rhs) &&
      !rhs.questionDotToken &&
      ts.isIdentifier(rhs.name) &&
      ts.isCallExpression(rhs.expression) &&
      ts.isIdentifier(rhs.expression.expression) &&
      rhs.expression.expression.text === "require" &&
      rhs.expression.arguments.length === 1 &&
      ts.isStringLiteral(rhs.expression.arguments[0]!)
    ) {
      const specNode = rhs.expression.arguments[0] as ts.StringLiteral;
      const dep = resolveImport(L.program, expr.getSourceFile(), specNode.text);
      const rt = dep !== null && dep !== undefined && dep.isDeclarationFile ? (L.declTwinSourceOf(dep) ?? dep) : dep;
      if (rt !== null && rt !== undefined && L.fileTag.has(rt) && isCjsJsFile(rt)) {
        const member = L.cjsModuleExportSymbol(rt, rhs.name.text);
        const value = member !== undefined ? (L.cjsExportValueSymbol(member) ?? member) : undefined;
        // A class declaration counts even before its collection ran (the class collects on demand, as for `module.exports = C` aliases).
        if (value !== undefined && (L.classBySymbol.has(value) || L.fnSigsBySymbol.has(value) || L.genericFnsBySymbol.has(value) || L.checker.declarationsOf(value).some(ts.isClassDeclaration))) {
          return L.requireInitStmt(specNode.text, rhs) ?? { kind: "block", body: [], loc };
        }
      }
    }
    const g = L.globalsByDeclNode.get(expr);
    if (!g) return null;
    return { kind: "assign", localId: g.id, value: L.lowerExprExpecting(rhs, g.type), loc: locOf(rhs) };
  }

/** Expression-position statements: assignments, calls. Shared with
   * for-loop init/update. Parens unwrap first — `(x = v);` is the plain
   * assignment, and `({ a, b } = e);` (destructuring ASSIGNMENT, which JS
   * requires parenthesized in statement position) lands in the
   * object-literal-target branch below. */
  function isAttributeOnlyDefine(L: Lowerer, expr: ts.Expression): boolean {
    if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return false;
    if (expr.expression.name.text !== "defineProperty" || !ts.isIdentifier(expr.expression.expression) ||
        !L.isStdlibGlobal(expr.expression.expression, "Object") || expr.arguments.length !== 3) return false;
    const [target, nameExpr, desc] = [expr.arguments[0]!, expr.arguments[1]!, expr.arguments[2]!];
    if (!ts.isPropertyAccessExpression(target) || target.name.text !== "prototype" || !ts.isIdentifier(target.expression)) return false;
    const csym = L.resolveValueSymbol(target.expression);
    const info = csym ? L.classBySymbol.get(csym) : undefined;
    if (!info || !ts.isObjectLiteralExpression(desc) || desc.properties.length === 0) return false;
    for (const p of desc.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || (p.name.text !== "enumerable" && p.name.text !== "configurable")) return false;
      if (p.initializer.kind !== ts.SyntaxKind.TrueKeyword && p.initializer.kind !== ts.SyntaxKind.FalseKeyword) return false;
    }
    const declared = (n: string): boolean =>
      L.findMethodOn(info, n) !== null || L.findMethodOn(info, `get:${n}`) !== null || L.findMethodOn(info, `set:${n}`) !== null ||
      ((): boolean => { for (let c: typeof info | null = info; c; c = c.base) if (c.fields.has(n)) return true; return false; })();
    if (ts.isStringLiteral(nameExpr)) return declared(nameExpr.text);
    // the parameter of `[ 'a', 'b' ].forEach((p) => ...)`, every literal declared
    if (!ts.isIdentifier(nameExpr)) return false;
    const psym = L.checker.getSymbolAtLocation(nameExpr);
    const pdecl = psym ? L.checker.valueDeclarationOf(psym) : undefined;
    if (!pdecl || !ts.isParameter(pdecl)) return false;
    const fn = pdecl.parent;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "forEach") return false;
    const arr = call.expression.expression;
    return ts.isArrayLiteralExpression(arr) && arr.elements.length > 0 &&
      arr.elements.every((x) => ts.isStringLiteral(x) && declared(x.text));
  }

/** `f(C.prototype)` whose callee body is nothing but `P.m = function` installs and captures of P's members (registerLateMethods registered the installs
 * as late methods of C): the call IS those steps, in order: an install sets the late method's mark, a capture stores the prototype's current member
 * (the class chain's table, as JS reads it at that moment) in the class's own global. Nothing at all for a class without a prototype table. */
function prototypeInstallerCallStmt(L: Lowerer, expr: ts.Expression): IrStmt | null {
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 1) return null;
  const arg = expr.arguments[0]!;
  if (!ts.isPropertyAccessExpression(arg) || arg.name.text !== "prototype" || !ts.isIdentifier(arg.expression)) return null;
  let sym = L.checker.getSymbolAtLocation(arg.expression);
  if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0) sym = L.checker.getAliasedSymbol(sym);
  if (sym === undefined) return null;
  const info = L.classBySymbol.get(sym);
  if (info === undefined) return null;
  const steps = prototypeInstallerSteps(L, expr, sym);
  if (steps === null || steps.length === 0) return null;
  const bodies = L.protoClassBodies.get(info.def.name);
  if (bodies === undefined) return null;
  for (const st of steps) if (st.kind === "install" && !bodies.has(st.lhs.name.text)) return null;
  const loc = locOf(expr);
  const firstInstall = steps.find((x) => x.kind === "install");
  const capsKey = `${info.def.name}.${firstInstall !== undefined && firstInstall.kind === "install" ? firstInstall.lhs.name.text : ""}`;
  const out: IrStmt[] = [];
  for (const st of steps) {
    if (st.kind === "install") {
      const mark = lateInstallMark(L, info, st.lhs.name.text, loc);
      if (mark !== null) out.push(mark);
      continue;
    }
    const cap = (L.installerCaps.get(capsKey) ?? []).find((c) => c.sym === st.sym);
    if (cap === undefined) return null;
    out.push({
      kind: "assign",
      localId: cap.global.id,
      value: protoTabReadChain(L, info, { kind: "strLit", value: st.name, type: STRING, loc }, null, loc),
      loc,
    });
  }
  return { kind: "block", body: out, loc };
}

  
  export function lowerExprStatement(L: Lowerer, expr: ts.Expression): IrStmt {
    // `C.prototype.m = fn` adopted as a late method of C: a definition, not
    // a runtime write (registerLateMethods).
    { const ic = prototypeInstallerCallStmt(L, expr); if (ic !== null) return ic; }
    if (L.lateMethodAssigns.has(expr)) {
      // A late method of a class whose chain has a run-time prototype table: the statement marks it installed (until it runs, a call
      // reaches the table's member, as JS does).
      const li = lateInstallStmt(L, expr);
      if (li !== null) return li;
      return { kind: "block", body: [], loc: locOf(expr) };
    }
    // `C.prototype.m = f` of a method the program replaces at run time (lower-protoslots.ts): the slot's store.
    { const ps = protoSlotWriteStmt(L, expr); if (ps !== null) return ps; }
    // `C.prototype[k] = v` with a run-time key (lower-prototab.ts): the prototype table's store.
    { const pt = protoTabWriteStmt(L, expr); if (pt !== null) return pt; }
    // `C.prototype.name = v` of a prototype-data slot (lower-protodata.ts): the slot's store.
    if (ts.isBinaryExpression(expr)) {
      const pd = protoDataAssignStmt(L, expr);
      if (pd) return pd;
    }
    // `this.m = rhs` in a detached variant: the right side runs before the write throws.
    if (ts.isBinaryExpression(expr) && detachedThisWriteFirst(L, expr)) {
      const stmts = hoistDetachedWriteRhs(L, expr);
      try {
        return { kind: "block", body: [...stmts, lowerExprStatement(L, expr)], loc: locOf(expr) };
      } finally {
        L.preLowered.delete(expr.right);
      }
    }
    // `Object.defineProperty(C.prototype, name, { enumerable: true })`: an
    // attribute-only change of a prototype property. Enumerability is
    // observable only by enumerating a class instance, which has no
    // lowering, so naming a declared member (or the loop variable of a
    // forEach over declared members) changes nothing a program can see.
    if (isAttributeOnlyDefine(L, expr)) return { kind: "block", body: [], loc: locOf(expr) };
    const stmtNode = expr.parent;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    // `module.exports = <expr>` reached as a COMMA OPERAND of a top-level
    // statement in a JS file: the module machinery owns it, exactly as it
    // owns the statement spelling (lowerStmt's cjs routing, which only
    // sees `ExpressionStatement { BinaryExpression }`). Both the
    // granularity split and the comma's own two-operand block land here,
    // and without this the export takes the generic assignment path and
    // fences "assignment to non-variables" — which is where every
    // bundler-generated CommonJS module's init dies, at its last
    // statement, one operand short of finished.
    if (isCjsWholeExportAssign(expr) && !ts.isExpressionStatement(expr.parent)) {
      const enclosing = topLevelJsStatementOf(expr);
      if (enclosing !== null) {
        const rec = commaWholeExportRecordOf(enclosing);
        if (rec !== null && rec.expr === expr) return lowerCjsExportStatement(L, rec);
      }
    }
    // `cond ? f() : g();` where BOTH arms are void — the branch spelled as
    // an expression. A conditional EXPRESSION has to produce a value and
    // the IR has no void value, so lowerTernary builds a void ternary and
    // the validator rejects it: an INTERNAL error (SC9001) on a statement
    // Node runs without comment. In statement position the value is discarded, so the
    // honest lowering is the branch itself — evaluate the condition, then
    // exactly one arm, exactly once, keeping nothing. Both arms void is
    // what makes the whole conditional void, so this never swallows a
    // conditional whose value some caller wanted.
    if (ts.isConditionalExpression(expr) && L.mapTypeOf(L.typeOf(expr))?.kind === "void") {
      const loc = locOf(expr);
      return {
        kind: "if",
        cond: L.lowerCondition(expr.condition),
        then: [lowerExprStatement(L, expr.whenTrue)],
        else_: [lowerExprStatement(L, expr.whenFalse)],
        loc,
      };
    }
    // Assignment statements over the no-storage binding families:
    //   - `f1 = f2` where the RHS roots at an ambient-undefined name:
    //     Node evaluates the RHS first and dies on the root's
    //     ReferenceError before any binding is touched — the statement IS
    //     that throw;
    //   - `a = b` between NULLISH generic bindings: the value is known
    //     and the target has no storage — nothing happens;
    //   - a write to a DEAD binding (registration proved every write's
    //     RHS side-effect-free): Node builds the value and drops it —
    //     nothing happens.
    if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(expr.left)
    ) {
      const rhsRoot = ambientUndefVarRootOf(L, expr.right);
      if (rhsRoot !== null) {
        return {
          kind: "exprStmt",
          expr: nsUndefRead(L, rhsRoot.text, expr.right, F64),
          loc: locOf(expr),
        };
      }
      const targetSym = L.resolveValueSymbol(expr.left);
      if (targetSym !== null) {
        if (nullishGenericBindingUnitOf(L, targetSym) !== null && nullishExprUnitOf(L, expr.right) !== null) {
          return { kind: "block", body: [], loc: locOf(expr) };
        }
        if (L.deadBindings.has(targetSym)) {
          return { kind: "block", body: [], loc: locOf(expr) };
        }
      }
    }
    // A bare module-namespace binding in STATEMENT position (`ns;` for
    // `import * as ns from ...` — the corpus's canonical "the import
    // linked" assertion): Node evaluates an initialized binding (namespace
    // bindings initialize at link, never TDZ — mid-cycle self-references
    // included) and discards the value — zero observable effect, whatever
    // the target module's kind (compiled ESM, a CJS facade, or an edge the
    // program's startup crash precedes). A no-op, exactly Node. VALUE
    // positions keep the first-class-namespace fences.
    if (ts.isIdentifier(expr)) {
      const sym = L.checker.getSymbolAtLocation(expr);
      if (sym !== undefined && L.checker.declarationsOf(sym).some((d) => ts.isNamespaceImport(d))) {
        return { kind: "block", body: [], loc: locOf(expr) };
      }
    }
    // `yield* inner();` — statement-position delegation desugars to the
    // forwarding loop (lower-generators); value positions keep the fence.
    {
      const delegated = lowerYieldStarStatement(L, expr);
      if (delegated) return delegated;
    }
    // CommonJS module statements in a JS file: the module machinery owns
    // them. A bare `require("./x");` is a side-effect load — it lowers to
    // the required module's guarded %init call at exactly this position,
    // WHEREVER it sits (top level, inside a top-level if, inside a
    // function — Node evaluates the module at the first require and cache-
    // hits after); builtin requires load nothing and lower to a no-op.
    // Export assignments assign their pre-registered export globals
    // (collectGlobals); identifier/shorthand table properties are pure
    // alias plumbing and lower to nothing.
    const topLevelJs =
      stmtNode !== undefined &&
      ts.isExpressionStatement(stmtNode) &&
      ts.isSourceFile(stmtNode.parent) &&
      (isJsSourceFile(stmtNode.parent) || isCjsJsFile(stmtNode.parent));
    if (
      requireSpecOf(expr) !== null &&
      ts.isCallExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      // A binding NAMED require made by createRequire is not the CJS
      // global — the expression path owns it (lowerCreateRequireCall).
      createRequireCalleeFileOf(L, expr.expression) === null
    ) {
      const sf = expr.getSourceFile();
      // A bare require of a package NOTHING INSTALLED resolves, in ANY
      // CommonJS JS file (the export-assignment spellings tsgo marks
      // external included): Node throws MODULE_NOT_FOUND at exactly this
      // site (message with the one-entry require stack), CATCHABLE — the
      // optional-dependency try/require pattern. The compiled statement
      // IS that throw, wherever it sits.
      if (isCjsJsFile(sf)) {
        const spec = requireSpecOf(expr)!;
        // Node's argument errors come BEFORE any resolution, and a
        // require in statement position never reaches the expression
        // path that already answers them.
        {
          const argErr = nodeRequireArgumentError(spec, locOf(expr));
          if (argErr !== null) return { kind: "exprStmt", expr: argErr, loc: locOf(expr) };
        }
        if (isRelativeSpecifier(spec)) {
          // A relative file nothing resolves: the same catchable throw.
          const rel = relativeRequireRefusal(L.requireThrowCtx, expr.getSourceFile(), spec);
          if (rel !== null) {
            const loc = locOf(expr);
            return { kind: "exprStmt", expr: nodeThrowExpr(0, "MODULE_NOT_FOUND", refusalMessage(L, expr, spec, rel.message), DYN, loc), loc };
          }
        }
        if (
          !isRelativeSpecifier(spec) &&
          canonicalBuiltinModule(spec) === null
        ) {
          const refusal = probeNodeRequireRefusal(sf.fileName, spec);
          if (refusal !== null) {
            const loc = locOf(expr);
            // WITH Node's `code`. The message alone is not the error: the
            // idiom this exists for reads `e.code === "MODULE_NOT_FOUND"`,
            // and a bare Error answered `undefined` there — measured
            // against Node v25.9.0, the one cell of the require matrix
            // where the message matched and the code did not.
            return {
              kind: "exprStmt",
              expr: nodeThrowExpr(0, "MODULE_NOT_FOUND", refusalMessage(L, expr, spec, refusal.message), DYN, loc),
              loc,
            };
          }
        }
      }
      // CommonJS by what Node runs, not by what the checker calls a module: a
      // `.cjs` file is an "external module" to it, and asking only that
      // dropped the load. In an ES module there is no `require` to call, and
      // the statement is the ReferenceError below, never nothing.
      if ((isJsSourceFile(sf) && !ts.isExternalModule(sf)) || (topLevelJs && isCjsJsFile(sf))) {
        return requireLoadStmt(L, requireSpecOf(expr)!, expr);
      }
      // An ES MODULE's `require(...)` in STATEMENT position. Node defines
      // no `require` binding there at all, so the statement is that
      // ReferenceError and nothing else — the same one fact the
      // EXPRESSION form answers through ambientUndefVarRootOf's ES-module
      // arm (esmUnboundRequireRoot). Spelled here because a require in
      // statement position never reaches the expression path, and without
      // it `require(x);` refused where `void require(x);` threw.
      {
        const root = ambientUndefVarRootOf(L, expr);
        if (root !== null) {
          return { kind: "exprStmt", expr: nsUndefRead(L, root.text, expr, F64), loc: locOf(expr) };
        }
      }
      L.unsupported(
        "SC1090",
        expr,
        "require() outside the module's top level (move it to the top of the file)",
      );
    }
    if (topLevelJs && ts.isExpressionStatement(stmtNode)) {
      { const kf = cjsKeyedForEachOf(stmtNode, stmtNode.getSourceFile()); if (kf !== null) return lowerKeyedForEach(L, kf); }
      const cjs = cjsExportAssignmentOf(stmtNode);
      if (cjs) return lowerCjsExportStatement(L, cjs);
      // The tsc CJS interop stamp — `Object.defineProperty(exports,
      // "__esModule", { value: true });` at a module's top — lowers to
      // NOTHING: the compiled module system has no reflective exports
      // object to mark, and the marker's one job (import interop) is
      // already modeled statically by the checker and the CJS lexer link
      // check. Every tsc-emitted dist file opens with it, and the generic
      // defineProperty fence would throw at module load.
      if (isEsModuleStamp(expr)) {
        // A LIVE export object (cjs-live-exports.ts) is a real object a requirer reads: the stamp defines the member on it
        // (non-enumerable, as Node's defineProperty default), because the `__importDefault` helper tests `mod.__esModule`.
        const live = ts.isCallExpression(expr) ? liveDefinePropOf(L, expr, locOf(expr)) : null;
        if (live !== null) return { kind: "exprStmt", expr: live, loc: locOf(expr) };
        return { kind: "block", body: [], loc: locOf(expr) };
      }
      // An accessor export (`Object.defineProperty(exports, "K", { get })`,
      // the tsc re-export idiom and the expansion of __defineGetter__): no
      // storage and no code here. Every read of K lifts the getter
      // (cjsExportAccessorRead), which is the per-read evaluation Node runs.
      // A LIVE export object (cjs-live-exports.ts) keeps the definition: the bag takes the accessor, so a requirer's
      // read of it lifts the getter Node runs, instead of finding no member (liveAccessorTargetOf).
      if (cjsExportsGetterDefineOf(expr) !== null && !liveAccessorTargetOf(L, expr)) return { kind: "block", body: [], loc: locOf(expr) };
    }
    // Statement-position `delete` — the two honest receivers: process.env
    // keys (unsetenv(3) — later reads and spawned children observe the
    // removal, exactly Node) and PURE index-signature records (an overflow
    // Map delete; hybrids fence — a declared struct slot cannot be
    // removed). JS's boolean result is constant true in these shapes, and
    // statement position discards it anyway; value-position deletes keep
    // the expression fence.
    if (ts.isDeleteExpression(expr)) return lowerDeleteStatement(L, expr);
    // Statement-position `void e` — the fire-and-forget idiom (`void
    // poll();`, `void main();` — lint-visible "I meant to drop this
    // promise"): the operand evaluates for effect and the undefined result
    // is unobservable here, so it lowers as the operand statement itself.
    // Value-position `void` keeps the syntax fence (a standalone undefined
    // VALUE needs a union slot to live in).
    if (ts.isVoidExpression(expr)) return lowerExprStatement(L, expr.expression);
    // Statement-position `!e` -- the minifier's function-expression forcer
    // (`!function(n,o){...}(...)`, the first byte of every UMD wrapper, and
    // the whole body of the `long` module inside zapo's protobuf bundle).
    // ToBoolean is TOTAL: it reads no user code (no valueOf, no toString, no
    // getter), it cannot throw, and it cannot observe anything the operand
    // did not already do. Statement position discards the boolean, so the
    // statement IS its operand's statement -- the `void e` rule directly
    // above, for the other spelling of the same fire-and-forget idiom.
    // VALUE positions keep ensureBool's fence: an operand whose type has no
    // ToBoolean (a `void` call result, a bigint) still has no boolean there.
    // DEPENDENCY, AND IT IS LOAD-BEARING: this rule is only safe on a tree
    // whose emitted record read WALKS THE PROTOTYPE (scr_dyn_obj_data_get /
    // scr_dyn_obj_member_get, merged as 528bcf74). IF THAT IS EVER REVERTED,
    // THIS BLOCK MUST COME OUT IN THE SAME COMMIT.
    // Measured as a 2x2 on zapo's QR gate, and the removal control failed 4
    // runs of 4:
    //   base                     QR=1 exit 0  ~1.4s   fires SC2001
    //   base + prototype walk    QR=1 exit 0  ~0.9s   fires SC2001
    //   base + THIS RULE         QR=0 exit 1  ~20s    fires SC1090   BROKEN
    //   both                     QR=1 exit 0  ~1.0s   fires SC1090
    // Letting the `long` factory RUN is what makes its objects real, and
    // every method read off one then goes through the emitted record read.
    // Own-only, that read cannot see a prototype, the methods come back
    // missing, and the noise handshake never completes (the socket opens and
    // closes 1006 thirteen to sixteen times).
    // And note which way the instruments point: the trap census IMPROVES in
    // the BROKEN configuration too (57/47/0 -> 56/46/0, the move is entirely
    // this rule and independent of the record read), so the census cannot be
    // used to judge this rule. Only running zapo can.
    if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
      return lowerExprStatement(L, expr.operand);
    }
    if (ts.isBinaryExpression(expr)) {
      const opKind = expr.operatorToken.kind;
      // Statement-position comma (`({} = a, [] = a);`, `i++, j++` in a
      // for-incrementor): both operands run for effect in source order and
      // both values are discarded — a block of the two statement
      // lowerings. Chains associate left, so recursion flattens them.
      if (opKind === ts.SyntaxKind.CommaToken) {
        // The left spine is walked iteratively into ONE block of statements: a minified bundle writes hundreds of operands
        // (`(n={}).A=..., n.B=..., ...`), and a block per operator nested the emitted C past clang's 256-bracket limit.
        const operands: ts.Expression[] = [];
        let spine: ts.Expression = expr;
        while (ts.isBinaryExpression(spine) && spine.operatorToken.kind === ts.SyntaxKind.CommaToken) {
          operands.push(spine.right);
          spine = spine.left;
        }
        operands.push(spine);
        operands.reverse();
        return {
          kind: "block",
          body: operands.map((o) => lowerExprStatement(L, o)),
          loc: locOf(expr),
        };
      }
      if (opKind === ts.SyntaxKind.EqualsToken) {
        // Expando function members (`foo.bar = 12`, `foo[SYM] = v` on a
        // module-level function/callable const): the member's module
        // global (lower-expando.ts) — claimed by symbol identity before
        // any receiver-shape path.
        {
          const ex = lowerExpandoAssignStmt(L, expr);
          if (ex) return ex;
        }
        if (ts.isElementAccessExpression(expr.left)) {
          // `module.exports[k] = v` / `d[k] = v` over a LIVE export object (cjs-live-exports.ts): the bag's keyed store.
          const lb = liveRecvBagOf(L, expr.left.expression, locOf(expr));
          const lk = lb !== null && !expr.left.questionDotToken ? liveKeyOf(L, expr.left.argumentExpression) : null;
          if (lb !== null && lk !== null) {
            return { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.keySet", args: [lb, lk, dynValueOf(L, expr.right)], type: VOID, loc: locOf(expr) }, loc: locOf(expr) };
          }
          return L.lowerElementWrite(expr);
        }
        if (ts.isPropertyAccessExpression(expr.left)) {
          // A write to a member of a fetch RequestInit VALUE, assertion or
          // not. Claimed FIRST, ahead of the asserted-receiver path just
          // below: that path would take `(init as { dispatcher?: unknown
          // }).dispatcher = d` for a checked-dynamic store, and a
          // RequestInit is not a dyn tree — the write has to name what it
          // is refusing and why (lower-fetch.ts). `dispatcher` is the one
          // member that is honoured rather than refused, so this answers a
          // STATEMENT now instead of only throwing.
          {
            const st = requestInitWriteFence(L, expr, expr.left);
            if (st !== null) return st;
          }
          {
            // `channel.binaryType = 'arraybuffer'` -- zapo writes exactly
            // this. Claimed here for the reason the row above is: without
            // it the write falls to "assignment to non-variables", which
            // names neither the value nor the reason.
            const st = lowerWrtcWrite(L, expr, expr.left);
            if (st !== null) return st;
          }
          {
            // `re.lastIndex = 0` — the reset idiom, and the ONE value this
            // regex model can honour. Claimed here, with the fence beside
            // it, so both halves are decided in one place.
            const noop = regexLastIndexReset(L, expr.left, expr.right, locOf(expr));
            if (noop !== null) return noop;
          }
          // `(u as {n: number}).n = v` — the DOTTED twin of the keyed write
          // in lowerElementWrite.  Same argument, same routing:
          // dynAssertionReceiver's comment carries it.  Claimed before every
          // receiver-shape path below, because those paths are exactly the
          // recovery that loses the store.
          if (!expr.left.questionDotToken) {
            const dynRecv = dynAssertionReceiver(L, expr.left.expression);
            if (dynRecv !== null) {
              const loc = locOf(expr);
              const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc };
              const value = L.coerceToExpected(L.lowerExpr(expr.right), DYN);
              if (value.type.kind !== "dyn") {
                L.unsupported(
                  "SC1101",
                  expr.right,
                  `storing '${L.fmt(value.type)}' values through an asserted 'unknown' receiver (the value cannot convert into the checked-dynamic tree)`,
                );
              }
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [dynRecv, key, value], type: VOID, loc },
                loc,
              };
            }
          }
          // `a.length = 0` — the in-place array CLEAR idiom. A general
          // length write is two operations in one spelling: shrinking
          // truncates (dropped elements release), growing appends HOLES,
          // and holes have no representation for scalar elements. Only
          // the zero form is unambiguous, and it is what the idiom is
          // ever written for — it lowers to the removal splice already
          // in the surface (start 0, count to the end), whose removed
          // array the statement discards.
          if (!expr.left.questionDotToken && expr.left.name.text === "length") {
            const recvT = L.mapTypeOf(L.typeOf(expr.left.expression));
            if (recvT?.kind === "array") {
              const loc = locOf(expr);
              const receiver = L.lowerExpr(expr.left.expression);
              // `= 0` is the pure CLEAR: the removal splice already in the
              // surface says it with no new machinery.
              if (ts.isNumericLiteral(expr.right) && expr.right.text === "0") {
                const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
                return {
                  kind: "exprStmt",
                  expr: { kind: "arrIntrinsic", method: "splice", receiver, args: [zero], type: receiver.type, lenWrite: true, loc },
                  loc,
                };
              }
              // Any other length: shrink or grow is a RUNTIME fact, so the
              // intrinsic emits both arms. Growing appends the element
              // kind's absent value, and a SCALAR element has none that is
              // not a lie on read (0/false/"" where Node reads undefined)
              // -- the arrayNewLen / new Array(count) rule, same wording.
              const elem = recvT.elem;
              // Growth makes HOLES (the number HOLE payload, NULL for ref slots).
              const growable = elem.kind === "f64" || isRefCounted(elem);
              // ...unless the array is the RESERVE half of the prefix-fill
              // idiom and this statement is the truncation its proof named
              // (lower-classes.ts). Then the write is a SHRINK by
              // construction, and the tail it drops is exactly the slots the
              // fill loop never reached -- the pair is proven together, and
              // the same proof admits the `new Array<number>(N)` above it.
              const provenTruncation =
                !growable && ts.isExpressionStatement(expr.parent) && ts.isIdentifier(expr.left.expression) &&
                isProvenPrefixTruncation(expr.parent, expr.left.expression.text);
              if (!growable && !provenTruncation) {
                L.noLowering(
                  `assigning '.length' on '${L.fmt(elem)}'-element arrays`,
                  expr.left,
                  "a length that GROWS would read 0/false/empty where Node reads undefined — " +
                    "assign 0 to clear, or rebuild the array",
                );
              }
              const want = L.lowerExprExpecting(expr.right, F64);
              return {
                kind: "exprStmt",
                expr: { kind: "arrIntrinsic", method: "setLength", receiver, args: [want], type: VOID, loc },
                loc,
              };
            }
          }
          // `Error.stackTraceLimit = n` — the process-wide frame cap (no frames are
          // captured, so the slot only has to hold what the program stored).
          if (!L.dynamic && !expr.left.questionDotToken && L.stdlibGlobalMember(expr.left, "Error") === "stackTraceLimit") {
            const loc = locOf(expr);
            const value = L.lowerExprExpecting(expr.right, F64);
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "error.stackLimitSet", args: [value], type: VOID, loc },
              loc,
            };
          }
          // `process.noDeprecation / throwDeprecation / traceDeprecation = v` — plain slots: any value is stored as it is.
          const depFlagName = L.stdlibGlobalMember(expr.left, "process");
          const depFlag = depFlagName === "noDeprecation" ? 0 : depFlagName === "throwDeprecation" ? 1 : depFlagName === "traceDeprecation" ? 2 : -1;
          if (depFlag >= 0 && !expr.left.questionDotToken) {
            const loc = locOf(expr);
            const boxed = L.coerceToExpected(L.lowerExpr(expr.right), DYN);
            if (boxed.type.kind !== "dyn") {
              L.unsupported("SC1090", expr.right, "assigning this value to a process deprecation flag");
            }
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "process.depFlagSet", args: [{ kind: "numLit", value: depFlag, type: F64, loc }, boxed], type: VOID, loc },
              loc,
            };
          }
          // `process.exitCode = v` — Node's validating setter over the int32
          // slot (numbers, integer-valued numeric strings, null/undefined to
          // clear; anything else throws catchably at the assignment).
          if (L.stdlibGlobalMember(expr.left, "process") === "exitCode" && !expr.left.questionDotToken) {
            const loc = locOf(expr);
            const value = L.lowerExpr(expr.right);
            if (value.type.kind === "f64") {
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "process.exitCodeSetF64", args: [value], type: VOID, loc },
                loc,
              };
            }
            const boxed = L.coerceToExpected(value, DYN);
            if (boxed.type.kind !== "dyn") {
              L.unsupported("SC1090", expr.right, `assigning '${L.fmt(value.type)}' values to process.exitCode`);
            }
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "process.exitCodeSet", args: [boxed], type: VOID, loc },
              loc,
            };
          }
          // `process.env.NAME = v` — setenv(3): later env reads and spawned
          // children observe the write, exactly Node. Values are strings
          // (Node stringifies everything; a non-string RHS fences instead
          // of silently diverging). The computed-key form lands in
          // lowerElementWrite.
          if (L.isProcessEnv(expr.left.expression) && !expr.left.questionDotToken) {
            const loc = locOf(expr);
            const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) };
            let value = L.lowerExpr(expr.right);
            // process.env stores String(value): a checked-dynamic value (a parameter nothing proves is a string) is converted by the runtime.
            if (value.type.kind === "dyn") value = { kind: "toString", operand: value, type: STRING, loc: locOf(expr.right) };
            if (value.type.kind !== "string") {
              L.unsupported(
                "SC1090",
                expr.right,
                `assigning '${L.fmt(value.type)}' values to process.env (env values are strings — convert first: \`\${v}\`)`,
              );
            }
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "process.envSet", args: [key, value], type: VOID, loc },
              loc,
            };
          }
          if (expr.left.expression.kind === ts.SyntaxKind.SuperKeyword) {
            // `super.x = v`: the base chain's SETTER, called directly over
            // this method's own `this` — super dispatch is static in JS.
            return L.lowerSuperAccessorWrite(expr.left, expr.right, locOf(expr));
          }
          if (L.isIslandExpr(expr.left.expression)) {
            // o.x = v on an island receiver: engine property write; the
            // value marshals in (a static RHS crosses by value/copy).
            const obj = L.lowerExpr(expr.left.expression);
            const loc = locOf(expr);
            // Dispatch follows the RUNTIME world (383(d)): a checker-'any'
            // receiver whose value LOWERED checked-dynamic (`bag.nested.x
            // = v` behind an 'object'-typed bag) takes the dyn keyed
            // write — the routed JSVAL arm lands it on the real engine
            // object.
            if (obj.type.kind === "dyn") {
              const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) };
              const value = L.coerceToExpected(L.lowerExpr(expr.right), DYN);
              if (value.type.kind !== "dyn") {
                L.unsupported("SC1100", expr.right, `assigning '${L.fmt(value.type)}' values through 'unknown' receivers`);
              }
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [obj, key, value], type: VOID, loc },
                loc,
              };
            }
            const value = L.jsvalIn(L.lowerExpr(expr.right), expr.right);
            return {
              kind: "exprStmt",
              expr: { kind: "jsOp", op: "setProp", name: expr.left.name.text, args: [obj, value], type: VOID, loc },
              loc,
            };
          }
          // `module.exports.k = v` anywhere below a LIVE module's top level (ws's validation.js replaces an
          // entry of its table inside an `if`): the store is the module's own bag.
          if (!expr.left.questionDotToken) {
            const own = expr.left.expression;
            const bare = ts.isIdentifier(own) && own.text === "exports" && !L.resolveLocal(own) && !L.globalOf(own);
            const sf = expr.left.getSourceFile();
            if ((bare || isModuleExportsAccess(own)) && isCjsJsFile(sf) && liveExportsOf(L, sf)) {
              const loc = locOf(expr);
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [liveBagRef(L, sf, loc, bare ? "exports" : "module"), { kind: "strLit", value: expr.left.name.text, type: STRING, loc }, dynValueOf(L, expr.right)], type: VOID, loc },
                loc,
              };
            }
          }
          // `d.k = v` over a require binding of a LIVE CommonJS module (cjs-live-exports.ts): the store is the
          // module's bag, the object the module and every requirer read.
          if (!expr.left.questionDotToken) {
            const bagRecv = liveWriteBagOf(L, expr.left.expression, locOf(expr));
            if (bagRecv !== null) {
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [bagRecv, { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr) }, dynValueOf(L, expr.right)], type: VOID, loc: locOf(expr) },
                loc: locOf(expr),
              };
            }
          }
          // wrapper.close = fn — the net.Server close-override idiom
          // (routed to lower-server; the generic fences stay for
          // everything else).
          {
            const closeOverride = lowerServerCloseOverrideAssignment(L, expr.left, expr.right, locOf(expr));
            if (closeOverride) return closeOverride;
          }
          // res.statusCode = 404 / res.statusMessage = "..." — Node's
          // writable ServerResponse properties (same routing).
          {
            const resProp = lowerHttpResPropertyAssignment(L, expr.left, expr.right, locOf(expr));
            if (resProp) return resProp;
          }
          {
            // ev.cancelBubble = b / ev.returnValue = b (lower-event.ts)
            const evProp = lowerEventPropertyAssignment(L, expr.left, expr.right, locOf(expr));
            if (evProp) return { kind: "exprStmt", expr: evProp, loc: locOf(expr) };
          }
          {
            const srvTimeout = lowerServerTimeoutPropertyAssignment(L, expr.left, expr.right, locOf(expr));
            if (srvTimeout) return srvTimeout;
          }
          // `h.K = v` on a CJS export ACCESSOR with a setter
          // (`Object.defineProperty(exports|module.exports, "K", { get, set })`):
          // the write is the lifted setter's call (cjsExportSetterWrite).
          if (!expr.left.questionDotToken) {
            const setterWrite = cjsExportSetterWrite(L, expr.left, expr.right, locOf(expr));
            if (setterWrite) return { kind: "exprStmt", expr: setterWrite, loc: locOf(expr) };
          }
          // `N.x = v` — a namespace-qualified write: exported `let`
          // members are module globals, so the qualified spelling assigns
          // exactly like the bare one inside the namespace body.
          if (!expr.left.questionDotToken) {
            const nsT = nsWritableTarget(L, expr.left);
            if (nsT) {
              const value = L.lowerExprExpecting(expr.right, nsT.type);
              return { kind: "assign", localId: nsT.id, value, loc: locOf(expr) };
            }
          }
          // A member write through a table export's require binding that names a bare `exports` (no static global
          // took it above): the snapshot the write would reach is not the table, so it refuses here (cjs-live-exports.ts).
          if (!expr.left.questionDotToken && orphanTableWriteOf(L, expr.left.expression)) {
            L.unsupported(
              "SC1090",
              expr,
              `a member write through a require binding of a module whose export is a table and which also names a bare 'exports' (after 'module.exports = {...}', 'exports' is the discarded object; the live table form does not model it)`,
            );
            return { kind: "block", body: [], loc: locOf(expr) };
          }
          // `C.x = v` — a static-field write through the DECLARING class's
          // own name: the field's module global assigns. Writes through a
          // SUBCLASS name (`D.x = v` creates an OWN property on D in JS —
          // different storage) and through class VALUES (the same dynamic
          // story) are named fences, never a silently-wrong global write.
          if (!expr.left.questionDotToken && (ts.isIdentifier(expr.left.expression) || L.isProvenStaticThis(expr.left.expression))) {
            // The receiver must BE the class exactly (its name, or a
            // const binding holding a class expression) — a general class
            // VALUE could hold a subclass, where JS creates an own
            // property instead of writing this storage. `this` in a static
            // member whose receiver is proven to be the declaring class is.
            const classInfo = ts.isIdentifier(expr.left.expression) ? L.exactClassOfReceiver(expr.left.expression) : L.staticThisClass;
            if (classInfo) {
              const found = L.findStaticOn(classInfo, expr.left.name.text);
              // `C.p = v` over a static SETTER: a call of the setter.
              // Inherited accessors are the property the subclass inherits
              // (no own property is created), so any receiver class whose
              // chain declares the accessor qualifies.
              if (found === null) {
                const setter = L.staticAccessorWrite(classInfo, expr.left, expr.right, locOf(expr), false);
                if (setter) return { kind: "exprStmt", expr: setter, loc: locOf(expr) };
                // An undeclared static of a standalone class: the class's own
                // property table (see staticBagWrite).
                if (!setter) {
                  const bagged = staticBagWrite(L, classInfo, expr as ts.BinaryExpression & { left: ts.PropertyAccessExpression });
                  if (bagged) return bagged;
                }
              }
              if (found?.field !== undefined) {
                if (found.declarer !== classInfo) {
                  L.unsupported(
                    "SC1090",
                    expr.left,
                    `assigning the inherited static '${expr.left.name.text}' through a subclass name (JS creates an OWN property on the subclass — assign through '${found.declarer.def.jsName ?? found.declarer.def.name}' instead)`,
                  );
                }
                if (found.field.readonly) {
                  L.unsupported(
                    "SC1090",
                    expr.left,
                    `assigning the readonly static '${expr.left.name.text}'`,
                  );
                }
                const value = L.lowerExprExpecting(expr.right, found.field.type);
                return { kind: "assign", localId: found.field.globalId, value, loc: locOf(expr) };
              }
            } else {
              const recvT = L.mapTypeOf(L.typeOf(expr.left.expression));
              if (recvT?.kind === "classval") {
                // A static write through a class VALUE: sound exactly when
                // the value can only BE the declaring class — a LEAF class
                // (no strict descendants can flow into the slot, so JS's
                // own-property creation lands on the declarer) whose OWN
                // field it is. That is the decorator-mutates-statics shape
                // (`t.count = 0` inside `@count`). Everything else keeps
                // the pointed dynamic-story fences.
                const vInfo = L.classes.get(recvT.className);
                const vFound = vInfo ? L.findStaticOn(vInfo, expr.left.name.text) : null;
                if (
                  vInfo && vFound?.field !== undefined && vFound.declarer === vInfo &&
                  vInfo.subclasses.length === 0 && !vFound.field.readonly
                ) {
                  const value = L.lowerExprExpecting(expr.right, vFound.field.type);
                  return { kind: "assign", localId: vFound.field.globalId, value, loc: locOf(expr) };
                }
                if (vInfo && vFound?.field !== undefined && vFound.field.readonly) {
                  L.unsupported(
                    "SC1090",
                    expr.left,
                    `assigning the readonly static '${expr.left.name.text}'`,
                  );
                }
                L.unsupported(
                  "SC1090",
                  expr.left,
                  `assigning the static '${expr.left.name.text}' through a class value (JS creates an OWN property on the runtime class — assign through the declaring class's name${vInfo && vInfo.subclasses.length > 0 ? ", which subclasses here" : ""})`,
                );
              }
            }
          }
          // A refinement member of an error-rooted intersection is written as a
          // dyn KEY of the receiver (the storage a field of a user error class
          // or the expando bag, whichever the object has).
          if (errorRefinementMember(L, expr.left, expr.left.name.text) !== null) {
            const loc = locOf(expr);
            const recv = L.lowerExpr(expr.left.expression);
            const value = L.lowerExprExpecting(expr.right, DYN);
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "dyn.keySet",
                args: [L.coerceInto(expr.left.expression, recv, DYN), { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) }, value],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          // `err.fatal = true` over an error object: the property no
          // declaration names is an own EXPANDO of the error (the dyn bag in
          // its `%props` slot — error.propSet). JS files only: a TypeScript
          // program cannot name a property its type lacks.
          if ((isJsSourceFile(expr.getSourceFile()) || expr.left.name.text === "cause") &&
              errorExpandoReceiver(L, expr.left, expr.left.name.text, true) !== null) {
            const loc = locOf(expr);
            const recv = L.lowerExpr(expr.left.expression);
            if (recv.type.kind === "object") {
              const value = L.lowerExprExpecting(expr.right, DYN);
              return {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "error.propSet",
                  args: [L.upcastTo(recv, "%Error"), { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) }, value],
                  type: VOID,
                  loc,
                },
                loc,
              };
            }
          }
          // `u.protocol = 'ws:'` — the URL's WHATWG protocol setter (the
          // other URL members are read-only or hold derived state the
          // runtime does not model as a write). The receiver is the URL
          // value itself, so the write mutates the one object in place.
          if (
            !expr.left.questionDotToken && expr.left.name.text === "protocol" &&
            L.mapTypeOf(L.typeOf(expr.left.expression))?.kind === "url"
          ) {
            const loc = locOf(expr);
            const recv = L.lowerExpr(expr.left.expression);
            if (recv.type.kind === "url") {
              const value = L.lowerExprExpecting(expr.right, STRING);
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "url.setProtocol", args: [recv, value], type: VOID, loc },
                loc,
              };
            }
          }
          // socket.readable = v / socket.writable = v (Node's Duplex setters).
          {
            const side = expr.left.name.text === "readable" ? 1 : expr.left.name.text === "writable" ? 2 : 0;
            if (side !== 0 && !expr.left.questionDotToken && L.mapTypeOf(L.typeOf(expr.left.expression))?.kind === "netSocket") {
              const loc = locOf(expr);
              const recv = L.lowerExpr(expr.left.expression);
              if (recv.type.kind === "netSocket") {
                const which: IrExpr = { kind: "numLit", value: side, type: F64, loc };
                const value = L.lowerExprExpecting(expr.right, BOOL);
                return {
                  kind: "exprStmt",
                  expr: { kind: "libCall", fn: "net.sockSetSide", args: [recv, which, value], type: VOID, loc },
                  loc,
                };
              }
            }
          }
          // The other URL setters (pathname, search, hash, port, hostname,
          // host, username, password, href): one runtime entry, the member
          // picked by a number (scr_url_set_part).
          {
            const partNames = ["pathname", "search", "hash", "port", "hostname", "host", "username", "password", "href"];
            const part = partNames.indexOf(expr.left.name.text);
            if (!expr.left.questionDotToken && part >= 0 && L.mapTypeOf(L.typeOf(expr.left.expression))?.kind === "url") {
              const loc = locOf(expr);
              const recv = L.lowerExpr(expr.left.expression);
              if (recv.type.kind === "url") {
                const value = L.lowerExprExpecting(expr.right, STRING);
                return {
                  kind: "exprStmt",
                  expr: { kind: "libCall", fn: "url.setPart", args: [recv, { kind: "numLit", value: part, type: F64, loc }, value], type: VOID, loc },
                  loc,
                };
              }
            }
          }
          // `h.onDone = cb` on a CHECKED-DYNAMIC receiver (a JS `let h =
          // {}` evolving object, an implicit-any param, a dyn member
          // chain): the dyn keyed write — the value converts INTO dyn
          // (closures box), the runtime sets the member on OBJ receivers
          // and throws Node's TypeErrors on the rest. The receiver is
          // PROBED (probeLower) and claimed exactly when it lowers to
          // dyn; typed receivers keep their own lowerings and fences.
          if (!expr.left.questionDotToken) {
            const recv = probeLower(L, expr.left.expression);
            if (recv && recv.type.kind === "dyn") {
              const loc = locOf(expr);
              const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) };
              const value = L.lowerExprExpecting(expr.right, DYN);
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [recv, key, value], type: VOID, loc },
                loc,
              };
            }
          }
          // `events.defaultMaxListeners = v` in STATEMENT position — the
          // module-property write Node validates (the lowerBinary
          // expression twin): the value crosses into the checked-dynamic tree, the runtime
          // ladder throws Node's exact errors, valid numbers apply.
          if (!expr.left.questionDotToken && expr.left.name.text === "defaultMaxListeners") {
            const bi = L.builtinMemberOf(expr.left);
            if (bi && bi.module === "events" && bi.member === "defaultMaxListeners") {
              const loc = locOf(expr);
              const rhs = L.lowerExpr(expr.right);
              if (rhs.type.kind === "dyn" || rhs.kind === "unitLit" || L.dynConvertible(rhs.type)) {
                const dynVal: IrExpr =
                  rhs.type.kind === "dyn" ? rhs : { kind: "dynFrom", value: rhs, type: DYN, loc };
                return {
                  kind: "exprStmt",
                  expr: {
                    kind: "libCall",
                    fn: "emitter.setDefaultMaxChk",
                    args: [dynVal, { kind: "strLit", value: "defaultMaxListeners", type: STRING, loc }],
                    type: VOID,
                    loc,
                  },
                  loc,
                };
              }
            }
          }
          // `r._read = fn` / `w._write = fn` (and the other underscore
          // methods) on a runtime-stream-rooted receiver: Node's
          // own-property shadow of the prototype method — the runtime
          // callback slot swaps its closure (collection fences subclass
          // fields with these names, so no field target can split-brain).
          {
            const viaStream = lowerStreamUnderscoreAssign(L, expr);
            if (viaStream) return viaStream;
          }
          // `message.severity = v` over a UNION of classes/records that all
          // carry `severity` at one slot type: the write twin of the
          // shared-field read (unionDisc).
          {
            const unionWrite = lowerUnionFieldWrite(L, expr, expr.left);
            if (unionWrite) return unionWrite;
          }
          const target = L.fieldTarget(expr.left, true);
          if (target) {
            // The right-hand side is built at the WRITE type, which is the
            // setter's parameter for an accessor pair and the slot's one type
            // for everything else. A divergent pair (`get p(): T | undefined`
            // / `set p(v: T)`) takes the bare `T` here -- wrapping it into the
            // getter's union would hand the setter a tagged value it never
            // declared.
            const writeT = writeTypeOf(target);
            // THE PROPERTY-WRITE DESTINATION for recordKeyReadAtUndefinedArm: `message.detail = fields.D` stores an index-signature read into
            // a field that DECLARES the undefined arm (pg-protocol's ErrorResponse parser). An absent key stores undefined, as Node does,
            // instead of aborting the process; every later read of the field is a checked narrowing, so a stored undefined is never silent.
            if (
              writeT.kind === "union" && (ts.isPropertyAccessExpression(expr.right) || ts.isElementAccessExpression(expr.right)) &&
              expr.right.questionDotToken === undefined && probeLower(L, expr.right)?.kind === "recordKeyGet"
            ) {
              const raw = L.lowerExpr(expr.right);
              const armed = L.recordKeyReadAtUndefinedArm(raw, writeT);
              return L.fieldSetStmt(target, armed ?? L.coerceInto(expr.right, raw, writeT), locOf(expr), expr.left);
            }
            const value = L.lowerExprExpecting(expr.right, writeT);
            return L.fieldSetStmt(target, value, locOf(expr), expr.left);
          }
          // A write to an ABSTRACT property through an abstract-typed
          // receiver: the read fence's write twin (the declaration is
          // erased at runtime — no shared slot exists to write).
          if (abstractPropertyDeclOf(L, expr.left)) {
            L.unsupported(
              "SC1090",
              expr.left,
              `writing the abstract property '${expr.left.name.text}' through a '${L.checker.typeToString(L.typeOf(expr.left.expression))}'-typed receiver (abstract property declarations are erased at runtime, so no shared slot exists — type the receiver as the concrete class, or declare an abstract accessor pair instead)`,
            );
          }
          // Dot WRITE to an undeclared key of an index-signature shape:
          // the same deliberate fence as the dotted read, with the same
          // fix in the message (brackets are the index-signature form).
          const recvIr = L.mapTypeOf(L.typeOf(expr.left.expression));
          if (recvIr?.kind === "record") {
            const shape = L.shapes.get(recvIr.shapeId);
            if (shape?.indexValue && !shape.fields.some((f) => f.name === (expr.left as ts.PropertyAccessExpression).name.text)) {
              L.unsupported(
                "SC1090",
                expr.left,
                `dot writes to index-signature keys (spell it r["${expr.left.name.text}"] = v — brackets are the index-signature form)`,
              );
            }
          }
          // `err.code = 'ETIMEDOUT'` -- THE WRITE TWIN OF THE error.code
          // READ, and the one shape in the "assignment to non-variables"
          // family that is an unhandled case rather than a representation
          // wall.
          //
          // ScrError's third slot is ALREADY IN %Error's LAYOUT
          // (lower-classes' registerBuiltinErrorClasses: fields are
          // [name, message, %code]) and the runtime stamps it at every
          // fs/exec/system throw site. It is deliberately absent from the
          // class's `fields` MAP, and the reason given there is about the
          // READ: the slot is NULL when the property is absent, so `.code`
          // answers `string | undefined` through the error.code libCall and a
          // plain string field read would hand NULL to a string slot. A
          // WRITE has none of that hazard -- a string goes into a string
          // slot, and it is the very slot error.code reads back, so the two
          // views cannot disagree. Without this arm the write fell to
          // "assignment to non-variables" while `err.name = v` and
          // `err.message = v` -- the other two ScrError slots -- lowered,
          // which is the compiler disagreeing with itself about one struct.
          //
          // The precedent is in the tree and is the same slot from the
          // other side: lower-classes' `routesErrorCode` points a subclass's
          // own `code: string` DECLARATION at this inherited slot and writes
          // it through the ordinary field route, and its comment states why
          // that stays frontend-only -- "no backend, validator, IR or
          // runtime layout knows about it". The upcast below buys the same
          // here: a reinterpret to %Error, whose layout names the slot
          // `%code`, which is the name the C emitter's runtime-error-class
          // branch turns into ScrError's own member and which the LLVM
          // emitter resolves positionally (classFieldIndex, by name, over
          // the same flattened list).
          //
          // WHAT KEEPS FENCING, and each one is a real difference:
          //  - a routed SUBCLASS field: `fieldTarget` above already answered
          //    it, so this arm is never consulted for one;
          //  - %DOMException: its `.code` is the LEGACY NUMERIC code, in a
          //    slot beyond the ScrError prefix (error.domCode) -- a
          //    different property that happens to share a spelling;
          //  - a non-string RHS (`err.code = 42`, legal in Node): the slot is
          //    a ScrStr*, so the write keeps its fence rather than storing
          //    a coercion of a value Node would keep as a number;
          //  - `err?.code = v` -- not a write form at all.
          //
          // NOT CLAIMED: own-property ENUMERABILITY. Node's assignment
          // creates an enumerable own property that Object.keys and
          // JSON.stringify report; the slot does not model that. It is the
          // SAME slot the runtime already stamps on every fs error, so
          // whatever those answer today is what a written one answers --
          // this arm adds no new divergence class, it moves a statement out
          // of refusing and into the representation that was already there.
          if (!expr.left.questionDotToken && expr.left.name.text === "code") {
            const codeRecvT = L.mapTypeOf(L.typeOf(expr.left.expression));
            if (
              codeRecvT?.kind === "object" &&
              L.errorHierarchyClassOf(codeRecvT.className) &&
              !domExceptionRooted(L, codeRecvT.className)
            ) {
              const codeVal = L.lowerExpr(expr.right);
              if (codeVal.type.kind === "string") {
                return {
                  kind: "fieldSet",
                  obj: L.upcastTo(L.lowerExpr(expr.left.expression), "%Error"),
                  className: "%Error",
                  field: "%code",
                  value: codeVal,
                  loc: locOf(expr),
                };
              }
            }
          }

          // `module.exports.encodings = {…}` written from INSIDE a
          // function, to a member the file ALSO attaches at top level —
          // the WRITE TWIN of the CJS export-member READ, and the second
          // member of this family (after `err.code`) whose refusal is
          // about WHERE THE RECOGNIZER LOOKED rather than about any
          // representation.
          //
          // THE STORAGE ALREADY EXISTS AND IS ALREADY WRITTEN. A
          // top-level `module.exports.<n> = v` registers an export global
          // (collectGlobals) and assigns it; requirers read that global
          // through `require('./x').<n>`. lower-exprs' CJS export-member
          // READ arm answers from the same global ANYWHERE IN THE FILE —
          // it has no top-level restriction — and states the invariant
          // out loud: "the global IS the storage every `exports.Sub =`
          // statement assigns, so the read is Node's live member". That
          // same arm then excludes write positions with "write positions
          // belong to the export-assignment machinery", and the machinery
          // (cjsExportAssignmentOf) walks `sf.statements` ONLY. So a
          // nested write to a top-level-attached member fell through
          // every arm to "assignment to non-variables" while a nested
          // READ of that identical member lowered to the global two
          // hundred lines away. One storage, two answers — the same shape
          // of evidence the `err.code` arm won on, in a different
          // representation.
          //
          // THE SOUNDNESS ARGUMENT IS SYMMETRY, DELIBERATELY: this
          // resolves the global by the READ arm's own resolution, step
          // for step (the member symbol, the alias hop, globalsBySymbol).
          // Where the read answers from a global, the write assigns that
          // global; where the read finds none, this declines and the
          // fence stands. The two views therefore cannot disagree about
          // which storage the member is, whatever that resolution's own
          // imprecision turns out to be.
          //
          // WHAT KEEPS FENCING, and each is a real difference:
          //  - a member the file attaches ONLY from inside a function
          //    (iconv-lite's `skipDecodeWarning`, `supportsStreams`,
          //    `IconvLiteEncoderStream`): no top-level statement, so no
          //    global, so no storage — that is family B's genuine wall,
          //    and it keeps its fence here;
          //  - `module.exports[k] = v` with a runtime key — not this
          //    form at all;
          //  - `module.exports?.<n> = v` — not a write form.
          //
          // ORDER: a nested write runs when its function is CALLED, which
          // is exactly when Node performs it. A call during module init
          // (iconv-lite's top-level `enableStreamingAPI(streamModule)`)
          // assigns the global at that point; a later top-level statement
          // over the same member assigns it again, in source order. Node
          // answers the same sequence.
          {
            const cjsSf = expr.left.getSourceFile();
            const cjsMemberRecv =
              isModuleExportsAccess(expr.left.expression) ||
              (ts.isIdentifier(expr.left.expression) &&
                expr.left.expression.text === "exports" &&
                !L.resolveLocal(expr.left.expression) &&
                !L.globalOf(expr.left.expression));
            if (!expr.left.questionDotToken && isBareExportsAccess(L, expr.left) && isCjsJsFile(cjsSf)) {
              const recW = cjsExportRecordOf(L, cjsSf);
              if (recW !== null && cjsExportRecordField(recW, expr.left.name.text) !== undefined) {
                return cjsExportRecordWrite(L, recW, expr, expr.left.name.text);
              }
            }
            if (!expr.left.questionDotToken && cjsMemberRecv && isCjsJsFile(cjsSf)) {
              const memberSym =
                L.checker.getSymbolAtLocation(expr.left.name) ??
                L.cjsModuleExportSymbol(cjsSf, expr.left.name.text);
              const memberResolved =
                memberSym !== undefined && memberSym.flags & ts.SymbolFlags.Alias
                  ? L.checker.getAliasedSymbol(memberSym)
                  : memberSym;
              const memberGlobal =
                (memberSym ? L.globalsBySymbol.get(memberSym) : undefined) ??
                (memberResolved ? L.globalsBySymbol.get(memberResolved) : undefined);
              if (memberGlobal) {
                return {
                  kind: "assign",
                  localId: memberGlobal.id,
                  value: L.lowerExprExpecting(expr.right, memberGlobal.type),
                  loc: locOf(expr),
                };
              }
              // A member attached ONLY from inside function bodies (no symbol, no
              // top-level statement): the file's own bag of such members.
              if (cjsMemberOnlyInFunctions(L, memberSym)) {
                const loc = locOf(expr);
                const bag = cjsExportsBagOf(L, cjsSf);
                // The bag holds dyn values: a closure or a primitive is boxed
                // at the store (iconv-lite's `encodeStream = function ...`).
                const lowered = L.lowerExprExpecting(expr.right, DYN);
                const value = lowered.type.kind === "dyn" ? lowered : L.coerceInto(expr.right, lowered, DYN);
                if (value.type.kind === "dyn") {
                  const bagRef = (): IrExpr => ({ kind: "varRef", localId: bag, type: DYN, loc });
                  return {
                    kind: "block",
                    body: [
                      { kind: "assign", localId: bag, value: { kind: "libCall", fn: "cls.propsEnsure", args: [bagRef()], type: DYN, loc }, loc },
                      {
                        kind: "exprStmt",
                        expr: { kind: "libCall", fn: "dyn.keySet", args: [bagRef(), { kind: "strLit", value: expr.left.name.text, type: STRING, loc }, value], type: VOID, loc },
                        loc,
                      },
                    ],
                    loc,
                  };
                }
              }
            }
          }

          // `Codec.TAG = v` — an own property written onto a FUNCTION
          // value in a JS file. This is pbjs `--target static-module`'s
          // whole flat idiom, and its receiver is a function declaration
          // NESTED in a factory, so the expando rule (module globals,
          // top-level receivers only) declined above and every other
          // lowering has too: the next step is "assignment to
          // non-variables".
          //
          // The storage is the CLOSURE's own-property table, and the READ
          // half has answered from it since 23d5918 (lower-exprs' function
          // -value own-property arm boxes and dynKeyGets). What was
          // missing was only this half — and because both halves box the
          // SAME closure, they cannot disagree, which is the constraint
          // estado-propassign.md §5 measured when a write was routed to a
          // module global the reader could not reach.
          //
          // `name`/`length` deliberately keep the generic fence: the box
          // READS them (its static name and declared arity) but Node makes
          // them non-writable own properties, so a stored value would be a
          // wrong read afterwards. `prototype` and the Function.prototype
          // methods are the shared skip list's, for the read arm's reasons.
          if (
            !expr.left.questionDotToken &&
            fnOwnRoutableKey(expr.left.name.text) &&
            expr.left.name.text !== "name" && expr.left.name.text !== "length"
          ) {
            const boxed = fnOwnPropBox(L, expr.left.expression, locOf(expr.left.expression));
            if (boxed) {
              const loc = locOf(expr);
              const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr.left.name) };
              const value = L.lowerExprExpecting(expr.right, DYN);
              if (value.type.kind !== "dyn") {
                L.unsupported(
                  "SC1100",
                  expr.right,
                  `assigning '${L.fmt(value.type)}' values onto a function value's own properties`,
                );
              }
              fnOwnCounters.write++;
              fnOwnWhy("write", expr.left, expr.left.name.text);
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "dyn.keySet", args: [boxed, key, value], type: VOID, loc },
                loc,
              };
            }
          }
          // `x.k = v` where the class of `x` never declares `k`: a subclass
          // slot or the instance's run-time property table.
          {
            const expando = lowerUndeclaredMemberWrite(L, expr);
            if (expando) return expando;
          }
        }
        if (ts.isObjectLiteralExpression(expr.left) || ts.isArrayLiteralExpression(expr.left)) {
          // Destructuring assignment (chains included) whose SOURCE is an
          // island value: the ENGINE runs the pattern (JS-exact coercions
          // — RequireObjectCoercible on object patterns, the iterator
          // protocol on array patterns) and hands the extracted values
          // back for the compiled targets. Static sources fall through to
          // the general assignment lowering below.
          const viaIsland = lowerJsvalDestructuringChain(L, expr);
          if (viaIsland) return viaIsland;
          // Destructuring ASSIGNMENT to existing bindings:
          // `({ dir, port } = await discoverState());`, `[a, b = 0, ...rest] = t` —
          // the RHS evaluates once into a hidden temp, then each target
          // assigns in source order (the assignment twin of
          // lowerDestructuringDecl); lowerDestructuringAssignParts has the
          // full supported-forms contract.
          const parts = lowerDestructuringAssignParts(L, expr.left, expr.right, locOf(expr));
          return { kind: "block", body: parts.stmts, loc: locOf(expr) };
        }
        if (!ts.isIdentifier(expr.left)) {
          const viewWrite = lowerCastViewOverrideWrite(L, expr, locOf(expr));
          if (viewWrite !== null) return viewWrite;
          const own = ts.isPropertyAccessExpression(expr.left) ? handleExpando(L, expr.left) : null;
          if (own !== null) {
            const value = L.lowerExprExpecting(expr.right, DYN);
            if (value.type.kind === "dyn") {
              return { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.keySet", args: [own.recv, own.key, value], type: VOID, loc: locOf(expr) }, loc: locOf(expr) };
            }
          }
          L.unsupported("SC1090", expr.left, "assignment to non-variables");
        }
        const target = L.resolveWritable(expr.left);
        if (!target) L.rejectUnresolved(expr.left, `assignment to '${expr.left.text}' (not a writable local or module global)`);
        // THE ASSIGNMENT DESTINATION for recordKeyReadAtUndefinedArm
        // (keyedReadAtAssignSlot above): an index-signature read stored
        // into a slot that DECLARES the undefined arm, and whose every
        // read still sees that arm, answers a miss with undefined instead
        // of aborting the process. A property access is not an object
        // literal, an array literal or an arrow, so where the rung
        // declines the tail below IS lowerExprExpecting's own and the
        // emitted code is byte-for-byte what it was.
        if (
          target.type.kind === "union" &&
          (ts.isPropertyAccessExpression(expr.right) || ts.isElementAccessExpression(expr.right)) &&
          expr.right.questionDotToken === undefined
        ) {
          const raw = L.lowerExpr(expr.right);
          const armed = keyedReadAtAssignSlot(L, expr.left, raw, target.type);
          return {
            kind: "assign",
            localId: target.id,
            value: armed ?? L.coerceInto(expr.right, raw, target.type),
            loc: locOf(expr),
          };
        }
        const value = L.lowerExprExpecting(expr.right, target.type);
        return { kind: "assign", localId: target.id, value, loc: locOf(expr) };
      }
      if (opKind === ts.SyntaxKind.QuestionQuestionEqualsToken) {
        // `x ??= e` on a VARIABLE, statement position: desugar to
        // `x = x ?? e` (x read once, e lazy). For a plain variable JS's
        // assign-only-when-nullish is unobservable — the value written back
        // on the non-nullish path is the same box. Property targets keep a
        // distinct fence: accessors would make the always-write observable.
        if (!ts.isIdentifier(expr.left)) {
          const logical = lowerLogicalAssignStmt(L, expr, "??");
          if (logical !== null) return logical;
          L.unsupported(
            "SC1090",
            expr.left,
            "'??=' on non-variable targets (write it out: if (o.f === undefined) o.f = v)",
          );
        }
        const target = L.resolveWritable(expr.left);
        if (!target) L.rejectUnresolved(expr.left, `assignment to '${expr.left.text}' (not a writable local or module global)`);
        const loc = locOf(expr);
        if (target.type.kind === "dyn") {
          // An any/unknown variable CAN hold null or undefined at run time:
          // the static fold below would drop the store. Test the value at
          // run time and store only when it is nullish (rhs stays lazy).
          const logical = lowerLogicalAssignStmt(L, expr, "??");
          if (logical !== null) return logical;
        }
        if (target.type.kind !== "union") {
          // The checker says never nullish: JS neither evaluates e nor
          // assigns — the statement is a no-op (lowerNullishCoalesce's
          // trust-the-checker fold, statement form).
          return { kind: "block", body: [], loc };
        }
        const def = L.unions.get(target.type.unionId);
        if (!def) L.badType(expr.left, L.typeOf(expr.left));
        if (!def.arms.some(isUnitType)) return { kind: "block", body: [], loc };
        const read: IrExpr = { kind: "varRef", localId: target.id, type: target.type, loc: locOf(expr.left) };
        const right = L.lowerExprExpecting(expr.right, target.type);
        const value: IrExpr = { kind: "nullish", left: read, right, type: target.type, loc };
        return { kind: "assign", localId: target.id, value, loc };
      }
      const compound = COMPOUND_ASSIGN_OPS[opKind];
      if (compound !== undefined) {
        // `R.k op= e` over a live export object (cjs-live-exports.ts): the bag's read-modify-write.
        if (ts.isPropertyAccessExpression(expr.left)) {
          const liveCmp = liveCompoundStmtOf(L, expr.left, compound, expr.right, expr, locOf(expr));
          if (liveCmp !== null) return liveCmp;
        }
        // Desugar `x op= e` to `x = x op e` — reads x before e, like JS.
        if (ts.isElementAccessExpression(expr.left)) {
          // `this[kLimit] += v` — a declared symbol-keyed class field is
          // the dotted compound in element spelling; every other element
          // target keeps the fence.
          if (symbolFieldInfo(L, expr.left)) {
            return L.lowerFieldCompound(expr.left, compound, expr.right, locOf(expr));
          }
          {
            const elem = lowerElemCompound(L, expr, compound);
            if (elem) return elem;
          }
          L.unsupported(
            "SC1090",
            expr.left,
            "compound array-element assignment through this target (supported: a numeric array or typed array; a receiver that is an identifier, `this`, or a chain of plain data fields over them — an accessor link is refused because a getter would run twice; and an index that can be evaluated twice — a literal, an identifier, or arithmetic over those)",
          );
        }
        if (ts.isPropertyAccessExpression(expr.left)) {
          // `N.x += v` — the namespace-qualified spelling of a module-
          // global compound assign (nsWritableTarget resolves the member's
          // global; everything else keeps the field path). Expando
          // function members (`foo.count += 1`) are module globals too.
          if (!expr.left.questionDotToken) {
            const exT = expandoWritableTarget(L, expr.left);
            if (exT) return lowerCompoundToTarget(L, expr, compound, exT);
            const nsT = nsWritableTarget(L, expr.left);
            if (nsT) return lowerCompoundToTarget(L, expr, compound, nsT);
          }
          return L.lowerFieldCompound(expr.left, compound, expr.right, locOf(expr));
        }
        if (!ts.isIdentifier(expr.left)) {
          L.unsupported("SC1090", expr.left, "assignment to non-variables");
        }
        const target = L.resolveWritable(expr.left);
        if (!target) L.rejectUnresolved(expr.left, `assignment to '${expr.left.text}' (not a writable local or module global)`);
        return lowerCompoundToTarget(L, expr, compound, target);
      }
      if (
        opKind >= ts.SyntaxKind.FirstCompoundAssignment &&
        opKind <= ts.SyntaxKind.LastCompoundAssignment
      ) {
        // Everything else is covered above; what remains is &&= and ||=.
        const logicalOp = opKind === ts.SyntaxKind.BarBarEqualsToken ? "||" : "&&";
        const logical = lowerLogicalAssignStmt(L, expr, logicalOp);
        if (logical !== null) return logical;
        L.unsupported("SC1090", expr, "logical assignment (&&=, ||=) — write the if out");
      }
    }
    if (
      (ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)) &&
      (expr.operator === ts.SyntaxKind.PlusPlusToken ||
        expr.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      // Statement position only: pre/post distinction is unobservable, so
      // both desugar to `x = x ± 1`.
      if (
        ts.isPropertyAccessExpression(expr.operand) ||
        (ts.isElementAccessExpression(expr.operand) && symbolFieldInfo(L, expr.operand))
      ) {
        // `N.x++` — the namespace-qualified spelling of a module-global
        // increment (the member's global IS the variable); expando
        // function members (`foo.count++`) are module globals too.
        if (ts.isPropertyAccessExpression(expr.operand) && !expr.operand.questionDotToken) {
          // `R.k++` over a live export object (cjs-live-exports.ts): the bag's read-modify-write.
          const liveInc = liveCompoundStmtOf(L, expr.operand, expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-", null, expr, locOf(expr));
          if (liveInc !== null) return liveInc;
          const exT = expandoWritableTarget(L, expr.operand);
          if (exT) return lowerIncDecToTarget(L, expr, exT);
          const nsT = nsWritableTarget(L, expr.operand);
          if (nsT) return lowerIncDecToTarget(L, expr, nsT);
        }
        // `obj.f++` desugars through the compound-field path (`obj.f += 1`);
        // `this[kLimit]++` is the same desugar over the symbol-keyed slot.
        return L.lowerFieldCompound(
          expr.operand as ts.PropertyAccessExpression | ts.ElementAccessExpression,
          expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-",
          null,
          locOf(expr),
        );
      }
      if (ts.isElementAccessExpression(expr.operand)) {
        const elem = lowerElemCompoundGeneral(
          L, expr, expr.operand,
          expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-", null,
        );
        if (elem) return elem;
      }
      if (!ts.isIdentifier(expr.operand)) {
        L.unsupported("SC1090", expr.operand, "increment/decrement of non-variables");
      }
      const target = L.resolveWritable(expr.operand);
      if (!target) L.unsupported("SC1090", expr.operand, "increment/decrement of this target");
      return lowerIncDecToTarget(L, expr, target);
    }
    // A DISCARDED pure read/call over the standard-library globals: Node
    // evaluates it and throws the value away with zero observable effect,
    // so the statement lowers to nothing. Value positions keep every
    // fence — only the discard makes these exact.
    if (droppedPureStdlibStatement(L, expr)) {
      return { kind: "block", body: [], loc: locOf(expr) };
    }
    const value = L.lowerExpr(expr);
    // A bare unit-literal statement (`undefined;`): a pure no-op in JS,
    // and the IR has no bare-unit VALUE outside a union wrap — drop it
    // instead of tripping the validator's bare-unitLit rule.
    if (value.kind === "unitLit") return { kind: "block", body: [], loc: locOf(expr) };
    return { kind: "exprStmt", expr: value, loc: locOf(expr) };
  }

/** True for a statement-position expression whose evaluation cannot be
   * observed once the value is discarded:
   *   - a property/element READ (`?.` included) whose receiver IS a
   *     standard-library global (`Array.toString;`, `Array["toString"];`,
   *     `global.x;`) — builtin globals have no effectful getters, and an
   *     element key must itself be side-effect-free;
   *   - a CALL of a lowered PURE method on `Array.prototype` /
   *     `String.prototype` with side-effect-free arguments
   *     (`Array.prototype.slice(0, 1);` — slice over the shared EMPTY
   *     prototype array/string allocates a copy Node discards too).
   * The receiver must be the GLOBAL itself (name + provenance, via
   * stdlibGlobalNameOf) — user shadows and computed receivers keep their
   * ordinary lowerings and fences. */
  function droppedPureStdlibStatement(L: Lowerer, expr: ts.Expression): boolean {
    const strip = (e: ts.Expression): ts.Expression => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return e;
    };
    if (ts.isCallExpression(expr)) {
      const callee = strip(expr.expression);
      if (!ts.isPropertyAccessExpression(callee)) return false;
      if (!PURE_PROTOTYPE_METHODS.has(callee.name.text)) return false;
      const proto = strip(callee.expression);
      if (!ts.isPropertyAccessExpression(proto) || proto.name.text !== "prototype") return false;
      if (!isStdlibMember(L, proto) || !isStdlibMember(L, callee)) return false;
      const root = stdlibGlobalNameOf(L, strip(proto.expression));
      if (root !== "Array" && root !== "String") return false;
      return expr.arguments.every((a) => sideEffectFreeOptionValue(a));
    }
    if (ts.isPropertyAccessExpression(expr)) {
      return stdlibGlobalNameOf(L, strip(expr.expression)) !== null;
    }
    if (ts.isElementAccessExpression(expr)) {
      return (
        stdlibGlobalNameOf(L, strip(expr.expression)) !== null &&
        sideEffectFreeOptionValue(expr.argumentExpression)
      );
    }
    return false;
  }

/** The prototype-receiver methods the discard rule accepts: each is pure
   * (no receiver mutation, no user code — a fresh value from an empty
   * receiver) at every arity the lib declares. */
  const PURE_PROTOTYPE_METHODS: ReadonlySet<string> = new Set(["slice", "concat", "indexOf", "includes", "toString", "valueOf"]);

/** The shared tail of statement-position `x++` / `x--` over a resolved
   * variable/global target (pre/post is unobservable there): the
   * `x = x ± 1` desugar, serving the bare-identifier form and the
   * namespace-qualified spelling (`N.x++`). */
  /** A write target whose slot was widened to `T | undefined` (a `!`
   * binding): operate on the declared type and re-wrap. The read of the
   * unassigned state is JS's own: `undefined++` / `undefined += 1` is NaN
   * (the deferred-read default), and `undefined += "x"` concatenates the
   * string "undefined". Null for every other target. */
  function widenedNumericTarget(L: Lowerer, target: { id: string; type: IrType }, loc: SrcLoc, node: ts.Node):
    { read: IrExpr; plain: IrType; wrap: (e: IrExpr) => IrExpr } | null {
    if (target.type.kind !== "union" || L.armTag(target.type.unionId, UNDEFINED_T) < 0) return null;
    const plain = L.stripUndefinedArm(target.type);
    if (plain.kind !== "f64" && plain.kind !== "string") return null;
    const slot: IrExpr = { kind: "varRef", localId: target.id, type: target.type, loc };
    const helper = plain.kind === "f64" ? L.deferredReadHelper(target.type.unionId, plain, loc) : null;
    const read: IrExpr = plain.kind === "f64"
      ? (helper ? { kind: "call", callee: helper, args: [slot], type: plain, loc } : slot)
      : L.ensureString(slot, node);
    const tag = L.armTag(target.type.unionId, plain);
    const unionId = target.type.unionId;
    const wrapT = target.type;
    return {
      read,
      plain,
      wrap: (e) => ({ kind: "unionWrap", unionId, tag, value: e, type: wrapT, loc }),
    };
  }

  function lowerIncDecToTarget(L: Lowerer, expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
    target: { id: string; type: IrType },): IrStmt {
    const loc = locOf(expr);
    {
      const w = widenedNumericTarget(L, target, loc, expr.operand);
      if (w !== null && w.plain.kind === "f64") {
        const op0 = expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
        const computed0: IrExpr = {
          kind: "bin", op: op0, left: w.read, right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc,
        };
        return { kind: "assign", localId: target.id, value: w.wrap(computed0), loc };
      }
    }
    const op = expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
    // A JS-file union target that holds a number arm (`let id = start`, where
    // start is a `string | number` array-literal arm): `++`/`--` are ToNumeric
    // on the read, and the result is stored back as the number arm. Statement
    // position only (the caller desugars it), so pre/post is unobservable.
    if (
      target.type.kind === "union" &&
      isJsSourceFile(expr.getSourceFile()) &&
      L.armTag(target.type.unionId, F64) >= 0 &&
      L.dynConvertible(target.type)
    ) {
      const slot: IrExpr = { kind: "varRef", localId: target.id, type: target.type, loc };
      const boxed: IrExpr = { kind: "dynFrom", value: slot, type: DYN, loc };
      const read: IrExpr = { kind: "libCall", fn: "dyn.toNumber", args: [boxed], type: F64, loc };
      const computed: IrExpr = {
        kind: "bin", op, left: read, right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc,
      };
      const tag = L.armTag(target.type.unionId, F64);
      const value: IrExpr = {
        kind: "unionWrap", unionId: target.type.unionId, tag, value: computed, type: target.type, loc,
      };
      return { kind: "assign", localId: target.id, value, loc };
    }
    const readTarget: IrExpr = { kind: "varRef", localId: target.id, type: target.type, loc };
    // JS any-origin targets: `++`/`--` are ToNumeric on the READ — the
    // one increment form with no string arm at all (`x = '3'; x++` leaves
    // 4, not '31') — so the read runs the real ToNumber and the result
    // converts back into the dyn slot (the compound-assign stance).
    const dynTarget = target.type.kind === "dyn" && isJsSourceFile(expr.getSourceFile());
    if (target.type.kind !== "f64" && !dynTarget) {
      L.unsupported("SC1090", expr.operand, "increment/decrement of non-number targets");
    }
    if (dynTarget) tonumWhy(expr, "incdec");
    const computed: IrExpr = {
      kind: "bin",
      op,
      left: dynTarget
        ? { kind: "libCall", fn: "dyn.toNumber", args: [readTarget], type: F64, loc }
        : readTarget,
      right: { kind: "numLit", value: 1, type: F64, loc },
      type: F64,
      loc,
    };
    const value: IrExpr = dynTarget ? { kind: "dynFrom", value: computed, type: DYN, loc } : computed;
    return { kind: "assign", localId: target.id, value, loc };
  }

/** The shared tail of `x op= e` over a resolved variable/global target —
   * desugared to `x = x op e` (x read before e, like JS). Serves the bare-
   * identifier form and the namespace-qualified spelling (`N.x += v`),
   * whose target is the member's module global. */
    /** A RECEIVER expression that can be evaluated twice with the same result
   * and no effect in between -- the receiver half of repeatableIndexExpr's
   * rule, and written the same way because `lowerElemCompound` re-lowers
   * BOTH halves.
   *
   * A bare identifier and `this` were the whole set. A property-access chain
   * over them (`this.ivBuffer[4 + i] ^= x`) is just as repeatable PROVIDED
   * every link is a plain data field: a class or record field read runs no
   * user code, so doing it twice is indistinguishable from doing it once.
   *
   * An ACCESSOR link is exactly what this must refuse. `o.viaGetter[i] += 1`
   * would call the getter twice where JS calls it once, and if that getter
   * returns a fresh array each time the write lands on an object the program
   * has already thrown away -- a silent wrong answer, not a refusal. So each
   * link is resolved through fieldTarget and only the `class`/`record`
   * containers pass; `accessor`, `recordAccessor` and the index-signature
   * overflow container keep the fence. */
  function repeatableRecvExpr(L: Lowerer, e: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(e)) return repeatableRecvExpr(L, e.expression);
    if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (!ts.isPropertyAccessExpression(e)) return false;
    if (e.questionDotToken !== undefined) return false;
    if (!repeatableRecvExpr(L, e.expression)) return false;
    const t = L.fieldTarget(e);
    return t !== null && (t.container === "class" || t.container === "record");
  }

  /** An index expression that can be evaluated TWICE with the same result
   * and no effect in between: a literal, a plain identifier read, or
   * arithmetic over those. JS evaluates a compound target's receiver and
   * index exactly once, so re-lowering them is only faithful when they are
   * repeatable -- `a[i++] += v` and `a[next()] += v` must keep the fence,
   * not silently step twice. */
  function repeatableIndexExpr(e: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(e)) return repeatableIndexExpr(e.expression);
    if (ts.isNumericLiteral(e) || ts.isStringLiteral(e)) return true;
    // A bare identifier is a local/global READ -- no getter can run.
    if (ts.isIdentifier(e)) return true;
    if (ts.isPrefixUnaryExpression(e)) {
      return (
        (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken ||
          e.operator === ts.SyntaxKind.TildeToken) &&
        repeatableIndexExpr(e.operand)
      );
    }
    if (ts.isBinaryExpression(e)) {
      const OPS = new Set<number>([
        ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken,
        ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken, ts.SyntaxKind.AmpersandToken,
        ts.SyntaxKind.BarToken, ts.SyntaxKind.CaretToken, ts.SyntaxKind.LessThanLessThanToken,
        ts.SyntaxKind.GreaterThanGreaterThanToken, ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
      ]);
      return (
        OPS.has(e.operatorToken.kind) &&
        repeatableIndexExpr(e.left) && repeatableIndexExpr(e.right)
      );
    }
    return false;
  }

  /** `a[i] op= v` over an array of numbers or a typed array: read the
   * element, combine, write it back.
   *
   * Admitted only when the receiver and the index are both REPEATABLE,
   * because the read and the write each lower their own copy of both. The
   * receiver rule is repeatableRecvExpr: an identifier, `this`, or a chain
   * of plain data fields over them -- a field read runs no user code, so
   * doing it twice is indistinguishable from doing it once. An accessor
   * link keeps the fence, because a getter called twice where JS calls it
   * once is a silent wrong answer. Under that rule the double evaluation is
   * unobservable, which is the same bargain lowerFieldCompound strikes for
   * `o.f += v`. Anything else keeps the fence.
   *
   * Numeric elements only: the combined value is the f64 arithmetic the
   * variable path uses, and a typed array's store coerces it to the
   * element kind exactly as a plain `b[i] = v` would. */
  /** `o[k] op= v` / `o[k]++` over every other receiver (a string-keyed
   * record, an index-signature store, a checked-dynamic object, an array of
   * strings or dyn values): the element READ lowers as usual, the combined
   * value comes from compoundCombine (the variable path's operator rules),
   * and the ordinary element WRITE lowers with that value standing in for
   * its right-hand side (Lowerer.preLowered). `node` is the compound
   * expression (or the ++/-- node); `rhsNode` is its right operand, null for
   * ++/-- (the operand is 1). */
  function lowerElemCompoundGeneral(
    L: Lowerer, node: ts.Node, target: ts.ElementAccessExpression, compound: CompoundOp,
    rhsNode: ts.Expression | null,
  ): IrStmt | null {
    if (target.questionDotToken !== undefined) return null;
    const loc = locOf(node);
    // JS evaluates `o` and `k` ONCE, then reads `o[k]`, the right operand, combines and stores. A receiver
    // or index that is not repeatable is pinned into a hidden local ahead of the read (the same hoist
    // lowerElemValuePosition makes); a repeatable one is lowered again by the read and the write, which
    // is unobservable for a field chain.
    const stmts: IrStmt[] = [];
    const pinned: ts.Node[] = [];
    const hoist = (e: ts.Expression, name: string): void => {
      const ir = L.lowerExpr(e);
      const tmp = L.declareHiddenLocal(name, ir.type);
      stmts.push({ kind: "varDecl", localId: tmp.id, init: ir, loc });
      L.preLowered.set(e, { kind: "varRef", localId: tmp.id, type: ir.type, loc });
      pinned.push(e);
    };
    const key: ts.Node = rhsNode ?? node;
    try {
      if (!repeatableRecvExpr(L, target.expression)) hoist(target.expression, "%elRecv");
      if (!repeatableIndexExpr(target.argumentExpression)) hoist(target.argumentExpression, "%elIdx");
      const read0 = L.lowerExpr(target);
      // An index-signature read answers an ABSENT key with undefined in JS
      // (`c[k] += 1` stores NaN, `s[k] += "!"` stores "undefined!"); the typed
      // read has no undefined to answer with, so combine over the dyn-width
      // read and let the element write coerce the result into its slot.
      const wide = L.recordKeyReadAtSlotWidth(read0, DYN);
      const read = wide ?? read0;
      const rhs: IrExpr = rhsNode !== null ? L.lowerExpr(rhsNode) : { kind: "numLit", value: 1, type: F64, loc };
      const combined = compoundCombine(L, compound, read, rhs, read.type, node, target, rhsNode ?? target, loc);
      if (!combined) return null;
      const value = combined.toSlot(combined.natural);
      const fake = Object.create(node, {
        left: { value: target },
        right: { value: key },
      }) as ts.BinaryExpression;
      L.preLowered.set(key, value);
      pinned.push(key);
      const write = L.lowerElementWrite(fake);
      return stmts.length > 0 ? { kind: "block", body: [...stmts, write], loc } : write;
    } finally {
      for (const p of pinned) L.preLowered.delete(p);
    }
  }

  /** An ELEMENT write in VALUE position: `x = (o[k] = v)`, `(o[k] += v)`, `o[k]++` / `--o[k]` as an operand.
   * The statement path already knows how to read, combine and store each element target; all value position
   * adds is that the result is KEPT. The same bargain as lowerFieldCompoundValue: the receiver and the index
   * are evaluated once (a repeatable receiver / index is simply lowered again by the write, anything else is
   * hoisted into a hidden local and the write is pointed at it through Lowerer.preLowered), then the right-hand
   * side, then the store, and the expression answers JS's value -- the right-hand side for `=`, the combined
   * value for `op=`, the old (postfix) or new (prefix) NUMBER for `++`/`--`. Null leaves the fence to the caller. */
  export function lowerElemValuePosition(
    L: Lowerer,
    node: ts.BinaryExpression | ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  ): IrExpr | null {
    let target: ts.ElementAccessExpression;
    let compound: CompoundOp | null = null;
    let rhsNode: ts.Expression | null = null;
    let kind: "assign" | "compound" | "incdec";
    let prefix = false;
    if (ts.isBinaryExpression(node)) {
      if (!ts.isElementAccessExpression(node.left)) return null;
      target = node.left;
      rhsNode = node.right;
      const opKind = node.operatorToken.kind;
      if (opKind === ts.SyntaxKind.EqualsToken) {
        kind = "assign";
      } else {
        const c = COMPOUND_ASSIGN_OPS[opKind];
        if (c === undefined) return null;
        compound = c;
        kind = "compound";
      }
    } else {
      if (!ts.isElementAccessExpression(node.operand)) return null;
      target = node.operand;
      compound = node.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
      prefix = ts.isPrefixUnaryExpression(node);
      kind = "incdec";
    }
    if (target.questionDotToken !== undefined) return null;
    if (symbolFieldInfo(L, target)) return null;
    const loc = locOf(node);
    const stmts: IrStmt[] = [];
    const pinned: ts.Node[] = [];
    try {
      const hoist = (e: ts.Expression, name: string): void => {
        const ir = L.lowerExpr(e);
        if (isUnitType(ir.type)) throw new Error("unit");
        const tmp = L.declareHiddenLocal(name, ir.type);
        stmts.push({ kind: "varDecl", localId: tmp.id, init: ir, loc });
        L.preLowered.set(e, { kind: "varRef", localId: tmp.id, type: ir.type, loc });
        pinned.push(e);
      };
      try {
        if (!repeatableRecvExpr(L, target.expression)) hoist(target.expression, "%elRecv");
        if (!repeatableIndexExpr(target.argumentExpression)) hoist(target.argumentExpression, "%elIdx");
      } catch (e) {
        if (e instanceof Error && e.message === "unit") return null;
        throw e;
      }
      let write: IrStmt;
      let result: IrExpr;
      if (kind === "assign") {
        const rhs = L.lowerExpr(rhsNode!);
        if (isUnitType(rhs.type)) return null;
        const tmp = L.declareHiddenLocal("%setVal", rhs.type);
        stmts.push({ kind: "varDecl", localId: tmp.id, init: rhs, loc });
        const ref = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: rhs.type, loc });
        L.preLowered.set(rhsNode!, ref());
        pinned.push(rhsNode!);
        write = L.lowerElementWrite(node as ts.BinaryExpression);
        result = ref();
      } else {
        const read0 = L.lowerExpr(target);
        const wide = L.recordKeyReadAtSlotWidth(read0, DYN);
        const read = wide ?? read0;
        const key: ts.Node = rhsNode ?? node;
        let natural: IrExpr;
        let toSlot: (v: IrExpr) => IrExpr;
        let oldRef: (() => IrExpr) | null = null;
        if (kind === "incdec") {
          // ++/-- are ToNumeric, then +-1: the OLD value yielded by the postfix form is that number.
          let old: IrExpr;
          if (read.type.kind === "f64") {
            // ToNumeric of an element no index names is NaN, not undefined: the old value an increment yields is never the marked undefined.
            if (read.kind === "bytesIntrinsic" && read.method === "get") read.numeric = true;
            old = read;
          }
          else if (read.type.kind === "dyn") old = { kind: "libCall", fn: "dyn.toNumber", args: [read], type: F64, loc };
          else return null;
          const oldTmp = L.declareHiddenLocal("%elOld", F64);
          stmts.push({ kind: "varDecl", localId: oldTmp.id, init: old, loc });
          oldRef = (): IrExpr => ({ kind: "varRef", localId: oldTmp.id, type: F64, loc });
          const one: IrExpr = { kind: "numLit", value: 1, type: F64, loc };
          const combined = compoundCombine(L, compound!, oldRef(), one, read.type, node, target, target, loc);
          if (!combined) return null;
          natural = combined.natural;
          toSlot = combined.toSlot;
        } else {
          const rhs = L.lowerExpr(rhsNode!);
          const combined = compoundCombine(L, compound!, read, rhs, read.type, node, target, rhsNode!, loc);
          if (!combined) return null;
          natural = combined.natural;
          toSlot = combined.toSlot;
        }
        if (isUnitType(natural.type)) return null;
        const valTmp = L.declareHiddenLocal("%cmpVal", natural.type);
        stmts.push({ kind: "varDecl", localId: valTmp.id, init: natural, loc });
        const valRef = (): IrExpr => ({ kind: "varRef", localId: valTmp.id, type: natural.type, loc });
        const fake = Object.create(node, {
          left: { value: target },
          right: { value: key },
        }) as ts.BinaryExpression;
        L.preLowered.set(key, toSlot(valRef()));
        pinned.push(key);
        write = L.lowerElementWrite(fake);
        result = kind === "incdec" && !prefix ? oldRef!() : valRef();
      }
      if (!seqExprSafeStmt(write)) return null;
      return { kind: "seqExpr", stmts: [...stmts, write], result, type: result.type, loc };
    } finally {
      for (const p of pinned) L.preLowered.delete(p);
    }
  }

  /** `t op= e` for the logical operators (`||=`, `&&=`, `??=`) on a target that is not a plain local
   * (a field, a dyn field, an element) and on a local under `||=` / `&&=`, as a STATEMENT.
   *
   * JS: evaluate the target's object and key ONCE, read the target, test the read, and ONLY when the test
   * asks for it evaluate `e` and store. The desugar: pin an unrepeatable receiver / key into hidden locals
   * (the same pins the compound paths use), read the target into a hidden local, then `if (test(read)) <t = e>`
   * where `<t = e>` is the ordinary assignment lowering, so the store keeps every target rule (accessors,
   * dyn keyed stores, typed-array coercion) and its receiver/key come from the same pins. A test that can never
   * fire (`??=` on a type with no nullish arm) emits the read alone. Null leaves the caller's fence in place. */
  function lowerLogicalAssignStmt(L: Lowerer, expr: ts.BinaryExpression, op: "||" | "&&" | "??"): IrStmt | null {
    const loc = locOf(expr);
    const target = expr.left;
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      if (target.questionDotToken !== undefined) return null;
      if (target.expression.kind === ts.SyntaxKind.SuperKeyword) return null;
    }
    const stmts: IrStmt[] = [];
    const pinned: ts.Node[] = [];
    const hoist = (e: ts.Expression, name: string): void => {
      const ir = L.lowerExpr(e);
      if (isUnitType(ir.type)) throw new Error("unit");
      const tmp = L.declareHiddenLocal(name, ir.type);
      stmts.push({ kind: "varDecl", localId: tmp.id, init: ir, loc });
      L.preLowered.set(e, { kind: "varRef", localId: tmp.id, type: ir.type, loc });
      pinned.push(e);
    };
    try {
      if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
        if (!repeatableRecvExpr(L, target.expression)) hoist(target.expression, "%logRecv");
        if (ts.isElementAccessExpression(target) && !repeatableIndexExpr(target.argumentExpression)) {
          hoist(target.argumentExpression, "%logKey");
        }
      }
      const cur = L.lowerExpr(target);
      const curLocal = L.declareHiddenLocal("%logCur", cur.type);
      stmts.push({ kind: "varDecl", localId: curLocal.id, init: cur, loc });
      const curRef = (): IrExpr => ({ kind: "varRef", localId: curLocal.id, type: cur.type, loc });
      let cond: IrExpr | null;
      if (op === "??") {
        cond = nullishTestOf(L, cur.type, curRef, loc);
      } else {
        // ToBoolean: a dyn value asks the runtime kind test (toBool's operand is typed).
        // A bool is its own answer: toBool's operand is never one.
        const truthy: IrExpr = cur.type.kind === "bool"
          ? curRef()
          : cur.type.kind === "dyn"
            ? { kind: "dynTest", test: "truthy", value: curRef(), type: BOOL, loc }
            : { kind: "toBool", operand: curRef(), type: BOOL, loc };
        cond = op === "||" ? { kind: "unary", op: "!", operand: truthy, type: BOOL, loc } : truthy;
      }
      if (cond === null) return { kind: "block", body: stmts, loc };
      // The store: the plain `t = e` assignment, lowered through the statement path.
      const assignNode = Object.create(expr, {
        operatorToken: { value: Object.create(expr.operatorToken, { kind: { value: ts.SyntaxKind.EqualsToken } }) },
      }) as ts.BinaryExpression;
      const store = lowerExprStatement(L, assignNode);
      stmts.push({ kind: "if", cond, then: [store], else_: null, loc });
      return { kind: "block", body: stmts, loc };
    } catch (e) {
      if (e instanceof Error && e.message === "unit") return null;
      throw e;
    } finally {
      for (const p of pinned) L.preLowered.delete(p);
    }
  }

  /** The test `v == null` (undefined or null) on a value of type `t`, or null when no value of `t` can be
   * nullish (the checker's word, which decides `??=` statically: JS then never stores). */
  function nullishTestOf(L: Lowerer, t: IrType, ref: () => IrExpr, loc: SrcLoc): IrExpr | null {
    if (t.kind === "dyn") return { kind: "dynTest", test: "nullish", value: ref(), type: BOOL, loc };
    if (t.kind !== "union") return null;
    const def = L.unions.get(t.unionId);
    if (!def) return null;
    let out: IrExpr | null = null;
    for (const arm of def.arms) {
      if (!isUnitType(arm)) continue;
      const tag = L.armTag(t.unionId, arm);
      if (tag < 0) return null;
      const test: IrExpr = { kind: "unionIsTag", unionId: t.unionId, tag, negated: false, value: ref(), type: BOOL, loc };
      out = out === null ? test : { kind: "logical", op: "||", left: out, right: test, type: BOOL, loc };
    }
    return out;
  }

  function lowerElemCompound(L: Lowerer, expr: ts.BinaryExpression, compound: CompoundOp): IrStmt | null {
    const target = expr.left as ts.ElementAccessExpression;
    if (target.questionDotToken !== undefined) return null;
    const recvNode = target.expression;
    if (!repeatableRecvExpr(L, recvNode) || !repeatableIndexExpr(target.argumentExpression)) {
      return lowerElemCompoundGeneral(L, expr, target, compound, expr.right);
    }
    const recv = L.lowerExpr(recvNode);
    const numericArray = recv.type.kind === "array" && recv.type.elem.kind === "f64";
    // bytes<buf> is an ArrayBuffer: opaque, no elements to index.
    const typedArray = recv.type.kind === "bytes" && recv.type.elem !== "buf";
    if (!numericArray && !typedArray) return lowerElemCompoundGeneral(L, expr, target, compound, expr.right);
    const read = L.lowerExpr(target);
    const rhs = L.lowerExpr(expr.right);
    if (read.type.kind !== "f64" || rhs.type.kind !== "f64") return lowerElemCompoundGeneral(L, expr, target, compound, expr.right);
    const loc = locOf(expr);
    const value: IrExpr = { kind: "bin", op: compound, left: read, right: rhs, type: F64, loc };
    const index = L.lowerExpr(target.argumentExpression);
    return typedArray
      ? { kind: "bytesSet", arr: recv, index, value, loc }
      : { kind: "arraySet", arr: recv, index, value, loc };
  }
  function lowerCompoundToTarget(L: Lowerer, expr: ts.BinaryExpression, compound: CompoundOp,
    target: { id: string; type: IrType },): IrStmt {
    const loc = locOf(expr);
    const w = widenedNumericTarget(L, target, locOf(expr.left), expr.left);
    const read: IrExpr = w !== null ? w.read : { kind: "varRef", localId: target.id, type: target.type, loc: locOf(expr.left) };
    const rhs = L.lowerExpr(expr.right);
    // A union local whose flow type is its f64 arm (`numBits &= 63;` after
    // `numBits = numBits.toInt()`): combine as f64, store back into the arm.
    if (w === null && target.type.kind === "union" && rhs.type.kind === "f64") {
      const uw = unionNumericCompoundRead(L, target, expr.left, loc);
      if (uw !== null) {
        const uc = compoundCombine(L, compound, uw.read, rhs, F64, expr, expr.left, expr.right, loc);
        if (uc !== null) return { kind: "assign", localId: target.id, value: uw.wrap(uc.toSlot(uc.natural)), loc };
      }
    }
    const combined = compoundCombine(L, compound, read, rhs, w !== null ? w.plain : target.type, expr, expr.left, expr.right, loc);
    if (!combined) L.unsupported("SC1043", expr);
    const out = combined.toSlot(combined.natural);
    return { kind: "assign", localId: target.id, value: w !== null ? w.wrap(out) : out, loc };
  }

/** One destructuring-assignment pattern the island can run: empty object/
   * array patterns and flat identifier targets — shorthand `{ x }`,
   * renamed `{ a: x }`, FOLDED computed keys `{ [k]: x }` (2105's
   * static-fold rule: a pure key expression whose checker type spells one
   * property name — skipping its evaluation is exact), array elements
   * `[x, y]`. Answers the source FIELD key (object patterns) and the
   * target identifier per binding, in pattern order; null for any other
   * pattern form (defaults, rest, nesting, holes, non-identifier targets,
   * runtime-valued keys — the existing fences own those). */
  function islandRunnablePattern(
    L: Lowerer,
    pattern: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
  ): { kind: "object" | "array"; binds: { field: string | number; target: ts.Identifier; shorthand: ts.ShorthandPropertyAssignment | null }[] } | null {
    if (ts.isObjectLiteralExpression(pattern)) {
      const binds: { field: string | number; target: ts.Identifier; shorthand: ts.ShorthandPropertyAssignment | null }[] = [];
      for (const prop of pattern.properties) {
        if (ts.isShorthandPropertyAssignment(prop)) {
          if (prop.objectAssignmentInitializer) return null;
          // 7 types the shorthand's name as PropertyName; the grammar
          // allows nothing but an Identifier there (lowerShorthandValue).
          const name = prop.name as ts.Identifier;
          binds.push({ field: name.text, target: name, shorthand: prop });
        } else if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          ts.isIdentifier(prop.initializer)
        ) {
          binds.push({ field: prop.name.text, target: prop.initializer, shorthand: null });
        } else if (
          ts.isPropertyAssignment(prop) &&
          ts.isComputedPropertyName(prop.name) &&
          ts.isIdentifier(prop.initializer)
        ) {
          const key = L.foldedStringKeyOf(prop.name.expression);
          if (key === null) return null;
          binds.push({ field: key, target: prop.initializer, shorthand: null });
        } else {
          return null;
        }
      }
      return { kind: "object", binds };
    }
    const binds: { field: string | number; target: ts.Identifier; shorthand: null }[] = [];
    for (let i = 0; i < pattern.elements.length; i++) {
      const el = pattern.elements[i]!;
      if (!ts.isIdentifier(el)) return null; // holes, spreads, nesting
      binds.push({ field: i, target: el, shorthand: null });
    }
    return { kind: "array", binds };
  }

/** `({} = {x, y} = a);` — destructuring assignment (chains included) from
   * an ISLAND source, statement position (--dynamic). The ENGINE runs each
   * pattern over the source value — a synthesized
   * `new Function("v", "\"use strict\"; var __0…; (<pattern> = v); return [__0…]")`
   * — so the coercions are JS-exact: object patterns RequireObjectCoercible
   * (destructuring undefined throws Node's TypeError), array patterns run
   * the real iterator protocol (empty patterns get-and-close). The
   * extracted values come back as an engine array and assign the compiled
   * targets in pattern order, inner assignment first (JS's right-
   * associativity). Null when the innermost source is not jsval-typed or
   * any pattern is outside the island-runnable set — the existing
   * record-source path and fences own those. */
  function lowerJsvalDestructuringChain(L: Lowerer, expr: ts.BinaryExpression): IrStmt | null {
    if (!L.dynamic) return null;
    const strip = (e: ts.Expression): ts.Expression => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return e;
    };
    const patterns: (ts.ObjectLiteralExpression | ts.ArrayLiteralExpression)[] = [];
    let node: ts.Expression = expr;
    for (;;) {
      const s = strip(node);
      if (
        ts.isBinaryExpression(s) &&
        s.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isObjectLiteralExpression(strip(s.left)) || ts.isArrayLiteralExpression(strip(s.left)))
      ) {
        patterns.push(strip(s.left) as ts.ObjectLiteralExpression | ts.ArrayLiteralExpression);
        node = s.right;
      } else {
        break;
      }
    }
    if (patterns.length === 0) return null;
    // A single pattern over a PLAIN-VARIABLE island source takes the
    // general assignment lowering below, whose island arm throws V8's
    // exact destructure TypeErrors — the spelling embeds the source
    // text, which only a plain variable survives (corpus 2074). Chains
    // and non-variable sources ride the engine here (corpus 2054); the
    // general path fences those with SC1031.
    if (patterns.length === 1 && ts.isIdentifier(strip(node))) return null;
    const shapes: NonNullable<ReturnType<typeof islandRunnablePattern>>[] = [];
    for (const p of patterns) {
      const s = islandRunnablePattern(L, p);
      if (!s) return null;
      shapes.push(s);
    }
    // Checker-type gate BEFORE lowering the source (a declined claim must
    // not leave a discarded lowering behind): only island sources ride
    // the engine; record/array sources keep their existing paths.
    if (L.mapTypeOf(L.typeOf(node))?.kind !== "jsval") return null;
    const source = L.lowerExpr(node);
    if (source.type.kind !== "jsval") return null;
    const loc = locOf(expr);
    const tmp = L.declareHiddenLocal("%dsrc", JSVAL);
    const out: IrStmt[] = [{ kind: "varDecl", localId: tmp.id, init: source, loc }];
    const srcRef = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: JSVAL, loc });
    // Inner pattern first: `A = B = v` runs B's destructure before A's.
    for (let p = patterns.length - 1; p >= 0; p--) {
      const shape = shapes[p]!;
      const temps = shape.binds.map((_, i) => `__${i}`);
      const patternSrc =
        shape.kind === "object"
          ? `({${shape.binds.map((b, i) => `[${JSON.stringify(String(b.field))}]: __${i}`).join(",")}} = v)`
          : `([${temps.join(",")}] = v)`;
      const body =
        `"use strict";` +
        (temps.length > 0 ? `var ${temps.join(",")};` : "") +
        `${patternSrc};return [${temps.join(",")}];`;
      const helper: IrExpr = {
        kind: "jsOp",
        op: "construct",
        args: [
          { kind: "jsOp", op: "globalGet", name: "Function", args: [], type: JSVAL, loc },
          { kind: "jsMarshal", value: { kind: "strLit", value: "v", type: STRING, loc }, type: JSVAL, loc },
          { kind: "jsMarshal", value: { kind: "strLit", value: body, type: STRING, loc }, type: JSVAL, loc },
        ],
        type: JSVAL,
        loc,
      };
      const run: IrExpr = { kind: "jsOp", op: "callFn", args: [helper, srcRef()], type: JSVAL, loc };
      if (shape.binds.length === 0) {
        out.push({ kind: "exprStmt", expr: run, loc });
        continue;
      }
      const res = L.declareHiddenLocal("%dres", JSVAL);
      out.push({ kind: "varDecl", localId: res.id, init: run, loc });
      shape.binds.forEach((b, i) => {
        // Shorthand names resolve to the PROPERTY symbol at their
        // location; the VALUE symbol comes from the checker's shorthand
        // query (lowerDestructuringAssign's rule).
        let target: { id: string; type: IrType } | null;
        if (b.shorthand) {
          const valueSymbol = L.checker.getShorthandAssignmentValueSymbol(b.shorthand) ?? null;
          const local = valueSymbol ? L.resolveKey(valueSymbol, b.target) : null;
          const g = valueSymbol ? L.globalsBySymbol.get(valueSymbol) : undefined;
          target = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
        } else {
          target = L.resolveWritable(b.target);
        }
        if (!target) {
          L.rejectUnresolved(b.target, `assignment to '${b.target.text}' (not a writable local or module global)`);
        }
        const read: IrExpr = {
          kind: "jsOp",
          op: "getIdx",
          args: [
            { kind: "varRef", localId: res.id, type: JSVAL, loc },
            { kind: "jsMarshal", value: { kind: "numLit", value: i, type: F64, loc }, type: JSVAL, loc },
          ],
          type: JSVAL,
          loc,
        };
        out.push({
          kind: "assign",
          localId: target.id,
          value: L.coerceInto(b.target, read, target.type),
          loc,
        });
      });
    }
    return { kind: "block", body: out, loc };
  }

/** `({ a, b: x } = e);`, `[a, b = 0, ...rest] = xs;` — destructuring
   * assignment to EXISTING writable bindings, statement position, from a
   * PRE-LOWERED source: for-of expression heads hand the per-iteration
   * element in directly (no RHS expression exists there, so
   * checked-dynamic sources fence — V8's TypeError spells the source
   * text). Plain assignment statements ride
   * lowerDestructuringAssignParts, which keeps the RHS expression for
   * that spelling. */
  export function lowerDestructuringAssign(L: Lowerer, target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
    init: IrExpr,
    blame: ts.Node,
    loc: SrcLoc,): IrStmt {
    const parts = destructuringAssignInto(L, target, init, null, blame, loc);
    return { kind: "block", body: parts.stmts, loc };
  }

/** V8's spelling of a destructuring RHS in its TypeError message
   * ("Cannot destructure 'a' as it is undefined.") — plain identifiers
   * spell their name (parens unwrap); everything else is V8's
   * CallPrinter reconstruction, which is not reproduced — null keeps a
   * fence at the caller. */
  function destrSpellingOf(rhs: ts.Expression): string | null {
    let e = rhs;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : null;
  }

/** Destructuring ASSIGNMENT (existing bindings — the declaration twin is
   * lowerDestructuringDecl): the RHS evaluates ONCE into a hidden temp,
   * each target assigns in source order, and the parts' VALUE is the
   * temp — JS's assignment-expression value is the RHS value, so the same
   * parts serve statement position (block) and expression position
   * (seqExpr). Object patterns cover shorthand/renamed identifier targets
   * over record sources and checked-dynamic sources (keyed reads behind
   * V8's exact RequireObjectCoercible TypeError); array patterns cover
   * identifier targets with optional defaults over arrays, tuples, and
   * checked-dynamic sources (dynIterN's GetIterator semantics), elisions,
   * a sole leading rest whose operand is itself an array pattern
   * (`[...[a, b = 0]] = t` consumes the same elements as the inner
   * pattern alone), and the EMPTY patterns (`({} = e)` requires object-
   * coercibility, `[] = e` requires iterability — both pure for sources
   * whose static type already proves it). Object patterns over record
   * sources take defaults (`{ x = 1 }` — the undefined-arm test against
   * the TARGET's own type) and rest (`{ ...bar }` — the unconsumed fields
   * pack into a fresh record, JS's CopyDataProperties stance); array
   * patterns take defaults everywhere (arrays carry the bounds test JS's
   * past-the-end undefined demands) and rest packing the tail fresh
   * (array slices, tuple tails). Nesting, computed keys, and member
   * targets keep fences. */
  export function lowerDestructuringAssignParts(L: Lowerer, target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
    rhs: ts.Expression,
    loc: SrcLoc,
    asValue = false,): { stmts: IrStmt[]; value: IrExpr } {
    return destructuringAssignInto(L, target, L.lowerExpr(rhs), rhs, rhs, loc, asValue);
  }

/** The shared assignment-destructuring core: `init` is the once-lowered
   * source, `rhs` its source EXPRESSION when one exists (null for
   * pre-lowered sources — for-of expression heads — where V8's
   * source-spelling TypeError machinery cannot apply), `blame` the node
   * fences point at. */
  function destructuringAssignInto(L: Lowerer, target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
    init: IrExpr,
    rhs: ts.Expression | null,
    blame: ts.Node,
    loc: SrcLoc,
    asValue = false,): { stmts: IrStmt[]; value: IrExpr } {
    // IR-string sources in JS files split two ways the carrier type
    // cannot: a STDLIB GLOBAL (`({ subtle } = globalThis.crypto)`) — the
    // declaration path binds member identity tokens into FRESH bindings,
    // but assignment targets carry their own checker-typed slots no token
    // can honestly inhabit — and a LEAKED token (a local that adopted a
    // global's carrier type), where the string lowerings below would read
    // the carrier itself. Both keep fences naming the truth; empty
    // patterns stay pure (RequireObjectCoercible/GetIterator hold for
    // globals and strings alike).
    {
      const patternEmpty = ts.isObjectLiteralExpression(target)
        ? target.properties.length === 0
        : target.elements.length === 0;
      if (!patternEmpty && rhs !== null && isJsSourceFile(rhs.getSourceFile())) {
        const globalName = stdlibGlobalNameOf(L, rhs);
        if (globalName !== null) {
          L.unsupported(
            "SC1031",
            blame,
            `destructuring assignment from the builtin global '${globalName}' (bind the members with a const destructuring declaration instead)`,
          );
        }
        if (init.type.kind === "string" && !checkerStringSource(L, rhs)) {
          L.unsupported(
            "SC1031",
            blame,
            ts.isArrayLiteralExpression(target)
              ? `array destructuring assignment from non-array values (the source is '${L.checker.typeToString(L.typeOf(rhs))}'-typed)`
              : `destructuring assignment from non-record values (the source is '${L.checker.typeToString(L.typeOf(rhs))}'-typed)`,
          );
        }
      }
    }
    const tmp = L.declareHiddenLocal("%destr", init.type);
    const out: IrStmt[] = [{ kind: "varDecl", localId: tmp.id, init, loc }];
    const tmpRef = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: init.type, loc });
    const value = tmpRef();
    // An `any` source (or a nested pattern of one) takes the dynamic engine: nesting, computed keys, defaults, rest, member targets.
    if (init.type.kind === "dyn" && (rhs === null || isJsSourceFile(rhs.getSourceFile()) || (L.typeOf(rhs).flags & ts.TypeFlags.Any) !== 0)) {
      // Node names the source of an object pattern; an array assignment reports the value's own kind (no source text).
      const text = rhs === null ? null : dynSourceSpelling(rhs);
      lowerDynPattern(L, target, tmpRef, false, out, text === null ? { kind: "value" } : { kind: "spelled", text }, "", asValue);
      return { stmts: out, value };
    }
    if (ts.isArrayLiteralExpression(target)) {
      lowerArrayAssignInto(L, out, target, tmpRef, blame, loc);
      return { stmts: out, value };
    }
    if (init.type.kind === "dyn" || init.type.kind === "jsval") {
      // Checked-dynamic and island sources: RequireObjectCoercible with
      // V8's exact destructuring TypeError (it names the SOURCE and, for
      // non-empty patterns, the first property), then keyed reads — GetV
      // answers undefined for absent members and primitive receivers
      // alike (the engine's own property semantics on the island side).
      // An RHS that is ITSELF a destructuring assignment (`({} = {x} = a)`)
      // already proved the value coercible — its own pattern threw first
      // if it wasn't — so the outer check is dead code and needs no
      // spelling.
      let rhsInner = rhs;
      while (rhsInner !== null && ts.isParenthesizedExpression(rhsInner)) rhsInner = rhsInner.expression;
      const checkedByInner =
        rhsInner !== null &&
        ts.isBinaryExpression(rhsInner) &&
        rhsInner.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isObjectLiteralExpression(rhsInner.left) || ts.isArrayLiteralExpression(rhsInner.left));
      if (!checkedByInner) {
        const spelling = rhs === null ? null : destrSpellingOf(rhs);
        if (spelling === null) {
          L.unsupported(
            "SC1031",
            blame,
            "destructuring assignment from a checked-dynamic source that is not a plain variable (V8's TypeError spells the source expression — assign it to a variable first)",
          );
        }
        let firstProp: string | undefined;
        const p0 = target.properties[0];
        if (p0 !== undefined) {
          if (ts.isShorthandPropertyAssignment(p0)) firstProp = (p0.name as ts.Identifier).text;
          else if (ts.isPropertyAssignment(p0)) {
            const n = p0.name;
            if (ts.isIdentifier(n)) firstProp = n.text;
            // computed first keys take V8's bare (source-only) message form
          }
        }
        out.push({
          kind: "exprStmt",
          expr: { kind: "dynDestrCheck", value: tmpRef(), spelling, ...(firstProp !== undefined ? { firstProp } : {}), type: init.type, loc },
          loc,
        });
      }
      for (const prop of target.properties) {
        const piece = destructAssignPiece(L, prop, init.type.kind === "jsval");
        const read: IrExpr =
          piece.keyExpr !== undefined
            ? { kind: "jsOp", op: "getIdx", args: [tmpRef(), L.jsvalIn(L.lowerExpr(piece.keyExpr), piece.keyExpr)], type: JSVAL, loc: locOf(prop) }
            : init.type.kind === "jsval"
              ? { kind: "jsOp", op: "getProp", name: piece.field, args: [tmpRef()], type: JSVAL, loc: locOf(prop) }
              : {
                  kind: "dynKeyGet",
                  key: { kind: "strLit", value: piece.field, type: STRING, loc: locOf(prop) },
                  value: tmpRef(),
                  type: DYN,
                  loc: locOf(prop),
                };
        out.push({
          kind: "assign",
          localId: piece.target.id,
          value: L.coerceInto(prop, read, piece.target.type),
          loc: locOf(prop),
        });
      }
      return { stmts: out, value };
    }
    if (target.properties.length === 0) {
      // `({} = e)`: RequireObjectCoercible and nothing else. A source the
      // type system already proves non-nullish is a pure no-op past the
      // RHS's own evaluation; possibly-nullish unions would throw in JS
      // and keep a fence.
      if (init.type.kind === "union" && (L.unions.get(init.type.unionId)?.arms.some(isUnitType) ?? true)) {
        L.unsupported("SC1031", blame, "empty-pattern destructuring from a possibly-nullish source (JS throws TypeError when it is null/undefined at runtime — narrow first)");
      }
      return { stmts: out, value };
    }
    // A CLASS-INSTANCE source (`({ a, b } = inst)`): the declaration
    // path's desugar in assignment position — one member read per
    // element, left to right (declared fields read their slots, accessor
    // properties call their getters through the same fieldGetExpr
    // dispatch), defaults against the TARGET's own type, rest packing
    // the remaining instance fields (classInstanceRestValue). Methods
    // and names no class on the chain declares keep the declaration
    // path's named fences.
    if (init.type.kind === "object") {
      const objT = init.type;
      if (!L.classes.get(objT.className)) L.flushDeferredClass(objT.className);
      const info = L.classes.get(objT.className);
      if (info) {
        for (const prop of target.properties) {
          const propLoc = locOf(prop);
          if (ts.isSpreadAssignment(prop)) {
            let restTo: ts.Expression = prop.expression;
            while (ts.isParenthesizedExpression(restTo)) restTo = restTo.expression;
            const consumed = new Set<string>();
            for (const p of target.properties) {
              if (ts.isShorthandPropertyAssignment(p)) consumed.add((p.name as ts.Identifier).text);
              else if (ts.isPropertyAssignment(p)) {
                const n = patternKeyNameOf(L, p.name);
                if (n !== null) consumed.add(n);
              }
            }
            if (!ts.isIdentifier(restTo)) {
              lowerAssignTargetInto(L, out, restTo, prop, null, (targetT) =>
                classInstanceRestValue(L, prop, tmpRef, objT, info, consumed, targetT));
              continue;
            }
            const targetBinding = L.resolveWritable(restTo);
            if (!targetBinding) {
              L.rejectUnresolved(restTo, `assignment to '${restTo.text}' (not a writable local or module global)`);
            }
            const packed = classInstanceRestValue(L, prop, tmpRef, objT, info, consumed, targetBinding.type);
            out.push({ kind: "assign", localId: targetBinding.id, value: L.coerceInto(prop, packed, targetBinding.type), loc: propLoc });
            continue;
          }
          let fieldName: string;
          let bindTo: ts.Expression;
          let dfltInit: ts.Expression | null = null;
          if (ts.isShorthandPropertyAssignment(prop)) {
            fieldName = (prop.name as ts.Identifier).text;
            bindTo = prop.name as ts.Identifier;
            dfltInit = prop.objectAssignmentInitializer ?? null;
          } else if (ts.isPropertyAssignment(prop)) {
            const folded = patternKeyNameOf(L, prop.name);
            if (folded === null) {
              L.unsupported("SC1031", prop, "destructuring assignment with computed keys that do not fold to one property name");
            }
            fieldName = folded;
            bindTo = prop.initializer;
            if (ts.isBinaryExpression(bindTo) && bindTo.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
              dfltInit = bindTo.right;
              bindTo = bindTo.left;
            }
          } else {
            L.unsupported("SC1031", prop, "destructuring assignment with getter/setter or method properties");
          }
          const dflt = dfltInit;
          const readOf = (targetT: IrType | null): IrExpr => {
            const fieldType = info.fields.get(fieldName);
            const getF = fieldType === undefined ? L.findMethodOn(info, `get:${fieldName}`) : null;
            const setF = fieldType === undefined ? L.findMethodOn(info, `set:${fieldName}`) : null;
            let v: IrExpr;
            if (fieldType !== undefined) {
              v = L.fieldGetExpr({ container: "class", obj: tmpRef(), className: objT.className, field: fieldName, fieldType }, propLoc, prop);
            } else if (getF || setF) {
              v = L.fieldGetExpr(
                { container: "accessor", obj: tmpRef(), className: objT.className, field: fieldName, fieldType: getF ? getF.sig.ret : setF!.sig.params[0]!.type },
                propLoc,
                prop,
              );
              // A defaulted getter result temps first — the default's
              // ternary mentions its operand twice, and JS calls the
              // getter once per element.
              if (dflt && targetT) {
                const got = L.declareHiddenLocal("%dget", v.type);
                out.push({ kind: "varDecl", localId: got.id, init: v, loc: propLoc });
                v = { kind: "varRef", localId: got.id, type: v.type, loc: propLoc };
              }
            } else if (fieldName === "stack" && L.errorHierarchyClassOf(objT.className)) {
              v = { kind: "libCall", fn: "error.stack", args: [L.upcastTo(tmpRef(), "%Error")], type: STRING, loc: propLoc };
            } else {
              L.unsupported(
                "SC1031",
                prop,
                L.findMethodOn(info, fieldName)
                  ? `destructuring the method '${fieldName}' (a detached method loses its receiver — call it through the instance)`
                  : `destructuring the property '${fieldName}' the class '${info.def.jsName ?? info.def.name}' does not declare`,
              );
            }
            if (dflt && targetT) v = undefArmDefault(L, prop, dflt, v, targetT);
            return v;
          };
          while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
          if (!ts.isIdentifier(bindTo)) {
            lowerAssignTargetInto(L, out, bindTo, prop, dfltInit, readOf);
            continue;
          }
          let targetBinding: { id: string; type: IrType } | null;
          if (ts.isShorthandPropertyAssignment(prop)) {
            const valueSymbol = L.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
            const local = valueSymbol ? L.resolveKey(valueSymbol, bindTo) : null;
            const g = valueSymbol ? L.globalsBySymbol.get(valueSymbol) : undefined;
            targetBinding = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
          } else {
            targetBinding = L.resolveWritable(bindTo);
          }
          if (!targetBinding) {
            L.rejectUnresolved(bindTo, `assignment to '${bindTo.text}' (not a writable local or module global)`);
          }
          out.push({
            kind: "assign",
            localId: targetBinding.id,
            value: L.coerceInto(prop, readOf(targetBinding.type), targetBinding.type),
            loc: propLoc,
          });
        }
        return { stmts: out, value };
      }
    }
    // A STRING source under an object ASSIGNMENT pattern (`({ length: n }
    // = s)`): the declaration path's wrapper rule in assignment position —
    // `length` is the wrapper's one own data property (the strLen
    // intrinsic; a default is dead code — length always exists and is
    // never undefined, so JS never evaluates it either); identifier,
    // property, and element targets ride the shared target plumbing.
    // Methods, unknown names, computed keys, spreads, and accessor
    // properties keep the declaration path's named fences. Callers vetted
    // the source as a checker-typed string.
    if (init.type.kind === "string") {
      for (const prop of target.properties) {
        const propLoc = locOf(prop);
        if (ts.isSpreadAssignment(prop)) {
          L.unsupported(
            "SC1031",
            prop,
            "rest bindings over string sources (JS packs the wrapper's per-code-unit indices — split with [...s] instead)",
          );
        }
        let fieldName: string;
        let bindTo: ts.Expression;
        if (ts.isShorthandPropertyAssignment(prop)) {
          fieldName = (prop.name as ts.Identifier).text;
          bindTo = prop.name as ts.Identifier;
        } else if (ts.isPropertyAssignment(prop)) {
          const folded = patternKeyNameOf(L, prop.name);
          if (folded === null) {
            L.unsupported("SC1031", prop, "destructuring assignment with computed keys that do not fold to one property name");
          }
          fieldName = folded;
          bindTo = prop.initializer;
          // `({ length: n = 3 } = s)`: the default is dead (length always
          // exists) — strip it, exactly the evaluation JS skips.
          if (ts.isBinaryExpression(bindTo) && bindTo.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            bindTo = bindTo.left;
          }
        } else {
          L.unsupported("SC1031", prop, "destructuring assignment with getter/setter or method properties");
        }
        if (fieldName !== "length") {
          L.unsupported(
            "SC1031",
            prop,
            Object.hasOwn(STR_METHODS, fieldName)
              ? `destructuring the method '${fieldName}' of a string (a detached method loses its receiver — call it through the value)`
              : `destructuring the property '${fieldName}' strings do not carry as data ('length' is the one own data property)`,
          );
        }
        const readOf = (): IrExpr =>
          ({ kind: "strIntrinsic", method: "length", receiver: tmpRef(), args: [], type: F64, loc: propLoc });
        while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
        if (!ts.isIdentifier(bindTo)) {
          lowerAssignTargetInto(L, out, bindTo, prop, null, readOf);
          continue;
        }
        let targetBinding: { id: string; type: IrType } | null;
        if (ts.isShorthandPropertyAssignment(prop)) {
          const valueSymbol = L.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
          const local = valueSymbol ? L.resolveKey(valueSymbol, bindTo) : null;
          const g = valueSymbol ? L.globalsBySymbol.get(valueSymbol) : undefined;
          targetBinding = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
        } else {
          targetBinding = L.resolveWritable(bindTo);
        }
        if (!targetBinding) {
          L.rejectUnresolved(bindTo, `assignment to '${bindTo.text}' (not a writable local or module global)`);
        }
        out.push({
          kind: "assign",
          localId: targetBinding.id,
          value: L.coerceInto(prop, readOf(), targetBinding.type),
          loc: propLoc,
        });
      }
      return { stmts: out, value };
    }
    if (init.type.kind !== "record") {
      L.unsupported(
        "SC1031",
        blame,
        init.type.kind === "object"
          ? "destructuring assignment from class instances (read the fields directly — accessors make the desugar observable)"
          : `destructuring assignment from non-record values (the source is ${init.type.kind}-typed)`,
      );
    }
    const srcType = init.type;
    const shape = L.shapes.get(srcType.shapeId);
    if (!shape) throw new Error(`lowerer bug: destructuring unknown shape ${srcType.shapeId}`);
    for (const prop of target.properties) {
      // Shorthand `{ a }` assigns local a from field a; `{ a: x }` assigns
      // x from field a (a PropertyAssignment whose initializer is the
      // target — JS reuses the literal syntax with inverted roles).
      let fieldName: string;
      let bindTo: ts.Expression;
      let dfltInit: ts.Expression | null = null;
      if (ts.isSpreadAssignment(prop)) {
        // `{ a, ...bar }`: the fields no OTHER property consumed pack into
        // a fresh record (JS's CopyDataProperties makes a fresh object of
        // copied values too), then assign like any record value.
        let restTo: ts.Expression = prop.expression;
        while (ts.isParenthesizedExpression(restTo)) restTo = restTo.expression;
        if (shape.indexValue) {
          L.unsupported("SC1031", prop, "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)");
        }
        const consumed = new Set<string>();
        for (const p of target.properties) {
          if (ts.isShorthandPropertyAssignment(p)) consumed.add((p.name as ts.Identifier).text);
          else if (ts.isPropertyAssignment(p)) {
            const n = patternKeyNameOf(L, p.name);
            if (n !== null) consumed.add(n);
          }
        }
        const remaining = shape.fields.filter((f) => !consumed.has(f.name));
        // The rest shape's order is DERIVED from the source's, right here.
        // Re-picking the source afterwards would leave the two disagreeing.
        L.noteEnumOrderBake(srcType.shapeId, null);
        const restShapeId = L.shapes.intern(
          remaining.map((f) => ({ name: f.name, type: f.type })),
          false,
          undefined,
          shape.declaredOrder?.filter((n) => !consumed.has(n)),
        );
        const packed: IrExpr = {
          kind: "recordLit",
          presence: true,
          fields: remaining.map((f) => ({
            name: f.name,
            value: { kind: "recordGet", obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) }, shapeId: srcType.shapeId, field: f.name, type: f.type, loc: locOf(prop) },
            ...restOwn(L, { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) }, srcType.shapeId, f, locOf(prop)),
          })),
          type: { kind: "record", shapeId: restShapeId },
          loc: locOf(prop),
        };
        if (!ts.isIdentifier(restTo)) {
          // `({ a, ...box.rest } = src)` — the rest packs identically and
          // lands through the property/element write machinery.
          lowerAssignTargetInto(L, out, restTo, prop, null, () => packed);
          continue;
        }
        const targetBinding = L.resolveWritable(restTo);
        if (!targetBinding) {
          L.rejectUnresolved(restTo, `assignment to '${restTo.text}' (not a writable local or module global)`);
        }
        out.push({
          kind: "assign",
          localId: targetBinding.id,
          value: L.coerceInto(prop, packed, targetBinding.type),
          loc: locOf(prop),
        });
        continue;
      }
      if (ts.isShorthandPropertyAssignment(prop)) {
        fieldName = (prop.name as ts.Identifier).text;
        bindTo = prop.name as ts.Identifier;
        dfltInit = prop.objectAssignmentInitializer ?? null;
      } else if (ts.isPropertyAssignment(prop)) {
        // Identifier keys spell themselves; literal and FOLDABLE computed
        // keys (`{ [k]: v } = o` with a pure single-name k) resolve to the
        // static field name tsc late-bound. Runtime-valued keys fence.
        const folded = patternKeyNameOf(L, prop.name);
        if (folded === null) {
          L.unsupported("SC1031", prop, "destructuring assignment with computed keys that do not fold to one property name");
        }
        fieldName = folded;
        bindTo = prop.initializer;
        // `{ a: x = 1 }`: the renamed target with a default parses as the
        // assignment `x = 1` in the initializer slot.
        if (ts.isBinaryExpression(bindTo) && bindTo.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          dfltInit = bindTo.right;
          bindTo = bindTo.left;
        }
      } else {
        L.unsupported("SC1031", prop, "destructuring assignment with getter/setter or method properties");
      }
      while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
      if (!ts.isIdentifier(bindTo)) {
        // Nested patterns and property/element targets: the element's
        // value (default applied at the target's own type) lands through
        // the shared non-variable machinery.
        const fieldT = shape.fields.find((f) => f.name === fieldName)?.type;
        const dflt = dfltInit;
        lowerAssignTargetInto(L, out, bindTo, prop, dflt, (targetT) => {
          if (!fieldT && dflt && targetT && shape.indexValue !== undefined && !shape.tuple) {
            const src = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) });
            return indexKeyDefault(L, prop, dflt, src, srcType.shapeId, shape.indexValue, fieldName, targetT, locOf(prop));
          }
          if (!fieldT) {
            // The defaulted read of a field the shape does not carry is
            // always undefined — the default IS the value (the identifier
            // path's rule below).
            if (dflt && targetT) return L.lowerExprExpecting(dflt, targetT);
            L.unsupported("SC1031", prop, `destructuring the field '${fieldName}' the source shape does not carry`);
          }
          let v: IrExpr = {
            kind: "recordGet",
            obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
            shapeId: srcType.shapeId,
            field: fieldName,
            type: fieldT,
            loc: locOf(prop),
          };
          if (dflt && targetT) v = undefArmDefault(L, prop, dflt, v, targetT);
          return v;
        });
        continue;
      }
      // Shorthand names resolve to the PROPERTY symbol at their location;
      // the VALUE symbol (the binding being assigned) comes from the
      // checker's shorthand-specific query. Renamed targets are ordinary
      // identifier references.
      let targetBinding: { id: string; type: IrType } | null;
      if (ts.isShorthandPropertyAssignment(prop)) {
        const valueSymbol = L.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
        const local = valueSymbol ? L.resolveKey(valueSymbol, bindTo) : null;
        const g = valueSymbol ? L.globalsBySymbol.get(valueSymbol) : undefined;
        targetBinding = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
      } else {
        targetBinding = L.resolveWritable(bindTo);
      }
      if (!targetBinding) {
        L.rejectUnresolved(bindTo, `assignment to '${bindTo.text}' (not a writable local or module global)`);
      }
      const fieldType = shape.fields.find((f) => f.name === fieldName)?.type;
      if (!fieldType && dfltInit && shape.indexValue !== undefined && !shape.tuple) {
        const src = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) });
        const value = indexKeyDefault(L, prop, dfltInit, src, srcType.shapeId, shape.indexValue, fieldName, targetBinding.type, locOf(prop));
        out.push({ kind: "assign", localId: targetBinding.id, value: L.coerceInto(prop, value, targetBinding.type), loc: locOf(prop) });
        continue;
      }
      if (!fieldType) {
        // A defaulted target over a field the shape does not carry: the
        // read is always undefined, so the default IS the assignment (the
        // declaration path's rule).
        if (dfltInit) {
          out.push({
            kind: "assign",
            localId: targetBinding.id,
            value: L.lowerExprExpecting(dfltInit, targetBinding.type),
            loc: locOf(prop),
          });
          continue;
        }
        L.unsupported("SC1031", prop, `destructuring the field '${fieldName}' the source shape does not carry`);
      }
      let value: IrExpr = {
        kind: "recordGet",
        obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
        shapeId: srcType.shapeId,
        field: fieldName,
        type: fieldType,
        loc: locOf(prop),
      };
      // `{ x = 1 }`: the default fires exactly when the field holds the
      // undefined arm (JS's rule), against the TARGET binding's own type.
      if (dfltInit) value = undefArmDefault(L, prop, dfltInit, value, targetBinding.type);
      out.push({
        kind: "assign",
        localId: targetBinding.id,
        value: L.coerceInto(prop, value, targetBinding.type),
        loc: locOf(prop),
      });
    }
    return { stmts: out, value };
  }

/** A destructuring-ASSIGNMENT target that is not a plain variable:
   * PROPERTY targets (`({ a: this.x } = o)`, `[c.x, c.y] = t` — the
   * receiver evaluates into a hidden temp at the element's pattern
   * position, BEFORE the element's value read, JS's get-the-reference-
   * then-GetV order), ELEMENT targets over arrays (runtime f64 index)
   * and tuples/records (literal keys) with the same receiver/key temp
   * discipline, and NESTED patterns (`({ p: { q } } = o)`, `[[a], b] = t`
   * — the element's value destructures through the same assignment
   * machinery, its own hidden temp included). `valueOf` builds the
   * (defaulted) source value at the target's own type; it receives null
   * exactly for nested patterns, which have no single binding type —
   * defaults there keep a fence (JS would need the pattern's implied
   * type to test against). Optional-chain targets are not assignment
   * targets in JS at all; index-signature runtime keys and island/dyn
   * receivers keep the fence below. */
  export function lowerAssignTargetInto(L: Lowerer, out: IrStmt[], targetNode: ts.Expression,
    blame: ts.Node,
    dflt: ts.Expression | null,
    valueOf: (targetT: IrType | null) => IrExpr,): void {
    let t = targetNode;
    while (ts.isParenthesizedExpression(t)) t = t.expression;
    const loc = locOf(t);
    if (ts.isObjectLiteralExpression(t) || ts.isArrayLiteralExpression(t)) {
      if (dflt) {
        L.unsupported(
          "SC1031",
          blame,
          "defaults on nested patterns in destructuring assignment (bind a variable with the default, then destructure it)",
        );
      }
      const sub = destructuringAssignInto(L, t, valueOf(null), null, blame, loc);
      out.push(...sub.stmts);
      return;
    }
    if (ts.isPropertyAccessExpression(t) && !t.questionDotToken) {
      const ft = L.fieldTarget(t, true);
      if (ft) {
        // The receiver temps FIRST: JS evaluates the target reference
        // before reading the element's value, so a side-effecting
        // receiver (`f().x`) must run before the source read the
        // defaulted value machinery may emit.
        const recv = L.declareHiddenLocal("%dtRecv", ft.obj.type);
        out.push({ kind: "varDecl", localId: recv.id, init: ft.obj, loc });
        // At the WRITE type -- the setter's parameter through an accessor
        // pair (see writeTypeOf), the slot's type everywhere else.
        const dtWriteT = writeTypeOf(ft);
        const value = L.coerceInto(blame, valueOf(dtWriteT), dtWriteT);
        out.push(L.fieldSetStmt({ ...ft, obj: { kind: "varRef", localId: recv.id, type: ft.obj.type, loc } }, value, loc, t));
        return;
      }
    }
    // A CHECKED-DYNAMIC receiver (an untyped JS parameter: the swap `[a[i], a[j]] = [a[j], a[i]]`): the receiver and key evaluate into temps at
    // the pattern position, then the keyed dyn write stores the element's value (numbers canonicalize through the string key, as `a[k] = v`).
    if ((ts.isElementAccessExpression(t) || ts.isPropertyAccessExpression(t)) && !t.questionDotToken && !(ts.isPropertyAccessExpression(t) && ts.isPrivateIdentifier(t.name))) {
      const probed = probeLower(L, t.expression);
      if (probed?.type.kind === "dyn") {
        const recv = L.declareHiddenLocal("%dtRecv", DYN);
        out.push({ kind: "varDecl", localId: recv.id, init: L.lowerExpr(t.expression), loc });
        let key: IrExpr;
        if (ts.isPropertyAccessExpression(t)) {
          key = { kind: "strLit", value: t.name.text, type: STRING, loc };
        } else {
          let k = L.lowerExpr(t.argumentExpression);
          if (k.type.kind === "f64") k = L.ensureString(k, t.argumentExpression);
          else if (k.type.kind === "dyn" || k.type.kind === "bool") k = { kind: "toString", operand: k, type: STRING, loc: k.loc };
          if (k.type.kind !== "string") L.unsupported("SC1090", t.argumentExpression, "indexing with non-string or non-number keys");
          key = k;
        }
        const kTmp = L.declareHiddenLocal("%dtKey", STRING);
        out.push({ kind: "varDecl", localId: kTmp.id, init: key, loc });
        const value = L.coerceToExpected(valueOf(DYN), DYN);
        if (value.type.kind !== "dyn") L.unsupported("SC1101", blame, `storing '${L.fmt(value.type)}' values through a destructuring target on an untyped receiver`);
        out.push({
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "dyn.keySet", args: [{ kind: "varRef", localId: recv.id, type: DYN, loc }, { kind: "varRef", localId: kTmp.id, type: STRING, loc }, value], type: VOID, loc },
          loc,
        });
        return;
      }
    }
    if (ts.isElementAccessExpression(t) && !t.questionDotToken) {
      const recvT = L.mapTypeOf(L.typeOf(t.expression));
      if (recvT?.kind === "array") {
        const arr = L.lowerExpr(t.expression);
        if (arr.type.kind === "array") {
          const recv = L.declareHiddenLocal("%dtRecv", arr.type);
          out.push({ kind: "varDecl", localId: recv.id, init: arr, loc });
          const index = checkedJsNumber(L, t.argumentExpression, L.lowerExpr(t.argumentExpression));
          if (index === null) {
            L.unsupported("SC1090", t.argumentExpression, "indexing with non-number keys");
          }
          const idx = L.declareHiddenLocal("%dtIdx", F64);
          out.push({ kind: "varDecl", localId: idx.id, init: index, loc });
          const value = L.coerceInto(blame, valueOf(recvT.elem), recvT.elem);
          out.push({
            kind: "arraySet",
            arr: { kind: "varRef", localId: recv.id, type: arr.type, loc },
            index: { kind: "varRef", localId: idx.id, type: F64, loc },
            value,
            loc,
          });
          return;
        }
      } else if (recvT?.kind === "record") {
        // Tuple positions and LITERAL declared record keys are field
        // writes (the element-write lowering's own rule); runtime keys
        // keep the fence below.
        const shape = L.shapes.get(recvT.shapeId);
        const litKey = ts.isStringLiteralLike(t.argumentExpression) || ts.isNumericLiteral(t.argumentExpression)
          ? L.foldedStringKeyOf(t.argumentExpression)
          : null;
        const field = litKey !== null ? shape?.fields.find((f) => f.name === litKey) : undefined;
        if (field) {
          const obj = L.lowerExpr(t.expression);
          if (obj.type.kind === "record") {
            const recv = L.declareHiddenLocal("%dtRecv", obj.type);
            out.push({ kind: "varDecl", localId: recv.id, init: obj, loc });
            const value = L.coerceInto(blame, valueOf(field.type), field.type);
            out.push({
              kind: "recordSet",
              obj: { kind: "varRef", localId: recv.id, type: obj.type, loc },
              shapeId: recvT.shapeId,
              field: field.name,
              value,
              loc,
            });
            return;
          }
        }
      }
    }
    L.unsupported(
      "SC1031",
      targetNode,
      "destructuring assignment to targets with no static write form (assign a variable, then write the parts out)",
    );
  }

/** One object-pattern property's pieces for the checked-dynamic path:
   * the source FIELD name (or, over ISLAND sources, a runtime KEY
   * expression the engine indexes with) and the resolved writable target.
   * Shorthand (`{ a }`) and renamed (`{ a: x }`) identifier targets only —
   * the record path's rules, shared fences. */
  function destructAssignPiece(L: Lowerer, prop: ts.ObjectLiteralElementLike, islandSource: boolean,): { field: string; keyExpr?: ts.Expression; target: { id: string; type: IrType } } {
    let fieldName: string;
    let keyExpr: ts.Expression | undefined;
    let bindTo: ts.Expression;
    if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.objectAssignmentInitializer) {
        L.unsupported("SC1031", prop, "destructuring assignment with defaults (assign, then apply the default)");
      }
      fieldName = (prop.name as ts.Identifier).text;
      bindTo = prop.name as ts.Identifier;
    } else if (ts.isPropertyAssignment(prop)) {
      // Identifier keys spell themselves; literal and FOLDABLE computed
      // keys resolve statically (the record path's rule) — the keyed read
      // below takes the folded name. A RUNTIME-valued key over an ISLAND
      // source reads through the engine's own indexing at the element's
      // pattern position (`({ [key]: w } = src)`); over the checked-dynamic tree the fence
      // stays.
      const folded = patternKeyNameOf(L, prop.name);
      if (folded === null) {
        if (islandSource && ts.isComputedPropertyName(prop.name)) {
          keyExpr = prop.name.expression;
        } else {
          L.unsupported("SC1031", prop, "destructuring assignment with computed keys that do not fold to one property name");
        }
      }
      fieldName = folded ?? "";
      bindTo = prop.initializer;
    } else {
      L.unsupported("SC1031", prop, "destructuring assignment with rest or spread properties");
    }
    if (!ts.isIdentifier(bindTo)) {
      L.unsupported(
        "SC1031",
        bindTo,
        "destructuring assignment to nested patterns or non-variable targets (assign a variable, then write the parts out)",
      );
    }
    let target: { id: string; type: IrType } | null;
    if (ts.isShorthandPropertyAssignment(prop)) {
      const valueSymbol = L.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
      const local = valueSymbol ? L.resolveKey(valueSymbol, bindTo) : null;
      const g = valueSymbol ? L.globalsBySymbol.get(valueSymbol) : undefined;
      target = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
    } else {
      target = L.resolveWritable(bindTo);
    }
    if (!target) {
      L.rejectUnresolved(bindTo, `assignment to '${bindTo.text}' (not a writable local or module global)`);
    }
    return { field: fieldName, ...(keyExpr !== undefined ? { keyExpr } : {}), target };
  }

/** The ARRAY half of destructuring assignment: element assigns from a
   * tuple/array/checked-dynamic source pushed into `out` (see
   * lowerDestructuringAssignParts). Holes skip, defaults carry the array
   * bounds test (JS reads undefined past the end), rest packs the tail
   * fresh (array slices, tuple tails). */
  function lowerArrayAssignInto(L: Lowerer, out: IrStmt[], target: ts.ArrayLiteralExpression,
    tmpRef: () => IrExpr,
    blame: ts.Node,
    loc: SrcLoc,): void {
    let srcType = tmpRef().type;
    // A STRING source (`[a, b] = s`): the declaration path's rule in
    // assignment position — the string iterator's code-point split
    // (%str.chars, astral characters whole) into a hidden chars array,
    // then the pattern proceeds as an array pattern over string[]
    // (defaults with the bounds test, rest packing the remaining code
    // points, elisions; positions past the last code point inherit the
    // array divergence). The EMPTY pattern skips the split — GetIterator
    // + close, nothing observable — through the iterable early-return
    // below. Callers vetted the source as a checker-typed string.
    if (srcType.kind === "string" && target.elements.length > 0) {
      const charsT = arrayOf(STRING);
      const chars = L.declareHiddenLocal("%dchars", charsT);
      out.push({ kind: "varDecl", localId: chars.id, init: strCharsCall(L, tmpRef(), loc), loc });
      tmpRef = () => ({ kind: "varRef", localId: chars.id, type: charsT, loc });
      srcType = charsT;
    }
    // A sole leading rest whose operand is ITSELF an array pattern
    // (`[...[a, b = 0]] = t`): the rest collects every element, then the
    // inner pattern destructures the collection — over arrays/tuples that
    // consumes exactly the elements the inner pattern alone would, so the
    // unwrap is exact. Identifier rest operands pack in the element loop
    // below.
    let elements: readonly ts.Expression[] = target.elements;
    if (elements.length === 1 && ts.isSpreadElement(elements[0]!) && ts.isArrayLiteralExpression(elements[0]!.expression)) {
      elements = elements[0]!.expression.elements;
    }
    // The element-read builder per source kind; null when the source
    // cannot destructure.
    const shape = srcType.kind === "record" ? L.shapes.get(srcType.shapeId) : undefined;
    const isTuple = shape?.tuple === true;
    let elemsRef: (() => IrExpr) | null = null;
    if (srcType.kind === "dyn" || srcType.kind === "jsval") {
      // GetIterator + the pattern's width, V8's exact TypeErrors
      // (dynIterN — the engine's real iterator protocol on the island
      // side); the empty pattern is pure validation.
      const iterTmp = L.declareHiddenLocal("%destrIter", srcType);
      out.push({
        kind: "varDecl",
        localId: iterTmp.id,
        init: { kind: "dynIterN", value: tmpRef(), count: elements.length, type: srcType, loc },
        loc,
      });
      elemsRef = () => ({ kind: "varRef", localId: iterTmp.id, type: srcType, loc });
    } else if (srcType.kind !== "array" && srcType.kind !== "bytes" && !isTuple) {
      if (elements.length === 0 && (srcType.kind === "string" || srcType.kind === "map" || srcType.kind === "set")) {
        // `[] = e` over a statically-iterable source: GetIterator +
        // immediate close — no user code can observe it, so evaluating
        // the RHS is the whole statement.
        return;
      }
      L.unsupported(
        "SC1031",
        blame,
        `array destructuring assignment from non-array values (the source is ${L.fmt(srcType)}-typed)`,
      );
    }
    const elemRead = (i: number, at: ts.Node): IrExpr => {
      if (elemsRef) {
        const elems = elemsRef();
        if (elems.type.kind === "jsval") {
          const key: IrExpr = { kind: "numLit", value: i, type: F64, loc: locOf(at) };
          return { kind: "jsOp", op: "getIdx", args: [elems, L.jsvalIn(key, at as ts.Expression)], type: JSVAL, loc: locOf(at) };
        }
        return { kind: "dynKeyGet", key: { kind: "strLit", value: String(i), type: STRING, loc: locOf(at) }, value: elems, type: DYN, loc: locOf(at) };
      }
      if (isTuple) {
        const fieldType = shape!.fields.find((f) => f.name === String(i))?.type;
        if (!fieldType) {
          L.unsupported("SC1031", at, `destructuring the element ${i} the source tuple does not carry`);
        }
        return { kind: "recordGet", obj: tmpRef(), shapeId: (srcType as IrType & { kind: "record" }).shapeId, field: String(i), type: fieldType, loc: locOf(at) };
      }
      if (srcType.kind === "bytes") {
        return {
          kind: "bytesIntrinsic",
          method: "get",
          receiver: tmpRef(),
          args: [{ kind: "numLit", value: i, type: F64, loc: locOf(at) }],
          type: bytesValueType(srcType.elem),
          loc: locOf(at),
        };
      }
      // Plain arrays read by index — a pattern wider than the runtime
      // array traps (the arrayGet discipline, divergence 4's policy; JS
      // would answer undefined).
      const elemType = (srcType as IrType & { kind: "array" }).elem;
      // An element type that can hold undefined answers it past the end, as the
      // declaration form does (arrayPositionMaybeAbsent).
      const read: IrExpr = { kind: "arrayGet", arr: tmpRef(), index: { kind: "numLit", value: i, type: F64, loc: locOf(at) }, type: elemType, loc: locOf(at) };
      if (elemType.kind === "f64") return { ...read, holeOnMiss: true };
      const miss = elemType.kind === "dyn" || (elemType.kind === "union" && L.armTag(elemType.unionId, UNDEFINED_T) >= 0)
        ? L.unassignedSlotInit(elemType, locOf(at)) : null;
      if (miss === null) return read;
      const inRange: IrExpr = { kind: "arrIntrinsic", method: "hasIndex", receiver: tmpRef(), args: [{ kind: "numLit", value: i, type: F64, loc: locOf(at) }], type: BOOL, loc: locOf(at) };
      return { kind: "ternary", cond: inRange, then: read, else_: miss, type: elemType, loc: locOf(at) };
    };
    elements.forEach((el, i) => {
      if (ts.isOmittedExpression(el)) return; // elision: position consumed, nothing assigned
      let targetNode: ts.Expression = el;
      let defaultNode: ts.Expression | null = null;
      let isRest = false;
      if (ts.isSpreadElement(el)) {
        // `[a, ...rest]`: the tail packs FRESH (JS's surplus packing
        // builds a new array) — array slices, tuple tails under the
        // target's own type. Checked-dynamic sources keep the fence (the
        // engine's iterator would have to drain into a compiled array).
        if (elemsRef) {
          L.unsupported("SC1031", el, "rest elements in destructuring assignment from checked-dynamic sources (collect with .slice() instead)");
        }
        isRest = true;
        targetNode = el.expression;
      } else if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        // `[x = 1]` in assignment position parses as the assignment
        // `x = 1` in the element slot.
        targetNode = el.left;
        defaultNode = el.right;
      }
      while (ts.isParenthesizedExpression(targetNode)) targetNode = targetNode.expression;
      // The element's (defaulted) value at the target's own type — shared
      // by variable, property/element, and nested-pattern targets (the
      // latter receive null: no single binding type exists there, and
      // defaults on nested targets fence in the shared machinery).
      const readOf = (targetT: IrType | null): IrExpr => {
        if (isRest) {
          if (srcType.kind === "bytes") {
            const all: IrExpr = {
              kind: "bytesIntrinsic",
              method: "toArray",
              receiver: tmpRef(),
              args: [],
              type: arrayOf(F64),
              loc: locOf(el),
            };
            return {
              kind: "arrIntrinsic",
              method: "slice",
              receiver: all,
              args: [{ kind: "numLit", value: i, type: F64, loc: locOf(el) }],
              type: arrayOf(F64),
              loc: locOf(el),
            };
          }
          return isTuple
            ? tupleTailValue(L, el, tmpRef, srcType as IrType & { kind: "record" }, shape!, i, targetT)
            : { kind: "arrIntrinsic", method: "slice", receiver: tmpRef(), args: [{ kind: "numLit", value: i, type: F64, loc: locOf(el) }], type: srcType, loc: locOf(el) };
        }
        if (isTuple && defaultNode !== null && targetT !== null && !shape!.fields.some((f) => f.name === String(i))) {
          // Past the tuple's end the read is always undefined — the default
          // IS the assignment (JS evaluates it unconditionally there).
          return L.lowerExprExpecting(defaultNode, targetT);
        }
        // Defaults: JS applies the default ONLY when the element reads
        // undefined. A checked-dynamic element tests at runtime; a tuple
        // position tests its undefined arm (a never-undefined field makes
        // the default dead — JS would not evaluate it either); an array
        // position carries the bounds test (past the end JS reads
        // undefined where the plain read would trap).
        let read = elemRead(i, el);
        if (defaultNode !== null) {
          if (read.type.kind === "dyn" || read.type.kind === "jsval") {
            const boundary = read.type;
            const elemTmp = L.declareHiddenLocal("%destrElem", boundary);
            out.push({ kind: "varDecl", localId: elemTmp.id, init: read, loc: locOf(el) });
            const elemVar = (): IrExpr => ({ kind: "varRef", localId: elemTmp.id, type: boundary, loc: locOf(el) });
            const isUndef: IrExpr =
              boundary.kind === "jsval"
                ? { kind: "jsOp", op: "eq", args: [elemVar(), { kind: "jsOp", op: "undefLit", args: [], type: JSVAL, loc: locOf(el) }], type: BOOL, loc: locOf(el) }
                : { kind: "dynTest", test: "undefined", value: elemVar(), type: BOOL, loc: locOf(el) };
            const dflt = L.lowerExpr(defaultNode);
            read = {
              kind: "ternary",
              cond: isUndef,
              then: boundary.kind === "jsval" ? L.jsvalIn(dflt, defaultNode) : L.coerceInto(defaultNode, dflt, DYN),
              else_: elemVar(),
              type: boundary,
              loc: locOf(el),
            };
          } else if (targetT !== null) {
            read = isTuple
              ? undefArmDefault(L, el, defaultNode, read, targetT)
              : arrayPositionDefaultValue(
                  L,
                  el,
                  defaultNode,
                  read,
                  tmpRef,
                  i,
                  srcType.kind === "bytes"
                    ? F64
                    : (srcType as IrType & { kind: "array" }).elem,
                  targetT,
                  out,
                );
          }
        }
        return read;
      };
      if (!ts.isIdentifier(targetNode)) {
        lowerAssignTargetInto(L, out, targetNode, el, defaultNode, readOf);
        return;
      }
      const targetBinding = L.resolveWritable(targetNode);
      if (!targetBinding) {
        L.rejectUnresolved(targetNode, `assignment to '${targetNode.text}' (not a writable local or module global)`);
      }
      out.push({
        kind: "assign",
        localId: targetBinding.id,
        value: L.coerceInto(el, readOf(targetBinding.type), targetBinding.type),
        loc: locOf(el),
      });
    });
  }

/** `for (const x of arr)` — arrays only. The lib types strings and Maps
   * as iterable too, so those for-ofs typecheck and are fenced below with
   * specific diagnostics; other iterables fail on their types. The loop
   * variable is a fresh const binding per iteration (its own scope, like a
   * loop body). */
  export function lowerForOf(L: Lowerer, stmt: ts.ForOfStatement): IrStmt {
    // Labels consume HERE (nested statements must never see them). The
    // plain array/string paths carry them; the container/matchAll/stdin
    // desugars drop them — a labeled jump naming those loops fences at the
    // jump site (no label point exists in their desugared shape).
    const labels = L.takeLabels();
    // `for await` is ASYNC ITERATION, not the shipped async/await. ONE
    // async iterable has a lowering: process.stdin (the piped-input
    // pattern real CLIs use) — see lowerForAwaitStdin. Everything else is
    // named specifically (the bare SC1070 text would claim async/await
    // itself is missing).
    if (stmt.awaitModifier) {
      if (
        ts.isPropertyAccessExpression(stmt.expression) &&
        L.stdlibGlobalMember(stmt.expression, "process") === "stdin"
      ) {
        return lowerForAwaitStdin(L, stmt);
      }
      // node:timers/promises setInterval(delay, value, options) as the
      // iterable: the runtime interval record (lowerForAwaitTimersInterval).
      {
        const tpInterval = timersPromisesIntervalCallOf(L, stmt.expression);
        if (tpInterval) return lowerForAwaitTimersInterval(L, stmt, tpInterval, labels);
      }
      // Readable streams (the readableAsyncIterator surface): the mapped
      // receiver class roots at a readable-sided stream class.
      {
        const recvT = L.mapTypeOf(L.typeOf(stmt.expression));
        if (recvT?.kind === "object") {
          const info = L.classes.get(recvT.className);
          const sides = streamSidesOf(L, info);
          if (sides === "r" || sides === "rw") {
            return lowerForAwaitReadable(L, stmt, recvT);
          }
        }
      }
      // An async generator OBJECT (an `async function*` call). Typed
      // rather than syntactic, so a generator held in a local reaches it
      // too. Anything else — an AsyncIterable, a user object with
      // [Symbol.asyncIterator], an array of promises — keeps the refusal:
      // none of them has a ScrGen handle to resume.
      {
        const srcT = L.mapTypeOf(L.typeOf(stmt.expression));
        if (srcT?.kind === "union") {
          const arms = iterableSourceArms(L.unions.get(srcT.unionId)?.arms ?? []);
          if (arms !== null) {
            const it = L.lowerExpr(stmt.expression);
            if (it.type.kind === "union" && it.type.unionId === srcT.unionId) {
              return lowerForAwaitIterableSource(L, stmt, it as IrExpr & { type: typeof it.type }, arms, labels);
            }
          }
        }
        if (srcT?.kind === "asyncGenerator") {
          const it = L.lowerExpr(stmt.expression);
          if (it.type.kind === "asyncGenerator") {
            return lowerForAwaitAsyncGenerator(L, stmt, it as IrExpr & { type: typeof it.type }, labels);
          }
        }
      }
      // A CLASS whose `[Symbol.asyncIterator]()` answers an async generator (a generator method, or a method that
      // returns one): GetIterator calls the method once and the loop steps what it answers.
      {
        const srcT = L.mapTypeOf(L.typeOf(stmt.expression));
        const gi = srcT === null ? null : genIterableOf(L, srcT, true);
        if (gi !== null && gi.genT.kind === "asyncGenerator") {
          const recv = L.lowerExpr(stmt.expression);
          if (recv.type.kind === "object") {
            const it = genIterableOpenCall(L, gi, recv, true, locOf(stmt.expression));
            return lowerForAwaitAsyncGenerator(L, stmt, it as IrExpr & { type: IrType & { kind: "asyncGenerator" } }, labels);
          }
        }
      }
      // Every other program value, the one known only at run time and an IncomingMessage included: GetIterator(async) runs on the
      // value. Runtime handles and classes of the runtime's own keep the refusal: their iterators are not on this path.
      {
        const srcT = L.mapTypeOf(L.typeOf(stmt.expression));
        const onValue = (t: IrType): boolean =>
          t.kind === "dyn" || t.kind === "httpReq" || t.kind === "array" || t.kind === "record" || t.kind === "union" || t.kind === "string" ||
          (t.kind === "object" && !t.className.startsWith("%"));
        if (srcT === null || onValue(srcT)) {
          const it = L.lowerExpr(stmt.expression);
          // a stream the checker sees as `any` is still its own class here
          const stream = it.type.kind === "object" && /^r/.test(streamSidesOf(L, L.classes.get(it.type.className)) ?? "");
          if ((onValue(it.type) || stream) && (it.type.kind === "dyn" || it.type.kind === "httpReq" || canConvertToDyn(it.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)))) {
            if (!L.ctx.isAsync) L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
            const source: IrExpr = it.type.kind === "dyn" ? it : { kind: "dynFrom", value: it, type: DYN, loc: it.loc };
            return lowerForOfDyn(L, stmt, source, labels);
          }
        }
      }
      L.unsupported("SC1070", stmt, "'for await' (async iteration over anything but process.stdin, readable streams, async generators, and classes whose [Symbol.asyncIterator]() answers an async generator)");
    }
    // A stored numeric value iterator declared in this function keeps its
    // built-in protocol state in hidden locals (lowerVarStatement). The
    // iterator's own [Symbol.iterator]() returns itself, so for-of resumes
    // that cursor rather than starting another indexed-source walk.
    {
      let src: ts.Expression = stmt.expression;
      while (ts.isParenthesizedExpression(src)) src = src.expression;
      if (ts.isIdentifier(src)) {
        const sym = L.resolveValueSymbol(src);
        const state = sym ? L.numericIterators.get(sym) : undefined;
        if (state?.ctx === L.ctx) {
          return lowerForOfStoredNumericIterator(L, stmt, state, labels);
        }
      }
    }
    // `for (const k of m.keys())` / `.values()` / `.entries()`: the
    // iterator methods consumed DIRECTLY by a for-of head ride the
    // container's live walk — exactly `for..of m` with the projection
    // applied (JS's container iterators are live views, so the desugar's
    // add-visited/delete-skipped contract is the iterator's own). Stored
    // iterator OBJECTS still have no lowering — the drain-hint fence
    // stays for every other position.
    {
      let src: ts.Expression = stmt.expression;
      while (ts.isParenthesizedExpression(src)) src = src.expression;
      if (
        ts.isCallExpression(src) &&
        src.arguments.length === 0 &&
        !src.questionDotToken &&
        ts.isPropertyAccessExpression(src.expression) &&
        !src.expression.questionDotToken &&
        (src.expression.name.text === "keys" ||
          src.expression.name.text === "values" ||
          src.expression.name.text === "entries") &&
        L.isStdlibMember(src.expression)
      ) {
        const proj = src.expression.name.text as ForOfIterProjection;
        const recv = L.mapTypeOf(L.typeOf(src.expression.expression));
        if (recv?.kind === "union") {
          const container = L.lowerExpr(src.expression.expression);
          if (container.type.kind === "union") {
            const arms = unionContainerArms(L, L.typeOf(src.expression.expression), container.type.unionId);
            if (arms) return lowerForOfUnionContainer(L, stmt, container, arms.armIrs, arms.tags, proj);
          }
        }
        if (recv?.kind === "map" || recv?.kind === "set") {
          const container = L.lowerExpr(src.expression.expression);
          if (container.type.kind === "map") {
            return lowerForOfMap(L, stmt, container, container.type, proj);
          }
          if (container.type.kind === "set") {
            return lowerForOfSet(L, stmt, container, container.type, proj);
          }
        }
        // URLSearchParams projections ride the same head-consumed rule:
        // the live index walk with the projection applied.
        if (recv?.kind === "searchParams") {
          return lowerForOfSearchParams(L, stmt, L.lowerExpr(src.expression.expression), proj);
        }
        // ARRAY keys()/entries() projections: the live index walk yielding
        // the index or the [index, element] pair (lower-containers).
        // `values` falls through to the receiver unwrap below.
        if (recv?.kind === "array" && (proj === "keys" || proj === "entries")) {
          const container = L.lowerExpr(src.expression.expression);
          if (container.type.kind === "array") {
            return lowerForOfArrayIter(L, stmt, container as IrExpr & { type: IrType & { kind: "array" } }, proj);
          }
        }
        // Typed arrays expose the same live indexed iterator projections.
        // Their fixed length makes the walk simpler, but the yielded keys
        // and [key, numeric value] pairs are identical to Array's.
        if (recv?.kind === "bytes" && (proj === "keys" || proj === "entries")) {
          const container = L.lowerExpr(src.expression.expression);
          if (container.type.kind === "bytes") {
            return lowerForOfArrayIter(
              L,
              stmt,
              container as IrExpr & { type: IrType & { kind: "bytes" } },
              proj,
            );
          }
        }
      }
    }
    // `for (const m of s.matchAll(re))` — direct call or a stored-const
    // drain (`const rows = s.matchAll(re); for (const m of rows)`) — with
    // a plain const identifier binding: the drain records each match's
    // UTF-16 start index into a COMPANION array, and `m.index` in the
    // body reads the current row's entry — the one shape where
    // RegExpExecArray.index has a lowering (rows are honest string[]
    // slices everywhere else). const only: a reassigned `let` binding
    // would decouple the row from its index.
    {
      let src: ts.Expression = stmt.expression;
      while (ts.isParenthesizedExpression(src)) src = src.expression;
      const constIdentBinding =
        ts.isVariableDeclarationList(stmt.initializer) &&
        (stmt.initializer.flags & ts.NodeFlags.Const) !== 0 &&
        ts.isIdentifier(stmt.initializer.declarations[0]!.name);
      if (constIdentBinding) {
        const call = directMatchAllCallOf(L, src);
        if (call) return lowerForOfMatchAll(L, stmt, call, null);
        if (ts.isIdentifier(src)) {
          const sym = L.resolveValueSymbol(src);
          const drain = sym ? L.matchAllDrainIndexes.get(sym) : undefined;
          // Same-function walks only: hidden locals don't cross closure
          // boundaries — elsewhere the plain array walk (and the .index
          // fence) applies.
          if (drain && drain.ctx === L.ctx) {
            return lowerForOfMatchAll(L, stmt, null, { rows: L.lowerExpr(src), idxsLocalId: drain.idxsLocalId });
          }
        }
      }
    }
    // A DIRECT built-in value-iterator expression needs no first-class
    // iterator object. The numeric recognizer covers number[] / typed
    // arrays and both values/default spellings; retain the established
    // generic Array.prototype.values() unwrap for every other T[] too.
    // Stored numeric values took the retained-state path above.
    let iterSrc = numericIteratorSourceOf(L, stmt.expression);
    if (iterSrc === null) {
      let e: ts.Expression = stmt.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (
        ts.isCallExpression(e) &&
        !e.questionDotToken &&
        e.arguments.length === 0 &&
        ts.isPropertyAccessExpression(e.expression) &&
        !e.expression.questionDotToken &&
        e.expression.name.text === "values" &&
        L.isStdlibMember(e.expression) &&
        L.mapTypeOf(L.typeOf(e.expression.expression))?.kind === "array"
      ) {
        iterSrc = e.expression.expression;
      }
    }
    iterSrc ??= stmt.expression;
    let iterable = L.lowerExpr(iterSrc);
    if (iterable.type.kind === "bytes") {
      return lowerForOfBytes(
        L,
        stmt,
        iterable as IrExpr & { type: IrType & { kind: "bytes" } },
        labels,
      );
    }
    if (iterable.type.kind !== "array") {
      // The lib types strings as iterable too, so those for-ofs typecheck;
      // only arrays, Maps, and Sets have a lowering. Named specifically —
      // the blanket type fence would blame the TYPE, which is itself supported.
      if (iterable.type.kind === "string") {
        // JS's string iterator walks code POINTS, not units: each pass
        // yields the whole character (two UTF-16 units for astral chars,
        // where charAt would truncate to U+FFFD).
        return lowerForOfString(L, stmt, iterable, labels);
      }
      if (iterable.type.kind === "union") {
        // A union of several Maps (or Sets): tag-dispatched iteration.
        const arms = unionContainerArms(L, L.typeOf(iterSrc), iterable.type.unionId);
        if (arms) return lowerForOfUnionContainer(L, stmt, iterable, arms.armIrs, arms.tags);
      }
      if (iterable.type.kind === "map") {
        // Maps iterate [key, value] entries with the forEach desugar's
        // live-iteration contract (lower-containers).
        return lowerForOfMap(L, stmt, iterable, iterable.type);
      }
      if (iterable.type.kind === "set") {
        return lowerForOfSet(L, stmt, iterable, iterable.type);
      }
      if (iterable.type.kind === "searchParams") {
        // URLSearchParams iterates [name, value] pairs with the live
        // index walk (lower-containers).
        return lowerForOfSearchParams(L, stmt, iterable);
      }
      if (iterable.type.kind === "generator") {
        // Generators drive through the .next()/.return() protocol — the
        // desugared while over genResume (lower-generators).
        return lowerForOfGenerator(L, stmt, iterable as IrExpr & { type: IrType & { kind: "generator" } }, labels);
      }
      if (iterable.type.kind === "object") {
        // Class iterables ([Symbol.iterator]() + next() — classIteratorOf)
        // drive the same protocol with ordinary method calls.
        const cit = L.classIteratorOf(iterable.type);
        if (cit) return lowerForOfClassIterator(L, stmt, iterable, cit, labels);
        // A class whose `[Symbol.iterator]()` answers a generator (a generator method, or a method that returns one).
        const gi = genIterableOf(L, iterable.type, false);
        if (gi !== null && gi.genT.kind === "generator") {
          const it = genIterableOpenCall(L, gi, iterable, false, locOf(stmt.expression));
          return lowerForOfGenerator(L, stmt, it as IrExpr & { type: IrType & { kind: "generator" } }, labels);
        }
        // A declared [Symbol.iterator] whose shape classIteratorOf refused
        // (an `any`-typed iterator or result, a declared return()/throw()):
        // name the protocol, not the class.
        const info = L.classes.get(iterable.type.className);
        if (info && L.findMethodOn(info, "sym:iterator")) {
          L.unsupported(
            "SC1090",
            stmt.expression,
            `for-of over this [Symbol.iterator] shape (the method must take no parameters and return an object whose zero-parameter next() returns a { value, done? } record with a boolean done; iterator classes declaring return()/throw() stay out — IteratorClose has no lowering)`,
          );
        }
      }
      if (
        iterable.type.kind === "record" &&
        L.shapes.get(iterable.type.shapeId)?.tuple
      ) {
        // A tuple read PURELY iterates: the positions snapshot into a
        // fresh array at loop entry and the ordinary array for-of runs
        // over it — the allowlist-iteration idiom. HOMOGENEOUS tuples
        // (`["a", "b"] as const`) snapshot at their one position type;
        // heterogeneous tuples ([string, boolean]) snapshot into the
        // positions' UNION when it interns, each read wrapping into its
        // arm — exactly the string|boolean the checker gives the loop
        // variable. Pure receivers only (the reads re-emit per position);
        // JS reads positions lazily, so a body that WRITES a later
        // position of a mutable tuple would observe its old value here —
        // readonly (as-const) tuples, the shape that actually occurs,
        // cannot be written at all.
        const shape = L.shapes.get(iterable.type.shapeId)!;
        const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
        const first = byIndex[0]?.type;
        const homogeneous = first !== undefined && byIndex.every((f) => typeEquals(f.type, first));
        let elemT: IrType | null = homogeneous ? first : null;
        if (!homogeneous && byIndex.length > 0) {
          // Collect every arm FIRST, then intern once: interning inside the
          // loop registers the partial list, and the very first pass makes a
          // one-arm union — degenerate, and the validator rejects it. One
          // distinct arm left over is that type itself, not a union.
          const arms: IrType[] = [];
          let mixed = true;
          for (const f of byIndex) {
            if (f.type.kind === "union") { mixed = false; break; }
            if (!arms.some((a) => typeEquals(a, f.type))) arms.push(f.type);
          }
          elemT = !mixed || arms.length === 0
            ? null
            : arms.length === 1
              ? arms[0]!
              : { kind: "union", unionId: L.unions.intern(arms) };
        }
        if (elemT !== null && pureReemittable(iterable)) {
          const loc = locOf(stmt.expression);
          const shapeId = iterable.type.shapeId;
          const snapshotElem = elemT;
          iterable = {
            kind: "arrayLit",
            elems: byIndex.map((f) => {
              const read: IrExpr = {
                kind: "recordGet",
                obj: iterable,
                shapeId,
                field: f.name,
                type: f.type,
                loc,
              };
              return typeEquals(f.type, snapshotElem)
                ? read
                : L.coerceInto(stmt.expression, read, snapshotElem);
            }),
            type: arrayOf(snapshotElem),
            loc,
          };
        } else {
          L.noLowering("for-of over tuples", stmt.expression,
            "tuples with union-typed or unrepresentable positions are fixed-shape — read t[0], t[1], ... directly (plain-position tuples purely iterate)");
        }
      }
      // An ISLAND value (`for (const store of stores)` where stores is a
      // package-typed array — one engine handle): the engine's OWN
      // iterator protocol drives the loop — GetIterator through the
      // pinned prelude helper (V8's not-iterable TypeError on refusal),
      // next() through callMethod, done/value reads through getProp — so
      // engine arrays, Maps, Sets, generators, and Symbol.iterator
      // implementations all iterate exactly as Node runs them.
      if (iterable.type.kind === "jsval") {
        return lowerForOfIsland(L, stmt, iterable, labels);
      }
      // A CHECKED-DYNAMIC iterable (`unknown[]`, the collapsed
      // `(string | object)[]`, JSON-parsed values, wrapped engine
      // values): the source packs ONCE through the spread walk and a
      // hidden index loop binds each element as a dyn value.
      if (iterable.type.kind === "dyn") {
        return lowerForOfDyn(L, stmt, iterable, labels);
      }
      if (iterable.type.kind !== "array") {
        L.badType(stmt.expression, L.typeOf(stmt.expression));
      }
    }
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      // `for (x of xs)` over a PRE-DECLARED writable binding: JS assigns
      // the existing binding once per pass — one shared binding across
      // iterations, exactly the `var` loop-variable story (and where such
      // heads usually come from). Identifier targets lower as the
      // per-iteration assign; destructuring heads run the destructuring-
      // assignment machinery on the element once per pass; member-write
      // targets keep the fence.
      let target: ts.Node = stmt.initializer;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) {
        const elemType = iterable.type.elem;
        const loc = locOf(target);
        const tmp = L.declareHiddenLocal("%vof", elemType);
        const elemRef: IrExpr = { kind: "varRef", localId: tmp.id, type: elemType, loc };
        const assigns: IrStmt = lowerDestructuringAssign(L, target, elemRef, target, loc);
        const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
        return { kind: "forOf", localId: tmp.id, iterable, body: [assigns, ...body], ...(labels && { labels }), loc: locOf(stmt) };
      }
      if (ts.isIdentifier(target)) {
        const writable = L.resolveWritable(target);
        if (writable) {
          const elemType = iterable.type.elem;
          const loc = locOf(target);
          const tmp = L.declareHiddenLocal("%vof", elemType);
          const write: IrStmt = {
            kind: "assign",
            localId: writable.id,
            value: L.coerceInto(target, { kind: "varRef", localId: tmp.id, type: elemType, loc }, writable.type),
            loc,
          };
          const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
          return { kind: "forOf", localId: tmp.id, iterable, body: [write, ...body], ...(labels && { labels }), loc: locOf(stmt) };
        }
      }
      L.unsupported(
        "SC1090",
        stmt.initializer,
        "for-of over a pre-declared variable (declare the loop variable in the loop: for (const x of ...))",
      );
    }
    const list = stmt.initializer;
    if ((list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
    const decl = list.declarations[0]!; // the grammar allows exactly one
    // `for (const [k, v] of pairs)` — a destructuring loop variable: the
    // element binds to a hidden per-iteration local and the pattern
    // desugars to reads of it at the top of the body, exactly the
    // declaration desugar (`const [k, v] = elem`) run once per iteration.
    // `var` pattern names ride the same desugar: bindPatternTarget assigns
    // their hoisted function-scoped slots instead of declaring locals.
    if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
      L.scopes.push(new Map());
      try {
        const elemType = iterable.type.elem;
        const loc = locOf(decl.name);
        const tmp = L.declareHiddenLocal("%destr", elemType);
        const binds: IrStmt[] = [];
        L.lowerBindingPattern(
          decl.name,
          () => ({ kind: "varRef", localId: tmp.id, type: elemType, loc }),
          elemType,
          isLet,
          binds,
        );
        const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
        return { kind: "forOf", localId: tmp.id, iterable, body: [...binds, ...body], ...(labels && { labels }), loc: locOf(stmt) };
      } finally {
        L.scopes.pop();
      }
    }
    if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);

    L.scopes.push(new Map());
    try {
      // `for (var x of xs)`: the element lands in a hidden per-iteration
      // local and the body opens by ASSIGNING it into the one hoisted
      // binding — closures capture the shared slot, and the value persists
      // after the loop (both Node-exact for var).
      const varTarget = forOfVarTarget(L, decl);
      if (varTarget) {
        const elemType = iterable.type.elem;
        const loc = locOf(decl.name);
        const tmp = L.declareHiddenLocal("%vof", elemType);
        const write: IrStmt = {
          kind: "assign",
          localId: varTarget.id,
          value: L.coerceInto(decl.name, { kind: "varRef", localId: tmp.id, type: elemType, loc }, varTarget.type),
          loc,
        };
        const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
        return { kind: "forOf", localId: tmp.id, iterable, body: [write, ...body], ...(labels && { labels }), loc: locOf(stmt) };
      }
      const local = L.declareLocal(decl.name, decl.name.text, iterable.type.elem, isLet);
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return { kind: "forOf", localId: local.id, iterable, body, ...(labels && { labels }), loc: locOf(stmt) };
    } finally {
      L.scopes.pop();
    }
  }

/** Direct for-of over a represented typed array. The implicit iterator is
   * unobservable, so instantiate its source/cursor/done state as ordinary
   * hidden locals and share the retained numeric-iterator driver. */
  function lowerForOfBytes(
    L: Lowerer,
    stmt: ts.ForOfStatement,
    iterable: IrExpr & { type: IrType & { kind: "bytes" } },
    labels?: string[],
  ): IrStmt {
    const loc = locOf(stmt);
    const source = L.declareHiddenLocal("%numiterSource", iterable.type);
    const index = L.declareHiddenLocal("%numiterIndex", F64);
    const done = L.declareHiddenLocal("%numiterDone", BOOL);
    index.mutable = true;
    done.mutable = true;
    const loop = lowerForOfStoredNumericIterator(
      L,
      stmt,
      {
        sourceLocalId: source.id,
        sourceType: iterable.type,
        indexLocalId: index.id,
        doneLocalId: done.id,
      },
      labels,
    );
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: source.id, init: iterable, loc },
        { kind: "varDecl", localId: index.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
        { kind: "varDecl", localId: done.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        loop,
      ],
      loc,
    };
  }

/** Drive a stored built-in numeric value iterator through its retained
   * protocol state. Unlike the ordinary array for-of IR, the cursor
   * advances BEFORE the source body: breaking or returning from the body
   * leaves the iterator positioned at the next element. Natural
   * exhaustion sets the sticky done bit; breaking early does not.
   *
   *   while (true) {
   *     if (%done) break;
   *     if (%index >= %source.length) { %done = true; break; }
   *     const value = %source[%index];
   *     %index += 1;
   *     <assign/bind head>; <body>
   *   }
   */
  function lowerForOfStoredNumericIterator(
    L: Lowerer,
    stmt: ts.ForOfStatement,
    state: {
      sourceLocalId: string;
      sourceType: IrType;
      indexLocalId: string;
      doneLocalId: string;
    },
    labels?: string[],
  ): IrStmt {
    let exprTarget: { id: string; type: IrType } | null = null;
    let exprTargetNode: ts.Identifier | null = null;
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      let target: ts.Node = stmt.initializer;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      if (ts.isIdentifier(target)) {
        exprTarget = L.resolveWritable(target);
        exprTargetNode = target;
      }
      if (!exprTarget) {
        L.unsupported(
          "SC1090",
          stmt.initializer,
          "for-of over a stored numeric iterator assigning anything but a pre-declared identifier",
        );
      }
    }
    const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
    if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
    const decl = list ? list.declarations[0]! : null;
    if (decl && !ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);

    const loc = locOf(stmt);
    const sourceT = state.sourceType;
    if (
      !(
        (sourceT.kind === "array" && sourceT.elem.kind === "f64") ||
        sourceT.kind === "bytes"
      )
    ) {
      throw new Error("internal: retained numeric iterator has a non-numeric source");
    }
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const indexRef = (): IrExpr => ref(state.indexLocalId, F64);
    const doneRef = (): IrExpr => ref(state.doneLocalId, BOOL);
    const sourceRef = (): IrExpr => ref(state.sourceLocalId, sourceT);
    const sourceLength = (): IrExpr => sourceT.kind === "array"
      ? {
          kind: "arrIntrinsic",
          method: "length",
          receiver: sourceRef(),
          args: [],
          type: F64,
          loc,
        }
      : {
          kind: "bytesIntrinsic",
          method: "length",
          receiver: sourceRef(),
          args: [],
          type: F64,
          loc,
        };
    const sourceValue = (): IrExpr => sourceT.kind === "array"
      ? { kind: "arrayGet", arr: sourceRef(), index: indexRef(), type: F64, loc }
      : {
          kind: "bytesIntrinsic",
          method: "get",
          receiver: sourceRef(),
          args: [indexRef()],
          type: bytesValueType(sourceT.kind === "bytes" ? sourceT.elem : "u8"),
          loc,
        };
    const one: IrExpr = { kind: "numLit", value: 1, type: F64, loc };

    L.scopes.push(new Map());
    try {
      const varTarget = exprTarget ?? (decl ? forOfVarTarget(L, decl) : null);
      // The element's value type: a bigint for the BigInt64/BigUint64 views,
      // a double for every other source.
      const valT: IrType = sourceT.kind === "bytes" ? bytesValueType(sourceT.elem) : F64;
      const value = varTarget
        ? L.declareHiddenLocal("%numiterValue", valT)
        : L.declareLocal(decl!.name as ts.Identifier, (decl!.name as ts.Identifier).text, valT, isLet);
      const valueRef: IrExpr = ref(value.id, valT);
      const blame: ts.Node = decl?.name ?? exprTargetNode ?? stmt.initializer;
      const head: IrStmt[] = [
        {
          kind: "if",
          cond: doneRef(),
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: ">=",
            left: indexRef(),
            right: sourceLength(),
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "assign",
              localId: state.doneLocalId,
              value: { kind: "boolLit", value: true, type: BOOL, loc },
              loc,
            },
            { kind: "break", loc },
          ],
          else_: null,
          loc,
        },
        {
          kind: "varDecl",
          localId: value.id,
          init: sourceValue(),
          loc,
        },
        {
          kind: "assign",
          localId: state.indexLocalId,
          value: { kind: "bin", op: "+", left: indexRef(), right: one, type: F64, loc },
          loc,
        },
        ...(varTarget
          ? [
              {
                kind: "assign",
                localId: varTarget.id,
                value: L.coerceInto(blame, valueRef, varTarget.type),
                loc,
              } satisfies IrStmt,
            ]
          : []),
      ];
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "while",
        cond: { kind: "boolLit", value: true, type: BOOL, loc },
        body: [...head, ...body],
        ...(labels && { labels }),
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** A DIRECT `s.matchAll(re)` call: a stdlib matchAll property call on a
   * string-typed receiver with one regex-typed argument (parens stripped).
   * The shape the companion-index machinery serves. */
  export function directMatchAllCallOf(L: Lowerer, e: ts.Expression): ts.CallExpression | null {
    let src = e;
    while (ts.isParenthesizedExpression(src)) src = src.expression;
    if (
      ts.isCallExpression(src) &&
      !src.questionDotToken &&
      src.arguments.length === 1 &&
      ts.isPropertyAccessExpression(src.expression) &&
      !src.expression.questionDotToken &&
      src.expression.name.text === "matchAll" &&
      L.isStdlibMember(src.expression) &&
      L.mapTypeOf(L.typeOf(src.expression.expression))?.kind === "string" &&
      L.mapTypeOf(L.typeOf(src.arguments[0]!))?.kind === "regex"
    ) {
      return src;
    }
    return null;
  }

/** `for (const m of s.matchAll(re))` — the companion-index desugar. The
   * eager drain (matchAllInto) fills the rows AND a number[] of each
   * match's UTF-16 start index in the same scan (a STORED drain arrives
   * with both already materialized — lowerVarStatement's interception);
   * the loop walks the rows by a hidden cursor, snapshotting the cursor
   * into a per-iteration local BEFORE it advances, so `continue` never
   * skips the advance. The body's `m.index` reads idxs[cursor-snapshot]
   * (registered by SYMBOL while the body lowers — shadowing declarations
   * have their own symbols and read normally; the companion is touched
   * only at an actual .index read). `.index` on a drain row is always a
   * number: every row matched, so `m.index ?? 0` folds to the number.
   *
   *   { const %midxs: number[] = []; const %mrows = matchAllInto(s, re, %midxs);
   *     let %miter = 0;
   *     while (%miter < %mrows.length) {
   *       const m = %mrows[%miter]; const %mcur = %miter; %miter += 1;
   *       <body — m.index reads %midxs[%mcur]> } }
   */
  function lowerForOfMatchAll(
    L: Lowerer,
    stmt: ts.ForOfStatement,
    call: ts.CallExpression | null,
    stored: { rows: IrExpr; idxsLocalId: string } | null,
  ): IrStmt {
    const list = stmt.initializer as ts.VariableDeclarationList;
    const decl = list.declarations[0]!;
    const name = decl.name as ts.Identifier;
    const loc = locOf(stmt);
    const rowT = arrayOf(STRING);
    const rowsT = arrayOf(rowT);
    const idxsT = arrayOf(F64);
    // Lower the drain OUTSIDE the loop's scope frame (its receiver/regex
    // belong to the enclosing scope).
    let rowsInit: IrExpr;
    let idxsLocalId: string;
    const prelude: IrStmt[] = [];
    if (call !== null) {
      const access = call.expression as ts.PropertyAccessExpression;
      const receiver = L.lowerExpr(access.expression);
      const re = L.lowerExpr(call.arguments[0]!);
      const idxs = L.declareHiddenLocal("%midxs", idxsT);
      idxsLocalId = idxs.id;
      prelude.push({
        kind: "varDecl",
        localId: idxs.id,
        init: { kind: "arrayLit", elems: [], type: idxsT, loc },
        loc,
      });
      L.regexRowsBuilt = true;
      rowsInit = {
        kind: "regexIntrinsic",
        method: "matchAllInto",
        receiver,
        args: [re, { kind: "varRef", localId: idxs.id, type: idxsT, loc }],
        type: rowsT,
        loc,
      };
    } else {
      rowsInit = stored!.rows;
      idxsLocalId = stored!.idxsLocalId;
    }
    L.scopes.push(new Map());
    try {
      const rows = L.declareHiddenLocal("%mrows", rowsT);
      const i = L.declareHiddenLocal("%miter", F64);
      i.mutable = true; // the cursor reassigns (hidden locals default const)
      const m = L.declareLocal(name, name.text, rowT, false);
      const cur = L.declareHiddenLocal("%mcur", F64);
      const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
      const rowsRef = (): IrExpr => ({ kind: "varRef", localId: rows.id, type: rowsT, loc });
      const head: IrStmt[] = [
        {
          kind: "varDecl",
          localId: m.id,
          init: { kind: "arrayGet", arr: rowsRef(), index: iRef(), type: rowT, loc },
          loc,
        },
        { kind: "varDecl", localId: cur.id, init: iRef(), loc },
        {
          kind: "assign",
          localId: i.id,
          value: { kind: "bin", op: "+", left: iRef(), right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc },
          loc,
        },
      ];
      const sym = L.checker.getSymbolAtLocation(name);
      if (sym) L.matchAllIndexBindings.set(sym, { idxsLocalId, curLocalId: cur.id });
      let body: IrStmt[];
      try {
        body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement));
      } finally {
        if (sym) L.matchAllIndexBindings.delete(sym);
      }
      return {
        kind: "block",
        body: [
          ...prelude,
          { kind: "varDecl", localId: rows.id, init: rowsInit, loc },
          { kind: "varDecl", localId: i.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
          {
            kind: "while",
            cond: {
              kind: "bin",
              op: "<",
              left: iRef(),
              right: { kind: "arrIntrinsic", method: "length", receiver: rowsRef(), args: [], type: F64, loc },
              type: BOOL,
              loc,
            },
            body: [...head, ...body],
            loc,
          },
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** `for (const ch of s)` over a STRING: JS's string iterator, which walks
   * code POINTS — each pass binds the whole character (a two-unit string
   * for astral chars, where charAt/slice would truncate the halves to
   * U+FFFD). Desugars over the UTF-16 cursor machinery: a hidden unit
   * index reads the character with the cpAt intrinsic and advances by ITS
   * length before the body runs (so `continue` never skips the advance):
   *
   *   { const %s = <expr>; let %i = 0;
   *     while (%i < %s.length) { const ch = cpAt(%s, %i); %i += ch.length; <body> } }
   *
   * Strings are immutable, so the length is stable and there is no
   * iterator state to unwind on throw; lone surrogates cannot occur in
   * storage (canonicalized to U+FFFD at creation — the documented
   * divergence), so every step lands on a character start. */
  /** for-of over a CLASS ITERABLE (classIteratorOf's shape) — the
   * iterator protocol as ordinary method calls:
   *
   *   { const %cit = <recv>; const %cii = %cit[Symbol.iterator]();
   *     while (true) {
   *       const %cir = %cii.next();
   *       if (%cir.done) break;          // when a done field exists
   *       const x = %cir.value;
   *       <body>
   *     } }
   *
   * A result record with NO done field never terminates — exactly JS
   * (undefined is falsy forever; Node loops forever too). No
   * IteratorClose: classIteratorOf already refused iterator classes
   * declaring return()/throw(), so a break exits with nothing to close.
   * `done: true` results bind nothing (the loop breaks before the value
   * read), matching JS's ignore-the-final-value rule. */
  function lowerForOfClassIterator(L: Lowerer, stmt: ts.ForOfStatement, iterable: IrExpr,
    cit: ClassIteratorInfo,
    labels?: string[],): IrStmt {
    let exprTarget: { id: string; type: IrType } | null = null;
    let exprTargetNode: ts.Identifier | null = null;
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      // `for (v of new MyStringIterator)` over a PRE-DECLARED identifier:
      // assign the existing binding per pass (the string head's rule).
      let target: ts.Node = stmt.initializer;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      if (ts.isIdentifier(target)) {
        exprTarget = L.resolveWritable(target);
        exprTargetNode = target;
      }
      if (!exprTarget) {
        L.unsupported(
          "SC1090",
          stmt.initializer,
          "for-of over a pre-declared variable (declare the loop variable in the loop: for (const x of ...))",
        );
      }
    }
    const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
    if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
    const decl = list ? list.declarations[0]! : null;
    if (decl && !ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
    const loc = locOf(stmt);
    L.scopes.push(new Map());
    try {
      const recv = L.declareHiddenLocal("%cit", iterable.type);
      const it = L.declareHiddenLocal("%cii", cit.iterT);
      const r = L.declareHiddenLocal("%cir", cit.resultT);
      const recvRef: IrExpr = { kind: "varRef", localId: recv.id, type: iterable.type, loc };
      const itRef = (): IrExpr => ({ kind: "varRef", localId: it.id, type: cit.iterT, loc });
      const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: cit.resultT, loc });
      const varTarget = exprTarget ?? (decl ? forOfVarTarget(L, decl) : null);
      const x = varTarget
        ? L.declareHiddenLocal("%vof", cit.valueT)
        : L.declareLocal(decl!.name as ts.Identifier, (decl!.name as ts.Identifier).text, cit.valueT, isLet);
      const xRef: IrExpr = { kind: "varRef", localId: x.id, type: cit.valueT, loc };
      const blame: ts.Node = decl?.name ?? exprTargetNode ?? stmt.initializer;
      const head: IrStmt[] = [
        { kind: "varDecl", localId: r.id, init: L.classIteratorNextCall(cit, itRef(), loc), loc },
        ...(cit.hasDone
          ? [
              {
                kind: "if",
                cond: { kind: "recordGet", obj: rRef(), shapeId: cit.resultT.shapeId, field: "done", type: BOOL, loc },
                then: [{ kind: "break", loc }],
                else_: null,
                loc,
              } satisfies IrStmt,
            ]
          : []),
        {
          kind: "varDecl",
          localId: x.id,
          init: { kind: "recordGet", obj: rRef(), shapeId: cit.resultT.shapeId, field: "value", type: cit.valueT, loc },
          loc,
        },
        ...(varTarget
          ? [{ kind: "assign", localId: varTarget.id, value: L.coerceInto(blame, xRef, varTarget.type), loc } satisfies IrStmt]
          : []),
      ];
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: recv.id, init: iterable, loc },
          { kind: "varDecl", localId: it.id, init: L.classIteratorOpenCall(cit, recvRef, loc), loc },
          {
            kind: "while",
            cond: { kind: "boolLit", value: true, type: BOOL, loc },
            body: [...head, ...body],
            ...(labels && { labels }),
            loc,
          },
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

  /** for-of over an ISLAND value (see lowerForOf's jsval arm): the
   * engine's iterator protocol desugared over jsOps —
   *
   *   it = iterNew(v);            // GetIterator (prelude; may throw)
   *   while (true) {
   *     r = it.next();            // callMethod
   *     if (truthy(r.done)) break;
   *     <bind loop var(s) from r.value>  // getProp
   *     ...body
   *   }
   *
   * The loop variable's ELEMENT is an island handle (jsval — exactly what
   * the checker's package-typed element maps to); identifier heads bind
   * it per iteration, destructuring heads run the jsval pattern desugar,
   * pre-declared and var heads keep their fences (the array path's
   * stories don't carry over mechanically). IteratorClose on early exit
   * (break/return out of a partial iteration calling it.return()) is NOT
   * run — a divergence only a custom island iterator with a return()
   * method can observe. */
  /** For-of over a CHECKED-DYNAMIC iterable: the source packs ONCE
   * through the spread walk (dyn.iterPack — dyn arrays element-by-
   * element, strings by code point, bytes by byte; a WRAPPED engine
   * value drains through the ENGINE's own iterator protocol via the
   * iter_drain arm; every other kind throws V8's not-iterable
   * TypeError, the identifier spelling when the head has one), then a
   * hidden index loop binds each element as a dyn value. The pack is an
   * eager SNAPSHOT (the matchAll stance): body mutations of a dyn-array
   * source don't extend the iteration where JS's live array iterator
   * would — documented divergence; engine sources drain through their
   * own protocol, so generators/Maps/Sets step exactly once like Node. */
  /** `if (the iterator is still open) await it.return()`; a rejection is dropped when a throw is already on its way out. */
  function asyncIteratorClose(L: Lowerer, packRef: () => IrExpr, threw: IrExpr | null, loc: SrcLoc): IrStmt {
    const awaited = (): IrExpr => awaitDynOf({ kind: "libCall", fn: "dyn.aiterClose", args: [packRef()], type: DYN, loc }, loc);
    const checked: IrStmt = {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "dyn.aiterClosed", args: [packRef(), awaited()], type: BOOL, loc },
      loc,
    };
    let close: IrStmt = checked;
    if (threw !== null) {
      const dropped = L.declareHiddenLocal("%dofclose", CAUGHT);
      const quiet: IrStmt = {
        kind: "tryCatch",
        tryBody: [{ kind: "exprStmt", expr: awaited(), loc }],
        catchBody: [],
        catchLocalId: dropped.id,
        finallyBody: null,
        loc,
      };
      close = { kind: "if", cond: threw, then: [quiet], else_: [checked], loc };
    }
    return { kind: "if", cond: { kind: "libCall", fn: "dyn.aiterLive", args: [packRef()], type: BOOL, loc }, then: [close], else_: null, loc };
  }

  /** `try { loop } catch (e) { threw = true; throw e } finally { close }`. */
  function asyncLoopWithClose(L: Lowerer, loop: IrStmt, threwId: string, close: IrStmt, loc: SrcLoc): IrStmt[] {
    const caught = L.declareHiddenLocal("%dofcaught", CAUGHT);
    return [
      { kind: "varDecl", localId: threwId, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
      {
        kind: "tryCatch",
        tryBody: [loop],
        catchBody: [
          { kind: "assign", localId: threwId, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
          { kind: "rethrow", localId: caught.id, loc },
        ],
        catchLocalId: caught.id,
        finallyBody: [close],
        loc,
      },
    ];
  }

  function lowerForOfDyn(L: Lowerer, stmt: ts.ForOfStatement, iterable: IrExpr, labels?: string[]): IrStmt {
    const loc = locOf(stmt);
    const head = stmt.expression;
    // V8's for-of CallPrinter spellings: named sources (identifiers and
    // plain property chains) read "<src> is not iterable", call heads
    // with a nameable callee "<callee> is not a function or its return
    // value is not iterable"; everything else keeps the runtime kind
    // wording. The runtime uses the spelling VERBATIM when non-empty.
    const headText = (e0: ts.Expression): string | null => {
      // Type syntax is erased before V8 prints the head (`n as any` reads `n`).
      let e = e0;
      while (ts.isAsExpression(e) || ts.isTypeAssertion(e) || ts.isNonNullExpression(e)) e = e.expression;
      if (ts.isIdentifier(e)) return e.text;
      if (ts.isPropertyAccessExpression(e) && !e.questionDotToken && ts.isIdentifier(e.name)) {
        const base = headText(e.expression);
        return base !== null ? `${base}.${e.name.text}` : null;
      }
      return null;
    };
    const headName = headText(head);
    let headCore: ts.Expression = head;
    while (ts.isAsExpression(headCore) || ts.isTypeAssertion(headCore) || ts.isNonNullExpression(headCore)) headCore = headCore.expression;
    const calleeName = ts.isCallExpression(headCore) ? headText(headCore.expression) : null;
    // `for await` runs the same element mechanics over an async iterator state: every step, and the close, are awaited.
    const isAsync = stmt.awaitModifier !== undefined;
    const spell = isAsync
      ? `${headName ?? calleeName ?? "value"} is not async iterable`
      : headName !== null
        ? `${headName} is not iterable`
        : calleeName !== null
          ? `${calleeName} is not a function or its return value is not iterable`
          : "";
    const pack = L.declareHiddenLocal("%dofit", DYN);
    const idx = L.declareHiddenLocal("%dofi", F64);
    idx.mutable = true;
    const packRef = (): IrExpr => ({ kind: "varRef", localId: pack.id, type: DYN, loc });
    const iRef = (): IrExpr => ({ kind: "varRef", localId: idx.id, type: F64, loc });
    const elemInit = (): IrExpr =>
      isAsync
        ? { kind: "libCall", fn: "dyn.aiterValue", args: [packRef()], type: DYN, loc }
        : { kind: "libCall", fn: "dyn.iterVal", args: [packRef(), iRef()], type: DYN, loc };
    L.scopes.push(new Map());
    try {
      const binds: IrStmt[] = [];
      if (!ts.isVariableDeclarationList(stmt.initializer)) {
        // Pre-declared heads: identifier targets assign the existing
        // binding once per pass (JS's shared-binding rule); literal
        // patterns run the destructuring-assignment machinery over the
        // dyn element; member targets keep the fence.
        let target: ts.Node = stmt.initializer;
        while (ts.isParenthesizedExpression(target)) target = target.expression;
        const tmp = L.declareHiddenLocal("%vof", DYN);
        binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
        const elemRef: IrExpr = { kind: "varRef", localId: tmp.id, type: DYN, loc };
        if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) {
          binds.push(lowerDestructuringAssign(L, target, elemRef, target, loc));
        } else if (ts.isIdentifier(target) && L.resolveWritable(target)) {
          const writable = L.resolveWritable(target)!;
          binds.push({
            kind: "assign",
            localId: writable.id,
            value: L.coerceInto(target, elemRef, writable.type),
            loc,
          });
        } else {
          L.unsupported(
            "SC1090",
            stmt.initializer,
            "for-of over a pre-declared variable (declare the loop variable in the loop: for (const x of ...))",
          );
        }
      } else {
        const list = stmt.initializer;
        if ((list.flags & ts.NodeFlags.Using) !== 0) {
          L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
        }
        const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
        const decl = list.declarations[0]!;
        if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
          const tmp = L.declareHiddenLocal("%destr", DYN);
          binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
          L.lowerBindingPattern(
            decl.name,
            () => ({ kind: "varRef", localId: tmp.id, type: DYN, loc }),
            DYN,
            isLet,
            binds,
          );
        } else if (ts.isIdentifier(decl.name)) {
          const varTarget = forOfVarTarget(L, decl);
          if (varTarget) {
            // `for (var x of d)`: the element mechanics stay on a hidden
            // per-iteration local; the body opens by assigning the ONE
            // hoisted var binding (the array head's rule).
            const tmp = L.declareHiddenLocal("%vof", DYN);
            binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
            binds.push({
              kind: "assign",
              localId: varTarget.id,
              value: L.coerceInto(decl.name, { kind: "varRef", localId: tmp.id, type: DYN, loc }, varTarget.type),
              loc,
            });
          } else {
            const local = L.declareLocal(decl.name, decl.name.text, DYN, isLet);
            binds.push({ kind: "varDecl", localId: local.id, init: elemInit(), loc });
          }
        } else {
          L.unsupported("SC1031", decl.name);
        }
      }
      // The iterator protocol (scr_dyn_iter_*): the eager kinds answer a packed array the loop indexes, anything else a lazy iterator state.
      // IteratorClose runs on EVERY abrupt completion (break, return, throw) through a try/finally around the loop, the generator
      // for-of's shape; an escaping LABELED jump cannot cross a finally, so such a body closes after the loop only (that one spelling skips
      // the close on the jump, the generator for-of's documented divergence).
      const wrap = !hasEscapingLabeledJump(stmt.statement);
      const body = wrap
        ? L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels))
        : L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      // Whether the loop is being left by a throw: AsyncIteratorClose then drops what return() answers.
      const threw = isAsync && wrap ? L.declareHiddenLocal("%dofthrew", BOOL) : null;
      if (threw !== null) threw.mutable = true;
      const close: IrStmt = isAsync
        ? asyncIteratorClose(L, packRef, threw === null ? null : { kind: "varRef", localId: threw.id, type: BOOL, loc }, loc)
        : { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.iterClose", args: [packRef()], type: BOOL, loc }, loc };
      const step: IrExpr = isAsync
        ? {
            kind: "libCall",
            fn: "dyn.aiterStep",
            args: [packRef(), awaitDynOf({ kind: "libCall", fn: "dyn.aiterNext", args: [packRef()], type: DYN, loc }, loc)],
            type: BOOL,
            loc,
          }
        : { kind: "libCall", fn: "dyn.iterStep", args: [packRef(), iRef()], type: BOOL, loc };
      const loop: IrStmt = {
        kind: "while",
        cond: { kind: "boolLit", value: true, type: BOOL, loc },
        body: [
          {
            kind: "if",
            cond: { kind: "unary", op: "!", operand: step, type: BOOL, loc },
            then: [{ kind: "break", loc }],
            else_: null,
            loc,
          },
          ...binds,
          {
            kind: "assign",
            localId: idx.id,
            value: { kind: "bin", op: "+", left: iRef(), right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc },
            loc,
          },
          ...body,
        ],
        ...(labels && { labels }),
        loc,
      };
      return {
        kind: "block",
        body: [
          {
            kind: "varDecl",
            localId: pack.id,
            init: {
              kind: "libCall",
              fn: isAsync ? "dyn.aiterOpen" : "dyn.iterOpen",
              args: [iterable, { kind: "strLit", value: spell, type: STRING, loc }],
              type: DYN,
              loc,
            },
            loc,
          },
          { kind: "varDecl", localId: idx.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
          ...(threw !== null
            ? asyncLoopWithClose(L, loop, threw.id, close, loc)
            : [wrap ? { kind: "tryCatch" as const, tryBody: [loop], catchBody: null, catchLocalId: null, finallyBody: [close], loc } : loop]),
          ...(wrap ? [] : [close]),
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

  function lowerForOfIsland(L: Lowerer, stmt: ts.ForOfStatement, iterable: IrExpr, labels?: string[]): IrStmt {
    const loc = locOf(stmt);
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      L.unsupported(
        "SC1090",
        stmt.initializer,
        "for-of over a package ('any') iterable with a pre-declared loop variable (declare it in the loop: for (const x of ...))",
      );
    }
    const list = stmt.initializer;
    if ((list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
    const decl = list.declarations[0]!;
    const itLocal = L.declareHiddenLocal("%vofit", JSVAL);
    const rLocal = L.declareHiddenLocal("%vofr", JSVAL);
    const itRef: IrExpr = { kind: "varRef", localId: itLocal.id, type: JSVAL, loc };
    const rRef: IrExpr = { kind: "varRef", localId: rLocal.id, type: JSVAL, loc };
    const valueOf: IrExpr = { kind: "jsOp", op: "getProp", name: "value", args: [rRef], type: JSVAL, loc };
    L.scopes.push(new Map());
    try {
      const binds: IrStmt[] = [];
      if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
        const tmp = L.declareHiddenLocal("%destr", JSVAL);
        binds.push({ kind: "varDecl", localId: tmp.id, init: valueOf, loc });
        L.lowerBindingPattern(
          decl.name,
          () => ({ kind: "varRef", localId: tmp.id, type: JSVAL, loc }),
          JSVAL,
          isLet,
          binds,
        );
      } else if (ts.isIdentifier(decl.name)) {
        if (forOfVarTarget(L, decl)) {
          L.unsupported("SC1090", decl.name, "for (var x of ...) over a package ('any') iterable (use const or let)");
        }
        const local = L.declareLocal(decl.name, decl.name.text, JSVAL, isLet);
        binds.push({ kind: "varDecl", localId: local.id, init: valueOf, loc });
      } else {
        L.unsupported("SC1031", decl.name);
      }
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: itLocal.id, init: { kind: "jsOp", op: "iterNew", args: [iterable], type: JSVAL, loc }, loc },
          {
            kind: "while",
            cond: { kind: "boolLit", value: true, type: BOOL, loc },
            body: [
              { kind: "varDecl", localId: rLocal.id, init: { kind: "jsOp", op: "callMethod", name: "next", args: [itRef], type: JSVAL, loc }, loc },
              {
                kind: "if",
                cond: { kind: "jsOp", op: "truthy", args: [{ kind: "jsOp", op: "getProp", name: "done", args: [rRef], type: JSVAL, loc }], type: BOOL, loc },
                then: [{ kind: "break", loc }],
                else_: null,
                loc,
              },
              ...binds,
              ...body,
            ],
            ...(labels && { labels }),
            loc,
          },
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

  function lowerForOfString(L: Lowerer, stmt: ts.ForOfStatement, iterable: IrExpr, labels?: string[]): IrStmt {
    let exprTarget: { id: string; type: IrType } | null = null;
    let exprTargetNode: ts.Identifier | null = null;
    let exprPattern: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression | null = null;
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      // `for (v of "hello")` over a PRE-DECLARED identifier: assign the
      // existing binding per pass (the array head's rule). PATTERN heads
      // (`for ([a] of "xy")`) destructure the per-iteration code point
      // through the string-source assignment lowerings; member targets
      // keep the fence.
      let target: ts.Node = stmt.initializer;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      if (ts.isIdentifier(target)) {
        exprTarget = L.resolveWritable(target);
        exprTargetNode = target;
      } else if (ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target)) {
        exprPattern = target;
      }
      if (!exprTarget && !exprPattern) {
        L.unsupported(
          "SC1090",
          stmt.initializer,
          "for-of over a pre-declared variable (declare the loop variable in the loop: for (const x of ...))",
        );
      }
    }
    const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
    if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
      L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
    }
    const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
    const decl = list ? list.declarations[0]! : null; // the grammar allows exactly one
    const loc = locOf(stmt);
    L.scopes.push(new Map());
    try {
      const s = L.declareHiddenLocal("%strof", STRING);
      const i = L.declareHiddenLocal("%iterof", F64);
      i.mutable = true; // the unit index reassigns (hidden locals default const)
      const sRef = (): IrExpr => ({ kind: "varRef", localId: s.id, type: STRING, loc });
      const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
      // `for (var c of str)`: the character mechanics stay on a hidden
      // per-iteration local; the body opens by assigning it into the ONE
      // hoisted var binding (see forOfVarTarget). Pre-declared expression
      // heads assign their existing binding the same way. PATTERN heads
      // (`for (const [half] of "😀x")`) destructure the per-iteration
      // code point through the string-source pattern lowerings — each
      // element is a genuine one-code-point string.
      const declPattern =
        decl !== null && !ts.isIdentifier(decl.name)
          ? (decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern)
          : null;
      const varTarget = exprTarget ?? (decl && !declPattern ? forOfVarTarget(L, decl) : null);
      const ch = varTarget || declPattern || exprPattern
        ? L.declareHiddenLocal("%vof", STRING)
        : L.declareLocal(decl!.name as ts.Identifier, (decl!.name as ts.Identifier).text, STRING, isLet);
      const chRef: IrExpr = { kind: "varRef", localId: ch.id, type: STRING, loc };
      const head: IrStmt[] = [
        {
          kind: "varDecl",
          localId: ch.id,
          init: { kind: "strIntrinsic", method: "cpAt", receiver: sRef(), args: [iRef()], type: STRING, loc },
          loc,
        },
        ...(varTarget
          ? [{ kind: "assign", localId: varTarget.id, value: L.coerceInto(decl?.name ?? exprTargetNode!, chRef, varTarget.type), loc } satisfies IrStmt]
          : []),
        {
          kind: "assign",
          localId: i.id,
          value: {
            kind: "bin",
            op: "+",
            left: iRef(),
            right: { kind: "strIntrinsic", method: "length", receiver: chRef, args: [], type: F64, loc },
            type: F64,
            loc,
          },
          loc,
        },
      ];
      if (declPattern) {
        L.lowerBindingPattern(declPattern, () => chRef, STRING, isLet, head);
      }
      if (exprPattern) {
        head.push(lowerDestructuringAssign(L, exprPattern, chRef, exprPattern, loc));
      }
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: s.id, init: iterable, loc },
          { kind: "varDecl", localId: i.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
          {
            kind: "while",
            cond: {
              kind: "bin",
              op: "<",
              left: iRef(),
              right: { kind: "strIntrinsic", method: "length", receiver: sRef(), args: [], type: F64, loc },
              type: BOOL,
              loc,
            },
            body: [...head, ...body],
            // The labels ride the WHILE (continue re-enters at its
            // condition — the cursor already advanced in head, so a
            // labeled continue never re-reads a character).
            ...(labels && { labels }),
            loc,
          },
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** for-in loops. The key set is Node's own-enumerable-keys walk, lowered
   * per receiver kind:
   * - RECORDS (fixed shapes): iteration over exactly the keys Object.keys
   *   answers — the shared interned keys helper (recordKeysArrayCall):
   *   declaration order, fields holding the undefined arm of their union
   *   skipped at runtime (SEMANTICS.md 37's rules verbatim). The key list
   *   snapshots at loop entry, which IS Node's for-in contract for keys
   *   ADDED during the walk (never visited); fixed shapes cannot lose keys
   *   mid-loop (no delete), so the snapshot is exact.
   * - INDEX-SIGNATURE shapes: the same Object.keys hybrid/pure walk
   *   (declared fields first, then the overflow in JS own-key order —
   *   objectIterOverIndexShape's "keys" arm, same intern key). Adds during
   *   the loop are correctly NOT visited (the snapshot); PURE shapes —
   *   the one record kind where `delete obj[k]` is lowered — additionally
   *   guard every visit with a live presence test, Node's HasProperty
   *   re-check, so keys deleted before their turn are skipped exactly
   *   like Node.
   * - ARRAYS: Node's canonical ascending index strings. The key set
   *   snapshots at entry (pushes during the body are NOT visited — V8's
   *   own-keys snapshot, verified against Node) while each visit re-checks
   *   presence (i < live length), so pops during the body skip exactly
   *   like Node. Sparse arrays cannot exist here (hole creation traps).
   * - globalThis: the harness's leaked-globals sweep — a compiled binary's
   *   global bindings are compile-time names, never enumerable runtime
   *   properties, so the enumeration is honestly EMPTY (zero iterations;
   *   the body typechecked but never evaluates — SEMANTICS.md documents
   *   the divergence).
   * - class instances fence: which keys exist on one depends on runtime
   *   property creation (unset declared fields, useDefineForClassFields)
   *   that the struct model does not track — named, not guessed.
   * Bindings mirror for-of's: const/let declare the per-iteration string
   * local, `var` assigns the hoisted shared slot, a pre-declared
   * identifier target assigns per pass; destructuring heads are tsc
   * errors. */
  /** True when a class's instances enumerate exactly through the dyn member table:
   * no class in its chain is a runtime stream class (an Error root is exact: scr_dyn_class.c dyn_cls_ops_walk_error; the same conditions the
   * runtime gate checks). */
  function classEnumerableForIn(L: Lowerer, className: string): boolean {
    for (let info: ClassInfo | null | undefined = L.classes.get(className); info; info = info.base) {
      const n = info.def.name;
      // EventEmitter roots are modelled (scr_dyn_forin_keys walks EventEmitter.prototype's keys); an Error root is exact too (scr_dyn_class.c dyn_cls_ops_walk_error lists it in creation order).
      if (RUNTIME_STREAM_CLASSES.has(n)) return false;
      // A run-time property table walks exactly (dyn walk: the emitter's own keys, the members, then the table's
      // enumerable keys; scr_dyn_class.c dyn_cls_props_keys).
      if (protoKeyWritten(info)) return false;
    }
    return true;
  }

  /** True when the program writes a run-time key onto C.prototype (`C.prototype[k] = v`) or defines a
   * property on it (`Object.defineProperty(C.prototype, ...)`): an enumerable prototype key that the
   * dyn walk does not model, so for-in over an instance would omit it (Node visits it). Scanned in the
   * class's own source file, the one a prototype write sits beside in practice. */
  function protoKeyWritten(info: ClassInfo): boolean {
    const decl = info.decl;
    const name = decl?.name?.text;
    if (decl == null || name === undefined) return false;
    const sf = decl.getSourceFile();
    const isProtoOf = (e: ts.Expression): boolean =>
      ts.isPropertyAccessExpression(e) && e.name.text === "prototype" && ts.isIdentifier(e.expression) && e.expression.text === name;
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isElementAccessExpression(n.left) && isProtoOf(n.left.expression) &&
        !ts.isStringLiteral(n.left.argumentExpression)
      ) {
        found = true;
        return;
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === "defineProperty" && n.arguments.length > 0 && isProtoOf(n.arguments[0]!)) {
        found = true;
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
  }

  export function lowerForIn(L: Lowerer, stmt: ts.ForInStatement): IrStmt {
    refuseWebCryptoIntrospection(L, stmt.expression, "for...in");
    const labels = L.takeLabels();
    const loc = locOf(stmt);
    // `require('buffer')` as a value (the module object, a checked-dynamic record of its fourteen
    // enumerable keys): the dyn walk, which lists the keys in Node's order.
    if (isJsSourceFile(stmt.getSourceFile()) && !L.dynamic && L.builtinNamespaceModuleOf(stmt.expression) === "buffer") {
      return lowerForInDyn(L, stmt, labels);
    }
    if (stdlibGlobalNameOf(L, stmt.expression) === "globalThis") {
      return { kind: "block", body: [], loc };
    }
    // A `const T = require("./table.js")` binding walked as a value: the
    // table's checked-dynamic snapshot (cjsRequireBindingValueOf).
    if (
      ts.isIdentifier(stmt.expression) &&
      L.builtinNamespaceModuleOf(stmt.expression) === null &&
      L.cjsLocalModuleBindingOf(stmt.expression)
    ) {
      return lowerForInDyn(L, stmt, labels);
    }
    const recvT = L.mapTypeOf(L.typeOf(stmt.expression));
    if (recvT?.kind === "array") return lowerForInArray(L, stmt, labels);
    if (recvT?.kind === "record") {
      const shape = L.shapes.get(recvT.shapeId);
      if (shape && !shape.tuple) {
        const receiver = L.lowerExpr(stmt.expression);
        L.noteKeyEnumeration(receiver, loc, "for-in");
        // A value already held checked-dynamic under a record type (http.STATUS_CODES): the dyn walk.
        if (receiver.type.kind === "dyn") return lowerForInDyn(L, stmt, labels);
        if (receiver.type.kind !== "record") L.badType(stmt.expression, L.typeOf(stmt.expression));
        const rShape = L.shapes.get(receiver.type.shapeId);
        if (!rShape) throw new Error(`lowerer bug: unknown shape ${receiver.type.shapeId}`);
        // Accessor-carrying shapes: Node's for-in visits the accessor
        // NAMES (own enumerable properties) — the static key walk omits
        // them (accessor slots live outside declaredOrder), so the loop
        // fences rather than silently skip keys.
        if (shapeHasAccessorSlots(rShape)) {
          L.unsupported(
            "SC1090",
            stmt.expression,
            "for-in over a shape carrying get/set accessor properties (Node visits the accessor names — the static key walk cannot; read the properties explicitly)",
          );
        }
        const keysT: IrType & { kind: "array" } = { kind: "array", elem: STRING };
        if (rShape.indexValue && rShape.fields.length === 0) {
          // PURE index-signature shape — the one record kind whose keys
          // can DISAPPEAR mid-walk (`delete obj[k]` is lowered for it):
          // bind the receiver once and guard every visit with live
          // presence, Node's HasProperty re-check (a key deleted before
          // its turn is skipped; the snapshot still bounds adds).
          const recv = L.declareHiddenLocal("%inrec", receiver.type);
          const shapeId = receiver.type.shapeId;
          const recvRef = (): IrExpr => ({ kind: "varRef", localId: recv.id, type: receiver.type, loc });
          const keys = objectIterOverIndexShape(L, stmt.expression, "keys", receiver.type, rShape, recvRef(), keysT, loc);
          const guard = (kRef: IrExpr): IrExpr => ({
            kind: "arrIntrinsic",
            method: "includes",
            receiver: { kind: "recordOvfKeys", obj: recvRef(), shapeId, type: keysT, loc },
            args: [kRef],
            type: BOOL,
            loc,
          });
          const loop = lowerForInOverKeys(L, stmt, keys, labels, guard);
          return {
            kind: "block",
            body: [{ kind: "varDecl", localId: recv.id, init: receiver, loc }, loop],
            loc,
          };
        }
        // Fixed and hybrid shapes cannot lose keys mid-walk (no delete;
        // an undefined-arm write agrees with the snapshot under the
        // SEMANTICS.md 37 stance), so the snapshot alone is exact.
        const keys = rShape.indexValue
          ? objectIterOverIndexShape(L, stmt.expression, "keys", receiver.type, rShape, receiver, keysT, loc)
          : recordKeysArrayCall(L, receiver, receiver.type, rShape, loc);
        return lowerForInOverKeys(L, stmt, keys, labels);
      }
      L.unsupported(
        "SC1052",
        stmt.expression,
        "for-in over tuples (the positions are fixed — a for loop over indices reads them)",
      );
    }
    if (recvT?.kind === "union") {
      const u = lowerForInUnion(L, stmt, labels);
      if (u) return u;
    }
    if (recvT?.kind === "dyn") return lowerForInDyn(L, stmt, labels);
    // A receiver whose checker type maps to nothing (an `any`/`unknown`
    // parameter, an object with an untyped member): the value is checked-dynamic at run time, and the walk is
    // the dyn walk's -- a lowered value of another kind falls through to the
    // refusals below.
    if (recvT === null) {
      const probe = probeLower(L, stmt.expression);
      if (probe?.type.kind === "dyn") return lowerForInDyn(L, stmt, labels);
    }
    if (recvT?.kind === "object") {
      // A class instance walks its OWN keys through the dyn member table: the
      // instance's own-property order (declared fields, then the inferred fields in
      // the order the instance wrote them) is the runtime's, exactly as Object.keys
      // reads it. Classes whose enumeration the runtime fences (a stream, emitter
      // or error root, or a run-time property table) keep the compile-time refusal:
      // the walk would only throw there.
      if (classEnumerableForIn(L, recvT.className)) return lowerForInDyn(L, stmt, labels);
      L.unsupported(
        "SC1052",
        stmt.expression,
        "for-in over class instances whose class chain roots in a runtime stream, emitter or error class, or carries a run-time property table (the runtime fences their key walk)",
      );
    }
    // Any other receiver the checked-dynamic tree can hold (a Map, a Set, a Date, a typed array, a Buffer, a function, a promise, a RegExp): the dyn walk,
    // which lists the receiver's own enumerable string keys and whatever it inherits, as Object.keys and the any-typed loop do.
    {
      const probe = probeLower(L, stmt.expression);
      if (probe !== null && probe.type.kind !== "void" && canConvertToDyn(probe.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
        return lowerForInDyn(L, stmt, labels);
      }
    }
    L.unsupported(
      "SC1052",
      stmt.expression,
      `for-in over '${L.checker.typeToString(L.typeOf(stmt.expression))}' receivers (records, index-signature shapes, arrays, and globalThis enumerate)`,
    );
  }

/** for-in over a UNION of fixed record shapes — the same key walk the
   * single-record arm runs, chosen by the value's runtime TAG.
   *
   * Every arm of a lowered union carries its own shape, so "which keys does
   * this value have" has one answer PER ARM and no answer for the union: the
   * key list is the arm's, selected by the tag the value already carries.
   * The receiver binds to a hidden local first, so the chain of tag tests
   * reads it exactly once (JS evaluates the for-in operand once), and each
   * arm's list comes from recordKeysArrayCall — the SAME interned helper the
   * single-record path uses, so the undefined-arm skip (SEMANTICS.md 37) and
   * declaration order are the record arm's, unchanged, not a second stance.
   *
   * A UNIT arm contributes an EMPTY list, which is Node exactly: `for (const
   * k in undefined) {}` and `for (const k in null) {}` are legal and iterate
   * zero times — unlike the `in` OPERATOR, which throws on them. Such an arm
   * is one the checker narrowed away while the lowered union still carries
   * it, and giving it zero iterations costs no trust in the narrowing.
   *
   * A HYBRID arm (declared fields beside an index signature) walks with
   * objectIterOverIndexShape instead — the same call the single-record
   * path makes for the same shape — so the per-arm list is still the arm's
   * own and still selected by its tag.
   *
   * Declines — leaving the fence exactly as it stands — for anything whose
   * per-arm answer is not one of those two walks: tuples (fixed
   * positions), PURE index arms (their keys can disappear mid-walk, so
   * they need the per-visit live-presence guard, which is a property of
   * the arm and not of the loop), accessor-carrying shapes (the
   * single-record path fences on those too — Node visits the accessor
   * names and the static walk cannot), arrays, classes and dyn. */
  function lowerForInUnion(L: Lowerer, stmt: ts.ForInStatement, labels: string[] | undefined): IrStmt | null {
    const loc = locOf(stmt);
    const receiver = L.lowerExpr(stmt.expression);
    // An arm is walkable when its keys have a per-arm answer. A FIXED
    // shape's is recordKeysArrayCall's; a HYBRID one's (declared fields
    // beside an index signature) is objectIterOverIndexShape's, which is
    // exactly what the single-record path above already runs for the same
    // shape — the union path declined it only because the classifier had
    // one answer kind. A PURE index arm keeps the fence: its walk
    // additionally needs the per-visit live-presence guard (its keys can
    // DISAPPEAR mid-walk — `delete obj[k]` is lowered for it), and that
    // guard is a property of the ARM while the loop has only one.
    const walkable = (t: IrType): IrRecordShape | null => {
      if (t.kind !== "record") return null;
      const s = L.shapes.get(t.shapeId);
      if (!s || s.tuple || shapeHasAccessorSlots(s)) return null;
      if (s.indexValue && s.fields.length === 0) return null;
      return s;
    };
    // A union-typed SLOT whose value lowered to ONE arm (an object literal
    // built directly at its arm, `{...} as A | B`): there is no tag to
    // dispatch on and no union to narrow, so it is the single-record walk,
    // reached here only because the CHECKER's type is the union and the
    // record branch above never ran.
    if (receiver.type.kind === "record") {
      const only = walkable(receiver.type);
      if (!only) return null;
      const keys = only.indexValue
        ? objectIterOverIndexShape(L, stmt.expression, "keys", receiver.type, only, receiver, { kind: "array", elem: STRING }, loc)
        : recordKeysArrayCall(L, receiver, receiver.type, only, loc);
      return lowerForInOverKeys(L, stmt, keys, labels);
    }
    if (receiver.type.kind !== "union") return null;
    const unionId = receiver.type.unionId;
    const arms = L.unions.get(unionId)?.arms ?? [];
    if (arms.length === 0) return null;
    type ArmPlan = { tag: number; arm: IrType; shape: IrRecordShape | null };
    const plans: ArmPlan[] = [];
    for (const arm of arms) {
      const tag = L.armTag(unionId, arm);
      if (tag < 0) return null;
      if (isUnitType(arm)) {
        plans.push({ tag, arm, shape: null });
        continue;
      }
      const shape = walkable(arm);
      if (!shape) return null;
      plans.push({ tag, arm, shape });
    }
    const keysT: IrType & { kind: "array" } = { kind: "array", elem: STRING };
    const recvLocal = L.declareHiddenLocal("%inunion", receiver.type);
    const recvRef = (): IrExpr => ({ kind: "varRef", localId: recvLocal.id, type: receiver.type, loc });
    const emptyKeys = (): IrExpr => ({ kind: "arrayLit", elems: [], type: keysT, loc });
    // Built back to front: the innermost else is the empty list, so no arm
    // claims the answer for a tag it did not test.
    let keys: IrExpr = emptyKeys();
    for (let i = plans.length - 1; i >= 0; i -= 1) {
      const plan = plans[i]!;
      const armKeys =
        plan.shape === null || plan.arm.kind !== "record"
          ? emptyKeys()
          : plan.shape.indexValue
            ? objectIterOverIndexShape(
                L,
                stmt.expression,
                "keys",
                plan.arm,
                plan.shape,
                { kind: "unionNarrow", unionId, tag: plan.tag, value: recvRef(), type: plan.arm, loc },
                keysT,
                loc,
              )
            : recordKeysArrayCall(
                L,
                { kind: "unionNarrow", unionId, tag: plan.tag, value: recvRef(), type: plan.arm, loc },
                plan.arm,
                plan.shape,
                loc,
              );
      keys = {
        kind: "ternary",
        cond: { kind: "unionIsTag", unionId, tag: plan.tag, negated: false, value: recvRef(), type: BOOL, loc },
        then: armKeys,
        else_: keys,
        type: keysT,
        loc,
      };
    }
    const loop = lowerForInOverKeys(L, stmt, keys, labels);
    return { kind: "block", body: [{ kind: "varDecl", localId: recvLocal.id, init: receiver, loc }, loop], loc };
  }

/** The record arms' shared tail: a for-of over the snapshotted keys array
   * with for-in's binding forms. `guard` (pure index shapes) wraps each
   * visit — writes to shared bindings and the body itself — in a live
   * presence test, so a skipped key never assigns the binding either
   * (Node: the loop variable only ever holds VISITED keys). */
  function lowerForInOverKeys(
    L: Lowerer,
    stmt: ts.ForInStatement,
    keys: IrExpr,
    labels: string[] | undefined,
    guard?: (kRef: IrExpr) => IrExpr,
  ): IrStmt {
    const loc = locOf(stmt);
    const visit = (keyLocalId: string, writes: IrStmt[], body: IrStmt[]): IrStmt[] => {
      if (!guard) return [...writes, ...body];
      const kRef: IrExpr = { kind: "varRef", localId: keyLocalId, type: STRING, loc };
      return [{ kind: "if", cond: guard(kRef), then: [...writes, ...body], else_: null, loc }];
    };
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      // `for (k in obj)` over a PRE-DECLARED writable binding: one shared
      // binding assigned once per pass, exactly for-of's rule.
      let target: ts.Node = stmt.initializer;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      if (ts.isIdentifier(target)) {
        const writable = L.resolveWritable(target);
        if (writable) {
          const tmp = L.declareHiddenLocal("%kin", STRING);
          const write: IrStmt = {
            kind: "assign",
            localId: writable.id,
            value: L.coerceInto(target, { kind: "varRef", localId: tmp.id, type: STRING, loc }, writable.type),
            loc,
          };
          const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
          return { kind: "forOf", localId: tmp.id, iterable: keys, body: visit(tmp.id, [write], body), ...(labels && { labels }), loc };
        }
      }
      L.unsupported(
        "SC1090",
        stmt.initializer,
        "for-in over this assignment target (declare the key in the head — for (const k in obj) — or assign a plain declared variable)",
      );
    }
    const list = stmt.initializer;
    const decl = list.declarations[0]!; // the grammar allows exactly one
    if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
    L.scopes.push(new Map());
    try {
      // `for (var k in obj)`: the key lands in a hidden per-iteration
      // local and the body opens by assigning the one hoisted binding.
      const varTarget = forOfVarTarget(L, decl);
      if (varTarget) {
        const tmp = L.declareHiddenLocal("%kin", STRING);
        const write: IrStmt = {
          kind: "assign",
          localId: varTarget.id,
          value: L.coerceInto(decl.name, { kind: "varRef", localId: tmp.id, type: STRING, loc }, varTarget.type),
          loc,
        };
        const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
        return { kind: "forOf", localId: tmp.id, iterable: keys, body: visit(tmp.id, [write], body), ...(labels && { labels }), loc };
      }
      const local = L.declareLocal(decl.name, decl.name.text, STRING, isLet);
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return { kind: "forOf", localId: local.id, iterable: keys, body: visit(local.id, [], body), ...(labels && { labels }), loc };
    } finally {
      L.scopes.pop();
    }
  }

/** for-in over an ARRAY: Node's canonical ascending index strings.
   *
   *   { const %inarr = <expr>; const %inlen = %inarr.length;
   *     for (let %ini = 0; %ini < %inlen; %ini += 1) {
   *       if (%ini < %inarr.length) { const k = String(%ini); <body> } } }
   *
   * The length SNAPSHOT bounds the walk (keys added during the body are
   * not visited — V8's own-keys snapshot, verified against Node) and the
   * live-length guard is the per-visit presence check (keys removed by
   * pops are skipped, exactly Node's HasProperty re-check; indices are
   * dense, so `i < length` IS presence). */
  function lowerForInArray(L: Lowerer, stmt: ts.ForInStatement, labels: string[] | undefined): IrStmt {
    const loc = locOf(stmt);
    const arrExpr = L.lowerExpr(stmt.expression);
    if (arrExpr.type.kind !== "array") L.badType(stmt.expression, L.typeOf(stmt.expression));
    L.scopes.push(new Map());
    try {
      const arr = L.declareHiddenLocal("%inarr", arrExpr.type);
      const len = L.declareHiddenLocal("%inlen", F64);
      const i = L.declareHiddenLocal("%ini", F64);
      i.mutable = true;
      const arrRef = (): IrExpr => ({ kind: "varRef", localId: arr.id, type: arrExpr.type, loc });
      const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
      const liveLen = (): IrExpr => ({
        kind: "arrIntrinsic",
        method: "length",
        receiver: arrRef(),
        args: [],
        type: F64,
        loc,
      });
      const keyInit: IrExpr = { kind: "toString", operand: iRef(), type: STRING, loc };

      // The three binding forms, sharing the per-visit key declaration.
      let keyDecl: IrStmt;
      let writes: IrStmt[] = [];
      if (!ts.isVariableDeclarationList(stmt.initializer)) {
        let target: ts.Node = stmt.initializer;
        while (ts.isParenthesizedExpression(target)) target = target.expression;
        const writable = ts.isIdentifier(target) ? L.resolveWritable(target) : null;
        if (!writable) {
          L.unsupported(
            "SC1090",
            stmt.initializer,
            "for-in over this assignment target (declare the key in the head — for (const k in arr) — or assign a plain declared variable)",
          );
        }
        const tmp = L.declareHiddenLocal("%kin", STRING);
        keyDecl = { kind: "varDecl", localId: tmp.id, init: keyInit, loc };
        writes = [
          {
            kind: "assign",
            localId: writable.id,
            value: L.coerceInto(target as ts.Expression, { kind: "varRef", localId: tmp.id, type: STRING, loc }, writable.type),
            loc,
          },
        ];
      } else {
        const decl = stmt.initializer.declarations[0]!;
        if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
        const isLet =
          (stmt.initializer.flags & ts.NodeFlags.Let) !== 0 ||
          (stmt.initializer.flags & ts.NodeFlags.BlockScoped) === 0;
        const varTarget = forOfVarTarget(L, decl);
        if (varTarget) {
          const tmp = L.declareHiddenLocal("%kin", STRING);
          keyDecl = { kind: "varDecl", localId: tmp.id, init: keyInit, loc };
          writes = [
            {
              kind: "assign",
              localId: varTarget.id,
              value: L.coerceInto(decl.name, { kind: "varRef", localId: tmp.id, type: STRING, loc }, varTarget.type),
              loc,
            },
          ];
        } else {
          const local = L.declareLocal(decl.name, decl.name.text, STRING, isLet);
          keyDecl = { kind: "varDecl", localId: local.id, init: keyInit, loc };
        }
      }

      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: arr.id, init: arrExpr, loc },
          { kind: "varDecl", localId: len.id, init: liveLen(), loc },
          {
            kind: "for",
            init: { kind: "varDecl", localId: i.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
            cond: {
              kind: "bin",
              op: "<",
              left: iRef(),
              right: { kind: "varRef", localId: len.id, type: F64, loc },
              type: BOOL,
              loc,
            },
            update: {
              kind: "assign",
              localId: i.id,
              value: { kind: "bin", op: "+", left: iRef(), right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc },
              loc,
            },
            body: [
              {
                kind: "if",
                // for-in visits OWN keys: an index in range whose slot is not a HOLE.
                cond: { kind: "arrIntrinsic", method: "hasSlot", receiver: arrRef(), args: [iRef()], type: BOOL, loc },
                then: [keyDecl, ...writes, ...body],
                else_: null,
                loc,
              },
            ],
            ...(labels && { labels }),
            loc,
          },
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** for-in over a CHECKED-DYNAMIC receiver. `object` — the NonPrimitive
   * top type, which tsc admits every record, array, function and class
   * instance into — and `unknown` both map to dyn (types.ts's
   * NonPrimitive/Unknown arms), so a value whose declared type is either
   * of them has a key set that is only knowable at RUN time. Before this
   * arm both fenced SC1052 at lowerForIn's final fallback, printing the
   * checker's own type text ("for-in over 'object' receivers").
   *
   *   { const %indyn = <expr>;
   *     if (!nullish(%indyn)) {
   *       const %inkeys = <string[]>(dyn.objKeys(%indyn));
   *       for (const k of %inkeys) {
   *         if (dyn.hasOwn(%indyn, k)) { <body> } } } }
   *
   * The key list is `scr_dyn_obj_keys` — EXACTLY the list `Object.keys`
   * answers for the same value, which is already this project's answer
   * for every one of these runtime kinds and is not a second stance: an
   * OBJ's own enumerable members in JS own-key order (the shared
   * projection, integer-like keys first), an ARR's and a BYTES' ascending
   * index strings and never `length` (Node's is non-enumerable, and the
   * own-NAMES walk that DOES append it is a different helper), a STR's
   * code-unit indices, a FUNC's property table minus the three keys Node
   * makes non-enumerable, and the EMPTY list for every scalar and every
   * handle. An island-held value routes to the ENGINE's own walk.
   *
   * NULLISH is the one kind where for-in and Object.keys DISAGREE, and it
   * is why this cannot simply be the keys call: `Object.keys(null)` throws
   * Node's TypeError and so does the walk behind it, while
   * `for (const k in null) {}` is legal and iterates zero times. The
   * correction is a dynTest at the site, not a change to the runtime —
   * the walk's throw is right for its other caller.
   *
   * SNAPSHOT + PER-VISIT PRESENCE, the same pair the PURE index-signature
   * arm above runs and for the same reason: a dyn object is the other
   * record kind whose keys can DISAPPEAR mid-walk. The list snapshots at
   * loop entry, so keys added during the body are not visited (V8's
   * own-keys snapshot); every visit re-checks `dyn.hasOwn`, Node's
   * HasProperty re-check, so a key deleted before its turn is skipped.
   * `hasOwn` differs from the keys walk by ENUMERABILITY only, and every
   * key asked about here came OUT of the keys walk, so the two can only
   * disagree about a key that was removed — which is the question being
   * asked.
   *
   * TWO divergences, both INHERITED and both measured rather than argued,
   * so that neither is discovered later as if this arm had introduced it:
   *
   * (1) Node's for-in also visits INHERITED enumerable properties, and a
   * checked-dynamic object has no prototype chain to inherit any from.
   * That is the same model `Object.keys`, the `in` operator and a keyed
   * read already carry (SEMANTICS.md), so no receiver can tell this arm
   * apart from them.
   *
   * (2) A RECORD reaching an `object` slot converts through `dynFrom`,
   * which is a static COPY (the two representations cannot alias — the
   * emitter marks the copy so a WRITE through it refuses loudly). The walk
   * therefore sees the copy, so a `delete` performed on the ORIGINAL
   * record while the loop is running is not skipped. Measured on
   * `d9c00e5a` with no for-in involved at all: after `delete o["c"]`,
   * `Object.keys(o)` answers ["a","b"] and `Object.keys(o as object)`
   * answers ["a","b","c"], where Node answers ["a","b"] for both. The
   * per-visit `hasOwn` guard below is still the right code — it is exact
   * whenever the receiver IS the dyn everyone else holds, which is every
   * receiver that did not come through a converter — and it is simply
   * powerless against a snapshot taken before the loop started. */
  function lowerForInDyn(L: Lowerer, stmt: ts.ForInStatement, labels: string[] | undefined): IrStmt {
    const loc = locOf(stmt);
    let recv = L.lowerExpr(stmt.expression);
    if (recv.type.kind !== "dyn") recv = { kind: "dynFrom", value: recv, type: DYN, loc };
    const d = L.declareHiddenLocal("%indyn", DYN);
    const dRef = (): IrExpr => ({ kind: "varRef", localId: d.id, type: DYN, loc });
    // The walk answers a checked-dynamic list; the loop's key binding is a
    // STRING, so the list crosses the validated exit exactly once, at loop
    // entry, rather than per visit. It cannot fail — every element the
    // walk pushes is a dyn string — but it is the same exit every other
    // dyn-to-typed read takes, not a special case that skips one.
    const keys = L.coerceInto(
      stmt.expression,
      { kind: "libCall", fn: "dyn.forInKeys", args: [dRef()], type: DYN, loc },
      arrayOf(STRING),
    );
    // One condition per visit: Node's HasProperty re-check (see the SNAPSHOT note). A key the walk listed is visited while the receiver
    // still has it, whatever it holds: an own key holding `undefined` is a key (`for (const k in {u: undefined})` visits `u`), and
    // the checked-dynamic tree keeps the two cases apart (its undefined kind is a stored value, an omitted key is not stored). A
    // record that crossed into the tree publishes only the members it HAS (the converter's presence-gated store), so a record whose
    // optional members were omitted lists none of them, as before.
    const guard = (kRef: IrExpr): IrExpr => ({
      kind: "logical",
      op: "||",
      // An inherited enumerable key of an EventEmitter-rooted instance (EventEmitter.prototype's keys):
      // visited as long as no member shadows it. These keys are not own properties, so the own-key
      // checks below do not apply to them.
      left: { kind: "libCall", fn: "dyn.forInCertain", args: [dRef(), kRef], type: BOOL, loc },
      right: { kind: "libCall", fn: "dyn.forInPlain", args: [dRef(), kRef], type: BOOL, loc },
      type: BOOL,
      loc,
    });
    const loop = lowerForInOverKeys(L, stmt, keys, labels, guard);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: d.id, init: recv, loc },
        {
          kind: "if",
          cond: { kind: "dynTest", test: "nullish", negated: true, value: dRef(), type: BOOL, loc },
          then: [loop],
          else_: null,
          loc,
        },
      ],
      loc,
    };
  }

/** `for await (const chunk of process.stdin)` — the ONE lowered async
   * iteration: piped stdin, chunk by chunk. Desugars to a while-true
   * whose every pass awaits the runtime's next-chunk promise (the loop
   * fulfills it when fd 0 delivers) and exits on the EMPTY sentinel — a
   * POSIX read never yields an empty data chunk, so EOF is the only way
   * to see one. Awaiting parks the fiber like any await, so timers and
   * other fibers interleave with the reads exactly as in Node; the loop
   * variable is a fresh const Uint8Array binding per iteration. Async
   * function bodies and async module initializers can host it (the await
   * parks their fiber). */
  function lowerForAwaitStdin(L: Lowerer, stmt: ts.ForOfStatement): IrStmt {
    if (!L.ctx.isAsync) {
      L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
    }
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      L.unsupported(
        "SC1090",
        stmt.initializer,
        "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const chunk of ...))",
      );
    }
    const list = stmt.initializer;
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
    // `for await (var chunk of ...)`: the chunk binding is per-await
    // machinery (a fresh value each pass, fiber-parked in between) —
    // threading it through a shared hoisted slot has no user yet.
    if (!isConst && !isLet) L.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
    const decl = list.declarations[0]!; // the grammar allows exactly one
    if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
    const loc = locOf(stmt);
    const promiseT: IrType = { kind: "promise", inner: BYTES_U8 };
    L.scopes.push(new Map());
    try {
      const p = L.declareHiddenLocal("%stdinNext", promiseT);
      const chunk = L.declareLocal(decl.name, decl.name.text, BYTES_U8, isLet);
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement));
      const chunkRef: IrExpr = { kind: "varRef", localId: chunk.id, type: BYTES_U8, loc };
      const head: IrStmt[] = [
        {
          kind: "varDecl",
          localId: p.id,
          init: { kind: "libCall", fn: "stdin.nextChunk", args: [], type: promiseT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: chunk.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: p.id, type: promiseT, loc },
            type: BYTES_U8,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: { kind: "bytesIntrinsic", method: "length", receiver: chunkRef, args: [], type: F64, loc },
            right: { kind: "numLit", value: 0, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
      ];
      return {
        kind: "while",
        cond: { kind: "boolLit", value: true, type: BOOL, loc },
        body: [...head, ...body],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** `for await (const chunk of readable)` — the stream async iterator
   * (the stdin desugar's sibling): every pass awaits the runtime's
   * next-chunk promise — buffered content, or a REJECTION carrying the
   * stream's error (the await rethrows it, Node's iterator contract) —
   * and exits on the EOF sentinel. Chunks are Buffers in typed code
   * (encoded streams fence at the runtime entry); in the JS lane the
   * chunk is checked-dynamic and boxes by runtime tag (dyn strings once
   * an encoding applies, dyn undefined as the sentinel — chunks are
   * never undefined). Early exit leaves the stream alive (Node's
   * iterator return() would destroy it — a documented divergence). */
  function lowerForAwaitReadable(L: Lowerer, stmt: ts.ForOfStatement, recvT: IrType & { kind: "object" }): IrStmt {
    if (!L.ctx.isAsync) {
      L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
    }
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      L.unsupported(
        "SC1090",
        stmt.initializer,
        "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const chunk of ...))",
      );
    }
    const list = stmt.initializer;
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
    // `for await (var chunk of ...)`: the chunk binding is per-await
    // machinery (a fresh value each pass, fiber-parked in between) —
    // threading it through a shared hoisted slot has no user yet.
    if (!isConst && !isLet) L.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
    const decl = list.declarations[0]!;
    if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
    const loc = locOf(stmt);
    // The chunk is CHECKED-DYNAMIC in both lanes (the shim types the
    // iterator's element as any): the runtime boxes by tag — Buffers
    // normally, strings once an encoding applies — and the dyn surface
    // carries the common consumptions (.length, [i], toString, +=,
    // typeof). A statically-typed chunk would have to pick one side of
    // the encoding question at compile time.
    const dynLane = true;
    const chunkT: IrType = DYN;
    const promiseT: IrType = { kind: "promise", inner: chunkT };
    L.scopes.push(new Map());
    try {
      // The receiver evaluates ONCE, before the loop.
      const recvLocal = L.declareHiddenLocal("%faStream", recvT);
      const recvDecl: IrStmt = {
        kind: "varDecl",
        localId: recvLocal.id,
        init: L.lowerExpr(stmt.expression),
        loc,
      };
      const p = L.declareHiddenLocal("%streamNext", promiseT);
      const chunk = L.declareLocal(decl.name, decl.name.text, chunkT, isLet);
      // IteratorClose. Node's Readable[Symbol.asyncIterator] runs its whole
      // loop inside a try/finally that DESTROYS the stream on the way out
      // (destroyOnReturn defaults on), so a `break` — or a `return`/`throw`
      // from the body — closes it. scriptc left the stream open: `s.destroyed`
      // read false after a break where Node reads true, and once a source can
      // hold user code (Readable.from over an async generator) that silence
      // costs the source's `finally` blocks as well. Exhaustion needs no
      // special case: the stream has already autoDestroyed by then and Node's
      // own destroy is the same no-op there.
      //
      // tryFinally outermost, loop inside — the generator for-of's shape and
      // for the same reason: an unlabeled break/continue binds to the loop and
      // never crosses the finally, while a labeled jump OUT of the body would,
      // and break/continue across a finally is rejected outright. A body
      // carrying one keeps the close after the loop, so it still runs on a
      // plain break and is skipped only by the escaping jump — the divergence
      // this compiler already had.
      const wrapClose = !hasEscapingLabeledJumpOut(stmt.statement);
      const body = wrapClose
        ? L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement)))
        : L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement));
      const close: IrStmt = {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "stream.destroy",
          args: [{ kind: "varRef", localId: recvLocal.id, type: recvT, loc }],
          type: recvT,
          loc,
        },
        loc,
      };
      const chunkRef: IrExpr = { kind: "varRef", localId: chunk.id, type: chunkT, loc };
      const eofCond: IrExpr = dynLane
        ? { kind: "dynTest", test: "undefined", value: chunkRef, type: BOOL, loc }
        : {
            kind: "bin",
            op: "===",
            left: { kind: "bytesIntrinsic", method: "length", receiver: chunkRef, args: [], type: F64, loc },
            right: { kind: "numLit", value: 0, type: F64, loc },
            type: BOOL,
            loc,
          };
      const head: IrStmt[] = [
        {
          kind: "varDecl",
          localId: p.id,
          init: {
            kind: "libCall",
            fn: dynLane ? "readable.nextChunkDyn" : "readable.nextChunk",
            args: [{ kind: "varRef", localId: recvLocal.id, type: recvT, loc }],
            type: promiseT,
            loc,
          },
          loc,
        },
        {
          kind: "varDecl",
          localId: chunk.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: p.id, type: promiseT, loc },
            type: chunkT,
            loc,
          },
          loc,
        },
        { kind: "if", cond: eofCond, then: [{ kind: "break", loc }], else_: null, loc },
      ];
      const loop: IrStmt = {
        kind: "while",
        cond: { kind: "boolLit", value: true, type: BOOL, loc },
        body: [...head, ...body],
        loc,
      };
      return {
        kind: "block",
        body: [
          recvDecl,
          wrapClose
            ? { kind: "tryCatch", tryBody: [loop], catchBody: null, catchLocalId: null, finallyBody: [close], loc }
            : loop,
          ...(wrapClose ? [] : [close]),
        ],
        loc,
      };
    } finally {
      L.scopes.pop();
    }
  }

/** `break lbl` / `continue lbl` in this body whose label is declared
 * OUTSIDE it — the one jump shape that would cross an IteratorClose
 * finally. The generator for-of twin explains the trade in full
 * (lower-generators.ts's hasEscapingLabeledJump); this is that predicate,
 * spelled here so the stream desugar does not import the generator
 * module for it. Function and class boundaries stop the walk: neither
 * labels nor jumps cross one. */
function hasEscapingLabeledJumpOut(body: ts.Statement): boolean {
  let found = false;
  const walk = (n: ts.Node, bound: readonly string[]): void => {
    if (found) return;
    if (
      ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) || ts.isMethodDeclaration(n) ||
      ts.isClassDeclaration(n) || ts.isClassExpression(n)
    ) {
      return;
    }
    let scope = bound;
    if (ts.isLabeledStatement(n)) scope = [...bound, n.label.text];
    if ((ts.isBreakStatement(n) || ts.isContinueStatement(n)) && n.label !== undefined) {
      if (!scope.includes(n.label.text)) {
        found = true;
        return;
      }
    }
    n.forEachChild((c) => walk(c, scope));
  };
  walk(body, []);
  return found;
}

/** True when no function, method, accessor or class sits anywhere inside a
 * for statement. JS gives each iteration a fresh copy of a let head binding,
 * and that copy is observable only through a closure that captures it, so a
 * statement with no closure cannot tell the copies apart. */
function forStatementHasNoClosure(stmt: ts.ForStatement): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) ||
      ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) ||
      ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) ||
      ts.isClassDeclaration(n) || ts.isClassExpression(n)
    ) {
      found = true;
      return;
    }
    n.forEachChild(walk);
  };
  walk(stmt);
  return !found;
}

export function lowerForStatement(L: Lowerer, stmt: ts.ForStatement): IrStmt {
    const labels = L.takeLabels();
    L.scopes.push(new Map());
    try {
      let init: IrStmt | null = null;
      // `for (let i = 0, n = xs.length; ...)` with no closure in the
      // statement: the declarators are sequenced before a plain loop, in a
      // block that scopes them around it (the loop's own init stays empty).
      const headDecls: IrStmt[] = [];
      if (stmt.initializer) {
        if (ts.isVariableDeclarationList(stmt.initializer)) {
          const list = stmt.initializer;
          const multiLexical =
            list.declarations.length > 1 &&
            (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0 &&
            (list.flags & ts.NodeFlags.Using) === 0 &&
            list.declarations.every(
              (d) => !ts.isArrayBindingPattern(d.name) && !ts.isObjectBindingPattern(d.name),
            ) &&
            forStatementHasNoClosure(stmt);
          if (multiLexical) {
            const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
            for (const decl of list.declarations) {
              const lowered = L.lowerVarDecl(decl, isLet);
              if (!lowered) throw new Error("lowerer bug: for-init declarator resolved to a global");
              headDecls.push(lowered);
            }
          } else {
            init = L.lowerVarDeclList(stmt.initializer);
          }
        } else if (!ts.isMissingDeclaration(stmt.initializer)) {
          // (MissingDeclaration is 7's error-recovery node — a preflight-
          // clean program never carries one.)
          init = L.lowerExprStatement(stmt.initializer);
        }
      }
      const cond = stmt.condition ? L.lowerCondition(stmt.condition) : null;
      const update = stmt.incrementor ? L.lowerExprStatement(stmt.incrementor) : null;
      const body = L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
      const loop: IrStmt = { kind: "for", init, cond, update, body, ...(labels && { labels }), loc: locOf(stmt) };
      if (headDecls.length === 0) return loop;
      return { kind: "block", body: [...headDecls, loop], loc: locOf(stmt) };
    } finally {
      L.scopes.pop();
    }
  }

/** A keyed forEach export statement (program.ts cjsKeyedForEachOf): the callback body lowers once per literal
 * key, in the key order Object.entries reports. The key parameter reads as the key's string and the value
 * parameter as the literal's value (both substituted at their reads); the `module.exports[k] = v` write
 * registers the members (lower-modules) and lowers to nothing. A key whose registered storage is not the
 * literal value's own alias refuses: a read through a separate global would see a value no statement wrote. */
/** The checker type of method `name` of the class a keyed-forEach literal value names. */
function keyedMethodType(L: Lowerer, valueNode: ts.Expression, name: string): ts.Type | null {
  try {
    const ctorT = L.typeOf(valueNode);
    const protoSym = L.checker.getPropertyOfType(ctorT, "prototype");
    if (protoSym === undefined) return null;
    const instT = L.checker.getTypeOfSymbol(protoSym);
    const mSym = L.checker.getPropertyOfType(instT, name);
    return mSym === undefined ? null : L.checker.getTypeOfSymbol(mSym);
  } catch {
    return null;
  }
}

function findKeyedGenericMethod(L: Lowerer, info: ClassInfo, name: string): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) if (c.genericMethods?.has(name) === true) return true;
  return false;
}

export function lowerKeyedForEach(L: Lowerer, kf: CjsKeyedForEach): IrStmt {
  const loc = locOf(kf.stmt);
  const kSym = L.resolveValueSymbol(kf.keyParam);
  const vSym = L.resolveValueSymbol(kf.valueParam);
  const idents = (n: ts.Node, out: ts.Identifier[]): ts.Identifier[] => {
    if (ts.isIdentifier(n)) out.push(n);
    ts.forEachChild(n, (c) => { idents(c, out); });
    return out;
  };
  const kRefs: ts.Identifier[] = [];
  const vRefs: ts.Identifier[] = [];
  for (const s of kf.body.statements) {
    if (s === kf.exportStmt) continue;
    for (const id of idents(s, [])) {
      if (id.text !== kf.keyParam.text && id.text !== kf.valueParam.text) continue;
      const sym = L.resolveValueSymbol(id);
      if (sym !== null && sym === kSym) kRefs.push(id);
      else if (sym !== null && sym === vSym) vRefs.push(id);
    }
  }
  // The checker types the value parameter as the union of the literal's values: a read of it (a property read
  // off it, say) would need the per-key arm, which is not lowered. Refuse at the reference, loudly.
  // `ctor.prototype.NAME` uses of the value parameter: a read (`const old = ctor.prototype.toPacket`, `if (ctor.prototype.toPacket)`)
  // or the replacement `ctor.prototype.NAME = fn` (mysql2's packets/index.js). Both resolve against the unrolled key's class
  // (lower-protoslots.ts); any other use of the parameter keeps the union fence below.
  const protoUses = new Map<ts.Identifier, { p2: ts.PropertyAccessExpression; write: boolean }>();
  for (const id of vRefs) {
    const p1 = id.parent;
    if (!ts.isPropertyAccessExpression(p1) || p1.expression !== id || p1.name.text !== "prototype") continue;
    const p2 = p1.parent;
    if (!ts.isPropertyAccessExpression(p2) || p2.expression !== p1) continue;
    const p3 = p2.parent;
    const assignish = (ts.isBinaryExpression(p3) && p3.left === p2 && p3.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p3.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ts.isDeleteExpression(p3) || ts.isPrefixUnaryExpression(p3) && (p3.operator === ts.SyntaxKind.PlusPlusToken || p3.operator === ts.SyntaxKind.MinusMinusToken) || ts.isPostfixUnaryExpression(p3);
    const write = ts.isBinaryExpression(p3) && p3.left === p2 && p3.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isExpressionStatement(p3.parent);
    if (assignish && !write) {
      L.unsupported(
        "SC1090",
        p3,
        `replacing the prototype method '${p2.name.text}' of the keyed class '${kf.valueParam.text}' at run time other than by an assignment statement`,
      );
      continue;
    }
    protoUses.set(id, { p2, write });
  }
  for (const id of vRefs) {
    if (protoUses.has(id)) continue;
    if (L.mapTypeOf(L.typeOf(id))?.kind === "union") {
      L.unsupported(
        "SC1090",
        id,
        `the keyed value '${kf.valueParam.text}' of a forEach over the literal's keys (its type is the union of the literal's values; a per-key arm is not lowered)`,
      );
    }
  }
  const out: IrStmt[] = [];
  for (const key of kf.keys) {
    const strLit: IrExpr = { kind: "strLit", value: key.name, type: STRING, loc };
    for (const id of kRefs) L.preLowered.set(id, strLit);
    const keyedSet: ts.Node[] = [];
    if (vRefs.length > 0) {
      const vIr = L.lowerExpr(key.valueNode);
      for (const id of vRefs) if (!protoUses.has(id)) L.preLowered.set(id, vIr);
    }
    if (protoUses.size > 0) {
      const info = classOfValueNode(L, key.valueNode);
      for (const [id, use] of protoUses) {
        if (info === null) {
          L.unsupported("SC1090", id, `the keyed value '${kf.valueParam.text}' of a forEach over the literal's keys is not a class of the program (its prototype member '${use.p2.name.text}' has no lowering)`);
          continue;
        }
        L.keyedProtoClass.set(id, info);
        keyedSet.push(id);
        const name = use.p2.name.text;
        const has = L.findMethodOn(info, name) !== null || findKeyedGenericMethod(L, info, name);
        if (!has) {
          // The class has no such member: `ctor.prototype.m` is undefined (an `if` on it is dead).
          L.protoMissingReads.add(use.p2);
          keyedSet.push(use.p2);
          if (!use.write) L.preLowered.set(use.p2, dynUndefinedExpr(loc));
          continue;
        }
        if (use.write) {
          if (protoSlotOf(L, info.def.name, name) === null) {
            L.unsupported("SC1090", use.p2, `replacing the prototype method '${name}' of the keyed class '${info.def.name}', which inherits it (the write would shadow it on that class only; only a class that declares the method itself takes a run-time replacement)`);
          }
          continue;
        }
        // The checker types the read as the UNION of every key's method; this key's own method type stands in for it (the
        // read, and the `const old = ...` binding with its uses), so `old.call(this)` meets one function type.
        const mt = keyedMethodType(L, key.valueNode, name);
        if (mt !== null) {
          const bind = (n: ts.Node, ty: ts.Type): void => {
            if (L.chainNarrowedType.has(n)) return;
            L.chainNarrowedType.set(n, ty);
            keyedSet.push(n);
          };
          bind(use.p2, mt);
          // A `const x = <read>` binding and its uses, then the `const y = x.call(...)` results of those uses.
          const bindVar = (init: ts.Expression, t: ts.Type, depth: number): void => {
            const vd = init.parent;
            if (!ts.isVariableDeclaration(vd) || vd.initializer !== init || !ts.isIdentifier(vd.name)) return;
            const vsym = L.resolveValueSymbol(vd.name);
            bind(vd.name, t);
            if (vsym === null) return;
            ts.walkPreorder(kf.body, (n) => {
              if (!ts.isIdentifier(n) || n.text !== (vd.name as ts.Identifier).text || n === vd.name || L.resolveValueSymbol(n) !== vsym) return undefined;
              bind(n, t);
              const pa = n.parent;
              const call = pa !== undefined && ts.isPropertyAccessExpression(pa) && pa.expression === n && pa.name.text === "call" ? pa.parent : undefined;
              if (depth === 0 && call !== undefined && ts.isCallExpression(call) && call.expression === pa) {
                const sig = L.checker.getCallSignatures(t)[0];
                const rt = sig === undefined ? null : L.checker.getReturnTypeOfSignature(sig);
                if (rt !== null) {
                  bind(call, rt);
                  bindVar(call, rt, 1);
                }
              }
              return undefined;
            });
          };
          bindVar(use.p2, mt, 0);
        }
        const rd = lowerUnboundClassMethodValue(L, use.p2, info);
        if (rd === null) {
          L.unsupported("SC1090", use.p2, `reading the prototype method '${name}' of the keyed class has no lowering (a detached call cannot say which parameters were omitted)`);
          continue;
        }
        L.preLowered.set(use.p2, rd);
      }
    }
    try {
      for (const s of kf.body.statements) {
        if (s === kf.exportStmt) continue;
        const r = lowerStmt(L, s);
        if (r === null) continue;
        if (Array.isArray(r)) out.push(...r);
        else out.push(r);
      }
    } finally {
      for (const id of kRefs) L.preLowered.delete(id);
      for (const id of vRefs) L.preLowered.delete(id);
      for (const n of keyedSet) {
        L.chainNarrowedType.delete(n);
        L.keyedProtoClass.delete(n);
        L.preLowered.delete(n);
        L.protoMissingReads.delete(n);
      }
    }
  }
  return { kind: "block", body: out, loc };
}

/** A bare `require(spec);` statement: the guarded load of the module it names.
 * The statement is allowed to be nothing only when there is no module to run, a
 * Node builtin or a JSON document. Any other specifier that yields no load is
 * a module the program would silently go without, so it fails the build. */
function requireLoadStmt(L: Lowerer, spec: string, expr: ts.CallExpression): IrStmt {
  const load = L.requireInitStmt(spec, expr);
  if (load !== null) return load;
  const inert = isRelativeSpecifier(spec)
    ? resolveImport(L.program, expr.getSourceFile(), spec)?.fileName.endsWith(".json") === true
    : canonicalBuiltinModule(spec) !== null || spec.endsWith(".json");
  if (!inert) {
    L.unsupported("SC1090", expr, `a require('${spec}') statement whose module the build did not include (its code would never run)`);
  }
  return { kind: "block", body: [], loc: locOf(expr) };
}
