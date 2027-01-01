/**
 * Call-private trees, stage 1: discovery and the no-escape proof. REPORT ONLY
 * (`SCRIPTC_CALLTREE=report`); nothing here changes what is emitted.
 *
 * A ROOT is a call from outside a JavaScript file into a function of that file
 * which first turns one of its parameters into an object of the file's own
 * (`x instanceof C || (x = C.create(x))`, or `p || (p = ... C.create() ...)`).
 * The TREE is every function reachable through that object. It is ACCEPTED
 * when no use of the object can outlive the call.
 *
 * Finding targets is SPECULATIVE: the file's start-up code is evaluated
 * abstractly, and a later stage must check each target's identity at entry.
 * Only the no-escape walk has to be sound, and it refuses what it does not
 * understand. No name of a library, a file or a field is used.
 */
import * as ts from "./ts7/adapter.js";
import { isJsSourceFile } from "./program.js";

const SIZE_LIMIT = 64;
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

/** What an expression may hold: records (by constructor) and known functions. */
interface Val {
  readonly recs: Set<Obj>;
  readonly fns: Set<Obj>;
}
const empty = (): Val => ({ recs: new Set(), fns: new Set() });

interface Unit {
  readonly fn: Obj;
  readonly self: Val;
  readonly params: Val[];
  readonly ret: Val;
  readonly locals: Map<string, Val>;
}

class Refusal {
  constructor(readonly reason: string, readonly node: ts.Node) {}
}

/** The no-escape walk of one root, to a fixed point. */
class Tree {
  private readonly units = new Map<Obj, Unit>();
  private readonly fields = new Map<Obj, Map<string, Val>>();
  private readonly rootRecs = new Set<Obj>();
  private readonly pinned = new Set<string>();
  /** Names read from values that are neither records nor the file's own (messages). */
  private readonly reads = new Set<string>();
  private readonly demoted = new Map<Obj, string>();
  private changed = false;
  /** Escapes are judged in one pass after the types have stopped growing. */
  private judging = false;
  /** The values that survive a round; only their growth is a change. */
  private readonly kept = new WeakSet<Val>();

  constructor(
    private readonly run: Startup,
    private readonly sf: ts.SourceFile,
    private readonly root: Obj,
    private readonly rootParam: number,
    private readonly rootCtor: Obj,
    private readonly idiom: ts.Node,
    private readonly rootMayReturn: boolean,
  ) {}

  private keep(): Val {
    const v = empty();
    this.kept.add(v);
    return v;
  }

  private add(into: Val, from: Val): void {
    const grown = into.recs.size + into.fns.size;
    for (const r of from.recs) into.recs.add(r);
    for (const f of from.fns) into.fns.add(f);
    if (into.recs.size + into.fns.size !== grown && this.kept.has(into)) this.changed = true;
  }

  private unit(fn: Obj): Unit {
    let u = this.units.get(fn);
    if (u === undefined) {
      if (this.units.size >= SIZE_LIMIT) throw new Refusal(`size over the limit of ${SIZE_LIMIT} functions`, fn.fn!);
      u = { fn, self: this.keep(), params: [], ret: this.keep(), locals: new Map() };
      this.units.set(fn, u);
      this.changed = true;
    }
    return u;
  }

  /** The record is used in a way that may outlive the call. One the caller
   * handed in (the root record) refuses the tree; one the tree made itself
   * merely stays an ordinary object. */
  private escape(v: Val, reason: string, node: ts.Node): void {
    if (!this.judging) return;
    for (const r of v.recs) {
      if (this.rootRecs.has(r)) throw new Refusal(reason, node);
      if (!this.demoted.has(r)) this.demoted.set(r, reason);
    }
  }

  walk(): string[] {
    this.rootRecs.add(this.rootCtor);
    // A constructor whose prototype inherits the root's is a variant of it.
    const base = this.run.protoObject(this.rootCtor);
    for (const other of this.variants(base)) this.rootRecs.add(other);
    const entry = this.unit(this.root);
    for (let round = 0; round < 50; round++) {
      this.changed = false;
      for (const u of this.units.values()) this.body(u); // a function found now is walked this round
      if (!this.changed) break;
      if (round === 49) throw new Refusal("no fixed point", this.root.fn!);
    }
    this.judging = true;
    for (const u of this.units.values()) this.body(u);
    if (!this.rootMayReturn) this.escape(entry.ret, "returned from the root", this.root.fn!);
    return this.describe();
  }

