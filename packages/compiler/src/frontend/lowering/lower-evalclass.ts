/* Per-evaluation classes: a class EXPRESSION inside a function.
 *
 * JS mints a distinct class at every evaluation: fresh identity, its own
 * captured environment, `instanceof` that tells two evaluations apart. The
 * compiler lowers the class BODY once (one IR class `%E`, one struct layout,
 * its methods and constructor as ordinary module functions) and represents each
 * EVALUATION as an object of a synthetic class `%E.%static` whose fields hold
 * the bindings the body captured:
 *
 *   - the class VALUE (`typeof E`) is that object (type `object:%E.%static`);
 *     identity `===` is the ordinary object-pointer compare, and a value of an
 *     evaluated class never mixes with the immortal `classval` representation of
 *     a top-level class;
 *   - `new V(args)` is `new %E(args..., V)`: the constructor takes the
 *     evaluation as a hidden trailing parameter and stores it in the hidden
 *     instance field `%cls` BEFORE anything else runs (a base constructor may
 *     call an override that reads a captured binding);
 *   - a captured binding read inside the body reads `this.%cls.%capN.<name>`;
 *   - `x instanceof V` is the class test against `%E` plus `x.%cls === V`;
 *   - `V.name` is the class's constant NamedEvaluation name;
 *   - static fields and static methods are fields and methods of the evaluation
 *     object (`this` and the class's own name are the evaluation there), and
 *     constructing the object IS evaluating the class: captures are stored,
 *     then the static initializers run in order.
 *
 * Lifetime (no GC): the evaluation object and the instances are ordinary
 * refcounted heap objects. An instance holds its evaluation (strong), the
 * evaluation holds whatever the body captured. A cycle through a captured
 * value is a cycle among ordinary objects and the existing cycle collector
 * (cycle-capable classes are decided by the type graph) owns it.
 *
 * Covered shapes: no type parameters, decorators, static blocks, static
 * accessors, #private statics or computed names (eval-class-syntax.ts);
 * captures are local bindings that are never written after their initializer
 * and declared before the class. Everything else keeps a NAMED fence. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { BOOL, RUNTIME_EMITTER_CLASS, canBoxClassIntoDyn, CLASS_NO_DYN_NEW, DYN, EVAL_NO_SRC_CLASSES, EVAL_STATIC_CLASSES, F64, IrExpr, IrFunction, IrLocal, IrStmt, IrType, STRING, UNDEFINED_T, VOID, canDynCheckTo, typeEquals } from "../../ir/nodes.js";
import { bindingNeverReassigned } from "./lower-calls.js";
import { locOf } from "../program.js";
import { classSourceText } from "../fn-srctext.js";
import { evalClassSyntaxOk, evalStaticClassName } from "../eval-class-syntax.js";
import { mixinFnShapeOf } from "./lower-mixins.js";
import type { ClassInfo } from "./lower-classes.js";

/** The marker `captures` entry on an evaluated class: its hidden `%cls`
 * field, filled from the constructor's trailing parameter. Never a real
 * symbol. */
export const EVAL_ENV_SYM = { name: "%evalEnv" } as unknown as ts.Symbol;
/** The hidden static-side field holding the evaluation's cached dyn class-value box, and its marker capture. */
export const EVAL_BOX_FIELD = "%box";
const EVAL_BOX_SYM = { name: "%evalBox" } as unknown as ts.Symbol;

/** A class node that is the body of a MIXIN function (lower-mixins.ts keeps
 * those): the mixin machinery owns them, never the evaluated-class one. */
function isMixinClassNode(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  for (let p: ts.Node = decl.parent; !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLike(p)) {
      if (
        (ts.isFunctionDeclaration(p) || ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
        mixinFnShapeOf(L, p)?.classNode === decl
      ) {
        return true;
      }
    }
  }
  return false;
}

/** The type mapper's hook: this class expression is a per-evaluation class. */
export function isEvalClassNode(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  return evalClassSyntaxOk(decl) && !isMixinClassNode(L, decl);
}

export interface EvalClassInfo {
  /** The static-side (per-evaluation) class. */
  staticName: string;
  /** Captured bindings: the symbol, the field on the static side holding its
   * value, and the IR type. */
  caps: { sym: ts.Symbol; field: string; type: IrType }[];
  /** `const K = class {…}`: the binding K is, inside the class body, the
   * class itself (never rebound), so a read of it is not a capture. */
  selfAlias?: ts.Symbol;
  /** The generic-instantiation context the class collected under; a second
   * instantiation of the enclosing function with different bindings could
   * need a different layout and keeps a fence. */
  context: string;
}

const LOCAL_SCOPE_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.Block, ts.SyntaxKind.CaseBlock, ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ForStatement, ts.SyntaxKind.ForInStatement, ts.SyntaxKind.ForOfStatement,
]);

