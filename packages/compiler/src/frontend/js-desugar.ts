/* Source-level desugaring of plain-JS spellings that mean exactly a
 * sequence of forms the lowering already models.
 *
 * NESTED require() DESTRUCTURING. Node binds
 *
 *     const { EventTarget: { addEventListener, removeEventListener } } =
 *       require('./event-target');
 *
 * as the flat read of the module's `EventTarget` export followed by an
 * ordinary object destructuring of that value. The lowering already models
 * both halves (a flat require binding aliases the exporter's declaration;
 * a destructuring of a record reads its fields), but not the nested form,
 * which preflight refused (SC1012). The text handed to the checker and the
 * lowering is therefore
 *
 *     const { EventTarget: __sc_n123 } = require('./event-target');
 *     const { addEventListener, removeEventListener } = __sc_n123;
 *
 * which is the same program: the binding of the intermediate value is
 * evaluated at the require statement's position, once, exactly as Node's
 * nested pattern reads it. Newlines are preserved (the extra statements are
 * appended on the statement's last line and the original line breaks are
 * kept), so no later line moves. Only whole TOP-LEVEL single-declarator
 * statements whose every pattern element is a plain `name` or `key: name`
 * or `key: <pattern>` are rewritten; defaults and rest elements stay in the
 * statement, where preflight still refuses them.
 *
 * Purely syntactic (typescript5 world, the sanctioned parsing island of
 * npm-static-rewrite.ts and provenance-rewrite.ts); the checker then
 * infers every type from the emitted spellings. */
import ts from "typescript5";
import { builtinModules } from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { cjsLexerVisibleNames } from "./cjs-lexer.js";
import { functionCtorEdits } from "./fn-ctor-desugar.js";
import { primSubclassEdits } from "./prim-subclass-desugar.js";

