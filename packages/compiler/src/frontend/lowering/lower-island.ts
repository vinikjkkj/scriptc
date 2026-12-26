/* Island-boundary lowering: jsval marshaling into the island (jsvalIn and
 * its boundary fences), island-expression detection, the island method-call
 * surface (Math and number/string methods under --dynamic), and the npm
 * package boundary fences for node_modules-declared symbols. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { STATS_T, BOOL, DYN, F64, IrExpr, IrStmt, IrType, JSVAL, MAX_ISLAND_CALLBACK_ARITY, STRING, URL_T, VOID, arrayOf, canBoxFuncIntoDyn, canMarshalTypedFuncIntoIsland, funcOf, islandPromisePayloadTag, isUnitType, typeEquals } from "../../ir/nodes.js";
import { ISLAND_SURFACE, IslandFnEntry, STATIC_MATH_CONSTS, STATIC_MATH_FNS, boundaryIntoIslandMsg } from "./surfaces.js";
import { namespaceExportStubAdvice, requiresDynamicApiDiag, requiresDynamicPackageDiag } from "../../diagnostics/diagnostic.js";
import { contextImportFiles, contextImportPattern, orderedImportsOf } from "../program.js";
import { boundedImportSpecs, npmPackageOfSpec, packageInstalledFrom, resolveProjectImportSf7, canonicalBuiltinModule, isModuleExportsAccess, cjsExportAssignmentOf, cjsExportDiscardReason, cjsExportTargetLiteral, cjsHiddenAccessorExport, cjsInsertionOrderOf, dynamicImportSpecOf, isCjsJsFile, locOf, npmPackageNameOf, npmStaticDepSf7, provenanceTwinDepSf7, requireSpecOf, resolveImport } from "../program.js";
import { isProvenanceSpecifier, provenanceInstalledCounterpart } from "../provenance-registry.js";
import { runtimePackageOfTypesPackage } from "../shared.js";
import { isRelativeSpecifier } from "../shared.js";
import { dynamicImportModuleTargetOf, dynamicImportProgramTargetOf, staticDynImportBindingShape } from "./lower-modules.js";
import { declaredFnValueType, nodeSqliteValueOf, pureReemittable } from "./lower-exprs.js";
import { untypedGenericValue } from "./lower-calls.js";
import { isEsModuleStamp } from "./lower-stmts.js";
import { liveBagRef, liveTwinOf } from "./cjs-live-exports.js";
import { cjsLexedExportsOf, cjsLexerVisibleNames } from "../cjs-lexer.js";
import * as nodePath from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { moduleNsStarExports } from "./lower-namespaces.js";
import { PoisonError, dynUndefinedExpr, newFnCtx, own, referencedValueSymbol } from "./lowerer.js";

/** True iff the checker's type for this node maps to jsval ('any') —
   * the island test in front of every engine-op lowering (receivers,
   * callees, assignment targets). ALSO true for an identifier bound to an
   * island-HANDLE local whose declared type says otherwise (`const {
   * readFileSync } = await import("fs")` — the binding's declared
   * function/Buffer type never held the value; the handle is the value's
   * only story), so its uses dispatch to engine ops instead of
   * re-reporting the declared type. The one exclusion is promise-mapped
   * declared types: a package promise held as a handle keeps its existing
   * checker-driven dispatch (the await/.catch bridge lowerings own it). */
  export function isIslandExpr(L: Lowerer, node: ts.Expression): boolean {
    const mapped = L.mapTypeOf(L.typeOf(node));
    if (mapped?.kind === "jsval") return true;
    if (mapped?.kind !== "promise" && ts.isIdentifier(node)) {
      const local = L.peekLocal(node);
      if (local?.type.kind === "jsval") return true;
      // File-scope handle bindings (a module global slotted jsval by the
      // island-pattern or unchecked-overload rules) take the same rule as
      // locals: the handle is the value's only story.
      if (!local && L.globalOf(node)?.type.kind === "jsval") return true;
    }
    return false;
  }

/** Marshal a static value into the island (--dynamic): primitives by
   * value, JSON-safe composites as a deep copy (the documented aliasing
   * divergence). Values with no island representation — closures, class
   * instances, promises, un-validated 'unknown' — are rejected with the
   * boundary message. */
  export function jsvalIn(L: Lowerer, e: IrExpr, node: ts.Node): IrExpr {
    if (e.type.kind === "jsval") return e;
    // Bare unit literals (`undefined` / `null` in an 'any' slot): the
    // engine's own units — unit-typed expressions are literals (units have
    // no other producers), so dropping the operand loses nothing.
    if (isUnitType(e.type)) {
      return { kind: "jsOp", op: e.type.kind === "undefinedT" ? "undefLit" : "nullLit", args: [], type: JSVAL, loc: e.loc };
    }
    if (e.type.kind === "dyn") {
      // A CHECKED-DYNAMIC value entering the island: the dyn tree
      // deep-copies into engine values — exactly coerceToExpected's
      // jsval-IN rule (data kinds only; a dyn carrying a boxed
      // function/handle throws the catchable TypeError at runtime).
      return { kind: "jsMarshal", value: e, type: JSVAL, loc: e.loc };
    }
    // Closures cross INTO the island as host functions — THE package
    // callback pattern (`.action((a, b) => ...)`). Unannotated params stay
    // 'any' (contextual typing against package signatures) and pass through
    // as handles; TYPED params convert at call time through the validated-
    // exit machinery (strict primitives, JSON round-trip composites,
    // `T | undefined` taking the undefined arm for an absent argument), so
    // a conversion failure throws back into the island as a TypeError.
    // Anything outside both shapes gets the specific fix, not the generic
    // boundary recitation.
    if (
      e.type.kind === "func" &&
      !canMarshalTypedFuncIntoIsland(e.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      L.unsupported(
        "SC1090",
        node,
        `functions with this signature crossing into dynamically-executed code ` +
          `(a callback passed to a package/'any' API may take 'any' parameters — ` +
          `leave them unannotated so contextual typing keeps them 'any' — or parameters ` +
          `convertible at the boundary (number, string, boolean, JSON-safe ` +
          `records/arrays/unions, 'T | undefined'), and return 'any', void, number, ` +
          `string, boolean, a JSON-safe composite, or a Promise of the primitive kinds${
            e.type.kind === "func" && e.type.params.length > MAX_ISLAND_CALLBACK_ARITY
              ? `; at most ${MAX_ISLAND_CALLBACK_ARITY} parameters`
              : ""
          })`,
      );
    }
    // A STATIC promise crossing INTO the island: a real engine thenable
    // settled when the scriptc promise settles (the async-callback return
    // bridge, scr_jsval_from_promise) — the loadBuiltinPlugins cache
    // shape and the island Promise.all arm's static entries. Only
    // fulfillments in the bridge's payload domain cross; the rest keep
    // the boundary fence below with the promise type named.
    if (e.type.kind === "promise" && islandPromisePayloadTag(e.type.inner) !== null) {
      return { kind: "jsMarshal", value: e, type: JSVAL, loc: e.loc };
    }
    if (e.type.kind !== "func" && !L.boundarySafe(e.type)) {
      // A RegExp crossing INTO the island (`z.string().regex(/^a+$/)` —
      // the validation-pattern argument): the engine compiles its own
      // from source+flags. A fresh engine RegExp per marshal — identity
      // and lastIndex state do not cross (SEMANTICS.md). Only literal
      // and pure-read spellings lower (the rebuild reads the operand
      // twice); computed regex values keep the boundary fence.
      if (e.type.kind === "regex") {
        const re = islandRegexpOf(e);
        if (re) return re;
      }
      // jsval-BEARING composites (an `any[]` value, a record holding one)
      // have no JSON marshal but an honest per-field/per-element island
      // construction — the same lift the implicit coercion path uses.
      if (L.jsvalLiftable(e.type)) return L.jsvalLiftExpr(e, e.loc);
      L.unsupported("SC1090", node, boundaryIntoIslandMsg(L.fmt(e.type)));
    }
    return { kind: "jsMarshal", value: e, type: JSVAL, loc: e.loc };
  }

/** A static RegExp value as a fresh ENGINE RegExp — `new RegExp(source,
   * flags)` in the island, the pattern TEXT crossing (both worlds compile
   * the ES-spec grammar). Literals rebuild from their own pattern/flags;
   * pure reads (a regex-typed binding) read the source/flags intrinsics —
   * the rebuild emits the operand twice, so effectful producers return
   * null into the caller's boundary fence. */
  export function islandRegexpOf(e: IrExpr): IrExpr | null {
    if (e.type.kind !== "regex") return null;
    const loc = e.loc;
    let src: IrExpr;
    let flags: IrExpr;
    if (e.kind === "regexLit") {
      src = { kind: "strLit", value: e.pattern, type: STRING, loc };
      flags = { kind: "strLit", value: e.flags, type: STRING, loc };
    } else if (pureReemittable(e)) {
      src = { kind: "regexIntrinsic", method: "source", receiver: e, args: [], type: STRING, loc };
      flags = { kind: "regexIntrinsic", method: "flags", receiver: e, args: [], type: STRING, loc };
    } else {
      return null;
    }
    const ctor: IrExpr = { kind: "jsOp", op: "globalGet", name: "RegExp", args: [], type: JSVAL, loc };
    return {
      kind: "jsOp",
      op: "construct",
      args: [
        ctor,
        { kind: "jsMarshal", value: src, type: JSVAL, loc },
        { kind: "jsMarshal", value: flags, type: JSVAL, loc },
      ],
      type: JSVAL,
      loc,
    };
  }

/** The gate on every ISLAND_SURFACE lowering: under --dynamic the caller
   * proceeds to engine ops; without it the use site is a per-site SC2012
   * (poison-recovered, so every site in the program reports — and the
   * coverage report groups them under "runs with --dynamic"). */
  export function requireDynamicApi(L: Lowerer, feature: string, node: ts.Node): void {
    if (L.dynamic) return;
    L.pushDiag(requiresDynamicApiDiag(feature, locOf(node)));
    throw new PoisonError();
  }

/** Resolves an identifier to an island-backed ambient GLOBAL function
   * (parseFloat, isFinite). Provenance, not name: the
   * symbol's declaration must live in the ambient file, so a user function
   * named `parseFloat` never matches. */
  export function islandGlobalFnOf(L: Lowerer, ident: ts.Identifier): IslandFnEntry | null {
    const entry = own(ISLAND_SURFACE.globals, ident.text);
    if (!entry) return null;
    const symbol = L.resolveValueSymbol(ident);
    if (!symbol || !L.isStdlibSymbol(symbol)) return null;
    return entry;
  }

/** USER-code `fetch(url)` / `fetch(url, init)` — the island-backed ambient
   * global (provenance, not the name: a user's own `fetch` never matches).
   * The engine's own fetch executes (the same one embedded npm code calls —
   * scr_fetch.c over the native net/tls stack): the url marshals in (strings; template
   * results), an init OBJECT LITERAL builds natively in the island through
   * the existing 'any'-contextual literal path (RequestInit maps to jsval,
   * so field values marshal individually and an AbortSignal handle passes
   * straight through), and the engine's promise bridges to a static
   * `promise of jsval` (jsBridgePromise) — `await fetch(...)` parks the
   * fiber like any await and resumes with the Response HANDLE. Member
   * reads/calls on the handle are engine ops; typed extraction happens at
   * the user's narrowing sites through the validated-exit machinery.
   * Without --dynamic every call site is its own SC2012. Null for
   * anything that isn't THE ambient fetch, so lowerCall keeps trying. */
  export function lowerFetchCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
    const callee = call.expression;
    if (!ts.isIdentifier(callee) || callee.text !== "fetch") return null;
    if (L.chainBlocked(call)) return null;
    const symbol = L.resolveValueSymbol(callee);
    if (!symbol || !L.isStdlibSymbol(symbol)) return null;
    if (call.arguments.length < 1 || call.arguments.length > 2) return null;
    L.requireDynamicApi("'fetch'", call);
    const loc = locOf(call);
    const fetchFn: IrExpr = { kind: "jsOp", op: "globalGet", name: "fetch", args: [], type: JSVAL, loc };
    // Init OBJECT LITERALS build natively in the island (the general
    // 'any'-contextual literal path can't claim them: the optional param's
    // contextual type is `RequestInit | undefined`, a union) — field
    // values marshal individually, so an AbortSignal HANDLE passes
    // through and dashed header keys ("content-type") are plain engine
    // property names. Non-literal inits marshal as a whole (JSON-safe
    // records; a signal field inside one fences with the boundary rule).
    const args = call.arguments.map((a) =>
      ts.isObjectLiteralExpression(a) ? lowerIslandObjectLiteral(L, a) : L.jsvalIn(L.lowerExpr(a), a),
    );
    const raw: IrExpr = { kind: "jsOp", op: "callFn", args: [fetchFn, ...args], type: JSVAL, loc };
    return { kind: "jsBridgePromise", value: raw, type: { kind: "promise", inner: JSVAL }, loc };
  }

/** The program's OWN module a STATIC-tier dynamic `import()` names, or
   * null. Relative specifiers, '#' project aliases and self-names all
   * route through the same two resolvers the collection pass uses (the
   * checker's module symbol for a literal; the program resolver for a
   * folded constant), so this answers exactly the set the fall-through
   * arm below would otherwise hand to requireDynamicApi. Builtins and
   * declaration files answer null — their own arms own them.
   *
   * A BARE specifier can land here too, and deliberately: a
   * --provenance-sources package resolves to a real program source file
   * through the checker's module symbol, so `import("@zapo-js/store-sqlite")`
   * names a program module the same way `import("./m.ts")` does. It is
   * NOT served today, because the module-order walk reaches its deps
   * through dynamicImportProgramTargetOf, which takes relative
   * specifiers only — so the dep has no %init and
   * dynImportBindingDeclOf answers null for it. What the site gets from
   * the message tree below is the accurate reason ("not part of the
   * compiled module graph") and advice that works (import it
   * statically), rather than the blanket engine refusal. Teaching the
   * order walk this same resolver would serve those sites too; that is
   * a separate change, with a separate subgraph to compile. */
  export function dynImportOwnModuleOf(L: Lowerer, call: ts.CallExpression): ts.SourceFile | null {
    if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
    if (call.arguments.length !== 1) return null;
    const arg = call.arguments[0];
    if (arg === undefined) return null;
    const spec = dynamicImportSpecOf(L.checker, arg);
    if (spec === null) return null;
    if (ts.isStringLiteralLike(arg)) {
      const modSym = L.checker.getSymbolAtLocation(arg);
      for (const d of modSym ? L.checker.declarationsOf(modSym) : []) {
        if (ts.isSourceFile(d) && !d.isDeclarationFile) return d;
      }
    }
    return dynamicImportProgramTargetOf(L.program, call.getSourceFile(), spec, !L.dynamic);
  }

/** `const p = await import("node:path")` / `import("fs")`: a const IDENTIFIER bound to the awaited import() of a supported Node builtin. The binding is
 * alias plumbing exactly like `import * as p from "node:path"` (member calls and reads route through the builtin tables); returns the canonical
 * builtin module name, or null. */
export function builtinImportAwaitSpecOf(decl: ts.VariableDeclaration): string | null {
  if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return null;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isAwaitExpression(init)) return null;
  let call: ts.Expression = init.expression;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  if (!ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword || call.arguments.length !== 1) return null;
  const arg = call.arguments[0]!;
  if (!ts.isStringLiteralLike(arg)) return null;
  return canonicalBuiltinModule(arg.text);
}

/** The statements of a builtin import binding: nothing to load, only Node's job count before the `await` resumes (measured: 11 jobs for a builtin
 * the program has not loaded, 8 once a static import of it has). */
export function builtinImportBindingStmts(L: Lowerer, decl: ts.VariableDeclaration, loc: IrExpr["loc"]): IrStmt[] {
  const mod = builtinImportAwaitSpecOf(decl);
  let loaded = false;
  for (const sf of L.program.getSourceFiles()) {
    if (loaded) break;
    if (sf.isDeclarationFile) continue;
    for (const st of sf.statements) {
      if ((ts.isImportDeclaration(st) || ts.isImportEqualsDeclaration(st))) {
        const s = ts.isImportDeclaration(st) ? (ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null)
          : ts.isExternalModuleReference(st.moduleReference) && ts.isStringLiteral(st.moduleReference.expression) ? st.moduleReference.expression.text : null;
        if (s !== null && canonicalBuiltinModule(s) === mod) { loaded = true; break; }
      }
    }
  }
  const n = loaded ? 8 : 11;
  return Array.from({ length: n }, (): IrStmt => ({
    kind: "exprStmt",
    expr: { kind: "awaitExpr", value: { kind: "intrinsic", name: "promise.resolve", args: [], type: { kind: "promise", inner: VOID }, loc }, type: VOID, loc },
    loc,
  }));
}

/** `import("./m.ts", { with: { type: "json" } })`: Node 24 (type stripping) does not reject it, it evaluates the module a SECOND time into a separate
 * instance with its own state, and which instance a later plain import() answers depends on the order of the calls (measured on v24.15.0). A second
 * evaluation of a module's storage has no representation in a compiled program (module state is one set of globals), so the build refuses. */
function refuseTsJsonAttribute(L: Lowerer, call: ts.CallExpression): never {
  return L.unsupported(
    "SC1090",
    call,
    "dynamic import() of a TypeScript module with a json import attribute (Node evaluates the module a second time into a separate instance, which a compiled program's single set of module globals cannot hold)",
    "drop the attribute for a TypeScript module, or import a .json file",
  );
}

/** The import attribute of an `import(spec, { with: { type: "json" } })` call: "json", or null when there is no second argument. Anything else
 * (another attribute or type, a non-literal options object) is a compile-time refusal. */
function importAttributeOf(L: Lowerer, call: ts.CallExpression): "json" | null {
  const opts = call.arguments[1];
  if (opts === undefined) return null;
  if (ts.isObjectLiteralExpression(opts) && opts.properties.length === 1) {
    const w = opts.properties[0]!;
    if (ts.isPropertyAssignment(w) && ts.isIdentifier(w.name) && w.name.text === "with" && ts.isObjectLiteralExpression(w.initializer) && w.initializer.properties.length === 1) {
      const ty = w.initializer.properties[0]!;
      if (ts.isPropertyAssignment(ty) && (ts.isIdentifier(ty.name) || ts.isStringLiteral(ty.name)) && ty.name.text === "type" && ts.isStringLiteralLike(ty.initializer) && ty.initializer.text === "json") return "json";
    }
  }
  L.unsupported("SC1090", call, "dynamic import() with import attributes other than the literal `{ with: { type: \"json\" } }`");
}

/** Does `decl` (a `const ns = await import(...)` identifier binding) have a use that needs the namespace OBJECT: anything but `ns.member` and
 * `Object.keys(ns)`, or an export of the binding (its uses are then outside this file)? */
