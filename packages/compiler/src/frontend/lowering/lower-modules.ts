/* Module-graph lowering: splitting each source file into its parts, the
 * program-collection pass (signatures, classes, globals — reachability
 * seeds), npm/JSON import collection, per-file %init functions, %main, and
 * the module artifacts (globals, embedded npm tables) the IR module carries. */
import { checkedAnswer, MEMO_CHECK, memoBypassed } from "../../ir/memo-check.js";
import { enumAliasSymbolOf, enumDestructureDecl } from "./lower-enums.js";
import { agentPortPaths } from "../node-agent-port.js";
import { isStringCallAliasDecl } from "./lower-builtins.js";
import * as ts from "../ts7/adapter.js";
import { poisonedRecordShapeDiag } from "../../diagnostics/diagnostic.js";
import type { Lowerer } from "./lowerer.js";
import { CLASSVAL_DYN, CLASS_BUILTIN_CTORLESS, CLASS_NO_DYN_NEW } from "../../ir/nodes.js";
import { dynNewDrivable } from "./lower-evalclass.js";
import { uniformTupleArrayExpectation } from "./lower-stmts.js";
import { registerAbsentGlobal } from "./lower-absent.js";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";
import { NpmGraphBuilder, packageNameOfPath, probeNodeImportRefusal, probeNodeRequireRefusal } from "../npm.js";
import { isNpmStaticPackage } from "../npm-static.js";
import { isJsSourceFileName, isRelativeSpecifier } from "../shared.js";
import { canonicalBuiltinModule, cjsExportAssignmentOf, cjsKeyedForEachOf, cjsWholeExportAssignmentOf, cjsExportDiscardReason, cjsExportTargetLiteral, commaWholeExportRecordOf, contextImportFiles, contextImportPattern, dynamicImportSpecOf, isCjsJsFile, isJsSourceFile, isModuleExportsAccess, isRequireStatement, locOf, makeCycleAdmission, orderedImportsOf, resolveImport, resolveNpmImport } from "../program.js";
import { cjsExportRecordOf, cjsExportRecordInit, cjsExportRecordCreate } from "./cjs-export-record.js";
import { dynReplaceOf, liveExportsOf } from "./cjs-live-exports.js";
import { isEarlyReadCycleExports } from "../program.js";
import { cjsExportsBagOf, cjsModExpOf, isWebCryptoValueExpr, webCryptoGlobalDestructure } from "./lower-exprs.js";
import { npmStaticDepSf7, resolveProjectImportSf7 } from "../program.js";
import type { CycleEdge } from "../program.js";
import { invalidJsonModuleDiag, npmEmbedFailedDiag, requiresDynamicImportDiag } from "../../diagnostics/diagnostic.js";
import { typeEquals, BOOL, DYN, IrClassDef, IrExpr, IrFunction, IrGlobal, IrLocal, IrRecordShape, IrStmt, IrType, IrUnionDef, JSVAL, RUNTIME_ERROR_CLASSES, STRING, SrcLoc, VOID, arrayOf, canConvertToDyn, isUnitType } from "../../ir/nodes.js";
import { ENTRY_NAME, PoisonError, boundIdentifiersOf, dynFallbackType, dynUndefinedExpr, importCallHandleType, aliasesEvolvingDynArray, noteEvolvingDynArray, newFnCtx, uncheckedOverloadHandleCall } from "./lowerer.js";
import { builtinMemberRequireDecl, builtinNamespaceCastAliasOf, builtinNamespaceDestructureModuleOf, createRequireBindingDecl, createRequireNamespaceDecl, createRequireSpecOf, isPromisifyCall, requireFnValueDeclType } from "./lower-builtins.js";
import { isShadowableMethodRead } from "./lower-exprs.js";
import { jsLetWidened, jsWidenedCallBinding, bindingNeverReassigned, bindingContextualGenericFnNodeOf, bindingGenericFnAliasInfoOf, bindingGenericFnInfoOf, bindingGenericFnNodeOf, deadUnmappableBinding, implicitLocalFnInfoOf, implicitLocalFnNodeOf, islandRestSlotType, nullishGenericBindingUnitOf, hasOwnPropertyAliasDecl } from "./lower-calls.js";
import { deadBranchSkippable, statementAlwaysThrowsOnRequire } from "../require-throws.js";
import { irAlwaysExits, evolvingArrayTypedSlot, fileEvolvedArraySlot, dynAliasBindingIsDyn, isVarDeclared, jsEvolvingObjectLiteralInit, keyedReadGlobalArmedType, keyedReadGlobalIsDyn, numericIteratorSourceOf, provenanceElidedConstDecl } from "./lower-stmts.js";
import { streamClassAliasDecl } from "./lower-stream.js";
import { builtinImportAwaitSpecOf, dynImportBindingDepOf } from "./lower-island.js";
import { bufferSpeciesAliasDecl } from "./lower-containers.js";
import { diffieHellmanFnValueDeclType, objectStaticFnValueDeclType, stdlibBufferVarAliasDecl, stdlibGlobalAliasDecl } from "./surfaces.js";
import { builtinFnValueDeclType, timerGlobalDeclType } from "./lower-fnvalue.js";
import { collectNamespaceStmt, nsPathPrefix, trapDeclRootOf } from "./lower-namespaces.js";
import { collectExpandoMembers, expandoBindStmts } from "./lower-expando.js";
import { collectProtoDataNames } from "./lower-protodata.js";
import { isUnitOnlyTsType, unitOnlyUnion } from "../types.js";
import type { ClassInfo } from "./lower-classes.js";
import { scanInstanceOverrides } from "./lower-instoverride.js";
import { isAnyDynContainer, inferContainerTypeFromUses, decoratorNodesOf, genericIfaceBindingKeepsClass, guaranteedDefinitionThrow, bindingHoldsItsInitializer, castAliasedClassRefOf, constructedClassInfoOf, adoptedInstanceClassOf, inheritsBuiltinStreamCtor } from "./lower-classes.js";
import { isMixinFnBinding, mixinResultBindingClassOf } from "./lower-mixins.js";
import { customInspectRegistration } from "./lower-inspect.js";

/** One file's declarations, split for collection and init-body lowering. */
export interface FileParts {
  sf: ts.SourceFile;
  fnDecls: ts.FunctionDeclaration[];
  classDecls: ts.ClassDeclaration[];
  topStmts: ts.Statement[];
}

/** A binding initialized by `new Proxy(...)` holds a checked-dynamic PROXY value
 * whatever its checker type is (the target's `{ a: number }`): every property
 * operation on it has to take the dyn path to reach the traps. Each read of
 * such a binding is therefore typed `any` for the lowering. Registered once
 * per file, before any body lowers. */
/** An object literal whose method bodies read their OWN `this` (a nested
 * non-arrow function or class has its own; arrows inherit the method's). */
function literalNeedsDynThis(lit: ts.ObjectLiteralExpression): boolean {
  if (literalMethodsReadThis(lit)) return true;
  for (const p of lit.properties) {
    if (ts.isPropertyAssignment(p) && exprNeedsDynThis(p.initializer)) return true;
  }
  return false;
}

/** An object literal that needs the dyn build, or an array literal holding
 * one (at any depth through array literals). */
function exprNeedsDynThis(e0: ts.Expression): boolean {
  let e = e0;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isObjectLiteralExpression(e)) return literalNeedsDynThis(e);
  if (ts.isArrayLiteralExpression(e)) return e.elements.some((el) => !ts.isSpreadElement(el) && exprNeedsDynThis(el));
  return false;
}

function literalMethodsReadThis(lit: ts.ObjectLiteralExpression): boolean {
  const walk = (n: ts.Node): boolean => {
    if (n.kind === ts.SyntaxKind.ThisKeyword) return true;
    let found = false;
    ts.forEachChild(n, (c) => {
      if (found) return;
      if (
        ts.isFunctionDeclaration(c) || ts.isFunctionExpression(c) || (ts.isClassDeclaration(c) || ts.isClassExpression(c)) ||
        ts.isMethodDeclaration(c) || ts.isGetAccessor(c) || ts.isSetAccessor(c)
      ) return;
      if (walk(c)) found = true;
    });
    return found;
  };
  for (const p of lit.properties) {
    if (ts.isMethodDeclaration(p) && p.typeParameters === undefined && p.body !== undefined && walk(p.body)) return true;
    if (
      ts.isPropertyAssignment(p) && ts.isFunctionExpression(p.initializer) &&
      walk(p.initializer.body)
    ) return true;
    if ((ts.isGetAccessor(p) || ts.isSetAccessor(p)) && p.body !== undefined && walk(p.body)) return false;
  }
  return false;
}

/** Does this receiver name a `const x = new Map()` / `new Set()` whose uses
 * fix a static key and value type (inferContainerTypeFromUses)? Such a
 * container lowers as a TYPED ScrMap/ScrSet even though the checker calls it
 * `Map<any, any>`, and a typed container stores an array by sharing the
 * ScrArr: the array must then STAY static. Pinning the stored binding to a
 * dyn array in that case would make the store a dyn-to-static extraction,
 * which is a COPY (the identity bug this guard closes). */
function containerLowersTyped(L: Lowerer, recv: ts.Expression): boolean {
  let r: ts.Expression = recv;
  while (ts.isParenthesizedExpression(r) || ts.isAsExpression(r) || ts.isTypeAssertion(r)) r = r.expression;
  if (!ts.isIdentifier(r)) return false;
  const s = L.checker.getSymbolAtLocation(r);
  const decl = s === undefined ? undefined : L.checker.declarationsOf(s)[0];
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return false;
  const init = decl.initializer;
  if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return false;
  const flavor = init.expression.text === "Map" ? "map" : init.expression.text === "Set" ? "set" : null;
  if (flavor === null || (init.arguments?.length ?? 0) !== 0) return false;
  return inferContainerTypeFromUses(L, init, flavor) !== null;
}

/** Which untyped-parameter callee writes can change an array's element type?
 *
 * `const b = [1, 2]; function p(arr, v) { arr.push(v) } p(b, "y")` is ONE
 * array in JavaScript, holding a string afterwards. A static `number[]`
 * cannot hold it: the crossing into the untyped parameter is a live view of
 * the origin (scr_json.c, "live array views"), and that view refuses a write
 * that changes the element type. So an array literal binding that is handed
 * to an untyped parameter whose body can store a value of another type into
 * it is a DYN array from creation, exactly as a Proxy target or a stored
 * container value is (the binding becomes the dyn value itself: one
 * identity, any element type).
 *
 * The test is deliberately narrow, because a dyn array has a narrower
 * vocabulary than a static one: it fires only when the callee provably
 * (a) takes the array in a parameter with NO static type and (b) writes into
 * it (push, unshift, splice's inserts, fill, an indexed assignment) a value
 * whose type is not the element type, or an `any`. Forwarding the parameter to
 * another untyped parameter is followed (depth-limited). Anything the scan
 * cannot see stays a static array with a live view: every write that keeps
 * the element type lands, and the one that does not is refused loudly. */
function untypedParamMayPollute(
  L: Lowerer,
  callee: ts.Node,
  index: number,
  elem: IrType,
  depth: number,
  seen: Set<ts.Node>,
): boolean {
  if (depth > 3 || seen.has(callee)) return false;
  seen.add(callee);
  let fn: ts.Node | undefined = callee;
  if (ts.isVariableDeclaration(callee) && callee.initializer !== undefined) {
    let init: ts.Expression = callee.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    fn = ts.isFunctionExpression(init) || ts.isArrowFunction(init) ? init : undefined;
  }
  if (fn === undefined || !(ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) return false;
  const f = fn as ts.FunctionLikeDeclaration;
  if (f.body === undefined || L.isStdlibFile(f.getSourceFile())) return false;
  const param = f.parameters[index];
  if (param === undefined || param.dotDotDotToken !== undefined || !ts.isIdentifier(param.name)) return false;
  const psym = L.checker.getSymbolAtLocation(param.name);
  if (psym === undefined) return false;
  const pt = L.checker.getTypeOfSymbol(psym);
  if ((pt.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0) return false;
  const foreign = (e: ts.Expression): boolean => {
    const it = L.mapTypeOf(L.checker.getBaseTypeOfLiteralType(L.checker.getTypeAtLocation(e)));
    return it === null || !typeEquals(it, elem);
  };
  let polluted = false;
  const visit = (n: ts.Node): void => {
    if (polluted) return;
    if (ts.isIdentifier(n) && n.text === (param.name as ts.Identifier).text && L.checker.getSymbolAtLocation(n) === psym) {
      const p: ts.Node = n.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === n && ts.isCallExpression(p.parent) && p.parent.expression === p) {
        const call = p.parent;
        const name = p.name.text;
        const from = name === "splice" ? 2 : 0;
        if (name === "push" || name === "unshift" || name === "splice" || name === "fill") {
          const args = name === "fill" ? call.arguments.slice(0, 1) : call.arguments.slice(from);
          if (args.some((a) => ts.isSpreadElement(a) || foreign(a))) polluted = true;
        }
      } else if (
        ts.isElementAccessExpression(p) && p.expression === n && ts.isBinaryExpression(p.parent) &&
        p.parent.left === p && p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        if (foreign(p.parent.right)) polluted = true;
      } else if (ts.isCallExpression(p) && p.arguments.some((a) => a === n)) {
        const at = p.arguments.indexOf(n as ts.Expression);
        const cs = ts.isIdentifier(p.expression)
          ? L.checker.getSymbolAtLocation(p.expression)
          : ts.isPropertyAccessExpression(p.expression) ? L.checker.getSymbolAtLocation(p.expression.name) : undefined;
        const cd = cs === undefined ? undefined : L.checker.declarationsOf(cs)[0];
        if (cd !== undefined && untypedParamMayPollute(L, cd, at, elem, depth + 1, seen)) polluted = true;
      }
    }
    n.forEachChild(visit);
  };
  visit(f.body);
  return polluted;
}

/** Array literal bindings (never reassigned, scalar elements) that an
 * untyped parameter can pollute: see untypedParamMayPollute. */
function pollutedArrayBindings(L: Lowerer, sf: ts.SourceFile, syms: ts.Symbol[]): void {
  const cand = new Map<ts.Symbol, { init: ts.ArrayLiteralExpression; elem: IrType }>();
  ts.walkPreorder(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || n.initializer === undefined || n.type !== undefined) return undefined;
    let init: ts.Expression = n.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (!ts.isArrayLiteralExpression(init) || init.elements.length === 0) return undefined;
    const lst = n.parent;
    if (ts.isVariableDeclarationList(lst) && ts.isVariableStatement(lst.parent) &&
        lst.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return undefined;
    const s = L.checker.getSymbolAtLocation(n.name);
    if (s === undefined) return undefined;
    const t = L.mapTypeOf(L.typeOf(init));
    if (t === null || t.kind !== "array" || (t.elem.kind !== "f64" && t.elem.kind !== "bool" && t.elem.kind !== "string")) return undefined;
    if (!bindingNeverReassigned(L, s, n)) return undefined;
    cand.set(s, { init, elem: t.elem });
    return undefined;
  });
  if (cand.size === 0) return;
  ts.walkPreorder(sf, (n) => {
    if (!ts.isCallExpression(n)) return undefined;
    n.arguments.forEach((a, i) => {
      let t: ts.Expression = a;
      while (ts.isParenthesizedExpression(t) || ts.isAsExpression(t) || ts.isTypeAssertion(t)) t = t.expression;
      if (!ts.isIdentifier(t)) return;
      const s = L.checker.getSymbolAtLocation(t);
      const c = s === undefined ? undefined : cand.get(s);
      if (s === undefined || c === undefined || syms.includes(s)) return;
      const cs = ts.isIdentifier(n.expression)
        ? L.checker.getSymbolAtLocation(n.expression)
        : ts.isPropertyAccessExpression(n.expression) ? L.checker.getSymbolAtLocation(n.expression.name) : undefined;
      const cd = cs === undefined ? undefined : L.checker.declarationsOf(cs)[0];
      if (cd === undefined || !untypedParamMayPollute(L, cd, i, c.elem, 0, new Set())) return;
      syms.push(s);
      L.dynProxyTargetLiterals.add(c.init);
      L.dynArrayLiterals.add(c.init);
    });
    return undefined;
  });
}

function markProxyBindings(L: Lowerer, sf: ts.SourceFile): void {
  const syms: ts.Symbol[] = [];
  const dynReturnSyms: ts.Symbol[] = [];
  const thisSyms: ts.Symbol[] = [];
  ts.walkPreorder(sf, (n) => {
    if (
      ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined &&
      ts.isNewExpression(n.initializer) && ts.isIdentifier(n.initializer.expression) &&
      n.initializer.expression.text === "Proxy" && L.isStdlibGlobal(n.initializer.expression, "Proxy")
    ) {
      const s = L.checker.getSymbolAtLocation(n.name);
      if (s !== undefined && bindingNeverReassigned(L, s, n)) syms.push(s);
    }
    // `const o = { n: 1, inc() { this.n++ } }`: the object must stay ONE
    // mutable identity the methods write through, which only the dyn
    // object is (a static record would copy across the receiver).
    // `new Proxy(user, handler)` over a never-reassigned binding initialized
    // by an object or array literal: the binding itself becomes the dyn value
    // (one identity shared by the proxy and every direct use), instead of a
    // static record the crossing would copy.
    if (
      ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Proxy" &&
      L.isStdlibGlobal(n.expression, "Proxy") && n.arguments !== undefined && n.arguments.length === 2
    ) {
      let t: ts.Expression = n.arguments[0]!;
      while (ts.isParenthesizedExpression(t) || ts.isAsExpression(t) || ts.isTypeAssertion(t)) t = t.expression;
      if (ts.isIdentifier(t)) {
        const ts0 = L.checker.getSymbolAtLocation(t);
        const decl = ts0 === undefined ? undefined : L.checker.declarationsOf(ts0)[0];
        if (decl !== undefined && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.initializer !== undefined) {
          let init: ts.Expression = decl.initializer;
          while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isTypeAssertion(init)) init = init.expression;
          if ((ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) && bindingNeverReassigned(L, ts0!, decl)) {
            syms.push(ts0!);
            L.dynProxyTargetLiterals.add(init);
            if (ts.isObjectLiteralExpression(init)) L.dynObjectLiterals.add(init);
          }
        }
      }
    }
    // `m.set(k, v)` / `m.add(v)` on an untyped (dyn-flavored) Map or Set: a
    // value stored in a JS container keeps its identity, so an argument that
    // NAMES a never-reassigned binding initialized by an object or array
    // literal makes that binding the dyn value itself (one identity shared by
    // the container and every direct use), exactly as a Proxy target does --
    // a static record or array would be COPIED at the boundary and the
    // container would hold a stale snapshot.
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      (n.expression.name.text === "set" || n.expression.name.text === "add") &&
      isAnyDynContainer(L, L.typeOf(n.expression.expression)) &&
      !containerLowersTyped(L, n.expression.expression)
    ) {
      for (const a of n.arguments) {
        let t: ts.Expression = a;
        while (ts.isParenthesizedExpression(t) || ts.isAsExpression(t) || ts.isTypeAssertion(t)) t = t.expression;
        if (!ts.isIdentifier(t)) continue;
        const ts0 = L.checker.getSymbolAtLocation(t);
        const decl = ts0 === undefined ? undefined : L.checker.declarationsOf(ts0)[0];
        if (decl === undefined || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
        let init: ts.Expression = decl.initializer;
        while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isTypeAssertion(init)) init = init.expression;
        if ((ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) && bindingNeverReassigned(L, ts0!, decl)) {
          if (!syms.includes(ts0!)) syms.push(ts0!);
          L.dynProxyTargetLiterals.add(init);
          if (ts.isObjectLiteralExpression(init)) L.dynObjectLiterals.add(init);
          else L.dynArrayLiterals.add(init);
        }
      }
    }
    // `const { proxy, revoke } = Proxy.revocable(target, handler)`: both
    // bindings hold checked-dynamic values.
    if (
      ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer !== undefined &&
      ts.isCallExpression(n.initializer) && ts.isPropertyAccessExpression(n.initializer.expression) &&
      n.initializer.expression.name.text === "revocable" && ts.isIdentifier(n.initializer.expression.expression) &&
      n.initializer.expression.expression.text === "Proxy" && L.isStdlibGlobal(n.initializer.expression.expression, "Proxy")
    ) {
      if (!L.chainNarrowedType.has(n.initializer)) L.chainNarrowedType.set(n.initializer, L.checker.getAnyType());
      for (const el of n.name.elements) {
        const enm = el.name;
        if (enm !== undefined && ts.isIdentifier(enm)) {
          const s = L.checker.getSymbolAtLocation(enm);
          if (s !== undefined && bindingNeverReassigned(L, s, n)) syms.push(s);
        }
      }
    }
    // An array holding such a literal builds as a dyn array, so the element
    // keeps its identity (a static array of records would copy it).
    if (ts.isArrayLiteralExpression(n) && exprNeedsDynThis(n)) L.dynArrayLiterals.add(n);
    if (ts.isObjectLiteralExpression(n) && literalNeedsDynThis(n)) {
      L.dynObjectLiterals.add(n);
      L.dynThisLiterals.add(n);
      // A function whose result IS the literal returns it as a dyn value.
      let p: ts.Node = n.parent;
      while (ts.isParenthesizedExpression(p)) p = p.parent;
      let fn: ts.Node | undefined;
      if (ts.isReturnStatement(p)) {
        let q: ts.Node | undefined = p.parent;
        while (q !== undefined && !ts.isFunctionLike(q)) q = q.parent;
        fn = q;
      } else if (ts.isArrowFunction(p) && !ts.isBlock(p.body)) {
        fn = p;
      }
      if (fn !== undefined && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        L.dynReturnFnNodes.add(fn);
        const fs = ts.isFunctionDeclaration(fn) && fn.name ? L.checker.getSymbolAtLocation(fn.name) : undefined;
        if (fs !== undefined) dynReturnSyms.push(fs);
      }
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) {
      let init: ts.Expression = n.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if ((ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) && exprNeedsDynThis(init)) {
        const s = L.checker.getSymbolAtLocation(n.name);
        if (s !== undefined && bindingNeverReassigned(L, s, n)) { syms.push(s); thisSyms.push(s); }
      }
    }
    return undefined;
  });
  // `const c = make(...)` over a function that returns a dyn-this literal.
  if (dynReturnSyms.length > 0) {
    ts.walkPreorder(sf, (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) {
        let init: ts.Expression = n.initializer;
        while (ts.isParenthesizedExpression(init)) init = init.expression;
        if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
          const cs = L.checker.getSymbolAtLocation(init.expression);
          if (cs !== undefined && dynReturnSyms.includes(cs)) {
            const s = L.checker.getSymbolAtLocation(n.name);
            if (s !== undefined && bindingNeverReassigned(L, s, n)) { syms.push(s); thisSyms.push(s); }
          }
        }
      }
      return undefined;
    });
  }
  pollutedArrayBindings(L, sf, syms);
  if (syms.length === 0 && dynReturnSyms.length === 0) return;
  const names = new Set(syms.map((s) => s.name));
  const anyT = L.checker.getAnyType();
  // Post-order, so a member chain rooted at a marked binding (`o.x`,
  // `o.a.b`) or at a `this` inside a dyn-built literal's method is any-typed
  // too: the values it reads are checked-dynamic whatever the checker says.
  const chainRoots = new Set<ts.Node>();
  const mark = (n: ts.Node, inThisLit: boolean): void => {
    const here = inThisLit || (ts.isObjectLiteralExpression(n) && L.dynThisLiterals.has(n));
    ts.forEachChild(n, (c) => {
      if (
        here && inThisLit && (ts.isFunctionDeclaration(c) || ts.isFunctionExpression(c) ||
          ts.isClassDeclaration(c) || ts.isClassExpression(c)) &&
        !(ts.isFunctionExpression(c) && ts.isPropertyAssignment(c.parent) && L.dynThisLiterals.has(c.parent.parent as ts.ObjectLiteralExpression))
      ) return;
      mark(c, here);
    });
    if (ts.isIdentifier(n) && names.has(n.text)) {
      const s = L.checker.getSymbolAtLocation(n);
      if (s !== undefined && syms.includes(s) && !L.chainNarrowedType.has(n)) {
        L.chainNarrowedType.set(n, anyT);
        if (thisSyms.includes(s)) chainRoots.add(n);
      }
    }
    if (n.kind === ts.SyntaxKind.ThisKeyword && inThisLit && !L.chainNarrowedType.has(n)) {
      L.chainNarrowedType.set(n, anyT);
      chainRoots.add(n);
    }
    if (
      (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) &&
      chainRoots.has(n.expression) && !L.chainNarrowedType.has(n)
    ) {
      L.chainNarrowedType.set(n, anyT);
      chainRoots.add(n);
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && dynReturnSyms.length > 0 && !L.chainNarrowedType.has(n)) {
      const cs = L.checker.getSymbolAtLocation(n.expression);
      if (cs !== undefined && dynReturnSyms.includes(cs)) { L.chainNarrowedType.set(n, anyT); chainRoots.add(n); }
    }
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      chainRoots.has(n.expression) && !L.chainNarrowedType.has(n)
    ) {
      L.chainNarrowedType.set(n, anyT);
      chainRoots.add(n);
    }
  };
  mark(sf, false);
}

/** A class DECLARATION that is not at file (or namespace) level: written
 * inside a function, a method or a block. */
export function isNestedClassDeclaration(decl: ts.ClassLikeDeclaration): boolean {
  if (!ts.isClassDeclaration(decl)) return false;
  const p = decl.parent;
  return !(ts.isSourceFile(p) || ts.isModuleBlock(p));
}

const LOCAL_SCOPE_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.Block, ts.SyntaxKind.CaseBlock, ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ForStatement, ts.SyntaxKind.ForInStatement, ts.SyntaxKind.ForOfStatement,
]);

/** Class declarations nested in a function or block that can lower as
 * module-level classes with NO change of meaning. A class declared inside a
 * function is minted afresh by every evaluation, closes over the locals in
 * scope, and carries its own static state; the lift is exact only where
 * none of that is observable:
 *   - nothing the class mentions (body, heritage, computed keys) is a
 *     function- or block-scoped binding (a capture), or a type parameter of
 *     an enclosing function;
 *   - no static field, static block or decorator (declaration-time code);
 *   - the heritage is a plain name or member access (no call);
 *   - every use of the name comes textually AFTER the declaration (the
 *     temporal dead zone cannot be observed), and, unless the declaration
 *     sits in a block evaluated once (no enclosing function, method or
 *     loop), is `new C(...)`, `extends C` or a static-method call `C.m()` —
 *     the uses that cannot compare two evaluations' classes (instanceof,
 *     the class as a value). */
function liftedLocalClasses(L: Lowerer, sf: ts.SourceFile): ts.ClassDeclaration[] {
  const out: ts.ClassDeclaration[] = [];
  const lifted = new Set<ts.Node>();
  // Iterative (a deeply nested program must not overflow the stack here).
  ts.walkPreorder(sf, (n) => {
    if (ts.isClassDeclaration(n) && isNestedClassDeclaration(n) && liftableLocalClass(L, sf, n, lifted)) {
      out.push(n);
      lifted.add(n);
    }
    return undefined;
  });
  return out;
}

