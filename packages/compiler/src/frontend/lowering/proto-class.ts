/* Recognizing JavaScript's pre-class constructor pattern — a plain function
 * plus `C.prototype.m = function` — as a CLASS rather than a dyn box.
 *
 * `new Klass(a)` in a JS file currently lowers through the per-use dyn box
 * (lower-classes.ts, the arm before the generic construction fence): a fresh
 * OBJ linked to `Klass.prototype`, with `this.x = a` landing on it through
 * scr_dyn_this_get. That is correct and it is why the pattern compiles at all.
 * It also means every later `inst.m()` is a dynInvoke and every `inst.f` a
 * dynKeyGet, and both seed `f.throws` unconditionally (may-throw.ts), so every
 * use site carries an unwind check whose release list emitter.ts inlines in
 * full. On zapo's protobuf bundle this pattern alone — `Reader`/`Writer` and
 * their prototype methods — accounts for 9,594 of 23,359 may-throw seeds in the
 * generated decode bodies.
 *
 * This module only RECOGNIZES. It answers "is this binding a constructor whose
 * instances have a fixed shape and a fixed method table", and it is
 * deliberately conservative: every way the pattern could be dynamic is a
 * bailout, recorded with a reason rather than silently dropped, because a wrong
 * answer here changes what a program does rather than how big it is.
 *
 * SCOPE, and it is the whole difficulty. A bundle is many modules in one file:
 *
 *     r({"node_modules/protobufjs/src/reader.js"(e, t) { function s(b) {...} ... }})
 *     r({"node_modules/protobufjs/src/writer.js"(e, t) { function s(f, l) {...} ... }})
 *
 * After minification those chunks reuse the same one-character names, so `s` is
 * the Reader in one scope and a writer Op in another. Keying candidates by NAME
 * merges them and produces a class with one chunk's methods and another's
 * fields — a wrong shape that would still compile. Candidates are therefore
 * keyed by their DECLARATION NODE, and a `S.prototype.m = ...` binds to the
 * innermost enclosing scope that declares `S`, which is what JS itself does.
 *
 * FOR THE CONSUMER, and this is the part that will bite. When a recognized
 * class's value flows into a typed slot — a field store, a call argument, a
 * seeded container — lower it with `lowerExprExpecting(node, slot)` and NOT
 * `lowerExpr(node)`. 668af820 is the standing example: `new Set(Object.values(Ctl))`
 * refused while every static fact agreed, because the lowered VALUE arrived
 * checked-dynamic and the `typeEquals` guard failed "over a difference that is
 * not real". A declared binding lowers its initializer EXPECTING its own type;
 * a raw `lowerExpr` at a use site does not. The same shape is waiting here:
 * measured on zapo's bundle, 2,923 of the 6,679 message-field stores in the
 * decode bodies hold a value that is dyn TODAY, and every one of them is a
 * reader-method result that this recognizer is meant to make typed. Lowering
 * those with `lowerExpr` would leave them dyn, hit a dynCheck at the boundary,
 * and relocate the guard instead of removing it — which is the whole win.
 *
 * WHAT THE CONSUMER HAS TO BUILD, in the order the IR forces:
 *
 *   1. An `IrClassDef` (ir/nodes.ts:1341) per usable class: `fields` in layout
 *      order with an `IrType` each, and `methods` as declared names. A slot's
 *      type must admit the constructor initializer AND every write flagged
 *      `reassignedInMethod` — Reader seeds `pos` to 0 and every accessor
 *      rewrites it, so inferring from the initializer alone gets a type the
 *      first method write violates. A `conditional` field must be NULLABLE, not
 *      zero-defaulted (presence-coupling.mjs: 278 of 641 protobuf types diverge
 *      on a zero default, none on null).
 *   2. A module function `%<class>.<method>` per entry in `methods`, lowered
 *      with `this` bound to the instance type. This is the bulk of the work and
 *      the reason this is a feature rather than a patch.
 *   3. `new S(a)` becomes `{ kind: "new", className, args, type, loc }`
 *      (ir/nodes.ts:6375) instead of falling to the dyn box arm in
 *      lower-classes.ts. Place the new arm BEFORE that one and after every
 *      typed arm, so it can only turn a box into a class — never change a
 *      program that compiles today.
 *   4. `mergedMethods` is a SEPARATE decision. Binding them statically is only
 *      sound if the merge provably ran before any use; protobufjs calls
 *      `_configure()` at module init, but that is a runtime fact. Refusing them
 *      keeps 215 of 5,068 reader calls (4.2%) on the dyn path, which is correct
 *      and cheap. Do that first and revisit only with a reason.
 *
 * Nothing here reads a `.d.ts`. The declaration beside this bundle omits four
 * of the members its own implementation uses (`tag`, `raw`, `discardUnknown`,
 * and `skipType`'s real arity), which is why the body is the only source that
 * can be trusted — see npm-static.ts's standing doctrine and the measurement in
 * tests/perf/dynpath/waproto-split.mjs.
 */
