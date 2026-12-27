/** Can a width copy's members that it drops, or its identity, be seen? Judged on the TypeScript SOURCE at each copy's site, not on
 * the lowered IR: a record that is not yet a view lowers its observers statically (`Object.keys` of it is a list of literals, `in`
 * is a constant, a spread is member reads), so the IR cannot tell that anything looks.
 *
 * The answer is "no" only when every reference the copy flows into is one of: a property access of a declared member by a literal
 * name (not a write, `delete`, `++` or a call of it), a destructuring without rest, a `const` in a function that is itself only
 * used so, or an argument of a statically resolved function whose parameter is itself only used so. Only parentheses and `!` are
 * transparent. Everything else is unknown and keeps the view grant.
 *
 * A write to the SOURCE after the copy stays open, as it is on the plain copy this answers for; `awaits` says whether one of the
 * functions read suspends. */
import type { IrFunction, SrcLoc } from "../../ir/nodes.js";
import * as ts from "../ts7/adapter.js";

const WIDTH = "%rec.width.";

export interface ReadOnlyAnswer {
  readOnly: boolean;
  awaits: boolean;
  why?: string;
}

export interface ReadOnlySources {
  /** Every body discovery lowered: where the copies' call sites are. */
  functions: readonly IrFunction[];
  checker: ts.TypeChecker;
  sourceFile: (fileName: string) => ts.SourceFile | undefined;
  /** The symbol an identifier reads (a shorthand property reads its value). */
  symbolOf: (id: ts.Identifier) => ts.Symbol | undefined;
}

interface Site {
  caller: string;
  loc: SrcLoc | undefined;
}

