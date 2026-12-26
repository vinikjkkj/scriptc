/* Namespace lowering (`namespace N { ... }` / legacy `module N { ... }`).
 *
 * A namespace is a STATIC shape: its members are compile-time-known
 * declarations, so the lowering flattens each instantiated namespace body
 * into the enclosing file's parts — functions and classes hoist into the
 * ordinary collection lists under NAMESPACE-QUALIFIED names, and every
 * other statement (member variables, side-effecting statements, nested
 * blocks' statements) stays in the file's init body AT ITS SOURCE
 * POSITION, so declaration-time side effects run exactly when Node runs
 * them. Qualified references (`N.x`, `A.B.f()`, `new N.C()`) resolve
 * through the checker's member symbols to the same registries bare
 * identifiers use; the namespace OBJECT itself has no runtime value and
 * every first-class use of it fences by name.
 *
 * Zero-runtime namespaces stay zero-runtime: ambient declarations
 * (`declare namespace`/`declare module`, `declare global`, string-named
 * modules) and non-instantiated bodies (only interfaces/type aliases/
 * import= aliases inside) lower to NOTHING — reads of ambient namespace
 * members compile to Node's exact catchable ReferenceError at the access
 * (the namespace object never exists at runtime, same stance as ambient
 * `declare const` reads).
 *
 * Honesty guards (Node evaluates namespace bodies in source order, and a
 * namespace member does not exist before its declaration statement ran):
 * - a qualified reference in INIT-EXECUTING position (top level, not
 *   inside a function body) textually above the member's declaration
 *   fences — Node would observe an uninitialized binding where the static
 *   resolution would read the final one;
 * - `import x = N.y` aliases are pure plumbing for IMMUTABLE targets
 *   (namespaces, functions, classes, consts); a mutable (`let`) target
 *   would need snapshot-at-alias semantics and fences;
 * - alias segments in init-position reference chains carry the same
 *   source-order guards (the alias captures its target at the alias
 *   statement).
 * References from FUNCTION BODIES take the module-globals stance the rest
 * of the compiler already takes (a body running before the declaring
 * statement is not modeled — same as top-level const reads through early
 * calls). */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { boundIdentifiersOf } from "./lowerer.js";
import type { FileParts } from "./lower-modules.js";
import { cjsHiddenAccessorExport, cjsInsertionOrderOf, isCjsJsFile, isNodeEsmFile, locOf, requireSpecOf, resolveImport } from "../program.js";
import { nsObjectValueOf } from "./lower-island.js";
import { nearestPackageTypeOf, nearestPkgJsonPath } from "../resolve.js";
import { BOOL, F64, IrExpr, IrStmt, IrType, STRING } from "../../ir/nodes.js";
import { normalize as nativePath } from "node:path";
import { ambientBufferProven } from "../buffer-refinement.js";
import { canonicalBuiltinModule } from "../shared.js";

/** True when this module declaration produces NO runtime construct at all:
 * ambient (`declare namespace/module`, `declare global`, string-named
 * modules — .d.ts surface or user-file declares) or a non-instantiated
 * body (only type-world statements inside). */
export function nsZeroRuntime(decl: ts.ModuleDeclaration): boolean {
  if (isAmbientModuleDecl(decl)) return true;
  if (!ts.isIdentifier(decl.name)) return true; // string-named: ambient by grammar
  return nsTypeOnlyBody(decl);
}

/** Ambient module declaration: carries `declare` itself, sits in an
 * ambient ancestor, or is the `declare global` augmentation. */
export function isAmbientModuleDecl(decl: ts.ModuleDeclaration): boolean {
  if (decl.flags & ts.NodeFlags.Ambient) return true;
  for (let p: ts.Node | undefined = decl; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isModuleDeclaration(p)) {
      if (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Ambient) return true;
      if (ts.isStringLiteral(p.name)) return true;
      if (ts.isIdentifier(p.name) && p.name.text === "global") return true;
    }
  }
  return false;
}

/** Non-instantiated body: only interfaces, type aliases, and recursively
 * non-instantiated namespaces. Such a namespace is pure type world — no
 * emit of Node's transform materializes it. import= aliases COUNT as
 * instantiating (tsc's isInstantiatedModule rule, and Node's transform
 * emits their `var x = ...` unconditionally). */
function nsTypeOnlyBody(decl: ts.ModuleDeclaration): boolean {
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined) return true;
  if (!ts.isModuleBlock(body)) return true;
  return body.statements.every(
    (s) =>
      ts.isInterfaceDeclaration(s) ||
      ts.isTypeAliasDeclaration(s) ||
      (ts.isModuleDeclaration(s) && nsTypeOnlyBody(s)),
  );
}

/** A namespace SYMBOL's runtime state: "instantiated" when any merged
 * declaration's block flattened (the object exists once a block ran;
 * merged ambient declarations don't subtract), "typeOnly"/"ambient" when
 * none did. Null for non-namespace symbols. */
export function nsSymbolRuntimeKind(L: Lowerer, sym: ts.Symbol): "instantiated" | "typeOnly" | "ambient" | null {
  if (!(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) return null;
  let sawTypeOnly = false;
  let sawNamespace = false;
  for (const d of L.checker.declarationsOf(sym)) {
    if (!ts.isModuleDeclaration(d)) continue;
    sawNamespace = true;
    let body = d.body;
    while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
    const kind = body !== undefined ? L.nsBlocks.get(body) : undefined;
    if (kind === "flattened") return "instantiated";
    if (kind === "typeOnly") sawTypeOnly = true;
  }
  if (!sawNamespace) return null;
  return sawTypeOnly ? "typeOnly" : "ambient";
}

/** splitFiles' namespace hook: classify one top-level (or nested)
 * ModuleDeclaration and either skip it (zero runtime — its blocks register
 * as "typeOnly" so import= alias members still resolve statically) or
 * FLATTEN its body into the file's parts: functions/classes hoist into the
 * collection lists, everything else joins the init body in source order.
 * Nested namespaces recurse; dotted declarations (`namespace A.B.C`)
 * descend to the innermost block. */
export function collectNamespaceStmt(L: Lowerer, decl: ts.ModuleDeclaration, fp: FileParts): void {
  if (nsZeroRuntime(decl)) {
    if (!isAmbientModuleDecl(decl)) registerTypeOnlyBlocks(L, decl);
    return;
  }
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined || !ts.isModuleBlock(body)) return; // bodyless non-ambient: tsc-rejected
  L.nsBlocks.set(body, "flattened");
  for (const s of body.statements) {
    if (ts.isFunctionDeclaration(s)) fp.fnDecls.push(s);
    else if (ts.isClassDeclaration(s)) fp.classDecls.push(s);
    else if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue;
    else if (ts.isModuleDeclaration(s)) collectNamespaceStmt(L, s, fp);
    // Everything else — member variables, side-effecting statements,
    // import= aliases (lowerStmt handles them), enums (their own fence) —
    // runs in the init body at its source position.
    else fp.topStmts.push(s);
  }
}

function registerTypeOnlyBlocks(L: Lowerer, decl: ts.ModuleDeclaration): void {
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined || !ts.isModuleBlock(body)) return;
  L.nsBlocks.set(body, "typeOnly");
  for (const s of body.statements) {
    if (ts.isModuleDeclaration(s)) registerTypeOnlyBlocks(L, s);
  }
}

/** The namespace-path prefix of a declaration's emitted name ("A%B." for
 * an exported member of namespace A.B; "" at real top level). Segments
 * join with '%' — a character no user identifier can contain, so a
 * namespaced name can never collide with a plain top-level one after
 * mangling. NON-exported members (and non-exported nested namespace
 * segments) append the declaring block's source position: they are
 * block-local bindings — two blocks of the same namespace may each declare
 * one under the same spelling, and the position keeps their storage
 * distinct (resolution is by symbol; names only need uniqueness and
 * determinism). `modifierDecl` carries the declaration whose modifiers
 * decide exportedness (the first declarator of a variable statement). */
