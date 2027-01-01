/**
 * Call-private trees, stage 1: discovery and the no-escape proof. REPORT ONLY
 * (`SCRIPTC_CALLTREE=report`); nothing here changes what is emitted.
 *
 * A ROOT is a call from outside a JavaScript file into a function of that file
 * which first turns one of its parameters into an object of the file's own
 * (`x instanceof C || (x = C.create(x))`, or `p || (p = ... C.create() ...)`).
 * A root is ACCEPTED when code outside the file cannot come to hold that object,
 * its prototype chain or its constructor (the value walk below, not attacked yet).
 *
 * Finding targets is SPECULATIVE: the file's start-up code is evaluated
 * abstractly, and a later stage must check each target's identity at entry.
 * Only the value walk has to be sound: what it does not follow is outside. No name of a library, a file or a field is used.
 */
import * as ts from "./ts7/adapter.js";
import { isJsSourceFile } from "./program.js";

const STEP_LIMIT = 4_000_000;

const UNK: unique symbol = Symbol("unknown");

class Obj {
  readonly props = new Map<string, V>();
  /** Slots written twice with different values, or under an undecided condition. */
  readonly unstable = new Set<string>();
  constructor(
    public proto: Obj | null,
    readonly fn: ts.Node | null = null,
    readonly scope: Scope | null = null,
    readonly builtin: string | null = null,
  ) {}
  get(name: string): V {
    for (let o: Obj | null = this, i = 0; o !== null && i < 16; o = o.proto, i++) {
      const v = o.props.get(name);
      if (v !== undefined || o.props.has(name)) return v;
    }
    return undefined;
  }
}

type V = Obj | string | number | boolean | null | undefined | typeof UNK;

interface Scope {
  readonly vars: Map<string, V>;
  readonly parent: Scope | null;
  readonly self: V;
}

function lookup(scope: Scope | null, name: string): Scope | null {
  for (let s = scope; s !== null; s = s.parent) if (s.vars.has(name)) return s;
  return null;
}

type Fn = ts.Node & { parameters: ts.NodeArray<ts.ParameterDeclaration>; body?: ts.Node; name?: ts.Node };

function isFnNode(n: ts.Node): n is Fn {
  return ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
}

function paramNames(fn: Fn): string[] {
  return [...fn.parameters].map((p) => (ts.isIdentifier(p.name) ? p.name.text : "?"));
}

function strip(e: ts.Expression): ts.Expression {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
  return x;
}

/** `var` and function declarations of one function body, not of nested ones. */
function hoisted(body: ts.Node, vars: (name: string) => void, fns: (d: ts.FunctionDeclaration) => void): void {
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n)) {
      fns(n);
      return;
    }
    if (isFnNode(n)) return;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) vars(n.name.text);
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(body, walk);
}

const ASSIGN = (k: ts.SyntaxKind): boolean =>
  k === ts.SyntaxKind.EqualsToken ||
  (k >= ts.SyntaxKind.PlusEqualsToken && k <= ts.SyntaxKind.CaretEqualsToken);

/** The abstract start-up run of one file. */
class Startup {
  private steps = 0;
  private undecided = 0;
  private readonly active = new Map<Obj, number>();
  /** Every constructor whose prototype was touched. */
  readonly ctors = new Set<Obj>();
  /** Every closure made while the file started. */
  readonly closures: Obj[] = [];
  /** Every run of a closure, with the scope its parameters were bound in. */
  readonly activations: { f: Obj; scope: Scope }[] = [];
  /** Call sites that reached a closure of the file (or a builtin that keeps nothing). */
  readonly followed = new Set<ts.Node>();
  readonly objectProto = new Obj(null);
  private readonly globalScope: Scope;
  readonly exports: Obj;
  private readonly module: Obj;

  constructor(sf: ts.SourceFile) {
    const builtin = (name: string): Obj => new Obj(this.objectProto, null, null, name);
    const object = builtin("Object");
    for (const m of ["create", "getOwnPropertyNames", "keys", "defineProperty"]) object.props.set(m, builtin(m));
    this.module = new Obj(this.objectProto);
    const exports = new Obj(this.objectProto);
    this.module.props.set("exports", exports);
    this.globalScope = {
      vars: new Map<string, V>([["Object", object], ["module", this.module], ["exports", exports]]),
      parent: null,
      self: exports,
    };
    const top: Scope = { vars: new Map(), parent: this.globalScope, self: exports };
    this.declare(sf, top);
    for (const s of sf.statements) this.statement(s, top);
    const out = this.module.get("exports");
    this.exports = out instanceof Obj ? out : exports;
  }

  private declare(body: ts.Node, scope: Scope): void {
    hoisted(
      body,
      (name) => {
        if (!scope.vars.has(name)) scope.vars.set(name, undefined);
      },
      (d) => {
        if (d.name !== undefined) scope.vars.set(d.name.text, this.closure(d, scope));
      },
    );
  }

  private closure(node: ts.Node, scope: Scope): Obj {
    const f = new Obj(this.objectProto, node, scope);
    this.closures.push(f);
    return f;
  }

  private truth(v: V): boolean | null {
    if (v === UNK) return null;
    return v instanceof Obj ? true : Boolean(v);
  }

  private write(target: V, name: string, v: V): void {
    if (!(target instanceof Obj)) return;
    const old = target.props.get(name);
    if (target.props.has(name) && old !== v) target.unstable.add(name);
    if (this.undecided > 0) target.unstable.add(name);
    target.props.set(name, v);
  }

  private prototypeOf(f: Obj): Obj {
    let p = f.props.get("prototype");
    if (!(p instanceof Obj)) {
      p = new Obj(this.objectProto);
      p.props.set("constructor", f);
      f.props.set("prototype", p);
    }
    this.ctors.add(f);
    return p;
  }

  private member(target: V, name: string): V {
    if (!(target instanceof Obj)) return UNK;
    if (name === "prototype" && target.fn !== null) return this.prototypeOf(target);
    return target.get(name);
  }

  call(f: V, self: V, args: V[]): V {
    if (!(f instanceof Obj)) return UNK;
    if (f.builtin !== null) {
      const a = args[0];
      if (f.builtin === "create") return new Obj(a instanceof Obj ? a : null);
      if (f.builtin === "getOwnPropertyNames" || f.builtin === "keys") {
        if (!(a instanceof Obj)) return UNK;
        const out = new Obj(this.objectProto);
        [...a.props.keys()].forEach((k, i) => out.props.set(String(i), k));
        return out;
      }
      return UNK;
    }
    const node = f.fn;
    if (node === null || !isFnNode(node) || node.body === undefined || f.scope === null) return UNK;
    const depth = this.active.get(f) ?? 0;
    if (depth >= 2 || this.steps > STEP_LIMIT) return UNK;
    this.active.set(f, depth + 1);
    const scope: Scope = { vars: new Map(), parent: f.scope, self };
    paramNames(node).forEach((p, i) => scope.vars.set(p, args[i]));
    this.activations.push({ f, scope });
    let result: V = undefined;
    if (ts.isBlock(node.body)) {
      this.declare(node.body, scope);
      const done: { v?: V } = {};
      for (const s of node.body.statements) if (this.statement(s, scope, done)) break;
      result = done.v;
    } else result = this.expression(node.body as ts.Expression, scope);
    this.active.set(f, depth);
    return result;
  }

