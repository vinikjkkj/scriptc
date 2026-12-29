// Array reads whose index is not proven and whose value flows into a slot typed T with no test (type-checked, not textual).
import { createRequire } from "node:module";
import { join, relative } from "node:path";
const tree = process.argv[2];
const require = createRequire(join(tree, "package.json"));
const ts = require("typescript");
const cfg = ts.getParsedCommandLineOfConfigFile(join(tree, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} });
const PKG = /^packages\/(store-[a-z]+|media-utils)\/src\//;
const names = ts.sys.readDirectory(join(tree, "packages"), [".ts"], ["**/node_modules"], ["*/src/**/*"]).filter((f) => PKG.test(relative(tree, f).split("\\").join("/")));
const program = ts.createProgram(names, { ...cfg.options, rootDir: tree, noEmit: true });
const checker = program.getTypeChecker();
const CONSUMES = new Set(["String", "Number", "Boolean", "parseInt", "parseFloat"]);
const up = (n) => {
  while (n.parent && (ts.isParenthesizedExpression(n.parent) || ts.isNonNullExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isSatisfiesExpression(n.parent))) n = n.parent;
  return n;
};
const admits = (t) => t && (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown) || (t.isUnion() && t.types.some((x) => x.flags & ts.TypeFlags.Undefined)));
// null when the consumer handles undefined itself; otherwise the slot kind the value goes into
function slotOf(node) {
  const p = up(node);
  const par = p.parent;
  if (!par) return null;
  if ((ts.isCallExpression(par) || ts.isNewExpression(par)) && par.arguments?.includes(p)) {
    const c = par.expression.getText();
    if (CONSUMES.has(c) || c.startsWith("console.")) return null;
    const ct = checker.getContextualType(p);
    return admits(ct) ? null : `argument of ${c.slice(0, 40)}`;
  }
  if (ts.isReturnStatement(par) || (ts.isArrowFunction(par) && par.body === p)) return admits(checker.getContextualType(p)) ? null : "return";
  if (ts.isPropertyAssignment(par) && par.initializer === p) return admits(checker.getContextualType(p)) ? null : `object field ${par.name.getText()}`;
  if (ts.isShorthandPropertyAssignment(par)) return `object field ${par.name.getText()}`;
  if (ts.isArrayLiteralExpression(par)) return "array literal element";
  if (ts.isBinaryExpression(par) && par.operatorToken.kind === ts.SyntaxKind.EqualsToken && par.right === p) return admits(checker.getTypeAtLocation(par.left)) ? null : `store into ${par.left.getText().slice(0, 40)}`;
  if (ts.isPropertyAccessExpression(par) && par.expression === p) return par.questionDotToken ? null : null; // Node throws here too
  return null;
}
const fnOf = (n) => { while (n.parent && !ts.isFunctionLike(n)) n = n.parent; return n; };
// uses of a binding, in its function, that pass it on before any test of it
function flows(name) {
  const sym = checker.getSymbolAtLocation(name);
  const uses = [];
  const visit = (n) => {
    if (ts.isIdentifier(n) && n !== name && (checker.getSymbolAtLocation(n) === sym || (ts.isShorthandPropertyAssignment(n.parent) && checker.getShorthandAssignmentValueSymbol(n.parent) === sym))) uses.push(n);
    ts.forEachChild(n, visit);
  };
  visit(fnOf(name));
  const text = name.getText();
  const body = fnOf(name).getText();
  const tested = new RegExp(`(!\\s*${text}\\b)|(\\b${text}\\s*(===|!==|==|!=|\\?\\?|\\|\\||&&|\\?[^.:]))|(if\\s*\\(\\s*${text}\\b)|(typeof\\s+${text}\\b)`).test(body);
  const out = [];
  for (const u of uses) {
    const s = slotOf(u);
    if (s) out.push(s);
  }
  return { out, tested };
}
const rows = [];
// bounded: an enclosing `for (..; i < B; ..)` whose B is this array's length, or a const initialised from it
function bounded(node) {
  if (!ts.isElementAccessExpression(node) || !ts.isIdentifier(node.argumentExpression)) return false;
  const i = node.argumentExpression.text;
  const arr = node.expression.getText();
  for (let n = node; n.parent; n = n.parent) {
    const c = ts.isForStatement(n) ? n.condition : ts.isWhileStatement(n) ? n.expression : null;
    if (!c || !ts.isBinaryExpression(c) || c.operatorToken.kind !== ts.SyntaxKind.LessThanToken || c.left.getText() !== i) continue;
    if (c.right.getText() === `${arr}.length`) return true;
    const sym = ts.isIdentifier(c.right) ? checker.getSymbolAtLocation(c.right) : null;
    const d = sym?.valueDeclaration;
    if (d && ts.isVariableDeclaration(d) && d.initializer?.getText() === `${arr}.length`) return true;
  }
  return false;
}
for (const sf of program.getSourceFiles()) {
  const file = relative(tree, sf.fileName).split("\\").join("/");
  if (!PKG.test(file) || /__tests__|\.test\.ts$|\.d\.ts$/.test(file)) continue;
  const add = (node, how, slot, note) => rows.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}\t${how}\t${slot}\t${note}`);
  const lengthNote = (node, arrText) => (bounded(node) ? "bounded-by-its-loop" : new RegExp(`${arrText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.length`).test(fnOf(node).getText()) ? "length-read-in-function" : "no-length-test");
  const visit = (n) => {
    if (ts.isCallExpression(n) && n.expression.getText() === "Number.parseInt" && n.arguments.length === 1) rows.push(`${file}\tNumber.parseInt-with-one-argument`);
    if (ts.isElementAccessExpression(n)) {
      const at = checker.getTypeAtLocation(n.expression);
      const w = up(n).parent;
      const written = w && ts.isBinaryExpression(w) && w.left === up(n);
      if (checker.isArrayType(at) && !written && !admits(checker.getTypeAtLocation(n))) {
        const note = lengthNote(n, n.expression.getText());
        const elem = checker.typeToString(checker.getTypeAtLocation(n)).slice(0, 30);
        const par = up(n).parent;
        if (par && ts.isVariableDeclaration(par) && ts.isIdentifier(par.name)) {
          const f = flows(par.name);
          if (f.out.length && !f.tested) add(n, `${n.getText().slice(0, 40)} : ${elem} -> const ${par.name.text}`, [...new Set(f.out)].join("; "), note);
        } else {
          const s = slotOf(n);
          if (s) add(n, `${n.getText().slice(0, 40)} : ${elem}`, s, note);
        }
      }
    }
    if (ts.isArrayBindingPattern(n)) {
      const holder = n.parent;
      const src = ts.isVariableDeclaration(holder) && holder.initializer ? holder.initializer : null;
      const t = src ? checker.getTypeAtLocation(src) : checker.getTypeAtLocation(holder);
      if (checker.isArrayType(t)) {
        for (const el of n.elements) {
          if (ts.isOmittedExpression(el) || el.initializer || el.dotDotDotToken || !ts.isIdentifier(el.name)) continue;
          const f = flows(el.name);
          if (f.out.length && !f.tested) add(el, `[${el.name.text}] of ${(src ?? holder).getText().slice(0, 50).replace(/\s+/g, " ")}`, [...new Set(f.out)].join("; "), src ? lengthNote(el, src.getText()) : "parameter/loop");
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
const per = {};
for (const f of names) { const k = relative(tree, f).split("\\").join("/").split("/")[1]; per[k] = (per[k] ?? 0) + 1; }
console.log(`SOURCES ${names.length} ${JSON.stringify(per)} ROWS ${rows.length} unresolved=${ts.getPreEmitDiagnostics(program).filter((d) => d.code === 2307).length}`);
for (const r of rows) console.log("CENSUS\t" + r);
// positive control: the line that aborts today is consumed by Number(), so it must NOT be listed, and a planted pass-on must be