export function nsPathPrefix(node: ts.Node, modifierDecl?: ts.Node): string {
  const parent = node.parent;
  if (parent === undefined || !ts.isModuleBlock(parent)) return "";
  const flagsHost = modifierDecl ?? node;
  const exported =
    (ts.getCombinedModifierFlags(flagsHost as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  const segs: string[] = [];
  for (let p: ts.Node | undefined = parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isModuleDeclaration(p) && ts.isIdentifier(p.name)) {
      // A nested namespace STATEMENT without `export` is block-local;
      // dotted continuations (parent is a ModuleDeclaration) and top-level
      // declarations merge by name and take the plain segment.
      const nested = p.parent !== undefined && ts.isModuleBlock(p.parent);
      const nonExported =
        nested && (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Export) === 0;
      segs.unshift(p.name.text + (nonExported ? `%${p.getStart()}` : ""));
    }
  }
  return `${segs.join("%")}${exported ? "" : `%${parent.getStart()}`}.`;
}

/** The registered namespace-block kind a symbol's declaration sits in
 * ("flattened" — a lowered value namespace; "typeOnly" — a skipped
 * non-instantiated one, whose only value members are import= aliases), or
 * null. The walk stops at class/function boundaries: a static member of a
 * class INSIDE a namespace is the class's business, not the namespace's. */
export function nsBlockKindOfSymbol(L: Lowerer, sym: ts.Symbol): "flattened" | "typeOnly" | null {
  for (const d of L.checker.declarationsOf(sym)) {
    // TYPE declarations don't make a member a namespace VALUE: a class
    // static `C.B` whose name also carries `namespace C { export
    // interface B }` is the static's business — value references consult
    // value declarations only. AMBIENT member declarations inside a real
    // block (`export declare const x` — nothing defines the property, so
    // Node reads undefined off the live object) stay unclaimed too: the
    // receiver-path fences own them, never a wrong static read.
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue;
    if (ts.getCombinedModifierFlags(d as ts.Declaration) & ts.ModifierFlags.Ambient) continue;
    let blocked = false;
    for (let p: ts.Node | undefined = d.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
      const kind = L.nsBlocks.get(p);
      if (kind !== undefined) {
        if (!blocked) return kind;
        break;
      }
      if (
        ts.isClassDeclaration(p) || ts.isClassExpression(p) || ts.isFunctionLike(p) ||
        ts.isInterfaceDeclaration(p) || ts.isObjectLiteralExpression(p) || ts.isEnumDeclaration(p)
      ) {
        blocked = true; // the member belongs to that construct, not the namespace
      }
    }
  }
  return null;
}

/** The program SOURCE FILE a module-namespace expression denotes: the
 * receiver is an identifier (an `import * as ns` / `export * as ns`
 * binding — re-export chains resolve through getAliasedSymbol) or a
 * property access whose member itself names a module (`agg.ns` where agg
 * re-exports `* as ns`), and the alias chain lands on a module symbol
 * whose declaration is a NON-DECLARATION source file of this program.
 * Builtin/stdlib module namespaces (string-named ambient modules in
 * .d.ts files) and npm packages answer null — their own chokepoints and
 * fences keep ownership. */
export function moduleNsSourceFileOf(L: Lowerer, e: ts.Expression): ts.SourceFile | null {
  let sym: ts.Symbol | undefined;
  if (ts.isIdentifier(e)) {
    // `{ helpers }` names the property; the value it reads is the shorthand-value symbol.
    sym = e.parent !== undefined && ts.isShorthandPropertyAssignment(e.parent) && e.parent.name === e
      ? L.checker.getShorthandAssignmentValueSymbol(e.parent)
      : L.checker.getSymbolAtLocation(e);
  } else if (
    ts.isPropertyAccessExpression(e) &&
    e.questionDotToken === undefined &&
    ts.isIdentifier(e.name)
  ) {
    sym = L.checker.getSymbolAtLocation(e.name);
  }
  if (!sym) return null;
  // The STATIC tier's `const ns = await import("./m.ts")` binding names
  // the module the same way a namespace-import binding does (no storage,
  // no runtime object) — so `ns.<member>`, Object.keys(ns) and the
  // first-class-value refusal are one set of paths for both spellings.
  {
    const dyn = L.dynNsModuleBindings.get(sym);
    if (dyn !== undefined) return dyn;
  }
  if (sym.flags & ts.SymbolFlags.Alias) sym = L.checker.getAliasedSymbol(sym);
  for (const d of L.checker.declarationsOf(sym)) {
    if (
      sym.flags & ts.SymbolFlags.ValueModule &&
      ts.isSourceFile(d) && !d.isDeclarationFile && L.fileTag.has(d)
    ) {
      return d;
    }
    // A symbol MERGED with type-world declarations (`export type Drink =
    // ...; export * as Drink from "./constants"`) does not alias-resolve
    // to the bare module symbol — but its namespace-import/export
    // declaration still names the module: resolve through the statement's
    // own specifier.
    if (ts.isNamespaceImport(d) || ts.isNamespaceExport(d)) {
      const stmt = ts.isImportClause(d.parent) ? d.parent.parent : d.parent;
      if (
        (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
        stmt.moduleSpecifier !== undefined &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const dep = resolveImport(L.program, d.getSourceFile(), stmt.moduleSpecifier.text);
        if (dep && !dep.isDeclarationFile && L.fileTag.has(dep)) return dep;
      }
    }
  }
  return null;
}


/** The own keys Node's module-namespace object answers for a module THE
 * BUILD COMPILED, in Node's own order (code-unit sort) — or the reason
 * the build cannot answer them EXACTLY.
 *
 * This is the half of a namespace object that needs no object at all.
 * `Object.keys(ns)` never reads a value: the key set is a pure function
 * of the module's export table, which the build holds COMPLETE for every
 * module in the compiled graph — and a type-only export carries no Value
 * meaning, exactly as it carries no key in Node.
 *
 * `export *` IS WALKED HERE RATHER THAN ASKED OF THE CHECKER, and that is
 * the load-bearing part. `moduleSymbol.getExports()` answers a module's
 * OWN export table only: declarations, named re-exports and `export * as
 * ns` are in it, and star re-exports are NOT — the checker resolves those
 * lazily, per member access. Reading the key set off `getExports()` alone
 * answers a SHORT list where Node answers a long one, at exit 0, with no
 * diagnostic: measured, `export * from "./a"` lost every one of a's names
 * and a two-hop chain lost all of them. Walking the star declarations
 * gives Node's three rules their own code, each with a case behind it:
 *   - `default` is never re-exported by a star;
 *   - a LOCAL export shadows a starred one of the same name;
 *   - a name two DIFFERENT stars both provide is ambiguous and Node omits
 *     it (tsc errors first here, so this arm refuses rather than guesses).
 *
 * What it REFUSES rather than guesses, each because the name would be
 * right only if something OUTSIDE the compiled graph agreed:
 *   - an export, or an `export *` target, that resolves into a file the
 *     build never compiled: the name would come from a .d.ts, which is a
 *     CLAIM about a module this program does not contain;
 *   - an ambient declaration, which declares a name without creating one;
 *   - a CommonJS `export =` module, whose namespace Node assembles from
 *     module.exports through its own lexer.
 * A partially-known key set is worse than no answer, so any one of those
 * refuses the whole call rather than shortening the list. */
export function moduleNsOwnKeys(
  L: Lowerer,
  sf: ts.SourceFile,
  requireValue = false,
): { keys: string[]; missing: null } | { keys: null; missing: string } {
  const blocked: string[] = [];
  const names = nsNameSet(L, sf, new Set<ts.SourceFile>(), blocked);
  if (blocked.length > 0) return { keys: null, missing: blocked.sort()[0]! };
  const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  // A namespace object lists SORTED keys. A CommonJS module reached through
  // a require() binding is its module.exports object: INSERTION order.
  const ins = requireValue && isCjsJsFile(sf) ? cjsInsertionOrderOf(sf) : null;
  if (ins === null) return { keys: sorted, missing: null };
  const placed = ins.filter((n) => names.has(n));
  const placedSet = new Set(placed);
  return { keys: [...placed, ...sorted.filter((n) => !placedSet.has(n))], missing: null };
}

/** True when `e` names a binding bound by `const x = require(spec)` (a CommonJS
 * value, not a namespace import). */
export function isRequireBindingIdent(L: Lowerer, e: ts.Expression): boolean {
  if (!ts.isIdentifier(e)) return false;
  const sym = L.checker.getSymbolAtLocation(e);
  if (sym === undefined) return false;
  return L.checker.declarationsOf(sym).some(
    (d) => ts.isVariableDeclaration(d) && d.initializer !== undefined && requireSpecOf(d.initializer) !== null,
  );
}

/** One module's OWN export names — the checker's export table, filtered to
 * the bindings that exist at run time in THIS program. */
function nsOwnNameSet(L: Lowerer, sf: ts.SourceFile, blocked: string[]): Set<string> {
  const out = new Set<string>();
  const modSym = L.checker.getSymbolAtLocation(sf);
  if (modSym === undefined) {
    blocked.push("the module has no export table the build can read");
    return out;
  }
  modSym.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
    const n = String(key);
    // A CommonJS accessor defined without `enumerable: true` is no key of the object.
    if (cjsHiddenAccessorExport(sf, n)) return;
    if (n === "export=") {
      blocked.push(
        "it is a CommonJS `export =` module, whose namespace Node assembles from module.exports through its own lexer",
      );
      return;
    }
    if (n.startsWith("__")) return;
    let resolved = sym;
    if (sym.flags & ts.SymbolFlags.Alias) {
      for (const d of L.checker.declarationsOf(sym)) {
        if (ts.isExportSpecifier(d)) {
          const decl = d.parent.parent;
          if (d.isTypeOnly || (ts.isExportDeclaration(decl) && decl.isTypeOnly)) return;
        }
        if (ts.isImportSpecifier(d)) {
          const clause = d.parent.parent;
          if (d.isTypeOnly || (ts.isImportClause(clause) && clause.phaseModifier === ts.SyntaxKind.TypeKeyword)) return;
        }
      }
      resolved = L.checker.getAliasedSymbol(sym);
    }
    // A pure type surface erases: Node's namespace never lists it either.
    if (!(resolved.flags & ts.SymbolFlags.Value)) return;
    const decls = L.checker.declarationsOf(resolved);
    if (decls.length === 0) {
      blocked.push(`the '${n}' export has no declaration the build can see`);
      return;
    }
    if (!decls.some((d) => !d.getSourceFile().isDeclarationFile && L.fileTag.has(d.getSourceFile()))) {
      blocked.push(`the '${n}' export resolves into a module the build did not compile`);
      return;
    }
    if (decls.every((d) => (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) !== 0)) {
      blocked.push(`the '${n}' export is an ambient declaration, which names a binding without creating one`);
      return;
    }
    out.add(n);
  });
  return out;
}