  /** True once a `return` was certainly taken. */
  private statement(s: ts.Node, scope: Scope, done: { v?: V } = {}): boolean {
    if (++this.steps > STEP_LIMIT) return true;
    if (ts.isVariableStatement(s)) this.declarations(s.declarationList, scope);
    else if (ts.isExpressionStatement(s)) this.expression(s.expression, scope);
    else if (ts.isReturnStatement(s)) {
      const v = s.expression === undefined ? undefined : this.expression(s.expression, scope);
      if (!(done.v instanceof Obj)) done.v = v;
      return this.undecided === 0;
    } else if (ts.isBlock(s)) {
      for (const c of s.statements) if (this.statement(c, scope, done)) return true;
    } else if (ts.isIfStatement(s)) {
      const t = this.truth(this.expression(s.expression, scope));
      if (t === true) return this.statement(s.thenStatement, scope, done);
      if (t === false) return s.elseStatement !== undefined && this.statement(s.elseStatement, scope, done);
      this.undecided++;
      this.statement(s.thenStatement, scope, done);
      if (s.elseStatement !== undefined) this.statement(s.elseStatement, scope, done);
      this.undecided--;
    } else if (ts.isForStatement(s)) {
      if (s.initializer !== undefined) {
        if (ts.isVariableDeclarationList(s.initializer)) this.declarations(s.initializer, scope);
        else this.expression(s.initializer as ts.Expression, scope);
      }
      this.undecided++;
      this.statement(s.statement, scope, done);
      this.undecided--;
    } else if (ts.isTryStatement(s)) this.statement(s.tryBlock, scope, done);
    return false;
  }

  private declarations(list: ts.VariableDeclarationList, scope: Scope): void {
    for (const d of list.declarations) {
      if (d.initializer === undefined) continue;
      const v = this.expression(d.initializer, scope);
      if (ts.isIdentifier(d.name)) (lookup(scope, d.name.text) ?? scope).vars.set(d.name.text, v);
    }
  }

  private key(e: ts.PropertyAccessExpression | ts.ElementAccessExpression, scope: Scope): string | null {
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    const k = this.expression(e.argumentExpression, scope);
    return typeof k === "string" || typeof k === "number" ? String(k) : null;
  }

  private expression(e: ts.Expression, scope: Scope): V {
    if (++this.steps > STEP_LIMIT) return UNK;
    const x = strip(e);
    if (ts.isIdentifier(x)) {
      if (x.text === "undefined") return undefined;
      const s = lookup(scope, x.text);
      return s === null ? UNK : s.vars.get(x.text);
    }
    if (ts.isStringLiteral(x)) return x.text;
    if (ts.isNumericLiteral(x)) return Number(x.text);
    if (x.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (x.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (x.kind === ts.SyntaxKind.NullKeyword) return null;
    if (x.kind === ts.SyntaxKind.ThisKeyword) return scope.self;
    if (isFnNode(x)) return this.closure(x, scope);
    if (ts.isObjectLiteralExpression(x)) {
      const o = new Obj(this.objectProto);
      for (const p of x.properties) {
        const n = (p as { name?: ts.Node }).name;
        if (n === undefined) continue;
        const name = ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : null;
        if (name === null) continue;
        if (ts.isPropertyAssignment(p)) o.props.set(name, this.expression(p.initializer, scope));
        else if (ts.isMethodDeclaration(p)) o.props.set(name, this.closure(p, scope));
        else if (ts.isShorthandPropertyAssignment(p)) o.props.set(name, lookup(scope, name)?.vars.get(name));
      }
      return o;
    }
    if (ts.isArrayLiteralExpression(x)) {
      const o = new Obj(this.objectProto);
      x.elements.forEach((el, i) => o.props.set(String(i), this.expression(el, scope)));
      return o;
    }
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) {
      const target = this.expression(x.expression, scope);
      const k = this.key(x, scope);
      return k === null ? UNK : this.member(target, k);
    }
    if (ts.isCallExpression(x)) {
      const callee = strip(x.expression);
      let self: V = undefined;
      let f: V;
      if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        self = this.expression(callee.expression, scope);
        const k = this.key(callee, scope);
        f = k === null ? UNK : this.member(self, k);
      } else f = this.expression(callee, scope);
      if (f instanceof Obj && (f.fn !== null || f.builtin !== null)) this.followed.add(x);
      return this.call(f, self, x.arguments.map((a) => this.expression(a, scope)));
    }
    if (ts.isNewExpression(x)) {
      const f = this.expression(x.expression, scope);
      const args = (x.arguments ?? []).map((a) => this.expression(a, scope));
      if (!(f instanceof Obj) || f.fn === null) return UNK;
      const self = new Obj(this.prototypeOf(f));
      const out = this.call(f, self, args);
      return out instanceof Obj ? out : self;
    }
    if (ts.isConditionalExpression(x)) {
      const t = this.truth(this.expression(x.condition, scope));
      if (t !== null) return this.expression(t ? x.whenTrue : x.whenFalse, scope);
      this.undecided++;
      const a = this.expression(x.whenTrue, scope);
      const b = this.expression(x.whenFalse, scope);
      this.undecided--;
      return a instanceof Obj ? a : b;
    }
    if (ts.isBinaryExpression(x)) return this.binary(x, scope);
    if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) {
      const t = this.truth(this.expression(x.operand, scope));
      return t === null ? UNK : !t;
    }
    return UNK;
  }

  private binary(x: ts.BinaryExpression, scope: Scope): V {
    const op = x.operatorToken.kind;
    if (ASSIGN(op)) {
      const v = op === ts.SyntaxKind.EqualsToken ? null : UNK;
      const left = strip(x.left);
      if (ts.isIdentifier(left)) {
        const rhs = this.expression(x.right, scope);
        const out = v === UNK ? UNK : rhs;
        (lookup(scope, left.text) ?? this.globalScope).vars.set(left.text, out);
        return out;
      }
      if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        const target = this.expression(left.expression, scope);
        const k = this.key(left, scope);
        const rhs = this.expression(x.right, scope);
        const out = v === UNK ? UNK : rhs;
        if (k !== null) {
          if (k === "prototype" && target instanceof Obj && out instanceof Obj) {
            this.ctors.add(target);
            if (!out.props.has("constructor")) out.props.set("constructor", target);
          }
          this.write(target, k, out);
        }
        return out;
      }
      return this.expression(x.right, scope);
    }
    const a = this.expression(x.left, scope);
    if (op === ts.SyntaxKind.CommaToken) return this.expression(x.right, scope);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const t = this.truth(a);
      const short = op === ts.SyntaxKind.BarBarToken;
      if (t !== null) return t === short ? a : this.expression(x.right, scope);
      this.undecided++;
      const b = this.expression(x.right, scope);
      this.undecided--;
      return b;
    }
    this.expression(x.right, scope);
    return UNK;
  }

  /** A `.`-path from a closure's scope, without running anything. */
  pure(e: ts.Expression, scope: Scope, locals: ReadonlySet<string>): V {
    const x = strip(e);
    if (ts.isIdentifier(x)) {
      if (locals.has(x.text)) return UNK;
      const s = lookup(scope, x.text);
      return s === null ? UNK : s.vars.get(x.text);
    }
    if (ts.isPropertyAccessExpression(x)) return this.member(this.pure(x.expression, scope, locals), x.name.text);
    return UNK;
  }

  protoObject(ctor: Obj): Obj {
    return this.prototypeOf(ctor);
  }
}

/* ---- the value walk: what can code outside the file come to hold ----
 *
 * One flow-insensitive points-to pass over a whole file, top level included, run
 * to a fixed point. A value the walk does not follow goes OUTSIDE, and what is
 * outside is read, written and called by anyone. The proof for a codec root is
 * that its writer (or reader), that object's constructor and prototype chain
 * are never outside. Functions that return functions are analysed once per call
 * site, so that two modules made by one factory do not share a slot. */

/** The closed list: every way a value moves that is not "outside". One row per
 * allow, its argument beside it; a row can be taken out alone
 * (`SCRIPTC_CALLTREE_WITHOUT=<row>`), and then the value goes outside there. */