function namespaceBindingUsedAsValue(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  const stmt = decl.parent.parent;
  if (ts.isVariableStatement(stmt) && (stmt.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return true;
  const inHoistedFunction = (n: ts.Node): boolean => {
    for (let q: ts.Node | undefined = n.parent; q !== undefined && !ts.isSourceFile(q); q = q.parent) if (ts.isFunctionDeclaration(q)) return true;
    return false;
  };
  const names: ts.Identifier[] = [];
  if (ts.isIdentifier(decl.name)) names.push(decl.name);
  else if (ts.isObjectBindingPattern(decl.name)) for (const el of decl.name.elements) { const nm = el.name; if (nm !== undefined && ts.isIdentifier(nm)) names.push(nm); }
  const identifierBinding = ts.isIdentifier(decl.name);
  let used = false;
  for (const name of names) {
    const sym = L.checker.getSymbolAtLocation(name);
    if (sym === undefined) continue;
    ts.walkPreorder(decl.getSourceFile(), (n: ts.Node) => {
      if (used || n === name || !ts.isIdentifier(n) || n.text !== name.text) return;
      if (L.checker.getSymbolAtLocation(n) !== sym) return;
      // A read from a hoisted function declaration has no alias plumbing to resolve through: the binding needs storage.
      if (inHoistedFunction(n)) { used = true; return; }
      if (!identifierBinding) return;
      const p = n.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === n) return;
      if (ts.isCallExpression(p) && p.arguments.length === 1 && p.arguments[0] === n && ts.isPropertyAccessExpression(p.expression) &&
          ts.isIdentifier(p.expression.expression) && p.expression.expression.text === "Object" && p.expression.name.text === "keys") return;
      used = true;
    });
  }
  return used;
}

/** `const ns = await import("./m.ts")` / `const { a, b } = await
   * import("./m.ts")` over one of the program's OWN modules, in a STATIC
   * build: the two spellings the static tier serves, and the ONLY two.
   *
   * The declaration is ALIAS PLUMBING with no storage — exactly the
   * shape a top-level `const { x } = require("./m")` already takes
   * (lowerOneVarDecl's require arm): the bindings resolve through
   * resolveValueSymbol to the exporter's own symbols, so a class comes
   * out a CLASS and `new ServerRpc()` is the same construction a static
   * `import { ServerRpc }` compiles, and `ns.<member>` is the same
   * member read a static `import * as ns` compiles. What the statement
   * leaves behind is the module's EVALUATION: one microtask park (Node
   * evaluates a dynamically-imported module after the importer's
   * synchronous code, never at the site) and then the dep's guarded
   * %init.
   *
   * What this deliberately does NOT do is materialize a namespace
   * OBJECT. Node's is exotic — null prototype, "Module" toStringTag,
   * one instance per module, a [[Set]] that always fails — and the
   * static tier has no such value; the identifier paths already refuse a
   * static `import * as ns` used as a first-class value (SC1013) and
   * this binding inherits that refusal by construction, which is why
   * `typeof ns` and passing `ns` along stay refused instead of
   * answering something Node does not.
   *
   * Null for every other shape (a bare `import()` expression, `.then()`,
   * `let`, a default/rest/renamed-to-pattern binding element) — the
   * caller keeps the fence. */
  export function dynImportBindingDepOf(
    L: Lowerer,
    decl: ts.VariableDeclaration,
  ): { dep: ts.SourceFile; call: ts.CallExpression } | null {
    if (L.dynamic) return null; // --dynamic keeps the engine's namespace object
    const init = decl.initializer;
    if (init === undefined || !ts.isAwaitExpression(init)) return null;
    const call = init.expression;
    if (!ts.isCallExpression(call)) return null;
    const list = decl.parent;
    if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return null;
    if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
    if (call.arguments.length !== 1) return null;
    const arg = call.arguments[0];
    if (arg === undefined) return null;
    const spec = dynamicImportSpecOf(L.checker, arg);
    if (spec === null) return null;
    // A FOLDED constant specifier types the import() as `any` (the checker pins no module), so the binding has no namespace symbol to alias:
    // the ordered namespace builder serves it as a checked-dynamic value.
    if (!ts.isStringLiteralLike(arg)) return null;
    // A namespace binding used as a VALUE (passed, stored, spread, compared, iterated) needs the object: the ordered builder serves it. Alias
    // plumbing keeps only the bindings whose every use is a member read (`ns.x`) or `Object.keys(ns)`, which resolve to the exporter's own storage.
    if (namespaceBindingUsedAsValue(L, decl)) return null;
    if (ts.isIdentifier(decl.name)) {
      // A plain binding is the `import * as ns` equivalence.
    } else if (ts.isObjectBindingPattern(decl.name)) {
      const ok = decl.name.elements.every(
        (el) =>
          !el.dotDotDotToken &&
          el.initializer === undefined &&
          el.name !== undefined &&
          ts.isIdentifier(el.name) &&
          (el.propertyName === undefined || ts.isIdentifier(el.propertyName)),
      );
      if (!ok) return null;
    } else {
      return null;
    }
    // The SERVING resolver is the module-ORDER walk's own
    // (dynamicImportProgramTargetOf), never the wider one the message tree
    // uses: a dep the order did not append has no %init, and serving a
    // declaration whose module never evaluates would be worse than
    // refusing it.
    const dep = dynamicImportModuleTargetOf(L.program, call.getSourceFile(), spec);
    if (dep === null || dep === L.entry) return null;
    return { dep, call };
  }

/** The same predicate one phase later, when the module tables exist.
   *
   * The split is not cosmetic: collectProgram (and so collectGlobals) runs
   * BEFORE prepareModuleInits, so initNameOf and asyncInitFiles are EMPTY
   * while file-scope globals are being collected. Consulting them there
   * answered "cannot serve" for every top-level declaration, which gave
   * the binding storage, which then made the statement lowering refuse
   * because storage existed — a served shape that worked inside a
   * function and silently did not at file scope. collectGlobals asks the
   * question it can answer at its phase (shape, and the order walk's own
   * resolver, so the two agree by construction); the statement lowering
   * adds the two facts that only exist later. */
  export function dynImportBindingDeclOf(
    L: Lowerer,
    decl: ts.VariableDeclaration,
  ): { dep: ts.SourceFile; call: ts.CallExpression } | null {
    const found = dynImportBindingDepOf(L, decl);
    if (found === null) return null;
    // A module whose init is ASYNC (top-level await in the dep: its
    // evaluation is a promise, and rooting that promise the way a cycle
    // needs has no static twin yet), and one that never joined the
    // compiled graph. Each keeps its own message at the import
    // expression (lowerDynamicImportCall).
    if (L.asyncInitFiles.has(found.dep)) return null;
    if (L.initNameOf.get(found.dep) === undefined) return null;
    return found;
  }

/** The statements a served STATIC-tier `const ... = await import("./m")`
   * declaration leaves behind, and the binding registrations that make
   * its names resolve — or null when this particular declaration cannot
   * be served after all, in which case the caller falls through to the
   * ordinary variable path and the import expression keeps its fence.
   *
   * (dynImportBindingDeclOf already ruled out the modules the tier
   * cannot serve at all; what can still answer null here is a binding
   * NAME that does not resolve to an export of the dep, or one that
   * already owns storage. Either way nothing is emitted: a declaration
   * that evaluated the module and then fenced at its reads would give
   * two answers for one statement.) */
  export function dynImportBindingStmts(
    L: Lowerer,
    decl: ts.VariableDeclaration,
    dep: ts.SourceFile,
    call: ts.CallExpression,
  ): IrStmt[] | null {
    const initName = L.initNameOf.get(dep);
    if (initName === undefined) return null; // dynImportBindingDeclOf already checked
    const loc = locOf(call);

    // The names first: a declaration whose every binding cannot be
    // routed must leave NOTHING behind, or the module would evaluate and
    // the reads would then fence — two answers for one statement.
    const pending: [ts.Symbol, ts.Symbol][] = [];
    if (ts.isObjectBindingPattern(decl.name)) {
      const modSym = L.checker.getSymbolAtLocation(dep);
      const table = new Map<string, ts.Symbol>();
      modSym?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
        const n = String(key);
        if (!n.startsWith("__") && n !== "export=") table.set(n, sym);
      });
      // `export *` re-exports are not in the own table; the namespace
      // sees them and so must a destructure off it.
      const star = moduleNsStarExports(L, dep);
      if (star.unresolved !== null) return null;
      for (const [n, sym] of star.entries) if (!table.has(n)) table.set(n, sym);
      for (const el of decl.name.elements) {
        if (el.name === undefined) return null;
        const exportName = (el.propertyName ?? el.name) as ts.Identifier;
        const local = L.checker.getSymbolAtLocation(el.name);
        const exported = table.get(exportName.text);
        if (local === undefined || exported === undefined) return null;
        pending.push([local, exported]);
      }
    }

    const nameSym = ts.isIdentifier(decl.name) ? L.checker.getSymbolAtLocation(decl.name) : undefined;
    if (ts.isIdentifier(decl.name) && nameSym === undefined) return null;
    // A binding that ALREADY owns storage (a module-level global the
    // collect pass registered before this arm existed for it) would have
    // two homes; refuse rather than leave one of them unwritten.
    if (nameSym !== undefined && L.globalsBySymbol.has(nameSym)) return null;
    for (const [local] of pending) if (L.globalsBySymbol.has(local)) return null;

    if (nameSym !== undefined) L.dynNsModuleBindings.set(nameSym, dep);
    for (const [local, exported] of pending) L.dynNsBindings.set(local, exported);

    const evalFn = dynEvalOnceOf(L, dep, initName, loc);
    // `await Promise.resolve()`: one microtask park, so the module body
    // runs on the continuation of the importer's synchronous code —
    // Node's evaluation point — and not inline at the site.
    const park: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "awaitExpr",
        value: { kind: "intrinsic", name: "promise.resolve", args: [], type: { kind: "promise", inner: VOID }, loc },
        type: VOID,
        loc,
      },
      loc,
    };
    const init: IrStmt = {
      kind: "exprStmt",
      expr: { kind: "call", callee: evalFn, args: [], type: VOID, loc },
      loc,
    };
    return [park, init];
  }

/** The once-only EVALUATION of a module reached through a served static
   * `import()`, as a synthesized function shared by every site
   * (`%dyneval.<tag>`).
   *
   * It exists for one cell the guarded %init alone gets WRONG, and gets
   * wrong in the shipping --dynamic lane too (measured on v25.9.0 against
   * a module whose body throws): Node remembers a module that threw while
   * evaluating and rejects EVERY later import() of it with the same
   * error, while %loaded only records "ran" — so the second import
   * returned a half-initialized namespace, at exit 0, with the program's
   * own catch never firing. A latch set BEFORE the init call and cleared
   * after needs no stored error to see that: a set latch on entry means
   * the previous evaluation left through the exception edge.
   *
   * The refusal it raises is a DIVERGENCE, not a fix — Node's answer
   * is the original error and this build does not carry it. What it buys
   * is that the wrong value never reaches the program.
   *
   * A re-entrant call (a dynamic import cycle) reads the same latch and
   * takes the same refusal: Node answers a partially-initialized
   * namespace there, which this tier equally cannot build. */
/** A module's file name without its directory — the refusal above names
   * the module, and an absolute path would make the program's own output
   * depend on where the build ran. */
  function baseNameOf(fileName: string): string {
    const cut = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
    return cut < 0 ? fileName : fileName.slice(cut + 1);
  }

  function dynEvalOnceOf(L: Lowerer, dep: ts.SourceFile, initName: string, loc: IrExpr["loc"]): string {
    const cached = L.dynEvalOnce.get(dep);
    if (cached !== undefined) return cached;
    const rawTag = L.fileTag.get(dep) ?? "";
    const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
    const name = `%dyneval.${tag}`;
    L.dynEvalOnce.set(dep, name);
    const flagId = `%g.${tag}%dynentered`;
    L.globalsList.push({ id: flagId, name: "%dynentered", type: BOOL, mutable: true });
    L.noteEdge(initName);
    const flag: IrExpr = { kind: "varRef", localId: flagId, type: BOOL, loc };
    const boolLit = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
    L.liftedFns.push({
      name,
      params: [],
      returnType: VOID,
      locals: [],
      // No `captures` key at all: this function is CALLED BY NAME, and a
      // captures array (even an empty one) marks a function as a lifted
      // CLOSURE, which both backends refuse to call directly.
      body: [
        {
          kind: "if",
          cond: flag,
          then: [
            {
              // CENSUS: a runtime fence with no `[SCxxxx at file:line]` of
              // its own — attributed by host name (`%dyneval.<tag>`).
              kind: "runtimeFence",
              code: "SC1090",
              message:
                `re-importing '${baseNameOf(dep.fileName)}' after an evaluation of it did not ` +
                `COMPLETE: Node remembers a module whose body threw and rejects every later ` +
                `import() of it with that same error (and answers a partially-initialized ` +
                `namespace for a re-entrant one). This build carries neither, and the ` +
                `namespace it could build here is the half-initialized one — so it refuses ` +
                `instead of answering that at exit 0. Move the work that can throw out of the ` +
                `module body into an exported function and call it: the failure then belongs ` +
                `to the call, the module evaluates once, and re-importing it is ordinary`,
              loc,
            },
          ],
          else_: null,
          loc,
        },
        { kind: "assign", localId: flagId, value: boolLit(true), loc },
        { kind: "exprStmt", expr: { kind: "call", callee: initName, args: [], type: VOID, loc }, loc },
        { kind: "assign", localId: flagId, value: boolLit(false), loc },
      ],
      loc,
    });
    return name;
  }