/** One module's export names INCLUDING its `export *` chain, by Node's
 * rules. `seen` breaks a re-export cycle exactly as Node's [[GetExportedNames]]
 * does — a module already on the stack contributes nothing further. */
function nsNameSet(
  L: Lowerer,
  sf: ts.SourceFile,
  seen: Set<ts.SourceFile>,
  blocked: string[],
): Set<string> {
  if (seen.has(sf)) return new Set<string>();
  seen.add(sf);
  const local = nsOwnNameSet(L, sf, blocked);
  const out = new Set<string>(local);
  const starOwner = new Map<string, ts.SourceFile>();
  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt)) continue;
    if (stmt.exportClause !== undefined) continue; // named / `* as ns`: already in the own table
    if (stmt.isTypeOnly) continue;
    if (stmt.moduleSpecifier === undefined || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    const dep = resolveImport(L.program, sf, spec);
    if (dep === null || dep === undefined || dep.isDeclarationFile || !L.fileTag.has(dep)) {
      blocked.push(`its \`export * from "${spec}"\` names a module the build did not compile`);
      continue;
    }
    for (const n of nsNameSet(L, dep, seen, blocked)) {
      if (n === "default") continue; // a star never re-exports default
      if (local.has(n)) continue; // a local export shadows a starred one
      const owner = starOwner.get(n);
      if (owner !== undefined && owner !== dep) {
        blocked.push(
          `the name '${n}' arrives through two different \`export *\` sources (Node omits an ambiguous star export)`,
        );
        continue;
      }
      starOwner.set(n, dep);
      out.add(n);
    }
  }
  return out;
}


/** The (name, symbol) pairs an `export *` chain contributes to a module's
 * namespace — the ones `moduleSymbol.getExports()` does NOT carry.
 *
 * `getExports()` answers a module's OWN export table: declarations, named
 * re-exports and `export * as ns` are in it, star re-exports are not (the
 * checker resolves those lazily, per member access). Any walk that builds
 * a namespace off `getExports()` alone therefore SILENTLY OMITS every
 * starred name — measured on main at `27343f6f`, a dynamic-import
 * namespace answered `undefined` for a star-re-exported const where Node
 * answers its value, at exit 0, with no diagnostic.
 *
 * Only the STAR contribution is returned, already de-duplicated against
 * the root's own table, so a caller appends it to its existing walk and
 * nothing else about that walk changes. Node's rules, each with a case
 * behind it in tests/harness/module-ns-keys.test.ts: `default` is never
 * re-exported by a star, a LOCAL export shadows a starred one, a name two
 * DIFFERENT stars provide is ambiguous and omitted, and a re-export cycle
 * terminates.
 *
 * `unresolved` names an `export *` target the build did not compile. Its
 * names would come from a .d.ts — a claim about a module this program
 * does not contain — so a caller must REFUSE rather than answer a short
 * namespace. */
export function moduleNsStarExports(
  L: Lowerer,
  sf: ts.SourceFile,
): { entries: [string, ts.Symbol][]; unresolved: string | null } {
  const own = new Set<string>();
  L.checker.getSymbolAtLocation(sf)?.getExports().forEach((_s: ts.Symbol, key: ts.__String) => {
    own.add(String(key));
  });
  const found = new Map<string, ts.Symbol>();
  const owner = new Map<string, ts.SourceFile>();
  const ambiguous = new Set<string>();
  const state = { unresolved: null as string | null };
  collectStarExports(L, sf, new Set<ts.SourceFile>([sf]), own, found, owner, ambiguous, state);
  for (const n of ambiguous) found.delete(n);
  return {
    entries: [...found.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    unresolved: state.unresolved,
  };
}

function collectStarExports(
  L: Lowerer,
  sf: ts.SourceFile,
  seen: Set<ts.SourceFile>,
  shadowed: ReadonlySet<string>,
  found: Map<string, ts.Symbol>,
  owner: Map<string, ts.SourceFile>,
  ambiguous: Set<string>,
  state: { unresolved: string | null },
): void {
  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt)) continue;
    if (stmt.exportClause !== undefined) continue; // named / `* as ns`: the own table has it
    if (stmt.isTypeOnly) continue;
    if (stmt.moduleSpecifier === undefined || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    const dep = resolveImport(L.program, sf, spec);
    if (dep === null || dep === undefined || dep.isDeclarationFile || !L.fileTag.has(dep)) {
      state.unresolved ??= spec;
      continue;
    }
    if (seen.has(dep)) continue; // a re-export cycle contributes nothing further
    seen.add(dep);
    const depOwn: [string, ts.Symbol][] = [];
    L.checker.getSymbolAtLocation(dep)?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
      depOwn.push([String(key), sym]);
    });
    for (const [n, sym] of depOwn) {
      if (n === "default" || n === "export=" || n.startsWith("__")) continue;
      if (shadowed.has(n)) continue; // the root's own export shadows a starred one
      const prev = owner.get(n);
      if (prev !== undefined && prev !== dep) {
        ambiguous.add(n); // Node omits a name two different stars provide
        continue;
      }
      owner.set(n, dep);
      found.set(n, sym);
    }
    // The far hop, whose names the NEAR hop's own table shadows in turn.
    const depNames = new Set<string>([...shadowed, ...depOwn.map(([n]) => n)]);
    collectStarExports(L, dep, seen, depNames, found, owner, ambiguous, state);
  }
}
/** The member identifier of a qualified namespace reference, when `access`
 * reads a member declared in a lowered (or type-only) namespace block —
 * or an EXPORT of a program module read through its namespace-import
 * binding (`import * as ns from "./m"; ns.f`): the checker binds the
 * member name to the exporter's own symbol either way. Callers delegate
 * the actual lowering to the identifier paths — the member NAME resolves
 * through resolveValueSymbol exactly like a bare reference (globals,
 * function values, classes, generic functions). Module-namespace member
 * reads are LIVE bindings in Node (the namespace object's properties
 * alias the exporter's storage), which is exactly what resolving to the
 * exporter's module global gives. */
export function nsMemberIdentOf(L: Lowerer, access: ts.PropertyAccessExpression): ts.Identifier | null {
  if (access.questionDotToken !== undefined) return null;
  if (!ts.isIdentifier(access.name)) return null;
  const memberSym = L.checker.getSymbolAtLocation(access.name);
  if (!memberSym) return null;
  if (nsBlockKindOfSymbol(L, memberSym) !== null) return access.name;
  if (moduleNsSourceFileOf(L, access.expression) !== null) return access.name;
  return null;
}

/** The ROOT identifier of a qualifier chain that denotes a user-file
 * AMBIENT namespace (every value declaration an ambient identifier-named
 * ModuleDeclaration outside the stdlib/@types surface), or null. Reads
 * through it compile to Node's ReferenceError naming the root — the
 * ambient namespace object never exists at runtime. */