  private variants(base: Obj): Obj[] {
    const out: Obj[] = [];
    for (const ctor of this.run.ctors) {
      const p = ctor.props.get("prototype");
      if (p instanceof Obj) for (let q = p.proto, i = 0; q !== null && i < 16; q = q.proto, i++) if (q === base) out.push(ctor);
    }
    return out;
  }

  private place(n: ts.Node): string {
    return `${n.getStart(this.sf)}`;
  }

  private label(ctor: Obj): string {
    const n = ctor.fn as Fn | null;
    const name = n?.name !== undefined && ts.isIdentifier(n.name) ? n.name.text : "fn";
    return `${name}@${n === null ? "?" : this.place(n)}`;
  }

  private describe(): string[] {
    const types = new Set<Obj>(this.rootRecs);
    for (const u of this.units.values()) for (const v of [u.self, u.ret, ...u.params, ...u.locals.values()]) for (const r of v.recs) types.add(r);
    const out = [
      `CALLTREE   functions ${this.units.size} (at ${[...this.units.keys()].map((f) => this.place(f.fn!)).join(" ")})`,
      `CALLTREE   records ${[...types].filter((t) => !this.demoted.has(t)).map((t) => this.label(t)).join(" ")}`,
    ];
    for (const [t, why] of this.demoted) out.push(`CALLTREE   ordinary object ${this.label(t)}: ${why}`);
    for (const [ctor, map] of this.fields) {
      const row = [...map].map(([name, v]) => {
        const kinds = [...[...v.recs].map((r) => this.label(r)), ...(v.fns.size > 0 ? [`function(${v.fns.size})`] : [])];
        return `${name}:${kinds.length === 0 ? "value" : kinds.join("|")}`;
      });
      out.push(`CALLTREE   fields ${this.label(ctor)} ${row.join(" ")}`);
    }
    out.push(`CALLTREE   pins ${this.pinned.size}: ${[...this.pinned].join(" ")}`);
    out.push(`CALLTREE   ${this.guardCount()}`);
    return out;
  }

  /** Descriptor lookups a guard would do per root call (rules R2 and R3): each
   * pinned method along its chain, absent on every variant, and every name read
   * or written on an ordinary object, on its prototype and on Object.prototype. */
  private guardCount(): string {
    const methods = this.pinned.size;
    const absences = this.pinned.size * Math.max(0, this.rootRecs.size - 1);
    let names = 0;
    let types = 0;
    for (const [ctor, map] of this.fields) {
      if (!this.demoted.has(ctor)) continue;
      types++;
      names += map.size;
    }
    const total = methods + absences + (names + this.reads.size) * 2;
    return `guard lookups ${total}: pins ${methods} absences ${absences} message names written ${names} on ${types} types, read ${this.reads.size}, each x 2`;
  }

  private field(ctor: Obj, name: string): Val {
    let m = this.fields.get(ctor);
    if (m === undefined) this.fields.set(ctor, (m = new Map()));
    let v = m.get(name);
    if (v === undefined) m.set(name, (v = this.keep()));
    return v;
  }

  private body(u: Unit): void {
    const node = u.fn.fn;
    if (node === null || !isFnNode(node) || node.body === undefined) return;
    const names = paramNames(node);
    const locals = new Set<string>(names);
    hoisted(node.body, (n) => locals.add(n), (d) => {
      if (d.name !== undefined) locals.add(d.name.text);
    });
    const local = (name: string): Val => {
      let v = u.locals.get(name);
      if (v === undefined) u.locals.set(name, (v = this.keep()));
      return v;
    };
    names.forEach((n, i) => {
      const p = u.params[i];
      if (p !== undefined) this.add(local(n), p);
      if (u.fn === this.root && i === this.rootParam) this.add(local(n), { recs: new Set(this.rootRecs), fns: new Set() });
    });
    const converts = idiomOf(this.run, u.fn);
    const ctx = { u, locals, local, skip: converts !== null && this.rootRecs.has(converts.ctor) ? converts.node : null };
    if (ts.isBlock(node.body)) for (const s of node.body.statements) this.statement(s, ctx);
    else this.add(u.ret, this.expression(node.body as ts.Expression, ctx));
  }