/** Dynamic `import(spec)` — the island's module system at a USER site.
   * Under --dynamic the call lowers to island.importDyn(key): the engine
   * loads the module (embedded npm graph, a shipped local .js/.mjs the
   * build embedded, or a builtin shim — collectDynamicImports resolved and
   * embedded the specifier at collection time) and answers an ENGINE
   * promise of the namespace object, bridged to a static
   * `Promise<jsval>` (jsBridgePromise, the fetch precedent) — so `await
   * import(x)` parks the fiber and resumes with the namespace HANDLE, and
   * a load/evaluation failure crosses as a catchable rejection, exactly
   * where Node puts it. Specifiers must be string literals: the module
   * graph is a BUILD-time artifact — a runtime-computed name has nothing
   * to embed, and the fence says so. Static builds report the per-site
   * SC2012. Null for anything that isn't `import(...)`. */
  export function lowerDynamicImportCall(L: Lowerer, call: ts.CallExpression, known?: string): IrExpr | null {
    if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
    const loc = locOf(call);
    const arg = call.arguments[0];
    // Literals and const-propagated string-LITERAL types both name the
    // module (dynamicImportSpecOf — the named-constant idiom); genuinely
    // computed specifiers keep the fence.
    const spec = known ?? (arg === undefined ? null : dynamicImportSpecOf(L.checker, arg));
    // A JSON file (the specifier ends in .json and names a file next to the importer): `with { type: "json" }` resolves `{ default: <parsed> }`, no
    // attribute rejects with ERR_IMPORT_ATTRIBUTE_MISSING, as Node does.
    // The json attribute on a module that is not JSON: Node rejects ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE.
    if (!L.dynamic && spec !== null && !spec.endsWith(".json") && call.arguments.length === 2 && (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/"))) {
      const absMod = nodePath.resolve(nodePath.dirname(call.getSourceFile().fileName), spec);
      if (existsSync(absMod) && importAttributeOf(L, call) === "json") {
        if (/\.m?ts$/.test(absMod)) refuseTsJsonAttribute(L, call);
        return {
          kind: "call",
          callee: importRejectFnOf(L, loc, true),
          args: [
            { kind: "strLit", value: "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE", type: STRING, loc },
            { kind: "strLit", value: `Module "${pathToFileURL(absMod).href}" is not of type "json"`, type: STRING, loc },
            { kind: "strLit", value: "", type: STRING, loc },
          ],
          type: { kind: "promise", inner: DYN },
          loc,
        };
      }
    }
    if (!L.dynamic && spec !== null && spec.endsWith(".json") && (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/")) && call.arguments.length <= 2) {
      const absJson = nodePath.resolve(nodePath.dirname(call.getSourceFile().fileName), spec);
      if (existsSync(absJson)) {
        const attr = importAttributeOf(L, call);
        const promiseT: IrType = { kind: "promise", inner: DYN };
        if (attr === "json") return { kind: "call", callee: jsonImportFnOf(L, absJson, loc), args: [], type: promiseT, loc };
        const rej = importRejectFnOf(L, loc, true);
        return {
          kind: "call",
          callee: rej,
          args: [
            { kind: "strLit", value: "ERR_IMPORT_ATTRIBUTE_MISSING", type: STRING, loc },
            { kind: "strLit", value: `Module "${pathToFileURL(absJson).href}" needs an import attribute of "type: json"`, type: STRING, loc },
            { kind: "strLit", value: "", type: STRING, loc },
          ],
          type: promiseT,
          loc,
        };
      }
    }
    // STATIC tier, --npm-static: `import()` of an opted-in package is a
    // PROGRAM-MODULE load — no engine anywhere. The guarded %init runs AT
    // the site (a numbered-divergence-style snapshot: Node evaluates on
    // the microtask after the importer's synchronous code; here the
    // argument of the resolved promise evaluates synchronously), and the
    // namespace is a checked-dynamic OBJECT of the module's exports,
    // delivered through an already-resolved static promise. Exports with
    // no dyn crossing ride as trap functions that throw when USED — the
    // namespace still builds, exactly the island path's stance.
    if (!L.dynamic && spec !== null && call.arguments.length === 1) {
      /* STATIC tier, better-sqlite3: the ONE npm package the static lane
       * serves ITSELF, over the vendored SQLite amalgamation
       * (lower-sqlite.ts). A static `import` of it binds a compiler-known
       * surface and the island owns nothing (lower-modules' twin arm);
       * `import()` names the SAME package, so it answers the SAME
       * namespace, through an already-resolved promise. Every use of the
       * namespace is decided by TYPE, not by the value: `new
       * ns.default(path)` is claimed by its RESULT type (lowerSqliteNew
       * never lowers the callee), and `ns.default` as a VALUE is refused
       * by name — the same SC2020 a static `import * as` namespace gives
       * for the same spelling. What the value still has to get right is
       * everything a program can ask of the namespace OBJECT without
       * reading a member, which is the note on the literal below.
       *
       * The guard used to be the CHECKER's type and not our fold: only
       * `import("better-sqlite3")` — a STRING LITERAL — types as the
       * module namespace, and `import(CONST)`, the named-constant idiom
       * dynamicImportSpecOf accepts, does NOT (measured on typescript
       * 5.9.3 AND on the 7.0.2 checker this build uses: `import(SPEC)`
       * types as `any` for a `const SPEC = "better-sqlite3"`, and so does
       * `import(SPEC_LIT)` for a `declare const SPEC_LIT:
       * "better-sqlite3"`). The reason that mattered was that under `any`
       * none of the TYPE-DIRECTED machinery fires — the `new` site would
       * not be claimed and the namespace's members had no value behind
       * them — so a folded constant would have reached the namespace
       * VALUE for a construction the compiler never compiled.
       *
       * There is no type-directed machinery left to miss. The namespace's
       * exports are REAL VALUES now, `new ns.default(path)` on one of
       * them is an ordinary dyn construction, and the whole widened path
       * is measured cell for cell against a live better-sqlite3
       * (tests/fixtures/sqlite-value) — which is the path a folded
       * constant takes anyway, because `any` and `unknown` reach the same
       * dyn object. So the FOLD is the guard now, and the named-constant
       * idiom opens a database instead of rejecting with advice.
       *
       * zapo's store-sqlite is that idiom: `const BETTER_SQLITE3_MODULE =
       * 'better-sqlite3'` at connection.ts:45, imported at :300. The
       * rejection it used to get was swallowed by its own catch arm and
       * reported as `optional dependency "better-sqlite3" is not
       * installed`, which is a package-manager instruction for a package
       * the binary already contains. */
      // A specifier no loader takes (`bun:sqlite`, `node:nope`): Node rejects whatever is installed, and so does the binary.
      const scheme = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(spec)?.[1]?.toLowerCase();
      if (scheme !== undefined && scheme !== "data" && scheme !== "file" && canonicalBuiltinModule(spec) === null) {
        const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
        return {
          kind: "call",
          callee: importRejectFnOf(L, loc),
          args: [
            str(scheme === "node" ? "ERR_UNKNOWN_BUILTIN_MODULE" : "ERR_UNSUPPORTED_ESM_URL_SCHEME"),
            str(scheme === "node"
              ? `No such built-in module: ${spec}`
              : `Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. Received protocol '${scheme}:'`),
            str(""),
          ],
          type: { kind: "promise", inner: DYN },
          loc,
        };
      }
      // A package that is not installed where the importer sits: Node rejects, and so does the binary.
      const bare = npmPackageOfSpec(spec);
      if (
        bare !== null &&
        !isProvenanceSpecifier(spec) &&
        dynamicImportProgramTargetOf(L.program, call.getSourceFile(), spec) === null &&
        resolveProjectImportSf7(L.program, call.getSourceFile(), spec) === null &&
        !packageInstalledFrom(call.getSourceFile().fileName, bare)
      ) {
        const file = call.getSourceFile().fileName;
        const importer = provenanceInstalledCounterpart(file) ?? file;
        const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
        return {
          kind: "call",
          callee: importRejectFnOf(L, loc),
          args: [
            str("ERR_MODULE_NOT_FOUND"),
            str(`Cannot find package '${bare}' imported from ${L.targetPlatform === "win32" ? importer.replace(/\//g, "\\") : importer}`),
            str(""),
          ],
          type: { kind: "promise", inner: DYN },
          loc,
        };
      }
      if (canonicalBuiltinModule(spec) === "sqlite") {
        return { kind: "intrinsic", name: "promise.resolve", args: [nodeSqliteValueOf(1, loc)], type: { kind: "promise", inner: DYN }, loc };
      }
      if (spec === "better-sqlite3" && arg !== undefined) {
        // The namespace OBJECT, key for key. Node builds this one by
        // running cjs-module-lexer over the package's entry, so it is
        // three keys in this order — better-sqlite3's detected named
        // export, the default, and the `module.exports` alias the lexer
        // adds for a whole-export replacement. (That third key is NODE
        // VERSION dependent — v25 emits it, v22 does not — so the
        // recording it is pinned against names its Node; see the fixture.)
        //
        // Every read of a member as a VALUE is refused by name at its
        // type — but ONLY while the namespace still HAS that type. `let
        // loaded: unknown = await import("better-sqlite3")` widens it in
        // one step, and from there every read is a plain checked-dynamic
        // member access that no type-directed fence can claim. So what
        // these values answer is not a formality: it is the whole
        // boundary, for any program that stores the namespace before
        // using it (zapo's store-sqlite/src/connection.ts:301 declares
        // exactly that `let loaded: unknown`, and its
        // connection.ts:72-83 then probes it with `typeof`).
        //
        // Each of the three is a FUNCTION under Node — better-sqlite3's
        // entry is a whole-export replacement (`module.exports =
        // Database`), so the lexer's named export, the interop `default`,
        // and the `module.exports` alias are all the constructor or the
        // error class. They are REAL CALLABLES here (scr_sqlite_value.c,
        // through the two libCalls below), over the same entry points the
        // typed lowering calls, so the two lanes cannot answer
        // differently about the same database: `new ns.default(path)`
        // opens one, `db.prepare(sql)` prepares against it, and
        // `db.exec(a) === db` is true because exec answers the object it
        // was installed on. `default` and `module.exports` are ONE value
        // (the runtime's process singleton), which is what makes
        // `ns.default === ns["module.exports"]` true the way Node's
        // whole-export replacement makes it true.
        //
        // Three earlier cuts, and the first two were silent wrong
        // answers. An EMPTY object failed twice over: `Object.keys(ns)`
        // came back `[]` where Node says three, and `"default" in ns`
        // came back false. UNDEFINED-valued own properties fixed those
        // four cells and left a fifth broken — `typeof ns.default` read
        // "undefined" where Node reads "function", so the standard
        // optional-driver probe (`typeof candidate === 'function'`) took
        // the wrong arm and the program reported "invalid sqlite driver
        // export" at exit 0. TRAP functions (dynTrapFnValue, the
        // --npm-static namespace's stance one arm below) answered that
        // cell correctly and turned the USE into a named refusal — which
        // is honest, and still not a database. This arm is the database.
        const nsFn = (fn: "sqlite.ctorValue" | "sqlite.errorClassValue"): IrExpr => ({
          kind: "libCall",
          fn,
          args: [],
          type: DYN,
          loc,
        });
        const nsKey = (name: string, fn: "sqlite.ctorValue" | "sqlite.errorClassValue"): { key: IrExpr; value: IrExpr } => ({
          key: { kind: "strLit", value: name, type: STRING, loc },
          value: nsFn(fn),
        });
        const ns: IrExpr = {
          kind: "dynObjLit",
          // Node's namespace is [[Set]]-proof and [[Delete]]-proof; this
          // object is a snapshot, so a write to it would land nowhere.
          staticCopy: true,
          fields: [
            nsKey("SqliteError", "sqlite.errorClassValue"),
            nsKey("default", "sqlite.ctorValue"),
            nsKey("module.exports", "sqlite.ctorValue"),
          ],
          type: DYN,
          loc,
        };
        return {
          kind: "intrinsic",
          name: "promise.resolve",
          args: [ns],
          type: { kind: "promise", inner: DYN },
          loc,
        };
      }
      const dep = npmStaticDepSf7(L.program, call.getSourceFile(), spec) ?? provenanceTwinDepSf7(L.program, call.getSourceFile(), spec);
      const builder = dep !== null ? staticDynNsBuilderOf(L, dep, loc) : null;
      if (process.env["SCRIPTC_DYNNS_TRACE"]) {
        console.error(
          `[dynns] spec='${spec}' dep=${dep?.fileName ?? "null"} ` +
            `inOrder=${dep !== null && L.initNameOf.has(dep)} builder=${builder ?? "null"}`,
        );
      }
      if (builder !== null) {
        const ns: IrExpr = { kind: "call", callee: builder, args: [], type: DYN, loc };
        return { kind: "intrinsic", name: "promise.resolve", args: [ns], type: { kind: "promise", inner: DYN }, loc };
      }
      // An installed npm package with no static compilation in this build is a BUILD error: a rejection at run time would be a deferred
      // throw where Node loads the package. Own modules, builtins, '#' project aliases, and relative specifiers keep their compile fences.
      const litModSym = arg !== undefined && ts.isStringLiteralLike(arg) ? L.checker.getSymbolAtLocation(arg) : undefined;
      const ownModule =
        (litModSym !== undefined &&
          L.checker.declarationsOf(litModSym).some((d) => ts.isSourceFile(d) && !d.isDeclarationFile)) ||
        dynamicImportProgramTargetOf(L.program, call.getSourceFile(), spec) !== null;
      if (
        !ownModule &&
        !isRelativeSpecifier(spec) &&
        !spec.startsWith("#") &&
        !spec.startsWith("/") &&
        canonicalBuiltinModule(spec) === null
      ) {
        // better-sqlite3 no longer reaches here at all: the arm at the
        // top of this function takes every spelling whose specifier
        // FOLDS, literal or named constant, and a specifier that does not
        // fold has `spec === null` and never gets this far. The
        // spelling-specific advice this used to carry ("only through a
        // STRING LITERAL specifier") described a constraint that is gone,
        // and advice that names a rule the compiler no longer has is
        // worse than no advice.
        L.pushDiag({
          code: "SC1010",
          message:
            `import() of the installed package '${spec}' has no static compilation in this build ` +
            `(its namespace could not be built), and a static binary has no engine to load it with`,
          loc,
          milestone: "M4",
        });
        throw new PoisonError();
      }
    }
    // A STATIC build reaching an own-module import() here means the site
    // is not one of the two spellings the tier serves (or the module
    // itself cannot be served). The generic SC2012 named none of that,
    // and the advice a reader needs is different in each case — so it
    // is spelled per case, and every spelling below is one that compiles
    // and runs today.
    if (!L.dynamic) {
      const own = dynImportOwnModuleOf(L, call);
      if (own !== null) {
        const named = spec === null ? "the program's own module" : `'${spec}'`;
        const shown = spec === null ? '"./m.ts"' : `"${spec}"`;
        const positionServed = staticDynImportBindingShape(call);
        const why =
          !positionServed
            ? {
                what: `${named} in this position`,
                how:
                  `the static tier serves this import at a CONST binding, where the names ` +
                  `resolve to the module's own declarations (a class stays a class): ` +
                  `\`const ns = await import(${shown})\` for member reads and ` +
                  `Object.keys, or \`const { a, b } = await import(${shown})\` for named ` +
                  `exports. A namespace stored, passed on, or awaited anywhere else has no ` +
                  `static value to be — Node's namespace object is exotic and this build ` +
                  `materializes no stand-in for it`,
              }
            : own === L.entry
            ? {
                what: `the ENTRY module importing itself`,
                how:
                  `the entry's own body is already running or has run, so there is no evaluation ` +
                  `left to order — read the exports directly instead of importing the file that ` +
                  `declares them`,
              }
            : L.asyncInitFiles.has(own)
              ? {
                  what: `${named}, whose module graph uses TOP-LEVEL AWAIT`,
                  how:
                    `its evaluation is a promise, and rooting that promise the way a cycle needs ` +
                    `has no static form yet — import it statically, or move the top-level await ` +
                    `into an exported async function`,
                }
              : {
                  what: `${named}, which is not part of the compiled module graph`,
                  how: `import it statically so the build compiles it`,
                };
        // The NATIVE answer: an async builder (park, init, interned checked-dynamic namespace) called at the site.
        if (own !== null && !own.fileName.endsWith(".cts")) {
          const ordered = staticDynNsBuilderOf(L, own, loc, false, true);
          if (ordered !== null) {
            return { kind: "call", callee: ordered, args: [], type: { kind: "promise", inner: DYN }, loc };
          }
        }
        L.pushDiag({
          code: "SC2012",
          message: `'import()' of ${why.what} runs in the embedded dynamic engine, which this build does not include`,
          loc,
          milestone: "M4",
          hint: why.how,
        });
        throw new PoisonError();
      }
    }
    if (!L.dynamic && arg !== undefined && spec === null && call.arguments.length === 1) {
      const picked = lowerBoundedImport(L, call, arg);
      if (picked !== null) return picked;
    }
    if (!L.dynamic && arg !== undefined && spec === null && call.arguments.length >= 1 && call.arguments.length <= 2) {
      const computed = lowerComputedImport(L, call, arg, importAttributeOf(L, call));
      if (computed !== null) return computed;
    }
    L.requireDynamicApi("'import()'", call);
    if (arg === undefined || spec === null) {
      L.unsupported(
        "SC1090",
        call,
        "dynamic import() of computed specifiers (the module graph embeds at " +
          "build time — the specifier must be a string literal or a constant " +
          "whose type pins one)",
      );
    }
    if (call.arguments.length !== 1) {
      L.unsupported("SC1090", call, "dynamic import() with import attributes");
    }
    const res = L.dynImports.get(`${call.getSourceFile().fileName}\u0000${spec}`);
    if (!res) {
      // Collection walks every file before bodies lower, so a missing
      // entry is a lowerer bug, not user error.
      throw new Error(`lowerer bug: unresolved dynamic import '${spec}'`);
    }
    if (res.kind === "program-module") {
      return lowerOwnModuleImport(L, call, spec, ts.isStringLiteralLike(arg) ? arg : null);
    }
    if (res.kind !== "module") {
      throw new PoisonError(); // resolution failed — collection reported it
    }
    const raw: IrExpr = {
      kind: "libCall",
      fn: "island.importDyn",
      args: [{ kind: "strLit", value: res.key, type: STRING, loc }],
      type: JSVAL,
      loc,
    };
    return { kind: "jsBridgePromise", value: raw, type: { kind: "promise", inner: JSVAL }, loc };
  }

/** Dynamic `import()` of one of the program's OWN modules: the compiled
   * module's exports, marshaled into the engine as a namespace object.
   * The site lowers to `Promise.resolve().then(<builder>)` in the engine —
   * the builder is a synthesized compiled function (dynNsBuilderOf) that
   * runs on the engine MICROTASK, calls the target module's run-once %init
   * (Node's evaluation point for a module first reached through import():
   * after the importer's synchronous code, before the .then handlers), and
   * returns the exports object. Node differences (numbered divergences,
   * pinned in island.test.ts): the namespace is a SNAPSHOT taken when the
   * import resolves (Node's is live), a plain engine object (no Module
   * toStringTag, keys still sorted like Node's, each import minting a
   * fresh object where Node caches one), and exports with no island
   * representation (classes, generic functions, un-marshalable
   * signatures) cross as trap functions that throw a pointed TypeError
   * when USED — the namespace still builds, exactly like Node still
   * resolves it. */
  function lowerOwnModuleImport(L: Lowerer, call: ts.CallExpression, spec: string, litArg: ts.StringLiteralLike | null): IrExpr {
    const loc = locOf(call);
    let dep: ts.SourceFile | null = null;
    // Literal specifiers resolve through the checker's module symbol (the
    // historic route, self-name/#alias answers included); folded constants
    // have no module symbol at the argument, so the resolver answers.
    const modSym = litArg !== null ? L.checker.getSymbolAtLocation(litArg) : undefined;
    for (const d of (modSym ? L.checker.declarationsOf(modSym) : [])) {
      if (ts.isSourceFile(d) && !d.isDeclarationFile) {
        dep = d;
        break;
      }
    }
    if (dep === null) {
      dep = dynamicImportProgramTargetOf(L.program, call.getSourceFile(), spec);
    }
    if (dep !== null && (dep.fileName.endsWith(".cts") || isCjsJsFile(dep))) {
      L.unsupported(
        "SC1090",
        call,
        `dynamic import of the program's own CommonJS module '${spec}' ` +
          "(its namespace comes from module.exports through Node's CJS lexer, " +
          "which has no compiled story — require it, or import it statically)",
      );
    }
    const builder = dep !== null ? dynNsBuilderOf(L, dep, loc) : null;
    if (builder === null) {
      L.unsupported(
        "SC1090",
        call,
        `dynamic import of the program's own module '${spec}' ` +
          "(this module is not part of the compiled module graph — import it statically)",
      );
    }
    const promiseCtor: IrExpr = { kind: "jsOp", op: "globalGet", name: "Promise", args: [], type: JSVAL, loc };
    const resolved: IrExpr = { kind: "jsOp", op: "callMethod", name: "resolve", args: [promiseCtor], type: JSVAL, loc };
    const builderAsync = dep !== null && L.asyncInitFiles.has(dep);
    const builderFn: IrType & { kind: "func" } = {
      kind: "func",
      params: [],
      ret: builderAsync ? { kind: "promise", inner: JSVAL } : JSVAL,
    };
    const marshaled: IrExpr = {
      kind: "jsMarshal",
      value: { kind: "closure", fnName: builder, captures: [], type: builderFn, loc },
      type: JSVAL,
      loc,
    };
    const chained: IrExpr = { kind: "jsOp", op: "callMethod", name: "then", args: [resolved, marshaled], type: JSVAL, loc };
    return { kind: "jsBridgePromise", value: chained, type: { kind: "promise", inner: JSVAL }, loc };
  }

/** The namespace-BUILDER function for one program module, synthesized on
   * first demand and shared by every import() of that module (deterministic
   * name per file tag, so the discovery and emit passes agree). Body: the
   * module's guarded %init (skipped for the entry — it is running or ran),
   * then `return { <sorted exports> }` as an engine object. Null when the
   * module never joined the compiled graph (no %init exists — an empty
   * preflight order or a cycle the extension refused). */
  function dynNsBuilderOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"]): string | null {
    const cached = L.dynNsBuilders.get(dep);
    if (cached !== undefined) return cached;
    const initName = L.initNameOf.get(dep);
    if (initName === undefined) return null;
    const rawTag = L.fileTag.get(dep) ?? "";
    const name = `%dynns.${rawTag === "" ? "e." : rawTag.replace(/^%/, "")}`;
    L.dynNsBuilders.set(dep, name);
    const isAsync = L.asyncInitFiles.has(dep);
    const fnCtx = newFnCtx(true, null, null, JSVAL);
    fnCtx.isAsync = isAsync;
    L.fnStack.push(fnCtx);
    try {
      const body: IrStmt[] = [];
      // A synchronous entry has no run-once guard, so its historical
      // self-import path must not call %init again. An ASYNC entry does
      // have the stronger evaluation-promise cache: awaiting that cached
      // promise is essential for top-level `await import("./self")`,
      // which deadlocks (and ultimately exits 13) in Node rather than
      // exposing a half-evaluated namespace.
      if (dep !== L.entry || isAsync) {
        const call: IrExpr = {
          kind: "call",
          callee: initName,
          args: [],
          type: isAsync ? { kind: "promise", inner: VOID } : VOID,
          loc,
        };
        const cyclePromiseId = L.asyncCyclePromiseOf.get(dep);
        if (isAsync && cyclePromiseId !== undefined) {
          // Starting the REQUESTED member matters for dynamically-only
          // cycles: build-time discovery may have encountered another
          // member first, but Node roots evaluation at the first module
          // actually imported at runtime. The spawn wrapper publishes
          // that outermost promise in the SCC's shared slot after eager
          // recursive spawning returns. Discard the member promise here
          // and await the shared root before exposing any namespace.
          body.push({ kind: "exprStmt", expr: call, loc });
          const promiseT: IrType = { kind: "promise", inner: VOID };
          body.push({
            kind: "exprStmt",
            expr: {
              kind: "awaitExpr",
              value: { kind: "varRef", localId: cyclePromiseId, type: promiseT, loc },
              type: VOID,
              loc,
            },
            loc,
          });
        } else {
          body.push({
            kind: "exprStmt",
            expr: isAsync
              ? { kind: "awaitExpr", value: call, type: VOID, loc }
              : call,
            loc,
          });
        }
      }
      // Node sorts module-namespace keys (code-unit order); tsc erases
      // type-only exports, so only VALUE exports appear.
      //
      // getExports() is the module's OWN table and does NOT carry `export
      // *` re-exports — the checker resolves those lazily, per member
      // access. Reading the namespace off it alone answered `undefined`
      // for a star-re-exported binding where Node answers its value, at
      // exit 0, with no diagnostic (measured on main at 27343f6f).
      // moduleNsStarExports walks the chain by Node's own rules.
      const entries: [string, ts.Symbol][] = [];
      const modSym = L.checker.getSymbolAtLocation(dep);
      modSym?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
        const n = String(key);
        if (!n.startsWith("__") && n !== "export=") entries.push([n, sym]);
      });
      const star = moduleNsStarExports(L, dep);
      if (star.unresolved !== null) {
        L.unsupported(
          "SC1090",
          dep,
          `a namespace of a module whose \`export * from "${star.unresolved}"\` names a module the build did not compile`,
          "the namespace would silently omit every name that star contributes, which is worse than refusing to build it",
        );
      }
      for (const pair of star.entries) entries.push(pair);
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const args: IrExpr[] = [];
      for (const [exportName, sym] of entries) {
        const value = exportJsvalValue(L, exportName, sym, loc);
        if (value === null) continue;
        args.push(
          { kind: "jsMarshal", value: { kind: "strLit", value: exportName, type: STRING, loc }, type: JSVAL, loc },
          value,
        );
      }
      body.push({ kind: "return", value: { kind: "jsOp", op: "objLit", args, type: JSVAL, loc }, loc });
      const ctx = L.ctx;
      L.liftedFns.push({
        name,
        params: [],
        returnType: JSVAL,
        locals: ctx.locals,
        captures: ctx.captures ?? [],
        body,
        ...(isAsync ? { async: true as const } : {}),
        loc,
      });
    } finally {
      L.fnStack.pop();
    }
    return name;
  }