export function ambientNsRootOf(L: Lowerer, e: ts.Expression): ts.Identifier | null {
  let root: ts.Expression = e;
  while (ts.isPropertyAccessExpression(root) && root.questionDotToken === undefined) {
    root = root.expression;
  }
  if (!ts.isIdentifier(root)) return null;
  let sym = L.checker.getSymbolAtLocation(root);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = L.checker.getAliasedSymbol(sym);
  if (!sym || !(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) return null;
  if (L.isStdlibSymbol(sym)) return null;
  const decls = L.checker.declarationsOf(sym);
  if (decls.length === 0) return null;
  for (const d of decls) {
    // A namespace declaration, or the fundule/clazzdule merge partners
    // (`declare function B(): ...; declare namespace B { ... }`) — every
    // declaration must be AMBIENT in a user program file for the root to
    // be a nothing-defines-it name.
    if (!ts.isModuleDeclaration(d) && !ts.isFunctionDeclaration(d) && !ts.isClassDeclaration(d)) {
      return null;
    }
    if (ts.isModuleDeclaration(d) && !ts.isIdentifier(d.name)) return null;
    if (d.getSourceFile().isDeclarationFile) return null; // lib/@types keep their own fences
    if (ts.isModuleDeclaration(d) ? !isAmbientModuleDecl(d) : !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) {
      return null;
    }
  }
  return root;
}

/** True when `root` is the ambient CommonJS `require` READ FROM AN ES
 * MODULE — the one place a stdlib global is genuinely unbound.
 *
 * Node defines `require` as a MODULE-SCOPE binding of a CommonJS module
 * and defines it NOWHERE ELSE: in an ES module the name has no binding
 * at all, so every read of it is `ReferenceError: require is not
 * defined` — not a resolution failure, not a module value. The standard
 * library declares it ambiently all the same (`declare var require:
 * NodeRequire`), which is why the checker accepts `require(spec)` in a
 * .ts file with imports and the site reached the SC2020 lib fence.
 *
 * Measured against Node v25.9.0, three spellings of the same file:
 *
 *     a.mjs                typeof require "undefined"   require(x) ReferenceError
 *     c.ts (has imports)   typeof require "undefined"   require(x) ReferenceError
 *     b.cjs / d.ts         typeof require "function"    require(x) MODULE_NOT_FOUND
 *
 * The compiler ALREADY takes the first two rows: cjsModuleGlobalTypeOfAnswer
 * (lower-exprs) answers `typeof require` with "undefined" in exactly these
 * files, keyed on the same isNodeEsmFile. What was missing is the other
 * half of that same fact — that every NON-typeof read there throws — and
 * the gap between the two halves is what fenced zapo's optional native
 * accelerator probe at SC2020.
 *
 * This is NOT the module-namespace refusal widening. No module value is
 * ever produced here; the answer is a throw that happens BEFORE any
 * specifier is looked at, so `require.resolve("<const>")` in an ES module
 * needs no resolution lowering to be exact. The CommonJS side is
 * untouched: isCjsJsFile gates the whole require family in lower-builtins
 * (the MODULE_NOT_FOUND arm, the run-time-specifier verdict, the
 * require.resolve/main/cache/extensions member fence) and this predicate
 * cannot reach it.
 *
 * THE ONE MEASURED DIVERGENCE, and it is Node's LOADER, not the throw.
 * When a `<cjs global> is not defined` ReferenceError escapes ESM module
 * EVALUATION uncaught, Node's module job appends " in ES module scope, you
 * can use import instead" to the message before it prints. The compiled
 * program prints the undecorated message. It cannot be fixed by decorating
 * at the throw site, and the reason is measured (v25.9.0, .mjs):
 *
 *   const m = require("x")                       decorated  (escapes eval)
 *   function f(){return require("x")} f()        decorated  (escapes eval)
 *   setTimeout(() => f(), 0)                     PLAIN      (escapes later)
 *   try { require("x") } catch (e) e.message     PLAIN      (never escapes)
 *
 * So the suffix is a property of WHERE THE ERROR ENDS UP, not of where it
 * was thrown, and no static position can decide it: the top-level try/catch
 * row and the top-level bare row are the same site with opposite answers.
 * The undecorated message is the one that is right whenever the program can
 * OBSERVE it — which is every caught case, zapo's included — and the one it
 * is wrong for is a crash that names the same error at the same line and
 * still exits non-zero.
 *
 * Excluded, deliberately:
 *   - a LOCAL binding named require (a createRequire const, a parameter,
 *     a bundler banner's `const require = createRequire(import.meta.url)`)
 *     — isStdlibGlobal is symbol-based, so a shadow never matches;
 *   - a registered stdlibGlobalAlias (`const require = globalThis.require`)
 *     — its value is whatever the right-hand side produced;
 *   - `module`, `exports`, `__dirname`, `__filename`. Node erases those
 *     in an ES module too and they belong to the same measured row, but
 *     each has its own lowering to survey first and none of them is
 *     reached by the sites this closes. */
function esmUnboundRequireRoot(L: Lowerer, root: ts.Identifier): boolean {
  if (root.text !== "require") return false;
  if (!L.isStdlibGlobal(root, "require")) return false;
  const sym = L.checker.getSymbolAtLocation(root);
  if (sym !== undefined && L.stdlibGlobalAliases.has(sym)) return false;
  return isNodeEsmFile(root.getSourceFile());
}

/** The ROOT identifier of an expression whose FIRST runtime step is a read
 * Node cannot serve — the `declare const __VERSION__` stance's CHAIN form,
 * widened over every chain shape whose root evaluates first. Three root
 * families qualify:
 *
 *   - an initializer-less AMBIENT variable (`declare const/let/var x: T;`)
 *     in a user program file — Node erases the declaration entirely, so
 *     the root read throws the catchable ReferenceError "<name> is not
 *     defined";
 *   - an ambient `declare function` nothing defines (the same erasure,
 *     ambientUndefinedFnSymbolOf);
 *   - an ambient `declare class` nothing defines (the same erasure again,
 *     ambientUndefinedClassSymbolOf). `new Amb()` already had its own arm
 *     in lowerNew; every OTHER way of touching the name is a read of the
 *     same erased binding — `Amb.name`, `Amb.make()`, `const B = Amb`,
 *     `@Amb class …` — and each of them answered without throwing, or
 *     refused, where Node throws;
 *   - a TRAP BINDING (L.trapBindings) — a binding whose own initializer
 *     provably threw before producing a value, so module init unwound and
 *     no reference to it can ever execute (any lowering is sound there;
 *     the trap keeps the shape honest if reachability analysis is wrong);
 *   - the ambient CommonJS `require` inside an ES MODULE
 *     (esmUnboundRequireRoot) — the one stdlib global that is genuinely
 *     UNBOUND in the file it is read from, for the same reason: nothing
 *     defines it there.
 *
 * The walk steps through parens, non-null/as/satisfies assertions,
 * property and element accesses (OPTIONAL chains included — `?.` guards
 * null/undefined AFTER a successful read; it cannot guard the root's own
 * ReferenceError), calls and `new` (the callee evaluates before any
 * argument), instantiation expressions, and tagged templates (the tag
 * evaluates first). Callers lower the WHOLE expression to the root's
 * throw, typed by the use site — and never lower the arguments, exactly
 * the order Node dies in. Null for stdlib/@types roots (their own
 * chokepoints stand) and anything declared with a value. */
export function ambientUndefVarRootOf(L: Lowerer, e: ts.Expression): ts.Identifier | null {
  let root: ts.Expression = e;
  for (;;) {
    if (
      ts.isParenthesizedExpression(root) ||
      ts.isNonNullExpression(root) ||
      ts.isAsExpression(root) ||
      ts.isSatisfiesExpression(root) ||
      ts.isTypeAssertion(root)
    ) {
      root = root.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
      root = root.expression;
      continue;
    }
    if (ts.isCallExpression(root) || ts.isNewExpression(root)) {
      root = root.expression;
      continue;
    }
    if (ts.isExpressionWithTypeArguments(root)) {
      root = root.expression;
      continue;
    }
    if (ts.isTaggedTemplateExpression(root)) {
      root = root.tag;
      continue;
    }
    break;
  }
  if (!ts.isIdentifier(root)) return null;
  // PROBE resolution: every caller asks "is this chain ambient-rooted?"
  // and proceeds to its ordinary lowering on a null answer — so the
  // question must not carry resolution's side effects. Bare
  // resolveValueSymbol flushes the root's DEFERRED collection
  // diagnostics onto the build (reached-only-by-the-probe declarations
  // reported eagerly — collectGlobals runs this walk on every
  // initializer) and throws the cross-block merged-namespace fence's
  // PoisonError out of collection entirely. The collect-phase guard
  // suppresses both; the ordinary lowering that follows a null answer
  // re-resolves with full effects at its own site.
  const wasCollecting = L.collecting;
  L.collecting = true;
  try {
    const sym = L.resolveValueSymbol(root);
    if (!sym) return null;
    if (L.trapBindings.has(sym)) return root;
    // The ONE stdlib global whose own chokepoint has nothing to stand on:
    // in an ES module `require` is not declared at all, so the read is a
    // ReferenceError before any member, argument or specifier matters.
    if (esmUnboundRequireRoot(L, root)) return root;
    if (L.isStdlibSymbol(sym)) return null;
    if (ambientUndefinedFnSymbolOf(L, root) !== null) return root;
    if (ambientUndefinedClassSymbolOf(L, root) !== null) return root;
    // `declare const Buffer: T` is NOT undefined at run time: Node defines the
    // global Buffer and erasure leaves the reference to it (buffer-refinement.ts
    // proves T's members are the global's).
    if (ambientBufferProven(L, sym)) return null;
    const decls = L.checker.declarationsOf(sym);
    if (decls.length === 0) return null;
    for (const d of decls) {
      if (!ts.isVariableDeclaration(d) || d.initializer !== undefined) return null;
      if (d.getSourceFile().isDeclarationFile) return null; // lib/@types keep their own fences
      if (!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) return null;
    }
    return root;
  } finally {
    L.collecting = wasCollecting;
  }
}

/** True when `e` is (parens aside) a bare identifier naming an AMBIENT
 * declaration NOTHING defines — `declare const/let/var x: T`,
 * `declare function f(): T`, `declare class C {}` in a program file.
 *
 * `typeof` is the ONE read of an unbound name JavaScript does not throw
 * on: Node erases all three declarations, so the name is unbound at run
 * time and `typeof x` is the string "undefined", while every other read
 * of the same name is a ReferenceError. The compiler lowered the operand
 * like any other and threw at the `typeof` — measured on both backends:
 *
 *     declare function amb(): number
 *     console.log('before'); console.log('typeof', typeof amb)
 *     const b = amb
 *
 *     Node     before / typeof undefined     rc=1 (the ReferenceError is at `const b`)
 *     scriptc  before                        rc=1 (thrown one line too early)
 *
 * TRAP BINDINGS are deliberately NOT included, which is why this does not
 * simply call ambientUndefVarRootOf and take its answer: a trap binding is
 * a real `const` with a real TDZ, so Node answers `typeof` on one from
 * above its declaration with `ReferenceError: Cannot access 'b' before
 * initialization` — not "undefined". Erased ambient declarations have no
 * TDZ because they have no binding at all. */
export function ambientErasedIdent(L: Lowerer, e: ts.Expression): boolean {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (!ts.isIdentifier(x)) return false;
  // Probe resolution, for ambientUndefVarRootOf's stated reason: asking
  // the question must not flush the root's deferred diagnostics.
  const wasCollecting = L.collecting;
  L.collecting = true;
  try {
    const sym = L.resolveValueSymbol(x);
    if (!sym || L.trapBindings.has(sym)) return false;
  } finally {
    L.collecting = wasCollecting;
  }
  return ambientUndefVarRootOf(L, x) !== null;
}

/** The declaration-classification form of ambientUndefVarRootOf: the root
 * that makes `decl` a TRAP BINDING — its initializer provably throws the
 * root's ReferenceError, so the binding never holds a value and needs no
 * storage — with the storage question answered honestly: a binding the
 * program WRITES anywhere keeps ordinary storage instead, because the
 * no-storage stance would fence every write site ("assignment to 'x'
 * (not a writable local or module global)") where the ordinary lowering
 * compiles them (`declare const numLiteral: 0; let t1 = numLiteral;
 * t1 = t1 + 42` — the literal-widening corpus shape). The writes still
 * never RUN either way — module init unwinds at the declaration's throw,
 * which the initializer READ lowers to through the ordinary chain walk
 * (lower-exprs) — so runtime semantics are identical; only the binding's
 * storage story changes.
 *
 * The decline is exactly as wide as its rationale: it only buys anything
 * when ordinary storage COMPILES, so a written binding whose declared
 * type has no static mapping keeps the trap claim (registration would
 * only trade the compiling no-storage stance for a guaranteed SC2009 on
 * a value that never exists — `var x = a(); x = y` over the recursive
 * interface pair, recursiveInheritance2). bindingEverWritten itself
 * skips the write forms the no-storage lowering already compiles (a
 * statement-position `x = <ambient-rooted chain>` IS the RHS root's
 * throw — lowerExprStatement never touches the target's storage). */
export function trapDeclRootOf(L: Lowerer, decl: ts.VariableDeclaration): ts.Identifier | null {
  if (decl.initializer === undefined) return null;
  const root = ambientUndefVarRootOf(L, decl.initializer);
  if (root === null) return null;
  for (const nameNode of boundIdentifiersOf(decl.name)) {
    const sym = L.checker.getSymbolAtLocation(nameNode);
    if (sym && bindingEverWritten(L, sym, decl.getSourceFile())) {
      const mapped = L.mapTypeOf(L.checker.getTypeOfSymbol(sym));
      if (mapped !== null && mapped.kind !== "void") return null;
    }
  }
  return root;
}

/** True when any identifier resolving to `sym` sits in a WRITE position in
 * `sf` (module-scope bindings cannot be written from other modules — ESM
 * imported bindings are read-only): an assignment LHS (compound forms
 * included), a destructuring-assignment element, ++/--, or a bare
 * for-in/of cursor. Resolution is plain getSymbolAtLocation — a probe
 * must not flush deferred diagnostics or fence.
 *
 * One write form does NOT count: a statement-position plain `=` whose
 * RHS chain roots at an ambient-undefined name. That statement lowers to
 * the RHS root's throw before any target resolution (lowerExprStatement's
 * first claim — Node evaluates the RHS first and dies there), so it never
 * needs the binding's storage and cannot justify declining the trap claim
 * (`export let c = obj["prop"]<T>\`…\`; c = obj.prop<T>\`…\`` — the
 * taggedTemplatesWithTypeArguments1 shape, where the decline pushed the
 * initializer into an ordinary lowering that fences). ambientUndefVarRootOf
 * carries its own collect-guard, so the extra question stays a probe. */
function bindingEverWritten(L: Lowerer, sym: ts.Symbol, sf: ts.SourceFile): boolean {
  const symText = sym.name;
  const namesSym = (e: ts.Node): boolean =>
    ts.isIdentifier(e) && e.text === symText && L.checker.getSymbolAtLocation(e) === sym;
  const patternWrites = (target: ts.Node): boolean => {
    if (namesSym(target)) return true;
    let hit = false;
    const walk = (m: ts.Node): void => {
      if (hit) return;
      if (namesSym(m)) hit = true;
      else m.forEachChild(walk);
    };
    target.forEachChild(walk);
    return hit;
  };
  let written = false;
  const visit = (n: ts.Node): void => {
    if (written) return;
    if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind;
      if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
        let lhs: ts.Expression = n.left;
        while (ts.isParenthesizedExpression(lhs)) lhs = lhs.expression;
        const throwsBeforeTheWrite = (): boolean => {
          if (k !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(lhs)) return false;
          let p: ts.Node = n.parent;
          while (ts.isParenthesizedExpression(p)) p = p.parent;
          if (!ts.isExpressionStatement(p)) return false;
          return ambientUndefVarRootOf(L, n.right) !== null;
        };
        if (namesSym(lhs)) {
          if (!throwsBeforeTheWrite()) written = true;
        } else if (ts.isArrayLiteralExpression(lhs) || ts.isObjectLiteralExpression(lhs)) {
          if (patternWrites(lhs)) written = true;
        }
      }
    } else if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      let op: ts.Expression = n.operand as ts.Expression;
      while (ts.isParenthesizedExpression(op)) op = op.expression;
      if (namesSym(op)) written = true;
    } else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) {
      let t: ts.Node = n.initializer;
      while (ts.isParenthesizedExpression(t as ts.Expression)) t = (t as ts.ParenthesizedExpression).expression;
      if (namesSym(t) || ((ts.isArrayLiteralExpression(t) || ts.isObjectLiteralExpression(t)) && patternWrites(t))) {
        written = true;
      }
    }
    n.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return written;
}