import * as ts from "../ts7/adapter.js";

/** A member the constructor assigns to `this` in its own body. */
export interface ProtoField {
  name: string;
  /** The initializer expression, for the shape's field type inference. */
  init: ts.Expression;
  /** `this.x = y` inside a branch: the field exists on some paths only, so the
   * slot must be NULLABLE rather than absent. Zero-defaulting it instead would
   * change behaviour — see tests/perf/dynpath/presence-coupling.mjs, where a
   * zero default diverges on 278 of 641 protobuf message types and a null
   * default on none. */
  conditional: boolean;
  /** A prototype method also writes this field. The slot's type has to admit
   * every one of those writes, not just the constructor's initializer — e.g.
   * Reader.pos is seeded to 0 and then rewritten by every accessor. Recorded
   * rather than refused: reassignment is normal, it only widens the slot. */
  reassignedInMethod: boolean;
  /** The RHS of every `this.<name> = ...` a prototype method performs, in walk
   * order. The BOOLEAN above says a write exists; these say WHAT is written,
   * and the consumer needs the latter to pick a slot type.
   *
   * Measured, not assumed: the TypeScript checker will NOT supply this. For
   * `function S(){this.pos=0}` plus `S.prototype.clear=function(){this.pos=null}`
   * the checker answers `pos: number` (the constructor's initializer alone)
   * under allowJs, under checkJs, and under checkJs+strict alike. A slot typed
   * from the checker is therefore a slot the first method write violates, which
   * is exactly what the constraint above warns about; the validator's fieldSet
   * `expectType` would reject it at build time. So the write expressions have to
   * come from here or from nowhere. */
  methodWrites: ts.Expression[];
}

/** The `get` / `set` functions of an accessor descriptor object literal, or null when the literal is not purely an accessor
 * descriptor (any other key but `enumerable` / `configurable`, a non-function value, an arrow, an async or generator
 * function, a computed name, a getter with parameters or a setter without exactly one). */
