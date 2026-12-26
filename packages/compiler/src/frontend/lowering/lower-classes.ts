/* Class lowering: shape collection over the single-inheritance graph
 * (fields, methods, accessors, overrides), constructor/member lowering with
 * synthesized derived ctors and field initializers, super calls and super
 * accessor access, upcasts, `new` expressions, and the builtin Error
 * hierarchy registration. */
import { provenanceTreeRoot, publishesFieldsAsAssignments } from "../provenance.js";
import { provenancePackageOfFile } from "../provenance-registry.js";
import { isPrintArgLiteral } from "./inspect-any-literal.js";
import type { ScrDiagnostic } from "../../diagnostics/diagnostic.js";
import { protoDataFieldNames, registerProtoData } from "./lower-protodata.js";
import { appliesEmitterMixin, EMITTER_MIXIN_FIELD, graftCtorEmitterInit } from "./lower-emitter-mixin.js";
import { mixinListenersReadThis } from "./lower-emitter.js";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { agentPortInfo, nodeAgentHeritage } from "../node-agent-port.js";
import { inOwnShadowFamily } from "./lower-ownshadow.js";
import { ctorFieldFillProven } from "./ctor-fill-proof.js";
import { EMITTER_CELL_NAMES, GRAFTED_EMITTER_CELL_CLASSES, GRAFTED_EMITTER_CLASSES, BOOL, canBoxClassIntoDyn, canBoxFuncIntoDyn, canDynCheckTo, CLASS_PROPS_FIELD as IR_CLASS_PROPS_FIELD, EMITTER_MIXIN_FIELD_NAME, DATE_T, DYN, F64, bytesOf, canConvertToDyn, IrClassDef, IrExpr, IrFunction, IrGlobal, IrLocal, IrParam, IrStmt, IrType, JSVAL, RUNTIME_EMITTER_CLASS, RUNTIME_ERROR_CLASSES, RUNTIME_STREAM_CLASSES, STRING, SrcLoc, NULL_T, UNDEFINED_T, URL_T, VOID, arrayOf, isRefCounted, isSupportedMapKey, isSupportedMapValue, isSupportedSetElem, weakMapOf, isUnitType, mapOf, setOf, typeEquals } from "../../ir/nodes.js";
import { lowerAbortControllerNew } from "./lower-abort.js";
import { lowerEventNew } from "./lower-event.js";
import { engineFunctionCtor } from "./lower-engine-fn.js";
import { implicitDefaultInstance, implicitDetachedInstance, detachedThisClassOf, markDetachedThis, MAX_GENERIC_INSTANCES, inStrictCode, bindingNeverReassigned, genericCallInstance, implicitAnyParamSymbolsOf, implicitCallInstance, implicitInstanceLike, implicitMonoFile, omittedArgFor, type GenericFnInfo, type GenericInstance, type ParamShape, appendImplicitUndefinedReturn, bindArgumentsParams, bodyReadsArguments } from "./lower-calls.js";
import { isNodeSqliteDeclaration, admitWeakTableIr, genResultRecord, isGenericCallableMemberType, runtimeStreamClassOf, typeKey } from "../types.js";
import { cjsClassExprWholeExportOf, isCjsJsFile, isJsSourceFile, isModuleExportsAccess, locOf } from "../program.js";
import { pairedProtoClassInfoFor, pairedProtoClassOfValue, protoClassArmOn, protoClassInfoFor, protoClassOfNamespaceMember, protoDataGetterFns } from "./proto-class-consume.js";
import { PoisonError, dynFallbackType, dynUndefinedExpr, fnValueCodeOfNode, newFnCtx, own } from "./lowerer.js";
import { isBufferSpeciesCtor, lowerFastBufferNew, bufEncoding, lowerMapCloneNew, lowerMapSeedArrayNew } from "./lower-containers.js";
import { protoContextRefusal, unboundGenericClosures, unboundMethodThunk, fnOwnCounters, fnOwnPropBox, fnOwnWhy, probeLower, pureReemittable } from "./lower-exprs.js";
import { lowerDateNumArg, lowerSearchParamsNew } from "./lower-builtins.js";
import { readFileSync } from "node:fs";
import { requiresDynamicPackageDiag, requiresDynamicTypeDiag, unsupportedDiag } from "../../diagnostics/diagnostic.js";
import { lowerSqliteNew } from "./lower-sqlite.js";
import { lowerDnsResolverNew } from "./lower-dgram.js";
import { lowerWrtcNew } from "./lower-wrtc.js";
import { lowerAbsentRequireNew } from "./lower-require-absent.js";
import { STREAM_API_MEMBERS, STREAM_PROP_MEMBERS, UNDERSCORE_METHODS, lowerStreamNew, lowerStreamSuperCall, streamCtorShape } from "./lower-stream.js";
import { erasableSuperDelegation } from "./lower-emitter.js";
import { emitOverrideShapeReason, emitSpecSuperForward, emitterRooted, lowerEmitterSuperCall, type EmitOverrideRec } from "./lower-emitter.js";
import { declSymbolOf, identifierIndexOf } from "./lower-modules.js";
import { erasedViewOfRef, viewBaseOfInstance, withoutErasedViews } from "./lower-erasedview.js";
import { boundedKeyValuesOf, bufferValueOf, uniqueSymbolKeyOf } from "./lower-exprs.js";
import { isNetBlockListCtor, isNetSocketCtor, lowerNetBlockListNew, lowerHttpAgentNew, lowerHttpServerNew, lowerNetSocketNew } from "./lower-server.js";
import { ambientNsRootOf, ambientUndefReadType, ambientUndefVarRootOf, ambientUndefinedClassSymbolOf, ambientUndefinedFnSymbolOf, fenceEarlyAliasUse, fenceEarlyNsMemberRef, nsMemberIdentOf, nsUndefRead } from "./lower-namespaces.js";
import { classSourceText } from "../fn-srctext.js";
import { classProtoPlan, dynProtoFns } from "./lower-evalclass.js";
import { ctorRebindRows, familyRebindsConstructor } from "./lower-protodata.js";
import { EVAL_ENV_SYM, classCtorLength, dynLenFn, dynSrcFn, dynNewArgExpr, ensureEvalClass, evalDynFns, evalInstanceDynFns, evalStaticInfoOf, isEvalClassNode, lowerEvalClassExpr, lowerEvalClassNew, lowerEvalClassProperty } from "./lower-evalclass.js";
import { bodylessMixinCalleeOf, mixinResultBindingClassOf, type MixinInstanceInfo } from "./lower-mixins.js";

/** The weak collections' constructor hints. Shared: the stdlib `new`
 * chokepoint reads them out of its ctorHints table, and the Map branch —
 * which claims the WeakMap symbol so a class-instance-keyed WeakMap can
 * ride the identity Map — routes the non-riding shapes here rather than
 * report them as Map key errors. */
const WEAK_COLLECTION_HINTS = {
  WeakMap:
    "WeakMap is supported, but only for keys whose death this runtime observes on every " +
    "route the value can die by — Uint8Array, ARRAYS of any element type, and a bare " +
    "'object' (TypeScript's 'object' is a top type over every non-primitive, which lowers " +
    "to the dyn). An 'object'-keyed table is keyed on each value's PAYLOAD rather than on " +
    "its dyn box — the box is a boundary artifact and two boxes of one value are the same " +
    "JS value — so it admits a Uint8Array, an array, or a value already typed 'unknown', " +
    "and set() refuses the rest by name at run time. A RECORD key is refused because it " +
    "width-coerces, so the entry would be keyed on the copy's address and not the " +
    "caller's; a CLASS INSTANCE because an acyclic class is allocated without a cycle " +
    "header and never reaches the collector-side hook. Values must be a reference type " +
    "(a scalar has no pointer for the table to hold) — that is the one this program is " +
    "most likely to have hit if its key type is fine. A strong Map accepts the refused " +
    "keys today, but it RETAINS them — for a cache keyed on a long-lived object that is " +
    "unbounded growth",
  WeakSet:
    "WeakSet has no lowering yet. Its keys would ride the same machinery WeakMap now " +
    "uses (packages/runtime/src/scr_weak.c) — nothing about reference counting prevents " +
    "it, it simply has not been built. A strong Set behaves identically in-language but " +
    "RETAINS its elements, which is the difference a WeakSet exists for",
} as const;

/** One entry of ClassInfo.methods — a method's ABI signature as the class
 * declares it. Named because the vtable-slot rules compare two of them
 * (the slot's and an override's) and needed a spelling to pass around. */
/** NODE'S OWN-PROPERTY ORDER OF A CLASS'S FIELDS (IrClassDef.keyOrder). The
 * layout order is not the creation order: reorderFieldsByCtorWrites moves a
 * JS constructor's writes into the layout, so a declared field the
 * constructor writes late would list early. Node defines the declared fields
 * at construction, in declaration order, before the constructor body runs;
 * assigned-only fields follow in layout order. Returns undefined when that
 * equals the layout order. */
function classKeyOrderNames(
  decl: ts.ClassDeclaration | ts.ClassExpression,
  base: ClassInfo | null | undefined,
  fieldOrder: ClassInfo["fieldOrder"],
): string[] | undefined {
  const own = fieldOrder.filter((f) => f.redeclared !== true).map((f) => f.name);
  const declared: string[] = [];
  for (const m of decl.members) {
    if (!ts.isPropertyDeclaration(m) || !ts.isIdentifier(m.name)) continue;
    if ((ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) continue;
    if (own.includes(m.name.text) && !declared.includes(m.name.text)) declared.push(m.name.text);
  }
  const rest = own.filter((n) => !declared.includes(n));
  const baseOrder = base ? (base.def.keyOrder ?? base.def.fields.map((f) => f.name)) : [];
  const keep = (n: string): boolean => !n.startsWith("%") && !n.startsWith("#");
  const all = [...new Set([...baseOrder, ...declared, ...rest])].filter(keep);
  const layout = [...new Set([...(base?.def.fields ?? []).map((f) => f.name), ...own])].filter(keep);
  if (all.length === layout.length && all.every((n, i) => n === layout[i])) return undefined;
  return all;
}

/** THE INFERRED FIELDS OF A JS CLASS (IrClassDef.ordered): the own fields the
 * class body does not declare and the constructor's parameter properties do
 * not name. A JS constructor or method creates them by assignment, so their
 * insertion order is per instance. TypeScript classes have none: their
 * fields are declared, and their order is the declaration order (classKeyOrderNames). */
function classOrderedNames(
  decl: ts.ClassDeclaration | ts.ClassExpression,
  fieldOrder: ClassInfo["fieldOrder"],
): string[] {
  if (!isJsSourceFile(decl.getSourceFile())) return [];
  const declared = new Set<string>();
  const params = new Set<string>();
  for (const m of decl.members) {
    if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name)) declared.add(m.name.text);
    if (ts.isConstructorDeclaration(m)) {
      for (const p of m.parameters) {
        if (ts.isIdentifier(p.name) && (ts.getModifiers(p) ?? []).length > 0) params.add(p.name.text);
      }
    }
  }
  const out: string[] = [];
  for (const f of fieldOrder) {
    if (f.redeclared === true || params.has(f.name)) continue;
    if (f.name.startsWith("%") || f.name.startsWith("#")) continue;
    // The hidden emitter slot of a grafted class is no property of the instance (the emitter's own keys are noted
    // where EventEmitter.call(this) runs instead).
    if (f.emitterSlot === true) continue;
    if (!out.includes(f.name)) out.push(f.name);
  }
  // An own-shadow flag (`#__sc_own$<method>$...`, js-desugar.ts) is written on the shadowed
  // property's first write, so it takes the inferred-field ordinal of that key.
  for (const m of decl.members) {
    if (ts.isPropertyDeclaration(m) && ts.isPrivateIdentifier(m.name) && m.name.text.startsWith("#__sc_own$") && !out.includes(m.name.text)) {
      out.push(m.name.text);
    }
  }
  return out;
}

export interface MethodSig {
  params: ParamShape[];
  ret: IrType;
  abstract?: true;
  async?: true;
  gen?: { yieldT: IrType; nextT: IrType; resultShapeId?: string };
  /** The body reads `arguments` and DECLARES parameters: params is the one
   * trailing dynRest shape carrying the whole argument list, and the
   * prologue re-binds the declared names off it (bindArgumentsParams). A
   * method that declares none and reads `arguments` has the dynRest shape
   * alone and no flag. */
  argsBound?: true;
}

/** True when a function expression's own body names `this` (arrow bodies see the enclosing `this`, so an arrow never does;
 * nested non-arrow functions and classes have their own). */
export function functionBodyNamesThis(fn: ts.FunctionExpression | ts.ArrowFunction): boolean {
  if (ts.isArrowFunction(fn)) return false;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (n.kind === ts.SyntaxKind.ThisKeyword) { found = true; return; }
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isMethodDeclaration(n) || n.kind === ts.SyntaxKind.GetAccessor || n.kind === ts.SyntaxKind.SetAccessor) return;
    ts.forEachChild(n, visit);
  };
  if (fn.body !== undefined) ts.forEachChild(fn.body, visit);
  return found;
}

/** True when some class in `base`'s chain owns the instance-override slot `name`. */
function inheritedShadowSlot(base: ClassInfo, name: string): boolean {
  for (let c: ClassInfo | null = base; c !== null; c = c.base) if ((c.shadowFields?.has(name) === true || c.shadowLate?.has(name) === true)) return true;
  return false;
}
function inheritedShadowReadsThis(base: ClassInfo, name: string): boolean {
  for (let c: ClassInfo | null = base; c !== null; c = c.base) if (c.shadowReadsThis?.has(name) === true) return true;
  return false;
}

export interface ClassInfo {
  /** applyMixin(this, EventEmitter) graft (lower-emitter-mixin.ts): the hidden emitter slot holds the emitter. */
  emitterMixin?: true;
  def: IrClassDef;
  /** ALL fields visible on instances — the inherited ones included — for
   * receiver-side lookup (def.fields carries the layout order). */
  fields: Map<string, IrType>;
  /** OWN fields only (declaration order) with their initializers: the
   * class's constructor runs exactly these — inherited fields initialize in
   * the base constructor, before/via super(). */
  fieldOrder: { name: string; type: IrType; initializer: ts.Expression | undefined; /** Hidden emitter slot of an applyMixin(Y, EventEmitter) graft (lower-emitter-mixin.ts): initialised to a new emitter. */ emitterSlot?: true; /** Redeclared INHERITED field: the initializer assigns the base slot at this position; no new slot (def.fields excludes it). */ redeclared?: true; /** BARE redeclare of an inherited undefined-armed slot (`override x: T;`, no initializer): Node [[Define]]s the own property to undefined at this position, so the lowering writes the interned undefined arm into the inherited slot — the reset itself, not a value the source spells. Carries `decl` as its blame node (there is no initializer expression to locate). */ resetsToUndefined?: { decl: ts.PropertyDeclaration } }[];
  /** OWN declared methods only — inherited lookups walk the base chain
   * (findMethodOn). An `abstract` entry is a signature with no body (and
   * no module function): it declares the vtable slot; concrete subclasses
   * fill it (tsc guarantees every instantiable class implements).
   * #PRIVATE members key by their spelled name ('#m', "get:#x") — no
   * public identifier can collide, subclass redeclarations of an
   * inherited private name are fenced at collection, and tsc confines
   * every access site to the declaring class's body, so the base-chain
   * walk IS lexical resolution and privates never join vtables (JS's
   * no-dynamic-dispatch semantics by construction). A `gen` entry is a
   * #private GENERATOR method: the body is a generator IrFunction and
   * calls enter through its gen-spawn wrapper. */
  methods: Map<string, MethodSig>;
  /** OWN GENERIC instance methods (own type parameters — `m<T>(x: T)`),
   * monomorphized per call site like top-level generic functions: instance
   * `n` is the module function `%C.m%n` taking `this` as param 0. They
   * never enter `methods` (no single ABI signature, no vtable slot), so
   * dispatch is STATIC — calls resolve the nearest declarer on the
   * receiver's static class, and a receiver whose runtime class could
   * override (genericOverrideBelow) must be exact or fences. Inherited
   * lookups walk the base chain (findGenericMethodOn). */
  genericMethods?: Map<string, GenericFnInfo>;
  /** OWN GENERIC static methods — `%C.static:m%n` module functions, the
   * generic twin of staticMethods (same this/super fence, same
   * through-a-VALUE shadowing rules via staticShadowBelow). */
  genericStatics?: Map<string, GenericFnInfo>;
  /** DEFERRED-INIT fields (inherited included, like `fields`): a
   * `stream!: T` definite-assignment assertion (or an SPI-off
   * initializer-less field) whose first assignment happens past the
   * constructor's top level. The SLOT is the undefined-armed union —
   * allocation writes the interned undefined, exactly Node's
   * pre-assignment read — writes wrap into the arm, and every READ is a
   * CHECKED extraction back to the declared type: a genuinely
   * unassigned read throws the catchable TypeError instead of yielding
   * an undefined the declared type cannot hold (SEMANTICS.md). */
  deferredInitFields?: Set<string>;
  /** `cache!: Map<..>` (and Set): pointer-backed fields no union can carry,
   * assigned past the constructor's top level. The slot stays the plain
   * pointer; NULL is Node's undefined (lower-absent.ts nullableFieldRead). */
  nullableFields?: Set<string>;
  /** JS instance properties this class has ONLY because the constructor
   * scan COLLECTED them: assigned in a method, or in a conditional
   * constructor position, and never declared in the class body. They are
   * the only fields whose slot can be occupied while the PROPERTY does not
   * exist -- Node creates it at the first write -- so they are the only
   * ones for which `k in instance` has to read the slot's undefined arm
   * instead of folding to the layout's constant `true`.
   *
   * A DECLARED field is not one of these, and the distinction is the whole
   * point. `class D { optional?: string }` defines `optional` on every
   * instance as `undefined` under class-fields semantics, so Node answers
   * `true` for it before anything is assigned; tests/corpus/4272 asserts
   * exactly that, and an `in` rule keyed on "the slot has an undefined
   * arm" got it wrong. Inherited entries are carried down like
   * deferredInitFields'. */
  collectedFields?: Set<string>;
  /** Names of OWN function-valued properties this class's constructor
   * assigns over a prototype method of the same name (not inherited: the
   * class that assigns declares it). The slot is in `fields`, undefined-armed. */
  shadowFields?: Set<string>;
  /** The subset of shadowFields whose assigned function may read `this` (a function expression whose body names `this`
   * outside any nested non-arrow function, or any value the scan cannot see into): a call through the slot opens the
   * ambient-receiver window with the instance, which is JS's `obj.m()` receiver for an own property function. */
  shadowReadsThis?: Set<string>;
  /** Instance-override slots over a LATE method of this class (the method body registers after collection): the slot is a field here; lowerer's post-lowering applyInstanceOverrides wraps `%C.m`. */
  shadowLate?: Set<string>;
  /** The enclosing locals a lifted local class reads, as hidden fields: the
   * constructor takes their values as trailing parameters and `new C` sites
   * pass them; reads of the binding inside the class read the field. */
  captures?: { sym: ts.Symbol; field: string; type: IrType }[];
  /** PER-EVALUATION class (a class expression inside a function,
   * lower-evalclass.ts): the plan naming its static-side class and the
   * bindings that class carries. */
  evalClass?: import("./lower-evalclass.js").EvalClassInfo;
  /** On a per-evaluation STATIC SIDE class (the object a class value is): the
   * instance class its evaluations construct. */
  evalStaticOf?: ClassInfo;
  /** The subset of `collectedFields` whose undefined arm means ABSENT and
   * nothing else — the slots every ENUMERATION surface has to skip while
   * the arm is live, because in Node the property does not exist until its
   * write runs (`util.inspect` prints `C { a: 1 }`, not
   * `C { a: 1, b: undefined }`).
   *
   * Membership is decided by the program's ASSIGNMENTS, not by the
   * property's type — see undefArmIsAbsenceOnly and
   * undefWrittenPropNames. The checker's own type cannot decide it: tsc
   * arms a conditionally-assigned JS property itself (`if (f) this.b = 2`
   * types `b` as `number | undefined`), so an undefined arm there says
   * "the write may not have run", which is the very thing the slot
   * represents rather than evidence against it.
   *
   * The two kinds deliberately left out both keep printing the arm,
   * because a wrong answer in the other direction is no better than the
   * one this fixes:
   *
   *   - a CHECKED-DYNAMIC slot (the implicit-`any` field —
   *     `this._connectionCallback = callback`), where `undefined` is a dyn
   *     KIND that an explicit `obj.connect(undefined)` writes just as the
   *     initializer does, and nothing distinguishes them;
   *   - a name some assignment ANYWHERE in the program can store
   *     undefined into, including from outside the class.
   *
   * Inherited entries seed from the base like `collectedFields`. */
  absentTrackedFields?: Set<string>;
  /** Checked-dynamic fields under a prototype-data name (`C.prototype.name = v`) that start as the ABSENT marker: no own property
   * exists until a write runs, an own write of undefined is a real own undefined, and a read of an absent field answers the
   * prototype's datum. Inherited down the base chain. */
  absentInitFields?: Set<string>;
  /** null for the builtin error classes (runtime-provided; no source).
   * Class EXPRESSIONS carry their ts.ClassExpression here — members,
   * accessors, and locs read identically off either form. */
  decl: ts.ClassLikeDeclaration | null;
  /** SYNTHESIZED from a JavaScript pre-class constructor (proto-class.ts).
   * `decl` is null here as it is for the builtin error classes, and the two
   * have to be told apart: a prototype-class has bodies to lower and fields
   * to write, a builtin error has neither. */
  protoClass?: true;
  /** Runtime-provided builtin (the Error hierarchy): no bodies lower, `new`
   * and super() calls become error.* libCalls, toString is the runtime's. */
  builtinError?: true;
  /** Runtime-provided node:events EventEmitter: no bodies lower, `new` and
   * super() become emitter.* libCalls, and the whole method surface
   * (on/emit/...) lowers through lower-emitter.ts over any class rooted
   * here. Subclass structs embed the ScrEmitter prefix. */
  builtinEmitter?: true;
  /** Runtime-provided node:stream class (Readable/Writable/Duplex/
   * Transform/PassThrough — emitter-rooted): no bodies lower, `new`
   * becomes a stream constructor libCall, the stream method/property
   * surface lowers through lower-stream.ts, and the emitter surface rides
   * the base chain. The value names which SIDES the class carries. User
   * `extends` of these classes is fenced at the declaration (phase 1). */
  builtinStream?: "r" | "w" | "rw";
  /** This class's own `emit` override in the FORWARDING SHAPE (the one
   * EventEmitter member a subclass may re-declare): never in `methods` —
   * emit calls keep routing through the emitter spoke, which lowers the
   * body once per event name as the specialization method `emit:<event>`
   * (lower-emitter.ts's emit-overrides block has the whole story). */
  emitOverride?: EmitOverrideRec;
  ctor: ts.ConstructorDeclaration | ts.FunctionDeclaration | ts.FunctionExpression | null;
  /** PARAMETER PROPERTIES (`constructor(public x: number)`), in parameter
   * order: each declares a field (placed BEFORE the class's declared
   * fields in the layout — Node's transform hoists the definitions to the
   * top of the class body, verified) and assigns it from the parameter's
   * body local AFTER the field initializers run (Node's order: super() →
   * field initializers → parameter-property assignments → ctor body). */
  paramProps?: { name: string; type: IrType; param: ts.ParameterDeclaration }[];
  /** EFFECTIVE constructor params: the own constructor's, or (constructor
   * omitted) the base's — `new Derived(...)` is typed by tsc against the
   * inherited signature, and the synthesized constructor forwards to it
   * (forwarding the completed ABI values; defaults apply in the base). */
  ctorParams: ParamShape[];
  base: ClassInfo | null;
  /** DIRECT subclasses, filled as derived classes collect — the frontend's
   * side of whole-program devirtualization (overrideBelow). */
  subclasses: ClassInfo[];
  /** Property names whose setter this class SYNTHESIZES as a throw: a
   * getter-only override shadows an inherited get/set pair in JS, so a
   * base-typed write reaches this class and throws TypeError (Node's
   * behavior, matched exactly — see collectClassShape). */
  throwingSetters: string[];
  /** STATIC fields — the honest static subset: each is a module global
   * (`%g.s.<C>.<name>`), assigned once in the declaring file's %init at
   * the class statement's source position (exactly when JS evaluates
   * static initializers, so an initializer reading earlier module
   * bindings sees their values), and read as `C.name` anywhere
   * (lowerStaticFieldRead). Writable (non-readonly) fields are MUTABLE
   * globals; writes lower only through the DECLARING class's own name
   * (`D.x = v` where x is inherited creates an OWN property on D in JS —
   * different storage — and writes through class VALUES would need the
   * same dynamic story: both are named fences). An INITIALIZER-LESS field
   * (`static tag?: string`) has `initializer: undefined` and takes JS's
   * undefined at the same position: Node [[Define]]s the property when the
   * class statement evaluates, and a read before any write answers
   * undefined — so the global's one write in %init is the undefined arm.
   * Only a type that can HOLD undefined qualifies; the rest, and
   * accessors, keep the fence. `decl` is the declaration itself — the
   * source position and the blame node when there is no initializer to
   * carry either. */
  staticFields: { name: string; type: IrType; initializer: ts.Expression | undefined; decl: ts.PropertyDeclaration; globalId: string; readonly: boolean; viaPrototype?: true; lying?: true }[];
  /** Static member names this class DECLARES and does NOT lower — static
   * accessors, `static x?: T = e`, an initializer-less static whose type
   * cannot hold undefined. They are not storage, but they ARE own
   * properties on the class object at runtime, so a chain walk must stop
   * at them: `Sub.tag` where Sub declares a static getter and Base a
   * static field reads SUB's getter in JS, never Base's storage.
   * findStaticOn and staticShadowBelow consult this, and the use site
   * takes the ordinary unsupported-static fence instead of the base's
   * answer. `declare static x: T` is NOT here: it is type-only, installs
   * no own property, and the walk past it to the base is JS's own
   * lookup. Absent when the class hides nothing. */
  uncollectedStatics?: Set<string>;
  /** STATIC methods — ordinary module functions named `%C.static:m` (the
   * accessor-colon trick: no user identifier can spell it, and statics
   * never join vtables, so IrClassDef doesn't know them). `C.m(args)` is
   * a direct call; `const f = C.m` a zero-capture closure; calls through
   * class VALUES devirtualize when no strict descendant redeclares the
   * member. `this`/`super` inside fence at lowering (JS binds `this` to
   * the RECEIVER class — dynamic). Absent on builtin classes. */
  staticMethods?: Map<string, { params: ParamShape[]; ret: IrType; member: ts.MethodDeclaration }>;
  /** STATIC accessors, keyed `get:p` / `set:p` (the accessor-colon trick
   * again: no user identifier spells it, so they never collide with a
   * method or field of the same property name) and lowered exactly like
   * static methods as module functions `%C.static:get:p` /
   * `%C.static:set:p` with no `this` (a static accessor's `this` is the
   * RECEIVER class — dynamic, so both the body fence and the through-a-
   * value shadow rules of static methods apply verbatim). `C.p` reads call
   * the getter, `C.p = v` statements call the setter; a class that
   * declares only one half answers undefined / ignores the write in JS, so
   * the missing half keeps the fence. */
  staticAccessors?: Map<string, { params: ParamShape[]; ret: IrType; member: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration }>;
  /** `static { ... }` blocks, in declaration order. They are DECLARATION-TIME
   * CODE, not shape: JS runs each block once when the class statement
   * evaluates, whether or not anything ever references the class — so their
   * statements lower into the declaring file's %init at the class statement's
   * source position, interleaved with the static field initializers in member
   * order (lowerStaticFieldInits). `this` inside a block (the class
   * constructor value — no value form here) fences at collection. Absent on
   * builtin classes and classes without blocks. */
  staticBlocks?: ts.ClassStaticBlockDeclaration[];
  /** SYMBOL-KEYED fields (`this[kLimit] = v` where kLimit is a module-level
   * `const k = Symbol(...)`): the key's unique-symbol identity is a
   * compile-time constant, so each key resolves to an ORDINARY hidden slot
   * in the static layout — no runtime symbol table exists. The map goes
   * key-symbol → layout field name (`Symbol(limit)`, Node's inspect
   * spelling); inherited entries are seeded from the base like `fields`.
   * Absent on builtin classes and classes with no symbol-keyed fields. */
  symbolFields?: Map<ts.Symbol, string>;
  /** The subset of `symbolFields` declared by an `Object.defineProperty`
   * HIDDEN data descriptor (`enumerable: false`) rather than by a
   * constructor assignment — non-enumerable own symbol properties, which
   * Node's inspect omits and object spread does not copy. Layout-wise they
   * are ordinary slots; only their OBSERVABILITY differs, so every
   * enumeration path reads this set. Inherited entries seed from the base
   * like `symbolFields`. */
  hiddenSymbolFields?: Set<string>;
  /** True when the class carries the RUN-TIME property table — the single
   * `%props` field an `Object.defineProperty(<an instance>, <a
   * string-typed key>, desc)` site somewhere in the program needs
   * (definePropTableSiteOf's shape; zapo's `install.ts:114`). Set on
   * every class in the hierarchy that declares it and inherited by
   * subclasses with the field, because the table is per INSTANCE.
   *
   * Every surface that could answer a property question about an
   * instance has to read it once this is true: `in` (both the literal
   * and the run-time key), and util.inspect. The others — Object.keys,
   * for-in, spread, JSON.stringify, getOwnPropertyNames, delete,
   * hasOwnProperty — refuse over a class receiver today and keep
   * refusing, which is what keeps the slice exact rather than partial.
   * If one of them ever gains a lowering, this flag is what it has to
   * consult. */
  hasPropsTable?: boolean;
  /** GENERIC class FAMILY (`class Box<T>` itself): the synthetic,
   * never-constructed ancestor every instantiation extends. It owns what
   * JS's one runtime `Box` owns — the statics (one storage location for
   * every instantiation) and the `instanceof Box` interval — and declares
   * no fields, no instance methods, no constructor function. Construction
   * and instance types resolve to instantiations instead (`generic`
   * carries the instance table). */
  generic?: GenericClassInfo;
  /** GENERIC FAMILY whose `extends` clause mentions its OWN type parameters
   * (`class Wrap<T> extends Box<T>`): the base is a DIFFERENT class per
   * instantiation (`Box%0` for `Wrap<number>`, `Box%1` for `Wrap<string>`),
   * so no single family node can sit above all of them and the family is
   * NOT in its instantiations' base chain. It keeps what does not depend on
   * the arguments — the statics, the symbol, the declaration — and gives up
   * the two things that need the ancestor link: the `instanceof Wrap`
   * interval (JS has one brand across a family; a split family would answer
   * for one instantiation and lie about the rest, so `instanceof` against
   * such a family FENCES) and the degenerate family object type
   * (`genericClassInstanceType` answers null rather than a type nothing can
   * upcast into). Every instantiation is an ordinary class sitting exactly
   * where its own base puts it, so layout prefixes, vtable slots and
   * dispatch are the honest ones. */
  genericSplitBase?: true;
  /** GENERIC class INSTANTIATION (`Box%0` for `Box<number>`): the family,
   * the type-parameter bindings member lowering runs under (the
   * generic-fn typeParamResolver mechanism), the rendered type arguments
   * for diagnostics, and the demand ordinal (only the FIRST instantiation
   * counts statements toward coverage — re-instantiations re-visit the
   * same source lines). */
  genericInstance?: { family: ClassInfo; bindings: Map<ts.Symbol, IrType>; typeArgsText: string; ordinal: number; tsRef?: ts.Type };
  /** MIXIN instantiation (`%mx<start>.<name>` for `M(Base)` at one call
   * site): the call that minted it, the base-parameter type binding its
   * members lower under, the forwarding-constructor flag, and where its
   * static declaration-time code emits (lower-mixins.ts). */
  mixinInstance?: MixinInstanceInfo;
  /** CLASS decorators (`@dec class C`) — standard (TC39 stage-3 / TS 5+)
   * semantics, lowered statically as declaration-time CALLS in %init at
   * the class statement's position: decorator expressions evaluate in
   * source order, applications run in REVERSE order over the class object,
   * and static field initializers/blocks run AFTER the applications (the
   * verified Node order). Present exactly when the declaration carries
   * class-level decorators; `shapes` fills in the post-collection analysis
   * pass (a decorator's return type may name a subclass declared BELOW the
   * class, so analysis cannot run while shapes are still collecting). */
  classDecorators?: ClassDecorationInfo;
  /** The class's DEFINITION provably throws before anything else in it
   * evaluates: the first effectful item in TC39 evaluation order — class
   * decorators, then heritage, then member decorators and computed keys
   * interleaved — is a name nothing defines, and Node erases the
   * declaration, so the read is a ReferenceError. `via` says which item:
   * an AMBIENT DECORATOR name (`@dec` over `declare let dec: any`), or an
   * `extends` clause naming an ambient `declare class`. Both throw at the
   * class statement, so both take the same shell.
   *
   * The class registers as an empty SHELL: no members collect (nothing
   * after the throw ever runs — member fences would be fences on dead
   * code), the %init at the class statement is exactly the throw, and
   * every VALUE use (new, the class as a value, extends, a static read)
   * fences — the binding never initializes, so compiled code can never
   * legitimately reach one. */
  decorationThrows?: { name: string; via: "decoration" | "extends clause" };
}

/** A decorated class's decoration state (see ClassInfo.classDecorators). */
export interface ClassDecorationInfo {
  /** The class-level decorator nodes, source order. The HERITAGE clause
   * appears here in exactly one shape: the guaranteed-throw shell, whose
   * single entry pairs with an `ambientThrow` and is used only for its
   * source location (`extends <ambient class>` throws where the class
   * statement stands, and no decorator is involved). No analysis path
   * ever sees it — the shell publishes `shapes`, and analyzeClassDecoration
   * returns on any info that already has them. */
  nodes: (ts.Decorator | ts.ExpressionWithTypeArguments)[];
  /** Per-decorator analysis (parallel to `nodes`). `call`: the decorator
   * expression's completed function type — the type its VALUE lowers to
   * and the ABI the application call dispatches — and whether it can
   * REPLACE the class (return type is the class or a subclass, per the
   * classval flow rule) rather than returning void/undefined.
   * `ambientThrow`: the decorator names an ambient declaration NOTHING
   * defines (`declare let dec: any`, `declare function dec<T>(t: T): T`)
   * — Node erases it, so evaluating the decorator expression throws the
   * ReferenceError; the program compiles to exactly that crash. */
  shapes?: (
    | { kind: "call"; funcType: Extract<IrType, { kind: "func" }>; replaces: boolean }
    | { kind: "ambientThrow"; name: string }
  )[];
  /** Analysis fenced — diagnostics already reported; emission skips. */
  poisoned?: true;
  /** The MUTABLE classval module global holding the decoration RESULT,
   * present exactly when some decorator can replace the class. TC39 binds
   * the class NAME to the last non-undefined decorator return, so every
   * reference to the name routes through this value: bare reads load it,
   * `new C()` dispatches newValue through it, `C.x` takes the
   * through-a-VALUE static paths, and `instanceof C` reads its interval
   * (instanceOfValue). Absent when every decorator returns void/undefined
   * — the binding provably stays the original class object and every
   * direct path stays direct. */
  valueGlobalId?: string;
}

/** A generic class declaration's monomorphization state, hung off the
 * FAMILY ClassInfo (registered under the class's own qualified name and
 * bound to its symbol — `new`, `instanceof`, statics, and extends all
 * resolve to the family first and reroute to instantiations from there).
 * Instances key by comma-joined type-argument typeKeys; `info` is null
 * WHILE the instance's shape collects (self-referential layouts — `next:
 * Box<T> | null` — re-enter by key and take the name without recursing)
 * and stays null with `poisoned` set when collection fenced. */
export interface GenericClassInfo {
  decl: ts.ClassDeclaration;
  /** Unqualified source name, for diagnostics. */
  baseName: string;
  /** Declaration-order type parameter symbols. */
  typeParams: ts.Symbol[];
  family: ClassInfo;
  instances: Map<string, { name: string; info: ClassInfo | null; poisoned?: boolean }>;
  /** The ERASED VIEWS registered under this family (lower-erasedview.ts), by registry key. */
  views?: Map<string, ClassInfo>;
  /** Set on the `generic` of an erased view itself: a fieldless abstract class between the family and its instantiations. */
  view?: true;
}

/** The KEY symbol behind a LATE-BOUND (`__@name@id`) property: resolved
   * from the argument of the element-access assignment that declared it
   * (`this[kLimit] = v` — the declaration list holds the BinaryExpression
   * or the ElementAccessExpression itself). Null when no declaration has
   * that shape (well-known-symbol members like `[Symbol.iterator]`). */
  function lateBoundKeySymOf(L: Lowerer, p: ts.Symbol): ts.Symbol | null {
    for (const d of L.checker.declarationsOf(p)) {
      // A declared computed field (`[K]: T`) names its key in the member itself.
      if (ts.isPropertyDeclaration(d) && ts.isComputedPropertyName(d.name)) {
        const key = computedSymbolKey(L, d.name);
        if (key !== null) return key.sym;
      }
      const access =
        ts.isBinaryExpression(d) && ts.isElementAccessExpression(d.left)
          ? d.left
          : ts.isElementAccessExpression(d)
            ? d
            : null;
      if (!access || !ts.isIdentifier(access.argumentExpression)) continue;
      const sym = L.resolveValueSymbol(access.argumentExpression);
      if (sym) return sym;
    }
    return null;
  }

/** An `Object.defineProperty` call that DECLARES a hidden symbol-keyed
   * slot on a program class, and everything the declaration needs.
   *
   * The admitted form is one shape and nothing near it:
   *
   *     Object.defineProperty(recv, K, {
   *       value: <expr>, enumerable: false, configurable: false, writable: false
   *     })
   *
   * where `K` is `uniqueSymbolKeyOf`-resolvable (a module-level `const k =
   * Symbol('desc')` — a compile-time identity) and `recv` is a bare
   * identifier whose type names a non-generic program class. This is the
   * "hidden per-instance field on someone else's class" idiom TypeScript
   * forces through `Object.defineProperty` because a symbol member cannot
   * be declared on a class from another module.
   *
   * Every clause is load-bearing:
   *
   *  - `writable: false` + `configurable: false` means the property is
   *    written at most ONCE and can never be deleted or redefined, so one
   *    static slot models its whole lifetime (a second define is a
   *    TypeError, emitted as a guard at the write).
   *  - `enumerable: false` keeps it out of spread, Object.assign and
   *    inspect — the paths a static layout would otherwise have to teach.
   *    An enumerable slot is a different, larger problem; it keeps SC2020.
   *  - A GETTER descriptor (`get`/`set`) is not a slot at all.
   *  - A bare-identifier receiver may be evaluated twice with no effect
   *    (defineProperty's result IS the receiver), which is what lets the
   *    call lower in expression position as well as statement position.
   *
   * The receiver→class resolution here is deliberately an OVER-approximation
   * (it navigates interface `extends` chains without mapType's retyping
   * conditions): a slot declared on a class nothing reads is dead layout,
   * while both the read and the write are gated at their own sites by
   * `symbolFieldInfo`, which uses the real mapType. Over-approximating can
   * only waste a field; it can never route a read to a slot the write
   * missed. */
  interface DefinePropSlotSite {
    readonly decl: ts.ClassLikeDeclaration;
    readonly key: { sym: ts.Symbol; fieldName: string };
    readonly value: ts.Expression;
  }

/** The hidden-data-descriptor half of the recognizer: exactly `value` plus
   * all three of `enumerable`/`configurable`/`writable` spelled `false`,
   * as plain property assignments. Anything else — a missing flag (JS
   * defaults it to false, but spelling it is what makes the intent
   * checkable), a computed or shorthand member, a spread, an accessor, a
   * non-literal flag — is not this shape. */
  function hiddenDataDescriptorOf(node: ts.Expression): ts.Expression | null {
    if (!ts.isObjectLiteralExpression(node)) return null;
    let value: ts.Expression | undefined;
    const flags = new Set<string>();
    for (const p of node.properties) {
      if (!ts.isPropertyAssignment(p)) return null;
      const nm = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
      if (nm === null) return null;
      if (nm === "value") {
        if (value !== undefined) return null;
        value = p.initializer;
        continue;
      }
      if (nm !== "enumerable" && nm !== "configurable" && nm !== "writable") return null;
      if (p.initializer.kind !== ts.SyntaxKind.FalseKeyword) return null;
      flags.add(nm);
    }
    if (value === undefined || flags.size !== 3) return null;
    return value;
  }

/** The class DECLARATION a defineProperty receiver's type names: the
   * declared class itself, or the class an interface chain re-publishes
   * (`export interface WaClient extends WaClientImpl` — the shape a
   * package uses to give a class event-map-typed overloads it cannot
   * express). Generic classes are excluded: one declaration node stands
   * for every instantiation, and a per-instantiation slot type would need
   * the bindings this scan runs without. */
  function receiverClassDeclOf(L: Lowerer, recv: ts.Expression): ts.ClassLikeDeclaration | null {
    if (!ts.isIdentifier(recv)) return null;
    return receiverClassDeclOfAny(L, recv);
  }

  /** The same resolution without the bare-identifier requirement. The
   * SYMBOL-slot recognizer wants the identifier — its write is a field
   * store through one local — but the run-time property TABLE lowers any
   * receiver, because it binds one to a hidden local first. */
  function receiverClassDeclOfAny(L: Lowerer, recv: ts.Expression): ts.ClassLikeDeclaration | null {
    // The CHECKER's type, never L.typeOf: the scan runs before any lowering
    // (so the narrowing maps typeOf consults are empty) but the recognizer
    // is asked again at the write site with them live, and the two must
    // agree on what the declaration is.
    let sym: ts.Symbol | undefined = L.checker.getTypeAtLocation(recv).getSymbol();
    for (let hop = 0; sym !== undefined && hop < 8; hop++) {
      const decls = L.checker.declarationsOf(sym);
      const cls = decls.find((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d)) as
        | ts.ClassLikeDeclaration
        | undefined;
      if (cls) {
        if (cls.getSourceFile().isDeclarationFile || !L.fileTag.has(cls.getSourceFile())) return null;
        return cls.typeParameters === undefined ? cls : null;
      }
      // An interface: follow a single agreed `extends <bare identifier>`.
      const ifaces = decls.filter((d) => ts.isInterfaceDeclaration(d));
      if (ifaces.length === 0) return null;
      let next: ts.Symbol | undefined;
      for (const d of ifaces) {
        const clauses = d.heritageClauses ?? [];
        if (clauses.length !== 1) return null;
        const clause = clauses[0]!;
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword || clause.types.length !== 1) return null;
        const ref = clause.types[0]!;
        if (!ts.isIdentifier(ref.expression)) return null;
        const s = L.checker.getSymbolAtLocation(ref.expression);
        if (!s || (next !== undefined && next !== s)) return null;
        next = s;
      }
      sym = next;
    }
    return null;
  }

/** The layout name of the run-time property table. `%`-prefixed, so no
   * string key spells it, `in`'s member walk already skips it, and
   * util.inspect's field loop already omits it. */
  export const CLASS_PROPS_FIELD = IR_CLASS_PROPS_FIELD;

  /** A `Object.defineProperty(<an instance of a program class>, <a
   * STRING-typed key>, <an object literal descriptor>)` site — the row
   * the per-instance table exists for, and the one the hidden SYMBOL
   * slot above cannot serve: a symbol key resolves to a compile-time
   * constant and gets its own layout cell, while a string key,
   * especially a RUN-TIME string, names no cell at all.
   *
   * Three clauses, and each one is load-bearing:
   *
   *  - the KEY must be string-typed. A unique-symbol key is the other
   *    recognizer's, and it must stay so: the symbol form has a typed
   *    slot and a static read, both of which this table would lose.
   *  - the DESCRIPTOR must be an object LITERAL. It is lowered as a dyn
   *    object either way, but the getter check below needs to see the
   *    syntax.
   *  - a `get`/`set` half must be an ARROW function. The table stores
   *    the closure and calls it with NO receiver, because a compiled
   *    instance has no dyn spelling to bind as `this`; an arrow's `this`
   *    is lexical and already captured, so nothing is lost. A `function`
   *    expression or a bare identifier could read `this` and would get
   *    the wrong one — that keeps the fence.
   *
   * Answers the class DECLARATION (receiverClassDeclOf's interface hop
   * included — `export interface WaClient extends WaClientImpl` is
   * exactly zapo's shape), so the whole-program scan can put the field in
   * the layout before any site is lowered. */
  export function definePropTableSiteOf(L: Lowerer, call: ts.CallExpression): ts.ClassLikeDeclaration | null {
    if (call.questionDotToken) return null;
    const access = call.expression;
    if (!ts.isPropertyAccessExpression(access) || access.questionDotToken) return null;
    if (access.name.text !== "defineProperty") return null;
    if (call.arguments.length !== 3 || call.arguments.some(ts.isSpreadElement)) return null;
    if (!L.isStdlibGlobal(access.expression, "Object")) return null;
    if (definePropTableDescriptorDecline(L, call) !== null) return null;
    const d = receiverClassDeclOfAny(L, call.arguments[0]!);
    if (process.env["SCRIPTC_DEFPROP_WHY"]) process.stderr.write(`[defprop] cand recvDecl=${d ? (d.name?.text ?? "?") : "null"}\n`);
    return d;
  }

  /** Why this call is NOT the run-time-property-table shape, as a phrase
   * the SC2020 hint can finish a sentence with — or null when the KEY and
   * DESCRIPTOR halves are both admissible. The recognizer above is this
   * function plus the receiver resolution, so the hint and the lowering
   * can never disagree about which clause failed.
   *
   * These are the SYNTACTIC clauses only. The receiver's class and the
   * statement position are checked at the lowering (which has mapType and
   * the class table live) and are named there. */
  export function definePropTableDescriptorDecline(L: Lowerer, call: ts.CallExpression): string | null {
    // NOT a type test on the key. This runs from the middle of class
    // collection (the layout is interned before any site is lowered), so
    // it may not call mapType — and the checker's raw TypeFlags are the
    // BUNDLED checker's numbering, which is not `ts.TypeFlags`'s:
    // `string` reads back as 134217728 here, the value
    // `ts.TypeFlags.TemplateLiteral` names, so a flag test silently
    // rejected every site. What is needed is only "not the SYMBOL
    // recognizer's row", and that one has a syntactic answer.
    // Over-approximating costs one unused field on a class, exactly as it
    // does for the symbol slots; the LOWERING checks the real key type,
    // with mapType live.
    if (uniqueSymbolKeyOf(L, call.arguments[1]!) !== null) {
      return "the key is a unique SYMBOL, which is the hidden-slot recognizer's row and keeps its own typed cell";
    }
    let desc: ts.Expression = call.arguments[2]!;
    while (ts.isParenthesizedExpression(desc)) desc = desc.expression;
    if (!ts.isObjectLiteralExpression(desc)) {
      return "the descriptor is not an OBJECT LITERAL, so its get/set halves cannot be checked at all";
    }
    for (const p of desc.properties) {
      // `get() { … }` / `set(v) { … }` METHOD members are the other
      // spelling of the same half (pg's lib/index.js `native` getter).
      if (ts.isMethodDeclaration(p)) {
        const nm = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
        if (nm !== "get" && nm !== "set") {
          return "the descriptor has a shorthand, spread or method member rather than plain `name: value` assignments";
        }
        if (!receiverFreeHalf(p)) {
          return `the descriptor's '${nm}' method reads this, arguments, super or new.target, and the table calls it with no receiver`;
        }
        continue;
      }
      if (!ts.isPropertyAssignment(p)) {
        return "the descriptor has a shorthand, spread or method member rather than plain `name: value` assignments";
      }
      const nm = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
      if (nm === null) return "the descriptor has a COMPUTED member name";
      if (nm !== "get" && nm !== "set" && nm !== "value" && nm !== "writable" &&
        nm !== "enumerable" && nm !== "configurable") {
        return `the descriptor carries '${nm}', which is not one of get/set/value/writable/enumerable/configurable`;
      }
      if (nm !== "get" && nm !== "set") continue;
      let half: ts.Expression = p.initializer;
      while (ts.isParenthesizedExpression(half)) half = half.expression;
      if (!ts.isArrowFunction(half) && !(ts.isFunctionExpression(half) && receiverFreeHalf(half))) {
        // The table calls the half with NO receiver: a compiled instance
        // has no dyn spelling to bind as `this`. An arrow's `this` is
        // lexical and already captured, so nothing is lost; a function
        // whose body never reads its own receiver is the same call, and
        // anything else could read `this` and would get the wrong one.
        return `the descriptor's '${nm}' is not an ARROW function, and the table calls it with no receiver — only an arrow's \`this\` is already captured, or a function that never reads this/arguments/super/new.target`;
      }
    }
    return null;
  }

  /** A `get`/`set` half that the property table may call with NO receiver:
   * its body (parameters included) never names `this`, `super`,
   * `new.target` or `arguments`, at any depth. Conservative on purpose — a
   * nested function's own `this` also counts, so the answer can only say
   * "no" where a receiver-free call would have been exact. Iterative
   * (depth guard is not yet in force for these walks). */
  function receiverFreeHalf(fn: ts.FunctionExpression | ts.MethodDeclaration): boolean {
    const stack: ts.Node[] = [];
    for (const prm of fn.parameters) stack.push(prm);
    if (fn.body !== undefined) stack.push(fn.body);
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword ||
        n.kind === ts.SyntaxKind.MetaProperty) return false;
      if (ts.isIdentifier(n) && n.text === "arguments") return false;
      ts.forEachChild(n, (c) => { stack.push(c); return undefined; });
    }
    return true;
  }

  /** Why an `Object.defineProperty` whose receiver IS a program class did
   * not take the run-time-property-table lowering — a phrase the SC2020
   * hint finishes its sentence with. It reads the same clauses the
   * lowering does, in the same order, so the two cannot disagree.
   *
   * Never "no key table": a class receiver HAS one now (for the classes
   * the pre-pass named), and telling a reader otherwise is the wrong-blame
   * mistake estado-accessor.md paid for from the other side. */
  export function definePropTableDecline(L: Lowerer, call: ts.CallExpression): string {
    const shape = definePropTableDescriptorDecline(L, call);
    if (shape !== null) return shape;
    if (call.parent === undefined || !ts.isExpressionStatement(call.parent)) {
      return "the call is used as a VALUE, and only STATEMENT position lowers — the call's " +
        "value is the receiver at the checker's laundered type for the call, which is not what " +
        "the binding holds";
    }
    const recvIr = L.mapTypeOf(L.typeOf(call.arguments[0]!));
    const info = recvIr?.kind === "object" ? L.classes.get(recvIr.className) : undefined;
    if (!info) return "the receiver's class is not one this program declares";
    if (info.hasPropsTable !== true) {
      return "the whole-program pre-pass declared no table on this class — the receiver's " +
        "written type does not resolve to the class declaration (a generic class cannot carry " +
        "one, because a single declaration node stands for every instantiation)";
    }
    if (info.subclasses.length > 0) {
      return `'${info.def.name}' has a subclass, so the closed member set the collision check ` +
        "reads is not exact: a base-typed binding can hold a derived instance, and answering " +
        "\"does this key name a declared member\" without the derived members is a silent wrong " +
        "answer";
    }
    for (let a: ClassInfo | null = info; a; a = a.base) {
      if (a.builtinEmitter) continue;
      if (a.def.runtime) {
        return `the chain reaches the runtime builtin '${a.def.name}', whose members the object ` +
          "model does not carry, so the collision check has no closed set to read";
      }
    }
    return "the key is not STRING-typed";
  }

  /** Every class declaration the program defines a run-time-keyed
   * property on. The whole-program shape and the reason it cannot be
   * decided at the site are scanDefinePropSymbolSlots's: a class layout
   * is interned from the TYPE long before the defining call is lowered,
   * and the call usually lives in a different module. */
  /** True when some source writes a SYMBOL-keyed property (`x[sym] = v`, `Object.defineProperty(x, sym, d)`) through a receiver the
   * checker types `any`/`unknown`. At run time that receiver may be a program-class instance, whose symbol-keyed properties live in
   * the run-time property table, so every plain program class carries one in such a program (the program did not compile before:
   * an untyped symbol write was refused). Well-known symbols (`Symbol.iterator`) are not user keys. */
  /** Whether a class whose collected base is `base` may carry the run-time property table for symbol-keyed properties: a program root,
   * or a root that is the runtime's EventEmitter or a runtime stream (the table is an appended field, as for string expandos). An Error
   * root already has its own expando bag in the runtime layout, and every other runtime root has a layout the program cannot extend. */
  function symbolTableRootOk(base: ClassInfo | null | undefined): boolean {
    let b: ClassInfo | null | undefined = base;
    while (b?.base) b = b.base;
    if (b === null || b === undefined) return true;
    if (b.def.runtime !== true) return true;
    return b.def.name === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(b.def.name);
  }

  export function scanUntypedSymbolWrites(L: Lowerer): boolean {
    const isUserSymbolKey = (k: ts.Expression): boolean => {
      while (ts.isParenthesizedExpression(k)) k = k.expression;
      if (ts.isPropertyAccessExpression(k) && L.stdlibGlobalMember(k, "Symbol") !== null) return false;
      return (L.typeOf(k).flags & (ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.ESSymbol)) !== 0;
    };
    const untyped = (e: ts.Expression): boolean => (L.typeOf(e).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    let found = false;
    const stack: ts.Node[] = [];
    for (const sf of L.fileTag.keys()) if (!sf.isDeclarationFile) stack.push(sf);
    while (stack.length > 0 && !found) {
      const n = stack.pop()!;
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        ts.isElementAccessExpression(n.left) && n.left.questionDotToken === undefined &&
        isUserSymbolKey(n.left.argumentExpression) && untyped(n.left.expression)
      ) found = true;
      else if (
        ts.isCallExpression(n) && n.arguments.length === 3 && ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === "defineProperty" && L.isStdlibGlobal(n.expression.expression, "Object") &&
        isUserSymbolKey(n.arguments[1]!) && untyped(n.arguments[0]!)
      ) found = true;
      else ts.forEachChild(n, (c) => {
        stack.push(c);
        return undefined;
      });
    }
    return found;
  }

  export function scanDefinePropStringTables(L: Lowerer): Set<ts.ClassLikeDeclaration> {
    const out = new Set<ts.ClassLikeDeclaration>();
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const decl = definePropTableSiteOf(L, n);
        if (decl) out.add(decl);
      }
      // `x.k = v` in JavaScript where x's class never declares k: JS stores
      // an own property on the instance, which a compiled layout can hold
      // only in the run-time table (lowerUndeclaredMemberWrite writes it
      // there). The class needs the table whether or not its package is
      // opted into the implicit-any lane: a provenance-verified package
      // (pg-pool's PendingItem) is no less JavaScript than a --npm-static one.
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) && n.left.questionDotToken === undefined &&
        isJsSourceFile(n.left.getSourceFile())
      ) {
        const decl = undeclaredWriteClassOf(L, n.left);
        if (decl) out.add(decl);
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of L.fileTag.keys()) {
      if (sf.isDeclarationFile) continue;
      ts.forEachChild(sf, visit);
    }
    return out;
  }

  /** The JavaScript class whose instance `access.expression` is, when the
   * class does not declare the member `access` writes. The checker's type
   * only (the scan runs before any lowering): a member the checker already
   * knows (a field, a method, an accessor) is not undeclared. */
  function undeclaredWriteClassOf(L: Lowerer, access: ts.PropertyAccessExpression): ts.ClassDeclaration | null {
    // Narrow by construction: only a write that the lowering would otherwise
    // REFUSE (a plain expando on a plain program class, the pg-pool PendingItem
    // shape). Every other undeclared-looking write already lowers through its
    // own path, and a run-time table on its class would change those lowerings
    // (Object.keys, for-in, spread over a table class all refuse), so they keep
    // the class as it was. Excluded: private names (`this.#x`, including the
    // own-property shadow the lowering synthesizes), prototype data
    // (`C.prototype.k = v`, lower-protodata), and a class with a builtin base
    // (`class E extends Error`, whose expandos lower through the builtin path).
    if (ts.isPrivateIdentifier(access.name)) return null;
    if (ts.isPropertyAccessExpression(access.expression) && access.expression.name.text === "prototype") return null;
    const cls = receiverClassDeclOfAny(L, access.expression);
    if (cls === null || !ts.isClassDeclaration(cls) || !isJsSourceFile(cls.getSourceFile())) return null;
    if (classHasBuiltinBase(L, cls)) return null;
    const recvT = L.checker.getTypeAtLocation(access.expression);
    if (L.checker.getPropertyOfType(recvT, access.name.text) !== undefined) return null;
    return cls;
  }

  /** True when some class in `cls`'s extends chain is not a program class
   * (a runtime or lib constructor such as Error). */
  function classHasBuiltinBase(L: Lowerer, cls: ts.ClassLikeDeclaration): boolean {
    let cur: ts.ClassLikeDeclaration | null = cls;
    for (let hop = 0; cur !== null && hop < 16; hop++) {
      const ext: ts.ExpressionWithTypeArguments | undefined = cur.heritageClauses
        ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (ext === undefined) return false;
      const sym = L.checker.getSymbolAtLocation(ext.expression);
      const decl = (sym === undefined ? [] : L.checker.declarationsOf(sym)).find((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d));
      if (decl === undefined || !L.fileTag.has(decl.getSourceFile()) || decl.getSourceFile().isDeclarationFile) return true;
      cur = decl as ts.ClassLikeDeclaration;
    }
    return cur !== null;
  }

  export function definePropSlotSiteOf(L: Lowerer, call: ts.CallExpression): DefinePropSlotSite | null {
    if (call.questionDotToken) return null;
    const access = call.expression;
    if (!ts.isPropertyAccessExpression(access) || access.questionDotToken) return null;
    if (access.name.text !== "defineProperty") return null;
    if (call.arguments.length !== 3 || call.arguments.some(ts.isSpreadElement)) return null;
    if (!L.isStdlibGlobal(access.expression, "Object")) return null;
    const key = uniqueSymbolKeyOf(L, call.arguments[1]!);
    if (!key) return null;
    const value = hiddenDataDescriptorOf(call.arguments[2]!);
    if (!value) return null;
    const decl = receiverClassDeclOf(L, call.arguments[0]!);
    if (!decl) return null;
    return { decl, key, value };
  }

/** Every hidden symbol slot the program declares, class declaration by
   * class declaration.
   *
   * A class layout is interned from the TYPE long before any
   * defineProperty site is lowered — and the declaring site usually lives
   * in a DIFFERENT module from the class — so the decision has to be made
   * once, over the whole program, exactly like `scanAccessorProducers`.
   * Computed on first ask rather than in the constructor: by then every
   * file is in fileTag, and shape interning has not begun.
   *
   * The scan itself touches only the checker (uniqueSymbolKeyOf and
   * declaration navigation) — never mapType — so asking for it from the
   * middle of class collection cannot re-enter class collection. */
  export function scanDefinePropSymbolSlots(L: Lowerer): Map<ts.ClassLikeDeclaration, Map<ts.Symbol, { fieldName: string; values: ts.Expression[] }>> {
    const out = new Map<ts.ClassLikeDeclaration, Map<ts.Symbol, { fieldName: string; values: ts.Expression[] }>>();
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const site = definePropSlotSiteOf(L, n);
        if (site) {
          let per = out.get(site.decl);
          if (!per) {
            per = new Map();
            out.set(site.decl, per);
          }
          const prev = per.get(site.key.sym);
          if (prev) prev.values.push(site.value);
          else per.set(site.key.sym, { fieldName: site.key.fieldName, values: [site.value] });
        }
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of L.fileTag.keys()) {
      if (sf.isDeclarationFile) continue;
      ts.forEachChild(sf, visit);
    }
    return out;
  }

/** Symbol-slot RETURN refinement (5.9.3 ABI parity): tsgo synthesizes no
   * late-bound property for a JS class's `this[k] = v` declaration (the
   * finding-5 family), so an unannotated method whose returns read a
   * declared symbol-keyed slot infers `any` — the checked-dynamic
   * fallback would box a value whose static type the class layout already
   * knows (5.9.3 inferred it through the late-bound property; runtime
   * output was identical either way, but the method ABI carried a dyn
   * box). Recovered here from the layout itself, under a shape that
   * cannot mis-type: an unannotated, non-async, non-generator JS method
   * whose LAST top-level statement is a return (no fall-through
   * `undefined` completion), where EVERY return statement (nested
   * functions excluded — they return elsewhere) returns `this[k]` with a
   * statically-resolved key declared in symbolFields, and all the slots
   * agree on one IR type. Null when the shape doesn't hold — the value
   * stays checked-dynamic exactly as before. */
  function symbolSlotReturnType(
    L: Lowerer,
    fnLike: ts.MethodDeclaration,
    symbolFields: ReadonlyMap<ts.Symbol, string>,
    fields: ReadonlyMap<string, IrType>,
  ): IrType | null {
    if (symbolFields.size === 0) return null;
    if (fnLike.type !== undefined || !fnLike.body) return null;
    if (!isJsSourceFile(fnLike.getSourceFile())) return null;
    if (fnLike.asteriskToken !== undefined) return null;
    if (fnLike.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
    const stmts = fnLike.body.statements;
    const last = stmts[stmts.length - 1];
    if (!last || !ts.isReturnStatement(last)) return null;
    const returns: ts.ReturnStatement[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionLike(n)) return;
      if (ts.isReturnStatement(n)) returns.push(n);
      n.forEachChild(visit);
    };
    fnLike.body.forEachChild(visit);
    let out: IrType | null = null;
    for (const r of returns) {
      let e = r.expression;
      while (e !== undefined && ts.isParenthesizedExpression(e)) e = e.expression;
      if (e === undefined || !ts.isElementAccessExpression(e)) return null;
      if (e.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
      const key = uniqueSymbolKeyOf(L, e.argumentExpression);
      const fieldName = key ? symbolFields.get(key.sym) : undefined;
      const t = fieldName !== undefined ? fields.get(fieldName) : undefined;
      if (t === undefined || t.kind === "dyn") return null;
      if (out !== null && !typeEquals(out, t)) return null;
      out = t;
    }
    return out;
  }

/** Programs that ASSIGN to a `.name` on an %Error-rooted receiver, scanned
 * once per Lowerer. It is the gate on the `get name()` routing in the
 * member loop below, and it exists because that is the ONE place the two
 * shapes disagree: Node answers a routed `name` through a PROTOTYPE
 * ACCESSOR with no setter, so `(e as Error).name = x` throws TypeError,
 * where the routed layout would quietly store the string. Reads agree (the
 * slot holds the getter's constant, stamped ahead of every own field
 * initializer, which is when Node's prototype getter becomes visible), and
 * `Object.keys`/`JSON.stringify` cannot tell the two apart — an
 * %Error-rooted class is denied a member table.
 *
 * A hit keeps TODAY'S fence for the whole program: a refusal, never a wrong
 * answer. The scan is the emitter-registry pass's shape verbatim — one
 * syntactic walk, mapTypeOf only at the handful of `.name =` sites, and
 * anything that does not RESOLVE counts as a write. */
const errorNameWriteScan = new WeakMap<Lowerer, boolean>();

export function programWritesErrorName(L: Lowerer): boolean {
  const memo = errorNameWriteScan.get(L);
  if (memo !== undefined) return memo;
  let found = false;
  for (const sf of L.program.getSourceFiles()) {
    if (found) break;
    if (sf.isDeclarationFile) continue;
    const walk = (node: ts.Node): void => {
      if (found) return;
      ts.forEachChild(node, walk);
      if (found) return;
      if (!ts.isBinaryExpression(node)) return;
      const k = node.operatorToken.kind;
      if (k < ts.SyntaxKind.FirstAssignment || k > ts.SyntaxKind.LastAssignment) return;
      let lhs: ts.Expression = node.left;
      while (ts.isParenthesizedExpression(lhs) || ts.isNonNullExpression(lhs)) lhs = lhs.expression;
      if (!ts.isPropertyAccessExpression(lhs) || lhs.name.text !== "name") return;
      let recv: ts.Expression = lhs.expression;
      while (
        ts.isParenthesizedExpression(recv) || ts.isNonNullExpression(recv) ||
        ts.isAsExpression(recv) || ts.isTypeAssertion(recv)
      ) recv = recv.expression;
      let recvT: IrType | null = null;
      try {
        recvT = L.mapTypeOf(L.typeOf(recv));
      } catch {
        // Unresolved receivers count as a write, like the emitter scan's
        // opaque registrations: the gate must never let a write through.
        found = true;
        return;
      }
      if (recvT === null) return;
      for (let c: ClassInfo | null = recvT.kind === "object" ? L.classes.get(recvT.className) ?? null : null; c; c = c.base) {
        if (c.def.name === "%Error") {
          found = true;
          return;
        }
      }
    };
    walk(sf);
  }
  errorNameWriteScan.set(L, found);
  return found;
}

/** The program's `.name` writes on %Error-rooted receivers that could reach an
 * instance of the class `decl` — the class-aware form of programWritesErrorName,
 * and the gate the `name` routing actually needs: a write is dangerous only when
 * its receiver's static class IS `decl`, descends from it, or is one of its
 * ancestors (an `Error`-typed receiver included — it may hold any subclass). A
 * write on an unrelated Error subclass (`this.name = 'Foo'` in a class that only
 * extends Error) can never reach a routed instance and no longer disables the
 * routing for the whole program. Anything that does not RESOLVE counts as a
 * hit, like the global scan. */
const errorNameWriteReceivers = new WeakMap<Lowerer, { unknown: boolean; classes: ClassInfo[] }>();

function scanErrorNameWrites(L: Lowerer): { unknown: boolean; classes: ClassInfo[] } {
  const memo = errorNameWriteReceivers.get(L);
  if (memo !== undefined) return memo;
  const out: { unknown: boolean; classes: ClassInfo[] } = { unknown: false, classes: [] };
  for (const sf of L.program.getSourceFiles()) {
    if (out.unknown) break;
    if (sf.isDeclarationFile) continue;
    const walk = (node: ts.Node): void => {
      if (out.unknown) return;
      ts.forEachChild(node, walk);
      if (out.unknown) return;
      if (!ts.isBinaryExpression(node)) return;
      const k = node.operatorToken.kind;
      if (k < ts.SyntaxKind.FirstAssignment || k > ts.SyntaxKind.LastAssignment) return;
      let lhs: ts.Expression = node.left;
      while (ts.isParenthesizedExpression(lhs) || ts.isNonNullExpression(lhs)) lhs = lhs.expression;
      if (!ts.isPropertyAccessExpression(lhs) || lhs.name.text !== "name") return;
      let recv: ts.Expression = lhs.expression;
      while (
        ts.isParenthesizedExpression(recv) || ts.isNonNullExpression(recv) ||
        ts.isAsExpression(recv) || ts.isTypeAssertion(recv)
      ) recv = recv.expression;
      let recvT: IrType | null = null;
      try {
        recvT = L.mapTypeOf(L.typeOf(recv));
      } catch {
        out.unknown = true;
        return;
      }
      if (recvT === null || recvT.kind !== "object") return;
      const info = L.classes.get(recvT.className) ?? null;
      let errorRooted = false;
      for (let c: ClassInfo | null = info; c; c = c.base) if (c.def.name === "%Error") errorRooted = true;
      if (errorRooted && info !== null) out.classes.push(info);
    };
    walk(sf);
  }
  errorNameWriteReceivers.set(L, out);
  return out;
}

/** The base CLASS declaration `cls` extends: a declaration, null for no base or a
 * runtime-provided one (Error), "unknown" when the heritage expression does not
 * resolve to a class. */
function heritageClassDeclOf(L: Lowerer, cls: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration | null | "unknown" {
  const clause = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword);
  const ref = clause?.types[0];
  if (ref === undefined) return null;
  const sym = L.checker.getTypeAtLocation(ref.expression).getSymbol();
  if (sym === undefined) return "unknown";
  const decls = L.checker.declarationsOf(sym);
  const base = decls.find((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d)) as ts.ClassLikeDeclaration | undefined;
  if (base !== undefined) return base;
  return decls.length > 0 && decls.every((d) => d.getSourceFile().isDeclarationFile) ? null : "unknown";
}

/** True when `sub` is `anc` or reaches it through `extends` links. */
export function declDescendsFrom(L: Lowerer, sub: ts.ClassLikeDeclaration, anc: ts.ClassLikeDeclaration): boolean {
  let cur: ts.ClassLikeDeclaration | null = sub;
  for (let hop = 0; cur !== null && hop < 64; hop++) {
    if (cur === anc) return true;
    const next = heritageClassDeclOf(L, cur);
    if (next === "unknown") return true; // cannot rule the relation out
    cur = next;
  }
  return false;
}

export function programWritesErrorNameOn(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  const scan = scanErrorNameWrites(L);
  if (scan.unknown) return true;
  for (const info of scan.classes) {
    if (info.def.name === "%Error" || info.decl === null) return true;
    if (declDescendsFrom(L, info.decl, decl) || declDescendsFrom(L, decl, info.decl)) return true;
  }
  return false;
}

/** The string constant a getter body RETURNS and nothing else — `{ return
 * 'BSONError'; }`, the whole shape the `name` routing accepts. A body with
 * any other statement, or a computed return, keeps the fence: stamping a
 * slot at construction is only Node's answer when the getter is a
 * constant, and a lazily-evaluated one is not that. */
function constStringReturnOf(body: ts.Block): ts.Expression | null {
  if (body.statements.length !== 1) return null;
  const s = body.statements[0]!;
  if (!ts.isReturnStatement(s) || s.expression === undefined) return null;
  let e: ts.Expression = s.expression;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertion(e)) e = e.expression;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e;
  // `this.constructor.name` — the idiom that makes every subclass answer to its OWN
  // name. It is constant per instance (the dynamic class never changes), so stamping
  // the slot at construction is again Node's answer; the initializer reads the
  // instance's vtable name (class.instanceName), which the most-derived class's
  // allocation has already installed when the chain's initializers run.
  if (
    ts.isPropertyAccessExpression(e) && e.name.text === "name" && !e.questionDotToken &&
    ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "constructor" &&
    !e.expression.questionDotToken && e.expression.expression.kind === ts.SyntaxKind.ThisKeyword
  ) {
    return e;
  }
  return null;
}

/** The method `name` a read of `C.prototype.name` returns: the nearest class
   * on the prototype chain that declares it, walked through the DECLARATIONS
   * (`info.decl`, then each `info.base`'s), not through the ClassInfo method
   * maps. The maps hold only the methods collected with a fixed signature: an
   * implicit-any JS method (npm-static, untyped parameters) collects into
   * `genericMethods` instead, so `end(callback)` on mysql2's BaseConnection
   * was invisible to findMethodOn. A non-static accessor of that name answers
   * null (the read is a getter); an instance field does not live on the
   * prototype and is skipped. */
  function prototypeMethodDeclOf(info: ClassInfo | null, ownDecl: ts.ClassDeclaration | undefined, name: string): ts.MethodDeclaration | null {
    let cur: ClassInfo | null = info;
    let decl: ts.ClassLikeDeclaration | null = ownDecl ?? info?.decl ?? null;
    for (;;) {
      if (decl !== null) {
        for (const m of decl.members) {
          const mName = (m as { name?: ts.PropertyName }).name;
          if (mName === undefined || !ts.isIdentifier(mName) || mName.text !== name) continue;
          if (ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) === true) continue;
          if (ts.isMethodDeclaration(m)) return m;
          if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) return null;
        }
      }
      cur = cur?.base ?? null;
      if (cur === null) return null;
      decl = cur.decl;
    }
  }

/** The function-like `rhs` names, for `C.prototype.m = rhs`: a class METHOD
   * (`D.prototype.n`), a function declaration, a `function` expression bound
   * to a const, or an object-literal method reached through a name (a
   * `{ m() {} }` table's member, including through a destructuring of that
   * table). Null for anything else (arrows have a lexical `this`, so they
   * are not methods; async/generator forms keep their fences). */
  function lateMethodSourceOf(L: Lowerer, rhs: ts.Expression): ts.MethodDeclaration | ts.FunctionExpression | ts.FunctionDeclaration | null {
    let e: ts.Expression = rhs;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const plain = (f: ts.MethodDeclaration | ts.FunctionExpression | ts.FunctionDeclaration | undefined): ts.MethodDeclaration | ts.FunctionExpression | ts.FunctionDeclaration | null =>
      f !== undefined && f.body !== undefined && f.asteriskToken === undefined &&
      !(ts.canHaveModifiers(f) && ts.getModifiers(f)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true) &&
      f.typeParameters === undefined
        ? f
        : null;
    const memberOfLiteral = (lit: ts.ObjectLiteralExpression, name: string): ts.MethodDeclaration | ts.FunctionExpression | null => {
      for (const p of lit.properties) {
        if (ts.isSpreadAssignment(p) || !p.name || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || p.name.text !== name) continue;
        if (ts.isMethodDeclaration(p)) return plain(p) as ts.MethodDeclaration | null;
        if (ts.isPropertyAssignment(p) && ts.isFunctionExpression(p.initializer)) return plain(p.initializer) as ts.FunctionExpression | null;
      }
      return null;
    };
    // `D.prototype.n`
    if (
      ts.isPropertyAccessExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
      e.expression.name.text === "prototype" && ts.isIdentifier(e.expression.expression)
    ) {
      const sym = L.resolveValueSymbol(e.expression.expression);
      const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
      // The class is found through the registry, not the binding's declaration: a
      // CommonJS `const Connection = require(...)` binds the exported class, whose
      // declaration is a variable.
      const dinfo = sym ? L.classBySymbol.get(sym) : undefined;
      if (dinfo !== undefined || (d !== undefined && ts.isClassDeclaration(d))) {
        // The method may be INHERITED: `Connection.prototype.end` where Connection
        // extends BaseConnection, which declares end. The declarer's body is the
        // one Node's read returns, so its declaration is the source.
        const m = prototypeMethodDeclOf(dinfo ?? null, dinfo === undefined ? (d as ts.ClassDeclaration) : undefined, e.name.text);
        if (m !== null) return plain(m) as ts.MethodDeclaration | null;
      }
      return null;
    }
    if (ts.isFunctionExpression(e)) return plain(e) as ts.FunctionExpression | null;
    if (!ts.isIdentifier(e)) return null;
    const sym = L.resolveValueSymbol(e);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (d === undefined) return null;
    if (ts.isFunctionDeclaration(d)) return plain(d) as ts.FunctionDeclaration | null;
    if (ts.isVariableDeclaration(d) && d.initializer !== undefined) {
      let init: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      return ts.isFunctionExpression(init) ? (plain(init) as ts.FunctionExpression | null) : null;
    }
    // `const { addEventListener } = Table` where Table is an object literal const.
    if (ts.isBindingElement(d) && d.name !== undefined && ts.isIdentifier(d.name) && ts.isObjectBindingPattern(d.parent)) {
      const vd = d.parent.parent;
      if (!ts.isVariableDeclaration(vd) || vd.initializer === undefined || !ts.isIdentifier(vd.initializer)) return null;
      const tsym = L.resolveValueSymbol(vd.initializer);
      const td = tsym ? L.checker.valueDeclarationOf(tsym) : undefined;
      if (td === undefined || !ts.isVariableDeclaration(td) || td.initializer === undefined) return null;
      let lit: ts.Expression = td.initializer;
      while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
      if (!ts.isObjectLiteralExpression(lit)) return null;
      const key = d.propertyName !== undefined && (ts.isIdentifier(d.propertyName) || ts.isStringLiteral(d.propertyName)) ? d.propertyName.text : d.name.text;
      return memberOfLiteral(lit, key);
    }
    return null;
  }

/** `Object.defineProperty(C, 'NAME', { enumerable: true, value: <expr> })` at
   * the top level of the file declaring class C: a STATIC CONSTANT (ws's
   * WebSocket.CONNECTING / OPEN / CLOSING / CLOSED). It registers as a static
   * field of C — readonly unless the descriptor says `writable: true` — and
   * the statement lowers to nothing; the field takes its value where the
   * class's statics initialize, so the value expression may mention only
   * what is declared textually BEFORE the class (anything later would read
   * a not-yet-initialized binding there). The value must map to a number,
   * string or boolean. Everything else keeps the refusal. */
  function registerDefinedStatics(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): void {
    const sf = decl.getSourceFile();
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const call = stmt.expression;
      if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "defineProperty") continue;
      if (!ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== "Object" ||
          !L.isStdlibGlobal(call.expression.expression, "Object")) continue;
      if (call.arguments.length !== 3) continue;
      const [target, key, desc] = [call.arguments[0]!, call.arguments[1]!, call.arguments[2]!];
      // `C` itself (a static constant) or `C.prototype` (a constant every
      // instance reads: it registers as the same static field and reads off an
      // instance lower to it — viaPrototype).
      const onPrototype =
        ts.isPropertyAccessExpression(target) && target.name.text === "prototype" && ts.isIdentifier(target.expression) &&
        L.checker.getSymbolAtLocation(target.expression) === classSymbol;
      if (!onPrototype && (!ts.isIdentifier(target) || L.checker.getSymbolAtLocation(target) !== classSymbol)) continue;
      if (!ts.isStringLiteral(key) || !ts.isObjectLiteralExpression(desc)) continue;
      const name = key.text;
      if (info.staticMethods?.has(name) === true || info.uncollectedStatics?.has(name) === true ||
          info.staticAccessors?.has(`get:${name}`) === true) continue;
      const existing = info.staticFields.find((f) => f.name === name);
      let value: ts.Expression | null = null;
      let writable = false;
      let ok = true;
      for (const p of desc.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) { ok = false; break; }
        const k = p.name.text;
        const init = p.initializer;
        if (k === "value") value = init;
        else if (k === "enumerable" || k === "configurable") {
          if (init.kind !== ts.SyntaxKind.TrueKeyword && init.kind !== ts.SyntaxKind.FalseKeyword) { ok = false; break; }
        } else if (k === "writable") {
          if (init.kind !== ts.SyntaxKind.TrueKeyword && init.kind !== ts.SyntaxKind.FalseKeyword) { ok = false; break; }
          writable = init.kind === ts.SyntaxKind.TrueKeyword;
        } else { ok = false; break; }
      }
      if (!ok || value === null) continue;
      // Only bindings declared before the class: the value is evaluated where
      // the class's statics initialize.
      let early = true;
      const scan = (n: ts.Node): void => {
        if (!early) return;
        if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
          const s = L.checker.getSymbolAtLocation(n);
          const d = s ? L.checker.valueDeclarationOf(s) : undefined;
          if (d !== undefined && d.getSourceFile() === sf && d.getStart() >= decl.getStart()) early = false;
        }
        n.forEachChild(scan);
      };
      scan(value);
      if (!early) continue;
      // The same constant defined on the class and on its prototype (ws does
      // both for CONNECTING..CLOSED): one slot serves both spellings when the
      // value expression is the same text.
      if (existing !== undefined) {
        if (onPrototype && existing.initializer !== undefined && existing.initializer.getText() === value.getText()) {
          existing.viaPrototype = true;
          L.lateMethodAssigns.add(call);
        }
        continue;
      }
      const mapped = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.typeOf(value)));
      if (mapped === null || (mapped.kind !== "f64" && mapped.kind !== "string" && mapped.kind !== "bool")) continue;
      const globalId = `%g.s.${L.classNamer(decl)}.${name}`;
      info.staticFields.push({
        name,
        type: mapped,
        initializer: value,
        decl: call as unknown as ts.PropertyDeclaration,
        globalId,
        readonly: !writable,
        ...(onPrototype ? { viaPrototype: true as const } : {}),
      });
      L.globalsList.push({ id: globalId, name: `${info.def.jsName ?? info.def.name}.${name}`, type: mapped, mutable: writable });
      L.lateMethodAssigns.add(call);
    }
  }

/** The accessor FAMILY idiom (ws's `onopen` / `onerror` / `onclose` /
   * `onmessage`):
   *
   *     ['open', 'error'].forEach((method) => {
   *       Object.defineProperty(C.prototype, `on${method}`, {
   *         enumerable: true, get() {...}, set(handler) {...}
   *       });
   *     });
   *
   * The loop is a compile-time fact (an array literal of strings), so it
   * UNROLLS: each literal becomes the accessor pair of a late method of C
   * (`get:onopen` / `set:onopen`, the same registration as C.prototype.m = fn),
   * its bodies lowered with `this` retyped to C and the loop variable bound
   * to that literal (Lowerer.lateMethodConst). The whole forEach statement
   * then lowers to nothing. Anything off this shape keeps the refusal. */
  function registerAccessorFamilies(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): void {
    const sf = decl.getSourceFile();
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const call = stmt.expression;
      if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "forEach") continue;
      const arr = call.expression.expression;
      if (!ts.isArrayLiteralExpression(arr) || !arr.elements.every((x) => ts.isStringLiteral(x))) continue;
      const cb = call.arguments[0];
      if (call.arguments.length !== 1 || cb === undefined || !(ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) continue;
      if (cb.parameters.length !== 1 || !ts.isIdentifier(cb.parameters[0]!.name) || !ts.isBlock(cb.body)) continue;
      const param = cb.parameters[0]!.name as ts.Identifier;
      const paramSym = L.checker.getSymbolAtLocation(param);
      if (!paramSym || cb.body.statements.length !== 1) continue;
      const inner = cb.body.statements[0]!;
      if (!ts.isExpressionStatement(inner) || !ts.isCallExpression(inner.expression)) continue;
      const dp = inner.expression;
      if (!ts.isPropertyAccessExpression(dp.expression) || dp.expression.name.text !== "defineProperty" ||
          !ts.isIdentifier(dp.expression.expression) || !L.isStdlibGlobal(dp.expression.expression, "Object") ||
          dp.arguments.length !== 3) continue;
      const [target, nameExpr, desc] = [dp.arguments[0]!, dp.arguments[1]!, dp.arguments[2]!];
      if (!ts.isPropertyAccessExpression(target) || target.name.text !== "prototype" || !ts.isIdentifier(target.expression) ||
          L.checker.getSymbolAtLocation(target.expression) !== classSymbol) continue;
      if (!ts.isObjectLiteralExpression(desc)) continue;
      // The name: a template `head${param}tail` or the bare parameter.
      let head = "";
      let tail = "";
      if (ts.isTemplateExpression(nameExpr)) {
        if (nameExpr.templateSpans.length !== 1) continue;
        const span = nameExpr.templateSpans[0]!;
        if (!ts.isIdentifier(span.expression) || L.checker.getSymbolAtLocation(span.expression) !== paramSym) continue;
        head = nameExpr.head.text;
        tail = span.literal.text;
      } else if (!(ts.isIdentifier(nameExpr) && L.checker.getSymbolAtLocation(nameExpr) === paramSym)) {
        continue;
      }
      let getFn: ts.MethodDeclaration | null = null;
      let setFn: ts.MethodDeclaration | null = null;
      let ok = true;
      for (const p of desc.properties) {
        if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name) && p.body !== undefined && p.asteriskToken === undefined) {
          if (p.name.text === "get") getFn = p;
          else if (p.name.text === "set") setFn = p;
          else ok = false;
        } else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) &&
                   (p.name.text === "enumerable" || p.name.text === "configurable") &&
                   (p.initializer.kind === ts.SyntaxKind.TrueKeyword || p.initializer.kind === ts.SyntaxKind.FalseKeyword)) {
          // attributes: not observable here
        } else ok = false;
      }
      if (!ok || (getFn === null && setFn === null)) continue;
      const names = arr.elements.map((x) => `${head}${(x as ts.StringLiteral).text}${tail}`);
      // A getter the class body itself declares (ws's `get onclose() { return
      // null; }` placeholders for documentation) is REPLACED by the family's
      // accessor, as the defineProperty replaces it on the prototype: its own
      // body drops out of the units (Lowerer.shadowedMembers).
      if (names.some((n) => info.methods.has(`set:${n}`) || info.fields.has(n) || info.methods.has(n))) continue;
      for (const n of names) {
        if (info.methods.has(`get:${n}`)) L.shadowedMembers.add(`${info.def.name}.get:${n}`);
      }
      let sigs: { get?: ReturnType<Lowerer["lambdaSignature"]>; set?: ReturnType<Lowerer["lambdaSignature"]> };
      try {
        sigs = {
          ...(getFn ? { get: L.lambdaSignature(getFn) } : {}),
          ...(setFn ? { set: L.lambdaSignature(setFn) } : {}),
        };
      } catch (err) {
        if (err instanceof PoisonError) continue;
        throw err;
      }
      const ownType = L.checker.getDeclaredTypeOfSymbol(classSymbol);
      const bodies = L.protoClassBodies.get(info.def.name) ?? new Map<string, ts.FunctionExpression>();
      arr.elements.forEach((x, i) => {
        const lit = (x as ts.StringLiteral).text;
        const n = names[i]!;
        if (getFn && sigs.get) {
          info.methods.set(`get:${n}`, { params: [], ret: sigs.get.funcType.ret });
          bodies.set(`get:${n}`, getFn as unknown as ts.FunctionExpression);
          L.lateMethodConst.set(`${info.def.name}.get:${n}`, { sym: paramSym, value: lit });
        }
        if (setFn && sigs.set) {
          info.methods.set(`set:${n}`, { params: sigs.set.shapes, ret: VOID });
          bodies.set(`set:${n}`, setFn as unknown as ts.FunctionExpression);
          L.lateMethodConst.set(`${info.def.name}.set:${n}`, { sym: paramSym, value: lit });
        }
      });
      L.protoClassBodies.set(info.def.name, bodies);
      if (getFn) L.lateMethodThis.set(getFn, ownType);
      if (setFn) L.lateMethodThis.set(setFn, ownType);
      L.lateMethodAssigns.add(call);
    }
  }

  /** A STATIC UNROLL of a helper that installs cached accessors over a literal name list (mysql2's
   * column_definition.js `addString`):
   *
   *     const addString = function (name) {
   *       const cacheKey = `_${name}Value`;
   *       C.prototype[cacheKey] = undefined;
   *       Object.defineProperty(C.prototype, name, { get: function () { ... this[cacheKey] ... } });
   *     };
   *     addString('catalog');
   *
   * Every reference to the helper is a top-level call with one string literal, so each call is one
   * accessor of C (`get:catalog`). Its body reads the helper's locals folded to the call's literal
   * (Lowerer.helperConsts, bound while the getter lowers, as registerAccessorFamilies binds its loop
   * variable). The prototype-data writes name undefined-valued data of C, which the instance field
   * layout carries (protoDataFieldNames' rule). The helper and its calls lower to nothing. Any other
   * shape keeps its refusal: the helper plan is null and nothing is registered. */
  interface HelperFold { sym: ts.Symbol; fold: (name: string) => string }
  interface HelperAccessorPlan { name: string; consts: { sym: ts.Symbol; value: string }[] }
  interface HelperUnrollPlan { decl: ts.VariableDeclaration; calls: ts.ExpressionStatement[]; getFn: ts.FunctionExpression; accessors: HelperAccessorPlan[]; protoNames: string[] }
  const helperPlanMemo = new WeakMap<ts.ClassDeclaration, HelperUnrollPlan[]>();

  /** True when a body of the class contains `this[<non-literal key>] = <rhs>` (an own property under a run-time key). Iterative. */
  function writesThisUnderRuntimeKey(L: Lowerer, decl: ts.ClassDeclaration): boolean {
    const stack: ts.Node[] = [decl];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(n.left) &&
        n.left.expression.kind === ts.SyntaxKind.ThisKeyword && !ts.isStringLiteral(n.left.argumentExpression) && !ts.isNumericLiteral(n.left.argumentExpression) &&
        uniqueSymbolKeyOf(L, n.left.argumentExpression) === null
      ) {
        return true;
      }
      n.forEachChild((c) => {
        stack.push(c);
      });
    }
    return false;
  }

  function helperPlansOf(L: Lowerer, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): HelperUnrollPlan[] {
    const memo = helperPlanMemo.get(decl);
    if (memo !== undefined) return memo;
    const out: HelperUnrollPlan[] = [];
    const sf = decl.getSourceFile();
    if (isJsSourceFile(sf)) {
      for (const stmt of sf.statements) {
        const plan = helperPlanOf(L, sf, stmt, classSymbol);
        if (plan !== null) out.push(plan);
      }
    }
    helperPlanMemo.set(decl, out);
    return out;
  }

  function helperPlanOf(L: Lowerer, sf: ts.SourceFile, stmt: ts.Statement, classSymbol: ts.Symbol): HelperUnrollPlan | null {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1 || (stmt.declarationList.flags & ts.NodeFlags.Const) === 0) return null;
    const hdecl = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(hdecl.name) || hdecl.initializer === undefined) return null;
    const fnNode = stripParensOf(hdecl.initializer);
    if (!ts.isFunctionExpression(fnNode) || fnNode.asteriskToken !== undefined || fnNode.parameters.length !== 1) return null;
    const p = fnNode.parameters[0]!;
    if (!ts.isIdentifier(p.name) || p.initializer !== undefined || p.dotDotDotToken !== undefined) return null;
    const paramSym = L.checker.getSymbolAtLocation(p.name);
    const helperSym = L.checker.getSymbolAtLocation(hdecl.name);
    if (paramSym === undefined || helperSym === undefined) return null;
    const isClassProto = (e: ts.Expression): boolean => {
      const x = stripParensOf(e);
      return ts.isPropertyAccessExpression(x) && x.name.text === "prototype" && ts.isIdentifier(x.expression) &&
        L.checker.getSymbolAtLocation(x.expression) === classSymbol;
    };
    const folds: HelperFold[] = [];
    const protoKeys: HelperFold[] = [];
    let getFn: ts.FunctionExpression | null = null;
    for (const s of fnNode.body.statements) {
      if (ts.isVariableStatement(s)) {
        // const key = `head${name}tail`
        const ds = s.declarationList.declarations;
        if (ds.length !== 1 || !ts.isIdentifier(ds[0]!.name) || ds[0]!.initializer === undefined || !ts.isTemplateExpression(ds[0]!.initializer)) return null;
        const t = ds[0]!.initializer;
        if (t.templateSpans.length !== 1) return null;
        const span = t.templateSpans[0]!;
        if (!ts.isIdentifier(span.expression) || L.checker.getSymbolAtLocation(span.expression) !== paramSym) return null;
        const sym = L.checker.getSymbolAtLocation(ds[0]!.name);
        if (sym === undefined) return null;
        const head = t.head.text;
        const tail = span.literal.text;
        folds.push({ sym, fold: (n: string) => `${head}${n}${tail}` });
      } else if (ts.isExpressionStatement(s)) {
        const e = stripParensOf(s.expression);
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          // C.prototype[key] = undefined
          const lhs = stripParensOf(e.left);
          if (!ts.isElementAccessExpression(lhs) || !isClassProto(lhs.expression) || !ts.isIdentifier(lhs.argumentExpression)) return null;
          const ksym = L.checker.getSymbolAtLocation(lhs.argumentExpression);
          const key = folds.find((f) => f.sym === ksym);
          if (key === undefined || !(ts.isIdentifier(e.right) && e.right.text === "undefined")) return null;
          protoKeys.push(key);
        } else if (ts.isCallExpression(e)) {
          // Object.defineProperty(C.prototype, name, { get: function () {...} })
          if (!ts.isPropertyAccessExpression(e.expression) || e.expression.name.text !== "defineProperty" ||
              !ts.isIdentifier(e.expression.expression) || !L.isStdlibGlobal(e.expression.expression, "Object") ||
              e.arguments.length !== 3 || getFn !== null) return null;
          const [target, nameArg, desc] = [e.arguments[0]!, e.arguments[1]!, e.arguments[2]!];
          if (!isClassProto(target) || !ts.isIdentifier(nameArg) || L.checker.getSymbolAtLocation(nameArg) !== paramSym) return null;
          if (!ts.isObjectLiteralExpression(desc)) return null;
          for (const pr of desc.properties) {
            if (ts.isPropertyAssignment(pr) && ts.isIdentifier(pr.name) && pr.name.text === "get" && ts.isFunctionExpression(stripParensOf(pr.initializer))) {
              getFn = stripParensOf(pr.initializer) as ts.FunctionExpression;
            } else if (ts.isMethodDeclaration(pr) && ts.isIdentifier(pr.name) && pr.name.text === "get" && pr.body !== undefined && pr.asteriskToken === undefined) {
              getFn = pr as unknown as ts.FunctionExpression;
            } else if (ts.isPropertyAssignment(pr) && ts.isIdentifier(pr.name) && (pr.name.text === "enumerable" || pr.name.text === "configurable") &&
                       (pr.initializer.kind === ts.SyntaxKind.TrueKeyword || pr.initializer.kind === ts.SyntaxKind.FalseKeyword)) {
              // attributes: not observable here
            } else {
              return null;
            }
          }
          if (getFn === null) return null;
        } else {
          return null;
        }
      } else {
        return null;
      }
    }
    if (getFn === null) return null;
    // Every reference to the helper is a top-level call with one string literal.
    const calls: ts.ExpressionStatement[] = [];
    const literals: string[] = [];
    let ok = true;
    // An explicit stack, not recursion: this walks the whole file (a helper candidate only).
    const stack: ts.Node[] = [sf];
    while (stack.length > 0 && ok) {
      const n = stack.pop()!;
      if (n === hdecl.name) continue;
      if (ts.isIdentifier(n) && L.checker.getSymbolAtLocation(n) === helperSym) {
        const call = n.parent;
        const st = call?.parent;
        if (!ts.isCallExpression(call) || call.expression !== n || call.arguments.length !== 1 || !ts.isStringLiteral(call.arguments[0]!) ||
            !ts.isExpressionStatement(st) || st.expression !== call || st.parent !== sf) {
          ok = false;
          break;
        }
        calls.push(st);
        literals.push((call.arguments[0] as ts.StringLiteral).text);
        continue;
      }
      n.forEachChild((c) => { stack.push(c); return undefined; });
    }
    if (!ok || calls.length === 0 || new Set(literals).size !== literals.length) return null;
    const protoNames: string[] = [];
    const accessors: HelperAccessorPlan[] = literals.map((lit) => {
      const consts = [{ sym: paramSym, value: lit }, ...folds.map((f) => ({ sym: f.sym, value: f.fold(lit) }))];
      for (const k of protoKeys) {
        const kn = k.fold(lit);
        if (!protoNames.includes(kn)) protoNames.push(kn);
      }
      return { name: lit, consts };
    });
    return { decl: hdecl, calls, getFn, accessors, protoNames };
  }

  /** Registers the helper plans of class `info` as accessors (see helperPlansOf). A name the class
   * already declares keeps the refusal of the helper's calls. */
  function registerHelperAccessors(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): void {
    const ownType = L.checker.getDeclaredTypeOfSymbol(classSymbol);
    for (const plan of helperPlansOf(L, decl, classSymbol)) {
      // A prototype datum the class already carries a field of keeps that field (protoDataFieldNames' rule);
      // an accessor name must be free of both fields and methods.
      const names = plan.accessors.map((a) => a.name);
      if (names.some((n) => info.methods.has(n) || info.methods.has(`get:${n}`) || info.methods.has(`set:${n}`) || info.fields.has(n))) continue;
      if (plan.protoNames.some((n) => info.methods.has(n) || info.methods.has(`get:${n}`) || info.methods.has(`set:${n}`))) continue;
      let sig: ReturnType<Lowerer["lambdaSignature"]>;
      try {
        sig = L.lambdaSignature(plan.getFn as unknown as ts.MethodDeclaration);
      } catch (err) {
        if (err instanceof PoisonError) continue;
        throw err;
      }
      const bodies = L.protoClassBodies.get(info.def.name) ?? new Map<string, ts.FunctionExpression>();
      for (const a of plan.accessors) {
        info.methods.set(`get:${a.name}`, { params: [], ret: sig.funcType.ret });
        bodies.set(`get:${a.name}`, plan.getFn);
        L.helperConsts.set(`${info.def.name}.get:${a.name}`, a.consts);
      }
      L.protoClassBodies.set(info.def.name, bodies);
      L.lateMethodThis.set(plan.getFn, ownType);
      if (plan.protoNames.length > 0) L.helperFieldClasses.add(info.def.name);
      for (const c of plan.calls) L.lateMethodAssigns.add(c.expression);
      L.helperDecls.add(plan.decl);
    }
  }

/** The instance properties of ANOTHER class that the methods this class
   * BORROWS (`C.prototype.m = D.prototype.n`) read or write through `this`.
   * The borrowed body lowers under C's layout, so each such property is a
   * member of C too — JS gives a borrowing class no slot until some write
   * runs, which is exactly the undefined-armed inferred field the ordinary
   * method-assigned property collects as. Only properties C does not
   * declare itself matter; the caller skips those. */
  function borrowedMethodProps(L: Lowerer, decl: ts.ClassLikeDeclaration): ts.Symbol[] {
    const sf = decl.getSourceFile();
    if (!isJsSourceFile(sf) || !ts.isClassDeclaration(decl) || decl.name === undefined) return [];
    const classSymbol = L.checker.getSymbolAtLocation(decl.name);
    if (classSymbol === undefined) return [];
    const out: ts.Symbol[] = [];
    const seen = new Set<string>();
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt)) continue;
      const e = stmt.expression;
      if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      const lhs = e.left;
      if (
        !ts.isPropertyAccessExpression(lhs) || !ts.isPropertyAccessExpression(lhs.expression) ||
        lhs.expression.name.text !== "prototype" || !ts.isIdentifier(lhs.expression.expression) ||
        L.checker.getSymbolAtLocation(lhs.expression.expression) !== classSymbol
      ) {
        continue;
      }
      const fn = lateMethodSourceOf(L, e.right);
      const owner = fn !== null && ts.isMethodDeclaration(fn) ? fn.parent : undefined;
      if (owner === undefined || !ts.isClassDeclaration(owner) || owner.name === undefined || owner === decl) continue;
      const ownerSym = L.checker.getSymbolAtLocation(owner.name);
      if (ownerSym === undefined) continue;
      const ownerT = L.checker.getDeclaredTypeOfSymbol(ownerSym);
      const walk = (n: ts.Node): void => {
        if (n !== fn && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n))) return;
        if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(n.name)) {
          const name = n.name.text;
          if (!seen.has(name)) {
            seen.add(name);
            const p = L.checker.getPropertyOfType(ownerT, name);
            if (p !== undefined) out.push(p);
          }
        }
        n.forEachChild(walk);
      };
      if (fn !== null) walk(fn);
    }
    return out;
  }

/** `D.prototype.n` where D is a program class that neither defines nor
   * inherits `n`: the read answers undefined. */
  function isMissingPrototypeMember(L: Lowerer, rhs: ts.Expression): boolean {
    let e: ts.Expression = rhs;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (
      !ts.isPropertyAccessExpression(e) || !ts.isPropertyAccessExpression(e.expression) ||
      e.expression.name.text !== "prototype" || !ts.isIdentifier(e.expression.expression)
    ) {
      return false;
    }
    const sym = L.resolveValueSymbol(e.expression.expression);
    const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (d === undefined || !ts.isClassDeclaration(d)) return false;
    const dinfo = sym ? L.classBySymbol.get(sym) : undefined;
    const name = e.name.text;
    if (dinfo === undefined || dinfo.builtinError || dinfo.subclasses.length > 0) return false;
    if (L.findMethodOn(dinfo, name) !== null || L.findMethodOn(dinfo, `get:${name}`) !== null) return false;
    return !dinfo.fields.has(name) && !dinfo.staticFields.some((s) => s.name === name);
  }

  /** Member names a builtin base (node:events EventEmitter, Object.prototype) answers. A
   * computed prototype key that names one of them is not decided by the program's own
   * classes, so the install refuses it (prototypeMemberState). */
  const BUILTIN_PROTO_NAMES = new Set([
    "constructor", "__proto__", "toString", "toLocaleString", "valueOf", "hasOwnProperty",
    "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__", "__defineSetter__",
    "__lookupGetter__", "__lookupSetter__",
    "addListener", "emit", "eventNames", "getMaxListeners", "listenerCount", "listeners", "off", "on",
    "once", "prependListener", "prependOnceListener", "rawListeners", "removeAllListeners",
    "removeListener", "setMaxListeners",
  ]);

  /** What `C.prototype[name]` answers by C's own chain: "method" (a method, declared or
   * implicit-any, own or inherited), "absent" (no member of that name), or null (not decidable
   * here: an accessor, an Error base, a name a builtin answers). */
  function prototypeMemberState(info: ClassInfo, name: string): "method" | "absent" | null {
    if (name.startsWith("#") || name.startsWith("%") || BUILTIN_PROTO_NAMES.has(name)) return null;
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinEmitter) return "absent"; // the emitter's members are BUILTIN_PROTO_NAMES
      if (c.builtinError || c.builtinStream !== undefined || (c.def.runtime === true)) return null;
      if (c.methods.has(`get:${name}`) || c.methods.has(`set:${name}`)) return null;
      // An implicit-any method (a JS method with no declared parameters) is a generic member
      // with a prototype value all the same: its existence is what the guard reads.
      if (c.methods.has(name) || c.genericMethods?.has(name)) return "method";
    }
    return "absent";
  }

  /** `X.prototype[K]` where X is a program class: its class info, and whether K is the key
   * identifier `keySym` or the literal `name`. */
  function protoMemberClassOf(L: Lowerer, e: ts.Expression, keySym: ts.Symbol, name: string): ClassInfo | null {
    const x = stripParensOf(e);
    if (!ts.isElementAccessExpression(x) || x.questionDotToken !== undefined) return null;
    const k = stripParensOf(x.argumentExpression);
    const keyOk = ts.isIdentifier(k) ? L.resolveValueSymbol(k) === keySym : ts.isStringLiteral(k) && k.text === name;
    if (!keyOk) return null;
    const p = stripParensOf(x.expression);
    if (!ts.isPropertyAccessExpression(p) || p.name.text !== "prototype" || !ts.isIdentifier(p.expression)) return null;
    const t = L.mapTypeOf(L.typeOf(p.expression));
    return t?.kind === "classval" ? (L.classes.get(t.className) ?? null) : null;
  }

  /** The truth of a guard of the facade shape for key `name` (keySym's value), or null when
   * the shape is not one this decides: `typeof X.prototype[K] === 'function'`,
   * `Y.prototype[K] === undefined`, their negations, and && / || / !. */
  function guardValueFor(L: Lowerer, cond: ts.Expression, keySym: ts.Symbol, name: string): boolean | null {
    const e = stripParensOf(cond);
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      const v = guardValueFor(L, e.operand, keySym, name);
      return v === null ? null : !v;
    }
    if (!ts.isBinaryExpression(e)) return null;
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const a = guardValueFor(L, e.left, keySym, name);
      const b = guardValueFor(L, e.right, keySym, name);
      if (a === null || b === null) return null;
      return op === ts.SyntaxKind.AmpersandAmpersandToken ? a && b : a || b;
    }
    if (op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return null;
    const l = stripParensOf(e.left);
    const r = stripParensOf(e.right);
    let v: boolean | null = null;
    if (ts.isTypeOfExpression(l) && ts.isStringLiteral(r) && r.text === "function") {
      const info = protoMemberClassOf(L, l.expression, keySym, name);
      const st = info === null ? null : prototypeMemberState(info, name);
      v = st === null ? null : st === "method";
    } else if (ts.isIdentifier(r) && r.text === "undefined") {
      const info = protoMemberClassOf(L, l, keySym, name);
      const st = info === null ? null : prototypeMemberState(info, name);
      v = st === null ? null : st === "absent";
    }
    if (v === null) return null;
    return op === ts.SyntaxKind.ExclamationEqualsEqualsToken ? !v : v;
  }

  function stripParensOf(e: ts.Expression): ts.Expression {
    let x = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    return x;
  }

  interface ComputedInstall {
    /** The install assignment's `if` (its only guard) and its key identifier. */
    ifStmt: ts.IfStatement;
    keyId: ts.Identifier;
    keySym: ts.Symbol;
    /** The factory IIFE's parameter (pinned per name) and the forwarder it returns. */
    factorySym: ts.Symbol;
    inner: ts.FunctionExpression;
  }

  /** The whole-statement shape check for a computed prototype install (see
   * registerComputedPrototypeInstalls). Returns the installs, or null. Every node of the
   * statement must be one that runs no effect beyond the installs: the loop, the guards,
   * the reads, and the directly invoked functions that hold them. */
  function computedInstallsOf(L: Lowerer, classSymbol: ts.Symbol, top: ts.CallExpression): ComputedInstall[] | null {
    const installs: ComputedInstall[] = [];
    let ok = true;
    const isClassProto = (e: ts.Expression): boolean => {
      const p = stripParensOf(e);
      return ts.isPropertyAccessExpression(p) && p.name.text === "prototype" && ts.isIdentifier(p.expression) &&
        L.resolveValueSymbol(p.expression) === classSymbol;
    };
    const factoryOf = (call: ts.CallExpression, keyId: ts.Identifier): { sym: ts.Symbol; inner: ts.FunctionExpression } | null => {
      const callee = stripParensOf(call.expression);
      if (!ts.isFunctionExpression(callee) || callee.parameters.length !== 1 || call.arguments.length !== 1) return null;
      const p = callee.parameters[0]!;
      if (!ts.isIdentifier(p.name) || p.initializer !== undefined || p.dotDotDotToken !== undefined) return null;
      const arg = stripParensOf(call.arguments[0]!);
      if (!ts.isIdentifier(arg) || L.resolveValueSymbol(arg) !== L.resolveValueSymbol(keyId)) return null;
      const body = callee.body.statements;
      if (body.length !== 1 || !ts.isReturnStatement(body[0]!) || body[0]!.expression === undefined) return null;
      const ret = stripParensOf(body[0]!.expression);
      if (!ts.isFunctionExpression(ret) || ret.asteriskToken !== undefined || ret.typeParameters !== undefined) return null;
      const psym = L.checker.getSymbolAtLocation(p.name);
      if (psym === undefined) return null;
      return { sym: psym, inner: ret };
    };
    const visit = (n: ts.Node): void => {
      if (!ok) return;
      // a binary operator token is a child node of its expression
      if (ts.isBinaryExpression(n.parent) && n.parent.operatorToken === n) return;
      // an arrow's `=>` is a child node of the arrow as well.
      if (ts.isArrowFunction(n.parent) && n.parent.equalsGreaterThanToken === n) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const lhs = stripParensOf(n.left);
        if (!ts.isElementAccessExpression(lhs) || !isClassProto(lhs.expression) || !ts.isIdentifier(lhs.argumentExpression)) {
          ok = false;
          return;
        }
        const keyId = lhs.argumentExpression;
        const keySym = L.resolveValueSymbol(keyId);
        const rhs = stripParensOf(n.right);
        const fac = ts.isCallExpression(rhs) && keySym ? factoryOf(rhs, keyId) : null;
        // The install's guard: its statement is the lone body of an if (no else).
        const stmt = n.parent;
        const blockOrIf = ts.isExpressionStatement(stmt) ? stmt.parent : undefined;
        let ifStmt: ts.IfStatement | undefined;
        if (blockOrIf && ts.isIfStatement(blockOrIf) && blockOrIf.thenStatement === stmt && blockOrIf.elseStatement === undefined) ifStmt = blockOrIf;
        if (blockOrIf && ts.isBlock(blockOrIf) && blockOrIf.parent && ts.isIfStatement(blockOrIf.parent) &&
            blockOrIf.parent.thenStatement === blockOrIf && blockOrIf.parent.elseStatement === undefined) ifStmt = blockOrIf.parent;
        if (fac === null || keySym === undefined || keySym === null || ifStmt === undefined) {
          ok = false;
          return;
        }
        installs.push({ ifStmt, keyId, keySym, factorySym: fac.sym, inner: fac.inner });
        return; // the forwarder body runs at call time, not here
      }
      if (ts.isExpressionStatement(n) || ts.isParenthesizedExpression(n) || ts.isBlock(n) ||
          ts.isVariableStatement(n) || ts.isVariableDeclarationList(n) || ts.isReturnStatement(n) ||
          ts.isForStatement(n) || ts.isArrayLiteralExpression(n) || ts.isTypeOfExpression(n)) {
        // structural: its children are visited below
      } else if (ts.isVariableDeclaration(n)) {
        if (!ts.isIdentifier(n.name)) { ok = false; return; }
      } else if (ts.isParameter(n)) {
        if (!ts.isIdentifier(n.name) || n.initializer !== undefined || n.dotDotDotToken !== undefined) { ok = false; return; }
      } else if (ts.isIfStatement(n)) {
        if (n.elseStatement !== undefined) { ok = false; return; }
      } else if (ts.isBinaryExpression(n)) {
        const k = n.operatorToken.kind;
        const allowed = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
          ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken];
        if (!allowed.includes(k)) { ok = false; return; }
      } else if (ts.isPrefixUnaryExpression(n)) {
        if (n.operator !== ts.SyntaxKind.ExclamationToken && n.operator !== ts.SyntaxKind.PlusPlusToken && n.operator !== ts.SyntaxKind.MinusMinusToken) { ok = false; return; }
      } else if (ts.isPostfixUnaryExpression(n)) {
        if (n.operator !== ts.SyntaxKind.PlusPlusToken && n.operator !== ts.SyntaxKind.MinusMinusToken) { ok = false; return; }
      } else if (ts.isPropertyAccessExpression(n)) {
        if (n.name.text !== "length" && n.name.text !== "prototype") { ok = false; return; }
      } else if (ts.isElementAccessExpression(n)) {
        // reads only
      } else if (ts.isCallExpression(n)) {
        // Only a directly invoked function (an IIFE): its body is walked below.
        const callee = stripParensOf(n.expression);
        if (!ts.isFunctionExpression(callee) && !ts.isArrowFunction(callee)) { ok = false; return; }
        if (n.arguments.some((a) => ts.isSpreadElement(a))) { ok = false; return; }
        for (const p of callee.parameters) {
          if (!ts.isIdentifier(p.name) || p.initializer !== undefined || p.dotDotDotToken !== undefined) { ok = false; return; }
        }
        if (!ts.isBlock(callee.body)) { ok = false; return; }
      } else if (ts.isFunctionExpression(n) || ts.isArrowFunction(n)) {
        // reached only as an IIFE callee (checked by the call above)
        let up: ts.Node = n.parent;
        while (ts.isParenthesizedExpression(up)) up = up.parent;
        if (!ts.isCallExpression(up) || stripParensOf(up.expression) !== n) { ok = false; return; }
      } else if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ||
                 ts.isNoSubstitutionTemplateLiteral(n) || n.kind === ts.SyntaxKind.TrueKeyword ||
                 n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword) {
        return;
      } else {
        ok = false;
        return;
      }
      n.forEachChild(visit);
    };
    visit(top);
    if (!ok || installs.length === 0) return null;
    return installs;
  }

  /** The install is static: nothing may build an instance of C (or of a class derived from it),
   * or reach its members, before the statement runs. Before the install, the module's top level
   * may run nothing but declarations and require() calls: a function or method body runs when it
   * is called, not when it is declared, and a class body runs only its static initializers
   * (refused here, with any reference to C). Any other call or construction before the install,
   * and any reference to C or to a derived class outside a heritage clause, refuses the install.
   * A require() runs another module; a cycle back into this one is not modelled. */
  function inertBeforeInstall(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol,
    sf: ts.SourceFile, stmt: ts.Statement): boolean {
    const derivesFromC = (sym: ts.Symbol): boolean => {
      const d = L.classBySymbol.get(sym);
      for (let c: ClassInfo | null | undefined = d; c; c = c.base) if (c === info) return true;
      return false;
    };
    const isStaticInit = (m: ts.ClassElement): boolean =>
      ts.isClassStaticBlockDeclaration(m) ||
      (ts.isPropertyDeclaration(m) && m.initializer !== undefined &&
        (ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword));
    if (decl.members.some(isStaticInit)) return false;
    let ok = true;
    const visit = (n: ts.Node, inHeritage: boolean): void => {
      if (!ok || n.pos >= stmt.pos) return;
      if (
        ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) ||
        ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) ||
        ts.isConstructorDeclaration(n)
      ) {
        return;
      }
      if (ts.isPropertyDeclaration(n) && !isStaticInit(n)) return; // instance initializers run at construction
      if (ts.isNewExpression(n)) { ok = false; return; }
      if (ts.isCallExpression(n)) {
        const callee = stripParensOf(n.expression);
        const isRequire = ts.isIdentifier(callee) && callee.text === "require" && n.arguments.length === 1;
        if (!isRequire) { ok = false; return; }
      }
      // A declaration's own name is not a reference (a class names itself in its declaration).
      const declName = ts.isIdentifier(n) && n.parent !== undefined &&
        (ts.isClassDeclaration(n.parent) || ts.isVariableDeclaration(n.parent) || ts.isFunctionDeclaration(n.parent)) &&
        n.parent.name === n;
      if (ts.isIdentifier(n) && !inHeritage && !declName) {
        const sym = L.resolveValueSymbol(n);
        if (sym !== null && (sym === classSymbol || derivesFromC(sym))) { ok = false; return; }
      }
      const heritage = inHeritage || ts.isHeritageClause(n);
      ts.forEachChild(n, (c) => visit(c, heritage));
    };
    for (const s of sf.statements) {
      if (s.pos >= stmt.pos) break;
      visit(s, false);
      if (!ok) return false;
    }
    return ok;
  }

  /** A computed prototype install of the facade shape (mysql2's promise wrappers):
   *
   *     (function (names) {
   *       for (let i = 0; names && i < names.length; i++) {
   *         const func = names[i];
   *         if (typeof Base.prototype[func] === 'function' && C.prototype[func] === undefined) {
   *           C.prototype[func] = (function factory(funcName) {
   *             return function () { return Base.prototype[funcName].apply(this.conn, arguments); };
   *           })(func);
   *         }
   *       }
   *     })(['close', 'query']);
   *
   * The key's set is fixed by the program (boundedKeyValuesOf). The guard depends on the key
   * alone, so each name's install is decided at compile time from the class facts
   * (prototypeMemberState): a name the guard admits becomes a late method of C, its forwarder
   * body lowered with the factory parameter bound to that name (Lowerer.lateMethodConst, the
   * accessor families' mechanism), and the statement lowers to nothing. A guard the shape does
   * not decide, a key the program does not bound, or a name installed twice refuses the whole
   * statement, which then keeps its refusal. */
  function registerComputedPrototypeInstalls(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): void {
    const sf = decl.getSourceFile();
    if (!isJsSourceFile(sf)) return;
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const top = stmt.expression;
      // The shape first: it rejects an ordinary call at its first node, while the inertness walk reads every statement above this one, and this
      // loop runs once per class (a file of many classes and many top-level calls pays classes x calls x statements the other way round).
      const installs = computedInstallsOf(L, classSymbol, top);
      if (installs === null) continue;
      if (!inertBeforeInstall(L, info, decl, classSymbol, sf, stmt)) continue;
      const plan: { name: string; inst: ComputedInstall }[] = [];
      let decided = true;
      for (const inst of installs) {
        const set = boundedKeyValuesOf(L, inst.keyId);
        if (set === null) { decided = false; break; }
        for (const name of set) {
          const g = guardValueFor(L, inst.ifStmt.expression, inst.keySym, name);
          if (g === null) { decided = false; break; }
          if (g) plan.push({ name, inst });
        }
        if (!decided) break;
      }
      if (!decided) continue;
      const names = plan.map((p) => p.name);
      if (new Set(names).size !== names.length || names.some((n) => info.fields.has(n) || info.methods.has(n))) continue;
      const sigs: ReturnType<Lowerer["lambdaSignature"]>[] = [];
      try {
        for (const p of plan) sigs.push(L.lambdaSignature(p.inst.inner as unknown as ts.MethodDeclaration));
      } catch (err) {
        if (err instanceof PoisonError) continue;
        throw err;
      }
      const ownType = L.checker.getDeclaredTypeOfSymbol(classSymbol);
      const bodies = L.protoClassBodies.get(info.def.name) ?? new Map<string, ts.FunctionExpression>();
      plan.forEach((p, i) => {
        // A forwarder that reads `arguments` takes the whole list as one dynRest shape, the
        // form a method that reads `arguments` takes (declareClassMethods' methodArgsBound).
        const inner = p.inst.inner;
        const readsArgs = !sigs[i]!.shapes.some((x) => x.mode === "dynRest") && bodyReadsArguments(inner);
        const shapes = readsArgs ? [...sigs[i]!.shapes, { type: DYN, mode: "dynRest" as const }] : sigs[i]!.shapes;
        info.methods.set(p.name, {
          params: shapes,
          ret: sigs[i]!.funcType.ret,
          ...(readsArgs && inner.parameters.length > 0 ? { argsBound: true as const } : {}),
        });
        bodies.set(p.name, p.inst.inner);
        L.lateMethodConst.set(`${info.def.name}.${p.name}`, { sym: p.inst.factorySym, value: p.name });
        L.lateMethodThis.set(p.inst.inner, ownType);
      });
      L.protoClassBodies.set(info.def.name, bodies);
      L.lateMethodAssigns.add(top);
    }
  }

/** One step of an installer function body, in source order: a late-method install `P.m = function`, or a capture of the prototype's current member
 * (`const { m } = P` / `const x = P.m`), which the late bodies of the same class read. */
export type InstallerStep =
  | { kind: "install"; e: ts.BinaryExpression; lhs: ts.PropertyAccessExpression }
  | { kind: "capture"; sym: ts.Symbol; name: string };

/** `f(C.prototype)` where `f` is a program function (a declaration, reached directly or through `(0, ns.f)`) whose body is nothing but late-method
 * installs `P.m = <function>` on its first parameter P and captures of P's members: the body's steps, in order. Null when the statement is not that
 * shape, when the argument names another class, or when the parameter is used in any other way (the body then needs the receiver itself, which a
 * prototype has no value form for). */
export function prototypeInstallerSteps(L: Lowerer, e: ts.Expression, classSymbol: ts.Symbol): InstallerStep[] | null {
  if (!ts.isCallExpression(e) || e.arguments.length !== 1) return null;
  const arg = e.arguments[0]!;
  if (!ts.isPropertyAccessExpression(arg) || arg.name.text !== "prototype" || !ts.isIdentifier(arg.expression)) return null;
  let argSym = L.checker.getSymbolAtLocation(arg.expression);
  if (argSym !== undefined && (argSym.flags & ts.SymbolFlags.Alias) !== 0) argSym = L.checker.getAliasedSymbol(argSym);
  if (argSym !== classSymbol && L.checker.getSymbolAtLocation(arg.expression) !== classSymbol) return null;
  let callee: ts.Expression = e.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (ts.isBinaryExpression(callee) && callee.operatorToken.kind === ts.SyntaxKind.CommaToken) callee = callee.right;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  const nameNode = ts.isPropertyAccessExpression(callee) ? callee : ts.isIdentifier(callee) ? callee : null;
  if (nameNode === null) return null;
  let sym = L.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(nameNode) ? nameNode.name : nameNode);
  if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0) sym = L.checker.getAliasedSymbol(sym);
  if (sym === undefined) return null;
  // The declaration the symbol names: a function declaration, or (a CommonJS export) `exports.f = f` whose right side names one.
  const fnDeclOf = (sy: ts.Symbol, depth: number): ts.FunctionDeclaration | undefined => {
    for (const d of L.checker.declarationsOf(sy)) {
      if (ts.isFunctionDeclaration(d) && d.body !== undefined) return d;
      // A package ships `x.js` with a `x.d.ts` twin, and the importer's property resolves to the declaration file's body-less function: the
      // implementation is the same-named top-level function of the twin source.
      if (ts.isFunctionDeclaration(d) && d.name !== undefined && d.getSourceFile().isDeclarationFile) {
        const twinName = d.getSourceFile().fileName.replace(/\.d\.(c|m)?ts$/, ".$1js");
        const twin = twinName === d.getSourceFile().fileName ? undefined : L.program.getSourceFile(twinName);
        const impl = twin?.statements.find((x) => ts.isFunctionDeclaration(x) && x.name?.text === d.name!.text && x.body !== undefined) as ts.FunctionDeclaration | undefined;
        if (impl !== undefined) return impl;
      }
      if (depth < 3 && ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(d.right)) {
        let rs = L.checker.getSymbolAtLocation(d.right);
        if (rs !== undefined && (rs.flags & ts.SymbolFlags.Alias) !== 0) rs = L.checker.getAliasedSymbol(rs);
        const r = rs === undefined ? undefined : fnDeclOf(rs, depth + 1);
        if (r !== undefined) return r;
      }
    }
    return undefined;
  };
  const fnDecl = fnDeclOf(sym, 0);
  if (fnDecl === undefined || fnDecl.body === undefined || fnDecl.parameters.length !== 1 || !ts.isIdentifier(fnDecl.parameters[0]!.name)) return null;
  const pname = (fnDecl.parameters[0]!.name as ts.Identifier).text;
  const isParam = (x: ts.Expression): boolean => ts.isIdentifier(x) && x.text === pname;
  const out: InstallerStep[] = [];
  for (const st of fnDecl.body.statements) {
    if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = st.expression.left;
      const r = st.expression.right;
      if (ts.isPropertyAccessExpression(l) && isParam(l.expression) && ts.isIdentifier(l.name) && (ts.isFunctionExpression(r) || ts.isArrowFunction(r))) {
        out.push({ kind: "install", e: st.expression, lhs: l });
        continue;
      }
      return null;
    }
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) !== 0) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (init === undefined) return null;
        if (ts.isObjectBindingPattern(d.name) && isParam(init)) {
          for (const el of d.name.elements) {
            if (el.dotDotDotToken !== undefined || el.propertyName !== undefined || el.initializer !== undefined || el.name === undefined || !ts.isIdentifier(el.name)) return null;
            const bs = L.checker.getSymbolAtLocation(el.name);
            if (bs === undefined) return null;
            out.push({ kind: "capture", sym: bs, name: el.name.text });
          }
          continue;
        }
        if (ts.isIdentifier(d.name) && ts.isPropertyAccessExpression(init) && isParam(init.expression)) {
          const bs = L.checker.getSymbolAtLocation(d.name);
          if (bs === undefined) return null;
          out.push({ kind: "capture", sym: bs, name: init.name.text });
          continue;
        }
        return null;
      }
      continue;
    }
    // any other statement needs the receiver or a per-instance local: not this shape
    return null;
  }
  return out;
}

/** `C.prototype.m = <function-like>` at the top level of the file declaring
   * class C: a LATE METHOD. The function becomes `C`'s method `m` exactly as
   * if declared in the body (same module function `%C.m`, the
   * prototype-class machinery's registration: info.methods plus
   * protoClassBodies), and the assignment statement itself lowers to
   * nothing. The body is lowered under C: when the source is another
   * class's method or a free function, `this` is retyped to C
   * (Lowerer.activeThisType), so its field reads resolve against C's own
   * layout — which is what duck-typed sharing of a method between
   * unrelated classes means. A name C already declares is not replaced
   * (the statement keeps its refusal). */
  function registerLateMethods(L: Lowerer, info: ClassInfo, decl: ts.ClassDeclaration, classSymbol: ts.Symbol): void {
    const sf = decl.getSourceFile();
    if (!isJsSourceFile(sf)) return;
    registerDefinedStatics(L, info, decl, classSymbol);
    registerAccessorFamilies(L, info, decl, classSymbol);
    registerHelperAccessors(L, info, decl, classSymbol);
    registerComputedPrototypeInstalls(L, info, decl, classSymbol);
    // The writes this class's prototype takes: `C.prototype.m = fn` statements of the file, and the `P.m = fn` statements of a program function
    // the file calls with `C.prototype` as its first argument (`addTransactionSupport(Redis.prototype)`): the body then installs on the class.
    const writes: { e: ts.BinaryExpression; lhs: ts.PropertyAccessExpression; viaCall: boolean }[] = [];
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt)) continue;
      const e = stmt.expression;
      const steps = prototypeInstallerSteps(L, e, classSymbol);
      if (steps !== null) {
        for (const st of steps) if (st.kind === "install") writes.push({ e: st.e, lhs: st.lhs, viaCall: true });
        // the captures the bodies of this class read: one module global per (class, name), set when the call runs
        const capsOf: { sym: ts.Symbol; global: IrGlobal }[] = [];
        for (const st of steps) {
          if (st.kind !== "capture") continue;
          const g: IrGlobal = { id: `%g.pc.${info.def.name}.${st.name}`, name: `${st.name} (installer capture)`, type: DYN, mutable: true };
          if (!L.globalsList.some((x) => x.id === g.id)) L.globalsList.push(g);
          capsOf.push({ sym: st.sym, global: g });
        }
        for (const st of steps) if (st.kind === "install") L.installerCaps.set(`${info.def.name}.${st.lhs.name.text}`, capsOf);
      }
      if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      const lhs = e.left;
      if (
        !ts.isPropertyAccessExpression(lhs) || !ts.isIdentifier(lhs.name) ||
        !ts.isPropertyAccessExpression(lhs.expression) || lhs.expression.name.text !== "prototype" ||
        !ts.isIdentifier(lhs.expression.expression)
      ) {
        continue;
      }
      if (L.checker.getSymbolAtLocation(lhs.expression.expression) !== classSymbol) continue;
      writes.push({ e, lhs, viaCall: false });
    }
    for (const { e, lhs } of writes) {
      const m = lhs.name.text;
      if (info.methods.has(m) || (info.fields.has(m) && info.shadowLate?.has(m) !== true)) continue;
      const fn = lateMethodSourceOf(L, e.right);
      if (fn !== null) L.lateMethodFns.add(fn);
      // `C.prototype.m = D.prototype.n` where D never defines n: the value is
      // undefined, the property exists with that value and nothing can call
      // it -- the statement has no observable effect worth a slot (mysql2's
      // Execute.prototype._findOrCreateReadStream = Query.prototype.<missing>).
      if (fn === null && isMissingPrototypeMember(L, e.right)) {
        L.lateMethodAssigns.add(e);
        continue;
      }
      if (fn === null) continue;
      let sig: ReturnType<Lowerer["lambdaSignature"]>;
      try {
        sig = L.lambdaSignature(fn as ts.MethodDeclaration);
      } catch (err) {
        if (err instanceof PoisonError) continue;
        throw err;
      }
      if (sig.shapes.some((p) => p.mode === "rest")) continue;
      // A late method reading `arguments` takes the variadic form (one dynRest shape
      // carries the whole list; declared names re-bind off it), as a declared method does.
      const lateReadsArgs = isJsSourceFile(fn.getSourceFile()) && !sig.shapes.some((x) => x.mode === "dynRest") &&
        bodyReadsArguments(fn as ts.FunctionExpression);
      const lateShapes = lateReadsArgs ? [...sig.shapes, { type: DYN, mode: "dynRest" as const }] : sig.shapes;
      info.methods.set(m, {
        params: lateShapes,
        ret: sig.funcType.ret,
        ...(lateReadsArgs && (fn as ts.FunctionExpression).parameters.length > 0 ? { argsBound: true as const } : {}),
      });
      const bodies = L.protoClassBodies.get(info.def.name) ?? new Map<string, ts.FunctionExpression>();
      bodies.set(m, fn as ts.FunctionExpression);
      L.protoClassBodies.set(info.def.name, bodies);
      L.lateMethodAssigns.add(e);
      // The class's own checker type stands in for `this` inside a body
      // written against a different one.
      const ownType = L.checker.getDeclaredTypeOfSymbol(classSymbol);
      L.lateMethodThis.set(fn, ownType);
      L.lateMethodThisOf.set(`${info.def.name}.${m}`, ownType);
      if (!L.lateMethodOwner.has(fn)) L.lateMethodOwner.set(fn, { info, mName: m });
      const borrowers = L.lateMethodBorrowers.get(fn) ?? [];
      borrowers.push({ info, mName: m });
      L.lateMethodBorrowers.set(fn, borrowers);
    }
  }

/** A function type whose RESULT is a function again (directly or as a union
   * arm), possibly under a union of its own: the shape a JS state machine's
   * `this.next` slot unrolls to. */
  function holdsStateMachineFn(L: Lowerer, t: IrType): boolean {
    const fnReturnsFn = (f: IrType): boolean => {
      if (f.kind !== "func") return false;
      if (f.ret.kind === "func") return true;
      if (f.ret.kind === "union") {
        return (L.unions.get(f.ret.unionId)?.arms ?? []).some((a) => a.kind === "func");
      }
      return false;
    };
    if (t.kind === "func") return fnReturnsFn(t);
    if (t.kind === "union") return (L.unions.get(t.unionId)?.arms ?? []).some((a) => fnReturnsFn(a));
    return false;
  }

/** The builtin Error hierarchy (Error + TypeError/RangeError/SyntaxError)
   * as eagerly-registered ClassInfos: mapType names them the moment a lib
   * Error type appears, so the infos must exist before any lowering. They
   * are runtime-provided — no decl, no lowerable bodies; `new`/super()/
   * toString reach them through dedicated error.* libCall lowerings, and
   * user classes extend them like any base (the emitted subclass struct
   * embeds ScrError's prefix). */
  export function registerBuiltinErrorClasses(L: Lowerer): void {
    const loc = { file: "<builtin>", start: 0, end: 0 };
    for (const [irName, rec] of RUNTIME_ERROR_CLASSES) {
      const base = rec.base ? (L.classes.get(rec.base) ?? null) : null;
      const info: ClassInfo = {
        def: {
          name: irName,
          runtime: true,
          ...(rec.base ? { base: rec.base } : {}),
          // Layout only — `%code` is ScrError's third slot (NULL = absent;
          // fs/exec throw sites stamp it): subclass structs embed it in
          // their prefix, and teardown releases it NULL-guarded like any
          // string field. The '%' name keeps it out of user reach (a
          // subclass declaring its own `code` field lays out AFTER it,
          // never colliding), and it is NOT in the fields map below: the
          // READ has its own `string | undefined` lowering (error.code),
          // never a plain-string field access.
          fields: [
            { name: "name", type: STRING },
            { name: "message", type: STRING },
            { name: "%code", type: STRING },
            // `%stack` is ScrError's FOURTH slot and the same kind of
            // layout-only field as `%code`: the `.stack` MEMO, NULL until
            // the first read. It is not in the fields map either -- the
            // read has its own lowering (error.stack) and the write keeps
            // its fence. It exists because V8 formats the stack header
            // once, at first read, while `name` and `message` ARE writable
            // from compiled code, so without somewhere to hold the first
            // answer the second read diverges from node.
            { name: "%stack", type: STRING },
            // `%props` is the FIFTH slot: the own-expando bag (a dyn
            // object, NULL until the first `err.x = v` write) the error.prop*
            // libCalls reach. Layout-only like the two above; its DYN type
            // makes the emitted subclass teardown release it NULL-guarded.
            { name: "%props", type: DYN },
            // `%ownName` / `%ownMessage` are the sixth and seventh slots: the facts "the program assigned `name`" and "a
            // message was provided or assigned" -- an own property in Node whatever its value, which no value test can say.
            { name: "%ownName", type: BOOL },
            { name: "%ownMessage", type: BOOL },
            // `%nameAt` / `%codeAt` / `%msgAt` are the eighth to tenth: where `name`, `code` and an assigned `message` were created
            // among the own enumerable keys (the runtime's own bytes; the emitted code never reads them, they only hold the layout).
            // (16-bit each, so two one-byte slots apiece)
            { name: "%nameAt0", type: BOOL },
            { name: "%nameAt1", type: BOOL },
            { name: "%codeAt0", type: BOOL },
            { name: "%codeAt1", type: BOOL },
            { name: "%msgAt0", type: BOOL },
            { name: "%msgAt1", type: BOOL },
          ],
          loc,
        },
        fields: new Map([
          ["name", STRING],
          ["message", STRING],
        ]),
        fieldOrder: [],
        // Only the root declares toString — subclasses (builtin and user)
        // reach it through the base-chain walk, so its declarer is always
        // %Error and calls lower to the one runtime implementation.
        methods: rec.base === null
          ? new Map([["toString", { params: [], ret: STRING }]])
          : new Map(),
        decl: null,
        builtinError: true,
        ctor: null,
        // Display shape of `new Error(message?)`. Construction and super()
        // never complete against this — errorMessageArg owns those (the
        // runtime ABI is one plain string; "" when omitted, like Node).
        ctorParams: [{ type: STRING, mode: "omittable" }],
        base,
        subclasses: [],
        throwingSetters: [],
        staticFields: [],
      };
      if (base) base.subclasses.push(info);
      L.classes.set(irName, info);
    }
  }

/** The runtime-provided node:events EventEmitter as an eagerly-registered
   * ClassInfo (the error-hierarchy story): mapType names `%EventEmitter`
   * the moment an emitter type appears, so the info must exist before any
   * lowering. No decl, no lowerable bodies — `new`/super() reach it
   * through emitter.* libCalls, the method surface lowers through
   * lower-emitter.ts, and user classes extend it like any base (the
   * emitted subclass struct embeds ScrEmitter's registry/name prefix —
   * carried by the BACKEND, not by IR fields, so the fields list stays
   * empty and subclass field layout starts right after the prefix). */
  export function registerBuiltinEmitterClass(L: Lowerer): void {
    const loc = { file: "<builtin>", start: 0, end: 0 };
    const info: ClassInfo = {
      def: { name: RUNTIME_EMITTER_CLASS, runtime: true, fields: [], loc },
      fields: new Map(),
      fieldOrder: [],
      methods: new Map(),
      decl: null,
      builtinEmitter: true,
      ctor: null,
      // `new EventEmitter()` — zero-argument (the options bag fences at
      // construction sites; the checker may admit it via @types/node).
      ctorParams: [],
      base: null,
      subclasses: [],
      throwingSetters: [],
      staticFields: [],
    };
    L.classes.set(RUNTIME_EMITTER_CLASS, info);
  }

/** The runtime-provided node:stream classes as eagerly-registered
   * ClassInfos (the emitter story): mapType names `%Readable` et al the
   * moment a stream type appears, so the infos must exist before any
   * lowering. Each roots at the emitter through its base chain, so the
   * EventEmitter method surface, upcasts, and instanceof intervals apply
   * unchanged; the stream method/property surface lowers through
   * lower-stream.ts. No decl, no lowerable bodies, empty field lists —
   * every instance is runtime-allocated (user `extends` is fenced). */
  export function registerBuiltinStreamClasses(L: Lowerer): void {
    const loc = { file: "<builtin>", start: 0, end: 0 };
    for (const [irName, rec] of RUNTIME_STREAM_CLASSES) {
      const base = L.classes.get(rec.base) ?? null;
      const info: ClassInfo = {
        def: { name: irName, runtime: true, base: rec.base, fields: [], loc },
        fields: new Map(),
        fieldOrder: [],
        methods: new Map(),
        decl: null,
        builtinStream: rec.sides,
        ctor: null,
        // `new Readable(opts?)` — the options bag is parsed structurally
        // by the stream spoke (lowerNew never completes against this).
        ctorParams: [],
        base,
        subclasses: [],
        throwingSetters: [],
        staticFields: [],
      };
      if (base) base.subclasses.push(info);
      L.classes.set(irName, info);
    }
  }

/** The stream ClassInfo a VALUE symbol refers to (`new Readable(...)`,
   * `x instanceof Writable`) — any import spelling resolves to the
   * ambient class. Provenance is runtimeStreamClassOf, the SAME test the
   * type mapping uses (this used to carry its own copy, and the copies
   * drifted). */
  export function builtinStreamInfoOf(L: Lowerer, symbol: ts.Symbol | null | undefined): ClassInfo | null {
    if (!symbol) return null;
    if (!L.isStdlibSymbol(symbol)) {
      // A const ALIAS of a namespace member (`const Writable =
      // stream.Writable` — the two-step spelling; the one-step
      // require('stream').Writable rides the same walk): follow the
      // member to the stdlib class symbol. The declaration itself is
      // alias plumbing (streamClassAliasDecl — both declaration walks
      // skip it).
      const decl = L.checker.valueDeclarationOf(symbol);
      if (
        decl && ts.isVariableDeclaration(decl) &&
        (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
        decl.initializer !== undefined &&
        ts.isPropertyAccessExpression(decl.initializer) &&
        !decl.initializer.questionDotToken &&
        L.builtinNamespaceModuleOf(decl.initializer.expression) === "stream"
      ) {
        const mSym = L.checker.getSymbolAtLocation(decl.initializer.name);
        const target = mSym && mSym.flags & ts.SymbolFlags.Alias ? L.checker.getAliasedSymbol(mSym) : mSym;
        if (target && target !== symbol) return builtinStreamInfoOf(L, target);
      }
      return null;
    }
    const irName = runtimeStreamClassOf(
      L.checker.declarationsOf(symbol),
      symbol.name,
      (sf) => L.isStdlibFile(sf),
    );
    return irName ? (L.classes.get(irName) ?? null) : null;
  }

/** Does the constructor READ `this.<name>` at a source position before
   * `declStart`, the assignment that declares the field? Lexical and
   * constructor-local by design: a read from a method the constructor
   * calls, or from a base constructor's virtual dispatch through
   * `super()`, is not decidable here and keeps today's behaviour. The LHS
   * of a plain `=` is a write, not a read; `this.x += 1` is both, and
   * counts. */
  function ctorReadsBeforeDeclaration(body: ts.Block, name: string, declStart: number): boolean {
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      // A closure written above the declaration runs LATER (a callback the
      // constructor stores, ws's `this[kDone] = () => { this.pending--; ... }`
      // before `this.pending = 0`): its reads are not reads at this position.
      // One invoked in place is, and keeps counting.
      if (
        (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
        !(n.parent !== undefined && (ts.isCallExpression(n.parent) || ts.isParenthesizedExpression(n.parent)))
      ) {
        return;
      }
      if (
        ts.isPropertyAccessExpression(n) &&
        n.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(n.name) &&
        n.name.text === name &&
        n.getStart() < declStart
      ) {
        const parent = n.parent as ts.Node | undefined;
        const isWriteTarget =
          parent !== undefined &&
          ts.isBinaryExpression(parent) &&
          parent.left === n &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        if (!isWriteTarget) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(body, visit);
    return found;
  }

/** Can a CHECKED-DYNAMIC box stand in for this inference without
   * inventing an answer? The dyn tree's native shapes are the primitives,
   * plain objects and real arrays: keyed reads and writes on them do what
   * JS does. It has NO method table for built-in class instances — a Map
   * in a dyn box answers `m.set is not a function` (measured, on
   * `this.m = new Map()`), which is a wrong answer standing where a
   * refusal belonged. So the box stands in for `any`/`unknown`, the
   * primitives and units, arrays, and plain ANONYMOUS object shapes with
   * no call or construct signatures — RECURSIVELY, because a Map nested
   * inside a plain object is the same wrong answer one level down — and
   * for nothing else. A cyclic shape is admitted at the back-edge (the
   * arms that close the cycle were judged on the way in) and the depth cap
   * makes a pathological nesting a refusal, never a hang. */
  function dynBoxIsFaithful(L: Lowerer, t: ts.Type, seen = new Set<ts.Type>(), depth = 0): boolean {
    if (depth > 6) return false;
    const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
    return arms.every((a) => {
      if (seen.has(a)) return true;
      seen.add(a);
      if ((a.flags & DYN_FAITHFUL_PRIMITIVES) !== 0) return true;
      // `Map<any, any>` / `Set<any>`: the type JavaScript gives `new Map()` /
      // `new Set()`, which lowers to a dyn-flavored container (dynMapNew)
      // that HAS its method table, so the box loses nothing.
      if (isAnyDynContainer(L, a)) return true;
      if ((a.flags & ts.TypeFlags.Object) === 0) return false;
      if (L.checker.isArrayType(a)) {
        const elem = L.checker.getTypeArguments(a as ts.TypeReference)[0];
        return elem === undefined || dynBoxIsFaithful(L, elem, seen, depth + 1);
      }
      const objectFlags = (a as ts.ObjectType).objectFlags;
      if ((objectFlags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.ObjectLiteral)) === 0) return false;
      if (L.checker.getCallSignatures(a).length > 0) return false;
      if (L.checker.getConstructSignatures(a).length > 0) return false;
      return L.checker
        .getPropertiesOfType(a)
        .every((m) => dynBoxIsFaithful(L, L.checker.getTypeOfSymbol(m), seen, depth + 1));
    });
  }

  /** IS THIS THE DEFERRED-CALLBACK FIELD? — a field whose whole inference is
   * "a callback, or not written yet": every arm is either a PURE
   * single-call-signature function type (dynFallbackType's own gate — no
   * properties, no construct signatures, no type parameters, no rest or
   * `arguments` params) or a unit meaning absent (undefined/null/never).
   * At least one arm must be a function, so this never widens a
   * plain-unit inference that has its own answer.
   *
   * `this.resolve = resolve` inside a `new Promise(...)` executor is the
   * shape, in both spellings the checker produces for it: bare
   * `(value: any) => void` when the write is lexically inside the
   * constructor, and `((value: any) => void) | undefined` when the write
   * sits in a method the constructor calls (ioredis's `initPromise`,
   * which is how `built/Command.js:303` actually reads). The two spell
   * one construct and had to answer alike; keying on the bare form alone
   * admitted the reduction and still refused the real package.
   *
   * The arms are asked ONE BY ONE and unions are never passed whole to
   * dynFallbackType, because that function answers a blanket `dyn` for
   * every union it does not recognize — a `Map<any, any> | undefined`
   * field included. Routing that to a dyn box is the regression this
   * file's history records twice (`m.set is not a function` where Node
   * answers a value), and asking per arm is what keeps this rule from
   * being that change wearing a narrower name. */
/** Is this write LEXICALLY inside a CALLBACK rather than in the
   * constructor's or a method's own body? Walks out of the assignment until
   * it meets either a function that could be the callback, or the member
   * that contains it.
   *
   * The distinction decides which remedy the fence below can honestly name,
   * and both arms were compiled and run before being written into a
   * message. A value produced INSIDE a callback is usually made out of the
   * callback's own parameters (`this.resolve = resolve`), so "move the
   * assignment to the top of the constructor" names something no reader can
   * do — the parameter does not exist there. Every other position really
   * can be moved, and moving it really does compile: a generator-valued
   * field assigned in a method refuses here and runs byte-exact once the
   * assignment sits at the constructor's top level. */
  function assignedInsideCallback(site: ts.Node): boolean {
    for (let n: ts.Node | undefined = site.parent; n !== undefined; n = n.parent) {
      if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) return true;
      if (
        ts.isConstructorDeclaration(n) || ts.isMethodDeclaration(n) ||
        ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) ||
        ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isSourceFile(n)
      ) {
        return false;
      }
    }
    return false;
  }

  /** True when some function arm of `t` has a parameter with no annotation
   * in authored JS (the shape types.ts maps to a checked-dynamic slot). */
  function callbackHasUntypedJsParam(L: Lowerer, t: ts.Type): boolean {
    const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
    for (const a of arms) {
      for (const sig of L.checker.getCallSignatures(a)) {
        for (const prm of sig.getParameters()) {
          const d = L.checker.valueDeclarationOf(prm);
          if (d !== undefined && ts.isParameter(d) && d.type === undefined && isJsSourceFile(d.getSourceFile())) return true;
        }
      }
    }
    return false;
  }

  function isDeferredCallbackField(L: Lowerer, site: ts.Node, t: ts.Type): boolean {
    const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
    let sawFn = false;
    for (const a of arms) {
      if ((a.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never)) !== 0) continue;
      if (dynFallbackType(L, site, a)?.kind !== "func") return false;
      sawFn = true;
    }
    return sawFn;
  }

/** The flag set dynBoxIsFaithful admits outright: everything whose whole
   * runtime representation already IS a dyn payload. */
  const DYN_FAITHFUL_PRIMITIVES =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Never |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike;

/** The undefined-armed union of a JS class property's inferred type — the
   * honest slot for a field first assigned outside the constructor's top
   * level (undefined until the write runs, Node-exact). Null when the
   * inference is unmappable or an arm-less kind that cannot join a union
   * (genResultRecord's list).
   *
   * A CHECKED-DYNAMIC inference is NOT one of those: `dyn` already carries
   * undefined as a value, and both backends' undefined-field initializers
   * already store `scr_dyn_undefined()` into a dyn field (the
   * `class C { u?: unknown; n: number }` case they were written for), so a
   * dyn slot IS the undefined-armed representation — no union needed. The
   * old blanket exclusion is what fenced the commonest JS shape there is:
   * a field assigned from an UNTYPED parameter outside the constructor's
   * top level (`this._connectionCallback = callback` — pg's terminal
   * blocker), where the property's inferred type is implicit `any`. The
   * constructor's own top-level scan has declared such fields dyn all
   * along; the two scans now agree.
   *
   * What does NOT get this treatment: every OTHER unmappable inference.
   * Routing all of them through dynFallbackType was measured and REVERTED
   * — `if (f) this.m = new Map()` types the property `Map<any, any>`,
   * which maps to nothing, and the dyn slot then answered
   * "y.m.set is not a function" at run time: a loud refusal replaced by a
   * wrong answer, which is the one trade this project never makes. Only
   * `any` itself, whose whole representation IS the checked-dynamic box,
   * takes the fallback, plus the plain shapes dynBoxIsFaithful admits. */
  function undefArmedFieldType(L: Lowerer, p: ts.Symbol, site: ts.Node): IrType | null {
    const t = L.checker.getTypeOfSymbol(p);
    const mapped = L.mapTypeOf(t);
    // The checked-dynamic fallback, for the inferences a dyn box
    // represents FAITHFULLY (dynBoxIsFaithful). Implicit `any` — the
    // untyped-parameter shape — is the arm that fires on real packages.
    if (mapped === null && dynBoxIsFaithful(L, t)) return DYN;
    // THE DEFERRED-CALLBACK FIELD: a field whose inference is a PURE
    // single-call-signature function type — `this.resolve = resolve`
    // inside a `new Promise(...)` executor (ioredis's
    // `built/Command.js:303`, and every deferred/latch/settler shape
    // after it).
    //
    // This is the one shape whose fence had no followable remedy. The
    // message below says "assign it unconditionally at the top of the
    // constructor"; the value here IS the executor's own parameter, which
    // does not exist at the top of the constructor, so the line cannot be
    // moved. Measured, the nearest followable spellings each stop
    // somewhere else: a bare `this.resolve = undefined` placeholder makes
    // the slot a checked-dynamic one through the TOP-LEVEL scan and then
    // refuses the CALL, and only a JSDoc `@type` on the placeholder
    // reached a binary. A diagnostic whose advice cannot be followed is
    // worse than the refusal it replaces.
    //
    // The representation is the checked-dynamic box, not an
    // undefined-armed func union, and that is load-bearing: the box
    // ALREADY carries undefined as a value, so a read before the write
    // answers `undefined` exactly like Node (p02's `before: undefined`),
    // and `dynCall` — the same boundary an implicit-any JS callee uses —
    // validates the callee and throws Node's catchable
    // "<name> is not a function" when the write never ran. The armed-union
    // spelling was built first and refused every call site instead.
    //
    // dynBoxIsFaithful above deliberately answers false for call
    // signatures, and that stays right for OBJECT shapes that are also
    // callable (the chalk hybrid, which has no representation). A pure
    // function type is not one of those: `dynConvertible` boxes it as the
    // checked-dynamic tree's callable kind with identity preserved.
    // Anything isDeferredCallbackField does not admit — a Map, a Set, a
    // Date, an overloaded, generic, or rest-parameter signature, a union
    // carrying any arm that is neither a callback nor absent — falls
    // through unchanged to the fences below, so the method-table refusal
    // beneath this one keeps every site it had.
    if (mapped === null && isDeferredCallbackField(L, site, t)) return DYN;
    // The same field when its callback has an UNTYPED JS parameter: that
    // function type maps (an untyped parameter is a checked-dynamic slot),
    // so `mapped` is a func or an undefined-armed func union rather than
    // null. The union has no call form (`on.cb(1)` over `fn | undefined`),
    // while the box answers undefined before the write and dynCall's
    // catchable TypeError when the write never ran, exactly as above.
    if (mapped !== null && isDeferredCallbackField(L, site, t) && callbackHasUntypedJsParam(L, t)) return DYN;
    if (!mapped || mapped.kind === "void") return null;
    if (mapped.kind === "dyn") return mapped;
    const byKey = new Map<string, IrType>();
    const arms = mapped.kind === "union" ? (L.unions.get(mapped.unionId)?.arms ?? []) : [mapped];
    for (const a of arms) {
      if (a.kind === "map" || a.kind === "regex" || a.kind === "jsval" || a.kind === "generator") {
        return null;
      }
      byKey.set(typeKey(a), a);
    }
    byKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
    const sorted = [...byKey.values()].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    return { kind: "union", unionId: L.unions.intern(sorted) };
  }

/** Builtins whose whole value IS a method table the checked-dynamic tree
   * does not carry. A dyn box holds JSON-shaped data plus functions,
   * promises and handles; it has no `set`, no `add`, no `getTime`, no
   * `test`. Boxing one of these answers `m.set is not a function` where
   * Node answers a value — measured, on `this.m = new Map()` at a
   * constructor's top level. */
  const DYN_LOSES_METHODS: ReadonlySet<string> = new Set([
    "Map", "ReadonlyMap", "Set", "ReadonlySet", "WeakMap", "WeakSet", "WeakRef",
    "Date", "RegExp",
  ]);

/** Would a checked-dynamic box LOSE this inference's method table?
   * The narrow, name-and-provenance-checked complement of the fallback:
   * only a reference to one of the stdlib's method-table builtins counts,
   * so plain object shapes — including ones whose members are functions,
   * which a dyn box does carry — keep the fallback they have always had.
   *
   * Deliberately NOT `dynBoxIsFaithful`, the method scan's whitelist.
   * That predicate excludes anonymous shapes with call signatures, and
   * routing the CONSTRUCTOR scan through it refused
   * `mysql2/lib/base/connection.js:83` — an LRU record whose members are
   * methods — which poisoned BaseConnection and took mysql2's whole
   * `extends` chain down with it. A driver that reaches a native binary
   * today must keep reaching one; the wrong answer being closed here is
   * the method table, and only the method table.
   *
   * A union is checked ARM BY ARM: one Map arm is enough, and it is the
   * same wrong answer whichever arm the value takes. */
  function dynBoxLosesMethodTable(L: Lowerer, t: ts.Type, site?: ts.Node): boolean {
    const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
    return arms.some((a) => {
      // A dyn-flavored Map/Set (dynMapNew) carries its own method table --
      // in a JAVASCRIPT source, the only place `new Map()` lowers to one.
      if ((site === undefined || isJsSourceFile(site.getSourceFile())) && isAnyDynContainer(L, a)) return false;
      const sym = a.getSymbol();
      if (sym === undefined || !DYN_LOSES_METHODS.has(sym.name)) return false;
      // A user's own `class Map` is not this: only the standard library's
      // declaration of the name counts, exactly as the container
      // diagnostics decide it.
      return L.checker
        .declarationsOf(sym)
        .some((d) =>
          (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
          L.isStdlibFile(d.getSourceFile()),
        );
    });
  }

/** The members a Map/Set binding may be used through and still be a
   * container this pass can type. Anything NOT here — including a bare
   * reference that hands the value to someone else — ends the inference,
   * because a value that escapes can be written through a name this scan
   * never sees. */
  const MAP_USE_MEMBERS: ReadonlySet<string> = new Set([
    "set", "get", "has", "delete", "clear", "size", "forEach", "keys", "values", "entries",
  ]);
  const SET_USE_MEMBERS: ReadonlySet<string> = new Set([
    "add", "has", "delete", "clear", "size", "forEach", "keys", "values", "entries",
  ]);
  /** The members whose FIRST argument is a key (Map) or an element (Set). */
  const KEYED_MEMBERS: ReadonlySet<string> = new Set(["set", "get", "has", "delete", "add"]);

/** The syntactic half of inferContainerTypeFromUses: every use of the container's binding in the program, as the key and value argument nodes of its
   * member calls, or null when the value escapes or is never written. It reads the AST and the checker's symbol answers and nothing of the
   * Lowerer's state, so for one program (one `moduleOrder`, whose nodes and symbols are fixed) the answer is fixed: it is kept per `new` expression.
   * Without the memo every `m.set(...)` site that asks (markProxyBindings asks once per site of a dyn-flavored container, the lowering asks again
   * per pass) walked EVERY module of the program and queried the checker about every identifier in it. The types of the arguments, which do depend on
   * the Lowerer's registries, are mapped by the caller on every ask. */
  const containerUseScans = new WeakMap<ts.Node, { order: readonly ts.SourceFile[]; flavor: "map" | "set"; scan: { keyArgs: ts.Expression[]; valArgs: ts.Expression[] } | null }>();
  function containerUseScan(
    L: Lowerer,
    expr: ts.NewExpression,
    decl: ts.VariableDeclaration,
    sym: ts.Symbol,
    flavor: "map" | "set",
  ): { keyArgs: ts.Expression[]; valArgs: ts.Expression[] } | null {
    const hit = containerUseScans.get(expr);
    if (hit !== undefined && hit.order === L.moduleOrder && hit.flavor === flavor) return hit.scan;
    const members = flavor === "map" ? MAP_USE_MEMBERS : SET_USE_MEMBERS;
    const writer = flavor === "map" ? "set" : "add";
    const keyArgs: ts.Expression[] = [];
    const valArgs: ts.Expression[] = [];
    let writes = 0;
    let escaped = false;

    // Only an identifier spelled like the binding can resolve to its symbol, so the program's per-file text index (identifierIndexOf, built once
    // per file and shared with the activation scans) names the candidates and the checker is asked about those alone. The walk this replaced
    // asked about EVERY identifier of EVERY module, once per container: containers x program size symbol queries and AST steps (4% of the
    // CPU of a folded mysql2 build). The members found are the same set; their order cannot change an answer (escaped and writes are
    // order-free, and oneOf below returns null on any null or unequal type whatever the order).
    const name = (decl.name as ts.Identifier).text;
    const use = (node: ts.Identifier): void => {
      if (escaped) return;
      if (node !== decl.name && L.checker.getSymbolAtLocation(node) === sym) {
        const p = node.parent;
        // `for (const [k, v] of m)` — iteration over the container is a
        // read of the container, not a handing-out of it.
        if (ts.isForOfStatement(p) && p.expression === node) return;
        if (ts.isTypeOfExpression(p)) return;
        if (!ts.isPropertyAccessExpression(p) || p.expression !== node) { escaped = true; return; }
        const mname = p.name.text;
        if (!members.has(mname)) { escaped = true; return; }
        const call = p.parent;
        const isCall = ts.isCallExpression(call) && call.expression === p;
        if (KEYED_MEMBERS.has(mname)) {
          if (!isCall) { escaped = true; return; }
          const a0 = call.arguments[0];
          if (a0 === undefined) { escaped = true; return; }
          keyArgs.push(a0);
          if (mname === writer) {
            writes++;
            if (flavor === "map") {
              const a1 = call.arguments[1];
              if (a1 === undefined) { escaped = true; return; }
              valArgs.push(a1);
            }
          }
        }
      }
    };
    for (const sf of L.moduleOrder) {
      for (const id of identifierIndexOf(sf).get(name) ?? []) {
        use(id);
        if (escaped) break;
      }
      if (escaped) break;
    }
    const scan = escaped || writes === 0 ? null : { keyArgs, valArgs };
    containerUseScans.set(expr, { order: L.moduleOrder, flavor, scan });
    return scan;
  }

/** JavaScript has no type-argument syntax, so `const m = new Map()` types
   * `Map<any, any>` however the program goes on to use it, and `any` is
   * not a supported map key — the container has no static home and the
   * value falls to the checked-dynamic escape hatch, which carries no
   * method table and answers V8's own `m.set is not a function` for a
   * method Node HAS.
   *
   * The PROGRAM says what the annotation would have said. This reads the
   * key and value types off the binding's OWN uses: a `const` local whose
   * every reference is a member operation on the container itself, with
   * one supported key type and one supported value type across every
   * `set`, is exactly the `Map<K, V>` a JSDoc `@type` would have written
   * — and that spelling already compiles (the contextual-type arm below
   * adopts it), so this pass reaches an existing representation rather
   * than inventing one.
   *
   * Every clause below is a REFUSAL to guess, and each has a wrong answer
   * behind it:
   *
   *  - `const` only. The adopt-the-initializer rule in lower-stmts.ts
   *    that carries this type onto the binding is `!isLet`; a `let` may
   *    be reassigned a different shape later, and the binding would keep
   *    a map type the second initializer never had.
   *  - the value must NOT ESCAPE. One bare reference — passed as an
   *    argument, returned, stored, compared — and some other name can
   *    write a key kind this scan never counted. Closure capture is fine
   *    and is the shape lru.min is written in: a nested function reading
   *    `keyMap.get(k)` is still a member operation on the container.
   *  - at least one `set`/`add`. With no write there is no evidence, and
   *    a program that only constructs the map is exactly what the escape
   *    hatch below exists to keep working.
   *  - one key type and one value type, both supported. Node's Map takes
   *    mixed kinds (`m.set(1, x); m.set("1", y)` is two entries); ScrMap
   *    fixes ONE key kind at construction, so a mixed-kind inference
   *    would answer `size` as 1 where Node says 2. Disagreement refuses
   *    and the value keeps the escape hatch it has today. */
  export function inferContainerTypeFromUses(
    L: Lowerer,
    expr: ts.NewExpression,
    flavor: "map" | "set",
  ): IrType | null {
    const decl = expr.parent;
    if (
      !ts.isVariableDeclaration(decl) || decl.initializer !== expr ||
      !ts.isIdentifier(decl.name) || decl.type !== undefined
    ) return null;
    if (!ts.isVariableDeclarationList(decl.parent)) return null;
    if ((decl.parent.flags & ts.NodeFlags.Const) === 0) return null;
    if (!isJsSourceFile(expr.getSourceFile())) return null;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) return null;

    const scan = containerUseScan(L, expr, decl, sym, flavor);
    if (scan === null) return null;
    const { keyArgs, valArgs } = scan;

    const oneOf = (nodes: readonly ts.Expression[]): IrType | null => {
      let acc: IrType | null = null;
      for (const a of nodes) {
        const t = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(a)));
        if (t === null) return null;
        if (acc === null) acc = t;
        else if (!typeEquals(acc, t)) return null;
      }
      return acc;
    };
    const key = oneOf(keyArgs);
    if (key === null) return null;
    // STRICTER than isSupportedMapKey/isSupportedSetElem on purpose. Those
    // admit records and class instances, keyed by REFERENCE identity, and
    // they are right to: an annotated `Map<Conn, T>` is a type the program
    // ASKED for, and reference identity is what JS gives it.
    //
    // An INFERRED key is a guess, and this one is measurably wrong. A
    // record is a VALUE here — a width coercion copies it — so the address
    // that goes into the map is not the address a later `get` presents,
    // and `m.set(k1, "a"); m.get(k1)` answered `undefined` where Node
    // answers `a`. Measured on corpus m32, which the base LOUDLY refused
    // and the first draft of this inference turned into
    // `undefined undefined undefined` AT EXIT 0 — a silent wrong answer
    // where there had been a crash, which is the trade this project never
    // makes, in the direction it least tolerates.
    //
    // f64 and string are the two ScrMap key kinds whose SameValueZero IS
    // value equality, so an inferred container over them cannot disagree
    // with Node about what is in it. Everything else keeps the named
    // refusal at the use site (untypedContainerUseFence) and the JSDoc
    // remedy, which can still spell the reference-keyed map by hand.
    if (key.kind !== "f64" && key.kind !== "string") return null;
    if (flavor === "set") return isSupportedSetElem(key) ? setOf(key) : null;
    if (!isSupportedMapKey(key)) return null;
    const value = oneOf(valArgs);
    if (value === null || !isSupportedMapValue(value)) return null;
    return mapOf(key, value);
  }

/** Does the undefined arm of a COLLECTED field's slot mean ABSENT and
   * nothing else? Only then may an enumeration surface read the arm as
   * "the property does not exist yet" — see ClassInfo.absentTrackedFields
   * for why this is a proof and not a guess.
   *
   * Three clauses, and each one excludes a slot where a live `undefined`
   * could be a VALUE the source stored:
   *
   *  - the armed slot must be a UNION. A dyn slot carries undefined as a
   *    kind, and `this.cb = cb` with an undefined argument writes exactly
   *    the kind the initializer wrote.
   *  - the property's OWN inferred type must map. An unmapped inference
   *    reached the dyn fallback, which is the clause above.
   *  - and it must not already carry undefined. A JS class property's type
   *    is inferred FROM its assignments, so an undefined arm in the
   *    checker's own answer says the source assigns undefined somewhere;
   *    the arm can no longer tell absence from that write. */
  function undefArmIsAbsenceOnly(L: Lowerer, p: ts.Symbol, armed: IrType, site: ts.Node): boolean {
    // Clause 3 first, because it is the one clause every arm needs: a name
    // some assignment ANYWHERE can store undefined into can never tell
    // absence from that write.
    const written = undefWrittenPropNames(L);
    if (written.has("*") || written.has(p.name)) return false;
    // THE DEFERRED-CALLBACK SLOT, and the one place a checked-dynamic field
    // may join this set. The exclusion above it is right about the
    // population it was written for — in an implicit-`any` field
    // (`this._connectionCallback = callback`) `undefined` is a dyn KIND
    // that an explicit `obj.connect(undefined)` writes just as the
    // initializer does, and nothing distinguishes them. A field whose whole
    // inference is a FUNCTION TYPE is not that field: every value the
    // checker admits in the slot is callable, so a dyn `undefined` there
    // cannot be a value the source stored — and the name scan above still
    // takes the name away the moment any assignment in the program proves
    // otherwise. Measured both ways: the never-written slot stops printing
    // (Node omits the key), and a program that really does write
    // `a.cb = undefined` keeps printing it.
    if (armed.kind === "dyn") {
      return isDeferredCallbackField(L, site, L.checker.getTypeOfSymbol(p));
    }
    if (armed.kind !== "union") return false;
    if (L.armTag(armed.unionId, UNDEFINED_T) < 0) return false;
    const pre = L.mapTypeOf(L.checker.getTypeOfSymbol(p));
    if (pre === null || pre.kind === "dyn" || pre.kind === "void") return false;
    return true;
  }

/** Every property NAME the program can assign an undefined value to, over
   * any receiver — the conservative disqualifier behind
   * ClassInfo.absentTrackedFields.
   *
   * The checker's own property type cannot answer this. For a JS field
   * assigned in a conditional position tsc ARMS the inference itself
   * (`if (f) this.b = 2` types `b` as `number | undefined`), so an
   * undefined arm there says "the write may not have run", which is the
   * very thing being represented, not "a write stores undefined". The
   * assignments are what distinguish the two, and the disqualifying one
   * need not be inside the class: `c.b = undefined` from outside is a
   * write tsc allows through the armed slot, and it MATCHES Node today
   * (`C { a: 1, b: undefined }`). Skipping the entry for that instance
   * would trade one wrong answer for another.
   *
   * By NAME, over the whole program, and counting `any`/`unknown` as
   * possibly-undefined: a name-keyed over-approximation costs some class
   * an entry it could have skipped, which is exactly today's behaviour,
   * while a receiver-precise one that misses a write is a wrong answer.
   * Walked once per lowering pass and cached. */
  const undefWrittenCache = new WeakMap<Lowerer, ReadonlySet<string>>();
  function undefWrittenPropNames(L: Lowerer): ReadonlySet<string> {
    const hit = undefWrittenCache.get(L);
    if (hit) return hit;
    const names = new Set<string>();
    const rhsMayBeUndefined = (rhs: ts.Expression): boolean => {
      const rhsT = L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(rhs));
      const mapped = L.mapTypeOf(rhsT);
      // An unmapped right-hand side is unknown to this scan and counts as
      // possibly-undefined — with ONE exception, and it is not a relaxation
      // of the over-approximation but a correction to it: a FUNCTION VALUE
      // is never `undefined`, whatever its signature does. Without this the
      // assignment that DECLARES a callback field disqualified its own
      // name (an implicit-any signature does not map), so no
      // deferred-callback slot could ever be absence-tracked and inspect
      // kept printing a key Node omits. Only the pure single-signature
      // shape counts; every other unmapped RHS still disqualifies.
      if (mapped === null) return dynFallbackType(L, rhs, rhsT)?.kind !== "func";
      if (mapped.kind === "dyn" || mapped.kind === "undefinedT" || mapped.kind === "void") return true;
      return mapped.kind === "union" && L.armTag(mapped.unionId, UNDEFINED_T) >= 0;
    };
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && ts.isPropertyAccessExpression(n.left) && ts.isIdentifier(n.left.name)) {
        const op = n.operatorToken.kind;
        // Every ASSIGNMENT spelling, not just `=`: `c.b ??= u` and
        // `c.b ||= u` store their right operand too.
        const isAssign =
          op === ts.SyntaxKind.EqualsToken ||
          op === ts.SyntaxKind.QuestionQuestionEqualsToken ||
          op === ts.SyntaxKind.BarBarEqualsToken ||
          op === ts.SyntaxKind.AmpersandAmpersandEqualsToken;
        // A prototype-data write (`C.prototype.name = undefined`) stores the
        // prototype's value, never an own property: it cannot make an own
        // field's undefined arm a stored value (lower-protodata.ts).
        if (isAssign && rhsMayBeUndefined(n.right) && !isClassPrototypeOf(L, n.left.expression)) names.add(n.left.name.text);
      }
      // A COMPUTED key names no member statically, so any such write is a
      // write to every name (`c[k] = undefined`).
      // A computed prototype-data write (`C.prototype[key] = undefined`) stores the prototype's value,
      // never an own property (the same rule as the named write above).
      if (
        ts.isBinaryExpression(n) && ts.isElementAccessExpression(n.left) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken && !isClassPrototypeOf(L, n.left.expression) &&
        !ts.isStringLiteralLike(n.left.argumentExpression) && rhsMayBeUndefined(n.right)
      ) {
        names.add("*");
      }
      if (
        ts.isBinaryExpression(n) && ts.isElementAccessExpression(n.left) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isStringLiteralLike(n.left.argumentExpression) && rhsMayBeUndefined(n.right)
      ) {
        names.add(n.left.argumentExpression.text);
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of L.moduleOrder) visit(sf);
    // `delete c.b` makes the property genuinely absent again, which the
    // arm cannot represent either way; it already refuses over a class
    // receiver, so nothing is recorded for it.
    const result: ReadonlySet<string> = names.has("*") ? new Set(["*"]) : names;
    undefWrittenCache.set(L, result);
    return result;
  }

/** The emitter ClassInfo a VALUE symbol refers to (`new EventEmitter`,
   * `extends EventEmitter`, `x instanceof EventEmitter`) — any import
   * spelling (named/default/namespace member, CJS require) resolves to
   * the ambient class. Provenance-checked like the error classes: only a
   * stdlib-file declaration inside the "events" ambient module counts. */
  export function builtinEmitterInfoOf(L: Lowerer, symbol: ts.Symbol | null | undefined): ClassInfo | null {
    if (!symbol) return null;
    if (!L.isStdlibSymbol(symbol)) {
      // A const ALIAS of the emitter class member (`const EventEmitter =
      // require('node:events').EventEmitter` — commander's spelling; the
      // two-step `const EE = events.EventEmitter` rides the same walk):
      // follow the member off the module namespace. The declaration
      // itself is alias plumbing (builtinMemberRequireDecl — both
      // declaration walks skip it).
      const decl = L.checker.valueDeclarationOf(symbol);
      if (
        decl !== undefined && ts.isVariableDeclaration(decl) &&
        (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
        decl.initializer !== undefined &&
        ts.isPropertyAccessExpression(decl.initializer) &&
        !decl.initializer.questionDotToken &&
        decl.initializer.name.text === "EventEmitter" &&
        L.builtinNamespaceModuleOf(decl.initializer.expression) === "events"
      ) {
        return L.classes.get(RUNTIME_EMITTER_CLASS) ?? null;
      }
      return null;
    }
    if (symbol.name !== "EventEmitter") return null;
    const declared = L.checker.declarationsOf(symbol).some((d) => {
      if (!ts.isClassDeclaration(d) && !ts.isInterfaceDeclaration(d)) return false;
      let node: ts.Node | undefined = d.parent;
      while (node) {
        if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
          return node.name.text === "events" || node.name.text === "node:events";
        }
        node = node.parent;
      }
      return false;
    });
    return declared ? (L.classes.get(RUNTIME_EMITTER_CLASS) ?? null) : null;
  }

/** The class of the Agent port that stands for http.Agent / https.Agent as a base. */
  function agentPortClass(L: Lowerer, name: "Agent" | "HttpsAgent", at: ts.Node): ClassInfo {
    const info = agentPortInfo(L, name);
    if (!info) L.unsupported("SC1090", at, "extending http.Agent (the base class has no lowering)");
    return info!;
  }

/** The builtin error ClassInfo a VALUE symbol refers to (`new Error`,
   * `extends TypeError`, `x instanceof RangeError`), or null. Provenance-
   * checked: only the standard library's declarations count — a user's own
   * `class Error` resolves through classBySymbol instead. */
  export function builtinErrorInfoOf(L: Lowerer, symbol: ts.Symbol | null | undefined): ClassInfo | null {
    if (!symbol || !L.isStdlibSymbol(symbol)) return null;
    for (const [irName, rec] of RUNTIME_ERROR_CLASSES) {
      if (rec.lib === symbol.name) return L.classes.get(irName) ?? null;
    }
    return null;
  }

/** The instance-method surface the runtime EventEmitter owns — subclass
 * members with these names are fenced (collectClassShapeInner) and calls
 * to them on emitter-rooted receivers lower through lower-emitter.ts. */
export const EMITTER_API_MEMBERS: ReadonlySet<string> = new Set([
  "on", "addListener", "once", "prependListener", "prependOnceListener",
  "off", "removeListener", "removeAllListeners", "emit", "listenerCount",
  "listeners", "rawListeners", "eventNames", "setMaxListeners", "getMaxListeners",
]);

/** The decorators of a class-like or member node (they live in
   * `modifiers` since TS 4.8). */
  export function decoratorNodesOf(n: ts.Node): ts.Decorator[] {
    return (((n as { modifiers?: readonly ts.Node[] }).modifiers ?? []) as ts.Node[]).filter(
      (m): m is ts.Decorator => m.kind === ts.SyntaxKind.Decorator,
    );
  }

/** The AMBIENT name a decorator expression's evaluation throws on, or
   * null. Node erases ambient declarations (`declare let dec: any`,
   * `declare const instance: T`, `declare function dec<T>(t: T): T`), so
   * reading the name is a ReferenceError. Factory spellings ride along —
   * `@dec(...)` evaluates the CALLEE before any argument — and property
   * chains throw at their ROOT (`@instance.decorate` reads `instance`
   * first). */
  export function ambientDecoratorThrowNameOf(L: Lowerer, dExpr: ts.Expression): string | null {
    let e: ts.Expression = dExpr;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const target = ts.isCallExpression(e) ? e.expression : e;
    const root = ambientUndefVarRootOf(L, target);
    if (root) return root.text;
    let callee: ts.Expression = target;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (ts.isIdentifier(callee) && ambientUndefinedFnSymbolOf(L, callee) !== null) return callee.text;
    return null;
  }

/** The AMBIENT name an `extends` clause reads, or null: the heritage
   * expression is a bare identifier naming a top-level `declare class`
   * NOTHING defines. Node erases the declaration, so evaluating the
   * heritage clause — which happens when the CLASS STATEMENT evaluates,
   * before any member — throws `ReferenceError: <name> is not defined`.
   *
   * WHY IT EXISTS: the ambient class is still COLLECTED like a program
   * class (ambientUndefinedClassSymbolOf answers at the `new` site, not
   * at collection), so `L.classBySymbol.get(sym)` FOUND it here and the
   * derived class inherited a fabricated base. `declare class Base {...}`
   * followed by `class D extends Base {}` therefore compiled, ran every
   * statement after the class — static field initializers included, whose
   * side effects Node never performs — and constructed instances reading
   * their fields back out of `calloc`. A SILENT wrong answer, exit 0,
   * where Node exits 1 having printed nothing past the class statement.
   *
   * Deliberately narrow, matching the `new` arm's predicate exactly: only
   * a `declare class` whose parent is the SOURCE FILE, never a .d.ts,
   * never a stdlib symbol, never a class merged with an implementation.
   * The `declare const B: { new(): T }` and `declare function` spellings
   * of a base are NOT accepted here: they never resolved to a ClassInfo,
   * so they already answer with the loud
   * `extending classes not declared in the program` refusal — a refusal
   * standing where a correct answer is available is a separate row, not a
   * wrong answer, and widening it is not what this fix is for. */
  export function ambientHeritageThrowNameOf(L: Lowerer, hExpr: ts.Expression): string | null {
    let e: ts.Expression = hExpr;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isIdentifier(e)) return null;
    return ambientUndefinedClassSymbolOf(L, e) !== null ? e.text : null;
  }

/** The guaranteed DEFINITION throw of a class, or null. Walks the class
   * definition's evaluation-order items — class decorators (source
   * order), the heritage expression, then per member in body order its
   * decorators and computed key (the verified TC39/tsc-downlevel order)
   * — and answers the first item that provably throws Node's
   * ReferenceError: an AMBIENT decorator name, or an `extends` clause
   * naming an ambient `declare class` nothing defines. Every item BEFORE
   * it must be provably effect-free and non-throwing: bare identifier
   * decorators over defined values (a pure read), an absent / `null` /
   * bare-identifier heritage, literal or bare-identifier computed keys.
   * Anything richer (factory calls over defined values, property-access
   * reads, computed-key calls) stops the proof — the named fences answer
   * instead.
   *
   * The heritage step answers BOTH ways for a reason: a bare-identifier
   * base over a defined value is effect-free and the walk continues past
   * it to the member decorators, exactly as before; a bare-identifier
   * base over an ambient-undefined class IS the throw. */
  export function guaranteedDefinitionThrow(L: Lowerer, decl: ts.ClassLikeDeclaration,): { name: string; node: ts.Decorator | ts.ExpressionWithTypeArguments } | null {
    const stripParens = (e: ts.Expression): ts.Expression => {
      let x = e;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      return x;
    };
    const decoratorVerdict = (d: ts.Decorator): { name: string; node: ts.Decorator } | "effectFree" | "opaque" => {
      const name = ambientDecoratorThrowNameOf(L, d.expression);
      if (name !== null) return { name, node: d };
      const e = stripParens(d.expression);
      // A bare identifier over a DEFINED value: a pure read.
      if (ts.isIdentifier(e)) return "effectFree";
      return "opaque";
    };
    for (const d of decoratorNodesOf(decl)) {
      const v = decoratorVerdict(d);
      if (v === "opaque") return null;
      if (v !== "effectFree") return v;
    }
    const heritage = decl.heritageClauses
      ?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types[0];
    if (heritage) {
      const h = stripParens(heritage.expression);
      const ambientBase = ambientHeritageThrowNameOf(L, h);
      if (ambientBase !== null) return { name: ambientBase, node: heritage };
      if (h.kind !== ts.SyntaxKind.NullKeyword && !ts.isIdentifier(h)) return null;
    }
    for (const member of decl.members) {
      for (const d of decoratorNodesOf(member)) {
        const v = decoratorVerdict(d);
        if (v === "opaque") return null;
        if (v !== "effectFree") return v;
      }
      const name = (member as { name?: ts.PropertyName }).name;
      if (name && ts.isComputedPropertyName(name)) {
        const k = stripParens(name.expression);
        const literalKey =
          ts.isStringLiteralLike(k) || ts.isNumericLiteral(k) || ts.isIdentifier(k);
        if (!literalKey) return null;
      }
    }
    return null;
  }

export function collectClassShape(L: Lowerer, decl: ts.ClassDeclaration): void {
    const symbol = L.collectDeferring(
      () => declSymbolOf(L, decl),
      () => L.collectClassShapeInner(decl),
    );
    // Typed receivers and module retention know the class only by its
    // qualified IR name — index the deferral under it too.
    if (symbol) L.deferredClassByName.set(L.classNamer(decl), symbol);
    // A poisoned class containing a static BLOCK or a DECORATOR must report
    // EAGERLY: deferral's premise ("an unreached broken declaration costs
    // nothing") fails here — Node runs the block (and calls the decorator)
    // when the class statement evaluates, referenced or not, so silently
    // dropping the declaration would drop observable side effects (the
    // classStaticBlock13/28 miscompiles).
    const hasDeclTimeCode = (n: ts.Node): boolean =>
      ts.isClassStaticBlockDeclaration(n) ||
      ((n as { modifiers?: readonly ts.Node[] }).modifiers ?? []).some(
        (m) => m.kind === ts.SyntaxKind.Decorator,
      );
    if (symbol && (hasDeclTimeCode(decl) || decl.members.some(hasDeclTimeCode))) {
      const diags = L.deferredDiags.get(symbol);
      if (diags) {
        L.deferredDiags.delete(symbol);
        if (!L.alreadyFlushed.has(symbol)) {
          L.flushedSymbols.add(symbol);
          for (const d of diags) L.pushDiag(d);
        }
      }
    }
    // A poisoned BASE this class EXTENDS must report EAGERLY for the same
    // reason: the derived statement evaluates its heritage when module
    // init reaches it (these are top-level declarations), and the base's
    // fence is the COMPILER's, not Node's — Node defines the base fine and
    // runs on — so a deferred trap there is a manufactured divergence, not
    // the Node-parity deferral is licensed by (classFieldSuperAccessibleJs2:
    // the binary refused at `class D extends C` where Node prints five
    // lines). Leaf poisoned classes stay deferred — only the extends edge
    // reports. Resolution runs under the collect pass's guard (this is
    // collectProgram), so the lookup neither flushes nor fences.
    {
      const baseIdent = decl.heritageClauses
        ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
        ?.types.map((t) => t.expression)
        .filter(ts.isIdentifier)[0];
      const baseSym = baseIdent ? L.resolveValueSymbol(baseIdent) : null;
      const baseDiags = baseSym ? L.deferredDiags.get(baseSym) : undefined;
      if (baseSym && baseDiags) {
        L.deferredDiags.delete(baseSym);
        if (!L.alreadyFlushed.has(baseSym)) {
          L.flushedSymbols.add(baseSym);
          for (const d of baseDiags) L.pushDiag(d);
        }
      }
    }
  }

/** Does this GENERIC class declaration's `extends` clause mention one of
   * its OWN type parameters (`class Wrap<T> extends Box<T>`, `class C<T>
   * extends B<C<T>>`)? Such a family has no single base: `Wrap<number>`
   * extends `Box%0` and `Wrap<string>` extends `Box%1`, two unrelated
   * classes. The answer decides whether the family SPLITS — see
   * ClassInfo.genericSplitBase. Type parameters are matched by SYMBOL, so
   * an outer scope's `T` (a generic function's, an enclosing class's) does
   * not count: only this declaration's own parameters make the base vary
   * per instantiation of THIS family. */
  function extendsMentionsOwnTypeParams(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
    if (decl.typeParameters === undefined || decl.heritageClauses === undefined) return false;
    const tpSyms = new Set<ts.Symbol>();
    for (const tp of decl.typeParameters) {
      const s = L.checker.getSymbolAtLocation(tp.name);
      if (s) tpSyms.add(s);
    }
    if (tpSyms.size === 0) return false;
    for (const clause of decl.heritageClauses) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const t of clause.types) {
        let mentions = false;
        ts.walkPreorder(t, (n) => {
          const s = ts.isIdentifier(n) ? L.checker.getSymbolAtLocation(n) : undefined;
          if (s && tpSyms.has(s)) {
            mentions = true;
            return "stop";
          }
          return undefined;
        });
        if (mentions) return true;
      }
    }
    return false;
  }

/** JS `fn.length` of a function-like's parameters: those before the first default or rest (a `this` parameter is type space). */
function paramLength(params: readonly ts.ParameterDeclaration[]): number {
  let n = 0;
  for (const p of params) {
    if (ts.isIdentifier(p.name) && p.name.text === "this") continue;
    if (p.dotDotDotToken !== undefined || p.initializer !== undefined) break;
    n++;
  }
  return n;
}

/** `memberLengths` of a class: each instance method and accessor by its `methods` spelling (`m`, `get:x`, `set:x`). */
function memberLengthsOf(decl: ts.ClassLikeDeclaration): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of decl.members) {
    if ((ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0) continue;
    const mname = (m as unknown as { name?: ts.PropertyName }).name;
    if (mname === undefined || !(ts.isIdentifier(mname) || ts.isStringLiteral(mname))) continue;
    const nm = mname.text;
    if (ts.isMethodDeclaration(m)) out[nm] = paramLength(m.parameters);
    else if (ts.isGetAccessorDeclaration(m)) out[`get:${nm}`] = paramLength(m.parameters);
    else if (ts.isSetAccessorDeclaration(m)) out[`set:${nm}`] = paramLength(m.parameters);
  }
  return out;
}

export function collectClassShapeInner(L: Lowerer, decl: ts.ClassLikeDeclaration, jsNameOverride?: string,
    inst?: { family: ClassInfo; name: string; bindings: Map<ts.Symbol, IrType>; typeArgsText: string; ordinal: number; tsRef?: ts.Type; viewBase?: ClassInfo },
    /** MIXIN instantiation mode (lower-mixins.ts): the class inside a
     * mixin function, collected per call site — `base` is the ARGUMENT
     * class (the heritage clause names the mixin's parameter and is
     * resolved here, never through the loop below), `name` the
     * position-derived instance name. */
    mixin?: { base: ClassInfo; name: string; call: ts.CallExpression; bindings: Map<ts.Symbol, IrType>; context: string; ordinal: number },): void {
    {
      // Anonymous class EXPRESSIONS are ordinary (their .name follows
      // NamedEvaluation — jsNameOverride carries it). The one legal
      // nameless class DECLARATION is `export default class {}` — its
      // symbol is the module's default export (declSymbolOf) and it
      // registers under classNamer's "%anon" spelling (unique per file).
      if (!decl.name && ts.isClassDeclaration(decl) && declSymbolOf(L, decl) === undefined) {
        L.unsupported("SC1090", decl, "anonymous classes");
      }
      // Decorators are declaration-time CALLS (they run when the class
      // statement evaluates and may replace the declaration outright).
      // CLASS decorators lower statically (collected here, analyzed
      // post-collection, emitted in %init at the class statement's
      // position — see ClassDecorationInfo). A decoration that PROVABLY
      // throws before anything else evaluates (an ambient decorator name,
      // the corpus's dominant shape — class-level or MEMBER-level) makes
      // the whole declaration a shell whose %init is exactly the throw.
      // Remaining MEMBER decorators stay named fences — a method/field
      // replacement would have to rebind vtable slots and initializer
      // chains at declaration time, and the standard context object
      // (addInitializer, access) has no static story yet. Parameter
      // decorators are not valid ES decorators — the checker rejects
      // them first.
      const classDecoratorNodes: ts.Decorator[] = [];
      {
        classDecoratorNodes.push(...decoratorNodesOf(decl));
        const decoratedMembers = decl.members.filter((m) => decoratorNodesOf(m).length > 0);
        if (classDecoratorNodes.length > 0 || decoratedMembers.length > 0) {
          // Node itself cannot execute decorator syntax in a JavaScript
          // source (V8 has not shipped the proposal; the type-stripping
          // loaders leave `@dec` in place) — there is no runtime behavior
          // to be exact against.
          if (isJsSourceFile(decl.getSourceFile())) {
            L.unsupported(
              "SC1090",
              (classDecoratorNodes[0] ?? decoratorNodesOf(decoratedMembers[0]!)[0])!,
              "decorators in JavaScript sources (V8 has not shipped decorators — Node cannot execute this file)",
            );
          }
        }
        {
          // The guaranteed-throw SHELL: declarations only (expressions
          // lower their throw at the expression — lowerClassExpression),
          // never instantiations/mixins (they share a family declaration).
          //
          // NOT gated on the class carrying decorators. It once was, when
          // an ambient DECORATOR was the only item that could throw here;
          // an `extends` clause naming an ambient `declare class` throws
          // at the same point in the same evaluation order, on a class
          // with no decorator anywhere in it.
          if (
            inst === undefined && mixin === undefined &&
            ts.isClassDeclaration(decl) && decl.typeParameters === undefined
          ) {
            const thrown = guaranteedDefinitionThrow(L, decl);
            if (thrown) {
              const className = L.classNamer(decl);
              const info: ClassInfo = {
                def: {
                  name: className,
                  jsName: jsNameOverride ?? decl.name?.text ?? "",
                  fields: [],
                  loc: locOf(decl),
                },
                fields: new Map(),
                fieldOrder: [],
                methods: new Map(),
                decl,
                ctor: null,
                ctorParams: [],
                base: null,
                subclasses: [],
                throwingSetters: [],
                staticFields: [],
                decorationThrows: {
                  name: thrown.name,
                  via: ts.isDecorator(thrown.node) ? "decoration" : "extends clause",
                },
                // The existing ambientThrow emission (lowerClassDecoration)
                // owns the %init: earlier expressions are all pure reads,
                // so the throw is the first observable effect.
                classDecorators: {
                  nodes: [thrown.node],
                  shapes: [{ kind: "ambientThrow", name: thrown.name }],
                },
              };
              L.classes.set(className, info);
              const classSymbol = decl.name
                ? L.checker.getSymbolAtLocation(decl.name)
                : declSymbolOf(L, decl);
              if (classSymbol) L.classBySymbol.set(classSymbol, info);
              return;
            }
          }
        }
        if (classDecoratorNodes.length > 0 || decoratedMembers.length > 0) {
          for (const member of decoratedMembers) {
            const dec = decoratorNodesOf(member)[0]!;
            const kind = ts.isMethodDeclaration(member)
              ? "method decorators"
              : ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)
                ? "accessor decorators"
                : ts.isPropertyDeclaration(member)
                  ? (member.modifiers?.some((m) => m.kind === ts.SyntaxKind.AccessorKeyword)
                      ? "auto-accessor decorators"
                      : "field decorators")
                  : "member decorators";
            L.unsupported(
              "SC1090",
              dec,
              `${kind} (the standard context object and member replacement have no static lowering — class decorators and provably-throwing ambient decorations compile)`,
            );
          }
        }
        if (classDecoratorNodes.length > 0) {
          // Each evaluation of a class EXPRESSION decorates a freshly
          // minted class; only once-evaluated declarations have a single
          // decoration event to lower.
          if (!ts.isClassDeclaration(decl)) {
            L.unsupported(
              "SC1090",
              classDecoratorNodes[0]!,
              "decorators on class expressions (each evaluation decorates a distinct class)",
            );
          }
          // A generic class declares ONCE in JS (one decoration event over
          // the one runtime Box) but compiles per instantiation here — the
          // family object is never constructed and the instantiations were
          // never individually decorated.
          if (decl.typeParameters !== undefined) {
            L.unsupported(
              "SC1090",
              classDecoratorNodes[0]!,
              "decorators on generic classes (JS decorates the one runtime class; the compiled family instantiates per type argument)",
            );
          }
        }
      }
      // An abstract class is a class nothing constructs directly — tsc
      // rejects `new` on it (through class values too), so no runtime
      // trap exists to lower. It collects like any class; only the flag
      // is recorded (abstract MEMBERS are per-member, below).
      const abstractClass = ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true;
      // A GENERIC class declaration collects as its FAMILY (statics + the
      // instanceof interval; no instance members — those collect per
      // instantiation, `inst` set). Generic class EXPRESSIONS stay fenced:
      // each evaluation mints a distinct class in JS, and a distinct
      // FAMILY of classes has no once-evaluated story.
      const familyMode = decl.typeParameters !== undefined && inst === undefined;
      if (familyMode && !ts.isClassDeclaration(decl)) {
        L.unsupported("SC1090", decl, "generic class expressions");
      }
      const className = inst ? inst.name : mixin ? mixin.name : L.classNamer(decl); // program-wide qualified name

      // Single inheritance: `extends` of a class declared in the program.
      // tsc guarantees the base is declared before the derived class (its
      // use-before-declaration error), and collection runs in module order,
      // so the base's ClassInfo already exists here. An INSTANTIATION's
      // base is its family (whose base is the declared one) — the heritage
      // clause resolved when the family collected.
      // A family whose `extends` clause mentions its OWN type parameters
      // (`class Wrap<T> extends Box<T>`) resolves a DIFFERENT base per
      // instantiation, so no single family node can sit above all of them.
      // The family SPLITS: it collects with no base at all (statics only —
      // it never had fields or instance methods), and each instantiation
      // resolves the heritage clause itself, under its own bindings, and
      // takes that concrete class as its base. Instantiations are then
      // ordinary classes sitting exactly where their bases put them —
      // layout prefix, vtable slots, dispatch and `instanceof Box` all come
      // out of the honest tree — and the family keeps only what does not
      // depend on the arguments. What it gives up is named at
      // `genericSplitBase`.
      // A MIXIN instantiation never resolves its heritage through the loop
      // (the clause names the mixin's PARAMETER and `mixin.base` is the
      // argument class), so there is nothing to split and the family-level
      // refusal it used to take stays exactly where it was.
      const splitsBase = familyMode && mixin === undefined && extendsMentionsOwnTypeParams(L, decl);
      if (familyMode && mixin !== undefined && extendsMentionsOwnTypeParams(L, decl)) {
        L.unsupported(
          "SC1090",
          decl,
          "generic classes inside a mixin whose 'extends' clause mentions their own type parameters (each instantiation would need a different base)",
        );
      }
      // An INSTANTIATION of a SPLIT family resolves its own heritage below;
      // every other instantiation's base is its family (whose base is the
      // declared one, resolved when the family collected).
      const splitInst = inst !== undefined && inst.family.genericSplitBase === true;
      let base: ClassInfo | null = inst ? (splitInst ? null : (inst.viewBase ?? inst.family)) : mixin ? mixin.base : null;
      const resolvesHeritage = mixin !== undefined ? false : inst !== undefined ? splitInst : !splitsBase;
      for (const clause of resolvesHeritage ? (decl.heritageClauses ?? []) : []) {
        // `implements` is pure type-world: tsc checked the conformance and
        // the clause erases — nothing about the runtime class changes.
        // (Assigning an instance INTO an interface-typed slot is a separate
        // question, owned by the shape-coercion fences at those sites.)
        if (clause.token === ts.SyntaxKind.ImplementsKeyword) continue;
        const t = clause.types[0];
        const agentModule = t ? nodeAgentHeritage(L.checker, t.expression) : null;
        if (agentModule !== null) {
          base = agentPortClass(L, agentModule === "https" ? "HttpsAgent" : "Agent", t!);
          continue;
        }
        // `extends events.EventEmitter` — the namespace-member spelling of
        // the ambient emitter base resolves like the named import.
        if (t && ts.isPropertyAccessExpression(t.expression) && ts.isIdentifier(t.expression.name)) {
          const memberSym = L.checker.getSymbolAtLocation(t.expression.name);
          const resolved =
            memberSym && memberSym.flags & ts.SymbolFlags.Alias
              ? L.checker.getAliasedSymbol(memberSym)
              : memberSym;
          const emitterBase = L.builtinEmitterInfoOf(resolved);
          const streamBaseNs = builtinStreamInfoOf(L, resolved);
          if (emitterBase || streamBaseNs) {
            if (t.typeArguments) L.unsupported("SC1090", t, "extending generic classes");
            base = (emitterBase ?? streamBaseNs)!;
            continue;
          }
          // `class Tower extends Shapes.Cube` — the namespace-qualified
          // base: the member resolves to the registered program class
          // (import= alias chains included), with the source-order guard
          // (the class statement evaluates at its init position; a base
          // block below it would still be uninitialized in Node).
          // A require binding of a program module reads the same way
          // (`class X extends rs.Base`): the member resolves through the
          // exporter's table, and a declaration whose compiled twin defines
          // the class lands on the twin's class (resolveValueSymbol).
          const viaRequire =
            !t.expression.questionDotToken && L.cjsLocalModuleBindingOf(t.expression.expression);
          if (!t.expression.questionDotToken && (viaRequire || nsMemberIdentOf(L, t.expression))) {
            if (t.typeArguments) L.unsupported("SC1090", t, "extending generic classes");
            if (memberSym && !viaRequire) fenceEarlyNsMemberRef(L, t.expression, memberSym);
            const nsSym = viaRequire ? (L.resolveValueSymbol(t.expression.name) ?? resolved) : resolved;
            const nsBase = nsSym ? L.classBySymbol.get(nsSym) : undefined;
            if (!nsBase) {
              L.unsupported(
                "SC1090",
                t,
                `extending the namespace member '${t.expression.name.text}' (no class lowering)`,
              );
            }
            base = nsBase;
            continue;
          }
          // `Common.O = class extends Common.I {}` — the base is a
          // PROPERTY-ASSIGNED class expression (the salsa expando form and
          // its CJS spellings `exports.I` / `module.exports.I`): the
          // member's single top-level assignment pins the class, so the
          // base resolves like a declaration. Source order guards the
          // same-file case — Node evaluates the extends clause at THIS
          // statement, and a base assigned below it is still undefined
          // here (TypeError at runtime; the fence is the honest answer).
          // Reassigned properties never reach this branch (the resolver
          // answers null for them) and keep the computed-expression fence:
          // the runtime base is whichever assignment ran last.
          if (!t.expression.questionDotToken) {
            const propBase = propertyAssignedClassInfoOf(L, memberSym);
            if (propBase) {
              if (t.typeArguments) L.unsupported("SC1090", t, "extending generic classes");
              const baseDecl = propBase.decl;
              if (
                baseDecl != null &&
                baseDecl.getSourceFile() === decl.getSourceFile() &&
                baseDecl.getStart() > decl.getStart()
              ) {
                L.unsupported(
                  "SC1090",
                  t,
                  `extending '${t.expression.getText()}' above the statement that assigns it (the property is still undefined when this class evaluates — Node throws here; assign the base first)`,
                );
              }
              base = propBase;
              continue;
            }
            // The REASSIGNED spelling of the same family gets its own
            // fence (the generic computed-expression one below would hide
            // what actually blocks it).
            const rebinds =
              memberSym !== undefined &&
              L.checker
                .declarationsOf(memberSym)
                .filter(
                  (d) =>
                    ts.isBinaryExpression(d) &&
                    d.operatorToken.kind === ts.SyntaxKind.EqualsToken,
                ).length > 1;
            if (rebinds) {
              L.unsupported(
                "SC1090",
                t,
                `extending the reassigned property '${t.expression.getText()}' (the runtime base is whichever assignment ran last — bind the class exactly once)`,
              );
            }
          }
        }
        // `class extends class {…} {…}` — a class-EXPRESSION base:
        // collect it recursively (JS evaluates the extends clause first,
        // so its statics queue ahead of the derived class's — the
        // recursion order delivers exactly that).
        if (t && ts.isClassExpression(t.expression)) {
          if (t.typeArguments) L.unsupported("SC1090", t, "extending generic classes");
          const baseExpr = L.lowerClassExpressionInfo(t.expression);
          base = baseExpr;
          continue;
        }
        // `class D extends Mixin(Base)` — a MIXIN call as the base: the
        // call's per-site instantiation (its heritage the argument class)
        // is the base — interval nesting, fields, and methods compose
        // through the monomorphized chain (lower-mixins.ts). A call whose
        // callee is NOT a mixin function keeps the computed-expression
        // fence below.
        if (t && ts.isCallExpression(t.expression) && !t.typeArguments) {
          const mixinBase = L.mixinCallClassInfoOf(t.expression);
          if (mixinBase) {
            base = mixinBase;
            continue;
          }
          // `declare class D extends Factory(Base) {}` inside a .d.ts,
          // where `Factory` is itself an AMBIENT (body-less) function: no
          // .js file anywhere can execute this heritage call (a .d.ts
          // emits nothing), so there is no runtime shape to pair it
          // with and inventing one would be assuming behavior the
          // package never defines (mysql2/promise.d.ts's
          // QueryableAndExecutableBase is the motivating case). mapType
          // already excludes every ambient .d.ts class from the nominal
          // object/classval path (types.ts's own `!isDeclarationFile`
          // guard) — nothing needs a ClassInfo here for TYPE-ONLY use,
          // so this class is left UNREGISTERED rather than refused:
          // quieter than a refusal (no diagnostic at all) and
          // safer than fabricating a shape (a later `new` of this name
          // falls straight through to lowerNew's own generic terminal
          // fence, "constructing values other than classes declared in
          // the program", since classBySymbol has no entry for it).
          if (decl.getSourceFile().isDeclarationFile && bodylessMixinCalleeOf(L, t.expression.expression) !== null) {
            const sym = ts.isClassDeclaration(decl) ? declSymbolOf(L, decl) : undefined;
            if (sym) L.ambientBodylessMixinClasses.add(sym);
            return;
          }
        }
        if (!t || !ts.isIdentifier(t.expression)) {
          L.unsupported("SC1090", clause, "extending computed expressions");
        }
        const symbol = L.resolveValueSymbol(t.expression);
        // `declare class PoolConnection extends Connection {}` where
        // `Connection` is itself one of the body-less-mixin ambient
        // classes just above (same file, same reason): propagate the
        // same silent skip rather than this derived class hitting its
        // OWN, unrelated "extending classes not declared in the
        // program" refusal below (Connection is simply absent from
        // classBySymbol, by design, not a program bug this derived
        // class should report). Still gated on the DERIVED class also
        // being ambient — a real program class could never legally
        // name one of these as a base (the base's own type is
        // unexported from any value these ambient classes publish), so
        // this arm only ever fires inside the same .d.ts chain.
        if (
          decl.getSourceFile().isDeclarationFile &&
          symbol !== null &&
          L.ambientBodylessMixinClasses.has(symbol)
        ) {
          const ownSym = ts.isClassDeclaration(decl) ? declSymbolOf(L, decl) : undefined;
          if (ownSym) L.ambientBodylessMixinClasses.add(ownSym);
          return;
        }
        // `extends <ambient declare class>` on a class shape the throw
        // SHELL does not cover — a GENERIC family, a mixin instantiation,
        // a class EXPRESSION reached through lowerClassExpressionInfo.
        // The ambient class is still collected like a program class, so
        // `L.classBySymbol.get(symbol)` below would FIND it and this
        // derived class would inherit a fabricated base and run on past a
        // statement Node never gets through. Refuse loudly instead: the
        // shell answers exactly for the shape it covers, and everything
        // else says why rather than answering wrongly.
        if (ambientUndefinedClassSymbolOf(L, t.expression) !== null) {
          L.unsupported(
            "SC1090",
            t,
            `extending the ambient class '${t.expression.text}' that nothing defines (Node erases the declaration, so evaluating this 'extends' clause throws ReferenceError: ${t.expression.text} is not defined — a non-generic class declaration compiles to exactly that throw)`,
          );
        }
        // Extending a REBINDABLE decorated class (analysis already ran —
        // this collection is a class expression or a generic
        // instantiation demanded during lowering): the runtime base is
        // the decoration result, not the declaration. Declared
        // subclasses collected BEFORE analysis meet the same fence from
        // analyzeClassDecoration's subclasses check.
        {
          const directBase = symbol && L.classBySymbol.get(symbol);
          if (directBase && directBase.classDecorators?.valueGlobalId !== undefined) {
            L.unsupported(
              "SC1090",
              t,
              `extending the decorated class '${directBase.def.jsName ?? directBase.def.name}' (its decorators may replace it — the runtime base would be the decoration result)`,
            );
          }
          if (directBase) fenceDecorationThrows(L, directBase, t);
        }
        // `extends DOMException`: the runtime instance carries hidden
        // slots (the legacy code, the cause) BEYOND the ScrError prefix
        // the IR fields describe — a subclass layout would overlap them.
        if (L.builtinErrorInfoOf(symbol)?.def.name === "%DOMException") {
          L.unsupported(
            "SC1090",
            t,
            "extending DOMException (its runtime layout carries hidden slots a subclass would overlap — extend Error and set name/code yourself)",
          );
        }
        const named = (symbol && L.classBySymbol.get(symbol)) ?? L.builtinErrorInfoOf(symbol) ??
          L.builtinEmitterInfoOf(symbol) ?? builtinStreamInfoOf(L, symbol) ??
          // A const BINDING holding exactly one class (`const B = Animal`,
          // `const B = class {…}`): the base is that class — extends
          // through the alias is the declaration story (a general class
          // VALUE stays fenced: the runtime base would be dynamic).
          exactClassOfReceiver(L, t.expression) ??
          // A require BINDING of a class-expression whole export
          // (`const C = require('./x')` over `module.exports = class {…}`):
          // the alias resolves to the expression's own symbol — the same
          // declaration story, collected on demand.
          propertyAssignedClassInfoOf(L, symbol) ??
          // A const BINDING of a mixin call (`const Tagged = M(Base);
          // class D extends Tagged {}`): the binding pins that call's
          // instantiation — collected on demand (lower-mixins.ts).
          mixinResultBindingClassOf(L, symbol) ??
          // `const B = Impl as unknown as BCtor; class D extends B {}` —
          // the published-class-behind-a-construct-signature shape (bson's
          // `LongWithoutOverridesClass`, the mixin-looking base that is
          // really one class behind two casts). The casts are erasure: the
          // VALUE is that class's static side, so `new B()` already
          // resolves through castAliasedClassInfoOf and the extends clause
          // has to name the same class or the two spellings of one thing
          // disagree. The instance type the const's annotation publishes
          // may be a MAPPED view of the class (Long minus the members
          // Timestamp redeclares) — a type-world subset of the same
          // layout, so the prefix an `extends` needs is unchanged.
          castAliasedClassInfoOf(L, symbol) ??
          // `const Pool = require('pg-pool')` over `module.exports = Pool` when
          // the checker resolved the require to the package's ESM wrapper.
          L.requireBoundClassInfoOf(t.expression) ?? null;
        // `extends Box<number>` — a GENERIC program class as the base: the
        // base is the concrete INSTANTIATION, resolved through the heritage
        // type (mapType registers/reuses `Box%0`).
        if (named?.generic) {
          const instT = L.checker.getTypeAtLocation(t);
          const mappedBase = withoutErasedViews(() => L.mapTypeOf(instT));
          const instBase = mappedBase?.kind === "object" ? L.classes.get(mappedBase.className) : undefined;
          if (!instBase || instBase.generic) {
            L.unsupported(
              "SC1090",
              t,
              `extending the generic class '${t.expression.text}' without a compiled concrete instantiation (the type arguments must map — see the instantiation's own diagnostic)`,
            );
          }
          base = instBase;
          continue;
        }
        if (t.typeArguments) L.unsupported("SC1090", t, "extending generic classes");
        base = named;
        // `export declare class VerbatimString extends String` in a .d.ts: the type-only twin of a compiled constructor (the JS
        // `class extends String` is rewritten to its wrapper-constructor form, prim-subclass-desugar.ts). A declaration file has no
        // layout to give the wrapper, and mapType already keeps ambient classes off the nominal path, so the twin stays UNREGISTERED
        // (like the body-less mixin classes above) rather than refused; a derived ambient class follows it.
        if (
          !base && decl.getSourceFile().isDeclarationFile && ts.isClassDeclaration(decl) &&
          (L.isStdlibGlobal(t.expression, "String") || L.isStdlibGlobal(t.expression, "Number") || L.isStdlibGlobal(t.expression, "Boolean"))
        ) {
          const primSym = declSymbolOf(L, decl);
          if (primSym) L.ambientBodylessMixinClasses.add(primSym);
          return;
        }
        if (!base) {
          L.unsupported(
            "SC1090",
            t,
            `extending classes not declared in the program ('${t.expression.text}')`,
          );
        }
      }

      const fields = new Map<string, IrType>(base ? base.fields : []);
      const symbolFields = new Map<ts.Symbol, string>(base?.symbolFields ?? []);
      const hiddenSymbolFields = new Set<string>(base?.hiddenSymbolFields ?? []);
      const fieldOrder: ClassInfo["fieldOrder"] = [];
      // Set when this class routes its own `code` declaration onto
      // ScrError's inherited code slot (the Error-rooted branch in the
      // member loop below): the layout prefix then names that slot
      // `code`, so ONE JS property answers through both the subclass's
      // field paths and the `%Error` view's error.code libCall.
      let routesErrorCode = false;
      const errorRootedBase = ((): boolean => {
        let r: ClassInfo | null = base;
        while (r && r.base) r = r.base;
        return r !== null && r.def.name === "%Error";
      })();
      const methods = new Map<string, { params: ParamShape[]; ret: IrType; abstract?: true; async?: true; gen?: { yieldT: IrType; nextT: IrType } }>();
      // Own methods declared over a base's instance-override slot (lower-instoverride.ts): they test that inherited slot first.
      const ownOverInheritedSlot = new Set<string>();
      // Own accessor declarations ("get:x"/"set:x" → node), for the
      // partial-override analysis below (diagnostics need the node).
      const accessorNodes = new Map<string, ts.AccessorDeclaration>();
      /** Non-override methods whose collected return stayed dyn — the
       * symbol-slot refinement retries them after the constructor scan
       * declares this class's OWN symbol-keyed slots. */
      const dynRetMethods = new Map<string, ts.MethodDeclaration>();
      /** The class's own `emit` override in the forwarding shape (emitter-
       * rooted classes only) — recorded here, NEVER in `methods`, so emit
       * calls keep routing through the emitter spoke's dispatch. */
      let emitOverride: EmitOverrideRec | undefined;
      let ctor: ts.ConstructorDeclaration | null = null;
      /** Initializer-less fields whose type cannot hold undefined and whose
       * definite assignment tsc did NOT verify (a `!` assertion, or
       * strictPropertyInitialization off) — checked against the
       * constructor's top-level assignments after the member loop. */
      const unguardedFields: { node: ts.Node; name: string; why: string }[] = [];
      /** Fields initialized with the placeholder `null!` / `undefined!`. */
      const placeholderFields = new Set<string>();
      /** Bare redeclares that STRIPPED the inherited slot's undefined arm
       * (`collection?: string` → `override collection: string`): the slot
       * keeps the union, and reads through THIS class checked-extract the
       * narrowed type — the deferred-init read path, joined below. */
      const armedRedeclares: string[] = [];
      /** Parameter properties, in parameter order — spliced in FRONT of the
       * declared fields after the member loop (Node's layout, probed: the
       * transform hoists their definitions above every declared field). */
      const paramProps: NonNullable<ClassInfo["paramProps"]> = [];
      /** Parameter properties that re-assign an inherited slot at its own type. */
      const redeclaredParamProps = new Set<string>();

      const staticFields: ClassInfo["staticFields"] = [];
      const staticMethods = new Map<string, { params: ParamShape[]; ret: IrType; member: ts.MethodDeclaration }>();
      const staticAccessors = new Map<string, { params: ParamShape[]; ret: IrType; member: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration }>();
      const staticBlocks: ts.ClassStaticBlockDeclaration[] = [];
      // GENERIC methods (own type parameters), instance and static: only
      // the SYNTAX is checked here — parameter/return types mention the
      // type parameters and cannot map yet; bodies lower per call-site
      // instantiation (collectGenericSignature's rule, member form). The
      // `member.cls` backlink fills after the ClassInfo assembles below.
      const genericMethods = new Map<string, GenericFnInfo>();
      const genericStatics = new Map<string, GenericFnInfo>();
      const uncollectedStatics = new Set<string>();
      // Accepts generic METHODS and instance FIELDS initialized with a
      // generic arrow/function expression (`time = async <T>(...) => {...}`
      // — the field form of a generic method: no closure slot can hold a
      // generic function, so the member collects aside like a method and
      // calls dispatch statically per instantiation; the arrow's lexical
      // `this` IS the instance, exactly the method's param 0). ASYNC
      // members collect too: a generic async instance is an async
      // IrFunction like any other (lowerGenericInstance), calls enter
      // through the instance's own spawn wrapper, and no vtable slot is
      // ever involved — generic members always dispatch statically.
      const collectGenericMember = (member: ts.MethodDeclaration | ts.PropertyDeclaration, isStatic: boolean): void => {
        const fnNode: ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression =
          ts.isPropertyDeclaration(member)
            ? (genericFieldFnNodeOf(member) as ts.ArrowFunction | ts.FunctionExpression)
            : member;
        if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
          L.unsupported("SC1090", member, "computed generic method names");
        }
        if (fnNode.asteriskToken) L.unsupported("SC1071", member);
        const mName = (member.name as ts.Identifier | ts.PrivateIdentifier).text;
        const typeParams: ts.Symbol[] = [];
        for (const tp of fnNode.typeParameters!) {
          const sym = L.checker.getSymbolAtLocation(tp.name);
          if (!sym) L.unsupported("SC1090", member, "this method form");
          typeParams.push(sym);
        }
        for (const param of fnNode.parameters) {
          if (!ts.isIdentifier(param.name) && !ts.isObjectBindingPattern(param.name) && !ts.isArrayBindingPattern(param.name)) {
            L.unsupported("SC1031", param);
          }
        }
        (isStatic ? genericStatics : genericMethods).set(mName, {
          decl: fnNode,
          baseName: mName,
          qualifiedName: `%${className}.${isStatic ? "static:" : ""}${mName}`,
          typeParams,
          instances: new Map(),
        });
      };
      // TWO members keyed by the SAME global registry symbol. tsc types the
      // two consts as DISTINCT unique symbols and late-binds two members;
      // Symbol.for hands both the one runtime symbol, so JS keeps only the
      // last definition. ONE slot is the right model — that is why the slot
      // is keyed by the registry string — but a class declaring the pair
      // has no honest single answer here: the second collection would
      // silently overwrite the first's signature and body. Named fence.
      {
        const registrySlots = new Set<string>();
        for (const m of decl.members) {
          const named =
            ts.isMethodDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m) ||
            ts.isPropertyDeclaration(m);
          if (!named || !ts.isComputedPropertyName(m.name)) continue;
          const slot = classMemberNameOf(L, m.name);
          if (slot === null || !slot.startsWith("sym.for:")) continue;
          const keyed = `${ts.isGetAccessor(m) ? "get:" : ts.isSetAccessor(m) ? "set:" : ""}${slot}`;
          if (registrySlots.has(keyed)) {
            L.unsupported(
              "SC1090",
              m,
              "two members keyed by the same global-registry symbol (Symbol.for hands both consts the one runtime symbol, so JS keeps only the last definition)",
            );
          }
          registrySlots.add(keyed);
        }
      }
      for (const member of decl.members) {
        if (ts.isClassStaticBlockDeclaration(member)) {
          // Statics live on the FAMILY (JS has one class, one static
          // storage, however many instantiations exist) — instantiations
          // skip them.
          if (inst) continue;
          // A static block is declaration-time CODE — Node runs it when the
          // class statement evaluates, referenced or not — so it collects
          // for %init lowering (lowerStaticFieldInits) instead of fencing.
          // `this` (and super) inside the block means the class constructor
          // value, which has no value form here: fenced at the reference,
          // with arrow functions transparent (they inherit the block's
          // `this`) and this-binding function forms opaque (their `this` is
          // their own).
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
              L.unsupported("SC1090", n, "'this' in class static blocks (it names the class — reference the class by name instead)");
            }
            n.forEachChild(checkThis);
          };
          member.body.forEachChild(checkThis);
          staticBlocks.push(member);
          continue;
        }
        const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
        if (modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) {
          // Statics live on the FAMILY (one storage location for every
          // instantiation — JS's one class); instantiations skip them and
          // reach them through the base chain (findStaticOn).
          if (inst) continue;
          // The honest static subset: a field is a module global (mutable
          // when not readonly) assigned once at the class statement's
          // position in module init and read as `C.name` anywhere; a
          // static METHOD is an ordinary module function `%C.static:m`.
          // No per-class runtime property table exists, so the members
          // that would need one — accessors — keep the fence, each named
          // at its use site.
          //
          // An INITIALIZER-LESS field is not a member that needs one. JS
          // [[Define]]s `static tag;` to undefined when the class
          // statement evaluates, at exactly the position a sibling
          // initializer would run, and nothing writes it again unless the
          // program does: one global, one `undefined` write, the same
          // storage the initialized form already uses. What it needs is a
          // type that can HOLD undefined. `static tag?: string` and
          // `static tag: string | undefined` both map to a union carrying
          // the undefined arm and take it; `static flag: boolean` cannot —
          // tsc runs no definite-assignment check over statics, so that
          // declaration is a type the storage never keeps, and a
          // zero-initialized global would answer `false` where Node
          // answers undefined. That one keeps its use-site fence.
          // #PRIVATE statics ride along under their spelled names
          // ('#count' → the module global %g.s.C.#count, '#make' → the
          // module function %C.static:#make): tsc confines every access
          // to the declaring class's body, and the resolution guard in
          // findStaticOn's callers keeps a SUBCLASS-named receiver
          // (`D.#s` — Node's brand TypeError) from resolving up the
          // chain. Class-VALUE receivers fence for privates (a classval
          // slot can hold a descendant at runtime, and only the declaring
          // class object carries the brand in JS).
          if (
            ts.isPropertyDeclaration(member) &&
            (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
            (member.initializer
              ? member.postfixToken?.kind !== ts.SyntaxKind.QuestionToken
              : // No initializer. `declare static x: T` is TYPE-ONLY — it
                // promises a property something else installed and emits
                // nothing, the same carve-out the instance-field path
                // makes — and `static x!: T` asserts the program assigns
                // it, which for a static is precisely a claim about the
                // window this representation cannot describe. Both stay
                // out; staticTypeAdmitsUndefined decides the rest, and
                // says no for every type with no lowering at all, so a
                // refusal that exists today stays exactly where it is.
                !modifiers.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) &&
                (staticTypeWidens(L, member) ||
                  (member.postfixToken?.kind !== ts.SyntaxKind.ExclamationToken &&
                    staticTypeAdmitsUndefined(L, member))))
          ) {
            let type = L.irTypeOf(member.name);
            // `static n: number;` / `static n!: string`: tsc runs no
            // definite-assignment check over statics, and Node holds
            // undefined until the first write. The slot widens to
            // `T | undefined` and reads classify at their consumer
            // (lyingRead), exactly like a deferred `x!: T` field.
            let lying = false;
            if (!member.initializer && staticTypeWidens(L, member)) {
              type = L.withUndefinedArm(type);
              lying = true;
            }
            if (type.kind === "void") L.badType(member.name, L.typeOf(member.name));
            // A checked-dynamic slot WITHOUT an initializer would read the zero-initialized global where Node answers undefined; one
            // with an initializer is assigned when the class body evaluates, like a module global, so it is a dyn slot (ioredis'
            // `Command._transformer = { argument: {}, reply: {} }`, whose members are string-keyed tables).
            if (type.kind === "dyn" && member.initializer === undefined) {
              L.unsupported("SC1090", member.name, "'unknown'-typed static fields");
            }
            staticFields.push({
              name: member.name.text,
              type,
              initializer: member.initializer,
              decl: member,
              globalId: `%g.s.${L.classNamer(decl)}.${member.name.text}`,
              readonly: modifiers.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
              ...(lying ? { lying: true as const } : {}),
            });
          }
          // Async statics collect like any static method: the module
          // function `%C.static:m` is an async IrFunction (fiber spawn
          // wrapper), no vtable in sight — statics never dispatch.
          if (
            ts.isMethodDeclaration(member) &&
            (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
            member.body &&
            member.typeParameters === undefined &&
            member.asteriskToken === undefined
          ) {
            const { shapes, funcType: ft } = L.lambdaSignature(member);
            staticMethods.set(member.name.text, { params: shapes, ret: ft.ret, member });
          }
          // STATIC accessors with bodies: module functions like static
          // methods (staticAccessors above). Their signatures come from the
          // same lambdaSignature the instance accessors use.
          if (
            (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
            ts.isIdentifier(member.name) &&
            member.body
          ) {
            const { shapes, funcType: ft } = L.lambdaSignature(member);
            staticAccessors.set(`${ts.isGetAccessorDeclaration(member) ? "get" : "set"}:${member.name.text}`, {
              params: shapes,
              ret: ft.ret,
              member,
            });
          }
          // GENERIC static methods monomorphize like top-level generic
          // functions (`%C.static:m%n`), async ones included — a generic
          // async instance is an async module function entered through its
          // own spawn wrapper (the async-static precedent above, per
          // instantiation).
          if (
            ts.isMethodDeclaration(member) &&
            (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
            member.body &&
            member.typeParameters !== undefined
          ) {
            collectGenericMember(member, true);
          }
          // Statics that don't qualify for the module-global/module-
          // function treatment (accessors, the optional-with-initializer
          // field, an initializer-less field whose type cannot hold
          // undefined) never live on instances, so they must not poison
          // the class either — constructions and instance members stay
          // compilable, and each USE of an unsupported static fences at
          // its own site.
          //
          // They must still be VISIBLE to the chain walk. JS puts an own
          // property on this class object for every one of them, so a
          // `Sub.x` read stops here; resolving past it to a base that
          // happens to have lowered storage under the same name answers
          // the wrong value with no diagnostic. Record the name.
          // `declare static x: T` is the exception and stays out: it
          // installs nothing, so walking past it IS the JS lookup.
          if (
            (ts.isPropertyDeclaration(member) || ts.isMethodDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
            (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
            !modifiers.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) &&
            !staticFields.some((f) => f.name === (member.name as ts.Identifier | ts.PrivateIdentifier).text) &&
            !staticMethods.has((member.name as ts.Identifier | ts.PrivateIdentifier).text) &&
            !(ts.isIdentifier(member.name) && (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
              staticAccessors.has(`${ts.isGetAccessorDeclaration(member) ? "get" : "set"}:${member.name.text}`)) &&
            !genericStatics.has((member.name as ts.Identifier | ts.PrivateIdentifier).text)
          ) {
            uncollectedStatics.add((member.name as ts.Identifier | ts.PrivateIdentifier).text);
          }
          continue;
        }
        // INSTANCE members of a generic class collect per instantiation
        // (`inst` set, the type-parameter bindings threaded through every
        // mapType) — the family declares none.
        if (familyMode) continue;
        // 7's ClassElement base carries no `name`; read it structurally
        // (every named member kind stores a PropertyName there).
        const memberName = (member as { name?: ts.PropertyName }).name;
        // #PRIVATE members compile: their names ('#m') are unspellable by
        // any public identifier, so they ride the ordinary fields/methods
        // maps collision-free — with the base-chain walks doubling as
        // LEXICAL resolution because a subclass re-declaring an inherited
        // private NAME is fenced here (JS would give the two classes
        // DISTINCT private slots under one spelling; one name, one slot is
        // the static story — rename one). tsc guarantees every access site
        // sits inside the declaring class's body, and privates never
        // enter vtables (no redeclaration below ⇒ overrideBelow is false
        // ⇒ every call devirtualizes), which is exactly JS's semantics:
        // lexically bound, no dynamic dispatch, a subclass cannot
        // override.
        if (memberName && ts.isPrivateIdentifier(memberName)) {
          const pname = memberName.text;
          if (
            base !== null &&
            (base.fields.has(pname) ||
              L.findMethodOn(base, pname) !== null ||
              L.findMethodOn(base, `get:${pname}`) !== null ||
              L.findMethodOn(base, `set:${pname}`) !== null ||
              findGenericMethodOn(L, base, pname) !== null)
          ) {
            L.unsupported(
              "SC1090",
              memberName,
              `redeclaring the private name '${pname}' of a base class (JS gives each class its own distinct '${pname}' slot; these layouts have one slot per name — rename one)`,
            );
          }
        }
        // The EventEmitter API surface is runtime-provided: a subclass
        // member with one of its names would shadow behavior the runtime
        // dispatches internally (meta events, once removal), so the
        // override is fenced rather than silently split-brained — with ONE
        // exception: `emit` in the forwarding shape on a plain (non-
        // stream) emitter-rooted class monomorphizes per event name
        // (lower-emitter.ts's emit-overrides block). Stream-rooted classes
        // keep the fence for emit too: the runtime stream machinery emits
        // 'data'/'end'/... internally, which could never route through
        // the override.
        if (
          memberName && ts.isIdentifier(memberName) &&
          EMITTER_API_MEMBERS.has(memberName.text) &&
          (() => {
            for (let c = base; c; c = c.base) if (c.builtinEmitter) return true;
            return false;
          })()
        ) {
          const streamRooted = (() => {
            for (let c = base; c; c = c.base) if (c.builtinStream !== undefined) return true;
            return false;
          })();
          if (
            memberName.text === "emit" && !streamRooted && !inst && !mixin &&
            ts.isMethodDeclaration(member) &&
            !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
          ) {
            const reason = emitOverrideShapeReason(L, member);
            if (reason === null) {
              const eventSym = L.checker.getSymbolAtLocation(member.parameters[0]!.name);
              const restSym = L.checker.getSymbolAtLocation(member.parameters[1]!.name);
              if (eventSym && restSym) {
                emitOverride = { decl: member, eventSym, restSym };
                continue;
              }
            }
            // A pure super-delegation is erasable even when it is not the
            // SPECIALIZABLE forwarding shape: `emit(event: string |
            // symbol, ...args)` cannot be specialized per event (the
            // event parameter is not a string), but a body that is
            // nothing but `return super.emit(event, ...args)` does not
            // need to be — it observes nothing, so dropping it leaves the
            // runtime's own emit in place. Checked after the
            // specialization path so a conforming shape still takes it.
            if (erasableSuperDelegation(decl, member, "emit")) continue;
            L.unsupported(
              "SC1090",
              memberName,
              `overriding EventEmitter's 'emit' outside the forwarding shape (${reason ?? "its parameters do not resolve statically"}; the compiled form is \`emit(event: string, ...args: unknown[]): boolean\`)`,
            );
          }
          // A TYPE-ONLY override: the class re-declares an inherited
          // member purely to narrow its TypeScript signature, and the
          // body forwards verbatim to super. Nothing happens at runtime,
          // so the declaration is ERASED and the member goes on
          // dispatching into the runtime surface that owns it.
          //
          // Overload SIGNATURES (no body) are erased with it: they
          // declare nothing at runtime either, and whether they are
          // erasable is decided entirely by the implementation they
          // belong to — which is the declaration that would run.
          if (erasableSuperDelegation(decl, member, memberName.text)) continue;
          L.unsupported(
            "SC1090",
            memberName,
            `overriding the EventEmitter member '${memberName.text}' (the runtime owns the emitter surface)`,
          );
        }
        // The stream surface is likewise runtime-provided on stream-rooted
        // subclasses: API members (push/read/write/...) and the property
        // family (readableEnded/destroyed/...) dispatch into the runtime
        // state, so an override or shadowing field would split-brain.
        // Underscore methods are the SUPPORTED override form — but only
        // the ones the class's own base consumes (a `_read` on a
        // Transform, or `_writev`/`_construct` anywhere, would be consumed
        // by Node machinery that has no lowering here).
        if (memberName && ts.isIdentifier(memberName)) {
          const streamBase = (() => {
            for (let c = base; c; c = c.base) if (c.builtinStream) return c;
            return null;
          })();
          if (streamBase) {
            const name = memberName.text;
            if (STREAM_API_MEMBERS.has(name) || STREAM_PROP_MEMBERS.has(name)) {
              L.unsupported(
                "SC1090",
                memberName,
                `overriding the stream member '${name}' (the runtime owns the stream surface)`,
              );
            }
            if (name === "_writev" || name === "_construct") {
              L.unsupported(
                "SC1090",
                memberName,
                `declaring '${name}' on a stream subclass (${name === "_writev" ? "batched writes are" : "deferred construction is"} not lowered — writes deliver one chunk at a time)`,
              );
            }
            const accepted = streamCtorShape(streamBase.def.name).accepted;
            for (const [option, methodName] of UNDERSCORE_METHODS) {
              if (name === methodName && !accepted.includes(option)) {
                L.unsupported(
                  "SC1090",
                  memberName,
                  `declaring '${name}' on a ${streamBase.def.name.slice(1)} subclass (its constructor consumes ${accepted.map((a) => `'${UNDERSCORE_METHODS.get(a)}'`).join("/")})`,
                );
              }
            }
          }
        }
        if (ts.isPropertyDeclaration(member)) {
          // An ABSTRACT property declaration is erased at runtime — Node
          // defines NO field for it (verified: `abstract p: number` in the
          // base leaves the concrete subclass's own `p = 3` as the only
          // property, at the SUBCLASS's position in inspect order). So it
          // contributes nothing to the layout; the concrete subclass's
          // declaration is an ordinary OWN field (tsc guarantees every
          // instantiable subclass declares it and, under
          // strictPropertyInitialization, initializes it). Reads through
          // ABSTRACT-typed receivers have no slot to read and keep a
          // per-site fence.
          if (modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) continue;
          // A `declare` property is TYPE-ONLY: TypeScript emits nothing
          // for it — no [[Define]], no initializer, not even the
          // `undefined` write a bare `x;` performs. It exists to re-state
          // the type of a property some OTHER mechanism supplies (a base
          // class's field, a constructor assignment, a mixin). So it
          // contributes no slot, no layout position, and — the case that
          // brought it here — no field RESET: `declare cause: Error` over
          // an inherited slot leaves the inherited value exactly where it
          // was, which is why the bare-redeclare fence below must not see
          // it (verified against node: `class B extends A { declare x:
          // number }` reads A's value, where `class B extends A { x:
          // number }` reads undefined). When no inherited slot answers
          // the name there is simply no property, and every read fences
          // at its own site — the honest outcome, since Node would answer
          // undefined at a type that cannot hold it.
          if (modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue;
          if (modifiers?.some((m) => m.kind === ts.SyntaxKind.AccessorKeyword)) {
            // `accessor x = 1` desugars (in JS) to a private slot plus a
            // get/set pair — declare the field and accessors explicitly.
            L.unsupported("SC1090", member, "auto-accessor fields ('accessor x')");
          }
          // #private fields ride the ordinary field machinery — the '#'
          // name is unspellable publicly, so the slot never collides, and
          // enumeration surfaces (inspect) exclude it like Node.
          // `[K]: T` keyed by a module-level unique symbol: the key is a compile-time identity, so the member is an
          // ordinary field of the static layout under Node's spelling of it; `this[K]` resolves to the slot through
          // symbolFields. Every rule below reads the field's name from `mName`, never from the syntax.
          const symKey = ts.isComputedPropertyName(member.name) ? computedSymbolKey(L, member.name) : null;
          if (symKey === null && !ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
            L.unsupported("SC1090", member, "computed field names");
          }
          const mName = symKey !== null ? symKey.fieldName : (member.name as ts.Identifier | ts.PrivateIdentifier).text;
          if (symKey !== null && !symbolFields.has(symKey.sym) && fields.has(mName)) {
            L.unsupported("SC1090", member.name, `distinct symbol keys sharing the printable name '${mName}' in one class`);
          }
          // A field initialized with a GENERIC arrow/function expression
          // (`time = async <T>(label, fn) => {...}` — the Output.time
          // idiom): a generic MEMBER, not a field. No closure slot can
          // hold a generic function (the record-shape exclusion rule), so
          // the member collects like a generic method — no field slot,
          // static per-instantiation dispatch, `this` as param 0 (the
          // arrow's lexical `this` IS the instance). Reads of the field as
          // a VALUE and writes to it fence at their sites — there is no
          // slot — which enforces never-reassigned by construction.
          // Guarded on the member TYPE still carrying its type parameters:
          // an annotation that pins a concrete signature makes an ordinary
          // closure field, which the normal path below owns.
          if (
            symKey === null &&
            genericFieldFnNodeOf(member) !== null &&
            isGenericCallableMemberType(L.typeOf(member.name), L.checker)
          ) {
            if (fields.has(mName)) {
              L.unsupported("SC1090", member.name, "redeclaring inherited fields");
            }
            if (L.findMethodOn(base, mName)) {
              L.unsupported("SC1090", member.name, "fields shadowing inherited methods");
            }
            if (findGenericMethodOn(L, base, mName)) {
              L.unsupported(
                "SC1090",
                member.name,
                `redeclaring the inherited generic member '${mName}' (generic members dispatch statically, so the base's call sites could never reach this redeclaration)`,
              );
            }
            collectGenericMember(member, false);
            continue;
          }
          // Non-generic fields shadowing an inherited GENERIC member split
          // the two dispatch worlds (static per-instantiation calls would
          // never see the field's value) — the method-vs-generic mixing
          // fence, field form.
          if (findGenericMethodOn(L, base, mName)) {
            L.unsupported(
              "SC1090",
              member.name,
              `fields shadowing the inherited generic member '${mName}' (generic members dispatch statically and would never reach this field's value)`,
            );
          }
          // OPTIONAL fields (`a?: string`) are the record-field precedent
          // applied to class shapes: the checker already types the slot
          // `string | undefined`, the allocation writes the interned
          // undefined arm (undefFieldInitLineC — Node defines the property
          // as undefined on construction, verified), and reads/writes ride
          // the ordinary undefined-armed union machinery.
          const type = symKey === null ? L.irTypeOf(member.name) : symbolFieldTypeOf(L, decl, symKey.sym, member);
          if (type.kind === "void") L.badType(member.name, L.typeOf(member.name));
          // A dyn (`unknown`-typed) class field stores a boxed dyn value,
          // exactly like a dyn local: the named slot holds a ScrDyn,
          // construction writes it, reads hand it back, reassignment and
          // destruction refcount it (verified byte-identical to Node,
          // refcounted values and reassignment included). Record fields and
          // array elements still reject dyn — those are anonymous positions
          // mapType cannot slot — so a dyn-field class projected to a record
          // still fences at the projection, as it should.
          // `code` on an ERROR-ROOTED class IS ScrError's inherited slot,
          // not a new field. The runtime lays Error out as [name, message,
          // code], and the `%Error` view answers `.code` by reading that
          // third slot through the error.code libCall. A subclass that
          // declared its own `code` used to get a SECOND slot laid out
          // after it, so the value answered through the subclass type and
          // `undefined` through every `Error`/ErrnoException view — Node
          // has ONE property and answers it either way (measured: `e.code`
          // and `(e as Error).code` both give the subclass's string).
          // Routing the declaration onto the inherited slot makes the two
          // views the same memory, which is the whole fix; the layout
          // rename at the def below is its other half.
          //
          // STRING only. The slot is a plain string, so a `code: number`
          // subclass keeps its own separate slot and its own (pre-existing,
          // unchanged) view divergence rather than taking a new fence —
          // turning a wrong answer into a refusal is not a fix, and
          // 1301-errors-subclass.ts is exactly that shape.
          //
          // Runs BEFORE the redeclare check because `%code` is deliberately
          // absent from the base's fields map: `fields.has("code")` is
          // false at the first routing class, and TRUE at any subclass of
          // one — which is why that case falls through to the ordinary
          // redeclare path (slot-exact, initializer required) unchanged.
          if (
            mName === "code" &&
            errorRootedBase &&
            !fields.has("code") &&
            typeEquals(type, STRING)
          ) {
            routesErrorCode = true;
            fields.set("code", STRING);
            if (member.initializer) {
              fieldOrder.push({ name: "code", type, initializer: member.initializer, redeclared: true });
            } else {
              // No initializer: the inherited slot is already NULL, and
              // NULL is exactly what the `Error` view reports as absent —
              // Node's own answer for a bare redeclare — so construction
              // needs no write. A read before the constructor assigns it
              // would still hand NULL to a string slot, so it takes the
              // same definite-assignment guarantee every other field whose
              // type cannot hold undefined takes.
              const codeOpts = L.program.getCompilerOptions();
              const codeSpi = codeOpts.strictPropertyInitialization ?? codeOpts.strict ?? false;
              if (member.postfixToken?.kind === ts.SyntaxKind.ExclamationToken) {
                unguardedFields.push({
                  node: member.name,
                  name: "code",
                  why: "definite assignment assertions on fields not assigned at the constructor's top level ('code!' defers the first assignment past construction — the field would hold garbage, not undefined, until it runs; assign it in the constructor or include undefined in its type)",
                });
              } else if (!codeSpi) {
                unguardedFields.push({
                  node: member.name,
                  name: "code",
                  why: "initializer-less fields not assigned at the constructor's top level when strictPropertyInitialization is off (nothing guarantees 'code' is assigned before a read — enable the option, assign it unconditionally at the top of the constructor, or include undefined in its type)",
                });
              }
            }
            continue;
          }
          if (fields.has(mName)) {
            // REDECLARING an inherited field: Node [[Define]]s the OWN
            // property again when THIS class's field initializers run
            // (after super()), so the base slot simply takes the new
            // value at that position — a slot-type-exact redeclare WITH
            // an initializer lowers as an assignment into the inherited
            // slot, no new slot, no layout change (the `class
            // ConfigError extends Error { name = "ConfigError" }`; the
            // builtin Error prefix included — reads, toString, and throw
            // reports all answer the overwritten name like Node). A BARE
            // redeclare writes undefined in Node (`class B extends A
            // { x; }` reads undefined!) — the two arms below are the two
            // ways to be exact about that write. A TYPE-CHANGING redeclare
            // has no single slot type and keeps the fence: these layouts
            // give the property ONE slot, and `override o: Wide` over an
            // inherited `o: Narrow` needs that slot to answer both
            // spellings, which the record model (a narrowing conversion
            // COPIES into the narrower shape) cannot do.
            const baseType = fields.get(mName)!;
            const sameType = typeEquals(type, baseType);
            if (member.initializer && sameType) {
              fieldOrder.push({ name: mName, type, initializer: member.initializer, redeclared: true });
              continue;
            }
            // A BARE redeclare (`override options: T;`) — the reset. Node
            // [[Define]]s the own property to undefined when this class's
            // field initializers run, so the inherited slot goes to
            // undefined AFTER super() returned and BEFORE the constructor
            // body. Two ways to be exact about that, and they are the two
            // arms below; anything else refuses rather than guess, because
            // erasing a reset the program can observe is a silently wrong
            // answer, not a missing feature.
            if (!member.initializer) {
              // (0) NO STATEMENT AT ALL. A package published with assignment semantics for class fields has nothing for
              // this declaration in the JavaScript Node runs, so the inherited slot keeps what super() gave it. A dyn
              // slot keeps its type too: reads check what they need.
              const pkg = sameType || baseType.kind === "dyn" ? provenancePackageOfFile(member.getSourceFile().fileName) : null;
              if (pkg !== null && publishesFieldsAsAssignments(pkg.dir, provenanceTreeRoot(pkg.dir, pkg.commit))) continue;
              // (1) THE SLOT CAN HOLD IT. The inherited slot is an
              // undefined-armed union and the redeclaration is that same
              // union, or that union with the undefined arm removed (the
              // `collection?: string` → `override collection: string`
              // idiom). The reset is then WRITTEN — the interned undefined
              // arm into the inherited slot, at this member's position —
              // which is Node exactly, with no analysis to get wrong.
              // Arm-removing redeclares additionally join deferredInitFields
              // so reads through THIS class checked-extract the narrowed
              // type (a read genuinely taken before the constructor's
              // assignment throws the catchable TypeError where Node hands
              // back an undefined the declared type cannot hold — the
              // deferred-init trade, already ratified for `x!: T`). Reads
              // through the BASE keep seeing the union, which is what the
              // base's own declaration says.
              const baseArms = baseType.kind === "union" ? L.unions.get(baseType.unionId)?.arms : undefined;
              const baseAdmitsUndefined = baseArms?.some((a) => a.kind === "undefinedT") ?? false;
              if (baseAdmitsUndefined && (sameType || typeEquals(type, L.stripUndefinedArm(baseType)))) {
                fieldOrder.push({
                  name: mName,
                  type: baseType,
                  initializer: undefined,
                  redeclared: true,
                  resetsToUndefined: { decl: member },
                });
                if (!sameType) armedRedeclares.push(mName);
                continue;
              }
              // (2) THE RESET IS DEAD. The slot cannot hold undefined, so
              // the reset cannot be written; it can only be ERASED — and
              // erasing it is exact only where nothing observes the field
              // between the reset and the constructor's own assignment.
              // bareResetIsDead proves that syntactically (see it for the
              // rule) and refuses everything it cannot prove.
              if (sameType && bareResetIsDead(L, member, decl)) continue;
            }
            // The refusal names what actually blocks it. These two are
            // INDEPENDENT and a redeclare can carry both — reporting only
            // the missing initializer sent two rounds of work after the
            // reset semantics when the real wall was the slot type.
            const reasons: string[] = [];
            // Type spellings are CAPPED: a deeply-expanded record runs to
            // megabytes, and this message is a grouping key in the coverage
            // report (report.ts's own width cap exists for the same reason).
            const spell = (t: IrType): string => {
              const s = L.fmt(t);
              return s.length > 160 ? `${s.slice(0, 160)}…` : s;
            };
            if (!sameType) {
              reasons.push(
                `at a different type ('${spell(type)}' over the inherited '${spell(baseType)}' — these layouts give the property ONE slot, and one slot cannot answer both spellings)`,
              );
            }
            if (!member.initializer) {
              reasons.push(
                sameType
                  ? `without an initializer (Node resets the field to undefined when this class's initializers run, and '${spell(type)}' cannot hold undefined — assign it at the top of the constructor with nothing that could read it in between, or give the declaration an initializer)`
                  : "without an initializer (Node resets the field to undefined when this class's initializers run)",
              );
            }
            L.unsupported("SC1090", member.name, `redeclaring inherited fields ${reasons.join(", and ")}`);
          }
          if (L.findMethodOn(base, mName)) {
            L.unsupported("SC1090", member.name, "fields shadowing inherited methods");
          }
          // Initializer-less fields whose type ADMITS undefined start as
          // JS's undefined (the allocation writes the interned undefined
          // arm — see the backend's undefFieldInitLineC), exactly Node's
          // fresh-instance read. A field whose type CANNOT hold undefined
          // has no honest pre-assignment value in these monomorphic
          // layouts — zeroed memory would read as garbage (0, NULL) where
          // Node reads undefined — so it needs a definite-assignment
          // guarantee. tsc's strictPropertyInitialization is that
          // guarantee; where the program waives it — a `x!: T` assertion,
          // or a project tsconfig with the option off (scriptc adopts the
          // project's strictness knobs) — the field goes on the deferred
          // list checked against the constructor after the member loop
          // (the constructor may be declared later in the class body).
          const admitsUndefined =
            (type.kind === "union" &&
              (L.unions.get(type.unionId)?.arms.some((a) => a.kind === "undefinedT") ?? false)) ||
            type.kind === "jsval" ||
            // A checked-dynamic (`unknown`) field starts as the dyn undefined
            // in both backends (undefFieldInitLineC / undefFieldInits).
            type.kind === "dyn";
          if (!member.initializer && !admitsUndefined) {
            const opts = L.program.getCompilerOptions();
            const spi = opts.strictPropertyInitialization ?? opts.strict ?? false;
            if (member.postfixToken?.kind === ts.SyntaxKind.ExclamationToken) {
              unguardedFields.push({
                node: member.name,
                name: mName,
                why: `definite assignment assertions on fields not assigned at the constructor's top level ('${mName}!' defers the first assignment past construction — the field would hold garbage, not undefined, until it runs; assign it in the constructor or include undefined in its type)`,
              });
            } else if (!spi) {
              unguardedFields.push({
                node: member.name,
                name: mName,
                why: `initializer-less fields not assigned at the constructor's top level when strictPropertyInitialization is off (nothing guarantees '${mName}' is assigned before a read — enable the option, assign it unconditionally at the top of the constructor, or include undefined in its type)`,
              });
            }
          }
          // `x: T = null!` / `= undefined!`: the placeholder spelling of a
          // field assigned later. Node holds null/undefined until then; the
          // slot rides `T | null` / `T | undefined` exactly like a deferred
          // `x!: T`, so reads classify at their consumer.
          const baseT: IrType = type;
          let slotType: IrType = baseT;
          const ph = member.initializer !== undefined && member.postfixToken === undefined
            ? L.placeholderUnitOf(member.initializer)
            : null;
          if (
            ph !== null && !admitsUndefined && !isUnitType(baseT) &&
            baseT.kind !== "union" && baseT.kind !== "jsval" && baseT.kind !== "dyn" && baseT.kind !== "map" &&
            baseT.kind !== "generator" && baseT.kind !== "caught"
          ) {
            slotType = ph === "null" ? L.withNullArm(baseT) : L.withUndefinedArm(baseT);
            placeholderFields.add(mName);
          }
          // An INFERRED slot (no annotation, no JSDoc claim): a candidate for
          // the dyn pin (see DynPins) if untyped code writes it another type.
          if (symKey === null && member.type === undefined && member.initializer !== undefined && !hasJsDocTypeClaim(member) &&
              pinnableSlot(L, slotType)) {
            L.noteInferredField(className, mName, slotType, member.initializer);
          }
          fields.set(mName, slotType);
          if (symKey !== null) symbolFields.set(symKey.sym, mName);
          fieldOrder.push({ name: mName, type: slotType, initializer: member.initializer });
        } else if (ts.isConstructorDeclaration(member)) {
          // A body-less constructor is an OVERLOAD SIGNATURE: type-world,
          // lowers to nothing — tsc resolved each `new` against the
          // signatures, and construction flows through the implementation's
          // ABI (its parameter types are supersets by the
          // overload-compatibility rules).
          if (!member.body) continue;
          if (ctor) L.unsupported("SC1090", member, "constructor overloads");
          // PARAMETER PROPERTIES (`constructor(public x: number)`): pure
          // sugar — the parameter declares a field and assigns it from the
          // parameter's value. Visibility (public/private/protected) and
          // readonly/override are type-world; the field is an ordinary
          // property at runtime. The field's type is the parameter's BODY
          // type (paramShape's contract: the plain T of a defaulted
          // `public x = e`, the `T | undefined` union of `public x?: T`) —
          // exactly what the ctor's body local carries, so the synthesized
          // assignment is slot-exact. Layout/inspect position and
          // assignment order are Node's, probed exactly: the fields define
          // FIRST (before every declared field, as undefined), and the
          // assignments run after super() and the field initializers, in
          // parameter order (see paramPropInitStmts).
          for (const p of member.parameters) {
            const isParamProp = p.modifiers?.some(
              (m) =>
                m.kind === ts.SyntaxKind.PublicKeyword ||
                m.kind === ts.SyntaxKind.PrivateKeyword ||
                m.kind === ts.SyntaxKind.ProtectedKeyword ||
                m.kind === ts.SyntaxKind.ReadonlyKeyword ||
                m.kind === ts.SyntaxKind.OverrideKeyword,
            );
            if (!isParamProp) {
              // Non-keyword modifiers (parameter decorators) are rejected
              // by tsc under standard decorators; defensive.
              if (p.modifiers?.length) L.unsupported("SC1090", p, "this parameter form");
              continue;
            }
            // tsc rejects binding patterns (TS1187) and rest params
            // (TS1317) as parameter properties; defensive.
            if (!ts.isIdentifier(p.name) || p.dotDotDotToken) {
              L.unsupported("SC1090", p, "this parameter property form");
            }
            const name = (p.name as ts.Identifier).text;
            const shape = L.paramShape(p);
            const type = shape.bodyType ?? shape.type;
            if (type.kind === "void") L.badType(p.name, L.typeOf(p.name));
            // The class-field dyn rule verbatim: a dyn parameter property is
            // a boxed dyn slot, like a dyn declared field.
            // `override x` (and any same-named inherited member) would
            // redeclare a base slot — the declared-field rule verbatim.
            if (fields.has(name)) {
              // A parameter property that REDECLARES an inherited slot at
              // the slot's own type (`constructor(m, public readonly name:
              // MessageName)` over Error's string `name`) is the same
              // assignment `this.name = name` into the inherited slot, no
              // new slot. Node's transform also [[Define]]s the field to
              // undefined right after super(); that reset is invisible
              // when no instance field initializer runs before the
              // assignment can read it (paramPropResetIsDead).
              if (!typeEquals(type, fields.get(name)!) || !paramPropResetIsDead(L, decl)) {
                L.unsupported("SC1090", p.name, "redeclaring inherited fields");
              }
              redeclaredParamProps.add(name);
            }
            if (L.findMethodOn(base, name)) {
              L.unsupported("SC1090", p.name, "fields shadowing inherited methods");
            }
            paramProps.push({ name, type, param: p });
          }
          ctor = member;
        } else if (ts.isMethodDeclaration(member)) {
          const mName = classMemberNameOf(L, member.name);
          if (mName === null) L.unsupported("SC1090", member, "computed method names");
          // PUBLIC generator METHODS stay fenced (virtualCall dispatch
          // over gen-spawn wrappers has no story yet); module-level
          // function* and object-literal *methods compile — and #PRIVATE
          // generator methods (`*#walk()`) compile below: privates never
          // enter vtables (a subclass redeclaration is fenced, so
          // overrideBelow can never flip), every call is a direct call the
          // emitter routes through the gen-spawn wrapper with `this` as
          // param 0 — the async-method precedent, generator form.
          // A GENERIC generator method (own type parameters) keeps the
          // fence: it owns no vtable slot and monomorphizes per call site.
          if (member.asteriskToken !== undefined && member.typeParameters !== undefined) {
            L.unsupported(
              "SC1071",
              member,
              "generic generator methods (a non-generic generator method compiles — or declare a module-level function* and call it from the method)",
            );
          }
          // An ABSTRACT method is a signature with no body — type-world,
          // except that it declares the vtable slot: calls through
          // base-typed receivers are ordinary virtual dispatch, and tsc
          // guarantees every instantiable subclass implements it (so a
          // dispatch can never land on the empty declaration). It enters
          // `methods` (marked abstract) for slot declaration and the
          // override-exactness rule; no module function ever exists.
          if (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) {
            // A GENERIC abstract method has no body to monomorphize —
            // per-call-site instantiation needs a nearest declarer WITH a
            // body, which an abstract declaration never has.
            if (member.typeParameters !== undefined) {
              L.unsupported(
                "SC1090",
                member,
                "abstract generic methods (generic methods monomorphize from the nearest declaration's body, and an abstract declaration has none)",
              );
            }
            const { shapes, ret } = abstractMemberSignature(L, member);
            if (fields.has(mName)) {
              L.unsupported("SC1090", member.name, "methods shadowing inherited fields");
            }
            if (findGenericMethodOn(L, base, mName)) {
              L.unsupported(
                "SC1090",
                member.name,
                `overriding the inherited generic method '${mName}' with a non-generic method (generic methods dispatch statically and would never reach this override)`,
              );
            }
            // Abstract re-declarations keep the overridden ABI exactly,
            // like any override (a concrete implementation below must
            // agree with BOTH, which exactness makes one constraint).
            const overridden = L.findMethodOn(base, mName);
            if (
              overridden &&
              (overridden.sig.params.length !== shapes.length ||
                !overridden.sig.params.every((p, i) => typeEquals(p.type, shapes[i]!.type)) ||
                !typeEquals(overridden.sig.ret, ret))
            ) {
              L.unsupported(
                "SC1090",
                member.name,
                "overriding a method with a different signature (parameter and return types must match the base declaration exactly)",
              );
            }
            methods.set(mName, { params: shapes, ret, abstract: true });
            continue;
          }
          // A body-less method is an OVERLOAD SIGNATURE (abstract methods
          // collected above): type-world, exactly the constructor story.
          if (!member.body) continue;
          // GENERIC methods (own type parameters): collected aside — never
          // in `methods` (no single ABI signature, no vtable slot); bodies
          // lower per call-site instantiation as `%C.m%n`. Mixing generic
          // and non-generic declarations of one name across the hierarchy
          // fences (the two dispatch worlds — static per-instantiation
          // calls vs vtable slots — cannot see each other's overrides).
          if (member.typeParameters !== undefined) {
            if (fields.has(mName)) {
              L.unsupported("SC1090", member.name, "methods shadowing inherited fields");
            }
            if (findGenericMethodOn(L, base, mName)) {
            // A generic method owns no vtable slot, so every call resolves
            // on the receiver's STATIC class and `genericOverrideBelow` is
            // the only thing that catches a call which could land on this
            // override. That query reads `subclasses`, which is complete
            // only for classes collected in collectProgram's declaration
            // window -- a class EXPRESSION, or a class declared inside a
            // function body, registers when its containing statement
            // lowers, and a call compiled before that point already chose
            // the base's body. Refuse rather than answer, by name: the
            // alternative is a program that prints the base's answer where
            // Node prints the override's, at exit 0.
            if (!L.collectingClassDecls) {
              L.unsupported(
                "SC1090",
                member.name,
                `overriding the inherited generic method '${mName}' from a class expression or a class declared inside a function (generic methods dispatch statically, and this class is collected too late for calls already compiled to see it -- declare the class at module top level)`,
              );
            }
            }
            if (L.findMethodOn(base, mName)) {
              L.unsupported(
                "SC1090",
                member.name,
                `overriding the inherited method '${mName}' with a generic method (generic methods dispatch statically, so the base's vtable slot could never reach this override)`,
              );
            }
            collectGenericMember(member, false);
            continue;
          }
          // Async METHODS collect like any method, JavaScript source or TypeScript: the body is an async IrFunction (fiber
          // spawn wrapper, `this` as param 0), a direct call the emitter routes through that wrapper, and a VIRTUAL call the
          // same wrapper by way of the synthesized vtable entry `%C.m%vt` (vtThunkKind). (They used to be skipped in
          // JavaScript classes, so every call fenced as having no compiled implementation.)
          // IMPLICIT-ANY monomorphization (npm-static JS): a method whose
          // signature carries bindable untyped params collects like a
          // GENERIC method — into genericMethods, no vtable slot, one
          // instance per call-site type tuple (the untyped params ARE the
          // type parameters; see lower-calls' implicit section). DECLINES
          // (falls through to the normal all-dyn ABI) wherever the two
          // dispatch worlds could meet: an inherited VTABLE declaration of
          // the name (the override belongs on the slot), a shadowed field,
          // or a generic-class instantiation's member.
          //
          // An inherited GENERIC declaration is NOT such a meeting: neither
          // end owns a vtable slot, so both dispatch statically and the
          // whole family stays in one world. Overriding it collects here
          // too — `genericOverrideBelow` is what keeps that sound, fencing
          // by name at any call whose receiver's runtime class could be the
          // subclass without the static type proving it (see
          // lowerClassGenericMethodCall). This is the shape mysql2's
          // `PoolConnection.end(callback)` over `BaseConnection.end(callback)`
          // has, and every JS class hierarchy that overrides an untyped
          // method has it.
          if (
            implicitMonoFile(decl.getSourceFile()) &&
            ts.isIdentifier(member.name) &&
            inst === undefined && decl.typeParameters === undefined &&
            !fields.has(member.name.text) &&
            !L.findMethodOn(base, member.name.text) &&
            // A stream's underscore method is called by the RUNTIME (ws's Receiver._write): no call site instantiates it.
            !isStreamHookMethod(base, member.name.text)
          ) {
            const implicit = implicitAnyParamSymbolsOf(L, member);
            if (implicit && findGenericMethodOn(L, base, member.name.text)) {
            // A generic method owns no vtable slot, so every call resolves
            // on the receiver's STATIC class and `genericOverrideBelow` is
            // the only thing that catches a call which could land on this
            // override. That query reads `subclasses`, which is complete
            // only for classes collected in collectProgram's declaration
            // window -- a class EXPRESSION, or a class declared inside a
            // function body, registers when its containing statement
            // lowers, and a call compiled before that point already chose
            // the base's body. Refuse rather than answer, by name: the
            // alternative is a program that prints the base's answer where
            // Node prints the override's, at exit 0.
            if (!L.collectingClassDecls) {
              L.unsupported(
                "SC1090",
                member.name,
                `overriding the inherited generic method '${member.name.text}' from a class expression or a class declared inside a function (generic methods dispatch statically, and this class is collected too late for calls already compiled to see it -- declare the class at module top level)`,
              );
            }
            }
            if (implicit) {
              genericMethods.set(member.name.text, {
                decl: member,
                baseName: member.name.text,
                qualifiedName: `%${className}.${member.name.text}`,
                typeParams: [],
                instances: new Map(),
                implicitParams: implicit,
              });
              continue;
            }
          }
          const sigOfMember = L.lambdaSignature(member);
          let shapes = sigOfMember.shapes;
          const ft = sigOfMember.funcType;
          // A method whose body reads `arguments`: one dynRest shape carries
          // the whole argument list (the declared parameters, if any, leave
          // the ABI and re-bind off it in the prologue) — the same form a
          // function declaration takes.
          let methodArgsBound = false;
          if (
            isJsSourceFile(member.getSourceFile()) && !shapes.some((s) => s.mode === "dynRest") &&
            bodyReadsArguments(member)
          ) {
            methodArgsBound = member.parameters.length > 0;
            shapes = [...shapes, { type: DYN, mode: "dynRest" }];
          } else if (
            isJsSourceFile(member.getSourceFile()) && !shapes.some((s) => s.mode === "dynRest") &&
            ts.isIdentifier(member.name) && overrideBelowOfKind(L, decl, member.name.text, "args")
          ) {
            // A FIXED-arity method with a VARIADIC override below it: the slot
            // must carry the whole argument list, or the override's `arguments`
            // would see the base's padded arity. The method takes the same
            // arguments-bound form a method that reads `arguments` takes, so its
            // declared names re-bind off the list in the prologue. The rebinding
            // is exact only for parameters whose values are dyn (no typed
            // re-check, no default, no rest), so any other spelling fences here.
            const unbindable = member.parameters.find((p) =>
              !ts.isIdentifier(p.name) || p.dotDotDotToken !== undefined || p.initializer !== undefined ||
              (ts.isIdentifier(p.name) && p.name.text === "this") ||
              (L.checker.getTypeAtLocation(p.name).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0);
            if (unbindable !== undefined) {
              L.unsupported(
                "SC1090",
                member.name,
                `a method with a variadic override below it (a subclass reads 'arguments' where this method declares a fixed parameter list) — its declared parameters must be untyped to re-bind off the argument list; '${mName}' declares a typed, defaulted or rest parameter`,
              );
            }
            methodArgsBound = member.parameters.length > 0;
            shapes = [{ type: DYN, mode: "dynRest" }];
          }
          // A method whose JS body returns nothing, with a subclass override that
          // returns a value: the slot answers the value (dyn, the `unknown` a
          // base-typed reader gets), and a call the base body answers is undefined.
          if (
            ft.ret.kind === "void" && isJsSourceFile(member.getSourceFile()) &&
            ts.isIdentifier(member.name) && overrideBelowOfKind(L, decl, member.name.text, "value")
          ) {
            ft.ret = DYN;
          }
          if (fields.has(mName)) {
            if (base !== null && inheritedShadowSlot(base, mName)) ownOverInheritedSlot.add(mName);
            else L.unsupported("SC1090", member.name, "methods shadowing inherited fields");
          }
          if (findGenericMethodOn(L, base, mName)) {
            L.unsupported(
              "SC1090",
              member.name,
              `overriding the inherited generic method '${mName}' with a non-generic method (generic methods dispatch statically and would never reach this override)`,
            );
          }
          // Symbol-slot return refinement, INHERITED slots (own ctor-declared
          // slots refine in the post-scan pass below — the constructor hasn't
          // been scanned yet here, but base slots are already in
          // symbolFields/fields). Doing it before the exactness check keeps
          // a derived override of a refined base method agreeing.
          if (ft.ret.kind === "dyn") {
            const refined = symbolSlotReturnType(L, member, symbolFields, fields);
            if (refined) ft.ret = refined;
          }
          // Overrides keep the EXACT overridden ABI signature. tsc's method
          // bivariance would let a narrowed parameter type through, and a
          // vtable-dispatched call could then hand the override a base
          // instance it reads out-of-bounds fields from — exactness keeps
          // every slot sound (covariant returns can come later). Comparing
          // ABI types only (not modes) is deliberate: call sites complete
          // against the STATIC receiver's shape, so `m(x?: number)` and
          // `m(x: number | undefined)` interchange soundly in overrides.
          const overridden = L.findMethodOn(base, mName);
          if (overridden?.declarer.builtinError) {
            // Error.prototype.toString is a runtime implementation with no
            // vtable slot — calls to it are direct, so an override could
            // never be reached through a base-typed receiver.
            L.unsupported(
              "SC1090",
              member.name,
              `overriding the builtin Error method '${mName}'`,
            );
          }
          // The signature the VTABLE SLOT is spelled at is the ROOT-most
          // declaration's, not the nearest one's — under exactness they are
          // the same class, and where a middle class widened they are not.
          // Fitting the override to the slot is what makes a vtable entry
          // possible; whether a call at some INTERMEDIATE static type can
          // still dispatch is the call site's question (lowerObjectMethodCall
          // fences a virtual call whose static view disagrees with the slot).
          const slotSig = slotMethodOn(L, base, mName);
          if (slotSig && overrideSlotFit(L, slotSig.sig, { params: shapes, ret: ft.ret }) === null) {
            L.unsupported(
              "SC1090",
              member.name,
              "overriding a method with a different signature (parameters must match the base declaration exactly, except for trailing optional ones the override adds; the return type must match, be a narrower one (a subclass, or an arm of the base's union), or be a value the base's 'unknown' can hold)",
            );
          }
          const asyncMember =
            member.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
          // ASYNC METHODS DISPATCH VIRTUALLY. An async method's module
          // function `%C.m` is the FIBER BODY: it returns the promise's
          // INNER type and, called directly, would run on the caller's
          // stack. So it is not what a vtable slot may hold — the slot's
          // signature returns the PROMISE, and the thing spelled at it is
          // the emitted spawn wrapper. vtThunkFn synthesizes `%C.m%vt` for
          // exactly that: one call of `%C.m` (which callTargetC routes
          // through `sc_as_%C.m`, spawning the fiber and answering the
          // promise), typed at the slot. Direct and `super` calls keep
          // targeting `%C.m` and are untouched.
          //
          // Nothing here has to agree about async-ness across the chain:
          // an `async m(): Promise<T>` and a plain `m(): Promise<T>` have
          // the SAME slot ABI, so either may override the other — only the
          // async side needs the thunk, and the choice is per class.
          // A #private GENERATOR method carries its channels on the sig:
          // the body lowers as a generator IrFunction (`this` as param 0),
          // and every call — direct by construction — enters through the
          // emitted gen-spawn wrapper, answering the suspended generator.
          if (member.asteriskToken !== undefined) {
            // The flavour must match the declaration: an async generator
            // answers an AsyncGenerator, a sync one a Generator. An async
            // generator also names the result record its settle thunk is
            // typed by (genResultRecord already interned it: mapType
            // required it before answering asyncGenerator).
            const wantGen = asyncMember ? "asyncGenerator" : "generator";
            if (ft.ret.kind !== wantGen) L.badType(member.name, L.typeOf(member.name));
            const rec = ft.ret.kind === "asyncGenerator" ? genResultRecord(ft.ret.yieldT, ft.ret.retT, L.shapes, L.unions) : null;
            if (ft.ret.kind === "asyncGenerator" && !rec) throw new Error("lowerer bug: mapped generator without a result record");
            methods.set(mName, {
              params: shapes,
              ret: ft.ret,
              gen: {
                yieldT: ft.ret.yieldT,
                nextT: ft.ret.nextT,
                ...(rec ? { resultShapeId: rec.shapeId } : {}),
              },
            });
          } else {
            methods.set(mName, {
              params: shapes,
              ret: ft.ret,
              ...(asyncMember ? { async: true as const } : {}),
              ...(methodArgsBound ? { argsBound: true as const } : {}),
            });
          }
          // Overrides keep the inherited ABI exactly, so only non-override
          // methods may still refine once the ctor scan runs.
          if (ft.ret.kind === "dyn" && !overridden) {
            dynRetMethods.set(mName, member);
          }
        } else if (ts.isGetAccessor(member) || ts.isSetAccessor(member)) {
          // Accessors are methods with property syntax: `get x()` collects
          // as the method entry "get:x" (a name no user identifier can
          // spell, so it can never collide with a real method) and `set x`
          // as "set:x" — every downstream mechanism (override exactness,
          // whole-program devirtualization, vtable slots, may-throw) then
          // applies verbatim, with the get and set halves independent.
          const isGet = ts.isGetAccessor(member);
          // #private accessors collect as "get:#x"/"set:#x" — the same
          // reserved spelling, one more unspellable segment. COMPUTED names
          // resolve exactly as method names do (classMemberNameOf: a
          // constant-folding string key, a well-known-Symbol slot, or a
          // global-registry `sym.for:` slot) — this branch used to demand a
          // bare identifier and refuse every computed accessor, where the
          // method branch two hundred lines up had folded them since the
          // object-literal key machinery landed.
          const accessorProp = classMemberNameOf(L, member.name);
          if (accessorProp === null) {
            L.unsupported("SC1090", member, "computed accessor names");
          }
          // ABSTRACT accessors are the abstract-method story with property
          // syntax: body-less by definition, they enter `methods` (marked
          // abstract) as their "get:x"/"set:x" halves — slot declaration
          // and override exactness verbatim; no module function exists.
          const abstractAccessor =
            ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true;
          if (!member.body && !abstractAccessor) L.unsupported("SC1090", member, "bodyless accessors");
          const prop = accessorProp;
          const mName = `${isGet ? "get" : "set"}:${prop}`;
          // `name` on an ERROR-ROOTED class is ScrError's FIRST slot, not a
          // field this accessor collides with. The collision is OURS: the
          // runtime lays Error out as [name, message, %code] and %Error's
          // fields map carries `name`, so `fields` inherits it — where tsc
          // sees no class field at all, because `Error.name` reaches
          // TypeScript through `interface Error`. Every Error hierarchy in
          // the wild spells its display name `override get name() { return
          // 'X' }` (bson's four, mongodb's thirty), and the fence took the
          // whole class, and with it every subclass.
          //
          // A CONSTANT getter and a stamped slot are the same observable
          // object: `e.name` reads the constant through the subclass type
          // AND through every `Error` view (one memory, the routesErrorCode
          // precedent), `String(e)` reads it through the runtime's
          // toString, and the enumerability difference — Node's accessor
          // sits on the prototype, a slot does not — is invisible because
          // an %Error-rooted class is denied a member table (Object.keys
          // and JSON.stringify both fence). The stamp goes to the FRONT of
          // fieldOrder: Node installs the getter on the prototype before
          // any instance exists, so an own field initializer reading
          // `this.name` must already see it.
          //
          // WRITES are the one divergence — Node throws TypeError at
          // `(e as Error).name = x` (accessor, no setter) where the slot
          // would store — so the routing is off for any program that
          // contains such a write (programWritesErrorName). A getter with a
          // sibling setter is a real accessor pair, not a constant, and
          // keeps the fence too.
          if (
            isGet &&
            prop === "name" &&
            errorRootedBase &&
            !abstractAccessor &&
            member.body !== undefined &&
            typeEquals(fields.get("name") ?? VOID, STRING) &&
            !decl.members.some((m) => ts.isSetAccessor(m) && classMemberNameOf(L, m.name) === "name") &&
            !programWritesErrorNameOn(L, decl)
          ) {
            const lit = constStringReturnOf(member.body);
            if (lit !== null) {
              fieldOrder.unshift({ name: "name", type: STRING, initializer: lit, redeclared: true });
              continue;
            }
          }
          if (fields.has(prop)) {
            // tsc rejects field/accessor mixing (TS2610/2611); defensive.
            L.unsupported("SC1090", member.name, "accessors sharing a name with a field");
          }
          let sig: { params: ParamShape[]; ret: IrType };
          if (isGet) {
            const ret = L.declaredReturnType(member, member.name);
            if (ret.kind === "void") L.badType(member.name, L.typeOf(member.name));
            sig = { params: [], ret };
          } else {
            // tsc rejects optional/default/rest setter params (TS1051-53).
            sig = { params: L.paramShapes(member.parameters), ret: VOID };
          }
          // One property, TWO independent halves. tsc (5.1+) admits get/set
          // pairs with unrelated annotated types -- `get session():
          // ClientSession | undefined` beside `set session(s: ClientSession)`
          // is the write-a-value / read-back-maybe idiom, and mongodb's
          // AbstractOperation is built on it.
          //
          // There is NO shared slot to disagree about. An accessor collects
          // as the two METHODS "get:p" and "set:p", each with its own
          // signature and its own vtable entry, and the property's storage is
          // whatever the accessor BODIES touch (`this._session` -- a declared
          // field, with its own single type). A read is a call of the getter
          // and yields the getter's return type; a write is a call of the
          // setter and consumes the setter's parameter type. Neither half
          // ever reads the other's type off the instance.
          //
          // What DID assume they agree is the FieldTarget the read and the
          // write paths share: one `fieldType`, used both to type the read
          // and to coerce the right-hand side of a write. Divergent halves
          // there would hand a `T | undefined` (a TAGGED union value) to a
          // setter whose parameter is a bare `T` -- the wrong-representation
          // write this fence stood in front of. The target now carries the
          // write type beside the read type (writeTypeOf), so each path
          // consults its own half and the fence has nothing left to guard.
          //
          // Compound assignment is the one spelling that needs BOTH in one
          // expression (read, combine, write); it keeps a fence of its own,
          // named at the site.
          // Same exactness rule as methods — an accessor override keeps
          // the overridden accessor's type (getter return / setter param).
          const overridden = L.findMethodOn(base, mName);
          if (
            overridden &&
            (overridden.sig.params.length !== sig.params.length ||
              !overridden.sig.params.every((p, i) => typeEquals(p.type, sig.params[i]!.type)) ||
              !typeEquals(overridden.sig.ret, sig.ret))
          ) {
            L.unsupported(
              "SC1090",
              member.name,
              "overriding an accessor with a different type (the property type must match the base declaration exactly)",
            );
          }
          methods.set(mName, abstractAccessor ? { ...sig, abstract: true } : sig);
          // Abstract accessors stay OUT of accessorNodes: they are erased
          // at runtime (nothing shadows an inherited pair, nothing needs a
          // synthesized throwing setter) — the partial-override analysis
          // below reasons about accessors that EXIST on the instance.
          if (!abstractAccessor) accessorNodes.set(mName, member);
        } else if (ts.isIndexSignatureDeclaration(member)) {
          L.unsupported("SC1090", member, "index signatures");
        } else if (!ts.isSemicolonClassElement(member)) {
          L.unsupported("SC1090", member, `syntax '${ts.SyntaxKind[member.kind]}'`);
        }
      }

      // Parameter properties join the shape FIRST among own fields —
      // Node's transform hoists their definitions above every declared
      // field (probed: `constructor(public x, private w)` after a declared
      // `z` still prints `{ x, w, z }`), so layout/inspect order follows.
      // No definite-assignment analysis applies: the constructor assigns
      // them unconditionally (paramPropInitStmts).
      if (paramProps.length > 0) {
        // `code` routes onto ScrError's inherited slot from a PARAMETER
        // property too, by the same rule and into the same slot — the two
        // spellings of "an Error subclass carrying a code" must not
        // disagree about which memory holds it. Same shape as the declared
        // field: no own slot, and paramPropInitStmts' unconditional
        // assignment writes the prefix slot (which is also why this needs
        // no definite-assignment note — the constructor always assigns).
        const ppRoutesCode = (pp: { name: string; type: IrType }): boolean =>
          errorRootedBase && pp.name === "code" && !fields.has("code") && typeEquals(pp.type, STRING);
        for (const pp of paramProps) {
          if (ppRoutesCode(pp)) routesErrorCode = true;
        }
        const ppRouted = routesErrorCode ? paramProps.some((pp) => pp.name === "code") : false;
        for (const pp of paramProps) fields.set(pp.name, pp.type);
        fieldOrder.unshift(...paramProps.map((pp) =>
          (ppRouted && pp.name === "code") || redeclaredParamProps.has(pp.name)
            ? { name: pp.name, type: pp.type, initializer: undefined, redeclared: true as const }
            : { name: pp.name, type: pp.type, initializer: undefined }));
      }

      // The deferred definite-assignment check: a field on the unguarded
      // list passes only with an unconditional `this.x = ...` at the
      // constructor's TOP LEVEL — the same standard the JS-class path
      // below applies to constructor-declared fields. Anything less
      // (conditional branches, assignment in a method, no constructor at
      // all) leaves a window where Node reads undefined and these layouts
      // would read zeroed memory, so it fences instead.
      // A LIFTED LOCAL CLASS that reads enclosing locals (liftedLocalClasses,
      // lower-modules.ts): one hidden field per captured binding, set from
      // hidden trailing constructor parameters. The bindings are never
      // written, so the stored VALUE is the binding.
      let captures: { sym: ts.Symbol; field: string; type: IrType }[] | undefined;
      const evalPlan = ts.isClassExpression(decl) ? L.evalClassPlans.get(decl) : undefined;
      if (evalPlan !== undefined) {
        // A per-evaluation class: ONE hidden field holding the evaluation object.
        const clsT: IrType = { kind: "object", className: evalPlan.staticName };
        fields.set("%cls", clsT);
        fieldOrder.push({ name: "%cls", type: clsT, initializer: undefined });
        captures = [{ sym: EVAL_ENV_SYM, field: "%cls", type: clsT }];
      } else if (ts.isClassDeclaration(decl) && L.localClassCaptures.has(decl)) {
        captures = [];
        L.localClassCaptures.get(decl)!.forEach((cs, i) => {
          const csT = L.checker.getTypeOfSymbolAtLocation(cs, decl);
          const mapped = L.mapTypeOf(csT) ?? dynFallbackType(L, decl, csT);
          if (!mapped || mapped.kind === "void") L.badType(decl, csT);
          const field = `%cap${i}.${cs.name}`;
          fields.set(field, mapped);
          fieldOrder.push({ name: field, type: mapped, initializer: undefined });
          captures!.push({ sym: cs, field, type: mapped });
        });
      }
      const deferredInitFields = new Set<string>(base?.deferredInitFields ?? []);
      const nullableFields = new Set<string>(base?.nullableFields ?? []);
      for (const name of armedRedeclares) deferredInitFields.add(name);
      for (const name of placeholderFields) deferredInitFields.add(name);
      const collectedFields = new Set<string>(base?.collectedFields ?? []);
      const shadowFields = new Set<string>();
      const shadowReadsThis = new Set<string>();
      const absentTrackedFields = new Set<string>(base?.absentTrackedFields ?? []);
      const absentInitFields = new Set<string>(base?.absentInitFields ?? []);
      if (unguardedFields.length > 0) {
        const topAssigned = new Set<string>();
        // ORDER: the top-level assignment guards the field only when nothing
        // that runs BEFORE it can read the field. Zeroed memory is what an
        // earlier read sees (Node says undefined), so a field whose first
        // top-level assignment is preceded by a statement that mentions
        // `this` (a method call, a read), by a `super(...)` call whose base
        // constructor calls through `this`, or by an initializer of this
        // class that mentions `this`, is deferred (widened) instead.
        const mentionsThis = (n: ts.Node): boolean =>
          n.kind === ts.SyntaxKind.ThisKeyword || ts.forEachChild(n, (c) => (mentionsThis(c) ? true : undefined)) === true;
        const initializerReadsThis = decl.members.some(
          (m) => ts.isPropertyDeclaration(m) && !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) &&
            m.initializer !== undefined && mentionsThis(m.initializer),
        );
        const baseCtorCallsThis = (): boolean => {
          const bdecl = base?.decl;
          if (!bdecl) return false;
          const bctor = bdecl.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && m.body !== undefined);
          let hit = false;
          const visit = (n: ts.Node): void => {
            if (hit) return;
            if (ts.isCallExpression(n) && mentionsThis(n.expression)) { hit = true; return; }
            ts.forEachChild(n, visit);
          };
          if (bctor?.body) visit(bctor.body);
          return hit || bdecl.members.some((m) => ts.isPropertyDeclaration(m) && m.initializer !== undefined && mentionsThis(m.initializer));
        };
        let earlyRead = initializerReadsThis;
        for (const stmt of ctor?.body?.statements ?? []) {
          if (
            ts.isExpressionStatement(stmt) &&
            ts.isBinaryExpression(stmt.expression) &&
            stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(stmt.expression.left) &&
            stmt.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            if (!earlyRead && !topAssigned.has(stmt.expression.left.name.text)) topAssigned.add(stmt.expression.left.name.text);
            if (mentionsThis(stmt.expression.right)) earlyRead = true;
          } else if (
            ts.isExpressionStatement(stmt) &&
            ts.isBinaryExpression(stmt.expression) &&
            stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isElementAccessExpression(stmt.expression.left) &&
            stmt.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
            uniqueSymbolKeyOf(L, stmt.expression.left.argumentExpression) !== null
          ) {
            const slot = symbolFields.get(uniqueSymbolKeyOf(L, stmt.expression.left.argumentExpression)!.sym);
            if (!earlyRead && slot !== undefined) topAssigned.add(slot);
            if (mentionsThis(stmt.expression.right)) earlyRead = true;
          } else if (
            ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression) &&
            stmt.expression.expression.kind === ts.SyntaxKind.SuperKeyword
          ) {
            if (baseCtorCallsThis() || stmt.expression.arguments.some(mentionsThis)) earlyRead = true;
          } else if (mentionsThis(stmt)) {
            earlyRead = true;
          }
        }
        for (const f of unguardedFields) {
          if (topAssigned.has(f.name)) continue;
          // DEFERRED INITIALIZATION (the Output.initialize idiom —
          // `stream!: T` assigned inside a method the constructor calls):
          // the slot becomes the undefined-armed union — allocation writes
          // the interned undefined (Node's pre-assignment value), writes
          // wrap, and reads CHECKED-extract the declared type, trapping a
          // genuinely-unassigned read with the catchable TypeError.
          // Only single-arm declared types take the deferral (the checked
          // extraction targets one arm); union-typed `!` fields keep the
          // fence.
          const declared = fields.get(f.name);
          const armable =
            declared !== undefined && !isUnitType(declared) &&
            declared.kind !== "jsval" && declared.kind !== "dyn" &&
            declared.kind !== "map" && declared.kind !== "generator" && declared.kind !== "void" &&
            declared.kind !== "caught";
          const armed = armable ? (declared.kind === "union" ? L.unionWithUndefinedArm(declared) : L.withUndefinedArm(declared)) : null;
          if (armed !== null && armed.kind === "union") {
            fields.set(f.name, armed);
            const fo = fieldOrder.find((x) => x.name === f.name);
            if (fo) fo.type = armed;
            deferredInitFields.add(f.name);
            continue;
          }
          // A Map/Set slot cannot be a union arm: it stays the plain
          // pointer, and NULL (zeroed memory) is the pre-assignment state.
          if (declared !== undefined && (declared.kind === "map" || declared.kind === "set" || declared.kind === "generator")) {
            nullableFields.add(f.name);
            continue;
          }
          L.unsupported("SC1090", f.node, f.why);
        }
      }

      // Partial overrides of an inherited accessor pair. JS gives the
      // derived class ONE own accessor property that SHADOWS the whole
      // inherited pair — the missing half does NOT resolve to the base's
      // (verified against Node):
      //   - getter-only override where the chain has a setter: a write
      //     through a base-typed reference (tsc-clean — the base has a
      //     setter) throws TypeError at runtime. Matched exactly: a
      //     synthesized throwing setter fills the derived class's slot.
      //   - setter-only override where the chain has a getter: a read
      //     through a base-typed reference yields undefined — a value
      //     these property types cannot represent. Rejected.
      const throwingSetters: string[] = [];
      for (const [mName, node] of accessorNodes) {
        const prop = mName.slice(4);
        if (mName.startsWith("get:") && !accessorNodes.has(`set:${prop}`)) {
          // An ABSTRACT inherited setter is erased at runtime — there is
          // no accessor pair to shadow, so no throwing setter to
          // synthesize (tsc makes an instantiable class implement it, and
          // that implementation shadows nothing either).
          const baseSet = L.findMethodOn(base, `set:${prop}`);
          if (baseSet && baseSet.sig.abstract !== true) {
            if (!typeEquals(baseSet.sig.params[0]!.type, methods.get(mName)!.ret)) {
              // Unreachable when the base pair agrees (induction through
              // the exactness rule); a base setter-only + new getter of a
              // different type would break the slot signature.
              L.unsupported("SC1090", node.name, "accessors whose getter and inherited setter types differ");
            }
            methods.set(`set:${prop}`, { params: [baseSet.sig.params[0]!], ret: VOID });
            throwingSetters.push(prop);
          }
        }
        if (mName.startsWith("set:") && !accessorNodes.has(`get:${prop}`)) {
          // The abstract-inherited-getter case is the same erasure story.
          const baseGet = L.findMethodOn(base, `get:${prop}`);
          if (baseGet && baseGet.sig.abstract !== true) {
            L.unsupported(
              "SC1090",
              node.name,
              `overriding only the setter of an inherited accessor pair (JS shadows the inherited getter — reads of '${prop}' would yield undefined; declare the getter too)`,
            );
          }
        }
      }

      // JavaScript classes declare fields by ASSIGNMENT: `this.x = v` in
      // the constructor IS the declaration (checkJs infers the property —
      // its type is the checker's, exactly like an annotated field). The
      // supported form is a definite assignment at the constructor's TOP
      // LEVEL, in source order — the layout is then as fixed as a TS field
      // list and the assignment itself doubles as the initializer (fields
      // are zero until the ctor body runs, same as TS's ctor-assigned
      // declared fields). Properties the checker infers from anywhere else
      // (conditional branches, methods) would be readable before any
      // assignment ran — the zeroed-memory trap a TS declaration order
      // forbids via strictPropertyInitialization — so they keep a named
      // fence instead of a silent undefined.
      if (isJsSourceFile(decl.getSourceFile())) {
        // Named classes (declarations and self-binding expressions) resolve
        // by name; the nameless default-export declaration by its module's
        // default-export symbol.
        const classSym = decl.name ? L.checker.getSymbolAtLocation(decl.name) : ts.isClassDeclaration(decl) ? declSymbolOf(L, decl) : undefined;
        const instType = classSym ? L.checker.getDeclaredTypeOfSymbol(classSym) : undefined;
        // LATE-BOUND properties (the checker's `__@name@id` spelling —
        // `this[kLimit] = v` where kLimit is a unique symbol const) by
        // their KEY symbol: the scan below needs the checker's property
        // type (tsc types computed declarations with unique-symbol keys
        // statically, exactly like named ones) but getSymbolAtLocation
        // answers null on element-access declaration sites, so the link
        // goes through the key.
        const lateBoundByKey = new Map<ts.Symbol, ts.Symbol>();
        for (const p of instType ? L.checker.getPropertiesOfType(instType) : []) {
          if (!p.name.startsWith("__@")) continue;
          const keySym = lateBoundKeySymOf(L, p);
          if (keySym) lateBoundByKey.set(keySym, p);
        }
        if (ctor?.body) {
          for (const stmt of ctor.body.statements) {
            const lhs =
              ts.isExpressionStatement(stmt) &&
              ts.isBinaryExpression(stmt.expression) &&
              stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
                ? stmt.expression.left
                : null;
            if (
              lhs && ts.isPropertyAccessExpression(lhs) &&
              lhs.expression.kind === ts.SyntaxKind.ThisKeyword
            ) {
              const assign = lhs;
              const name = assign.name.text;
              // Later assignments to an already-declared field (own or
              // inherited) are writes, not declarations.
              if (fields.has(name)) continue;
              if (methods.has(name) || L.findMethodOn(base, name)) {
                // An OWN function-valued property shadowing a prototype
                // method: the slot is the undefined-armed function type
                // (the property does not exist until the constructor's
                // write runs, and enumeration skips it while absent), and
                // calls through the class family test the slot before
                // taking the method (lowerShadowedMethodCall).
                // The slot takes the ASSIGNED function's own type (its checker
                // type, the checked-dynamic fallback for untyped pieces), not
                // the shadowed method's.
                const shRhs = ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression) ? stmt.expression.right : undefined;
                const shT = shRhs ? L.checker.getTypeAtLocation(shRhs) : undefined;
                const shMapped = shT ? (L.mapTypeOf(shT) ?? dynFallbackType(L, assign, shT)) : null;
                const shArmed = shMapped !== null && shMapped.kind === "func" ? L.withUndefinedArmOf(shMapped) : null;
                const shBase = L.findMethodOn(base, name);
                if (
                  shArmed === null || methods.has(`get:${name}`) || methods.has(`set:${name}`) ||
                  // Only a method INHERITED from a base class: a class that
                  // declares the method itself and assigns over it has two
                  // implementations to merge in one slot.
                  methods.has(name) || shBase === null || shBase.sig.abstract === true ||
                  shBase.sig.async === true ||
                  shBase.sig.params.some((p) => p.mode !== "required")
                ) {
                  L.unsupported("SC1090", assign, "constructor-assigned fields shadowing methods (only a function assigned over a method inherited from a base class)");
                }
                const shFn = shMapped!;
                if (
                  shFn.kind !== "func" || shFn.params.length !== shBase.sig.params.length ||
                  !shFn.params.every((pt, i) => typeEquals(pt, shBase.sig.params[i]!.type))
                ) {
                  L.unsupported("SC1090", assign, `constructor-assigned function with other parameters than the inherited method '${name}'`);
                }
                // The class now overrides the method: a synthesized
                // `%C.m` picks the own property when set and the inherited
                // implementation otherwise (shadowMethodFn), so typed
                // calls, base-typed receivers and boxed dispatch all follow
                // the one vtable entry.
                methods.set(name, { params: shBase.sig.params, ret: shBase.sig.ret });
                fields.set(name, shArmed);
                fieldOrder.push({ name, type: shArmed, initializer: undefined });
                collectedFields.add(name);
                absentTrackedFields.add(name);
                shadowFields.add(name);
                if (shRhs === undefined || !(ts.isArrowFunction(shRhs) || ts.isFunctionExpression(shRhs)) || functionBodyNamesThis(shRhs)) shadowReadsThis.add(name);
                continue;
              }
              const sym = L.checker.getSymbolAtLocation(assign);
              const t = sym ? L.checker.getTypeOfSymbol(sym) : undefined;
              // Implicit-any fields (assigned from UNTYPED ctor params —
              // countdown.js's `this.limit = limit`) take the JS checked-
              // dynamic fallback like every JS binding: the slot holds a dyn
              // box, reads validate per use, writes convert in (dynFrom).
              // TS-annotated `unknown` fields keep their fence (KEEP NARROW
              // applies where an annotation could say better).
              // ...but ONLY where a dyn box represents the inference
              // (dynBoxIsFaithful). The method scan below has admitted
              // exactly this set since it started collecting, and this
              // scan admitted EVERYTHING — so `this.m = new Map()` at the
              // constructor's top level took a dyn slot, which has no
              // method table, and answered `m.size` as `undefined` and
              // `m.set(...)` as "this.m.set is not a function" at run
              // time. Node says `0` and `1`.
              //
              // That was not just a wrong answer, it was the wrong answer
              // this fence's own REMEDY produced: `SC1090 fields assigned
              // outside the constructor's top level` refuses the same
              // `this.m = new Map()` in a method and tells the reader to
              // "assign it unconditionally at the top of the
              // constructor" — into the slot that silently misbehaves.
              // The two scans now agree in both directions, and the
              // refusal that lands here names the real blocker (Map keys
              // are limited to numbers and strings), which a JSDoc `@type`
              // on the field can answer.
              let type = t
                ? (L.mapTypeOf(t) ?? (dynBoxLosesMethodTable(L, t, assign) ? null : dynFallbackType(L, assign, t)))
                : null;
              if (!type || type.kind === "void") L.badType(assign, t ?? L.typeOf(assign));
              // A field assigned from an authored-JS parameter that the
              // param rule types DYN (`hooks = {}`: the literal types the
              // parameter `{}`, but callers pass members the empty type
              // lacks). The field takes the same checked-dynamic slot, or
              // the record type would drop the passed members (a read of
              // `this.hooks.onCreate` answered undefined).
              if (isJsSourceFile(assign.getSourceFile()) && dynShapedParamRead(L, stmt)) {
                type = DYN;
              }
              // A STATE-MACHINE slot (mysql2's `this.next = this.start`, then
              // `this.next = this.next(packet)`): the field holds methods that
              // each answer the NEXT method. The checker unrolls that
              // recursion to a finite depth and the compiled slot cannot
              // hold a value one level shallower (the call would throw 'no
              // exact lowering'), so the honest representation is the
              // checked-dynamic slot, which holds any function value.
              if (isJsSourceFile(assign.getSourceFile()) && holdsStateMachineFn(L, type) && L.dynConvertible(type)) {
                type = DYN;
              }
              // An INFERRED slot (no JSDoc claim): a candidate for the dyn pin
              // (see DynPins) if untyped code writes it another type.
              if (!hasJsDocTypeClaim(stmt) && pinnableSlot(L, type)) {
                L.noteInferredField(className, name, type, ((stmt as ts.ExpressionStatement).expression as ts.BinaryExpression).right);
              }
              // A JSDoc claim the BODY contradicts (`@type {Command}`
              // assigned `undefined` — the lazy-init idiom): the
              // representation follows the body — the field widens to the
              // undefined-armed union, so the declaring assignment and
              // every pre-init read carry Node's actual undefined.
              // Trust-but-verify: the claim never silently narrows the
              // runtime value.
              {
                const rhsT = L.typeOf(((stmt as ts.ExpressionStatement).expression as ts.BinaryExpression).right);
                const assignsUndef = (rhsT.flags & ts.TypeFlags.Undefined) !== 0;
                // A READ of the field EARLIER IN THIS CONSTRUCTOR than the
                // assignment that declares it. In Node the property does not
                // exist yet and the read answers `undefined`; a plain static
                // slot answers the calloc zero instead — measured, `0`
                // against Node's `undefined`, which is the zeroed-memory
                // trap this whole scan exists to avoid, firing inside the
                // supported form. The slot takes the undefined arm for the
                // same reason the JSDoc-contradiction case above does.
                const readsFirst =
                  ctor?.body !== undefined &&
                  ctorReadsBeforeDeclaration(ctor.body, name, assign.getStart());
                const admitsUndef =
                  type.kind === "dyn" ||
                  isUnitType(type) ||
                  (type.kind === "union" && L.armTag(type.unionId, UNDEFINED_T) >= 0);
                if ((assignsUndef || readsFirst) && !admitsUndef) {
                  const widened = L.withUndefinedArmOf(type);
                  if (widened !== null) type = widened;
                }
                // `this.f = null` anywhere in the class (a timer handle cleared in a method: mysql2's connectTimeout): the checker
                // drops null from a JavaScript field's type, but Node holds it, so the slot takes the null arm.
                if (isJsSourceFile(decl.getSourceFile()) && classChangesToAnything(decl, name) && !isUnitType(type) && type.kind !== "dyn" &&
                    !(type.kind === "union" && L.armTag(type.unionId, NULL_T) >= 0)) {
                  if (L.dynConvertible(type)) type = DYN;
                }
              }
              // A JavaScript field that starts as a parameterless function and is CALLED with arguments somewhere holds other
              // functions later (ws's `this.onerror = NOOP`, set to a handler from another module): a `() => void` slot would
              // hand that handler no argument.
              if (type.kind === "func" && type.params.length === 0 && isJsSourceFile(decl.getSourceFile()) &&
                  jsMembersCalledWithArguments(L.program).has(name) && L.dynConvertible(type)) {
                type = DYN;
              }
              fields.set(name, type);
              fieldOrder.push({ name, type, initializer: undefined });
              continue;
            }
            // `this[kLimit] = v` at the constructor's top level with a
            // STATICALLY-RESOLVABLE unique-symbol key (uniqueSymbolKeyOf's
            // contract — the countdown.js idiom): the key is a compile-time
            // identity, so the member is an ordinary hidden field of the
            // static layout under Node's inspect spelling; no runtime
            // symbol table exists. Its type is the checker's late-bound
            // property type, through the same JS checked-dynamic fallback
            // as named fields. Keys that DON'T resolve fall through to the
            // late-bound fence below.
            if (
              lhs && ts.isElementAccessExpression(lhs) &&
              lhs.expression.kind === ts.SyntaxKind.ThisKeyword
            ) {
              const key = uniqueSymbolKeyOf(L, lhs.argumentExpression);
              if (!key) continue;
              // A key already declared (own or inherited) makes later
              // assignments writes, not declarations.
              if (symbolFields.has(key.sym)) continue;
              if (fields.has(key.fieldName)) {
                // Two DISTINCT Symbol(...) consts with one description in
                // one layout would need one printable name for two slots.
                L.unsupported(
                  "SC1090",
                  lhs,
                  `distinct symbol keys sharing the printable name '${key.fieldName}' in one class`,
                );
              }
              const propSym = lateBoundByKey.get(key.sym);
              // tsgo does not synthesize the late-bound `__@name@id`
              // property for a JS `this[k] = v` declaration (the finding-5
              // family: no expando/late-bound synthesis in its stricter
              // CJS-JS modeling), so when the key found no property the
              // field's type comes from the SAME inference source 5.9.3's
              // property type did — the declaring assignment's RHS, widened.
              const rhs =
                ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)
                  ? stmt.expression.right
                  : undefined;
              const t = propSym
                ? L.checker.getTypeOfSymbol(propSym)
                : rhs
                  ? L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(rhs))
                  : undefined;
              // A slot declared as `this[k] = undefined` and assigned its real
              // value elsewhere (ws's `this[kWebSocket] = undefined`, set to
              // the owning WebSocket from another module) has no type of its
              // own: the declaring assignment says only `undefined`. It is a
              // checked-dynamic slot, which holds undefined and whatever is
              // stored later. JavaScript's `this[k] = null` says no more
              // (ws's `event[kTarget] = this`, over the constructor's null).
              const nullOnly = isJsSourceFile(decl.getSourceFile()) && t !== undefined && (t.flags & ts.TypeFlags.Null) !== 0;
              const undefOnly = nullOnly || (t !== undefined && (t.flags & ts.TypeFlags.Undefined) !== 0);
              // A JavaScript `this[k] = {}` is an open object (agent-base
              // writes members into it from its methods), exactly like the
              // dotted spelling: an empty record could not take the write.
              const openBag =
                isJsSourceFile(decl.getSourceFile()) && rhs !== undefined &&
                ts.isObjectLiteralExpression(rhs) && rhs.properties.length === 0;
              const type = undefOnly || openBag ? DYN : t ? (L.mapTypeOf(t) ?? dynFallbackType(L, lhs, t)) : null;
              if (!type || type.kind === "void") L.badType(lhs, t ?? L.typeOf(lhs));
              fields.set(key.fieldName, type);
              symbolFields.set(key.sym, key.fieldName);
              fieldOrder.push({ name: key.fieldName, type, initializer: undefined });
            }
          }
        }
        // Every OTHER inferred instance property — assigned only in
        // methods, only in conditional constructor positions, or via
        // computed keys — is undefined until its first write, which these
        // static layouts cannot represent. Named fence, at the first
        // assignment site.
        for (const p of [
          ...(instType ? L.checker.getPropertiesOfType(instType) : []),
          ...borrowedMethodProps(L, decl),
        ]) {
          if (fields.has(p.name) || methods.has(p.name)) continue;
          if (methods.has(`get:${p.name}`) || methods.has(`set:${p.name}`)) continue;
          if (base && (base.fields.has(p.name) || L.findMethodOn(base, p.name))) continue;
          const site = L.checker.declarationsOf(p).find(
            (d) =>
              ts.isPropertyAccessExpression(d) || ts.isBinaryExpression(d) ||
              ts.isElementAccessExpression(d),
          );
          if (!site) continue;
          // Late-bound properties: the ones the scan above collected are
          // real fields under their printable names — skip. The rest keep
          // a fence that names the supported form: keys that are runtime
          // identities (symbol parameters, Symbol.for consts, computed
          // descriptions) or assignments outside the constructor's top
          // level.
          if (p.name.startsWith("__@")) {
            const keySym = lateBoundKeySymOf(L, p);
            if (keySym && symbolFields.has(keySym)) continue;
            L.unsupported(
              "SC1090",
              site,
              "symbol-keyed class fields outside the supported form (a module-level `const k = Symbol('desc')` key, assigned unconditionally at the top of the constructor)",
            );
          }
          // JS classes: a property first assigned in a method or a
          // conditional constructor position holds `undefined` until the
          // write runs — exactly representable as the undefined-armed
          // union of the inferred property type, so the field COLLECTS
          // (pre-write reads answer undefined, like Node) instead of
          // poisoning the class (commander's `this.required` switch
          // assignment, `this.runningCommand` method assignment).
          // Unmappable inferences and arm-less kinds keep the fence.
          // TypeScript classes keep the loud fence too: an annotated
          // program can spell `T | undefined` itself.
          if (isJsSourceFile(decl.getSourceFile())) {
            let armed = undefArmedFieldType(L, p, site);
            // `this.f = null` anywhere in the class: the checker drops null, Node holds it (mysql2's connectTimeout) - checked-dynamic slot.
            if (armed !== null && classChangesToAnything(decl, p.name) && L.dynConvertible(armed)) armed = DYN;
            if (armed !== null) {
              fields.set(p.name, armed);
              fieldOrder.push({ name: p.name, type: armed, initializer: undefined });
              collectedFields.add(p.name);
              if (undefArmIsAbsenceOnly(L, p, armed, site)) absentTrackedFields.add(p.name);
              continue;
            }
          }
          // The remedy this fence names — "assign it unconditionally at the
          // top of the constructor" — has to be a remedy that WORKS. For a
          // Map/Set/Date/RegExp field it is not one: the top-level scan
          // refuses the same inference there (dynBoxLosesMethodTable), so
          // the reader would move the line and meet a second refusal about
          // something else. Name the real blocker instead, and the
          // annotation that answers it.
          const propT = L.checker.getTypeOfSymbol(p);
          if (dynBoxLosesMethodTable(L, propT, site)) {
            L.unsupported(
              "SC1090",
              site,
              `fields holding a '${L.checker.typeToString(propT)}' the inference cannot compile (moving the assignment to the constructor's top level does NOT help — that slot would be checked-dynamic, which carries no method table for this builtin; annotate the element/key types with a JSDoc '@type' on the declaring assignment so the container itself compiles)`,
            );
          }
          // THE REMEDY HAS TO BE ONE THAT WORKS, and which one works
          // depends on WHERE the write is. Both arms below were compiled
          // and run against node v25.9.0 before being written here.
          //
          // Inside a CALLBACK there is no move to make: the value is the
          // callback's own parameter. The deferred-callback rule above now
          // COMPILES that shape outright; what still lands here is the
          // same position with an inference that rule declines — a rest
          // parameter, a signature carrying properties, a field the source
          // assigns two unrelated shapes. For those a JSDoc '@type' on a
          // top-level pre-initialisation is what reaches a binary
          // (measured: with it both shapes match node byte for byte;
          // without it the reader moves the line, lands in a
          // checked-dynamic slot, and meets a second fence about the CALL
          // instead — which is the afternoon this diagnostic used to cost).
          if (assignedInsideCallback(site)) {
            L.unsupported(
              "SC1090",
              site,
              `fields assigned inside a callback rather than at the constructor's top level ('this.${p.name}' is undefined until the callback runs, and when its value comes from the callback's own parameters the assignment cannot be moved out at all — give the field a static type instead: a JSDoc '@type' on a 'this.${p.name} = undefined' at the top of the constructor)`,
            );
          }
          L.unsupported(
            "SC1090",
            site,
            `fields assigned outside the constructor's top level ('this.${p.name}' would be undefined until the first assignment runs — assign it unconditionally at the top of the constructor)`,
          );
        }
      }

      // HIDDEN symbol slots declared by `Object.defineProperty` elsewhere
      // in the program (definePropSlotSiteOf's shape). Unlike the JS
      // constructor scan above this is NOT a JavaScript-only story: the
      // idiom exists precisely because TypeScript cannot declare a symbol
      // member on a class it does not own, so a TS program can only spell
      // it this way. The slot's type is the descriptor value's, WIDENED BY
      // AN UNDEFINED ARM, because the property does not exist until the
      // define runs and a read before then answers undefined — Node's
      // answer, and the same representation `undefArmedFieldType` gives the
      // JS assigned-in-a-method fields (undefFieldInitLineC initializes it
      // to the interned undefined instance, so a fresh instance reads
      // undefined, never a calloc NULL). Sites whose value types disagree,
      // or whose type cannot take the arm, declare NOTHING and keep every
      // fence: one slot cannot hold two representations.
      for (const [keySym, slot] of L.definePropSymbolSlots(decl) ?? []) {
        if (symbolFields.has(keySym)) continue;
        if (fields.has(slot.fieldName)) {
          // Two distinct Symbol(...) consts with one description would need
          // one printable name for two slots — the constructor scan's rule.
          L.unsupported(
            "SC1090",
            slot.values[0]!,
            `distinct symbol keys sharing the printable name '${slot.fieldName}' in one class`,
          );
        }
        let vt: IrType | null = null;
        let agree = true;
        for (const v of slot.values) {
          const m = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(v)));
          if (!m || m.kind === "void" || (vt !== null && !typeEquals(vt, m))) {
            agree = false;
            break;
          }
          vt = m;
        }
        if (!agree || vt === null) continue;
        const armed = L.withUndefinedArmOf(vt);
        if (armed === null) continue;
        fields.set(slot.fieldName, armed);
        symbolFields.set(keySym, slot.fieldName);
        hiddenSymbolFields.add(slot.fieldName);
        fieldOrder.push({ name: slot.fieldName, type: armed, initializer: undefined });
        if (process.env["SCRIPTC_DEFPROP_WHY"]) {
          process.stderr.write(`[defprop] slot ${className}.${slot.fieldName} : ${L.fmt(armed)} (${slot.values.length} site(s))\n`);
        }
      }

      // The RUN-TIME property table — one dyn field, and only for the
      // classes some `Object.defineProperty(<an instance>, <a string
      // key>, desc)` site in the program names (definePropTableSiteOf).
      // It is deliberately NOT on every class: it is 8 bytes and a
      // traced edge per instance, and the whole point of a compiled
      // class is that the property set is the layout.
      //
      // Inherited through `fields` like every other field, so a subclass
      // of a table-carrying base has the table too — which is right,
      // because the receiver's STATIC type decides where the field is
      // declared and its RUNTIME type decides nothing.
      // receiverClassDeclOf already refuses a declaration file and any
      // source the program did not tag, so a runtime builtin can never
      // reach this set — the guard is that recognizer's, not a second one.
      // A class of an untyped JS PACKAGE (the implicit-any lane): any code in
      // the program may write a member the class never declared onto an
      // instance (`connection.connectionId = id` from a command that only
      // knows its parameter), which JS stores as an own property. The class
      // carries the same run-time property table defineProperty uses, so
      // those writes and the reads that follow them have somewhere to live.
      // Prototype data written at the top level (`C.prototype.name = v`): an
      // instance's own `name` is a checked-dynamic field the class carries,
      // undefined until written (lower-protodata.ts). A name the class
      // already declares, or a method source, keeps its own storage.
      if (!inst && !mixin && !familyMode && ts.isClassDeclaration(decl) && isJsSourceFile(decl.getSourceFile()) && classSymbolOf(L, decl) !== undefined) {
        const helperProtoNames = helperPlansOf(L, decl, classSymbolOf(L, decl)!).flatMap((pl) => pl.protoNames);
        for (const pdName of [...protoDataFieldNames(L, decl, classSymbolOf(L, decl)!, (rhs) => lateMethodSourceOf(L, rhs) !== null), ...helperProtoNames]) {
          if (methods.has(pdName) || methods.has(`get:${pdName}`) || methods.has(`set:${pdName}`)) continue;
          // Unset means the property does not exist yet: enumeration skips it
          // while undefined, unless the program can store undefined under the name.
          const absentOk = !undefWrittenPropNames(L).has("*") && !undefWrittenPropNames(L).has(pdName);
          // A checked-dynamic field under a prototype-data name starts as THE absent marker: no own property until a write runs,
          // and a write of undefined is a real own undefined that hides the datum (so the name needs no program-wide fence).
          if (fields.has(pdName) ? fields.get(pdName)!.kind === "dyn" : true) {
            if (!fields.has(pdName)) {
              fields.set(pdName, DYN);
              fieldOrder.push({ name: pdName, type: DYN, initializer: undefined });
            }
            absentInitFields.add(pdName);
            continue;
          }
          if (fields.has(pdName)) {
            // A field the inference already collected (first assigned outside
            // the constructor) takes the same absence rule when it is DYN.
            if (collectedFields.has(pdName) && fields.get(pdName)!.kind === "dyn" && absentOk) absentTrackedFields.add(pdName);
            continue;
          }
          fields.set(pdName, DYN);
          fieldOrder.push({ name: pdName, type: DYN, initializer: undefined });
          if (absentOk) absentTrackedFields.add(pdName);
        }
      }
      const emitterMixin = ts.isClassDeclaration(decl) && appliesEmitterMixin(L, decl);
      if (emitterMixin) {
        const slotT: IrType = { kind: "object", className: RUNTIME_EMITTER_CLASS };
        fields.set(EMITTER_MIXIN_FIELD, slotT);
        fieldOrder.push({ name: EMITTER_MIXIN_FIELD, type: slotT, initializer: undefined, emitterSlot: true });
      }
      if (emitterMixin || base?.emitterMixin === true || (base !== null && base !== undefined && GRAFTED_EMITTER_CLASSES.has(base.def.name))) {
        GRAFTED_EMITTER_CLASSES.add(className);
      }
      // The emitter's own keys are born at the constructor's top-level EventEmitter.call(this): the instance's order
      // record notes them there (graftCtorEmitterInit, emitterCtorCallOnGraft), and the member table lists them.
      const emitterCells =
        emitterMixin && ts.isClassDeclaration(decl) && graftCtorEmitterInit(L, decl) !== null &&
        !EMITTER_CELL_NAMES.some((n) => fields.has(n) || (base?.fields.has(n) ?? false));
      if (emitterCells || (base !== null && base !== undefined && GRAFTED_EMITTER_CELL_CLASSES.has(base.def.name))) {
        GRAFTED_EMITTER_CELL_CLASSES.add(className);
      }
      const ownPropsTable =
        L.definePropStringTable(decl) ||
        // a program that stores symbol-keyed properties through untyped receivers: an instance reaching one needs a table to hold them
        (!inst && !mixin && !familyMode && ts.isClassDeclaration(decl) && L.untypedSymbolWrites() && symbolTableRootOk(base)) ||
        (!inst && !mixin && !familyMode && ts.isClassDeclaration(decl) && implicitMonoFile(decl.getSourceFile())) ||
        // a JS class whose own bodies write `this[<run-time key>] = v` (ioredis Commander.defineCommand): the writes land in the table
        (!inst && !mixin && !familyMode && ts.isClassDeclaration(decl) && isJsSourceFile(decl.getSourceFile()) && writesThisUnderRuntimeKey(L, decl));
      const hasPropsTable = ownPropsTable || base?.hasPropsTable === true;
      if (ownPropsTable && !fields.has(CLASS_PROPS_FIELD)) {
        fields.set(CLASS_PROPS_FIELD, DYN);
        fieldOrder.push({ name: CLASS_PROPS_FIELD, type: DYN, initializer: undefined });
        if (process.env["SCRIPTC_DEFPROP_WHY"]) {
          process.stderr.write(`[defprop] table ${className}.${CLASS_PROPS_FIELD}\n`);
        }
      }

      // Second refinement chance, OWN symbol slots: the member loop ran
      // before the constructor scan declared this class's own symbol-keyed
      // fields, so methods returning those slots (1731's `extra()` —
      // `return this[kExtra]`) retry here with the layout complete.
      for (const [mName, node] of dynRetMethods) {
        const sig = methods.get(mName);
        if (!sig || sig.ret.kind !== "dyn") continue;
        const refined = symbolSlotReturnType(L, node, symbolFields, fields);
        if (refined) sig.ret = refined;
      }

      // The mixin FORWARDING constructor — `constructor(...args: any[]) {
      // super(...args); … }`: under monomorphization the base's signature
      // is known, so the instantiation's ABI IS the base's — synthetic
      // params forward to super unchanged (defaults apply in the base's
      // own prologue, exactly JS's raw-argument forwarding) and the rest
      // parameter never materializes. A rest constructor in a mixin that
      // is NOT the pure forwarding shape has no static story — named
      // fence, never a mis-typed array.
      const mixinForwarding = mixin !== undefined && ctor !== null && mixinForwardingCtor(L, ctor);
      if (mixin && ctor && !mixinForwarding && ctor.parameters.some((p) => p.dotDotDotToken)) {
        L.unsupported(
          "SC1090",
          ctor.parameters.find((p) => p.dotDotDotToken)!,
          "mixin constructors whose rest parameter does anything but forward (`super(...args)` as the first statement is the compiled shape)",
        );
      }
      // Constructor omitted on a derived class: it inherits the base's
      // (tsc types `new Derived(...)` against the inherited signature; the
      // synthesized constructor forwards the same params to super).
      const ctorParams: ParamShape[] = ctor && !mixinForwarding
        ? L.paramShapes(ctor.parameters)
        : (base?.ctorParams ?? []);
      // A JavaScript constructor declared `{(String|URL)}` is still handed null by a `new` through the class value (ws's
      // server builds `new WebSocket(null, undefined, options)` and the constructor tests for it): the slot takes the null arm.
      if (ctor !== null && !mixinForwarding && isJsSourceFile(decl.getSourceFile())) {
        for (const shape of ctorParams) {
          if (shape.type.kind !== "union" || !(L.unions.get(shape.type.unionId)?.arms.some((a) => a.kind === "url") ?? false)) continue;
          shape.type = L.withUnitArmOf(shape.type, NULL_T) ?? shape.type;
        }
      }

      // A JavaScript constructor's own properties list in the order its writes
      // RUN, so a field written only under a condition sits between the fields
      // written before and after it (Object.keys, util.inspect, JSON).
      // The inferred-field scans above push conditional fields after the
      // unconditional ones; put them where the constructor's text writes them.
      if (isJsSourceFile(decl.getSourceFile()) && ctor !== null && ctor.body !== undefined) {
        reorderFieldsByCtorWrites(ctor.body, fieldOrder);
      }
      // Instance-level overrides assigned OUTSIDE the class (`x.m = function`, lower-instoverride.ts): the same slot a
      // constructor-assigned override takes, so every call through the class family tests it first.
      const shadowLate = new Set<string>();
      const lazySlots = new Set<string>(base?.def.lazyCycle ?? []);
      for (const name of ownOverInheritedSlot) {
        // an own method over an inherited slot tests that slot first (the body's prologue, applyInstanceOverrides)
        shadowLate.add(name);
        if (base!.shadowReadsThis !== undefined && inheritedShadowReadsThis(base!, name)) shadowReadsThis.add(name);
      }
      for (const [name, rec] of L.instanceOverrides.get(decl) ?? []) {
        if (fields.has(name) || shadowFields.has(name)) continue;
        const at = rec.fns[0]!;
        const own = methods.get(name);
        // A GENERIC method (implicit-any parameters: monomorphized per call site, no single `%C.m`), or a name no method of the class chain
        // carries, is the write lowering's own business (the run-time property table of a class that carries one): leave it exactly there.
        if (own === undefined && rec.late !== true && (genericMethods.has(name) || findGenericMethodOn(L, base, name) !== null || (base === null || L.findMethodOn(base, name) === null))) continue;
        const shT = L.checker.getTypeAtLocation(at);
        const shMapped = L.mapTypeOf(shT) ?? dynFallbackType(L, at, shT);
        const shArmed = shMapped !== null && shMapped.kind === "func" ? L.withUndefinedArmOf(shMapped) : null;
        if (shArmed === null) L.unsupported("SC1090", at, "an instance-assigned function whose type has no function form");
        if (rec.late === true || own !== undefined) {
          // The class declares the method itself (a class-body method, or a late `C.prototype.m = function`): the slot is a field here
          // and the method's own body tests it first (applyInstanceOverrides, once every body is lowered).
          if (own !== undefined && (own.abstract === true || own.async === true || own.gen !== undefined || methods.has(`get:${name}`) || methods.has(`set:${name}`))) {
            L.unsupported("SC1090", at, "an instance-assigned function over an abstract, async, generator or accessor method");
          }
          fields.set(name, shArmed!);
          fieldOrder.push({ name, type: shArmed!, initializer: undefined });
          collectedFields.add(name);
          absentTrackedFields.add(name);
          shadowLate.add(name);
          lazySlots.add(name);
        } else {
          // Only inherited from a base: the constructor-assigned slot's route (a synthesized `%C.m` picks the slot, else the base's body).
          const shBase = base ? L.findMethodOn(base, name) : null;
          if (
            shBase === null || methods.has(`get:${name}`) || methods.has(`set:${name}`) || shBase.sig.abstract === true ||
            shBase.sig.async === true || shBase.sig.params.some((p) => p.mode !== "required")
          ) {
            L.unsupported("SC1090", at, "an instance-assigned function over a method (only over a method with fixed parameters when it is inherited)");
          }
          const shFn = shMapped!;
          if (
            shFn.kind !== "func" || shFn.params.length !== shBase!.sig.params.length ||
            !shFn.params.every((pt, i) => typeEquals(pt, shBase!.sig.params[i]!.type))
          ) {
            L.unsupported("SC1090", at, `an instance-assigned function with other parameters than the inherited method '${name}'`);
          }
          methods.set(name, { params: shBase!.sig.params, ret: shBase!.sig.ret });
          fields.set(name, shArmed!);
          fieldOrder.push({ name, type: shArmed!, initializer: undefined });
          collectedFields.add(name);
          absentTrackedFields.add(name);
          shadowFields.add(name);
        }
        if (rec.fns.some((f) => !(ts.isArrowFunction(f) || ts.isFunctionExpression(f)) || functionBodyNamesThis(f))) shadowReadsThis.add(name);
      }
      const keyOrder = classKeyOrderNames(decl, base, fieldOrder);
      const orderedNames = classOrderedNames(decl, fieldOrder);
      if (emitterCells) orderedNames.push(...EMITTER_CELL_NAMES);

      const info: ClassInfo = {
        def: {
          name: className,
          // The JS-observable .name (the class object's name string and
          // what `C.name` folds to): the declared name, or NamedEvaluation's
          // answer for class expressions ("" when truly anonymous). An
          // INSTANTIATION prints its family's name — JS has one `Box`.
          jsName: jsNameOverride ?? decl.name?.text ?? "",
          ...(base ? { base: base.def.name } : {}),
          // Layout order: the base chain's fields as an IDENTICAL prefix,
          // then this class's own — what makes an upcast a reinterpret.
          // Redeclared INHERITED fields contribute no slot (their
          // initializers assign the prefix slot).
          fields: [
            // A class that routed its own `code` onto ScrError's inherited
            // slot names that slot `code` in ITS OWN layout: same index,
            // same type, same memory. Upcasts stay reinterprets (they are
            // positional, never by name), and the struct member the
            // subclass's field paths spell is now the very prefix slot the
            // `Error` view's error.code reads through `(ScrError *)`. This
            // is what keeps the whole change inside the frontend: no
            // backend, validator, IR or runtime layout knows about it.
            ...(base?.def.fields ?? []).map((f) => (routesErrorCode && f.name === "%code" ? { ...f, name: "code" } : f)),
            ...fieldOrder.filter((f) => f.redeclared !== true).map((f) => ({ name: f.name, type: f.type })),
          ],
          ...(keyOrder !== undefined ? { keyOrder } : {}),
          ...(orderedNames.length > 0 ? { ordered: orderedNames } : {}),
          ...(methods.size > 0 ? { methods: [...methods.keys()], memberLengths: memberLengthsOf(decl) } : {}),
          ...(absentTrackedFields.size > 0 ? { absentFields: [...absentTrackedFields] } : {}),
          ...(absentInitFields.size > 0 ? { absentInit: [...absentInitFields] } : {}),
          ...(lazySlots.size > 0 ? { lazyCycle: [...lazySlots] } : {}),
          ...(abstractClass ? { abstract: true as const } : {}),
          ...((): { abstractMethods?: string[] } => {
            const am = [...methods.entries()].filter(([, s]) => s.abstract === true).map(([n]) => n);
            return am.length > 0 ? { abstractMethods: am } : {};
          })(),
          // The FAMILY's preorder interval, carried by the instantiation's
          // emitted class object so `instanceof Box` answers for the whole
          // family exactly like JS's one runtime class. A SPLIT family is
          // not an ancestor of this instantiation (its base is the one its
          // own arguments named), so there is no such interval to borrow —
          // the class object carries its own, and `instanceof` against the
          // family fences at its site rather than reading an interval that
          // covers the wrong set.
          ...(inst && !splitInst ? { genericOf: inst.family.def.name } : {}),
          loc: locOf(decl),
        },
        fields,
        fieldOrder,
        ...(emitterMixin ? { emitterMixin: true as const } : {}),
        methods,
        decl,
        ...(emitOverride !== undefined ? { emitOverride } : {}),
        ctor,
        ctorParams,
        ...(paramProps.length > 0 ? { paramProps } : {}),
        base,
        subclasses: [],
        throwingSetters,
        staticFields,
        ...(uncollectedStatics.size > 0 ? { uncollectedStatics } : {}),
        ...(staticMethods.size > 0 ? { staticMethods } : {}),
        ...(staticAccessors.size > 0 ? { staticAccessors } : {}),
        ...(staticBlocks.length > 0 ? { staticBlocks } : {}),
        ...(symbolFields.size > 0 ? { symbolFields } : {}),
        ...(hiddenSymbolFields.size > 0 ? { hiddenSymbolFields } : {}),
        ...(hasPropsTable ? { hasPropsTable: true as const } : {}),
        ...(classDecoratorNodes.length > 0 ? { classDecorators: { nodes: classDecoratorNodes } } : {}),
        ...(deferredInitFields.size > 0 ? { deferredInitFields } : {}),
        ...(nullableFields.size > 0 ? { nullableFields } : {}),
        ...(collectedFields.size > 0 ? { collectedFields } : {}),
        ...(absentTrackedFields.size > 0 ? { absentTrackedFields } : {}),
        ...(absentInitFields.size > 0 ? { absentInitFields } : {}),
        ...(shadowFields.size > 0 ? { shadowFields } : {}),
        ...(shadowReadsThis.size > 0 ? { shadowReadsThis } : {}),
        ...(shadowLate.size > 0 ? { shadowLate } : {}),
        ...(captures !== undefined ? { captures } : {}),
      };
      // GENERIC members get their declaring-class backlink now that the
      // info exists (instance lowering reads it for `this` typing and the
      // generic-class binding merge).
      if (genericMethods.size > 0) {
        for (const gm of genericMethods.values()) gm.member = { cls: info, kind: "method" };
        info.genericMethods = genericMethods;
      }
      if (genericStatics.size > 0) {
        for (const gs of genericStatics.values()) gs.member = { cls: info, kind: "static" };
        info.genericStatics = genericStatics;
      }
      if (inst) {
        info.genericInstance = {
          family: inst.family,
          bindings: inst.bindings,
          typeArgsText: inst.typeArgsText,
          ordinal: inst.ordinal,
          ...(inst.tsRef !== undefined ? { tsRef: inst.tsRef } : {}),
        };
      }
      if (mixin) {
        info.mixinInstance = {
          call: mixin.call,
          bindings: mixin.bindings,
          context: mixin.context,
          ordinal: mixin.ordinal,
          ...(mixinForwarding ? { forwardingCtor: true } : {}),
        };
      }
      if (familyMode) {
        const typeParams: ts.Symbol[] = [];
        for (const tp of decl.typeParameters!) {
          const sym = L.checker.getSymbolAtLocation(tp.name);
          if (!sym) L.unsupported("SC1090", tp, "this type parameter form");
          typeParams.push(sym);
        }
        info.generic = {
          decl: decl as ts.ClassDeclaration,
          baseName: decl.name?.text ?? "%anon",
          typeParams,
          family: info,
          instances: new Map(),
        };
        if (splitsBase) info.genericSplitBase = true;
        L.genericClassByDecl.set(decl, info.generic);
      }
      if (base) base.subclasses.push(info);
      L.classes.set(className, info);
      // A NAMED class binds its name (declarations in their scope, class
      // expressions inside their own bodies — tsc resolves both to this
      // symbol); a nameless default-export declaration binds its module's
      // default-export symbol; anonymous expressions have nothing to bind.
      // Instantiations bind nothing — the FAMILY owns the symbol. A mixin
      // instantiation binds nothing either: the inner class's name would
      // alias EVERY instantiation (self-references by name inside mixin
      // classes fence at their use sites).
      const classSymbol = inst || mixin
        ? undefined
        : decl.name ? L.checker.getSymbolAtLocation(decl.name) : ts.isClassDeclaration(decl) ? declSymbolOf(L, decl) : undefined;
      if (classSymbol) {
        // A per-evaluation class's NAME is not a program-class binding: its
        // statics live on the evaluation, so the name-keyed static paths
        // (module globals, the static bag) must not see it.
        if (ts.isClassExpression(decl) && L.evalClassPlans.has(decl)) L.evalClassBySymbol.set(classSymbol, info);
        else L.classBySymbol.set(classSymbol, info);
      }
      // Static-field storage registers with the module's globals only
      // once the whole shape collected (a poisoned class never leaves a
      // half-registered global behind).
      for (const f of staticFields) {
        if (ts.isClassExpression(decl) && L.evalClassPlans.has(decl)) continue; // lives on the evaluation object
        L.globalsList.push({ id: f.globalId, name: `${info.def.jsName ?? className}.${f.name}`, type: f.type, mutable: !f.readonly });
      }
      if (!inst && !mixin && !familyMode && ts.isClassDeclaration(decl) && classSymbol !== undefined) {
        registerLateMethods(L, info, decl, classSymbol);
        // Late methods (prototype installs, `C.prototype.m = ...`) join the
        // class's method table after the IR definition captured its list, so
        // the definition is refreshed: a subclass overriding one of them
        // dispatches through a vtable slot the base's definition must name.
        if (info.methods.size > 0) {
          info.def.methods = [...info.methods.keys()];
          info.def.memberLengths = memberLengthsOf(decl);
        }
        registerProtoData(L, info, decl, classSymbol, (n) => undefWrittenPropNames(L).has("*") || undefWrittenPropNames(L).has(n));
      }
    }
  }

/** mapType's generic-class hook: the INSTANTIATION a concrete type
   * reference (`Box<number>`) names — registered on first demand. The
   * instance's NAME reserves its key before the shape collects, so
   * self-referential layouts (`next: Box<T> | null`) re-enter here and
   * take the name without recursing; a poisoned collection (a field type
   * with no lowering under these bindings — the diagnostic carries the
   * instantiation context) leaves the entry poisoned and the type
   * unmapped, the fenced-JS-class story. Null answers (unmappable type
   * arguments, the instance cap, an uncollected family) make the whole
   * reference unmappable — per-site diagnostics own the fence. */
  export function genericClassInstanceType(L: Lowerer, decl: ts.ClassLikeDeclaration, ref: ts.Type): IrType | null {
    const gci = L.genericClassByDecl.get(decl);
    if (!gci) {
      // The family never collected (a deferred/poisoned declaration): the
      // pre-generics answer — the class's own name, unregistered, so dead
      // storage prunes (typeNamesUnregisteredClass) and live references
      // flush the declaration's deferred diagnostics (moduleArtifacts /
      // the validator backstop). Exactly the fenced-class story.
      return { kind: "object", className: L.classNamer(decl) };
    }
    // A degenerate reference collapses to the FAMILY's object type instead
    // of going unmapped: `Box<any>` under a static build, wilder arguments
    // no instantiation can carry (`X<<T>() => T>`), and the instance cap.
    // The family is nominal Box-ness with only the INHERITED layout: no
    // value can be CONSTRUCTED at such a type (construction resolves
    // instantiations and fences), real instantiations may UPCAST into its
    // slots (the ancestor rule — `let b: Box<any> = new Box(1)`), interval
    // instanceof answers for the whole family, inherited concrete fields
    // read through the shared prefix, and every per-instantiation member
    // keeps a named per-site fence.
    // A SPLIT family (its `extends` mentions its own type parameters) is
    // NOT an ancestor of its instantiations, so the two properties this
    // degradation rests on — the upcast and the interval — are both gone.
    // Answering the family type there would hand back a class no
    // instantiation can widen into (the validator's strict-descendant rule)
    // and an interval covering nothing. Unmapped is the honest answer: the
    // reference's own site fences and says why.
    const familyT: IrType | null = gci.family.genericSplitBase === true
      ? null
      : { kind: "object", className: gci.family.def.name };
    const refText = L.checker.typeToString(ref);
    const reject = (why: string): null => {
      if (!L.classRejections.has(refText)) L.classRejections.set(refText, why);
      return null;
    };
    // The checker appends `this` (and outer type parameters) to
    // getTypeArguments — only the declaration's own count participates.
    const args = L.checker.getTypeArguments(ref as ts.TypeReference).slice(0, gci.typeParams.length);
    const mapped: IrType[] = [];
    if (args.length === gci.typeParams.length) {
      for (const a of args) {
        const m = L.mapTypeOf(a);
        // `any` as a type ARGUMENT of a SPLIT family (no family type exists to degrade to): the instance is built with the argument
        // bound to the checked-dynamic type, the reading every `any`-typed slot already takes. A non-split family keeps its
        // established degrade-to-the-family answer for `Box<any>`.
        if (!m && familyT === null && (a.flags & ts.TypeFlags.Any) !== 0 && !L.dynamic) {
          mapped.push(DYN);
          continue;
        }
        if (!m || m.kind === "void") {
          // An UNBOUND type parameter argument (`Box<T>` outside any
          // instantiation) stays honestly unmapped — nothing concrete is
          // being named; everything else degrades to the family.
          if (a.flags & ts.TypeFlags.TypeParameter) return reject(`its argument '${L.checker.typeToString(a)}' is an unbound type parameter`);
          if (familyT === null) {
            return reject(
              `its argument '${L.checker.typeToString(a)}' has no static type, and the class's 'extends' clause names its own type ` +
                `parameters, so the family type cannot stand in for the instance (name concrete arguments)`,
            );
          }
          return familyT;
        }
        mapped.push(m);
      }
    } else {
      // No argument list — the `this` TYPE inside the generic class's own
      // body (`this.v = v` types the receiver as `this`, not a reference).
      // Inside an instantiation the CURRENT bindings are the arguments;
      // anywhere else the reference is honestly unmappable.
      for (const tp of gci.typeParams) {
        const b = L.typeParamBindings?.get(tp);
        if (!b) return null;
        mapped.push(b);
      }
    }
    // An ERASED VIEW (lower-erasedview.ts): `Foo<string, unknown>` names the abstract view the instantiations that share its
    // non-erased arguments extend, once the discovery pass registered the flow that needs it.
    const viewOfRef = args.length === gci.typeParams.length ? erasedViewOfRef(L, gci, args) : null;
    if (viewOfRef !== null) return { kind: "object", className: viewOfRef.def.name };
    const key = mapped.map(typeKey).join(",");
    const existing = gci.instances.get(key);
    if (existing) {
      return existing.poisoned ? null : { kind: "object", className: existing.name };
    }
    // The generic-fn cap, same rationale (polymorphic recursion through
    // class fields would mint instances forever). mapType has no
    // diagnostic channel — the family answer keeps the site compilable
    // where the OBJECT itself is never touched; touched members fence.
    if (gci.instances.size >= MAX_GENERIC_INSTANCES) return familyT;
    const ordinal = gci.instances.size;
    const name = `${gci.family.def.name}%${ordinal}`;
    const entry: { name: string; info: ClassInfo | null; poisoned?: boolean } = { name, info: null };
    gci.instances.set(key, entry);
    const bindings = new Map<ts.Symbol, IrType>();
    gci.typeParams.forEach((tp, i) => bindings.set(tp, mapped[i]!));
    const rendered = mapped.map((m) => L.fmt(m)).join(", ");
    const typeArgsText = `<${rendered.length > 80 ? rendered.slice(0, 77) + "..." : rendered}>`;
    const prevBindings = L.typeParamBindings;
    const prevContext = L.instantiationContext;
    const prevTsRef = L.instanceTsRef;
    L.typeParamBindings = bindings;
    L.instantiationContext = `instantiating class '${gci.baseName}' with ${typeArgsText}`;
    L.instanceTsRef = ref;
    // The diagnostics this collection records go where they always went; the first one is also kept, so the reference that cannot
    // be built can name WHY (a reference whose class never reports would otherwise block its users without a word).
    const prevSink = L.diagSink;
    const mine: ScrDiagnostic[] = [];
    L.diagSink = mine;
    const forward = (): void => {
      L.diagSink = prevSink;
      for (const d of mine) L.pushDiag(d);
    };
    try {
      const viewBase = args.length === gci.typeParams.length ? viewBaseOfInstance(L, gci, args) : null;
      L.collectClassShapeInner(decl, undefined, { family: gci.family, name, bindings, typeArgsText, ordinal, tsRef: ref, ...(viewBase !== null ? { viewBase } : {}) });
    } catch (e) {
      // Collection fenced under THESE bindings: the diagnostic (with the
      // instantiation context) is recorded; the type stays unmapped.
      forward();
      if (!(e instanceof PoisonError)) throw e;
      entry.poisoned = true;
      const first = mine[0];
      const where = first === undefined ? "" : `: ${first.code} ${String(first.message).split("\n", 1)[0]!.slice(0, 220)}`;
      return reject(`its members do not compile under these arguments${where}`);
    } finally {
      L.typeParamBindings = prevBindings;
      L.instantiationContext = prevContext;
      L.instanceTsRef = prevTsRef;
    }
    forward();
    const info = L.classes.get(name);
    if (!info) {
      entry.poisoned = true;
      return reject("its instantiation registered no class");
    }
    entry.info = info;
    L.genericClassInstances.push(info);
    L.onLateClassCollected?.(info);
    return { kind: "object", className: name };
  }

/** Runs a member-lowering thunk under an INSTANTIATION's type-parameter
   * bindings (the generic-fn typeParamResolver mechanism) — the checker
   * keeps reporting the unsubstituted `T`s inside the shared body AST.
   * Coverage counts a generic class's statements once: only the FIRST
   * instantiation contributes (the lowerGenericInstance rule). A no-op
   * for ordinary classes. */
  export function withInstanceBindings<T>(L: Lowerer, info: ClassInfo, fn: () => T): T {
    const gi = info.genericInstance;
    if (!gi) {
      // MIXIN instantiations ride the same mechanism: T (the base
      // parameter's type parameter) resolves to the argument's classval,
      // fences carry the instantiation context, and only the first
      // instantiation of a mixin's class counts toward coverage.
      const mi = info.mixinInstance;
      if (!mi) return fn();
      const prevBindings = L.typeParamBindings;
      const prevContext = L.instantiationContext;
      const prevSuppress = L.suppressStats;
      const prevMixinCtx = L.mixinTypeContext;
      L.typeParamBindings = mi.bindings;
      L.instantiationContext = mi.context;
      L.suppressStats = prevSuppress || mi.ordinal > 0;
      L.mixinTypeContext = { classNode: info.decl!, className: info.def.name };
      try {
        return fn();
      } finally {
        L.typeParamBindings = prevBindings;
        L.instantiationContext = prevContext;
        L.suppressStats = prevSuppress;
        L.mixinTypeContext = prevMixinCtx;
      }
    }
    const prevBindings = L.typeParamBindings;
    const prevContext = L.instantiationContext;
    const prevSuppress = L.suppressStats;
    const prevTsRef = L.instanceTsRef;
    L.typeParamBindings = gi.bindings;
    L.instantiationContext = `instantiating class '${gi.family.generic?.baseName ?? info.def.jsName ?? ""}' with ${gi.typeArgsText}`;
    L.suppressStats = prevSuppress || gi.ordinal > 0;
    L.instanceTsRef = gi.tsRef ?? null;
    try {
      return fn();
    } finally {
      L.typeParamBindings = prevBindings;
      L.instantiationContext = prevContext;
      L.suppressStats = prevSuppress;
      L.instanceTsRef = prevTsRef;
    }
  }

/** The `%init` statements for one class's static readonly fields AND
   * static blocks, interleaved in member order — emitted at the class
   * statement's source position (see lowerFileInit's merge), exactly when
   * JS evaluates static initializers and blocks. Field failures poison per
   * field, like fieldInitStmts; a block lowers as the block statement it
   * is, so its statements poison individually inside lowerStmts. */
  export function lowerStaticFieldInits(L: Lowerer, info: ClassInfo): IrStmt[] {
    // Mixin instantiations lower their initializers under the
    // instantiation's bindings/context (a no-op for everything else —
    // generic FAMILIES own their statics and carry no genericInstance).
    return withInstanceBindings(L, info, () => lowerStaticFieldInitsInner(L, info));
  }

  function lowerStaticFieldInitsInner(L: Lowerer, info: ClassInfo): IrStmt[] {
    // Decoration first: TC39 evaluates decorator expressions, creates the
    // class, applies the decorators, and only THEN runs static field
    // initializers and static blocks (verified against Node — the
    // decorated result is what `this`/the class name mean inside them).
    const out: IrStmt[] = [...lowerClassDecoration(L, info)];
    type Item =
      | { pos: number; kind: "field"; f: ClassInfo["staticFields"][number] }
      | { pos: number; kind: "block"; b: ts.ClassStaticBlockDeclaration };
    const items: Item[] = [
      ...info.staticFields.map((f): Item => ({ pos: (f.initializer ?? f.decl).getStart(), kind: "field", f })),
      ...(info.staticBlocks ?? []).map((b): Item => ({ pos: b.getStart(), kind: "block", b })),
    ].sort((a, b) => a.pos - b.pos);
    for (const item of items) {
      if (item.kind === "block") {
        // The block's body IS a Block statement: lowerStmts scopes its
        // let/const like any nested block and poisons per inner statement.
        out.push(...L.lowerStmts([item.b.body]));
        continue;
      }
      const f = item.f;
      const blame: ts.Node = f.initializer ?? f.decl;
      L.stats.statementsTotal++;
      L.bumpFileStat(locOf(blame).file, "total");
      const dropMark = (L.diagSink ?? L.diags).length;
      try {
        if (!f.initializer) {
          // `static tag?: string` — JS's [[Define]] to undefined, at this
          // member's own position among the initializers and blocks. The
          // collection admitted the field only with an undefined arm in
          // its mapped type, so the arm tag is there to be taken.
          const loc = locOf(f.decl);
          const undefTag = f.type.kind === "union" ? L.armTag(f.type.unionId, UNDEFINED_T) : -1;
          if (f.type.kind !== "union" || undefTag < 0) throw new PoisonError();
          out.push({
            kind: "assign",
            localId: f.globalId,
            value: {
              kind: "unionWrap",
              unionId: f.type.unionId,
              tag: undefTag,
              value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
              type: f.type,
              loc,
            },
            loc,
          });
          continue;
        }
        // `this` in a static field initializer names the CLASS (like a
        // static block's), with arrows transparent and this-binding
        // function forms opaque — the static-block rule verbatim, named
        // here so the generic outside-a-method fence never fires first.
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
            L.unsupported("SC1090", n, "'this' in static field initializers (it names the class — reference the class by name instead)");
          }
          n.forEachChild(checkThis);
        };
        checkThis(f.initializer);
        const value = L.lowerExprExpecting(f.initializer, f.type);
        out.push({ kind: "assign", localId: f.globalId, value, loc: locOf(f.initializer) });
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        L.noteDroppedStatement(locOf(blame), (L.diagSink ?? L.diags).slice(dropMark));
        L.stats.statementsFailed++;
        L.bumpFileStat(locOf(blame).file, "failed");
      }
    }
    return out;
  }

/** Can an initializer-less STATIC field's declared type hold JS's
   * undefined? `static tag?: string` and `static tag: string | undefined`
   * can — both map to a union carrying the undefinedT arm, and that arm is
   * the value Node reads there until something writes. `static flag:
   * boolean` cannot: tsc asks statics for no definite assignment, so the
   * declaration is a type the storage does not keep, and a
   * zero-initialized global would answer `false` where Node answers
   * undefined. Asked with mapTypeOf, which ANSWERS NULL instead of
   * poisoning, so a static whose type has no lowering at all is not
   * collected and keeps the use-site fence it has today. */
  /** An initializer-less static whose declared type has a plain slot kind
   * (number, string, boolean, object, record) and no undefined arm: the
   * slot widens to `T | undefined` (see the collection site). */
  function staticTypeWidens(L: Lowerer, member: ts.PropertyDeclaration): boolean {
    if (member.initializer !== undefined || member.postfixToken?.kind === ts.SyntaxKind.QuestionToken) return false;
    const mapped = L.mapTypeOf(L.typeOf(member.name));
    return mapped !== null && (mapped.kind === "f64" || mapped.kind === "string" || mapped.kind === "bool" ||
      mapped.kind === "object" || mapped.kind === "record");
  }

  function staticTypeAdmitsUndefined(L: Lowerer, member: ts.PropertyDeclaration): boolean {
    const mapped = L.mapTypeOf(L.typeOf(member.name));
    return mapped?.kind === "union" && L.armTag(mapped.unionId, UNDEFINED_T) >= 0;
  }

/** Post-collection analysis of a decorated class (all shapes registered —
   * a decorator's return type may name a subclass declared BELOW the
   * class). Classifies every class-level decorator by its checker type:
   * exactly one parameter, itself a classval the decorated class legally
   * flows into (the class, or a base sharing its completed constructor
   * ABI — the classval widening rule), returning void/undefined (an
   * effect-only decorator) or the class/a same-ABI subclass (a REPLACING
   * decorator, whose result rebinds the name). Everything else is a named
   * fence: the standard context parameter, structural sibling
   * replacements tsc admits but the nominal classval world cannot carry,
   * unions mixing the class with undefined. A replacing decorator
   * registers the mutable classval global the name rebinds through, and
   * fences the two shapes the value rebinding cannot keep exact —
   * subclasses of the decorated class (the compiled hierarchy is fixed at
   * build time; the runtime base would be the decoration result) and
   * namespace-nested declarations (qualified references resolve the class
   * directly, not through the rebound value). */
  export function analyzeClassDecoration(L: Lowerer, info: ClassInfo): void {
    const cd = info.classDecorators;
    if (!cd || cd.shapes !== undefined || cd.poisoned) return;
    const display = info.def.jsName ?? info.def.name;
    try {
      const shapes: NonNullable<ClassDecorationInfo["shapes"]> = [];
      for (const d of cd.nodes) {
        // An ambient declaration NOTHING defines (`declare let dec: any`,
        // `declare function dec<T>(t: T): T` — the conformance corpus's
        // dominant decorator shape): Node erases it, so the decorator
        // EXPRESSION itself throws ReferenceError when the class statement
        // evaluates. That is runnable semantics, not a fence — the
        // undefRead story (the ambient `declare const` stance verbatim).
        // Factory spellings ride along: `@dec("x")` evaluates the CALLEE
        // before any argument, so the ReferenceError is still the first
        // observable effect.
        const ambientCallee =
          ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression)
            ? d.expression.expression
            : ts.isIdentifier(d.expression)
              ? d.expression
              : null;
        if (ambientCallee !== null) {
          const sym = L.resolveValueSymbol(ambientCallee);
          const vdecl = sym && !L.isStdlibSymbol(sym) ? L.checker.declarationsOf(sym)[0] : undefined;
          const ambientVar =
            vdecl !== undefined &&
            ts.isVariableDeclaration(vdecl) &&
            vdecl.initializer === undefined &&
            (ts.getCombinedModifierFlags(vdecl) & ts.ModifierFlags.Ambient) !== 0 &&
            !vdecl.getSourceFile().isDeclarationFile;
          if (ambientVar || ambientUndefinedFnSymbolOf(L, ambientCallee) !== null) {
            shapes.push({ kind: "ambientThrow", name: ambientCallee.text });
            continue;
          }
        }
        const t = L.typeOf(d.expression);
        // Param-count first, off the checker signature: the context-taking
        // shape deserves its own name before mapType (whose failure on
        // ClassDecoratorContext would blur the story).
        const sigs = L.checker.getCallSignatures(t);
        if (sigs.length === 1 && sigs[0]!.getParameters().length > 1) {
          L.unsupported(
            "SC1090",
            d,
            "class decorators that take the standard 'context' parameter (its object — addInitializer, metadata — has no static lowering; single-parameter decorators compile)",
          );
        }
        const mapped = L.mapTypeOf(t);
        if (!mapped || mapped.kind !== "func" || mapped.rest === true || mapped.params.length > 1) {
          L.unsupported(
            "SC1090",
            d,
            "class decorators without one concrete (class) => class-or-void signature ('any'-typed and generic decorators have no compilable call ABI — declare the parameter as the class type)",
          );
        }
        // The parameter: a classval slot the decorated class's object can
        // legally inhabit — the class itself, or a BASE with the same
        // completed constructor ABI (the classval widening rule).
        if (mapped.params.length === 1) {
          const p = mapped.params[0]!;
          const paramOk =
            p.kind === "classval" &&
            (p.className === info.def.name ||
              (isSubclassOf(L, info.def.name, p.className) &&
                (() => {
                  const sup = L.classes.get(p.className);
                  return sup !== undefined && !sup.generic && ctorAbiEquals(L, info, sup);
                })()));
          if (!paramOk) {
            L.unsupported(
              "SC1090",
              d,
              `class decorators whose parameter is not the decorated class ('${display}' cannot flow into a '${L.fmt(p)}' slot — declare the parameter as 'typeof ${display}' or a base class sharing its constructor signature)`,
            );
          }
        }
        // The return: void/undefined keeps the original binding; the class
        // itself or a same-ABI SUBCLASS is a legal replacement (a classval
        // of the decorated class per the flow rule). tsc also admits
        // structurally-compatible siblings and bases — the nominal classval
        // world cannot carry those, so they fence by name.
        const ret = mapped.ret;
        const replaces = ret.kind === "classval";
        if (replaces) {
          const retOk =
            ret.className === info.def.name ||
            (isSubclassOf(L, ret.className, info.def.name) &&
              (() => {
                const sub = L.classes.get(ret.className);
                return sub !== undefined && !sub.generic && ctorAbiEquals(L, sub, info);
              })());
          if (!retOk) {
            L.unsupported(
              "SC1090",
              d,
              `class decorators returning '${L.fmt(ret)}' (a replacement must be '${display}' itself or a subclass sharing its constructor signature — tsc's structural check admits shapes the compiled nominal hierarchy cannot rebind)`,
            );
          }
        } else if (ret.kind !== "void") {
          L.unsupported(
            "SC1090",
            d,
            `class decorators returning '${L.fmt(ret)}' (supported returns: the decorated class type, a subclass with the same constructor signature, or void)`,
          );
        }
        shapes.push({ kind: "call", funcType: mapped, replaces });
      }
      if (shapes.some((s) => s.kind === "call" && s.replaces)) {
        // The name can rebind at runtime: every reference must route
        // through the decoration result. Two shapes cannot: a compiled
        // subclass (its base pointer, vtable prefix, and interval are
        // fixed at build time, but JS would extend the decoration result)
        // and namespace-nested declarations (the qualified-access paths
        // resolve the class directly, not through the rebound binding).
        if (info.subclasses.length > 0) {
          L.unsupported(
            "SC1090",
            cd.nodes[0]!,
            `class decorators that can replace a class with subclasses ('${info.subclasses[0]!.def.jsName ?? info.subclasses[0]!.def.name}' extends '${display}', but the runtime base would be the decoration result — return void, or decorate the leaf classes)`,
          );
        }
        if (info.decl && !ts.isSourceFile(info.decl.parent)) {
          L.unsupported(
            "SC1090",
            cd.nodes[0]!,
            "class decorators that can replace a namespace-nested class (qualified references resolve the declaration directly — return void, or declare the class at top level)",
          );
        }
        const globalId = `%g.dec.${info.def.name}`;
        L.globalsList.push({
          id: globalId,
          name: `${display}.decorated`,
          type: { kind: "classval", className: info.def.name },
          mutable: true,
        });
        cd.valueGlobalId = globalId;
      }
      cd.shapes = shapes;
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      cd.poisoned = true;
    }
  }

/** The decoration statements of a decorated class — the %init code that
   * runs at the class statement's position, BEFORE its static field
   * initializers and blocks (lowerStaticFieldInits composes them; the
   * lower-modules interleave places the whole bundle). Verified Node
   * order: decorator expressions evaluate in SOURCE order (factories run
   * here), then applications run in REVERSE member order over the class
   * object, each replacing decorator's non-undefined result feeding the
   * next application; the final value binds the class name (the mutable
   * classval global) when any decorator can replace. */
  export function lowerClassDecoration(L: Lowerer, info: ClassInfo): IrStmt[] {
    const cd = info.classDecorators;
    if (!cd || cd.poisoned || cd.shapes === undefined || info.decl === null) return [];
    const loc = locOf(info.decl);
    const stmts: IrStmt[] = [];
    const dropMark = (L.diagSink ?? L.diags).length;
    try {
      // 1. Decorator expressions evaluate in source order, into hidden
      // locals — a later factory's side effects must not precede an
      // earlier one's, and every expression evaluates before any applies.
      // An ambient (never-defined) decorator name throws Node's
      // ReferenceError HERE: earlier expressions still evaluate, nothing
      // after — expression, application, or the class's own static
      // initializers — ever runs (the %init unwinds).
      const temps: { localId: string; funcType: Extract<IrType, { kind: "func" }>; replaces: boolean }[] = [];
      for (let i = 0; i < cd.nodes.length; i++) {
        const d = cd.nodes[i]!;
        const shape = cd.shapes[i]!;
        if (shape.kind === "ambientThrow") {
          stmts.push({ kind: "exprStmt", expr: nsUndefRead(L, shape.name, d, F64), loc: locOf(d) });
          return stmts;
        }
        const value = L.lowerExprExpecting(d.expression, shape.funcType);
        const local = L.declareHiddenLocal("dec", shape.funcType);
        stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: locOf(d) });
        temps.push({ localId: local.id, funcType: shape.funcType, replaces: shape.replaces });
      }
      // 2. Applications, reverse order, over the accumulating class value.
      let current: IrExpr = classValueRef(L, info, info.decl);
      for (let i = temps.length - 1; i >= 0; i--) {
        const t = temps[i]!;
        const dLoc = locOf(cd.nodes[i]!);
        const callee: IrExpr = { kind: "varRef", localId: t.localId, type: t.funcType, loc: dLoc };
        const args: IrExpr[] = [];
        if (t.funcType.params.length === 1) {
          const p = t.funcType.params[0]!;
          const widened = L.coerceToExpected(current, p);
          L.requireExactShape(cd.nodes[i]!, widened.type, p);
          args.push(widened);
        }
        const call: IrExpr = { kind: "callValue", callee, args, type: t.funcType.ret, loc: dLoc };
        if (t.replaces) {
          const target: IrType = { kind: "classval", className: info.def.name };
          const widened = L.coerceToExpected(call, target);
          L.requireExactShape(cd.nodes[i]!, widened.type, target);
          const res = L.declareHiddenLocal("decres", target);
          stmts.push({ kind: "varDecl", localId: res.id, init: widened, loc: dLoc });
          current = { kind: "varRef", localId: res.id, type: target, loc: dLoc };
        } else {
          stmts.push({ kind: "exprStmt", expr: call, loc: dLoc });
        }
      }
      // 3. The binding: TC39 rebinds the class name to the final result.
      if (cd.valueGlobalId !== undefined) {
        stmts.push({ kind: "assign", localId: cd.valueGlobalId, value: current, loc });
      }
      return stmts;
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      L.noteDroppedStatement(loc, (L.diagSink ?? L.diags).slice(dropMark));
      L.stats.statementsFailed++;
      L.bumpFileStat(loc.file, "failed");
      return [];
    }
  }

/** The nearest declaration of static member `name` at or above `info` —
   * the compile-time prototype-chain walk (`D.x` reads C's global when C
   * declared x and nothing between redeclares it; a redeclaration shadows
   * with its OWN storage, exactly JS). */
  export function findStaticOn(L: Lowerer, info: ClassInfo | null, name: string):
    | { declarer: ClassInfo; field: ClassInfo["staticFields"][number]; method?: undefined }
    | { declarer: ClassInfo; method: { params: ParamShape[]; ret: IrType; member: ts.MethodDeclaration }; field?: undefined }
    | null {
    for (let c = info; c; c = c.base) {
      const field = c.staticFields.find((s) => s.name === name);
      if (field) return { declarer: c, field };
      const method = c.staticMethods?.get(name);
      if (method) return { declarer: c, method };
      // A static accessor of this name is an own property too: the walk
      // ends here (findStaticAccessorOn answers it), never at a base's
      // storage of the same name.
      if (c.staticAccessors?.has(`get:${name}`) === true || c.staticAccessors?.has(`set:${name}`) === true) return null;
      // An own property this class declares but does not lower ends the
      // walk: JS would read IT, not the base's storage.
      if (c.uncollectedStatics?.has(name) === true) return null;
    }
    return null;
  }

/** The nearest static ACCESSOR pair of `name` at or above `info` — the
   * compile-time prototype-chain walk findStaticOn performs, over the
   * accessor table. A field, method or uncollected static of the same name
   * on the way up shadows (it is the own property JS would read). The
   * getter/setter halves come from the declaring class alone (JS looks
   * the pair up as ONE property: a getter-only subclass accessor hides a
   * base setter). */
  export function findStaticAccessorOn(L: Lowerer, info: ClassInfo | null, name: string):
    | { declarer: ClassInfo; get: { params: ParamShape[]; ret: IrType } | undefined; set: { params: ParamShape[]; ret: IrType } | undefined }
    | null {
    for (let c = info; c; c = c.base) {
      const get = c.staticAccessors?.get(`get:${name}`);
      const set = c.staticAccessors?.get(`set:${name}`);
      if (get || set) return { declarer: c, get, set };
      if (c.staticFields.some((s) => s.name === name)) return null;
      if (c.staticMethods?.has(name) === true) return null;
      if (c.uncollectedStatics?.has(name) === true) return null;
    }
    return null;
  }

/** True when some STRICT descendant of `info` redeclares static `name` —
   * the through-a-VALUE devirtualization test: a classval(info) slot can
   * hold any descendant, and a shadowing redeclaration means the runtime
   * class decides which storage answers. */
  export function staticShadowBelow(L: Lowerer, info: ClassInfo, name: string): boolean {
    return info.subclasses.some(
      (s) =>
        s.staticFields.some((f) => f.name === name) ||
        s.staticMethods?.has(name) === true ||
        s.staticAccessors?.has(`get:${name}`) === true ||
        s.staticAccessors?.has(`set:${name}`) === true ||
        s.genericStatics?.has(name) === true ||
        // A shadow the collection declined to lower is still a shadow:
        // the classval slot can hold that descendant, and the runtime
        // class decides which own property answers.
        s.uncollectedStatics?.has(name) === true ||
        staticShadowBelow(L, s, name),
    );
  }

/** The nearest GENERIC static declaration of `name` at/above `info` —
   * findStaticOn's twin over the genericStatics tables. */
  export function findGenericStaticOn(L: Lowerer, info: ClassInfo | null,
    name: string,): { declarer: ClassInfo; info: GenericFnInfo } | null {
    for (let c = info; c; c = c.base) {
      const gs = c.genericStatics?.get(name);
      if (gs) return { declarer: c, info: gs };
    }
    return null;
  }

/** A static METHOD taken as a value: the zero-capture closure over its
   * module function — the declared-function-as-value rule verbatim
   * (interned by the backend, so `C.m === C.m` holds). */
  function staticMethodValue(L: Lowerer, declarer: ClassInfo, name: string,
    sig: { params: ParamShape[]; ret: IrType }, blame: ts.Expression, loc: SrcLoc): IrExpr {
    const fnName = `%${declarer.def.name}.static:${name}`;
    L.noteEdge(fnName);
    const funcType: IrType = {
      kind: "func",
      params: sig.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
      ret: sig.ret,
      ...(sig.params.some((p) => p.mode === "dynRest") ? { rest: true as const } : {}),
      // A SPELLED rest slot: the value's last parameter IS the pack, and
      // the func type must say so or a fixed-arity slot binds the first
      // argument where the array belongs (IrType.restIn; lambdaSignature
      // marks the literal side of the same fact).
      ...(sig.params.some((p) => p.mode === "rest") ? { restIn: true as const } : {}),
    };
    L.requireExactArityValue(blame, blame, sig.params, funcType);
    return { kind: "closure", fnName, captures: [], type: funcType, loc };
  }

/** The class itself taken as a VALUE (`const X = C`, an argument, an
   * array element, a class expression's result): the classRef over the
   * per-class immortal class object. The construct thunk needs a thunk-
   * shaped constructor, so classes whose construction is libCall-shaped —
   * the runtime-provided builtins and anything inheriting a builtin
   * constructor (Error/EventEmitter/stream chains complete their `new`
   * by special rules) — are named fences here. The constructor edge is
   * noted at every classRef: a value can always be constructed through. */
  export function classValueRef(L: Lowerer, info: ClassInfo, blame: ts.Node): IrExpr {
    // A per-evaluation class's own NAME read as a value (`class X { m() { return X } }`):
    // that evaluation's object, reached through the instance in its own members.
    if (info.evalClass !== undefined) {
      // Inside the evaluation's own static side (static methods and static
      // initializers), `this` IS the evaluation.
      if (L.currentClass?.evalStaticOf === info) {
        const sth = L.resolveThis(blame);
        if (sth) return { kind: "varRef", localId: sth.id, type: sth.type, loc: locOf(blame) };
      }
      const th = L.currentClass === info ? L.resolveThis(blame) : null;
      if (!th) {
        L.unsupported(
          "SC1090",
          blame,
          "a class expression inside a function named as a value outside its own instance members (each evaluation is a distinct class)",
        );
      }
      const loc = locOf(blame);
      return {
        kind: "fieldGet",
        obj: { kind: "varRef", localId: th.id, type: th.type, loc },
        className: info.def.name,
        field: "%cls",
        type: info.captures![0]!.type,
        loc,
      };
    }
    const display = info.def.name.replace(/^%|^%m\d+\./, "");
    fenceDecorationThrows(L, info, blame);
    if (info.generic) {
      // `typeof Box` — the uninstantiated FAMILY as a value: no thunk, no
      // single constructor ABI. INSTANTIATIONS have class objects
      // (`const B = Box<number>`, `new (v: number) => Box<number>` slots).
      L.unsupported(
        "SC1090",
        blame,
        `generic classes as values ('typeof ${display}' keeps the type parameter — instantiation expressions ('${display}<number>') and concrete constructor-typed slots compile)`,
      );
    }
    if (info.builtinError || info.builtinEmitter || info.builtinStream !== undefined) {
      L.unsupported(
        "SC1090",
        blame,
        `builtin classes as values ('${display}' is runtime-provided — reference program-declared classes instead)`,
      );
    }
    L.noteEdge(`%${info.def.name}.constructor`);
    return {
      kind: "classRef",
      className: info.def.name,
      type: { kind: "classval", className: info.def.name },
      loc: locOf(blame),
    };
  }

/** Constructor-ABI equality — the classval widening rule: a classval(D)
   * value may flow into a classval(C) slot only when D's completed
   * constructor signature equals C's (same count, modes, and ABI types),
   * which is what keeps newValue completion against C's one signature
   * sound for every value legally in the slot. */
  export function ctorAbiEquals(L: Lowerer, sub: ClassInfo, sup: ClassInfo): boolean {
    const a = sub.ctorParams;
    const b = sup.ctorParams;
    return a.length === b.length && a.every((p, i) => p.mode === b[i]!.mode && typeEquals(p.type, b[i]!.type));
  }

/** `C.x` where C is a class declared in the program and x a static
   * member of its chain: field reads are the module global, static
   * methods become interned closures, and `.name` folds to the class's
   * compile-time name. Null for everything else — unresolved members
   * fall through to the ordinary chain so the static fence or the
   * generic member rejection names the site. */
  /** The value symbol a CLASS receiver spells: a bare name, or a qualified
   * one (`ns.C` over a namespace import, `rs.C` over a require binding of a
   * program module) whose member resolves through the exporter's own table
   * exactly like the bare name does. Null for any other receiver. */
  function classReceiverSymbol(L: Lowerer, recv: ts.Expression): ts.Symbol | null {
    if (ts.isIdentifier(recv)) return L.resolveValueSymbol(recv);
    // `this` in a static member whose receiver is proven to be its declaring class names that class.
    if (isProvenStaticThis(L, recv)) {
      const d = L.staticThisClass!.decl;
      return d !== null && d.name !== undefined ? L.resolveValueSymbol(d.name) ?? null : null;
    }
    if (
      ts.isPropertyAccessExpression(recv) &&
      !recv.questionDotToken &&
      ts.isIdentifier(recv.name) &&
      (nsMemberIdentOf(L, recv) !== null || L.cjsLocalModuleBindingOf(recv.expression))
    ) {
      return L.resolveValueSymbol(recv.name);
    }
    return null;
  }

  /** `C.prototype` for a program class C: the class value's prototype OBJECT as a dyn value. The runtime mints ONE per class (scr_dyn_class.c
   * dyn_class_prototype: `constructor` and the own methods as detached function values) and `Object.getPrototypeOf(instance)` answers the same object, so
   * identity holds both ways. The checker types it as the INSTANCE, which it is not, so the value stays dyn (no narrowing bridge) and its members read
   * through the dyn box. Null (the existing fence) for a generic class, a per-evaluation class and a decorated name that can rebind. */
  export function lowerClassPrototypeRead(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.name.text !== "prototype" || expr.questionDotToken !== undefined || L.chainBlocked(expr)) return null;
    const symbol = classReceiverSymbol(L, expr.expression);
    if (symbol === null) return null;
    const info = L.classBySymbol.get(symbol);
    if (info === undefined || info.generic || info.evalClass !== undefined || info.classDecorators?.valueGlobalId !== undefined) return null;
    const why = protoContextRefusal(expr, false);
    if (why !== null) {
      // `Object.defineProperty(C.prototype, ...)` / `defineProperties` keep the diagnostic they always had (the static-member fence at lowerStaticFieldRead):
      // their first argument is not a position this value can fill, and the older text names the real limit (no prototype definition).
      let top: ts.Node = expr;
      while (top.parent !== undefined && (ts.isParenthesizedExpression(top.parent) || ts.isNonNullExpression(top.parent))) top = top.parent;
      const call = top.parent;
      if (
        call !== undefined && ts.isCallExpression(call) && call.arguments[0] === top && ts.isPropertyAccessExpression(call.expression) &&
        (call.expression.name.text === "defineProperty" || call.expression.name.text === "defineProperties") &&
        ts.isIdentifier(call.expression.expression) && call.expression.expression.text === "Object"
      ) return null;
      L.unsupported("SC1090", expr, why);
    }
    const loc = locOf(expr);
    const cls: IrExpr = {
      kind: "dynFrom",
      value: { kind: "classRef", className: info.def.name, type: { kind: "classval", className: info.def.name }, loc },
      type: DYN,
      loc,
    };
    return { kind: "dynKeyGet", key: { kind: "strLit", value: "prototype", type: STRING, loc }, value: cls, type: DYN, loc };
  }

  /** The program class a `C.prototype` / `C.prototype.<m>` expression names, or null (also null for `new.target.prototype`, whose class is the one being constructed). */
  export function protoRootClassOf(L: Lowerer, node: ts.Expression): ClassInfo | null {
    let e: ts.Expression = node;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    while (ts.isPropertyAccessExpression(e) && e.name.text !== "prototype") e = e.expression;
    if (!ts.isPropertyAccessExpression(e) || e.name.text !== "prototype") return null;
    const symbol = classReceiverSymbol(L, e.expression);
    return symbol === null ? null : L.classBySymbol.get(symbol) ?? null;
  }

  /** `C.prototype.<member>` (a method as a function value, `constructor`): read through the prototype object's dyn box, left dyn (the checker's
   * instance type for the receiver would bridge a function value into a method of an instance that is not there). */
  export function lowerClassPrototypeMember(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.questionDotToken !== undefined) return null;
    let inner: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (!ts.isPropertyAccessExpression(inner) || inner.name.text !== "prototype") return null;
    const proto = lowerClassPrototypeRead(L, inner);
    if (proto === null) return null;
    const why = protoContextRefusal(expr, true);
    if (why !== null) L.unsupported("SC1090", expr, why);
    const loc = locOf(expr);
    return { kind: "dynKeyGet", key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) }, value: proto, type: DYN, loc };
  }

  export function lowerStaticFieldRead(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    const symbol = classReceiverSymbol(L, expr.expression);
    if (symbol === null) return null;
    const info =
      (symbol ? L.classBySymbol.get(symbol) : undefined) ??
      // A require binding over `module.exports = class {…}` (the alias
      // lands on the expression's own symbol): resolve/collect on demand,
      // or `C.name` below would fall through to paths that answer for
      // stdlib globals instead of this class.
      propertyAssignedClassInfoOf(L, symbol) ??
      undefined;
    if (!info) return null;
    // A decorated name that can REBIND (a replacing decorator): the
    // receiver is the decoration result, not the declaration — fall
    // through to the through-a-VALUE paths (lowerClassValueProperty),
    // whose devirtualization and .name rules answer for every legal
    // runtime value.
    if (info.classDecorators?.valueGlobalId !== undefined) return null;
    // The RECEIVER is an ambient `declare class` nothing defines. Node
    // erases the declaration, so `Amb.name` is a ReferenceError on `Amb`
    // — it never reaches the property. The `.name` fold at the bottom of
    // this function is a compile-time constant read off the collected
    // shape, so it answered `"Amb"` and the program ran on: measured
    // WRONG at exit 0 on both backends, where Node exits 1. Every other
    // member took the "static member has no lowering" refusal, which is
    // loud but names the wrong cause. Both answer with the throw now.
    if (ts.isIdentifier(expr.expression) && ambientUndefinedClassSymbolOf(L, expr.expression) !== null) {
      return nsUndefRead(
        L,
        expr.expression.text,
        expr,
        ambientUndefReadType(L, expr) ?? F64,
      );
    }
    // A class whose DEFINITION provably throws collected as a member-less
    // shell, so every static read misses and would report "the static
    // member 's' … has no lowering" — a true sentence about a class that
    // does not exist, naming the wrong cause. The shell's own diagnostic
    // is the one that explains the program.
    fenceDecorationThrows(L, info, expr);
    const loc = locOf(expr);
    const found = findStaticOn(L, info, expr.name.text);
    // A #private static resolves only through the DECLARING class's own
    // name: in JS the brand lives on that one constructor object, so
    // `D.#s` (a subclass receiver) throws Node's TypeError instead of
    // reaching up the chain — fenced rather than silently resolved.
    if (found && expr.name.text.startsWith("#") && found.declarer !== info) {
      L.unsupported(
        "SC1090",
        expr,
        `reading the private static '${expr.name.text}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
      );
    }
    if (found?.field !== undefined) {
      if (found.field.lying === true) {
        const lr = L.lyingRead({ kind: "varRef", localId: found.field.globalId, type: found.field.type, loc }, expr);
        if (lr) return lr;
      }
      return L.maybeNarrow(
        { kind: "varRef", localId: found.field.globalId, type: found.field.type, loc },
        expr,
      );
    }
    if (found) {
      return staticMethodValue(L, found.declarer, expr.name.text, found.method, expr, loc);
    }
    {
      const acc = staticAccessorRead(L, info, expr, loc, false);
      if (acc) return acc;
    }
    {
      const defined = definedStaticRead(L, info, expr, loc);
      if (defined) return defined;
    }
    {
      const bagged = staticBagRead(L, info, expr, loc);
      if (bagged) return bagged;
    }
    // A GENERIC static method as a VALUE: the pinned-value rule verbatim
    // (lowerGenericFnValue) — a slot spelling one concrete signature names
    // an instance, an unpinned reference fences by name.
    {
      const gfound = findGenericStaticOn(L, info, expr.name.text);
      if (gfound) return L.lowerGenericFnValue(expr, gfound.info);
    }
    // `C.name` — the JS-observable class name, a compile-time constant on
    // the direct spelling (tsc rejects user statics named `name`, so the
    // chain above can never shadow it in TypeScript sources).
    if (expr.name.text === "name" && info.def.jsName !== undefined) {
      return { kind: "strLit", value: info.def.jsName, type: STRING, loc };
    }
    return null;
  }

/** The dyn property table of an UNDECLARED static of a standalone program
   * class: `C.k = v` in a JS function body where no static field, method or
   * accessor of `k` exists anywhere in C's chain. JS stores an OWN property
   * on the class object (mysql2's `Packet._mockBuffer`, written from a static
   * method and read back through the class's name). One table per class,
   * created on first demand (cls.propsEnsure); the global is the storage.
   * Sound only for a class with no base and no subclass: a chain read or a
   * subclass write would need the inherited own properties walked, which this
   * table does not model, so those keep their fences. */
  export function staticBagEligible(info: ClassInfo, name: string): boolean {
    if (name === "name" || name === "length" || name === "prototype" || name.startsWith("#")) return false;
    // Every class up the chain must be a program class whose own statics are all collected: the read below walks the chain
    // bag by bag, which is JS's own-then-inherited lookup, and a builtin or an uncollected static would end it elsewhere.
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinError || c.builtinEmitter || c.builtinStream !== undefined || c.decl === null) return false;
      if (c.uncollectedStatics?.has(name) === true) return false;
      // A static the class chain declares (a field, a method, a generic method, an accessor) is read through its own story, never
      // through the table of undeclared ones.
      if (c.staticFields.some((s) => s.name === name) || c.staticMethods?.has(name) === true || c.genericStatics?.has(name) === true ||
          c.staticAccessors?.has(`get:${name}`) === true || c.staticAccessors?.has(`set:${name}`) === true) return false;
    }
    return true;
  }

  /** The table global and its one-shot init flag. A DYN global is NULL until
   * its first assignment, and a read retains it, so the first use must be the
   * guarded creation below, never a bare read. */
  export function staticBagOf(L: Lowerer, info: ClassInfo): string {
    const id = `%g.%statics.${info.def.name}`;
    if (!L.globalsList.some((g) => g.id === id)) {
      L.globalsList.push({ id, name: "%statics", type: DYN, mutable: true });
      L.globalsList.push({ id: `${id}%inited`, name: "%inited", type: BOOL, mutable: true });
    }
    return id;
  }

  /** The class's table accessor: a lifted function that creates the table
   * on first call (`if (!inited) { bag = cls.propsEnsure(undefined); inited =
   * true; } return bag;`). A call, not a statement inside the expression, so
   * the read and write sites stay straight-line; every use goes through it,
   * so the NULL global is never read bare. */
  function staticBagFn(L: Lowerer, info: ClassInfo, loc: SrcLoc): string {
    const bag = staticBagOf(L, info);
    const flag = `${bag}%inited`;
    const fnName = `%${info.def.name}.statics:bag`;
    if (!L.liftedFns.some((f) => f.name === fnName)) {
      const ref = (id: string, type: IrType): IrExpr => ({ kind: "varRef", localId: id, type, loc });
      L.liftedFns.push({
        name: fnName,
        params: [],
        returnType: DYN,
        locals: [],
        body: [
          {
            kind: "if",
            cond: ref(flag, BOOL),
            then: [],
            else_: [
              { kind: "assign", localId: bag, value: { kind: "libCall", fn: "cls.propsEnsure", args: [dynUndefinedExpr(loc)], type: DYN, loc }, loc },
              { kind: "assign", localId: flag, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
            ],
            loc,
          },
          { kind: "return", value: ref(bag, DYN), loc },
        ],
        loc,
      });
    }
    return fnName;
  }

  /** The keys the program installs on a class VALUE with `Object.defineProperty(C, "k", ...)` (a string-literal key; the class named by its own
   * identifier). Such a key is a property DESCRIPTOR of the class object -- an accessor whose getter runs with `this` bound to the class and
   * whose setter takes `C.k = v` -- which lives in the class value's own property table, not in the table of undeclared statics. Whole-program,
   * computed once. */
  function definedStaticKeys(L: Lowerer, info: ClassInfo): ReadonlySet<string> {
    const cache = ((L as unknown as { definedStaticKeyCache?: Map<ts.Node, Set<string>> }).definedStaticKeyCache ??= new Map());
    const decl = info.decl;
    if (decl === null || decl === undefined) return new Set();
    let all = cache.get(decl);
    if (all) return all;
    all = new Set();
    cache.set(decl, all);
    const classSym = L.checker.getSymbolAtLocation((decl as ts.ClassDeclaration).name ?? decl);
    if (!classSym) return all;
    for (const sf of L.program.getSourceFiles()) {
      if (sf.isDeclarationFile) continue;
      const stack: ts.Node[] = [sf];
      while (stack.length > 0) {
        const n = stack.pop()!;
        if (
          ts.isCallExpression(n) && n.arguments.length === 3 && ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === "defineProperty" && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "Object" &&
          ts.isStringLiteralLike(n.arguments[1]!) &&
          ((ts.isIdentifier(n.arguments[0]!) && (L.resolveValueSymbol(n.arguments[0]!) === classSym ||
            (n.arguments[0]!.getText() === "exports" && isCjsJsFile(sf) && (L.typeOf(n.arguments[0]!) as ts.Type).getSymbol?.() === classSym))) ||
            (isModuleExportsAccess(n.arguments[0]!) && isCjsJsFile(sf) && (L.typeOf(n.arguments[0]!) as ts.Type).getSymbol?.() === classSym))
        ) {
          all.add((n.arguments[1] as ts.StringLiteralLike).text);
        }
        ts.forEachChild(n, (c) => { stack.push(c); });
      }
    }
    return all;
  }

  /** The class VALUE as a dyn box, the target of the by-key read/write of a descriptor-installed static. */
  function classValueBox(info: ClassInfo, loc: SrcLoc): IrExpr {
    return { kind: "dynFrom", value: { kind: "classRef", className: info.def.name, type: { kind: "classval", className: info.def.name }, loc }, type: DYN, loc };
  }

  /** `C.k` where `k` was installed by Object.defineProperty(C, "k", ...): the read asks the class value's own property table (its getter runs
   * with `this` bound to the class). Optional: an absent key reads undefined. */
  function definedStaticRead(L: Lowerer, info: ClassInfo, expr: ts.PropertyAccessExpression, loc: SrcLoc): IrExpr | null {
    if (!definedStaticKeys(L, info).has(expr.name.text)) return null;
    return L.maybeNarrow(
      { kind: "dynKeyGet", key: { kind: "strLit", value: expr.name.text, type: STRING, loc }, optional: true, value: classValueBox(info, loc), type: DYN, loc },
      expr,
    );
  }

  /** `C.k` read for an eligible class: the table's own value, undefined when
   * absent (optional dyn key read, like the file's exports bag). */
  function staticBagRead(L: Lowerer, info: ClassInfo, expr: ts.PropertyAccessExpression, loc: SrcLoc): IrExpr | null {
    if (!staticBagEligible(info, expr.name.text)) return null;
    const key = (): IrExpr => ({ kind: "strLit", value: expr.name.text, type: STRING, loc });
    // JS reads the class's own property, then the one its base class has, and so on up: each class owns one table, a write
    // through a name lands in that class's table, and the read walks the tables until one holds the key.
    const read = (c: ClassInfo): IrExpr => {
      const fnName = staticBagFn(L, c, loc);
      L.noteEdge(fnName);
      const own: IrExpr = {
        kind: "dynKeyGet",
        key: key(),
        optional: true,
        value: { kind: "call", callee: fnName, args: [], type: DYN, loc },
        type: DYN,
        loc,
      };
      if (c.base === null) return own;
      return {
        kind: "ternary",
        cond: { kind: "libCall", fn: "cls.propsHas", args: [{ kind: "call", callee: fnName, args: [], type: DYN, loc }, key()], type: BOOL, loc },
        then: own,
        else_: read(c.base),
        type: DYN,
        loc,
      };
    };
    return L.maybeNarrow(read(info), expr);
  }

  /** `C.k = v` statement for an eligible class: the table's keySet. */
  export function staticBagWrite(L: Lowerer, info: ClassInfo, expr: ts.BinaryExpression & { left: ts.PropertyAccessExpression }): IrStmt | null {
    if (definedStaticKeys(L, info).has(expr.left.name.text)) {
      // A descriptor-installed static: the write goes to the class value's own table, where the setter runs with `this` bound to the class.
      const wloc = locOf(expr);
      const wl = L.lowerExprExpecting(expr.right, DYN);
      const wv = wl.type.kind === "dyn" ? wl : L.coerceInto(expr.right, wl, DYN);
      return {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "dyn.keySet", args: [classValueBox(info, wloc), { kind: "strLit", value: expr.left.name.text, type: STRING, loc: wloc }, wv], type: VOID, loc: wloc },
        loc: wloc,
      };
    }
    if (!staticBagEligible(info, expr.left.name.text)) return null;
    const loc = locOf(expr);
    const fnName = staticBagFn(L, info, loc);
    L.noteEdge(fnName);
    const lowered = L.lowerExprExpecting(expr.right, DYN);
    const value = lowered.type.kind === "dyn" ? lowered : L.coerceInto(expr.right, lowered, DYN);
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keySet",
        args: [{ kind: "call", callee: fnName, args: [], type: DYN, loc }, { kind: "strLit", value: expr.left.name.text, type: STRING, loc }, value],
        type: VOID,
        loc,
      },
      loc,
    };
  }

/** `C.p` where p is a static getter: a call of `%C.static:get:p`. Null when
   * the class chain declares no accessor of that name, or no GETTER (a
   * setter-only property reads undefined in JS — the use keeps the fence).
   * Through a class VALUE the read devirtualizes only when no strict
   * descendant redeclares the member (staticShadowBelow), like methods. */
  function staticAccessorRead(L: Lowerer, info: ClassInfo, expr: ts.PropertyAccessExpression,
    loc: SrcLoc, throughValue: boolean,): IrExpr | null {
    const acc = findStaticAccessorOn(L, info, expr.name.text);
    if (!acc?.get) return null;
    if (throughValue && staticShadowBelow(L, info, expr.name.text)) {
      L.unsupported(
        "SC1090",
        expr,
        `reading the static accessor '${expr.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    const fnName = `%${acc.declarer.def.name}.static:get:${expr.name.text}`;
    L.noteEdge(fnName);
    return { kind: "call", callee: fnName, args: [], type: acc.get.ret, loc };
  }

/** The read/write halves of a COMPOUND assignment (`C.n += 1`, `C.n++`,
   * `--C.n`) whose target is a static member reached through the class's
   * own name: a static FIELD (the module global, read and assigned) or a
   * static accessor PAIR (get, combine, set). Null when the receiver is
   * not exactly a program class or names neither. Writing an inherited
   * static through a subclass name creates an OWN property in JS, and a
   * readonly one throws, so both keep a named fence; an accessor pair whose
   * halves differ in type cannot run one operator over both (the fence
   * fieldCompoundParts applies to instance accessors). */
  export function staticCompoundTarget(L: Lowerer, access: ts.PropertyAccessExpression):
    { type: IrType; read: IrExpr; write: (v: IrExpr) => IrStmt } | null {
    if (access.questionDotToken !== undefined || !(ts.isIdentifier(access.expression) || isProvenStaticThis(L, access.expression))) return null;
    const info = ts.isIdentifier(access.expression) ? exactClassOfReceiver(L, access.expression) : L.staticThisClass;
    if (!info) return null;
    const name = access.name.text;
    const loc = locOf(access);
    const found = findStaticOn(L, info, name);
    if (found?.field !== undefined) {
      const f = found.field;
      if (found.declarer !== info) {
        L.unsupported(
          "SC1090",
          access,
          `assigning the inherited static '${name}' through a subclass name (JS creates an OWN property on the subclass — assign through '${found.declarer.def.jsName ?? found.declarer.def.name}' instead)`,
        );
      }
      if (f.readonly) L.unsupported("SC1090", access, `assigning the readonly static '${name}'`);
      if (f.lying === true && f.type.kind === "union") {
        // A widened `static n: number;` slot: the operator runs on the
        // declared T (undefined reads as NaN / "undefined"), and the result
        // wraps back into the union.
        const plainT = L.lyingTargetOf(f.type);
        if (plainT !== null && (plainT.kind === "f64" || plainT.kind === "string")) {
          const raw: IrExpr = { kind: "varRef", localId: f.globalId, type: f.type, loc };
          let pRead: IrExpr | null = null;
          if (plainT.kind === "string") pRead = L.ensureString(raw, access);
          else {
            const h = L.deferredReadHelper(f.type.unionId, plainT, loc);
            if (h) pRead = { kind: "call", callee: h, args: [raw], type: plainT, loc };
          }
          const tag = L.armTag(f.type.unionId, plainT);
          if (pRead !== null && tag >= 0) {
            const uid = f.type.unionId;
            return {
              type: plainT,
              read: pRead,
              write: (v) => ({ kind: "assign", localId: f.globalId, value: { kind: "unionWrap", unionId: uid, tag, value: v, type: f.type, loc }, loc }),
            };
          }
        }
      }
      return {
        type: f.type,
        read: { kind: "varRef", localId: f.globalId, type: f.type, loc },
        write: (v) => ({ kind: "assign", localId: f.globalId, value: v, loc }),
      };
    }
    if (found !== null) return null;
    const acc = findStaticAccessorOn(L, info, name);
    if (!acc?.get || !acc.set || acc.set.params.length !== 1) return null;
    const writeT = acc.set.params[0]!.type;
    if (!typeEquals(acc.get.ret, writeT)) {
      L.unsupported(
        "SC1090",
        access,
        `compound assignment through the static accessor pair '${name}', whose halves have different types (it reads as '${L.fmt(acc.get.ret)}' and writes as '${L.fmt(writeT)}' — read, combine and assign in separate statements)`,
      );
    }
    const getName = `%${acc.declarer.def.name}.static:get:${name}`;
    const setName = `%${acc.declarer.def.name}.static:set:${name}`;
    L.noteEdge(getName);
    L.noteEdge(setName);
    return {
      type: acc.get.ret,
      read: { kind: "call", callee: getName, args: [], type: acc.get.ret, loc },
      write: (v) => ({ kind: "exprStmt", expr: { kind: "call", callee: setName, args: [v], type: VOID, loc }, loc }),
    };
  }

/** The call a static-accessor WRITE statement `C.p = v` lowers to: the
   * setter `%C.static:set:p` with the value coerced into its parameter.
   * Null when no setter exists on the chain (the caller keeps its fences). */
  export function staticAccessorWrite(L: Lowerer, info: ClassInfo, access: ts.PropertyAccessExpression,
    rhs: ts.Expression, loc: SrcLoc, throughValue: boolean,): IrExpr | null {
    const acc = findStaticAccessorOn(L, info, access.name.text);
    if (!acc?.set || acc.set.params.length !== 1) return null;
    if (throughValue && staticShadowBelow(L, info, access.name.text)) {
      L.unsupported(
        "SC1090",
        access,
        `assigning the static accessor '${access.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    const fnName = `%${acc.declarer.def.name}.static:set:${access.name.text}`;
    L.noteEdge(fnName);
    const value = L.lowerExprExpecting(rhs, acc.set.params[0]!.type);
    return { kind: "call", callee: fnName, args: [value], type: VOID, loc };
  }

/** NamedEvaluation's answer for a class expression's `.name`: its own
   * declared name, else the binding name when the expression is the
   * direct initializer of a variable declaration / the RHS of a simple
   * assignment / an object-literal property value / a default parameter —
   * "" everywhere else (array elements, call arguments). Verified against
   * Node for each shape. */
  export function namedEvaluationNameOf(expr: ts.ClassExpression): string { return namedEvaluationName(expr); }
  function namedEvaluationName(expr: ts.ClassExpression): string {
    if (expr.name) return expr.name.text;
    let p: ts.Node = expr.parent;
    while (ts.isParenthesizedExpression(p)) p = p.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer !== undefined) return p.name.text;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(p.left)) return p.left.text;
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (ts.isParameter(p) && ts.isIdentifier(p.name)) return p.name.text;
    return "";
  }

/** A class EXPRESSION's ClassInfo: collection on first encounter (the
   * declaration path over the shared ClassLikeDeclaration machinery, with
   * NamedEvaluation supplying the runtime .name), idempotent per node —
   * probeLower's speculative visits and the heritage recursion reuse the
   * first collection. The honest v1 boundary is TOP-LEVEL evaluation
   * positions only: each evaluation of a class expression in JS mints a
   * DISTINCT class (fresh identity, fresh statics), and one immortal
   * class object is exact only for expressions that evaluate exactly
   * once. Statics-bearing expressions additionally restrict to positions
   * where "immediately before the enclosing statement" IS the evaluation
   * point (lowerFileInit drains pendingClassExprInits there). */
  export function lowerClassExpressionInfo(L: Lowerer, expr: ts.ClassExpression): ClassInfo {
    const cached = L.exprClassInfoByNode.get(expr);
    // A per-evaluation class is a value of its evaluation, never a static class
    // some consumer (heritage, property-assigned exports, mixin arguments) can
    // use by name: those keep the fence below.
    if (cached && cached.evalClass === undefined) return cached;
    // Reentrancy guard: heritage resolution can DEMAND another class
    // expression's collection (extends through property assignments —
    // propertyAssignedClassInfoOf), so a cyclic base chain would re-enter
    // its own collection here. The tsc gate rejects every such cycle it
    // can see (TS2506/TS2303 — direct, indirect, and cross-file require
    // cycles all probed); this fence is the backstop that turns anything
    // it misses into a diagnostic instead of a stack overflow.
    if (L.collectingExprClasses.has(expr)) {
      L.unsupported(
        "SC1090",
        expr,
        "class expressions whose extends chain re-enters their own collection (a cyclic base through property assignments)",
      );
    }
    if (L.instantiationContext) {
      L.unsupported(
        "SC1090",
        expr,
        "class expressions inside generic functions (each instantiation would need its own class)",
      );
    }
    for (let p: ts.Node = expr.parent; !ts.isSourceFile(p); p = p.parent) {
      if (ts.isFunctionLike(p) || ts.isClassStaticBlockDeclaration(p)) {
        L.unsupported(
          "SC1090",
          expr,
          "class expressions inside functions (each evaluation creates a DISTINCT class in JS — fresh identity, fresh statics; declare the class at top level)",
        );
      }
    }
    L.collectingExprClasses.add(expr);
    try {
      L.collectClassShapeInner(expr, namedEvaluationName(expr));
    } finally {
      L.collectingExprClasses.delete(expr);
    }
    const info = L.classes.get(L.classNamer(expr));
    if (!info) throw new PoisonError(); // collection poisoned and reported
    L.exprClassInfoByNode.set(expr, info);
    L.exprClasses.push(info);
    L.onExprClassCollected?.(info);
    // Static field initializers and static blocks run when the class
    // expression EVALUATES. The supported positions evaluate exactly once,
    // at the top-level statement containing the expression — the pending
    // buffer lands them immediately before that statement (lowerFileInit
    // drains it), which is JS's order for whole-initializer positions.
    // Anything subtler (multi-declarator statements, arguments evaluated
    // after other side effects) is a named fence, never a reordering.
    if (info.staticFields.length > 0 || (info.staticBlocks?.length ?? 0) > 0) {
      let holder: ts.Node = expr.parent;
      while (
        ts.isParenthesizedExpression(holder) || ts.isClassExpression(holder) ||
        ts.isHeritageClause(holder) || ts.isExpressionWithTypeArguments(holder)
      ) {
        holder = holder.parent;
      }
      const wholeInit =
        (ts.isVariableDeclaration(holder) &&
          holder.initializer !== undefined &&
          ts.isVariableDeclarationList(holder.parent) &&
          holder.parent.declarations.length === 1 &&
          ts.isVariableStatement(holder.parent.parent) &&
          ts.isSourceFile(holder.parent.parent.parent)) ||
        (ts.isBinaryExpression(holder) &&
          holder.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isExpressionStatement(holder.parent) &&
          ts.isSourceFile(holder.parent.parent)) ||
        (ts.isExpressionStatement(holder) && ts.isSourceFile(holder.parent));
      if (!wholeInit) {
        L.unsupported(
          "SC1090",
          expr,
          "class expressions with static initializers or static blocks outside a whole-initializer position (their declaration-time code must run exactly where the expression evaluates — bind the class in its own top-level `const C = class …` statement)",
        );
      }
      L.pendingClassExprInits.push(...L.lowerStaticFieldInits(info));
    }
    return info;
  }

/** `class {…}` in expression position: a class definition bound to no
   * statement — once the static side is a value, the expression IS the
   * definition plus a classRef over it. A DECORATED class expression
   * whose decoration provably throws (the ambient-decorator shape) never
   * mints a class at all: evaluating the expression IS the
   * ReferenceError, so it lowers to exactly that read — every evaluation
   * throws identically, which is why the once-evaluated restriction and
   * the member fences don't apply. */
  export function lowerClassExpression(L: Lowerer, expr: ts.ClassExpression): IrExpr {
    // Deliberately still gated on DECORATORS. `class extends <ambient
    // declare class> {}` throws the same ReferenceError at the same
    // point, but answering it HERE types the whole expression by the
    // undefRead's F64 dummy, and the consumer of a class expression is
    // normally a binding that wants a classval: `const K = class extends
    // Ambient {}` then reports `'number' values where 'typeof cx67.' is
    // expected` — a refusal that names the dummy instead of the cause.
    // Measured, not assumed. The heritage guard in collectClassShapeInner
    // answers that shape with the cause instead. Making it a MATCH means
    // making the BINDING a trap binding (L.trapBindings), which is a
    // separate change to ambientUndefVarRootOf.
    if (
      decoratorNodesOf(expr).length > 0 ||
      expr.members.some((m) => decoratorNodesOf(m).length > 0)
    ) {
      if (!isJsSourceFile(expr.getSourceFile()) && expr.typeParameters === undefined) {
        const thrown = guaranteedDefinitionThrow(L, expr);
        if (thrown) {
          // The expression's static type never materializes — the read
          // throws — so the nominal IR type only has to satisfy the
          // consumer. F64 is the ambient-undefRead convention.
          return nsUndefRead(L, thrown.name, expr, F64);
        }
      }
    }
    // A class expression inside a function: collected HERE (the evaluation
    // site — the captured bindings are readable) and evaluated to a fresh
    // per-evaluation object.
    if (isEvalClassNode(L, expr)) return lowerEvalClassExpr(L, expr, ensureEvalClass(L, expr));
    return classValueRef(L, lowerClassExpressionInfo(L, expr), expr);
  }

/** The EXACT class a receiver expression is statically known to BE (not
   * merely be typed by): the class name itself, or a `const` binding
   * whose initializer is a class expression / class name. Such receivers
   * can never hold a subclass at runtime, so static WRITES through them
   * hit the declaring class's storage exactly (the shadowing hazards of
   * general class values don't arise). Null for everything else. */
  export function exactClassOfReceiver(L: Lowerer, expr: ts.Expression): ClassInfo | null {
    if (!ts.isIdentifier(expr)) return null;
    const symbol = L.resolveValueSymbol(expr);
    if (!symbol) return null;
    const direct = L.classBySymbol.get(symbol);
    // A rebindable decorated name is NOT exactly its class — the binding
    // may hold a replacing decorator's result (a subclass value), where a
    // static write would create an own property in JS. The general
    // class-value write fence answers instead.
    if (direct) return direct.classDecorators?.valueGlobalId !== undefined ? null : direct;
    const decl = L.checker.valueDeclarationOf(symbol);
    if (
      !decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined ||
      !ts.isVariableDeclarationList(decl.parent) ||
      (decl.parent.flags & ts.NodeFlags.Const) === 0
    ) {
      return null;
    }
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (ts.isClassExpression(init)) {
      // A per-evaluation class is a VALUE (the evaluation object), never "exactly" a static class.
      const ei = L.exprClassInfoByNode.get(init) ?? null;
      return ei?.evalClass !== undefined ? null : ei;
    }
    if (ts.isIdentifier(init)) {
      const initSym = L.resolveValueSymbol(init);
      const aliased = initSym ? (L.classBySymbol.get(initSym) ?? null) : null;
      // `const X = C` over a rebindable decorated name: X holds the
      // decoration result — not exactly C (see the direct case above).
      return aliased?.classDecorators?.valueGlobalId !== undefined ? null : aliased;
    }
    return null;
  }

/** The class a PROPERTY-ASSIGNMENT binding pins — the salsa/CJS
   * declaration forms of a class expression: `Common.I = class {…}`
   * (expando members of a plain object), `exports.I = class {…}` /
   * `module.exports.I = class {…}` (CJS member exports), and
   * `module.exports = class {…}` (the whole-export replacement, whose
   * export symbol requirer bindings alias to). The symbol arrives in two
   * shapes — an ALIAS resolving to the class expression's own symbol
   * (valueDeclaration IS the ts.ClassExpression), or the expando property
   * symbol whose declarations are the assignment BinaryExpressions — and
   * both pin the class exactly when ONE top-level assignment declares it:
   * a reassigned property is a dynamic binding (the runtime class is
   * whichever assignment ran last), so it answers null and the caller's
   * fence names it. Collection is on demand and idempotent
   * (lowerClassExpressionInfo), so resolution order between files and
   * passes never matters. */
  /** A CONST whose initializer, with the type-level wrappers peeled, is a
   * reference to a class declared in the program: `export const C = Impl
   * as unknown as CCtor`, the shape a package uses to publish a class
   * while keeping its implementation unexported. The casts are erasure —
   * the value IS the class's static side — so `new C()` constructs the
   * class the reference names.
   *
   * Deliberately narrow: `const` only (a `let` could later name an
   * unrelated class), a single VALUE declaration, and an initializer that
   * peels to a bare identifier. A conditional or computed initializer
   * names no single class and keeps the fence.
   *
   * Type-only declarations MERGED under the same name do not count against
   * that single-declaration rule. The full published shape is
   *
   *     class Impl { … }                       // unexported
   *     export interface C extends Impl {}     // the instance type
   *     export const C = Impl as unknown as CCtor
   *
   * where the interface is what makes the pattern work at all (it names
   * the instance side while the const names the static side). An interface
   * or type alias contributes NO value, so it cannot make the binding name
   * a different class — only the value declarations can, and there must
   * still be exactly one of those. */
  /** The stdlib symbol a constructor identifier names: the symbol itself when
   * it is a stdlib symbol, or the stdlib member a never-reassigned single-
   * declaration `var`/`const` binds to (`var X = require('m').Member`). Null
   * for anything else. */
  export function stdlibAliasSymbolOf(L: Lowerer, symbol: ts.Symbol | null | undefined): ts.Symbol | null {
    if (!symbol) return null;
    if (L.isStdlibSymbol(symbol)) return symbol;
    const decls = L.checker.declarationsOf(symbol);
    if (decls.length !== 1) return null;
    const decl = decls[0];
    if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return null;
    if (!bindingNeverReassigned(L, symbol, decl)) return null;
    let init: ts.Expression = decl.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertion(init)
    ) {
      init = init.expression;
    }
    if (!ts.isPropertyAccessExpression(init)) return null;
    const raw = L.checker.getSymbolAtLocation(init.name);
    const target = raw && raw.flags & ts.SymbolFlags.Alias ? L.checker.getAliasedSymbol(raw) : raw;
    return target && L.isStdlibSymbol(target) ? target : null;
  }

  export function castAliasedClassInfoOf(L: Lowerer, symbol: ts.Symbol | null | undefined): ClassInfo | null {
    if (!symbol) return null;
    const decls = L.checker
      .declarationsOf(symbol)
      .filter((d) => !ts.isInterfaceDeclaration(d) && !ts.isTypeAliasDeclaration(d));
    if (decls.length !== 1) return null;
    const decl = decls[0];
    if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return null;
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return null;
    let init: ts.Expression = decl.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertion(init)
    ) {
      init = init.expression;
    }
    if (!ts.isIdentifier(init)) return null;
    const classSym = L.resolveValueSymbol(init);
    const info = (classSym ? L.classBySymbol.get(classSym) : undefined) ?? null;
    return annotationNamesAnotherClass(L, decl, info) ? null : info;
  }

  /** The class a `new` expression CONSTRUCTS, resolved through the callee
   * rather than the checker's result type: `new C()` where C is published
   * behind a construct-signature interface types the result as the
   * INTERFACE, so the mapped-type read (exactInstanceClassOf's classOfNew)
   * answers a record and loses the class. Mirrors lowerNew's own
   * resolution chain so both agree on which class a `new` names. */
  export function constructedClassInfoOf(L: Lowerer, expr: ts.Expression | undefined): ClassInfo | null {
    if (expr === undefined) return null;
    let e: ts.Expression = expr;
    // An UPCAST wrapper is peeled, and the class the binding adopts is
    // the CAST TARGET's, not the constructed one: `new D() as B` lowers
    // to B's pointer (the emitted C is a pointer cast through the upcast
    // bridge), so a slot typed D would need a DOWNCAST of its own
    // initializer and fences — measured, `SC1090: 'B1' values where 'D4'
    // is expected`. Typing the slot B is exact: the value IS a B, and
    // `m.toString()` reaches D's override through the virtual arm, which
    // is what the two-step spelling already did.
    //
    // An OBJECT target peels to the target; a RECORD target peels to the
    // CONSTRUCTED class. A cast to `unknown`/`any` leaves the static world
    // and still answers null, so that binding takes the representation the
    // cast actually produces.
    //
    // The record arm was measured, not reasoned. This function used to
    // break on a record target on the grounds that "a cast to a RECORD
    // materializes the shape (4142's price)". Its own sibling disproves
    // that: adoptedInstanceClassOf peels exactly this cast for the
    // IDENTIFIER spelling, and one build of the two spellings emits
    //     static sc_o_Own *sc_g_e_v4;   /* const b = new Own(); b as Rec */
    //     static sc_rs_r0 *sc_g_e_v3;   /* (new Own()) as Rec            */
    // — the record target does not force a materialization, it was simply
    // hiding the `new` from this syntactic test. The same program at BLOCK
    // scope already answered the class for both spellings (lowerVarDecl's
    // adoption arm reads the LOWERED initializer), so before this the one
    // declaration meant two different things at the two scopes — the
    // asymmetry the file-scope adoption arm in lower-modules.ts was added
    // to remove for `const v = live as unknown as { … }`, reaching the one
    // spelling it did not cover. Corpus 4262.
    //
    // Without this, `const m: Rec = new D() as B` folded
    // Object.prototype.toString where `const o: B = new D(); const m:
    // Rec = o` answered D's — two spellings of one thing, one of them
    // silently wrong, and no diagnostic either way. Corpus 4243.
    let castTarget: ClassInfo | null = null;
    for (;;) {
      if (ts.isParenthesizedExpression(e)) { e = e.expression; continue; }
      if (ts.isAsExpression(e) || ts.isTypeAssertion(e) || ts.isSatisfiesExpression(e)) {
        const t = L.mapTypeOf(L.typeOf(e));
        const info = t?.kind === "object" ? (L.classes.get(t.className) ?? null) : null;
        if (info === null) {
          // A RECORD target erases: there is no class to upcast to, so
          // castTarget stays null and the constructed class below is the
          // value's own type. Narrower than adoptedInstanceClassOf's
          // predicate by construction — dyn/jsval/unknown/any targets do
          // not map to `record` and still break here.
          if (t?.kind === "record") { e = e.expression; continue; }
          break;
        }
        castTarget ??= info; // the OUTERMOST target is the value's type
        e = e.expression;
        continue;
      }
      break;
    }
    if (!ts.isNewExpression(e) || !ts.isIdentifier(e.expression)) return null;
    if (castTarget !== null) return castTarget;
    const symbol = L.resolveValueSymbol(e.expression);
    return (
      (symbol ? L.classBySymbol.get(symbol) : undefined) ??
      propertyAssignedClassInfoOf(L, symbol) ??
      castAliasedClassInfoOf(L, symbol) ??
      null
    );
  }

  /** The class INSTANCE a file-scope CONST binding's initializer names
   * through ERASURE — the file-scope face of lowerVarDecl's adoption arm
   * (`!isLet && init.type.kind === "object"` over a record-mapping
   * declared type). collectGlobals runs BEFORE any body lowers, so it
   * cannot ask the lowering what the initializer produced; this mirrors
   * the two spellings whose lowered value provably IS the identifier's own
   * instance:
   *
   *   const v: Iface = live;                       // no cast at all
   *   const v = live as unknown as { … };          // an erasing cast chain
   *
   * A cast is peeled only where lowerAsExpression would ERASE it. Two
   * targets do not erase and are refused rather than predicted: a target
   * that maps to an OBJECT builds the checked-downcast or upcast bridge
   * (so the lowered value's class is the TARGET's, not this identifier's),
   * and `as any` under --dynamic is the island entrance (jsvalIn), whose
   * value is a handle. Everything past an identifier — a call, an element
   * read, a property read — is out: only a plain identifier's flow type is
   * the value the initializer yields with no lowering of its own. */
  /** True when a binding provably HOLDS its initializer for its whole life:
   * a `const`, or a `let`/`var` that nothing in its declaring file ever
   * writes. Both adoption arms rest on that and only on that — the reason
   * they refuse a reassignable binding is that a later assignment could
   * name an unrelated class, and bindingNeverReassigned is exactly the
   * proof that no later assignment exists. Its file walk is the whole story
   * for a module-scope binding (ESM import bindings are read-only, so no
   * other file can write one) and strictly conservative for a block-scoped
   * one, whose writers are a SUBSET of its declaring file.
   *
   * Merged `var` redeclarations are one symbol with several initializers —
   * writes the assignment scan never sees — and are refused, the same fence
   * bindingGenericFnInfoOf draws for the same reason. */
  export function bindingHoldsItsInitializer(L: Lowerer, decl: ts.VariableDeclaration): boolean {
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0) return true;
    if (!ts.isIdentifier(decl.name)) return false;
    const sym = L.checker.getSymbolAtLocation(decl.name);
    if (!sym) return false;
    if (L.checker.declarationsOf(sym).some((d) => d !== decl && ts.isVariableDeclaration(d) && d.initializer !== undefined)) {
      return false;
    }
    return bindingNeverReassigned(L, sym, decl);
  }

  export function adoptedInstanceClassOf(L: Lowerer, decl: ts.VariableDeclaration): string | null {
    if (decl.initializer === undefined) return null;
    if (!bindingHoldsItsInitializer(L, decl)) return null;
    let init: ts.Expression = decl.initializer;
    for (;;) {
      if (ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init)) {
        init = init.expression;
        continue;
      }
      if (ts.isAsExpression(init) || ts.isTypeAssertion(init)) {
        const targetTs = L.checker.getTypeFromTypeNode(init.type);
        if (L.mapTypeOf(targetTs)?.kind === "object") return null;
        if ((targetTs.flags & ts.TypeFlags.Any) !== 0 && L.dynamic) return null;
        init = init.expression;
        continue;
      }
      break;
    }
    if (!ts.isIdentifier(init)) return null;
    const t = L.mapTypeOf(L.typeOf(init));
    return t !== null && t.kind === "object" ? t.className : null;
  }

  /** Does this declaration's own type ANNOTATION name a different class
   * than the one its initializer references? `const s: typeof Animal =
   * Spider` is a WIDENING class-value slot, not the erasure alias the
   * cast-alias rule models: tsc types every use of the binding against
   * the annotation (`new s(2)` answers Animal, `s.name` reads Animal's
   * static side), so pinning the initializer's class here makes the
   * lowering and the checker disagree about one expression — which the
   * IR validator can only report as SC9001, never as a diagnostic.
   *
   * Only an annotation that maps to a class value of its own can
   * disagree. The published-class shape the rule exists for (`export
   * const C = Impl as unknown as CCtor`) annotates a CONSTRUCT-SIGNATURE
   * interface, which maps to no classval at all, so it keeps the alias.
   * An UNANNOTATED binding keeps it too. */
  function annotationNamesAnotherClass(
    L: Lowerer,
    decl: ts.VariableDeclaration,
    info: ClassInfo | null,
  ): boolean {
    if (info === null || decl.type === undefined) return false;
    const declared = L.mapTypeOf(L.checker.getTypeFromTypeNode(decl.type));
    return declared?.kind === "classval" && declared.className !== info.def.name;
  }

  /** The class a CONST binding's initializer names directly, with the
   * type-level wrappers peeled — the declaration-site face of
   * castAliasedClassInfoOf, for callers that hold the declaration rather
   * than its symbol. */
  export function castAliasedClassRefOf(L: Lowerer, decl: ts.VariableDeclaration): ClassInfo | null {
    if (decl.initializer === undefined) return null;
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return null;
    let init: ts.Expression = decl.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertion(init)
    ) {
      init = init.expression;
    }
    if (!ts.isIdentifier(init)) return null;
    const sym = L.resolveValueSymbol(init);
    const info = (sym ? L.classBySymbol.get(sym) : undefined) ?? null;
    return annotationNamesAnotherClass(L, decl, info) ? null : info;
  }

  export function propertyAssignedClassInfoOf(
    L: Lowerer,
    symbol: ts.Symbol | null | undefined,
  ): ClassInfo | null {
    if (!symbol) return null;
    const resolved =
      symbol.flags & ts.SymbolFlags.Alias ? L.checker.getAliasedSymbol(symbol) : symbol;
    const registered = L.classBySymbol.get(resolved);
    if (registered) return registered;
    const decls = L.checker.declarationsOf(resolved);
    // The class expression's OWN symbol (tsgo's answer through CJS export
    // aliases): the declaration is the expression itself. Its top-level
    // assignment statement must be the binding's ONLY producer. The
    // resolved symbol registers in classBySymbol so every downstream
    // path — static reads, the `.name` fold, instanceof — answers like a
    // declaration from then on.
    if (decls.length === 1 && decls[0] !== undefined && ts.isClassExpression(decls[0])) {
      const assign = enclosingTopLevelClassAssignment(decls[0]);
      if (!assign || countAssignmentsTo(assign) !== 1) return null;
      const info = L.lowerClassExpressionInfo(decls[0]);
      L.classBySymbol.set(resolved, info);
      return info;
    }
    // The expando property symbol: every top-level `X.N = …` assignment is
    // one of its declarations — exactly one, binding a class expression,
    // pins the class.
    const assigns = decls.filter(
      (d): d is ts.BinaryExpression =>
        ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken,
    );
    if (assigns.length !== 1 || assigns.length !== decls.length) return null;
    const a = assigns[0]!;
    if (!ts.isExpressionStatement(a.parent) || !ts.isSourceFile(a.parent.parent)) return null;
    let rhs: ts.Expression = a.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    if (!ts.isClassExpression(rhs)) return null;
    const info = L.lowerClassExpressionInfo(rhs);
    L.classBySymbol.set(resolved, info);
    return info;
  }

/** The top-level `… = <this class expression>` assignment a class
   * expression is the (paren-unwrapped) RHS of, or null. */
  function enclosingTopLevelClassAssignment(expr: ts.ClassExpression): ts.BinaryExpression | null {
    let value: ts.Expression = expr;
    while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
    const p = value.parent;
    if (
      !ts.isBinaryExpression(p) || p.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      p.right !== value || !ts.isExpressionStatement(p.parent) || !ts.isSourceFile(p.parent.parent)
    ) {
      return null;
    }
    return p;
  }

/** How many top-level statements of the file assign the same target as
   * `assign` (textual LHS match — `module.exports`, `exports.I`,
   * `Common.I`): a second assignment makes the binding dynamic, so
   * callers refuse to pin the first one's class. */
  function countAssignmentsTo(assign: ts.BinaryExpression): number {
    const sf = assign.getSourceFile();
    // `exports.I` and `module.exports.I` are the SAME binding in Node
    // (exports aliases module.exports until a table replaces it) — fold
    // the member spellings together before comparing.
    const canon = (lhs: ts.Expression): string => {
      const text = lhs.getText().replace(/\s+/g, "");
      return text.startsWith("module.exports.") ? text.slice("module.".length) : text;
    };
    const target = canon(assign.left);
    let n = 0;
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt)) continue;
      const e = stmt.expression;
      if (
        ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        canon(e.left) === target
      ) {
        n++;
      }
    }
    return n;
  }

/** `C.m(args)` / `X.m(args)` — static method calls, on the class name
   * directly or through a class VALUE. Resolution walks the chain
   * (nearest declarer, the compile-time prototype chain); through a
   * VALUE the call devirtualizes exactly when no strict descendant
   * redeclares the member (values never leave the static class's
   * subtree). A func-typed static FIELD in call position reads the
   * global and calls through the value. Null when the receiver isn't a
   * class name/value or the member doesn't resolve (the fences name the
   * site downstream). */
  export function lowerStaticMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(access)) return null;
    // `this.m()` in a static member whose receiver is proven to be the declaring class: a call by the class name.
    if (isProvenStaticThis(L, access.expression)) return staticCallOn(L, call, access, L.staticThisClass!, false);
    // `module.exports.describe()` in a module whose whole export IS a
    // class expression: the receiver is exactly that class (the kept
    // export assignment pins it) — the direct-name rules apply.
    if (!ts.isIdentifier(access.expression)) {
      if (!isModuleExportsAccess(access.expression) || !isCjsJsFile(access.getSourceFile())) {
        const qualified = classReceiverSymbol(L, access.expression);
        const qInfo = qualified ? L.classBySymbol.get(qualified) : undefined;
        if (!qInfo || qInfo.classDecorators?.valueGlobalId !== undefined) return null;
        return staticCallOn(L, call, access, qInfo, false);
      }
      const whole = cjsClassExprWholeExportOf(access.getSourceFile());
      if (!whole) return null;
      return staticCallOn(L, call, access, L.lowerClassExpressionInfo(whole.classExpr), false);
    }
    const symbol = L.resolveValueSymbol(access.expression);
    const direct =
      (symbol ? L.classBySymbol.get(symbol) : undefined) ??
      // A require binding over `module.exports = class {…}`: the alias
      // lands on the expression's own symbol — exact, like the name.
      propertyAssignedClassInfoOf(L, symbol) ??
      // A declaration-file class paired with the module's constructor (export =).
      pairedProtoClassOfValue(L, access.expression) ??
      undefined;
    let info = direct ?? null;
    // A rebindable decorated name is a class VALUE receiver: the call
    // devirtualizes under the value rules (shadow fences below).
    let throughValue = direct?.classDecorators?.valueGlobalId !== undefined;
    if (!info) {
      const recvT = L.mapTypeOf(L.typeOf(access.expression));
      if (recvT?.kind !== "classval") return null;
      info = L.classes.get(recvT.className) ?? null;
      throughValue = true;
    }
    if (!info) return null;
    return staticCallOn(L, call, access, info, throughValue);
  }

/** True when a class-VALUE receiver can only hold `info`'s own class
   * object at runtime: the receiver provably IS the class
   * (exactClassOfReceiver — the name, or a const bound to the class
   * expression / class name), or `info` is a LEAF class, so no strict
   * descendant exists to flow into the slot (the static-write path's
   * rule — a rebindable decorated name rides this arm, since replacement
   * decorators fence any class with subclasses before minting the
   * rebindable global). Exactly then a #private static access through
   * the value always carries the declaring class's brand — Node's
   * TypeError cannot arise. */
  function classValueIsExactlyOwn(L: Lowerer, recv: ts.Expression, info: ClassInfo): boolean {
    return exactClassOfReceiver(L, recv) === info || info.subclasses.length === 0;
  }

  function staticCallOn(
    L: Lowerer,
    call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
    info: ClassInfo,
    throughValue: boolean,
  ): IrExpr | null {
    const loc = locOf(call);
    // #private statics: through-a-VALUE receiver the call devirtualizes
    // exactly when the value can only BE the declaring class
    // (classValueIsExactlyOwn — a slot that could hold a descendant at
    // runtime fences, since only the declaring class object carries the
    // brand in JS), and the direct spelling resolves only on the
    // declaring class itself — `D.#s` is Node's TypeError.
    if (access.name.text.startsWith("#") && throughValue && !classValueIsExactlyOwn(L, access.expression, info)) {
      L.unsupported(
        "SC1090",
        call,
        `calling the private static '${access.name.text}' through a class value (JS brands the declaring class object alone — call it through the class's own name)`,
      );
    }
    const found = findStaticOn(L, info, access.name.text);
    if (found && access.name.text.startsWith("#") && found.declarer !== info) {
      L.unsupported(
        "SC1090",
        call,
        `calling the private static '${access.name.text}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
      );
    }
    if (!found) {
      // GENERIC static methods: monomorphized like top-level generic
      // functions, called directly as `%C.static:m%n` — with the same
      // through-a-VALUE shadowing fence as plain statics.
      const gfound = findGenericStaticOn(L, info, access.name.text);
      if (!gfound) return null;
      if (throughValue && staticShadowBelow(L, info, access.name.text)) {
        L.unsupported(
          "SC1090",
          call,
          `calling the static member '${access.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
        );
      }
      const instance = genericCallInstance(L, call, gfound.info);
      const args = L.completeArgs(call.arguments, instance.params, loc, call);
      return { kind: "call", callee: instance.name, args, type: instance.returnType, loc };
    }
    if (throughValue && staticShadowBelow(L, info, access.name.text)) {
      L.unsupported(
        "SC1090",
        call,
        `calling the static member '${access.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    if (found.field !== undefined) {
      // A func-typed static field in call position: read the global,
      // call through the value (the ctor-assigned-callback pattern).
      if (found.field.type.kind !== "func") return null;
      const callee: IrExpr = { kind: "varRef", localId: found.field.globalId, type: found.field.type, loc };
      const params = found.field.type.params;
      const args = call.arguments.map((a, i) => L.lowerExprExpecting(a, params[i]));
      for (let i = args.length; i < params.length; i++) {
        const absent = omittedArgFor(L, params[i]!, loc);
        if (!absent) {
          L.unsupported("SC1090", call, "calls omitting a non-optional parameter of the callee's type");
        }
        args.push(absent);
      }
      return { kind: "callValue", callee, args, type: found.field.type.ret, loc };
    }
    const fnName = `%${found.declarer.def.name}.static:${access.name.text}`;
    L.noteEdge(fnName);
    const args = L.completeArgs(call.arguments, found.method.params, loc, call);
    return { kind: "call", callee: fnName, args, type: found.method.ret, loc };
  }

/** `obj.constructor.name` over a class INSTANCE: the name of the instance's
   * DYNAMIC class (the idiom every error base class, logger and registry
   * spells, and the way `get name() { return this.constructor.name }` makes a
   * subclass answer to its own name). The receiver's static class says nothing
   * about the dynamic one inside a hierarchy, so the read is a libCall the
   * backends answer from the instance's vtable; a class in no hierarchy answers
   * its own name there too. Only the `.constructor.name` chain is modelled — the
   * constructor itself as a value (comparing it, constructing through it) keeps
   * its refusal. Null for receivers that are not instances of a collected
   * program class or of the runtime Error hierarchy. */
  export function lowerConstructorName(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.name.text !== "name" || expr.questionDotToken) return null;
    const inner = expr.expression;
    if (!ts.isPropertyAccessExpression(inner) || inner.name.text !== "constructor" || inner.questionDotToken) return null;
    if (L.chainBlocked(expr)) return null;
    const recvT = L.mapTypeOf(L.typeOf(inner.expression));
    if (recvT?.kind !== "object") return null;
    const info = L.classes.get(recvT.className);
    if (!info) return null;
    if (info.builtinEmitter || info.builtinStream !== undefined) return null;
    if (info.decl !== null && info.def.jsName === undefined) return null;
    // A family that rebinds `constructor` (D.prototype.constructor = M): the vtable name is not the answer, the dyn class value is.
    if (L.ctorRebinds.size > 0 && familyRebindsConstructor(L, info)) return null;
    const recv = L.lowerExpr(inner.expression);
    if (recv.type.kind !== "object") return null;
    return { kind: "libCall", fn: "class.instanceName", args: [recv], type: STRING, loc: locOf(expr) };
  }

/** Static member access through a class VALUE (`X.m` where X is
   * classval-typed): devirtualized — the member resolves against the
   * static class's chain, exact when no strict descendant redeclares it
   * (values in the slot never leave the subtree). `X.name` is the one
   * genuinely dynamic member: the class.name libCall reads the runtime
   * class object's stored name. Null when the receiver isn't a class
   * value or the member doesn't resolve. */
  /** `this` in a static member whose receiver is proven to be its declaring class (staticReceiverIsDeclaringClass), arrows transparent:
   * a side-effect-free class-value receiver, as bindable as the class name. */
  export function isProvenStaticThis(L: Lowerer, node: ts.Node): boolean {
    if (node.kind !== ts.SyntaxKind.ThisKeyword || L.staticThisClass === null) return false;
    let owner: ts.Node | undefined = node.parent;
    while (owner !== undefined && !(ts.isFunctionLike(owner) && !ts.isArrowFunction(owner)) && !ts.isClassStaticBlockDeclaration(owner)) owner = owner.parent;
    return owner !== undefined && (ts.isMethodDeclaration(owner) || ts.isGetAccessor(owner) || ts.isSetAccessor(owner)) && owner.parent === L.staticThisClass.decl;
  }

  export function lowerClassValueProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    const recvT = L.mapTypeOf(L.typeOf(expr.expression));
    if (recvT?.kind === "object") {
      const evalStatic = evalStaticInfoOf(L, recvT);
      if (evalStatic) return lowerEvalClassProperty(L, expr, evalStatic);
    }
    if (recvT?.kind !== "classval") return null;
    const loc = locOf(expr);
    const member = expr.name.text;
    // `X.name` reads the RUNTIME class object's stored name — the one
    // genuinely dynamic member. It CONSUMES the receiver (no evaluation
    // is discarded), so any receiver expression is fine here.
    if (member === "name") {
      const recv = L.lowerExpr(expr.expression);
      if (recv.type.kind !== "classval") return null;
      return { kind: "libCall", fn: "class.name", args: [recv], type: STRING, loc };
    }
    if (
      !ts.isIdentifier(expr.expression) &&
      !isProvenStaticThis(L, expr.expression) &&
      // `module.exports.label` in a class-replaced CJS module: the
      // receiver is the exact exported class, and the read is
      // side-effect-free — as bindable as an identifier.
      !(isModuleExportsAccess(expr.expression) && isCjsJsFile(expr.getSourceFile()))
    ) {
      // Devirtualized reads DISCARD the receiver value, so only
      // side-effect-free receivers are claimed (the instanceOf fold
      // rule); computed ones meet the pointed fence with a bindable fix.
      L.unsupported(
        "SC1090",
        expr,
        "static member access through a computed class-value expression (bind the class value to a variable first)",
      );
    }
    // The direct class-name spelling resolved in lowerStaticFieldRead;
    // reaching here means the receiver is a classval-typed BINDING.
    const info = L.classes.get(recvT.className);
    if (!info) return null;
    const found = findStaticOn(L, info, member);
    if (!found) {
      const acc = staticAccessorRead(L, info, expr, loc, true);
      if (acc) return acc;
      L.unsupported(
        "SC1090",
        expr,
        `the static member '${member}' of class '${info.def.name.replace(/^%|^%m\d+\./, "")}' (initializer-less static fields and one-sided static accessors have no lowering, and Function members like .call/.bind/.prototype have no value form)`,
      );
    }
    // #private statics read through a class VALUE exactly when the value
    // can only BE the declaring class (classValueIsExactlyOwn — a const
    // bound to the class expression / class name, or a leaf class): a
    // slot that could hold a descendant at runtime fences, since JS
    // brands the declaring class object alone (Node's TypeError on any
    // other receiver). The direct class-name spelling resolved in
    // lowerStaticFieldRead, so a private reaching here is a
    // classval-typed binding.
    if (member.startsWith("#")) {
      if (!classValueIsExactlyOwn(L, expr.expression, info)) {
        L.unsupported(
          "SC1090",
          expr,
          `reading the private static '${member}' through a class value (JS brands the declaring class object alone — spell the declaring class's name)`,
        );
      }
      if (found.declarer !== info) {
        L.unsupported(
          "SC1090",
          expr,
          `reading the private static '${member}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
        );
      }
    }
    if (staticShadowBelow(L, info, member)) {
      L.unsupported(
        "SC1090",
        expr,
        `reading the static member '${member}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    if (found.field !== undefined) {
      if (found.field.lying === true) {
        const lr = L.lyingRead({ kind: "varRef", localId: found.field.globalId, type: found.field.type, loc }, expr);
        if (lr) return lr;
      }
      return L.maybeNarrow(
        { kind: "varRef", localId: found.field.globalId, type: found.field.type, loc },
        expr,
      );
    }
    return staticMethodValue(L, found.declarer, member, found.method, expr, loc);
  }

/** An abstract method's signature — lambdaSignature minus the body check
   * (an abstract declaration IS exactly a signature; tsc rejects the
   * async/generator/generic-with-body combinations before this runs, and
   * the generic case fences at the caller). */
  function abstractMemberSignature(L: Lowerer, member: ts.MethodDeclaration): { shapes: ParamShape[]; ret: IrType } {
    for (const param of member.parameters) {
      if (!ts.isIdentifier(param.name)) L.unsupported("SC1031", param);
    }
    return { shapes: L.paramShapes(member.parameters), ret: L.declaredReturnType(member, member.name) };
  }

/** The nearest declaration of `name` at or above `info` — the method a
   * receiver of that static class runs when nothing below overrides it. */
  export function findMethodOn(L: Lowerer, info: ClassInfo | null,
    name: string,): { declarer: ClassInfo; sig: { params: ParamShape[]; ret: IrType; abstract?: true; async?: true; gen?: { yieldT: IrType; nextT: IrType } } } | null {
    for (let c = info; c; c = c.base) {
      const sig = c.methods.get(name);
      if (sig) return { declarer: c, sig };
    }
    return null;
  }

/** The JS class declarations whose method of a given name carries a property
   * of the slot-widening kind: `args` (the body reads `arguments`) or `value`
   * (the body returns a value). One index per lowering and kind, built on first use. */
  const methodIndexOf = new WeakMap<Lowerer, Map<"args" | "value", Map<string, ts.ClassLikeDeclaration[]>>>();
  function methodIndex(L: Lowerer, kind: "args" | "value"): Map<string, ts.ClassLikeDeclaration[]> {
    let kinds = methodIndexOf.get(L);
    if (kinds === undefined) methodIndexOf.set(L, (kinds = new Map()));
    const hit = kinds.get(kind);
    if (hit !== undefined) return hit;
    const index = new Map<string, ts.ClassLikeDeclaration[]>();
    const has = (m: ts.MethodDeclaration): boolean =>
      kind === "args" ? bodyReadsArguments(m) : returnsValue(m);
    for (const sf of L.program.getSourceFiles()) {
      if (!isJsSourceFile(sf)) continue;
      const visit = (n: ts.Node): void => {
        if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) {
          for (const m of n.members) {
            if (ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.body !== undefined && has(m)) {
              const list = index.get(m.name.text) ?? [];
              list.push(n);
              index.set(m.name.text, list);
            }
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    kinds.set(kind, index);
    return index;
  }

/** A method body that returns a VALUE somewhere in its own scope (a nested
   * function's returns are its own, and a bare `return;` answers nothing). */
  function returnsValue(m: ts.MethodDeclaration): boolean {
    if (m.asteriskToken !== undefined || m.body === undefined) return false;
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
      if (ts.isReturnStatement(n) && n.expression !== undefined) {
        found = true;
        return;
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(m.body, visit);
    return found;
  }

/** The class a class declaration extends by a bare name (its base's
   * declaration), or null when the heritage is absent or not a name. */
  function extendedClassOf(L: Lowerer, cd: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration | null {
    const ident = cd.heritageClauses
      ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types.map((t) => t.expression)
      .find(ts.isIdentifier);
    if (ident === undefined) return null;
    const sym = L.resolveValueSymbol(ident);
    if (!sym) return null;
    return L.checker.declarationsOf(sym).find(
      (d): d is ts.ClassLikeDeclaration => ts.isClassDeclaration(d) || ts.isClassExpression(d),
    ) ?? null;
  }

/** True when a STRICT subclass of `decl`, at any depth, overrides the method
   * `mName` with a body that reads `arguments`: the base's slot must then
   * carry the whole argument list (see the method collection). */
  function overrideBelowOfKind(L: Lowerer, decl: ts.ClassLikeDeclaration, mName: string, kind: "args" | "value"): boolean {
    const cands = methodIndex(L, kind).get(mName);
    if (cands === undefined) return false;
    return cands.some((c) => {
      if (c === decl) return false;
      let cur: ts.ClassLikeDeclaration | null = extendedClassOf(L, c);
      for (let depth = 0; cur !== null && depth < 64; depth++) {
        if (cur === decl) return true;
        cur = extendedClassOf(L, cur);
      }
      return false;
    });
  }

/** The ROOT-MOST declaration of `name` at/above `info` — the one that owns
   * the VTABLE SLOT (the backend's collectSlots walks down and stops at the
   * first class whose chain declares it), and therefore the one signature
   * every vtable entry must be spelled at. Identical to findMethodOn under
   * exactness; they diverge only where a middle class widens (an extra
   * trailing optional parameter, a covariant return), which is exactly the
   * case the virtual-call guard has to see. */
  export function slotMethodOn(L: Lowerer, info: ClassInfo | null,
    name: string,): { declarer: ClassInfo; sig: MethodSig } | null {
    let found: { declarer: ClassInfo; sig: MethodSig } | null = null;
    for (let c = info; c; c = c.base) {
      const sig = c.methods.get(name);
      if (sig) found = { declarer: c, sig };
    }
    return found;
  }

/** Two method signatures with the SAME ABI: parameter types positionally
   * and the return type. Modes are deliberately excluded — call sites
   * complete against the static receiver's shape, so `m(x?: number)` and
   * `m(x: number | undefined)` interchange soundly. */
  export function methodAbiEquals(a: MethodSig, b: MethodSig): boolean {
    return a.params.length === b.params.length &&
      a.params.every((p, i) => typeEquals(p.type, b.params[i]!.type)) &&
      typeEquals(a.ret, b.ret);
  }

/** True when a VIRTUAL dispatch at static class `info` is spelled at the
 * vtable slot's own signature — the precondition every virtualCall needs.
 *
 * A call completes against the NEAREST declaration at/above the receiver's
 * static class, while the vtable slot is spelled at the ROOT-most one.
 * Under override exactness those are the same signature and this is always
 * true. It goes false exactly where a MIDDLE class widened (it appended a
 * trailing optional parameter, or narrowed its return under the root's
 * `unknown`) and something below it overrides again: the call site would
 * push an argument the slot has no place for, or read a dyn as a record.
 * Such a call fences — the same call spelled at the declaring class, or at
 * the exact subclass (where it devirtualizes), compiles. */
  export function virtualViewFitsSlot(L: Lowerer, info: ClassInfo, method: string): boolean {
    const near = findMethodOn(L, info, method);
    const slot = slotMethodOn(L, info, method);
    if (!near || !slot) return true;
    return near.declarer === slot.declarer || methodAbiEquals(near.sig, slot.sig);
  }

/** The virtual-dispatch guard as a FENCE: nothing when the static view
 * agrees with the slot, an SC1090 at `blame` when it does not. */
  export function requireVirtualSlotFit(L: Lowerer, info: ClassInfo, method: string,
    blame: ts.Node,): void {
    if (virtualViewFitsSlot(L, info, method)) return;
    L.unsupported(
      "SC1090",
      blame,
      `dispatching '${method}' through a receiver typed at '${info.def.name.replace(/^%/, "")}' (a class between it and the vtable slot widened the signature — call it at the class that declares the slot, or at a receiver whose exact subclass is known)`,
    );
  }

/** How an override's own signature relates to the VTABLE SLOT's.
 *
 * "exact" — the historical rule: identical ABI, so the implementation IS
 * the vtable entry and nothing is synthesized.
 *
 * "widened" — the implementation is still CALLABLE AT THE SLOT, but not
 * spelled at it: it may append TRAILING OPTIONAL parameters the slot does
 * not carry, and may return a value the slot's `unknown` boxes. Neither
 * can be reinterpreted (a C call through the slot's function-pointer type
 * would leave the extra parameter holding whatever the register happened
 * to carry, and would read a record pointer as a dyn), so the vtable entry
 * becomes a synthesized THUNK — `%C.m%vt`, spelled exactly at the slot,
 * which fills the missing arguments with `undefined` (what Node hands an
 * omitted optional) and dynFroms the result. Direct and `super` calls keep
 * targeting `%C.m` at its own signature and are untouched.
 *
 * null — no honest vtable entry exists; the caller fences.
 *
 * Only the LEADING parameters are compared, and by ABI type only: call
 * sites complete against the static receiver's shape, so `m(x?: number)`
 * and `m(x: number | undefined)` interchange soundly. Parameter
 * CONTRAVARIANCE is still refused outright — tsc's method bivariance would
 * let a narrowed parameter through, and the override would then read a
 * base instance's fields out of bounds. */
  export function overrideSlotFit(L: Lowerer, slot: MethodSig,
    own: { params: ParamShape[]; ret: IrType },): "exact" | "widened" | null {
    // A REST parameter on either side puts the argument list itself in the
    // body's hands (`arguments`, a packed array): dropping or inventing a
    // trailing argument would then be observable, so those keep exactness.
    const packed = (p: ParamShape): boolean =>
      p.mode === "rest" || p.mode === "dynRest" || p.mode === "islandRest";
    // A VARIADIC slot (a dynRest tail: a forwarder, or an arguments-reading
    // base) hands the implementation the whole argument list as one dyn
    // array after its fixed prefix. A FIXED-arity override never observes
    // past its own parameter list, so it reads its parameters out of that
    // array: parameter j is element j - prefix, undefined past the end. A
    // typed parameter takes the element through dynCheck, so only a
    // dyn-typed or omittable parameter can take the absent value.
    const slotTail = slot.params.length > 0 && slot.params[slot.params.length - 1]!.mode === "dynRest";
    if (slotTail && !own.params.some(packed)) {
      const prefix = slot.params.length - 1;
      for (let i = 0; i < Math.min(prefix, own.params.length); i++) {
        if (!typeEquals(slot.params[i]!.type, own.params[i]!.type)) return null;
      }
      for (const p of own.params.slice(prefix)) {
        if (p.type.kind === "dyn") continue;
        if (p.mode !== "omittable") return null;
        if (omittedArgFor(L, p.type, { file: "<synthetic>", start: 0, end: 0 }) === null) return null;
      }
      const retOk =
        typeEquals(slot.ret, own.ret) ||
        (slot.ret.kind === "dyn" && own.ret.kind !== "dyn" &&
          (own.ret.kind === "void" || canConvertToDyn(own.ret, (id) => L.shapes.get(id), (id) => L.unions.get(id))));
      return retOk ? "widened" : null;
    }
    if (slot.params.some(packed) || own.params.some(packed)) {
      return methodAbiEquals(slot, { params: own.params, ret: own.ret }) ? "exact" : null;
    }
    const shared = Math.min(slot.params.length, own.params.length);
    for (let i = 0; i < shared; i++) {
      if (!typeEquals(slot.params[i]!.type, own.params[i]!.type)) return null;
    }
    // Parameters the OVERRIDE adds must be OMITTABLE and must have an
    // absent value the thunk can pass. A required extra parameter has no
    // honest value at a slot-typed call, and a slot type with no undefined
    // arm (omittedArgFor answers null) cannot represent "not supplied".
    //
    // Parameters the override DROPS need nothing: a JS function ignores
    // arguments past its declared list, so the thunk simply does not
    // forward them — which is how bson's `MinKey.inspect()` implements
    // `abstract inspect(depth?, options?, inspect?)`.
    for (const p of own.params.slice(shared)) {
      // An untyped (dyn) extra parameter takes the absent value as the
      // dyn undefined, which is what a JS function reads for a missing argument.
      if (p.mode !== "omittable" && p.type.kind !== "dyn") return null;
      if (omittedArgFor(L, p.type, { file: "<synthetic>", start: 0, end: 0 }) === null) return null;
    }
    const arityExact = own.params.length === slot.params.length;
    const retExact = typeEquals(slot.ret, own.ret);
    // COVARIANT return, and only into the slot's `unknown`: the slot hands
    // its callers a dyn, which is exactly what a base-typed reader of an
    // `unknown`-returning method already gets in Node. A narrower slot
    // return has no such widening (there is no representation both the
    // slot's callers and the override's callers can read).
    // A VOID own return answers the slot's `unknown` with undefined, which
    // is exactly what a base-typed reader of the slot already gets in Node.
    const retWidened = !retExact && slot.ret.kind === "dyn" && own.ret.kind !== "dyn" &&
      (own.ret.kind === "void" ||
        canConvertToDyn(own.ret, (id) => L.shapes.get(id), (id) => L.unions.get(id)));
    // COVARIANT CLASS return: an override that returns an instance of a
    // SUBCLASS of the slot's declared class (mysql2's PoolConnection#promise
    // answers a PromisePoolConnection where Connection#promise answers a
    // PromiseConnection). A subclass instance keeps the base class's field
    // prefix (the upcast is a reinterpret), so the thunk spelled at the slot
    // hands back the same pointer under the base type. Only object-to-object
    // with a strict subclass; an inverse (base answered where the slot names
    // the subclass), a union, a record or a primitive stays refused.
    const retClassWidened = !retExact && slot.ret.kind === "object" && own.ret.kind === "object" &&
      isSubclassOf(L, own.ret.className, slot.ret.className);
    // COVARIANT return into a UNION slot: the override answers one arm of it (`Socket` under `Socket | undefined`)
    // or a union of fewer arms. The thunk wraps or retags, which keeps the value's identity.
    const retArmWidened = !retExact && slot.ret.kind === "union" && returnFitsUnion(L, own.ret, slot.ret.unionId);
    if (!retExact && !retWidened && !retClassWidened && !retArmWidened) return null;
    return retExact && arityExact ? "exact" : "widened";
  }

/** Whether a value of `own` is one arm, or a sub-union, of the union `unionId`. */
  function returnFitsUnion(L: Lowerer, own: IrType, unionId: string): boolean {
    if (own.kind !== "union") return own.kind !== "void" && L.armTag(unionId, own) >= 0;
    const arms = L.unions.get(own.unionId)?.arms;
    return arms !== undefined && arms.every((a) => L.armTag(unionId, a) >= 0);
  }

/** True when the vtable entry for `info`'s own `mName` cannot be the method
 * function itself, so `vtThunkFn` must synthesize `%C.m%vt`. Two reasons,
 * and a class can have both at once:
 *
 * - WIDENED (overrideSlotFit): the implementation is callable at the slot
 *   but not spelled at it — it declares trailing optional parameters the
 *   slot does not carry, or returns a value the slot's `unknown` boxes.
 *
 * - ASYNC: an async method's module function IS THE FIBER BODY. It returns
 *   the promise's INNER type and runs on whatever stack calls it, while the
 *   slot's signature returns the PROMISE. What is spelled at the slot is
 *   the emitted spawn wrapper `sc_as_%C.m` — which has no IR name a vtable
 *   entry could carry, so the thunk (an ordinary, NON-async function whose
 *   one statement is a call of `%C.m`, and callTargetC routes that call
 *   through the spawn wrapper) is the entry instead. This applies to the
 *   slot's own DECLARER as much as to an override: `class A { async m() }`
 *   with any subclass overriding `m` needs A's entry to be A's thunk. */
  function vtThunkKind(L: Lowerer, info: ClassInfo, mName: string,
  ): { own: MethodSig; slot: { declarer: ClassInfo; sig: MethodSig } } | null {
    const own = info.methods.get(mName);
    if (!own || own.abstract === true) return null;
    // The slot is the ROOT-MOST declaration at or above this class — `info`
    // itself when nothing above declares the name, which is the case an
    // async DECLARER needs (overrideSlotFit then answers "exact" and only
    // the async reason remains).
    const slot = slotMethodOn(L, info, mName);
    if (!slot) return null;
    const fit = overrideSlotFit(L, slot.sig, own);
    if (fit === null) return null;
    if (fit !== "exact") return { own, slot };
    // Only the ASYNC reason is left, and it only bites where a VTABLE
    // exists: a standalone class dispatches every call directly and would
    // carry the thunk as dead weight in every program with an async
    // method. inHierarchy answers with the whole class graph in hand at
    // EMIT time (lowerClassMembers), which is where the emitted set is
    // decided — discovery may see a smaller graph, and a thunk it misses
    // is only missing from the reachable SET, never from the module.
    if ((own.async !== true && own.gen === undefined) || !inHierarchy(L, info)) return null;
    return { own, slot };
  }

/** The synthesized VTABLE THUNK — `%C.m%vt`, spelled at the slot's
 * signature. Body: one call of `%C.m` with the slot's own arguments plus an
 * `undefined` for each parameter only the override declares, its result
 * dynFrom'd when the slot returns `unknown`. For an ASYNC `%C.m` that one
 * call is the SPAWN (callTargetC routes by fn.async), so the thunk hands
 * back the promise the fiber settles — exactly what a direct call gets.
 *
 * The thunk is a UNIT registered beside the implementation and reached by
 * the same edge (discover's `%vt` propagation), so it exists exactly when
 * `%C.m` does — a vtable entry can never point at a pruned function. */
  export function vtThunkFn(L: Lowerer, info: ClassInfo, mName: string): IrFunction | null {
    const className = info.def.name;
    const need = vtThunkKind(L, info, mName);
    if (!need) return null;
    const { own, slot } = need;
    const slotTail = slot.sig.params.length > 0 && slot.sig.params[slot.sig.params.length - 1]!.mode === "dynRest";
    const loc = info.decl ? locOf(info.decl) : { file: "<synthetic>", start: 0, end: 0 };
    const thisType: IrType = { kind: "object", className };
    const locals: IrLocal[] = [{ id: "this.0", name: "this", type: thisType, mutable: false }];
    slot.sig.params.forEach((p, i) => {
      locals.push({ id: `a${i}.0`, name: `a${i}`, type: p.type, mutable: false });
    });
    // `this`, then one argument per parameter the IMPLEMENTATION declares:
    // the slot's own local where it has one, the absent-argument value
    // where the override added a trailing optional. Slot parameters the
    // override does not declare are simply not forwarded — JS ignores
    // arguments past a function's list.
    const args: IrExpr[] = [{ kind: "varRef", localId: locals[0]!.id, type: locals[0]!.type, loc }];
    // A dynRest tail (the slot's whole argument list past its fixed prefix)
    // feeds the override's parameters by index: element k, a dynCheck to the
    // parameter's type; past the end the element reads undefined.
    const tailLocal = slotTail ? locals[locals.length - 1]! : null;
    const prefixLen = slotTail ? locals.length - 2 : locals.length - 1;
    own.params.forEach((p, i) => {
      if (tailLocal !== null && i >= prefixLen) {
        const elem: IrExpr = {
          kind: "dynKeyGet",
          key: { kind: "strLit", value: String(i - prefixLen), type: STRING, loc },
          value: { kind: "varRef", localId: tailLocal.id, type: tailLocal.type, loc },
          type: DYN,
          loc,
        };
        args.push(p.type.kind === "dyn" ? elem : { kind: "dynCheck", value: elem, type: p.type, loc });
        return;
      }
      const l = locals[i + 1];
      args.push(l ? { kind: "varRef", localId: l.id, type: l.type, loc } : omittedArgFor(L, p.type, loc)!);
    });
    const call: IrExpr = {
      kind: "call",
      callee: `%${className}.${mName}`,
      args,
      type: own.ret,
      loc,
    };
    // A void override under a value slot answers undefined: the call is a
    // statement, and the thunk returns the slot's undefined.
    const voidUnderValue = own.ret.kind === "void" && slot.sig.ret.kind !== "void";
    // A covariant class return (overrideSlotFit): the subclass instance is
    // handed back under the slot's base class type, an upcast reinterpret.
    const covariantObject = slot.sig.ret.kind === "object" && own.ret.kind === "object" &&
      !typeEquals(slot.sig.ret, own.ret);
    const value: IrExpr = typeEquals(slot.sig.ret, own.ret) || voidUnderValue
      ? call
      : covariantObject && slot.sig.ret.kind === "object"
        ? upcastTo(L, call, slot.sig.ret.className)
        : slot.sig.ret.kind === "union"
          ? L.coerceToExpected(call, slot.sig.ret)
          : { kind: "dynFrom", value: call, type: DYN, loc };
    const thunkBody: IrStmt[] = [];
    if (slot.sig.ret.kind === "void") thunkBody.push({ kind: "exprStmt", expr: value, loc });
    else if (voidUnderValue) {
      thunkBody.push({ kind: "exprStmt", expr: call, loc });
      thunkBody.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
    } else thunkBody.push({ kind: "return", value, loc });
    return {
      name: `%${className}.${mName}%vt`,
      params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: slot.sig.ret,
      locals,
      // A void slot (only the parameter list widened) has no value to
      // hand back — the call IS the whole body.
      body: thunkBody,
      loc,
    };
  }

/** True when `sub` is a STRICT descendant of `sup` in the class graph. */
  export function isSubclassOf(L: Lowerer, sub: string, sup: string): boolean {
    for (let c = L.classes.get(sub)?.base ?? null; c; c = c.base) {
      if (c.def.name === sup) return true;
    }
    return false;
  }

/** In an extends-hierarchy (as base or derived): the class carries a
   * vtable and participates in dynamic instanceof; standalone classes keep
   * their exact pre-inheritance layout and behavior. */
  export function inHierarchy(L: Lowerer, info: ClassInfo): boolean {
    // The runtime emitter class is ALWAYS a hierarchy member: ScrEmitter
    // carries its vtable word whether or not the program subclasses it
    // (the runtime allocates bare instances with scr_emitter_vt).
    return info.base !== null || info.subclasses.length > 0 || info.builtinEmitter === true;
  }

/** True when some STRICT descendant of `info` declares `name` with a BODY
   * — the whole-program devirtualization test: a call through this static
   * class can reach a distinct implementation, so it must dispatch
   * dynamically. Abstract re-declarations don't count (they carry no
   * implementation; the concrete ones below them do, via the recursion). */
  export function overrideBelow(L: Lowerer, info: ClassInfo, name: string): boolean {
    return info.subclasses.some((s) => {
      const m = s.methods.get(name);
      return (m !== undefined && m.abstract !== true) || L.overrideBelow(s, name);
    });
  }

/** The nearest GENERIC-method declaration of `name` at/above `info` —
   * findMethodOn's twin over the genericMethods tables. */
  function isStreamHookMethod(base: ClassInfo | null, name: string): boolean {
    let stream = false;
    for (let c = base; c; c = c.base) if (c.builtinStream !== undefined) stream = true;
    return stream && [...UNDERSCORE_METHODS.values()].includes(name);
  }

  export function findGenericMethodOn(L: Lowerer, info: ClassInfo | null,
    name: string,): { declarer: ClassInfo; info: GenericFnInfo } | null {
    for (let c = info; c; c = c.base) {
      const gm = c.genericMethods?.get(name);
      if (gm) return { declarer: c, info: gm };
    }
    return null;
  }

/** True when some STRICT descendant of `info` re-declares the generic
   * method `name` — overrideBelow's twin: generic methods have no vtable
   * slot, so a call that could reach an override compiles only when the
   * receiver's runtime class is statically exact. */
  export function genericOverrideBelow(L: Lowerer, info: ClassInfo, name: string): boolean {
    return info.subclasses.some(
      (s) => s.genericMethods?.has(name) === true || genericOverrideBelow(L, s, name),
    );
  }

/** The receiver's EXACT runtime class, when the expression proves it: a
   * `new C(...)` expression directly, or a const binding initialized with
   * one (the binding can never be reassigned to a subclass instance).
   * The class is read off the mapped INITIALIZER type — a `const b: Base =
   * new D()` receiver is exactly D, not its annotation. Distinct from
   * exactClassOfReceiver, which answers for CLASS-VALUE receivers. */
  export function exactInstanceClassOf(L: Lowerer, expr: ts.Expression): ClassInfo | null {
    let e: ts.Expression = expr;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const classOfNew = (n: ts.Expression): ClassInfo | null => {
      if (!ts.isNewExpression(n)) return null;
      const t = L.mapTypeOf(L.typeOf(n));
      // A construct signature that returns an INTERFACE types the result
      // as that interface, so the mapped read answers a record: resolve
      // through the callee, exactly as lowerNew does.
      return t?.kind === "object"
        ? (L.classes.get(t.className) ?? null)
        : constructedClassInfoOf(L, n);
    };
    const direct = classOfNew(e);
    if (direct) return direct;
    if (!ts.isIdentifier(e)) return null;
    const symbol = L.resolveValueSymbol(e);
    const decl = symbol ? L.checker.valueDeclarationOf(symbol) : undefined;
    if (
      !decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined ||
      !ts.isVariableDeclarationList(decl.parent) ||
      (decl.parent.flags & ts.NodeFlags.Const) === 0
    ) {
      return null;
    }
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    return classOfNew(init);
  }

/** `const r: Repo = new MemRepo()` where EVERY member of the annotation's
   * checker type is a generic-callable method (`interface Repo { get<T>(id:
   * string): T }`): the record shape maps EMPTY — generic members are
   * excluded (no closure slot can hold a generic function) — so the
   * copy-reshape width coercion would DROP the exact class the method
   * calls monomorphize against, and in JS the binding IS the instance (no
   * copy exists). The binding keeps the initializer's class
   * representation instead: generic-method calls resolve like class-typed
   * receivers (exactInstanceClassOf reads the same const+new discipline),
   * and uses that want the empty record width-coerce at the use site.
   * Const + direct `new` only — a reassignable binding or a produced
   * value keeps today's record story and its fences. */
  export function genericIfaceBindingKeepsClass(L: Lowerer, decl: ts.VariableDeclaration,
    declaredType: IrType,): boolean {
    if (declaredType.kind !== "record") return false;
    if (!ts.isIdentifier(decl.name) || decl.initializer === undefined || decl.type === undefined) return false;
    if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return false;
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isNewExpression(init)) return false;
    const shape = L.shapes.get(declaredType.shapeId);
    if (!shape || shape.fields.length > 0 || shape.indexValue !== undefined || shape.tuple === true) return false;
    const annT = L.typeOf(decl.name);
    const props = L.checker.getPropertiesOfType(annT);
    if (props.length === 0) return false;
    return props.every((p) => isGenericCallableMemberType(L.checker.getTypeOfSymbol(p), L.checker));
  }

/** `recv.m<T>(args)` — a GENERIC method call, dispatched STATICALLY: the
   * checker's resolved signature (type arguments substituted, inferred or
   * explicit) keys one instantiation of the nearest declarer's body, and
   * the call is a direct `call` of `%C.m%n` over the (up/down)cast
   * receiver. No per-instantiation vtable slots exist, so a receiver whose
   * runtime class could OVERRIDE the method (genericOverrideBelow) must be
   * statically exact (exactInstanceClassOf) — the override set then
   * resolves at compile time — or fences by name. */
  export function lowerClassGenericMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
    recvInfo: ClassInfo,
    found: { declarer: ClassInfo; info: GenericFnInfo },
    recvIr?: IrExpr,): IrExpr {
    const name = access.name.text;
    let { declarer, info } = found;
    if (genericOverrideBelow(L, recvInfo, name)) {
      const exact = exactInstanceClassOf(L, access.expression);
      const refound = exact ? findGenericMethodOn(L, exact, name) : null;
      if (!refound && info.implicitParams !== undefined) {
        return lowerGenericVirtualCall(L, call, access, recvInfo, declarer, info, recvIr);
      }
      if (!refound) {
        L.unsupported(
          "SC1090",
          call,
          `calling the generic method '${name}' through a receiver whose runtime class may override it (a subclass of '${recvInfo.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it and generic methods dispatch statically — bind the receiver to a const initialized with its 'new' expression)`,
        );
      }
      ({ declarer, info } = refound);
    }
    // Implicit-any methods instantiate over the call's ARGUMENT types
    // (there is no resolved generic signature — the untyped params are the
    // type parameters); everything else about the dispatch — static
    // resolution, the exactness rule above — is the generic story.
    const instance = info.implicitParams
      ? implicitCallInstance(L, call, info)
      : genericCallInstance(L, call, info);
    const receiver = recvIr ?? L.lowerExpr(access.expression);
    const loc = locOf(call);
    // The declarer sits at/above the receiver's static class on the plain
    // path; the EXACT path can land below it (a base-typed const provably
    // holding the subclass) — that direction is the checker-grade downcast
    // (the exactness proof is static, stronger than an instanceof guard).
    const thisArg =
      receiver.type.kind === "object" && isSubclassOf(L, declarer.def.name, receiver.type.className)
        ? { kind: "downcast" as const, value: receiver, type: { kind: "object" as const, className: declarer.def.name }, loc }
        : upcastTo(L, receiver, declarer.def.name);
    const args = L.completeArgs(call.arguments, instance.params, loc, call);
    return { kind: "call", callee: instance.name, args: [thisArg, ...args], type: instance.returnType, loc };
  }

/** A JS (implicit-any) generic method called through a receiver whose runtime class may
   * override it. Generic methods own no vtable slot, so the call dispatches on the receiver's
   * RUNTIME class: a helper tests each strict descendant of the static class that re-declares the
   * method, deepest first (the instanceOf chain of emitDispatch), and calls that class's instance
   * for the SAME argument types; the declarer's instance answers every other class. Node's
   * `this.m(...)` reaches the most-derived override, and this helper does the same.
   *
   * A call whose value is discarded (an expression statement) dispatches as a VOID helper: the
   * overrides may return different types (mysql2's Connection.end returns the quit command,
   * PoolConnection.end returns nothing), and nothing reads the value. A value-producing call needs
   * every instance to answer one return type, else it fences by name. */
  function lowerGenericVirtualCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
    recvInfo: ClassInfo,
    declarer: ClassInfo,
    info: GenericFnInfo,
    recvIr?: IrExpr,): IrExpr {
    const name = access.name.text;
    const loc = locOf(call);
    const discarded = ts.isExpressionStatement(call.parent);
    const instance = implicitCallInstance(L, call, info);
    const receiver = recvIr ?? L.lowerExpr(access.expression);
    const thisArg = upcastTo(L, receiver, declarer.def.name);
    const args = L.completeArgs(call.arguments, instance.params, loc, call);
    const overrides: { cls: ClassInfo; depth: number }[] = [];
    const walk = (c: ClassInfo, depth: number): void => {
      for (const s of c.subclasses) {
        if (s.genericMethods?.has(name) === true) overrides.push({ cls: s, depth });
        walk(s, depth + 1);
      }
    };
    walk(recvInfo, 1);
    overrides.sort((a, b) => b.depth - a.depth);
    const targets: { cls: ClassInfo; inst: GenericInstance | null }[] = [];
    for (const { cls } of overrides) {
      const dInfo = cls.genericMethods!.get(name)!;
      const inst = dInfo.implicitParams === undefined
        ? null
        : implicitInstanceLike(L, call, dInfo, info, instance);
      if (inst === null) {
        L.unsupported(
          "SC1090",
          call,
          `calling the generic method '${name}' through a receiver whose runtime class may override it (the override in '${cls.def.name.replace(/^%|^%m\d+\\./, "")}' declares a parameter that is not implicit-any — generic overrides dispatch by the receiver's runtime class only when every parameter is an untyped one, as in the base)`,
        );
      }
      if (!discarded && !typeEquals(inst.returnType, instance.returnType)) {
        L.unsupported(
          "SC1090",
          call,
          `calling the generic method '${name}' through a receiver whose runtime class may override it (the override in '${cls.def.name.replace(/^%|^%m\d+\\./, "")}' returns a different type than the base instance, and this call's value is used — a discarded call (an expression statement) dispatches over the differing returns, a used one needs a single return type)`,
        );
      }
      targets.push({ cls, inst });
    }
    const retT: IrType = discarded ? VOID : instance.returnType;
    const key = `genDispatch:${instance.name}:${discarded ? "void" : "value"}`;
    let helper = L.arrHofHelpers.get(key);
    if (!helper) {
      helper = `%genDispatch.${L.arrHofHelpers.size}`;
      L.arrHofHelpers.set(key, helper);
      const recvT = thisArg.type;
      const params: IrParam[] = [
        { localId: "r.0", name: "r", type: recvT },
        ...instance.params.map((p, i) => ({ localId: `a${i}.0`, name: `a${i}`, type: p.type })),
      ];
      const locals: IrLocal[] = params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false }));
      const rRef = (): IrExpr => ({ kind: "varRef", localId: "r.0", type: recvT, loc });
      const argRef = (i: number): IrExpr => ({ kind: "varRef", localId: `a${i}.0`, type: instance.params[i]!.type, loc });
      const argRefs = (): IrExpr[] => instance.params.map((_, i) => argRef(i));
      // The statement form for a VOID helper, the value form otherwise.
      const answer = (value: IrExpr): IrStmt[] => discarded
        ? [{ kind: "exprStmt", expr: value, loc }, { kind: "return", value: null, loc }]
        : [{ kind: "return", value, loc }];
      const body: IrStmt[] = [];
      for (const { cls, inst } of targets) {
        const target = inst ?? instance;
        const dArgs: IrExpr[] = target.params.map((_, j) => (j < instance.params.length ? argRef(j) : dynUndefinedExpr(loc)));
        L.noteEdge(target.name);
        body.push({
          kind: "if",
          cond: { kind: "instanceOf", value: rRef(), className: cls.def.name, type: BOOL, loc },
          then: answer({
            kind: "call",
            callee: target.name,
            args: [{ kind: "downcast", value: rRef(), type: { kind: "object", className: cls.def.name }, loc }, ...dArgs],
            type: target.returnType,
            loc,
          }),
          else_: null,
          loc,
        });
      }
      L.noteEdge(instance.name);
      body.push(...answer({ kind: "call", callee: instance.name, args: [rRef(), ...argRefs()], type: instance.returnType, loc }));
      L.liftedFns.push({ name: helper, params, returnType: retT, locals, body, loc });
    }
    return { kind: "call", callee: helper, args: [thisArg, ...args], type: retT, loc };
  }

/** Wraps a derived-class expression in an upcast when the target base
   * class differs (a no-op reinterpret at runtime; keeps IR types exact). */
  export function upcastTo(L: Lowerer, expr: IrExpr, className: string): IrExpr {
    if (expr.type.kind === "object" && expr.type.className !== className) {
      return { kind: "upcast", value: expr, type: { kind: "object", className }, loc: expr.loc };
    }
    return expr;
  }

/** Constructor and methods become module functions `%C.name` whose first
   * param is `this`. Field initializers run in declaration order at the top
   * of a base class's constructor; a derived class's run right after its
   * super() call returns (tsc/JS initialization order). Reachability gates
   * each member independently: an unreached method body never lowers and
   * never emits (pinned by the corpus), while every override a reachable
   * virtualCall can dispatch to was marked by the discovery pass. */
  /** True when a MIXIN class's constructor is the pure forwarding shape:
   * exactly one rest parameter, `super(...args)` as the first statement,
   * and no other reference to the parameter — the one rest-constructor
   * form with an exact static story under monomorphization (the
   * instantiation adopts the base's ABI; see collectClassShapeInner). */
  function mixinForwardingCtor(L: Lowerer, ctor: ts.ConstructorDeclaration): boolean {
    if (ctor.parameters.length !== 1 || !ctor.body) return false;
    const p = ctor.parameters[0]!;
    if (!p.dotDotDotToken || !ts.isIdentifier(p.name)) return false;
    const paramName = p.name;
    const paramSym = L.checker.getSymbolAtLocation(paramName);
    if (!paramSym) return false;
    const first = ctor.body.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression)) return false;
    const call = first.expression;
    if (call.expression.kind !== ts.SyntaxKind.SuperKeyword) return false;
    if (call.arguments.length !== 1) return false;
    const a = call.arguments[0]!;
    if (!ts.isSpreadElement(a) || !ts.isIdentifier(a.expression)) return false;
    const spreadIdent = a.expression;
    if (L.checker.getSymbolAtLocation(spreadIdent) !== paramSym) return false;
    let extraRef = false;
    ts.walkPreorder(ctor.body, (n) => {
      if (n === spreadIdent) return undefined;
      if (ts.isIdentifier(n) && n.text === paramName.text && L.checker.getSymbolAtLocation(n) === paramSym) {
        extraRef = true;
        return "stop";
      }
      return undefined;
    });
    return !extraRef;
  }

/** The all-dyn DEFAULT instances of a class's implicit-any methods, as the
 * (method name, module function) pairs a dyn box of the class answers by
 * name. Such a method owns no vtable slot and no `%C.m` function (each call
 * site monomorphizes it), so without these an instance that crossed into a
 * dyn value could not run `x.m()`: the box's member table would list the
 * fields and none of the methods ("x.m is not a function"). A method whose
 * instance poisons keeps its own diagnostic and stays off the list. */
export function dynBoxedMethodInstances(L: Lowerer, info: ClassInfo, methodOk: (mName: string) => boolean = () => true): { name: string; fn: string }[] {
  const out: { name: string; fn: string }[] = [];
  for (const [mName, g] of info.genericMethods ?? []) {
    if (g.implicitParams === undefined || !methodOk(mName)) continue;
    try {
      out.push({ name: mName, fn: implicitDefaultInstance(L, g.decl, g).name });
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
    }
  }
  return out;
}

/** Does the node's leading comment carry a JSDoc `@type` claim? A claimed
 * field type is the author's annotation, not an inference, so a dyn pin
 * never overrides it. */
function hasJsDocTypeClaim(node: ts.Node): boolean {
  try {
    const text = node.getSourceFile().text.slice(node.pos, node.getStart());
    return /@type\b/.test(text);
  } catch {
    return true; // cannot tell: treat as claimed (the typed layout stays)
  }
}

/** The slot types a dyn pin may replace: scalars, class instances (boxed by
 * reference, so identity survives) and unions of those. Records, arrays and
 * maps are COPIED across a dyn box, so they stay typed. */
export function pinnableSlot(L: Lowerer, t: IrType): boolean {
  switch (t.kind) {
    case "f64":
    case "string":
    case "bool":
    case "bigint":
    case "undefinedT":
    case "nullT":
      return true;
    case "object":
      return !RUNTIME_ERROR_CLASSES.has(t.className);
    case "union":
      return (L.unions.get(t.unionId)?.arms ?? []).every((a) => pinnableSlot(L, a));
    default:
      return false;
  }
}

/** The WRITE half of a boxed class instance's member surface: one
 * synthesized `%C.%dynSet(this, key, value): boolean`, listed in the class's
 * dynMethods under the name `%dynSet` (no program can spell a `%` member, so
 * it never collides and never enumerates). `x[k] = v` through an untyped
 * slot reaches it by name through the member table, the way `x.m()` reaches
 * a method, so BOTH backends run the same compiled body and neither emitter
 * grows a write arm of its own.
 *
 * It dispatches on the key to what the STATIC side would have run for the
 * same write: a declared field takes the value checked into its slot type
 * (dynCheck: the same boundary a typed parameter has), a setter runs with
 * the value checked into its parameter, a getter-only accessor throws
 * Node's TypeError, and any other key lands in the instance's run-time
 * property table when the class carries one (the class of an untyped JS
 * package does; see collectClassShape). Answers true when the write was
 * taken and false for a key nothing can hold, so the runtime keeps its loud
 * ladder for exactly that case. */
export function dynSetFn(L: Lowerer, info: ClassInfo): IrFunction | null {
  const className = info.def.name;
  // (a pre-class constructor's synthesized class has no declaration node)
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const thisType: IrType = { kind: "object", className };
  const locals: IrLocal[] = [
    { id: "this.0", name: "this", type: thisType, mutable: false },
    { id: "key.0", name: "key", type: STRING, mutable: false },
    { id: "val.0", name: "val", type: DYN, mutable: false },
  ];
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
  const thisRef = (): IrExpr => ref(locals[0]!);
  const keyRef = (): IrExpr => ref(locals[1]!);
  const valRef = (): IrExpr => ref(locals[2]!);
  const getRec = (id: string) => L.shapes.get(id);
  const getUni = (id: string) => L.unions.get(id);
  const into = (t: IrType): IrExpr | null => {
    if (t.kind === "dyn") return valRef();
    if (!canDynCheckTo(t, getRec, getUni)) return null;
    return { kind: "dynCheck", value: valRef(), type: t, loc };
  };
  const ret = (v: boolean): IrStmt => ({ kind: "return", value: { kind: "boolLit", value: v, type: BOOL, loc }, loc });
  const keyIs = (name: string): IrExpr => ({
    kind: "strEq", negated: false, left: keyRef(), right: { kind: "strLit", value: name, type: STRING, loc }, type: BOOL, loc,
  });
  const body: IrStmt[] = [];
  const seen = new Set<string>();
  const displayName = (info.def.jsName ?? "") !== "" ? info.def.jsName! : info.def.name.replace(/^%/, "");
  const errorCells = errorPrefixCells(info);
  for (const f of info.def.fields) {
    if (f.name.startsWith("%") || f.name.startsWith("#") || seen.has(f.name)) continue;
    // The runtime answers an Error's own cells (message, name, ...).
    if (errorCells?.has(f.name) === true) continue;
    if (!canConvertToDyn(f.type, getRec, getUni)) continue;
    const v = into(f.type);
    if (v === null) continue;
    seen.add(f.name);
    body.push({
      kind: "if",
      cond: keyIs(f.name),
      then: [{ kind: "fieldSet", obj: thisRef(), className, field: f.name, value: v, loc }, ret(true)],
      else_: null,
      loc,
    });
  }
  const accessors = new Set<string>();
  for (let c: ClassInfo | null = info; c; c = c.base) {
    for (const m of c.methods.keys()) if (m.startsWith("get:") || m.startsWith("set:")) accessors.add(m.slice(4));
  }
  for (const name of accessors) {
    if (seen.has(name)) continue;
    const setF = L.findMethodOn(info, `set:${name}`);
    if (setF === null) {
      seen.add(name);
      body.push({
        kind: "if",
        cond: keyIs(name),
        then: [
          {
            kind: "throw",
            value: {
              kind: "libCall",
              fn: "error.new",
              args: [{ kind: "strLit", value: `Cannot set property ${name} of #<${displayName}> which has only a getter`, type: STRING, loc }],
              type: { kind: "object", className: "%TypeError" },
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      });
      continue;
    }
    if (setF.sig.abstract === true || setF.sig.params.length !== 1) continue;
    const v = into(setF.sig.params[0]!.type);
    if (v === null) continue;
    seen.add(name);
    L.noteEdge(`%${setF.declarer.def.name}.set:${name}`);
    body.push({
      kind: "if",
      cond: keyIs(name),
      then: [
        { kind: "exprStmt", expr: accessorCall(L, className, `set:${name}`, thisRef(), [v], VOID, loc), loc },
        ret(true),
      ],
      else_: null,
      loc,
    });
  }
  // (An Error-rooted class's `%props` is the runtime's expando bag, a
  // different object from the class property table: its writes are the
  // runtime's too.)
  if (info.hasPropsTable === true && errorCells === null) {
    const bagField = (): IrExpr => ({ kind: "fieldGet", obj: thisRef(), className, field: CLASS_PROPS_FIELD, type: DYN, loc });
    body.push(
      {
        kind: "fieldSet", obj: thisRef(), className, field: CLASS_PROPS_FIELD,
        value: { kind: "libCall", fn: "cls.propsEnsure", args: [bagField()], type: DYN, loc }, loc,
      },
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "cls.propsSet", args: [bagField(), keyRef(), valRef()], type: VOID, loc },
        loc,
      },
      ret(true),
    );
  } else {
    body.push(ret(false));
  }
  return {
    name: `%${className}.%dynSet`,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: BOOL,
    locals,
    body,
    loc,
  };
}

/** `%C.%dynBag(this): dyn`, listed as `%dynBag`: the instance's run-time property table (%props), created on first use
 * and answered, so the runtime can keep a symbol-keyed property on an instance it only holds boxed. Null for a class
 * with no table, and for an Error-rooted one (its `%props` is the runtime's own expando bag). */
export function dynBagFn(L: Lowerer, info: ClassInfo): IrFunction | null {
  if (info.hasPropsTable !== true || errorPrefixCells(info) !== null) return null;
  const className = info.def.name;
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const thisType: IrType = { kind: "object", className };
  const locals: IrLocal[] = [{ id: "this.0", name: "this", type: thisType, mutable: false }];
  const thisRef = (): IrExpr => ({ kind: "varRef", localId: "this.0", type: thisType, loc });
  const bag = (): IrExpr => ({ kind: "fieldGet", obj: thisRef(), className, field: CLASS_PROPS_FIELD, type: DYN, loc });
  return {
    name: `%${className}.%dynBag`,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: DYN,
    locals,
    body: [
      { kind: "fieldSet", obj: thisRef(), className, field: CLASS_PROPS_FIELD, value: { kind: "libCall", fn: "cls.propsEnsure", args: [bag()], type: DYN, loc }, loc },
      { kind: "return", value: bag(), loc },
    ],
    loc,
  };
}

/** The creation site ("file:offset" of the `Symbol(...)` call) of the module symbol a checker symbol stands for, or null when the
 * symbol is not initialized by a plain Symbol() call (the same form a symbol-keyed class member requires). */
export function symbolCreationSiteOf(L: Lowerer, sym: ts.Symbol): string | null {
  for (const d of L.checker.declarationsOf(sym)) {
    // A package that ships declarations: `export declare const k: unique symbol` stands for the implementation's
    // `exports.k = Symbol("desc")`, whose call node is where the runtime symbol is created.
    if (ts.isVariableDeclaration(d) && d.getSourceFile().isDeclarationFile) {
      const dts = d.getSourceFile().fileName;
      const impl = /\.d\.ts$/.test(dts) ? dts.replace(/\.d\.ts$/, ".js") : /\.d\.cts$/.test(dts) ? dts.replace(/\.d\.cts$/, ".cjs") : null;
      if (impl === null) continue;
      let text: string;
      try {
        text = readFileSync(impl, "utf8");
      } catch {
        continue;
      }
      const name = sym.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const hits = [...text.matchAll(new RegExp(`^exports\\.${name}\\s*=\\s*Symbol\\(`, "gm"))];
      if (hits.length === 1) return `${impl}:${hits[0]!.index + hits[0]![0].length - "Symbol(".length}`;
      continue;
    }
    let init: ts.Expression | undefined;
    if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) init = d.initializer;
    else if (ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      init = d.right;
      while (ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.EqualsToken) init = init.right;
    }
    while (init !== undefined && ts.isParenthesizedExpression(init)) init = init.expression;
    if (init !== undefined && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === "Symbol") {
      return `${init.getSourceFile().fileName}:${init.getStart()}`;
    }
  }
  return null;
}

/** The unique-symbol key a computed field name spells (`[K]`, K a module-level `Symbol()` const), else null. */
function computedSymbolKey(L: Lowerer, name: ts.ComputedPropertyName): { sym: ts.Symbol; fieldName: string } | null {
  let e: ts.Expression = name.expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? uniqueSymbolKeyOf(L, e) : null;
}

/** The slot type of a symbol-keyed field declaration: the checker's late-bound property of the instance type. */
function symbolFieldTypeOf(L: Lowerer, decl: ts.ClassLikeDeclaration, key: ts.Symbol, member: ts.PropertyDeclaration): IrType {
  const classSym = decl.name ? L.checker.getSymbolAtLocation(decl.name) : ts.isClassDeclaration(decl) ? declSymbolOf(L, decl) : undefined;
  const instType = classSym ? L.checker.getDeclaredTypeOfSymbol(classSym) : undefined;
  for (const p of instType ? L.checker.getPropertiesOfType(instType) : []) {
    if (!p.name.startsWith("__@") || lateBoundKeySymOf(L, p) !== key) continue;
    const t = L.checker.getTypeOfSymbol(p);
    const mapped = L.mapTypeOf(t) ?? dynFallbackType(L, member, t);
    if (mapped) return mapped;
    L.badType(member, t);
  }
  L.unsupported("SC1090", member, "computed field names");
}

/** Row name -> creation site for the symbol-keyed members THIS class declares itself (fields keyed `Symbol(desc)`, methods and
 * accessors keyed `sym.uniq:Symbol(desc)`); members whose symbol has no recoverable site are left out. */
function symbolMemberSites(L: Lowerer, info: ClassInfo, unresolved: ts.Node[]): Map<string, string> {
  const out = new Map<string, string>();
  const inherited = info.base?.symbolFields;
  for (const [sym, row] of info.symbolFields ?? []) {
    if (inherited?.has(sym) === true) continue;
    const site = symbolCreationSiteOf(L, sym);
    if (site !== null) out.set(row, site);
    else unresolved.push(info.decl ?? ({} as ts.Node));
  }
  for (const m of info.decl?.members ?? []) {
    const name = (m as { name?: ts.PropertyName }).name;
    if (name === undefined || !ts.isComputedPropertyName(name)) continue;
    let e: ts.Expression = name.expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const u = ts.isIdentifier(e) ? uniqueSymbolKeyOf(L, e) : null;
    if (u === null) continue;
    const site = symbolCreationSiteOf(L, u.sym);
    if (site !== null) out.set(`sym.uniq:${u.fieldName}`, site);
    else unresolved.push(m);
  }
  return out;
}

/** `%C.%symid:<row>(this): string` answering a symbol-keyed member's creation site. */
function symIdFn(info: ClassInfo, row: string, site: string): IrFunction {
  const className = info.def.name;
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const thisType: IrType = { kind: "object", className };
  const locals: IrLocal[] = [{ id: "this.0", name: "this", type: thisType, mutable: false }];
  return {
    name: `%${className}.%symid:${row}`,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: STRING,
    locals,
    body: [{ kind: "return", value: { kind: "strLit", value: site, type: STRING, loc }, loc }],
    loc,
  };
}

/** The ScrError prefix cells of an Error-rooted class (name, message, code,
 * stack, the expando bag) -- the layout the runtime owns, whose reads and
 * writes the runtime answers from the box -- or null when the chain does not
 * reach the runtime's Error hierarchy. */
function errorPrefixCells(info: ClassInfo): Set<string> | null {
  for (let a: ClassInfo | null = info; a; a = a.base) {
    if (RUNTIME_ERROR_CLASSES.has(a.def.name)) return new Set(a.def.fields.map((f) => f.name));
  }
  return null;
}

/** The CLONE half of a boxed class instance: `%C.%dynClone(this): dyn`, listed as
 * `%dynClone`. `Object.create(getPrototypeOf(x), getOwnPropertyDescriptors(x))`
 * over an untyped x reaches it through the runtime (scr_dyn_clone_own, which
 * asks the instance's OWN class, so a subclass copies as itself). It makes a new
 * instance of THIS class (allocation only, no constructor), copies every layout
 * field (object-valued fields are shared, as in the static clone), and copies the
 * run-time property table with its descriptor rows (the expandos).
 *
 * Null when the class has a part a plain field copy cannot carry: a base chain,
 * a private or hidden field, an Error-rooted or runtime-provided class, deferred
 * or nullable slots, or a generic/abstract/capturing class. Such a class keeps
 * the runtime's refusal, and only for its own instances. */
export function dynCloneFn(L: Lowerer, info: ClassInfo): IrFunction | null {
  const className = info.def.name;
  if (info.decl === null || info.def.genericOf !== undefined || info.def.abstract === true) return null;
  if (!canBoxClassIntoDyn(className)) return null;
  // The chain: the instance's own class, then each base. Every link must be a
  // program class whose layout a field copy can carry.
  const chain: ClassInfo[] = [];
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.decl === null || c.protoClass === true || c.builtinError === true || c.builtinEmitter === true ||
        c.builtinStream !== undefined || c.def.runtime === true || c.def.genericOf !== undefined) return null;
    if (c.captures !== undefined && c.captures.length > 0) return null;
    if ((c.deferredInitFields?.size ?? 0) > 0 || (c.nullableFields?.size ?? 0) > 0) return null;
    if (errorPrefixCells(c) !== null || !canBoxClassIntoDyn(c.def.name)) return null;
    chain.push(c);
  }
  const loc = locOf(info.decl);
  const thisType: IrType = { kind: "object", className };
  const thisLocal: IrLocal = { id: "this.0", name: "this", type: thisType, mutable: false };
  const cloneLocal: IrLocal = { id: "clone.0", name: "%clone", type: thisType, mutable: false };
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
  // A field of a base class is read and written as that class (an upcast view of the instance).
  const viewAs = (l: IrLocal, owner: string): IrExpr =>
    owner === className ? ref(l) : { kind: "upcast", value: ref(l), type: { kind: "object", className: owner }, loc };
  const body: IrStmt[] = [
    { kind: "varDecl", localId: cloneLocal.id, init: { kind: "new", className, args: [], type: thisType, allocOnly: true, loc }, loc },
  ];
  const seen = new Set<string>();
  let propsOwner: string | null = null;
  for (const c of chain) {
    for (const f of c.def.fields) {
      if (f.name === CLASS_PROPS_FIELD) {
        propsOwner = c.def.name;
        continue;
      }
      if (f.name.startsWith("%") || f.name.startsWith("#")) return null;
      if (seen.has(f.name)) continue;
      seen.add(f.name);
      body.push({
        kind: "fieldSet", obj: viewAs(cloneLocal, c.def.name), className: c.def.name, field: f.name,
        value: { kind: "fieldGet", obj: viewAs(thisLocal, c.def.name), className: c.def.name, field: f.name, type: f.type, loc },
        loc,
      });
    }
  }
  if (propsOwner !== null) {
    body.push({
      kind: "fieldSet", obj: viewAs(cloneLocal, propsOwner), className: propsOwner, field: CLASS_PROPS_FIELD,
      value: {
        kind: "libCall", fn: "cls.propsClone",
        args: [{ kind: "fieldGet", obj: viewAs(thisLocal, propsOwner), className: propsOwner, field: CLASS_PROPS_FIELD, type: DYN, loc }],
        type: DYN, loc,
      },
      loc,
    });
  }
  body.push({ kind: "return", value: { kind: "dynFrom", value: ref(cloneLocal), type: DYN, loc }, loc });
  return {
    name: `%${className}.%dynClone`,
    params: [{ localId: thisLocal.id, name: thisLocal.name, type: thisLocal.type }],
    returnType: DYN,
    locals: [thisLocal, cloneLocal],
    body,
    loc,
  };
}

/** Tell a mixed-in instance's hidden emitter which instance it belongs to. */
function emitterOwnerStmt(obj: IrExpr, className: string, loc: SrcLoc): IrStmt {
  const slot: IrExpr = { kind: "fieldGet", obj, className, field: EMITTER_MIXIN_FIELD_NAME, type: { kind: "object", className: RUNTIME_EMITTER_CLASS }, loc };
  return { kind: "exprStmt", expr: { kind: "libCall", fn: "emitter.setOwner", args: [slot, { kind: "dynFrom", value: obj, type: DYN, loc }], type: VOID, loc }, loc };
}

/** Run once the whole program is lowered: a program that CLONES a boxed instance (dyn.cloneOwn) makes its %dynClone
 * members exact. The clone takes the source's order record (the keys it has, in their order), and a grafted emitter's
 * slot, which is no own property, takes an emitter of its own over the same listener table (emitter.fork). A program
 * without a clone site keeps its functions as they were. */
export function exactDynClones(functions: readonly IrFunction[]): void {
  const clones = (v: unknown): boolean => {
    if (v === null || typeof v !== "object") return false;
    const n = v as { kind?: unknown; fn?: unknown };
    if (n.kind === "libCall" && n.fn === "dyn.cloneOwn") return true;
    return Object.values(v).some(clones);
  };
  if (!functions.some((f) => clones(f.body))) return;
  const ownsEmitter = (v: unknown): boolean => {
    if (v === null || typeof v !== "object") return false;
    const n = v as { kind?: unknown; fn?: unknown };
    return (n.kind === "libCall" && n.fn === "emitter.setOwner") || Object.values(v).some(ownsEmitter);
  };
  const owned = functions.some((f) => ownsEmitter(f.body));
  for (const f of functions) {
    if (!f.name.endsWith(".%dynClone")) continue;
    for (let i = 0; i < f.body.length; i++) {
      const s = f.body[i]!;
      if (s.kind === "fieldSet" && s.field === EMITTER_MIXIN_FIELD_NAME) {
        s.value = { kind: "libCall", fn: "emitter.fork", args: [s.value], type: s.value.type, loc: s.value.loc };
        if (owned) f.body.splice(++i, 0, emitterOwnerStmt(s.obj, s.className, s.loc));
      }
    }
    const [self, clone] = f.locals;
    f.body.splice(f.body.length - 1, 0, {
      kind: "exprStmt",
      expr: {
        kind: "libCall", fn: "cls.ordCopy",
        args: [{ kind: "varRef", localId: clone!.id, type: clone!.type, loc: f.loc }, { kind: "varRef", localId: self!.id, type: self!.type, loc: f.loc }],
        type: VOID, loc: f.loc,
      },
      loc: f.loc,
    });
  }
}

/** The DELETE half of the same box: `%C.%dynDel(this, key): boolean`, listed
 * as `%dynDel`. A class instance has a fixed layout, so the one removal it
 * can take is a field whose slot ADMITS undefined (a checked-dynamic slot,
 * or a union with an undefined arm): the slot takes the undefined arm, which
 * is the undefined write the static `delete this.f` already is. A key in the
 * run-time property table is deleted from it. Any other field has no
 * representation for "removed" and answers false, so the runtime keeps its
 * loud ladder for exactly that case. The key stays in `in` and Object.keys
 * (the slot cannot tell a deleted field from one assigned undefined): the
 * divergence the static delete has too. */
export function dynDelFn(L: Lowerer, info: ClassInfo): IrFunction | null {
  const className = info.def.name;
  // (a pre-class constructor's synthesized class has no declaration node)
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const thisType: IrType = { kind: "object", className };
  const locals: IrLocal[] = [
    { id: "this.0", name: "this", type: thisType, mutable: false },
    { id: "key.0", name: "key", type: STRING, mutable: false },
  ];
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
  const thisRef = (): IrExpr => ref(locals[0]!);
  const keyRef = (): IrExpr => ref(locals[1]!);
  const ret = (v: boolean): IrStmt => ({ kind: "return", value: { kind: "boolLit", value: v, type: BOOL, loc }, loc });
  const body: IrStmt[] = [];
  const errorCells = errorPrefixCells(info);
  if (info.hasPropsTable === true && errorCells === null) {
    body.push(
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keyDelete",
          args: [{ kind: "fieldGet", obj: thisRef(), className, field: CLASS_PROPS_FIELD, type: DYN, loc }, keyRef()],
          type: BOOL,
          loc,
        },
        loc,
      },
      ret(true),
    );
  } else {
    body.push(ret(false));
  }
  return {
    name: `%${className}.%dynDel`,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: BOOL,
    locals,
    body,
    loc,
  };
}

/** The STATIC side of a class a dyn box can hold (`x.constructor`, a class
 * value passed to untyped code): the module functions the box's statics
 * table is built from, and the table's rows (IrClassDef.dynStatics).
 *
 * Static methods and getters ARE module functions already (`%C.static:m`);
 * what is missing is a way to say "the value of static field f" and to
 * "write it" and to "construct" by NAME and through dyn values, so three
 * shapes are synthesized, all receiver-free:
 *
 *   %C.%sg:f()                      the field's value (a varRef of its global)
 *   %C.%dynStaticSet(key, value)    a write of one of THIS class's own static
 *                                   fields (checked into its slot) or setters;
 *                                   an inherited static is a write JS makes an
 *                                   OWN property of the subclass, which a
 *                                   global cannot be, so it answers false and
 *                                   keeps the loud ladder (the static spelling
 *                                   fences the same case)
 *   %C.%dynNew(args)                `new C(...args)`: each constructor
 *                                   parameter checked out of the dyn argument
 *                                   array (a missing one is undefined), the
 *                                   instance boxed back by reference
 *
 * A class whose constructor cannot be driven that way (rest parameters, a
 * captured binding, an inherited builtin constructor, abstract) gets no
 * `%dynNew`, so `new` through its value keeps the loud ladder. */
export function dynStaticFns(L: Lowerer, info: ClassInfo): { fns: IrFunction[]; list: { name: string; fn: string }[] } | null {
  const className = info.def.name;
  // (a pre-class constructor's synthesized class has no declaration node)
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const getRec = (id: string) => L.shapes.get(id);
  const getUni = (id: string) => L.unions.get(id);
  const fns: IrFunction[] = [];
  const list: { name: string; fn: string; len?: number }[] = [];
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
  const ret = (v: boolean): IrStmt => ({ kind: "return", value: { kind: "boolLit", value: v, type: BOOL, loc }, loc });

  // methods and getters in SOURCE order (util.inspect's showHidden lists a class value's own keys in definition order)
  const staticMembers: { name: string; fn: string; pos: number; len?: number }[] = [];
  for (const [m, v] of info.staticMethods ?? []) {
    if (m.startsWith("#")) continue;
    staticMembers.push({ name: m, fn: `%${className}.static:${m}`, pos: v.member.pos, len: paramLength(v.member.parameters) });
  }
  for (const [key, v] of info.staticAccessors ?? []) {
    if (key.startsWith("get:") && !key.startsWith("get:#")) staticMembers.push({ name: key, fn: `%${className}.static:${key}`, pos: v.member.pos });
    // The setter of a static accessor rides as its own entry (`set:z`): beside a getter it marks the pair, alone it is a setter-only accessor (a read answers undefined).
    else if (key.startsWith("set:") && !key.startsWith("set:#")) {
      staticMembers.push({ name: key, fn: `%${className}.static:${key}`, pos: v.member.pos });
    }
  }
  staticMembers.sort((x, y) => x.pos - y.pos);
  for (const sm of staticMembers) list.push({ name: sm.name, fn: sm.fn, ...(sm.len !== undefined ? { len: sm.len } : {}) });
  const fieldNames: string[] = [];
  for (const f of info.staticFields) {
    if (f.name.startsWith("#") || f.lying === true || f.viaPrototype === true) continue;
    if (!canConvertToDyn(f.type, getRec, getUni)) continue;
    const name = `%${className}.%sg:${f.name}`;
    fns.push({
      name,
      params: [],
      returnType: f.type,
      locals: [],
      body: [{ kind: "return", value: { kind: "varRef", localId: f.globalId, type: f.type, loc }, loc }],
      loc,
    });
    list.push({ name: `field:${f.name}`, fn: name });
    fieldNames.push(f.name);
  }

  // %dynSrc(): `String(C)`, when this module has the class's exact source text
  {
    const text = info.decl !== null && info.protoClass !== true ? classSourceText(info.decl) : null;
    if (text !== null) {
      const name = `%${className}.%dynSrc`;
      fns.push(dynSrcFn(name, text, null, loc));
      list.push({ name: "%dynSrc", fn: name });
    }
  }

  // %dynOwn / %dynBase: the prototype object's material (only when this build can state that object exactly)
  {
    const own = info.protoClass !== true ? classProtoPlan(L, info) : null;
    if (own !== null) {
      const pf = dynProtoFns(`%${className}`, info, own, null, loc);
      fns.push(...pf.fns);
      list.push(...pf.list);
    }
  }

  // %dynLen(): `C.length`
  {
    const name = `%${className}.%dynLen`;
    fns.push(dynLenFn(name, classCtorLength(info), null, loc));
    list.push({ name: "%dynLen", fn: name });
  }

  // %dynStaticSet(key, val)
  {
    const locals: IrLocal[] = [
      { id: "key.0", name: "key", type: STRING, mutable: false },
      { id: "val.0", name: "val", type: DYN, mutable: false },
    ];
    const keyIs = (name: string): IrExpr => ({
      kind: "strEq", negated: false, left: ref(locals[0]!), right: { kind: "strLit", value: name, type: STRING, loc }, type: BOOL, loc,
    });
    const into = (t: IrType): IrExpr | null =>
      t.kind === "dyn" ? ref(locals[1]!) : canDynCheckTo(t, getRec, getUni) ? { kind: "dynCheck", value: ref(locals[1]!), type: t, loc } : null;
    const body: IrStmt[] = [];
    for (const f of info.staticFields) {
      if (!fieldNames.includes(f.name) || f.readonly) continue;
      const v = into(f.type);
      if (v === null) continue;
      body.push({
        kind: "if",
        cond: keyIs(f.name),
        then: [{ kind: "assign", localId: f.globalId, value: v, loc }, ret(true)],
        else_: null,
        loc,
      });
    }
    for (const key of info.staticAccessors?.keys() ?? []) {
      if (!key.startsWith("set:") || key.startsWith("set:#")) continue;
      const sig = info.staticAccessors!.get(key)!;
      if (sig.params.length !== 1) continue;
      const v = into(sig.params[0]!.type);
      if (v === null) continue;
      body.push({
        kind: "if",
        cond: keyIs(key.slice(4)),
        then: [
          { kind: "exprStmt", expr: { kind: "call", callee: `%${className}.static:${key}`, args: [v], type: VOID, loc }, loc },
          ret(true),
        ],
        else_: null,
        loc,
      });
    }
    body.push(ret(false));
    const name = `%${className}.%dynStaticSet`;
    fns.push({ name, params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })), returnType: BOOL, locals, body, loc });
    list.push({ name: "%dynStaticSet", fn: name });
  }

  // %dynNew(args)
  // A prototype-class has no constructor unit until a call site names it, so a dyn
  // `new` of its class value keeps the loud ladder (the synthesized `new` would be an ICE).
  const drivable =
    info.protoClass !== true &&
    info.def.abstract !== true &&
    info.captures === undefined &&
    !info.generic &&
    !L.inheritsBuiltinEmitterCtor(info) &&
    !inheritsBuiltinStreamCtor(L, info) &&
    info.ctorParams.every((p) => p.mode === "required" || p.mode === "omittable" || p.mode === "rest" || p.mode === "dynRest");
  if (drivable && L.inheritsBuiltinErrorCtor(info)) {
    // A constructor-less chain into a builtin Error: Node's inherited Error constructor takes (message, options) —
    // the message is ToString'd ("" for undefined) and `options.cause` installs when the options are an object that
    // HAS a cause (the runtime's own installer decides). Same two steps the typed `new C(m, opts)` lowers to.
    const locals: IrLocal[] = [
      { id: "args.0", name: "args", type: DYN, mutable: false },
      { id: "err.0", name: "err", type: { kind: "object", className }, mutable: false },
    ];
    const argAt = (i: number): IrExpr => ({
      kind: "dynKeyGet", key: { kind: "strLit", value: String(i), type: STRING, loc }, value: ref(locals[0]!), type: DYN, loc,
    });
    const name = `%${className}.%dynNew`;
    fns.push({
      name,
      params: [{ localId: locals[0]!.id, name: locals[0]!.name, type: locals[0]!.type }],
      returnType: DYN,
      locals,
      body: [
        {
          kind: "varDecl",
          localId: locals[1]!.id,
          init: {
            kind: "new",
            className,
            args: [{ kind: "libCall", fn: "error.msgDyn", args: [argAt(0)], type: STRING, loc }],
            type: { kind: "object", className },
            loc,
          },
          loc,
        },
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "error.installOptions", args: [L.upcastTo(ref(locals[1]!), "%Error"), argAt(1)], type: VOID, loc },
          loc,
        },
        { kind: "return", value: { kind: "dynFrom", value: ref(locals[1]!), type: DYN, loc }, loc },
      ],
      loc,
    });
    list.push({ name: "%dynNew", fn: name });
  } else if (drivable) {
    const locals: IrLocal[] = [{ id: "args.0", name: "args", type: DYN, mutable: false }];
    const args: IrExpr[] = [];
    let ok = true;
    info.ctorParams.forEach((p, i) => {
      const a = dynNewArgExpr(L, p, i, ref(locals[0]!), loc);
      if (a === null) ok = false;
      else args.push(a);
    });
    if (ok) {
      const name = `%${className}.%dynNew`;
      fns.push({
        name,
        params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
        returnType: DYN,
        locals,
        body: [
          {
            kind: "return",
            value: {
              kind: "dynFrom",
              value: { kind: "new", className, args, type: { kind: "object", className }, loc },
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
      list.push({ name: "%dynNew", fn: name });
    }
  }
  return { fns, list };
}

export function lowerClassMembers(L: Lowerer, info: ClassInfo): IrFunction[] {
    const out: IrFunction[] = [];
    const className = info.def.name;
    // Generic-class INSTANTIATIONS (and mixin instantiations) are
    // demand-driven like generic-fn instances, not reachability units:
    // they are never registered as units, so wantBody's name-keyed gate
    // cannot apply — every member of a demanded instantiation lowers.
    const always = info.genericInstance !== undefined || info.mixinInstance !== undefined;
    // A FAMILY has no constructor function at all (nothing constructs it;
    // construction resolves to instantiations) and declares no instance
    // members — only its statics lower below.
    // A poison OUTSIDE the per-statement catches (a fenced parameter
    // default — declareParams lowers it before any statement-level catch
    // exists): the diagnostic is recorded — the member skips like a
    // signature-blocked function (lowerStaticMethod's rule) instead of
    // crashing the whole lowering.
    if (!info.generic && (always || L.wantBody(`%${className}.constructor`))) {
      try {
        out.push(L.lowerClassCtor(info));
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
      }
    }
    // Members whose body POISONED: no `%C.m` reached `out`, so no vtable
    // thunk of `%C.m` may either — it would call an undeclared function
    // (an IR validation failure, SC9001).
    const poisoned = new Set<string>();
    for (const { mName, member } of L.classMethodMembers(info)) {
      if (!always && !L.wantBody(`%${className}.${mName}`)) continue;
      try {
        const fn = L.lowerClassMethodMember(info, member);
        if (fn) out.push(fn);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        poisoned.add(mName);
      }
    }
    // A RECOGNIZED PROTOTYPE-CLASS's methods, which classMethodMembers
    // cannot yield (no decl.members to walk). Additive and wantBody-gated
    // exactly like the declared loop above, so the dead-stripper still
    // decides what is emitted — bypassing it would emit unreached bodies,
    // a size cost in a size change, and deadstrip.test.ts pins that
    // contract.
    for (const [mName, fnExpr] of L.protoClassBodies.get(className) ?? []) {
      if (!always && !L.wantBody(`%${className}.${mName}`)) continue;
      try {
        const fn = L.lowerProtoMethodMember(info, mName, fnExpr);
        if (fn) out.push(fn);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        poisoned.add(mName);
      }
    }
    for (const name of [...(info.staticMethods?.keys() ?? []), ...(info.staticAccessors?.keys() ?? [])]) {
      if (!L.wantBody(`%${className}.static:${name}`)) continue;
      const fn = lowerStaticMethod(L, info, name);
      if (fn) out.push(fn);
    }
    for (const prop of info.throwingSetters) {
      if (always || L.wantBody(`%${className}.set:${prop}`)) out.push(L.throwingSetterFn(info, prop));
    }
    for (const name of info.shadowFields ?? []) {
      if (always || L.wantBody(`%${className}.${name}`)) out.push(shadowMethodFn(L, info, name));
    }
    // Prototype data (`C.prototype.name = v`) under a name that is also a field of the instances: a boxed instance whose field is
    // still unset answers the datum through its member row (the inherited lookup of a dynamic-key read).
    if (L.reachable?.has(`%${className}.%dynbox`) === true || L.reachable?.has(`%${className}.%dynset`) === true) {
      for (const [dname, slot] of L.protoDataSlots.get(className) ?? []) {
        if (!info.fields.has(dname) || (slot.type.kind !== "dyn" && !canConvertToDyn(slot.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)))) continue;
        const dloc = locOf(info.decl!);
        const ref: IrExpr = { kind: "varRef", localId: slot.global.id, type: slot.type, loc: dloc };
        const fnName = `%${className}.%dynpd:${dname}`;
        out.push({
          name: fnName,
          params: [],
          returnType: DYN,
          locals: [],
          body: [{ kind: "return", value: slot.type.kind === "dyn" ? ref : { kind: "dynFrom", value: ref, type: DYN, loc: dloc }, loc: dloc }],
          loc: dloc,
        });
        info.def.dynFieldData = [...(info.def.dynFieldData ?? []), { name: dname, fn: fnName }];
      }
      // A LATE method (`C.prototype.m = function () {}`) some instance may override through an own property takes a slot field: while the slot is
      // unset the instance's `m` is the method, so a boxed instance's read or call of it answers the method's value, not the unset slot.
      for (const lname of info.shadowLate ?? []) {
        if (!info.fields.has(lname) || (info.def.dynFieldData ?? []).some((x) => x.name === lname)) continue;
        const found = L.findMethodOn(info, lname);
        const lloc = locOf(info.decl!);
        let thunk: IrExpr;
        if (found !== null) {
          // A method that reads `arguments` (its parameter is the variadic dyn pack) is a value too: unboundMethodThunk's own admission.
          const variadicOnly = found.sig.params.some((q) => q.mode === "dynRest") && found.sig.params.every((q) => q.mode === "required" || q.mode === "omittable" || q.mode === "dynRest");
          if (found.sig.abstract === true || (found.sig.params.some((q) => q.mode !== "required" && q.mode !== "omittable") && !(variadicOnly && !L.overrideBelow(info, lname)))) continue;
          // A refused detached variant has recorded its diagnostic: the poison ends this thunk, the program is reported, not killed.
          try {
            thunk = unboundMethodThunk(L, info, lname, found, lloc, true);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            continue;
          }
        } else {
          // An implicit-any late method (ioredis' `Pipeline.prototype.exec = function (callback)`): its default instance's closure.
          const generic = unboundGenericClosures(L, info.decl!, info, lname, false);
          if (generic === null) continue;
          thunk = generic.own;
        }
        if (thunk.type.kind !== "func" || !canBoxFuncIntoDyn(thunk.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) continue;
        const lfn = `%${className}.%dynpd:${lname}`;
        out.push({
          name: lfn,
          params: [],
          returnType: DYN,
          locals: [],
          body: [{ kind: "return", value: { kind: "dynFrom", value: thunk, type: DYN, loc: lloc }, loc: lloc }],
          loc: lloc,
        });
        info.def.dynFieldData = [...(info.def.dynFieldData ?? []), { name: lname, fn: lfn }];
      }
    }
    // A class the program boxes into a dyn value (the discovery pass left
    // its marker) lists the default instances of its implicit-any methods.
    if (info.genericMethods !== undefined && L.reachable?.has(`%${className}.%dynbox`) === true) {
      const listed = dynBoxedMethodInstances(L, info);
      if (listed.length > 0) info.def.dynMethods = listed;
    }
    // The prototype's constant data (defineProperty on the prototype) answers a boxed
    // instance's read as its member getters, exactly where a declared accessor would.
    if (L.reachable?.has(`%${className}.%dynset`) === true) {
      for (const g of protoDataGetterFns(info)) {
        out.push(g);
        info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: g.name.slice(className.length + 2), fn: g.name }];
      }
    }
    // A boxed class's method rows carry the method's VALUE (`const { m } = o` or `o.m` through the dyn side): the interned unbound
    // thunk, which calls the detached variant, so `m()` with no receiver runs the body and throws only where it touches `this`.
    // Without the thunk the row has no value and the read answers the box's call stub, which refuses any receiver that is not an
    // instance before the body can run.
    if (!info.generic && L.reachable?.has(`%${className}.%dynset`) === true) {
      for (const { mName } of L.classMethodMembers(info)) {
        if (poisoned.has(mName) || !(always || L.wantBody(`%${className}.${mName}`))) continue;
        const found = L.findMethodOn(info, mName);
        if (found === null || found.sig.abstract === true) continue;
        if (found.sig.params.some((q) => q.mode !== "required" && q.mode !== "omittable")) continue;
        // Same: the diagnostic is recorded, the poison ends this thunk only.
        try {
          unboundMethodThunk(L, info, mName, found, { file: info.decl?.getSourceFile().fileName ?? "%dynbox", start: 0, end: 0 }, true);
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
        }
      }
    }
    // The write half of the same box (see dynSetFn): every class a dyn box
    // can hold, for the same reason the method instances above are listed.
    if (!info.generic && L.reachable?.has(`%${className}.%dynset`) === true) {
      try {
        const setFn = dynSetFn(L, info);
        if (setFn !== null) {
          out.push(setFn);
          info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: "%dynSet", fn: setFn.name }];
        }
        // The clone half (dynCloneFn): the runtime's Object.create over a dyn source.
        const cloneFn = dynCloneFn(L, info);
        if (cloneFn !== null) {
          out.push(cloneFn);
          info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: "%dynClone", fn: cloneFn.name }];
        }
        const delFn = dynDelFn(L, info);
        if (delFn !== null) {
          out.push(delFn);
          info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: "%dynDel", fn: delFn.name }];
        }
        // The symbol-keyed half (scr_symbol.c): a program that stores symbol properties through a checked-dynamic
        // receiver asks a boxed instance for its run-time property table, created on demand.
        // A class with symbol-keyed fields names their symbols whatever the program does with the box: spread, Object.assign,
        // util.inspect and the own-symbol listings carry those slots as symbol properties.
        const symdyn = L.reachable?.has("%symdyn") === true;
        if (symdyn || (info.symbolFields?.size ?? 0) > 0) {
          const bagFn = symdyn ? dynBagFn(L, info) : null;
          if (bagFn !== null) {
            out.push(bagFn);
            info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: "%dynBag", fn: bagFn.name }];
          }
          // Each member keyed by a module symbol names the creation site of that symbol (%symid:<row>), so a read through an
          // untyped receiver matches the member by identity and not by description.
          const unresolvedSyms: ts.Node[] = [];
          const memberSites = symbolMemberSites(L, info, unresolvedSyms);
          for (const bad of unresolvedSyms) {
            if (bad.kind === undefined || !symdyn) continue;
            L.pushDiag(unsupportedDiag(
              "SC1101",
              locOf(bad),
              "a class member keyed by a symbol whose creation site cannot be traced, in a program that reads symbol-keyed properties of 'unknown' values",
              "the read matches a member by the identity of the symbol, which the runtime takes from the Symbol() call that made it; this key is not initialized by a plain Symbol() call the build can name.",
            ));
          }
          for (const [row, site] of memberSites) {
            const fn = symIdFn(info, row, info.hiddenSymbolFields?.has(row) === true ? `~${site}` : site);
            out.push(fn);
            info.def.dynMethods = [...(info.def.dynMethods ?? []), { name: `%symid:${row}`, fn: fn.name }];
          }
        }
        // A per-evaluation class's instances answer `.constructor` with their evaluation's class value.
        if (info.evalClass !== undefined) {
          const ei = evalInstanceDynFns(L, info);
          out.push(...ei.fns);
          info.def.dynMethods = [...(info.def.dynMethods ?? []), ...ei.list];
        }
        // A class in a family that rebinds `constructor` (`D.prototype.constructor = M`): the rows `x.constructor` and the inspect label read.
        {
          const cr = L.ctorRebinds.size > 0 ? ctorRebindRows(L, info) : null;
          if (cr !== null) {
            out.push(...cr.fns);
            info.def.dynMethods = [...(info.def.dynMethods ?? []), ...cr.list];
          }
        }
        // A per-evaluation static side: the members its class-value box answers through.
        if (info.evalStaticOf !== undefined) {
          const ev = evalDynFns(L, info);
          out.push(...ev.fns);
          info.def.dynMethods = [...(info.def.dynMethods ?? []), ...ev.list];
        }
        // ...and the static side (dynStaticFns): the class value's table.
        const stat = info.evalStaticOf === undefined && L.reachable?.has(`%${className}.%dynclass`) === true ? dynStaticFns(L, info) : null;
        if (stat !== null) {
          out.push(...stat.fns);
          info.def.dynStatics = stat.list;
        }
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
      }
    }
    // VTABLE THUNKS of this class — one per method whose own function is
    // not what the slot may hold: a WIDENED override (callable at the slot
    // but not spelled at it) or an ASYNC method (whose function is the
    // fiber body, not the spawn). The synthesis is pure (it reads the
    // collected signatures, never a body), so it runs off `info.methods`
    // and covers declared and prototype-class methods alike. Gated on the
    // implementation's own reachability — the thunk exists exactly when
    // `%C.m` does, which is what keeps a vtable entry from pointing at a
    // stripped function — and on it having actually lowered.
    for (const mName of info.methods.keys()) {
      if (!always && !L.wantBody(`%${className}.${mName}`)) continue;
      if (poisoned.has(mName)) continue;
      const thunk = vtThunkFn(L, info, mName);
      if (thunk) out.push(thunk);
    }
    return out;
  }

/** The hidden trailing constructor parameters of a capturing lifted class and
 * the stores that put them in the instance's hidden fields (before anything
 * else in the constructor can read a captured binding). Pushes the params. */
function captureInitStmts(L: Lowerer, info: ClassInfo, thisLocal: IrLocal, params: IrParam[]): IrStmt[] {
  if (info.captures === undefined) return [];
  const loc = info.decl ? locOf(info.decl) : { file: "<synthetic>", start: 0, end: 0 };
  const out: IrStmt[] = [];
  info.captures.forEach((c, i) => {
    const local: IrLocal = { id: `cap${i}.0`, name: `cap${i}`, type: c.type, mutable: false };
    L.ctx.locals.push(local);
    params.push({ localId: local.id, name: local.name, type: local.type });
    out.push({
      kind: "fieldSet",
      obj: { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc },
      className: info.def.name,
      field: c.field,
      value: { kind: "varRef", localId: local.id, type: local.type, loc },
      loc,
    });
  });
  return out;
}

/** The constructor function `%C.constructor`. Synthesized when absent: a
   * base class runs just its field initializers; a derived class inherits
   * the base's signature — forward every param to super(), then run own
   * field initializers. */
  export function lowerClassCtor(L: Lowerer, info: ClassInfo): IrFunction {
    return withInstanceBindings(L, info, () => lowerClassCtorInner(L, info));
  }

  function lowerClassCtorInner(L: Lowerer, info: ClassInfo): IrFunction {
    const className = info.def.name;
    const thisType: IrType = { kind: "object", className };
    const prevClass = L.currentClass;
    L.currentClass = info;
    L.fnStack.push(newFnCtx(false, null, null, VOID));
    try {
      const thisLocal = L.declareThis(thisType);
      const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
      const body: IrStmt[] = [];
      // The construction-relevant base: generic families are transparent
      // (an instantiation of a base-less generic class IS a base class —
      // its source has no super()).
      const ctorBase = superBaseOf(info);
      if (info.ctor && info.mixinInstance?.forwardingCtor) {
        // The mixin FORWARDING constructor: the declared rest parameter
        // never materializes — the ABI is the base's (synthetic params,
        // the synthesized-ctor rule), `super(...args)` forwards them
        // unchanged, and the remaining statements lower normally.
        const loc = locOf(info.ctor);
        const forward: IrExpr[] = info.ctorParams.map((shape, i) => {
          const local: IrLocal = { id: `arg${i}.0`, name: `arg${i}`, type: shape.type, mutable: false };
          L.ctx.locals.push(local);
          params.push({ localId: local.id, name: local.name, type: shape.type });
          return { kind: "varRef", localId: local.id, type: shape.type, loc };
        });
        body.push(...L.lowerDerivedCtorBody(info, thisLocal, forward));
      } else if (info.ctor) {
        // The default-param prologue runs FIRST — before field initializers
        // and (in a derived class) before super(): JS evaluates parameter
        // defaults on entry, ahead of everything the body does.
        const declared = L.declareParams(info.ctor.parameters, info.ctorParams);
        params.push(...declared.params);
        body.push(...captureInitStmts(L, info, thisLocal, params));
        body.push(...declared.prologue);
        if (!ctorBase) {
          // Node's base-class order: field initializers run at the start
          // of construction, the parameter-property assignments open the
          // constructor body (probed — a field initializer reading a
          // parameter property sees undefined).
          body.push(...L.fieldInitStmts(info, thisLocal));
          body.push(...paramPropInitStmts(L, info, thisLocal));
          if (info.ctor.body) body.push(...L.lowerStmts(info.ctor.body.statements));
        } else if (info.ctor.body && superIsNested(info.ctor.body)) {
          // SUPER-FLAG mode: the bool starts false; the end of the body
          // throws if super never ran (a path that falls off the end).
          const loc = locOf(info.ctor);
          const flagLocal: IrLocal = {
            id: `superDone.${L.ctx.locals.length}`,
            name: "superDone",
            type: BOOL,
            mutable: true,
          };
          L.ctx.locals.push(flagLocal);
          if (closureMentionsThis(info.ctor.body)) {
            L.unsupported(
              "SC1090",
              info.ctor,
              "a closure reading 'this' in a constructor whose super() is conditional (or that returns before super)",
            );
          }
          L.ctx.superFlag = { flag: flagLocal, thisLocal };
          body.push({ kind: "varDecl", localId: flagLocal.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc });
          body.push(...L.lowerDerivedCtorBody(info, thisLocal));
          body.push(superNotRunGuard(flagLocal, SUPER_BEFORE_THIS_MSG, loc));
        } else if (info.ctor.body) {
          body.push(...L.lowerDerivedCtorBody(info, thisLocal));
        }
      } else {
        // A per-evaluation class stores its evaluation object BEFORE super():
        // a base constructor may call an override that reads a captured binding.
        const evalFirst = info.evalClass !== undefined;
        const evalCapParams: IrParam[] = [];
        if (evalFirst) body.push(...captureInitStmts(L, info, thisLocal, evalCapParams));
        if (ctorBase) {
          // Synthetic forwarding params (the inherited ABI signature).
          // Nothing references them by symbol — only the super call below,
          // which forwards the already-completed values UNCHANGED (defaults
          // apply in the base constructor's own prologue, never twice).
          const loc = locOf(info.decl!);
          const superArgs: IrExpr[] = info.ctorParams.map((shape, i) => {
            const local: IrLocal = { id: `arg${i}.0`, name: `arg${i}`, type: shape.type, mutable: false };
            L.ctx.locals.push(local);
            params.push({ localId: local.id, name: local.name, type: shape.type });
            return { kind: "varRef", localId: local.id, type: shape.type, loc };
          });
          try {
            body.push(L.superCallStmt(info, thisLocal, superArgs, loc));
          } catch (e) {
            // A synthesized super() can fence (a stream base whose
            // underscore methods have no lowering): the diagnostic was
            // pushed; the half-initialized ctor stays out of the body.
            if (!(e instanceof PoisonError)) throw e;
          }
        }
        if (!evalFirst) body.push(...captureInitStmts(L, info, thisLocal, params));
        params.push(...evalCapParams);
        body.push(...L.fieldInitStmts(info, thisLocal));
      }
      return {
        name: `%${className}.constructor`,
        params,
        returnType: VOID,
        locals: L.ctx.locals,
        body,
        loc: locOf(info.ctor ?? info.decl!),
      };
    } finally {
      L.fnStack.pop();
      L.currentClass = prevClass;
    }
  }

/** The well-known Symbol keys that get a RESERVED method slot instead of
   * the computed-name fence. The slot name ("sym:iterator") is unspellable
   * as a user identifier, the accessor "get:x" convention.
   *
   * `iterator` is DISPATCHED: for-of, spreads and array destructuring
   * desugar to it (classIteratorOf). `dispose` and `asyncDispose` are
   * DECLARED ONLY -- the explicit-resource-management proposal calls them
   * from `using`/`await using` blocks, which this compiler does not lower,
   * and an explicit `x[Symbol.dispose]()` keeps the symbol-keyed access
   * fence. So a class carrying one compiles and the method is simply never
   * reached, which is what a program that never writes `using` does in Node
   * too. Real packages hang their whole class on this: mysql2's
   * Connection, Pool and PromiseConnection each declare one, and before
   * this the declaration alone refused the file. */
  const WELL_KNOWN_SYMBOL_SLOTS = new Set(["iterator", "dispose", "asyncDispose", "asyncIterator"]);

/** The GLOBAL REGISTRY key behind a computed member name — `Symbol.for(k)`
 * written inline, or an identifier resolving to a module-level `const S =
 * Symbol.for(k)` with a literal k — or null.
 *
 * `Symbol.for` is exactly the symbol flavour uniqueSymbolKeyOf refuses, and
 * for the right reason: two distinct consts can alias ONE runtime symbol
 * through the registry, so a slot keyed by the CONST's identity would split
 * what JS shares. Keying by the registry STRING inverts that argument — the
 * key IS the identity, so both consts land on one slot, which is what JS
 * does. A unique `Symbol('k')` gets uniqueSymbolKeyOf's "Symbol(k)" name and
 * a plain string key gets its own text, so the three never collide.
 *
 * The slot is DECLARED ONLY, the WELL_KNOWN_SYMBOL_SLOTS story: `x[S]`
 * element access keeps its symbol fence, so nothing dispatches here. What
 * this buys is the DECLARATION — bson's BSONValue hangs a
 * `get [BSON_VERSION_SYMBOL]()` and a
 * `[Symbol.for('nodejs.util.inspect.custom')]()` on the abstract base of its
 * whole value hierarchy, and the two names alone refused the base and every
 * class under it. */
  export function registrySymbolKeyOf(L: Lowerer, expr: ts.Expression): string | null {
    return symbolForRegistryKeyOf(L, expr);
  }

  function symbolForRegistryKeyOf(L: Lowerer, expr: ts.Expression): string | null {
    let e = expr;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertion(e)) e = e.expression;
    if (ts.isIdentifier(e)) {
      const sym = L.resolveValueSymbol(e);
      const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
      if (!sym || !decl || !ts.isVariableDeclaration(decl)) return null;
      if (!(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) return null;
      // Module level only — a const inside a function is a fresh binding
      // per call, and one static slot would conflate the calls (the
      // uniqueSymbolKeyOf rule verbatim; the registry key happens to be
      // stable, but the DECLARATION battery is what makes the fold sound).
      if (!ts.isVariableStatement(decl.parent.parent) || !ts.isSourceFile(decl.parent.parent.parent)) return null;
      return decl.initializer === undefined ? null : symbolForRegistryKeyOf(L, decl.initializer);
    }
    if (!ts.isCallExpression(e) || e.questionDotToken) return null;
    if (!ts.isPropertyAccessExpression(e.expression)) return null;
    if (L.stdlibGlobalMember(e.expression, "Symbol") !== "for") return null;
    const arg = e.arguments.length === 1 ? e.arguments[0]! : undefined;
    if (arg === undefined) return null;
    if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return null;
    return arg.text;
  }

/** The lowered method-map name of a class member: identifier text, a
   * COMPUTED name that folds to one compile-time string
   * (foldedStringKeyOf — the object-literal computed-key machinery
   * applied to method positions; tsc late-bound the member under exactly
   * that name), or the reserved slot "sym:iterator" for
   * `[Symbol.iterator]` (a name no user identifier can spell — the
   * accessor "get:x" convention; for-of, spreads, and array destructuring
   * dispatch to it through the iterator protocol). Null for genuinely
   * runtime-keyed names — the computed-member fences stay. */
  export function classMemberNameOf(L: Lowerer, name: ts.PropertyName): string | null {
    return classMemberNameOfImpl(L, name);
  }

  /** The method-map slot of an ACCESSOR keyed by a symbol constant (`get [K]()` with K a module `Symbol()` or a
   * `Symbol.for` const): collection records the accessor under that slot, and its body is lowered and listed like any
   * other accessor's. Null for every other computed name (those stay as they were). */
  export function symbolSlotAccessorName(L: Lowerer, name: ts.PropertyName): string | null {
    if (!ts.isComputedPropertyName(name)) return null;
    const slot = classMemberNameOfImpl(L, name);
    return slot !== null && (slot.startsWith("sym.uniq:") || slot.startsWith("sym.for:")) ? slot : null;
  }

  function classMemberNameOfImpl(L: Lowerer, name: ts.PropertyName): string | null {
    if (ts.isIdentifier(name)) return name.text;
    // #private methods key by their spelled name ('#m') — '#' is
    // unspellable in public identifiers, the accessor-colon precedent.
    if (ts.isPrivateIdentifier(name)) return name.text;
    if (!ts.isComputedPropertyName(name)) return null;
    let e = name.expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isPropertyAccessExpression(e)) {
      const wellKnown = L.stdlibGlobalMember(e, "Symbol");
      if (wellKnown !== null && WELL_KNOWN_SYMBOL_SLOTS.has(wellKnown)) return `sym:${wellKnown}`;
    }
    const registryKey = symbolForRegistryKeyOf(L, e);
    if (registryKey !== null) return `sym.for:${registryKey}`;
    // A module-level unique symbol (a const k = Symbol('desc') here or
    // exported through a CommonJS table, ws's Limiter [kRun]() {...}): the
    // slot is keyed by the symbol's compile-time identity, spelled like the
    // symbol-keyed field names. `this[kRun]()` reaches it through the call
    // arm in lowerCall.
    {
      const u = ts.isIdentifier(e) ? uniqueSymbolKeyOf(L, e) : null;
      if (u !== null) return `sym.uniq:${u.fieldName}`;
    }
    return L.foldedStringKeyOf(name.expression);
  }

/** A class type's ITERATOR PROTOCOL shape, statically resolved: the
   * receiver declares (or inherits) `[Symbol.iterator]()` (the
   * "sym:iterator" method slot) returning a class whose zero-parameter
   * `next()` returns a record with a `value` field and an optional
   * boolean `done` field (`{ value, done: false }` — the self-iterator
   * idiom returns `this`, so the iterator class is usually the receiver
   * itself). A MISSING done field never terminates — exactly JS, where
   * `undefined` is falsy forever (Node loops forever too; corpus
   * iterators of that shape are deliberately infinite). Iterator classes
   * declaring `return`/`throw` members stay out — the desugars below
   * never call IteratorClose, and silently skipping a declared return()
   * would drop user cleanup. Null when the shape doesn't hold — callers
   * keep their fences. */
  export interface ClassIteratorInfo {
    /** The `[Symbol.iterator]()` call's receiver class + its declarer. */
    className: string;
    /** The iterator object's type (the method's return). */
    iterT: IrType & { kind: "object" };
    /** next()'s result record type. */
    resultT: IrType & { kind: "record" };
    valueT: IrType;
    /** False: no done field — the protocol never terminates. */
    hasDone: boolean;
  }
  export function classIteratorOf(L: Lowerer, t: IrType): ClassIteratorInfo | null {
    if (t.kind !== "object") return null;
    const info = L.classes.get(t.className);
    if (!info) return null;
    const iter = findMethodOn(L, info, "sym:iterator");
    if (!iter || iter.sig.params.length !== 0 || iter.sig.abstract === true) return null;
    const iterT = iter.sig.ret;
    if (iterT.kind !== "object") return null;
    const itInfo = L.classes.get(iterT.className);
    if (!itInfo) return null;
    // IteratorClose honesty: a declared return()/throw() would be called
    // by JS on abrupt completion; these desugars never close.
    if (findMethodOn(L, itInfo, "return") || findMethodOn(L, itInfo, "throw")) return null;
    const next = findMethodOn(L, itInfo, "next");
    if (!next || next.sig.params.length !== 0 || next.sig.abstract === true) return null;
    const resultT = next.sig.ret;
    if (resultT.kind !== "record") return null;
    const shape = L.shapes.get(resultT.shapeId);
    const value = shape?.fields.find((f) => f.name === "value");
    if (!shape || !value) return null;
    const done = shape.fields.find((f) => f.name === "done");
    if (done && done.type.kind !== "bool") return null;
    return { className: t.className, iterT, resultT, valueT: value.type, hasDone: done !== undefined };
  }

/** The `it.next()` step of a class iterator as an ordinary (possibly
   * virtual) method call. */
  export function classIteratorNextCall(L: Lowerer, cit: ClassIteratorInfo, itRef: IrExpr, loc: SrcLoc): IrExpr {
    return accessorCall(L, cit.iterT.className, "next", itRef, [], cit.resultT, loc);
  }

/** `recv[Symbol.iterator]()` as an ordinary method call. */
  export function classIteratorOpenCall(L: Lowerer, cit: ClassIteratorInfo, recv: IrExpr, loc: SrcLoc): IrExpr {
    return accessorCall(L, cit.className, "sym:iterator", recv, [], cit.iterT, loc);
  }

/** `[...new C]` / `f(...new C)` over a CLASS ITERABLE: the eager drain —
   * an interned `%iter.drain.<n>(recv)` lifted function running the
   * whole protocol into a fresh element array (a doneless iterator loops
   * forever, exactly Node's spread of an infinite iterator). `elemT`
   * (default: the iterator's own value type) is the DESTINATION element —
   * a spread into a union-element literal (`[...numbers, ...symbols]` as
   * `(number | symbol)[]`) pushes each value wrapped into its arm. Null
   * when the value isn't a recognized class iterable or the element
   * doesn't coerce — spread fences stay. */
  export function classIteratorDrainCall(L: Lowerer, src: IrExpr, loc: SrcLoc, elemT?: IrType): IrExpr | null {
    const cit = classIteratorOf(L, src.type);
    if (!cit) return null;
    const outElem = elemT ?? cit.valueT;
    // Probe the element coercion purely: identical types, or an arm of a
    // union destination (the wrap coerceToExpected applies below).
    if (!typeEquals(outElem, cit.valueT)) {
      if (outElem.kind !== "union" || L.armTag(outElem.unionId, cit.valueT) < 0) return null;
    }
    const outT = arrayOf(outElem);
    const key = `${cit.className}:${typeKey(outElem)}`;
    let name = L.iterDrainHelpers.get(key);
    if (!name) {
      name = `%iter.drain.${L.iterDrainHelpers.size}`;
      L.iterDrainHelpers.set(key, name);
      const recvT: IrType = { kind: "object", className: cit.className };
      const recvRef: IrExpr = { kind: "varRef", localId: "r.0", type: recvT, loc };
      const itRef: IrExpr = { kind: "varRef", localId: "it.0", type: cit.iterT, loc };
      const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: outT, loc };
      const resRef: IrExpr = { kind: "varRef", localId: "res.0", type: cit.resultT, loc };
      const valueRead: IrExpr = { kind: "recordGet", obj: resRef, shapeId: cit.resultT.shapeId, field: "value", type: cit.valueT, loc };
      const loop: IrStmt[] = [
        { kind: "varDecl", localId: "res.0", init: classIteratorNextCall(L, cit, itRef, loc), loc },
        ...(cit.hasDone
          ? [
              {
                kind: "if",
                cond: { kind: "recordGet", obj: resRef, shapeId: cit.resultT.shapeId, field: "done", type: BOOL, loc },
                then: [{ kind: "return", value: outRef, loc }],
                else_: null,
                loc,
              } satisfies IrStmt,
            ]
          : []),
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: outRef,
            args: [L.coerceToExpected(valueRead, outElem)],
            type: F64,
            loc,
          },
          loc,
        },
      ];
      L.liftedFns.push({
        name,
        params: [{ localId: "r.0", name: "r", type: recvT }],
        returnType: outT,
        locals: [
          { id: "r.0", name: "r", type: recvT, mutable: false },
          { id: "it.0", name: "it", type: cit.iterT, mutable: false },
          { id: "out.0", name: "out", type: outT, mutable: false },
          { id: "res.0", name: "res", type: cit.resultT, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: outT, loc }, loc },
          { kind: "varDecl", localId: "it.0", init: classIteratorOpenCall(L, cit, recvRef, loc), loc },
          {
            kind: "while",
            cond: { kind: "boolLit", value: true, type: BOOL, loc },
            body: loop,
            loc,
          },
          // Doneless iterators never leave the loop; satisfies the
          // all-paths-return rule (the retag-helper convention).
          {
            kind: "throw",
            value: { kind: "strLit", value: "scriptc: internal error: iterator drain fell through", type: STRING, loc },
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [src], type: outT, loc };
  }

/** The tail of a class iterable's protocol from an already-open ITERATOR
   * object (`var [a, ...rest] = new C` — the rest element drains whatever
   * next() still yields): the drain loop keyed by the iterator class. */
  export function classIteratorRestDrainCall(L: Lowerer, cit: ClassIteratorInfo, itVal: IrExpr, loc: SrcLoc): IrExpr {
    const outT = arrayOf(cit.valueT);
    const key = `it:${cit.iterT.className}`;
    let name = L.iterDrainHelpers.get(key);
    if (!name) {
      name = `%iter.drain.${L.iterDrainHelpers.size}`;
      L.iterDrainHelpers.set(key, name);
      const itRef: IrExpr = { kind: "varRef", localId: "it.0", type: cit.iterT, loc };
      const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: outT, loc };
      const resRef: IrExpr = { kind: "varRef", localId: "res.0", type: cit.resultT, loc };
      const loop: IrStmt[] = [
        { kind: "varDecl", localId: "res.0", init: classIteratorNextCall(L, cit, itRef, loc), loc },
        ...(cit.hasDone
          ? [
              {
                kind: "if",
                cond: { kind: "recordGet", obj: resRef, shapeId: cit.resultT.shapeId, field: "done", type: BOOL, loc },
                then: [{ kind: "return", value: outRef, loc }],
                else_: null,
                loc,
              } satisfies IrStmt,
            ]
          : []),
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: outRef,
            args: [{ kind: "recordGet", obj: resRef, shapeId: cit.resultT.shapeId, field: "value", type: cit.valueT, loc }],
            type: F64,
            loc,
          },
          loc,
        },
      ];
      L.liftedFns.push({
        name,
        params: [{ localId: "it.0", name: "it", type: cit.iterT }],
        returnType: outT,
        locals: [
          { id: "it.0", name: "it", type: cit.iterT, mutable: false },
          { id: "out.0", name: "out", type: outT, mutable: false },
          { id: "res.0", name: "res", type: cit.resultT, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: outT, loc }, loc },
          { kind: "while", cond: { kind: "boolLit", value: true, type: BOOL, loc }, body: loop, loc },
          {
            kind: "throw",
            value: { kind: "strLit", value: "scriptc: internal error: iterator drain fell through", type: STRING, loc },
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [itVal], type: outT, loc };
  }

/** One method or accessor body as its module function `%C.name`
   * (accessors are methods with property syntax: "get:x"/"set:x" entries —
   * see collectClassShape). */
  export function lowerClassMethodMember(L: Lowerer, info: ClassInfo,
    fnLike: ts.MethodDeclaration | ts.AccessorDeclaration,): IrFunction | null {
    return withInstanceBindings(L, info, () => lowerClassMethodMemberInner(L, info, fnLike));
  }

  function lowerClassMethodMemberInner(L: Lowerer, info: ClassInfo,
    fnLike: ts.MethodDeclaration | ts.AccessorDeclaration,): IrFunction | null {
    const memberName = ts.isMethodDeclaration(fnLike) ? classMemberNameOf(L, fnLike.name) : ts.isIdentifier(fnLike.name) || ts.isPrivateIdentifier(fnLike.name) ? fnLike.name.text : symbolSlotAccessorName(L, fnLike.name);
    if (memberName === null) return null;
    const mName = ts.isMethodDeclaration(fnLike)
      ? memberName
      : `${ts.isGetAccessor(fnLike) ? "get" : "set"}:${memberName}`;
    return lowerMethodBodyInner(L, info, mName, fnLike);
  }

  /** A RECOGNIZED PROTOTYPE-CLASS method: `C.prototype.m = function () {...}`
   * lowered as `%C.m`, the same module function a declared method produces.
   *
   * It cannot go through lowerClassMethodMember, which derives the name from a
   * ts.MethodDeclaration's `name` node -- a FunctionExpression on the right of an
   * assignment has no such name (and when minified, no name at all). The caller
   * already knows the method name from the property it was assigned to, so it
   * passes it in and shares everything below.
   *
   * The fn is a FunctionExpression and never an ArrowFunction: an arrow's `this`
   * is lexical, so it is not a method at all, and the recognizer refuses one.
   *
   * The CALLER must note the edge for `%C.m`. Module assembly prunes any method
   * no call site reached, and the function disappears with it. */
  export function lowerProtoMethodMember(L: Lowerer, info: ClassInfo, mName: string,
    fn: ts.FunctionExpression,): IrFunction | null {
    const prevThis = L.activeThisType;
    const prevThisFn = L.activeThisFn;
    L.activeThisType = L.lateMethodThisOf.get(`${info.def.name}.${mName}`) ?? L.lateMethodThis.get(fn) ?? null;
    L.activeThisFn = fn;
    const konst = L.lateMethodConst.get(`${info.def.name}.${mName}`);
    if (konst !== undefined) L.constIdents.set(konst.sym, konst.value);
    const helperConsts = L.helperConsts.get(`${info.def.name}.${mName}`) ?? [];
    for (const k of helperConsts) L.constIdents.set(k.sym, k.value);
    const caps = L.installerCaps.get(`${info.def.name}.${mName}`) ?? [];
    for (const c of caps) L.activeInstallerCaps.set(c.sym, c.global);
    try {
      return withInstanceBindings(L, info, () => lowerMethodBodyInner(L, info, mName, fn));
    } finally {
      for (const c of caps) L.activeInstallerCaps.delete(c.sym);
      L.activeThisType = prevThis;
      L.activeThisFn = prevThisFn;
      if (konst !== undefined) L.constIdents.delete(konst.sym);
      for (const k of helperConsts) L.constIdents.delete(k.sym);
    }
  }

  /** The DETACHED variant of a declared instance method `mName` of `info` (its own declarer): the
   * same body with the raw ambient receiver as param 0, whose `this` accesses throw Node's TypeError
   * where they happen (lower-exprs detachedThisExpr). Returns the function's name, or null when the
   * method has no plain body to vary (accessors, async and generator bodies, a `this` in a nested
   * function, a member the class declaration does not carry) -- the caller then keeps the receiver
   * check up front. */
  export function detachedMethodVariant(L: Lowerer, info: ClassInfo, mName: string): string | null {
    const name = `%detached.${info.def.name}.${mName}`;
    if (L.liftedFns.some((f) => f.name === name)) return name;
    // A body that reads its own method as a value (`return this.readRow`) asks for the variant
    // it is lowering: the name is already committed to by then, so answer it.
    const pending = detachedVariantsInProgress.get(name);
    if (pending !== undefined) {
      pending.hit = true;
      return name;
    }
    const state = { hit: false };
    detachedVariantsInProgress.set(name, state);
    try {
      return detachedVariantBody(L, info, mName, name, state);
    } finally {
      detachedVariantsInProgress.delete(name);
    }
  }

  const detachedVariantsInProgress = new Map<string, { hit: boolean }>();

  function detachedVariantBody(L: Lowerer, info: ClassInfo, mName: string, name: string, state: { hit: boolean }): string | null {
    // A class that captures locals of its scope (a class declared in a function, an evaluated class) keeps those bindings in hidden
    // fields of the INSTANCE: a body reading one needs the instance, which a detached receiver is not. No variant can answer such a
    // call, so the thunk keeps the up-front receiver check (a call with the instance, `.call(inst)`, is unaffected).
    if ((info.captures?.length ?? 0) > 0 || info.evalClass !== undefined || info.evalStaticOf !== undefined) return null;
    // A class whose instances take own properties under run-time keys records the creation order of its own fields at each store
    // (lower-ownshadow applyFieldNotes), which needs a plain-local receiver; the variant's `this` is a checked expression.
    if (inOwnShadowFamily(L, info) && info.fields.has(CLASS_PROPS_FIELD)) return null;
    const member = info.decl?.members.find((m): m is ts.MethodDeclaration =>
      ts.isMethodDeclaration(m) && m.body !== undefined && classMemberNameOf(L, m.name) === mName,
    );
    if (member === undefined) return null;
    const nested = (n: ts.Node): boolean => {
      if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) {
        for (let p = n.parent; p !== undefined && p !== member; p = p.parent) {
          if (ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) return true;
        }
      }
      let found = false;
      n.forEachChild((c) => { if (!found && nested(c)) found = true; });
      return found;
    };
    if (member.body !== undefined && nested(member.body)) return null;
    // The variant is an OPTIONAL refinement of the thunk (it moves the receiver check to the `this` accesses), so a body that cannot
    // be lowered over a raw receiver (an own-field store whose key order is tracked through a plain local, say) is not a diagnostic of
    // the program: the lowering runs under a diagnostic sink, and a failure declines the variant, leaving the up-front check.
    const saved = L.diagSink;
    const captured: ScrDiagnostic[] = [];
    L.diagSink = captured;
    let fn: IrFunction | null = null;
    let poisoned = false;
    // The variant is built from INSIDE whatever body asked for the method as a value, and that body may be a late method (a donor's body
    // lowered for a borrower class: `ChangeUser.prototype.m = ClientHandshake.prototype.m`) whose `this` stands in as the borrower's
    // type. The donor's own variant is typed by the donor: the enclosing `this` must not leak into it.
    const outerThisType = L.activeThisType;
    const outerThisFn = L.activeThisFn;
    L.activeThisType = null;
    L.activeThisFn = null;
    try {
      fn = withInstanceBindings(L, info, () => lowerMethodBodyInner(L, info, mName, member, true));
    } catch (e) {
      if (!(e instanceof PoisonError)) {
        L.diagSink = saved;
        throw e;
      }
      poisoned = true;
    } finally {
      L.activeThisType = outerThisType;
      L.activeThisFn = outerThisFn;
    }
    L.diagSink = saved;
    if (fn === null || poisoned || captured.length > 0) {
      // A self-reference was already committed to this name: it cannot be left dangling, and its refusal is the program's.
      if (state.hit) {
        for (const d of captured) L.pushDiag(d);
        L.unsupported("SC1090", member.name, `the detached variant of '${mName}' cannot be built`);
      }
      return null;
    }
    L.liftedFns.push(fn);
    return name;
  }

  /** One instance method body as its module function, shared by the declared
   * path and the synthesized one. Everything here reads only `parameters`,
   * `body` and the position -- which a FunctionExpression carries exactly as a
   * MethodDeclaration does. */
  function lowerMethodBodyInner(L: Lowerer, info: ClassInfo, mName: string,
    fnLike: ts.MethodDeclaration | ts.AccessorDeclaration | ts.FunctionExpression,
    detached = false,): IrFunction | null {
    const className = info.def.name;
    const thisType: IrType = detached ? DYN : { kind: "object", className };
    const sig = info.methods.get(mName);
    if (!sig || !fnLike.body) return null;
    if (detached && (sig.async === true || sig.gen !== undefined)) return null;
    const prevClass = L.currentClass;
    L.currentClass = info;
    // ASYNC methods: the module function is an async IrFunction — its
    // body returns the promise's INNER type (a `return v` fulfills with
    // v) and every call enters through the emitted fiber spawn wrapper
    // (callTargetC routes by fn.async; `this` rides as param 0 in the
    // spawn's argument pack). A VIRTUAL call reaches the same wrapper: the
    // vtable entry is the synthesized `%C.m%vt`, whose one statement is a
    // call of this function and so routes through the wrapper too — this
    // function is never the entry itself (vtThunkKind).
    const isAsync = sig.async === true && sig.ret.kind === "promise";
    // #PRIVATE GENERATOR methods: the module function is a generator
    // IrFunction — the body returns the TReturn channel, yields ride
    // ctx.generator, and every call (direct by construction — privates
    // never virtualize) enters through the emitted gen-spawn wrapper with
    // `this` in the argument pack, answering the suspended generator.
    const genCh = sig.gen !== undefined && (sig.ret.kind === "generator" || sig.ret.kind === "asyncGenerator") ? sig.gen : null;
    const bodyReturn = isAsync && sig.ret.kind === "promise"
      ? sig.ret.inner
      : genCh !== null
        ? L.genBodyReturnType(sig.ret)
        : sig.ret;
    const fnCtx = newFnCtx(false, null, null, bodyReturn);
    fnCtx.isAsync = isAsync || sig.ret.kind === "asyncGenerator";
    if (genCh !== null) fnCtx.generator = genCh;
    L.fnStack.push(fnCtx);
    try {
      const thisLocal = L.declareThis(thisType);
      if (detached) markDetachedThis(thisLocal, className);
      const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
      // `this` is declared first, so method parameter DEFAULTS may use it
      // (JS allows this in method defaults; it is param 0 here).
      const declaredNodes = sig.argsBound === true ? [] : fnLike.parameters;
      const declared = L.declareParams(declaredNodes, sig.params);
      params.push(...declared.params);
      // The synthetic `arguments` slot (a dynRest shape beyond the declared
      // parameters): one trailing dyn-array param that `arguments` resolves to.
      if (sig.params.length > declaredNodes.length && sig.params[sig.params.length - 1]!.mode === "dynRest") {
        const argsLocal = L.declareArgumentsLocal();
        params.push({ localId: argsLocal.id, name: "%arguments", type: DYN });
        if (sig.argsBound === true) bindArgumentsParams(L, fnLike.parameters, argsLocal, declared.prologue);
      }
      const body = [...declared.prologue, ...L.lowerStmts(fnLike.body.statements)];
      // A body that can complete without `return` answers undefined (a JS
      // method `if (x) return cb(); this.n++;`): the same trailing return
      // every function declaration and lambda gets.
      appendImplicitUndefinedReturn(L, body, bodyReturn, locOf(fnLike));
      const fn: IrFunction = {
        name: detached ? `%detached.${className}.${mName}` : `%${className}.${mName}`,
        params,
        returnType: bodyReturn,
        locals: L.ctx.locals,
        body,
        loc: locOf(fnLike),
      };
      if (isAsync || (genCh !== null && sig.ret.kind === "asyncGenerator")) fn.async = true;
      if (genCh !== null) fn.generator = genCh;
      if (declaredNodes.length > 0 && sig.params[declaredNodes.length - 1]?.mode === "rest") fn.restParam = true;
      return fn;
    } finally {
      L.fnStack.pop();
      L.currentClass = prevClass;
    }
  }

/** One static method body as its module function `%C.static:m` — an
   * ordinary function with NO `this` param. `this` and `super` inside
   * name the RECEIVER class in JS (dynamic — `F.who()` sees F even when
   * who() is declared on E), which has no static story here: both are
   * named fences, with arrow functions transparent (they inherit the
   * method's `this`) and this-binding function forms opaque — the static-
   * block rule verbatim. */
  /** Is `this` in static member `name` of `info` PROVEN to be the class `info` itself? In JS it is the receiver, so the proof is that no
   * receiver but the class can reach the member:
   *   - no class in the program extends it (a subclass inherits the static and calls it with itself as `this`), and every `extends`
   *     in the program is a plain name whose base is known (a call such as a mixin could pass the class through);
   *   - every `.name` access in the program on a receiver of the class's constructor type or of an untyped receiver is the callee of
   *     a call (no detached `const f = C.name`, no `.call`/`.apply`/`.bind` that rebinds `this`);
   *   - no element access with a computed key reaches the class's constructor type.
   * Anything the proof cannot decide declines, and the member keeps the SC1090 fence. */
  export function staticReceiverIsDeclaringClass(L: Lowerer, info: ClassInfo, name: string): boolean {
    const decl = info.decl;
    if (decl === null || !ts.isClassDeclaration(decl) || decl.name === undefined) return false;
    const key = `${info.def.name}.${name}`;
    const cached = L.staticThisProof?.get(key);
    if (cached !== undefined) return cached;
    const verdict = ((): boolean => {
      const checker = L.checker;
      let clsSym = checker.getSymbolAtLocation(decl.name!);
      if (clsSym === undefined) return false;
      if ((clsSym.flags & ts.SymbolFlags.Alias) !== 0) clsSym = checker.getAliasedSymbol(clsSym);
      if (L.memberNameIndex === null) {
        const access = new Map<string, ts.Node[]>();
        const dynamicElement: ts.ElementAccessExpression[] = [];
        const extendsClauses: ts.ExpressionWithTypeArguments[] = [];
        for (const sf of L.program.getSourceFiles()) {
          if (sf.isDeclarationFile) continue;
          const stack: ts.Node[] = [sf];
          while (stack.length > 0) {
            const node = stack.pop()!;
            if (ts.isPropertyAccessExpression(node)) {
              const list = access.get(node.name.text);
              if (list === undefined) access.set(node.name.text, [node]);
              else list.push(node);
            } else if (ts.isElementAccessExpression(node)) {
              if (ts.isStringLiteralLike(node.argumentExpression)) {
                const list = access.get(node.argumentExpression.text);
                if (list === undefined) access.set(node.argumentExpression.text, [node]);
                else list.push(node);
              } else dynamicElement.push(node);
            } else if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ExtendsKeyword && (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent))) {
              for (const t of node.types) extendsClauses.push(t);
            }
            node.forEachChild((c) => { stack.push(c); });
          }
        }
        L.memberNameIndex = { access, dynamicElement, extendsClauses };
      }
      const idx = L.memberNameIndex;
      const isThisClass = (t: ts.Type): boolean => {
        const s = t.getSymbol();
        return s !== undefined && (s === clsSym || (clsSym !== undefined && s.name === clsSym.name && checker.declarationsOf(s).some((d) => d === decl)));
      };
      for (const ext of idx.extendsClauses) {
        const e = ext.expression;
        if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return false;
        if (isThisClass(checker.getTypeAtLocation(e))) return false;
      }
      for (const el of idx.dynamicElement) {
        if (isThisClass(checker.getTypeAtLocation(el.expression))) return false;
      }
      for (const n of idx.access.get(name) ?? []) {
        const recv = (n as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression;
        const rt = checker.getTypeAtLocation(recv);
        const untyped = (rt.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
        if (!untyped && !isThisClass(rt)) continue; // another type's member of the same name
        const p = n.parent;
        const isCallee = (ts.isCallExpression(p) && p.expression === n) || (ts.isCallExpression(p) && ts.isParenthesizedExpression(p.expression) && false);
        if (!isCallee) return false;
      }
      return true;
    })();
    (L.staticThisProof ??= new Map()).set(key, verdict);
    return verdict;
  }

  export function lowerStaticMethod(L: Lowerer, info: ClassInfo, name: string): IrFunction | null {
    const entry = info.staticMethods?.get(name) ?? info.staticAccessors?.get(name);
    if (!entry?.member.body) return null;
    const thisIsClass = staticReceiverIsDeclaringClass(L, info, name);
    const checkThis = (n: ts.Node): void => {
      if (thisIsClass && n.kind === ts.SyntaxKind.ThisKeyword) return;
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
    // Async statics: an async IrFunction like any module function — the
    // body returns the promise's INNER type, calls enter through the
    // fiber spawn wrapper (callTargetC routes by fn.async).
    const isAsync =
      entry.member.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true &&
      entry.ret.kind === "promise";
    const bodyReturn = isAsync && entry.ret.kind === "promise" ? entry.ret.inner : entry.ret;
    const fnCtx = newFnCtx(false, null, null, bodyReturn);
    fnCtx.isAsync = isAsync;
    L.fnStack.push(fnCtx);
    const prevStaticThis = L.staticThisClass;
    L.staticThisClass = thisIsClass ? info : null;
    try {
      entry.member.body.forEachChild(checkThis);
      const declared = L.declareParams(entry.member.parameters, entry.params);
      const body = [...declared.prologue, ...L.lowerStmts(entry.member.body.statements)];
      appendImplicitUndefinedReturn(L, body, bodyReturn, locOf(entry.member));
      const fn: IrFunction = {
        name: `%${info.def.name}.static:${name}`,
        params: declared.params,
        returnType: bodyReturn,
        locals: L.ctx.locals,
        body,
        loc: locOf(entry.member),
      };
      if (isAsync) fn.async = true;
      if (entry.member.parameters.length > 0 && entry.params[entry.member.parameters.length - 1]?.mode === "rest") fn.restParam = true;
      // A static METHOD's value is a function named by its key (JS:
      // `static sm(){}` is "sm"); a static ACCESSOR keeps no jsName
      // (its `get:`/`set:` IR name declines in irFunctionJsName).
      if (entry.member.kind === ts.SyntaxKind.MethodDeclaration) {
        fn.jsName = name;
        // A method value has no prototype (a generator method does).
        fn.valueCode = fnValueCodeOfNode(entry.member);
      }
      return fn;
    } catch (e) {
      // A poison OUTSIDE the per-statement catches (the this/super fence,
      // a fenced parameter default): the diagnostic is recorded — the
      // method skips like a signature-blocked function (lowerFunction's
      // rule) instead of killing the whole analysis.
      if (!(e instanceof PoisonError)) throw e;
      return null;
    } finally {
      L.staticThisClass = prevStaticThis;
      L.fnStack.pop();
    }
  }

/** A synthesized throwing setter: a getter-only override shadows the
   * inherited pair (JS), so a base-typed write dispatches HERE and must
   * throw exactly like Node's TypeError — a real instance (a typed catch's
   * `e instanceof TypeError` matches), catchable, exit 1 uncaught (message
   * text is compiler-worded; stdout and exit code are the contract). */
  /** `%C.m` for a method a constructor assigns an own function over: the
   * own property when it is set, the inherited implementation otherwise
   * (JS looks the instance's own property up before the prototype chain).
   * Arguments pass through unchanged; the own function's result rides the
   * method's result type. */
  export function shadowMethodFn(L: Lowerer, info: ClassInfo, name: string): IrFunction {
    const className = info.def.name;
    const thisType: IrType = { kind: "object", className };
    const sig = info.methods.get(name)!;
    const loc = locOf(info.decl!);
    const slotT = info.fields.get(name) as IrType & { kind: "union" };
    const slotFn = (L.unions.get(slotT.unionId)?.arms ?? []).find((a) => a.kind === "func") as IrType & { kind: "func" };
    const locals: IrLocal[] = [{ id: "this.0", name: "this", type: thisType, mutable: false }];
    sig.params.forEach((p, i) => locals.push({ id: `a${i}.0`, name: `a${i}`, type: p.type, mutable: false }));
    const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
    const argRefs = locals.slice(1).map(ref);
    const base = info.base!;
    const inherited = L.findMethodOn(base, name)!;
    const declarer = inherited.declarer.def.name;
    const calleeName = `%${declarer}.${name}`;
    L.noteEdge(calleeName);
    const viaMethod: IrExpr = {
      kind: "call",
      callee: calleeName,
      args: [L.upcastTo(ref(locals[0]!), declarer), ...argRefs],
      type: sig.ret,
      loc,
    };
    let viaField: IrExpr = {
      kind: "callValue",
      callee: {
        kind: "unionNarrow",
        unionId: slotT.unionId,
        tag: L.armTag(slotT.unionId, slotFn),
        value: { kind: "fieldGet", obj: ref(locals[0]!), className, field: name, type: slotT, loc },
        type: slotFn,
        loc,
      },
      args: argRefs,
      type: slotFn.ret,
      loc,
    };
    if (!typeEquals(slotFn.ret, sig.ret)) {
      if (slotFn.ret.kind === "void" || sig.ret.kind === "void") {
        L.unsupported("SC1090", info.decl!, `the function a constructor assigns over '${name}' differs in void-ness from the method`);
      }
      viaField = L.coerceToExpected(viaField, sig.ret);
    }
    const isUnset: IrExpr = {
      kind: "unionIsTag",
      unionId: slotT.unionId,
      tag: L.armTag(slotT.unionId, UNDEFINED_T),
      negated: false,
      value: { kind: "fieldGet", obj: ref(locals[0]!), className, field: name, type: slotT, loc },
      type: BOOL,
      loc,
    };
    const finish = (e: IrExpr): IrStmt => (sig.ret.kind === "void" ? { kind: "exprStmt", expr: e, loc } : { kind: "return", value: e, loc });
    // An own function that reads `this` runs with the instance as its receiver: the ambient-receiver window is opened for the
    // call and closed in a finally (the callee can throw), exactly like `%dyncallthis`. Slots whose function never reads
    // `this` keep the bare call.
    const nParams = locals.length;
    let viaFieldBody: IrStmt[] = [finish(viaField)];
    if (info.shadowReadsThis?.has(name) === true) {
      L.noteDynBoxedClass(className);
      const recvLocal: IrLocal = { id: "recv.0", name: "recv", type: DYN, mutable: false };
      locals.push(recvLocal);
      viaFieldBody = [
        { kind: "varDecl", localId: recvLocal.id, init: { kind: "dynFrom", value: ref(locals[0]!), type: DYN, loc }, loc },
        { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.thisPush", args: [ref(recvLocal)], type: VOID, loc }, loc },
        {
          kind: "tryCatch",
          tryBody: [finish(viaField)],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [{ kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.thisPop", args: [], type: VOID, loc }, loc }],
          loc,
        },
      ];
    }
    return {
      name: `%${className}.${name}`,
      params: locals.slice(0, nParams).map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: sig.ret,
      locals,
      body: [{ kind: "if", cond: isUnset, then: [finish(viaMethod)], else_: viaFieldBody, loc }],
      loc,
    };
  }

  export function throwingSetterFn(L: Lowerer, info: ClassInfo, prop: string): IrFunction {
    const className = info.def.name;
    const thisType: IrType = { kind: "object", className };
    const sig = info.methods.get(`set:${prop}`)!;
    const loc = locOf(info.decl!);
    const locals: IrLocal[] = [
      { id: "this.0", name: "this", type: thisType, mutable: false },
      { id: "v.0", name: "v", type: sig.params[0]!.type, mutable: false },
    ];
    return {
      name: `%${className}.set:${prop}`,
      params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: VOID,
      locals,
      body: [
        {
          kind: "throw",
          value: {
            kind: "libCall",
            fn: "error.new",
            args: [
              {
                kind: "strLit",
                value: `Cannot set property ${prop} which has only a getter`,
                type: STRING,
                loc,
              },
            ],
            type: { kind: "object", className: "%TypeError" },
            loc,
          },
          loc,
        },
      ],
      loc,
    };
  }

/** The base a constructor chain actually CALLS into: generic FAMILIES are
   * never constructed (no `%<family>.constructor` exists), so an
   * instantiation's construction-relevant base is the family's own base —
   * null when the generic class extends nothing, exactly the source's
   * story (tsc forbids super() there). Ordinary classes answer their base
   * unchanged. */
  export function superBaseOf(info: ClassInfo): ClassInfo | null {
    let b = info.base;
    // A generic family, and the erased view between it and an instantiation (lower-erasedview.ts), are never constructed.
    while (b?.generic) b = b.base;
    return b;
  }

/** The class's OWN field initializers as fieldSet statements (declaration
   * order) — a base constructor's prologue, a derived constructor's
   * super()-return continuation. */
  /** The declared instance fields that exist when the initializer of `upTo` runs: every base's and the ones declared
   * before it (`fieldOrder` lists the parameter properties too). Error's own `name` / `message` slots are no field rows and private fields list nowhere. */
  function declaredFieldsBefore(info: ClassInfo, upTo: ClassInfo["fieldOrder"][number]): number {
    const counts = (f: ClassInfo["fieldOrder"][number]): boolean => !f.redeclared && !f.resetsToUndefined && !f.emitterSlot && f.name !== "name" && f.name !== "message" && !f.name.startsWith("#");
    let n = info.fieldOrder.slice(0, info.fieldOrder.indexOf(upTo)).filter(counts).length;
    for (let c = info.base; c !== null && c !== undefined; c = c.base) n += c.fieldOrder.filter(counts).length;
    return n;
  }

  export function fieldInitStmts(L: Lowerer, info: ClassInfo, thisLocal: IrLocal): IrStmt[] {
    const out: IrStmt[] = [];
    const thisType: IrType = { kind: "object", className: info.def.name };
    // Node creates every declared field at construction, in DECLARATION order, before any
    // initializer or body write (a subclass: right after super() returns). The note order is that
    // order, whatever order the constructor writes them in (fieldOrder is write-ordered).
    if (info.decl !== null && isJsSourceFile(info.decl.getSourceFile())) {
      for (const m of info.decl.members) {
        if (!ts.isPropertyDeclaration(m) || !ts.isIdentifier(m.name)) continue;
        if (m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) continue;
        out.push({
          kind: "ordNote",
          obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc: locOf(m) },
          className: info.def.name,
          field: m.name.text,
          loc: locOf(m),
        });
      }
    }
    for (const f of info.fieldOrder) {
      // A BARE redeclare of an inherited undefined-armed slot: Node's
      // [[Define]] of the own property to undefined, at this member's
      // position among the initializers. No source expression exists, so
      // the write is built here (the static-field `tag?: string` shape
      // verbatim) and blamed on the declaration.
      if (f.resetsToUndefined) {
        const loc = locOf(f.resetsToUndefined.decl);
        // A checked-dynamic slot (a prototype-class field typed dyn) holds the dyn undefined itself.
        if (f.type.kind === "dyn") {
          out.push({
            kind: "fieldSet",
            obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
            className: info.def.name,
            field: f.name,
            value: dynUndefinedExpr(loc),
            loc,
          });
          continue;
        }
        const undefTag = f.type.kind === "union" ? L.armTag(f.type.unionId, UNDEFINED_T) : -1;
        // The collection admitted the redeclare only with an undefined arm
        // in the INHERITED slot's type, so the tag is there to be taken.
        if (f.type.kind !== "union" || undefTag < 0) {
          throw new Error(`lowerer bug: reset of '${f.name}' onto a slot with no undefined arm`);
        }
        out.push({
          kind: "fieldSet",
          obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
          className: info.def.name,
          field: f.name,
          value: {
            kind: "unionWrap",
            unionId: f.type.unionId,
            tag: undefTag,
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: f.type,
            loc,
          },
          loc,
        });
        continue;
      }
      if (f.emitterSlot) {
        const loc = info.def.loc;
        out.push({
          kind: "fieldSet",
          obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
          className: info.def.name,
          field: f.name,
          value: { kind: "libCall", fn: "emitter.new", args: [], type: { kind: "object", className: RUNTIME_EMITTER_CLASS }, loc },
          loc,
        });
        if (mixinListenersReadThis(L) && L.dynConvertible(thisType)) {
          out.push(emitterOwnerStmt({ kind: "varRef", localId: thisLocal.id, type: thisType, loc }, info.def.name, loc));
        }
        continue;
      }
      // An own-shadow flag starts false by the zero of its slot; its initializer would note the
      // flag in the instance order at construction, before any key the program wrote.
      if (!f.initializer || f.name.startsWith("#__sc_own$")) continue;
      L.stats.statementsTotal++;
      L.bumpFileStat(locOf(f.initializer).file, "total");
      const dropMark = (L.diagSink ?? L.diags).length;
      try {
        const value = L.lowerExprExpecting(f.initializer, f.type);
        out.push({
          kind: "fieldSet",
          obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc: locOf(f.initializer) },
          className: info.def.name,
          field: f.name,
          value,
          ...(f.name === "name" || f.name === "message" ? { declaredAt: declaredFieldsBefore(info, f) } : {}),
          loc: locOf(f.initializer),
        });
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        L.noteDroppedStatement(locOf(f.initializer), (L.diagSink ?? L.diags).slice(dropMark));
        L.stats.statementsFailed++;
        L.bumpFileStat(locOf(f.initializer).file, "failed");
      }
    }
    return out;
  }

/** PARAMETER-PROPERTY assignments (`this.x = x`, synthesized): run AFTER
   * the field initializers — Node's transform defines the fields at the
   * top of the class body (undefined until assigned) and injects the
   * assignments at the start of the constructor body, i.e. after super()
   * and after the (native) field initializers ran (probed: a field
   * initializer reading `this.x` sees undefined; the body sees the value).
   * Each assignment reads the parameter's BODY local (defaults already
   * applied by the declareParams prologue), whose type the collection made
   * the field's type — slot-exact by construction. */
  export function paramPropInitStmts(L: Lowerer, info: ClassInfo, thisLocal: IrLocal): IrStmt[] {
    const out: IrStmt[] = [];
    const thisType: IrType = { kind: "object", className: info.def.name };
    for (const pp of info.paramProps ?? []) {
      const loc = locOf(pp.param);
      const local = ts.isIdentifier(pp.param.name) ? L.resolveLocal(pp.param.name) : null;
      if (!local || !typeEquals(local.type, pp.type)) {
        // Defensive: collection derived the field type from the same
        // paramShape the ctor's declareParams bound — they cannot diverge.
        L.unsupported("SC1090", pp.param, "this parameter property form");
      }
      out.push({
        kind: "fieldSet",
        obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
        className: info.def.name,
        field: pp.name,
        value: { kind: "varRef", localId: local!.id, type: local!.type, loc },
        loc,
      });
    }
    return out;
  }

/** Node's two derived-constructor ReferenceError messages (V8 wording). */
  export const SUPER_TWICE_MSG = "Super constructor may only be called once";
  export const SUPER_BEFORE_THIS_MSG =
    "Must call super constructor in derived class before accessing 'this' or returning from derived constructor";

  /** Does this derived constructor call super() anywhere but as a top-level
   * statement of its body (a conditional arm, a nested block, an expression),
   * or whose body has a return (which can leave before the super): such a
   * constructor runs in SUPER-FLAG mode: a runtime bool records whether
   * super() has run, so every path gets Node's exact answer (one super per
   * path; a second call and a `this` read or return before it throw). A
   * constructor whose supers are all top-level and that has no return keeps
   * the static lowering. The
   * walk is iterative (an explicit stack) so it runs before the depth guard. */
  export function superIsNested(body: ts.Block): boolean {
    let total = 0;
    let returns = false;
    // A return leaves THIS constructor only when it is not inside a nested
    // function: the walk tracks whether it is under one.
    const stack: { node: ts.Node; nested: boolean }[] = [{ node: body, nested: false }];
    while (stack.length > 0) {
      const { node: n, nested } = stack.pop()!;
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.SuperKeyword) total++;
      if (ts.isReturnStatement(n) && !nested) returns = true;
      const inner = nested || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
      ts.forEachChild(n, (c) => {
        stack.push({ node: c, nested: inner });
      });
    }
    let top = 0;
    for (const stmt of body.statements) {
      if (
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression) &&
        stmt.expression.expression.kind === ts.SyntaxKind.SuperKeyword
      ) {
        top++;
      }
    }
    // A return can leave before the (top-level) super: the flag guards it.
    return total > top || returns;
  }

  /** `throw new ReferenceError(message)` as a statement. */
  function refErrorThrow(message: string, loc: SrcLoc): IrStmt {
    return {
      kind: "throw",
      value: {
        kind: "libCall",
        fn: "error.new",
        args: [{ kind: "strLit", value: message, type: STRING, loc }],
        type: { kind: "object", className: "%ReferenceError" },
        loc,
      },
      loc,
    };
  }

  /** Does a closure (arrow or function) inside this constructor body mention
   * `this`? Its `this` is a captured copy the super-flag guard does not reach,
   * so such a constructor is refused at compile time rather than reading a
   * half-built object. Iterative walk (runs before the depth guard). */
  export function closureMentionsThis(body: ts.Block): boolean {
    const stack: ts.Node[] = [body];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (
        ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)
      ) {
        const inner: ts.Node[] = [n];
        while (inner.length > 0) {
          const m = inner.pop()!;
          if (m.kind === ts.SyntaxKind.ThisKeyword) return true;
          ts.forEachChild(m, (c) => {
            inner.push(c);
          });
        }
        continue;
      }
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
    return false;
  }

  /** `if (cond) throw ReferenceError(message)`. */
  function refErrorIf(cond: IrExpr, message: string, loc: SrcLoc): IrStmt {
    return { kind: "if", cond, then: [refErrorThrow(message, loc)], else_: null, loc };
  }

  /** `if (!flag) throw ReferenceError(message)`: the guard every `this` read,
   * every bare return and the constructor's end run in SUPER-FLAG mode. */
  export function superNotRunGuard(flag: IrLocal, message: string, loc: SrcLoc): IrStmt {
    return refErrorIf(
      { kind: "unary", op: "!", operand: { kind: "varRef", localId: flag.id, type: BOOL, loc }, type: BOOL, loc },
      message,
      loc,
    );
  }

  /** One super() call in SUPER-FLAG mode, in Node's order: the arguments
   * evaluate into temporaries, THEN the already-bound check runs (a second
   * super() throws only after its arguments ran), then the base constructor
   * over the same `this`, the flag is set, and the field initializers and
   * parameter properties run (super returned). */
  export function nestedSuperStmts(L: Lowerer, info: ClassInfo,
    flag: IrLocal,
    thisLocal: IrLocal,
    superCall: ts.CallExpression,
    forward: IrExpr[] | undefined,
    loc: SrcLoc,
    node: ts.Node,): IrStmt[] {
    const base = superBaseOf(info)!;
    if (base.builtinStream) {
      L.unsupported(
        "SC1090",
        superCall,
        "super() into a stream base outside a top-level constructor statement",
      );
    }
    if (base.builtinEmitter && superCall.arguments.length > 0) {
      // @types/node admits super({ captureRejections }) — no lowering.
      L.unsupported("SC1090", superCall, "EventEmitter constructor options ('captureRejections')");
    }
    const args = forward !== undefined
      ? forward
      : base.builtinError
        ? [L.errorMessageArg(superCall.arguments, loc, node)]
        : base.builtinEmitter
          ? []
          : L.completeArgs(superCall.arguments, base.ctorParams, loc, node);
    const out: IrStmt[] = [];
    const temps: IrExpr[] = args.map((a, i) => {
      const local: IrLocal = {
        id: `superArg${i}.${L.ctx.locals.length}`,
        name: `superArg${i}`,
        type: a.type,
        mutable: false,
      };
      L.ctx.locals.push(local);
      out.push({ kind: "varDecl", localId: local.id, init: a, loc });
      return { kind: "varRef", localId: local.id, type: a.type, loc };
    });
    // A second super(): Node evaluates the arguments, constructs the base
    // (its side effects run), THEN the bind check throws. Field initializers
    // never run on that path.
    const tempRefs = (): IrExpr[] => temps.map((t) => ({ ...t }));
    out.push({
      kind: "if",
      cond: { kind: "varRef", localId: flag.id, type: BOOL, loc },
      then: [L.superCallStmt(info, thisLocal, tempRefs(), loc), refErrorThrow(SUPER_TWICE_MSG, loc)],
      else_: null,
      loc,
    });
    out.push(L.superCallStmt(info, thisLocal, tempRefs(), loc));
    out.push({ kind: "assign", localId: flag.id, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc });
    out.push(...L.fieldInitStmts(info, thisLocal));
    out.push(...paramPropInitStmts(L, info, thisLocal));
    return out;
  }

  /** A bare `return;` in SUPER-FLAG mode: the guard, then the return. A
   * return WITH a value is refused (an object return from a derived
   * constructor without super has its own rules, not lowered here). */
  export function superReturnStmt(L: Lowerer, stmt: ts.ReturnStatement, loc: SrcLoc): IrStmt {
    const sf = L.ctx.superFlag!;
    if (stmt.expression !== undefined) {
      L.unsupported(
        "SC1090",
        stmt,
        "return with a value in a derived constructor whose super() is not a top-level statement",
      );
    }
    return {
      kind: "block",
      body: [
        superNotRunGuard(sf.flag, SUPER_BEFORE_THIS_MSG, loc),
        { kind: "return", value: null, loc },
      ],
      loc,
    };
  }

  /** An expression-statement `super(...)` in SUPER-FLAG mode (any nesting):
   * the statement form of nestedSuperStmts, as a block. Null for every other
   * statement. Super calls in expression position stay refused (the check
   * needs a statement; seqExpr is straight-line only). */
  export function lowerSuperFlagStatement(L: Lowerer, stmt: ts.ExpressionStatement): IrStmt | null {
    const sf = L.ctx.superFlag;
    const info = L.currentClass;
    const e = stmt.expression;
    if (!sf || !info || !ts.isCallExpression(e) || e.expression.kind !== ts.SyntaxKind.SuperKeyword) return null;
    const loc = locOf(stmt);
    return {
      kind: "block",
      body: nestedSuperStmts(L, info, sf.flag, sf.thisLocal, e, undefined, loc, stmt),
      loc,
    };
  }

  /** A `this` read in SUPER-FLAG mode: the value while super() has run, else
   * Node's ReferenceError (a throw expression, kind 5 = ReferenceError). */
  export function superGuardedThis(L: Lowerer, ref: IrExpr & { kind: "varRef" }, loc: SrcLoc): IrExpr {
    const sf = L.ctx.superFlag!;
    return {
      kind: "ternary",
      cond: { kind: "varRef", localId: sf.flag.id, type: BOOL, loc },
      then: ref,
      else_: {
        // error.nodeThrow with kind SCR_ERR_REFERENCE (5): throws, never yields.
        kind: "libCall",
        fn: "error.nodeThrow",
        args: [
          { kind: "numLit", value: 5, type: F64, loc },
          { kind: "strLit", value: "", type: STRING, loc },
          { kind: "strLit", value: SUPER_BEFORE_THIS_MSG, type: STRING, loc },
        ],
        type: ref.type,
        loc,
      },
      type: ref.type,
      loc,
    };
  }

/** A derived constructor's body: statements lower as usual EXCEPT the
   * top-level `super(...)` statement, which becomes a direct call to the
   * base constructor over the same `this`, immediately followed by this
   * class's field initializers (JS runs them when super returns). tsc
   * guarantees a super call exists and runs before any this-use; the
   * supported form is a top-level expression statement — anywhere else
   * (conditionals, expression positions) is rejected, not misordered. */
  export function lowerDerivedCtorBody(L: Lowerer, info: ClassInfo, thisLocal: IrLocal,
    /** Mixin forwarding-constructor mode: `super(...args)` forwards these
     * pre-declared synthetic params directly (the spread never lowers —
     * the base's ABI is this constructor's ABI). */
    forward?: IrExpr[],): IrStmt[] {
    const out: IrStmt[] = [];
    let superSeen = false;
    for (const stmt of info.ctor!.body!.statements) {
      const superCall =
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression) &&
        stmt.expression.expression.kind === ts.SyntaxKind.SuperKeyword
          ? stmt.expression
          : null;
      if (!superCall) {
        out.push(...L.lowerStmts([stmt]));
        continue;
      }
      if (!L.suppressStats) {
        L.stats.statementsTotal++;
        L.bumpFileStat(locOf(stmt).file, "total");
      }
      const dropMark = (L.diagSink ?? L.diags).length;
      try {
        if (L.ctx.superFlag) {
          // SUPER-FLAG mode (superIsNested): the same invocation with the
          // runtime bool — a second super() throws, never a double construct.
          superSeen = true;
          out.push(...nestedSuperStmts(L, info, L.ctx.superFlag.flag, thisLocal, superCall, forward, locOf(stmt), stmt));
          continue;
        }
        if (superSeen) L.unsupported("SC1090", stmt, "multiple super() calls");
        superSeen = true;
        const base = superBaseOf(info)!;
        if (base.builtinEmitter && superCall.arguments.length > 0) {
          // @types/node admits super({ captureRejections }) — no lowering.
          L.unsupported("SC1090", superCall, "EventEmitter constructor options ('captureRejections')");
        }
        if (base.builtinStream) {
          // super(options?) into a runtime stream base: the stream spoke
          // parses the options and binds overridden underscore methods.
          out.push(...lowerStreamSuperCall(L, info, base, superCall.arguments, thisLocal, locOf(stmt), stmt));
          out.push(...L.fieldInitStmts(info, thisLocal));
          out.push(...paramPropInitStmts(L, info, thisLocal));
          continue;
        }
        const causeOpts = forward === undefined && base.builtinError
          ? errorOptionsCause(L, superCall.arguments, stmt)
          : null;
        const args = forward !== undefined
          ? forward
          : base.builtinError
            ? [L.errorMessageArg(superCall.arguments, locOf(stmt), stmt, true)]
            : base.builtinEmitter
              ? []
              : L.completeArgs(superCall.arguments, base.ctorParams, locOf(stmt), stmt);
        if (causeOpts !== null) out.push(...causeOpts.effects);
        out.push(L.superCallStmt(info, thisLocal, args, locOf(stmt)));
        if (causeOpts !== null && causeOpts.options !== null) {
          const sloc = locOf(stmt);
          const selfRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: { kind: "object", className: info.def.name }, loc: sloc };
          out.push({
            kind: "exprStmt",
            expr: { kind: "libCall", fn: causeOpts.options.fn, args: [L.upcastTo(selfRef, "%Error"), causeOpts.options.value], type: VOID, loc: sloc },
            loc: sloc,
          });
        } else if (causeOpts !== null && causeOpts.cause !== null) {
          const sloc = locOf(stmt);
          const selfRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: { kind: "object", className: info.def.name }, loc: sloc };
          out.push({
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "error.setCause",
              args: [L.upcastTo(selfRef, "%Error"), causeOpts.cause],
              type: VOID,
              loc: sloc,
            },
            loc: sloc,
          });
        }
        // super() returns → field initializers → parameter-property
        // assignments (Node's order, probed) → the rest of the body.
        out.push(...L.fieldInitStmts(info, thisLocal));
        out.push(...paramPropInitStmts(L, info, thisLocal));
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        L.noteDroppedStatement(locOf(stmt), (L.diagSink ?? L.diags).slice(dropMark));
        if (!L.suppressStats) {
          L.stats.statementsFailed++;
          L.bumpFileStat(locOf(stmt).file, "failed");
        }
      }
    }
    if (!superSeen && !L.ctx.superFlag) {
      // tsc guarantees the call exists somewhere; if it wasn't a top-level
      // statement the per-site rejection above already fired — this is the
      // constructor-level backstop so a half-initialized ctor never emits.
      L.pushDiag(
        unsupportedDiag(
          "SC1090",
          locOf(info.ctor!),
          "super() calls anywhere but as a top-level constructor statement",
        ),
      );
    }
    return out;
  }

/** `super(args)` → direct call of the base constructor with the SAME
   * `this` (upcast; retained by the varRef read — the callee owns and
   * releases its param per the universal convention). */
  export function superCallStmt(L: Lowerer, info: ClassInfo,
    thisLocal: IrLocal,
    args: IrExpr[],
    loc: SrcLoc,): IrStmt {
    const base = superBaseOf(info)!;
    const thisRef: IrExpr = {
      kind: "varRef",
      localId: thisLocal.id,
      type: { kind: "object", className: info.def.name },
      loc,
    };
    if (base.builtinError) {
      // super(message) into the runtime-provided Error constructor: stamps
      // name/message on the (already-allocated) object. Receiver + message
      // are BORROWED by the libCall — no ownership transfer, unlike the
      // call form below.
      return {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "error.ctor",
          args: [L.upcastTo(thisRef, base.def.name), ...args],
          type: VOID,
          loc,
        },
        loc,
      };
    }
    if (base.builtinEmitter) {
      // super() into the runtime-provided EventEmitter: the emitted
      // allocation already initialized the prefix (registry NULL, display
      // name stamped), so the call is a placeholder site. Receiver
      // borrowed, like error.ctor.
      return {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "emitter.ctor",
          args: [L.upcastTo(thisRef, base.def.name)],
          type: VOID,
          loc,
        },
        loc,
      };
    }
    if (base.builtinStream) {
      // The SYNTHESIZED constructor of a ctor-less stream subclass:
      // super() with default options (underscore methods still bind; a
      // construction passing options requires a declared constructor —
      // lowerNew fences that). Zero options ⇒ exactly one init stmt.
      return lowerStreamSuperCall(L, info, base, [], thisLocal, loc, info.decl ?? info.ctor!)[0]!;
    }
    L.noteEdge(`%${base.def.name}.constructor`);
    return {
      kind: "exprStmt",
      expr: {
        kind: "call",
        callee: `%${base.def.name}.constructor`,
        args: [L.upcastTo(thisRef, base.def.name), ...args],
        type: VOID,
        loc,
      },
      loc,
    };
  }

/** `super.method(args)`: the base chain's implementation, called
   * DIRECTLY over this method's own `this` (upcast to the declarer) —
   * super dispatch is static in JS too, never through the dynamic class. */
  export function lowerSuperMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr {
    const cls = L.currentClass;
    if (!cls?.base) {
      // tsc rejects super outside derived-class bodies first; defensive.
      L.unsupported("SC1090", access, "'super' outside a derived class");
    }
    // An emit-override SPECIALIZATION body's forward — `super.emit(event,
    // ...args)` — carries no literal event name; the specialization's own
    // context answers it (matched before any lookup: neither identifier
    // resolves through the ordinary lowering).
    const forward = emitSpecSuperForward(L, call, access);
    if (forward) return forward;
    const found = L.findMethodOn(cls.base, access.name.text);
    if (!found) {
      // `super.m(...)` of a GENERIC method: super dispatch is static in JS
      // too, so the base chain's declaration answers unconditionally — the
      // ordinary instantiation route over this method's own `this`.
      const gfound = findGenericMethodOn(L, cls.base, access.name.text);
      if (gfound) {
        const thisL = L.resolveThis();
        if (!thisL) L.unsupported("SC1080", access);
        // An IMPLICIT-any method instantiates over the call's ARGUMENT
        // types — there is no resolved generic signature to read type
        // arguments off. The same split lowerClassGenericMethodCall makes.
        // In a DETACHED variant `this` is the raw dyn receiver: `super.m` reaches the base method's own detached
        // variant with it (JS dispatches `super` statically and hands the base the same `this`, instance or not).
        const rawThis = detachedThisClassOf(thisL) !== undefined && gfound.info.implicitParams !== undefined;
        const instance = rawThis
          ? implicitDetachedInstance(L, call, gfound.info)
          : gfound.info.implicitParams
            ? implicitCallInstance(L, call, gfound.info)
            : genericCallInstance(L, call, gfound.info);
        const loc = locOf(call);
        const thisRef: IrExpr = { kind: "varRef", localId: thisL.id, type: thisL.type, loc };
        const args = L.completeArgs(call.arguments, instance.params, loc, call);
        if (rawThis) {
          return L.markSuperCall({ kind: "call", callee: instance.name, args: [thisRef, ...args], type: instance.returnType, loc });
        }
        return L.markSuperCall({
          kind: "call",
          callee: instance.name,
          args: [L.upcastTo(thisRef, gfound.declarer.def.name), ...args],
          type: instance.returnType,
          loc,
        });
      }
      // The runtime-provided emitter surface through `super` —
      // `super.emit('x', v)`, `super.on(...)`: Node's prototype-chain rule
      // is STATIC dispatch above the lexical class, which the emitter
      // spoke lowers with this method's own `this` as the receiver (an
      // emit override at-or-below `cls` never answers; the nearest one
      // strictly above does).
      if (EMITTER_API_MEMBERS.has(access.name.text) && emitterRooted(L, cls.base)) {
        const viaEmitter = lowerEmitterSuperCall(L, call, access, cls);
        if (viaEmitter) return viaEmitter;
      }
      L.unsupported("SC1090", access, `'super.${access.name.text}' (no base class declares it)`);
    }
    // tsc rejects super-access of abstract members (TS2513); defensive —
    // no function exists behind an abstract declaration.
    if (found.sig.abstract === true) {
      L.unsupported("SC1090", access, `'super.${access.name.text}' of an abstract method`);
    }
    const thisLocal = L.resolveThis();
    if (!thisLocal) L.unsupported("SC1080", access);
    L.noteEdge(`%${found.declarer.def.name}.${access.name.text}`);
    const loc = locOf(call);
    const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
    const args = L.completeArgs(call.arguments, found.sig.params, loc, call);
    if (detachedThisClassOf(thisLocal) !== undefined) {
      const variant = detachedMethodVariant(L, found.declarer, access.name.text);
      if (variant !== null) {
        return L.markSuperCall({ kind: "call", callee: variant, args: [thisRef, ...args], type: found.sig.ret, loc });
      }
    }
    // A base method with no detached variant takes an instance: a detached method's raw receiver is checked into one
    // (it is one whenever the method is run on an object of the class).
    const self: IrExpr = detachedThisClassOf(thisLocal) !== undefined
      ? { kind: "dynCheck", value: thisRef, type: { kind: "object", className: found.declarer.def.name }, loc }
      : L.upcastTo(thisRef, found.declarer.def.name);
    return L.markSuperCall({
      kind: "call",
      callee: `%${found.declarer.def.name}.${access.name.text}`,
      args: [self, ...args],
      type: found.sig.ret,
      loc,
    });
  }

/** The `this` reference for super accessor reads/writes, with the shared
   * validity checks (derived-class body, resolvable this). */
  export function superThisRef(L: Lowerer, access: ts.PropertyAccessExpression): { thisRef: IrExpr; base: ClassInfo } {
    const cls = L.currentClass;
    if (!cls?.base) {
      L.unsupported("SC1090", access, "'super' outside a derived class");
    }
    const thisLocal = L.resolveThis();
    if (!thisLocal) L.unsupported("SC1080", access);
    const loc = locOf(access);
    return {
      thisRef: { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc },
      base: cls.base,
    };
  }

/** `super.x` read: a DIRECT call of the base chain's getter over this
   * method's own `this` (upcast to the declarer) — like super.method(),
   * never through the vtable. */
  export function lowerSuperAccessorRead(L: Lowerer, access: ts.PropertyAccessExpression): IrExpr {
    const { thisRef, base } = L.superThisRef(access);
    const name = access.name.text;
    const found = L.findMethodOn(base, `get:${name}`);
    if (!found) {
      L.unsupported(
        "SC1090",
        access,
        L.findMethodOn(base, name)
          ? `bound method references through 'super' (call 'super.${name}(...)' directly)`
          : `'super.${name}' (only base-class methods and getter properties are readable through 'super')`,
      );
    }
    // tsc rejects super-access of abstract members (TS2513); defensive.
    if (found.sig.abstract === true) {
      L.unsupported("SC1090", access, `'super.${name}' of an abstract accessor`);
    }
    L.noteEdge(`%${found.declarer.def.name}.get:${name}`);
    return {
      kind: "call",
      callee: `%${found.declarer.def.name}.get:${name}`,
      args: [L.upcastTo(thisRef, found.declarer.def.name)],
      type: found.sig.ret,
      loc: locOf(access),
    };
  }

/** `super.x = v`: a DIRECT call of the base chain's setter (same
   * static-dispatch rule as every super member access). */
  export function lowerSuperAccessorWrite(L: Lowerer, access: ts.PropertyAccessExpression,
    rhs: ts.Expression,
    loc: SrcLoc,): IrStmt {
    const { thisRef, base } = L.superThisRef(access);
    const name = access.name.text;
    const found = L.findMethodOn(base, `set:${name}`);
    if (!found) {
      L.unsupported(
        "SC1090",
        access,
        `assignment to 'super.${name}' (no base class declares a setter for it)`,
      );
    }
    // tsc rejects super-access of abstract members (TS2513); defensive.
    if (found.sig.abstract === true) {
      L.unsupported("SC1090", access, `assignment to 'super.${name}' of an abstract accessor`);
    }
    L.noteEdge(`%${found.declarer.def.name}.set:${name}`);
    const value = L.lowerExprExpecting(rhs, found.sig.params[0]!.type);
    return {
      kind: "exprStmt",
      expr: {
        kind: "call",
        callee: `%${found.declarer.def.name}.set:${name}`,
        args: [L.upcastTo(thisRef, found.declarer.def.name), value],
        type: VOID,
        loc,
      },
      loc,
    };
  }

/** True when `info`'s EFFECTIVE constructor — its own, or the one
   * inherited through ctor-less bases — is a builtin error class's. Such
   * classes construct with the error message rule, and their synthesized
   * constructors forward one plain string to error.ctor. */
  export function inheritsBuiltinErrorCtor(L: Lowerer, info: ClassInfo): boolean {
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinError) return true;
      if (c.ctor) return false;
    }
    return false;
  }

/** The EventEmitter twin: a ctor-less chain into the emitter base
   * inherits `new C()` — zero arguments (the options bag fences). */
  export function inheritsBuiltinEmitterCtor(L: Lowerer, info: ClassInfo): boolean {
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinStream) return false; // the stream story owns the chain
      if (c.builtinEmitter) return true;
      if (c.ctor) return false;
    }
    return false;
  }

/** The stream twin: a ctor-less chain into a runtime stream base
   * inherits `new C()` — zero arguments (the synthesized constructor runs
   * super() with default options; passing options through an inherited
   * constructor would need the literal at the new-site to plumb, so it
   * asks for a declared constructor instead). */
  export function inheritsBuiltinStreamCtor(L: Lowerer, info: ClassInfo): boolean {
    for (let c: ClassInfo | null = info; c; c = c.base) {
      if (c.builtinStream) return true;
      if (c.ctor) return false;
    }
    return false;
  }

/** `new C(args)` for a class declared in the program (imports resolve
   * through aliases, so cross-module classes construct too). */
  /** The single message argument of a builtin Error construction or
   * super() call: "" when omitted or explicitly undefined (Node's message
   * property default), the string otherwise. The lib signature's second
   * parameter (options/cause) has no lowering. */
  export function errorMessageArg(L: Lowerer, args: readonly ts.Expression[], loc: SrcLoc, blame: ts.Node, optionsHandled = false): IrExpr {
    if (args.length > 1 && !optionsHandled) {
      L.unsupported("SC1090", args[1] ?? blame, "Error constructor options ('cause')");
    }
    // No message argument (or an explicit undefined): the constructor installs no own `message`, which the runtime reads
    // off a NULL string (error.msgDyn answers NULL for the dyn undefined).
    const noMessage: IrExpr = { kind: "libCall", fn: "error.noMessage", args: [], type: STRING, loc };
    if (args.length === 0) return noMessage;
    const value = L.lowerExpr(args[0]!);
    if (value.type.kind === "string") return value;
    // An untyped message (a JS file's implicit-any parameter): the
    // runtime does ToString, "" for undefined.
    if (value.type.kind === "dyn") return { kind: "libCall", fn: "error.msgDyn", args: [value], type: STRING, loc };
    if (value.kind === "unitLit" && value.unit === "undefined") return noMessage;
    // The constructor's message is ToString(argument) unless the argument is
    // undefined (no message at all, which reads ""): null is "null", a number
    // or boolean its JS spelling, and an UNTYPED value (the usual
    // `constructor(msg) { super(msg) }` of a JS class) whatever its own
    // ToString says, objects included.
    if (value.kind === "unitLit" && value.unit === "null") {
      return { kind: "strLit", value: "null", type: STRING, loc };
    }
    if (value.type.kind === "f64" || value.type.kind === "bool") {
      return { kind: "toString", operand: value, type: STRING, loc };
    }
    L.unsupported(
      "SC1090",
      args[0]!,
      `Error messages of type '${L.fmt(value.type)}' (the message must be a string)`,
    );
  }

/** The options bag of `new Error(message, { cause })` / `Error(message, {
   * cause })` / `super(message, { cause })`: the own `cause` property. Only
   * an object LITERAL options argument lowers (its members are all
   * statically known, so `'cause' in options` is a compile-time fact);
   * every other form keeps the named fence. The other members of the
   * literal still evaluate, in order, for their effects. Returns the
   * effect statements and the dyn cause value, or null when the options
   * carry no cause. */
  export function errorOptionsCause(
    L: Lowerer,
    args: readonly ts.Expression[],
    blame: ts.Node,
  ): { effects: IrStmt[]; cause: IrExpr | null; options: { value: IrExpr; fn: "error.installOptions" | "error.installRequiredCause" } | null } | null {
    if (args.length < 2) return null;
    if (args.length > 2) L.unsupported("SC1090", args[2]!, "Error constructor with more than two arguments");
    let opts: ts.Expression = args[1]!;
    while (ts.isParenthesizedExpression(opts) || ts.isAsExpression(opts) || ts.isSatisfiesExpression(opts)) opts = opts.expression;
    if (ts.isIdentifier(opts) && opts.text === "undefined") return { effects: [], cause: null, options: null };
    if (!ts.isObjectLiteralExpression(opts)) {
      // Any other options value (a variable, a parameter, a call, a
      // record-typed or dyn value): its runtime [[HasProperty]] / [[Get]]
      // decide the cause (scr_error_install_options). The value is boxed
      // to the dyn tree once, here, and installed after the construction.
      const v = L.lowerExpr(args[1]!);
      if (v.kind === "unitLit" && (v.unit === "undefined" || v.unit === "null")) return { effects: [], cause: null, options: null };
      // Which installer is EXACT depends on what the value can tell at run time.
      // A dyn value is a complete tree: its own presence test decides
      // (error.installOptions). A static record that REQUIRES `cause` has the
      // member present whatever the box holds (error.installRequiredCause).
      // Anything else -- an optional `cause?` (an undefined-armed slot reads
      // absent, so `cause: undefined` cannot be told from no cause) or no
      // `cause` member at all (the record drops keys it does not declare) --
      // has no exact answer here, and is refused as before.
      const isDyn = v.type.kind === "dyn";
      const causeSym = isDyn ? undefined : L.checker.getPropertyOfType(L.typeOf(args[1]!), "cause");
      const requiredCause = causeSym !== undefined && (causeSym.flags & ts.SymbolFlags.Optional) === 0;
      if (!isDyn && !requiredCause) {
        L.unsupported("SC1090", args[1] ?? blame, "Error constructor options ('cause') other than an object literal");
      }
      const boxed = L.coerceToExpected(v, DYN);
      const h = L.declareHiddenLocal("%errOpts", DYN);
      return {
        effects: [{ kind: "varDecl", localId: h.id, init: boxed, loc: locOf(args[1]!) }],
        cause: null,
        options: {
          value: { kind: "varRef", localId: h.id, type: DYN, loc: locOf(args[1]!) },
          fn: requiredCause ? "error.installRequiredCause" : "error.installOptions",
        },
      };
    }
    const effects: IrStmt[] = [];
    let cause: IrExpr | null = null;
    let causeHolder: IrLocal | null = null;
    for (const p of opts.properties) {
      let key: string | undefined;
      if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
        key = p.name.text;
      } else {
        L.unsupported("SC1090", p, "Error constructor options with spread, computed or accessor members");
      }
      const init: ts.Expression = ts.isPropertyAssignment(p) ? p.initializer : (p as ts.ShorthandPropertyAssignment).name as ts.Expression;
      const loc = locOf(p);
      if (key === "cause") {
        // Evaluated now, in source order; a later duplicate replaces it.
        const v = L.lowerExprExpecting(init, DYN);
        const h = L.declareHiddenLocal("%errCause", DYN);
        effects.push({ kind: "varDecl", localId: h.id, init: v, loc });
        causeHolder = h;
      } else {
        const v = L.lowerExpr(init);
        if (v.kind !== "numLit" && v.kind !== "strLit" && v.kind !== "boolLit") effects.push({ kind: "exprStmt", expr: v, loc });
      }
    }
    if (causeHolder !== null) cause = { kind: "varRef", localId: causeHolder.id, type: DYN, loc: locOf(opts) };
    return { effects, cause, options: null };
  }

/** `new Error(...)`/`Error(...)` result with its options' own `cause`
   * stored (the `%props` expando bag, the same slot `err.fatal = true`
   * uses): the construction binds to a hidden local, the cause is stored
   * through error.propSet, and the local is the value. */
  export function errorWithCause(
    L: Lowerer,
    made: IrExpr,
    args: readonly ts.Expression[],
    blame: ts.Node,
  ): IrExpr {
    const c = errorOptionsCause(L, args, blame);
    if (c === null) return made;
    const loc = made.loc;
    if (c.cause === null && c.options === null) {
      return c.effects.length === 0 ? made : { kind: "seqExpr", stmts: c.effects, result: made, type: made.type, loc };
    }
    if (c.options !== null) {
      // A non-literal options value: the install reads it at run time.
      const h = L.declareHiddenLocal("%errNew", made.type);
      const ref: IrExpr = { kind: "varRef", localId: h.id, type: made.type, loc };
      const stmts: IrStmt[] = [
        ...c.effects,
        { kind: "varDecl", localId: h.id, init: made, loc },
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: c.options.fn, args: [L.upcastTo(ref, "%Error"), c.options.value], type: VOID, loc },
          loc,
        },
      ];
      return { kind: "seqExpr", stmts, result: ref, type: made.type, loc };
    }
    // Node evaluates the message before the options; both are lowered
    // already, the construction itself runs after the options' effects.
    // (Here c.options is null, so the literal path always carries a cause.)
    const cause: IrExpr = c.cause!;
    const h = L.declareHiddenLocal("%errNew", made.type);
    const ref: IrExpr = { kind: "varRef", localId: h.id, type: made.type, loc };
    const stmts: IrStmt[] = [
      ...c.effects,
      { kind: "varDecl", localId: h.id, init: made, loc },
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "error.setCause",
          args: [L.upcastTo(ref, "%Error"), cause],
          type: VOID,
          loc,
        },
        loc,
      },
    ];
    return { kind: "seqExpr", stmts, result: ref, type: made.type, loc };
  }

/** `new C(...)` of a registered PROGRAM class — the shared tail of the
 * identifier and namespace-qualified construction forms. */
/** `new Box(1)` / `new Box<string>("s")` — construction of a GENERIC
 * class resolves to the INSTANTIATION the expression's checker type names
 * (inference and explicit type arguments both land there; defaults apply).
 * The identity function for ordinary classes. */
function genericNewTarget(L: Lowerer, expr: ts.NewExpression, info: ClassInfo): ClassInfo {
  if (!info.generic) return info;
  const t = L.typeOf(expr);
  // `new Foo<string, unknown>(x)` constructs the monomorph, never an erased view (lower-erasedview.ts).
  const mapped = withoutErasedViews(() => L.mapTypeOf(t));
  const instInfo = mapped?.kind === "object" ? L.classes.get(mapped.className) : undefined;
  // Unmappable type arguments (or a poisoned instantiation): the site
  // reports the type it cannot compile — the instantiation's own
  // diagnostic (context-tagged) already told the deeper story.
  if (!instInfo || instInfo.generic) L.badType(expr, t);
  return instInfo;
}

/** A class whose DEFINITION provably throws — its decoration, or an
 * `extends` clause naming an ambient class nothing defines — has no
 * reachable VALUE form: the binding never initializes (the %init
 * ReferenceError unwinds first), so `new`, the class as a value, and
 * `extends` all fence — reaching one in compiled code would require
 * executing past the throw.
 *
 * This is a refusal standing on PROVABLY DEAD code, and that is
 * deliberate: the alternative is lowering those uses to the same
 * undefRead trap shape (trapBindings' stance for `declare const` chains),
 * which is sound but would change what shipped for the decorator case.
 * The distance it costs is measurable and stated: a program that
 * constructs the class after declaring it stops being a WRONG answer and
 * becomes a build refusal, not a MATCH. */
export function fenceDecorationThrows(L: Lowerer, info: ClassInfo, blame: ts.Node): void {
  if (info.decorationThrows === undefined) return;
  L.unsupported(
    "SC1090",
    blame,
    `using the class '${info.def.jsName || info.def.name}' whose ${info.decorationThrows.via} provably throws ('${info.decorationThrows.name}' is an ambient name nothing defines — the class statement crashes before the binding exists, so nothing below it ever runs)`,
  );
}

/** A ctor-less chain into a runtime stream or EventEmitter base inherits that base's constructor, whose
 * arguments are Node's options bag: there is no lowering for them, and the ctor-less ABI has no parameter to
 * drop them into, so a construction naming arguments is fenced (the same story whether the class is named or
 * reached through a class value). */
function fenceInheritedBuiltinCtorArgs(L: Lowerer, info: ClassInfo, expr: ts.NewExpression): void {
  if (inheritsBuiltinStreamCtor(L, info) && (expr.arguments ?? []).length > 0) {
    L.noLowering(
      `new ${info.def.name.replace(/^%/, "")} with arguments through an inherited stream constructor`,
      expr.arguments![0]!,
      "declare a constructor that passes an inline options object to super(...)",
    );
  }
  if (L.inheritsBuiltinEmitterCtor(info) && (expr.arguments ?? []).length > 0) {
    L.unsupported("SC1090", expr.arguments![0]!, "EventEmitter constructor options ('captureRejections')");
  }
}

function lowerProgramClassNew(L: Lowerer, expr: ts.NewExpression, info0: ClassInfo, loc: SrcLoc): IrExpr {
  const info = genericNewTarget(L, expr, info0);
  fenceDecorationThrows(L, info, expr);
  L.noteEdge(`%${info.def.name}.constructor`);
  // A ctor-less chain into an EventEmitter base inherits `new C()` —
  // zero arguments (the options bag fences, like the super() form).
  // Stream subclasses come first: their chain roots at the emitter
  // too, but the message should name the stream story.
  fenceInheritedBuiltinCtorArgs(L, info, expr);
  // A ctor-less chain into a builtin error base inherits `new
  // C(message?)` — completed by the error rule (one plain string),
  // not the general ABI completion.
  const inheritsErr = L.inheritsBuiltinErrorCtor(info);
  const args = inheritsErr
    ? [L.errorMessageArg(expr.arguments ?? [], loc, expr, true)]
    : L.completeArgs(expr.arguments ?? [], info.ctorParams, loc, expr);
  // A capturing lifted class: the captured bindings' CURRENT values ride as
  // the hidden trailing arguments (read at this site, where they are in scope).
  if (info.captures !== undefined) {
    for (const c of info.captures) {
      args.push(L.lowerCapturedValue(c.sym, c.type, expr));
    }
  }
  const made: IrExpr = {
    kind: "new",
    className: info.def.name,
    args,
    type: { kind: "object", className: info.def.name },
    loc,
  };
  // `new Y(m, { cause })` of a constructor-less Error subclass: the options
  // are the inherited constructor's, stored like the builtin spelling's.
  return inheritsErr && (expr.arguments?.length ?? 0) > 1 ? errorWithCause(L, made, expr.arguments!, expr) : made;
}

/** An expression whose SPELLING cannot have an effect — a name, `this`, a
 * keyword or numeric/string literal, or a dotted path over those. Used to
 * decide whether a dropped operand still has to be evaluated. */
function effectFreeSpelling(e: ts.Expression): boolean {
  let n: ts.Expression = e;
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  if (ts.isPropertyAccessExpression(n) && !n.questionDotToken) return effectFreeSpelling(n.expression);
  return (
    ts.isIdentifier(n) ||
    ts.isStringLiteral(n) ||
    ts.isNumericLiteral(n) ||
    n.kind === ts.SyntaxKind.ThisKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword
  );
}

/** A construct-position expression that names a BOUND function, resolved
 * to what JS's [[Construct]] actually runs: the innermost bind TARGET, the
 * bound arguments it prepends, and the bound receivers it IGNORES (kept so
 * their effects still happen where the bind expression sat).
 *
 * Two spellings resolve. The DIRECT one — `new (f.bind(o, a))(b)` — owns
 * its bind expression, so the receiver has not been evaluated yet and
 * comes back in `thisArgs`. The INDIRECT one — `var B = f.bind(o); new
 * B(x)` — reaches through a never-reassigned binding whose declaration
 * already ran the bind, so nothing re-evaluates; it is admitted only with
 * NO bound arguments, because those were evaluated at the declaration and
 * re-lowering them here would run their effects a second time, in the
 * wrong order. Rebinding chains fold (the first bind's target wins,
 * arguments concatenate outward), exactly as JS composes them. */
function boundFnOriginOf(
  L: Lowerer,
  node: ts.Expression,
): { target: ts.Expression; boundArgs: readonly ts.Expression[]; thisArgs: readonly ts.Expression[] } | null {
  let e: ts.Expression = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === "bind" &&
    !e.expression.questionDotToken &&
    e.arguments.length >= 1 &&
    !e.arguments.some((a) => ts.isSpreadElement(a)) &&
    L.checker.getCallSignatures(L.typeOf(e.expression.expression)).length > 0
  ) {
    const inner = boundFnOriginOf(L, e.expression.expression);
    return {
      target: inner ? inner.target : e.expression.expression,
      boundArgs: [...(inner?.boundArgs ?? []), ...e.arguments.slice(1)],
      thisArgs: [...(inner?.thisArgs ?? []), e.arguments[0]!],
    };
  }
  if (ts.isIdentifier(e)) {
    const sym = L.resolveValueSymbol(e) ?? undefined;
    const decls = sym ? L.checker.declarationsOf(sym) : [];
    const decl = decls.length === 1 ? decls[0]! : undefined;
    if (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      decl.initializer !== undefined &&
      sym !== undefined &&
      bindingNeverReassigned(L, sym, decl)
    ) {
      const inner = boundFnOriginOf(L, decl.initializer);
      // Only the argument-free bind: the declaration already evaluated
      // everything this form would otherwise re-run.
      if (inner && inner.boundArgs.length === 0) {
        return { target: inner.target, boundArgs: [], thisArgs: [] };
      }
    }
  }
  return null;
}

/** A `new Promise<T>(executor)` whose executor RESOLVES WITH A PROMISE:
 * re-bind its resolve parameter to the SETTLE-OR-VALUE union `Promise<T> | T`
 * (paramIrOverrides) and answer that union, or null to leave the executor
 * exactly as it lowers today.
 *
 * WHY the parameter and not the argument. The executor's resolve is typed
 * `(value: T) => void` here, by the ambient override (scriptc-overrides
 * .d.ts) that replaces the lib's `T | PromiseLike<T>` — so the promise
 * possibility is gone before the call is lowered. (The lib spelling would
 * now map: PromiseLike<T> is the promise slot, and the union is the very
 * settle-or-value shape this function goes on to build. The override still
 * stands: it makes the ORDINARY `resolve(plainValue)` a plain value rather
 * than a union every promise construction pays for.) Nothing at the
 * call site can put it back: the resolve closure is the only thing that
 * holds the promise being settled, so adoption has to live in the closure's
 * own type. The settle-or-value union is the one shape a runtime tag can
 * tell apart (types.ts, settleOrValueArms), and `await` already consumes it.
 *
 * WHY only executors that need it. Re-binding every resolve would put a
 * union wrap in front of every `resolve(value)` in every program. The scan
 * below asks whether some call of the resolve parameter passes a value whose
 * IR type actually carries a promise; nothing else is touched, so a program
 * that resolves with plain values emits the same bytes it did before.
 *
 * The scan is deliberately narrow: an INLINE arrow/function executor whose
 * first parameter is a plain unannotated identifier. A resolve that escapes
 * as a value (`arr.push(resolve)`) or an executor written as a named
 * function VALUE keeps today's behaviour — including today's fences. */
function executorResolveAdoptionUnion(
  L: Lowerer,
  execNode: ts.Expression,
  inner: IrType,
): (IrType & { kind: "union" }) | null {
  // Promise<void> resolve takes no argument, and a promise PAYLOAD that is
  // itself a promise has no tag that separates the two.
  if (inner.kind === "void" || inner.kind === "promise") return null;
  let fn: ts.Expression = execNode;
  while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  const p0 = fn.parameters[0];
  if (
    p0 === undefined ||
    !ts.isIdentifier(p0.name) ||
    p0.type !== undefined ||
    p0.questionToken !== undefined ||
    p0.dotDotDotToken !== undefined ||
    p0.initializer !== undefined
  ) {
    return null;
  }
  const resolveSym = L.checker.getSymbolAtLocation(p0.name);
  if (resolveSym === undefined) return null;
  const promiseArm: IrType = { kind: "promise", inner };
  const payloadArms =
    inner.kind === "union" ? (L.unions.get(inner.unionId)?.arms ?? []) : [inner];
  if (payloadArms.length === 0) return null;
  if (payloadArms.some((a) => a.kind === "promise")) return null;
  // Does any call of the resolve parameter pass a value that CARRIES a
  // promise? The question is asked of the CHECKER type, never of the mapped
  // one. mapType INTERNS — record shapes and unions are minted on first
  // sight and emitted in creation order — so mapping an argument here, ahead
  // of the ordinary lowering, renumbers shapes in every program that merely
  // CONSTRUCTS a promise. (Measured twice: `u1186` -> `u1188` from a
  // speculative union intern, then `r2301` -> `r2302` from a speculative
  // mapType. zapo's whole emitted C moved, semantically unchanged both
  // times.) A Promise/PromiseLike reference, alone or as a union arm, is the
  // only thing this needs to know, and the checker answers it for free.
  const isPromiseRef = (t: ts.Type): boolean => {
    if (!t.isTypeReference()) return false;
    const n = t.getTarget().getSymbol()?.name;
    return n === "Promise" || n === "PromiseLike";
  };
  const carriesPromise = (t: ts.Type): boolean =>
    isPromiseRef(t) || (t.isUnionType() && ts.constituentTypes(t).some(isPromiseRef));
  let wanted = false;
  const walk = (n: ts.Node): void => {
    if (wanted) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.arguments.length === 1) {
      if (
        L.checker.getSymbolAtLocation(n.expression) === resolveSym &&
        carriesPromise(L.typeOf(n.arguments[0]!))
      ) {
        wanted = true;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(fn.body);
  // INTERNING IS THE LAST STEP, on purpose. UnionRegistry.intern MINTS an id
  // for an arm list it has not seen, and union ids are emitted in creation
  // order — interning speculatively, before the scan has said the union is
  // wanted, renumbers every union declared after it in every program that
  // merely CONSTRUCTS a promise. (Measured: zapo's emitted C moved by
  // nothing but `u1186` -> `u1188`.) Deciding first keeps the promise this
  // block makes — a program that does not resolve with a promise emits the
  // same bytes it did before.
  if (!wanted) return null;
  // Sorted before interning: mapType sorts and UnionRegistry keys on the arm
  // list AS GIVEN, so an unsorted intern would mint a SECOND id for a union
  // that already exists and typeEquals (which compares ids) would then
  // reject it everywhere.
  const arms = [promiseArm, ...payloadArms].sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
  const sov: IrType & { kind: "union" } = { kind: "union", unionId: L.unions.intern(arms) };
  // The parameter IS the resolve closure, so the override is its SIGNATURE
  // with the widened value type — `(Promise<T> | T) => void`.
  L.paramIrOverrides.set(p0, { kind: "func", params: [sov], ret: VOID });
  return sov;
}

/** `new Proxy(target, handler)`: a checked-dynamic PROXY value (dyn.proxyNew).
 * Both arguments cross as dyn values; an object/array literal is built as a
 * dyn object/array in place, so the target keeps its identity (a static
 * record or array binding would be COPIED across and the proxy would write
 * the copy). Trap functions box as dyn functions and are called with the
 * handler as `this`. Null when the call has another shape (falls to the
 * standard fence). */
export function lowerProxyNew(
  L: Lowerer, expr: ts.NewExpression | ts.CallExpression, loc: SrcLoc,
  fn: "dyn.proxyNew" | "dyn.proxyRevocable" = "dyn.proxyNew",
): IrExpr | null {
  const args = expr.arguments ?? [];
  if (args.length !== 2 || args.some(ts.isSpreadElement)) return null;
  const toDyn = (n0: ts.Expression, what: string): IrExpr => {
    let n = n0;
    while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isTypeAssertion(n)) n = n.expression;
    const lit = ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n);
    // The trap functions of a handler literal (and any function literal
    // member of a target) are called by the run time: their untyped
    // parameters bind as checked-dynamic values.
    const undo: ts.Node[] = [];
    if (ts.isObjectLiteralExpression(n)) {
      // The library's contextual type (ProxyHandler<T>) is not the builder
      // here: the run time reads the literal key by key.
      L.dynObjectLiterals.add(n);
      // A trap returns to the run time: its result crosses as a dyn value,
      // and a literal it returns builds dyn (the library's return type,
      // ArrayLike<string | symbol> / PropertyDescriptor, is not the builder).
      for (const prop of n.properties) {
        const fnNode = ts.isMethodDeclaration(prop) ? prop
          : ts.isPropertyAssignment(prop) && (ts.isFunctionExpression(prop.initializer) || ts.isArrowFunction(prop.initializer))
            ? prop.initializer : null;
        if (fnNode === null || fnNode.body === undefined) continue;
        L.dynReturnFnNodes.add(fnNode);
        const walkRet = (b: ts.Node): void => {
          ts.forEachChild(b, (c) => {
            if (ts.isFunctionLike(c)) return;
            if (ts.isReturnStatement(c) && c.expression !== undefined) {
              let r: ts.Expression = c.expression;
              while (ts.isParenthesizedExpression(r) || ts.isAsExpression(r)) r = r.expression;
              if (ts.isObjectLiteralExpression(r)) L.dynObjectLiterals.add(r);
              else if (ts.isArrayLiteralExpression(r)) L.dynArrayLiterals.add(r);
            }
            walkRet(c);
          });
        };
        if (ts.isBlock(fnNode.body)) walkRet(fnNode.body);
        else {
          let r: ts.Expression = fnNode.body;
          while (ts.isParenthesizedExpression(r) || ts.isAsExpression(r)) r = r.expression;
          if (ts.isObjectLiteralExpression(r)) L.dynObjectLiterals.add(r);
          else if (ts.isArrayLiteralExpression(r)) L.dynArrayLiterals.add(r);
        }
      }
      for (const prop of n.properties) {
        if (ts.isMethodDeclaration(prop)) undo.push(...L.dynParamsOf(prop, true));
        else if (ts.isPropertyAssignment(prop)) undo.push(...L.dynParamsOf(prop.initializer, true));
      }
    }
    let raw: IrExpr;
    L.dynThisInLiterals++;
    try {
      raw = lit ? L.lowerExprExpecting(n, DYN) : L.lowerExpr(n);
    } finally {
      L.dynThisInLiterals--;
      for (const u of undo) {
        L.chainNarrowedType.delete(u);
        if (ts.isParameter(u)) L.paramIrOverrides.delete(u);
      }
    }
    if (raw.type.kind === "dyn") return raw;
    // A scalar crosses so the runtime can throw V8's TypeError for it.
    if (raw.kind === "unitLit" || raw.type.kind === "f64" || raw.type.kind === "string" || raw.type.kind === "bool") {
      return { kind: "dynFrom", value: raw, type: DYN, loc };
    }
    if (raw.type.kind === "object") {
      L.unsupported(
        "SC1090",
        n,
        `a Proxy ${what} that is a class instance (a compiled method takes its instance as a typed struct pointer and cannot be handed the proxy as \`this\`, so the traps would not see the accesses the method makes) — proxy a plain object, or wrap the instance's operations in a handler`,
      );
    }
    if (
      raw.type.kind === "array" || raw.type.kind === "record" ||
      raw.type.kind === "func" || raw.type.kind === "map" || raw.type.kind === "set"
    ) {
      if (raw.type.kind === "record" || raw.type.kind === "array") {
        L.unsupported(
          "SC1090",
          n,
          `a Proxy ${what} that is a statically-typed ${raw.type.kind} value (the crossing into the checked-dynamic tree copies it, so the proxy and the original would diverge) — write the ${what} as a literal inside new Proxy(...), or hold it as an untyped value`,
        );
      }
      if (L.dynConvertible(raw.type) || (raw.type.kind === "func" && canBoxFuncIntoDyn(raw.type, (id) => L.shapes.get(id), (id) => L.unions.get(id)))) {
        return { kind: "dynFrom", value: raw, type: DYN, loc };
      }
    }
    L.noLowering(`new Proxy over a '${L.fmt(raw.type)}' ${what}`, n, "objects, arrays, class instances and functions are the lowered proxy targets and handlers");
  };
  const target = toDyn(args[0]!, "target");
  const handler = toDyn(args[1]!, "handler");
  return {
    kind: "libCall",
    fn,
    args: [target, handler, { kind: "boolLit", value: inStrictCode(expr), type: BOOL, loc }],
    type: DYN,
    loc,
  };
}

/** `new URL(input[, base])` — the WHATWG URL construction, shared by the
 * global spelling and the node:url spellings (`new url.URL(...)`, a
 * `{ URL }` require/import binding): node's `url.URL` IS the global
 * constructor. */
function lowerUrlNew(L: Lowerer, expr: ts.NewExpression, loc: SrcLoc, symbol: ts.Symbol | undefined | null): IrExpr {
    const args = expr.arguments ?? [];
    if (args.length !== 1 && args.length !== 2) {
      L.noLowering(
        `new URL with ${args.length} argument${args.length === 1 ? "" : "s"}`,
        expr,
        "one absolute-URL string, or an input plus a base, are the supported forms",
        symbol ?? undefined,
      );
    }
    const input = L.lowerExprExpecting(args[0]!, STRING);
    if (args.length === 1) {
      return { kind: "libCall", fn: "url.new", args: [input], type: URL_T, loc };
    }
    // new URL(input, base) -- WHATWG relative resolution, in the
    // runtime, against a PARSED base (scr_url_new_rel). A string base
    // is that same call with the base parsed first, which is also
    // Node's order: an unparsable base throws "Invalid URL" before the
    // input is looked at.
    //
    // `string | URL` picks the arm at run time. A base that admits undefined or
    // anything else keeps fencing. Naming the type is what tells the reader
    // which arm to narrow.
    const baseNode = args[1]!;
    const baseTy = L.mapTypeOf(L.typeOf(baseNode));
    const arms = baseTy?.kind === "union" ? L.unions.get(baseTy.unionId)?.arms : undefined;
    if (baseTy?.kind === "union" && arms?.length === 2 && arms.some((a) => a.kind === "url") && arms.some((a) => a.kind === "string")) {
      const value = L.lowerExprExpecting(baseNode, baseTy);
      const tmp = L.declareHiddenLocal("%urlBase", baseTy);
      const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: baseTy, loc };
      const tag = arms.findIndex((a) => a.kind === "url");
      const parsed: IrExpr = {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: tmp.id, init: value, loc }],
        result: {
          kind: "ternary",
          cond: { kind: "unionIsTag", unionId: baseTy.unionId, tag, negated: false, value: ref, type: BOOL, loc },
          then: { kind: "unionNarrow", unionId: baseTy.unionId, tag, value: ref, type: URL_T, loc },
          else_: { kind: "libCall", fn: "url.new", args: [{ kind: "unionNarrow", unionId: baseTy.unionId, tag: 1 - tag, value: ref, type: STRING, loc }], type: URL_T, loc },
          type: URL_T,
          loc,
        },
        type: URL_T,
        loc,
      };
      return { kind: "libCall", fn: "url.newRel", args: [input, parsed], type: URL_T, loc };
    }
    if (baseTy?.kind !== "url" && baseTy?.kind !== "string") {
      L.noLowering(
        `new URL with a '${L.checker.typeToString(L.typeOf(baseNode))}' base`,
        baseNode,
        "a URL value, one absolute-URL string or a 'string | URL' is the lowered base -- narrow an optional base first",
        symbol ?? undefined,
      );
    }
    const base: IrExpr =
      baseTy.kind === "url"
        ? L.lowerExprExpecting(baseNode, URL_T)
        : {
            kind: "libCall",
            fn: "url.new",
            args: [L.lowerExprExpecting(baseNode, STRING)],
            type: URL_T,
            loc,
          };
    return { kind: "libCall", fn: "url.newRel", args: [input, base], type: URL_T, loc };
}

/** `new DatabaseSync(path)` (and `new StatementSync()`, which throws as
 * Node's does): the callee is one of node:sqlite's dyn class values, so this
 * is an ordinary dynamic construction. */
function lowerNodeSqliteNew(L: Lowerer, expr: ts.NewExpression, loc: SrcLoc): IrExpr | null {
    const sym = L.typeOf(expr.expression).getSymbol();
    if (sym === undefined || !L.checker.declarationsOf(sym).some((d) => L.isStdlibFile(d.getSourceFile()) && isNodeSqliteDeclaration(d))) return null;
    const callee = L.lowerExprExpecting(expr.expression, DYN);
    const spreads: { at: number; what: string | null }[] = [];
    const argNodes = expr.arguments ?? ([] as unknown as ts.NodeArray<ts.Expression>);
    const args = argNodes.map((a, i) => {
      if (!ts.isSpreadElement(a)) return L.lowerExprExpecting(a, DYN);
      spreads.push({ at: i, what: i === argNodes.length - 1 ? a.expression.getText() : null });
      return L.lowerExprExpecting(a.expression, DYN);
    });
    const pack: IrExpr = { kind: "dynArrLit", elems: args, ...(spreads.length > 0 ? { spreads } : {}), type: DYN, loc };
    const what: IrExpr = { kind: "strLit", value: constructedText(expr.expression), type: STRING, loc };
    return { kind: "libCall", fn: "dyn.construct", args: [callee, pack, what], type: DYN, loc };
}

/** `new Blob(parts, options)` / `new File(parts, name, options)`: the runtime's Blob and File classes are function objects of the
 * checked-dynamic tree (scr_buffer_val.c), so the construction is an ordinary dynamic one. */
function lowerBlobNew(L: Lowerer, expr: ts.NewExpression, loc: SrcLoc): IrExpr | null {
  const callee = expr.expression;
  if (!ts.isIdentifier(callee) || (callee.text !== "Blob" && callee.text !== "File") || !L.isStdlibGlobal(callee, callee.text)) return null;
  const argNodes = expr.arguments ?? ([] as unknown as ts.NodeArray<ts.Expression>);
  if (argNodes.some((a) => ts.isSpreadElement(a))) return null;
  const pack: IrExpr = { kind: "dynArrLit", elems: argNodes.map((a) => L.lowerExprExpecting(a, DYN)), type: DYN, loc };
  const what: IrExpr = { kind: "strLit", value: callee.text, type: STRING, loc };
  return { kind: "libCall", fn: "dyn.construct", args: [bufferValueOf(callee.text === "Blob" ? 12 : 13, loc), pack, what], type: DYN, loc };
}

const nodeSqlitePrograms = new WeakMap<ts.Program, boolean>();

function programNamesNodeSqlite(L: Lowerer): boolean {
  let named = nodeSqlitePrograms.get(L.program);
  if (named === undefined) {
    named = L.program.getSourceFiles().some((sf) => !sf.isDeclarationFile && /["'`]node:sqlite["'`]/.test(sf.text));
    nodeSqlitePrograms.set(L.program, named);
  }
  return named;
}

/** `made` with the runtime told that it is a construction, for the one
 * native constructor that must know (node:sqlite's DatabaseSync). */
function constructingNodeSqlite(L: Lowerer, made: IrExpr, loc: SrcLoc): IrExpr {
    const mark = (on: number): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "nodeSqlite.constructing", args: [{ kind: "numLit", value: on, type: F64, loc }], type: VOID, loc },
      loc,
    });
    const h = L.declareHiddenLocal("%sqliteNew", made.type);
    const ref: IrExpr = { kind: "varRef", localId: h.id, type: made.type, loc };
    return { kind: "seqExpr", stmts: [mark(1), { kind: "varDecl", localId: h.id, init: made, loc }, mark(0)], result: ref, type: made.type, loc };
}

export function lowerNew(L: Lowerer, expr: ts.NewExpression): IrExpr {
    const loc = locOf(expr);
    /* better-sqlite3's `new Database(path, options?)` — the ONE npm
     * package the static lane serves itself. AHEAD of the npm fence
     * below, which is what it exists to answer: with
     * @types/better-sqlite3 installed the callee IS a package-declared
     * value, and the generic requires-dynamic diagnostic would win. */
    if (!L.dynamic) {
      // `new wrtc.RTCPeerConnection(...)`, claimed by its RESULT TYPE
      // exactly as the sqlite row below is, so it runs before the
      // "constructing values other than classes declared in the
      // program" refusal at the end of this function.
      const blob = lowerBlobNew(L, expr, loc);
      if (blob !== null) return blob;
      const nodeSqlite = lowerNodeSqliteNew(L, expr, loc);
      if (nodeSqlite !== null) return nodeSqlite;
      const rtc = lowerWrtcNew(L, expr);
      if (rtc !== null) return rtc;
      const sqlite = lowerSqliteNew(L, expr);
      if (sqlite !== null) return sqlite;
      const dnsResolver = lowerDnsResolverNew(L, expr, loc);
      if (dnsResolver !== null) return dnsResolver;
    }
    // `new X(...)` where X is a member Node's own resolution of the required
    // module does not define (`const { X } = require('pkg')` with the pkg's
    // require-condition entry lacking X): Node evaluates the arguments and
    // throws "X is not a constructor" (lower-require-absent.ts).
    {
      const absent = lowerAbsentRequireNew(L, expr, loc);
      if (absent !== null) return absent;
    }
    // `new X(...)` where X is a package-declared class, in a static build:
    // the per-package requires-dynamic diagnostic (the constructor runs in
    // the embedded engine). Under --dynamic, X is jsval-typed and lowers
    // to the construct op below.
    if (!L.dynamic) {
      const pkg = ts.isIdentifier(expr.expression)
        ? L.npmPackageOfSymbol(L.resolveValueSymbol(expr.expression) ?? undefined)
        : null;
      if (pkg) {
        L.pushDiag(requiresDynamicPackageDiag(pkg, loc));
        throw new PoisonError();
      }
    }
    // Island construction: a jsval-typed callee (a package-declared class,
    // or any 'any'-typed constructor value) runs JS_CallConstructor —
    // `new Command()` is the npm entry point. Arguments marshal in; the
    // instance stays an island handle.
    if (L.isIslandExpr(expr.expression)) {
      const callee = L.lowerExpr(expr.expression);
      const args = (expr.arguments ?? []).map((a) => L.jsvalIn(L.lowerExpr(a), a));
      return { kind: "jsOp", op: "construct", args: [callee, ...args], type: JSVAL, loc };
    }
    // `new Missing(...)` where `Missing` is a top-level ambient
    // `declare class` NOTHING defines. Node erases the declaration, so
    // the CALLEE reference throws ReferenceError before a single
    // argument evaluates — undefRead reproduces that exactly, and the
    // `declare const Missing: { new (...): ... }` spelling of the same
    // declaration has always lowered this way. Without this arm the
    // class collected like a program class and construction answered a
    // calloc'd instance (every field 0 / "" / false, the constructor
    // arguments dropped as surplus) — a silent wrong answer where Node
    // throws. Placed after the npm and island arms so a package-declared
    // class keeps its own diagnostic.
    if (ts.isIdentifier(expr.expression) && ambientUndefinedClassSymbolOf(L, expr.expression) !== null) {
      const t = ambientUndefReadType(L, expr) ?? F64;
      return nsUndefRead(L, expr.expression.text, expr, t);
    }
    // `new events.EventEmitter()` — the namespace-member (and CJS
    // `require('events').EventEmitter`) construction form: the property's
    // symbol resolves to the same ambient class as the named import.
    // `new FastBuffer(...)` where FastBuffer = Buffer[Symbol.species].
    if (isBufferSpeciesCtor(L, expr.expression)) return lowerFastBufferNew(L, expr, loc);
    // `new net.Socket()` through a namespace/require binding, the inline
    // require, or a named import: one constructor (lower-server.ts).
    if (isNetSocketCtor(L, expr.expression)) return lowerNetSocketNew(L, expr, loc);
    if (isNetBlockListCtor(L, expr.expression)) return lowerNetBlockListNew(L, expr, loc);
    // `new url.URL(...)` through the node:url namespace: the same
    // construction as the global (lowerUrlNew).
    if (ts.isPropertyAccessExpression(expr.expression)) {
      const bi = L.builtinMemberOf(expr.expression);
      if (bi !== null && bi.module === "url" && bi.member === "URL") {
        return lowerUrlNew(L, expr, loc, L.checker.getSymbolAtLocation(expr.expression.name) ?? null);
      }
    }
    if (ts.isPropertyAccessExpression(expr.expression) && ts.isIdentifier(expr.expression.name)) {
      const memberSym = L.checker.getSymbolAtLocation(expr.expression.name);
      const resolved =
        memberSym && memberSym.flags & ts.SymbolFlags.Alias
          ? L.checker.getAliasedSymbol(memberSym)
          : memberSym;
      const emitterInfo = L.builtinEmitterInfoOf(resolved);
      if (emitterInfo) {
        if ((expr.arguments ?? []).length > 0) {
          L.unsupported("SC1090", expr.arguments![0]!, "EventEmitter constructor options ('captureRejections')");
        }
        return {
          kind: "libCall",
          fn: "emitter.new",
          args: [],
          type: { kind: "object", className: RUNTIME_EMITTER_CLASS },
          loc,
        };
      }
      // `new stream.Readable({...})` — the namespace-member (and CJS
      // `require('stream').Readable`) construction form.
      const streamInfoNs = builtinStreamInfoOf(L, resolved);
      if (streamInfoNs) return lowerStreamNew(L, expr, streamInfoNs);
      // `new N.C(...)` / `new a.Point(...)` — construction through a
      // USER namespace qualifier (import= alias chains included): the
      // member resolves to the registered program class, guarded by the
      // namespace source-order fences (lower-namespaces.ts).
      if (!expr.expression.questionDotToken && nsMemberIdentOf(L, expr.expression)) {
        if (memberSym) fenceEarlyNsMemberRef(L, expr.expression, memberSym);
        // resolveValueSymbol (not the bare alias chase): the reference
        // must flush deferred collection diagnostics like any other.
        const classSym = L.resolveValueSymbol(expr.expression.name);
        const info = classSym ? L.classBySymbol.get(classSym) : undefined;
        // Qualified spellings of a rebindable decorated class (an import=
        // alias chain landing on it) cannot construct the declaration
        // directly — the decoration result decides. The bare-name path
        // routes through the class VALUE; the qualified one fences.
        if (info?.classDecorators?.valueGlobalId !== undefined) {
          L.unsupported(
            "SC1090",
            expr,
            "constructing a decorated class through a qualified name (a replacing decorator rebinds the class name — construct through the bare name)",
          );
        }
        if (info) return lowerProgramClassNew(L, expr, info, loc);
        // A function constructor the module exports (`exports.C = C`): the member
        // constructs as the constructor's registered class, the same class `new C(...)`
        // builds through its own require binding. Only a member the recognizer proves
        // usable answers here.
        const fnCtor = protoClassOfNamespaceMember(L, expr.expression);
        if (fnCtor && !(expr.arguments ?? []).some((a) => ts.isSpreadElement(a))) {
          L.noteEdge(`%${fnCtor.def.name}.constructor`);
          const args = L.completeArgs(expr.arguments ?? [], fnCtor.ctorParams, loc, expr);
          return {
            kind: "new",
            className: fnCtor.def.name,
            args,
            type: { kind: "object", className: fnCtor.def.name },
            loc,
          };
        }
        // A JavaScript namespace member no class answers (a constructor whose own body
        // returns a value) keeps JS's [[Construct]] semantics: it falls through to the
        // runtime construction arms below. TypeScript keeps the refusal.
        // A member whose VALUE is only known at run time (the import() namespace of a mapped package holds pg's `Pool`, a class minted per
        // evaluation by a factory) probes to the checked-dynamic kind: that is the construct-through-the-value arm below, not a refusal.
        if (!isJsSourceFile(expr.getSourceFile()) && probeLower(L, expr.expression)?.type.kind !== "dyn") {
          L.unsupported(
            "SC1090",
            expr,
            `constructing '${expr.expression.name.text}' (a namespace member with no class lowering)`,
          );
        }
      }
      // `new B.C()` where B is an AMBIENT namespace (fundule merges
      // included): Node evaluates the callee first and throws
      // ReferenceError before any argument runs — undefRead reproduces it
      // exactly.
      if (!expr.expression.questionDotToken) {
        const ambientRoot = ambientNsRootOf(L, expr.expression.expression);
        if (ambientRoot !== null) {
          const t = ambientUndefReadType(L, expr);
          if (t) return nsUndefRead(L, ambientRoot.text, expr, t);
        }
      }
      // `new rs.C(...)` where `rs` is a require binding of a PROGRAM module and
      // the member resolves, through the exporter's own table, to a class the
      // program declares: the construction names the class itself, exactly as
      // the bare name (or a destructured binding of the same member) does. It
      // must not go through the export's class VALUE below: a class whose
      // chain roots in a runtime-provided constructor (Error) has no class
      // value, though it constructs by name.
      if (!expr.expression.questionDotToken && L.cjsLocalModuleBindingOf(expr.expression.expression)) {
        const classSym = L.resolveValueSymbol(expr.expression.name);
        const info = classSym ? L.classBySymbol.get(classSym) : undefined;
        if (info && !info.generic && info.classDecorators?.valueGlobalId === undefined) {
          return lowerProgramClassNew(L, expr, info, loc);
        }
      }
      // Construction through a CJS export member tsgo types `any`
      // (expando members — `new module.exports.Sub()` / `new
      // exports.Sub()` in-file, `new C.Sub()` through the require
      // binding): the member IS its pre-registered export global —
      // construction dispatches through the class VALUE, the classval
      // path's newValue with the global as the callee. Resolution is the
      // member-export symbol's; the class collects on demand (a body
      // lowering ahead of the assignment statement).
      if (
        !expr.expression.questionDotToken &&
        ((isCjsJsFile(expr.getSourceFile()) &&
          (isModuleExportsAccess(expr.expression.expression) ||
            (ts.isIdentifier(expr.expression.expression) &&
              expr.expression.expression.text === "exports" &&
              !L.peekLocal(expr.expression.expression) &&
              !L.globalOf(expr.expression.expression)))) ||
          L.cjsLocalModuleBindingOf(expr.expression.expression))
      ) {
        // Candidate symbols for the export global: the member symbol as
        // spelled, its alias-chased resolution (resolveValueSymbol carries
        // the dep-module fallback tsgo needs at member-use sites), and the
        // in-file module-export symbol.
        const candidates = [
          memberSym,
          resolved,
          L.resolveValueSymbol(expr.expression.name) ?? undefined,
          L.cjsModuleExportSymbol(expr.getSourceFile(), expr.expression.name.text),
        ];
        const exportSym = candidates.find((s) => s !== undefined);
        const g = candidates
          .map((s) => (s ? L.globalsBySymbol.get(s) : undefined))
          .find((x) => x !== undefined);
        if (g && g.type.kind === "classval") {
          const info =
            L.classes.get(g.type.className) ??
            propertyAssignedClassInfoOf(L, exportSym) ??
            L.classes.get(g.type.className);
          if (info && !info.generic) {
            L.noteEdge(`%${info.def.name}.constructor`);
            const below = (c: ClassInfo): void => {
              for (const s of c.subclasses) {
                L.noteEdge(`%${s.def.name}.constructor`);
                below(s);
              }
            };
            below(info);
            const callee: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc };
            fenceInheritedBuiltinCtorArgs(L, info, expr);
            const args = L.completeArgs(expr.arguments ?? [], info.ctorParams, loc, expr);
            return {
              kind: "newValue",
              callee,
              args,
              type: { kind: "object", className: info.def.name },
              loc,
            };
          }
        }
      }
    }
    // `new http.Server([options][, handler])` — the constructor spelling
    // of http.createServer (Node's Server class IS the factory's
    // product); routed to lower-server ahead of the stdlib-ctor fences.
    {
      const httpServer = lowerHttpServerNew(L, expr);
      if (httpServer) return httpServer;
    }
    // `new http.Agent(opts?)` / `new https.Agent(opts?)` — the Agent
    // handle (lower-server): getName/destroy/counters through the dyn
    // handle ops, requests thread it via the agent option.
    {
      const agent = lowerHttpAgentNew(L, expr);
      if (agent) return agent;
    }
    if (ts.isIdentifier(expr.expression)) {
      // `import C = N.C; new C()` — the alias's own source-order guards
      // (a no-op for every non-import= binding).
      fenceEarlyAliasUse(L, expr.expression, expr);
      const symbol = L.resolveValueSymbol(expr.expression);
      // `new Error(msg?)` (and TypeError/RangeError/SyntaxError): the
      // runtime-provided classes construct through one libCall — the result
      // TYPE names which builtin, and the message completes to "" exactly
      // like Node's message property default.
      const errInfo = L.builtinErrorInfoOf(symbol);
      // `new DOMException(message?, nameOrOptions?)`: both arguments cross
      // as dyn values (absent → the dyn undefined), and the runtime owns
      // WebIDL's resolution — ToString of the message ("" for undefined),
      // name from a string / an options object's `name` member (with the
      // `cause` own-property record) / "Error" for absent, and the legacy
      // numeric code from the name table.
      if (errInfo && errInfo.def.name === "%DOMException") {
        const args = expr.arguments ?? [];
        if (args.length > 2) {
          L.noLowering(`new DOMException with ${args.length} arguments`, expr);
        }
        const toDynArg = (a: ts.Expression | undefined): IrExpr => {
          if (!a) return dynUndefinedExpr(loc);
          const v = L.lowerExpr(a);
          if (v.type.kind === "dyn") return v;
          if (v.kind === "unitLit" || (v.type.kind !== "jsval" && L.dynConvertible(v.type))) {
            return { kind: "dynFrom", value: v, type: DYN, loc };
          }
          L.noLowering(
            `new DOMException with a '${L.fmt(v.type)}' argument`,
            a,
            "message strings and string/options-object names lower (Node ToStrings other values — convert explicitly)",
          );
        };
        const msgArg = toDynArg(args[0]);
        const nameArg = toDynArg(args[1]);
        return {
          kind: "libCall",
          fn: "error.newDom",
          args: [msgArg, nameArg],
          type: { kind: "object", className: "%DOMException" },
          loc,
        };
      }
      if (errInfo && errInfo.def.name === "%AggregateError") {
        // AggregateError is made by the runtime (a failed connect chain); its constructor
        // takes an array of errors and is not lowered.
        L.noLowering("new AggregateError", expr);
      }
      if (errInfo) {
        const msg = L.errorMessageArg(expr.arguments ?? [], loc, expr, true);
        return errorWithCause(L, {
          kind: "libCall",
          fn: "error.new",
          args: [msg],
          type: { kind: "object", className: errInfo.def.name },
          loc,
        }, expr.arguments ?? [], expr);
      }
      // `new EventEmitter()`: the runtime-provided emitter constructs
      // through one libCall. Zero arguments — the options bag
      // (@types/node's captureRejections) has no lowering.
      const emitterInfo = L.builtinEmitterInfoOf(symbol);
      if (emitterInfo) {
        if ((expr.arguments ?? []).length > 0) {
          L.unsupported("SC1090", expr.arguments![0]!, "EventEmitter constructor options ('captureRejections')");
        }
        return {
          kind: "libCall",
          fn: "emitter.new",
          args: [],
          type: { kind: "object", className: RUNTIME_EMITTER_CLASS },
          loc,
        };
      }
      // `new Readable({...})` and the other stream classes: the options
      // object parses structurally in the stream spoke.
      const streamInfo = builtinStreamInfoOf(L, symbol);
      if (streamInfo) return lowerStreamNew(L, expr, streamInfo);
      // `new URL(input)`: the WHATWG URL class (stdlib/@types provenance —
      // a user's own `class URL` resolves through classBySymbol below).
      // One string argument; invalid input throws a catchable TypeError
      // ("Invalid URL"), like Node. The lib's base-argument form
      // typechecks and is fenced here.
      // `new RegExp(pattern, flags?)`: runtime construction over the same
      // libregexp engine the literals ride. The pattern compiles EAGERLY,
      // so bad input throws Node's catchable SyntaxError at construction.
      // String arguments only (Node also accepts a RegExp to copy — that
      // form keeps the fence).
      if (symbol && symbol.name === "RegExp" && L.isStdlibSymbol(symbol)) {
        const args = expr.arguments ?? [];
        if (args.length > 2) {
          L.noLowering(`new RegExp with ${args.length} arguments`, expr);
        }
        const strArg = (a: ts.Expression | undefined, what: string): IrExpr => {
          if (!a) return { kind: "strLit", value: "", type: STRING, loc };
          const v = L.lowerExpr(a);
          if (v.type.kind !== "string") {
            L.noLowering(
              `new RegExp with a '${L.fmt(v.type)}' ${what}`,
              a,
              "string arguments are the lowered form (a RegExp copy or ToString coercion has no lowering)",
            );
          }
          return v;
        };
        const pattern = strArg(args[0], "pattern");
        const flags = strArg(args[1], "flags argument");
        return { kind: "libCall", fn: "regex.new", args: [pattern, flags], type: { kind: "regex" }, loc };
      }
      // new AbortController() — the controller mints its one signal
      // (lower-abort.ts). Ahead of the stdlib-constructor chokepoint
      // below, which is where this used to report SC2020.
      if (symbol && symbol.name === "AbortController" && L.isStdlibSymbol(symbol)) {
        return lowerAbortControllerNew(L, expr, loc);
      }
      // new Event(type, init?) — Node's global Event (lower-event.ts).
      if (symbol && symbol.name === "Event" && L.isStdlibSymbol(symbol)) {
        return lowerEventNew(L, expr, loc);
      }
      // `new URL(...)` through the node:url binding (`const { URL } =
      // require('url')`, `import { URL } from 'node:url'`, `new url.URL`):
      // node's `url.URL` IS the global constructor, so the same
      // construction. The symbol resolves into @types/node's own class,
      // which is not the lib declaration isStdlibSymbol recognizes.
      const nodeUrlCtor = (() => {
        const callee = expr.expression;
        if (ts.isIdentifier(callee)) {
          const bi = L.builtinImportOf(callee);
          return bi !== null && bi.module === "url" && bi.member === "URL";
        }
        if (ts.isPropertyAccessExpression(callee)) {
          const bi = L.builtinMemberOf(callee);
          return bi !== null && bi.module === "url" && bi.member === "URL";
        }
        return false;
      })();
      if ((symbol && symbol.name === "URL" && L.isStdlibSymbol(symbol)) || nodeUrlCtor) {
        return lowerUrlNew(L, expr, loc, symbol);
      }
      // `new URLSearchParams(init?)`: the WHATWG list (stdlib provenance —
      // see lowerSearchParamsNew for the lowered init shapes).
      if (symbol && symbol.name === "URLSearchParams" && L.isStdlibSymbol(symbol)) {
        return lowerSearchParamsNew(L, expr, loc);
      }
      // `new Date(...)` NOT consumed by the composed toISOString/getTime
      // lowering (lowerDateCall claims those before the receiver lowers).
      // What is left MAKES A DATE VALUE, and there is one now: a
      // refcounted handle over ECMA-262's [[DateValue]] (scr_date.c).
      //
      //   new Date()      the live clock
      //   new Date(ms)    TimeClip of a number
      //   new Date(str)   the SAME bounded grammar the composed
      //                   new Date(str).getTime() form already parses, so
      //                   a value and a composed read cannot disagree
      //   new Date(other) the copy constructor, its time value re-clipped
      //
      // THE LOCAL-TIME FIELD FORM new Date(y, m, d, ...) KEEPS ITS FENCE,
      // and keeps it on a measurement rather than on caution: its
      // arguments are WALL CLOCK, so the answer needs the offset the host's
      // zone was at an instant the compiler cannot see. Sampling one
      // instant every ~9 days from 2000 to 2030 on a Windows host in
      // America/Sao_Paulo, the runtime's CRT localtime route disagreed with
      // Node on 259 of 1200 -- Windows' CRT applies the zone's CURRENT rule
      // to every instant, and this zone stopped observing DST in 2019.
      // (Win32's dynamic-DST route closes that to ZERO for every local year
      // the host registry's Dynamic DST table covers -- 2004 and later on
      // the measured host -- and leaves a bounded residual before it. That
      // is a separate change and it carries its own measurement.)
      if (symbol && symbol.name === "Date" && L.isStdlibSymbol(symbol)) {
        const dateArgs = expr.arguments ?? [];
        if (dateArgs.length === 0) {
          return {
            kind: "libCall", fn: "date.new",
            args: [{ kind: "libCall", fn: "date.now", args: [], type: F64, loc }],
            type: DATE_T, loc,
          };
        }
        if (dateArgs.length === 1) {
          const a = L.lowerExpr(dateArgs[0]!);
          if (a.type.kind === "f64") {
            return { kind: "libCall", fn: "date.new", args: [a], type: DATE_T, loc };
          }
          if (a.type.kind === "string") {
            return { kind: "libCall", fn: "date.newStr", args: [a], type: DATE_T, loc };
          }
          if (a.type.kind === "date") {
            return {
              kind: "libCall", fn: "date.new",
              args: [{ kind: "libCall", fn: "date.value", args: [a], type: F64, loc }],
              type: DATE_T, loc,
            };
          }
          // A checked-dynamic argument (`new Date(str)` over a decoder's
          // `any` result): the ToPrimitive ladder at run time -- number is
          // the time value, string parses, undefined is NaN, null is 0,
          // boolean is 1/0, and an object or array takes its ToString.
          if (a.type.kind === "dyn") {
            const key = "dateFromDyn";
            let name = L.arrHofHelpers.get(key);
            if (name === undefined) {
              name = `%date.fromDyn.${L.arrHofHelpers.size}`;
              L.arrHofHelpers.set(key, name);
              const dv = (): IrExpr => ({ kind: "varRef", localId: "v.0", type: DYN, loc });
              const test = (t: "number" | "string" | "undefined" | "null" | "boolean"): IrExpr => ({ kind: "dynTest", test: t, value: dv(), type: BOOL, loc });
              const ms = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
              const make = (arg: IrExpr): IrStmt => ({ kind: "return", value: { kind: "libCall", fn: "date.new", args: [arg], type: DATE_T, loc }, loc });
              L.liftedFns.push({
                name,
                params: [{ localId: "v.0", name: "v", type: DYN }],
                returnType: DATE_T,
                locals: [{ id: "v.0", name: "v", type: DYN, mutable: false }],
                body: [
                  { kind: "if", cond: test("number"), then: [make({ kind: "dynCheck", value: dv(), type: F64, loc })], else_: null, loc },
                  {
                    kind: "if", cond: test("string"),
                    then: [{ kind: "return", value: { kind: "libCall", fn: "date.newStr", args: [{ kind: "dynCheck", value: dv(), type: STRING, loc }], type: DATE_T, loc }, loc }],
                    else_: null, loc,
                  },
                  { kind: "if", cond: test("undefined"), then: [make(ms(NaN))], else_: null, loc },
                  { kind: "if", cond: test("null"), then: [make(ms(0))], else_: null, loc },
                  {
                    kind: "if", cond: test("boolean"),
                    then: [make({ kind: "ternary", cond: { kind: "dynCheck", value: dv(), type: BOOL, loc }, then: ms(1), else_: ms(0), type: F64, loc })],
                    else_: null, loc,
                  },
                  {
                    kind: "return",
                    value: {
                      kind: "libCall", fn: "date.newStr",
                      args: [{ kind: "libCall", fn: "dyn.toStringCoerce", args: [dv()], type: STRING, loc }],
                      type: DATE_T, loc,
                    },
                    loc,
                  },
                ],
                loc,
              });
            }
            return { kind: "call", callee: name, args: [a], type: DATE_T, loc };
          }
          L.noLowering(
            `new Date of '${L.fmt(a.type)}' values`,
            dateArgs[0]!,
            "the lowered constructors take a number of milliseconds, a date STRING, or another Date -- narrow a union first",
            symbol,
          );
        }
        // new Date(y, m[, d[, h[, mi[, s[, ms]]]]]): LOCAL wall time. The
        // inverse of LocalTime is scr_date_local_to_utc (per-instant offsets
        // from the same source as the getters, the spec's gap/overlap rule).
        if (dateArgs.length <= 7 && !dateArgs.some(ts.isSpreadElement)) {
          const parts: IrExpr[] = dateArgs.map((a) => lowerDateNumArg(L, a));
          const defaults = [0, 0, 1, 0, 0, 0, 0];
          while (parts.length < 7) {
            parts.push({ kind: "numLit", value: defaults[parts.length]!, type: F64, loc });
          }
          return { kind: "libCall", fn: "date.newParts", args: parts, type: DATE_T, loc };
        }
        L.noLowering(
          `new Date with ${dateArgs.length} arguments`,
          expr,
          "the field constructor takes at most seven numbers (year, month, day, hours, minutes, seconds, ms); a spread argument has no lowering",
          symbol,
        );
      }
      // `new StringDecoder(encoding?)` (node:string_decoder): the decoder
      // is a two-field record — the CANONICAL encoding name (aliases fold
      // at compile time, exactly what `.encoding` answers in Node) and
      // the packed-f64 pending state starting at 0 (nothing buffered).
      // The encoding must be a literal (Node's alias set); omitted means
      // utf8, Node's default.
      // `var X = require('string_decoder').StringDecoder; new X(...)`: a never-
      // reassigned binding whose initializer names a stdlib member constructs
      // the stdlib class (the same as spelling the member at the `new`).
      const decoderSym = stdlibAliasSymbolOf(L, symbol);
      if (decoderSym && decoderSym.name === "StringDecoder") {
        const args = expr.arguments ?? [];
        if (args.length > 1) {
          L.noLowering("new StringDecoder with 2 arguments", expr, undefined, symbol);
        }
        // A literal spelling folds at compile time; any other encoding (a run-time
        // string, e.g. `codec.enc`) is normalized at construction by the runtime
        // (strdec.encOf: Node's alias set, case-insensitive, ERR_UNKNOWN_ENCODING).
        const encArg = args[0];
        const encValue: IrExpr =
          encArg === undefined
            ? { kind: "strLit", value: "utf8", type: STRING, loc }
            : L.typeOf(encArg).isStringLiteralType()
              ? { kind: "strLit", value: bufEncoding(L, "new StringDecoder", encArg), type: STRING, loc }
              : { kind: "libCall", fn: "strdec.encOf", args: [L.lowerExprExpecting(encArg, DYN)], type: STRING, loc };
        const decT = L.mapTypeOf(L.typeOf(expr));
        if (decT?.kind !== "record") L.badType(expr, L.typeOf(expr));
        return {
          kind: "recordLit",
          fields: [
            { name: "encoding", value: encValue },
            { name: "%pending", value: { kind: "numLit", value: 0, type: F64, loc } },
          ],
          type: decT,
          loc,
        };
      }
      // Both text codecs are STATELESS once their constructor is fenced to
      // the default utf-8 form: an instance IS its constant `encoding`
      // (types.ts maps the types to string) and lowerBytesNew builds it.
      // Storing one at module scope and calling encode/decode off it later
      // is the shape real code uses.
      // `new Uint8Array(...)` / `new Uint32Array(...)` / `new
      // Float32Array(...)`: the typed-array constructors with a runtime
      // representation (stdlib provenance — see lowerBytesNew for the
      // lowered argument shapes; a user's own class with one of the names
      // resolves through classBySymbol below).
      const bytesNew = L.lowerBytesNew(expr, symbol);
      if (bytesNew) return bytesNew;
      const info =
        (symbol ? L.classBySymbol.get(symbol) ?? L.evalClassBySymbol.get(symbol) : undefined) ??
        // `const C = require('./x'); new C()` over `module.exports =
        // class {…}`: the binding aliases the expression's own symbol —
        // the declaration story, collected on demand.
        propertyAssignedClassInfoOf(L, symbol) ??
        // `const C = Impl as unknown as CCtor; new C()` — the published-
        // class-behind-an-interface shape (see castAliasedClassInfoOf).
        castAliasedClassInfoOf(L, symbol) ??
        undefined;
      // A rebindable decorated name constructs through its VALUE (the
      // classval-typed path below — newValue through the decoration
      // result's construct thunk), never the declaration directly.
      if (info && info.classDecorators?.valueGlobalId === undefined) {
        return lowerProgramClassNew(L, expr, info, loc);
      }
      // `new Map<K, V>()`: the lib Map constructor. The SEEDED forms: an
      // entries ARRAY LITERAL of PAIR LITERALS at the construction site
      // (`new Map([[k, v], ...])`) — each pair's key/value lower as
      // ordinary K/V-typed expressions and the backend set()s them in
      // order, so the tuple array never exists as a value — and a
      // `[K, V][]`-typed tuple-array VALUE (lowerMapSeedArrayNew: a
      // construct-and-set loop, pairs in array order, duplicates
      // overwrite). Other seeds — another Map, general iterables — keep
      // the fence: never silently an empty map. Unsupported key/value
      // types get their half named specifically instead of the component
      // fence (SC2009, which names Map slots at value positions elsewhere).
      // `new Array<T>()` and the ELEMENTS forms (`new Array('hi', 'bye')`,
      // any argument list that is not one lone number) ARE array literals
      // — the spec's ArrayCreate + element writes. The one-NUMBER form
      // allocates a HOLE array (reads answer undefined where the element
      // type says T) — no honest lowering exists unless the element type
      // admits undefined, so it fences by name.
      // `new Object()` — the spec's OrdinaryObjectCreate, exactly what the
      // `{}` literal builds (fresh reference identity, no own properties) —
      // lowers as the empty record. The ARGUMENT form is Object(x): it
      // returns its argument for objects and BOXES primitives — the wrapper
      // story with no lowering — so it keeps the constructor fence.
      if (
        symbol?.name === "Object" &&
        L.isStdlibSymbol(symbol) &&
        (expr.arguments ?? []).length === 0
      ) {
        return {
          kind: "recordLit",
          fields: [],
          type: { kind: "record", shapeId: L.shapes.intern([]) },
          loc,
        };
      }
      if (symbol?.name === "Array" && L.isStdlibSymbol(symbol)) {
        const args = expr.arguments ?? [];
        if (args.some(ts.isSpreadElement)) {
          L.noLowering("new Array with spread arguments", expr, "write the array literal: [...xs]");
        }
        // Where does this construction LIVE? A static array type — the
        // expression's own or the contextual annotation — takes the static
        // lowerings below. `new Array(...)` in a JavaScript source types
        // `any[]`, which has no static home; an `unknown[]` slot maps to
        // the checked-dynamic tree wholesale (mapType's dyn-element array
        // rule). Both build a dyn ARRAY here, exactly as the array LITERAL
        // already does at those same two slots (lower-exprs' JS
        // declaration fallback) — length/index/method uses then ride the
        // keyed-dyn paths that already carry them.
        const staticArr = ((): (IrType & { kind: "array" }) | null => {
          // An `any[]` expression maps to a DYN-element array (the item's
          // representation), which is not a TYPED slot: the declaration types
          // the elements instead, exactly as it did while `any[]` had no
          // static mapping. So a dyn-element expression type defers to the
          // contextual array (for `new Array(n).fill(v)` the declaration of the
          // fill call), and falls through to the fill inference otherwise.
          const exprArr = L.mapTypeOf(L.typeOf(expr));
          let t = exprArr?.kind === "array" && exprArr.elem.kind !== "dyn" ? exprArr : null;
          if (t?.kind !== "array") {
            const fillCall = wholeFillCallOf(expr);
            const ctx =
              (fillCall !== null ? L.checker.getContextualType(fillCall) : undefined) ??
              L.checker.getContextualType(expr);
            const ctxMapped = ctx ? L.mapTypeOf(ctx) : null;
            if (ctxMapped?.kind === "array") t = ctxMapped;
            else if (ctx !== undefined && ctx.isUnionType()) {
              // ...and the contextual type can arrive as a UNION that carries
              // the annotation without mapping AS a union. `number[] | null` is
              // one. So is the shape an `async` body produces: a `return` inside
              // one is contextualised through `Awaited<T>` and lands as
              // `number[] | PromiseLike<number[]>` -- the annotation DOES cross
              // the Promise, it just crosses as a union ARM. Without this walk
              // `staticArr` stays null and `badType` fires SC2011 on the `any[]`
              // the no-type-argument `new Array()` overload pins, while the
              // element type sat in one of the arms. This is the `new Map()`
              // contextual-union repair with its own container substituted.
              //
              // THE TEST ABOVE STAYS FIRST, and that ordering is load-bearing.
              // `mapTypeOf` COLLAPSES a union whose arms all map to the same IR
              // type -- `number[]`, `Array<number>` and `ReadonlyArray<number>`
              // all return the same array IR -- so `number[] |
              // ReadonlyArray<number>` already satisfied the whole-type test and
              // already lowered on the parent commit (MEASURED, all three
              // spellings). A draft that REPLACES the test with this walk finds
              // two mappable arms, declines, and turns that lowering into an
              // SC2011 refusal -- which is exactly what the first draft of the
              // Map repair did. Falling THROUGH keeps this edit a strict
              // superset of what was here.
              //
              // EXACTLY ONE arm may map, and that one is adopted. Two or more is
              // a CHOICE this code has no grounds to make: for `number[] |
              // string[]` either choice types every element one of two
              // incompatible ways and the wrong one is silent. So nothing is
              // adopted and the refusal below stands. Unlike the Map sibling --
              // where SC2009 fences the two-arm union upstream and the guard is
              // only a fence -- `number[] | string[]` reaches HERE on this tree
              // and refuses with SC2011, so this guard is LIVE and the test for
              // it discriminates. `number[] | number[][]` is the sharper one:
              // its two arms differ only in nesting depth, so taking either
              // would type the other's slots wrong with nothing to notice it.
              //
              // This branch runs ONLY when neither the expression type nor the
              // whole contextual type mapped to an array, a path already headed
              // for `badType`. Widening it can turn a REFUSAL into a lowering
              // and can never turn a lowering into a refusal.
              let armArr: (IrType & { kind: "array" }) | null = null;
              let arrayArmCount = 0;
              for (const arm of ts.constituentTypes(ctx)) {
                const armIr = L.mapTypeOf(arm);
                if (armIr?.kind === "array") {
                  arrayArmCount += 1;
                  armArr = armIr;
                }
              }
              // An env-gated count of how often this branch is REACHED, so a
              // blast-radius sweep can report the POWER of its null instead of
              // reporting "no regressions" over programs that never ran it.
              if (process.env["SCRIPTC_TRACE_ARRAY_UNION_ARM"] === "1") {
                // process.stderr.write, NOT console.error: the lowering
                // probes in this repo stub console.error while they lower,
                // so a trace on that channel reads ZERO precisely in the
                // programs that DO enter this branch. Measured: the first
                // build of this counter reported 0 of 1747 corpus programs
                // AND 0 for a hand-built repro that provably adopts an arm.
                // Same channel as the `[mapbox]` trace further down.
                process.stderr.write(
                  `[array-union-arm] arms=${String(arrayArmCount)} adopted=${String(arrayArmCount === 1)} file=${expr.getSourceFile().fileName}\n`,
                );
              }
              if (arrayArmCount === 1 && armArr !== null) t = armArr;
            }
          }
          return t?.kind === "array" ? t : null;
        })();
        // The dyn-element array an `any[]` expression maps to: the fallback
        // when no typed home (declaration or counting-loop writes) answers.
        const dynExprArr = ((): (IrType & { kind: "array" }) | null => {
          const x = L.mapTypeOf(L.typeOf(expr));
          return x?.kind === "array" && x.elem.kind === "dyn" ? x : null;
        })();
        // A contextual union with TWO OR MORE array arms (`number[] | string[]`)
        // is the ambiguous case the adoption walk above declines. The any[]
        // fallback must decline it too: the dyn-element array it would build
        // is an unknown[] the union cannot represent, and that surfaces as a
        // runtime throw instead of the build-time SC2011 refusal.
        const ambiguousArrayCtx = ((): boolean => {
          const c = L.checker.getContextualType(expr);
          if (c === undefined || !c.isUnionType()) return false;
          return ts.constituentTypes(c).filter((a) => L.mapTypeOf(a)?.kind === "array").length >= 2;
        })();
        const dynFallbackArr = ambiguousArrayCtx ? null : dynExprArr;
        if (
          staticArr === null &&
          (isJsSourceFile(expr.getSourceFile()) || L.mapTypeOf(L.typeOf(expr))?.kind === "dyn")
        ) {
          if (args.length === 1) {
            // The one-argument form is JS's fork: a NUMBER is a length
            // (holes), anything else is the array's single element
            // (`new Array('3')` is `['3']`). A statically numeric argument
            // decides it here; an implicit-any one does NOT, and guessing
            // either way would be a silent wrong answer at every call with
            // the other kind — so the runtime asks the value (dynArrNew's
            // dyn arm), which is what JS does.
            const argT = L.mapTypeOf(L.typeOf(args[0]!));
            const arg =
              argT?.kind === "f64"
                ? L.lowerExprExpecting(args[0]!, F64)
                : L.coerceToExpected(L.lowerExpr(args[0]!), DYN);
            if (arg.type.kind !== "f64" && arg.type.kind !== "dyn") {
              L.unsupported(
                "SC1101",
                args[0]!,
                `'${L.fmt(arg.type)}' as the argument of a dynamic (any[]) Array constructor`,
              );
            }
            return { kind: "dynArrNew", arg, type: DYN, loc };
          }
          // No arguments (the empty array) or the ELEMENTS form: every
          // argument is an element, so this IS the dyn array literal.
          const elems = args.map((a): IrExpr => {
            const v = L.coerceToExpected(L.lowerExpr(a), DYN);
            if (v.type.kind !== "dyn") {
              L.unsupported("SC1101", a, `holding '${L.fmt(v.type)}' values in a dynamic (any[]) array`);
            }
            return v;
          });
          return { kind: "dynArrLit", elems, type: DYN, loc };
        }
        if (args.length === 1 && L.mapTypeOf(L.typeOf(args[0]!))?.kind === "f64") {
          // `new Array(n)` allocates HOLES and is written to be filled by
          // index before anything reads it -- the same shape mapper-less
          // `Array.from({ length: n })` already lowers to (arrayNewLen).
          // Reuse it, and with it the ratified stance: a union element
          // with an undefined arm holds the interned undefined (JS-exact),
          // every other refcounted element holds an absent slot that TRAPS
          // if read before assignment (SEMANTICS.md 46) rather than
          // answering a value Node never would.
          const n = L.lowerExprExpecting(args[0]!, F64);
          // No static array type, but the checker DID spell an array — it
          // just spelled `any[]`, because `new Array(n)` is not one of the
          // initializers TS's evolving-array analysis follows. The
          // counting-loop proof below already knows every write this array
          // will ever receive; when they all name one type, that is the
          // element type (newArrayFillElemType). The declaration then
          // adopts the initializer's type through lowerVarDecl's existing
          // checkerAnyArray rule, so the writes and the uses see the same
          // array the value is.
          const inferred =
            staticArr === null && !isJsSourceFile(expr.getSourceFile()) && L.checkerAnyArray(expr)
              ? newArrayFillElemType(L, expr)
              : null;
          const arrT = staticArr ?? inferred ?? dynFallbackArr;
          if (arrT === null) L.badType(expr, L.typeOf(expr));
          const elem = arrT.elem;
          // `new Array(n).fill(v)` is a COMPOSED form: the whole-range
          // fill writes every slot before anything can read one, so a
          // union WITHOUT an undefined arm (`(T | null)[]`, the shape this
          // idiom is written for) needs no readable absent value. Only the
          // range-less fill qualifies — a start/end narrows the write and
          // would leave slots unwritten.
          // The whole-range fill proves every slot is written before any read,
          // so a SCALAR element (`const next: number[] = new Array(n).fill(0)`)
          // rides it too: its zero placeholder is overwritten before it can
          // be observed, and the validator admits scalars only on that proof.
          const filledWhole =
            (isRefCounted(elem) || elem.kind === "f64" || elem.kind === "bool") &&
            wholeFillCallOf(expr) !== null;
          // The prefix-fill proof is asked LAST on purpose: it is the only
          // disjunct whose instrument is meant to read "sites that would have
          // fenced without me", so it must not run for an element kind that
          // already carries an absent value.
          const absent =
            filledWhole || fullFillLoopFollows(expr) || ctorFieldFillProven(L, expr) ||
            elem.kind === "f64" || isRefCounted(elem) || // HOLES: the in-band marker (f64 payload, NULL for ref slots)
            prefixFillTruncateFollows(expr);
          if (!absent) {
            // Scalars have no absent value that isn't a LIE on read (0
            // where Node says undefined) -- the Array.from fence's wording.
            L.noLowering(
              `new Array(count) with '${L.fmt(elem)}' elements`,
              expr,
              "scalar slots would read 0/false/\"\" where Node reads undefined — " +
                "build and push, or use the elements form: new Array(a, b)",
            );
          }
          return { kind: "arrayNewLen", length: n, type: arrT, loc, checked: true };
        }
        // JS's `new Array()` types any[]; the contextual type carries the
        // annotation when one exists (the new Map() stance) — staticArr
        // consulted both, and the checked-dynamic build above already
        // answered the two slots that have no static home.
        if (staticArr === null && ambiguousArrayCtx) {
          L.pushDiag(requiresDynamicTypeDiag("any[]", locOf(expr)));
          throw new PoisonError();
        }
        const t = staticArr ?? dynFallbackArr;
        if (t === null) L.badType(expr, L.typeOf(expr));
        const elems = args.map((a) => L.lowerExprExpecting(a, t.elem));
        return { kind: "arrayLit", elems, type: t, loc };
      }
      // `new WeakMap()` / `new WeakSet()` in JAVASCRIPT sources: no weak
      // container exists in the value model, but harness code constructs
      // one unconditionally and touches it only on paths tests don't
      // reach — the value lowers as an opaque dyn object (identity only;
      // every reached METHOD use meets its own per-site fence → runtime
      // fence). TypeScript keeps the compile fence.
      //
      // This sits ABOVE the `Map || WeakMap` branch deliberately, and it
      // used to sit below it. Down there its WeakMap arm was unreachable:
      // the Map branch claims the symbol and never falls out of itself —
      // every path returns or calls unsupported/badType/noLowering, all of
      // which are typed `never` — and `new WeakMap()` types as
      // WeakMap<WeakKey, any>, so the Map branch's own all-`any` JS escape
      // misses on `targs[0] = WeakKey` and the walk ends at
      // `SC1090: Map keys of type 'WeakKey'`. Only WeakSet, which that
      // branch does not name, ever reached this code. Hoisting is the
      // smaller edit than teaching the Map branch a fourth condition, and
      // it leaves both fences exactly where they were: TypeScript sources
      // and any argument list still fall through to the Map branch.
      if (
        (symbol?.name === "WeakMap" || symbol?.name === "WeakSet") &&
        L.isStdlibSymbol(symbol) &&
        isJsSourceFile(expr.getSourceFile()) &&
        (expr.arguments?.length ?? 0) <= 1
      ) {
        // A type that already names a supported weak/strong map keeps the
        // typed path below: the contextual type (a JSDoc `@type
        // {WeakMap<object, V>}`) or the expression's OWN inferred type (a
        // seed that fixes the type arguments, `new WeakMap([[k, v]])`) -- a
        // binding takes its type from the checker, so a dyn box here would
        // meet a map-typed slot.
        const wctx = L.checker.getContextualType(expr);
        const wctxMapped = wctx ? L.mapTypeOf(wctx) : null;
        const wownMapped = L.mapTypeOf(L.typeOf(expr));
        const isMapish = (k: string | undefined): boolean => k === "weakmap" || k === "map";
        // ...EXCEPT an explicit any-typed context (a JSDoc `@type
        // {WeakMap<any, any>}` or the cast the seed pin wraps around the
        // site): the author (or the pin pass) said this container holds
        // whatever the program stores, and a seed's inferred value type is
        // a guess that Node does not enforce (anyContainerContext).
        if (anyContainerContext(L, expr, symbol.name) || (!isMapish(wctxMapped?.kind) && !isMapish(wownMapped?.kind))) {
          const weakBox = dynWeakContainer(L, expr, symbol.name === "WeakMap" ? "weakmap" : "weakset", loc);
          if (weakBox !== null) return weakBox;
        }
      }
      if ((symbol?.name === "Map" || symbol?.name === "WeakMap") && L.isStdlibSymbol(symbol)) {
        const seedArg = (expr.arguments?.length ?? 0) === 1 ? expr.arguments![0]! : null;
        const isPairLit = (el: ts.Expression): el is ts.ArrayLiteralExpression =>
          ts.isArrayLiteralExpression(el) && el.elements.length === 2 &&
          !el.elements.some(ts.isSpreadElement);
        const entriesLit =
          seedArg && ts.isArrayLiteralExpression(seedArg) && seedArg.elements.every(isPairLit)
            ? seedArg.elements.filter(isPairLit)
            : null;
        let tsType = L.typeOf(expr);
        let mapped = L.mapPrintedLiteralTypeOf(expr, tsType);
        // An explicit any-typed context beats the seed's inferred type
        // arguments (see anyContainerContext): `new Map([["a", 1]])` types
        // as Map<string, number> by the seed alone, and a typed box would
        // then reject the first store of another type that Node accepts.
        if (symbol?.name === "Map" && anyContainerContext(L, expr, "Map")) {
          const anyMap = dynAnyContainer(L, expr, tsType, "map", loc, true);
          if (anyMap !== null) return anyMap;
        }
        // JavaScript's `new Map()` has no type-argument syntax: the no-arg
        // constructor overload pins Map<any, any> whatever the JSDoc says
        // (`@type` on the declaration types the VARIABLE, not this
        // expression). The CONTEXTUAL type carries the annotation — adopt
        // it when it is a supported map. TS type arguments keep winning:
        // their expression type already maps.
        if (mapped?.kind !== "map") {
          const ctx = L.checker.getContextualType(expr);
          const ctxMapped = ctx ? L.mapTypeOf(ctx) : null;
          if (ctx && ctxMapped?.kind === "map") {
            tsType = ctx;
            mapped = ctxMapped;
          } else if (ctx !== undefined && ctx.isUnionType()) {
            // ...and the contextual type can arrive as a UNION that carries
            // the annotation without mapping AS a union. `Map<K,V> | null`
            // is one. So is the shape an `async` body produces: a `return`
            // inside one is contextualised through `Awaited<T>` and lands as
            // `Map<K,V> | PromiseLike<Map<K,V>>` -- the annotation DOES
            // cross the Promise, it just crosses as a union ARM. The
            // `async` is only a PROXY; the discriminator is the UNION, and a
            // SYNCHRONOUS `: Map<string, Uint8Array> | null` refuses
            // identically with no `async` anywhere in the file.
            //
            // THE TEST ABOVE STAYS FIRST, and that ordering is load-bearing.
            // `mapTypeOf` COLLAPSES a union whose arms all map to the same
            // IR type -- ReadonlyMap<K,V> and Map<K,V> both return
            // mapOf(K,V) -- so `Map<string, number> | ReadonlyMap<string,
            // number>` already satisfied the whole-type test and already
            // lowered. A first draft of this repair replaced that test with
            // the arm walk below and turned exactly that program from
            // lowering into `SC1090 Map keys of type 'any'`. Falling THROUGH
            // keeps this edit a strict superset of what was here.
            //
            // EXACTLY ONE arm may map, and that one is adopted. Two or more
            // is a CHOICE this code has no grounds to make: for
            // `Map<string, number> | Map<number, string>` either pick keys
            // the table one of two incompatible ways and the wrong one is
            // silent. So nothing is adopted and the refusal below stands.
            // (Such a union is today already refused UPSTREAM by SC2009
            // before this constructor is lowered -- measured, not assumed --
            // so the guard is the fence for the day that stops being true.)
            //
            // Both arms of this `else if` run ONLY when `mapped?.kind !==
            // "map"`, a path that was already going to refuse. Widening it
            // can therefore turn a REFUSAL into a lowering and can never
            // turn a lowering into a refusal -- the same discipline as the
            // `Awaited<void>` slot repair this branch already carries.
            let armTs: ts.Type | null = null;
            let armMapped: IrType | null = null;
            let armCount = 0;
            for (const arm of ts.constituentTypes(ctx)) {
              const armIr = L.mapTypeOf(arm);
              if (armIr?.kind === "map") {
                armCount += 1;
                armTs = arm;
                armMapped = armIr;
              }
            }
            if (armCount === 1 && armTs !== null && armMapped !== null) {
              tsType = armTs;
              mapped = armMapped;
            }
          }
        }
        // ...and with no annotation and no contextual type, the binding's
        // own USES carry the key and value types a JSDoc `@type` would
        // have spelled (inferContainerTypeFromUses). Only `new Map()`:
        // the WeakMap symbol shares this branch and has no static
        // container to infer INTO.
        if (mapped?.kind !== "map" && symbol?.name === "Map" && seedArg === null) {
          const inferred = inferContainerTypeFromUses(L, expr, "map");
          if (inferred !== null) {
            // SCRIPTC_MAPBOX_WHY=1 counts BOTH halves: an inferred site is
            // one the escape hatch below no longer has to swallow, and the
            // two counts together are the reach of this pass over a real
            // package.
            if (process.env["SCRIPTC_MAPBOX_WHY"] !== undefined) {
              process.stderr.write(
                `[mapbox] inferred ${L.fmt(inferred)} at ${loc.file}:${loc.start}\n`,
              );
            }
            mapped = inferred;
          }
        }
        if (seedArg && !entriesLit && mapped?.kind === "map") {
          const seeded = lowerMapSeedArrayNew(L, seedArg, mapped);
          if (seeded) return seeded;
          // `new Map(other)` — the COPY constructor, over a map value of
          // exactly this key/value type (ReadonlyMap sources included).
          const cloned = lowerMapCloneNew(L, seedArg, mapped);
          if (cloned) return cloned;
        }
        // JAVASCRIPT `new Map()` / `new Map(iterable)` whose type arguments
        // never resolved past Map<any, any> (no annotation, no contextual
        // type, no use that fixes one): the container has no static home, so
        // it is a REAL dyn-flavored Map (dynMapNew). See dynAnyContainer.
        if (mapped?.kind !== "map" && symbol?.name === "Map") {
          const anyMap = dynAnyContainer(L, expr, tsType, "map", loc);
          if (anyMap !== null) return anyMap;
        }
        if ((expr.arguments?.length ?? 0) > 0 && !entriesLit) {
          L.noLowering(
            "new Map(entries)",
            expr,
            "supported seeds: an array literal of [key, value] pair literals, or a " +
              "[K, V][]-typed tuple-array value — construct the Map empty and set() " +
              "each entry otherwise",
          );
        }
        if (mapped?.kind === "map") {
          if (!entriesLit) return { kind: "mapNew", type: mapped, loc };
          const seed = entriesLit.map((pair) => ({
            key: L.lowerExprExpecting(pair.elements[0]!, mapped.key),
            value: L.lowerExprExpecting(pair.elements[1]!, mapped.value),
          }));
          return { kind: "mapNew", seed, type: mapped, loc };
        }
        const targs = L.checker.getTypeArguments(tsType as ts.TypeReference);
        // (The all-`any` JavaScript `new Map()` that used to lower here as an
        // opaque dyn object — no member table, so `m.set` answered "m.set is
        // not a function" for a method Node has, with a clean build — is the
        // dynMapNew above. estado-pinned.md priced the close; the key kind
        // it asked for is SCR_MAP_KEY_DYN.)
        // A WeakMap that does NOT ride the identity-keyed Map (types.ts's
        // stance: only a CLASS INSTANCE key does) owes the weak-collection
        // fence, not Map's key report. The Map branch claims the WeakMap
        // symbol, so `new WeakMap()` (WeakKey, any) and
        // `new WeakMap<object, V>()` used to walk into the key message
        // below — which names a type the program never wrote and hands out
        // advice a WeakMap cannot take ("use a string or number key" is
        // impossible for a container whose keys must be objects). The
        // stdlib constructor chokepoint already carries the honest hint;
        // route there instead.
        if (symbol?.name === "WeakMap") {
          const weakKeyIr = targs[0] ? L.mapTypeOf(targs[0]) : null;
          // The admission is shared with types.ts (admitWeakTableIr): the
          // untyped shape is weak only in a program that writes one in
          // TypeScript, and every other shape keeps its base predicate.
          const weakAdmitted = targs[0] && targs[1]
            ? admitWeakTableIr(L.checker, targs[0], targs[1], (t) => L.mapTypeOf(t))
            : null;
          // THE REVERSAL. WEAK_COLLECTION_HINTS said weak collections
          // "observe garbage collection, which reference counting never
          // exposes". The second half of that is false: scr_bytes_release
          // reaching `--rc == 0` IS the key's death, at the instant it
          // happens. What reference counting cannot see unaided is a key
          // held only by a CYCLE -- which is exactly why isSupportedWeakKey
          // admits only kinds whose death passes through a release the
          // runtime owns. Every other key still takes the hint below, and
          // takes it truthfully: it is a statement about a collector hook
          // that does not exist yet, not about reference counting as such.
          if (weakAdmitted !== null) {
            return { kind: "mapNew", type: weakMapOf(weakAdmitted.key, weakAdmitted.value), loc };
          }
          if (!targs[0] || !weakKeyIr || !isSupportedMapKey(weakKeyIr) || weakKeyIr.kind === "dyn") {
            L.noLowering("new WeakMap", expr, WEAK_COLLECTION_HINTS.WeakMap, symbol);
          }
        }
        const keyIr = targs[0] ? L.mapTypeOf(targs[0]) : null;
        if (targs[0] && (!keyIr || !isSupportedMapKey(keyIr))) {
          L.unsupported(
            "SC1090",
            expr,
            `Map keys of type '${L.checker.typeToString(targs[0])}' ` +
              `(Map keys must be a string, a number, or a CLASS INSTANCE - those `+
                `key by reference identity. A record/interface type cannot: a width `+
                `coercion copies it, and a copy would miss its own entry)`,
          );
        }
        if (targs[1]) {
          L.unsupported(
            "SC1090",
            expr,
            `Map values of type '${L.checker.typeToString(targs[1])}' ` +
              `(Map values must be number, string, boolean, records, class instances, ` +
              `arrays, functions, promises, nested Maps/Sets, 'unknown', or unions of ` +
              `those — symbols, bigints, generators and the runtime handle types stay out)`,
          );
        }
        L.badType(expr, tsType);
      }
      // `new Set<T>()`: Map's sibling. The SEEDED form lowers for any
      // T[]-typed argument — literal or variable, T already a legal
      // element type — as construct + bulk add (duplicates collapse,
      // insertion order preserved, exactly JS). Non-array seeds (another
      // Set, general iterables) keep the fence. Unsupported element types
      // are named specifically.
      if (symbol?.name === "Set" && L.isStdlibSymbol(symbol)) {
        const tsType = L.typeOf(expr);
        let mapped = L.mapTypeOf(tsType);
        // `console.log(new Set([n, e]))` over any/unknown elements: no static Set holds dyn elements (Set elements are Map's key kinds), and the value is only
        // printed, so the dyn-flavored Set (the form a JavaScript `new Set()` takes) stands in for it.
        if (!isJsSourceFile(expr.getSourceFile()) && isPrintArgLiteral(expr)) {
          const targ0 = L.checker.getTypeArguments(tsType as ts.TypeReference)[0];
          if (targ0 !== undefined && ((targ0.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0)) {
            const dynSet = dynAnyContainer(L, expr, tsType, "set", locOf(expr), true, true);
            if (dynSet !== null) return dynSet;
          }
        }
        if (anyContainerContext(L, expr, "Set")) {
          const anySet = dynAnyContainer(L, expr, tsType, "set", locOf(expr), true);
          if (anySet !== null) return anySet;
        }
        // `const s = new Set()` in JAVASCRIPT: no type-argument syntax, so
        // the element type never resolves past `any` and the container has
        // no static home. The binding's own uses carry it — Map's story,
        // one type slot narrower (inferContainerTypeFromUses).
        if (mapped === null && (expr.arguments?.length ?? 0) === 0) {
          const inferred = inferContainerTypeFromUses(L, expr, "set");
          if (inferred !== null) {
            if (process.env["SCRIPTC_MAPBOX_WHY"] !== undefined) {
              process.stderr.write(
                `[mapbox] inferred ${L.fmt(inferred)} at ${locOf(expr).file}:${locOf(expr).start}\n`,
              );
            }
            mapped = inferred;
          }
        }
        if (mapped?.kind === "set" && (expr.arguments?.length ?? 0) === 1) {
          const argNode = expr.arguments![0]!;
          // An array LITERAL seed builds element-wise (its contextual type
          // is the lib constructor's `readonly T[] | Iterable<T> | null`
          // union — unmappable, so the generic literal path can't type it);
          // an array-typed VALUE seed lowers as itself.
          if (ts.isArrayLiteralExpression(argNode) && !argNode.elements.some(ts.isSpreadElement)) {
            const elems = argNode.elements.map((el) => L.lowerExprExpecting(el, mapped.elem));
            const seed: IrExpr = { kind: "arrayLit", elems, type: arrayOf(mapped.elem), loc };
            return { kind: "setNew", seed, type: mapped, loc };
          }
          // A seed literal carrying SPREADS (`new Set([...other, extra])` —
          // the union-of-sets idiom): the ordinary array-literal lowering
          // already composes them, draining a spread Set through toArray
          // exactly as `[...set]` does. Expect the seed's array type so a
          // literal that lowers to anything else falls through to the
          // named fence instead of reaching the validator mistyped.
          if (ts.isArrayLiteralExpression(argNode)) {
            const seed = L.lowerExprExpecting(argNode, arrayOf(mapped.elem));
            if (typeEquals(seed.type, arrayOf(mapped.elem))) {
              return { kind: "setNew", seed, type: mapped, loc };
            }
          }
          // A readonly TUPLE seed — `Object.freeze([...] as const)`, the
          // shape a frozen constant table always has: `as const` makes a
          // tuple, not an array, so the array arm below never matches it.
          // Its length is known, so a lifted helper reads each position
          // off the record ONCE (the receiver is a parameter, so the
          // source evaluates a single time) and pushes into a fresh
          // array, which then seeds the Set exactly like an array value.
          if (!ts.isSpreadElement(argNode)) {
            const tupIr = L.mapTypeOf(L.typeOf(argNode));
            const tupShape = tupIr?.kind === "record" ? L.shapes.get(tupIr.shapeId) : null;
            if (
              tupIr?.kind === "record" && tupShape?.tuple === true &&
              tupShape.fields.length > 0 &&
              tupShape.fields.every((f) => typeEquals(f.type, mapped.elem))
            ) {
              const lowered = L.lowerExpr(argNode);
              // A uniform `as const` tuple often LOWERS as an array already
              // (the const-lookup-table binding gives a computed read its
              // slot), even though its CHECKER type is a tuple record. When
              // the VALUE is that array, it seeds the Set directly — the
              // tuple→array helper (which reads fields off a RECORD) is only
              // for a value that really lowered a record, and calling it on
              // an array is the shape the validator rejects.
              if (lowered.type.kind === "array" && typeEquals(lowered.type.elem, mapped.elem)) {
                return { kind: "setNew", seed: lowered, type: mapped, loc };
              }
              if (lowered.type.kind === "record") {
                const key = `tupleToArr:${typeKey(tupIr)}:${typeKey(mapped.elem)}`;
                let helper = L.mapHofHelpers.get(key);
                if (!helper) {
                  helper = `%tuple.toArray.${L.mapHofHelpers.size}`;
                  L.mapHofHelpers.set(key, helper);
                  L.liftedFns.push(buildTupleToArrayFn(L, helper, tupIr, tupShape.fields.length, mapped.elem, loc));
                }
                const seed: IrExpr = {
                  kind: "call",
                  callee: helper,
                  args: [lowered],
                  type: arrayOf(mapped.elem),
                  loc,
                };
                return { kind: "setNew", seed, type: mapped, loc };
              }
            }
          }
          // A SET seed — `new Set(other)` / `new Set(readonlySet)`, the
          // copy idiom. This is `new Set([...other])` with the array
          // literal elided, and it lowers to exactly that: the receiver
          // drains through the same `toArray` intrinsic a spread uses,
          // and the drained array seeds the construction. Iteration order
          // is the source's insertion order (what toArray answers) and the
          // elements are already distinct, so the bulk add reproduces the
          // source set — Node's semantics, with no aliasing: the seed is
          // read once, at construction, into a fresh table.
          const seedSetIr = ts.isSpreadElement(argNode) ? null : L.mapTypeOf(L.typeOf(argNode));
          if (seedSetIr?.kind === "set" && typeEquals(seedSetIr.elem, mapped.elem)) {
            const srcSet = L.lowerExpr(argNode);
            if (srcSet.type.kind === "set" && typeEquals(srcSet.type.elem, mapped.elem)) {
              const seed: IrExpr = {
                kind: "setIntrinsic",
                method: "toArray",
                receiver: srcSet,
                args: [],
                type: arrayOf(mapped.elem),
                loc,
              };
              return { kind: "setNew", seed, type: mapped, loc };
            }
          }
          if (!ts.isSpreadElement(argNode)) {
            const argIr = L.mapTypeOf(L.typeOf(argNode));
            if (argIr?.kind === "array" && typeEquals(argIr.elem, mapped.elem)) {
              // EXPECTING the array, not just lowering: the checker already
              // said this argument is a `T[]` whose element matches the
              // Set's, but the VALUE can still arrive checked-dynamic and
              // then fail the equality below over a difference that is not
              // real.
              //
              // `new Set(Object.values(Ctl))` is the shape that showed it --
              // libmlow-wasm's dist/index.js:62-63 builds both of its opus
              // control-request tables that way, and so does every enum-ish
              // table in every bundle. Instrumented (SCRIPTC_SETNEW_WHY) it
              // reads:
              //
              //   mapped=set<f64> argChecker=number[] argIr=array<f64>
              //   lowered=dyn
              //
              // -- every static fact agrees and the lowered VALUE is a dyn,
              // so `typeEquals(dyn, f64[])` failed and a Set the compiler
              // has every part of refused. Hoisting the identical call into
              // a `const number[]` and seeding from the variable compiled
              // and answered 3, because a declared binding lowers its
              // initializer EXPECTING its own type and this site did not.
              //
              // The array-literal arm two blocks up already lowers this way
              // for the same reason. The `typeEquals` guard below is
              // unchanged and still the gate, so an argument that cannot
              // meet the expectation keeps its fence -- this can only turn
              // a refusal into the Set the surrounding code already proved
              // legal.
              let seed = L.lowerExprExpecting(argNode, arrayOf(mapped.elem));
              // A T[]-DECLARED seed whose value is an island handle (a
              // package's exported array — the binding never held a
              // static array): the VALIDATED exit copies the engine
              // array out (strict elements, the catchable TypeError on a
              // lying handle), and the bulk add proceeds on the copy —
              // construction reads the seed once, so the aliasing
              // divergence has nothing to observe.
              if (seed.type.kind === "jsval" && L.boundaryExitSafe(arrayOf(mapped.elem))) {
                seed = { kind: "jsExit", value: seed, type: arrayOf(mapped.elem), loc: seed.loc };
              }
              if (typeEquals(seed.type, arrayOf(mapped.elem))) {
                return { kind: "setNew", seed, type: mapped, loc };
              }
              // Any other lowered kind falls through to the named fence
              // below — never a mistyped seed into the validator.
            }
          }
        }
        // JavaScript's identity-Set idiom: `new Set([setTimeout, atob,
        // ...])` — the element TYPE (a union of stdlib signatures) has no
        // mapping, but the element VALUES all lower to identity tokens
        // (interned strings — see the JS token stance in lower-exprs), so
        // the honest construction is a Set of those scalars.
        if (
          !mapped &&
          isJsSourceFile(expr.getSourceFile()) &&
          (expr.arguments?.length ?? 0) === 1 &&
          ts.isArrayLiteralExpression(expr.arguments![0]!) &&
          !(expr.arguments![0] as ts.ArrayLiteralExpression).elements.some(ts.isSpreadElement)
        ) {
          const lit = expr.arguments![0] as ts.ArrayLiteralExpression;
          const elems = lit.elements.map((el) => L.lowerExpr(el));
          const first = elems[0];
          if (
            first !== undefined &&
            (first.type.kind === "string" || first.type.kind === "f64") &&
            elems.every((e) => e.type.kind === first.type.kind)
          ) {
            const setT: IrType = { kind: "set", elem: first.type };
            const seed: IrExpr = { kind: "arrayLit", elems, type: arrayOf(first.type), loc };
            return { kind: "setNew", seed, type: setT, loc };
          }
        }
        if (process.env["SCRIPTC_SETNEW_WHY"] !== undefined && (expr.arguments?.length ?? 0) > 0) {
          const a0 = expr.arguments![0]!;
          const ai = L.mapTypeOf(L.typeOf(a0));
          const l = locOf(expr);
          console.error(
            `[setnew] mapped=${mapped ? typeKey(mapped) : "null"}` +
              ` argChecker=${L.checker.typeToString(L.typeOf(a0)).slice(0, 60)}` +
              ` argIr=${ai ? typeKey(ai) : "null"}` +
              ` js=${isJsSourceFile(expr.getSourceFile())} at ${l.file}:${l.start}`,
          );
        }
        // JAVASCRIPT `new Set()` / `new Set(iterable)` with no element type
        // anywhere: a REAL dyn-flavored Set (dynMapNew), the Map story.
        if (mapped === null) {
          const anySet = dynAnyContainer(L, expr, tsType, "set", loc);
          if (anySet !== null) return anySet;
          // TypeScript `new Set<any>()` / `new Set<unknown>()` / a bare `new Set()` whose uses fix no element type: no static Set holds dyn
          // elements, so the dyn-flavored Set (the form a JavaScript `new Set()` takes) is the value; its binding is the checked-dynamic slot
          // (dynFallbackType).
          if (!isJsSourceFile(expr.getSourceFile())) {
            const targ0 = L.checker.getTypeArguments(tsType as ts.TypeReference)[0];
            if (targ0 !== undefined && ((targ0.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0)) {
              const dynSet = dynAnyContainer(L, expr, tsType, "set", loc, true, true);
              if (dynSet !== null) return dynSet;
            }
          }
        }
        if ((expr.arguments?.length ?? 0) > 0) {
          L.noLowering(
            "new Set(values)",
            expr,
            "construct the Set empty and add() each value — only an array of " +
              "already-legal elements (string or number) seeds a Set",
          );
        }
        if (mapped?.kind === "set") return { kind: "setNew", type: mapped, loc };
        const targs = L.checker.getTypeArguments(tsType as ts.TypeReference);
        if (targs[0]) {
          L.unsupported(
            "SC1090",
            expr,
            `Set elements of type '${L.checker.typeToString(targs[0])}' ` +
              `(Set elements must be string or number — Map's key kinds — or a server handle, which stores under reference identity)`,
          );
        }
        L.badType(expr, tsType);
      }
      // `new AsyncLocalStorage()` (node:async_hooks): a fresh store id —
      // an f64 handle (types.ts), the Channel story. Construction options
      // ({ defaultValue, name }) have no lowering yet.
      if (symbol?.name === "AsyncLocalStorage" && L.isStdlibSymbol(symbol)) {
        if ((expr.arguments?.length ?? 0) > 0) {
          L.noLowering(
            "new AsyncLocalStorage(options)",
            expr,
            "the zero-argument constructor is the supported form (defaultValue/name options have no lowering yet)",
          );
        }
        return { kind: "libCall", fn: "als.new", args: [], type: F64, loc };
      }
      // `new Promise<T>((resolve) => ...)`: the ambient Promise constructor.
      if (symbol?.name === "Promise" && L.isStdlibSymbol(symbol)) {
        const type = L.irTypeOf(expr);
        if (type.kind !== "promise") L.badType(expr, L.typeOf(expr));
        const args = expr.arguments ?? [];
        if (args.length !== 1) {
          L.unsupported("SC1090", expr, "Promise construction without an executor");
        }
        // `new Promise(setImmediate)` (the Node-suite early-exit shape):
        // the executor IS the stdlib setImmediate, so resolve rides the
        // immediate queue — a dedicated runtime constructor arms an
        // immediate that fulfills with the undefined dyn value.
        {
          const a0 = args[0]!;
          if (ts.isIdentifier(a0) && a0.text === "setImmediate") {
            const sym = L.checker.getSymbolAtLocation(a0);
            const decls = sym ? L.checker.declarationsOf(sym) : [];
            if (decls.length > 0 && decls.every((d) => L.isStdlibFile(d.getSourceFile()))) {
              // The settled value is the undefined dyn value — the result
              // is promise<dyn> whatever T the checker inferred for the
              // unusual executor (Promise<unknown> in the suite's shape).
              return {
                kind: "libCall",
                fn: "timers.immediatePromise",
                args: [],
                type: { kind: "promise", inner: DYN },
                loc,
              };
            }
          }
        }
        // An executor that RESOLVES WITH A PROMISE. The lib signature spells
        // resolve `(value: T | PromiseLike<T>) => void`; mapType collapses
        // that union to `T`, so the promise possibility is erased from the
        // parameter and the argument coercion then reaches for the checked
        // single-arm extraction — an UNCODED TypeError at run time for a
        // settle-or-value union, and an SC1090 for a plain promise. Both are
        // gaps against the ambient override's own written contract.
        //
        // The parameter is re-bound to the SETTLE-OR-VALUE union instead, the
        // one shape whose arms a runtime tag can tell apart, and the
        // emitters adopt off that tag (emit-exprs.ts's newPromise). Only
        // executors that actually pass a promise-carrying value are
        // re-bound, so every program that resolves with a plain value keeps
        // its emitted code to the byte.
        executorResolveAdoptionUnion(L, args[0]!, type.inner);
        // Executors bind resolve alone or (resolve, reject): reject is a
        // real closure rejecting the promise with an Error reason (the
        // ambient override pins `reason: Error` — rejection payloads share
        // the thrown-value representation, and the OBJ kind keeps
        // catch-side instanceof and the uncaught printer working). First
        // settle wins, exactly JS: reject-after-resolve and double-reject
        // are no-ops, and an executor throw after any settle is swallowed.
        const executor = L.lowerExpr(args[0]!);
        if (executor.type.kind !== "func") L.badType(args[0]!, L.typeOf(args[0]!));
        if (executor.type.params.length > 1) {
          const rj = executor.type.params[1]!;
          if (
            executor.type.params.length > 2 ||
            rj.kind !== "func" ||
            rj.ret.kind !== "void" ||
            rj.params.length !== 1 ||
            rj.params[0]!.kind !== "dyn"
          ) {
            // A non-contextually-typed executor VALUE whose second param
            // isn't the pinned (reason: Error) => void shape.
            L.unsupported(
              "SC1090",
              args[0]!,
              "Promise executors whose reject parameter is not '(reason: unknown) => void'",
            );
          }
        }
        return { kind: "newPromise", executor, type, loc };
      }
      // The lib fence's CONSTRUCTOR chokepoint: `new` of any other
      // stdlib-declared constructor (Date, WeakMap, Proxy,
      // ArrayBuffer, RegExp, ... — and @types/node's URL, AbortController,
      // TextEncoder, ...) typechecks and reports SC2020 here. The named
      // families carry pointed hints: each states WHY no honest static
      // lowering exists (or what to use instead).
      if (L.isStdlibSymbol(symbol ?? undefined)) {
        // The deprecated `new Buffer(string, encoding?)` ctor's string arm
        // with a NON-STRING first argument and a string second: Node
        // throws ERR_INVALID_ARG_TYPE synchronously (and DEP0005 never
        // fires on this throwing path, so the compiled silence matches).
        // Every other new Buffer form keeps the fence below — the
        // constructing forms would owe the deprecation warning.
        if (
          expr.expression.text === "Buffer" &&
          expr.arguments?.length === 2 &&
          !expr.arguments.some(ts.isSpreadElement) &&
          L.mapTypeOf(L.typeOf(expr.arguments[0]!))?.kind !== "string" &&
          L.mapTypeOf(L.typeOf(expr.arguments[1]!))?.kind === "string"
        ) {
          const first = L.lowerExpr(expr.arguments[0]!);
          if (first.kind === "unitLit" || first.type.kind === "dyn" || L.dynConvertible(first.type)) {
            const got: IrExpr =
              first.type.kind === "dyn" ? first : { kind: "dynFrom", value: first, type: DYN, loc };
            // The encoding argument still evaluates in Node before the
            // throw only via the ctor body's later reads — it does NOT
            // observe it before throwing, so dropping it is exact for
            // effect-free operands; effectful ones keep the fence.
            const enc = L.lowerExpr(expr.arguments[1]!);
            if (enc.kind === "strLit" || pureReemittable(enc)) {
              return { kind: "libCall", fn: "buffer.newStringFail", args: [got], type: bytesOf("u8"), loc };
            }
          }
        }
        if (expr.expression.text === "Proxy") {
          const px = lowerProxyNew(L, expr, loc);
          if (px !== null) return px;
        }
        if (expr.expression.text === "Function") {
          // A non-foldable Function constructor runs on the embedded engine
          // (lower-engine-fn.ts); foldable text never reaches here.
          const ef = engineFunctionCtor(L, expr, loc);
          if (ef !== null) return ef;
        }
        const ctorHints: Record<string, string | undefined> = {
          RegExp: "use a regex literal (/pattern/flags) — constructed regexes have no lowering",
          String: "boxed wrapper objects have no lowering — use the string primitive (the box is only distinguishable via typeof/identity, which nothing here can honor)",
          Number: "boxed wrapper objects have no lowering — use the number primitive",
          Boolean: "boxed wrapper objects have no lowering — use the boolean primitive",
          WeakMap: WEAK_COLLECTION_HINTS.WeakMap,
          WeakSet: WEAK_COLLECTION_HINTS.WeakSet,
          WeakRef: "deref()-after-collect exposes GC timing — genuinely dynamic; hold a strong reference instead",
          FinalizationRegistry: "finalization callbacks expose GC timing — genuinely dynamic; release resources explicitly instead",
          SharedArrayBuffer: "no shared-memory threads exist in a compiled program — Uint8Array is the byte storage",
          ArrayBuffer: "no free-standing ArrayBuffer value exists — typed arrays own their storage: allocate the view directly (new Uint8Array(n)), or erase a fresh buffer into one (new Uint8Array(new ArrayBuffer(n)), new DataView(new ArrayBuffer(n), ...))",
          Proxy: "property-access metaprogramming has no static lowering (every property read must resolve at compile time)",
          Function: "runtime code generation cannot be compiled ahead of time (the eval stance) — write the function",
        };
        L.noLowering(
          `new ${expr.expression.text}`,
          expr,
          ctorHints[expr.expression.text],
          symbol,
        );
      }
    }
    // `new crypto.X509Certificate(data)` — the Dirent-style data record:
    // the certificate's lowered members (fingerprint — the SHA-1 of the
    // DER, uppercase colon-separated — plus the validFrom/validTo
    // validity window in Node's ASN1_TIME_print shape) compute AT
    // CONSTRUCTION, when Node parses too, so unparseable input throws
    // Node's exact PEM error here (ERR_OSSL_PEM_NO_START_LINE) and the
    // handle never exists. Both import forms (`crypto.X509Certificate`
    // through the namespace, named `X509Certificate`); Buffer input only
    // — the readFileSync idiom. mapType interns the matching record, so
    // locals and the composed member reads all flow. The data argument
    // feeds THREE field computations, so construction goes through an
    // interned helper whose parameter evaluates it exactly once.
    {
      const callee = expr.expression;
      const isX509 =
        (ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "X509Certificate" &&
          L.builtinNamespaceModuleOf(callee.expression) === "crypto") ||
        (ts.isIdentifier(callee) &&
          (() => {
            const bi = L.builtinImportOf(callee);
            return bi?.module === "crypto" && bi.member === "X509Certificate";
          })());
      if (isX509) {
        const args = expr.arguments ?? ([] as unknown as ts.NodeArray<ts.Expression>);
        if (args.length !== 1) {
          L.noLowering(
            "X509Certificate with this argument shape",
            expr,
            "the supported form is new X509Certificate(readFileSync(path))",
          );
        }
        const data = L.lowerExpr(args[0]!);
        const isBytes = data.type.kind === "bytes" && data.type.elem === "u8";
        if (!isBytes && data.type.kind !== "string") {
          L.noLowering(
            `X509Certificate over '${L.fmt(data.type)}' data`,
            args[0]!,
            "pass the certificate Buffer or PEM string (an fs.readFileSync result)",
          );
        }
        const t = L.mapTypeOf(L.typeOf(expr));
        if (t?.kind !== "record") L.badType(expr, L.typeOf(expr));
        const key = `x509.record:${isBytes ? "bytes" : "str"}`;
        let helper = L.widthHelpers.get(key);
        if (!helper) {
          helper = `%x509.record.${L.widthHelpers.size}`;
          L.widthHelpers.set(key, helper);
          const dataT = data.type;
          const dRef: IrExpr = { kind: "varRef", localId: "d.0", type: dataT, loc };
          const field = (
            name: string,
            fn: "crypto.x509Fingerprint" | "crypto.x509FingerprintStr" |
                "crypto.x509ValidFrom" | "crypto.x509ValidFromStr" |
                "crypto.x509ValidTo" | "crypto.x509ValidToStr",
          ): { name: string; value: IrExpr } => ({
            name,
            value: { kind: "libCall", fn, args: [dRef], type: STRING, loc },
          });
          L.liftedFns.push({
            name: helper,
            params: [{ localId: "d.0", name: "d", type: dataT }],
            returnType: t,
            locals: [{ id: "d.0", name: "d", type: dataT, mutable: false }],
            body: [
              {
                kind: "return",
                value: {
                  kind: "recordLit",
                  fields: [
                    field("fingerprint", isBytes ? "crypto.x509Fingerprint" : "crypto.x509FingerprintStr"),
                    field("validFrom", isBytes ? "crypto.x509ValidFrom" : "crypto.x509ValidFromStr"),
                    field("validTo", isBytes ? "crypto.x509ValidTo" : "crypto.x509ValidToStr"),
                  ],
                  type: t,
                  loc,
                },
                loc,
              },
            ],
            loc,
          });
        }
        return { kind: "call", callee: helper, args: [data], type: t, loc };
      }
    }
    // `new X(...)` through a class VALUE (a classval-typed binding, array
    // element, map read, param): the newValue dispatch through the class
    // object's construct thunk. Arguments complete against the STATIC
    // class's one constructor signature — exact for every value legally
    // in the slot (the classval widening rule pins the ABI). tsc typed
    // the site against the slot's construct signature; a UNION-typed
    // callee (unannotated heterogeneous registries) keeps a pointed
    // fence — annotate the slot with the common constructor type.
    {
      const calleeT = L.mapTypeOf(L.typeOf(expr.expression));
      // `new V(...)` over an evaluated class's per-evaluation object.
      if (calleeT?.kind === "object") {
        const evalStatic = evalStaticInfoOf(L, calleeT);
        if (evalStatic) return lowerEvalClassNew(L, expr, evalStatic);
      }
      // A JavaScript `new K(...)` whose callee type maps to a PAIRED prototype-class (a declaration-file class paired
      // with the constructor function the program compiles): the callee value lowers as that plain function, not as a
      // class value, so the construction is the paired class's own (the arm below the typed ones answers it).
      if (calleeT?.kind === "classval" && isJsSourceFile(expr.getSourceFile()) && !(expr.arguments ?? []).some((a) => ts.isSpreadElement(a))) {
        const pairedFirst = pairedProtoClassInfoFor(L, expr);
        if (pairedFirst !== null && pairedFirst.def.name === calleeT.className) {
          L.noteEdge(`%${pairedFirst.def.name}.constructor`);
          const pargs = L.completeArgs(expr.arguments ?? [], pairedFirst.ctorParams, loc, expr);
          return { kind: "new", className: pairedFirst.def.name, args: pargs, type: { kind: "object", className: pairedFirst.def.name }, loc };
        }
      }
      if (calleeT?.kind === "classval") {
        let info = L.classes.get(calleeT.className);
        if (!info && ts.isPropertyAccessExpression(expr.expression) && ts.isIdentifier(expr.expression.name)) {
          // A property-assigned class expression not collected yet (this
          // body lowers ahead of the assignment statement — hoisted
          // functions): collect it on demand and retry, keeping the
          // dynamic newValue dispatch below (the runtime field value
          // decides, exactly Node under reassignment-through-aliases).
          propertyAssignedClassInfoOf(L, L.checker.getSymbolAtLocation(expr.expression.name));
          info = L.classes.get(calleeT.className);
        }
        if (!info) {
          // The TYPE world names a class the lowering never registered —
          // a fenced class expression, an abstract/deferred declaration:
          // flush its own diagnostics (they tell the real story) and
          // poison this construction site, never an ICE.
          L.flushDeferredClass(calleeT.className);
          L.unsupported(
            "SC1090",
            expr,
            "constructing through a class value whose class has no lowering (the class declaration itself was rejected — see its own diagnostic)",
          );
        }
        // A classval of a generic FAMILY (`new () => Box<any>` slots): no
        // single constructor ABI exists to complete against. No producer
        // can fill such a slot (family values and widenings both fence),
        // so the construction site is the honest place to name it.
        if (info.generic) {
          L.unsupported(
            "SC1090",
            expr,
            "constructing through a class value of an uninstantiated generic type (annotate the slot with a concrete instantiation — e.g. 'new (v: number) => Box<number>')",
          );
        }
        const callee = L.lowerExpr(expr.expression);
        if (callee.type.kind !== "classval") L.badType(expr.expression, L.typeOf(expr.expression));
        L.noteEdge(`%${info.def.name}.constructor`);
        // Every constructor a value in this slot can dispatch to is a
        // descendant's — mark them reachable like a virtual edge.
        const below = (c: ClassInfo): void => {
          for (const s of c.subclasses) {
            L.noteEdge(`%${s.def.name}.constructor`);
            below(s);
          }
        };
        below(info);
        fenceInheritedBuiltinCtorArgs(L, info, expr);
        const args = L.completeArgs(expr.arguments ?? [], info.ctorParams, loc, expr);
        return {
          kind: "newValue",
          callee,
          args,
          type: { kind: "object", className: info.def.name },
          loc,
        };
      }
      if (calleeT?.kind === "union") {
        const def = L.unions.get(calleeT.unionId);
        if (def?.arms.some((a) => a.kind === "classval")) {
          L.unsupported(
            "SC1090",
            expr,
            "constructing through a union of class values (annotate the slot with the common constructor type — e.g. `new () => Base` — or narrow first)",
          );
        }
      }
      // `new v(...)` through a CONSTRUCT-SIGNATURE func value (`new (…)
      // => Iface` slots — types.ts maps them to func types; the
      // classval-to-thunk coercion mints the values): the thunk call IS
      // the construction. Only the mapped shape takes this arm — exactly
      // one construct signature and no call signature on the callee's
      // checker type — so a plain function value in a JS `new` keeps the
      // fence below ([[Construct]] on an ordinary closure is a different
      // semantics the thunk does not model).
      if (calleeT?.kind === "func") {
        const calleeTs = L.typeOf(expr.expression);
        if (
          L.checker.getConstructSignatures(calleeTs).length === 1 &&
          L.checker.getCallSignatures(calleeTs).length === 0
        ) {
          const callee = L.lowerExpr(expr.expression);
          if (callee.type.kind === "func" && callee.type.rest !== true) {
            const params = callee.type.params;
            if ((expr.arguments ?? []).length > params.length) {
              L.unsupported("SC1090", expr, "constructing with more arguments than the slot's construct signature declares");
            }
            const args = (expr.arguments ?? []).map((a, i) => L.lowerExprExpecting(a, params[i]));
            for (let i = args.length; i < params.length; i++) {
              const absent = omittedArgFor(L, params[i]!, loc);
              if (!absent) {
                L.unsupported("SC1090", expr, "constructing while omitting a non-optional parameter of the slot's construct signature");
              }
              args.push(absent);
            }
            const call: IrExpr = { kind: "callValue", callee, args, type: callee.type.ret, loc, construct: true };
            // The slot may hold `DatabaseSync` read out of an untyped module value: the thunk call has no `new` of its own.
            return call.type.kind !== "void" && programNamesNodeSqlite(L) ? constructingNodeSqlite(L, call, loc) : call;
          }
        }
      }
    }
    // `new K(a)` where `K` is a RECOGNIZED PROTOTYPE-CLASS: a plain
    // JavaScript function whose body gives its instances a fixed shape
    // (`this.buf = b; this.pos = 0`) and whose methods hang off
    // `K.prototype.m = function () {...}` — what a minifier leaves of a
    // `class`, and what protobufjs is written in. proto-class.ts decides
    // whether the shape is fixed, proto-class-synth.ts types the slots
    // (from the constructor's initializer UNIONED with every method write,
    // because the checker types a this-property from the initializer alone
    // and a slot typed that way is one the first method write violates),
    // and proto-class-consume.ts builds and registers the ClassInfo.
    //
    // Placed HERE, immediately before the per-use dyn box below and after
    // every typed arm above, so it can only turn a REFUSAL OR A DYN BOX
    // INTO A CLASS — it can never change a program that compiles today.
    // Same JavaScript-only and no-spread guard as the box it precedes.
    //
    // WHY IT IS WORTH AN ARM: the box makes every later `inst.m()` a
    // dynInvoke and every `inst.f` a dynKeyGet, both unconditional
    // may-throw seeds. The arguments go through completeArgs, which lowers
    // each one EXPECTING its parameter's type — a raw lowerExpr at a use
    // site does not, and a still-dyn value crossing into a typed slot only
    // relocates its guard to a dynCheck at the boundary instead of removing
    // it.
    // A declaration-file class paired with the JavaScript constructor another module
    // declares (`export =`, or a require binding): a TypeScript call site constructs
    // the paired class too, because the paired instance is the d.ts class's value.
    if (!isJsSourceFile(expr.getSourceFile()) && !(expr.arguments ?? []).some((a) => ts.isSpreadElement(a))) {
      const paired = pairedProtoClassInfoFor(L, expr);
      if (paired) {
        L.noteEdge(`%${paired.def.name}.constructor`);
        const args = L.completeArgs(expr.arguments ?? [], paired.ctorParams, loc, expr);
        return { kind: "new", className: paired.def.name, args, type: { kind: "object", className: paired.def.name }, loc };
      }
    }
    if (
      isJsSourceFile(expr.getSourceFile()) &&
      !(expr.arguments ?? []).some((a) => ts.isSpreadElement(a))
    ) {
      const proto = (protoClassArmOn() ? protoClassInfoFor(L, expr.expression) : null) ?? pairedProtoClassInfoFor(L, expr);
      // OFF BY DEFAULT, and the reason is measured rather than cautious: a
      // class instance crossing into a DYN slot keeps its fields and loses
      // its methods, so `function use(x) { return x.get() }` called with an
      // instance throws `x.get is not a function` where Node answers. That
      // is main's behaviour for a DECLARED `class` in a .js file today --
      // this arm does not cause it -- but the per-use dyn box it replaces
      // DOES dispatch correctly, so switching it on by default would move an
      // existing defect onto programs that answer correctly now.
      // tests/harness/proto-class-methods.test.ts scores both states.
      if (proto) {
        L.noteEdge(`%${proto.def.name}.constructor`);
        const args = L.completeArgs(expr.arguments ?? [], proto.ctorParams, loc, expr);
        return {
          kind: "new",
          className: proto.def.name,
          args,
          type: { kind: "object", className: proto.def.name },
          loc,
        };
      }
    }
    // `new Klass(a)` where `Klass` is a plain FUNCTION value in a
    // JavaScript file — JS's pre-class constructor, and the other half of
    // `Klass.prototype.m = fn`. The callee boxes through the same
    // per-use dyn box the own-property route uses (one ScrClosure, one
    // property table, one `prototype` object however many times it is
    // boxed), the arguments box into one dyn array, and the runtime runs
    // JS's [[Construct]]: a fresh OBJ linked to `Klass.prototype`, bound
    // as the ambient receiver so the body's `this.x = a` writes land on
    // it (`this` in a plain JS function already reads scr_dyn_this_get).
    //
    // Placed HERE, immediately before the generic construction fence and
    // after every typed arm above (declared classes, classval unions,
    // construct-signature func slots), so it can only turn a refusal into
    // a lowering — never change a program that compiles today.
    //
    // JavaScript only, mirroring `fnOwnPropBox`: in TypeScript the
    // checker has a declared type at the construction and answering DYN
    // there would cascade through every downstream consumer. The SPREAD
    // form (`new F(...xs)`) keeps the fence — the argument pack would
    // need the flattening walk `dynCall`'s spread arm has, and no
    // measured site spells it.
    // The SPREAD form (`new C(...args)`, the pass-through factory) builds the same pack
    // with the spreads flattened at run time (dynArrLit's `spreads`, as dynInvokeWithSpread).
    if (
      (isJsSourceFile(expr.getSourceFile()) || (L.typeOf(expr.expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
        // A TypeScript caller constructing a member of an import() namespace (a run-time class value): nothing above claimed it, and the
        // generic refusal below is all that is left, so the checked-dynamic callee constructs through the value.
        (ts.isPropertyAccessExpression(expr.expression) && probeLower(L, expr.expression)?.type.kind === "dyn"))
    ) {
      // Two spellings reach the same runtime value. A receiver that
      // probes to DYN already IS the box (a module binding holding an
      // expando function — `const A = makeWriter()` where the factory
      // also wrote `W.create = …` — lowers dyn, not func); a func-typed
      // one goes through the shared per-use box so it lands on the same
      // ScrClosure the own-property route uses. A dyn value that turns
      // out not to be callable throws Node's "<name> is not a
      // constructor" at the construction, which is Node's answer.
      // `new (f.bind(o, a))(b)` — a BOUND function in construct position.
      // JS's [[Construct]] on a bound function forwards to the TARGET's
      // [[Construct]] with the bound arguments prepended and the bound
      // THIS IGNORED (a constructor's receiver is the fresh instance, not
      // whatever bind captured), so the honest lowering is the target's
      // construction — which is also the only one that links the instance
      // to the target's `prototype`. The bound receiver still evaluates,
      // for its effects, exactly where the bind expression sat.
      const bound = boundFnOriginOf(L, expr.expression);
      const calleeNode = bound ? bound.target : expr.expression;
      const probed = probeLower(L, calleeNode);
      const boxed =
        probed !== null && probed.type.kind === "dyn"
          ? probed
          : fnOwnPropBox(L, calleeNode, loc);
      if (boxed) {
        // `new <constructor value>(x)` building a String/Number/Boolean WRAPPER OBJECT: the checker types the result as the wrapper
        // interface, which this compiler maps to the PRIMITIVE (a number slot cannot hold the object, and unwrapping would answer
        // typeof "number" where Node says "object"). The result is exact where its consumer takes it dynamically (Number(w),
        // String(w), `${w}`, w + x, typeof w); any other consumer would bind it to the primitive slot and throw at run time, so it
        // refuses here instead.
        {
          const wrapperSym = L.typeOf(expr).getSymbol();
          if (
            wrapperSym !== undefined && (wrapperSym.name === "Number" || wrapperSym.name === "String" || wrapperSym.name === "Boolean") &&
            L.checker.declarationsOf(wrapperSym).some((d) => L.isStdlibFile(d.getSourceFile()))
          ) {
            let par: ts.Node = expr.parent;
            while (par !== undefined && ts.isParenthesizedExpression(par)) par = par.parent;
            const dynConsumer =
              par !== undefined && (
                ts.isTypeOfExpression(par) || ts.isTemplateSpan(par) || ts.isExpressionStatement(par) ||
                (ts.isBinaryExpression(par) && par.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
                (ts.isCallExpression(par) && ts.isIdentifier(par.expression) &&
                  (par.expression.text === "Number" || par.expression.text === "String" || par.expression.text === "Boolean" || par.expression.text === "Object") &&
                  par.arguments.includes(expr as ts.Expression))
              );
            if (!dynConsumer) {
              L.unsupported(
                "SC1090",
                expr,
                `a constructed ${wrapperSym.name} wrapper object bound to a slot typed '${wrapperSym.name}' (the wrapper interface maps to the primitive, which cannot hold the object; consume it directly: ${wrapperSym.name}(new …), typeof, a template, or +)`,
              );
            }
          }
        }
        const spreads: { at: number; what: string | null }[] = [];
        const argNodes = [...(bound?.boundArgs ?? []), ...(expr.arguments ?? [])];
        const args: IrExpr[] = argNodes.map((a, i) => {
          if (a !== undefined && ts.isSpreadElement(a as ts.Node)) {
            spreads.push({ at: i, what: i === argNodes.length - 1 ? (a as ts.SpreadElement).expression.getText() : null });
            return L.lowerExprExpecting((a as ts.SpreadElement).expression, DYN);
          }
          return L.lowerExprExpecting(a, DYN);
        });
        if (args.every((a) => a.type.kind === "dyn")) {
          const pack: IrExpr = { kind: "dynArrLit", elems: args, ...(spreads.length > 0 ? { spreads } : {}), type: DYN, loc };
          const what: IrExpr = {
            kind: "strLit",
            value: constructedText(expr.expression),
            type: STRING,
            loc,
          };
          fnOwnCounters.construct++;
          fnOwnWhy("construct", expr, expr.expression.getText());
          const made: IrExpr = {
            kind: "libCall",
            fn: "dyn.construct",
            args: [boxed, pack, what],
            type: DYN,
            loc,
          };
          // The bound receiver(s) the construction ignores still ran in
          // Node (the bind expression evaluated them) — keep the effects.
          // A receiver SPELLED without effects (`null`, `this`, a name, a
          // literal) has none to keep, and re-lowering one in statement
          // position is not even well-formed (a bare `null` is a unitLit
          // with no union to wrap it).
          const effectful = (bound?.thisArgs ?? []).filter((t) => !effectFreeSpelling(t));
          if (effectful.length === 0) return made;
          return {
            kind: "seqExpr",
            stmts: effectful.map((t) => ({
              kind: "exprStmt" as const,
              expr: L.lowerExpr(t),
              loc,
            })),
            result: made,
            type: DYN,
            loc,
          };
        }
      }
    }
    // Declared-but-unlowered stdlib classes (fallback surface: the
    // http/https Agent): the fence points at the lowered shapes instead
    // of the generic construction rejection.
    {
      const STDLIB_CTOR_HINTS: Record<string, string | undefined> = {
        Agent:
          "constructing an http Agent through an indirect class binding (spell the construction on the module binding — new http.Agent(...)/new https.Agent(...) or the named Agent import — which lowers to the Agent handle)",
      };
      const ctorName = ts.isIdentifier(expr.expression)
        ? expr.expression
        : ts.isPropertyAccessExpression(expr.expression) && ts.isIdentifier(expr.expression.name)
          ? expr.expression.name
          : null;
      if (ctorName !== null) {
        const raw = L.checker.getSymbolAtLocation(ctorName);
        const sym = raw && raw.flags & ts.SymbolFlags.Alias ? L.checker.getAliasedSymbol(raw) : raw;
        const hint = sym && L.isStdlibSymbol(sym) ? own(STDLIB_CTOR_HINTS, sym.name) : undefined;
        if (hint !== undefined) {
          L.unsupported("SC1090", expr, hint);
        }
      }
    }
    L.unsupported("SC1090", expr, "constructing values other than classes declared in the program");
  }

/** `(t: <tuple record>) => elem[]` — each tuple position read off the
   * parameter (so the SOURCE evaluates once at the call) and pushed into
   * a fresh array, in position order. Interned per (tuple, element) pair
   * like the map drain helpers. */
  function buildTupleToArrayFn(L: Lowerer, name: string,
    tupleT: IrType & { kind: "record" },
    arity: number,
    elemT: IrType,
    loc: SrcLoc,): IrFunction {
    const outT = arrayOf(elemT);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const body: IrStmt[] = [
      { kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: outT, loc }, loc },
    ];
    for (let i = 0; i < arity; i++) {
      const read: IrExpr = {
        kind: "recordGet",
        obj: ref("t.0", tupleT),
        shapeId: tupleT.shapeId,
        field: String(i),
        type: elemT,
        loc,
      };
      body.push({
        kind: "exprStmt",
        expr: { kind: "arrIntrinsic", method: "push", receiver: ref("out.0", outT), args: [read], type: F64, loc },
        loc,
      });
    }
    body.push({ kind: "return", value: ref("out.0", outT), loc });
    void L;
    return {
      name,
      params: [{ localId: "t.0", name: "t", type: tupleT }],
      returnType: outT,
      locals: [
        { id: "t.0", name: "t", type: tupleT, mutable: true },
        { id: "out.0", name: "out", type: outT, mutable: false },
      ],
      body,
      loc,
    };
  }

/** A getter/setter invocation over an accessor target's receiver — the
   * same whole-program devirtualization as method calls: a virtualCall
   * when some strict subclass of the receiver's static class overrides
   * this HALF of the accessor (get and set devirtualize independently),
   * a direct call of the nearest declaration otherwise. */
  export function accessorCall(L: Lowerer, className: string,
    member: string,
    obj: IrExpr,
    extraArgs: IrExpr[],
    ret: IrType,
    loc: SrcLoc,): IrExpr {
    const info = L.classes.get(className);
    if (!info) throw new Error(`lowerer bug: accessor call on unknown class ${className}`);
    const found = L.findMethodOn(info, member);
    if (!found) throw new Error(`lowerer bug: no ${member} on ${className}`);
    // The abstract direct-call fence, accessor form (see
    // lowerObjectMethodCall): an abstract accessor with no concrete
    // override below has no implementation for a direct call to target.
    if (found.sig.abstract === true && !L.overrideBelow(info, member)) {
      L.pushDiag(
        unsupportedDiag(
          "SC1090",
          loc,
          `${member.startsWith("get:") ? "reads" : "writes"} of the abstract accessor '${member.slice(4)}' with no concrete implementation below the receiver's static class`,
        ),
      );
      throw new PoisonError();
    }
    if (L.overrideBelow(info, member)) L.noteVirtualEdge(info, member);
    else L.noteEdge(`%${found.declarer.def.name}.${member}`);
    if (L.overrideBelow(info, member)) {
      return {
        kind: "virtualCall",
        className: info.def.name,
        method: member,
        args: [L.upcastTo(obj, info.def.name), ...extraArgs],
        type: ret,
        loc,
      };
    }
    return {
      kind: "call",
      callee: `%${found.declarer.def.name}.${member}`,
      args: [L.upcastTo(obj, found.declarer.def.name), ...extraArgs],
      type: ret,
      loc,
    };
  }

/** The generic function-like INITIALIZER behind a class FIELD —
 * `time = async <T>(...) => {...}` or `= function g<T>(...) {...}`
 * (parens stripped): bindingGenericFnNodeOf's shape rule, member form.
 * Null when the field isn't that shape. */
/** True when `new Array<T>(n)` initializes a binding whose very next
 * statement is a counting loop that writes EVERY index — the spelling the
 * `.fill(v)` exception already admits, written as a loop:
 *
 *   const t = new Array<number>(256)
 *   for (let i = 0; i < 256; i += 1) { ...; t[i] = c }
 *
 * Then no slot is readable before it is written, which is the whole reason
 * scalars are otherwise refused (their absent value would read 0 where Node
 * reads undefined). Everything the proof needs is checked, and anything
 * outside it declines:
 *
 *   - the loop runs 0..n-1 by ones, over the SAME length expression (compared
 *     by source text, so `addresses.length` matches `addresses.length` and
 *     nothing else);
 *   - EVERY path that finishes an iteration assigns `a[i]` before it does
 *     (fillWalk below). A branch that writes the slot and then `continue`s
 *     has finished its iteration honestly; a branch that reaches a
 *     `continue` without writing has left a readable hole, and declines;
 *   - the body mentions `a` nowhere but the left-hand side of those writes,
 *     and no right-hand side reads it back;
 *   - the body has no break/return, which could leave the TAIL unwritten
 *     with the array still reachable, and no LABELLED continue, which can
 *     abandon an outer loop the same way. */
/** `a[i] = <rhs>` as a whole statement, for the array named `aName` at the
 * loop variable named `iName`. `=` only: a compound assignment READS the slot
 * first, which is the very thing the proof exists to prevent. */
function isFillWrite(s: ts.Statement, aName: string, iName: string): s is ts.ExpressionStatement {
  return (
    ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) &&
    s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isElementAccessExpression(s.expression.left) &&
    ts.isIdentifier(s.expression.left.expression) &&
    s.expression.left.expression.text === aName &&
    ts.isIdentifier(s.expression.left.argumentExpression) &&
    s.expression.left.argumentExpression.text === iName
  );
}

/** The definite-assignment walk behind the counting-loop proof.
 *
 * `written` is "the slot `a[i]` has been assigned on every path that reached
 * here"; `flowsOut` is false when NO path reaches the end of this statement
 * list (they all left through `continue`, each having written first). Null is
 * a decline, and every shape the walk does not understand declines.
 *
 * The shape this exists for is the guarded fill, which the one-top-level-write
 * rule could not see:
 *
 *   for (let i = 0; i < ids.length; i += 1) {
 *     const hit = cache.get(ids[i])
 *     if (!hit) { out[i] = null; continue }
 *     if (hit.expiresAt <= now) { cache.delete(ids[i]); out[i] = null; continue }
 *     out[i] = { secret: hit.secret, jid: hit.jid }
 *   }
 *
 * Three writes on three paths, and the union of the paths is still every
 * index. What must NOT pass is a `continue` that skips the write, or a
 * `break`/`return` that leaves the tail of the array unwritten while the
 * array is still reachable -- both leave a hole a later read can observe, and
 * for a SCALAR element a hole reads 0 where Node reads undefined. */
function fillWalk(
  stmts: readonly ts.Statement[],
  aName: string,
  iName: string,
  written = false,
  writes?: ts.Expression[],
): { written: boolean; flowsOut: boolean } | null {
  let w = written;
  for (const s of stmts) {
    if (ts.isBlock(s)) {
      const r = fillWalk(s.statements, aName, iName, w, writes);
      if (r === null) return null;
      if (!r.flowsOut) return { written: true, flowsOut: false };
      w = r.written;
      continue;
    }
    if (isFillWrite(s, aName, iName)) {
      // The right-hand side must not read the array back.
      if (mentionsIdentifier((s.expression as ts.BinaryExpression).right, aName)) return null;
      writes?.push((s.expression as ts.BinaryExpression).right);
      w = true;
      continue;
    }
    if (ts.isContinueStatement(s)) {
      // The slot has to be written BEFORE the iteration is abandoned, and a
      // labelled continue may abandon an outer loop entirely.
      if (!w || s.label !== undefined) return null;
      return { written: true, flowsOut: false };
    }
    if (ts.isIfStatement(s)) {
      if (mentionsIdentifier(s.expression, aName)) return null;
      const t = fillWalk([s.thenStatement], aName, iName, w, writes);
      if (t === null) return null;
      const e =
        s.elseStatement === undefined
          ? { written: w, flowsOut: true }
          : fillWalk([s.elseStatement], aName, iName, w, writes);
      if (e === null) return null;
      if (!t.flowsOut && !e.flowsOut) return { written: true, flowsOut: false };
      if (!t.flowsOut) { w = e.written; continue; }
      if (!e.flowsOut) { w = t.written; continue; }
      w = t.written && e.written;
      continue;
    }
    // Anything else keeps the rule the proof has always had: it may not touch
    // the array, and it may not cut the loop short. `throw` is admitted
    // exactly as it was before this walk existed -- it unwinds the frame
    // rather than continuing to read the array.
    if (mentionsIdentifier(s, aName)) return null;
    if (hasLoopJump(s)) return null;
  }
  return { written: w, flowsOut: true };
}

function fullFillLoopFollows(expr: ts.NewExpression): boolean {
  const ok = fullFillLoopWrites(expr) !== null;
  if (ok) noteFillLoopProof(expr);
  return ok;
}

/** The counting-loop proof itself, handing back the RIGHT-HAND SIDES of the
 * writes it admitted. `fullFillLoopFollows` is this, asked as a yes/no.
 *
 * The RHS list is what newArrayFillElemType reads to give an UNANNOTATED
 * `new Array(n)` an element type. Nothing else changed about the proof: the
 * same shapes pass, the same shapes decline, and the counter still ticks
 * once per admitted site, so SCRIPTC_FILLLOOP_WHY reads exactly as before. */
function fullFillLoopWrites(expr: ts.NewExpression): ts.Expression[] | null {
  const lenArg = expr.arguments?.[0];
  if (!lenArg) return null;
  const decl = expr.parent;
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return null;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1) return null;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt)) return null;
  const owner = stmt.parent as ts.Node & { statements?: readonly ts.Statement[] };
  const stmts = owner.statements;
  if (!stmts) return null;
  const at = stmts.indexOf(stmt);
  const loop = at >= 0 ? stmts[at + 1] : undefined;
  if (!loop || !ts.isForStatement(loop)) return null;

  // for (let i = 0; i < <same length>; i += 1 | i++)
  const init = loop.initializer;
  if (!init || !ts.isVariableDeclarationList(init) || init.declarations.length !== 1) return null;
  const iDecl = init.declarations[0]!;
  if (!ts.isIdentifier(iDecl.name) || !iDecl.initializer) return null;
  if (iDecl.initializer.kind !== ts.SyntaxKind.NumericLiteral || iDecl.initializer.getText() !== "0") return null;
  const iName = iDecl.name.text;
  const cond = loop.condition;
  if (!cond || !ts.isBinaryExpression(cond) ||
      cond.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
      !ts.isIdentifier(cond.left) || cond.left.text !== iName ||
      cond.right.getText() !== lenArg.getText()) {
    return null;
  }
  const inc = loop.incrementor;
  if (!inc) return null;
  const byOne =
    (ts.isPostfixUnaryExpression(inc) && inc.operator === ts.SyntaxKind.PlusPlusToken &&
      ts.isIdentifier(inc.operand) && inc.operand.text === iName) ||
    (ts.isBinaryExpression(inc) && inc.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
      ts.isIdentifier(inc.left) && inc.left.text === iName && inc.right.getText() === "1");
  if (!byOne) return null;

  // The body: every path that finishes an iteration writes `a[i]` first.
  const body = loop.statement;
  const bodyStmts: readonly ts.Statement[] = ts.isBlock(body) ? body.statements : [body];
  const aName = decl.name.text;
  const writes: ts.Expression[] = [];
  const walked = fillWalk(bodyStmts, aName, iName, false, writes);
  if (walked === null) return null;
  if (walked.flowsOut && !walked.written) return null;
  return writes;
}

/** The counter tick, kept OUT of fullFillLoopWrites on purpose: an
 * unannotated `new Array(n)` asks the proof TWICE — once through
 * newArrayFillElemType for the element type, once through
 * fullFillLoopFollows for the absent-slot gate — and a counter inside the
 * proof would report one site as two. fullFillLoopFollows runs exactly once
 * per site that reaches the gate, on both the annotated and the inferred
 * path, so the tick belongs here and the SCRIPTC_FILLLOOP_WHY probe keeps
 * the meaning its own comment gives it: how many SITES the proof admitted. */
function noteFillLoopProof(expr: ts.NewExpression): void {
  fullFillLoopProofs++;
  if (process.env["SCRIPTC_FILLLOOP_WHY"] !== undefined) {
    const decl = expr.parent;
    const aName = ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : "?";
    console.error(
      `[fillloopwhy] #${fullFillLoopProofs} ${expr.getSourceFile().fileName}:` +
        `${expr.getSourceFile().getLineAndCharacterOfPosition(expr.getStart()).line + 1} ${aName}`,
    );
  }
}

/** The `.fill(v)` call a `new Array(n)` is the WHOLE-RANGE receiver of (the
 * one-argument form, nothing narrowing the write), or null. */
function wholeFillCallOf(expr: ts.NewExpression): ts.CallExpression | null {
  if (!ts.isPropertyAccessExpression(expr.parent) || expr.parent.name.text !== "fill") return null;
  if (!ts.isCallExpression(expr.parent.parent) || expr.parent.parent.expression !== expr.parent) return null;
  return expr.parent.parent.arguments.length === 1 ? expr.parent.parent : null;
}

/** The element type of an UNANNOTATED `new Array(n)` that the counting-loop
 * proof admits, read off the writes the proof already collected.
 *
 *   const distributions = new Array(participants.length)
 *   for (let index = 0; index < participants.length; index += 1) {
 *     distributions[index] = { groupId, sender: participants[index], … }
 *   }
 *
 * is zapo's `signal/group/SenderKeyManager.ts:185`, and tsc types it
 * `any[]`: `new Array(n)` is not one of the initializers TS's evolving-array
 * analysis follows, so no element type exists to map and the site reported
 * three diagnostics in one host function — SC2011 on the `any[]`
 * declaration, SC1090 on the element write beneath it, and SC2004 on the
 * use of the blocked binding.
 *
 * The proof this reuses is strictly stronger than an inference would need:
 * it already establishes that the very next statement is a counting loop
 * over the SAME length expression, that every path finishing an iteration
 * writes `a[i]` first, and that nothing else in the body touches `a`. So
 * the writes ARE the array's contents, exhaustively, and their common type
 * is the element type — not a guess about it.
 *
 * Nothing is widened or invented. Every write must map, and they must all
 * map to the SAME IR type (typeEquals): two writes of different shapes name
 * no single element type, and inventing a union for them would build a
 * representation the source never asked for. That is a decline, and the
 * existing `any[]` diagnostic stands.
 *
 * The absent-slot question is NOT re-answered here — the caller's own
 * `absent` gate runs after this and keeps the ratified stance (SEMANTICS.md
 * 46). This decides only WHICH element type, never whether holes are
 * readable. */

function newArrayFillElemType(L: Lowerer, expr: ts.NewExpression): (IrType & { kind: "array" }) | null {
  const writes = fullFillLoopWrites(expr);
  if (writes === null || writes.length === 0) return null;
  let elem: IrType | null = null;
  for (const w of writes) {
    const t = L.mapTypeOf(L.typeOf(w));
    if (t === null) return null;
    if (elem === null) elem = t;
    else if (!typeEquals(elem, t)) return null;
  }
  return elem === null ? null : (arrayOf(elem) as IrType & { kind: "array" });
}

/** SCRIPTC_FILLLOOP_WHY probe: how many `new Array(n)` sites the
 * counting-loop proof admitted. Read in the SAME run as the trap count —
 * "nothing changed" and "the branch never ran" are otherwise the same
 * observation. */
let fullFillLoopProofs = 0;

/* ── the RESERVE / PREFIX-FILL / TRUNCATE idiom ───────────────────────────
 *
 * The counting-loop proof above answers "every slot is written". This one
 * answers the OTHER way a program keeps a scalar hole from ever being read:
 * it reserves an upper bound, fills a PREFIX under its own counter, and then
 * throws the unwritten tail away with `a.length = counter`.
 *
 *   const prepareTargetIndices = new Array<number>(missingIndices.length)
 *   const preparePromises      = new Array<Promise<...>>(missingIndices.length)
 *   let prepareCount = 0
 *   const missingBundleTargets: { jid: string; reason: string }[] = []
 *   for (let index = 0; index < missingIndices.length; index += 1) {
 *     ...
 *     if (!batchResult?.bundle) { missingBundleTargets.push(...); continue }
 *     ...
 *     prepareTargetIndices[prepareCount] = targetIndex
 *     preparePromises[prepareCount]      = ...
 *     prepareCount += 1
 *   }
 *   if (prepareCount === 0) { return collectResolvedTargets() }
 *   prepareTargetIndices.length = prepareCount
 *
 * That is zapo's `src/signal/session/resolver.ts` verbatim, and the reason it
 * needs its own proof is that the counting-loop proof cannot see it: the
 * writes are indexed by the COUNTER and not by the loop variable, and the
 * body's `continue` is the whole point rather than a reason to decline.
 *
 * The two sites it unblocks are a PAIR and are proven together on purpose --
 * `new Array<number>(N)` at the reserve and `a.length = c` at the truncation
 * are the same fact stated twice, and admitting either alone would leave a
 * readable scalar hole. Both entry points below run THIS function, and both
 * require it to name the very node they are lowering.
 *
 * The invariant, and where each clause of the proof buys it:
 *
 *   I.  Every slot in [0, c) has been written.
 *       `c` starts at 0 (C2) and its ONLY mutation is the `c += 1` that is
 *       the LAST statement of the loop body (C5, C6), reached only by falling
 *       out of the bottom of the body, which is only possible after the
 *       straight-line run of `a[c] = ...` writes that precedes it (C7). So
 *       the slot the counter is about to leave behind was written on that
 *       same pass. A `continue` above the first write abandons the iteration
 *       WITHOUT advancing c, which preserves I rather than breaking it.
 *
 *   II. c <= N, so the write index is always in range and the truncation is
 *       always a SHRINK.
 *       The loop is the counting form over the SAME length expression (C4),
 *       its variable is never reassigned in the body (C8), and the root of
 *       that length expression is never mutated between the reserve and the
 *       truncation (C3) -- so the trip count is exactly N and c advances at
 *       most once per trip. At the write in trip k, c <= k <= N-1.
 *
 *   III. No hole is READ before the truncation.
 *       `a` is mentioned nowhere between the reserve and the loop, nowhere in
 *       the loop but as the receiver of those writes, and nowhere between the
 *       loop and the truncation (C1, C7, C9). `a` is a `const` declared AT
 *       the reserve, so nothing earlier can hold it, and it is not exported,
 *       so nothing outside the module body can read it through the window.
 *       After the truncation the array has length c and, by I, no hole at all.
 *
 * II's "the trip count is exactly N" needs one clause the straight-line scans
 * cannot supply, and C10 is it: a function created elsewhere in the enclosing
 * body and invoked from inside the loop -- a callback, anything across an
 * `await` -- is invisible to a statement scan, and one that pushed to the
 * bound's array would make the loop outrun the reserved length and turn the
 * truncation into a GROW. So no function in the enclosing body may mention
 * the bound's root at all.
 *
 * Anything at all outside that shape DECLINES and keeps both fences. A
 * decline costs a diagnostic that was already there; a wrong admit costs a
 * scalar 0 read where Node reads undefined, which is the wrong-answer shape
 * this whole gate exists to prevent. */

/** `<ident>[<ident>] = rhs` as a top-level statement: the prefix write. */
function prefixWriteOf(s: ts.Statement, idxName: string): ts.BinaryExpression | null {
  if (!ts.isExpressionStatement(s)) return null;
  const e = s.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  if (!ts.isElementAccessExpression(e.left) || e.left.questionDotToken) return null;
  if (!ts.isIdentifier(e.left.expression)) return null;
  if (!ts.isIdentifier(e.left.argumentExpression) || e.left.argumentExpression.text !== idxName) return null;
  return e;
}

/** `c += 1;` / `c++;` as a statement -- the counter tick, and the name it
 * ticks. Prefix `++c` and `c = c + 1` are equally sound and equally declined:
 * the narrower the spelling the smaller the surface, and a decline is free. */
function counterTickName(s: ts.Statement): string | null {
  if (!ts.isExpressionStatement(s)) return null;
  const e = s.expression;
  if (ts.isPostfixUnaryExpression(e) && e.operator === ts.SyntaxKind.PlusPlusToken && ts.isIdentifier(e.operand)) {
    return e.operand.text;
  }
  if (
    ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
    ts.isIdentifier(e.left) && e.right.getText() === "1"
  ) {
    return e.left.text;
  }
  return null;
}

/** `let <name> = 0;` as a single-declaration statement. */
function isLetZeroDecl(s: ts.Statement, name: string): boolean {
  if (!ts.isVariableStatement(s)) return false;
  const list = s.declarationList;
  if (list.declarations.length !== 1) return false;
  if ((list.flags & ts.NodeFlags.Let) === 0) return false;
  const d = list.declarations[0]!;
  return (
    ts.isIdentifier(d.name) && d.name.text === name &&
    d.initializer !== undefined && d.initializer.kind === ts.SyntaxKind.NumericLiteral &&
    d.initializer.getText() === "0"
  );
}

/** Every REFERENCE to `name` under `node` -- the same "a property NAME binds
 * nothing" rule mentionsIdentifier uses, but handing back the nodes so the
 * caller can say which positions it will accept. */
function referencesTo(node: ts.Node, name: string): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n)) {
      walk(n.expression);
      return;
    }
    if (ts.isIdentifier(n)) {
      if (n.text === name) out.push(n);
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return out;
}

/** Is this reference the target of a write -- an assignment's left-hand side,
 * or the operand of `++`/`--`? Element and property paths rooted at it count:
 * `a[i] = v` and `a.f = v` both mutate what `a` names. */
function isWriteTarget(id: ts.Identifier): boolean {
  let n: ts.Node = id;
  let p = n.parent;
  while (
    p !== undefined &&
    ((ts.isPropertyAccessExpression(p) && p.expression === n) ||
      (ts.isElementAccessExpression(p) && p.expression === n))
  ) {
    n = p;
    p = n.parent;
  }
  if (p === undefined) return false;
  if (ts.isBinaryExpression(p) && p.left === n) {
    const k = p.operatorToken.kind;
    return k === ts.SyntaxKind.EqualsToken || COMPOUND_ASSIGN_KINDS.has(k);
  }
  return (
    (ts.isPostfixUnaryExpression(p) || ts.isPrefixUnaryExpression(p)) &&
    (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
  );
}

const COMPOUND_ASSIGN_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.PercentEqualsToken, ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken, ts.SyntaxKind.CaretEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Any assignment to `name` (or through it) under `node`. */
function assignsIdentifier(node: ts.Node, name: string): boolean {
  return referencesTo(node, name).some(isWriteTarget);
}

/** Could `name`'s VALUE change under `node`? Written to, incremented, handed
 * to a method of its own (`xs.push(...)`), or simply used as a bare value --
 * the last one because a reference that escapes can be mutated out of sight.
 * A pure read through a member or an index (`xs.length`, `xs[i]`) is not a
 * mutation, and those are the two spellings the bound is read through. */
function mayMutateIdentifier(node: ts.Node, name: string): boolean {
  if (name === "") return false;
  for (const id of referencesTo(node, name)) {
    if (isWriteTarget(id)) return true;
    const p = id.parent;
    if (p !== undefined && ts.isPropertyAccessExpression(p) && p.expression === id) {
      const gp = p.parent;
      if (gp !== undefined && ts.isCallExpression(gp) && gp.expression === p) return true; // xs.push(...)
      continue; // xs.length
    }
    if (p !== undefined && ts.isElementAccessExpression(p) && p.expression === id) continue; // xs[i]
    return true; // the bare reference escapes
  }
  return false;
}

/** Does any FUNCTION inside `root` mention `name`?
 *
 * The statement scans in the proof below are straight-line: they see what the
 * code between the reserve and the truncation does, and nothing else. A
 * function created somewhere else in the same enclosing body and invoked from
 * inside the loop -- a callback, or anything reached across an `await` --
 * would not appear in them at all, and if it pushed to the array the bound is
 * read from, the trip count would exceed the reserved length and the
 * truncation would GROW. Asking that no function so much as mentions the
 * bound's root is more than that argument needs and is free: zapo's
 * `missingIndices` is pushed only by a plain `for` at the same level, and is
 * captured by nothing. */
function mentionedInsideAnyFunction(root: ts.Node, name: string): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(n)) {
      if (mentionsIdentifier(n, name)) found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(root, walk);
  return found;
}

/** The nearest function body (or the source file) that encloses `n`. */
function enclosingBodyOf(n: ts.Node): ts.Node {
  let p: ts.Node | undefined = n.parent;
  while (p !== undefined && !ts.isFunctionLike(p) && !ts.isSourceFile(p)) p = p.parent;
  return p ?? n.getSourceFile();
}

/** The identifier whose value the bound depends on: `n` for `n`, `xs` for
 * `xs.length`, and "" for a numeric literal (nothing to protect). Anything
 * else has no root this proof can watch, and declines. */
function boundRootOf(lenArg: ts.Expression): string | null {
  if (lenArg.kind === ts.SyntaxKind.NumericLiteral) return "";
  if (ts.isIdentifier(lenArg)) return lenArg.text;
  if (
    ts.isPropertyAccessExpression(lenArg) && !lenArg.questionDotToken &&
    lenArg.name.text === "length" && ts.isIdentifier(lenArg.expression)
  ) {
    return lenArg.expression.text;
  }
  return null;
}

/** The proof. Answers the `a.length = c` STATEMENT that truncates the array
 * `expr` reserves, or null. Naming the statement is what lets the two entry
 * points agree: the `.length` site asks "is the statement I am lowering the
 * one this proof named", so neither site can be admitted by a proof about a
 * different statement. */
function prefixFillTruncationOf(expr: ts.NewExpression | ts.CallExpression): ts.ExpressionStatement | null {
  const lenArg = expr.arguments?.[0];
  if (!lenArg || (expr.arguments?.length ?? 0) !== 1) return null;

  // C1: `const a = new Array(N);` alone in its statement, in a statement list.
  const decl = expr.parent;
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return null;
  if (decl.initializer !== expr) return null;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1) return null;
  if ((list.flags & ts.NodeFlags.Const) === 0) return null;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt)) return null;
  // An EXPORTED binding is readable from outside this module body, and a
  // circular import can read it while the body is still running -- which is
  // exactly the window between the reserve and the truncation.
  if (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return null;
  const owner = stmt.parent as ts.Node & { statements?: readonly ts.Statement[] };
  const stmts = owner.statements;
  if (!stmts) return null;
  const at = stmts.indexOf(stmt);
  if (at < 0) return null;
  const aName = decl.name.text;

  // C3 (first half): the bound must have a root this proof can watch, and no
  // function anywhere in the enclosing body may touch it (C10).
  const nRoot = boundRootOf(lenArg);
  if (nRoot === null || nRoot === aName) return null;
  if (nRoot !== "" && mentionedInsideAnyFunction(enclosingBodyOf(stmt), nRoot)) return null;

  // C1 (second half): the first `for` after the reserve is the fill loop, and
  // nothing before it touches the array or the bound.
  let loopIdx = -1;
  for (let k = at + 1; k < stmts.length; k++) {
    const s = stmts[k]!;
    if (ts.isForStatement(s)) { loopIdx = k; break; }
    if (mentionsIdentifier(s, aName)) return null;
    if (mayMutateIdentifier(s, nRoot)) return null;
  }
  if (loopIdx < 0) return null;
  const loop = stmts[loopIdx] as ts.ForStatement;

  // C4: `for (let i = 0; i < <the SAME length expression>; i += 1 | i++)`.
  const init = loop.initializer;
  if (!init || !ts.isVariableDeclarationList(init) || init.declarations.length !== 1) return null;
  const iDecl = init.declarations[0]!;
  if (!ts.isIdentifier(iDecl.name) || !iDecl.initializer) return null;
  if (iDecl.initializer.kind !== ts.SyntaxKind.NumericLiteral || iDecl.initializer.getText() !== "0") return null;
  const iName = iDecl.name.text;
  const cond = loop.condition;
  if (
    !cond || !ts.isBinaryExpression(cond) ||
    cond.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isIdentifier(cond.left) || cond.left.text !== iName ||
    cond.right.getText() !== lenArg.getText()
  ) {
    return null;
  }
  const inc = loop.incrementor;
  if (!inc) return null;
  const byOne =
    (ts.isPostfixUnaryExpression(inc) && inc.operator === ts.SyntaxKind.PlusPlusToken &&
      ts.isIdentifier(inc.operand) && inc.operand.text === iName) ||
    (ts.isBinaryExpression(inc) && inc.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
      ts.isIdentifier(inc.left) && inc.left.text === iName && inc.right.getText() === "1");
  if (!byOne) return null;

  // C5: the body is a block whose LAST statement is the counter tick.
  const body = loop.statement;
  if (!ts.isBlock(body)) return null;
  const bodyStmts = body.statements;
  if (bodyStmts.length < 2) return null;
  const tick = bodyStmts[bodyStmts.length - 1]!;
  const cName = counterTickName(tick);
  if (cName === null || cName === aName || cName === iName || cName === nRoot) return null;

  // C2: `let c = 0` between the reserve and the loop, unassigned after it.
  let cDeclIdx = -1;
  for (let k = at + 1; k < loopIdx; k++) {
    if (isLetZeroDecl(stmts[k]!, cName)) { cDeclIdx = k; break; }
  }
  if (cDeclIdx < 0) return null;
  for (let k = cDeclIdx + 1; k < loopIdx; k++) if (assignsIdentifier(stmts[k]!, cName)) return null;

  // C7: the array is mentioned in the body only as `a[c] = rhs`, those writes
  // are top-level statements, and from the first of them to the tick the flow
  // is straight-line -- no jump can leave the counter behind un-ticked.
  const aRefs = referencesTo(body, aName);
  if (aRefs.length === 0) return null;
  let firstWriteAt = -1;
  let ownWrites = 0;
  for (let k = 0; k < bodyStmts.length - 1; k++) {
    const w = prefixWriteOf(bodyStmts[k]!, cName);
    if (w === null) continue;
    if (!ts.isIdentifier((w.left as ts.ElementAccessExpression).expression)) continue;
    if (((w.left as ts.ElementAccessExpression).expression as ts.Identifier).text !== aName) continue;
    if (mentionsIdentifier(w.right, aName) || mentionsIdentifier(w.right, cName)) return null;
    ownWrites++;
    if (firstWriteAt < 0) firstWriteAt = k;
  }
  if (ownWrites === 0 || ownWrites !== aRefs.length) return null;
  for (let k = firstWriteAt; k < bodyStmts.length - 1; k++) {
    const s = bodyStmts[k]!;
    if (prefixWriteOf(s, cName) !== null) continue; // a[c]= / other[c]= , both fine
    if (mentionsIdentifier(s, aName) || assignsIdentifier(s, cName) || hasLoopJump(s)) return null;
  }
  // C6: the tick is the counter's only mutation anywhere in the body.
  for (let k = 0; k < bodyStmts.length - 1; k++) if (assignsIdentifier(bodyStmts[k]!, cName)) return null;
  // C8 + C3 (second half): the trip count is what the header says it is.
  if (assignsIdentifier(body, iName)) return null;
  if (mayMutateIdentifier(body, nRoot)) return null;

  // C9: the first thing after the loop that touches the array is the
  // truncation, and nothing before it moves the counter.
  for (let k = loopIdx + 1; k < stmts.length; k++) {
    const s = stmts[k]!;
    if (!mentionsIdentifier(s, aName)) {
      if (assignsIdentifier(s, cName)) return null;
      continue;
    }
    if (!ts.isExpressionStatement(s)) return null;
    const e = s.expression;
    if (
      ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(e.left) && !e.left.questionDotToken &&
      e.left.name.text === "length" && ts.isIdentifier(e.left.expression) &&
      e.left.expression.text === aName &&
      ts.isIdentifier(e.right) && e.right.text === cName
    ) {
      return s;
    }
    return null;
  }
  return null;
}

/** SCRIPTC_PREFIXFILL_WHY probe: which RESERVE sites the prefix-fill proof
 * admitted, and how many.
 *
 * Deduplicated by NODE, and that is not tidiness -- MEASURED: the lowerer
 * asks each site twice (a probe pass and the real one), so a bare counter
 * reported one idiom as two and the first run of this instrument printed 4
 * lines for 2 arrays. An instrument whose number has to be halved before it
 * can be read is an instrument that will be misread. */
let prefixFillProofs = 0;
const prefixFillSeen = new WeakSet<ts.NewExpression>();
function prefixFillTruncateFollows(expr: ts.NewExpression): boolean {
  const t = prefixFillTruncationOf(expr);
  if (t === null) return false;
  if (prefixFillSeen.has(expr)) return true;
  prefixFillSeen.add(expr);
  prefixFillProofs++;
  if (process.env["SCRIPTC_PREFIXFILL_WHY"] !== undefined) {
    const sf = expr.getSourceFile();
    const decl = expr.parent;
    const aName = ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : "?";
    console.error(
      `[prefixfillwhy] #${prefixFillProofs} ${sf.fileName}:` +
        `${sf.getLineAndCharacterOfPosition(expr.getStart()).line + 1} ${aName} ` +
        `truncated at :${sf.getLineAndCharacterOfPosition(t.getStart()).line + 1}`,
    );
  }
  return true;
}

/** The truncation half, for lower-stmts: is `stmt` the `a.length = c` a
 * prefix-fill proof named?
 *
 * The array's declaration is found LEXICALLY, by scanning back through the
 * very statement list the proof requires it to share -- so no checker query,
 * and no chance of resolving to an outer binding a nearer `const` shadows. */
export function isProvenPrefixTruncation(stmt: ts.Statement, arrName: string): boolean {
  const owner = stmt.parent as ts.Node & { statements?: readonly ts.Statement[] };
  const stmts = owner.statements;
  if (!stmts) return false;
  const at = stmts.indexOf(stmt);
  if (at < 0) return false;
  for (let k = at - 1; k >= 0; k--) {
    const s = stmts[k]!;
    if (!ts.isVariableStatement(s)) continue;
    const list = s.declarationList;
    if (list.declarations.length !== 1) continue;
    const d = list.declarations[0]!;
    if (!ts.isIdentifier(d.name) || d.name.text !== arrName) continue;
    const initExpr = d.initializer;
    if (initExpr === undefined || !(ts.isNewExpression(initExpr) || ts.isCallExpression(initExpr))) return false;
    if (!ts.isIdentifier(initExpr.expression) || initExpr.expression.text !== "Array") return false;
    return prefixFillTruncationOf(initExpr) === stmt;
  }
  return false;
}

/** Any reference to `name` anywhere under `node`.
 *
 * A REFERENCE, not any identifier that happens to spell the name: the NAME
 * half of a property access binds nothing, so `this.keys.get(...)` does not
 * mention a local called `keys`. That distinction is what the counting-loop
 * proof above needs — it asks "does the body read the array back", and a
 * same-named FIELD is a different storage location entirely. The receiver
 * half still walks (`keys.get(...)` IS a mention), and an ELEMENT access
 * `obj[keys]` is untouched: its argument is a real reference. */
function mentionsIdentifier(node: ts.Node, name: string): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(n)) {
      walk(n.expression);
      return;
    }
    if (ts.isIdentifier(n) && n.text === name) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}

/** A break/continue/return that could leave the counting loop's tail
 * unwritten. Nested functions are their own control flow and do not count;
 * a nested LOOP's own break does not escape it, but distinguishing that
 * costs more than declining. */
function hasLoopJump(node: ts.Node): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(n)) return;
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n) || ts.isReturnStatement(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}

/** IR kinds whose values coerce WITHOUT running user code. Everything else
 * — a record, a class instance, an array — answers `+` and a template
 * substitution through a `toString`/`valueOf`, which IS user code. */
const INERT_OPERAND_KINDS: ReadonlySet<string> = new Set([
  "f64", "string", "bool", "bigint", "undefinedT", "nullT",
]);

function inertOperand(L: Lowerer, e: ts.Expression): boolean {
  const t = L.mapTypeOf(L.typeOf(e));
  if (!t) return false;
  if (t.kind === "union") {
    const arms = L.unions.get(t.unionId)?.arms;
    return arms !== undefined && arms.every((a) => INERT_OPERAND_KINDS.has(a.kind));
  }
  return INERT_OPERAND_KINDS.has(t.kind);
}

/** An expression that CANNOT run user code: a positive whitelist of
 * identifiers, literals, and the operators that cannot reach a
 * `toString`/`valueOf`.
 *
 * This is the fence that makes bareResetIsDead's window airtight. If
 * nothing between the reset and the constructor's assignment can run user
 * code, then nothing there can READ the instance — including through a
 * `this` the BASE constructor leaked, which is the one escape a
 * this-free-syntax check alone would miss (nobody is running to read it).
 *
 * A whitelist and not a blacklist on purpose: `a + b` and a template
 * substitution LOOK inert and are not — either runs `toString`/`valueOf`
 * on a non-primitive operand — so the coercing forms additionally require
 * operands the IR types as scalars. */
function inertExpr(L: Lowerer, node: ts.Expression): boolean {
  const walk = (e: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) return walk(e.expression);
    if (ts.isAsExpression(e) || ts.isTypeAssertion(e)) return walk(e.expression);
    if (ts.isIdentifier(e)) return true;
    if (ts.isLiteralExpression(e)) return true;
    if (
      e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.NullKeyword
    ) {
      return true;
    }
    if (ts.isObjectLiteralExpression(e)) {
      return e.properties.every((prop) =>
        ts.isPropertyAssignment(prop) && !ts.isComputedPropertyName(prop.name) && walk(prop.initializer));
    }
    if (ts.isArrayLiteralExpression(e)) {
      return e.elements.every((x) => !ts.isSpreadElement(x) && walk(x));
    }
    if (ts.isConditionalExpression(e)) {
      return walk(e.condition) && walk(e.whenTrue) && walk(e.whenFalse);
    }
    if (ts.isBinaryExpression(e)) {
      if (!walk(e.left) || !walk(e.right)) return false;
      const op = e.operatorToken.kind;
      // The logical operators SELECT an operand; they never convert one.
      if (
        op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        return true;
      }
      return inertOperand(L, e.left) && inertOperand(L, e.right);
    }
    if (ts.isPrefixUnaryExpression(e)) {
      if (!walk(e.operand)) return false;
      return e.operator === ts.SyntaxKind.ExclamationToken || inertOperand(L, e.operand);
    }
    if (ts.isTemplateExpression(e)) {
      return e.templateSpans.every((span) => walk(span.expression) && inertOperand(L, span.expression));
    }
    return false;
  };
  return walk(node);
}

/** Is the RESET a bare redeclare performs — `override x: T;` with no
 * initializer, which Node [[Define]]s to undefined right after super()
 * returns — impossible for this program to OBSERVE?
 *
 * It is exactly when no code runs between the reset and the constructor's
 * own assignment of the field. Node's order is: super() → this class's
 * field initializers (the reset among them, in declaration order) → the
 * constructor body. So the window is (a) the field initializers declared
 * AFTER this one and (b) the constructor's top-level statements before
 * the assignment. This proves the window empty of anything that could run:
 *
 *   - a constructor exists, with a body and a top-level `super(...)`
 *     expression statement (the only super form these layouts lower);
 *   - after it, a top-level `this.<name> = <rhs>` with an inert <rhs>;
 *   - every top-level statement between super() and that assignment is
 *     `this.<other> = <rhs>` for some OTHER field, with an inert <rhs>;
 *   - every field initializer declared after this member is inert.
 *
 * Everything else refuses. The rule is syntactic on purpose: an erased
 * reset that the program CAN observe is a silently wrong answer (Node
 * reads undefined, the erased lowering reads whatever the base
 * constructor left), which is worse than the refusal it replaces. */
function bareResetIsDead(L: Lowerer, member: ts.PropertyDeclaration, decl: ts.ClassLikeDeclaration): boolean {
  if (!ts.isIdentifier(member.name)) return false;
  const name = member.name.text;

  // (a) The initializers that run AFTER the reset, in Node's order.
  let seen = false;
  for (const m of decl.members) {
    if (m === member) {
      seen = true;
      continue;
    }
    if (!seen) continue;
    if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && m.initializer && !inertExpr(L, m.initializer)) {
      return false;
    }
  }

  // (b) The constructor's top-level statements up to the assignment.
  const ctor = decl.members.find((m): m is ts.ConstructorDeclaration =>
    ts.isConstructorDeclaration(m) && m.body !== undefined);
  if (!ctor?.body) return false;
  const stmts = ctor.body.statements;
  const superAt = stmts.findIndex((s) =>
    ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) &&
    s.expression.expression.kind === ts.SyntaxKind.SuperKeyword);
  if (superAt < 0) return false;
  for (let i = superAt + 1; i < stmts.length; i++) {
    const s = stmts[i]!;
    if (
      !ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression) ||
      s.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(s.expression.left) ||
      s.expression.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !inertExpr(L, s.expression.right)
    ) {
      return false;
    }
    if (s.expression.left.name.text === name) return true;
  }
  return false;
}

/** Is the reset Node's transform performs for a PARAMETER PROPERTY that
 * redeclares an inherited field impossible to observe? The definitions are
 * hoisted above every declared field and the assignments open the
 * constructor body, so the only code that runs between the reset and the
 * assignment is this class's own instance field initializers. Dead when
 * all of them are inert. */
function paramPropResetIsDead(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  for (const m of decl.members) {
    if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && m.initializer && !inertExpr(L, m.initializer)) {
      return false;
    }
  }
  return true;
}

/** A `static` member — the reset analysis only reasons about instance
 * field initializers (statics run at class-evaluation time, not per
 * construction). */
function isStaticMember(m: ts.ClassElement): boolean {
  return ts.canHaveModifiers(m) &&
    (ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) ?? false);
}

export function genericFieldFnNodeOf(member: ts.PropertyDeclaration): ts.FunctionExpression | ts.ArrowFunction | null {
  if (member.initializer === undefined) return null;
  let init: ts.Expression = member.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (
    (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
    init.typeParameters !== undefined && init.body !== undefined
  ) {
    return init;
  }
  return null;
}

/** `new WeakMap()` / `new WeakSet()` (optionally seeded by one iterable) in a
 * JAVASCRIPT source with no annotation: the dyn-flavored weak box (dynMapNew),
 * whose methods the runtime owns. The seed is an iterable of [key, value]
 * pairs (WeakMap) or of objects (WeakSet). Null for a spread argument, which
 * keeps the fences it had. */
function dynWeakContainer(
  L: Lowerer,
  expr: ts.NewExpression,
  flavor: "weakmap" | "weakset",
  loc: SrcLoc,
): IrExpr | null {
  const args = expr.arguments ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
  if (process.env["SCRIPTC_MAPBOX_WHY"] !== undefined) {
    process.stderr.write(`[mapbox] dyn-flavored ${flavor} at ${loc.file}:${loc.start}\n`);
  }
  const seed = args.length === 1 ? L.lowerExprExpecting(args[0]!, DYN) : undefined;
  return { kind: "dynMapNew", flavor, ...(seed !== undefined ? { seed } : {}), type: DYN, loc };
}

/** Is this type the `Map<any, any>` / `Set<any>` / `WeakMap<WeakKey, any>` /
 * `WeakSet<WeakKey>` (stdlib) that JavaScript's `new Map()` / `new Set()` /
 * `new WeakMap()` / `new WeakSet()` is typed as? Such a value
 * is a dyn-flavored container (dynMapNew), whose box carries the Map/Set
 * method table, so a dyn slot can hold it without losing a member. */
export function isAnyDynContainer(L: Lowerer, t: ts.Type): boolean {
  const sym = t.getSymbol();
  if (
    sym === undefined ||
    (sym.name !== "Map" && sym.name !== "Set" && sym.name !== "WeakMap" && sym.name !== "WeakSet")
  ) {
    return false;
  }
  if (
    !L.checker
      .declarationsOf(sym)
      .some((d) => ts.isInterfaceDeclaration(d) && L.isStdlibFile(d.getSourceFile()))
  ) {
    return false;
  }
  const targs = L.checker.getTypeArguments(t as ts.TypeReference);
  const isAny = (a: ts.Type): boolean => (a.flags & ts.TypeFlags.Any) !== 0;
  // JavaScript's `new WeakMap()` / `new WeakSet()` are typed over `WeakKey`
  // (the lib's key alias), with an `any` value for the map.
  const isWeakKey = (a: ts.Type): boolean => L.checker.typeToString(a) === "WeakKey";
  switch (sym.name) {
    case "Map": return targs.length === 2 && targs.every(isAny);
    case "Set": return targs.length === 1 && isAny(targs[0]!);
    case "WeakMap": return targs.length === 2 && isWeakKey(targs[0]!) && isAny(targs[1]!);
    default: return targs.length === 1 && isWeakKey(targs[0]!);
  }
}

/** Does an EXPLICIT any-typed context (a JSDoc `@type {Map<any, any>}`, a
 * JSDoc cast, or the cast the seed pin wraps around a site) say this
 * `new Map(...)` / `new Set(...)` / `new WeakMap(...)` / `new WeakSet(...)`
 * holds whatever the program stores?
 *
 * The expression's OWN type comes from its seed: `new Map([["a", 1]])` is
 * Map<string, number> whatever the declaration says, because the seed
 * overload pins the type arguments. That inference is a guess Node does not
 * enforce (a later `m.set("b", "x")` is legal), so a context that names
 * `any` outranks it. JavaScript sources only (TypeScript keeps its fence). */
function anyContainerContext(L: Lowerer, expr: ts.NewExpression, name: string): boolean {
  if (!isJsSourceFile(expr.getSourceFile())) return false;
  const args = expr.arguments ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) return false;
  const ctx = L.checker.getContextualType(expr);
  if (ctx === undefined) return false;
  return ctx.getSymbol()?.name === name && isAnyDynContainer(L, ctx);
}

/** `new Map()` / `new Map(iterable)` / `new Set()` / `new Set(iterable)` in a
 * JAVASCRIPT source whose type arguments are ALL `any`: no annotation, no
 * contextual type and no use (inferContainerTypeFromUses) fixed a static key
 * or value type, so a typed ScrMap cannot be built and the container is a
 * dyn-flavored one (dynMapNew: keys and values are dyn boxes, SameValueZero
 * on the value). The constructor's single iterable argument seeds it.
 *
 * Declines (null) for TypeScript sources, which keep their compile-time
 * fence on an `any` key, and for any other argument shape, which keeps the
 * fences it had. TypeScript spelling with an explicit `any` is refused
 * upstream of here, where the type argument is written down. */
function dynAnyContainer(
  L: Lowerer,
  expr: ts.NewExpression,
  tsType: ts.Type,
  flavor: "map" | "set",
  loc: SrcLoc,
  /** The caller already proved an explicit any-typed context
   * (anyContainerContext), so the expression's own type arguments (the
   * seed's inference) are not consulted. */
  forced = false,
  /** A TypeScript `new Set([...])` printed directly (isPrintArgLiteral): the dyn-flavored form is consumed only as a dyn argument. */
  allowTs = false,
): IrExpr | null {
  if (!allowTs && !isJsSourceFile(expr.getSourceFile())) return null;
  const args = expr.arguments ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
  const targs = L.checker.getTypeArguments(tsType as ts.TypeReference);
  if (!forced) {
    if (targs.length !== (flavor === "map" ? 2 : 1)) return null;
    // `any` everywhere, or ELEMENT types that are functions (a Set of the
    // library's global functions, `new Set([setTimeout, clearTimeout])`, is a
    // union of unmappable function types): identity is the closure, which the
    // dyn box compares by (scr_dyn_strict_eq).
    const isFnType = (t: ts.Type): boolean =>
      (t.isUnionType() ? ts.constituentTypes(t) : [t]).every((c) => L.checker.getCallSignatures(c).length > 0);
    if (!targs.every((t) => (t.flags & ts.TypeFlags.Any) !== 0 || isFnType(t))) return null;
  }
  // SCRIPTC_MAPBOX_WHY=1 counts the sites that take the dyn-flavored form.
  if (process.env["SCRIPTC_MAPBOX_WHY"] !== undefined) {
    process.stderr.write(`[mapbox] dyn-flavored ${flavor} at ${loc.file}:${loc.start}\n`);
  }
  let seed: IrExpr | undefined;
  const seedNode = args.length === 1 ? args[0]! : undefined;
  if (
    seedNode !== undefined && ts.isArrayLiteralExpression(seedNode) && targs.some((t) => (t.flags & ts.TypeFlags.Any) === 0) &&
    seedNode.elements.every((e) => !ts.isSpreadElement(e) && !ts.isOmittedExpression(e))
  ) {
    // Function-typed elements: each is boxed on its own, not routed through the
    // array literal's merged element type (a union of different function
    // types is ONE adapted function type there, and the adapter is a fresh
    // closure per element: `has(setTimeout)` would compare unequal).
    const elems = seedNode.elements.map((e) => L.lowerExprExpecting(e, DYN));
    seed = { kind: "dynArrLit", elems, type: DYN, loc };
  } else if (seedNode !== undefined) {
    seed = L.lowerExprExpecting(seedNode, DYN);
  }
  return { kind: "dynMapNew", flavor, ...(seed !== undefined ? { seed } : {}), type: DYN, loc };
}

/** Reorders the inferred fields of a JavaScript class (the entries of `order`
 * with no initializer that the constructor body writes as `this.name = ...`)
 * into the textual order of their first write, in the slots those entries
 * already hold. Declared fields, parameter properties and every field the
 * constructor does not write stay where they are.
 *
 * Declined (the order is left as it was) when it cannot be decided from the
 * text: a field written at two sites with another field's first write between
 * them (`if (c) { this.a = 1; this.b = 2 } else { this.b = 1; this.a = 2 }`
 * lists a, b or b, a depending on `c`). */
const memberCallNames = new WeakMap<ts.Program, ReadonlySet<string>>();

/** The names `n` that some JavaScript file of the program calls as `x.n(arg, ...)`. */
function jsMembersCalledWithArguments(program: ts.Program): ReadonlySet<string> {
  let names = memberCallNames.get(program);
  if (names !== undefined) return names;
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isPropertyAccessExpression(node.expression)) {
      found.add(node.expression.name.text);
    }
    ts.forEachChild(node, visit);
  };
  for (const sf of program.getSourceFiles()) {
    if (!sf.isDeclarationFile && isJsSourceFile(sf)) visit(sf);
  }
  memberCallNames.set(program, (names = found));
  return names;
}

function reorderFieldsByCtorWrites(body: ts.Block, order: ClassInfo["fieldOrder"]): void {
  const writes: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
    if (
      ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left) && n.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isIdentifier(n.left.name)
    ) {
      // the right-hand side runs first
      ts.forEachChild(n.right, walk);
      writes.push(n.left.name.text);
      return;
    }
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(body, walk);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  writes.forEach((name, i) => {
    if (!first.has(name)) first.set(name, i);
    last.set(name, i);
  });
  for (const [name, lo] of first) {
    const hi = last.get(name)!;
    for (let i = lo + 1; i < hi; i++) if (writes[i] !== name) return;
  }
  const slots: number[] = [];
  order.forEach((f, i) => {
    if (f.initializer === undefined && f.redeclared !== true && first.has(f.name)) slots.push(i);
  });
  if (slots.length < 2) return;
  const entries = slots.map((i) => order[i]!);
  const sorted = [...entries].sort((a, b) => first.get(a.name)! - first.get(b.name)!);
  slots.forEach((slot, k) => {
    order[slot] = sorted[k]!;
  });
}

/** True when some statement in the class assigns the literal `null` to `this.<name>` (constructor, method, accessor, arrow). */
function classAssignsNullTo(decl: ts.ClassLikeDeclaration, name: string): boolean {
  let found = false;
  const stack: ts.Node[] = [decl];
  while (stack.length > 0 && !found) {
    const n = stack.pop()!;
    if (
      ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      n.right.kind === ts.SyntaxKind.NullKeyword && ts.isPropertyAccessExpression(n.left) &&
      n.left.expression.kind === ts.SyntaxKind.ThisKeyword && n.left.name.text === name
    ) {
      found = true;
      break;
    }
    n.forEachChild((c) => {
      stack.push(c);
    });
  }
  return found;
}

/** A field some statement of the class assigns the literal null or defines with Object.defineProperty(this, "<name>", ...) (whose value can be
 * anything - pg's hidden password is a string or null): the checker's inferred type cannot be trusted to hold what Node stores. */
function classChangesToAnything(decl: ts.ClassLikeDeclaration, name: string): boolean {
  if (classAssignsNullTo(decl, name)) return true;
  let found = false;
  const stack: ts.Node[] = [decl];
  while (stack.length > 0 && !found) {
    const n = stack.pop()!;
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "defineProperty" &&
      ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "Object" && n.arguments.length === 3 &&
      n.arguments[0]!.kind === ts.SyntaxKind.ThisKeyword && ts.isStringLiteral(n.arguments[1]!) && n.arguments[1]!.text === name
    ) {
      found = true;
      break;
    }
    n.forEachChild((c) => {
      stack.push(c);
    });
  }
  return found;
}

function classSymbolOf(L: Lowerer, decl: ts.ClassLikeDeclaration): ts.Symbol | undefined {
  return decl.name !== undefined ? L.checker.getSymbolAtLocation(decl.name) : undefined;
}

/** `C.prototype` where C is a class declaration: the receiver of a prototype write. */
function isClassPrototypeOf(L: Lowerer, e: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(e) || e.name.text !== "prototype" || !ts.isIdentifier(e.expression)) return false;
  const sym = L.resolveValueSymbol(e.expression);
  const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
  return d !== undefined && ts.isClassDeclaration(d);
}

/** True when `stmt` is `this.x = p` and `p` is an authored-JS parameter
 * defaulted to an empty object literal (`p = {}`), the parameter the param
 * rule types checked-dynamic (lower-calls paramShape). Its checker type is
 * the empty `{}`, which has no members, so a field inferred from it would
 * drop the members callers pass. */
function dynShapedParamRead(L: Lowerer, stmt: ts.Statement): boolean {
  if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return false;
  const rhs = stmt.expression.right;
  // `this.options = {}` itself (ioredis' Commander): a JavaScript object literal is open-ended, and the members other
  // code adds to it (a subclass' `this.options = defaults(...)`, the reads that follow) are what the field holds.
  if (ts.isObjectLiteralExpression(rhs) && rhs.properties.length === 0) return true;
  if (!ts.isIdentifier(rhs)) return false;
  const sym = L.checker.getSymbolAtLocation(rhs);
  const d = sym ? L.checker.valueDeclarationOf(sym) : undefined;
  return d !== undefined && ts.isParameter(d) && isJsSourceFile(d.getSourceFile()) &&
    d.type === undefined && d.dotDotDotToken === undefined && d.initializer !== undefined &&
    ts.isObjectLiteralExpression(d.initializer) && d.initializer.properties.length === 0;
}

/** The callee of a `new` as Node names it: it runs the source with the type syntax erased, so `(f as any)` is `f`. */
function constructedText(callee: ts.Expression): string {
  let e = callee;
  while (ts.isParenthesizedExpression(e) || ts.isAssertionExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e.getText();
}