function liftableLocalClass(L: Lowerer, sf: ts.SourceFile, decl: ts.ClassDeclaration, lifted: Set<ts.Node>): boolean {
  if (decl.name === undefined || decl.typeParameters !== undefined) return false;
  if (decoratorNodesOf(decl).length > 0) return false;
  for (const m of decl.members) {
    if (decoratorNodesOf(m).length > 0) return false;
    if (ts.isClassStaticBlockDeclaration(m)) return false;
    const isStatic = (m as { modifiers?: readonly ts.Node[] }).modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) === true;
    if (isStatic && !ts.isMethodDeclaration(m)) return false;
    const mname = (m as unknown as { name?: ts.Node }).name;
    if (mname !== undefined && ts.isComputedPropertyName(mname as ts.PropertyName)) return false;
  }
  const ext = decl.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  if (ext !== undefined && !ts.isIdentifier(ext) && !ts.isPropertyAccessExpression(ext)) return false;
  const sym = L.checker.getSymbolAtLocation(decl.name);
  if (!sym) return false;
  // Once-evaluated: no function-like, class member or loop above it.
  let once = true;
  for (let p: ts.Node | undefined = decl.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isForOfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) { once = false; break; }
  }
  // Captures: a local of an enclosing function or block the class reads. The
  // class lifts when every one is a binding the program never reassigns (a
  // parameter, a const, a let/var nothing writes): the instance carries the
  // VALUES in hidden fields set at construction, which a never-written
  // binding cannot tell from the binding itself. A read inside a static
  // member or the heritage clause, or a binding that is written, an inner
  // function declaration (a hoisted closure), or a destructured name, keeps
  // the refusal.
  let captured = false;
  const capSyms: ts.Symbol[] = [];
  const insideStaticOrHeritage = (n: ts.Node): boolean => {
    for (let p: ts.Node | undefined = n; p !== undefined && p !== decl; p = p.parent) {
      if (ts.isHeritageClause(p)) return true;
      if ((ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) &&
        (p as { modifiers?: readonly ts.Node[] }).modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) return true;
      if (ts.isComputedPropertyName(p)) return true;
    }
    return false;
  };
  ts.walkPreorder(decl, (n) => {
    if (captured) return "stop";
    if (ts.isIdentifier(n)) {
      const s = L.checker.getSymbolAtLocation(n);
      if (s !== undefined && s !== sym) {
        for (const d of L.checker.declarationsOf(s)) {
          if (d.getSourceFile() !== sf || (d.pos >= decl.pos && d.end <= decl.end)) continue;
          let inLifted = false;
          for (let p: ts.Node | undefined = d; p !== undefined; p = p.parent) if (lifted.has(p)) { inLifted = true; break; }
          if (inLifted) continue;
          if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue;
          let local = false;
          for (let p: ts.Node | undefined = d.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
            if (ts.isFunctionLike(p) || LOCAL_SCOPE_KINDS.has(p.kind)) { local = true; break; }
          }
          if (!local) continue;
          // A capture. Only variables and parameters with a plain name qualify.
          const isVar = ts.isVariableDeclaration(d) && ts.isIdentifier(d.name);
          const isParam = ts.isParameter(d) && ts.isIdentifier(d.name) && !d.dotDotDotToken;
          if (
            (!isVar && !isParam) || insideStaticOrHeritage(n) ||
            ts.isClassDeclaration(d) || !bindingNeverReassigned(L, s, d)
          ) {
            captured = true;
            return "stop";
          }
          if (!capSyms.includes(s)) capSyms.push(s);
        }
      }
    }
    return undefined;
  });
  if (captured) return false;
  if (capSyms.length > 0 && (ext !== undefined || decl.members.some((m) => ts.isConstructorDeclaration(m) && m.parameters.some((p) => p.dotDotDotToken)))) {
    return false; // a capturing class neither extends nor takes a rest constructor
  }
  // Uses.
  const staticMethods = new Set<string>();
  for (const m of decl.members) {
    if (ts.isMethodDeclaration(m) && m.name !== undefined && ts.isIdentifier(m.name) &&
      (m as { modifiers?: readonly ts.Node[] }).modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) {
      staticMethods.add(m.name.text);
    }
  }
  for (const id of identifierIndexOf(sf).get(decl.name.text) ?? []) {
    if (id === decl.name || L.checker.getSymbolAtLocation(id) !== sym) continue;
    if (id.pos >= decl.pos && id.end <= decl.end) continue; // self reference inside the class
    if (id.getStart(sf) < decl.end) return false;
    const p = id.parent;
    // A TYPE position (an annotation, a type argument) names the class without
    // evaluating it.
    if (ts.isTypeReferenceNode(p)) continue;
    if (once && capSyms.length === 0) continue;
    if (ts.isNewExpression(p) && p.expression === id) continue;
    if (ts.isExpressionWithTypeArguments(p) && ts.isHeritageClause(p.parent) && p.parent.token === ts.SyntaxKind.ExtendsKeyword && capSyms.length === 0) continue;
    if (ts.isPropertyAccessExpression(p) && p.expression === id && staticMethods.has(p.name.text) &&
      ts.isCallExpression(p.parent) && p.parent.expression === p && capSyms.length === 0) continue;
    return false;
  }
  if (capSyms.length > 0) L.localClassCaptures.set(decl, capSyms);
  return true;
}

/** Splits each file into function/class declarations and the top-level
   * statements that form its init body. Node's evaluation order (depth-first
   * postorder, entry last), computed by preflight. Single-file programs
   * (tests, coverage on broken files) may arrive with an empty order — fall
   * back to the entry alone. */
  export function splitFiles(L: Lowerer): FileParts[] {
    const files = L.moduleOrder.length > 0 ? L.moduleOrder : [L.entry];
    return files.map((sf) => {
      const fp: FileParts = { sf, fnDecls: [], classDecls: [], topStmts: [] };
      markProxyBindings(L, sf);
      for (const decl of liftedLocalClasses(L, sf)) {
        L.liftedLocalClasses.add(decl);
        fp.classDecls.push(decl);
      }
      for (const stmt of sf.statements) {
        if (ts.isFunctionDeclaration(stmt)) fp.fnDecls.push(stmt);
        else if (ts.isClassDeclaration(stmt)) fp.classDecls.push(stmt);
        // Namespaces: ambient/type-only ones are zero-runtime and skip;
        // instantiated bodies FLATTEN into this file's parts (functions/
        // classes hoist under namespace-qualified names, statements join
        // the init body in source order) — lower-namespaces.ts.
        else if (ts.isModuleDeclaration(stmt)) collectNamespaceStmt(L, stmt, fp);
        else if (
          ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt) ||
          ts.isImportDeclaration(stmt) ||
          // Export lists and re-exports are pure alias plumbing (importers
          // resolve through them to the original declarations); their
          // module EDGES live in preflight/buildInitSteps. Nothing runs.
          ts.isExportDeclaration(stmt)
        ) {
          continue; // type-only / already-resolved module plumbing
        } else fp.topStmts.push(stmt);
      }
      return fp;
    });
  }

/** A source file dynamic `import("<relative>")` can host as a COMPILED
   * module namespace (lowerOwnModuleImport): a non-declaration program file
   * that is not JSON and not CommonJS-flavored (a CJS namespace is built
   * from module.exports through Node's lexer — a different surface with no
   * static story here). Null for everything else. */
  export function dynamicImportProgramTargetOf(
    program: ts.Program,
    sf: ts.SourceFile,
    spec: string,
    allowCjs = false,
  ): ts.SourceFile | null {
    if (!isRelativeSpecifier(spec) && !spec.startsWith("/")) return null;
    const dep = resolveImport(program, sf, spec);
    if (!dep || dep.isDeclarationFile) return null;
    if (dep.fileName.endsWith(".json") || dep.fileName.endsWith(".cts")) return null;
    if (isCjsJsFile(dep) && !allowCjs) return null;
    return dep;
  }

/** The program module a dynamic `import()` specifier names, by the SAME
   * admission rule a STATIC import of the same specifier uses.
   *
   * Relative and rooted specifiers go through dynamicImportProgramTargetOf,
   * untouched. A BARE specifier resolves the way orderedImportsOf resolves
   * one for a static import declaration — an opted-in --npm-static package,
   * or a project/self-name/#alias edge, which is what a
   * --provenance-sources package's sources are. That pair is deliberately
   * NOT folded into dynamicImportProgramTargetOf: that helper is shared
   * with the --dynamic collection pass and with the npm arm's ownModule
   * test, and widening it there would change which specifiers those arms
   * claim. Here it changes exactly one thing — that `const { x } = await
   * import("@scope/pkg")` reaches the same compiled module `import { x }
   * from "@scope/pkg"` would.
   *
   * The .json / .cts / CommonJS-.js exclusions apply to both arms: those
   * have no ESM namespace to build. */
  export function dynamicImportModuleTargetOf(
    program: ts.Program,
    sf: ts.SourceFile,
    spec: string,
  ): ts.SourceFile | null {
    if (isRelativeSpecifier(spec) || spec.startsWith("/")) {
      return dynamicImportProgramTargetOf(program, sf, spec);
    }
    if (spec.startsWith("node:")) return null;
    const dep = npmStaticDepSf7(program, sf, spec) ?? resolveProjectImportSf7(program, sf, spec);
    if (dep === null || dep.isDeclarationFile) return null;
    if (dep.fileName.endsWith(".json") || dep.fileName.endsWith(".cts")) return null;
    if (isCjsJsFile(dep)) return null;
    return dep;
  }

/** The ONE dynamic-import spelling the STATIC tier serves: `const ns =
   * await import("./m.ts")` and `const { a, b } = await import("./m.ts")`
   * over a program module (lower-island's dynImportBindingDeclOf lowers
   * exactly this set). Purely syntactic, so the module-ORDER walk and the
   * per-site lowering cannot disagree about which modules join the graph
   * — a dep the order never appended would fence at its site as "not
   * part of the compiled module graph", which is how a disagreement here
   * would show up. */
  export function staticDynImportBindingShape(call: ts.CallExpression): boolean {
    const awaited = call.parent;
    if (awaited === undefined || !ts.isAwaitExpression(awaited) || awaited.expression !== call) return false;
    const decl = awaited.parent;
    if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer !== awaited) return false;
    const list = decl.parent;
    if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return false;
    if (ts.isIdentifier(decl.name)) return true;
    if (!ts.isObjectBindingPattern(decl.name)) return false;
    return decl.name.elements.every(
      (el) =>
        !el.dotDotDotToken &&
        el.initializer === undefined &&
        el.name !== undefined &&
        ts.isIdentifier(el.name) &&
        (el.propertyName === undefined || ts.isIdentifier(el.propertyName)),
    );
  }

/** Every distinct program module a file's `import("literal")` sites name
   * (source order, deduped). In a STATIC build only the sites the tier
   * actually SERVES count: appending a module for a site that will fence
   * anyway would compile a whole subgraph the program cannot reach, and
   * every refusal inside it would be new. */
  function dynamicProgramImportsOf(program: ts.Program, sf: ts.SourceFile, dynamic: boolean): ts.SourceFile[] {
    const out: ts.SourceFile[] = [];
    const seen = new Set<ts.SourceFile>();
    // The fold must agree with collection/lowering (dynamicImportSpecOf):
    // a folded own-module specifier the order never appended would fence
    // at its site as "not part of the compiled module graph".
    const checker = program.getTypeChecker();
    ts.walkPreorder(sf, (node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] !== undefined
      ) {
        const spec = dynamicImportSpecOf(checker, node.arguments[0]);
        // Every site is served now: the binding shapes by alias plumbing, every other position by the ordered namespace builder (lower-island.ts).
        const served = true;
        void dynamic;
        if (spec === null && node.arguments.length === 1) {
          // A CONTEXT import: every file its pattern can name is a module of the graph, evaluated lazily by the site's lookup.
          const pat = contextImportPattern(node.arguments[0]!);
          if (pat !== null) {
            for (const f of contextImportFiles(sf.fileName, pat)) {
              const target = program.getSourceFile(f);
              if (target !== undefined && !f.endsWith(".json") && !seen.has(target)) {
                seen.add(target);
                out.push(target);
              }
            }
          }
        }
        const dep = spec !== null && served ? (dynamicImportModuleTargetOf(program, sf, spec) ?? (dynamic ? null : dynamicImportProgramTargetOf(program, sf, spec, true))) : null;
        if (process.env["SCRIPTC_DYNORDER_TRACE"]) {
          console.error(`[dynorder] sf=${sf.fileName} spec=${spec} served=${served} dep=${dep?.fileName ?? "null"}`);
        }
        if (dep && !seen.has(dep)) {
          seen.add(dep);
          out.push(dep);
        }
      }
    });
    return out;
  }

/** Program modules reachable ONLY through dynamic `import()` join the
   * compiled module graph — appended to `order` (before
   * the entry, which stays last) in depth-first postorder over their own
   * static import edges, exactly like preflight ordered the static graph.
   * NOTHING calls their %init at startup (%main runs only the entry's init,
   * and no static import header names these), so a dynamic-only module
   * still evaluates exactly when Node evaluates it: the import() site's
   * namespace builder calls the guarded init on the engine microtask.
   * Fixpoint: an added module's own import() sites are scanned too. Static
   * cycles inside the added subgraph ride preflight's own admission engine
   * (makeCycleAdmission — preflight only walked the entry's static graph,
   * so it never judged these): benign back edges are Node cache hits the
   * run-once init guards reproduce, and inadmissible ones get preflight's
   * SC1016 with the same narrowed reason via `onCycle`. Idempotent —
   * re-running on an already-extended order adds nothing (both lowering
   * passes share one array).
   *
   * A STATIC build appends only the modules named by a SERVED site
   * (staticDynImportBindingShape). The engine-free tier has no namespace
   * object for the other positions, so their sites fence either way —
   * and compiling a subgraph nothing can reach would turn every refusal
   * inside it into a new diagnostic for a program that got no new
   * behaviour. */
  export function appendDynamicImportModules(
    program: ts.Program,
    order: ts.SourceFile[],
    onCycle: (cycle: string, reason: string) => void,
    dynamic: boolean,
  ): void {
    if (process.env["SCRIPTC_DYNORDER_TRACE"]) {
      console.error(`[dynorder] order.length=${order.length} dynamic=${dynamic} order=${order.map((f) => f.fileName).join(",")}`);
    }
    if (order.length === 0) return; // no preflight order — sites keep their fences
    const state = new Map<ts.SourceFile, "visiting" | "done">();
    for (const sf of order) state.set(sf, "done");
    const added: ts.SourceFile[] = [];
    const stack: string[] = [];
    const staticEdgesOf = (sf: ts.SourceFile): CycleEdge[] =>
      orderedImportsOf(program, sf).flatMap(({ stmt, dep }) =>
        dep !== null && dep !== sf
          ? [{ dep, stmt: stmt as ts.ImportDeclaration | ts.ExportDeclaration }]
          : [],
      );
    const cycleAdmissionReason = makeCycleAdmission(program, staticEdgesOf);
    /** The same live path as `stack`, as SourceFiles — the cycle
     * admission reads it to find the entered cluster member. */
    const sfStack: ts.SourceFile[] = [];
    const visit = (sf: ts.SourceFile): void => {
      if (state.get(sf) !== undefined) return;
      state.set(sf, "visiting");
      stack.push(sf.fileName);
      sfStack.push(sf);
      for (const e of staticEdgesOf(sf)) {
        const s = state.get(e.dep);
        if (s === "done") continue;
        if (s === "visiting") {
          // A back edge: Node answers it from the cache. Same admission
          // question as preflight's static walk, same fence when refused.
          const reason = cycleAdmissionReason(sf, e, sfStack, (f) => state.get(f) === "done");
          if (reason !== null) {
            const cycleStart = stack.indexOf(e.dep.fileName);
            onCycle([...stack.slice(cycleStart), e.dep.fileName].join(" → "), reason);
          }
          continue;
        }
        visit(e.dep);
      }
      stack.pop();
      sfStack.pop();
      state.set(sf, "done");
      added.push(sf);
    };
    const scanned = new Set<ts.SourceFile>();
    for (;;) {
      const scan = [...order, ...added].filter((sf) => !scanned.has(sf));
      if (scan.length === 0) break;
      for (const sf of scan) {
        scanned.add(sf);
        for (const dep of dynamicProgramImportsOf(program, sf, dynamic)) visit(dep);
      }
    }
    if (added.length > 0) order.splice(order.length - 1, 0, ...added);
  }

/** Collect pass over the WHOLE program: signatures, class shapes, and
   * file-scope globals visible everywhere → hoisting, mutual recursion, and
   * cross-module references fall out for free. Runs in both passes —
   * signatures are cheap and calls resolve against them; only BODY lowering
   * is reachability-gated. */
  export function collectProgram(L: Lowerer, parts: FileParts[]): void {
    scanInstanceOverrides(L, parts.map((fp) => fp.sf));
    L.collecting = true;
    try {
      L.collectingClassDecls = true;
      try {
        for (const fp of parts) for (const decl of fp.classDecls) L.collectClassShape(decl);
      } finally {
        L.collectingClassDecls = false;
      }
      L.classDeclsCollected = true;
      {
        // Declared classes whose class value cannot be constructed through dyn (and their ancestors): see CLASS_NO_DYN_NEW.
        const bad = (c: import("./lower-classes.js").ClassInfo, seen = new Set<string>()): boolean => {
          if (seen.has(c.def.name)) return false;
          seen.add(c.def.name);
          return !dynNewDrivable(L, c, false) || c.subclasses.some((s) => bad(s, seen));
        };
        for (const c of L.classes.values()) {
          if (c.evalStaticOf !== undefined || c.evalClass !== undefined || c.def.runtime === true) continue;
          if (bad(c)) CLASS_NO_DYN_NEW.add(c.def.name);
          if (c.def.runtime !== true && (L.inheritsBuiltinEmitterCtor(c) || inheritsBuiltinStreamCtor(L, c))) CLASS_BUILTIN_CTORLESS.add(c.def.name);
        }
      }
      for (const fp of parts) for (const decl of fp.fnDecls) L.collectSignature(decl);
    } finally {
      L.collecting = false;
    }
    // Globals are top-level (always reachable), so their collection reports
    // eagerly — including deferred-class flushes their types trigger. The
    // coverage remainder still needs the registrations but the emit pass
    // already reported the diagnostics; discard the duplicates.
    if (L.remainder) {
      L.diagSink = [];
      try {
        for (const fp of parts) L.collectGlobals(fp.sf, fp.topStmts);
        L.collectNpmImports(parts);
        L.collectJsonImports(parts);
        L.collectJsonRequires(parts);
        L.collectDeclTwinExportBridges(parts);
      } finally {
        L.diagSink = null;
      }
    } else {
      for (const fp of parts) L.collectGlobals(fp.sf, fp.topStmts);
      L.collectNpmImports(parts);
      L.collectJsonImports(parts);
        L.collectJsonRequires(parts);
      L.collectDeclTwinExportBridges(parts);
    }
  }

/** The npm-import chokepoint, run once per pass during collection (so
   * bodies lowered in ANY pass resolve the bindings). In a static build
   * every value-importing npm import reports the requires-dynamic
   * diagnostic naming the package — the package's shipped JS has exactly
   * one execution home, the embedded engine. Under --dynamic each value
   * binding becomes a jsval GLOBAL, registered by ALIASED symbol (modules
   * importing the same export share one global) and initialized at the
   * top of the importing module's %init by island.import — the engine's
   * module registry caches, so re-imports are lookups, not re-evaluations.
   * The runtime graph (the package entry plus everything it reaches)
   * builds here too; its failures are ordinary diagnostics at the import
   * site. Type-only imports are free either way: the .d.ts is a type
   * surface, not code. */
  export function collectNpmImports(L: Lowerer, parts: FileParts[]): void {
    const builder = L.dynamic ? new NpmGraphBuilder() : null;
    for (const fp of parts) {
      for (const stmt of fp.sf.statements) {
        // NAMED re-exports from npm packages (`export { isUrl } from
        // "url-or-path"` — preflight admitted them): import-plus-export
        // plumbing — the island load registers at this statement's
        // position, and each binding keys the same aliased symbol a
        // direct import would, so consumers' alias chains land on the
        // same storage.
        const reexport =
          ts.isExportDeclaration(stmt) &&
          !stmt.isTypeOnly &&
          stmt.moduleSpecifier !== undefined &&
          ts.isStringLiteral(stmt.moduleSpecifier) &&
          stmt.exportClause !== undefined &&
          ts.isNamedExports(stmt.exportClause) &&
          stmt.exportClause.elements.some((e) => !e.isTypeOnly) &&
          !stmt.moduleSpecifier.text.startsWith("#")
            ? stmt.exportClause
            : null;
        if (reexport === null && (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier))) continue;
        const specNode = ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt) ? stmt.moduleSpecifier : undefined;
        if (specNode === undefined || !ts.isStringLiteral(specNode)) continue;
        const clause = ts.isImportDeclaration(stmt) ? stmt.importClause : undefined;
        if (ts.isImportDeclaration(stmt) && clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
        if (
          clause?.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          !clause.name &&
          clause.namedBindings.elements.every((e) => e.isTypeOnly)
        ) {
          continue;
        }
        const spec = specNode.text;
        /* better-sqlite3 in a STATIC build: the compiler serves the
         * package's surface itself over the vendored SQLite amalgamation
         * (lower-sqlite.ts, scr_sqlite.c), so the import binds a
         * compiler-known value and the island owns nothing — exactly the
         * --npm-static arm below, minus the package's JS. Under
         * --dynamic the package's own code is what an import reaches, so
         * this steps aside and the historical path runs.
         *
         * Without this arm the import line itself reports SC2013 and the
         * program never reaches the lowering that would serve it. */
        if (!L.dynamic && spec === "better-sqlite3") continue;
        /* @roamhq/wrtc in a STATIC build: the same row, for the same
         * reason. The compiler serves the data-channel surface itself
         * (lower-wrtc.ts, scr_wrtc.c / scr_wrtc_conn.c) and the package
         * is a native addon a compiled binary has no loader for, so the
         * island owns nothing here either.
         *
         * This arm is what makes the served surface independent of
         * whether the package happens to be INSTALLED. Without it the
         * behaviour split on a fact about node_modules: with nothing
         * installed, program.ts's `ambientModules.add("@roamhq/wrtc")`
         * fires, `resolveNpmImport` answers null and the import falls
         * through the `!npm && !relIsJs` skip below; with the package
         * present — which is how zapo installs it, and how any project
         * that also runs under node installs it — resolution answers,
         * the skip does not fire, and the import line reports SC2013
         * before the program reaches the lowering that would serve it.
         * Measured on one variable (moving `node_modules/@roamhq`
         * aside): rc=1 with one SC2013, vs rc=0 and a binary whose
         * output is byte-identical to node running the real addon.
         *
         * The TYPE surface does not move: `wrtcDtsPath()` is an
         * unconditional program root (program.ts) and the package's own
         * `types/index.d.ts` re-exports the GLOBAL RTC names rather than
         * declaring them, so types.ts's rtcPeerConnection/rtcDataChannel
         * mapping claims the same declarations either way.
         *
         * Under --dynamic the package's own code is what an import
         * reaches, so this steps aside exactly as the sqlite row does. */
        if (!L.dynamic && spec === "@roamhq/wrtc") continue;
        const npm = resolveNpmImport(fp.sf.fileName, spec);
        // --npm-static: an opted-in package that made it through preflight
        // is a PROGRAM-MODULE dependency — its entry sits in the module
        // order, orderedImportsOf answers it for the %init header, and the
        // checker's alias chains bind the imports to its own exports. The
        // island owns nothing here, in static and --dynamic builds alike.
        if (
          npm !== null &&
          isNpmStaticPackage(npm.packageName) &&
          isJsSourceFileName(npm.typesFile) &&
          L.program.getSourceFile(npm.typesFile) !== undefined
        ) {
          continue;
        }
        // A RELATIVE specifier resolving INTO node_modules (the e2e driver
        // shape: `import "../node_modules/vercel/dist/index.js"`) is
        // package code too — tsc pulls the FILE into the program under
        // allowJs, but shipped JS has exactly one execution home, the
        // embedded engine, so it takes the same island path as a bare
        // specifier (previously it lowered to NOTHING: not an npm import,
        // and node_modules files never lower as program modules — the
        // import silently dropped).
        const relPkg =
          npm === null && isRelativeSpecifier(spec)
            ? packageNameOfPath(resolvePath(dirnamePath(fp.sf.fileName), spec))
            : null;
        const relIsJs =
          relPkg !== null && !/\.(ts|tsx|mts|cts)$/.test(spec);
        // A relative import INTO an opted-in --npm-static package is the
        // program-module path too (preflight resolved the file edge).
        if (relIsJs && isNpmStaticPackage(relPkg)) continue;
        if (!npm && !relIsJs) continue;
        // An edge Node's RUNTIME resolution refuses at startup (types
        // resolved, but the exports target ships no JS — the types-only
        // package shape): preflight registered Node's startup crash for
        // it, %main throws before any init runs, and the bindings never
        // link — nothing to embed, no island requirement, in EITHER mode.
        if (npm !== null && probeNodeImportRefusal(fp.sf.fileName, spec) !== null) continue;
        if (!builder) {
          L.pushDiag(requiresDynamicImportDiag(npm?.packageName ?? relPkg!, locOf(stmt)));
          continue;
        }
        const before = builder.errors.length;
        const entryKey = npm
          ? (builder.addImport(fp.sf.fileName, spec), builder.entryOf(fp.sf.fileName, spec))
          : builder.addFileImport(fp.sf.fileName, spec);
        for (const err of builder.errors.slice(before)) {
          L.pushDiag(npmEmbedFailedDiag(err.message, locOf(stmt)));
        }
        if (entryKey === null) continue; // resolution failed — reported above
        const loc = locOf(stmt);
        const byStmt = L.npmInitActions.get(fp.sf) ?? new Map<ts.Statement, IrStmt[]>();
        L.npmInitActions.set(fp.sf, byStmt);
        const actions = byStmt.get(stmt) ?? [];
        byStmt.set(stmt, actions);
        const importExpr = (exportName: string): IrExpr => ({
          kind: "libCall",
          fn: "island.import",
          args: [
            { kind: "strLit", value: entryKey, type: STRING, loc },
            { kind: "strLit", value: exportName, type: STRING, loc },
            // The specifier as WRITTEN — Node's missing-export SyntaxError
            // names it ("The requested module 'x' does not provide an
            // export named 'y'"), and the runtime check reproduces that
            // message exactly (scr_jsval_import).
            { kind: "strLit", value: spec, type: STRING, loc },
          ],
          type: JSVAL,
          loc,
        });
        const bind = (nameNode: ts.Identifier | ts.StringLiteral, exportName: string): void => {
          let symbol = L.checker.getSymbolAtLocation(nameNode);
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
            symbol = L.checker.getAliasedSymbol(symbol);
          }
          if (!symbol) return;
          let g = L.globalsBySymbol.get(symbol);
          if (!g) {
            g = {
              id: `%g.npm.${L.globalsList.length}`,
              name: nameNode.text,
              type: JSVAL,
              mutable: false,
            };
            L.globalsBySymbol.set(symbol, g);
            L.globalsList.push(g);
          }
          actions.push({ kind: "assign", localId: g.id, value: importExpr(exportName), loc });
        };
        if (reexport !== null) {
          for (const el of reexport.elements) {
            if (el.isTypeOnly) continue;
            bind(el.name, el.propertyName?.text ?? el.name.text);
          }
          continue;
        }
        if (!clause) {
          // Side-effect import: load for its top-level effects, keep nothing.
          actions.push({ kind: "exprStmt", expr: importExpr("*"), loc });
          continue;
        }
        if (clause.name) bind(clause.name, "default");
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            bind(clause.namedBindings.name, "*");
          } else {
            for (const el of clause.namedBindings.elements) {
              if (el.isTypeOnly) continue;
              bind(el.name, el.propertyName?.text ?? el.name.text);
            }
          }
        }
      }
    }
    if (builder) {
      for (const fp of parts) collectDynamicImports(L, builder, fp.sf);
      for (const fp of parts) collectCreateRequires(L, builder, fp.sf);
      const graph = builder.finish();
      if (graph.modules.length > 0) {
        L.npmEmbedded = { modules: graph.modules, edges: graph.edges };
      }
      if (graph.builtins.length > 0) L.npmBuiltins = graph.builtins;
      if (graph.lazyTraps.length > 0) L.npmLazyTraps = graph.lazyTraps;
    }
  }