/** ambientUndefReadType's CONTEXTUAL fallback: when the use site's own
 * type has no mapping (an `any`-typed member off a narrowed ambient), the
 * type the value flows INTO types the throw instead — sound because the
 * read never returns, so the typed dummy is never observed. */
export function contextualUndefReadType(L: Lowerer, node: ts.Expression): IrType | null {
  const ctx = L.checker.getContextualType(node);
  const mapped = ctx ? L.mapTypeOf(ctx) : null;
  if (mapped && mapped.kind !== "void" && !L.typeNamesUnregisteredClass(mapped)) return mapped;
  return null;
}

/** The IR type an ambient-namespace undefRead carries at `node`: the use
 * site's mapped type when it has one, the F64 dummy when the value is
 * DISCARDED anyway (expression-statement position — the bare `Foo.a;`
 * reads conformance tests are full of), null otherwise (the callers fall
 * through to their ordinary fences). The read always throws, so the typed
 * dummy is never observed. */
export function ambientUndefReadType(L: Lowerer, node: ts.Node): IrType | null {
  const declared = L.mapTypeOf(L.typeOf(node));
  // A type naming an UNREGISTERED class (an ambient class's instance —
  // nothing collected a shape) would make the emitter name a struct that
  // does not exist; the F64 dummy serves discarded positions instead.
  if (declared && declared.kind !== "void" && !L.typeNamesUnregisteredClass(declared)) {
    return declared;
  }
  const p = node.parent;
  if (p !== undefined && ts.isExpressionStatement(p)) return F64;
  return null;
}

/** The symbol behind `ident` when it names an ambient `declare function`
 * NOTHING defines: every function declaration on the symbol is body-less
 * and ambient in a USER program file (merge partners — the fundule's
 * ambient namespace, an ambient class — may ride along; type-world
 * declarations don't count). Node erases the declaration entirely, so a
 * reference throws the catchable ReferenceError "<name> is not defined"
 * at the use site — the `declare const` / ambient-namespace undefRead
 * stance. Null for stdlib/@types surfaces (their own chokepoints stand),
 * for overload signatures (an implementation exists), and for anything
 * declared in a .d.ts. */