/** The local bindings a class expression's body (and heritage) reads, in order
 * of first appearance, every unsupported shape a named fence. */
function evalClassCaptures(L: Lowerer, expr: ts.ClassExpression): { caps: ts.Symbol[]; selfAlias?: ts.Symbol } {
  const out: ts.Symbol[] = [];
  const selfSym = expr.name ? L.checker.getSymbolAtLocation(expr.name) : undefined;
  // `const K = class {…}`: K inside the body names this very class.
  let selfAlias: ts.Symbol | undefined;
  {
    let h: ts.Node = expr.parent;
    while (ts.isParenthesizedExpression(h)) h = h.parent;
    if (
      ts.isVariableDeclaration(h) && ts.isIdentifier(h.name) && ts.isVariableDeclarationList(h.parent) &&
      (h.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      selfAlias = L.checker.getSymbolAtLocation(h.name);
    }
  }
  ts.walkPreorder(expr, (n) => {
    if (!ts.isIdentifier(n)) return undefined;
    // Property names and member names are not references.
    const par = n.parent;
    if (
      (ts.isPropertyAccessExpression(par) && par.name === n) ||
      (ts.isQualifiedName(par) && par.right === n) ||
      ((ts.isPropertyAssignment(par) || ts.isPropertyDeclaration(par) || ts.isMethodDeclaration(par) ||
        ts.isGetAccessorDeclaration(par) || ts.isSetAccessorDeclaration(par) || ts.isPropertySignature(par)) && par.name === n) ||
      (ts.isBindingElement(par) && par.propertyName === n)
    ) {
      return undefined;
    }
    const s = L.checker.getSymbolAtLocation(n);
    if (s === undefined || s === selfSym || s === selfAlias || out.includes(s)) return undefined;
    const decls = L.checker.declarationsOf(s);
    if (decls.length === 0) return undefined;
    for (const d of decls) {
      if (d.getSourceFile() !== expr.getSourceFile()) continue;
      if (d.pos >= expr.pos && d.end <= expr.end) continue; // declared inside the class
      if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isTypeParameterDeclaration(d)) continue;
      const isBinding =
        ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isFunctionDeclaration(d) ||
        ts.isClassDeclaration(d) || ts.isBindingElement(d) || ts.isEnumDeclaration(d);
      if (!isBinding) continue; // a property/method symbol: not a binding
      let local = false;
      for (let p: ts.Node | undefined = d.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
        if (ts.isFunctionLike(p) || LOCAL_SCOPE_KINDS.has(p.kind)) { local = true; break; }
        if (ts.isModuleBlock(p)) break;
      }
      if (!local) continue; // module-level binding: reached as a global
      const plain =
        (ts.isVariableDeclaration(d) && ts.isIdentifier(d.name)) ||
        (ts.isParameter(d) && ts.isIdentifier(d.name) && !d.dotDotDotToken) ||
        ts.isFunctionDeclaration(d);
      if (!plain) {
        L.unsupported(
          "SC1090",
          n,
          `class expressions inside functions that capture '${s.name}' (a destructured, rest, class or enum binding — only plain variables, parameters and functions are carried by the per-evaluation class)`,
        );
      }
      if (!ts.isFunctionDeclaration(d)) {
        if (d.pos <= expr.pos && d.end >= expr.end) {
          L.unsupported("SC1090", n, `class expressions inside functions that read '${s.name}' while it is being initialized`);
        }
        if (d.end > expr.pos) {
          L.unsupported(
            "SC1090",
            n,
            `class expressions inside functions that capture '${s.name}' before its declaration (the evaluation copies the binding when the class is created)`,
          );
        }
      }
      if (!bindingNeverReassigned(L, s, d)) {
        L.unsupported(
          "SC1090",
          n,
          `class expressions inside functions that capture '${s.name}', a binding written after its initializer (the per-evaluation class copies each captured binding)`,
        );
      }
      out.push(s);
      break;
    }
    return undefined;
  });
  return { caps: out, ...(selfAlias !== undefined ? { selfAlias } : {}) };
}

/** Collects a class expression that sits inside a function, ON DEMAND: from
 * its evaluation site or from the first type mapping that names it (a use site
 * can lower before the enclosing function's body does). Captured bindings are
 * typed by the checker like a lifted local class's, so no frame is needed;
 * the evaluation site coerces the live value into that field type.
 * Idempotent per node. The static-side class registers alongside. */