/** One export's island value for the namespace object — the jsvalIn
   * marshal set (primitives and JSON-safe composites by deep copy, units as
   * the engine's own, marshalable closures as host functions, jsval-bearing
   * composites through the per-field lift), with every UN-marshalable
   * export crossing as a trap function that throws a pointed TypeError when
   * called or constructed — the namespace still builds (Node resolves it;
   * only the USE has no compiled story). Null for exports that do not exist
   * at runtime (type-only). */
  function exportJsvalValue(L: Lowerer, name: string, sym: ts.Symbol, loc: IrExpr["loc"]): IrExpr | null {
    const trap = (what: string): IrExpr =>
      islandTrapFnValue(
        L,
        `the '${name}' export is ${what} of the compiled program, which cannot cross into dynamically-executed code yet`,
        loc,
      );
    let resolved = sym;
    if (sym.flags & ts.SymbolFlags.Alias) {
      // `export type { x }` / `export { type x }`: erased at runtime.
      for (const d of L.checker.declarationsOf(sym)) {
        if (ts.isExportSpecifier(d)) {
          const exportDecl = d.parent.parent;
          if (d.isTypeOnly || (ts.isExportDeclaration(exportDecl) && exportDecl.isTypeOnly)) return null;
        }
        if (ts.isImportSpecifier(d)) {
          const clause = d.parent.parent;
          if (d.isTypeOnly || (ts.isImportClause(clause) && clause.phaseModifier === ts.SyntaxKind.TypeKeyword)) return null;
        }
      }
      resolved = L.checker.getAliasedSymbol(sym);
    }
    if (!(resolved.flags & ts.SymbolFlags.Value)) return null; // pure type surface
    const g = L.globalsBySymbol.get(resolved);
    if (g) {
      const ref: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc };
      if (ref.type.kind === "jsval") return ref;
      if (isUnitType(ref.type)) {
        return { kind: "jsOp", op: ref.type.kind === "undefinedT" ? "undefLit" : "nullLit", args: [], type: JSVAL, loc };
      }
      if (ref.type.kind === "func") {
        return canMarshalTypedFuncIntoIsland(ref.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
          ? { kind: "jsMarshal", value: ref, type: JSVAL, loc }
          : trap(`a function value of type '${L.fmt(ref.type)}'`);
      }
      if (L.boundarySafe(ref.type)) return { kind: "jsMarshal", value: ref, type: JSVAL, loc };
      if (L.jsvalLiftable(ref.type)) return L.jsvalLiftExpr(ref, loc);
      return trap(`a value of type '${L.fmt(ref.type)}'`);
    }
    const sig = L.fnSigsBySymbol.get(resolved);
    const decl0 = L.checker.declarationsOf(resolved).find(
      (d) => ts.isFunctionDeclaration(d) && (ts.isSourceFile(d.parent) || L.nsBlocks.get(d.parent) === "flattened"),
    );
    if (sig && decl0) {
      if (!sig.params.every((p) => p.mode === "required")) {
        return trap("a function with optional, default, or rest parameters");
      }
      const funcType: IrType & { kind: "func" } = {
        kind: "func",
        params: sig.params.map((p) => p.type),
        ret: sig.returnType,
      };
      if (!canMarshalTypedFuncIntoIsland(funcType, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
        return trap(`a function of type '${L.fmt(funcType)}'`);
      }
      L.noteEdge(sig.name);
      return {
        kind: "jsMarshal",
        value: { kind: "closure", fnName: sig.name, captures: [], type: funcType, loc },
        type: JSVAL,
        loc,
      };
    }
    if (L.genericFnsBySymbol.has(resolved)) return trap("a generic function");
    const flags = resolved.flags;
    if (flags & ts.SymbolFlags.Class) return trap("a class");
    if (flags & ts.SymbolFlags.Enum) return trap("an enum object");
    if (flags & ts.SymbolFlags.ValueModule || flags & ts.SymbolFlags.NamespaceModule) {
      return trap("a namespace object");
    }
    return trap("a binding");
  }

/** An engine value whose any USE throws: `new Function("<throw>")` — a
   * real engine function, so the namespace member reads back fine (Node's
   * namespace holds the value too), property probes answer like a
   * function's, and calling or `new`-ing it runs the body, which throws
   * the pointed TypeError. */
  function islandTrapFnValue(L: Lowerer, message: string, loc: IrExpr["loc"]): IrExpr {
    void L;
    const code = `throw new TypeError(${JSON.stringify(message)})`;
    return {
      kind: "jsOp",
      op: "construct",
      args: [
        { kind: "jsOp", op: "globalGet", name: "Function", args: [], type: JSVAL, loc },
        { kind: "jsMarshal", value: { kind: "strLit", value: code, type: STRING, loc }, type: JSVAL, loc },
      ],
      type: JSVAL,
      loc,
    };
  }

/** The STATIC tier's namespace builder for an --npm-static package
   * reached through dynamic `import()` (`%dynnsd.<tag>`): the module's
   * guarded %init, then `return { <sorted exports> }` as a CHECKED-DYNAMIC
   * object — dynNsBuilderOf's shape with the engine replaced by the dyn
   * tree. Interned per module (the dynNsBuilders map serves both tiers —
   * a build is one tier). Null when the module never joined the compiled
   * graph, or when its init is async (top-level await in a package — the
   * island path's business). */
/** A MUTABLE export has no snapshot, so the namespace VALUE refuses.
   *
   * Node's namespace property is a LIVE view of the exporter's binding —
   * measured on v25.9.0 against a package with `export let counter` and an
   * exported `bump()`: after `ns.bump()`, Node reads `ns.counter === 1`
   * and the snapshot this builder makes read 0, silently, at exit 0.
   *
   * The KEY SET is untouched: what refuses is the OBJECT, not the
   * enumeration, so `Object.keys(ns)` through a namespace BINDING keeps
   * its fold and every member read through a binding keeps resolving to
   * the exporter's own storage (which IS live).
   *
   * `let`/`var` is the test rather than "reassigned somewhere", because
   * the write can live in any module the graph reaches and a missed one
   * is the silent wrong answer this refusal exists to prevent. A `let`
   * nobody reassigns is refused too — a refusal where a value was
   * possible, never a value where a refusal was owed. */
  function refuseNsSnapshotIfLive(L: Lowerer, dep: ts.SourceFile): void {
    const modSym = L.checker.getSymbolAtLocation(dep);
    const seen: [string, ts.Symbol][] = [];
    modSym?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
      const n = String(key);
      if (!n.startsWith("__") && n !== "export=") seen.push([n, sym]);
    });
    const star = moduleNsStarExports(L, dep);
    if (star.unresolved === null) for (const pair of star.entries) seen.push(pair);
    for (const [exportName, sym] of seen) {
      let live = sym;
      if (live.flags & ts.SymbolFlags.Alias) live = L.checker.getAliasedSymbol(live);
      const mutableDecl = L.checker.declarationsOf(live).find(
        (d) =>
          ts.isVariableDeclaration(d) &&
          ts.isVariableDeclarationList(d.parent) &&
          (d.parent.flags & ts.NodeFlags.Const) === 0,
      );
      const mutable = mutableDecl !== undefined;
      if (mutable) {
        L.unsupported(
          "SC1013",
          dep,
          `a namespace VALUE of '${baseNameOf(dep.fileName)}', whose '${exportName}' export is a ` +
            `mutable binding (let/var)`,
          `a namespace property is a LIVE view of the exporter's binding in Node — a reassignment ` +
            `after the import is visible through the namespace, and this object is a snapshot taken ` +
            `once. Read the member through the import BINDING instead (\`const ns = await ` +
            `import("..."); ns.${exportName}\`), where the name resolves to the exporter's own ` +
            `storage and stays live`,
        );
      }
    }
  }

/** The module's kept `module.exports = <table>` literal, or null — the
   * LAST table statement a later one does not discard, resolved through
   * the identifier/Proxy indirections (cjsExportTargetLiteral), exactly
   * the literal isCjsExportTableLiteral admits and resolveValueSymbol
   * re-resolves member reads through. */
  function cjsKeptExportTableOf(dep: ts.SourceFile): ts.ObjectLiteralExpression | null {
    let table: ts.ObjectLiteralExpression | null = null;
    for (const stmt of dep.statements) {
      const cjs = cjsExportAssignmentOf(stmt);
      if (cjs?.kind !== "table") continue;
      if (cjsExportDiscardReason(stmt) !== null) continue;
      table = cjsExportTargetLiteral(cjs.expr.right, dep);
    }
    return table;
  }

/** The module symbol of a source file (its exports are the names Node's namespace carries). */
  function modSymbolOf(L: Lowerer, dep: ts.SourceFile): ts.Symbol | undefined {
    return L.checker.getSymbolAtLocation(dep);
  }

/** A CommonJS `export =` module whose `module.exports = <value>` is NOT a table (`module.exports = Errors` over a variable the module
   * computed, `module.exports = require("./Redis").default`, a call): the namespace is `default` and the `module.exports` alias over ONE value,
   * the module.exports value itself, plus Node's lexer-visible names (the lexer's own names and, recursively, those of every re-export target
   * that is a CommonJS program file); each name resolves like a static `import { n }` of the package, and the require() value is the whole-export
   * value. Null when the whole-export value has no checked-dynamic form here. */
  function cjsSingleValueNsOf(
    L: Lowerer,
    dep: ts.SourceFile,
    loc: IrExpr["loc"],
  ): { prelude: IrStmt[]; fields: { key: IrExpr; value: IrExpr }[] } | null {
    // The name set is Node's: the lexer's own names plus, recursively, those of every re-export target that is itself a CommonJS program file
    // (`exports = module.exports = require("./Redis").default` is a re-export of ./Redis to the lexer). Names beside a whole-export value (ioredis: getters
    // for `default`/`Redis` and a plain `exports.helper =`) are read off that value at namespace time, as Node reads them off module.exports once the
    // module has run.
    const resolveCjsDep = (from: ts.SourceFile, spec: string): ts.SourceFile | null => {
      if (!spec.startsWith(".")) return null;
      const base = nodePath.resolve(nodePath.dirname(from.fileName), spec);
      for (const cand of [base, `${base}.js`, `${base}.cjs`, nodePath.join(base, "index.js")]) {
        const sf = L.program.getSourceFile(cand);
        if (sf !== undefined && isCjsJsFile(sf)) return sf;
      }
      return null;
    };
    const visibleNames = cjsLexerVisibleNames(dep, (d) => d.text, resolveCjsDep);
    const lexed = { exports: visibleNames, reexports: [] as string[] };
    // The value is the whole-export root's own storage (lower-modules.ts registers it keyed by the `module.exports = <root>` statement:
    // the value the root held at that statement, which is what Node's module.exports holds). A live module reads its export object.
    const liveSf = liveTwinOf(L, dep);
    let value: IrExpr | null = liveSf !== null ? liveBagRef(L, liveSf, loc) : null;
    if (value === null) {
      let stmtExpr: ts.BinaryExpression | null = null;
      for (const stmt of dep.statements) {
        const cjs = cjsExportAssignmentOf(stmt);
        if (cjs?.kind === "table" && cjsExportDiscardReason(stmt) === null) stmtExpr = cjs.expr;
      }
      const g = stmtExpr === null ? undefined : L.globalsByDeclNode.get(stmtExpr);
      if (g !== undefined && g.type.kind === "dyn") {
        value = { kind: "varRef", localId: g.id, type: g.type, loc };
      } else if (g === undefined && stmtExpr !== null) {
        // `module.exports = require("./Redis").default` (ioredis' index.js): the root is a member of another module's exports, not a variable that
        // needs storage, so the value is what that member resolves to, the same symbol a static `import Redis from` of this package binds.
        let rhs: ts.Expression = stmtExpr.right;
        while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
        const nameNode = ts.isPropertyAccessExpression(rhs) ? rhs.name : ts.isIdentifier(rhs) ? rhs : null;
        const sym = nameNode === null ? undefined : L.checker.getSymbolAtLocation(nameNode);
        if (sym === undefined) return null;
        value = exportDynValue(L, "module.exports", L.cjsExportValueSymbol(sym) ?? sym, loc);
      }
      if (value === null) return null;
    }
    const slot = L.declareHiddenLocal("%dynnsexports", DYN);
    const ref: IrExpr = { kind: "varRef", localId: slot.id, type: DYN, loc };
    const key = (k: string): IrExpr => ({ kind: "strLit", value: k, type: STRING, loc });
    return {
      prelude: [{ kind: "varDecl", localId: slot.id, init: value, loc }],
      fields: [
        { key: key("default"), value: ref },
        { key: key("module.exports"), value: ref },
        ...[...lexed.exports]
          .filter((n) => n !== "default" && n !== "module.exports")
          .sort()
          .map((n) => {
            // Each name resolves like a static `import { n }` of the package: through the module's export symbol (a getter spelled with
            // defineProperty on the rebound `exports` binds the same value the getter returns), never a property read off the boxed value, which
            // does not carry the module's `exports` additions.
            const exp = modSymbolOf(L, dep)?.getExports().get(n as ts.__String);
            let v: IrExpr | null = null;
            // (an export with no compiled storage, `exports.x = <expr>` on the replaced object, is read off the value, as Node reads it)
            if (exp !== undefined) v = exportDynValue(L, n, L.cjsExportValueSymbol(exp) ?? exp, loc, false, true);
            return { key: key(n), value: v ?? ({ kind: "dynKeyGet" as const, key: key(n), optional: true, value: ref, type: DYN, loc } as IrExpr) };
          }),
      ],
    };
  }