/** The dynamic-import half of the npm chokepoint (--dynamic only): every
   * `import("literal")` in the file — whatever body it sits in — resolves
   * and embeds AT COLLECTION time, so the per-site lowering later just
   * looks its key up (the emitted tables are assembled once, here; a
   * site lowered in any pass finds its module embedded). Resolution
   * failures and unshimmed builtins are diagnostics HERE, at the import
   * expression, exactly like static npm imports at their statements; the
   * lowering poisons those sites without re-reporting. Non-literal
   * specifiers are skipped — the lowering owns that fence (the module
   * graph is a build-time artifact; there is nothing to embed for a
   * runtime-computed name). */
  function collectDynamicImports(L: Lowerer, builder: NpmGraphBuilder, sf: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      const argNode =
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1
          ? node.arguments[0]
          : undefined;
      // Literals and const-propagated string-LITERAL types both register
      // (dynamicImportSpecOf — the folded key is the one the lowering
      // looks up); computed specifiers stay out, the lowering's fence.
      const foldedSpec = argNode !== undefined ? dynamicImportSpecOf(L.checker, argNode) : null;
      if (argNode !== undefined && foldedSpec !== null) {
        const spec = foldedSpec;
        const mapKey = `${sf.fileName}\u0000${spec}`;
        if (!L.dynImports.has(mapKey)) {
          // The program's OWN modules first, by the checker's resolution
          // (tsc already resolved "./helper.js" to helper.ts): a compiled
          // module has no runtime namespace object — the per-site fence
          // says so. Only non-declaration source files count; a sibling
          // .d.mts typing shipped JS is the EMBED case, not this one.
          // Folded constants have no module symbol at the argument, so
          // the resolver answers for them (the same route the lowering's
          // own-module path takes).
          const modSym = ts.isStringLiteralLike(argNode) ? L.checker.getSymbolAtLocation(argNode) : undefined;
          const ownModule = (modSym !== undefined && L.checker.declarationsOf(modSym).some(
            (d) => ts.isSourceFile(d) && !d.isDeclarationFile,
          )) || dynamicImportProgramTargetOf(L.program, sf, spec) !== null;
          const res = ownModule
            ? ({ kind: "program-module" } as const)
            : builder.addDynamicImport(sf.fileName, spec);
          L.dynImports.set(mapKey, res);
          if (res.kind === "unsupported-builtin") {
            L.pushDiag(
              npmEmbedFailedDiag(
                `'${spec}' is a Node builtin the island does not provide a shim for`,
                locOf(node),
              ),
            );
          } else if (res.kind === "unresolved") {
            L.pushDiag(npmEmbedFailedDiag(res.message, locOf(node)));
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

/** The createRequire half of the npm chokepoint (--dynamic only): every
   * `require("bare-literal")` through a createRequire binding — whatever
   * body it sits in — resolves under Node's "require" condition and
   * embeds AT COLLECTION time, so the per-site lowering later just looks
   * its entry up (lowerCreateRequireCall). Builtins, relative documents,
   * "#" specifiers, --npm-static opt-ins, and Node-refused bare names
   * are the lowering's own arms — only resolvable installed packages
   * register here; resolution failures are diagnostics at the call
   * expression, exactly like static npm imports at their statements. */
  function collectCreateRequires(L: Lowerer, builder: NpmGraphBuilder, sf: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const cr = createRequireSpecOf(L, node);
        const spec = cr?.spec ?? null;
        if (
          cr !== null &&
          spec !== null &&
          canonicalBuiltinModule(spec) === null &&
          !isRelativeSpecifier(spec) &&
          !spec.startsWith("/") &&
          !spec.startsWith("#") &&
          probeNodeRequireRefusal(cr.baseFile.fileName, spec) === null
        ) {
          const pkgName = spec.startsWith("@")
            ? spec.split("/").slice(0, 2).join("/")
            : spec.split("/")[0]!;
          const mapKey = `${cr.baseFile.fileName}\u0000${spec}`;
          if (!L.createRequireImports.has(mapKey) && !isNpmStaticPackage(pkgName)) {
            const before = builder.errors.length;
            const entryKey = builder.addRequire(cr.baseFile.fileName, spec);
            for (const err of builder.errors.slice(before)) {
              L.pushDiag(npmEmbedFailedDiag(err.message, locOf(node)));
            }
            L.createRequireImports.set(
              mapKey,
              entryKey === null
                ? ""
                : { entryKey, format: builder.moduleFormatOf(entryKey) ?? "cjs" },
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

/** JSON module default imports (`import pkg from "../package.json"`):
   * the document is DATA known at build time, so the binding bakes into a
   * record global — the checker's structural type for the module (thanks
   * to resolveJsonModule) maps to a record shape, the JSON text parses in
   * the compiler, and comptimeValueToIr turns the value into literal IR
   * assigned in the importing module's %init prelude (evaluation order:
   * imports before the importer's body, like npm bindings). Two importers
   * of the same document share one global (keyed by the ALIASED symbol).
   * Shapes outside the bakeable surface (null-valued fields, mixed
   * arrays, ...) report the standard unsupported-type diagnostic at the
   * import site. Preflight already fenced named/namespace JSON imports
   * and kept .json files out of the module order. */
  export function collectJsonImports(L: Lowerer, parts: FileParts[]): void {
    for (const fp of parts) {
      for (const stmt of fp.sf.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const clause = stmt.importClause;
        if (!clause?.name || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
        const nameSym = L.checker.getSymbolAtLocation(clause.name);
        if (!nameSym || !(nameSym.flags & ts.SymbolFlags.Alias)) continue;
        const target = L.checker.getAliasedSymbol(nameSym);
        const jsonSf = L.checker.declarationsOf(target)[0]?.getSourceFile();
        if (!jsonSf || !jsonSf.fileName.endsWith(".json")) continue;
        try {
          const tsType = L.typeOf(clause.name);
          const mapped = L.mapTypeOf(tsType);
          if (!mapped || !L.comptimeBakeable(mapped)) {
            L.badType(clause.name, tsType);
          }
          // tsgo tolerates JSON shapes strict JSON.parse rejects (a leading
          // `//` comment — importAttributes11), so no SC0001 guarantees a
          // clean document: a failing parse gates at the import statement
          // (Node refuses to import the module at runtime too).
          let parsed: unknown;
          try {
            parsed = JSON.parse(jsonSf.text);
          } catch (e) {
            L.pushDiag(invalidJsonModuleDiag(
              jsonSf.fileName,
              e instanceof Error ? e.message : String(e),
              locOf(stmt),
            ));
            throw new PoisonError();
          }
          const value = L.comptimeValueToIr(parsed, mapped, "$", clause.name);
          let g = L.globalsBySymbol.get(target);
          if (!g) {
            g = {
              id: `%g.json.${L.globalsList.length}`,
              name: clause.name.text,
              type: mapped,
              mutable: false,
            };
            L.globalsBySymbol.set(target, g);
            L.globalsList.push(g);
          }
          const actions = L.jsonInitActions.get(fp.sf) ?? [];
          L.jsonInitActions.set(fp.sf, actions);
          actions.push({ kind: "assign", localId: g.id, value, loc: locOf(stmt) });
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          // diagnostic already recorded; uses of the binding poison too
        }
      }
    }
  }

/** The structural TS type of a JSON document: the type the checker gives the
 * document's root expression, which is what resolveJsonModule types an ESM
 * default import as. A CommonJS `require` is typed `any` by the checker, so
 * the member reads of a JSON binding take THIS type through
 * jsonRequireTypeOverride (the binding's own type is the checker's `any`). */
export function jsonDocTsType(L: Lowerer, jsonSf: ts.SourceFile): ts.Type | null {
  const cached = L.jsonDocTypes.get(jsonSf);
  if (cached !== undefined) return cached;
  const root = jsonSf.statements.find(ts.isExpressionStatement);
  if (!root) return null;
  const t = L.checker.getTypeAtLocation(root.expression);
  L.jsonDocTypes.set(jsonSf, t);
  return t;
}

/** The JSON file a relative `require("./x.json")` names, read from the path
 * alone (no checker call: the checker types a CommonJS require `any`). */
function jsonFileOfRelativeSpec(L: Lowerer, call: ts.CallExpression): ts.SourceFile | null {
  const arg = call.arguments[0];
  if (!arg || !ts.isStringLiteral(arg)) return null;
  if (!arg.text.startsWith(".") || !arg.text.endsWith(".json")) return null;
  const from = call.getSourceFile().fileName.replace(/\\/g, "/");
  const dir = from.slice(0, from.lastIndexOf("/") + 1);
  const parts = (dir + arg.text).split("/");
  const norm: string[] = [];
  for (const p of parts) {
    if (p === "." || (p === "" && norm.length > 0)) continue;
    if (p === "..") norm.pop();
    else norm.push(p);
  }
  const modSf = L.program.getSourceFile(norm.join("/"));
  return modSf && modSf.fileName.endsWith(".json") ? modSf : null;
}

/** False when the override below can only answer null: every form it answers needs a `.json` SourceFile of the program (jsonBindingTypes is
 * filled only from one, jsonFileOfRelativeSpec reads one from the program, jsonModuleOfRequire takes one from a declaration), so a program
 * without any answers null for every node. It is asked for every checker query the lowering makes (millions per build, each paying the AST getters
 * of the property-name test), and the answer is fixed for the Lowerer's program. */
function jsonOverrideLive(L: Lowerer): boolean {
  let live = L.jsonSourceFilesPresent;
  if (live === undefined) {
    live = L.jsonBindingTypes.size > 0 || L.program.getSourceFiles().some((sf) => sf.fileName.endsWith(".json"));
    L.jsonSourceFilesPresent = live;
  }
  return live;
}

/** Lowerer.typeOf for the JSON require forms: a `require("./x.json")` call
 * answers the document's structural type, and a binding a JSON require
 * bound answers the type recorded for its symbol. Null for everything else. */
export function jsonRequireTypeOverride(L: Lowerer, node: ts.Node): ts.Type | null {
  if (!jsonOverrideLive(L)) return null;
  // Kept per node: it is asked before every type and symbol query. The only input lowering writes is the JSON bindings, whose writer drops
  // these answers; the document types, the program's files and the checker's answers are fixed.
  const kept = L.jsonTypeAnswers.get(node);
  if (kept !== undefined && !memoBypassed()) {
    return MEMO_CHECK === undefined ? kept : checkedAnswer<unknown>("json-override", kept, PLANTED_JSON_TYPE, () => computeJsonRequireTypeOverride(L, node)) as ts.Type | null;
  }
  const answer = computeJsonRequireTypeOverride(L, node);
  if (!memoBypassed()) L.jsonTypeAnswers.set(node, answer);
  return answer;
}

const PLANTED_JSON_TYPE = "%planted";

function computeJsonRequireTypeOverride(L: Lowerer, node: ts.Node): ts.Type | null {
  if (ts.isIdentifier(node)) {
    if (L.jsonBindingTypes.size === 0) return null;
    const sym = L.checker.getSymbolAtLocation(node);
    return sym ? (L.jsonBindingTypes.get(sym) ?? null) : null;
  }
  if (
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" &&
    node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]!)
  ) {
    const sf = jsonFileOfRelativeSpec(L, node);
    return sf !== null ? jsonDocTsType(L, sf) : null;
  }
  // A member read off a JSON-typed value takes the member's structural type:
  // the checker types the receiver `any` (a CommonJS require), so it cannot
  // answer `doc.title` or `rows[0][2]` itself.
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
    const recv = jsonRequireTypeOverride(L, node.expression);
    if (recv === null) return null;
    const prop = L.checker.getPropertyOfType(recv, node.name.text);
    return prop ? L.checker.getTypeOfSymbol(prop) : null;
  }
  if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
    const recv = jsonRequireTypeOverride(L, node.expression);
    if (recv === null || !L.checker.isArrayType(recv)) return null;
    const args = L.checker.getTypeArguments(recv as ts.TypeReference);
    return args.length === 1 ? args[0]! : null;
  }
  return null;
}

/** The checker the lowerer asks, with the JSON members answered by their
 * structure. The checker types a CommonJS require's members `any`, and its
 * symbol for `doc.name` falls back to a same-named library global (`name`,
 * `length`), so the member's name and type come from the document's type. */
export function jsonAwareChecker(L: Lowerer, base: ts.TypeChecker): ts.TypeChecker {
  const symbolAtLocation = (node: ts.Node): ts.Symbol | undefined => {
    if (!jsonOverrideLive(L)) return base.getSymbolAtLocation(node);
    if (ts.isIdentifier(node)) {
      const access = node.parent;
      // An identifier child of a property access is its expression or its name. The expression starts where the access starts; the name starts
      // after the expression and the dot, so the two positions differ exactly for the name. The test is one DataView read where `access.name`
      // is a child lookup (kind, property table, child mask, `next` walk), and this runs for every symbol query of every identifier.
      if (ts.isPropertyAccessExpression(access) && node.pos !== access.pos) {
        const recv = jsonRequireTypeOverride(L, access.expression);
        if (recv !== null) return base.getPropertyOfType(recv, node.text) ?? undefined;
      }
    }
    return base.getSymbolAtLocation(node);
  };
  const typeAtLocation = (node: ts.Node): ts.Type => jsonRequireTypeOverride(L, node) ?? base.getTypeAtLocation(node);
  // A plain object, not a Proxy: a `get` trap ran on every one of the millions of checker accesses. Every method of the checker is bound
  // once, here; nothing replaces a method of a checker after it is built (the facade assigns no member of its own, and no caller does).
  const view = Object.create(null) as Record<string, unknown>;
  for (let o: object | null = base; o !== null && o !== Object.prototype; o = Object.getPrototypeOf(o) as object | null) {
    for (const key of Object.getOwnPropertyNames(o)) {
      if (key === "constructor" || key in view) continue;
      const value = Object.getOwnPropertyDescriptor(o, key)!.value as unknown;
      if (typeof value === "function") view[key] = (value as (...a: unknown[]) => unknown).bind(base);
      else Object.defineProperty(view, key, { enumerable: true, get: () => Reflect.get(base, key) as unknown });
    }
  }
  view["getSymbolAtLocation"] = symbolAtLocation;
  view["getTypeAtLocation"] = typeAtLocation;
  return view as unknown as ts.TypeChecker;
}

/** The ONE baked global of a JSON document, shared by every require of its
 * path (Node hands back the one cached parsed object per resolved file). Its
 * value is built once, in the prelude of the ENTRY module: the entry's init
 * runs before any top-level statement of any module, so every read — from a
 * binding, a member read, or a nested require — sees the assigned value
 * whatever order the modules load in. */
function jsonDocGlobal(L: Lowerer, parts: FileParts[], jsonSf: ts.SourceFile, docType: ts.Type, n: ts.Node): { id: string; name: string; type: IrType; mutable: boolean } {
  const have = L.jsonRequireGlobals.get(jsonSf.fileName);
  if (have !== undefined) return have;
  const mapped = L.mapTypeOf(docType);
  if (!mapped || !L.comptimeBakeable(mapped)) L.badType(n, docType);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSf.text);
  } catch (e) {
    L.pushDiag(invalidJsonModuleDiag(jsonSf.fileName, e instanceof Error ? e.message : String(e), locOf(n)));
    throw new PoisonError();
  }
  const value = L.comptimeValueToIr(parsed, mapped, "$", n);
  const g = { id: `%g.jsonreq.${L.globalsList.length}`, name: "json", type: mapped, mutable: false };
  L.globalsList.push(g);
  L.jsonRequireGlobals.set(jsonSf.fileName, g);
  const entry = parts.find((fp) => L.fileTag.get(fp.sf) === "")?.sf ?? parts[0]!.sf;
  const actions = L.jsonEntryInitActions.get(entry) ?? [];
  L.jsonEntryInitActions.set(entry, actions);
  actions.push({ kind: "assign", localId: g.id, value, loc: locOf(n) });
  return g;
}

/** `require("./x.json")` read as a VALUE below a declaration (iconv-lite's
 * `table: function () { return require("./tables/cp936.json") }`, a member read
 * `require("./x.json").k`): the call answers the file's one baked global (see
 * jsonDocGlobal) and the typeOf override above types it. The declared-binding
 * forms stay with collectJsonRequires. */
export function collectNestedJsonRequires(L: Lowerer, parts: FileParts[]): void {
  for (const fp of parts) {
    const inspect = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "require" &&
        n.arguments.length === 1 && ts.isStringLiteral(n.arguments[0]!) && n.arguments[0]!.text.endsWith(".json") &&
        !(ts.isVariableDeclaration(n.parent) && n.parent.initializer === n && ts.isVariableDeclarationList(n.parent.parent) &&
          ts.isVariableStatement(n.parent.parent.parent) && ts.isSourceFile(n.parent.parent.parent.parent))
      ) {
        const jsonSf = jsonModuleOfRequire(L, n);
        if (jsonSf !== null && !L.jsonRequireGlobals.has(jsonSf.fileName)) {
          try {
            const docType = jsonDocTsType(L, jsonSf);
            if (docType === null) throw new PoisonError();
            jsonDocGlobal(L, parts, jsonSf, docType, n);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
          }
        }
      }
    };
    // Iterative pre-order: a pathologically nested file must reach the
    // preflight's own diagnostic, not overflow this walk's stack.
    const stack: ts.Node[] = [fp.sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      inspect(n);
      const kids: ts.Node[] = [];
      n.forEachChild((c) => {
        kids.push(c);
      });
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
    }
  }
}

/** The JSON source file a `require("<lit>.json")` call names, or null. */
export function jsonModuleOfRequire(L: Lowerer, call: ts.CallExpression): ts.SourceFile | null {
  const arg = call.arguments[0];
  if (!arg || !ts.isStringLiteral(arg)) return null;
  const t = L.typeOf(call);
  const sym = t.getSymbol() ?? t.getAliasSymbol();
  const sf = sym ? L.checker.declarationsOf(sym)[0]?.getSourceFile() : undefined;
  if (sf && sf.fileName.endsWith(".json")) return sf;
  // A JSON document whose root is an array or a scalar types as `number[]` /
  // `string` — a type with no symbol of its own to trace back to the file.
  // The specifier literal still resolves to the module, so ask for that.
  return jsonFileOfRelativeSpec(L, call);
}

/** The CJS twin of collectJsonImports: `const { a, b } = require("./x.json")`,
 * `const j = require("./x.json")`. Node hands back the parsed document either
 * way. A whole-document binding reads the file's shared global; an object
 * pattern names its fields, and each field binds the value at its key (its
 * type is the field's structural type). Renamed or rest elements are fenced in
 * program.ts (jsonRequireBakeable). */
export function collectJsonRequires(L: Lowerer, parts: FileParts[]): void {
  collectNestedJsonRequires(L, parts);
  for (const fp of parts) {
    for (const stmt of fp.sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        const init = decl.initializer;
        if (!init || !ts.isCallExpression(init)) continue;
        if (!ts.isIdentifier(init.expression) || init.expression.text !== "require") continue;
        const arg = init.arguments[0];
        if (init.arguments.length !== 1 || !arg || !ts.isStringLiteral(arg)) continue;
        const jsonSf = jsonModuleOfRequire(L, init);
        if (jsonSf === null) continue;
        try {
          const docType = jsonDocTsType(L, jsonSf);
          if (docType === null) throw new PoisonError();
          const g = jsonDocGlobal(L, parts, jsonSf, docType, stmt);
          if (ts.isIdentifier(decl.name)) {
            const sym = L.checker.getSymbolAtLocation(decl.name);
            if (!sym) continue;
            // The shared global is immutable: a reassigned binding would
            // need a slot of its own, so it refuses here.
            if (!bindingNeverReassigned(L, sym, decl)) {
              L.unsupported("SC1012", decl.name, "reassigned require() of a JSON module");
            }
            L.globalsBySymbol.set(sym, g);
            L.noteJsonBinding(sym, docType);
            continue;
          }
          if (!ts.isObjectBindingPattern(decl.name)) continue;
          const doc = JSON.parse(jsonSf.text) as Record<string, unknown> | null;
          for (const el of decl.name.elements) {
            const elName = el.name;
            if (el.dotDotDotToken || elName === undefined || !ts.isIdentifier(elName)) continue;
            if (el.propertyName !== undefined) continue;
            const sym = L.checker.getSymbolAtLocation(elName);
            const prop = L.checker.getPropertyOfType(docType, elName.text);
            if (!sym || !prop) continue;
            if (!bindingNeverReassigned(L, sym, el)) {
              L.unsupported("SC1012", elName, "reassigned require() of a JSON module");
            }
            const fieldType = L.checker.getTypeOfSymbol(prop);
            const mapped = L.mapTypeOf(fieldType);
            if (!mapped || !L.comptimeBakeable(mapped)) L.badType(elName, fieldType);
            // A field of a record document reads the document's OWN field, so
            // `const { nested } = require(p)` and `require(p).nested` are the
            // same object (Node's one cached document). Any other document
            // root bakes the field's value.
            const docMapped = L.mapTypeOf(docType);
            const ir: IrExpr = docMapped !== null && docMapped.kind === "record"
              ? { kind: "recordGet", obj: { kind: "varRef", localId: g.id, type: g.type, loc: locOf(stmt) }, shapeId: docMapped.shapeId, field: elName.text, type: mapped, loc: locOf(stmt) }
              : L.comptimeValueToIr(doc?.[elName.text], mapped, "$", elName);
            const fg = { id: `%g.jsonreq.${L.globalsList.length}`, name: elName.text, type: mapped, mutable: false };
            L.globalsBySymbol.set(sym, fg);
            L.globalsList.push(fg);
            L.noteJsonBinding(sym, fieldType);
            const entry = parts.find((p) => L.fileTag.get(p.sf) === "")?.sf ?? parts[0]!.sf;
            const actions = L.jsonEntryInitActions.get(entry) ?? [];
            L.jsonEntryInitActions.set(entry, actions);
            actions.push({ kind: "assign", localId: fg.id, value: ir, loc: locOf(stmt) });
          }
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
        }
      }
    }
  }
}
/** The classes, records, and unions the emitted module carries: exactly
   * what the lowered functions and globals reference, closed transitively
   * over record fields, union arms, class field types, base chains, and
   * WHOLE hierarchies (hierarchy membership decides object layout:
   * dropping an unused subclass must not turn its base into a standalone
   * class at emit time). Registry entries interned while collecting
   * signatures nothing reaches stay out — an unreached type leaves no
   * trace. A referenced class with no registration had its collection
   * deferred: the reference flushes those diagnostics. Methods whose
   * bodies were not lowered leave the def's method list, so vtable slots
   * exist exactly for emitted overrides. */
  export function moduleArtifacts(L: Lowerer, functions: IrFunction[]): {
    classes: IrClassDef[];
    records: IrRecordShape[];
    unions: IrUnionDef[];
  } {
    const classNames = new Set<string>();
    const shapeIds = new Set<string>();
    const unionIds = new Set<string>();
    const pendingClasses: string[] = [];
    const pendingShapes: string[] = [];
    const pendingUnions: string[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (node === null || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      if (typeof rec["className"] === "string" && !classNames.has(rec["className"])) {
        classNames.add(rec["className"]);
        pendingClasses.push(rec["className"]);
      }
      if (typeof rec["shapeId"] === "string" && !shapeIds.has(rec["shapeId"])) {
        shapeIds.add(rec["shapeId"]);
        pendingShapes.push(rec["shapeId"]);
      }
      // An async generator's IteratorResult shape is named by a DIFFERENT
      // key (`resultShapeId` on fn.generator), so the shapeId scan above
      // walks straight past it. Every resume node carries the record in
      // its own type, which hid this for as long as a for-await was the
      // only consumer — but both backends build the SETTLE THUNK from the
      // function signature alone, and a generator reached only through
      // `Readable.from` has no resume node anywhere in the module. The
      // thunk then named a shape the artifacts had dropped.
      if (typeof rec["resultShapeId"] === "string" && !shapeIds.has(rec["resultShapeId"])) {
        shapeIds.add(rec["resultShapeId"]);
        pendingShapes.push(rec["resultShapeId"]);
      }
      if (typeof rec["unionId"] === "string" && !unionIds.has(rec["unionId"])) {
        unionIds.add(rec["unionId"]);
        pendingUnions.push(rec["unionId"]);
      }
      for (const key of Object.keys(rec)) {
        if (key !== "loc") visit(rec[key]);
      }
    };
    visit(functions);
    visit(L.globalsList);
    // The builtin error classes ride EVERY module: the runtime's own throws
    // (JSON/dynCheck/regex failures) mint instances of them whether or not
    // user code mentions Error, and the uncaught printer tells Error
    // payloads apart by their preorder interval — which must therefore be
    // part of this program's numbering (backends stamp it into the
    // runtime's vtables at main).
    for (const name of RUNTIME_ERROR_CLASSES.keys()) {
      if (!classNames.has(name)) {
        classNames.add(name);
        pendingClasses.push(name);
      }
    }
    while (
      pendingClasses.length > 0 ||
      pendingShapes.length > 0 ||
      pendingUnions.length > 0
    ) {
      while (pendingShapes.length > 0) {
        // Declared fields AND the index-signature value type: an
        // overflow-valued shape (`{ [key: string]: {script?: string} }`)
        // references its value shape through indexValue alone.
        const id = pendingShapes.pop()!;
        // A PLACEHOLDER no frame ever finalized has no fields, and a
        // zero-field record is a perfectly well-formed `{}` — so a reachable
        // one is a SILENT wrong answer the validator cannot see. It is
        // supposed to be impossible (the registries' own doc: such shapes
        // "are referenced by nothing reachable and prune at module
        // assembly"), and the only route to one is a reference a failed
        // speculative attempt left behind — the family that used to alias
        // discarded ids and kill the compiler (frontend/types.ts,
        // ShapeRegistry.rollback). If the claim ever stops holding, this
        // says so instead of emitting an empty struct.
        const poisonedText = L.shapes.poisonedText(id);
        if (poisonedText !== undefined) {
          // A reference a FAILED frame left behind (ShapeRegistry.poisonPendingShape):
          // the type does not compile, so the program is refused by name here.
          L.pushDiag(poisonedRecordShapeDiag(poisonedText, { file: "", start: 0, end: 0 }));
          continue;
        }
        if (L.shapes.isPending(id)) {
          // Never an internal error: a pending placeholder no frame completed is a
          // reference a failed speculative attempt left behind. The program is refused
          // by name here (SC2009), with the id, instead of emitting an empty struct.
          L.pushDiag(poisonedRecordShapeDiag(`record shape ${id}`, { file: "", start: 0, end: 0 }));
          continue;
        }
        const shape = L.shapes.get(id);
        visit(shape?.fields);
        if (shape?.indexValue) visit(shape.indexValue);
      }
      while (pendingUnions.length > 0) {
        const id = pendingUnions.pop()!;
        // The union half of the same claim. A poisoned id cannot get here —
        // mapType refuses anything that reaches one — so a pending id is
        // exactly the abandoned-placeholder case.
        if (L.unions.isPending(id)) {
          throw new Error(
            `internal error: union ${id} reached the module without ever being finalized`,
          );
        }
        visit(L.unions.get(id)?.arms);
      }
      while (pendingClasses.length > 0) {
        const name = pendingClasses.pop()!;
        const info = L.classes.get(name);
        if (!info) {
          // Referenced by an emitted type but never registered: collection
          // deferred its diagnostics — a reached reference makes them count.
          L.flushDeferredClass(name);
          continue;
        }
        visit(info.def.fields);
        if (info.base) visit([{ className: info.base.def.name }]);
        if (L.inHierarchy(info)) {
          let root = info;
          while (root.base) root = root.base;
          const wholeTree = (c: ClassInfo): void => {
            visit([{ className: c.def.name }]);
            for (const s of c.subclasses) wholeTree(s);
          };
          wholeTree(root);
        }
      }
    }
    const reachable = L.reachable;
    return {
      classes: [...L.classes.values()]
        .filter((c) => classNames.has(c.def.name))
        .map((c) => {
          const def = c.def;
          // Generic-class instantiations bypass the reachability gate
          // (demand-driven — every member of a demanded instantiation
          // lowers; see lowerClassMembers), so their defs keep every
          // method: the emitted functions all exist. ABSTRACT entries ride
          // the same rule (noteVirtualEdge marks the abstract declarer, so
          // a dispatched slot keeps its declaration; an unreferenced one
          // drops and the root-most CONCRETE declaration owns the slot).
          //
          // The test is `genericInstance`, not `def.genericOf`: a SPLIT
          // family's instantiation carries no genericOf (the family is not
          // its ancestor, so there is no family interval to borrow) and is
          // demand-driven exactly like every other instantiation.
          const methods =
            reachable === null || c.genericInstance !== undefined
              ? (def.methods ?? [])
              : (def.methods?.filter((m) => reachable.has(`%${def.name}.${m}`)) ?? []);
          const abstractMethods = def.abstractMethods?.filter((m) => methods.includes(m)) ?? [];
          const rest = { ...def };
          delete rest.methods;
          delete rest.abstractMethods;
          return {
            ...rest,
            ...(methods.length > 0 ? { methods } : {}),
            ...(abstractMethods.length > 0 ? { abstractMethods } : {}),
          };
        }),
      records: L.shapes.shapes.filter((r) => shapeIds.has(r.id)),
      unions: L.unions.unions.filter((u) => unionIds.has(u.id)),
    };
  }

/** Registers every DIRECT top-level `const`/`let` of a file as a module
   * global (stable storage: cross-module live bindings, and functions can
   * reference them without capture). Block-scoped vars inside nested
   * statements keep their different symbols and stay locals. */
/** A scalar-literal expression a single-value `module.exports =` can carry
 * without any declaration to alias to: string/number/boolean literals,
 * substitution-free templates, and negated numbers. */
function cjsScalarLiteral(e: ts.Expression): boolean {
  if (ts.isNumericLiteral(e) || ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return true;
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return true;
  return (
    ts.isPrefixUnaryExpression(e) &&
    e.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(e.operand)
  );
}

function isWebCryptoOrExpr(L: Lowerer, e: ts.BinaryExpression): boolean {
  const k = e.operatorToken.kind;
  if (k !== ts.SyntaxKind.BarBarToken && k !== ts.SyntaxKind.QuestionQuestionToken) return false;
  const side = (x: ts.Expression): boolean =>
    ts.isBinaryExpression(x) ? isWebCryptoOrExpr(L, x) : isWebCryptoValueExpr(L, x);
  return side(e.left) && side(e.right);
}

/** True when a JS file-scope declaration's initializer provably LOWERS to
 * a checked-dynamic (or unit) value, so a DYN module global can hold it:
 * no initializer, a unit literal, or a checker-`any` call/member/
 * identifier read (any-typed operations lower through the checked-dynamic tree in JS).
 * `new` expressions stay OUT even when checker-any (`new Anon.Sub()` over
 * an expando class member constructs a TYPED instance — corpus 2032), as
 * does everything else (object/array literals have their own rules;
 * typed-but-unmappable initializers keep the %init-local adoption). */
function jsDynHoldableInitializer(L: Lowerer, init: ts.Expression | undefined): boolean {
  if (init === undefined) return true;
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (e.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(e) && e.text === "undefined") return true;
  // A member read off a CommonJS module's export object (`var Buffer =
  // __sc_r0.Buffer` after the require is hoisted: safer-buffer, iconv-lite's
  // shape). The checker types the read as the object the module assembled at
  // run time (`{ prototype: any }`), which maps nowhere, so without a dyn global
  // every function body that reads the binding fences on its own reference.
  // The VALUE is the checked-dynamic read of that export object, which is what
  // the global holds (the statement lowering assigns it at the declaration).
  if (ts.isPropertyAccessExpression(e) && e.questionDotToken === undefined) {
    const dep = L.cjsBindingRequireDepOf(e.expression);
    if (dep !== null && isCjsJsFile(dep)) return true;
  }
  // `new Proxy(...)`: a checked-dynamic PROXY value whatever its checker type.
  if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Proxy" &&
      L.isStdlibGlobal(e.expression, "Proxy")) return true;
  if (ts.isObjectLiteralExpression(e) && L.dynThisLiterals.has(e)) return true;
  // `const webCrypto = nodeCrypto.webcrypto || globalThis.crypto` (pg's crypto
  // utils): both operands are the one WebCrypto singleton, a checked-dynamic
  // object whatever the checker types the `||` (Crypto, which maps nowhere).
  // Without a dyn global the binding fences on every function body that reads
  // it (SC1090, pg lib/crypto/utils.js:32).
  if (ts.isBinaryExpression(e) && isWebCryptoOrExpr(L, e)) return true;
  if (ts.isArrayLiteralExpression(e) && L.dynArrayLiterals.has(e)) return true;
  if ((ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)) && L.dynProxyTargetLiterals.has(e)) return true;
  if (
    (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e) || ts.isIdentifier(e)) &&
    (L.typeOf(e).flags & ts.TypeFlags.Any) !== 0
  ) {
    return true;
  }
  // A CALL whose inferred type has no static mapping and whose residue
  // falls to the checked-dynamic kind (`const exec = common.mustCall(() =>
  // ... exec ...)` — the wrapper's rest-args type is not checker-`any`,
  // but the VALUE lowers through the checked-dynamic tree the same way): registering the
  // dyn global BEFORE the initializer lowers is what lets the callback
  // capture the binding itself — the Node-suite self-referential-const
  // idiom. Non-dyn residues (pure single-signature function types, typed
  // arrays) keep their static stories.
  if (ts.isCallExpression(e)) {
    const t = L.typeOf(e);
    if (L.mapTypeOf(t) === null && dynFallbackType(L, e, t)?.kind === "dyn") return true;
  }
  return false;
}