export function ensureEvalClass(L: Lowerer, expr: ts.ClassExpression): ClassInfo {
  const cached = L.exprClassInfoByNode.get(expr);
  if (cached) return cached;
  const { caps: capSyms, selfAlias } = evalClassCaptures(L, expr);
  const loc = locOf(expr);
  const className = L.classNamer(expr);
  const staticName = evalStaticClassName(className);
  const caps: EvalClassInfo["caps"] = [];
  capSyms.forEach((s, i) => {
    const csT = L.checker.getTypeOfSymbolAtLocation(s, expr);
    const mapped = L.mapTypeOf(csT) ?? dynFallbackType(L, expr, csT);
    if (!mapped || mapped.kind === "void") L.badType(expr, csT);
    caps.push({ sym: s, field: `%cap${i}.${s.name}`, type: mapped });
  });
  const plan: EvalClassInfo = { staticName, caps, context: L.instantiationContext ?? "", ...(selfAlias !== undefined ? { selfAlias } : {}) };
  L.evalClassPlans.set(expr, plan);
  L.collectClassShapeInner(expr, namedEvaluationNameOf(expr));
  const info = L.classes.get(className);
  if (!info) throw new PoisonError(); // collection poisoned and reported
  info.evalClass = plan;
  // The static side: an ordinary standalone class. Its fields are the
  // captured bindings (hidden, set by the constructor's trailing parameters)
  // then the class's static fields in declaration order; its methods are the
  // static methods, lowered as instance methods whose `this` is the
  // evaluation. Constructing it IS evaluating the class: captures are stored,
  // then the static initializers run in order with `this` = the new class.
  if (
    (info.uncollectedStatics?.size ?? 0) > 0 || (info.staticAccessors?.size ?? 0) > 0 ||
    (info.genericStatics?.size ?? 0) > 0 || (info.staticBlocks?.length ?? 0) > 0
  ) {
    L.unsupported("SC1090", expr, "class expressions inside functions with static accessors, private statics or static blocks");
  }
  const fields = new Map<string, IrType>();
  for (const c of caps) fields.set(c.field, c.type);
  const defFields = caps.map((c) => ({ name: c.field, type: c.type }));
  const fieldOrder: ClassInfo["fieldOrder"] = caps.map((c) => ({ name: c.field, type: c.type, initializer: undefined }));
  // The hidden slot caching the evaluation's ONE dyn class-value box (see evalDynFns / scr_dyn_new_evalclass):
  // two crossings of one evaluation are one JS function object, so they must share one closure (expandos).
  fields.set(EVAL_BOX_FIELD, DYN);
  defFields.push({ name: EVAL_BOX_FIELD, type: DYN });
  fieldOrder.push({ name: EVAL_BOX_FIELD, type: DYN, initializer: undefined });
  for (const sf of info.staticFields) {
    if (fields.has(sf.name)) L.unsupported("SC1090", sf.decl, `a static member '${sf.name}' that shadows a captured binding's slot`);
    fields.set(sf.name, sf.type);
    defFields.push({ name: sf.name, type: sf.type });
    fieldOrder.push({ name: sf.name, type: sf.type, initializer: sf.initializer });
  }
  const methods = new Map<string, import("./lower-classes.js").MethodSig>();
  for (const [name, sm] of info.staticMethods ?? []) {
    if (fields.has(name)) L.unsupported("SC1090", sm.member, `a static method '${name}' that shares its name with a static field`);
    methods.set(name, { params: sm.params, ret: sm.ret });
  }
  const staticInfo: ClassInfo = {
    def: {
      name: staticName,
      jsName: info.def.jsName ?? "",
      evalOf: info.def.name,
      fields: defFields,
      ...(methods.size > 0 ? { methods: [...methods.keys()] } : {}),
      loc,
    },
    fields,
    fieldOrder,
    methods,
    decl: expr,
    ctor: null,
    ctorParams: [],
    base: null,
    subclasses: [],
    throwingSetters: [],
    staticFields: [],
    captures: [...caps.map((c) => ({ sym: c.sym, field: c.field, type: c.type })), { sym: EVAL_BOX_SYM, field: EVAL_BOX_FIELD, type: DYN }],
    evalStaticOf: info,
  };
  // The instance class keeps no static storage: its statics live on the
  // evaluation, so no module global or `%C.static:m` function exists for them.
  info.staticFields = [];
  delete info.staticMethods;
  L.classes.set(staticName, staticInfo);
  EVAL_STATIC_CLASSES.add(staticName);
  // The class value's `prototype` object must be exact, or the class keeps the compile-time refusal into dyn.
  if (classProtoPlan(L, info) === null) EVAL_NO_SRC_CLASSES.add(staticName);
  if (!dynNewDrivable(L, info, true)) CLASS_NO_DYN_NEW.add(staticName);
  // A class value crosses into dyn only when its source text is exact (String(V) prints it): a module Node refuses, a
  // decorated class or a layout the stripper does not reproduce keeps the compile-time refusal.
  if (classSourceText(expr) === null) EVAL_NO_SRC_CLASSES.add(staticName);
  L.exprClassInfoByNode.set(expr, info);
  L.exprClasses.push(info);
  L.onExprClassCollected?.(info);
  L.exprClasses.push(staticInfo);
  L.onExprClassCollected?.(staticInfo);
  return info;
}