const ROWS: readonly string[] = [
  "binding", // a declared name of the file: every read of it is followed
  "member-write", // a slot of an object of the file: every read of that object is followed, and an object outside takes its slots with it
  "member-read", // yields what the slot, or its prototype chain, holds
  "call", // a function of the file: parameters, this and the result are followed
  "construct", // `new` on a function of the file: the instance is followed, with its prototype chain
  "return", // reaches the call expression, or outside when outside made the call
  "literal", // an object or array literal holds its values as slots
  "choose", // ?:, ||, &&, ?? and the comma yield one of their operands and keep nothing
  "test", // a strict or null comparison, !, typeof, instanceof, in, and a condition yield a primitive
  "discard", // an expression statement drops the value
  "object-create", // Object.create makes an object of the file with that prototype
  "define-property", // puts a value or an accessor in one slot of the target
  "property-names", // Object.keys and getOwnPropertyNames yield strings
  "function-call", // .call and .apply run the function with the given this and arguments
  "idiom-return", // a codec returns its own writer: only the call site sees it, and every site but a consumed one leaves the counter up
  "handover", // a codec passes its writer or reader to a nested codec: the callee is tested against the pinned one before the call
];

const WALK_LIMIT = 12_000_000;
/** Lab counters: distinct facts, queued items, and which of them repeat a fact held. */
const COUNT = { facts: 0, queued: 0, adds: 0, heldAtQueue: 0, heldAtRun: 0, ran: 0 };

class Flow {
  readonly has = new Set<Ob>();
  readonly to = new Set<Flow>();
  readonly on: ((o: Ob) => void)[] = [];
}

class Ob {
  why: string | null = null;
  held: string | null = null;
  accessor = false;
  /** Read or written under a key that is not a literal. */
  computed = false;
  readonly slots = new Map<string, Flow>();
  readonly protos = new Set<Ob>();
  any: Flow | null = null;
  star: Flow | null = null;
  constructor(
    readonly kind: "object" | "function" | "builtin",
    readonly node: ts.Node | null,
    readonly env: Frame | null,
    readonly name: string,
  ) {}
}

interface Codec {
  /** The parameter that holds the writer or reader. */
  readonly param: number;
  readonly paramName: string;
  /** The constructor expression of the converting or defaulting statement. */
  readonly ctor: ts.Expression;
  /** The property name the function is assigned to (`x.<as> = function`). */
  readonly as: string;
  /** `p instanceof C || (p = C.create(p))`, not `p || (p = ...)`. */
  readonly convert: boolean;
  readonly node: ts.Node;
}

interface Frame {
  readonly parent: Frame | null;
  readonly vars: Map<string, Flow>;
  readonly self: Flow;
  readonly ret: Flow;
  /** What `return <the codec's own parameter>` yields. */
  readonly own: Flow;
  readonly codec: Codec | null;
  readonly depth: number;
  readonly made: Map<ts.Node, Ob>;
  /** What a converting codec was handed, before the conversion. */
  readonly incoming: Flow;
  fn: ts.Node | null;
}

interface Args {
  readonly fixed: readonly Flow[];
  /** Values any parameter, and `arguments`, may take besides. */
  readonly rest: Flow | null;
}

/** Method names that a plain object, array or function answers without owning. */
const INHERITED = new Set<string>(
  [Object.prototype, Array.prototype, Function.prototype].flatMap((p) => Object.getOwnPropertyNames(p)),
);