export function ambientUndefinedFnSymbolOf(L: Lowerer, ident: ts.Identifier): ts.Symbol | null {
  const sym = L.resolveValueSymbol(ident);
  if (!sym || !(sym.flags & ts.SymbolFlags.Function)) return null;
  if (L.isStdlibSymbol(sym)) return null;
  let sawFn = false;
  for (const d of L.checker.declarationsOf(sym)) {
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue; // type-world merge partners
    if (ts.isFunctionDeclaration(d)) {
      if (d.body) return null; // an implementation exists — not ambient-undefined
      sawFn = true;
    } else if (!ts.isModuleDeclaration(d) && !ts.isClassDeclaration(d)) {
      return null;
    }
    if (d.getSourceFile().isDeclarationFile) return null;
    if (!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) return null;
  }
  return sawFn ? sym : null;
}

/** The symbol behind `ident` when it names a top-level ambient
 * `declare class` NOTHING defines. Node erases the declaration entirely,
 * so a reference to it — the callee of a `new` above all — throws the
 * catchable ReferenceError "<name> is not defined" at the use site: the
 * same stance `declare const` (ambientUndefVarRootOf) and
 * `declare function` (ambientUndefinedFnSymbolOf) already take, for the
 * same reason.
 *
 * WHY IT EXISTS: without it the ambient class COLLECTED like a program
 * class, and the emitter minted `sc_new_<name>` over a calloc'd struct.
 * `declare class Ext { constructor(x: number); readonly y: number }`
 * followed by `new Ext(7)` therefore handed back a zero-initialized
 * instance whose `y` read answered `0`, where Node throws — a SILENT
 * wrong answer, with the constructor argument dropped as "surplus" on
 * top of it. The `declare const Ext: { new (x: number): ... }` spelling
 * of the identical declaration already emitted Node's ReferenceError
 * byte-exactly, so the two spellings disagreed with each other.
 *
 * The predicate is deliberately narrow — its rationale only covers
 * declarations that provably have no runtime behind them:
 *   - stdlib/@types symbols keep their own chokepoints,
 *   - anything in a .d.ts keeps its own fences (lib/@types),
 *   - a class merged with an implementation (a function body, an
 *     initialized variable) is not ambient-undefined,
 *   - a class declared INSIDE a `declare module`/`declare global` block
 *     is left alone: a module augmentation names a real package whose
 *     import resolves at run time, and the npm chokepoint above
 *     lowerNew already owns that case.
 * Only a `declare class` whose parent is the SOURCE FILE qualifies. */
export function ambientUndefinedClassSymbolOf(L: Lowerer, ident: ts.Identifier): ts.Symbol | null {
  const sym = L.resolveValueSymbol(ident);
  if (!sym || !(sym.flags & ts.SymbolFlags.Class)) return null;
  if (L.isStdlibSymbol(sym)) return null;
  let sawClass = false;
  for (const d of L.checker.declarationsOf(sym)) {
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue; // type-world merge partners
    if (!ts.isClassDeclaration(d)) return null;
    if (d.parent === undefined || !ts.isSourceFile(d.parent)) return null;
    if (d.getSourceFile().isDeclarationFile) return null; // lib/@types keep their own fences
    if (!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) return null;
    sawClass = true;
  }
  return sawClass ? sym : null;
}

/** Node's ReferenceError at an ambient namespace access — the undefRead
 * libCall the ambient `declare const` path already uses, typed by the use
 * site (it always throws; the typed dummy is abandoned by the unwind). */
export function nsUndefRead(L: Lowerer, rootName: string, node: ts.Node, type: IrType): IrExpr {
  const loc = locOf(node);
  const esm = rootName === "require" ? esmRequireReportSuffix(node) : null;
  if (esm !== null) {
    return {
      kind: "libCall",
      fn: "global.esmRequireThrow",
      args: [
        { kind: "strLit", value: rootName, type: STRING, loc },
        { kind: "strLit", value: esm, type: STRING, loc },
      ],
      type,
      loc,
    };
  }
  return {
    kind: "libCall",
    fn: "global.undefRead",
    args: [{ kind: "strLit", value: rootName, type: STRING, loc }],
    type,
    loc,
  };
}

/** The decoration Node's UNCAUGHT report adds to an ES module's `require`
 * ReferenceError (` in ES module scope, you can use import instead`, then the
 * note naming the package.json that made the file an ES module), or null.
 * Node adds it only when the throw escapes module evaluation, and a throw at a
 * module's own top level always does when it is not caught. So the decoration
 * is given to top-level sites of a `.js` under "type": "module" (the one form
 * whose note is known here); a require inside a function keeps the plain
 * message (Node decorates it only when the call escapes synchronously). */
function esmRequireReportSuffix(node: ts.Node): string | null {
  if (!initExecutingPosition(node)) return null;
  const file = node.getSourceFile().fileName;
  if (!file.endsWith(".js") || nearestPackageTypeOf(file) !== "module") return null;
  const pkg = nearestPkgJsonPath(file);
  if (pkg === null) return null;
  // Node names the path in the platform's own form (backslashes on Windows);
  // the compiler spells it with forward slashes everywhere.
  const pkgNative = nativePath(pkg);
  return ` in ES module scope, you can use import instead\nThis file is being treated as an ES module because it has a '.js' file extension and '${pkgNative}' contains "type": "module". To treat it as a CommonJS script, rename it to use the '.cjs' file extension.`;
}

/** True when `node` executes during module INIT (top-level statement
 * position — namespace bodies included — not inside any function-like
 * body). Class static blocks and field initializers count as init-time:
 * static blocks literally are, and over-fencing an early instance-field
 * read is conservative, never wrong output. */
function initExecutingPosition(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
    if (ts.isFunctionLike(p)) return false;
    if (ts.isSourceFile(p)) break;
  }
  return true;
}

function earliestSameFileDeclStart(L: Lowerer, sym: ts.Symbol, sf: ts.SourceFile): number {
  let earliest = Infinity;
  for (const d of L.checker.declarationsOf(sym)) {
    if (d.getSourceFile() === sf) earliest = Math.min(earliest, d.getStart());
  }
  return earliest;
}

/** The source-order guard for one import=-alias segment (or a bare alias
 * use): the alias statement captures its target's CURRENT value, so an
 * init-position use above the alias — or an alias above its target — would
 * observe what Node leaves uninitialized. Fences instead of diverging. */
export function fenceEarlyAliasUse(L: Lowerer, ident: ts.Identifier, refNode: ts.Node): void {
  const sym = L.checker.getSymbolAtLocation(ident);
  if (!sym || !(sym.flags & ts.SymbolFlags.Alias)) return;
  const aliasDecl = L.checker.declarationsOf(sym).find(ts.isImportEqualsDeclaration);
  if (!aliasDecl || ts.isExternalModuleReference(aliasDecl.moduleReference)) return;
  if (!initExecutingPosition(refNode)) return;
  const sf = refNode.getSourceFile();
  if (aliasDecl.getSourceFile() !== sf) return; // cross-file: module init order applies
  const aliasStart = aliasDecl.getStart();
  if (refNode.getStart() < aliasStart) {
    L.unsupported(
      "SC1090",
      refNode,
      `reading '${ident.text}' above its \`import ${ident.text} = ...\` alias (Node binds the alias at its statement — this read would observe an uninitialized binding; move it below the alias)`,
    );
  }
  // The alias itself must run AFTER its target exists: a namespace target
  // needs a contributing block above the alias, a value target its
  // declaration.
  const target = L.checker.getAliasedSymbol(sym);
  const targetStart = earliestSameFileDeclStart(L, target, sf);
  if (targetStart !== Infinity && aliasStart < targetStart) {
    L.unsupported(
      "SC1090",
      refNode,
      `the \`import ${ident.text} = ...\` alias above its target's declaration (Node binds the alias at its statement, when the target is still uninitialized; move the alias below the target)`,
    );
  }
}

/** The source-order guard for a qualified namespace-member reference in
 * init-executing position: the member's declaration (and every import=
 * alias segment in the qualifier chain) must precede the reference —
 * Node's namespace bodies run in source order, and `N.x` above the
 * declaring statement observes an uninitialized binding (undefined member
 * reads, TypeErrors on calls) that static resolution cannot reproduce.
 * Function-body references are exempt: they take the module-globals stance
 * the compiler already takes for top-level consts read through early
 * calls. */