/** The type mapper's on-demand hook: collect, swallowing a poison (its
 * diagnostic is recorded; the type then names an unregistered class, the
 * fenced-class story). */
export function evalClassNodeHook(L: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  if (!isEvalClassNode(L, decl)) return false;
  const expr = decl as ts.ClassExpression;
  if (L.exprClassInfoByNode.has(expr) || L.evalClassPlans.has(expr)) return true;
  // While the program's declared classes are still being collected, a base
  // class (an import from another module) may not be registered yet: the type
  // names the class, and the collection happens at the first mapping after
  // the window (or at the evaluation site).
  if (L.collectingClassDecls || !L.classDeclsCollected) return true;
  try {
    ensureEvalClass(L, expr);
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
  }
  return true;
}

import { PoisonError, dynFallbackType } from "./lowerer.js";
import { namedEvaluationNameOf, inheritsBuiltinStreamCtor } from "./lower-classes.js";

/** The expression `class …` evaluates to: a fresh static-side object holding
 * the captured bindings' CURRENT values. */
export function lowerEvalClassExpr(L: Lowerer, expr: ts.ClassExpression, info: ClassInfo): IrExpr {
  const plan = info.evalClass!;
  const loc = locOf(expr);
  const objT: IrType = { kind: "object", className: plan.staticName };
  // The constructor stores the captured values, then runs the static field
  // initializers in order.
  const args = plan.caps.map((c) => {
    const raw = L.capturedBindingRead(c.sym, expr);
    return typeEquals(raw.type, c.type) ? raw : L.coerceInto(expr, raw, c.type);
  });
  args.push({ kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc });
  L.noteEdge(`%${plan.staticName}.constructor`);
  // Every instance descends from an evaluation, so the evaluated class's own constructor is reachable
  // wherever the class is evaluated (a `new V()` through a container element or a dyn box has no site
  // of its own the discovery pass is guaranteed to see).
  L.noteEdge(`%${info.def.name}.constructor`);
  return { kind: "new", className: plan.staticName, args, type: objT, loc };
}

/** `V.length` of a class value: the own constructor's parameters before the first default or rest parameter
 * (a class with no constructor of its own answers 0, like JS's implicit one). */
export function classCtorLength(info: ClassInfo): number {
  const c = info.ctor;
  if (c === null) return 0;
  let n = 0;
  for (const p of c.parameters) {
    if (p.initializer !== undefined || p.dotDotDotToken !== undefined) break;
    n++;
  }
  return n;
}

/** `%C.%dynLen(): number` (a static row, receiver-free) or `%E.%static.%dynLen(this): number`: the value of
 * `V.length` through a dyn class value. */
export function dynLenFn(name: string, length: number, thisT: IrType | null, loc: import("../../ir/nodes.js").SrcLoc): IrFunction {
  const locals: IrLocal[] = thisT === null ? [] : [{ id: "this.0", name: "this", type: thisT, mutable: false }];
  return {
    name,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: F64,
    locals,
    body: [{ kind: "return", value: { kind: "numLit", value: length, type: F64, loc }, loc }],
    loc,
  };
}

/** Can `new` through a dyn class value of `info` be driven by a synthesized `%dynNew`? The structural conditions
 * dynStaticFns / evalDynFns apply, plus the check of every constructor parameter type. */
export function dynNewDrivable(L: Lowerer, info: ClassInfo, evaluated: boolean): boolean {
  const getRec = (id: string) => L.shapes.get(id);
  const getUni = (id: string) => L.unions.get(id);
  if (info.def.abstract === true || info.generic) return false;
  if (!evaluated) {
    if (info.protoClass === true || info.captures !== undefined) return false;
    // A ctor-less Error chain is driven by the message rule (see dynStaticFns); an inherited emitter or stream
    // constructor takes options no dyn row models.
    if (L.inheritsBuiltinEmitterCtor(info) || inheritsBuiltinStreamCtor(L, info)) return false;
  }
  return info.ctorParams.every(
    (p) =>
      (p.mode === "required" || p.mode === "omittable" || p.mode === "rest" || p.mode === "dynRest") &&
      (p.type.kind === "dyn" || canDynCheckTo(p.type, getRec, getUni) || checkableWithoutUrl(L, p.type) !== null),
  );
}

/** The OWN method names of a class's `prototype` object (what `V.prototype` carries beside `constructor`), or null when this
 * build cannot state that object exactly: async and generator
 * methods (no dyn row), symbol-named members, a runtime-provided or inexact base. */