function codecOf(fn: Fn): Codec | null {
  const p = fn.parent;
  if (p === undefined || !ts.isBinaryExpression(p) || (p.right as ts.Node) !== (fn as ts.Node) || !ts.isPropertyAccessExpression(p.left)) return null;
  if (fn.body === undefined || !ts.isBlock(fn.body)) return null;
  const first = fn.body.statements[0];
  if (first === undefined) return null;
  const names = paramNames(fn);
  const as = p.left.name.text;
  let out: Codec | null = null;
  const visit = (n: ts.Node): void => {
    if (out !== null || isFnNode(n)) return;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const left = strip(n.left);
      const right = strip(n.right);
      if (ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(right.left)) {
        const paramName = right.left.text;
        const param = names.indexOf(paramName);
        let ctor: ts.Expression | null = null;
        if (ts.isIdentifier(left) && left.text === paramName) {
          const find = (e: ts.Node): void => {
            if (ctor !== null) return;
            if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "create") ctor = e.expression.expression;
            else ts.forEachChild(e, find);
          };
          find(right.right);
        } else if (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) ctor = left.right;
        if (param >= 0 && ctor !== null) out = { param, paramName, ctor, as, convert: !ts.isIdentifier(left), node: n };
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(first);
  return out;
}

class Walk {
  private queue: (() => void)[] = [];
  steps = 0;
  private readonly outside = new Ob("builtin", null, null, "outside");
  private readonly out = new Flow();
  private readonly nothing = new Flow();
  private readonly builtins = new Map<string, Flow>();
  private readonly frames = new Map<Ob, Map<string, Frame>>();
  readonly byNode = new Map<ts.Node, Frame[]>();
  private readonly factories = new Map<ts.Node, boolean>();
  private readonly ids = new Map<object, number>();
  private traced = 0;
  private readonly sinks = new Map<string, Flow>();
  private readonly objects: Ob[] = [];
  private readonly every: Frame[] = [];
  /** A construct that makes every verdict of the file false. */
  broken: string | null = null;

  constructor(
    private readonly sf: ts.SourceFile,
    private readonly without: string,
  ) {
    const began = performance.now();
    this.out.has.add(this.outside);
    const top = this.frame(null, null, 0);
    this.add(top.self, this.outside);
    this.declare(sf, top);
    for (const s of sf.statements) this.statement(s, top);
    // First in, first out, a generation at a time.
    while (this.queue.length > 0 && this.steps < WALK_LIMIT) {
      const now = this.queue;
      this.queue = [];
      for (const task of now) {
        task();
        if (++COUNT.ran % 1_000_000 === 0) this.count();
      }
      this.steps += now.length;
      if (process.env["SCRIPTC_CALLTREE_TRACE"] !== undefined && this.steps > this.traced + 1_000_000) {
        this.traced = this.steps;
        process.stderr.write(`walk steps ${this.steps} queued ${this.queue.length} objects ${this.objects.length} frames ${this.every.length} ms ${(performance.now() - began).toFixed(0)}\n`);
        const big: [number, string][] = [];
        for (const o of this.objects) for (const [n, f] of o.slots) if (f.has.size > 200) big.push([f.has.size, `${o.name}.${n}`]);
        for (const o of this.objects) for (const [n, f] of [["*", o.star], ["?", o.any]] as const) if (f !== null && f.has.size > 200) big.push([f.has.size, `${o.name}.${n}`]);
        for (const fr of this.every) for (const [n, f] of fr.vars) if (f.has.size > 200) big.push([f.has.size, `var ${n}@${fr.fn === null ? 0 : this.at(fr.fn)}`]);
        big.sort((a, b) => b[0] - a[0]);
        process.stderr.write(`walk big ${big.length}: ${big.slice(0, 8).map(([n, name]) => `${n} ${name}`).join(", ")}\n`);
      }
    }
    this.count();
    this.top();
    if (this.queue.length > 0) this.broken = `not settled after ${this.steps} steps`;
  }

  private readonly live: Flow[] = [];
  private readonly labels = new WeakMap<Flow, string>();

  private count(): void {
    process.stderr.write(`walk count steps ${COUNT.ran} distinct ${COUNT.facts} queued ${COUNT.queued} adds ${COUNT.adds} held_at_queue ${COUNT.heldAtQueue} held_at_run ${COUNT.heldAtRun} waiting ${COUNT.queued - COUNT.ran}\n`);
  }

  private top(): void {
    const names = new Map<Flow, string>();
    for (const o of this.objects) {
      for (const [n, f] of o.slots) names.set(f, `slot ${o.name}.${n}`);
      if (o.star !== null) names.set(o.star, `unknown-key writes of ${o.name}`);
      if (o.any !== null) names.set(o.any, `every slot of ${o.name}`);
    }
    for (const fr of this.every) {
      const at = fr.fn === null ? 0 : this.at(fr.fn);
      for (const [n, f] of fr.vars) names.set(f, `var ${n}@${at}`);
      for (const [n, f] of [["this", fr.self], ["return", fr.ret]] as const) names.set(f, `${n}@${at}`);
    }
    for (const [why, f] of this.sinks) names.set(f, `sink ${why.slice(0, 120)}`);
    const seen = new Set<Flow>(this.live);
    for (const f of [...seen].sort((a, b) => b.has.size - a.has.size).slice(0, 10)) {
      process.stderr.write(`walk node ${f.has.size} out ${f.to.size} watchers ${f.on.length} ${names.get(f) ?? this.labels.get(f) ?? "temporary"}\n`);
    }
  }

  private row(name: string): boolean {
    return name !== this.without && ROWS.includes(name);
  }

  private at(n: ts.Node): number {
    return n.getStart(this.sf);
  }

  private id(o: object): number {
    let n = this.ids.get(o);
    if (n === undefined) this.ids.set(o, (n = this.ids.size));
    return n;
  }

  private add(into: Flow, o: Ob): void {
    if (into.has.has(o)) {
      COUNT.heldAtRun++;
      return;
    }
    into.has.add(o);
    COUNT.facts++;
    this.live.push(into);
    for (const next of into.to) {
      COUNT.queued++;
      COUNT.adds++;
      if (next.has.has(o)) COUNT.heldAtQueue++;
      this.queue.push(() => this.add(next, o));
    }
    for (const f of into.on) {
      COUNT.queued++;
      this.queue.push(() => f(o));
    }
  }

  private edge(from: Flow, to: Flow): void {
    if (from === to || from.to.has(to)) return;
    from.to.add(to);
    for (const o of from.has) {
      COUNT.queued++;
      COUNT.adds++;
      if (to.has.has(o)) COUNT.heldAtQueue++;
      this.queue.push(() => this.add(to, o));
    }
  }

  private watch(flow: Flow, f: (o: Ob) => void): void {
    const seen = new Set<Ob>();
    const once = (o: Ob): void => {
      if (seen.has(o)) return;
      seen.add(o);
      f(o);
    };
    flow.on.push(once);
    for (const o of flow.has) {
      COUNT.queued++;
      this.queue.push(() => once(o));
    }
  }

  private one(o: Ob): Flow {
    const f = new Flow();
    f.has.add(o);
    return f;
  }

  /* ---- objects ---- */

  private ob(kind: "object" | "function", node: ts.Node, env: Frame | null, name: string): Ob {
    const o = new Ob(kind, node, env, name);
    this.objects.push(o);
    return o;
  }

  private slot(o: Ob, name: string): Flow {
    if (o === this.outside) return this.out;
    let f = o.slots.get(name);
    if (f === undefined) {
      o.slots.set(name, (f = new Flow()));
      if (o.star !== null) this.edge(o.star, f);
      if (o.any !== null) this.edge(f, o.any);
      for (const p of o.protos) this.edge(this.slot(p, name), f);
      if (o.held !== null) this.edge(f, this.sink(o.held));
    }
    return f;
  }

  private any(o: Ob): Flow {
    if (o === this.outside) return this.out;
    if (o.any === null) {
      o.any = new Flow();
      for (const f of o.slots.values()) this.edge(f, o.any);
      this.edge(this.star(o), o.any);
      for (const p of o.protos) this.edge(this.any(p), o.any);
    }
    return o.any;
  }

  private star(o: Ob): Flow {
    if (o.star === null) {
      o.star = new Flow();
      for (const f of o.slots.values()) this.edge(o.star, f);
    }
    return o.star;
  }

  private inherit(o: Ob, p: Ob): void {
    if (o === this.outside || o === p || o.protos.has(p)) return;
    o.protos.add(p);
    for (const [name, f] of o.slots) this.edge(this.slot(p, name), f);
    if (o.any !== null) this.edge(this.any(p), o.any);
    if (o.why !== null) this.escape(p, o.why);
  }

  private escape(o: Ob, why: string): void {
    if (o === this.outside || o.why !== null) return;
    o.why = why;
    if (o.kind === "builtin") return;
    const held = `held by ${o.name}, ${why}`;
    o.held = held.length > 300 ? `${held.slice(0, 300)}...` : held;
    const sink = this.sink(o.held);
    for (const f of o.slots.values()) this.edge(f, sink);
    this.add(this.star(o), this.outside);
    this.edge(this.star(o), sink);
    for (const p of o.protos) this.escape(p, `a prototype of ${o.name}, ${why}`);
    if (o.kind === "function") this.invoke(o, this.out, { fixed: [], rest: this.out }, sink, null, true);
  }

  private sink(why: string): Flow {
    let f = this.sinks.get(why);
    if (f === undefined) {
      this.sinks.set(why, (f = new Flow()));
      this.watch(f, (o) => this.escape(o, why));
    }
    return f;
  }

  private drop(value: Flow, why: string, n: ts.Node): void {
    this.edge(value, this.sink(`${why} at ${this.at(n)}`));
  }

  private make(n: ts.Node, frame: Frame, name: string): Ob {
    let o = frame.made.get(n);
    if (o === undefined) frame.made.set(n, (o = this.ob("object", n, frame, `${name}@${this.at(n)}`)));
    return o;
  }

  private closure(n: Fn, frame: Frame): Ob {
    let o = frame.made.get(n);
    if (o === undefined) {
      frame.made.set(n, (o = this.ob("function", n, frame, `function@${this.at(n)}`)));
      if (!ts.isArrowFunction(n)) {
        const proto = this.ob("object", n, frame, `prototype@${this.at(n)}`);
        this.add(this.slot(proto, "constructor"), o);
        this.add(this.slot(o, "prototype"), proto);
      }
    }
    return o;
  }

  /* ---- functions ---- */

  private frame(parent: Frame | null, codec: Codec | null, depth: number): Frame {
    const f: Frame = { parent, vars: new Map(), self: new Flow(), ret: new Flow(), own: new Flow(), codec, depth, made: new Map(), incoming: new Flow(), fn: null };
    this.every?.push(f);
    return f;
  }

  private factory(fn: Fn): boolean {
    let known = this.factories.get(fn);
    if (known === undefined) {
      known = false;
      const holds = (n: ts.Node): void => {
        if (isFnNode(n)) known = true;
        else ts.forEachChild(n, holds);
      };
      const returns = (n: ts.Node): void => {
        if (isFnNode(n)) return;
        if (ts.isReturnStatement(n) && n.expression !== undefined) holds(n.expression);
        else ts.forEachChild(n, returns);
      };
      if (fn.body !== undefined) {
        if (ts.isBlock(fn.body)) ts.forEachChild(fn.body, returns);
        else holds(fn.body);
      }
      this.factories.set(fn, known);
    }
    return known;
  }

  private declare(body: ts.Node, frame: Frame): void {
    const fns: ts.FunctionDeclaration[] = [];
    hoisted(
      body,
      (name) => {
        if (!frame.vars.has(name)) frame.vars.set(name, new Flow());
      },
      (d) => {
        if (d.name !== undefined && !frame.vars.has(d.name.text)) frame.vars.set(d.name.text, new Flow());
        fns.push(d);
      },
    );
    for (const d of fns) if (d.name !== undefined) this.add(frame.vars.get(d.name.text)!, this.closure(d, frame));
  }

  private enter(f: Ob, site: ts.Node | null): Frame | null {
    const fn = f.node as Fn;
    const env = f.env!;
    const key = site !== null && env.depth < 3 && this.factory(fn) ? `${this.at(site)}.${this.id(env)}` : "";
    let all = this.frames.get(f);
    if (all === undefined) this.frames.set(f, (all = new Map()));
    let frame = all.get(key);
    if (frame !== undefined) return frame;
    all.set(key, (frame = this.frame(env, codecOf(fn), env.depth + (key === "" ? 0 : 1))));
    frame.fn = fn;
    let list = this.byNode.get(fn);
    if (list === undefined) this.byNode.set(fn, (list = []));
    list.push(frame);
    const body = fn.body;
    if (body === undefined) return frame;
    for (const p of fn.parameters) {
      const v = new Flow();
      if (ts.isIdentifier(p.name)) frame.vars.set(p.name.text, v);
      else this.unlisted(p, frame);
      if (p.initializer !== undefined) this.edge(this.value(p.initializer, frame), v);
    }
    if (fn.name !== undefined && ts.isFunctionExpression(fn) && ts.isIdentifier(fn.name)) frame.vars.set(fn.name.text, this.one(f));
    this.declare(body, frame);
    if (ts.isBlock(body)) for (const s of body.statements) this.statement(s, frame);
    else this.edge(this.value(body as ts.Expression, frame), frame.ret);
    return frame;
  }

  private invoke(f: Ob, self: Flow, args: Args, result: Flow, site: ts.Node | null, fromOutside: boolean, keep = -1): void {
    if (f === this.outside) {
      const why = `passed to an unknown callee at ${site === null ? 0 : this.at(site)}`;
      args.fixed.forEach((a, i) => {
        if (i !== keep) this.edge(a, this.sink(why));
      });
      if (args.rest !== null) this.edge(args.rest, this.sink(why));
      this.edge(self, this.sink(`receiver of an unknown method at ${site === null ? 0 : this.at(site)}`));
      this.add(result, this.outside);
      return;
    }
    if (f.kind === "builtin") {
      this.builtin(f.name, args, result, site);
      return;
    }
    if (f.kind !== "function") return;
    const fn = f.node as Fn;
    const modifiers = (fn as unknown as { modifiers?: readonly ts.Node[]; asteriskToken?: ts.Node });
    if (modifiers.asteriskToken !== undefined || modifiers.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true) {
      this.unlisted(fn, f.env!);
      this.invoke(this.outside, self, args, result, site, fromOutside);
      return;
    }
    const frame = this.enter(f, site);
    if (frame === null) return;
    fn.parameters.forEach((p, i) => {
      if (!ts.isIdentifier(p.name)) return;
      const v = frame.vars.get(p.name.text)!;
      if (p.dotDotDotToken !== undefined) {
        const rest = this.make(p, frame, "rest");
        for (const a of args.fixed.slice(i)) this.edge(a, this.star(rest));
        if (args.rest !== null) this.edge(args.rest, this.star(rest));
        this.add(v, rest);
        return;
      }
      const to = frame.codec !== null && frame.codec.convert && i === frame.codec.param ? [v, frame.incoming] : [v];
      for (const into of to) {
        if (args.fixed[i] !== undefined) this.edge(args.fixed[i]!, into);
        if (args.rest !== null) this.edge(args.rest, into);
      }
    });
    const list = frame.vars.get("arguments");
    if (list !== undefined) {
      for (const o of list.has) {
        for (const a of args.fixed) this.edge(a, this.star(o));
        if (args.rest !== null) this.edge(args.rest, this.star(o));
      }
    }
    this.edge(self, frame.self);
    if (this.row("return")) {
      this.edge(frame.ret, result);
      if (!fromOutside) this.edge(frame.own, result);
    } else this.drop(frame.ret, "returned (row return is out)", fn);
  }

  private builtin(name: string, args: Args, result: Flow, site: ts.Node | null): void {
    const call = site !== null && (ts.isCallExpression(site) || ts.isNewExpression(site)) ? site : null;
    const [a, b, c] = args.fixed;
    const unknown = (): void => this.invoke(this.outside, this.nothing, args, result, site, false);
    // Code made from a text can name anything in scope.
    if (name === "eval") this.broken = `eval at ${site === null ? 0 : this.at(site)}`;
    if (call === null) return unknown();
    if (name === "Object.create" && a !== undefined && this.row("object-create")) {
      const o = this.ob("object", call, null, `Object.create@${this.at(call)}.${this.id(a)}`);
      this.watch(a, (p) => this.inherit(o, p));
      if (b !== undefined) this.drop(b, "a property table", call);
      this.add(result, o);
    } else if (name === "Object.defineProperty" && a !== undefined && c !== undefined && this.row("define-property")) {
      const key = call.arguments?.[1];
      const slotName = key !== undefined && ts.isStringLiteral(key) ? key.text : null;
      this.watch(a, (o) => {
        if (o === this.outside) return this.drop(c, "defined on an outside object", call);
        const into = slotName === null ? this.star(o) : this.slot(o, slotName);
        this.watch(c, (d) => {
          if (d === this.outside) return this.add(into, this.outside);
          this.edge(this.slot(d, "value"), into);
          this.watch(this.slot(d, "get"), (g) => {
            o.accessor = true;
            this.invoke(g, this.one(o), { fixed: [], rest: null }, into, call, false);
          });
          this.watch(this.slot(d, "set"), (g) => {
            o.accessor = true;
            this.invoke(g, this.one(o), { fixed: [this.any(o)], rest: this.out }, this.sink("returned by a setter"), call, false);
          });
        });
      });
      this.edge(a, result);
    } else if ((name === "Object.keys" || name === "Object.getOwnPropertyNames") && this.row("property-names")) {
      this.add(result, this.make(call, this.scratch, "names"));
    } else unknown();
  }

  /* ---- syntax ---- */

  private readonly mentioned = new Map<ts.Node, Set<string>>();
  private readonly scratch: Frame = this.frame(null, null, 0);

  private lookup(frame: Frame, name: string): Flow | null {
    for (let f: Frame | null = frame; f !== null; f = f.parent) {
      const v = f.vars.get(name);
      if (v !== undefined) return v;
    }
    return null;
  }

  private free(name: string): Flow {
    if (name === "undefined") return this.nothing;
    if (name !== "Object" && name !== "eval") return this.out;
    let f = this.builtins.get(name);
    if (f === undefined) {
      const o = new Ob("builtin", null, null, name);
      this.builtins.set(name, (f = this.one(o)));
      if (name === "Object") {
        for (const m of ["create", "defineProperty", "keys", "getOwnPropertyNames"]) this.add(this.slot(o, m), new Ob("builtin", null, null, `Object.${m}`));
        this.add(this.star(o), this.outside);
        for (const [n, s] of o.slots) if (!["create", "defineProperty", "keys", "getOwnPropertyNames"].includes(n)) this.add(s, this.outside);
      }
    }
    return f;
  }

  /** A node the list does not name: every value it mentions goes outside. */
  private unlisted(n: ts.Node, frame: Frame): Flow {
    const why = `unlisted syntax (kind ${n.kind}) at ${this.at(n)}`;
    const visit = (x: ts.Node): void => {
      if (ts.isIdentifier(x)) {
        const p = x.parent;
        if (p !== undefined && ts.isPropertyAccessExpression(p) && p.name === x) return;
        const v = this.lookup(frame, x.text);
        if (v !== null) this.edge(v, this.sink(why));
      } else if (x.kind === ts.SyntaxKind.ThisKeyword) this.edge(frame.self, this.sink(why));
      else if (isFnNode(x)) this.escape(this.closure(x, frame), why);
      else ts.forEachChild(x, visit);
    };
    visit(n);
    return this.out;
  }

  private value(e: ts.Expression, frame: Frame): Flow {
    const flow = this.evaluate(e, frame);
    if (!this.labels.has(flow)) this.labels.set(flow, `${ts.isCallExpression(e) ? "result of call" : "expression"}@${this.at(e)}`);
    return flow;
  }

  private evaluate(e: ts.Expression, frame: Frame): Flow {
    const x = strip(e);
    if (ts.isIdentifier(x)) {
      if (x.text === "arguments") {
        let v = frame.vars.get("arguments");
        if (v === undefined) {
          // Bound before any caller is known: every call of this frame is taken to pass anything.
          frame.vars.set("arguments", (v = new Flow()));
          const list = this.make(x, frame, "arguments");
          for (const [, p] of frame.vars) if (p !== v) this.edge(p, this.star(list));
          this.add(v, list);
        }
        return v;
      }
      return this.lookup(frame, x.text) ?? this.free(x.text);
    }
    if (x.kind === ts.SyntaxKind.ThisKeyword) return frame.self;
    if (
      ts.isStringLiteral(x) || ts.isNumericLiteral(x) || ts.isRegularExpressionLiteral(x) ||
      x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.NullKeyword ||
      x.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
    ) return this.nothing;
    if (ts.isFunctionExpression(x) || ts.isArrowFunction(x)) return this.one(this.closure(x, frame));
    if (ts.isPropertyAccessExpression(x)) return this.read(this.value(x.expression, frame), x.name.text, x);
    if (ts.isElementAccessExpression(x)) {
      const target = this.value(x.expression, frame);
      const key = strip(x.argumentExpression);
      if (ts.isStringLiteral(key)) return this.read(target, key.text, x);
      this.drop(this.value(key, frame), "used as a key", x);
      return this.read(target, null, x);
    }
    if (ts.isCallExpression(x)) return this.call(x, frame);
    if (ts.isNewExpression(x)) return this.construct(x, frame);
    if (ts.isBinaryExpression(x)) return this.binary(x, frame);
    const result = new Flow();
    if (ts.isConditionalExpression(x) && this.row("choose")) {
      this.value(x.condition, frame);
      this.edge(this.value(x.whenTrue, frame), result);
      this.edge(this.value(x.whenFalse, frame), result);
      return result;
    }
    if (ts.isObjectLiteralExpression(x) && this.row("literal")) {
      const o = this.make(x, frame, "literal");
      for (const p of x.properties) {
        const key = (p as { name?: ts.Node }).name;
        const name = key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key)) ? key.text : null;
        if (ts.isPropertyAssignment(p)) {
          const v = this.value(p.initializer, frame);
          if (name === null) this.drop(v, "under a computed name", p);
          else this.edge(v, this.slot(o, name));
        } else if (ts.isShorthandPropertyAssignment(p)) this.edge(this.value(p.name as ts.Expression, frame), this.slot(o, p.name.getText(this.sf)));
        else if (ts.isMethodDeclaration(p) && name !== null) this.add(this.slot(o, name), this.closure(p, frame));
        else {
          o.accessor = true;
          this.unlisted(p, frame);
          if (name !== null) this.add(this.slot(o, name), this.outside);
        }
      }
      this.add(result, o);
      return result;
    }
    if (ts.isArrayLiteralExpression(x) && this.row("literal")) {
      const o = this.make(x, frame, "array");
      for (const el of x.elements) {
        if (ts.isSpreadElement(el)) this.drop(this.value(el.expression, frame), "spread", el);
        else this.edge(this.value(el, frame), this.star(o));
      }
      this.add(result, o);
      return result;
    }
    if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken && this.row("test")) {
      this.value(x.operand, frame);
      return this.nothing;
    }
    if ((ts.isTypeOfExpression(x) || ts.isVoidExpression(x) || ts.isDeleteExpression(x)) && this.row("test")) {
      this.value(x.expression, frame);
      return this.nothing;
    }
    if (ts.isPrefixUnaryExpression(x) || ts.isPostfixUnaryExpression(x)) {
      this.drop(this.value(x.operand as ts.Expression, frame), "coerced", x);
      return this.nothing;
    }
    return this.unlisted(x, frame);
  }

  private read(target: Flow, name: string | null, n: ts.Node): Flow {
    const result = new Flow();
    if (!this.row("member-read")) {
      this.drop(target, "read from (row member-read is out)", n);
      this.add(result, this.outside);
      return result;
    }
    this.watch(target, (o) => {
      if (name === null) o.computed = true;
      this.edge(name === null ? this.any(o) : this.slot(o, name), result);
    });
    return result;
  }

  private args(list: readonly ts.Expression[], frame: Frame): Args {
    let rest: Flow | null = null;
    const fixed: Flow[] = [];
    for (const a of list) {
      if (ts.isSpreadElement(a)) {
        this.drop(this.value(a.expression, frame), "spread", a);
        rest = this.out;
      } else fixed.push(this.value(a, frame));
    }
    return { fixed, rest };
  }

  private construct(x: ts.NewExpression, frame: Frame): Flow {
    const target = this.value(x.expression, frame);
    const args = this.args(x.arguments ?? [], frame);
    const result = new Flow();
    this.watch(target, (f) => {
      if (f === this.outside || f.kind !== "function" || !this.row("construct")) {
        this.invoke(this.outside, this.nothing, args, result, x, false);
        return;
      }
      const o = this.ob("object", x, frame, `new@${this.at(x)}.${this.id(f)}`);
      this.watch(this.slot(f, "prototype"), (p) => this.inherit(o, p));
      this.add(result, o);
      this.invoke(f, this.one(o), args, result, x, false);
    });
    return result;
  }

  private call(x: ts.CallExpression, frame: Frame): Flow {
    const callee = strip(x.expression);
    const result = new Flow();
    const followed = this.row("call");
    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
      const target = this.value(callee.expression, frame);
      let name: string | null = null;
      if (ts.isPropertyAccessExpression(callee)) name = callee.name.text;
      else {
        const key = strip(callee.argumentExpression);
        if (ts.isStringLiteral(key)) name = key.text;
        else this.drop(this.value(key, frame), "used as a key", callee);
      }
      const args = this.args(x.arguments, frame);
      const codec = frame.codec;
      const keep = codec !== null && name === codec.as && this.row("handover") ? codec.param : -1;
      this.watch(target, (o) => {
        const self = this.one(o);
        if ((name === "call" || name === "apply") && o.kind !== "object" && this.row("function-call")) {
          const [first, ...others] = args.fixed;
          let forwarded: Args = { fixed: others, rest: args.rest };
          if (name === "apply") {
            const spread = new Flow();
            if (others[0] !== undefined) this.watch(others[0], (list) => this.edge(this.any(list), spread));
            forwarded = { fixed: [], rest: spread };
          }
          if (o === this.outside) this.invoke(o, first ?? this.nothing, forwarded, result, x, false);
          else this.invoke(o, first ?? this.nothing, forwarded, result, x, false);
          return;
        }
        if (!followed) return this.invoke(this.outside, self, args, result, x, false);
        if (o !== this.outside && name !== null && INHERITED.has(name)) this.invoke(this.outside, self, args, result, x, false);
        this.watch(name === null ? this.any(o) : this.slot(o, name), (f) => this.invoke(f, self, args, result, x, false, keep));
      });
      return result;
    }
    const target = this.value(callee, frame);
    const args = this.args(x.arguments, frame);
    this.watch(target, (f) => this.invoke(followed ? f : this.outside, this.nothing, args, result, x, false));
    return result;
  }

  private write(left: ts.Expression, v: Flow, frame: Frame): void {
    const x = strip(left);
    if (ts.isIdentifier(x)) {
      const into = this.lookup(frame, x.text);
      if (into !== null && this.row("binding")) this.edge(v, into);
      else this.drop(v, "stored in a global", x);
      return;
    }
    if ((ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) && this.row("member-write")) {
      const target = this.value(x.expression, frame);
      let name: string | null = null;
      if (ts.isPropertyAccessExpression(x)) name = x.name.text;
      else {
        const key = strip(x.argumentExpression);
        if (ts.isStringLiteral(key)) name = key.text;
        else this.drop(this.value(key, frame), "used as a key", x);
      }
      this.watch(target, (o) => {
        if (o === this.outside) this.drop(v, "stored on an outside object", x);
        else {
          if (name === null) o.computed = true;
          this.edge(v, name === null ? this.star(o) : this.slot(o, name));
        }
      });
      return;
    }
    this.drop(v, "stored", x);
    this.unlisted(x, frame);
  }

  private binary(x: ts.BinaryExpression, frame: Frame): Flow {
    const op = x.operatorToken.kind;
    const K = ts.SyntaxKind;
    const codec = frame.codec;
    if (codec !== null && codec.convert && x === codec.node) {
      this.value(x.left, frame);
      const assign = strip(x.right) as ts.BinaryExpression;
      const made = frame.vars.get(codec.paramName)!;
      // On this branch the parameter is no instance of the constructor.
      const before = new Flow();
      const ctor = this.value(codec.ctor, frame);
      this.watch(frame.incoming, (o) => {
        if (!instanceOf(o, ctor)) this.add(before, o);
      });
      frame.vars.set(codec.paramName, before);
      const value = this.value(assign.right, frame);
      frame.vars.set(codec.paramName, made);
      this.edge(value, made);
      return made;
    }
    const right = this.value(x.right, frame);
    if (op === K.EqualsToken || op === K.BarBarEqualsToken || op === K.AmpersandAmpersandEqualsToken || op === K.QuestionQuestionEqualsToken) {
      this.write(x.left, right, frame);
      if (op === K.EqualsToken) return right;
      const both = new Flow();
      this.edge(right, both);
      this.edge(this.value(x.left, frame), both);
      return both;
    }
    const left = this.value(x.left, frame);
    const result = new Flow();
    if ((op === K.BarBarToken || op === K.QuestionQuestionToken) && this.row("choose")) {
      this.edge(left, result);
      this.edge(right, result);
      return result;
    }
    // A falsy left operand of && is no object.
    if ((op === K.AmpersandAmpersandToken || op === K.CommaToken) && this.row("choose")) return right;
    if (
      (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken || op === K.InstanceOfKeyword || op === K.InKeyword ||
        ((op === K.EqualsEqualsToken || op === K.ExclamationEqualsToken) && (x.left.kind === K.NullKeyword || x.right.kind === K.NullKeyword))) &&
      this.row("test")
    ) return this.nothing;
    this.drop(left, "coerced", x);
    this.drop(right, "coerced", x);
    return this.nothing;
  }

  private statement(s: ts.Node, frame: Frame): void {
    if (ts.isVariableStatement(s)) this.declarations(s.declarationList, frame);
    else if (ts.isExpressionStatement(s)) {
      const v = this.value(s.expression, frame);
      if (!this.row("discard")) this.drop(v, "a statement's value (row discard is out)", s);
    } else if (ts.isReturnStatement(s)) this.returns(s.expression, frame);
    else if (ts.isIfStatement(s)) {
      this.value(s.expression, frame);
      this.statement(s.thenStatement, frame);
      if (s.elseStatement !== undefined) this.statement(s.elseStatement, frame);
    } else if (ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      this.value(s.expression, frame);
      this.statement(s.statement, frame);
    } else if (ts.isForStatement(s)) {
      if (s.initializer !== undefined) {
        if (ts.isVariableDeclarationList(s.initializer)) this.declarations(s.initializer, frame);
        else this.value(s.initializer as ts.Expression, frame);
      }
      if (s.condition !== undefined) this.value(s.condition, frame);
      if (s.incrementor !== undefined) this.value(s.incrementor, frame);
      this.statement(s.statement, frame);
    } else if (ts.isForInStatement(s)) {
      this.value(s.expression, frame);
      if (!ts.isVariableDeclarationList(s.initializer)) this.write(s.initializer as ts.Expression, this.nothing, frame);
      this.statement(s.statement, frame);
    } else if (ts.isBlock(s)) for (const t of s.statements) this.statement(t, frame);
    else if (ts.isFunctionDeclaration(s) || ts.isEmptyStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) return;
    else if (ts.isThrowStatement(s)) this.drop(this.value(s.expression, frame), "thrown", s);
    else if (ts.isTryStatement(s)) {
      this.statement(s.tryBlock, frame);
      const bound = s.catchClause?.variableDeclaration?.name;
      if (bound !== undefined && ts.isIdentifier(bound)) {
        if (!frame.vars.has(bound.text)) frame.vars.set(bound.text, new Flow());
        this.add(frame.vars.get(bound.text)!, this.outside);
      }
      if (s.catchClause !== undefined) this.statement(s.catchClause.block, frame);
      if (s.finallyBlock !== undefined) this.statement(s.finallyBlock, frame);
    } else if (ts.isSwitchStatement(s)) {
      this.value(s.expression, frame);
      for (const clause of s.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) this.value(clause.expression, frame);
        for (const t of clause.statements) this.statement(t, frame);
      }
    } else if (ts.isLabeledStatement(s)) this.statement(s.statement, frame);
    else this.unlisted(s, frame);
  }

  private returns(e: ts.Expression | undefined, frame: Frame): void {
    if (e === undefined) return;
    let last = strip(e);
    while (ts.isBinaryExpression(last) && last.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      this.value(last.left, frame);
      last = strip(last.right);
    }
    const own = frame.codec !== null && !frame.codec.convert && ts.isIdentifier(last) && last.text === frame.codec.paramName && this.row("idiom-return");
    this.edge(this.value(last, frame), own ? frame.own : frame.ret);
  }

  private declarations(list: ts.VariableDeclarationList, frame: Frame): void {
    for (const d of list.declarations) {
      if (ts.isIdentifier(d.name)) {
        if (d.initializer !== undefined) this.write(d.name, this.value(d.initializer, frame), frame);
      } else {
        if (d.initializer !== undefined) this.drop(this.value(d.initializer, frame), "destructured", d);
        this.unlisted(d.name, frame);
      }
    }
  }

  /* ---- the question ---- */

  /** Why code outside the file could come to hold the object this codec writes
   * to or reads from, its prototype chain or its constructor; null when it
   * cannot. */
  open(fn: ts.Node): string | null {
    if (this.broken !== null) return this.broken;
    const frames = this.byNode.get(fn) ?? [];
    const codec = frames[0]?.codec;
    if (codec === undefined || codec === null) return "the codec is not reached by the walk";
    const todo: Ob[] = [];
    for (const frame of frames) todo.push(...(frame.vars.get(codec.paramName)?.has ?? []));
    const held = todo.length;
    for (const frame of frames) {
      const ctor = codec.ctor;
      const parts: string[] = [];
      let head: ts.Expression = ctor;
      while (ts.isPropertyAccessExpression(head)) {
        parts.unshift(head.name.text);
        head = head.expression;
      }
      if (!ts.isIdentifier(head)) return "the constructor is not a name";
      let at: Ob[] = [...(this.lookup(frame, head.text)?.has ?? [])];
      for (const p of parts) at = at.flatMap((o) => [...(o.slots.get(p)?.has ?? [])]);
      todo.push(...at);
    }
    const ctors = new Set(todo.slice(held));
    const instances = new Set(todo.slice(0, held).filter((o) => o !== this.outside && !ctors.has(o)));
    const seen = new Set<Ob>([this.outside]);
    let found = 0;
    for (let i = 0; i < todo.length; i++) {
      const o = todo[i]!;
      if (seen.has(o)) continue;
      seen.add(o);
      found++;
      if (o.why !== null) return `${o.name}: ${o.why}`;
      if (o.accessor) return `${o.name} has an accessor`;
      if (o.computed) return `${o.name}: read or written under a computed key`;
      todo.push(...o.protos);
      if (o.kind === "function") todo.push(...(o.slots.get("prototype")?.has ?? []), ...(o.slots.get("create")?.has ?? []));
    }
    return found === 0 ? "no object of the file was found for the parameter" : this.kept(instances, ctors);
  }

  /** Why a writer or reader may outlive the call inside the file itself; a
   * slot of its own constructor is the shared writer's home. */
  private kept(instances: ReadonlySet<Ob>, ctors: ReadonlySet<Ob>): string | null {
    for (const holder of this.objects) {
      if (ctors.has(holder)) continue;
      for (const [name, f] of holder.slots) for (const o of f.has) if (instances.has(o)) return `${o.name}: kept in slot "${name}" of ${holder.name}`;
      for (const o of holder.star?.has ?? []) if (instances.has(o)) return `${o.name}: kept in ${holder.name}`;
    }
    for (const frame of this.every) {
      for (const name of this.outliving(frame)) {
        for (const o of frame.vars.get(name)?.has ?? []) if (instances.has(o)) return `${o.name}: kept in variable "${name}" at ${frame.fn === null ? 0 : this.at(frame.fn)}`;
      }
    }
    return null;
  }

  /** The variables of a frame that live after it returns: all of the file's
   * top level, and those a nested function mentions. */
  private outliving(frame: Frame): Iterable<string> {
    const fn = frame.fn as Fn | null;
    if (fn === null) return frame.vars.keys();
    let names = this.mentioned.get(fn);
    if (names === undefined) {
      const found = new Set<string>();
      const visit = (n: ts.Node, inside: boolean): void => {
        if (inside && ts.isIdentifier(n) && frame.vars.has(n.text)) found.add(n.text);
        ts.forEachChild(n, (c) => visit(c, inside || isFnNode(c)));
      };
      if (fn.body !== undefined) visit(fn.body, false);
      this.mentioned.set(fn, (names = found));
    }
    return names;
  }
}