  private statement(s: ts.Node, c: Ctx): void {
    if (ts.isVariableStatement(s)) this.declarations(s.declarationList, c);
    else if (ts.isExpressionStatement(s)) this.expression(s.expression, c);
    else if (ts.isReturnStatement(s)) {
      if (s.expression !== undefined) this.add(c.u.ret, this.expression(s.expression, c));
    } else if (ts.isThrowStatement(s)) this.escape(this.expression(s.expression, c), "thrown", s);
    else if (ts.isForStatement(s)) {
      if (s.initializer !== undefined) {
        if (ts.isVariableDeclarationList(s.initializer)) this.declarations(s.initializer, c);
        else this.expression(s.initializer as ts.Expression, c);
      }
      if (s.condition !== undefined) this.expression(s.condition, c);
      if (s.incrementor !== undefined) this.expression(s.incrementor, c);
      this.statement(s.statement, c);
    } else if (ts.isForInStatement(s) || ts.isForOfStatement(s)) {
      this.escape(this.expression(s.expression, c), "inspected by for-in or for-of", s);
      this.statement(s.statement, c);
    } else if (ts.isFunctionDeclaration(s)) this.captured(s, c);
    else if (ts.isIfStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s) || ts.isSwitchStatement(s)) {
      this.expression(s.expression, c);
      ts.forEachChild(s, (child) => {
        if (child !== s.expression) this.statement(child, c);
      });
    } else ts.forEachChild(s, (child) => this.statement(child, c));
  }

  private declarations(list: ts.VariableDeclarationList, c: Ctx): void {
    for (const d of list.declarations) {
      if (d.initializer === undefined) continue;
      const v = this.expression(d.initializer, c);
      if (ts.isIdentifier(d.name)) this.add(c.local(d.name.text), v);
      else this.escape(v, "destructured", d);
    }
  }

  private captured(fn: ts.Node, c: Ctx): void {
    const walk = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) {
        const v = c.u.locals.get(n.text);
        if (v !== undefined) this.escape(v, "captured by a closure", n);
      }
      if (n.kind === ts.SyntaxKind.ThisKeyword) this.escape(c.u.self, "captured by a closure", n);
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(fn, walk);
  }

  private calls(fn: Obj, self: Val, args: Val[], at: ts.Node): Val {
    const u = this.unit(fn);
    this.add(u.self, self);
    while (u.params.length < args.length) u.params.push(this.keep());
    args.forEach((a, i) => this.add(u.params[i]!, a));
    const node = fn.fn as Fn;
    if (args.length > paramNames(node).length) for (const a of args.slice(paramNames(node).length)) this.escape(a, "passed beyond the parameter list", at);
    return u.ret;
  }

  /** The value a property of a record's prototype chain holds. */
  private slot(ctor: Obj, name: string, at: ts.Node): V {
    for (let o: Obj | null = this.run.protoObject(ctor), i = 0; o !== null && i < 16; o = o.proto, i++) {
      if (!o.props.has(name)) continue;
      if (o.unstable.has(name)) throw new Refusal(`conditional or rewritten prototype slot "${name}"`, at);
      return o.props.get(name);
    }
    return undefined;
  }

  private call(x: ts.CallExpression | ts.NewExpression, c: Ctx): Val {
    const args = (x.arguments ?? []).map((a) => this.expression(a, c));
    const callee = strip(x.expression);
    const out = empty();
    if (ts.isNewExpression(x)) {
      const f = this.run.pure(callee, c.u.fn.scope!, c.locals);
      if (f instanceof Obj && f.fn !== null && args.some((a) => a.recs.size + a.fns.size > 0)) {
        this.calls(f, { recs: new Set([f]), fns: new Set() }, args, x);
        out.recs.add(f);
      } else if (f instanceof Obj && f.fn !== null) {
        this.calls(f, { recs: new Set([f]), fns: new Set() }, args, x);
        out.recs.add(f);
      } else for (const a of args) this.escape(a, "passed to an unknown callee", x);
      return out;
    }
    let self = empty();
    const targets = new Set<Obj>();
    let unknown = false;
    if (ts.isPropertyAccessExpression(callee)) {
      self = this.expression(callee.expression, c);
      const name = callee.name.text;
      if (self.recs.size > 0) {
        for (const ctor of self.recs) {
          const own = this.fields.get(ctor)?.get(name);
          if (own !== undefined && own.fns.size > 0) own.fns.forEach((f) => targets.add(f));
          else {
            const m = this.slot(ctor, name, x);
            if (m instanceof Obj && m.fn !== null) {
              targets.add(m);
              this.pinned.add(`${this.label(ctor)}.${name}`);
            } else unknown = true;
          }
        }
      } else {
        const f = this.run.pure(callee, c.u.fn.scope!, c.locals);
        if (f instanceof Obj && f.fn !== null) {
          targets.add(f);
          this.pinned.add(callee.getText(this.sf));
        } else unknown = true;
      }
    } else {
      const known = this.expression(callee, c);
      if (known.fns.size > 0) known.fns.forEach((f) => targets.add(f));
      else {
        const f = this.run.pure(callee, c.u.fn.scope!, c.locals);
        if (f instanceof Obj && f.fn !== null) {
          targets.add(f);
          this.pinned.add(callee.getText(this.sf));
        } else unknown = true;
      }
    }
    if (unknown) {
      this.escape(self, "unknown method on a record", x);
      for (const a of args) this.escape(a, "passed to an unknown callee", x);
    }
    for (const t of targets) this.add(out, this.calls(t, self, args, x));
    return out;
  }

  private expression(e: ts.Expression, c: Ctx): Val {
    const x = strip(e);
    if (x === this.idiom || x === c.skip) return empty();
    if (ts.isIdentifier(x)) {
      const out = empty();
      if (c.locals.has(x.text)) this.add(out, c.local(x.text));
      else {
        const f = this.run.pure(x, c.u.fn.scope!, c.locals);
        if (f instanceof Obj && f.fn !== null) out.fns.add(f);
      }
      return out;
    }
    if (x.kind === ts.SyntaxKind.ThisKeyword) return c.u.self;
    if (isFnNode(x)) {
      this.captured(x, c);
      return empty();
    }
    if (ts.isCallExpression(x) || ts.isNewExpression(x)) return this.call(x, c);
    if (ts.isPropertyAccessExpression(x)) {
      const target = this.expression(x.expression, c);
      const out = empty();
      for (const ctor of target.recs) this.add(out, this.field(ctor, x.name.text));
      if (target.recs.size === 0) {
        const f = this.run.pure(x, c.u.fn.scope!, c.locals);
        if (f instanceof Obj && f.fn !== null) out.fns.add(f);
        const base = strip(x.expression);
        if (this.judging && ts.isIdentifier(base) && c.locals.has(base.text)) this.reads.add(`${c.u.fn.fn!.getStart(this.sf)}.${x.name.text}`);
      }
      return out;
    }
    if (ts.isElementAccessExpression(x)) {
      this.escape(this.expression(x.expression, c), "computed key", x);
      this.escape(this.expression(x.argumentExpression, c), "used as a key", x);
      return empty();
    }
    if (ts.isBinaryExpression(x)) return this.binary(x, c);
    if (ts.isConditionalExpression(x)) {
      this.expression(x.condition, c);
      const out = empty();
      this.add(out, this.expression(x.whenTrue, c));
      this.add(out, this.expression(x.whenFalse, c));
      return out;
    }
    if (ts.isArrayLiteralExpression(x) || ts.isObjectLiteralExpression(x)) {
      ts.forEachChild(x, (child) => {
        const v = ts.isPropertyAssignment(child) ? child.initializer : ts.isShorthandPropertyAssignment(child) ? child.name : child;
        this.escape(this.expression(v as ts.Expression, c), "stored in an array or object literal", child);
      });
      return empty();
    }
    if (ts.isTypeOfExpression(x) || ts.isDeleteExpression(x)) {
      this.escape(this.expression(x.expression, c), "inspected by typeof or delete", x);
      return empty();
    }
    ts.forEachChild(x, (child) => {
      this.expression(child as ts.Expression, c);
    });
    return empty();
  }

  private binary(x: ts.BinaryExpression, c: Ctx): Val {
    const op = x.operatorToken.kind;
    const right = this.expression(x.right, c);
    if (ASSIGN(op)) {
      const left = strip(x.left);
      if (ts.isIdentifier(left)) {
        if (c.locals.has(left.text)) this.add(c.local(left.text), right);
        else this.escape(right, "stored outside the call", x);
      } else if (ts.isPropertyAccessExpression(left)) {
        const target = this.expression(left.expression, c);
        if (target.recs.size === 0) this.escape(right, "stored", x);
        for (const ctor of target.recs) this.add(this.field(ctor, left.name.text), right);
      } else if (ts.isElementAccessExpression(left)) {
        this.escape(this.expression(left.expression, c), "computed key", x);
        this.escape(this.expression(left.argumentExpression, c), "used as a key", x);
        this.escape(right, "stored", x);
      } else this.escape(right, "stored", x);
      return right;
    }
    const a = this.expression(x.left, c);
    if (op === ts.SyntaxKind.CommaToken) return right;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      const out = empty();
      this.add(out, a);
      this.add(out, right);
      return out;
    }
    return empty();
  }
}