/** True when this identifier is being WRITTEN (a rebinding of the binding
 * itself — a property write through it is not one). */
function isBindingWriteTarget(n: ts.Identifier): boolean {
  const p = n.parent;
  if (p === undefined) return false;
  if (ts.isBinaryExpression(p) && p.left === n) {
    const k = p.operatorToken.kind;
    return k === ts.SyntaxKind.EqualsToken ||
      (k >= ts.SyntaxKind.FirstCompoundAssignment && k <= ts.SyntaxKind.LastCompoundAssignment);
  }
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && p.operand === n) {
    return p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken;
  }
  if (ts.isVariableDeclaration(p) && p.name === n) return true;
  if (ts.isBindingElement(p) && p.name === n) return true;
  if (ts.isShorthandPropertyAssignment(p) && p.name === n) return true; // may be a destructuring target
  if ((ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === n) return true;
  return false;
}

/** True when some write to `root` could run AFTER `exportExpr` — the one
 * question a whole-export root's storage has to answer.
 *
 * Node copies module.exports's VALUE at the export statement. Separate
 * storage is exactly that copy, so it is Node-exact whatever happens next —
 * but a requirer read that resolves through the ALIAS path (a root with a
 * module global of its own) reads the LIVE binding instead, and the two
 * views part company the moment anything rebinds the root. Registering
 * storage without asking this question compiles a program that answers a
 * value Node never exported; measured, on exactly that shape.
 *
 * Writes that provably run BEFORE the export cannot separate the two views,
 * so they are admitted: a write at the module's own top level, earlier in
 * the file (the `var e,t,n,j; j = {}; …; module.exports = j` spelling every
 * hand-written bundle prologue uses). A write inside ANY function body is a
 * write that can run later — the function may be called from anywhere — and
 * refuses, as does any write after the export. That is the write analysis
 * the `const` keyword stands in for, decided instead of assumed. */
export function wholeExportRootRebindable(
  L: Lowerer,
  root: ts.Identifier,
  exportExpr: ts.BinaryExpression,
  /** The VALUE symbol to track, when `root` is not itself spelled as one.
   * A shorthand property name (`module.exports = { user }`) binds to the
   * PROPERTY symbol under getSymbolAtLocation, so tracking that symbol
   * finds no writes at all and every rebindable binding would come back
   * clean -- a silent wrong answer where the fence belongs. Callers in
   * that position resolve the value symbol themselves and pass it. */
  valueSym?: ts.Symbol,
): boolean {
  const sf = root.getSourceFile();
  const sym = valueSym ?? L.checker.getSymbolAtLocation(root);
  if (!sym) return true;
  const symOf = (n: ts.Identifier): ts.Symbol | undefined =>
    valueSym === undefined ? L.checker.getSymbolAtLocation(n) : (L.resolveValueSymbol(n) ?? undefined);
  const exportPos = exportExpr.getStart(sf);
  const runsBeforeTheExport = (n: ts.Node): boolean => {
    for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
      if (ts.isSourceFile(p)) return n.getStart(sf) < exportPos;
      if (
        ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isArrowFunction(p) ||
        ts.isMethodDeclaration(p) || ts.isConstructorDeclaration(p) ||
        ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) ||
        ts.isClassStaticBlockDeclaration(p)
      ) {
        return false;
      }
    }
    return false;
  };
  let rebindable = false;
  const visit = (n: ts.Node): void => {
    if (rebindable) return;
    if (
      ts.isIdentifier(n) && n !== root && n.text === root.text &&
      isBindingWriteTarget(n) && symOf(n) === sym &&
      !runsBeforeTheExport(n)
    ) {
      rebindable = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return rebindable;
}

/** The slot type of a file-scope `const x = new Map()` / `new Set()` / `new WeakMap()` /
 * `new WeakSet()` in a JavaScript source whose checker type is the all-`any` container
 * (the type JS gives the no-argument constructors): the type the initializer's own
 * lowering will produce. For Map and Set that is the use-inferred typed container
 * (inferContainerTypeFromUses, no seed argument, exactly the `new` expression's own
 * rule) when the binding's uses fix its types, and the dyn-flavored container (dyn)
 * otherwise; the weak containers are always dyn-flavored. Null for every other
 * declaration, which keeps the rules it had. */
function untypedContainerGlobalType(
  L: Lowerer,
  sf: ts.SourceFile,
  decl: ts.VariableDeclaration,
  nameNode: ts.Identifier,
): IrType | null {
  if (!isJsSourceFile(sf) || decl.name !== nameNode || decl.initializer === undefined) return null;
  if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return null;
  const init = decl.initializer;
  if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return null;
  const ctorName = init.expression.text;
  if (ctorName !== "Map" && ctorName !== "Set" && ctorName !== "WeakMap" && ctorName !== "WeakSet") return null;
  const t = L.typeOf(nameNode);
  if (!isAnyDynContainer(L, t)) return null;
  const args = init.arguments ?? [];
  if (ctorName === "WeakMap" || ctorName === "WeakSet") return args.length <= 1 ? DYN : null;
  if (args.length > 1) return null;
  if (args.length === 1) return DYN;
  return inferContainerTypeFromUses(L, init, ctorName === "Map" ? "map" : "set") ?? DYN;
}

/** True when `module.exports = <root>` needs storage of its OWN — the
 * whole-export root is a module-scope VARIABLE of this file that the alias
 * path cannot carry, and nothing can rebind it after the export.
 *
 * Alias plumbing (no storage, unchanged) covers every root whose value
 * already lives somewhere a requirer read can resolve to and which nothing
 * can rebind: a class, a function, an IMMUTABLE module global. What is left
 * is the `var`/`let` root — for which the export object and the binding are
 * two different things the moment anything rebinds it, so Node's snapshot
 * needs a slot — and the root with no module-level storage at all, which is
 * what every minified bundle has (a merged `var e,t,n,…,j=…` declarator list
 * the file keeps as an init local, read by nothing outside the init).
 *
 * Non-variable roots (a class or function declaration, an import binding, a
 * name from another file) stay OUT: their storage is the declaration's, and
 * the existing alias path is both correct and already exercised. */
function wholeExportRootNeedsStorage(L: Lowerer, root: ts.Identifier, exportExpr: ts.BinaryExpression): boolean {
  const sym = L.checker.getSymbolAtLocation(root);
  if (!sym) return false;
  const g = L.globalsBySymbol.get(sym);
  if (g && !g.mutable) return false; // immutable global — today's alias plumbing
  const decls = L.checker.declarationsOf(sym);
  if (decls.length !== 1) return false;
  const d = decls[0]!;
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    d.getSourceFile() !== root.getSourceFile() ||
    !ts.isVariableDeclarationList(d.parent) ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent)
  ) {
    return false;
  }
  if (wholeExportRootRebindable(L, root, exportExpr)) return false;
  // `const C = require("./c"); module.exports = C` over a class or a function: the binding is another name of that declaration, the statement
  // stores nothing (lowerCjsSingleValueExport), so a slot registered here would be read unfilled.
  const value = L.resolveValueSymbol(root);
  return !(
    value !== null &&
    (L.classBySymbol.has(value) ||
      L.fnSigsBySymbol.has(value) ||
      L.genericFnsBySymbol.has(value) ||
      L.checker.declarationsOf(value).some((v) => ts.isClassDeclaration(v) || ts.isFunctionDeclaration(v)))
  );
}