/** The namespace fields for a CommonJS `export =` dependency, and the
   * prelude that computes each value ONCE.
   *
   * WHY THIS EXISTS. `getExports()` on an `export =` module holds ONE
   * entry — `export=` — so the ESM path below built a namespace with a
   * single `default` key, and `default` resolved to no global, so it
   * crossed as a TRAP function. Measured on the parent of this change,
   * node v25.9.0, on this repo's own `gtdefine` fixture: node answers
   * `WIDTH,__esModule,default,leaf,module.exports` and the compiled
   * namespace answered `default` alone — the two share NO key — with the
   * build green, status "static", zero diagnostics, exit 0.
   *
   * WHAT NODE ANSWERS, and where each key comes from. Node runs
   * cjs-module-lexer over the package's entry and materializes one live
   * binding per detected name, plus `default` and (v25 and newer only —
   * v20/v21/v22 measured without it) the `module.exports` alias, which is
   * the SAME object as `default`. The name set is the lexer's, and
   * npm-static-rewrite.ts states LEXER PARITY as its contract: the
   * canonical table it appends answers the same names to cjs-lexer.ts
   * that the original answers to Node. So the table's own properties ARE
   * the name set, and each one's value is the value a member read through
   * the same table resolves to (cjsExportValueSymbol) — the two cannot
   * disagree, because they ask one function.
   *
   * WHAT IT REFUSES, and why refusing beats shortening. moduleNsOwnKeys
   * (lower-namespaces.ts) already refuses the CJS namespace outright for
   * `Object.keys`, on the rule that "a partially-known key set is worse
   * than no answer"; the `export *` arm in the builder below refuses for
   * the same reason. Every shape whose full name set is not readable off
   * the table takes that same refusal here — a `module.exports =` that is
   * not a table (a single-value or forwarding export), a spread entry (a
   * star re-export the table cannot enumerate), and any key or value form
   * the resolution above does not cover.
   *
   * TWO MEASURED DIVERGENCES, both on the `default` OBJECT and neither on
   * the namespace itself. `Object.keys(ns.default)` answers the table's
   * order and includes `__esModule`, where node answers module.exports'
   * runtime insertion order and omits `__esModule` (tsc stamps it with a
   * NON-enumerable `Object.defineProperty`, and the rewrite respells it
   * as a plain property because Node's lexer links `import { __esModule }`
   * there). Reads through it agree: `ns.default.leaf === ns.leaf` is true
   * here and true in node, because both keys name one local. */
  /** A member of a LIVE CommonJS export object, read from its bag (the namespace snapshot's value). */
  function liveMemberRead(L: Lowerer, dep: ts.SourceFile, name: string, loc: IrExpr["loc"]): IrExpr {
    return { kind: "dynKeyGet", key: { kind: "strLit", value: name, type: STRING, loc }, optional: true, value: liveBagRef(L, dep, loc), type: DYN, loc };
  }

  function cjsExportTableNsOf(
    L: Lowerer,
    dep: ts.SourceFile,
    loc: IrExpr["loc"],
  ): { prelude: IrStmt[]; fields: { key: IrExpr; value: IrExpr }[] } | null {
    const modSym = L.checker.getSymbolAtLocation(dep);
    const expEq = modSym?.getExports().get("export=" as ts.__String);
    if (expEq === undefined) return null;
    const what = `a namespace of '${baseNameOf(dep.fileName)}', a CommonJS \`export =\` module`;
    const why =
      `Node assembles that namespace from module.exports through its own lexer, and this build ` +
      `reads the name set off the canonical export table --npm-static's rewrite appends ` +
      `(npm-static-rewrite.ts's lexer-parity contract). A name it cannot read there would be ` +
      `MISSING from the namespace and answer \`undefined\` where Node answers a value, silently — ` +
      `import the names statically (\`import { x } from "..."\`), which resolves through the same ` +
      `table with no namespace object in between`;
    const table = cjsKeptExportTableOf(dep);
    // The declaration twin of a package resolves to its compiled module (cjs-live-exports.ts liveTwinOf).
    const liveSf = liveTwinOf(L, dep);
    if (table === null) {
      const single = cjsSingleValueNsOf(L, dep, loc);
      if (single !== null) return single;
      L.unsupported("SC1090", dep, `${what} whose \`module.exports\` is not a static export table`, why);
    }
    const prelude: IrStmt[] = [];
    const named: { name: string; value: IrExpr }[] = [];
    const strLit = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
    /* ONE local per name, so the namespace key and the `default` object's
     * key are the SAME value: node's `ns.leaf === ns.default.leaf` is
     * true, and two separately-built closures would have compared false. */
    const bind = (exportName: string, value: IrExpr): void => {
      const slot = L.declareHiddenLocal("%dynnsv", DYN);
      prelude.push({ kind: "varDecl", localId: slot.id, init: value, loc });
      named.push({ name: exportName, value: { kind: "varRef", localId: slot.id, type: DYN, loc } });
    };
    for (const prop of table.properties) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
        // A spread is a star re-export the table does not enumerate;
        // methods and accessors are neither shape the rewrite emits.
        L.unsupported("SC1090", prop, `${what} whose export table has an entry that is not \`name: value\``, why);
      }
      const keyNode = prop.name;
      if (!ts.isIdentifier(keyNode) && !ts.isStringLiteral(keyNode) && !ts.isNumericLiteral(keyNode)) {
        L.unsupported("SC1090", prop, `${what} whose export table has a computed key`, why);
      }
      // A numeric key's property name is the canonical string of its value
      // (`0x01` names "1").
      const exportName = ts.isNumericLiteral(keyNode) ? String(Number(keyNode.text)) : keyNode.text;
      const propSym = L.checker.getSymbolAtLocation(keyNode);
      const valueSym = propSym === undefined ? null : L.cjsExportValueSymbol(propSym);
      let value: IrExpr | null = null;
      if (valueSym !== null) {
        value = exportDynValue(L, exportName, valueSym, loc);
      } else if (ts.isPropertyAssignment(prop)) {
        // The rewrite's own `__esModule: true` marker, and the scalar
        // entries a hand-written table spells inline. Node binds the
        // VALUE here, not a live view of a binding — there is none.
        value = dynLiteralExprOf(prop.initializer, loc);
        // An EXPRESSION-valued entry (`greet: (n) => ...`) owns the export global
        // collectGlobals registered for it: the snapshot reads that storage.
        if (value === null && propSym !== undefined) value = exportDynValue(L, exportName, propSym, loc);
      }
      if (value === null) {
        L.unsupported(
          "SC1090",
          prop,
          `${what} whose '${exportName}' export the build cannot give a value ` +
            `(its table entry is neither a binding this build compiled nor a literal)`,
          why,
        );
      }
      // A LIVE export object (cjs-live-exports.ts) keeps its members in the bag, which holds the values at this point.
      bind(exportName, liveSf !== null ? liveMemberRead(L, liveSf, exportName, loc) : value);
    }
    // MEMBER exports the table does not carry: `module.exports = { … };
    // module.exports.extra = "extra";` is one module.exports object to
    // Node's lexer, and reading only the table left `extra` out —
    // `undefined` where node answers "extra", silently, measured. The
    // checker's expando properties on the `export =` type carry them,
    // keyed by the same property symbol the member READ resolves through
    // (resolveValueSymbol's cjsModuleExportSymbol path), so the namespace
    // and a member access give one answer.
    for (const ps of L.checker.getPropertiesOfType(L.checker.getTypeOfSymbol(expEq))) {
      const n = ps.name;
      if (named.some((e) => e.name === n)) continue;
      const vs = L.cjsExportValueSymbol(ps);
      const value = exportDynValue(L, n, vs ?? ps, loc);
      if (value === null) continue; // a pure type surface: Node has no key for it either
      bind(n, liveSf !== null ? liveMemberRead(L, liveSf, n, loc) : value);
    }
    // NODE'S OWN RULE, as the last word. Everything above reads the
    // CHECKER; the name set Node materializes is its LEXER's, and
    // cjs-lexer.ts mirrors that lexer exactly (it is what npm-static's
    // rewrite is held to). A name the lexer sees and this namespace does
    // not would read `undefined` where Node answers a value — the whole
    // defect — so it refuses instead.
    //
    // NOT a formality: it caught two shapes in this change's own first
    // cut, both silent, both at exit 0. `module.exports = { hi };
    // module.exports.extra = "extra";` came out `default,hi,
    // module.exports` against node's `default,extra,hi,module.exports`.
    // And a `__esModule` stamp AFTER the table (an exemption this check
    // briefly carried) came out `default,hi,module.exports` against
    // node's `__esModule,default,hi,module.exports`. `__esModule` is a
    // namespace key like any other where the lexer sees it, and the
    // rewrite's own table spells it for exactly that reason.
    const lexed = cjsLexedExportsOf(dep.text, dep.fileName);
    for (const n of lexed.exports) {
      if (named.some((e) => e.name === n)) continue;
      // A MEMBER export assigned after the table (`module.exports.LONG =
      // 3`): the module symbol's export table carries it even where the
      // `export=` type does not, and a member READ resolves through the
      // same symbol.
      const memberSym = L.cjsModuleExportSymbol(dep, n);
      if (memberSym !== undefined) {
        const memberValue = exportDynValue(L, n, L.cjsExportValueSymbol(memberSym) ?? memberSym, loc);
        if (memberValue !== null) {
          bind(n, liveSf !== null ? liveMemberRead(L, liveSf, n, loc) : memberValue);
          continue;
        }
      }
      L.unsupported(
        "SC1090",
        dep,
        `${what} whose '${n}' export Node's CommonJS lexer sees and this build cannot place`,
        why,
      );
    }
    // A re-export needs no separate arm: the rewrite spells one as a
    // SPREAD in the table, which the syntactic scan above refuses, and an
    // un-rewritten `module.exports = require("./x")` has no table at all.
    //
    // `default` IS module.exports, and under node v25+ so is the
    // `module.exports` alias key — ONE object, which is what makes
    // `ns.default === ns["module.exports"]` true there (measured: true on
    // v25.2.1/v25.9.0/v26.7.0, and the key is absent on v20/v21/v22 —
    // recorded under the Node this repository gates under, the rule
    // sqlite-dynimport.test.ts states for the same alias key).
    const expSlot = L.declareHiddenLocal("%dynnsexports", DYN);
    prelude.push({
      kind: "varDecl",
      localId: expSlot.id,
      // MARKED like the namespace: this object is a snapshot too, and a
      // write landing on it could not reach what Node would write.
      init: {
        kind: "dynObjLit",
        fields: named.map((e) => ({ key: strLit(e.name), value: e.value })),
        staticCopy: true,
        type: DYN,
        loc,
      },
      loc,
    });
    const expRef: IrExpr = { kind: "varRef", localId: expSlot.id, type: DYN, loc };
    // Node's namespace keys are sorted (code-unit order); `default` and
    // the alias win over a table entry of the same name, exactly as
    // Node's interop installs them over the lexer's.
    const byName = new Map<string, IrExpr>(named.map((e) => [e.name, e.value]));
    byName.set("default", expRef);
    byName.set("module.exports", expRef);
    const fields = [...byName.keys()]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((n) => ({ key: strLit(n), value: byName.get(n)! }));
    return { prelude, fields };
  }

/** A checked-dynamic value for a table entry spelled as a plain literal
   * (`__esModule: true`, `WIDTH: 7`, `name: "x"`): the value Node binds
   * for that name. Null for every other initializer — a member chain or a
   * call has no value here, and guessing one is the silent answer this
   * whole path exists to stop. */
  function dynLiteralExprOf(init: ts.Expression, loc: IrExpr["loc"]): IrExpr | null {
    let e = init;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) {
      return {
        kind: "dynFrom",
        value: { kind: "boolLit", value: e.kind === ts.SyntaxKind.TrueKeyword, type: BOOL, loc },
        type: DYN,
        loc,
      };
    }
    if (ts.isNumericLiteral(e)) {
      return { kind: "dynFrom", value: { kind: "numLit", value: Number(e.text), type: F64, loc }, type: DYN, loc };
    }
    if (
      ts.isPrefixUnaryExpression(e) &&
      e.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(e.operand)
    ) {
      return { kind: "dynFrom", value: { kind: "numLit", value: -Number(e.operand.text), type: F64, loc }, type: DYN, loc };
    }
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
      return { kind: "dynFrom", value: { kind: "strLit", value: e.text, type: STRING, loc }, type: DYN, loc };
    }
    return null;
  }

