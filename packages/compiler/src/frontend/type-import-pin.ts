/* THE TYPE IMPORT PIN. A package compiled from its own verified JavaScript publishes its types beside it, in a
 * declaration tree TypeScript would read for the installed package. Resolving the import to the JavaScript (which is what
 * gets compiled) loses every interface and type alias a consumer names (`import { SocksClient, SocksProxy } from
 * "socks"`), and the consumer's values typed by them have no shape. The names a consumer uses ONLY as types are therefore
 * imported, on the second load, from the package's own declaration entry; every value keeps coming from the JavaScript,
 * so nothing at run time reads the declarations. A value a declaration names wrongly crosses the same checked conversion
 * any dynamic value does. Holds for the app's own imports as much as a package's: both name the same package types. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "./ts7/adapter.js";
import { provenanceActive, provenancePackageOfFile } from "./provenance-registry.js";
import { declarationEntryOf } from "./resolve.js";
import type { RetypePin } from "./retype-pin.js";

export function computeTypeImportPins(program: ts.Program): Map<string, RetypePin[]> {
  const pins = new Map<string, RetypePin[]>();
  if (!provenanceActive()) return pins;
  let checker: ts.TypeChecker | null = null;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !/\.[cm]?tsx?$/.test(sf.fileName)) continue;
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const clause = stmt.importClause;
      const named = clause?.namedBindings;
      if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword || named === undefined || !ts.isNamedImports(named)) continue;
      checker ??= program.getTypeChecker();
      const module = checker.getSymbolAtLocation(stmt.moduleSpecifier);
      const target = module === undefined ? undefined : checker.declarationsOf(module).find(ts.isSourceFile);
      if (target === undefined || !/\.[cm]?js$/.test(target.fileName)) continue;
      const moved = named.elements.filter((e) => !exportedBy(checker!, e) && usedOnlyAsType(sf, e.name.text));
      if (moved.length === 0) continue;
      const declarations = declarationsFor(target.fileName, stmt.moduleSpecifier.text);
      if (declarations === null) continue;
      const spelled = (e: ts.ImportSpecifier): string => (e.propertyName === undefined ? e.name.text : `${e.propertyName.text} as ${e.name.text}`);
      const kept = named.elements.filter((e) => !moved.includes(e)).map(spelled);
      const head = clause.name === undefined ? "" : `${clause.name.text}, `;
      const text = sf.text.slice(stmt.getStart(), stmt.end);
      // The line count stays: every position after the import keeps its line.
      const replacement =
        `import ${head}{ ${kept.join(", ")} } from ${JSON.stringify(stmt.moduleSpecifier.text)}; ` +
        `import type { ${moved.map(spelled).join(", ")} } from ${JSON.stringify(declarations)};${"\n".repeat(text.split("\n").length - 1)}`;
      const list = pins.get(sf.fileName) ?? [];
      list.push({ start: stmt.getStart(), end: stmt.end, text, why: `types of '${stmt.moduleSpecifier.text}'`, replacement });
      pins.set(sf.fileName, list);
    }
  }
  return pins;
}

/** Whether the JavaScript module exports the imported name. */
function exportedBy(checker: ts.TypeChecker, specifier: ts.ImportSpecifier): boolean {
  const symbol = checker.getSymbolAtLocation(specifier.name);
  if (symbol === undefined) return false;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return checker.declarationsOf(target).length > 0;
}

/** The import spelling of the declaration file the package publishes for `specifier`, inside the tree `file` is compiled
 * from; null when it publishes none. */
function declarationsFor(file: string, specifier: string): string | null {
  const owner = provenancePackageOfFile(file);
  if (owner === null) return null;
  const manifest = join(owner.dir, "package.json");
  if (!existsSync(manifest)) return null;
  const subpath = `.${specifier.slice(owner.name.length)}`;
  const entry = declarationEntryOf(JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>, subpath);
  if (entry === null) return null;
  const path = join(owner.dir, entry).split("\\").join("/").replace(/\/$/, "");
  // As TypeScript reads `types`: the file, the .d.ts beside a .js entry, the name without its extension, a directory.
  for (const file of [path, path.replace(/\.js$/, ".d.ts"), `${path}.d.ts`, `${path}/index.d.ts`]) {
    if (/\.d\.[cm]?ts$/.test(file) && existsSync(file)) return file.replace(/\.d\.[cm]?ts$/, "");
  }
  return null;
}

/** Whether every use of the imported name `name` in `sf` is a type position. */
function usedOnlyAsType(sf: ts.SourceFile, name: string): boolean {
  let typed = false;
  let valued = false;
  const visit = (node: ts.Node): void => {
    if (valued || ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && node.text === name) {
      let at: ts.Node = node;
      while (ts.isQualifiedName(at.parent) && at.parent.left === at) at = at.parent;
      const parent = at.parent;
      if (ts.isTypeReferenceNode(parent) && parent.typeName === at) typed = true;
      else if (!((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === at)) valued = true;
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return typed && !valued;
}