function accessorDescriptorOf(d: ts.Expression): { get?: ts.FunctionExpression; set?: ts.FunctionExpression } | null {
  if (!ts.isObjectLiteralExpression(d)) return null;
  const out: { get?: ts.FunctionExpression; set?: ts.FunctionExpression } = {};
  for (const p of d.properties) {
    if (ts.isSpreadAssignment(p) || p.name === undefined || ts.isComputedPropertyName(p.name)) return null;
    const key = p.name.getText();
    if (key === "enumerable" || key === "configurable") {
      if (!ts.isPropertyAssignment(p)) return null;
      continue;
    }
    if (key !== "get" && key !== "set") return null;
    let fn: ts.Node;
    if (ts.isPropertyAssignment(p)) fn = p.initializer;
    else if (ts.isMethodDeclaration(p)) fn = p;
    else return null;
    if (!ts.isFunctionExpression(fn) && !ts.isMethodDeclaration(fn)) return null;
    if (fn.asteriskToken !== undefined || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
    if (fn.parameters.length !== (key === "get" ? 0 : 1)) return null;
    if (out[key] !== undefined) return null;
    out[key] = fn as unknown as ts.FunctionExpression;
  }
  return out.get !== undefined || out.set !== undefined ? out : null;
}

export interface ProtoMethod {
  name: string;
  /** Never an ArrowFunction. An arrow captures `this` LEXICALLY, so
   * `C.prototype.m = () => { this.x = 1 }` does not touch the instance at all --
   * calling `inst.m()` writes the enclosing scope's `this`, and in a CJS module
   * that is module.exports, not `inst`. Lowering one as a method would bind
   * `this` to the receiver and silently do something Node never does, and the
   * field walk would credit its writes to the instance shape. Both sites that
   * collect methods refuse an arrow outright; the type keeps a future consumer
   * from having to know that. */
  fn: ts.FunctionExpression;
}

/** A non-function value parked on the prototype (`C.prototype._slice = ...`):
 * shared by every instance, so a static in all but spelling. */
export interface ProtoConst {
  name: string;
  init: ts.Expression;
}

export interface ProtoClass {
  /** The local binding name. Minified bundles reuse these across scopes, so it
   * is NOT an identity — `scope` is. */
  name: string;
  /** The function (or SourceFile) whose body declares this binding. */
  scope: ts.Node;
  ctor: ts.FunctionDeclaration | ts.FunctionExpression;
  fields: ProtoField[];
  methods: ProtoMethod[];
  protoConsts: ProtoConst[];
  /** `C.m = ...` — statics, NOT part of the instance shape. */
  statics: string[];
  /** Methods installed at RUNTIME by `merge(C.prototype, { m: fn, ... })`.
   * protobufjs does this in `Reader._configure` for the 64-bit accessors, so
   * `int64`/`uint64`/`sint64`/`fixed64`/`sfixed64` are absent from the
   * statically visible prototype. Kept SEPARATE from `methods` rather than
   * folded in: they are only present once the merge has run, and a caller that
   * binds them statically changes what happens when it has not. On zapo's
   * bundle these are 215 of 5,068 reader calls in the decode bodies (4.2%) --
   * small, but a class that silently omits them is wrong at those 215 sites. */
  mergedMethods: ProtoMethod[];
  /** Local names bound to `X.prototype` (`var P = X.prototype`, the Closure /
   * UMD idiom: `P.m = function () {...}` is a method of X). Only a name never
   * reassigned in the file qualifies; each is valid inside `scope` only. */
  aliases: ProtoAlias[];
  /** Static FUNCTIONS `X.m = function (...)` (or `X.m = f` for a function declared
   * at the top of the file): module functions with no receiver. */
  staticFns: { name: string; fn: ts.FunctionExpression | ts.FunctionDeclaration }[];
  /** Data properties installed by `Object.defineProperty(X.prototype, K, { value })`
   * with a LITERAL value. Shared by every instance (not an own slot), read as a
   * constant at a use site. Not methods; the instance shape does not carry them. */
  protoData: ProtoDatum[];
  /** Non-empty means DO NOT treat this as a class. Human-readable and
   * deduplicated, so a refusal can be explained rather than merely counted. */
  bailouts: string[];
}

export interface ProtoAlias {
  name: string;
  scope: ts.Node;
}

export interface ProtoDatum {
  name: string;
  value: ts.Expression;
}

const isFnLike = (n: ts.Node): n is ts.FunctionExpression | ts.ArrowFunction =>
  ts.isFunctionExpression(n) || ts.isArrowFunction(n);

/** The nearest enclosing function body, or the SourceFile. This is the scope a
 * `var`/`function` declaration binds into — near enough for recognition, and
 * conservative: a narrower guess could only merge two bindings, never split one. */
function scopeOf(n: ts.Node): ts.Node {
  let c: ts.Node | undefined = n.parent;
  while (c) {
    if (ts.isFunctionDeclaration(c) || ts.isFunctionExpression(c) || ts.isArrowFunction(c) ||
        ts.isMethodDeclaration(c) || ts.isConstructorDeclaration(c) || ts.isSourceFile(c)) return c;
    c = c.parent;
  }
  return n.getSourceFile();
}

const contains = (outer: ts.Node, n: ts.Node): boolean =>
  n.getStart() >= outer.getStart() && n.getEnd() <= outer.getEnd();

/** Is `n` inside a branch/loop relative to `stop`? Decides field nullability. */
function isConditional(n: ts.Node, stop: ts.Node): boolean {
  let c: ts.Node | undefined = n.parent;
  while (c && c !== stop) {
    if (
      ts.isIfStatement(c) || ts.isConditionalExpression(c) ||
      ts.isForStatement(c) || ts.isForInStatement(c) || ts.isForOfStatement(c) ||
      ts.isWhileStatement(c) || ts.isDoStatement(c) || ts.isSwitchStatement(c) ||
      ts.isCatchClause(c) || ts.isTryStatement(c) ||
      // `a && (this.x = 1)` / `a || (this.x = 1)` are branches too.
      (ts.isBinaryExpression(c) &&
        (c.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
         c.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
         c.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
    ) return true;
    c = c.parent;
  }
  return false;
}

/** ECMAScript globals every target provides as functions, so a branch guarded by
 * `typeof G === "function"` is taken (the same answer Node gives). Only names the
 * file does not declare itself count. */
const ES_BUILTIN_FUNCTIONS = new Set(["BigInt"]);

/** Is `n` reached only through guards that are known to hold? An `if` whose test
 * is `typeof <builtin> === "function"` holds in its then-branch; every other
 * branch/loop ancestor (up to `stop`) is a real condition. */
function isConditionalAfterBuiltinGuards(n: ts.Node, stop: ts.Node, declared: Set<string>): boolean {
  let child: ts.Node = n;
  let c: ts.Node | undefined = n.parent;
  while (c && c !== stop) {
    if (ts.isIfStatement(c) && child === c.thenStatement && isBuiltinFunctionGuard(c.expression, declared)) {
      child = c;
      c = c.parent;
      continue;
    }
    if (
      ts.isIfStatement(c) || ts.isConditionalExpression(c) ||
      ts.isForStatement(c) || ts.isForInStatement(c) || ts.isForOfStatement(c) ||
      ts.isWhileStatement(c) || ts.isDoStatement(c) || ts.isSwitchStatement(c) ||
      ts.isCatchClause(c) || ts.isTryStatement(c) ||
      (ts.isBinaryExpression(c) &&
        (c.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
         c.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
         c.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
    ) return true;
    child = c;
    c = c.parent;
  }
  return false;
}

function isBuiltinFunctionGuard(e: ts.Expression, declared: Set<string>): boolean {
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
  let t: ts.Expression = e.left;
  let s: ts.Expression = e.right;
  if (ts.isStringLiteral(e.left)) [t, s] = [e.right, e.left];
  if (!ts.isTypeOfExpression(t) || !ts.isStringLiteral(s) || s.text !== "function") return false;
  const g = t.expression;
  return ts.isIdentifier(g) && ES_BUILTIN_FUNCTIONS.has(g.text) && !declared.has(g.text);
}

/** The function a static assignment's right side is: a function expression, or
 * an identifier naming a function declared once at the top of the file. */
function staticFunctionOf(e: ts.Expression, sf: ts.SourceFile): ts.FunctionExpression | ts.FunctionDeclaration | null {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isFunctionExpression(x)) return x.asteriskToken === undefined ? x : null;
  if (!ts.isIdentifier(x)) return null;
  const decls = sf.statements.filter(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === x.text && s.body !== undefined);
  return decls.length === 1 && decls[0]!.asteriskToken === undefined ? decls[0]! : null;
}

/** `X.prototype.m` / `X.prototype` / `X.m` → the base name and the member. */
function targetOf(e: ts.Node): { name: string; member: string | null; viaProto: boolean } | null {
  if (!ts.isPropertyAccessExpression(e)) return null;
  const inner = e.expression;
  if (ts.isPropertyAccessExpression(inner) && inner.name.getText() === "prototype" &&
      ts.isIdentifier(inner.expression)) {
    return { name: inner.expression.text, member: e.name.getText(), viaProto: true };
  }
  if (ts.isIdentifier(inner) && e.name.getText() === "prototype") {
    return { name: inner.text, member: null, viaProto: true };   // `X.prototype` itself
  }
  if (ts.isIdentifier(inner)) {
    return { name: inner.text, member: e.name.getText(), viaProto: false };
  }
  return null;
}

/**
 * Find every prototype-class in a source file.
 *
 * Recognized shape, which is what a minifier leaves of `class`:
 *
 *     function S(buf) { this.buf = buf; this.pos = 0; }
 *     S.prototype.uint32 = function () { ... };
 *     S.prototype._slice = Array.prototype.subarray;
 *     S.create = function (b) { return new S(b); };
 *
 * Callers must check `bailouts.length === 0` before using a result to change a
 * lowering; `usableProtoClasses` does that for them. A refused candidate is
 * still returned so the reason can be reported rather than silently skipped.
 */
export function findProtoClasses(sf: ts.SourceFile): ProtoClass[] {
  /* Pass 1: candidate constructors, keyed by DECLARATION NODE. A function is a
   * candidate when it assigns at least one `this.x`, since that is what gives
   * its instances a shape. Both `function S() {}` and `var S = function () {}`,
   * because a bundler emits either. */
  const cands: ProtoClass[] = [];
  /** scope -> name -> how many declarations of it that scope holds. */
  const declsIn = new Map<ts.Node, Map<string, number>>();

  const note = (scope: ts.Node, name: string) => {
    let m = declsIn.get(scope);
    if (!m) declsIn.set(scope, (m = new Map()));
    m.set(name, (m.get(name) ?? 0) + 1);
  };

  const collectFields = (fn: ts.FunctionDeclaration | ts.FunctionExpression): ProtoField[] => {
    const out: ProtoField[] = [];
    const seen = new Set<string>();
    (function walk(n: ts.Node) {
      // Do not descend into a nested function: its `this` is not ours.
      if (n !== fn && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) ||
                       ts.isClassDeclaration(n) || ts.isClassExpression(n))) return;
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        const name = n.left.name.getText();
        if (!seen.has(name)) {
          seen.add(name);
          out.push({ name, init: n.right, conditional: isConditional(n, fn),
            reassignedInMethod: false, methodWrites: [] });
        }
      }
      ts.forEachChild(n, walk);
    })(fn);
    return out;
  };

  const add = (name: string, decl: ts.Node, fn: ts.FunctionDeclaration | ts.FunctionExpression) => {
    const scope = scopeOf(decl);
    note(scope, name);
    const fields = collectFields(fn);
    if (fields.length === 0) return;
    cands.push({ name, scope, ctor: fn, fields, methods: [], protoConsts: [],
      statics: [], staticFns: [], mergedMethods: [], aliases: [], protoData: [], bailouts: [] });
  };

  (function walk(n: ts.Node) {
    if (ts.isFunctionDeclaration(n) && n.name) add(n.name.text, n, n);
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
             ts.isFunctionExpression(n.initializer)) add(n.name.text, n, n.initializer);
    ts.forEachChild(n, walk);
  })(sf);

  /** The candidate a reference to `name` at `at` resolves to: the one whose
   * scope contains the reference and is INNERMOST. This is the whole reason
   * candidates are not keyed by name. */
  const resolve = (name: string, at: ts.Node): ProtoClass | null => {
    let best: ProtoClass | null = null;
    for (const c of cands) {
      if (c.name !== name || !contains(c.scope, at)) continue;
      if (best === null || contains(best.scope, c.scope)) best = c;
    }
    return best;
  };

  /* Pass 1b: prototype aliases. `var P = X.prototype` and then `P.m = ...`
   * (Closure / UMD-compiled libraries such as long.js) is `X.prototype.m`.
   * A name assigned anywhere in the file is not an alias (conservative). */
  const assignedNames = new Set<string>();
  const declaredNames = new Set<string>();
  (function walk(n: ts.Node) {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(n.left)) assignedNames.add(n.left.text);
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isVariableDeclaration(n) ||
         ts.isParameter(n)) && n.name && ts.isIdentifier(n.name)) declaredNames.add(n.name.text);
    ts.forEachChild(n, walk);
  })(sf);
  const aliasList: { name: string; scope: ts.Node; c: ProtoClass }[] = [];
  (function walk(n: ts.Node) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
        !assignedNames.has(n.name.text)) {
      let init: ts.Expression = n.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isPropertyAccessExpression(init) && init.name.getText() === "prototype" &&
          ts.isIdentifier(init.expression)) {
        const c = resolve(init.expression.text, n);
        if (c) {
          const scope = scopeOf(n);
          aliasList.push({ name: n.name.text, scope, c });
          c.aliases.push({ name: n.name.text, scope });
        }
      }
    }
    ts.forEachChild(n, walk);
  })(sf);
  /** The class a bare identifier names as an alias of `X.prototype`, or null. */
  const aliasOf = (name: string, at: ts.Node): ProtoClass | null => {
    let best: { scope: ts.Node; c: ProtoClass } | null = null;
    for (const a of aliasList) {
      if (a.name !== name || !contains(a.scope, at)) continue;
      if (best === null || contains(best.scope, a.scope)) best = { scope: a.scope, c: a.c };
    }
    return best?.c ?? null;
  };
  /** `X.prototype` or an alias of it, as the class it is. */
  const protoRefOf = (e: ts.Node): ProtoClass | null => {
    if (ts.isIdentifier(e)) return aliasOf(e.text, e);
    if (ts.isPropertyAccessExpression(e) && e.name.getText() === "prototype" && ts.isIdentifier(e.expression)) {
      return resolve(e.expression.text, e);
    }
    return null;
  };
  /* Object.defineProperty(X.prototype | P, "k", { value: ... }) with a data
   * descriptor only: a prototype DATA member. Recorded; not a method. The
   * descriptor's value must be read in full or the call is a bailout. */
  const understoodDefs = new Set<ts.Node>();

  /* Merge calls whose member list we read in full. Such a call is NOT an
   * unknown escape: we know exactly what it does to the prototype. Anything
   * else that takes `X.prototype` as an argument still refuses. */
  const understoodMerges = new Set<ts.Node>();

  /* Pass 2: prototype members, statics, and every reason to refuse. */
  (function walk(n: ts.Node) {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const t0 = targetOf(n.left);
      const aliasC = t0 && !t0.viaProto && t0.member !== null && resolve(t0.name, n) === null ? aliasOf(t0.name, n) : null;
      const t = aliasC !== null && t0 !== null ? { name: t0.name, member: t0.member, viaProto: true } : t0;
      if (t) {
        const c = aliasC ?? resolve(t.name, n);
        if (c) {
          if (!t.viaProto) {
            // A static. Harmless to the instance shape, but protobufjs
            // REWRITES `S.create` on first call, so statics are recorded and
            // never treated as constants.
            c.statics.push(t.member as string);
            const sfn = staticFunctionOf(n.right, sf);
            if (sfn !== null) c.staticFns.push({ name: t.member as string, fn: sfn });
          } else if (t.member === null) {
            // `X.prototype = something`: the whole method table is replaced by
            // a value we cannot see through. Never a class.
            c.bailouts.push("prototype is assigned wholesale @" + n.getStart());
          } else if (isFnLike(n.right)) {
            if (ts.isArrowFunction(n.right)) {
              // Lexical `this`: not a method, and not something to guess about.
              c.bailouts.push(
                `prototype method '${t.member}' is an arrow function (its 'this' is ` +
                "lexical, so it never touches the instance) @" + n.getStart());
            } else if (c.methods.some((m) => m.name === t.member)) {
              c.bailouts.push(`prototype method '${t.member}' assigned more than once`);
            } else {
              c.methods.push({ name: t.member, fn: n.right });
            }
            if (isConditionalAfterBuiltinGuards(n, c.scope, declaredNames)) {
              c.bailouts.push(`prototype method '${t.member}' assigned conditionally`);
            }
          } else {
            c.protoConsts.push({ name: t.member, init: n.right });
            if (isConditional(n, c.scope)) {
              c.bailouts.push(`prototype member '${t.member}' assigned conditionally`);
            }
          }
        }
      }
    }

    /* `Object.defineProperty(X.prototype, "k", { value: v })`: a data member. */
    if (ts.isCallExpression(n) && n.arguments.length === 3 &&
        ts.isPropertyAccessExpression(n.expression) && n.expression.name.getText() === "defineProperty" &&
        ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "Object") {
      const a0 = n.arguments[0]!;
      const a1 = n.arguments[1]!;
      const a2 = n.arguments[2]!;
      const c = a0 && protoRefOf(a0);
      if (c) {
        understoodDefs.add(a0);
        const keys = ts.isObjectLiteralExpression(a2)
          ? a2.properties.map((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? p.name.getText() : "?"))
          : ["?"];
        const isData = ts.isObjectLiteralExpression(a2) &&
          a2.properties.every((p) => ts.isPropertyAssignment(p) &&
            ["value", "writable", "enumerable", "configurable"].includes(p.name.getText()));
        const valueProp = ts.isObjectLiteralExpression(a2)
          ? a2.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === "value")
          : undefined;
        const literal = valueProp !== undefined && (
          ts.isStringLiteralLike(valueProp.initializer) || ts.isNumericLiteral(valueProp.initializer) ||
          valueProp.initializer.kind === ts.SyntaxKind.TrueKeyword ||
          valueProp.initializer.kind === ts.SyntaxKind.FalseKeyword);
        // An enumerable prototype datum would list on for-in and is not a row of the instance.
        const enumerable = ts.isObjectLiteralExpression(a2) ? a2.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "enumerable") : undefined;
        const enumTrue = enumerable !== undefined && ts.isPropertyAssignment(enumerable) && enumerable.initializer.kind !== ts.SyntaxKind.FalseKeyword;
        // An accessor descriptor `{ get, set, enumerable?, configurable? }` (denque's `length`): each of `get`/`set` is a
        // function expression or a method shorthand (never an arrow, whose `this` is lexical, never async or a generator,
        // never computed), a getter takes no parameter and a setter exactly one. A read of the name answers the getter with
        // the receiver as `this`; a write calls the setter. They register as the class's `get:<name>` / `set:<name>`.
        const accessor = ts.isStringLiteralLike(a1) && !enumTrue ? accessorDescriptorOf(a2) : null;
        if (accessor !== null && ts.isStringLiteralLike(a1)) {
          const accName = a1.text;
          for (const [kind, fn] of [["get", accessor.get], ["set", accessor.set]] as const) {
            if (fn === undefined) continue;
            if (c.methods.some((m) => m.name === `${kind}:${accName}`)) c.bailouts.push(`prototype accessor '${accName}' defined more than once`);
            else c.methods.push({ name: `${kind}:${accName}`, fn });
          }
        } else if (!ts.isStringLiteralLike(a1) || !isData || !keys.includes("value") || enumTrue) {
          c.bailouts.push("prototype defineProperty with a non-data or unreadable descriptor @" + n.getStart());
        } else if (!literal || valueProp === undefined) {
          c.bailouts.push(`prototype data '${a1.text}' is not a literal value @` + n.getStart());
        } else {
          c.protoData.push({ name: a1.text, value: valueProp.initializer });
        }
      }
    }

    /* `merge(X.prototype, { m: fn, ... })` — a runtime method-table addition
     * whose contents ARE statically visible, because the second argument is an
     * object literal right there. Recognized so the members can be reported;
     * the escape bailout below still fires, so a caller must decide explicitly
     * whether to trust that the merge has run. */
    if (ts.isCallExpression(n) && n.arguments.length >= 2) {
      const a0 = n.arguments[0];
      const a1 = n.arguments[1];
      if (a0 && a1 && ts.isPropertyAccessExpression(a0) && a0.name.getText() === "prototype" &&
          ts.isIdentifier(a0.expression) && ts.isObjectLiteralExpression(a1)) {
        const c = resolve(a0.expression.text, n);
        if (c) {
          let readAll = true;
          for (const prop of a1.properties) {
            if (ts.isPropertyAssignment(prop) && isFnLike(prop.initializer) &&
                !ts.isArrowFunction(prop.initializer)) {
              c.mergedMethods.push({ name: prop.name.getText(), fn: prop.initializer });
            } else if (ts.isPropertyAssignment(prop) && isFnLike(prop.initializer)) {
              readAll = false;
              c.bailouts.push(
                `prototype merge member '${prop.name.getText()}' is an arrow function ` +
                "(its 'this' is lexical, so it never touches the instance) @" + prop.getStart());
            } else {
              readAll = false;
              c.bailouts.push("prototype merge has a member we cannot read @" + prop.getStart());
            }
          }
          if (readAll) understoodMerges.add(a0);
        }
      }
    }

    /* The binding must be stable and must not escape somewhere its prototype
     * could be mutated behind our back. */
    if (ts.isIdentifier(n) && n.parent) {
      const p = n.parent;
      const isDeclName =
        (ts.isFunctionDeclaration(p) && p.name === n) ||
        (ts.isVariableDeclaration(p) && p.name === n);
      if (!isDeclName) {
        const c = resolve(n.text, n);
        if (c) {
          if (ts.isBinaryExpression(p) && p.left === n &&
              p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            c.bailouts.push("the constructor binding is reassigned @" + n.getStart());
          }
          // `S(a)` and `S.call(o)` run the body on a receiver that is not a fresh instance, which a class constructor cannot.
          if ((ts.isCallExpression(p) && p.expression === n) ||
              (ts.isPropertyAccessExpression(p) && p.expression === n &&
               ["call", "apply", "bind"].includes(p.name.getText()) &&
               p.parent && ts.isCallExpression(p.parent) && p.parent.expression === p)) {
            c.bailouts.push("the constructor is also called without new @" + n.getStart());
          }
          // `Object.defineProperty(S.prototype, ...)` / `Object.assign(S.prototype, ...)`
          if (ts.isPropertyAccessExpression(p) && p.name.getText() === "prototype" &&
              p.parent && ts.isCallExpression(p.parent) &&
              (p.parent.arguments as readonly ts.Node[]).includes(p) &&
              !understoodMerges.has(p) && !understoodDefs.has(p)) {
            c.bailouts.push("the prototype is passed to a call @" + p.getStart());
          }
        }
        // An alias of the prototype may only be read through `P.member`.
        const ac = aliasOf(n.text, n);
        if (ac !== null && !isDeclName && !(ts.isPropertyAccessExpression(p) && (p.expression === n || p.name === n)) &&
            !(ts.isCallExpression(p) && (p.arguments as readonly ts.Node[]).includes(n) && understoodDefs.has(n))) {
          ac.bailouts.push("the prototype alias '" + n.text + "' escapes (only P.member is modelled) @" + n.getStart());
        }
      }
    }
    ts.forEachChild(n, walk);
  })(sf);

  /* Pass 3: what the METHODS do to `this`.
   *
   * The constructor is only the instance shape if nothing else adds to it. A
   * prototype method that assigns a field the constructor never sets means
   * instances gain a slot later, and a struct laid out from the constructor
   * alone would have nowhere to put it — a silently wrong shape rather than a
   * failed build, which is the shape of bug this whole module exists to avoid.
   * Verified against zapo's bundle: zero such fields across all four usable
   * classes, so this refuses nothing there and guards every other input. */
  /* A field the constructor assigns only under a BRANCH. The slot exists on
   * every instance, but on the path that skips the assignment nothing writes it
   * -- Node reads undefined there, and a fixed layout would read whatever the
   * allocation left behind. Typing the slot to admit undefined (which
   * protoSlotTypes does) is necessary and NOT sufficient: something still has to
   * write the undefined, and the constructor demonstrably does not.
   *
   * Emitting a pre-initializer would fix it properly and needs a synthesized
   * `undefined` expression node, which is not available here. So it refuses, and
   * a caller that later gains that node can lift this. Zero such fields across
   * zapo's four usable classes -- it refuses nothing there. */
  // A constructor slot under an accessor's name: Node's `this.x = v` there calls the prototype setter (or, past a getter-only
  // accessor, writes nothing), so the name is not a slot.
  for (const c of cands) {
    for (const m of c.methods) {
      const acc = /^(?:get|set):(.*)$/.exec(m.name);
      if (acc !== null && c.fields.some((f) => f.name === acc[1])) {
        c.bailouts.push(`accessor '${acc[1]}' shares its name with a constructor slot`);
      }
    }
  }

  for (const c of cands) {
    const ctorFields = new Set(c.fields.map((f) => f.name));
    for (const m of [...c.methods, ...c.mergedMethods]) {
      (function walk(n: ts.Node) {
        // A nested function has its own `this`; do not credit it to ours.
        if (n !== m.fn && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n))) return;
        if (
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(n.left) &&
          n.left.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const name = n.left.name.getText();
          const own = c.fields.find((f) => f.name === name);
          if (!own && c.methods.some((x) => x.name === `set:${name}`)) { /* a write through the prototype's setter, not a slot */ }
          else if (own) { own.reassignedInMethod = true; own.methodWrites.push(n.right); }
          else if (ctorFields.has(name)) { /* unreachable, kept for clarity */ }
          else {
            c.bailouts.push(
              `method '${m.name}' assigns '${name}', which the constructor never sets @` +
              n.getStart());
          }
        }
        ts.forEachChild(n, walk);
      })(m.fn);
    }
  }

  /* Pass 4: per-scope shadowing, and candidates that buy nothing. */
  for (const c of cands) {
    if ((declsIn.get(c.scope)?.get(c.name) ?? 0) > 1) {
      c.bailouts.push("the name is declared more than once in its own scope");
    }
    if (c.methods.length === 0) {
      // A constructor with no prototype methods is a record factory. Shaping it
      // is not wrong, but it removes no dynInvoke, and the instance-shape work
      // belongs to a different pass.
      c.bailouts.push("no prototype methods");
    }
    c.bailouts = [...new Set(c.bailouts)];
  }
  return cands;
}