export function collectGlobals(L: Lowerer, sf: ts.SourceFile, topStmts: ts.Statement[]): void {
  // The names this file exports as `exports.C = C` over a class declaration, computed on the first `void 0` hoist that asks.
  let classExports: Set<string> | null = null;
  const isClassExportName = (name: string): boolean => {
    if (classExports === null) {
      classExports = new Set();
      for (const stmt of sf.statements) {
        const cjs = cjsExportAssignmentOf(stmt);
        if (cjs?.kind === "member" && cjs.text !== null && ts.isIdentifier(cjs.value) && L.cjsMemberExportClassSymbol(cjs.expr) !== null) classExports.add(cjs.text);
      }
    }
    return classExports.has(name);
  };
    // Segment-tagged so mangled names can't collide across files (user
    // identifiers cannot contain '.'): entry globals "e.<name>", others
    // "m<i>.<name>".
    const rawTag = L.fileTag.get(sf) ?? "";
    const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
    // Expando function members (`foo.bar = 12` anywhere in the file)
    // register their module globals first — reads inside function bodies
    // collected earlier in this pass must resolve them (lower-expando.ts).
    collectExpandoMembers(L, sf);
    collectProtoDataNames(L, sf);
    for (const stmt of topStmts) {
      // `export default <expr>`: the module's `default` binding is a const
      // module global (registered under the checker's default-export
      // symbol — the symbol a default IMPORT's alias chain terminates at,
      // so importers share the storage). The init body assigns it at the
      // statement's position (lowerDefaultExport) — which IS Node's
      // semantics for expression defaults: the binding snapshots the value
      // once, when the export statement evaluates.
      //
      // ENTITY-NAME defaults (`export default x`, `export default N.a`)
      // are different: the checker binds the default symbol as an ALIAS to
      // the target, and importers resolve straight through to the target's
      // own storage — pure plumbing, like `export { x as default }`. That
      // is honest exactly when the target cannot be reassigned (consts,
      // function/class declarations — reassignment of those is fenced
      // elsewhere): Node's default binding would NOT see a later write
      // (snapshot), the alias-resolved read would (live). MUTABLE targets
      // (`export default someLet` — the visitor-keys pattern
      // reassigns the let, then default-exports it) get SNAPSHOT storage
      // instead: Node's default binding captures the value once, when the
      // export statement runs, so the default registers its own const
      // global keyed by the DEFAULT alias symbol — the `import x = N.y`
      // snapshot precedent. Importer reads stop at it through
      // resolveValueSymbol's default-snapshot walk instead of chasing the
      // alias to the live let.
      if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
        const symbol = defaultExportSymbolOf(L, sf);
        if (!symbol) continue;
        if (symbol.flags & ts.SymbolFlags.Alias) {
          const target = L.checker.getAliasedSymbol(symbol);
          const vd = L.checker.valueDeclarationOf(target);
          const mutableVar =
            vd !== undefined &&
            ts.isVariableDeclaration(vd) &&
            !vd.getSourceFile().isDeclarationFile &&
            (ts.getCombinedNodeFlags(vd) & ts.NodeFlags.Const) === 0;
          // Immutable targets: alias plumbing — importers resolve to the
          // target's storage (the alias-resolved read IS the snapshot when
          // nothing can reassign). Mutable targets fall through to the
          // expression-default registration below.
          if (!mutableVar) continue;
        }
        // A default whose expression is a decorated class expression with
        // a PROVABLY-THROWING decoration (the ambient-decorator shape):
        // evaluating the export statement throws before the binding could
        // snapshot anything, so no storage registers — the statement
        // lowering emits the throw itself (lowerDefaultExport), and no
        // importer's read can ever run (the module init unwound).
        {
          let inner: ts.Expression = stmt.expression;
          while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
          if (
            ts.isClassExpression(inner) && !isJsSourceFile(sf) &&
            inner.typeParameters === undefined &&
            (decoratorNodesOf(inner).length > 0 || inner.members.some((m) => decoratorNodesOf(m).length > 0)) &&
            guaranteedDefinitionThrow(L, inner) !== null
          ) {
            continue;
          }
        }
        try {
          let tsType = L.typeOf(stmt.expression);
          // tsgo answers `any` at some export-assignment EXPRESSION
          // positions (a bare literal default) — the SYMBOL's type is the
          // declared truth and serves as the fallback.
          if (tsType.flags & ts.TypeFlags.Any) {
            const symType = L.checker.getTypeOfSymbol(symbol);
            if (!(symType.flags & ts.TypeFlags.Any)) tsType = symType;
          }
          let type = L.mapTypeOf(tsType) ?? dynFallbackType(L, stmt.expression, tsType) ?? L.badType(stmt.expression, tsType);
          // `export default undefined` — the unit-only union, like any
          // unit-only binding (`export default null` maps via mapType).
          if (type.kind === "void" && isUnitOnlyTsType(tsType)) {
            type = unitOnlyUnion(L.unions);
          }
          if (type.kind === "void") L.badType(stmt.expression, tsType);
          const g: IrGlobal = { id: `%g.${tag}default`, name: "default", type, mutable: false };
          L.globalsBySymbol.set(symbol, g);
          L.globalsList.push(g);
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          // diagnostic already recorded; lowering the statement poisons too
        }
        continue;
      }
      // CommonJS EXPORT statements (JS files): `exports.f = <expr>` /
      // `module.exports.f = <expr>` register a module global keyed by the
      // export symbol (the symbol importer bindings alias to), assigned by
      // the statement's lowering at its source position — the `export
      // default` machinery's shape. `module.exports = { ... }` registers
      // one for each EXPRESSION-valued property; identifier/shorthand
      // properties are pure alias plumbing (resolveValueSymbol re-resolves
      // importers to the referenced declarations — no storage needed).
      if (isJsSourceFile(sf)) {
        // Statements Node would DISCARD (a replaced export object) never
        // register storage — importer reads must not bind to values Node's
        // importers never see. The statement lowering owns the diagnostic.
        // The comma spelling counts (cjsWholeExportAssignmentOf): a
        // bundler's last statement is `<effects>, module.exports = <root>`,
        // and the replacement it performs is the same replacement whether
        // or not the minifier gave it a statement of its own.
        const cjs = cjsExportDiscardReason(stmt) === null
          ? (cjsExportAssignmentOf(stmt) ?? commaWholeExportRecordOf(stmt))
          : null;
        const registerExport = (nameNode: ts.Node, name: string, typeNode: ts.Node): void => {
          // A live export object (cjs-live-exports.ts) holds every member in its bag: no static global.
          if (liveExportsOf(L, sf)) return;
          try {
            // tsgo answers no symbol at the attachment site's NAME (no
            // expando synthesis); the module symbol's exports table still
            // names the member — the same identity use sites resolve.
            const symbol = L.checker.getSymbolAtLocation(nameNode) ?? L.cjsModuleExportSymbol(sf, name);
            if (!symbol || L.globalsBySymbol.has(symbol)) return;
            // JS exports whose strict type has no mapping take the
            // checked-dynamic fallback (implicit-any function exports —
            // common/tls's `exports.check = function (certs) {...}` —
            // keep func-ness with dyn pieces; everything else is dyn).
            const strict = L.checker.getTypeOfSymbol(symbol);
            const t = L.mapTypeOf(strict) ?? dynFallbackType(L, nameNode, strict);
            if (!t || t.kind === "void") L.badType(typeNode, strict);
            // `module.exports.Strings = Strings` naming a dyn-HOLDING
            // const (the JS file-scope object-literal identity story): the
            // export ALIASES the const's own dyn global — one storage, one
            // owner, identity by construction (a record-typed second slot
            // would either copy or mismatch the dyn value — that mismatch
            // was an ICE; a second same-named global double-released at
            // teardown). The statement's assign degenerates to a harmless
            // self-assign. Mutable (`let`) sources keep the registration
            // below: Node copies the VALUE at this statement, and separate
            // storage is exactly that copy.
            {
              let rhs: ts.Node = typeNode;
              while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
              if (ts.isIdentifier(rhs)) {
                const vSym = L.checker.getSymbolAtLocation(rhs);
                const vG = vSym && L.globalsBySymbol.get(vSym);
                // The same aliasing for an IMMUTABLE source of any other type
                // (`const fe = (f) => …; exports.fe = fe;`): a second global
                // with the const's own id was declared and released twice
                // (ASan heap-use-after-free in scr_closure_release, C and
                // LLVM). One storage, one owner, as the dyn arm below states.
                if (vG && !vG.mutable && vG.type.kind !== "dyn") {
                  L.globalsBySymbol.set(symbol, vG);
                  for (const d of L.checker.declarationsOf(symbol)) L.globalsByDeclNode.set(d, vG);
                  return;
                }
                if (vG?.type.kind === "dyn") {
                  if (!vG.mutable) {
                    L.globalsBySymbol.set(symbol, vG);
                    for (const d of L.checker.declarationsOf(symbol)) L.globalsByDeclNode.set(d, vG);
                    return;
                  }
                  // A mutable (`let`) dyn source: separate DYN storage IS
                  // Node's copy-of-the-reference at this statement (later
                  // reassignments of the let stay invisible through the
                  // export). The id must not collide with the let's own
                  // `%g.<tag><name>` global.
                  const g: IrGlobal = { id: `%g.${tag}%export.${name}`, name, type: DYN, mutable: false };
                  L.globalsBySymbol.set(symbol, g);
                  for (const d of L.checker.declarationsOf(symbol)) L.globalsByDeclNode.set(d, g);
                  L.globalsList.push(g);
                  return;
                }
              }
            }
            // The member's own id: a same-named module `var`/`let` owns `%g.${tag}${name}`,
            // and two globals with one id share one C storage (a silent alias, and a
            // double release at exit for a heap value).
            const g: IrGlobal = { id: `%g.${tag}%xp.${name}`, name, type: t, mutable: false };
            L.globalsBySymbol.set(symbol, g);
            // Importer aliases resolve to a DISTINCT late-bound symbol with
            // the same declaration — key the node too (globalOf's fallback).
            for (const d of L.checker.declarationsOf(symbol)) L.globalsByDeclNode.set(d, g);
            L.globalsList.push(g);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            // diagnostic recorded; the statement lowering poisons too.
          }
        };
        // A keyed forEach export (program.ts cjsKeyedForEachOf): one member per literal key, registered
        // against the literal's own property (an identifier value is the alias target, as in a table).
        {
          const kf = cjsKeyedForEachOf(stmt, sf);
          if (kf !== null) {
            for (const key of kf.keys) {
              // A class value is alias plumbing (no storage): importers resolve to the class declaration.
              const vd = L.resolveValueSymbol(key.valueNode);
              if (vd !== null && L.checker.declarationsOf(vd).some(ts.isClassDeclaration)) continue;
              registerExport(key.nameNode, key.name, key.valueNode);
            }
            continue;
          }
        }
        if (cjs?.kind === "member" && cjs.text !== null) {
          // `exports.C = C` naming a CLASS declaration: alias plumbing —
          // no storage (a class VALUE global would fence for
          // builtin-derived classes); importers re-resolve to the class
          // symbol (cjsMemberExportClassSymbol) and the class registry
          // applies unchanged.
          if (L.cjsMemberExportClassSymbol(cjs.expr) !== null) continue;
          // tsc's `exports.C = void 0` above `class C {}` and `exports.C = C`: the same alias, and a slot registered here would hide the class from
          // `ns.C.staticMethod()` and `new ns.C()`.
          if (ts.isVoidExpression(cjs.value) && isClassExportName(cjs.text)) continue;
          registerExport(cjs.name, cjs.text, cjs.value);
          continue;
        }
        // `module.exports = <scalar literal>` — a single-value replacement
        // export with no declaration for requirer aliases to land on: the
        // checker's `export=` symbol declares AT this statement, so the
        // const export global registers keyed by the statement node
        // (globalOf's declaration-node fallback routes requirer reads
        // here). Identifier values register nothing — alias plumbing, like
        // identifier table entries; other value shapes fence in the
        // statement lowering.
        if (cjs?.kind === "table" && !cjs.obj) {
          let rhs = cjs.expr.right;
          while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
          // `module.exports = <const literal>`: the const's expression-valued
          // entries are exported members too. Each gets the same storage a
          // literal table's entry gets, keyed by the const's own property
          // symbol; the statement reads its value off the const (resolvedFieldStore).
          if (ts.isIdentifier(rhs)) {
            const lit = cjsExportTargetLiteral(rhs, sf);
            if (lit !== null) {
              for (const prop of lit.properties) {
                if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && !ts.isIdentifier(prop.initializer)) {
                  registerExport(prop.name, prop.name.text, prop.initializer);
                }
              }
            }
          }
          // `module.exports = function (…) {…}` (ms's shape — the whole
          // export IS an anonymous function): a FUNC-typed const export
          // global keyed by the statement node, exactly the scalar
          // plumbing — requirer/default-import aliases resolve to the
          // checker's export= symbol, whose declaration IS this statement
          // (globalOf's node fallback), and calls ride the ordinary
          // func-value paths. The inference types the signature (JSDoc
          // included); unmappable pieces take the JS checked-dynamic
          // fallback like every JS binding.
          const fnValued = ts.isFunctionExpression(rhs) || ts.isArrowFunction(rhs);
          if (cjsScalarLiteral(rhs) || fnValued) {
            try {
              const strict = L.typeOf(rhs);
              const t = L.mapTypeOf(strict) ?? (fnValued ? dynFallbackType(L, rhs, strict) : null);
              if (t && t.kind !== "void") {
                const g: IrGlobal = { id: `%g.${tag}exports`, name: "exports", type: t, mutable: false };
                L.globalsByDeclNode.set(cjs.expr, g);
                L.globalsList.push(g);
              }
            } catch (e) {
              if (!(e instanceof PoisonError)) throw e;
            }
          } else if (isFunctionCtorNew(L, rhs)) {
            // `module.exports = new Ctor(...)` where Ctor is an ES5 constructor
            // FUNCTION (pg's index.js: `const PG = function (…) {…}`). Such an
            // `new` is the per-use dyn box (proto-class.ts: a fresh OBJ linked to
            // Ctor.prototype, `this.x = …` landing on it), so the whole export is
            // one DYN value: a const export global keyed by this statement, the
            // same storage the root path gives a dyn root. Requirers read it
            // through the checker's export= symbol, as for the scalar case.
            const g: IrGlobal = { id: `%g.${tag}exports`, name: "exports", type: DYN, mutable: false };
            L.globalsByDeclNode.set(cjs.expr, g);
            L.globalsList.push(g);
            FN_CTOR_EXPORT_GLOBALS.add(g);
          } else if (ts.isIdentifier(rhs) && wholeExportRootNeedsStorage(L, rhs, cjs.expr)) {
            // `module.exports = <root>` over a module-scope VARIABLE the
            // alias path cannot carry — THE WHOLE-EXPORT ROOT'S STORAGE.
            //
            // An identifier root is alias plumbing exactly when requirer
            // reads can resolve THROUGH it to storage that already exists
            // and can never change afterwards: a class, a function, an
            // immutable global. A `var`/`let` root has no such storage —
            // the export object and the binding are two different things
            // the moment anything rebinds it — and a root the file keeps
            // as an init LOCAL (a minifier's merged declarator list, which
            // is where every generated bundle puts it) has no module-level
            // storage at all. Both fell off the end of the subset: the
            // first fenced "exporting the mutable 'let' binding by
            // reference", the second "'module.exports =' with a
            // non-literal value", and in a bundle's comma spelling neither
            // was even reached — the statement took the generic
            // "assignment to non-variables" and aborted the module init at
            // its last statement.
            //
            // The storage this registers is Node's OWN answer, not a
            // widening of the alias rule: `module.exports` holds the value
            // the root had AT THIS STATEMENT. A separate const global IS
            // that copy — the identical argument the sibling member-export
            // registration already makes for a mutable dyn source ("Node
            // copies the VALUE at this statement, and separate storage is
            // exactly that copy"), so a later rebinding of the root stays
            // invisible through the export, which is what Node does. DYN
            // because a whole-export root's value is what the twin's own
            // binding is worth; the global asserts the STORAGE, not a
            // shape.
            const g: IrGlobal = { id: `%g.${tag}exports`, name: "exports", type: DYN, mutable: false };
            L.globalsByDeclNode.set(cjs.expr, g);
            L.globalsList.push(g);
          }
          continue;
        }
        if (cjs?.kind === "table" && cjs.obj) {
          for (const prop of cjs.obj.properties) {
            if (ts.isShorthandPropertyAssignment(prop)) continue; // alias plumbing
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)) continue;
            // A quoted key (`"windows874": {...}`, `"437": "cp437"`) names
            // the same export as its bare spelling: JS property names are
            // strings either way (iconv-lite's sbcs table, mysql2's
            // charset tables).
            if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
              registerExport(prop.name, prop.name.text, prop.initializer);
            }
            // other property forms fence in the statement lowering
          }
          continue;
        }
      }
      // `import x = N.y` where the target is a MUTABLE binding: Node's
      // transform emits `var x = N.y` — a SNAPSHOT taken when the alias
      // statement runs — so the alias gets its own const storage, keyed by
      // the alias's PRE-alias symbol (resolveValueSymbol stops at alias
      // symbols with registered storage instead of chasing them to the
      // live target). lowerImportEquals assigns it at the statement's
      // source position. Immutable targets stay pure plumbing (no storage;
      // the alias-resolved read IS the snapshot when nothing can
      // reassign), and the require/type-only forms are handled at the
      // statement lowering.
      if (ts.isImportEqualsDeclaration(stmt)) {
        if (ts.isExternalModuleReference(stmt.moduleReference) || stmt.isTypeOnly) continue;
        const aliasSym = L.checker.getSymbolAtLocation(stmt.name);
        if (!aliasSym || !(aliasSym.flags & ts.SymbolFlags.Alias) || L.globalsBySymbol.has(aliasSym)) continue;
        const target = L.checker.getAliasedSymbol(aliasSym);
        const vd = L.checker.valueDeclarationOf(target);
        const mutableVar =
          vd !== undefined &&
          ts.isVariableDeclaration(vd) &&
          !vd.getSourceFile().isDeclarationFile &&
          (ts.getCombinedNodeFlags(vd) & ts.NodeFlags.Const) === 0;
        if (!mutableVar) continue;
        try {
          let type = L.irTypeOf(stmt.name);
          if (type.kind === "void" && isUnitOnlyTsType(L.typeOf(stmt.name))) {
            type = unitOnlyUnion(L.unions);
          }
          if (type.kind === "void") L.badType(stmt.name, L.typeOf(stmt.name));
          const g: IrGlobal = {
            id: `%g.${tag}${nsPathPrefix(stmt)}%alias.${stmt.name.text}%${stmt.getStart()}`,
            name: stmt.name.text,
            type,
            mutable: false,
          };
          L.globalsBySymbol.set(aliasSym, g);
          L.globalsList.push(g);
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
        }
        continue;
      }
      // `var` at module scope hoists across the WHOLE module body, blocks
      // included: `if (c) { var y = 1; }` at top level is a module-scoped
      // binding other functions in the file read. Non-top-level var
      // statements get their globals from the nested walk (top-level
      // statements continue into the main registration below, which also
      // owns the special forms — requires, aliases, promisify).
      if (!ts.isVariableStatement(stmt)) {
        collectNestedVarGlobals(L, sf, stmt, tag);
        continue;
      }
      // CommonJS require declarations are alias plumbing (preflight owns
      // the module edges; resolveValueSymbol routes reads through to the
      // exporter's declarations): no storage, and the statement lowers to
      // nothing. One registration DOES happen here: `const process =
      // require('node:process')` aliases the global process
      // (stdlibGlobalAliasDecl's require form) so reads through the
      // binding lower via the process surface.
      if (isRequireStatement(stmt)) {
        if (
          ts.isVariableStatement(stmt) &&
          (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0
        ) {
          for (const decl of stmt.declarationList.declarations) {
            stdlibGlobalAliasDecl(L, decl.name, decl.initializer);
          }
        }
        continue;
      }
      // `declare const __VERSION__: string` — AMBIENT: no storage exists
      // (a bundler define in the real pipeline; nothing defines it here,
      // exactly like running the source under Node). Reads lower to
      // Node's ReferenceError at the access (lower-exprs), and the
      // statement itself lowers to nothing.
      if (ts.getCombinedModifierFlags(stmt.declarationList.declarations[0]!) & ts.ModifierFlags.Ambient) continue;
      const list = stmt.declarationList;
      if ((list.flags & ts.NodeFlags.Using) !== 0) continue; // fenced at the statement lowering
      const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
      // `var` registers a mutable module global exactly like `let` — the
      // hoisting difference (binding exists from module entry, undefined
      // until assigned) lives in lowerFileInit's entry inits.
      const isLet = (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
      // Namespace members carry their namespace path in the storage id
      // (`%g.e.A%B.x`), so `namespace A { export const x }` and a
      // top-level `const x` never collide; non-exported members add the
      // declaring block's position (block-local bindings).
      const nsPrefix = nsPathPrefix(stmt, list.declarations[0]);
      for (const decl of list.declarations) {
        // --provenance-sources: an elided pure-annotated dead const in a
        // fetched source module registers no global (the statement
        // lowering emits nothing by the same test — see
        // provenanceElidedConstDecl). Checked FIRST: the mixin/promisify
        // probes below would otherwise claim the call-initializer shape
        // and put its fences on the build.
        if (provenanceElidedConstDecl(L, decl)) continue;
        // A declaration-file const the compiled twin owns registers no slot (dtsTwinOwnedConst).
        if (dtsTwinOwnedConst(L, decl)) continue;
        // A call-only `String.fromCharCode` alias has no storage (lower-builtins.ts).
        if (isStringCallAliasDecl(L, decl)) continue;
        // `var Buffer = require("buffer").Buffer` (or `const B = Buffer`) at file scope: the
        // Buffer class under another name. Checked before the probes below, which would
        // otherwise lower the initializer's property access (stdlibBufferVarAliasDecl).
        if (stdlibBufferVarAliasDecl(L, decl.name, decl.initializer)) continue;
        // A stored built-in numeric value iterator has no first-class
        // global representation. Its same-%init for-of uses are backed by
        // hidden source/cursor/done locals registered when the declaration
        // lowers; skip the unmappable iterator global here so collection
        // does not fence that statically closed protocol path.
        // Cross-function or exported uses still fence at reference sites.
        if (
          isConst &&
          ts.isIdentifier(decl.name) &&
          numericIteratorSourceOf(L, decl.initializer) !== null
        ) {
          continue;
        }
        // The trap/nullish/dead classification probes below resolve
        // symbols INSIDE the initializer, and resolution can fence (the
        // cross-block merged-namespace SC1090, resolveValueSymbol →
        // fenceCrossBlockNsRef): a fence mid-probe means the probe cannot
        // classify the declaration, not that collection dies — the
        // diagnostic is recorded, the binding falls through to ordinary
        // registration, and the statement lowering re-fences at its own
        // site (pushDiag dedupes), exactly the per-probe recovery the
        // alias/generic-fn registrations below already use.
        const classified = (() => {
          try {
            // A TRAP declaration at file scope — the initializer's chain roots
            // at an ambient-undefined name (`declare const t: Type<string>;
            // export const out = t.pipe(...)`): Node throws the root's
            // ReferenceError evaluating the initializer, so no value ever
            // exists and no reference can ever run. No global registers; the
            // binding enters trapBindings (registered HERE, before any body
            // lowers, so hoisted-function references resolve the trap), and
            // the statement lowering emits the throw at its position.
            // Written bindings keep ordinary storage (trapDeclRootOf).
            if (trapDeclRootOf(L, decl) !== null) {
              for (const nameNode of boundIdentifiersOf(decl.name)) {
                const sym = L.checker.getSymbolAtLocation(nameNode);
                if (sym) L.trapBindings.add(sym);
              }
              return true;
            }
            // `const { crypto } = globalThis as {...}` at file scope: the WebCrypto singleton alias, no
            // global storage (lower-exprs.ts webCryptoGlobalDestructure).
            if (webCryptoGlobalDestructure(L, decl)) return true;
            // A NULLISH generic binding at file scope (`export const Mixin:
            // MixinHelperFunc = null as any`): no storage — reads know the
            // value (lower-exprs/lower-calls claim them); the statement
            // lowering emits nothing by the same test.
            if (
              ts.isIdentifier(decl.name) &&
              nullishGenericBindingUnitOf(L, L.checker.getSymbolAtLocation(decl.name) ?? null) !== null
            ) {
              return true;
            }
            // A DEAD unmappable binding at file scope (`var xs2: typeof
            // Array;` — never read anywhere): no global, no statement, no
            // type fence for a value the program never consumes.
            if (
              ts.isIdentifier(decl.name) &&
              deadUnmappableBinding(L, L.checker.getSymbolAtLocation(decl.name) ?? null, decl)
            ) {
              return true;
            }
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            // A probe fenced mid-classification: the recorded diagnostic
            // stays on the build (the statement lowering re-fences at its
            // own site — pushDiag dedupes).
          }
          return false;
        })();
        if (classified) continue;
        // `const f = <T>(x: T) => x` at file scope: a generic function
        // value binding — no global exists (the binding is never read;
        // calls and pinned references monomorphize against the
        // initializer like a generic function declaration, registered
        // HERE so hoisted function bodies and cross-module references
        // resolve it). Non-qualifying shapes (reassigned bindings) fence
        // by name; the statement lowering skips (or re-fences — pushDiag
        // dedupes) by the same test.
        {
          const gfnNode = bindingGenericFnNodeOf(decl) ?? bindingContextualGenericFnNodeOf(L, decl);
          if (gfnNode) {
            try {
              bindingGenericFnInfoOf(L, decl, gfnNode);
            } catch (e) {
              if (!(e instanceof PoisonError)) throw e;
            }
            continue;
          }
        }
        // `const h = id` at file scope — an ALIAS of a generic function:
        // registers the target's info under the alias's symbol (no global
        // exists; the binding is never read). Aliases resolve in
        // declaration order, so a chain (`const h2 = h`) registers link by
        // link; an unresolved target falls through to the ordinary global
        // registration and its fences.
        {
          let aliased = false;
          try {
            aliased = bindingGenericFnAliasInfoOf(L, decl) !== null;
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            aliased = true; // fenced by name — no global either way
          }
          if (aliased) continue;
        }
        // `const f = (x) => ...` at file scope of an npm-static JS file
        // whose params are implicit-any: the implicit-monomorphization
        // twin of the generic binding above — no global exists; calls and
        // value references resolve through genericFnsBySymbol, and the
        // statement lowering skips by the same test.
        {
          const implicitNode = implicitLocalFnNodeOf(L, decl);
          if (implicitNode) {
            implicitLocalFnInfoOf(L, decl, implicitNode);
            continue;
          }
        }
        // `const M = (Base: Ctor) => class extends Base {…}` — a
        // NON-generic mixin function binding (generic ones took the
        // branch above): no global exists — calls instantiate the class
        // inside per site (lower-mixins.ts); the statement lowering skips
        // by the same test.
        if (isMixinFnBinding(L, decl)) continue;
        // `const Thing1 = Tagged(Derived)` — a mixin RESULT binding: the
        // binding provably holds that one call's class object forever
        // (const), so it registers like a class declaration
        // (classBySymbol) HERE — before any body lowers — and every
        // downstream path (new, statics, extends, instanceof, reads)
        // answers directly. No global exists; the statement lowering
        // skips by the same test. A poisoned instantiation reported its
        // own diagnostics — the binding registers nothing and use sites
        // fence per reference.
        if (ts.isIdentifier(decl.name) && decl.initializer !== undefined && isConst) {
          let init: ts.Expression = decl.initializer;
          while (ts.isParenthesizedExpression(init)) init = init.expression;
          if (ts.isCallExpression(init)) {
            const bindSym = L.checker.getSymbolAtLocation(decl.name);
            try {
              if (mixinResultBindingClassOf(L, bindSym)) continue;
            } catch (e) {
              if (!(e instanceof PoisonError)) throw e;
              continue;
            }
          }
        }
        // `const execFileAsync = promisify(execFile)` at file scope: no
        // global exists (the promisified function value never does) — the
        // symbol registers HERE, before any use site can lower, and the
        // statement lowering skips the declaration by the same check. A
        // bad promisify target reports here (recorded once; the statement
        // lowering poisons too, like every collectGlobals failure).
        if (ts.isIdentifier(decl.name) && decl.initializer && isPromisifyCall(L, decl.initializer)) {
          // ...unless the decl hook DECLINES it. A promisify target whose
          // lowering is a VALUE (crypto.diffieHellman) registers no symbol
          // and emits a real closure, so the binding needs its global like
          // any other const; skipping registration left every use reading
          // 'a binding form with no lowering'. The statement lowering makes
          // the same call and returns null only when it answers true.
          let claimed = true;
          try {
            claimed = L.promisifiedExecFileDecl(decl.name, decl.initializer);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
          }
          if (claimed) continue;
        }
        // `const inspect = require("util").inspect` at file scope: a
        // named import in const clothing (builtinImportOf resolves uses)
        // — no global storage; the statement lowering skips it by the
        // same test.
        if (builtinMemberRequireDecl(decl.name, decl.initializer)) continue;
        // `const require = createRequire(import.meta.url)` at file scope:
        // compile-time plumbing — no global storage; the statement
        // lowering skips it by the same test.
        if (isConst && createRequireBindingDecl(L, decl.name, decl.initializer)) continue;
        // `const FastBuffer = Buffer[Symbol.species]`: the Buffer class under
        // another name — no storage (lowerFastBufferNew serves its uses).
        if (isConst && bufferSpeciesAliasDecl(L, decl.name, decl.initializer)) continue;
        // `const fs = require("node:fs")` through that binding at file
        // scope — a namespace import in const clothing, same story.
        if (isConst && createRequireNamespaceDecl(L, decl.name, decl.initializer)) continue;
        if (builtinNamespaceCastAliasOf(L, decl.name, decl.initializer) !== null) continue;
        // `var hasOwnProperty = Object.prototype.hasOwnProperty` at file
        // scope: compile-time plumbing, no global storage; the statement
        // lowering skips it by the same test.
        if (hasOwnPropertyAliasDecl(L, decl.name, decl.initializer)) continue;
        // `const { createSign } = crypto` over a builtin NAMESPACE binding
        // at file scope: alias plumbing like the destructured-require form
        // — no storage (the statement lowering skips by the same test).
        if (builtinNamespaceDestructureModuleOf(L, decl) !== null) continue;
        // `const { NGHTTP2_CANCEL } = http2.constants` at file scope: a
        // destructure over the baked constants table — alias plumbing, no
        // global storage (the statement lowering skips it by the same
        // test).
        if (L.builtinConstantsDestructureDecl(decl.name, decl.initializer)) continue;
        if (enumAliasSymbolOf(L, decl.name, decl.initializer) !== null || enumDestructureDecl(L, decl.name, decl.initializer)) continue;
        // A served STATIC-tier `const ... = await import("./m.ts")` at
        // file scope: alias plumbing too — the bindings name the
        // exporter's own symbols, so no global storage (the statement
        // lowering skips it by the same test, dynImportBindingDeclOf).
        if (isConst && dynImportBindingDepOf(L, decl) !== null) continue;
        // `const p = await import("node:path")` at file scope: a builtin namespace alias, no global storage (the statement lowering skips it by the same test).
        if (isConst && builtinImportAwaitSpecOf(decl) !== null) continue;
        // `const Writable = stream.Writable` at file scope: a stream
        // class through the namespace binding — alias plumbing, no
        // global storage (the statement lowering skips it by the same
        // test).
        if (isConst && streamClassAliasDecl(L, decl.name, decl.initializer)) continue;
        // `const process = globalThis.process` at file scope: a stdlib-
        // global snapshot — alias plumbing, no global storage (see
        // stdlibGlobalAliasDecl; the statement lowering skips it by the
        // same test).
        if (isConst && stdlibGlobalAliasDecl(L, decl.name, decl.initializer)) continue;
        // Destructuring declarations register EVERY bound identifier (the
        // desugar in the init function assigns the pre-registered globals,
        // exactly like plain declarations).
        for (const nameNode of boundIdentifiersOf(decl.name)) {
          try {
            // A JS file-scope evolving ARRAY (`const mustCallChecks = [];`
            // — test/common's exit-accounting ledger): the strict type
            // (any[]) has no mapping, but the VALUE is the dyn array the
            // literal builds (lowerArrayLiteral's JS fallback) — register
            // a checked-dynamic global so separately-declared function
            // bodies (runCallChecks, _mustCallInner) reach the SAME
            // storage instead of fencing per reference. Identifier
            // declarations only: a destructured array literal binds its
            // pieces, not the array.
            // The EMPTY literal whose element type is the uninhabited never (the f64 slot) is the same evolving array (lowerVarDecl's rule for a
            // function-local one): the program pushes and passes arrays of anything into it, and a typed slot would copy it at the first crossing
            // into a `string[]` parameter, so a later push landed in the copy.
            const emptyEvolving =
              isJsSourceFile(sf) && ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.initializer !== undefined && ts.isArrayLiteralExpression(decl.initializer) && decl.initializer.elements.length === 0 &&
              L.checker.isArrayType(L.typeOf(nameNode)) &&
              ((L.checker.getTypeArguments(L.typeOf(nameNode) as ts.TypeReference)[0]?.flags ?? 0) & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0;
            if (
              isJsSourceFile(sf) && (!L.mapTypeOf(L.typeOf(nameNode)) || emptyEvolving) &&
              ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.initializer !== undefined && ts.isArrayLiteralExpression(decl.initializer)
            ) {
              const symbol = L.checker.getSymbolAtLocation(nameNode);
              if (symbol) {
                const g: IrGlobal = { id: `%g.${tag}${nameNode.text}`, name: nameNode.text, type: (emptyEvolving ? evolvingArrayTypedSlot(L, decl) : null) ?? DYN, mutable: isLet };
                L.globalsBySymbol.set(symbol, g);
                L.globalsList.push(g);
                if (g.type.kind === "dyn") noteEvolvingDynArray(L, decl);
                // The dyn slot's NULL is a trap, not a value — see the
                // object-literal branch below.
                if (g.mutable) noteVarGlobalEntryInit(L, sf, g);
              }
              continue;
            }
            // A JS file-scope OBJECT LITERAL (`const input = { foo: 'bar' }`
            // — the Node-suite trace-context idiom): JS object identity is
            // the literal's contract — the SAME object flows into untyped
            // callees, gets stamped by them, and is compared back against
            // the binding (assert.strictEqual(found, input)). A static
            // record global would re-box at every dyn crossing and lose
            // that identity, so the binding holds the dyn object itself.
            // Gated to literals that are PURE DATA WRITTEN INLINE — every
            // property a non-computed PropertyAssignment whose value is
            // dyn-representable (unmappable member types are the checked-dynamic tree
            // fallback's own case) — so shorthand aggregates (test/common's
            // export object: alias plumbing importers resolve THROUGH),
            // spreads, accessors, and literals holding unconvertible typed
            // values (a Map member) keep their static/alias stories.
            if (
              isJsSourceFile(sf) &&
              ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.initializer !== undefined && ts.isObjectLiteralExpression(decl.initializer) &&
              decl.initializer.properties.every((p) => {
                // A METHOD is a function-valued member like `a: function () {}`
                // (a dispatch table: `const makeSelector = { RR() {...} }`);
                // lowering the literal boxes it, and a `this`/`super` body
                // fences itself there.
                // Only where the binding is annotated `any` (the dispatch-table
                // desugar writes that): a method-bearing literal the author left
                // typed keeps its static record.
                if (
                  ts.isMethodDeclaration(p) && p.body !== undefined && !ts.isComputedPropertyName(p.name) &&
                  (L.typeOf(nameNode).flags & ts.TypeFlags.Any) !== 0
                ) return true;
                // A COMPUTED key that folds to one property name at compile time (`[RESP_TYPES.SET]` over a const table of
                // literal types, ioredis's type-mapping tables) is a written-inline key like any other.
                if (!ts.isPropertyAssignment(p)) return false;
                if (ts.isComputedPropertyName(p.name) && L.foldedStringKeyOf(p.name.expression) === null) return false;
                const mt = L.mapTypeOf(L.typeOf(p.initializer));
                // A class value does not make the literal a dyn global (it did not before class values boxed into dyn):
                // the static record keeps its class-valued members.
                if (mt !== null && mt.kind === "classval") return false;
                CLASSVAL_DYN.off++;
                try {
                  return mt === null || mt.kind === "dyn" ||
                    canConvertToDyn(mt, (id) => L.shapes.get(id), (id) => L.unions.get(id));
                } finally {
                  CLASSVAL_DYN.off--;
                }
              })
            ) {
              const symbol = L.checker.getSymbolAtLocation(nameNode);
              if (symbol && !L.globalsBySymbol.has(symbol)) {
                const g: IrGlobal = { id: `%g.${tag}${nameNode.text}`, name: nameNode.text, type: DYN, mutable: isLet };
                L.globalsBySymbol.set(symbol, g);
                L.globalsList.push(g);
                // A dyn slot's NULL is a trap, not a value: a function
                // created above this declarator reads it before the init
                // body assigns, so the entry init must plant the dyn
                // undefined first — the any-residue branch's rule below,
                // and Node's own answer for a `var`.
                if (g.mutable) noteVarGlobalEntryInit(L, sf, g);
              }
              continue;
            }
            // A JS file-scope ANY-RESIDUE binding whose VALUE provably
            // lives in the checked-dynamic tree: no initializer (`let catchWarning;` —
            // test/common's warning ledger), a unit initializer (`let
            // localhostIPv4 = null;` — the lazy-cache idiom), or an
            // initializer whose own checker type is `any` (`const handler
            // = common.mustCall(cb)` — a dyn call result). Register a
            // checked-dynamic global (the evolving-array precedent above)
            // so separately-declared functions and getters reach the SAME
            // storage instead of fencing per reference. Typed-but-
            // unmappable initializers (`new Set(...)` — a real Set the
            // decl keeps as an %init local) stay OUT: forcing those into
            // the checked-dynamic tree would trade their working typed representation for
            // fences.
            if (
              isJsSourceFile(sf) && !L.mapTypeOf(L.typeOf(nameNode)) &&
              ts.isIdentifier(decl.name) && nameNode === decl.name &&
              jsDynHoldableInitializer(L, decl.initializer) &&
              dynFallbackType(L, nameNode, L.typeOf(nameNode))?.kind === "dyn"
            ) {
              const symbol = L.checker.getSymbolAtLocation(nameNode);
              if (symbol && !L.globalsBySymbol.has(symbol)) {
                const g: IrGlobal = { id: `%g.${tag}${nsPrefix}${nameNode.text}`, name: nameNode.text, type: DYN, mutable: isLet };
                L.globalsBySymbol.set(symbol, g);
                L.globalsList.push(g);
                // Mutable dyn globals hold the dyn undefined from module
                // entry (the main path's rule below): a closure called
                // above the declaration reads undefined instead of
                // faulting on NULL.
                if (g.mutable) noteVarGlobalEntryInit(L, sf, g);
              }
              continue;
            }
            // A JS file-scope object literal carrying GET accessors whose
            // strict type has no mapping (the doc-printer root-indent
            // shape — a self-referential getter): the literal builds
            // ISLAND-NATIVE (the getter defines through the engine), so
            // the binding holds the HANDLE — a jsval global, so exports
            // and separately-declared functions reach the same engine
            // object.
            if (
              L.dynamic && isJsSourceFile(sf) && !L.mapTypeOf(L.typeOf(nameNode)) &&
              ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.initializer !== undefined && ts.isObjectLiteralExpression(decl.initializer) &&
              decl.initializer.properties.some((p) => ts.isGetAccessorDeclaration(p))
            ) {
              const symbol = L.checker.getSymbolAtLocation(nameNode);
              if (symbol && !L.globalsBySymbol.has(symbol)) {
                const g: IrGlobal = { id: `%g.${tag}${nsPrefix}${nameNode.text}`, name: nameNode.text, type: JSVAL, mutable: isLet };
                L.globalsBySymbol.set(symbol, g);
                L.globalsList.push(g);
              }
              continue;
            }
            // JS declarations whose STRICT type has no mapping register no
            // global at all: the declaration lowers as an %init-body LOCAL
            // whose type adopts the initializer's (lowerVarDecl's JS
            // rule — `new Set([...tokens])` becomes a real Set<string>),
            // and closures created in the init body capture it normally.
            // References from separately-declared functions cascade to
            // their own per-site runtime fences.
            //
            // ONE exception, and it is the whole of esbuild's `__commonJS`
            // preamble: `var o = Object.getOwnPropertyNames` — the builtin
            // in VALUE position. Its DECLARED type `(o: any) => string[]`
            // maps nowhere, but its VALUE does: the lifted closure over
            // the same runtime walk the CALL form uses
            // (objectStaticFnValueOf). Without storage the declaration is
            // an %init-body local, and the memoizing thunk that reads it
            // is a MONOMORPHIZED instance that takes no captures — so the
            // reference fences a second time on a capture it cannot
            // thread. The slot's type comes off the lift, exactly like the
            // handle/cast-class overrides below take theirs off the
            // initializer.
            const objFnValueT =
              ts.isIdentifier(decl.name) && nameNode === decl.name
                ? (objectStaticFnValueDeclType(L, decl.initializer) ??
                  // `const dh = diffieHellman` at file scope, the same
                  // story: under real @types/node the DECLARED type is an
                  // overload set that maps nowhere while the VALUE is the
                  // lifted key.dh closure. Without a slot the binding
                  // fences on its type here, which is why 2717 was green
                  // in the corpus's fallback world and red in the world
                  // every real project (zapo included) compiles in.
                  diffieHellmanFnValueDeclType(L, decl.initializer) ??
                  // `const f = fetch` at FILE scope — the same story once
                  // more, for a plain global builtin in value position.
                  // See lower-fnvalue.ts; lowerVarDecl carries the
                  // function-scope twin of this arm.
                  builtinFnValueDeclType(L, decl) ??
                  // `const st = setTimeout` at file scope: the timer global's
                  // overloaded declared type maps nowhere; the slot is the dyn
                  // function value (timerGlobalDeclType).
                  timerGlobalDeclType(L, decl.initializer) ??
                  // `const r = require` at file scope: NodeRequire maps
                  // nowhere, so without a slot the binding would fence on
                  // its own declared type and lose the identity the value
                  // form exists to keep.
                  requireFnValueDeclType(L, decl))
                : null;
            // ...EXCEPT a function LITERAL whose strict type is the pure
            // single-signature `(x: any) => any` shape (`const fst = (x) =>
            // x` — unannotated params): the value is a closure, so a hoisted
            // function declaration that reads the binding needs the slot the
            // checked-dynamic fallback type (irTypeOf: func over dyn pieces)
            // gives it. Without a global the read had nothing to bind.
            // ...and the SECOND exception: an untyped `new Map()` / `new Set()` /
            // `new WeakMap()` / `new WeakSet()` const (the module-level cache every JS
            // package keeps and its hoisted functions read). The slot is what the
            // initializer's own lowering produces — the use-inferred typed container
            // when the binding's uses fix its key and value types (the same
            // inference the `new` expression runs), the dyn-flavored container
            // otherwise — so a hoisted function reads the global the init assigns.
            const containerT = untypedContainerGlobalType(L, sf, decl, nameNode);
            // The fill-proven `new Array(n)` arm (moduleFillArrayGlobalType): the
            // binding gets a real slot when no read can run before its initializer.
            const fillArrayT = moduleFillArrayGlobalType(L, sf, decl, nameNode);
            if (
              isJsSourceFile(sf) && objFnValueT === null && containerT === null && fillArrayT === null &&
              !L.mapTypeOf(L.typeOf(nameNode)) && !jsFnLiteralSlot(L, decl, nameNode)
            ) continue;
            if (objFnValueT !== null && process.env["SCRIPTC_OBJFNVALUE_WHY"] !== undefined) {
              console.error(`[objfnvalue] global ${locOf(nameNode).file}:${locOf(nameNode).start} ${nameNode.text}`);
            }
            // `var p1 = import("./m")` at file scope: the global holds the
            // island promise/handle — the import expression's only
            // production — whatever the checker's namespace type mapped to
            // (lowerVarDecl's rule at module scope; the init body assigns
            // it).
            const handleT =
              L.dynamic && ts.isIdentifier(decl.name) && nameNode === decl.name
                ? (importCallHandleType(decl.initializer) ??
                  // An unchecked-overload call result stores the handle,
                  // exactly the local rule (uncheckedOverloadHandleCall).
                  (uncheckedOverloadHandleCall(L, decl.initializer) ? JSVAL : null))
                : null;
            // `export const C = Impl as unknown as CCtor` — a class
            // published behind a construct-signature interface. The
            // binding's DECLARED type is that interface, which maps
            // nowhere; the VALUE is the class's static side, exactly what
            // `const Alias = Impl` stores. The cast is erasure, so the
            // global slot takes the class value and `new C()` resolves
            // (constructedClassInfoOf) like any declared class.
            const castClass =
              ts.isIdentifier(decl.name) && nameNode === decl.name
                ? castAliasedClassRefOf(L, decl)
                : null;
            // `const id = attrs.id` at file scope: the keyed-read binding
            // rule (keyedReadGlobalIsDyn), the same answer its
            // function-scope twin gets in lowerVarDecl.
            // ... and the COMPOSITE twin beside it (keyedReadGlobalArmedType):
            // a width the dyn rule refuses takes the undefined-armed union
            // instead, which is what lets the file-scope declaration answer
            // undefined the way its function-scope twin already does. The
            // two predicates partition on width, so at most one fires.
            const keyedReadT =
              ts.isIdentifier(decl.name) && nameNode === decl.name
                ? keyedReadGlobalIsDyn(L, decl)
                  ? DYN
                  : keyedReadGlobalArmedType(L, decl)
                : null;
            // A JS function LITERAL whose rest parameter binds the ENGINE's
            // own arguments array (paramShape's islandRest, --dynamic only):
            // the value takes ONE island argument while tsc spells the rest
            // `any[]`, which maps to an `(any[]) => any` slot. No conversion
            // between the two exists — the slot would demand a static array
            // the engine value never receives — and the VALUE is the truth,
            // the file-scope face of lowerVarDecl's rule. Without it the
            // `(...args) => f(...args)` forwarding idiom was refused at its
            // own declaration.
            const islandRestT =
              ts.isIdentifier(decl.name) && nameNode === decl.name && decl.initializer !== undefined
                ? islandRestSlotType(L, decl.initializer, L.mapTypeOf(L.typeOf(nameNode)))
                : null;
            // ...but NOT where the annotation is a record the class's
            // STATIC side can serve. castAliasedClassRefOf answers for any
            // const whose initializer is a bare class identifier and never
            // looks at the annotation, so `const f: ShapeFactory = Shape`
            // — a plain interface matched by the statics, which
            // classStaticsProjection is built for and whose own doc
            // comment names this exact spelling — took the classval slot
            // and made that projection unreachable; `f.create()` then
            // fenced on a classval receiver. A CONSTRUCT-signature
            // interface maps to a FUNC, never a record, so the shape this
            // arm exists for is untouched, and a class whose statics
            // cannot serve the record keeps the classval slot too, because
            // the projection declines and this reads null.
            const castClassT =
              castClass === null
                ? null
                : (() => {
                    const want = L.mapTypeOf(L.typeOf(nameNode));
                    if (
                      want?.kind === "record" &&
                      L.classStaticsProjection(castClass.def.name, want.shapeId, locOf(nameNode)) !== null
                    ) {
                      return null;
                    }
                    return { kind: "classval", className: castClass.def.name } as IrType;
                  })();
            let type =
              fillArrayT ??
              handleT ??
              containerT ??
              castClassT ??
              objFnValueT ??
              keyedReadT ??
              islandRestT ??
              (!L.dynamic && !isJsSourceFile(sf) && ts.isIdentifier(decl.name) && nameNode === decl.name ? fileEvolvedArraySlot(L, decl) : null) ??
              L.irTypeOf(nameNode);
            // An evolving-`any` array's DERIVED file-scope binding under
            // --dynamic (`const kept = fns.filter(...)` where `fns`
            // registered array<jsval> at its `any[]` declaration): the
            // receiver-type-preserving methods answer the receiver's
            // handle-element array, while tsc's evolving-array analysis
            // spells the pushed element type here — the value's element
            // type is the truth, so the global slot takes the handle-
            // element array (lowerVarDecl's adoption, the file-scope
            // face). Annotated declarations keep the validated-boundary
            // fence.
            if (
              L.dynamic && ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.type === undefined && decl.initializer !== undefined &&
              type.kind === "array" && type.elem.kind !== "jsval" &&
              handleArrayPreservingCall(L, decl.initializer)
            ) {
              type = arrayOf(JSVAL);
            }
            // `const r: Repo = new MemRepo()` over an all-generic-method
            // interface: the binding keeps the initializer's CLASS
            // representation (the record shape maps empty and the width
            // copy would drop the class the generic-method calls
            // monomorphize against) — see genericIfaceBindingKeepsClass.
            if (
              type.kind === "record" && ts.isIdentifier(decl.name) && nameNode === decl.name &&
              genericIfaceBindingKeepsClass(L, decl, type)
            ) {
              const initT = L.mapTypeOf(L.typeOf(decl.initializer!));
              if (initT?.kind === "object") type = initT;
            }
            // The same reasoning with the members SPELLED OUT (`const c =
            // new WaClient(...)` where the construct signature returns the
            // interface, or an explicit `const x: Iface = new Impl()`): a
            // class instance has no record representation to width-coerce
            // INTO — the assignment fences today — and in JS the binding
            // simply IS the instance. tsc proved the instance satisfies
            // the annotation, so the slot keeps the class and member reads
            // resolve as the class's own.
            //
            // A `let` the declaring file never writes rests on the SAME
            // proof and takes the same route: the only reason to refuse a
            // reassignable binding is that a later assignment could name an
            // unrelated class, and bindingHoldsItsInitializer is the proof
            // that no later assignment exists. Splitting the two spellings
            // here would rebuild the very asymmetry this arm removed.
            if (
              type.kind === "record" && ts.isIdentifier(decl.name) && nameNode === decl.name &&
              decl.initializer !== undefined && bindingHoldsItsInitializer(L, decl)
            ) {
              const isLetDecl0 = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0;
              const letOff = isLetDecl0 && process.env["SCRIPTC_ADOPT_LET_OFF"] !== undefined;
              const built = constructedClassInfoOf(L, decl.initializer);
              if (built) {
                if (process.env["SCRIPTC_ADOPT_WHY"] !== undefined && isLetDecl0) {
                  console.error(`[adoptwhy-let] ${locOf(nameNode).file}:${locOf(nameNode).start} ${nameNode.text}: record -> object:${built.def.name}`);
                }
                if (!letOff) type = { kind: "object", className: built.def.name };
              }
              else {
                // The same rule for the two spellings whose value is an
                // EXISTING instance rather than a fresh one: `const v:
                // Iface = live` and `const v = live as unknown as { … }`.
                // A block-scoped const already keeps the instance for both
                // (lowerVarDecl's adoption arm reads the LOWERED
                // initializer, and both spellings lower to the object), so
                // without this the same declaration means two different
                // things at the two scopes — and the file-scope answer is
                // the wrong one: the record slot COPIES at the assignment,
                // so a mutation made through the class after the binding
                // exists is invisible through it, and a write through the
                // binding never reaches the object. Node has one object.
                const adopted = adoptedInstanceClassOf(L, decl);
                if (adopted !== null) {
                  if (process.env["SCRIPTC_ADOPT_WHY"] !== undefined) {
                    console.error(`[adoptwhy${isLetDecl0 ? "-let" : ""}] ${locOf(nameNode).file}:${locOf(nameNode).start} ${nameNode.text}: record -> object:${adopted}`);
                  }
                  if (!letOff) type = { kind: "object", className: adopted };
                }
              }
            }
            // ...and the DYN face of the same rule, for the value one
            // representation over: `const a = ns` where `ns` is the JS
            // file-scope object literal that already holds the dyn object
            // (the object-literal branch above exists so the literal keeps
            // JS's identity — this is where that identity was lost again,
            // one declaration along). A record slot COPIES at the
            // assignment, so `a === ns` was false and neither side saw the
            // other's writes. See dynAliasBindingIsDyn.
            if (
              type.kind === "record" && ts.isIdentifier(decl.name) && nameNode === decl.name &&
              dynAliasBindingIsDyn(L, decl)
            ) {
              if (process.env["SCRIPTC_ADOPT_WHY"] !== undefined) {
                console.error(`[adoptwhy-dynalias] ${locOf(nameNode).file}:${locOf(nameNode).start} ${nameNode.text}: record -> dyn`);
              }
              type = DYN;
            }
            if (ts.isIdentifier(decl.name) && nameNode === decl.name) {
              if (aliasesEvolvingDynArray(L, decl)) type = DYN;
              if (type.kind === "dyn") noteEvolvingDynArray(L, decl);
            }
            // A file-scope PATTERN over an ISLAND-bound source (`export
            // let { toString } = 1;` — the engine reads the wrapper's
            // prototype member): the bound value follows the island
            // property-read rule, so the global slot must too — declared
            // primitives exit eagerly to their static type, everything
            // else stores the HANDLE (a func-typed slot could never take
            // the engine value the desugar assigns).
            if (L.dynamic && !ts.isIdentifier(decl.name) && decl.initializer !== undefined) {
              const srcT = L.mapTypeOf(L.typeOf(decl.initializer));
              const island =
                srcT !== null &&
                (srcT.kind === "jsval" || srcT.kind === "f64" || srcT.kind === "bool" ||
                  srcT.kind === "string" || isUnitType(srcT));
              if (island && type.kind !== "f64" && type.kind !== "bool" && type.kind !== "string") {
                type = JSVAL;
              }
            }
            // File-scope unit-only bindings (`var x: undefined`, `const
            // y: void = undefined`) ride the unit-only union, exactly
            // like function-scope locals (lowerVarDecl's rule).
            if (type.kind === "void" && isUnitOnlyTsType(L.typeOf(nameNode))) {
              type = unitOnlyUnion(L.unions);
            }
            if (type.kind === "void") L.badType(nameNode, L.typeOf(nameNode));
            // A JS file-scope FUNCTION binding whose unannotated return
            // infers a record (`const wrapped = function () { return
            // expectedResult; }`): the closure VALUE lowers with a dyn
            // return (declaredReturnType's record twin — JS object
            // literals are dyn values, and a record return would copy
            // identity away), so the binding's slot must agree or an
            // adapter would re-copy at the assignment.
            if (
              isJsSourceFile(sf) &&
              type.kind === "func" &&
              type.ret.kind === "record" &&
              decl.initializer !== undefined &&
              (ts.isFunctionExpression(decl.initializer) || ts.isArrowFunction(decl.initializer)) &&
              decl.initializer.type === undefined &&
              type.params.every((pt) => pt.kind === "dyn")
            ) {
              type = { ...type, ret: DYN };
            }
            // A file-scope JS `let x = {}`: the same checked-dynamic rule
            // lowerVarDecl applies to locals — TS's empty-object-literal
            // type admits ANY later non-nullish assignment, so the static
            // empty struct cannot hold the binding's future — the evolved
            // spelling (expando-inferred fields over an empty literal)
            // included.
            if (isLet && type.kind === "record" && isJsSourceFile(sf)) {
              const shape = L.shapes.get(type.shapeId);
              if (
                shape && !shape.indexValue && !shape.tuple &&
                (shape.fields.length === 0 || jsEvolvingObjectLiteralInit(decl))
              ) {
                type = DYN;
              }
            }
            // A JS file-scope `let` widened to checked-dynamic (jsLetWidened:
            // `let ms = 0; ms = str` at module scope): the same rule the
            // function-local declaration takes (lower-stmts).
            if ((isLet && jsLetWidened(L, decl)) || jsWidenedCallBinding(L, decl)) type = DYN;
            // `const f = x.m` of a replaceable method holds the read's actual value, a checked-dynamic one (lowerVarDecl's rule).
            if (decl.initializer !== undefined && type.kind === "func" && isShadowableMethodRead(L, decl.initializer)) type = DYN;
            // A const LOOKUP TABLE: `export const T = ['a', 'b'] as const`
            // (an Object.freeze wrapper included). The declared type is a
            // uniform tuple, so the global would hold a fixed-shape record
            // and `T[i]` with a computed index would have no slot to read —
            // but the value IS an array, and with one shared element type
            // the two describe the same thing. Deciding it HERE is what
            // makes the initializer lower as an array: the statement path
            // lowers the initializer against the global's registered type.
            {
              const asTable = isLet ? null : uniformTupleArrayExpectation(L, decl);
              if (asTable && type.kind === "record") type = asTable;
            }
            // A `.d.ts`/`.js` twin keeps the `.js` value at its OWN inferred
            // shape here (the generated `.d.ts` spells tuples where the JS
            // literal infers arrays, so forcing the declared shape fences the
            // initializer). Consumers reading the binding through the
            // declaration reconcile at the use site instead: globalOf bridges
            // the read to this global, and the value-shape-dispatch surfaces
            // (Object.keys, keyed reads) walk the shape the value carries.
            const symbol = L.checker.getSymbolAtLocation(nameNode);
            // Merged `var` redeclarations (`var y = 1; ...; var y = 2;` —
            // one symbol) register exactly one global; later declarations
            // are plain assignments.
            if (!symbol || L.globalsBySymbol.has(symbol)) continue;
            // `let g!: T` at file scope: widened to `T | undefined` and planted
            // with the undefined arm at module entry (bangWidens), so a read
            // before the first assignment answers Node's undefined.
            const bangT = ts.isIdentifier(decl.name) && nameNode === decl.name
              ? (L.bangWidens(decl, type, locOf(decl)) ?? L.lyingBindWidens(decl, type))
              : ts.isBindingElement(nameNode.parent) ? L.lyingElementWidens(nameNode.parent, type) : null;
            const window = bangT !== null ? { type: bangT, tdz: false } : preDeclarationSlot(L, sf, symbol, nameNode, decl, type);
            type = window.type;
            // `var parseLine = module.exports.parseLine = function () {}` binds a
            // variable that shares its name with the export member's own global:
            // two slots (the export's typed closure, this binding's window slot),
            // so two ids.
            const sharesExportName = decl.initializer !== undefined && initReadsExportsMember(
              (() => { let e: ts.Expression = decl.initializer!; while (ts.isParenthesizedExpression(e)) e = e.expression; return e; })(),
            );
            const g: IrGlobal = {
              id: `%g.${tag}${nsPrefix}${nameNode.text}${sharesExportName ? "%var" : ""}`,
              name: nameNode.text,
              type,
              mutable: isLet,
              ...(isLet ? {} : { fixed: true as const }),
              ...(window.tdz ? { tdz: true as const } : {}),
            };
            L.globalsBySymbol.set(symbol, g);
            L.globalsList.push(g);
            if (bangT === null) registerAbsentGlobal(L, decl, g, symbol);
            // The file-scope face of lowerVarDecl's class PIN: an
            // immutable global the cast-alias rule just pinned to
            // `classval:C` holds C's class object and nothing else —
            // castAliasedClassRefOf already proved const-ness and a
            // direct (cast-peeled) class reference to get here. Recorded
            // so reads of it satisfy the construct-thunk sites' "provably
            // this class" gate (pinnedClassValueOf). This is the shape
            // zapo's `export const WaMobileTcpSocketCtor:
            // RawWebSocketConstructor = WaMobileTcpSocket` takes.
            if (
              castClass !== null && !g.mutable &&
              g.type.kind === "classval" && g.type.className === castClass.def.name
            ) {
              L.globalClassPins.set(g.id, castClass.def.name);
              if (process.env["SCRIPTC_CLASSPIN_WHY"] !== undefined) {
                console.error(`[classpin] global ${locOf(nameNode).file}:${locOf(nameNode).start} ${g.id} -> ${castClass.def.name}`);
              }
            }
            // Mutable checked-dynamic LET globals ride the same entry
            // init: a closure called above the declaration statement
            // reads the dyn undefined instead of faulting on NULL — the
            // dyn face of let's documented pre-declaration window (Node
            // throws the TDZ ReferenceError there).
            if (isVarDeclared(decl) || (g.type.kind === "dyn" && g.mutable) || bangT !== null) {
              noteVarGlobalEntryInit(L, sf, g);
            }
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            // diagnostic already recorded; lowering the statement poisons
            // too.
          }
        }
      }
    }
  }

/** `module.exports.name` / `exports.name` read as an initializer. */
function initReadsExportsMember(init: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(init) && !init.questionDotToken &&
    (isModuleExportsAccess(init.expression as ts.Expression) ||
      (ts.isIdentifier(init.expression) && init.expression.text === "exports"))
  );
}