/** The namespace fields of an ESM dependency: the checker's own export
   * table, plus the `export *` chain it does not carry, sorted the way
   * Node sorts namespace keys (code-unit order). Type-only exports erase.
   * Unchanged from when it was inline in the builder — only a CommonJS
   * `export =` dependency takes a different path now. */
  function esmNsFieldsOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"], insertionOrder: boolean): { key: IrExpr; value: IrExpr }[] {
    const entries: [string, ts.Symbol][] = [];
    const modSym = L.checker.getSymbolAtLocation(dep);
    modSym?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
      const n = String(key);
      if (!n.startsWith("__") && !cjsHiddenAccessorExport(dep, n)) entries.push([n, sym]);
    });
    // getExports() carries the module's OWN table only — `export *`
    // re-exports are not in it, and a namespace built without them
    // answers `undefined` for a name Node answers, silently. Walked.
    const star = moduleNsStarExports(L, dep);
    if (star.unresolved !== null) {
      L.unsupported(
        "SC1090",
        dep,
        `a namespace of a module whose \`export * from "${star.unresolved}"\` names a module the build did not compile`,
        "the namespace would silently omit every name that star contributes, which is worse than refusing to build it",
      );
    }
    for (const pair of star.entries) {
      if (!entries.some(([k]) => k === pair[0])) entries.push(pair);
    }
    // A namespace object lists its names SORTED (Node's namespace exotic
    // object). A CommonJS module.exports object lists them in INSERTION order
    // (the require() value): placed names first, in that order, the rest sorted.
    const ins = insertionOrder && isCjsJsFile(dep) ? cjsInsertionOrderOf(dep) : null;
    const rank = new Map<string, number>((ins ?? []).map((n, i) => [n, i] as [string, number]));
    entries.sort((a, b) => {
      const ra = rank.get(a[0]) ?? Number.POSITIVE_INFINITY;
      const rb = rank.get(b[0]) ?? Number.POSITIVE_INFINITY;
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    const fields: { key: IrExpr; value: IrExpr }[] = [];
    // A CommonJS dependency whose export object is LIVE (cjs-live-exports.ts) reads each member from its bag.
    const liveSf = isCjsJsFile(dep) || dep.isDeclarationFile ? liveTwinOf(L, dep) : null;
    for (const [exportName, sym] of entries) {
      const probe = exportDynValue(L, exportName, sym, loc, liveSf !== null);
      if (probe === null) continue;
      const value = liveSf !== null ? liveMemberRead(L, liveSf, exportName, loc) : probe;
      fields.push({ key: { kind: "strLit", value: exportName, type: STRING, loc }, value });
    }
    return fields;
  }

  /** A `const m = require("./table.js")` binding used as a VALUE (`m[k]`,
   * `for (k in m)`, `f(m)`): the namespace object has no static
   * representation, but the module's `module.exports` object does — the
   * interned snapshot the dynamic-import builder materializes (its
   * `default` key IS module.exports). Null when the dep is not a compiled
   * program module with a static export table, which keeps the original
   * fence. */
  export function cjsRequireBindingValueOf(L: Lowerer, expr: ts.Identifier): IrExpr | null {
    const sym = referencedValueSymbol(L.checker, expr);
    const decls = sym ? L.checker.declarationsOf(sym) : [];
    const decl = decls[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return null;
    const spec = requireSpecOf(decl.initializer);
    if (spec === null) return null;
    // A bare specifier names an --npm-static package or a --provenance-sources one (bareRequireDepOf); the latter may answer the
    // declaration half of a module whose `.js` twin compiled, and the value is that twin's.
    let dep: ts.SourceFile | null | undefined = isRelativeSpecifier(spec)
      ? resolveImport(L.program, decl.getSourceFile(), spec)
      : L.bareRequireDepOf(decl.getSourceFile(), spec);
    if (dep !== null && dep !== undefined && dep.isDeclarationFile) dep = L.declTwinSourceOf(dep) ?? dep;
    if (!dep) return null;
    return requireDepValueOf(L, dep, locOf(expr));
  }

  /** The value a `require(spec)` answers when its specifier names a compiled
   * program module `dep`: the module's `module.exports` (the snapshot's
   * `default` key for an `export =` module). The snapshot builder RUNS the
   * module's init first, so the value is produced where the require is
   * evaluated, and only then. Null when the dep has no builder (async init,
   * no init name), which keeps the caller's fence. */
  /** The program module a CommonJS file forwards ALL of its export to: every write of `module.exports` in it (top level or nested in a branch) is
   * `module.exports = require("<relative>")` of the same compiled CommonJS module. Null for any other shape (a branch picking different targets
   * is decided at run time, which no single module value answers). */
  export function cjsRequireAliasTargetOf(L: Lowerer, dep: ts.SourceFile): ts.SourceFile | null {
    if (!isCjsJsFile(dep)) return null;
    let target: ts.SourceFile | null = null;
    let bad = false;
    const stack: ts.Node[] = [dep];
    while (stack.length > 0 && !bad) {
      const n = stack.pop()!;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isModuleExportsAccess(n.left)) {
        let rhs: ts.Expression = n.right;
        while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
        const spec = requireSpecOf(rhs);
        const to = spec !== null && isRelativeSpecifier(spec) ? resolveImport(L.program, dep, spec) : undefined;
        if (to === undefined || to === null || !isCjsJsFile(to) || (target !== null && target !== to)) bad = true;
        else target = to;
      }
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
    return bad ? null : target;
  }

  export function requireDepValueOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"]): IrExpr | null {
    // A module whose whole export is another program module's (`module.exports = require("./node.js")`, every write of it): the value `require`
    // answers is that module's value, once this module's own init ran.
    const aliased = cjsRequireAliasTargetOf(L, dep);
    if (aliased !== null) {
      const initName = L.initNameOf.get(dep);
      const inner = requireDepValueOf(L, aliased, loc);
      if (initName === undefined || L.asyncInitFiles.has(dep) || inner === null) return null;
      L.noteEdge(initName);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: { kind: "call", callee: initName, args: [], type: VOID, loc }, loc }],
        result: inner,
        type: DYN,
        loc,
      };
    }
    const builder = staticDynNsBuilderOf(L, dep, loc, true);
    if (builder === null) return null;
    // A CommonJS module WITHOUT `export =` has no `default` key in its
    // namespace snapshot (esmNsFieldsOf builds the names only): its
    // module.exports object IS the snapshot's names, so the require value
    // is the snapshot itself. Reading `.default` off it answered undefined,
    // which made `const { f } = helpers` a TypeError and `typeof helpers`
    // "undefined" (Node: "object").
    const modSym = L.checker.getSymbolAtLocation(dep);
    if (modSym?.getExports().get("export=" as ts.__String) === undefined) {
      return { kind: "call", callee: builder, args: [], type: DYN, loc };
    }
    return {
      kind: "dynKeyGet",
      key: { kind: "strLit", value: "default", type: STRING, loc },
      value: { kind: "call", callee: builder, args: [], type: DYN, loc },
      type: DYN,
      loc,
    };
  }

  /** Is `dep` loaded before the program's first import() runs: the entry, or reachable from it through static imports and re-exports? */
  function staticallyLoadedModule(L: Lowerer, dep: ts.SourceFile): boolean {
    const seen = new Set<ts.SourceFile>();
    const stack: ts.SourceFile[] = [L.entry];
    while (stack.length > 0) {
      const sf = stack.pop()!;
      if (seen.has(sf)) continue;
      seen.add(sf);
      if (sf === dep) return true;
      for (const e of orderedImportsOf(L.program, sf)) if (e.dep !== null) stack.push(e.dep);
    }
    return false;
  }

  /** The depth of a module's static import graph: 0 for a module with no runtime imports, else 1 + the deepest dependency (an import Node
   * resolves outside the program counts as a leaf). Cycles stop at the module being visited. */
  function staticImportDepth(L: Lowerer, dep: ts.SourceFile): number {
    const memo = new Map<ts.SourceFile, number>();
    const visiting = new Set<ts.SourceFile>();
    const walk = (sf: ts.SourceFile): number => {
      const hit = memo.get(sf);
      if (hit !== undefined) return hit;
      if (visiting.has(sf)) return 0;
      visiting.add(sf);
      let best = 0;
      for (const e of orderedImportsOf(L.program, sf)) best = Math.max(best, 1 + (e.dep === null ? 0 : walk(e.dep)));
      visiting.delete(sf);
      memo.set(sf, best);
      return best;
    };
    return walk(dep);
  }

  /** Every export of `dep` that is a `let` / `var` binding (after alias resolution), in sorted key order, star re-exports included. */
  function liveExportsOf(L: Lowerer, dep: ts.SourceFile): [string, ts.Symbol][] {
    const seen: [string, ts.Symbol][] = [];
    L.checker.getSymbolAtLocation(dep)?.getExports().forEach((sym: ts.Symbol, key: ts.__String) => {
      const n = String(key);
      if (!n.startsWith("__") && n !== "export=") seen.push([n, sym]);
    });
    const star = moduleNsStarExports(L, dep);
    if (star.unresolved === null) for (const pair of star.entries) if (!seen.some(([k]) => k === pair[0])) seen.push(pair);
    const out: [string, ts.Symbol][] = [];
    for (const [name, sym] of seen) {
      let live = sym;
      if (live.flags & ts.SymbolFlags.Alias) live = L.checker.getAliasedSymbol(live);
      const mutable = L.checker.declarationsOf(live).some(
        (d) => ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) === 0,
      );
      if (mutable) out.push([name, sym]);
    }
    return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  /** The getter of one live export: a captureless lifted function answering the export's CURRENT value as a checked-dynamic value. */
  function liveGetterFnOf(L: Lowerer, tag: string, name: string, sym: ts.Symbol, loc: IrExpr["loc"]): string | null {
    const fname = `%dynnsget.${tag}${name.replace(/[^A-Za-z0-9_$]/g, "_")}.${L.liftedFns.length}`;
    const fnCtx = newFnCtx(true, null, null, DYN);
    L.fnStack.push(fnCtx);
    try {
      const value = exportDynValue(L, name, sym, loc);
      if (value === null) return null;
      const ctx = L.ctx;
      L.liftedFns.push({ name: fname, params: [], returnType: DYN, locals: ctx.locals, captures: [], body: [{ kind: "return", value, loc }], loc });
    } finally {
      L.fnStack.pop();
    }
    return fname;
  }

  /** `%dynnsobj.<tag>`: the module's ONE namespace object, built on first call and cached (so two import() results and a static `import * as
   * ns` used as a value are the same object): checked-dynamic, keys sorted, every `let`/`var` export a LIVE accessor over the exporter's
   * current storage, null prototype, Module tag, [[Set]] / [[Delete]] / [[DefineOwnProperty]] TypeErrors. It runs no init: the callers
   * (the ordered import() builder, a static import's own header) have evaluated the module first. Null for a module with no init or a CommonJS one. */
  function nsObjectFnOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"]): string | null {
    const cached = L.dynNsObjFns.get(dep);
    if (cached !== undefined) return cached;
    if (L.initNameOf.get(dep) === undefined || dep.fileName.endsWith(".cts")) return null;
    const rawTag = L.fileTag.get(dep) ?? "";
    const tagOut = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
    const name = `%dynnsobj.${tagOut}`;
    L.dynNsObjFns.set(dep, name);
    const nsGid = `%g.${tagOut}%dynnsobj`;
    const builtGid = `%g.${tagOut}%dynnsbuilt`;
    L.globalsList.push({ id: nsGid, name: "%dynnsobj", type: DYN, mutable: true });
    L.globalsList.push({ id: builtGid, name: "%dynnsbuilt", type: BOOL, mutable: true });
    const fnCtx = newFnCtx(true, null, null, DYN);
    L.fnStack.push(fnCtx);
    try {
      // A CommonJS module's namespace: `default` and `module.exports` are its module.exports, plus Node's cjs-module-lexer names.
      const cjs = isCjsJsFile(dep) ? cjsExportTableNsOf(L, dep, loc) : null;
      const cjsPrelude: IrStmt[] = cjs?.prelude ?? [];
      let fields = cjs?.fields ?? esmNsFieldsOf(L, dep, loc, false);
      if (cjs !== null) {
        // Node's names are the cjs-module-lexer's alone (`module.exports = { x: 1 }` yields none): `default` and `module.exports` hold the whole object.
        const lexedNames = new Set(cjsLexedExportsOf(dep.text, dep.fileName).exports);
        fields = fields.filter((f) => f.key.kind === "strLit" && (f.key.value === "default" || f.key.value === "module.exports" || lexedNames.has(f.key.value)));
      }
      if (cjs === null && isCjsJsFile(dep)) {
        // No `export =` table (exports.a = ...): Node's namespace adds `default` and `module.exports`, both the exports object, to the lexer's names.
        const exportsObj = L.declareHiddenLocal("%dynnsexports", DYN);
        cjsPrelude.push({ kind: "varDecl", localId: exportsObj.id, init: { kind: "dynObjLit", fields: fields.map((f) => ({ key: f.key, value: f.value })), staticCopy: true, type: DYN, loc }, loc });
        const ref = (): IrExpr => ({ kind: "varRef", localId: exportsObj.id, type: DYN, loc });
        fields = [...fields, { key: { kind: "strLit", value: "default", type: STRING, loc } as IrExpr, value: ref() }, { key: { kind: "strLit", value: "module.exports", type: STRING, loc } as IrExpr, value: ref() }]
          .sort((a, b) => { const x = a.key.kind === "strLit" ? a.key.value : ""; const y = b.key.kind === "strLit" ? b.key.value : ""; return x < y ? -1 : x > y ? 1 : 0; });
      }
      const liveNames = new Map<string, ts.Symbol>(cjs !== null ? [] : liveExportsOf(L, dep));
      const recv = (): IrExpr => ({ kind: "varRef", localId: nsGid, type: DYN, loc });
      // The keys are placed one by one in sorted order (an accessor redefined over a data key would move it last).
      const placed: IrStmt[] = fields.flatMap((fld): IrStmt[] => {
        const keyName = fld.key.kind === "strLit" ? fld.key.value : "";
        const liveSym = liveNames.get(keyName);
        if (liveSym === undefined) {
          return [{ kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.keySet", args: [recv(), fld.key, fld.value], type: VOID, loc }, loc }];
        }
        const getter = liveGetterFnOf(L, tagOut, keyName, liveSym, loc);
        if (getter === null) return [];
        const getterT: IrType = { kind: "func", params: [], ret: DYN };
        const desc: IrExpr = {
          kind: "dynObjLit",
          fields: [
            { key: { kind: "strLit", value: "get", type: STRING, loc }, value: { kind: "dynFrom", value: { kind: "closure", fnName: getter, captures: [], type: getterT, loc }, type: DYN, loc } },
            { key: { kind: "strLit", value: "enumerable", type: STRING, loc }, value: { kind: "dynFrom", value: { kind: "boolLit", value: true, type: BOOL, loc }, type: DYN, loc } },
          ],
          type: DYN,
          loc,
        };
        return [{ kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.defineProp", args: [recv(), fld.key, desc], type: DYN, loc }, loc }];
      });
      const body: IrStmt[] = [
        {
          kind: "if",
          cond: { kind: "varRef", localId: builtGid, type: BOOL, loc },
          then: [],
          else_: [
            ...cjsPrelude,
            { kind: "assign", localId: nsGid, value: { kind: "dynObjLit", fields: [], type: DYN, loc }, loc },
            ...placed,
            { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.moduleNsFinish", args: [recv()], type: DYN, loc }, loc },
            { kind: "assign", localId: builtGid, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
          ],
          loc,
        },
        { kind: "return", value: recv(), loc },
      ];
      L.liftedFns.push({ name, params: [], returnType: DYN, locals: L.ctx.locals, body, loc });
    } finally {
      L.fnStack.pop();
    }
    return name;
  }

  /** The value of a module namespace used as a first-class value (`import * as ns` passed, stored, compared): the interned object. */
  export function nsObjectValueOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"]): IrExpr | null {
    const fn = nsObjectFnOf(L, dep, loc);
    return fn === null ? null : { kind: "call", callee: fn, args: [], type: DYN, loc };
  }

  /** `%dynimprej`: the rejection of an import() — an async function that waits Node's 4 jobs, then throws an Error carrying `code` (and `url` when not empty). */
  function importRejectFnOf(L: Lowerer, loc: IrExpr["loc"], typeError = false): string {
    const name = typeError ? "%dynimprejT" : "%dynimprej";
    if (L.dynImportComputed.has(name)) return name;
    L.dynImportComputed.set(name, name);
    const fnCtx = newFnCtx(true, null, null, DYN);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
      const errT: IrType = { kind: "object", className: typeError ? "%TypeError" : "%Error" };
      const err = L.declareHiddenLocal("%imperr", errT);
      const errRef: IrExpr = { kind: "varRef", localId: err.id, type: errT, loc };
      const ref = (id: string): IrExpr => ({ kind: "varRef", localId: id, type: STRING, loc });
      const body: IrStmt[] = [
        ...importParks(4, loc),
        { kind: "varDecl", localId: err.id, init: { kind: "libCall", fn: "error.new", args: [ref("msg.0")], type: errT, loc }, loc },
        { kind: "exprStmt", expr: { kind: "libCall", fn: "error.propSet", args: [L.upcastTo(errRef, "%Error"), str("code"), { kind: "dynFrom", value: ref("code.0"), type: DYN, loc }], type: VOID, loc }, loc },
        {
          kind: "if",
          cond: { kind: "strEq", negated: true, left: ref("url.0"), right: str(""), type: BOOL, loc },
          then: [{ kind: "exprStmt", expr: { kind: "libCall", fn: "error.propSet", args: [L.upcastTo(errRef, "%Error"), str("url"), { kind: "dynFrom", value: ref("url.0"), type: DYN, loc }], type: VOID, loc }, loc }],
          else_: [],
          loc,
        },
        { kind: "throw", value: errRef, loc },
      ];
      L.liftedFns.push({
        name,
        params: [{ localId: "code.0", name: "code", type: STRING }, { localId: "msg.0", name: "msg", type: STRING }, { localId: "url.0", name: "url", type: STRING }],
        returnType: DYN,
        locals: [...L.ctx.locals, { id: "code.0", name: "code", type: STRING, mutable: false }, { id: "msg.0", name: "msg", type: STRING, mutable: false }, { id: "url.0", name: "url", type: STRING, mutable: false }],
        body,
        async: true as const,
        loc,
      });
    } finally {
      L.fnStack.pop();
    }
    return name;
  }

  function importParks(n: number, loc: IrExpr["loc"]): IrStmt[] {
    return Array.from({ length: n }, (): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "awaitExpr", value: { kind: "intrinsic", name: "promise.resolve", args: [], type: { kind: "promise", inner: VOID }, loc }, type: VOID, loc },
      loc,
    }));
  }

  /** `%dynjson.<n>`: the async import of one JSON file under `with { type: "json" }`: Node's 5 + 5 jobs, then the interned namespace `{ default: <parsed> }`
   * (the document is parsed from the text the build read, once). */
  function jsonImportFnOf(L: Lowerer, absFile: string, loc: IrExpr["loc"]): string {
    const key = `%json:${absFile}`;
    const cached = L.dynImportComputed.get(key);
    if (cached !== undefined) return cached;
    const name = `%dynjson.${L.dynImportComputed.size}`;
    L.dynImportComputed.set(key, name);
    const nsGid = `%g.dynjson${L.dynImportComputed.size}%obj`;
    L.globalsList.push({ id: nsGid, name: "%dynjsonobj", type: DYN, mutable: true });
    const builtGid = `${nsGid}built`;
    L.globalsList.push({ id: builtGid, name: "%dynjsonbuilt", type: BOOL, mutable: true });
    const fnCtx = newFnCtx(true, null, null, DYN);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const text = readFileSync(absFile, "utf8");
      const recv = (): IrExpr => ({ kind: "varRef", localId: nsGid, type: DYN, loc });
      const body: IrStmt[] = [
        ...importParks(5, loc),
        {
          kind: "if",
          cond: { kind: "unary", op: "!", operand: { kind: "varRef", localId: builtGid, type: BOOL, loc }, type: BOOL, loc },
          then: [
            { kind: "assign", localId: builtGid, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
            { kind: "assign", localId: nsGid, value: { kind: "dynObjLit", fields: [], type: DYN, loc }, loc },
            { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.keySet", args: [recv(), { kind: "strLit", value: "default", type: STRING, loc }, { kind: "libCall", fn: "json.parse", args: [{ kind: "strLit", value: text, type: STRING, loc }], type: DYN, loc }], type: VOID, loc }, loc },
            { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.moduleNsFinish", args: [recv()], type: DYN, loc }, loc },
          ],
          else_: [],
          loc,
        },
        ...importParks(5, loc),
        { kind: "return", value: recv(), loc },
      ];
      L.liftedFns.push({ name, params: [], returnType: DYN, locals: L.ctx.locals, body, async: true as const, loc });
    } finally {
      L.fnStack.pop();
    }
    return name;
  }

  /** `import(x)` where every value `x` can hold names better-sqlite3 or node:sqlite (zapo store-sqlite's `canLoadModule(specifier)`):
   * one import per name, picked by the value. */
  function lowerBoundedImport(L: Lowerer, call: ts.CallExpression, arg: ts.Expression): IrExpr | null {
    const specs = boundedImportSpecs(L.checker, arg);
    if (specs === null || !specs.every((s) => s === "better-sqlite3" || canonicalBuiltinModule(s) === "sqlite")) return null;
    const value = L.lowerExpr(arg);
    if (value.type.kind !== "string") return null;
    const loc = locOf(call);
    let result: IrExpr | null = null;
    for (const spec of specs) {
      const one = lowerDynamicImportCall(L, call, spec);
      if (one === null || (result !== null && !typeEquals(one.type, result.type))) return null;
      result = result === null
        ? one
        : { kind: "ternary", cond: { kind: "strEq", negated: false, left: value, right: { kind: "strLit", value: spec, type: STRING, loc }, type: BOOL, loc }, then: one, else_: result, type: one.type, loc };
    }
    return result;
  }

  /** `import(expr)` whose specifier does not fold: a lifted function that resolves the runtime string against the importer's directory
   * (path.resolve, as Node's ESM resolver does for a relative or absolute specifier) and compares it with the absolute path of every ESM
   * program module that has a namespace builder, calling that module's ordered builder on a hit. A miss rejects with Node's own errors:
   * ERR_MODULE_NOT_FOUND ("Cannot find module '<abs>' imported from <importer>", or "Cannot find package '<spec>'" for a bare specifier),
   * ERR_UNSUPPORTED_DIR_IMPORT for a directory; a file that exists but is not part of the compiled graph rejects with a named Error. */
  function lowerComputedImport(L: Lowerer, call: ts.CallExpression, arg: ts.Expression, attr: "json" | null): IrExpr | null {
    const loc = locOf(call);
    const pattern = contextImportPattern(arg);
    if (pattern === null) {
      L.unsupported(
        "SC1090",
        call,
        "dynamic import() of a specifier with no static part (the module graph is a build-time artifact: a specifier the compiler cannot bound names no file to compile)",
        "give the specifier a static relative prefix and/or suffix, such as `import(`./plugins/${name}.js`)` or `import('./locales/' + lang)`, so every file the pattern can name joins the compiled graph; or import the modules statically",
      );
    }
    if (attr === "json" && contextImportFiles(call.getSourceFile().fileName, pattern).some((f) => /\.m?ts$/.test(f))) refuseTsJsonAttribute(L, call);
    const specIr = L.lowerExprExpecting(arg, STRING);
    if (specIr.type.kind !== "string") return null;
    const sourceImporter = call.getSourceFile().fileName;
    const importer = sourceImporter;
    const dir = importer.slice(0, Math.max(importer.lastIndexOf("/"), importer.lastIndexOf("\\")));
    // Under a win32 target the program is Node on Windows: paths are native (backslashes, path.win32 resolution) in every message and compare,
    // and a file URL is the pathToFileURL of the native path (file:///D:/...), never "file://" + the path.
    const win = L.targetPlatform === "win32";
    const native = (p: string): string => (win ? p.replace(/\//g, "\\") : p);
    const key = `${sourceImporter}\u0000${pattern.prefix}\u0000${pattern.suffix}\u0000${attr ?? ""}`;
    let fname = L.dynImportComputed.get(key);
    if (fname === undefined) {
      fname = `%dynimpc.${L.dynImportComputed.size}`;
      L.dynImportComputed.set(key, fname);
      const promiseT: IrType = { kind: "promise", inner: DYN };
      const fnCtx = newFnCtx(true, null, null, promiseT);
      L.fnStack.push(fnCtx);
      try {
        const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
        const spec: IrExpr = { kind: "varRef", localId: "spec.0", type: STRING, loc };
        const abs = L.declareHiddenLocal("%impabs", STRING);
        const absRef = (): IrExpr => ({ kind: "varRef", localId: abs.id, type: STRING, loc });
        const concat = (...parts: IrExpr[]): IrExpr => parts.reduce((l, r) => ({ kind: "strConcat", left: l, right: r, type: STRING, loc }));
        const urlOf = (): IrExpr => ({
          kind: "libCall", fn: "url.href", type: STRING, loc,
          args: [{ kind: "libCall", fn: win ? "url.pathToFileURLWin32" : "url.pathToFileURL", args: [absRef()], type: URL_T, loc }],
        });
        const rejFn = importRejectFnOf(L, loc);
        const rejFnT = importRejectFnOf(L, loc, true);
        const reject = (code: string, message: IrExpr, withUrl = false): IrStmt[] => [
          { kind: "return", value: { kind: "call", callee: code.startsWith("ERR_IMPORT_ATTRIBUTE") ? rejFnT : rejFn, args: [str(code), message, withUrl ? urlOf() : str("")], type: promiseT, loc }, loc },
        ];
        const body: IrStmt[] = [
          { kind: "varDecl", localId: abs.id, init: { kind: "libCall", fn: win ? "path.win32Resolve" : "path.resolve", args: [{ kind: "arrayLit", elems: [str(native(dir)), spec], type: arrayOf(STRING), loc }], type: STRING, loc }, loc },
        ];
        const seen = new Set<string>();
        for (const sf of [...L.initNameOf.keys()]) {
          if (sf.isDeclarationFile || sf.fileName.endsWith(".cts") || sf.fileName.endsWith(".json") || seen.has(sf.fileName)) continue;
          if (attr === "json" && /\.m?ts$/.test(sf.fileName)) continue;
          seen.add(sf.fileName);
          const builder = staticDynNsBuilderOf(L, sf, loc, false, true);
          if (builder === null) continue;
          body.push({
            kind: "if",
            cond: { kind: "strEq", negated: false, left: absRef(), right: str(native(sf.fileName)), type: BOOL, loc },
            then: attr === "json"
              ? reject("ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE", concat(str('Module "'), urlOf(), str('" is not of type "json"')))
              : [{ kind: "return", value: { kind: "call", callee: builder, args: [], type: promiseT, loc }, loc }],
            else_: [],
            loc,
          });
        }
        for (const jf of contextImportFiles(importer, pattern)) {
          if (!jf.endsWith(".json")) continue;
          body.push({
            kind: "if",
            cond: { kind: "strEq", negated: false, left: absRef(), right: str(native(jf)), type: BOOL, loc },
            then: attr === "json"
              ? [{ kind: "return", value: { kind: "call", callee: jsonImportFnOf(L, jf, loc), args: [], type: promiseT, loc }, loc }]
              : reject("ERR_IMPORT_ATTRIBUTE_MISSING", concat(str('Module "'), urlOf(), str('" needs an import attribute of "type: json"'))),
            else_: [],
            loc,
          });
        }
        const bare: IrExpr = {
          kind: "unary", op: "!",
          operand: {
            kind: "logical", op: "||",
            left: { kind: "strIntrinsic", method: "startsWith", receiver: spec, args: [str(".")], type: BOOL, loc },
            right: { kind: "strIntrinsic", method: "startsWith", receiver: spec, args: [str("/")], type: BOOL, loc },
            type: BOOL, loc,
          } as unknown as IrExpr,
          type: BOOL, loc,
        } as unknown as IrExpr;
        const exists: IrExpr = { kind: "libCall", fn: "fs.existsSync", args: [absRef()], type: BOOL, loc };
        body.push(
          { kind: "if", cond: bare, then: reject("ERR_MODULE_NOT_FOUND", concat(str("Cannot find package '"), spec, str(`' imported from ${native(importer)}`))), else_: [], loc },
          {
            kind: "if",
            cond: { kind: "unary", op: "!", operand: exists, type: BOOL, loc } as unknown as IrExpr,
            then: reject("ERR_MODULE_NOT_FOUND", concat(str("Cannot find module '"), absRef(), str(`' imported from ${native(importer)}`)), true),
            else_: [],
            loc,
          },
        );
        body.push({
          kind: "if",
          cond: { kind: "libCall", fn: "stats.isDirectory", args: [{ kind: "libCall", fn: "fs.statSync", args: [absRef()], type: STATS_T, loc }], type: BOOL, loc },
          then: reject("ERR_UNSUPPORTED_DIR_IMPORT", concat(str("Directory import '"), absRef(), str(`' is not supported resolving ES modules imported from ${native(importer)}`)), true),
          else_: [],
          loc,
        });
        body.push(...reject("ERR_MODULE_NOT_FOUND", concat(str("Cannot find module '"), absRef(), str(`' imported from ${native(importer)} (the file exists but was not part of the build)`)), true));
        L.liftedFns.push({
          name: fname,
          params: [{ localId: "spec.0", name: "spec", type: STRING }],
          returnType: promiseT,
          locals: [...L.ctx.locals, { id: "spec.0", name: "spec", type: STRING, mutable: false }],
          body,
          loc,
        });
      } finally {
        L.fnStack.pop();
      }
    }
    return { kind: "call", callee: fname, args: [specIr], type: { kind: "promise", inner: DYN }, loc };
  }

  function staticDynNsBuilderOf(L: Lowerer, dep: ts.SourceFile, loc: IrExpr["loc"], forRequire = false, ordered = false): string | null {
    const builders = ordered ? L.dynImportBuilders : forRequire ? L.dynExportsBuilders : L.dynNsBuilders;
    const cached = builders.get(dep);
    if (cached !== undefined) return cached;
    const initName = L.initNameOf.get(dep);
    if (initName === undefined) return null;
    // ORDERED (an import() of one of the program's own modules): the builder is an ASYNC function that parks one microtask first (Node
    // evaluates a module first reached through import() after the importer's synchronous code), then runs the module's init (awaiting it when
    // the module graph has top-level await) and answers the interned namespace.
    const isAsync = ordered && L.asyncInitFiles.has(dep);
    const objFn = ordered ? nsObjectFnOf(L, dep, loc) : null;
    if (ordered && objFn === null) return null;
    if (L.asyncInitFiles.has(dep) && !ordered) return null;
    // BEFORE the name is registered: a refusal raised after
    // `dynNsBuilders.set` leaves the call site naming a function that the
    // aborted body never pushed — measured, SC9001 "call to undeclared
    // function '%dynnsd.<tag>'", an ICE where a diagnostic belonged.
    if (!ordered) refuseNsSnapshotIfLive(L, dep);
    const rawTag = L.fileTag.get(dep) ?? "";
    const name = `${ordered ? "%dynimp." : forRequire ? "%dynexpd." : "%dynnsd."}${rawTag === "" ? "e." : rawTag.replace(/^%/, "")}`;
    builders.set(dep, name);
    const fnCtx = newFnCtx(true, null, null, DYN);
    if (ordered) fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const body: IrStmt[] = [];
      // SCRIPTC_DYNIMP_MUTANT=eager evaluates at the call site (no park): the control row 2710 must fail under it.
      const eager = process.env["SCRIPTC_DYNIMP_MUTANT"] === "eager";
      const park = (n: number): IrStmt[] =>
        Array.from({ length: eager ? 0 : n }, () => ({
          kind: "exprStmt" as const,
          expr: {
            kind: "awaitExpr" as const,
            value: { kind: "intrinsic" as const, name: "promise.resolve" as const, args: [], type: { kind: "promise" as const, inner: VOID }, loc },
            type: VOID,
            loc,
          },
          loc,
        }));
      // The import()'s settle time is Node's own loader depth, measured on v24 and v25 with a chain of `Promise.resolve().then` jobs: a module
      // already loaded (statically reachable from the entry, or imported before) settles its promise 8 jobs after the call; one Node has to
      // load and evaluate runs its body after 5 + 2 x (depth of its static import graph) jobs (a module with no imports: 5) and settles 6 jobs
      // after that. The builder parks that many microtasks around the evaluation so a program that interleaves its own promise work sees Node's
      // order. Deeper detail (a graph's TOP-LEVEL AWAIT, builtin imports) is not modeled beyond the same formula.
      const initStmts: IrStmt[] = [];
      // The entry module is running or has run (a synchronous entry has no run-once guard), so a self-import must not run its init again;
      // an ASYNC entry has the evaluation-promise cache, which the import awaits (Node: a top-level `await import(self)` never settles).
      if (!ordered || dep !== L.entry || isAsync) {
        L.noteEdge(initName);
        const initCall: IrExpr = { kind: "call", callee: initName, args: [], type: isAsync ? { kind: "promise", inner: VOID } : VOID, loc };
        const cyclePromiseId = ordered && isAsync ? L.asyncCyclePromiseOf.get(dep) : undefined;
        if (cyclePromiseId !== undefined) {
          // Node roots a cycle's evaluation at the first module actually imported at run time: start the requested member, discard its
          // promise and await the SCC's shared root before exposing the namespace.
          initStmts.push({ kind: "exprStmt", expr: initCall, loc });
          initStmts.push({
            kind: "exprStmt",
            expr: { kind: "awaitExpr", value: { kind: "varRef", localId: cyclePromiseId, type: { kind: "promise", inner: VOID }, loc }, type: VOID, loc },
            loc,
          });
        } else {
          initStmts.push({ kind: "exprStmt", expr: isAsync ? { kind: "awaitExpr", value: initCall, type: VOID, loc } : initCall, loc });
        }
      }
      if (!ordered) {
        body.push(...initStmts);
      } else if (staticallyLoadedModule(L, dep)) {
        body.push(...park(7), ...initStmts);
      } else {
        const seenGid = `%g.${rawTag === "" ? "e." : rawTag.replace(/^%/, "")}%dynimpseen`;
        L.globalsList.push({ id: seenGid, name: "%dynimpseen", type: BOOL, mutable: true });
        body.push({
          kind: "if",
          cond: { kind: "varRef", localId: seenGid, type: BOOL, loc },
          then: park(7),
          else_: [
            ...park(5 + 2 * staticImportDepth(L, dep)),
            ...initStmts,
            { kind: "assign", localId: seenGid, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
            ...park(5),
          ],
          loc,
        });
      }
      if (ordered) {
        // The namespace object is the module's interned one (nsObjectFnOf), shared with a static `import * as ns` used as a value.
        body.push({ kind: "return", value: { kind: "call", callee: objFn!, args: [], type: DYN, loc }, loc });
        L.liftedFns.push({ name, params: [], returnType: DYN, locals: L.ctx.locals, body, async: true as const, loc });
        return name;
      }
      // A CommonJS `export =` module holds ONE entry in getExports(), so
      // the ESM walk would build a namespace of `default` alone — see
      // cjsExportTableNsOf, which reads the name set off the module's
      // export table instead, the way Node reads it off its lexer.
      const cjs = cjsExportTableNsOf(L, dep, loc);
      const prelude: IrStmt[] = cjs?.prelude ?? [];
      const fields: { key: IrExpr; value: IrExpr }[] = cjs?.fields ?? esmNsFieldsOf(L, dep, loc, forRequire);
      // A module that opens with tsc's interop stamp (`Object.defineProperty(exports, "__esModule", { value: true })`) answers
      // `true` to `mod.__esModule` and lists it among its own property names, but not among its keys: the `__importDefault`
      // helper every tsc-compiled dependency runs reads it to choose between the module and `{ default: module }`. It is the
      // first own property (the stamp is the module's first statement): defined on the finished snapshot, non-enumerable
      // as defineProperty's defaults make it; the runtime places it first (scr_hid_lead).
      const stamped = forRequire && dep.statements.some((st) => ts.isExpressionStatement(st) && isEsModuleStamp(st.expression));
      // INTERNED, because Node answers the SAME namespace object for
      // every import of one module: measured on v25.9.0, two `import()`
      // sites of one package compare `===` true, and two fresh literals
      // compared false. The object is built on first call into a module
      // global and every later call returns that one.
      const tagOut = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
      const nsGid = `%g.${tagOut}${forRequire ? "%dynexpobj" : "%dynnsobj"}`;
      const builtGid = `%g.${tagOut}${forRequire ? "%dynexpbuilt" : "%dynnsbuilt"}`;
      L.globalsList.push({ id: nsGid, name: "%dynnsobj", type: DYN, mutable: true });
      L.globalsList.push({ id: builtGid, name: "%dynnsbuilt", type: BOOL, mutable: true });
      body.push({
        kind: "if",
        cond: { kind: "varRef", localId: builtGid, type: BOOL, loc },
        then: [],
        else_: [
          // The CJS path's per-name slots, computed ONCE so the namespace
          // key and the `default` object's key are one value (empty for
          // an ESM dependency, whose fields are self-contained).
          ...prelude,
          {
            kind: "assign",
            localId: nsGid,
            value: { kind: "dynObjLit", fields, staticCopy: true, type: DYN, loc },
            loc,
          },
          ...(stamped
            ? [
                {
                  kind: "exprStmt" as const,
                  expr: {
                    kind: "libCall" as const,
                    fn: "dyn.defineProp" as const,
                    args: [
                      { kind: "varRef" as const, localId: nsGid, type: DYN, loc },
                      { kind: "strLit" as const, value: "__esModule", type: STRING, loc },
                      {
                        kind: "dynObjLit" as const,
                        fields: [{ key: { kind: "strLit" as const, value: "value", type: STRING, loc }, value: { kind: "dynFrom" as const, value: { kind: "boolLit" as const, value: true, type: BOOL, loc }, type: DYN, loc } }],
                        type: DYN,
                        loc,
                      },
                    ],
                    type: DYN,
                    loc,
                  },
                  loc,
                },
              ]
            : []),
          { kind: "assign", localId: builtGid, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
        ],
        loc,
      });
      body.push({ kind: "return", value: { kind: "varRef", localId: nsGid, type: DYN, loc }, loc });
      const ctx = L.ctx;
      // No `captures` key, for the reason dynEvalOnceOf states above and
      // for the same call shape: this builder is CALLED BY NAME
      // (`{ kind: "call", callee: name }` at the import site), and a
      // captures array — even an EMPTY one — marks a function as a lifted
      // CLOSURE, so both backends give it the `sc_env` parameter a direct
      // call does not pass. Measured on the C backend before this line
      // changed: `main.c:368: error: too few arguments to function call,
      // single argument 'sc_env' was not specified`, i.e. the ONE path
      // that materializes a first-class namespace value in the static
      // lane did not compile at all.
      //
      // The body genuinely captures nothing — it calls the module's
      // %init and reads module GLOBALS — so an entry in `ctx.captures`
      // means some export path started closing over a local, and the
      // silent answer would be a namespace field reading whatever
      // `sc_env` happened to be. Refuse instead.
      if ((ctx.captures ?? []).length !== 0) {
        L.unsupported(
          "SC1090",
          dep,
          `a namespace of '${baseNameOf(dep.fileName)}' whose exports close over local storage ` +
            `(the builder is called by name and has no environment to close over)`,
        );
      }
      L.liftedFns.push({
        name,
        params: [],
        returnType: DYN,
        locals: ctx.locals,
        body,
        ...(ordered ? { async: true as const } : {}),
        loc,
      });
    } finally {
      L.fnStack.pop();
    }
    return name;
  }

/** One export's checked-dynamic value for the static namespace object —
   * the dyn boxing set (dyn globals by reference, convertible values
   * through dynFrom's deep copy, boxable closures through the function
   * boundary), with every un-boxable export crossing as a TRAP function
   * that throws its pointed fence when CALLED — the namespace still
   * builds (the island path's stance: Node resolves it; only the USE has
   * no compiled story). Null for exports that do not exist at runtime
   * (type-only). */
  function exportDynValue(L: Lowerer, name: string, sym: ts.Symbol, loc: IrExpr["loc"], discarded = false, readable = false): IrExpr | null {
    const trap = (what: string): IrExpr => {
      const at = L.checker.declarationsOf(resolved)[0];
      if (!discarded && at !== undefined) L.pushAdvice(namespaceExportStubAdvice(name, baseNameOf(at.getSourceFile().fileName), `it is ${what}`, locOf(at)));
      return dynTrapFnValue(L, `the '${name}' export is ${what} of the compiled program, which cannot cross into 'unknown' yet`, loc);
    };
    let resolved = sym;
    if (sym.flags & ts.SymbolFlags.Alias) {
      for (const d of L.checker.declarationsOf(sym)) {
        if (ts.isExportSpecifier(d)) {
          const exportDecl = d.parent.parent;
          if (d.isTypeOnly || (ts.isExportDeclaration(exportDecl) && exportDecl.isTypeOnly)) return null;
        }
        if (ts.isImportSpecifier(d)) {
          const clause = d.parent.parent;
          if (d.isTypeOnly || (ts.isImportClause(clause) && clause.phaseModifier === ts.SyntaxKind.TypeKeyword)) return null;
        }
      }
      resolved = L.checker.getAliasedSymbol(sym);
    }
    if (!(resolved.flags & ts.SymbolFlags.Value)) return null; // pure type surface
    const g = L.globalsBySymbol.get(resolved);
    if (g) {
      const ref: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc };
      if (g.type.kind === "dyn") return ref;
      if (g.type.kind === "undefinedT") return dynUndefinedExpr(loc);
      if (g.type.kind === "func") {
        return canBoxFuncIntoDyn(g.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
          ? { kind: "dynFrom", value: ref, type: DYN, loc }
          : trap(`a function value of type '${L.fmt(g.type)}'`);
      }
      if (L.dynConvertible(g.type)) return { kind: "dynFrom", value: ref, type: DYN, loc };
      return trap(`a value of type '${L.fmt(g.type)}'`);
    }
    const sig = L.fnSigsBySymbol.get(resolved);
    const decl0 = L.checker.declarationsOf(resolved).find(
      (d) => ts.isFunctionDeclaration(d) && (ts.isSourceFile(d.parent) || L.nsBlocks.get(d.parent) === "flattened"),
    );
    // A member whose body does not compile is a warned stub (Lowerer.denyUnloweredExports).
    const weakKeyOf = (): string => {
      const at = L.checker.declarationsOf(resolved)[0]!;
      return `${at.getSourceFile().fileName}:${at.pos}`;
    };
    const generic = L.genericFnsBySymbol.get(resolved);
    const why = (sig && decl0) || generic !== undefined ? L.deniedExports.get(weakKeyOf()) : undefined;
    if (why !== undefined) return trap(`a function whose body does not compile (${why})`);
    if (sig && decl0) {
      // The same value the identifier spelling takes: an omitted argument arrives as undefined and the callee applies its default.
      const funcType = declaredFnValueType(sig);
      if (!canBoxFuncIntoDyn(funcType, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
        return trap(`a function of type '${L.fmt(funcType)}'`);
      }
      L.weakly(weakKeyOf(), () => L.noteEdge(sig.name));
      return {
        kind: "dynFrom",
        value: { kind: "closure", fnName: sig.name, captures: [], type: funcType, loc },
        type: DYN,
        loc,
      };
    }
    if (generic !== undefined) {
      const value = L.weakly(weakKeyOf(), () => untypedGenericValue(L, generic));
      if (typeof value === "string") return trap(`a generic function (${value})`);
      const valueType = value.type as IrType & { kind: "func" };
      if (!canBoxFuncIntoDyn(valueType, (id) => L.shapes.get(id), (id) => L.unions.get(id))) return trap(`a generic function of type '${L.fmt(valueType)}'`);
      return { kind: "dynFrom", value, type: DYN, loc };
    }
    const flags = resolved.flags;
    if (flags & ts.SymbolFlags.Class) {
      // A class the program compiled crosses as its class VALUE (a classval box), the same box `new Cls` and `x instanceof Cls` read through; only a
      // class with no compiled declaration has nothing to box.
      // A class declared in a declaration file crosses as its compiled TWIN's class, the one the binary holds and the checker's types name.
      const classDecl = L.checker.declarationsOf(resolved).find(ts.isClassDeclaration);
      const twinDecl = classDecl !== undefined ? L.declTwinClassDecl(classDecl) : null;
      const twinSym = twinDecl?.name !== undefined ? L.checker.getSymbolAtLocation(twinDecl.name) : undefined;
      const info = L.classBySymbol.get(twinSym ?? resolved);
      if (info !== undefined) {
        return { kind: "dynFrom", value: { kind: "classRef", className: info.def.name, type: { kind: "classval", className: info.def.name }, loc }, type: DYN, loc };
      }
      return trap("a class");
    }
    // A CommonJS module's whole value (a default import of it, re-exported): what `require` of that module answers.
    const whole = wholeCjsModuleOf(L, resolved);
    if (whole !== null && !wholeValuesBuilding.has(whole) && wholeValueBuildable(L, whole)) {
      wholeValuesBuilding.add(whole);
      try {
        const value = requireDepValueOf(L, whole, loc);
        if (value !== null) return value;
      } finally {
        wholeValuesBuilding.delete(whole);
      }
    }
    if (flags & ts.SymbolFlags.Enum) return trap("an enum object");
    if (flags & ts.SymbolFlags.ValueModule || flags & ts.SymbolFlags.NamespaceModule) {
      return trap("a namespace object");
    }
    return readable ? null : trap("a binding");
  }

  const wholeValuesBuilding = new Set<ts.SourceFile>();

  /** True when `requireDepValueOf` builds `dep`'s value without refusing: a stub here must not turn into a build error. */
  function wholeValueBuildable(L: Lowerer, dep: ts.SourceFile): boolean {
    if (L.initNameOf.get(dep) === undefined || L.asyncInitFiles.has(dep)) return false;
    const exports = L.checker.getSymbolAtLocation(dep)?.getExports();
    let mutable = false;
    exports?.forEach((sym: ts.Symbol) => {
      mutable ||= L.checker.declarationsOf(sym).some((d) => ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) === 0);
    });
    if (mutable) return false;
    if (exports?.get("export=" as ts.__String) === undefined) return true;
    const table = cjsKeptExportTableOf(dep);
    return table !== null && table.properties.every((p) => (ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer)) || ts.isShorthandPropertyAssignment(p));
  }

  /** The CommonJS module `symbol` is the whole value of: its module symbol, or its `module.exports =` export. */
  function wholeCjsModuleOf(L: Lowerer, symbol: ts.Symbol): ts.SourceFile | null {
    const d = L.checker.declarationsOf(symbol)[0];
    if (d === undefined) return null;
    const sf = d.getSourceFile();
    if (!isCjsJsFile(sf)) return null;
    if (d === sf) return sf;
    return L.checker.getSymbolAtLocation(sf)?.getExports().get("export=" as ts.__String) === symbol ? sf : null;
  }

/** A checked-dynamic value whose any CALL throws the pointed fence: a
   * boxed zero-param closure whose body is the runtime fence — `typeof`
   * answers "function", property probes answer like a function's, and
   * only invoking it throws (the island trap's stance, one tier over). */
  function dynTrapFnValue(L: Lowerer, message: string, loc: IrExpr["loc"]): IrExpr {
    const fnName = `%fn${L.lambdaCounter++}_dyntrap`;
    L.liftedFns.push({
      name: fnName,
      params: [],
      returnType: VOID,
      locals: [],
      captures: [],
      // CENSUS: `message` arrives from exportDynValue with no `[SCxxxx at
      // file:line]`, so this refusal is untagged.  Attributed by host name
      // (`%fnN_dyntrap`) in `scripts/tu-census.mjs`.
      body: [{ kind: "runtimeFence", code: "SC1090", message, loc }],
      loc,
    });
    return {
      kind: "dynFrom",
      value: { kind: "closure", fnName, captures: [], type: { kind: "func", params: [], ret: VOID }, loc },
      type: DYN,
      loc,
    };
  }

/** An object literal built NATIVELY in the island — one engine object,
   * each field marshaled individually (nested object/array literals
   * recurse, island handles pass straight through, everything else takes
   * the JSON-safe copy-marshal). The same jsOp the 'any'-contextual
   * literal path emits, callable from lowerings that KNOW the literal is
   * island-bound (fetch's init) even when the contextual type is a union
   * the generic path declines. Identifier AND string-literal keys — engine
   * property names have no identifier restriction ("content-type"). */
  export function lowerIslandObjectLiteral(L: Lowerer, expr: ts.ObjectLiteralExpression): IrExpr {
    const loc = locOf(expr);
    const args: IrExpr[] = [];
    for (const prop of expr.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
      ) {
        L.unsupported(
          "SC1090",
          prop,
          "this property form in an island-built object literal (only `name: value` is supported)",
        );
      }
      const nameLoc = locOf(prop.name);
      args.push({
        kind: "jsMarshal",
        value: { kind: "strLit", value: prop.name.text, type: STRING, loc: nameLoc },
        type: JSVAL, loc: nameLoc,
      });
      const init = prop.initializer;
      if (ts.isObjectLiteralExpression(init)) {
        args.push(lowerIslandObjectLiteral(L, init));
      } else if (ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement)) {
        const elems = init.elements.map((el) => L.jsvalIn(L.lowerExpr(el), el));
        args.push({ kind: "jsOp", op: "arrLit", args: elems, type: JSVAL, loc: locOf(init) });
      } else {
        args.push(L.jsvalIn(L.lowerExpr(init), init));
      }
    }
    return { kind: "jsOp", op: "objLit", args, type: JSVAL, loc };
  }

/** Method calls on the island-backed ambient surface: `Math.<fn>(...)`
   * (the engine's own Math object executes) and the number/string methods
   * the static runtime doesn't implement (`x.toPrecision(2)`,
   * `s.replace("a", "b")`, ...). Each site is self-contained — the receiver
   * and arguments marshal in, the engine executes with JS-exact semantics,
   * and the result exits (validated) to the DECLARED static return type,
   * so no jsval leaks into the program's types. tsc has already checked
   * receiver, arity, and argument types against ambient/scriptc.d.ts; an
   * ambient member missing from ISLAND_SURFACE returns null into the
   * existing generic rejections. */
  export function lowerIslandMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(access, call)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    const finish = (receiver: IrExpr, entry: IslandFnEntry): IrExpr => {
      const args = call.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
      const result: IrExpr = {
        kind: "jsOp", op: "callMethod", name, args: [receiver, ...args], type: JSVAL, loc,
      };
      return { kind: "jsExit", value: result, type: entry.ret, loc };
    };
    // `AbortSignal.timeout(ms)` / `.abort(reason?)` / `.any(signals)` —
    // the fetch-cancellation ambient: the engine's own AbortSignal mints
    // the signal, which stays a HANDLE (its checker type, AbortSignal,
    // maps to jsval — see ISLAND_AMBIENT_TYPES) so it can ride a
    // RequestInit literal into fetch without a JSON detour. The prelude
    // implements all three statics.
    {
      const sigMember = L.stdlibGlobalMember(access, "AbortSignal");
      if (
        (sigMember === "timeout" || sigMember === "abort" || sigMember === "any") &&
        call.arguments.length <= 1 &&
        (sigMember === "abort" || call.arguments.length === 1)
      ) {
        L.requireDynamicApi(`'AbortSignal.${sigMember}'`, call);
        const args = call.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
        const signalGlobal: IrExpr = {
          kind: "jsOp", op: "globalGet", name: "AbortSignal", args: [], type: JSVAL, loc,
        };
        return {
          kind: "jsOp", op: "callMethod", name: sigMember,
          args: [signalGlobal, ...args], type: JSVAL, loc,
        };
      }
    }
    const isMath = L.stdlibGlobalMember(access, "Math") !== null;
    // The STATIC Math members (floor/min/max/random): one C call IS the
    // JS operation — no island, no --dynamic. Only the tabled arity with
    // plain (non-spread) arguments takes this path; other forms fall
    // through to the spread fold / island / lib fence below.
    const staticMath = isMath ? own(STATIC_MATH_FNS, name) : undefined;
    if (
      staticMath &&
      call.arguments.every((a) => !ts.isSpreadElement(a))
    ) {
      // Math.max/Math.min at ANY plain arity — Node's are variadic. The
      // spec's reduction is a left fold of the same NaN-poisoning
      // ±0-ordered scalar compare the two-arg form lowers to, so n
      // arguments nest n-1 scalar calls (arguments still evaluate left to
      // right, before any compare that involves them). One argument is
      // the value itself (every argument here is number-typed, so the
      // spec's ToNumber is the identity — NaN included), and zero
      // arguments are the fold's seed: -Infinity for max, +Infinity for
      // min, exactly Node.
      if (name === "max" || name === "min") {
        if (call.arguments.length === 0) {
          return { kind: "numLit", value: name === "max" ? -Infinity : Infinity, type: F64, loc };
        }
        const args = call.arguments.map((a) => L.lowerExprExpecting(a, F64));
        let acc = args[0]!;
        for (let i = 1; i < args.length; i++) {
          acc = { kind: "libCall", fn: staticMath.fn, args: [acc, args[i]!], type: F64, loc };
        }
        return acc;
      }
      if (call.arguments.length === staticMath.arity) {
        // Math.fround over an untyped (dyn) argument is ToNumber, spelled the
        // way unary plus spells it (dyn.toNumber): fround accepts any value,
        // so the checked cast lowerExprExpecting would emit is wrong for a
        // non-number argument (it refuses where JS converts).
        const args = call.arguments.map((a) => {
          if (staticMath.fn !== "math.fround") return L.lowerExprExpecting(a, F64);
          const raw = L.lowerExpr(a);
          if (raw.type.kind === "dyn") {
            return { kind: "libCall", fn: "dyn.toNumber", args: [raw], type: F64, loc } as IrExpr;
          }
          return L.coerceInto(a, raw, F64);
        });
        return { kind: "libCall", fn: staticMath.fn, args, type: F64, loc };
      }
    }
    // `Math.max(...xs)` / `Math.min(...xs)` over a number[]: a STATIC
    // runtime fold (JS-exact: NaN poisons, ±0 order by the JS rules, the
    // empty array yields ∓Infinity like the zero-arg calls) — no island
    // involved, so it works without --dynamic too.
    //
    // MIXED lists (`Math.max(a, ...xs)`, `Math.max(...xs, b, ...ys)`) fold
    // the same way, and the fold is exact rather than approximate: max and
    // min are associative under the JS rules the two scalar lib calls
    // already implement — NaN poisons through either operand, and the
    // ±0 ordering (+0 above -0 for max, below for min) is a total order on
    // the values that survives regrouping. An empty spread contributes the
    // fold's identity (∓Infinity), which is what `math.maxArr`/`minArr`
    // already answer for an empty array, so `Math.max(a, ...[])` is `a`
    // exactly as Node has it. Operands lower in ARGUMENT ORDER and each
    // nests one level deeper, so the left-to-right evaluation JS specifies
    // is the order the emitted calls evaluate in.
    if (
      isMath &&
      (name === "max" || name === "min") &&
      call.arguments.length > 0 &&
      call.arguments.some((a) => ts.isSpreadElement(a))
    ) {
      const arrFn = name === "max" ? "math.maxArr" : "math.minArr";
      const scalarFn = name === "max" ? "math.max" : "math.min";
      let acc: IrExpr | null = null;
      for (const a of call.arguments) {
        let operand: IrExpr;
        if (ts.isSpreadElement(a)) {
          // An inline `[1, 2]` in the spread has a TUPLE checker type (the
          // rest parameter's contextual type pins the positions), and the
          // fold wants the array it spells. Build it at number[] where the
          // syntax allows; every other operand lowers as itself and meets
          // the named fence below if it is not one.
          let inner: ts.Expression = a.expression;
          while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
          const src = ts.isArrayLiteralExpression(inner)
            ? L.lowerExprExpecting(a.expression, arrayOf(F64))
            : L.lowerExpr(a.expression);
          if (src.type.kind !== "array" || src.type.elem.kind !== "f64") {
            L.unsupported(
              "SC1090",
              a,
              `spreading '${L.fmt(src.type)}' into Math.${name} (only a number[] spreads)`,
            );
          }
          operand = { kind: "libCall", fn: arrFn, args: [src], type: F64, loc };
        } else {
          operand = L.lowerExprExpecting(a, F64);
        }
        acc = acc === null
          ? operand
          : { kind: "libCall", fn: scalarFn, args: [acc, operand], type: F64, loc };
      }
      return acc!;
    }
    const mathFn = isMath ? own(ISLAND_SURFACE.math.fns, name) : undefined;
    if (mathFn && call.arguments.length === mathFn.args.length) {
      L.requireDynamicApi(`'Math.${name}'`, call);
      return finish(
        { kind: "jsOp", op: "globalGet", name: "Math", args: [], type: JSVAL, loc },
        mathFn,
      );
    }
    const kind = L.mapTypeOf(L.typeOf(access.expression))?.kind;
    const entry =
      kind === "f64"
        ? own(ISLAND_SURFACE.number, name)
        : kind === "string"
          ? own(ISLAND_SURFACE.string, name)
          : undefined;
    if (!entry || call.arguments.length !== entry.args.length) return null;
    if (!L.isStdlibMember(access)) return null;
    L.requireDynamicApi(
      `'.${name}()' on ${kind === "f64" ? "numbers" : "strings"}`,
      call,
    );
    return finish(L.jsvalIn(L.lowerExpr(access.expression), access.expression), entry);
  }

/** `Math.PI` / `Math.LN2` / … property READS. A Math constant is a
   * LITERAL — the spec pins each one to a double, and the same double is
   * what Node answers — so it folds to a numLit in every build. It used
   * to go through the island's getProp, which meant `Math.PI` needed
   * --dynamic and `Math.LN2` (declared but untabled) fell through to the
   * lib fence; both were accidents of the table, not of the value.
   *
   * Math methods referenced without a call are rejected specifically (no
   * value form exists, --dynamic or not). Null for non-Math receivers
   * (the property chain keeps trying), and null for any island-tabled
   * property the constants table does not name. */
  export function lowerMathProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    const member = L.stdlibGlobalMember(expr, "Math");
    if (member === null) return null;
    const loc = locOf(expr);
    const constant = own(STATIC_MATH_CONSTS, member);
    if (constant !== undefined) return { kind: "numLit", value: constant, type: F64, loc };
    const propType = own(ISLAND_SURFACE.math.props, member);
    if (propType !== undefined) {
      L.requireDynamicApi(`'Math.${member}'`, expr);
      const math: IrExpr = { kind: "jsOp", op: "globalGet", name: "Math", args: [], type: JSVAL, loc };
      const read: IrExpr = { kind: "jsOp", op: "getProp", name: member, args: [math], type: JSVAL, loc };
      return { kind: "jsExit", value: read, type: propType, loc };
    }
    {
      const lifted = mathStaticFnValueOf(L, expr, member);
      if (lifted) return lifted;
    }
    if (
      own(ISLAND_SURFACE.math.fns, member) !== undefined ||
      own(STATIC_MATH_FNS, member) !== undefined
    ) {
      L.unsupported("SC1090", expr, `Math methods as values (call '${member}' directly)`);
    }
    return null; // declared-but-untabled members fall through generically
  }

