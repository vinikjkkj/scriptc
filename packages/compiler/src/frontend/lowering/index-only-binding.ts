import * as ts from "../ts7/adapter.js";

function isUndefinedLiteral(node: ts.Node): boolean {
  return (ts.isIdentifier(node) && node.text === "undefined") || ts.isVoidExpression(node);
}

/** True when `init` initializes a function-local binding whose every mention reads or writes an element, touches `.length`, or refills it
 * with undefined as a statement. Such an array never escapes and is never asked whether a slot exists (`in`, forEach, keys, inspect), so a
 * slot holding undefined and a hole cannot be told apart in it. Any other mention, a same-named one included, answers false. */
export function initializesIndexOnlyLocal(init: ts.Expression): boolean {
  const decl = init.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer !== init || !ts.isIdentifier(decl.name)) return false;
  const name = decl.name.text;
  let scope: ts.Node | undefined = decl.parent;
  while (scope !== undefined && !ts.isFunctionLike(scope)) scope = scope.parent;
  if (scope === undefined) return false;

  const allowed = (id: ts.Identifier): boolean => {
    const parent = id.parent;
    if (id === decl.name) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) return true; // `other.name`: a property, not this binding
    const use = parent.parent;
    if (ts.isElementAccessExpression(parent) && parent.expression === id) {
      // `x[i]()` hands the array to the callee as `this`.
      return !(ts.isCallExpression(use) && use.expression === parent) && !ts.isTaggedTemplateExpression(use);
    }
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== id) return false;
    if (parent.name.text === "length") return true;
    // fill returns the array, so its value must be dropped.
    return parent.name.text === "fill" && ts.isCallExpression(use) && use.expression === parent && ts.isExpressionStatement(use.parent)
      && use.arguments.length > 0 && isUndefinedLiteral(use.arguments[0]!);
  };
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node.text === name && !allowed(node)) return true; // forEachChild stops here
    return ts.forEachChild(node, visit) === true;
  };
  return !visit(scope);
}