export function classProtoPlan(L: Lowerer, info: ClassInfo): string[] | null {
  if (info.decl === null || info.protoClass === true || info.builtinError === true || info.builtinEmitter === true ||
      info.builtinStream !== undefined || info.def.runtime === true) return null;
  for (let b = info.base; b !== null; b = b.base) if (b.builtinStream !== undefined) return null;
  const own = new Set<string>();
  // Members classMethodMembers does not yield (async and generator methods have no member row) or names it cannot resolve.
  for (const m of info.decl.members) {
    if (!ts.isMethodDeclaration(m) && !ts.isGetAccessorDeclaration(m) && !ts.isSetAccessorDeclaration(m)) continue;
    if ((ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) continue;
    if (ts.isComputedPropertyName(m.name)) return null;
    if (ts.isMethodDeclaration(m) && (m.asteriskToken !== undefined || (ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.AsyncKeyword))) return null;
  }
  for (const { mName, member } of L.classMethodMembers(info)) {
    if (mName.startsWith("#")) continue;
    if (mName.startsWith("sym:") || mName.startsWith("%")) return null;
    if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
      own.add(ts.isGetAccessorDeclaration(member) ? `get:${mName.replace(/^(get|set):/, "")}` : `set:${mName.replace(/^(get|set):/, "")}`);
      continue;
    }
    if (ts.isMethodDeclaration(member)) {
      if (member.asteriskToken !== undefined) return null;
      if ((ts.getModifiers(member) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
    }
    own.add(mName);
  }
  if (info.base !== null && info.base.def.name !== "%Error" && info.base.def.name !== RUNTIME_EMITTER_CLASS) {
    if (!canBoxClassIntoDyn(info.base.def.name) || info.base.evalStaticOf !== undefined || info.base.evalClass !== undefined) return null;
    if (classProtoPlan(L, info.base) === null) return null;
  }
  return [...own];
}

/** `%dynOwn` / `%dynBase` rows (static for a declared class, rows of the static side for an evaluated one): the own
 * method names and the base class's value, from which the runtime materializes the prototype object. */
export function dynProtoFns(
  prefix: string,
  inst: ClassInfo,
  own: string[],
  thisT: IrType | null,
  loc: import("../../ir/nodes.js").SrcLoc,
): { fns: IrFunction[]; list: { name: string; fn: string }[] } {
  const locals: IrLocal[] = thisT === null ? [] : [{ id: "this.0", name: "this", type: thisT, mutable: false }];
  const params = locals.map((l) => ({ localId: l.id, name: l.name, type: l.type }));
  const ownName = `${prefix}.%dynOwn`;
  const baseName = `${prefix}.%dynBase`;
  const elems: IrExpr[] = own.map((n) => ({ kind: "dynFrom", value: { kind: "strLit", value: n, type: STRING, loc }, type: DYN, loc }));
  const baseVal: IrExpr =
    inst.base !== null && inst.base.def.name === "%Error"
      ? { kind: "libCall", fn: "dyn.errorProto", args: [], type: DYN, loc }
      : inst.base !== null && inst.base.def.name === RUNTIME_EMITTER_CLASS
      ? { kind: "dynFrom", value: { kind: "strLit", value: "%EventEmitter.prototype", type: STRING, loc }, type: DYN, loc }
      : inst.base !== null
      ? { kind: "dynFrom", value: { kind: "classRef", className: inst.base.def.name, type: { kind: "classval", className: inst.base.def.name }, loc }, type: DYN, loc }
      : { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc };
  return {
    fns: [
      { name: ownName, params, returnType: DYN, locals, body: [{ kind: "return", value: { kind: "dynArrLit", elems, type: DYN, loc }, loc }], loc },
      { name: baseName, params, returnType: DYN, locals, body: [{ kind: "return", value: baseVal, loc }], loc },
    ],
    list: [{ name: "%dynOwn", fn: ownName }, { name: "%dynBase", fn: baseName }],
  };
}

/** `%dynSrc` rows: the class's source text (Node's `String(V)`), carried only when this module has the exact text. */
export function dynSrcFn(name: string, text: string, thisT: IrType | null, loc: import("../../ir/nodes.js").SrcLoc): IrFunction {
  const locals: IrLocal[] = thisT === null ? [] : [{ id: "this.0", name: "this", type: thisT, mutable: false }];
  return {
    name,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: STRING,
    locals,
    body: [{ kind: "return", value: { kind: "strLit", value: text, type: STRING, loc }, loc }],
    loc,
  };
}

/** No checked-dynamic value is a URL, so a parameter `T | URL | units` is checked against `T | units` exactly; null when `t` is
 * not that shape. */
function checkableWithoutUrl(L: Lowerer, t: IrType): IrType | null {
  if (t.kind !== "union") return null;
  const arms = L.unions.get(t.unionId)?.arms ?? [];
  if (!arms.some((a) => a.kind === "url")) return null;
  const rest = arms.filter((a) => a.kind !== "url" && a.kind !== "nullT" && a.kind !== "undefinedT");
  if (rest.length !== 1) return null;
  let narrow: IrType = rest[0]!;
  for (const unit of arms.filter((a) => a.kind === "nullT" || a.kind === "undefinedT")) narrow = L.withUnitArmOf(narrow, unit) ?? narrow;
  return canDynCheckTo(narrow, (id) => L.shapes.get(id), (id) => L.unions.get(id)) ? narrow : null;
}

/** One constructor argument of a `%dynNew(args)` function, checked out of the dyn argument array: parameter
 * `i` reads `args[i]` (a missing one is undefined); a REST parameter takes `args.slice(i)` checked into its
 * array type. Null when the parameter's type has no dyn check (the class then gets no `%dynNew`). */
export function dynNewArgExpr(
  L: Lowerer,
  p: { mode: string; type: IrType },
  i: number,
  argsRef: IrExpr,
  loc: import("../../ir/nodes.js").SrcLoc,
): IrExpr | null {
  const getRec = (id: string) => L.shapes.get(id);
  const getUni = (id: string) => L.unions.get(id);
  let got: IrExpr;
  if (p.mode === "rest" || p.mode === "dynRest") {
    got = {
      kind: "dynInvoke", recv: argsRef, method: "slice", calleeName: "args.slice",
      args: [{ kind: "dynFrom", value: { kind: "numLit", value: i, type: F64, loc }, type: DYN, loc }], type: DYN, loc,
    };
  } else {
    got = { kind: "dynKeyGet", key: { kind: "strLit", value: String(i), type: STRING, loc }, value: argsRef, type: DYN, loc };
  }
  const narrow = checkableWithoutUrl(L, p.type);
  if (narrow !== null) return L.coerceToExpected({ kind: "dynCheck", value: got, type: narrow, loc }, p.type);
  if (p.type.kind === "dyn") return got;
  if (canDynCheckTo(p.type, getRec, getUni)) return { kind: "dynCheck", value: got, type: p.type, loc };
  return null;
}

/** The two synthesized members a DYN BOX of an evaluation answers through, both
 * instance methods of the static side (`this` = the evaluation), listed as
 * dynMethods rows:
 *
 *   %dynNew(args): dyn       `new V(...args)` through the class value: each
 *                            constructor parameter checked out of the dyn
 *                            argument array (a missing one is undefined), the
 *                            evaluation passed as the hidden trailing
 *                            parameter, the instance boxed back by reference.
 *   %dynIsInst(x): boolean   `x instanceof V`: x is an instance of the evaluated
 *                            class AND carries this very evaluation.
 *
 * A class whose constructor cannot be driven that way (rest parameters, an
 * inherited builtin constructor, abstract) gets no `%dynNew`: `new` through
 * its value then meets the runtime's loud fence. */
export function evalDynFns(L: Lowerer, staticInfo: ClassInfo): { fns: IrFunction[]; list: { name: string; fn: string }[] } {
  const inst = staticInfo.evalStaticOf!;
  const instName = inst.def.name;
  const staticName = staticInfo.def.name;
  const loc = locOf(staticInfo.decl!);
  const fns: IrFunction[] = [];
  const list: { name: string; fn: string }[] = [];
  const staticT: IrType = { kind: "object", className: staticName };
  const instT: IrType = { kind: "object", className: instName };
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });

  // %dynNew(this, args)
  const drivable =
    inst.def.abstract !== true &&
    !inst.generic &&
    inst.ctorParams.every((p) => p.mode === "required" || p.mode === "omittable" || p.mode === "rest" || p.mode === "dynRest");
  if (drivable) {
    const locals: IrLocal[] = [
      { id: "this.0", name: "this", type: staticT, mutable: false },
      { id: "args.0", name: "args", type: DYN, mutable: false },
    ];
    const args: IrExpr[] = [];
    let ok = true;
    inst.ctorParams.forEach((p, i) => {
      const a = dynNewArgExpr(L, p, i, ref(locals[1]!), loc);
      if (a === null) ok = false;
      else args.push(a);
    });
    if (ok) {
      args.push(ref(locals[0]!));
      const name = `%${staticName}.%dynNew`;
      fns.push({
        name,
        params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
        returnType: DYN,
        locals,
        body: [{
          kind: "return",
          value: { kind: "dynFrom", value: { kind: "new", className: instName, args, type: instT, loc }, type: DYN, loc },
          loc,
        }],
        loc,
      });
      list.push({ name: "%dynNew", fn: name });
    }
  }

  // %dynBoxGet(this) / %dynBoxSet(this, box): the cached class-value box
  {
    const thisRef: IrExpr = { kind: "varRef", localId: "this.0", type: staticT, loc };
    const gl: IrLocal[] = [{ id: "this.0", name: "this", type: staticT, mutable: false }];
    const getName = `%${staticName}.%dynBoxGet`;
    fns.push({
      name: getName,
      params: gl.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: DYN,
      locals: gl,
      body: [{ kind: "return", value: { kind: "fieldGet", obj: thisRef, className: staticName, field: EVAL_BOX_FIELD, type: DYN, loc }, loc }],
      loc,
    });
    list.push({ name: "%dynBoxGet", fn: getName });
    const sl: IrLocal[] = [
      { id: "this.0", name: "this", type: staticT, mutable: false },
      { id: "v.0", name: "v", type: DYN, mutable: false },
    ];
    const setName = `%${staticName}.%dynBoxSet`;
    fns.push({
      name: setName,
      params: sl.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: VOID,
      locals: sl,
      body: [{
        kind: "fieldSet", obj: thisRef, className: staticName, field: EVAL_BOX_FIELD,
        value: { kind: "varRef", localId: "v.0", type: DYN, loc }, loc,
      }],
      loc,
    });
    list.push({ name: "%dynBoxSet", fn: setName });
  }

  // %dynSrc(this)
  {
    const text = staticInfo.decl !== null ? classSourceText(staticInfo.decl) : null;
    if (text !== null) {
      const name = `%${staticName}.%dynSrc`;
      fns.push(dynSrcFn(name, text, staticT, loc));
      list.push({ name: "%dynSrc", fn: name });
    }
  }

  // %dynInst / %dynOwn / %dynBase: the prototype object's material
  {
    const own = classProtoPlan(L, inst);
    if (own !== null) {
      const pf = dynProtoFns(`%${staticName}`, inst, own, staticT, loc);
      fns.push(...pf.fns);
      list.push(...pf.list);
      const iname = `%${staticName}.%dynInst`;
      const il: IrLocal[] = [{ id: "this.0", name: "this", type: staticT, mutable: false }];
      fns.push({
        name: iname,
        params: il.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
        returnType: DYN,
        locals: il,
        body: [{ kind: "return", value: { kind: "dynFrom", value: { kind: "new", className: instName, args: [], type: instT, allocOnly: true, loc }, type: DYN, loc }, loc }],
        loc,
      });
      list.push({ name: "%dynInst", fn: iname });
    }
  }

  // %dynLen(this)
  {
    const name = `%${staticName}.%dynLen`;
    fns.push(dynLenFn(name, classCtorLength(inst), staticT, loc));
    list.push({ name: "%dynLen", fn: name });
  }

  // %dynIsInst(this, x)
  {
    const locals: IrLocal[] = [
      { id: "this.0", name: "this", type: staticT, mutable: false },
      { id: "x.0", name: "x", type: DYN, mutable: false },
    ];
    const test: IrExpr = { kind: "dynTest", test: "class", className: instName, value: ref(locals[1]!), type: BOOL, loc };
    const down: IrExpr = { kind: "dynCheck", value: ref(locals[1]!), type: instT, loc };
    const clsOf: IrExpr = { kind: "fieldGet", obj: down, className: instName, field: "%cls", type: staticT, loc };
    const same: IrExpr = { kind: "bin", op: "===", left: clsOf, right: ref(locals[0]!), type: BOOL, loc };
    const name = `%${staticName}.%dynIsInst`;
    fns.push({
      name,
      params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: BOOL,
      locals,
      body: [{ kind: "return", value: { kind: "logical", op: "&&", left: test, right: same, type: BOOL, loc }, loc }],
      loc,
    });
    list.push({ name: "%dynIsInst", fn: name });
  }
  return { fns, list };
}

