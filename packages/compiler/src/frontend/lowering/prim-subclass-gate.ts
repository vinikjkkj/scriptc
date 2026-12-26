/* Program-level gate for primitive-wrapper subclasses (prim-subclass-desugar.ts). */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";

const memo = new WeakMap<object, boolean>();

/** Does any source file of the program carry the primitive-subclass rewrite's reserved call (`__scrSuperString(` and its Number /
 * Boolean siblings, authored only by the desugar)? Decided once per program from the files' text. Every lowering that must answer
 * differently only when such a wrapper can exist asks this, so a program without one lowers exactly as before. */
export function programHasPrimSubclass(L: Lowerer): boolean {
  let r = memo.get(L.program);
  if (r === undefined) {
    r = false;
    for (const sf of L.program.getSourceFiles()) {
      if (!sf.isDeclarationFile && sf.text.includes("__scrSuper")) { r = true; break; }
    }
    memo.set(L.program, r);
  }
  return r;
}

const protoAssignMemo = new WeakMap<object, boolean>();

/** Does any non-declaration source file of the program give a `.prototype` a value that is not shown to be a plain object?
 * Shown plain: an object literal, an `Object.create(...)` call, `new F()` of a function declaration, or another `X.prototype`.
 * Any other assigned value (an array, a function, a Map, a variable of unknown kind, ...), a defineProperty-style call naming
 * "prototype", or an element-access write of "prototype" makes the answer true, so `Object.setPrototypeOf(F.prototype, ..)` is
 * refused at compile time: `F.prototype` might hold something that cannot keep a link. Decided once per program (files that never
 * spell `prototype` are skipped from their text). */
export function programAssignsNonPlainPrototype(L: Lowerer): boolean {
  let r = protoAssignMemo.get(L.program);
  if (r !== undefined) return r;
  r = false;
  const plainValue = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isObjectLiteralExpression(e)) return true;
    if (ts.isPropertyAccessExpression(e) && e.name.text === "prototype") return true;
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "create" &&
        ts.isIdentifier(e.expression.expression) && e.expression.expression.text === "Object") return true;
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression)) {
      const s = L.checker.getSymbolAtLocation(e.expression);
      const ds = s ? L.checker.declarationsOf(s) : [];
      return ds.length === 1 && ts.isFunctionDeclaration(ds[0]!);
    }
    return false;
  };
  const isProtoKey = (n: ts.Expression): boolean =>
    (ts.isPropertyAccessExpression(n) && n.name.text === "prototype") ||
    (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && n.argumentExpression.text === "prototype");
  outer: for (const sf of L.program.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.text.includes("prototype")) continue;
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (ts.isBinaryExpression(node) && isProtoKey(node.left) &&
          (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
           node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken)) {
        if (!plainValue(node.right)) { r = true; break outer; }
      } else if (ts.isCallExpression(node) && node.arguments.some((a) => ts.isStringLiteral(a) && a.text === "prototype")) {
        r = true; break outer; // Object.defineProperty(F, "prototype", ..), Reflect.set(F, "prototype", ..)
      }
      ts.forEachChild(node, (c) => { stack.push(c); });
    }
  }
  protoAssignMemo.set(L.program, r);
  return r;
}

const blobMemo = new WeakMap<object, boolean>();

/** Can any value of the program be a `Blob` or a `File`? Asked by a union that cannot collapse to the checked-dynamic
 * representation and would keep `Blob` as an inert arm: that is sound only while nothing can make one, so every way of making one
 * answers true, over all non-declaration files (compiled-in packages included), type positions, `instanceof` and `typeof`
 * operands excepted:
 *   - `Blob`, `File`, `FormData` (its get() answers a File), `openAsBlob`, `resolveObjectURL` named as a value, unless the name is
 *     the program's own declaration;
 *   - a member `Blob`, `File`, `openAsBlob`, `resolveObjectURL` of the standard library or of an untyped value (`globalThis.Blob`,
 *     `require("buffer").File`, `b.Blob` of a namespace import, `x["Blob"]`);
 *   - the same names taken out by an import specifier or a destructuring pattern;
 *   - `.blob` / `.formData` of the standard library (Response, Request), or called on an untyped value;
 *   - `blob` imported from `node:stream/consumers`.
 * A clone, a stream or a message can only carry a Blob that one of these made: the native WebSocket refuses a binary frame under
 * binaryType "blob". Decided once per program. */
export function programConstructsBlob(L: Lowerer): boolean {
  let r = blobMemo.get(L.program);
  if (r !== undefined) return r;
  r = false;
  const makers = new Set(["Blob", "File", "FormData", "openAsBlob", "resolveObjectURL"]);
  const readers = new Set(["blob", "formData"]);
  const symbolAt = (n: ts.Node): ts.Symbol | undefined => {
    let s = L.checker.getSymbolAtLocation(n);
    if (s !== undefined && (s.flags & ts.SymbolFlags.Alias) !== 0) s = L.checker.getAliasedSymbol(s);
    return s;
  };
  const declaredBy = (s: ts.Symbol, test: (sf: ts.SourceFile) => boolean): boolean =>
    L.checker.declarationsOf(s).some((d) => test(d.getSourceFile()));
  const makes = (node: ts.Node): boolean => {
    const p = node.parent;
    if (ts.isImportSpecifier(node)) {
      const from = (node.parent.parent.parent as ts.ImportDeclaration).moduleSpecifier;
      const name = (node.propertyName ?? node.name) as ts.Identifier;
      return makers.has(name.text) || (name.text === "blob" && ts.isStringLiteral(from) && from.text.endsWith("stream/consumers"));
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      return name !== undefined && ts.isIdentifier(name) && makers.has(name.text);
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
      return makers.has(node.argumentExpression.text);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (!makers.has(name) && !readers.has(name)) return false;
      const s = symbolAt(node.name);
      if (s === undefined) return makers.has(name) || (ts.isCallExpression(p) && p.expression === node);
      return declaredBy(s, (sf) => L.isStdlibFile(sf));
    }
    if (ts.isIdentifier(node) && makers.has(node.text)) {
      // A name that declares or labels something is not a use of the value; the cases above cover the ones that are.
      if ((p as { name?: ts.Node }).name === node && !ts.isShorthandPropertyAssignment(p)) return false;
      if (ts.isBindingElement(p) || ts.isImportSpecifier(p)) return false;
      const s = symbolAt(node);
      return s === undefined || declaredBy(s, (sf) => L.isStdlibFile(sf) || sf.isDeclarationFile);
    }
    return false;
  };
  outer: for (const sf of L.program.getSourceFiles()) {
    if (sf.isDeclarationFile || !/Blob|File|FormData|blob|formData|resolveObjectURL/.test(sf.text)) continue;
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const node = stack.pop()!;
      // A type position holds no value.
      if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeOfExpression(node)) continue;
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
        stack.push(node.left);
        continue;
      }
      if (makes(node)) { r = true; break outer; }
      ts.forEachChild(node, (c) => { stack.push(c); });
    }
  }
  blobMemo.set(L.program, r);
  return r;
}