interface Ctx {
  readonly u: Unit;
  readonly locals: Set<string>;
  readonly local: (name: string) => Val;
  /** The function's own converting statement. */
  readonly skip: ts.Node | null;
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

/** Why code outside the file could name `target`, or null when it cannot: it
 * is not reachable from the exports by data properties, and every expression in
 * the file that evaluates to it, or to an object or function that leads to it,
 * is only used to reach a member, to test, or to fill a local binding or
 * another such object. */
function nameable(run: Startup, sf: ts.SourceFile, target: Obj): string | null {
  const holders = new Set<Obj>([target]);
  const all = new Set<Obj>();
  const collect = (v: V): void => {
    if (!(v instanceof Obj) || all.has(v)) return;
    all.add(v);
    for (const [name, p] of v.props) if (name !== "prototype" && name !== "constructor") collect(p);
  };
  for (const f of run.closures) {
    collect(f);
    for (let s = f.scope; s !== null; s = s.parent) for (const v of s.vars.values()) collect(v);
  }
  collect(run.exports);
  for (let grew = true; grew; ) {
    grew = false;
    for (const o of all) {
      if (holders.has(o)) continue;
      for (const [name, p] of o.props) {
        if (name !== "prototype" && name !== "constructor" && p instanceof Obj && holders.has(p)) {
          holders.add(o);
          grew = true;
          break;
        }
      }
    }
  }
  if (holders.has(run.exports)) return "reachable from the exports";
  // A function that returns a holder (a lazy module) names it too.
  const namers = new Set<Obj>();
  let why: string | null = null;
  const fail = (reason: string, n: ts.Node): void => {
    why ??= `${reason} (at ${n.getStart(sf)})`;
  };
  interface At {
    readonly f: Obj;
    readonly scope: Scope;
  }
  const walk = (f: At, n: ts.Node, shadowed: ReadonlySet<string>): void => {
    if (why !== null) return;
    if (n !== f.f.fn && isFnNode(n)) {
      const inner = new Set(shadowed);
      for (const p of paramNames(n)) inner.add(p);
      if (n.body !== undefined) hoisted(n.body, (v) => inner.add(v), () => {});
      ts.forEachChild(n, (c) => walk(f, c, inner));
      return;
    }
    // The name a declaration introduces is not a use of what it will hold.
    if (n.kind === ts.SyntaxKind.Parameter || ts.isVariableDeclaration(n)) {
      const init = (n as ts.VariableDeclaration).initializer;
      if (init !== undefined) walk(f, init, shadowed);
      return;
    }
    if (n.kind === ts.SyntaxKind.PropertyAssignment) {
      walk(f, (n as ts.PropertyAssignment).initializer, shadowed);
      return;
    }
    if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) {
      const v = run.pure(n as ts.Expression, f.scope, shadowed);
      if (v instanceof Obj && (holders.has(v) || namers.has(v))) use(f, n);
    }
    if (ts.isPropertyAccessExpression(n)) return walk(f, n.expression, shadowed);
    ts.forEachChild(n, (c) => walk(f, c, shadowed));
  };
  const use = (f: At, n: ts.Node): void => {
    let x: ts.Node = n;
    let p: ts.Node = x.parent;
    while (ts.isParenthesizedExpression(p)) (x = p), (p = p.parent);
    if (ts.isPropertyAccessExpression(p) || ts.isVariableDeclaration(p)) return;
    // A function's own name is a declaration; an arrow's body expression is a return.
    if (ts.isArrowFunction(p) && p.body === x) return fail("returned by an arrow", n);
    if (isFnNode(p)) return;
    if (ts.isIfStatement(p) || ts.isPrefixUnaryExpression(p)) return;
    if (ts.isCallExpression(p)) {
      // A followed call binds the value to a parameter, read with that activation.
      if (p.expression !== x && !run.followed.has(p)) return fail("passed to an unfollowed call", n);
      return; // calling a namer: its result is judged where it is an identifier or path
    }
    if (ts.isNewExpression(p)) return p.expression === x ? undefined : fail("passed to a constructor", n);
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      if (op === ts.SyntaxKind.InstanceOfKeyword) return;
      if (ASSIGN(op)) {
        if (p.left === x) return;
        const left = strip(p.left);
        if (ts.isIdentifier(left)) return;
        if (ts.isPropertyAccessExpression(left)) {
          const into = run.pure(left.expression, f.scope, new Set());
          if (into instanceof Obj && holders.has(into)) return;
          if (left.name.text === "exports" || left.name.text === "constructor") return;
        }
        return fail("stored where it is not followed", n);
      }
      if (op === ts.SyntaxKind.CommaToken) return p.left === x ? undefined : use(f, p);
      // The value travels on as the result of the whole expression.
      const carries = op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.QuestionQuestionToken;
      return carries ? use(f, p) : undefined;
    }
    if (ts.isReturnStatement(p)) {
      namers.add(f.f);
      return;
    }
    if (ts.isExpressionStatement(p)) return;
    if (ts.isConditionalExpression(p)) return p.condition === x ? undefined : use(f, p);
    fail(`used by ${ts.SyntaxKind[p.kind]}`, n);
  };
  for (let round = 0; round < 4; round++) {
    const before = namers.size;
    const ran = new Set<Obj>();
    for (const a of run.activations) {
      ran.add(a.f);
      walk(a, a.f.fn!, new Set());
    }
    // A closure never run at start-up: its own names are unknown.
    for (const f of run.closures) if (!ran.has(f) && f.fn !== null && f.scope !== null) walk({ f, scope: f.scope }, f.fn, new Set(localNames(f.fn)));
    if (why !== null || namers.size === before) break;
  }
  if (why !== null) return why;
  // A function that hands the constructor out, reachable by any property.
  const seen = new Set<Obj>();
  const leak = (v: V): boolean => {
    if (!(v instanceof Obj) || seen.has(v)) return false;
    seen.add(v);
    if (namers.has(v) || holders.has(v)) return true;
    for (const p of v.props.values()) if (leak(p)) return true;
    return false;
  };
  return leak(run.exports) ? "reachable from the exports through a function or a prototype" : null;
}