export function fenceEarlyNsMemberRef(
  L: Lowerer,
  access: ts.PropertyAccessExpression,
  memberSym: ts.Symbol,
): void {
  if (!initExecutingPosition(access)) return;
  const sf = access.getSourceFile();
  const refStart = access.getStart();
  const memberStart = earliestSameFileDeclStart(L, memberSym, sf);
  if (memberStart !== Infinity && refStart < memberStart) {
    L.unsupported(
      "SC1090",
      access,
      `reading namespace member '${access.name.text}' above its declaration (Node evaluates namespace bodies in source order — this read would observe an uninitialized binding; move it below the declaring block)`,
    );
  }
  // Alias segments in the qualifier chain (`C.a.Origin` where `a` is
  // `import a = A`): each captures its target at ITS statement.
  for (let e: ts.Expression = access.expression; ; ) {
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
      fenceEarlyAliasUse(L, e.name, access);
      e = e.expression;
      continue;
    }
    if (ts.isIdentifier(e)) fenceEarlyAliasUse(L, e, access);
    break;
  }
}

/** The cross-block bare-reference fence. tsc's checker puts every
 * exported member of EVERY block of a merged namespace in scope inside
 * every other block, and tsc's own emit rewrites such bare references to
 * the qualified form — but Node's transform (the oracle) does NOT:
 * a bare `f()` in one block referring to `export function f` in a SIBLING
 * block throws ReferenceError at runtime under
 * `--experimental-transform-types`. Static resolution would silently
 * print what Node crashes on, so those references fence with the fix in
 * the message. References to members of the SAME block or an ENCLOSING
 * namespace's block are lexically bound in the emitted nesting and lower
 * fine; alias bindings (import=/ESM imports) are exempt here — the alias
 * machinery carries its own guards. Called from resolveValueSymbol with
 * the PRE-alias symbol; property NAMES (qualified reads — runtime
 * property lookups, always fine) never reach it. */
export function fenceCrossBlockNsRef(L: Lowerer, ident: ts.Identifier, symbol: ts.Symbol): void {
  if (L.nsBlocks.size === 0 || L.collecting) return;
  if (symbol.flags & ts.SymbolFlags.Alias) return;
  const p = ident.parent;
  if (p !== undefined && ts.isPropertyAccessExpression(p) && p.name === ident) return;
  // The registered blocks enclosing the REFERENCE, innermost first.
  const refBlocks: ts.Node[] = [];
  for (let q: ts.Node | undefined = ident.parent; q !== undefined && !ts.isSourceFile(q); q = q.parent) {
    if (L.nsBlocks.has(q)) refBlocks.push(q);
  }
  for (const d of L.checker.declarationsOf(symbol)) {
    for (let q: ts.Node | undefined = d.parent; q !== undefined && !ts.isSourceFile(q); q = q.parent) {
      if (!L.nsBlocks.has(q)) continue;
      // Declared in a registered block: fine when that block encloses the
      // reference too (same block, or an enclosing namespace's block).
      if (refBlocks.includes(q)) return;
      const nsName = (() => {
        const m = q.parent;
        return m !== undefined && ts.isModuleDeclaration(m) && ts.isIdentifier(m.name) ? m.name.text : "N";
      })();
      L.unsupported(
        "SC1090",
        ident,
        `the bare reference to '${ident.text}' from a different block of the merged namespace (Node's TypeScript transform does not bind exported members across namespace blocks — it throws ReferenceError where tsc's emit would qualify; write ${nsName}.${ident.text})`,
      );
    }
  }
}

/** Assignment-target resolution for namespace-qualified writes
 * (`N.x = v`, `N.x += v`, `N.x++`): the member's module global — exported
 * `let` members are ordinary mutable globals (tsc already rejected writes
 * to consts/functions/classes through the qualifier). Null when `access`
 * is not a lowered-namespace member at all; a member whose declaration
 * never registered storage takes the blocked-binding cascade. */
export function nsWritableTarget(L: Lowerer, access: ts.PropertyAccessExpression): { id: string; type: IrType } | null {
  const nsMember = nsMemberIdentOf(L, access);
  if (!nsMember) return null;
  const memberSym = L.checker.getSymbolAtLocation(nsMember);
  if (memberSym) fenceEarlyNsMemberRef(L, access, memberSym);
  const resolved = L.resolveValueSymbol(nsMember);
  const g = resolved ? L.globalsBySymbol.get(resolved) : undefined;
  if (!g) {
    L.rejectUnresolved(nsMember, `assignment to namespace member '${nsMember.text}' (not a writable module global)`);
  }
  return { id: g.id, type: g.type };
}

/** lowerStmt's ImportEqualsDeclaration case. The RUNTIME require form
 * keeps its fence (preflight owns the top-level sites; namespace-internal
 * ones land here); `import type x = require(...)` is pure type surface and
 * lowers to nothing. The entity form is pure alias plumbing — references
 * resolve through the checker to the target's own registrations and the
 * statement emits nothing — EXCEPT aliases of MUTABLE bindings: Node's
 * transform emits `var x = N.y` (a snapshot at the alias statement), so
 * collection registered the alias its own const global (keyed by the
 * pre-alias symbol — resolveValueSymbol stops there) and this statement
 * assigns it from the target's storage, exactly when Node does. */
export function lowerImportEquals(L: Lowerer, stmt: ts.ImportEqualsDeclaration): IrStmt | null {
  if (stmt.isTypeOnly) return null;
  // A declaration file's alias is type surface only: no statement runs.
  if (stmt.getSourceFile().isDeclarationFile) return null;
  if (ts.isExternalModuleReference(stmt.moduleReference)) {
    // The runtime form of a supported builtin: the binding is the module
    // object (see builtinNamespaceModuleOf / the default-import twin); the
    // require itself has no statement effect on a builtin, so nothing emits.
    const spec = ts.isStringLiteral(stmt.moduleReference.expression) ? stmt.moduleReference.expression.text : null;
    if (spec !== null && canonicalBuiltinModule(spec) !== null) return null;
    L.unsupported("SC1013", stmt, "import = require(...) assignments");
  }
  // A BARE-identifier entity target (`import g = f` inside a block):
  // Node emits `var g = f` — the same cross-block bare-reference hole as
  // any other bare use; the shared fence applies at the alias statement.
  if (ts.isIdentifier(stmt.moduleReference)) {
    const refSym = L.checker.getSymbolAtLocation(stmt.moduleReference);
    if (refSym) fenceCrossBlockNsRef(L, stmt.moduleReference, refSym);
  }
  // Node's transform ALWAYS emits `var x = <entity>` — it never elides
  // type-only aliases the way tsc's emit does — so an alias whose entity
  // ROOT names an uninstantiated (type-only or ambient) namespace throws
  // ReferenceError AT THIS STATEMENT under the oracle. Reproduce it
  // exactly: the statement lowers to the undefRead throw and nothing
  // after it in this module's init runs, just like Node.
  {
    let root: ts.Node = stmt.moduleReference;
    while (ts.isQualifiedName(root)) root = root.left;
    if (ts.isIdentifier(root)) {
      let rootSym = L.checker.getSymbolAtLocation(root);
      if (rootSym && rootSym.flags & ts.SymbolFlags.Alias) {
        rootSym = L.checker.getAliasedSymbol(rootSym);
      }
      const kind = rootSym ? nsSymbolRuntimeKind(L, rootSym) : null;
      if (kind === "typeOnly" || kind === "ambient") {
        const loc = locOf(stmt);
        return {
          kind: "exprStmt",
          expr: nsUndefRead(L, root.text, stmt, F64),
          loc,
        };
      }
    }
  }
  const nameSym = L.checker.getSymbolAtLocation(stmt.name);
  const aliasG = nameSym ? L.globalsBySymbol.get(nameSym) : undefined;
  if (nameSym && aliasG) {
    // The snapshot assignment. The target is a mutable binding with its
    // own module global (a namespace `export var` member, a top-level
    // var reached through an alias chain); a target whose declaration
    // never registered storage takes the blocked-binding cascade.
    const target = L.checker.getAliasedSymbol(nameSym);
    const targetG = L.globalsBySymbol.get(target);
    if (!targetG) {
      L.rejectUnresolvedSymbol(
        target,
        stmt.name.text,
        stmt.name,
        `the alias target of '${stmt.name.text}' (no lowered storage)`,
      );
    }
    const loc = locOf(stmt);
    return {
      kind: "assign",
      localId: aliasG.id,
      value: { kind: "varRef", localId: targetG.id, type: targetG.type, loc },
      loc,
    };
  }
  return null;
}

const nsRecords = new WeakMap<Lowerer, Map<ts.SourceFile, { value: string; built: string }>>();

/** The namespace of a module that exports only declared functions, some with optional or default parameters, as a typed record of them. The
 * checked-dynamic namespace (nsObjectValueOf) cannot box such a function and would hand out one that throws when used. Null for every other module. */