/** A Math static with a STATIC lowering — `pow`, `floor`, `abs`, `log`,
   * … — taken as a VALUE rather than called, as a memoized lifted
   * function. The `numberStaticPredicateFnValueOf` lift (lower-builtins.ts),
   * one surface over, and for the same reason: a builtin lowers to a
   * libCall at its CALL sites, so it has no closure to hand out and the
   * bare member read fenced.
   *
   * The bundled `long` library is the caller that matters:
   *
   *     var pow = Math.pow;                       // long/umd/index.js
   *     ... s = a <= 48 ? 1 : pow(2, a - 48);     // Long.prototype.divide
   *     ... radixToPower = fromNumber(pow(radix, 6));
   *
   * — the static bound once at module scope and called through the
   * binding, which is how a minifier spells any repeated builtin.
   *
   * The admission rule is the CHECKER's type, not a table of arities: the
   * lift is built only when the declared type maps to exactly
   * `(f64 × arity) => f64`, which is what `lib.es5.d.ts` declares for
   * every fixed-arity entry of STATIC_MATH_FNS. `min`/`max` are declared
   * `(...values: number[]) => number`, which does not map to that shape,
   * so they keep the fence rather than silently becoming binary — the
   * one place where the n-ary call form and a value form would disagree.
   *
   * One divergence, stated (the Number lift's, verbatim): the closure is
   * a fresh allocation per read, so `Math.pow === Math.pow` is false
   * where Node says true. No lowered function value in this compiler
   * carries JS's identity.
   *
   * STATIC builds only — under --dynamic the island owns the value
   * position, exactly as the Number lift does. Memoized per program, per
   * member. Null for everything else. */
  function mathStaticFnValueOf(
    L: Lowerer,
    expr: ts.PropertyAccessExpression,
    member: string,
  ): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (L.dynamic) return null;
    // The CALL form is lowerMathCall's — including the arities and the
    // n-ary min/max fold it handles, which must keep their own paths.
    const parent = expr.parent;
    if (parent && ts.isCallExpression(parent) && parent.expression === expr) return null;
    const entry = own(STATIC_MATH_FNS, member);
    if (entry === undefined) return null;
    const params: IrType[] = [];
    for (let i = 0; i < entry.arity; i++) params.push(F64);
    const fnT = funcOf(params, F64);
    const ft = L.mapTypeOf(L.typeOf(expr));
    if (ft === null || ft === undefined || !typeEquals(ft, fnT)) return null;
    const loc = locOf(expr);
    const name = `%math.${member}.value`;
    if (!L.liftedFns.some((f) => f.name === name)) {
      const ids = params.map((_, i) => `v.${i}`);
      L.liftedFns.push({
        name,
        params: ids.map((id, i) => ({ localId: id, name: `v${i}`, type: F64 })),
        returnType: F64,
        locals: ids.map((id, i) => ({ id, name: `v${i}`, type: F64, mutable: false })),
        body: [
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: entry.fn,
              args: ids.map((id) => ({ kind: "varRef", localId: id, type: F64, loc }) as IrExpr),
              type: F64,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "closure", fnName: name, captures: [], type: fnT, loc };
  }

/** The npm package a type is declared by ("commander", "@scope/pkg"),
   * or null when the type isn't package-declared. Union parts are searched
   * too: `string | Command` fails mapping as a whole, but the blame (and
   * the --dynamic attribution) belongs to the package-declared part. */
  export function npmPackageOf(L: Lowerer, type: ts.Type): string | null {
    const pkg = L.npmPackageOfSymbol(type.getAliasSymbol() ?? type.getSymbol());
    if (pkg) return pkg;
    if (type.isUnionType()) {
      for (const part of ts.constituentTypes(type)) {
        const partPkg = L.npmPackageOf(part);
        if (partPkg) return partPkg;
      }
    }
    return null;
  }

/** The npm chokepoint for member reads and method calls in a STATIC
   * build: a receiver whose type (or member whose symbol) a package's
   * .d.ts declares means the operation runs in the embedded engine —
   * attribute the site to the package instead of the generic property/
   * method rejection. No-op under --dynamic (the island paths claimed
   * these) and for non-package receivers, so callers' fallbacks apply. */
  export function npmMemberFence(L: Lowerer, access: ts.PropertyAccessExpression): void {
    if (L.dynamic) return;
    const pkg =
      L.npmPackageOf(L.typeOf(access.expression)) ??
      L.npmPackageOfSymbol(L.checker.getSymbolAtLocation(access.name));
    if (!pkg) return;
    L.pushDiag(requiresDynamicPackageDiag(pkg, locOf(access)));
    throw new PoisonError();
  }

/** The npm package a SYMBOL is declared by, or null. The symbol half of
   * npmPackageOf, also asked directly for import-alias bindings (whose
   * aliased symbol is the package's export). */
  export function npmPackageOfSymbol(L: Lowerer, sym: ts.Symbol | undefined): string | null {
    const decls = sym ? L.checker.declarationsOf(sym) : undefined;
    if (!decls || decls.length === 0) return null;
    if (!decls.every((d) => L.isNpmFile(d.getSourceFile()))) return null;
    const declaredBy = npmPackageNameOf(decls[0]!.getSourceFile().fileName);
    if (declaredBy === null) return null;
    // The DECLARATION lives in the @types twin; the VALUE belongs to the
    // package that twin types, and that is what this diagnostic must name.
    // See runtimePackageOfTypesPackage: a declarations-only package ships
    // nothing that could "run in the embedded dynamic engine", and naming
    // it points the author at a package the program never imported.
    return runtimePackageOfTypesPackage(declaredBy) ?? declaredBy;
  }