/** A JS file-scope binding of an arrow / function expression whose strict
 * type does not map but whose checked-dynamic fallback is a FUNC (an
 * unannotated-parameter literal): it keeps a typed global slot. */
/** True when a top-level statement of `sf` is `module.exports = <name>` (the bare
 * identifier, optionally parenthesised): the file's export IS this binding. */
function wholeExportsIdentifier(sf: ts.SourceFile, name: string): boolean {
  for (const stmt of sf.statements) {
    const assign = cjsWholeExportAssignmentOf(stmt);
    if (assign === null) continue;
    let r: ts.Expression = assign.right;
    while (ts.isParenthesizedExpression(r)) r = r.expression;
    if (ts.isIdentifier(r) && r.text === name) return true;
  }
  return false;
}

function jsFnLiteralSlot(L: Lowerer, decl: ts.VariableDeclaration, nameNode: ts.Identifier): boolean {
  if (!ts.isIdentifier(decl.name) || nameNode !== decl.name || decl.initializer === undefined) return false;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  // `var parseLine = module.exports.parseLine = function () {}` (desugared to the
  // export write followed by this read): the binding holds the exported
  // function, so it keeps a typed global slot exactly as the literal would.
  if (initReadsExportsMember(init)) {
    const k = dynFallbackType(L, nameNode, L.typeOf(nameNode))?.kind;
    return k === "func";
  }
  if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) return false;
  // A factory (it RETURNS a function literal: `wrap = (fn) => (a, b) => ...`)
  // keeps the dyn lane: its results are listener/callback values the typed
  // closure adapters have no signature for (events' `ee.once(name, wrapped)`).
  {
    const peel = (e: ts.Expression): ts.Expression => {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      return e;
    };
    const isFnLit = (e: ts.Expression): boolean => {
      const p = peel(e);
      return ts.isArrowFunction(p) || ts.isFunctionExpression(p);
    };
    if (init.body !== undefined) {
      if (!ts.isBlock(init.body)) {
        if (isFnLit(init.body) && !wholeExportsIdentifier(nameNode.getSourceFile(), nameNode.text)) return false;
      } else {
        let factory = false;
        const walk = (n: ts.Node): void => {
          ts.forEachChild(n, (c) => {
            if (factory || ts.isFunctionLike(c)) return;
            if (ts.isReturnStatement(c) && c.expression !== undefined && isFnLit(c.expression)) factory = true;
            walk(c);
          });
        };
        walk(init.body);
        // EXCEPT a factory the file exports WHOLE (`module.exports = name`):
        // importers resolve their alias to this binding's slot, and the dyn
        // lane has none, so the importer's call refused at its own site
        // (bindform2: a cross-module curried export). Its typed fallback
        // (func over dyn pieces) is the slot an importer calls through.
        if (factory && !wholeExportsIdentifier(nameNode.getSourceFile(), nameNode.text)) return false;
      }
    }
  }
  const k = dynFallbackType(L, nameNode, L.typeOf(nameNode))?.kind;
  return k === "func" || k === "dyn";
}

/** True iff this initializer's VALUE is a jsval-element array from a
   * module global already registered as one (the evolving-`any` binding
   * under --dynamic): the global itself, or a receiver-TYPE-PRESERVING
   * array-method call chain over it (filter/slice/splice/concat — each
   * answers the receiver's own array type). Registration runs in source
   * order, so the root's global — declared above, TDZ-guaranteed — is
   * already in the table. */
  function handleArrayPreservingCall(L: Lowerer, e: ts.Expression): boolean {
    const PRESERVING = new Set(["filter", "slice", "splice", "concat"]);
    let cur = e;
    for (;;) {
      while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
      if (
        ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression) &&
        PRESERVING.has(cur.expression.name.text)
      ) {
        cur = cur.expression.expression;
        continue;
      }
      break;
    }
    if (!ts.isIdentifier(cur)) return false;
    const sym = L.checker.getSymbolAtLocation(cur);
    const g = sym ? L.globalsBySymbol.get(sym) : undefined;
    return g?.type.kind === "array" && g.type.elem.kind === "jsval";
  }

/** Slot kinds whose storage is a single pointer, so a NULL slot is an
 * unambiguous "never written" sentinel and the TDZ test costs one compare.
 * The pointer-backed half of lower-stmts.ts's TDZ_KINDS: the scalars there
 * (`f64`, `bool`) only work because a BOXED local can hide a one-element
 * array cell behind the slot, and a module global has no box to hide it
 * in — a zero double is a legitimate value. `dyn` and `jsval` are absent
 * on purpose: those slots already carry a real undefined and take the
 * entry init instead. */
const TDZ_GLOBAL_KINDS = new Set<IrType["kind"]>([
  "func", "string", "array", "record", "object", "union", "map", "set", "regex", "bytes",
  "child", "childStream", "netServer", "netSocket", "dgramSocket", "testCtx",
]);

/** THE PRE-DECLARATION WINDOW OF A MODULE-SCOPE BINDING — the slot type a
 * module global must take so a read in that window is a value and not a
 * fault, and whether its reads must be TDZ-guarded.
 *
 * A module global's slot is a raw NULL (or a C zero) from program start
 * until the init body reaches its declarator, and a function body created
 * ABOVE the declarator can read it there. Nothing can prove that read does
 * not run — the function's call sites are wherever the program puts them —
 * so the slot has to be honest about holding two states. It was not: a
 * pointer-backed slot handed its NULL straight to a retain, which is a
 * SEGMENTATION FAULT with no diagnostic, and a scalar slot answered its C
 * zero, which is a silent wrong answer. Two answers, one per binding form,
 * both of them Node's own:
 *
 *   * a `var` reads `undefined` there, so the slot WIDENS to
 *     checked-dynamic — predeclareForwardVar's rule (lower-stmts.ts),
 *     which is the FUNCTION-scope face of this exact window, moved to
 *     module scope. The same three gates for the same reasons. JAVASCRIPT
 *     sources only: a TypeScript annotation is a contract the program
 *     wrote, and a JS `var`'s type is inference whose own answer for this
 *     binding IS "value or undefined". STATIC builds only, matching every
 *     other rule that reads the checked-dynamic tree. And only when the
 *     declarator's own value can ENTER the slot, or the widening would
 *     merely move a fence onto the declaration. The caller's entry-init
 *     note then plants the dyn undefined before any body statement: an
 *     early read answers `undefined` exactly as Node does, a later one the
 *     value, and nothing is assumed about WHEN the read runs.
 *
 *   * everything else keeps its slot and takes the TDZ SENTINEL. A
 *     pointer-backed slot's NULL already IS the "never written" state, so
 *     every read tests it and an empty one throws Node's exact catchable
 *     ReferenceError. For a `let`/`const` that is Node verbatim — the
 *     temporal dead zone, and the module-scope face of IrLocal.tdz, which
 *     predeclareForwardCapture explicitly declines to mint here ("MODULE-
 *     scope consts are pre-registered globals"). For the `var` residue the
 *     widening could not take (a TypeScript source, a value with no dyn
 *     representation) it is a LOUD wrong answer where Node says
 *     `undefined` — the same trade predeclareForwardCapture's `let x!: T`
 *     half already makes, and for the same reason: a named catchable throw
 *     is strictly better than the null dereference it replaces.
 *
 * Slots that already carry a real undefined (`dyn`, `jsval`, an
 * undefined-armed union) need neither — unassignedSlotInit answers for
 * them and the entry init plants it. */
function preDeclarationSlot(
  L: Lowerer, sf: ts.SourceFile, symbol: ts.Symbol, nameNode: ts.Identifier,
  decl: ts.VariableDeclaration, type: IrType,
): { type: IrType; tdz: boolean } {
  if (L.unassignedSlotInit(type, locOf(decl)) !== null || type.kind === "dyn") return { type, tdz: false };
  const name = nameNode.text;
  // The two gates carry DIFFERENT burdens of proof, on purpose. Widening
  // changes the slot's REPRESENTATION, so it rests on the tightest
  // evidence there is — the reference is right there, above the
  // declarator, exactly what predeclareForwardVar is handed. The TDZ
  // sentinel changes no correct program's answer (a slot the declarator
  // already filled never trips the test), so it takes the widest evidence
  // available: any read whose function can be ACTIVATED above the
  // declarator, transitively.
  if (
    isVarDeclared(decl) && isJsSourceFile(sf) && !L.dynamic && L.dynConvertible(type) &&
    readAbove(L, sf, symbol, name, decl.getStart(sf))
  ) {
    return { type: DYN, tdz: false };
  }
  if (
    TDZ_GLOBAL_KINDS.has(type.kind) && !isUnitType(type) &&
    readBeforeActivation(L, sf, symbol, name, decl)
  ) {
    return { type, tdz: true };
  }
  return { type, tdz: false };
}

/** Per-source-file index of every identifier by TEXT, in source order.
 * Built once per file on first use: the pre-declaration probe below runs
 * per declarator, and re-walking a bundled megafile for each one would be
 * quadratic. Keyed on the node, so a dropped program drops the index. */
const identifierIndexBySf = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();

export function identifierIndexOf(sf: ts.SourceFile): Map<string, ts.Identifier[]> {
  const cached = identifierIndexBySf.get(sf);
  if (cached) return cached;
  const index = new Map<string, ts.Identifier[]>();
  // ITERATIVE (walkPreorder): a whole-file sweep must survive the
  // pathologically deep trees a recursive forEachChild overflows on —
  // collectNestedVarGlobals walks this way for the same reason.
  ts.walkPreorder(sf, (n) => {
    if (ts.isIdentifier(n)) {
      let list = index.get(n.text);
      if (!list) index.set(n.text, (list = []));
      list.push(n);
    }
    return undefined;
  });
  // Position order, so a scan for "anything above X" can stop at the first
  // identifier that is not.
  for (const list of index.values()) list.sort((a, b) => a.getStart(sf) - b.getStart(sf));
  identifierIndexBySf.set(sf, index);
  return index;
}

/** Every identifier in the file that resolves to `symbol`. Text-keyed
 * first, so the checker is asked only about the handful of identifiers
 * that could possibly match; symbol identity then does the real filtering
 * — a same-named property in `x.later`, a same-named local in another
 * function, and a same-named type all resolve elsewhere. */
function* referencesTo(
  L: Lowerer, sf: ts.SourceFile, symbol: ts.Symbol, name: string,
): Generator<ts.Identifier> {
  const ids = identifierIndexOf(sf).get(name);
  if (ids === undefined) return;
  let perFile = nameGroupsByChecker.get(L.checker);
  if (perFile === undefined) nameGroupsByChecker.set(L.checker, (perFile = new WeakMap()));
  let perName = perFile.get(sf);
  if (perName === undefined) perFile.set(sf, (perName = new Map()));
  let group = perName.get(name);
  if (group === undefined) perName.set(name, (group = { resolved: 0, bySymbol: new Map() }));
  // the identifiers already asked about come from the group, in source order; only a reader that outruns them asks about more
  for (let i = 0; ; i++) {
    let found = group.bySymbol.get(symbol);
    while (found === undefined || i >= found.length) {
      if (group.resolved >= ids.length) return;
      const id = ids[group.resolved]!;
      const own = L.checker.getSymbolAtLocation(id);
      group.resolved++;
      if (own === undefined) continue;
      let list = group.bySymbol.get(own);
      if (list === undefined) group.bySymbol.set(own, (list = []));
      list.push(id);
      if (own === symbol) found = list;
    }
    yield found[i]!;
  }
}

/** What referencesTo has learnt about one name of one file: how many of the name's identifiers it has asked the checker about, and those
 * grouped by the symbol they resolve to. A name is asked for once per declaration that bears it, and a bundled module has thousands of
 * same-named ones, so filtering all of the name's identifiers per question is quadratic.
 *
 * What would invalidate a group: a replaced tree is a new SourceFile and a new program a new checker, both keys. The one answer the checker
 * view changes during lowering is a member name read off a JSON require (jsonAwareChecker), which is never a declaration's binding, so
 * whether an identifier resolves to the binding asked about does not change. */
interface NameGroup {
  resolved: number;
  bySymbol: Map<ts.Symbol, ts.Identifier[]>;
}
const nameGroupsByChecker = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, Map<string, NameGroup>>>();

/** True when this module-scope binding is READ ABOVE ITS OWN DECLARATOR —
 * `predeclareForwardVar`'s own trigger, spelled for a scope that cannot
 * use it. That function is entered FROM a resolution failure, so the
 * forward reference is the reason it runs; `collectGlobals` runs before a
 * single body lowers and has no such signal, so the reference has to be
 * looked for. A textual position is exactly the evidence the function-
 * scope rule acts on, and the widening it gates asks for nothing weaker. */
function readAbove(L: Lowerer, sf: ts.SourceFile, symbol: ts.Symbol, name: string, start: number): boolean {
  for (const id of identifierIndexOf(sf).get(name) ?? []) {
    if (id.getStart(sf) >= start) return false; // sorted: nothing later can precede
    if (L.checker.getSymbolAtLocation(id) === symbol) return true;
  }
  return false;
}

/** True when some read of this binding can RUN before the declarator does
 * — the widest honest answer, and what the TDZ sentinel is gated on.
 *
 * A read above the declarator qualifies outright. So does a read BELOW it
 * that sits inside a function the program can already call from above:
 *
 *     function a() { return b(); }
 *     a();                            // <- runs here
 *     var later = …;                  // <- declarator
 *     function b() { return later; }  // <- read, textually BELOW
 *
 * `b`'s read is below the declarator and runs before it anyway, because
 * `b` is reachable from `a` and `a` is called above. Position alone cannot
 * see that; the activation fixpoint below can. `activationsOf` gives each
 * function-like the earliest position from which it can be entered, so
 * this is one lookup per reference. */
function readBeforeActivation(
  L: Lowerer, sf: ts.SourceFile, symbol: ts.Symbol, name: string, decl: ts.VariableDeclaration,
): boolean {
  const start = decl.getStart(sf);
  let activations: Map<ts.Node, number> | null = null;
  for (const id of referencesTo(L, sf, symbol, name)) {
    const host = enclosingFunctionLike(id);
    if (host === null) {
      // A top-level read above the declarator runs before it; one below runs after.
      if (id.getStart(sf) < start) return true;
      continue;
    }
    // A read inside a function runs only when the function is entered: early
    // exactly when it can be entered above the declarator with a call in the window.
    activations ??= activationsOf(L, sf);
    const act = activations.get(host) ?? Number.MAX_SAFE_INTEGER;
    if (act < start && invocationWindowOpens(L, sf, act, decl)) return true;
  }
  return false;
}

/** The activation point of a function is only where the program CAN enter it.
 * Entering it needs code to run: a call, a `new`, a getter, a `require` — the
 * only ways control leaves a module body's top level. So the window between
 * the earliest activation and the declarator is harmless when every top-level
 * statement overlapping it is INERT: it runs no code the program does not
 * own (literals, module-local reads, closure creation, `new Array(n)`, and
 * stores into module bindings or `exports.X`). Statements that end before the
 * activation cannot reach the function, since it did not exist for them yet.
 *
 * dbcs-codec's `exports._dbcs = DBCSCodec` above `var UNASSIGNED_NODE = new
 * Array(256)` is the case: the window holds only literal `var`s, so nothing
 * can call DBCSCodec before the array exists. A `require`, a call, or any
 * other statement in the window keeps the window open (the refusal stays).
 * A declarator that is not a direct top-level statement is never inert. */
function invocationWindowOpens(L: Lowerer, sf: ts.SourceFile, act: number, decl: ts.VariableDeclaration): boolean {
  const list = decl.parent;
  const statement = list?.parent;
  if (list === undefined || !ts.isVariableDeclarationList(list) || statement === undefined ||
      !ts.isVariableStatement(statement) || statement.parent !== sf) return true;
  const end = decl.getEnd();
  for (const s of sf.statements) {
    if (s.getEnd() <= act) continue;
    if (s.getStart(sf) >= end) break;
    if (!inertWindowStatement(L, sf, s)) return true;
  }
  return false;
}

function inertWindowStatement(L: Lowerer, sf: ts.SourceFile, s: ts.Statement): boolean {
  if (ts.isFunctionDeclaration(s) || ts.isEmptyStatement(s)) return true;
  if (ts.isVariableStatement(s)) {
    return s.declarationList.declarations.every((d) =>
      d.initializer === undefined || (ts.isIdentifier(d.name) && inertWindowExpr(L, sf, d.initializer)));
  }
  if (ts.isExpressionStatement(s)) return inertWindowExpr(L, sf, s.expression);
  return false;
}