/** Whether `o` is known to inherit one of the constructors' prototypes. */
function instanceOf(o: Ob, ctors: Flow): boolean {
  const wanted = new Set<Ob>();
  for (const c of ctors.has) for (const p of c.slots.get("prototype")?.has ?? []) wanted.add(p);
  const todo = [...o.protos];
  for (let i = 0; i < todo.length && i < 32; i++) {
    if (wanted.has(todo[i]!)) return true;
    todo.push(...todo[i]!.protos);
  }
  return false;
}

interface Idiom {
  readonly node: ts.Node;
  readonly param: number;
  readonly ctor: Obj;
  readonly kind: "convert" | "default";
}

/** `x instanceof C || (x = C.create(x))`, or `p || (p = ... C.create() ...)`, in the leading statement. */
const idioms = new WeakMap<Obj, Idiom | null>();

function idiomOf(run: Startup, fn: Obj): Idiom | null {
  let known = idioms.get(fn);
  if (known === undefined) idioms.set(fn, (known = findIdiom(run, fn)));
  return known;
}

function findIdiom(run: Startup, fn: Obj): Idiom | null {
  const node = fn.fn;
  if (node === null || !isFnNode(node) || node.body === undefined || !ts.isBlock(node.body)) return null;
  const names = paramNames(node);
  const locals = new Set(names);
  const ctorOf = (e: ts.Expression): Obj | null => {
    const v = run.pure(e, fn.scope!, locals);
    return v instanceof Obj && v.fn !== null ? v : null;
  };
  const created = (e: ts.Node): Obj | null => {
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const c = ctorOf(e.expression.expression);
      if (c !== null && c.props.has(e.expression.name.text)) return c;
    }
    let found: Obj | null = null;
    ts.forEachChild(e, (child) => {
      found ??= created(child);
    });
    return found;
  };
  let out: Idiom | null = null;
  const visit = (n: ts.Node): void => {
    if (out !== null || isFnNode(n)) return;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const left = strip(n.left);
      const right = strip(n.right);
      if (ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(right.left)) {
        const param = names.indexOf(right.left.text);
        if (param >= 0 && ts.isIdentifier(left) && left.text === right.left.text) {
          const ctor = created(right.right);
          if (ctor !== null) out = { node: n, param, ctor, kind: "default" };
        } else if (param >= 0 && ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
          const ctor = ctorOf(left.right);
          if (ctor !== null) out = { node: n, param, ctor, kind: "convert" };
        }
        if (out !== null) return;
      }
    }
    ts.forEachChild(n, visit);
  };
  const first = node.body.statements[0];
  if (first !== undefined) visit(first);
  return out;
}