/** `%E.%dynCls(this): dyn` on the INSTANCE class of a per-evaluation class, listed as the `%dynCls` row:
 * `x.constructor` through a dyn box answers the evaluation the instance carries (its class value). */
export function evalInstanceDynFns(L: Lowerer, info: ClassInfo): { fns: IrFunction[]; list: { name: string; fn: string }[] } {
  const plan = info.evalClass!;
  const loc = info.decl !== null ? locOf(info.decl) : info.def.loc;
  const thisT: IrType = { kind: "object", className: info.def.name };
  const locals: IrLocal[] = [{ id: "this.0", name: "this", type: thisT, mutable: false }];
  const staticT: IrType = { kind: "object", className: plan.staticName };
  const name = `%${info.def.name}.%dynCls`;
  const get: IrExpr = {
    kind: "fieldGet", obj: { kind: "varRef", localId: locals[0]!.id, type: thisT, loc }, className: info.def.name, field: "%cls", type: staticT, loc,
  };
  return {
    fns: [{
      name,
      params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
      returnType: DYN,
      locals,
      body: [{ kind: "return", value: { kind: "dynFrom", value: get, type: DYN, loc }, loc }],
      loc,
    }],
    list: [{ name: "%dynCls", fn: name }],
  };
}

/** True for an object type naming a per-evaluation static side. */
export function evalStaticInfoOf(L: Lowerer, t: IrType): ClassInfo | null {
  if (t.kind !== "object") return null;
  const info = L.classes.get(t.className);
  return info?.evalStaticOf !== undefined ? info : null;
}