const NESTED_REQUIRE_PREFILTER = /=\s*require\s*\(/;

interface Edit {
  start: number;
  end: number;
  text: string;
}

function isPlainPattern(p: ts.ObjectBindingPattern): boolean {
  return p.elements.every((e) => {
    if (e.dotDotDotToken !== undefined || e.initializer !== undefined) return false;
    if (e.propertyName !== undefined && !ts.isIdentifier(e.propertyName) && !ts.isStringLiteral(e.propertyName)) {
      return false;
    }
    if (ts.isIdentifier(e.name)) return true;
    return ts.isObjectBindingPattern(e.name) && e.propertyName !== undefined && isPlainPattern(e.name);
  });
}

function hasNested(p: ts.ObjectBindingPattern): boolean {
  return p.elements.some((e) => ts.isObjectBindingPattern(e.name));
}

/** Flattens one pattern level: nested patterns are replaced by a fresh
 * identifier and become their own destructuring declaration. */
function flatten(
  p: ts.ObjectBindingPattern,
  sf: ts.SourceFile,
  kw: string,
  extras: string[],
): string {
  const parts = p.elements.map((e) => {
    if (!ts.isObjectBindingPattern(e.name)) return e.getText(sf);
    const tmp = `__sc_n${e.name.getStart(sf)}`;
    // The declaration of this level is reserved BEFORE its deeper levels
    // are produced, so the statements run outermost first (each reads the
    // temporary the one before it bound).
    const slot = extras.length;
    extras.push("");
    const inner = flatten(e.name, sf, kw, extras);
    extras[slot] = `${kw} ${inner} = ${tmp};`;
    return `${e.propertyName!.getText(sf)}: ${tmp}`;
  });
  return `{ ${parts.join(", ")} }`;
}

/** The desugared text of `fileName`, or null when nothing in it needs it
 * (the fast path for every ordinary file). */
/** `Buffer[Symbol.species]` is Buffer's species constructor, which the
 * checker types `any`: every `new FastBuffer(...)` through it then has an
 * `any` instance and each member call on the result loses its receiver type.
 * The species constructor of Buffer constructs Buffers, so the spelling is
 * served as the global `Buffer` itself (typed), tagged with a marker comment
 * the lowering reads (bufferSpeciesAliasDecl) so the `const X = Buffer` alias
 * of this spelling — and only it — is the species constructor. */
const SPECIES_SPELLING = /\bBuffer\s*\[\s*Symbol\s*\.\s*species\s*\]/g;
export const SPECIES_MARKER = "/*@species*/";

/** `require("process")` IS the global `process` object (Node's `process` module
 * exports it). A binding of that name to the module is dropped (the global is
 * already in scope and typed), any other use is the global itself. */
const PROCESS_MODULE_DECL = /^([ \t]*)(?:const|let|var)\s+process\s*=\s*require\(\s*(['"])(?:node:)?process\2\s*\)\s*;?/gm;
const PROCESS_MODULE_USE = /\brequire\(\s*(['"])(?:node:)?process\1\s*\)/g;

/** `process.getBuiltinModule("node:x")` with a literal specifier IS
 * `require("node:x")` (Node 22+ answers the same module object). */
const GET_BUILTIN_MODULE = /\bprocess\.getBuiltinModule\(\s*(['"])((?:node:)?[a-z_/]+)\1\s*\)/g;

/** The Babel/rollup UMD wrapper (`long/umd/index.js`, many others):
 *
 *     (function (global, factory) {
 *       function preferDefault(exports) { return exports.default || exports; }
 *       if (typeof define === "function" && define.amd) {...}
 *       else if (typeof exports === "object") {
 *         factory(exports);
 *         if (typeof module === "object") module.exports = preferDefault(exports);
 *       } else {...}
 *     })(<global expr>, function (_exports) { <body> });
 *
 * Under CommonJS (the only branch a compiled program takes) that is the body
 * run against the `exports` object, then `module.exports = exports.default ||
 * exports`. The body is hoisted to module level so its function declarations
 * are what the lowering already models (a nested constructor function is not
 * a module-level class). Only this exact wrapper shape is rewritten. */
const UMD_PREFILTER = /factory\(exports\)[\s\S]*module\.exports\s*=\s*preferDefault\(exports\)/;

function umdUnwrap(fileName: string, text: string): string | null {
  if (!UMD_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt)) continue;
    let call: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(call)) call = call.expression;
    if (!ts.isCallExpression(call) || call.arguments.length !== 2) continue;
    let callee: ts.Expression = call.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (!ts.isFunctionExpression(callee) || callee.parameters.length !== 2) continue;
    const factory = call.arguments[1]!;
    if (!ts.isFunctionExpression(factory) || factory.parameters.length !== 1 || !ts.isIdentifier(factory.parameters[0]!.name)) continue;
    if (!/factory\(exports\)/.test(callee.getText(sf))) continue;
    const exp = (factory.parameters[0]!.name as ts.Identifier).text;
    const body = factory.body;
    const inner = text.slice(body.getStart(sf) + 1, body.getEnd() - 1);
    // Only the default-export-of-one-binding shape: every use of the exports
    // parameter is the __esModule marker, the `default = void 0` reset, and ONE
    // `(exports.default = Name)`. The rest of the body is the module.
    const esc = exp.replace(/[$]/g, "\\$&");
    let rest = inner
      .replace(new RegExp(`Object\\.defineProperty\\(\\s*${esc}\\s*,\\s*["']__esModule["']\\s*,\\s*\\{[^}]*\\}\\s*\\);?`), (m) => m.replace(/[^\n]/g, " "))
      .replace(new RegExp(`${esc}\\.default\\s*=\\s*void 0;?`), (m) => m.replace(/[^\n]/g, " "));
    const defMatch = new RegExp(`\\(\\s*${esc}\\.default\\s*=\\s*([A-Za-z_$][\\w$]*)\\s*\\)`).exec(rest);
    if (defMatch === null) continue;
    rest = rest.replace(defMatch[0], defMatch[1]!);
    if (new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`).test(rest)) continue;
    const newlinesBefore = (text.slice(stmt.getStart(sf), body.getStart(sf)).match(/\n/g) ?? []).length;
    const newlinesAfter = (text.slice(body.getEnd(), stmt.getEnd()).match(/\n/g) ?? []).length;
    const head = "\n".repeat(newlinesBefore);
    const tail = `module.exports = ${defMatch[1]};` + "\n".repeat(newlinesAfter);
    return text.slice(0, stmt.getStart(sf)) + head + rest + tail + text.slice(stmt.getEnd());
  }
  return null;
}

/** INLINE require()s: `require('./x').f`, `const g = require('./x')(opts)`,
 * `y = require('./x')` -- a require that is not itself the whole initializer of
 * a declaration. Node evaluates it at that point; the lowering models a
 * require as a BINDING whose module %init runs at the declaration. So a
 * require evaluated UNCONDITIONALLY by its statement is bound immediately
 * before that statement (`const __sc_rN = require('./x');`) and the call
 * becomes the binding -- the same load, at the same statement, in the same
 * order. A require under a conditional operator, a loop/branch body, or a
 * nested function is left alone (and never a builtin module: its member-read forms are
 * already modelled by the lowering), as is a statement that cannot take a
 * preceding declaration (an unbraced `if` body). */
const INLINE_REQUIRE_PREFILTER = /\brequire\s*\(\s*['"][^'"]+['"]\s*\)/;

const BUILTIN_SPECS = new Set(builtinModules);
function isBuiltinSpec(spec: string): boolean {
  return BUILTIN_SPECS.has(spec.startsWith("node:") ? spec.slice(5) : spec) || spec.startsWith("node:");
}

function inlineRequireEdits(fileName: string, text: string): string | null {
  if (!INLINE_REQUIRE_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // A file that declares its own `require` (a parameter, a variable, a
  // function, a destructured name) calls a LOCAL function at some of these
  // sites, and a hoisted `const x = require('lit')` would be read as the
  // module global. Syntax alone cannot say which sites are which, so such a
  // file is left untouched.
  {
    let shadowed = false;
    const find = (n: ts.Node): void => {
      if (shadowed) return;
      if (
        (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n) ||
          ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) &&
        n.name !== undefined && ts.isIdentifier(n.name) && n.name.text === "require"
      ) {
        shadowed = true;
        return;
      }
      n.forEachChild(find);
    };
    find(sf);
    if (shadowed) return null;
  }
  const edits: Edit[] = [];
  const isRequireCall = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "require" &&
    n.arguments.length === 1 && ts.isStringLiteral(n.arguments[0]!) && !isBuiltinSpec(n.arguments[0]!.text) && !n.arguments[0]!.text.endsWith(".json");
  const statementOf = (n: ts.Node): ts.Statement | null => {
    for (let p: ts.Node | undefined = n; p !== undefined; p = p.parent) {
      if (ts.isStatement(p) && (ts.isSourceFile(p.parent) || ts.isBlock(p.parent) || ts.isCaseClause(p.parent) || ts.isDefaultClause(p.parent))) return p;
    }
    return null;
  };
  let counter = 0;
  const hoisted = new Map<ts.Statement, string[]>();
  const visit = (n: ts.Node): void => {
    if (isRequireCall(n)) {
      const stmt = statementOf(n);
      if (stmt !== null) {
        // Skip the whole-initializer declaration form: the lowering already
        // takes `const x = require(lit)` / `const {..} = require(lit)`, and the bare
        // `require(lit);` statement (a load for effects binds nothing).
        const parent = n.parent;
        const wholeInit = (ts.isVariableDeclaration(parent) && parent.initializer === n) || ts.isExpressionStatement(parent);
        // Walk the chain from the call up to the statement: any conditional
        // operator, loop/branch statement or function boundary on it disqualifies.
        let ok = !wholeInit;
        for (let p: ts.Node = n.parent; ok && p !== stmt; p = p.parent) {
          if (
            ts.isConditionalExpression(p) || ts.isFunctionLike(p) || ts.isClassLike(p) ||
            ts.isIterationStatement(p, false) || ts.isIfStatement(p) || ts.isSwitchStatement(p) ||
            ts.isTryStatement(p) || (ts.isBinaryExpression(p) &&
              (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
               p.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
               p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) && p.right !== undefined && n.getStart(sf) >= p.right.getStart(sf)) ||
            ts.isOptionalChain(p)
          ) {
            ok = false;
          }
        }
        // A statement that assigns an export (`module.exports = require('./x')`,
        // `exports.y = require('./y')`) is the re-export form the export
        // machinery models itself.
        if (
          ok && ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression) &&
          stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          /^(?:module\.)?exports\b/.test(stmt.expression.left.getText(sf))
        ) {
          // `module.exports = require('./x')(args)`: the whole export is the CALL's result (a run-time value, cjs-live-exports.ts
          // dynReplaceOf), so the require is an ordinary inline callee and binds before the statement like any other.
          const rhs = stmt.expression.right;
          const callOfRequire = ts.isCallExpression(rhs) && rhs.expression === n && stmt.expression.left.getText(sf) === "module.exports";
          if (!callOfRequire) ok = false;
        }
        if (ok && (ts.isExpressionStatement(stmt) || ts.isVariableStatement(stmt) || ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt))) {
          const name = `__sc_r${counter++}`;
          const lits = hoisted.get(stmt) ?? [];
          lits.push(`const ${name} = ${n.getText(sf)};`);
          hoisted.set(stmt, lits);
          edits.push({ start: n.getStart(sf), end: n.getEnd(), text: name });
          return;
        }
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  for (const [stmt, decls] of hoisted) {
    edits.push({ start: stmt.getStart(sf), end: stmt.getStart(sf), text: decls.join(" ") + " " });
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + text.slice(at);
}

/* TYPESCRIPT-EMITTED COMMONJS. `tsc --module commonjs` spells a module's
 * export surface with four idioms the export-table lowering does not model
 * as written but models exactly in their plain spelling:
 *
 *   exports.a = exports.b = void 0;                   (the hoisted prologue)
 *   Object.defineProperty(exports, "n", { enumerable: true, get: function () { return B.m; } });
 *                                                      (`export { m as n } from`)
 *   __exportStar(require("./x"), exports);             (`export * from`)
 *   var __createBinding = (this && this.__createBinding) || ...;  (its helpers)
 *
 * The prologue is the same statements one per name, in the order the chain
 * evaluates them (right to left). The re-export getter is `exports.n = B.m`
 * (the member read the getter performs, bound at the require the getter's
 * target already loaded). `__exportStar` copies, for every name the target
 * module exports that is not already an own export here, the same binding;
 * the names are the target's Node-lexer-visible export set, which for a
 * module tsc emitted is all of them. The helper declarations are then dead
 * and are removed only when nothing else reads them. Newlines are kept so no
 * line moves. Top-level statements only. */
const TS_CJS_PREFILTER = /Object\.defineProperty\(\s*exports|__exportStar|__import(?:Star|Default)\(\s*require|=\s*exports\.\w+\s*=|exports\.\w+\s*=\s*exports\.\w+\s*=/;

function isExportsMember(n: ts.Node): n is ts.PropertyAccessExpression {
  return ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "exports" && ts.isIdentifier(n.name);
}

function resolveRelativeJs(fromFile: string, spec: string): string | null {
  const base = join(dirname(fromFile), spec);
  for (const c of [base, `${base}.js`, `${base}.cjs`, join(base, "index.js")]) {
    try {
      if (existsSync(c) && statSync(c).isFile()) return c;
    } catch {
      /* unreadable candidate */
    }
  }
  return null;
}

/** Whether a member access is read, not written, deleted or updated. */
function isValueRead(access: ts.PropertyAccessExpression): boolean {
  const use = access.parent;
  if (ts.isBinaryExpression(use) && use.left === access) {
    return use.operatorToken.kind < ts.SyntaxKind.FirstAssignment || use.operatorToken.kind > ts.SyntaxKind.LastAssignment;
  }
  return !ts.isDeleteExpression(use) && !ts.isPrefixUnaryExpression(use) && !ts.isPostfixUnaryExpression(use);
}

/** Whether a namespace reference is only ever read through: `B.name` (not `default`), directly or as a branch of the object of such a read. */
function onlyMemberRead(ref: ts.Node): boolean {
  let n: ts.Node = ref;
  while (ts.isParenthesizedExpression(n.parent) || (ts.isConditionalExpression(n.parent) && n.parent.condition !== n)) n = n.parent;
  const access = n.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== n || access.name.text === "default") return false;
  return isValueRead(access);
}

/** `B = __importStar(require("m"))`: the helper answers `m` itself for a compiled ES module and otherwise a copy of its own members plus
 * `default`. A binding only ever read through (onlyMemberRead) cannot tell the copy from `m`, so it becomes the plain require binding.
 * A Node built-in is never a compiled ES module, so for it `default` is `m` itself: `B.default` reads become `B`, under __importStar and
 * under __importDefault (whose `{ default: m }` has nothing else to read). A binding used any other way keeps the helper call. */
function importHelperEdits(sf: ts.SourceFile): { edits: Edit[]; handled: ts.Node[] } {
  const edits: Edit[] = [];
  const handled: ts.Node[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      const init = d.initializer;
      if (!ts.isIdentifier(d.name) || init === undefined || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression) || init.arguments.length !== 1) continue;
      const helper = init.expression.text;
      if (helper !== "__importStar" && helper !== "__importDefault") continue;
      const req = init.arguments[0]!;
      if (!ts.isCallExpression(req) || !ts.isIdentifier(req.expression) || req.expression.text !== "require" || req.arguments.length !== 1 || !ts.isStringLiteral(req.arguments[0]!)) continue;
      const builtin = isBuiltinSpec(req.arguments[0]!.text);
      if (helper === "__importDefault" && !builtin) continue;
      const name = d.name.text;
      const defaults: ts.PropertyAccessExpression[] = [];
      let exact = true;
      const visit = (n: ts.Node): void => {
        if (!exact) return;
        if (ts.isIdentifier(n) && n.text === name && n !== d.name) {
          const p = n.parent;
          const member = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n);
          if (!member) {
            if (builtin && ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === "default" && isValueRead(p)) defaults.push(p);
            else if (helper !== "__importStar" || !onlyMemberRead(n)) exact = false;
          }
        }
        n.forEachChild(visit);
      };
      visit(sf);
      if (!exact) continue;
      edits.push({ start: init.getStart(sf), end: init.getEnd(), text: req.getText(sf) });
      for (const access of defaults) {
        // tsc calls an imported function as `(0, B.default)(...)`; the comma and its parentheses go with the member read.
        const p = access.parent;
        const comma = ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.CommaToken && p.right === access &&
          ts.isNumericLiteral(p.left) && ts.isParenthesizedExpression(p.parent);
        const whole: ts.Node = comma ? p.parent : access;
        edits.push({ start: whole.getStart(sf), end: whole.getEnd(), text: name });
      }
      handled.push(init);
    }
  }
  return { edits, handled };
}

/** tsc's emitted helpers whose every use was rewritten: `var __X = (this && this.__X) || ...;`. A helper another live helper calls stays. */
function deadHelperEdits(sf: ts.SourceFile, handled: ReadonlySet<ts.Node>, nlOf: (n: ts.Node) => string): Edit[] {
  const helpers = new Map<string, ts.Statement>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
    const d = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || !["__createBinding", "__exportStar", "__importStar", "__importDefault", "__setModuleDefault"].includes(d.name.text)) continue;
    if (d.initializer !== undefined && d.initializer.getText(sf).startsWith(`(this && this.${d.name.text})`)) helpers.set(d.name.text, stmt);
  }
  const live = new Set<string>();
  const scan = (root: ts.Node): void => {
    const visit = (n: ts.Node): void => {
      if (handled.has(n)) return;
      const own = ts.isIdentifier(n) ? helpers.get(n.text) : undefined;
      if (own !== undefined && !live.has((n as ts.Identifier).text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        const name = (n as ts.Identifier).text;
        if (root !== own) {
          live.add(name);
          scan(own);
        }
      }
      n.forEachChild(visit);
    };
    visit(root);
  };
  const definitions = new Set<ts.Statement>(helpers.values());
  for (const stmt of sf.statements) if (!definitions.has(stmt)) scan(stmt);
  return [...helpers].filter(([name]) => !live.has(name)).map(([, stmt]) => ({ start: stmt.getStart(sf), end: stmt.getEnd(), text: nlOf(stmt) }));
}

function tsCjsEdits(fileName: string, text: string): string | null {
  if (!TS_CJS_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const nlOf = (n: ts.Node): string => "\n".repeat((n.getText(sf).match(/\n/g) ?? []).length);
  // Top-level `const|var|let B = require("lit")` bindings.
  const requireBindings = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      const init = d.initializer;
      if (
        ts.isIdentifier(d.name) && init !== undefined && ts.isCallExpression(init) && ts.isIdentifier(init.expression) &&
        init.expression.text === "require" && init.arguments.length === 1 && ts.isStringLiteral(init.arguments[0]!)
      ) {
        requireBindings.add(d.name.text);
      }
    }
  }
  const ownBefore = new Set<string>();
  const noteOwn = (stmt: ts.Statement): void => {
    if (!ts.isExpressionStatement(stmt)) return;
    for (let e: ts.Expression = stmt.expression; ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken; e = e.right) {
      if (isExportsMember(e.left)) ownBefore.add(e.left.name.text);
    }
  };
  const starUses: ts.Statement[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const e = stmt.expression;
    // (a) the chained prologue
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken && isExportsMember(e.left)) {
      const names: string[] = [];
      let cur: ts.Expression = e;
      while (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.EqualsToken && isExportsMember(cur.left)) {
        names.push(cur.left.name.text);
        cur = cur.right;
      }
      if (names.length > 1 && ts.isVoidExpression(cur) && ts.isNumericLiteral(cur.expression) && cur.expression.text === "0") {
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          text: names.reverse().map((n) => `exports.${n} = void 0;`).join(" ") + nlOf(stmt),
        });
        for (const n of names) ownBefore.add(n);
        continue;
      }
    }
    // (b) the re-export getter
    if (
      ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) &&
      e.expression.expression.text === "Object" && e.expression.name.text === "defineProperty" && e.arguments.length === 3 &&
      ts.isIdentifier(e.arguments[0]!) && (e.arguments[0] as ts.Identifier).text === "exports" && ts.isStringLiteral(e.arguments[1]!) &&
      ts.isObjectLiteralExpression(e.arguments[2]!)
    ) {
      const name = (e.arguments[1] as ts.StringLiteral).text;
      const props = (e.arguments[2] as ts.ObjectLiteralExpression).properties;
      let enumerable = false;
      let getter: ts.Expression | null = null;
      let other = false;
      for (const p of props) {
        const key = p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
        if (key === "enumerable" && ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.TrueKeyword) enumerable = true;
        else if (key === "get" && ts.isPropertyAssignment(p)) getter = p.initializer;
        else if (key === "get" && ts.isMethodDeclaration(p)) getter = p as unknown as ts.Expression;
        else other = true;
      }
      if (enumerable && !other && getter !== null && /^[A-Za-z_$][\w$]*$/.test(name)) {
        const fn = getter as unknown as ts.FunctionExpression | ts.MethodDeclaration;
        const body = ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn) ? fn.body : undefined;
        if (
          body !== undefined && ts.isBlock(body) && body.statements.length === 1 && ts.isReturnStatement(body.statements[0]!) &&
          fn.parameters.length === 0
        ) {
          const ret = (body.statements[0] as ts.ReturnStatement).expression;
          if (
            ret !== undefined && ts.isPropertyAccessExpression(ret) && ts.isIdentifier(ret.expression) &&
            requireBindings.has(ret.expression.text)
          ) {
            edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: `exports.${name} = ${ret.getText(sf)};${nlOf(stmt)}` });
            ownBefore.add(name);
            continue;
          }
        }
      }
    }
    // (c) export *
    if (
      ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "__exportStar" && e.arguments.length === 2 &&
      ts.isCallExpression(e.arguments[0]!) && ts.isIdentifier((e.arguments[0] as ts.CallExpression).expression) &&
      ((e.arguments[0] as ts.CallExpression).expression as ts.Identifier).text === "require" &&
      (e.arguments[0] as ts.CallExpression).arguments.length === 1 &&
      ts.isStringLiteral((e.arguments[0] as ts.CallExpression).arguments[0]!) && ts.isIdentifier(e.arguments[1]!) &&
      (e.arguments[1] as ts.Identifier).text === "exports"
    ) {
      const spec = ((e.arguments[0] as ts.CallExpression).arguments[0] as ts.StringLiteral).text;
      if (spec.startsWith(".")) {
        const target = resolveRelativeJs(fileName, spec);
        if (target !== null) {
          let names: string[] | null = null;
          try {
            const memo = new Map<string, Set<string>>();
            const visible = cjsLexerVisibleNames(
              target,
              (f) => readFileSync(f, "utf8"),
              (from, sp) => (sp.startsWith(".") ? resolveRelativeJs(from, sp) : null),
              memo,
            );
            names = [...visible].filter((n) => n !== "default" && n !== "__esModule" && /^[A-Za-z_$][\w$]*$/.test(n));
          } catch {
            names = null;
          }
          if (names !== null) {
            const tmp = `__sc_es${stmt.getStart(sf)}`;
            const own = new Set(ownBefore);
            const copies = names.filter((n) => !own.has(n)).map((n) => `exports.${n} = ${tmp}.${n};`);
            edits.push({
              start: stmt.getStart(sf),
              end: stmt.getEnd(),
              text: `const ${tmp} = require(${JSON.stringify(spec)}); ${copies.join(" ")}${nlOf(stmt)}`,
            });
            for (const n of names) ownBefore.add(n);
            starUses.push(stmt);
            continue;
          }
        }
      }
    }
    noteOwn(stmt);
  }
  const imports = importHelperEdits(sf);
  edits.push(...imports.edits);
  if (edits.length === 0) return null;
  if (starUses.length > 0 || imports.handled.length > 0) edits.push(...deadHelperEdits(sf, new Set<ts.Node>([...starUses, ...imports.handled]), nlOf));
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* STATIC EXPANDOS ASSIGNED RIGHT AFTER THE CLASS. `tsc` below ES2022 spells
 * `static X = e` as a statement after the class,
 *
 *     class Command { ... }
 *     Command.FLAGS = { ... };
 *     Command._transformer = { ... };
 *
 * which defines the same own static properties, in the same order, with
 * nothing able to run between the class definition and them (the statements
 * are consecutive). The static field form is what the lowering models, so the
 * contiguous run of `C.name = expr;` statements directly after the class
 * declaration moves into its body. Only a plain identifier name that the class
 * does not already declare, and only the contiguous run: the first statement
 * that is anything else ends it, so no other code is reordered around a moved
 * initializer. */
function staticExpandoEdits(fileName: string, text: string): string | null {
  if (!/^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\s*=[^=]/m.test(text) || !/\bclass\s+[A-Za-z_$]/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const stmts = sf.statements;
  for (let i = 0; i < stmts.length; i++) {
    const cls = stmts[i]!;
    if (!ts.isClassDeclaration(cls) || cls.name === undefined) continue;
    const cname = cls.name.text;
    const declared = new Set<string>();
    for (const m of cls.members) {
      if (m.name !== undefined && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) declared.add(m.name.text);
    }
    const moved: string[] = [];
    let last: ts.Statement | null = null;
    for (let j = i + 1; j < stmts.length; j++) {
      const st = stmts[j]!;
      if (!ts.isExpressionStatement(st)) break;
      const e = st.expression;
      if (
        !ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(e.left) ||
        !ts.isIdentifier(e.left.expression) || e.left.expression.text !== cname || !ts.isIdentifier(e.left.name)
      ) {
        break;
      }
      const name = e.left.name.text;
      if (declared.has(name) || name === "prototype" || name === "name" || name === "length") break;
      declared.add(name);
      moved.push(`static ${name} = ${e.right.getText(sf)};`);
      last = st;
    }
    if (last === null) continue;
    const closing = cls.getEnd() - 1;
    if (text[closing] !== "}") continue;
    edits.push({ start: closing, end: closing, text: ` ${moved.join(" ")} ` });
    edits.push({ start: cls.getEnd(), end: last.getEnd(), text: "" });
  }
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* ENVIRONMENT-PROBE BRANCHES. A module that picks its implementation by
 * asking whether it runs in a browser or an Electron renderer,
 *
 *     if (typeof process === 'undefined' || process.type === 'renderer' ||
 *         process.browser === true || process.__nwjs) {
 *       module.exports = require('./browser.js');
 *     } else {
 *       module.exports = require('./node.js');
 *     }
 *
 * asks four questions whose answers are fixed for a compiled binary: the
 * `process` global exists, and `process.type`, `process.browser` and
 * `process.__nwjs` are undefined in Node (Electron and NW.js define them;
 * a compiled binary is neither). So the test is false and the else branch is
 * the module. A TOP-LEVEL `if` whose condition is a disjunction of exactly
 * these probes is replaced by its else branch (nothing when there is none),
 * which also removes the browser-only module from the program: it would never
 * be loaded. Any other operand in the condition leaves the statement alone. */
const ENV_PROBE_PREFILTER = /process\.(?:type|browser|__nwjs)/;

function isNodeFalseProbe(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const procMember = (n: ts.Expression, member: string): boolean =>
    ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "process" && n.name.text === member;
  if (procMember(e, "__nwjs")) return true;
  if (!ts.isBinaryExpression(e)) return false;
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    if (ts.isTypeOfExpression(e.left) && ts.isIdentifier(e.left.expression) && e.left.expression.text === "process") {
      return ts.isStringLiteral(e.right) && e.right.text === "undefined";
    }
    if (procMember(e.left, "type")) return ts.isStringLiteral(e.right) && e.right.text === "renderer";
    if (procMember(e.left, "browser")) return e.right.kind === ts.SyntaxKind.TrueKeyword;
  }
  return false;
}

function envProbeBranchEdits(fileName: string, text: string): string | null {
  if (!ENV_PROBE_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isIfStatement(stmt)) continue;
    const operands: ts.Expression[] = [];
    const collect = (e: ts.Expression): void => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        collect(e.left);
        collect(e.right);
      } else {
        operands.push(e);
      }
    };
    collect(stmt.expression);
    if (!operands.every(isNodeFalseProbe)) continue;
    const keep = stmt.elseStatement;
    const original = stmt.getText(sf);
    const nl = (original.match(/\n/g) ?? []).length;
    let body = "";
    if (keep !== undefined) {
      const inner = ts.isBlock(keep) ? keep.statements.map((st) => st.getText(sf)).join(" ") : keep.getText(sf);
      body = inner;
    }
    const kept = keep === undefined ? 0 : (body.match(/\n/g) ?? []).length;
    edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: body + "\n".repeat(Math.max(0, nl - kept)) });
  }
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* THE SAFE LOAD OF A BUILTIN MODULE. A library that wants a Node module only when the
 * host has it writes
 *
 *     const dc = (() => {
 *       try {
 *         return 'getBuiltinModule' in process
 *           ? process.getBuiltinModule('node:diagnostics_channel')
 *           : require('node:diagnostics_channel');
 *       } catch {
 *         return undefined;
 *       }
 *     })();
 *
 * Both arms name the same builtin, the probe `'getBuiltinModule' in process` is true of a
 * compiled binary (the runtime implements it), and loading a builtin cannot throw, so the
 * binding IS `const dc = require('node:diagnostics_channel')`, the form every builtin
 * member read already lowers (mysql2's tracing.js). Only this exact shape is rewritten. */
const SAFE_BUILTIN_PREFILTER = /getBuiltinModule['"]\s+in\s+process/;

function safeBuiltinLoadEdits(fileName: string, text: string): string | null {
  if (!SAFE_BUILTIN_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const norm = (t: string): string => t.replace(/\/\/[^\n]*/g, "").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
  const SHAPE =
    /^\(\(\) => \{ try \{ return (?:'getBuiltinModule'|"getBuiltinModule") in process \? process\.getBuiltinModule\((['"])((?:node:)?[a-z_/]+)\1\) : require\((['"])((?:node:)?[a-z_/]+)\3\); \} catch(?: \(\w+\))? \{ return undefined; \} \}\)\(\);?$/;
  const edits: Edit[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
    const d = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || d.initializer === undefined || d.type !== undefined) continue;
    const m = SHAPE.exec(norm(d.initializer.getText(sf)));
    if (m === null || m[2] !== m[4]) continue;
    const spec = m[2]!;
    const bare = spec.startsWith("node:") ? spec.slice(5) : spec;
    if (!BUILTIN_SPECS.has(bare)) continue;
    const nl = (d.initializer.getText(sf).match(/\n/g) ?? []).length;
    edits.push({ start: d.initializer.getStart(sf), end: d.initializer.getEnd(), text: `require(${m[1]}${spec}${m[1]})` + "\n".repeat(nl) });
  }
  if (edits.length === 0) return null;
  let out = "";
  let at = 0;
  for (const ed of edits.sort((a, b) => a.start - b.start)) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* A FEATURE PROBE FOR Object.hasOwn. iconv-lite's helper binds the function once,
 *
 *     var hasOwn = typeof Object.hasOwn === "undefined"
 *       ? Function.call.bind(Object.prototype.hasOwnProperty) : Object.hasOwn
 *
 * and the answer to the probe is fixed for a compiled binary (Object.hasOwn exists:
 * the runtime implements it). The binding is then the builtin as a value, which has no
 * lowering as a value, so the single-declarator top-level statement becomes the
 * function it denotes, `function hasOwn(o, k) { return Object.hasOwn(o, k); }` (same
 * call, one argument pair), which every call site already lowers. */
const HASOWN_PROBE_PREFILTER = /typeof\s+Object\.hasOwn\b/;

function hasOwnProbeEdits(fileName: string, text: string): string | null {
  if (!HASOWN_PROBE_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const isObjectHasOwn = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Object" && e.name.text === "hasOwn";
  };
  const typeofHasOwn = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isTypeOfExpression(e) && isObjectHasOwn(e.expression);
  };
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
    const d = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || d.initializer === undefined) continue;
    let init: ts.Expression = d.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isConditionalExpression(init) || !ts.isBinaryExpression(init.condition)) continue;
    const c = init.condition;
    const k = c.operatorToken.kind;
    const isEq = k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.EqualsEqualsToken;
    const isNe = k === ts.SyntaxKind.ExclamationEqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsToken;
    if (!isEq && !isNe) continue;
    const side = (a: ts.Expression, lit: string): boolean => typeofHasOwn(a) && ts.isStringLiteral(c.right) && c.right.text === lit;
    // `=== "undefined" ? X : Object.hasOwn` / `!== "undefined" ? Object.hasOwn : X`
    // `=== "function" ? Object.hasOwn : X`   / `!== "function" ? X : Object.hasOwn`
    const viaUndefined = side(c.left, "undefined") && (isEq ? isObjectHasOwn(init.whenFalse) : isObjectHasOwn(init.whenTrue));
    const viaFunction = side(c.left, "function") && (isEq ? isObjectHasOwn(init.whenTrue) : isObjectHasOwn(init.whenFalse));
    if (!viaUndefined && !viaFunction) continue;
    const original = stmt.getText(sf);
    const nl = (original.match(/\n/g) ?? []).length;
    edits.push({
      start: stmt.getStart(sf),
      end: stmt.getEnd(),
      text: `function ${d.name.text}(o, k) { return Object.hasOwn(o, k); }` + "\n".repeat(nl),
    });
  }
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* TYPESCRIPT HELPER DECLARATIONS. Every helper `tsc` emits into a CommonJS
 * file (`__classPrivateFieldGet`, `__awaiter`, `__rest`, `__extends`, ...) is
 * declared as
 *
 *     var __helper = (this && this.__helper) || function (...) { ... };
 *
 * so a file that is inlined into another bundle reuses the bundle's copy. At a
 * module's top level `this` is the module's own `exports` object (ESM: undefined),
 * and no module assigns a `__`-named member of it, so the left operand is
 * always falsy and the binding is the function expression. The lowering needs
 * the binding to BE a function declaration form: a read of the `||` value from
 * inside a function (a class constructor calling `__classPrivateFieldSet`) has
 * no static callee. Only a top-level single-declarator `var`, only a `__`
 * prefixed name that spells the idiom exactly, and only when the file never
 * assigns that name as a member of `exports`/`this`/`module.exports`. */
const TS_HELPER_PREFILTER = /\(this\s*&&\s*this\.__\w+\)\s*\|\|/;

function tsHelperVarEdits(fileName: string, text: string): string | null {
  if (!TS_HELPER_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
    const d = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || !d.name.text.startsWith("__") || d.initializer === undefined) continue;
    const init = d.initializer;
    if (!ts.isBinaryExpression(init) || init.operatorToken.kind !== ts.SyntaxKind.BarBarToken) continue;
    if (!ts.isFunctionExpression(init.right)) continue;
    let left: ts.Expression = init.left;
    while (ts.isParenthesizedExpression(left)) left = left.expression;
    if (!ts.isBinaryExpression(left) || left.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) continue;
    if (left.left.kind !== ts.SyntaxKind.ThisKeyword) continue;
    if (!ts.isPropertyAccessExpression(left.right) || left.right.expression.kind !== ts.SyntaxKind.ThisKeyword) continue;
    if (left.right.name.text !== d.name.text) continue;
    // The member is never written anywhere in the file.
    const name = d.name.text;
    let written = false;
    const visit = (n: ts.Node): void => {
      if (written) return;
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) &&
        n.left.name.text === name
      ) {
        written = true;
        return;
      }
      n.forEachChild(visit);
    };
    visit(sf);
    if (written) continue;
    edits.push({ start: init.getStart(sf), end: init.right.getStart(sf), text: "" });
  }
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* THE ASYNC FUNCTION tsc EMITS BELOW ES2017. A CommonJS package built for
 * ES2015 spells every `async` function as
 *
 *     return __awaiter(this, void 0, void 0, function* () {
 *       const a = yield step();
 *     });
 *
 * over the `__awaiter` helper, whose generator parameter has no type: the
 * generator cannot cross that call, and its `yield` results are implicit
 * `any`. The helper defines the call as running the generator as the body of
 * an async function (each `yield` is an `await`, the thrown value rejects,
 * the returned one resolves), so the call becomes that function again,
 * `(async () => { const a = await (step()); })()`: the arrow keeps the `this`
 * the helper applies the generator with. Only the helper as tsc spells it,
 * declared at the top level, and only a call whose generator takes nothing,
 * delegates nothing (`yield*`) and reads no `arguments`; the helper goes when
 * every use of it was rewritten. Line breaks are untouched. */
const TS_AWAITER_PREFILTER = /\b__awaiter\s*\(/;

function tsAwaiterEdits(fileName: string, text: string): string | null {
  if (!TS_AWAITER_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let helper: ts.VariableStatement | null = null;
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
    const d = stmt.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || d.name.text !== "__awaiter" || d.initializer === undefined) continue;
    const body = d.initializer.getText(sf);
    if (body.includes("generator.apply(thisArg, _arguments || [])") && body.includes("function adopt(value)")) helper = stmt;
  }
  if (helper === null) return null;
  const isUndefined = (e: ts.Expression): boolean =>
    (ts.isVoidExpression(e) && ts.isNumericLiteral(e.expression)) || (ts.isIdentifier(e) && e.text === "undefined");
  const edits: Edit[] = [];
  let kept = false;
  // A generator body the async form answers the same way: collects its `yield`s.
  const yieldsOf = (fn: ts.FunctionExpression, thisBound: boolean): ts.YieldExpression[] | null => {
    const yields: ts.YieldExpression[] = [];
    let ok = true;
    const visit = (n: ts.Node, ownThis: boolean, ownYield: boolean): void => {
      if (!ok) return;
      if (ownThis && ts.isIdentifier(n) && n.text === "arguments") ok = false;
      if (ownThis && !thisBound && n.kind === ts.SyntaxKind.ThisKeyword) ok = false;
      if (ownYield && ts.isYieldExpression(n)) {
        if (n.asteriskToken !== undefined) ok = false;
        else yields.push(n);
      }
      // A nested function has its own `this` and `yield`; an arrow has only its own `yield` rules (it has none).
      const nested = ts.isFunctionLike(n);
      const arrow = ts.isArrowFunction(n);
      n.forEachChild((c) => visit(c, ownThis && (!nested || arrow), ownYield && !nested));
    };
    fn.body.forEachChild((c) => visit(c, true, true));
    return ok ? yields : null;
  };
  const visit = (n: ts.Node): void => {
    if (n === helper) return;
    if (ts.isIdentifier(n) && n.text === "__awaiter") {
      const call = n.parent;
      const rewrite = (): boolean => {
        if (!ts.isCallExpression(call) || call.expression !== n || call.arguments.length !== 4) return false;
        const [self, args, promise, gen] = call.arguments as unknown as [ts.Expression, ts.Expression, ts.Expression, ts.Expression];
        const thisBound = self.kind === ts.SyntaxKind.ThisKeyword;
        if ((!thisBound && !isUndefined(self)) || !isUndefined(args) || !isUndefined(promise)) return false;
        if (!ts.isFunctionExpression(gen) || gen.asteriskToken === undefined || gen.name !== undefined || gen.parameters.length !== 0) return false;
        const yields = yieldsOf(gen, thisBound);
        if (yields === null) return false;
        // As a statement of its own the call's value is dropped, and `void` keeps a leading `(` from joining the line above.
        const lead = ts.isExpressionStatement(call.parent) ? "void " : "";
        edits.push({ start: call.getStart(sf), end: gen.body.getStart(sf), text: `${lead}(async () => ` });
        edits.push({ start: gen.body.getEnd(), end: call.getEnd(), text: ")()" });
        for (const y of yields) {
          if (y.expression === undefined) {
            edits.push({ start: y.getStart(sf), end: y.getEnd(), text: "await void 0" });
            continue;
          }
          edits.push({ start: y.getStart(sf), end: y.expression.getStart(sf), text: "await (" });
          edits.push({ start: y.expression.getEnd(), end: y.expression.getEnd(), text: ")" });
        }
        return true;
      };
      if (!rewrite()) kept = true;
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  if (!kept) {
    const lines = "\n".repeat((helper.getText(sf).match(/\n/g) ?? []).length);
    edits.push({ start: helper.getStart(sf), end: helper.getEnd(), text: lines });
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* THE ENUM tsc EMITS. A TypeScript `enum` reaches a CommonJS package as
 *
 *     var Command;
 *     (function (Command) {
 *         Command[Command["connect"] = 1] = "connect";
 *     })(Command || (exports.Command = Command = {}));
 *
 * an object filled by keyed writes through the `exports` member, neither of
 * which the lowering models on a fresh `{}`. The object is complete and
 * constant once the statement has run, so it is the literal
 *
 *     var Command = { "connect": 1, "1": "connect" }; exports.Command = Command;
 *
 * with the keys, order and values the writes leave (a later write to a key
 * replaces its value and keeps its place). Only a top-level `var X;` directly
 * followed by that call, only member writes of literals, and only a name the
 * file writes nowhere else. Line breaks are kept. */
const TS_ENUM_PREFILTER = /\}\)\((\w+) \|\| \((?:exports\.\w+ = )?\1 = \{\}\)\);/;

function tsEnumEdits(fileName: string, text: string): string | null {
  if (!TS_ENUM_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const nlOf = (n: ts.Node): string => "\n".repeat((n.getText(sf).match(/\n/g) ?? []).length);
  const bare = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) ? bare(e.expression) : e);
  const assignment = (e: ts.Expression): ts.BinaryExpression | null =>
    ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken ? e : null;
  const isLiteral = (e: ts.Expression): boolean =>
    ts.isStringLiteral(e) || ts.isNumericLiteral(e) ||
    (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand));
  const keyOf = (e: ts.Expression): string => (ts.isStringLiteral(e) ? e.text : String(Number(e.getText(sf))));
  for (let i = 0; i + 1 < sf.statements.length; i++) {
    const decl = sf.statements[i]!;
    const stmt = sf.statements[i + 1]!;
    if (!ts.isVariableStatement(decl) || decl.declarationList.declarations.length !== 1) continue;
    const d = decl.declarationList.declarations[0]!;
    if (!ts.isIdentifier(d.name) || d.initializer !== undefined) continue;
    const name = d.name.text;
    const isName = (e: ts.Expression): boolean => ts.isIdentifier(e) && e.text === name;
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression) || stmt.expression.arguments.length !== 1) continue;
    const fn = bare(stmt.expression.expression);
    if (!ts.isFunctionExpression(fn) || fn.parameters.length !== 1 || fn.name !== undefined) continue;
    const param = fn.parameters[0]!.name;
    if (!ts.isIdentifier(param) || param.text !== name) continue;
    // the argument: `X || (X = {})`, or with `exports.Y = X = {}`
    const arg = stmt.expression.arguments[0]!;
    if (!ts.isBinaryExpression(arg) || arg.operatorToken.kind !== ts.SyntaxKind.BarBarToken || !isName(arg.left)) continue;
    let made = assignment(bare(arg.right));
    let exported: string | null = null;
    if (made !== null && isExportsMember(made.left)) {
      exported = made.left.name.text;
      made = assignment(made.right);
    }
    if (made === null || !isName(made.left) || !ts.isObjectLiteralExpression(made.right) || made.right.properties.length !== 0) continue;
    const entries = new Map<string, string>();
    // `X["k"]`, the member the writes target
    const member = (e: ts.Expression): ts.Expression | null =>
      ts.isElementAccessExpression(e) && isName(e.expression) ? e.argumentExpression : null;
    const plain = fn.body.statements.every((s) => {
      if (!ts.isExpressionStatement(s)) return false;
      const write = assignment(s.expression);
      if (write === null) return false;
      const key = member(write.left);
      if (key === null || !isLiteral(write.right)) return false;
      const inner = assignment(key);
      if (inner === null) {
        if (!ts.isStringLiteral(key)) return false;
        entries.set(key.text, write.right.getText(sf));
        return true;
      }
      const forward = member(inner.left);
      if (forward === null || !ts.isStringLiteral(forward) || !isLiteral(inner.right) || !ts.isStringLiteral(write.right)) return false;
      entries.set(forward.text, inner.right.getText(sf));
      entries.set(keyOf(inner.right), write.right.getText(sf));
      return true;
    });
    if (!plain || entries.size === 0 || entries.has("__proto__")) continue;
    // No other write to the object or to the name anywhere in the file.
    let written = false;
    const visit = (n: ts.Node): void => {
      if (written || n === stmt) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const to = n.left;
        if (isName(to) || ((ts.isPropertyAccessExpression(to) || ts.isElementAccessExpression(to)) && isName(to.expression))) written = true;
      }
      n.forEachChild(visit);
    };
    visit(sf);
    if (written) continue;
    const literal = [...entries].map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(", ");
    const alias = exported === null ? "" : ` exports.${exported} = ${name};`;
    edits.push({ start: decl.getStart(sf), end: decl.getEnd(), text: "" });
    edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: `var ${name} = { ${literal} };${alias}${nlOf(stmt)}` });
  }
  if (edits.length === 0) return null;
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* FIELDS INITIALIZED TO UNDEFINED. A class field declared `next = undefined;`
 * (or `void 0`, the spelling tsc and Babel emit for a bare `#x;`) defines the
 * same own property as the bare declaration `next;`: both [[Define]] it as
 * undefined at the field's position. They are NOT the same to the type
 * checker: the initializer pins the field's type to `undefined`, a type with
 * no representation, while a bare declaration in a JavaScript file is typed
 * by what the class assigns to it (`this.next = fn` elsewhere), exactly like
 * the constructor-assigned form. Only an INSTANCE field with no type annotation
 * (the JavaScript spelling), private or not: an initializer-less STATIC field has
 * no lowering, so a static one keeps its spelling. */
function undefinedFieldEdits(fileName: string, text: string): string | null {
  if (!/=\s*(?:undefined|void\s+0)\s*[;\n}]/.test(text) || !/\bclass\b/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyDeclaration(n) && n.type === undefined && n.initializer !== undefined && !n.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) {
      let init: ts.Expression = n.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      const isUndef =
        (ts.isIdentifier(init) && init.text === "undefined") ||
        (ts.isVoidExpression(init) && ts.isNumericLiteral(init.expression) && init.expression.text === "0");
      if (isUndef && n.name !== undefined) {
        edits.push({ start: n.name.getEnd(), end: n.initializer.getEnd(), text: "" });
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* TYPESCRIPT-DOWNLEVELED PRIVATE MEMBERS. `tsc` below ES2022 spells a class's
 * `#private` members as module-level state plus two helpers:
 *
 *     var _C_instances, _a, _C_count, _C_step;            (the state names)
 *     class C {
 *       constructor() { _C_instances.add(this); _C_count.set(this, 0); }
 *       m() { __classPrivateFieldSet(this, _C_count, __classPrivateFieldGet(this, _C_count, "f") + 1, "f");
 *             return __classPrivateFieldGet(this, _C_instances, "m", _C_step).call(this, 1); }
 *     }
 *     _a = C, _C_count = new WeakMap(), _C_instances = new WeakSet(),
 *       _C_step = function _C_step(x) { ... };           (the registrations)
 *     _C_LIMIT = { value: 10 };                            (a static private field)
 *
 * which is exactly the native class with `#count = 0`, `#step(x) {...}` and
 * `static #LIMIT = 10`: the private fields are WeakMap-keyed slots that the
 * constructor fills in field order, a read/write is a keyed get/set that
 * throws on a non-instance, and a private method is a function the helper
 * hands back. The native spelling is typed (a field is a slot, a private
 * method a direct call), where the downlevel form routes every access
 * through an untyped helper. The rewrite is exact for the shapes tsc emits
 * and is refused (the file is left as written) for anything else: a
 * receiver other than `this` (or the static alias), an accessor, a state
 * name used any other way, a leading constructor run that is not purely
 * private initializers, or an initializer that mentions `this` or a
 * constructor parameter. Method bodies move into the class, so lines after
 * the class shift. */
const PRIVATE_HELPERS = /__classPrivateField(?:Get|Set)\(/;

function privateMemberEdits(fileName: string, text: string): string | null {
  if (!PRIVATE_HELPERS.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const stmts = sf.statements;
  // 1. The helper declarations (the tsc idiom, possibly already without its `this` guard).
  const helperDecls: ts.VariableStatement[] = [];
  for (const st of stmts) {
    if (!ts.isVariableStatement(st) || st.declarationList.declarations.length !== 1) continue;
    const d = st.declarationList.declarations[0]!;
    if (ts.isIdentifier(d.name) && (d.name.text === "__classPrivateFieldGet" || d.name.text === "__classPrivateFieldSet")) {
      helperDecls.push(st);
    }
  }
  if (helperDecls.length === 0) return null;
  // 2. The classes and their registrations. State var lists: `var a, b, c;` with no initializers.
  const stateNames = new Set<string>();
  const stateDecls: ts.VariableStatement[] = [];
  for (const st of stmts) {
    if (!ts.isVariableStatement(st) || helperDecls.includes(st)) continue;
    const decls = st.declarationList.declarations;
    if (decls.every((d) => ts.isIdentifier(d.name) && d.initializer === undefined && /^_(?:[A-Za-z$]\w*_\w+|[a-z])$/.test(d.name.text))) {
      if (!decls.some((d) => ts.isIdentifier(d.name) && /^_[A-Za-z$]\w*_\w+$/.test(d.name.text))) continue;
      stateDecls.push(st);
      for (const d of decls) stateNames.add((d.name as ts.Identifier).text);
    }
  }
  if (stateDecls.length === 0) return null;
  const bail = (): null => null;
  // Registration statements: top-level expression statements that are comma chains of `NAME = expr` over state names / alias.
  type Reg = { kind: "alias"; name: string; cls: string } | { kind: "weakmap"; name: string } | { kind: "weakset"; name: string } | { kind: "method"; name: string; fn: ts.FunctionExpression } | { kind: "static"; name: string; init: ts.Expression };
  const regs: Reg[] = [];
  const regStmts: ts.Statement[] = [];
  const flattenComma = (e: ts.Expression, out: ts.Expression[]): void => {
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      flattenComma(e.left, out);
      flattenComma(e.right, out);
    } else out.push(e);
  };
  const classNames = new Set<string>();
  for (const st of stmts) if (ts.isClassDeclaration(st) && st.name) classNames.add(st.name.text);
  for (const st of stmts) {
    if (!ts.isExpressionStatement(st)) continue;
    const parts: ts.Expression[] = [];
    flattenComma(st.expression, parts);
    const mine: Reg[] = [];
    let ok = true;
    for (const p of parts) {
      if (!ts.isBinaryExpression(p) || p.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(p.left) || !stateNames.has(p.left.text)) {
        ok = false;
        break;
      }
      const name = p.left.text;
      const r = p.right;
      if (ts.isIdentifier(r) && classNames.has(r.text)) mine.push({ kind: "alias", name, cls: r.text });
      else if (ts.isNewExpression(r) && ts.isIdentifier(r.expression) && r.expression.text === "WeakMap" && (r.arguments?.length ?? 0) === 0) mine.push({ kind: "weakmap", name });
      else if (ts.isNewExpression(r) && ts.isIdentifier(r.expression) && r.expression.text === "WeakSet" && (r.arguments?.length ?? 0) === 0) mine.push({ kind: "weakset", name });
      else if (ts.isFunctionExpression(r) && r.name !== undefined && r.name.text === name) mine.push({ kind: "method", name, fn: r });
      else if (
        ts.isObjectLiteralExpression(r) && r.properties.length === 1 && ts.isPropertyAssignment(r.properties[0]!) &&
        ts.isIdentifier(r.properties[0]!.name) && (r.properties[0]!.name as ts.Identifier).text === "value"
      ) mine.push({ kind: "static", name, init: (r.properties[0] as ts.PropertyAssignment).initializer });
      else {
        ok = false;
        break;
      }
    }
    if (ok && mine.length > 0) {
      regs.push(...mine);
      regStmts.push(st);
    }
  }
  if (regs.length === 0) return bail();
  // Every state name is registered exactly once (aliases `_a` may repeat to different classes: not supported).
  const regByName = new Map<string, Reg>();
  for (const r of regs) {
    if (regByName.has(r.name)) return bail();
    regByName.set(r.name, r);
  }
  const aliasOf = new Map<string, string>(); // `_a` -> class
  const brandSets = new Set<string>();
  for (const r of regs) {
    if (r.kind === "alias") aliasOf.set(r.name, r.cls);
    if (r.kind === "weakset") brandSets.add(r.name);
  }
  // The class a state name belongs to: `_Cls_member`.
  const memberOf = (state: string): { cls: string; member: string } | null => {
    for (const c of classNames) {
      if (state.startsWith(`_${c}_`)) return { cls: c, member: state.slice(c.length + 2) };
    }
    return null;
  };
  for (const n of stateNames) {
    if (aliasOf.has(n)) continue;
    if (!regByName.has(n) && !/^_[a-z]$/.test(n)) return bail();
    if (!/^_[a-z]$/.test(n) && memberOf(n) === null) return bail();
  }
  // 3. Uses. Every identifier occurrence of a state name must be (a) its own registration target, (b) the declaration,
  // (c) an argument of a recognised helper call, or (d) `X.set(this, init)` / `I.add(this)` in a constructor.
  interface Site { node: ts.Node; start: number; end: number; render: () => string }
  const sites: Site[] = [];
  const classBodies = new Map<string, ts.ClassDeclaration>();
  for (const st of stmts) if (ts.isClassDeclaration(st) && st.name) classBodies.set(st.name.text, st);
  const ctorRemovals: { start: number; end: number }[] = [];
  const accessorUse = new Map<string, "get" | "set">();
  const staticMethodNames = new Set<string>();
  const handled = new Set<ts.Node>();
  const privName = (state: string): string => `#${memberOf(state)!.member}`;
  const isThis = (e: ts.Expression): boolean => e.kind === ts.SyntaxKind.ThisKeyword;
  let failed = false;
  const sub = (n: ts.Node): string => applySites(n.getStart(sf), n.getEnd());
  const applySites = (from: number, to: number): string => {
    const inner = sites.filter((s) => s.start >= from && s.end <= to).sort((a, b) => a.start - b.start || b.end - a.end);
    let out = "";
    let at = from;
    for (const s of inner) {
      if (s.start < at) continue; // nested inside an already-emitted site
      out += text.slice(at, s.start) + s.render();
      at = s.end;
    }
    return out + text.slice(at, to);
  };
  const stateArg = (e: ts.Expression | undefined): string | null => (e !== undefined && ts.isIdentifier(e) && stateNames.has(e.text) ? e.text : null);
  const tempAssign = new Set<ts.Node>();
  // A static receiver: the alias identifier itself, `tmp = alias`, or a temp that some assignment `tmp = alias` binds.
  const isAliasRecv = (recv: ts.Expression, aliasState: string): boolean => {
    if (ts.isIdentifier(recv) && recv.text === aliasState) return true;
    if (ts.isBinaryExpression(recv) && recv.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(recv.left) && ts.isIdentifier(recv.right) && recv.right.text === aliasState) return true;
    if (!ts.isIdentifier(recv)) return false;
    let bound = false;
    const find = (x: ts.Node): void => {
      if (bound) return;
      if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(x.left) && x.left.text === recv.text && ts.isIdentifier(x.right) && x.right.text === aliasState) bound = true;
      else x.forEachChild(find);
    };
    find(sf);
    return bound;
  };
  const visitUses = (n: ts.Node): void => {
    if (failed) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const fnName = n.expression.text;
      if (fnName === "__classPrivateFieldGet" || fnName === "__classPrivateFieldSet") {
        const isGet = fnName === "__classPrivateFieldGet";
        const a = n.arguments;
        const recv = a[0];
        const classOfRecv = (e: ts.Expression): string | null =>
          ts.isIdentifier(e) ? (aliasOf.get(e.text) ?? (classNames.has(e.text) ? e.text : null)) : null;
        const st = stateArg(a[1]) ?? (a[1] !== undefined && classOfRecv(a[1]) !== null ? "<class>" : null);
        const kindArg = a[isGet ? 2 : 3];
        const kind = kindArg !== undefined && ts.isStringLiteral(kindArg) ? kindArg.text : null;
        if (recv === undefined || st === null || kind === null) { failed = true; return; }
        // Get(recv, S, "f") instance field | Get(recv, S, "f", Static) static field | Get(recv, S, "m", fn) method
        // | Get(recv, S, "a", fn) / Set(recv, S, v, "a", fn) accessor | Set(recv, S, v, "f")
        let target: string;
        let staticRecv: string | null = null;
        const accName = (fnState: string): string => privName(fnState).replace(/_(?:get|set)$/, "");
        if (isGet && kind === "m" && a.length === 4) {
          const mArg = stateArg(a[3]);
          if (mArg === null || regByName.get(mArg)?.kind !== "method") { failed = true; return; }
          if (isThis(recv) && brandSets.has(st)) target = `this.${privName(mArg)}`;
          else if (classOfRecv(recv) !== null && a[1] !== undefined && ts.isIdentifier(a[1]) && a[1].text === (recv as ts.Identifier).text) {
            staticRecv = (recv as ts.Identifier).text;
            staticMethodNames.add(mArg);
            target = `${classOfRecv(recv)!}.${privName(mArg)}`;
          } else { failed = true; return; }
        } else if (kind === "a" && a.length === (isGet ? 4 : 5)) {
          const fArg = stateArg(a[isGet ? 3 : 4]);
          if (!isThis(recv) || !brandSets.has(st) || fArg === null || regByName.get(fArg)?.kind !== "method") { failed = true; return; }
          if (!new RegExp(`_${isGet ? "get" : "set"}$`).test(fArg)) { failed = true; return; }
          accessorUse.set(fArg, isGet ? "get" : "set");
          target = `this.${accName(fArg)}`;
        } else if (kind === "f" && a.length === (isGet ? 4 : 5)) {
          // static field: the receiver is the class alias (`_a`), or a temp bound to it in the same expression (`_b = _a`)
          const sArg = stateArg(a[isGet ? 3 : 4]);
          if (!aliasOf.has(st) || sArg === null || regByName.get(sArg)?.kind !== "static" || !isAliasRecv(recv, st)) { failed = true; return; }
          target = `${aliasOf.get(st)!}.${privName(sArg)}`;
          tempAssign.add(recv);
        } else if (kind === "f" && a.length === (isGet ? 3 : 4)) {
          if (!isThis(recv) || regByName.get(st)?.kind !== "weakmap") { failed = true; return; }
          target = `this.${privName(st)}`;
        } else { failed = true; return; }
        // Mark the identifier uses handled.
        for (const x of a) if (ts.isIdentifier(x) && stateNames.has(x.text)) handled.add(x);
        if (ts.isBinaryExpression(recv) && ts.isIdentifier(recv.right) && stateNames.has(recv.right.text)) handled.add(recv.right);
        if (isGet) {
          // `.call(this, ...rest)` of a method read is a direct call of the private method
          const par = n.parent;
          if (
            kind === "m" && par !== undefined && ts.isPropertyAccessExpression(par) && par.expression === n && par.name.text === "call" &&
            par.parent !== undefined && ts.isCallExpression(par.parent) && par.parent.expression === par &&
            par.parent.arguments.length >= 1 &&
            (staticRecv === null ? isThis(par.parent.arguments[0]!) : ts.isIdentifier(par.parent.arguments[0]!) && (par.parent.arguments[0] as ts.Identifier).text === staticRecv)
          ) {
            const call = par.parent;
            if (staticRecv !== null && ts.isIdentifier(call.arguments[0]!)) handled.add(call.arguments[0]!);
            sites.push({
              node: call, start: call.getStart(sf), end: call.getEnd(),
              render: () => `${target}(${call.arguments.slice(1).map((x) => sub(x)).join(", ")})`,
            });
            for (const x of call.arguments.slice(1)) visitUses(x);
            for (const x of a) visitUses(x);
            return;
          }
          sites.push({ node: n, start: n.getStart(sf), end: n.getEnd(), render: () => target });
        } else {
          const v = a[2]!;
          sites.push({ node: n, start: n.getStart(sf), end: n.getEnd(), render: () => `(${target} = ${sub(v)})` });
        }
        for (const x of a) visitUses(x);
        return;
      }
    }
    n.forEachChild(visitUses);
  };
  for (const st of stmts) {
    if ((helperDecls as ts.Statement[]).includes(st) || (stateDecls as ts.Statement[]).includes(st)) continue;
    visitUses(st);
  }
  if (failed) return bail();
  // 4. Constructor registrations and the class edits.
  const edits: Edit[] = [];
  const addFields = new Map<string, string[]>(); // class -> field declarations (in order)
  const addMethods = new Map<string, string[]>();
  const addStatics = new Map<string, string[]>();
  for (const [cname, cls] of classBodies) {
    const ctor = cls.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m));
    const ctorStmts = ctor?.body?.statements ?? [];
    const params = new Set<string>();
    for (const p of ctor?.parameters ?? []) if (ts.isIdentifier(p.name)) params.add(p.name.text);
    let i = 0;
    const skipTemps = (): void => {
      while (i < ctorStmts.length && ts.isVariableStatement(ctorStmts[i]!) && (ctorStmts[i] as ts.VariableStatement).declarationList.declarations.every((d) => d.initializer === undefined)) i++;
    };
    skipTemps();
    if (ctorStmts[i] !== undefined && ts.isExpressionStatement(ctorStmts[i]!) && ts.isCallExpression((ctorStmts[i] as ts.ExpressionStatement).expression) && ((ctorStmts[i] as ts.ExpressionStatement).expression as ts.CallExpression).expression.kind === ts.SyntaxKind.SuperKeyword) i++;
    skipTemps();
    const fields: string[] = [];
    let anyPrivate = false;
    for (; i < ctorStmts.length; i++) {
      const s = ctorStmts[i]!;
      if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression) || !ts.isPropertyAccessExpression(s.expression.expression)) break;
      const call = s.expression;
      const callee = call.expression as ts.PropertyAccessExpression;
      if (!ts.isIdentifier(callee.expression) || !stateNames.has(callee.expression.text)) break;
      const st = callee.expression.text;
      const reg = regByName.get(st);
      const mo = memberOf(st);
      if (reg === undefined || mo === null || mo.cls !== cname) break;
      if (callee.name.text === "add" && reg.kind === "weakset" && call.arguments.length === 1 && isThis(call.arguments[0]!)) {
        handled.add(callee.expression);
        ctorRemovals.push({ start: s.getFullStart(), end: s.getEnd() });
        anyPrivate = true;
        continue;
      }
      if (callee.name.text === "set" && reg.kind === "weakmap" && call.arguments.length === 2 && isThis(call.arguments[0]!)) {
        const init = call.arguments[1]!;
        let bad = false;
        const scan = (x: ts.Node): void => {
          if (x.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(x) && (params.has(x.text) || x.text === "arguments"))) bad = true;
          x.forEachChild(scan);
        };
        scan(init);
        if (bad) return bail();
        handled.add(callee.expression);
        const isUndef = (ts.isVoidExpression(init) && ts.isNumericLiteral(init.expression)) || (ts.isIdentifier(init) && init.text === "undefined");
        fields.push(isUndef ? `${privName(st)};` : `${privName(st)} = ${sub(init)};`);
        ctorRemovals.push({ start: s.getFullStart(), end: s.getEnd() });
        anyPrivate = true;
        continue;
      }
      break;
    }
    // Any state registration use left in the constructor body or elsewhere is unhandled (checked below).
    void anyPrivate;
    addFields.set(cname, fields);
  }
  for (const r of regs) {
    const mo = r.kind === "alias" ? null : memberOf(r.name);
    if (r.kind === "method") {
      const fn = r.fn;
      const params = fn.parameters.map((p) => sub(p)).join(", ");
      const acc = accessorUse.get(r.name);
      const mods = acc !== undefined ? `${acc} ` : (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "") + (fn.asteriskToken ? "*" : "");
      const body = sub(fn.body);
      const arr = addMethods.get(mo!.cls) ?? [];
      const staticKw = staticMethodNames.has(r.name) ? "static " : "";
      const nm = acc !== undefined ? privName(r.name).replace(/_(?:get|set)$/, "") : privName(r.name);
      arr.push(`${staticKw}${mods}${nm}(${params}) ${body}`);
      addMethods.set(mo!.cls, arr);
    } else if (r.kind === "static") {
      const arr = addStatics.get(mo!.cls) ?? [];
      arr.push(`static ${privName(r.name)} = ${sub(r.init)};`);
      addStatics.set(mo!.cls, arr);
    }
  }
  // Every remaining mention of a state name must have been handled or be a registration/declaration.
  const regTargets = new Set<ts.Node>();
  for (const st of regStmts) {
    const parts: ts.Expression[] = [];
    flattenComma((st as ts.ExpressionStatement).expression, parts);
    for (const p of parts) {
      if (!ts.isBinaryExpression(p)) continue;
      regTargets.add(p.left);
      if (ts.isFunctionExpression(p.right) && p.right.name !== undefined) regTargets.add(p.right.name);
    }
  }
  const declIds = new Set<ts.Node>();
  for (const st of stateDecls) for (const d of st.declarationList.declarations) declIds.add(d.name);
  let stray = false;
  const findStray = (n: ts.Node): void => {
    if (stray) return;
    if (ts.isIdentifier(n) && stateNames.has(n.text) && !handled.has(n) && !regTargets.has(n) && !declIds.has(n)) {
      // identifiers inside registration RHS functions are visited too; they are covered by `handled` through visitUses.
      stray = true;
      return;
    }
    n.forEachChild(findStray);
  };
  findStray(sf);
  if (stray) return bail();
  // 5. Emit. Class insertions: fields at the start of the body, methods + statics at its end.
  for (const [cname, cls] of classBodies) {
    const f = addFields.get(cname) ?? [];
    const m = addMethods.get(cname) ?? [];
    const s = addStatics.get(cname) ?? [];
    if (f.length === 0 && m.length === 0 && s.length === 0) continue;
    const openBrace = cls.members.pos - 1; // position of `{`
    if (text[openBrace] !== "{") return bail();
    if (f.length + s.length > 0) edits.push({ start: openBrace + 1, end: openBrace + 1, text: " " + [...s, ...f].join(" ") + " " });
    if (m.length > 0) edits.push({ start: cls.getEnd() - 1, end: cls.getEnd() - 1, text: " " + m.join("\n") + "\n" });
  }
  const blank = (n: ts.Node): void => {
    edits.push({ start: n.getStart(sf), end: n.getEnd(), text: "\n".repeat((n.getText(sf).match(/\n/g) ?? []).length) });
  };
  for (const st of helperDecls) blank(st);
  for (const st of stateDecls) blank(st);
  for (const st of regStmts) blank(st);
  for (const r of ctorRemovals) {
    const piece = text.slice(r.start, r.end);
    edits.push({ start: r.start, end: r.end, text: "\n".repeat((piece.match(/\n/g) ?? []).length) });
  }
  // Call-site rewrites inside function bodies of the class (methods other than moved ones).
  const classRanges = [...classBodies.values()].map((c) => [c.getStart(sf), c.getEnd()] as const);
  for (const s of sites) {
    const inClass = classRanges.some(([a, b]) => s.start >= a && s.end <= b) || regStmts.some((rs) => s.start >= rs.getStart(sf) && s.end <= rs.getEnd());
    if (!inClass) return bail(); // a private access outside any class body would be a SyntaxError natively
  }
  // Outermost sites inside classes (nested ones are rendered by their parents).
  const outer = sites.filter((s) => !sites.some((o) => o !== s && o.start <= s.start && o.end >= s.end && (o.start < s.start || o.end > s.end)));
  for (const s of outer) {
    // Sites inside a moved method body or constructor-moved initializer are rendered through `sub`; skip those regions.
    edits.push({ start: s.start, end: s.end, text: s.render() });
  }
  // Drop edits that fall inside a region replaced wholesale (moved bodies / removed statements).
  const wholesale = [
    ...regStmts.map((st) => [st.getStart(sf), st.getEnd()] as const),
    ...ctorRemovals.map((r) => [r.start, r.end] as const),
  ];
  const kept = edits.filter((e) => {
    const isWhole = wholesale.some(([a, b]) => e.start === a && e.end === b) || e.start === e.end;
    if (isWhole) return true;
    return !wholesale.some(([a, b]) => e.start >= a && e.end <= b);
  });
  kept.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of kept) {
    if (ed.start < at) return bail();
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* NODE-VERSION PROBES. A compiled binary answers `process.version` /
 * `process.versions.node` with the runtime's one compatibility target
 * (divergence 60: "v" + 24.0.0, scr_lib.c's SCR_NODE_COMPAT_VERSION), so a
 * test built only from those values and literals has ONE answer for every
 * build. Packages that pick an implementation by the running Node's version
 * (redis-errors: `process.version.charCodeAt(1) < 55 && process.version
 * .charCodeAt(2) === 46 ? require('./lib/old') : require('./lib/modern')`)
 * then name a module that is never loaded: the conditional is replaced by its
 * taken branch, which also keeps the dead module out of the program. The
 * evaluator knows `process.version`, `process.versions.node`, `charCodeAt`,
 * `startsWith`, `slice`, `parseInt`/`Number`, comparisons,
 * `&&`, `||` and `!`; anything else makes the whole test "not a probe" and the
 * source is left as written. Conditional expressions and `if` statements. */
export const NODE_COMPAT_VERSION = "24.0.0"; // mirrors SCR_NODE_COMPAT_VERSION (packages/runtime/src/scr_lib.c); a unit test pins the pair
const VERSION_PROBE_PREFILTER = /process\.versions?\b/;
const NOT_A_PROBE = Symbol("not-a-probe");
type ProbeValue = number | string | boolean | typeof NOT_A_PROBE;

function evalVersionProbe(e: ts.Expression, seen: { process: boolean }): ProbeValue {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPropertyAccessExpression(e)) {
    if (ts.isIdentifier(e.expression) && e.expression.text === "process" && e.name.text === "version") {
      seen.process = true;
      return `v${NODE_COMPAT_VERSION}`;
    }
    if (
      ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) &&
      e.expression.expression.text === "process" && e.expression.name.text === "versions" && e.name.text === "node"
    ) {
      seen.process = true;
      return NODE_COMPAT_VERSION;
    }
    return NOT_A_PROBE;
  }
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const v = evalVersionProbe(e.operand, seen);
    return v === NOT_A_PROBE ? v : !v;
  }
  if (ts.isCallExpression(e)) {
    const args = e.arguments.map((a) => evalVersionProbe(a, seen));
    if (args.some((a) => a === NOT_A_PROBE)) return NOT_A_PROBE;
    if (ts.isIdentifier(e.expression) && (e.expression.text === "parseInt" || e.expression.text === "Number" || e.expression.text === "parseFloat")) {
      const a0 = args[0];
      if (typeof a0 !== "string" && typeof a0 !== "number") return NOT_A_PROBE;
      if (e.expression.text === "parseInt") return args.length === 1 ? parseInt(String(a0), 10) : NOT_A_PROBE;
      return e.expression.text === "Number" ? Number(a0) : parseFloat(String(a0));
    }
    if (ts.isPropertyAccessExpression(e.expression)) {
      const recv = evalVersionProbe(e.expression.expression, seen);
      const name = e.expression.name.text;
      if (typeof recv === "string") {
        if (name === "charCodeAt" && args.length === 1 && typeof args[0] === "number") return recv.charCodeAt(args[0]);
        if (name === "startsWith" && args.length === 1 && typeof args[0] === "string") return recv.startsWith(args[0]);
        if (name === "slice" && args.every((a) => typeof a === "number") && args.length >= 1 && args.length <= 2) {
          return recv.slice(args[0] as number, args[1] as number | undefined);
        }
      }
    }
    return NOT_A_PROBE;
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const l = evalVersionProbe(e.left, seen);
      if (l === NOT_A_PROBE) return l;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken ? !l : !!l) return l;
      return evalVersionProbe(e.right, seen);
    }
    const l = evalVersionProbe(e.left, seen);
    const r = evalVersionProbe(e.right, seen);
    if (l === NOT_A_PROBE || r === NOT_A_PROBE) return NOT_A_PROBE;
    if (typeof l !== typeof r || typeof l === "boolean") return NOT_A_PROBE;
    switch (op) {
      case ts.SyntaxKind.LessThanToken: return l < r;
      case ts.SyntaxKind.LessThanEqualsToken: return l <= r;
      case ts.SyntaxKind.GreaterThanToken: return l > r;
      case ts.SyntaxKind.GreaterThanEqualsToken: return l >= r;
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsToken: return l === r;
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken: return l !== r;
      default: return NOT_A_PROBE;
    }
  }
  return NOT_A_PROBE;
}

function versionProbeEdits(fileName: string, text: string): string | null {
  if (!VERSION_PROBE_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const nl = (n: ts.Node): number => (n.getText(sf).match(/\n/g) ?? []).length;
  const visit = (n: ts.Node): void => {
    if (ts.isConditionalExpression(n)) {
      const seen = { process: false };
      const v = evalVersionProbe(n.condition, seen);
      if (v !== NOT_A_PROBE && seen.process) {
        const keep = v ? n.whenTrue : n.whenFalse;
        const keptText = keep.getText(sf);
        // A primary expression (identifier, call, member access, literal) needs no
        // parentheses where the conditional stood; anything else keeps them.
        const primary =
          ts.isIdentifier(keep) || ts.isCallExpression(keep) || ts.isPropertyAccessExpression(keep) ||
          ts.isElementAccessExpression(keep) || ts.isParenthesizedExpression(keep) || ts.isLiteralExpression(keep);
        const kept = primary ? keptText : `(${keptText})`;
        edits.push({ start: n.getStart(sf), end: n.getEnd(), text: kept + "\n".repeat(Math.max(0, nl(n) - (kept.match(/\n/g) ?? []).length)) });
        return; // nested probes inside the kept branch are rewritten on the next pass
      }
    }
    if (ts.isIfStatement(n)) {
      const seen = { process: false };
      const v = evalVersionProbe(n.expression, seen);
      if (v !== NOT_A_PROBE && seen.process) {
        const keep = v ? n.thenStatement : n.elseStatement;
        const kept = keep === undefined ? "" : ts.isBlock(keep) ? keep.getText(sf) : `{ ${keep.getText(sf)} }`;
        edits.push({ start: n.getStart(sf), end: n.getEnd(), text: kept + "\n".repeat(Math.max(0, nl(n) - (kept.match(/\n/g) ?? []).length)) });
        return;
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* CHAINED PROPERTY ASSIGNMENT AS A STATEMENT. The CommonJS idiom
 *
 *     var matcher = module.exports.match = function (a, b) { ... };
 *     a.b = c.d = e;   x = c.d = e;
 *
 * assigns a property and yields the stored value in one expression. The two
 * statements `P = e; var matcher = P;` do the same thing in the same order
 * (the right-hand side is evaluated once, the property is written, the
 * outer target takes the stored value), and keep the anonymous function
 * anonymous the way a property assignment does. Only a PLAIN property path
 * (identifiers, `this`, dotted names) is re-read, so the re-read has no
 * effect of its own, and only as a whole statement, so nothing else can sit
 * between the write and the read. */
function isPlainPropertyPath(e: ts.Expression): boolean {
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  return ts.isPropertyAccessExpression(e) && !e.questionDotToken && ts.isIdentifier(e.name) && isPlainPropertyPath(e.expression);
}

function chainedPropertyAssignEdits(fileName: string, text: string): string | null {
  if (!/\.\s*[\w$]+\s*=(?!=)[^;]*=(?!=)/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const isEq = (e: ts.Expression): e is ts.BinaryExpression =>
    ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  const visit = (n: ts.Node): void => {
    if (ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n)) {
      for (const st of n.statements) {
        if (ts.isVariableStatement(st)) {
          const decls = st.declarationList.declarations;
          if (decls.length !== 1) continue;
          const d = decls[0]!;
          if (!ts.isIdentifier(d.name) || d.initializer === undefined || !isEq(d.initializer)) continue;
          const inner = d.initializer;
          if (!ts.isPropertyAccessExpression(inner.left) || !isPlainPropertyPath(inner.left)) continue;
          const flags = st.declarationList.flags;
          const kw = flags & ts.NodeFlags.Const ? "const" : flags & ts.NodeFlags.Let ? "let" : "var";
          const path = inner.left.getText(sf);
          // `var f = module.exports = function f() {...}` (cluster-key-slot): re-reading `module.exports` would need the module
          // object as a value, so the NAMED function binds first and the export takes the binding. Only a named function
          // expression: it keeps its own name either way, where an anonymous one would be named by the binding.
          if (path === "module.exports" && ts.isFunctionExpression(inner.right) && inner.right.name !== undefined) {
            edits.push({
              start: st.getStart(sf),
              end: st.getEnd(),
              text: `${kw} ${d.name.text} = ${inner.right.getText(sf)}; ${path} = ${d.name.text};`,
            });
            continue;
          }
          edits.push({
            start: st.getStart(sf),
            end: st.getEnd(),
            text: `${path} = ${inner.right.getText(sf)}; ${kw} ${d.name.text} = ${path};`,
          });
        } else if (ts.isExpressionStatement(st) && isEq(st.expression) && isEq(st.expression.right)) {
          const outer = st.expression;
          const inner = outer.right as ts.BinaryExpression;
          if (!ts.isPropertyAccessExpression(inner.left) || !isPlainPropertyPath(inner.left)) continue;
          if (!isPlainPropertyPath(outer.left)) continue;
          const path = inner.left.getText(sf);
          // `exports = module.exports = X` is the whole-export replacement spelling the export recognizers read as ONE statement (program.ts
          // exportsRebindInnerOf); splitting it would hide it from them. The prefilter above is an optimization, so the answer must not depend on it.
          if (path === "module.exports" && ts.isIdentifier(outer.left) && outer.left.text === "exports") continue;
          // `a.b = c.d = null`: the literal is the value of the inner assignment, so it is written twice. Reading `c.d` back would
          // give it c.d's slot type, which a.b's slot (`function | undefined`) may not accept (ws's close threw on it).
          const lit = inner.right.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(inner.right) && inner.right.text === "undefined");
          edits.push({
            start: st.getStart(sf),
            end: st.getEnd(),
            text: `${path} = ${inner.right.getText(sf)}; ${outer.left.getText(sf)} = ${lit ? inner.right.getText(sf) : path};`,
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* AN OWN PROPERTY THAT SHADOWS A METHOD WITH ANOTHER METHOD OF THE SAME CLASS.
 * pg's Result picks its row parser per instance:
 *
 *     class Result {
 *       constructor(rowMode) { if (rowMode === 'array') this.parseRow = this._parseRowAsArray }
 *       _parseRowAsArray(rowData) { ... }
 *       parseRow(rowData) { ... }
 *     }
 *
 * The write defines an own `parseRow` on that instance, and every
 * `this.parseRow(row)` then runs the other method with the same receiver. The
 * class is closed over its own members, so the choice is a per-instance state:
 * a PRIVATE flag (invisible to keys, inspection and JSON, which the own
 * property is not, see the divergence note in SEMANTICS) records the write,
 * and the shadowed method forwards to its replacement while the flag is set.
 * Only `this.M = this.K` where M and K are both instance methods of this
 * class declared with plain identifier parameters, K taking no more than M,
 * is rewritten; any other right-hand side keeps the refusal. */
function methodShadowEdits(fileName: string, text: string): string | null {
  if (!/this\.[\w$]+\s*=\s*this\.[\w$]+\s*;?/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const plainParams = (m: ts.MethodDeclaration): string[] | null => {
    const out: string[] = [];
    for (const p of m.parameters) {
      if (!ts.isIdentifier(p.name) || p.dotDotDotToken !== undefined || p.initializer !== undefined) return null;
      out.push(p.name.text);
    }
    return out;
  };
  const visitClass = (cls: ts.ClassDeclaration | ts.ClassExpression): void => {
    const methods = new Map<string, ts.MethodDeclaration>();
    for (const m of cls.members) {
      if (
        ts.isMethodDeclaration(m) && m.body !== undefined && ts.isIdentifier(m.name) && m.asteriskToken === undefined &&
        !m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword || mod.kind === ts.SyntaxKind.AsyncKeyword)
      ) {
        methods.set(m.name.text, m);
      }
    }
    const shadowed = new Map<string, string>();
    const stmts: Array<{ st: ts.ExpressionStatement; m: string }> = [];
    // WHERE THE OWN PROPERTY SITS among the instance's own keys. Node lists own
    // keys in the order they were created, so `this.parseRow = ...` written
    // between `this.rowAsArray = ...` and `this._prebuilt... = ...` lists
    // `parseRow` between those two. The flag's name records the field assigned
    // just before the write (the last constructor assignment, for a write made
    // in a method), and the member tables and inspect read it back.
    const ctorOf = cls.members.find((c): c is ts.ConstructorDeclaration => ts.isConstructorDeclaration(c) && c.body !== undefined);
    const thisAssignTarget = (n: ts.Statement): string | null => {
      if (!ts.isExpressionStatement(n) || !ts.isBinaryExpression(n.expression)) return null;
      const { left, operatorToken } = n.expression;
      if (operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
      if (!ts.isPropertyAccessExpression(left) || left.expression.kind !== ts.SyntaxKind.ThisKeyword || !ts.isIdentifier(left.name)) return null;
      return left.name.text;
    };
    const afterOf = (st: ts.Statement): string => {
      const body = ctorOf?.body;
      if (body === undefined) return "";
      let from = body.statements.length;
      for (let i = 0; i < body.statements.length; i++) {
        const top = body.statements[i]!;
        if (st.getStart() >= top.getStart() && st.getEnd() <= top.getEnd()) {
          from = i;
          break;
        }
      }
      for (let i = from - 1; i >= 0; i--) {
        const t = thisAssignTarget(body.statements[i]!);
        if (t !== null) return t;
      }
      return "";
    };
    const flagNames = new Map<string, string>();
    const walk = (n: ts.Node): void => {
      if (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isClassLike(n)) return;
      if (ts.isExpressionStatement(n) && ts.isBinaryExpression(n.expression) && n.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const { left, right } = n.expression;
        if (
          ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(left.name) &&
          ts.isPropertyAccessExpression(right) && right.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(right.name)
        ) {
          const m = left.name.text;
          const k = right.name.text;
          const mm = methods.get(m);
          const km = methods.get(k);
          const mp = mm && plainParams(mm);
          const kp = km && plainParams(km);
          if (mm && km && m !== k && mp && kp && kp.length <= mp.length && (shadowed.get(m) ?? k) === k) {
            const after = afterOf(n);
            if (!/\$/.test(m + k + after)) {
              shadowed.set(m, k);
              stmts.push({ st: n, m });
              if (!flagNames.has(m)) flagNames.set(m, `#__sc_own$${m}$${k}$${after}`);
            }
          }
        }
      }
      ts.forEachChild(n, walk);
    };
    for (const m of methods.values()) walk(m.body!);
    for (const c of cls.members) if (ts.isConstructorDeclaration(c) && c.body !== undefined) walk(c.body);
    if (stmts.length === 0) return;
    // A replacement that is itself shadowed would chain; keep to the flat case.
    for (const k of shadowed.values()) if (shadowed.has(k)) return;
    const heritageEnd = cls.heritageClauses?.length ? cls.heritageClauses[cls.heritageClauses.length - 1]!.getEnd() : -1;
    const bodyOpen = text.indexOf("{", Math.max(heritageEnd, cls.name !== undefined ? cls.name.getEnd() : cls.getStart(sf)));
    const fields = [...shadowed.keys()].map((m) => `${flagNames.get(m)!} = false;`).join(" ");
    edits.push({ start: bodyOpen + 1, end: bodyOpen + 1, text: ` ${fields} ` });
    for (const { st, m } of stmts) edits.push({ start: st.getStart(sf), end: st.getEnd(), text: `this.${flagNames.get(m)!} = true;` });
    for (const [m, k] of shadowed) {
      const mm = methods.get(m)!;
      const args = plainParams(mm)!.slice(0, plainParams(methods.get(k)!)!.length).join(", ");
      const at = mm.body!.getStart(sf) + 1;
      edits.push({ start: at, end: at, text: ` if (this.${flagNames.get(m)!}) { return this.${k}(${args}); } ` });
    }
  };
  const visit = (n: ts.Node): void => {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) visitClass(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* AN OPEN RECORD: AN OBJECT LITERAL THAT IS THE TARGET OF DYNAMIC-KEY WRITES.
 * A literal is a record: its keys are the fields it was written with. A program
 * that builds a map out of one
 *
 *     var obj = {};
 *     obj[fieldNames[idx]] = field;                      // pgpass, helper.js
 *
 *     keys.reduce(function (parsed, property) {          // postgres-interval
 *       parsed[property] = value; return parsed;
 *     }, {})
 *
 * adds keys the literal never named, so the record has nowhere to put them. The
 * object is the checked-dynamic object, which the language already models (a
 * `/** @type {any} *\/` literal builds one), and the decision is made PER
 * BINDING by scanning that binding's writes: a literal bound by `name = {…}`
 * becomes dynamic when anything in the binding's scope writes (assigns,
 * compound-assigns, increments or deletes) `name[<expression>]` with a key that
 * is not a string or number literal; a literal passed as the initial value of
 * `.reduce(callback, {…})` becomes dynamic when the inline callback writes
 * `accumulator[<expression>]` the same way. Every other literal keeps its record
 * shape. The text handed to the checker spells the cast, so every downstream
 * type (the reduce result, the function that returns the accumulator) is
 * `any` from the checker's own answer, not patched afterwards. */
const OPEN_RECORD_PREFILTER = /\]\s*(?:=(?!=)|[-+*\/%|&^]=|\+\+|--|\|\|=|&&=|\?\?=|<<=|>>>?=)/;
const ASSIGN_OPS = new Set<number>([
  ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken, ts.SyntaxKind.BarEqualsToken, ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
]);

function dynamicKeyAccessOf(e: ts.Expression, name: string): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isElementAccessExpression(e) || !ts.isIdentifier(e.expression) || e.expression.text !== name) return false;
  const k = e.argumentExpression;
  return !(ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k) || ts.isNumericLiteral(k));
}

function writesDynamicKey(region: ts.Node, name: string): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isBinaryExpression(n) && ASSIGN_OPS.has(n.operatorToken.kind) && dynamicKeyAccessOf(n.left, name)) {
      found = true;
      return;
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) &&
      dynamicKeyAccessOf(n.operand, name)
    ) {
      found = true;
      return;
    }
    if (ts.isDeleteExpression(n) && dynamicKeyAccessOf(n.expression, name)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(region);
  return found;
}

/** `Error.captureStackTrace(name[, fn])` anywhere in `region`: V8 installs a
 * `stack` member on the plain object, one the literal never named, so the
 * binding is an open object (mysql2's `const holder = {}` stack holders).
 * Unlike a dynamic-key write this holds in a JSDoc-typed function too: the
 * capture happens on the object before it crosses into any typed slot, and
 * that crossing reads the member it carries. */
function capturesStackInto(region: ts.Node, name: string): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(n) && n.arguments.length >= 1 && ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "captureStackTrace" && ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === "Error" && ts.isIdentifier(n.arguments[0]!) &&
      (n.arguments[0] as ts.Identifier).text === name
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(region);
  return found;
}

/** The names `f` such that a class body indexes `this.f` with a key that is
 * not a string or number literal (read, write, delete, for-in is not an index
 * and does not count): `this._nodes[id] = {...}`, `this._nodes[id] || null`.
 * Such a field is a dictionary, whatever literal its constructor seeds it with. */
function classDictionaryFields(cls: ts.ClassLikeDeclaration): Set<string> {
  const names = new Set<string>();
  const thisField = (e: ts.Expression): string | null => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(e.name)
      ? e.name.text
      : null;
  };
  const walk = (n: ts.Node): void => {
    if (ts.isElementAccessExpression(n)) {
      const f = thisField(n.expression);
      const k = n.argumentExpression;
      if (f !== null && !(ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k) || ts.isNumericLiteral(k))) names.add(f);
    }
    ts.forEachChild(n, walk);
  };
  for (const m of cls.members) walk(m);
  return names;
}

/** `new Array(E)` as an arm of an open-record conditional (mysql2's binary row:
 * `rowsAsArray ? new Array(fields.length) : {}`). The checked-dynamic array has
 * no holes (`new Array(n)` there holds n undefined elements), so the arm is
 * admitted only when the holes cannot be observed: `E` is spelled as the
 * bound of a counting loop (`for (let i = 0; i < E; i++)`) in the same function
 * and every iteration writes `name[i] = ...`: the write is a plain statement of
 * the loop body, or sits in the then-branch of an `if` whose test is the
 * conditional's own test (the arm is only chosen when that test held), and the
 * loop has no `continue`/`break` that could skip it. */
function presizedArrayFilled(a: ts.Expression, test: ts.Expression, scope: ts.Node, name: string): boolean {
  if (!ts.isNewExpression(a) || !ts.isIdentifier(a.expression) || a.expression.text !== "Array") return false;
  if (a.arguments === undefined || a.arguments.length !== 1) return false;
  const lenText = a.arguments[0]!.getText();
  const testText = test.getText();
  let ok = false;
  const walk = (n: ts.Node): void => {
    if (ok) return;
    if (
      ts.isForStatement(n) && n.condition !== undefined && ts.isBinaryExpression(n.condition) &&
      n.condition.operatorToken.kind === ts.SyntaxKind.LessThanToken && ts.isIdentifier(n.condition.left) &&
      n.condition.right.getText() === lenText && n.initializer !== undefined && ts.isVariableDeclarationList(n.initializer) &&
      n.initializer.declarations.length === 1 && n.initializer.declarations[0]!.initializer !== undefined &&
      n.initializer.declarations[0]!.initializer!.getText() === "0" &&
      n.incrementor !== undefined && /^(?:\+\+\s*)?\w+(?:\s*\+\+)?$/.test(n.incrementor.getText()) &&
      fillsEveryIteration(n.statement, name, n.condition.left.text, testText)
    ) {
      ok = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(scope);
  return ok;
}

/** True when `region` (a loop body) writes `name[counter] = ...` on every path through it: see
 * presizedArrayFilled. The counter is not assigned elsewhere, and nothing skips the rest of the body. */
function fillsEveryIteration(region: ts.Node, name: string, counter: string, testText: string): boolean {
  let found = false;
  let spoiled = false;
  const guardedByTest = (w: ts.Node): boolean => {
    for (let p: ts.Node | undefined = w.parent; p !== undefined && p !== region.parent; p = p.parent) {
      if (ts.isParenthesizedExpression(p) || ts.isExpressionStatement(p) || ts.isBlock(p)) continue;
      if (ts.isIfStatement(p)) {
        let child: ts.Node = w;
        while (child.parent !== p) child = child.parent!;
        if (child === p.thenStatement && p.expression.getText() === testText) continue;
        return false;
      }
      if (p === region) return true;
      return false;
    }
    return true;
  };
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isContinueStatement(n) || ts.isBreakStatement(n)) spoiled = true;
    if (ts.isBinaryExpression(n) && ASSIGN_OPS.has(n.operatorToken.kind)) {
      const l = n.left;
      if (ts.isIdentifier(l) && l.text === counter) spoiled = true;
      if (
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(l) &&
        ts.isIdentifier(l.expression) && l.expression.text === name &&
        ts.isIdentifier(l.argumentExpression) && l.argumentExpression.text === counter &&
        ts.isExpressionStatement(n.parent) && guardedByTest(n.parent)
      ) found = true;
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && ts.isIdentifier(n.operand) && n.operand.text === counter
    ) spoiled = true;
    ts.forEachChild(n, walk);
  };
  walk(region);
  return found && !spoiled;
}

/** A text pre-test for dynamicKeyTableMembers: a `.name[` whose index is not a plain literal. Most files have none, so the walk is skipped. */
const TABLE_MEMBER_WRITE_PREFILTER = /\.[A-Za-z_$][\w$]*\s*\[(?!\s*["'`\d])/;

/** The member names `m` for which the file writes through a RUN-TIME key on `<expr>.m[key]` (`this._transformer.reply[name] =
 * func`, `registry.handlers[type]++`, `delete table.entries[id]`): the property `m` is used as a string-keyed table. The
 * receiver is not resolved (this runs before the checker), so the name alone decides; the sites below that use the set only
 * touch an EMPTY object literal bound to that very name. */
function dynamicKeyTableMembers(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const memberOf = (e: ts.Expression): string | null => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isElementAccessExpression(e) || !ts.isPropertyAccessExpression(e.expression) || !ts.isIdentifier(e.expression.name)) return null;
    const k = e.argumentExpression;
    if (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k) || ts.isNumericLiteral(k)) return null;
    return e.expression.name.text;
  };
  const walk = (n: ts.Node): void => {
    let m: string | null = null;
    if (ts.isBinaryExpression(n) && ASSIGN_OPS.has(n.operatorToken.kind)) m = memberOf(n.left);
    else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) m = memberOf(n.operand);
    else if (ts.isDeleteExpression(n)) m = memberOf(n.expression);
    if (m !== null) names.add(m);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return names;
}

function openRecordEdits(fileName: string, text: string): string | null {
  if (!text.includes("{}") && !/=\s*\{/.test(text)) return null;
  if (!OPEN_RECORD_PREFILTER.test(text) && !/\bcaptureStackTrace\s*\(/.test(text) && !/[\w$]\[[^\]\n"'`0-9][^\]\n"'`]*\]/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const marked = new Set<ts.Node>();
  const cast = (lit: ts.Expression): void => {
    if (marked.has(lit)) return;
    // Already typed by the author: `/** @type {...} */ ({...})`.
    const lead = text.slice(Math.max(0, lit.getFullStart() - 80), lit.getStart(sf));
    if (/@type\b/.test(lead)) return;
    marked.add(lit);
    edits.push({ start: lit.getStart(sf), end: lit.getStart(sf), text: "/** @type {any} */ (" });
    edits.push({ start: lit.getEnd(), end: lit.getEnd(), text: ")" });
  };
  const scopeOf = (n: ts.Node): ts.Node => {
    for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
      if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return p;
    }
    return sf;
  };
  // A function whose own JSDoc types it (`@returns`, `@param`, `@template`,
  // `@type`) is the author's claim about what flows through it: a record bound
  // in it can be returned or passed into a slot of the declared type, and a
  // dynamic object crossing into a typed record slot is COPIED (corpus 2470:
  // `mocked` written through a dynamic key, returned as `{ mocked: T }`, the
  // write was invisible to the caller). Such a function keeps its record shapes.
  const jsdocTypesFn = (fn: ts.Node): boolean => {
    let anchor: ts.Node = fn;
    if (ts.isVariableDeclaration(fn.parent) && ts.isVariableDeclarationList(fn.parent.parent) && fn.parent.parent.parent !== undefined) {
      anchor = fn.parent.parent.parent;
    }
    const st = anchor.getStart(sf);
    let i = st;
    while (i > 0 && /\s/.test(text[i - 1]!)) i--;
    if (text.slice(i - 2, i) !== "*/") return false;
    const open = text.lastIndexOf("/**", i - 2);
    return open >= 0 && /@(?:returns?|param|template|type)\b/.test(text.slice(open, i));
  };
  const inTypedFn = (n: ts.Node): boolean => {
    for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
      if (ts.isFunctionLike(p) && jsdocTypesFn(p)) return true;
    }
    return false;
  };
  const castClassFields = (cls: ts.ClassLikeDeclaration): void => {
    const dict = classDictionaryFields(cls);
    if (dict.size === 0) return;
    const isLit = (e: ts.Expression): e is ts.ObjectLiteralExpression => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return ts.isObjectLiteralExpression(e);
    };
    const walk = (n: ts.Node): void => {
      // `this.f = {...}` in any method (the constructor seeds, a reset method
      // re-seeds: one field, one representation).
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) && n.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(n.left.name) && dict.has(n.left.name.text) && isLit(n.right) && n.right === (n.right as ts.Expression)
      ) {
        let lit: ts.Expression = n.right;
        while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
        cast(lit);
      }
      // class-field syntax: `f = {};`
      if (
        ts.isPropertyDeclaration(n) && ts.isIdentifier(n.name) && dict.has(n.name.text) && n.initializer !== undefined && isLit(n.initializer)
      ) {
        let lit: ts.Expression = n.initializer;
        while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
        cast(lit);
      }
      ts.forEachChild(n, walk);
    };
    for (const m of cls.members) walk(m);
  };
  /* A module-scope DISPATCH TABLE: `const makeSelector = { RR() {...}, ORDER() {...} }`
   * read as `makeSelector[name]()` / `makeSelector[name]` with a run-time key.
   * A one-shape record cannot answer a run-time key, and the cast the function-local
   * rule writes around the initializer does not make a module-scope binding a
   * checked-dynamic global (that takes the annotation on the declaration), so the
   * single-declarator statement is annotated instead. Only tables with a function-valued
   * member: a plain data dictionary at module scope already lowers. */
  const dispatchTables = (): void => {
    const indexed = new Set<string>();
    const scan = (n: ts.Node): void => {
      if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression)) {
        const k = n.argumentExpression;
        if (!(ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k) || ts.isNumericLiteral(k))) indexed.add(n.expression.text);
      }
      ts.forEachChild(n, scan);
    };
    scan(sf);
    if (indexed.size === 0) return;
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) continue;
      const d = stmt.declarationList.declarations[0]!;
      if (!ts.isIdentifier(d.name) || !indexed.has(d.name.text) || d.initializer === undefined || d.type !== undefined) continue;
      let init: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (!ts.isObjectLiteralExpression(init)) continue;
      const hasFn = init.properties.some(
        (pr) => ts.isMethodDeclaration(pr) ||
          (ts.isPropertyAssignment(pr) && (ts.isFunctionExpression(pr.initializer) || ts.isArrowFunction(pr.initializer))),
      );
      if (!hasFn) continue;
      // Already typed by its own JSDoc (@type): the author's claim stands. A
      // description-only block does not type anything: the annotation goes
      // BETWEEN it and the statement, where it is the one TypeScript reads.
      let i = stmt.getStart(sf);
      while (i > 0 && /\s/.test(text[i - 1]!)) i--;
      if (text.slice(i - 2, i) === "*/") {
        const open = text.lastIndexOf("/**", i - 2);
        if (open >= 0 && /@type\b/.test(text.slice(open, i))) continue;
      }
      edits.push({ start: stmt.getStart(sf), end: stmt.getStart(sf), text: "/** @type {any} */ " });
    }
  };
  dispatchTables();
  const tableMembers = TABLE_MEMBER_WRITE_PREFILTER.test(text) ? dynamicKeyTableMembers(sf) : new Set<string>();
  const isEmptyLit = (e: ts.Expression): e is ts.ObjectLiteralExpression => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isObjectLiteralExpression(e) && e.properties.length === 0;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) castClassFields(n);
    // A property bound to an EMPTY object literal and written through a run-time key somewhere in the file is a string-keyed
    // table (ioredis' `Command._transformer = { argument: {}, reply: {} }` filled by `this._transformer.reply[name] = func`):
    // a one-shape record cannot take a key it never named, so the empty literal is the checked-dynamic object. The member
    // name decides (`X.m = {}`, or `{ m: {} }`), only an empty literal is touched, and the binding rules above keep covering
    // plain variables.
    if (tableMembers.size > 0) {
      if (
        ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isExpressionStatement(n.parent) &&
        ts.isPropertyAccessExpression(n.left) && ts.isIdentifier(n.left.name) && tableMembers.has(n.left.name.text) &&
        n.left.expression.kind !== ts.SyntaxKind.ThisKeyword && isEmptyLit(n.right) && !inTypedFn(n)
      ) {
        let lit: ts.Expression = n.right;
        while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
        cast(lit);
      }
      // `C.t = {}` after the class reaches this pass already rewritten to `static t = {}` (staticExpandoEdits).
      if (
        ts.isPropertyDeclaration(n) && ts.isIdentifier(n.name) && tableMembers.has(n.name.text) && n.initializer !== undefined &&
        isEmptyLit(n.initializer) && ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Static && !inTypedFn(n)
      ) {
        let lit: ts.Expression = n.initializer;
        while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
        cast(lit);
      }
      if (
        ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && tableMembers.has(n.name.text) && isEmptyLit(n.initializer) &&
        ts.isObjectLiteralExpression(n.parent) && !inTypedFn(n)
      ) {
        let lit: ts.Expression = n.initializer;
        while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
        cast(lit);
      }
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) {
      let init: ts.Expression = n.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      // Module-scope bindings are not cast: the module-global dictionary idiom
      // (`var table = {}` written by functions) already lowers, and a cast
      // would replace that storage with a dynamic slot the global path
      // does not take writes through.
      const scope = scopeOf(n);
      if (ts.isObjectLiteralExpression(init) && n.initializer === init && ((!ts.isSourceFile(scope) && writesDynamicKey(scope, n.name.text) && !inTypedFn(n)) || capturesStackInto(scope, n.name.text))) cast(init);
      // `const row = asArray ? [] : {}` written through dynamic keys (and
      // pushed to): the two arms are one open object, so the whole
      // conditional is the cast (mysql2's static text parser).
      else if (
        ts.isConditionalExpression(init) && n.initializer === init && !ts.isSourceFile(scope) &&
        [init.whenTrue, init.whenFalse].every((a) => {
          while (ts.isParenthesizedExpression(a)) a = a.expression;
          return (
            ts.isObjectLiteralExpression(a) ||
            (ts.isArrayLiteralExpression(a) && a.elements.length === 0) ||
            presizedArrayFilled(a, init.condition, scope, (n.name as ts.Identifier).text)
          );
        }) &&
        [init.whenTrue, init.whenFalse].some((a) => {
          while (ts.isParenthesizedExpression(a)) a = a.expression;
          return ts.isObjectLiteralExpression(a);
        }) &&
        writesDynamicKey(scope, n.name.text) && !inTypedFn(n)
      ) cast(init);
    }
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      (n.expression.name.text === "reduce" || n.expression.name.text === "reduceRight") && n.arguments.length === 2
    ) {
      const cb = n.arguments[0]!;
      const seed = n.arguments[1]!;
      if (
        (ts.isFunctionExpression(cb) || ts.isArrowFunction(cb)) && ts.isObjectLiteralExpression(seed) &&
        cb.parameters.length > 0 && ts.isIdentifier(cb.parameters[0]!.name) && cb.body !== undefined &&
        writesDynamicKey(cb.body, (cb.parameters[0]!.name as ts.Identifier).text) && !inTypedFn(n)
      ) {
        cast(seed);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* A JSDOC OBJECT-TYPED PARAMETER THE BODY TESTS FOR ABSENCE ACCEPTS ABSENCE.
 * `@param {{ stack?: string }} holder` over a body that opens with
 * `holder && holder.stack` is the author saying "an object, or nothing":
 * JavaScript never checks the annotation, and a caller that passes
 * `undefined` (mysql2 hands every query callback a holder that is undefined
 * when tracing is off) must reach the test. A record slot cannot hold
 * undefined or null (the call threw `expected object at $, got undefined`
 * before the body ran), so the annotation the checker sees is widened with
 * `| null | undefined` on exactly the parameters whose own body guards them:
 * a truthiness test, `&&` / `||` / `??` with the parameter on the left, `!p`,
 * a nullish comparison, or `p?.`. Only inline object types are widened (the
 * annotation is rewritten, so what the checker believes IS the widened
 * type); a parameter the body never guards keeps its record. */
function jsdocGuardedUse(body: ts.Node, name: string): boolean {
  let found = false;
  const isNullish = (e: ts.Expression): boolean =>
    e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined") ||
    (ts.isVoidExpression(e) && ts.isNumericLiteral(e.expression));
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === name) {
      const p = n.parent;
      if (ts.isBinaryExpression(p)) {
        const k = p.operatorToken.kind;
        if (
          (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) &&
          p.left === n
        ) found = true;
        else if (
          (k === ts.SyntaxKind.EqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsToken ||
            k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
          isNullish(p.left === n ? p.right : p.left)
        ) found = true;
      } else if (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) found = true;
      else if (ts.isConditionalExpression(p) && p.condition === n) found = true;
      else if ((ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === n) found = true;
      else if (ts.isPropertyAccessExpression(p) && p.expression === n && p.questionDotToken !== undefined) found = true;
      else if (ts.isElementAccessExpression(p) && p.expression === n && p.questionDotToken !== undefined) found = true;
      if (found) return;
    }
    ts.forEachChild(n, walk);
  };
  walk(body);
  return found;
}

function jsdocNullableParamEdits(fileName: string, text: string): string | null {
  if (!/@param\s*\{\s*\{/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const visit = (n: ts.Node): void => {
    if (
      (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)) &&
      n.body !== undefined && n.parameters.length > 0
    ) {
      let anchor: ts.Node = n;
      if (ts.isVariableDeclaration(n.parent) && ts.isVariableDeclarationList(n.parent.parent) && n.parent.parent.parent !== undefined) {
        anchor = n.parent.parent.parent;
      }
      let i = anchor.getStart(sf);
      while (i > 0 && /\s/.test(text[i - 1]!)) i--;
      if (text.slice(i - 2, i) === "*/") {
        const open = text.lastIndexOf("/**", i - 2);
        if (open >= 0) {
          const comment = text.slice(open, i);
          const tag = /@param\s*\{/g;
          for (let m = tag.exec(comment); m !== null; m = tag.exec(comment)) {
            const typeStart = m.index + m[0].length;
            let depth = 1;
            let j = typeStart;
            for (; j < comment.length && depth > 0; j++) {
              if (comment[j] === "{") depth++;
              else if (comment[j] === "}") depth--;
            }
            if (depth !== 0) continue;
            const closeAt = j - 1;
            const typeText = comment.slice(typeStart, closeAt);
            const rest = /^\s*([A-Za-z_$][\w$]*)/.exec(comment.slice(j));
            if (rest === null || !typeText.trim().startsWith("{") || /\b(?:null|undefined)\b/.test(typeText)) continue;
            const param = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === rest[1] && p.initializer === undefined && p.dotDotDotToken === undefined);
            if (param === undefined || param.questionToken !== undefined) continue;
            if (!jsdocGuardedUse(n.body, rest[1]!)) continue;
            edits.push({ start: open + closeAt, end: open + closeAt, text: " | null | undefined" });
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* A DEFERRED `let` THAT IS ASSIGNED ONE `new` BEFORE ITS CLOSURES READ IT.
 *
 *     let handshakeCommand;
 *     if (!this.config.isServer) {
 *       handshakeCommand = new Commands.ClientHandshake(flags);
 *       handshakeCommand.on('end', () => { ... handshakeCommand.handshake ... });
 *     }
 *
 * tsc types a declaration without an initializer as `any` once a closure reads it, though every
 * read happens after the one assignment. When the binding has exactly ONE write, that write is
 * `v = new Callee(...)` as a statement of a block, and every other reference sits in a later
 * statement of that same block (so each executes, or is created, after the assignment), the
 * binding holds an instance of that class wherever it is read, and the declaration is annotated
 * `/** @type {InstanceType<typeof Callee>} *\/` on the same line. Any other write, a read before
 * or outside the assigning block, or a callee that is not a plain name chain leaves it alone. */
const LET_NEW_PREFILTER = /\blet\s+[A-Za-z_$][\w$]*\s*;/;

function deferredNewLetEdits(fileName: string, text: string): string | null {
  if (!LET_NEW_PREFILTER.test(text) || !/\bnew\b/.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const chain = (e: ts.Expression): string | null => {
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
      const l = chain(e.expression);
      return l === null ? null : `${l}.${e.name.text}`;
    }
    return null;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableStatement(n) && (n.declarationList.flags & ts.NodeFlags.Let) !== 0 && n.declarationList.declarations.length === 1) {
      const d = n.declarationList.declarations[0]!;
      if (ts.isIdentifier(d.name) && d.initializer === undefined && d.type === undefined && (ts.isBlock(n.parent) || ts.isSourceFile(n.parent))) {
        const name = (d.name as ts.Identifier).text;
        const scope = n.parent as ts.Block | ts.SourceFile;
        // a JSDoc comment already on the statement means the author typed it
        const lead = text.slice(Math.max(0, n.getFullStart()), n.getStart(sf));
        if (!/\/\*\*/.test(lead)) {
          let writes = 0;
          let callee: string | null = null;
          let assignStmt: ts.Statement | null = null;
          let ok = true;
          const refs: ts.Identifier[] = [];
          const walk = (x: ts.Node): void => {
            if (!ok) return;
            if (ts.isIdentifier(x) && x.text === name && x !== d.name) {
              const p = x.parent;
              // a property name or shorthand with the same spelling is not a reference
              if ((ts.isPropertyAccessExpression(p) && p.name === x) || (ts.isPropertyAssignment(p) && p.name === x) || (ts.isMethodDeclaration(p) && p.name === x)) return;
              if (ts.isShorthandPropertyAssignment(p) || ts.isBindingElement(p)) { ok = false; return; }
              if (ts.isBinaryExpression(p) && p.left === x && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
                writes++;
                const stmt = p.parent;
                if (
                  p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isNewExpression(p.right) && ts.isExpressionStatement(stmt) &&
                  ts.isBlock(stmt.parent) && stmt.expression === p
                ) {
                  callee = chain(p.right.expression);
                  assignStmt = stmt;
                } else ok = false;
                return;
              }
              if (
                (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
                (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
              ) { ok = false; return; }
              if (ts.isForInStatement(p) || ts.isForOfStatement(p)) { if (p.initializer === x) ok = false; }
              refs.push(x);
              return;
            }
            ts.forEachChild(x, walk);
          };
          for (const st of scope.statements) if (st !== n) walk(st);
          if (ok && writes === 1 && callee !== null && assignStmt !== null && !/^this\b/.test(callee)) {
            const block = (assignStmt as ts.Statement).parent as ts.Block;
            const after = (assignStmt as ts.Statement).end;
            const inBlock = (r: ts.Node): boolean => {
              for (let c: ts.Node | undefined = r; c !== undefined; c = c.parent) if (c === block) return true;
              return false;
            };
            if (refs.length > 0 && refs.every((r) => r.getStart(sf) >= after && inBlock(r))) {
              edits.push({ start: n.getStart(sf), end: n.getStart(sf), text: `/** @type {InstanceType<typeof ${callee}>} */ ` });
            }
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* THE ARGUMENTS PACK READ THROUGH AN ARRAY METHOD. `[].slice.call(arguments)` and
 * `Array.prototype.slice.call(arguments, 1)` are the ES5 spelling of "the arguments as an
 * array": the method of an empty array literal (or of Array.prototype) applied to the
 * arguments object. The lowered receiver of `.call` is the BOUND literal, so the call used to
 * slice the empty array and answer []. Over the identifier `arguments` the answer is that of
 * the spread `[...arguments]`, which is a fresh array of the same elements (the arguments
 * object is never written through these five methods, none of which takes a callback that could
 * observe the copy), so
 *
 *     [].slice.call(arguments, 1)   ->   [...arguments].slice(1)
 *
 * Only `slice`, `indexOf`, `lastIndexOf`, `join` and `includes` over the bare identifier
 * `arguments` are rewritten; every other `.call` on an array method keeps its spelling (and its
 * own diagnostic in the lowering). Line breaks inside the rewritten span are kept. */
const ARGS_PACK_PREFILTER = /\.\s*(?:slice|indexOf|lastIndexOf|join|includes)\s*\.\s*call\s*\(\s*arguments\b/;
const ARGS_PACK_METHODS: ReadonlySet<string> = new Set(["slice", "indexOf", "lastIndexOf", "join", "includes"]);

function argumentsPackEdits(fileName: string, text: string): string | null {
  if (!ARGS_PACK_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "call" &&
      n.questionDotToken === undefined && n.arguments.length >= 1 && ts.isIdentifier(n.arguments[0]!) &&
      (n.arguments[0] as ts.Identifier).text === "arguments" && !n.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const method = n.expression.expression;
      if (ts.isPropertyAccessExpression(method) && ARGS_PACK_METHODS.has(method.name.text) && method.questionDotToken === undefined) {
        const holder = method.expression;
        const isEmptyLiteral = ts.isArrayLiteralExpression(holder) && holder.elements.length === 0;
        const isArrayProto =
          ts.isPropertyAccessExpression(holder) && holder.name.text === "prototype" && ts.isIdentifier(holder.expression) &&
          holder.expression.text === "Array";
        if (isEmptyLiteral || isArrayProto) {
          const first = n.arguments[0]!;
          const spanStart = holder.getStart(sf);
          const removed = text.slice(spanStart, first.getEnd());
          const newlines = (removed.match(/\n/g) ?? []).length;
          edits.push({ start: spanStart, end: first.getEnd(), text: `[...arguments].${method.name.text}(` + "\n".repeat(newlines) });
          if (n.arguments.length > 1) {
            const second = n.arguments[1]!;
            const gap = text.slice(first.getEnd(), second.getStart(sf));
            edits.push({ start: first.getEnd(), end: second.getStart(sf), text: "\n".repeat((gap.match(/\n/g) ?? []).length) });
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    if (ed.start < at) continue;
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

const MODULE_TABLE_PREFILTER = /module\.exports\s*=\s*\{/;

/* MODULE TABLE METHODS. A top-level `module.exports = { m() {...} }` entry
 * spelled as a method (`m() {}`, `async m() {}`, `'q-name'() {}`) is the same
 * export as `m: function () {...}`: the method's body and parameters are those
 * of a function expression. The lowering models the `name: value`
 * table entry and refuses the method spelling (SC1090), so the spelling is
 * rewritten here, in place, with no newline moved. Generator methods, methods
 * whose body names `this` or `super`, and computed names keep their refusal.
 * Known difference, kept visible: a method is not constructible in Node and
 * has no `prototype`; the function expression is. Purely syntactic. */
function moduleTableMethodEdits(fileName: string, text: string): string | null {
  if (!MODULE_TABLE_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  // `this` and `super` in the body keep the refusal: a function stored in a
  // module table is called without its receiver (`t.m()` reads `this` as
  // undefined), so the rewrite would trade a loud refusal for a silent one.
  const hasSuper = (n: ts.Node): boolean => {
    let found = false;
    const walk = (x: ts.Node): void => {
      if (found) return;
      if (x.kind === ts.SyntaxKind.SuperKeyword || x.kind === ts.SyntaxKind.ThisKeyword) { found = true; return; }
      ts.forEachChild(x, walk);
    };
    walk(n);
    return found;
  };
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const bin = stmt.expression;
    if (!ts.isBinaryExpression(bin) || bin.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    const lhs = bin.left;
    if (!ts.isPropertyAccessExpression(lhs) || !ts.isIdentifier(lhs.expression) || lhs.expression.text !== "module" ||
        lhs.name.text !== "exports") continue;
    let rhs: ts.Expression = bin.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    if (!ts.isObjectLiteralExpression(rhs)) continue;
    for (const p of rhs.properties) {
      if (!ts.isMethodDeclaration(p) || p.asteriskToken !== undefined) continue;
      if (!(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || p.body === undefined) continue;
      if (hasSuper(p.body)) continue;
      const nameText = p.name.getText(sf);
      const asyncPrefix = p.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
      edits.push({ start: p.getStart(sf), end: p.name.getEnd(), text: `${nameText}: ${asyncPrefix}function` });
    }
  }
  if (edits.length === 0) return null;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + text.slice(at);
}

const DEFINE_GETTER_PREFILTER = /\b__defineGetter__\s*\(/;

/* EXPORTS GETTERS. `exports.__defineGetter__(name, get)` (and the
 * `module.exports` spelling) at a module's top level defines an enumerable,
 * configurable accessor whose getter runs on every read, exactly
 * `Object.defineProperty(exports, name, { enumerable: true, configurable: true,
 * get })`. The spelling is rewritten to that call, in place, with no newline
 * moved; the defineProperty export is then lowered as an accessor
 * (cjsExportsGetterDefineOf). Only top-level statements are rewritten, and
 * only with a string-literal name and exactly two arguments. */
function defineGetterEdits(fileName: string, text: string): string | null {
  if (!DEFINE_GETTER_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const nl = (s: string): string => "\n".repeat((s.match(/\n/g) ?? []).length);
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
    const call = stmt.expression;
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "__defineGetter__" || callee.questionDotToken) continue;
    const recv = callee.expression;
    const isExports = ts.isIdentifier(recv) && recv.text === "exports";
    const isModuleExports = ts.isPropertyAccessExpression(recv) && ts.isIdentifier(recv.expression) &&
      recv.expression.text === "module" && recv.name.text === "exports";
    if (!isExports && !isModuleExports) continue;
    if (call.arguments.length !== 2) continue;
    const [name, getter] = call.arguments as unknown as [ts.Expression, ts.Expression];
    if (!ts.isStringLiteral(name)) continue;
    const recvText = recv.getText(sf);
    const head = text.slice(call.getStart(sf), name.getStart(sf));
    const gap = text.slice(name.getEnd(), getter.getStart(sf));
    const tail = text.slice(getter.getEnd(), call.getEnd());
    edits.push({ start: call.getStart(sf), end: name.getStart(sf), text: `Object.defineProperty(${recvText}, ` + nl(head) });
    edits.push({ start: name.getEnd(), end: getter.getStart(sf), text: `, { enumerable: true, configurable: true, get: ` + nl(gap) });
    edits.push({ start: getter.getEnd(), end: call.getEnd(), text: ` })` + nl(tail) });
  }
  if (edits.length === 0) return null;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + text.slice(at);
}

/* THE NULL-PROTOTYPE DICTIONARY LITERAL. `{ __proto__: null }` is not an
 * object with an own `__proto__` member: it SETS the prototype, and builds the
 * same object as `Object.create(null)` (no prototype, no own keys, `"toString"
 * in o` false). The record and dyn-object literal lowerings read the member as
 * an ordinary own key (a record `{ __proto__ }`, listed by Object.keys and
 * inspect, with Object.prototype members still reachable), so a dictionary
 * built this way and filled through dynamic keys (iconv-lite's
 * `module.exports.encodings = { __proto__: null }` merged by
 * `target[key] = module[key]`) threw `expected null | undefined` at the first
 * write. `Object.create(null)` has an exact lowering, so the literal whose
 * ONLY member is `__proto__: null` is spelled that way. A literal with other
 * members, a computed or shorthand `__proto__`, or a file that binds the name
 * `Object` itself is left as written. */
const NULL_PROTO_LITERAL = /__proto__['"]?\s*:\s*null/;

function nullProtoLiteralEdits(fileName: string, text: string): string | null {
  if (!NULL_PROTO_LITERAL.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  let shadowed = false;
  const visit = (n: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) &&
      n.name !== undefined && ts.isIdentifier(n.name) && n.name.text === "Object"
    ) shadowed = true;
    if (ts.isObjectLiteralExpression(n) && n.properties.length === 1) {
      const p = n.properties[0]!;
      if (
        ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.NullKeyword &&
        ((ts.isIdentifier(p.name) && p.name.text === "__proto__") || (ts.isStringLiteral(p.name) && p.name.text === "__proto__"))
      ) {
        edits.push({ start: n.getStart(sf), end: n.getEnd(), text: "Object.create(null)" });
        return;
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (edits.length === 0 || shadowed) return null;
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* A `let x;` / `var x;` (no initializer, no annotation, no JSDoc) that a NESTED FUNCTION assigns and the declaring scope reads afterwards.
 *
 * tsc types such a declaration with its flow type: at `return x` after `f()` (which assigns x in a closure) the type is `undefined`,
 * because closure assignments are invisible to flow analysis. The function's inferred return type is then `undefined`, the returned value is
 * dropped and the call answers undefined where Node answers what the closure stored (measured: lab/p3/lo2.cjs, a silent wrong answer).
 * The declaration is rewritten to `let x = /** @type {any} *\/ (undefined);` - the same runtime value, a declared type `any` that no
 * assignment narrows - so every later read is the checked-dynamic value the closure wrote. Only declarations a closure assigns are touched,
 * so every other `let x;` keeps its flow type.
 *
 * Purely syntactic (typescript5 island): "assigned in a nested function" is decided by name within the declaring block, skipping nested
 * functions that declare the same name themselves. */
const CLOSURE_LET_PREFILTER = /\b(?:let|var)\s+[A-Za-z_$][\w$]*\s*(?:[;,]|=\s*(?:undefined|null|void\b))/;

function declaresName(fn: ts.Node, name: string): boolean {
  let found = false;
  const walk = (x: ts.Node): void => {
    if (found) return;
    if (ts.isParameter(x) && ts.isIdentifier(x.name) && x.name.text === name) { found = true; return; }
    if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.name.text === name) { found = true; return; }
    if ((ts.isFunctionDeclaration(x) || ts.isClassDeclaration(x)) && x.name !== undefined && x.name.text === name) { found = true; return; }
    ts.forEachChild(x, walk);
  };
  ts.forEachChild(fn, walk);
  return found;
}

function closureAssignedLetEdits(fileName: string, text: string): string | null {
  if (!CLOSURE_LET_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  const isAssign = (b: ts.BinaryExpression): boolean =>
    b.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && b.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  const visit = (n: ts.Node): void => {
    if (ts.isVariableStatement(n)) {
      const list = n.declarationList;
      const kindOk = (list.flags & ts.NodeFlags.Const) === 0;
      const lead = text.slice(Math.max(0, n.getFullStart()), n.getStart(sf));
      if (kindOk && !/\/\*\*/.test(lead)) {
        // the scope the declaration lives in: the nearest enclosing block, source file or function body
        let scope: ts.Node = n.parent;
        if ((list.flags & ts.NodeFlags.Let) === 0) {
          while (scope.parent !== undefined && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
        }
        // Module-level declarations are the module-global machinery's (lower-modules collects them by their declared shape): only a
        // declaration inside a function body is rewritten.
        let fnScope: ts.Node | undefined = n.parent;
        while (fnScope !== undefined && !ts.isFunctionLike(fnScope) && !ts.isSourceFile(fnScope)) fnScope = fnScope.parent;
        if (fnScope === undefined || ts.isSourceFile(fnScope)) { ts.forEachChild(n, visit); return; }
        for (const d of list.declarations) {
          if (!ts.isIdentifier(d.name) || d.type !== undefined) continue;
          // no initializer, or one that only repeats the unit the flow type already believes (undefined, void 0, null)
          const init = d.initializer;
          const unitInit =
            init !== undefined &&
            ((ts.isIdentifier(init) && init.text === "undefined") || init.kind === ts.SyntaxKind.NullKeyword ||
              (ts.isVoidExpression(init) && ts.isNumericLiteral(init.expression)));
          if (init !== undefined && !unitInit) continue;
          const name = d.name.text;
          let assignedInClosure = false;
          const walk = (x: ts.Node, depth: number): void => {
            if (assignedInClosure) return;
            if (depth > 0 && ts.isFunctionLike(x) && declaresName(x, name)) return;
            const deeper = ts.isFunctionLike(x) && x !== scope ? depth + 1 : depth;
            if (deeper > 0) {
              if (ts.isBinaryExpression(x) && isAssign(x) && ts.isIdentifier(x.left) && x.left.text === name) { assignedInClosure = true; return; }
              if ((ts.isPrefixUnaryExpression(x) || ts.isPostfixUnaryExpression(x)) &&
                  (x.operator === ts.SyntaxKind.PlusPlusToken || x.operator === ts.SyntaxKind.MinusMinusToken) &&
                  ts.isIdentifier(x.operand) && x.operand.text === name) { assignedInClosure = true; return; }
            }
            ts.forEachChild(x, (c) => walk(c, deeper));
          };
          ts.forEachChild(scope, (c) => walk(c, 0));
          if (assignedInClosure) {
            if (init === undefined) edits.push({ start: d.name.getEnd(), end: d.name.getEnd(), text: " = /** @type {any} */ (undefined)" });
            else edits.push({ start: init.getStart(sf), end: init.getEnd(), text: "/** @type {any} */ (" + text.slice(init.getStart(sf), init.getEnd()) + ")" });
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const ed of edits) {
    out += text.slice(at, ed.start) + ed.text;
    at = ed.end;
  }
  return out + text.slice(at);
}

/* A JSDOC OBJECT PARAMETER DESCRIBED PROPERTY BY PROPERTY IS AN OPEN OBJECT.
 *
 *     @param {Object} [options]
 *     @param {Number} [options.timeout]
 *
 * The checker turns the dotted tags into a closed record type, and a value of
 * that slot keeps exactly those fields. JavaScript never checks a comment: the
 * caller passes any object, the body spreads it, adds keys and re-assigns a
 * listed one to another type. The dotted tags are blanked (same length, same
 * lines), so the parent's own `{Object}` stands, which is `any` in a JS file.
 *
 * A `{Function}` PARAMETER CLAIM IS NOT A SIGNATURE. A function that crosses a
 * `Function`-typed slot is wrapped, and the wrapper is not the value the
 * caller passed: `listener === handler` answers false. It becomes `*` too. */
const DOTTED_PARAM_PREFILTER = /@param\s*\{(?:[^\n]*\bFunction\b[^\n]*\}|[^\n]*\}\s*\[?[A-Za-z_$][\w$]*(?:\[\])?\.)/;

function jsdocDottedParamEdits(fileName: string, text: string): string | null {
  if (!DOTTED_PARAM_PREFILTER.test(text)) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ranges: [number, number, string?][] = [];
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const n = stack.pop()!;
    for (const doc of (n as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? []) {
      for (const tag of doc.tags ?? []) {
        if (!ts.isJSDocParameterTag(tag)) continue;
        // The parser nests the dotted tags under the parent, as a type literal inside the parent's type expression.
        const type = tag.typeExpression === undefined ? undefined : (tag.typeExpression as { type?: ts.Node }).type;
        if (type !== undefined && ts.isJSDocTypeLiteral(type)) {
          for (const prop of type.jsDocPropertyTags ?? []) ranges.push([prop.pos, prop.end]);
          // And the parent's `Object` becomes `*` (any): under strict checking `{Object}` is the global Object type, whose spread contributes nothing.
          const open = text.indexOf("{", tag.tagName.end);
          const word = open >= 0 && open < tag.name.pos ? /^\s*(?:Object|object)(?![\w$.<])/.exec(text.slice(open + 1, open + 40)) : null;
          if (word !== null) ranges.push([open + 1, open + 1 + word[0].length, "*"]);
        } else if (ts.isQualifiedName(tag.name)) ranges.push([tag.pos, tag.end]);
        else if (type !== undefined) {
          const written = text.slice(type.pos, type.end);
          if (/\bFunction\b/.test(written)) ranges.push([type.pos, type.end, written.trimEnd().endsWith("=") ? "*=" : "*"]);
        }
      }
    }
    ts.forEachChild(n, (c) => {
      stack.push(c);
    });
  }
  if (ranges.length === 0) return null;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  for (const [start, end, head = ""] of ranges) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    const close = text.indexOf("*/", from); // the last tag may reach the comment's own end
    const to = close >= 0 && close < end ? close : end;
    out += text.slice(at, from) + head + text.slice(from + head.length, to).replace(/[^\r\n]/g, " ");
    at = to;
  }
  return out + text.slice(at);
}

export function jsDesugar(fileName: string, text: string): string | null {
  if (!/\.(?:c?js)$/.test(fileName) || fileName.endsWith(".d.ts")) return null;
  {
    const dotted = jsdocDottedParamEdits(fileName, text);
    if (dotted !== null) return jsDesugar(fileName, dotted) ?? dotted;
  }
  {
    const unwrapped = umdUnwrap(fileName, text);
    if (unwrapped !== null) return jsDesugar(fileName, unwrapped) ?? unwrapped;
  }
  {
    const getters = defineGetterEdits(fileName, text);
    if (getters !== null) return jsDesugar(fileName, getters) ?? getters;
  }
  {
    const tableMethods = moduleTableMethodEdits(fileName, text);
    if (tableMethods !== null) return jsDesugar(fileName, tableMethods) ?? tableMethods;
  }
  {
    const staged = functionCtorEdits(fileName, text);
    if (staged !== null) return jsDesugar(fileName, staged) ?? staged;
  }
  {
    const shadow = methodShadowEdits(fileName, text);
    if (shadow !== null) return jsDesugar(fileName, shadow) ?? shadow;
  }
  {
    const primSub = primSubclassEdits(fileName, text);
    if (primSub !== null) return jsDesugar(fileName, primSub) ?? primSub;
  }
  {
    const nullProto = nullProtoLiteralEdits(fileName, text);
    if (nullProto !== null) return jsDesugar(fileName, nullProto) ?? nullProto;
  }
  {
    const open = openRecordEdits(fileName, text);
    if (open !== null) return jsDesugar(fileName, open) ?? open;
  }
  {
    const argsPack = argumentsPackEdits(fileName, text);
    if (argsPack !== null) return jsDesugar(fileName, argsPack) ?? argsPack;
  }
  {
    const closureLet = closureAssignedLetEdits(fileName, text);
    if (closureLet !== null) return jsDesugar(fileName, closureLet) ?? closureLet;
  }
  {
    const deferredNew = deferredNewLetEdits(fileName, text);
    if (deferredNew !== null) return jsDesugar(fileName, deferredNew) ?? deferredNew;
  }
  {
    const nullable = jsdocNullableParamEdits(fileName, text);
    if (nullable !== null) return jsDesugar(fileName, nullable) ?? nullable;
  }
  {
    const enums = tsEnumEdits(fileName, text);
    if (enums !== null) return jsDesugar(fileName, enums) ?? enums;
  }
  {
    const tsCjs = tsCjsEdits(fileName, text);
    if (tsCjs !== null) return jsDesugar(fileName, tsCjs) ?? tsCjs;
  }
  {
    const priv = privateMemberEdits(fileName, text);
    if (priv !== null) return jsDesugar(fileName, priv) ?? priv;
  }
  {
    const undef = undefinedFieldEdits(fileName, text);
    if (undef !== null) return jsDesugar(fileName, undef) ?? undef;
  }
  {
    const helpers = tsHelperVarEdits(fileName, text);
    if (helpers !== null) return jsDesugar(fileName, helpers) ?? helpers;
  }
  {
    const awaiter = tsAwaiterEdits(fileName, text);
    if (awaiter !== null) return jsDesugar(fileName, awaiter) ?? awaiter;
  }
  {
    const versioned = versionProbeEdits(fileName, text);
    if (versioned !== null) return jsDesugar(fileName, versioned) ?? versioned;
  }
  {
    const probes = envProbeBranchEdits(fileName, text);
    if (probes !== null) return jsDesugar(fileName, probes) ?? probes;
  }
  {
    const safeLoad = safeBuiltinLoadEdits(fileName, text);
    if (safeLoad !== null) return jsDesugar(fileName, safeLoad) ?? safeLoad;
  }
  {
    const ownProbe = hasOwnProbeEdits(fileName, text);
    if (ownProbe !== null) return jsDesugar(fileName, ownProbe) ?? ownProbe;
  }
  // AFTER the tsc prologue rules above: `exports.a = exports.b = void 0;` is the
  // compiler's own chained prologue, which tsCjsEdits answers; splitting it here
  // first made a re-export module's slots read before they were written.
  {
    const chained = chainedPropertyAssignEdits(fileName, text);
    if (chained !== null) return jsDesugar(fileName, chained) ?? chained;
  }
  {
    const expando = staticExpandoEdits(fileName, text);
    if (expando !== null) return jsDesugar(fileName, expando) ?? expando;
  }
  {
    const inlined = inlineRequireEdits(fileName, text);
    if (inlined !== null) return jsDesugar(fileName, inlined) ?? inlined;
  }
  if (/\bprocess\.getBuiltinModule\(/.test(text)) {
    const out = text.replace(GET_BUILTIN_MODULE, "require($1$2$1)");
    if (out !== text) return jsDesugar(fileName, out) ?? out;
  }
  if (/require\(\s*['"](?:node:)?process['"]\s*\)/.test(text)) {
    const out = text.replace(PROCESS_MODULE_DECL, "$1;").replace(PROCESS_MODULE_USE, "process");
    return jsDesugar(fileName, out) ?? out;
  }
  if (SPECIES_SPELLING.test(text)) {
    SPECIES_SPELLING.lastIndex = 0;
    const out = text.replace(SPECIES_SPELLING, `Buffer${SPECIES_MARKER}`);
    return jsDesugar(fileName, out) ?? out;
  }
  SPECIES_SPELLING.lastIndex = 0;
  if (!NESTED_REQUIRE_PREFILTER.test(text)) return null;
  if (!/\{[^{}]*:\s*\{/.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const decls = stmt.declarationList.declarations;
    if (decls.length !== 1) continue;
    const d = decls[0]!;
    if (!ts.isObjectBindingPattern(d.name) || d.initializer === undefined) continue;
    let init: ts.Expression = d.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (
      !ts.isCallExpression(init) ||
      !ts.isIdentifier(init.expression) ||
      init.expression.text !== "require" ||
      init.arguments.length !== 1 ||
      !ts.isStringLiteral(init.arguments[0]!)
    ) {
      continue;
    }
    if (!hasNested(d.name) || !isPlainPattern(d.name)) continue;
    const flags = stmt.declarationList.flags;
    const kw = (flags & ts.NodeFlags.Const) !== 0 ? "const" : (flags & ts.NodeFlags.Let) !== 0 ? "let" : "var";
    const extras: string[] = [];
    const outer = flatten(d.name, sf, kw, extras);
    const original = stmt.getText(sf);
    const newlines = (original.match(/\n/g) ?? []).length;
    const head = `${kw} ${outer} = ${init.getText(sf)};`;
    edits.push({
      start: stmt.getStart(sf),
      end: stmt.getEnd(),
      text: `${head} ${extras.join(" ")}${"\n".repeat(newlines)}`,
    });
  }
  if (edits.length === 0) return null;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + text.slice(at);
}