/** The names of `a.b.c`, or null for anything else. */
function chain(e: ts.Expression): string[] | null {
  const x = strip(e);
  if (ts.isIdentifier(x)) return [x.text];
  if (!ts.isPropertyAccessExpression(x)) return null;
  const head = chain(x.expression);
  return head === null ? null : [...head, x.name.text];
}

/** Every function an export object holds under the path's tail (`b.c` of `a.b.c`). */
function exported(run: Startup, path: readonly string[]): Obj[] {
  const tail = path.slice(1);
  if (tail.length === 0) return [];
  const starts: V[] = [run.exports, ...run.exports.props.values()];
  const out = new Set<Obj>();
  for (const start of starts) {
    let v: V = start;
    for (const name of tail) v = v instanceof Obj ? v.get(name) : undefined;
    if (v instanceof Obj && v.fn !== null) out.add(v);
  }
  return [...out];
}

export function reportCallTrees(files: readonly ts.SourceFile[], write: (line: string) => void): void {
  const t0 = performance.now();
  const without = process.env["SCRIPTC_CALLTREE_WITHOUT"] ?? "";
  const runs: { sf: ts.SourceFile; run: Startup }[] = [];
  for (const sf of files) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    // Both idioms need a `create` call; a file without one is not evaluated.
    if (!sf.text.includes(".create(") || !sf.text.includes(".prototype")) continue;
    runs.push({ sf, run: new Startup(sf) });
  }
  const t1 = performance.now();
  const seen = new Set<Obj>();
  const walks = new Map<ts.SourceFile, Walk>();
  let walked = 0;
  let accepted = 0;
  let refused = 0;
  for (const from of files) {
    if (from.isDeclarationFile) continue;
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const path = chain(n.expression);
        if (path !== null && path.length > 1) {
          for (const { sf, run } of runs) {
            if (sf === from) continue;
            const found = exported(run, path);
            if (found.length !== 1) continue;
            const fn = found[0]!;
            const idiom = idiomOf(run, fn);
            if (idiom === null || seen.has(fn)) continue;
            // A writer the call returns must be consumed by a method at once.
            const consumed = ts.isPropertyAccessExpression(n.parent) && ts.isCallExpression(n.parent.parent) && n.parent.parent.expression === n.parent;
            if (idiom.kind === "default" && !consumed) continue;
            seen.add(fn);
            let walk = walks.get(sf);
            if (walk === undefined) {
              const start = performance.now();
              walks.set(sf, (walk = new Walk(sf, without)));
              walked += performance.now() - start;
            }
            const head = `CALLTREE root ${path.join(".")} in ${sf.fileName}:${fn.fn!.getStart(sf)} (${idiom.kind}, parameter ${idiom.param})`;
            const why = walk.open(fn.fn!);
            if (why === null) accepted++;
            else refused++;
            write(why === null ? `${head} ACCEPTED` : `${head} REFUSED: ${why}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(from);
  }
  write(`CALLTREE files ${runs.length} accepted ${accepted} refused ${refused} startup_ms ${(t1 - t0).toFixed(0)} walk_ms ${walked.toFixed(0)} walk_steps ${[...walks.values()].map((w) => w.steps).join(",")}`);
}