function isDeclaredInFile(L: Lowerer, sf: ts.SourceFile, id: ts.Identifier): boolean {
  const sym = L.checker.getSymbolAtLocation(id);
  return sym !== undefined && L.checker.declarationsOf(sym).some((d) => d.getSourceFile() === sf);
}

function literalOnlyWindowExpr(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isNumericLiteral(e) || ts.isStringLiteral(e)) return true;
  if (ts.isPrefixUnaryExpression(e)) return literalOnlyWindowExpr(e.operand);
  if (ts.isBinaryExpression(e)) return literalOnlyWindowExpr(e.left) && literalOnlyWindowExpr(e.right);
  return false;
}

/** An expression that runs no user code when evaluated (see invocationWindowOpens). */
function inertWindowExpr(L: Lowerer, sf: ts.SourceFile, e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    ts.isNumericLiteral(e) || ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.ThisKeyword
  ) return true;
  if (ts.isIdentifier(e)) {
    if (isDeclaredInFile(L, sf, e)) return true;
    return e.text === "undefined" || e.text === "NaN" || e.text === "Infinity";
  }
  if (ts.isFunctionExpression(e) || ts.isArrowFunction(e)) return true;
  if (ts.isPrefixUnaryExpression(e)) return literalOnlyWindowExpr(e);
  if (ts.isBinaryExpression(e) && literalOnlyWindowExpr(e)) return true;
  if (ts.isArrayLiteralExpression(e)) {
    return e.elements.every((el) => ts.isOmittedExpression(el) || (!ts.isSpreadElement(el) && inertWindowExpr(L, sf, el)));
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.every((p) => {
      if (ts.isMethodDeclaration(p)) return !ts.isComputedPropertyName(p.name);
      if (ts.isPropertyAssignment(p)) return !ts.isComputedPropertyName(p.name) && inertWindowExpr(L, sf, p.initializer);
      if (ts.isShorthandPropertyAssignment(p)) return ts.isIdentifier(p.name) && isDeclaredInFile(L, sf, p.name);
      return false;
    });
  }
  if (ts.isNewExpression(e) || ts.isCallExpression(e)) {
    // Only the built-in Array constructor (never shadowed by this file).
    const callee = e.expression;
    if (!ts.isIdentifier(callee) || callee.text !== "Array" || isDeclaredInFile(L, sf, callee)) return false;
    return (e.arguments ?? []).every((a) => inertWindowExpr(L, sf, a));
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const left = e.left;
    const storeOk =
      (ts.isIdentifier(left) && isDeclaredInFile(L, sf, left)) ||
      (ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.expression) && left.expression.text === "exports") ||
      (ts.isPropertyAccessExpression(left) && ts.isPropertyAccessExpression(left.expression) &&
        ts.isIdentifier(left.expression.expression) && left.expression.expression.text === "module" &&
        left.expression.name.text === "exports");
    return storeOk && inertWindowExpr(L, sf, e.right);
  }
  return false;
}

/** A JavaScript module `var X = new Array(n)` whose checker type is `any[]` (no
 * mapping). Its initializer lowers to the checked-dynamic array (dynArrNew), so
 * the module global takes that same representation and hoisted functions that
 * read it bind to a real slot. Admitted only when no read can run before the
 * initializer (readBeforeActivation); otherwise the binding stays unregistered
 * and the reference keeps its SC1030 refusal. */
function moduleFillArrayGlobalType(
  L: Lowerer, sf: ts.SourceFile, decl: ts.VariableDeclaration, nameNode: ts.Identifier,
): IrType | null {
  if (L.dynamic || !isJsSourceFile(sf) || decl.name !== nameNode || !isVarDeclared(decl)) return null;
  const init = decl.initializer;
  if (init === undefined || !ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return null;
  if (init.expression.text !== "Array" || !L.checkerAnyArray(nameNode)) return null;
  const symbol = L.checker.getSymbolAtLocation(nameNode);
  if (symbol === undefined || readBeforeActivation(L, sf, symbol, nameNode.text, decl)) return null;
  return DYN;
}

function isFunctionLikeNode(n: ts.Node): boolean {
  return ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) ||
    ts.isClassStaticBlockDeclaration(n);
}

function enclosingFunctionLike(n: ts.Node): ts.Node | null {
  for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
    if (isFunctionLikeNode(p)) return p;
  }
  return null;
}

const activationsBySf = new WeakMap<ts.SourceFile, Map<ts.Node, number>>();

/** Per function-like in the file, the EARLIEST source position from which
 * the program can enter it — the least fixpoint of:
 *
 *   * an ANONYMOUS function-like (expression, arrow, method, accessor,
 *     static block) is entered no earlier than where it is written: the
 *     value has to exist before anything can call it, and a callback
 *     handed to a call on that very line may run immediately. Its own
 *     start is the honest floor and needs no iteration.
 *   * a hoisted FUNCTION DECLARATION exists from module entry, so its
 *     floor is the earliest place it is NAMED: a reference at top level
 *     activates it there, and a reference inside another function-like
 *     activates it no earlier than that function's own activation.
 *
 * Positions only ever fall, so iterating to a fixed point terminates; a
 * mutual-recursion cycle simply carries the earliest activation of any
 * member. Functions nothing names stay unreachable (MAX_SAFE_INTEGER).
 * Computed once per file — every declarator in it shares the answer. */
function activationsOf(L: Lowerer, sf: ts.SourceFile): Map<ts.Node, number> {
  const cached = activationsBySf.get(sf);
  if (cached) return cached;
  const act = new Map<ts.Node, number>();
  const decls: ts.FunctionDeclaration[] = [];
  ts.walkPreorder(sf, (n) => {
    if (isFunctionLikeNode(n)) {
      if (ts.isFunctionDeclaration(n) && n.name !== undefined) {
        act.set(n, Number.MAX_SAFE_INTEGER);
        decls.push(n);
      } else {
        act.set(n, n.getStart(sf));
      }
    }
    return undefined;
  });
  // Each declaration's naming sites, resolved once: the fixpoint below
  // only re-reads positions.
  const namings = decls.map((fn) => {
    const symbol = L.checker.getSymbolAtLocation(fn.name!);
    const sites: { pos: number; host: ts.Node | null }[] = [];
    if (symbol) {
      for (const id of referencesTo(L, sf, symbol, fn.name!.text)) {
        if (id === fn.name) continue; // the declaration's own name is not a call
        sites.push({ pos: id.getStart(sf), host: enclosingFunctionLike(id) });
      }
    }
    return { fn, sites };
  });
  for (let pass = 0; pass <= namings.length; pass++) {
    let changed = false;
    for (const { fn, sites } of namings) {
      let best = act.get(fn)!;
      for (const s of sites) {
        const from = s.host === null ? s.pos : (act.get(s.host) ?? Number.MAX_SAFE_INTEGER);
        if (from < best) best = from;
      }
      if (best < act.get(fn)!) {
        act.set(fn, best);
        changed = true;
      }
    }
    if (!changed) break;
  }
  activationsBySf.set(sf, act);
  return act;
}

/** Registers the entry-init note for a `var` module global: JS hoists
   * module vars to `undefined` at module entry, so an undefined-armed slot
   * must hold the interned undefined arm BEFORE the body runs (a function
   * called above the declaration statement may read it — lowerFileInit
   * emits the assigns right after the run-once guard). Checked-dynamic
   * slots hold the dyn undefined the same way (a NULL dyn is a trap, not
   * a value). Other types need nothing: tsc's flow analysis rejects their
   * direct early reads, and closure reads share let's documented
   * zero/NULL divergence window. */
  function noteVarGlobalEntryInit(L: Lowerer, sf: ts.SourceFile, g: IrGlobal): void {
    // 'any' globals need the entry init exactly like undefined-armed
    // unions: tsc never guards `any` reads, so `var x: any;` is readable
    // before any assignment and its slot must hold its world's undefined
    // — the ENGINE's for jsval (--dynamic), the checked-dynamic tree's for dyn (static) —
    // rather than a C-level NULL (an op or validated exit on NULL is
    // memory-unsafe, not a TypeError).
    if (g.type.kind !== "union" && g.type.kind !== "jsval" && g.type.kind !== "dyn") return;
    const inits = L.varGlobalEntryInits.get(sf) ?? [];
    inits.push(g);
    L.varGlobalEntryInits.set(sf, inits);
  }

/** The nested half of module-scope `var` hoisting: a `var` inside a
   * top-level BLOCK (an if arm, a loop body, a try) is module-scoped in
   * JS — other functions in the file read the same binding — so it must
   * be a module global like its top-level siblings. Walks a top-level
   * statement's insides for var-flagged declaration lists (statement and
   * for/for-in/for-of initializer positions), never descending into
   * function-likes, classes, or static blocks (each hoists to its own
   * scope). Registration mirrors the main path's identifier story:
   * JS-unmappable types register nothing (per-site fences own the
   * references), everything else gets a mutable global. */
  function collectNestedVarGlobals(L: Lowerer, sf: ts.SourceFile, stmt: ts.Statement, tag: string): void {
    const lists: ts.VariableDeclarationList[] = [];
    // Iterative walk (walkPreorder): this sweep sees every non-var top-level
    // statement whole — the binderBinaryExpressionStress bare ~6500-term
    // chain sat within ~50 terms of overflowing the recursive form.
    ts.walkPreorder(stmt, (node) => {
      if (
        ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) ||
        ts.isClassStaticBlockDeclaration(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node) ||
        ts.isModuleDeclaration(node)
      ) {
        return "skip";
      }
      if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0) {
        lists.push(node);
        return "skip"; // initializer expressions hold no further statements outside function bodies
      }
      return undefined;
    });
    for (const list of lists) {
      for (const decl of list.declarations) {
        for (const nameNode of boundIdentifiersOf(decl.name)) {
          try {
            if (isJsSourceFile(sf) && !L.mapTypeOf(L.typeOf(nameNode))) continue;
            let type = L.irTypeOf(nameNode);
            // Nested-var unit-only bindings take the unit-only union too
            // (the top-level registration's rule).
            if (type.kind === "void" && isUnitOnlyTsType(L.typeOf(nameNode))) {
              type = unitOnlyUnion(L.unions);
            }
            if (type.kind === "void") L.badType(nameNode, L.typeOf(nameNode));
            if (type.kind === "record" && isJsSourceFile(sf)) {
              const shape = L.shapes.get(type.shapeId);
              if (
                shape && !shape.indexValue && !shape.tuple &&
                (shape.fields.length === 0 || jsEvolvingObjectLiteralInit(decl))
              ) {
                type = DYN;
              }
            }
            const symbol = L.checker.getSymbolAtLocation(nameNode);
            if (!symbol || L.globalsBySymbol.has(symbol)) continue;
            // The pre-declaration window is the same window here: a `var`
            // in a top-level block is module-scoped, so a function created
            // above it reads the same empty slot (preDeclarationSlot).
            const window = preDeclarationSlot(L, sf, symbol, nameNode, decl, type);
            const g: IrGlobal = {
              id: `%g.${tag}${nameNode.text}`, name: nameNode.text, type: window.type, mutable: true,
              ...(window.tdz ? { tdz: true as const } : {}),
            };
            L.globalsBySymbol.set(symbol, g);
            L.globalsList.push(g);
            noteVarGlobalEntryInit(L, sf, g);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
          }
        }
      }
    }
  }

/** The checker's symbol for a module's default export — the symbol a
   * default import of this module aliases to (getAliasedSymbol), so keying
   * the default's global by it makes every importer resolve to the same
   * storage through the ordinary globalOf path. Null for modules without
   * a default export (or non-module files). */
  export function defaultExportSymbolOf(L: Lowerer, sf: ts.SourceFile): ts.Symbol | null {
    const moduleSym = L.checker.getSymbolAtLocation(sf);
    return moduleSym?.getExports().get(ts.InternalSymbolName.Default as ts.__String) ?? null;
  }

/** The declaration symbol of a top-level function/class declaration,
   * covering the one legal NAMELESS form: `export default function () {}` /
   * `export default class {}`. A named declaration answers through its
   * name node; the anonymous default IS the module's `default` export
   * symbol (the binder declares it there), so collection, reachability,
   * and body lowering all key that one identity — which is also what a
   * default import's alias chain resolves to. */
  export function declSymbolOf(
    L: Lowerer,
    decl: ts.FunctionDeclaration | ts.ClassDeclaration,
  ): ts.Symbol | undefined {
    if (decl.name) return L.checker.getSymbolAtLocation(decl.name);
    const isDefault = ts.canHaveModifiers(decl) &&
      ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) === true;
    if (!isDefault) return undefined;
    const sym = defaultExportSymbolOf(L, decl.getSourceFile());
    return sym ?? undefined;
  }

/** `export default <expr>` in a module's init body: the first (and only)
   * assignment of the pre-registered `default` global — evaluated at the
   * statement's source position, exactly where Node runs it (Node's
   * expression defaults snapshot exactly once, here). ENTITY-NAME defaults
   * of immutable targets are alias plumbing with no storage of their own:
   * the statement lowers to nothing — importers' alias-resolved reads
   * equal the snapshot. MUTABLE entity-name defaults registered snapshot
   * storage in collection and assign it here like any expression default
   * (the identifier read takes the let's value at this statement's
   * position — Node's snapshot). A NON-alias default whose type had no
   * registration (collection reported the blocker) re-lowers the
   * expression so the expression's OWN diagnostic wins when it has one,
   * then poisons. */
  export function lowerDefaultExport(L: Lowerer, stmt: ts.ExportAssignment): IrStmt | null {
    const symbol = defaultExportSymbolOf(L, stmt.getSourceFile());
    if (symbol && symbol.flags & ts.SymbolFlags.Alias && !L.globalsBySymbol.has(symbol)) return null;
    const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
    if (!g) {
      // A provably-throwing decorated class expression registered no
      // storage (the registration pass skipped it): the statement IS the
      // throw — lowerClassExpression answers the ambient undefRead.
      {
        let inner: ts.Expression = stmt.expression;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (
          ts.isClassExpression(inner) && !isJsSourceFile(stmt.getSourceFile()) &&
          inner.typeParameters === undefined &&
          (decoratorNodesOf(inner).length > 0 || inner.members.some((m) => decoratorNodesOf(m).length > 0)) &&
          guaranteedDefinitionThrow(L, inner) !== null
        ) {
          return { kind: "exprStmt", expr: L.lowerExpr(stmt.expression), loc: locOf(stmt) };
        }
      }
      L.lowerExpr(stmt.expression);
      L.badType(stmt.expression, L.typeOf(stmt.expression));
    }
    const value = L.lowerExprExpecting(stmt.expression, g.type);
    return { kind: "assign", localId: g.id, value, loc: locOf(stmt) };
  }

/** One file's top-level statements as its init function — RUN-ONCE like a
   * Node module body: non-entry inits open with a guard flag test (already
   * ran → return) and set the flag before anything else, so every caller —
   * hoisted import headers, inline require statements, diamonds, cache-hit
   * re-requires — gets Node's module-cache semantics from the same call.
   * After the guard comes the file's HOISTED module-edge header: one
   * guarded %init call per imported user module and the island loads for
   * npm imports, in import order (Node evaluates every imported module
   * before the importer's body — depth-first postorder falls out of the
   * nesting). CommonJS requires are NOT in the header: Node runs them at
   * their statements, so the statement lowering emits their %init calls
   * inline in the body. JSON-import bindings (pure data) load next; then
   * the body. Top-level var statements assign the pre-registered globals
   * instead of declaring locals. */
  /** What a module-edge STATEMENT says about whether the `.d.ts`
   * dependency's runtime twin must be initialized here.
   *
   * - `"static"` — a binding resolves to a static (non-island) global: a
   *   spec table read at init. The twin's init runs.
   * - `"clause"` — the statement HAS a binding clause and nothing in it
   *   resolved to a static global. Two different modules land here and both
   *   want the same answer, which is why they share a value:
   *     * the uncompilable island twin (the minified proto): every binding
   *       is a jsval handle and its init is TRAP-ONLY, so naming it here
   *       would fire the first trap at module load;
   *     * a binding TypeScript ELIDES. `import { E } from 'pkg'` whose E is
   *       never read is dropped by the transpiler, so Node never loads the
   *       module -- and it resolves to no global here for the same reason it
   *       is dropped there. Calling the twin's init would print output Node
   *       does not print. (Verified against a control with no twin at all:
   *       an unused named import of an ordinary relative module diverges the
   *       same way, so the elision rule is not a twin question.)
   *   Either way the declaration file's own init stands.
   * - `"noClause"` — the statement carries NO binding clause, so there is
   *   nothing for TypeScript to elide and nothing to resolve. Node evaluates
   *   the module for every spelling that lands here:
   *     import 'pkg'            (side-effect import)
   *     export * from 'pkg'     (a star re-export names nothing)
   *   The caller asks the TWIN instead (moduleGlobalKind). Reading only the
   *   bindings left both orphaned: the star re-export's reader got the
   *   twin's GLOBAL through globalOf's twin bridge while the header called
   *   the declaration's empty init, so it read the C zero value — `A=0`
   *   where Node prints `A=11`, exit 0, no trap and no diagnostic. The
   *   side-effect import lost the module's output entirely.
   *
   * A RE-EXPORT with a clause (`export { WA_VERSION } from '../spec/version'`)
   * binds the same value through the same twin storage as the import
   * spelling: the name resolves past the alias to the declaration file, and
   * globalOf's twin bridge hands back the `.js` twin's global. */
  type TwinBindingKind = "static" | "clause" | "noClause";

  function twinBindingKindOf(L: Lowerer, stmt: ts.Statement, twin: ts.SourceFile): TwinBindingKind {
    let elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[];
    if (ts.isImportDeclaration(stmt)) {
      if (stmt.importClause === undefined) return "noClause";
      // A DEFAULT binding of a CommonJS twin is module.exports (a function or
      // member read off it, `mysql.createPool(...)`): Node evaluates the twin
      // for it exactly as for a named import, so a READ default binding keeps
      // the twin's init (an unread one is elided and must not run it).
      const dflt = stmt.importClause.name;
      if (dflt !== undefined && stmt.importClause.phaseModifier !== ts.SyntaxKind.TypeKeyword && isCjsJsFile(twin) && referencedInFile(L, stmt.getSourceFile(), dflt)) {
        return "static";
      }
      const nb = stmt.importClause.namedBindings;
      if (nb === undefined || !ts.isNamedImports(nb)) return "clause";
      elements = nb.elements;
    } else if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) return "clause";
      if (stmt.exportClause === undefined) return "noClause";
      // `export * as ns from` evaluates the module like `export * from`.
      if (!ts.isNamedExports(stmt.exportClause)) return "noClause";
      elements = stmt.exportClause.elements;
    } else {
      return "clause";
    }
    for (const el of elements) {
      if (el.isTypeOnly) continue;
      // A string export name (`export { x as "a-b" }`) is not a resolvable
      // reference — nothing to ask globalOf about.
      if (!ts.isIdentifier(el.name)) continue;
      const g = L.globalOf(el.name);
      if (g && g.type.kind !== "jsval") return "static";
      // ...or a binding that resolves INTO THE TWIN without owning storage
      // there -- a function export. Node evaluates a module for a function
      // import exactly as it does for a const one, and reading only globals
      // left the twin orphaned: `f()` answered the right 9 while the twin's
      // own console.log never ran.
      //
      // The question is deliberately "do this binding's declarations live in
      // the twin", not "would the function bridge fire". Asked the second
      // way it answers null, because by this point resolveValueSymbol has
      // ALREADY re-pointed the symbol into the twin and the bridge declines
      // anything that is not a declaration file. That is why the previous
      // attempt fired nowhere.
      if (referencedInFile(L, stmt.getSourceFile(), el.name)) {
        const sym = L.resolveValueSymbol(el.name);
        const decls = sym === null ? [] : L.checker.declarationsOf(sym);
        if (decls.length > 0 && decls.every((d) => d.getSourceFile() === twin)) return "static";
        // A declared FUNCTION (overloaded, or one the twin exports under a
        // different local name) keeps its declaration-file symbol, and the
        // call crosses to the twin's body through declTwinFunctionSymbol, or
        // to the twin's export storage through declTwinGlobalOf (a CommonJS
        // `exports.f = f` registers a closure global): the same evidence that
        // the twin holds the value, so the twin's init must run for it.
        if (sym !== null && (L.declTwinFunctionSymbol(sym) !== null || declTwinGlobalOf(L, sym) !== undefined)) {
          return "static";
        }
        // ...or a VALUE the declaration file spells (`export function parse`
        // beside a twin that assigns `exports.parse = function ...`): the call
        // resolves to the twin's storage though its declaration stays in the
        // .d.ts. It is read, it is a value (a type-only name is elided by the
        // transpiler and never loads the module), and the twin holds static
        // storage, so Node evaluated the twin and so must the header.
        const isValueDecl = (d: ts.Node): boolean =>
          ts.isFunctionDeclaration(d) || ts.isVariableDeclaration(d) || ts.isClassDeclaration(d);
        if (decls.some(isValueDecl) && L.moduleGlobalKind(twin) !== "island") return "static";
      }
    }
    // A re-export of a value is never elided: Node evaluates the module for it whether or not the re-exporting file
    // reads the name, so it answers like `export * from`. A re-export naming only types loads nothing.
    return ts.isExportDeclaration(stmt) && elements.some((el) => !el.isTypeOnly && isValueName(L, el.name)) ? "noClause" : "clause";
  }

  function isValueName(L: Lowerer, name: ts.ModuleExportName): boolean {
    if (!ts.isIdentifier(name)) return true;
    const sym = L.resolveValueSymbol(name);
    return sym === null || (sym.flags & ts.SymbolFlags.Value) !== 0;
  }

  /** The imported name is READ somewhere in the importing file.
   *
   * The elision rule, asked of the AST because that is where TypeScript asks
   * it: an import clause whose bindings are never read is dropped by the
   * transpiler, so Node never loads the module, and initialising it here
   * would print output node does not. The CONST case gets this for free --
   * an unread const owns no global, so the check above already declines --
   * but a function is found whether it is used or not, so for that arm the
   * question has to be asked out loud. `c22-fn-unused` is the control. */
  function referencedInFile(L: Lowerer, sf: ts.SourceFile, name: ts.Identifier): boolean {
    const want = L.checker.getSymbolAtLocation(name);
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(n) && n !== name && n.text === name.text) {
        const p: ts.Node | undefined = n.parent;
        // `import { x } from` then `export { x }`: the local export reads the binding (the checker answers the
        // export's own symbol for it, so no symbol comparison applies).
        if (p !== undefined && ts.isExportSpecifier(p)) {
          const spec = p as ts.ExportSpecifier;
          const decl = spec.parent.parent as ts.ExportDeclaration;
          if (!spec.isTypeOnly && !decl.isTypeOnly && decl.moduleSpecifier === undefined && (spec.propertyName ?? spec.name) === n) {
            found = true;
            return;
          }
        }
        if (p === undefined || (!ts.isImportSpecifier(p) && !ts.isImportClause(p))) {
          const s2 = L.checker.getSymbolAtLocation(n);
          if (want === undefined || s2 === undefined || s2 === want) { found = true; return; }
        }
      }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(sf, walk);
    return found;
  }

  export function lowerFileInit(L: Lowerer, sf: ts.SourceFile, stmts: ts.Statement[], name: string): IrFunction {
    const isAsync = L.asyncInitFiles.has(sf);
    const ctx = newFnCtx(false, null, null, VOID);
    ctx.isAsync = isAsync;
    L.fnStack.push(ctx);
    try {
      const loc0: SrcLoc = { file: sf.fileName, start: 0, end: 0 };
      const header: IrStmt[] = [];
      const asyncDeps: { completionId: string; loc: SrcLoc; cycleInternal: boolean }[] = [];
      const guardId = L.moduleGuardOf.get(sf);
      if (guardId !== undefined) {
        header.push({
          kind: "if",
          cond: { kind: "varRef", localId: guardId, type: BOOL, loc: loc0 },
          then: [{ kind: "return", value: null, loc: loc0 }],
          else_: null,
          loc: loc0,
        });
        // The flag sets BEFORE the body runs — Node marks the cache entry
        // before evaluating too (moot while cycles are fenced, but the
        // honest order costs nothing).
        header.push({
          kind: "assign",
          localId: guardId,
          value: { kind: "boolLit", value: true, type: BOOL, loc: loc0 },
          loc: loc0,
        });
      }
      // The baked JSON documents every module may read (jsonDocGlobal and the destructured require): assigned before the first
      // dependency's init runs, whatever order the graph evaluates in (an ES-module entry calls its imports from this header).
      header.push(...(L.jsonEntryInitActions.get(sf) ?? []));
      // The function values a [util.inspect.custom] method receives, registered before any module code can print an instance.
      if (sf === L.entry) {
        const customReg = customInspectRegistration(L, loc0);
        if (customReg !== null) header.push(customReg);
      }
      for (const { stmt, dep } of orderedImportsOf(L.program, sf)) {
        const npm = L.npmInitActions.get(sf)?.get(stmt);
        if (npm !== undefined && npm.length > 0) {
          header.push(...npm);
        } else if (dep !== null && dep !== sf) {
          // dep === sf is the self-import (the package self-name resolving
          // to the importing module): Node answers it from the module
          // cache mid-evaluation — no re-evaluation, nothing to call (and
          // the ENTRY has no run-once guard, so a self-call would recurse).
          // A declaration file resolves for TYPES; what Node actually
          // evaluates is its compiled runtime twin. Name the twin here or
          // its %init never runs, leaving its globals as storage nothing
          // assigns -- a read of one is then a null dereference, not a
          // diagnostic.
          // Only redirect when THIS import binds a value that resolves to a
          // static (non-island) global the twin defines — a spec table read
          // at init (WA_APPSTATE_SCHEMAS). An uncompilable island twin (the
          // minified proto) binds an island handle, not a static global, and
          // its init is trap-only, so naming it here would fire the first
          // trap at module load; leave it orphaned (its method calls trap on
          // use, as before) by taking the declaration file's own empty init.
          const depTwin = dep.isDeclarationFile ? L.declTwinSourceOf(dep) : null;
          // The statement's bindings answer first; when they name no
          // resolvable value the TWIN answers, because Node evaluates the
          // module for every one of those spellings and only a trap-only
          // island twin is worth leaving orphaned.
          const twinKind = depTwin === null ? "clause" : twinBindingKindOf(L, stmt, depTwin);
          const twinStorage = depTwin === null ? "island" : L.moduleGlobalKind(depTwin);
          const depRt =
            depTwin !== null && (twinKind === "static" || (twinKind === "noClause" && twinStorage !== "island"))
              ? depTwin
              : dep;
          // SCRIPTC_TWININIT_WHY probe: every declaration-file edge, the
          // statement spelling that carries it, and which init the header
          // ended up naming. One run says whether a twin stayed orphaned
          // because it holds no static global (the intended carve-out) or
          // because the edge was spelled as a re-export (the bug).
          if (depTwin !== null && process.env["SCRIPTC_TWININIT_WHY"] !== undefined) {
            process.stderr.write(
              `TWININIT ${ts.isExportDeclaration(stmt) ? "export" : "import"} ` +
                `dep=${dep.fileName} twin=${depTwin.fileName} kind=${twinKind} ` +
                `storage=${twinStorage} redirected=${depRt === depTwin}\n`,
            );
          }
          const depInit = L.initNameOf.get(depRt);
          if (depInit !== undefined) {
            const loc = locOf(stmt);
            const depAsync = L.asyncInitFiles.has(depRt);
            if (depAsync && !isAsync) {
              L.unsupported(
                "SC1090",
                stmt,
                `loading '${dep.fileName}' from a CommonJS module ` +
                  "(the required ES-module graph uses top-level await; use import() instead)",
              );
            }
            const call: IrExpr = {
              kind: "call",
              callee: depInit,
              args: [],
              type: depAsync ? { kind: "promise", inner: VOID } : VOID,
              loc,
            };
            if (depAsync) {
              // Start every dependency in source order before waiting for
              // any of them. ECMAScript's module evaluator continues into
              // later sibling dependencies while an earlier one is
              // suspended; the importer body waits for all of them.
              const p = L.declareHiddenLocal("%depInit", { kind: "promise", inner: VOID });
              header.push({ kind: "varDecl", localId: p.id, init: call, loc });
              const sfCycle = L.asyncCycleRepresentativeOf.get(sf);
              const depCycle = L.asyncCycleRepresentativeOf.get(dep);
              const cycleInternal = sfCycle !== undefined && sfCycle === depCycle;
              // An importer outside the requested member's SCC waits for
              // the SCC's RUNTIME root, not merely that member's promise.
              // Another earlier sibling can already have entered the cycle
              // through a different member; a non-root member may complete
              // while the root remains suspended. The eager spawn above has
              // published the root by the time it returns. Internal edges
              // keep the member promise: their guard-hit completion is what
              // breaks recursive evaluation without an await hop.
              const completionId =
                !cycleInternal && depCycle !== undefined
                  ? L.asyncCyclePromiseOf.get(dep)!
                  : p.id;
              asyncDeps.push({
                completionId,
                loc,
                cycleInternal,
              });
            } else {
              header.push({ kind: "exprStmt", expr: call, loc });
            }
          }
        }
      }
      if (asyncDeps.length === 1) {
        const dep = asyncDeps[0]!;
        const promiseT: IrType = { kind: "promise", inner: VOID };
        const value: IrExpr = {
          kind: "varRef",
          localId: dep.completionId,
          type: promiseT,
          loc: dep.loc,
        };
        if (dep.cycleInternal) {
          // ECMAScript's INTERNAL dependency wait: a settled dependency continues synchronously (no promise-job hop), a pending one is awaited.
          // Spelled as an ordinary await under a pending test, so the function stays a state machine; the settled arm observes the promise and
          // rethrows a rejection without parking.
          header.push(moduleDepWait(value, dep.loc));
        } else {
          header.push({ kind: "exprStmt", expr: { kind: "awaitExpr", value, type: VOID, loc: dep.loc }, loc: dep.loc });
        }
      } else if (asyncDeps.length > 1) {
        const promiseT: IrType = { kind: "promise", inner: VOID };
        const loc = asyncDeps[0]!.loc;
        const entries: IrExpr = {
          kind: "arrayLit",
          elems: asyncDeps.map((dep) => ({
            kind: "varRef",
            localId: dep.completionId,
            type: promiseT,
            loc: dep.loc,
          })),
          type: arrayOf(promiseT),
          loc,
        };
        const all: IrExpr = {
          kind: "intrinsic",
          name: "promise.all",
          args: [entries],
          type: promiseT,
          loc,
        };
        if (asyncDeps.every((dep) => dep.cycleInternal)) {
          const allLocal = L.declareHiddenLocal("%depAll", promiseT);
          header.push({ kind: "varDecl", localId: allLocal.id, init: all, loc });
          header.push(moduleDepWait({ kind: "varRef", localId: allLocal.id, type: promiseT, loc }, loc));
        } else {
          header.push({ kind: "exprStmt", expr: { kind: "awaitExpr", value: all, type: VOID, loc }, loc });
        }
      }
      // Module-scope `var` hoisting: undefined-armed var globals hold the
      // interned undefined from module entry (before any body statement —
      // a function called above the declaration reads `undefined`, exactly
      // Node); checked-dynamic var globals hold the dyn undefined the same
      // way. After the guard: a cache-hit revisit must not reset them.
      for (const g of L.varGlobalEntryInits.get(sf) ?? []) {
        const wrapped = g.type.kind === "dyn" ? dynUndefinedExpr(loc0) : L.unassignedSlotInit(g.type, loc0);
        if (wrapped) {
          header.push({ kind: "assign", localId: g.id, value: wrapped, loc: loc0 });
        }
      }
      const prelude = L.jsonInitActions.get(sf) ?? [];
      // Class STATIC readonly fields, static BLOCKS, and class DECORATORS
      // run at their class statement's source position (splitFiles hoisted
      // the declarations out of `stmts`, so the statements merge back in
      // by position) — exactly when JS evaluates decorators, static
      // initializers, and blocks, so code reading an earlier module
      // binding sees its assigned value.
      const statics = [...L.classes.values()]
        .filter((c) =>
          // Class DECLARATIONS only: expression classes run their static
          // inits through pendingClassExprInits (below) at the statement
          // that evaluates them. MIXIN instantiations join by their CALL
          // SITE's position instead (below) — their inner class node may
          // even live in another file.
          c.decl && ts.isClassDeclaration(c.decl) && !c.mixinInstance && c.decl.getSourceFile() === sf &&
          (c.staticFields.length > 0 || (c.staticBlocks?.length ?? 0) > 0 || c.classDecorators !== undefined))
        .map((c) => ({ pos: c.decl!.getStart(), info: c }));
      // Statics-bearing MIXIN instantiations whose call evaluates in THIS
      // file: their declaration-time code runs when the call does — the
      // top-level statement lower-mixins recorded. Insertion order is
      // demand order (a nested mixin's base instantiates first, a
      // heritage base before its derived class), so the stable sort keeps
      // JS's evaluation order at equal positions.
      for (const c of L.classes.values()) {
        const ms = c.mixinInstance?.statics;
        if (ms && ms.sf === sf) statics.push({ pos: ms.pos, info: c });
      }
      statics.sort((a, b) => a.pos - b.pos);
      // Expando accessor BINDS (lower-expando.ts): a lifted member's
      // module global is invisible to a dyn box over the function value,
      // so each member binds a getter/setter pair to the closure here —
      // immediately after the top-level statement that FIRST writes it,
      // never earlier. Binding at module entry would make a box read of
      // an unwritten member dereference the NULL slot (measured: a
      // segfault where Node answers undefined); bound at the write, the
      // box simply finds no accessor until the slot is real.
      const body = [...header, ...prelude, ...expandoBindStmts(L, sf, 0, 1)];
      let bindFrom = 1;
      let at = 0;
      for (let si = 0; si < stmts.length; si++) {
        const stmt = stmts[si]!;
        // `<=`: a mixin instantiation's position IS its statement's start
        // — its statics run mid-statement in JS (the call), before
        // anything the statement's lowering emits. Hoisted class
        // declarations never share a kept statement's start, so `<=`
        // changes nothing for them.
        while (at < statics.length && statics[at]!.pos <= stmt.getStart()) {
          body.push(...L.lowerStaticFieldInits(statics[at]!.info));
          at++;
        }
        const stmtIr = L.lowerStmts([stmt]);
        // Class EXPRESSIONS inside this statement queued their static
        // inits while it lowered: they land immediately before it — JS's
        // order for the supported whole-initializer positions.
        body.push(...L.pendingClassExprInits.splice(0), ...stmtIr);
        {
          // The old export object's record is created after the statement that
          // makes its last first write (cjs-export-record.ts).
          const recC = cjsExportRecordOf(L, sf);
          // createAfter indexes the file's own statement list; `stmts` has the hoisted declarations taken out, so `si` is not that index.
          if (recC !== null && recC.createAfter === sf.statements.indexOf(stmt)) body.push(...cjsExportRecordCreate(recC, locOf(stmt)));
        }
        const bindTo = stmt.getEnd() + 1;
        body.push(...expandoBindStmts(L, sf, bindFrom, bindTo));
        bindFrom = bindTo;
        // The module's own init ends where Node's does: a statement that
        // always throws or returns (pg's native client opens with
        // `try { Native = require('pg-native') } catch (e) { throw e }`, and
        // pg-native is not installed, so requiring that module is
        // MODULE_NOT_FOUND at that statement) leaves the rest unreachable, and
        // the rest is not lowered. Same rule and same hoisting guard as
        // lowerStmts applies inside a block.
        if (
          si < stmts.length - 1 && (statementAlwaysThrowsOnRequire(L.requireThrowCtx, stmt) || irAlwaysExits(stmtIr)) &&
          stmts.slice(si + 1).every(deadBranchSkippable)
        ) break;
      }
      body.push(...expandoBindStmts(L, sf, bindFrom, Number.MAX_SAFE_INTEGER));
      // The bag of members `module.exports` gains only inside function bodies
      // (cjsExportsBagOf) exists before any statement can read or write it:
      // an empty object, created right after the run-once guard.
      {
        // A live export object is a bag from init on, even when no statement creates it lazily.
        if (liveExportsOf(L, sf)) cjsExportsBagOf(L, sf);
        const bagId = L.cjsExportBags.get(sf);
        if (bagId !== undefined) {
          const bagInit: IrStmt[] = [{
            kind: "assign",
            localId: bagId,
            value: { kind: "dynObjLit", fields: [], type: DYN, loc: loc0 },
            loc: loc0,
          }];
          // A module whose whole export is replaced by a run-time value (dynReplaceOf): `module.exports` starts as `exports`.
          if (dynReplaceOf(sf) !== null) {
            bagInit.push({ kind: "assign", localId: cjsModExpOf(L, sf), value: { kind: "varRef", localId: bagId, type: DYN, loc: loc0 }, loc: loc0 });
          }
          if (isEarlyReadCycleExports(L.program, sf)) {
            bagInit.push(cycleExportsMark("cjs.cycleLoading", bagId, loc0));
          }
          body.splice(header.length, 0, ...bagInit);
        }
      }
      {
        // The old export object's record (cjs-export-record.ts) exists before any
        // statement reads or writes it: created right after the run-once guard.
        const recI = cjsExportRecordOf(L, sf);
        if (recI !== null) body.splice(header.length, 0, ...cjsExportRecordInit(recI, loc0));
      }
      while (at < statics.length) {
        body.push(...L.lowerStaticFieldInits(statics[at]!.info));
        at++;
      }
      {
        const cycleBag = L.cjsExportBags.get(sf);
        if (cycleBag !== undefined && isEarlyReadCycleExports(L.program, sf)) body.push(cycleExportsMark("cjs.cycleLoaded", cycleBag, loc0));
      }
      // THE DECLARATION-TWIN EXPORT BRIDGE (collectDeclTwinExportBridges):
      // this file whole-exports an identifier, and its `.d.ts` half names
      // exports that are PROPERTIES of that object. Read them off it here
      // — after the body, which is when the object is finished, and which
      // is also where the hand-edit `var waproto = j.waproto` would sit.
      // A cache-hit revisit returns at the guard and never reaches this,
      // exactly like every other assignment in the body.
      for (const b of L.twinExportBridges.get(sf) ?? []) {
        const rootRef: IrExpr = { kind: "varRef", localId: b.root.id, type: b.root.type, loc: loc0 };
        const recv: IrExpr =
          b.root.type.kind === "dyn" ? rootRef : { kind: "dynFrom", value: rootRef, type: DYN, loc: loc0 };
        body.push({
          kind: "assign",
          localId: b.gid,
          value: {
            kind: "dynKeyGet",
            key: { kind: "strLit", value: b.key, type: STRING, loc: loc0 },
            value: recv,
            type: DYN,
            loc: loc0,
          },
          loc: loc0,
        });
      }
      const loc: SrcLoc = { file: sf.fileName, start: 0, end: 0 };
      return {
        name,
        params: [],
        returnType: VOID,
        locals: L.ctx.locals,
        body,
        ...(isAsync ? { async: true as const } : {}),
        ...(isAsync ? { asyncCacheGlobal: L.modulePromiseOf.get(sf)! } : {}),
        ...(L.asyncCyclePromiseOf.has(sf)
          ? { asyncCycleCacheGlobal: L.asyncCyclePromiseOf.get(sf)! }
          : {}),
        loc,
      };
    } finally {
      L.fnStack.pop();
    }
  }