/** `new V(args)` where V is an evaluation object: construct the instance class
 * with the evaluation as the hidden trailing argument. */
export function lowerEvalClassNew(L: Lowerer, expr: ts.NewExpression, staticInfo: ClassInfo): IrExpr {
  const inst = staticInfo.evalStaticOf!;
  const loc = locOf(expr);
  let callee = L.lowerExpr(expr.expression);
  const stmts: IrStmt[] = [];
  if (callee.kind !== "varRef") {
    // Evaluated before the arguments, like JS.
    const tmp = L.declareHiddenLocal("%newtarget", callee.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: callee, loc });
    callee = { kind: "varRef", localId: tmp.id, type: callee.type, loc };
  }
  L.noteEdge(`%${inst.def.name}.constructor`);
  const args = L.completeArgs(expr.arguments ?? [], inst.ctorParams, loc, expr);
  args.push(callee);
  const made: IrExpr = { kind: "new", className: inst.def.name, args, type: { kind: "object", className: inst.def.name }, loc };
  return stmts.length === 0 ? made : { kind: "seqExpr", stmts, result: made, type: made.type, loc };
}

export { STRING, VOID };

/** `V.<member>` where V is an evaluation object: `name` is the class's
 * constant NamedEvaluation name; every other member (Function.prototype's
 * `length`/`call`/`prototype`, ...) keeps a named fence. */