function nsRecordValueOf(L: Lowerer, ident: ts.Identifier, dep: ts.SourceFile): IrExpr | null {
  if (isCjsJsFile(dep)) return null;
  const exported: [string, ts.Symbol][] = [];
  L.checker.getSymbolAtLocation(dep)?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
    if (sym.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias)) exported.push([String(key), sym]);
  });
  const sigs = new Map(exported.map(([name, sym]) => [name, L.fnSigsBySymbol.get(sym)]));
  if (exported.length === 0 || ![...sigs.values()].every((sig) => sig !== undefined)) return null;
  if ([...sigs.values()].every((sig) => sig!.params.every((p) => p.mode === "required"))) return null;
  const type = L.mapTypeOf(L.typeOf(ident));
  const shape = type?.kind === "record" ? L.shapes.get(type.shapeId) : undefined;
  if (type?.kind !== "record" || shape === undefined || shape.fields.length !== exported.length) return null;
  const loc = locOf(ident);
  const fields: { name: string; value: IrExpr }[] = [];
  for (const field of shape.fields) {
    const sig = sigs.get(field.name);
    if (sig === undefined || field.type.kind !== "func" || field.type.params.length !== sig.params.length) return null;
    const funcType: IrType = { kind: "func", params: sig.params.map((p) => p.type), ret: sig.returnType };
    L.requireExactArityValue(ident, ident, sig.params, funcType);
    L.noteEdge(sig.name);
    fields.push({ name: field.name, value: L.coerceInto(ident, { kind: "closure", fnName: sig.name, captures: [], type: funcType, loc }, field.type) });
  }
  let byDep = nsRecords.get(L);
  if (byDep === undefined) nsRecords.set(L, (byDep = new Map()));
  let slots = byDep.get(dep);
  if (slots === undefined) {
    const tag = (L.fileTag.get(dep) ?? "").replace(/^%/, "") || "e.";
    slots = { value: `%g.${tag}%nsrec`, built: `%g.${tag}%nsrecbuilt` };
    byDep.set(dep, slots);
    L.globalsList.push({ id: slots.value, name: "%nsrec", type, mutable: true });
    L.globalsList.push({ id: slots.built, name: "%nsrecbuilt", type: BOOL, mutable: true });
  }
  // One object per module, built at its first use as a value.
  const held: IrExpr = { kind: "varRef", localId: slots.value, type, loc };
  return {
    kind: "ternary",
    cond: { kind: "varRef", localId: slots.built, type: BOOL, loc },
    then: held,
    else_: {
      kind: "seqExpr",
      stmts: [
        { kind: "assign", localId: slots.value, value: { kind: "recordLit", fields, type, loc }, loc },
        { kind: "assign", localId: slots.built, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
      ],
      result: held,
      type,
      loc,
    },
    type,
    loc,
  };
}

/** The bare-identifier fence for namespace objects used as VALUES: the
 * namespace has no first-class runtime object here — members lower at
 * their qualified access sites. Ambient namespaces compile to Node's
 * ReferenceError instead when the use site's type maps (the object never
 * exists at runtime). Returns null when `ident` is not a namespace
 * reference at all. */
export function lowerNsIdentifierValue(L: Lowerer, ident: ts.Identifier): IrExpr | null {
  // The STATIC tier's `const ns = await import("./m.ts")` binding is a
  // module namespace with no runtime object, exactly like a
  // namespace-import binding — so it takes the SAME refusal here, with
  // the same advice, instead of the generic no-lowering fence a plain
  // variable with no storage would draw.
  {
    const bare = L.checker.getSymbolAtLocation(ident);
    if (bare !== undefined && L.dynNsModuleBindings.has(bare)) {
      L.unsupported(
        "SC1013",
        ident,
        `module namespace objects as first-class values (access '${ident.text}' members directly: ${ident.text}.<member>, or enumerate it: Object.keys(${ident.text}) folds to the export names)`,
        `the KEY SET is exact and compiles today — what has no compiled representation is the OBJECT: Node's namespace is exotic (a null prototype, the "Module" tag, one instance per module, and a [[Set]] that always fails), and a checked-dynamic object is none of those. A destructure at the import serves every other use: \`const { a, b } = await import("./m.ts")\``,
      );
    }
  }
  const sym = L.resolveValueSymbol(ident);
  if (!sym || !(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) {
    return null;
  }
  if (sym.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Function | ts.SymbolFlags.RegularEnum | ts.SymbolFlags.ConstEnum | ts.SymbolFlags.Variable)) {
    return null; // merged with a value declaration — its own paths and fences apply
  }
  const ambientRoot = ambientNsRootOf(L, ident);
  if (ambientRoot !== null) {
    const t = ambientUndefReadType(L, ident);
    if (t) return nsUndefRead(L, ambientRoot.text, ident, t);
  }
  if (L.isStdlibSymbol(sym)) return null; // stdlib namespaces keep their chokepoints
  // A MODULE namespace object as a first-class value (`import * as ns`
  // passed/stored/iterated): member accesses resolve statically, but the
  // object itself has no runtime representation — Node's frozen,
  // alphabetically-keyed namespace object is not materialized. Named
  // residual of the SC1013 lowering.
  {
    const nsDep = moduleNsSourceFileOf(L, ident);
    // The namespace OBJECT: the module's interned checked-dynamic namespace (one per module, so identity with an import() result holds).
    const memberRead = ts.isPropertyAccessExpression(ident.parent) && ident.parent.expression === ident; // `ns.x` resolves statically; only a VALUE use needs the object
    const nsRec = nsDep === null || memberRead ? null : nsRecordValueOf(L, ident, nsDep);
    if (nsRec !== null) return nsRec;
    const nsVal = nsDep === null || memberRead ? null : nsObjectValueOf(L, nsDep, locOf(ident));
    if (nsVal !== null) return nsVal;
  }
  if (moduleNsSourceFileOf(L, ident) !== null) {
    L.unsupported(
      "SC1013",
      ident,
      `module namespace objects as first-class values (access '${ident.text}' members directly: ${ident.text}.<member>, or enumerate it: Object.keys(${ident.text}) folds to the export names)`,
      `the KEY SET is exact and compiles today — what has no compiled representation is the OBJECT: Node's namespace is exotic (a null prototype, the "Module" tag, one instance per module, and a [[Set]] that always fails), and a checked-dynamic object is none of those`,
    );
  }
  // A DEFAULT import of a CommonJS module, which esModuleInterop types as
  // the module namespace: `import d from 'pkg'` then `d.A`. Node binds
  // `module.exports` and answers 11; this refuses. The refusal is real --
  // the namespace object is not materialized -- but the generic advice
  // below is FALSE here, and demonstrably so: `d.A` IS a direct member
  // access, so a reader who follows "access 'd' members directly" writes
  // the program they already wrote. (Its sibling, the namespace IMPORT of
  // a CommonJS module, is caught earlier now and says so in program.ts.)
  //
  // What is followable, compiled and run before it was written here: the
  // NAMED spelling `import { A } from 'pkg'` compiles and matches node,
  // because the named binding resolves to the twin's own storage and never
  // asks for a namespace object at all.
  if (defaultImportOfCjs(L, ident)) {
    L.unsupported(
      "SC1013",
      ident,
      `the default import of a CommonJS module as a value (esModuleInterop types '${ident.text}' as the module namespace, ` +
        `and Node binds module.exports there \u2014 use the named spelling instead: import { <member> } from '...')`,
    );
  }
  L.unsupported(
    "SC1090",
    ident,
    `namespace objects as first-class values (access '${ident.text}' members directly: ${ident.text}.<member>)`,
  );
}

/** `ident` is the DEFAULT-import binding of a module whose runtime half is
 * CommonJS -- the shape esModuleInterop types as a module namespace, so it
 * lands on the namespace-as-value fence with advice that cannot apply.
 *
 * A declaration file answers for its compiled twin, the same question
 * program.ts asks of a namespace import: what the module DOES is the
 * twin's business, never the .d.ts's. */
function defaultImportOfCjs(L: Lowerer, ident: ts.Identifier): boolean {
  // Ask the MODULE, not the binding. The binding spelling that got here is
  // whatever esModuleInterop typed as a namespace (a default import, or a
  // namespace import that program.ts did not catch); what decides whether
  // the advice below can be followed is the module's runtime FORMAT, and a
  // declaration file answers for its compiled twin.
  const seen = new Set<string>();
  for (const start of [L.checker.getSymbolAtLocation(ident), L.resolveValueSymbol(ident)]) {
    if (!start) continue;
    for (const d of L.checker.declarationsOf(start)) {
      let sf: ts.SourceFile | null = null;
      if (ts.isSourceFile(d)) {
        sf = d;
      } else if (ts.isImportClause(d) || ts.isNamespaceImport(d)) {
        const decl = ts.isImportClause(d) ? d.parent : d.parent.parent;
        if (ts.isImportDeclaration(decl) && ts.isStringLiteral(decl.moduleSpecifier)) {
          sf = resolveImport(L.program, decl.getSourceFile(), decl.moduleSpecifier.text);
        }
      }
      if (sf === null || seen.has(sf.fileName)) continue;
      seen.add(sf.fileName);
      const rt = sf.isDeclarationFile ? (L.declTwinSourceOf(sf) ?? sf) : sf;
      if (isCjsJsFile(rt)) return true;
    }
  }
  return false;
}