/* Diagnostic, matching the SCRIPTC_*_WHY convention (SCRIPTC_SETNEW_WHY and
 * friends): it reads the AST and prints, and it never lowers anything, so
 * setting it cannot change what the compiler builds. Character offsets rather
 * than lines because the inputs this matters for are minified to one line. */
function whyPrint(sf: ts.SourceFile, classes: readonly ProtoClass[]): void {
  const file = sf.fileName;
  for (const c of classes) {
    // A candidate whose ONLY objection is that it has no prototype methods is a
    // record factory, not a class anyone was hoping to lower. There are 130 of
    // those in zapo's bundle against 10 that carry a real verdict, and printing
    // them buries the answer.
    if (c.bailouts.length === 1 && c.bailouts[0] === "no prototype methods") continue;
    const verdict = c.bailouts.length === 0 ? "USABLE" : "refused";
    console.error(
      `[protoclass] ${verdict} '${c.name}' at ${file}:${c.ctor.getStart()}` +
        ` fields=${c.fields.length} methods=${c.methods.length}` +
        ` merged=${c.mergedMethods.length} protoConsts=${c.protoConsts.length}` +
        ` statics=${c.statics.length}` +
        ` shape={${c.fields.map((f) => f.name + (f.conditional ? "?" : "") +
          (f.reassignedInMethod ? "*" + String(f.methodWrites.length) : "")).join(",")}}`,
    );
    // Collapse by REASON: a refusal repeated at 7 offsets is one fact, and
    // the raw list ran to 1,612 lines on zapo's bundle, which is not a
    // diagnostic anyone reads. First offset is kept, since one example is
    // what you actually go and look at.
    const byReason = new Map<string, { n: number; first: string }>();
    for (const b of c.bailouts) {
      const at = b.lastIndexOf(" @");
      const reason = at >= 0 ? b.slice(0, at) : b;
      const where = at >= 0 ? b.slice(at + 2) : "";
      const e = byReason.get(reason);
      if (e) e.n++;
      else byReason.set(reason, { n: 1, first: where });
    }
    for (const [reason, e] of byReason) {
      console.error(
        `[protoclass]   bailout: ${reason}` +
          (e.first !== "" ? ` (${e.n}x, first @${e.first})` : ""),
      );
    }
  }
}

/** Only the classes safe to lower. Kept separate so callers cannot forget the check. */
export function usableProtoClasses(sf: ts.SourceFile): ProtoClass[] {
  const all = findProtoClasses(sf);
  if (process.env["SCRIPTC_PROTOCLASS_WHY"] !== undefined) whyPrint(sf, all);
  return all.filter((c) => c.bailouts.length === 0);
}
