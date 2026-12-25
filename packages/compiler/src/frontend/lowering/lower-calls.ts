/* Call lowering: the lowerCall dispatch chain, parameter-shape analysis and
 * argument completion (optional/default/rest, explicit-undefined ≡ omission),
 * function/lambda lowering and signature collection, and monomorphizing
 * generic instantiation (bounded by MAX_GENERIC_INSTANCES). */
import { programAssignsNonPlainPrototype } from "./prim-subclass-gate.js";
import { stringFromCharCodeCallAliasOf, timerDelayArg } from "./lower-builtins.js";
import { lowerAbsentRequireCall } from "./lower-require-absent.js";
import * as ts from "../ts7/adapter.js";
import { defineAccessorCallOf, liveBagRef, liveDefinePropOf, liveDepOfBinding, liveExportsOf } from "./cjs-live-exports.js";
import { engineFunctionApply } from "./lower-engine-fn.js";
import { applyEnumRefill, registerEnumRefill } from "./ir-patch.js";
import type { EnumRefill } from "./ir-patch.js";
import type { Lowerer } from "./lowerer.js";
import { JSDOC_ESCAPING_FNS, JSDOC_PARAM_PLANS, JSDOC_WIDENED_RETURNS } from "../jsdoc-param-plan.js";
import { castViewInner } from "./lower-instoverride.js";
import { fillWithKeyList } from "./key-list-fill.js";
import { lowerGenMethodCall } from "./lower-generators.js";
import { lowerStreamAsyncIteratorCall } from "./lower-stream.js";
import { protoDataCallee } from "./lower-protodata.js";
import { lowerAbortMethodCall } from "./lower-abort.js";
import { lowerEventMethodCall } from "./lower-event.js";
import { lowerFetchMethodCall } from "./lower-fetch.js";
import { RUNTIME_ERROR_CLASSES, strandTrap, ABORTSIGNAL_T, EVENT_T, BIGINT, BOOL, BYTES_U8, CAUGHT, DYN, F64, canAdaptDynFuncTo, IrExpr, IrFunction, IrLibFn, IrLocal, IrParam, IrStmt, IrType, JSVAL, STRING, SYMBOL_T, SrcLoc, UNDEFINED_T, VOID, arrayOf, canBoxClassIntoDyn, canBoxFuncIntoDyn, canConvertToDyn, canDynCheckTo, dynCopyIsObservable, dynCopyHasLiveView, canMarshalTypedFuncIntoIsland, funcOf, isUnitType, RUNTIME_EMITTER_CLASS, shapeHasAccessorSlots, typeEquals } from "../../ir/nodes.js";
import type { IrFfiImport } from "../../ir/nodes.js";
import { isCjsJsFile, isJsSourceFile, isModuleExportsAccess, locOf } from "../program.js";
import { siblingDtsMethodReturnKind } from "../npm.js";
import { isUndefWidenedArray, undefSlotWiden, erasedUnionOfArms, genResultRecord, instantiatedConstraint, isGenericCallableMemberType, isSymbolicCandidateType, typeKey} from "../types.js";
import { PoisonError, dynFallbackType, dynUndefinedExpr, fnValueCodeOfNode, importCallHandleType, jsFuncNameOf, jsFuncValueNameOf, jsFuncValueSourceOf, newFnCtx, nodeThrowExpr, staticFnCodeOf, boundCodeOf, bindValueTargetIsCtor } from "./lowerer.js";
import { pairedProtoClassOfValue, protoThisType } from "./proto-class-consume.js";
import { enforceLibBoundary } from "./lib-boundary.js";
import { hasProtoTab, protoTabReadChain } from "./lower-prototab.js";
import { undeclaredByHierarchy, checkedArmBridge, lowerInstanceOverrideRead, lowerWebCryptoGetRandomValues, refuseUnloweredSubtleCall, refuseUnloweredWebCrypto, refuseWebCryptoDestructuredArgs, refuseWebCryptoOwnKeys, sameValueDynOperand, unboundMethodThunk, undefinedArmedInAnswer, lowerWebCryptoMemberCall } from "./lower-exprs.js";
import { cjsRequireAliasTargetOf, requireDepValueOf } from "./lower-island.js";
import { NARROW_FIRST, builtinFenceHintOf, builtinModuleFnOf, dynOwnNamesHelper } from "./surfaces.js";
import { OBJECT_PROTOTYPE_METHODS, propertyNameText } from "./lowerer.js";
import { ffiBindingDiag, ffiSignatureDiag, requiresDynamicDiag } from "../../diagnostics/diagnostic.js";
import type { ScrDiagnostic } from "../../diagnostics/diagnostic.js";
import { mixinFnShapeOf } from "./lower-mixins.js";
import { bufEncoding, dynStringReceiver, lowerArrayFromCall, lowerBytesStaticFromCall, lowerDynArrayFilterCall, lowerDynArrayFlatMapCall, lowerGroupByStaticCall, lowerIteratorHelperCall, lowerObjectAssignIndexShape, lowerObjectFromEntriesCall, lowerObjectIterOverIndexShape, lowerRegexMethodCall, lowerStringMethodCall, lowerTupleReadMethodCall } from "./lower-containers.js";
import { lowerDateLocaleFormat, lowerNumberLocaleFormat } from "./lower-numfmt.js";
import { lowerBareRequireCall, lowerChildStreamMethodCall, lowerCreateRequireCall, lowerDateMethodCall, lowerDiffieHellmanCallbackCall, lowerRandomBytesCallbackCall, lowerDirentMethodCall, lowerPerfHooksCall, lowerProcStreamMethodCall, lowerErrorCaptureStackTraceCall, lowerReflectApplyCall, lowerReflectConstructCall, lowerStringFromCharCodeApply, lowerWatcherMethodCall } from "./lower-builtins.js";
import { lowerSqliteMethodCall } from "./lower-sqlite.js";
import { lowerDnsResolverMethodCall } from "./lower-dgram.js";
import { lowerWrtcMethodCall } from "./lower-wrtc.js";
import { dynSymbolKeyOf, classSymbolBag, lowerSubclassFieldRead, pureReemittable, classHasKeyHelper, classInMemberNames, droppableStatic, dynAssertionReceiver, fnOwnCounters, keyedCalleeAtUndefinedArm, spawnResStreamArg, jsonStringifySpawnStreamArg, unionArmBridge, fnOwnPropBox, fnOwnRoutableKey, fnOwnWhy, lowerPromiseAllTupleCall, lowerPromiseRejectCall, narrowBridgeDyn, probeLower, recordArmStringable, templateRawTextOf, armTagsTest } from "./lower-exprs.js";
import { httpClientFnBindingOf, isStreamUndefCallExpr, lowerHttpClientFnCall } from "./lower-server.js";
import { isAnyDynContainer, lowerProxyNew, CLASS_PROPS_FIELD, EMITTER_API_MEMBERS, definePropSlotSiteOf, errorWithCause, definePropTableSiteOf, exactInstanceClassOf, findGenericMethodOn, lowerClassGenericMethodCall, lowerStaticMethodCall, requireVirtualSlotFit, virtualViewFitsSlot, type ClassInfo } from "./lower-classes.js";
import { boundEmitDispatcher, boundSubscribeDispatcher, emitterEventNames, emitterRooted, lowerEmitApplyCall, lowerEmitterMethodCall, lowerUnnamedEmitterCall } from "./lower-emitter.js";
import { emitterCtorCallOnGraft, lowerEmitterMixinCall, refuseUnmodelledCopyLoopCall } from "./lower-emitter-mixin.js";
import { familyRebindsConstructor } from "./lower-protodata.js";
import { internalBox } from "./lower-ownshadow.js";
import { erasedViewMemberRefusal } from "./lower-erasedview.js";
import { ArgHoist, lowerConsoleInspectArg, lowerFormatCall, lowerUtilFormatApply, refuseCodecCoercionCall, refuseCodecInspect } from "./lower-inspect.js";
import { STREAM_API_MEMBERS, lowerStreamMethodCall, lowerStreamModuleCall, lowerStreamStaticCall, streamSidesOf } from "./lower-stream.js";
import { collatorModeOf } from "./lower-collator.js";
import { isRequireBindingIdent, ambientNsRootOf, ambientUndefReadType, ambientUndefVarRootOf, ambientUndefinedFnSymbolOf, contextualUndefReadType, fenceEarlyAliasUse, fenceEarlyNsMemberRef, moduleNsOwnKeys, moduleNsSourceFileOf, nsMemberIdentOf, nsPathPrefix, nsUndefRead } from "./lower-namespaces.js";
import { declSymbolOf } from "./lower-modules.js";
import { expandoMemberRead } from "./lower-expando.js";
import { isNpmStaticPackage, npmStaticPackageOfPath } from "../npm-static.js";
import { provenancePackageOfFile } from "../provenance-registry.js";

/** True when `className`'s chain reaches a runtime Error class (Error, TypeError, ...): its own-key walk is exact in creation order. */
function classRootsInRuntimeError(L: Lowerer, className: string): boolean {
  if (RUNTIME_ERROR_CLASSES.has(className)) return true;
  for (let info: ClassInfo | null | undefined = L.classes.get(className); info; info = info.base) {
    if (RUNTIME_ERROR_CLASSES.has(info.def.name)) return true;
  }
  return false;
}

/** Does this parameter take paramShape's ISLAND-REST form? A JS
 * `(...args)` has no static element type — tsc's `any[]` is inference
 * residue, not element information — so under --dynamic the binding is
 * the ENGINE's own arguments array: ONE jsval, never a static array.
 * The predicate lives here, beside the shape it decides, because the
 * function value's own signature differs from the checker's spelling of
 * it and the declaration rule that reconciles the two (lowerVarDecl and
 * collectGlobals) must not drift from this ABI. */
export function isIslandRestParam(L: Lowerer, param: ts.ParameterDeclaration): boolean {
  if (param.dotDotDotToken === undefined || !L.dynamic) return false;
  if (!isJsSourceFile(param.getSourceFile())) return false;
  const mapped = L.mapTypeOf(L.typeOf(param.name));
  return mapped?.kind === "array" && mapped.elem.kind === "jsval";
}

/** A function LITERAL initializer at least one of whose parameters takes
 * the island-rest form — the declaration-site face of
 * isIslandRestParam. Parentheses are transparent; anything that is not
 * a literal (a call result, a reference) answers false, because only a
 * literal's signature is decided by paramShape right here. */
export function islandRestFunctionLiteral(L: Lowerer, init: ts.Expression): boolean {
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isArrowFunction(e) && !ts.isFunctionExpression(e)) return false;
  return e.parameters.some((p) => isIslandRestParam(L, p));
}

/** The SLOT type for a declaration whose initializer is an island-rest
 * function literal, derived from the checker's mapped signature by
 * rewriting each island-rest parameter's `any[]` inference residue to the
 * one jsval the ABI passes (lambdaSignature builds the same shape from
 * the other side, and `rest`/`restAbi` mark it the REST host-call form).
 * collectGlobals runs BEFORE any body lowers, so it cannot ask the
 * lowering what the initializer produced; this answers from the same rule
 * without lowering anything. Returns null whenever the two sides do not
 * line up one-to-one — a dynRest sibling, an `arguments` read, an
 * unmappable signature — and the declaration keeps the checker's
 * spelling. */
export function islandRestSlotType(
  L: Lowerer,
  init: ts.Expression,
  mapped: IrType | null,
): (IrType & { kind: "func" }) | null {
  if (mapped === null || mapped.kind !== "func" || mapped.rest === true) return null;
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isArrowFunction(e) && !ts.isFunctionExpression(e)) return null;
  if (mapped.params.length !== e.parameters.length) return null;
  let island = false;
  const params = mapped.params.map((p, i) => {
    const decl = e.parameters[i];
    if (decl === undefined || !isIslandRestParam(L, decl)) return p;
    island = true;
    return JSVAL;
  });
  if (!island) return null;
  return { kind: "func", params, ret: mapped.ret, rest: true, restAbi: "jsval" };
}

/** How a parameter participates in CALL-SITE COMPLETION (the frontend
 * completes every call to the one full signature, so the IR and backends
 * stay count-exact; ir/validate.ts is the backstop). `required` params must be passed;
 * `omittable` params (declared `x?: T` or `x: T = e`) may be omitted by a
 * trailing-suffix call, and the frontend appends the interned undefined arm;
 * `rest` (always last) receives the surplus arguments packed into one array
 * literal at each call site. */
export type ParamMode = "required" | "omittable" | "rest" | "dynRest" | "islandRest";

/** One parameter of a signature, as call sites and callee prologues see it.
 * `type` is the ABI type — what the emitted C parameter carries: the
 * checker's `T | undefined` union for `x?: T`, a synthesized `T | undefined`
 * union for `x: T = e`, `T[]` for `...xs: T[]`, the plain declared type
 * otherwise. `bodyType` is present exactly for DEFAULTED params: the plain T
 * the body sees after the prologue applies the default (see declareParams). */
export interface ParamShape {
  type: IrType;
  mode: ParamMode;
  bodyType?: IrType;
}

export interface FnSig {
  name: string;
  params: ParamShape[];
  /** Call-site result type — Promise<inner> for async functions, the
   * generator type for generator functions. */
  returnType: IrType;
  /** The ARGUMENTS-BOUND parameter form (argumentsRebindsParams): the
   * declaration spells parameters but they are NOT in `params` — the single
   * dynRest slot carries the whole argument list and lowerFunction's prologue
   * re-binds each declared name off it. */
  argumentsBound?: true;
  /** Async: the IrFunction's returnType is the promise's INNER type. */
  isAsync?: boolean;
  /** Generator: the IrFunction's returnType is the TReturn channel; the
   * yield/next channels ride here (IrFunction.generator's exact shape). */
  generator?: { yieldT: IrType; nextT: IrType };
}

/** The DIVERGENCE cap for monomorphizing instantiation, on the axis that
 * actually diverges: the DEPTH of the instantiation chain.
 *
 * Same-key recursion (`len<T>` calling itself) converges — the key interns
 * and no new instance is minted. POLYMORPHIC recursion (`f<T>` calling
 * `f<T[]>`) mints a strictly larger key from INSIDE the body of the
 * instance that asked for it, forever, and each of those is one link in a
 * chain: the instance at depth n requests the one at depth n+1. Chain depth
 * is unbounded exactly when instantiation fails to terminate, and is
 * bounded by the generic call graph's acyclic depth when it terminates.
 *
 * This was a POPULATION cap of 100 instances per function, which is a proxy
 * for the same property and cannot tell the two cases apart. A program that
 * spells 134 distinct event names and calls one
 * `commit<K extends WaWamEventName>` at each of them asks for 134
 * instances, every one of them at chain depth 1 — terminating, finite, and
 * refused. @zapo-js/wam is that program: its 142 commit call sites are
 * BREADTH, and breadth is what a monomorphizing compiler is for.
 *
 * The depth number is deliberately SMALLER than the population cap it
 * replaces: polymorphic recursion is now named after 64 nested requests
 * instead of 100, so the pathological case is diagnosed sooner, not later. */
export const MAX_GENERIC_INSTANCE_DEPTH = 64;

/** The RESOURCE backstop for monomorphizing instantiation, which is NOT a
 * divergence test: a chain shallow enough to pass MAX_GENERIC_INSTANCE_DEPTH
 * can still branch, and every instance costs a lowered body and an emitted
 * function. It carries its own wording so a reader can tell which limit
 * fired — "this build cannot monomorphize further" is a budget, and
 * "polymorphic recursion?" is a defect. Nothing in the corpus and nothing
 * in the zapo packages reaches it (@zapo-js/wam's largest generic is
 * `commit`, at 134 instances). */
export const MAX_GENERIC_INSTANCES = 4096;

/** A generic function-like declaration, collected instead of an FnSig —
 * top-level generic function declarations, class GENERIC METHODS (own type
 * parameters, instance and static), and object-literal generic methods.
 * The body is NOT lowered at collection: each call site's checker-resolved
 * signature (type arguments substituted) becomes an instantiation key, and
 * the body is lowered once per distinct key (monomorphization). */
export interface GenericFnInfo {
  decl: ts.FunctionDeclaration | ts.MethodDeclaration | ts.FunctionExpression | ts.ArrowFunction;
  /** Unqualified source name, for diagnostics. */
  baseName: string;
  /** Program-wide qualified name; instance `n` is named `<qualified>%<n>`
   * ('%' cannot appear in a TS identifier, so instance names can never
   * collide with user functions). */
  qualifiedName: string;
  /** Declaration-order type parameter symbols. */
  typeParams: ts.Symbol[];
  /** Lazily computed (keyofConstrainedTypeParams): the type parameters
   * declared `K extends keyof …`. Their bound LITERAL keys are semantic —
   * the body's `o[k]` reads the named field — so instances key on the
   * literal (no cross-literal sharing) and keep the checker types
   * (tsBindings) the body resolves through. */
  keyofTps?: Set<ts.Symbol>;
  /** Instantiation key (comma-joined typeKeys of the mapped param types +
   * `=>` + return typeKey) → instance. Key identity IS signature identity:
   * two call sites whose inferred types map to the same IR types share one
   * native function. */
  instances: Map<string, GenericInstance>;
  /** CLASS-member generic methods: the declaring ClassInfo and flavor.
   * Instance methods take `this` (object:<declarer>) as param 0 and lower
   * under the declarer's instantiation bindings (generic-class receivers)
   * MERGED with the method instantiation's own; statics lower as plain
   * module functions with the static-method this/super fence. Absent for
   * top-level functions and object-literal methods. */
  member?: { cls: ClassInfo; kind: "method" | "static" };
  /** Object-literal generic methods (`{ m<T>(x: T) {...} }` and generic
   * arrow/function-expression properties): lowered as plain module
   * functions — `this` inside is fenced (rejectThisInObjectMethod) and the
   * defining literal must sit at module scope (no enclosing frame to
   * capture). */
  objectLiteral?: true;
  /** IMPLICIT-ANY monomorphization (npm-static JS): parallel to
   * decl.parameters — the param's own symbol when the slot is a BINDABLE
   * implicit-any parameter (untyped, identifier-named, never written in
   * the body), null for typed or unbindable slots. Present ⇔ this info
   * monomorphizes over its implicit-any params instead of declared type
   * parameters (typeParams stays empty): each call site's WIDENED argument
   * checker types key an instantiation, exactly the generic machinery —
   * the untyped params ARE the type parameters (see implicitCallInstance). */
  implicitParams?: (ts.Symbol | null)[];
}

export interface GenericInstance {
  /** A DETACHED-receiver variant (see implicitDetachedInstance): its first parameter is the raw
   * receiver as dyn, and every `this` member access in its body throws Node's TypeError at that
   * access, after the side effects Node runs before it. */
  detachedThis?: true;
  /** Born from CONSTRAINT-erased bindings. Travels WITH the instance
   * because its body lowers later, outside the frame that built it —
   * the rest-tuple rule has to hold exactly while that body is walked. */
  erasedRest?: true;
  name: string;
  /** 0 for the first instance of a base function — the only one whose
   * statements count toward coverage stats (re-instantiations re-visit the
   * same source lines). */
  ordinal: number;
  params: ParamShape[];
  returnType: IrType;
  /** Type-parameter symbol → concrete IR type, consulted by mapType (via
   * typeParamResolver) while the instance body lowers. */
  bindings: Map<ts.Symbol, IrType>;
  /** Call-keyed instances: type-parameter symbol → the bound CHECKER type
   * (pre-widening), consulted while the body lowers where the IrType
   * binding has already lost what the body needs — `T[K]` and `o[k]` reads
   * whose K is bound to one literal key (typeParamTsBindings). */
  tsBindings?: Map<ts.Symbol, ts.Type>;
  /** Call-keyed instances: a SYMBOLIC member type the checker leaves
   * unresolved inside the body → the RESOLVED type this call site already
   * holds for it (collectSymbolicResolutions). Consulted by mapType through
   * resolveSymbolic while the body lowers, and folded into the instance KEY
   * so two call sites resolving one symbolic type differently can never
   * share an instance. */
  symResolved?: Map<ts.Type, ts.Type>;
  /** Rendered type arguments ("<number, string>") for diagnostics. */
  typeArgsText: string;
  /** This instance's link number in the instantiation CHAIN: 0 when the
   * request came from a call site the program spells, n+1 when it came from
   * inside the body of an instance at depth n. The divergence test
   * (MAX_GENERIC_INSTANCE_DEPTH) is a bound on this, and it travels WITH the
   * instance because the body that mints the next link lowers later, off the
   * worklist, outside the frame that built this one. */
  depth: number;
  /** Implicit instances only: param symbol → the call site's (widened)
   * checker type, consulted by the Lowerer's typeOf while this instance's
   * body lowers (the implicit twin of `bindings`). */
  implicitArgTypes?: Map<ts.Symbol, ts.Type>;
  /** Implicit instances only: eager-lowering lifecycle. "lowering" while
   * the body builds (a re-demand is same-key recursion: the caller uses
   * the PINNED fallback returnType and returnPinned locks it); "done" once
   * returnType holds the inferred (or pinned) truth. */
  implicitState?: "lowering" | "done";
  /** Same-key recursion observed the fallback return type mid-lowering, so
   * the ABI is locked to it — the return post-pass coerces every return
   * value to the pinned type instead of adopting the inferred one. */
  returnPinned?: boolean;
  /** Implicit instances only: the declared return did not map (the
   * any-params poisoned it) — the body lowers in return-INFERENCE mode
   * (returnType holds the DYN recursion pin until the post-pass settles). */
  implicitInferReturn?: true;
}

/** One parameter's ParamShape — the shared signature-shaped collection
   * point for function declarations, methods, constructors, and lambdas
   * (generic declarations defer to their call sites, where the resolved
   * types exist; see lowerGenericCall).
   *
   * - `x?: T`: the checker already types the param `T | undefined` under
   *   strictNullChecks, so the ABI type IS that union and the body narrows
   *   with `!== undefined` like any union local.
   * - `x: T = e`: the ABI type is a synthesized `T | undefined` union (the
   *   caller may omit the arg or pass undefined — both trigger the default,
   *   JS-exact); the body sees plain T through the two-local prologue
   *   (declareParams). A single-arm T narrows in the prologue; a UNION T
   *   re-tags through the interned retag helper (the undefined arm is the
   *   one stranded case, unreachable from the else-branch by construction).
   * - `...xs: T[]`: the ABI type is the array; call sites pack the surplus.
   */
  export function paramShape(L: Lowerer, param: ts.ParameterDeclaration): ParamShape {
    // Island-handle params (a then-handler receiving a dynamic import's
    // namespace handle — markJsvalHandlerParams): jsval, whatever the
    // contextual type spelled.
    if (ts.isIdentifier(param.name) && L.jsvalParamOverrides.has(param)) {
      return { type: JSVAL, mode: param.questionToken ? "omittable" : "required" };
    }
    // A parameter bound at an IR type the checker did not spell — today only
    // a `new Promise` executor's resolve parameter widened to the
    // settle-or-value union (lowerer.ts, paramIrOverrides). Same early-out
    // shape as the island-handle rule above; the producer establishes the
    // binding is sound before it registers one.
    {
      const forced = ts.isIdentifier(param.name) ? L.paramIrOverrides.get(param) : undefined;
      if (forced !== undefined) {
        return { type: forced, mode: param.questionToken ? "omittable" : "required" };
      }
    }
    if (!ts.isIdentifier(param.name)) {
      // A destructuring pattern parameter — `([label, value]) => ...`,
      // `({ x }) => ...`. The ABI slot carries the SOURCE value (the
      // tuple/array/record itself); the callee prologue desugars the reads
      // through the declaration-destructuring machinery (declareParams →
      // lowerBindingPattern), so the fences inside patterns (computed
      // keys, class-instance sources, union sources) are the declaration
      // fences verbatim. A rest parameter bound to a pattern would need
      // the packing machinery on top — fenced.
      if (param.questionToken) {
        L.unsupported("SC1031", param, "optional destructuring pattern parameters");
      }
      if (param.dotDotDotToken) {
        // A REST parameter bound to a pattern (`(...[[k1, v1]]: [string,
        // number][])`): the ABI packs the surplus arguments into one
        // array exactly like an identifier rest param; the prologue then
        // destructures the packed array through the declaration
        // machinery (declareParams → lowerBindingPattern).
        const type = L.irTypeOf(param.name);
        const tupleRest = type.kind === "record" && L.shapes.get(type.shapeId)?.tuple === true;
        // `...args: unknown[]` maps to the checked-dynamic ARRAY (a dyn
        // element makes the whole array dyn — mapType's rule), so the rest
        // slot is a dyn value that callers fill with a dynArrLit.
        if (type.kind !== "array" && type.kind !== "dyn" && !tupleRest) {
          L.badType(param.name, L.typeOf(param.name));
        }
        return { type, mode: "rest" };
      }
      if (param.initializer) {
        // A WHOLE-PATTERN default (`({ x } = { x: 1 }) => ...`): the ABI
        // slot arms the pattern's type with undefined, exactly the
        // identifier-param default below; the callee prologue picks the
        // default when the argument was omitted or undefined, then the
        // pattern destructures the picked value (declareParams).
        const raw = L.irTypeOf(param.name);
        // A DYNAMIC-TIER pattern source (`function f({} = a)` with
        // `a: any` — jsval for island values, dyn for the checked-dynamic
        // dyn): the slot holds its tier's undefined DIRECTLY, so the ABI
        // is the slot itself — no synthesized union; the prologue tests
        // undefined at runtime (declareParams).
        if (raw.kind === "dyn" || raw.kind === "jsval") {
          return { type: raw, mode: "omittable", bodyType: raw };
        }
        const bodyType = L.stripUndefinedArm(raw);
        L.checkDefaultParamBodyType(param, bodyType);
        const abi = bodyType.kind === "union" ? L.withUndefinedArmOf(bodyType) : L.withUndefinedArm(bodyType);
        if (!abi) {
          L.badType(param.name, L.typeOf(param.name)); // defensive: unknown union id
        }
        return { type: abi, mode: "omittable", bodyType };
      }
      return { type: L.irTypeOf(param.name), mode: "required" };
    }
    if (param.dotDotDotToken) {
      // A JS rest param with no static element type (`(...args)` — any[]):
      // the VARIADIC dyn form. The lifted function takes one trailing dyn
      // ARRAY param the dyn call thunk fills with the call's surplus
      // arguments; the binding is that array (dynRest — funcType marks
      // `rest`, and the value only ever calls through the boxed thunk).
      if (isJsSourceFile(param.getSourceFile())) {
        const restMapped = L.mapTypeOf(L.typeOf(param.name));
        // `any[]` under --dynamic maps to an island-element array — that
        // is inference residue, not element information; the binding is
        // the ENGINE's own arguments array (an island handle) and the
        // value crosses as a REST host function (the withPlugins
        // `async (...args) =>` shape). Static builds keep the variadic
        // dyn form for every unmappable JS rest.
        if (isIslandRestParam(L, param)) {
          return { type: JSVAL, mode: "islandRest" };
        }
        if (restMapped?.kind !== "array") {
          return { type: DYN, mode: "dynRest" };
        }
      }
      const type = L.irTypeOf(param.name);
      // Tuple-typed rest params don't map to an array; generic rest is the
      // generic path's business. Anything non-array here is unmappable.
      if (type.kind !== "array" && type.kind !== "dyn") L.badType(param.name, L.typeOf(param.name));
      return { type, mode: "rest" };
    }
    // An options bag defaulted to `{}` in authored JavaScript
    // (`(pluginOptions = {}) => ...`): the literal types the parameter `{}`,
    // while the callers pass whatever members they like and the body reads
    // members the empty type has none of. It takes the checked-dynamic slot.
    if (
      param.initializer && param.type === undefined && isJsSourceFile(param.getSourceFile()) &&
      ts.isObjectLiteralExpression(param.initializer) && param.initializer.properties.length === 0
    ) {
      return { type: DYN, mode: "omittable", bodyType: DYN };
    }
    if (param.initializer) {
      const raw = L.irTypeOf(param.name);
      // A DYNAMIC-TIER defaulted param (`function f(x = a)` with `a: any`
      // — tsc types x any; jsval for island values, dyn for the checked-
      // dynamic dyn): the slot holds its tier's undefined directly, so
      // the ABI is the slot itself and the prologue's default test is the
      // runtime undefined test (declareParams).
      if (raw.kind === "dyn" || raw.kind === "jsval") {
        return { type: raw, mode: "omittable", bodyType: raw };
      }
      // A default that may ITSELF be undefined (`x = process.env.FOO`):
      // tsc keeps undefined in the body's type, so there is nothing to
      // narrow — the ABI union IS the body type and the prologue passes a
      // present argument through unchanged (declareParams's pass-through
      // branch). The generic strip-and-narrow below would demand a
      // `string`-typed default and fence on the union re-tag.
      if (L.bareUndefinedArmedUnion(raw)) {
        const initT = L.mapTypeOf(L.typeOf(param.initializer));
        if (initT && (initT.kind === "undefinedT" || L.bareUndefinedArmedUnion(initT))) {
          return { type: raw, mode: "omittable", bodyType: raw };
        }
      }
      const bodyType = L.stripUndefinedArm(raw);
      L.checkDefaultParamBodyType(param, bodyType);
      // A UNION body type (`tlds: string | string[] = "localhost"`) arms
      // the ABI with undefined ON TOP of the body's arms; the prologue
      // re-tags a present argument back into the body union (undefined
      // sorts last among arm typeKeys in practice, so the mapping is
      // usually the identity prefix — the interned retag helper handles
      // any order).
      const abi = bodyType.kind === "union" ? L.withUndefinedArmOf(bodyType) : L.withUndefinedArm(bodyType);
      if (!abi) {
        L.badType(param.name, L.typeOf(param.name)); // defensive: unknown union id
      }
      return { type: abi, mode: "omittable", bodyType };
    }
    // An UNANNOTATED parameter of a JavaScript function expression whose
    // contextual signature types it `never` (`setImmediate((a, b) => ..., x, y)`
    // against the overload `(...args: never[]) => void`): `never` here says "any
    // argument the caller supplies", not "uninhabited". It maps to number (the
    // expression-level never), and every call then threw "expected number" at
    // run time. It is the checked-dynamic slot like every implicit-any parameter.
    if (
      isJsSourceFile(param.getSourceFile()) && param.type === undefined && ts.isIdentifier(param.name) &&
      (L.typeOf(param.name).flags & ts.TypeFlags.Never) !== 0
    ) {
      return { type: DYN, mode: param.questionToken ? "omittable" : "required" };
    }
    if (paramOfDisagreeingUnion(L, param)) return { type: DYN, mode: param.questionToken ? "omittable" : "required" };
    const type = L.irTypeOf(param.name);
    // A JSDoc scalar claim the program's flow does not prove (jsdoc-param-plan.ts): the representation of the flow, never a throw where Node runs.
    // The slot is the checked-dynamic one for both plans: undefined is an inhabitant of it, a value of another kind is too, and reads of the parameter stay
    // dyn (widenedJsDocParamRead), so a use that needs the scalar checks it THERE, where Node would also fail, and a pass-through never throws.
    if (JSDOC_PARAM_PLANS.has(param)) {
      // A function that escapes as a value cannot be omittable (its value type spells every parameter): a required slot.
      return param.parent !== undefined && JSDOC_ESCAPING_FNS.has(param.parent) ? { type: DYN, mode: "required" } : { type: DYN, mode: "omittable", bodyType: DYN };
    }
    if (param.questionToken && !L.bareUndefinedArmedUnion(type) && type.kind !== "dyn" && type.kind !== "jsval") {
      // `x?: unknown` where unknown came from an annotation: undefined is
      // absorbed into the hole type, so no undefined ARM exists — but a
      // checked-dynamic slot holds the dyn undefined directly (`bar?: any`
      // — an omitted call passes it, undefinedArgFor), and an island slot
      // the engine's own undefined likewise (`options?: [string?]` — an
      // optional-tuple param, jsval-mapped), so dyn and jsval params stay
      // omittable.
      L.unsupported("SC1090", param, `optional parameters of type '${L.fmt(type)}'`);
    }
    return { type, mode: param.questionToken ? "omittable" : "required" };
  }


/** An UNANNOTATED parameter of a function expression whose contextual type is a UNION of function types that disagree at this position
 * (`CallbackFunction<T> = ((err: null, val: T) => void) | ((err: Error) => void)`, standard-as-callback's nodeback): the checker types the parameter from
 * one arm (`err: null`, and `never` after `if (err)`), yet the callee may call through any arm and pass an Error. The slot AND every read of it are
 * the checked-dynamic value, as for an implicit-any parameter, so no arm's claim can throw "expected null | undefined, got object" at run time. */
export function paramOfDisagreeingUnion(L: Lowerer, param: ts.ParameterDeclaration): boolean {
  if (param.type !== undefined || !ts.isIdentifier(param.name) || !(ts.isFunctionExpression(param.parent) || ts.isArrowFunction(param.parent))) return false;
  const ctxT = L.checker.getContextualType(param.parent);
  if (ctxT === undefined || !ctxT.isUnionType()) return false;
  const sigs = ts.constituentTypes(ctxT).flatMap((t) => L.checker.getCallSignatures(t));
  const idx = param.parent.parameters.indexOf(param);
  if (sigs.length < 2 || idx < 0) return false;
  // Listener unions the standard library and @types declare (process.on's overloads, http's 'connect') have their own lowerings that read the typed
  // parameters: only a union a package's or the program's own declaration spells takes the dynamic slot.
  for (const sg of sigs) {
    const sd = L.checker.signatureDeclaration(sg);
    if (sd === undefined) continue;
    const sf = sd.getSourceFile();
    if (L.isStdlibFile(sf) || /[\\/]@types[\\/]/.test(sf.fileName)) return false;
  }
  const seen = new Set<string>();
  for (const sg of sigs) {
    const ps = sg.getParameters();
    seen.add(idx < ps.length ? L.checker.typeToString(L.checker.getTypeOfSymbol(ps[idx]!)) : "<absent>");
  }
  return seen.size > 1;
}

/** ParamShapes for a whole parameter list. */
/** A `this` PARAMETER declaration (`function f(this: void, x: {}) ...`)
   * — type-world only: tsc types the receiver with it, callers never pass
   * it, and signature.getParameters() excludes it. The syntactic walks
   * (paramShapes, declareParams) skip it with this predicate so ABI slots
   * and call completion stay aligned with what JS actually passes. */
  export function isThisParameter(param: ts.ParameterDeclaration): boolean {
    return ts.isIdentifier(param.name) && param.name.text === "this";
  }

  export function paramShapes(L: Lowerer, params: readonly ts.ParameterDeclaration[]): ParamShape[] {
    return params.filter((p) => !isThisParameter(p)).map((param) => L.paramShape(param));
  }

/** The fences on a defaulted parameter's body type: it becomes the value
   * arm of the synthesized `T | undefined` ABI union, so it must be a valid
   * single arm. func and Set ARE valid here: the ABI union's only test is
   * the prologue's own undefined-tag check (never a user narrowing, which
   * is what keeps map/set out of general unions), so `runner: Runner =
   * defaultRunner` and `skip: Set<string> = new Set()` arm like any ref
   * kind — the nullable-callback union shape, built by the compiler. */
  export function checkDefaultParamBodyType(L: Lowerer, param: ts.ParameterDeclaration, bodyType: IrType): void {
    if (
      bodyType.kind === "void" ||
      bodyType.kind === "map" ||
      bodyType.kind === "regex" ||
      bodyType.kind === "dyn" ||
      bodyType.kind === "jsval" ||
      isUnitType(bodyType)
    ) {
      L.unsupported(
        "SC1090",
        param,
        `parameter default values on '${L.fmt(bodyType)}'-typed parameters`,
      );
    }
  }

/** `(x as unknown as { m: (...args: unknown[]) => R }).m(args)` over a class instance or a dynamic value: the program asserts, through `unknown`, that x has a
 * callable member m (zapo's redis stores reach ioredis' mset/evalBuffer this way), so the call is the call of m on the object x, by name, exactly as the
 * assertion-free `x.m(args)` would run it. The receiver boxes to the dynamic object (identity kept), the arguments pack with their spreads in source order,
 * and the answer converts to the call's checked type (a Promise result adopts the dynamic promise). Null for any other receiver shape. */
/** `m.name(args)` where `m = require(spec)` names a module that forwards its whole export to another program module (`module.exports = require("./node.js")`)
 * and `name` has no value of its own anywhere in the program: the call is a member call on the forwarded value, as Node runs it. */
function lowerForwardedRequireMemberCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  let callee: ts.Expression = call.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined || call.questionDotToken !== undefined) return null;
  if (L.dynamic || !ts.isIdentifier(callee.expression) || !isJsSourceFile(call.getSourceFile())) return null;
  const msym = L.checker.getSymbolAtLocation(callee.name);
  if (msym !== undefined && (L.globalsBySymbol.has(msym) || L.classBySymbol.has(msym) || L.fnSigsBySymbol.has(msym))) return null;
  const dep = L.cjsBindingRequireDepOf(callee.expression);
  if (dep === null || cjsRequireAliasTargetOf(L, dep) === null) return null;
  const recv = requireDepValueOf(L, dep, locOf(call));
  if (recv === null) return null;
  const callE = dynInvokeWithSpread(L, call, recv, callee);
  const want = L.mapTypeOf(L.typeOf(call));
  return want === null || want.kind === "dyn" ? callE : L.coerceToExpected(callE, want);
}

/** `v.m(args)` where `m` is named only by a declaration file (a package's interface) and `v` lowers to a checked-dynamic value: the boxed object an interface of
 * many methods maps to, whose members are whatever the value really holds (a class instance's methods, its prototype table). The call is the dynamic member
 * call, and its answer converts to the declared result. Null for any other receiver, which keeps the refusal that follows. */
function lowerDeclOnlyDynReceiverCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken !== undefined || call.questionDotToken !== undefined) return null;
  if (L.dynamic) return null;
  const methodSym = L.checker.getSymbolAtLocation(access.name);
  const decls = methodSym ? L.checker.declarationsOf(methodSym) : [];
  if (decls.length === 0 || !decls.every((d) => d.getSourceFile().isDeclarationFile && !L.isStdlibFile(d.getSourceFile()))) return null;
  const recvT = L.mapTypeOf(L.typeOf(access.expression));
  if (recvT?.kind !== "dyn" && recvT?.kind !== "record" && recvT?.kind !== "object") return null;
  let recv = L.lowerExpr(access.expression);
  // An interface a checked cast built a VIEW of (a record of methods over a dynamic object): the members are the object's, so the call is the object's.
  if (recv.type.kind === "record" && L.shapes.get(recv.type.shapeId)?.view === true) {
    const rid = recv.type.shapeId;
    const tmp = L.declareHiddenLocal("%viewRecv", recv.type);
    const viewOf: IrExpr = { kind: "recordView", obj: { kind: "varRef", localId: tmp.id, type: recv.type, loc: locOf(call) }, shapeId: rid, type: DYN, loc: locOf(call) };
    recv = { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: tmp.id, init: recv, loc: locOf(call) }], result: viewOf, type: DYN, loc: locOf(call) };
  }
  // A compiled class instance the declaration types as an interface: the member is whatever the instance has (its methods, its prototype table), so the
  // call goes through the instance boxed, the way a dynamic receiver's would.
  if (recv.type.kind === "object") recv = internalBox(L, { kind: "dynFrom", value: recv, type: DYN, loc: locOf(call) });
  if (recv.type.kind !== "dyn") return null;
  const callE = dynInvokeWithSpread(L, call, recv, access);
  const want = L.mapTypeOf(L.typeOf(call));
  if (want === null || want.kind === "dyn") return callE;
  return (want.kind === "promise" ? L.adoptDynIntoTypedPromise(callE, want) : null) ?? L.coerceToExpected(callE, want);
}

/** `(recv.m as F)(args)`, `(recv.m)(args)`, `(recv.m!)(args)`: a parenthesized member access keeps its reference in JavaScript, so this is a METHOD call with
 * `this` = recv (zapo's redis stores call `(pipeline.hset as (...args: unknown[]) => unknown)(key, ...)`, and ioredis' generated command reads this.options). The
 * member is read and run on the receiver by name, as a dynamic receiver's own method call is. Null when the callee is a plain member access (the ordinary
 * lowering), the receiver is not a dynamic value or a class instance, or the call is optional. */
function lowerWrappedMemberCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  if (L.dynamic || call.questionDotToken !== undefined) return null;
  let node: ts.Expression = call.expression;
  let wrapped = false;
  for (;;) {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
      node = node.expression;
      wrapped = true;
    } else break;
  }
  if (!wrapped || !ts.isPropertyAccessExpression(node) || node.questionDotToken !== undefined || !ts.isIdentifier(node.name)) return null;
  if (call.arguments.some((a) => ts.isSpreadElement(a))) return null;
  const rn = node.expression;
  const rt = L.mapTypeOf(L.typeOf(rn));
  const anyLike = (L.typeOf(rn).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  if (!anyLike && (rt === null || (rt.kind !== "dyn" && rt.kind !== "object" && rt.kind !== "record"))) return null;
  if (rt !== null && rt.kind === "object" && !L.classes.has(rt.className)) return null;
  const loc = locOf(call);
  let recv = L.lowerExpr(rn);
  // An INTERFACE-typed receiver that holds a compiled class instance (`const a: Adder = new Queue()`) or a view of a dynamic object (a checked cast's
  // record of methods): the member is whatever the object has, run with the object as `this`. A plain record (an object literal) has real function
  // fields and keeps the typed path.
  if (recv.type.kind === "record") {
    // The shape is shared by every record of the interface, views and literals alike, so WHICH one this value is is a run-time answer
    // (recordIsView): a view calls through the object it views, any other record through itself boxed.
    if (L.shapes.get(recv.type.shapeId)?.view !== true || !L.dynConvertible(recv.type)) return null;
    const rid = recv.type.shapeId;
    const recT = recv.type;
    const tmp = L.declareHiddenLocal("%viewRecv", recT);
    const ref = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: recT, loc });
    const viewOf: IrExpr = { kind: "recordView", obj: ref(), shapeId: rid, type: DYN, loc };
    const selfOf: IrExpr = internalBox(L, { kind: "dynFrom", value: ref(), type: DYN, loc });
    const choice: IrExpr = { kind: "ternary", cond: { kind: "recordIsView", obj: ref(), shapeId: rid, type: BOOL, loc }, then: viewOf, else_: selfOf, type: DYN, loc };
    recv = { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: tmp.id, init: recv, loc }], result: choice, type: DYN, loc };
  }
  if (recv.type.kind === "object") recv = internalBox(L, { kind: "dynFrom", value: recv, type: DYN, loc });
  if (recv.type.kind !== "dyn") return null;
  const callE = dynInvokeWithSpread(L, call, recv, node);
  const want = L.mapTypeOf(L.typeOf(call));
  if (want === null || want.kind === "dyn") return callE;
  return (want.kind === "promise" ? L.adoptDynIntoTypedPromise(callE, want) : null) ?? L.coerceToExpected(callE, want);
}

function lowerCastReceiverMethodCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken !== undefined || call.questionDotToken !== undefined) return null;
  if (L.dynamic) return null;
  let rn: ts.Expression = access.expression;
  let throughUnknown = false;
  for (;;) {
    if (ts.isParenthesizedExpression(rn) || ts.isNonNullExpression(rn)) rn = rn.expression;
    else if (ts.isAsExpression(rn)) {
      if (rn.type.kind === ts.SyntaxKind.UnknownKeyword) throughUnknown = true;
      rn = rn.expression;
    } else break;
  }
  if (!throughUnknown) return null;
  const innerT = L.mapTypeOf(L.typeOf(rn));
  if (innerT?.kind !== "object" && innerT?.kind !== "dyn") return null;
  const loc = locOf(call);
  const recvRaw = L.lowerExpr(rn);
  if (recvRaw.type.kind !== "object" && recvRaw.type.kind !== "dyn") return null;
  const recv: IrExpr = recvRaw.type.kind === "dyn" ? recvRaw : internalBox(L, { kind: "dynFrom", value: recvRaw, type: DYN, loc });
  const callE = dynInvokeWithSpread(L, call, recv, access);
  const want = L.mapTypeOf(L.typeOf(call));
  if (want === null || want.kind === "dyn") return callE;
  return (want.kind === "promise" ? L.adoptDynIntoTypedPromise(callE, want) : null) ?? L.coerceToExpected(callE, want);
}

/** `recv.m(args)` where `m` is named only by a declaration file while the receiver's compiled class chain owns a run-time
 * prototype table (lower-prototab.ts): the member is whatever the program's computed prototype writes stored under that name.
 * The call reads the table (the receiver's class chain, nearest first) and runs the stored function with the receiver as
 * `this`; a name nothing stored is the call of undefined, which throws as JavaScript does. Null when the call is not this shape. */
function lowerProtoTabMethodCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken !== undefined || call.questionDotToken !== undefined) return null;
  if (L.dynamic) return null;
  const methodSym = L.checker.getSymbolAtLocation(access.name);
  const decls = methodSym ? L.checker.declarationsOf(methodSym) : [];
  if (decls.length === 0 || !decls.every((d) => d.getSourceFile().isDeclarationFile && !L.isStdlibFile(d.getSourceFile()))) return null;
  const recvT = L.mapTypeOf(L.typeOf(access.expression));
  if (recvT?.kind !== "object") return null;
  const info = L.classes.get(recvT.className);
  const name = access.name.text;
  if (info === undefined || info.builtinError || !hasProtoTab(L, info)) return null;
  if (L.findMethodOn(info, name) !== null || findGenericMethodOn(L, info, name) !== null || L.findMethodOn(info, `get:${name}`) !== null) return null;
  const loc = locOf(call);
  const recv = L.lowerExpr(access.expression);
  if (recv.type.kind !== "object") return null;
  const recvTmp = L.declareHiddenLocal("%ptRecv", recv.type);
  const fnTmp = L.declareHiddenLocal("%ptFn", DYN);
  const recvRef: IrExpr = { kind: "varRef", localId: recvTmp.id, type: recv.type, loc };
  const boxed: IrExpr = internalBox(L, { kind: "dynFrom", value: recvRef, type: DYN, loc });
  const fn = protoTabReadChain(L, info, { kind: "strLit", value: name, type: STRING, loc }, null, loc);
  // A spread argument (`redis.del(...keys)`) packs through the call's own spread list: each spread source flattens in place, in source order,
  // exactly as the dynamic call of a spread does, and V8's not-iterable error names the spelling.
  const spreads: { arg: number; what: string }[] = [];
  const args: IrExpr[] = [];
  for (const a of call.arguments) {
    const spread = ts.isSpreadElement(a);
    const node = spread ? a.expression : a;
    const v = L.coerceToExpected(L.lowerExpr(node), DYN);
    if (v.type.kind !== "dyn") L.unsupported("SC1100", a, `passing '${L.fmt(v.type)}' values to a prototype-installed method (the value cannot convert into the checked-dynamic tree)`);
    if (spread) spreads.push({ arg: args.length, what: node.getText() });
    args.push(v);
  }
  const callE = dynCallWithThis(L, boxed, { kind: "varRef", localId: fnTmp.id, type: DYN, loc }, args, access.getText(), loc, spreads);
  const want = L.mapTypeOf(L.typeOf(call));
  let result: IrExpr = callE;
  if (want !== null && want.kind !== "dyn") {
    result = (want.kind === "promise" ? L.adoptDynIntoTypedPromise(callE, want) : null) ?? L.coerceToExpected(callE, want);
  }
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: recvTmp.id, init: recv, loc },
      { kind: "varDecl", localId: fnTmp.id, init: fn, loc },
    ],
    result,
    type: result.type,
    loc,
  };
}

/** A method call on a value from an UNCOMPILABLE declaration-only module —
   * a `.d.ts` (workspace or npm) with no compiled implementation twin, the
   * protobufjs `proto.X.decode(...)` shape. The module ships no compilable
   * body, so the call cannot run in a static build: it is a COMPILE REFUSAL
   * that names the member and says why its module has no body. (It used to
   * lower to a runtime trap that threw when reached; a build that compiles
   * a call it cannot run is not a build of the program.)
   *
   * Applies only when EVERY declaration of the called member is in a
   * NON-stdlib declaration file: the stdlib's own gaps get their own
   * stdlib refusal, and a member with a compiled declaration has a real
   * body to call. Static builds only: under --dynamic the island executes
   * the call. Returns normally when it does not apply. */
  export function refuseUncompilableExternMethod(
    L: Lowerer,
    call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
  ): void {
    if (L.dynamic) return;
    const methodSym = L.checker.getSymbolAtLocation(access.name);
    const decls = methodSym ? L.checker.declarationsOf(methodSym) : [];
    if (decls.length === 0) return;
    const uncompilable = decls.every((d) => {
      const sf = d.getSourceFile();
      return sf.isDeclarationFile && !L.isStdlibFile(sf);
    });
    if (!uncompilable) return;
    // SCRIPTC_DTSTWIN_WHY probe: reports whether the declaration module's
    // twin was compiled, so one run says whether "ships only a declaration
    // file" is the true story at these sites.
    if (process.env["SCRIPTC_DTSTWIN_WHY"] !== undefined) {
      const sf0 = decls[0]!.getSourceFile();
      process.stderr.write(
        `DTSTWIN methodtrap '${access.getText()}' decl=${sf0.fileName} twinCompiled=${L.declTwinCompiled(sf0)}\n`,
      );
    }
    const member = access.getText();
    const modSf = decls[0]!.getSourceFile();
    // Named by the PACKAGE that ships the code when the declaration lives in
    // node_modules (a DefinitelyTyped `@types/x` twin names `x`), by path
    // otherwise.
    const modFile = (() => {
      const norm = modSf.fileName.replaceAll("\\", "/");
      const at = norm.lastIndexOf("/node_modules/");
      if (at < 0) return norm;
      const parts = norm.slice(at + "/node_modules/".length).split("/");
      if (parts[0] === "@types" && parts[1] !== undefined) return parts[1];
      if (parts[0]!.startsWith("@") && parts[1] !== undefined) return `${parts[0]}/${parts[1]}`;
      return parts[0]!;
    })();
    // WHY the module has no body for this member: the two answers are
    // different facts, and the twin question tells them apart.
    const why = L.declTwinCompiled(modSf)
      ? `its module '${modFile}' compiled, but no body for this member lowers out of it`
      : `its module '${modFile}' ships only a declaration file`;
    L.unsupported(
      "SC1090",
      call,
      `calling '${member}' (it has no compiled implementation: ${why}; this call cannot run in a static build)`,
    );
  }

/** The SOURCE of a spread that the checked-dynamic tier will walk at RUN
 * time, normalized to something the walk can actually iterate.
 *
 * scr_dyn_arr_push_spread iterates exactly three dyn kinds without an
 * engine: ARR, STR and BYTES. `canConvertToDyn` is a far wider door — a
 * Set, a Map, a class instance, a promise and a func all box by
 * REFERENCE and convert perfectly well, and then the walk reaches a box
 * it cannot step and throws V8's spread-call TypeError at a call Node
 * completes. Admitting those was a wrong answer, not a missing feature.
 *
 * So the statically-ITERABLE kinds drain into a fresh array here first,
 * exactly as an array literal's spread drains them (setIntrinsic
 * toArray, classIteratorDrainCall, bytesIntrinsic toArray for the wider
 * views), and everything left that would box unwalkable refuses by
 * NAME. A `dyn` source stays as it is: what it holds is a run-time fact,
 * and the walk's own texts are the answer. */
export function dynSpreadSource(L: Lowerer, blame: ts.Node, src: IrExpr, where: string): IrExpr {
  const loc = src.loc;
  if (src.type.kind === "set") {
    src = { kind: "setIntrinsic", method: "toArray", receiver: src, args: [], type: arrayOf(src.type.elem), loc };
  } else if (src.type.kind === "object" || src.type.kind === "generator") {
    const drained = L.classIteratorDrainCall(src, loc);
    if (drained) src = drained;
  } else if (src.type.kind === "bytes" && src.type.elem !== "u8" && src.type.elem !== "buf") {
    // The wider views are dense numeric iterables; only bytes<u8> has a
    // dyn box the walk steps directly (SCR_DYN_BYTES, byte by byte).
    src = { kind: "bytesIntrinsic", method: "toArray", receiver: src, args: [], type: arrayOf(F64), loc };
  }
  if (!spreadWalkableAsDyn(L, src.type)) {
    L.unsupported(
      "SC1090",
      blame,
      `spreading '${L.fmt(src.type)}' into ${where} (the spread source has to reach the checked-dynamic tier as ` +
        `an array, a string or a Uint8Array: those are the kinds its run-time walk can step)`,
    );
  }
  if (src.type.kind !== "dyn" && !canConvertToDyn(src.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
    L.unsupported(
      "SC1090",
      blame,
      `spreading '${L.fmt(src.type)}' into ${where} (the spread source must be a value the checked-dynamic tier ` +
        `can hold, so its elements can be walked at run time)`,
    );
  }
  return src;
}

/** Whether a dyn BOX of this type is a kind scr_dyn_arr_push_spread
 * steps: an array (SCR_DYN_ARR), a string (SCR_DYN_STR), bytes<u8>
 * (SCR_DYN_BYTES), or a dyn value whose kind is only known at run time.
 * A union boxes its ACTIVE arm, so it is walkable exactly when every arm
 * is. */
function spreadWalkableAsDyn(L: Lowerer, t: IrType): boolean {
  if (t.kind === "dyn") return true;
  if (t.kind === "array" || t.kind === "string") return true;
  if (t.kind === "bytes") return t.elem === "u8";
  if (t.kind === "union") {
    const def = L.unions.get(t.unionId);
    return def !== undefined && def.arms.length > 0 &&
      def.arms.every((a) => spreadWalkableAsDyn(L, a));
  }
  return false;
}

/** The DYN rest pack, spreads included — the one call-completion slot
   * whose arity is allowed to be a runtime fact.
   *
   * Every other parameter slot is a fixed ABI position, so a spread into
   * one has no home (the compile-time completion would have to know the
   * array's length). A dyn rest slot is different in kind: the callee
   * receives ONE checked-dynamic array and reads its `length` and indices
   * through the keyed-dyn paths, so the pack's length IS the call's arity
   * and the ABI never changes shape. Spreads therefore flatten INTO the
   * pack at run time (dynArrLit's `spreads`, emitted as
   * scr_dyn_arr_push_spread — arrays element-by-element, strings by code
   * point, bytes by byte, everything else V8's spread-call TypeError).
   *
   * Every SOURCE goes through dynSpreadSource first, which is what makes
   * the walk's three kinds enough: the statically-iterable ones drain
   * into an array there, and a source that would box unwalkable refuses
   * by name rather than reaching a box the walk cannot step. */
  export function dynRestPack(L: Lowerer, sources: readonly (ts.Expression | { ir: IrExpr })[],
    blame: ts.Node, loc: SrcLoc,): IrExpr {
    const isIr = (s: ts.Expression | { ir: IrExpr }): s is { ir: IrExpr } => !("kind" in s);
    // WHICH TypeError text a non-iterable source throws depends on the
    // spread's syntactic position — V8 takes the optimized apply-path
    // text only for a SOLE spread in LAST position, and drives the real
    // iterator protocol (whose texts describe the value) otherwise. Same
    // rule, same measurement, as the variadic Object.assign pack.
    const spreadCount = sources.filter((s) => "kind" in s && ts.isSpreadElement(s as ts.Node)).length;
    const spreads: { at: number; what: string | null }[] = [];
    const elems = sources.map((a, i): IrExpr => {
      if (isIr(a)) return L.coerceInto(blame, a.ir, DYN);
      if (ts.isSpreadElement(a)) {
        const src = dynSpreadSource(L, a, L.lowerExpr(a.expression), "a dynamic rest parameter");
        const optimized = spreadCount === 1 && i === sources.length - 1;
        spreads.push({ at: i, what: optimized ? a.expression.getText() : null });
        return L.coerceInto(a.expression, src, DYN);
      }
      return L.lowerExprExpecting(a, DYN);
    });
    return { kind: "dynArrLit", elems, ...(spreads.length > 0 ? { spreads } : {}), type: DYN, loc };
  }

/** A callee reference with no effects of its own: an identifier, `this`, or
   * a property chain over those. */
  function plainCalleeRef(e: ts.Expression): boolean {
    if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
    return ts.isPropertyAccessExpression(e) && plainCalleeRef(e.expression);
  }

/** CALL-SITE COMPLETION — the frontend half of the one-signature contract
   * (enforced by ir/validate.ts): every call lowers to exactly the callee's full ABI
   * parameter list, so backends and the validator stay count-exact and no
   * runtime arity machinery exists. Omitted trailing args for omittable
   * params become the interned undefined arm (which is also what an
   * explicitly-passed `undefined` wraps to — both trigger a default, JS-
   * exact); a rest param packs the surplus args (possibly zero) into one
   * array literal, evaluated in source order at the call site. */
  export function completeArgs(L: Lowerer, argNodes: readonly ts.Expression[],
    shapes: readonly ParamShape[],
    loc: SrcLoc,
    blame: ts.Node,
    /** Pre-lowered values virtually PREPENDED to the argument list — the
     * tagged-template strings object, which has no ts.Expression to lower
     * (lowerTaggedTemplate builds it). Each rides the same slot-directed
     * coercion an ordinary argument gets (coerceInto against its shape,
     * DYN conversion in a dyn rest, element coercion in a typed rest). */
    leading?: readonly IrExpr[],): IrExpr[] {
    type ArgSource = ts.Expression | { ir: IrExpr };
    const isIr = (s: ArgSource | undefined): s is { ir: IrExpr } =>
      s !== undefined && !("kind" in s);
    const sources: readonly ArgSource[] =
      leading && leading.length > 0 ? [...leading.map((ir) => ({ ir })), ...argNodes] : argNodes;
    const restAt = shapes.findIndex((s) => s.mode === "rest" || s.mode === "dynRest" || s.mode === "islandRest");
    const positional = restAt >= 0 ? shapes.slice(0, restAt) : [...shapes];
    // A spread LAST among the arguments and landing on checked-dynamic (untyped JS) parameters only: the flattened array is read element by element,
    // a missing element is undefined (JS), and surplus elements are dropped. The spread operand is re-read per parameter, so it must be pure
    // (an identifier): `new Redis(...args)`, `f(...args)` over an untyped signature.
    const spreadIdx = sources.findIndex((s) => !isIr(s) && ts.isSpreadElement(s));
    const spreadNode = spreadIdx >= 0 ? (sources[spreadIdx] as ts.SpreadElement) : null;
    const spreadFills =
      spreadNode !== null && spreadIdx === sources.length - 1 && spreadIdx < positional.length &&
      ts.isIdentifier(spreadNode.expression) &&
      positional.slice(spreadIdx).every((s) => s.type.kind === "dyn" && s.mode !== "omittable" && s.mode !== "rest");
    const flattened = (): IrExpr => ({
      kind: "dynArrLit",
      elems: [L.lowerExprExpecting(spreadNode!.expression, DYN)],
      spreads: [{ at: 0, what: spreadNode!.expression.getText() }],
      type: DYN,
      loc,
    });
    const out: IrExpr[] = positional.map((shape, i) => {
      if (spreadFills && i >= spreadIdx) {
        return { kind: "libCall", fn: "dyn.arrAt", args: [flattened(), { kind: "numLit", value: i - spreadIdx, type: F64, loc }], type: DYN, loc };
      }
      const src = sources[i];
      if (isIr(src)) return L.coerceInto(blame, src.ir, shape.type);
      const arg = src;
      if (arg && ts.isSpreadElement(arg)) {
        // A spread landing on FIXED parameter positions would need the
        // array's length to decide arity at runtime — the compile-time
        // completion has no home for that. Spreads fill REST slots only.
        L.unsupported(
          "SC1090",
          arg,
          "spread arguments into fixed parameter positions (a spread can only fill a rest parameter)",
        );
      }
      // The ARGUMENT destination for recordKeyReadAtUndefinedArm: an
      // index-signature keyed read into a parameter DECLARED with an
      // undefined arm reads at that arm's width instead of trapping on the
      // miss (lowerArgExpecting; identical to lowerExprExpecting wherever
      // the rung declines).
      if (arg) return L.lowerArgExpecting(arg, shape.type);
      if (shape.mode !== "omittable") {
        // A missing argument for a CHECKED-DYNAMIC param (an implicit-any
        // JS signature called short — `mustCall(fn)` with `expected`
        // omitted): JS fills undefined, and the dyn slot holds exactly
        // that — the undefined dyn value. tsc's arity families don't gate
        // .js builds (SEMANTICS.md 116), so the completion lands here.
        if (shape.type.kind === "dyn") {
          return { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc };
        }
        // tsc's arity checking admits omitting only the omittable suffix;
        // reaching here means a call form we don't model — defensive.
        L.unsupported("SC1090", blame, "this call form");
      }
      return L.undefinedArgFor(shape.type, loc, blame);
    });
    if (restAt >= 0 && shapes[restAt]!.mode === "islandRest") {
      // The ISLAND variadic pack: surplus arguments marshal into one
      // fresh ENGINE array — exactly what the REST host-call adapter
      // hands the closure for indirect calls.
      const elems = sources.slice(restAt).map((a): IrExpr => {
        if (isIr(a)) return L.coerceInto(blame, a.ir, JSVAL);
        if (ts.isSpreadElement(a)) {
          L.unsupported("SC1090", a, "spread arguments into an island rest parameter");
        }
        return L.lowerExprExpecting(a, JSVAL);
      });
      out.push({ kind: "jsOp", op: "arrLit", args: elems, type: JSVAL, loc });
    } else if (restAt >= 0 && shapes[restAt]!.mode === "dynRest") {
      // The VARIADIC dyn pack (a JS `...args` with no static element
      // type, or the synthetic `arguments` slot): surplus arguments
      // convert through the dyn boundary into one fresh dyn array —
      // exactly what the boxed call thunk builds for indirect calls.
      out.push(dynRestPack(L, sources.slice(restAt), blame, loc));
    } else if (restAt >= 0 && shapes[restAt]!.type.kind === "dyn") {
      // A SPELLED `...args: unknown[]`: the slot is the checked-dynamic
      // array (dynRest's literal, but a real declared parameter — the
      // callee reads length/index through the same keyed-dyn paths).
      out.push(dynRestPack(L, sources.slice(restAt), blame, loc));
    } else if (restAt >= 0) {
      const restType = shapes[restAt]!.type;
      // A TUPLE-typed rest (`(...[x, y]: [number, number])` — the pattern
      // rest form): tsc pins the call to exactly the tuple's arity, so
      // the pack is a positional record literal. Spreads stay fenced —
      // their length is a runtime fact the fixed shape cannot take.
      if (restType.kind === "record") {
        const tupleShape = L.shapes.get(restType.shapeId);
        if (tupleShape?.tuple) {
          const rest = sources.slice(restAt);
          if (rest.some((a) => !isIr(a) && ts.isSpreadElement(a)) || rest.length !== tupleShape.fields.length) {
            L.unsupported("SC1090", blame, "spread or arity-mismatched arguments into a tuple-typed rest parameter");
          }
          out.push({
            kind: "recordLit",
            fields: rest.map((a, i) => {
              const f = tupleShape.fields.find((x) => x.name === String(i))!;
              return { name: f.name, value: isIr(a) ? L.coerceInto(blame, a.ir, f.type) : L.lowerExprExpecting(a, f.type) };
            }),
            type: restType,
            loc,
          });
          return out;
        }
      }
      if (restType.kind !== "array") L.unsupported("SC1090", blame, "this call form");
      // The rest pack is a fresh array per call; surplus SPREADS copy
      // their elements in (JS-exact — `f(a, ...xs, b, ...ys)` packs in
      // order, sources untouched).
      const spreads: number[] = [];
      const elems = sources.slice(restAt).map((a, i) => {
        if (isIr(a)) return L.coerceInto(blame, a.ir, restType.elem);
        if (ts.isSpreadElement(a)) {
          let src = L.lowerExpr(a.expression);
          // A same-element Set spread drains first (setIntrinsic toArray).
          if (src.type.kind === "set" && typeEquals(src.type.elem, restType.elem)) {
            src = { kind: "setIntrinsic", method: "toArray", receiver: src, args: [], type: arrayOf(src.type.elem), loc: locOf(a) };
          }
          // A CLASS ITERABLE spread (`foo(...new SymbolIterator)`) drains
          // through its protocol into a fresh array (classIteratorDrainCall).
          if (src.type.kind === "object" || src.type.kind === "generator") {
            const drained = L.classIteratorDrainCall(src, locOf(a), restType.elem);
            if (drained) src = drained;
          }
          // Same-family arrays whose element lifts reshape through the
          // interned width helper (the array-literal spread rule).
          if (src.type.kind === "array" && !typeEquals(src.type, restType)) {
            const w = L.widthCoerce(src, restType);
            if (w) src = w;
          }
          if (!typeEquals(src.type, restType)) {
            L.unsupported(
              "SC1090",
              a,
              `spreading '${L.fmt(src.type)}' into a '${L.fmt(restType)}' rest parameter (only a same-element-type array spreads)`,
            );
          }
          spreads.push(i);
          return src;
        }
        // THE SAME ARGUMENT DESTINATION as the positional branch above
        // (completeArgs' `L.lowerArgExpecting(arg, shape.type)`, ~40 lines
        // up): a plain, non-spread element flowing into a typed REST slot
        // is exactly as much an "argument" as a positional one, and
        // recordKeyReadAtUndefinedArm's admission question ("does the
        // DECLARED destination already carry an undefined arm") does not
        // change shape because the destination happens to be array element
        // N of a rest pack rather than parameter N directly. Using
        // lowerExprExpecting here was the parity gap: every non-spread rest
        // argument silently skipped the rung lowerArgExpecting offers
        // everywhere else a value flows into a typed slot by call-argument
        // position. A declined rung (expected not a union-with-undefined,
        // or the node outside the syntactic guard) falls through to
        // lowerExprExpecting internally, so this is a strict superset of
        // the old behavior, not a new path.
        // allowTernaryArm=true: the ONLY call site passing it (see the
        // flag's own doc on lowerArgExpecting) -- a rest-slot element that
        // is itself a plain ternary (`cond ? attrs.x : undefined`, zapo's
        // WaMessageCoordinator.ts:941/948) puts a ConditionalExpression at
        // the argument's own top node, which the identifier/property-access
        // guard above never matched -- so the read inside never reached the
        // rung at all. Every OTHER lowerArgExpecting call site in this file
        // (the positional branch above, call-callee forwarding elsewhere)
        // keeps the default false and is untouched.
        return L.lowerArgExpecting(a, restType.elem, true);
      });
      out.push({ kind: "arrayLit", elems, ...(spreads.length > 0 ? { spreads } : {}), type: restType, loc });
    } else {
      // Surplus args without a rest param: JS evaluates them in order and
      // DROPS them (tsc's arity families don't gate .js builds —
      // SEMANTICS.md 116, so `f(a, b, c, d)` against `function f(a, b, c)`
      // reaches here). The completed call has no slot for them — pushing
      // them through would break the one-signature contract (the validator
      // catches exactly that). Effect-free lowerings (literals, plain
      // reads, closures — the recordLit drop-field list) drop at compile
      // time, JS-exact; an EFFECTFUL surplus (a call, an await, an
      // assignment) has no evaluation slot in an expression-position
      // completion, so it fences by name rather than silently not running.
      const effects: IrStmt[] = [];
      for (let i = positional.length; i < sources.length; i++) {
        const a = sources[i]!;
        if (isIr(a)) continue; // pre-lowered leading values are effect-free
        if (ts.isSpreadElement(a)) {
          L.unsupported(
            "SC1090",
            a,
            "spread arguments into fixed parameter positions (a spread can only fill a rest parameter)",
          );
        }
        const v = L.lowerExpr(a);
        if (
          v.kind !== "unitLit" && v.kind !== "numLit" && v.kind !== "strLit" &&
          v.kind !== "boolLit" && v.kind !== "varRef" && v.kind !== "closure"
        ) {
          effects.push({ kind: "exprStmt", expr: v, loc: locOf(a) });
        }
      }
      if (effects.length > 0) {
        // The effectful surplus runs AFTER every kept argument and BEFORE the
        // call (JS order). Arguments emit left to right, so the last kept
        // argument hosts them: its value is captured into a hidden local, the
        // surplus statements run after it, and the local is the argument.
        // With no kept argument (a call to a zero-parameter function) no
        // argument slot exists, so the call expression carries them instead:
        // Lowerer.lowerExpr wraps the lowered call in a seqExpr, which runs
        // after the callee reference and before the call. Only a plain callee
        // reference is admitted ahead of the surplus effects.
        if (out.length === 0) {
          if ((ts.isCallExpression(blame) || ts.isNewExpression(blame)) && plainCalleeRef(blame.expression)) {
            L.callPreludes.set(blame, effects);
            return out;
          }
          L.unsupported(
            "SC1090",
            blame,
            "surplus arguments with side effects into a function with no parameters (JS evaluates them before the call and drops them; only a plain callee reference can carry them)",
          );
        }
        const last = out.length - 1;
        const held = out[last]!;
        const h = L.declareHiddenLocal("%surplusHost", held.type);
        out[last] = {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: h.id, init: held, loc }, ...effects],
          result: { kind: "varRef", localId: h.id, type: held.type, loc },
          type: held.type,
          loc,
        };
      }
    }
    return out;
  }

/** The undefined arm of an undefined-armed union `type`, wrapped (a
   * unitLit under a unionWrap) — the value every "absent" slot holds: an
   * omitted optional argument, an omitted optional record field. Null when
   * `type` has no undefined arm to wrap into. */
  export function wrappedUndefined(L: Lowerer, type: IrType, loc: SrcLoc): IrExpr | null {
    const unit: IrExpr = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
    const wrapped = L.coerceToExpected(unit, type);
    return wrapped.kind === "unionWrap" ? wrapped : null;
  }

/** The synthesized argument for an omitted omittable param: the interned
   * undefined arm of the param's `T | undefined` ABI union, or the checked-dynamic tree
   * undefined for a checked-dynamic param (`bar?: any`). */
/** The "absent argument" value for a param SLOT type, or null when the
   * slot cannot hold one: the interned undefined arm for undefined-armed
   * unions, the dyn undefined for checked-dynamic slots, the engine's own
   * undefined for island slots. Shared by every call-completion loop
   * (direct calls and calls through func-typed values). */
  export function omittedArgFor(L: Lowerer, type: IrType, loc: SrcLoc): IrExpr | null {
    if (type.kind === "dyn") return dynUndefinedExpr(loc);
    if (type.kind === "jsval") return { kind: "jsOp", op: "undefLit", args: [], type: JSVAL, loc };
    return L.wrappedUndefined(type, loc);
  }

  export function undefinedArgFor(L: Lowerer, type: IrType, loc: SrcLoc, blame: ts.Node): IrExpr {
    if (type.kind === "dyn") return dynUndefinedExpr(loc);
    // An omitted argument for an ISLAND-typed omittable param (`f()` where
    // f's `x = a` default is jsval-shaped): the engine's own undefined.
    if (type.kind === "jsval") return { kind: "jsOp", op: "undefLit", args: [], type: JSVAL, loc };
    const wrapped = L.wrappedUndefined(type, loc);
    if (!wrapped) {
      // Omittable params always carry an undefined-armed union (paramShape
      // guarantees it) — defensive.
      L.unsupported("SC1090", blame, "this call form");
    }
    return wrapped;
  }

/** DECISION (recorded here): function VALUES keep exact-arity semantics — a
   * func-typed IrType spells one completed signature, so a function whose
   * declaration has optional/default/rest parameters can become a value only
   * where the target type spells that exact signature with required
   * parameters (`x?: T` / `x: T = e` params appear as literal `T | undefined`
   * unions; a rest signature is never spellable without `...`, which func
   * types reject). Direct calls get the full feature. */
  /** Arguments for a call THROUGH A VALUE whose signature ends in a rest
   * parameter: the compiled slot is one array (mapType's rest mapping), so
   * the surplus arguments pack into an array literal at the call site —
   * the same reshaping a direct call performs, moved to the caller because
   * a value call has no declaration to read. Returns null when the
   * resolved signature has no rest slot, when a spread argument makes the
   * count run-time, or when the callee's own type never spelled the array
   * (an island or dyn-tier slot keeps its existing story). */
  function restPackedArgs(L: Lowerer, expr: ts.CallExpression, params: readonly IrType[],
    loc: SrcLoc, calleeRestIn = false,): IrExpr[] | null {
    if (params.length === 0) return null;
    // A closure whose slot is ONE dyn pack (a merged overload set that holds
    // a rest overload, mapTypeInner's declMember branch): the closure's
    // calling convention is the pack alone, whatever arity the checker
    // resolved the call to. Every argument packs; the resolved overload's own
    // positions are checked by tsc, and a dyn element is checked at the read.
    if (calleeRestIn && params.length === 1 && params[0]!.kind === "dyn") {
      return [dynRestPack(L, expr.arguments, expr, loc)];
    }
    const restT = params[params.length - 1]!;
    if (restT.kind !== "array" && restT.kind !== "dyn") return null;
    const sig = L.checker.getResolvedSignature(expr);
    if (!sig) return null;
    const sigParams = sig.getParameters();
    if (sigParams.length !== params.length) return null;
    const restDecl = L.checker.valueDeclarationOf(sigParams[sigParams.length - 1]!);
    if (!restDecl || !ts.isParameter(restDecl) || restDecl.dotDotDotToken === undefined) return null;
    const fixed = params.length - 1;
    if (expr.arguments.length < fixed) return null;
    // A spread landing on a FIXED position keeps its refusal — only the
    // rest tail can take a runtime arity, and only when the slot is dyn
    // (a typed array slot's pack is same-element, which completeArgs'
    // array branch owns; here there is no declaration to read).
    if (expr.arguments.slice(0, fixed).some((a) => ts.isSpreadElement(a))) return null;
    const tailSpread = expr.arguments.slice(fixed).some((a) => ts.isSpreadElement(a));
    if (tailSpread && restT.kind !== "dyn") return null;
    const out = expr.arguments
      .slice(0, fixed)
      .map((a, i) => L.lowerArgExpecting(a, params[i]));
    if (restT.kind === "dyn") {
      out.push(dynRestPack(L, expr.arguments.slice(fixed), expr, loc));
      return out;
    }
    const elems = expr.arguments.slice(fixed).map((a) => L.lowerExprExpecting(a, restT.elem));
    out.push({ kind: "arrayLit", elems, type: restT, loc });
    return out;
  }

  /** `keyObject.export({ format: "der", type: "spki" | "pkcs8" })` — the raw
   * DER framing, a Buffer. A half that does not match the type throws Node's
   * TypeError at run time. */
  function lowerKeyObjectDerExport(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const opt = call.arguments[0];
    if (!opt || !ts.isObjectLiteralExpression(opt) || opt.properties.length !== 2) return null;
    let format: string | undefined;
    let type: string | undefined;
    for (const prop of opt.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || !ts.isStringLiteral(prop.initializer)) return null;
      if (prop.name.text === "format") format = prop.initializer.text;
      else if (prop.name.text === "type") type = prop.initializer.text;
      else return null;
    }
    if (format !== "der" || (type !== "spki" && type !== "pkcs8")) return null;
    const recv = L.lowerExpr(access.expression);
    if (recv.type.kind !== "keyobj") return null;
    const loc = locOf(call);
    return {
      kind: "libCall",
      fn: "key.exportDer",
      args: [recv, { kind: "boolLit", value: type === "spki", type: BOOL, loc }],
      type: BYTES_U8,
      loc,
    };
  }

  /** `keyObject.export({ format: "jwk" })`. Any other option shape (pem, a
   * cipher/passphrase) keeps the stdlib fence: those need PEM framing and key
   * encryption, neither of which this runtime has. */
  function lowerKeyObjectJwkExport(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const recv = L.lowerExpr(access.expression);
    if (recv.type.kind !== "keyobj") return null;
    const opt = call.arguments[0];
    if (!opt || !ts.isObjectLiteralExpression(opt) || opt.properties.length !== 1) return null;
    const only = opt.properties[0];
    if (
      !only || !ts.isPropertyAssignment(only) || !ts.isIdentifier(only.name) ||
      only.name.text !== "format" || !ts.isStringLiteral(only.initializer) ||
      only.initializer.text !== "jwk"
    ) {
      return null;
    }
    const loc = locOf(call);
    const mapped = L.mapTypeOf(L.typeOf(call));
    if (mapped?.kind !== "record") return null;
    const shape = L.shapes.get(mapped.shapeId);
    const dField = shape?.fields.find((f) => f.name === "d");
    if (!dField) return null;
    const dStr: IrExpr = { kind: "libCall", fn: "key.jwkD", args: [recv], type: STRING, loc };
    const absent = L.wrappedUndefined(dField.type, loc);
    if (!absent) return null;
    const dWrapped = L.coerceInto(call, dStr, dField.type);
    const d: IrExpr = {
      kind: "ternary",
      cond: { kind: "libCall", fn: "key.isPriv", args: [recv], type: BOOL, loc },
      then: dWrapped,
      else_: absent,
      type: dField.type,
      loc,
    };
    const armed = (name: string, v: IrExpr): { name: string; value: IrExpr } => {
      const f = shape?.fields.find((x) => x.name === name);
      return { name, value: f ? L.coerceInto(call, v, f.type) : v };
    };
    return {
      kind: "recordLit",
      fields: [
        armed("crv", { kind: "libCall", fn: "key.crv", args: [recv], type: STRING, loc }),
        { name: "d", value: d },
        armed("kty", { kind: "strLit", value: "OKP", type: STRING, loc }),
        armed("x", { kind: "libCall", fn: "key.jwkX", args: [recv], type: STRING, loc }),
      ],
      type: mapped,
      loc,
    };
  }

/** The contextual type of an OBJECT-LITERAL METHOD's value, which
   * `getContextualType` cannot answer: a MethodDeclaration is not an
   * Expression, so tsc has no contextual query for it. The literal itself
   * does have one, and the member's own type is that record's property —
   * `const c: Conn = { run(sql, params?) {...} }` gives `run` the slot
   * `Conn.run` declares. Null when the literal is unannotated (the
   * inferred type IS the value, so there is nothing to check against) or
   * the target has no such property. */
  function objLitMemberTargetType(L: Lowerer, node: ts.Node): ts.Type | null {
    if (!ts.isMethodDeclaration(node)) return null;
    const parent: ts.Node | undefined = node.parent;
    if (parent === undefined || !ts.isObjectLiteralExpression(parent)) return null;
    const name = node.name;
    const key = ts.isIdentifier(name)
      ? name.text
      : ts.isStringLiteral(name)
        ? name.text
        : null;
    if (key === null) return null;
    // A literal with no contextual type (`let a = { test<K>(...) {...} }`)
    // still has its own type; the member the shape kept reads off that type.
    const objT = L.checker.getContextualType(parent) ?? L.checker.getTypeAtLocation(parent);
    if (objT === undefined) return null;
    const sym = L.checker.getPropertyOfType(objT, key);
    if (sym === undefined) return null;
    return L.checker.getTypeOfSymbol(sym);
  }

  export function requireExactArityValue(L: Lowerer, blame: ts.Node,
    contextual: ts.Expression | null,
    shapes: readonly ParamShape[],
    funcType: IrType,
    /** A target type the caller resolved itself, for value positions
     * `getContextualType` has no query for (an object-literal method). */
    resolvedTarget?: ts.Type | null,): void {
    // dynRest params ride the boxed thunk (JS arity — no completed-ABI
    // spelling exists or is needed); they don't gate the value form.
    // Dynamic-tier omittable params (`{} = a` with `a: any` — jsval/dyn
    // slots) don't either: their ABI slot IS the declared param type (no
    // synthesized union), so every func-type spelling of the signature
    // already matches and short calls through the value complete with the
    // tier's undefined (omittedArgFor).
    if (
      shapes.every(
        (s) =>
          s.mode === "required" ||
          s.mode === "dynRest" ||
          s.mode === "islandRest" ||
          // A STATIC rest slot is an ordinary required array parameter in
          // the compiled ABI, and func types now spell it (mapType's rest
          // mapping) — so the value form is exact.
          s.mode === "rest" ||
          (s.mode === "omittable" && (s.type.kind === "dyn" || s.type.kind === "jsval")),
      )
    ) {
      return;
    }
    if (shapes.some((s) => s.mode === "rest")) {
      L.unsupported("SC1090", blame, "functions with rest parameters as values (call them directly)");
    }
    // The type the value FLOWS under must spell the completed ABI: the
    // contextual (target) type when one exists, otherwise the expression's
    // OWN inferred type — the unannotated-const case (`const f = (x = 5) =>
    // ...`), where every later read types the value by that inference and
    // optional/defaulted params spell their `T | undefined` slots (mapType's
    // completed-signature contract), so omitted trailing args complete with
    // the undefined arm like any direct call.
    const target = contextual
      ? L.checker.getContextualType(contextual)
      : (resolvedTarget ?? undefined);
    // A real expression position (contextual is the lambda itself, not a
    // declaration form) whose surrounding syntax supplies NO contextual
    // type at all (the unannotated-const case) commits this value to no
    // destination yet — there is nothing for the completed ABI to
    // disagree with. Re-deriving the lambda's "own type" through the
    // general type mapper to confirm that tautology is where this used to
    // fence for real code: that mapper refuses a bare `any` ANYWHERE in
    // the signature (mapType's any->null rule, off outside --dynamic), so
    // any untyped sub-component — the inner handler's own parameters in a
    // curried `(opts = {}) => (ctx) => ...` factory, the common shape of
    // untyped npm callback factories — poisoned the confirmation even
    // though lambdaSignature's shapes already gave funcType a sound
    // completed signature (optional/defaulted params armed, untyped
    // sub-parts carried as 'dyn'). Skip the confirmation instead of
    // failing it: a later real destination gets its own compatibility
    // check (general assignment/coercion, or this same rule at that use)
    // when one exists; declaration forms with structurally no target
    // (nested function declarations) still fall through below unchanged,
    // since contextual is null there, not merely untyped.
    if (contextual && target === undefined) return;
    const mapped = target
      ? L.mapTypeOf(target)
      : contextual
        ? L.mapTypeOf(L.typeOf(contextual))
        : null;
    if (mapped && typeEquals(mapped, funcType)) return;
    // A union-typed slot (`runner || defaultRunner` under a
    // `CommandRunner | undefined` context): the value can only inhabit
    // the union's one func arm — judge by it.
    let mappedFn: IrType | null =
      mapped?.kind === "union"
        ? (() => {
            const arms = L.unions.get(mapped.unionId)?.arms.filter((a) => a.kind === "func") ?? [];
            return arms.length === 1 ? arms[0]! : null;
          })()
        : mapped;
    // A contextual type that maps to something non-functional (`picked ||
    // defaultRunner` — tsc's contextual answer for the rhs is not the
    // slot): judge by the expression's OWN completed type; the slot's
    // coercion still enforces (or adapts) the flow it lands in.
    if (mappedFn?.kind !== "func" && contextual) {
      mappedFn = L.mapTypeOf(L.typeOf(contextual));
    }
    if (mappedFn && typeEquals(mappedFn, funcType)) return;
    // A target signature that agrees on the completed parameters and
    // differs only by RETURNING the structural spawnSync-result record
    // (the CommandRunner shape): the slot coercion bridges with the
    // interned runner-value adapter, so the value passes here.
    if (
      mappedFn?.kind === "func" &&
      funcType.kind === "func" &&
      L.spawnResFnAdapterPlan(funcType, mappedFn) !== null
    ) {
      return;
    }
    // An 'any'-typed slot is the ISLAND boundary: the host-function
    // trampoline already implements JS call semantics over the completed
    // signature — a missing engine argument arrives as undefined and takes
    // the omittable param's undefined arm (which is what triggers the
    // default), surplus arguments drop. So a function with optional/
    // defaulted params may flow into a package API whenever the completed
    // signature can cross at all (jsvalIn re-checks and speaks otherwise) —
    // commander's `.option(flags, desc, collector, [])` pattern.
    if (mapped?.kind === "jsval" &&
      canMarshalTypedFuncIntoIsland(funcType, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      return;
    }
    L.unsupported(
      "SC1090",
      blame,
      "functions with optional or defaulted parameters as values, except where the " +
        "target type spells the completed signature with required parameters " +
        "(a '(x?: T) => R' function flows into a '(x: T | undefined) => R' slot, " +
        "and a package/'any' slot takes any signature that can cross the island " +
        "boundary; otherwise call the function directly)",
    );
  }

/** The BODY-facing return type of a (possibly async) function: an async
   * body's `return v` fulfills its promise with v, so the body returns the
   * promise's INNER type while call sites keep Promise<T>. The declared
   * type of an async function is always a promise (collectSignature /
   * lowerLambda reject anything else before calling this). */
  export function bodyReturnType(L: Lowerer, isAsync: boolean, declared: IrType): IrType {
    return isAsync && declared.kind === "promise" ? declared.inner : declared;
  }

/** Whether this statement ENDS its function — nothing executes past it.
 *
 * A BLOCK that ends in a terminal statement is terminal too: the block is a
 * sequencing wrapper, not a scope control flow can leave by falling out of.
 * Several lowerings wrap a terminal statement in one — the return-sequence
 * split (`return a, b, v;` becomes `block { a; b; return v; }`,
 * lower-stmts) is the common case — and reading only the wrapper's kind
 * appended a dead SC9002 trap after a return that always runs. */
  function terminates(s: IrStmt | undefined): boolean {
    if (s === undefined) return false;
    if (s.kind === "return" || s.kind === "throw" || s.kind === "rethrow" || s.kind === "runtimeFence") {
      return true;
    }
    return s.kind === "block" && terminates(s.body[s.body.length - 1]);
  }

/** A union-returning body may complete WITHOUT returning — JS yields
   * undefined then (`(): string | undefined => { if (c) return "x"; }`), so
   * an undefined-armed union return gets a trailing `return <undefined
   * arm>` appended unless the body's last statement already returns or
   * throws (deeper always-returning control flow keeps the appended return
   * as dead code — harmless).
   *
   * Every OTHER non-void body gets a trailing UNREACHABLE trap instead:
   * tsc's reachability can prove completions the validator's conservative
   * alwaysReturns cannot (an exhaustive `switch (typeof x)` with a return
   * in every case — signature 16), and those bodies end without a terminal
   * statement of their own. The trap satisfies the must-return rule as the
   * dead code it is; it can only fire if the checker's proof was violated,
   * which would be a lowering bug — hence the please-report wording. */
  export function appendImplicitUndefinedReturn(L: Lowerer, body: IrStmt[],
    bodyReturn: IrType, loc: SrcLoc,): void {
    if (bodyReturn.kind === "void") return;
    if (terminates(body[body.length - 1])) return;
    // A DYN body that can complete without returning (a JS function whose
    // guarded return may not run — mustSucceed's `if (typeof fn ===
    // 'function') return fn.apply(...)`): JS completes with undefined —
    // the undefined dyn value.
    if (bodyReturn.kind === "dyn") {
      body.push({
        kind: "return",
        value: { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc },
        loc,
      });
      return;
    }
    if (bodyReturn.kind === "union") {
      const value = L.wrappedUndefined(bodyReturn, loc);
      if (value) {
        body.push({ kind: "return", value, loc });
        return;
      }
      // no undefined arm: the trap below stands in, exactly like non-unions
    }
    body.push({
      kind: "runtimeFence",
      // CENSUS: BOILERPLATE, not a refusal — one per non-void function whose
      // fall-through the lowering cannot prove dead.  85 of zapo's 110 coded
      // throws are these, so a raw `scr_throw_error_msg_code` count overstates
      // the refusal load by ~4x.  `scripts/tu-census.mjs` reports it apart.
      code: "SC9002",
      message:
        "unreachable: a non-void function completed without returning " +
        "(the checker proved every path returns) — please report this",
      loc,
    });
  }

  /** The declared return of a throw-only JS method, read from its sibling
   * `.d.ts` (the file the package's typings sit beside: `X.js` with `X.d.ts`,
   * the class matched by name, else the first class declaring the method).
   * The declaration file is not a program source for a JS import, so it is
   * parsed on its own with typescript5, the sanctioned syntactic island.
   * `void` answers `"void"`; every other declared type answers `"dyn"` (a
   * throw-only body never returns, so the slot can only promise a dyn value);
   * null when no declaration file names the method. */
  export function throwOnlyDeclaredKind(decl: ts.MethodDeclaration): "void" | "dyn" | null {
    const name = ts.isIdentifier(decl.name) ? decl.name.text : null;
    if (name === null) return null;
    const jsClass = decl.parent;
    const className = (ts.isClassDeclaration(jsClass) || ts.isClassExpression(jsClass)) && jsClass.name !== undefined
      ? jsClass.name.text
      : null;
    return siblingDtsMethodReturnKind(decl.getSourceFile().fileName, className, name);
  }

  /** A JS method whose body only throws: no return statement in its own scope,
   * and the body ends in a `throw`. TypeScript types such a method declaration
   * `void` (it infers `never` only for expressions). */
  export function isThrowOnlyJsMethod(decl: ts.MethodDeclaration): boolean {
    const body = decl.body;
    if (body === undefined || body.statements.length === 0) return false;
    if (!ts.isThrowStatement(body.statements[body.statements.length - 1]!)) return false;
    let returns = false;
    const visit = (n: ts.Node): void => {
      if (returns || ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
      if (ts.isReturnStatement(n)) {
        returns = true;
        return;
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(body, visit);
    return !returns;
  }

  /** The IR return of a throw-only JS METHOD (see declaredReturnType): the
   * declared `void` when its `.d.ts` says so, else dyn (the declared `unknown`,
   * or no declaration file naming the method). */
  function throwOnlyJsMethodReturn(decl: ts.MethodDeclaration): IrType {
    return throwOnlyDeclaredKind(decl) === "void" ? VOID : DYN;
  }

  /** The checker type of a call of a throw-only JS method, or of a `const`
   * bound to one, when the declaration says dyn: `unknown`, the type the
   * declaration states. Null when the node is neither, or the declared return
   * is void (the checker's `void` already agrees). The lowering asks only for
   * nodes the checker already types `void` or `never`. */
  export function throwOnlyValueType(L: Lowerer, node: ts.Node): ts.Type | null {
    if (ts.isIdentifier(node)) {
      const sym = L.checker.getSymbolAtLocation(node);
      const vd = sym === undefined ? undefined : L.checker.valueDeclarationOf(sym);
      if (sym === undefined || vd === undefined || !ts.isVariableDeclaration(vd) || vd.initializer === undefined) return null;
      if (!ts.isCallExpression(vd.initializer) || !bindingNeverReassigned(L, sym, vd)) return null;
      return throwOnlyValueType(L, vd.initializer);
    }
    if (!ts.isCallExpression(node)) return null;
    const sig = L.checker.getResolvedSignature(node);
    const decl = sig === undefined ? undefined : L.checker.signatureDeclaration(sig);
    if (
      decl === undefined || !ts.isMethodDeclaration(decl) || decl.type !== undefined ||
      !isJsSourceFile(decl.getSourceFile()) || !isThrowOnlyJsMethod(decl)
    ) {
      return null;
    }
    return throwOnlyJsMethodReturn(decl) === DYN ? L.checker.getUnknownType() : null;
  }

/** A JS function declaration whose scalar return claim (JSDoc `@return {Number}`) the body contradicts: it ends some path with a bare
   * `return;`, or it passes through the result of another such function (`return parse(v)`). Its result is the scalar OR undefined. */
  // Weakly keyed: a strong module-level map would keep every declaration of every program this process loaded (and the whole syntax
  // tree and checker handles behind each) alive after its load is disposed.
  const widenedMemo = new WeakMap<ts.Node, boolean>();
  export function jsWidenedReturnDecl(L: Lowerer, decl: ts.SignatureDeclaration): boolean {
    if (JSDOC_WIDENED_RETURNS.has(decl)) return true; // the whole-program fixpoint (jsdoc-param-plan.ts) is the rule; the walk below is its fallback
    const known = widenedMemo.get(decl);
    if (known !== undefined) return known;
    widenedMemo.set(decl, false); // a recursive cycle reads false, then settles
    const body = (decl as ts.FunctionLikeDeclaration).body;
    let r = false;
    // Function DECLARATIONS only: a lambda bound to a checker-typed slot keeps its checker return (and a widened value returned through it is refused).
    if (ts.isFunctionDeclaration(decl) && isJsSourceFile(decl.getSourceFile()) && body !== undefined && ts.isBlock(body) && decl.asteriskToken === undefined) {
      const sig = L.checker.getSignatureFromDeclaration(decl);
      const rt = sig ? L.mapTypeOf(L.checker.getReturnTypeOfSignature(sig)) : null;
      if (rt !== null && (rt.kind === "f64" || rt.kind === "string" || rt.kind === "bool")) {
        r = hasBareReturn(body) || bodyReturnsWidenedCall(L, body);
      }
    }
    widenedMemo.set(decl, r);
    return r;
  }

  /** A returned expression whose own checker type admits `undefined` (`process.env.DEBUG` is `string | undefined`) while the function's JSDoc claims a
   * scalar: the claim is documentation in a JS file, the value really may be undefined, so the return widens the way a bare `return;` does. */
  function returnedValueMayBeUndefined(L: Lowerer, e: ts.Expression): boolean {
    const t = L.typeOf(e);
    return t.isUnionType() && ts.constituentTypes(t).some((p) => (p.flags & ts.TypeFlags.Undefined) !== 0);
  }

  function bodyReturnsWidenedCall(L: Lowerer, body: ts.Node): boolean {
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found) return;
      if (ts.isReturnStatement(n)) {
        if (n.expression !== undefined && (isWidenedValueNode(L, n.expression) || returnedValueMayBeUndefined(L, n.expression))) found = true;
        return;
      }
      if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(body, walk);
    return found;
  }

  /** `f(...)` (parens and casts stripped) where `f` names a JS function declaration with a widened return (jsWidenedReturnDecl). */
  export function isWidenedCallNode(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) n = (n as ts.ParenthesizedExpression).expression;
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false;
    const sym = L.resolveValueSymbol(n.expression);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return d !== undefined && ts.isFunctionDeclaration(d) && jsWidenedReturnDecl(L, d);
  }

/** A widened call, or a read of a binding that holds one (jsWidenedCallBinding): the value is the scalar OR undefined. */
  export function isWidenedValueNode(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) n = (n as ts.ParenthesizedExpression).expression;
    if (isWidenedCallNode(L, n)) return true;
    if (!ts.isIdentifier(n)) return false;
    const sym = L.resolveValueSymbol(n);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return d !== undefined && ts.isVariableDeclaration(d) && jsWidenedCallBinding(L, d);
  }

    /** A JS binding (`const r = f()`, `let r = f()`, `var r = f()`) whose initializer is such a call and whose checker type is a scalar: the
   * checker types it by the JSDoc claim, but the value may be undefined, so the slot is checked-dynamic (the widened-let rule). */
  export function jsWidenedCallBinding(L: Lowerer, decl: ts.VariableDeclaration): boolean {
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined || !isJsSourceFile(decl.getSourceFile())) return false;
    const kind = L.mapTypeOf(L.typeOf(decl.name))?.kind;
    if (kind !== "f64" && kind !== "string" && kind !== "bool") return false;
    return isWidenedCallNode(L, decl.initializer);
  }

  /** Whether a function body holds a bare `return;` of its own (nested functions are their own bodies). */
  function hasBareReturn(body: ts.Node): boolean {
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found) return;
      if (ts.isReturnStatement(n)) {
        if (n.expression === undefined) found = true;
        return;
      }
      if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(body, walk);
    return found;
  }

    /** A declaration's checker-derived IR return type. The unmappable-type
   * diagnostic points at `blame` (the name for top-level declarations, the
   * whole node for lambda-likes — preserving each caller's historical loc). */
  export function declaredReturnType(L: Lowerer, decl: ts.SignatureDeclaration, blame: ts.Node): IrType {
    if (L.dynReturnFnNodes.has(decl)) return DYN;
    if (returnsWidenedJsLet(L, decl)) return DYN;
    const sig = L.checker.getSignatureFromDeclaration(decl);
    if (!sig) L.unsupported("SC1090", decl, "this function form");
    const retTsType = L.checker.getReturnTypeOfSignature(sig);
    // A body that always throws infers `never` — as a RETURN type that is
    // void with a stronger guarantee (`() => never` is assignable to
    // `() => void`), and throw-only callbacks are ordinary code
    // (`.action(() => { throw ... })`). `never` VALUES stay unmapped.
    // TypeScript types a throw-only JS method declaration `void` (`never` is
    // the expression rule); the same stub answers its declaration's return.
    if (
      (retTsType.flags & ts.TypeFlags.Void) !== 0 && isJsSourceFile(decl.getSourceFile()) &&
      ts.isMethodDeclaration(decl) && decl.type === undefined && isThrowOnlyJsMethod(decl)
    ) {
      return throwOnlyJsMethodReturn(decl);
    }
    if (retTsType.flags & ts.TypeFlags.Never) {
      // A JS METHOD whose body only throws (a stub a subclass overrides,
      // `send(c) { throw new Error(...) }`) infers `never` from its JS body,
      // but the package's declaration file states what the method returns,
      // and a subclass override returns a value. The slot follows the
      // declaration (`unknown` is dyn); a stub with no declaration to read
      // is dyn too, since no value can be promised for a method that throws.
      if (isJsSourceFile(decl.getSourceFile()) && ts.isMethodDeclaration(decl) && decl.type === undefined) {
        return throwOnlyJsMethodReturn(decl);
      }
      return VOID;
    }
    // `void | undefined` — the inferred return of `x => obj?.voidMethod()`
    // (an optional-chain call of a void method): both arms are the no-value
    // unit and the union has no data representation, yet it IS a void return
    // (the call yields undefined either way). Map it to VOID like `never`, so
    // the signature compiles and the result is discarded — Node's own
    // fire-and-forget behavior. Only the all-void/undefined UNION rides this;
    // a bare `void`/`undefined` keeps its existing path.
    if (
      retTsType.isUnionType() &&
      ts.constituentTypes(retTsType).every((p) => (p.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) !== 0)
    ) {
      return VOID;
    }
    // A JS function whose UNANNOTATED return infers a FUNCTION type
    // (test/common's mustCall — tsc infers `() => any` from the wrapper
    // it returns): the inferred arity is the wrapper's spelling, not a
    // contract — JS callers call the result however they like, and a
    // static func slot would force an arity-narrowing adapter that DROPS
    // arguments. Function-valued results stay checked-dynamic (dyn): the
    // value rides its own box, calls go through the boxed thunk (JS
    // arity), and typed slots re-check with dynCheck as usual.
    if (
      isJsSourceFile(decl.getSourceFile()) &&
      decl.type === undefined &&
      L.mapTypeOf(retTsType)?.kind === "func"
    ) {
      return DYN;
    }
    // The RECORD twin (the tracing suite's traced closures — `function ()
    // { return expectedResult; }` infers `{ foo: string }`): JS object
    // literals are checked-dynamic VALUES, so a record-typed return would
    // copy the dyn value into a struct at the return and copy it back out
    // at any dyn boundary — identity lost twice (found.result !==
    // expectedResult where Node passes the object through). The inferred
    // shape is inference, not a contract: the return stays checked-
    // dynamic, and typed consumers re-check with dynCheck as usual.
    // GATED to the untyped-wrapper shape — every parameter itself
    // checked-dynamic (or none): a lambda with RECORD-typed parameters
    // (a reduce reducer over a typed array) legitimately returns its
    // parameters' records and keeps the static type.
    if (
      isJsSourceFile(decl.getSourceFile()) &&
      decl.type === undefined &&
      L.mapTypeOf(retTsType)?.kind === "record" &&
      decl.parameters.every((p) => {
        const mt = L.mapTypeOf(L.typeOf(p));
        return mt === null || mt.kind === "dyn";
      })
    ) {
      return DYN;
    }
    let returnType = L.mapTypeOf(retTsType);
    // A JS function whose JSDoc claims a scalar return (`@return {Number}`) but whose body ends some paths with a bare `return;`
    // (ms's parse): JS hands the caller undefined there, so the claim is the scalar OR undefined and the representation widens. (In a JS
    // file every return type node is a JSDoc claim, never a TypeScript annotation.)
    if (
      returnType !== null && (returnType.kind === "f64" || returnType.kind === "string" || returnType.kind === "bool") &&
      jsWidenedReturnDecl(L, decl)
    ) {
      returnType = L.withUndefinedArm(returnType);
    }
    if (!returnType) {
      // The instance's own checker view of the return (see instantiatedReturnType):
      // the declared return names a conditional over the class's type parameter.
      const instRet = L.instantiatedReturnType(decl);
      if (instRet !== null) returnType = L.mapTypeOf(instRet);
    }
    if (!returnType) {
      // JS inference residue (an `any` return, an unmappable union): the
      // checked-dynamic fallback, exactly the declaration story in
      // irTypeOf — callers' typed slots re-check with dynCheck.
      const js = dynFallbackType(L, decl, retTsType);
      if (js) return js;
      fenceGenericSignatureResult(L, blame, retTsType);
      L.badType(blame, retTsType);
    }
    // A library-declared array Node may leave undefined keeps the undefined arm through a return.
    if (returnType.kind === "array") return undefSlotWiden(returnType, retTsType, L.typeCtx, L.checker);
    return returnType;
  }

/** A RESULT position whose type is itself a generic signature (`const
   * satisfies = <T>() => <N extends T>(n: N) => n` — the call's result
   * keeps type parameters): the returned value is a fresh generic value
   * per call, the pinned/unpinned rule applies at the result, and nothing
   * here can pin it — the value would also need the producing call's
   * frame, which module-function instances cannot capture. Named fence
   * instead of the generic supported-types recitation; a no-op for every
   * other unmappable type (the caller's badType reports those). */
  function fenceGenericSignatureResult(L: Lowerer, blame: ts.Node, t: ts.Type): void {
    const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
    if (!parts.some((p) => L.checker.getCallSignatures(p).some((s) => (s.typeParameters?.length ?? 0) > 0))) {
      return;
    }
    L.unsupported(
      "SC1090",
      blame,
      `results that are themselves generic functions ('${L.checker.typeToString(t)}' keeps its type parameters — no call-site instantiation pins them, and the returned value would need the producing call's frame; restructure to one generic function taking all arguments)`,
    );
  }

export function collectSignature(L: Lowerer, decl: ts.FunctionDeclaration): void {
    L.collectDeferring(
      () => declSymbolOf(L, decl),
      () => L.collectSignatureInner(decl),
    );
  }

export function collectSignatureInner(L: Lowerer, decl: ts.FunctionDeclaration): void {
    // The one legal nameless declaration form is `export default function
    // () {}` — its symbol is the module's default export (declSymbolOf)
    // and it registers under the synthetic "%default" spelling.
    if (!decl.name && declSymbolOf(L, decl) === undefined) {
      L.unsupported("SC1090", decl, "anonymous function declarations");
    }
    // A body-less declaration is type-world and lowers to NOTHING: an
    // OVERLOAD SIGNATURE when an implementation shares the symbol (the
    // implementation's own collection registers the one real ABI — tsc
    // resolved every call site against the signatures, and the
    // implementation's parameter types are supersets by the
    // overload-compatibility rules, so calls flow through that ABI), or an
    // AMBIENT `declare function` nothing defines (references compile to
    // Node's ReferenceError at the use site — the `declare const` /
    // ambient-namespace undefRead stance, ambientUndefinedFnSymbolOf).
    if (!decl.body) return;
    // A MIXIN function (`function M(Base: T) { return class extends Base
    // {…} }`) has no callable signature of its own — its return type is a
    // per-call class, so calls instantiate per site (lower-mixins.ts) and
    // nothing ever dispatches through an ABI. Recognized here so the
    // declaration neither registers a broken signature nor lowers as a
    // body (run()/discover() skip by the same test). Generic mixins still
    // register their generic signature below: non-mixin-shaped calls
    // degrade to the generic machinery's own per-site fences.
    if (!decl.typeParameters && mixinFnShapeOf(L, decl)) return;
    const isAsync = decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
    const isGenerator = decl.asteriskToken !== undefined;
    // `async function*` at DECLARATION scope lowers (see lower-generators
    // and the runtime scr_agen_* protocol); every other spelling — a class
    // or object-literal method, a function expression, a generic — keeps
    // its SC1071 at its own collection site, including the generic form
    // just below. The boundary is deliberately narrow: it is exactly the
    // shape the queue-free resume protocol can serve, because only the
    // compilers own for-await and Readable.from desugars consume it.
    if (isGenerator && isAsync && decl.typeParameters) {
      L.unsupported("SC1071", decl, "generic async generators (async function*)");
    }
    if (decl.typeParameters) {
      // Generic async composes: each monomorphized instance is an async
      // IrFunction like any other — its own spawn wrapper, its body
      // returning the resolved promise's inner (lowerGenericInstance).
      L.collectGenericSignature(decl);
      return;
    }
    // IMPLICIT-ANY monomorphization (npm-static JS): a function whose
    // signature carries bindable untyped params registers like a generic
    // declaration — no ABI of its own, one instance per call-site type
    // tuple (see the implicit-monomorphization section). Everything that
    // routes generic declarations (direct calls, namespace/CJS member
    // calls, value references) resolves it through genericFnsBySymbol
    // unchanged.
    if (implicitMonoFile(decl.getSourceFile()) && !isAsync && !isGenerator) {
      const implicit = implicitAnyParamSymbolsOf(L, decl);
      if (implicit) {
        const nameText = decl.name?.text ?? "%default";
        const symbol = declSymbolOf(L, decl);
        if (!symbol) L.unsupported("SC1090", decl, "this function form");
        L.genericFnsBySymbol.set(symbol, {
          decl,
          baseName: nameText,
          qualifiedName: L.qualify(decl.getSourceFile(), nsPathPrefix(decl) + nameText),
          typeParams: [],
          instances: new Map(),
          implicitParams: implicit,
        });
        return;
      }
    }

    const params = L.paramShapes(decl.parameters);
    // The VARIADIC `arguments` form on a DECLARED function: same rule as
    // lambdas (lambdaSignature) — the body reads `arguments`, and one
    // synthetic dynRest shape carries the WHOLE argument list (completeArgs
    // packs direct calls; the boxed thunk packs indirect ones; lowerFunction
    // declares the `arguments` local). Declared parameters, if any, give up
    // their ABI slots to it and re-bind off it in the prologue.
    let argumentsBound = false;
    if (
      !params.some((sh) => sh.mode === "dynRest") &&
      isJsSourceFile(decl.getSourceFile()) &&
      bodyReadsArguments(decl)
    ) {
      if (decl.parameters.length > 0) {
        // DECLARED parameters alongside `arguments`: the declared slots leave
        // the ABI entirely and the one dynRest carries the whole argument
        // list, so `arguments.length` is the CALL's arity (argumentsRebindsParams);
        // lowerFunction's prologue re-binds the names off it. Parameter forms
        // the index read cannot reproduce, and sloppy bodies whose writes the
        // copy would not alias, keep the fence.
        if (!argumentsRebindsParams(L, decl)) {
          L.unsupported(
            "SC1090",
            decl,
            "'arguments' in functions with declared parameters (use a rest parameter: (...args))",
          );
        }
        params.length = 0;
        argumentsBound = true;
      }
      params.push({ type: DYN, mode: "dynRest" });
    }
    const nameBlame: ts.Node = decl.name ?? decl;
    const returnType = L.declaredReturnType(decl, nameBlame);
    // An async generator is annotated AsyncGenerator<...>, not Promise<...>:
    // the three shapes are checked against their own declared kind so a
    // mis-annotated declaration is a type refusal, never a silent lowering
    // through the wrong protocol.
    const wantKind = isGenerator ? (isAsync ? "asyncGenerator" : "generator") : isAsync ? "promise" : null;
    if (wantKind !== null && returnType.kind !== wantKind) {
      L.badType(nameBlame, L.typeOf(nameBlame));
    }

    const symbol = declSymbolOf(L, decl);
    if (!symbol) L.unsupported("SC1090", decl, "this function form");
    L.fnSigsBySymbol.set(symbol, {
      // Namespace-nested functions carry the namespace path (nsPathPrefix)
      // so `namespace A { export function f }` and a top-level `f` never
      // collide. The anonymous default export takes the synthetic
      // "%default" spelling ('%' cannot appear in a user identifier).
      name: L.qualify(decl.getSourceFile(), nsPathPrefix(decl) + (decl.name?.text ?? "%default")),
      params,
      returnType,
      isAsync,
      ...(argumentsBound ? { argumentsBound: true as const } : {}),
      ...(isGenerator && (returnType.kind === "generator" || returnType.kind === "asyncGenerator")
        ? {
            generator: {
              yieldT: returnType.yieldT,
              nextT: returnType.nextT,
              // The async spawn wrapper names its settle thunk, which is
              // typed by this record. genResultRecord already succeeded —
              // mapType required it before answering asyncGenerator.
              ...(returnType.kind === "asyncGenerator"
                ? { resultShapeId: genResultRecordOrThrow(L, returnType).shapeId }
                : {}),
            },
          }
        : {}),
    });
  }

/** Registers a top-level generic function. Only the SYNTAX is checked
   * here — parameter/return types mention the type parameters and cannot
   * map yet; the body is lowered per instantiation, on demand (an unused
   * generic function costs nothing, like a C++ template). Called inside
   * collectSignature's poison catch. */
  export function collectGenericSignature(L: Lowerer, decl: ts.FunctionDeclaration): void {
    const typeParams: ts.Symbol[] = [];
    for (const tp of decl.typeParameters!) {
      // Defaults (`<T = number>`) are supported: call sites receive
      // default-substituted types from getResolvedSignature already, and
      // inferTypeParamBindings binds any still-unbound parameter from its
      // mapped defaultType.
      const sym = L.checker.getSymbolAtLocation(tp.name);
      if (!sym) L.unsupported("SC1090", decl, "this function form");
      typeParams.push(sym);
    }
    // Only NAME syntax is checkable here; optional/default/rest shapes are
    // computed per call site from the resolved signature (lowerGenericCall).
    // Binding-PATTERN parameters (`retry<T>(fn, { retries = 3 } = {})`)
    // pass: declareParams desugars patterns per instance exactly as it
    // does for non-generic functions.
    for (const param of decl.parameters) {
      if (!ts.isIdentifier(param.name) && !ts.isObjectBindingPattern(param.name) && !ts.isArrayBindingPattern(param.name)) {
        L.unsupported("SC1031", param);
      }
    }
    const nameText = decl.name?.text ?? "%default"; // nameless = the default export (checked by collectSignatureInner)
    const symbol = declSymbolOf(L, decl);
    if (!symbol) L.unsupported("SC1090", decl, "this function form");
    L.genericFnsBySymbol.set(symbol, {
      decl,
      baseName: nameText,
      qualifiedName: L.qualify(decl.getSourceFile(), nsPathPrefix(decl) + nameText),
      typeParams,
      instances: new Map(),
    });
  }

export function genericFnOf(L: Lowerer, ident: ts.Identifier): GenericFnInfo | null {
    const symbol = L.resolveValueSymbol(ident);
    return symbol ? (L.genericFnsBySymbol.get(symbol) ?? null) : null;
  }

/** Call of a generic top-level function. The checker already inferred (or
   * was told, via explicit type arguments) the concrete signature —
   * getResolvedSignature returns it with type arguments substituted. The
   * mapped param+return IR types form the INSTANTIATION KEY; the first call
   * with a new key queues the body for monomorphic lowering as
   * `<qualifiedName>%<n>`, and every call lowers to a direct `call` of that
   * instance. */
  export function lowerGenericCall(L: Lowerer, expr: ts.CallExpression, info: GenericFnInfo): IrExpr {
    const loc = locOf(expr);
    const instance = info.implicitParams
      ? implicitCallInstance(L, expr, info)
      : genericCallInstance(L, expr, info);
    const args = L.completeArgs(expr.arguments, instance.params, loc, expr);
    // The instance carries the IMPLEMENTATION's return type when the call
    // selected an overload signature; reconcileOverloadReturn bridges it
    // back to what tsc told every downstream site (and is inert otherwise).
    return reconcileOverloadReturn(L, expr, {
      kind: "call", callee: instance.name, args, type: instance.returnType, loc,
    });
  }

/** The instance a CALL of a generic function-like names: resolved
   * signature → mapped param shapes/return → interned instance. Shared by
   * top-level generic calls, class generic-method calls (the caller
   * prepends the receiver), and object-literal generic-method calls. */
  export function genericCallInstance(L: Lowerer, expr: ts.CallExpression, info: GenericFnInfo): GenericInstance {
    const rsig = L.checker.getResolvedSignature(expr);
    // A GENERIC function with overload signatures: tsc resolved the call
    // against a signature that is NOT the implementation's, so the resolved
    // param/return types describe a body nothing ever checked under them
    // (and need not even be arity- or optionality-parallel to it). The
    // instance therefore takes the IMPLEMENTATION's own signature — the one
    // tsc did check — with every type parameter bound to its CONSTRAINT:
    // one instance for the one compiled body, widened only as far as the
    // body already tolerates (it type-checks for EVERY type satisfying the
    // constraint, so the constraint itself is always among them). Arguments
    // coerce into those params here and the RETURN reconciles back to the
    // resolved overload's type at the call site — the same bridge the
    // non-generic overload path rides.
    const rdecl = rsig ? L.checker.signatureDeclaration(rsig) : undefined;
    const viaOverload =
      rdecl !== undefined &&
      (ts.isFunctionDeclaration(rdecl) || ts.isMethodDeclaration(rdecl)) &&
      !rdecl.body;
    let overloadBindings: Map<ts.Symbol, IrType> | null = null;
    let sig = rsig;
    const overloadTsBindings = new Map<ts.Symbol, ts.Type>();
    if (viaOverload) {
      overloadBindings = constraintTypeParamBindings(L, info, overloadTsBindings);
      const implSig = overloadBindings ? L.checker.getSignatureFromDeclaration(info.decl) : undefined;
      // A type parameter with no constraint (or one that does not map) has
      // no widest honest binding to compile the single body under.
      if (!overloadBindings || !implSig) {
        L.unsupported("SC1090", expr, `calls selecting an overload signature of a generic ${ts.isMethodDeclaration(rdecl) ? "method" : "function"} whose type parameters have no mappable constraint`);
      }
      sig = implSig;
    }
    if (!sig || sig.getParameters().length !== info.decl.parameters.length) {
      L.unsupported("SC1090", expr, "this call form");
    }
    // The implementation's parameter types MENTION the type parameters, so
    // the constraint bindings must already be live while they map.
    const savedBindings = L.typeParamBindings;
    const savedTsBindings = L.typeParamTsBindings;
    if (overloadBindings) {
      L.typeParamBindings = overloadBindings;
      L.typeParamTsBindings = overloadTsBindings;
    }
    try {
      return genericCallInstanceWith(L, expr, info, sig, overloadBindings, overloadTsBindings);
    } finally {
      L.typeParamBindings = savedBindings;
      L.typeParamTsBindings = savedTsBindings;
    }
  }

/** Every type parameter bound to its declared CONSTRAINT (its default when
   * it has no constraint), mapped. Null when any parameter has neither, or
   * the type does not map: there is then no single widest instantiation to
   * compile the shared body under, and the caller fences. */
  function constraintTypeParamBindings(L: Lowerer, info: GenericFnInfo,
    tsBindings?: Map<ts.Symbol, ts.Type>,): Map<ts.Symbol, IrType> | null {
    const bindings = new Map<ts.Symbol, IrType>();
    const decls = info.decl.typeParameters;
    if (!decls) return bindings;
    for (const [i, tpDecl] of decls.entries()) {
      const sym = info.typeParams[i];
      const src = tpDecl.constraint ?? tpDecl.defaultType;
      if (!sym || !src) return null;
      const srcT = L.checker.getTypeFromTypeNode(src);
      const mapped = L.mapTypeOf(srcT);
      if (!mapped || mapped.kind === "void") return null;
      bindings.set(sym, mapped);
      // The checker-level twin matters on its own: a mapped type carrying
      // the parameter (`Record<B, V>`) reads the BROAD domain off this to
      // tell a widened instantiation from a literal-keyed one.
      tsBindings?.set(sym, srcT);
    }
    return bindings;
  }

/** The body of genericCallInstance once the ABI signature is settled:
   * `sig` is the resolved signature for an ordinary generic call and the
   * IMPLEMENTATION's for an overload-selected one, and `overloadBindings`
   * is non-null only in the latter case (where it also IS the instance's
   * bindings — nothing is left to infer). */
  function genericCallInstanceWith(L: Lowerer, expr: ts.CallExpression,
    info: GenericFnInfo,
    sig: ts.Signature,
    overloadBindings: Map<ts.Symbol, IrType> | null,
    overloadTsBindings: Map<ts.Symbol, ts.Type>,): GenericInstance {
    const rsig = sig;
    // Per-param shapes from the RESOLVED signature (types substituted) plus
    // the declaration's modes: rest stays the resolved array, a default's
    // ABI union is synthesized over the resolved body type — exactly the
    // paramShape rules, applied to post-substitution types.
    const params: ParamShape[] = [];
    rsig.getParameters().forEach((p, i) => {
      const declParam = info.decl.parameters[i]!;
      const pt = L.checker.getTypeOfSymbol(p);
      // An `any` parameter of a generic instance has no static value type (mapTypeOf answers
      // null); it rides the dynamic tier, as an explicit `any` type argument does.
      const mapped = L.mapTypeOf(pt) ?? ((pt.flags & ts.TypeFlags.Any) !== 0 ? DYN : null);
      if (!mapped || mapped.kind === "void") L.badType(expr.arguments[i] ?? expr, pt);
      if (declParam.dotDotDotToken) {
        if (mapped.kind !== "array" && mapped.kind !== "dyn") L.badType(expr.arguments[i] ?? expr, pt);
        params.push({ type: mapped, mode: "rest" });
      } else if (declParam.initializer) {
        if (mapped.kind === "dyn" || mapped.kind === "jsval") {
          // Dynamic-tier default: the slot holds its tier's undefined
          // directly (paramShape's rule — declareParams tests at runtime).
          params.push({ type: mapped, mode: "omittable", bodyType: mapped });
        } else {
          const bodyType = L.stripUndefinedArm(mapped);
          L.checkDefaultParamBodyType(declParam, bodyType);
          params.push({ type: L.withUndefinedArm(bodyType), mode: "omittable", bodyType });
        }
      } else {
        if (declParam.questionToken && !L.bareUndefinedArmedUnion(mapped)) {
          L.unsupported("SC1090", declParam, `optional parameters of type '${L.fmt(mapped)}'`);
        }
        params.push({ type: mapped, mode: declParam.questionToken ? "omittable" : "required" });
      }
    });
    const retTs = L.checker.getReturnTypeOfSignature(rsig);
    // An `any` return of a generic instance rides the dynamic tier too (see the parameter rule).
    const returnType = L.mapTypeOf(retTs) ?? ((retTs.flags & ts.TypeFlags.Any) !== 0 ? DYN : null);
    if (!returnType) {
      fenceGenericSignatureResult(L, expr, retTs);
      L.badType(expr, retTs);
    }

    // keyof-constrained type parameters (`K extends keyof T`): the bound
    // LITERAL is semantic — the instance body reads the named field — so
    // the bindings compute EAGERLY (the key needs them) and each literal
    // keys its own instance (`pick(o, "a")` and `pick(o, "b")` map to the
    // same IR signature when the fields agree, but their bodies read
    // different fields). Non-literal bindings (a key union, plain string)
    // share one runtime-keyed instance per IR signature, exactly the
    // widened discipline.
    // Overload-selected: the bindings ARE the constraints, already used to
    // map the params above. Nothing to infer, and no literal to key on.
    // The symbolic→resolved pairing, built from the same rsig the params
    // came from. Collected BEFORE interning: its resolutions are part of
    // the instance key (symbolicResolutionKey), so an instance can never be
    // shared across two call sites that resolve a symbolic type differently.
    const symResolved = collectSymbolicResolutions(L, info, rsig);
    const symKey = symbolicResolutionKey(L, symResolved);
    if (overloadBindings) {
      return internGenericInstance(L, expr, info, params, returnType, () => overloadBindings, {
        tsBindings: overloadTsBindings,
        extraKey: symKey,
        symResolved,
      });
    }
    const keyofTps = keyofConstrainedTypeParams(info);
    if (keyofTps.size > 0) {
      const tsBindings = new Map<ts.Symbol, ts.Type>();
      const bindings = L.inferTypeParamBindings(expr, info, rsig, tsBindings);
      const litKey = info.typeParams
        .filter((tp) => keyofTps.has(tp))
        .map((tp) => {
          const bound = tsBindings.get(tp);
          return bound?.isStringLiteralType() ? JSON.stringify(bound.value)
            : bound?.isNumberLiteralType() ? String(bound.value)
            : "*";
        })
        .join(",");
      return internGenericInstance(L, expr, info, params, returnType, () => bindings, {
        extraKey: `@${litKey}${symKey}`,
        tsBindings,
        symResolved,
      });
    }
    return internGenericInstance(L, expr, info, params, returnType, (tsBindings) =>
      L.inferTypeParamBindings(expr, info, rsig, tsBindings),
      { extraKey: symKey, symResolved },
    );
  }

/** How deep the pairing walk descends through members. The zapo shape needs
 * one level (a symbolic member of an object parameter); the budget exists so
 * a deeply generic signature cannot turn instantiation into a graph walk. */
const SYMBOLIC_PAIR_DEPTH = 4;

/** Total member pairs one instantiation's walk may visit. The walk runs at
 * EVERY generic instantiation in the program and each step is a checker
 * round trip, so it gets an absolute budget rather than only a depth bound:
 * a signature whose parameters differ structurally in a large library type
 * would otherwise enumerate that type's whole member graph for nothing.
 * Exhausting the budget stops collection, which leaves today's diagnostic —
 * the same direction every other refusal here takes. */
const SYMBOLIC_PAIR_BUDGET = 256;

/** The symbolic→resolved side table for ONE instantiation.
 *
 * The checker gives us both halves already computed and asks nothing new of
 * it: the DECLARED parameter type comes off the declaration's own type node
 * (still written in the generic's type parameters), the RESOLVED one off
 * `rsig`'s parameter symbol (substituted at this call site). Walking the two
 * in parallel pairs them structurally: by property NAME, by the type
 * ARGUMENTS of a matching alias or reference, and through the single call
 * signature of a function type — the same three moves
 * unifySignatureBindings makes on the binding side.
 *
 *   buildSetMutationFromSchema<S>(input: {
 *     readonly schema: S
 *     readonly indexArgs: IndexArgsForSchema<S>   <-- symbolic; no layout
 *     ...
 *   })
 *
 * At `{ schema: MUTE, indexArgs: { jid } }` the resolved twin of
 * `.indexArgs` is `IndexArgsForSchema<Schema<MuteParts>>`, which has the
 * property `jid`. That pair is the whole content of the table, and the same
 * symbolic ts.Type is what the body's inner call
 * (`buildMutationIndexFromSchema(input.schema, input.indexArgs)`) asks
 * mapType about — measured identical, which is why an identity-keyed map is
 * enough and no instantiation-on-demand is needed (the ts7 facade exposes
 * none).
 *
 * Only pairs whose SYMBOLIC side maps to null are recorded. That is the
 * conservative direction and it is what bounds the blast radius: where the
 * symbolic type already maps, nothing changes; where it does not, the
 * alternative is the SC2001 trap this exists to remove. An empty table means
 * an empty key contribution, so every program that does not hit this shape
 * emits byte-identically.
 *
 * `mapTypeOf` here is a pure query — it returns null rather than
 * diagnosing — and the resolved side it interns is already interned by the
 * enclosing parameter's own shape, so collection mints nothing new. */
  export function collectSymbolicResolutions(
    L: Lowerer,
    info: GenericFnInfo,
    rsig: ts.Signature,
  ): Map<ts.Type, ts.Type> | null {
    const out = new Map<ts.Type, ts.Type>();
    const seen = new Set<ts.Type>();
    let budget = SYMBOLIC_PAIR_BUDGET;
    const pair = (declared: ts.Type, resolved: ts.Type, depth: number): void => {
      // Identical type objects are the common case and the cheapest prune:
      // a parameter the instantiation did not touch (`timestamp: number`)
      // hands back the SAME ts.Type on both sides, so every non-generic
      // parameter costs one reference comparison and stops here.
      if (declared === resolved || depth > SYMBOLIC_PAIR_DEPTH) return;
      if (budget-- <= 0 || seen.has(declared)) return;
      seen.add(declared);
      if (isSymbolicCandidateType(declared, L.checker)) {
        // The symbolic side must be the one with no answer, and the
        // resolved side must have one — anything else is not this problem.
        if (L.mapTypeOf(declared) === null) {
          if (L.mapTypeOf(resolved) !== null) out.set(declared, resolved);
          return;
        }
      }
      // Type-ARGUMENT descent, for the SAME generic alias or the SAME
      // generic target. A symbolic type WRAPPED in something that already
      // has machinery is invisible to the property walk below: the walk
      // reads `Promise<NonPromise<T>>`'s members (then/catch/finally), and
      // none of them is `NonPromise<T>`. So the wrapped shape recorded
      // nothing and the body's `NonPromise<T>` had no resolution to read —
      // the same signature written WITHOUT the wrapper (`NonPromise<T>` as
      // a bare return) recorded fine, which is the whole difference between
      // a sync `withTransaction` and an async one.
      //
      // These are the moves unifySignatureBindings already makes on the
      // binding side, for the same reason: instantiation preserves
      // aliasSymbol/aliasTypeArguments and the reference target, so the two
      // argument lists are parallel by construction. Nothing is guessed —
      // a length mismatch or a differing target falls through.
      const dAlias = declared.getAliasSymbol();
      const dAliasArgs = declared.getAliasTypeArguments();
      const rAliasArgs = resolved.getAliasTypeArguments();
      if (
        dAlias &&
        dAlias === resolved.getAliasSymbol() &&
        dAliasArgs.length > 0 &&
        rAliasArgs.length === dAliasArgs.length
      ) {
        dAliasArgs.forEach((da, i) => {
          const ra = rAliasArgs[i];
          if (ra) pair(da, ra, depth + 1);
        });
        return;
      }
      const dRef = declared as ts.TypeReference;
      const rRef = resolved as ts.TypeReference;
      if (
        declared.flags & ts.TypeFlags.Object &&
        resolved.flags & ts.TypeFlags.Object &&
        (declared as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
        (resolved as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
        dRef.getTarget() === rRef.getTarget()
      ) {
        const dArgs = L.checker.getTypeArguments(dRef);
        const rArgs = L.checker.getTypeArguments(rRef);
        dArgs.forEach((da, i) => {
          const ra = rArgs[i];
          if (ra) pair(da, ra, depth + 1);
        });
        return;
      }
      // CALL-SIGNATURE descent. A callback parameter (`run: () =>
      // NonPromise<T>`) carries the symbolic type in its RETURN, and a
      // function type has no properties for the walk below to follow.
      // Single signature only: overloads have no positional correspondence.
      // This one does NOT return: a callable object also has properties,
      // and the walk below is what already visited them.
      const dCallSigs = L.checker.getCallSignatures(declared);
      const rCallSigs = L.checker.getCallSignatures(resolved);
      if (dCallSigs.length === 1 && rCallSigs.length === 1) {
        const ds = dCallSigs[0]!;
        const rs = rCallSigs[0]!;
        ds.getParameters().forEach((dp, i) => {
          const rp = rs.getParameters()[i];
          if (rp) pair(L.checker.getTypeOfSymbol(dp), L.checker.getTypeOfSymbol(rp), depth + 1);
        });
        pair(
          L.checker.getReturnTypeOfSignature(ds),
          L.checker.getReturnTypeOfSignature(rs),
          depth + 1,
        );
      }
      // Structural descent, by property NAME. A member the resolved side
      // does not carry is skipped rather than guessed at.
      for (const dprop of L.checker.getPropertiesOfType(declared)) {
        const rprop = L.checker.getPropertyOfType(resolved, dprop.name);
        if (!rprop) continue;
        pair(L.checker.getTypeOfSymbol(dprop), L.checker.getTypeOfSymbol(rprop), depth + 1);
      }
    };
    rsig.getParameters().forEach((p, i) => {
      const declParam = info.decl.parameters[i];
      if (!declParam?.type) return;
      pair(L.checker.getTypeFromTypeNode(declParam.type), L.checker.getTypeOfSymbol(p), 0);
    });
    const declRet = info.decl.type;
    if (declRet) {
      pair(L.checker.getTypeFromTypeNode(declRet), L.checker.getReturnTypeOfSignature(rsig), 0);
    }
    if (out.size > 0 && process.env["SCRIPTC_INST_WHY"] !== undefined) {
      for (const [d, r] of out) {
        const ir = L.mapTypeOf(r);
        console.error(
          `[instwhy] ${info.baseName}: ${L.checker.typeToString(d)} -> ` +
            `${L.checker.typeToString(r)} = ${ir ? L.fmt(ir) : "<null>"}`,
        );
      }
    }
    return out.size > 0 ? out : null;
  }

/** The instance-key contribution of a side table: the IR spelling of every
 * resolution, in collection order.
 *
 * This is the half that makes the table safe rather than merely useful. A
 * resolved layout carried to the wrong instantiation is a wrong field read
 * at speed, and the only way one instantiation can answer for another is by
 * sharing its instance — so every resolution the body may consult is folded
 * into the key that decides sharing. Same resolutions ⇒ same key ⇒ one
 * instance (correctly shared: the answers are identical). Any differing
 * resolution ⇒ different key ⇒ separate instances, each with its own table.
 *
 * The parameter typeKeys alone are NOT enough. They discriminate a symbolic
 * type that appears in the signature, but two instantiations can agree on
 * every parameter's IR type and still resolve a symbolic type differently —
 * a mapped type keyed on a literal member widens out of the parameter's
 * layout while still naming different fields. */
  export function symbolicResolutionKey(L: Lowerer, table: Map<ts.Type, ts.Type> | null): string {
    if (table === null || table.size === 0) return "";
    const parts: string[] = [];
    for (const resolved of table.values()) {
      const ir = L.mapTypeOf(resolved);
      parts.push(ir ? typeKey(ir) : "<null>");
    }
    return `#${parts.join("#")}`;
  }

/** The one instance table both instantiation routes share: key identity IS
   * signature identity, so a call (`identity(1)`) and a pinned VALUE
   * (`const f: (x: number) => number = identity`) reuse one compiled
   * instance. `makeBindings` runs only for a NEW key (binding inference
   * costs checker walks). */
  export function internGenericInstance(L: Lowerer, blame: ts.Node,
    info: GenericFnInfo,
    params: ParamShape[],
    returnType: IrType,
    makeBindings: (tsBindings: Map<ts.Symbol, ts.Type>) => Map<ts.Symbol, IrType>,
    opts?: {
      extraKey?: string;
      tsBindings?: Map<ts.Symbol, ts.Type>;
      symResolved?: Map<ts.Type, ts.Type> | null;
    },): GenericInstance {
    // keyof-constrained instantiations append their literal keys
    // (extraKey): the IR signature alone under-discriminates there — two
    // literals can map to one IR signature while their bodies read
    // different fields.
    const key = `${params.map((s) => typeKey(s.type)).join(",")}=>${typeKey(returnType)}${opts?.extraKey ?? ""}`;
    let inst = info.instances.get(key);
    if (!inst) {
      // The DIVERGENCE test. This request's link number in the chain:
      // depth 0 is a call site the program spells, depth n+1 is a request
      // made while the body of an instance at depth n was lowering. Only a
      // cycle that mints a NEW key each time round it can raise this
      // without bound — breadth cannot, however wide.
      const depth = L.genericInstanceDepth + 1;
      if (depth > MAX_GENERIC_INSTANCE_DEPTH) {
        L.unsupported(
          "SC1090",
          blame,
          `unbounded generic instantiation ('${info.baseName}' nested ` +
            `${MAX_GENERIC_INSTANCE_DEPTH} instantiations deep — polymorphic recursion?)`,
        );
      }
      // The RESOURCE backstop, which is a budget and says so.
      if (info.instances.size >= MAX_GENERIC_INSTANCES) {
        L.unsupported(
          "SC1090",
          blame,
          `generic instantiation budget ('${info.baseName}' reached ` +
            `${MAX_GENERIC_INSTANCES} distinct instances — this build cannot ` +
            `monomorphize further)`,
        );
      }
      const tsBindings = opts?.tsBindings ?? new Map<ts.Symbol, ts.Type>();
      const bindings = makeBindings(tsBindings);
      const rendered = info.typeParams
        .map((tp) => {
          // A literal-bound keyof parameter renders its literal — the
          // instance is per-literal, and '<…, string>' would misname it.
          const tsBound = tsBindings.get(tp);
          if (info.keyofTps?.has(tp) && tsBound?.isStringLiteralType()) {
            return JSON.stringify(tsBound.value);
          }
          const bound = bindings.get(tp);
          return bound ? L.fmt(bound) : tp.name;
        })
        .join(", ");
      // Deep polymorphic recursion renders unbounded types — keep messages sane.
      const typeArgsText = `<${rendered.length > 80 ? rendered.slice(0, 77) + "..." : rendered}>`;
      inst = {
        name: `${info.qualifiedName}%${info.instances.size}`,
        ordinal: info.instances.size,
        depth,
        params,
        returnType,
        bindings,
        tsBindings,
        ...(opts?.symResolved ? { symResolved: opts.symResolved } : {}),
        typeArgsText,
      };
      info.instances.set(key, inst);
      L.instantiationQueue.push({ info, inst });
    }
    return inst;
  }

/** The type parameters of `info` declared with a `keyof` CONSTRAINT
   * (`K extends keyof T`) — the parameters whose bound literal is semantic
   * (the body's `o[k]` reads the named field), computed once per info from
   * the declaration's syntax. */
  export function keyofConstrainedTypeParams(info: GenericFnInfo): Set<ts.Symbol> {
    if (info.keyofTps) return info.keyofTps;
    const out = new Set<ts.Symbol>();
    info.decl.typeParameters?.forEach((tpDecl, i) => {
      const sym = info.typeParams[i];
      if (!sym || tpDecl.constraint === undefined) return;
      if (ts.isTypeOperatorNode(tpDecl.constraint) && tpDecl.constraint.operator === ts.SyntaxKind.KeyOfKeyword) {
        out.add(sym);
      }
    });
    info.keyofTps = out;
    return out;
  }

/** Type-parameter symbol → concrete IR type for one instantiation.
   * Explicit type arguments bind directly; the rest come from structurally
   * matching each DECLARED param/return type (which mentions the type
   * parameters) against the checker's INSTANTIATED one — the latter is the
   * former with the substitution applied, so the shapes are parallel by
   * construction. A type parameter left unbound only matters if the body
   * mentions it, where mapType fails and badType names the shape
   * (carrying the instantiation context). */
  export function inferTypeParamBindings(L: Lowerer, expr: ts.CallExpression,
    info: GenericFnInfo,
    rsig: ts.Signature,
    tsBindings?: Map<ts.Symbol, ts.Type>,): Map<ts.Symbol, IrType> {
    const bindings = new Map<ts.Symbol, IrType>();
    expr.typeArguments?.forEach((ta, i) => {
      const tp = info.typeParams[i];
      if (!tp) return;
      const taT = L.checker.getTypeFromTypeNode(ta);
      const mapped = L.mapTypeOf(taT);
      // VOID binds like any other argument. A `T` instantiated at void is
      // the ordinary "task that just does work" shape (`run<void>(async () =>
      // {})`), and everything the body does with T then reads void: the
      // return flows, `Promise<T>` is `Promise<void>`, and a VALUE position
      // meets the same void fence it would with the type spelled out.
      // Skipping it left T unbound instead, which fenced the whole body on a
      // `T` nothing could resolve.
      if (mapped) {
        bindings.set(tp, mapped);
        tsBindings?.set(tp, taT);
      }
      // An explicit `any` type argument has no static value type (mapType answers null for
      // `any`), so it bound nothing and the body's T stayed unmapped. It binds to the
      // checked-dynamic tier: the body's (T | undefined)[] then maps as a dyn-element array.
      else if ((taT.flags & ts.TypeFlags.Any) !== 0) {
        bindings.set(tp, DYN);
        tsBindings?.set(tp, taT);
      }
    });
    unifySignatureBindings(L, info, rsig, bindings, tsBindings);
    bindDefaultTypeParams(L, info.typeParams, info.decl.typeParameters, bindings, tsBindings);
    return bindings;
  }

/** Type parameters still unbound after unification take their declared
   * DEFAULT (`<T = number>`), mapped — the checker already substituted the
   * default into every resolved signature, so this only fills the bindings
   * an instance body's mapType consults. */
  export function bindDefaultTypeParams(L: Lowerer, typeParams: readonly ts.Symbol[],
    typeParamDecls: readonly ts.TypeParameterDeclaration[] | undefined,
    bindings: Map<ts.Symbol, IrType>,
    tsBindings?: Map<ts.Symbol, ts.Type>,): void {
    typeParamDecls?.forEach((tpDecl, i) => {
      const tp = typeParams[i];
      if (!tp || bindings.has(tp) || !tpDecl.defaultType) return;
      const defT = L.checker.getTypeFromTypeNode(tpDecl.defaultType);
      const mapped = L.mapTypeOf(defT);
      if (mapped) {
        bindings.set(tp, mapped);
        tsBindings?.set(tp, defT);
      }
    });
  }

/** The structural half of binding inference: unify the DECLARED signature
   * (whose types mention the type parameters) against a TARGET signature
   * with the substitution applied — a call's resolved signature, or the
   * completed signature a VALUE reference is pinned to (the contextual
   * type's one call signature). Mutates `bindings`; already-bound
   * parameters (explicit type arguments) win. */
  export function unifySignatureBindings(L: Lowerer, info: GenericFnInfo,
    rsig: ts.Signature,
    bindings: Map<ts.Symbol, IrType>,
    tsBindings?: Map<ts.Symbol, ts.Type>,): void {
    const tpSet = new Set(info.typeParams);

    const seen = new Set<ts.Type>(); // recursive declared types must not loop
    // The identity-keyed set cannot catch LAZILY INFINITE anonymous types
    // (`function rec<T>(x: T) { return { deeper: <U>(y: U) => rec<[T, U]>(...) }; }`
    // — every property/signature walk instantiates FRESH type objects, and
    // no Reference target exists to shortcut on), so a depth cap bounds the
    // walk. Stopping only stops INFERENCE: a type parameter left unbound
    // surfaces as an ordinary mapping diagnostic later, never a wrong
    // binding — and every practical signature binds its parameters within
    // a few levels.
    const MAX_UNIFY_DEPTH = 24;
    const unify = (declared: ts.Type, inst: ts.Type, depth = 0): void => {
      if (depth > MAX_UNIFY_DEPTH) return;
      if (declared.flags & ts.TypeFlags.TypeParameter) {
        const sym: ts.Symbol | undefined = declared.getSymbol();
        if (sym && tpSet.has(sym)) {
          // The checker type records even when an explicit type argument
          // already bound the IrType: the raw type is the SAME binding
          // pre-widening, and first-hit-wins keeps the two maps parallel.
          // A generic body FORWARDING its own parameter (`pluck`'s
          // `pick(it, key)` binds pick's K to pluck's K) resolves through
          // the enclosing instantiation's ts bindings first — the literal
          // carries through the chain.
          if (tsBindings && !tsBindings.has(sym)) {
            tsBindings.set(sym, L.typeParamTsResolver(inst) ?? inst);
          }
          if (!bindings.has(sym)) {
            const mapped = L.mapTypeOf(inst);
            if (mapped) bindings.set(sym, mapped);
            // An inferred `any` argument (an untyped JavaScript call site) binds to the dynamic tier,
            // as an explicit `any` type argument does (inferTypeParamBindings).
            else if ((inst.flags & ts.TypeFlags.Any) !== 0) bindings.set(sym, DYN);
          }
        }
        return;
      }
      if (seen.has(declared)) return;
      seen.add(declared);
      // Optional-flavored unions (`x?: T` declares `T | undefined`): strip
      // the unit parts from both sides and unify the lone remaining pair.
      // Multi-part unions have no positional correspondence — skipped (an
      // unbound type parameter surfaces as a mapping diagnostic later).
      if (declared.isUnionType()) {
        const unitFlags = ts.TypeFlags.Undefined | ts.TypeFlags.Null;
        const dParts = ts.constituentTypes(declared).filter((t) => !(t.flags & unitFlags));
        const iParts: readonly ts.Type[] = inst.isUnionType() ? ts.constituentTypes(inst).filter((t) => !(t.flags & unitFlags)) : [inst];
        if (dParts.length === 1 && iParts.length === 1) unify(dParts[0]!, iParts[0]!, depth + 1);
        return;
      }
      // Instantiations of the SAME generic ALIAS (Partial<T> vs
      // Partial<Config>) unify by alias arguments: instantiation preserves
      // aliasSymbol/aliasTypeArguments, and the two argument lists are
      // parallel by construction. Without this, a mapped-type parameter
      // leaves T unbound — the declared `Partial<T>` has no resolvable
      // members for the property walk below (keyof T is unknown).
      const dAlias = declared.getAliasSymbol();
      const dAliasArgs = declared.getAliasTypeArguments();
      const iAliasArgs = inst.getAliasTypeArguments();
      if (
        dAlias &&
        dAlias === inst.getAliasSymbol() &&
        dAliasArgs.length &&
        iAliasArgs.length === dAliasArgs.length
      ) {
        dAliasArgs.forEach((da, i) => {
          const ia = iAliasArgs[i];
          if (ia) unify(da, ia, depth + 1);
        });
        return;
      }
      // References to the SAME generic (Promise<T> vs Promise<string>, or
      // any interface reference) unify by type ARGUMENTS only. Walking
      // members instead diverges: a self-referential member like Promise's
      // `then<U>(...): Promise<U>` instantiates a FRESH type object on
      // every property read, so an identity-keyed visited set never trips.
      const dRef = declared as ts.TypeReference;
      const iRef = inst as ts.TypeReference;
      if (
        declared.flags & ts.TypeFlags.Object &&
        inst.flags & ts.TypeFlags.Object &&
        (declared as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
        (inst as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
        dRef.getTarget() === iRef.getTarget()
      ) {
        const dArgs = L.checker.getTypeArguments(dRef);
        const iArgs = L.checker.getTypeArguments(iRef);
        dArgs.forEach((da, i) => {
          const ia = iArgs[i];
          if (ia) unify(da, ia, depth + 1);
        });
        return;
      }
      if (L.checker.isArrayType(declared) && L.checker.isArrayType(inst)) {
        const dElem = L.checker.getTypeArguments(declared as ts.TypeReference)[0];
        const iElem = L.checker.getTypeArguments(inst as ts.TypeReference)[0];
        if (dElem && iElem) unify(dElem, iElem, depth + 1);
        return;
      }
      const dSigs = L.checker.getCallSignatures(declared);
      const iSigs = L.checker.getCallSignatures(inst);
      if (dSigs.length === 1 && iSigs.length === 1) {
        const ds = dSigs[0]!;
        const is = iSigs[0]!;
        ds.getParameters().forEach((dp, i) => {
          const ip = is.getParameters()[i];
          if (ip) unify(L.checker.getTypeOfSymbol(dp), L.checker.getTypeOfSymbol(ip), depth + 1);
        });
        unify(L.checker.getReturnTypeOfSignature(ds), L.checker.getReturnTypeOfSignature(is), depth + 1);
        return;
      }
      if (declared.flags & ts.TypeFlags.Object) {
        for (const dp of L.checker.getPropertiesOfType(declared)) {
          const ip = L.checker.getPropertyOfType(inst, dp.name);
          if (ip) unify(L.checker.getTypeOfSymbol(dp), L.checker.getTypeOfSymbol(ip), depth + 1);
        }
      }
    };

    const declSig = L.checker.getSignatureFromDeclaration(info.decl);
    if (declSig) {
      declSig.getParameters().forEach((dp, i) => {
        const ip = rsig.getParameters()[i];
        if (ip) unify(L.checker.getTypeOfSymbol(dp), L.checker.getTypeOfSymbol(ip));
      });
      unify(
        L.checker.getReturnTypeOfSignature(declSig),
        L.checker.getReturnTypeOfSignature(rsig),
      );
    }
  }

/** Lowers ONE monomorphic instance of a generic function: the same body
   * AST, re-lowered with the type parameters bound (threaded into every
   * mapType call via typeParamResolver — the checker keeps reporting the
   * unsubstituted `T`s inside the body). Coverage stats count a base
   * function's statements once: only the FIRST instance contributes. */
  export function lowerGenericInstance(L: Lowerer, info: GenericFnInfo, inst: GenericInstance): IrFunction {
    const decl = info.decl;
    const cls = info.member?.cls ?? null;
    const prevBindings = L.typeParamBindings;
    const prevContext = L.instantiationContext;
    const prevSuppress = L.suppressStats;
    const prevClass = L.currentClass;
    const prevImplicit = L.implicitParamTypes;
    // A generic METHOD of a generic-class INSTANTIATION lowers under BOTH
    // binding sets: the receiver instantiation's class type parameters
    // underneath, the method instantiation's own on top (disjoint symbol
    // sets — tsc rejects shadowing a class type parameter in a method).
    const clsBindings = cls?.genericInstance?.bindings;
    L.typeParamBindings = clsBindings
      ? new Map([...clsBindings, ...inst.bindings])
      : inst.bindings;
    // The ts-level bindings ride along: `T[K]` and literal-keyed `o[k]`
    // reads inside the body resolve through the bound CHECKER types
    // (typeParamTsResolver). Generic-class instantiations carry no
    // ts-level bindings (their type arguments widened at the reference),
    // so only the method instantiation's own map installs.
    const prevTsBindings = L.typeParamTsBindings;
    L.typeParamTsBindings = inst.tsBindings ?? null;
    // The symbolic→resolved side table rides the same scope, for the same
    // reason: the SAME symbolic ts.Type resolves differently under each
    // instantiation, so an answer installed past this body's end would be
    // one instantiation answering for another. The instance key already
    // guarantees no two differing resolutions share this frame.
    const prevSymResolved = L.symbolicResolved;
    L.symbolicResolved = inst.symResolved ?? null;
    // The instantiation CHAIN. Every instance this body asks for is one
    // link further out than this one, and that is the number the divergence
    // test bounds. It is scoped exactly like the binding maps above: the
    // body lowers off a worklist, so "the request came from inside an
    // instance body" is only true while this frame is installed.
    const prevInstDepth = L.genericInstanceDepth;
    L.genericInstanceDepth = inst.depth;
    // The rest-tuple rule is scoped to THIS body (see erasedRest).
    const prevRestErasure = L.typeCtx.restTupleFromErasure;
    L.typeCtx.restTupleFromErasure = inst.erasedRest === true ? true : undefined;
    // Implicit-any instances thread their param bindings through typeOf
    // (the checker reports `any` inside the body — there is no T for
    // mapType to substitute); see the implicit-monomorphization section.
    L.implicitParamTypes =
      info.implicitParams !== undefined ? (inst.implicitArgTypes ?? new Map()) : null;
    L.instantiationContext = `instantiating '${info.baseName}' with ${inst.typeArgsText}`;
    // Coverage counts a generic source body once: re-instantiations of the
    // method AND re-instantiations of the declaring generic class re-visit
    // the same source lines.
    L.suppressStats = inst.ordinal > 0 || (cls?.genericInstance?.ordinal ?? 0) > 0;
    // A generic ASYNC instance is an async IrFunction like any other: the
    // body returns the resolved promise's INNER type, calls enter through
    // the instance's own spawn wrapper (the emitter routes by fn.async),
    // and awaits park this instance's fibers.
    const isAsync = decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
    const nameBlame: ts.Node = (ts.isArrowFunction(decl) ? undefined : decl.name) ?? decl;
    if (isAsync && inst.returnType.kind !== "promise") {
      L.badType(nameBlame, L.checker.getTypeAtLocation(nameBlame));
    }
    // A generic GENERATOR instance mirrors async: the body returns the
    // resolved TReturn channel, calls enter through the instance's own
    // gen-spawn wrapper (the emitter routes by fn.generator).
    const isGenerator = decl.asteriskToken !== undefined;
    if (isGenerator && isAsync) {
      L.unsupported("SC1071", decl, "async generators (async function*)");
    }
    if (isGenerator && inst.returnType.kind !== "generator") {
      L.badType(nameBlame, L.checker.getTypeAtLocation(nameBlame));
    }
    let bodyReturn = isGenerator
      ? L.genBodyReturnType(inst.returnType)
      : L.bodyReturnType(isAsync, inst.returnType);
    const fnCtx = newFnCtx(false, null, null, bodyReturn);
    fnCtx.isAsync = isAsync;
    // Implicit-any instances whose declared return did not map lower in
    // return-INFERENCE mode: `return` statements record here bare, and the
    // post-pass (resolveInferredReturn) settles the type and wraps them.
    if (inst.implicitInferReturn) fnCtx.inferReturn = { entries: [] };
    if (cls && info.member!.kind === "method") L.currentClass = cls;
    if (isGenerator && inst.returnType.kind === "generator") {
      fnCtx.generator = { yieldT: inst.returnType.yieldT, nextT: inst.returnType.nextT };
    }
    L.fnStack.push(fnCtx);
    try {
      // STATIC generic methods: `this`/`super` name the RECEIVER class (a
      // dynamic value) — the lowerStaticMethod fence, applied here because
      // generic statics have no non-generic lowering pass. Arrow functions
      // are transparent (they inherit the method's `this`); this-binding
      // function forms are opaque.
      if (info.member?.kind === "static" && decl.body) {
        const checkThis = (n: ts.Node): void => {
          if (
            ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) ||
            ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) ||
            ts.isGetAccessor(n) || ts.isSetAccessor(n) ||
            ts.isClassDeclaration(n) || ts.isClassExpression(n)
          ) {
            return;
          }
          if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) {
            L.unsupported(
              "SC1090",
              n,
              `'${n.kind === ts.SyntaxKind.ThisKeyword ? "this" : "super"}' in static methods (it names the RECEIVER class — a dynamic value; reference the class by name instead)`,
            );
          }
          n.forEachChild(checkThis);
        };
        decl.body.forEachChild(checkThis);
      }
      const params: IrParam[] = [];
      if (cls && info.member!.kind === "method") {
        // Instance methods take `this` as param 0, exactly like plain
        // `%C.method` functions (lowerClassMethodMemberInner).
        // A detached variant takes the RAW receiver (dyn): `this` is resolved per access.
        const thisType: IrType = inst.detachedThis === true ? DYN : { kind: "object", className: cls.def.name };
        const thisLocal = L.declareThis(thisType);
        if (inst.detachedThis === true) detachedThisClasses.set(thisLocal, cls.def.name);
        params.push({ localId: thisLocal.id, name: "this", type: thisType });
      }
      // Default-param initializers lower per instance, with the bindings
      // threaded — a default mentioning T resolves like any body expression.
      const declared = L.declareParams(decl.parameters, inst.params);
      params.push(...declared.params);
      const body = [...declared.prologue];
      const bodyBlock = blockBodyOf(decl);
      if (bodyBlock) {
        body.push(...L.lowerStmts(bodyBlock.statements));
        if (fnCtx.inferReturn) {
          bodyReturn = resolveInferredReturn(L, inst, fnCtx.inferReturn, body, decl);
        }
        appendImplicitUndefinedReturn(L, body, bodyReturn, locOf(decl));
      } else if (ts.isArrowFunction(decl) && decl.body !== undefined && !ts.isBlock(decl.body)) {
        // A concise arrow body: the expression IS the return value —
        // generic properties (`id: <T>(x: T) => x`), and implicit-any
        // local arrows (`(cmd) => [cmd.name()].concat(cmd.aliases())`),
        // whose inferred return is simply the expression's own type.
        if (fnCtx.inferReturn) {
          const value = L.lowerExpr(decl.body);
          if (value.type.kind === "void") {
            body.push({ kind: "exprStmt", expr: value, loc: locOf(decl.body) });
            bodyReturn = resolveInferredReturn(L, inst, fnCtx.inferReturn, body, decl);
            appendImplicitUndefinedReturn(L, body, bodyReturn, locOf(decl));
          } else {
            const stmt: IrStmt = { kind: "return", value, loc: locOf(decl.body) };
            fnCtx.inferReturn.entries.push({ stmt, node: decl.body });
            body.push(stmt);
            bodyReturn = resolveInferredReturn(L, inst, fnCtx.inferReturn, body, decl);
          }
        } else {
          const value = L.lowerExprExpecting(decl.body, bodyReturn);
          if (bodyReturn.kind === "void") {
            body.push({ kind: "exprStmt", expr: value, loc: locOf(decl.body) });
          } else {
            body.push({ kind: "return", value, loc: locOf(decl.body) });
          }
        }
      } else {
        L.unsupported("SC1090", decl, "function declarations whose block body the frontend cannot locate");
      }
      const fn: IrFunction = {
        name: inst.name,
        params,
        returnType: bodyReturn,
        locals: L.ctx.locals,
        body,
        loc: locOf(decl),
      };
      if (isAsync) fn.async = true;
      if (fnCtx.generator) fn.generator = fnCtx.generator;
      return fn;
    } finally {
      L.fnStack.pop();
      L.currentClass = prevClass;
      L.typeParamBindings = prevBindings;
      L.typeParamTsBindings = prevTsBindings;
      L.symbolicResolved = prevSymResolved;
      // Scoped to THIS body: left set, the rest-tuple rule would apply to
      // everything lowered afterwards — which is exactly the over-broad
      // behaviour that changed 30 corpus programs.
      L.typeCtx.restTupleFromErasure = prevRestErasure;
      L.implicitParamTypes = prevImplicit;
      L.genericInstanceDepth = prevInstDepth;
      L.instantiationContext = prevContext;
      L.suppressStats = prevSuppress;
    }
  }

/** The return-inference post-pass of an implicit-any instance: unify the
   * recorded return statements' value types into the instance's settled
   * return type, then wrap each return to it — arm values wrap into the
   * union, dyn-convertible values ride dynFrom, and a value that cannot
   * ride the settled type poisons the instance (a build refusal).
   *
   * The settled type: the one distinct value type when every return
   * agrees; `T | undefined` when a bare `return;` or possible fallthrough
   * adds JS's undefined; DYN when returns disagree (the checked-dynamic
   * result slot — today's shape). Same-key recursion PINNED the fallback
   * type mid-lowering (callers already hold it), so a pinned instance
   * keeps it and the wrap pass coerces every return to the pin. */
  function resolveInferredReturn(L: Lowerer, inst: GenericInstance,
    infer: NonNullable<import("./lowerer.js").FnCtx["inferReturn"]>,
    body: IrStmt[],
    decl: ts.Node,): IrType {
    // The conservative completion test appendImplicitUndefinedReturn uses:
    // a body whose last statement isn't a terminator may complete without
    // returning — JS answers undefined.
    const last = body[body.length - 1];
    const mayFallThrough =
      !last || !(last.kind === "return" || last.kind === "throw" || last.kind === "rethrow" || last.kind === "runtimeFence");
    const valued = infer.entries.filter(
      (e): e is { stmt: IrStmt & { kind: "return"; value: IrExpr }; node: ts.Expression | null } =>
        e.stmt.kind === "return" && e.stmt.value !== null && e.stmt.value !== undefined,
    );
    const sawBare =
      mayFallThrough || infer.entries.some((e) => e.stmt.kind === "return" && (e.stmt.value === null || e.stmt.value === undefined));
    let final: IrType;
    if (inst.returnPinned) {
      final = inst.returnType;
    } else {
      const distinct: IrType[] = [];
      for (const e of valued) {
        if (!distinct.some((t) => typeEquals(t, e.stmt.value.type))) distinct.push(e.stmt.value.type);
      }
      if (distinct.length === 0) {
        final = DYN; // no valued return: JS completes with undefined — the dyn undefined, today's slot
      } else if (distinct.length === 1) {
        const t = distinct[0]!;
        final = !sawBare ? t : t.kind === "dyn" ? DYN : (L.withUndefinedArmOf(t) ?? DYN);
      } else {
        final = DYN; // disagreeing returns: the checked-dynamic join
      }
      inst.returnType = final;
    }
    // Unit kinds live inside unions only (the IR invariant validate checks),
    // so a settled BARE unit is not a type any function can carry. A body
    // gets one when its single valued return is `return null` and every
    // OTHER return fenced to a runtime throw -- which is what a JS source
    // does with a statement it cannot lower, so the fence removed the arm
    // that would have widened the join. The result was an internal error on
    // the whole module (`return type is bare unit type nullT`, then `bare
    // unitLit 'null' outside a unionWrap`) rather than a build or a named
    // refusal.
    //
    // DYN is the answer, not a fallback: the function really does return
    // `null` and its caller reads it through the checked-dynamic slot, which
    // is where an implicit-any JS return lives already. The wrap pass below
    // rides each return through dynFrom, the same wrapper the implicit
    // `return undefined` uses. pg-types' `parseJsonArray` is the shape.
    if (isUnitType(final)) {
      final = DYN;
      if (!inst.returnPinned) inst.returnType = final;
    }
    // The wrap pass: settle every recorded return onto `final`, in place.
    for (const e of infer.entries) {
      if (e.stmt.kind !== "return") continue;
      const st = e.stmt as IrStmt & { kind: "return"; value: IrExpr | null };
      // A value that cannot ride the settled type poisons the function:
      // the diagnostic stays on the build (no per-return runtime fence).
      if (st.value === null || st.value === undefined) {
        if (final.kind === "dyn") st.value = dynUndefinedExpr(st.loc);
        else if (final.kind === "union") {
          const wrapped = L.wrappedUndefined(final, st.loc);
          if (!wrapped) {
            L.unsupported("SC1090", e.node ?? decl, `bare 'return' in a function whose inferred return type is '${L.fmt(final)}'`);
          }
          st.value = wrapped;
        }
        // void final: bare return stands as-is
      } else if (!typeEquals(st.value.type, final)) {
        st.value = L.coerceInto(e.node ?? decl, st.value, final);
      }
    }
    return final;
  }

/** A generic function taken as a VALUE, monomorphized by flow. A function
   * value needs ONE concrete signature; tsc pins one at exactly two
   * reference shapes — an instantiation EXPRESSION (`identity<number>`,
   * whose own checker type is the substituted signature) and a reference
   * whose CONTEXTUAL type completes the signature (`const f: (x: number) =>
   * number = identity`, `take(identity)`). The declared signature unifies
   * against the pinned one to recover the bindings; the instance then
   * registers in the SAME table call sites use (one compiled copy per
   * signature however it is reached), and the value is the instance's
   * zero-capture closure — `f === f` holds within an instantiation, the
   * declared-function identity rule. References with no pinning context
   * (the slot keeps `<T>(x: T) => T`) fence by name. */
  export function lowerGenericFnValue(L: Lowerer, ref: ts.Expression, info: GenericFnInfo): IrExpr {
    const loc = locOf(ref);
    // An IMPLICIT-ANY function taken as a VALUE: indirect calls carry no
    // per-site types to bind, so the value is the all-dyn DEFAULT
    // instance's closure — today's compiled body exactly (one interned
    // closure per function, so `f === f` holds like any declaration).
    if (info.implicitParams) {
      const inst = implicitDefaultInstance(L, ref, info);
      const funcType: IrType = {
        kind: "func",
        params: inst.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
        ret: inst.returnType,
        ...(inst.params.some((p) => p.mode === "dynRest") ? { rest: true as const } : {}),
      };
      L.requireExactArityValue(ref, ref, inst.params, funcType);
      L.noteEdge(inst.name);
      return { kind: "closure", fnName: inst.name, captures: [], type: funcType, loc };
    }
    const fenceUnpinned: () => never = () =>
      L.unsupported(
        "SC1090",
        ref,
        `generic functions as values without a pinned concrete signature (annotate the destination — e.g. 'const f: (x: number) => number = ${info.baseName}' — instantiate explicitly ('${info.baseName}<number>'), or call '${info.baseName}' directly)`,
      );
    // The PINNING type: an instantiation expression's own checker type
    // (explicit type arguments applied), else the reference's contextual
    // type — the slot or argument the value flows into. Namespace/CJS
    // member paths delegate the member NAME here (`lib.tag` hands over
    // `tag`), and the checker hangs the contextual type on the whole
    // property access — hop to it.
    const ctxNode =
      ref.parent !== undefined && ts.isPropertyAccessExpression(ref.parent) && ref.parent.name === ref
        ? ref.parent
        : ref;
    const pinT = ts.isExpressionWithTypeArguments(ref)
      ? L.typeOf(ref)
      : L.checker.getContextualType(ctxNode);
    let target: ts.Signature | null = null;
    if (pinT) {
      const sigs = L.checker.getCallSignatures(pinT);
      if (sigs.length === 1) target = sigs[0]!;
      else if (sigs.length === 0 && pinT.isUnionType()) {
        // A `Fn | undefined`-flavored slot: the value can only inhabit the
        // one callable arm — judge by it (the requireExactArityValue union
        // rule).
        const callable = ts.constituentTypes(pinT).map((t) => L.checker.getCallSignatures(t)).filter((s) => s.length === 1);
        if (callable.length === 1) target = callable[0]![0]!;
      }
    }
    if (!target) fenceUnpinned();
    const bindings = new Map<ts.Symbol, IrType>();
    unifySignatureBindings(L, info, target, bindings);
    bindDefaultTypeParams(L, info.typeParams, info.decl.typeParameters, bindings);
    // A pinning signature that itself keeps type parameters (`let g: <T>(x:
    // T) => T = identity` — storing the generic signature as such) binds
    // nothing: mapType answers null for an unsubstituted parameter.
    // ...unless every one of them has a mappable CONSTRAINT. The value
    // still needs exactly one compiled body, and the call path already
    // settled what that body is: each type parameter bound to its
    // constraint (genericCallInstance's overload rule — the body
    // type-checks for EVERY type satisfying the constraint, so the
    // constraint itself is always among them). This is the pinning half
    // of the constraint-erased VALUE slot a record keeps for a generic
    // member (mapTypeInner's rule): the slot's own type is that same
    // instantiation, so producer and slot agree by construction. An
    // UNCONSTRAINED parameter (`<T>(x: T) => T`) still has no widest
    // honest binding: fence.
    let pinnedByConstraint = false;
    const constraintTs = new Map<ts.Symbol, ts.Type>();
    if (info.typeParams.some((tp) => !bindings.get(tp)) && target.getTypeParameters().length > 0) {
      const byConstraint = constraintTypeParamBindings(L, info, constraintTs);
      if (byConstraint) {
        for (const tp of info.typeParams) {
          const c = bindings.get(tp) ?? byConstraint.get(tp);
          if (c) bindings.set(tp, c);
        }
        pinnedByConstraint = true;
      }
    }
    if (info.typeParams.some((tp) => !bindings.get(tp))) fenceUnpinned();
    // A CONSTRAINT-erased instance maps its declared parameter types with
    // the parameters bound to key unions, so `M[K]` there means the union
    // of the payload types (mapBoundIndexedAccess's indexUnionOk rule) —
    // the same widening the slot's own type already took. A per-call-site
    // instance keeps the strict one-key rule.
    const prevIndexUnion = L.typeCtx.indexUnionOk;
    const prevTsBindings = L.typeParamTsBindings;
    if (pinnedByConstraint) {
      L.typeCtx.indexUnionOk = true;
      L.typeCtx.restTupleFromErasure = true;
      // The ts-level twin is what resolves `M[K]` at all: without it the
      // indexed access has no object/index type to read at all
      // (mapBoundIndexedAccess bails before the union rule).
      L.typeParamTsBindings = constraintTs;
    }
    let inst: GenericInstance;
    try {
      inst = genericValueInstance(L, ref, info, bindings);
      if (pinnedByConstraint) inst.erasedRest = true;
    } finally {
      L.typeCtx.indexUnionOk = prevIndexUnion;
      L.typeCtx.restTupleFromErasure = undefined;
      L.typeParamTsBindings = prevTsBindings;
    }
    // The value's type is the completed ABI signature — exact-arity, the
    // declared-function value rule (dynRest slots stay out of the param
    // list; the rest marker carries the trailing dyn-array ABI).
    const funcType: IrType = {
      kind: "func",
      params: inst.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
      ret: inst.returnType,
      ...(inst.params.some((p) => p.mode === "dynRest") ? { rest: true as const } : {}),
    };
    L.requireExactArityValue(ref, ref, inst.params, funcType);
    L.noteEdge(inst.name);
    return { kind: "closure", fnName: inst.name, captures: [], type: funcType, loc };
  }

/** The instance a pinned VALUE reference names: the declaration's modes
   * over the DECLARED types mapped under the bindings (mapType's resolver
   * substitutes — the instance-body trick), which is the same result the
   * call path computes from the resolved signature, so both routes land on
   * one instance per key. */
  function genericValueInstance(L: Lowerer, ref: ts.Expression,
    info: GenericFnInfo,
    bindings: Map<ts.Symbol, IrType>,): GenericInstance {
    const prevBindings = L.typeParamBindings;
    const prevContext = L.instantiationContext;
    const rendered = info.typeParams
      .map((tp) => {
        const bound = bindings.get(tp);
        return bound ? L.fmt(bound) : tp.name;
      })
      .join(", ");
    L.typeParamBindings = bindings;
    L.instantiationContext = `instantiating '${info.baseName}' with <${rendered.length > 80 ? rendered.slice(0, 77) + "..." : rendered}>`;
    try {
      const declSig = L.checker.getSignatureFromDeclaration(info.decl);
      if (!declSig) L.unsupported("SC1090", ref, "this function form");
      const params: ParamShape[] = [];
      info.decl.parameters.forEach((declParam, i) => {
        const p = declSig.getParameters()[i];
        const pt = p ? L.checker.getTypeOfSymbol(p) : L.typeOf(declParam.name);
        const mapped = L.mapTypeOf(pt);
        if (!mapped || mapped.kind === "void") L.badType(declParam.name, pt);
        if (declParam.dotDotDotToken) {
          if (mapped.kind !== "array" && mapped.kind !== "dyn") L.badType(declParam.name, pt);
          params.push({ type: mapped, mode: "rest" });
        } else if (declParam.initializer) {
          if (mapped.kind === "dyn" || mapped.kind === "jsval") {
            // Dynamic-tier default: the slot holds its tier's undefined
            // directly (paramShape's rule).
            params.push({ type: mapped, mode: "omittable", bodyType: mapped });
          } else {
            const bodyType = L.stripUndefinedArm(mapped);
            L.checkDefaultParamBodyType(declParam, bodyType);
            params.push({ type: L.withUndefinedArm(bodyType), mode: "omittable", bodyType });
          }
        } else {
          if (declParam.questionToken && !L.bareUndefinedArmedUnion(mapped)) {
            L.unsupported("SC1090", declParam, `optional parameters of type '${L.fmt(mapped)}'`);
          }
          params.push({ type: mapped, mode: declParam.questionToken ? "omittable" : "required" });
        }
      });
      const retTs = L.checker.getReturnTypeOfSignature(declSig);
      const returnType = L.mapTypeOf(retTs);
      if (!returnType) {
        fenceGenericSignatureResult(L, ref, retTs);
        L.badType(ref, retTs);
      }
      return internGenericInstance(L, ref, info, params, returnType, () => bindings);
    } finally {
      L.typeParamBindings = prevBindings;
      L.instantiationContext = prevContext;
    }
  }

/* ── implicit-any monomorphization (npm-static JS) ─────────────────────
 *
 * A JS function whose signature carries UNTYPED parameters is, morally, a
 * generic function: the author wrote it for whatever the call sites pass.
 * Inside an opted-in npm-static package the frontend treats each bindable
 * implicit-any parameter as an implicit TYPE parameter and instantiates
 * the body per call site over the WIDENED checker types of the arguments —
 * the generic-binding machinery verbatim, with two twists:
 *
 *   1. The checker reports `any` INSIDE the body (there is no `T` for
 *      mapType to substitute), so the binding threads through the
 *      Lowerer's typeOf instead: an identifier reference to a bound param
 *      whose checker answer is still `any` answers the bound ts.Type, and
 *      every receiver-typed lowering downstream (field targets, method
 *      dispatch, narrowing) sees the concrete type. Where tsc's own
 *      flow analysis DID narrow the `any` (typeof/instanceof guards), a
 *      narrow CONSISTENT with the binding wins (it is the binding, or an
 *      arm of it); a contradicting narrow — the statically-dead branch of
 *      a typeof dispatch this instantiation cannot take — answers the
 *      bound type, so dead branches fence honestly instead of lowering
 *      the live value under a lying type.
 *   2. The instance's RETURN type cannot come from the checker when the
 *      params poisoned it to `any`: instances lower EAGERLY at first
 *      demand (nested body lowering, the lambda discipline) and infer the
 *      return from the lowered return statements; same-key recursion
 *      observes the checker-fallback type ("pinned") and the post-pass
 *      coerces every return to the settled type — per-return fences where
 *      a value cannot ride it. Bounded: MAX_GENERIC_INSTANCES per
 *      function, the polymorphic-recursion cap.
 *
 * Bindings are SOUND by construction: the bound type is the argument's own
 * checker type at the call site (never a guess), a param the body ever
 * WRITES is not bindable (it stays checked-dynamic — `options = options
 * || {}` keeps today's story), and an argument whose type does not map
 * statically binds the checked-dynamic DYN — the all-dyn instance IS
 * today's compiled body, so nothing regresses where nothing binds. */

/** The npm-static gate: implicit-any monomorphization applies to functions
   * DECLARED in an opted-in package's JS files (user JS keeps today's
   * checked-dynamic story until the corpus is re-baselined). */
  export function implicitMonoFile(sf: ts.SourceFile): boolean {
    if (!isJsSourceFile(sf)) return false;
    if (npmStaticPackageOfPath(sf.fileName) !== null) {
      if (process.env["SCRIPTC_MONO_WHY"] !== undefined) {
        process.stderr.write(`MONOWHY path-on ${npmStaticPackageOfPath(sf.fileName)} ${sf.fileName}\n`);
      }
      return true;
    }
    /* THE AUTHORED-JS LANE READ THIS GATE OFF FOR A PACKAGE THAT IS IN THE
     * SET. npmStaticPackageOfPath answers by PATH: the innermost
     * node_modules segment, else a registered workspace realpath
     * (npm-static.ts). --provenance-sources with the authored-JS whitelist
     * maps an opted-in package to its ATTESTED checkout in the
     * content-addressed cache, which has neither -- measured directly:
     * npmStaticPackageOfPath answers "mysql2" for
     *   <app>/node_modules/mysql2/lib/pool_connection.js
     * and null for the byte-identical
     *   <cache>/e224afef.../lib/pool_connection.js
     * so every statement of mysql2@3.24.5 lost implicit-any
     * monomorphization the moment the lane moved the bytes. Measured on
     * the mysql2 subtree of a store-mysql driver: 88 files / 7,729
     * statements / 432 runtime fences before, 88 files / 5,709 / 201
     * after -- the same 88 files, against 70 / 5,498 / 206 on the
     * ordinary --npm-static lane where the gate was never off. The 7,729
     * was not extra coverage; it was the same bodies lowered
     * checked-dynamic, and it carried 231 more deferred throws.
     * The gate asks WHOSE JavaScript this is; the path was a proxy for
     * that, and this lane is the one that breaks the proxy.
     *
     * Scoped to THIS predicate deliberately. npmStaticPackageOfPath also
     * drives the fs shadow, resolve.ts's internal-edge rule and
     * program.ts's checker-error suppression; widening it there would put
     * the declaration-hiding machinery onto the attested tree, which is a
     * different question with a measured-bad answer. */
    const prov = provenancePackageOfFile(sf.fileName);
    const on = prov !== null && isNpmStaticPackage(prov.name);
    if (process.env["SCRIPTC_MONO_WHY"] !== undefined) {
      process.stderr.write(`MONOWHY ${on ? "prov-on" : "off"} ${prov?.name ?? "-"} ${sf.fileName}\n`);
    }
    return on;
  }

/** True when the body (or a nested function capturing it) ever WRITES the
   * parameter symbol — assignment, compound assignment, ++/--, a
   * destructuring-assignment target, or a for-in/of cursor. A written
   * param's binding could lie after the write, so it stays dyn. */
  function paramWrittenInBody(L: Lowerer, body: ts.Node, sym: ts.Symbol, name: string): boolean {
    let written = false;
    const targetsSym = (e: ts.Expression): boolean => {
      let n: ts.Expression = e;
      while (ts.isParenthesizedExpression(n)) n = n.expression;
      if (ts.isIdentifier(n) && n.text === name) {
        return L.checker.getSymbolAtLocation(n) === sym;
      }
      // Destructuring-assignment patterns ([a] = xs, {a} = o): any
      // identifier inside the target literal counts (conservative — a
      // nested `a.b` member write through the pattern is a write THROUGH,
      // not a rebind, but patterns are rare enough to over-approximate).
      if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n)) {
        let hit = false;
        const scan = (m: ts.Node): void => {
          if (hit) return;
          if (ts.isIdentifier(m) && m.text === name && L.checker.getSymbolAtLocation(m) === sym) {
            hit = true;
            return;
          }
          m.forEachChild(scan);
        };
        scan(n);
        return hit;
      }
      return false;
    };
    const walk = (n: ts.Node): void => {
      if (written) return;
      if (ts.isBinaryExpression(n)) {
        const k = n.operatorToken.kind;
        const isAssign = k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
        if (isAssign && targetsSym(n.left)) {
          written = true;
          return;
        }
      }
      if (
        (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) &&
        targetsSym(n.operand)
      ) {
        written = true;
        return;
      }
      if (
        (ts.isForInStatement(n) || ts.isForOfStatement(n)) &&
        !ts.isVariableDeclarationList(n.initializer) &&
        ts.isExpression(n.initializer) &&
        targetsSym(n.initializer)
      ) {
        written = true;
        return;
      }
      n.forEachChild(walk);
    };
    walk(body);
    return written;
  }

/** The implicit-type-parameter slots of a JS function-like: parallel to
   * decl.parameters, the param SYMBOL where the slot is a bindable
   * implicit-any param (identifier-named, no annotation/JSDoc type, not
   * rest/optional/defaulted, never written), null elsewhere. Null overall
   * when nothing qualifies — the declaration keeps today's path. */
  export function implicitAnyParamSymbolsOf(L: Lowerer,
    decl: ts.FunctionDeclaration | ts.MethodDeclaration | ts.FunctionExpression | ts.ArrowFunction,): (ts.Symbol | null)[] | null {
    if (!decl.body) return null;
    if (decl.asteriskToken) return null;
    if (decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
    if (decl.typeParameters !== undefined) return null; // real generics own the machinery
    if (decl.parameters.length === 0) return null;
    // The variadic-`arguments` form keeps its dynRest story whole.
    if (bodyReadsArguments(decl)) return null;
    let any = false;
    const out = decl.parameters.map((param): ts.Symbol | null => {
      if (!ts.isIdentifier(param.name)) return null;
      if (param.dotDotDotToken || param.questionToken || param.initializer) return null;
      if (param.name.text === "this") return null;
      const t = L.typeOf(param.name);
      if ((t.flags & ts.TypeFlags.Any) === 0) return null;
      const sym = L.checker.getSymbolAtLocation(param.name);
      if (!sym) return null;
      if (paramWrittenInBody(L, decl.body!, sym, param.name.text)) return null;
      any = true;
      return sym;
    });
    return any ? out : null;
  }

/** The checker-fallback return type an implicit instance PROMISES before
   * its body lowers: the declared/inferred return when it maps statically
   * (JSDoc @returns, `void`, concrete inference the any-params didn't
   * poison) — used as the expected return, no inference — or null, which
   * selects return INFERENCE with DYN as the recursion pin. */
  function implicitDeclaredReturn(L: Lowerer, info: GenericFnInfo): IrType | null {
    try {
      const declSig = L.checker.getSignatureFromDeclaration(info.decl);
      if (!declSig) return null;
      const retTs = L.checker.getReturnTypeOfSignature(declSig);
      if (retTs.flags & ts.TypeFlags.Any) return null;
      return L.mapTypeOf(retTs);
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      return null;
    }
  }

/** True when an object type has a member (to `depth` levels) whose function
   * type declares a parameter with no annotation in authored JavaScript. */
  function hasUntypedFnMember(L: Lowerer, t: ts.Type, depth: number): boolean {
    if (depth <= 0 || (t.flags & ts.TypeFlags.Object) === 0) return false;
    if (L.checker.getCallSignatures(t).length > 0) return false;
    for (const p of L.checker.getPropertiesOfType(t)) {
      const pt = L.checker.getTypeOfSymbol(p);
      for (const sig of L.checker.getCallSignatures(pt)) {
        for (const prm of sig.getParameters()) {
          const d = L.checker.declarationsOf(prm)[0];
          if (
            d !== undefined && ts.isParameter(d) && d.type === undefined &&
            (L.checker.getTypeOfSymbol(prm).flags & ts.TypeFlags.Any) !== 0 &&
            isJsSourceFile(d.getSourceFile())
          ) {
            return true;
          }
        }
      }
      if (hasUntypedFnMember(L, pt, depth - 1)) return true;
    }
    return false;
  }

/** True when an IR type may BIND an implicit param (a concrete static
   * type — the checked-dynamic kinds keep the dyn slot, units have no
   * standalone representation). */
  function bindableImplicitIr(t: IrType | null): t is IrType {
    return (
      t !== null &&
      t.kind !== "void" && t.kind !== "dyn" && t.kind !== "jsval" &&
      t.kind !== "caught" && t.kind !== "undefinedT" && t.kind !== "nullT"
    );
  }

/** The instance a CALL of an implicit-any function-like names: each
   * bindable implicit param takes the call's WIDENED argument checker type
   * when it maps statically (DYN otherwise — today's slot), typed params
   * keep their declared shapes, and the param-type tuple is the
   * instantiation key. New keys lower EAGERLY (return inference — see the
   * section comment); a same-key re-demand mid-lowering pins the fallback
   * return type. */
  export function implicitCallInstance(L: Lowerer, call: ts.CallExpression, info: GenericFnInfo,
    argNodes: readonly ts.Expression[] = call.arguments): GenericInstance {
    const shapes: ParamShape[] = [];
    const argTypes = new Map<ts.Symbol, ts.Type>();
    info.decl.parameters.forEach((param, i) => {
      const sym = info.implicitParams![i];
      if (!sym) {
        shapes.push(L.paramShape(param));
        return;
      }
      let bound: IrType = DYN;
      const arg = argNodes[i];
      // A require() table binding passed whole travels as its checked-dynamic
      // snapshot (cjsRequireBindingValueOf), so the slot stays DYN.
      const tableArg =
        arg !== undefined &&
        ts.isIdentifier(arg) &&
        L.builtinNamespaceModuleOf(arg) === null &&
        L.cjsLocalModuleBindingOf(arg);
      if (arg && !tableArg && !ts.isSpreadElement(arg)) {
        // The argument's own checker type, literal-widened ('add' binds
        // string) — typeOf consults the ACTIVE instance's bindings, so a
        // bound param forwarded into another implicit call transitively
        // instantiates it (this._initCommandGroup(command)).
        const t = L.checker.getBaseTypeOfLiteralType(L.typeOf(arg));
        // A value whose members are functions with UNTYPED JS parameters (an
        // object-literal method table) keeps the checked-dynamic slot: the
        // table is a dyn object whose methods run with the receiver as
        // `this`, and binding it to the record the function types now map
        // to would copy it on the way (writes through `this` would land on
        // the copy). Calls through a const-bound table never cross a slot.
        const mapped = hasUntypedFnMember(L, t, 2) ? null : L.mapTypeOf(t);
        if (bindableImplicitIr(mapped)) {
          bound = mapped;
          argTypes.set(sym, t);
        }
      }
      shapes.push({ type: bound, mode: "required" });
    });
    return internImplicitInstance(L, call, info, shapes, argTypes);
  }

/** The instance of an implicit-any OVERRIDE that a generic call reaches through its receiver's
   * runtime class (lower-classes' lowerGenericVirtualCall). Each of the override's implicit
   * parameters takes the SAME shape and argument type the instance the call resolved on the
   * declaring class holds at that position; positions past that instance's arity are DYN (the
   * caller passes undefined there, as Node does). Null when the override declares a parameter
   * that is not implicit (a typed or rest parameter): the caller fences by name. */
  export function implicitInstanceLike(L: Lowerer, blame: ts.Node, info: GenericFnInfo,
    likeInfo: GenericFnInfo, like: GenericInstance,): GenericInstance | null {
    if (info.implicitParams === undefined) return null;
    const shapes: ParamShape[] = [];
    const argTypes = new Map<ts.Symbol, ts.Type>();
    for (let i = 0; i < info.decl.parameters.length; i++) {
      const sym = info.implicitParams[i];
      if (!sym) return null;
      const src = i < like.params.length ? like.params[i]!.type : DYN;
      shapes.push({ type: src, mode: "required" });
      const srcSym = likeInfo.implicitParams?.[i];
      const t = srcSym ? like.implicitArgTypes?.get(srcSym) : undefined;
      if (t !== undefined && i < like.params.length) argTypes.set(sym, t);
    }
    return internImplicitInstance(L, blame, info, shapes, argTypes);
  }

/** The all-dyn DEFAULT instance — today's compiled body exactly: what a
   * VALUE reference of an implicit-any function names (indirect calls
   * carry no per-site types to bind). */
  export function implicitDefaultInstance(L: Lowerer, blame: ts.Node, info: GenericFnInfo): GenericInstance {
    const shapes: ParamShape[] = info.decl.parameters.map((param, i) =>
      info.implicitParams![i] ? { type: DYN, mode: "required" as const } : L.paramShape(param),
    );
    return internImplicitInstance(L, blame, info, shapes, new Map());
  }

  /** The DETACHED-receiver variant of an implicit-any method: the function a method value calls
   * when its receiver is not known to be an instance (`const f = o.m; f(...)`, or `this` of a
   * method read as a value and invoked plainly). Node runs the body with `this` undefined, so its
   * side effects before the first `this` access happen and the TypeError comes at that access.
   * The receiver is the raw dyn value; the body's `this` is resolved by lowerExpr's ThisKeyword arm
   * (detachedThisClassOf). Declines a body whose `this` or `super` sits in a nested function: the
   * raw receiver is a parameter of this frame, and a closure would need a capture of it. */
  /** True when a body can be lowered as a detached variant: no `this` or `super` sits in a nested
   * function of it (see implicitDetachedInstance). */
  export function detachedDeclinable(decl: ts.Node): boolean {
    const bodyNode = (decl as { body?: ts.Node }).body;
    if (bodyNode === undefined) return true;
    let ok = true;
    const scan = (n: ts.Node): void => {
      if (!ok) return;
      if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) {
        for (let p = n.parent; p !== undefined && p !== decl; p = p.parent) {
          if (ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) {
            ok = false;
            return;
          }
        }
      }
      n.forEachChild(scan);
    };
    bodyNode.forEachChild(scan);
    return ok;
  }

  export function implicitDetachedInstance(L: Lowerer, blame: ts.Node, info: GenericFnInfo): GenericInstance {
    const decl = info.decl;
    const shapes: ParamShape[] = decl.parameters.map((param, i) =>
      info.implicitParams![i] ? { type: DYN, mode: "required" as const } : L.paramShape(param),
    );
    const bodyNode = decl.body;
    if (bodyNode !== undefined) {
      const nested = (n: ts.Node): boolean => {
        for (let p = n.parent; p !== undefined && p !== decl; p = p.parent) {
          if (ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) return true;
        }
        return false;
      };
      const scan = (n: ts.Node): void => {
        if ((n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) && nested(n)) {
          L.unsupported("SC1090", n, `'${n.getText()}' inside a nested function of a method read as a detached value (the detached call's receiver is a parameter of the method frame)`);
        }
        n.forEachChild(scan);
      };
      bodyNode.forEachChild(scan);
    }
    return internImplicitInstance(L, blame, info, shapes, new Map(), true);
  }

  /** The class of a detached variant's raw receiver local, when `local` is one (see
   * implicitDetachedInstance); undefined for every other `this` local. */
  export function detachedThisClassOf(local: IrLocal): string | undefined {
    return detachedThisClasses.get(local);
  }

  const detachedThisClasses = new WeakMap<IrLocal, string>();



  /** Marks `local` as the raw receiver of a detached variant of class `className` (typed methods:
   * lower-classes' detachedMethodVariant). */
  export function markDetachedThis(local: IrLocal, className: string): void {
    detachedThisClasses.set(local, className);
  }

  function internImplicitInstance(L: Lowerer, blame: ts.Node,
    info: GenericFnInfo,
    shapes: ParamShape[],
    argTypes: Map<ts.Symbol, ts.Type>,
    detached = false,): GenericInstance {
    const key = (detached ? "detached|" : "") + shapes.map((s) => typeKey(s.type)).join(",");
    let inst = info.instances.get(key);
    if (inst) return inst;
    // The same two limits the call-keyed route applies, for the same
    // reasons — and they matter MORE here, because this route lowers its
    // instance eagerly and NESTED, so a diverging chain is a growing
    // JavaScript stack rather than a growing worklist. Breadth on this
    // route is one instance per distinct argument SHAPE of an untyped
    // JavaScript function, which a wide npm package reaches honestly.
    const depth = L.genericInstanceDepth + 1;
    if (depth > MAX_GENERIC_INSTANCE_DEPTH) {
      L.unsupported(
        "SC1090",
        blame,
        `unbounded implicit-any instantiation ('${info.baseName}' nested ` +
          `${MAX_GENERIC_INSTANCE_DEPTH} instantiations deep — polymorphic recursion?)`,
      );
    }
    if (info.instances.size >= MAX_GENERIC_INSTANCES) {
      L.unsupported(
        "SC1090",
        blame,
        `implicit-any instantiation budget ('${info.baseName}' reached ` +
          `${MAX_GENERIC_INSTANCES} distinct instances — this build cannot ` +
          `monomorphize further)`,
      );
    }
    const rendered = shapes.map((s) => L.fmt(s.type)).join(", ");
    const declared = implicitDeclaredReturn(L, info);
    inst = {
      name: `${info.qualifiedName}%${info.instances.size}`,
      ordinal: info.instances.size,
      depth,
      params: shapes,
      // The promise callers rely on before the body settles it: the
      // declared truth when it maps, else DYN (the recursion pin — and
      // exactly today's checked-dynamic result slot).
      returnType: declared ?? DYN,
      bindings: new Map(),
      typeArgsText: `(${rendered.length > 80 ? rendered.slice(0, 77) + "..." : rendered})`,
      implicitArgTypes: argTypes,
      implicitState: "lowering",
      ...(declared === null ? { implicitInferReturn: true as const } : {}),
      ...(detached ? { detachedThis: true as const } : {}),
    };
    info.instances.set(key, inst);
    // EAGER lowering (nested, the lambda discipline): the call site needs
    // the settled return type NOW. A body-level poison (a fenced parameter
    // form) skips the function like lowerFunction's rule — calls then meet
    // the pinned signature over a missing body, which the linker never
    // sees because the poison also fenced the call statement.
    try {
      const fn = L.lowerGenericInstance(info, inst);
      L.implicitFns.push(fn);
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      inst.implicitState = "done";
      throw e;
    }
    inst.implicitState = "done";
    return inst;
  }

/** The implicit-any twin of bindingGenericFnNodeOf, for LOCAL and module
   * bindings alike (`const knownBy = (cmd) => [cmd.name()].concat(...)`
   * inside a method body — commander's _registerCommand shape): the
   * initializer function-like when the WHOLE declaration qualifies for
   * implicit monomorphization, else null — non-qualifying shapes keep
   * today's closure story silently (never a fence: the flag must not make
   * working code worse). Qualification: an npm-static JS file, a const (or
   * never-reassigned, never-redeclared) identifier binding, an
   * arrow/function-expression initializer with bindable implicit-any
   * params, and a body with NO captures — no `this`/`super`, and no
   * reference to a function-scoped declaration outside itself (compiled
   * instances are module functions; module-scope references are fine).
   * Cached per declaration on L.implicitLocalFns. */
  export function implicitLocalFnNodeOf(L: Lowerer, decl: ts.VariableDeclaration): ts.FunctionExpression | ts.ArrowFunction | null {
    const cached = L.implicitLocalFns.get(decl);
    if (cached !== undefined) return cached ? (cached.decl as ts.FunctionExpression | ts.ArrowFunction) : null;
    const probe = (): ts.FunctionExpression | ts.ArrowFunction | null => {
      if (!implicitMonoFile(decl.getSourceFile())) return null;
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
      let init: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) return null;
      if (init.typeParameters !== undefined || init.body === undefined) return null;
      if (!implicitAnyParamSymbolsOf(L, init)) return null;
      const sym = L.checker.getSymbolAtLocation(decl.name);
      if (!sym) return null;
      const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
      const redeclared = L.checker
        .declarationsOf(sym)
        .some((d) => d !== decl && ts.isVariableDeclaration(d) && d.initializer !== undefined);
      if (redeclared) return null;
      if (!isConst && !bindingNeverReassigned(L, sym, decl)) return null;
      // The capture scan: instances are module functions with no frame.
      let captures = false;
      const scan = (n: ts.Node): void => {
        if (captures) return;
        if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) {
          // Arrow bodies see the ENCLOSING this; function expressions
          // rebind their own — but a bare `this` there is untyped JS
          // dynamism either way. Reject both, cheaply and soundly.
          captures = true;
          return;
        }
        if (ts.isIdentifier(n)) {
          const s = L.checker.getSymbolAtLocation(n);
          const d = s ? L.checker.valueDeclarationOf(s) : undefined;
          if (d && d.getSourceFile() === decl.getSourceFile() && !(d.pos >= init.pos && d.end <= init.end)) {
            // Declared outside the initializer, in this file: a capture
            // exactly when some enclosing FUNCTION scope declares it —
            // module-scope declarations are reachable from any module
            // function.
            for (let p: ts.Node | undefined = d.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
              // A block-scoped declaration (a loop body, an `if`) is a local of the module-init frame too:
              // one binding per iteration, with no static storage a module function could name.
              if (ts.isFunctionLike(p) || ts.isBlock(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isForOfStatement(p) || ts.isCatchClause(p) || ts.isCaseBlock(p)) {
                captures = true;
                return;
              }
            }
          }
        }
        n.forEachChild(scan);
      };
      scan(init.body);
      return captures ? null : init;
    };
    const node = probe();
    if (node === null) {
      L.implicitLocalFns.set(decl, null);
      return null;
    }
    return node;
  }

/** Registers (or returns) the GenericFnInfo of a qualifying implicit-any
   * function-value binding — implicitLocalFnNodeOf's companion, the
   * bindingGenericFnInfoOf shape: the info enters genericFnsBySymbol under
   * the binding's symbol (and a named function expression's inner name),
   * so calls and value references resolve through genericFnOf; the
   * declaration statement emits nothing and the binding has no runtime
   * value. The declaration's source position joins the qualified name —
   * two same-named locals in one file stay distinct. */
  export function implicitLocalFnInfoOf(L: Lowerer, decl: ts.VariableDeclaration,
    fnNode: ts.FunctionExpression | ts.ArrowFunction,): GenericFnInfo {
    const existing = L.implicitLocalFns.get(decl);
    if (existing) return existing;
    const name = (decl.name as ts.Identifier).text;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) L.unsupported("SC1090", decl.name, "this binding form");
    const implicit = implicitAnyParamSymbolsOf(L, fnNode);
    if (!implicit) L.unsupported("SC1090", fnNode, "this function form"); // defensive: the probe proved it
    const stmt = decl.parent.parent;
    const info: GenericFnInfo = {
      decl: fnNode,
      baseName: name,
      qualifiedName: L.qualify(decl.getSourceFile(), nsPathPrefix(stmt, decl) + `${name}%l${decl.getStart()}`),
      typeParams: [],
      instances: new Map(),
      implicitParams: implicit,
    };
    L.implicitLocalFns.set(decl, info);
    L.genericFnsBySymbol.set(sym, info);
    if (ts.isFunctionExpression(fnNode) && fnNode.name !== undefined) {
      const inner = L.checker.getSymbolAtLocation(fnNode.name);
      if (inner) L.genericFnsBySymbol.set(inner, info);
    }
    return info;
  }

/** An island call result the .d.ts DECLARES as a primitive exits eagerly
 * to that static type — the member-read rule's call sibling (see the
 * getProp lowering in lower-exprs.ts): primitives copy by value, every
 * static consumer works on the result, and a lying declaration throws the
 * catchable TypeError. Chain-handled forms stay jsval (the optChain's
 * unit path is the engine's undefined). */
export function islandPrimitiveExit(L: Lowerer, call: ts.CallExpression, result: IrExpr): IrExpr {
  if (call.questionDotToken) return result;
  if (ts.isPropertyAccessExpression(call.expression) && call.expression.questionDotToken) return result;
  const declared = L.mapTypeOf(L.typeOf(call));
  if (declared && (declared.kind === "f64" || declared.kind === "bool" || declared.kind === "string")) {
    return { kind: "jsExit", value: result, type: declared, loc: result.loc };
  }
  return result;
}

/** setTimeout invokes its callback with NO arguments, but @types/node's
   * generic signature admits callbacks DECLARED with parameters — the
   * `setTimeout(resolve, ms)` sleep idiom, where Promise<unknown>'s
   * resolve is (value: unknown) => void, i.e. func(dyn)=>void. That one
   * shape adapts through an interned wrapper closure that calls the
   * callback with the dyn undefined — exactly what JS's zero-argument
   * invocation delivers (resolve(undefined) fulfills with undefined).
   * Zero-param callbacks pass through; any other parameterized callback
   * fences (a value for its parameter would have to be invented). */
  function adaptZeroArgTimerCallback(L: Lowerer, cb: IrExpr, node: ts.Node, loc: SrcLoc): IrExpr {
    // A REST-marked callback is not the zero-param ABI even with an empty
    // fixed-param list — `setTimeout(function(){ arguments }, 0)` infers
    // func(...dyn[])=>void (the variadic `arguments` form), and passing it
    // through unadapted hands the libCall a shape it does not accept (the
    // 12-settimeout-arguments ICE). It adapts below like any other
    // parameterized callback: boxed through the checked-dynamic boundary
    // when boxable, the named fence otherwise.
    if (cb.type.kind !== "func" || (cb.type.params.length === 0 && !cb.type.rest && cb.type.ret.kind === "void")) return cb;
    // A zero-param callback whose RETURN isn't void (`setTimeout(push, 1)`
    // where push answers boolean|undefined; async callbacks — func()=>
    // promise): JS ignores a timer callback's return value, so the shape
    // adapts through an interned return-dropping wrapper that calls the
    // callback and discards the result (a returned promise is Node's own
    // fire-and-forget — rejections take the unhandled-rejection path,
    // exactly as if the async callback ran under the timer directly).
    if (cb.type.params.length === 0 && !cb.type.rest) {
      const fromT = cb.type;
      const toT: IrType = { kind: "func", params: [], ret: VOID };
      const key = `timer.dropret:${typeKey(fromT)}`;
      const existing = L.arrHofHelpers.get(key);
      const name = existing ?? `%timer.dropret.${L.arrHofHelpers.size}`;
      if (!existing) {
        L.arrHofHelpers.set(key, name);
        const impl = `${name}.impl`;
        L.liftedFns.push({
          name: impl,
          params: [],
          returnType: VOID,
          captures: [{ localId: "f.0", name: "f", type: fromT }],
          locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "callValue",
                callee: { kind: "varRef", localId: "f.0", type: fromT, loc },
                args: [],
                type: fromT.ret,
                loc,
              },
              loc,
            },
          ],
          loc,
        });
        L.liftedFns.push({
          name,
          params: [{ localId: "f.0", name: "f", type: fromT }],
          returnType: toT,
          locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
          body: [
            { kind: "return", value: { kind: "closure", fnName: impl, captures: ["f.0"], type: toT, loc }, loc },
          ],
          loc,
        });
      }
      return { kind: "call", callee: name, args: [cb], type: toT, loc };
    }
    const fromT = cb.type;
    const toT0: IrType = { kind: "func", params: [], ret: VOID };
    if (fromT.rest || fromT.params.length !== 1 || fromT.params[0]!.kind !== "dyn" || fromT.ret.kind !== "void") {
      // Any other BOXABLE signature rides the checked-dynamic function
      // boundary instead: box the closure (dynFrom), adapt to () => void
      // (dynCheck) — the thunk delivers JS's zero-argument invocation
      // (each param sees undefined; a param type undefined fails checks
      // throws the catchable TypeError, the SEMANTICS.md 117 stance).
      // The JS-inferred mustCall wrapper (func(dyn,dyn)=>dyn) lands here.
      if (canBoxFuncIntoDyn(fromT, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
        const boxed: IrExpr = { kind: "dynFrom", value: cb, type: DYN, loc };
        return { kind: "dynCheck", value: boxed, type: toT0, loc };
      }
      L.noLowering(
        "setTimeout with a callback that takes arguments",
        node,
        "the callback is invoked with no arguments — wrap it: setTimeout(() => cb(...), ms)",
      );
    }
    const toT: IrType = { kind: "func", params: [], ret: VOID };
    const key = `timer.droparg:${typeKey(fromT)}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%timer.droparg.${L.arrHofHelpers.size}`;
    if (!existing) {
      L.arrHofHelpers.set(key, name);
      const impl = `${name}.impl`;
      L.liftedFns.push({
        name: impl,
        params: [],
        returnType: VOID,
        captures: [{ localId: "f.0", name: "f", type: fromT }],
        locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "callValue",
              callee: { kind: "varRef", localId: "f.0", type: fromT, loc },
              args: [{ kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc }],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
      L.liftedFns.push({
        name,
        params: [{ localId: "f.0", name: "f", type: fromT }],
        returnType: toT,
        locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
        body: [
          { kind: "return", value: { kind: "closure", fnName: impl, captures: ["f.0"], type: toT, loc }, loc },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [cb], type: toT, loc };
  }

/** The trailing-argument timer forms — `setTimeout(cb, ms, ...args)`,
   * `setInterval(cb, ms, ...args)`, `setImmediate(cb, ...args)` — invoke
   * the callback WITH those arguments (Node passes them through). The
   * callback and every argument box into dyn and an interned per-arity
   * thunk delivers the dynCall at fire time: JS's exact call semantics
   * (per-argument checks against the callee's declared signature, extras
   * ignored, a non-function callee throwing the catchable TypeError).
   * Non-boxable callbacks fence. */
  export function timerStyleCallback(L: Lowerer, callArgs: readonly ts.Expression[], what: string, loc: SrcLoc): IrExpr {
    // The shared callback adaptation for timer-shaped surfaces whose
    // trailing arguments start right after the callback (setImmediate,
    // process.nextTick): zero-arg callbacks pass through, boxable
    // parameterized ones ride the checked-dynamic boundary, trailing
    // call arguments ride the interned per-arity dyn thunk.
    return callArgs.length > 1
      ? makeTimerArgsThunk(L, callArgs[0]!, callArgs.slice(1), what, loc)
      : adaptZeroArgTimerCallback(L, L.lowerExpr(callArgs[0]!), callArgs[0]!, loc);
  }

  function makeTimerArgsThunk(L: Lowerer, cbNode: ts.Expression, argNodes: readonly ts.Expression[], what: string, loc: SrcLoc): IrExpr {
    const cbLowered = L.lowerExpr(cbNode);
    // THE TYPED THUNK GOES FIRST, AND THE REASON IS A WRONG ANSWER RATHER
    // THAN A PREFERENCE.
    //
    // The dyn thunk BOXES every trailing argument, and boxing a reference
    // COPIES it — dynFrom of an array builds a fresh SCR_DYN_ARR. Node
    // passes the very object:
    //
    //     const shared = [1, 2];
    //     process.nextTick((n: number, xs: number[]) => {
    //       console.log(xs.length, xs === shared);   // Node: 3 true
    //     }, 0, shared);
    //     shared.push(3);                            // AFTER the deferral
    //
    // compiled to the dyn thunk answers `2 false` — the length before the
    // mutation, and a copy. That is a silent wrong answer, and it was
    // reachable at 5b52d202 with no Error and no union anywhere in it; the
    // typed thunk was only ever consulted as the FALLBACK for callbacks the
    // boundary could not express, so the shapes that could box got the
    // copy and the shapes that could not got the correct answer.
    //
    // 2734 pinned the correct answer for `(err: Error | null, xs: number[])`
    // and kept it only because that callback could not box. Admitting an
    // %Error leaf made it boxable and moved it onto the copying path — the
    // fence-to-wrong-answer trade the whole widening exists to avoid — which
    // is how this was found.
    //
    // Where the typed thunk applies it is strictly the more faithful of the
    // two: the arguments were checked into the parameter types HERE, at the
    // deferring call, so there is nothing left for a fire-time dynCall to
    // validate; the callback is called through `callValue` at its real
    // signature; and each argument is retained into the capture box at its
    // own type, so a reference stays the same reference. It declines (and
    // the dyn thunk takes over unchanged) for every shape it cannot carry:
    // a dyn callback, a dyn or unit PARAMETER, a rest signature, fewer
    // arguments than parameters, or an argument that does not land in its
    // parameter exactly.
    //
    // The structural half of that test is asked BEFORE the arguments are
    // lowered, so the speculative lowering only happens where the typed
    // thunk has a real chance — an argument node lowered twice would push a
    // dead lifted function for a lambda.
    const cbT = cbLowered.type;
    // A SPREAD among the trailing arguments (`process.nextTick(cb, ...results[i])`): the arity is a run-time fact, so only the dyn thunk
    // (a dynCall whose spread operands flatten at fire time) can carry it.
    const spreadAt = argNodes.map((a, i) => (ts.isSpreadElement(a) ? i : -1)).filter((i) => i >= 0);
    if (
      spreadAt.length === 0 &&
      cbT.kind === "func" && cbT.rest !== true &&
      cbT.params.length <= argNodes.length &&
      !cbT.params.some((p) => p.kind === "dyn" || isUnitType(p))
    ) {
      const typed = deferredCallThunk(L, cbLowered, argNodes.map((a) => L.lowerExpr(a)), loc);
      if (typed !== null) return typed;
    }
    let boxedCb: IrExpr;
    if (cbLowered.type.kind === "dyn") {
      boxedCb = cbLowered;
    } else if (
      cbLowered.type.kind === "func" &&
      canBoxFuncIntoDyn(cbLowered.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      boxedCb = { kind: "dynFrom", value: cbLowered, type: DYN, loc };
    } else {
      // The dyn thunk cannot express this callback, and the typed one
      // above already declined (its structural precondition is the same
      // one that used to be asked here, and `deferredCallThunk` answers
      // null for everything that precondition lets through and it cannot
      // carry). Nothing is left but the fence.
      L.noLowering(
        `${what} with trailing arguments and a '${L.fmt(cbLowered.type)}' callback`,
        cbNode,
        "the callback must be a boxable function (or wrap it: () => cb(...))",
      );
    }
    const args = argNodes.map((a) => L.lowerExprExpecting(ts.isSpreadElement(a) ? a.expression : a, DYN));
    const n = args.length;
    const toT: IrType = { kind: "func", params: [], ret: VOID };
    const key = `timer.argsthunk:${n}:${spreadAt.join(",")}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%timer.argsthunk.${L.arrHofHelpers.size}`;
    if (!existing) {
      L.arrHofHelpers.set(key, name);
      const impl = `${name}.impl`;
      const capIds = ["f.0", ...args.map((_, i) => `a${i}.0`)];
      const capNames = ["f", ...args.map((_, i) => `a${i}`)];
      L.liftedFns.push({
        name: impl,
        params: [],
        returnType: VOID,
        captures: capIds.map((id, i) => ({ localId: id, name: capNames[i]!, type: DYN })),
        locals: capIds.map((id, i) => ({ id, name: capNames[i]!, type: DYN, mutable: false, boxed: true })),
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "dynCall",
              callee: { kind: "varRef", localId: "f.0", type: DYN, loc },
              calleeName: "callback",
              args: args.map((_, i) => ({ kind: "varRef", localId: `a${i}.0`, type: DYN, loc }) as IrExpr),
              ...(spreadAt.length > 0 ? { spreads: spreadAt.map((i) => ({ arg: i, what: argNodes[i]!.getText() })) } : {}),
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
      L.liftedFns.push({
        name,
        params: capIds.map((id, i) => ({ localId: id, name: capNames[i]!, type: DYN })),
        returnType: toT,
        locals: capIds.map((id, i) => ({ id, name: capNames[i]!, type: DYN, mutable: false, boxed: true })),
        body: [
          { kind: "return", value: { kind: "closure", fnName: impl, captures: capIds, type: toT, loc }, loc },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [boxedCb, ...args], type: toT, loc };
  }

/** THE DEFERRED CALL THAT CARRIES ARGUMENTS — the typed half.
   *
   * Every deferred-call surface in this compiler ends at a runtime queue
   * that holds ONE zero-argument closure (`scr_next_tick`, the immediate
   * list, the timer heap). That is not a limitation on the arguments: a
   * closure is exactly a call with some arguments already supplied, so a
   * deferred call with arguments is a zero-argument closure that CAPTURED
   * them. The dyn thunk above already does this — it just insists on
   * doing it in dyn, and a callback whose parameter type has no dyn
   * representation (`(err: Error | null) => void`, the node-style
   * callback shape: a class instance in a union) can never box.
   *
   * This builds the same thunk with the captures left at their own types.
   * The callback is called through `callValue` at its real signature, so
   * there is nothing to validate at fire time — the arguments were
   * checked into the parameter types HERE, at the deferring call, which
   * is where their expressions were written and where tsc already
   * type-checked them against the callback.
   *
   * ARITY is JS's: arguments past the parameter list still evaluate (a
   * caller's side effects are not the callee's business) and ride along
   * as captures the call drops. FEWER arguments than parameters would
   * have to invent an undefined for the rest and is left to the caller's
   * fence.
   *
   * OWNERSHIP is the capture box's, which is the point of building it
   * this way: each argument is retained into the closure when the
   * deferral is scheduled and released with the closure — once, by
   * `scr_closure_release`, whether the queue ran the entry or the loop's
   * teardown dropped it unrun. No queue entry, no runtime call
   * convention and no teardown path had to learn about the argument.
   *
   * Null when the shape does not fit; the caller decides what to say. */
  export function deferredCallThunk(L: Lowerer, cb: IrExpr, argsIn: readonly IrExpr[], loc: SrcLoc): IrExpr | null {
    const fromT = cb.type;
    if (fromT.kind !== "func" || fromT.rest) return null;
    const params = fromT.params;
    if (params.length > argsIn.length) return null;
    // dyn on either side belongs to the boxed thunk (dyn has no capture
    // box), and a bare unit parameter has no representation to capture.
    if (params.some((p) => p.kind === "dyn" || isUnitType(p))) return null;
    const coerced = argsIn.map((e, i) => (i < params.length ? L.coerceToExpected(e, params[i]!) : e));
    for (let i = 0; i < params.length; i++) if (!typeEquals(coerced[i]!.type, params[i]!)) return null;
    // The arguments past the parameter list still EVALUATE and ride along
    // as captures the call drops — except a bare unit, which has neither a
    // capture box nor anything to evaluate when it is the literal itself.
    // (Node's `(null, buf)` reaching a zero-parameter callback is exactly
    // this case.) A unit-TYPED expression that is not the literal keeps
    // the fence rather than losing its evaluation.
    const args: IrExpr[] = [];
    for (let i = 0; i < coerced.length; i++) {
      const e = coerced[i]!;
      if (i >= params.length && isUnitType(e.type)) {
        if (e.kind === "unitLit") continue;
        return null;
      }
      args.push(e);
    }
    if (args.some((a) => a.type.kind === "dyn" || a.type.kind === "void")) return null;
    if (process.env["SCRIPTC_DEFER_WHY"] !== undefined) {
      console.error(`[deferwhy] typed thunk: cb ${L.fmt(fromT)} args ${args.map((a) => L.fmt(a.type)).join(",")}`);
    }
    const toT: IrType = { kind: "func", params: [], ret: VOID };
    const capTypes: IrType[] = [fromT, ...args.map((a) => a.type)];
    const key = `defer.typedthunk:${capTypes.map(typeKey).join("|")}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%defer.typedthunk.${L.arrHofHelpers.size}`;
    if (!existing) {
      L.arrHofHelpers.set(key, name);
      const impl = `${name}.impl`;
      const capIds = ["f.0", ...args.map((_, i) => `a${i}.0`)];
      const capNames = ["f", ...args.map((_, i) => `a${i}`)];
      const capsOf = () => capIds.map((id, i) => ({ localId: id, name: capNames[i]!, type: capTypes[i]! }));
      const localsOf = (): IrLocal[] =>
        capIds.map((id, i) => ({ id, name: capNames[i]!, type: capTypes[i]!, mutable: false, boxed: true }));
      L.liftedFns.push({
        name: impl,
        params: [],
        returnType: VOID,
        captures: capsOf(),
        locals: localsOf(),
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "callValue",
              callee: { kind: "varRef", localId: "f.0", type: fromT, loc },
              args: params.map((p, i) => ({ kind: "varRef", localId: `a${i}.0`, type: p, loc }) as IrExpr),
              type: fromT.ret,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
      L.liftedFns.push({
        name,
        params: capsOf(),
        returnType: toT,
        locals: localsOf(),
        body: [
          { kind: "return", value: { kind: "closure", fnName: impl, captures: capIds, type: toT, loc }, loc },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [cb, ...args], type: toT, loc };
  }

/** The timer surface's member names — the ambient globals AND the
   * node:timers module's exports (one set: Node's timers module re-exports
   * the globals). */
  export const TIMER_MODULE_MEMBERS: ReadonlySet<string> = new Set([
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate",
  ]);

/** Node tolerates clearTimeout/clearInterval/clearImmediate of anything
   * that is not a live handle — null, undefined, plain objects, or no
   * argument at all are silent no-ops. The SYNTACTICALLY side-effect-free
   * spellings of those (the shapes Node's own tests use) lower to the
   * dropped VOID no-op; an expression that must evaluate keeps the typed
   * path. Null when the argument might be a real handle. */
  function tolerantClearNoop(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr | null {
    const noop: IrExpr = { kind: "libCall", fn: "timers.clearNoop", args: [], type: VOID, loc };
    if (expr.arguments.length === 0) return noop;
    if (expr.arguments.length !== 1) return null;
    let arg = expr.arguments[0]!;
    // `{} as never` / parenthesized spellings: the cast changes no value.
    while (ts.isAsExpression(arg) || ts.isTypeAssertion(arg) || ts.isParenthesizedExpression(arg)) arg = arg.expression;
    if (arg.kind === ts.SyntaxKind.NullKeyword) return noop;
    if (ts.isObjectLiteralExpression(arg) && arg.properties.length === 0) return noop;
    if (ts.isIdentifier(arg)) {
      const t = L.mapTypeOf(L.typeOf(arg));
      if (t && (t.kind === "nullT" || t.kind === "undefinedT")) return noop;
      if (arg.text === "undefined") return noop;
    }
    return null;
  }

/** `clearTimeout(h)` where `h` is `Timeout | undefined` / `Timeout | null`
   * — the shape a `let t: ReturnType<typeof setTimeout> | undefined` gives
   * every cancel-in-a-finally idiom, and the one zapo's companion-host
   * handshake has.
   *
   * Node's clear functions take anything and DO NOTHING when the argument
   * is not a live handle, so the optional handle needs no narrowing to be
   * meaningful: the value either carries the id, and clearing it is the
   * f64 call this already lowers, or it does not, and the call is a no-op.
   * `tolerantClearNoop` above already answers the statically-absent
   * spellings (`clearTimeout(undefined)`, `clearTimeout(null)`) that way;
   * this is the same rule where the arm is only known at run time.
   *
   * The test-and-call goes through an interned one-parameter helper so the
   * argument evaluates exactly once (a call expression is not a statement
   * position where the frontend could spill it to a temp). Null when the
   * handle is not a union of exactly one f64 arm and unit arms — anything
   * else keeps the fence it had. */
  export function optionalTimerHandleClear(L: Lowerer, handle: IrExpr, fn: IrLibFn, loc: SrcLoc): IrExpr | null {
    // A checked-dynamic handle (a slot the checker calls `any`): the same
    // rule at run time -- a number is the id, anything else is not a live
    // handle and clearing it does nothing.
    if (handle.type.kind === "dyn") {
      const dynKey = `clearDyn:${fn}`;
      let dynName = L.arrHofHelpers.get(dynKey);
      if (dynName === undefined) {
        dynName = `%timers.clearDyn.${L.arrHofHelpers.size}`;
        L.arrHofHelpers.set(dynKey, dynName);
        const dv = (): IrExpr => ({ kind: "varRef", localId: "h.0", type: DYN, loc });
        L.liftedFns.push({
          name: dynName,
          params: [{ localId: "h.0", name: "h", type: DYN }],
          returnType: VOID,
          locals: [{ id: "h.0", name: "h", type: DYN, mutable: false }],
          body: [
            {
              kind: "if",
              cond: { kind: "dynTest", test: "number", value: dv(), type: BOOL, loc },
              then: [
                {
                  kind: "exprStmt",
                  expr: { kind: "libCall", fn, args: [{ kind: "dynCheck", value: dv(), type: F64, loc }], type: VOID, loc },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        });
      }
      return { kind: "call", callee: dynName, args: [handle], type: VOID, loc };
    }
    if (handle.type.kind !== "union") return null;
    const t = handle.type;
    const def = L.unions.get(t.unionId);
    if (def === undefined) return null;
    let idTag = -1;
    for (let i = 0; i < def.arms.length; i++) {
      const arm = def.arms[i]!;
      if (arm.kind === "f64") {
        if (idTag !== -1) return null; // two numeric arms: no single handle
        idTag = i;
      } else if (!isUnitType(arm)) {
        return null; // a ref arm is not an absent handle
      }
    }
    if (idTag === -1) return null;
    const key = `clearOpt:${fn}:${t.unionId}`;
    let name = L.arrHofHelpers.get(key);
    if (name === undefined) {
      name = `%timers.clearOpt.${L.arrHofHelpers.size}`;
      L.arrHofHelpers.set(key, name);
      const v = (): IrExpr => ({ kind: "varRef", localId: "h.0", type: t, loc });
      L.liftedFns.push({
        name,
        params: [{ localId: "h.0", name: "h", type: t }],
        returnType: VOID,
        locals: [{ id: "h.0", name: "h", type: t, mutable: false }],
        body: [
          {
            kind: "if",
            cond: { kind: "unionIsTag", unionId: t.unionId, tag: idTag, negated: false, value: v(), type: BOOL, loc },
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn,
                  args: [{ kind: "unionNarrow", unionId: t.unionId, tag: idTag, value: v(), type: F64, loc }],
                  type: VOID,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [handle], type: VOID, loc };
  }

/** One timer call by MEMBER NAME — the shared lowering behind the ambient
   * globals, the node:timers named/destructured imports, and the namespace
   * form (`timers.setTimeout(...)`). Null when the member isn't a lowered
   * timer function (the caller's fence machinery takes over). */
  export function lowerTimersMemberCall(L: Lowerer, expr: ts.CallExpression, member: string, loc: SrcLoc): IrExpr | null {
    // setTimeout: the loop-owned one-shot. The one-argument form defaults
    // the delay to 1ms (Node coerces an absent delay to 1); trailing
    // arguments beyond the delay pass to the callback at fire time via
    // the interned dyn thunk.
    if (member === "setTimeout") {
      if (expr.arguments.length === 0) {
        L.noLowering("setTimeout with 0 arguments", expr, "the supported form is setTimeout(callback, ms?, ...args)");
      }
      const cb = expr.arguments.length > 2
        ? makeTimerArgsThunk(L, expr.arguments[0]!, expr.arguments.slice(2), "setTimeout", loc)
        : adaptZeroArgTimerCallback(L, L.lowerExpr(expr.arguments[0]!), expr.arguments[0]!, loc);
      const ms: IrExpr = expr.arguments.length >= 2
        ? timerDelayArg(L, expr.arguments[1]!, loc)
        : { kind: "numLit", value: 1, type: F64, loc };
      // The use position decides the shape: a Timeout handle (mapped to
      // f64) when the call is USED (assigned, `.unref()`d, cleared) — the
      // clearable-handle timer; plain void in statement position (the
      // historic fire-and-forget setTimeout, no clear surface). Both ride
      // the same heap; only the handle form can be unref'd/cleared.
      const resultT = L.mapTypeOf(L.typeOf(expr));
      if (resultT?.kind === "f64" && !ts.isExpressionStatement(expr.parent)) {
        return { kind: "libCall", fn: "timers.setTimeoutHandle", args: [cb, ms], type: F64, loc };
      }
      return { kind: "libCall", fn: "timers.setTimeout", args: [cb, ms], type: VOID, loc };
    }
    // clearTimeout(handle): shares the interval clear (the handle ids
    // share one space). A `Timeout | null` handle narrows first, like
    // clearInterval.
    if (member === "clearTimeout") {
      const noop = tolerantClearNoop(L, expr, loc);
      if (noop) return noop;
      if (expr.arguments.length !== 1) {
        L.noLowering(`clearTimeout with ${expr.arguments.length} arguments`, expr);
      }
      const handle = L.lowerExpr(expr.arguments[0]!);
      {
        const opt = optionalTimerHandleClear(L, handle, "timers.clearTimeout", loc);
        if (opt !== null) return opt;
      }
      if (handle.type.kind !== "f64") {
        L.noLowering(
          `clearTimeout of '${L.fmt(handle.type)}' handles`,
          expr.arguments[0]!,
          "the handle is the Timeout setTimeout returned (narrow 'Timeout | null' first)",
        );
      }
      return { kind: "libCall", fn: "timers.clearTimeout", args: [handle], type: VOID, loc };
    }
    // setInterval/clearInterval: the repeating pair. The Timeout handle
    // maps to the f64 interval id; a live interval keeps the event loop
    // alive and clearInterval releases it, like Node. The callback adapts
    // exactly like setTimeout's: zero-param passes through, the
    // one-dyn-param sleep idiom drops its argument, any other boxable
    // shape (the JS-inferred mustCall wrapper) rides the checked-dynamic
    // function boundary; trailing arguments beyond the delay pass to the
    // callback each tick via the interned dyn thunk.
    if (member === "setInterval") {
      if (expr.arguments.length === 0) {
        L.noLowering("setInterval with 0 arguments", expr, "the supported form is setInterval(callback, ms?, ...args)");
      }
      const cb = expr.arguments.length > 2
        ? makeTimerArgsThunk(L, expr.arguments[0]!, expr.arguments.slice(2), "setInterval", loc)
        : adaptZeroArgTimerCallback(L, L.lowerExpr(expr.arguments[0]!), expr.arguments[0]!, loc);
      const ms: IrExpr = expr.arguments.length >= 2
        ? timerDelayArg(L, expr.arguments[1]!, loc)
        : { kind: "numLit", value: 1, type: F64, loc };
      return { kind: "libCall", fn: "timers.setInterval", args: [cb, ms], type: F64, loc };
    }
    if (member === "clearInterval") {
      const noop = tolerantClearNoop(L, expr, loc);
      if (noop) return noop;
      if (expr.arguments.length !== 1) {
        L.noLowering(`clearInterval with ${expr.arguments.length} arguments`, expr);
      }
      const handle = L.lowerExpr(expr.arguments[0]!);
      {
        const opt = optionalTimerHandleClear(L, handle, "timers.clearInterval", loc);
        if (opt !== null) return opt;
      }
      if (handle.type.kind !== "f64") {
        L.noLowering(
          `clearInterval of '${L.fmt(handle.type)}' handles`,
          expr.arguments[0]!,
          "the handle is the number setInterval returned (narrow `number | null` first)",
        );
      }
      return { kind: "libCall", fn: "timers.clearInterval", args: [handle], type: VOID, loc };
    }
    // setImmediate/clearImmediate: Node's check-phase pair. The handle is
    // the f64 immediate id (its own space — clearTimeout of an Immediate
    // no-ops, like Node); the callback adapts like setTimeout's.
    if (member === "setImmediate") {
      if (expr.arguments.length === 0) {
        L.noLowering("setImmediate with 0 arguments", expr, "the supported form is setImmediate(callback, ...args)");
      }
      const cb = expr.arguments.length > 1
        ? makeTimerArgsThunk(L, expr.arguments[0]!, expr.arguments.slice(1), "setImmediate", loc)
        : adaptZeroArgTimerCallback(L, L.lowerExpr(expr.arguments[0]!), expr.arguments[0]!, loc);
      return { kind: "libCall", fn: "timers.setImmediate", args: [cb], type: F64, loc };
    }
    if (member === "clearImmediate") {
      const noop = tolerantClearNoop(L, expr, loc);
      if (noop) return noop;
      if (expr.arguments.length !== 1) {
        L.noLowering(`clearImmediate with ${expr.arguments.length} arguments`, expr);
      }
      const handle = L.lowerExpr(expr.arguments[0]!);
      {
        const opt = optionalTimerHandleClear(L, handle, "timers.clearImmediate", loc);
        if (opt !== null) return opt;
      }
      if (handle.type.kind !== "f64") {
        L.noLowering(
          `clearImmediate of '${L.fmt(handle.type)}' handles`,
          expr.arguments[0]!,
          "the handle is the Immediate setImmediate returned (narrow 'Immediate | undefined' first)",
        );
      }
      return { kind: "libCall", fn: "timers.clearImmediate", args: [handle], type: VOID, loc };
    }
    return null;
  }

function ffiTypeForClass(
  cls: IrFfiImport["params"][number] | IrFfiImport["returns"],
): IrType {
  switch (cls) {
    case "bool":
      return BOOL;
    case "string":
      return STRING;
    case "bytes":
      return BYTES_U8;
    case "void":
      return VOID;
    default:
      return F64;
  }
}

/** The declaration half of an outbound FFI binding. Kept independent of
 * call-site argument checks so the whole manifest can be validated even
 * when a configured function is never called. */
function ffiDeclarationDiagnostic(
  L: Lowerer,
  binding: IrFfiImport,
  symbol: ts.Symbol,
  loc: SrcLoc,
): ScrDiagnostic | null {
  const declarations = L.checker.declarationsOf(symbol);
  const functionDecls = declarations.filter(ts.isFunctionDeclaration);
  if (
    functionDecls.length === 0 ||
    declarations.some((decl) => !ts.isFunctionDeclaration(decl)) ||
    functionDecls.some((decl) => decl.body !== undefined)
  ) {
    return ffiBindingDiag(
      binding.name,
      "the configured name does not resolve exclusively to signature-only function declarations",
      loc,
    );
  }
  if (functionDecls.some((decl) => (decl.typeParameters?.length ?? 0) > 0)) {
    return ffiSignatureDiag(
      binding.name,
      "generic ambient declarations cannot describe one fixed C ABI",
      loc,
    );
  }
  const signatures = L.checker.getCallSignatures(L.checker.getTypeOfSymbol(symbol));
  if (signatures.length !== 1) {
    return ffiSignatureDiag(
      binding.name,
      `the ambient binding has ${signatures.length} call signatures; exactly one non-overloaded signature is required`,
      loc,
    );
  }
  const signature = signatures[0]!;
  const params = signature.getParameters();
  if (params.length !== binding.params.length) {
    return ffiSignatureDiag(
      binding.name,
      `the TypeScript declaration has ${params.length} parameter(s), but the manifest declares ${binding.params.length}`,
      loc,
    );
  }
  const expectedParams = binding.params.map(ffiTypeForClass);
  for (let i = 0; i < params.length; i++) {
    const paramType = L.checker.getTypeOfSymbol(params[i]!);
    // `mapType` deliberately gives uninhabited value positions a cheap f64
    // slot because no TypeScript value can ever reach them. An FFI
    // declaration is different: it is a callable external contract, so a
    // `never` slot cannot truthfully describe any native parameter.
    if ((paramType.flags & ts.TypeFlags.Never) !== 0) {
      return ffiSignatureDiag(
        binding.name,
        `parameter ${i + 1} is 'never', an uninhabited TypeScript type that cannot describe a native ABI parameter`,
        loc,
      );
    }
    const mapped = L.mapTypeOf(paramType);
    const expected = expectedParams[i]!;
    if (mapped === null || !typeEquals(mapped, expected)) {
      return ffiSignatureDiag(
        binding.name,
        `parameter ${i + 1} maps to '${mapped === null ? L.checker.typeToString(paramType) : L.fmt(mapped)}', ` +
          `which does not fit manifest class '${binding.params[i]}'`,
        loc,
      );
    }
  }
  const returnType = L.checker.getReturnTypeOfSignature(signature);
  // A native function is allowed to return. Accepting `never` here would
  // let tsc erase all control flow after the call while the linked function
  // continues, making the generated program disagree with TypeScript.
  if ((returnType.flags & ts.TypeFlags.Never) !== 0) {
    return ffiSignatureDiag(
      binding.name,
      "the return type is 'never', but a native ABI return cannot uphold TypeScript's non-returning contract",
      loc,
    );
  }
  const declaredReturn = L.mapTypeOf(returnType);
  const expectedReturn = ffiTypeForClass(binding.returns);
  if (declaredReturn === null || !typeEquals(declaredReturn, expectedReturn)) {
    return ffiSignatureDiag(
      binding.name,
      `the return maps to '${declaredReturn === null ? L.checker.typeToString(returnType) : L.fmt(declaredReturn)}', ` +
        `which does not fit manifest class '${binding.returns}'`,
      loc,
    );
  }
  return null;
}

export interface FfiValidationResult {
  diagnostics: ScrDiagnostic[];
  symbolsByName: ReadonlyMap<string, ReadonlySet<ts.Symbol>>;
}

/** Resolve and validate every configured outbound binding before emit.
 * Candidate declarations are signature-only functions bearing the manifest
 * name anywhere in the program. Multiple scoped declarations are all native
 * bindings under the existing name-based call surface, so every candidate
 * must fit the one manifest ABI. */
export function validateFfiImports(L: Lowerer): FfiValidationResult {
  const diagnostics: ScrDiagnostic[] = [];
  const symbolsByName = new Map<string, ReadonlySet<ts.Symbol>>();
  const configuredNames = new Set(L.ffiImports.map((binding) => binding.name));
  const candidates = new Map<string, Map<ts.Symbol, ts.FunctionDeclaration>>();

  if (configuredNames.size === 0) return { diagnostics, symbolsByName };

  for (const file of L.program.getSourceFiles()) {
    ts.walkPreorder(file, (node) => {
      if (ts.isFunctionDeclaration(node)) {
        if (
          node.body === undefined &&
          node.name !== undefined &&
          configuredNames.has(node.name.text)
        ) {
          const symbol = L.checker.getSymbolAtLocation(node.name);
          if (symbol !== undefined) {
            let bySymbol = candidates.get(node.name.text);
            if (bySymbol === undefined) {
              bySymbol = new Map();
              candidates.set(node.name.text, bySymbol);
            }
            if (!bySymbol.has(symbol)) bySymbol.set(symbol, node);
          }
        }
        return "skip";
      }
      if (ts.isFunctionLike(node)) return "skip";
    });
  }

  for (const binding of L.ffiImports) {
    const bySymbol = candidates.get(binding.name);
    if (bySymbol === undefined || bySymbol.size === 0) {
      diagnostics.push(
        ffiBindingDiag(
          binding.name,
          "the program has no signature-only function declaration with this name",
          { file: L.entry.fileName, start: 0, end: 0 },
        ),
      );
      continue;
    }
    const validSymbols = new Set<ts.Symbol>();
    let valid = true;
    for (const [symbol, declaration] of bySymbol) {
      const diagnostic = ffiDeclarationDiagnostic(
        L,
        binding,
        symbol,
        locOf(declaration),
      );
      if (diagnostic === null) {
        validSymbols.add(symbol);
      } else {
        diagnostics.push(diagnostic);
        valid = false;
      }
    }
    if (valid) symbolsByName.set(binding.name, validSymbols);
  }

  return { diagnostics, symbolsByName };
}

/** A manifest-bound call of a signature-only ambient declaration. This
 * recognition deliberately runs before ambientUndefVarRootOf: without the
 * manifest the exact same source keeps Node's ReferenceError semantics;
 * with it, only the resolved declaration binding (never a shadowing
 * function with a body) becomes a direct native call. */
export function lowerFfiCall(L: Lowerer, expr: ts.CallExpression): IrExpr | null {
    if (!ts.isIdentifier(expr.expression)) return null;
    const binding = L.ffiImportsByName.get(expr.expression.text);
    if (binding === undefined) return null;
    const loc = locOf(expr);
    const bindingError = (detail: string): never => {
      L.pushDiag(ffiBindingDiag(binding.name, detail, loc));
      throw new PoisonError();
    };
    const signatureError = (detail: string): never => {
      L.pushDiag(ffiSignatureDiag(binding.name, detail, loc));
      throw new PoisonError();
    };
    const symbol =
      L.resolveValueSymbol(expr.expression) ??
      bindingError("the call has no resolved TypeScript symbol");
    if (L.ffiBindingSymbols !== null) {
      const validSymbols = L.ffiBindingSymbols.get(binding.name);
      // No entry means the program-level pass already diagnosed this
      // binding. Poison the statement without duplicating that diagnostic.
      if (validSymbols === undefined) throw new PoisonError();
      if (!validSymbols.has(symbol)) {
        // TypeScript resolved this call to a distinct local declaration.
        // The manifest owns only the exact validated ambient binding; a
        // same-named function with a body remains ordinary scriptc code.
        return null;
      }
    } else {
      const diagnostic = ffiDeclarationDiagnostic(L, binding, symbol, loc);
      if (diagnostic !== null) {
        L.pushDiag(diagnostic);
        throw new PoisonError();
      }
    }
    if (expr.questionDotToken !== undefined || expr.typeArguments !== undefined) {
      signatureError("native bindings support direct, non-generic calls only");
    }
    if (expr.arguments.some(ts.isSpreadElement)) {
      signatureError("spread arguments do not have a fixed native ABI");
    }
    if (expr.arguments.length !== binding.params.length) {
      signatureError(
        `this call passes ${expr.arguments.length} argument(s), but the native ABI requires exactly ${binding.params.length}`,
      );
    }
    const expectedParams = binding.params.map(ffiTypeForClass);
    const expectedReturn = ffiTypeForClass(binding.returns);
    const args = expr.arguments.map((arg, i) =>
      L.lowerExprExpecting(arg, expectedParams[i]!)
    );
    return {
      kind: "ffiCall",
      import: binding.name,
      args,
      type: expectedReturn,
      loc,
    };
  }

/** The arguments of a call on a dyn receiver. A function literal argument is
 * called by the run time, so its own parameters are checked-dynamic even when
 * annotated: `(h: boolean) => ...` receives Node's undefined as-is (the same
 * binding a close listener gets from dynParamsOf). */
function lowerDynCallArgs(L: Lowerer, args: ts.NodeArray<ts.Expression>): IrExpr[] {
  return args.map((a) => {
    const undo = L.dynParamsOf(a, true);
    try {
      return L.lowerExprExpecting(a, DYN);
    } finally {
      for (const u of undo) {
        L.chainNarrowedType.delete(u);
        if (ts.isParameter(u)) L.paramIrOverrides.delete(u);
      }
    }
  });
}

/** TypeScript's CommonJS emit calls an imported member through a comma
 * indirection, `(0, mod_1.fn)(args)` (the `this`-free call). When the left
 * operand has no effect (a literal or `void <literal>`), that callee is the
 * member access on the right, and the call is the plain `mod.fn(args)`. The
 * right operand is returned, or null for every other callee. */
export function commaIndirectMemberCallee(callee: ts.Expression): ts.PropertyAccessExpression | null {
  let e: ts.Expression = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.CommaToken) return null;
  let left: ts.Expression = e.left;
  while (ts.isParenthesizedExpression(left)) left = left.expression;
  if (ts.isVoidExpression(left)) left = left.expression;
  const pure = ts.isNumericLiteral(left) || ts.isStringLiteral(left) ||
    left.kind === ts.SyntaxKind.NullKeyword || left.kind === ts.SyntaxKind.TrueKeyword ||
    left.kind === ts.SyntaxKind.FalseKeyword;
  if (!pure) return null;
  let right: ts.Expression = e.right;
  while (ts.isParenthesizedExpression(right)) right = right.expression;
  if (!ts.isPropertyAccessExpression(right) || right.questionDotToken !== undefined) return null;
  return right;
}

/** A `.bind` result stored in a LOCAL (`const endCB = function (err) {...}.bind(this)`) whose
 * local reaches checked-dynamic code: an argument of a call through an any receiver
 * (`connection._realEnd(endCB)`), an argument of a call whose callee is any, or the right side of
 * an assignment into an any slot. TypeScript types such a local with the bind's partially applied
 * signature (strictBindCallApply), not `any`, so the declaration rule of the bind block never sees
 * the escape; the static bound closure then answers [[Construct]] with its captured receiver, which
 * Node does not. The walk is iterative and stays inside the declaring function, where every read of
 * the local lives (closures included). */
function bindLocalEscapesToDyn(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(decl.name)) return false;
  const sym = L.resolveValueSymbol(decl.name);
  if (sym === null) return false;
  // The local is coerced from the runtime box at its declaration, and a runtime box carries no
  // type key, so only a function type with an adapter accepts it (canAdaptDynFuncTo). A
  // promise-returning target has none: its declaration would throw at start-up (row 18309).
  const staticTy = L.mapTypeOf(L.typeOf(decl.name));
  if (staticTy === null || !canAdaptDynFuncTo(staticTy, (id) => L.shapes.get(id), (id) => L.unions.get(id))) return false;
  let scope: ts.Node = decl;
  while (!ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  const isDyn = (t: ts.Type): boolean => (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  const stack: ts.Node[] = [scope];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (ts.isIdentifier(n) && n !== decl.name && L.resolveValueSymbol(n) === sym) {
      const p = n.parent;
      if (ts.isCallExpression(p) && p.arguments.includes(n)) {
        const callee = p.expression;
        if ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
            isDyn(L.typeOf(callee.expression))) return true;
        if (ts.isIdentifier(callee)) {
          const ctx = L.checker.getContextualType(n);
          if (ctx !== undefined && isDyn(ctx)) return true;
        }
      }
      if (ts.isBinaryExpression(p) && p.right === n &&
          p.operatorToken.kind === ts.SyntaxKind.EqualsToken && isDyn(L.typeOf(p.left))) return true;
    }
    ts.forEachChild(n, (c) => {
      stack.push(c);
      return undefined;
    });
  }
  return false;
}

/** The source of a property descriptor value: `Object.getOwnPropertyDescriptor(target, "key")`, followed through a never-reassigned binding, a non-null
 * assertion and a cast. Null when the expression is not provably one. */
function descriptorSourceOf(L: Lowerer, e0: ts.Expression, depth = 0): { target: ts.Expression } | null {
  let e: ts.Expression = e0;
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  if (ts.isCallExpression(e)) {
    const c = e.expression;
    if (
      ts.isPropertyAccessExpression(c) && c.name.text === "getOwnPropertyDescriptor" && ts.isIdentifier(c.expression) &&
      L.isStdlibGlobal(c.expression, "Object") && e.arguments.length === 2
    ) return { target: e.arguments[0]! };
    return null;
  }
  if (ts.isIdentifier(e) && depth < 4) {
    const sym = L.resolveValueSymbol(e);
    const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (!sym || decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return null;
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0 && !bindingNeverReassigned(L, sym, decl)) return null;
    return descriptorSourceOf(L, decl.initializer, depth + 1);
  }
  return null;
}

/** `d.get.call(thisArg)` / `.apply` / `.bind` where `d` is traced to `Object.getOwnPropertyDescriptor(K.prototype, "key")` and the receiver is statically
 * KNOWN to be something other than an instance of K (or a subclass): a different class's instance or a primitive. The class accessor body runs only
 * against an instance of its own class, so that call used to throw at run time where Node runs the body against the receiver; it is refused here. Every
 * other shape (an untraceable descriptor, an any-typed receiver, an object-literal or static source) keeps its previous lowering. Null otherwise. */
function descriptorAccessorCallRefusal(L: Lowerer, expr: ts.CallExpression): string | null {
  const callee = expr.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined) return null;
  const method = callee.name.text;
  if (method !== "call" && method !== "apply" && method !== "bind") return null;
  let fnExpr: ts.Expression = callee.expression;
  while (ts.isParenthesizedExpression(fnExpr) || ts.isNonNullExpression(fnExpr)) fnExpr = fnExpr.expression;
  if (!ts.isPropertyAccessExpression(fnExpr) || (fnExpr.name.text !== "get" && fnExpr.name.text !== "set")) return null;
  const src = descriptorSourceOf(L, fnExpr.expression);
  const thisNode = expr.arguments[0];
  if (src === null || thisNode === undefined) return null;
  let target: ts.Expression = src.target;
  while (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target) || ts.isAsExpression(target)) target = target.expression;
  const root = L.protoRootClassOf(target);
  if (root === null || !ts.isPropertyAccessExpression(target) || target.name.text !== "prototype") return null;
  const t = L.mapTypeOf(L.typeOf(thisNode));
  if (t === null) return null;
  const wrongObject = t.kind === "object" && !(t.className === root.def.name || L.isSubclassOf(t.className, root.def.name));
  const primitive = t.kind === "f64" || t.kind === "string" || t.kind === "bool";
  if (!wrongObject && !primitive) return null;
  const cn = root.def.jsName ?? root.def.name;
  return `.${method}() of the ${fnExpr.name.text} function of '${cn}'.prototype's descriptor with a receiver that is statically not an instance of '${cn}' (the accessor body only runs against an instance of its class; Node would run it against this receiver)`;
}

export function lowerCall(L: Lowerer, expr: ts.CallExpression): IrExpr {
    // A codec reaching a string sink (String, JSON, Object.prototype.toString, toString/join): refuse.
    refuseCodecCoercionCall(L, expr);
    refuseUnmodelledCopyLoopCall(L, expr);
    const loc = locOf(expr);
    {
      const viaForward = lowerForwardedRequireMemberCall(L, expr);
      if (viaForward !== null) return viaForward;
    }
    {
      const viaWrapped = lowerWrappedMemberCall(L, expr);
      if (viaWrapped !== null) return viaWrapped;
    }
    // `(0, mod_1.fn)(args)` on a builtin module namespace: the same lowering as
    // `mod_1.fn(args)`. The receiver is dropped on purpose (module functions are
    // plain functions in Node). An Object.prototype method reached this way is
    // the one member whose plain call depends on the receiver (`buffer.hasOwnProperty`),
    // so it stays out and keeps its own fence.
    {
      const indirect = expr.questionDotToken === undefined ? commaIndirectMemberCallee(expr.expression) : null;
      if (indirect !== null) {
        const bi = L.builtinMemberOf(indirect);
        if (bi !== null && !OBJECT_PROTOTYPE_METHODS.has(bi.member)) {
          const served = L.lowerNamespaceBuiltinCall(expr, indirect);
          if (served) return served;
        }
      }
    }
    // `X(...)` where X is a member Node's own resolution of the required module
    // does not define: Node evaluates the arguments and throws "X is not a
    // function" (lower-require-absent.ts).
    {
      const absent = lowerAbsentRequireCall(L, expr);
      if (absent !== null) return absent;
    }
    // SubtleCrypto / Crypto members with no lowering, refused by name (lower-exprs.ts).
    if (ts.isPropertyAccessExpression(expr.expression)) refuseUnloweredWebCrypto(L, expr.expression);
    // `crypto.getRandomValues(a)` over a static typed array: one libCall answering `a` (lower-exprs.ts).
    {
      const fill = lowerWebCryptoGetRandomValues(L, expr);
      if (fill !== null) return fill;
    }
    refuseUnloweredSubtleCall(L, expr);
    refuseWebCryptoDestructuredArgs(L, expr);
    refuseWebCryptoOwnKeys(L, expr);
    // A SubtleCrypto receiver the checker types (TypeScript, or a JavaScript
    // binding over the typed global) and that does not lower as a dyn value:
    // the dyn WebCrypto route (lower-exprs.ts lowerWebCryptoMemberCall). A dyn
    // receiver keeps its own dynInvoke lowering below.
    if (ts.isPropertyAccessExpression(expr.expression) && probeLower(L, expr.expression.expression)?.type.kind !== "dyn") {
      const webCryptoCall = lowerWebCryptoMemberCall(L, expr);
      if (webCryptoCall !== null) return webCryptoCall;
    }
    {
      const graftCtor = emitterCtorCallOnGraft(L, expr);
      if (graftCtor !== null) return graftCtor;
    }
    // `R.__defineSetter__(k, f)` / `R.__defineGetter__(k, f)` on a live export object or a dyn receiver: an
    // enumerable, configurable accessor (cjs-live-exports.ts).
    {
      const def = defineAccessorCallOf(L, expr, loc);
      if (def !== null) return def;
    }
    // `f.apply(t, list)` on an OVERLOADED function value held as dyn (a Buffer static read as a value:
    // `var f = Buffer.from`). The list's static type is the overloads' parameter tuple, so a list literal
    // retags into that union and a string element traps at run time (measured). Refused by name here, the
    // fence the value read had on main, never a deferred runtime throw.
    if (isJsSourceFile(expr.getSourceFile()) && ts.isPropertyAccessExpression(expr.expression) &&
        !expr.expression.questionDotToken && expr.expression.name.text === "apply" &&
        L.checker.getCallSignatures(L.typeOf(expr.expression.expression)).length > 1) {
      const applyRecv = probeLower(L, expr.expression.expression);
      if (applyRecv?.type.kind === "dyn") {
        L.noLowering(
          `Function.prototype.apply over the overloaded function value '${expr.expression.expression.getText()}'`,
          expr,
          "an overloaded function has no single parameter list for the argument array; call the value directly (f(a, b))",
        );
      }
    }
    {
      const why = descriptorAccessorCallRefusal(L, expr);
      if (why !== null) L.unsupported("SC1090", expr, why);
    }
    // `C.prototype.hasOwnProperty(k)` and `C.prototype.m.call(thisArg, ...)` (also apply / bind): a call on the class's prototype OBJECT or on one of its
    // function values, through the dyn box. Only the forms that cannot throw at run time lower: an Object.prototype member of the prototype object, and
    // call/apply/bind of a prototype method whose receiver is statically an instance of the class (or a subclass). A declared method called ON the
    // prototype object (`C.prototype.m()`, whose receiver would be the object itself) and any other receiver are refused here.
    if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken && ts.isPropertyAccessExpression(expr.expression.expression)) {
      const protoRecv = L.lowerClassPrototypeValue(expr.expression.expression);
      if (protoRecv !== null) {
        const calleeName = expr.expression.name.text;
        const rootCls = L.protoRootClassOf(expr.expression.expression);
        const baseIsProto = ts.isPropertyAccessExpression(expr.expression.expression) && expr.expression.expression.name.text === "prototype";
        const objectMembers = new Set(["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "toLocaleString", "valueOf"]);
        if (expr.arguments.some(ts.isSpreadElement)) L.unsupported("SC1090", expr, "a spread argument in a call through a class prototype");
        if (baseIsProto) {
          if (!objectMembers.has(calleeName)) {
            L.unsupported("SC1090", expr, `'${calleeName}' called ON the class prototype object (its receiver would be the prototype object itself, not an instance): call it through an instance, or with .call(instance, ...)`);
          }
        } else if (calleeName === "call" || calleeName === "apply" || calleeName === "bind") {
          const thisNode = expr.arguments[0];
          if (thisNode === undefined) L.unsupported("SC1090", expr, `.${calleeName}() of a class prototype method without a receiver`);
          const thisIr = L.lowerExpr(thisNode!);
          if (!(thisIr.type.kind === "object" && rootCls !== null && (thisIr.type.className === rootCls.def.name || L.isSubclassOf(thisIr.type.className, rootCls.def.name)))) {
            L.unsupported("SC1090", expr, `.${calleeName}() of a class prototype method needs a receiver statically known to be an instance of '${rootCls !== null ? rootCls.def.name : "the class"}' (or a subclass); a '${L.fmt(thisIr.type)}' receiver may throw where Node duck-types`);
          }
          return {
            kind: "dynInvoke",
            recv: protoRecv,
            method: calleeName,
            calleeName: v8CallSite(expr.expression),
            args: [{ kind: "dynFrom", value: thisIr, type: DYN, loc: locOf(thisNode!) }, ...expr.arguments.slice(1).map((arg) => L.lowerExprExpecting(arg, DYN))],
            type: DYN,
            loc: locOf(expr),
          };
        } else {
          L.unsupported("SC1090", expr, `'${calleeName}' on a member of a class prototype (only .call/.apply/.bind of a prototype method lower)`);
        }
        return {
          kind: "dynInvoke",
          recv: protoRecv,
          method: calleeName,
          calleeName: v8CallSite(expr.expression),
          args: expr.arguments.map((arg) => L.lowerExprExpecting(arg, DYN)),
          type: DYN,
          loc: locOf(expr),
        };
      }
    }
    // A live requirer binding's member call (`m.f(x)`, m = require(M), M live): a dynamic call of the
    // bag's member. Spread arguments keep their own fence.
    if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken && ts.isIdentifier(expr.expression.expression) && !expr.arguments.some(ts.isSpreadElement)) {
      const ld = liveDepOfBinding(L, expr.expression.expression);
      if (ld !== null) {
        const loc = locOf(expr);
        return {
          kind: "dynCall",
          callee: { kind: "dynKeyGet", key: { kind: "strLit", value: expr.expression.name.text, type: STRING, loc }, optional: true, value: liveBagRef(L, ld, loc), type: DYN, loc },
          calleeName: v8CallSite(expr.expression),
          args: expr.arguments.map((a) => L.lowerExprExpecting(a, DYN)),
          type: DYN,
          loc,
        };
      }
    }
    // Function.apply(null, <string[]>): the engine route (lower-engine-fn.ts).
    {
      const ea = engineFunctionApply(L, expr, loc);
      if (ea !== null) return ea;
    }
    // `P.m(...)` where P is a declaration-file class paired with the module's
    // constructor: a static call of that constructor, ahead of the function-value
    // spelling (`typeof P` is a function, and that route answers dyn).
    if (ts.isPropertyAccessExpression(expr.expression) &&
        !expr.expression.questionDotToken && pairedProtoClassOfValue(L, expr.expression.expression) !== null) {
      const paired = lowerStaticMethodCall(L, expr, expr.expression);
      if (paired !== null) return paired;
    }
    // `E.emit.apply(E, args)` on an emitter receiver: Node applies emit to a runtime
    // argument list (mysql2's inheritEvents forwarder). Null for every other shape.
    {
      const emitApply = lowerEmitApplyCall(L, expr, loc);
      if (emitApply !== null) return emitApply;
    }

    // crypto.diffieHellman's CALLBACK form. Claimed at the head because the
    // spelling that reaches it is a CAST callee -- `(diffieHellman as (o,
    // cb) => Buffer | undefined)(opts, cb)` -- which no builtin dispatch
    // path sees: the callee lowers as a VALUE (the one-argument agreement
    // lift) and the two-argument call then meets the arity fence. Null for
    // every other callee, so nothing else changes shape.
    {
      const dhCb = lowerDiffieHellmanCallbackCall(L, expr, loc);
      if (dhCb) return dhCb;
    }

    // crypto.randomBytes's CALLBACK form: the same shape as diffieHellman's
    // (a cast or a require() member callee, two arguments). Null for every
    // other call, so the one-argument form keeps its lowering.
    {
      const rbCb = lowerRandomBytesCallbackCall(L, expr, loc);
      if (rbCb) return rbCb;
    }

    // A call whose chain ROOTS at an ambient-undefined name (`declare
    // const value: Y | undefined; value?.foo("a")`, `declare function
    // chain...; chain(o).mapValues(f).value()`, a trap binding's read):
    // Node evaluates the root FIRST and throws the catchable
    // ReferenceError before any member, type argument, or argument runs —
    // the whole call IS that throw, typed by the use site (arguments
    // never lower; Node never evaluates them). Claimed before every
    // intrinsic and dispatch path: no lowering can answer differently
    // when the root read itself is the crash.
    // `module.exports.getCodec(x)` / `exports.f(x)` INSIDE the CommonJS file
    // that attached the member: the read answers the member's export global
    // (the live member Node reads), and a function-valued one is called through
    // its value -- the receiver is the exports object, so `this` is not read.
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      !expr.expression.questionDotToken && expr.questionDotToken === undefined &&
      isCjsJsFile(expr.getSourceFile()) &&
      (isModuleExportsAccess(expr.expression.expression) ||
        (ts.isIdentifier(expr.expression.expression) && expr.expression.expression.text === "exports" &&
          !L.resolveLocal(expr.expression.expression) && !L.globalOf(expr.expression.expression)))
    ) {
      const member = probeLower(L, expr.expression);
      if (member?.type.kind === "dyn") {
        // A member attached only from inside function bodies: the bag's value,
        // called with the exports object as the receiver (not read by name).
        if (expr.arguments.some((a) => ts.isSpreadElement(a))) {
          L.unsupported("SC1090", expr, "spread arguments in calls through 'unknown' values");
        }
        return {
          kind: "dynCall",
          callee: member,
          calleeName: v8CallSite(expr.expression),
          args: expr.arguments.map((a) => L.lowerExprExpecting(a, DYN)),
          type: DYN,
          loc,
        };
      }
      if (member?.type.kind === "func") {
        const fparams = member.type.params;
        const cargs = expr.arguments.map((a, i) => L.lowerArgExpecting(a, fparams[i]));
        for (let i = cargs.length; i < fparams.length; i++) {
          const absent = omittedArgFor(L, fparams[i]!, loc);
          if (!absent) L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
          cargs.push(absent);
        }
        return { kind: "callValue", callee: member, args: cargs, type: member.type.ret, loc };
      }
    }
    {
      const root = ambientUndefVarRootOf(L, expr);
      if (root !== null) {
        const mapped = L.mapTypeOf(L.typeOf(expr));
        const t =
          mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped)
            ? mapped
            : (contextualUndefReadType(L, expr) ?? F64);
        return nsUndefRead(L, root.text, expr, t);
      }
    }
    // A method call through a NULLISH binding (`const i: I<A & B> = null
    // as any; i.fn(...)` — the receiver provably holds null/undefined
    // forever): the member READ throws Node's exact TypeError before any
    // argument evaluates — the whole call lowers to that throw. Claimed
    // when the receiver's type has no mapping (no other story exists) or
    // the member is a generic signature (the alternative is the
    // interface-dispatch fence — the runtime truth is this throw).
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      ts.isIdentifier(expr.expression.expression) &&
      expr.expression.questionDotToken === undefined
    ) {
      const recvSym = L.resolveValueSymbol(expr.expression.expression);
      const unit = nullishValueUnitOf(L, recvSym);
      if (unit !== null) {
        const recvUnmappable =
          recvSym !== null && L.mapTypeOf(L.checker.getTypeOfSymbol(recvSym)) === null;
        const propSym = L.checker.getPropertyOfType(
          L.typeOf(expr.expression.expression),
          expr.expression.name.text,
        );
        const genericMember =
          propSym !== undefined && propSym !== null &&
          isGenericCallableMemberType(L.checker.getTypeOfSymbol(propSym), L.checker);
        if (recvUnmappable || genericMember) {
          const mapped = L.mapTypeOf(L.typeOf(expr));
          const t = mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped) ? mapped : F64;
          return nodeThrowExpr(1, "", `Cannot read properties of ${unit} (reading '${expr.expression.name.text}')`, t, loc);
        }
      }
    }

    // `require("spec")` through a createRequire binding (and the inline
    // `createRequire(import.meta.url)("spec")` spelling — a CallExpression
    // callee no other dispatch path serves): the static erasure —
    // builtins/json/npm per lowerCreateRequireCall's arms.
    {
      const crServed = lowerCreateRequireCall(L, expr, loc);
      if (crServed) return crServed;
    }

    // The AMBIENT CommonJS `require(...)`, off the import-statement path:
    // a specifier the build proved Node cannot resolve compiles to Node's
    // own catchable MODULE_NOT_FOUND, and a run-time specifier compiles to
    // the verdict that decides between that throw and the site's own
    // refusal. Null for every shape the existing paths already serve.
    {
      const reqServed = lowerBareRequireCall(L, expr, loc);
      if (reqServed) return reqServed;
    }

    // `process.getuid?.()` — intercepted BEFORE the optional-chain
    // machinery (the member always exists on a POSIX target, so the
    // optional call IS the call; `process.getuid` itself has no value
    // lowering for the chain to guard).
    const processOptional = L.lowerProcessOptionalMethodCall(expr);
    if (processOptional) return processOptional;
    // `t.unref?.()` on a Timeout handle — same story: the method always
    // exists, so the optional call is the call.
    if (expr.questionDotToken && ts.isPropertyAccessExpression(expr.expression)) {
      const timeoutOptional = L.lowerTimeoutMethodCall(expr, expr.expression);
      if (timeoutOptional) return timeoutOptional;
    }
    // `req.stream?.on(...)` — the http2 compatibility request's h2-only
    // stream member, guarded. The allowHTTP1 lowering serves every
    // connection as HTTP/1.1, where Node answers undefined for req.stream:
    // the optional chain short-circuits, the arguments never evaluate, and
    // the whole statement is a no-op — exactly what lowers here (a VOID
    // no-op the emitter drops). The receiver is restricted to an
    // identifier so no evaluation is skipped, and to statement position so
    // no value is consumed (an unguarded or computed use meets the pointed
    // per-member fence in lower-server.ts instead).
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      ts.isPropertyAccessExpression(expr.expression.expression) &&
      !expr.expression.expression.questionDotToken &&
      (expr.expression.expression.name.text === "stream" ||
        expr.expression.expression.name.text === "session") &&
      ts.isIdentifier(expr.expression.expression.expression) &&
      L.mapTypeOf(L.typeOf(expr.expression.expression.expression))?.kind === "httpReq" &&
      L.isStdlibMember(expr.expression.expression)
    ) {
      const member = expr.expression.expression.name.text;
      if (!ts.isExpressionStatement(expr.parent) && !ts.isArrowFunction(expr.parent)) {
        L.unsupported(
          "SC1090",
          expr,
          `using the result of the '${member}${expr.expression.questionDotToken ? "?." : "."}${expr.expression.name.text}(...)' call (${member} is always undefined on this HTTP/1.1 lowering — call it as its own statement)`,
        );
      }
      if (!expr.expression.questionDotToken) {
        // The UNGUARDED form: on this lowering (and in Node, on every
        // HTTP/1.1 connection of an allowHTTP1 server) req.stream is
        // undefined — the member read on undefined THROWS Node's exact
        // TypeError, catchably (JS evaluates the receiver, throws reading
        // the method, and never evaluates the arguments — the identifier
        // receiver and unevaluated arguments make that order exact here).
        return {
          kind: "libCall",
          fn: "http2.streamUndefCall",
          args: [{ kind: "strLit", value: expr.expression.name.text, type: STRING, loc }],
          type: VOID,
          loc,
        };
      }
      return { kind: "libCall", fn: "http2.streamNoop", args: [], type: VOID, loc };
    }

    // Optional-chain call forms: `f?.()` (the token on the call) and
    // `a?.m()` (the token on the member access). The handled markers keep
    // the chain lowering's re-entrant dispatch from looping.
    if (
      (expr.questionDotToken && !L.chainHandled.has(expr)) ||
      ((ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)) &&
        expr.expression.questionDotToken &&
        !L.chainHandled.has(expr.expression))
    ) {
      // `f?.call(t, ...)` / `f?.apply(t, [...])` on `F | undefined`: the optional-chain
      // lowering's never-nullish branch would drop the undefined arm the checker types, so the
      // helper claims the shape first (it returns null for every other chain).
      if (!expr.questionDotToken && ts.isPropertyAccessExpression(expr.expression)) {
        const nullableCall = lowerNullableFnCallApply(L, expr, expr.expression);
        if (nullableCall !== null) return nullableCall;
      }
      return L.lowerOptionalChain(expr);
    }

    // super(...) is handled by the derived-constructor lowering as a
    // top-level statement (its field-initializer ordering lives there);
    // any other position would misorder initialization — rejected.
    if (expr.expression.kind === ts.SyntaxKind.SuperKeyword) {
      L.unsupported("SC1090", expr, "super() calls anywhere but as a top-level constructor statement");
    }
    // super.method(...): a DIRECT (never virtual) call of the base chain's
    // implementation over the same `this` — JS's super dispatch exactly.
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.expression.kind === ts.SyntaxKind.SuperKeyword
    ) {
      return L.lowerSuperMethodCall(expr, expr.expression);
    }

    const consoleMember = L.consoleCallMember(expr);
    if (consoleMember !== null) {
      // console.log/info/debug write stdout; console.error and console.warn
      // are one stream in Node (warn IS error, info and debug ARE log) and
      // write stderr with the exact same formatting. Node's formatter is
      // formatWithOptions: string arguments print verbatim, numbers and
      // booleans directly, and EVERYTHING else through util.inspect at the
      // rest-args depth 2 — which the static inspect machinery renders
      // here (arrays, records, unions, Maps/Sets, undefined/null, ...);
      // shapes inspect cannot render keep honest per-argument fences.
      const surface = `console.${consoleMember}`;
      const stdoutMember = consoleMember === "log" || consoleMember === "info" || consoleMember === "debug";
      // console.trace writes "Trace: <message>" to stderr (Node follows it with the
      // call-site frames, which a compiled binary has no module graph to name:
      // the header line is the whole observable text here). Only the plain
      // argument forms lower; the %-format and spread forms keep the refusal.
      if (
        consoleMember === "trace" &&
        (expr.arguments.some((a) => ts.isSpreadElement(a)) ||
          (expr.arguments.length > 1 && expr.arguments[0] !== undefined && ts.isStringLiteral(expr.arguments[0]) && /%[sdifjoOc%]/.test(expr.arguments[0].text)))
      ) {
        L.unsupported("SC1090", expr, "console.trace with a %-format string or spread arguments (call it with plain arguments)");
      }
      // A LITERAL format string with %-specifiers and further arguments
      // (`console.log('Mismatched %s function calls. Expected %s, actual
      // %d.', name, seg, n)` — test/common's exit report): Node's console
      // formatter IS util.format — route through the format lowering and
      // print its one string. Specifier-free first strings keep the
      // plain space-joined path below (identical output, cheaper).
      if (
        expr.arguments.length > 1 &&
        expr.arguments[0] !== undefined &&
        (ts.isStringLiteral(expr.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(expr.arguments[0])) &&
        /%[sdifjoOc%]/.test(expr.arguments[0].text)
      ) {
        const formatted = lowerFormatCall(L, expr, loc, false);
        return {
          kind: "intrinsic",
          name: stdoutMember ? "console.log" : "console.error",
          args: [formatted],
          type: VOID,
          loc,
        };
      }
      // `console.log(...args)` where args is the checked-dynamic rest
      // array (the logger-forwarding idiom): the arity is a RUNTIME
      // length, so the space-join moves into the runtime, each element
      // through the SAME per-argument conversion the fixed-arity form
      // uses (insp.dynS at the rest-arg depth). Only a SOLE spread
      // qualifies — a mixed call would need the fixed args rendered and
      // concatenated here, which no source shape asks for yet.
      if (
        expr.arguments.length === 1 &&
        expr.arguments[0] !== undefined &&
        ts.isSpreadElement(expr.arguments[0])
      ) {
        const src = L.lowerExpr(expr.arguments[0].expression);
        if (src.type.kind === "dyn") {
          return {
            kind: "intrinsic",
            name: stdoutMember ? "console.log" : "console.error",
            args: [{ kind: "libCall", fn: "insp.dynSpread", args: [src], type: STRING, loc }],
            type: VOID,
            loc,
          };
        }
      }
      // FIXED arguments followed by a spread — `console.warn('[lib warn]',
      // ...args)`, the logger-forwarding idiom with a tag (zapo's
      // benchLogger). Node's formatter is total over the WHOLE argument
      // list: every argument joins with one space and renders at the
      // rest-args depth, so the fixed ones are not a separate case — they
      // are simply the first entries of a list whose LENGTH is a runtime
      // fact. The list therefore becomes one checked-dynamic array (the
      // dyn rest pack — the one slot whose arity may be a runtime fact,
      // spreads flattening into it at run time) and the runtime joins it,
      // which is exactly what the sole-spread form above does with its one
      // source.
      //
      // Building the ONE list is what makes an empty tail right: rendering
      // the fixed arguments here and appending a joined tail as a further
      // console argument would print `[lib warn] ` — a trailing space Node
      // does not print — whenever `args` is empty.
      if (expr.arguments.some((a) => ts.isSpreadElement(a))) {
        const packed = dynRestPack(L, [...expr.arguments], expr, loc);
        return {
          kind: "intrinsic",
          name: stdoutMember ? "console.log" : "console.error",
          args: [{ kind: "libCall", fn: "insp.dynSpread", args: [packed], type: STRING, loc }],
          type: VOID,
          loc,
        };
      }
      // Node evaluates every argument before formatting any: values that a
      // later argument could mutate are bound in order first (ArgHoist).
      const argHoist = new ArgHoist(L, expr.arguments);
      const args = expr.arguments.map((a) => {
        // `console.log(attrs.id)`, and the same read one binding later.
        // The console formatter is TOTAL over dyn kinds and renders each
        // one exactly as Node does — strings verbatim, -0 as -0, an absent
        // key's undefined as `undefined` — so the argument is taken at dyn
        // width: the keyed read directly (recordKeyReadAtSlotWidth), or
        // through the checker's scalar bridge over a binding that already
        // holds one (narrowBridgeDyn), whose validation this consumer does
        // not need. On a hit, and on a soundly narrowed dyn, the two
        // renderings are the same bytes.
        // `console.log(r.stdout)` on a spawnSync result: taken at the
        // UNDEFINED-ARMED width, because a spawn that never started reads
        // `undefined` there and the formatter below renders that arm as
        // the word Node prints (spawnResStreamArg). Null everywhere else,
        // and the property access answers at its own width.
        const raw = spawnResStreamArg(L, a) ?? jsonStringifySpawnStreamArg(L, a) ?? L.lowerExpr(a);
        const lowered = argHoist.take(a, L.recordKeyReadAtSlotWidth(raw, DYN) ?? narrowBridgeDyn(raw) ?? raw);
        if (lowered.type.kind === "jsval") {
          // Node prints objects with util.inspect formatting, which
          // String() cannot match — silent divergence is banned. Templates
          // are ToString (Node-exact), casts are validated: both honest.
          L.unsupported(
            "SC1090",
            a,
            `${surface} of 'any' values (wrap it: ${surface}(\`\${v}\`), or validate with 'as <type>' first)`,
          );
        }
        // Checked-dynamic values carry their own shape, so the runtime
        // renders them exactly like Node's console formatter renders a
        // non-format argument: strings VERBATIM, everything else through
        // inspect at the rest-args depth 2 (formatWithOptions) — scalar
        // kinds byte-exactly, boxed functions as [Function: name] /
        // [Function (anonymous)], composites through the dyn walk
        // (insp.dyn). Never throws — Node's console.log never does.
        if (lowered.type.kind === "dyn") {
          return {
            kind: "libCall",
            fn: "insp.dynS",
            args: [lowered, { kind: "numLit", value: 2, type: F64, loc }],
            type: STRING,
            loc,
          } satisfies IrExpr;
        }
        // A function VALUE prints Node's [Function: name] form by boxing
        // across the checked-dynamic boundary (the box carries the value's
        // CREATION-site name where one is provable, else the documented
        // reference-site approximation) and rendering through the same dyn
        // arm.
        if (
          lowered.type.kind === "func" &&
          canBoxFuncIntoDyn(lowered.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
        ) {
          const name = jsFuncValueNameOf(L, a);
          const src = jsFuncValueSourceOf(L, a);
          const code = staticFnCodeOf(L, a);
          const boxed: IrExpr = {
            kind: "dynFrom",
            value: lowered,
            type: DYN,
            ...(name !== null ? { fnName: name } : {}),
            ...(src !== null ? { fnSrc: src } : {}),
            ...(code !== null ? { fnCode: code } : {}),
            loc,
          };
          return {
            kind: "libCall",
            fn: "insp.dynS",
            args: [boxed, { kind: "numLit", value: 2, type: F64, loc }],
            type: STRING,
            loc,
          } satisfies IrExpr;
        }
        // A codec instance is lowered as its utf-8 string, which would print verbatim: the
        // console form of a TextEncoder/TextDecoder refuses here (lower-inspect.ts).
        refuseCodecInspect(L, a);
        // number/string/boolean ride the ScrLogArg protocol directly (the
        // runtime formats them Node-exactly — including -0).
        if (lowered.type.kind === "f64" || lowered.type.kind === "string" || lowered.type.kind === "bool") {
          return lowered;
        }
        // Everything else renders through the static inspect machinery at
        // the rest-args depth 2 (formatWithOptions): arrays, records,
        // unions (a string arm prints VERBATIM — the console.log vs
        // inspect distinction, per arm), Maps/Sets, plain undefined/null,
        // regexes, symbols, error values, Buffers. Shapes inspect cannot
        // render fence honestly with the reason.
        return lowerConsoleInspectArg(L, a, lowered, surface, loc);
      });
      return argHoist.wrap({
        kind: "intrinsic",
        name: stdoutMember ? "console.log" : "console.error",
        args: consoleMember === "trace"
          ? [{ kind: "strLit", value: args.length === 0 ? "Trace" : "Trace:", type: STRING, loc } as IrExpr, ...args]
          : args,
        type: VOID,
        loc,
      });
    }

    // `Error(msg)` / `TypeError(msg)` / `RangeError(msg)` / `SyntaxError(msg)`
    // WITHOUT `new` — the spec's own equivalence, not an approximation:
    // "When Error is called as a function rather than as a constructor, it
    // creates and initializes a new Error object. Thus the function call
    // Error(...) is equivalent to the object creation expression
    // new Error(...) with the same arguments" (ECMA-262 20.5.1.1; 20.5.6.1.1
    // says the same of every NativeError). So this arm is the `new` arm:
    // one shared message completion, one `error.new`, the same result type
    // — a divergence between the two spellings is impossible by
    // construction. It is `throw Error("...")`'s whole reason for existing,
    // and minified bundles spell it that way everywhere.
    //
    // DOMException is deliberately NOT here: it is a Web IDL interface, and
    // Web IDL constructors REQUIRE `new` — `DOMException("x")` throws a
    // TypeError in Node. Its fence stays.
    //
    // Provenance-checked through builtinErrorInfoOf (a user's own `Error`
    // resolves elsewhere), and only the plain call form is claimed:
    // `Error?.(...)` keeps its fence rather than quietly answering.
    if (ts.isIdentifier(expr.expression) && expr.questionDotToken === undefined) {
      const errInfo = L.builtinErrorInfoOf(L.resolveValueSymbol(expr.expression));
      if (errInfo && errInfo.def.name === "%AggregateError") {
        // AggregateError is made by the runtime (a failed connect chain); its constructor
        // takes an array of errors and is not lowered.
        L.noLowering("new AggregateError", expr);
      }
      if (errInfo && errInfo.def.name !== "%DOMException") {
        const msg = L.errorMessageArg(expr.arguments, loc, expr, true);
        return errorWithCause(L, {
          kind: "libCall",
          fn: "error.new",
          args: [msg],
          type: { kind: "object", className: errInfo.def.name },
          loc,
        }, expr.arguments, expr);
      }
    }

    // The timer globals — setTimeout/clearTimeout, setInterval/
    // clearInterval, setImmediate/clearImmediate. Provenance-checked (a
    // user function shadowing the name has a different, non-ambient
    // symbol); the shared member dispatch also serves the node:timers
    // module forms (Node's timers module re-exports the globals).
    if (
      ts.isIdentifier(expr.expression) &&
      TIMER_MODULE_MEMBERS.has(expr.expression.text) &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined) &&
      // A named/destructured node:timers/promises import shares the
      // spelling but is the PROMISIFIED surface (`await setTimeout(1)`)
      // — its own builtin-module lowering owns it below.
      L.builtinImportOf(expr.expression)?.module !== "timers/promises"
    ) {
      const served = lowerTimersMemberCall(L, expr, expr.expression.text, loc);
      if (served) return served;
    }

    // queueMicrotask: the callback enters the SAME FIFO promise
    // continuations ride (one microtask order), and a throw surfaces as
    // an UNCAUGHT exception, like Node. A checked-dynamic argument (the
    // mustCall wrapper, the suite's invalid-input probes) routes to the
    // runtime form that throws Node's ERR_INVALID_ARG_TYPE synchronously
    // on non-functions; extra arguments are Node-ignored (evaluated
    // nowhere — a documented residue: Node evaluates them). Provenance-
    // checked like setTimeout.
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "queueMicrotask" &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      if (expr.arguments.length === 0) {
        // Node: queueMicrotask() throws ERR_INVALID_ARG_TYPE at runtime
        // (the undefined callback) — the Dyn form delivers exactly that.
        return { kind: "libCall", fn: "timers.queueMicrotaskDyn", args: [dynUndefinedExpr(loc)], type: VOID, loc };
      }
      const raw = expr.arguments[0]!;
      const cb = L.lowerExpr(raw);
      if (cb.type.kind === "dyn") {
        return { kind: "libCall", fn: "timers.queueMicrotaskDyn", args: [cb], type: VOID, loc };
      }
      if (cb.type.kind !== "func" && (cb.kind === "unitLit" || L.dynConvertible(cb.type))) {
        // A statically-typed non-function (the invalid-input probes'
        // scalars and unions): Node's synchronous ERR_INVALID_ARG_TYPE,
        // through the Dyn form.
        return {
          kind: "libCall",
          fn: "timers.queueMicrotaskDyn",
          args: [{ kind: "dynFrom", value: cb, type: DYN, loc }],
          type: VOID,
          loc,
        };
      }
      const adapted = adaptZeroArgTimerCallback(L, cb, raw, loc);
      if (adapted.type.kind !== "func") {
        L.noLowering(
          `queueMicrotask with a '${L.fmt(cb.type)}' argument`,
          raw,
          "a zero-parameter function is the lowered form",
        );
      }
      return { kind: "libCall", fn: "timers.queueMicrotask", args: [adapted], type: VOID, loc };
    }

    // structuredClone: the JSON-safe + bytes subset over the checked-dynamic tree, deep;
    // %DOMException clones through WebIDL serialization (name/message,
    // the code re-derives). Functions/handles throw the spec's catchable
    // DataCloneError; cycles fence (the checked-dynamic tree cannot represent them — Node
    // clones cycles, a documented divergence). Option validation throws
    // Node's exact errors; the zero-argument call Node's
    // ERR_MISSING_ARGS. Provenance-checked like setTimeout.
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "structuredClone" &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      if (expr.arguments.length === 0) {
        return { kind: "libCall", fn: "dyn.cloneMissing", args: [], type: DYN, loc };
      }
      if (expr.arguments.length > 2) {
        L.noLowering(`structuredClone with ${expr.arguments.length} arguments`, expr);
      }
      // Whether the VALUE argument was ALREADY checked-dynamic before the
      // conversion — the question the result check below has to ask, and one
      // the converted expression can no longer answer.
      let valueWasDyn = false;
      const toDynArg = (a: ts.Expression | undefined, isValue = false): IrExpr => {
        if (!a) return dynUndefinedExpr(loc);
        const v = L.lowerExpr(a);
        if (isValue) valueWasDyn = v.type.kind === "dyn";
        const conv = L.coerceToExpected(v, DYN);
        if (conv.type.kind !== "dyn") {
          L.noLowering(
            `structuredClone with a '${L.fmt(v.type)}' argument`,
            a,
            "JSON-safe data, bytes, and DOMException values are the cloneable subset",
          );
        }
        return conv;
      };
      const valueNode = expr.arguments[0]!;
      // A NON-EMPTY transfer array of static values: nothing static is
      // transferable, so the call is Node's DataCloneError — decided here
      // (the list's values need no dyn representation to fail). An EMPTY
      // literal transfer list is a no-op member and drops.
      {
        let optNode = expr.arguments[1];
        while (optNode && ts.isParenthesizedExpression(optNode)) optNode = optNode.expression;
        if (optNode && ts.isObjectLiteralExpression(optNode)) {
          const tr = optNode.properties.find(
            (p): p is ts.PropertyAssignment =>
              ts.isPropertyAssignment(p) && p.name !== undefined &&
              (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === "transfer",
          );
          if (tr && ts.isArrayLiteralExpression(tr.initializer) && tr.initializer.elements.length > 0) {
            return { kind: "libCall", fn: "dyn.cloneTransferFail", args: [], type: DYN, loc };
          }
        }
      }
      const optsArg = toDynArg(expr.arguments[1]);
      // A DOMException value clones through its own runtime arm — the
      // typed result keeps the class (instanceof, .code, throwability).
      const valueT = L.mapTypeOf(L.typeOf(valueNode));
      if (valueT?.kind === "object" && valueT.className === "%DOMException") {
        const recv = L.lowerExpr(valueNode);
        return {
          kind: "libCall",
          fn: "error.domClone",
          args: [recv, optsArg],
          type: { kind: "object", className: "%DOMException" },
          loc,
        };
      }
      const value = toDynArg(valueNode, true);
      const cloned: IrExpr = { kind: "libCall", fn: "dyn.structuredClone", args: [value, optsArg], type: DYN, loc };
      // A dyn ARGUMENT in a JAVASCRIPT source: the result's declared type is
      // the checker's INFERENCE over a value that was never a struct, and
      // checking the clone back into it drops every key the source grew at run
      // time — `structuredClone(o)` answered `{"a":1}` where Node answers
      // `{"a":1,"b":3}`, undoing the deep copy scr_structured_clone had just
      // made correctly. The clone is a FRESH object either way, so nothing
      // starts aliasing; only the width of what it carries changes.
      //
      // TypeScript keeps the check: there the result type is the generic's T
      // over an ANNOTATED value, and the width copy is the documented stance.
      if (valueWasDyn && isJsSourceFile(expr.getSourceFile())) return cloned;
      // The declared result is the value's own type (the generic's T):
      // validate the dyn copy back into it when the type can be checked;
      // dyn-typed and unmappable results stay dyn values (JS files).
      const resultT = L.mapTypeOf(L.typeOf(expr));
      if (
        resultT !== null && resultT.kind !== "dyn" && resultT.kind !== "void" &&
        canDynCheckTo(resultT, (id) => L.shapes.get(id), (id) => L.unions.get(id))
      ) {
        return { kind: "dynCheck", value: cloned, type: resultT, loc };
      }
      return cloned;
    }

    // comptime: compile-time evaluation. Provenance-checked like setTimeout —
    // a user function named `comptime` has a different, non-ambient symbol
    // and takes the ordinary call paths.
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "comptime" &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      return L.lowerComptime(expr);
    }

    // The lib constructors-as-functions with STATIC conversion semantics:
    // String(x) is exactly the template-literal ToString, Boolean(x) is
    // exactly the condition ToBoolean (union arms included), Number(x) is
    // ToNumber where it lowers exactly: numbers pass through, booleans
    // become 1/0, and strings run the runtime's ECMA-exact
    // StringToNumber (num.fromString — the full StringNumericLiteral
    // grammar, scr_string.c). Other argument types (unions included —
    // narrow first) keep the fence.
    // Provenance-checked like setTimeout; zero-arg forms are the JS
    // constants ("", false, 0). `new String(...)` (wrapper objects) stays
    // on the SC2020 fence.
    // BigInt(x) over a NUMBER: integral doubles only — the runtime throws
    // Node's RangeError otherwise. A bigint argument is the identity, and
    // the string form keeps its fence (no parse surface exists yet).
    // BigInt.asIntN(bits, v) / BigInt.asUintN(bits, v) — the value modulo
    // 2^bits read signed or unsigned, which is the operation a 32-bit-half
    // integer library is BUILT out of (`long`'s fromBigInt splits a bigint
    // with asIntN(32, v) and asIntN(32, v >> 32n)). `bits` is ToIndex, so
    // a number argument with a bigint value is the typed spelling; any
    // other operand is converted by ToIndex and ToBigInt in the spec's
    // order inside the dyn entry (see below).
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      (expr.expression.name.text === "asIntN" || expr.expression.name.text === "asUintN") &&
      L.stdlibGlobalMember(expr.expression, "BigInt") === expr.expression.name.text &&
      !expr.questionDotToken && !expr.expression.questionDotToken &&
      expr.arguments.length === 2 &&
      !expr.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const bitsRaw = L.lowerExpr(expr.arguments[0]!);
      const raw = L.lowerExpr(expr.arguments[1]!);
      // The width (ToIndex) and the value (ToBigInt) must convert in the
      // spec's order: the width's RangeError before the value's TypeError.
      // Two converted operands cannot be sequenced by the caller, so any
      // call whose value is not already a bigint, and any call whose width
      // is not a number, goes through the dyn entry (scr_big_as_n_dyn),
      // which does the width first. A bigint value with a number width stays
      // on the typed entry, where only the width can throw.
      const asIntNCall = expr.expression.name.text === "asIntN";
      const boxedOf = (x: IrExpr): IrExpr | null =>
        x.type.kind === "dyn"
          ? x
          : canConvertToDyn(x.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
            ? { kind: "dynFrom", value: x, type: DYN, loc: x.loc }
            : null;
      if (bitsRaw.type.kind === "f64" && raw.type.kind === "bigint") {
        return {
          kind: "libCall",
          fn: asIntNCall ? "big.asIntN" : "big.asUintN",
          args: [bitsRaw, raw],
          type: BIGINT,
          loc,
        };
      }
      const bitsBoxed = boxedOf(bitsRaw);
      const valueBoxed = boxedOf(raw);
      if (bitsBoxed !== null && valueBoxed !== null) {
        return {
          kind: "libCall",
          fn: asIntNCall ? "big.asIntNDyn" : "big.asUintNDyn",
          args: [bitsBoxed, valueBoxed],
          type: BIGINT,
          loc,
        };
      }
      L.noLowering(
        `BigInt.${expr.expression.name.text}(${L.fmt(bitsRaw.type)}, ${L.fmt(raw.type)})`,
        expr,
        "a number width and a bigint value are the lowered forms",
      );
    }
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "BigInt" &&
      expr.arguments.length === 1 &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      // A CONDITIONAL argument is asked for as a dyn rather than lowered
      // bare, and the reason is a lowering asymmetry rather than anything
      // about bigint: with no contextual type, `c ? a : b` over two dyn
      // arms widens to the ISLAND, while the same expression bound to a
      // variable first widens to dyn. Measured, three ways —
      //
      //   BigInt(o.f ? o.n : o.m)          fences (island)
      //   const x = o.f ? o.n : o.m; BigInt(x)   compiles
      //   String(o.f ? o.n : o.m)          compiles
      //
      // — so the value has a perfectly good dyn form and only this
      // position failed to ask for it. zapo's is exactly this spelling:
      // `BigInt(this.unsigned ? this.high >>> 0 : this.high)` in `long`'s
      // toBigInt. Restricted to the conditional shape on purpose: every
      // other argument keeps the untouched lowering, so a bare number or
      // bigint cannot be routed through the dyn path by accident.
      const bigArgNode = expr.arguments[0]!;
      const bigUnparen = (e: ts.Expression): ts.Expression => {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        return e;
      };
      const bigArgChecked = L.mapTypeOf(L.typeOf(bigArgNode));
      const arg =
        ts.isConditionalExpression(bigUnparen(bigArgNode)) &&
        bigArgChecked?.kind !== "bigint" && bigArgChecked?.kind !== "f64"
          ? L.lowerExprExpecting(bigArgNode, DYN)
          : L.lowerExpr(bigArgNode);
      if (arg.type.kind === "bigint") return arg;
      if (arg.type.kind === "string") {
        return { kind: "libCall", fn: "big.fromStr", args: [arg], type: BIGINT, loc };
      }
      if (arg.type.kind === "f64") {
        return { kind: "libCall", fn: "big.fromF64", args: [arg], type: BIGINT, loc };
      }
      // An UNTYPED operand — `BigInt(this.high)` where `this` is a dyn
      // prototype object. Intercepted HERE, before the argument is
      // coerced to BigInt's declared `bigint | boolean | number | string`
      // parameter: that union is dyn-checkable now, so leaving it to the
      // boundary would build the union only for this lowering to find no
      // arm for it, trading SC1100 for SC2020 and moving nothing.
      //
      // ToBigInt is a RUNTIME question over the kind, and three of its
      // four arms answer (number with the integrality RangeError, boolean,
      // bigint); the STRING arm fences loudly rather than reusing the
      // literal parser, which skips characters it does not know and would
      // read BigInt("12abc") as 12n where Node throws SyntaxError.
      if (arg.type.kind === "dyn") {
        return { kind: "libCall", fn: "big.fromDyn", args: [arg], type: BIGINT, loc };
      }
    }
    // `Object(x)` over a checked-dynamic value (lodash's defaults, standard-as-callback's `Object(options).spread`): null and
    // undefined answer a fresh empty object, an object-like value answers itself, and a primitive's wrapper object (not
    // modelled) throws a named Error at run time (scr_dyn_to_object).
    if (
      ts.isIdentifier(expr.expression) && expr.expression.text === "Object" && expr.arguments.length === 1 &&
      !ts.isSpreadElement(expr.arguments[0]!) && L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      const ov = probeLower(L, expr.arguments[0]!);
      if (ov?.type.kind === "dyn") {
        const dv = L.lowerExpr(expr.arguments[0]!);
        return { kind: "libCall", fn: "dyn.toObject", args: [dv], type: DYN, loc };
      }
    }
    if (
      ts.isIdentifier(expr.expression) &&
      (expr.expression.text === "String" ||
        expr.expression.text === "Boolean" ||
        expr.expression.text === "Number") &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      const name = expr.expression.text;
      if (expr.arguments.length > 1) {
        L.noLowering(`${name} with ${expr.arguments.length} arguments`, expr);
      }
      const argNode = expr.arguments[0];
      if (argNode !== undefined && name !== "Boolean") {
        const pre = L.lowerExpr(argNode);
        if (pre.type.kind === "bigint") {
          // Number(1n) is the nearest double; String(1n) is the DIGITS with
          // no `n` suffix (the suffix belongs to inspect, not to String).
          return name === "Number"
            ? { kind: "libCall", fn: "big.toF64", args: [pre], type: F64, loc }
            : {
                kind: "libCall",
                fn: "big.str",
                args: [pre, { kind: "numLit", value: 10, type: F64, loc }],
                type: STRING,
                loc,
              };
        }
      }
      if (!argNode) {
        if (name === "String") return { kind: "strLit", value: "", type: STRING, loc };
        if (name === "Boolean") return { kind: "boolLit", value: false, type: BOOL, loc };
        return { kind: "numLit", value: 0, type: F64, loc };
      }
      // String(e) on a catch binding: the snapshot's own ToString —
      // intercepted before lowerExpr (caughtRead would fence the raw read).
      if (name === "String") {
        const caught = L.caughtToString(argNode);
        if (caught) return caught;
      }
      // Boolean(x) IS condition position: route through lowerCondition so
      // `&&`/`||` operands descend as ToBoolean'd conditions (JS-exact —
      // `Boolean(a && b)` ≡ `Boolean(a) && Boolean(b)`, short-circuit
      // preserved). This also admits mixed-kind operands with no VALUE
      // representation (`Boolean(rec && list.some(f))` — a record and a
      // bool) that a value lowering of the `&&` would fence on.
      if (name === "Boolean") return L.lowerCondition(argNode);
      const arg = L.lowerExpr(argNode);
      if (name === "String") return L.ensureString(arg, argNode, true);
      // Number(x) at the READ's slot width, the twin of the rule
      // ensureString has always had (numberConvAtDynWidth, lower-exprs).
      // `Number(node.attrs.size)` on an absent key is NaN in Node and was
      // an uncatchable ABORT here, while `String(node.attrs.size)` on the
      // same read already printed `undefined`: one conversion had the rule
      // and its sibling did not.  A declined rung leaves `arg` untouched
      // and every arm below is what it was.
      {
        const atWidth = L.numberConvAtDynWidth(arg);
        if (atWidth) return { kind: "libCall", fn: "dyn.numberOf", args: [atWidth], type: F64, loc };
      }
      if (arg.type.kind === "f64") return { kind: "libCall", fn: "num.canon", args: [arg], type: F64, loc }; // a marker is ToNumber NaN (scr_runtime.h)
      if (arg.type.kind === "bool") {
        return {
          kind: "ternary",
          cond: arg,
          then: { kind: "numLit", value: 1, type: F64, loc },
          else_: { kind: "numLit", value: 0, type: F64, loc },
          type: F64,
          loc,
        };
      }
      if (arg.type.kind === "string") {
        return { kind: "libCall", fn: "num.fromString", args: [arg], type: F64, loc };
      }
      // Number(v) over a CHECKED-DYNAMIC value in untyped JS: ToNumber is
      // exactly what the call means, and the runtime now performs it —
      // the same conversion the arithmetic operators run on an untyped
      // operand. The reference kinds still throw there, so the fence does
      // not disappear, it moves to the values that really need a
      // prototype. TS `any` keeps today's refusal: the island retry owns
      // that tier, the JS-file stance is the binary operators'.
      //
      // ...and TS `unknown` joins the JS stance rather than `any`'s,
      // because the two tiers are drawn around the ISLAND and `unknown`
      // has no business there. `any` defers to the island retry, which can
      // run the real ToNumber with a real prototype chain. `unknown` has no
      // such tier: TypeScript will not let a program do anything with it
      // until it is narrowed, and `Number(x)` is the documented way to
      // convert one. In a STATIC build the refusal was the only outcome for
      // a conversion Node defines exactly and this runtime already
      // implements — @zapo-js/wam's registry.ts:77 reads a payload value out
      // of a `Readonly<Record<string, unknown>>` and converts it, and that
      // one site was a hard stop.
      //
      // Nothing is loosened about what CAN be converted: this is the same
      // scr_dyn_to_number the JS lane takes, so the primitives follow
      // ECMA-262 7.1.4 exactly (string -> StringToNumber, bool -> 1/0,
      // null -> +0, undefined -> NaN) and every reference kind still throws
      // the loud dynCheck that names the site. Measured against node
      // v25.9.0 over all six: '42'->42, true->1, 7->7, 'x'->NaN, null->0,
      // and an absent key->NaN.
      //
      // anyOrigin is the discriminator rather than a syntactic test for the
      // `unknown` keyword, because it is the same question the any-tier
      // fence (anyOpFence) already asks, so the two cannot drift apart.
      //
      // TS `any` takes the same route (2026-10-29, mgnumconv). Its value is
      // the same checked-dynamic tree; the refusal that stood here sent
      // `Number(JSON.parse(s).expires_in)` (mongodb azure_machine_workflow.ts:54)
      // to a deferred engine that a static build does not include. ToNumber
      // needs no engine: scr_dyn_to_number answers every primitive kind and
      // runs ToPrimitive over the reference kinds. The `anyOrigin` split is
      // gone for Number only; the binary operators keep their own fences.
      if (arg.type.kind === "dyn") {
        return { kind: "libCall", fn: "dyn.numberOf", args: [arg], type: F64, loc };
      }
      // A union of statically-typed arms (numbers, strings, booleans,
      // null/undefined and class instances whose valueOf or toString the
      // program declares): one tag-tested helper, Node's ToNumber per arm.
      // An arm with no such reading keeps the refusal below.
      if (arg.type.kind === "union") {
        const helper = numberUnionHelper(L, arg.type, loc);
        if (helper !== null) return { kind: "call", callee: helper, args: [arg], type: F64, loc };
      }
      // A class instance on its own (not inside a union) takes the same
      // ToPrimitive(number) conversion as a union arm.
      if (arg.type.kind === "object") {
        const conv = classInstanceToNumberIR(L, arg, loc);
        if (conv !== null) return conv;
      }
      // Number(date) is the date's time value (Date.prototype.valueOf through ToPrimitive's number hint): the same ms
      // `date.getTime()` reads, NaN for an invalid date (debug's `Number(new Date())`).
      if (arg.type.kind === "date") {
        return { kind: "libCall", fn: "date.value", args: [arg], type: F64, loc };
      }
      L.noLowering(
        `Number of ${L.fmt(arg.type)} values`,
        argNode,
        arg.type.kind === "union"
          ? "numbers, booleans, and strings lower (the full ToNumber string grammar included) — narrow the union first"
          : undefined,
      );
    }

    // __island_eval: the internal island testing hook (eval in the embedded
    // engine, String(result) back). Provenance-checked like setTimeout.
    // Only meaningful when the engine is linked: without --dynamic it is a
    // clean requires-dynamic diagnostic, never an ICE or a link error.
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "__island_eval" &&
      L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
    ) {
      if (!L.dynamic) {
        L.pushDiag(requiresDynamicDiag("'__island_eval'", loc));
        throw new PoisonError();
      }
      const code = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      return { kind: "libCall", fn: "island.eval", args: [code], type: STRING, loc };
    }

    // Island calls. A property-access callee whose receiver is an 'any'
    // value is an engine method call (this = receiver, JS-exact); any other
    // 'any'-typed callee is an engine function call. Arguments marshal in;
    // results stay island values.
    // A questionDotToken here is always chain-handled (the gate at the top
    // of lowerCall routed unhandled ones to the chain lowering), so
    // `x?.y(...)` re-dispatches into this same method-call form with the
    // receiver reading back as the chain's bound handle.
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      L.isIslandExpr(expr.expression.expression)
    ) {
      const receiver = L.lowerExpr(expr.expression.expression);
      // A checker-`any` receiver whose VALUE lives in the checked-dynamic tree (a
      // checked-dynamic local behind the any-typed spelling — the JS
      // WeakSet placeholder, rest-args arrays): the checked-dynamic
      // method machinery owns it — receiver-kind dispatch, stored-member
      // calls, honest fences — never an engine op over a dyn value.
      if (receiver.type.kind === "dyn") {
        const served = lowerDynReceiverMethodCall(L, expr, expr.expression);
        if (served) return served;
        L.unsupported(
          "SC1100",
          expr,
          `'.${expr.expression.name.text}()' calls through 'unknown'-valued receivers in dynamically-executed positions`,
        );
      }
      const args = expr.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
      const result: IrExpr = {
        kind: "jsOp", op: "callMethod", name: expr.expression.name.text,
        args: [receiver, ...args], type: JSVAL, loc,
      };
      return islandPrimitiveExit(L, expr, result);
    }
    if (L.isIslandExpr(expr.expression)) {
      // `o.m(...)` where o LOWERS checked-dynamic and the checker types
      // `o.m` 'any' (a member read behind an 'object'/'unknown'-typed
      // bag): METHOD-CALL semantics — receiver-kind dispatch (dynInvoke),
      // so `this` binds and a WRAPPED island receiver runs the ENGINE's
      // own method (the routed-ops lane). A stored-member dynCall would
      // call engine prototype methods receiverless — the this-less
      // `list.slice()` ToObject TypeError. Spread arguments keep the
      // stored-member path below (the runtime-arity lane owns them).
      if (
        ts.isPropertyAccessExpression(expr.expression) &&
        // `recv?.m(args)` inside an optional chain whose receiver is bound
        // (the chain has already tested nullish): the callee's `?.` is spent.
        (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
        !expr.questionDotToken &&
        !expr.arguments.some((a) => ts.isSpreadElement(a))
      ) {
        const recvProbe = probeLower(L, expr.expression.expression);
        if (recvProbe?.type.kind === "dyn") {
          const args = expr.arguments.map((a) => L.lowerExprExpecting(a, DYN));
          return {
            kind: "dynInvoke",
            recv: recvProbe,
            method: expr.expression.name.text,
            calleeName: v8CallSite(expr.expression),
            args,
            type: DYN,
            loc,
          };
        }
      }
      const callee = L.lowerExpr(expr.expression);
      // A checker-`any` callee that LOWERED checked-dynamic (a dyn member
      // chain's stored function): the checked-dynamic tree's own call — dynCall reads and
      // calls the stored member with Node's is-not-a-function TypeError
      // on refusal.
      if (callee.type.kind === "dyn") {
        const args = expr.arguments.map((a) => L.lowerExprExpecting(a, DYN));
        const calleeName = ts.isPropertyAccessExpression(expr.expression)
          ? v8CallSite(expr.expression)
          : ts.isIdentifier(expr.expression)
            ? expr.expression.text
            : "value";
        return { kind: "dynCall", callee, calleeName, args, type: DYN, loc };
      }
      // `fn(...args)` — a TRAILING spread into an island call: the
      // engine's own apply (`fn.apply(undefined, argsArray)`); leading
      // plain arguments prepend through `[l1, l2].concat(argsArray)`
      // (concat flattens the array argument one level — exactly the
      // spread). Other spread shapes keep the syntax fence.
      if (
        expr.arguments.length > 0 &&
        ts.isSpreadElement(expr.arguments[expr.arguments.length - 1]!) &&
        expr.arguments.slice(0, -1).every((a) => !ts.isSpreadElement(a))
      ) {
        const spread = expr.arguments[expr.arguments.length - 1] as ts.SpreadElement;
        const spreadV = L.jsvalIn(L.lowerExpr(spread.expression), spread.expression);
        const leading = expr.arguments.slice(0, -1).map((a) => L.jsvalIn(L.lowerExpr(a), a));
        const argsArr: IrExpr =
          leading.length === 0
            ? spreadV
            : {
                kind: "jsOp",
                op: "callMethod",
                name: "concat",
                args: [{ kind: "jsOp", op: "arrLit", args: leading, type: JSVAL, loc }, spreadV],
                type: JSVAL,
                loc,
              };
        const result: IrExpr = {
          kind: "jsOp",
          op: "callMethod",
          name: "apply",
          args: [callee, { kind: "jsOp", op: "undefLit", args: [], type: JSVAL, loc }, argsArr],
          type: JSVAL,
          loc,
        };
        return islandPrimitiveExit(L, expr, result);
      }
      const args = expr.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
      const result: IrExpr = { kind: "jsOp", op: "callFn", args: [callee, ...args], type: JSVAL, loc };
      return islandPrimitiveExit(L, expr, result);
    }

    // Builtin-module functions (fs, path, os, ...): named imports whose
    // binding resolves to a supported builtin specifier lower to `libCall`.
    // A user local shadowing an import has a different symbol and never
    // lands here. The fallback declarations make unsupported call forms
    // type errors; under @types/node the real (much wider) signatures
    // typecheck — options objects, omitted encodings, Buffer data — so the
    // supported form is fenced here per site. Members with no lowering at
    // all (fs.watch, os.cpus, ...) fence with the module-qualified name.
    if (ts.isIdentifier(expr.expression)) {
      // A call through a `const execFileAsync = promisify(execFile)`
      // binding — the one lowered util.promisify shape: the interned
      // async-exec helper (Node's promisified execFile behind an
      // already-settled promise).
      {
        const sym = L.resolveValueSymbol(expr.expression);
        if (sym && L.promisifiedExecFile.has(sym)) {
          return L.lowerExecFileAsyncCall(expr, loc);
        }
        // The settled-promise promisified bindings (zlib's deflate/unzip):
        // the synchronous codec behind an already-settled promise.
        const settledFn = sym ? L.promisifiedSettled.get(sym) : undefined;
        if (settledFn !== undefined) {
          return L.lowerPromisifiedSettledCall(expr, settledFn, loc);
        }
        // A call through a `const requestFn = tls ? https.request :
        // http.request` binding (the client-function ternary): the http
        // client lowering with the RUNTIME-secure dial.
        const rf = sym ? httpClientFnBindingOf(L, sym) : undefined;
        if (rf) return lowerHttpClientFnCall(L, expr, rf, loc);
      }
      const bi = L.builtinImportOf(expr.expression);
      if (bi) {
        // The timers spoke: the node:timers module's exports ARE the
        // timer globals (Node re-exports them), so a named/destructured
        // import lands on the same shared lowering. Unknown members fall
        // through to the module-qualified fence below.
        if (bi.module === "timers") {
          const timersServed = lowerTimersMemberCall(L, expr, bi.member, loc);
          if (timersServed) return timersServed;
        }
        // The server-surface spoke (lower-server.ts) owns the net module
        // wholesale — call shapes there are all special-cased (closures,
        // optional middles), so it never rides the param-table path.
        const served = L.lowerNetModuleCall(expr, bi, loc);
        if (served) return served;
        // The dgram spoke (lower-dgram.ts) owns dgram and dns the same way.
        const dgramServed = L.lowerDgramDnsModuleCall(expr, bi, loc);
        if (dgramServed) return dgramServed;
        // The assert spoke (lower-assert.ts) owns node:assert the same way
        // (`import { strictEqual } from "node:assert"` and the destructured
        // require twin land here).
        const assertServed = L.lowerAssertModuleCall(expr, bi, loc);
        if (assertServed) return assertServed;
        // The node:test spoke (lower-test.ts) owns node:test the same way
        // (`import { test, describe } from "node:test"` and the
        // destructured require twin land here).
        const testServed = L.lowerNodeTestModuleCall(expr, bi, loc);
        if (testServed) return testServed;
        // The util spoke (lower-inspect.ts) owns inspect/format —
        // `const { inspect } = require('util')` and the named-import
        // twin land here.
        const utilServed = L.lowerUtilModuleCall(expr, bi, loc);
        if (utilServed) return utilServed;
        // node:util/types' kind tests (isDate, isMap, isSet): the same
        // answers `instanceof Date/Map/Set` gives, off the same tags.
        const utilTypesServed = lowerUtilTypesCall(L, expr, bi, loc);
        if (utilTypesServed) return utilTypesServed;
        // The stream spoke owns finished/pipeline (the callback forms)
        // and getDefaultHighWaterMark the same way.
        const streamServed = lowerStreamModuleCall(L, expr, bi, loc);
        if (streamServed) return streamServed;
        const fsTs = L.lowerFsToUnixTimestampCall(expr, bi, loc);
        if (fsTs) return fsTs;
        // The fs validation-ladder spoke (checked-dynamic lane): misuse
        // of implemented-namespace members throws Node's typed errors
        // instead of meeting the table fence.
        const fsLadder = L.lowerFsLadderCall(expr, bi, loc);
        if (fsLadder) return fsLadder;
        const zlibDyn = L.lowerZlibDynCall(expr, bi, loc);
        if (zlibDyn) return zlibDyn;
        // The crypto introspection statics (getFips and the name lists)
        // bake at the call site — no runtime entry exists to table.
        const cryptoServed = L.lowerCryptoModuleCall(expr, bi, loc);
        if (cryptoServed) return cryptoServed;
        const builtinFn = builtinModuleFnOf(L, bi.module, bi.member);
        if (!builtinFn) {
          // Typed by @types/node (the fallback declarations only declare
          // what lowers, so this form is a type error there), no lowering:
          // the module-qualified member names the gap, and the ALIASED
          // symbol (the @types/node declaration) picks the blame wording.
          // Buffer-bound members (zlib, crypto.randomBytes) carry their
          // specific hint.
          L.noLowering(
            `${bi.module}.${bi.member}`,
            expr,
            builtinFenceHintOf(bi.module, bi.member),
            L.resolveValueSymbol(expr.expression),
          );
        }
        return L.lowerBuiltinModuleCall(expr, bi, builtinFn, loc);
      }
      // The assert module binding called DIRECTLY (`assert(x)` — a default
      // import or the CJS `const assert = require("assert")`): Node's
      // module object IS assert.ok; namespace-import bindings fence inside
      // (ES namespace objects are not callable in Node).
      {
        const direct = L.lowerAssertDirectCall(expr, loc);
        if (direct) return direct;
      }
      // The node:test module binding called DIRECTLY (`test(...)` — a
      // default import or the CJS `const test = require('node:test')`):
      // Node's module object IS the test function.
      {
        const direct = L.lowerTestDirectCall(expr, loc);
        if (direct) return direct;
      }
      // `Symbol(desc?)` — the global Symbol factory (provenance like
      // parseInt: a user function shadowing the name has a different,
      // non-stdlib symbol). A fresh runtime-unique identity per call;
      // the optional description must be a string (Node ToStrings other
      // values — no static lowering, fenced with the honest hint).
      // `new Symbol()` throws in Node and is a checker error — the
      // generic new fence keeps it.
      if (
        expr.expression.text === "Symbol" &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        if (expr.arguments.length > 1) {
          L.noLowering(`Symbol with ${expr.arguments.length} arguments`, expr);
        }
        const argNode = expr.arguments[0];
        // A literal `undefined` argument IS the no-description form
        // (Symbol(undefined).description is undefined, like Symbol()).
        if (
          !argNode ||
          (ts.isIdentifier(argNode) && argNode.text === "undefined")
        ) {
          return { kind: "libCall", fn: "sym.newAnon", args: [], type: SYMBOL_T, loc, symSite: `${expr.getSourceFile().fileName}:${expr.getStart()}` };
        }
        const desc = L.lowerExpr(argNode);
        if (desc.type.kind !== "string") {
          L.noLowering(
            `Symbol with a '${L.fmt(desc.type)}' description`,
            argNode,
            "only string descriptions lower (Node would ToString the value — convert it explicitly)",
          );
        }
        return { kind: "libCall", fn: "sym.new", args: [desc], type: SYMBOL_T, loc, symSite: `${expr.getSourceFile().fileName}:${expr.getStart()}` };
      }
      // STATIC parseInt/parseFloat/isNaN/isFinite (num.parseInt /
      // num.parseFloat / num.isNaN / number.isFinite — scr_string.c,
      // scr_lib.c; ECMA-exact, Node is the oracle). Provenance like the
      // island globals: a user function shadowing the name has a
      // different, non-stdlib symbol. parseInt's omitted radix completes
      // to 0 — the spec's "undefined" (base 10 with the 0x hex escape);
      // parseFloat lowers the STRING form only (Node would ToString other
      // values — no static story); isNaN/isFinite's arguments are
      // checker-pinned (or checked) to number, where the global's ToNumber
      // coercion is the identity and the tests are Number.isNaN /
      // Number.isFinite exactly (ms's `isFinite(val)` guard).
      // The hidden NaN-marked-undefined producer (scr_runtime.h): `__scrNumUndef()`
      // answers undefined in a number-typed slot, which is what Node's
      // `undefined` is there. A reserved name, so no declaration is consulted;
      // the corpus declares the same name in TypeScript so Node runs it too.
      if (ts.isIdentifier(expr.expression) && expr.expression.text === "__scrNumUndef") {
        if (expr.arguments.length !== 0) L.noLowering("__scrNumUndef with arguments", expr);
        return { kind: "libCall", fn: "num.undef", args: [], type: F64, loc };
      }
      // The `super(x)` of `class C extends String | Number | Boolean` (the primitive-subclass rewrite): `this` becomes the wrapper
      // object, its primitive ToString(x) / ToNumber(x) / ToBoolean(x). Reserved names; the desugar is their only author.
      {
        const primSuper = ["__scrSuperString", "__scrSuperNumber", "__scrSuperBoolean"].indexOf(expr.expression.text);
        if (primSuper >= 0 && !L.dynamic) {
          if (expr.arguments.length < 1 || expr.arguments.length > 2) L.noLowering(`${expr.expression.text} with ${expr.arguments.length} arguments`, expr);
          const toDynArg = (e: ts.Expression): IrExpr => {
            const v = L.lowerExpr(e);
            const d: IrExpr | null =
              v.type.kind === "dyn" ? v
              : canConvertToDyn(v.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)) ? L.coerceToExpected(v, DYN)
              : null;
            if (d === null || d.type.kind !== "dyn") L.badType(e, L.typeOf(e));
            return d;
          };
          const selfD = toDynArg(expr.arguments[0]!);
          const argD = expr.arguments.length === 2 ? toDynArg(expr.arguments[1]!) : selfD;
          return {
            kind: "libCall",
            fn: "dyn.primInit",
            args: [selfD, argD, { kind: "numLit", value: primSuper + (expr.arguments.length === 1 ? 4 : 0), type: F64, loc }],
            type: DYN,
            loc,
          };
        }
      }
      if (
        (expr.expression.text === "parseInt" || expr.expression.text === "isNaN") &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        const name = expr.expression.text;
        const maxArgs = name === "parseInt" ? 2 : 1;
        if (expr.arguments.length < 1 || expr.arguments.length > maxArgs) {
          L.noLowering(
            `${name} with ${expr.arguments.length} argument${expr.arguments.length === 1 ? "" : "s"}`,
            expr,
          );
        }
        if (name === "isNaN") {
          // A checked-dynamic argument (an untyped parameter): the global's own
          // first step IS ToNumber, the same conversion Number(x) runs.
          const probedArg = probeLower(L, expr.arguments[0]!);
          if (
            probedArg?.type.kind === "dyn" &&
            (isJsSourceFile(expr.getSourceFile()) || !L.anyOrigin(expr.arguments[0]!))
          ) {
            const asNum: IrExpr = { kind: "libCall", fn: "dyn.toNumber", args: [L.lowerExpr(expr.arguments[0]!)], type: F64, loc };
            return { kind: "libCall", fn: "num.isNaN", args: [asNum], type: BOOL, loc };
          }
          // A UNION argument (a JSDoc `{String|Number}` parameter): ToNumber over the boxed value, the same step as the dyn arm.
          if (probedArg?.type.kind === "union" && canConvertToDyn(probedArg.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
            const boxed = L.coerceToExpected(L.lowerExpr(expr.arguments[0]!), DYN);
            const asNum: IrExpr = { kind: "libCall", fn: "dyn.toNumber", args: [boxed], type: F64, loc };
            return { kind: "libCall", fn: "num.isNaN", args: [asNum], type: BOOL, loc };
          }
          const x = L.lowerExprExpecting(expr.arguments[0]!, F64);
          return { kind: "libCall", fn: "num.isNaN", args: [x], type: BOOL, loc };
        }
        // A checked-dynamic argument (an untyped parameter, pg's `parseInt(val('port', config), 10)` with a numeric port): the
        // global's first step IS ToString(string) (ECMA 19.2.5), which dyn.toStringCoerce runs over any dyn value.
        const probedStr = probeLower(L, expr.arguments[0]!);
        const s: IrExpr =
          probedStr?.type.kind === "dyn"
            ? { kind: "libCall", fn: "dyn.toStringCoerce", args: [L.lowerExpr(expr.arguments[0]!)], type: STRING, loc }
            : L.lowerExprExpecting(expr.arguments[0]!, STRING);
        const radix: IrExpr = expr.arguments[1]
          ? L.lowerExprExpecting(expr.arguments[1], F64)
          : { kind: "numLit", value: 0, type: F64, loc };
        return { kind: "libCall", fn: "num.parseInt", args: [s, radix], type: F64, loc };
      }
      // STATIC parseFloat/isFinite over exactly-typed arguments —
      // parseInt's siblings (num.parseFloat is ECMA 19.2.4's decimal-
      // literal prefix parse in scr_string.c; a number-typed isFinite IS
      // Number.isFinite — the global's ToNumber coercion is the identity
      // there, ms's `isFinite(val)` guard). Other argument types fall
      // through to today's island path (--dynamic) or its SC2012 fence:
      // the ToNumber/ToString coercions on arbitrary values stay engine
      // territory. The probe never emits — lowering is IR construction.
      if (
        (expr.expression.text === "parseFloat" || expr.expression.text === "isFinite") &&
        expr.arguments.length === 1 &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        const name = expr.expression.text;
        const probed = probeLower(L, expr.arguments[0]!);
        if (name === "parseFloat" && probed?.type.kind === "string") {
          return { kind: "libCall", fn: "num.parseFloat", args: [probed], type: F64, loc };
        }
        // A checked-dynamic argument (an untyped parameter): the spec's first
        // step IS ToString (String() semantics), then the same decimal-prefix parse.
        if (name === "parseFloat" && probed?.type.kind === "dyn") {
          const d = L.lowerExpr(expr.arguments[0]!);
          const asText: IrExpr = { kind: "toString", operand: d, type: STRING, loc };
          return { kind: "libCall", fn: "num.parseFloat", args: [asText], type: F64, loc };
        }
        if (name === "isFinite" && probed?.type.kind === "f64") {
          return { kind: "libCall", fn: "number.isFinite", args: [probed], type: BOOL, loc };
        }
        // A checked-dynamic argument: ToNumber first (the global coerces, unlike
        // Number.isFinite), then the finite test; reference kinds keep the loud
        // dynCheck throw dyn.toNumber documents.
        if (
          name === "isFinite" &&
          probed?.type.kind === "dyn" &&
          (isJsSourceFile(expr.getSourceFile()) || !L.anyOrigin(expr.arguments[0]!))
        ) {
          const asNum: IrExpr = { kind: "libCall", fn: "dyn.toNumber", args: [L.lowerExpr(expr.arguments[0]!)], type: F64, loc };
          return { kind: "libCall", fn: "number.isFinite", args: [asNum], type: BOOL, loc };
        }
        // A UNION argument (ms's `{String|Number} val` guard): ToNumber over the boxed value, then the finite test.
        if (
          name === "isFinite" && probed?.type.kind === "union" &&
          canConvertToDyn(probed.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
        ) {
          const boxed = L.coerceToExpected(L.lowerExpr(expr.arguments[0]!), DYN);
          const asNum: IrExpr = { kind: "libCall", fn: "dyn.toNumber", args: [boxed], type: F64, loc };
          return { kind: "libCall", fn: "number.isFinite", args: [asNum], type: BOOL, loc };
        }
      }
      // The Annex B escape / unescape over a string (str.escape / str.unescape,
      // scr_string.c): UTF-16 units, A-Za-z0-9@*_+-./ kept, %XX / %uXXXX
      // otherwise. Total.
      if (
        (expr.expression.text === "escape" || expr.expression.text === "unescape") &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        const name = expr.expression.text;
        if (expr.arguments.length !== 1) {
          L.noLowering(
            `${name} with ${expr.arguments.length} argument${expr.arguments.length === 1 ? "" : "s"}`,
            expr,
          );
        }
        const argNode = expr.arguments[0]!;
        const s = L.ensureString(L.lowerExpr(argNode), argNode);
        return { kind: "libCall", fn: name === "escape" ? "str.escape" : "str.unescape", args: [s], type: STRING, loc: locOf(expr) };
      }
      // STATIC encodeURIComponent/encodeURI/decodeURIComponent
      // (str.encodeUriComponent / str.encodeUri / str.decodeUriComponent —
      // scr_string.c; ECMA-exact over the runtime's UTF-8 strings, Node
      // is the oracle). Provenance like parseInt: a user function
      // shadowing the name has a different, non-stdlib symbol. The
      // ENCODERS accept string | number | boolean — the spec ToStrings
      // first, which ensureString reproduces exactly for these types;
      // they are total (the spec's URIError is the unpaired surrogate,
      // which cannot exist in well-formed UTF-8). decode THROWS the
      // spec's URIError ("URI malformed") catchably and keeps the
      // string-only argument rule.
      if (
        (expr.expression.text === "encodeURIComponent" ||
          expr.expression.text === "encodeURI" ||
          expr.expression.text === "decodeURIComponent" ||
          expr.expression.text === "decodeURI") &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        const name = expr.expression.text;
        if (expr.arguments.length !== 1) {
          L.noLowering(
            `${name} with ${expr.arguments.length} argument${expr.arguments.length === 1 ? "" : "s"}`,
            expr,
          );
        }
        const loc = locOf(expr);
        const argNode = expr.arguments[0]!;
        if (name === "decodeURIComponent" || name === "decodeURI") {
          const d = L.lowerExpr(argNode);
          if (d.type.kind !== "string") {
            L.noLowering(
              `${name} with a '${L.fmt(d.type)}' argument`,
              argNode,
              "only string arguments lower (Node would ToString the value — convert it explicitly)",
            );
          }
          return { kind: "libCall", fn: name === "decodeURI" ? "str.decodeUri" : "str.decodeUriComponent", args: [d], type: STRING, loc };
        }
        const s = L.ensureString(L.lowerExpr(argNode), argNode);
        return {
          kind: "libCall",
          fn: name === "encodeURIComponent" ? "str.encodeUriComponent" : "str.encodeUri",
          args: [s],
          type: STRING,
          loc,
        };
      }
      // STATIC atob/btoa (str.atob / str.btoa — scr_string.c; WHATWG
      // forgiving-base64, Node is the oracle). The argument crosses as a
      // dyn value: WebIDL ToString runs in the runtime over the dyn kind
      // (Node's atob(null) decodes "null"), a malformed input throws the
      // catchable DOMException InvalidCharacterError, and the
      // zero-argument call throws Node's TypeError [ERR_MISSING_ARGS].
      // Provenance like parseInt: a shadowing user function has a
      // different, non-stdlib symbol.
      if (
        (expr.expression.text === "atob" || expr.expression.text === "btoa") &&
        L.isStdlibSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
      ) {
        const name = expr.expression.text;
        if (expr.arguments.length === 0) {
          return { kind: "libCall", fn: "str.b64Missing", args: [], type: STRING, loc };
        }
        if (expr.arguments.length > 1) {
          L.noLowering(`${name} with ${expr.arguments.length} arguments`, expr);
        }
        const argNode = expr.arguments[0]!;
        const v = L.lowerExpr(argNode);
        let data: IrExpr;
        if (v.type.kind === "dyn") {
          data = v;
        } else if (v.kind === "unitLit" || (v.type.kind !== "jsval" && L.dynConvertible(v.type))) {
          data = { kind: "dynFrom", value: v, type: DYN, loc };
        } else {
          L.noLowering(
            `${name} with a '${L.fmt(v.type)}' argument`,
            argNode,
            "string-convertible arguments lower (Node ToStrings the value — convert it explicitly)",
          );
        }
        return {
          kind: "libCall",
          fn: name === "atob" ? "str.atob" : "str.btoa",
          args: [data],
          type: STRING,
          loc,
        };
      }
      // Island-backed globals (parseFloat, isFinite): the engine's own
      // global function executes — callFn(globalGet(name)) — and the
      // result exits to the declared static type. A user function
      // shadowing the name has a different, non-stdlib symbol.
      const islFn = L.islandGlobalFnOf(expr.expression);
      if (islFn && expr.arguments.length !== islFn.args.length) {
        const name = expr.expression.text;
        L.noLowering(
          `${name} with ${expr.arguments.length} argument${expr.arguments.length === 1 ? "" : "s"}`,
          expr,
        );
      }
      if (islFn && expr.arguments.length === islFn.args.length) {
        L.requireDynamicApi(`'${expr.expression.text}'`, expr);
        const callee: IrExpr = {
          kind: "jsOp", op: "globalGet", name: expr.expression.text, args: [], type: JSVAL, loc,
        };
        const args = expr.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
        const result: IrExpr = {
          kind: "jsOp", op: "callFn", args: [callee, ...args], type: JSVAL, loc,
        };
        return { kind: "jsExit", value: result, type: islFn.ret, loc };
      }
    }

    // A TYPE-GUARD call on a catch binding (`isErrnoException(err)` —
    // `(x: unknown) => x is T` with a single-return body): the caught
    // snapshot cannot cross a call boundary (KEEP NARROW), so the
    // predicate's return expression inlines HERE with the parameter bound
    // to the caught local — every caught lowering (instanceof, `in`,
    // typeof tests) applies inside it, tsc's call-site narrowing types
    // the guarded branch, and a body construct with no caught lowering
    // fences per site at its own location.
    // A call through a call-only `const f = String.fromCharCode` alias (lower-builtins.ts):
    // the call lowers as the member's own call, the binding having no value.
    if (ts.isIdentifier(expr.expression)) {
      const aliasAccess = stringFromCharCodeCallAliasOf(L, expr.expression);
      if (aliasAccess !== null) {
        const lowered = L.lowerStringStaticCall(expr, aliasAccess);
        if (lowered !== null) return lowered;
      }
    }
    if (ts.isIdentifier(expr.expression) && expr.arguments.length === 1) {
      const caughtArg = L.caughtLocalOf(expr.arguments[0]!);
      if (caughtArg) {
        const inlined = lowerCaughtPredicateCall(L, expr, caughtArg);
        if (inlined) return inlined;
      }
    }

    // A MIXIN call in value position (`const Thing1 = Tagged(Derived)`,
    // an argument, a log): the value is the per-call-site instantiation's
    // immortal class object — everything downstream (construction,
    // statics, extends, instanceof, identity) rides the classval
    // machinery unchanged (lower-mixins.ts). Non-mixin callees fall
    // through untouched; a recognized mixin with an unsupported argument
    // or position fences by name inside.
    if (ts.isIdentifier(expr.expression)) {
      const mixinInfo = L.mixinCallClassInfoOf(expr);
      if (mixinInfo) return L.classValueRef(mixinInfo, expr);
    }

    // Direct call of a top-level declared function: the fast path (no
    // closure object, plain C call). Generic functions route through
    // monomorphization (the call targets a per-instantiation instance).
    if (ts.isIdentifier(expr.expression) && !L.isSelfReference(expr.expression)) {
      // A JS spread argument the compile-time completion cannot take (a
      // fixed position, a dynamic rest slot) sends the call down the
      // VALUE path — the runtime-arity lane (lowerSpreadArgsCall) boxes
      // the declaration's value and applies through a runtime-built
      // argument list. Typed .ts spreads keep completeArgs' rest packing.
      const jsSpreadArgs =
        expr.arguments.some((a) => ts.isSpreadElement(a)) && isJsSourceFile(expr.getSourceFile());
      if (L.isTopLevelFnSymbol(expr.expression) && !L.peekLocal(expr.expression)) {
        // `import g = N.f; g()` — the alias's own source-order guards
        // (a no-op for every non-import= binding).
        fenceEarlyAliasUse(L, expr.expression, expr);
        const generic = L.genericFnOf(expr.expression);
        // An implicit-any JS function spread-forwarded into: per-site
        // monomorphization has no slot for a runtime-length argument
        // list — the value path's boxed thunk delivers JS arity instead.
        if (generic && !(jsSpreadArgs && generic.implicitParams)) return L.lowerGenericCall(expr, generic);
        const sig = generic ? null : L.fnSigOf(expr.expression);
        if (sig && !(jsSpreadArgs && spreadNeedsRuntimeArity(sig.params, expr.arguments))) {
          L.noteEdge(sig.name);
          const args = L.completeArgs(expr.arguments, sig.params, loc, expr);
          return reconcileOverloadReturn(L, expr, { kind: "call", callee: sig.name, args, type: sig.returnType, loc });
        }
        // An ambient `declare function` nothing defines: Node evaluates
        // the callee first and throws ReferenceError before any argument
        // runs — undefRead reproduces it exactly (the ambient-namespace
        // callee stance; arguments never lower, Node never evaluates
        // them). The result type is what the use site sees; a VOID,
        // unmappable, or unregistered-class result takes the F64 dummy
        // (the read always throws first, so the dummy is never observed).
        if (ambientUndefinedFnSymbolOf(L, expr.expression)) {
          const mapped = L.mapTypeOf(L.typeOf(expr));
          const t =
            mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped) ? mapped : F64;
          return nsUndefRead(L, expr.expression.text, expr, t);
        }
      }
      // Calls through a generic function value BINDING (`const f = <T>(x:
      // T) => x; f(1)`): the binding provably holds its initializer
      // forever (never-reassigned — bindingGenericFnInfoOf's fences), so
      // the call monomorphizes against it exactly like a generic function
      // declaration and the binding is never read. Symbol identity does
      // the discrimination — a shadowing local has its own symbol, and
      // registered bindings never declare locals or globals. Implicit-any
      // JS bindings spread-forwarded into skip to the value path (the
      // runtime-arity lane), like the declaration form above.
      {
        const generic = L.genericFnOf(expr.expression);
        if (generic && !(jsSpreadArgs && generic.implicitParams)) return L.lowerGenericCall(expr, generic);
      }
    }
    // Expando member calls (`example.isFoo('test')` after `example.isFoo
    // = fn`): read the member's global and call through the value —
    // lower-expando.ts owns the member storage.
    if (
      (ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)) &&
      !expr.expression.questionDotToken
    ) {
      const callee = expandoMemberRead(L, expr.expression);
      if (callee) {
        if (callee.type.kind !== "func") L.badType(expr.expression, L.typeOf(expr.expression));
        const params = callee.type.params;
        const args = expr.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
        for (let i = args.length; i < params.length; i++) {
          const absent = omittedArgFor(L, params[i]!, loc);
          if (!absent) {
            L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
          }
          args.push(absent);
        }
        return { kind: "callValue", callee, args, type: callee.type.ret, loc };
      }
    }
    // Namespace-qualified calls (`N.f(1)`, `A.B.g()`, calls through
    // import= alias chains): the member resolves like a bare identifier —
    // the direct path when a signature exists (generic instantiation
    // included), the ordinary call-through-value otherwise. Guarded by the
    // namespace source-order fences (lower-namespaces.ts).
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      !expr.expression.questionDotToken &&
      ts.isIdentifier(expr.expression.name)
    ) {
      const nsMember = nsMemberIdentOf(L, expr.expression);
      if (nsMember) {
        // A builtin RE-EXPORT FACADE member (`import * as assert from
        // "./facade.js"` over `export { ok } from "node:assert"` —
        // a universal re-export facade): builtinMemberOf's alias chase
        // resolves the builtin module/member, and the spokes own the call
        // exactly as a direct builtin import. Ordinary user-module
        // members answer null there and resolve below.
        const facadeServed = L.lowerNamespaceBuiltinCall(expr, expr.expression);
        if (facadeServed) return facadeServed;
        const memberSym = L.checker.getSymbolAtLocation(nsMember);
        if (memberSym) fenceEarlyNsMemberRef(L, expr.expression, memberSym);
        const generic = L.genericFnOf(nsMember);
        if (generic) return L.lowerGenericCall(expr, generic);
        const sig = L.fnSigOf(nsMember);
        if (sig) {
          L.noteEdge(sig.name);
          const args = L.completeArgs(expr.arguments, sig.params, loc, expr);
          return reconcileOverloadReturn(L, expr, { kind: "call", callee: sig.name, args, type: sig.returnType, loc });
        }
        let callee = L.lowerExpr(nsMember);
        if (callee.type.kind === "record") callee = L.hybridCallUnwrap(callee);
        if (callee.type.kind !== "func") L.badType(expr.expression, L.typeOf(expr.expression));
        const params = callee.type.params;
        const args = expr.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
        for (let i = args.length; i < params.length; i++) {
          const absent = omittedArgFor(L, params[i]!, loc);
          if (!absent) {
            L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
          }
          args.push(absent);
        }
        return { kind: "callValue", callee, args, type: callee.type.ret, loc };
      }
      // An AMBIENT namespace callee (`M.f()` where only `declare
      // namespace M` exists): Node evaluates the callee first and throws
      // ReferenceError before any argument runs — undefRead reproduces it
      // exactly (arguments never lower; Node never evaluates them).
      const ambientRoot = ambientNsRootOf(L, expr.expression.expression);
      if (ambientRoot !== null) {
        // The result type is what the use site sees; a VOID, unmappable,
        // or unregistered-class result takes the F64 dummy (the read
        // always throws first, so the dummy is never observed — tsc keeps
        // void results out of value positions).
        const mapped = L.mapTypeOf(L.typeOf(expr));
        const t =
          mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped) ? mapped : F64;
        return nsUndefRead(L, ambientRoot.text, expr, t);
      }
    }
    // CommonJS namespace member calls (`lib.double(5)` where lib is
    // `const lib = require("./lib.js")`): the export table is alias
    // plumbing, so the member call IS a call of the exporter's declaration
    // — the direct path when a signature exists (generic instantiation
    // included), the ordinary call-through-value otherwise (func-typed
    // export globals).
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      !expr.expression.questionDotToken &&
      (L.cjsLocalModuleBindingOf(expr.expression.expression) || L.cjsWholeClassRequireDepOf(expr.expression.expression) !== null ||
        L.cjsSingleValueMemberOf(expr.expression.expression, expr.expression.name.text)) &&
      !L.cjsUnexportedMemberOfBinding(expr.expression.expression, expr.expression.name.text)
    ) {
      // A binding whose dep is a class-expression WHOLE export
      // (`module.exports = class {…}`): `C.describe()` is a STATIC call
      // on that class — the static machinery answers before the member
      // delegation below resolves `describe` as a bare name (which no
      // binding form supports).
      const wholeDep = L.cjsWholeClassRequireDepOf(expr.expression.expression);
      const viaStatic = wholeDep !== null && L.cjsModuleExportSymbol(wholeDep, expr.expression.name.text) !== undefined
        ? null
        : lowerStaticMethodCall(L, expr, expr.expression);
      if (viaStatic) return viaStatic;
      const nameId = expr.expression.name;
      if (!ts.isIdentifier(nameId)) {
        L.unsupported("SC1090", nameId, "private-named module members");
      }
      // An expando member of a single-value export (`module.exports = f; module.exports.g = g`) is the exporter's function `g`.
        const memberTarget = L.cjsSingleValueMemberTarget(expr.expression.expression, nameId.text) ?? nameId;
        const generic = L.genericFnOf(memberTarget);
      if (generic) return L.lowerGenericCall(expr, generic);
      const sig = L.fnSigOf(memberTarget);
      if (sig) {
        L.noteEdge(sig.name);
        const args = L.completeArgs(expr.arguments, sig.params, loc, expr);
        return reconcileOverloadReturn(L, expr, { kind: "call", callee: sig.name, args, type: sig.returnType, loc });
      }
      let callee = L.lowerExpr(nameId);
      if (callee.type.kind === "record") callee = L.hybridCallUnwrap(callee);
      if (callee.type.kind !== "func") L.badType(expr.expression, L.typeOf(expr.expression));
      const params = callee.type.params;
      const args = expr.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
      for (let i = args.length; i < params.length; i++) {
        const absent = omittedArgFor(L, params[i]!, loc);
        if (!absent) {
          L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
        }
        args.push(absent);
      }
      return { kind: "callValue", callee, args, type: callee.type.ret, loc };
    }
    if (ts.isPropertyAccessExpression(expr.expression)) {
      const intrinsic =
        // Builtin namespace imports first (`fs.readFileSync(...)` where fs
        // is `import * as fs from "node:fs"`): the same tables and fences
        // as named builtin imports — before anything below tries to lower
        // the namespace object itself as a receiver.
        L.lowerNamespaceBuiltinCall(expr, expr.expression) ??
        // The node:perf_hooks spoke: performance.now() and its
        // .bind(performance) function value over the runtime's
        // process-start-anchored monotonic clock.
        lowerPerfHooksCall(L, expr, expr.expression) ??
        // The composed crypto pattern (randomBytes(n).toString(enc))
        // — its receiver is a Buffer-typed CALL no other lowering claims.
        L.lowerCryptoComposedCall(expr, expr.expression) ??
        L.lowerProcessMethodCall(expr, expr.expression) ??
        L.lowerJsonMethodCall(expr, expr.expression) ??
        // Reflect.apply of a builtin rest-parameter fn (fixtures.js's
        // fixturesPath idiom) — before the stdlib member fence claims it.
        lowerReflectApplyCall(L, expr, expr.expression) ??
        // Reflect.construct(F, args[, F]) over a checked-dynamic target: the
        // runtime's [[Construct]] with Node's TypeErrors; any other newTarget
        // refuses at build time.
        lowerReflectConstructCall(L, expr, expr.expression) ??
        // `String.fromCharCode.apply(String, codes)` — the ES5 spelling of
        // the whole-array call lowerStringStaticCall already lowers under
        // its spread form. Here, beside Reflect.apply and for the same
        // reason: the Function.prototype.apply fence below would claim it
        // first (`fromCharCode`'s type carries call signatures), and that
        // fence's advice — "spell the call directly" — is a spelling this
        // one already knows.
        lowerStringFromCharCodeApply(L, expr, expr.expression) ??
        // `util.format.apply(util, arguments)` -- generate-function's `line`: the
        // argument list is a RUNTIME fact, which the runtime formatter answers.
        lowerUtilFormatApply(L, expr, expr.expression) ??
        L.lowerNumberStaticCall(expr, expr.expression) ??
        L.lowerDateCall(expr, expr.expression) ??
        L.lowerTextCodecCall(expr, expr.expression) ??
        L.lowerStringStaticCall(expr, expr.expression) ??
        L.lowerStringLastIndexOfCall(expr, expr.expression) ??
        L.lowerStringReplaceStrCall(expr, expr.expression) ??
        lowerErrorCaptureStackTraceCall(L, expr, expr.expression) ??
        L.lowerPromiseMethodCall(expr, expr.expression) ??
        // Homogeneous promise-tuple literals claim BEFORE the static path
        // (whose array bound would fence them); Promise.reject follows it
        // (the static path leaves resolve/reject for the member fence).
        lowerPromiseAllTupleCall(L, expr, expr.expression) ??
        L.lowerPromiseStaticCall(expr, expr.expression) ??
        lowerPromiseRejectCall(L, expr, expr.expression) ??
        // Before the island path: regex-argument replace/replaceAll/split
        // lower STATICALLY; only the string-pattern overloads are island.
        L.lowerRegexMethodCall(expr, expr.expression) ??
        // controller.abort(reason?) and the signal's two listener
        // methods. Position among the handle paths is arbitrary — the
        // receiver kind discriminates.
        lowerAbortMethodCall(L, expr, expr.expression) ??
        // ev.preventDefault() / stopImmediatePropagation() / composedPath() / initEvent().
        lowerEventMethodCall(L, expr, expr.expression) ??
        // response.text()/json()/arrayBuffer()/bytes() and headers.get/has.
        lowerFetchMethodCall(L, expr, expr.expression) ??
        L.lowerUrlMethodCall(expr, expr.expression) ??
        // Members off a Date VALUE -- getTime/valueOf/toISOString and the
        // seven getUTC* reads. AFTER L.lowerDateCall above, which claims
        // the COMPOSED new Date(x).member() forms before the receiver
        // lowers and must keep claiming them.
        lowerDateMethodCall(L, expr, expr.expression) ??
        L.lowerSearchParamsMethodCall(expr, expr.expression) ??
        L.lowerStatsMethodCall(expr, expr.expression) ??
        L.lowerFileHandleMethodCall(expr, expr.expression) ??
        L.lowerChildMethodCall(expr, expr.expression) ??
        // Piped child-output stream receivers — on/once("data" | "end").
        lowerChildStreamMethodCall(L, expr, expr.expression) ??
        // First-class process-stream receivers — write(data).
        lowerProcStreamMethodCall(L, expr, expr.expression) ??
        // FSWatcher receivers — close() (fs.watch's handle).
        lowerWatcherMethodCall(L, expr, expr.expression) ??
        // better-sqlite3 Database / Statement receivers. The ONE npm
        // package the static lane serves itself — see lower-sqlite.ts.
        lowerSqliteMethodCall(L, expr, expr.expression) ??
        // Atomics.wait — the synchronous-sleep idiom (no threads exist,
        // so the compare-then-sleep lowering IS the spec's behavior).
        L.lowerAtomicsCall(expr, expr.expression) ??
        // StringDecoder receivers — BEFORE the record method paths (the
        // decoder maps to its one-field pending record).
        L.lowerStringDecoderMethodCall(expr, expr.expression) ??
        // Dirent receivers — same story: the type probes read the record's
        // hidden %dtype field.
        lowerDirentMethodCall(L, expr, expr.expression) ??
        // readline Interface receivers — BEFORE the Timeout path (both
        // map to f64 handles; the checker symbol discriminates).
        L.lowerReadlineMethodCall(expr, expr.expression) ??
        // diagnostics_channel Channel receivers — the same f64-handle
        // story (publish/subscribe/unsubscribe).
        L.lowerDcChannelMethodCall(expr, expr.expression) ??
        // AsyncLocalStorage receivers — run/getStore/exit/enterWith over
        // the f64 store handle.
        L.lowerAlsMethodCall(expr, expr.expression) ??
        // TracingChannel receivers — subscribe/unsubscribe/traceSync/
        // traceCallback over the f64 tracing handle.
        L.lowerDcTracingChannelMethodCall(expr, expr.expression) ??
        L.lowerServerMethodCall(expr, expr.expression) ??
        L.lowerDgramMethodCall(expr, expr.expression) ??
        lowerDnsResolverMethodCall(L, expr, expr.expression) ??
        // RTCPeerConnection / RTCDataChannel receivers.
        lowerWrtcMethodCall(L, expr, expr.expression) ??
        // node:test — skip/todo/only twins on named import bindings, the
        // TestContext surface (t.test/t.skip/t.diagnostic), t.assert.*.
        L.lowerTestMethodCall(expr, expr.expression) ??
        L.lowerTimeoutMethodCall(expr, expr.expression) ??
        L.lowerStringMethodCall(expr, expr.expression) ??
        // Typed-array/Buffer receivers and the Buffer statics — before the
        // island path (bytes never cross the boundary).
        L.lowerBytesMethodCall(expr, expr.expression) ??
        L.lowerBufferStaticCall(expr, expr.expression) ??
        // `Uint8Array.from(x)` over a same-kind typed array or a number[]
        // — the copy `new Uint8Array(x)` already builds.
        lowerBytesStaticFromCall(L, expr, expr.expression) ??
        // URL.revokeObjectURL's zero-argument contract (the one-argument
        // form keeps the fence — createObjectURL does too).
        lowerUrlStaticCall(L, expr, expr.expression) ??
        // Readable.from — the stream classes' one static (before the
        // stdlib chokepoint claims the member).
        lowerStreamStaticCall(L, expr, expr.expression) ??
        // Radix-free n.toString() is the STATIC number formatter (identical
        // to `${n}` / String(n)); the explicit-radix form stays island.
        lowerNumberToStringCall(L, expr, expr.expression) ??
        // Union receivers whose every arm has a text — the ngrok
        // `(chunk: Buffer | string) => chunk.toString()` idiom.
        lowerUnionToStringCall(L, expr, expr.expression) ??
        // Array.prototype.toString IS join(",") — the same intrinsic
        // `${arr}` / String(arr) already lower to. Before the default
        // fold, which would otherwise claim a TUPLE (a record shape) and
        // answer "[object Object]" where Node prints its elements.
        lowerArrayToStringCall(L, expr, expr.expression) ??
        // Object.prototype.toString's default answer on records and
        // override-free program classes — "[object Object]", folded.
        lowerDefaultToStringCall(L, expr, expr.expression) ??
        // The remaining primitive prototype statics — toExponential(),
        // both toFixed() forms, hasOwnProperty over literal keys. Before
        // the island path. Optional-chain spellings first enter the chain
        // machinery above, then re-enter here with a narrowed chainRecv.
        lowerPrimitiveProtoCall(L, expr, expr.expression.expression,
          expr.expression.name.text, L.checker.getSymbolAtLocation(expr.expression.name)) ??
        // hasOwnProperty on a program class CONSTRUCTOR — own statics are
        // compile-time-known, so a literal key folds to a constant.
        lowerClassHasOwnPropertyCall(L, expr, expr.expression) ??
        lowerInstanceHasOwnPropertyCall(L, expr, expr.expression) ??
        L.lowerIslandMethodCall(expr, expr.expression) ??
        // Dyn receivers (JSON.parse-derived `unknown`/`any` values) —
        // validated-extract, then the static machinery. After the island
        // path (jsval receivers belong there), before the fences.
        lowerDynReceiverMethodCall(L, expr, expr.expression) ??
        // Narrowing filters (inferred predicates, filter(Boolean)) claim
        // their calls before the generic array HOF path types the result
        // by the receiver's own element.
        L.lowerFilterNarrowCall(expr, expr.expression) ??
        lowerArrayIsArrayCall(L, expr, expr.expression) ??
        // The sibling runtime kind test: `ArrayBuffer.isView(u)`, the third
        // line of the same payload-normalising dispatch isArray heads.
        lowerArrayBufferIsViewCall(L, expr, expr.expression) ??
        lowerSymbolStaticCall(L, expr, expr.expression) ??
        lowerSymbolMethodCall(L, expr, expr.expression) ??
        lowerRegExpStaticCall(L, expr, expr.expression) ??
        // The composed en-US Intl.NumberFormat form — before the member
        // fences (the receiver's Intl.NumberFormat type has no mapping).
        lowerIntlNumberFormatCall(L, expr, expr.expression) ??
        lowerIntlCollatorCompareCall(L, expr, expr.expression) ??
        lowerIntlDateTimeFormatCall(L, expr, expr.expression) ??
        lowerGroupByStaticCall(L, expr, expr.expression) ??
        // Iterator-helper chains rooted at arr.values() — before the
        // array method paths (the terminal names collide with array
        // methods, but only iterator-typed receivers reach this).
        lowerIteratorHelperCall(L, expr, expr.expression) ??
        lowerIteratorStaticFence(L, expr, expr.expression) ??
        lowerObjectStaticCall(L, expr, expr.expression) ??
        lowerArrayProtoBorrowedCall(L, expr, expr.expression) ??
        lowerMathMinMaxBorrowedCall(L, expr, expr.expression) ??
        lowerObjectFromEntriesCall(L, expr, expr.expression) ??
        lowerArrayFromCall(L, expr, expr.expression) ??
        L.lowerArrayMethodCall(expr, expr.expression) ??
        // Read-only array methods (slice/map) on TUPLE receivers — the
        // positions snapshot into a fresh array (the for-of stance).
        lowerTupleReadMethodCall(L, expr, expr.expression) ??
        lowerGenMethodCall(L, expr, expr.expression) ??
        L.lowerMapMethodCall(expr, expr.expression) ??
        L.lowerSetMethodCall(expr, expr.expression) ??
        // Static method calls — on the class name directly (`C.make()`)
        // or through a class VALUE (devirtualized; shadowing fences).
        lowerStaticMethodCall(L, expr, expr.expression) ??
        lowerNullableObjectMethodCall(L, expr, expr.expression) ??
        L.lowerObjectMethodCall(expr, expr.expression) ??
        L.lowerRecordFieldCall(expr, expr.expression) ??
        // Object-literal GENERIC methods (excluded from record shapes) —
        // monomorphized against the defining literal's declaration.
        // Unguarded `.call`/`.apply` on `F | undefined` (see the helper): before the generic
        // member lookup below, which finds no `call` member on a union that has an undefined arm.
        lowerNullableFnCallApply(L, expr, expr.expression) ??
        lowerObjLitGenericMethodCall(L, expr, expr.expression);
      if (intrinsic) return intrinsic;
      // A method call rooted at an initializer-less ambient `declare
      // const/var` whose declared type has no mapping: Node throws the
      // catchable ReferenceError at the ROOT read before the member, the
      // arguments, or the call — the whole call lowers to that throw,
      // typed by the use site (or its context; never observed).
      // `key.export({ format: "jwk" })` (the DER form first: it needs no
      // mapped record). Node fills exactly kty/crv/x for these curves, plus d on a
      // private key; the mapped JsonWebKey shape (types.ts) is that set, and
      // `d` carries the undefined arm because whether the key is private is
      // a RUNTIME fact.
      if (
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "export" &&
        expr.arguments.length === 1
      ) {
        const der = lowerKeyObjectDerExport(L, expr, expr.expression);
        if (der) return der;
        const jwk = lowerKeyObjectJwkExport(L, expr, expr.expression);
        if (jwk) return jwk;
      }
      {
        const ambientRoot = ambientUndefVarRootOf(L, expr.expression);
        if (ambientRoot !== null) {
          const t = ambientUndefReadType(L, expr) ?? contextualUndefReadType(L, expr);
          if (t) return nsUndefRead(L, ambientRoot.text, expr, t);
        }
      }
      // A method call on a value from an UNCOMPILABLE declaration-only
      // module (a workspace/npm `.d.ts` with no compiled twin — the
      // protobufjs `proto.X.decode(...)` shape): the module ships no
      // compilable body, so the call cannot execute statically and the
      // build refuses it, naming the member — see
      // refuseUncompilableExternMethod.
      {
        // A grafted EventEmitter receiver (applyMixin): its own lowering, before the
        // declaration-only refusal that would otherwise answer a .d.ts-typed receiver.
        const grafted = lowerEmitterMixinCall(L, expr);
        if (grafted !== null) return grafted;
      }
      {
        // A method the declaration names and the class never declares, installed on its prototype by a computed write
        // (ioredis' Commander loop): the call reads the prototype table and runs with the receiver as this.
        const viaTab = lowerProtoTabMethodCall(L, expr);
        if (viaTab !== null) return viaTab;
      }
      {
        // A method only a declaration names, on a receiver that is a checked-dynamic value (an interface of many methods maps to the boxed object
        // its values are, ioredis' ChainableCommander): the call runs the member the value really has.
        const viaDecl = lowerDeclOnlyDynReceiverCall(L, expr);
        if (viaDecl !== null) return viaDecl;
      }
      refuseUncompilableExternMethod(L, expr, expr.expression);
      // The lib fence's METHOD-CALL chokepoint: a stdlib-declared member
      // that every lowering above declined — an unlowered member
      // (m.keys(), p.then(f), Object.keys(o)) or an unlowered call FORM of
      // a lowered one (Math.min with three arguments, s.padStart(8),
      // x.toFixed()).
      // A function VALUE's toString() is its source text (fn-srctext.ts), the
      // one stdlib member on a function receiver that lowers: refused below
      // otherwise.
      if (
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "toString" &&
        expr.arguments.length === 0 &&
        L.checker.getCallSignatures(L.checker.getNonNullableType(L.typeOf(expr.expression.expression))).length > 0
      ) {
        const fnRecv = L.lowerExpr(expr.expression.expression);
        if (fnRecv.type.kind === "func") {
          return { kind: "libCall", fn: "fn.text", args: [fnRecv], type: STRING, loc: locOf(expr) };
        }
        // A receiver the checker narrowed to its function arm but whose slot
        // keeps the string | function union (`const x: string | Function = f;
        // x.toString()`): the same arm-by-arm conversion as below.
        const fnRecvDef = fnRecv.type.kind === "union" ? L.unions.get(fnRecv.type.unionId) : undefined;
        if (fnRecvDef !== undefined && fnRecvDef.arms.every((a) => a.kind === "string" || a.kind === "func")) {
          return L.ensureString(fnRecv, expr.expression.expression);
        }
      }
      // A receiver that is a union of string and function arms (bson's
      // `code: string | Function`, Code.toString) converts exactly as String(x)
      // does: ensureString's union arm answers the string arm by itself and
      // each function arm by its source text (fn.text). A union with any other
      // arm falls through to the stdlib fence below, as before.
      const strFnRecvTy = L.typeOf(expr.expression.expression);
      // The checker may have narrowed the receiver to the global Function (an
      // assignment narrows `string | Function` to its function constituent), so a
      // single Function type is in as well. A receiver with no function constituent
      // (plain string, string literal unions) keeps its own lowering.
      const strFnConstituent = (p: ts.Type): boolean =>
        L.checker.typeToString(p) === "Function" || L.checker.getCallSignatures(p).length > 0;
      const strFnRecvOk = strFnRecvTy.isUnionType()
        ? ts.constituentTypes(strFnRecvTy).every((p) => (p.flags & ts.TypeFlags.StringLike) !== 0 || strFnConstituent(p)) &&
          ts.constituentTypes(strFnRecvTy).some(strFnConstituent)
        : strFnConstituent(strFnRecvTy);
      if (
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "toString" &&
        expr.arguments.length === 0 &&
        strFnRecvOk
      ) {
        const strFnRecv = L.lowerExpr(expr.expression.expression);
        const strFnDef = strFnRecv.type.kind === "union" ? L.unions.get(strFnRecv.type.unionId) : undefined;
        if (
          strFnRecv.type.kind === "string" || strFnRecv.type.kind === "func" ||
          (strFnDef !== undefined && strFnDef.arms.every((a) => a.kind === "string" || a.kind === "func"))
        ) {
          return L.ensureString(strFnRecv, expr.expression.expression);
        }
      }
      L.stdlibMemberFence(expr.expression);
      // The npm METHOD-CALL chokepoint: a call on a package-typed receiver
      // in a static build — attributed to the package.
      L.npmMemberFence(expr.expression);
      // `Codec.encode(m)` — calling a function-valued OWN PROPERTY of a
      // function value in a JS file. The member lives in the closure's
      // property table that the read and write arms share, and dynInvoke
      // is the receiver-kind dispatch that reads it there with `this`
      // bound to the box (scr_dyn_invoke.c's own-property arm) — which is
      // exactly what Node does for `Codec.encode(m)`. Routing the CALL
      // matters on its own: without it a read+write pair still leaves
      // every use of a function-valued member fenced, which is the shape
      // pbjs's whole API is written in.
      if (
        !expr.expression.questionDotToken && expr.questionDotToken === undefined &&
        !expr.arguments.some((a) => ts.isSpreadElement(a)) &&
        fnOwnRoutableKey(expr.expression.name.text)
      ) {
        const boxed = fnOwnPropBox(L, expr.expression.expression, locOf(expr.expression.expression));
        if (boxed) {
          const args = expr.arguments.map((a) => L.lowerExprExpecting(a, DYN));
          fnOwnCounters.call++;
          fnOwnWhy("call", expr.expression, expr.expression.name.text);
          return {
            kind: "dynInvoke",
            recv: boxed,
            method: expr.expression.name.text,
            calleeName: v8CallSite(expr.expression),
            args,
            type: DYN,
            loc,
          };
        }
      }
      // The chalk shape: a FUNCTION carrying properties
      // (`Object.assign(identity, { bold })`, typed `F & { bold: F }`) —
      // a callable-record hybrid this representation doesn't model yet.
      // Name the shape and the working split instead of the generic
      // method fence.
      {
        const recvT = L.typeOf(expr.expression.expression);
        if (recvT.isIntersectionType() && L.checker.getCallSignatures(recvT).length > 0) {
          L.unsupported(
            "SC1090",
            expr,
            `calls through function-with-properties values ('${expr.expression.expression.getText()}' is callable AND carries members — the chalk shape; no hybrid representation exists yet: export the base and the property as separate functions)`,
          );
        }
      }
      // A GENERIC method no lowering above claimed — an ambient `declare
      // class`, an interface-typed receiver, a class whose collection
      // fenced: monomorphization needs a declaration WITH A BODY resolved
      // statically, and this receiver offers none. Name the shape instead
      // of the generic method fence.
      {
        const propSym = L.checker.getPropertyOfType(L.typeOf(expr.expression.expression), expr.expression.name.text);
        if (propSym && isGenericCallableMemberType(L.checker.getTypeOfSymbol(propSym), L.checker)) {
          L.unsupported(
            "SC1090",
            expr,
            `calls of the generic method '${expr.expression.name.text}' through this receiver (no compiled declaration with a body resolves statically here — ambient 'declare class' and interface-only methods are signature-only, and only class, static, and object-literal generic methods with bodies monomorphize)`,
          );
        }
      }
      // The ADOPTED-INSTANCE call — the method twin of the field-read
      // rescue in lower-exprs. exactInstanceClassOf proves the receiver's
      // class off the SYNTAX (a const initialized by a direct `new`), so
      // a cast-initialized binding (`const wb = client as unknown as
      // { ... }`) and a field read off one are invisible to it — even
      // though the binding's IR type already IS the instance. Ask the
      // lowered VALUE instead, through probeLower (a declined probe's
      // diagnostics vanish), and restrict the probe to a PLAIN READ CHAIN
      // so re-lowering the receiver cannot duplicate a side effect.
      //
      // One line before the last-resort fence: no call that lowers today
      // changes.
      {
        const recvNode = expr.expression.expression;
        if (plainReadChain(recvNode) || ts.isNewExpression(recvNode)) {
          const probe = probeLower(L, recvNode);
          if (probe !== null && probe.type.kind === "object") {
            const adopted = lowerObjectMethodCall(L, expr, expr.expression, probe.type.className);
            if (adopted) return adopted;
          }
        }
      }
      {
        const recvNode = expr.expression.expression;
        mcallWhy("fence", expr.expression, expr.expression.name.text,
          () => L.checker.typeToString(L.typeOf(recvNode)));
      }
      {
        const rn = expr.expression.expression;
        // A plain read chain is probed (no side effect is duplicated); a call or `new` receiver is lowered once,
        // and only the Buffer-only arm below may answer it (anything else falls to the fence, which throws).
        // A call or `new` receiver takes this route only when its checker type is a byte array (Buffer, Uint8Array);
        // every other such receiver keeps the old path, so its diagnostics do not change.
        const bytesTyped = (t: ts.Type): boolean => {
          const name = t.getSymbol()?.name;
          return name === "Buffer" || name === "Uint8Array";
        };
        const pr = plainReadChain(rn)
          ? probeLower(L, rn)
          : (ts.isCallExpression(rn) || ts.isNewExpression(rn)) && bytesTyped(L.typeOf(rn))
            ? L.lowerExpr(rn)
            : null;
        if (pr !== null) {
          const bo = bufOnlyDynCall(L, expr, expr.expression, pr);
          if (bo !== null) return bo;
        }
      }
      {
        const grafted = lowerEmitterMixinCall(L, expr);
        if (grafted !== null) return grafted;
      }
      // A spent optional callee (`recv?.m(args)` inside its own chain, whose
      // receiver the chain has already tested nullish): the checked-dynamic
      // dispatch serves an untyped receiver, as it does for a plain call.
      if (ts.isPropertyAccessExpression(expr.expression) && L.chainHandled.has(expr.expression)) {
        const served = lowerDynReceiverMethodCall(L, expr, expr.expression);
        if (served) return served;
      }
      {
        const viaCast = lowerCastReceiverMethodCall(L, expr);
        if (viaCast !== null) return viaCast;
      }
      {
        // A call of a name no instance of the receiver's class (nor a descendant) can hold, in JS: the callee is the engine's undefined,
        // so the call throws Node's TypeError after its arguments are evaluated (mysql2's `this.onResult(err)` in a donor method, behind
        // an `if (this.onResult)` the run time never takes for this class).
        const recvNode = expr.expression.expression;
        if (isJsSourceFile(expr.getSourceFile()) && (L.typeOf(expr.expression).flags & ts.TypeFlags.Any) !== 0 && (L.typeOf(expr).flags & ts.TypeFlags.Any) !== 0 &&
            (plainReadChain(recvNode) || recvNode.kind === ts.SyntaxKind.ThisKeyword)) {
          const probe = probeLower(L, recvNode);
          const cinfo = probe !== null && probe.type.kind === "object" ? L.classes.get(probe.type.className) : undefined;
          if (cinfo !== undefined && undeclaredByHierarchy(L, cinfo, expr.expression.name.text, expr)) {
            const loc = locOf(expr);
            const argStmts: IrStmt[] = expr.arguments.map((a) => ({ kind: "exprStmt" as const, expr: L.lowerExpr(a), loc }));
            return {
              kind: "seqExpr",
              stmts: [...argStmts, { kind: "if", cond: { kind: "boolLit", value: false, type: BOOL, loc }, then: [], else_: [strandTrap(`${expr.expression.getText()} is not a function`, loc)], loc }],
              result: dynUndefinedExpr(loc),
              type: DYN,
              loc,
            };
          }
        }
      }
      {
        const probe = probeLower(L, expr.expression.expression);
        const why = erasedViewMemberRefusal(L, probe === null ? null : probe.type, expr.expression.name.text, L.checker.typeToString(L.typeOf(expr.expression.expression)));
        if (why !== null) L.unsupported("SC1090", expr, why);
      }
      L.unsupported("SC1090", expr, `method calls like '${expr.expression.getText()}'`);
    }

    // `readable[Symbol.asyncIterator]()` -- the explicit spelling of the
    // for-await desugar's own pump, lowered to a lifted async generator
    // over the stream (lower-stream.ts). Ahead of the symbol-keyed member
    // fence, which would otherwise refuse the callee READ before the call
    // shape was ever consulted.
    if (
      ts.isElementAccessExpression(expr.expression) &&
      (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
      !expr.questionDotToken
    ) {
      const si = lowerStreamAsyncIteratorCall(L, expr, expr.expression);
      if (si) return si;
    }
    // The ELEMENT spelling of a prototype-data member (`o["call"](x)`): the lookup
    // `o.call(x)` makes (lowerProtoDataCall).
    if (
      ts.isElementAccessExpression(expr.expression) &&
      ts.isStringLiteralLike(expr.expression.argumentExpression)
    ) {
      const pdCall = lowerProtoDataCall(L, expr, expr.expression.expression, expr.expression.argumentExpression.text, expr.expression);
      if (pdCall !== null) return pdCall;
    }
    // The ELEMENT spelling of a primitive method call — `x['toString']()`,
    // `s['charAt'](0)`: JS resolves it exactly like the dot form, so the
    // literal-keyed shapes with a static lowering route there before the
    // callee-as-value path could fence on the member read.
    if (
      ts.isElementAccessExpression(expr.expression) &&
      (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
      !expr.questionDotToken &&
      ts.isStringLiteralLike(expr.expression.argumentExpression)
    ) {
      const memberName = expr.expression.argumentExpression.text;
      // ts7's getSymbolAtLocation does not resolve element accesses; the
      // member symbol comes from the receiver's (apparent) type instead —
      // same provenance answer as the dot spelling's name symbol.
      const recvType = L.typeOf(expr.expression.expression);
      const memberSym = L.checker.getPropertyOfType(recvType, memberName);
      const prim = lowerPrimitiveProtoCall(
        L,
        expr,
        expr.expression.expression,
        memberName,
        memberSym,
      );
      if (prim) return prim;
    }
    // The ELEMENT spelling of a method call on a DYN receiver --
    // `bits[t](true)`, and protobufjs's `p.call(this)[t](!0)` where `t` is
    // "toLong" or "toNumber", chosen once at configure time and read out
    // of a closure at every 64-bit field.
    //
    // JS's `o[k](...)` is Get(o, ToPropertyKey(k)) followed by Call WITH
    // `o` BOUND -- the same two steps as `o.m(...)`, differing only in
    // where the name comes from. The callee-as-value path below answers it
    // with a keyed read plus a receiverless scr_dyn_call, and that DROPS
    // the receiver: the member runs under whatever the ambient-receiver
    // window holds, which is the ENCLOSING function's `this`. Measured on
    // this tree before the fix, the same source expression `b[k]()`
    // reported `this === undefined` from a plain function and
    // `this === <the caller's receiver>` from a method -- so the failure is
    // not even stable, it is a function of the call site.
    //
    // That is the whole reason a compiled zapo decoded every 64-bit
    // protobuf field wrong: LongBits#toLong reads `this.lo`, gets
    // undefined, and `0 | undefined` is 0, while LongBits#toNumber reads
    // the same undefined and `undefined + 4294967296*undefined` is NaN.
    // One dropped receiver, two spellings, and no diagnostic on either.
    //
    // The dot spelling already goes to scr_dyn_invoke for exactly this
    // reason (see lowerDynReceiverMethodCall's closing comment); this is
    // the same answer for the other spelling of the same expression.
    // `this[kRun]()` over a class method keyed by a module-level unique
    // symbol (collected as the slot sym.uniq:<Symbol(desc)>): the call
    // dispatches exactly like the named method call would.
    if (
      ts.isElementAccessExpression(expr.expression) &&
      (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
      !expr.questionDotToken &&
      !expr.arguments.some((a) => ts.isSpreadElement(a)) &&
      (ts.isIdentifier(expr.expression.argumentExpression) || ts.isPropertyAccessExpression(expr.expression.argumentExpression))
    ) {
      const keyArg = expr.expression.argumentExpression;
      const symKey = ts.isIdentifier(keyArg) ? L.uniqueSymbolKeyOf(keyArg) : null;
      // a well-known key (`x[Symbol.dispose]()`): the class's member slot of that name (collected as `sym:<name>`)
      const wkKey = ts.isPropertyAccessExpression(keyArg) ? L.stdlibGlobalMember(keyArg, "Symbol") : null;
      const recvIr = symKey || wkKey ? L.mapTypeOf(L.typeOf(expr.expression.expression)) : null;
      const recvInfo = recvIr?.kind === "object" ? (L.classes.get(recvIr.className) ?? null) : null;
      const slot = symKey ? `sym.uniq:${symKey.fieldName}` : wkKey !== null ? `sym:${wkKey}` : "";
      const fnd = recvInfo ? L.findMethodOn(recvInfo, slot) : null;
      if ((symKey || wkKey !== null) && recvInfo && fnd && !(fnd.sig.abstract === true)) {
        if (L.overrideBelow(recvInfo, slot)) L.noteVirtualEdge(recvInfo, slot);
        else L.noteEdge(`%${fnd.declarer.def.name}.${slot}`);
        const recvExpr = L.lowerExpr(expr.expression.expression);
        const callArgs = L.completeArgs(expr.arguments, fnd.sig.params, loc, expr);
        if (L.overrideBelow(recvInfo, slot)) {
          return {
            kind: "virtualCall",
            className: recvInfo.def.name,
            method: slot,
            args: [L.upcastTo(recvExpr, recvInfo.def.name), ...callArgs],
            type: fnd.sig.ret,
            loc,
          };
        }
        return {
          kind: "call",
          callee: `%${fnd.declarer.def.name}.${slot}`,
          args: [L.upcastTo(recvExpr, fnd.declarer.def.name), ...callArgs],
          type: fnd.sig.ret,
          loc,
        };
      }
    }
    // `recv["name"](args)` / `recv?.["name"](args)` over a static class instance whose class declares `name` as a METHOD:
    // the element spelling of the dot call -- the same direct dispatch with the receiver as `this` (the callee read below
    // would hand back the method as an unbound value, losing `this`).
    if (
      ts.isElementAccessExpression(expr.expression) &&
      (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
      !expr.questionDotToken &&
      !expr.arguments.some((a) => ts.isSpreadElement(a)) &&
      ts.isStringLiteralLike(expr.expression.argumentExpression)
    ) {
      const literalKeyed = lowerLiteralKeyedClassMethodCall(L, expr, expr.expression);
      if (literalKeyed !== null) return literalKeyed;
    }
    if (
      ts.isElementAccessExpression(expr.expression) &&
      (!expr.expression.questionDotToken || L.chainHandled.has(expr.expression)) &&
      !expr.questionDotToken &&
      !expr.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const keyed = lowerDynKeyedMethodCall(L, expr, expr.expression);
      if (keyed) return keyed;
    }
    // Everything else: evaluate the callee as a value and call through it
    // (func-typed locals/params/captures, self-recursion, IIFEs, results of
    // calls). tsc guarantees the callee is callable; anything that lowers to
    // a non-func IR type was already rejected while lowering the callee.
    // HYBRID (function-with-properties) values call through their %call slot.
    let callee = L.lowerExpr(expr.expression);
    // THE CALL-CALLEE DESTINATION for recordKeyReadAtUndefinedArm
    // (keyedCalleeAtUndefinedArm, lower-exprs.ts): a table read whose
    // value is CALLED answers a miss with Node's own catchable
    // "<callee> is not a function" TypeError instead of aborting the
    // process past the program's own catch. Declines keep this path.
    const keyArm = keyedCalleeAtUndefinedArm(L, expr, callee);
    let keyArmLocal: IrLocal | null = null;
    if (keyArm !== null) {
      keyArmLocal = L.declareHiddenLocal("%callKeyArm", keyArm.armedT);
      const armRef: IrExpr = { kind: "varRef", localId: keyArmLocal.id, type: keyArm.armedT, loc };
      callee = unionArmBridge(L, armRef, callee.type, loc);
    }
    /** The wrap: the callee's undefined arm is already bound, the call's
     * own arguments are lifted into hidden locals so they evaluate FIRST
     * (JS runs ArgumentListEvaluation before IsCallable — measured against
     * v25.9.0), and the tag test throws Node's own catchable
     * "<callee> is not a function" after them. A void result puts the call
     * in the region too and answers with js.voidOperand, the void-typed
     * leaf seqExpr's result slot exists for. */
    const finishKeyArm = (call: IrExpr & { args: IrExpr[] }): IrExpr => {
      if (keyArm === null || keyArmLocal === null) return call;
      const armRef: IrExpr = { kind: "varRef", localId: keyArmLocal.id, type: keyArm.armedT, loc };
      const stmts: IrStmt[] = [{ kind: "varDecl", localId: keyArmLocal.id, init: keyArm.armed, loc }];
      const lifted = call.args.map((a) => {
        const slot = L.declareHiddenLocal("%callKeyArg", a.type);
        stmts.push({ kind: "varDecl", localId: slot.id, init: a, loc: a.loc });
        return { kind: "varRef" as const, localId: slot.id, type: a.type, loc: a.loc };
      });
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "ternary",
          cond: { kind: "unionIsTag", unionId: keyArm.armedT.kind === "union" ? keyArm.armedT.unionId : "", tag: keyArm.tag, negated: false, value: armRef, type: BOOL, loc },
          then: nodeThrowExpr(1, "", `${keyArm.text} is not a function`, F64, loc),
          else_: { kind: "numLit", value: 0, type: F64, loc },
          type: F64,
          loc,
        },
        loc,
      });
      const out = { ...call, args: lifted };
      if (out.type.kind === "void") {
        stmts.push({ kind: "exprStmt", expr: out, loc });
        return { kind: "seqExpr", stmts, result: { kind: "libCall", fn: "js.voidOperand", args: [], type: VOID, loc }, type: VOID, loc };
      }
      return { kind: "seqExpr", stmts, result: out, type: out.type, loc };
    };
    if (callee.type.kind === "record") callee = L.hybridCallUnwrap(callee);
    // A CHECKED-DYNAMIC callee — `fn(a, b)` where fn is an implicit-any
    // JS binding (the mustCall body's `fn(...args)`), a dyn capture, or a
    // keyed read off a dyn value: the dynCall boundary. Arguments convert
    // INTO dyn (typed values through dynFrom — closures box); the boxed
    // thunk validates them against the callee's declared signature and a
    // non-function callee throws Node's catchable "<name> is not a
    // function" TypeError. The result is dyn (checked per use like every
    // any-origin value). Spread arguments keep their fence.
    if (callee.type.kind === "dyn") {
      if (expr.arguments.some((a) => ts.isSpreadElement(a))) {
        // The runtime-arity lane: a dyn callee is already boxed — the
        // spread-marked dynCall applies through a fresh dyn argument
        // array (lowerSpreadArgsCall). Sources outside it keep the fence.
        const spreadServed = lowerSpreadArgsCall(L, expr, callee, loc);
        if (spreadServed) return spreadServed;
        L.unsupported("SC1090", expr, "spread arguments in calls through 'unknown' values");
      }
      const args = expr.arguments.map((a) => L.lowerExprExpecting(a, DYN));
      const calleeName = ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)
        ? v8CallSite(expr.expression)
        : ts.isIdentifier(expr.expression)
          ? expr.expression.text
          : "value";
      // `x[k](args)` over a dynamic receiver is a METHOD call: `this` is x (a
      // method read off a class instance is the class's own unbound function, so
      // the receiver has to ride the call). A plain-read receiver re-lowers
      // without effects.
      if (
        ts.isElementAccessExpression(expr.expression) && expr.expression.questionDotToken === undefined &&
        (expr.expression.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(expr.expression.expression))
      ) {
        const recv = L.lowerExpr(expr.expression.expression);
        if (recv.type.kind === "dyn") return dynCallWithThis(L, recv, callee, args, calleeName, loc);
        // an instance of a class carrying the run-time property table (lowerInstanceKeyedRead): the box is the receiver
        if (recv.type.kind === "object" && isJsSourceFile(expr.getSourceFile()) && L.classes.get(recv.type.className)?.hasPropsTable === true) {
          return dynCallWithThis(L, internalBox(L, { kind: "dynFrom", value: recv, type: DYN, loc } as IrExpr), callee, args, calleeName, loc);
        }
      }
      return { kind: "dynCall", callee, calleeName, args, type: DYN, loc };
    }
    if (callee.type.kind !== "func") {
      L.badType(expr.expression, L.typeOf(expr.expression));
    }
    // A SPREAD argument on a func-typed callee — the rest-forwarding
    // idiom (`(...args) => from(...args)`): the runtime-arity lane boxes
    // or marshals the callee and applies through a runtime-built argument
    // list (lowerSpreadArgsCall). Shapes outside its lanes fall through
    // to the historical fences.
    if (expr.arguments.some((a) => ts.isSpreadElement(a))) {
      const spreadServed = lowerSpreadArgsCall(L, expr, callee, loc);
      if (spreadServed) return spreadServed;
    }
    // An ISLAND-REST func value called directly (`f(1, 2)` where f is the
    // --dynamic `(...args) =>` lambda): the type SPELLS its trailing
    // engine-array param — complete the call exactly like completeArgs'
    // island pack (fixed slots positionally, missing ones with the
    // engine's undefined, the surplus marshaled into one fresh engine
    // array). JS arity, no runtime machinery.
    if (
      callee.type.rest === true &&
      callee.type.restAbi === "jsval" &&
      callee.type.params.length >= 1 &&
      callee.type.params[callee.type.params.length - 1]!.kind === "jsval" &&
      !expr.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const fixed = callee.type.params.slice(0, -1);
      const args: IrExpr[] = fixed.map((p, i) => {
        const a = expr.arguments[i];
        if (a) return L.lowerArgExpecting(a, p);
        const absent = omittedArgFor(L, p, loc);
        if (!absent) {
          L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
        }
        return absent;
      });
      const restArgs = expr.arguments.slice(fixed.length).map((a) => L.lowerExprExpecting(a, JSVAL));
      args.push({ kind: "jsOp", op: "arrLit", args: restArgs, type: JSVAL, loc });
      return finishKeyArm({ kind: "callValue", callee, args, type: callee.type.ret, loc });
    }
    // A JS call with MORE arguments than the callee's lowered signature
    // (`cb(1, 'x')` where the mustCall wrapper's inferred type declared
    // fewer params — tsc's JS world doesn't police arity): ride the
    // checked-dynamic boundary — box the callee, dynCall — which delivers
    // JS arity exactly (the thunk ignores extras). Result dyn, checked
    // per use like every any-origin value.
    if (
      (expr.arguments.length > callee.type.params.length || callee.type.rest === true || callee.type.restIn === true) &&
      isJsSourceFile(expr.getSourceFile()) &&
      !expr.arguments.some((a) => ts.isSpreadElement(a)) &&
      canBoxFuncIntoDyn(callee.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      const args = expr.arguments.map((a) => L.lowerExprExpecting(a, DYN));
      const calleeName = ts.isIdentifier(expr.expression) ? expr.expression.text : "value";
      const boxed: IrExpr = { kind: "dynFrom", value: callee, type: DYN, loc };
      return finishKeyArm({ kind: "dynCall", callee: boxed, calleeName, args, type: DYN, loc });
    }
    const params = callee.type.params;
    const packed = restPackedArgs(L, expr, params, loc, callee.type.restIn === true);
    if (packed) return finishKeyArm({ kind: "callValue", callee, args: packed, type: callee.type.ret, loc });
    const args = expr.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
    // Optional-param func TYPES map their `x?: T` slots as `T | undefined`
    // ABI unions, and tsc admits calls that omit the optional suffix —
    // complete the missing trailing args with the interned undefined arm,
    // exactly what completeArgs does for direct calls (the ABI stays
    // count-exact). A missing arg whose param has no undefined arm means
    // the callee value's type spelled a required param tsc let the caller
    // skip — not a shape this surface models; fence.
    for (let i = args.length; i < params.length; i++) {
      // A missing argument completes with the slot's absent value — the
      // interned undefined arm, the dyn undefined for checked-dynamic
      // slots (a JS-inferred wrapper like mustCall's, called short), or
      // the engine undefined for island slots.
      const absent = omittedArgFor(L, params[i]!, loc);
      if (!absent) {
        L.unsupported("SC1090", expr, "calls omitting a non-optional parameter of the callee's type");
      }
      args.push(absent);
    }
    return finishKeyArm({ kind: "callValue", callee, args, type: callee.type.ret, loc });
  }

/** The RUNTIME-ARITY spread call — `f(...args)`, the rest-forwarding idiom
   * (`const f = (...args) => from(...args)`): a spread whose length is a
   * runtime fact has no home in the compile-time completion, so the call
   * rides a dynamic boundary instead. Two lanes, picked by the spread
   * source's tier:
   *
   * - CHECKED-DYNAMIC (dyn spread sources — a JS rest binding, a dyn
   *   value): box the callee (dynFrom; a dyn callee is already boxed),
   *   convert every argument into dyn, and emit the spread-marked dynCall
   *   — the emitters build one fresh dyn argument array (spreads flatten
   *   left-to-right, non-iterables throw V8's TypeError) and apply through
   *   it; the boxed thunk delivers JS arity exactly. Result dyn, checked
   *   per use like every any-origin value.
   * - ISLAND (a jsval spread source — the --dynamic rest binding is the
   *   engine's own arguments array): marshal the callee in and emit jsOp
   *   callSpread — the prelude helper's REAL `f(...pre, ...s)`, so
   *   iterator protocols and the not-iterable TypeError are the engine's
   *   own. One trailing spread after the fixed arguments is the modeled
   *   shape (exactly the forwarding idiom).
   *
   * Answers null when neither lane fits (typed .ts spreads keep
   * completeArgs' rest packing and its fences). JS sources only — the
   * same guard as the over-arity dynCall precedent. */
  /** `recv.m(a, ...xs)` through a dyn receiver: the arguments build ONE dyn
   * array (dynArrLit flattens each spread, in source order, throwing V8's
   * not-iterable TypeError for a bad one) and the call dispatches over its
   * elements exactly as the fixed-arity dynInvoke does. */
  function dynInvokeWithSpread(L: Lowerer, call: ts.CallExpression, recv: IrExpr, access: ts.PropertyAccessExpression): IrExpr {
    const loc = locOf(call);
    const elems: IrExpr[] = [];
    const spreads: { at: number; what: string | null }[] = [];
    call.arguments.forEach((a, i) => {
      if (ts.isSpreadElement(a)) {
        spreads.push({ at: i, what: a === call.arguments[call.arguments.length - 1] ? a.expression.getText() : null });
        elems.push(L.lowerExprExpecting(a.expression, DYN));
      } else {
        elems.push(L.lowerExprExpecting(a, DYN));
      }
    });
    const pack: IrExpr = { kind: "dynArrLit", elems, spreads, type: DYN, loc };
    const strLit = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
    return { kind: "libCall", fn: "dyn.invokePack", args: [recv, pack, strLit(access.name.text), strLit(access.getText())], type: DYN, loc };
  }

  export function lowerSpreadArgsCall(L: Lowerer, expr: ts.CallExpression, callee: IrExpr, loc: SrcLoc): IrExpr | null {
    if (!isJsSourceFile(expr.getSourceFile())) return null;
    if (!expr.arguments.some((a) => ts.isSpreadElement(a))) return null;
    if (callee.type.kind !== "dyn" && callee.type.kind !== "func" && callee.type.kind !== "jsval") return null;
    const calleeName =
      ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)
        ? v8CallSite(expr.expression)
        : ts.isIdentifier(expr.expression)
          ? expr.expression.text
          : "value";
    // Lower every argument ONCE, in source order (the IR nests them in
    // exactly this order, so runtime evaluation order is JS's).
    const parts = expr.arguments.map((a) =>
      ts.isSpreadElement(a)
        ? { spreadOf: a.expression, node: null, v: L.lowerExpr(a.expression) }
        : { spreadOf: null, node: a as ts.Expression, v: L.lowerExpr(a) },
    );
    const spreadParts = parts.filter((p) => p.spreadOf !== null);
    const getR = (id: string) => L.shapes.get(id);
    const getU = (id: string) => L.unions.get(id);
    const anyJsvalSpread = spreadParts.some((p) => p.v.type.kind === "jsval");
    if (
      !anyJsvalSpread &&
      (callee.type.kind === "dyn" || (callee.type.kind === "func" && canBoxFuncIntoDyn(callee.type, getR, getU))) &&
      spreadParts.every((p) => p.v.type.kind === "dyn" || canConvertToDyn(p.v.type, getR, getU))
    ) {
      const args: IrExpr[] = [];
      const spreads: { arg: number; what: string }[] = [];
      for (const p of parts) {
        if (p.spreadOf !== null) {
          // The spelling rides along for V8's nullish spread-call
          // TypeError ("v is not iterable (cannot read property ...)").
          spreads.push({ arg: args.length, what: p.spreadOf.getText() });
          args.push(L.coerceInto(p.spreadOf, p.v, DYN));
        } else {
          args.push(L.coerceInto(p.node!, p.v, DYN));
        }
      }
      const boxed = callee.type.kind === "dyn" ? callee : L.coerceInto(expr.expression, callee, DYN);
      return { kind: "dynCall", callee: boxed, calleeName, args, spreads, type: DYN, loc };
    }
    if (
      spreadParts.length > 0 &&
      spreadParts.every((p) => p.v.type.kind === "jsval") &&
      (callee.type.kind === "jsval" || callee.type.kind === "func")
    ) {
      if (spreadParts.length !== 1 || parts[parts.length - 1]!.spreadOf === null) {
        L.unsupported(
          "SC1090",
          expr,
          "spread arguments before positional arguments in island calls (one trailing spread after the fixed arguments is the supported form)",
        );
      }
      const f = L.coerceInto(expr.expression, callee, JSVAL);
      const pre: IrExpr[] = parts
        .slice(0, -1)
        .map((p) => L.coerceInto(p.node!, p.v, JSVAL));
      const preArr: IrExpr = { kind: "jsOp", op: "arrLit", args: pre, type: JSVAL, loc };
      const last = parts[parts.length - 1]!;
      // The spelling rides in `name` for V8's nullish spread-call
      // TypeError ("v is not iterable (cannot read property ...)").
      return { kind: "jsOp", op: "callSpread", name: last.spreadOf!.getText(), args: [f, preArr, last.v], type: JSVAL, loc };
    }
    // No lane fits (a spread source outside both tiers, a callee neither
    // boxable nor marshalable, mixed dyn/jsval spreads): fence HERE — the
    // arguments are already lowered, and falling back to the historical
    // per-site fences would lower them a second time (duplicate lambda
    // lifts, duplicated diagnostics).
    L.unsupported("SC1090", expr, "spread arguments");
  }

/** True when a spread argument lands where the compile-time completion
   * cannot take it — a FIXED parameter position, or a dynamic rest slot
   * (dynRest/islandRest, whose packs are built per-argument): the shapes
   * the runtime-arity lane (lowerSpreadArgsCall) serves. Typed `rest`
   * slots keep completeArgs' same-element spread packing. */
  export function spreadNeedsRuntimeArity(shapes: readonly ParamShape[], argNodes: readonly ts.Expression[]): boolean {
    const restAt = shapes.findIndex((s) => s.mode === "rest" || s.mode === "dynRest" || s.mode === "islandRest");
    return argNodes.some(
      (a, i) =>
        ts.isSpreadElement(a) && (restAt < 0 || i < restAt || shapes[restAt]!.mode !== "rest"),
    );
  }

/** The ELEMENT spelling of a method call on a dyn receiver -- `o[k](...)`.
   *
   * Returns a `dynInvoke` carrying a RUNTIME key, or null when the receiver
   * is not a dyn value (typed receivers keep their own lowerings) or the
   * key cannot be reduced to a string with the same rule the keyed READ
   * uses -- a string key rides, an f64 key takes toString, anything else
   * declines and the historical callee-as-value path answers as before.
   * Sharing that rule is deliberate: `o[k]` and `o[k]()` must not disagree
   * about which member they name.
   *
   * The receiver's IR is reused, never re-lowered: the probe returns the
   * expression TREE, so the committed node holds the same one.
   *
   * Order note, the same one the dot arm documents: the Get moves INSIDE
   * the runtime call, so a nullish receiver's "Cannot read properties of
   * undefined (reading 'k')" now fires after the arguments evaluate rather
   * than before. Unchanged in message and in kind. */
  /** `recv["name"](args)` where `recv` is a static class instance and `name` a plain declared method: the dot call's
   * direct dispatch (lowerObjectMethodCall's tail), keyed by the literal. Null for every other shape (generic or abstract
   * methods, builtin roots, runtime-keyed classes), which keep their existing lowering. */
  function lowerLiteralKeyedClassMethodCall(L: Lowerer, call: ts.CallExpression, access: ts.ElementAccessExpression): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    const key = (access.argumentExpression as ts.StringLiteralLike).text;
    const receiverIr = L.exprOverrides.get(access.expression)?.type ?? L.mapTypeOf(L.typeOf(access.expression));
    if (receiverIr?.kind !== "object") return null;
    const info = L.classes.get(receiverIr.className);
    if (!info || info.builtinError || info.def.runtime === true) return null;
    const found = L.findMethodOn(info, key);
    if (!found || found.declarer.builtinError || found.sig.abstract === true) return null;
    if (findGenericMethodOn(L, info, key) !== null) return null;
    if (L.overrideBelow(info, key)) requireVirtualSlotFit(L, info, key, call);
    if (L.overrideBelow(info, key)) L.noteVirtualEdge(info, key);
    else L.noteEdge(`%${found.declarer.def.name}.${key}`);
    const receiver = L.lowerExpr(access.expression);
    const args = L.completeArgs(call.arguments, found.sig.params, locOf(call), call);
    if (L.overrideBelow(info, key)) {
      return reconcileOverloadReturn(L, call, {
        kind: "virtualCall",
        className: info.def.name,
        method: key,
        args: [L.upcastTo(receiver, info.def.name), ...args],
        type: found.sig.ret,
        loc: locOf(call),
      });
    }
    return reconcileOverloadReturn(L, call, {
      kind: "call",
      callee: `%${found.declarer.def.name}.${key}`,
      args: [L.upcastTo(receiver, found.declarer.def.name), ...args],
      type: found.sig.ret,
      loc: locOf(call),
    });
  }

  function lowerDynKeyedMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.ElementAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    // Probe, then claim exactly the dyn results. A checker-`any` receiver
    // can still lower to a real string (`cfg.host.trim()["toUpperCase"]()`)
    // and a checker-TYPED spelling can still lower dyn (an evolving
    // `let h = {}` flowing back out of a JS helper), so the RUNTIME world
    // decides, not the checker's.
    //
    // The probes run under a diagnostic sink that is only DRAINED when the
    // arm commits. probeLower re-pushes what it captured, and on the
    // declining path the caller lowers the whole element access again --
    // which would report the receiver's diagnostics twice, and a runtime
    // fence twice is a trap-census entry that does not exist. Declining
    // discards the capture instead, so a decline is exactly as if this
    // function had never run.
    const saved = L.diagSink;
    const captured: ScrDiagnostic[] = [];
    L.diagSink = captured;
    const decline = (): null => {
      L.diagSink = saved;
      return null;
    };
    let recv = probeLower(L, access.expression);
    // A class instance reached through a COMPUTED key (`o.q[key]()` where `o.q` is a typed instance): the key names a member only at run
    // time, so the call is a dynamic invocation on the instance's box -- the member lookup binds `this`, which the callee-as-value
    // path (read the member, then call it with no receiver) would lose.
    if (recv !== null && recv.type.kind === "object" && recv.type.className !== RUNTIME_EMITTER_CLASS && L.classes.get(recv.type.className)?.decl && canBoxClassIntoDyn(recv.type.className)) {
      const boxed = L.coerceToExpected(recv, DYN);
      if (boxed.type.kind === "dyn") recv = boxed;
    }
    if (recv?.type.kind !== "dyn") return decline();
    const rawKey = probeLower(L, access.argumentExpression);
    if (rawKey === null) return decline();
    const key: IrExpr | null =
      rawKey.type.kind === "string"
        ? rawKey
        : rawKey.type.kind === "f64" || rawKey.type.kind === "dyn"
          ? { kind: "toString", operand: rawKey, type: STRING, loc: rawKey.loc }
          : null;
    if (key === null) return decline();
    // committing: restore the sink, then replay what the probes said
    L.diagSink = saved;
    for (const d of captured) L.pushDiag(d);
    const args = lowerDynCallArgs(L, call.arguments);
    return {
      kind: "dynInvoke",
      recv,
      // `method` is the diagnostic spelling only when a runtime key is
      // present -- the runtime reads the key, not this string.
      method: access.argumentExpression.getText(),
      methodKey: key,
      calleeName: v8CallSite(access),
      args,
      type: DYN,
      loc: locOf(call),
    };
  }

/** METHOD calls on dyn receivers (`pkg.name.replace(...)`, `rawName.split`,
 * `ws.packages.filter(...)` — JSON.parse-derived values): validate the
 * receiver's dyn kind, extract, and ride the STATIC method machinery — the
 * dyn boundary's trust-but-verify stance extended to receivers. The
 * receiver-kind mismatch throws V8's own catchable TypeErrors (nullish:
 * "Cannot read properties of undefined (reading 'replace')"; other kinds:
 * "pkg.name.replace is not a function") — though BEFORE the arguments
 * evaluate, where JS evaluates them first for the non-nullish case
 * (SEMANTICS.md). String methods ride the string/regex intrinsic tables
 * through a validated-string receiver; `.filter` runs the predicate over
 * the dyn array and validated-extracts the survivors into the element type
 * the checker committed the result to. Null when the receiver isn't a dyn
 * value or the method isn't claimable (the method-call fence stays). */
  /** `Object.prototype.<m>` written as a member read, `Object` the stdlib global. */
  function isObjectPrototypeMemberRead(L: Lowerer, e: ts.Expression): boolean {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (!ts.isPropertyAccessExpression(x)) return false;
    const proto = x.expression;
    return ts.isPropertyAccessExpression(proto) && proto.name.text === "prototype" &&
      ts.isIdentifier(proto.expression) && L.isStdlibGlobal(proto.expression, "Object");
  }

  export function lowerDynReceiverMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    // Only checker-untyped receivers: `any`/`unknown`, or the `any[]` an
    // Array.isArray guard narrows them to (the value is STILL the checked-dynamic tree
    // array — scalar narrowings bridge through maybeNarrow's dynCheck and
    // take the ordinary typed paths, but there is no static home for an
    // any-elemented array). Typed receivers keep their own lowerings.
    const recvTs = L.typeOf(access.expression);
    const anyArray =
      L.checker.isArrayType(recvTs) &&
      ((L.checker.getTypeArguments(recvTs as ts.TypeReference)[0]?.flags ?? 0) &
        (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    let recv: IrExpr;
    if (recvTs.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || anyArray) {
      recv = L.lowerExpr(access.expression);
    } else {
      // A checker-TYPED spelling whose VALUE is still checked-dynamic (an
      // evolving `let h = {}` object flowing back out of a JS helper —
      // tsc types the return by the evolved shape, the binding lowered
      // dyn): probe the lowering and claim exactly the dyn results.
      // `Object.prototype.hasOwnProperty.call(o, k)` and its siblings: `Object.prototype` is a dyn VALUE now, so the member
      // read probes dyn too, but the call is the stdlib idiom the dedicated recognizers below fold; claiming it here would
      // lower it as a generic invoke through the prototype object.
      if (isObjectPrototypeMemberRead(L, access.expression)) return null;
      const probed = probeLower(L, access.expression);
      if (probed?.type.kind !== "dyn") return null;
      recv = probed;
    }
    // A checker-`any` receiver that already lowered to a real STRING (the
    // chained form — `cfg.host.trim().toLowerCase()`, where the first step
    // extracted): no validation needed, ride the string tables directly.
    if (recv.type.kind === "string") {
      return lowerRegexMethodCall(L, call, access, () => recv) ?? lowerStringMethodCall(L, call, access, () => recv);
    }
    // A checker-`any` receiver whose LOWERED value is a program class
    // instance: the chained `.on(...)` of mysql2's inheritEvents
    // (`target.on(a, f).on(b, g)`, target implicit-any and monomorphized
    // to PromiseConnection) — the inner call lowers to the emitter object,
    // so the outer receiver is typed `any` by the checker and an object by
    // IR. The emitter spoke takes the lowered receiver; nothing lowers twice.
    if (recv.type.kind === "object") {
      const info = L.classes.get(recv.type.className);
      if (info && !L.findMethodOn(info, access.name.text) &&
          EMITTER_API_MEMBERS.has(access.name.text) && emitterRooted(L, info)) {
        return lowerEmitterMethodCall(L, call, access, info, undefined, recv);
      }
      return null;
    }
    // A checker-`any` receiver whose LOWERED value is a static array, number or boolean (the result of a dyn string method that lowered
    // statically, `s.split(",").join("|")`): box it and take the same runtime dispatch a dyn value takes.
    if (recv.type.kind !== "dyn" && (recvTs.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 &&
        (recv.type.kind === "array" || recv.type.kind === "f64" || recv.type.kind === "bool" || recv.type.kind === "union") && L.dynConvertible(recv.type)) {
      const boxed = L.coerceToExpected(recv, DYN);
      if (boxed.type.kind === "dyn") recv = boxed;
    }
    if (recv.type.kind !== "dyn") return null;
    // Typed-destination filter first (validated extraction into a real
    // T[]); an untyped destination falls through to the runtime dispatch
    // below (the survivors stay dyn values).
    if (access.name.text === "filter") {
      const extracted = lowerDynArrayFilterCall(L, call, access, recv);
      if (extracted) return extracted;
    }
    if (access.name.text === "flatMap") return lowerDynArrayFlatMapCall(L, call, access, recv);
    // String methods claim only names NO other dyn-representable kind's
    // prototype declares (Array carries includes/indexOf/slice too): for
    // these, "the receiver is a string, or the call throws V8's TypeError"
    // IS Node's semantics for every possible dyn value. Shared names would
    // need a receiver-kind dispatch — they keep the fence.
    if (DYN_STRING_ONLY_METHODS.has(access.name.text)) {
      // The forms whose answer needs the runtime's exec-shaped results or per-match calls (match without /g, matchAll, a replacer that
      // declares more than the matched text, the string forms of search / match) dispatch on the dyn receiver: the static lane's rows
      // are honest slices with "" for a group that did not take part, and fence the trailing offset / string / groups parameters.
      {
        const nm = access.name.text;
        const a0 = call.arguments[0], a1 = call.arguments[1];
        const a0Kind = a0 === undefined ? undefined : L.mapTypeOf(L.typeOf(a0))?.kind;
        const a0Global = a0 !== undefined && ts.isRegularExpressionLiteral(a0) && /\/[a-z]*g[a-z]*$/.test(a0.text);
        const toDyn =
          nm === "matchAll" ||
          (nm === "match" && !(a0Kind === "regex" && a0Global)) ||
          (nm === "search" && a0 !== undefined && a0Kind !== "regex") ||
          ((nm === "replace" || nm === "replaceAll") && a1 !== undefined && (() => {
            if ((ts.isArrowFunction(a1) || ts.isFunctionExpression(a1)) && a1.parameters.some((p) => p.dotDotDotToken !== undefined)) return true;
            const k = L.mapTypeOf(L.typeOf(a1));
            return k?.kind === "func" && (k.params.length > 1 || k.rest === true || k.restIn === true || a0Kind !== "regex" || (nm === "replaceAll" && !a0Global));
          })());
        if (toDyn && !call.arguments.some((a) => ts.isSpreadElement(a))) {
          return {
            kind: "dynInvoke",
            recv,
            method: nm,
            calleeName: v8CallSite(access),
            args: lowerDynCallArgs(L, call.arguments),
            type: DYN,
            loc: locOf(call),
          };
        }
      }
      const checked = (): IrExpr => dynStringReceiver(L, recv, access);
      return lowerRegexMethodCall(L, call, access, checked) ??
        L.lowerStringReplaceStrCall(call, access, checked) ??
        lowerStringMethodCall(L, call, access, checked);
    }
    // toString() is a shared prototype name with its OWN receiver-kind
    // dispatched runtime lowering (dyn.toString: Buffer-flavored bytes
    // decode per the encoding — a stream chunk's common consumption —
    // and strings/numbers/booleans/arrays/objects answer JS-exactly).
    // The optional argument is a literal encoding (meaningful for bytes;
    // JS ignores extra toString arguments on the other kinds, and so
    // does the runtime dispatch).
    if (access.name.text === "toString" && call.arguments.length <= 1) {
      // A NUMERIC argument is a radix, and only Number.prototype.toString
      // takes one — so "the receiver is a number, or Node throws" is the
      // whole story, the same argument DYN_STRING_ONLY_METHODS makes for
      // strings. `(a + b).toString(16)` in untyped JS reaches here because
      // `+` answers a dyn; the checked receiver puts it back on the exact
      // radix lowering instead of the byte-encoding one.
      const radixArg = call.arguments[0];
      // The static radix path reads the RECEIVER as a number (dynCheck to
      // f64), which is only right when the receiver is statically numeric.
      // A checker-untyped receiver (`l.toString(10)` on a prototype-built
      // object) may be any object: it takes the runtime dispatch below.
      const recvNumeric = (L.typeOf(access.expression).flags & ts.TypeFlags.NumberLike) !== 0;
      if (recvNumeric && radixArg !== undefined && (L.typeOf(radixArg).flags & ts.TypeFlags.NumberLike) !== 0) {
        const num: IrExpr = { kind: "dynCheck", value: recv, type: F64, loc: recv.loc };
        return {
          kind: "libCall", fn: "num.toStringRadix",
          args: [num, L.lowerExprExpecting(radixArg, F64)],
          type: STRING, loc: locOf(call),
        };
      }
      // An argument that is neither statically NumberLike nor a literal
      // encoding is the MINIFIED-JS shape, and it is what the protobufjs
      // bundle's `Long.prototype.toString(e)` calls look like: the radix
      // is a parameter, so `typeOf` answers `any` and the radix branch
      // above declines. Baking utf8 in would answer a byte decoding where
      // Node answers hex digits; fencing declines a call Node performs.
      //
      // The third answer is the one the BRACKET spelling has had all
      // along: scr_dyn_invoke dispatches on the RECEIVER's runtime kind —
      // a NUM receiver takes num.toStringRadix with the argument as its
      // radix, an OBJ receiver calls its own/inherited toString WITH the
      // argument (Long's own recursion), a BYTES receiver decodes per the
      // encoding. The frontend comment at scr_dyn_invoke.c's NUM arm
      // already states the contract this restores: "`n.toString(2)` and
      // `n[k](2)` are one answer computed once."
      if (call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!) &&
          !call.questionDotToken && !access.questionDotToken &&
          !L.typeOf(call.arguments[0]!).isStringLiteralType()) {
        return {
          kind: "dynInvoke",
          recv,
          method: "toString",
          calleeName: v8CallSite(access),
          args: [L.lowerExprExpecting(call.arguments[0]!, DYN)],
          type: DYN,
          loc: locOf(call),
        };
      }
      const enc = call.arguments[0]
        ? bufEncoding(L, "toString", call.arguments[0])
        : "utf8";
      // The source spelling rides along for the ONE receiver whose
      // prototype lacks toString: a null-prototype dictionary throws
      // Node's "<spelling> is not a function" at runtime.
      return {
        kind: "libCall",
        fn: "dyn.toString",
        args: [
          recv,
          { kind: "strLit", value: enc, type: STRING, loc: locOf(call) },
          { kind: "strLit", value: access.getText(), type: STRING, loc: locOf(call) },
        ],
        type: STRING,
        loc: locOf(call),
      };
    }
    // The Buffer RANGE form `b.toString(enc, start[, end])` — the two
    // extra arguments belong to exactly one receiver kind, so the
    // dispatch is the runtime's (scr_dyn_to_string_range) exactly as the
    // one-argument form's is. protobufjs's BufferReader reads every
    // string field through it: `this.buf.utf8Slice ? … :
    // this.buf.toString("utf-8", start, end)`. The encoding is still a
    // LITERAL (bufEncoding fences the rest); start/end stay dyn and take
    // ToIntegerOrInfinity in the runtime, because JS coerces them where a
    // static f64 conversion would throw.
    if (access.name.text === "toString" && call.arguments.length >= 2 &&
        call.arguments.length <= 3 &&
        !call.arguments.some((a) => ts.isSpreadElement(a))) {
      // A RUN-TIME encoding (an untyped parameter): the runtime normalises it
      // for the one receiver kind that uses it.
      if (!L.typeOf(call.arguments[0]!).isStringLiteralType()) {
        return {
          kind: "libCall",
          fn: "dyn.toStringRangeDyn",
          args: [
            recv,
            L.lowerExprExpecting(call.arguments[0]!, DYN),
            L.lowerExprExpecting(call.arguments[1]!, DYN),
            call.arguments[2] ? L.lowerExprExpecting(call.arguments[2], DYN) : dynUndefinedExpr(locOf(call)),
            { kind: "strLit", value: access.getText(), type: STRING, loc: locOf(call) },
          ],
          type: STRING,
          loc: locOf(call),
        };
      }
      const encName = bufEncoding(L, "toString", call.arguments[0]!);
      return {
        kind: "libCall",
        fn: "dyn.toStringRange",
        args: [
          recv,
          { kind: "strLit", value: encName, type: STRING, loc: locOf(call) },
          L.lowerExprExpecting(call.arguments[1]!, DYN),
          call.arguments[2] ? L.lowerExprExpecting(call.arguments[2], DYN) : dynUndefinedExpr(locOf(call)),
          { kind: "strLit", value: access.getText(), type: STRING, loc: locOf(call) },
        ],
        type: STRING,
        loc: locOf(call),
      };
    }
    // The EventEmitter members on a dyn receiver (see lowerDynEmitterReceiverCall).
    const emitterArm = lowerDynEmitterReceiverCall(L, call, access, recv);
    if (emitterArm !== null) return emitterArm;
    // SHARED prototype names with a runtime dispatch (scr_dyn_invoke):
    // push/slice/join/forEach/map/apply/... dispatch on the receiver's
    // RUNTIME kind — the honest answer for names more than one dyn-
    // representable prototype declares (test/common's mustCall internals:
    // mustCallChecks.push(context), failed.forEach(fn), fn.apply(this,
    // args)). Implemented (kind, name) pairs run JS-exact; real-but-
    // unimplemented methods throw a LOUD not-supported Error; names the
    // kind's prototype lacks throw Node's "x.y is not a function"; OBJ
    // receivers call the own member.
    {
      const bo = bufOnlyDynCall(L, call, access, recv);
      if (bo !== null) return bo;
    }
    if (DYN_DISPATCH_METHODS.has(access.name.text)) {
      if (call.arguments.some((a) => ts.isSpreadElement(a))) {
        return dynInvokeWithSpread(L, call, recv, access);
      }
      const args = lowerDynCallArgs(L, call.arguments);
      return {
        kind: "dynInvoke",
        recv,
        method: access.name.text,
        calleeName: v8CallSite(access),
        args,
        type: DYN,
        loc: locOf(call),
      };
    }
    // Names NO dyn-representable prototype declares: the member is an OWN
    // property or an INHERITED one, and either way JS's `o.m(...)` binds
    // the RECEIVER — `handlers.onDone(x)` runs with `this === handlers`,
    // and `inst.encode(m)` where `encode` came from
    // `Klass.prototype.encode = fn` runs with `this === inst`. That is
    // scr_dyn_invoke's OBJ arm exactly (own member, then the prototype
    // chain, called through the ambient-receiver window), so the call
    // goes there rather than to "read the member, then call the value".
    //
    // The read-then-call form this replaces LOST the receiver: it read
    // the member as a plain value and called it with no `this` at all,
    // which was invisible while the only reachable members were own
    // properties written by helpers that ignore `this`, and becomes
    // wrong the moment a prototype method exists — every such method
    // exists to read `this`. For the kinds with no member table
    // (numbers, booleans, strings, arrays past their ladders) the two
    // forms answer identically: Node's catchable "<spelling> is not a
    // function". Prototype names (map/join/hasOwnProperty/call/...) never
    // reach here — DYN_DISPATCH_METHODS claimed them above and
    // DYN_PROTO_METHOD_NAMES fences the rest, because on a real dyn
    // array/string Node would run the METHOD, which no stored member
    // models.
    // The iterator methods keys/values/entries, in the contexts that drain
    // them where they are made (dynMapIterDrainContext). The runtime answers
    // the drained snapshot for every receiver kind that has them: a Map or
    // Set (dyn-flavored or a typed one boxed across the boundary), an array,
    // a typed array; an OBJ or class instance calls its own member, and any
    // other kind answers Node's is-not-a-function.
    if (
      MAP_ITER_NAMES.has(access.name.text) && call.arguments.length === 0 &&
      !call.questionDotToken && !access.questionDotToken &&
      dynMapIterDrainContext(L, call)
    ) {
      return {
        kind: "dynInvoke",
        recv,
        method: access.name.text,
        calleeName: v8CallSite(access),
        args: [],
        type: DYN,
        loc: locOf(call),
      };
    }
    if (DYN_PROTO_METHOD_NAMES.has(access.name.text)) { mcallWhy("byname", access, access.name.text); return null; }
    // Optional forms (`obj.cb?.()`, `obj?.cb()`) belong to the chain
    // machinery's short-circuit semantics — not modeled here yet.
    const loc = locOf(call);
    if (call.arguments.some((a) => ts.isSpreadElement(a))) {
      return dynInvokeWithSpread(L, call, recv, access);
    }
    const args = lowerDynCallArgs(L, call.arguments);
    fenceObservableContainerStore(L, call, access, recvTs, args);
    // dynInvoke, NOT a keyed read plus a plain call. `o.m(x)` in JS binds
    // `o` as the callee's `this`, and a read-then-call DROPS it: the
    // member runs with the ambient receiver (undefined), so a body that
    // says `this.len` answers "Cannot read properties of undefined" — or,
    // in a `typeof this.x` shape, a wrong STRING and no diagnostic at all.
    // scr_dyn_invoke's OBJ arm reads the same own member the keyed read
    // would have (own properties shadow prototypes in JS too) and calls it
    // inside the ambient-receiver window, which is the whole difference.
    // Everything else the runtime already answered the same way: a FUNC
    // box calls its own property with the box bound, a HANDLE takes the
    // tag's ops ladder, an island cell runs the engine's own dispatch, and
    // every remaining kind falls out at the same catchable
    // "<spelling> is not a function".
    //
    // Order note: a nullish receiver's "Cannot read properties of
    // undefined (reading 'm')" now fires AFTER the arguments evaluate
    // rather than before — the divergence this function's header already
    // documents for the dispatch-name arm above, unchanged in message and
    // unchanged in kind, and now uniform across both arms instead of
    // splitting on the method's name.
    return {
      kind: "dynInvoke",
      recv,
      method: access.name.text,
      calleeName: v8CallSite(access),
      args,
      type: DYN,
      loc,
    };
  }

const MAP_ITER_NAMES: ReadonlySet<string> = new Set(["keys", "values", "entries"]);

/** The contexts that DRAIN an iterator where it is made, so the
 * snapshot the dyn dispatch answers is exactly what the live iterator would
 * have produced: the subject of a for-of, an element spread of an array
 * literal, the sole argument of `Array.from`, and the sole argument of
 * `new Map(...)` / `new Set(...)`. Every other context (a stored iterator,
 * `.next()`, passing it along) needs a real iterator value and keeps the
 * fence. The typed lowering draws the same line (lowerMapIterDrainCall). */
function dynMapIterDrainContext(L: Lowerer, call: ts.CallExpression): boolean {
  const parent = call.parent;
  if (ts.isForOfStatement(parent) && parent.expression === call) return true;
  if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) return true;
  if (
    ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === call &&
    ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "from" &&
    L.isStdlibGlobal(parent.expression.expression, "Array")
  ) {
    return true;
  }
  if (ts.isNewExpression(parent) && parent.arguments?.length === 1 && parent.arguments[0] === call) {
    return ts.isIdentifier(parent.expression) && (parent.expression.text === "Map" || parent.expression.text === "Set");
  }
  return false;
}

/** The EventEmitter members a dyn receiver can hold an emitter under. */
const DYN_EMITTER_RECEIVER_METHODS: ReadonlySet<string> = new Set([
  "on", "addListener", "once", "prependListener", "prependOnceListener",
  "off", "removeListener", "listenerCount",
]);

/** `recv.m("literal", ...)` on a checked-dynamic receiver whose runtime value
 * may be an EventEmitter instance (mysql2's inheritEvents forwarder, every
 * untyped `src.on(name, fn)`). Node dispatches on the runtime object, so the
 * lowering is a three-way choice made per call:
 *
 *   dynTest "emitterApi" (the value is a class instance inside the emitter's
 *   preorder interval AND its class table has no member named `m`, so a user
 *   override or own member still wins):
 *     the STATIC emitter lowering on the receiver narrowed to the emitter
 *     object (dynCheck), exactly as `emitter.m(...)` lowers for a typed one;
 *   otherwise: the ordinary dynInvoke, which runs own/prototype members and
 *     throws Node's "<spelling> is not a function" for everything else.
 *
 * The emitter arm is probed: if its lowering refuses, the whole claim is
 * declined and the call keeps the dynInvoke lowering it had before. */
function lowerDynEmitterReceiverCall(L: Lowerer, call: ts.CallExpression,
  access: ts.PropertyAccessExpression, recv: IrExpr): IrExpr | null {
  const member = access.name.text;
  if (!DYN_EMITTER_RECEIVER_METHODS.has(member)) return null;
  if (call.questionDotToken || access.questionDotToken) return null;
  if (call.arguments.some((a) => ts.isSpreadElement(a))) return null;
  const nameArg = call.arguments[0];
  if (nameArg === undefined) return null;
  const literalName = ts.isStringLiteralLike(nameArg);
  const info = L.classes.get(RUNTIME_EMITTER_CLASS);
  if (info === undefined) return null;
  const loc = locOf(call);
  const ctx = L.ctx;
  const fresh = (base: string): string => {
    const count = ctx.localCounters.get(base) ?? 0;
    ctx.localCounters.set(base, count + 1);
    return `${base}.${count}`;
  };
  const localId = fresh("%dynem");
  ctx.locals.push({ id: localId, name: "%dynem", type: DYN, mutable: false, boxed: true });
  const ref: IrExpr = { kind: "varRef", localId, type: DYN, loc };
  // The emitter of the boxed instance: its ScrEmitter prefix, or the hidden slot of a class grafted
  // with the emitter API (only evaluated once the emitterApi test below held).
  const emitterRecv: IrExpr = {
    kind: "libCall", fn: "emitter.fromDyn", args: [ref], type: { kind: "object", className: RUNTIME_EMITTER_CLASS }, loc,
  };
  // The emitter arm, probed: a refusal (or any diagnostic) declines the claim.
  const probe = (run: () => IrExpr | null): IrExpr | null => {
    const savedSink = L.diagSink;
    const captured: typeof L.diags = [];
    L.diagSink = captured;
    let emitter: IrExpr | null;
    try {
      emitter = run();
    } catch (e) {
      L.diagSink = savedSink;
      if (e instanceof PoisonError) {
        if (process.env["SCRIPTC_DYNEMIT_WHY"] !== undefined) {
          console.error(`[dynemit] '${member}' refused: ${captured.map((d) => d.message).join(" | ")}`);
        }
        return null;
      }
      throw e;
    }
    L.diagSink = savedSink;
    if (emitter === null || captured.length > 0) {
      if (process.env["SCRIPTC_DYNEMIT_WHY"] !== undefined) {
        console.error(`[dynemit] '${member}': ${emitter === null ? "the emitter arm declined" : "the emitter arm diagnosed: " + captured.map((d) => d.message).join(" | ")}`);
      }
      return null;
    }
    return emitter.type.kind === "dyn"
      ? emitter
      : emitter.type.kind === "void"
        ? { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: emitter, loc }], result: dynUndefinedExpr(loc), type: DYN, loc }
        : emitter.type.kind === "object"
          // The chaining forms answer `this`: the RECEIVER box itself (identity, and for a class grafted
          // with the emitter API the instance, not the hidden emitter the arm ran on).
          ? { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: emitter, loc }], result: ref, type: DYN, loc }
          : { kind: "dynFrom", value: emitter, type: DYN, loc };
  };
  const dynArmArgs = (nameValue: IrExpr): IrExpr[] => [
    nameValue,
    ...call.arguments.slice(1).map((a) => L.lowerExprExpecting(a, DYN)),
  ];
  const test: IrExpr = {
    kind: "dynTest", test: "class", className: RUNTIME_EMITTER_CLASS, member, value: ref, type: BOOL, loc,
  };
  if (literalName) {
    const emitterArm = probe(() => lowerEmitterMethodCall(L, call, access, info, undefined, emitterRecv));
    if (emitterArm === null) return null;
    const dynArm: IrExpr = {
      kind: "dynInvoke",
      recv: ref,
      method: member,
      calleeName: v8CallSite(access),
      args: lowerDynCallArgs(L, call.arguments),
      type: DYN,
      loc,
    };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId, init: recv, loc }],
      result: { kind: "ternary", cond: test, then: emitterArm, else_: dynArm, type: DYN, loc },
      type: DYN,
      loc,
    };
  }
  // A computed event name (a dyn value, or a string the program does not
  // spell): the name is converted once (ToString, as the registry keys
  // it), then dispatched over the program's closed set of literal names.
  // Each arm is the static lowering for that literal; the default arm
  // keeps a name nothing in the program emits (lowerUnnamedEmitterCall).
  const nameLocalId = fresh("%dynnm");
  ctx.locals.push({ id: nameLocalId, name: "%dynnm", type: DYN, mutable: false });
  const nameRef: IrExpr = { kind: "varRef", localId: nameLocalId, type: DYN, loc };
  const strLocalId = fresh("%dynns");
  ctx.locals.push({ id: strLocalId, name: "%dynns", type: STRING, mutable: false });
  const strRef: IrExpr = { kind: "varRef", localId: strLocalId, type: STRING, loc };
  const names = emitterEventNames(L);
  let chain: IrExpr | null = probe(() => lowerUnnamedEmitterCall(L, call, member, emitterRecv, strRef, loc));
  if (chain === null) return null;
  for (let i = names.length - 1; i >= 0; i--) {
    const arm = probe(() => lowerEmitterMethodCall(L, call, access, info, undefined, emitterRecv, names[i]!));
    if (arm === null) return null;
    chain = {
      kind: "ternary",
      cond: { kind: "strEq", negated: false, left: strRef, right: { kind: "strLit", value: names[i]!, type: STRING, loc }, type: BOOL, loc },
      then: arm,
      else_: chain,
      type: DYN,
      loc,
    };
  }
  const dynArm: IrExpr = {
    kind: "dynInvoke",
    recv: ref,
    method: member,
    calleeName: v8CallSite(access),
    args: dynArmArgs(nameRef),
    type: DYN,
    loc,
  };
  const named: IrExpr = {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: strLocalId, init: { kind: "libCall", fn: "dyn.toStringCoerce", args: [nameRef], type: STRING, loc }, loc }],
    result: chain,
    type: DYN,
    loc,
  };
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId, init: recv, loc },
      { kind: "varDecl", localId: nameLocalId, init: L.lowerExprExpecting(nameArg, DYN), loc },
    ],
    result: { kind: "ternary", cond: test, then: named, else_: dynArm, type: DYN, loc },
    type: DYN,
    loc,
  };
}

/** SCRIPTC_MCALL_WHY probe: which arm declined a dyn-receiver method call,
 * and where. The two arms that matter are `byname` (the receiver IS a dyn
 * value and the fence set claimed the name — the shape that hid
 * `Long.prototype.sub`, `splice` and `hasOwnProperty` behind a
 * not-supported message for a capability the runtime had) and `fence`
 * (the terminal method-call refusal, with the receiver's checker type).
 * Reading the two together on a real build is what tells a by-NAME
 * refusal apart from a by-CAPABILITY one, which the diagnostic text
 * cannot. */
/** WHY the runtime-length `fn.apply(thisArg, pack)` arm did or did not
 * take, under SCRIPTC_APPLYPACK_WHY=1 — the union-slot instrument's
 * discipline, one call site over. The gate has five independent reasons to
 * decline and the fence text names none of them, so a reader who reaches
 * the refusal cannot tell a non-dyn PARAMETER (the one divergence this arm
 * must not import) from a receiver that never lowered at all. */
function applyPackWhy(node: ts.Node, verdict: string): void {
  if (process.env["SCRIPTC_APPLYPACK_WHY"] === undefined) return;
  const sf = node.getSourceFile();
  const lc = sf.getLineAndCharacterOfPosition(node.getStart());
  process.stderr.write(
    `APPLYPACK ${sf.fileName}:${lc.line + 1}:${lc.character + 1} ${verdict} :: ${node.getText().slice(0, 60).replace(/\s+/g, " ")}
`,
  );
}

function mcallWhy(arm: string, node: ts.Node, key: string, extra?: () => string): void {
  if (process.env["SCRIPTC_MCALL_WHY"] === undefined) return;
  const sf = node.getSourceFile();
  const lc = sf.getLineAndCharacterOfPosition(node.getStart());
  const tail = extra ? ` recv=${extra()}` : "";
  process.stderr.write(
    `MCALL ${arm} ${key} ${sf.fileName}:${lc.line + 1}:${lc.character + 1}${tail} :: ${node.getText().slice(0, 60).replace(/\s+/g, " ")}\n`,
  );
}

/** A PLAIN READ CHAIN — an identifier, or a dotted chain of names rooted
 * at one (`wb`, `wb.writeBehind`). Re-lowering one of these is free of
 * side effects, which is what licenses the adopted-instance probe to
 * lower the receiver a second time. Optional chaining stays out: its
 * guard belongs to the chain lowering, not to a probe. */
export function plainReadChain(recv: ts.Expression): boolean {
  let n: ts.Expression = recv;
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  while (ts.isPropertyAccessExpression(n) && n.questionDotToken === undefined) {
    n = n.expression;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
  }
  return ts.isIdentifier(n);
}

/** The Annex B B.2.2 "HTML wrapper" half of String.prototype — thirteen
 * methods that are ONE operation (CreateHTML: wrap the receiver in a tag,
 * optionally with one attribute whose value has its `"` escaped).
 *
 * They matter far out of proportion to their usefulness because their
 * NAMES are ordinary. `sub` is `mul`'s partner in every 64-bit integer
 * library; `link`, `big`, `small`, `fixed` and `bold` collide just as
 * easily. A dyn receiver calling one of these is almost never a string —
 * it is `Long.prototype.sub` reached through the prototype chain — and
 * while the name appeared ONLY in the fence set below, every such call
 * refused on the name alone. Six of zapo's traps were exactly that: the
 * bundled `long` library's `this.sub(e)`, `r.sub(f)`, `n.mul(t).sub(this)`,
 * refused because `String.prototype.sub` exists. Renaming the method to
 * `zub` in an otherwise byte-identical program compiled clean — that is
 * the whole control, and nothing about 64-bit arithmetic is in it.
 *
 * So they take the receiver-kind dispatch instead (DYN_DISPATCH_METHODS):
 * on a dyn STRING the runtime runs the REAL Annex B method, on every
 * other kind the own-member/prototype-chain call JS specifies. Declared
 * once here and spread into both sets — the fence set still lists them
 * (the dispatch claim runs first), exactly as filter/flatMap are. */
export const STRING_HTML_METHODS = [
  "anchor", "big", "blink", "bold", "fixed", "fontcolor", "fontsize",
  "italics", "link", "small", "strike", "sub", "sup",
] as const;

/** Prototype method names of the checked-dynamic tree-representable kinds (String, Array,
 * Object, Function, Number prototypes): a dyn receiver call on one of
 * these could be a REAL method on a real value, which a stored-member
 * read would silently mis-answer — they keep the fence. Everything else
 * is own-property-or-throw for every dyn value (the honest dynCall). */
const DYN_PROTO_METHOD_NAMES = new Set<string>([
  // Object.prototype
  "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "toString", "valueOf",
  // Function.prototype
  "apply", "bind", "call",
  // Array.prototype (less the dyn-claimed filter/flatMap — still listed:
  // the claim above runs first)
  "at", "concat", "copyWithin", "entries", "every", "fill", "filter", "find", "findIndex", "findLast", "findLastIndex", "flat", "flatMap", "forEach", "includes", "indexOf", "join", "keys", "lastIndexOf", "map", "pop", "push", "reduce", "reduceRight", "reverse", "shift", "slice", "some", "sort", "splice", "toReversed", "toSorted", "toSpliced", "unshift", "values", "with",
  // String.prototype (the shared-name remainder — the string-only set
  // was claimed above). The Annex B HTML wrappers are listed through the
  // shared constant: they are dyn-CLAIMED (the dispatch set below) and
  // the claim runs first — the filter/flatMap arrangement.
  ...STRING_HTML_METHODS,
  "isWellFormed", "localeCompare", "normalize", "toLocaleLowerCase", "toLocaleUpperCase", "toWellFormed",
  // Number.prototype
  "toExponential", "toFixed", "toPrecision",
]);

/** The SHARED prototype names scr_dyn_invoke dispatches at runtime (the
 * subset of DYN_PROTO_METHOD_NAMES with a receiver-kind dispatch): the
 * runtime runs the real method for the receiver's kind, throws Node's
 * is-not-a-function where the kind's prototype lacks the name, and
 * fences LOUDLY on real-but-unimplemented pairs. */
export const DYN_DISPATCH_METHODS = new Set<string>([
  // The Annex B String.prototype HTML wrappers: the real method on a dyn
  // STRING receiver (scr_dyn_invoke's CreateHTML), the ordinary
  // own-member/prototype-chain call on every other kind — which is what
  // `Long.prototype.sub` needs and what the fence-only listing denied it.
  ...STRING_HTML_METHODS,
  "apply", "bind", "call",
  // Object.prototype.hasOwnProperty — the one Object.prototype METHOD
  // every dyn kind inherits, and the same question Object.hasOwn(o, k)
  // already answers statically (scr_dyn_has_own is the shared body). An
  // OBJ whose own table holds a `hasOwnProperty` shadows it, and a
  // null-prototype dictionary inherits nothing, which is why the claim
  // is a runtime DISPATCH and not a fold.
  "hasOwnProperty",
  // The two other Object.prototype methods every dyn kind inherits; the intrinsic prototype values (Object.getPrototypeOf) carry
  // them as native function values, and a plain object answers through the runtime object-prototype table.
  "isPrototypeOf", "propertyIsEnumerable",
  // Object.prototype.toLocaleString -- Invoke(this, "toString") on a string, boolean or object, the Date
  // handle's real formatter (locale and options included), and the loud ladder on a number or an array.
  "toLocaleString",
  // Object.prototype.valueOf -- the OTHER Object.prototype method every
  // dyn kind inherits, and one no receiver kind overrides observably:
  // Node answers the receiver itself for objects, arrays and functions,
  // and the primitive for a string/number/boolean. Fenced by name before
  // this line, so `s.valueOf()` refused while `s[k]()` -- which cannot
  // consult a frontend table at all -- reached the runtime and answered.
  // The two spellings must not disagree about a name Node answers for
  // every kind, so it dispatches like hasOwnProperty and from the same
  // place (dyn_object_proto_method).
  "valueOf",
  "push", "pop", "shift", "unshift", "slice", "splice", "at",
  // fill and copyWithin joined the routed set when the ARR arm started
  // ANSWERING them. They were the two names that sat in
  // `dyn_arr_proto_unimpl` while the static-copy guard also named them, so
  // two of that guard's nine arms were unreachable (estado-fence.md §3.2)
  // and `<dyn>.fill(0)` was an SC1090 compile fence for a capability that
  // did not exist. It exists now, so the fence would be the other failure
  // mode this board keeps finding — a refusal in front of a working
  // implementation. Routing can only move cells TRAP -> MATCH here: the
  // dotted spelling refused at COMPILE time before, so no program that
  // compiles today changes answer. On a non-ARR dyn the name meets the
  // same loud ladder every other routed in-place name meets
  // (scr_dyn_bytes_proto_name lists both for BYTES).
  "fill", "copyWithin",
  "indexOf", "lastIndexOf", "includes", "join", "concat", "reverse", "sort",
  "forEach", "map", "filter", "some", "every", "find", "findIndex",
  // reduce / reduceRight / findLast / findLastIndex / toReversed / toSorted /
  // with joined the routed set when the runtime started ANSWERING them for
  // an untyped array and a typed array (scr_dyn_invoke.c's ARR arm and
  // scr_json.c's tbm_* block). They sat in DYN_PROTO_METHOD_NAMES alone, so
  // the dotted spelling was an SC1090 build refusal for a capability the
  // computed spelling already reached as a loud throw. Routing can only
  // move cells REFUSE -> MATCH: every other receiver kind answers the same
  // is-not-a-function / own-member call it answered for `map`.
  "reduce", "reduceRight", "findLast", "findLastIndex", "toReversed", "toSorted", "with", "flat", "toSpliced",
  // The ArrayBuffer box's own methods (the value `x.buffer` answers):
  // slice is routed above; resize answers V8's incompatible-receiver
  // TypeError and transfer/transferToFixedLength refuse by name. No
  // prototype the fence lists declares them, so routing adds nothing but the
  // accounting the dispatch test asks for.
  "resize", "transfer", "transferToFixedLength",
  // Number.prototype.toFixed: the same runtime formatter the typed spelling
  // calls; every non-number kind meets the not-a-function ladder.
  "toFixed",
  // Its siblings: the exact-value formatters (scr_num_to_exponential_digits,
  // scr_num_to_precision) behind the same dispatch.
  "toExponential", "toPrecision",
  // String.prototype names the dyn String arm now runs through scr_dyn_str_ext_hook (scr_regex.c): the dot spelling reaches it instead of
  // refusing by name.
  "isWellFormed", "toWellFormed", "toLocaleLowerCase", "toLocaleUpperCase", "localeCompare",
  // The native-handle receiver surface (SCR_DYN_HANDLE — req/res/socket
  // boxed through the checked-dynamic boundary): these names dispatch on
  // the runtime kind so a boxed IncomingMessage/ServerResponse/Socket
  // routes onto the same entry points the static lowerings use (modeled
  // members) or the loud not-supported ladder (real-but-unmodeled ones).
  // On every other dyn kind they answer exactly what the stored-member
  // path answered (OBJ own members call; the rest throw Node's
  // is-not-a-function).
  "on", "once", "addListener", "removeListener", "off", "removeAllListeners",
  "emit", "prependListener", "prependOnceListener", "listeners", "listenerCount",
  "write", "end", "destroy", "pipe", "unpipe", "resume", "pause",
  "setEncoding", "setDefaultEncoding", "setTimeout", "read", "isPaused",
  "writeHead", "setHeader", "getHeader", "hasHeader", "removeHeader",
  "getHeaders", "getHeaderNames", "appendHeader", "flushHeaders",
  "writeContinue", "writeEarlyHints", "cork", "uncork", "addTrailers",
  "ref", "unref", "address", "setNoDelay", "setKeepAlive", "connect",
  "resetAndDestroy", "destroySoon",
  // The Agent handle's own member (no other dyn prototype declares it,
  // so the remainder keeps the stored-member answers).
  "getName",
  // The netServer half of the handle surface (`let server; server =
  // createServer(...)` — the handle lives in a dyn binding whose
  // closures the checker cannot narrow): listen/close dispatch onto the
  // server ops; no other dyn prototype declares either name, so the
  // remainder keeps the stored-member answers.
  "listen", "close",
  // Promise.prototype (SCR_DYN_PROMISE receivers): the reaction trio
  // rides the fiber machinery (scr_dyn_promise_then); on every other dyn
  // kind then/catch/finally answer the stored-member path (OBJ own
  // members call, the rest throw Node's is-not-a-function).
  "then", "catch", "finally",
  // The h2 session/stream half (SCR_DYNH_H2_SESSION/STREAM — boxed
  // through a mustCall-wrapped listener's parameter): request/respond
  // and the stream/session methods dispatch onto the http2 ops. Names
  // shared with the http/net surface (write/end/close/on/...) are
  // already above; these are the h2-only additions.
  "respond", "respondWithFile", "respondWithFD", "pushStream",
  "request", "sendTrailers", "priority", "settings", "goaway", "ping",
  "additionalHeaders", "altsvc", "origin",
]);

/** STR_METHODS ∪ the regex-form names, MINUS everything Array (or any
 * other dyn kind's prototype) also declares. */
const DYN_STRING_ONLY_METHODS = new Set([
  "charCodeAt", "charAt", "startsWith", "endsWith", "substring", "substr", "repeat",
  "trim", "trimStart", "trimEnd", "split", "padStart", "padEnd",
  "toLowerCase", "toUpperCase", "normalize", "replace", "replaceAll", "match", "matchAll",
  "search", "codePointAt",
]);

/** `Array.isArray(v)` — a real runtime test on `unknown` values (the checked-dynamic tree's
 * array kind: dyn arrays answer true, bytes/objects/scalars false — exactly
 * JS, Uint8Array included), a compile-time constant on statically-typed
 * ones (an `T[]` value IS an array, every other static kind is not; folded
 * only over side-effect-free reads, the `in`-operator discipline; unions
 * fence with the narrow-first hint). Null when the callee isn't THE
 * stdlib Array.isArray, so the chain keeps trying. */
  function lowerArrayIsArrayCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.stdlibGlobalMember(access, "Array") !== "isArray") return null;
    if (call.arguments.length !== 1) return null; // the stdlib chokepoint fences
    const argNode = call.arguments[0]!;
    const arg = L.lowerExpr(argNode);
    const loc = locOf(call);
    if (arg.type.kind === "dyn") {
      return { kind: "dynTest", test: "array", value: arg, type: BOOL, loc };
    }
    if (arg.type.kind === "union") {
      // A union answers by its RUNTIME TAG: true iff the active arm is an
      // array kind (bytes arms answer false — Array.isArray(new Uint8Array)
      // is false in JS too). One array arm compiles to the plain tag test
      // (`Array.isArray(tlds)` on `string | readonly string[]` — the
      // narrowing test tsc's control flow then builds on); several array
      // arms OR their tag tests, and zero arms fold to false — both only
      // over side-effect-free reads (the operand re-evaluates/drops, the
      // `in`-operator fold discipline). dyn/caught/jsval arms have no
      // static tag answer and keep the narrow-first fence.
      const def = L.unions.get(arg.type.unionId);
      const opaque = !def || def.arms.some((a) => a.kind === "dyn" || a.kind === "caught" || a.kind === "jsval");
      const arrayTags = def ? def.arms.flatMap((a, i) => (L.isJsArrayType(a) ? [i] : [])) : [];
      const freeRead = arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet";
      if (!opaque && arrayTags.length === 1) {
        return { kind: "unionIsTag", unionId: arg.type.unionId, tag: arrayTags[0]!, negated: false, value: arg, type: BOOL, loc };
      }
      if (!opaque && freeRead && arrayTags.length === 0) {
        return { kind: "boolLit", value: false, type: BOOL, loc };
      }
      if (!opaque && freeRead && arrayTags.length > 1) {
        return arrayTags
          .map((tag): IrExpr => ({ kind: "unionIsTag", unionId: (arg.type as { unionId: string }).unionId, tag, negated: false, value: arg, type: BOOL, loc }))
          .reduce((left, right) => ({ kind: "logical", op: "||", left, right, type: BOOL, loc }));
      }
      L.unsupported(
        "SC1090",
        argNode,
        `Array.isArray on '${L.fmt(arg.type)}' values (narrow first: check a discriminant field, or compare with '!== undefined'/'!== null' for unit arms)`,
      );
    }
    if (arg.type.kind === "jsval" || arg.type.kind === "caught") return null;
    if (arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet") {
      return { kind: "boolLit", value: L.isJsArrayType(arg.type), type: BOOL, loc };
    }
    L.unsupported(
      "SC1090",
      call,
      "statically-decided Array.isArray on computed arguments (bind the value to a variable first)",
    );
  }

/** node:util/types' `isDate` / `isMap` / `isSet` (named import, destructured
 * require, or member binding of `require('util/types')`). Node answers by the
 * object's internal slot, which is exactly what the runtime tags are, so the
 * answer is the one `x instanceof Date|Map|Set` gives: a real tag test on a
 * dyn value, the arm tags of a union, constant true for a plain read of the
 * statically-typed kind, constant false for every other static kind (the
 * operand still evaluated). A union with a dyn/jsval arm, and a computed
 * operand of the matching kind, keep the member fence: a loud refusal beats a
 * guessed answer. Null for any other member so the chain keeps trying. */
function lowerUtilTypesCall(L: Lowerer, call: ts.CallExpression, bi: { module: string; member: string }, loc: SrcLoc): IrExpr | null {
  if (bi.module !== "util/types") return null;
  const kinds: Record<string, { test: "date" | "map" | "set"; arm: string }> = {
    isDate: { test: "date", arm: "date" },
    isMap: { test: "map", arm: "map" },
    isSet: { test: "set", arm: "set" },
  };
  const k = kinds[bi.member];
  if (k === undefined || call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) return null;
  const argNode = call.arguments[0]!;
  const arg = L.lowerExpr(argNode);
  if (arg.type.kind === "dyn") return { kind: "dynTest", test: k.test, value: arg, type: BOOL, loc };
  const falseE: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
  const free = arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet";
  const dropped = (): IrExpr =>
    pureReemittable(arg) || arg.kind === "unitLit"
      ? falseE
      : { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: arg, loc }], result: falseE, type: BOOL, loc };
  if (arg.type.kind === "union") {
    const def = L.unions.get(arg.type.unionId);
    if (def !== undefined && !def.arms.some((a) => a.kind === "dyn" || a.kind === "jsval" || a.kind === "caught")) {
      const tags = def.arms.flatMap((a, i) => (a.kind === k.arm ? [i] : []));
      if (tags.length > 0) return armTagsTest(L, arg, tags, loc);
      return dropped();
    }
  } else if (arg.type.kind === k.arm) {
    if (free) return { kind: "boolLit", value: true, type: BOOL, loc };
  } else if (arg.type.kind !== "jsval" && arg.type.kind !== "caught") {
    return dropped();
  }
  L.noLowering(`util/types.${bi.member} of '${L.fmt(arg.type)}'`, call, "bind the operand to a variable of a narrower type first");
}

/** `ArrayBuffer.isView(v)` — the THIRD line of the payload-normalising
 * idiom whose first two lines already lower (`u instanceof Uint8Array`
 * and `u instanceof ArrayBuffer` over an `unknown`, lowerInstanceOf's dyn
 * arms). It answers the same way, off the same runtime tag, and needs no
 * new IR node, runtime helper or emitter arm: `dynTest test:"bytes"` is
 * the existing SCR_DYN_BYTES kind compare.
 *
 * The answer is EXACT rather than approximate, and only because the dyn
 * tree carries exactly two byte flavors (DYN_BYTES_KINDS: u8 →
 * SCR_DYN_BYTES, buf → SCR_DYN_ARRBUF) and isDynBytes is the one gate a
 * bytes value crosses on. So a dyn value is a VIEW iff its kind is
 * SCR_DYN_BYTES — Node-exact, Buffer included (a Buffer is a Uint8Array
 * there and rides the same kind here), and false for the ArrayBuffer
 * flavor exactly as `ArrayBuffer.isView(new ArrayBuffer(8))` is false.
 *
 * Statically-typed operands fold, and the fold is exact for the same
 * reason from the other end: every typed array AND DataView maps to
 * `bytes` (types.ts maps DataView to bytesOf("u8") — one view
 * representation), and `bytes<buf>` is the sole non-view member of the
 * family. Folded only over side-effect-free reads, the `in`-operator /
 * isArray discipline.
 *
 * Everything else — unions with bytes arms, jsval, caught, computed
 * operands — is left to the standing SC2020 member fence deliberately:
 * a loud refusal beats a guessed answer, and no shape here needs one.
 * Null when the callee isn't THE stdlib ArrayBuffer.isView. */
  function lowerArrayBufferIsViewCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.stdlibGlobalMember(access, "ArrayBuffer") !== "isView") return null;
    if (call.arguments.length !== 1) return null; // the stdlib chokepoint fences
    const argNode = call.arguments[0]!;
    // The type is probed BEFORE anything is lowered, and the two shapes
    // this answers for are the only ones that get lowered at all. Every
    // other operand leaves this function having built nothing, so the
    // fence path below re-lowers nothing either — the `??` chain's
    // convention is to tolerate a second lowering after a null, and there
    // is no reason to spend one here.
    const argT = L.mapTypeOf(L.typeOf(argNode));
    // Operands that cannot be a view at all (a string, number, record,
    // array, a union with no bytes arm): constantly false, the operand still
    // evaluated for its effects. A union WITH bytes arms tests their tags.
    if (argT !== null && argT.kind !== "dyn" && argT.kind !== "bytes" && argT.kind !== "jsval") {
      const loc0 = locOf(call);
      const falseE: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc: loc0 };
      const arg0 = L.lowerExpr(argNode);
      if (arg0.type.kind === "union") {
        const def = L.unions.get(arg0.type.unionId);
        const tags = def ? def.arms.flatMap((a, i) => (a.kind === "bytes" && a.elem !== "buf" ? [i] : [])) : [];
        if (def && tags.length > 0 && pureReemittable(arg0)) {
          let cond: IrExpr | null = null;
          for (const tag of tags) {
            const t: IrExpr = { kind: "unionIsTag", unionId: arg0.type.unionId, tag, negated: false, value: arg0, type: BOOL, loc: loc0 };
            cond = cond === null ? t : { kind: "logical", op: "||", left: cond, right: t, type: BOOL, loc: loc0 };
          }
          return cond;
        }
        if (def && tags.length > 0) L.noLowering("ArrayBuffer.isView of a union operand that isn't a plain read", call);
      } else if (arg0.type.kind === "bytes") {
        // fallthrough handled below via re-probe is not possible here
        L.noLowering("ArrayBuffer.isView", call);
      }
      return pureReemittable(arg0) || arg0.kind === "unitLit"
        ? falseE
        : { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: arg0, loc: loc0 }], result: falseE, type: BOOL, loc: loc0 };
    }
    // An operand the checker types `any` (an untyped JS parameter) maps to
    // nothing but LOWERS checked-dynamic: it takes the dyn arm below.
    if (argT !== null && argT.kind !== "dyn" && argT.kind !== "bytes") return null;
    const arg = L.lowerExpr(argNode);
    const loc = locOf(call);
    if (arg.type.kind === "dyn") {
      return { kind: "dynTest", test: "view", value: arg, type: BOOL, loc };
    }
    if (
      arg.type.kind === "bytes" &&
      (arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet")
    ) {
      return { kind: "boolLit", value: arg.type.elem !== "buf", type: BOOL, loc };
    }
    // Probed as one of the two and lowered to neither — a computed
    // `bytes` operand (folding it would DROP the call, the fold
    // discipline's whole point) or a bridge out of dyn. Committed now, so
    // say so here rather than returning null and lowering twice; the
    // wording is the member fence's own.
    L.noLowering("ArrayBuffer.isView", call);
  }

/** Predicate declarations currently being inlined — re-entrancy guard
 * (a self-recursive guard body would otherwise inline forever). */
const inliningPredicates = new Set<ts.Symbol>();

/** `p(err)` where err is a CATCH BINDING and p a top-level type-guard
 * `(x: unknown) => x is T` whose body is a single `return <expr>;`: lowers
 * <expr> in the caller with the parameter aliased to the caught local.
 * Null when the callee isn't that shape (ordinary paths — and their
 * caught-argument fences — apply). */
  function lowerCaughtPredicateCall(L: Lowerer, call: ts.CallExpression,
    caughtLocal: IrLocal,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    const callee = call.expression;
    if (!ts.isIdentifier(callee)) return null;
    const symbol = L.resolveValueSymbol(callee);
    const decl = symbol ? L.checker.declarationsOf(symbol).find(ts.isFunctionDeclaration) : undefined;
    if (!symbol || !decl || !decl.body) return null;
    if (!decl.type || !ts.isTypePredicateNode(decl.type)) return null;
    if (decl.parameters.length !== 1) return null;
    const param = decl.parameters[0]!;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return null;
    const paramSymbol = L.checker.getSymbolAtLocation(param.name);
    if (!paramSymbol) return null;
    const ret = decl.body.statements.length === 1 ? decl.body.statements[0] : undefined;
    if (!ret || !ts.isReturnStatement(ret) || !ret.expression) {
      L.unsupported(
        "SC1090",
        call,
        `the type-guard '${callee.text}' on a catch binding (only single-'return' guard bodies inline over the caught value)`,
      );
    }
    if (inliningPredicates.has(symbol)) {
      L.unsupported("SC1090", call, `the self-recursive type-guard '${callee.text}' on a catch binding`);
    }
    inliningPredicates.add(symbol);
    L.scopes.push(new Map([[paramSymbol, caughtLocal]]));
    try {
      const result = L.lowerExpr(ret.expression);
      return L.ensureBool(result, ret.expression);
    } finally {
      L.scopes.pop();
      inliningPredicates.delete(symbol);
    }
  }

/** Radix-free `.toString()` on a PRIMITIVE receiver: numbers take the
   * STATIC JS-exact number formatter — the same `toString` node templates
   * and String(n) lower to (Number::toString with radix 10 IS that
   * conversion, per spec) — booleans the "true"/"false" texts, and strings
   * the identity read (String.prototype.toString returns `this`). The
   * explicit-radix number form keeps its island lowering (ISLAND_SURFACE);
   * null for other receivers, argument shapes, or non-lib members (a
   * user's own `.toString` takes the ordinary paths). */
  export function lowerNumberToStringCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    const recvKind = L.mapTypeOf(L.typeOf(access.expression))?.kind;
    if (access.name.text === "toLocaleString" && recvKind === "bigint" && L.isStdlibMember(access)) {
      if (call.arguments.length > 2 || call.arguments.some((x) => ts.isSpreadElement(x))) {
        L.noLowering(`BigInt.prototype.toLocaleString with ${call.arguments.length} arguments`, call);
      }
      return lowerNumberLocaleFormat(L, L.lowerExpr(access.expression), call.arguments[0], call.arguments[1], locOf(call), true);
    }
    if (access.name.text !== "toString" || call.arguments.length > 1) return null;
    // `b.toString()` / `b.toString(16)` on a bigint: the DIGITS, no `n`
    // suffix (that belongs to inspect). A non-literal radix is fine — the
    // runtime takes it as a value.
    if (recvKind === "bigint" && L.isStdlibMember(access)) {
      const recvBig = L.lowerExpr(access.expression);
      const radix = call.arguments[0]
        ? L.lowerExprExpecting(call.arguments[0], F64)
        : ({ kind: "numLit", value: 10, type: F64, loc: locOf(call) } as IrExpr);
      return { kind: "libCall", fn: "big.str", args: [recvBig, radix], type: STRING, loc: locOf(call) };
    }
    if (call.arguments.length !== 0) return null;
    if (recvKind !== "f64" && recvKind !== "bool" && recvKind !== "string") return null;
    if (!L.isStdlibMember(access)) return null;
    const operand = L.lowerExpr(access.expression);
    if (operand.type.kind === "string") return operand; // identity, receiver evaluated
    if (operand.type.kind !== "f64" && operand.type.kind !== "bool") return null;
    return { kind: "toString", operand, type: STRING, loc: locOf(call) };
  }

/** Radix-free `.toString()` on a UNION receiver whose every arm has one
   * (string identity, JS-exact number/bool texts, the Buffer arm's utf8
   * decode — Node's default encoding — and a plain data RECORD arm): the
   * per-union ToString helper dispatches on the tag, so
   * `chunk.toString()` over the ngrok `Buffer | string` listener param
   * needs no narrowing. Unit-armed unions stay out — `(undefined)
   * .toString()` THROWS in JS, and claiming it here would silently print
   * "undefined" instead. Null for other receivers/arms (the narrow-first
   * fences stay).
   *
   * THE RECORD ARM is zapo's `Long` (`spec/proto/index.d.ts:45`,
   * `number | { low; high; unsigned; toNumber() }`) — the receiver at
   * `client/events/business.ts:47`, refused as SC2020 until the shape
   * grew a hidden per-instance toString slot. The reason the arm could
   * not be admitted before was measured and it was not the helper: the
   * three UNFENCED spellings of the same operation on the same type
   * (`String(x)`, `` `${x}` ``, `x + ''`) already answered
   * "[object Object]", so admitting the arm would have made the fenced
   * spelling agree with the WRONG one rather than add an answer. The slot
   * moves all four together — recordArmStringable is the ONE predicate
   * both spellings ask, and it arms the shape — so the arm is now an
   * answer, not an agreement. */
  export function lowerUnionToStringCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "toString" || call.arguments.length !== 0) return null;
    const recvT = L.mapTypeOf(L.typeOf(access.expression));
    if (recvT?.kind !== "union") return null;
    if (!L.isStdlibMember(access)) return null;
    const def = L.unions.get(recvT.unionId);
    const stringable = def?.arms.every(
      (a) =>
        a.kind === "string" || a.kind === "f64" || a.kind === "bool" ||
        (a.kind === "bytes" && a.elem === "u8") ||
        a.kind === "map" || a.kind === "set" ||
        recordArmStringable(L, a),
    );
    if (!stringable) return null;
    const operand = L.lowerExpr(access.expression);
    if (operand.type.kind !== "union") return null;
    return { kind: "toString", operand, type: STRING, loc: locOf(call) };
  }

/** The element kinds `Array.prototype.join` lowers over — f64, string,
   * bool, and interned unions of those with unit arms (which print EMPTY,
   * exactly as JS joins undefined/null). Declared once so the METHOD
   * spelling below and `ensureString`'s array arm cannot claim different
   * sets of the same operation. */
  function joinableElem(L: Lowerer, elem: IrType): boolean {
    if (elem.kind === "f64" || elem.kind === "string" || elem.kind === "bool") return true;
    if (elem.kind !== "union") return false;
    return (
      L.unions.get(elem.unionId)?.arms.every(
        (a) => a.kind === "f64" || a.kind === "string" || a.kind === "bool" || isUnitType(a),
      ) ?? false
    );
  }

/** `arr.toString()` / `tup.toString()` (stdlib provenance, zero
   * arguments). Array.prototype.toString IS `join(",")` — which is what
   * `${arr}` and `String(arr)` ALREADY lower to (ensureString's array
   * arm). Only the METHOD spelling was missing, and it was missing in
   * two different ways:
   *
   *   `[1,2].toString()`          SC2020 'number[].toString' has no
   *                               lowering — a refusal for an operation
   *                               the conversion spelling next to it
   *                               performs.
   *   `(["a",1] as [string, number]).toString()`
   *                               folded to "[object Object]" through
   *                               lowerDefaultToStringCall's record arm,
   *                               because a tuple IS a record shape with
   *                               `tuple: true`. Node prints "a,1", so
   *                               that one was a SILENT wrong answer.
   *
   * Both answer here, from one entry point, so the two spellings cannot
   * disagree about one operation. A TUPLE is a fixed-shape record, so it
   * snapshots into an array first (lowerTupleReadMethodCall's stance) —
   * inside a LIFTED helper, so the positions are read off a PARAMETER and
   * an effectful receiver is evaluated exactly once.
   *
   * Every decline is "keep the existing answer", never "add a refusal":
   * an element/position kind outside join's set, a union-typed position,
   * or an empty tuple returns null and the caller keeps the SC2020 fence
   * (arrays) or the constant fold (tuples). */
  export function lowerArrayToStringCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "toString" || call.arguments.length !== 0) return null;
    if (!L.isStdlibMember(access)) return null;
    const recvT = L.mapTypeOf(L.typeOf(access.expression));
    if (!recvT) return null;
    const loc = locOf(call);

    if (recvT.kind === "array") {
      if (!joinableElem(L, recvT.elem)) return null;
      const recv = L.lowerExpr(access.expression);
      // The lowered value must really be a static array — an island
      // handle behind an array-typed surface stays jsval and belongs to
      // the island path, never to a static arrIntrinsic (the validator
      // ICE lowerArrayMethodCall guards the same way).
      if (recv.type.kind !== "array" || !joinableElem(L, recv.type.elem)) return null;
      return L.ensureString(recv, call);
    }

    if (recvT.kind !== "record") return null;
    const shape = L.shapes.get(recvT.shapeId);
    if (!shape?.tuple) return null;
    const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
    if (byIndex.length === 0) return null; // `[].toString()` is "" — no positions to read
    const arms: IrType[] = [];
    for (const f of byIndex) {
      // A union POSITION would need its arms folded into the snapshot's
      // own union; lowerTupleReadMethodCall declines the same shape.
      if (f.type.kind === "union") return null;
      if (!arms.some((a) => typeEquals(a, f.type))) arms.push(f.type);
    }
    const elemT: IrType = arms.length === 1 ? arms[0]! : { kind: "union", unionId: L.unions.intern(arms) };
    if (!joinableElem(L, elemT)) return null;
    const recv = L.lowerExpr(access.expression);
    // A UNIFORM tuple's VALUE is a static array (lowerVarDecl's rule, the
    // same probe lowerArrayMethodCall makes one receiver kind over):
    // dispatch follows the VALUE, so those take the array arm and never
    // build a snapshot of a thing that already is one.
    if (recv.type.kind === "array") {
      if (!joinableElem(L, recv.type.elem)) return null;
      return L.ensureString(recv, call);
    }
    if (recv.type.kind !== "record" || recv.type.shapeId !== recvT.shapeId) return null;

    const key = `tupToStr:${typeKey(recv.type)}`;
    let helper = L.widthHelpers.get(key);
    if (!helper) {
      helper = `%tup.tostr.${L.widthHelpers.size}`;
      L.widthHelpers.set(key, helper);
      const recvType = recv.type;
      const param: IrExpr = { kind: "varRef", localId: "t.0", type: recvType, loc };
      const snapshot: IrExpr = {
        kind: "arrayLit",
        elems: byIndex.map((f) => {
          const read: IrExpr = {
            kind: "recordGet", obj: param, shapeId: recvType.shapeId, field: f.name, type: f.type, loc,
          };
          return typeEquals(f.type, elemT) ? read : L.coerceInto(access.expression, read, elemT);
        }),
        type: arrayOf(elemT),
        loc,
      };
      L.liftedFns.push({
        name: helper,
        params: [{ localId: "t.0", name: "t", type: recvType }],
        returnType: STRING,
        locals: [{ id: "t.0", name: "t", type: recvType, mutable: false }],
        body: [{ kind: "return", value: L.ensureString(snapshot, call), loc }],
        loc,
      });
    }
    return { kind: "call", callee: helper, args: [recv], type: STRING, loc };
  }

/** `x.toString()` resolving to Object.prototype.toString (stdlib
   * provenance, zero arguments) on a RECORD or program-class receiver:
   * the spec's default answer is the constant "[object Object]". Records
   * carry no method storage at all, and a class receiver folds only when
   * neither its chain nor ANY subclass declares toString (dynamic
   * dispatch could reach an override otherwise — and a resolved override
   * is the USER's symbol, which never lands here). Pure receivers elide
   * evaluation; effectful ones evaluate through an interned identity
   * helper so the receiver's effects keep their place. */
  export function lowerDefaultToStringCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "toString" || call.arguments.length !== 0) return null;
    if (!L.isStdlibMember(access)) return null;
    const recvT = L.mapTypeOf(L.typeOf(access.expression));
    if (!recvT) return null;
    if (recvT.kind === "object") {
      const info = L.classes.get(recvT.className);
      // Runtime-provided classes (Error, EventEmitter, streams) have real
      // toString stories of their own — only source-declared classes fold.
      if (!info || !info.decl) return null;
      if (L.findMethodOn(info, "toString") !== null) return null;
      if (L.overrideBelow(info, "toString")) return null;
      if (findGenericMethodOn(L, info, "toString") !== null) return null;
    } else if (recvT.kind !== "record") {
      return null;
    }
    const loc = locOf(call);
    const constant: IrExpr = { kind: "strLit", value: "[object Object]", type: STRING, loc };
    // A record-TYPED receiver whose LOWERED value is still the class
    // instance: the checker sees the structural type (no toString on
    // it, so the member resolves to Object.prototype.toString) while
    // the runtime value carries the class's own toString. Node calls
    // it; folding the constant here is a SILENT wrong answer. Lower
    // once and reuse -- an effectful receiver must not be evaluated
    // twice (lowerUnionToStringCall lowers-and-discards the same way).
    let recv: IrExpr | null = null;
    if (recvT.kind === "record") {
      recv = L.lowerExpr(access.expression);
      const dispatched = classToStringDispatch(L, recv, loc);
      if (dispatched !== null) return dispatched;
      // ... and where the instance HAS a toString this cannot call, the
      // fold is a wrong answer, not a default. Decline, and lowerCall's
      // stdlibMemberFence answers exactly what the OBJECT-receiver
      // spelling of the same call already answers.
      if (classToStringUncallable(L, recv.type)) return null;
      // A MATERIALIZED record — the dynCheck's struct copy of a JS
      // object, a class→record projection — has no class pointer left for
      // the dispatch above, and still carries the source's toString in
      // the shape's HIDDEN per-instance slot. Arm the slot and emit the
      // same ToString node `String(r)` emits, so the two spellings read
      // one slot: NULL in it is still the constant, now decided at run
      // time rather than folded. The receiver is already lowered, so it
      // is evaluated exactly once and the interned identity helper below
      // (which existed only to keep an effectful receiver's effects in
      // place around a CONSTANT) is not needed on this path.
      //
      // TUPLES do not come here for their answer: they print their
      // ELEMENTS, lowerArrayToStringCall answers the joinable ones one
      // rule earlier, and a non-joinable tuple keeps the constant fold it
      // has always had rather than acquiring a slot that has no join in
      // it.
      const shape = L.shapes.get(recv.type.kind === "record" ? recv.type.shapeId : "");
      if (recv.type.kind === "record" && shape && !shape.tuple) {
        L.markToStrSlot(recv.type.shapeId);
        return { kind: "toString", operand: recv, type: STRING, loc };
      }
    }
    // `(<A>{}).toString()` — assertion-wrapped literals and plain reads
    // have nothing to evaluate; pureObjectToStringReceiver widens
    // pureReceiverNode with the empty object literal.
    if (pureObjectToStringReceiver(access.expression)) return constant;
    recv ??= L.lowerExpr(access.expression);
    const key = `objToStr:${typeKey(recv.type)}`;
    let helper = L.widthHelpers.get(key);
    if (!helper) {
      helper = `%obj.tostr.${L.widthHelpers.size}`;
      L.widthHelpers.set(key, helper);
      L.liftedFns.push({
        name: helper,
        params: [{ localId: "o.0", name: "o", type: recv.type }],
        returnType: STRING,
        locals: [{ id: "o.0", name: "o", type: recv.type, mutable: false }],
        body: [{ kind: "return", value: { ...constant }, loc }],
        loc,
      });
    }
    return { kind: "call", callee: helper, args: [recv], type: STRING, loc };
  }

/** The record-typed receiver whose lowered value is a CLASS instance:
   * dispatch to that class's toString instead of folding the default
   * answer. A record-annotated binding, parameter or field does NOT
   * always materialize a record struct -- a class instance assigned to
   * one keeps its class pointer -- and the checker cannot see that,
   * because the STRUCTURAL type it resolves the member against has no
   * toString. Only source-declared classes qualify: a runtime-provided
   * chain (Error, EventEmitter, streams) has no emitted `%X.toString`
   * to call. Null keeps the caller on the existing fold. */
  export function classToStringDispatch(L: Lowerer, recv: IrExpr, loc: SrcLoc): IrExpr | null {
    if (recv.type.kind !== "object") return null;
    const info = L.classes.get(recv.type.className);
    if (!info || (!info.decl && info.protoClass !== true)) return null;
    if (findGenericMethodOn(L, info, "toString") !== null) return null;
    const found = L.findMethodOn(info, "toString");
    if (!found) return null;
    // The builtin root (Error.prototype.toString) is the runtime's one
    // implementation, called as the error.toString libCall that a direct
    // `e.toString()` already lowers to (lower-calls.ts, found.declarer
    // .builtinError). It has no `%Error.toString` function to call or keep
    // reachable, and overriding it is fenced, so no dispatch is needed.
    if (found.declarer.builtinError) {
      return { kind: "libCall", fn: "error.toString", args: [L.upcastTo(recv, "%Error")], type: STRING, loc };
    }
    // An abstract toString with no concrete override below has no
    // implementation to call; a non-string one has no string entry point.
    // Both keep the old answer rather than turning a wrong string into a
    // refusal.
    const virtual = L.overrideBelow(info, "toString");
    if (found.sig.abstract === true && !virtual) return null;
    if (found.sig.ret.kind !== "string") return null;
    // A dispatch the vtable slot's signature cannot carry (a middle class
    // widened) keeps the old answer — the fold declines rather than fences,
    // exactly like the abstract and non-string cases above.
    if (virtual && !virtualViewFitsSlot(L, info, "toString")) return null;
    // `toString(radix?: number)` DOES have a zero-argument entry point in
    // JS -- `String(x)` and `x.toString()` call it with no argument, and
    // the body's `radix ?? 0` is written for exactly that. The emitted C
    // signature is arity-exact, so every declared parameter needs its
    // absent-argument value; `omittedArgFor` mints the same interned
    // undefined arm an ordinary omitted argument gets, so the callee
    // cannot tell this call from `x.toString()` written by hand.
    //
    // Only OMITTABLE parameters have such a value. A REQUIRED one does
    // not: `toString(sep: string)` is not callable with zero arguments in
    // Node either, and inventing an argument for it would answer where
    // the language does not. That keeps the fold.
    const absent: IrExpr[] = [];
    for (const p of found.sig.params) {
      if (p.mode !== "omittable") return null;
      const a = omittedArgFor(L, p.type, loc);
      if (!a) return null;
      absent.push(a);
    }
    if (virtual) {
      L.noteVirtualEdge(info, "toString");
      return { kind: "virtualCall", className: info.def.name, method: "toString",
        args: [L.upcastTo(recv, info.def.name), ...absent], type: STRING, loc };
    }
    L.noteEdge(`%${found.declarer.def.name}.toString`);
    return { kind: "call", callee: `%${found.declarer.def.name}.toString`,
      args: [L.upcastTo(recv, found.declarer.def.name), ...absent], type: STRING, loc };
  }

/** `${obj}` / `String(obj)` / `obj + ''` over a CLASS INSTANCE, which is
   * the SAME operation `obj.toString()` already answers (4141) and the one
   * `ensureString` had no arm for at all: a class receiver fell through
   * every branch to `badType`, so the two spellings of one operation
   * disagreed — one dispatched, the other refused the program.
   *
   * ToPrimitive with the STRING hint is `toString` first, and every
   * qualifying toString here returns a string (classToStringDispatch's own
   * gate), so `valueOf` is never consulted — String() and templates are
   * exactly the dispatch. The DEFAULT hint (`+`) is the other way round
   * and `ensureStringForPlus` asks the valueOf question before it gets
   * here.
   *
   * A class with NO toString anywhere — none of its own, none inherited
   * from a source-declared base, and none on any override below it — has
   * Object.prototype.toString and nothing else, so the constant IS Node's
   * answer; that is the same fold lowerDefaultToStringCall already emits
   * for `x.toString()` on such a class (4141 row 6, the silent control).
   * Anything else — a runtime-provided chain, a generic toString, an
   * abstract one with no concrete override, a non-string return, a
   * required parameter — keeps the fence rather than folding a wrong
   * answer over a toString that exists. */
  export function classInstanceToString(L: Lowerer, recv: IrExpr, loc: SrcLoc): IrExpr | null {
    if (recv.type.kind !== "object") return null;
    const info = L.classes.get(recv.type.className);
    // A paired prototype-class has no declaration node; its toString is the same method.
    if (!info || (!info.decl && info.protoClass !== true)) return null;
    const dispatched = classToStringDispatch(L, recv, loc);
    if (dispatched !== null) return dispatched;
    if (findGenericMethodOn(L, info, "toString") !== null) return null;
    if (L.findMethodOn(info, "toString") !== null) return null;
    if (L.overrideBelow(info, "toString")) return null;
    return { kind: "strLit", value: "[object Object]", type: STRING, loc };
  }

/** A class instance that HAS a toString the dispatch cannot call: an
   * abstract one with no concrete override, a non-string return, a
   * required parameter, a generic one, or a toString declared only BELOW
   * the receiver's static class (no declaration on the base chain, so
   * there is no virtual slot to dispatch through -- measured: emitting the
   * virtualCall anyway is SC9001 "no declaration on the base chain").
   *
   * The OBJECT-receiver spelling already refuses all of these: it returns
   * null and lowerCall's stdlibMemberFence answers SC2020. The RECORD
   * receiver folded "[object Object]" instead, which is a SILENT wrong
   * answer over a toString that exists -- measured on Node v25.9.0,
   * `class NoTs {}` / `class SubTs extends NoTs { toString() }` through a
   * record-annotated binding prints "SubTs(1)" and this printed
   * "[object Object]", and `toString(sep: string)` prints
   * "Req[undefined]2" and this printed "[object Object]" too.
   *
   * A class with NO toString anywhere is NOT this: the constant is its
   * Node answer and classInstanceToString returns it. */
  export function classToStringUncallable(L: Lowerer, t: IrType): boolean {
    if (t.kind !== "object") return false;
    const info = L.classes.get(t.className);
    if (!info || !info.decl) return false;
    return L.findMethodOn(info, "toString") !== null ||
      L.overrideBelow(info, "toString") ||
      findGenericMethodOn(L, info, "toString") !== null;
  }

/** Does this class instance answer `+` through its OWN valueOf? ToPrimitive
   * with the DEFAULT hint asks valueOf FIRST, so `obj + ''` is not the
   * toString dispatch when the class declares one — measured on Node
   * v25.9.0, `"" + {valueOf:()=>42, toString:()=>"TS"}` is "42" while
   * String() of the same object is "TS". Object.prototype.valueOf returns
   * the object itself and so falls through to toString; only a
   * SOURCE-DECLARED one changes the answer, and where there is one the
   * conversion keeps its fence rather than guessing. */
  export function classHasOwnValueOf(L: Lowerer, t: IrType): boolean {
    if (t.kind !== "object") return false;
    const info = L.classes.get(t.className);
    if (!info || !info.decl) return false;
    return L.findMethodOn(info, "valueOf") !== null ||
      findGenericMethodOn(L, info, "valueOf") !== null ||
      L.overrideBelow(info, "valueOf");
  }

  /** `obj.valueOf()` as a dispatch over a CLASS INSTANCE: the same
   * source-declared, concrete method classToStringDispatch calls for
   * toString, with the declared return type. Null (a fence, never a guess)
   * when the method cannot be called from here: generic, runtime-provided,
   * abstract with no concrete override, a vtable slot the view does not fit,
   * or a required parameter. */
  export function classValueOfDispatch(L: Lowerer, recv: IrExpr, loc: SrcLoc): IrExpr | null {
    if (recv.type.kind !== "object") return null;
    const info = L.classes.get(recv.type.className);
    if (!info || (!info.decl && info.protoClass !== true)) return null;
    if (findGenericMethodOn(L, info, "valueOf") !== null) return null;
    const found = L.findMethodOn(info, "valueOf");
    if (!found || found.declarer.builtinError) return null;
    const virtual = L.overrideBelow(info, "valueOf");
    if (found.sig.abstract === true && !virtual) return null;
    if (virtual && !virtualViewFitsSlot(L, info, "valueOf")) return null;
    const absent: IrExpr[] = [];
    for (const p of found.sig.params) {
      if (p.mode !== "omittable") return null;
      const a = omittedArgFor(L, p.type, loc);
      if (!a) return null;
      absent.push(a);
    }
    if (virtual) {
      L.noteVirtualEdge(info, "valueOf");
      return { kind: "virtualCall", className: info.def.name, method: "valueOf",
        args: [L.upcastTo(recv, info.def.name), ...absent], type: found.sig.ret, loc };
    }
    L.noteEdge(`%${found.declarer.def.name}.valueOf`);
    return { kind: "call", callee: `%${found.declarer.def.name}.valueOf`,
      args: [L.upcastTo(recv, found.declarer.def.name), ...absent], type: found.sig.ret, loc };
  }

  /** ToNumber of ONE statically-typed scalar arm (ECMA-262 7.1.4): number
   * itself, boolean 1/0, string through StringToNumber, undefined NaN, null
   * +0. A scalar-only union recurses through its own helper. Null for any
   * other kind (the caller keeps its fence). */
  export function scalarToNumberIR(L: Lowerer, v: IrExpr, loc: SrcLoc): IrExpr | null {
    const t = v.type;
    if (t.kind === "f64") return { kind: "libCall", fn: "num.canon", args: [v], type: F64, loc };
    if (t.kind === "bool") {
      return { kind: "ternary", cond: v, then: { kind: "numLit", value: 1, type: F64, loc },
        else_: { kind: "numLit", value: 0, type: F64, loc }, type: F64, loc };
    }
    if (t.kind === "string") return { kind: "libCall", fn: "num.fromString", args: [v], type: F64, loc };
    if (t.kind === "undefinedT") return { kind: "numLit", value: NaN, type: F64, loc };
    if (t.kind === "nullT") return { kind: "numLit", value: 0, type: F64, loc };
    if (t.kind === "union") {
      // Only a union of scalars: a class arm inside a valueOf's own answer
      // would re-enter the same helper without end.
      const def = L.unions.get(t.unionId);
      if (!def || !def.arms.every((a) => a.kind === "string" || a.kind === "f64" || a.kind === "bool" ||
        a.kind === "undefinedT" || a.kind === "nullT")) return null;
      const helper = numberUnionHelper(L, t, loc);
      return helper === null ? null : { kind: "call", callee: helper, args: [v], type: F64, loc };
    }
    return null;
  }

  /** ToNumber of a CLASS INSTANCE: ToPrimitive with the NUMBER hint, which
   * asks valueOf first and falls to toString when valueOf answers an object
   * (or is Object.prototype's, which answers the object itself). A declared
   * valueOf that answers a scalar is converted from that scalar; anything
   * else takes the toString answer, which is exactly classInstanceToString
   * (a dispatch, or the constant "[object Object]" for a class with no
   * toString anywhere, whose ToNumber is NaN). A Symbol.toPrimitive member
   * is refused earlier in class lowering. Null keeps the fence. */
  export function classInstanceToNumberIR(L: Lowerer, recv: IrExpr, loc: SrcLoc): IrExpr | null {
    const direct = classInstanceToNumberStatic(L, recv, loc);
    if (direct !== null) return direct;
    // The static reading cannot close: a valueOf typed `object` (DYN in the
    // IR) may answer a primitive at run time, or a toString the class does
    // not carry statically. The class value crosses into the checked-dynamic
    // tree and the runtime runs the same ToPrimitive over its member table
    // (scr_dyn_to_primitive). Only a source-declared class with a boxable
    // identity takes it; a class the box cannot carry keeps the fence.
    if (recv.type.kind !== "object") return null;
    const info = L.classes.get(recv.type.className);
    if (info?.decl && canBoxClassIntoDyn(recv.type.className)) {
      return { kind: "libCall", fn: "dyn.numberOf", args: [{ kind: "dynFrom", value: recv, type: DYN, loc }], type: F64, loc };
    }
    return null;
  }

  function classInstanceToNumberStatic(L: Lowerer, recv: IrExpr, loc: SrcLoc): IrExpr | null {
    if (classHasOwnValueOf(L, recv.type)) {
      const r = classValueOfDispatch(L, recv, loc);
      if (r === null) return null;
      if (r.type.kind === "dyn") return null;
      if (r.type.kind !== "object" && r.type.kind !== "record") {
        return scalarToNumberIR(L, r, loc);
      }
    }
    const s = classInstanceToString(L, recv, loc);
    if (s === null) return null;
    return { kind: "libCall", fn: "num.fromString", args: [s], type: F64, loc };
  }

  /** Number(v) over a UNION of statically-typed arms: one lifted helper per
   * union type, a tag-tested chain over the arms. Scalar arms convert as
   * scalarToNumberIR does; a class-instance arm converts through its own
   * ToPrimitive (classInstanceToNumberIR). Any other arm kind returns null,
   * which keeps the refusal for that union. */
  export function numberUnionHelper(L: Lowerer, t: IrType, loc: SrcLoc): string | null {
    if (t.kind !== "union") return null;
    const key = `nfnum:${JSON.stringify(t)}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing) return existing;
    const def = L.unions.get(t.unionId);
    if (!def || def.arms.length === 0) return null;
    const v: IrExpr = { kind: "varRef", localId: "v.0", type: t, loc };
    let out: IrExpr | null = null;
    for (let i = def.arms.length - 1; i >= 0; i--) {
      const arm = def.arms[i]!;
      const picked: IrExpr = { kind: "unionNarrow", unionId: t.unionId, tag: i, value: v, type: arm, loc };
      let val: IrExpr | null;
      if (arm.kind === "object") val = classInstanceToNumberIR(L, picked, loc);
      else val = scalarToNumberIR(L, picked, loc);
      if (val === null) return null;
      out = out === null ? val : {
        kind: "ternary",
        cond: { kind: "unionIsTag", unionId: t.unionId, tag: i, negated: false, value: v, type: BOOL, loc },
        then: val,
        else_: out,
        type: F64,
        loc,
      };
    }
    if (out === null) return null;
    const name = `%nfnum.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);
    L.liftedFns.push({
      name,
      params: [{ localId: "v.0", name: "v", type: t }],
      returnType: F64,
      locals: [{ id: "v.0", name: "v", type: t, mutable: false }],
      body: [{ kind: "return", value: out, loc }],
      loc,
    });
    return name;
  }

/** pureReceiverNode plus the empty object literal — the default-toString
   * fold's receiver test (an empty literal allocates and nothing more,
   * which the discard cannot observe). */
  function pureObjectToStringReceiver(node: ts.Expression): boolean {
    let e = node;
    while (
      ts.isParenthesizedExpression(e) || ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) || ts.isTypeAssertion(e)
    ) {
      e = e.expression;
    }
    if (ts.isObjectLiteralExpression(e) && e.properties.length === 0) return true;
    return pureReceiverNode(e);
  }

/** `A.hasOwnProperty(lit)` on a PROGRAM CLASS constructor: the own
   * properties of a class object are compile-time-known — its OWN static
   * member names (fields, methods, accessors; inherited statics live on
   * the base, not here) plus the function-object trio prototype/name/
   * length — so a literal key folds to a constant. Builtin classes and
   * non-literal keys keep the fence. */
  /** `o.hasOwnProperty('name')` on a program class INSTANCE whose name is a collected field: an own
   * property exactly when the field holds a value (undefinedArmedInAnswer: an undefined-armed slot is
   * absent until written). A method or accessor lives on the prototype and answers false. Any other
   * name keeps the fence (an own name the class does not carry could be a dynamic write). */
  function lowerInstanceHasOwnPropertyCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "hasOwnProperty" || call.arguments.length !== 1) return null;
    if (!ts.isIdentifier(access.expression)) return null;
    const argNode = call.arguments[0]!;
    if (!ts.isStringLiteralLike(argNode)) return null;
    if (!L.isStdlibMember(access)) return null;
    const recvT = L.mapTypeOf(L.typeOf(access.expression));
    if (recvT?.kind !== "object") return null;
    const info = L.classes.get(recvT.className);
    if (!info || !info.decl) return null;
    const key = argNode.text;
    const loc = locOf(call);
    if (info.methods.has(key) || info.methods.has(`get:${key}`) || info.methods.has(`set:${key}`)) {
      return { kind: "boolLit", value: false, type: BOOL, loc };
    }
    if (!info.fields.has(key)) return null;
    const recvIr = L.lowerExpr(access.expression);
    if (recvIr.type.kind !== "object") return null;
    const rTmp = L.declareHiddenLocal("%hopRecv", recvIr.type);
    const rRef: IrExpr = { kind: "varRef", localId: rTmp.id, type: recvIr.type, loc };
    // A collected field answers through undefinedArmedInAnswer. A field that is absent until written
    // (a prototype datum's instance slot, or a helper-unrolled cache: absentTrackedFields) is an own
    // property exactly when it holds a value. undefinedArmedInAnswer stays the `in` rule, which
    // answers true for a prototype name before any write.
    const fieldT = info.fields.get(key);
    let presence: IrExpr | null;
    if (info.absentInitFields?.has(key) === true && fieldT !== undefined && fieldT.kind === "dyn") {
      // Prototype data under the name: own exactly when the field no longer holds THE absent marker (an own undefined is own).
      presence = { kind: "unary", op: "!", operand: { kind: "libCall", fn: "dyn.isAbsent", args: [{ kind: "fieldGet", obj: rRef, className: recvT.className, field: key, type: fieldT, loc }], type: BOOL, loc }, type: BOOL, loc };
    } else if (info.collectedFields?.has(key) === true) {
      presence = undefinedArmedInAnswer(L, rRef, recvT.className, key, loc);
    } else if (info.absentTrackedFields?.has(key) === true && fieldT !== undefined && fieldT.kind === "dyn") {
      presence = { kind: "dynTest", test: "undefined", negated: true, value: { kind: "fieldGet", obj: rRef, className: recvT.className, field: key, type: fieldT, loc }, type: BOOL, loc };
    } else if (info.absentTrackedFields?.has(key) === true && fieldT !== undefined && fieldT.kind === "union" &&
               L.armTag(fieldT.unionId, UNDEFINED_T) >= 0) {
      presence = { kind: "unionIsTag", unionId: fieldT.unionId, tag: L.armTag(fieldT.unionId, UNDEFINED_T), negated: true, value: { kind: "fieldGet", obj: rRef, className: recvT.className, field: key, type: fieldT, loc }, type: BOOL, loc };
    } else {
      return null;
    }
    const answer: IrExpr = presence ?? { kind: "boolLit", value: true, type: BOOL, loc };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: rTmp.id, init: recvIr, loc }],
      result: answer,
      type: BOOL,
      loc,
    };
  }

  function lowerClassHasOwnPropertyCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "hasOwnProperty" || call.arguments.length !== 1) return null;
    if (!ts.isIdentifier(access.expression)) return null;
    const argNode = call.arguments[0]!;
    if (!ts.isStringLiteralLike(argNode)) return null;
    if (!L.isStdlibMember(access)) return null;
    const sym = L.resolveValueSymbol(access.expression);
    const info = sym ? L.classBySymbol.get(sym) : undefined;
    if (!info || !info.decl) return null; // builtin/runtime classes keep the fence
    const key = argNode.text;
    const own = new Set(["prototype", "name", "length"]);
    for (const m of info.decl.members) {
      const isStatic = ts.canHaveModifiers(m) &&
        (ts.getModifiers(m) ?? []).some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword);
      if (!isStatic) continue;
      if (
        !ts.isPropertyDeclaration(m) && !ts.isMethodDeclaration(m) &&
        !ts.isGetAccessorDeclaration(m) && !ts.isSetAccessorDeclaration(m)
      ) {
        continue; // static blocks and constructors carry no own name
      }
      if (ts.isIdentifier(m.name) || ts.isStringLiteralLike(m.name)) own.add(m.name.text);
      else return null; // computed static names — the answer isn't static
    }
    return { kind: "boolLit", value: own.has(key), type: BOOL, loc: locOf(call) };
  }

/** Side-effect-free receiver test for the CONSTANT primitive-prototype
   * answers (hasOwnProperty below): the constant elides the receiver's
   * evaluation, which is only honest when evaluating it could do nothing —
   * identifiers, literals, and parens over those. */
  function pureReceiverNode(node: ts.Expression): boolean {
    let e = node;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) {
      e = e.expression;
    }
    return (
      ts.isIdentifier(e) ||
      ts.isStringLiteralLike(e) ||
      ts.isNumericLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.ThisKeyword
    );
  }

/** `n.toExponential(d)` / `n.toPrecision(p)` over a number receiver. The
   * argument is a number (the exact-value runtime formatter), an absent or
   * undefined value (the omitted-argument form), or `number | undefined`
   * (picked at run time; receiver and argument each evaluated once, in
   * order). Null for argument types with no lowering here. */
  function lowerNumberDigitsFormat(L: Lowerer, call: ts.CallExpression, recv: ts.Expression,
    name: "toExponential" | "toPrecision", loc: SrcLoc,): IrExpr | null {
    const operand = L.lowerExpr(recv);
    if (operand.type.kind !== "f64") return null;
    const omitted = (x: IrExpr): IrExpr =>
      name === "toExponential"
        ? { kind: "libCall", fn: "num.toExponential", args: [x], type: STRING, loc }
        : { kind: "toString", operand: x, type: STRING, loc };
    const fn: IrLibFn = name === "toExponential" ? "num.toExponentialDigits" : "num.toPrecision";
    if (call.arguments.length === 0) return omitted(operand);
    const digits = L.lowerExpr(call.arguments[0]!);
    const unitDigits = (): IrExpr => {
      if (droppableStatic(digits)) return omitted(operand);
      const r = L.declareHiddenLocal("%numrecv", F64);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: r.id, init: operand, loc },
          { kind: "exprStmt", expr: digits, loc: digits.loc },
        ],
        result: omitted({ kind: "varRef", localId: r.id, type: F64, loc }),
        type: STRING,
        loc,
      };
    };
    if (digits.type.kind === "f64") {
      return { kind: "libCall", fn, args: [operand, digits], type: STRING, loc };
    }
    if (digits.type.kind === "undefinedT" || digits.type.kind === "void") return unitDigits();
    if (digits.type.kind === "union") {
      const def = L.unions.get(digits.type.unionId);
      if (def?.arms.every(isUnitType)) return unitDigits();
      if (
        def?.arms.length === 2 &&
        def.arms.some((arm) => arm.kind === "f64") &&
        def.arms.some((arm) => arm.kind === "undefinedT")
      ) {
        const r = L.declareHiddenLocal("%numrecv", F64);
        const d = L.declareHiddenLocal("%numdigits", digits.type);
        const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: F64, loc });
        const dRef = (): IrExpr => ({ kind: "varRef", localId: d.id, type: digits.type, loc });
        const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: r.id, init: operand, loc },
            { kind: "varDecl", localId: d.id, init: digits, loc },
          ],
          result: {
            kind: "ternary",
            cond: {
              kind: "unionIsTag", unionId: digits.type.unionId, tag: L.armTag(digits.type.unionId, UNDEFINED_T),
              negated: false, value: dRef(), type: BOOL, loc,
            },
            then: omitted(rRef()),
            else_: {
              kind: "libCall", fn,
              args: [rRef(), { kind: "nullish", left: dRef(), right: zero, type: F64, loc }],
              type: STRING, loc,
            },
            type: STRING,
            loc,
          },
          type: STRING,
          loc,
        };
      }
    }
    return null;
  }

/** The remaining PRIMITIVE prototype surface with a static story, in both
   * member spellings (`x.hasOwnProperty(...)` and `x['hasOwnProperty'](...)`
   * — JS resolves the two identically, so the element spelling routes here
   * from lowerCall's element-access hook):
   *   - `n.toExponential()` and both `n.toFixed()` forms — the static
   *     runtime formatters (num.toExponential's shortest-mantissa form,
   *     num.toFixed0's ties-up integer fast path, and num.toFixed's exact
   *     binary-value rounding for an explicit fractionDigits).
   *   - `x.valueOf()` on a number/string/boolean receiver, or on a union
   *     of those — the identity read (see the arm's own comment).
   *   - `hasOwnProperty(lit)` on number/boolean receivers — the boxes own
   *     NOTHING, so any key answers false (a compile-time constant; the
   *     receiver must be effect-free since the constant elides it).
   *   - `hasOwnProperty(lit)` on string receivers — "length" is true,
   *     a canonical array index answers `index < s.length` (indices ARE
   *     own properties of the box, per spec), every other literal false.
   *   - the element-access spellings of `toString()` (the primitive
   *     lowering above) and `charAt(i)` — the two the element hook needs
   *     beyond this file's own claims.
   * Null elsewhere: non-literal keys, other members, other receivers. */
  export function lowerPrimitiveProtoCall(L: Lowerer, call: ts.CallExpression,
    recv: ts.Expression, name: string, memberSym: ts.Symbol | undefined,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (!L.isStdlibSymbol(memberSym)) return null;
    const recvIr = L.mapTypeOf(L.typeOf(recv));
    const recvKind = recvIr?.kind;
    const loc = locOf(call);
    // `x.valueOf()` on a PRIMITIVE — the identity read, and the one member
    // here whose receiver may also be a UNION of primitives (Node answers
    // the receiver itself whichever arm it holds, so the arms need no
    // common kind). The dyn path already dispatches this name at runtime
    // (DYN_DISPATCH_METHODS' valueOf row, "one no receiver kind overrides
    // observably"), so the static receiver was the one spelling that
    // refused — a fence in front of a working implementation. Symbols get
    // the same identity read in lowerSymbolMethodCall.
    if (name === "valueOf" && call.arguments.length === 0 && recvIr) {
      const arms = recvIr.kind === "union" ? (L.unions.get(recvIr.unionId)?.arms ?? []) : [recvIr];
      const primitive = (t: IrType): boolean =>
        t.kind === "f64" || t.kind === "bool" || t.kind === "string";
      if (arms.length > 0 && arms.every(primitive)) {
        const operand = L.lowerExpr(recv);
        if (typeEquals(operand.type, recvIr)) return operand;
      }
    }
    if (recvKind !== "f64" && recvKind !== "bool" && recvKind !== "string") return null;
    if (name === "toString" && call.arguments.length === 0) {
      const operand = L.lowerExpr(recv);
      if (operand.type.kind === "string") return operand; // identity
      if (operand.type.kind !== "f64" && operand.type.kind !== "bool") return null;
      return { kind: "toString", operand, type: STRING, loc };
    }
    // `n.toString(radix)` on a NUMBER: the ECMA-262 §21.1.3.6 radix
    // conversion (scr_num_to_str_radix — V8's DoubleToRadixCString). radix
    // 10 delegates to the plain formatter inside the runtime; an
    // out-of-range radix raises the JS RangeError there, so a computed
    // radix lowers too (the runtime owns the range check). A literal 10
    // still folds to the effect-free `toString` node when the argument is
    // side-effect-free — keeping the common case allocator-free.
    if (name === "toString" && recvKind === "f64" && call.arguments.length === 1) {
      const operand = L.lowerExpr(recv);
      if (operand.type.kind !== "f64") return null;
      const radix = L.lowerExprExpecting(call.arguments[0]!, F64);
      if (radix.type.kind !== "f64") return null;
      if (radix.kind === "numLit" && radix.value === 10) {
        return { kind: "toString", operand, type: STRING, loc };
      }
      return { kind: "libCall", fn: "num.toStringRadix", args: [operand, radix], type: STRING, loc };
    }
    if ((name === "toExponential" || name === "toFixed") && recvKind === "f64" &&
        call.arguments.length === 0) {
      const operand = L.lowerExpr(recv);
      if (operand.type.kind !== "f64") return null;
      const fn = name === "toExponential" ? "num.toExponential" : "num.toFixed0";
      return { kind: "libCall", fn, args: [operand], type: STRING, loc };
    }
    // Number.prototype.toExponential(fractionDigits) / toPrecision(precision):
    // the exact-value formatters (scr_num_to_exponential_digits /
    // scr_num_to_precision). An omitted or undefined argument is the spec's
    // "as many digits as necessary" (toExponential) and ToString (toPrecision).
    if ((name === "toExponential" || name === "toPrecision") && recvKind === "f64" &&
        call.arguments.length <= 1 && !call.arguments.some((x) => ts.isSpreadElement(x))) {
      const fmt = lowerNumberDigitsFormat(L, call, recv, name, loc);
      if (fmt) return fmt;
    }
    if (name === "toFixed" && recvKind === "f64" && call.arguments.length === 1) {
      const operand = L.lowerExpr(recv);
      let digits = L.lowerExpr(call.arguments[0]!);
      // The optional parameter also admits undefined. Exact unit values
      // become the default 0 after preserving any evaluation effects; an
      // optional number selects 0 at runtime through the same narrowed
      // nullish IR used by `digits ?? 0`.
      const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc: digits.loc };
      const defaultUnitDigits = (value: IrExpr): IrExpr =>
        droppableStatic(value)
          ? zero
          : {
              kind: "seqExpr",
              stmts: [{ kind: "exprStmt", expr: value, loc: value.loc }],
              result: zero,
              type: F64,
              loc: value.loc,
            };
      if (digits.type.kind === "undefinedT" || digits.type.kind === "void") {
        digits = defaultUnitDigits(digits);
      } else if (digits.type.kind === "union") {
        const def = L.unions.get(digits.type.unionId);
        if (def?.arms.every(isUnitType)) {
          digits = defaultUnitDigits(digits);
        } else if (
          def?.arms.length === 2 &&
          def.arms.some((arm) => arm.kind === "f64") &&
          def.arms.some((arm) => arm.kind === "undefinedT")
        ) {
          digits = { kind: "nullish", left: digits, right: zero, type: F64, loc: digits.loc };
        }
      }
      if (operand.type.kind !== "f64" || digits.type.kind !== "f64") return null;
      return { kind: "libCall", fn: "num.toFixed", args: [operand, digits], type: STRING, loc };
    }
    // Number.prototype.toLocaleString(locales, options) and the BigInt twin: NumberFormat(locales, options).format(this),
    // formatted from the ICU locale data (scr_nf.c). The default locale is the environment's, read at run time.
    if (name === "toLocaleString" && recvKind === "f64") {
      if (call.arguments.length > 2 || call.arguments.some((x) => ts.isSpreadElement(x))) {
        L.noLowering(`Number.prototype.toLocaleString with ${call.arguments.length} arguments`, call);
      }
      const operand = L.lowerExpr(recv);
      if (operand.type.kind !== "f64") return null;
      return lowerNumberLocaleFormat(L, operand, call.arguments[0], call.arguments[1], loc, true);
    }
    if (name === "charAt" && recvKind === "string" && call.arguments.length === 1 &&
        !ts.isSpreadElement(call.arguments[0]!)) {
      const receiver = L.lowerExpr(recv);
      if (receiver.type.kind !== "string") return null;
      const idx = L.lowerExprExpecting(call.arguments[0]!, F64);
      return { kind: "strIntrinsic", method: "charAt", receiver, args: [idx], type: STRING, loc };
    }
    if (name !== "hasOwnProperty" || call.arguments.length !== 1) return null;
    const argNode = call.arguments[0]!;
    if (!ts.isStringLiteralLike(argNode)) return null;
    const key = argNode.text;
    if (recvKind === "string") {
      if (/^(0|[1-9][0-9]*)$/.test(key) && Number(key) <= 2 ** 32 - 2) {
        // A canonical array index: an own property exactly when it is in
        // range — `index < s.length` (UTF-16 units, the box's indices).
        const receiver = L.lowerExpr(recv);
        if (receiver.type.kind !== "string") return null;
        const len: IrExpr = { kind: "strIntrinsic", method: "length", receiver, args: [], type: F64, loc };
        return { kind: "bin", op: "<", left: { kind: "numLit", value: Number(key), type: F64, loc }, right: len, type: BOOL, loc };
      }
      if (!pureReceiverNode(recv)) return null; // the constant elides the receiver
      return { kind: "boolLit", value: key === "length", type: BOOL, loc };
    }
    // Number/Boolean boxes own nothing: false for every key.
    if (!pureReceiverNode(recv)) return null;
    return { kind: "boolLit", value: false, type: BOOL, loc };
  }

/** A call of an OVERLOADED interface member whose closure answers DYN (the
 * overloads answer different types; see mapTypeInner's merged overload
 * closure, types.ts). The checker resolved the call to one overload
 * SIGNATURE, so the result is narrowed to THAT overload's return type with the
 * checked extraction (dynCheck): a lying value throws the catchable TypeError.
 * Only bodyless signatures (interface / .d.ts members) qualify; an
 * implementation's own `any` return keeps the reconcileOverloadReturn stance.
 * Non-dyn results, void, unit and unmappable resolved returns pass through. */
/** True when a call's promise is awaited as a bare statement or dropped: no read of its payload exists. */
function promiseResultDiscarded(expr: ts.CallExpression): boolean {
  let n: ts.Node = expr;
  while (n.parent !== undefined && ts.isParenthesizedExpression(n.parent)) n = n.parent;
  const p = n.parent;
  if (p === undefined) return false;
  if (ts.isExpressionStatement(p)) return true;
  if (!ts.isAwaitExpression(p)) return false;
  let q: ts.Node = p;
  while (q.parent !== undefined && ts.isParenthesizedExpression(q.parent)) q = q.parent;
  return q.parent !== undefined && ts.isExpressionStatement(q.parent);
}

export function reconcileOverloadMemberDyn(L: Lowerer, expr: ts.CallExpression, call: IrExpr): IrExpr {
  if (call.type.kind !== "dyn") return call;
  const rsig = L.checker.getResolvedSignature(expr);
  const rdecl = rsig ? L.checker.signatureDeclaration(rsig) : undefined;
  if (!rsig || !rdecl || rdecl.kind !== ts.SyntaxKind.MethodSignature) return call;
  // The standard library's own overloaded members keep their native routes:
  // narrowing their DYN answer here would type a result the stdlib lowering
  // answers untyped (Object.keys(...).join() began to refuse, SC2020).
  if (L.isStdlibFile(rdecl.getSourceFile())) return call;
  const calleeSigs = L.checker.getCallSignatures(L.checker.getTypeAtLocation(expr.expression));
  if (calleeSigs.length < 2) return call;
  const rt = L.mapTypeOf(L.checker.getReturnTypeOfSignature(rsig));
  if (!rt || rt.kind === "void" || rt.kind === "dyn" || rt.kind === "jsval" || isUnitType(rt)) return call;
  // A declared Promise<T>: dynCheck has no promise form (the IR validator rejects it), so the
  // claim is read the way an await reads it: adopt, then check the payload.
  if (rt.kind === "promise") {
    const adopted = L.adoptDynIntoTypedPromise(call, rt);
    if (adopted !== null) return adopted;
    // Nothing reads the payload (`await pool.execute(sql)` as a statement, or a dropped promise): the
    // awaited answer is never extracted, so there is nothing to check and the checked-dynamic
    // promise settles or rejects exactly as the implementation's does.
    if (promiseResultDiscarded(expr)) return call;
    L.unsupported(
      "SC1100",
      expr,
      `the declared result '${L.fmt(rt)}' of this call: the member's implementation answers a checked-dynamic value, and a class, Map, function or bigint payload cannot be extracted from it exactly (the checked cast reads a record or an array off the value itself, but has no exact answer for these arms of a value the implementation hands over unchanged)`,
    );
  }
  return { kind: "dynCheck", value: call, type: rt, loc: call.loc };
}

/** Reconciles a direct call's recorded type with the checker's answer at
   * the site when the callee is OVERLOADED: tsc resolved the call against
   * one overload SIGNATURE, so every downstream lowering sees that
   * overload's return type — but the value arrives through the
   * implementation's ABI (the only compiled body). Same mapped type: the
   * call stands (overloads differing only in parameters). A union
   * implementation return whose resolved type is one ARM: the CHECKED
   * extraction (narrowedArmHelper — the `x!` machinery), because nothing
   * ever CHECKED the implementation's body against the resolved signature
   * (tsc only checks it against the implementation signature), so a lying
   * implementation throws the catchable TypeError instead of a misread
   * payload. Everything else rides the ordinary coercion path — sub-union
   * re-tags bridge (stranded arms trap, the lying-cast stance), and pairs
   * with no honest bridge keep coerceInto's exactness fences. Calls that
   * resolved to the implementation itself (non-overloaded callees) pass
   * through untouched. */
  function reconcileOverloadReturn(L: Lowerer, expr: ts.CallExpression | ts.TaggedTemplateExpression, call: IrExpr): IrExpr {
    const rsig = L.checker.getResolvedSignature(expr);
    const rdecl = rsig ? L.checker.signatureDeclaration(rsig) : undefined;
    if (!rsig || !rdecl || !(ts.isFunctionDeclaration(rdecl) || ts.isMethodDeclaration(rdecl)) || rdecl.body) {
      return call;
    }
    const rt = L.mapTypeOf(L.checker.getReturnTypeOfSignature(rsig));
    // Unmappable, void, or unit resolved returns keep the implementation's
    // type: a discarded result never looks, a USED one meets its use
    // site's own mapping (and that site's honest fences). Unit narrowing
    // follows maybeNarrow's stance — a unit arm has no payload to extract.
    if (!rt || rt.kind === "void" || isUnitType(rt) || typeEquals(rt, call.type)) return call;
    // An ISLAND-valued implementation return (`any` under --dynamic): the
    // resolved overload's return type is a claim tsc never checked against
    // the body — extracting it HERE would throw the boundary TypeError
    // where Node just lets the value flow (functionOverloads35: the
    // implementation returns its object argument under a number-returning
    // overload signature; Node exits clean). The checker-trust trap keeps
    // governing edges the checker actually vouches for; this edge it never
    // did. The handle stays the value's only story: bindings store it
    // (uncheckedOverloadHandleCall's rule at the declaration sites), and
    // uses dispatch to engine ops like any island value.
    if (call.type.kind === "jsval") return call;
    // The CHECKED-DYNAMIC twin of the island rule: an `any`-returning
    // implementation under a typed overload signature is the same
    // never-vouched-for edge (functionOverloads35's shape without
    // --dynamic) — extracting the resolved type HERE would throw the
    // boundary TypeError where Node lets the value flow. Uses stay
    // checked per read like every any-origin value.
    if (call.type.kind === "dyn") return call;
    // A library-declared array Node may leave undefined, answered by a call: the union stays (see maybeNarrow).
    if (call.type.kind === "union" && rt.kind === "array" && L.lyingTargetOf(call.type)?.kind === "array" && L.armTag(call.type.unionId, UNDEFINED_T) >= 0 && isUndefWidenedArray(L.typeOf(expr), L.typeCtx, L.checker)) {
      if (typeof L.classifyLyingRead(expr) === "object") {
        const lr = L.lyingRead(call, expr);
        if (lr) return lr;
      } else {
        L.lyingResults.add(call);
        return call;
      }
    }
    if (call.type.kind === "union" && rt.kind !== "union") {
      const helper = L.narrowedArmHelper(call.type.unionId, rt, call.loc);
      if (helper) return { kind: "call", callee: helper, args: [call], type: rt, loc: call.loc };
    }
    return L.coerceInto(expr, call, rt);
  }

/** Escape validity of a TAGGED template span's raw text: an invalid
   * escape is legal syntax in a tagged template (ES2018) but cooks to
   * UNDEFINED — a hole no string[] strings object can carry, so those
   * sites keep a named fence. Valid: \x?? (two hex), \u???? (four hex),
   * \u{...} (≤ 0x10FFFF), \0 not followed by a digit, and every
   * non-digit character escape (identity escapes included). Invalid:
   * malformed hex/unicode forms and the legacy octal / \8 \9 family. */
  function templateEscapesValid(raw: string): boolean {
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== "\\") continue;
      const c = raw[i + 1];
      if (c === undefined) return true; // trailing backslash: unreachable (the parser owns delimiters)
      if (c === "x") {
        if (!/^[0-9a-fA-F]{2}/.test(raw.slice(i + 2))) return false;
        i += 3;
        continue;
      }
      if (c === "u") {
        if (raw[i + 2] === "{") {
          const m = /^\{([0-9a-fA-F]+)\}/.exec(raw.slice(i + 2));
          if (!m || parseInt(m[1]!, 16) > 0x10ffff) return false;
          i += 1 + m[0].length;
          continue;
        }
        if (!/^[0-9a-fA-F]{4}/.test(raw.slice(i + 2))) return false;
        i += 5;
        continue;
      }
      if (c === "0") {
        if (/[0-9]/.test(raw[i + 2] ?? "")) return false;
        i += 1;
        continue;
      }
      if (/[1-9]/.test(c)) return false;
      i += 1; // any other escaped character (identity escapes, \n, line continuations)
    }
    return true;
  }

/** Tagged templates `tag\`a${x}b\`` — ES's call: tag(strings, ...values).
   * The strings object is the per-SITE interned cooked array (the
   * templateStrings node: one immortal string[] per occurrence, so the
   * spec's identity contract holds — the same site evaluated twice hands
   * the tag the SAME array; two sites never share). TemplateStringsArray
   * maps to string[] (types.ts), so the array rides the ordinary
   * slot-directed coercion into whatever the tag's first parameter wants
   * — string[] exactly, an `any` slot through the dyn boundary, a rest
   * pack's first element. `.raw` does not exist on the lowered object:
   * reads fence per member, and String.raw itself lowered above (the raw
   * spans splice directly, no array materializes).
   *
   * Tag forms: a top-level declared function (the direct-call fast path —
   * overload sets reconcile through the resolved signature exactly like
   * plain calls), an island value under --dynamic (engine method/function
   * call: the engine side sees a plain marshaled array — a tag reading
   * `.raw` there answers undefined where Node carries the raw spans), and
   * a checked-dynamic value (the dynCall boundary — a non-function tag
   * throws Node's catchable TypeError). Everything else — generic tags,
   * method tags, function-value bindings — fences by name. */
  export function lowerTaggedTemplate(L: Lowerer, expr: ts.TaggedTemplateExpression): IrExpr {
    const loc = locOf(expr);
    const pieces = ts.isNoSubstitutionTemplateLiteral(expr.template)
      ? [expr.template]
      : [expr.template.head, ...expr.template.templateSpans.map((s) => s.literal)];
    for (const p of pieces) {
      if (!templateEscapesValid(templateRawTextOf(p))) {
        L.unsupported(
          "SC1090",
          p,
          "tagged templates with invalid escape sequences (the span cooks to undefined, which the strings array cannot carry)",
        );
      }
    }
    const strings: IrExpr = {
      kind: "templateStrings",
      key: `${loc.file}:${expr.template.getStart()}`,
      cooked: pieces.map((p) => p.text),
      type: arrayOf(STRING),
      loc,
    };
    const values: readonly ts.Expression[] = ts.isNoSubstitutionTemplateLiteral(expr.template)
      ? []
      : expr.template.templateSpans.map((s) => s.expression);

    // Island tags (--dynamic): the engine call forms, mirroring lowerCall's
    // island paths — a property-access tag is a method call (this = the
    // receiver, JS-exact), any other island tag a function call. The
    // strings argument builds ENGINE-NATIVE with its `.raw` property (the
    // tplStrings op): a JSON marshal would drop `.raw`, and tags dispatch
    // on it (the outdent idiom treats a raw-less argument as its OPTIONS
    // form and answers a function). A fresh array per evaluation — tags
    // caching by strings identity re-compute per call (SEMANTICS.md).
    const islandStrings = (): IrExpr => ({
      kind: "jsOp",
      op: "tplStrings",
      args: [
        ...pieces.map((p): IrExpr => ({ kind: "jsMarshal", value: { kind: "strLit", value: p.text, type: STRING, loc }, type: JSVAL, loc })),
        ...pieces.map((p): IrExpr => ({ kind: "jsMarshal", value: { kind: "strLit", value: templateRawTextOf(p), type: STRING, loc }, type: JSVAL, loc })),
      ],
      type: JSVAL,
      loc,
    });
    if (ts.isPropertyAccessExpression(expr.tag) && L.isIslandExpr(expr.tag.expression)) {
      const receiver = L.lowerExpr(expr.tag.expression);
      const args = [
        islandStrings(),
        ...values.map((a) => L.jsvalIn(L.lowerExpr(a), a)),
      ];
      return {
        kind: "jsOp", op: "callMethod", name: expr.tag.name.text,
        args: [receiver, ...args], type: JSVAL, loc,
      };
    }
    if (L.isIslandExpr(expr.tag)) {
      const callee = L.lowerExpr(expr.tag);
      const args = [
        islandStrings(),
        ...values.map((a) => L.jsvalIn(L.lowerExpr(a), a)),
      ];
      return { kind: "jsOp", op: "callFn", args: [callee, ...args], type: JSVAL, loc };
    }

    // Direct call of a top-level declared function — the plain-call fast
    // path with the strings array as the leading completed argument.
    if (ts.isIdentifier(expr.tag) && !L.isSelfReference(expr.tag)) {
      if (L.isTopLevelFnSymbol(expr.tag) && !L.peekLocal(expr.tag)) {
        fenceEarlyAliasUse(L, expr.tag, expr);
        if (L.genericFnOf(expr.tag)) {
          L.unsupported("SC1090", expr, "tagged templates with generic tag functions");
        }
        const sig = L.fnSigOf(expr.tag);
        if (sig) {
          L.noteEdge(sig.name);
          const args = completeArgs(L, values, sig.params, loc, expr, [strings]);
          return reconcileOverloadReturn(L, expr, { kind: "call", callee: sig.name, args, type: sig.returnType, loc });
        }
        // An ambient `declare function` nothing defines: Node throws
        // ReferenceError reading the tag before the template object is
        // built — the plain-call stance (nsUndefRead) reproduces it. An
        // `any`-typed result takes the DYN dummy rather than F64 so
        // downstream any-shaped consumers (`tag\`...\` as string`) keep
        // compiling — the read always throws first, the dummy is never
        // observed either way.
        if (ambientUndefinedFnSymbolOf(L, expr.tag)) {
          const mapped = L.mapTypeOf(L.typeOf(expr));
          const t =
            mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped)
              ? mapped
              : (L.typeOf(expr).flags & ts.TypeFlags.Any) !== 0
                ? DYN
                : F64;
          return nsUndefRead(L, expr.tag.text, expr, t);
        }
      }
    }

    // Checked-dynamic tags (`var f: any; f\`abc\``, dyn property chains):
    // the dynCall boundary — arguments convert into dyn, a non-function
    // tag throws Node's catchable "<name> is not a function" TypeError.
    const callee = L.lowerExpr(expr.tag);
    if (callee.type.kind === "dyn") {
      const args = [
        L.coerceInto(expr.template, strings, DYN),
        ...values.map((a) => L.lowerExprExpecting(a, DYN)),
      ];
      const calleeName = ts.isPropertyAccessExpression(expr.tag) || ts.isElementAccessExpression(expr.tag)
        ? expr.tag.getText()
        : ts.isIdentifier(expr.tag)
          ? expr.tag.text
          : "value";
      return { kind: "dynCall", callee, calleeName, args, type: DYN, loc };
    }
    L.unsupported(
      "SC1090",
      expr,
      "tagged templates with this tag form (top-level functions and dynamic values tag; call the function directly otherwise)",
    );
  }

/** True when the identifier resolves (through import aliases) to a
   * top-level function declaration of ANY program file (not merely a
   * same-named local shadowing one). Functions declared directly in a
   * FLATTENED namespace block count — splitFiles hoisted them into the
   * same collection lists top-level declarations ride. */
  export function isTopLevelFnSymbol(L: Lowerer, ident: ts.Identifier): boolean {
    const symbol = L.resolveValueSymbol(ident);
    const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
    return (
      !!decl &&
      ts.isFunctionDeclaration(decl) &&
      (ts.isSourceFile(decl.parent) || L.nsBlocks.get(decl.parent) === "flattened")
    );
  }

/** Nested `function name(...) {...}`: lowered as `const name = <lambda>`
   * at the declaration's statement position (JS hoists function declarations
   * to the top of the enclosing function — calling one before this statement
   * is a compile error here, not a silent divergence). Self-references inside
   * the body lower to `selfRef`, not a capture: a box holding its own
   * closure would be an RC cycle. */
  export function lowerNestedFunctionDecl(L: Lowerer, stmt: ts.FunctionDeclaration): IrStmt {
    if (!stmt.name) L.unsupported("SC1090", stmt, "anonymous function declarations");
    const { funcType } = L.lambdaSignature(stmt);
    const local = L.declareLocal(stmt.name, stmt.name.text, funcType, false);
    L.fnDeclInFlight.set(stmt, local);
    let init: IrExpr;
    try {
      init = L.lowerLambda(stmt);
    } finally {
      L.fnDeclInFlight.delete(stmt);
    }
    // A sibling lowered ahead of this declaration (mutual recursion) already captured this local's box: fill that box.
    if (L.fnDeclPredeclared.delete(local)) return { kind: "assign", localId: local.id, value: init, loc: locOf(stmt) };
    return { kind: "varDecl", localId: local.id, init, loc: locOf(stmt) };
  }

/** Signature checks + param shapes + IR func type for any lambda-like
   * node. The func type's params are the ABI types, so a lambda with
   * optional/default params has the same IR type as one spelling the
   * `T | undefined` unions with required params — exactly the exact-arity
   * value rule (requireExactArityValue decides who may become a value). */
  export function lambdaSignature(L: Lowerer, node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,): { shapes: ParamShape[]; funcType: IrType & { kind: "func" }; argumentsBound?: true } {
    if (!node.body) L.unsupported("SC1090", node, "function overload signatures");
    // A CLASS method is the one lambda-like home an async generator has besides a declaration: its calls enter
    // through the gen-spawn wrapper (and its vtable entry through the `%vt` thunk), the same as the declaration's.
    if (
      node.asteriskToken &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
      !(ts.isMethodDeclaration(node) && (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent)))
    ) {
      L.unsupported("SC1071", node, "async generators (async function*)");
    }
    if (node.typeParameters && !L.erasedGenericMethods.has(node)) {
      // Generic function-like forms monomorphize only where a static home
      // exists: top-level generic function declarations, generic methods
      // (class and object-literal), and module-scope never-reassigned
      // bindings initialized with a generic arrow/function expression —
      // all collected before this path. Everything else lambda-shaped
      // (arguments, IIFEs, default exports, nested declarations) has no
      // per-instantiation story and stays out.
      //
      // ...and one form that does not monomorphize at all: an
      // object-literal generic METHOD whose record slot the shape KEPT at
      // the member's constraint instantiation. There is nothing to
      // monomorphize against — every call reads the field and invokes the
      // one closure the slot holds — so the method lowers ONCE at the
      // erasure, exactly like the arrow spelling of the same member
      // (lowerLambda installs the bindings and registers the node here).
      L.unsupported(
        "SC1090",
        node,
        ts.isMethodDeclaration(node)
          ? "generic methods"
          : ts.isFunctionDeclaration(node)
            ? "generic nested functions (only top-level generic function declarations are supported)"
            : "generic arrow/function expressions outside a never-reassigned module-scope binding (only `const f = <T>(x: T) => ...` bindings and top-level generic function declarations monomorphize)",
      );
    }
    const shapes = L.paramShapes(node.parameters);
    // A concise arrow over an h2-only stream/session call (`() =>
    // req.stream.destroy()`): the call ALWAYS throws on this lowering
    // (stream is undefined — the streamUndefCall precedent), so the body
    // is throw-only and the declared return type (ServerHttp2Stream,
    // unmappable) must not decide the ABI — void, the `never` stance.
    let ret =
      ts.isArrowFunction(node) && !ts.isBlock(node.body) && isStreamUndefCallExpr(L, node.body)
        ? VOID
        : L.declaredReturnType(node, node);
    // A contextually-typed arrow/function EXPRESSION whose slot signature
    // returns a UNION the inferred return doesn't spell adopts the slot's
    // return as its ABI: `(n) => work()` (inferring Promise<void>) against
    // an `(n) => Promise<void> | void` field must RETURN that union — the
    // body's returns coerce into it per return site (arm values wrap;
    // width-coercible records rebuild into their arm — the runJobs
    // `{ data, id }` literal against `Buffer | string | GeneratedOutput`),
    // a void body's implicit completion becomes the undefined arm, and the
    // closure VALUE matches the slot exactly (no runtime re-tag exists for
    // func returns). tsc vetted the assignability — a return the coercion
    // path can't carry fences per site with its own actionable message.
    // ASYNC lambdas adopt through the promise: an inferred Promise<record>
    // against a Promise<union> slot returns the union promise (the fiber's
    // returns coerce; the spawn-wrapper ABI still returns a promise).
    // jsval-returning bodies stay out (adoption would force validated
    // exits the writer never asked for).
    const isAsyncLike =
      !ts.isMethodDeclaration(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
    // A method of a dyn-built `this` literal that declares no return type:
    // the checker's inferred return reads the literal's own (possibly
    // evolving-array) member types, which the dyn object does not keep
    // (`items: []` makes `return this.items[0]` infer `undefined`), so the
    // value returns as the checked-dynamic value it is.
    if (
      L.dynThisInLiterals > 0 && node.type === undefined && !isAsyncLike && !node.asteriskToken &&
      (ts.isMethodDeclaration(node) ||
        (ts.isFunctionExpression(node) && ts.isPropertyAssignment(node.parent)))
    ) {
      const lit = node.parent;
      if (ts.isObjectLiteralExpression(lit) || (ts.isPropertyAssignment(lit) && ts.isObjectLiteralExpression(lit.parent))) {
        const owner = ts.isObjectLiteralExpression(lit) ? lit : (lit.parent as ts.ObjectLiteralExpression);
        if (L.dynThisLiterals.has(owner)) ret = DYN;
      }
    }
    const innerRet = isAsyncLike && ret.kind === "promise" ? ret.inner : ret;
    // Union-inferred returns adopt too (a mixed-return body inferring a
    // SUB-union of the slot's union — adopting is a no-op when the two
    // already agree); only jsval stays out.
    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      (!isAsyncLike || ret.kind === "promise") &&
      innerRet.kind !== "jsval"
    ) {
      // The slot's signature: the contextual type stripped of its nullish
      // parts (an OPTIONAL callback field's context is the whole
      // `(...) | undefined` union) with exactly one call signature — and
      // declared in USER code: stdlib callback slots (flatMap's
      // `U | readonly U[]`, sort comparators) have intrinsic lowerings
      // that inspect the INFERRED type, so they must not widen.
      const ctxType = L.checker.getContextualType(node);
      const ctxSigs = ctxType
        ? L.checker.getCallSignatures(L.checker.getNonNullableType(ctxType))
        : [];
      const ctxDecl = ctxSigs.length === 1 ? L.checker.signatureDeclaration(ctxSigs[0]!) : undefined;
      const ctxRetRaw =
        ctxDecl && !ctxDecl.getSourceFile().isDeclarationFile
          ? L.mapTypeOf(L.checker.getReturnTypeOfSignature(ctxSigs[0]!))
          : null;
      // An ASYNC lambda's slot may spell the promise INSIDE a union: the
      // optional-handler idiom `(info) => void | Promise<void>` maps to
      // the IR union `Promise<void> | undefined`. The type an async body
      // fulfils with is the PROMISE ARM's inner, never the whole union —
      // an async function's value is always a promise, so `undefined` is
      // not one of its outcomes. Adopting the union verbatim made the
      // fiber's inner type `Promise<void> | undefined` and its ABI
      // `Promise<Promise<void> | undefined>`, which is assignable to no
      // slot at all: funcCoerceAdapter then stranded the INVOCATION with
      // a TypeError, and every zapo socket handler died the moment it
      // fired. Peel the single promise arm and let the ordinary adapter
      // wrap the natural promise into the union (a plain arm wrap).
      // Two-or-more promise arms name no single awaited type, and a union
      // with none is not this idiom: both keep the previous disposition.
      const asyncCtxInner = (t: IrType | null): IrType | null => {
        if (t === null) return null;
        if (t.kind === "promise") return t.inner;
        if (t.kind !== "union") return t;
        const proms = (L.unions.get(t.unionId)?.arms ?? []).filter((a) => a.kind === "promise");
        return proms.length === 1 ? (proms[0] as IrType & { kind: "promise" }).inner : t;
      };
      const ctxRet = isAsyncLike ? asyncCtxInner(ctxRetRaw) : ctxRetRaw;
      if (
        ctxRet?.kind === "union" &&
        (innerRet.kind === "void" ? L.armTag(ctxRet.unionId, UNDEFINED_T) >= 0 : true)
      ) {
        ret = isAsyncLike ? { kind: "promise", inner: ctxRet } : ctxRet;
      } else if (
        // The RECORD twin of the union adoption above, and it exists for
        // the same reason: an unannotated lambda whose body is an object
        // LITERAL infers a return shape of its own, and that shape can be
        // one the slot's shape does not equal. The literal itself lowers
        // at the CONTEXTUAL shape (that is what a contextually-typed
        // object literal is for), so the body VALUE and the ABI return
        // slot came from two different types and the return coercion
        // refused a pair tsc had already vetted:
        //
        //   patchCredentials((c) => ({ ...c, routingInfo: undefined }), …)
        //
        // infers `{ name: string; routingInfo: undefined }` — and a
        // field whose type is the bare unit `undefined` maps to the
        // PADDED unit-only union `null | undefined`, because a lone unit
        // arm has no representation. The value is a `WaAuthCredentials`,
        // whose `routingInfo` is `Uint8Array | undefined`, and that does
        // not lift into `null | undefined`: SC2002, at
        // auth/WaAuthClient.ts:308 in zapo.
        //
        // The spread is NOT the decliner and never was — the same refusal
        // reproduces with the spread absent (tests/corpus/4172's second
        // case), because the later-contributor skip in the object-spread
        // lowering already drops a source field the literal overrides.
        // What decides it is the unannotated lambda: writing `(c): Creds
        // => …` compiles today.
        //
        // Adopting the slot's record makes the ABI and the body agree,
        // and every return site still coerces into it — a return the
        // width-copy cannot carry fences there with its own actionable
        // message instead of here with two near-identical type prints.
        // Kept to the DIVERGENT pair (equal shapes adopt nothing) and to
        // a record-inferring body, so a void or union return keeps its
        // own disposition above.
        ctxRet?.kind === "record" &&
        innerRet.kind === "record" &&
        !typeEquals(innerRet, ctxRet)
      ) {
        ret = isAsyncLike ? { kind: "promise", inner: ctxRet } : ctxRet;
      } else if (
        // The PROMISE twin of the record adoption above — the same rule one
        // WRAPPER out, and the direction the record arm cannot see.
        //
        // A SYNC lambda that returns a promise: `innerRet` is the whole
        // `Promise<R>` (the peel above is the ASYNC frame's, and an async
        // body's payload lands on the record arm already), so a divergent
        // PAYLOAD never reaches either arm and the ABI keeps the checker's
        // inferred `Promise<R'>` while the body value is built at the
        // slot's `Promise<R>`. That is a refusal the surrounding code
        // MANUFACTURES, not one the program wrote:
        //
        //   customize?: (f: F) => Promise<{ a?; b?; phash? }>
        //   customize: ({ f }) => Promise.resolve({ phash: computePhashV2(f) })
        //
        // The literal is built at the slot (lower-builtins' Promise.resolve
        // override, 00d5cd1f) — which is what keeps the key ORDER the
        // program wrote and what keeps the payload OFF promiseCoerceAdapter
        // — so the value is `Promise<slot>` and the ABI says
        // `Promise<{ phash: string }>`: WIDE value, NARROW slot, the exact
        // mirror of the width the record arm admits, and it fenced SC1090
        // at zapo-js 1.6.2's
        // `client/coordinators/WaMessageDispatchCoordinator.ts:697`. The
        // 1.8.2 spelling of the same call site does not fence only because
        // its slot is a UNION (`Promise<C> | C`), which the union arm above
        // adopts.
        //
        // Adopting costs NO CONVERSION and no microtask turn: it renames
        // the ABI's return slot to the type the value already has, so the
        // return coercion is identity where it used to be a refusal, and
        // the closure VALUE then matches the callback slot exactly — one
        // funcCoerceAdapter fewer at the call site, never one more.
        // A body that does NOT already carry the slot's payload -- a NAMED
        // `Promise<R'>` handed to `Promise.resolve`, which the literal rule
        // declines because `(await p) === named` is observable -- is asked
        // for the same payload conversion it was asked for before, one
        // frame in. It does not exist either way, and moving it is a strict
        // improvement: measured on this arm's base, `run(() =>
        // Promise.resolve(named))` COMPILED rc=0 and then THREW at run time
        // (funcCoerceAdapter's stranded invocation -- "the checker's loose
        // function compatibility admitted the assignment, but the call has
        // no exact lowering") where node prints the value. A compile-time
        // fence naming both payloads is the honest answer to that program;
        // a green build that cannot run is not.
        // tests/diagnostics/promise-payload-adoption-refusals.ts pins it.
        //
        // Kept to the DIVERGENT pair (equal payloads adopt nothing) and to
        // RECORD payloads on both sides, exactly as the record arm is —
        // the promise-payload width family is a record-width question, and
        // an array or union payload keeps its own disposition.
        !isAsyncLike &&
        ctxRet?.kind === "promise" &&
        innerRet.kind === "promise" &&
        ctxRet.inner.kind === "record" &&
        innerRet.inner.kind === "record" &&
        !typeEquals(innerRet.inner, ctxRet.inner)
      ) {
        ret = ctxRet;
      } else if (
        // The FUNCTION twin, for a curried lambda: `(m) => (d) => x` against
        // a slot `(m) => (d) => T | null`. The returned inner arrow is
        // contextually typed by the slot's returned signature and adopts its
        // union return (above), so the BODY value already has the slot's
        // function type; the outer's inferred return (`(d) => string`, or
        // `(d) => null` whose unit-only union has no home in `T | null`)
        // would be a different type than the value it returns. Adopting the
        // slot's function type makes the ABI agree with the body at every
        // depth (each level adopts from its own contextual signature), and
        // the closure value then matches the slot exactly. Kept to a
        // divergent func pair that the clean adapter could bridge anyway, so
        // nothing is adopted that the previous disposition could not carry.
        !isAsyncLike &&
        ctxRet?.kind === "func" &&
        innerRet.kind === "func" &&
        !typeEquals(innerRet, ctxRet) &&
        L.cleanFuncAdaptable(innerRet, ctxRet)
      ) {
        ret = ctxRet;
      }
      // A VOID slot discards the callback's result (TS's void-returning
      // assignability rule; JS ignores the value), so an UNANNOTATED
      // sync lambda adopts void regardless of what its body infers —
      // `() => socket.destroy()` infers Socket (destroy returns `this`
      // for chaining) but the error-listener slot never looks. Stdlib
      // slots included: no intrinsic lowering inspects an inferred
      // return where its own declared slot is void. Async lambdas stay
      // out (the spawn-wrapper ABI must still return a promise), and an
      // explicit return annotation keeps its word.
      if (
        !isAsyncLike &&
        !node.type &&
        ret.kind !== "void" &&
        ctxSigs.length === 1 &&
        !!(L.checker.getReturnTypeOfSignature(ctxSigs[0]!).flags & ts.TypeFlags.Void)
      ) {
        ret = VOID;
      }
    }
    // VARIADIC JS functions: a dynRest param (above), or a plain function
    // whose body reads `arguments` (test/common's mustCall wrapper —
    // `function() { ...; return fn.apply(this, arguments); }`). Both mark
    // the func type `rest`: the lifted body takes one trailing dyn-array
    // param, filled by the boxed call thunk with the call's arguments
    // from index params.length on. `arguments` IS that array: a zero-param
    // function has nothing else, and one that DECLARES parameters gives up
    // its declared slots so the array can still be the whole argument list
    // (argumentsRebindsParams — the prologue re-binds the names off it).
    // Arrows never claim it (JS: an arrow's `arguments` is the enclosing
    // function's).
    const hasDynRest = shapes.some((s) => s.mode === "dynRest");
    const hasIslandRest = shapes.some((s) => s.mode === "islandRest");
    const usesArguments =
      !hasDynRest &&
      !ts.isArrowFunction(node) &&
      isJsSourceFile(node.getSourceFile()) &&
      bodyReadsArguments(node);
    let argumentsBound = false;
    if (usesArguments && node.parameters.length > 0) {
      if (
        // Only the two LAMBDA-LIFTED forms: methods and accessors are lowered
        // by lower-classes/lower-stream, which pair their own declareParams
        // with these shapes and have no `%arguments` slot to re-bind from.
        !(ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) ||
        !argumentsRebindsParams(L, node) ||
        // A slot that SPELLS parameters would receive a value whose func
        // type spells none: the arguments-bound form only stands where the
        // value's own signature is the one flowing.
        shapes.length !== node.parameters.length
      ) {
        L.unsupported(
          "SC1090",
          node,
          "'arguments' in functions with declared parameters (use a rest parameter: (...args))",
        );
      }
      shapes.length = 0;
      argumentsBound = true;
    }
    // A SPELLED rest slot (`...xs: T[]`, `...args: unknown[]`) — paramShape's
    // "rest" mode. The ABI slot and a FIXED parameter of the same type are
    // the same C parameter, so the func type used to spell
    // `(...args: unknown[]) => void` and `(x: unknown) => void` identically;
    // mapType has marked the difference since IrType.restIn shipped, but
    // this side — the DECLARATION's own signature — never did, and the two
    // spellings of one function drifted apart. Everything that has to
    // reconcile a lowered function value with a slot's mapped signature
    // reads only the type, so the drift was invisible until something
    // BUILT a call from the slot's side: funcCoerceAdapter handed the
    // callee's packed-array slot the call's FIRST argument, and a
    // `warn(msg, ctx)` through a `(...args: unknown[])` literal bound the
    // message string where the array belonged — `args.length` then read
    // the string's length and `for..of` walked its characters. Marking it
    // here makes the declaration and the signature agree, which is also
    // what makes a rest function value flowing into a rest-typed slot
    // EXACT (typeEquals) instead of adapter-wrapped.
    const hasRestIn = shapes.some((s) => s.mode === "rest");
    return {
      shapes,
      ...(argumentsBound ? { argumentsBound: true as const } : {}),
      funcType: {
        kind: "func",
        // dynRest is EXCLUDED (the boxed thunk fills the trailing dyn
        // array — no spelled slot); islandRest is INCLUDED (the trailing
        // jsval param IS the engine arguments array, the REST host-call
        // adapter's one uniform shape).
        params: shapes.filter((s) => s.mode !== "dynRest").map((s) => s.type),
        ret,
        ...(hasDynRest || usesArguments || hasIslandRest ? { rest: true as const } : {}),
        ...(hasIslandRest ? { restAbi: "jsval" as const } : {}),
        ...(hasRestIn ? { restIn: true as const } : {}),
      },
    };
  }

/** Does this function's OWN body read `arguments`? Nested plain functions
   * and methods have their own `arguments` (the walk skips them); arrows
   * see the enclosing one (the walk descends). Exported for the lowerer's
   * dynFallbackType: tsgo does not synthesize the `arguments` rest
   * parameter into inferred signatures (5.9.3 did — its param-count
   * mismatch was the detector), so the 7 world asks the BODY directly. */
  export function bodyReadsArguments(fn: { body?: ts.Node | undefined }): boolean {
    let found = false;
    if (fn.body === undefined) return false;
    // Iterative walk (walkPreorder): function bodies can hold pathologically
    // deep expression chains that a recursive visit would die on.
    ts.walkPreorder(fn.body, (n) => {
      if (ts.isIdentifier(n) && n.text === "arguments" && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        found = true;
        return "stop";
      }
      if (
        (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
        n !== fn
      ) {
        return "skip"; // own `arguments` scope
      }
      return undefined;
    });
    return found;
  }

/** Is every use of `arguments` in this function's own body a plain READ of
   * `arguments.length`? Nested plain functions and methods have their own
   * `arguments` (skipped); arrows share the enclosing one (descended). */
  function argumentsOnlyLengthReads(fn: { body?: ts.Node | undefined }): boolean {
    let only = true;
    if (fn.body === undefined) return false;
    ts.walkPreorder(fn.body, (n) => {
      if (!only) return "stop";
      if (ts.isIdentifier(n) && n.text === "arguments" && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        const p = n.parent;
        const isLen =
          p !== undefined && ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === "length" && !p.questionDotToken;
        let write = false;
        if (isLen) {
          const pp: ts.Node | undefined = p.parent;
          if (pp !== undefined) {
            if (ts.isBinaryExpression(pp) && pp.left === p) {
              const k = pp.operatorToken.kind;
              write = k === ts.SyntaxKind.EqualsToken ||
                (k >= ts.SyntaxKind.FirstCompoundAssignment && k <= ts.SyntaxKind.LastCompoundAssignment);
            } else if (ts.isPrefixUnaryExpression(pp) || ts.isPostfixUnaryExpression(pp)) {
              write = pp.operator === ts.SyntaxKind.PlusPlusToken || pp.operator === ts.SyntaxKind.MinusMinusToken;
            } else if (ts.isDeleteExpression(pp)) {
              write = true;
            }
          }
        }
        if (!isLen || write) only = false;
        return undefined;
      }
      if (
        (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
        n !== fn
      ) {
        return "skip";
      }
      return undefined;
    });
    return only;
  }

/** Is `arguments` WRITTEN THROUGH in this function's own body — `arguments =
   * v`, `arguments[i] = v`, `arguments.k = v`, `++arguments[i]`, `delete
   * arguments[i]`? Only writes matter: in SLOPPY mode a simple-parameter
   * function's `arguments` slots are ALIASED to the parameter bindings, so a
   * write on either side is visible on the other, and the arguments-bound
   * parameter form (argumentsRebindsParams) copies rather than aliases. */
  function argumentsWrittenInBody(fn: { body?: ts.Node | undefined }): boolean {
    let written = false;
    if (fn.body === undefined) return false;
    const isWriteOf = (target: ts.Node): boolean => {
      const p: ts.Node | undefined = target.parent;
      if (p === undefined) return false;
      if (ts.isBinaryExpression(p) && p.left === target) {
        const k = p.operatorToken.kind;
        return (
          k === ts.SyntaxKind.EqualsToken ||
          (k >= ts.SyntaxKind.FirstCompoundAssignment && k <= ts.SyntaxKind.LastCompoundAssignment)
        );
      }
      if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) {
        return (
          p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken
        );
      }
      return ts.isDeleteExpression(p);
    };
    ts.walkPreorder(fn.body, (n) => {
      if (written) return "stop";
      if (ts.isIdentifier(n) && n.text === "arguments" && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        // The identifier itself, or the access step it heads.
        const access =
          n.parent !== undefined &&
          (ts.isElementAccessExpression(n.parent) || ts.isPropertyAccessExpression(n.parent)) &&
          n.parent.expression === n
            ? n.parent
            : n;
        if (isWriteOf(access)) {
          written = true;
          return "stop";
        }
        return undefined;
      }
      if (
        (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
        n !== fn
      ) {
        return "skip"; // own `arguments` scope
      }
      return undefined;
    });
    return written;
  }

/** Is this node inside STRICT code? A directive prologue on the source file
   * or on any enclosing function body, a class body, or an ES module — the
   * three ways JS turns strictness on. Sloppy code is the only place where
   * `arguments` slots ALIAS the declared parameter bindings.
   *
   * The module test is `isCjsJsFile`, not `ts.isExternalModule`: tsgo marks
   * CommonJS files as external modules too, and a `.cjs` script is sloppy no
   * matter what its export surface looks like. */
  export function inStrictCode(node: ts.Node): boolean {
    const hasUseStrict = (stmts: readonly ts.Statement[]): boolean => {
      for (const s of stmts) {
        // The directive prologue ends at the first non-string-literal
        // expression statement (a template literal is not a directive).
        if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false;
        if (s.expression.text === "use strict") return true;
      }
      return false;
    };
    const sf = node.getSourceFile();
    if (!isCjsJsFile(sf)) return true;
    if (hasUseStrict(sf.statements)) return true;
    let n: ts.Node | undefined = node;
    while (n !== undefined && !ts.isSourceFile(n)) {
      if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return true;
      const body = (n as { body?: ts.Node | undefined }).body;
      if (body !== undefined && ts.isBlock(body) && hasUseStrict(body.statements)) return true;
      n = n.parent;
    }
    return false;
  }

/** The DECLARED-PARAMETER `arguments` form: may `function f(a, b) { … arguments
   * … }` re-bind its parameters OFF the arguments object?
   *
   * `arguments` is the CALL's argument list, not the DECLARATION's. Its length
   * is the count the caller passed and index i is the i-th argument, whether or
   * not a parameter was declared for it — so a signature that keeps its declared
   * ABI slots and appends only the SURPLUS cannot answer `arguments.length` for a
   * short call (`f(1)` against `function f(a, b)`: JS says 1, the slots say 2).
   * That mismatch is why this form was fenced.
   *
   * The lowering therefore does the opposite of appending: the declared
   * parameters LEAVE the ABI and the one synthetic dynRest slot carries the
   * WHOLE argument list — which is exactly the zero-parameter form, whose
   * machinery (completeArgs' pack, the boxed thunk's `rest` from index 0,
   * lowerFunction's `%arguments` local) this reuses verbatim. The prologue then
   * re-binds each declared name as an ordinary mutable body local reading
   * `arguments[i]`; a short call reads undefined off the end of the array, which
   * is precisely what JS gives the parameter, so both spellings answer together.
   *
   * Two gates. The parameters must be a SIMPLE list of implicitly-typed
   * identifiers — a pattern, default, optional or rest parameter has a prologue
   * of its own that the index read does not reproduce, and a param the checker
   * gave a real type to would lose it on the way through dyn. And in SLOPPY code
   * the arguments slots ALIAS the parameter bindings, so a write on either side
   * must be visible on the other: the re-binding is a copy, so a sloppy body that
   * writes a parameter or writes through `arguments` keeps the fence. Strict code
   * (a directive, a class, an ES module) has no aliasing and passes freely. */
  export function argumentsRebindsParams(L: Lowerer,
    fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.MethodDeclaration | ts.ArrowFunction,): boolean {
    if (fn.body === undefined || fn.parameters.length === 0) return false;
    for (const p of fn.parameters) {
      // A `this` parameter is type-world and consumes no argument slot;
      // rather than model the offset, the form keeps its fence.
      if (isThisParameter(p)) return false;
      if (!ts.isIdentifier(p.name)) return false;
      if (p.dotDotDotToken || p.questionToken || p.initializer) return false;
      // A LATE method's parameter types are the declaration file's contextual types (ioredis' `Pipeline.prototype.exec = function (callback)`
      // is typed `Callback<...>` by the .d.ts): the re-bound local is checked-dynamic either way, and a typed use of it takes the usual
      // checked cast, so the type does not decide whether the form is exact.
      if (!L.lateMethodFns.has(fn)) {
        const t = L.typeOf(p.name);
        if ((t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0) return false;
      }
    }
    if (inStrictCode(fn)) return true;
    // `arguments.length` is the one reading the sloppy aliasing cannot reach: a
    // write to a parameter moves the slot's VALUE, never the call's arity. A
    // body whose only use of `arguments` is that read (generate-function's
    // `property(obj, name)`: `if (arguments.length === 1) { name = obj; ... }`)
    // therefore sees the same answer from the copy and from the alias.
    if (argumentsOnlyLengthReads(fn)) return true;
    if (argumentsWrittenInBody(fn)) return false;
    for (const p of fn.parameters) {
      const sym = L.checker.getSymbolAtLocation(p.name);
      if (!sym) return false;
      if (paramWrittenInBody(L, fn.body, sym, (p.name as ts.Identifier).text)) return false;
    }
    return true;
  }

/** The prologue of the arguments-bound parameter form: `var <p_i> =
   * arguments[i]`, one per declared parameter, reading the synthetic dyn
   * array. The locals are MUTABLE (a JS parameter is), and the read is by
   * canonical index string — off the end it answers the undefined singleton,
   * exactly the value JS binds to a parameter a short call did not fill. */
  export function bindArgumentsParams(L: Lowerer,
    params: readonly ts.ParameterDeclaration[],
    argsLocal: IrLocal,
    prologue: IrStmt[],): void {
    params.forEach((param, i) => {
      const loc = locOf(param);
      const name = (param.name as ts.Identifier).text;
      const local = L.declareLocal(param.name, name, DYN, true);
      prologue.push({
        kind: "varDecl",
        localId: local.id,
        init: {
          kind: "dynKeyGet",
          key: { kind: "strLit", value: String(i), type: STRING, loc },
          value: { kind: "varRef", localId: argsLocal.id, type: DYN, loc },
          type: DYN,
          loc,
        },
        loc,
      });
    });
  }

/** Counts of the contextual constraint erasure, read in the same run as the
 * result (SCRIPTC_ERASELAMBDA_WHY): a branch that changed nothing and a
 * branch that never ran are otherwise indistinguishable. */
  let eraseLambdaHits = 0;

/** The lambda half of the constraint-erased generic slot.
 *
 * A record field declared `<S extends K>(s: S, v: M[S]) => R` already maps to
 * ONE concrete closure type: mapTypeInner binds every type parameter to its
 * CONSTRAINT (constraintErasedCtx), on the argument that the body type-checks
 * for every type satisfying the constraint, so the constraint itself is among
 * them. genericValueRef's `pinnedByConstraint` is the producer half for a
 * NAMED generic function flowing into such a slot.
 *
 * The third producer had no half: an object-literal ARROW written against the
 * slot (`setPrivacySetting: async (setting, value) => {...}`). It declares no
 * type parameters of its own — they come from the contextual signature — so
 * nothing installed a binding and `S` reached the body unresolved, which is
 * the SC2001 the privacy coordinator dies on.
 *
 * This yields the same bindings from the CONTEXTUAL signature, so producer and
 * slot are erased by one recipe and agree by construction. The constraint is
 * read off the DECLARATION, like every other site here (a base-constraint
 * query widens a bare parameter instead of admitting it has none), and an
 * UNCONSTRAINED parameter has no widest honest binding — those keep the fence.
 */
  function contextualConstraintErasure(L: Lowerer, node: ts.Node,): { ir: Map<ts.Symbol, IrType>; ts: Map<ts.Symbol, ts.Type>; tsArms: Map<ts.Symbol, readonly ts.Type[]> } | null {
    const why = (r: string): null => {
      if (process.env["SCRIPTC_ERASELAMBDA_WHY"] !== undefined) {
        const sf = node.getSourceFile();
        const p = ts.getLineAndCharacterOfPosition(sf, node.getStart(sf));
        console.error(`ERASELAMBDA skip ${sf.fileName}:${p.line + 1} ${r}`);
      }
      return null;
    };
    // THE FOURTH PRODUCER: an object-literal METHOD that declares the
    // slot's type parameters itself (`{ get<T extends Record<string,
    // unknown>>(sql, params?) {...} }` — zapo's WaSqliteConnection). It is
    // the same shape as the arrow above with the type parameters WRITTEN
    // OUT, and it took the identical slot; only the arrow half existed, so
    // the two spellings of one member disagreed. A MethodDeclaration is not
    // an Expression, so the erasure reads the slot the way
    // objLitMemberTargetType does, and the bindings come from the METHOD's
    // OWN type-parameter declarations — tsc has already checked the method
    // against the slot, so the two parameter lists correspond one for one,
    // and reading the method's own constraints keeps the recipe identical
    // to mapTypeInner's (`constraintErasedCtx` reads the DECLARATION's
    // constraints too).
    const objLitMethod =
      ts.isMethodDeclaration(node) &&
      node.parent !== undefined &&
      ts.isObjectLiteralExpression(node.parent) &&
      node.typeParameters !== undefined &&
      node.typeParameters.length > 0;
    if (!objLitMethod && !ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return null;
    if (!objLitMethod && (node as ts.SignatureDeclaration).typeParameters !== undefined) return null;
    const ctxType = objLitMethod
      ? (objLitMemberTargetType(L, node) ?? undefined)
      : L.checker.getContextualType(node);
    if (ctxType === undefined) return null;
    const sigs = L.checker.getCallSignatures(L.checker.getNonNullableType(ctxType));
    if (sigs.length !== 1) return null;
    const sig = sigs[0]!;
    const tps = sig.getTypeParameters();
    if (tps === undefined || tps.length === 0) return null;
    const sigDecl = L.checker.signatureDeclaration(sig);
    const tpDecls = sigDecl !== undefined && ts.isFunctionLike(sigDecl) ? sigDecl.typeParameters : undefined;
    if (tpDecls === undefined || tpDecls.length !== tps.length) return why("no type-parameter declarations");
    // The method's own type parameters are the ones its BODY reads; the
    // slot's are what the constraint erasure was computed from. Bind both
    // sets to the same constraint types, so the body and the slot are
    // erased by one recipe. The counts must agree — a method that declares
    // a different arity than the slot it fills has no correspondence to
    // bind, and keeps the fence.
    const ownDecls = objLitMethod ? (node as ts.MethodDeclaration).typeParameters : undefined;
    if (objLitMethod && (ownDecls === undefined || ownDecls.length !== tps.length)) {
      return why("object-literal method's type-parameter arity differs from the slot's");
    }
    const ir = new Map<ts.Symbol, IrType>();
    const tsMap = new Map<ts.Symbol, ts.Type>();
    const tsArms = new Map<ts.Symbol, readonly ts.Type[]>();
    for (const [i, tp] of tps.entries()) {
      const src = tpDecls[i]?.constraint ?? tpDecls[i]?.defaultType;
      const sym = tp.getSymbol();
      if (sym === undefined) return why("type parameter without constraint or default");
      let mapped: IrType | null;
      let srcT: ts.Type | null = null;
      let arms: readonly ts.Type[] | null = null;
      if (src === undefined) {
        // The SLOT's own answer for a bare `<T>`: the union of the types
        // the program instantiates it at (constraintErasedCtx). The
        // producer must be erased by the SAME recipe or the closure it
        // builds does not fit the slot it fills, so it reads the identical
        // set off the identical declaration and interns the identical
        // union.
        // Gated exactly as the slot side is: only a SIGNATURE-ONLY member
        // (a MethodSignature — no body, so nothing to monomorphize) takes
        // the learned union. Everything with a body keeps the fence and
        // its existing per-call-site instances.
        if (sigDecl === undefined || sigDecl.kind !== ts.SyntaxKind.MethodSignature) {
          return why("type parameter without constraint or default");
        }
        const tpDecl = tpDecls[i];
        arms = tpDecl === undefined ? null : L.unconstrainedTpArms(tpDecl);
        if (arms === null || arms.length === 0) return why("type parameter without constraint or default");
        mapped = erasedUnionOfArms(arms, L.typeCtx);
        if (mapped === null) return why("a learned instantiation does not map");
      } else {
        try {
          // The SAME recipe the slot side uses (constraintErasedCtx): the
          // declaration says whether a constraint was written, the checker
          // says what it is after the enclosing type's own parameters are
          // substituted. The two must agree or the closure a producer
          // builds does not fit the slot it fills.
          srcT = instantiatedConstraint(L.checker, tp, tpDecls[i], src);
        } catch {
          return why("constraint type node threw");
        }
        mapped = L.mapTypeOf(srcT);
        if (!mapped || mapped.kind === "void") {
          return why(`constraint does not map: ${L.checker.typeToString(srcT).slice(0, 70)}`);
        }
      }
      ir.set(sym, mapped);
      if (srcT !== null) tsMap.set(sym, srcT);
      if (arms !== null) tsArms.set(sym, arms);
      // The method's OWN parameter at this position, bound to the SAME
      // constraint — the body names that symbol, not the slot's.
      if (ownDecls !== undefined) {
        const ownName = ownDecls[i]?.name;
        const ownSym = ownName !== undefined ? L.checker.getSymbolAtLocation(ownName) : undefined;
        if (ownSym === undefined) return why("object-literal method's type parameter has no symbol");
        ir.set(ownSym, mapped);
        if (srcT !== null) tsMap.set(ownSym, srcT);
        if (arms !== null) tsArms.set(ownSym, arms);
      }
    }
    if (process.env["SCRIPTC_ERASELAMBDA_WHY"] !== undefined) {
      const sf = node.getSourceFile();
      const p = ts.getLineAndCharacterOfPosition(sf, node.getStart(sf));
      const shown = [...tsMap.values()].map((t) => L.checker.typeToString(t).slice(0, 60)).join(" | ");
      console.error(`ERASELAMBDA erase ${sf.fileName}:${p.line + 1} <${shown}> hits=${eraseLambdaHits + 1}`);
    }
    eraseLambdaHits++;
    return { ir, ts: tsMap, tsArms };
  }

/** Lifts an arrow function / function expression / nested declaration /
   * object-literal shorthand method to a module-level function and yields
   * the `closure` expression creating it. */
  export function lowerLambda(L: Lowerer, node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,): IrExpr {
    // An arrow written against a GENERIC slot lowers under the same
    // constraint erasure the slot's own type took (see
    // contextualConstraintErasure). The bindings must be live for the
    // SIGNATURE as well as the body: the parameter types are where the
    // unresolved parameter surfaces first.
    const erasure = contextualConstraintErasure(L, node);
    if (erasure === null) return lowerLambdaInner(L, node);
    const prevIr = L.typeParamBindings;
    const prevTs = L.typeParamTsBindings;
    const prevArms = L.typeParamTsArmsBindings;
    const prevIndexUnion = L.typeCtx.indexUnionOk;
    const prevRestTuple = L.typeCtx.restTupleFromErasure;
    // Merged over any OUTER instantiation: an erased arrow can sit inside a
    // monomorphized generic body, whose bindings the inner walk still needs.
    L.typeParamBindings = new Map([...(prevIr ?? []), ...erasure.ir]);
    L.typeParamTsBindings = new Map([...(prevTs ?? []), ...erasure.ts]);
    L.typeParamTsArmsBindings = new Map([...(prevArms ?? []), ...erasure.tsArms]);
    // The same two flags constraintErasedCtx sets for the slot's type: `M[K]`
    // under a key-union binding means the union of the named property types,
    // and a rest tuple comes from the erasure.
    L.typeCtx.indexUnionOk = true;
    L.typeCtx.restTupleFromErasure = true;
    // An object-literal generic METHOD is erased with its OWN type
    // parameters bound; lambdaSignature's generic fence stands down for
    // this node alone (see Lowerer.erasedGenericMethods).
    const ownGeneric =
      ts.isMethodDeclaration(node) && node.typeParameters !== undefined && node.typeParameters.length > 0;
    if (ownGeneric) L.erasedGenericMethods.add(node);
    try {
      return lowerLambdaInner(L, node);
    } finally {
      L.typeParamBindings = prevIr;
      L.typeParamTsBindings = prevTs;
      L.typeParamTsArmsBindings = prevArms;
      L.typeCtx.indexUnionOk = prevIndexUnion;
      L.typeCtx.restTupleFromErasure = prevRestTuple;
      if (ownGeneric) L.erasedGenericMethods.delete(node);
    }
  }

/** Does this non-arrow function EXPRESSION read `this` (outside nested
 * non-arrow functions and classes, which rebind it) while sitting in a slot
 * typed `(this: AbortSignal, event: Event) => void`? Then the closure takes
 * the Event (declared or synthetic) and binds `this` to its currentTarget.
 * Null for everything else, which keeps the existing SC1080 story. */
  function eventListenerThis(L: Lowerer, node: ts.Node, funcType: IrType & { kind: "func" }): true | null {
    if (!ts.isFunctionExpression(node) || node.body === undefined) return null;
    if (funcType.params.length > 1 || (funcType.params.length === 1 && funcType.params[0]!.kind !== "event")) return null;
    // ITERATIVE (explicit stack): this runs before the compiler's depth guard,
    // and a function body can be nested thousands of levels deep.
    let readsThis: ts.Node | null = null;
    const stack: ts.Node[] = [node.body];
    while (stack.length > 0 && readsThis === null) {
      const n = stack.pop()!;
      if (n.kind === ts.SyntaxKind.ThisKeyword) { readsThis = n; break; }
      if ((ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n) ||
           ts.isSetAccessor(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) && n !== node) continue;
      ts.forEachChild(n, (c) => { stack.push(c); });
    }
    if (readsThis === null) return null;
    const thisKind = L.mapTypeOf(L.typeOf(readsThis))?.kind;
    if (thisKind !== "abortSignal" && thisKind !== "dyn" && thisKind !== undefined) return null;
    // The slot is an Event listener when its own type says so, or when the
    // function is the listener argument of addEventListener('abort', fn) on
    // a signal (whose lib parameter type is a union of listener forms).
    const ctx = L.checker.getContextualType(node);
    const slot = ctx === undefined ? null : L.mapTypeOf(ctx);
    if (slot !== null && slot !== undefined && slot.kind === "func" && slot.params.length === 1 && slot.params[0]!.kind === "event") return true;
    const call = node.parent;
    if (call !== undefined && ts.isCallExpression(call) && call.arguments[1] === node &&
        ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "addEventListener" &&
        L.mapTypeOf(L.typeOf(call.expression.expression))?.kind === "abortSignal") return true;
    return null;
  }

  function lowerLambdaInner(L: Lowerer, node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,): IrExpr {
    const loc = locOf(node);
    const lamSig = L.lambdaSignature(node);
    const { shapes, argumentsBound } = lamSig;
    let funcType = lamSig.funcType;
    // An abort listener's `this` is the signal (Node calls a function
    // listener with this === currentTarget): see eventListenerThis.
    const evThis = eventListenerThis(L, node, funcType);
    if (evThis !== null && funcType.params.length === 0) funcType = { ...funcType, params: [EVENT_T] };
    // A lambda IS a value: the exact-arity rule applies at birth. The
    // contextual (target) type decides — `(x?: number) => void` may flow
    // into a slot annotated `(x: number | undefined) => void` (same ABI
    // signature), anything else is fenced. Nested function declarations
    // aren't expressions and have no target — always fenced.
    //
    // An OBJECT-LITERAL METHOD is not an expression either, and used to be
    // fenced with them — but it is not in the same position. It HAS a
    // target: the record slot the annotated literal fills, which is
    // exactly the "(x: T | undefined) => R" spelling the rule already
    // admits from an arrow in the same property. `{ run(sql, params?) }`
    // and `{ run: (sql, params?) => ... }` are one type two ways, and only
    // the arrow compiled. objLitMemberTargetType resolves the slot the way
    // getContextualType would if a MethodDeclaration were an Expression;
    // when the literal is unannotated it answers null and the fence stands
    // as before.
    L.requireExactArityValue(
      node,
      ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? node : null,
      shapes,
      funcType,
      objLitMemberTargetType(L, node),
    );
    const nameIdent =
      !ts.isArrowFunction(node) && node.name && ts.isIdentifier(node.name) ? node.name : null;
    const baseName = nameIdent ? nameIdent.text : "";
    const fnName = `%fn${L.lambdaCounter++}${baseName ? `_${baseName}` : ""}`;
    // The VALUE's JS name, which the symbol above is not: JS names a
    // function at its creation site, and an anonymous arrow in a binding
    // or property position takes that binding's name (NamedEvaluation) —
    // jsFuncNameOf is exactly that set. ACCESSORS decline: node spells
    // their name `get x`/`set x`, spelled here from the static key (a computed
    // key the checker cannot fold keeps the empty name).
    // The empty string is the honest answer for `arr.map((x) => x)`.
    const accessorKey = ts.isAccessor(node) ? propertyNameText(L, node.name) : null;
    const jsName = ts.isAccessor(node)
      ? (accessorKey === null ? "" : `${ts.isGetAccessorDeclaration(node) ? "get" : "set"} ${accessorKey}`)
      : (nameIdent ? nameIdent.text : (jsFuncNameOf(node, L) ?? ""));
    // Named function expressions/declarations can self-reference by name; an
    // object-literal method's name is a PROPERTY, not a binding — no self.
    const selfSymbol =
      nameIdent && !ts.isMethodDeclaration(node) && !ts.isAccessor(node)
        ? (L.checker.getSymbolAtLocation(nameIdent) ?? null)
        : null;

    // Async lambdas — object-literal async METHODS included (a method in
    // an object literal is a function value in a record field; no vtable
    // exists to dispatch through): the VALUE's type returns Promise<T>,
    // the lifted body returns the inner T (a `return v` fulfills with v).
    const isAsync =
      !ts.isAccessor(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
    if (isAsync && funcType.ret.kind !== "promise") L.badType(node, L.typeOf(node));
    // Generator lambdas (function* expressions and object-literal
    // *methods): the VALUE's type returns the generator; the lifted body
    // returns the TReturn channel (a `return v` is the done-value).
    const isGenerator = node.asteriskToken !== undefined;
    if (isGenerator && funcType.ret.kind !== "generator") L.badType(node, L.typeOf(node));
    const bodyReturn = isGenerator
      ? L.genBodyReturnType(funcType.ret)
      : L.bodyReturnType(isAsync, funcType.ret);

    const fnCtx = newFnCtx(true, selfSymbol, funcType, bodyReturn);
    fnCtx.isAsync = isAsync;
    // An arrow binds neither `this` nor `arguments` (JS scoping): the
    // ARGUMENTS_BINDING walk resolves outward through this frame.
    fnCtx.isArrow = ts.isArrowFunction(node);
    if (isGenerator && funcType.ret.kind === "generator") {
      fnCtx.generator = { yieldT: funcType.ret.yieldT, nextT: funcType.ret.nextT };
    }
    L.fnStack.push(fnCtx);
    try {
      // ARGUMENTS-BOUND parameters: lambdaSignature dropped the declared
      // shapes, so nothing here is a parameter — the whole list re-binds off
      // the synthetic array below.
      const { params, prologue } = L.declareParams(argumentsBound ? [] : node.parameters, shapes);
      // The listener's `this`, snapshotted at entry from the event's
      // currentTarget (Node: the receiver at call time, so a later
      // read after the dispatch ended still names the signal). The event
      // is the declared first parameter, or a synthetic one when the
      // function declares none (mongodb's `function () { this.reason }`).
      if (evThis !== null) {
        let evId: string;
        if (params.length === 0) {
          const synth = L.declareHiddenLocal("%ev", EVENT_T);
          params.push({ localId: synth.id, name: "%ev", type: EVENT_T });
          evId = synth.id;
        } else {
          evId = params[0]!.localId;
        }
        const thisLocal = L.declareThis(ABORTSIGNAL_T);
        prologue.push({
          kind: "varDecl",
          localId: thisLocal.id,
          init: { kind: "libCall", fn: "evt.target", args: [{ kind: "varRef", localId: evId, type: EVENT_T, loc }], type: ABORTSIGNAL_T, loc },
          loc,
        });
      }
      // The VARIADIC `arguments` form (rest-marked with no declared rest
      // param): a synthetic trailing dyn-array param carries the call's
      // arguments; `arguments` reads resolve to it (identifier lowering).
      if (funcType.rest && !shapes.some((s) => s.mode === "dynRest" || s.mode === "islandRest")) {
        const argsLocal = L.declareArgumentsLocal();
        params.push({ localId: argsLocal.id, name: "%arguments", type: DYN });
        if (argumentsBound) bindArgumentsParams(L, node.parameters, argsLocal, prologue);
      }

      let body: IrStmt[];
      if (ts.isBlock(node.body!)) {
        body = L.lowerStmts(node.body!.statements);
      } else {
        // Bare-expression arrow body: `x => e` is `x => { return e; }`
        // (or an expression statement when the signature returns void — or
        // when a union-returning signature wraps a void expression, whose
        // value is the implicit undefined arm appended below).
        const bodyExpr = node.body as ts.Expression;
        if (bodyReturn.kind === "void") {
          // `() => undefined` — the return type maps to void (standalone
          // undefined IS void in the type mapping) and the body value is a
          // bare unit literal: a pure no-op, dropped rather than tripping
          // the validator's bare-unitLit rule (typeCheckReturnExpression).
          // A `void e` body rides the statement lowering (the value is
          // discarded here, so the operand evaluates for effect alone —
          // `(name) => void doThing(name)`, the fire-and-forget arrow).
          let stripped: ts.Expression = bodyExpr;
          while (ts.isParenthesizedExpression(stripped)) stripped = stripped.expression;
          if (
            ts.isVoidExpression(stripped) ||
            // `(err) => (err ? reject(err) : resolve(v))`: a conditional whose
            // arms are both void is a branch spelled as an expression, and in
            // this void-returning body its value is discarded, so it takes the
            // statement lowering (the IR has no void ternary).
            (ts.isConditionalExpression(stripped) && L.mapTypeOf(L.typeOf(stripped))?.kind === "void")
          ) {
            body = [L.lowerExprStatement(stripped)];
          } else {
            const value = L.lowerExpr(bodyExpr);
            body = value.kind === "unitLit" ? [] : [{ kind: "exprStmt", expr: value, loc: locOf(node.body!) }];
          }
        } else {
          if ((bodyReturn.kind === "f64" || bodyReturn.kind === "string" || bodyReturn.kind === "bool") && isWidenedValueNode(L, bodyExpr)) {
            L.unsupported(
              "SC1100",
              bodyExpr,
              `a value from a call whose function can return undefined (its JSDoc return claim is contradicted by a bare return) returned through a '${L.fmt(bodyReturn)}' return slot ` +
                `(Node carries the undefined; the slot cannot) - give the enclosing function a JSDoc return type that includes undefined`,
            );
          }
          let value = L.lowerExpr(bodyExpr);
          // The RETURN destination for recordKeyReadAtUndefinedArm. A concise
          // arrow body IS a return completion, so it takes the same rung the
          // `return <expr>` statement takes (Lowerer.keyedReadAtReturnSlot),
          // shared rather than spelled twice -- spelling asyncReturnFlatten
          // twice is exactly how the settle-or-value union came to be handled
          // in the statement form and not here.  A declined rung leaves the
          // value untouched.
          value = L.keyedReadAtReturnSlot(value, bodyReturn, bodyExpr) ?? value;
          // An async concise body: the async machinery RESOLVES a returned
          // thenable into the function's own promise. That is exactly the
          // `return <expr>` statement's completion, so it is exactly the
          // same rule — asyncReturnFlatten, shared with lowerReturnValue
          // rather than spelled twice. Spelling it twice is how the
          // SETTLE-OR-VALUE union came to be handled in the statement form
          // and not here: `async (x: string | Promise<string>) => x` kept
          // throwing the uncoded "not representable in the target union"
          // TypeError after the statement form was fixed
          // (estado-promiseunion.md §5).
          value = L.asyncReturnFlatten(value, bodyReturn, isAsync);
          body =
            value.type.kind === "void" && L.wrappedUndefined(bodyReturn, locOf(node.body!))
              ? [{ kind: "exprStmt", expr: value, loc: locOf(node.body!) }]
              : [
                  {
                    kind: "return",
                    value: L.coerceInto(bodyExpr, value, bodyReturn),
                    loc: locOf(node.body!),
                  },
                ];
        }
      }
      body = [...prologue, ...body];
      // Bare-expression bodies never pass through lowerStmts, so the
      // lib-boundary chokepoint runs here (idempotent for block bodies,
      // whose statements were already walked). A fence poisons the
      // enclosing statement — the lambda IS part of it.
      enforceLibBoundary(L, body);
      appendImplicitUndefinedReturn(L, body, bodyReturn, loc);

      const ctx = L.ctx;
      const lifted: IrFunction = {
        name: fnName,
        jsName,
        valueCode: fnValueCodeOfNode(node),
        params,
        returnType: bodyReturn,
        locals: ctx.locals,
        captures: ctx.captures!,
        body,
        loc,
      };
      if (isAsync) lifted.async = true;
      if (fnCtx.generator) lifted.generator = fnCtx.generator;
      L.liftedFns.push(lifted);
      return { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
    } finally {
      L.fnStack.pop();
    }
  }

/** `p.then(f)` / `p.catch(handler)` / `p.finally(cb)` — fiber-level
   * DESUGARS. Each synthesizes a small async wrapper (lifted like a
   * lambda) and calls it with the receiver, so promise machinery,
   * microtask ordering, and rejection bookkeeping all ride the existing
   * await path:
   *
   *   p.then(f)    ≡ (async (pp, f) => { return f(await pp); })(p, f)
   *   p.catch(h)   ≡ (async (pp) => { try { return await pp; } catch (e) { <h's body> } })(p)
   *   p.finally(f) ≡ (async (pp, f) => { try { const v = await pp; f(); return v; } catch (e) { f(); throw e; } })(p, f)
   *
   * Node-exact by construction: the wrapper's await parks on pending
   * receivers and takes the settled-await microtask hop otherwise; the
   * catch handler's parameter binds the rejection reason as a CAUGHT
   * local — the typed-catch machinery (instanceof/typeof narrowing,
   * rethrow) IS the handler's surface; a handler throw rejects the
   * result; a handler falling off its end resolves with undefined
   * (checker-typed — the result union carries the arm); an unawaited
   * rejected result enters the unhandled-rejection ledger. The catch
   * HANDLER must be an inline arrow/function expression: its parameter
   * becomes the catch binding, and a handler VALUE would need a
   * caught-typed closure parameter, which cannot exist. finally takes
   * any () => void closure (its callback sees no arguments). then takes
   * exactly one FULFILLMENT handler (any closure value of the settled
   * value's type — the two-argument onRejected form stays fenced toward
   * .catch); a promise-returning handler flattens through the async
   * return path, a receiver rejection passes through untouched (the
   * wrapper's await re-throws it), and a handler throw rejects the
   * result — the spec's onFulfilled rules by construction. Null for
   * non-promise receivers and other members. */
  /** The storage type behind a promise-valued expression whose CHECKER type
   * has no mapping — the dynamic-import receiver rule (--dynamic): a direct
   * `import("...")` call is the island promise itself; an identifier bound
   * to a promise-of-jsval local or module global answers the binding's
   * type. Null everywhere else. */
  function islandPromiseStorageTypeOf(L: Lowerer, e: ts.Expression): IrType | null {
    const direct = importCallHandleType(e);
    if (direct?.kind === "promise") return direct;
    if (!ts.isIdentifier(e)) return null;
    const local = L.resolveLocal(e);
    if (local?.type.kind === "promise" && local.type.inner.kind === "jsval") return local.type;
    if (local) return null;
    let sym = L.checker.getSymbolAtLocation(e);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = L.checker.getAliasedSymbol(sym);
    const g = sym ? L.globalsBySymbol.get(sym) : undefined;
    if (g?.type.kind === "promise" && g.type.inner.kind === "jsval") return g.type;
    return null;
  }

/** Marks an INLINE then-handler's unannotated identifier parameters for
   * the island-handle (jsval) binding type — paramShape's early-out. Only
   * the inline arrow/function forms qualify: a handler VALUE keeps its own
   * declared signature (and the settled-type equality check below). */
  function markJsvalHandlerParams(L: Lowerer, handler: ts.Expression): void {
    let e = handler;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isArrowFunction(e) && !ts.isFunctionExpression(e)) return;
    for (const p of e.parameters) {
      if (ts.isIdentifier(p.name) && p.type === undefined && !p.dotDotDotToken && !p.initializer) {
        L.jsvalParamOverrides.add(p);
      }
    }
  }

/** `p.then(onFulfilled, onRejected)`.
 *
 * NOT `.then(f).catch(r)`: there r would also see whatever f threw, while the
 * spec routes only the RECEIVER's rejection to it. So only the await sits in
 * the try, and the fulfillment handler runs after it:
 *
 *   async (p, cb, rb) => {
 *     let v;
 *     try { v = await p; }
 *     catch (e) { return coerce(rb(caughtToDyn(e))); }   // rb's own throw propagates
 *     return coerce(cb(v));                              // cb's throw propagates too
 *   }
 *
 * The rejection reason arrives as a checked-dynamic value — that is what a
 * caught value IS, and narrowing it to a declared parameter type would be a
 * cast nobody wrote. A handler wanting anything else answers null and the
 * caller fences. Both handlers' results coerce into the call's own promise
 * payload, so a handler returning a promise flattens like `return p` in any
 * async body. */
  function thenTwoHandlerDesugar(L: Lowerer, call: ts.CallExpression,
    receiver: IrExpr,
    promT: IrType & { kind: "promise" },
    inner: IrType,
    loc: SrcLoc,): IrExpr | null {
    // An absent fulfillment handler (`then(undefined, onRejected)`, mongodb's `.then(undefined, squashError)`) is the
    // spec's identity substitution: the settled value flows through as the result, only the rejection reaches rb.
    let fulfilAbsent = false;
    {
      let a: ts.Expression = call.arguments[0]!;
      while (ts.isParenthesizedExpression(a)) a = a.expression;
      fulfilAbsent = a.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(a) && a.text === "undefined" && (L.typeOf(a).flags & ts.TypeFlags.Undefined) !== 0);
    }
    const cb: IrExpr = fulfilAbsent
      ? { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }
      : L.lowerExpr(call.arguments[0]!);
    const rb = L.lowerExpr(call.arguments[1]!);
    if (rb.type.kind !== "func") return null;
    if (!fulfilAbsent && cb.type.kind !== "func") return null;
    if (rb.type.params.length > 1) return null;
    if (cb.type.kind === "func" && cb.type.params.length > 1) return null;
    const cbParam = cb.type.kind === "func" ? cb.type.params[0] : undefined;
    if (cbParam !== undefined && !typeEquals(cbParam, inner)) return null;
    const rbParam = rb.type.params[0];
    if (rbParam !== undefined && rbParam.kind !== "dyn") return null;
    const resultT = L.mapTypeOf(L.typeOf(call));
    if (resultT?.kind !== "promise") return null;
    const R = resultT.inner;

    const fnName = `%fn${L.lambdaCounter++}_then2`;
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: fulfilAbsent ? [promT, rb.type] : [promT, cb.type, rb.type],
      ret: resultT,
    };
    const fnCtx = newFnCtx(true, null, funcType, R);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const pLocal = L.declareHiddenLocal("p", promT);
      const cbLocal = fulfilAbsent ? null : L.declareHiddenLocal("cb", cb.type);
      const rbLocal = L.declareHiddenLocal("rb", rb.type);
      const eLocal = L.declareHiddenLocal("e", CAUGHT);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      // The settled value outlives the try (the fulfillment handler runs
      // after it), so the slot is declared outside and ASSIGNED inside.
      const vLocal =
        (cbParam !== undefined || fulfilAbsent) && inner.kind !== "void" ? L.declareHiddenLocal("v", inner) : null;
      // Assigned inside the try, read after it: a mutable slot, unlike the
      // single-handler desugar's const (there the handler runs in the try).
      if (vLocal) vLocal.mutable = true;
      const tryBody: IrStmt[] = vLocal
        ? [{ kind: "assign", localId: vLocal.id, value: awaitE, loc }]
        : [{ kind: "exprStmt", expr: awaitE, loc }];

      const handlerReturn = (callee: IrLocal, args: IrExpr[], fnT: IrType & { kind: "func" }): IrStmt => {
        const hCall: IrExpr = {
          kind: "callValue",
          callee: { kind: "varRef", localId: callee.id, type: fnT, loc },
          args,
          type: fnT.ret,
          loc,
        };
        if (R.kind === "void") {
          const drop: IrStmt =
            hCall.type.kind === "promise"
              ? { kind: "exprStmt", expr: { kind: "awaitExpr", value: hCall, type: hCall.type.inner, loc }, loc }
              : { kind: "exprStmt", expr: hCall, loc };
          return { kind: "block", body: [drop, { kind: "return", value: null, loc }], loc };
        }
        const value =
          hCall.type.kind === "promise" && R.kind !== "promise"
            ? L.coerceInto(call, { kind: "awaitExpr", value: hCall, type: hCall.type.inner, loc }, R)
            : L.coerceInto(call, hCall, R);
        return { kind: "return", value, loc };
      };

      const catchBody: IrStmt[] = [
        handlerReturn(
          rbLocal,
          rbParam === undefined
            ? []
            : [{ kind: "caughtToDyn", value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc }, type: DYN, loc }],
          rb.type,
        ),
      ];
      const body: IrStmt[] = [];
      if (vLocal) body.push({ kind: "varDecl", localId: vLocal.id, init: null, loc });
      body.push({ kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc });
      if (fulfilAbsent || cbLocal === null) {
        // Identity substitution: the settled value is the result, coerced into the call's own payload type.
        body.push(
          R.kind === "void" || vLocal === null
            ? { kind: "return", value: null, loc }
            : { kind: "return", value: L.coerceInto(call, { kind: "varRef", localId: vLocal.id, type: inner, loc }, R), loc },
        );
      } else {
        body.push(
          handlerReturn(
            cbLocal,
            vLocal ? [{ kind: "varRef", localId: vLocal.id, type: inner, loc }] : [],
            cb.type as IrType & { kind: "func" },
          ),
        );
      }

      const ctx = L.ctx;
      L.liftedFns.push({
        name: fnName,
        params: [
          { localId: pLocal.id, name: pLocal.name, type: promT },
          ...(cbLocal !== null ? [{ localId: cbLocal.id, name: cbLocal.name, type: cb.type }] : []),
          { localId: rbLocal.id, name: rbLocal.name, type: rb.type },
        ],
        returnType: R,
        locals: ctx.locals,
        captures: ctx.captures!,
        body,
        loc,
        async: true,
      });
      const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
      return { kind: "callValue", callee: closure, args: fulfilAbsent ? [receiver, rb] : [receiver, cb, rb], type: resultT, loc };
    } finally {
      L.fnStack.pop();
    }
  }

/** `.catch(h)` where `h` is a handler VALUE rather than an inline function
   * literal — a named function, an imported one, or a binding like the
   * `reject` of an enclosing Promise executor.
   *
   * The inline form exists because the handler's PARAMETER becomes the
   * typed-catch binding directly. A value has no parameter to bind, so it
   * takes the caught value as an ordinary ARGUMENT: a lifted async helper
   * awaits the receiver, and on rejection calls the BOXED handler with
   * caughtToDyn's identity-preserving snapshot — the same shape the
   * dyn-inner `.catch` above already uses, and the same shape writing
   * `.catch((e) => h(e))` by hand produces.
   *
   * Answers null (the caller keeps the fence) in two cases. The handler
   * cannot be boxed — a non-callable or union-typed argument, where JS's
   * own substitution rules differ, or a METHOD reference, whose `this` JS
   * unbinds and this lowering would not. Or the COMBINED result cannot
   * take what the handler returns: the result IS the checked-dynamic value
   * (fine, the dyn return reaches it unchanged), or the handler returns
   * nothing and the result is void or a union with an undefined arm (fine,
   * that undefined is what the handler contributes) — and otherwise
   * reading a static T back out of a dyn return would be an unchecked
   * narrow, where a wrong answer is worse than the refusal. */
  function lowerCatchHandlerValue(L: Lowerer, call: ts.CallExpression, receiver: IrExpr,
    promT: IrType & { kind: "promise" }, inner: IrType, callTs: ts.Type, loc: SrcLoc,): IrExpr | null {
    const argNode = call.arguments[0]!;
    let cb = probeLower(L, argNode);
    if (cb === null) return null;
    if (
      cb.type.kind === "func" &&
      canBoxFuncIntoDyn(cb.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      cb = { kind: "dynFrom", value: cb, type: DYN, loc };
    }
    if (cb.type.kind !== "dyn") return null;
    const resultT = L.mapTypeOf(callTs);
    if (resultT?.kind !== "promise") return null;
    const R = resultT.inner;
    // Does the handler RETURN anything? The checker answers from its one
    // call signature: `void`/`undefined` (and the always-throwing `never`,
    // which returns by not returning) means the rejection arm of the
    // combined result is exactly `undefined`, so the handler's dyn result
    // may be discarded. Anything else has to reach the result promise, and
    // reading a static T back out of a dyn would be an unchecked narrow —
    // decline, and let the fence stand.
    const sigs = L.checker.getCallSignatures(L.typeOf(argNode));
    if (sigs.length !== 1) return null;
    const retTs = L.checker.getReturnTypeOfSignature(sigs[0]!);
    const returnsNothing =
      (retTs.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) !== 0;
    // The UNDEFINED arm of a union result (`Promise<void[] | void>` —
    // `Promise.all(chains).catch(reject)`, where the fulfilled arm is the
    // receiver's array and the rejected arm is the handler's undefined).
    const undefTag =
      R.kind === "union"
        ? (L.unions.get(R.unionId)?.arms ?? []).findIndex((a) => a.kind === "undefinedT")
        : -1;
    if (R.kind === "dyn") {
      // The result IS the checked-dynamic value: the handler's return
      // reaches it unchanged, whatever it is.
    } else if (returnsNothing && (R.kind === "void" || undefTag >= 0)) {
      // The handler contributes undefined, which the result's own shape
      // already spells.
    } else {
      return null;
    }
    const fnName = `%fn${L.lambdaCounter++}_catchval`;
    const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT, DYN], ret: resultT };
    const fnCtx = newFnCtx(true, null, funcType, R);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const pLocal = L.declareHiddenLocal("p", promT);
      const cbLocal = L.declareHiddenLocal("cb", DYN);
      const eLocal = L.declareHiddenLocal("e", CAUGHT);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      // The FULFILLED path passes the receiver's value straight through,
      // exactly as the inline form's try body does.
      const tryBody: IrStmt[] =
        R.kind === "void"
          ? [{ kind: "exprStmt", expr: awaitE, loc }, { kind: "return", value: null, loc }]
          : [{ kind: "return", value: L.coerceInto(call, awaitE, R), loc }];
      const handlerCall: IrExpr = {
        kind: "dynCall",
        callee: { kind: "varRef", localId: cbLocal.id, type: DYN, loc },
        calleeName: jsFuncNameOf(argNode) ?? "onRejected",
        args: [
          {
            kind: "caughtToDyn",
            value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc },
            type: DYN,
            loc,
          },
        ],
        type: DYN,
        loc,
      };
      const catchBody: IrStmt[] =
        R.kind === "dyn"
          ? [{ kind: "return", value: handlerCall, loc }]
          : R.kind === "void"
            ? [{ kind: "exprStmt", expr: handlerCall, loc }, { kind: "return", value: null, loc }]
            : [
                { kind: "exprStmt", expr: handlerCall, loc },
                {
                  kind: "return",
                  value: {
                    kind: "unionWrap",
                    unionId: (R as IrType & { kind: "union" }).unionId,
                    tag: undefTag,
                    value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
                    type: R,
                    loc,
                  },
                  loc,
                },
              ];
      const ctx = L.ctx;
      L.liftedFns.push({
        name: fnName,
        params: [
          { localId: pLocal.id, name: pLocal.name, type: promT },
          { localId: cbLocal.id, name: cbLocal.name, type: DYN },
        ],
        returnType: R,
        locals: ctx.locals,
        captures: ctx.captures!,
        body: [{ kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc }],
        loc,
        async: true,
      });
      const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
      return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
    } finally {
      L.fnStack.pop();
    }
  }

/** The spelling V8 gives a callee in its "x is not a function" TypeError:
 * an argument list prints as `(...)`, so `id(5).then` reads `id(...).then`
 * (the source text would carry the literal arguments). Chains V8 prints as
 * plain names and member reads are rebuilt; any other shape keeps its text. */
export function v8CallSite(e: ts.Expression): string {
  // The type-only wrappers are erased: V8 runs `(e).m()` and names the callee `e.m`.
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertion(e)) return v8CallSite(e.expression);
  if (ts.isIdentifier(e)) return e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isPropertyAccessExpression(e)) return `${v8CallSite(e.expression)}${e.questionDotToken ? "?." : "."}${e.name.text}`;
  if (ts.isCallExpression(e)) return `${v8CallSite(e.expression)}(...)`;
  return e.getText();
}

export function lowerPromiseMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    // chainBlocked, not a raw token test. A raw test declines the
    // RE-DISPATCH lowerOptionalChain performs with the receiver already
    // bound to a chainRecv — the chain has proved the receiver non-nullish
    // and asked for the plain lowering, and a raw `questionDotToken` check
    // reads the token that is still on the node and says no. That turned
    // `p?.then(...)` / `p?.catch(...)` / `p?.finally(...)` into an SC2020
    // naming the member, when the only unsupported thing about the site
    // was the `?.` — zapo's `pendingMutations.get(jid)?.catch(...)` is a
    // Map holding in-flight writes, the everyday spelling of "await it if
    // one is running". The chain machinery then wraps the promise result
    // into the checker's undefined-armed union like any other chain value.
    if (L.chainBlocked(call, access)) return null;
    const member = access.name.text;
    if (member !== "then" && member !== "catch" && member !== "finally") return null;
    let recvT = L.mapTypeOf(L.typeOf(access.expression));
    // A dynamic-import promise under an unmappable checker type
    // (`Promise<typeof import("./m")>` — module-namespace types have no
    // static mapping): the BINDING holds the island promise
    // (importCallHandleType / the island-HANDLE var rules), so the storage
    // type is the receiver's truth. Direct `import("./m").then(...)`
    // spells the same promise with no binding at all.
    if (!recvT && L.dynamic) recvT = islandPromiseStorageTypeOf(L, access.expression);
    if (recvT?.kind !== "promise") return null;
    if (!L.isStdlibMember(access)) return null;
    const loc = locOf(call);
    // The COMBINED result type, as this call alone produces it. Under an
    // optional-chain re-dispatch the checker's type for the call node is
    // the whole CHAIN's — `Promise<T> | undefined`, the undefined coming
    // from the guard rather than from this call — and the chain wraps the
    // body into exactly that union itself (finishOptionalChain). So strip
    // the guard's arm here and hand the chain the promise it expects; the
    // wrapping is not skipped, it moves to the one place that owns it.
    const chained = L.chainHandled.has(access);
    const callTs = chained
      ? L.checker.getNonNullableType(L.typeOf(call))
      : L.typeOf(call);
    // Handler-less spellings — `p.then()`, `p.catch()`, `p.finally()`,
    // and the explicit `undefined`/`null` handler: the spec substitutes
    // identity/thrower/no-op, so each is the PASSTHROUGH promise — a
    // fresh promise settling exactly as the receiver does (never the
    // receiver itself: `p.catch() !== p` in JS). Detected here; built
    // after the receiver lowers below.
    const isAbsentHandler = (a: ts.Expression | undefined): boolean => {
      if (a === undefined) return true;
      let e = a;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return e.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(e) && e.text === "undefined" &&
          (L.typeOf(e).flags & ts.TypeFlags.Undefined) !== 0);
    };
    const passthrough =
      call.arguments.length === 0 ||
      (call.arguments.length === 1 && isAbsentHandler(call.arguments[0])) ||
      // then(undefined, undefined): both substitutions are the identity/thrower pair.
      (member === "then" && call.arguments.length === 2 && isAbsentHandler(call.arguments[0]) && isAbsentHandler(call.arguments[1]));
    // `then` also takes the two-handler form. It is NOT `.then(f).catch(r)`:
    // there r would also see whatever f threw, while the spec routes only
    // the RECEIVER's rejection to it (thenTwoHandlerDesugar keeps f outside
    // the try for exactly that reason).
    // then(f, undefined): the rejection substitution is the thrower, i.e. exactly then(f); the second
    // argument is an absent-handler literal, so there is nothing to evaluate and the one-handler path serves it.
    const fulfilOnlyThen = member === "then" && call.arguments.length === 2 && !passthrough &&
      !isAbsentHandler(call.arguments[0]) && isAbsentHandler(call.arguments[1]);
    const twoHandlerThen = member === "then" && call.arguments.length === 2 && !fulfilOnlyThen;
    if (call.arguments.length !== 1 && !passthrough && !twoHandlerThen && !fulfilOnlyThen) {
      L.noLowering(
        `${member} with ${call.arguments.length} arguments`,
        call,
        member === "then"
          ? "the supported forms take one fulfillment handler, or that handler and a rejection handler"
          : `the supported form takes exactly one ${member === "catch" ? "inline handler" : "callback"}`,
      );
    }
    // The receiver evaluates FIRST, in the enclosing function, like JS.
    let receiver = L.lowerExpr(access.expression);
    // A CHECKED-DYNAMIC receiver: the checker types the call a Promise, but
    // the value LOWERED as unknown (an untyped call's result, ioredis's
    // pipeline exec / tracing wrapper). The promise methods then dispatch
    // dynamically: dynInvoke's PROMISE arm answers then/catch/finally through
    // scr_dyn_promise_then (microtask-exact), and a receiver that is not a
    // thenable takes the same "<spelling> is not a function" TypeError every
    // dynamic method call takes. The result converts into the call's mapped
    // promise type through the dyn→Promise edge (coerceToExpected).
    if (receiver.type.kind === "dyn") {
      if (call.arguments.some((x) => ts.isSpreadElement(x))) {
        L.unsupported("SC1090", call, `spread arguments to '.${member}' on a checked-dynamic promise`);
      }
      const dynArgs = call.arguments.map((x) => L.lowerExprExpecting(x, DYN));
      const dynCall: IrExpr = {
        kind: "dynInvoke",
        recv: receiver,
        method: member,
        calleeName: v8CallSite(access),
        args: dynArgs,
        type: DYN,
        loc,
      };
      const resT = L.mapTypeOf(callTs);
      if (resT?.kind === "promise") return L.coerceToExpected(dynCall, resT);
      return dynCall;
    }
    // A PACKAGE-returned promise lowers as an island value (jsval): the
    // promise lives in the engine, so bridge it — a static promise the
    // engine promise settles (fulfillment = the retained handle or void,
    // rejection = the bridged reason) — and desugar over the BRIDGE
    // exactly like a native receiver. This is the classic CLI entry line,
    // `program.parseAsync(process.argv).catch(handler)`.
    if (receiver.type.kind === "jsval") {
      receiver = {
        kind: "jsBridgePromise",
        value: receiver,
        type: { kind: "promise", inner: recvT.inner.kind === "void" ? VOID : JSVAL },
        loc,
      };
    }
    if (receiver.type.kind !== "promise") {
      // mapTypeOf said promise but the value lowered as something else —
      // a lowering gap, named rather than ICEd on.
      L.unsupported("SC1090", call, `'.${member}' on this receiver`);
    }
    // The wrapper types follow the RECEIVER's promise type (the bridge's
    // promise-of-jsval for package receivers, the mapped type otherwise);
    // typed uses of the settled value exit through coerceInto below.
    const promT = receiver.type;
    const inner = promT.inner;

    if (passthrough) {
      // The absent-handler forms: a lifted `async (p) => await p` — the
      // fresh promise adopts p's settlement exactly (fulfillment value
      // through the await, rejection through the await's rethrow), which
      // IS the spec's identity/thrower/no-op substitution for all three
      // members. An argument expression, when present, is undefined/null
      // by construction — nothing to evaluate.
      const fnName = `%fn${L.lambdaCounter++}_${member}pass`;
      const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT], ret: promT };
      const fnCtx = newFnCtx(true, null, funcType, inner);
      fnCtx.isAsync = true;
      L.fnStack.push(fnCtx);
      try {
        const pLocal = L.declareHiddenLocal("p", promT);
        const awaitE: IrExpr = {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
          type: inner,
          loc,
        };
        const body: IrStmt[] =
          inner.kind === "void"
            ? [{ kind: "exprStmt", expr: awaitE, loc }, { kind: "return", value: null, loc }]
            : [{ kind: "return", value: awaitE, loc }];
        const ctx = L.ctx;
        const lifted: IrFunction = {
          name: fnName,
          params: [{ localId: pLocal.id, name: pLocal.name, type: promT }],
          returnType: inner,
          locals: ctx.locals,
          captures: ctx.captures!,
          body,
          loc,
          async: true,
        };
        L.liftedFns.push(lifted);
        const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
        return { kind: "callValue", callee: closure, args: [receiver], type: promT, loc };
      } finally {
        L.fnStack.pop();
      }
    }

    if (twoHandlerThen) {
      const built = thenTwoHandlerDesugar(L, call, receiver, promT, inner, loc);
      if (built) return built;
      L.noLowering(
        "then with a rejection handler of this shape",
        call,
        "the rejection handler takes the reason as a checked-dynamic value, or no parameter at all",
      );
    }

    if (member === "then") {
      // The settled value is an island HANDLE: an inline handler's
      // unannotated parameter binds it as jsval, whatever the checker's
      // contextual type spelled (a module-namespace type has no mapping —
      // the handle is the value's only story, isIslandExpr's local rule).
      if (inner.kind === "jsval") markJsvalHandlerParams(L, call.arguments[0]!);
      let cb = L.lowerExpr(call.arguments[0]!);
      // A TYPED handler on a DYN-settling promise (the tracePromise
      // result's `.then((value) => ...)` — the checker's generic
      // instantiation typed the parameter, but the settled value is a
      // dyn value): box the handler and ride the dyn-handler desugar
      // below — its call thunk validates the settled value into the
      // declared parameter type (the per-arg dynCheck), Node's own
      // runtime contract for a value that came off the wire untyped.
      if (
        inner.kind === "dyn" &&
        cb.type.kind === "func" &&
        cb.type.params.some((p) => p.kind !== "dyn") &&
        canBoxFuncIntoDyn(cb.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
      ) {
        cb = { kind: "dynFrom", value: cb, type: DYN, loc };
      }
      // A CHECKED-DYNAMIC handler VALUE (`p.then(common.mustCall())` — the
      // Node-suite wrapper is an untyped rest-args function): the same
      // async desugar with the handler called through the checked-dynamic tree — the
      // settled value boxes (dyn passes through; void arrives as JS's
      // explicit undefined argument), the result promise settles with the
      // handler's dyn result. A receiver rejection passes through the
      // await like the typed path; the dyn call's own argument checking
      // throws Node's TypeError for non-callables.
      if (cb.type.kind === "dyn") {
        const settledToDyn = (v: IrExpr): IrExpr => {
          if (v.type.kind === "dyn") return v;
          if (canConvertToDyn(v.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
            return { kind: "dynFrom", value: v, type: DYN, loc };
          }
          L.unsupported(
            "SC1090",
            call.arguments[0]!,
            `then handlers receiving '${L.fmt(v.type)}' values through an untyped handler (the settled value cannot cross the checked-dynamic tree boundary)`,
          );
        };
        const resultT: IrType & { kind: "promise" } = { kind: "promise", inner: DYN };
        const fnName = `%fn${L.lambdaCounter++}_then`;
        const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT, DYN], ret: resultT };
        const fnCtx = newFnCtx(true, null, funcType, DYN);
        fnCtx.isAsync = true;
        L.fnStack.push(fnCtx);
        try {
          const pLocal = L.declareHiddenLocal("p", promT);
          const cbLocal = L.declareHiddenLocal("cb", DYN);
          const awaitE: IrExpr = {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
            type: inner,
            loc,
          };
          const body: IrStmt[] = [];
          let handlerArgs: IrExpr[];
          if (inner.kind === "void") {
            body.push({ kind: "exprStmt", expr: awaitE, loc });
            handlerArgs = [dynUndefinedExpr(loc)];
          } else {
            const vLocal = L.declareHiddenLocal("v", inner);
            body.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
            handlerArgs = [settledToDyn({ kind: "varRef", localId: vLocal.id, type: inner, loc })];
          }
          body.push({
            kind: "return",
            value: {
              kind: "dynCall",
              callee: { kind: "varRef", localId: cbLocal.id, type: DYN, loc },
              calleeName: jsFuncNameOf(call.arguments[0]!) ?? "onFulfilled",
              args: handlerArgs,
              type: DYN,
              loc,
            },
            loc,
          });
          const ctx = L.ctx;
          const lifted: IrFunction = {
            name: fnName,
            params: [
              { localId: pLocal.id, name: pLocal.name, type: promT },
              { localId: cbLocal.id, name: cbLocal.name, type: DYN },
            ],
            returnType: DYN,
            locals: ctx.locals,
            captures: ctx.captures!,
            body,
            loc,
            async: true,
          };
          L.liftedFns.push(lifted);
          const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
          return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
        } finally {
          L.fnStack.pop();
        }
      }
      if (cb.type.kind !== "func" || cb.type.params.length > 1) {
        L.unsupported(
          "SC1090",
          call.arguments[0]!,
          "then handlers with more than one parameter (the two-argument onRejected form has no lowering — chain .catch(...) instead)",
        );
      }
      const param = cb.type.params[0];
      if (param !== undefined && !typeEquals(param, inner)) {
        L.unsupported(
          "SC1090",
          call.arguments[0]!,
          `then handlers whose parameter is not the settled value's type (expected '${L.fmt(inner)}', got '${L.fmt(param)}')`,
        );
      }
      const resultT = L.mapTypeOf(callTs);
      if (resultT?.kind !== "promise") {
        L.noLowering(
          "then with this handler's result type",
          call,
          "the combined result must be a representable promise",
        );
      }
      const R = resultT.inner;
      const fnName = `%fn${L.lambdaCounter++}_then`;
      const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT, cb.type], ret: resultT };
      const fnCtx = newFnCtx(true, null, funcType, R);
      fnCtx.isAsync = true;
      L.fnStack.push(fnCtx);
      try {
        const pLocal = L.declareHiddenLocal("p", promT);
        const cbLocal = L.declareHiddenLocal("cb", cb.type);
        const awaitE: IrExpr = {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
          type: inner,
          loc,
        };
        const body: IrStmt[] = [];
        // The settled value: awaited into a local when the handler wants
        // it (a zero-param handler still awaits — the receiver must settle
        // before the handler runs, and a rejection must pass through).
        let handlerArgs: IrExpr[] = [];
        if (param !== undefined && inner.kind !== "void") {
          const vLocal = L.declareHiddenLocal("v", inner);
          body.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
          handlerArgs = [{ kind: "varRef", localId: vLocal.id, type: inner, loc }];
        } else {
          body.push({ kind: "exprStmt", expr: awaitE, loc });
        }
        const handlerCall: IrExpr = {
          kind: "callValue",
          callee: { kind: "varRef", localId: cbLocal.id, type: cb.type, loc },
          args: handlerArgs,
          type: cb.type.ret,
          loc,
        };
        // The handler's result: promise returns flatten exactly like
        // `return p` in any async body (awaitExpr re-throws rejections —
        // the spec's thenable adoption); everything else coerces into R.
        if (R.kind === "void") {
          if (handlerCall.type.kind === "promise") {
            body.push({
              kind: "exprStmt",
              expr: { kind: "awaitExpr", value: handlerCall, type: handlerCall.type.inner, loc },
              loc,
            });
          } else {
            body.push({ kind: "exprStmt", expr: handlerCall, loc });
          }
          body.push({ kind: "return", value: null, loc });
        } else if (handlerCall.type.kind === "promise" && R.kind !== "promise") {
          const awaited: IrExpr = { kind: "awaitExpr", value: handlerCall, type: handlerCall.type.inner, loc };
          body.push({ kind: "return", value: L.coerceInto(call, awaited, R), loc });
        } else {
          body.push({ kind: "return", value: L.coerceInto(call, handlerCall, R), loc });
        }
        const ctx = L.ctx;
        const lifted: IrFunction = {
          name: fnName,
          params: [
            { localId: pLocal.id, name: pLocal.name, type: promT },
            { localId: cbLocal.id, name: cbLocal.name, type: cb.type },
          ],
          returnType: R,
          locals: ctx.locals,
          captures: ctx.captures!,
          body,
          loc,
          async: true,
        };
        L.liftedFns.push(lifted);
        const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
        return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
      } finally {
        L.fnStack.pop();
      }
    }

    if (member === "finally") {
      const cb = L.lowerExpr(call.arguments[0]!);
      if (cb.type.kind !== "func" || cb.type.params.length !== 0 || cb.type.ret.kind !== "void") {
        L.unsupported(
          "SC1090",
          call.arguments[0]!,
          "finally callbacks with parameters or a return value (use () => { ... })",
        );
      }
      const fnName = `%fn${L.lambdaCounter++}_finally`;
      const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT, cb.type], ret: promT };
      const fnCtx = newFnCtx(true, null, funcType, inner);
      fnCtx.isAsync = true;
      L.fnStack.push(fnCtx);
      try {
        const pLocal = L.declareHiddenLocal("p", promT);
        const cbLocal = L.declareHiddenLocal("cb", cb.type);
        const cbCall = (): IrStmt => ({
          kind: "exprStmt",
          expr: {
            kind: "callValue",
            callee: { kind: "varRef", localId: cbLocal.id, type: cb.type, loc },
            args: [],
            type: VOID,
            loc,
          },
          loc,
        });
        const awaitE: IrExpr = {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
          type: inner,
          loc,
        };
        const tryBody: IrStmt[] = [];
        if (inner.kind === "void") {
          tryBody.push({ kind: "exprStmt", expr: awaitE, loc });
          tryBody.push(cbCall());
          tryBody.push({ kind: "return", value: null, loc });
        } else {
          const vLocal = L.declareHiddenLocal("v", inner);
          tryBody.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
          tryBody.push(cbCall());
          tryBody.push({
            kind: "return",
            value: { kind: "varRef", localId: vLocal.id, type: inner, loc },
            loc,
          });
        }
        // catch (e) { cb(); throw e; } — a throwing callback replaces the
        // in-flight rejection, exactly the spec's onFinally rule.
        const eLocal = L.declareHiddenLocal("e", CAUGHT);
        const catchBody: IrStmt[] = [cbCall(), { kind: "rethrow", localId: eLocal.id, loc }];
        const ctx = L.ctx;
        const lifted: IrFunction = {
          name: fnName,
          params: [
            { localId: pLocal.id, name: pLocal.name, type: promT },
            { localId: cbLocal.id, name: cbLocal.name, type: cb.type },
          ],
          returnType: inner,
          locals: ctx.locals,
          captures: ctx.captures!,
          body: [{ kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc }],
          loc,
          async: true,
        };
        L.liftedFns.push(lifted);
        const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
        return { kind: "callValue", callee: closure, args: [receiver, cb], type: promT, loc };
      } finally {
        L.fnStack.pop();
      }
    }

    // .catch on a DYN-SETTLING promise (the tracePromise result's
    // `.catch((e) => ...)`): the rejection reason is a dyn value, so the
    // handler runs through the checked-dynamic tree — a lifted async helper awaits the
    // receiver, passes fulfillments through as dyn, and on rejection
    // calls the boxed handler with caughtToDyn's identity-preserving
    // snapshot (the dyn-then desugar's catch twin).
    if (member === "catch" && inner.kind === "dyn") {
      let cb = L.lowerExpr(call.arguments[0]!);
      if (
        cb.type.kind === "func" &&
        canBoxFuncIntoDyn(cb.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
      ) {
        cb = { kind: "dynFrom", value: cb, type: DYN, loc };
      }
      if (cb.type.kind === "dyn") {
        const resultT: IrType & { kind: "promise" } = { kind: "promise", inner: DYN };
        const fnName = `%fn${L.lambdaCounter++}_catchdyn`;
        const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT, DYN], ret: resultT };
        const fnCtx = newFnCtx(true, null, funcType, DYN);
        fnCtx.isAsync = true;
        L.fnStack.push(fnCtx);
        try {
          const pLocal = L.declareHiddenLocal("p", promT);
          const cbLocal = L.declareHiddenLocal("cb", DYN);
          const eLocal = L.declareHiddenLocal("e", CAUGHT);
          const vLocal = L.declareHiddenLocal("v", DYN);
          const tryBody: IrStmt[] = [
            {
              kind: "varDecl",
              localId: vLocal.id,
              init: {
                kind: "awaitExpr",
                value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
                type: DYN,
                loc,
              },
              loc,
            },
            { kind: "return", value: { kind: "varRef", localId: vLocal.id, type: DYN, loc }, loc },
          ];
          const catchBody: IrStmt[] = [
            {
              kind: "return",
              value: {
                kind: "dynCall",
                callee: { kind: "varRef", localId: cbLocal.id, type: DYN, loc },
                calleeName: jsFuncNameOf(call.arguments[0]!) ?? "onRejected",
                args: [
                  {
                    kind: "caughtToDyn",
                    value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc },
                    type: DYN,
                    loc,
                  },
                ],
                type: DYN,
                loc,
              },
              loc,
            },
          ];
          const body: IrStmt[] = [
            { kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc },
          ];
          const ctx = L.ctx;
          const lifted: IrFunction = {
            name: fnName,
            params: [
              { localId: pLocal.id, name: pLocal.name, type: promT },
              { localId: cbLocal.id, name: cbLocal.name, type: DYN },
            ],
            returnType: DYN,
            locals: ctx.locals,
            captures: ctx.captures!,
            body,
            loc,
            async: true,
          };
          L.liftedFns.push(lifted);
          const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
          return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
        } finally {
          L.fnStack.pop();
        }
      }
    }

    // .catch: the handler must be INLINE — its parameter becomes the
    // catch binding.
    let handlerNode: ts.Expression = call.arguments[0]!;
    while (ts.isParenthesizedExpression(handlerNode)) handlerNode = handlerNode.expression;
    if (!ts.isArrowFunction(handlerNode) && !ts.isFunctionExpression(handlerNode)) {
      // A handler VALUE — a named function, an imported one, or a binding
      // like the `reject` of an enclosing Promise executor (zapo's
      // `Promise.all(peerSendChains).catch(reject)`). The inline form's
      // PARAMETER becomes the typed-catch binding, which only a literal
      // can receive; a value takes the caught value as an ordinary
      // ARGUMENT instead, so the lifted helper carries the handler as a
      // second parameter and CALLS it with the boxed binding. That is the
      // dyn-inner `.catch` twin above, one tier down, and it is also
      // exactly the desugaring the old fence's own advice named: writing
      // `.catch((e) => h(e))` by hand produces this shape.
      //
      // Evaluation order is JS's: the handler expression is lowered ONCE,
      // at the `.catch(...)` site, and rides in as an argument — a
      // rejection that never happens still evaluated it, and one that
      // happens twice still evaluates it once.
      const built = lowerCatchHandlerValue(L, call, receiver, promT, inner, callTs, loc);
      if (built) return built;
      L.unsupported(
        "SC1090",
        call.arguments[0]!,
        "catch handlers that are not inline function literals (the handler's parameter " +
          "becomes a typed-catch binding, which only an inline `(e) => ...` can receive)",
      );
    }
    if (handlerNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
      L.unsupported("SC1090", handlerNode, "async catch handlers");
    }
    if (handlerNode.parameters.length > 1) {
      L.unsupported("SC1090", handlerNode, "catch handlers with more than one parameter");
    }
    const param = handlerNode.parameters[0];
    if (param && (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer)) {
      L.unsupported("SC1062", param);
    }
    if (
      param?.type &&
      param.type.kind !== ts.SyntaxKind.AnyKeyword &&
      param.type.kind !== ts.SyntaxKind.UnknownKeyword
    ) {
      L.unsupported(
        "SC1090",
        param,
        "catch handlers with a typed parameter (the reject payload can be any thrown " +
          "value — take `(e)` or `(e: unknown)` and narrow with instanceof)",
      );
    }
    const resultT = L.mapTypeOf(callTs);
    if (resultT?.kind !== "promise") {
      L.noLowering(
        "catch with this handler's result type",
        call,
        "the combined result must be representable — a handler with no return value over a " +
          "non-void promise makes the result 'T | void': return a fallback of the promise's " +
          "own type, or annotate the handler `(): undefined =>` for the T | undefined result",
      );
    }
    const R = resultT.inner;
    const fnName = `%fn${L.lambdaCounter++}_catch`;
    const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT], ret: resultT };
    const fnCtx = newFnCtx(true, null, funcType, R);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const pLocal = L.declareHiddenLocal("p", promT);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      const tryBody: IrStmt[] =
        R.kind === "void"
          ? [
              { kind: "exprStmt", expr: awaitE, loc },
              { kind: "return", value: null, loc },
            ]
          : [{ kind: "return", value: L.coerceInto(call, awaitE, R), loc }];
      // The handler body lowers as the catch clause, its parameter bound
      // as the CAUGHT local — exactly `catch (e) { ... }`.
      let catchLocalId: string | null = null;
      let catchBody: IrStmt[];
      L.scopes.push(new Map());
      try {
        if (param && ts.isIdentifier(param.name)) {
          catchLocalId = L.declareLocal(param.name, param.name.text, CAUGHT, false).id;
        }
        const hb = handlerNode.body;
        if (ts.isBlock(hb)) {
          catchBody = L.lowerStmts(hb.statements);
        } else if (R.kind === "void") {
          // A VALUELESS bare-expression handler: `() => undefined` over a
          // `Promise<void>` (the checker's `Promise<void | undefined>`, which
          // is the void mapping). The expression is a unit LITERAL — nothing
          // to evaluate and nothing to return — so it contributes no
          // statement at all; an exprStmt around it would be a bare unitLit
          // outside a unionWrap, which the IR has no slot for. Any other
          // expression still runs for its effects, exactly as before.
          const discarded = L.lowerExpr(hb);
          catchBody =
            discarded.kind === "unitLit"
              ? []
              : [{ kind: "exprStmt", expr: discarded, loc: locOf(hb) }];
        } else {
          // Bare-expression handler: `(e) => v` (promise results flatten
          // through the async-return path, like any `return v`).
          catchBody = [{ kind: "return", value: L.lowerReturnValue(hb), loc: locOf(hb) }];
        }
      } finally {
        L.scopes.pop();
      }
      // A handler falling off its end resolves with undefined — the
      // checker already typed R with the undefined arm; the appended wrap
      // also satisfies the validator's always-returns analysis.
      if (R.kind === "union") {
        const def = L.unions.get(R.unionId);
        const undefTag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
        if (undefTag >= 0) {
          catchBody.push({
            kind: "return",
            value: {
              kind: "unionWrap",
              unionId: R.unionId,
              tag: undefTag,
              value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
              type: R,
              loc,
            },
            loc,
          });
        }
      } else if (R.kind === "void") {
        catchBody.push({ kind: "return", value: null, loc });
      } else if (R.kind === "dyn") {
        // A checked-dynamic result (the dyn-handler .then's promise-of-dyn
        // chained into .catch): falling off the handler's end resolves
        // with the dyn undefined.
        catchBody.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
      } else if (R.kind === "jsval") {
        // A package-typed result (Promise<Command> — the parseAsync().catch
        // entry line): falling off the handler's end resolves with
        // undefined, which on the island side is the engine's own
        // undefined. Also what makes a never-returning handler (ending in
        // process.exit) satisfy the always-returns analysis.
        catchBody.push({
          kind: "return",
          value: { kind: "jsOp", op: "globalGet", name: "undefined", args: [], type: JSVAL, loc },
          loc,
        });
      }
      const ctx = L.ctx;
      const lifted: IrFunction = {
        name: fnName,
        params: [{ localId: pLocal.id, name: pLocal.name, type: promT }],
        returnType: R,
        locals: ctx.locals,
        captures: ctx.captures!,
        body: [{ kind: "tryCatch", tryBody, catchBody, catchLocalId, finallyBody: null, loc }],
        loc,
        async: true,
      };
      L.liftedFns.push(lifted);
      const closure: IrExpr = { kind: "closure", fnName, captures: ctx.captureSources, type: funcType, loc };
      return { kind: "callValue", callee: closure, args: [receiver], type: resultT, loc };
    } finally {
      L.fnStack.pop();
    }
  }

/** NARROWING `a.filter(...)` — the two callback forms whose result the
   * checker types as a NARROWER array than the receiver:
   *
   *   xs.filter((x) => x !== undefined)   // TS-inferred type predicate
   *   xs.filter(Boolean)                  // BooleanConstructor overload
   *
   * Trust discipline: only tests the RUNTIME actually performs may re-tag.
   * An INFERRED predicate (inline arrow/function expression with no return
   * annotation — TS 5.5 only infers `x is T` when the body proves it) and
   * `Boolean` (retained elements are truthy, hence never the undefined/
   * null arm) both qualify; a HAND-WRITTEN `x is T` annotation is an
   * unchecked assertion (a lying one would corrupt the extraction) and
   * stays fenced. The narrowed element must be a SINGLE arm of the
   * receiver's union — retained elements re-tag through unionNarrow in the
   * synthesized loop; a multi-arm target would need the union-to-union
   * re-tag that doesn't exist (fenced with the annotate-the-callback
   * escape). Null hands non-narrowing filters to the generic HOF path. */
  export function lowerFilterNarrowCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (access.name.text !== "filter") return null;
    if (L.chainBlocked(access, call)) return null;
    const receiverIr = L.mapTypeOf(L.typeOf(access.expression));
    if (receiverIr?.kind !== "array") return null;
    if (!L.isStdlibMember(access)) return null;
    if (call.arguments.length !== 1) return null; // the generic path's arity fence
    const elem = receiverIr.elem;
    const argNode = call.arguments[0]!;
    const loc = locOf(call);

    const isBooleanArg =
      ts.isIdentifier(argNode) &&
      argNode.text === "Boolean" &&
      L.isStdlibSymbol(L.resolveValueSymbol(argNode) ?? undefined);

    // The checker's verdict on the call: filter(Boolean) and predicate
    // callbacks type the result element NARROWER than the receiver's.
    const callT = L.typeOf(call);
    const resultIr = L.mapTypeOf(callT);
    let outElem = resultIr?.kind === "array" ? resultIr.elem : null;
    if (outElem !== null && !typeEquals(outElem, elem)) {
      // An annotation pinning the receiver's own element type opts OUT of
      // the narrowing (`const kept: (Hit | undefined)[] = xs.filter(...)`):
      // tsc allows the covariant assignment, and the wide result is what
      // the desugared loop produces — the pre-predicate behavior, kept.
      const ctxIr = L.mapTypeOf(L.checker.getContextualType(call) ?? callT);
      if (ctxIr?.kind === "array" && typeEquals(ctxIr.elem, elem)) outElem = elem;
    }
    const narrowed = outElem !== null && !typeEquals(outElem, elem);
    if (!narrowed && !isBooleanArg) return null;

    const annotateEscape =
      "keep the receiver's element type instead — annotate the callback's return ': boolean' " +
      "(the checker then skips the predicate) or annotate the result with the receiver's own " +
      "element type — and narrow the elements after";
    let tag: number | null = null;
    if (narrowed) {
      if (outElem === null || elem.kind !== "union") {
        L.badType(call, callT); // defensive: a narrowed non-union receiver
      }
      tag = L.armTag(elem.unionId, outElem);
      if (tag < 0) {
        L.unsupported(
          "SC1090",
          call,
          `'.filter' narrowing '${L.fmt(elem)}' elements to the multi-arm '${L.fmt(outElem)}' ` +
            `(only a SINGLE arm re-tags — ${annotateEscape})`,
        );
      }
    }

    if (isBooleanArg) {
      // ToBoolean must be answerable per element (dyn/caught arms are not).
      if (elem.kind === "union") L.requireTruthyUnion(elem.unionId, argNode);
      if (elem.kind === "dyn" || elem.kind === "jsval" || elem.kind === "void" || isUnitType(elem)) {
        L.badType(argNode, L.typeOf(argNode));
      }
      const receiver = L.lowerExpr(access.expression);
      const helper = filterNarrowHelper(L, "truthy", elem, outElem ?? elem, tag, loc);
      return { kind: "call", callee: helper, args: [receiver], type: arrayOf(outElem ?? elem), loc };
    }

    // Inferred type predicate: inline function literal, NO return
    // annotation (a written one is an unchecked assertion), and the
    // checker reports a predicate over parameter 0.
    if (!ts.isArrowFunction(argNode) && !ts.isFunctionExpression(argNode)) {
      L.unsupported(
        "SC1090",
        argNode,
        `narrowing '.filter' through a callback VALUE ` +
          `(only an inline callback whose predicate the checker inferred can re-tag — ${annotateEscape})`,
      );
    }
    // Written or INFERRED, the predicate is a claim about the arm and not a
    // test of it. A written `x is T` is the program's word; an inferred one
    // is the checker's reading of a body that may itself be nothing but a
    // call to a lying guard (`xs.filter((v) => isHit(v))`, where `isHit`
    // returns true for everything) — the runtime bool says the callback
    // agreed, never which arm the value holds. Both ride the CHECKED
    // extraction: each kept element is verified against the arm, and a
    // lying predicate throws the catchable TypeError rather than handing
    // back another arm's payload. Same stance as `x!`, as the checker's own
    // narrowings, and as the emit payload array.
    //
    // The element union is the worst case for the alternative by
    // construction: the arm being claimed and the arm the value actually
    // holds are both arms of that one union, which is the precondition the
    // emit dispatcher's hazard needed and most unions do not meet.
    // The receiver evaluates FIRST, in the enclosing function, like JS.
    const receiver = L.lowerExpr(access.expression);
    const fnArg = L.lowerExpr(argNode);
    if (
      fnArg.type.kind !== "func" ||
      fnArg.type.params.length !== 1 ||
      !typeEquals(fnArg.type.params[0]!, elem) ||
      fnArg.type.ret.kind !== "bool"
    ) {
      L.badType(argNode, L.typeOf(argNode));
    }
    const helper = filterNarrowHelper(L, "callback", elem, outElem!, tag, loc);
    return { kind: "call", callee: helper, args: [receiver, fnArg], type: arrayOf(outElem!), loc };
  }

/** Interned synthetic loop for one narrowing/truthy filter combo — the
   * filter twin of arrayHofHelper, with the retained element re-tagged
   * (unionNarrow) when the output arm is narrower than the element union:
   *
   *   out = []; n = a.length;
   *   for (i = 0; i < n; i++) { v = a[i]; if (<test>) out.push(narrow(v)); }
   *   return out;
   *
   * <test> is f(v) for the predicate form and ToBoolean(v) for Boolean.
   *
   * For BOOLEAN the re-tag is sound because the test itself decides the
   * arm: the arms Boolean removes are the unit ones, `undefined` and
   * `null`, and both are falsy — a value that passed ToBoolean cannot be
   * one of them, so the single arm left is the one it holds.
   *
   * For a PREDICATE it is not. The callback answers a bool, and nothing
   * ties that bool to the tag: the checker inferred `v is T` from a body
   * that may be a call to a guard that lies. So the re-tag goes through
   * the CHECKED extraction — see checkedArmExtract. */
/** The CHECKED extraction of one union arm — `x!`'s machinery, widened to a
   * class arm's descendants (a subclass value in a base-class slot is a
   * plain upcast: prefix layout, the vtable rides with the pointer).
   *
   * Used where the claim that an element belongs to the arm is not a fact
   * the runtime established: a lying claim throws the catchable TypeError
   * instead of reading another arm's payload. Marked `narrowBridge`, like
   * the other two bridges, so every read-shape predicate that used to see
   * the unionNarrow underneath still sees its operand.
   *
   * Falls back to the unchecked narrow only when no helper exists for the
   * pair, which the caller has already ruled out by finding the arm. */
  function checkedArmExtract(L: Lowerer, unionId: string, arm: IrType, value: IrExpr, loc: SrcLoc): IrExpr {
    const helper = L.checkedArmHelper(unionId, arm, loc, "a '.filter' predicate kept an element that holds another arm");
    return helper
      ? { kind: "call", callee: helper, args: [value], type: arm, narrowBridge: true, loc }
      : { kind: "unionNarrow", unionId, tag: 0, value, type: arm, loc };
  }

  function filterNarrowHelper(L: Lowerer, test: "callback" | "truthy",
    elem: IrType,
    outElem: IrType,
    tag: number | null,
    loc: SrcLoc,): string {
    const key = `filterNarrow:${test}:${typeKey(elem)}:${typeKey(outElem)}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing) return existing;
    const name = `%arr.filterNarrow.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);

    const arrT = arrayOf(elem);
    const outT = arrayOf(outElem);
    const fnT = funcOf([elem], BOOL);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    const locals: IrLocal[] = [
      { id: "a.0", name: "a", type: arrT, mutable: true },
      ...(test === "callback" ? [{ id: "f.0", name: "f", type: fnT, mutable: true } as IrLocal] : []),
      { id: "n.0", name: "n", type: F64, mutable: false },
      { id: "i.0", name: "i", type: F64, mutable: true },
      { id: "out.0", name: "out", type: outT, mutable: false },
      { id: "v.0", name: "v", type: elem, mutable: false },
    ];
    const params: IrParam[] = [
      { localId: "a.0", name: "a", type: arrT },
      ...(test === "callback" ? [{ localId: "f.0", name: "f", type: fnT }] : []),
    ];
    const v = ref("v.0", elem);
    const cond: IrExpr =
      test === "callback"
        ? { kind: "callValue", callee: ref("f.0", fnT), args: [v], type: BOOL, loc }
        // ToBoolean of a BOOL element is the element: toBool's operand
        // domain is f64|string|union|ref precisely because a bool needs no
        // conversion, and handing it one is an IR-validator ICE (SC9001)
        // rather than a fence — `(xs: boolean[]).filter(Boolean)` reached
        // exactly that, measured on 1e8e3529.
        : elem.kind === "bool"
          ? v
          : { kind: "toBool", operand: v, type: BOOL, loc };
    const kept: IrExpr =
      tag !== null && elem.kind === "union"
        ? (test === "callback"
            ? checkedArmExtract(L, elem.unionId, outElem, v, loc)
            : { kind: "unionNarrow", unionId: elem.unionId, tag, value: v, type: outElem, loc })
        : v;
    const body: IrStmt[] = [
      { kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: outT, loc }, loc },
      {
        kind: "varDecl",
        localId: "n.0",
        init: { kind: "arrIntrinsic", method: "length", receiver: ref("a.0", arrT), args: [], type: F64, loc },
        loc,
      },
      {
        kind: "for",
        init: { kind: "varDecl", localId: "i.0", init: num(0), loc },
        cond: { kind: "bin", op: "<", left: ref("i.0", F64), right: ref("n.0", F64), type: BOOL, loc },
        update: {
          kind: "assign",
          localId: "i.0",
          value: { kind: "bin", op: "+", left: ref("i.0", F64), right: num(1), type: F64, loc },
          loc,
        },
        body: [
          {
            kind: "varDecl",
            localId: "v.0",
            init: { kind: "arrayGet", arr: ref("a.0", arrT), index: ref("i.0", F64), type: elem, loc },
            loc,
          },
          {
            kind: "if",
            cond,
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "arrIntrinsic",
                  method: "push",
                  receiver: ref("out.0", outT),
                  args: [kept],
                  type: F64,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
        ],
        loc,
      },
      { kind: "return", value: ref("out.0", outT), loc },
    ];
    L.liftedFns.push({ name, params, returnType: outT, locals, body, loc });
    return name;
  }

/** `Object.keys(r)` / `Object.values(r)` / `Object.entries(r)` over FIXED
   * record shapes: the field list is compile-time-known, so each lowers to
   * an interned helper whose body is a sequence of pushes — no reflection,
   * no runtime walk. ORDER is the shape's first-seen DECLARATION order
   * (threaded through the shape registry), which matches Node whenever
   * objects are constructed in declaration order — the divergence for
   * reordered construction is SEMANTICS.md 36. Fields holding the
   * undefined arm of their union are SKIPPED at runtime (Node's missing
   * key: an unset optional never made it into the object), which also
   * means an EXPLICIT `{ a: undefined }` key is dropped where Node lists
   * it — same rule as jsonStringify, same SEMANTICS entry. Values wrap
   * into the checker's result-element type per field; a multi-arm field
   * union that differs from the result union would need a re-tag — fenced.
   * Null when this isn't an Object static over a fixed record (index
   * signatures keep the SC2020 fence: the overflow needs a runtime walk). */
  /** Statics on the global Symbol object: `Symbol.for(key)` (the global
   * registry — one interned symbol per key, identical on every call, like
   * Node across realms) and `Symbol.keyFor(sym)` (the registry key as the
   * checker's `string | undefined` — undefined for unregistered symbols).
   * Every OTHER member of SymbolConstructor is a well-known symbol
   * (Symbol.iterator, Symbol.asyncIterator, Symbol.toStringTag, ...) —
   * language-level protocol uses (for-of, template literals) already
   * compile through their constructs without reifying the symbol, so the
   * VALUE forms fence with a named message rather than a blanket
   * SymbolConstructor type fence. */
  function lowerSymbolStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!L.isStdlibGlobal(access.expression, "Symbol")) return null;
    const member = access.name.text;
    const loc = locOf(call);
    if (member === "for") {
      if (call.arguments.length !== 1) {
        L.noLowering(`Symbol.for with ${call.arguments.length} arguments`, call);
      }
      const key = L.lowerExprExpecting(call.arguments[0]!, STRING);
      return { kind: "libCall", fn: "sym.for", args: [key], type: SYMBOL_T, loc };
    }
    if (member === "keyFor") {
      if (call.arguments.length !== 1) {
        L.noLowering(`Symbol.keyFor with ${call.arguments.length} arguments`, call);
      }
      const sym = L.lowerExpr(call.arguments[0]!);
      if (sym.type.kind !== "symbol") {
        L.noLowering(
          `Symbol.keyFor of a '${L.fmt(sym.type)}' value`,
          call.arguments[0]!,
          "the argument must be symbol-typed",
        );
      }
      // The checker types the call `string | undefined`, which interns
      // the result union (the map.get pattern); the backend builds the
      // arms from the runtime's +1-or-NULL answer.
      const type = L.irTypeOf(call);
      if (type.kind !== "union") L.badType(call, L.typeOf(call));
      const read: IrExpr = { kind: "libCall", fn: "sym.keyFor", args: [sym], type, loc };
      return L.maybeNarrow(read, call);
    }
    L.unsupported(
      "SC1090",
      call,
      `well-known symbols as values (Symbol.${member} — for-of, iteration protocols, and template literals compile through their language constructs; the reified symbol has no static lowering)`,
    );
  }

  /** Method calls on symbol-typed receivers: `.toString()` is the
   * "Symbol(desc)" text (Node's Symbol.prototype.toString — note that
   * template literals and concatenation THROW in JS and stay fenced;
   * toString is the one sanctioned spelling). `.valueOf()` is the
   * identity read. */
  function lowerSymbolMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "symbol") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "toString" && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      if (receiver.type.kind !== "symbol") return null;
      return { kind: "libCall", fn: "sym.toString", args: [receiver], type: STRING, loc };
    }
    if (name === "valueOf" && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      if (receiver.type.kind !== "symbol") return null;
      return receiver;
    }
    return null; // description-as-a-call, ... → the stdlib member fence
  }

  /** The interned keys-array helper over a FIXED record shape: a call of a
   * lifted helper whose body pushes each declared field name in first-seen
   * DECLARATION order, skipping fields currently holding the undefined arm
   * of their union at runtime (Node's missing key — an unset optional
   * never made it into the object; SEMANTICS.md 37's rules). ONE
   * construction, interned per shape, shared by Object.keys and for-in —
   * for-in iterates exactly the keys Object.keys answers. */
  export function recordKeysArrayCall(
    L: Lowerer,
    receiver: IrExpr,
    argIr: IrType & { kind: "record" },
    shape: { declaredOrder?: string[]; fields: { name: string; type: IrType }[] },
    loc: SrcLoc,
  ): IrExpr {
    // VIEW GRANT: a view lists the keys of the OBJECT it is a view of (its undeclared keys included).
    return L.viewSplit(
      receiver,
      arrayOf(STRING),
      (obj) => L.coerceToExpected({ kind: "libCall", fn: "dyn.objKeys", args: [obj], type: DYN, loc }, arrayOf(STRING)),
      (rcv) => recordKeysArrayCallPlain(L, rcv, argIr, shape, loc),
      loc,
    );
  }

  function recordKeysArrayCallPlain(
    L: Lowerer,
    receiver: IrExpr,
    argIr: IrType & { kind: "record" },
    shape: { declaredOrder?: string[]; fields: { name: string; type: IrType }[] },
    loc: SrcLoc,
  ): IrExpr {
    const resultT = arrayOf(STRING);
    L.noteKeyEnumeration(receiver, loc, "Object.keys");
    const key = `obj.keys:${argIr.shapeId}:${typeKey(resultT)}`;
    let helper = L.arrHofHelpers.get(key);
    if (!helper) {
      helper = `%obj.keys.${L.arrHofHelpers.size}`;
      const ref: IrExpr = { kind: "varRef", localId: "r.0", type: argIr, loc };
      const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: resultT, loc };
      const body: IrStmt[] = [];
      // THE BODY IS FILLED THROUGH A REFILL DESCRIPTOR so reconcileKeyOrders
      // can fill it AGAIN over a re-picked declaredOrder — and so can a
      // replayed lowering fragment, which a closure could not carry. It runs
      // once here (nothing downstream may see an empty helper) and at most
      // once more, before moduleArtifacts and armOwnMasks — the guards it
      // registers are dropped by owner first, because a refill moves every
      // statement. The body itself is refillObjKeysHelper, below.
      const refill: EnumRefill = {
        impl: "obj.keys",
        helper,
        shapeId: argIr.shapeId,
        body,
        recvRef: ref,
        outRef,
        resultT,
        loc,
        valueT: null,
        tupleT: null,
      };
      applyEnumRefill(L, refill, "fill");
      L.noteEnumOrderBake(argIr.shapeId, refill);
      L.arrHofHelpers.set(key, helper);
      L.liftedFns.push({
        name: helper,
        params: [{ localId: "r.0", name: "r", type: argIr }],
        returnType: resultT,
        locals: [
          { id: "r.0", name: "r", type: argIr, mutable: true },
          { id: "out.0", name: "out", type: resultT, mutable: false },
        ],
        body,
        loc,
      });
    }
    return { kind: "call", callee: helper, args: [receiver], type: resultT, loc };
  }

  /** The own-key membership answer for a receiver/key pair, shared by
   * `Object.hasOwn(o, k)` and the `X.hasOwnProperty.call(o, k)` spelling
   * that means exactly the same thing. Null keeps the caller's fence.
   *
   * A CHECKED-DYNAMIC receiver (the JS file-scope object-literal identity
   * story) takes the runtime dyn probe — OBJ member presence, ARR index
   * bounds, Node's ToObject TypeError on nullish. A RECORD receiver's
   * own-key set is its declared field list, so membership is a compare
   * chain against the field names (interned per shape); undefined-armed
   * (optional) fields answer by their runtime tag — the
   * explicit-undefined-is-absent stance, an omitted optional field reading
   * as NOT own exactly like Node's absent key. Tuple, index-signature
   * (overflow membership lives in the runtime map), accessor-carrying
   * shapes and every other receiver kind keep the fence. */
/** `Object.prototype.hasOwnProperty` written as a member access -- the
   * expression, not the call. `isStdlibSymbol` is what makes it sound: the
   * member must resolve to the library declaration, so a receiver that
   * SHADOWS hasOwnProperty with its own is not this. */
  function stdlibHasOwnMemberOf(L: Lowerer, e: ts.Expression | undefined): boolean {
    if (e === undefined) return false;
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (!ts.isPropertyAccessExpression(x) || x.name.text !== "hasOwnProperty") return false;
    return L.isStdlibSymbol(
      L.checker.getSymbolAtLocation(x.name) ??
        L.checker.getPropertyOfType(L.typeOf(x.expression), "hasOwnProperty") ??
        undefined,
    );
  }

/** A never-reassigned binding whose initializer IS that member access:
   * `var hasOwnProperty = Object.prototype.hasOwnProperty` at the top of a
   * file, then `hasOwnProperty.call(o, k)` inside the functions. The
   * hoisted-alias spelling of the same idiom, and the one every small CJS
   * utility uses (xtend/mutable.js, which pg reaches through
   * postgres-interval, is three lines of it). Reassignable bindings stay
   * out: the alias would be a lie the moment anything rebinds them. */
  export function hasOwnPropertyAliasBinding(L: Lowerer, e: ts.Expression): boolean {
    if (!ts.isIdentifier(e)) return false;
    const sym = L.resolveValueSymbol(e) ?? L.checker.getSymbolAtLocation(e);
    if (sym === undefined || sym === null) return false;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return false;
    const d = decls[0]!;
    if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name)) return false;
    if (!stdlibHasOwnMemberOf(L, d.initializer)) return false;
    return bindingNeverReassigned(L, sym, d);
  }

/** The DECLARATION half, for lowerVarDecl and collectGlobals: the binding
   * is compile-time plumbing, so it needs no storage and emits no code --
   * every use is either a `.call(o, k)` this file lowers or an ordinary
   * fence at the use's own line. */
  export function hasOwnPropertyAliasDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!ts.isIdentifier(nameNode)) return false;
    const hasOwn = stdlibHasOwnMemberOf(L, init);
    const toStr = !hasOwn && init !== undefined && isObjectProtoToStringMember(L, init);
    const arrProto = !hasOwn && !toStr && init !== undefined && arrayProtoMemberName(L, init) !== null;
    if (!hasOwn && !toStr && !arrProto) return false;
    const sym = L.resolveValueSymbol(nameNode) ?? L.checker.getSymbolAtLocation(nameNode);
    if (sym === undefined || sym === null) return false;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return false;
    if ((toStr || arrProto) && !aliasOnlyCalled(L, sym, nameNode, arrProto ? "array" : "toString")) return false;
    return bindingNeverReassigned(L, sym, decls[0]!);
  }

  /** `const toStr = Object.prototype.toString` (never reassigned): the same
   * compile-time alias plumbing as the hasOwnProperty one, so `toStr.call(v)`
   * is the `[[Class]]` probe through the binding. Before this the binding
   * lowered to a closure of the method that dropped the `.call` receiver, and
   * every probe answered "[object Undefined]". */
  export function objectProtoToStringAliasBinding(L: Lowerer, e: ts.Expression): boolean {
    if (!ts.isIdentifier(e)) return false;
    const sym = L.resolveValueSymbol(e) ?? L.checker.getSymbolAtLocation(e);
    if (sym === undefined || sym === null) return false;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return false;
    const d = decls[0]!;
    if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || d.initializer === undefined) return false;
    if (!isObjectProtoToStringMember(L, d.initializer)) return false;
    return bindingNeverReassigned(L, sym, d);
  }

  const aliasOnlyCalledMemo = new WeakMap<ts.Symbol, boolean>();
  /** True when every reference to the alias binding is the receiver of a
   * `.call(v)` with at most one argument -- the only spelling the alias
   * plumbing lowers. Any other use (a value read, `.apply`, `.bind`, an
   * export) needs the binding to hold the real function, so the declaration
   * keeps its storage and the uses take their ordinary lowering. */
  function aliasOnlyCalled(L: Lowerer, sym: ts.Symbol, nameNode: ts.Identifier, kind: "toString" | "array"): boolean {
    const memo = aliasOnlyCalledMemo.get(sym);
    if (memo !== undefined) return memo;
    let ok = true;
    const visit = (n: ts.Node): void => {
      if (!ok) return;
      if (ts.isIdentifier(n) && n.text === nameNode.text && n !== nameNode &&
        (L.resolveValueSymbol(n) ?? L.checker.getSymbolAtLocation(n)) === sym) {
        const pa = n.parent;
        const call = pa?.parent;
        ok = pa !== undefined && ts.isPropertyAccessExpression(pa) && pa.expression === n &&
          (pa.name.text === "call" || (kind === "array" && pa.name.text === "apply")) &&
          call !== undefined && ts.isCallExpression(call) && call.expression === pa &&
          (kind === "array" ? call.arguments.length >= 1 : call.arguments.length <= 1) && !call.arguments.some((a) => ts.isSpreadElement(a));
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(nameNode.getSourceFile());
    aliasOnlyCalledMemo.set(sym, ok);
    return ok;
  }

  /** `Object.prototype.toString` written as a member access (the expression,
   * not the call), with `Object` the stdlib global. */
  function isObjectProtoToStringMember(L: Lowerer, e: ts.Expression): boolean {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (!ts.isPropertyAccessExpression(x) || x.name.text !== "toString") return false;
    const proto = x.expression;
    if (!ts.isPropertyAccessExpression(proto) || proto.name.text !== "prototype") return false;
    return ts.isIdentifier(proto.expression) && L.isStdlibGlobal(proto.expression, "Object");
  }

  /** The `[[Class]]` tag a statically typed operand always answers, or null
   * when it is not a function of the type alone. */
  function staticObjectTag(L: Lowerer, t: IrType): string | null {
    switch (t.kind) {
      case "f64": return "Number";
      case "string": return "String";
      case "bool": return "Boolean";
      case "bigint": return "BigInt";
      case "array": return "Array";
      case "map": return "Map";
      case "set": return "Set";
      case "date": return "Date";
      case "regex": return "RegExp";
      case "func": return "Function";
      case "promise": return "Promise";
      case "bytes": return t.elem === "u8" || t.elem === "buf" ? "Uint8Array" : null;
      case "undefinedT": return "Undefined";
      case "nullT": return "Null";
      case "record": {
        const shape = L.shapes.get(t.shapeId);
        if (!shape || shape.indexValue || shape.tuple) return null;
        if (shape.fields.some((f) => f.name.startsWith("__@toStringTag@"))) return null;
        return "Object";
      }
      default: return null;
    }
  }

  function lowerObjectProtoToStringCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    const loc = locOf(call);
    const argNode = call.arguments[0];
    if (argNode === undefined) return { kind: "strLit", value: "[object Undefined]", type: STRING, loc };
    const v = L.lowerExpr(argNode);
    const droppable = v.kind === "varRef" || v.kind === "strLit" || v.kind === "numLit" || v.kind === "boolLit" || v.kind === "unitLit";
    if (v.type.kind === "dyn") {
      return { kind: "libCall", fn: "dyn.objectToString", args: [v], type: STRING, loc };
    }
    const tag = staticObjectTag(L, v.type);
    if (tag !== null && droppable) {
      return { kind: "strLit", value: `[object ${tag}]`, type: STRING, loc };
    }
    if (canConvertToDyn(v.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
      const boxed: IrExpr = { kind: "dynFrom", value: v, type: DYN, loc };
      return { kind: "libCall", fn: "dyn.objectToString", args: [boxed], type: STRING, loc };
    }
    return null;
  }

  export function lowerHasOwnOver(L: Lowerer, call: ts.CallExpression, recvNode: ts.Expression,
    keyNode: ts.Expression,): IrExpr | null {
    // VIEW GRANT: a view asks the OBJECT whether it owns the key (undeclared keys included).
    {
      let pure = recvNode;
      while (ts.isParenthesizedExpression(pure) || ts.isNonNullExpression(pure)) pure = pure.expression;
      while (ts.isPropertyAccessExpression(pure)) pure = pure.expression;
      if (ts.isIdentifier(pure)) {
        const probed = probeLower(L, recvNode);
        if (probed !== null && L.isViewShape(probed.type)) {
          let key = L.lowerExpr(keyNode);
          if (key.type.kind === "f64" || key.type.kind === "bool" || key.type.kind === "dyn") {
            key = { kind: "toString", operand: key, type: STRING, loc: locOf(keyNode) };
          }
          if (key.type.kind === "string") {
            const keyIr = key;
            const plainIr = lowerHasOwnOverPlain(L, call, recvNode, keyNode);
            if (plainIr === null) return null;
            return L.viewSplit(
              L.lowerExpr(recvNode),
              BOOL,
              (obj) => ({ kind: "libCall", fn: "dyn.hasOwn", args: [obj, keyIr], type: BOOL, loc: locOf(call) }),
              () => plainIr,
              locOf(call),
            );
          }
        }
      }
    }
    return lowerHasOwnOverPlain(L, call, recvNode, keyNode);
  }

  function lowerHasOwnOverPlain(L: Lowerer, call: ts.CallExpression, recvNode: ts.Expression,
    keyNode: ts.Expression,): IrExpr | null {
    const probed = probeLower(L, recvNode);
    const loc = locOf(call);
    const keyOf = (): IrExpr | null => {
      let key = L.lowerExpr(keyNode);
      // Number/boolean/dyn keys stringify — ToPropertyKey, the keyed-write
      // path's rule; symbol and composite keys keep the fence.
      if (key.type.kind === "f64" || key.type.kind === "bool" || key.type.kind === "dyn") {
        key = { kind: "toString", operand: key, type: STRING, loc: locOf(keyNode) };
      }
      return key.type.kind === "string" ? key : null;
    };
    if (probed?.type.kind === "object" && L.mapTypeOf(L.typeOf(keyNode))?.kind === "symbol") {
      const cs = classSymbolBag(L, recvNode, keyNode);
      if (cs !== null) {
        return { kind: "seqExpr", stmts: cs.stmts, result: { kind: "libCall", fn: "sym.dynHasOwn", args: [cs.bag(), cs.key!], type: BOOL, loc }, type: BOOL, loc };
      }
    }
    if (probed?.type.kind === "dyn") {
      // A SYMBOL key: the runtime's symbol-keyed property table.
      if (L.mapTypeOf(L.typeOf(keyNode))?.kind === "symbol") {
        const receiver = L.lowerExpr(recvNode);
        const sk = dynSymbolKeyOf(L, keyNode);
        if (sk === null) return null;
        return { kind: "libCall", fn: "sym.dynHasOwn", args: [receiver, sk], type: BOOL, loc };
      }
      const receiver = L.lowerExpr(recvNode);
      const key = keyOf();
      if (key === null) return null;
      return { kind: "libCall", fn: "dyn.hasOwn", args: [receiver, key], type: BOOL, loc };
    }
    if (probed?.type.kind !== "record") return null;
    const shape = L.shapes.get(probed.type.shapeId);
    if (!shape || shape.tuple || shapeHasAccessorSlots(shape)) return null;
    // A PURE index-signature shape (`Record<string, string>` — no
    // declared fields at all) is the one record whose own-key set is an
    // exact runtime fact: every key it has lives in the overflow map, so
    // membership IS the map's, with no explicit-undefined-is-absent
    // divergence to inherit — that divergence belongs to the DECLARED
    // half, and this shape has no declared half.
    //
    // The read that answers it already exists: a keyed get at the slot
    // width (`V | undefined`) returns the undefined arm exactly when the
    // map missed. So the fence lifts by asking a question the emitter
    // has answered since the index-signature read was written; no new
    // IR node, no new runtime entry.
    //
    // A value type that can ITSELF be undefined (`Record<string, V |
    // undefined>`, and `unknown`-valued signatures, whose dyn miss and
    // dyn undefined are the same value) keeps the fence: there the two
    // answers are genuinely indistinguishable at this width, and JS
    // says `true` for a key explicitly holding undefined.
    //
    // So does an ALREADY-UNION value (`Record<string, string | number>`).
    // The widened read has to surface the overflow value as one ARM of
    // its result, and a union widened by an undefined arm FLATTENS —
    // `string | number` is not an arm of `string | number | undefined`,
    // its two members are. The emitter says exactly that (`the overflow
    // value cannot surface as the result type`) and the ordinary keyed
    // read of such a shape sidesteps it by reading at `dyn`, which is no
    // use here because a dyn miss and a dyn undefined are the same value.
    // The gate below is therefore the emitter's own requirement spelled
    // as a question — `iv` must BE an arm of the widened union — rather
    // than a guess about which shapes are safe.
    if (shape.indexValue) {
      if (shape.fields.length > 0) return null;
      const iv = shape.indexValue;
      if (iv.kind === "dyn" || isUnitType(iv)) return null;
      const atWidth = L.withUndefinedArmOf(iv);
      const widenable =
        atWidth !== null &&
        atWidth.kind === "union" &&
        L.armTag(atWidth.unionId, UNDEFINED_T) >= 0 &&
        L.armTag(atWidth.unionId, iv) >= 0;
      if (!widenable) {
        // A value type that is already a union (`Record<string, SqlValue>`)
        // cannot be read back at the widened width (the undefined arm would
        // flatten into its arms), but the question was only ever "is this
        // key a live entry of the overflow map": ask the map.
        const recv = L.lowerExpr(recvNode);
        if (recv.type.kind !== "record") return null; // probe/lower drift
        const k = keyOf();
        if (k === null) return null;
        return { kind: "recordOvfHas", obj: recv, shapeId: recv.type.shapeId, key: k, type: BOOL, loc };
      }
      if (atWidth === null || atWidth.kind !== "union") return null;
      const utag = L.armTag(atWidth.unionId, UNDEFINED_T);
      const receiver = L.lowerExpr(recvNode);
      if (receiver.type.kind !== "record") return null; // probe/lower drift
      const key = keyOf();
      if (key === null) return null;
      return {
        kind: "unionIsTag",
        unionId: atWidth.unionId,
        tag: utag,
        negated: true,
        value: {
          kind: "recordKeyGet",
          obj: receiver,
          shapeId: receiver.type.shapeId,
          key,
          overflowOnly: true,
          type: atWidth,
          loc,
        },
        type: BOOL,
        loc,
      };
    }
    const receiver = L.lowerExpr(recvNode);
    if (receiver.type.kind !== "record") return null; // probe/lower drift: keep the fence
    const key = keyOf();
    if (key === null) return null;
    const helper = recordHasOwnHelper(L, receiver.type.shapeId, loc);
    return { kind: "call", callee: helper, args: [receiver, key], type: BOOL, loc };
  }

  /** Interned `%obj.hasOwn.<n>(r, k)` — Object.hasOwn's membership walk
   * over a signature-free record shape: the key compares against each
   * declared field name, undefined-armed fields answering by their tag
   * (a key is own exactly when Object.keys would list it — the two share
   * the guard), everything else true, no match false. */
  function recordHasOwnHelper(L: Lowerer, shapeId: string, loc: SrcLoc): string {
    const key = `obj.hasOwn:${shapeId}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing) return existing;
    const helper = `%obj.hasOwn.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, helper);
    const shape = L.shapes.get(shapeId)!;
    const recT: IrType = { kind: "record", shapeId };
    const rRef: IrExpr = { kind: "varRef", localId: "r.0", type: recT, loc };
    const kRef: IrExpr = { kind: "varRef", localId: "k.0", type: STRING, loc };
    const body: IrStmt[] = [];
    for (const f of shape.fields) {
      const utag = f.type.kind === "union" ? L.armTag(f.type.unionId, UNDEFINED_T) : -1;
      const answer: IrExpr =
        utag >= 0 && f.type.kind === "union"
          ? {
              kind: "unionIsTag",
              unionId: f.type.unionId,
              tag: utag,
              negated: true,
              value: { kind: "recordGet", obj: rRef, shapeId, field: f.name, type: f.type, loc },
              type: BOOL,
              loc,
            }
          : { kind: "boolLit", value: true, type: BOOL, loc };
      const ret: IrStmt & { kind: "return" } = { kind: "return", value: answer, loc };
      body.push({
        kind: "if",
        cond: { kind: "strEq", negated: false, left: kRef, right: { kind: "strLit", value: f.name, type: STRING, loc }, type: BOOL, loc },
        then: [ret],
        else_: null,
        loc,
      });
      // A shape MATERIALISED out of a dynamic value answers hasOwn from
      // the crossing's mask — the same question Object.keys asks, so the
      // two still share the guard (Object.keys lists a key exactly when
      // hasOwn says it is own).
      L.noteOwnKeyGuard(shapeId, f.name, rRef, loc, { kind: "returnValue", stmt: ret });
    }
    body.push({ kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc });
    L.liftedFns.push({
      name: helper,
      params: [
        { localId: "r.0", name: "r", type: recT },
        { localId: "k.0", name: "k", type: STRING },
      ],
      returnType: BOOL,
      locals: [
        { id: "r.0", name: "r", type: recT, mutable: true },
        { id: "k.0", name: "k", type: STRING, mutable: false },
      ],
      body,
      loc,
    });
    return helper;
  }

  /** Interned `%obj.assign.<n>(t, s)` — Object.assign's per-field copy
   * over signature-free records (every source field lands on a same-named,
   * same-typed target field — the caller's gate): undefined-armed source
   * fields copy behind the not-undefined guard, everything else straight,
   * and the TARGET returns (JS's aliasing). */
  function recordAssignHelper(L: Lowerer, targetShapeId: string, srcShapeId: string, loc: SrcLoc): string {
    const key = `obj.assign:${targetShapeId}:${srcShapeId}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing) return existing;
    const helper = `%obj.assign.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, helper);
    const sShape = L.shapes.get(srcShapeId)!;
    const tT: IrType = { kind: "record", shapeId: targetShapeId };
    const sT: IrType = { kind: "record", shapeId: srcShapeId };
    const tRef: IrExpr = { kind: "varRef", localId: "t.0", type: tT, loc };
    const sRef: IrExpr = { kind: "varRef", localId: "s.0", type: sT, loc };
    const body: IrStmt[] = [];
    // One guarded copy per source field. Written as a per-field function so a source that carries a KEY LIST (IrRecordShape.keyList)
    // copies its construction-order keys and then its list, in the order JS's Object.assign reads them.
    const fillOne = (fname: string, tgt: IrStmt[]): void => {
      const f = sShape.fields.find((x) => x.name === fname)!;
      const get: IrExpr = { kind: "recordGet", obj: sRef, shapeId: srcShapeId, field: f.name, type: f.type, loc };
      const set: IrStmt = { kind: "recordSet", obj: tRef, shapeId: targetShapeId, field: f.name, value: get, loc };
      const utag = f.type.kind === "union" ? L.armTag(f.type.unionId, UNDEFINED_T) : -1;
      const at = tgt.length;
      tgt.push(
        utag >= 0 && f.type.kind === "union"
          ? {
              kind: "if",
              cond: { kind: "unionIsTag", unionId: f.type.unionId, tag: utag, negated: true, value: get, type: BOOL, loc },
              then: [set],
              else_: null,
              loc,
            }
          : set,
      );
      // Object.keys's row: a SOURCE shape materialised out of a dynamic
      // value copies only the members that were the source object's own
      // keys, so the target's key list is the one JS's Object.assign
      // produces. Skipping leaves the target's slot as it was - which for
      // a fresh `{}` target is the undefined arm, i.e. absent.
      L.noteOwnKeyGuard(srcShapeId, f.name, sRef, loc,
        { kind: "guardStmt", slot: { holder: tgt, at }, inner: set, outer: null, loc }, helper);
    };
    const fnLocals: { id: string; name: string; type: IrType; mutable: boolean }[] = [
      { id: "t.0", name: "t", type: tT, mutable: true },
      { id: "s.0", name: "s", type: sT, mutable: true },
    ];
    const build = (): void => {
      L.dropOwnKeyGuards(helper);
      body.length = 0;
      const names = sShape.fields.map((f) => f.name);
      if (sShape.keyList) {
        fillWithKeyList(L, sShape, srcShapeId, () => sRef, names, fillOne, body, loc, (id, nm) => {
          if (!fnLocals.some((l) => l.id === id)) fnLocals.push({ id, name: nm, type: F64, mutable: true });
        });
      } else {
        for (const n of names) fillOne(n, body);
      }
      body.push({ kind: "return", value: tRef, loc });
    };
    build();
    // The copy order is the source's, so a source that turns out to carry a key list rebuilds this body (markKeyLists), and
    // the target is enumerated in the order the copy wrote it.
    L.noteListConsumer(srcShapeId, targetShapeId, build);
    L.liftedFns.push({
      name: helper,
      params: [
        { localId: "t.0", name: "t", type: tT },
        { localId: "s.0", name: "s", type: sT },
      ],
      returnType: tT,
      locals: fnLocals,
      body,
      loc,
    });
    return helper;
  }

  /** The `Iterator` global's statics (ES2025 — Iterator.from, and the
   * abstract constructor as a value): no first-class iterator objects
   * exist here, so every member fences with the working spelling named
   * instead of the generic-method fence's monomorphization wording. */
  function lowerIteratorStaticFence(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (!L.isStdlibGlobal(access.expression, "Iterator")) return null;
    if (!L.isStdlibMember(access)) return null;
    L.noLowering(
      `Iterator.${access.name.text}`,
      call,
      "first-class iterator objects have no lowering — iterator helpers compile as one chain on an " +
        "array iterator, consumed in place: arr.values().map(f).take(n).toArray()",
    );
  }

  /** `RegExp.escape(s)` (ES2025) — the one RegExp static with a lowering:
   * a total string→string libCall (scr_regexp_escape). The lib pins the
   * argument to string, so the only unlowered shape is a non-string-typed
   * lowering (dyn/union), which fences. Null for other RegExp members
   * (the stdlib member fence names them). */
  function lowerRegExpStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!L.isStdlibGlobal(access.expression, "RegExp")) return null;
    if (access.name.text !== "escape") return null;
    if (!L.isStdlibMember(access)) return null;
    if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) {
      L.noLowering(`RegExp.escape with ${call.arguments.length} arguments`, call);
    }
    const arg = L.lowerExprExpecting(call.arguments[0]!, STRING);
    if (arg.type.kind !== "string") L.badType(call.arguments[0]!, L.typeOf(call.arguments[0]!));
    return { kind: "libCall", fn: "regexp.escape", args: [arg], type: STRING, loc: locOf(call) };
  }

  /** The composed Intl.DateTimeFormat form: `new Intl.DateTimeFormat(locales, options).format(date)` (and the callable
   * spelling without `new`), for every ICU locale, calendar, numbering system and time zone (scr_dtf.c). The
   * argument is a Date, a number (a time value) or absent (now). Formatter VALUES have no representation, so only the
   * composed form lowers. Null when the callee isn't a DateTimeFormat-construction .format. */
  function lowerIntlDateTimeFormatCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "format") return null;
    let recv: ts.Expression = access.expression;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    if (!(ts.isNewExpression(recv) || (ts.isCallExpression(recv) && !recv.questionDotToken))) return null;
    const ctor = recv.expression;
    if (
      !ts.isPropertyAccessExpression(ctor) || ctor.questionDotToken ||
      ctor.name.text !== "DateTimeFormat" || !L.isStdlibGlobal(ctor.expression, "Intl")
    ) {
      return null;
    }
    const ctorArgs: readonly ts.Expression[] = recv.arguments ?? [];
    const loc = locOf(call);
    if (ctorArgs.length > 2 || ctorArgs.some((x) => ts.isSpreadElement(x))) {
      L.noLowering(`Intl.DateTimeFormat with ${ctorArgs.length} constructor arguments`, recv);
    }
    if (call.arguments.length > 1 || call.arguments.some((x) => ts.isSpreadElement(x))) {
      L.noLowering(`Intl.DateTimeFormat(...).format with ${call.arguments.length} arguments`, call);
    }
    let ms: IrExpr;
    const argNode = call.arguments[0];
    if (argNode === undefined) ms = { kind: "libCall", fn: "date.now", args: [], type: F64, loc };
    else {
      const k = L.mapTypeOf(L.typeOf(argNode))?.kind;
      if (k === "date") ms = { kind: "libCall", fn: "date.value", args: [L.lowerExpr(argNode)], type: F64, loc };
      else if (k === "f64") ms = L.lowerExprExpecting(argNode, F64);
      else {
        return L.noLowering(
          `Intl.DateTimeFormat(...).format over a '${L.checker.typeToString(L.typeOf(argNode))}'`,
          argNode,
          "a Date or a number (a time value) is the lowered form",
        );
      }
    }
    return lowerDateLocaleFormat(L, ms, 7, ctorArgs[0], ctorArgs[1], loc, "Intl.DateTimeFormat");
  }

  /** The composed collator form: `new Intl.Collator(locales, options).compare(a, b)` (and the callable spelling without `new`). A collator
   * VALUE has no representation, so only the composed form lowers; its locales and options fold at compile time (lower-collator.ts) and
   * the call is the localeCompare intrinsic over them. Null when the callee isn't a Collator-construction .compare. */
  function lowerIntlCollatorCompareCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "compare") return null;
    let recv: ts.Expression = access.expression;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    if (!(ts.isNewExpression(recv) || (ts.isCallExpression(recv) && !recv.questionDotToken))) return null;
    const ctor = recv.expression;
    if (!ts.isPropertyAccessExpression(ctor) || ctor.questionDotToken || ctor.name.text !== "Collator" || !L.isStdlibGlobal(ctor.expression, "Intl")) return null;
    const ctorArgs = recv.arguments ?? [];
    const loc = locOf(call);
    if (ctorArgs.length > 2 || ctorArgs.some((x) => ts.isSpreadElement(x))) {
      L.noLowering(`Intl.Collator with ${ctorArgs.length} constructor arguments`, recv);
    }
    if (call.arguments.length !== 2 || call.arguments.some((x) => ts.isSpreadElement(x))) {
      L.noLowering(`Intl.Collator(...).compare with ${call.arguments.length} arguments`, call);
    }
    const mode = collatorModeOf(L, ctorArgs[0], ctorArgs[1], recv);
    const a = L.lowerExpr(call.arguments[0]!);
    const b = L.lowerExpr(call.arguments[1]!);
    if (a.type.kind !== "string") L.badType(call.arguments[0]!, L.typeOf(call.arguments[0]!));
    if (b.type.kind !== "string") L.badType(call.arguments[1]!, L.typeOf(call.arguments[1]!));
    if (mode === 3) return { kind: "strIntrinsic", method: "localeCompare", receiver: a, args: [b], type: F64, loc };
    return { kind: "strIntrinsic", method: "localeCompareMode", receiver: a, args: [b, { kind: "numLit", value: mode, type: F64, loc }], type: F64, loc };
  }

/** The composed en-US Intl.NumberFormat form: `new Intl.NumberFormat(
   * "en-US").format(x)` (and the callable spelling without `new` — the
   * spec makes them the same formatter). Only the COMPOSED form lowers —
   * formatter values have no representation — and only the one locale
   * whose data the runtime embeds, with default options: decimal
   * notation, 0–3 fraction digits rounded half-up on the shortest
   * round-tripping decimal (ICU's rounding input — format(1.0005) is
   * "1.001" though toFixed(3) answers "1.000"), "," grouping. The
   * unlowered forms fence by NAME (no locale — the host environment's
   * default, which a compiled binary cannot carry; other locales — ICU
   * data the binary does not embed; options bags; non-number arguments).
   * Null when the callee isn't a NumberFormat-construction .format. */
  function lowerIntlNumberFormatCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "format") return null;
    let recv: ts.Expression = access.expression;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    let ctorArgs: readonly ts.Expression[];
    if (ts.isNewExpression(recv) || (ts.isCallExpression(recv) && !recv.questionDotToken)) {
      const ctor = recv.expression;
      if (
        !ts.isPropertyAccessExpression(ctor) || ctor.questionDotToken ||
        ctor.name.text !== "NumberFormat" || !L.isStdlibGlobal(ctor.expression, "Intl")
      ) {
        return null;
      }
      ctorArgs = recv.arguments ?? [];
    } else {
      return null;
    }
    const loc = locOf(call);
    if (ctorArgs.length > 2 || ctorArgs.some((x) => ts.isSpreadElement(x))) {
      L.noLowering(`Intl.NumberFormat with ${ctorArgs.length} constructor arguments`, recv);
    }
    if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) {
      L.noLowering(`Intl.NumberFormat(...).format with ${call.arguments.length} arguments`, call);
    }
    const argNode = call.arguments[0]!;
    const argKind = L.mapTypeOf(L.typeOf(argNode))?.kind;
    if (argKind !== "f64" && argKind !== "bigint") {
      L.noLowering(
        `Intl.NumberFormat(...).format over a '${L.checker.typeToString(L.typeOf(argNode))}'`,
        argNode,
        "a number or bigint argument is the lowered form (numeric-string inputs have no representation)",
      );
    }
    const arg = L.lowerExpr(argNode);
    if (arg.type.kind !== "f64" && arg.type.kind !== "bigint") L.badType(argNode, L.typeOf(argNode));
    return lowerNumberLocaleFormat(L, arg, ctorArgs[0], ctorArgs[1], loc);
  }

/** The composed default-locale form: `Intl.DateTimeFormat().
   * resolvedOptions().locale` (and `new Intl.DateTimeFormat()...` — the
   * spec makes the two constructions the same object). It answers the
   * MACHINE's default locale as a BCP-47 tag, read at runtime.
   *
   * Why this one is a runtime read and not a baked constant, unlike
   * `process.versions.node`: that one is a fact about the RUNTIME (there
   * is no Node under the binary, so the honest answer is the compat
   * target). A default locale is a fact about the machine the binary runs
   * ON, which every host reports differently and which this runtime can
   * ask for — the `process.platform` stance. Baking "en-US" would be
   * green on the build host and wrong everywhere else, silently.
   *
   * Only the COMPOSED form lowers, and only its `.locale` member. Why the
   * fences are drawn exactly here:
   *  - A formatter VALUE has no representation (the NumberFormat rule's
   *    reason), and neither does the resolved-options RECORD — its other
   *    members are ICU data (`calendar`, `numberingSystem`, the
   *    date-field widths) or a surface of their own (`timeZone`), and a
   *    partially-populated record would be a silent lie in a spread.
   *  - A locale ARGUMENT means "resolve this against the available
   *    locales", which is negotiation against ICU data the binary does
   *    not carry — Node answers the best match, not the argument.
   *  - An options bag can move the answer (`-u-ca-…` extensions land in
   *    `locale`), so it fences rather than being ignored.
   *
   * Null when the access isn't that chain; the caller keeps trying. */
  export function lowerIntlDefaultLocaleProperty(L: Lowerer, expr: ts.PropertyAccessExpression,): IrExpr | null {
    // `resolvedOptions()` is the receiver; the ctor call is inside it.
    let recv: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    if (!ts.isCallExpression(recv)) return null;
    let ro = recv.expression;
    while (ts.isParenthesizedExpression(ro)) ro = ro.expression;
    if (!ts.isPropertyAccessExpression(ro) || ro.name.text !== "resolvedOptions") return null;
    let ctorCall: ts.Expression = ro.expression;
    while (ts.isParenthesizedExpression(ctorCall)) ctorCall = ctorCall.expression;
    if (!ts.isNewExpression(ctorCall) && !ts.isCallExpression(ctorCall)) return null;
    let ctor = ctorCall.expression;
    while (ts.isParenthesizedExpression(ctor)) ctor = ctor.expression;
    if (
      !ts.isPropertyAccessExpression(ctor) || ctor.questionDotToken ||
      ctor.name.text !== "DateTimeFormat" || !L.isStdlibGlobal(ctor.expression, "Intl")
    ) {
      return null;
    }
    // An optional link anywhere in the chain goes back to the optional
    // chain lowering, which owns the guard and reaches this member fence
    // through its own re-dispatch. Nothing in the chain CAN be nullish,
    // but claiming the spelling here would duplicate that machinery.
    if (
      expr.questionDotToken || recv.questionDotToken ||
      ro.questionDotToken || (ts.isCallExpression(ctorCall) && ctorCall.questionDotToken)
    ) {
      return null;
    }
    // Past here the chain IS Intl.DateTimeFormat().resolvedOptions().<m>:
    // claim it, so every rejection below teaches instead of falling
    // through to the generic member fence.
    const loc = locOf(expr);
    const ctorArgs = ctorCall.arguments ?? [];
    if (ctorArgs.length > 0) {
      L.noLowering(
        ctorArgs.length > 1
          ? "Intl.DateTimeFormat with an options bag"
          : "Intl.DateTimeFormat with a locale argument",
        ctorArgs[ctorArgs.length === 1 ? 0 : 1]!,
        "only the NO-ARGUMENT form lowers, and only its .locale: resolving a requested locale " +
          "(or an options bag, whose -u- extensions land in .locale) is negotiation against ICU " +
          "data the binary does not carry — Intl.DateTimeFormat().resolvedOptions().locale reads " +
          "the machine's default locale tag",
      );
    }
    if (recv.arguments.length > 0) {
      L.noLowering("resolvedOptions with arguments", recv, "resolvedOptions() takes none");
    }
    if (expr.name.text !== "locale") {
      L.noLowering(
        `Intl.DateTimeFormat().resolvedOptions().${expr.name.text}`,
        expr.name,
        "`.locale` is the one member that lowers — it names the machine's locale, which the " +
          "runtime can ask the OS for; calendar/numberingSystem/the field widths are ICU data " +
          "the binary does not carry, and timeZone is a surface of its own",
      );
    }
    return { kind: "libCall", fn: "intl.defaultLocale", args: [], type: STRING, loc };
  }

  /** Object.is over statically disjoint kinds: the constant false, with
   * both operands still evaluated for their effects (droppable statics
   * fold away — JS evaluates arguments, but nothing observes a pure one). */
  function objectIsDisjointFalse(left: IrExpr, right: IrExpr, loc: SrcLoc): IrExpr {
    const stmts: IrStmt[] = [];
    for (const e of [left, right]) {
      if (!droppableStatic(e)) stmts.push({ kind: "exprStmt", expr: e, loc });
    }
    const answer: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
    if (stmts.length === 0) return answer;
    return { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
  }

/** `Object.defineProperty(recv, K, { value, enumerable: false,
   * configurable: false, writable: false })` over a program class — the
   * WRITE half of the hidden symbol slot the whole-program pre-pass
   * declared (definePropSlotSiteOf carries the shape and why each clause is
   * load-bearing). The slot already exists in the layout, initialized to
   * `undefined`, so the define is a field store.
   *
   * The store is guarded, because `writable: false, configurable: false`
   * means the property is immutable once defined: a SECOND define on the
   * same object is a TypeError in JS, and silently overwriting an immutable
   * property is exactly the silent-wrong-value this compiler refuses. The
   * guard reads the slot's undefined arm, so it is exact for every value
   * but `undefined` itself — and a descriptor that defines `undefined` is
   * indistinguishable from an undefined slot in this representation.
   *
   * STATEMENT position only. The call's value IS the receiver, and in
   * expression position that value would have to be produced at the
   * checker's type for the call (the receiver's own laundered spelling),
   * which is not what the binding holds; nothing needs it, so it fences. */
  function lowerDefinePropHiddenSlot(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    if (call.parent === undefined || !ts.isExpressionStatement(call.parent)) return null;
    const site = definePropSlotSiteOf(L, call);
    if (!site) return null;
    const recv = call.arguments[0]!;
    const recvIr = L.mapTypeOf(L.typeOf(recv));
    if (recvIr?.kind !== "object") return null;
    const info = L.classes.get(recvIr.className);
    if (!info) return null;
    const field = info.symbolFields?.get(site.key.sym);
    if (field === undefined || info.hiddenSymbolFields?.has(field) !== true) return null;
    const fieldType = info.fields.get(field);
    if (!fieldType || fieldType.kind !== "union") return null;
    const undefTag = L.armTag(fieldType.unionId, UNDEFINED_T);
    if (undefTag < 0) return null;
    // The receiver reads through ONE slot rather than lowering three
    // times: the store, the guard's read and the result are one borrow
    // of one binding. It used to be the receiver's OWN local, which
    // declined a receiver that is not one — and a module-level
    // `const c = new C()` is a GLOBAL, so the whole spelling
    //
    //     const c = new C()
    //     Object.defineProperty(c, KS, { value, enumerable: false,
    //       configurable: false, writable: false })
    //
    // refused at top level and lowered inside a function, measured on
    // main. A hidden local (the run-time table's %dpRecv, same reason)
    // admits both and re-evaluates nothing.
    const loc = locOf(call);
    const local = ts.isIdentifier(recv) ? L.resolveLocal(recv) : null;
    const slot = local && typeEquals(local.type, recvIr) ? local : L.declareHiddenLocal("%dpRecv", recvIr);
    const bind: IrStmt[] = slot === local ? [] : [{ kind: "varDecl", localId: slot.id, init: L.lowerExpr(recv), loc }];
    const obj = (): IrExpr => ({ kind: "varRef", localId: slot.id, type: recvIr, loc });
    const value = L.lowerExprExpecting(site.value, fieldType);
    const set: IrStmt = { kind: "fieldSet", obj: obj(), className: recvIr.className, field, value, loc };
    if (process.env["SCRIPTC_DEFPROP_WHY"]) {
      process.stderr.write(`[defprop] write ${recvIr.className}.${field} at ${loc.file}:${loc.start}\n`);
    }
    const guarded: IrExpr = {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: fieldType.unionId,
        tag: undefTag,
        negated: true,
        value: { kind: "fieldGet", obj: obj(), className: recvIr.className, field, type: fieldType, loc },
        type: BOOL,
        loc,
      },
      then: nodeThrowExpr(1, "", `Cannot redefine property: ${field}`, recvIr, loc),
      else_: { kind: "seqExpr", stmts: [set], result: obj(), type: recvIr, loc },
      type: recvIr,
      loc,
    };
    return bind.length === 0 ? guarded : { kind: "seqExpr", stmts: bind, result: guarded, type: recvIr, loc };
  }

/** `Object.defineProperty(target, key, descriptor)` over a
   * CHECKED-DYNAMIC target — the one that carries the accessor half, and
   * the single most common refusal in the zapo artifact (234 occurrences
   * on main's tip, 233 of them one `pbjs --target static-module` shape).
   *
   *     Object.defineProperty(Message.prototype, "_field", {
   *       get: util.oneOfGetter(g), set: util.oneOfSetter(g) });
   *
   * `Message.prototype` became a dyn VALUE with the prototype-chain
   * commit, which is what put these sites in reach: estado-accessor.md
   * §1 measured the same family and found it refused at the RECEIVER,
   * not at the descriptor — true then, and no longer true. The receiver
   * is a value now, and the descriptor is what is left.
   *
   * The runtime holds the semantics (scr_dyn_define_prop): a data
   * descriptor writes a plain own property, an accessor over an OBJ
   * target becomes a real accessor property whose getter runs with
   * `this` bound to the reading receiver, and the two shapes that would
   * answer wrongly — a FUNC target, and `enumerable: true` on an
   * accessor — keep a loud refusal there rather than a silent one here.
   *
   * A FUNCTION-typed target boxes through the dyn boundary on the
   * defineProperties arm's argument: the property table lives on the
   * CLOSURE, so defining through a fresh box sticks. Typed targets keep
   * the fence — static shapes have no property table to extend. Keys are
   * STRINGS: ToPropertyKey over numbers and symbols is a separate
   * question, and nothing measured spells one (2 924 of the bundle's
   * 2 925 sites are string literals). */
  function lowerDefinePropDyn(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    if (call.arguments.length !== 3 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
    let target = probeLower(L, call.arguments[0]!);
    // `exports` / `module.exports` of a CommonJS module whose whole export IS a class (`exports = module.exports = Redis`): the object has no
    // value form of its own (SC1090 as a value), but the checker types it `typeof Redis` -- the class value itself, which is the receiver.
    if (target === null && isCjsJsFile(call.getSourceFile())) {
      const a0 = call.arguments[0]!;
      if ((ts.isIdentifier(a0) && a0.text === "exports") || isModuleExportsAccess(a0)) {
        const mt = L.mapTypeOf(L.typeOf(a0));
        if (mt?.kind === "classval") {
          target = { kind: "classRef", className: mt.className, type: mt, loc: locOf(a0) };
        }
      }
    }
    // A class instance that carries the run-time property table, with a SYMBOL key: the symbol table on its bag.
    if (target?.type.kind === "object" && L.mapTypeOf(L.typeOf(call.arguments[1]!))?.kind === "symbol") {
      const cs = classSymbolBag(L, call.arguments[0]!, call.arguments[1]!);
      if (cs !== null) {
        markDescriptorMapLiterals(L, call.arguments[2]!, 0);
        const cdesc = L.lowerExprExpecting(call.arguments[2]!, DYN);
        if (cdesc.type.kind !== "dyn") return null;
        const loc = locOf(call);
        return {
          kind: "seqExpr",
          stmts: [...cs.stmts, { kind: "exprStmt", expr: { kind: "libCall", fn: "sym.dynDefine", args: [cs.bag(), cs.key!, cdesc], type: DYN, loc }, loc }],
          result: cs.bag(),
          type: DYN,
          loc,
        };
      }
    }
    if (
      target && target.type.kind === "func" &&
      canBoxFuncIntoDyn(target.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      target = { kind: "dynFrom", value: target, type: DYN, loc: locOf(call.arguments[0]!) };
    }
    // A CLASS VALUE target (`Object.defineProperty(Redis, "Promise", { get, set })` over a class): the class value boxes into the dyn FUNC the
    // runtime keeps ONE closure property table for, so the accessor lands where reads, writes and `in` of that class look.
    if (target?.type.kind === "classval") {
      target = { kind: "dynFrom", value: target, type: DYN, loc: locOf(call.arguments[0]!) };
    }
    if (target?.type.kind !== "dyn") return null;
    // A SYMBOL key: the runtime's symbol-keyed property table (scr_symbol.c).
    if (L.mapTypeOf(L.typeOf(call.arguments[1]!))?.kind === "symbol") {
      const sk = dynSymbolKeyOf(L, call.arguments[1]!);
      if (sk === null) return null;
      markDescriptorMapLiterals(L, call.arguments[2]!, 0);
      const sdesc = L.lowerExprExpecting(call.arguments[2]!, DYN);
      if (sdesc.type.kind !== "dyn") return null;
      return { kind: "libCall", fn: "sym.dynDefine", args: [target, sk, sdesc], type: DYN, loc: locOf(call) };
    }
    const key = L.lowerExprExpecting(call.arguments[1]!, STRING);
    if (key.type.kind !== "string") return null;
    markDescriptorMapLiterals(L, call.arguments[2]!, 0);
    const desc = L.lowerExprExpecting(call.arguments[2]!, DYN);
    if (desc.type.kind !== "dyn") return null;
    if (process.env["SCRIPTC_DEFPROP_WHY"]) {
      const loc = locOf(call);
      process.stderr.write(`[defprop] dyn ${call.arguments[1]!.getText()} at ${loc.file}:${loc.start}\n`);
    }
    return { kind: "libCall", fn: "dyn.defineProp", args: [target, key, desc], type: DYN, loc: locOf(call) };
  }

  /** `Object.defineProperty(recv, "f", { value, writable: true, enumerable: <bool>, configurable: <bool> })` where the class DECLARES the field f
   * (pg's Client: `this.password` is a collected field because a callback assigns it, and the constructor also defines it hidden).
   * The define is the field's store - one property, one storage - and `enumerable: false` marks the field non-enumerable for the dyn view.
   * Anything the literal form does not spell (accessors, a non-literal or non-writable descriptor, a field that is not declared) declines
   * and keeps the existing run-time table path and its refusals. Statement position only: the call's value is the receiver. */
  function lowerDefinePropDeclaredField(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    if (call.parent === undefined || !ts.isExpressionStatement(call.parent)) return null;
    if (call.arguments.length !== 3 || call.arguments.some(ts.isSpreadElement)) return null;
    const [recvNode, keyNode, descNode] = [call.arguments[0]!, call.arguments[1]!, call.arguments[2]!];
    if (!ts.isStringLiteral(keyNode) || !ts.isObjectLiteralExpression(descNode)) return null;
    const recvIr = L.mapTypeOf(L.typeOf(recvNode));
    if (recvIr?.kind !== "object") return null;
    const info = L.classes.get(recvIr.className);
    if (!info || info.builtinError || info.generic !== undefined) return null;
    const name = keyNode.text;
    const fieldType = info.fields.get(name);
    if (fieldType === undefined || name.startsWith("%")) return null;
    let valueNode: ts.Expression | null = null;
    let writable = false;
    let enumerable: boolean | null = null;
    for (const p of descNode.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return null;
      const k = p.name.text;
      const flag = p.initializer.kind === ts.SyntaxKind.TrueKeyword ? true : p.initializer.kind === ts.SyntaxKind.FalseKeyword ? false : null;
      if (k === "value") valueNode = p.initializer;
      else if (k === "writable") { if (flag === null) return null; writable = flag; }
      else if (k === "enumerable") { if (flag === null) return null; enumerable = flag; }
      else if (k === "configurable") { if (flag === null) return null; }
      else return null;
    }
    if (valueNode === null || !writable || enumerable === null) return null;
    const loc = locOf(call);
    const rTmp = L.declareHiddenLocal("%dpRecv", recvIr);
    const obj = (): IrExpr => ({ kind: "varRef", localId: rTmp.id, type: recvIr, loc });
    const bind: IrStmt = { kind: "varDecl", localId: rTmp.id, init: L.lowerExpr(recvNode), loc };
    const value = L.lowerExprExpecting(valueNode, fieldType);
    const set: IrStmt = { kind: "fieldSet", obj: obj(), className: recvIr.className, field: name, value, loc };
    if (!enumerable) {
      const hidden = info.def.hiddenFields ?? [];
      if (!hidden.includes(name)) info.def.hiddenFields = [...hidden, name];
    }
    if (process.env["SCRIPTC_DEFPROP_WHY"]) process.stderr.write(`[defprop] declared-field ${recvIr.className}.${name} at ${loc.file}:${loc.start}\n`);
    return { kind: "seqExpr", stmts: [bind, set], result: obj(), type: recvIr, loc };
  }

  /** `Object.defineProperty(<a bare identifier typed as a program class>,
   * <a STRING-typed key>, <an object-literal descriptor>)` — the receiver
   * row that had no lowering at all, and the one zapo's
   * `install.ts:114` is:
   *
   *     Object.defineProperty(client, exposeAs, {
   *       get: () => registry.instances.get(exposeAs),
   *       enumerable: true, configurable: false })
   *
   * The property goes into the instance's `%props` table
   * (definePropTableSiteOf declared the field over the whole program;
   * scr_runtime.h carries the representation and why the table cannot
   * escape). Three statements, in JS's evaluation order:
   *
   *   1. the table, minted on first use and stored back into the field;
   *   2. the KEY, then the DESCRIPTOR — the argument order, and both
   *      before anything is stored, because both can have effects;
   *   3. the define, which is where every refusal and every TypeError
   *      lives.
   *
   * The `declared` argument is the SAME `%cls.haskey` helper `in` calls,
   * so the two can never disagree about which names the class owns: a
   * run-time key that hits a declared member is a loud runtime refusal
   * rather than a second property of one name. That coupling is the
   * point — the member set was "closed" only because this define had no
   * lowering, and it is `cls.propsHas` in the `in` path that keeps it
   * true now that it does.
   *
   * STATEMENT position only, for the hidden-slot lowering's reason: the
   * call's value IS the receiver, and in expression position that value
   * would have to be produced at the checker's type for the call, which
   * is not what the binding holds. The receiver itself is any
   * expression — it is lowered ONCE into a hidden local and read three
   * times from there (ensure's load, ensure's store, the define's
   * load). */
  function lowerDefinePropClassTable(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    if (call.parent === undefined || !ts.isExpressionStatement(call.parent)) return null;
    if (definePropTableSiteOf(L, call) === null) return null;
    // ANY receiver expression, not just a bare identifier: it is lowered
    // ONCE into a hidden local and read from there, so an element access
    // (`xs[0]`) or a member read costs no re-evaluation and keeps JS's
    // order — target, then key, then descriptor, all before the define.
    const recv = call.arguments[0]!;
    const recvIr = L.mapTypeOf(L.typeOf(recv));
    if (recvIr?.kind !== "object") return null;
    const info = L.classes.get(recvIr.className);
    if (!info || info.hasPropsTable !== true) return null;
    // The closed member set is what the collision fence reads. When it
    // does not exist — a class with subclasses, or one rooted in a
    // runtime builtin whose members the object model does not carry —
    // there is no honest answer to "does this key name a declared
    // member", so the site keeps the fence rather than guessing.
    const members = classInMemberNames(L, recvIr.className);
    if (!members) return null;
    const loc = locOf(call);
    const helper = classHasKeyHelper(L, recvIr.className, members, recvIr, loc);
    // The receiver goes through ONE hidden local (the `in` lowering's
    // %inRecv, same reason): it is read three times — ensure's load,
    // ensure's store and the define's load — and a module-level `const`
    // receiver is a GLOBAL, not a local, so resolveLocal would decline
    // exactly the spelling a test writes first.
    const rTmp = L.declareHiddenLocal("%dpRecv", recvIr);
    const obj = (): IrExpr => ({ kind: "varRef", localId: rTmp.id, type: recvIr, loc });
    const table = (): IrExpr => ({
      kind: "fieldGet", obj: obj(), className: recvIr.className, field: CLASS_PROPS_FIELD, type: DYN, loc,
    });
    markDescriptorMapLiterals(L, call.arguments[2]!, 0);
    const key = L.lowerExprExpecting(call.arguments[1]!, STRING);
    if (key.type.kind !== "string") return null;
    const kTmp = L.declareHiddenLocal("%dpKey", STRING);
    const desc = L.lowerExprExpecting(call.arguments[2]!, DYN);
    if (desc.type.kind !== "dyn") return null;
    const dTmp = L.declareHiddenLocal("%dpDesc", DYN);
    const kRef = (): IrExpr => ({ kind: "varRef", localId: kTmp.id, type: STRING, loc });
    if (process.env["SCRIPTC_DEFPROP_WHY"]) {
      process.stderr.write(`[defprop] table-write ${recvIr.className} at ${loc.file}:${loc.start}\n`);
    }
    const stmts: IrStmt[] = [
      { kind: "varDecl", localId: rTmp.id, init: L.lowerExpr(recv), loc },
      { kind: "varDecl", localId: kTmp.id, init: key, loc },
      { kind: "varDecl", localId: dTmp.id, init: desc, loc },
      {
        kind: "fieldSet",
        obj: obj(),
        className: recvIr.className,
        field: CLASS_PROPS_FIELD,
        value: { kind: "libCall", fn: "cls.propsEnsure", args: [table()], type: DYN, loc },
        loc,
      },
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "cls.propsDefine",
          args: [
            table(),
            kRef(),
            { kind: "varRef", localId: dTmp.id, type: DYN, loc },
            { kind: "call", callee: helper, args: [kRef(), obj()], type: BOOL, loc },
            { kind: "strLit", value: info.decl?.name?.text ?? info.def.name.replace(/^%/, ""), type: STRING, loc },
          ],
          type: VOID,
          loc,
        },
        loc,
      },
    ];
    return { kind: "seqExpr", stmts, result: obj(), type: recvIr, loc };
  }

  /** Mark a property-DESCRIPTOR map, and the descriptor objects one level
   * inside it, to build as DYN OBJECTS rather than at the library's
   * contextual type (`PropertyDescriptorMap` / `PropertyDescriptor`,
   * whose `value?: any` and `get?(): any` erase everything the literal
   * knows — Lowerer.dynObjectLiterals). One level is the whole depth a
   * descriptor map has: map → descriptor → values, and the values are
   * ordinary expressions again.
   *
   * A non-literal map (an identifier, a call result) needs nothing: with
   * no literal to build, there is no contextual type to be poisoned by,
   * which is exactly why the variable spelling already compiled and the
   * inline one did not. */
  function markDescriptorMapLiterals(L: Lowerer, node: ts.Expression, depth: number): void {
    let e: ts.Expression = node;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isObjectLiteralExpression(e)) return;
    L.dynObjectLiterals.add(e);
    if (depth <= 0) return;
    for (const p of e.properties) {
      if (ts.isPropertyAssignment(p)) markDescriptorMapLiterals(L, p.initializer, depth - 1);
    }
  }

  /** The own property names of a function value, known at compile time: the
   * argument names a function declaration, a const initialized by a
   * function/arrow expression, or a class declaration, and nothing ever adds
   * a property to it (no member write, no defineProperty/assign through it,
   * no escape beyond calls and these two walks). Order is the engine's:
   * length, name, then arguments and caller for sloppy plain functions, then
   * prototype (plain functions, generators, classes), then a class's static
   * members in definition order. Null when it cannot be proven. */
  /** Layer 1 static fold: the own-name list of `K.prototype` for a class K
   * declared once in the program, in Node's order (`constructor` first,
   * then the instance methods and accessors in declaration order). Null
   * (keep the existing fence) for anything the fold cannot prove: a
   * generic or decorated class, computed/numeric/private member names, or
   * ANY other reference to `K.prototype` in the program (a write, an alias,
   * a second reader), since those make the prototype's key set dynamic.
   * Known residual gap: a prototype reached without the name (e.g.
   * Object.getPrototypeOf(new K())) is not walked here. */
  const classProtoNamesCache = new WeakMap<ts.ClassDeclaration, string[] | null>();
  /** `Object.getOwnPropertyDescriptor(o, k)` over a value the checked-dynamic tree can hold (scr_dyn_gopd.c): the receiver crosses into dyn (a dyn
   * receiver as it is), the key stringifies (ToPropertyKey) and a symbol key takes the symbol table's own answer. Null when the receiver has no dyn
   * form (the call keeps its fence). */
  function lowerGetOwnDescOverDyn(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    const recvNode = call.arguments[0];
    const keyNode = call.arguments[1];
    if (recvNode === undefined || keyNode === undefined || call.arguments.length !== 2) return null;
    if (ts.isSpreadElement(recvNode) || ts.isSpreadElement(keyNode)) return null;
    const probed = probeLower(L, recvNode);
    if (probed === null) return null;
    if (probed.type.kind !== "dyn" && !L.dynConvertible(probed.type)) return null;
    const loc = locOf(call);
    const receiver = probed.type.kind === "dyn" ? L.lowerExpr(recvNode) : L.lowerExprExpecting(recvNode, DYN);
    if (receiver.type.kind !== "dyn") return null;
    if (L.mapTypeOf(L.typeOf(keyNode))?.kind === "symbol") {
      const sk = dynSymbolKeyOf(L, keyNode);
      if (sk === null) return null;
      return { kind: "libCall", fn: "sym.dynGetOwnDesc", args: [receiver, sk], type: DYN, loc };
    }
    let key = L.lowerExpr(keyNode);
    if (key.type.kind === "f64" || key.type.kind === "bool" || key.type.kind === "dyn") {
      key = { kind: "toString", operand: key, type: STRING, loc: locOf(keyNode) };
    }
    if (key.type.kind !== "string") return null;
    const desc: IrExpr = { kind: "libCall", fn: "dyn.getOwnPropDesc", args: [receiver, key], type: DYN, loc };
    // A BINDING of the result (a declaration, an assignment, a return) takes the checker's `PropertyDescriptor | undefined`: the descriptor
    // object converts into that record through its own CHECKED builder (the accessor halves adapt to the record's function fields), not through the
    // union arm matcher, whose function leaves match by exact signature only and would refuse a user getter. Any other context keeps the dyn value.
    const parent = call.parent;
    const binds = (ts.isVariableDeclaration(parent) && parent.initializer === call) ||
      (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === call) ||
      ts.isReturnStatement(parent);
    const expected = binds ? L.mapTypeOf(L.typeOf(call)) : null;
    if (expected !== null && expected !== undefined && expected.kind === "union") {
      const arms = L.unions.get(expected.unionId)?.arms ?? [];
      const rec = arms.find((a) => a.kind === "record");
      if (rec !== undefined && arms.length === 2 && arms.some((a) => isUnitType(a))) {
        const tmp = L.declareHiddenLocal("%gopd", DYN);
        const ref = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: DYN, loc });
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: tmp.id, init: desc, loc }],
          result: {
            kind: "ternary",
            cond: { kind: "dynTest", test: "undefined", value: ref(), type: BOOL, loc },
            then: L.coerceToExpected({ kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, expected),
            else_: L.coerceToExpected({ kind: "dynCheck", value: ref(), type: rec, loc }, expected),
            type: expected,
            loc,
          },
          type: expected,
          loc,
        };
      }
    }
    return desc;
  }

  /** Layer 1 descriptor: `Object.getOwnPropertyDescriptor(K.prototype, "m")`
   * for a JS-source program class K whose `m` is a plain (non-accessor,
   * non-static, non-constructor) method. The descriptor is Node's data
   * descriptor {value, writable: true, enumerable: false, configurable: true}
   * built as a null-prototype dyn object (dyn.objCreateNullProto + dyn.keySet
   * per member, in a seqExpr over a hidden local). `value` is the detached
   * prototype method (unboundMethodThunk, the interned closure K.prototype.m
   * yields). Everything else keeps the existing fence. */
  function protoMethodDescriptorOf(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    const protoArg = call.arguments[0];
    const keyArg = call.arguments[1];
    if (protoArg === undefined || keyArg === undefined || call.arguments.length !== 2) return null;
    if (ts.isSpreadElement(protoArg) || ts.isSpreadElement(keyArg)) return null;
    if (!ts.isStringLiteral(keyArg)) return null;
    if (!isJsSourceFile(call.getSourceFile())) return null;
    const name = keyArg.text;
    if (name === "constructor") return null;
    let p: ts.Expression = protoArg;
    while (ts.isParenthesizedExpression(p)) p = p.expression;
    if (!ts.isPropertyAccessExpression(p) || p.name.text !== "prototype" || !ts.isIdentifier(p.expression)) return null;
    const names = classPrototypeOwnNamesOf(L, protoArg);
    if (names === null || !names.includes(name)) return null;
    const sym = L.resolveValueSymbol(p.expression);
    if (!sym) return null;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return null;
    const cls = decls[0] as ts.ClassDeclaration;
    const same = cls.members.filter((m): m is ts.MethodDeclaration =>
      ts.isMethodDeclaration(m) && m.name !== undefined && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text === name &&
      !(ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword));
    if (same.length !== 1) return null;
    const recvT = L.mapTypeOf(L.checker.getDeclaredTypeOfSymbol(sym));
    if (recvT?.kind !== "object") return null;
    const info = L.classes.get(recvT.className) ?? null;
    if (info === null || info.builtinError) return null;
    const found = L.findMethodOn(info, name);
    if (found === null || found.sig.abstract === true) return null;
    if (found.sig.params.some((q) => q.mode !== "required" && q.mode !== "omittable")) return null;
    const loc = locOf(call);
    const value = unboundMethodThunk(L, info, name, found, loc, true);
    const tmp = L.declareHiddenLocal("%propDesc", DYN);
    const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: DYN, loc };
    const setKey = (k: string, v: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "dyn.keySet", args: [ref, { kind: "strLit", value: k, type: STRING, loc }, { kind: "dynFrom", value: v, type: DYN, loc }], type: VOID, loc },
      loc,
    });
    const stmts: IrStmt[] = [
      { kind: "varDecl", localId: tmp.id, init: { kind: "libCall", fn: "dyn.objCreateNullProto", args: [], type: DYN, loc }, loc },
      setKey("value", value),
      setKey("writable", { kind: "boolLit", value: true, type: BOOL, loc }),
      setKey("enumerable", { kind: "boolLit", value: false, type: BOOL, loc }),
      setKey("configurable", { kind: "boolLit", value: true, type: BOOL, loc }),
    ];
    return { kind: "seqExpr", stmts, result: ref, type: DYN, loc };
  }

  function classPrototypeOwnNamesOf(L: Lowerer, arg: ts.Expression): string[] | null {
    let e = arg;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isPropertyAccessExpression(e) || e.name.text !== "prototype" || !ts.isIdentifier(e.expression)) return null;
    const sym = L.resolveValueSymbol(e.expression);
    if (!sym) return null;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return null;
    const cls = decls[0] as ts.ClassDeclaration;
    const cached = classProtoNamesCache.get(cls);
    if (cached !== undefined) return cached;
    const result = classPrototypeOwnNamesInner(L, cls, sym);
    classProtoNamesCache.set(cls, result);
    return result;
  }

  function classPrototypeOwnNamesInner(L: Lowerer, cls: ts.ClassDeclaration, sym: ts.Symbol): string[] | null {
    if (cls.typeParameters) return null;
    if (((cls as { modifiers?: readonly ts.Node[] }).modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.Decorator)) return null;
    const names: string[] = ["constructor"];
    const seen = new Set<string>(names);
    for (const m of cls.members) {
      if (!(ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m))) continue;
      if ((ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) continue;
      if (m.name === undefined || !(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) return null;
      const text = m.name.text;
      if (/^\d+$/.test(text)) return null;
      if (!seen.has(text)) { seen.add(text); names.push(text); }
    }
    // Every reference to K.prototype must be the read this fold answers.
    // (The one allowed reader is a getOwnPropertyNames/getOwnPropertyDescriptor
    // argument; checked by its parent call.)
    for (const sf of L.program.getSourceFiles()) {
      let bad = false;
      ts.walkPreorder(sf, (n) => {
        if (bad) return "stop";
        if (!ts.isPropertyAccessExpression(n) || n.name.text !== "prototype" || !ts.isIdentifier(n.expression)) return undefined;
        if (L.resolveValueSymbol(n.expression) !== sym) return undefined;
        let p: ts.Node = n;
        while (p.parent && ts.isParenthesizedExpression(p.parent)) p = p.parent;
        const call = p.parent;
        const isReadArg = call !== undefined && ts.isCallExpression(call) && call.arguments[0] === p &&
          ts.isPropertyAccessExpression(call.expression) &&
          L.isStdlibGlobal(call.expression.expression, "Object") &&
          (call.expression.name.text === "getOwnPropertyNames" || call.expression.name.text === "getOwnPropertyDescriptor");
        if (!isReadArg) bad = true;
        return undefined;
      });
      if (bad) return null;
    }
    return names;
  }

  function functionOwnKeysOf(L: Lowerer, arg: ts.Expression): string[] | null {
    let e = arg;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isIdentifier(e)) return null;
    const sym = L.resolveValueSymbol(e);
    if (!sym) return null;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return null;
    const d = decls[0]!;
    let fn: ts.FunctionLikeDeclaration | null = null;
    let cls: ts.ClassDeclaration | null = null;
    if (ts.isFunctionDeclaration(d)) fn = d;
    else if (ts.isClassDeclaration(d)) cls = d;
    else if (
      ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && d.initializer !== undefined &&
      (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) !== 0
    ) {
      let init: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) fn = init;
      else if (ts.isClassExpression(init)) return null;
    }
    if (fn === null && cls === null) return null;
    // Every reference must be a plain call, or an argument of one of the two walks.
    const sf = d.getSourceFile();
    let escapes = false;
    ts.walkPreorder(sf, (n) => {
      if (escapes) return "stop";
      if (!ts.isIdentifier(n) || n.text !== e.text || n === (d as { name?: ts.Node }).name) return undefined;
      if (L.resolveValueSymbol(n) !== sym) return undefined;
      const p = n.parent;
      if (ts.isCallExpression(p) && p.expression === n) return undefined;
      if (ts.isNewExpression(p) && p.expression === n && cls !== null) return undefined;
      if (
        ts.isCallExpression(p) && p.arguments[0] === n && ts.isPropertyAccessExpression(p.expression) &&
        (p.expression.name.text === "ownKeys" || p.expression.name.text === "getOwnPropertyNames") &&
        ts.isIdentifier(p.expression.expression) && (p.expression.expression.text === "Reflect" || p.expression.expression.text === "Object")
      ) return undefined;
      escapes = true;
      return "stop";
    });
    if (escapes) return null;
    if (cls !== null) {
      const out = ["length", "name", "prototype"];
      for (const m of cls.members) {
        const isStatic = (m as { modifiers?: readonly ts.Node[] }).modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) === true;
        if (!isStatic) continue;
        if (ts.isClassStaticBlockDeclaration(m)) continue;
        const nm = (m as unknown as { name?: ts.Node }).name;
        if (nm === undefined || !(ts.isIdentifier(nm) || ts.isStringLiteral(nm))) return null;
        if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
          if (!out.includes(nm.text)) out.push(nm.text);
          continue;
        }
        if (!out.includes(nm.text)) out.push(nm.text);
      }
      return out;
    }
    const f = fn!;
    if (ts.isArrowFunction(f)) return ["length", "name"];
    const isAsync = f.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
    if (isAsync && f.asteriskToken === undefined) return ["length", "name"];
    if (isAsync) return null; // async generators: prototype only, unprobed
    if (f.asteriskToken !== undefined) return ["length", "name", "prototype"];
    return inStrictCode(f) ? ["length", "name", "prototype"] : ["length", "name", "arguments", "caller", "prototype"];
  }

  function lowerReflectDynCall(L: Lowerer, call: ts.CallExpression, member: string): IrExpr | null {
    const args = call.arguments;
    const want = member === "set" ? [3, 4] : member === "get" ? [2, 3] : member === "defineProperty" ? [3, 3] : [2, 2];
    if (args.length < want[0]! || args.length > want[1]!) return null;
    const loc = locOf(call);
    if (member === "defineProperty") markDescriptorMapLiterals(L, args[2]! as ts.Expression, 0);
    const target = L.lowerExpr(args[0]!);
    if (target.type.kind !== "dyn") return null; // a statically-typed target keeps its fence
    const keyRaw = L.lowerExpr(args[1]!);
    if (keyRaw.type.kind !== "dyn" && keyRaw.type.kind !== "string" && keyRaw.type.kind !== "f64") return null;
    const key: IrExpr = keyRaw.type.kind === "string" ? keyRaw : L.ensureString(keyRaw, args[1]!);
    if (member === "get") {
      return { kind: "dynKeyGet", key, value: target, type: DYN, loc };
    }
    if (member === "has") return { kind: "libCall", fn: "dyn.hasKey", args: [target, key], type: BOOL, loc };
    if (member === "deleteProperty") return { kind: "libCall", fn: "dyn.reflectDelete", args: [target, key], type: BOOL, loc };
    const v = L.lowerExpr(args[2]!);
    const value: IrExpr = v.type.kind === "dyn" ? v : L.coerceToExpected(v, DYN);
    if (value.type.kind !== "dyn") return null;
    // Reflect.set / defineProperty answer the boolean the operation yields
    // (a falsish proxy trap is false, not the strict-mode TypeError).
    return { kind: "libCall", fn: member === "set" ? "dyn.reflectSet" : "dyn.reflectDefine", args: [target, key, value], type: BOOL, loc };
  }

  /** The class-instance clone idiom (pool.js's `_createConnectionConfig`):
   *
   *   Object.create(Object.getPrototypeOf(x), Object.getOwnPropertyDescriptors(x))
   *
   * Node answers a SHALLOW CLONE that keeps the class: the prototype is the
   * class's own prototype (instanceof holds, every method dispatches), and
   * every own property is copied with its descriptor, so object-valued fields
   * are SHARED while the scalar fields become independent. The lowering is
   * that same clone in IR: a zero-filled allocation of the SAME class (no
   * constructor runs, so no initializer side effect repeats), then one field
   * write per layout field read from a bound source. The own-property set is
   * the layout only when cloneLayoutRefusal finds nothing; every other shape
   * returns null and keeps the loud SC2020 fence on the separate pieces. */
  /** Whether a constructor of `decl` writes `this.<name>` on every path that
   * completes normally. Iterative where it walks nodes (the depth guard is
   * not yet in force for these), and nested functions are not entered. */
  function ctorDefinitelyWrites(decl: ts.ClassLikeDeclaration, name: string): boolean {
    const ctor = decl.members.find((m): m is ts.ConstructorDeclaration =>
      ts.isConstructorDeclaration(m) && m.body !== undefined);
    if (ctor?.body === undefined) return false;
    const exitsAbruptly = (root: ts.Node): boolean => {
      const stack: ts.Node[] = [root];
      while (stack.length > 0) {
        const n = stack.pop()!;
        if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) return true;
        if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) continue;
        ts.forEachChild(n, (c) => { stack.push(c); return undefined; });
      }
      return false;
    };
    const writes = (s: ts.Statement): boolean => {
      if (ts.isExpressionStatement(s)) {
        const e = s.expression;
        return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(e.left) && e.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          e.left.name.text === name;
      }
      if (ts.isBlock(s)) return seq(s.statements);
      if (ts.isIfStatement(s)) {
        return s.elseStatement !== undefined && writes(s.thenStatement) && writes(s.elseStatement);
      }
      return false;
    };
    const seq = (stmts: readonly ts.Statement[]): boolean => {
      for (const s of stmts) {
        if (writes(s)) return true;
        if (exitsAbruptly(s)) return false;
      }
      return false;
    };
    return seq(ctor.body.statements);
  }

  function cloneLayoutRefusal(L: Lowerer, info: ClassInfo): string | null {
    const def = info.def;
    if (info.decl === null || info.protoClass === true || info.builtinError === true ||
        info.builtinEmitter === true || info.builtinStream !== undefined || def.runtime === true) {
      return "a runtime-provided or prototype-synthesized class";
    }
    if (def.base !== undefined) return "a class with an 'extends' base (the base's fields are part of the layout)";
    if (def.genericOf !== undefined || def.abstract === true) return "a generic instantiation or an abstract class";
    if (info.captures !== undefined && info.captures.length > 0) return "a local class capturing enclosing bindings";
    if (info.hasPropsTable === true) return "a class with a runtime per-instance property table";
    if ((info.deferredInitFields?.size ?? 0) > 0 || (info.nullableFields?.size ?? 0) > 0) {
      return "deferred-init or pointer-nullable fields";
    }
    // A field the struct model marks absent-until-written is copied only when the
    // constructor writes it on every path (an if/else that assigns it in both
    // arms is present on every instance; one arm alone is not).
    for (const name of [...(info.collectedFields ?? []), ...(def.absentFields ?? [])]) {
      if (!ctorDefinitelyWrites(info.decl!, name)) {
        return `field '${name}' the constructor may not assign on every path (the property can be absent)`;
      }
    }
    if (new RegExp("\\bdelete\\s+this\\s*(\\.|\\[)").test(info.decl!.getText())) {
      return "a class that deletes an own property of this";
    }
    for (const f of def.fields) {
      if (f.name.startsWith("#") || f.name.startsWith("%")) return `hidden field '${f.name}'`;
    }
    for (const m of info.methods.keys()) {
      if (m.startsWith("#") || m.startsWith("get:#") || m.startsWith("set:#")) return "a #private member";
    }
    for (const [name, c] of L.classes) {
      if (c.def.base === def.name) return `a subclass '${name}' (the runtime class of a clone-source may be the subclass)`;
    }
    return null;
  }

  function lowerObjectCloneIdiom(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    // Only the two-argument form can be the idiom: Object.create(null) and
    // Object.create(proto) keep their own lowerings.
    if (call.arguments.length !== 2 || call.arguments.some((x) => ts.isSpreadElement(x))) return null;
    const [protoArg, descArg] = call.arguments as unknown as [ts.Expression, ts.Expression];
    return lowerCloneIdiomFrom(L, call, protoArg, descArg);
  }

  /** `Object.defineProperties(Object.create(getPrototypeOf(x)),
   * getOwnPropertyDescriptors(x))` — the clone spelled as two calls
   * (pg's utils.js cloneQueryConfig). It IS the two-argument
   * `Object.create(getPrototypeOf(x), getOwnPropertyDescriptors(x))`: ES
   * defines Object.create(P, D) as OrdinaryObjectCreate(P) followed by
   * ObjectDefineProperties(obj, D), and the one-argument create plus
   * defineProperties runs the same two steps in the same order, with the
   * same two argument evaluations (getPrototypeOf(x) first, then
   * getOwnPropertyDescriptors(x)). Anything else keeps the fence. */
  function lowerDefinePropsCloneIdiom(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    if (call.arguments.length !== 2 || call.arguments.some((x) => ts.isSpreadElement(x))) return null;
    let inner: ts.Expression = call.arguments[0]!;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (!ts.isCallExpression(inner) || inner.arguments.length !== 1 || ts.isSpreadElement(inner.arguments[0]!)) return null;
    const acc = inner.expression;
    if (!ts.isPropertyAccessExpression(acc) || acc.name.text !== "create" || !L.isStdlibGlobal(acc.expression, "Object")) {
      return null;
    }
    return lowerCloneIdiomFrom(L, call, inner.arguments[0]!, call.arguments[1]!);
  }

  function lowerCloneIdiomFrom(L: Lowerer, call: ts.CallExpression, protoArg: ts.Expression, descArg: ts.Expression): IrExpr | null {
    const unparen = (e: ts.Expression): ts.Expression => {
      let x = e;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      return x;
    };
    // Iterative on purpose: a deep property chain must not recurse ahead of
    // the compiler's depth guard.
    const pureSource = (e: ts.Expression): boolean => {
      let x = unparen(e);
      while (ts.isPropertyAccessExpression(x)) x = unparen(x.expression);
      return ts.isIdentifier(x) || x.kind === ts.SyntaxKind.ThisKeyword;
    };
    const objectStaticCall = (e: ts.Expression, name: string): ts.CallExpression | null => {
      if (!ts.isCallExpression(e) || e.arguments.length !== 1 || ts.isSpreadElement(e.arguments[0]!)) return null;
      const acc = e.expression;
      if (!ts.isPropertyAccessExpression(acc) || acc.name.text !== name) return null;
      return L.isStdlibGlobal(acc.expression, "Object") ? e : null;
    };
    const protoCall = objectStaticCall(unparen(protoArg), "getPrototypeOf");
    const descCall = objectStaticCall(unparen(descArg), "getOwnPropertyDescriptors");
    if (protoCall === null || descCall === null) return null;
    const src = unparen(protoCall.arguments[0]!);
    if (!pureSource(src) || src.getText() !== unparen(descCall.arguments[0]!).getText()) return null;
    // An untyped source (a dyn parameter or field) is cloned by the runtime,
    // which knows the run-time class of the value (dyn.cloneOwn). The result
    // must stay dyn: the caller's slot is untyped too.
    // (irTypeOf, not mapTypeOf: an untyped JS binding or a checker-`any` maps
    // to the checked-dynamic kind only through the dynFallbackType rule.)
    if (L.irTypeOf(src).kind === "dyn") {
      if (L.irTypeOf(call).kind !== "dyn") return null;
      const dynIr = L.lowerExpr(src);
      if (dynIr.type.kind !== "dyn") return null;
      return { kind: "libCall", fn: "dyn.cloneOwn", args: [dynIr], type: DYN, loc: locOf(call) };
    }
    // The static type decides: a value that might be a subclass instance, a
    // union, or a non-class object keeps the fence.
    const st = L.mapTypeOf(L.typeOf(src));
    if (st === null || st.kind !== "object") return null;
    const cn = st.className;
    const info = L.classes.get(cn);
    if (info === undefined || cloneLayoutRefusal(L, info) !== null) return null;
    // The checker types Object.create's result `any`, so the call's IR type
    // is the dyn box of the same class (boxing a class object is a
    // reference, never a copy). Any other expected type keeps the fence.
    const want = L.irTypeOf(call);
    const boxes = want.kind === "dyn" && L.dynConvertible(st) && canBoxClassIntoDyn(cn);
    if (!typeEquals(want, st) && !boxes) return null;
    const loc = locOf(call);
    const srcIr = L.lowerExpr(src);
    if (srcIr.type.kind !== "object" || srcIr.type.className !== cn) {
      L.noLowering("Object.create clone of a value that is not a plain class instance", call);
    }
    if (srcIr.kind !== "varRef" && srcIr.kind !== "fieldGet") {
      L.noLowering(
        "Object.create clone whose source is not a plain variable or field read",
        call,
        "bind the instance to a const first, then clone it",
      );
    }
    const srcT: IrType = { kind: "object", className: cn };
    const from = L.declareHiddenLocal("%cloneSrc", srcT);
    const into = L.declareHiddenLocal("%clone", srcT);
    const ref = (id: string): IrExpr => ({ kind: "varRef", localId: id, type: srcT, loc });
    const stmts: IrStmt[] = [
      { kind: "varDecl", localId: from.id, init: srcIr, loc },
      { kind: "varDecl", localId: into.id, init: { kind: "new", className: cn, args: [], type: srcT, allocOnly: true, loc }, loc },
    ];
    for (const f of info.def.fields) {
      stmts.push({
        kind: "fieldSet", obj: ref(into.id), className: cn, field: f.name,
        value: { kind: "fieldGet", obj: ref(from.id), className: cn, field: f.name, type: f.type, loc },
        loc,
      });
    }
    const clone: IrExpr = { kind: "seqExpr", stmts, result: ref(into.id), type: srcT, loc };
    return boxes && !typeEquals(want, st) ? { kind: "dynFrom", value: clone, type: DYN, loc } : clone;
  }

  function lowerObjectStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    // Proxy.revocable(target, handler): { proxy, revoke }.
    if (
      access.name.text === "revocable" && call.arguments.length === 2 &&
      !call.arguments.some(ts.isSpreadElement) && L.isStdlibGlobal(access.expression, "Proxy")
    ) {
      const rv = lowerProxyNew(L, call, locOf(call), "dyn.proxyRevocable");
      if (rv !== null) return rv;
    }
    // Reflect.ownKeys(o) is the own-NAMES walk (Object.getOwnPropertyNames)
    // over everything this lowering can hold: no symbol-keyed or
    // non-enumerable member exists outside it.
    // Reflect.get / set / has / deleteProperty over a checked-dynamic target
    // (a Proxy's trap body, an untyped object): the same operations the
    // property syntax performs, with the key as ToPropertyKey's string.
    if (
      L.isStdlibGlobal(access.expression, "Reflect") &&
      (access.name.text === "get" || access.name.text === "has" || access.name.text === "deleteProperty" || access.name.text === "set" ||
        access.name.text === "defineProperty") &&
      !call.arguments.some(ts.isSpreadElement)
    ) {
      const reflected = lowerReflectDynCall(L, call, access.name.text);
      if (reflected !== null) return reflected;
    }
    const reflectOwnKeys =
      access.name.text === "ownKeys" && call.arguments.length === 1 && L.isStdlibGlobal(access.expression, "Reflect");
    if (!reflectOwnKeys && !L.isStdlibGlobal(access.expression, "Object")) return null;
    const member = reflectOwnKeys ? "getOwnPropertyNames" : access.name.text;
    if (member === "getOwnPropertyDescriptor") {
      const desc = protoMethodDescriptorOf(L, call);
      if (desc !== null) return desc;
      const viaDyn = lowerGetOwnDescOverDyn(L, call);
      if (viaDyn !== null) return viaDyn;
    }
    // Layer 1 static fold: Object.getOwnPropertyNames(K.prototype) for a
    // program class K is its own-name list, a constant (see classPrototypeOwnNamesOf).
    if (member === "getOwnPropertyNames" && call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!)) {
      const protoNames = classPrototypeOwnNamesOf(L, call.arguments[0]!);
      if (protoNames !== null) {
        const ploc = locOf(call);
        return {
          kind: "arrayLit",
          elems: protoNames.map((k): IrExpr => ({ kind: "strLit", value: k, type: STRING, loc: ploc })),
          type: arrayOf(STRING),
          loc: ploc,
        };
      }
    }
    if (member === "defineProperties") {
      const cloned = lowerDefinePropsCloneIdiom(L, call);
      if (cloned) return cloned;
    }
    if (member === "defineProperty") {
      const slot = lowerDefinePropHiddenSlot(L, call);
      if (slot) return slot;
      const declared = lowerDefinePropDeclaredField(L, call);
      if (declared) return declared;
      const table = lowerDefinePropClassTable(L, call);
      if (table) return table;
      const dynDefine = lowerDefinePropDyn(L, call);
      if (dynDefine) return dynDefine;
      // A live export object's member definition (cjs-live-exports.ts): the bag takes the descriptor.
      const liveDefine = liveDefinePropOf(L, call, locOf(call));
      if (liveDefine) return liveDefine;
    }
    // Object.getPrototypeOf(v): the prototype VALUE of any value that boxes into the checked-dynamic tree. A null-prototype
    // dictionary answers null, an object with its own [[Prototype]] that object, a plain object Object.prototype, and each other
    // kind its intrinsic; null and undefined throw Node's TypeError (the runtime's scr_dyn_get_prototype_of).
    if (member === "getPrototypeOf" && !reflectOwnKeys && call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!)) {
      const pv = L.lowerExpr(call.arguments[0]!);
      // A program whose class family rebinds `constructor` (D.prototype.constructor = M): the prototype object this returns would answer D's own
      // class for `.constructor`. The direct `Object.getPrototypeOf(x).constructor` read is lowered as `x.constructor` before it gets here; any other use
      // of the prototype of such an instance (or of a value that could be one) is refused rather than answered wrong.
      if (L.ctorRebinds.size > 0) {
        const rinfo = pv.type.kind === "object" ? L.classes.get(pv.type.className) : undefined;
        if (pv.type.kind === "dyn" || (rinfo !== undefined && familyRebindsConstructor(L, rinfo))) {
          L.unsupported("SC1090", call, "Object.getPrototypeOf of an instance (or of a value that could be one) in a program that assigns another class to a class prototype's constructor: only the direct `Object.getPrototypeOf(x).constructor` read is modelled there");
        }
      }
      const pd: IrExpr | null =
        pv.type.kind === "dyn" ? pv
        : canConvertToDyn(pv.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)) ? L.coerceToExpected(pv, DYN)
        : null;
      if (pd !== null && pd.type.kind === "dyn") {
        return { kind: "libCall", fn: "dyn.getPrototypeOf", args: [pd], type: DYN, loc: locOf(call) };
      }
    }
    // Object.setPrototypeOf(o, proto): the [[Prototype]] link of a dynamic object (an ES5 constructor's `F.prototype`, an instance).
    // Both operands box into the dynamic tree; the result is `o` itself.
    if (member === "setPrototypeOf" && !reflectOwnKeys && call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
      const toDyn = (e: ts.Expression): IrExpr | null => {
        const v = L.lowerExpr(e);
        return v.type.kind === "dyn" ? v
          : canConvertToDyn(v.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)) ? L.coerceToExpected(v, DYN)
          : null;
      };
      // The link lives on a plain dynamic OBJECT only. Every receiver whose run-time kind cannot be shown to be a plain object (or a
      // primitive, which is returned unchanged) is refused here, exactly as on main: a dyn of unknown kind could be an array, a
      // function, a Map, a Buffer or a handle, whose prototype link nothing holds, so the call would throw at run time. What is
      // shown: a `F.prototype` read off a function value, an Object.create / Object(x) result, a JS object literal, a primitive,
      // null / undefined (the TypeError is Node's own).
      const recvLowered = L.lowerExpr(call.arguments[0]!);
      const rk = recvLowered.type.kind;
      const isPrototypeRead = (e: IrExpr): boolean => {
        if (e.kind !== "dynKeyGet" || e.key.kind !== "strLit" || e.key.value !== "prototype") return false;
        const v = e.value;
        return v.kind === "dynFrom" && v.value.type.kind === "func";
      };
      const plainObjectLibCalls = new Set(["dyn.objCreateProto", "dyn.objCreateDescs", "dyn.objCreateNullDescs", "dyn.toObject", "dyn.objectPrototype", "dyn.primPrototype"]);
      // A `const` binding initialised by an object literal, an Object.create(...) call or `new F()` of a function declaration holds a
      // plain dynamic object for its whole life (const: never rebound), whatever static type the checker gave the binding.
      const constHoldsPlainObject = (e: ts.Expression, depth = 0): boolean => {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (!ts.isIdentifier(e) || depth > 2) return false;
        const sym = L.checker.getSymbolAtLocation(e);
        const decls = sym ? L.checker.declarationsOf(sym) : [];
        const decl = decls.length === 1 ? decls[0]! : undefined;
        if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return false;
        if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return false;
        let init: ts.Expression = decl.initializer;
        while (ts.isParenthesizedExpression(init)) init = init.expression;
        if (ts.isObjectLiteralExpression(init)) return true;
        if (ts.isIdentifier(init)) return constHoldsPlainObject(init, depth + 1);
        if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "create" &&
            ts.isIdentifier(init.expression.expression) && L.isStdlibGlobal(init.expression.expression, "Object")) return true;
        if (ts.isNewExpression(init) && ts.isIdentifier(init.expression)) {
          const csym = L.checker.getSymbolAtLocation(init.expression);
          const cdecls = csym ? L.checker.declarationsOf(csym) : [];
          const ctor = cdecls.length === 1 ? cdecls[0]! : undefined;
          return ctor !== undefined && ts.isFunctionDeclaration(ctor) && isJsSourceFile(ctor.getSourceFile());
        }
        return false;
      };
      const shownObject =
        constHoldsPlainObject(call.arguments[0]!) ||
        rk === "f64" || rk === "string" || rk === "bool" || rk === "nullT" || rk === "undefinedT" ||
        (rk === "record" && isJsSourceFile(call.getSourceFile())) ||
        (recvLowered.kind === "libCall" && plainObjectLibCalls.has(recvLowered.fn)) ||
        (isPrototypeRead(recvLowered) && !programAssignsNonPlainPrototype(L));
      if (!shownObject) {
        L.unsupported(
          "SC1090",
          call.arguments[0]!,
          `Object.setPrototypeOf over a receiver that is not shown to be a plain object (the [[Prototype]] link is held by plain dynamic objects only; an array, function, Map, Buffer, handle or class instance would have nowhere to keep it. Pass a 'F.prototype' that the program only ever assigns plain objects, an Object.create result or an object literal)`,
        );
      }
      const ov: IrExpr | null = recvLowered.type.kind === "dyn" ? recvLowered : L.coerceToExpected(recvLowered, DYN);
      const pv2 = toDyn(call.arguments[1]!);
      if (ov !== null && pv2 !== null && ov.type.kind === "dyn" && pv2.type.kind === "dyn") {
        return { kind: "libCall", fn: "dyn.setPrototypeOf", args: [ov, pv2], type: DYN, loc: locOf(call) };
      }
    }
    // Object.is — the spec's SameValue over the static kinds. Number
    // pairs take the runtime SameValue (NaN equals NaN, +0 differs from
    // -0 — the two divergences from ===); every other supported pair
    // rides exactly the strict-equality machinery, whose answers
    // SameValue shares: strings by bytes, bools by value, unit literals
    // by tag, unions per arm (a number arm's payload compare upgrades to
    // SameValue via unionEq's flag), and the reference kinds by pointer
    // identity. Statically DISJOINT kind pairs answer the constant false
    // with the operands still evaluated (tsc admits any pair — Object.is
    // is (any, any) — and JS evaluates the arguments either way).
    // dyn/jsval operands keep strict equality's stance: validate first.
    if (member === "is") {
      if (call.arguments.length !== 2 || call.arguments.some((a) => ts.isSpreadElement(a))) {
        L.noLowering(
          `Object.is with ${call.arguments.length} arguments`,
          call,
          "exactly two arguments are the lowered form (JS treats a missing one as undefined — pass it explicitly)",
        );
      }
      const loc = locOf(call);
      const leftNode = call.arguments[0]!;
      const rightNode = call.arguments[1]!;
      const left = L.lowerExpr(leftNode);
      const right = L.lowerExpr(rightNode);
      const lk = left.type.kind;
      const rk = right.type.kind;
      if (lk === "f64" && rk === "f64") {
        return { kind: "libCall", fn: "num.sameValue", args: [left, right], type: BOOL, loc };
      }
      if (left.type.kind === "string" && right.type.kind === "string") {
        return { kind: "strEq", negated: false, left, right, type: BOOL, loc };
      }
      if (lk === "bool" && rk === "bool") {
        return { kind: "bin", op: "===", left, right, type: BOOL, loc };
      }
      // A dyn operand (unknown/any) is SameValue over the checked-dynamic
      // box: a unit literal is the kind test (dynTest, as === lowers it), and
      // any other pair whose kinds have an exact dyn box rides the runtime's
      // dyn SameValue (dynScalarEq's sameValue arm: NaN equals NaN, +0 differs
      // from -0, every other kind answers === already). jsval (the embedded
      // engine's values) and the kinds sameValueDynOperand refuses keep the
      // validate-first fence below.
      if ((lk === "dyn" || rk === "dyn") && lk !== "jsval" && rk !== "jsval") {
        if (left.kind === "unitLit" && right.type.kind === "dyn") {
          return { kind: "dynTest", test: left.unit, value: right, type: BOOL, loc };
        }
        if (right.kind === "unitLit" && left.type.kind === "dyn") {
          return { kind: "dynTest", test: right.unit, value: left, type: BOOL, loc };
        }
        const dynL = sameValueDynOperand(L, left);
        const dynR = sameValueDynOperand(L, right);
        if (dynL && dynR) {
          return { kind: "dynScalarEq", left: dynL, right: dynR, sameValue: true, type: BOOL, loc };
        }
      }
      const unitTest = L.lowerUnitComparison(left, right, false, loc);
      if (unitTest) return unitTest;
      if (lk === "dyn" || rk === "dyn" || lk === "jsval" || rk === "jsval") {
        L.noLowering(
          "Object.is over a dynamic operand",
          call,
          "validate/narrow the value first (strict equality's rule) — SameValue only differs from === on numbers (NaN, ±0)",
        );
      }
      if (left.type.kind === "union" || right.type.kind === "union") {
        const ut = left.type.kind === "union" ? left.type : (right.type as IrType & { kind: "union" });
        const bothUnion = left.type.kind === "union" && right.type.kind === "union";
        const sameUnion = bothUnion && typeEquals(left.type, right.type);
        if ((sameUnion || !bothUnion) && L.eqComparableUnion(ut.unionId)) {
          const plain = left.type.kind === "union" ? right : left;
          const arms = L.unions.get(ut.unionId)?.arms ?? [];
          // The plain side wraps into the union exactly like === when the
          // union holds its type; a plain PRIMITIVE the union has no arm
          // for is the disjoint constant false (coercing it would strand).
          if (bothUnion || arms.some((a) => typeEquals(a, plain.type))) {
            const sameValue = arms.some((a) => a.kind === "f64");
            return {
              kind: "unionEq",
              unionId: ut.unionId,
              negated: false,
              sameValue,
              left: L.coerceInto(leftNode, left, ut),
              right: L.coerceInto(rightNode, right, ut),
              type: BOOL,
              loc,
            };
          }
          if (
            plain.type.kind === "f64" || plain.type.kind === "string" ||
            plain.type.kind === "bool" || isUnitType(plain.type)
          ) {
            return objectIsDisjointFalse(left, right, loc);
          }
        }
        L.noLowering(
          "Object.is over these union operands",
          call,
          `union-typed comparisons need one comparable shape (${NARROW_FIRST})`,
        );
      }
      // Reference kinds: pointer identity — exactly strict equality
      // (hierarchy-related classes widen the derived side first).
      let idLeft = left;
      let idRight = right;
      if (left.type.kind === "object" && right.type.kind === "object") {
        if (L.isSubclassOf(left.type.className, right.type.className)) {
          idLeft = L.upcastTo(left, right.type.className);
        } else if (L.isSubclassOf(right.type.className, left.type.className)) {
          idRight = L.upcastTo(right, left.type.className);
        }
      }
      if (
        (idLeft.type.kind === "func" && idRight.type.kind === "func") ||
        (idLeft.type.kind === "classval" && idRight.type.kind === "classval")
      ) {
        return { kind: "bin", op: "===", left: idLeft, right: idRight, type: BOOL, loc };
      }
      if (
        (idLeft.type.kind === "array" || idLeft.type.kind === "map" ||
          idLeft.type.kind === "set" || idLeft.type.kind === "object" ||
          idLeft.type.kind === "record" || idLeft.type.kind === "symbol" ||
          idLeft.type.kind === "bytes" || idLeft.type.kind === "promise") &&
        typeEquals(idLeft.type, idRight.type)
      ) {
        return { kind: "bin", op: "===", left: idLeft, right: idRight, type: BOOL, loc };
      }
      // Statically disjoint pairs with a primitive/unit side: SameValue
      // never crosses kinds, so the answer is the constant false.
      const disjoint = new Set(["f64", "string", "bool", "undefinedT", "nullT"]);
      if (lk !== rk && (disjoint.has(lk) || disjoint.has(rk))) {
        return objectIsDisjointFalse(left, right, loc);
      }
      L.noLowering(
        `Object.is over '${L.fmt(left.type)}' and '${L.fmt(right.type)}' operands`,
        call,
        "the operands must share one comparable kind (numbers, strings, booleans, units, one union shape, or one reference type)",
      );
    }
    // Object.create — the null-prototype DICTIONARY (`Object.create(null)`
    // then keyed assignment, the memo-table idiom prettier's index/
    // group-mode maps spell) and, under --dynamic, the engine's own
    // Object.create for engine-held prototypes. Everything else is a
    // NAMED fence: the compiled representations have no prototype chain,
    // and the own-copy stand-in would answer WRONG observably — Node's
    // Object.keys/inspect/JSON of the created object list NO own keys,
    // and mutating the prototype afterwards is visible through the
    // created object (live delegation), which no copy can honor.
    if (member === "create") {
      if (call.arguments.some((a) => ts.isSpreadElement(a))) {
        L.noLowering("Object.create with spread arguments", call);
      }
      if (call.arguments.length !== 1 && call.arguments.length !== 2) {
        L.noLowering(`Object.create with ${call.arguments.length} arguments`, call);
      }
      const loc = locOf(call);
      // The clone idiom (see lowerObjectCloneIdiom) lowers to a same-class
      // shallow copy; anything it declines falls through to the fences below.
      if (!L.dynamic) {
        const cloned = lowerObjectCloneIdiom(L, call);
        if (cloned !== null) return cloned;
      }
      let protoNode: ts.Expression = call.arguments[0]!;
      while (ts.isParenthesizedExpression(protoNode)) protoNode = protoNode.expression;
      const nullProto = protoNode.kind === ts.SyntaxKind.NullKeyword;
      // `Object.create(proto, descriptors)` IS `Object.create(proto)`
      // followed by ObjectDefineProperties — that is the spec's own
      // definition of the two-argument form, so it lowers to one call
      // that does both in that order (Node evaluates BOTH arguments
      // before creating anything, which a nested pair of libCalls would
      // not reproduce when the prototype is the invalid one).
      //
      // The descriptors are installed by the SAME exact-or-loud
      // installer `Object.defineProperty` uses: a fresh object's own-key
      // set is precisely what `Object.keys` of the result reports, so
      // the plural form's grandfathered "flags are ignored" arm would
      // answer that set wrongly on the one object the caller is defining
      // from scratch. `enumerable: false` became representable when the
      // OBJ node's non-enumerable table grew a DATA shape beside its
      // accessor one — which is what makes the exact answer available.
      //
      // This is protobufjs's `util.newError`:
      //
      //   CustomError.prototype = Object.create(Error.prototype, {
      //     constructor: { value: CustomError, writable: true,
      //                    enumerable: false, configurable: true },
      //     name:        { get: () => name, set: undefined,
      //                    enumerable: false, configurable: true },
      //     toString:    { value: function () { … }, writable: true,
      //                    enumerable: false, configurable: true } });
      //
      // — two non-enumerable data descriptors and a getter-only
      // accessor, none of which a plain own member can stand in for.
      const descsNode = call.arguments.length === 2 ? call.arguments[1]! : null;
      if (L.dynamic && descsNode !== null) {
        // The engine's own Object.create would answer this exactly, but
        // the descriptor map has to cross the boundary as a DEEP COPY
        // and a descriptor carries FUNCTIONS (get/set/value) whose
        // identity and closure the copy cannot preserve. Named fence.
        L.noLowering(
          "Object.create with a properties-descriptor argument under --dynamic",
          call,
          "the descriptor map carries getter/setter functions, which the engine boundary's deep copy cannot carry across; build the object statically, or assign the properties after creating it",
        );
      }
      if (L.dynamic) {
        // The checker types the result `any` — an ENGINE value under
        // --dynamic — and the engine's own Object.create answers with
        // REAL prototype semantics: reads delegate LIVE, writes shadow,
        // and inspect renders Node's exact shapes ("[Object: null
        // prototype]" included). null and engine-held (jsval) prototypes
        // route; checked-dynamic (dyn) prototypes keep the named fence —
        // their marshal into the engine is a DEEP COPY, so a later
        // prototype mutation would be invisible through the created
        // object where Node delegates live.
        const objectGlobal = (): IrExpr => ({ kind: "jsOp", op: "globalGet", name: "Object", args: [], type: JSVAL, loc });
        if (nullProto) {
          const nullIn: IrExpr = { kind: "jsOp", op: "nullLit", args: [], type: JSVAL, loc };
          return { kind: "jsOp", op: "callMethod", name: "create", args: [objectGlobal(), nullIn], type: JSVAL, loc };
        }
        const proto = L.lowerExpr(protoNode);
        if (proto.type.kind === "jsval") {
          return { kind: "jsOp", op: "callMethod", name: "create", args: [objectGlobal(), proto], type: JSVAL, loc };
        }
        L.noLowering(
          `Object.create over '${L.fmt(proto.type)}' prototypes`,
          call,
          "prototype reads delegate LIVE in Node (mutating the prototype shows through the created object), which the boundary's deep copy cannot honor — only null and engine-held ('any') prototypes lower",
        );
      }
      // Both arguments lower in Node's evaluation ORDER — prototype
      // first, descriptors second — so a program with two problems is
      // told about the one it would have hit first.
      const proto = nullProto ? null : L.lowerExpr(protoNode);
      if (proto !== null && proto.type.kind !== "dyn") {
        // A checked-dynamic prototype has somewhere to be linked: an
        // OBJ's [[Prototype]] is a real link the keyed read walks, so the
        // three observations this fence names as impossible — no own keys
        // on the created object, LIVE delegation through it, and a write
        // that shadows rather than mutating — all hold by construction
        // rather than by copy. A STATIC value has no such link.
        //
        // The dyn spelling is INHERITANCE in every pre-class program
        // (`Child.prototype = Object.create(Parent.prototype)`), and
        // until it lowered, a chain was at most one link deep and
        // `instanceof`'s walk had nothing to walk.
        L.noLowering(
          `Object.create over '${L.fmt(proto.type)}' prototypes`,
          call,
          "a STATIC value has no dyn prototype link to be given (the checked-dynamic tree's objects do — pass a dyn prototype, or null)",
        );
      }
      // The descriptor map is a checked-dynamic value: the runtime reads
      // it key by key, and its members' `get`/`set`/`value` functions box
      // into the dyn tree the way `Object.defineProperty`'s third
      // argument already does. Marking it (and the descriptor objects
      // inside it) keeps the LIBRARY's contextual type out of the
      // builder — see Lowerer.dynObjectLiterals for why that context is
      // actively wrong here. A map that will not lower as a dyn keeps the
      // fence rather than being half-installed.
      let descs: IrExpr | null = null;
      if (descsNode !== null) {
        markDescriptorMapLiterals(L, descsNode, 1);
        descs = L.lowerExprExpecting(descsNode, DYN);
        if (descs.type.kind !== "dyn") {
          L.noLowering(
            `Object.create with a '${L.fmt(descs.type)}' properties-descriptor argument`,
            call,
            "the descriptor map must be a checked-dynamic object (an object literal of { value } / { get, set } descriptors is one)",
          );
        }
      }
      if (nullProto) {
        if (descs !== null) {
          return { kind: "libCall", fn: "dyn.objCreateNullDescs", args: [descs], type: DYN, loc };
        }
        return { kind: "libCall", fn: "dyn.objCreateNullProto", args: [], type: DYN, loc };
      }
      if (descs !== null) {
        return { kind: "libCall", fn: "dyn.objCreateDescs", args: [proto!, descs], type: DYN, loc };
      }
      return { kind: "libCall", fn: "dyn.objCreateProto", args: [proto!], type: DYN, loc };
    }
    // `Object.assign(fn, { props })` whose RESULT type maps to the hybrid
    // (function-with-properties) record: the chalk-shape CONSTRUCTOR.
    if (member === "assign") {
      // `Object.assign(u as Record<string, unknown>, src)` — an asserted
      // checked-dynamic TARGET.  Object.assign's whole contract is that it
      // MUTATES the target and returns it; recovering a static record first
      // mutates a fresh struct and returns that, so the object the program
      // still names never sees the source's keys and nothing says so.
      // Claimed before every static shape path below — the index-signature
      // walk in particular matches `Record<string, unknown>` exactly and
      // would take this call.  dynAssertionReceiver's comment carries the
      // argument; `dyn.assign` copies the members in place and keeps
      // `scr_dyn_static_copy_refuse`'s loud arm for a marked copy.
      if (call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
        const tAsserted = dynAssertionReceiver(L, call.arguments[0]!);
        if (tAsserted !== null) {
          const loc = locOf(call);
          const source = L.coerceToExpected(L.lowerExpr(call.arguments[1]!), DYN);
          if (source.type.kind !== "dyn") {
            L.unsupported(
              "SC1101",
              call.arguments[1]!,
              `merging '${L.fmt(source.type)}' values into an asserted 'unknown' target (the source cannot convert into the checked-dynamic tree)`,
            );
          }
          return { kind: "libCall", fn: "dyn.assign", args: [tAsserted, source], type: DYN, loc };
        }
      }
      const hybrid = lowerObjectAssignHybrid(L, call);
      if (hybrid) return hybrid;
      // `Object.assign({}, lit)` — an EMPTY fresh-literal target and one
      // object-literal source: the result is a fresh object carrying
      // exactly the source literal's properties, which IS the source
      // literal evaluated (both fresh, no alias can tell them apart).
      // Everything else keeps the spread hint (stdlibMemberFence).
      if (call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
        let target: ts.Expression = call.arguments[0]!;
        while (ts.isParenthesizedExpression(target)) target = target.expression;
        let source: ts.Expression = call.arguments[1]!;
        while (ts.isParenthesizedExpression(source)) source = source.expression;
        if (
          ts.isObjectLiteralExpression(target) && target.properties.length === 0 &&
          ts.isObjectLiteralExpression(source)
        ) {
          return L.lowerExpr(source);
        }
      }
      // `Object.assign(target, ...sources)` into an INDEX-SIGNATURE record
      // (the init-config merge pattern): the keyed-write walk over each
      // source, returning the target — lower-containers owns the matrix.
      const merged = lowerObjectAssignIndexShape(L, call);
      if (merged) return merged;
      // `Object.assign(target, source)` over signature-free RECORDS whose
      // source fields all land on same-named, same-typed target fields
      // (the mockable-clock restore: `Object.assign(mocked,
      // implementations)` over one shape): the per-field copy helper,
      // returning the TARGET — JS's aliasing, the target mutates in
      // place. Undefined-armed source fields copy behind the
      // not-undefined guard (an omitted optional field holds the
      // undefined arm and must not erase the target's value — Node
      // copies own keys only; an EXPLICIT `k: undefined` source diverges,
      // the explicit-undefined-is-absent stance). Everything else keeps
      // the spread hint.
      if (call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
        const tProbe = probeLower(L, call.arguments[0]!);
        const sProbe = probeLower(L, call.arguments[1]!);
        // CHECKED-DYNAMIC target and source (the JS file-scope
        // object-literal identity story): the runtime dyn copy — own
        // members of the source land on the target, which returns.
        if (tProbe?.type.kind === "dyn") {
          const loc = locOf(call);
          const target = L.lowerExpr(call.arguments[0]!);
          const source = L.coerceToExpected(L.lowerExpr(call.arguments[1]!), DYN);
          if (target.type.kind === "dyn" && source.type.kind === "dyn") {
            return { kind: "libCall", fn: "dyn.assign", args: [target, source], type: DYN, loc };
          }
        }
        if (tProbe?.type.kind === "record" && sProbe?.type.kind === "record") {
          const tShape = L.shapes.get(tProbe.type.shapeId);
          const sShape = L.shapes.get(sProbe.type.shapeId);
          const ok =
            tShape && sShape &&
            !tShape.tuple && !sShape.tuple &&
            !tShape.indexValue && !sShape.indexValue &&
            !shapeHasAccessorSlots(tShape) && !shapeHasAccessorSlots(sShape) &&
            sShape.fields.every((sf) => {
              const tf = tShape.fields.find((x) => x.name === sf.name);
              return tf !== undefined && typeEquals(tf.type, sf.type);
            });
          if (ok) {
            const loc = locOf(call);
            const target = L.lowerExpr(call.arguments[0]!);
            const source = L.lowerExpr(call.arguments[1]!);
            if (target.type.kind === "record" && source.type.kind === "record") {
              const helper = recordAssignHelper(L, target.type.shapeId, source.type.shapeId, loc);
              return { kind: "call", callee: helper, args: [target, source], type: target.type, loc };
            }
          }
        }
      }
      // `Object.assign(target, ...sources)` over a CHECKED-DYNAMIC target
      // — the n-ary/spread form (`Object.assign({}, ...plugins.map(p =>
      // p.options), coreOptions)`, support.js's option-table merge). The
      // sources pack into one fresh dyn array FIRST — plain sources
      // retain in, spread sources flatten through the spread-call walk
      // (V8's exact TypeError texts, the source spelling carried for the
      // nullish form) — so every source evaluates and flattens before any
      // copying (JS's ArgumentListEvaluation: a throwing spread leaves
      // the target untouched), then one runtime walk copies each source's
      // own enumerable keys left to right and answers the TARGET
      // (identity, like JS). Each source must enter the dyn world (dyn
      // already, or dynFrom's JSON-safe conversion — a STATIC array
      // spread copies in at the boundary, the documented aliasing
      // stance); anything else keeps the fence. Targets: dyn values, a
      // FRESH object-literal target (`Object.assign({}, ...)` — no alias
      // exists, so building it as a dyn object instead of a record is
      // unobservable), or a nullish unit (Node's ToObject TypeError
      // throws at the call, catchably); aliased record targets keep the
      // fence — their identity could not survive the conversion.
      if (call.arguments.length >= 1 && !ts.isSpreadElement(call.arguments[0]!)) {
        let targetNode: ts.Expression = call.arguments[0]!;
        while (ts.isParenthesizedExpression(targetNode)) targetNode = targetNode.expression;
        const freshLiteralTarget = ts.isObjectLiteralExpression(targetNode);
        const tProbe = freshLiteralTarget ? null : probeLower(L, call.arguments[0]!);
        const tKind = tProbe?.type.kind;
        if (freshLiteralTarget || tKind === "dyn" || tKind === "nullT" || tKind === "undefinedT") {
          const loc = locOf(call);
          const target = L.lowerExprExpecting(call.arguments[0]!, DYN);
          if (target.type.kind === "dyn") {
            const t = L.declareHiddenLocal("%oat", DYN);
            const p = L.declareHiddenLocal("%oap", DYN);
            const tRef = (): IrExpr => ({ kind: "varRef", localId: t.id, type: DYN, loc });
            const pRef = (): IrExpr => ({ kind: "varRef", localId: p.id, type: DYN, loc });
            const stmts: IrStmt[] = [
              { kind: "varDecl", localId: t.id, init: target, loc },
              { kind: "varDecl", localId: p.id, init: { kind: "dynArrLit", elems: [], type: DYN, loc }, loc },
            ];
            // V8 spells the optimized apply-path texts (the expression
            // named for a nullish source) only when the spread is the
            // SINGLE LAST argument; every other spread position drives
            // the real iterator protocol, whose failure describes the
            // value — the two runtime variants, picked here by position.
            const sources = call.arguments.slice(1);
            const spreadCount = sources.filter((a) => ts.isSpreadElement(a)).length;
            let ok = true;
            for (let i = 0; i < sources.length; i++) {
              const argNode = sources[i]!;
              const spread = ts.isSpreadElement(argNode);
              const srcNode = spread ? argNode.expression : argNode;
              // A CLASS INSTANCE source copies NOTHING here, and used to do it
              // in SILENCE. The dyn box a class widens into (SCR_DYN_OBJINST)
              // carries the class's identity — name, preorder interval, RC
              // pair — and no field table, so the runtime's own-enumerable-key
              // walk finds nothing to copy where Node copies every declared
              // field. With a target that declares fewer fields the read-back
              // dyn-check catches it ("expected number at $.x, got undefined"),
              // but the `Object.assign(defaults, overrides)` idiom hands the
              // walk a target that already holds a same-typed value for every
              // name, and then the check passes and the program keeps the
              // DEFAULTS: measured against Node v25.9.0, `Object.assign({ x: 0 },
              // c)` for `const c: I = new C()` answered 0 where Node answers 1,
              // on both backends. A silent wrong value is the one thing this
              // compiler may not emit, so the source fences until the
              // descriptor can enumerate.
              const rawSrc = L.lowerExpr(srcNode);
              if (rawSrc.type.kind === "object") {
                L.unsupported(
                  "SC1090",
                  srcNode,
                  `Object.assign from a class instance ('${L.fmt(rawSrc.type)}') `
                    + `(the copy walks own enumerable keys and the class box carries no`
                    + ` field table — assign the fields explicitly)`,
                );
              }
              const src = L.coerceToExpected(rawSrc, DYN);
              if (src.type.kind !== "dyn") {
                ok = false;
                break;
              }
              const argLoc = locOf(argNode);
              const optimized = spreadCount === 1 && i === sources.length - 1;
              stmts.push({
                kind: "exprStmt",
                expr: spread
                  ? optimized
                    ? {
                        kind: "libCall",
                        fn: "dyn.packPushSpread",
                        args: [pRef(), src, { kind: "strLit", value: srcNode.getText(), type: STRING, loc: argLoc }],
                        type: VOID,
                        loc: argLoc,
                      }
                    : { kind: "libCall", fn: "dyn.packPushSpreadIter", args: [pRef(), src], type: VOID, loc: argLoc }
                  : { kind: "libCall", fn: "dyn.packPush", args: [pRef(), src], type: VOID, loc: argLoc },
                loc: argLoc,
              });
            }
            if (ok) {
              return {
                kind: "seqExpr",
                stmts,
                result: { kind: "libCall", fn: "dyn.assignAll", args: [tRef(), pRef()], type: DYN, loc },
                type: DYN,
                loc,
              };
            }
          }
        }
      }
      return null;
    }
    // Object.defineProperties over a CHECKED-DYNAMIC target (test/common's
    // _mustCallInner copying name/length onto the mustCall wrapper): the
    // runtime turns each descriptor's `value` into a plain own property on
    // the dyn node (OBJ members; FUNC nodes carry an own-property table) —
    // flags accepted and ignored, accessors throw loudly (SEMANTICS.md).
    // The result is the target, like JS. Typed targets keep the fence:
    // static shapes have no property table to extend.
    if (member === "defineProperties" && call.arguments.length === 2 &&
        !call.arguments.some((a) => ts.isSpreadElement(a))) {
      let target = probeLower(L, call.arguments[0]!);
      // A FUNCTION-typed target boxes through the dyn boundary: the
      // property table lives on the CLOSURE (shared by every box of this
      // function value), so defining through a fresh box sticks — the
      // wrapper returned later reads the same table.
      if (
        target && target.type.kind === "func" &&
        canBoxFuncIntoDyn(target.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
      ) {
        target = { kind: "dynFrom", value: target, type: DYN, loc: locOf(call.arguments[0]!) };
      }
      if (target?.type.kind === "dyn") {
        const descs = L.lowerExprExpecting(call.arguments[1]!, DYN);
        if (descs.type.kind === "dyn") {
          return { kind: "libCall", fn: "dyn.defineProps", args: [target, descs], type: DYN, loc: locOf(call) };
        }
      }
      return null;
    }
    // Object.freeze: on a FRESH literal (object or array) the result IS
    // the argument — no alias exists, so the frozen bit is unobservable
    // (writes through the Readonly<T> result are compile errors, and no
    // other reference can write). Primitives pass through per ES2015.
    // Aliased objects keep a fence: a later write through the original
    // reference would need the runtime frozen bit (strict mode throws).
    // Object.isFrozen / Object.isSealed over a typed array answer the frozen bit (the runtime has no seal-without-freeze, so a sealed array IS a frozen one);
    // over a primitive they answer true (ES2015).
    if ((member === "isFrozen" || member === "isSealed" || member === "isExtensible") && call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!)) {
      const probedArg = probeLower(L, call.arguments[0]!);
      // A checked-dynamic value answers by its kind (a module namespace is sealed, not frozen, not extensible; a primitive is frozen and sealed).
      if (probedArg !== null && probedArg.type.kind === "dyn") {
        const subject = L.lowerExpr(call.arguments[0]!);
        const which = member === "isFrozen" ? 0 : member === "isSealed" ? 1 : 2;
        return { kind: "libCall", fn: "dyn.integrity", args: [subject, { kind: "numLit", value: which, type: F64, loc: locOf(call) }], type: BOOL, loc: locOf(call) };
      }
      if (member !== "isExtensible" && probedArg !== null && (probedArg.type.kind === "array" || probedArg.type.kind === "string" || probedArg.type.kind === "f64" || probedArg.type.kind === "bool" || probedArg.type.kind === "symbol" || isUnitType(probedArg.type))) {
        const subject = L.lowerExpr(call.arguments[0]!);
        if (subject.type.kind === "array") return { kind: "libCall", fn: "arr.isFrozen", args: [subject], type: BOOL, loc: locOf(call) };
        return { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: subject, loc: locOf(call) }], result: { kind: "boolLit", value: true, type: BOOL, loc: locOf(call) }, type: BOOL, loc: locOf(call) };
      }
    }
    if (member === "freeze") {
      if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) {
        L.noLowering(`Object.freeze with ${call.arguments.length} arguments`, call);
      }
      const argNode = call.arguments[0]!;
      let inner: ts.Expression = argNode;
      while (
        ts.isParenthesizedExpression(inner) ||
        ts.isAsExpression(inner) ||
        ts.isSatisfiesExpression(inner) ||
        ts.isTypeAssertion(inner)
      ) {
        inner = inner.expression;
      }
      const isLiteral = ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner);
      // Freeze is IDENTITY over a literal, so the literal belongs to the
      // slot the CALL flows into -- but the generic signature swallows
      // that: `const t: readonly string[] = Object.freeze([])` types the
      // argument through T, leaving an empty literal with no element
      // information (never[], which represents as number[] and then does
      // not flow into string[]). Build it at the call's contextual type
      // instead, which is the slot's.
      const ctxTs = isLiteral ? L.checker.getContextualType(call) : undefined;
      const ctxIr = ctxTs !== undefined ? L.mapTypeOf(ctxTs) : null;
      const value = isLiteral && ctxIr !== null
        ? L.lowerExprExpecting(argNode, ctxIr)
        : L.lowerExpr(argNode);
      // A TYPED ARRAY (literal or aliased) takes the real frozen bit: the program's mutations of arrays of this type are guarded
      // (Lowerer.frozenArrayRewrite), so a write through any alias throws or is ignored exactly as Node does.
      if (value.type.kind === "array") {
        // A CONSTANT freeze (the array literal or a fresh array call sits in the freeze call itself) leaves no mutable reference: only a type escape
        // (readonlyArrayEscapeRisk) could mutate it, so such types are guarded only in a program that has one. Freezing a NAME keeps its original alias.
        const constant = ts.isArrayLiteralExpression(inner) || (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && FRESH_ARRAY_METHODS.has(inner.expression.name.text));
        const bucket = constant ? L.constFrozenArrayTypes : L.frozenArrayTypes;
        if (!bucket.some((t) => typeEquals(t, value.type))) bucket.push(value.type);
        return { kind: "libCall", fn: "arr.freeze", args: [value], type: value.type, loc: locOf(call) };
      }
      if (isLiteral) {
        return value; // fresh — freeze is identity here, honestly
      }
      // A stdlib CONSTRUCTION is fresh for the same reason a literal is:
      // the allocation is this expression's, so nothing else can hold a
      // reference to write through. (Stdlib only — a user constructor may
      // `return` an object that already existed.)
      if (ts.isNewExpression(inner) && ts.isIdentifier(inner.expression)) {
        const ctorSym = L.resolveValueSymbol(inner.expression);
        if (ctorSym && L.isStdlibSymbol(ctorSym)) return value;
      }
      if (
        value.type.kind === "string" || value.type.kind === "f64" ||
        value.type.kind === "bool" || value.type.kind === "symbol" ||
        isUnitType(value.type)
      ) {
        return value; // ES2015: freeze of a primitive is the primitive
      }
      // A BUILDER binding: a file-scope const filled by preceding
      // top-level statements and handed to freeze, with no other use. No
      // reference to it exists after this call and none of the earlier
      // ones let it escape, so nothing can write through it later and the
      // frozen bit is as unobservable as it is over a fresh literal --
      // which is the rule this fence already grants.
      if (ts.isIdentifier(inner) && freezeBuilderBinding(L, inner, call)) {
        return value;
      }
      // A FRESH LOCAL: the same theorem as the literal arm above, over a
      // value this function allocated a few statements earlier instead of
      // in the argument position. `const unique: string[] = []` filled by
      // a loop and handed to freeze is the accumulate-then-publish idiom;
      // nothing else holds the array when the freeze runs, so its frozen
      // bit is exactly as unobservable as a literal's.
      // A const binding holding a FRESH dyn ARRAY (`const fields = guarded.map(...)`): the dyn array's own frozen flag makes the freeze exact wherever the binding
      // is used afterwards (every dyn array write path consults the flag), and the initializer proves the runtime value is an array.
      if (ts.isIdentifier(inner) && value.type.kind === "dyn" && freshArrayCallBinding(L, inner)) {
        L.dynArrayFrozen = true;
        return { kind: "libCall", fn: "dyn.freezeArr", args: [value], type: DYN, loc: locOf(call) };
      }
      if (ts.isIdentifier(inner) && freezeFreshLocal(L, inner, call)) {
        return value;
      }
      L.noLowering(
        "Object.freeze of a possibly-aliased value",
        call,
        "freeze of a FRESH object/array literal (and of primitives) compiles — frozen-ness is unobservable there; an aliased target's later writes would need the runtime frozen bit",
      );
    }
    // `Object.hasOwn(r, k)` over a RECORD receiver: a record's own-key set
    // is its declared field list, so membership is a compare chain against
    // the field names (interned per shape). Undefined-armed (optional)
    // fields answer by their runtime tag — the explicit-undefined-is-absent
    // stance: an omitted optional field holds the undefined arm and reads
    // as NOT own, exactly Node's absent key (an EXPLICIT `k: undefined`
    // diverges — documented next to the child-env/JSON rule). A PURE
    // index-signature shape has no declared half to carry that
    // divergence and answers from the overflow map exactly. Tuple,
    // accessor-carrying and mixed declared/index shapes keep the SC2020
    // fence; non-record receivers do too.
    if (member === "hasOwn" && call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
      return lowerHasOwnOver(L, call, call.arguments[0]!, call.arguments[1]!);
    }
    // Object.getOwnPropertySymbols over a checked-dynamic receiver: the symbol half of its own keys (scr_symbol.c).
    if (member === "getOwnPropertySymbols" && call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!)) {
      const probedSym = probeLower(L, call.arguments[0]!);
      if (probedSym?.type.kind === "object") {
        const cs = classSymbolBag(L, call.arguments[0]!, null);
        if (cs !== null) {
          const loc = locOf(call);
          return { kind: "seqExpr", stmts: cs.stmts, result: { kind: "libCall", fn: "sym.dynOwnKeys", args: [cs.bag()], type: arrayOf(SYMBOL_T), loc }, type: arrayOf(SYMBOL_T), loc };
        }
      }
      if (probedSym?.type.kind === "dyn") {
        return { kind: "libCall", fn: "sym.dynOwnKeys", args: [L.lowerExpr(call.arguments[0]!)], type: arrayOf(SYMBOL_T), loc: locOf(call) };
      }
    }
    // getOwnPropertyNames answers the same list as keys for every RECORD
    // this compiles: a record has no non-enumerable own members and no
    // symbol keys, so "own property names" and "own enumerable keys"
    // coincide. The esbuild CJS preamble reaches it
    // (`Object.getOwnPropertyNames(mods)[0]`), which is how a bundled
    // dependency finds its single module factory.
    //
    // A CHECKED-DYNAMIC receiver is the case where they do NOT coincide,
    // and folding it onto keys unconditionally was a wrong byte: a JS array
    // (and a string) carries `length` as an own property, so Node answers
    // ["0","1","length"] where the keys walk answers ["0","1"]. The dyn arm
    // below routes through dynOwnNamesHelper, which does the keys walk and
    // then appends `length` for exactly those two runtime kinds.
    const objMember = member === "getOwnPropertyNames" ? "keys" : member;
    if (objMember !== "keys" && objMember !== "values" && objMember !== "entries") return null;
    if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) return null;
    const argNode = call.arguments[0]!;
    // A MODULE NAMESPACE of a module the build COMPILED. The key set of a
    // namespace object is a pure function of the module's export table —
    // `Object.keys` never reads a value — so the ENUMERATING half needs no
    // object, and the build holds that table complete for every module in
    // the compiled graph. The names fold to a literal array in Node's own
    // order (code-unit sort), evaluated at build time, costing the program
    // nothing when nothing asks.
    //
    // `getOwnPropertyNames` answers the same list here and is not a fold
    // onto keys by convenience: a module namespace has no non-enumerable
    // own STRING key at all (its one extra own key is Symbol.toStringTag),
    // so the two coincide by the exotic object's definition.
    //
    // The namespace VALUE itself keeps its SC1013 fence. The line is not
    // "can the build enumerate the exports" — it can, always, here — it is
    // that the OBJECT is exotic: a null prototype, the "Module" tag, one
    // instance per module, and a [[Set]] that always fails. A
    // checked-dynamic object is none of those, and would answer
    // `console.log(ns)` and `Object.getPrototypeOf(ns)` wrongly at exit 0.
    //
    // `values` and `entries` are NOT served: they read every export's
    // value, and an export whose value cannot cross into a dynamic slot
    // exactly (a class, a generic function, an aggregate whose identity a
    // copy would break) has no representation to hand back. They keep the
    // fence, which is the loud direction.
    if (objMember === "keys" && ts.isIdentifier(argNode) && liveDepOfBinding(L, argNode) === null) {
      const nsSf = moduleNsSourceFileOf(L, argNode);
      if (nsSf !== null) {
        const own = moduleNsOwnKeys(L, nsSf, isRequireBindingIdent(L, argNode));
        if (own.keys === null) {
          L.unsupported(
            "SC1013",
            call,
            `Object.${member} of the namespace of '${argNode.text}' (${own.missing})`,
            "the key set has to be COMPLETE or it is worse than no answer: a namespace that lists the keys the build happens to know and omits the rest is a silent wrong answer to Object.keys",
          );
        }
        const nsLoc = locOf(call);
        return {
          kind: "arrayLit",
          elems: own.keys.map((k): IrExpr => ({ kind: "strLit", value: k, type: STRING, loc: nsLoc })),
          type: arrayOf(STRING),
          loc: nsLoc,
        };
      }
    }
    {
      const names = member === "getOwnPropertyNames" && call.arguments.length === 1 ? functionOwnKeysOf(L, argNode) : null;
      if (names !== null) {
        const nloc = locOf(call);
        const lit: IrExpr = {
          kind: "arrayLit",
          elems: names.map((k): IrExpr => ({ kind: "strLit", value: k, type: STRING, loc: nloc })),
          type: arrayOf(STRING),
          loc: nloc,
        };
        // The function value itself still evaluates nothing (an identifier read).
        return lit;
      }
    }
    // A CHECKED-DYNAMIC argument — the checker may still spell a record
    // type (the JS file-scope object-literal identity story stores the
    // dyn object), so the LOWERED value's kind is the dispatch: the
    // runtime walks the dyn node's own keys (integer-like keys first,
    // JS's own-key order) and answers a dyn array.
    {
      const probed = probeLower(L, argNode);
      const isDyn = probed?.type.kind === "dyn";
      // Unit-typed arguments (Object.keys(null)) ride the same runtime
      // walk: it throws Node's catchable TypeError.
      const isUnit = probed !== null && probed !== undefined && isUnitType(probed.type);
      // A static ARRAY's own names are its indices (and `length`), exactly
      // what the dyn tree's walk answers over the array copied in.
      const isArr =
        objMember === "keys" && probed?.type.kind === "array" && L.dynConvertible(probed.type);
      // A CLASS INSTANCE: its own enumerable keys are the fields of the class
      // the instance really is (a base-typed value may hold a subclass), which
      // the dyn box's member table answers through the preorder registry.
      // A program with a per-instance property table (a run-time-keyed
      // defineProperty on an instance) keeps the refusal: the box's member
      // walk does not read that table, so the answer would silently omit
      // its keys (tests/harness/class-runtime-property-table.test.ts).
      // values / entries are served for an ERROR-rooted class only (its walk lists every own enumerable key with the value cell,
      // scr_dyn_class.c dyn_cls_ops_walk_error): the other classes' value walks keep their fence.
      const isInst =
        (objMember === "keys" || (probed?.type.kind === "object" && classRootsInRuntimeError(L, probed.type.className))) && probed?.type.kind === "object" && L.classes.has(probed.type.className) &&
        (canBoxClassIntoDyn(probed.type.className) || RUNTIME_ERROR_CLASSES.has(probed.type.className)) && L.dynConvertible(probed.type) &&
        ![...L.classes.values()].some((c) => c.hasPropsTable === true);
      // A live export object (a requirer's namespace binding, or the module's own `exports` /
      // `module.exports`): its own keys are the bag's, not the static member table's.
      const liveArg =
        (ts.isIdentifier(argNode) && liveDepOfBinding(L, argNode) !== null) ||
        (ts.isIdentifier(argNode) && argNode.text === "exports" && isCjsJsFile(argNode.getSourceFile()) && liveExportsOf(L, argNode.getSourceFile())) ||
        (isModuleExportsAccess(argNode) && liveExportsOf(L, argNode.getSourceFile()));
      if (isDyn || isUnit || isArr || isInst || liveArg) {
        const fn = objMember === "keys" ? "dyn.objKeys" : objMember === "values" ? "dyn.objValues" : "dyn.objEntries";
        let v = L.lowerExpr(argNode);
        if (v.type.kind !== "dyn") v = { kind: "dynFrom", value: v, type: DYN, loc: locOf(call) };
        if (member === "getOwnPropertyNames") {
          // The own-NAMES walk, which is the keys walk plus `length` for
          // the two kinds that carry it as an own property.
          const helper = dynOwnNamesHelper(L, locOf(call));
          const names: IrExpr = { kind: "call", callee: helper, args: [v], type: DYN, loc: locOf(call) };
          // Reflect.ownKeys is typed `(string | symbol)[]`; the dyn tree holds
          // string keys only, so it crosses as the checked string array and
          // widens into the checker's element union like any other array.
          if (reflectOwnKeys && !L.untypedSymbolWrites()) {
            // No source stores a symbol-keyed property through an untyped receiver: the dyn tree holds string keys only, so the walk
            // crosses as the checked string array (the union element type then widens like any other array).
            return L.coerceToExpected(names, arrayOf(STRING));
          }
          if (reflectOwnKeys) {
            // The string names, then the receiver's symbol-keyed own properties (scr_symbol.c): the dyn array crosses
            // into the checker's (string | symbol)[] element union. The receiver evaluates once, into a hidden local.
            const loc = locOf(call);
            const resT = L.irTypeOf(call);
            const recvTmp = L.declareHiddenLocal("%okRecv", DYN);
            const rref = (): IrExpr => ({ kind: "varRef", localId: recvTmp.id, type: DYN, loc });
            const keys: IrExpr = {
              kind: "seqExpr",
              stmts: [{ kind: "varDecl", localId: recvTmp.id, init: v, loc }],
              result: {
                kind: "libCall",
                fn: "sym.dynAppendSyms",
                args: [{ kind: "call", callee: helper, args: [rref()], type: DYN, loc }, rref()],
                type: DYN,
                loc,
              },
              type: DYN,
              loc,
            };
            return L.coerceToExpected(keys, resT);
          }
          return names;
        }
        return { kind: "libCall", fn, args: [v], type: DYN, loc: locOf(call) };
      }
    }
    let argIr = L.mapTypeOf(L.typeOf(argNode));
    // The LOWERED value's record shape is the honest dispatch key whenever it
    // diverges from the CHECKER type — Object.keys walks the fields the value
    // actually holds at runtime. Two cases: a JS unmappable-checker export
    // table (argIr null), and a `.d.ts`/`.js` twin whose DECLARED type (a
    // generic interface) maps to a different shape than the `.js` literal the
    // value carries (the WA spec tables: the checker says r_dts, the value is
    // r_js). Both take the value's shape.
    {
      const probed = probeLower(L, argNode);
      if (
        probed?.type.kind === "record" &&
        (argIr === null || (argIr.kind === "record" && argIr.shapeId !== probed.type.shapeId))
      ) {
        argIr = probed.type;
      }
      // The OTHER direction, and the one that used to reach the IR
      // validator as an ICE: a cast can put a record TYPE on a value that
      // is not a record. `c as unknown as Record<string, unknown>` over a
      // class instance typechecks, argIr is the cast's record shape, and
      // the key walk gets built for fields the argument does not have —
      // the validator caught the mismatch a pass later ("expected record,
      // got object") and the author read SC9001 "please report this" for
      // a construct the compiler had simply declined. The LOWERED value
      // decides: a non-record argument takes the same fence the
      // un-laundered spelling already takes, at the same site, naming what
      // the value actually is. (dyn and unit arguments returned above —
      // they have real walks of their own.)
      if (argIr?.kind === "record" && probed !== null && probed.type.kind !== "record") {
        L.unsupported(
          "SC1090",
          call,
          `Object.${member} over a '${L.fmt(probed.type)}' value a cast spells as a record `
            + `(the walk would answer the CAST's declared fields, not the value's own keys — `
            + `a class instance's own key set depends on runtime property creation the`
            + ` struct model does not track)`,
        );
      }
    }
    if (argIr?.kind !== "record") return null; // Maps, classes, arrays → the SC2020 fence
    const shape = L.shapes.get(argIr.shapeId);
    if (!shape || shape.tuple) return null; // tuple → the fence
    // Accessor-carrying shapes: Node's answer includes the accessor NAMES
    // (own enumerable properties) and — for values/entries — the getter
    // RESULTS, invoked in key order. The static field walk models neither
    // (accessor slots live outside declaredOrder), so the surface fences.
    if (shapeHasAccessorSlots(shape)) {
      L.unsupported(
        "SC1090",
        call,
        `Object.${member} over a shape carrying get/set accessor properties (Node lists the accessor names${objMember === "keys" ? "" : " and invokes the getters"} — the static key walk cannot; read the properties explicitly)`,
      );
    }
    if (shape.indexValue) {
      // Index-signature (overflow-carrying) shapes: the runtime walk —
      // declared fields first, then the overflow in JS own-key order
      // (lowerObjectIterOverIndexShape in lower-containers).
      // VIEW GRANT: an index-signature VIEW lists the keys, values and entries of the OBJECT it is a view of, in the
      // object's own order (the declared-first order of the snapshot would reorder an inherited object's keys).
      {
        let pure: ts.Expression = argNode;
        while (ts.isParenthesizedExpression(pure) || ts.isNonNullExpression(pure)) pure = pure.expression;
        while (ts.isPropertyAccessExpression(pure)) pure = pure.expression;
        if (ts.isIdentifier(pure) && L.isViewShape(argIr)) {
          const viaFn = objMember === "keys" ? "dyn.objKeys" : objMember === "values" ? "dyn.objValues" : "dyn.objEntries";
          const resT = reflectOwnKeys ? arrayOf(STRING) : L.irTypeOf(call);
          const plainIr = lowerObjectIterOverIndexShape(L, call, objMember, argIr, shape, reflectOwnKeys ? arrayOf(STRING) : undefined);
          return L.viewSplit(
            L.lowerExpr(argNode),
            resT,
            (obj) => L.coerceToExpected({ kind: "libCall", fn: viaFn, args: [obj], type: DYN, loc: locOf(call) }, resT),
            () => plainIr,
            locOf(call),
          );
        }
      }
      return lowerObjectIterOverIndexShape(L, call, objMember, argIr, shape, reflectOwnKeys ? arrayOf(STRING) : undefined);
    }
    const loc = locOf(call);
    const resultT = L.irTypeOf(call);
    // `Object.values(r)` whose result element is dyn (`unknown[]` / `any[]`: a member of the record is dyn, so the element type is the dyn top) is the checked-dynamic
    // array: the record crosses into the dyn tree and the runtime walk answers its values in own-key order.
    if (resultT.kind === "dyn" && objMember === "values" && L.dynConvertible(argIr)) {
      const boxed: IrExpr = { kind: "dynFrom", value: L.lowerExpr(argNode), type: DYN, loc };
      return { kind: "libCall", fn: "dyn.objValues", args: [boxed], type: DYN, loc };
    }
    if (resultT.kind !== "array") L.badType(call, L.typeOf(call)); // defensive
    const receiver = L.lowerExpr(argNode);
    if (objMember === "keys") {
      // The keys walk is shared with for-in (which iterates exactly the
      // keys Object.keys answers — one construction, one intern key).
      return recordKeysArrayCall(L, receiver, argIr, shape, loc);
    }

    // The result-element type each field's value flows into: string for
    // keys, the checker's value union for values, the [string, V] tuple's
    // "1" field for entries.
    let valueT: IrType | null = null;
    let tupleT: (IrType & { kind: "record" }) | null = null;
    if (objMember === "values") valueT = resultT.elem;
    if (objMember === "entries") {
      if (resultT.elem.kind !== "record") L.badType(call, L.typeOf(call));
      tupleT = resultT.elem;
      const tupleShape = L.shapes.get(resultT.elem.shapeId);
      if (!tupleShape?.tuple || tupleShape.fields.length !== 2) L.badType(call, L.typeOf(call));
      valueT = tupleShape.fields.find((f) => f.name === "1")!.type;
    }

    L.noteKeyEnumeration(receiver, loc, `Object.${member}`);
    const key = `obj.${member}:${argIr.shapeId}:${typeKey(resultT)}`;
    let helper = L.arrHofHelpers.get(key);
    if (!helper) {
      helper = `%obj.${member}.${L.arrHofHelpers.size}`;
      const recT = argIr;
      const ref: IrExpr = { kind: "varRef", localId: "r.0", type: recT, loc };
      const body: IrStmt[] = [];
      const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: resultT, loc };
      // Refillable over a re-picked order — Object.keys's descriptor,
      // verbatim (values and entries must not drift from the key list).
      // The body is refillObjValuesHelper, at the foot of this file.
      const refill: EnumRefill = {
        impl: objMember === "entries" ? "obj.entries" : "obj.values",
        helper,
        shapeId: argIr.shapeId,
        body,
        recvRef: ref,
        outRef,
        resultT,
        loc,
        valueT,
        tupleT,
        diag: { node: call, member },
      };
      applyEnumRefill(L, refill, "fill");
      L.noteEnumOrderBake(argIr.shapeId, refill);
      L.arrHofHelpers.set(key, helper);
      L.liftedFns.push({
        name: helper,
        params: [{ localId: "r.0", name: "r", type: recT }],
        returnType: resultT,
        locals: [
          { id: "r.0", name: "r", type: recT, mutable: true },
          { id: "out.0", name: "out", type: resultT, mutable: false },
        ],
        body,
        loc,
      });
    }
    // VIEW GRANT: a view lists the values / entries of the OBJECT it is a view of. The members the record's own type does not
    // name are unconstrained, so the answer is NOT the checker's element type: an `undefined`, a number or an object can ride
    // in a `string[]`-typed result (Node's array simply holds it). Both arms therefore answer the dyn array; a consumer that
    // takes `unknown` (JSON.stringify, console.log, a send(payload: unknown)) prints it as Node does, and a typed consumer
    // converts at ITS boundary, where a value that does not fit is refused, not at the enumeration.
    const viaFn = objMember === "values" ? "dyn.objValues" : "dyn.objEntries";
    if (L.isViewShape(receiver.type) && L.dynConvertible(resultT)) {
      return L.viewSplit(
        receiver,
        DYN,
        (obj) => ({ kind: "libCall", fn: viaFn, args: [obj], type: DYN, loc }),
        (rcv) => ({ kind: "dynFrom", value: { kind: "call", callee: helper!, args: [rcv], type: resultT, loc }, type: DYN, loc }),
        loc,
      );
    }
    return L.viewSplit(
      receiver,
      resultT,
      (obj) => L.coerceToExpected({ kind: "libCall", fn: viaFn, args: [obj], type: DYN, loc }, resultT),
      (rcv) => ({ kind: "call", callee: helper!, args: [rcv], type: resultT, loc }),
      loc,
    );
  }

/** The declaration's real Block body. tsgo's remote child indexing can hand
 * back a jsdoc node as `.body` — a JS `function f() {...}` annotated
 * `@type {() => undefined}` answers the jsdoc FUNCTION TYPE node (the
 * 09-lower-stmts-undefined crash signature) while the actual Block sits
 * elsewhere in the children — so recover it by kind, never by slot. Null
 * when the declaration truly has no block. */
function blockBodyOf(decl: ts.FunctionLikeDeclaration): ts.Block | null {
  const body = decl.body;
  if (body === undefined) return null;
  if (ts.isBlock(body)) return body;
  return decl.forEachChild((c) => (ts.isBlock(c) ? c : undefined)) ?? null;
}

/** The interned IteratorResult record of a mapped generator type. mapType
 * refuses to answer `generator`/`asyncGenerator` at all unless this record
 * interns, so a miss here is a compiler bug, not a program error. */
function genResultRecordOrThrow(
  L: Lowerer,
  genT: IrType & { kind: "generator" | "asyncGenerator" },
): IrType & { kind: "record" } {
  const rec = genResultRecord(genT.yieldT, genT.retT, L.shapes, L.unions);
  if (!rec) throw new Error("lowerer bug: mapped generator without a result record");
  return rec;
}

export function lowerFunction(L: Lowerer, decl: ts.FunctionDeclaration, sigOverride?: FnSig): IrFunction | null {
    // Overload signatures and ambient declarations are type-world: they
    // share the implementation's symbol (when one exists) but have no body
    // of their own — collection skipped them and the run/discover loops do
    // too; this guard is defensive.
    if (!decl.body) return null;
    const declSymbol = declSymbolOf(L, decl);
    const sig = sigOverride ?? (declSymbol ? L.fnSigsBySymbol.get(declSymbol) : undefined);
    if (!sig) return null; // signature collection failed

    const bodyReturn = sig.generator !== undefined
      ? L.genBodyReturnType(sig.returnType)
      : L.bodyReturnType(sig.isAsync === true, sig.returnType);
    const ctx = newFnCtx(false, null, null, bodyReturn);
    ctx.isAsync = sig.isAsync === true;
    if (sig.generator !== undefined) ctx.generator = sig.generator;
    L.fnStack.push(ctx);
    try {
      // ARGUMENTS-BOUND parameters: collectSignatureInner dropped the declared
      // slots, so nothing here is a parameter — the whole list re-binds off
      // the synthetic array below.
      const argsBound = sig.argumentsBound === true;
      const declaredParams = argsBound ? [] : decl.parameters;
      const { params, prologue } = L.declareParams(declaredParams, sig.params);
      // The synthetic `arguments` slot (a dynRest shape BEYOND the declared
      // parameters — collectSignatureInner appended it): one trailing
      // dyn-array param, resolved by `arguments` reads.
      if (sig.params.length > declaredParams.length && sig.params[sig.params.length - 1]!.mode === "dynRest") {
        const argsLocal = L.declareArgumentsLocal();
        params.push({ localId: argsLocal.id, name: "%arguments", type: DYN });
        if (argsBound) bindArgumentsParams(L, decl.parameters, argsLocal, prologue);
      }
      const bodyBlock = blockBodyOf(decl);
      if (!bodyBlock) {
        L.unsupported("SC1090", decl, "function declarations whose block body the frontend cannot locate");
      }
      const body = [...prologue, ...L.lowerStmts(bodyBlock.statements)];
      appendImplicitUndefinedReturn(L, body, bodyReturn, locOf(decl));
      const fn: IrFunction = {
        name: sig.name,
        valueCode: fnValueCodeOfNode(decl),
        params,
        returnType: bodyReturn,
        locals: L.ctx.locals,
        body,
        loc: locOf(decl),
      };
      if (sig.isAsync) fn.async = true;
      if (sig.generator !== undefined) fn.generator = sig.generator;
      return fn;
    } catch (e) {
      // A poison OUTSIDE the per-statement catches (a parameter DEFAULT
      // whose initializer is refused, a parameter PATTERN over a class
      // that never lowered): the diagnostic is already recorded — the
      // function skips, like a signature-blocked one, instead of killing
      // the whole analysis, and the build reports it.
      if (!(e instanceof PoisonError)) throw e;
      return null;
    } finally {
      L.fnStack.pop();
    }
  }

/** `r.f(args)` where `r` is a record and `f` a func-typed field: an
   * ordinary indirect call through the field's closure value. Deliberately
   * record-only — calling a func-typed CLASS field stays rejected (the
   * generic method-call rejection in lowerCall). */
/** `Object.assign(fn, { bold, ... })` → a HYBRID record literal: the
   * reserved %call field takes the function, each source object literal's
   * properties fill their declared fields (later sources override, JS's
   * last-write-wins — one entry per name, source values still evaluate in
   * order through the literal lowering's shared rules). Bounded to the
   * chalk shape on purpose: the RESULT type must map to a %call-carrying
   * record, sources must be plain object literals (an `as` cast unwraps),
   * and every declared field must be filled. REPRESENTATION NOTE
   * (SEMANTICS.md): the result is a FRESH record, not the mutated `fn` —
   * `assigned === fn` is false here where JS answers true, and `typeof`
   * would answer object; portless's colors.ts never observes either.
   * Null (→ the stdlib fence) for every other Object.assign form. */
  function lowerObjectAssignHybrid(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    const mapped = L.mapTypeOf(L.typeOf(call));
    if (mapped?.kind !== "record") return null;
    const shape = L.shapes.get(mapped.shapeId);
    const callField = shape?.fields.find((f) => f.name === "%call");
    if (!shape || !callField || callField.type.kind !== "func") return null;
    if (call.arguments.length < 2 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
    const loc = locOf(call);
    const values = new Map<string, IrExpr>();
    values.set("%call", L.lowerExprExpecting(call.arguments[0]!, callField.type));
    for (const argNode of call.arguments.slice(1)) {
      let src: ts.Expression = argNode;
      while (ts.isParenthesizedExpression(src) || ts.isAsExpression(src) || ts.isTypeAssertion(src)) src = src.expression;
      if (!ts.isObjectLiteralExpression(src)) {
        L.unsupported(
          "SC1090",
          argNode,
          "Object.assign sources other than plain object literals when building a function-with-properties value",
        );
      }
      for (const prop of src.properties) {
        const nameOk =
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name));
        if (!nameOk) {
          L.unsupported(
            "SC1090",
            prop,
            "this property form in an Object.assign source building a function-with-properties value",
          );
        }
        const name = (prop.name as ts.Identifier | ts.StringLiteral).text;
        const fieldType = shape.fields.find((f) => f.name === name)?.type;
        if (!fieldType) {
          L.unsupported(
            "SC1090",
            prop,
            `the property '${name}' missing from the assigned result type '${L.fmt(mapped)}'`,
          );
        }
        const value = ts.isPropertyAssignment(prop)
          ? L.lowerExprExpecting(prop.initializer, fieldType)
          : L.coerceInto(prop, L.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment), fieldType);
        values.set(name, value);
      }
    }
    const fields: { name: string; value: IrExpr }[] = [];
    for (const f of shape.fields) {
      const v = values.get(f.name);
      if (!v) {
        const absent = L.wrappedUndefined(f.type, loc);
        if (!absent) {
          L.unsupported(
            "SC1090",
            call,
            `Object.assign leaving the required field '${f.name}' of '${L.fmt(mapped)}' unfilled`,
          );
        }
        fields.push({ name: f.name, value: absent });
        continue;
      }
      fields.push({ name: f.name, value: v });
    }
    return { kind: "recordLit", fields, type: mapped, loc };
  }

  export function lowerRecordFieldCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "record") return null;
    const target = L.fieldTarget(access);
    let callee = target ? L.fieldGetExpr(target, locOf(access), access) : null;
    if (!callee) return null;
    // A HYBRID (function-with-properties) field is callable through its
    // reserved %call slot — `colors.blue("x")` where blue also carries
    // `.bold` (the chalk shape).
    if (callee.type.kind === "record") callee = L.hybridCallUnwrap(callee);
    // PROBE(anymember): a DYN-typed field (a record member admitted from a
    // bare `any` declaration — mapRecordTypeInner's member-loop carve-out)
    // called directly off the record (`opts.debug("x")`, not through an
    // intermediate local): the generic call path (lowerCall's own
    // `callee.type.kind === "dyn"` branch, same file) already builds
    // exactly this call for a dyn-typed CALLEE reached any other way — an
    // identifier, a Map/array read, a dyn-receiver member. This record-
    // field-specific path never had that branch because no record field
    // could be dyn-typed before the member-loop carve-out existed; a
    // bare-`any` field's callee always arrived here as `null`/`void` and
    // the owning record never mapped at all, so this call site was dead
    // for that shape. Mirrors the generic branch exactly (same dynCall
    // IrExpr, same spread handling via lowerSpreadArgsCall): the ONLY
    // difference is the callee came from fieldGetExpr instead of a plain
    // expression lowering.
    if (callee.type.kind === "dyn") {
      if (call.arguments.some((a) => ts.isSpreadElement(a))) {
        const spreadServed = lowerSpreadArgsCall(L, call, callee, locOf(call));
        if (spreadServed) return spreadServed;
        L.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
      }
      const args = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
      return { kind: "dynCall", callee, calleeName: v8CallSite(access), args, type: DYN, loc: locOf(call) };
    }
    if (callee.type.kind !== "func") L.badType(access, L.typeOf(access));
    const params = callee.type.params;
    const packedRest = restPackedArgs(L, call, params, locOf(call), callee.type.restIn === true);
    if (packedRest) {
      return { kind: "callValue", callee, args: packedRest, type: callee.type.ret, loc: locOf(call) };
    }
    const args = call.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
    // Trailing OPTIONAL parameters the call omits complete with the
    // undefined arm, exactly as every other call-through-a-value path does
    // (`logger.child({ scope })` against `child(b, extra?)`). Without this
    // the node reached the lib boundary one argument short and fenced on
    // its own arity.
    for (let i = args.length; i < params.length; i++) {
      const absent = omittedArgFor(L, params[i]!, locOf(call));
      if (!absent) {
        L.unsupported("SC1090", call, "calls omitting a non-optional parameter of the callee's type");
      }
      args.push(absent);
    }
    return { kind: "callValue", callee, args, type: callee.type.ret, loc: locOf(call) };
  }

/** The function-like node behind an object-literal generic-method member:
   * the MethodDeclaration itself (`{ m<T>(x: T) {...} }`) or a generic
   * arrow/function-expression property's initializer (`{ m: <T>(x: T) =>
   * ... }`). Null when the property's declaration isn't that shape. */
  export function objLitGenericFnNodeOf(L: Lowerer, propSym: ts.Symbol): { fnNode: ts.MethodDeclaration | ts.FunctionExpression | ts.ArrowFunction; literal: ts.ObjectLiteralExpression } | null {
    const decl = L.checker.valueDeclarationOf(propSym);
    if (!decl) return null;
    if (ts.isMethodDeclaration(decl) && ts.isObjectLiteralExpression(decl.parent)) {
      return decl.typeParameters !== undefined && decl.body !== undefined
        ? { fnNode: decl, literal: decl.parent }
        : null;
    }
    if (ts.isPropertyAssignment(decl) && ts.isObjectLiteralExpression(decl.parent)) {
      let init: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (
        (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
        init.typeParameters !== undefined && init.body !== undefined
      ) {
        return { fnNode: init, literal: decl.parent };
      }
    }
    return null;
  }

/** The defining object literal reached through the RECEIVER rather than
   * through the member's own symbol: `const c: I = { m<T>(x) {...} }`
   * declares `m` on the literal, while the checker's property symbol for
   * `c.m` is `I`'s signature-only MethodSignature. Resolves an identifier
   * receiver to a variable declaration whose initializer is an object
   * literal, and asks objLitGenericFnNodeOf about THAT member. Null for
   * anything else — requireObjLitGenericReceiver still has the last word
   * on whether the receiver provably IS the literal. */
  function objLitGenericFnViaReceiver(L: Lowerer, recvExpr: ts.Expression, name: string,): { fnNode: ts.MethodDeclaration | ts.FunctionExpression | ts.ArrowFunction; literal: ts.ObjectLiteralExpression } | null {
    let recv: ts.Expression = recvExpr;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    if (!ts.isIdentifier(recv)) return null;
    const sym = L.resolveValueSymbol(recv);
    const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return null;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isObjectLiteralExpression(init)) return null;
    for (const prop of init.properties) {
      if (ts.isSpreadAssignment(prop)) continue;
      const propName = prop.name;
      if (propName === undefined || !ts.isIdentifier(propName) || propName.text !== name) continue;
      const memberSym = L.checker.getSymbolAtLocation(propName);
      if (memberSym === undefined) return null;
      return objLitGenericFnNodeOf(L, memberSym);
    }
    return null;
  }

/** The interned GenericFnInfo for one object-literal generic method, with
   * the supportability fences applied ONCE per declaration: the defining
   * literal must sit at module scope (the compiled instance is a plain
   * module function — an enclosing frame would need captures), and
   * async/generator forms keep the method fences. The name is source-
   * position-derived (`%ol<start>.<name>`, qualified per file) —
   * deterministic across the discovery and emit passes. */
  export function objLitGenericFnInfoOf(L: Lowerer, blame: ts.Node, name: string,
    found: { fnNode: ts.MethodDeclaration | ts.FunctionExpression | ts.ArrowFunction; literal: ts.ObjectLiteralExpression },): GenericFnInfo {
    const { fnNode, literal } = found;
    const existing = L.objLitGenericFns.get(fnNode);
    if (existing) return existing;
    if (fnNode.asteriskToken) L.unsupported("SC1071", blame);
    if (fnNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
      L.unsupported("SC1090", blame, "async object-literal generic methods");
    }
    // `this` is the receiver object — records don't model it (the
    // lowerObjectLiteral fence, applied at registration because
    // arrow/function-expression properties skip that walk and the compiled
    // instances are plain module functions).
    if (fnNode.body) L.rejectThisInObjectMethod(fnNode.body);
    for (let n: ts.Node = literal.parent; n && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isFunctionLike(n)) {
        L.unsupported(
          "SC1090",
          blame,
          `object-literal generic methods declared inside functions (the compiled instantiations of '${name}' are module functions and cannot capture the enclosing frame — declare the object at module scope)`,
        );
      }
    }
    const typeParams: ts.Symbol[] = [];
    for (const tp of fnNode.typeParameters!) {
      const sym = L.checker.getSymbolAtLocation(tp.name);
      if (!sym) L.unsupported("SC1090", blame, "this method form");
      typeParams.push(sym);
    }
    for (const param of fnNode.parameters) {
      if (!ts.isIdentifier(param.name)) L.unsupported("SC1031", param);
    }
    const info: GenericFnInfo = {
      decl: fnNode,
      baseName: name,
      qualifiedName: L.qualify(fnNode.getSourceFile(), `%ol${fnNode.getStart()}.${name}`),
      typeParams,
      instances: new Map(),
      objectLiteral: true,
    };
    L.objLitGenericFns.set(fnNode, info);
    return info;
  }

/** True when nothing in `sym`'s DECLARING FILE ever writes it after the
   * initializer: assignments (plain and compound, destructuring targets
   * included), ++/--, and for-of/for-in expression targets all count.
   * Sound file-locally for module-scope bindings because ESM import
   * bindings are read-only — no other file can write one. Cached per
   * symbol (the scan walks the whole file once). */
  export function bindingNeverReassigned(L: Lowerer, sym: ts.Symbol, decl: ts.Node): boolean {
    const cached = L.neverReassignedCache.get(sym);
    if (cached !== undefined) return cached;
    let written = false;
    // Text pre-check keeps the file walk cheap: only same-named
    // identifiers pay a symbol resolution.
    const symText = sym.name;
    const namesSym = (e: ts.Node): boolean =>
      ts.isIdentifier(e) && e.text === symText && L.resolveValueSymbol(e) === sym;
    const scanTarget = (t: ts.Expression): void => {
      let e: ts.Expression = t;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (namesSym(e)) {
        written = true;
        return;
      }
      // Destructuring assignment targets: any identifier inside the LHS
      // pattern could be the binding — over-approximate by scanning.
      if (ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e)) {
        const walk = (n: ts.Node): void => {
          if (namesSym(n)) written = true;
          else n.forEachChild(walk);
        };
        walk(e);
      }
    };
    const visit = (n: ts.Node): void => {
      if (written) return;
      if (ts.isBinaryExpression(n)) {
        const k = n.operatorToken.kind;
        if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
          scanTarget(n.left);
        }
      } else if (
        (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        scanTarget(n.operand as ts.Expression);
      } else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) {
        scanTarget(n.initializer as ts.Expression);
      }
      n.forEachChild(visit);
    };
    decl.getSourceFile().forEachChild(visit);
    L.neverReassignedCache.set(sym, !written);
    return !written;
  }

  /** Per file, the IR kinds every write to each local symbol produces, keyed
   * by symbol. A write's kind is the mapped type of the assignment (or ++/--,
   * for-in: f64 / string); a write the scan cannot type (destructuring, for-of)
   * records '?', which never agrees with a declared kind. */
  const jsLetWriteKindsByFile = new WeakMap<ts.SourceFile, Map<ts.Symbol, Set<string>>>();
  function jsLetWriteKinds(L: Lowerer, sf: ts.SourceFile): Map<ts.Symbol, Set<string>> {
    const cached = jsLetWriteKindsByFile.get(sf);
    if (cached !== undefined) return cached;
    const out = new Map<ts.Symbol, Set<string>>();
    const note = (sym: ts.Symbol | null | undefined, kind: string): void => {
      if (!sym) return;
      let s = out.get(sym);
      if (s === undefined) { s = new Set<string>(); out.set(sym, s); }
      s.add(kind);
    };
    const strip = (e: ts.Expression): ts.Expression => {
      let x = e;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      return x;
    };
    const symOf = (e: ts.Expression): ts.Symbol | null => {
      const x = strip(e);
      return ts.isIdentifier(x) ? L.resolveValueSymbol(x) : null;
    };
    // Every identifier inside a destructuring target may be the binding.
    // Iterative (explicit stack): this walks a whole file before the depth
    // guard, and a deeply nested expression must not overflow the JS stack.
    const noteAllIn = (root: ts.Node): void => {
      const todo: ts.Node[] = [root];
      while (todo.length > 0) {
        const n = todo.pop()!;
        if (ts.isIdentifier(n)) note(L.resolveValueSymbol(n), "?");
        else n.forEachChild((c) => { todo.push(c); });
      }
    };
    const visitOne = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n)) {
        const k = n.operatorToken.kind;
        if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
          const left = strip(n.left);
          if (ts.isIdentifier(left)) note(symOf(left), kindOfWrite(L, n));
          else if (ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left)) noteAllIn(left);
        }
      } else if (
        (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        note(symOf(n.operand as ts.Expression), "f64");
      } else if ((ts.isForInStatement(n) || ts.isForOfStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) {
        if (ts.isForInStatement(n)) note(symOf(n.initializer as ts.Expression), "string");
        else noteAllIn(n.initializer);
      }
    };
    const todo: ts.Node[] = [sf];
    while (todo.length > 0) {
      const n = todo.pop()!;
      visitOne(n);
      n.forEachChild((c) => { todo.push(c); });
    }
    jsLetWriteKindsByFile.set(sf, out);
    return out;
  }

  /** The IR kind of the value an assignment expression writes. */
  function kindOfWrite(L: Lowerer, assign: ts.BinaryExpression): string {
    return L.mapTypeOf(L.typeOf(assign))?.kind ?? "?";
  }

  /** A JS `let` (no annotation) whose checker type is one primitive IR kind
   * (f64 / string / bool) but whose writes produce ANOTHER kind somewhere in
   * the file: `let ms = 0; ms = str` (mysql2's readDateTimeString). tsc types
   * the binding by its initializer and does not narrow a non-union declared
   * type on assignment, so a static slot cannot hold both. The caller widens
   * such a binding to the checked-dynamic kind. Every write agreeing keeps the
   * native kind. */
  export function jsLetWritesDisagree(L: Lowerer, decl: ts.VariableDeclaration, declared: string): boolean {
    if (!ts.isIdentifier(decl.name)) return false;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) return false;
    const kinds = jsLetWriteKinds(L, decl.getSourceFile()).get(sym);
    return kinds !== undefined && [...kinds].some((k) => k !== declared);
  }

  /** A JS `let` (no annotation) that is WIDENED to the checked-dynamic kind:
   * its checker type is one primitive kind and a later write produces
   * another (jsLetWritesDisagree). The declaration, every read and every
   * return of the binding use this one test, so they agree. */
  export function jsLetWidened(L: Lowerer, decl: ts.VariableDeclaration): boolean {
    if (!ts.isIdentifier(decl.name) || decl.type !== undefined || !isJsSourceFile(decl.getSourceFile())) return false;
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Let) === 0) return false;
    const kind = L.mapTypeOf(L.typeOf(decl.name))?.kind;
    if (kind !== "f64" && kind !== "string" && kind !== "bool") return false;
    return jsLetWritesDisagree(L, decl, kind);
  }

  /** The widened JS let an expression names, if it is one (parens stripped). */
  function widenedJsLetOf(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n)) return false;
    const sym = L.resolveValueSymbol(n);
    const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return decl !== undefined && ts.isVariableDeclaration(decl) && jsLetWidened(L, decl);
  }

  /** A READ of a widened JS let stays checked-dynamic. The checker types
   * every read of a non-union `let` by its declaration, so `ms.length` after
   * `ms = str` reads `number`, and maybeNarrow's scalar bridge would validate
   * the string against number and throw. The dyn value is the truth; its
   * member and operator reads go through the dyn paths. */
  export function jsLetReadStaysDyn(L: Lowerer, node: ts.Node): boolean {
    return widenedJsLetOf(L, node) || widenedCallBindingRead(L, node) || callOfWidenedLetReturner(L, node) || widenedJsDocParamRead(L, node) || widenedUnionParamRead(L, node);
  }

/** A read of a parameter whose JSDoc scalar claim the program does not prove (jsdoc-param-plan.ts): the checked-dynamic value itself, as for a widened let. */
  function widenedJsDocParamRead(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n)) return false;
    const sym = L.resolveValueSymbol(n);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return d !== undefined && ts.isParameter(d) && JSDOC_PARAM_PLANS.has(d);
  }

/** A read of a parameter that paramOfDisagreeingUnion made checked-dynamic. */
  function widenedUnionParamRead(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n)) return false;
    const sym = L.resolveValueSymbol(n);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return d !== undefined && ts.isParameter(d) && paramOfDisagreeingUnion(L, d);
  }

/** A read of a binding that holds a widened call's result (jsWidenedCallBinding): the dyn value itself, as for a widened let. */
  function widenedCallBindingRead(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n)) return false;
    const sym = L.resolveValueSymbol(n);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    return d !== undefined && ts.isVariableDeclaration(d) && jsWidenedCallBinding(L, d);
  }

    /** `f(...)` where `f` is a JS function declaration, or a const bound to a function/arrow expression, that RETURNS a widened binding
   * (returnsWidenedJsLet): its result is the checked-dynamic value itself, so the checker's declared scalar is no proof of its kind. */
  function callOfWidenedLetReturner(L: Lowerer, node: ts.Node): boolean {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false;
    const sym = L.resolveValueSymbol(n.expression);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (d === undefined) return false;
    if (ts.isFunctionDeclaration(d)) return returnsWidenedJsLet(L, d);
    if (ts.isVariableDeclaration(d) && d.initializer !== undefined) {
      let init: ts.Node = d.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return returnsWidenedJsLet(L, init);
    }
    return false;
  }

  /** An unannotated JS function that RETURNS a widened let (`return ms`):
   * the checker types the return by the declaration (number), so the return
   * slot is checked-dynamic instead, and the value is returned as it is. */
  export function returnsWidenedJsLet(L: Lowerer, fn: ts.SignatureDeclaration): boolean {
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (fn.type !== undefined || !isJsSourceFile(fn.getSourceFile()) || body === undefined) return false;
    if (!ts.isBlock(body)) return widenedJsLetOf(L, body);
    // Iterative, nested functions skipped (their returns are their own).
    const todo: ts.Node[] = [body];
    while (todo.length > 0) {
      const n = todo.pop()!;
      if (n !== body && ts.isFunctionLike(n)) continue;
      if (ts.isReturnStatement(n) && n.expression !== undefined && widenedJsLetOf(L, n.expression)) return true;
      n.forEachChild((c) => { todo.push(c); });
    }
    return false;
  }

/** Strips the value-preserving wrappers off an expression: parens,
   * non-null assertions, `as`/`satisfies`/angle-bracket casts. What
   * remains is the expression that actually evaluates. */
  export function stripValueWrappers(e: ts.Expression): ts.Expression {
    let v: ts.Expression = e;
    for (;;) {
      if (
        ts.isParenthesizedExpression(v) || ts.isNonNullExpression(v) ||
        ts.isAsExpression(v) || ts.isSatisfiesExpression(v) || ts.isTypeAssertion(v)
      ) {
        v = v.expression;
        continue;
      }
      return v;
    }
  }

/** The nullish unit `e` provably evaluates to: a bare null/undefined
   * literal (assertion-wrapped — `null as any`, `null!`), or a read of a
   * registered NULLISH binding (nullishGenericBindingUnitOf). Null when
   * the value could be anything else. */
  export function nullishExprUnitOf(L: Lowerer, e: ts.Expression): "null" | "undefined" | null {
    const v = stripValueWrappers(e);
    if (v.kind === ts.SyntaxKind.NullKeyword) return "null";
    if (ts.isIdentifier(v)) {
      if (v.text === "undefined" && (L.typeOf(v).flags & ts.TypeFlags.Undefined) !== 0) {
        return "undefined";
      }
      return nullishValueUnitOf(L, L.resolveValueSymbol(v));
    }
    return null;
  }

/** The nullish unit a binding provably holds FOREVER, by VALUE alone: its
   * initializer is nullish (`const i: I<A & B> = null as any`) and every
   * write in its declaring file is nullish too (`a = b` where b is
   * another nullish binding). No type condition — callers add their own
   * (nullishGenericBindingUnitOf gates the no-storage family on
   * unmappable types; the generic-method call path rescues its fence with
   * the value fact alone). Cached per symbol; the pre-seeded null entry
   * guards probe cycles (mutually-assigned bindings resolve link by link,
   * declaration order). */
  export function nullishValueUnitOf(L: Lowerer, sym: ts.Symbol | null): "null" | "undefined" | null {
    if (!sym) return null;
    const cached = L.nullishBindings.get(sym);
    if (cached !== undefined) return cached;
    L.nullishBindings.set(sym, null); // cycle guard: self-referential probes answer non-qualifying
    const decl = L.checker.valueDeclarationOf(sym);
    // Statement-position declarators only: a for-loop head (`for (let x =
    // null as any; ...)`) declares a LOCAL with per-iteration semantics —
    // lowerVarDeclList's contract requires a lowered statement for it, so
    // the no-storage family never claims it.
    if (
      !decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
      decl.getSourceFile().isDeclarationFile || decl.initializer === undefined ||
      !ts.isVariableStatement(decl.parent.parent)
    ) {
      return null;
    }
    const unit = nullishExprUnitOf(L, decl.initializer);
    if (unit === null) return null;
    // Bindings with a CHECKED-DYNAMIC fallback (`const maybe: any =
    // undefined`, JS inference residue) keep that story: the dyn world
    // already holds null/undefined correctly and serves every read form
    // (optional chains included) — this family exists for types with NO
    // other home.
    if (dynFallbackType(L, decl.name, L.checker.getTypeOfSymbol(sym)) !== null) return null;
    if (!allWritesNullish(L, sym, decl)) return null;
    // A use inside a class HERITAGE clause (`class X extends Mixin(...)`)
    // declines the whole family: heritage resolution is structural (the
    // mixin machinery can pin the instantiation from the ARGUMENT class
    // expression without ever reading the callee binding), so a claimed
    // nullish callee would compile a working class where Node throws
    // "Mixin is not a function" evaluating the extends expression. The
    // declaration keeps its type fence instead.
    if (usedInHeritageClause(L, sym)) return null;
    L.nullishBindings.set(sym, unit);
    return unit;
  }

/** True when any identifier resolving to `sym` sits inside a class
   * heritage clause anywhere in the program. */
  function usedInHeritageClause(L: Lowerer, sym: ts.Symbol): boolean {
    const symText = sym.name;
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (
        ts.isIdentifier(n) && n.text === symText &&
        L.resolveValueSymbol(n) === sym
      ) {
        for (let p: ts.Node | undefined = n.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
          if (ts.isHeritageClause(p)) {
            found = true;
            return;
          }
        }
        return;
      }
      n.forEachChild(visit);
    };
    for (const file of L.program.getSourceFiles()) {
      if (found) break;
      if (file.isDeclarationFile) continue;
      file.forEachChild(visit);
    }
    return found;
  }

/** nullishValueUnitOf gated on a declared type that CANNOT hold the
   * value — the NO-STORAGE family: an unmappable type has no other story,
   * and a RECORD-mapped one (`const i: I<A & B> = null as any` — an
   * interface whose members are all generic signatures interns an empty
   * shape) has a slot null can never inhabit, so storing would throw the
   * representation error where Node stores null silently. Either way the
   * declaration emits nothing and reads know the value. Null-tolerant
   * mappings (unions with a null/undefined arm, dyn) keep their real
   * storage and every ordinary lowering. */
  export function nullishGenericBindingUnitOf(L: Lowerer, sym: ts.Symbol | null): "null" | "undefined" | null {
    if (!sym) return null;
    // The VALUE probe first — it is purely syntactic, so no checker type
    // query runs for the overwhelmingly common non-nullish declarations
    // (a query can even panic upstream — the 1e999 checker bug).
    const unit = nullishValueUnitOf(L, sym);
    if (unit === null) return null;
    const mapped = L.mapTypeOf(L.checker.getTypeOfSymbol(sym));
    if (mapped !== null) {
      // Only a shape with no DATA slot qualifies among record mappings —
      // the all-generic-signature interface (`I<A & B>`). A record with
      // DATA fields (`const value: { inner: number | string } = null as
      // any`) keeps its real storage and every ordinary lowering: its
      // reads flow through positions (comma chains, call arguments) the
      // no-storage read paths never claim, so claiming the binding would
      // fence working programs.
      //
      // "No data slot" USED TO BE SPELLED "no fields at all", and those
      // were the same sentence only while a generic member could never
      // map: `I<A & B>` interned an EMPTY struct because every one of its
      // members had left the shape. Now that a generic member's
      // constraint is read at its INSTANTIATION, `I<{ x: number }>` keeps
      // a real `fn` closure slot — and a slot is not a reason to store
      // null, it is the same interface it always was. Reading the
      // question off the DECLARED TYPE instead of the field count says so
      // directly: every property is a generic callable member, so no
      // property is data, so there is nothing for null to fail to be.
      // (Without this, corpus 2594's `const i: I<{x:number}> = null as
      // any` stored into the slot and threw the representation error
      // where Node throws a catchable TypeError at the READ.)
      if (mapped.kind !== "record") return null;
      const shape = L.shapes.get(mapped.shapeId);
      if (!shape || shape.tuple !== undefined || shape.indexValue !== undefined) return null;
      if (shape.fields.length > 0) {
        const props = L.checker.getPropertiesOfType(L.checker.getTypeOfSymbol(sym));
        if (props.length === 0) return null;
        if (!props.every((p) => isGenericCallableMemberType(L.checker.getTypeOfSymbol(p), L.checker))) {
          return null;
        }
      }
    }
    return unit;
  }

/** True when every write of `sym` in its declaring file is a plain `x =
   * <nullish>` assignment — the discipline that keeps a nullish binding's
   * value knowable. Compound assignments, ++/--, for-in/of cursors, and
   * destructuring targets all disqualify. */
  function allWritesNullish(L: Lowerer, sym: ts.Symbol, decl: ts.Node): boolean {
    const symText = sym.name;
    const namesSym = (e: ts.Node): boolean =>
      ts.isIdentifier(e) && e.text === symText && L.resolveValueSymbol(e) === sym;
    let ok = true;
    const visit = (n: ts.Node): void => {
      if (!ok) return;
      if (ts.isBinaryExpression(n)) {
        const k = n.operatorToken.kind;
        if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
          let lhs: ts.Expression = n.left;
          while (ts.isParenthesizedExpression(lhs)) lhs = lhs.expression;
          if (namesSym(lhs)) {
            if (k !== ts.SyntaxKind.EqualsToken || nullishExprUnitOf(L, n.right) === null) ok = false;
          } else if (ts.isArrayLiteralExpression(lhs) || ts.isObjectLiteralExpression(lhs)) {
            const walk = (m: ts.Node): void => {
              if (namesSym(m)) ok = false;
              else m.forEachChild(walk);
            };
            walk(lhs);
          }
        }
      } else if (
        (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        let op: ts.Expression = n.operand as ts.Expression;
        while (ts.isParenthesizedExpression(op)) op = op.expression;
        if (namesSym(op)) ok = false;
      } else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) {
        let t: ts.Node = n.initializer;
        while (ts.isParenthesizedExpression(t as ts.Expression)) t = (t as ts.ParenthesizedExpression).expression;
        if (namesSym(t)) ok = false;
      }
      n.forEachChild(visit);
    };
    decl.getSourceFile().forEachChild(visit);
    return ok;
  }

/** A VALUE-ONLY expression: materializing it has no observable effect
   * beyond the value itself — function/arrow literals, class-free
   * literals, nullish units. The dead-binding rule's purity test: Node
   * builds the value and drops it, so skipping the build entirely is
   * unobservable. Bare identifier reads stay OUT (a read above a `let`
   * declaration is a TDZ throw Node WOULD serve). */
  function sideEffectFreeValueExpr(L: Lowerer, e: ts.Expression): boolean {
    const v = stripValueWrappers(e);
    if (ts.isArrowFunction(v) || ts.isFunctionExpression(v)) return true;
    if (ts.isLiteralExpression(v) || v.kind === ts.SyntaxKind.NullKeyword ||
        v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword) {
      return true;
    }
    if (ts.isIdentifier(v) && v.text === "undefined" && (L.typeOf(v).flags & ts.TypeFlags.Undefined) !== 0) {
      return true;
    }
    return false;
  }

/** True when `sym` — a binding whose type has NO static mapping — is DEAD:
   * never read anywhere in the program, not exported through a specifier,
   * declared with no initializer or a side-effect-free one, and written
   * (if at all) only by plain assignments of side-effect-free values. Node
   * materializes those values and drops them — zero observable effect —
   * so the declaration and its writes lower to NOTHING instead of fencing
   * on a type the program never consumes (`var xs2: typeof Array;`, the
   * write-only `var f2: { <T, U>(x: T, y: U): T }`). TS program files
   * only: JS bindings keep their checked-dynamic fallbacks. Positive
   * answers register in L.deadBindings (the assignment lowering skips
   * writes by the same set). */
  export function deadUnmappableBinding(L: Lowerer, sym: ts.Symbol | null, decl: ts.VariableDeclaration): boolean {
    if (!sym) return false;
    if (L.deadBindings.has(sym)) return true;
    if (!ts.isIdentifier(decl.name)) return false;
    // Statement-position declarators only: a for-loop head (`for (let x;
    // false;) {}`) declares a LOCAL with per-iteration semantics —
    // lowerVarDeclList's contract requires a lowered statement for it, so
    // the no-storage family never claims it (catch bindings sit outside a
    // variable statement too and stay out the same way).
    if (!ts.isVariableStatement(decl.parent.parent)) return false;
    const sf = decl.getSourceFile();
    if (sf.isDeclarationFile || isJsSourceFile(sf)) return false;
    if (decl.initializer !== undefined && !sideEffectFreeValueExpr(L, decl.initializer)) return false;
    // Exported bindings stay out: a library build's exports are consumed
    // from outside the graph, and export specifiers double as reads.
    if (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export) return false;
    // The type gate LAST among the cheap checks: querying the checker for
    // a type is the expensive step (and can panic upstream — the 1e999
    // bug), so only survivors of the syntactic filters pay it. Mappable
    // types keep their real storage.
    if (L.mapTypeOf(L.checker.getTypeOfSymbol(sym)) !== null) return false;
    const symText = sym.name;
    const namesSym = (e: ts.Node): boolean =>
      ts.isIdentifier(e) && e.text === symText && L.resolveValueSymbol(e) === sym;
    let dead = true;
    const visit = (n: ts.Node): void => {
      if (!dead) return;
      if (ts.isIdentifier(n) && n.text === symText) {
        // Declaration-name occurrences are not reads.
        if (n.parent !== undefined && ts.isVariableDeclaration(n.parent) && n.parent.name === n) {
          n.forEachChild(visit);
          return;
        }
        // A plain-assignment LHS is a WRITE — dead only when the RHS
        // builds no observable effect (the value is dropped with the
        // binding).
        const p = n.parent;
        if (
          p !== undefined && ts.isBinaryExpression(p) &&
          p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.left === n
        ) {
          if (!namesSym(n)) return;
          if (!sideEffectFreeValueExpr(L, p.right)) dead = false;
          return;
        }
        // Import/export specifiers, and every other occurrence, count as
        // reads.
        if (namesSym(n)) dead = false;
        return;
      }
      n.forEachChild(visit);
    };
    for (const file of L.program.getSourceFiles()) {
      if (!dead) break;
      if (file.isDeclarationFile) continue;
      file.forEachChild(visit);
    }
    if (dead) L.deadBindings.add(sym);
    return dead;
  }

/** The generic function-like INITIALIZER behind a binding declaration —
   * `const f = <T>(x: T) => x` or `const f = function g<T>(x: T) {...}`
   * (parens stripped). Null when the declaration isn't that shape; the
   * SHAPE only — whether the binding qualifies (module scope, never
   * reassigned) is bindingGenericFnInfoOf's business. */
  export function bindingGenericFnNodeOf(decl: ts.VariableDeclaration): ts.FunctionExpression | ts.ArrowFunction | null {
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
    // Assertion wrappers strip like parens: `const r = (<T>(x: T) => x) as
    // Mapper` evaluates the arrow — the cast only renames its type.
    const init = stripValueWrappers(decl.initializer);
    if (
      (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
      init.typeParameters !== undefined && init.body !== undefined
    ) {
      return init;
    }
    return null;
  }

/** The CONTEXTUAL twin of bindingGenericFnNodeOf: `const g: Mapper = (x)
   * => x` where `type Mapper = <T>(x: T) => T` — the initializer declares
   * no type parameters of its own, but the ANNOTATION's one call signature
   * does, and the checker types the arrow's parameters by those (`x: T`).
   * Such a binding monomorphizes exactly like `const g = <T>(x: T) => x`;
   * bindingGenericFnInfoOf reads the type parameters off the annotation's
   * signature. Null when the shape doesn't match (a concrete annotation, a
   * generic arrow — the syntactic probe's case, an overloaded alias). */
  export function bindingContextualGenericFnNodeOf(L: Lowerer, decl: ts.VariableDeclaration): ts.FunctionExpression | ts.ArrowFunction | null {
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
    // The generic signature can arrive as an ANNOTATION or as a type
    // ASSERTION on the initializer (`var r = < <T>(x: T) => T >((x) => x)`
    // — the checker contextually types the operand's parameters by the
    // asserted signature exactly like an annotation would).
    const asserted =
      ts.isAsExpression(decl.initializer) || ts.isTypeAssertion(decl.initializer);
    if (decl.type === undefined && !asserted) return null;
    const init = stripValueWrappers(decl.initializer);
    if (
      !(ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ||
      init.typeParameters !== undefined || init.body === undefined
    ) {
      return null;
    }
    const sigs = L.checker.getCallSignatures(L.typeOf(decl.name));
    if (sigs.length !== 1 || sigs[0]!.getTypeParameters().length === 0) return null;
    return init;
  }

/** The interned GenericFnInfo for one generic arrow/function-expression
   * binding initializer, with the supportability fences applied ONCE per
   * declaration: the binding must sit at module scope (the compiled
   * instances are plain module functions — an enclosing frame would need
   * captures) and must provably HOLD the initializer once initialized — a
   * const, or a let/var nothing in its declaring file ever writes (ESM
   * import bindings are read-only, so the file scan is the whole story;
   * observing the UNINITIALIZED state needs a hoisted early call, the
   * same temporal hole const TDZ leaves — the object-literal generic-
   * method receiver stance). Successful registration enters the info
   * in genericFnsBySymbol under the binding's symbol — and under a named
   * function expression's own inner name (it binds itself inside the
   * body, the class-expression rule) — so every genericFnOf consumer
   * (calls, pinned values, instantiation expressions, namespace and CJS
   * member paths) resolves it like a top-level generic declaration. */
  export function bindingGenericFnInfoOf(L: Lowerer, decl: ts.VariableDeclaration,
    fnNode: ts.FunctionExpression | ts.ArrowFunction,): GenericFnInfo {
    const existing = L.bindingGenericFns.get(fnNode);
    if (existing) return existing;
    const name = (decl.name as ts.Identifier).text;
    if (fnNode.asteriskToken) L.unsupported("SC1071", fnNode);
    for (let n: ts.Node = decl.parent; n !== undefined && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isFunctionLike(n)) {
        L.unsupported(
          "SC1090",
          fnNode,
          `generic arrow/function-expression bindings declared inside functions (the compiled instantiations of '${name}' are module functions and cannot capture the enclosing frame — declare the binding at module scope)`,
        );
      }
    }
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) L.unsupported("SC1090", decl.name, "this binding form");
    const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
    // Merged `var` redeclarations (`var f = <T>...; var f = ...`) are one
    // symbol with several initializers — writes the assignment scan never
    // sees; they fence exactly like a reassignment.
    const redeclared = L.checker
      .declarationsOf(sym)
      .some((d) => d !== decl && ts.isVariableDeclaration(d) && d.initializer !== undefined);
    if (!isConst && (redeclared || !bindingNeverReassigned(L, sym, decl))) {
      L.unsupported(
        "SC1090",
        decl.name,
        `generic function values in reassigned bindings (calls of '${name}' resolve statically against this initializer, so the binding must provably hold it — a const, or a let/var nothing in its declaring file writes)`,
      );
    }
    const typeParams: ts.Symbol[] = [];
    if (fnNode.typeParameters !== undefined) {
      for (const tp of fnNode.typeParameters) {
        const tpSym = L.checker.getSymbolAtLocation(tp.name);
        if (!tpSym) L.unsupported("SC1090", fnNode, "this function form");
        typeParams.push(tpSym);
      }
    } else {
      // The CONTEXTUAL shape (bindingContextualGenericFnNodeOf): the type
      // parameters live on the annotation's one call signature, and the
      // checker types the initializer's parameters by them — the same
      // symbols the instance bodies resolve through.
      const sigs = L.checker.getCallSignatures(L.typeOf(decl.name));
      const tps = sigs.length === 1 ? sigs[0]!.getTypeParameters() : [];
      if (tps.length === 0) L.unsupported("SC1090", fnNode, "this function form");
      for (const tp of tps) {
        const tpSym: ts.Symbol | undefined = tp.getSymbol();
        if (!tpSym) L.unsupported("SC1090", fnNode, "this function form");
        typeParams.push(tpSym);
      }
    }
    // Only NAME syntax is checkable here; optional/default/rest shapes are
    // computed per instantiation from the resolved signature — exactly
    // collectGenericSignature's rule, binding patterns included.
    for (const param of fnNode.parameters) {
      if (!ts.isIdentifier(param.name) && !ts.isObjectBindingPattern(param.name) && !ts.isArrayBindingPattern(param.name)) {
        L.unsupported("SC1031", param);
      }
    }
    const stmt = decl.parent.parent; // declarator → list → statement (nsPathPrefix wants the statement)
    const info: GenericFnInfo = {
      decl: fnNode,
      baseName: name,
      qualifiedName: L.qualify(decl.getSourceFile(), nsPathPrefix(stmt, decl) + name),
      typeParams,
      instances: new Map(),
    };
    L.bindingGenericFns.set(fnNode, info);
    L.genericFnsBySymbol.set(sym, info);
    if (ts.isFunctionExpression(fnNode) && fnNode.name !== undefined) {
      const inner = L.checker.getSymbolAtLocation(fnNode.name);
      if (inner) L.genericFnsBySymbol.set(inner, info);
    }
    return info;
  }

/** `const h = id` — a binding ALIASING a generic function (a top-level
   * declaration, a registered generic binding, or another alias — resolved
   * left to right in declaration order). The alias registers the SAME info
   * under its own symbol, so calls (`h(3)`) and pinned values (`take(h)`)
   * resolve exactly like the target's own name, and the binding itself has
   * no runtime value (a generic function value cannot materialize). Claims
   * only bindings whose OWN type still keeps type parameters — a
   * concrete-annotated alias (`const h: (x: number) => number = id`) is a
   * pinned VALUE, the existing lowerGenericFnValue story. Null when the
   * shape doesn't match or the target isn't a registered generic; fences
   * (reassignment, var redeclaration) report by name inside. */
  export function bindingGenericFnAliasInfoOf(L: Lowerer, decl: ts.VariableDeclaration): GenericFnInfo | null {
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isIdentifier(init)) return null;
    const target = genericFnOf(L, init);
    if (!target) return null;
    // A concrete annotation pins one signature — that value story
    // (lowerGenericFnValue at the reference) stays untouched.
    const ownSigs = L.checker.getCallSignatures(L.typeOf(decl.name));
    if (ownSigs.length === 0 || !ownSigs.every((s) => s.getTypeParameters().length > 0)) return null;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) return null;
    const existing = L.genericFnsBySymbol.get(sym);
    if (existing) return existing;
    const name = decl.name.text;
    const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
    // The same holds-it-forever discipline as generic arrow bindings:
    // calls through the alias resolve statically against the target, so
    // nothing may ever rebind it (merged `var` redeclarations included).
    const redeclared = L.checker
      .declarationsOf(sym)
      .some((d) => d !== decl && ts.isVariableDeclaration(d) && d.initializer !== undefined);
    if (!isConst && (redeclared || !bindingNeverReassigned(L, sym, decl))) {
      L.unsupported(
        "SC1090",
        decl.name,
        `generic function values in reassigned bindings (calls of '${name}' resolve statically against this initializer, so the binding must provably hold it — a const, or a let/var nothing in its declaring file writes)`,
      );
    }
    L.genericFnsBySymbol.set(sym, target);
    return target;
  }

/** Static resolution stands in for the receiver's runtime value, so an
   * object-literal generic-method receiver must provably HOLD the defining
   * literal: a direct read of a binding whose initializer IS that literal
   * and that nothing ever reassigns — a const, or a let with no write in
   * its declaring file (ESM import bindings are read-only, so the file
   * scan is the whole story). The read is pure — call and value sites skip
   * evaluating it entirely. A reassignable binding could hold a
   * structurally identical literal with a DIFFERENT body, which static
   * resolution would silently miss. */
  export function requireObjLitGenericReceiver(L: Lowerer, blame: ts.Node, recvExpr: ts.Expression,
    literal: ts.ObjectLiteralExpression, name: string,): void {
    let recv: ts.Expression = recvExpr;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    const fenceReceiver: () => never = () =>
      L.unsupported(
        "SC1090",
        blame,
        `reaching the object-literal generic method '${name}' through this receiver (resolution is static, so the receiver must be a never-reassigned binding initialized with the defining literal)`,
      );
    if (!ts.isIdentifier(recv)) fenceReceiver();
    const recvSym = L.resolveValueSymbol(recv);
    const recvDecl = recvSym ? L.checker.valueDeclarationOf(recvSym) : undefined;
    if (
      !recvDecl || !ts.isVariableDeclaration(recvDecl) ||
      !ts.isVariableDeclarationList(recvDecl.parent) ||
      recvDecl.initializer === undefined
    ) {
      fenceReceiver();
    }
    if (
      (recvDecl.parent.flags & ts.NodeFlags.Const) === 0 &&
      !bindingNeverReassigned(L, recvSym!, recvDecl)
    ) {
      fenceReceiver();
    }
    let init: ts.Expression = recvDecl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (init !== literal) fenceReceiver();
  }

/** `o.m(args)` where `m` is an object-literal GENERIC method (own type
   * parameters — the member is excluded from the record shape, see
   * isGenericCallableMemberType): monomorphized per call site against the
   * DEFINING literal's declaration, exactly like top-level generic
   * functions. Resolution is static, so the receiver must provably BE the
   * defining literal: a const binding whose initializer is that literal,
   * read directly. The receiver read is pure and the compiled instance is
   * a plain module function (no `this`, fenced), so the call lowers to a
   * direct `call` of the instance with the receiver unevaluated. Claims
   * every call whose member is generic-callable — lowering it or fencing
   * with a named message. */
  /** URL.revokeObjectURL() with NO argument: Node's ERR_MISSING_ARGS
   * throws before the registry lookup, so the zero-argument contract is
   * exact without any blob machinery. The one-argument form (Node's
   * silent no-op for unregistered ids) and createObjectURL keep their
   * fences — a compiled program has no blob registry to consult. */
  function lowerUrlStaticCall(L: Lowerer, call: ts.CallExpression, callee: ts.Expression): IrExpr | null {
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined) return null;
    if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "URL") return null;
    if (callee.name.text !== "revokeObjectURL" || call.arguments.length !== 0) return null;
    const sym = L.resolveValueSymbol(callee.expression);
    if (!sym || !L.isStdlibSymbol(sym)) return null;
    return nodeThrowExpr(1, "ERR_MISSING_ARGS", 'The "url" argument must be specified', VOID, locOf(call));
  }

  const SP_BRAND_METHODS = new Set([
    "append", "delete", "get", "getAll", "has", "set", "sort",
    "forEach", "keys", "values", "entries", "toString",
  ]);

  /** False only when `e` provably names a function that cannot read the receiver it is called with: a function declaration, function
   * expression or arrow function (directly or through a const binding) whose text holds no `this`. Everything else (methods, parameters of
   * function type, imported or computed values) may. */
  function fnValueMayReadThis(L: Lowerer, e: ts.Expression): boolean {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (ts.isArrowFunction(x)) return false;
    if (ts.isFunctionExpression(x)) return x.getText().includes("this");
    if (!ts.isIdentifier(x)) return true;
    const sym = L.resolveValueSymbol(x) ?? L.checker.getSymbolAtLocation(x);
    if (sym === undefined || sym === null) return true;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return true;
    const d = decls[0]!;
    if (ts.isFunctionDeclaration(d)) return d.getText().includes("this");
    if (ts.isVariableDeclaration(d) && d.initializer !== undefined && (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) !== 0) {
      let i: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(i)) i = i.expression;
      if (ts.isArrowFunction(i)) return false;
      if (ts.isFunctionExpression(i)) return i.getText().includes("this");
    }
    return true;
  }

  /** `Math.max.apply(thisArg, xs)` / `Math.min.apply(null, xs)` / `Math.max.call(thisArg, a, b)`: Math's functions never read their receiver,
   * so the borrow is the spread call (`Math.max(...xs)`) with the receiver evaluated for its effects: the same runtime folds
   * (math.maxArr / math.minArr over the array, math.max / math.min over scalars), NaN and signed-zero exact. `.apply` takes a number[] (or
   * nothing); a list built any other way keeps the fence. */
  function lowerMathMinMaxBorrowedCall(L: Lowerer, call: ts.CallExpression, access: ts.Expression): IrExpr | null {
    if (!ts.isPropertyAccessExpression(access) || (access.name.text !== "apply" && access.name.text !== "call")) return null;
    let fnExpr: ts.Expression = access.expression;
    while (ts.isParenthesizedExpression(fnExpr)) fnExpr = fnExpr.expression;
    if (!ts.isPropertyAccessExpression(fnExpr) || (fnExpr.name.text !== "max" && fnExpr.name.text !== "min")) return null;
    if (!ts.isIdentifier(fnExpr.expression) || !L.isStdlibGlobal(fnExpr.expression, "Math")) return null;
    if (call.arguments.length < 1 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
    const isApply = access.name.text === "apply";
    if (isApply && call.arguments.length > 2) return null;
    const loc = locOf(call);
    const name = fnExpr.name.text;
    const arrFn: IrLibFn = name === "max" ? "math.maxArr" : "math.minArr";
    const scalarFn: IrLibFn = name === "max" ? "math.max" : "math.min";
    // `Math` itself as the receiver (`Math.min.apply(Math, xs)`): the namespace has no value form, and the receiver is never read.
    const arg0 = call.arguments[0]!;
    const thisIr: IrExpr = ts.isIdentifier(arg0) && L.isStdlibGlobal(arg0, "Math")
      ? { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }
      : L.lowerExpr(arg0);
    let result: IrExpr;
    if (isApply) {
      if (call.arguments.length === 1) {
        result = { kind: "numLit", value: name === "max" ? -Infinity : Infinity, type: F64, loc };
      } else {
        const lst = call.arguments[1]!;
        let inner: ts.Expression = lst;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        const src = ts.isArrayLiteralExpression(inner) ? L.lowerExprExpecting(lst, arrayOf(F64)) : L.lowerExpr(lst);
        if (src.type.kind !== "array" || src.type.elem.kind !== "f64") return null;
        result = { kind: "libCall", fn: arrFn, args: [src], type: F64, loc };
      }
    } else {
      const ops = call.arguments.slice(1).map((a) => L.lowerExprExpecting(a, F64));
      if (ops.length === 0) {
        result = { kind: "numLit", value: name === "max" ? -Infinity : Infinity, type: F64, loc };
      } else {
        result = ops.reduce((acc, o) => ({ kind: "libCall", fn: scalarFn, args: [acc, o], type: F64, loc }) as IrExpr);
      }
    }
    if (droppableStatic(thisIr)) return result;
    return { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: thisIr, loc }], result, type: F64, loc };
  }

  /** `Array.prototype.<m>` written as a member access (the stdlib's), or null: the method name. */
  function arrayProtoMemberName(L: Lowerer, e: ts.Expression): string | null {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (!ts.isPropertyAccessExpression(x) || !ts.isPropertyAccessExpression(x.expression)) return null;
    const proto = x.expression;
    if (!ts.isIdentifier(proto.expression) || proto.expression.text !== "Array" || proto.name.text !== "prototype") return null;
    return L.isStdlibMember(x) ? x.name.text : null;
  }

  /** `var slice = Array.prototype.slice` (never reassigned, one declaration): the method name the alias borrows. The hoisted-alias spelling
   * every small JavaScript library uses; its `.call(recv, ...)` uses lower exactly like the member-access spelling. */
  function arrayProtoAliasMethod(L: Lowerer, e: ts.Identifier): string | null {
    const sym = L.resolveValueSymbol(e) ?? L.checker.getSymbolAtLocation(e);
    if (sym === undefined || sym === null) return null;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length !== 1) return null;
    const d = decls[0]!;
    if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || d.initializer === undefined) return null;
    const name = arrayProtoMemberName(L, d.initializer);
    if (name === null || !bindingNeverReassigned(L, sym, d)) return null;
    return name;
  }

  /** `Array.prototype.<m>.call(recv, ...args)`: a builtin Array method borrowed
   * through Function.prototype.call (the fence this arm sits ahead of named it as a
   * compiled function value). Node reads the receiver as an ARRAY-LIKE, so the receiver
   * is handed to the runtime as a checked-dynamic array (arrlike.from: a Buffer or typed
   * array becomes its elements, a checked-dynamic array is shared so a mutator writes
   * through), and the method then runs dynamically on that array. Only the receiver-first
   * `.call` spelling lowers; `.apply` and `.bind` keep their fences. */
  export function lowerArrayProtoBorrowedCall(L: Lowerer, call: ts.CallExpression, access: ts.Expression): IrExpr | null {
    if (!ts.isPropertyAccessExpression(access) || (access.name.text !== "call" && access.name.text !== "apply")) return null;
    const isApply = access.name.text === "apply";
    const borrowed = access.expression;
    const methodName = arrayProtoMemberName(L, borrowed) ?? (ts.isIdentifier(borrowed) ? arrayProtoAliasMethod(L, borrowed) : null);
    if (methodName === null) return null;
    if (call.arguments.length < 1 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
    // `.apply(recv)` and `.apply(recv, [a, b])` with a literal argument list spell the same borrow; a list built at run time has no static arity.
    let argNodes: readonly ts.Expression[] = call.arguments.slice(1);
    if (isApply) {
      if (call.arguments.length > 2) return null;
      if (call.arguments.length === 2) {
        const lst = call.arguments[1]!;
        if (!ts.isArrayLiteralExpression(lst) || lst.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))) return null;
        argNodes = lst.elements;
      }
    }
    const loc = locOf(call);
    const recv = L.lowerExprExpecting(call.arguments[0]!, DYN);
    const args = argNodes.map((a) => L.lowerExprExpecting(a, DYN));
    // A READ-ONLY method whose callback (if any) cannot observe the array argument may run on a COPY of an array-like (a string, a plain
    // object with `length` and dense indices): the copy is exact. A mutator, or a callback that could read its third (fourth, for reduce)
    // parameter, keeps scr_arrlike_from, whose receivers are the ones that are shared or elements-only.
    const name = methodName;
    const arrayArgAt = name === "reduce" || name === "reduceRight" ? 3 : 2;
    const cb = argNodes[0];
    const callbackSafe = (): boolean => {
      if (cb === undefined) return false;
      let f: ts.Expression = cb;
      while (ts.isParenthesizedExpression(f)) f = f.expression;
      if (!ts.isArrowFunction(f) && !ts.isFunctionExpression(f)) return false;
      return f.parameters.length <= arrayArgAt && !f.parameters.some((p) => p.dotDotDotToken !== undefined) &&
        !(ts.isFunctionExpression(f) && /\barguments\b/.test(f.body.getText()));
    };
    const READ_NO_CB = new Set(["slice", "indexOf", "lastIndexOf", "includes", "join", "at"]);
    const READ_CB = new Set(["map", "filter", "forEach", "some", "every", "reduce", "reduceRight", "find", "findIndex", "findLast", "findLastIndex"]);
    const readOnly = READ_NO_CB.has(name) || (READ_CB.has(name) && callbackSafe());
    const arr: IrExpr = { kind: "libCall", fn: readOnly ? "arrlike.fromRead" : "arrlike.from", args: [recv], type: DYN, loc };
    return { kind: "dynInvoke", recv: arr, method: methodName, calleeName: borrowed.getText(), args, type: DYN, loc };
  }

  /** A method call on a class instance read through a NULLABLE slot in JavaScript source (`this.shardedSubscribers.start()` where
   * the field is only assigned in another method, so its type is `Class | undefined`): Node throws its TypeError exactly when
   * the value IS the nil at run time and otherwise calls the method. The nil arm is tested and the call lowers against the
   * class arm (exprOverrides), as the nullable array receiver does. Only a pure receiver path (read twice) takes the guard. */
  function lowerNullableObjectMethodCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression): IrExpr | null {
    if (!isJsSourceFile(call.getSourceFile()) || call.questionDotToken !== undefined || access.questionDotToken !== undefined) return null;
    if (L.exprOverrides.has(access.expression)) return null;
    let recv: ts.Expression = access.expression;
    while (ts.isParenthesizedExpression(recv)) recv = recv.expression;
    const pure = (e: ts.Expression): boolean =>
      e.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(e) ||
      (ts.isPropertyAccessExpression(e) && e.questionDotToken === undefined && pure(e.expression));
    if (!pure(recv)) return null;
    const recvMap = L.mapTypeOf(L.typeOf(access.expression));
    if (recvMap?.kind !== "union") return null;
    const arms = L.unions.get(recvMap.unionId)?.arms ?? [];
    const objArms = arms.filter((a) => a.kind === "object");
    const nilArms = arms.filter((a) => a.kind === "nullT" || a.kind === "undefinedT");
    if (objArms.length !== 1 || nilArms.length !== 1 || arms.length !== 2) return null;
    const nilArm = nilArms[0]!;
    const nilTag = L.armTag(recvMap.unionId, nilArm);
    const objTag = L.armTag(recvMap.unionId, objArms[0]!);
    if (nilTag < 0 || objTag < 0) return null;
    const loc = locOf(call);
    const value = L.lowerExpr(access.expression);
    const narrowed: IrExpr = { kind: "unionNarrow", unionId: recvMap.unionId, tag: objTag, value, type: objArms[0]!, loc };
    L.exprOverrides.set(access.expression, narrowed);
    let inner: IrExpr | null;
    try {
      inner = lowerObjectMethodCall(L, call, access);
    } finally {
      L.exprOverrides.delete(access.expression);
    }
    if (inner === null) return null;
    const word = nilArm.kind === "nullT" ? "null" : "undefined";
    const cond: IrExpr = { kind: "unionIsTag", unionId: recvMap.unionId, tag: nilTag, negated: false, value, type: BOOL, loc };
    const thrown = nodeThrowExpr(1, "", `Cannot read properties of ${word} (reading '${access.name.text}')`, inner.type, loc);
    if (inner.type.kind === "void") {
      // A void call cannot be a ternary arm: the nil test runs first as a statement, then the call.
      const guard: IrExpr = {
        kind: "ternary",
        cond,
        then: nodeThrowExpr(1, "", `Cannot read properties of ${word} (reading '${access.name.text}')`, BOOL, loc),
        else_: { kind: "boolLit", value: false, type: BOOL, loc },
        type: BOOL,
        loc,
      };
      return { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: guard, loc }], result: inner, type: inner.type, loc };
    }
    return { kind: "ternary", cond, then: thrown, else_: inner, type: inner.type, loc };
  }

  /** `f.call(t, ...)` / `f.apply(t, [...])` where `f` is a compiled function value that is ALSO
   * undefined and/or null (unguarded: `(() => any) | undefined`, the shape of a descriptor's
   * optional `get`). Node reads `.call` off the receiver FIRST, so a nullish receiver throws
   * "Cannot read properties of <unit> (reading 'call')" before the thisArg and the arguments
   * evaluate; any other receiver is the guarded call. Lowered as: bind the receiver once, a tag
   * test per unit arm that throws Node's TypeError for that unit, and otherwise the existing
   * `.call`/`.apply` arm over the receiver re-read through the tag-checked function arm (the
   * checker's narrowing is the same bridge a guarded `if (f)` read takes). `?.call` keeps the
   * optional-chain lowering. Declines (null) leave the fence to name the spelling. */
  export function lowerNullableFnCallApply(L: Lowerer, call: ts.CallExpression, callee: ts.Expression): IrExpr | null {
    if (!ts.isPropertyAccessExpression(callee)) return null;
    const access = callee;
    const name = access.name.text;
    if ((name !== "call" && name !== "apply") || call.questionDotToken !== undefined) return null;
    if (L.chainHandled.has(access) || L.chainRecvByNode.has(access.expression)) return null;
    const optional = access.questionDotToken !== undefined;
    const recvNode = access.expression;
    // The receiver's VALUE is what Node reads `.call` from: parentheses, `as` and `!` wrap the same
    // value, so the union is lowered from the innermost operand. Lowering the cast itself would
    // trap a narrowing the runtime value does not satisfy (`(f as F).call` answered the wrong
    // message on main), where the unit tests below answer Node's TypeError.
    let valueNode: ts.Expression = recvNode;
    while (ts.isParenthesizedExpression(valueNode) || ts.isAsExpression(valueNode) || ts.isNonNullExpression(valueNode)) {
      valueNode = valueNode.expression;
    }
    const saved = L.diagSink;
    const captured: ScrDiagnostic[] = [];
    L.diagSink = captured;
    let recvIr: IrExpr | null = null;
    try {
      recvIr = L.lowerExpr(valueNode);
    } catch (e) {
      if (!(e instanceof PoisonError)) {
        L.diagSink = saved;
        throw e;
      }
    }
    L.diagSink = saved;
    if (recvIr !== null && captured.length === 0 && recvIr.type.kind === "func") {
      // The lowering already holds a plain function value (the representation cannot be nullish),
      // while the checker still types the receiver with an undefined arm (a JSDoc-typed binding
      // assigned a function). The value is never nullish, so the call is the plain call: the
      // receiver is re-lowered inside the body under the non-nullable type.
      const checkerT = L.typeOf(recvNode);
      if (L.checker.getNonNullableType(checkerT) !== checkerT && !L.chainNarrowedType.has(recvNode) && !L.chainRecvByNode.has(recvNode)) {
        L.chainNarrowedType.set(recvNode, L.checker.getNonNullableType(checkerT));
        L.chainHandled.add(access);
        try {
          return L.lowerExpr(call);
        } finally {
          L.chainHandled.delete(access);
          L.chainNarrowedType.delete(recvNode);
        }
      }
      return null;
    }
    if (recvIr === null || captured.length !== 0 || recvIr.type.kind !== "union") return null;
    const unionId = recvIr.type.unionId;
    const def = L.unions.get(unionId);
    if (!def) return null;
    const units = def.arms.filter((a) => isUnitType(a));
    const rest = def.arms.filter((a) => !isUnitType(a));
    if (units.length === 0 || rest.length !== 1 || rest[0]!.kind !== "func") return null;
    const loc = locOf(call);
    const tmp = L.declareHiddenLocal("%nullableCallee", recvIr.type);
    const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: recvIr.type, loc };
    // The checker still types the receiver with its undefined arm; the body reads it as the
    // non-nullable type the guard just proved (typeOf answers chainNarrowedType, as the `?.` path does).
    const narrowedWas = L.chainNarrowedType.has(recvNode);
    if (!narrowedWas) L.chainNarrowedType.set(recvNode, L.checker.getNonNullableType(L.checker.getTypeAtLocation(recvNode)));
    // `f?.call(...)`: the optional chain binds the receiver once and answers undefined when it is
    // nullish (the arguments do not evaluate); the body reads the bound arm through chainRecv.
    const chainId = `chain.${L.chainCounter++}`;
    const armRef: IrExpr = optional
      ? { kind: "chainRecv", id: chainId, type: rest[0]!, loc }
      : checkedArmBridge(L, ref, rest[0]!, loc);
    L.chainRecvByNode.set(recvNode, armRef);
    L.chainHandled.add(access);
    let body: IrExpr;
    try {
      body = L.lowerExpr(call);
    } finally {
      L.chainRecvByNode.delete(recvNode);
      L.chainHandled.delete(access);
      if (!narrowedWas) L.chainNarrowedType.delete(recvNode);
    }
    if (optional) {
      const chained = L.finishOptionalChain(call, chainId, ref, body, loc, false);
      return { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: tmp.id, init: recvIr, loc }], result: chained, type: chained.type, loc };
    }
    if (body.type.kind === "void") {
      // A ternary cannot carry a void arm, and a seqExpr cannot carry an if-statement. The guard is
      // a non-void ternary evaluated as a statement BEFORE the call (the throw comes first, the
      // arguments evaluate only past it), and the void call is the sequence's result.
      let guard: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
      for (const u of [...units].reverse()) {
        const tag = L.armTag(unionId, u);
        const test: IrExpr = { kind: "unionIsTag", unionId, tag, negated: false, value: ref, type: BOOL, loc };
        const unit = u.kind === "nullT" ? "null" : "undefined";
        const thrown = nodeThrowExpr(1, "", `Cannot read properties of ${unit} (reading '${name}')`, F64, loc);
        guard = { kind: "ternary", cond: test, then: thrown, else_: guard, type: F64, loc };
      }
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: tmp.id, init: recvIr, loc }, { kind: "exprStmt", expr: guard, loc }],
        result: body,
        type: VOID,
        loc,
      };
    }
    let out: IrExpr = body;
    for (const u of [...units].reverse()) {
      const tag = L.armTag(unionId, u);
      const test: IrExpr = { kind: "unionIsTag", unionId, tag, negated: false, value: ref, type: BOOL, loc };
      const unit = u.kind === "nullT" ? "null" : "undefined";
      const thrown = nodeThrowExpr(1, "", `Cannot read properties of ${unit} (reading '${name}')`, body.type, loc);
      out = { kind: "ternary", cond: test, then: thrown, else_: out, type: body.type, loc };
    }
    return { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: tmp.id, init: recvIr, loc }], result: out, type: body.type, loc };
  }

  export function lowerObjLitGenericMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(access, call)) return null;
    const name = access.name.text;
    // URLSearchParams method values through Function.prototype.call/apply
    // with a receiver that is provably NOT a URLSearchParams (the suite's
    // `params.append.call(undefined)` probes): the WHATWG brand check
    // throws ERR_INVALID_THIS before any argument conversion — the whole
    // call IS that throw. A receiver that IS searchParams-typed, or one
    // whose runtime kind is unknowable (dyn/'any'), keeps the fence.
    if (
      (name === "call" || name === "apply") &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.mapTypeOf(L.typeOf(access.expression.expression))?.kind === "searchParams" &&
      SP_BRAND_METHODS.has(access.expression.name.text) &&
      L.isStdlibMember(access.expression)
    ) {
      const thisArg = call.arguments[0];
      const thisT = thisArg ? L.mapTypeOf(L.typeOf(thisArg)) : { kind: "undefinedT" as const };
      const provablyNot =
        thisT !== null &&
        thisT.kind !== "searchParams" &&
        thisT.kind !== "dyn" &&
        thisT.kind !== "jsval" &&
        (!thisArg || ts.isIdentifier(thisArg) || ts.isLiteralExpression(thisArg) ||
          thisArg.kind === ts.SyntaxKind.UndefinedKeyword ||
          thisArg.kind === ts.SyntaxKind.NullKeyword ||
          isUnitType(thisT));
      if (provablyNot) {
        return nodeThrowExpr(
          1,
          "ERR_INVALID_THIS",
          'Value of "this" must be of type URLSearchParams',
          L.mapTypeOf(L.typeOf(call)) ?? VOID,
          locOf(call),
        );
      }
    }
    const recvT = L.typeOf(access.expression);
    const propSym = L.checker.getPropertyOfType(recvT, name);
    if (!propSym) return null;
    if (!isGenericCallableMemberType(L.checker.getTypeOfSymbol(propSym), L.checker)) return null;
    // A member that earned a real closure SLOT — its signature mapped at
    // the constraint instantiation, so the shape kept the field — is an
    // ORDINARY field call: decline here and let the record path read the
    // slot. Only a member the shape dropped needs static monomorphization.
    {
      const recvIr = L.mapTypeOf(recvT);
      if (
        recvIr?.kind === "record" &&
        L.shapes.get(recvIr.shapeId)?.fields.some((f) => f.name === name) === true
      ) {
        return null;
      }
    }
    // CLASS members belong to the class path (lowerClassGenericMethodCall
    // claimed compilable ones; a class that failed collection keeps its
    // own diagnostics and the generic method-call fence downstream).
    if (
      L.checker.declarationsOf(propSym).some(
        (d) => d.parent !== undefined && (ts.isClassDeclaration(d.parent) || ts.isClassExpression(d.parent)),
      )
    ) {
      return null;
    }
    // An INTERFACE-typed receiver over a class instance (`const r: Repo =
    // new MemRepo(); r.get(...)` — the declaration is signature-only, but
    // the receiver's exact class is statically proven and the binding
    // kept the class representation, genericIfaceBindingKeepsClass): the
    // call is a class generic-method call on that exact class. The
    // receiver must LOWER as the class — a record-held value (a `let`, a
    // produced value, a parameter) has already dropped it, and keeps the
    // named fence below.
    {
      const exact = exactInstanceClassOf(L, access.expression);
      const gfound = exact ? findGenericMethodOn(L, exact, name) : null;
      if (gfound && ts.isIdentifier(access.expression)) {
        const recv = L.lowerExpr(access.expression); // identifier reads are pure — no double evaluation
        if (recv.type.kind === "object") {
          return lowerClassGenericMethodCall(L, call, access, exact!, gfound, recv);
        }
      }
    }
    // The property symbol the CHECKER answers is the one the receiver's
    // TYPE declares, and for an annotated binding that is the interface's
    // MethodSignature — signature-only, no body, nothing to monomorphize.
    // The defining literal is still right there: `const c: I = { m<T>(x)
    // {...} }` is a never-reassigned const whose initializer declares the
    // body. Resolve through the RECEIVER when the type's own symbol has
    // none; requireObjLitGenericReceiver below then re-proves the receiver
    // IS that literal, so the annotation buys no laxity — it is the same
    // discipline the unannotated spelling already passes, and the two
    // spellings disagreeing was the whole defect (`{ m<T>(x) {...} }`
    // compiled and `const c: I = { m<T>(x) {...} }` did not).
    const found = objLitGenericFnNodeOf(L, propSym) ?? objLitGenericFnViaReceiver(L, access.expression, name);
    if (!found) {
      // `C.prototype.m.call(recv, a, b)` / `.apply(recv, [a, b])` over a method of C whose
      // untyped parameters make it a monomorphized generic: the method has no plain function
      // value (every call site instantiates it), but the call IS the direct, non-virtual call of
      // the declaring class's method on `recv`, instantiated over the arguments that follow it.
      const protoCall = lowerPrototypeGenericMethodCall(L, call, access, name);
      if (protoCall !== null) return protoCall;
      // Function.prototype.apply/call/bind spelled through a FUNCTION
      // receiver: compiled functions are direct calls with no runtime
      // `this`/arguments object to re-route — name the working spelling
      // instead of a class-receiver hint (or an SC2020 recitation) no
      // function value can follow. Before the stdlib decline: these ARE
      // stdlib members (CallableFunction), but the pointed message is
      // the honest one.
      // `f.bind(thisArg, ...bound)` on a function VALUE used to be an
      // ERASURE here — it compiled to `f`, dropping the receiver — on the
      // stated reason that "a compiled function value carries no runtime
      // `this` to re-route". That reason is false and has been since the
      // ambient-receiver window shipped: a plain JS function's `this` IS a
      // runtime read (`dyn.this` → scr_dyn_this_get), so the bound
      // receiver has somewhere to go. The erasure was a SILENT WRONG
      // ANSWER — invisible to the trap census, because an erasure emits no
      // trap. `bindThisClosure` is the real bound function; extra leading
      // arguments are partial application and ride the same wrapper.
      //
      // JAVASCRIPT call sites only, and the reason is not caution: in
      // TypeScript a plain function's `this` does not compile at all
      // (noImplicitThis makes it tsc's error, and the lowerer's SC1080
      // backs it), so no TS function value can observe a bound receiver
      // and the erasure there is SOUND — the only thing a wrapper would
      // add is an allocation and a lost function identity. The TS arm
      // keeps the old behavior, comment and all (corpus 2690).
      if (
        name === "bind" &&
        call.arguments.length >= 1 &&
        !call.arguments.some((a) => ts.isSpreadElement(a)) &&
        L.checker.getCallSignatures(recvT).length > 0
      ) {
        // A bind whose result is `any` / checked-dynamic (TypeScript types bind as `any`):
        // the runtime bind over the dyn target. Its bound function constructs through the
        // target with the bound arguments and ignores the bound receiver, exactly as Node
        // does, which a static bound closure cannot answer (the box would carry its code
        // but construct with the bound receiver). Measured in the reflectcall slice.
        // TypeScript types a bind with its partially applied signature, so the slot it lands in
        // decides: a contextual type that is checked-dynamic (`const f: any = g.bind(...)`, an
        // `any` member) takes the runtime bind.
        // `any` only, and only where the value is stored: a declaration or an assignment target
        // typed any. An argument to an untyped parameter keeps the static path (a dyn function
        // handed to a typed callee such as String.prototype.replace has no static form).
        const bindParent = call.parent;
        const isAnyTs = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.Any) !== 0;
        // An argument of a plain function call whose parameter is any (`register(1, f.bind(null, a))`
        // with an untyped parameter) is stored by that callee, so it takes the runtime bind too.
        // A method call on an any receiver (`s.replace(re, f.bind(...))`) keeps the static path.
        const argOfPlainCall =
          ts.isCallExpression(bindParent) && bindParent.arguments.includes(call) &&
          ts.isIdentifier(bindParent.expression) && (() => {
            const ctx = L.checker.getContextualType(call);
            return ctx !== undefined && isAnyTs(ctx);
          })();
        // Only a CONSTRUCTIBLE target needs the runtime bind: a static bound closure answers a
        // non-constructor (arrow, method, async, generator) exactly, and the runtime box of a
        // stored method would hold its receiver in a cycle (the bindmethod RC audit).
        const ctorTarget = bindValueTargetIsCtor(L, call);
        const dynSlot = ctorTarget && (
          (ts.isVariableDeclaration(bindParent) && bindParent.initializer === call &&
            isAnyTs(L.typeOf(bindParent.name))) ||
          (ts.isBinaryExpression(bindParent) && bindParent.right === call &&
            bindParent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            isAnyTs(L.typeOf(bindParent.left))) ||
          argOfPlainCall ||
          // A local holding the bind that escapes into checked-dynamic code (see bindLocalEscapesToDyn).
          (ts.isVariableDeclaration(bindParent) && bindParent.initializer === call &&
            bindLocalEscapesToDyn(L, bindParent)));
        if (dynSlot && call.arguments.every((a) => !ts.isSpreadElement(a))) {
          const target = L.lowerExprExpecting(access.expression, DYN);
          const ops: IrExpr[] = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
          return { kind: "dynInvoke", recv: target, method: "bind", calleeName: "bind", args: ops, type: DYN, loc: locOf(call) };
        }
        // `obj.method.bind(receiver)` on a CLASS METHOD (the coordinator
        // `.bind(this)` idiom): the method reference has no plain value, but
        // binding it to its OWN receiver IS a bound closure — capture the
        // receiver, call the method. Only when the bind argument names the
        // same receiver as the method access (both `this`, or the same
        // binding), so the closure's `this` is what .bind requests.
        if (call.arguments.length >= 1 && ts.isPropertyAccessExpression(access.expression)) {
          const methodAccess = access.expression;
          // A view of a class instance through `unknown` (`(c as unknown as {m: F}).m.bind(c)`) binds the instance's own member.
          const viewed = castViewInner(L, methodAccess.expression);
          const recvNode = viewed ?? methodAccess.expression;
          const bindArg = call.arguments[0]!;
          const sameReceiver =
            (recvNode.kind === ts.SyntaxKind.ThisKeyword && bindArg.kind === ts.SyntaxKind.ThisKeyword) ||
            (ts.isIdentifier(recvNode) &&
              ts.isIdentifier(bindArg) &&
              L.resolveValueSymbol(recvNode) === L.resolveValueSymbol(bindArg));
          if (sameReceiver) {
            // A method some write overrides on an instance (lower-instoverride): JS binds the VALUE the read answers at this moment, the instance's own
            // function when one was written, else the prototype's method. The bound closure of the class method would dispatch through the slot at CALL
            // time, so a wrapper that binds the original and is then stored as the override would call itself. Bind the read's own value instead.
            const overridden = lowerInstanceOverrideRead(L, methodAccess, true, viewed ?? undefined);
            if (overridden !== null) {
              const ops: IrExpr[] = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
              const rebound: IrExpr = { kind: "dynInvoke", recv: overridden, method: "bind", calleeName: "bind", args: ops, type: DYN, loc: locOf(call) };
              const resultT = L.mapTypeOf(L.typeOf(call));
              return resultT === null || resultT.kind === "dyn" ? rebound : L.coerceToExpected(rebound, resultT);
            }
            const bound = L.boundMethodValue(methodAccess, locOf(call), viewed ?? undefined);
            // `this.m.bind(this, a, b)`: the bound method with leading arguments
            // fixed is a partial application of the receiver-bound closure (the
            // receiver is already inside it, so the wrapper drops its own).
            if (bound && call.arguments.length > 1 && bound.type.kind === "func" &&
                bound.type.params.length >= call.arguments.length - 1) {
              const fnT = bound.type as { params: IrType[] };
              const boundArgs = call.arguments
                .slice(1)
                .map((a, i) => L.coerceInto(a, L.lowerExpr(a), fnT.params[i]!));
              const partial = L.bindThisClosure(bound, L.lowerExpr(bindArg), boundArgs, locOf(call), false);
              if (partial) {
                // The checker types a bind it cannot match to an overload `any`: a
                // callee of that type is called through the dynamic pack ABI, so the
                // value crosses as the boxed function the callers expect.
                const resultT = L.mapTypeOf(L.typeOf(call));
                if (resultT === null || resultT.kind === "dyn") {
                  if (canBoxFuncIntoDyn(partial.type as IrType & { kind: "func" }, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
                    return { kind: "dynFrom", value: partial, type: DYN, loc: locOf(call) };
                  }
                }
                return partial;
              }
            }
            if (bound && call.arguments.length === 1) return bound;
            // `X.emit.bind(X)` has no method to bind — class collection
            // ERASES a pure super-delegating emit override, and the member
            // it shadows is the runtime's, monomorphized per event name. It
            // still has a VALUE: a dispatcher whose arms emit with static
            // names (lower-emitter.ts).
            const dispatcher = boundEmitDispatcher(L, call, methodAccess);
            if (dispatcher) return dispatcher;
            // `X.on.bind(X)` and its two siblings: the same idea over the
            // SUBSCRIBE surface. Its slot hands the arm a listener out of an
            // IR union rather than a syntax node, and hands the caller the
            // receiver back, because Node's `on` is chainable.
            const sub = boundSubscribeDispatcher(L, call, methodAccess);
            if (sub) return sub;
          }
        }
        if (isJsSourceFile(call.getSourceFile())) {
          const fn = L.lowerExpr(access.expression);
          if (fn.type.kind === "func" && fn.type.params.length >= call.arguments.length - 1) {
            const thisArg = L.lowerExpr(call.arguments[0]!);
            const boundArgs = call.arguments
              .slice(1)
              .map((a, i) => L.coerceInto(a, L.lowerExpr(a), (fn.type as { params: IrType[] }).params[i]!));
            const bound = L.bindThisClosure(fn, thisArg, boundArgs, locOf(call), true, boundCodeOf(L, call) ?? undefined);
            if (bound) return bound;
          }
        } else {
          // TypeScript: no receiver, but STILL A NEW FUNCTION OBJECT.
          //
          // This used to be the ERASURE — `f.bind(x)` compiled to `f`
          // itself — and the reason written here was sound as far as it
          // went: a TS function value cannot read a `this`, so the bound
          // receiver has nothing to change. What it missed is that
          // `Function.prototype.bind` does not only re-route a receiver,
          // it CONSTRUCTS. `g.bind(null) === g` is `false` in every
          // engine, and this compiler answered `true` — a silent wrong
          // answer for every TypeScript program that binds, invisible to
          // the trap census because an erasure emits no trap. Two separate
          // binds of one function compared to each other were `true` as
          // well, and so were a bound function stored in a record and the
          // original.
          //
          // The wrapper is bindThisClosure's `pushThis: false` arm: the
          // same interned forwarding lift, minus the `this` window the TS
          // arm has no use for — so the receiver argument is EVALUATED for
          // its effects and then dropped, exactly as the erasure did, and
          // the only thing that changes is that the value is a fresh
          // ScrClosure with its own identity. Leading bound arguments ride
          // the same wrapper here as they do on the JS side, which is what
          // turns `f.bind(null, 1)` from a refusal into partial
          // application.
          //
          // The receiver evaluates in JS's own order: after the callee,
          // before the bound arguments — index 1 of the wrapper's init
          // list, which is the slot just past the one holding the callee.
          const fn = L.lowerExpr(access.expression);
          if (fn.type.kind === "func" && fn.type.params.length >= call.arguments.length - 1) {
            const thisArg = L.lowerExpr(call.arguments[0]!);
            const boundArgs = call.arguments
              .slice(1)
              .map((a, i) => L.coerceInto(a, L.lowerExpr(a), (fn.type as { params: IrType[] }).params[i]!));
            const bound = L.bindThisClosure(fn, thisArg, boundArgs, locOf(call), false, boundCodeOf(L, call) ?? undefined);
            if (bound) {
              if (droppableStatic(thisArg) || bound.kind !== "seqExpr") return bound;
              return {
                ...bound,
                stmts: [
                  ...bound.stmts.slice(0, 1),
                  { kind: "exprStmt", expr: thisArg, loc: locOf(call) },
                  ...bound.stmts.slice(1),
                ],
              };
            }
          }
        }
      }
      // `Object.prototype.toString.call(v)` -- the classic `[[Class]]` probe
      // (`'[object Date]'`). Its answer is a pure function of the value's
      // kind, so a statically typed operand folds to the tag at compile
      // time (kinds whose tag is not constant -- a record carrying a
      // Symbol.toStringTag member -- and every union go through the dyn
      // walk instead, which reads the runtime kind).
      if (name === "call" && (isObjectProtoToStringMember(L, access.expression) || objectProtoToStringAliasBinding(L, access.expression)) && call.arguments.length <= 1 &&
        !call.arguments.some((a) => ts.isSpreadElement(a))) {
        const own = lowerObjectProtoToStringCall(L, call);
        if (own) return own;
      }
      // `X.hasOwnProperty.call(o, k)` — by a wide margin the most common
      // `Function.prototype.call` in real JavaScript, and NOT a `this`
      // problem at all: `Object.prototype.hasOwnProperty` has no compiled
      // function value to re-route a receiver into, but the operation it
      // performs is `Object.hasOwn(o, k)`, which has lowered for as long
      // as the dyn own-key probe has existed. Recognizing the spelling is
      // the whole fix. (zapo's protobuf twin spells it 3 564 times, all
      // as `Object.hasOwnProperty.call` — the minified form, `Object` the
      // constructor inheriting the method, identical in effect.)
      //
      // `isStdlibMember` is what makes it sound: the member must resolve
      // to the library declaration, so a receiver that SHADOWS
      // hasOwnProperty with its own is not this call and keeps the fence.
      if (
        name === "call" &&
        (stdlibHasOwnMemberOf(L, access.expression) || hasOwnPropertyAliasBinding(L, access.expression)) &&
        call.arguments.length === 2 &&
        !call.arguments.some((a) => ts.isSpreadElement(a))
      ) {
        // A record receiver answers as Object.hasOwn does over it, and that is EXACT: the declared-field compare chain reads each undefined-armed
        // field by its own-ness (an explicit `{ n: undefined }`, an assignment of undefined and a `delete` are all told apart from an omitted key,
        // measured against Node in corpus rows 25662/25663), so the old fence on records with optional fields (an "explicit-undefined-is-absent
        // divergence") no longer has a divergence to guard. The pure index-signature shape joins the same call; a shape lowerHasOwnOver declines
        // (a tuple, accessors, declared fields beside an index signature) keeps the fence below.
        const recvProbe = probeLower(L, call.arguments[0]!)?.type;
        const recvShape = recvProbe?.kind === "record" ? L.shapes.get(recvProbe.shapeId) : undefined;
        if (recvProbe?.kind === "dyn" || (recvShape !== undefined && !recvShape.tuple)) {
          const own = lowerHasOwnOver(L, call, call.arguments[0]!, call.arguments[1]!);
          if (own) return own;
        }
      }
      // `f.call(thisArg, ...args)` / `f.apply(thisArg, [args])` on a
      // compiled function value: the SAME machinery, immediately invoked.
      // The bound wrapper opens the ambient-receiver window for exactly
      // the call's extent, so the ES5 inheritance idiom
      // (`Parent.call(this, x)`) lands the parent's `this.f = x` writes on
      // the child instance, which is the whole point of spelling it.
      // `apply` with a STATICALLY KNOWN argument list (an array literal,
      // or none) is the direct call in the first arm below. A
      // RUNTIME-LENGTH pack (`fn.apply(this, arguments)`, protobufjs's
      // `r.apply(null, t)` where `t` was filled from `arguments`) has no
      // static arity, so no direct call can be spelled for it — it takes
      // the DYN dispatch instead, in the second arm.
      //
      // TYPESCRIPT reaches the same first arm, and only that one. A plain
      // TypeScript function cannot read a receiver at all (noImplicitThis
      // is tsc's error, SC1080 is the lowerer's), so `f.call(x, a)` IS
      // `f(a)` with `x` evaluated for its effects — the same erasure the
      // TypeScript side of `.bind` performs, and sound for the same
      // reason. Unlike `.bind` there is nothing to lose by it: a CALL
      // produces the result, not a function object, so no identity rides
      // on the wrapper. The window is opened only on the JS side, which is
      // what `pushThis` selects below.
      //
      // The RUNTIME-LENGTH pack arm stays JavaScript-only. Its whole
      // subject is `arguments`, which TypeScript has no spelling for, and
      // it routes through a dyn dispatch whose arity rule diverges from a
      // compiled call's; importing that into a path that refuses today is
      // the trade this project does not make.
      // A getter or setter read off a property descriptor (`d.get!.call(obj)`) is a function that reads its receiver, whichever source file
      // spells the call: the descriptor builds it from the member's own body, which runs against `this`.
      const descriptorAccessorFn = ((): boolean => {
        let e: ts.Expression = access.expression;
        while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
        return ts.isPropertyAccessExpression(e) && (e.name.text === "get" || e.name.text === "set") &&
          /PropertyDescriptor/.test(L.checker.typeToString(L.typeOf(e.expression)));
      })();
      const callApplyIsJs = isJsSourceFile(call.getSourceFile()) || descriptorAccessorFn;
      // A TypeScript function value that MAY read `this` (an object-literal or class method read as a value, a parameter of function type, a
      // `this:`-typed function) needs the receiver window exactly as a JavaScript one does; dropping the receiver answered a throw or a wrong value.
      const thisWindow = callApplyIsJs || ((name === "call" || name === "apply") && fnValueMayReadThis(L, access.expression));
      if (
        (name === "call" || name === "apply") &&
        L.checker.getCallSignatures(recvT).length > 0 &&
        call.arguments.length >= 1 &&
        !call.arguments.some((a) => ts.isSpreadElement(a))
      ) {
        const argNodes: readonly ts.Expression[] | null =
          name === "call"
            ? call.arguments.slice(1)
            : call.arguments.length === 1
              ? []
              : call.arguments.length === 2 &&
                  ts.isArrayLiteralExpression(call.arguments[1]!) &&
                  !call.arguments[1]!.elements.some((e) => ts.isSpreadElement(e))
                ? (call.arguments[1] as ts.ArrayLiteralExpression).elements
                : null;
        {
          // SPECULATIVE lowering of the receiver: one with no compiled
          // function value (a stdlib member — `Object.prototype.toString`,
          // an un-lowered `Array.prototype.slice`) must leave NO
          // diagnostic behind, because the fence below is still the
          // answer and it names the spelling. probeLower replays what it
          // captures, so the capture happens here and is DISCARDED.
          const saved = L.diagSink;
          const captured: ScrDiagnostic[] = [];
          L.diagSink = captured;
          let fn: IrExpr | null = null;
          try {
            fn = L.lowerExpr(access.expression);
          } catch (e) {
            if (!(e instanceof PoisonError)) {
              L.diagSink = saved;
              throw e;
            }
          }
          L.diagSink = saved;
          // EXACT arity: the compiled ABI has no missing-argument default
          // and no variadic tail, so a short or long list keeps the fence
          // rather than silently mis-calling.
          if (
            argNodes !== null &&
            fn !== null &&
            captured.length === 0 &&
            fn.type.kind === "func" &&
            fn.type.params.length === argNodes.length
          ) {
            const thisArg = L.lowerExpr(call.arguments[0]!);
            const args = (): IrExpr[] =>
              L.completeArgs(
                argNodes,
                fn!.type.kind === "func"
                  ? fn!.type.params.map((t) => ({ type: t, mode: "required" as const }))
                  : [],
                locOf(call),
                call,
              );
            if (!thisWindow) {
              // TypeScript: the receiver is dropped, so the call is the
              // call. `droppableStatic` is the `f.call(null, ...)` /
              // `f.call(undefined, ...)` spelling that needs nowhere to
              // put the evaluation; anything else rides a seqExpr, which
              // carries a value and so wants a non-void result.
              const direct: IrExpr = {
                kind: "callValue",
                callee: fn,
                args: args(),
                type: fn.type.ret,
                loc: locOf(call),
              };
              if (droppableStatic(thisArg)) return direct;
              if (fn.type.ret.kind !== "void") {
                return {
                  kind: "seqExpr",
                  stmts: [{ kind: "exprStmt", expr: thisArg, loc: locOf(call) }],
                  result: direct,
                  type: fn.type.ret,
                  loc: locOf(call),
                };
              }
            } else {
              const bound = L.bindThisClosure(fn, thisArg, [], locOf(call));
              if (bound) {
                return { kind: "callValue", callee: bound, args: args(), type: fn.type.ret, loc: locOf(call) };
              }
            }
          }
          // `fn.apply(thisArg, <runtime-length pack>)` over a compiled
          // function value: the SAME answer the dyn spelling already
          // gives one line away. `apply` is in DYN_DISPATCH_METHODS, so a
          // receiver the checker types as `any` routes to
          // scr_dyn_invoke's FUNC arm today and runs JS-exact; only a
          // receiver the checker HAS call signatures for reached the
          // fence below. Box the compiled function into the same dyn
          // (dynFrom over a func — canBoxFuncIntoDyn) and emit the same
          // dynInvoke: the runtime binds thisArg as the ambient receiver
          // and calls with the pack's RUNTIME length, and the boxed
          // thunk pads a missing argument with `undefined` and drops
          // extras, which is JS's own arity rule.
          //
          // EVERY PARAMETER MUST BE `dyn`, and that gate is not caution:
          // the thunk dynCHECKS each argument against the parameter's
          // static type, so a `number` parameter reached by a SHORT pack
          // throws where Node passes `undefined` and lets the body make
          // NaN. That divergence already exists on the dyn-receiver path
          // (it is one of the DYNCHECK statements, loud and catchable);
          // an ungated arm here would IMPORT it into a path that today
          // refuses, which is the one trade this project does not make.
          // A dyn parameter has no check to fail, so the padded
          // `undefined` arrives exactly as Node delivers it.
          //
          // A REST receiver is allowed and that is measured, not assumed:
          // a JS function that reads `arguments` lowers with `params: []`
          // and `rest: true`, so the all-dyn test is vacuous for it — and
          // the identical function boxed through a dyn PARAMETER already
          // runs byte-exact at pack lengths 0 and 4 (`arguments.length`
          // and `arguments[0]` both answer Node's value). Only the ISLAND
          // rest ABI stays out: its tail marshals through jsval, which is
          // a different boundary from the one scr_dyn_invoke calls across.
          // A list the call spells out (`f.call(t, a, b)`, `f.apply(t, [a, b])`) that did not
          // meet the exact-arity arm above packs the same way: the boxed thunk pads a short list
          // with `undefined` and drops the surplus, which is JS's own arity rule.
          const packable = argNodes !== null || (name === "apply" && call.arguments.length === 2);
          const packWhy: string | null =
            !packable
              ? null
              : fn === null || captured.length !== 0
                ? "receiver-did-not-lower"
                : fn.type.kind !== "func"
                  ? `receiver-not-a-func:${fn.type.kind}`
                  : fn.type.restAbi === "jsval"
                    ? "receiver-has-an-island-rest-abi"
                    : !fn.type.params.every((pt) => pt.kind === "dyn")
                      ? `receiver-parameter-not-dyn:[${fn.type.params.map((pt) => pt.kind).join(",")}]`
                      : !canBoxFuncIntoDyn(fn.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
                        ? "receiver-does-not-box"
                        : "OK";
          if (packWhy !== null && packWhy !== "OK" && callApplyIsJs) applyPackWhy(call, `NOT-CLOSED=${packWhy}`);
          if (packWhy === "OK" && callApplyIsJs && fn !== null && fn.type.kind === "func") {
            // BOTH OPERANDS MUST REACH THE RUNTIME AS DYNS. The pack is
            // the load-bearing one: scr_dyn_invoke reads its `arr` payload,
            // so a value that arrived unconverted would be read as a
            // non-array. The lowered TYPE is the authority and the
            // checker's is not — the real site's pack is
            // `new Array(arguments.length - 1)` filled by index, which
            // mapTypeOf answers `null` for while the lowering produces a
            // perfectly good dyn. Speculative, on probeLower's discipline:
            // captured diagnostics are REPLAYED when the arm takes and
            // DISCARDED when it does not, so a decline leaves the fence
            // below as the only thing reported.
            const loc = locOf(call);
            const savedArgs = L.diagSink;
            const capturedArgs: ScrDiagnostic[] = [];
            L.diagSink = capturedArgs;
            let thisArg: IrExpr | null = null;
            let pack: IrExpr | null = null;
            try {
              thisArg = L.lowerExprExpecting(call.arguments[0]!, DYN);
              pack = argNodes !== null
                ? dynRestPack(L, argNodes, call, loc)
                : L.lowerExprExpecting(call.arguments[1]!, DYN);
            } catch (e) {
              if (!(e instanceof PoisonError)) {
                L.diagSink = savedArgs;
                throw e;
              }
            }
            L.diagSink = savedArgs;
            if (thisArg !== null && pack !== null && thisArg.type.kind === "dyn" && pack.type.kind === "dyn") {
              for (const d of capturedArgs) L.pushDiag(d);
              applyPackWhy(call, "CLOSED-BY=dyn-apply-pack");
              return {
                kind: "dynInvoke",
                recv: { kind: "dynFrom", value: fn, type: DYN, loc },
                method: "apply",
                calleeName: v8CallSite(access),
                args: [thisArg, pack],
                type: DYN,
                loc,
              };
            }
            applyPackWhy(call, "NOT-CLOSED=operands-do-not-reach-dyn");
          }
        }
      }
      if (
        (name === "apply" || name === "call" || name === "bind") &&
        L.checker.getCallSignatures(recvT).length > 0
      ) {
        L.unsupported(
          "SC1090",
          call,
          `Function.prototype.${name} on a compiled function value (compiled calls are direct — no runtime 'this' or arguments object exists to re-route; spell the call directly: '${access.expression.getText()}(...)')`,
        );
      }
      // STANDARD-LIBRARY generic members (Promise.then, Object.
      // defineProperty, Array-augmentation methods) are the lib fence's
      // story (SC2020, naming the member) — decline so the stdlib
      // chokepoint downstream reports, instead of an interface-dispatch
      // recitation about a receiver no user constructed.
      if (L.isStdlibMember(access)) return null;
      // Interface-declared generic methods dispatch statically, so the
      // receiver's runtime class must be provable — name that discipline
      // instead of the object-literal wording when the method lives on an
      // interface.
      // ...and only for a real METHOD. A PropertySignature holding a generic
      // function type is a FIELD carrying a value: the call reads the field
      // and invokes what it finds, so the receiver's runtime class plays no
      // part and the advice to bind it to a `new` cannot be followed —
      // zapo's `runtime` is destructured from a parameter and never has a
      // `new` to point at. Such a member keeps the object-literal fence
      // below, which names the thing that is actually missing.
      const onInterface = L.checker
        .declarationsOf(propSym)
        .some(
          (d) =>
            d.parent !== undefined &&
            ts.isInterfaceDeclaration(d.parent) &&
            d.kind === ts.SyntaxKind.MethodSignature,
        );
      if (onInterface) {
        // WHY the member has no slot decides which advice is followable.
        // A record member whose type parameters all carry CONSTRAINTS maps
        // to one closure at the constraint instantiation, and any of the
        // four producers fills it — the receiver's class never enters it.
        // An UNCONSTRAINED parameter has no widest honest binding, so the
        // member leaves the shape entirely and the only remaining home is
        // static monomorphization, which is what needs a provable
        // receiver. Naming the constraint is the actionable half:
        // `runInTransaction<T>` on zapo's WaSqliteConnection is reached
        // through a record built by a factory, so "bind it to a `new`"
        // cannot be followed and reads as a dead end.
        const unconstrained = (() => {
          const sig = L.checker.getCallSignatures(L.checker.getTypeOfSymbol(propSym))[0];
          const decl = sig !== undefined ? L.checker.signatureDeclaration(sig) : undefined;
          const tps = decl !== undefined && ts.isFunctionLike(decl) ? decl.typeParameters : undefined;
          return tps === undefined
            ? []
            : tps.filter((tp) => tp.constraint === undefined && tp.defaultType === undefined)
                .map((tp) => tp.name.text);
        })();
        if (unconstrained.length > 0) {
          L.unsupported(
            "SC1090",
            call,
            `calls of the generic method '${name}' through this receiver ` +
              `(its type parameter${unconstrained.length > 1 ? "s" : ""} ` +
              `${unconstrained.map((t) => `'${t}'`).join(", ")} ` +
              `${unconstrained.length > 1 ? "carry" : "carries"} no constraint, so the member has no single closure ` +
              `slot to hold — a CONSTRAINED type parameter maps at its constraint and any producer fills the slot; ` +
              `without one the only home is static monomorphization, which needs the receiver's own declaration: ` +
              `a const bound to the defining object literal, or to a 'new' expression)`,
          );
        }
        L.unsupported(
          "SC1090",
          call,
          `calls of the generic method '${name}' through this receiver (the interface declaration is signature-only and generic methods dispatch statically, so the receiver's runtime class must be provable — bind the receiver to a const initialized with its 'new' expression, e.g. 'const r: ${L.checker.typeToString(recvT)} = new C(...)')`,
        );
      }
      L.unsupported(
        "SC1090",
        call,
        `calls of the generic method '${name}' with no defining object literal (the declaration is signature-only — only methods declared with a body in an object literal monomorphize)`,
      );
    }
    requireObjLitGenericReceiver(L, call, access.expression, found.literal, name);
    const info = objLitGenericFnInfoOf(L, call, name, found);
    const instance = genericCallInstance(L, call, info);
    const loc = locOf(call);
    const args = L.completeArgs(call.arguments, instance.params, loc, call);
    return { kind: "call", callee: instance.name, args, type: instance.returnType, loc };
  }

/** `C.prototype.m.call(recv, ...args)` and `C.prototype.m.apply(recv, [...args])` in a JavaScript
 * file, where `m` is an implicit-any (monomorphized) method of the program class C: the direct
 * call of C's own method on `recv`, instantiated over the argument types. `C.prototype.m` is C's
 * function whatever `recv`'s runtime class overrides, so the call is NON-virtual by construction.
 * `recv` converts to C: an instance of C or a subclass passes, a dynamic value is checked against
 * C at run time (a non-instance throws, as the method body's first `this` read would). Null for
 * every other shape, which keeps its fence. */
function lowerPrototypeGenericMethodCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression,
  name: string): IrExpr | null {
  if ((name !== "call" && name !== "apply") || !isJsSourceFile(call.getSourceFile())) return null;
  if (call.arguments.length < 1 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
  const m = access.expression;
  if (!ts.isPropertyAccessExpression(m) || m.questionDotToken !== undefined) return null;
  const proto = m.expression;
  if (!ts.isPropertyAccessExpression(proto) || proto.name.text !== "prototype" || !ts.isIdentifier(proto.expression)) return null;
  const argNodes: readonly ts.Expression[] | null =
    name === "call"
      ? call.arguments.slice(1)
      : call.arguments.length === 1
        ? []
        : call.arguments.length === 2 && ts.isArrayLiteralExpression(call.arguments[1]!) &&
            !call.arguments[1]!.elements.some((e) => ts.isSpreadElement(e))
          ? (call.arguments[1] as ts.ArrayLiteralExpression).elements
          : null;
  if (argNodes === null) return null;
  const ctorT = L.mapTypeOf(L.typeOf(proto.expression));
  const info = ctorT?.kind === "classval" ? (L.classes.get(ctorT.className) ?? null) : null;
  if (info === null || info.builtinError) return null;
  if (L.findMethodOn(info, m.name.text) !== null) return null;
  const gfound = findGenericMethodOn(L, info, m.name.text);
  if (gfound === null || gfound.info.implicitParams === undefined) return null;
  const loc = locOf(call);
  const instance = implicitCallInstance(L, call, gfound.info, argNodes);
  const declName = gfound.declarer.def.name;
  const objT: IrType = { kind: "object", className: declName };
  let recv = L.lowerExpr(call.arguments[0]!);
  if (recv.type.kind === "dyn") {
    recv = { kind: "dynCheck", value: recv, type: objT, loc };
  } else if (recv.type.kind === "object") {
    recv = L.isSubclassOf(declName, recv.type.className)
      ? { kind: "downcast", value: recv, type: objT, loc }
      : L.upcastTo(recv, declName);
  } else {
    return null;
  }
  const args = L.completeArgs(argNodes, instance.params, loc, call);
  return { kind: "call", callee: instance.name, args: [recv, ...args], type: instance.returnType, loc };
}

/** `obj.method(args)` — whole-program devirtualization decides the form:
   * a method some strict subclass of the receiver's STATIC class overrides
   * must dispatch on the dynamic class (`virtualCall`, through the vtable);
   * everything else — standalone classes, non-overridden methods, leaf
   * receivers — stays a direct `call` of the nearest declaration, exactly
   * as before inheritance existed. */
  export function lowerObjectMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression, adoptedClass?: string,): IrExpr | null {
    if (L.chainBlocked(access, call)) return null;
    let receiverIr = L.exprOverrides.get(access.expression)?.type ?? L.mapTypeOf(L.typeOf(access.expression));
    // `this.m()` inside a SYNTHESIZED prototype-class -- the same
    // checker-answers-`any` story as fieldTarget's. A method reached ONLY this
    // way (one prototype method calling another) is named by no user
    // statement, so without this it is never even a call, let alone an edge.
    if (receiverIr === null) receiverIr = protoThisType(L, access.expression);
    // The receiver's LOWERED value is a class instance (adoptedClass —
    // see the adopted-instance rescue at the method fence). Only that
    // call site passes it, and it passes the type it just lowered.
    if (adoptedClass !== undefined) receiverIr = { kind: "object", className: adoptedClass };
    // An INTERFACE-typed receiver whose binding KEPT the class (`const c =
    // new WaClient(...)` through a construct-signature alias, or an
    // explicit `const x: Iface = new Impl()`): the checker spells the
    // annotation, which maps to a record, but the slot holds the
    // instance. The const+new discipline (exactInstanceClassOf) proves the
    // exact class, so the call dispatches like any class receiver — the
    // generic-method path reads the same rule.
    if (receiverIr?.kind === "record") {
      const kept = exactInstanceClassOf(L, access.expression);
      if (kept) receiverIr = { kind: "object", className: kept.def.name };
    }
    if (receiverIr?.kind !== "object") return null;
    const info = L.classes.get(receiverIr.className);
    if (!info) L.flushDeferredClass(receiverIr.className);
    const found = info ? L.findMethodOn(info, access.name.text) : null;
    // The stream surface: API-named calls on stream-rooted receivers
    // lower through the stream spoke (checked before the emitter surface
    // — the two member sets are disjoint, but streams root at the emitter
    // so both guards would pass an emitter-named call).
    if (info && !found && STREAM_API_MEMBERS.has(access.name.text) && streamSidesOf(L, info) !== null) {
      const stream = lowerStreamMethodCall(L, call, access, info);
      if (stream) return stream;
    }
    // The EventEmitter surface: API-named calls on emitter-rooted
    // receivers lower through the emitter spoke (subclass members with
    // these names are fenced at collection, so `found` never shadows).
    if (info && !found && EMITTER_API_MEMBERS.has(access.name.text) && emitterRooted(L, info)) {
      return lowerEmitterMethodCall(L, call, access, info);
    }
    // GENERIC methods (own type parameters) never enter the methods table:
    // they monomorphize per call site and dispatch statically
    // (lowerClassGenericMethodCall has the exactness rules).
    if (info && !found) {
      const gfound = findGenericMethodOn(L, info, access.name.text);
      if (gfound) return lowerClassGenericMethodCall(L, call, access, info, gfound);
    }
    // A FUNC- or DYN-typed FIELD in call position: `this.cb()` — the
    // ctor-assigned callback field (countdown.js's shape). The call is an
    // ordinary call through the field's VALUE — read the field, then
    // callValue (func fields) or the dynCall boundary (checked-dynamic
    // fields: implicit-any ctor params, validated at the call like every
    // dyn callee). Every other field type falls through to the fences.
    //
    // A UNION field joins them when tsc NARROWED it here: an OPTIONAL
    // callback field is declared `func | undefined`, and the guarded call
    // (`if (!this.onError) return; this.onError(...)`) is the shape every
    // optional-hook class uses. The declared type alone cannot answer —
    // maybeNarrow reads the checker's narrowed type at this very access
    // and bridges to the arm, the same trusted unionNarrow a narrowed
    // LOCAL of the same type already lowers through. An un-narrowed union
    // stays union-typed and falls through to the fences below.
    // A prototype-data member of the ES class (`C.prototype.call = gen(...)`,
    // lower-protodata.ts): JS calls the value the lookup finds, the instance's
    // own field when set and else the prototype slot, with the receiver as `this`.
    if (info && !found) {
      const pdCall = lowerProtoDataCall(L, call, access.expression, access.name.text, access);
      if (pdCall !== null) return pdCall;
    }
    // A member the BASE never declares but its subclasses do as FIELDS
    // (mysql2's `this.onResult(err)` in Command.execute): the receiver's
    // class picks the slot (lowerSubclassFieldRead), the call goes through
    // the checked-dynamic callee with the receiver as `this`.
    if (
      info && !found && !info.fields.has(access.name.text) && isJsSourceFile(call.getSourceFile()) &&
      call.questionDotToken === undefined && access.questionDotToken === undefined &&
      !call.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const viaField = lowerSubclassFieldRead(L, access, info);
      if (viaField !== null) {
        const args = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
        const recv = L.coerceToExpected(L.lowerExpr(access.expression), DYN);
        if (recv.type.kind === "dyn") return dynCallWithThis(L, recv, viaField, args, access.getText(), locOf(call));
      }
    }
    if (info && !found) {
      const fieldType = info.fields.get(access.name.text);
      if (fieldType && (fieldType.kind === "func" || fieldType.kind === "dyn" || fieldType.kind === "union")) {
        const target = L.fieldTarget(access);
        const read = target ? L.fieldGetExpr(target, locOf(access), access) : null;
        const callee = read !== null && read.type.kind === "union" ? L.maybeNarrow(read, access) : read;
        if (callee?.type.kind === "func") {
          const params = callee.type.params;
          const packedField = restPackedArgs(L, call, params, locOf(call), callee.type.restIn === true);
          if (packedField) {
            return {
              kind: "callValue", callee, args: packedField, type: callee.type.ret, loc: locOf(call),
            };
          }
          const args = call.arguments.map((a, i) => L.lowerArgExpecting(a, params[i]));
          // JavaScript: a method call through a field holding a function
          // passes the receiver as `this` (mysql2's `this.next(packet)` over
          // a stored, detached class method). bindThisClosure is the real
          // bound function; it declines for rest signatures and unboxable
          // receivers, which keep the plain call.
          if (isJsSourceFile(call.getSourceFile()) && (access.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(access.expression))) {
            const recvDyn = L.coerceToExpected(L.lowerExpr(access.expression), DYN);
            if (recvDyn.type.kind === "dyn") {
              const bound = L.bindThisClosure(callee, recvDyn, [], locOf(call));
              if (bound !== null) {
                for (let i = args.length; i < params.length; i++) {
                  const absent = omittedArgFor(L, params[i]!, locOf(call));
                  if (!absent) L.unsupported("SC1090", call, "calls omitting a non-optional parameter of the callee's type");
                  args.push(absent);
                }
                return { kind: "callValue", callee: bound, args, type: callee.type.ret, loc: locOf(call) };
              }
            }
          }
          for (let i = args.length; i < params.length; i++) {
            const absent = omittedArgFor(L, params[i]!, locOf(call));
            if (!absent) {
              L.unsupported("SC1090", call, "calls omitting a non-optional parameter of the callee's type");
            }
            args.push(absent);
          }
          return { kind: "callValue", callee, args, type: callee.type.ret, loc: locOf(call) };
        }
        if (callee?.type.kind === "dyn") {
          if (call.arguments.some((a) => ts.isSpreadElement(a))) {
            L.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
          }
          const args = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
          // A JS method call through a field holding a detached function
          // (`this.next(packet, connection)`) passes the receiver as `this`.
          if (isJsSourceFile(call.getSourceFile()) && (access.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(access.expression))) {
            const recv = L.coerceToExpected(L.lowerExpr(access.expression), DYN);
            if (recv.type.kind === "dyn") {
              return dynCallWithThis(L, recv, callee, args, access.getText(), locOf(call));
            }
          }
          return { kind: "dynCall", callee, calleeName: v8CallSite(access), args, type: DYN, loc: locOf(call) };
        }
      }
      return null;
    }
    if (!info || !found) return null;
    const method = access.name.text;
    if (found.declarer.builtinError) {
      // The one builtin method: Error.prototype.toString, a runtime
      // implementation called directly (overriding it is fenced, so no
      // dispatch can ever be needed). Receiver BORROWED by the libCall.
      const receiver = L.lowerExpr(access.expression);
      return {
        kind: "libCall",
        fn: "error.toString",
        args: [L.upcastTo(receiver, found.declarer.def.name)],
        type: STRING,
        loc: locOf(call),
      };
    }
    // An ABSTRACT nearest declaration with no concrete override below the
    // static class: no implementation exists for a direct call to target.
    // Unreachable in a program that constructs anything of this type (tsc
    // makes instantiable subclasses implement, and their declarations flip
    // overrideBelow) — reaching here means the receiver can only be a
    // non-value (`null!`); the fence is the honest answer.
    if (found.sig.abstract === true && !L.overrideBelow(info, method)) {
      L.unsupported(
        "SC1090",
        call,
        `calls of the abstract method '${method}' with no concrete implementation below the receiver's static class`,
      );
    }
    // The dispatch this call is about to compile must be spelled at the
    // vtable slot's signature (a middle class that widened is the only way
    // it is not — see requireVirtualSlotFit).
    if (L.overrideBelow(info, method)) requireVirtualSlotFit(L, info, method, call);
    if (L.overrideBelow(info, method)) L.noteVirtualEdge(info, method);
    else L.noteEdge(`%${found.declarer.def.name}.${method}`);
    const receiver = L.lowerExpr(access.expression);
    const args = L.completeArgs(call.arguments, found.sig.params, locOf(call), call);
    if (L.overrideBelow(info, method)) {
      return reconcileOverloadReturn(L, call, {
        kind: "virtualCall",
        className: info.def.name,
        method,
        args: [L.upcastTo(receiver, info.def.name), ...args],
        type: found.sig.ret,
        loc: locOf(call),
      });
    }
    return reconcileOverloadReturn(L, call, {
      kind: "call",
      callee: `%${found.declarer.def.name}.${method}`,
      args: [L.upcastTo(receiver, found.declarer.def.name), ...args],
      type: found.sig.ret,
      loc: locOf(call),
    });
  }
/** `recv.name(args)` (dot or literal element spelling) where `name` is
 * prototype data of an ES class: the call runs the value the lookup finds
 * (lower-protodata.ts) with the receiver as `this`. Null when it is not such a
 * member. Optional and spread forms of it are refused, never run blind. */
function lowerProtoDataCall(L: Lowerer, call: ts.CallExpression, recvExpr: ts.Expression, name: string,
  site: ts.PropertyAccessExpression | ts.ElementAccessExpression): IrExpr | null {
  const pd = protoDataCallee(L, recvExpr, name, site);
  if (pd === null) return null;
  if (call.questionDotToken !== undefined || site.questionDotToken !== undefined) {
    L.unsupported("SC1090", call, `optional call of the prototype member '${name}'`);
  }
  if (call.arguments.some((a) => ts.isSpreadElement(a))) {
    L.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  const args = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
  const recv = L.coerceToExpected(pd.recv, DYN);
  if (recv.type.kind !== "dyn") {
    L.unsupported("SC1090", call, `calling the prototype member '${name}' on a receiver that cannot be passed as 'this'`);
  }
  const callE = dynCallWithThis(L, recv, pd.callee, args, site.getText(), locOf(call));
  return pd.pre.length === 0
    ? callE
    : { kind: "seqExpr", stmts: pd.pre, result: callE, type: callE.type, loc: locOf(call) };
}

/** `recv.f(args)` where `f` holds a checked-dynamic function value: the call
 * runs with `this` = the receiver. The ambient-receiver window is opened for
 * the call's extent by an interned helper `%dyncallthis.<n>(recv, f, a0..)`
 * (push, call, pop in a `finally` — the callee can throw and the unwind is an
 * early return, so a bare push/pop would leak a stack entry onto every later
 * `this` read; bindThisClosure's reasoning). One helper per arity. */
export function dynCallWithThis(L: Lowerer, recv: IrExpr, callee: IrExpr, args: IrExpr[], calleeName: string, loc: SrcLoc, spreads: { arg: number; what: string }[] = []): IrExpr {
  const n = args.length;
  // The helper is keyed by the argument count AND which positions spread (the spelling rides in the helper, one per distinct shape).
  const name = spreads.length === 0 ? `%dyncallthis.${n}` : `%dyncallthis.${n}.s${spreads.map((x) => x.arg).join("_")}`;
  if (!L.liftedFns.some((f) => f.name === name)) {
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: DYN },
      { localId: "f.0", name: "f", type: DYN },
      ...args.map((_, i) => ({ localId: `a.${i}`, name: `a${i}`, type: DYN as IrType })),
    ];
    const ref = (id: string): IrExpr => ({ kind: "varRef", localId: id, type: DYN, loc });
    const call: IrExpr = {
      kind: "dynCall",
      callee: ref("f.0"),
      calleeName,
      args: args.map((_, i) => ref(`a.${i}`)),
      ...(spreads.length > 0 ? { spreads } : {}),
      type: DYN,
      loc,
    };
    L.liftedFns.push({
      name,
      params,
      returnType: DYN,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [
        { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.thisPush", args: [ref("r.0")], type: VOID, loc }, loc },
        {
          kind: "tryCatch",
          tryBody: [{ kind: "return", value: call, loc }],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [{ kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.thisPop", args: [], type: VOID, loc }, loc }],
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [recv, callee, ...args], type: DYN, loc };
}

/** True for the builder idiom `const b = {}; ...b[k] = v...;
 * Object.freeze(b)` -- the one aliased-looking freeze whose frozen-ness is
 * provably unobservable.
 *
 * The proof needs three things, and each one is doing work: the binding is
 * a NON-EXPORTED file-scope const, so every reference to it lives in this
 * file; every reference other than the freeze argument is the TARGET of a
 * write (`b[k] = v` / `b.p = v`), so the value never escaped into anything
 * that could hold it; and every one of those writes sits in a top-level
 * statement positioned before the freeze, so none of them can run after
 * (a write inside a function body could be called later, which is why
 * top-level is required rather than merely earlier).
 */
function freezeBuilderBinding(L: Lowerer, ident: ts.Identifier, call: ts.CallExpression): boolean {
  const sym = L.resolveValueSymbol(ident);
  if (!sym) return false;
  const decl = L.checker.valueDeclarationOf(sym);
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return false;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return false;
  if (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export) return false;
  const sf = stmt.parent;
  const freezeAt = call.getStart();

  /** The top-level statement `n` sits in, or null when it is inside one of
   * this file's function-like bodies (whose run time we cannot bound). */
  const topStmtOf = (n: ts.Node): ts.Node | null => {
    let cur: ts.Node = n;
    while (cur.parent && !ts.isSourceFile(cur.parent)) {
      if (ts.isFunctionLike(cur)) return null;
      cur = cur.parent;
    }
    return cur.parent && ts.isSourceFile(cur.parent) ? cur : null;
  };

  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isIdentifier(n) && n.text === decl.name.getText() && n !== decl.name) {
      if (L.resolveValueSymbol(n) === sym) {
        if (n !== ident) {
          const p = n.parent;
          const isWriteTarget =
            p !== undefined &&
            (ts.isElementAccessExpression(p) || ts.isPropertyAccessExpression(p)) &&
            p.expression === n &&
            p.parent !== undefined &&
            ts.isBinaryExpression(p.parent) &&
            p.parent.left === p &&
            p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
          const top = topStmtOf(n);
          if (!isWriteTarget || top === null || top.getStart() >= freezeAt) ok = false;
        }
      }
    }
    if (ok) ts.forEachChild(n, visit);
  };
  ts.forEachChild(sf, visit);
  return ok;
}

/** Receiver methods that cannot leak the array they are called on. The
 * list is short on purpose and the exclusions are the point: every
 * callback-taking method (forEach/map/filter/...) hands the RECEIVER to
 * the callback as its third argument, and sort/reverse RETURN the
 * receiver -- either one is an escape, so a value that meets them keeps
 * the fence. Reads that answer a fresh value (slice, join, concat) are
 * safe but left out until something needs them, and so is lastIndexOf,
 * which has no lowering of its own yet -- every entry here is exercised
 * by the corpus fixture. */
const FREEZE_SAFE_ARRAY_METHODS = new Set([
  "push", "pop", "shift", "unshift", "indexOf", "includes",
]);

/** True when `recv` (an identifier / property-access chain) was proven an array by an EARLIER `if (!Array.isArray(recv)) { throw ... }` (or return)
 * in the same function body as `decl`: the checker leaves such a receiver `any` when it is a property of an untyped parameter, yet the value
 * is a real array, so `.map` on it is Array.prototype.map. Syntactic and conservative: the guard must sit before `decl` in an enclosing block
 * of the same function, and the receiver must be a pure access chain. */
function arrayGuardedBefore(recv: ts.Expression, decl: ts.Node): boolean {
  const pure = (e: ts.Expression): boolean =>
    ts.isIdentifier(e) || (ts.isPropertyAccessExpression(e) && pure(e.expression));
  if (!pure(recv)) return false;
  const text = recv.getText();
  const exits = (s: ts.Statement): boolean => {
    if (ts.isThrowStatement(s) || ts.isReturnStatement(s)) return true;
    return ts.isBlock(s) && s.statements.length > 0 && exits(s.statements[s.statements.length - 1]!);
  };
  for (let cur: ts.Node = decl; cur.parent !== undefined && !ts.isFunctionLike(cur); cur = cur.parent) {
    const block = cur.parent;
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) continue;
    for (const s of block.statements) {
      if (s === cur || s.getStart() >= cur.getStart()) break;
      if (!ts.isIfStatement(s) || s.elseStatement !== undefined || !exits(s.thenStatement)) continue;
      const c = s.expression;
      if (
        ts.isPrefixUnaryExpression(c) && c.operator === ts.SyntaxKind.ExclamationToken &&
        ts.isCallExpression(c.operand) && c.operand.expression.getText() === "Array.isArray" &&
        c.operand.arguments.length === 1 && c.operand.arguments[0]!.getText() === text
      ) return true;
    }
  }
  return false;
}

const FRESH_ARRAY_METHODS: ReadonlySet<string> = new Set(["map", "filter", "slice", "concat", "flat", "flatMap", "toSorted", "toReversed", "toSpliced", "with"]);

/** True when the const binding `ident` is initialized by a fresh-array method call (map/filter/slice/...): its value is a fresh array. */
function freshArrayCallBinding(L: Lowerer, ident: ts.Identifier): boolean {
  const sym = L.resolveValueSymbol(ident);
  const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
  if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined || (decl.parent.flags & ts.NodeFlags.Const) === 0) return false;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isTypeAssertion(init)) init = init.expression;
  return ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && FRESH_ARRAY_METHODS.has(init.expression.name.text);
}

/** True for the accumulate-then-publish idiom over a FUNCTION-LOCAL
 * const:
 *
 *     const unique: string[] = []
 *     for (const u of urls) if (unique.indexOf(u) === -1) unique.push(u)
 *     return Object.freeze(unique)
 *
 * This is the SAME theorem the literal arm of the freeze lowering
 * already grants -- "the allocation is this expression's, so nothing
 * else can hold a reference to write through" -- with the allocation a
 * few statements earlier instead of in the argument position. What has
 * to be proved is that the value is still SOLE-REFERENCED when the
 * freeze runs, and that nothing can write through it AFTERWARDS.
 *
 * Four conditions, each doing work:
 *
 *  1. the binding is a const whose initializer is an object/array
 *     LITERAL -- the allocation is this function's, so no reference to
 *     it predates the declaration;
 *  2. the declaration and the freeze sit in the SAME function body, and
 *     no reference lives in a nested function (whose run time cannot be
 *     bounded -- the file-scope rule's reason, unchanged);
 *  3. every other reference is either a WRITE TARGET (`u[k] = v`,
 *     `u.p = v`) or the receiver of a non-escaping method call, and
 *     lexically precedes the freeze;
 *  4. no LOOP encloses the freeze that does not also enclose the
 *     declaration. Lexically-before is not enough on its own: in
 *     `for (...) { a.push(1); Object.freeze(a) }` the push runs again
 *     after the first freeze and Node throws. When the declaration is
 *     inside the loop too, every iteration allocates its own array and
 *     the argument holds.
 *
 * The freeze's RESULT may escape freely -- it does in the idiom, as a
 * return value -- for the same reason it may over a literal. */
function freezeFreshLocal(L: Lowerer, ident: ts.Identifier, call: ts.CallExpression): boolean {
  const sym = L.resolveValueSymbol(ident);
  if (!sym) return false;
  const decl = L.checker.valueDeclarationOf(sym);
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return false;
  // (1) a literal initializer: the allocation is HERE.
  //
  // Through the CASTS, the way the argument position one function up
  // already reads through them. `const acc = [] as string[]` and
  // `const acc: string[] = []` are the same allocation at the same place --
  // an `as`/`satisfies`/angle-bracket assertion is a type-level no-op that
  // creates no reference -- so the theorem this arm rests on ("nothing else
  // holds the value when the freeze runs") is untouched by the spelling.
  // Reading only the bare literal made the two spellings disagree: the
  // annotated one compiled and the cast one reported SC2020 on an identical
  // program. It is not always a free choice, either -- a shape tsc will not
  // let an annotation accept (`{} as Record<K, V>` over required keys, which
  // is what zapo-js 1.8.2's `protocol/abprops.ts:55` writes) has the cast as
  // its ONLY spelling, so the gap was not a style preference there but the
  // whole fence.
  let init = decl.initializer;
  while (
    init !== undefined &&
    (ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertion(init))
  ) {
    init = init.expression;
  }
  // A FRESH-ARRAY METHOD CALL is the same allocation (`const fields = list.map(...)`, then `Object.freeze(fields)` -- ioredis HimportCoordinator):
  // map/filter/slice/concat/flat/flatMap/toSorted/toReversed/toSpliced/with over a receiver the checker types as an array return a NEW array that
  // nothing else holds until the binding takes it, so the argument of case (1) holds for it as it does for the literal. The callback cannot
  // reach the binding: it runs before the initializer completes (the binding is in its TDZ).
  const freshArrayCall =
    init !== undefined && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) &&
    FRESH_ARRAY_METHODS.has(init.expression.name.text) &&
    (L.checker.isArrayType(L.typeOf(init.expression.expression)) || arrayGuardedBefore(init.expression.expression, decl));
  if (!init || !(ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init) || freshArrayCall)) {
    return false;
  }

  /** The innermost function-like `n` sits in, or null at file scope. */
  const fnOf = (n: ts.Node): ts.Node | null => {
    for (let cur: ts.Node | undefined = n.parent; cur; cur = cur.parent) {
      if (ts.isFunctionLike(cur)) return cur;
      if (ts.isSourceFile(cur)) return null;
    }
    return null;
  };
  // (2) LOCAL, and the freeze is in the same body. A file-scope const is
  // freezeBuilderBinding's business, with its own once-only argument.
  const fn = fnOf(decl);
  if (fn === null || fnOf(call) !== fn) return false;

  const isLoop = (n: ts.Node): boolean =>
    ts.isForStatement(n) || ts.isForInStatement(n) || ts.isForOfStatement(n) ||
    ts.isWhileStatement(n) || ts.isDoStatement(n);
  const encloses = (outer: ts.Node, inner: ts.Node): boolean => {
    for (let cur: ts.Node | undefined = inner; cur; cur = cur.parent) {
      if (cur === outer) return true;
    }
    return false;
  };
  // (4) a loop around the freeze but not the declaration would run the
  // earlier mutations again, after the value was frozen.
  for (let cur: ts.Node | undefined = call.parent; cur && cur !== fn; cur = cur.parent) {
    if (isLoop(cur) && !encloses(cur, decl)) return false;
  }

  const freezeAt = call.getStart();
  const name = decl.name.getText();
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isIdentifier(n) && n.text === name && n !== decl.name && n !== ident) {
      if (L.resolveValueSymbol(n) === sym) {
        const par = n.parent;
        const access =
          par !== undefined &&
          (ts.isElementAccessExpression(par) || ts.isPropertyAccessExpression(par)) &&
          par.expression === n
            ? par
            : undefined;
        // (3a) a write through the binding, the file-scope rule's shape.
        const isWriteTarget =
          access !== undefined &&
          access.parent !== undefined &&
          ts.isBinaryExpression(access.parent) &&
          access.parent.left === access &&
          access.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        // (3b) the receiver of a call that cannot hand the value on.
        const isSafeCall =
          access !== undefined &&
          ts.isPropertyAccessExpression(access) &&
          FREEZE_SAFE_ARRAY_METHODS.has(access.name.text) &&
          access.parent !== undefined &&
          ts.isCallExpression(access.parent) &&
          access.parent.expression === access;
        // (3c) an argument to a call whose PARAMETER only reads. The
        // theorem the whole fence rests on is "nothing can write through
        // this value after the freeze"; a callee that never writes through
        // its parameter, and never hands it on, cannot. Reads are
        // irrelevant at any time — a property read cannot observe the
        // frozen bit — so the callee is free to keep reading, even from a
        // closure that runs later.
        const isReadOnlyArg = access === undefined && freezeReadOnlyCallArg(L, n);
        if (!isWriteTarget && !isSafeCall && !isReadOnlyArg) ok = false;
        else if (fnOf(n) !== fn || n.getStart() >= freezeAt) ok = false;
      }
    }
    if (ok) ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn, visit);
  return ok;
}

/** True when `arg` is an argument of a call to a function DECLARED in this
 * program whose matching parameter is inspect-only: every reference to it
 * is a property or element READ, and the parameter never appears as a whole
 * value (no reassignment, no passing it on, no returning it, no spread).
 *
 * That is exactly what the freeze fence needs from a callee. The fence's
 * question is never "who can see this value" but "who can WRITE through it
 * after the freeze" — a reader cannot, whenever it reads, so a call that
 * only reads is as harmless to the frozen bit as no call at all. What is
 * rejected is everything that could retain or mutate: the parameter used
 * bare (it could be stored), written through, or used as a call receiver
 * (`p.push(x)` mutates an array).
 *
 * The callee must be an ordinary function declaration with a body in the
 * program, resolved from a plain identifier — a call through a value, a
 * method, or an overload set has no single body to prove anything about. */
function freezeReadOnlyCallArg(L: Lowerer, arg: ts.Identifier): boolean {
  const call = arg.parent;
  if (call === undefined || !ts.isCallExpression(call)) return false;
  if (!ts.isIdentifier(call.expression)) return false;
  const idx = call.arguments.indexOf(arg);
  if (idx < 0) return false;
  if (call.arguments.some(ts.isSpreadElement)) return false;
  const calleeSym = L.resolveValueSymbol(call.expression);
  if (!calleeSym) return false;
  const calleeDecl = L.checker.valueDeclarationOf(calleeSym);
  if (!calleeDecl || !ts.isFunctionDeclaration(calleeDecl) || calleeDecl.body === undefined) return false;
  const param = calleeDecl.parameters[idx];
  // A rest parameter collects the value into an array the body holds — a
  // whole-value use by construction.
  if (!param || param.dotDotDotToken !== undefined || !ts.isIdentifier(param.name)) return false;
  const paramSym = L.resolveValueSymbol(param.name);
  if (!paramSym) return false;
  // A record carrying ACCESSOR slots breaks the "a read cannot write"
  // premise this rests on: a getter body can assign through `this`, and
  // that write is exactly what the frozen bit would refuse. Every other
  // record's read is a field load.
  {
    const pIr = L.mapTypeOf(L.typeOf(param.name));
    const pShape = pIr?.kind === "record" ? L.shapes.get(pIr.shapeId) : undefined;
    if (pShape !== undefined && shapeHasAccessorSlots(pShape)) return false;
  }

  let readsOnly = true;
  const visit = (n: ts.Node): void => {
    if (!readsOnly) return;
    // `arguments` reaches the value without naming the parameter at all,
    // so a body that mentions it defeats the reference walk below.
    if (ts.isIdentifier(n) && n.text === "arguments") { readsOnly = false; return; }
    if (ts.isIdentifier(n) && n !== param.name && n.text === param.name.getText()) {
      if (L.resolveValueSymbol(n) === paramSym) {
        const p = n.parent;
        const access =
          p !== undefined &&
          (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) &&
          p.expression === n
            ? p
            : undefined;
        if (access === undefined) {
          readsOnly = false; // the parameter used as a whole value
        } else {
          const ap = access.parent;
          const isAssignTarget =
            ap !== undefined && ts.isBinaryExpression(ap) && ap.left === access &&
            ap.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            ap.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
          const isUpdateTarget =
            ap !== undefined && (ts.isPrefixUnaryExpression(ap) || ts.isPostfixUnaryExpression(ap)) &&
            ap.operand === access;
          const isDeleteTarget =
            ap !== undefined && ts.isDeleteExpression(ap) && ap.expression === access;
          // `p.m(...)` — a method call through the parameter can mutate it
          // (`push`, `sort`, `set`, ...), so the read-only claim fails.
          const isCallReceiver =
            ap !== undefined && ts.isCallExpression(ap) && ap.expression === access;
          if (isAssignTarget || isUpdateTarget || isDeleteTarget || isCallReceiver) readsOnly = false;
        }
      }
    }
    if (readsOnly) ts.forEachChild(n, visit);
  };
  ts.forEachChild(calleeDecl.body, visit);
  return readsOnly;
}

/* ENUMERATION-ORDER REFILLS — the interned Object.keys / values / entries
 * helper bodies, rebuilt over a re-picked declaredOrder.
 *
 * These live beside the constructions they mirror, and they ARE those
 * constructions: each helper's body is filled by calling the refill once at
 * intern time, so there is no second spelling of the body that could drift
 * from the one a rebuild produces. reconcileKeyOrders calls the same
 * function again if it re-picks the shape's order, and so does a replayed
 * lowering fragment — both through applyEnumRefill's table, never directly.
 *
 * Every input is IR data or a registry lookup. That is the property that
 * lets a serialized fragment carry a DESCRIPTOR instead of a closure:
 * nothing reachable here touches a `ts.Node`, so nothing here needs the
 * ts.Program that lowered the module to still exist. The one exception is
 * `r.diag`, which is first-fill-only and provably unreachable on a refill —
 * see EnumRefill's own comment.
 */

/** The shape a refill names, or a compiler bug. A descriptor outlives the
 * fill that built it, so the registry lookup is the one thing that can have
 * gone missing, and a refill that silently did nothing would leave the
 * helper enumerating a stale order while JSON.stringify follows the new one
 * — the exact disagreement reconcileKeyOrders refuses to create. */
function refillShape(L: Lowerer, r: EnumRefill) {
  const shape = L.shapes.get(r.shapeId);
  if (!shape) {
    throw new Error(
      `compiler bug: enumeration refill '${r.impl}' for helper ${r.helper} names shape ` +
        `${r.shapeId}, which the shape registry does not hold`,
    );
  }
  return shape;
}

/** `%obj.keys.N` — one guarded push of each field NAME, in declaredOrder. */
function refillObjKeysHelper(Lu: unknown, r: EnumRefill): void {
  const L = Lu as Lowerer;
  const shape = refillShape(L, r);
  const { body, recvRef: ref, outRef, resultT, loc } = r;
  L.dropOwnKeyGuards(r.helper);
  body.length = 0;
  body.push({ kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: resultT, loc }, loc });
  // A SYMBOL-keyed member is not a string key: Object.keys, for-in, values and entries skip it.
  const order = (shape.declaredOrder ?? shape.fields.map((f) => f.name)).filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@")));
  const fillOrder = (order: string[], tgt: IrStmt[]): void => {
  for (const name of order) {
    const f = shape.fields.find((x) => x.name === name)!;
    const pushStmt: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "arrIntrinsic",
        method: "push",
        receiver: outRef,
        args: [{ kind: "strLit", value: f.name, type: STRING, loc }],
        type: F64,
        loc,
      },
      loc,
    };
    // Undefined-armed fields: the push is guarded by a tag test (the key
    // exists exactly when the arm is not undefined).
    const utag = f.type.kind === "union" ? L.armTag(f.type.unionId, UNDEFINED_T) : -1;
    const at = tgt.length;
    tgt.push(
      utag >= 0 && f.type.kind === "union"
        ? {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: f.type.unionId,
              tag: utag,
              negated: true,
              value: { kind: "recordGet", obj: ref, shapeId: r.shapeId, field: f.name, type: f.type, loc },
              type: BOOL,
              loc,
            },
            then: [pushStmt],
            else_: null,
            loc,
          }
        : pushStmt,
    );
    // A shape MATERIALISED out of a dynamic value answers its own keys from
    // the crossing's mask instead — installed after the whole walk, so an
    // unarmed shape keeps the tag test above verbatim.
    L.noteOwnKeyGuard(r.shapeId, f.name, ref, loc,
      { kind: "guardStmt", slot: { holder: tgt, at }, inner: pushStmt, outer: null, loc },
      r.helper);
  }
  };
  const fillOrderL = (ord: string[], tgt: IrStmt[]): void => {
    if (shape.keyList) fillWithKeyList(L, shape, r.shapeId, () => ref, ord, (n, into) => fillOrder([n], into), tgt, loc, (id, nm) => {
      const fn = L.liftedFns.find((f) => f.name === r.helper);
      if (fn && !fn.locals.some((l) => l.id === id)) fn.locals.push({ id, name: nm, type: F64, mutable: true });
    });
    else fillOrder(ord, tgt);
  };
  // One fill per key order. A shape every construction agrees on has one (its declaredOrder); a shape with several
  // (IrRecordShape.keyOrders) answers from the list of the order the instance was built in.
  if (shape.keyOrders === undefined) {
    fillOrderL(order, body);
  } else {
    const symless = (ko: string[]): string[] => ko.filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@")));
    const arms = shape.keyOrders.map((ko) => {
      const t: IrStmt[] = [];
      fillOrderL(symless(ko), t);
      return t;
    });
    let chain: IrStmt[] = arms[arms.length - 1]!;
    for (let i = arms.length - 2; i >= 0; i--) {
      chain = [{ kind: "if", cond: { kind: "recordKeyOrderIs", obj: ref, shapeId: r.shapeId, ix: i, type: BOOL, loc }, then: arms[i]!, else_: chain, loc }];
    }
    body.push(...chain);
  }
  body.push({ kind: "return", value: outRef, loc });
}

/** `%obj.values.N` / `%obj.entries.N` — Object.keys's body with the VALUE
 * pushed (narrowed out of its undefined arm) or the [key, value] tuple. */
function refillObjValuesHelper(Lu: unknown, r: EnumRefill): void {
  const L = Lu as Lowerer;
  const shape = refillShape(L, r);
  const { body, recvRef: ref, outRef, resultT, valueT, tupleT, loc } = r;
  const objMember = r.impl === "obj.entries" ? "entries" : "values";
  const argIr: IrType & { kind: "record" } = { kind: "record", shapeId: r.shapeId };
  // See EnumRefill.diag: a refill provably never reaches these arms, so a
  // refill that does is a compiler bug and stops the build.
  // Explicitly typed so TS treats the call as never-returning and
  // narrows after it, exactly as it does for L.unsupported itself.
  const refuse: (why: string) => never = (why) => {
    if (r.diag === undefined) {
      throw new Error(
        `compiler bug: enumeration refill '${r.impl}' for helper ${r.helper} reached a refusal ` +
          `('${why}') that its FIRST fill did not — a re-picked key order changed a per-field ` +
          `type decision, which it cannot do`,
      );
    }
    return L.unsupported("SC1090", r.diag.node as ts.Node, why);
  };
  L.dropOwnKeyGuards(r.helper);
  body.length = 0;
  body.push({ kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: resultT, loc }, loc });
  const member = r.diag?.member ?? objMember;
  // A SYMBOL-keyed member is not a string key: Object.keys, for-in, values and entries skip it.
  const order = (shape.declaredOrder ?? shape.fields.map((f) => f.name)).filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@")));
  const fillOrder = (order: string[], tgt: IrStmt[]): void => {
  for (const name of order) {
    const f = shape.fields.find((x) => x.name === name)!;
    const raw: IrExpr = { kind: "recordGet", obj: ref, shapeId: r.shapeId, field: f.name, type: f.type, loc };
    // The pushed element per member; null when the field's value cannot
    // flow into the result element type.
    const elemOf = (value: IrExpr, vt: IrType): IrExpr | null => {
      if (!valueT) return null;
      if (typeEquals(vt, valueT)) return value;
      // A dyn result element (a record with `unknown` / `any` members): every field crosses into the dyn tree.
      if (valueT.kind === "dyn" && L.dynConvertible(vt)) return { kind: "dynFrom", value, type: DYN, loc };
      if (valueT.kind === "union" && vt.kind !== "union") {
        const tag = L.armTag(valueT.unionId, vt);
        if (tag >= 0) {
          return { kind: "unionWrap", unionId: valueT.unionId, tag, value, type: valueT, loc };
        }
      }
      return null;
    };
    // Undefined-armed fields: the push is guarded by a tag test, and the
    // pushed value is the narrowed non-undefined arm.
    let guardUndefTag: number | null = null;
    let value: IrExpr = raw;
    let vt: IrType = f.type;
    if (f.type.kind === "union") {
      const undefTag = L.armTag(f.type.unionId, UNDEFINED_T);
      if (undefTag >= 0) {
        guardUndefTag = undefTag;
        const arms = L.unions.get(f.type.unionId)?.arms ?? [];
        const others = arms.filter((a) => a.kind !== "undefinedT");
        if (typeEquals(f.type, valueT ?? f.type)) {
          // The field union IS the result union (single-field shapes): push
          // the raw box — but then the undefined skip must NOT narrow.
          // Handled below via vt === valueT.
          value = raw;
          vt = f.type;
        } else if (others.length === 1) {
          vt = others[0]!;
          // A UNIT other arm (`null | undefined` fields — the mixed-defaults
          // spread idiom; undefined was filtered above, so the unit is
          // null): units carry no payload, so the guarded push writes the
          // unit LITERAL — unionNarrow to a unit arm (and unionWrap of a
          // narrowed unit) is malformed IR; the literal is the one legal
          // unit spelling.
          value = isUnitType(vt)
            ? { kind: "unitLit", unit: "null", type: vt, loc }
            : { kind: "unionNarrow", unionId: f.type.unionId, tag: L.armTag(f.type.unionId, vt), value: raw, type: vt, loc };
        } else {
          refuse(
            `Object.${member} over '${L.fmt(argIr)}' (field '${f.name}' is a multi-arm union that ` +
              "cannot re-tag into the result element type — read the fields directly)",
          );
        }
      } else if (!typeEquals(f.type, valueT ?? f.type)) {
        refuse(
          `Object.${member} over '${L.fmt(argIr)}' (field '${f.name}' is a union that cannot ` +
            "re-tag into the result element type — read the fields directly)",
        );
      }
    }
    const coerced = elemOf(value, vt);
    if (!coerced) {
      refuse(
        `Object.${member} over '${L.fmt(argIr)}' (field '${f.name}' of type '${L.fmt(f.type)}' ` +
          `cannot flow into the '${L.fmt(valueT!)}' result element — read the fields directly)`,
      );
    }
    const pushed: IrExpr =
      objMember === "values"
        ? coerced
        : {
            kind: "recordLit",
            fields: [
              { name: "0", value: { kind: "strLit", value: f.name, type: STRING, loc } },
              { name: "1", value: coerced },
            ],
            type: tupleT!,
            loc,
          };
    const pushStmt: IrStmt = {
      kind: "exprStmt",
      expr: { kind: "arrIntrinsic", method: "push", receiver: outRef, args: [pushed], type: F64, loc },
      loc,
    };
    const at = tgt.length;
    tgt.push(
      guardUndefTag !== null && f.type.kind === "union"
        ? {
            kind: "if",
            cond: { kind: "unionIsTag", unionId: f.type.unionId, tag: guardUndefTag, negated: true, value: raw, type: BOOL, loc },
            then: [pushStmt],
            else_: null,
            loc,
          }
        : pushStmt,
    );
    // Object.keys's row: an ARMED shape answers from the crossing's mask, so
    // values/entries stay in step with the key list.
    //
    // A CONJUNCTION here, not a replacement, and the reason is the pushed
    // VALUE rather than the key: an undefined-armed field is pushed NARROWED
    // to its non-undefined arm, so admitting a key the mask calls own while
    // the slot still holds the undefined arm (`{a: undefined}` crossing in)
    // would narrow an undefined arm and read the wrong payload. The tag test
    // stays outermost and the own test nests inside it — which loses exactly
    // the `{a: undefined}` case that values/entries already lose today, and
    // gains every inherited-member case.
    const guardTag = guardUndefTag;
    const guardType = f.type;
    L.noteOwnKeyGuard(r.shapeId, f.name, ref, loc,
      {
        kind: "guardStmt",
        slot: { holder: tgt, at },
        inner: pushStmt,
        outer:
          guardTag !== null && guardType.kind === "union"
            ? { unionId: guardType.unionId, tag: guardTag, value: raw }
            : null,
        loc,
      },
      r.helper);
    // AN OWN KEY HOLDING undefined. `Object.values({a: undefined})` is
    // `[undefined]` and entries is `[["a", undefined]]`: the key is own, so
    // the element is there. The statement above can only push a defined
    // value (it narrows past the undefined arm), so when the result element
    // can HOLD undefined, a second statement pushes it for the instance
    // whose mask calls the key own while the slot holds the undefined arm.
    // It exists only on an armed shape: the placeholder is an empty block
    // that stays one when nothing arms (an unarmed shape's undefined is an
    // absent key, as it always was).
    if (guardUndefTag !== null && valueT && valueT.kind === "union" && f.type.kind === "union") {
      const vUndef = L.armTag(valueT.unionId, UNDEFINED_T);
      if (vUndef >= 0) {
        const undefVal: IrExpr = {
          kind: "unionWrap",
          unionId: valueT.unionId,
          tag: vUndef,
          value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
          type: valueT,
          loc,
        };
        const pushedU: IrExpr =
          objMember === "values"
            ? undefVal
            : {
                kind: "recordLit",
                fields: [
                  { name: "0", value: { kind: "strLit", value: f.name, type: STRING, loc } },
                  { name: "1", value: undefVal },
                ],
                type: tupleT!,
                loc,
              };
        const pushU: IrStmt = {
          kind: "exprStmt",
          expr: { kind: "arrIntrinsic", method: "push", receiver: outRef, args: [pushedU], type: F64, loc },
          loc,
        };
        const atU = tgt.length;
        tgt.push({ kind: "block", body: [], loc });
        L.noteOwnKeyGuard(r.shapeId, f.name, ref, loc,
          {
            kind: "guardStmt",
            slot: { holder: tgt, at: atU },
            inner: pushU,
            outer: { unionId: f.type.unionId, tag: guardUndefTag, value: raw, negated: false },
            loc,
          },
          r.helper);
      }
    }
  }
  };
  const fillOrderL = (ord: string[], tgt: IrStmt[]): void => {
    if (shape.keyList) fillWithKeyList(L, shape, r.shapeId, () => ref, ord, (n, into) => fillOrder([n], into), tgt, loc, (id, nm) => {
      const fn = L.liftedFns.find((f) => f.name === r.helper);
      if (fn && !fn.locals.some((l) => l.id === id)) fn.locals.push({ id, name: nm, type: F64, mutable: true });
    });
    else fillOrder(ord, tgt);
  };
  // One fill per key order. A shape every construction agrees on has one (its declaredOrder); a shape with several
  // (IrRecordShape.keyOrders) answers from the list of the order the instance was built in.
  if (shape.keyOrders === undefined) {
    fillOrderL(order, body);
  } else {
    const symless = (ko: string[]): string[] => ko.filter((n) => !(n.startsWith("__@") && !n.startsWith("__@ord@")));
    const arms = shape.keyOrders.map((ko) => {
      const t: IrStmt[] = [];
      fillOrderL(symless(ko), t);
      return t;
    });
    let chain: IrStmt[] = arms[arms.length - 1]!;
    for (let i = arms.length - 2; i >= 0; i--) {
      chain = [{ kind: "if", cond: { kind: "recordKeyOrderIs", obj: ref, shapeId: r.shapeId, ix: i, type: BOOL, loc }, then: arms[i]!, else_: chain, loc }];
    }
    body.push(...chain);
  }
  body.push({ kind: "return", value: outRef, loc });
}

registerEnumRefill("obj.keys", refillObjKeysHelper);
registerEnumRefill("obj.values", refillObjValuesHelper);
registerEnumRefill("obj.entries", refillObjValuesHelper);


/** `m.set(k, v)` / `m.add(v)` on an untyped Map or Set refuses a key or value
 * that would be stored as an OBSERVABLE COPY. A static record or array
 * crosses into the dyn container by a copy (the two representations are
 * different memory), so the container would hold a snapshot while the
 * program keeps mutating the original, and `m.get(k).n` would answer the
 * stale value where Node has one object. Nothing here can alias them, so the
 * build says so instead of storing the copy. A binding initialized by an
 * object or array LITERAL never reaches this: markProxyBindings makes it the
 * dyn value itself, one identity. A literal or call result is consumed by
 * the conversion and nothing can observe the difference. */
function fenceObservableContainerStore(
  L: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recvTs: ts.Type,
  args: IrExpr[],
): void {
  const name = access.name.text;
  if ((name !== "set" && name !== "add") || !isAnyDynContainer(L, recvTs)) return;
  args.forEach((a, i) => {
    if (a.kind === "dynFrom" && dynCopyIsObservable(a.value) && !dynCopyHasLiveView(a.value)) {
      L.unsupported(
        "SC1090",
        call.arguments[i] ?? call,
        `storing '${L.fmt(a.value.type)}' value '${call.arguments[i]?.getText() ?? ""}' in an untyped Map or Set ` +
          `(the container would hold a COPY: the program keeps naming the original, so a later mutation would ` +
          `be invisible through the container where Node has one object — bind it with an object or array ` +
          `literal in this scope, or hold it as an untyped value)`,
      );
    }
  });
}

/** The Buffer-only methods of a bytes receiver (slices, writes, equals, compare, copy): the runtime's
 * Buffer-only body (scr_dyn_buffer_only_method, scr_json.c) through the dyn method route, with the
 * checker's result type recovered by coerceInto. swap16/32/64 and BigInt stay fenced. */
const BUF_ONLY_RESULT: Record<string, IrType> = (() => {
  const out: Record<string, IrType> = {};
  for (const n of ["asciiSlice", "base64Slice", "base64urlSlice", "latin1Slice", "hexSlice", "ucs2Slice", "utf8Slice"]) out[n] = STRING;
  for (const n of ["asciiWrite", "base64Write", "base64urlWrite", "latin1Write", "hexWrite", "ucs2Write", "utf8Write", "write", "compare", "copy"]) out[n] = F64;
  for (const n of ["writeBigInt64LE", "writeBigInt64BE", "writeBigUInt64LE", "writeBigUInt64BE", "writeBigUint64LE", "writeBigUint64BE"]) out[n] = F64;
  for (const n of ["readBigInt64LE", "readBigInt64BE", "readBigUInt64LE", "readBigUInt64BE", "readBigUint64LE", "readBigUint64BE"]) out[n] = BIGINT;
  out["inspect"] = STRING;
  out["toJSON"] = DYN;
  out["equals"] = BOOL;
  return out;
})();
function bufOnlyDynCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression, recv: IrExpr): IrExpr | null {
  const m = access.name.text;
  const want = BUF_ONLY_RESULT[m];
  if (want === undefined || recv.type.kind !== "bytes" || !isJsSourceFile(call.getSourceFile()) || L.dynamic) return null;
  if (call.questionDotToken || access.questionDotToken || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
  const loc = locOf(call);
  const dynCall: IrExpr = {
    kind: "dynInvoke",
    recv: { kind: "dynFrom", value: recv, type: DYN, loc },
    method: m,
    calleeName: v8CallSite(access),
    args: call.arguments.map((x) => L.lowerExprExpecting(x, DYN)),
    type: DYN,
    loc,
  };
  return L.coerceInto(call, dynCall, want);
}