export function readOnlyCopies(sources: ReadOnlySources): (helper: string, members: ReadonlySet<string>, sourceMembers: readonly string[]) => ReadOnlyAnswer {
  const { checker } = sources;
  const sites = new Map<string, Site[]>();
  /* helpers named in any way but as a call's callee */
  const named = new Set<string>();
  const seen = new Set<object>();
  const walk = (node: unknown, caller: string): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const x of node) {
        if (typeof x === "string" && x.startsWith(WIDTH)) named.add(x);
        else walk(x, caller);
      }
      return;
    }
    const o = node as Record<string, unknown>;
    const isCall = o["kind"] === "call";
    for (const key of Object.keys(o)) {
      if (key === "type" || key === "loc") continue;
      const v = o[key];
      if (typeof v === "string") {
        if (!v.startsWith(WIDTH)) continue;
        if (!(isCall && key === "callee")) {
          named.add(v);
          continue;
        }
        let list = sites.get(v);
        if (list === undefined) sites.set(v, (list = []));
        list.push({ caller, loc: o["loc"] as SrcLoc | undefined });
      } else walk(v, caller);
    }
  };
  for (const fn of sources.functions) walk(fn.body, fn.name);

  /** The innermost node spanning exactly `loc`. */
  const nodeAt = (loc: SrcLoc): ts.Node | undefined => {
    const sf = sources.sourceFile(loc.file);
    if (sf === undefined) return undefined;
    let found: ts.Node | undefined;
    const down = (n: ts.Node): void => {
      if (n.getStart(sf) > loc.start || n.getEnd() < loc.end) return;
      if (n.getStart(sf) === loc.start && n.getEnd() === loc.end) found = n;
      ts.forEachChild(n, (c) => { down(c); });
    };
    ts.forEachChild(sf, (c) => { down(c); });
    return found;
  };

  return (helper, members, sourceMembers) => {
    let awaits = false;
    let why = "";
    const fail = (t: string): false => {
      if (why === "") why = t.replace(/\s+/g, " ").slice(0, 160);
      return false;
    };
    const no = { readOnly: false, awaits: false };
    const list = sites.get(helper);
    if (list === undefined || named.has(helper)) return { ...no, why: list === undefined ? "no-call" : "helper-named" };

    /* parameters whose proof is under way: a recursion is as read-only as the rest of its uses */
    const proving = new Set<ts.Node>();

    const isMember = (name: ts.Node): boolean => (ts.isIdentifier(name) || ts.isStringLiteral(name)) && members.has(name.text);

    /** Is the value of `expr` only read? */
    const readOnlyValue = (expr: ts.Node): boolean => {
      if (value_(expr)) return true;
      let n = expr;
      while (n.parent !== undefined && (ts.isParenthesizedExpression(n.parent) || ts.isNonNullExpression(n.parent))) n = n.parent;
      const q = n.parent;
      return fail(q === undefined ? "no-parent" : `use ${q.kind} ${q.getSourceFile().fileName.split("/").slice(-3).join("/")}:${q.getStart()} ${q.getText()}`);
    };
    const value_ = (expr: ts.Node): boolean => {
      let node = expr;
      while (node.parent !== undefined && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent))) node = node.parent;
      const p = node.parent;
      if (p === undefined) return false;
      if (ts.isPropertyAccessExpression(p)) return p.expression === node && isMember(p.name) && readOnlyMember(p);
      if (ts.isElementAccessExpression(p)) return p.expression === node && ts.isStringLiteral(p.argumentExpression) && isMember(p.argumentExpression) && readOnlyMember(p);
      if (ts.isExpressionStatement(p)) return true;
      if (ts.isVariableDeclaration(p)) return p.initializer === node && readOnlyDeclaration(p);
      if (ts.isCallExpression(p)) {
        const at = p.arguments.indexOf(node as ts.Expression);
        return at >= 0 && !p.arguments.slice(0, at + 1).some((a) => ts.isSpreadElement(a)) && readOnlyArgument(p.expression, at);
      }
      return false;
    };

    /** A member's read: not written, deleted, stepped or called (a call passes the object as `this`). */
    const readOnlyMember = (access: ts.Node): boolean => {
      let node = access;
      while (node.parent !== undefined && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent))) node = node.parent;
      const p = node.parent;
      if (p === undefined) return false;
      if (ts.isBinaryExpression(p)) {
        const op = p.operatorToken.kind;
        return !(p.left === node && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment);
      }
      if (ts.isDeleteExpression(p)) return false;
      if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)) return false;
      if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === node) return false;
      if (ts.isTaggedTemplateExpression(p) && p.tag === node) return false;
      /* a destructuring assignment's target */
      if (ts.isArrayLiteralExpression(p) || (ts.isPropertyAssignment(p) && p.initializer === node) || ts.isSpreadElement(p)) {
        for (let q: ts.Node | undefined = p; q !== undefined; q = q.parent) {
          if (ts.isBinaryExpression(q) && q.operatorToken.kind === ts.SyntaxKind.EqualsToken && q.left.getStart() <= node.getStart() && q.left.getEnd() >= node.getEnd()) return false;
          if ((ts.isForOfStatement(q) || ts.isForInStatement(q)) && q.initializer.getStart() <= node.getStart() && q.initializer.getEnd() >= node.getEnd()) return false;
        }
      }
      if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === node) return false;
      return true;
    };

    const readOnlyPattern = (pattern: ts.ObjectBindingPattern): boolean =>
      pattern.elements.every((e) => {
        const key = e.propertyName ?? e.name;
        return e.dotDotDotToken === undefined && key !== undefined && isMember(key);
      });

    /** `const x = copy` or `const { a } = copy`, inside a function: at module level a use may sit in another file. */
    const readOnlyDeclaration = (d: ts.VariableDeclaration): boolean => {
      if (ts.isObjectBindingPattern(d.name)) return readOnlyPattern(d.name);
      if (!ts.isIdentifier(d.name) || !ts.isVariableDeclarationList(d.parent) || (d.parent.flags & ts.NodeFlags.Const) === 0) return false;
      let scope: ts.Node | undefined = d.parent;
      while (scope !== undefined && !ts.isFunctionLike(scope)) scope = scope.parent;
      return scope !== undefined && readOnlyReferences(d.name, scope);
    };

    const suspends = (fn: ts.Node): boolean => {
      let found = false;
      const down = (n: ts.Node): void => {
        if (found || (n !== fn && ts.isFunctionLike(n))) return;
        if (ts.isAwaitExpression(n) || ts.isYieldExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier !== undefined)) found = true;
        else ts.forEachChild(n, (c) => { down(c); });
      };
      down(fn);
      return found;
    };

    /** Every reference of the binding `name` declares, all of them directly in `scope`. */
    const readOnlyReferences = (name: ts.Identifier, scope: ts.Node): boolean => {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol === undefined) return false;
      if (suspends(scope)) awaits = true;
      let ok = true;
      const down = (n: ts.Node, captured: boolean): void => {
        if (!ok) return;
        if (ts.isIdentifier(n) && n !== name) {
          /* `arguments` reaches every parameter */
          if (n.text === "arguments") ok = false;
          else if (n.text === name.text && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && sources.symbolOf(n) === symbol) {
            ok = !captured && readOnlyValue(n);
          }
          return;
        }
        const inner = captured || (n !== scope && (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)));
        ts.forEachChild(n, (c) => { down(c, inner); });
      };
      down(scope, false);
      return ok;
    };

    /** Argument `at` of a call: the callee must be one function with its body at hand. */
    const readOnlyArgument = (callee: ts.Expression, at: number): boolean => {
      if (!ts.isIdentifier(callee)) return false;
      let symbol = checker.getSymbolAtLocation(callee);
      if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
      const declarations = symbol === undefined ? [] : checker.declarationsOf(symbol);
      if (declarations.length !== 1) return false;
      const d = declarations[0]!;
      let fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | undefined;
      if (ts.isFunctionDeclaration(d)) fn = d;
      else if (ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) !== 0 && d.type === undefined &&
        d.initializer !== undefined && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) fn = d.initializer;
      if (fn === undefined || fn.body === undefined || (fn.typeParameters?.length ?? 0) > 0) return false;
      const first = fn.parameters[0];
      if (first !== undefined && ts.isIdentifier(first.name) && first.name.text === "this") return false;
      const param = fn.parameters[at];
      if (param === undefined || param.dotDotDotToken !== undefined) return false;
      if (ts.isObjectBindingPattern(param.name)) return readOnlyPattern(param.name);
      if (!ts.isIdentifier(param.name)) return false;
      if (proving.has(param)) return true;
      proving.add(param);
      const answer = readOnlyReferences(param.name, fn);
      proving.delete(param);
      return answer;
    };

    const readOnlySite = (site: Site): boolean => {
      /* a copy made inside another helper (a nested record, an array's element) keeps the grant */
      if (site.loc === undefined || (site.caller.startsWith("%") && !site.caller.startsWith("%init."))) return fail(`caller ${site.caller}`);
      const node = nodeAt(site.loc);
      if (node === undefined) return fail(`no-node ${site.loc.file.split("/").slice(-3).join("/")}:${site.loc.start} in ${site.caller}`);
      /* the node must be the value copied: it has every member the copy's source has */
      const has = new Set(checker.getPropertiesOfType(checker.getTypeAtLocation(node)).map((s) => s.name));
      return (sourceMembers.every((m) => has.has(m)) || fail(`members ${node.kind} ${node.getText()} at ${node.getSourceFile().fileName.split("/").slice(-3).join("/")}`)) && readOnlyValue(node);
    };

    const readOnly = list.every(readOnlySite);
    return { readOnly, awaits, why };
  };
}