export function lowerEvalClassProperty(L: Lowerer, expr: ts.PropertyAccessExpression, staticInfo: ClassInfo): IrExpr | null {
  const loc = locOf(expr);
  const inst = staticInfo.evalStaticOf!;
  const member = expr.name.text;
  // A static field or method is an ordinary member of the evaluation object.
  if (staticInfo.fields.has(member) || staticInfo.methods.has(member)) return null;
  if (member !== "name") {
    L.unsupported("SC1090", expr, `the member '${member}' of a class value minted by a class expression inside a function (only '.name' and the declared statics are carried by the per-evaluation class)`);
  }
  const recv = L.lowerExpr(expr.expression);
  const name: IrExpr = { kind: "strLit", value: inst.def.jsName ?? "", type: STRING, loc };
  if (recv.kind === "varRef") return name;
  return { kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: recv, loc }], result: name, type: STRING, loc };
}

/** `x instanceof V` where V is an evaluation object: x must be an instance of
 * the evaluated class AND carry this very evaluation. */
export function lowerEvalClassInstanceOf(L: Lowerer, expr: ts.BinaryExpression, staticInfo: ClassInfo, loc: import("../../ir/nodes.js").SrcLoc): IrExpr {
  const inst = staticInfo.evalStaticOf!;
  const left = L.lowerExpr(expr.left);
  if (left.type.kind === "dyn") {
    // An untyped operand: the run-time test over the class value's box (scr_dyn_instance_of).
    const right = L.lowerExpr(expr.right);
    const rightBox: IrExpr = { kind: "dynFrom", value: right, type: DYN, loc };
    return { kind: "libCall", fn: "dyn.instanceOf", args: [left, rightBox], type: BOOL, loc };
  }
  if (left.type.kind !== "object") {
    L.unsupported("SC1090", expr, "'instanceof' on values other than class instances (narrow union-typed values first)");
  }
  const stmts: IrStmt[] = [];
  let leftRef: IrExpr = left;
  if (left.kind !== "varRef") {
    const tmp = L.declareHiddenLocal("%iofl", left.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: left, loc });
    leftRef = { kind: "varRef", localId: tmp.id, type: left.type, loc };
  }
  let right = L.lowerExpr(expr.right);
  if (right.kind !== "varRef") {
    const tmp = L.declareHiddenLocal("%iofr", right.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: right, loc });
    right = { kind: "varRef", localId: tmp.id, type: right.type, loc };
  }
  const leftClass = left.type.className;
  const instT: IrType = { kind: "object", className: inst.def.name };
  const finish = (result: IrExpr): IrExpr =>
    stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: BOOL, loc };
  const sameOrBelow = leftClass === inst.def.name || L.isSubclassOf(leftClass, inst.def.name);
  const above = L.isSubclassOf(inst.def.name, leftClass);
  if (!sameOrBelow && !above) return finish({ kind: "boolLit", value: false, type: BOOL, loc });
  const clsOf = (obj: IrExpr): IrExpr => ({
    kind: "fieldGet", obj, className: inst.def.name, field: "%cls",
    type: { kind: "object", className: staticInfo.def.name }, loc,
  });
  const sameEval = (obj: IrExpr): IrExpr => ({ kind: "bin", op: "===", left: clsOf(obj), right, type: BOOL, loc });
  if (sameOrBelow) return finish(sameEval(leftRef));
  // The operand is a strict ancestor's type: it may hold some other class.
  const test: IrExpr = { kind: "instanceOf", value: leftRef, className: inst.def.name, type: BOOL, loc };
  const down: IrExpr = { kind: "downcast", value: leftRef, type: instT, loc };
  return finish({ kind: "logical", op: "&&", left: test, right: sameEval(down), type: BOOL, loc });
}