function localNames(n: ts.Node): string[] {
  if (!isFnNode(n) || n.body === undefined) return [];
  const out = paramNames(n);
  hoisted(n.body, (v) => out.push(v), () => {});
  return out;
}

export function reportCallTrees(files: readonly ts.SourceFile[], write: (line: string) => void): void {
  const t0 = performance.now();
  const runs: { sf: ts.SourceFile; run: Startup }[] = [];
  for (const sf of files) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    // Both idioms need a `create` call; a file without one is not evaluated.
    if (!sf.text.includes(".create(") || !sf.text.includes(".prototype")) continue;
    runs.push({ sf, run: new Startup(sf) });
  }
  const t1 = performance.now();
  const seen = new Set<Obj>();
  const named = new Map<Obj, string | null>();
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
            const head = `CALLTREE root ${path.join(".")} in ${sf.fileName}:${fn.fn!.getStart(sf)} (${idiom.kind}, parameter ${idiom.param})`;
            try {
              const lines = new Tree(run, sf, fn, idiom.param, idiom.ctor, idiom.node, idiom.kind === "default").walk();
              accepted++;
              write(`${head} ACCEPTED`);
              for (const l of lines) write(l);
              if (idiom.kind === "default") {
                let why = named.get(idiom.ctor);
                if (why === undefined) named.set(idiom.ctor, (why = nameable(run, sf, idiom.ctor)));
                write(`CALLTREE   writer constructor ${why === null ? "private" : `NAMEABLE: ${why}`}`);
              }
            } catch (e) {
              if (!(e instanceof Refusal)) throw e;
              refused++;
              write(`${head} REFUSED: ${e.reason} (at ${e.node.getStart(sf)})`);
            }
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(from);
  }
  const t2 = performance.now();
  write(`CALLTREE files ${runs.length} accepted ${accepted} refused ${refused} startup_ms ${(t1 - t0).toFixed(0)} walk_ms ${(t2 - t1).toFixed(0)}`);
}