/** %main is just the entry's %init call: Node's whole module evaluation
   * order lives in the init functions themselves — each file's hoisted
   * import header runs its dependencies first (depth-first postorder by
   * nesting), CommonJS require statements call dependency inits inline in
   * their bodies, and the run-once guards turn every revisit (diamonds,
   * re-imports, re-requires) into a cache hit. */
  export function buildMain(L: Lowerer): IrFunction {
    const loc: SrcLoc = { file: L.entry.fileName, start: 0, end: 0 };
    const entryInit = L.initNameOf.get(L.entry);
    const isAsync = L.asyncInitFiles.has(L.entry);
    const initCall: IrExpr | null =
      entryInit !== undefined && L.startupCrash === null
        ? {
            kind: "call",
            callee: entryInit,
            args: [],
            type: isAsync ? { kind: "promise", inner: VOID } : VOID,
            loc,
          }
        : null;
    const body: IrStmt[] =
      initCall !== null
        ? [{
            kind: "exprStmt",
            expr: isAsync
              ? { kind: "awaitExpr", value: initCall, type: VOID, loc }
              : initCall,
            loc,
          }]
        : [];
    // The Agent port no program file imports (node-agent-port.ts): its statics exist before any module runs.
    for (const path of [...agentPortPaths()].reverse()) {
      const agentPort = L.program.getSourceFile(path);
      const agentPortInit = agentPort === undefined ? undefined : L.initNameOf.get(agentPort);
      if (initCall !== null && agentPortInit !== undefined) {
        body.unshift({ kind: "exprStmt", expr: { kind: "call", callee: agentPortInit, args: [], type: VOID, loc }, loc });
      }
    }
    // Node's startup refusal (a resolution the graph carries that Node
    // rejects — preflight's Node-order resolution walk — or the module-
    // LINK SyntaxError of a named import of a CommonJS export its lexer
    // cannot detect — cjsNamedImportLinkCheck): the graph is refused
    // before ANY module evaluates, so %main is exactly that throw
    // (message and error class both Node's): the entry init is not even
    // called, and no body of the graph is lowered (Lowerer.run).
    if (L.startupCrash !== null) {
      const crashLoc: SrcLoc = L.startupCrash.loc;
      body.unshift({
        kind: "throw",
        value: {
          kind: "libCall",
          fn: "error.new",
          args: [{ kind: "strLit", value: L.startupCrash.message, type: STRING, loc: crashLoc }],
          type: { kind: "object", className: L.startupCrash.className },
          loc: crashLoc,
        },
        loc: crashLoc,
      });
    }
    return {
      name: ENTRY_NAME,
      params: [],
      returnType: VOID,
      locals: [],
      body,
      ...(isAsync ? { async: true as const } : {}),
      loc,
    };
  }
/** A variable declared in a package's own declaration file (`export const
 * getTypeParser: (id: TypeId) => any;`, no initializer) while the module's
 * implementation twin is compiled.
 *
 * The declaration owns no storage and nothing ever assigns one: the twin
 * holds the value (declTwinGlobalOf / globalOf's twin bridge). A slot
 * registered for the declaration is a second, permanently empty global that
 * a member read through the module binding (`types.getTypeParser(...)`,
 * `require("pg-types").x`) found FIRST in globalOf and called through NULL.
 * It is also where an UNREPRESENTABLE claim refused the whole build
 * (pg-types: `arrayParser` declared as a function with `any` positions, the
 * twin exporting an object with `create`): the declaration's type is the
 * author's claim and a twin is free to contradict it, so the twin's storage,
 * typed by what the JS assigns, is the truth reads must reach, and `typeof`
 * answers what Node answers. A name the twin
 * does not export (declared, never defined: Node answers undefined) owns no
 * slot either, so an unread one costs nothing and a read refuses by name
 * where the binding has no lowering; program-authored, stdlib and twin-less
 * declarations are untouched. */
export function dtsTwinOwnedConst(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (decl.initializer !== undefined || !ts.isIdentifier(decl.name)) return false;
  const sf = decl.getSourceFile();
  if (!sf.isDeclarationFile || L.isStdlibFile(sf)) return false;
  return L.declTwinSourceOf(sf) !== null;
}

/** The compiled twin's storage behind a declaration-file binding.
 *
 * A generated module ships types in `X.d.ts` and values in `X.js`. The
 * import resolves to the DECLARATION, which owns no storage, while the
 * twin holds it -- in the declared shape, since the twin takes its type
 * from this very declaration, and initialized, since the import header
 * names the twin. Same export of the same module, one storage.
 */
export function declTwinGlobalOf(L: Lowerer, sym: ts.Symbol): IrLocal | undefined {
  const decl = L.checker.declarationsOf(sym)[0];
  if (!decl) return undefined;
  const sf = decl.getSourceFile();
  if (!sf.isDeclarationFile) return undefined;
  const twin = L.declTwinSourceOf(sf);
  if (twin === null) return undefined;
  const name = sym.name;
  const modSym = L.checker.getSymbolAtLocation(twin);
  const exported = modSym?.getExports().get(name as ts.__String);
  const viaExport = exported ? L.globalsBySymbol.get(exported) : undefined;
  if (viaExport) return viaExport;
  // A CommonJS twin exporting SHORTHAND (`module.exports = { A, B }`)
  // registers no export storage -- those properties are alias plumbing and
  // the value lives in the file-scope const they name, which is the
  // generated-data-module spelling.
  for (const stmt of twin.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
      const local = L.checker.getSymbolAtLocation(d.name);
      const g = local ? L.globalsBySymbol.get(local) : undefined;
      if (g) return g;
    }
  }
  return undefined;
}

/** The compiled twin behind a declaration-file binding that owns NO twin
 * storage — or null.
 *
 * `declTwinGlobalOf` bridges a declaration's binding to the twin's GLOBAL,
 * and a global is what a `const`/`let` export compiles to. A twin that
 * exports a FUNCTION (`function f() {…}; module.exports = { f }`) holds it
 * as a lowered function, not as storage, so the bridge finds nothing and
 * the read fell through to the generic "a binding form with no lowering" —
 * a message that names neither the module nor the reason, on a build where
 * the implementation is demonstrably present and compiled.
 *
 * Distinguishing the two is the whole point: `declModuleWithoutTwin` means
 * the code was never compiled, this means it WAS and only value bindings
 * cross the boundary. Same code, different sentence, and the reader can
 * tell which situation they are in. */
export function declTwinBindingWithoutStorage(L: Lowerer, sym: ts.Symbol): ts.SourceFile | null {
  const decls = L.checker.declarationsOf(sym);
  if (decls.length === 0) return null;
  let twin: ts.SourceFile | null = null;
  for (const d of decls) {
    const sf = d.getSourceFile();
    if (!sf.isDeclarationFile) return null;
    if (L.isStdlibFile(sf)) return null;
    if (!ts.isExternalModule(sf)) return null;
    const t = L.declTwinSourceOf(sf);
    if (t === null) return null;
    twin = t;
  }
  return twin;
}

/** The declaration MODULE behind a binding whose implementation twin this
 * build did not compile — or null.
 *
 * This is the discriminator between two stances that look identical to a
 * modifier check, because EVERY declaration inside a `.d.ts` carries the
 * Ambient flag:
 *
 *  - `declare const __VERSION__` in a program file, or in a SCRIPT
 *    declaration file (a globals.d.ts with no top-level import/export):
 *    nothing anywhere defines the name, so Node's own answer at the read
 *    is the catchable ReferenceError, and reproducing it is exact.
 *  - an export of a declaration MODULE: `import { X } from './m.js'`
 *    makes Node load a real implementation file, where X IS defined. The
 *    module merely ships its types separately. Answering "X is not
 *    defined" here is a WRONG value, and a silent one — the build never
 *    said anything.
 *
 * Null the moment any declaration is outside that shape: a non-declaration
 * file, the stdlib/@types surface (their own chokepoints stand), a script
 * declaration file, or a declaration file whose twin this build DID
 * compile (declTwinGlobalOf then hands over the twin's storage). */
export function declModuleWithoutTwin(L: Lowerer, sym: ts.Symbol): ts.SourceFile | null {
  const decls = L.checker.declarationsOf(sym);
  if (decls.length === 0) return null;
  let home: ts.SourceFile | null = null;
  for (const d of decls) {
    const sf = d.getSourceFile();
    if (!sf.isDeclarationFile) return null;
    if (L.isStdlibFile(sf)) return null;
    if (!ts.isExternalModule(sf)) return null;
    if (L.declTwinCompiled(sf)) return null;
    home = sf;
  }
  return home;
}

/** The IDENTIFIER a CommonJS module whole-exports, with the ASSIGNMENT that
 * exports it: `module.exports = j` at its top level, comma operands
 * included.
 *
 * The comma spelling is not exotic — it is what every bundler emits. The
 * pbjs/esbuild/terser chain that generates `spec/proto/index.js` ends the
 * file with `(…, …, module.exports=j)` as ONE expression statement, so a
 * scan that only looks at `ExpressionStatement { BinaryExpression }`
 * (cjsExportAssignmentOf) sees nothing there.
 *
 * The assignment node comes back beside the identifier because it is the
 * key the EXPORT OBJECT's storage is registered under (collectGlobals'
 * `globalsByDeclNode.set(cjs.expr, …)`), and that object — not the root's
 * live binding — is what a requirer reads.
 *
 * The LAST such assignment wins: Node's export object is whatever
 * `module.exports` holds when the body finishes, and a later assignment
 * replaces an earlier one (cjsExportDiscardReason already fences the
 * shapes where an earlier one was observable). */
export function cjsWholeExportRootOf(
  sf: ts.SourceFile,
): { ident: ts.Identifier; expr: ts.BinaryExpression } | null {
  let found: { ident: ts.Identifier; expr: ts.BinaryExpression } | null = null;
  const scan = (e: ts.Expression): void => {
    let inner = e;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (!ts.isBinaryExpression(inner)) return;
    if (inner.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      scan(inner.left);
      scan(inner.right);
      return;
    }
    if (inner.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    if (!isModuleExportsAccess(inner.left)) return;
    let rhs: ts.Expression = inner.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    // Only the IDENTIFIER spelling. Every other RHS shape either registers
    // its own storage in collectGlobals (scalar, function, object literal)
    // or fences in the statement lowering; this is the one that registered
    // nothing ("Identifier values register nothing — alias plumbing").
    if (ts.isIdentifier(rhs)) found = { ident: rhs, expr: inner };
    return;
  };
  for (const stmt of sf.statements) {
    if (ts.isExpressionStatement(stmt)) scan(stmt.expression);
  }
  return found;
}

/** True when `ident` names a module-scope `const` of its own file — a
 * binding nothing can rebind after the statement that read it. */
function immutableModuleBinding(L: Lowerer, ident: ts.Identifier): boolean {
  const sym = L.checker.getSymbolAtLocation(ident);
  const decls = sym ? L.checker.declarationsOf(sym) : [];
  if (decls.length !== 1) return false;
  const d = decls[0]!;
  if (!ts.isVariableDeclaration(d)) return false;
  if (d.getSourceFile() !== ident.getSourceFile()) return false;
  if (!ts.isSourceFile(d.parent.parent.parent)) return false;
  return (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) !== 0;
}

/** THE DECLARATION-TWIN EXPORT BRIDGE.
 *
 * A generated module ships its types in `X.d.ts` and its values in `X.js`.
 * Every import resolves to the DECLARATION — which owns no storage — and
 * `declTwinGlobalOf` / `globalOf`'s twin bridge hand over the twin's own
 * storage instead. Both find storage in exactly two spellings: an export
 * symbol the twin registered, or a top-level `var <name>` of the same name.
 *
 * A CommonJS twin that whole-exports an IDENTIFIER (`module.exports = j`)
 * has NEITHER, and it is the commonest generated-CJS spelling there is:
 * the export named `N` is the PROPERTY `j.N`, not a binding called `N`.
 * With no storage to bridge to, every value read and every method call
 * through that declaration fenced — for zapo's `spec/proto` that is the
 * whole `waproto` surface, 1.8 MB of compiled twin reachable by nothing.
 *
 * This registers, for each such export, the storage the declaration half
 * lacks: one DYN global per declared value export, assigned at the END of
 * the TWIN's own init (after its body has built the object) from
 * `<the module's export object>.<name>`. That is precisely the statement a
 * hand-edit of the bundle would add, and from there every existing path —
 * `globalOf`, `declTwinGlobalOf`, `importBindsStaticTwinGlobal`'s init
 * redirect, the dyn member/call machinery — applies unchanged.
 *
 * The correspondence is TypeScript's own contract for a declaration file
 * describing a JS module: `export namespace N` / `export declare const N`
 * in `X.d.ts` states that the module `X` exports `N`, and for a CommonJS
 * module the module's exports ARE the properties of `module.exports`. The
 * value is DYN because that is what the twin's own binding is worth — the
 * bridge asserts the PATH, never a shape.
 *
 * NOT registered (each would answer a value nothing assigns, or a value
 * Node would not have answered):
 *  - a twin whose whole export is not a plain identifier, and one whose
 *    export has neither an export-object snapshot nor an immutable root
 *    global to read from;
 *  - a root that something can REBIND after the export — the one soundness
 *    condition, argued at the check below;
 *  - an export that already has storage (a named export of the twin, a
 *    top-level `var` of the same name) — those bridges already work and
 *    carry a real static type;
 *  - a type-only export;
 *  - the stdlib surface, whose gaps are real scriptc gaps.
 */
export function collectDeclTwinExportBridges(L: Lowerer, parts: FileParts[]): void {
  for (const fp of parts) {
    const twin = fp.sf;
    const dts = L.declSiblingOf(twin);
    if (dts === null || L.isStdlibFile(dts)) continue;
    if (!isCjsJsFile(twin)) continue;
    const whole = cjsWholeExportRootOf(twin);
    if (whole === null) continue;
    // WHAT THE BRIDGE READS FROM: Node's EXPORT OBJECT, when there is one.
    //
    // `module.exports = j` gives a requirer the object `j` held AT THAT
    // STATEMENT, and collectGlobals registers exactly that snapshot —
    // `%g.<tag>exports`, keyed by the assignment node — for every root the
    // alias path cannot carry (a `var`/`let` binding, or the init LOCAL a
    // minifier's merged declarator list leaves behind, which is what every
    // generated bundle has). Reading the declared exports off THAT is
    // Node's own view, and it comes pre-gated: the storage exists only
    // where the whole-export root provably cannot be rebound after the
    // export (wholeExportRootRebindable's write analysis), which is
    // strictly stronger than asking whether the root was spelled `const`.
    //
    // An immutable root keeps its own global and registers no snapshot —
    // that is today's alias plumbing, and reading the properties off the
    // binding is the same object by construction. It is the fallback, and
    // the `const` test is what makes "the same object" true there.
    const root =
      L.globalsByDeclNode.get(whole.expr) ??
      (immutableModuleBinding(L, whole.ident) ? L.globalOf(whole.ident) : null);
    if (root === null || root === undefined || root.type.kind === "jsval") continue;
    const dtsSym = L.checker.getSymbolAtLocation(dts);
    if (!dtsSym) continue;
    const tag = L.fileTag.get(twin) ?? "";
    const bridges = L.twinExportBridges.get(twin) ?? [];
    for (const [name, sym] of dtsSym.getExports()) {
      const key = String(name);
      if (key.startsWith("__")) continue; // __export / __esModule plumbing
      // VALUE meaning only: a type/interface export names no runtime value.
      // A namespace counts (`export namespace waproto` is an object at
      // runtime); a pure type alias or interface does not.
      const meaning =
        ts.SymbolFlags.Variable | ts.SymbolFlags.Function | ts.SymbolFlags.Class |
        ts.SymbolFlags.Enum | ts.SymbolFlags.ValueModule;
      if (!(sym.flags & meaning)) continue;
      if (L.globalsBySymbol.has(sym)) continue;
      if (declTwinGlobalOf(L, sym) !== undefined) continue;
      const g: IrGlobal = { id: `%g.${tag}%dtsexport.${key}`, name: key, type: DYN, mutable: false };
      L.globalsBySymbol.set(sym, g);
      for (const d of L.checker.declarationsOf(sym)) L.globalsByDeclNode.set(d, g);
      L.globalsList.push(g);
      bridges.push({ gid: g.id, root, key });
    }
    if (bridges.length > 0) L.twinExportBridges.set(twin, bridges);
  }
}

/** The DYN export globals that `module.exports = new Ctor(...)` registers (the
 * isFunctionCtorNew branch). Only these answer a requirer's member read as a dyn
 * key get and a `module.exports` value read: every other export global keeps its
 * own lowering, whose accessors (__defineGetter__, live export getters) are invoked
 * by paths a dyn key get does not reach. */
export const FN_CTOR_EXPORT_GLOBALS = new WeakSet<IrGlobal>();

/** `new Ctor(...)` where Ctor names a plain FUNCTION (a FunctionDeclaration, or a
   * variable initialized by a function expression), not a class: the ES5
   * constructor pattern a JS file uses, whose instances are dyn boxes. */
function isFunctionCtorNew(L: Lowerer, e: ts.Expression): boolean {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (!ts.isNewExpression(x) || !ts.isIdentifier(x.expression)) return false;
  const sym = L.resolveValueSymbol(x.expression);
  if (!sym) return false;
  for (const d of L.checker.declarationsOf(sym)) {
    if (ts.isFunctionDeclaration(d)) return true;
    if (ts.isVariableDeclaration(d) && d.initializer !== undefined) {
      let init: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isFunctionExpression(init)) return true;
    }
  }
  return false;
}

/** The module evaluator's dependency wait over a promise<void> value: a PENDING dependency is awaited (an ordinary await, so the initialiser
 * is a state machine), a settled one is observed in this turn -- no promise-job hop -- and a rejection rethrows. */
function moduleDepWait(value: IrExpr, loc: SrcLoc): IrStmt {
  return {
    kind: "if",
    cond: { kind: "intrinsic", name: "module.pending", args: [value], type: BOOL, loc },
    then: [{ kind: "exprStmt", expr: { kind: "awaitExpr", value, type: VOID, loc }, loc }],
    else_: [{ kind: "exprStmt", expr: { kind: "intrinsic", name: "module.await", args: [value], type: VOID, loc }, loc }],
    loc,
  };
}

/** The statement that opens or closes a require-cycle module's export object for Node's missing-property warning. */
function cycleExportsMark(fn: "cjs.cycleLoading" | "cjs.cycleLoaded", bagId: string, loc: SrcLoc): IrStmt {
  return { kind: "exprStmt", expr: { kind: "libCall", fn, args: [{ kind: "varRef", localId: bagId, type: DYN, loc }], type: VOID, loc }, loc };
}
