/* Builtin-surface lowering: node builtin-module calls (fs, path, os, url,
 * crypto, child_process spawn/spawnSync and child/stats/spawn-result
 * methods), JSON.parse/stringify, process properties/methods and
 * process.env access, and console.log detection. */
import { trackedReadFile } from "../input-tracker.js";
import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { PoisonError, dynUndefinedExpr, newFnCtx, nodeThrowExpr, own } from "./lowerer.js";
import { moduleInitAlwaysThrows, relativeRequireRefusal } from "../require-throws.js";
import { refusalMessage } from "./lower-requirestack.js";
import { canonicalBuiltinModule, cjsEnumerableAccessorNames, isCjsJsFile, isJsSourceFile, isModuleExportsAccess, locOf, requireSpecOf } from "../program.js";
import { isRequireBindingIdent, moduleNsSourceFileOf } from "./lower-namespaces.js";
import { isRelativeSpecifier } from "../shared.js";
import { probeNodeRequireRefusal } from "../npm.js";
import { codecGlobalName, type CodecGlobalName } from "../codec-shadow.js";
import { isNpmStaticPackage } from "../npm-static.js";
import { invalidJsonModuleDiag, requiresDynamicImportDiag } from "../../diagnostics/diagnostic.js";
import {
  BuiltinModuleFn,
  builtinModuleFnOf,
  FS_READDIR_DOCUMENTED_OPTIONS,
  FS_READ_STREAM_DOCUMENTED_OPTIONS,
  FS_STREAM_OPTION_HINTS,
  FS_WRITE_STREAM_DOCUMENTED_OPTIONS,
  FS_WATCH_DOCUMENTED_OPTIONS,
  FS_WRITE_FILE_DOCUMENTED_OPTIONS,
  QS_PARSE_DOCUMENTED_OPTIONS,
  QS_STRINGIFY_DOCUMENTED_OPTIONS,
  READLINE_DOCUMENTED_OPTIONS,
  builtinConstLit,
  fenceOrDropOptionKey,
  isChildSurfaceMember,
} from "./surfaces.js";
import { awaitDynOf, conditionalSpreadOf, lowerDynObjectLiteral, narrowBridgeDyn, probeLower, voidAllResultIsAValue } from "./lower-exprs.js";
import { bufEncoding, decoderCtorSpec } from "./lower-containers.js";
import { HTTP2_CONSTANTS } from "./http2-constants.js";
import { ZLIB_CONSTANTS } from "./zlib-constants.js";
import { lowerZlibCreate } from "./lower-zlib-stream.js";
import { unitOnlyUnion } from "../types.js";

/** SCRIPTC_HKDF_WHY probe: how many hkdfSync calls the sha256 lowering took.
 * Read in the SAME run as the trap count — "nothing changed" and "the branch
 * never ran" are otherwise the same observation. */
let hkdfSyncCalls = 0;
import { CRYPTO_CIPHERS, CRYPTO_CONSTANTS, CRYPTO_CURVES, CRYPTO_HASHES } from "./crypto-tables.js";
import { deferredCallThunk, timerStyleCallback } from "./lower-calls.js";
import { dynBuiltinFnValueOf } from "./lower-fnvalue.js";
import { registerHttpClientFnBinding } from "./lower-server.js";
import { lowerDateLocaleFormat } from "./lower-numfmt.js";
import { dnsAnswerUnion } from "./lower-dgram.js";
import { isBlobArm, isDynErrorClass, STATS_TYPE_INDEX, KEYOBJ, HASH_T, HMAC_T, CIPHER_T, DECIPHER_T, BOOL, BYTES_U8, CAUGHT, CHILD_T, CHILDSTREAM_T, DYN, F64, FSWATCHER_T, PROCSTREAM_T, IrExpr, IrFunction, IrLibFn, IrLocal, IrStmt, IrType, JSVAL, NULL_T, SEARCH_PARAMS_T, SPAWNRES_T, STRING, SrcLoc, UNDEFINED_T, VOID, arrayOf, DATE_T, canBoxFuncIntoDyn, canConvertToDyn, funcOf, isUnitType, typeEquals, typeKey, BIGINT } from "../../ir/nodes.js";
import { FN_CTOR_EXPORT_GLOBALS, jsonModuleOfRequire } from "./lower-modules.js";
import { requireDepValueOf } from "./lower-island.js";
import { lowerProvenRuntimeRequire } from "./lower-require-dead.js";






/** Resolves an identifier to a supported builtin-module IMPORT BINDING:
   * a named import (through its alias, so `import { join as j }` matches)
   * whose declaration is an ImportSpecifier under a supported builtin
   * specifier — "fs"/"node:fs", "path"/"node:path", ... The SPECIFIER is
   * the provenance: user code can only acquire these bindings by importing
   * the module (preflight allowlists exactly these specifiers, and Node
   * itself resolves bare builtin names to the builtin — no npm shadowing),
   * and a same-named local or user function has a different symbol whose
   * declaration is not an import specifier. Returns the CANONICAL module
   * name and the EXPORTED member name (not the local alias). */
  export function builtinImportOf(L: Lowerer, ident: ts.Identifier): { module: string; member: string } | null {
    const symbol = L.checker.getSymbolAtLocation(ident);
    const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
    if (!decl) return null;
    // The CommonJS twin of the named import: a destructured require
    // binding (`const { readFileSync } = require("fs")`, renames via
    // `{ readFileSync: rf }`) keys the same tables.
    if (ts.isBindingElement(decl) && decl.name !== undefined && ts.isIdentifier(decl.name)) {
      const varDecl = decl.parent.parent;
      if (
        ts.isObjectBindingPattern(decl.parent) &&
        ts.isVariableDeclaration(varDecl) &&
        varDecl.initializer !== undefined
      ) {
        const spec = requireSpecOf(varDecl.initializer);
        const module = spec !== null
          ? canonicalBuiltinModule(spec)
          // The one-hop alias twin: `const crypto = require('crypto');
          // const { createSign } = crypto;` — test/common's idiom. The
          // destructure re-binds module members under local names, so the
          // bindings key the same tables as the direct-require form.
          : builtinNamespaceDestructureModuleOf(L, varDecl);
        if (module === null) return null;
        const member = decl.propertyName && ts.isIdentifier(decl.propertyName)
          ? decl.propertyName.text
          : decl.name.text;
        return { module, member };
      }
      return null;
    }
    // The MEMBER-BINDING CommonJS twin: `const inspect =
    // require("util").inspect` binds ONE exported member under the const's
    // name. The declaration itself is alias plumbing and emits nothing
    // (builtinMemberRequireDecl — lowerVarDecl and collectGlobals both
    // skip it); uses key the same tables as any named import.
    if (
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      decl.initializer !== undefined &&
      ts.isPropertyAccessExpression(decl.initializer) &&
      !decl.initializer.questionDotToken
    ) {
      const spec = requireSpecOf(decl.initializer.expression);
      const module = spec !== null ? canonicalBuiltinModule(spec) : null;
      if (module === null) return null;
      return { module, member: decl.initializer.name.text };
    }
    if (!ts.isImportSpecifier(decl) && !ts.isExportSpecifier(decl)) return null;
    if (ts.isImportSpecifier(decl)) {
      const importDecl = decl.parent.parent.parent;
      if (!ts.isImportDeclaration(importDecl) || !ts.isStringLiteral(importDecl.moduleSpecifier)) {
        return null;
      }
      const module = canonicalBuiltinModule(importDecl.moduleSpecifier.text);
      if (module !== null) return { module, member: decl.propertyName?.text ?? decl.name.text };
    }
    // The RE-EXPORT FACADE hop: a binding acquired through a user module
    // that re-exports a builtin (`import { ok } from "./assert-facade.js"`
    // over `export { ok } from "node:assert"` — the formatter idiom's
    // universal/assert idiom; the namespace-member spelling resolves to
    // the facade's ExportSpecifier the same way). The specifier here is a
    // user module, so provenance comes from the ALIAS CHAIN instead: the
    // checker's ultimate target declaration lives inside the builtin's
    // ambient `declare module "<name>"` in a declaration file — the same
    // home a direct import of the builtin resolves to, so the binding
    // keys the same tables under the builtin's own member name.
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      const target = L.checker.getAliasedSymbol(symbol);
      const tdecl = L.checker.declarationsOf(target)[0];
      if (tdecl !== undefined && tdecl.getSourceFile().isDeclarationFile) {
        for (let p: ts.Node | undefined = tdecl.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
          if (ts.isModuleDeclaration(p) && ts.isStringLiteral(p.name)) {
            const module = canonicalBuiltinModule(p.name.text);
            if (module !== null) return { module, member: target.name };
            break;
          }
        }
      }
    }
    return null;
  }

/** True for `const <name> = require("<builtin>").<member>` — the
   * member-binding require import builtinImportOf resolves. Both
   * declaration walks (lowerVarDecl, collectGlobals) skip these: like a
   * named import, the binding is alias plumbing with no storage — call
   * sites lower through the module tables, value uses fence per site. */
  export function builtinMemberRequireDecl(nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!ts.isIdentifier(nameNode) || !init) return false;
    if (!ts.isPropertyAccessExpression(init) || init.questionDotToken) return false;
    const spec = requireSpecOf(init.expression);
    return spec !== null && canonicalBuiltinModule(spec) !== null;
  }

/** The supported builtin module when `decl` destructures a builtin
   * NAMESPACE binding (`const crypto = require('crypto'); const {
   * createSign, sign: mySign } = crypto;` — test/common/crypto.js's
   * idiom; the `import * as ns` form rides the same resolution). Pure
   * alias plumbing: the bindings key the same tables as named imports
   * (builtinImportOf's alias hop), so no storage and no statement exist —
   * both declaration walks skip by this test. Plain identifier elements
   * and renames only: a rest element needs the namespace VALUE and a
   * default needs a missing-member probe — those keep the existing
   * namespace-as-value fence. The direct-require initializer answers null
   * here (its own arm already resolves it). */
  export function builtinNamespaceDestructureModuleOf(L: Lowerer, decl: ts.VariableDeclaration): string | null {
    if (decl.name === undefined || !ts.isObjectBindingPattern(decl.name) || decl.initializer === undefined) return null;
    // `const { join } = require("node:path")` through a createRequire
    // binding: the call IS the namespace — same table keying.
    let module: string | null = null;
    const init = stripTypeCasts(decl.initializer);
    if (ts.isCallExpression(init)) {
      const cr = createRequireSpecOf(L, init);
      module = cr !== null && cr.spec !== null ? canonicalBuiltinModule(cr.spec) : null;
    } else if (ts.isIdentifier(init)) {
      module = L.builtinNamespaceModuleOf(init);
    }
    if (module === null) return null;
    for (const el of decl.name.elements) {
      if (el.dotDotDotToken || el.initializer !== undefined || el.name === undefined || !ts.isIdentifier(el.name)) return null;
      if (el.propertyName !== undefined && !ts.isIdentifier(el.propertyName)) return null;
    }
    return module;
  }

/* ── node:module — createRequire's static erasure ─────────────────────
 * The config/version-reading pattern real CLIs ship:
 *   import { createRequire } from "node:module";
 *   const require = createRequire(import.meta.url);
 *   const pkg = require("../package.json");
 * A compiled program's module graph is fixed at build time, so the
 * indirection ERASES where the required specifier is a static string
 * literal naming something the compiler already handles: a builtin (the
 * binding is a namespace import in const clothing), a relative .json
 * document (the file bakes and parses like JSON.parse of its text), or
 * an installed npm package (the island's require-condition entry under
 * --dynamic). Dynamic specifiers and other targets fence by name. */

/** Strips the type-only wrappers the require pattern rides in typed
   * code (`require("node:os") as typeof import("node:os")` — the
   * fallback declarations answer `unknown`, so the cast IS the idiom),
   * plus parens, legacy assertions, and non-null suffixes. */
  export function stripTypeCasts(e: ts.Expression): ts.Expression {
    let cur = e;
    while (
      ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) ||
      ts.isTypeAssertion(cur) || ts.isNonNullExpression(cur)
    ) {
      cur = cur.expression;
    }
    return cur;
  }

/** The `createRequire(<base>)` call over the node:module import binding
   * with a supported base — import.meta.url, import.meta.filename, or
   * __filename, every spelling of "this file" — or null. The base never
   * LOWERS (import.meta has no value representation): it only names the
   * file whose directory anchors the returned require's relative
   * resolution, and every supported spelling names the call's own file. */
  export function createRequireBaseCallOf(L: Lowerer, expr: ts.Expression): ts.CallExpression | null {
    const e = stripTypeCasts(expr);
    if (!ts.isCallExpression(e) || e.questionDotToken) return null;
    if (!ts.isIdentifier(e.expression)) return null;
    const bi = builtinImportOf(L, e.expression);
    if (!bi || bi.module !== "module" || bi.member !== "createRequire") return null;
    if (e.arguments.length !== 1) return null;
    const base = stripTypeCasts(e.arguments[0]!);
    if (ts.isIdentifier(base) && base.text === "__filename") return e;
    if (
      ts.isPropertyAccessExpression(base) &&
      !base.questionDotToken &&
      ts.isMetaProperty(base.expression) &&
      base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      (base.name.text === "url" || base.name.text === "filename")
    ) {
      return e;
    }
    return null;
  }

/** True for `const require = createRequire(import.meta.url)` — the
   * binding is compile-time plumbing (each call through it resolves per
   * site) with no storage and no code; both declaration walks skip by
   * this test. A reassignable (let/var) binding never matches — callers
   * gate on constness like the other alias decls. */
  export function createRequireBindingDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!ts.isIdentifier(nameNode) || init === undefined) return false;
    return createRequireBaseCallOf(L, init) !== null;
  }

/** The declaring source file when `callee` denotes a createRequire-made
   * require: a CONST binding over createRequire(import.meta.url) (the
   * binding's own file anchors resolution) or the inline
   * `createRequire(import.meta.url)(...)` spelling (the call's file).
   * Null off the pattern, so call chains keep trying. */
  export function createRequireCalleeFileOf(L: Lowerer, callee: ts.Expression): ts.SourceFile | null {
    const e = stripTypeCasts(callee);
    if (ts.isCallExpression(e)) {
      return createRequireBaseCallOf(L, e) !== null ? e.getSourceFile() : null;
    }
    if (!ts.isIdentifier(e)) return null;
    const symbol = L.checker.getSymbolAtLocation(e);
    const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
    if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return null;
    if (!ts.isVariableDeclarationList(decl.parent) || (decl.parent.flags & ts.NodeFlags.Const) === 0) return null;
    return createRequireBaseCallOf(L, decl.initializer) !== null ? decl.getSourceFile() : null;
  }

/** The static require of `R("spec")` through a createRequire binding:
   * the literal specifier plus the file anchoring relative resolution.
   * Null when the callee is not a createRequire-made require; a matching
   * callee with a non-literal (or missing) specifier answers spec null,
   * so the call lowering fences by name instead of falling through to
   * the generic call paths. */
  export function createRequireSpecOf(
    L: Lowerer,
    call: ts.CallExpression,
  ): { spec: string | null; baseFile: ts.SourceFile } | null {
    if (L.chainBlocked(call)) return null;
    const baseFile = createRequireCalleeFileOf(L, call.expression);
    if (baseFile === null) return null;
    if (call.arguments.length !== 1) return { spec: null, baseFile };
    const a = call.arguments[0]!;
    return { spec: ts.isStringLiteralLike(a) ? a.text : null, baseFile };
  }

/** The builtin module a `const api = ns as unknown as SomeShape` binding
   * names, or null. The cast changes only the static view of the SAME module
   * object, so member uses resolve through the namespace tables like any
   * other namespace binding and the declaration is alias plumbing. */
  export function builtinNamespaceCastAliasOf(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): string | null {
    if (!ts.isIdentifier(nameNode) || init === undefined) return null;
    const decl = nameNode.parent;
    if (!ts.isVariableDeclaration(decl) || (decl.parent.flags & ts.NodeFlags.Const) === 0) return null;
    const inner = stripTypeCasts(init);
    if (inner === init || !ts.isIdentifier(inner)) return null;
    return L.builtinNamespaceModuleOf(inner);
  }

/** True for `const fs = require("node:fs")` through a createRequire
   * binding — a builtin namespace import in const clothing: alias
   * plumbing with no storage (uses resolve through
   * builtinNamespaceModuleOf's createRequire arm); both declaration
   * walks skip by this test. */
  export function createRequireNamespaceDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!ts.isIdentifier(nameNode) || init === undefined) return false;
    const call = stripTypeCasts(init);
    if (!ts.isCallExpression(call)) return false;
    const cr = createRequireSpecOf(L, call);
    return cr !== null && cr.spec !== null && canonicalBuiltinModule(cr.spec) !== null;
  }

/** `require("spec")` through a createRequire binding — the erasure per
   * target. Builtins are reached here only OUTSIDE the const-namespace-
   * binding shape (that declaration erases; member uses resolve through
   * the namespace tables) and fence toward it. A relative .json document
   * bakes: the file's text validates as JSON at compile time and the
   * call lowers to json.parse over the baked literal — JSON.parse's
   * checked-dynamic `unknown` stance, and exactly Node's value (require
   * of JSON IS JSON.parse of the file; the per-call re-parse forgoes
   * Node's module-cache identity, unobservable without mutation). A bare
   * specifier NOTHING installed resolves compiles to Node's catchable
   * MODULE_NOT_FOUND throw (the optional-dependency try/require
   * pattern); an installed package loads through the island's
   * require-condition entry under --dynamic (collectCreateRequires
   * embedded it) and reports the requires-dynamic diagnostic in a static
   * build. Null when the callee is not a createRequire require. */
  export function lowerCreateRequireCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr | null {
    const cr = createRequireSpecOf(L, call);
    if (cr === null) return null;
    if (cr.spec === null) {
      L.noLowering(
        "createRequire's require with this argument shape",
        call,
        "the compiled module graph is fixed at build time — the one lowered form is require(\"<static string literal>\")",
      );
    }
    const spec = cr.spec;
    if (canonicalBuiltinModule(spec) !== null) {
      L.unsupported(
        "SC1090",
        call,
        `module namespace objects as values (bind it first: const m = require("${spec}"), then access members through the binding)`,
      );
    }
    if (spec.startsWith("#")) {
      L.noLowering(
        `createRequire's require of the '${spec}' project import`,
        call,
        "imports-field specifiers have no require lowering yet — import the target statically",
      );
    }
    if (isRelativeSpecifier(spec) || spec.startsWith("/")) {
      if (!spec.endsWith(".json")) {
        L.noLowering(
          `createRequire's require of '${spec}'`,
          call,
          "relative requires lower for .json documents only — a program module is a static import",
        );
      }
      const abs = spec.startsWith("/")
        ? spec
        : resolve(dirname(cr.baseFile.fileName), spec);
      // Tracked: a createRequire'd JSON document is a semantic INPUT, so
      // the early build cache must see its bytes.
      const text: string | null = trackedReadFile(abs);
      if (text === null) {
        L.noLowering(
          `createRequire's require of '${spec}' (no file at ${abs})`,
          call,
          "the required document resolves at build time — check the path against the requiring file",
        );
      }
      try {
        JSON.parse(text);
      } catch (e) {
        L.pushDiag(invalidJsonModuleDiag(abs, e instanceof Error ? e.message : String(e), loc));
        throw new PoisonError();
      }
      return {
        kind: "libCall",
        fn: "json.parse",
        args: [{ kind: "strLit", value: text, type: STRING, loc }],
        type: DYN,
        loc,
      };
    }
    // Bare package specifiers. --npm-static opt-ins are program modules —
    // their exports bind through static imports, not a require value.
    const pkgName = spec.startsWith("@")
      ? spec.split("/").slice(0, 2).join("/")
      : spec.split("/")[0]!;
    if (isNpmStaticPackage(pkgName)) {
      L.noLowering(
        `createRequire's require of the --npm-static package '${pkgName}'`,
        call,
        "the opted-in package compiles as program modules — import it statically",
      );
    }
    const refusal = probeNodeRequireRefusal(cr.baseFile.fileName, spec);
    if (refusal !== null) {
      // Node's require-site MODULE_NOT_FOUND, catchable — the compiled
      // expression IS that throw (the typed dummy is abandoned by the
      // pending check's unwind).
      return nodeThrowExpr(0, "MODULE_NOT_FOUND", refusal.message, DYN, loc);
    }
    if (!L.dynamic) {
      L.pushDiag(requiresDynamicImportDiag(pkgName, loc));
      throw new PoisonError();
    }
    const res = L.createRequireImports.get(`${cr.baseFile.fileName}\u0000${spec}`);
    if (res === undefined) {
      // Collection never saw the site (a shape this walk and that walk
      // disagree on) — fence rather than mis-embed.
      L.noLowering(`createRequire's require of '${spec}'`, call, undefined);
    }
    if (res === "") throw new PoisonError(); // reported at collection
    // A CJS facade's default IS module.exports (Node's require answer);
    // an ESM-resolved entry answers its namespace (Node's require(esm)).
    const exportName = res.format === "esm" ? "*" : "default";
    return {
      kind: "libCall",
      fn: "island.import",
      args: [
        { kind: "strLit", value: res.entryKey, type: STRING, loc },
        { kind: "strLit", value: exportName, type: STRING, loc },
        { kind: "strLit", value: spec, type: STRING, loc },
      ],
      type: JSVAL,
      loc,
    };
  }

/* ── the ambient CommonJS `require`, off the statement path ───────────
 * `const x = require("./m")` at a module's top level is an IMPORT: the
 * bindings are alias plumbing and program.ts already put the edge in the
 * module order. What arrives HERE is every other position — a require
 * inside a function, a require whose specifier is not a written literal,
 * a require whose value is consumed as a value — and until this pass the
 * whole family reached the callee-as-a-value fence, which under a JS
 * file's deferred-fence stance meant the program's own `try/catch`
 * swallowed a compiler refusal and carried on with `null`. Node's answer
 * there is not `null`: it is a module, or a THROW. A construct this file
 * cannot answer exactly is a BUILD refusal.
 *
 * The arms this can serve exactly, and the one it refuses:
 *
 *  1. A WRITTEN (or const-folded) specifier the BUILD can prove Node does not
 *     resolve compiles to Node's own catchable MODULE_NOT_FOUND — message and
 *     code — which is the optional-dependency `try { require("x") } catch {}`
 *     idiom. These answer through probeNodeRequireRefusal.
 *  2. Everything Node itself rejects before it resolves anything — a
 *     non-string id, the empty string — throws Node's TypeError.
 *  3. A require whose specifier is a RUN-TIME value is a BUILD REFUSAL
 *     (SC2020): the module value it would have to produce is a module
 *     namespace object, which has no value representation in a compiled
 *     program, and the graph is fixed at build time. It used to compile to a
 *     run-time verdict whose "something might resolve this" arm was a
 *     fence; there is no such arm any more.
 *
 * MODULE_NOT_FOUND is only ever emitted where the build PROVED nothing
 * resolves. */

/** True when `callee` is the ambient CommonJS `require` — the module-scope
   * binding Node defines in a CommonJS module, not a local of that name and
   * not a createRequire-made one (those have their own lowering). ES modules
   * stay out: Node defines no `require` there at all. */
  function isAmbientCjsRequire(L: Lowerer, callee: ts.Expression): boolean {
    if (!ts.isIdentifier(callee) || callee.text !== "require") return false;
    if (!L.isStdlibGlobal(callee, "require")) return false;
    return isCjsJsFile(callee.getSourceFile());
  }

/** The specifier a require call names when it is knowable at COMPILE time:
   * a written string literal, or any expression whose checker type is a
   * string LITERAL type — `const N = "./m"; require(N)` is the same require
   * as `require("./m")`, and answering it differently is how a constant one
   * binding away used to become a silent `null`. Null when the specifier is
   * a genuine run-time value. */
  function comptimeSpecifierOf(L: Lowerer, arg: ts.Expression): string | null {
    if (ts.isStringLiteralLike(arg)) return arg.text;
    const t = L.typeOf(arg);
    if (t.isStringLiteralType()) {
      const v = (t as { value?: unknown }).value;
      if (typeof v === "string") return v;
    }
    return null;
  }

/** Node's own argument errors for a WRITTEN require specifier, or null
   * when the specifier is one Node would go on to resolve.
   *
   * Node validates the id BEFORE it resolves anything, and the empty
   * string is the one such error a written specifier can spell (a
   * non-string literal is not a specifier at all). Handing it to the
   * node_modules walk would answer "something resolves this" for
   * join(dir, "node_modules", "") — the node_modules directory itself — and
   * keep a refusal where Node throws a coded TypeError.
   *
   * Both the expression path and the statement path (lower-stmts' bare
   * `require(x);`) call this, because a require in statement position
   * never reaches the expression path at all. */
  export function nodeRequireArgumentError(spec: string, loc: SrcLoc): IrExpr | null {
    if (spec !== "") return null;
    return nodeThrowExpr(
      1,
      "ERR_INVALID_ARG_VALUE",
      "The argument 'id' must be a non-empty string. Received ''",
      DYN,
      loc,
    );
  }

/** The ambient `require(...)` call, off the import-statement path. Null
   * when the callee is not that require, when the call shape is one Node
   * itself would not treat as a plain require (no argument, a spread), or
   * when the existing machinery already serves the site — the caller then
   * falls through exactly as before. */
  export function lowerBareRequireCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (!isAmbientCjsRequire(L, call.expression)) return null;
    if (call.arguments.length !== 1) return null;
    const arg = call.arguments[0]!;
    if (ts.isSpreadElement(arg)) return null;
    const sf = call.getSourceFile();

    const spec = comptimeSpecifierOf(L, arg);
    if (spec !== null) {
      const argErr = nodeRequireArgumentError(spec, loc);
      if (argErr !== null) return argErr;
      // A specifier NOTHING installed resolves: Node throws at the require
      // site, catchably, and the compiled expression IS that throw. Every
      // other static specifier keeps whatever the existing paths do with
      // it (the module edge, the builtin alias, or the fence).
      const refusal = probeNodeRequireRefusal(sf.fileName, spec);
      if (refusal !== null) return nodeThrowExpr(0, "MODULE_NOT_FOUND", refusalMessage(L, call, spec, refusal.message), DYN, loc);
      {
        // A relative file nothing resolves is the same throw.
        const rel = relativeRequireRefusal(L.requireThrowCtx, call.getSourceFile(), spec);
        if (rel !== null) return nodeThrowExpr(0, "MODULE_NOT_FOUND", refusalMessage(L, call, spec, rel.message), DYN, loc);
        // A module whose own body always throws: the require runs that body,
        // which throws, so the value the expression would hand back never
        // exists. The compiled expression is the init call followed by an
        // unreachable undefined of the checked-dynamic kind.
        const dep = canonicalBuiltinModule(spec) === null ? L.requireDepOf(spec, call) : null;
        if (dep !== null && moduleInitAlwaysThrows(L.requireThrowCtx, dep)) {
          const init = L.requireInitStmt(spec, call);
          if (init !== null) {
            return { kind: "seqExpr", stmts: [init], result: dynUndefinedExpr(loc), type: DYN, loc };
          }
        }
      }
      // A compiled program module named by a literal, used as an EXPRESSION
      // operand (`opts.Client || require('pg').Client`). The statement hoist
      // (js-desugar) leaves a require under a `||`/`&&`/`??` right operand or
      // a conditional where it stands, so it reaches here: the same snapshot
      // the statement-level `const m = require(lit)` reads, produced by the
      // module's own init at THIS evaluation point (requireDepValueOf).
      {
        const edge = canonicalBuiltinModule(spec) === null ? L.requireDepOf(spec, call) : null;
        if (edge !== null) {
          const fc = fnCtorExportValueOf(L, edge, spec, call, loc);
          if (fc !== null) return fc;
          const v = requireDepValueOf(L, edge, loc);
          if (v !== null) return v;
        }
      }
      // A JSON document read as a value: the one baked global of that file.
      const jsonSf = jsonModuleOfRequire(L, call);
      const jg = jsonSf !== null ? L.jsonRequireGlobals.get(jsonSf.fileName) : undefined;
      if (jg !== undefined) return { kind: "varRef", localId: jg.id, type: jg.type, loc };
      return null;
    }

    // A RUN-TIME specifier. The value this would have to answer is a
    // module namespace object, so the only compiled answers are Node's
    // throws and the site's own refusal — but WHICH one is a run-time
    // question, decided against the set of bare specifier roots the build
    // could not rule out.
    // `require` is declared to answer `any`, which maps to NOTHING (that
    // unmappable type IS the SC2011 this replaces) — so the answer's type
    // is the checked-dynamic kind a JS file gives every `any` binding.
    // A file whose checker resolved the call to something narrower keeps
    // the old fence rather than handing that context a dyn.
    const mapped = L.mapTypeOf(L.typeOf(call));
    if (mapped !== null && mapped.kind !== "dyn") return null;
    // A require whose enclosing function a whole-file value-flow proof pins
    // down (never invoked, or invoked only with specifiers Node cannot
    // resolve) is exact without any module value (lower-require-dead).
    const proven = lowerProvenRuntimeRequire(L, call, loc);
    if (proven !== null) return proven;
    return runtimeSpecifierRequire(L, call);
  }

/** `require(lit)` of a compiled module whose whole export is
   * `module.exports = new Ctor(...)` (FN_CTOR_EXPORT_GLOBALS, lower-modules):
   * the value is that export global, the same storage the statement-level
   * `const m = require(lit)` alias reads. The module's init runs first, at
   * this evaluation point. Null for any other export shape (the caller's
   * namespace snapshot then answers, or refuses). */
  function fnCtorExportValueOf(L: Lowerer, dep: ts.SourceFile, spec: string, call: ts.CallExpression, loc: IrExpr["loc"]): IrExpr | null {
    for (const st of dep.statements) {
      if (!ts.isExpressionStatement(st)) continue;
      let e: ts.Expression = st.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !isModuleExportsAccess(e.left)) continue;
      const g = L.globalsByDeclNode.get(e);
      if (g === undefined || !FN_CTOR_EXPORT_GLOBALS.has(g)) return null;
      const init = L.requireInitStmt(spec, call);
      if (init === null) return null;
      return { kind: "seqExpr", stmts: [init], result: { kind: "varRef", localId: g.id, type: g.type, loc }, type: g.type, loc };
    }
    return null;
  }

/** The run-time-specifier arm: a `require(x)` whose specifier is not a
   * build-time constant. The value it would have to answer is a module
   * namespace object, and the compiled module graph is fixed at build time:
   * a specifier nothing installed resolves is Node's MODULE_NOT_FOUND, but a
   * specifier something might resolve needs that module's exports as a
   * value, which a linked program does not have. Which of the two a given
   * run-time string is cannot be known at build time, so the construct is a
   * COMPILE REFUSAL (SC2020). It used to compile to a verdict that threw
   * MODULE_NOT_FOUND or, for a specifier the build could not rule out, a
   * fatal runtime refusal. */
  function runtimeSpecifierRequire(L: Lowerer, node: ts.Node): never {
    return L.noLowering(
      "require() with a run-time specifier",
      node,
      "the compiled module graph is fixed at build time: a specifier nothing installed resolves compiles to Node's MODULE_NOT_FOUND, and every other one needs the module's exports as a value",
    );
  }

/** `require` NOT called: `const r = require`, `[require]`, `{ q: require }`,
   * `use(require)`. A function value of `require` would have to answer every
   * specifier a caller passes, which is the run-time-specifier require
   * (runtimeSpecifierRequire) and has no static lowering, so taking it as a
   * value is a compile refusal. (The earlier identity-token spelling was a
   * string where Node has a function, and the function it became answered
   * through a runtime refusal.) */
  export function requireFnValueOf(L: Lowerer, expr: ts.Identifier): IrExpr | null {
    if (expr.text !== "require" || !isAmbientCjsRequire(L, expr)) return null;
    return L.noLowering(
      "require taken as a value",
      expr,
      "calling it would need the run-time-specifier require, which has no static lowering: the compiled module graph is fixed at build time",
    );
  }

/** The four properties Node defines on the CommonJS `require` function,
   * taken as VALUES: `resolve`, `main`, `extensions`, `cache`. Measured
   * against Node v25.9.0 — `Object.keys(require)` is exactly those four,
   * in that order, and every one of them is defined.
   *
   * All four answered `undefined` on BOTH backends, at exit 0, with no
   * diagnostic. Measured at main `51609fb1` from a CommonJS JavaScript
   * source:
   *
   *   require.main === undefined         Node false      compiled TRUE
   *   typeof require.resolve             Node "function" compiled "undefined"
   *   require.cache === undefined        Node false      compiled TRUE
   *   require.extensions === undefined   Node false      compiled TRUE
   *
   * That is four SILENT wrong answers on the one binding this row is
   * about, and the canonical CommonJS entry-point test — `if
   * (require.main === module)` — takes the WRONG BRANCH through it. A
   * refusal is the loud direction and this is where the four take it.
   *
   * Only these four names are claimed. `require` has a real function
   * value (requireFnValueOf), and an arbitrary property of a function IS
   * `undefined` in JavaScript — `require.zzz` answers undefined and Node
   * agrees — so widening this to every name would turn a right answer
   * into a refusal.
   *
   * Why none of the four has a value: `main` and `cache` are Module
   * objects belonging to a LOADER, and a compiled program links its
   * modules instead of loading them, so there is no Module and no cache
   * to hand back; `extensions` is that same loader's extension table.
   * `resolve` is the one of the four that is servable in principle — its
   * answer is a PATH STRING, not a module value, so the module-namespace
   * wall the rest of this file describes does not stand in front of it —
   * and it refuses here rather than answering `undefined` until somebody
   * builds it.
   *
   * `require.main.filename` keeps its exact answer: that chain is
   * claimed whole in lower-exprs, ahead of this, and never lowers
   * `require.main` on its own. */
  export function requireMemberFence(L: Lowerer, expr: ts.PropertyAccessExpression): void {
    if (!ts.isIdentifier(expr.name)) return;
    if (!isAmbientCjsRequire(L, expr.expression)) return;
    const hint = REQUIRE_MEMBER_FENCE_HINTS[expr.name.text];
    if (hint === undefined) return;
    L.unsupported("SC1090", expr, hint);
  }

/** One hint per name, each stating what Node has there and why a linked
   * program does not. */
  const REQUIRE_MEMBER_FENCE_HINTS: Readonly<Record<string, string | undefined>> = {
    main: "require.main as a value (Node's entry Module object — a linked program has no Module objects; require.main.filename lowers to the entry file's own path)",
    cache: "require.cache (a compiled program links its modules instead of loading them, so no module cache object exists to hand back)",
    extensions: "require.extensions (a runtime loader's extension table, and a compiled program has no runtime loader)",
    resolve: "require.resolve as a value (module resolution is decided at build time; the answer is a path, not a module, so this is servable — nothing serves it yet)",
  };
/** `const r = require` — the DECLARATION’s type.
   *
   * `require`'s declared type is NodeRequire, a call signature plus four
   * properties, which maps NOWHERE. Without this arm the binding takes the
   * checked-dynamic slot an unmappable JS binding gets, and `require === r`
   * then fences on `unknown` where it used to answer Node’s `true` — the
   * identity-token spelling compared two mentions of one interned string.
   * The value form is a zero-capture closure over one lifted function per
   * file, so with the slot typed as the value the comparison is pointer
   * identity and answers `true` again.
   *
   * An explicit annotation is never overridden (the same rule
   * builtinFnValueDeclType states): only the UNANNOTATED form reaches
   * here. Null for every other declaration. */
  export function requireFnValueDeclType(L: Lowerer, decl: ts.VariableDeclaration): IrType | null {
    if (decl.type !== undefined || decl.initializer === undefined) return null;
    let inner: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (!ts.isIdentifier(inner) || inner.text !== "require") return null;
    if (!isAmbientCjsRequire(L, inner)) return null;
    return funcOf([DYN], DYN);
  }
/** The builtin modules whose `constants` object bakes as literals at
   * every access site (the fs.constants precedent, scaled up): http2's
   * full Node v24 table, and crypto's OpenSSL-constant table. The object
   * itself never materializes at runtime. */
  const BUILTIN_CONSTANTS_TABLES: Record<string, { table: Record<string, number | string>; hint: string } | undefined> = {
    http2: {
      table: HTTP2_CONSTANTS,
      hint: "the table bakes Node v24's 240 members as literals — this name is not one of them",
    },
    crypto: {
      table: CRYPTO_CONSTANTS,
      hint: "the table bakes Node v24's crypto.constants members as literals — this name is not one of them",
    },
    // Node v24.15.0 on 64-bit: buffer.constants (the runtime's own `constants` object holds the same two numbers).
    buffer: {
      table: { MAX_LENGTH: 9007199254740991, MAX_STRING_LENGTH: 536870888 },
      hint: "the table bakes Node v24's buffer.constants members as literals — this name is not one of them",
    },
    zlib: {
      table: ZLIB_CONSTANTS,
      hint: "the table bakes Node v24's zlib.constants members as literals — this name is not one of them",
    },
  };

/** The module whose baked-constants OBJECT `node` denotes, or null — any
   * of the spellings: `http2.constants`/`crypto.constants` through a
   * namespace/require binding, a destructured or member-bound `constants`
   * alias from the module, or `require("http2").constants` inline. The
   * object itself never materializes; each member read bakes as its
   * literal. */
  export function builtinConstantsModuleOf(L: Lowerer, node: ts.Expression): string | null {
    let module: string | null = null;
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      if (node.name.text !== "constants") return null;
      const bi = L.builtinMemberOf(node);
      if (bi) module = bi.module;
      else {
        const spec = requireSpecOf(node.expression);
        module = spec !== null ? canonicalBuiltinModule(spec) : null;
      }
    } else if (ts.isIdentifier(node)) {
      const bi = builtinImportOf(L, node);
      if (bi !== null && bi.member === "constants") module = bi.module;
    }
    return module !== null && own(BUILTIN_CONSTANTS_TABLES, module) !== undefined ? module : null;
  }

/** `constants.NGHTTP2_CANCEL` / `constants.SSL_OP_NO_TICKET` (any baked-
   * constants spelling) → the literal; unknown members fence by name.
   * Null when the receiver is not a baked constants object (the property
   * chain keeps trying). */
  export function lowerBuiltinConstantsProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    const module = builtinConstantsModuleOf(L, expr.expression);
    if (module === null) return null;
    const entry = BUILTIN_CONSTANTS_TABLES[module]!;
    const value = own(entry.table, expr.name.text);
    if (value === undefined) {
      L.noLowering(`${module}.constants.${expr.name.text}`, expr, entry.hint);
    }
    return builtinConstLit(value, locOf(expr));
  }

/** True for any spelling of node:perf_hooks' `performance` object — the
   * named import binding, a namespace/default-import member, the require
   * twins (all through the shared builtin tables), or the GLOBAL Node
   * exposes without any import (the module export and the global are one
   * value; provenance-checked like console/process, so the bare
   * identifier and the globalThis.performance member both land here and
   * a user's own `performance` binding never does). */
  export function isPerfHooksPerformanceExpr(L: Lowerer, node: ts.Expression): boolean {
    if (L.isStdlibGlobal(node, "performance")) return true;
    if (ts.isIdentifier(node)) {
      const bi = builtinImportOf(L, node);
      return bi !== null && bi.module === "perf_hooks" && bi.member === "performance";
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const bi = L.builtinMemberOf(node);
      return bi !== null && bi.module === "perf_hooks" && bi.member === "performance";
    }
    return false;
  }

/** The node:perf_hooks spoke: `performance.now()` reads the runtime's
   * monotonic clock anchored at process start — Node's timeOrigin for a
   * compiled program, fractional milliseconds — and
   * `performance.now.bind(performance)` (the mockable-clock idiom's
   * getTimestamp) is the same clock as a plain () => number function
   * value. Other members on the performance object fence by name; null
   * for non-perf_hooks callees (the call chain keeps trying). */
  export function lowerPerfHooksCall(L: Lowerer, expr: ts.CallExpression, access: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(access)) return null;
    const loc = locOf(expr);
    if (access.name.text === "now" && isPerfHooksPerformanceExpr(L, access.expression)) {
      if (expr.arguments.length !== 0) {
        L.noLowering("performance.now with arguments", expr, "Node's performance.now takes none");
      }
      return { kind: "libCall", fn: "perf.now", args: [], type: F64, loc };
    }
    if (
      access.name.text === "bind" &&
      ts.isPropertyAccessExpression(access.expression) &&
      !access.expression.questionDotToken &&
      access.expression.name.text === "now" &&
      isPerfHooksPerformanceExpr(L, access.expression.expression)
    ) {
      if (expr.arguments.length !== 1 || !isPerfHooksPerformanceExpr(L, expr.arguments[0]!)) {
        L.noLowering(
          "this performance.now.bind form",
          expr,
          "performance.now.bind(performance) is the lowered function-value spelling",
        );
      }
      return {
        kind: "closure",
        fnName: perfNowFnValueOf(L),
        captures: [],
        type: funcOf([], F64),
        loc,
      };
    }
    if (isPerfHooksPerformanceExpr(L, access.expression)) {
      L.noLowering(
        `perf_hooks performance.${access.name.text}`,
        expr,
        "performance.now() — and its .bind(performance) function value — is the lowered surface",
      );
    }
    return null;
  }

/** The memoized () => number lifted wrapper behind
   * performance.now.bind(performance): a plain function value over the
   * same perf.now libCall. */
  function perfNowFnValueOf(L: Lowerer): string {
    const name = "%perf.now.value";
    if (!L.liftedFns.some((f) => f.name === name)) {
      const loc: SrcLoc = { file: "<builtin>", start: 0, end: 0 };
      L.liftedFns.push({
        name,
        params: [],
        returnType: F64,
        locals: [],
        body: [{ kind: "return", value: { kind: "libCall", fn: "perf.now", args: [], type: F64, loc }, loc }],
        loc,
      });
    }
    return name;
  }



/** True for `const { NGHTTP2_CANCEL, ... } = http2.constants` (and the
   * crypto.constants twin) — a plain object destructure (identifier
   * elements, renames allowed, no rest/defaults/nesting) over a baked
   * constants object whose every name is in its table. The declaration is
   * alias plumbing with no storage (lowerVarDecl and collectGlobals both
   * skip it); each USE reads its baked literal
   * (builtinConstantBindingOf). */
  export function builtinConstantsDestructureDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!ts.isObjectBindingPattern(nameNode) || !init) return false;
    const module = builtinConstantsModuleOf(L, init);
    if (module === null) return false;
    const table = BUILTIN_CONSTANTS_TABLES[module]!.table;
    return nameNode.elements.every(
      (el) =>
        !el.dotDotDotToken &&
        el.initializer === undefined &&
        el.name !== undefined &&
        ts.isIdentifier(el.name) &&
        (el.propertyName === undefined || ts.isIdentifier(el.propertyName)) &&
        own(table, ((el.propertyName as ts.Identifier | undefined) ?? (el.name as ts.Identifier)).text) !== undefined,
    );
  }

/** Resolves an identifier bound by a builtinConstantsDestructureDecl to
   * its baked literal value. Null for every other binding. */
  export function builtinConstantBindingOf(L: Lowerer, ident: ts.Identifier): IrExpr | null {
    const symbol = L.checker.getSymbolAtLocation(ident);
    const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
    if (!decl || !ts.isBindingElement(decl) || decl.dotDotDotToken || decl.initializer) return null;
    if (!ts.isObjectBindingPattern(decl.parent)) return null;
    const varDecl = decl.parent.parent;
    if (!ts.isVariableDeclaration(varDecl) || varDecl.initializer === undefined) return null;
    const module = builtinConstantsModuleOf(L, varDecl.initializer);
    if (module === null) return null;
    const key = decl.propertyName && ts.isIdentifier(decl.propertyName)
      ? decl.propertyName.text
      : decl.name !== undefined && ts.isIdentifier(decl.name) ? decl.name.text : null;
    if (key === null) return null;
    const value = own(BUILTIN_CONSTANTS_TABLES[module]!.table, key);
    if (value === undefined) return null;
    return builtinConstLit(value, locOf(ident));
  }

/** The literal `{ flag: true/false }` options shape: every property a
 * plain assignment with an identifier name from `allowed` and a boolean
 * LITERAL value (nothing to evaluate, so folding it away preserves JS
 * semantics exactly). Null for anything else — spreads, computed keys,
 * non-literal values, unknown flags. */
/** An options object literal split into literal-boolean flags (`allowed` —
 * these change WHICH lowering fires, so they must be spelled true/false)
 * and expression-valued members (`exprKeys` — number options like
 * maxRetries, lowered by the caller as ordinary expressions). Null when
 * any other member appears. */
function literalBoolOptions(
  L: Lowerer,
  node: ts.Expression,
  allowed: string[],
  exprKeys: string[] = [],
): { bools: Record<string, boolean>; exprs: Record<string, ts.Expression> } | null {
  void L;
  if (!ts.isObjectLiteralExpression(node)) return null;
  const bools: Record<string, boolean> = {};
  const exprs: Record<string, ts.Expression> = {};
  for (const p of node.properties) {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return null;
    if (exprKeys.includes(p.name.text)) {
      exprs[p.name.text] = p.initializer;
      continue;
    }
    if (!allowed.includes(p.name.text)) return null;
    if (p.initializer.kind === ts.SyntaxKind.TrueKeyword) bools[p.name.text] = true;
    else if (p.initializer.kind === ts.SyntaxKind.FalseKeyword) bools[p.name.text] = false;
    else return null;
  }
  return { bools, exprs };
}

/** One member of an options object literal: a plain `name: value`
 * assignment, or the shorthand `{ cwd }` — whose value IS the named
 * binding (the identifier lowers like any other read). Null for spreads,
 * computed keys, and accessors, which the callers fence. */
function optionMember(p: ts.ObjectLiteralElementLike): { name: string; value: ts.Expression } | null {
  if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
    return { name: p.name.text, value: p.initializer };
  }
  if (ts.isShorthandPropertyAssignment(p)) {
    const shName = p.name as ts.Identifier; // shorthand names are identifiers
    return { name: shName.text, value: shName };
  }
  return null;
}

/** One builtin-module function call → its libCall. Completes the call to
   * the table's exact shape: variadicPack functions (path.join/resolve)
   * accept any arity — or ONE spread of a string[] — and pack the
   * arguments into a single array-literal argument; `defaults` complete
   * omitted trailing arguments. fs.readFileSync keeps its historical
   * per-site checks (the encoding must be the literal "utf8"). */
  /** fs._toUnixTimestamp — the (underscore-stable) seconds coercion the
   * utimes family runs on its time arguments: finite numbers pass
   * (negatives answer now/1000, Node's shape), numeric STRINGS coerce
   * through ToNumber's loose-equality gate, everything else throws
   * Node's exact ERR_INVALID_ARG_TYPE. The argument crosses as a dyn
   * value so the runtime renders the Received tail. Null when this is
   * not that call (the table fence stays for other shapes). */
  export function lowerFsToUnixTimestampCall(L: Lowerer, expr: ts.CallExpression,
    bi: { module: string; member: string },
    loc: SrcLoc,): IrExpr | null {
    if (bi.module !== "fs" || bi.member !== "_toUnixTimestamp") return null;
    if (expr.arguments.length !== 1 || ts.isSpreadElement(expr.arguments[0]!)) return null;
    const raw = L.lowerExpr(expr.arguments[0]!);
    if (raw.type.kind === "dyn" || raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
      const arg: IrExpr = raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
      return { kind: "libCall", fn: "fs.toUnixTimestamp", args: [arg], type: F64, loc };
    }
    return null;
  }

  /** `Error.captureStackTrace(target[, constructorOpt])` over an Error-rooted object: V8
   * formats the stack header at the call, and this runtime's zero-frame capture IS that
   * header (name: message), memoised into the `%stack` slot at the first read, and V8
   * formats lazily at that first read too — so the call only forgets the memo
   * (error.captureStack) and answers nothing. `constructorOpt`
   * only trims frames, and no frames are captured, so it is not evaluated (a bare name or
   * member path: nothing there to observe). A receiver that is not an Error-rooted class
   * instance, a spread, or a computed constructorOpt keeps the standard-library refusal. */
  export function lowerErrorCaptureStackTraceCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.dynamic || L.chainBlocked(call) || access.questionDotToken) return null;
    if (L.stdlibGlobalMember(access, "Error") !== "captureStackTrace") return null;
    const args = call.arguments;
    if (args.length < 1 || args.length > 2 || args.some((a) => ts.isSpreadElement(a))) return null;
    if (args[1] !== undefined) {
      let opt: ts.Expression = args[1];
      while (ts.isParenthesizedExpression(opt) || ts.isNonNullExpression(opt)) opt = opt.expression;
      const plain = (e: ts.Expression): boolean =>
        ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword ||
        (ts.isPropertyAccessExpression(e) && !e.questionDotToken && plain(e.expression));
      if (!plain(opt)) return null;
    }
    const target = L.lowerExpr(args[0]!);
    // A plain object held as a checked-dynamic value (`const holder = {}`
    // that the capture writes): the header is formatted at the call and
    // installed as a hidden own `stack` (scr_dyn_capture_stack).
    if (target.type.kind === "dyn") {
      return { kind: "libCall", fn: "dyn.captureStack", args: [target], type: VOID, loc: locOf(call) };
    }
    // A primitive (or any other value with a dyn form that is not an object a
    // `stack` can live on) answers V8's TypeError at run time.
    if (
      target.type.kind !== "object" &&
      (target.type.kind === "f64" || target.type.kind === "string" || target.type.kind === "bool" || target.kind === "unitLit")
    ) {
      const boxed: IrExpr = { kind: "dynFrom", value: target, type: DYN, loc: locOf(call) };
      return { kind: "libCall", fn: "dyn.captureStack", args: [boxed], type: VOID, loc: locOf(call) };
    }
    if (target.type.kind !== "object") return null;
    let rooted = false;
    for (let c = L.classes.get(target.type.className) ?? null; c; c = c.base) {
      if (c.def.name === "%Error") rooted = true;
    }
    if (!rooted) return null;
    return {
      kind: "libCall",
      fn: "error.captureStack",
      args: [L.upcastTo(target, "%Error")],
      type: VOID,
      loc: locOf(call),
    };
  }

  /** `zlib.<op>Sync(data[, options])` and `zlib.<op>(data[, options], callback)`
   * over operands the table's Buffer-only rows cannot take: an untyped or
   * string/TypedArray `data`, or an options bag (maxOutputLength, level, ...).
   * Both cross as checked-dynamic values and the runtime applies Node's own
   * validation and options (scr_zlib_sync_dyn / scr_zlib_cb_dyn). The plain
   * one-Buffer sync call keeps its direct lowering (null here). */
  export function lowerZlibDynCall(L: Lowerer, expr: ts.CallExpression,
    bi: { module: string; member: string },
    loc: SrcLoc,): IrExpr | null {
    if (bi.module !== "zlib") return null;
    const SYNC: Record<string, number> = {
      deflateSync: 0, inflateSync: 1, gzipSync: 2, gunzipSync: 3, unzipSync: 4, deflateRawSync: 5, inflateRawSync: 6,
    };
    const ASYNC: Record<string, number> = {
      deflate: 0, inflate: 1, gzip: 2, gunzip: 3, unzip: 4, deflateRaw: 5, inflateRaw: 6,
    };
    const sync = Object.prototype.hasOwnProperty.call(SYNC, bi.member);
    const async_ = Object.prototype.hasOwnProperty.call(ASYNC, bi.member);
    if (!sync && !async_) return null;
    const args = expr.arguments;
    if (args.some(ts.isSpreadElement)) return null;
    if (sync ? args.length < 1 || args.length > 2 : args.length < 1 || args.length > 3) return null;
    if (sync && args.length === 1) {
      const dataIr = L.mapTypeOf(L.typeOf(args[0]!));
      if (dataIr?.kind === "bytes" && dataIr.elem === "u8") return null;
    }
    const asDyn = (node: ts.Expression): IrExpr | null => {
      const v = L.lowerExpr(node);
      if (v.type.kind === "dyn") return v;
      if (v.kind === "unitLit" || L.dynConvertible(v.type)) return { kind: "dynFrom", value: v, type: DYN, loc: locOf(node) };
      return null;
    };
    const dyns: IrExpr[] = [];
    for (const a of args) {
      const d = asDyn(a);
      if (d === null) return null;
      dyns.push(d);
    }
    const op: IrExpr = { kind: "numLit", value: sync ? SYNC[bi.member]! : ASYNC[bi.member]!, type: F64, loc };
    if (sync) {
      return {
        kind: "libCall", fn: "zlib.syncDyn",
        args: [op, dyns[0]!, dyns[1] ?? dynUndefinedExpr(loc)],
        type: BYTES_U8, loc,
      };
    }
    return {
      kind: "libCall", fn: "zlib.cbDyn",
      args: [op, dyns[0]!, dyns[1] ?? dynUndefinedExpr(loc), dyns[2] ?? dynUndefinedExpr(loc)],
      type: VOID, loc,
    };
  }

  /** The fs validation-ladder spoke (checked-dynamic lane, JS sources
   * only — TypeScript keeps its compile fences): implemented-namespace
   * calls whose misuse Node rejects with typed errors lower to fs.*Chk
   * libCalls that replicate the validation ladder over dyn values and
   * throw Node's exact ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE /
   * ERR_OUT_OF_RANGE — the honest tail (the real operation where one
   * exists, the compiler-rendered SC2020 fence otherwise) runs only
   * after every validation passes, exactly Node's order. A tail that has no
   * real operation is not claimed here: those shapes (fs.mkdtemp, readFile,
   * opendirSync, watchFile, lchmod, read, the stream option forms) stay
   * with the table, which refuses them at build time. Null when this
   * is not a claimed member/shape (the table or fence path stands). */
/** An object-literal options argument whose member holds a value of the
 * wrong kind (flag: true, flush: "yes") has no lowering: the literal would
 * be fitted to the declared member type and the runtime would throw an
 * internal shape error where Node throws ERR_INVALID_ARG_VALUE /
 * ERR_INVALID_ARG_TYPE. The mismatch fences at build instead. `kinds` maps a
 * member name to the ts.TypeFlags its value may carry (null/undefined always
 * pass: Node reads them as absent). */
function fsOptionsKindFence(L: Lowerer, fn: string, node: ts.Expression | undefined,
  kinds: Readonly<Record<string, number>>): void {
  if (!node || !ts.isObjectLiteralExpression(node)) return;
  for (const p of node.properties) {
    const m = optionMember(p);
    if (!m) continue;
    const allowed = kinds[m.name];
    if (allowed === undefined) continue;
    const t = L.typeOf(m.value);
    const parts: readonly ts.Type[] = (t.flags & ts.TypeFlags.Union) ? (t as unknown as { types: ts.Type[] }).types : [t];
    const ok = parts.every((x) => (x.flags & (allowed | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0);
    if (!ok && allowed === 0) {
      L.noLowering(
        `${fn} with the option '${m.name}'`,
        m.value,
        "an AbortSignal is not honoured by the runtime yet; the write would run unaborted",
      );
    }
    if (!ok) {
      L.noLowering(
        `${fn} with the option '${m.name}' given a value of the wrong kind`,
        m.value,
        `the documented kind of '${m.name}' is checked at build time; a mistyped literal has no lowering`,
      );
    }
  }
}

/** writeFile/appendFile: the options slot of the four-argument form must be
 * PROVABLY signal-free. An AbortSignal in options would abort the write in Node
 * (cb(AbortError), and no write for a signal aborted before the open); no
 * runtime checks it. The slot admits undefined/null, a string (the encoding), a
 * number or boolean (no object can carry a signal), and a literal object with
 * no `signal` member, no spread and no computed key. Anything else (a variable,
 * a call, a spread literal) fences. The three-argument form is never checked:
 * Node's `callback ||= options` makes the third slot the callback. */
function fsWriteOptionsSignalFree(L: Lowerer, fn: string, expr: ts.CallExpression): void {
  const args = expr.arguments;
  // Node's `callback ||= options`: in the three-argument form the third slot IS
  // the callback, so no options object can take effect there.
  if (args.length < 4) return;
  const opt: ts.Expression | undefined = args[2];
  if (opt === undefined) return;
  let ok = false;
  if (opt.kind === ts.SyntaxKind.NullKeyword || ts.isStringLiteral(opt) || ts.isNumericLiteral(opt) ||
      opt.kind === ts.SyntaxKind.TrueKeyword || opt.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isIdentifier(opt) && opt.text === "undefined")) {
    ok = true;
  } else if (ts.isObjectLiteralExpression(opt)) {
    ok = opt.properties.every((p) => {
      if (ts.isSpreadAssignment(p)) return false;
      const name = p.name;
      if (!name || ts.isComputedPropertyName(name)) return false;
      const text = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
      return text !== "signal";
    });
  }
  if (!ok) {
    L.noLowering(
      `${fn} with options that are not provably signal-free`,
      opt,
      "an AbortSignal in the options would abort the write; only a literal options object without signal (or a string / undefined) lowers",
    );
  }
}

  export function lowerFsLadderCall(L: Lowerer, expr: ts.CallExpression,
    bi: { module: string; member: string },
    loc: SrcLoc,): IrExpr | null {
    if (bi.module !== "fs" && bi.module !== "fs/promises") return null;
    // The callback forms of readFile, exists, mkdtemp and read are claimed for
    // TypeScript too: their validation ladder and the runtime callbacks are the
    // same as JS, and a TS program that Node accepts (@types/node declares every
    // one of them) must not fence at build. Every other member keeps its JS-only
    // ladder and its TypeScript compile fence.
    const tsCallbackForm = bi.module === "fs" &&
      (bi.member === "readFile" || bi.member === "exists" || bi.member === "mkdtemp" || bi.member === "read" ||
        bi.member === "writeFile" || bi.member === "appendFile" || bi.member === "mkdir" ||
        bi.member === "unlink" || bi.member === "rename" || bi.member === "open" || bi.member === "close" ||
        bi.member === "write" || bi.member === "chmod" || bi.member === "readdir");
    const tsPromisesReaddir = bi.module === "fs/promises" && bi.member === "readdir";
    if (!isJsSourceFile(expr.getSourceFile()) && !tsCallbackForm && !tsPromisesReaddir) return null;
    const args = expr.arguments;
    if (args.some(ts.isSpreadElement)) return null;
    // Every ladder argument crosses as a dyn value; an argument that
    // cannot leaves the historical fence in place.
    const listsCallback = bi.module === "fs" && bi.member === "readdir";
    const dynArg = (node: ts.Expression | undefined): IrExpr | null => {
      if (!node) return dynUndefinedExpr(loc);
      // A callback literal's unannotated parameters carry what the runtime
      // delivers (a Buffer or a string, an Error or null), not what the
      // overload the checker picked says: they bind as checked-dynamic
      // values, narrowed by the program's own tests.
      const unknownParams: ts.Node[] = [];
      const forcedParams: ts.ParameterDeclaration[] = [];
      const lyingReads: ts.Node[] = [];
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        // readdir's listing slot (index 1) is `undefined` on a failure (Node calls back with the error alone) and an ARRAY otherwise: names,
        // Buffers or Dirent rows, annotated or contextually typed. Its IR parameter is the array | undefined union while the checker keeps the
        // declared array type, the lying-read shape (lyingRead): a guarded read and every typed array use work, and an unguarded member use is
        // Node's "Cannot read properties of undefined" TypeError. Every read of the parameter takes that path (statsRecvNodes is its opt-in set).
        if (listsCallback) {
          const p = node.parameters[1];
          if (p !== undefined && ts.isIdentifier(p.name) && !p.initializer && !p.questionToken && !p.dotDotDotToken &&
              !L.paramIrOverrides.has(p) && !L.chainNarrowedType.has(p.name)) {
            const declared = L.mapTypeOf(L.typeOf(p.name));
            if (declared?.kind === "array" &&
                (declared.elem.kind === "string" || declared.elem.kind === "record" || (declared.elem.kind === "bytes" && declared.elem.elem === "u8"))) {
              L.paramIrOverrides.set(p, dnsAnswerUnion(L, [declared, UNDEFINED_T]));
              forcedParams.push(p);
              const psym = L.resolveValueSymbol(p.name);
              if (psym !== null && node.body !== undefined) {
                ts.walkPreorder(node.body, (n) => {
                  if (ts.isIdentifier(n) && n.text === (p.name as ts.Identifier).text && L.resolveValueSymbol(n) === psym) {
                    L.statsRecvNodes.add(n);
                    lyingReads.push(n);
                  }
                  return undefined;
                });
              }
            }
          }
        }
        // Node calls back with the error ALONE on a failure, so a value slot (index 1 and up: the data, folder, descriptor or byte
        // count) an annotation declares as Buffer, string or number is `undefined` there. Its IR parameter is the union with undefined while
        // the checker keeps the declared type, the lying-read shape (lyingRead): a member use on it answers Node's TypeError naming the
        // property, and the failure path delivers Node's value instead of a run-time conversion failure that never runs the callback.
        node.parameters.forEach((p, idx) => {
          if (idx < 1 || !ts.isIdentifier(p.name) || !p.type || p.initializer || p.questionToken || p.dotDotDotToken) return;
          if (L.paramIrOverrides.has(p) || L.chainNarrowedType.has(p.name)) return;
          const declared = L.mapTypeOf(L.typeOf(p.name));
          if (declared === null || (declared.kind !== "string" && declared.kind !== "f64" && !(declared.kind === "bytes" && declared.elem === "u8"))) return;
          L.paramIrOverrides.set(p, dnsAnswerUnion(L, [declared, UNDEFINED_T]));
          forcedParams.push(p);
          // Every read of the parameter takes the lying-read path (statsRecvNodes is that opt-in set, the fs.Stats receivers' first):
          // a member use answers Node's TypeError naming the property, typeof / console.log / comparisons see the undefined arm.
          const psym = L.resolveValueSymbol(p.name);
          if (psym !== null && node.body !== undefined) {
            ts.walkPreorder(node.body, (n) => {
              if (ts.isIdentifier(n) && n.text === (p.name as ts.Identifier).text && L.resolveValueSymbol(n) === psym) {
                L.statsRecvNodes.add(n);
                lyingReads.push(n);
              }
              return undefined;
            });
          }
        });
        for (const p of node.parameters) {
          if (!ts.isIdentifier(p.name) || p.type || p.initializer || p.dotDotDotToken) continue;
          if (L.chainNarrowedType.has(p.name) || L.paramIrOverrides.has(p)) continue;
          L.chainNarrowedType.set(p.name, L.checker.getUnknownType());
          unknownParams.push(p.name);
          // ...and every read of it in the body (a read carries its own
          // checker type, which is the overload's).
          const psym = L.resolveValueSymbol(p.name);
          if (psym !== null) {
            ts.walkPreorder(node.body!, (n) => {
              if (ts.isIdentifier(n) && n.text === (p.name as ts.Identifier).text && L.resolveValueSymbol(n) === psym &&
                  !L.chainNarrowedType.has(n)) {
                L.chainNarrowedType.set(n, L.checker.getUnknownType());
                unknownParams.push(n);
                // A Buffer-typed call off the dyn value (`data.subarray(1, 3)`, `data.slice(2)`) is typed Buffer by the checker while its
                // receiver lowers dyn, so it lowers dyn too: the typed-array intrinsics a chained `.toString()`, `[0]` or `.length` would
                // pick are handed a dyn receiver (an internal error). Every link of such a chain is bound dyn as well, the way the
                // identifier is; chains that end in a string or number keep the checker's type, which a checked coercion meets.
                let cur: ts.Node = n;
                const links: ts.Node[] = [];
                for (;;) {
                  const par: ts.Node | undefined = cur.parent;
                  if (par === undefined) break;
                  if (ts.isParenthesizedExpression(par) || ts.isNonNullExpression(par) ||
                      ((ts.isPropertyAccessExpression(par) || ts.isElementAccessExpression(par)) && par.expression === cur)) {
                    links.push(par);
                    cur = par;
                    continue;
                  }
                  if (ts.isCallExpression(par) && par.expression === cur && L.mapTypeOf(L.typeOf(par))?.kind === "bytes") {
                    links.push(par);
                    for (const l of links) {
                      if (L.chainNarrowedType.has(l)) continue;
                      L.chainNarrowedType.set(l, L.checker.getUnknownType());
                      unknownParams.push(l);
                    }
                    links.length = 0;
                    cur = par;
                    continue;
                  }
                  break;
                }
              }
              return undefined;
            });
          }
        }
      }
      let raw: IrExpr;
      try {
        raw = L.lowerExpr(node);
      } finally {
        for (const n of unknownParams) L.chainNarrowedType.delete(n);
        for (const p of forcedParams) L.paramIrOverrides.delete(p);
        for (const n of lyingReads) L.statsRecvNodes.delete(n);
      }
      if (raw.type.kind === "dyn") return raw;
      if (raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
        return { kind: "dynFrom", value: raw, type: DYN, loc };
      }
      return null;
    };
    const dynArgs = (nodes: (ts.Expression | undefined)[]): IrExpr[] | null => {
      const out: IrExpr[] = [];
      for (const n of nodes) {
        const v = dynArg(n);
        if (v === null) return null;
        out.push(v);
      }
      return out;
    };
    const chk = (fn: IrLibFn, chkArgs: IrExpr[], type: IrType): IrExpr =>
      ({ kind: "libCall", fn, args: chkArgs, type, loc });
    if (bi.module === "fs/promises") {
      if (bi.member === "readdir" && args.length === 2) {
        // readdir(path, options): the sync ladder lists (scr_fs_readdir_dyn) behind a promise of the dyn listing, which meets the checker's
        // Promise<string[] | Dirent[] | Buffer[]> through the checked promise coercion, as the readdirSync option forms do
        const a = dynArgs([args[0], args[1]]);
        if (a === null) return null;
        const listing = chk("fsp.readdirDyn", a, { kind: "promise", inner: DYN });
        const want = L.irTypeOf(expr);
        return want.kind === "dyn" || (want.kind === "promise" && want.inner.kind === "dyn") ? listing : L.coerceToExpected(listing, want);
      }
      if (bi.member !== "lchmod" || args.length !== 2) return null;
      const a = dynArgs([args[0], args[1]]);
      return a && chk("fsp.lchmodChk", a, { kind: "promise", inner: VOID });
    }
    // The callback writers open, close, write and chmod cross only values whose
    // validation message the runtime renders exactly: a provably string, number,
    // null or undefined (a Buffer where the data or path is taken), a function
    // or such a scalar in a callback slot, and a literal options object whose
    // members are scalars. An object, array, boolean, any or unknown would reach
    // the message through the approximate inspector, so the call refuses at build
    // (the same refusal main gives every one of them).
    const SCALAR_KINDS = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
    const partsOfArg = (n: ts.Expression): readonly ts.Type[] => {
      const t = L.typeOf(n);
      return (t.flags & ts.TypeFlags.Union) ? (t as unknown as { types: ts.Type[] }).types : [t];
    };
    const scalarSlot = (n: ts.Expression | undefined): boolean =>
      n === undefined || partsOfArg(n).every((p) => (p.flags & SCALAR_KINDS) !== 0);
    const bufferSlot = (n: ts.Expression | undefined): boolean => n === undefined ||
      partsOfArg(n).every((p) => (p.flags & SCALAR_KINDS) !== 0 || /^(Buffer|Uint8Array)\b/.test(L.checker.typeToString(p)));
    const fnSlot = (n: ts.Expression | undefined): boolean => n === undefined ||
      partsOfArg(n).every((p) => (p.flags & SCALAR_KINDS) !== 0 ||
        L.checker.getCallSignatures(p).length > 0);
    const optsSlot = (n: ts.Expression): boolean => ts.isObjectLiteralExpression(n) &&
      n.properties.every((p) => ts.isPropertyAssignment(p) ? scalarSlot(p.initializer)
        : ts.isShorthandPropertyAssignment(p) ? scalarSlot(p.name as ts.Expression) : false);
    const anySlot = (n: ts.Expression | undefined): boolean =>
      n === undefined || scalarSlot(n) || fnSlot(n) || optsSlot(n);
    switch (bi.member) {
      case "exists": {
        // The REAL deprecated-API shape: the callback validates
        // synchronously (Node's one throwing arm), invalid paths answer
        // false THROUGH it, and the answer is asynchronous.
        // A provably-non-file `new URL('<literal>')` path (the suite's
        // https://foo probe): Node answers false through the callback
        // synchronously — the checked-dynamic tree has no URL kind, so the path slot
        // carries the unvalidatable token instead (construction of a
        // parseable literal is effect-free; file: URLs keep the fence —
        // they would need the real path conversion).
        let pathNode: ts.Expression | undefined = args[0];
        let pathExpr: IrExpr | null = null;
        if (pathNode && ts.isNewExpression(pathNode) && ts.isIdentifier(pathNode.expression) &&
            pathNode.expression.text === "URL" && L.mapTypeOf(L.typeOf(pathNode))?.kind === "url" &&
            pathNode.arguments?.length === 1 && ts.isStringLiteral(pathNode.arguments[0]!)) {
          let parsed: URL | null = null;
          try {
            parsed = new URL(pathNode.arguments[0]!.text);
          } catch {
            parsed = null;
          }
          if (parsed === null || parsed.protocol === "file:") return null;
          pathExpr = dynUndefinedExpr(loc);
          pathNode = undefined;
        }
        pathExpr ??= dynArg(pathNode);
        const cbExpr = dynArg(args[1]);
        if (pathExpr === null || cbExpr === null) return null;
        return chk("fs.existsChk", [pathExpr, cbExpr], DYN);
      }
      case "lchmodSync": {
        if (args.length > 2) return null;
        const a = dynArgs([args[0], args[1]]);
        return a && chk("fs.lchmodSyncChk", a, DYN);
      }
      case "mkdtemp": {
        // mkdtemp(prefix[, options], callback)
        if (args.length < 1 || args.length > 3) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.mkdtempCb", a, DYN);
      }
      case "mkdtempSync": {
        // The table serves the plain string 1-arg form.
        if (args.length === 1 && L.mapTypeOf(L.typeOf(args[0]!))?.kind === "string") return null;
        if (args.length > 2) return null;
        const a = dynArgs([args[0], args[1]]);
        return a && chk("fs.mkdtempSyncOpts", a, DYN);
      }
      case "readdir": {
        // readdir(path[, options], callback): the runtime ladder lists (scr_fs_readdir_cb); the listing slot is typed per its declaration
        if (args.length < 2 || args.length > 3) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.readdirCb", a, DYN);
      }
      case "readFile": {
        // readFile(path[, options], callback)
        if (args.length < 1 || args.length > 3) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.readFileCb", a, DYN);
      }
      case "writeFile":
      case "appendFile": {
        // writeFile(file, data[, options], callback): the four slots cross as
        // dyn values and the runtime resolves the callback (callback || options).
        if (args.length > 4) return null;
        fsWriteOptionsSignalFree(L, `fs.${bi.member}`, expr);
        fsOptionsKindFence(L, `fs.${bi.member}`, args[2], {
          encoding: ts.TypeFlags.StringLike,
          mode: ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike,
          flag: ts.TypeFlags.StringLike,
          flush: ts.TypeFlags.BooleanLike,
          // Node aborts a write whose AbortSignal is already aborted; no
          // signal reaches the runtime, so a literal signal fences (0 admits
          // only null/undefined).
          signal: 0,
        });
        const a = dynArgs([args[0], args[1], args[2], args[3]]);
        return a && chk(bi.member === "writeFile" ? "fs.writeFileCb" : "fs.appendFileCb", a, DYN);
      }
      case "mkdir": {
        // mkdir(path[, options], callback): a function in the options slot is the callback.
        if (args.length < 1 || args.length > 3) return null;
        fsOptionsKindFence(L, "fs.mkdir", args[1], {
          recursive: ts.TypeFlags.BooleanLike,
          mode: ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike,
        });
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.mkdirCb", a, DYN);
      }
      case "unlink": {
        if (args.length > 2) return null;
        const a = dynArgs([args[0], args[1]]);
        return a && chk("fs.unlinkCb", a, DYN);
      }
      case "rename": {
        // rename(oldPath, newPath, callback)
        if (args.length > 3) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.renameCb", a, DYN);
      }
      case "lchmod": {
        if (args.length > 3) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.lchmodCb", a, DYN);
      }
      case "open": {
        // open(path[, flags][, mode], callback): the argument count picks the
        // callback slot (a two-argument call's flags slot IS the callback), so
        // the count rides along as the last argument.
        if (args.length > 4) return null;
        const openProvable = bufferSlot(args[0]) && (args.length === 2 ? fnSlot(args[1])
          : args.length === 3 ? scalarSlot(args[1]) && (fnSlot(args[2]) || scalarSlot(args[2]))
          : args.length === 4 ? scalarSlot(args[1]) && scalarSlot(args[2]) && fnSlot(args[3]) : true);
        if (!openProvable) return null;
        const a = dynArgs([args[0], args[1], args[2], args[3]]);
        if (a === null) return null;
        return chk("fs.openCb", [...a, { kind: "numLit", value: args.length, type: F64, loc }], DYN);
      }
      case "close": {
        // close(fd[, callback])
        if (args.length > 2) return null;
        if (!scalarSlot(args[0]) || !fnSlot(args[1])) return null;
        const a = dynArgs([args[0], args[1]]);
        return a && chk("fs.closeCb", a, DYN);
      }
      case "write": {
        // write(fd, buffer | string, ...) over the six positional slots of Node's
        // signature; the callback is whichever slot Node resolves it from.
        if (args.length > 6) return null;
        if (!scalarSlot(args[0]) || !bufferSlot(args[1]) || !anySlot(args[2]) ||
            !args.slice(3).every((x) => scalarSlot(x) || fnSlot(x))) return null;
        const a = dynArgs([args[0], args[1], args[2], args[3], args[4], args[5]]);
        return a && chk("fs.writeCb", a, DYN);
      }
      case "chmod": {
        // chmod(path, mode, callback)
        if (args.length > 3) return null;
        if (!bufferSlot(args[0]) || !scalarSlot(args[1]) || !fnSlot(args[2])) return null;
        const a = dynArgs([args[0], args[1], args[2]]);
        return a && chk("fs.chmodCb", a, DYN);
      }
      case "read": {
        // read(fd, buffer, offsetOrOptions, length, position, callback) in
        // its 2- to 6-argument spellings; the count rides along.
        if (args.length < 1 || args.length > 6) return null;
        const a = dynArgs([args[0], args[1], args[2], args[3], args[4], args[5]]);
        if (a === null) return null;
        return chk("fs.readCb", [...a, { kind: "numLit", value: args.length, type: F64, loc }], DYN);
      }
      default:
        return null;
    }
  }

  export function lowerBuiltinModuleCall(L: Lowerer, expr: ts.CallExpression,
    bi: { module: string; member: string },
    fn: BuiltinModuleFn,
    loc: SrcLoc,): IrExpr {
    const name = expr.expression.getText();
    if (bi.module === "child_process" && bi.member === "spawnSync") {
      return L.lowerSpawnSyncCall(expr, loc);
    }
    if (bi.module === "child_process" && bi.member === "spawn") {
      return L.lowerSpawnCall(expr, loc);
    }
    if (bi.module === "fs" && bi.member === "watch") {
      return lowerFsWatchCall(L, expr, loc);
    }
    if (
      bi.module === "child_process" &&
      (bi.member === "execFileSync" || bi.member === "execSync")
    ) {
      return L.lowerExecSyncCall(expr, bi.member === "execSync", loc);
    }
    if (bi.module === "os" && bi.member === "networkInterfaces") {
      return lowerOsNetworkInterfacesCall(L, expr, loc);
    }
    // fs.readdirSync(path, { withFileTypes: true }) — the Dirent form:
    // routed BEFORE the 1-arg table completion. The options must be an
    // object literal with withFileTypes: true (encoding "utf8"/"utf-8" is
    // accepted as the default it is; recursive and encoding:'buffer'
    // fence), and the call site's mapped type must be the interned Dirent
    // record array (types.ts) — the userInfo verification stance.
    if (bi.module === "fs" && bi.member === "readdirSync" && expr.arguments.length === 2) {
      return lowerFsReaddirTypesCall(L, expr, loc);
    }
    // fs.createReadStream/createWriteStream(path, options) — the OPTIONS
    // form, routed BEFORE the 1-argument table completion would arity-fence
    // it. TypeScript sources only: JS sources were already served by
    // lowerFsLadderCall above, which is the only thing that renders Node's
    // dynamic argument errors, and 2595-fs-arg-ladders.cjs is the test that
    // proved routing past it is a real loss of fidelity.
    if (
      bi.module === "fs" &&
      (bi.member === "createReadStream" || bi.member === "createWriteStream") &&
      expr.arguments.length === 2
    ) {
      const served = lowerFsCreateStreamOptsCall(L, expr, bi.member, loc);
      if (served) return served;
    }
    if (bi.module === "os" && bi.member === "userInfo") {
      return lowerOsUserInfoCall(L, expr, loc);
    }
    // node:querystring — parse/stringify are entirely special-cased (the
    // sep/eq/options completions, parse's call-site-shaped dictionary
    // result, stringify's dyn-crossing object argument); decode/encode
    // are Node's own aliases of the pair (`const decode = parse` in the
    // module source) and take the same lowerings. escape/unescape ride
    // the generic table tail below.
    if (bi.module === "querystring") {
      if (bi.member === "parse" || bi.member === "decode") {
        return lowerQuerystringParseCall(L, expr, loc);
      }
      if (bi.member === "stringify" || bi.member === "encode") {
        return lowerQuerystringStringifyCall(L, expr, loc);
      }
    }
    // node:timers/promises — setTimeout([delay]) and setImmediate(): void
    // promises the shared timer heap settles. The omitted delay completes
    // to Node's 1ms floor (scr_timer_coerce_ms clamps anyway; the literal
    // keeps the emitted call self-describing); the resolve-value and
    // options (AbortSignal) forms fence per shape — a promise that
    // ignored its cancellation signal would hold the loop open where
    // Node exits.
    if (bi.module === "timers/promises") {
      const promiseVoid: IrType = { kind: "promise", inner: VOID };
      if (bi.member === "setTimeout") {
        if (expr.arguments.length > 1) return lowerTimersPromisesSetTimeoutValue(L, expr, loc);
        const ms: IrExpr = expr.arguments[0]
          ? timerDelayArg(L, expr.arguments[0], loc)
          : { kind: "numLit", value: 1, type: F64, loc };
        return { kind: "libCall", fn: "tp.setTimeout", args: [ms], type: promiseVoid, loc };
      }
      if (bi.member === "setImmediate") {
        if (expr.arguments.length > 0) {
          L.noLowering(
            "timers/promises setImmediate with a resolve value",
            expr.arguments[0]!,
            "the lowered form is setImmediate() resolving undefined",
          );
        }
        return { kind: "libCall", fn: "tp.setImmediate", args: [], type: promiseVoid, loc };
      }
    }
    // node:diagnostics_channel — the module-level pub/sub surface. The
    // subscriber arguments box into the checked-dynamic tree (dyn) so JS harness wrappers
    // (test/common's mustCall — a rest-args function value) and typed
    // closures both cross; publish and the Channel methods lower in
    // lowerDcChannelMethodCall over the f64 channel handle.
    if (bi.module === "diagnostics_channel") {
      if (bi.member === "channel" && expr.arguments.length === 1) {
        const name = dcChannelNameArg(L, expr.arguments[0]!);
        return { kind: "libCall", fn: "dc.channelDyn", args: [name], type: DYN, loc };
      }
      if ((bi.member === "subscribe" || bi.member === "unsubscribe") && expr.arguments.length === 2) {
        const name = dcChannelNameArg(L, expr.arguments[0]!);
        const cb = dcSubscriberArg(L, expr.arguments[1]!);
        return bi.member === "subscribe"
          ? { kind: "libCall", fn: "dc.subscribe", args: [name, cb], type: VOID, loc }
          : { kind: "libCall", fn: "dc.unsubscribe", args: [name, cb], type: BOOL, loc };
      }
      if (bi.member === "hasSubscribers" && expr.arguments.length === 1) {
        const name = dcChannelNameArg(L, expr.arguments[0]!);
        return { kind: "libCall", fn: "dc.hasSubscribers", args: [name], type: BOOL, loc };
      }
      // tracingChannel: the string form interns the five tracing:<name>:*
      // channels; the collection form takes an object literal whose five
      // event members are Channel-typed values (Node's TracingChannelCollection).
      if (bi.member === "tracingChannel" && expr.arguments.length === 1) {
        const a = expr.arguments[0]!;
        if (ts.isObjectLiteralExpression(a)) {
          const byEvent = new Map<string, IrExpr>();
          for (const p of a.properties) {
            if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) ||
                !(DC_TRACE_EVENTS as readonly string[]).includes(p.name.text)) {
              L.noLowering(
                "tracingChannel with this collection shape",
                p,
                "the supported collection form assigns each of start/end/asyncStart/asyncEnd/error a Channel value inline",
              );
            }
            byEvent.set(p.name.text, dcHandleArg(L, p.initializer, "dc.unboxChan"));
          }
          if (byEvent.size !== 5) {
            L.noLowering(
              "tracingChannel with a partial collection",
              a,
              "the supported collection form names all five event channels",
            );
          }
          return {
            kind: "libCall",
            fn: "dc.boxTc",
            args: [{
              kind: "libCall",
              fn: "dc.tracingChannelOf",
              args: DC_TRACE_EVENTS.map((ev) => byEvent.get(ev)!),
              type: F64,
              loc,
            }],
            type: DYN,
            loc,
          };
        }
        const name = dcChannelNameArg(L, a);
        return { kind: "libCall", fn: "dc.tracingChannelDyn", args: [name], type: DYN, loc };
      }
    }
    // readline.createInterface({ input: process.stdin, output:
    // process.stdout }): exactly that options shape — the runtime reads
    // fd 0 and writes prompts to stdout, so any OTHER stream would be a
    // lie. `terminal` is accepted only as the literal false (the pipe
    // behavior this implements); other members fence by name.
    if (bi.module === "readline" && bi.member === "createInterface") {
      const optsNode = expr.arguments.length === 1 ? expr.arguments[0] : undefined;
      if (!optsNode || !ts.isObjectLiteralExpression(optsNode)) {
        L.noLowering(
          "createInterface with this argument shape",
          expr,
          "the supported form is createInterface({ input: process.stdin, output: process.stdout })",
        );
      }
      let sawInput = false;
      for (const p of optsNode.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) {
          L.noLowering(
            "createInterface with this options shape",
            p,
            "spreads, computed keys, and shorthand options have no lowering — write each member inline",
          );
        }
        const member = p.name.text;
        const streamOf = (node: ts.Expression): string | null =>
          ts.isPropertyAccessExpression(node) ? L.stdlibGlobalMember(node, "process") : null;
        if (member === "input") {
          if (streamOf(p.initializer) !== "stdin") {
            L.noLowering(
              "createInterface with a non-stdin input",
              p.initializer,
              "process.stdin is the one supported input stream",
            );
          }
          sawInput = true;
        } else if (member === "output") {
          if (streamOf(p.initializer) !== "stdout") {
            L.noLowering(
              "createInterface with a non-stdout output",
              p.initializer,
              "process.stdout is the one supported output stream",
            );
          }
        } else if (member === "terminal") {
          const t = L.typeOf(p.initializer);
          if (!(t.flags & ts.TypeFlags.BooleanLiteral) || L.checker.typeToString(t) !== "false") {
            L.noLowering(
              "createInterface with terminal enabled",
              p.initializer,
              "terminal line editing has no lowering — the pipe behavior is what compiles",
            );
          }
        } else if (member === "crlfDelay") {
          // Infinity states the lowered behavior: the splitter holds a
          // trailing \r until the next chunk decides \r\n vs \r, with no
          // time limit (scr_readline.c) — Node's crlfDelay: Infinity.
          // Finite delays would need a timer the splitter does not have.
          if (!ts.isIdentifier(p.initializer) || p.initializer.text !== "Infinity") {
            L.noLowering(
              "createInterface with a finite crlfDelay",
              p.initializer,
              "the lowered splitter always joins \\r\\n across chunks (Node's crlfDelay: Infinity) — Infinity is the accepted value",
            );
          }
        } else if (member === "completer") {
          L.noLowering(
            "createInterface with a completer",
            p,
            "tab completion needs an interactive terminal — the lowered interface reads piped lines (terminal: false)",
          );
        } else {
          fenceOrDropOptionKey(
            L, p, member, "createInterface", READLINE_DOCUMENTED_OPTIONS,
            "input, output, terminal: false, and crlfDelay: Infinity are the supported options",
          );
          // An undocumented key, dropped like Node drops it.
        }
      }
      if (!sawInput) {
        L.noLowering(
          "createInterface without an input stream",
          optsNode,
          "pass { input: process.stdin, output: process.stdout }",
        );
      }
      return { kind: "libCall", fn: "rl.create", args: [], type: F64, loc };
    }
    // The Buffer forms of fs: readFileSync(path)/readFile(path) with NO
    // encoding read raw bytes (Node returns a Buffer there), and
    // writeFileSync(path, data) with bytes-typed data writes them —
    // routed BEFORE the arity/type completion against the utf8 table
    // entries.
    if (
      bi.module === "fs" &&
      bi.member === "readFileSync" &&
      expr.arguments.length === 1 &&
      L.mapTypeOf(L.typeOf(expr.arguments[0]!))?.kind !== "f64"
    ) {
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      return { kind: "libCall", fn: "fs.readFileSyncBytes", args: [path], type: BYTES_U8, loc };
    }
    if (bi.module === "fs/promises" && bi.member === "readFile" && expr.arguments.length === 1) {
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      return {
        kind: "libCall",
        fn: "fsp.readFileBytes",
        args: [path],
        type: { kind: "promise", inner: BYTES_U8 },
        loc,
      };
    }
    // The readFileSync(fd[, "utf8"]) forms — Node accepts a file
    // descriptor where it accepts a path (the stdin pattern:
    // readFileSync(0, "utf8")). Routed by the ARGUMENT's static type,
    // like fileURLToPath; the encoding keeps the utf8-literal fence.
    if (
      bi.module === "fs" &&
      bi.member === "readFileSync" &&
      expr.arguments.length >= 1 &&
      L.mapTypeOf(L.typeOf(expr.arguments[0]!))?.kind === "f64"
    ) {
      const fd = L.lowerExprExpecting(expr.arguments[0]!, F64);
      if (expr.arguments.length === 1) {
        return { kind: "libCall", fn: "fs.readFdSyncBytes", args: [fd], type: BYTES_U8, loc };
      }
      const encT = L.typeOf(expr.arguments[1]!);
      if (
        expr.arguments.length !== 2 ||
        !(encT.isStringLiteralType() && (encT.value === "utf8" || encT.value === "utf-8"))
      ) {
        L.noLowering(
          `readFileSync(fd) with a non-"utf8" encoding`,
          expr.arguments[1] ?? expr,
          'only utf8 reads are supported: readFileSync(fd, "utf8")',
        );
      }
      const enc = L.lowerExprExpecting(expr.arguments[1]!, STRING);
      return { kind: "libCall", fn: "fs.readFdSync", args: [fd, enc], type: STRING, loc };
    }
    // mkdirSync(p, options): the lowered options form is a literal
    // `{ recursive?: <boolean literal>, mode?: <number> }` — recursive:
    // true routes to Node's recursive algorithm (the mode, when present,
    // applies to every directory the walk creates, like Node's), false/
    // absent is the plain mkdir. The recursive form's return value (the
    // first created directory, `string | undefined` under @types/node)
    // has no lowering — statement position only.
    if (bi.module === "fs" && bi.member === "mkdirSync" && expr.arguments.length === 2) {
      const optsNode = expr.arguments[1]!;
      let recursive = false;
      let modeNode: ts.Expression | null = null;
      let ok = ts.isObjectLiteralExpression(optsNode);
      if (ok) {
        for (const p of (optsNode as ts.ObjectLiteralExpression).properties) {
          const m = optionMember(p);
          if (!m) { ok = false; break; }
          if (m.name === "recursive") {
            if (m.value.kind === ts.SyntaxKind.TrueKeyword) recursive = true;
            else if (m.value.kind === ts.SyntaxKind.FalseKeyword) recursive = false;
            else { ok = false; break; }
          } else if (m.name === "mode") {
            modeNode = m.value;
          } else { ok = false; break; }
        }
      }
      if (!ok) {
        L.noLowering(
          "mkdirSync with an options argument beyond { recursive, mode }",
          optsNode,
          "the recursive flag must be a boolean literal and mode a number; other options have no lowering",
        );
      }
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      const mode: IrExpr | null = modeNode ? L.lowerExprExpecting(modeNode, F64) : null;
      if (!recursive) {
        return mode
          ? { kind: "libCall", fn: "fs.mkdirModeSync", args: [path, mode], type: VOID, loc }
          : { kind: "libCall", fn: "fs.mkdirSync", args: [path], type: VOID, loc };
      }
      if (!ts.isExpressionStatement(expr.parent)) {
        L.noLowering(
          "mkdirSync's return value in the recursive form",
          expr,
          "the first-created-directory result has no lowering — call it as a statement",
        );
      }
      return mode
        ? { kind: "libCall", fn: "fs.mkdirRecursiveModeSync", args: [path, mode], type: VOID, loc }
        : { kind: "libCall", fn: "fs.mkdirRecursiveSync", args: [path], type: VOID, loc };
    }
    // fs.promises.mkdir(p, options): the mkdirSync matrix behind settled
    // promises — literal { recursive?: <boolean literal>, mode?: number }.
    // The recursive form's value (`string | undefined`) has no lowering;
    // `await` in statement position is the supported use.
    if (bi.module === "fs/promises" && bi.member === "mkdir" && expr.arguments.length === 2) {
      const optsNode = expr.arguments[1]!;
      let recursive = false;
      let modeNode: ts.Expression | null = null;
      let ok = ts.isObjectLiteralExpression(optsNode);
      if (ok) {
        for (const p of (optsNode as ts.ObjectLiteralExpression).properties) {
          const m = optionMember(p);
          if (!m) { ok = false; break; }
          if (m.name === "recursive") {
            if (m.value.kind === ts.SyntaxKind.TrueKeyword) recursive = true;
            else if (m.value.kind === ts.SyntaxKind.FalseKeyword) recursive = false;
            else { ok = false; break; }
          } else if (m.name === "mode") {
            modeNode = m.value;
          } else { ok = false; break; }
        }
      }
      if (!ok) {
        L.noLowering(
          "fs.promises.mkdir with an options argument beyond { recursive, mode }",
          optsNode,
          "the recursive flag must be a boolean literal and mode a number; other options have no lowering",
        );
      }
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      const mode: IrExpr | null = modeNode ? L.lowerExprExpecting(modeNode, F64) : null;
      const type: IrType = { kind: "promise", inner: VOID };
      if (!recursive) {
        return mode
          ? { kind: "libCall", fn: "fsp.mkdirMode", args: [path, mode], type, loc }
          : { kind: "libCall", fn: "fsp.mkdir", args: [path], type, loc };
      }
      return mode
        ? { kind: "libCall", fn: "fsp.mkdirRecursiveMode", args: [path, mode], type, loc }
        : { kind: "libCall", fn: "fsp.mkdirRecursive", args: [path], type, loc };
    }
    // rmSync(p, options): literal { recursive?, force? } booleans — the
    // cleanup shape rmSync(dir, { recursive: true, force: true }) —
    // plus the maxRetries/retryDelay numbers (the tmpdir-harness shape
    // rmSync(p, { maxRetries: 3, recursive: true, force: true })): those
    // lower as ordinary number expressions into the retry libCall, whose
    // runtime implements Node's linear-backoff retry on
    // EBUSY/EMFILE/ENFILE/ENOTEMPTY/EPERM. The retry-free shape keeps the
    // historical rmOptsSync byte for byte.
    if (bi.module === "fs" && bi.member === "rmSync" && expr.arguments.length === 2) {
      const opts = literalBoolOptions(L, expr.arguments[1]!, ["recursive", "force"], ["maxRetries", "retryDelay"]);
      if (opts === null) {
        L.noLowering(
          "rmSync with an options argument beyond { recursive, force, maxRetries, retryDelay }",
          expr.arguments[1]!,
          "the recursive/force flags must be boolean literals; maxRetries/retryDelay are numbers; other options have no lowering",
        );
      }
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      const flag = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
      const recursive = flag(opts.bools["recursive"] === true);
      const force = flag(opts.bools["force"] === true);
      if (opts.exprs["maxRetries"] === undefined && opts.exprs["retryDelay"] === undefined) {
        return { kind: "libCall", fn: "fs.rmOptsSync", args: [path, recursive, force], type: VOID, loc };
      }
      // Node's defaults: maxRetries 0, retryDelay 100 (only reached when
      // at least one of the pair is spelled — the plain form above owns
      // the both-omitted case).
      const num = (node: ts.Expression | undefined, dflt: number): IrExpr =>
        node ? L.lowerExprExpecting(node, F64) : { kind: "numLit", value: dflt, type: F64, loc };
      return {
        kind: "libCall",
        fn: "fs.rmRetrySync",
        args: [path, recursive, force, num(opts.exprs["maxRetries"], 0), num(opts.exprs["retryDelay"], 100)],
        type: VOID,
        loc,
      };
    }
    // accessSync(p, mode?): an omitted mode is Node's F_OK (0). The mode
    // is an ordinary number — fs.constants.* reads bake to literals.
    if (bi.module === "fs" && bi.member === "accessSync") {
      if (expr.arguments.length < 1 || expr.arguments.length > 2) {
        L.noLowering(`accessSync with ${expr.arguments.length} arguments`, expr);
      }
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      const mode: IrExpr = expr.arguments[1]
        ? L.lowerExprExpecting(expr.arguments[1], F64)
        : { kind: "numLit", value: 0, type: F64, loc };
      return { kind: "libCall", fn: "fs.accessSync", args: [path, mode], type: VOID, loc };
    }
    if (bi.module === "fs" && bi.member === "writeFileSync" && expr.arguments.length === 2) {
      const dataIr = L.mapTypeOf(L.typeOf(expr.arguments[1]!));
      if (dataIr?.kind === "bytes") {
        if (dataIr.elem !== "u8") {
          L.noLowering(
            `writeFileSync of '${L.fmt(dataIr)}' data`,
            expr.arguments[1]!,
            "byte writes take Uint8Array/Buffer data",
          );
        }
        const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
        const data = L.lowerExprExpecting(expr.arguments[1]!, BYTES_U8);
        return { kind: "libCall", fn: "fs.writeFileSyncBytes", args: [path, data], type: VOID, loc };
      }
    }
    // writeFileSync(p, data, options): the lowered options are a literal
    // `{ mode?: <number>, encoding?: "utf8" }` — the mode is open(2)'s
    // O_CREAT argument (creation only; an existing file keeps its
    // permissions, exactly Node), and the encoding may only spell the
    // utf8 the runtime writes anyway. String data only — the Buffer form
    // never carries options in the supported corpus.
    if (bi.module === "fs" && bi.member === "writeFileSync" && expr.arguments.length === 3) {
      const optsNode = expr.arguments[2]!;
      // The bare-encoding spelling — writeFileSync(p, data, "utf-8") — is
      // the options record's encoding key alone: utf8 is what the runtime
      // writes anyway, so string data takes the plain write. Any OTHER
      // encoding name changes bytes and keeps the fence below.
      {
        const t = L.typeOf(optsNode);
        if (
          t.isStringLiteralType() && (t.value === "utf8" || t.value === "utf-8") &&
          L.mapTypeOf(L.typeOf(expr.arguments[1]!))?.kind === "string"
        ) {
          const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
          const data = L.lowerExprExpecting(expr.arguments[1]!, STRING);
          return { kind: "libCall", fn: "fs.writeFileSync", args: [path, data], type: VOID, loc };
        }
      }
      let modeNode: ts.Expression | null = null;
      let ok = ts.isObjectLiteralExpression(optsNode);
      if (ok) {
        for (const p of (optsNode as ts.ObjectLiteralExpression).properties) {
          const m = optionMember(p);
          if (!m) { ok = false; break; }
          if (m.name === "mode") {
            modeNode = m.value;
          } else if (m.name === "encoding") {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || (t.value !== "utf8" && t.value !== "utf-8")) { ok = false; break; }
          } else if (m.name === "flag") {
            // Documented, behavior-changing (open(2)'s disposition — 'a'
            // IS appendFileSync), no lowering: fence by name.
            L.noLowering(
              "writeFileSync with the flag option",
              p,
              "the write truncates-or-creates (Node's default 'w') — appendFileSync is the lowered append; other flags have no lowering",
            );
          } else {
            // The options-record stance: documented keys with no lowering
            // fence by name; undocumented keys drop like Node.
            fenceOrDropOptionKey(
              L, p, m.name, "writeFileSync", FS_WRITE_FILE_DOCUMENTED_OPTIONS,
              'the supported options are { mode: <number>, encoding: "utf8" }',
            );
          }
        }
      }
      if (!ok || L.mapTypeOf(L.typeOf(expr.arguments[1]!))?.kind !== "string") {
        L.noLowering(
          "fs.writeFileSync with 3 arguments",
          optsNode,
          'the supported options are { mode: <number>, encoding: "utf8" } over string data',
        );
      }
      const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
      const data = L.lowerExprExpecting(expr.arguments[1]!, STRING);
      if (modeNode === null) {
        // encoding-only options change nothing: the plain write.
        return { kind: "libCall", fn: "fs.writeFileSync", args: [path, data], type: VOID, loc };
      }
      const mode = L.lowerExprExpecting(modeNode, F64);
      return { kind: "libCall", fn: "fs.writeFileModeSync", args: [path, data, mode], type: VOID, loc };
    }
    // zlib's CODECS take Buffers; a string argument (the lib admits it)
    // gets the wrap-it-first hint instead of a generic type mismatch.
    // The streaming constructors are not codecs: they take only Node's options object.
    if (bi.module === "zlib") {
      const stream = lowerZlibCreate(L, bi.member, expr);
      if (stream) return stream;
    }
    if (bi.module === "zlib" && expr.arguments.length >= 1) {
      const dataIr = L.mapTypeOf(L.typeOf(expr.arguments[0]!));
      if (!(dataIr?.kind === "bytes" && dataIr.elem === "u8")) {
        L.noLowering(
          `${bi.member} of '${dataIr ? L.fmt(dataIr) : L.checker.typeToString(L.typeOf(expr.arguments[0]!))}' data`,
          expr.arguments[0]!,
          `zlib works on Buffers: ${bi.member}(Buffer.from(s, "utf8"))`,
        );
      }
    }
    if (fn.variadicPack) {
      // join(...parts) forwards the array itself; mixing spread and plain
      // arguments (or spreading anything but a string[]) stays out.
      const spread = expr.arguments.find(ts.isSpreadElement);
      if (spread) {
        if (expr.arguments.length === 1) {
          // The whole-array form forwards the operand directly (no copy).
          const packed = L.lowerExprExpecting(spread.expression, arrayOf(STRING));
          return { kind: "libCall", fn: fn.fn, args: [packed], type: fn.result, loc };
        }
        // The MIXED form — resolve(tmpPath, ...paths), test/common's
        // tmpdir.resolve: plain arguments and spread arrays pack into one
        // fresh string[] (arrayLit's spread positions copy element-wise,
        // JS-exact; a dyn spread source rides the validated extraction).
        const elems = expr.arguments.map((a) =>
          ts.isSpreadElement(a)
            ? L.lowerExprExpecting(a.expression, arrayOf(STRING))
            : L.lowerExprExpecting(a, STRING));
        const spreads = expr.arguments.flatMap((a, i) => (ts.isSpreadElement(a) ? [i] : []));
        const packed: IrExpr = { kind: "arrayLit", elems, spreads, type: arrayOf(STRING), loc };
        return { kind: "libCall", fn: fn.fn, args: [packed], type: fn.result, loc };
      }
      const elems = expr.arguments.map((a) => L.lowerExprExpecting(a, STRING));
      const packed: IrExpr = { kind: "arrayLit", elems, type: arrayOf(STRING), loc };
      return { kind: "libCall", fn: fn.fn, args: [packed], type: fn.result, loc };
    }
    if (bi.module === "fs" && bi.member === "readFileSync" &&
        expr.arguments.length >= 1 && expr.arguments.length <= 2 &&
        !expr.arguments.some(ts.isSpreadElement)) {
      // The path-form Buffer read and the runtime-encoding dispatch
      // (test/common fixtures.js's readFixtureKey(name, enc) — BOTH the
      // path and the encoding are untyped JS values there: the path is
      // fixturesPath(...)'s checker-any, so the LOWERED kind decides and
      // a dyn path rides a validated string extraction — Node's
      // non-string paths throw ERR_INVALID_ARG_TYPE where the dynCheck
      // throws its path-annotated TypeError. The fd forms (a number
      // argument) and literal-utf8 reads keep their existing lowerings.
      const pathV = L.lowerExpr(expr.arguments[0]!);
      if (pathV.type.kind === "string" || pathV.type.kind === "dyn") {
        const pathArg: IrExpr = pathV.type.kind === "dyn"
          ? { kind: "dynCheck", value: pathV, type: STRING, loc }
          : pathV;
        if (expr.arguments.length === 1) {
          return { kind: "libCall", fn: "fs.readFileSyncBuf", args: [pathArg], type: BYTES_U8, loc };
        }
        // A runtime encoding value: undefined/null read Buffers, utf8
        // reads a string, real-but-unsupported encodings fence loudly,
        // unknown names throw ERR_UNKNOWN_ENCODING — all at runtime. A
        // non-dyn encoding falls through to the literal-utf8 lowering
        // below (the discarded probe IR never emits).
        const encT = L.typeOf(expr.arguments[1]!);
        if (!(encT.isStringLiteralType() && (encT.value === "utf8" || encT.value === "utf-8"))) {
          const enc = L.lowerExpr(expr.arguments[1]!);
          if (enc.type.kind === "dyn") {
            return { kind: "libCall", fn: "fs.readFileSyncDyn", args: [pathArg, enc], type: DYN, loc };
          }
        }
      }
    }
    const required = fn.params.length - (fn.defaults?.length ?? 0);
    if (expr.arguments.length < required || expr.arguments.length > fn.params.length) {
      L.noLowering(
        `${name} with ${expr.arguments.length} argument${expr.arguments.length === 1 ? "" : "s"}`,
        expr,
        bi.member === "readFileSync" || bi.member === "readFile"
          ? `pass the encoding: ${bi.member}(path, "utf8") — Buffer reads and options objects have no lowering`
          : `the supported form takes ${fn.params.length} argument${fn.params.length === 1 ? "" : "s"} (no options objects)`,
      );
    }
    if (bi.module === "url" && bi.member === "fileURLToPath") {
      // Node accepts a URL value or a URL string — one libFn per receiver
      // form, picked by the argument's static type. Unions (URL |
      // undefined, ...) must narrow first, like everywhere else.
      const argNode = expr.arguments[0]!;
      const arg = L.lowerExpr(argNode);
      if (arg.type.kind === "url") {
        return { kind: "libCall", fn: "url.fileURLToPathUrl", args: [arg], type: STRING, loc };
      }
      if (arg.type.kind === "string") {
        return { kind: "libCall", fn: "url.fileURLToPathStr", args: [arg], type: STRING, loc };
      }
      L.noLowering(
        `fileURLToPath of '${L.fmt(arg.type)}' values`,
        argNode,
        "pass a URL value or a URL string (narrow unions first)",
      );
    }
    if ((bi.module === "fs" && bi.member === "readFileSync") ||
        (bi.module === "fs/promises" && bi.member === "readFile")) {
      // The runtime reads utf8 unconditionally; any other encoding would
      // silently decode wrong, so the ARGUMENT'S TYPE must be the literal
      // "utf8" — or Node's "utf-8" alias, the same decoder (the fallback
      // declaration enforces the pair at typecheck; @types/node accepts
      // every BufferEncoding).
      const enc = L.typeOf(expr.arguments[1]!);
      if (!(enc.isStringLiteralType() && (enc.value === "utf8" || enc.value === "utf-8"))) {
        L.noLowering(
          `${bi.member} with a non-"utf8" encoding`,
          expr.arguments[1]!,
          `only utf8 reads are supported: ${bi.member}(path, "utf8")`,
        );
      }
    }
    const args = expr.arguments.map((a, i) => L.lowerExprExpecting(a, fn.params[i]));
    for (let i = args.length; i < fn.params.length; i++) {
      const dflt = fn.defaults![i - required]!;
      args.push({ kind: "strLit", value: dflt, type: STRING, loc });
    }
    return { kind: "libCall", fn: fn.fn, args, type: fn.result, loc };
  }

/** Reflect.apply(target, thisArg, argsList) where the TARGET is a builtin
   * rest-parameter table fn (path.join / path.resolve — test/common
   * fixtures.js's fixturesPath forwards its rest args exactly this way):
   * the packed libCall over a validated string[] extraction of argsList.
   * The builtins ignore the receiver, so thisArg must be an effect-free
   * spelling (`this`, an identifier, a unit literal) whose dropped
   * evaluation is unobservable; every other Reflect.apply keeps the
   * fence. Null when this isn't a Reflect.apply call. */
  export function lowerReflectApplyCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (L.stdlibGlobalMember(access, "Reflect") !== "apply") return null;
    const loc = locOf(call);
    const fenceHint =
      "the lowered form is Reflect.apply(path.join | path.resolve, <effect-free this>, args) — call other functions directly (f(...args))";
    if (call.arguments.some(ts.isSpreadElement)) {
      L.noLowering("Reflect.apply with this argument shape", call, fenceHint);
    }
    const targetNode = call.arguments[0];
    const bi = targetNode !== undefined && ts.isPropertyAccessExpression(targetNode) ? L.builtinMemberOf(targetNode) : null;
    const fn = bi ? builtinModuleFnOf(L, bi.module, bi.member) : null;
    // A builtin rest-parameter table fn with the exact three-argument shape
    // and an effect-free receiver: the packed libCall. Every other target
    // (a typed or any-typed function, a closure, a method, a builtin with a
    // computed receiver) takes the checked-dynamic arm below.
    const thisNode = call.arguments[1];
    const effectFree =
      thisNode === undefined ||
      thisNode.kind === ts.SyntaxKind.ThisKeyword ||
      ts.isIdentifier(thisNode) ||
      thisNode.kind === ts.SyntaxKind.NullKeyword;
    if (fn && fn.variadicPack === true && call.arguments.length === 3 && effectFree) {
      const packed = L.lowerExprExpecting(call.arguments[2]!, arrayOf(STRING));
      return { kind: "libCall", fn: fn.fn, args: [packed], type: fn.result, loc };
    }
    return lowerReflectDynOperands(L, call, loc, "dyn.reflectApply", 3, 2);
  }

  /** `Reflect.construct(target, argumentsList[, newTarget])`. The checked-
   * dynamic arm: a target the runtime constructs (scr_dyn_reflect_construct
   * owns the TypeErrors). newTarget is accepted ONLY when it is spelled
   * exactly as the target (Reflect.construct(F, args, F) is new F(...args));
   * a different newTarget changes the instance's prototype, which this
   * representation cannot carry exactly, so that form refuses at build time
   * with a precise diagnostic. */
  export function lowerReflectConstructCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (L.stdlibGlobalMember(access, "Reflect") !== "construct") return null;
    const loc = locOf(call);
    if (call.arguments.some(ts.isSpreadElement) || call.arguments.length > 3) {
      L.noLowering("Reflect.construct with this argument shape", call,
        "the lowered form is new F(...args): spell the construction directly, or pass newTarget as F itself");
    }
    const newTargetNode = call.arguments[2];
    if (newTargetNode !== undefined && newTargetNode.getText() !== call.arguments[0]!.getText()) {
      L.noLowering("Reflect.construct with a newTarget other than its target", newTargetNode,
        "a different newTarget picks the instance's prototype (newTarget.prototype), which the checked-dynamic construction cannot carry exactly; pass the target itself as newTarget, or spell the construction directly");
    }
    return lowerReflectDynOperands(L, call, loc, "dyn.reflectConstruct", 2, 1);
  }

  /** The argument list of Reflect.apply / Reflect.construct must be a value the
   * runtime converts EXACTLY: a literal, an array (any element type), a typed
   * array / Buffer, or undefined / null (Node's own CreateListFromArrayLike
   * refusal). Any other static type (a class instance, a promise, an ArrayBuffer,
   * any / unknown) has no exact conversion here, so it refuses at build time
   * rather than reaching a run-time "not supported yet" throw. */
  function reflectListFence(L: Lowerer, call: ts.CallExpression, node: ts.Expression, fn: "dyn.reflectApply" | "dyn.reflectConstruct"): void {
    let x: ts.Expression = node;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (ts.isArrayLiteralExpression(x)) return;
    const t = L.typeOf(node);
    const mapped = L.mapTypeOf(t);
    if (mapped !== null && (isUnitType(mapped) || mapped.kind === "array" || mapped.kind === "bytes")) return;
    // An `any[]` / `T[]` / tuple binding maps to the dyn-element array, which the runtime
    // converts element by element like any array.
    if (isArrayOrTupleType(L, t)) return;
    // `Reflect.apply(f, this, params.slice(1))` over an untyped `params`: what `slice` hands back is an array (or a typed array, or a string,
    // which throws Node's own TypeError), all of which the runtime converts exactly.
    if (fn === "dyn.reflectApply" && (t.flags & ts.TypeFlags.Any) !== 0 && ts.isCallExpression(x) &&
      ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === "slice") return;
    const which = fn === "dyn.reflectApply" ? "Reflect.apply" : "Reflect.construct";
    L.noLowering(
      `${which} with an argument list of type '${L.checker.typeToString(t)}'`,
      node,
      "the runtime converts an array, a typed array or a literal list exactly; other object kinds (class instances, promises, ArrayBuffers) and untyped values have no exact list conversion here. Spell the list as an array (e.g. [...xs] or an any[] binding)",
    );
  }

  /** A TypeScript Array / ReadonlyArray reference or a tuple (their runtime value is always an array). */
  function isArrayOrTupleType(L: Lowerer, t: ts.Type): boolean {
    if ((((t as ts.ObjectType).objectFlags ?? 0) & ts.ObjectFlags.Tuple) !== 0) return true;
    // `T[]`, `readonly T[]`, `Array<T>`: the checker prints an array type with its brackets,
    // and a union (`any[] | undefined`) does not end with them.
    return /\[\]$/.test(L.checker.typeToString(t));
  }

  /** The checked-dynamic operands of a Reflect call: the target, thisArg
   * (apply only) and the argument list, each lowered as a dyn value. A
   * missing operand is the JS undefined, which the runtime then refuses with
   * Node's own message. The result is dyn; a statically typed call result
   * (Reflect.apply's TypeScript signature returns R) leaves the dyn through
   * the validated exit. */
  function lowerReflectDynOperands(L: Lowerer, call: ts.CallExpression, loc: SrcLoc, fn: "dyn.reflectApply" | "dyn.reflectConstruct", arity: number, listIndex: number): IrExpr {
    const nodes: (ts.Expression | undefined)[] = [];
    for (let i = 0; i < arity; i++) nodes.push(call.arguments[i]);
    const ops: IrExpr[] = nodes.map((n, idx) => {
      if (n === undefined) return dynUndefinedExpr(loc);
      if (idx === listIndex) reflectListFence(L, call, n, fn);
      // An array literal is built element by element as a dyn array (the
      // `new` arm's pack). Its checker type here is the parameter's
      // (ArrayLike<any> for construct), which has no static lowering of its own.
      let x: ts.Expression = n;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      if (ts.isArrayLiteralExpression(x) && !x.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))) {
        return { kind: "dynArrLit", elems: x.elements.map((e) => L.lowerExprExpecting(e, DYN)), type: DYN, loc };
      }
      return L.lowerExprExpecting(n, DYN);
    });
    const dynCall: IrExpr = { kind: "libCall", fn, args: ops, type: DYN, loc };
    const resultT = L.mapTypeOf(L.typeOf(call));
    if (resultT === null || resultT.kind === "dyn") return dynCall;
    return L.coerceToExpected(dynCall, resultT);
  }

/** `String.fromCharCode.apply(<thisArg>, codes)` — the pre-spread spelling
   * of `String.fromCharCode(...codes)`, and the ONLY way to write the
   * whole-array call in ES5. protobufjs's base64 encoder writes it three
   * times in one function:
   *
   *     s > 8191 && ((i || (i = [])).push(String.fromCharCode.apply(String, a)), s = 0)
   *     ...
   *     i ? (s && i.push(String.fromCharCode.apply(String, a.slice(0, s))), i.join(""))
   *       : String.fromCharCode.apply(String, a.slice(0, s))
   *
   * and those three sites are the WHOLE `Function.prototype.apply`
   * population of zapo's compiled bundle. They are not the general
   * runtime-length pack the SC1090 fence describes and correctly refuses
   * ("no runtime 'this' or arguments object exists to re-route"): the
   * lowering `String.fromCharCode(...codes)` already has takes exactly
   * this array and passes it to `scr_str_from_units` whole, so the
   * argument list never has to become a call frame at all.
   *
   * The equivalence is the language's, not an approximation.
   * `String.fromCharCode` is a plain function of its argument list and
   * reads no receiver — `%String.fromCharCode%` is not a method and its
   * spec text never mentions `this` — so `f.apply(X, arr)` and
   * `f(...arr)` differ in nothing observable for ANY X. What is dropped
   * is X's EVALUATION, so X must be effect-free (`String`, a binding,
   * `this`, `null`, `undefined`) exactly as Reflect.apply demands above;
   * a computed thisArg declines and keeps the fence.
   *
   * `apply` with no argument list, or with `null`/`undefined` for it, is
   * the zero-argument call, whose answer is the empty string. Every other
   * shape (a spread in the apply call itself, a third argument, an
   * argsArray whose type is not an array or bytes) declines to null and
   * keeps the fence, which still names the direct spelling. */
  export function lowerStringFromCharCodeApply(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    if (access.name.text !== "apply" || access.questionDotToken !== undefined) return null;
    const inner = access.expression;
    if (!ts.isPropertyAccessExpression(inner)) return null;
    if (L.stdlibGlobalMember(inner, "String") !== "fromCharCode") return null;
    if (call.arguments.length > 2 || call.arguments.some(ts.isSpreadElement)) return null;
    const loc = locOf(call);
    const thisNode = call.arguments[0];
    if (thisNode !== undefined) {
      const effectFree =
        thisNode.kind === ts.SyntaxKind.ThisKeyword ||
        thisNode.kind === ts.SyntaxKind.NullKeyword ||
        ts.isIdentifier(thisNode) ||
        ts.isLiteralExpression(thisNode);
      if (!effectFree) return null;
    }
    const argsNode = call.arguments[1];
    // `fromCharCode.apply(X)` / `.apply(X, null)` / `.apply(X, undefined)`
    // — Node's zero-argument call, whose answer is "".
    if (argsNode === undefined) return { kind: "strLit", value: "", type: STRING, loc };
    const argsT = L.mapTypeOf(L.typeOf(argsNode));
    if (argsT !== null && isUnitType(argsT)) return { kind: "strLit", value: "", type: STRING, loc };
    // From here the construct is CLAIMED and the argument lowers on its own
    // terms — the same contract the spread arm above keeps, and the reason
    // the two arms must be spelled the same way. A typed-array/Buffer
    // argsArray rides the runtime entry directly; everything else becomes
    // the f64[] the helper reads, and if it cannot, lowerExprExpecting
    // fences NAMING THE CONVERSION rather than leaving the apply fence's
    // advice ("spell the call directly") standing over a direct spelling
    // that would fence in exactly the same place.
    //
    // The gate here was `argsT.kind === "array"` for one revision and that
    // was measured wrong on the site this rule exists for: protobufjs's
    // accumulator is `var a = []` written through `a[s++] = o[…]` off
    // another untyped table, so checkJs types it `any[]` and `mapTypeOf`
    // does not answer `array` — the spread form lowers it and the apply
    // form declined. Both spellings now take the same path.
    if (process.env["SCRIPTC_FCCAPPLY_WHY"] !== undefined) {
      console.error(`[fccapply] ${loc.file}:${loc.start} args=${argsT?.kind ?? "<unmappable>"}`);
    }
    if (argsT?.kind === "bytes") {
      const packed = L.lowerExpr(argsNode);
      if (packed.type.kind === "bytes") {
        return { kind: "libCall", fn: "string.fromCharCode", args: [packed], type: STRING, loc };
      }
    }
    // An any[] (dyn elements, the lazy any of an untyped accumulator): a copy
    // of its ToNumber values, which is the list the callee reads.
    const argsLow = L.lowerExpr(argsNode);
    if (argsLow.type.kind === "array" && argsLow.type.elem.kind === "dyn") {
      const numbers: IrExpr = { kind: "libCall", fn: "array.toF64Dyn", args: [argsLow], type: arrayOf(F64), loc };
      return { kind: "libCall", fn: "string.fromCharCode", args: [numbers], type: STRING, loc };
    }
    const packed = L.lowerExprExpecting(argsNode, arrayOf(F64));
    return { kind: "libCall", fn: "string.fromCharCode", args: [packed], type: STRING, loc };
  }

/** The child-process args list: one string[] value. An omitted list
   * completes to an empty literal (Node's default); an array LITERAL
   * builds element-wise (its contextual type is the optional parameter's
   * `string[] | undefined`, which the generic literal path cannot map —
   * the Set-seed situation exactly); everything else lowers as itself. */
  export function lowerChildArgsArg(L: Lowerer, node: ts.Expression | undefined, loc: SrcLoc): IrExpr {
    if (!node) return { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
    if (ts.isArrayLiteralExpression(node) && !node.elements.some(ts.isSpreadElement)) {
      const elems = node.elements.map((el) => L.lowerExprExpecting(el, STRING));
      return { kind: "arrayLit", elems, type: arrayOf(STRING), loc: locOf(node) };
    }
    return L.lowerExprExpecting(node, arrayOf(STRING));
  }

/** The signal names Node's table (and the runtime's twin) resolves —
   * killSignal literals are validated HERE so an unknown name is a
   * compile-time fence instead of Node's runtime ERR_UNKNOWN_SIGNAL. */
  const NODE_SIGNAL_NAMES = new Set([
    "SIGHUP", "SIGINT", "SIGQUIT", "SIGILL", "SIGTRAP", "SIGABRT", "SIGIOT",
    "SIGBUS", "SIGFPE", "SIGKILL", "SIGUSR1", "SIGSEGV", "SIGUSR2", "SIGPIPE",
    "SIGALRM", "SIGTERM", "SIGCHLD", "SIGCONT", "SIGSTOP", "SIGTSTP", "SIGTTIN",
    "SIGTTOU", "SIGURG", "SIGXCPU", "SIGXFSZ", "SIGVTALRM", "SIGPROF",
    "SIGWINCH", "SIGSYS", "SIGIO", "SIGINFO",
  ]);

/** `spawnSync(command, args?, options?)` → one cp.spawnSync /
   * cp.spawnSyncOpts libCall. An omitted args list completes to an empty
   * string[] literal (Node's default). The options argument must be an
   * object LITERAL whose members are drawn from the honestly-implemented
   * set: `encoding` (the "utf8"/"utf-8" literal — the runtime captures
   * utf8 unconditionally, and the option flips @types/node's
   * stdout/stderr to string), `timeout` (ms — killSignal fires at the
   * deadline and the result carries error: ETIMEDOUT + the signal, never
   * a throw: Node's spawnSync shape), `killSignal` (a signal-name
   * literal, validated against Node's table), `stdio` (the "pipe"/
   * "ignore"/"inherit" string form or a 3-tuple of those — non-piped
   * outputs read "" where Node types them null, spawnSync's documented
   * stance), and `windowsHide` (a POSIX no-op, evaluated for side
   * effects). Everything else (shell, cwd, env, input, maxBuffer, ...)
   * fences by name. The bare `{ encoding: "utf8" }` shape keeps its
   * historical cp.spawnSync lowering. */
  export function lowerSpawnSyncCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (expr.arguments.length > 3 || expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        "spawnSync with this argument shape",
        expr,
        "the supported form is spawnSync(command, args?, options?)",
      );
    }
    const cmd = L.lowerExprExpecting(expr.arguments[0]!, STRING);
    const argv = L.lowerChildArgsArg(expr.arguments[1], loc);
    const optsNode = expr.arguments[2];

    const num = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    let timeout: IrExpr = num(0);
    let killSignal: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    // stdio modes (scr_child.c's core): stdin 0 = /dev/null ("pipe" with
    // no input and "ignore" both read nothing), 2 = inherit; stdout/
    // stderr 0 = capture, 1 = ignore, 2 = inherit.
    let inMode = 0, outMode = 0, errMode = 0;
    // A RUNTIME stdio string (the defaultRunner idiom: `options?.stdio ??
    // "pipe"`) — accepted when its TYPE proves every arm is a supported
    // literal; the runtime maps the value to the modes at the call.
    let stdioStr: IrExpr | null = null;
    let plain = true; // no behavior-changing option: the historical libCall

    if (optsNode) {
      if (!ts.isObjectLiteralExpression(optsNode)) {
        L.noLowering(
          "spawnSync with a non-literal options argument",
          optsNode,
          "pass the options inline so each member can be checked",
        );
      }
      const applyStdio = (node: ts.Expression): void => {
        const modeOf = (v: string, fd: 0 | 1 | 2): void => {
          if (v === "pipe") return; // the default modes
          if (v === "ignore") {
            if (fd === 1) outMode = 1;
            if (fd === 2) errMode = 1;
            return;
          }
          if (v === "inherit") {
            if (fd === 0) inMode = 2;
            if (fd === 1) outMode = 2;
            if (fd === 2) errMode = 2;
            return;
          }
          L.noLowering(
            `spawnSync with stdio "${v}"`,
            node,
            '"pipe", "ignore", and "inherit" are the supported stdio modes',
          );
        };
        const t = L.typeOf(node);
        if (t.isStringLiteralType()) {
          modeOf(t.value, 0);
          modeOf(t.value, 1);
          modeOf(t.value, 2);
          return;
        }
        if (ts.isArrayLiteralExpression(node) && node.elements.length === 3) {
          node.elements.forEach((el, i) => {
            const et = L.typeOf(el);
            if (!et.isStringLiteralType()) {
              L.noLowering("spawnSync stdio tuple entries beyond string literals", el);
            }
            modeOf(et.value, i as 0 | 1 | 2);
          });
          return;
        }
        // A runtime string whose TYPE pins every possible value to the
        // supported literals — the modes resolve at the call instead.
        const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
        if (
          arms.length > 0 &&
          arms.every(
            (a) =>
              a.isStringLiteralType() &&
              (a.value === "pipe" || a.value === "ignore" || a.value === "inherit"),
          )
        ) {
          stdioStr = L.lowerExprExpecting(node, STRING);
          return;
        }
        L.noLowering(
          "spawnSync with this stdio option",
          node,
          'stdio takes a "pipe"/"ignore"/"inherit" literal (or a value typed as a union of those), or a 3-tuple of literals',
        );
      };
      for (const p of optsNode.properties) {
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            "spawnSync with this options shape",
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        switch (m.name) {
          case "encoding": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || (t.value !== "utf8" && t.value !== "utf-8")) {
              L.noLowering(
                "spawnSync with a non-utf8 encoding",
                m.value,
                'outputs are captured as utf8 — pass { encoding: "utf8" }',
              );
            }
            break;
          }
          case "timeout":
            timeout = L.lowerExprExpecting(m.value, F64);
            plain = false;
            break;
          case "killSignal": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || !NODE_SIGNAL_NAMES.has(t.value)) {
              L.noLowering(
                "spawnSync with this killSignal",
                m.value,
                'a signal-name literal from Node\'s table ("SIGTERM", "SIGKILL", ...) is the supported form',
              );
            }
            killSignal = { kind: "strLit", value: t.value, type: STRING, loc };
            plain = false;
            break;
          }
          case "stdio":
            applyStdio(m.value);
            plain = false;
            break;
          case "windowsHide":
            L.lowerExpr(m.value); // Node no-op on POSIX
            break;
          default:
            L.noLowering(
              `spawnSync option '${m.name}'`,
              p,
              "encoding, timeout, killSignal, stdio, and windowsHide are the supported options",
            );
        }
      }
    }
    if (plain) {
      return { kind: "libCall", fn: "cp.spawnSync", args: [cmd, argv], type: SPAWNRES_T, loc };
    }
    if (stdioStr !== null) {
      return {
        kind: "libCall",
        fn: "cp.spawnSyncStdioStr",
        args: [cmd, argv, timeout, killSignal, stdioStr],
        type: SPAWNRES_T,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "cp.spawnSyncOpts",
      args: [cmd, argv, timeout, killSignal, num(inMode), num(outMode), num(errMode)],
      type: SPAWNRES_T,
      loc,
    };
  }

/** `spawn(command, args?, options)` → one cp.spawn / cp.spawnOpts
   * libCall. The options argument must be an object LITERAL with an
   * EXPLICIT stdio — "ignore" or "inherit" as the scalar, or the 3-tuple
   * whose stdout/stderr slots may also be "pipe" (the child.stdout/
   * child.stderr streams) or number fds; piped STDIN fences, and
   * OMITTING the options means Node's default stdio, "pipe" on all
   * three — fenced too, so a program never silently loses its child's
   * output. The other lowered
   * members: `detached` (a boolean literal, inline or carried by the
   * conditional spread `...(c ? { detached: true } : {})` in either
   * orientation — POSIX_SPAWN_SETSID, the child gets its own session and
   * process group like Node's), `env` (a
   * REPLACEMENT environment, the exec-core pairs machinery), `cwd`, and
   * `windowsHide` (a POSIX no-op). The bare `{ stdio: "ignore" }` shape
   * keeps its historical cp.spawn lowering. */
  export function lowerSpawnCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (expr.arguments.length > 3 || expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        "spawn with this argument shape",
        expr,
        'the supported form is spawn(command, args?, { stdio: "ignore" | "inherit", detached?, env?, cwd? })',
      );
    }
    const cmd = L.lowerExprExpecting(expr.arguments[0]!, STRING);
    const argsNode = expr.arguments.length === 3 ? expr.arguments[1] : undefined;
    const optsNode = expr.arguments[expr.arguments.length - 1];

    const bool = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
    const numLit = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    // Per-slot stdio modes (scr_child.c: 0 ignore, 1 inherit, 2 fd) and
    // the out/err fd expressions for mode 2 (the daemon-log idiom:
    // stdio: ["ignore", logFd, logFd]).
    let sawStdio = false;
    let inMode = 0, outMode = 0, errMode = 0;
    let outFd: IrExpr = numLit(0);
    let errFd: IrExpr = numLit(0);
    let detached: IrExpr = bool(false);
    let hasEnv: IrExpr = bool(false);
    let envPairs: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
    let cwd: IrExpr = emptyStr;
    let plain = true; // exactly { stdio: "ignore" }: the historical libCall

    const pipeFence = (node: ts.Node): never =>
      L.noLowering(
        'spawn with stdio: "pipe"',
        node,
        'piped STDIN has no lowering — pipe stdout/stderr with the tuple form (stdio: ["ignore", "pipe", "pipe"]), or capture with spawnSync',
      );
    if (optsNode && ts.isObjectLiteralExpression(optsNode) && expr.arguments.length >= 2) {
      for (const p of optsNode.properties) {
        // The conditional-spread idiom `...(isWindows ? {} : { detached:
        // true })` (either orientation): the one carried member supported
        // is `detached` with a boolean literal — the platform-conditional
        // setsid. The condition evaluates at runtime; the empty arm
        // contributes Node's default (false).
        if (ts.isSpreadAssignment(p)) {
          const cs = conditionalSpreadOf(p.expression);
          if (cs !== null && cs !== "unsupported" && cs.props.length === 1 &&
              cs.props[0]!.name.text === "detached" && ts.isPropertyAssignment(cs.props[0]!)) {
            const v = (cs.props[0] as ts.PropertyAssignment).initializer;
            const lit =
              v.kind === ts.SyntaxKind.TrueKeyword ? true :
              v.kind === ts.SyntaxKind.FalseKeyword ? false : null;
            if (lit !== null) {
              const cond = L.lowerCondition(cs.cond);
              detached = {
                kind: "ternary",
                cond,
                then: bool(cs.whenTrue ? lit : false),
                else_: bool(cs.whenTrue ? false : lit),
                type: BOOL,
                loc,
              };
              plain = false;
              continue;
            }
          }
          L.noLowering(
            "spawn with this options spread",
            p,
            "the one supported spread is the conditional `...(c ? { detached: <literal> } : {})` (either orientation) — write other members inline",
          );
        }
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            "spawn with this options shape",
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        switch (m.name) {
          case "stdio": {
            // The 3-tuple form: stdin a "ignore"/"inherit" literal,
            // stdout/stderr each a literal (including "pipe" — the
            // child.stdout/stderr stream slots) OR a number-typed fd (an
            // openSync result — dup2'd into the child, Node's fd slots).
            if (ts.isArrayLiteralExpression(m.value) && m.value.elements.length === 3) {
              const slot = (el: ts.Expression, which: 0 | 1 | 2): void => {
                const t = L.typeOf(el);
                if (t.isStringLiteralType()) {
                  if (t.value === "pipe" && which === 0) pipeFence(el);
                  if (t.value !== "ignore" && t.value !== "inherit" && t.value !== "pipe") {
                    L.noLowering(
                      `spawn with stdio "${t.value}"`,
                      el,
                      '"ignore", "inherit", "pipe" (stdout/stderr), and number fds are the supported stdio slots',
                    );
                  }
                  const mode = t.value === "inherit" ? 1 : t.value === "pipe" ? 3 : 0;
                  if (which === 0) inMode = mode;
                  else if (which === 1) outMode = mode;
                  else errMode = mode;
                  if (t.value === "pipe") plain = false;
                  return;
                }
                if (which === 0) {
                  L.noLowering(
                    "spawn with this stdin slot",
                    el,
                    'stdin takes "ignore" or "inherit" (fd stdin has no lowering)',
                  );
                }
                if (L.mapTypeOf(t)?.kind !== "f64") {
                  L.noLowering(
                    "spawn with this stdio option",
                    el,
                    'each slot is "ignore", "inherit", or a number fd (an openSync result)',
                  );
                }
                const fd = L.lowerExprExpecting(el, F64);
                if (which === 1) { outMode = 2; outFd = fd; }
                else { errMode = 2; errFd = fd; }
              };
              m.value.elements.forEach((el, i) => slot(el, i as 0 | 1 | 2));
              sawStdio = true;
              plain = false;
              break;
            }
            const t = L.typeOf(m.value);
            const v = t.isStringLiteralType() ? t.value : null;
            if (v === "pipe") pipeFence(m.value);
            if (v !== "ignore" && v !== "inherit") {
              L.noLowering(
                "spawn with this stdio option",
                m.value,
                '"ignore" and "inherit" are the supported stdio literals ' +
                  '(or a 3-tuple of those and number fds; "pipe" has no lowering)',
              );
            }
            const mode = v === "inherit" ? 1 : 0;
            inMode = outMode = errMode = mode;
            sawStdio = true;
            if (v !== "ignore") plain = false;
            break;
          }
          case "detached": {
            if (m.value.kind === ts.SyntaxKind.TrueKeyword) {
              detached = bool(true);
              plain = false;
            } else if (m.value.kind === ts.SyntaxKind.FalseKeyword) {
              detached = bool(false);
            } else {
              L.noLowering(
                "spawn with a non-literal detached option",
                m.value,
                "detached must be a boolean literal",
              );
            }
            break;
          }
          case "env":
            hasEnv = bool(true);
            envPairs = L.recordToEnvPairs(m.value);
            plain = false;
            break;
          case "cwd":
            cwd = L.lowerExprExpecting(m.value, STRING);
            plain = false;
            break;
          case "windowsHide":
            L.lowerExpr(m.value); // Node no-op on POSIX
            break;
          default:
            L.noLowering(
              `spawn option '${m.name}'`,
              p,
              "stdio, detached, env, cwd, and windowsHide are the supported options",
            );
        }
      }
    }
    if (!sawStdio) {
      L.noLowering(
        "spawn without { stdio: \"ignore\" }",
        expr,
        'Node\'s default stdio is "pipe" (streams, no lowering) — pass { stdio: "ignore" } or { stdio: "inherit" } explicitly, or capture with spawnSync',
      );
    }
    const argv = L.lowerChildArgsArg(argsNode, loc);
    if (plain) {
      return { kind: "libCall", fn: "cp.spawn", args: [cmd, argv], type: CHILD_T, loc };
    }
    return {
      kind: "libCall",
      fn: "cp.spawnOpts",
      args: [cmd, argv, numLit(inMode), numLit(outMode), numLit(errMode), outFd, errFd, detached, hasEnv, envPairs, cwd],
      type: CHILD_T,
      loc,
    };
  }

/** `execFileSync(file, args?, options?)` / `execSync(command, options?)`
   * → the ONE cp.execSync libCall. execSync wraps the command in
   * `/bin/sh -c` (Node's shell semantics — a single command string, no
   * args array); execFileSync runs the file directly with its args. The
   * options object, when present, must be an object LITERAL whose members
   * are drawn from the honestly-implemented set — `encoding` (must be the
   * "utf8"/"utf-8" literal, like spawnSync — outputs are captured utf8),
   * `cwd`, `env`, `input`, `timeout`, `stdio` (the "pipe"/"ignore"
   * string form or a 3-tuple of those), `maxBuffer` (accepted, not
   * enforced — the capture grows), `killSignal` (accepted only as the
   * SIGTERM default), `windowsHide`/`shell:false` on execFileSync (Node
   * no-ops here). Every other member (a non-default killSignal, shell:true
   * on execFileSync, ...) fences by name. */
  /** Side-effect-free read shapes — identifiers and (optional) property
   * access chains over them (`options?.input`) — the shapes a lowering may
   * evaluate more than once (the readOpt re-read discipline). */
  function isPureReadShape(e: ts.Expression): boolean {
    if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (ts.isPropertyAccessExpression(e)) return isPureReadShape(e.expression);
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) return isPureReadShape(e.expression);
    return false;
  }

  export function lowerExecSyncCall(L: Lowerer, expr: ts.CallExpression, shell: boolean, loc: SrcLoc): IrExpr {
    if (expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(`${shell ? "execSync" : "execFileSync"} with a spread call`, expr);
    }
    const cmd = L.lowerExprExpecting(expr.arguments[0]!, STRING);
    // execSync: /bin/sh -c <command>; execFileSync: file + its args list.
    let argvExpr: IrExpr;
    let optsNode: ts.Expression | undefined;
    if (shell) {
      if (expr.arguments.length > 2) {
        L.noLowering("execSync with this argument shape", expr, "the supported form is execSync(command, options?)");
      }
      argvExpr = {
        kind: "arrayLit",
        elems: [
          { kind: "strLit", value: "-c", type: STRING, loc },
          cmd,
        ],
        type: arrayOf(STRING),
        loc,
      };
      optsNode = expr.arguments[1];
    } else {
      if (expr.arguments.length > 3) {
        L.noLowering("execFileSync with this argument shape", expr, "the supported form is execFileSync(file, args?, options?)");
      }
      argvExpr = L.lowerChildArgsArg(expr.arguments[1], loc);
      optsNode = expr.arguments[2];
    }
    // The shell command itself is /bin/sh; the "command" string rides as
    // the argv[1] the display formatter reads.
    const cmdArg: IrExpr = shell ? { kind: "strLit", value: "/bin/sh", type: STRING, loc } : cmd;

    const bool = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
    const num = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    const emptyPairs: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };

    // Defaults: no shell input, inherit cwd/env, no timeout, capture
    // stdout (mode 1), capture+echo stderr (mode 0 — Node's inheritStderr).
    // hasInput carries the input option's PRESENCE separately: undefined
    // means the option is absent (no stdin pipe), distinct from "" (pipe
    // empty stdin — immediate EOF), Node's exact reading of the member.
    let input: IrExpr = emptyStr;
    let hasInput: IrExpr = bool(false);
    let cwd: IrExpr = emptyStr;
    let hasEnv: IrExpr = bool(false);
    let envPairs: IrExpr = emptyPairs;
    let timeout: IrExpr = num(0);
    let stdoutMode = 1;
    let stderrMode = 0;
    let stdinInherit = false;
    // A conditional env spread (`...(c ? { env: ... } : {})`): the call
    // itself splits into a ternary of the two env-nesses at the tail.
    let condEnvSpread: { cond: IrExpr; pairs: IrExpr; whenTrue: boolean } | null = null;

    if (optsNode) {
      if (!ts.isObjectLiteralExpression(optsNode)) {
        // A TYPED options VALUE (the interned exec-options record —
        // ExecFileSyncOptionsWithStringEncoding consts and runner params,
        // the windows-ca idiom): members read at RUNTIME. cwd/input/
        // timeout default like the literal path when the field holds
        // undefined; stdio modes compute through an interned helper that
        // validates the runtime strings ("pipe"/"ignore", the same bounds
        // as the literal path — anything else throws a catchable
        // TypeError, as does a non-utf8 runtime encoding: outputs are
        // captured utf8, and silently mislabeling them would be worse).
        const runtime = lowerExecSyncRuntimeOptions(L, expr, shell, optsNode, loc);
        if (runtime) {
          return {
            kind: "libCall",
            fn: "cp.execSync",
            args: [cmdArg, argvExpr, bool(shell), runtime.input, runtime.hasInput, runtime.cwd, bool(false), emptyPairs, runtime.timeout, runtime.stdoutMode, runtime.stderrMode],
            type: STRING,
            loc,
          };
        }
        L.noLowering(
          `${shell ? "execSync" : "execFileSync"} with a non-literal options argument`,
          optsNode,
          "pass the options inline so each member can be checked",
        );
      }
      // stdio member: a single string ("pipe"/"ignore"/"inherit") sets all
      // three, a 3-tuple literal sets each fd. Parsed first so an explicit
      // stderr turns off the echo. "inherit" hands the child the parent's
      // fd (stdout mode 2 / stderr mode 3 / stdin as stdout's bit 4 —
      // scr_runtime.h); nothing captures on an inherited stream, so the
      // call's RESULT is "" where Node answers null (SEMANTICS.md — the
      // mutate-the-terminal spelling discards it).
      const applyStdio = (node: ts.Expression): void => {
        const modeOf = (v: string, fd: 0 | 1 | 2): void => {
          if (v === "pipe") {
            if (fd === 2) stderrMode = 1; // capture, no echo
            return;
          }
          if (v === "ignore") {
            if (fd === 1) stdoutMode = 0;
            if (fd === 2) stderrMode = 2;
            return;
          }
          if (v === "inherit") {
            if (fd === 0) stdinInherit = true;
            if (fd === 1) stdoutMode = 2;
            if (fd === 2) stderrMode = 3;
            return;
          }
          L.noLowering(
            `${shell ? "execSync" : "execFileSync"} with stdio "${v}"`,
            node,
            '"pipe", "ignore", and "inherit" are the supported stdio modes',
          );
        };
        const t = L.typeOf(node);
        if (t.isStringLiteralType()) {
          modeOf(t.value, 0);
          modeOf(t.value, 1);
          modeOf(t.value, 2);
          return;
        }
        if (ts.isArrayLiteralExpression(node) && node.elements.length === 3) {
          node.elements.forEach((el, i) => {
            const et = L.typeOf(el);
            if (!et.isStringLiteralType()) {
              L.noLowering(`${shell ? "execSync" : "execFileSync"} stdio tuple entries beyond string literals`, el);
            }
            modeOf(et.value, i as 0 | 1 | 2);
          });
          return;
        }
        L.noLowering(
          `${shell ? "execSync" : "execFileSync"} with this stdio option`,
          node,
          'stdio takes a "pipe"/"ignore" literal or a 3-tuple of those',
        );
      };

      for (const p of optsNode.properties) {
        // The conditional-spread idiom carrying `env` — the openssl-runner
        // shape: `...(c ? { env: { ...process.env, ...extra } } : {})`
        // (either orientation). The condition evaluates ONCE and picks
        // between two copies of the exec call — one with the env pairs
        // (built lazily in that arm, where tsc's narrowing of the
        // condition holds), one inheriting — exactly the spread's
        // semantics (lowerExecSyncCall's tail builds the ternary).
        if (ts.isSpreadAssignment(p)) {
          const cs = conditionalSpreadOf(p.expression);
          if (cs !== null && cs !== "unsupported" && cs.props.length === 1 &&
              cs.props[0]!.name.text === "env" && ts.isPropertyAssignment(cs.props[0]!)) {
            condEnvSpread = {
              cond: L.lowerCondition(cs.cond),
              pairs: L.recordToEnvPairs((cs.props[0] as ts.PropertyAssignment).initializer),
              whenTrue: cs.whenTrue,
            };
            continue;
          }
          L.noLowering(
            `${shell ? "execSync" : "execFileSync"} with this options spread`,
            p,
            "the one supported spread is the conditional `...(c ? { env: ... } : {})` (either orientation) — write other members inline",
          );
        }
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            `${shell ? "execSync" : "execFileSync"} with this options shape`,
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        const member = m.name;
        switch (member) {
          case "encoding": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || (t.value !== "utf8" && t.value !== "utf-8")) {
              L.noLowering(
                `${shell ? "execSync" : "execFileSync"} with a non-utf8 encoding`,
                m.value,
                'outputs are captured as utf8 — pass { encoding: "utf8" }',
              );
            }
            break;
          }
          case "cwd":
            cwd = L.lowerExprExpecting(m.value, STRING);
            break;
          case "input": {
            // string | undefined, Node's exact member semantics: the
            // undefined arm means the option is ABSENT (no stdin pipe),
            // "" pipes EMPTY stdin (the child reads immediate EOF). A
            // union-typed value re-reads for the presence test (the
            // readOpt discipline), so only pure reads qualify — the
            // `options?.input` shape verbatim.
            if (L.typeOf(m.value).flags & ts.TypeFlags.Undefined) {
              // `input: undefined` — Node treats the member as absent.
              break;
            }
            const it = L.mapTypeOf(L.typeOf(m.value));
            const uTag = it?.kind === "union" ? L.armTag(it.unionId, UNDEFINED_T) : -1;
            const sTag = it?.kind === "union" ? L.armTag(it.unionId, STRING) : -1;
            if (it?.kind === "union" && uTag >= 0 && sTag >= 0) {
              if (!isPureReadShape(m.value)) {
                L.noLowering(
                  `${shell ? "execSync" : "execFileSync"} with a computed optional input`,
                  m.value,
                  "the undefined test re-reads the expression — bind the input to a const first",
                );
              }
              const read = L.lowerExpr(m.value);
              hasInput = { kind: "unionIsTag", unionId: it.unionId, tag: uTag, negated: true, value: read, type: BOOL, loc };
              input = {
                kind: "ternary",
                cond: { kind: "unionIsTag", unionId: it.unionId, tag: uTag, negated: false, value: read, type: BOOL, loc },
                then: emptyStr,
                else_: { kind: "unionNarrow", unionId: it.unionId, tag: sTag, value: read, type: STRING, loc },
                type: STRING,
                loc,
              };
              break;
            }
            input = L.lowerExprExpecting(m.value, STRING);
            hasInput = bool(true);
            break;
          }
          case "env": {
            hasEnv = bool(true);
            envPairs = L.recordToEnvPairs(m.value);
            // A later inline env member overrides an earlier conditional
            // spread (JS object-literal order); an earlier member stays
            // the spread's false-arm fallback.
            condEnvSpread = null;
            break;
          }
          case "timeout":
            timeout = L.lowerExprExpecting(m.value, F64);
            break;
          case "stdio":
            applyStdio(m.value);
            break;
          case "maxBuffer":
            // Accepted, not enforced (the capture grows unbounded — no
            // real corpus hits the cap); evaluate for side effects.
            L.lowerExpr(m.value);
            break;
          case "killSignal": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || t.value !== "SIGTERM") {
              L.noLowering(
                `${shell ? "execSync" : "execFileSync"} with a non-default killSignal`,
                m.value,
                "only the SIGTERM default is implemented for the timeout kill",
              );
            }
            break;
          }
          case "windowsHide":
            L.lowerExpr(m.value); // Node no-op on POSIX
            break;
          case "shell":
            if (shell) {
              L.lowerExpr(m.value);
            } else {
              const t = L.typeOf(m.value);
              if (t.flags & ts.TypeFlags.BooleanLiteral && L.checker.typeToString(t) === "false") {
                // execFileSync's default — a no-op.
              } else {
                L.noLowering(
                  "execFileSync with shell enabled",
                  m.value,
                  "use execSync for shell execution",
                );
              }
            }
            break;
          default:
            L.noLowering(
              `${shell ? "execSync" : "execFileSync"} option '${member}'`,
              p,
              "encoding, cwd, env, input, timeout, stdio, and maxBuffer are the supported options",
            );
        }
      }
    }

    const execCall = (hasE: IrExpr, pairs: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "cp.execSync",
      args: [cmdArg, argvExpr, bool(shell), input, hasInput, cwd, hasE, pairs, timeout, num(stdoutMode + (stdinInherit ? 4 : 0)), num(stderrMode)],
      type: STRING,
      loc,
    });
    if (condEnvSpread !== null) {
      // The conditional env spread: ONE cond evaluation picks between two
      // copies of the call — every other argument expression is shared
      // between the arms and only the taken arm evaluates, so each still
      // runs exactly once; the env pairs build only in their own arm
      // (where the condition's narrowing holds).
      const withEnv = execCall(bool(true), condEnvSpread.pairs);
      const without = execCall(hasEnv, envPairs);
      return {
        kind: "ternary",
        cond: condEnvSpread.cond,
        then: condEnvSpread.whenTrue ? withEnv : without,
        else_: condEnvSpread.whenTrue ? without : withEnv,
        type: STRING,
        loc,
      };
    }
    return execCall(hasEnv, envPairs);
  }

/** The RUNTIME half of the exec-options story: a non-literal options
   * argument whose type mapped to the interned exec-options record
   * (ExecFileSyncOptionsWithStringEncoding). cwd/input/timeout read their
   * fields with the literal path's defaults on the undefined arm; the
   * stdio modes (and the encoding gate) compute through interned helpers
   * over the record. The options expression re-reads per member, so only
   * side-effect-free reads qualify (the `in`-operator fold discipline) —
   * bind computed options to a const first. Null when the shape isn't the
   * exec-options record (the caller keeps its fence). */
  function lowerExecSyncRuntimeOptions(L: Lowerer, expr: ts.CallExpression, shell: boolean,
    optsNode: ts.Expression, loc: SrcLoc,):
    { input: IrExpr; hasInput: IrExpr; cwd: IrExpr; timeout: IrExpr; stdoutMode: IrExpr; stderrMode: IrExpr } | null {
    const opts = L.lowerExpr(optsNode);
    if (opts.type.kind !== "record") return null;
    const shapeId = opts.type.shapeId;
    const shape = L.shapes.get(shapeId);
    const names = shape?.fields.map((f) => f.name).join(",");
    if (names !== "cwd,encoding,input,maxBuffer,stdio,timeout,windowsHide") return null;
    if (opts.kind !== "varRef" && opts.kind !== "recordGet" && opts.kind !== "fieldGet") {
      L.noLowering(
        `${shell ? "execSync" : "execFileSync"} with a computed options argument`,
        optsNode,
        "the member reads re-read the options — bind the object to a const first",
      );
    }
    const fieldType = (name: string): IrType => shape!.fields.find((f) => f.name === name)!.type;
    // field ?? default — the undefined arm takes the literal path's default.
    const readOpt = (name: string, dflt: IrExpr, armT: IrType): IrExpr => {
      const ft = fieldType(name);
      if (ft.kind !== "union") return { kind: "recordGet", obj: opts, shapeId, field: name, type: ft, loc };
      const uTag = L.armTag(ft.unionId, UNDEFINED_T);
      const vTag = L.armTag(ft.unionId, armT);
      const read: IrExpr = { kind: "recordGet", obj: opts, shapeId, field: name, type: ft, loc };
      return {
        kind: "ternary",
        cond: { kind: "unionIsTag", unionId: ft.unionId, tag: uTag, negated: false, value: read, type: BOOL, loc },
        then: dflt,
        else_: { kind: "unionNarrow", unionId: ft.unionId, tag: vTag, value: read, type: armT, loc },
        type: armT,
        loc,
      };
    };
    const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    const optsT: IrType = { kind: "record", shapeId };
    const modeCall = (fd: 1 | 2): IrExpr => ({
      kind: "call",
      callee: execStdioModeHelper(L, shapeId, fieldType("stdio"), fd, loc),
      args: [opts],
      type: F64,
      loc,
    });
    void optsT;
    // input's PRESENCE rides separately (undefined = the option is absent
    // — no stdin pipe; "" pipes empty stdin): true exactly when the field
    // holds the string arm.
    const inputT = fieldType("input");
    const hasInput: IrExpr =
      inputT.kind === "union"
        ? {
            kind: "unionIsTag",
            unionId: inputT.unionId,
            tag: L.armTag(inputT.unionId, UNDEFINED_T),
            negated: true,
            value: { kind: "recordGet", obj: opts, shapeId, field: "input", type: inputT, loc },
            type: BOOL,
            loc,
          }
        : { kind: "boolLit", value: true, type: BOOL, loc };
    return {
      input: readOpt("input", emptyStr, STRING),
      hasInput,
      cwd: readOpt("cwd", emptyStr, STRING),
      timeout: readOpt("timeout", { kind: "numLit", value: 0, type: F64, loc }, F64),
      stdoutMode: modeCall(1),
      stderrMode: modeCall(2),
    };
  }

/** Interned `%cp.stdioMode.<fd>` — the runtime stdio-mode computation over
   * the exec-options record: undefined stdio keeps the defaults (stdout
   * captured, stderr captured+echoed), a single "pipe"/"ignore" string
   * applies to all three fds, an array reads its fd's entry ("pipe" when
   * the array is short — Node's default per fd). Any other runtime string
   * throws the catchable TypeError the literal path fences at compile
   * time; the fd-1 helper also gates the encoding (utf8/utf-8 only —
   * outputs are captured utf8). */
  function execStdioModeHelper(L: Lowerer, shapeId: string, stdioT: IrType, fd: 1 | 2, loc: SrcLoc): string {
    const key = `cp.stdiomode:${shapeId}:${fd}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing) return existing;
    const name = `%cp.stdioMode.${fd}.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);
    const optsT: IrType = { kind: "record", shapeId };
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const num = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    const str = (v: string): IrExpr => ({ kind: "strLit", value: v, type: STRING, loc });
    const strEq = (l: IrExpr, r: string): IrExpr => ({ kind: "strEq", negated: false, left: l, right: str(r), type: BOOL, loc });
    const throwType = (msg: IrExpr): IrStmt => ({
      kind: "throw",
      value: { kind: "libCall", fn: "error.new", args: [msg], type: { kind: "object", className: "%TypeError" }, loc },
      loc,
    });
    const concat = (l: IrExpr, r: IrExpr): IrExpr => ({ kind: "strConcat", left: l, right: r, type: STRING, loc });
    const o = ref("o.0", optsT);
    const locals = [
      { id: "o.0", name: "o", type: optsT, mutable: false },
      { id: "s.0", name: "s", type: STRING, mutable: false },
      { id: "a.0", name: "a", type: arrayOf(STRING), mutable: false },
      { id: "e.0", name: "e", type: STRING, mutable: false },
    ];
    // pipe/ignore → the fd's mode; anything else throws (the literal
    // path's fence, moved to runtime). fd 1: pipe=1 (capture), ignore=0.
    // fd 2: pipe=1 (capture, no echo), ignore=2; the no-stdio default is
    // 1 for stdout and 0 (capture+echo) for stderr.
    const modeStmts = (s: IrExpr): IrStmt[] => [
      { kind: "if", cond: strEq(s, "pipe"), then: [{ kind: "return", value: num(1), loc }], else_: null, loc },
      {
        kind: "if",
        cond: strEq(s, "ignore"),
        then: [{ kind: "return", value: num(fd === 1 ? 0 : 2), loc }],
        else_: null,
        loc,
      },
      throwType(concat(concat(str('execSync stdio "'), s), str('" has no static lowering ("pipe" and "ignore" are the supported modes)'))),
    ];
    const body: IrStmt[] = [];
    if (fd === 1) {
      // The encoding gate rides the first helper call: outputs are
      // captured utf8, and a runtime encoding this lowering would
      // mislabel throws instead.
      body.push({
        kind: "varDecl",
        localId: "e.0",
        init: { kind: "recordGet", obj: o, shapeId, field: "encoding", type: STRING, loc },
        loc,
      });
      body.push({
        kind: "if",
        cond: {
          kind: "logical",
          op: "&&",
          left: { kind: "strEq", negated: true, left: ref("e.0", STRING), right: str("utf8"), type: BOOL, loc },
          right: { kind: "strEq", negated: true, left: ref("e.0", STRING), right: str("utf-8"), type: BOOL, loc },
          type: BOOL,
          loc,
        },
        then: [
          throwType(concat(concat(str('execSync output is captured as utf8 — encoding "'), ref("e.0", STRING)), str('" has no static lowering'))),
        ],
        else_: null,
        loc,
      });
    }
    // Not an "emitter bug": this is frontend code, and the type it asserts
    // on is one the frontend itself minted (types.ts builds the exec-options
    // stdio slot as `string[] | string | undefined`). Blaming the backend
    // sent anyone who hit it to the wrong file.
    if (stdioT.kind !== "union") throw new Error("lowering bug: exec-options stdio is not a union");
    const uTag = L.armTag(stdioT.unionId, UNDEFINED_T);
    const sTag = L.armTag(stdioT.unionId, STRING);
    const aTag = L.armTag(stdioT.unionId, arrayOf(STRING));
    const sd: IrExpr = { kind: "recordGet", obj: o, shapeId, field: "stdio", type: stdioT, loc };
    body.push({
      kind: "if",
      cond: { kind: "unionIsTag", unionId: stdioT.unionId, tag: uTag, negated: false, value: sd, type: BOOL, loc },
      then: [{ kind: "return", value: num(fd === 1 ? 1 : 0), loc }],
      else_: null,
      loc,
    });
    body.push({
      kind: "if",
      cond: { kind: "unionIsTag", unionId: stdioT.unionId, tag: sTag, negated: false, value: sd, type: BOOL, loc },
      then: [
        { kind: "varDecl", localId: "s.0", init: { kind: "unionNarrow", unionId: stdioT.unionId, tag: sTag, value: sd, type: STRING, loc }, loc },
        ...modeStmts(ref("s.0", STRING)),
      ],
      else_: null,
      loc,
    });
    body.push({
      kind: "varDecl",
      localId: "a.0",
      init: { kind: "unionNarrow", unionId: stdioT.unionId, tag: aTag, value: sd, type: arrayOf(STRING), loc },
      loc,
    });
    const aRef = ref("a.0", arrayOf(STRING));
    const lenGt: IrExpr = {
      kind: "bin",
      op: "<",
      left: num(fd),
      right: { kind: "arrIntrinsic", method: "length", receiver: aRef, args: [], type: F64, loc },
      type: BOOL,
      loc,
    };
    body.push({
      kind: "if",
      cond: { kind: "unary", op: "!", operand: lenGt, type: BOOL, loc },
      then: [{ kind: "return", value: num(1), loc }],
      else_: null,
      loc,
    });
    body.push(...modeStmts({ kind: "arrayGet", arr: aRef, index: num(fd), type: STRING, loc }));
    L.liftedFns.push({
      name,
      params: [{ localId: "o.0", name: "o", type: optsT }],
      returnType: F64,
      locals,
      body,
      loc,
    });
    return name;
  }

/** `const execFileAsync = promisify(execFile)` — the ONE lowered
   * util.promisify shape. Returns true (and registers the declared symbol
   * so call sites lower and value uses fence) when `init` is a promisify
   * call over a child_process.execFile import binding; a promisify call
   * over anything else fences HERE with the supported-target hint (the
   * declaration is where the target is visible). False for non-promisify
   * initializers, so the ordinary declaration paths apply. */
  export function isPromisifyCall(L: Lowerer, init: ts.Expression): ts.CallExpression | null {
    let e: ts.Expression = init;
    // The type-level wrappers peel too: `promisify(randomInt) as (min:
    // number, max: number) => Promise<number>` is the shape a promisified
    // binding takes whenever the overload's inferred signature needs
    // pinning, and it is a cast around the SAME call.
    while (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isTypeAssertion(e)
    ) {
      e = e.expression;
    }
    if (!ts.isCallExpression(e) || e.questionDotToken) return null;
    if (!ts.isIdentifier(e.expression)) return null;
    const bi = L.builtinImportOf(e.expression);
    if (!bi || bi.module !== "util" || bi.member !== "promisify") return null;
    return e;
  }

  export function promisifiedExecFileDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
    if (!init) return false;
    // The OTHER special const-binding form this decl hook serves: the
    // `const requestFn = tls ? https.request : http.request` client
    // ternary (lower-server.ts's registry) — calls through it lower as
    // the runtime-secure http client.
    if (registerHttpClientFnBinding(L, nameNode, init)) return true;
    const e = isPromisifyCall(L, init);
    if (!e) return false;
    const argNode = e.arguments.length === 1 ? e.arguments[0]! : null;
    const target = argNode === null ? null
      : ts.isIdentifier(argNode) ? L.builtinImportOf(argNode)
      : ts.isPropertyAccessExpression(argNode) ? L.builtinMemberOf(argNode)
      : null;
    const symbol = L.checker.getSymbolAtLocation(nameNode);
    if (target && target.module === "child_process" && target.member === "execFile") {
      if (symbol) L.promisifiedExecFile.add(symbol);
      return true;
    }
    // The SETTLED-PROMISE targets: a callback-style builtin whose work is
    // already a synchronous lowering. Node runs these on the threadpool;
    // a compiled binary has none, so the call runs the same code and
    // answers an already-settled promise — the fs/promises stance
    // (divergence 23). The await still yields to the microtask queue, so
    // ordering against other promise work is unchanged.
    const settled = target ? own(PROMISIFY_SETTLED, `${target.module}.${target.member}`) : undefined;
    if (settled !== undefined) {
      if (symbol) L.promisifiedSettled.set(symbol, settled);
      return true;
    }
    // crypto.diffieHellman promisifies to a VALUE, not to a registered
    // binding (lowerPromisifiedDiffieHellmanValue): return false so the
    // ORDINARY declaration path lowers the initializer as an expression
    // and the const holds a real function, exactly as the assignment
    // spelling does.
    if (argNode !== null && isDiffieHellmanPromisifyTarget(L, argNode)) return false;
    L.noLowering(
      "util.promisify of this target",
      argNode ?? e,
      "the promisifiable targets are child_process.execFile and the callback builtins with a synchronous lowering (" +
        Object.keys(PROMISIFY_SETTLED).join(", ") +
        ")",
    );
    return true;
  }

/** A zlib options object whose ONLY member is `level`, as the number the
   * codec takes. Null for every other spelling — an empty object, one
   * carrying a second setting, a non-number level, or a value that is not
   * an object literal at all. Narrow on purpose: the claim being made is
   * that the emitted call reproduces the bytes Node's own call produces,
   * and that claim holds for exactly the settings the codec is handed. */
  function soleLevelOption(L: Lowerer, optNode: ts.Expression): IrExpr | null {
    let opt: ts.Expression = optNode;
    while (ts.isParenthesizedExpression(opt)) opt = opt.expression;
    if (!ts.isObjectLiteralExpression(opt) || opt.properties.length !== 1) return null;
    const prop = opt.properties[0]!;
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== "level") return null;
    const value = L.lowerExpr(prop.initializer);
    return value.type.kind === "f64" ? value : null;
  }

  /** crypto.publicEncrypt's `{ key, oaepHash?, oaepLabel?, padding? }`
   * first argument, as the lowered shape: the key, the label and the data
   * are boxed to the checked-dynamic value (ScrDyn), so the runtime applies
   * Node's own ladder to whatever the program holds -- a PEM string, a
   * Buffer, or an untyped value (scr_rsa_pubenc.c). padding and oaepHash
   * must be literals (the runtime takes their codes); anything else, and a
   * KeyObject-typed key (no KeyObject value model exists), returns null and
   * stays fenced (surfaces.ts). */
  function rsaPublicEncryptOptions(
    L: Lowerer,
    optNode: ts.Expression,
  ): { key: IrExpr; padding: number; hash: number; label: IrExpr | null } | null {
    let opt: ts.Expression = optNode;
    while (ts.isParenthesizedExpression(opt)) opt = opt.expression;
    if (!ts.isObjectLiteralExpression(opt)) return null;
    let keyNode: ts.Expression | undefined;
    let labelNode: ts.Expression | undefined;
    let padding = 4;
    let hash = 1;
    for (const prop of opt.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        // `{ key }` spells `{ key: key }`: the value is the identifier itself.
        const shorthand = prop.name as ts.Identifier;
        if (shorthand.text === "key") keyNode = shorthand;
        else if (shorthand.text === "oaepLabel") labelNode = shorthand;
        else return null;
        continue;
      }
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) return null;
      const name = prop.name.text;
      if (name === "key") {
        keyNode = prop.initializer;
      } else if (name === "oaepLabel") {
        labelNode = prop.initializer;
      } else if (name === "oaepHash") {
        const hashT = L.typeOf(prop.initializer);
        if (!hashT.isStringLiteralType()) return null;
        const codes: Record<string, number> = { sha1: 1, sha256: 2, sha384: 3, sha512: 4 };
        const code = codes[hashT.value];
        if (code === undefined) return null;
        hash = code;
      } else if (name === "padding") {
        const paddingIr = L.lowerExpr(prop.initializer);
        if (paddingIr.kind !== "numLit" || ![1, 3, 4].includes(paddingIr.value)) return null;
        padding = paddingIr.value;
      } else {
        return null;
      }
    }
    if (keyNode === undefined) return null;
    const keyIr = L.mapTypeOf(L.typeOf(keyNode));
    if (keyIr?.kind === "keyobj") return null;
    const key = L.lowerExprExpecting(keyNode, DYN);
    const label = labelNode === undefined ? null : L.lowerExprExpecting(labelNode, DYN);
    return { key, padding, hash, label };
  }

/** The `{ privateKey, publicKey }` options argument of a diffieHellman
   * call, as the two KEYOBJ reads the agreement takes -- the object-literal
   * spelling and the BOUND-record one, exactly the pair the synchronous
   * arm above accepts. Null when the argument is neither. */
  function dhOptionKeys(L: Lowerer, optNode: ts.Expression, loc: SrcLoc): { priv: IrExpr; pub: IrExpr } | null {
    if (ts.isObjectLiteralExpression(optNode)) {
      let privNode: ts.Expression | undefined;
      let pubNode: ts.Expression | undefined;
      for (const prop of optNode.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) return null;
        if (prop.name.text === "privateKey") privNode = prop.initializer;
        else if (prop.name.text === "publicKey") pubNode = prop.initializer;
        else return null;
      }
      if (!privNode || !pubNode) return null;
      const priv = L.lowerExpr(privNode);
      const pub = L.lowerExpr(pubNode);
      if (priv.type.kind !== "keyobj" || pub.type.kind !== "keyobj") return null;
      return { priv, pub };
    }
    if (!ts.isIdentifier(optNode)) return null;
    const rec = L.lowerExpr(optNode);
    if (rec.type.kind !== "record") return null;
    const shapeId = rec.type.shapeId;
    const shape = L.shapes.get(shapeId);
    const privF = shape?.fields.find((f) => f.name === "privateKey");
    const pubF = shape?.fields.find((f) => f.name === "publicKey");
    if (!shape || shape.fields.length !== 2 || !privF || !pubF) return null;
    if (privF.type.kind !== "keyobj" || pubF.type.kind !== "keyobj") return null;
    // A bare identifier read is pure, so reading it twice is unobservable
    // (the repeatability rule the synchronous arm uses for the same shape).
    const readF = (name: string, t: IrType): IrExpr => ({
      kind: "recordGet", obj: L.lowerExpr(optNode), shapeId, field: name, type: t, loc,
    });
    return { priv: readF("privateKey", privF.type), pub: readF("publicKey", pubF.type) };
  }

/** The deferred `callback(null, secret)` delivery shared by every
   * diffieHellman callback-form call site: a zero-parameter closure over
   * the callback and the computed secret, handed to the microtask queue.
   *
   * TYPED, not boxed, and that is forced rather than chosen: the callback
   * @types/node declares here is `(err: Error | null, secret: Buffer) =>
   * void`, whose first parameter has no dyn representation, so the
   * checked-dynamic route the timer surfaces use refuses it. The typed
   * thunk carries the two values straight into the parameters they were
   * declared for, which is the same answer with no boundary left to cross
   * (the shape makeTimerArgsThunk falls back to for exactly this reason).
   * A dyn-typed callback still rides dynCall.
   *
   * JS's arity rule is honoured by CONSTRUCTION: the callback is called
   * with as many of (null, secret) as it declared, so the probe's
   * `() => {}` takes neither. Null when the callback's shape cannot
   * receive them -- the caller keeps a fence there. */
  function dhNotifyClosure(L: Lowerer, cbT: IrType, loc: SrcLoc): IrExpr | null {
    const sec = (t: IrType): IrExpr => ({ kind: "varRef", localId: "sec.0", type: t, loc });
    const nullUnit: IrExpr = { kind: "unitLit", unit: "null", type: NULL_T, loc };
    let call: IrExpr;
    if (cbT.kind === "dyn") {
      call = {
        kind: "dynCall",
        callee: { kind: "varRef", localId: "cb.0", type: DYN, loc },
        calleeName: "callback",
        args: [
          { kind: "dynFrom", value: nullUnit, type: DYN, loc },
          { kind: "dynFrom", value: sec(BYTES_U8), type: DYN, loc },
        ],
        type: DYN,
        loc,
      };
    } else if (cbT.kind === "func" && !cbT.rest && cbT.params.length <= 2) {
      const args: IrExpr[] = [];
      const errT = cbT.params[0];
      if (errT !== undefined) {
        if (errT.kind === "nullT") {
          args.push(nullUnit);
        } else if (errT.kind === "dyn") {
          args.push({ kind: "dynFrom", value: nullUnit, type: DYN, loc });
        } else if (errT.kind === "union") {
          const def = L.unions.get(errT.unionId);
          const tag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
          if (tag < 0) return null;
          args.push({ kind: "unionWrap", unionId: errT.unionId, tag, value: nullUnit, type: errT, loc });
        } else {
          return null;
        }
      }
      const secT = cbT.params[1];
      if (secT !== undefined) {
        if (secT.kind === "bytes" && secT.elem === "u8") args.push(sec(secT));
        else if (secT.kind === "dyn") args.push({ kind: "dynFrom", value: sec(BYTES_U8), type: DYN, loc });
        else return null;
      }
      call = { kind: "callValue", callee: { kind: "varRef", localId: "cb.0", type: cbT, loc }, args, type: cbT.ret, loc };
    } else {
      return null;
    }
    const key = `dh.notify:${typeKey(cbT)}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%crypto.dh.notify.${L.arrHofHelpers.size}`;
    if (!existing) {
      L.arrHofHelpers.set(key, name);
      L.liftedFns.push({
        name,
        params: [],
        returnType: VOID,
        captures: [
          { localId: "cb.0", name: "cb", type: cbT },
          { localId: "sec.0", name: "sec", type: BYTES_U8 },
        ],
        locals: [
          { id: "cb.0", name: "cb", type: cbT, mutable: false, boxed: true },
          { id: "sec.0", name: "sec", type: BYTES_U8, mutable: false, boxed: true },
        ],
        body: [{ kind: "exprStmt", expr: call, loc }],
        loc,
      });
    }
    return { kind: "closure", fnName: name, captures: ["cb.0", "sec.0"], type: funcOf([], VOID), loc };
  }

/** The failed derivation of the callback form: Node calls `callback(err)`
   * with a plain Error. A callback that declares the secret too is handed
   * the empty one. Null cannot happen where dhNotifyClosure accepted the
   * callback, except for an error parameter that has no Error arm. */
  function dhFailureClosure(L: Lowerer, cbT: IrType, loc: SrcLoc): IrExpr | null {
    const errorT: IrType = { kind: "object", className: "%Error" };
    const error: IrExpr = {
      kind: "libCall",
      fn: "error.new",
      args: [{ kind: "strLit", value: "error:1C8000A4:Provider routines::failed during derivation", type: STRING, loc }],
      type: errorT,
      loc,
    };
    const empty: IrExpr = { kind: "varRef", localId: "sec.0", type: BYTES_U8, loc };
    let call: IrExpr;
    if (cbT.kind === "dyn") {
      call = {
        kind: "dynCall",
        callee: { kind: "varRef", localId: "cb.0", type: DYN, loc },
        calleeName: "callback",
        args: [{ kind: "dynFrom", value: error, type: DYN, loc }],
        type: DYN,
        loc,
      };
    } else if (cbT.kind === "func" && !cbT.rest && cbT.params.length <= 2) {
      const args: IrExpr[] = [];
      const errT = cbT.params[0];
      if (errT !== undefined) {
        if (errT.kind === "dyn") {
          args.push({ kind: "dynFrom", value: error, type: DYN, loc });
        } else if (errT.kind === "union") {
          const def = L.unions.get(errT.unionId);
          const tag = def ? def.arms.findIndex((a) => a.kind === "object" && a.className === "%Error") : -1;
          if (tag < 0) return null;
          args.push({ kind: "unionWrap", unionId: errT.unionId, tag, value: error, type: errT, loc });
        } else {
          return null;
        }
      }
      const secT = cbT.params[1];
      if (secT !== undefined) args.push(secT.kind === "dyn" ? { kind: "dynFrom", value: empty, type: DYN, loc } : empty);
      call = { kind: "callValue", callee: { kind: "varRef", localId: "cb.0", type: cbT, loc }, args, type: cbT.ret, loc };
    } else {
      return null;
    }
    const key = `dh.fail:${typeKey(cbT)}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%crypto.dh.fail.${L.arrHofHelpers.size}`;
    if (!existing) {
      L.arrHofHelpers.set(key, name);
      L.liftedFns.push({
        name,
        params: [],
        returnType: VOID,
        captures: [
          { localId: "cb.0", name: "cb", type: cbT },
          { localId: "sec.0", name: "sec", type: BYTES_U8 },
        ],
        locals: [
          { id: "cb.0", name: "cb", type: cbT, mutable: false, boxed: true },
          { id: "sec.0", name: "sec", type: BYTES_U8, mutable: false, boxed: true },
        ],
        body: [{ kind: "exprStmt", expr: call, loc }],
        loc,
      });
    }
    return { kind: "closure", fnName: name, captures: ["cb.0", "sec.0"], type: funcOf([], VOID), loc };
  }

/** The callback form's asynchronous half: an async helper, so the callback
   * runs when the agreement's job is delivered. Its own promise cannot
   * reject (key.dhCb never does, and the callback is queued, not called, so
   * a throw from it stays uncaught). */
  function dhDeliverHelper(L: Lowerer, cbT: IrType, notify: IrExpr, failure: IrExpr, loc: SrcLoc): string {
    const key = `dh.deliver:${typeKey(cbT)}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing !== undefined) return existing;
    const name = `%crypto.dh.deliver.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);
    const queued = (fn: IrExpr): IrStmt[] => [
      { kind: "exprStmt", expr: { kind: "libCall", fn: "timers.queueMicrotask", args: [fn], type: VOID, loc }, loc },
    ];
    L.liftedFns.push({
      name,
      params: [
        { localId: "priv.0", name: "priv", type: KEYOBJ },
        { localId: "pub.0", name: "pub", type: KEYOBJ },
        { localId: "cb.0", name: "cb", type: cbT },
      ],
      returnType: VOID,
      async: true,
      locals: [
        { id: "priv.0", name: "priv", type: KEYOBJ, mutable: false },
        { id: "pub.0", name: "pub", type: KEYOBJ, mutable: false },
        { id: "cb.0", name: "cb", type: cbT, mutable: false, boxed: true },
        { id: "sec.0", name: "sec", type: BYTES_U8, mutable: false, boxed: true },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "sec.0",
          init: {
            kind: "awaitExpr",
            value: {
              kind: "libCall",
              fn: "key.dhCb",
              args: [
                { kind: "varRef", localId: "priv.0", type: KEYOBJ, loc },
                { kind: "varRef", localId: "pub.0", type: KEYOBJ, loc },
              ],
              type: { kind: "promise", inner: BYTES_U8 },
              loc,
            },
            type: BYTES_U8,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: { kind: "bytesIntrinsic", method: "length", receiver: { kind: "varRef", localId: "sec.0", type: BYTES_U8, loc }, args: [], type: F64, loc },
            right: { kind: "numLit", value: 0, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: queued(failure),
          else_: queued(notify),
          loc,
        },
      ],
      loc,
    });
    return name;
  }

/** promisify(generateKeyPair): the pair, then the wait for Node's job. A
   * literal curve stays inside the helper, where the link switch for the
   * ML-KEM arithmetic reads it; any other curve is the helper's parameter. */
  function genPairHelper(L: Lowerer, recT: Extract<IrType, { kind: "record" }>, curveArg: IrExpr, loc: SrcLoc): string {
    const literal = curveArg.kind === "numLit" ? curveArg : null;
    const key = `key.genPair:${recT.shapeId}:${literal === null ? "" : literal.value}`;
    const existing = L.arrHofHelpers.get(key);
    if (existing !== undefined) return existing;
    const name = `%crypto.genpair.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);
    const curve: IrExpr = literal ?? { kind: "varRef", localId: "curve.0", type: F64, loc };
    const ref = (localId: string): IrExpr => ({ kind: "varRef", localId, type: KEYOBJ, loc });
    const gen = (localId: string, wantPrivate: boolean): IrStmt => ({
      kind: "varDecl",
      localId,
      init: { kind: "libCall", fn: "key.genSlot", args: [curve, { kind: "boolLit", value: wantPrivate, type: BOOL, loc }], type: KEYOBJ, loc },
      loc,
    });
    L.liftedFns.push({
      name,
      params: literal === null ? [{ localId: "curve.0", name: "curve", type: F64 }] : [],
      returnType: recT,
      async: true,
      locals: [
        ...(literal === null ? [{ id: "curve.0", name: "curve", type: F64, mutable: false }] : []),
        { id: "priv.0", name: "priv", type: KEYOBJ, mutable: false },
        { id: "pub.0", name: "pub", type: KEYOBJ, mutable: false },
      ],
      body: [
        gen("priv.0", true),
        gen("pub.0", false),
        {
          kind: "exprStmt",
          expr: {
            kind: "awaitExpr",
            value: { kind: "libCall", fn: "key.genFill", args: [ref("priv.0"), ref("pub.0")], type: { kind: "promise", inner: VOID }, loc },
            type: VOID,
            loc,
          },
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "recordLit",
            fields: [
              { name: "privateKey", value: ref("priv.0") },
              { name: "publicKey", value: ref("pub.0") },
            ],
            type: recT,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    return name;
  }

/** `crypto.diffieHellman(options, callback)` -- Node's CALLBACK form.
   *
   * @types/node declares it (the second overload, returning void) and Node
   * v25.9.0 answers `undefined` from it while calling `callback(null,
   * secret)` off libuv's threadpool -- MEASURED, not assumed: the probe
   * `(diffieHellman as (o, cb) => Buffer | undefined)(opts, () => {})`
   * prints `async-capable` there. So the extra argument may NOT simply be
   * dropped onto the one-argument agreement: that answers a Buffer where
   * Node answers undefined, which is a silent divergence, and it is why
   * this form gets a lowering instead of an arity fence.
   *
   * The refusals Node raises from the call itself are raised here
   * (key.dhCheck); the agreement and a failed derivation reach the callback
   * from the loop's poll station, as Node's job does (key.dhCb).
   *
   * The result is `undefined`: void at the declared overload, and the
   * undefined ARM when the call site casts to `Buffer | undefined` to
   * observe it. Any other result type keeps the caller's fence. */
  export function lowerDiffieHellmanCallbackCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr | null {
    if (expr.arguments.length !== 2 || expr.arguments.some(ts.isSpreadElement)) return null;
    // The import itself or a one-hop const alias of it: a call through the
    // alias must not fall to the one-argument value, which drops the callback.
    if (!isDiffieHellmanPromisifyTarget(L, expr.expression)) return null;

    // The RESULT type decides the helper's shape, and it is settled before
    // anything lowers: an unrecognised one must leave the call untouched
    // for the existing fence rather than half-lower it.
    const mapped = L.mapTypeOf(L.typeOf(expr));
    let retT: IrType;
    let undefTag = -1;
    let undefUnionId: string | null = null;
    if (mapped === null || mapped === undefined || mapped.kind === "void") {
      retT = VOID;
    } else if (mapped.kind === "union") {
      const def = L.unions.get(mapped.unionId);
      const tag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
      if (tag < 0) return null;
      retT = mapped;
      undefTag = tag;
      undefUnionId = mapped.unionId;
    } else {
      return null;
    }

    const keys = dhOptionKeys(L, expr.arguments[0]!, loc);
    if (keys === null) return null;

    const cbNode = expr.arguments[1]!;
    const cb = L.lowerExpr(cbNode);
    const cbT = cb.type;
    const notify = dhNotifyClosure(L, cbT, loc);
    if (notify === null) {
      L.noLowering(
        `crypto.diffieHellman with a '${L.fmt(cbT)}' callback`,
        cbNode,
        "the callback takes (err: Error | null, secret: Buffer) and at most those two",
      );
    }

    const key = `dh.cb:${undefUnionId ?? "void"}:${typeKey(cbT)}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%crypto.dh.cb.${L.arrHofHelpers.size}`;
    if (existing === undefined) {
      L.arrHofHelpers.set(key, name);
      const failure = dhFailureClosure(L, cbT, loc);
      if (failure === null) {
        L.noLowering(
          `crypto.diffieHellman with a '${L.fmt(cbT)}' callback`,
          cbNode,
          "the callback takes (err: Error | null, secret: Buffer) and at most those two",
        );
      }
      const keys = (): IrExpr[] => [
        { kind: "varRef", localId: "priv.0", type: KEYOBJ, loc },
        { kind: "varRef", localId: "pub.0", type: KEYOBJ, loc },
      ];
      const body: IrStmt[] = [
        { kind: "exprStmt", expr: { kind: "libCall", fn: "key.dhCheck", args: keys(), type: VOID, loc }, loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "call",
            callee: dhDeliverHelper(L, cbT, notify, failure, loc),
            args: [...keys(), { kind: "varRef", localId: "cb.0", type: cbT, loc }],
            type: { kind: "promise", inner: VOID },
            loc,
          },
          loc,
        },
      ];
      if (undefUnionId !== null) {
        body.push({
          kind: "return",
          value: {
            kind: "unionWrap",
            unionId: undefUnionId,
            tag: undefTag,
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: retT,
            loc,
          },
          loc,
        });
      }
      L.liftedFns.push({
        name,
        params: [
          { localId: "priv.0", name: "priv", type: KEYOBJ },
          { localId: "pub.0", name: "pub", type: KEYOBJ },
          { localId: "cb.0", name: "cb", type: cbT },
        ],
        returnType: retT,
        locals: [
          { id: "priv.0", name: "priv", type: KEYOBJ, mutable: false },
          { id: "pub.0", name: "pub", type: KEYOBJ, mutable: false },
          { id: "cb.0", name: "cb", type: cbT, mutable: false, boxed: true },
          { id: "sec.0", name: "sec", type: BYTES_U8, mutable: false, boxed: true },
        ],
        body,
        loc,
      });
    }
    return { kind: "call", callee: name, args: [keys.priv, keys.pub, cb], type: retT, loc };
  }

  /** `crypto.randomBytes(size, callback)` -- Node's CALLBACK form.
   *
   * Node validates `size` synchronously (the RangeError / TypeError ladder the
   * one-argument form already reproduces through the same libCall), fills
   * the buffer on libuv's threadpool, and calls back with `(null, buf)` on a
   * later loop turn. A compiled binary has no threadpool: the fill runs
   * synchronously here, and the callback is delivered through
   * timers.setImmediate queued AT THE CALL, so it runs after synchronous code
   * and after process.nextTick / promise jobs, and before a setImmediate that
   * the program schedules later (the order measured against Node v24.15.0).
   * The bytes are random, so no corpus row compares them.
   *
   * Null for every other shape (a non-number size, a callback the notify
   * closure cannot receive): the caller's fence stays in place. */
  export function lowerRandomBytesCallbackCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr | null {
    if (expr.arguments.length !== 2 || expr.arguments.some(ts.isSpreadElement)) return null;
    const callee = stripTypeCasts(expr.expression);
    let bi: { module: string; member: string } | null = null;
    if (ts.isIdentifier(callee)) bi = L.builtinImportOf(callee);
    else if (ts.isPropertyAccessExpression(callee)) bi = L.builtinMemberOf(callee);
    if (!bi || bi.module !== "crypto" || bi.member !== "randomBytes") return null;

    const sizeNode = expr.arguments[0]!;
    const sizeMapped = L.mapTypeOf(L.typeOf(sizeNode));
    if (sizeMapped === null || sizeMapped === undefined || sizeMapped.kind !== "f64") return null;
    const size = L.lowerExpr(sizeNode);

    const cbNode = expr.arguments[1]!;
    const cb = L.lowerExpr(cbNode);
    const cbT = cb.type;
    const notify = dhNotifyClosure(L, cbT, loc);
    if (notify === null) {
      L.noLowering(
        `crypto.randomBytes with a '${L.fmt(cbT)}' callback`,
        cbNode,
        "the callback takes (err: Error | null, buf: Buffer) and at most those two",
      );
    }

    const key = `rb.cb:${typeKey(cbT)}`;
    const existing = L.arrHofHelpers.get(key);
    const name = existing ?? `%crypto.rb.cb.${L.arrHofHelpers.size}`;
    if (existing === undefined) {
      L.arrHofHelpers.set(key, name);
      const body: IrStmt[] = [
        {
          kind: "varDecl",
          localId: "sec.0",
          init: {
            kind: "libCall",
            fn: "crypto.randomBytes",
            args: [{ kind: "varRef", localId: "size.0", type: F64, loc }],
            type: BYTES_U8,
            loc,
          },
          loc,
        },
        // Node's randomFill answers a ZERO-length fill synchronously
        // (`if (size === 0) callback(null, buf)`); every other size runs on
        // the threadpool, which the deferred delivery stands for.
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: { kind: "bytesIntrinsic", method: "length", receiver: { kind: "varRef", localId: "sec.0", type: BYTES_U8, loc }, args: [], type: F64, loc },
            right: { kind: "numLit", value: 0, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: [{ kind: "exprStmt", expr: { kind: "callValue", callee: dhNotifyClosure(L, cbT, loc)!, args: [], type: VOID, loc }, loc }],
          else_: [
            {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "timers.setImmediate", args: [notify], type: F64, loc },
              loc,
            },
          ],
          loc,
        },
      ];
      L.liftedFns.push({
        name,
        params: [
          { localId: "size.0", name: "size", type: F64 },
          { localId: "cb.0", name: "cb", type: cbT },
        ],
        returnType: VOID,
        locals: [
          { id: "size.0", name: "size", type: F64, mutable: false },
          { id: "cb.0", name: "cb", type: cbT, mutable: false, boxed: true },
          { id: "sec.0", name: "sec", type: BYTES_U8, mutable: false, boxed: true },
        ],
        body,
        loc,
      });
    }
    return { kind: "call", callee: name, args: [size, cb], type: VOID, loc };
  }

/** True when `node` names crypto.diffieHellman as a promisify TARGET: the
   * import binding itself, or a one-hop const alias of it. The X25519
   * module writes
   *
   *     const diffieHellmanWithCallback = diffieHellman as unknown as (...)
   *
   * and promisifies THAT, so the cast-alias hop is the whole reason the
   * site is not already served. The hop is narrow on purpose -- a const
   * whose initializer strips to a builtin-import identifier IS that
   * function, and nothing else resolves here. */
  function isDiffieHellmanPromisifyTarget(L: Lowerer, node: ts.Expression): boolean {
    const e = stripTypeCasts(node);
    if (!ts.isIdentifier(e)) return false;
    const direct = L.builtinImportOf(e);
    if (direct) return direct.module === "crypto" && direct.member === "diffieHellman";
    const sym = L.checker.getSymbolAtLocation(e);
    const decl = sym ? L.checker.declarationsOf(sym)[0] : undefined;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
    if ((decl.parent.flags & ts.NodeFlags.Const) === 0 || decl.initializer === undefined) return false;
    const init = stripTypeCasts(decl.initializer);
    if (!ts.isIdentifier(init)) return false;
    const via = L.builtinImportOf(init);
    return via !== null && via.module === "crypto" && via.member === "diffieHellman";
  }

/** `promisify(diffieHellman)` AS A VALUE -- a lifted
   * `(opts) => Promise<Buffer>` closure over the same agreement, settled
   * from the loop's poll station as Node's job is; a refusal rejects.
   *
   * A VALUE rather than a registered binding, which the settled table's
   * other targets are, and the difference is load-bearing: the X25519
   * module ASSIGNS this to a nullable `let` and later branches on it. A
   * declaration-shaped registration that emits nothing would leave that
   * `let` holding null, and the module would silently keep the synchronous
   * fallback where Node takes the async path -- a quiet divergence in place
   * of the loud fence. As a value it works in every position. */
  export function lowerPromisifiedDiffieHellmanValue(L: Lowerer, expr: ts.CallExpression, bi: { module: string; member: string }, loc: SrcLoc): IrExpr | null {
    if (bi.module !== "util" || bi.member !== "promisify") return null;
    if (expr.arguments.length !== 1 || expr.arguments.some(ts.isSpreadElement)) return null;
    if (!isDiffieHellmanPromisifyTarget(L, expr.arguments[0]!)) return null;
    // The promisified signature comes from the USE site's own mapping, so
    // the options record is the very shape its callers pass (a shape built
    // here instead could intern a second, unequal one).
    const fnT = L.mapTypeOf(L.typeOf(expr));
    if (fnT === null || fnT === undefined || fnT.kind !== "func") return null;
    if (fnT.rest || fnT.params.length !== 1) return null;
    const optT = fnT.params[0]!;
    if (optT.kind !== "record") return null;
    const shape = L.shapes.get(optT.shapeId);
    const privF = shape?.fields.find((f) => f.name === "privateKey");
    const pubF = shape?.fields.find((f) => f.name === "publicKey");
    if (!shape || shape.fields.length !== 2 || !privF || !pubF) return null;
    if (privF.type.kind !== "keyobj" || pubF.type.kind !== "keyobj") return null;
    if (fnT.ret.kind !== "promise" || fnT.ret.inner.kind !== "bytes" || fnT.ret.inner.elem !== "u8") return null;
    const promiseT = fnT.ret;
    const name = `%crypto.dh.promisified.${optT.shapeId}`;
    if (!L.liftedFns.some((f) => f.name === name)) {
      const read = (field: string): IrExpr => ({
        kind: "recordGet",
        obj: { kind: "varRef", localId: "opts.0", type: optT, loc },
        shapeId: optT.shapeId,
        field,
        type: KEYOBJ,
        loc,
      });
      L.liftedFns.push({
        name,
        params: [{ localId: "opts.0", name: "opts", type: optT }],
        returnType: promiseT,
        locals: [{ id: "opts.0", name: "opts", type: optT, mutable: false }],
        body: [
          {
            kind: "return",
            value: { kind: "libCall", fn: "key.dhAsync", args: [read("privateKey"), read("publicKey")], type: promiseT, loc },
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "closure", fnName: name, captures: [], type: funcOf([optT], promiseT), loc };
  }


  /** `promisify(<module>.<member>)` → the lib fn its call lowers to, for
   * the targets whose work is a synchronous lowering behind a settled
   * promise. Each entry's result type is `promise<bytes<u8>>`; a target
   * with a different shape wants its own arm at the call site. */
  export interface PromisifiedTarget {
    fn: IrLibFn;
    /** The lowered parameter types, in order — the call must pass exactly
     * these (Node's callback form takes an options argument too; passing
     * one fences rather than dropping settings that change the result). */
    params: IrType[];
    /** The promise's payload type. */
    inner: IrType;
    /** An argument the CALL must spell as this exact string literal and
     * which the lib fn does not take — pbkdf2's digest name, where the
     * lowering derives with one PRF and any other name would silently
     * derive a different key. */
    literalArg?: { index: number; value: string };
    /** An argument the CALL must spell as the literal `null` and which the
     * lib fn does not take — sign/verify's algorithm slot, where Ed25519
     * prescribes its own hash and Node rejects a named digest. */
    nullArg?: number;
    /** generateKeyPair: the payload is the two-KeyObject RECORD, which no
     * libCall can return (a record is an emitted struct, not a runtime
     * value). This branch builds the pair in the IR instead and wraps it
     * with promise.resolve, so `fn` and `inner` are unused for it. */
    pairGen?: true;
  }

  /* Exported because it is also the ANSWER to "which libCall spelling is
   * this member's promisified form" — the determinism attestation's fence
   * detector needs exactly that (library/fence-eval.ts reads it), and
   * copying the pairs into BUILTIN_MODULE_FN_ALIASES is how
   * crypto.randomIntAsync and crypto.randomBytesAsync ended up demoting
   * an attestation that no declarable fence could deny. */
  export const PROMISIFY_SETTLED: Record<string, PromisifiedTarget | undefined> = {
    "zlib.deflate": { fn: "zlib.deflateAsync", params: [BYTES_U8], inner: BYTES_U8 },
    "zlib.unzip": { fn: "zlib.unzipAsync", params: [BYTES_U8], inner: BYTES_U8 },
    "zlib.deflateRaw": { fn: "zlib.deflateRawAsync", params: [BYTES_U8], inner: BYTES_U8 },
    "zlib.inflateRaw": { fn: "zlib.inflateRawAsync", params: [BYTES_U8], inner: BYTES_U8 },
    "crypto.randomInt": { fn: "crypto.randomIntAsync", params: [F64, F64], inner: F64 },
    // The asymmetric trio. sign/verify take Node's algorithm slot as the
    // literal null (nullArg) and drop it: Ed25519 prescribes SHA-512.
    // fn/inner are placeholders here — the pairGen branch reads the call
    // type and builds the record itself (see lowerPromisifiedSettledCall).
    "crypto.generateKeyPair": {
      fn: "key.genAsync",
      params: [STRING],
      inner: KEYOBJ,
      pairGen: true,
    },
    "crypto.sign": {
      fn: "key.signAsync",
      params: [BYTES_U8, BYTES_U8, KEYOBJ],
      inner: BYTES_U8,
      nullArg: 0,
    },
    "crypto.verify": {
      fn: "key.verifyAsync",
      params: [BYTES_U8, BYTES_U8, KEYOBJ, BYTES_U8],
      inner: BOOL,
      nullArg: 0,
    },
    "crypto.randomBytes": { fn: "crypto.randomBytesAsync", params: [F64], inner: BYTES_U8 },
    // pbkdf2's callback form takes the digest name as its fifth argument;
    // the lowering derives with sha256, so a different name would have to
    // fence here the way pbkdf2Sync's does. Until the table can express
    // that, only the four leading arguments are accepted and the digest
    // stays the sync path's business.
    "crypto.pbkdf2": {
      fn: "crypto.pbkdf2Sha256Async",
      params: [BYTES_U8, BYTES_U8, F64, F64, STRING],
      inner: BYTES_U8,
      literalArg: { index: 4, value: "sha256" },
    },
  };

  /** A call THROUGH a settled-promise promisified binding: one libCall of
   * the mapped fn over the single bytes argument. Node's callback form
   * takes an options object too; a call that passes one fences rather
   * than dropping settings that change the output. */
  export function lowerPromisifiedSettledCall(L: Lowerer, expr: ts.CallExpression, target: PromisifiedTarget, loc: SrcLoc): IrExpr {
    const name = target.fn.replace(/^[a-z]+\./, "").replace(/Async$/, "");
    // `deflateAsync(bytes, { level })` — the ONE trailing option that has a
    // lowering, because the codec already takes it (scr_zlib_deflate_mode's
    // level parameter) and because DROPPING it would be a wrong answer
    // rather than a missing feature: the level changes the compressed
    // bytes. zapo's companion-host history sync is the program
    // (`deflateAsync(serialized, { level: 1 })` — the level the phone
    // uses). An options object carrying anything else keeps the fence
    // below: those settings would change the output too, and none of them
    // reach the codec yet.
    if (target.fn === "zlib.deflateAsync" && expr.arguments.length === 2 && !expr.arguments.some(ts.isSpreadElement)) {
      const level = soleLevelOption(L, expr.arguments[1]!);
      if (level !== null) {
        const data = L.lowerExprExpecting(expr.arguments[0]!, BYTES_U8);
        return {
          kind: "libCall",
          fn: "zlib.deflateAsyncLevel",
          args: [data, level],
          type: { kind: "promise", inner: BYTES_U8 },
          loc,
        };
      }
    }
    if (expr.arguments.length !== target.params.length || expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        `the promisified ${name} with this argument shape`,
        expr,
        `the supported form passes exactly ${target.params.length} argument${target.params.length === 1 ? "" : "s"} — ` +
          "Node's trailing options would change the result",
      );
    }
    if (target.literalArg !== undefined) {
      const { index, value } = target.literalArg;
      const t = L.typeOf(expr.arguments[index]!);
      if (!t.isStringLiteralType() || t.value !== value) {
        L.noLowering(
          `the promisified ${name} with this digest`,
          expr.arguments[index]!,
          `${value} is the derived PRF — pass it as a literal (another digest would derive a different key)`,
        );
      }
    }
    if (target.pairGen === true) {
      const curve = asymCurveOf(L, expr);
      if (curve === null) {
        L.noLowering(
          "the promisified generateKeyPair for this key type",
          expr.arguments[0] ?? expr,
          "x25519, ed25519 and the ml-kem sizes are the compiled key types — pass a literal or a variable typed as a union of them",
        );
      }
      const resultT = L.mapTypeOf(L.typeOf(expr));
      if (resultT?.kind !== "promise" || resultT.inner.kind !== "record") {
        L.noLowering("the promisified generateKeyPair at this type", expr);
      }
      const site = locOf(expr);
      const args = curve.kind === "numLit" ? [] : [curve];
      return { kind: "call", callee: genPairHelper(L, resultT.inner, curve, site), args, type: resultT, loc: site };
    }
    if (target.nullArg !== undefined) {
      const nullSlot = expr.arguments[target.nullArg]!;
      if (nullSlot.kind !== ts.SyntaxKind.NullKeyword) {
        L.noLowering(
          `the promisified ${name} with a named digest`,
          nullSlot,
          "Ed25519 prescribes its own hash — pass null, exactly as Node requires here",
        );
      }
    }
    const args = target.params
      .map((p, i) => (i === target.literalArg?.index || i === target.nullArg ? null : L.lowerExprExpecting(expr.arguments[i]!, p)))
      .filter((a): a is IrExpr => a !== null);
    return { kind: "libCall", fn: target.fn, args, type: { kind: "promise", inner: target.inner }, loc };
  }

/** A call THROUGH a promisified-execFile binding:
   * `execFileAsync(file, args?, options?)` → one call of the interned
   * %execFileAsync helper — an ASYNC IR function (throw-becomes-rejection
   * for free) that runs the exec core synchronously and returns
   * `{ stdout, stderr }`, exactly Node's promisified execFile behind an
   * already-settled promise (the fs/promises stance, divergence 23).
   * Options are the exec-sync slice minus stdio (the async form always
   * captures both streams, no echo): encoding must spell utf8, cwd/env/
   * timeout lower, maxBuffer/windowsHide are accepted no-ops, killSignal
   * only as its SIGTERM default. Rejections carry Node's async messages
   * ("Command failed: <cmd>\n<stderr>" — the trailing newline is Node's —
   * and "spawn <file> ENOENT" with .code); Node's numeric `.code` on a
   * Command-failed rejection (the exit status) is NOT carried —
   * SEMANTICS.md divergence 50's stance. */
  export function lowerExecFileAsyncCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (expr.arguments.length < 1 || expr.arguments.length > 3 || expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        "the promisified execFile with this argument shape",
        expr,
        "the supported form is execFileAsync(file, args?, options?)",
      );
    }
    const cmd = L.lowerExprExpecting(expr.arguments[0]!, STRING);
    const argv = L.lowerChildArgsArg(expr.arguments[1], loc);
    const optsNode = expr.arguments[2];

    const bool = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
    const num = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    const helper = execFileAsyncHelper(L, loc);
    const envRecT: IrType = { kind: "record", shapeId: helper.envShapeId };
    const envRec = (has: boolean, pairs: IrExpr): IrExpr => ({
      kind: "recordLit",
      fields: [
        { name: "has", value: bool(has) },
        { name: "pairs", value: pairs },
      ],
      type: envRecT,
      loc,
    });
    const emptyPairs = (): IrExpr => ({ kind: "arrayLit", elems: [], type: arrayOf(STRING), loc });
    let cwd: IrExpr = emptyStr;
    let env: IrExpr = envRec(false, emptyPairs());
    let timeout: IrExpr = num(0);
    if (optsNode) {
      if (!ts.isObjectLiteralExpression(optsNode)) {
        L.noLowering(
          "the promisified execFile with a non-literal options argument",
          optsNode,
          "pass the options inline so each member can be checked",
        );
      }
      for (const p of optsNode.properties) {
        // The conditional-spread idiom carrying `env` — the portless
        // opensslAsync shape: `...(c ? { env: { ...process.env, ...extra
        // } } : {})` (either orientation). The condition evaluates ONCE
        // and picks between the has-env record (whose pairs build lazily
        // in that arm — tsc's narrowing of the condition holds there) and
        // the inherit-parent default, exactly the spread's semantics.
        if (ts.isSpreadAssignment(p)) {
          const cs = conditionalSpreadOf(p.expression);
          if (cs !== null && cs !== "unsupported" && cs.props.length === 1 &&
              cs.props[0]!.name.text === "env" && ts.isPropertyAssignment(cs.props[0]!)) {
            const cond = L.lowerCondition(cs.cond);
            const carried = envRec(true, L.recordToEnvPairs((cs.props[0] as ts.PropertyAssignment).initializer));
            const absent = envRec(false, emptyPairs());
            env = {
              kind: "ternary",
              cond,
              then: cs.whenTrue ? carried : absent,
              else_: cs.whenTrue ? absent : carried,
              type: envRecT,
              loc,
            };
            continue;
          }
          L.noLowering(
            "the promisified execFile with this options spread",
            p,
            "the one supported spread is the conditional `...(c ? { env: ... } : {})` (either orientation) — write other members inline",
          );
        }
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            "the promisified execFile with this options shape",
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        switch (m.name) {
          case "encoding": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || (t.value !== "utf8" && t.value !== "utf-8")) {
              L.noLowering(
                "the promisified execFile with a non-utf8 encoding",
                m.value,
                'outputs are captured as utf8 — pass { encoding: "utf8" } (Node\'s own default here)',
              );
            }
            break;
          }
          case "cwd":
            cwd = L.lowerExprExpecting(m.value, STRING);
            break;
          case "env":
            env = envRec(true, L.recordToEnvPairs(m.value));
            break;
          case "timeout":
            timeout = L.lowerExprExpecting(m.value, F64);
            break;
          case "maxBuffer":
            L.lowerExpr(m.value); // accepted, not enforced (divergence 50)
            break;
          case "windowsHide":
            L.lowerExpr(m.value); // Node no-op on POSIX
            break;
          case "killSignal": {
            const t = L.typeOf(m.value);
            if (!t.isStringLiteralType() || t.value !== "SIGTERM") {
              L.noLowering(
                "the promisified execFile with a non-default killSignal",
                m.value,
                "only the SIGTERM default is implemented for the timeout kill",
              );
            }
            break;
          }
          default:
            L.noLowering(
              `the promisified execFile option '${m.name}'`,
              p,
              "encoding, cwd, env, timeout, and maxBuffer are the supported options",
            );
        }
      }
    }
    return {
      kind: "call",
      callee: helper.name,
      args: [cmd, argv, cwd, env, timeout],
      type: { kind: "promise", inner: { kind: "record", shapeId: helper.shapeId } },
      loc,
    };
  }

/** The interned `%execFileAsync` helper behind promisified-execFile
   * calls: an ASYNC IR function (params: cmd, argv, cwd, hasEnv, envPairs,
   * timeoutMs) whose body runs the may-throw cp.execCapture libCall — the
   * async machinery turns a throw into the rejection, Node's promisified
   * behavior — and returns the `{ stdout, stderr }` record built from the
   * capture. One helper per program (the shape is fixed). */
  export function execFileAsyncHelper(L: Lowerer, loc: SrcLoc): { name: string; shapeId: string; envShapeId: string } {
    const shapeId = L.shapes.intern([
      { name: "stderr", type: STRING },
      { name: "stdout", type: STRING },
    ]);
    // The env choice travels as ONE {has, pairs} record so a conditional
    // env spread's condition evaluates exactly once at the call site (has
    // and pairs both derive from it).
    const envShapeId = L.shapes.intern([
      { name: "has", type: BOOL },
      { name: "pairs", type: arrayOf(STRING) },
    ]);
    const key = "execFileAsync";
    const existing = L.widthHelpers.get(key);
    if (existing) return { name: existing, shapeId, envShapeId };
    const name = `%execFileAsync.${L.widthHelpers.size}`;
    L.widthHelpers.set(key, name);
    const recT: IrType = { kind: "record", shapeId };
    const envRecT: IrType = { kind: "record", shapeId: envShapeId };
    const strArrT = arrayOf(STRING);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "r.0",
        init: {
          kind: "libCall",
          fn: "cp.execCapture",
          args: [
            ref("cmd.0", STRING),
            ref("argv.0", strArrT),
            ref("cwd.0", STRING),
            { kind: "recordGet", obj: ref("env.0", envRecT), shapeId: envShapeId, field: "has", type: BOOL, loc },
            { kind: "recordGet", obj: ref("env.0", envRecT), shapeId: envShapeId, field: "pairs", type: strArrT, loc },
            ref("timeout.0", F64),
          ],
          type: SPAWNRES_T,
          loc,
        },
        loc,
      },
      {
        kind: "return",
        value: {
          kind: "recordLit",
          fields: [
            { name: "stderr", value: { kind: "libCall", fn: "spawnRes.stderr", args: [ref("r.0", SPAWNRES_T)], type: STRING, loc } },
            { name: "stdout", value: { kind: "libCall", fn: "spawnRes.stdout", args: [ref("r.0", SPAWNRES_T)], type: STRING, loc } },
          ],
          type: recT,
          loc,
        },
        loc,
      },
    ];
    L.liftedFns.push({
      name,
      params: [
        { localId: "cmd.0", name: "cmd", type: STRING },
        { localId: "argv.0", name: "argv", type: strArrT },
        { localId: "cwd.0", name: "cwd", type: STRING },
        { localId: "env.0", name: "env", type: envRecT },
        { localId: "timeout.0", name: "timeout", type: F64 },
      ],
      returnType: recT,
      async: true,
      locals: [
        { id: "cmd.0", name: "cmd", type: STRING, mutable: false },
        { id: "argv.0", name: "argv", type: strArrT, mutable: false },
        { id: "cwd.0", name: "cwd", type: STRING, mutable: false },
        { id: "env.0", name: "env", type: envRecT, mutable: false },
        { id: "timeout.0", name: "timeout", type: F64, mutable: false },
        { id: "r.0", name: "r", type: SPAWNRES_T, mutable: false },
      ],
      body,
      loc,
    });
    return { name, shapeId, envShapeId };
  }

/** An `env` option object → the [k, v, ...] pairs array cp.execSync
   * consumes. The value must be a record (an index-signature ProcessEnv
   * snapshot — `{ ...process.env, X: y }` — or a plain string-map): its
   * string-typed fields and, for index-signature shapes, overflow entries
   * flatten in JS own-key order, undefined-armed values SKIPPED (Node
   * drops undefined env entries). Reuses the interned overflow-keys/read
   * machinery. */
  export function recordToEnvPairs(L: Lowerer, node: ts.Expression): IrExpr {
    const v = L.lowerExpr(node);
    if (v.type.kind !== "record") {
      L.noLowering(
        `an env option of '${L.fmt(v.type)}' values`,
        node,
        "pass a string-keyed object (spread process.env or build a Record<string, string>)",
      );
    }
    const helper = L.envToPairsHelper(v.type.shapeId, locOf(node), true);
    if (helper === null) {
      L.noLowering(
        `an env option of '${L.fmt(v.type)}' values`,
        node,
        "env fields must be strings (or string | undefined)",
      );
    }
    return { kind: "call", callee: helper, args: [v], type: arrayOf(STRING), loc: locOf(node) };
  }

/** True when `node`'s checker type is readline's Interface (stdlib
   * provenance + the enclosing "readline" ambient module — the name alone
   * is too generic). The interface maps to an f64 handle, so the IR type
   * cannot discriminate it from a plain number. */
  function isReadlineTyped(L: Lowerer, node: ts.Expression): boolean {
    const t = L.typeOf(node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== "Interface") return false;
    return L.checker.declarationsOf(sym).some((d) => {
      if (!ts.isClassDeclaration(d) && !ts.isInterfaceDeclaration(d)) return false;
      if (!L.isStdlibFile(d.getSourceFile())) return false;
      let up: ts.Node | undefined = d.parent;
      while (up) {
        if (ts.isModuleDeclaration(up) && ts.isStringLiteral(up.name)) {
          return up.name.text === "readline" || up.name.text === "node:readline";
        }
        up = up.parent;
      }
      return false;
    });
  }

/** Method calls on readline Interface receivers: `rl.question(query, cb)`
   * writes the query to stdout and delivers the next stdin line's text to
   * the callback (one (answer: string) parameter, or none); `rl.close()`
   * fires the 'close' listeners synchronously (Node's inline emit) and
   * releases the loop; `rl.on("close", cb)` registers a zero-arg
   * listener. Everything else the lib declares (on("line"), prompt,
   * setPrompt, ...) fences member-qualified. Null for non-Interface
   * receivers. */
  /** The channel-name argument of the diagnostics_channel surface: a
   * string (dyn names ride the validated extraction — Node's non-string
   * names would throw ERR_INVALID_ARG_TYPE where the dynCheck throws its
   * annotated TypeError; symbol names have no lowering and fence through
   * the coercion's own rejection). */
  function dcChannelNameArg(L: Lowerer, node: ts.Expression): IrExpr {
    return L.lowerExprExpecting(node, STRING);
  }

  /** A diagnostics_channel subscriber as a dyn value: dyn callables pass
   * through (test/common's mustCall wrapper — an untyped JS function
   * value), boxable typed closures ride dynFrom. Identity is preserved
   * either way, so unsubscribe(fn) finds the subscribe(fn) entry. */
  function dcSubscriberArg(L: Lowerer, node: ts.Expression): IrExpr {
    // The stdlib GLOBAL setImmediate as a function value (the Node-suite
    // traceCallback shape): a minted native dyn callable — the identifier
    // has no other first-class story.
    if (ts.isIdentifier(node) && node.text === "setImmediate") {
      const sym = L.checker.getSymbolAtLocation(node);
      const decls = sym ? L.checker.declarationsOf(sym) : [];
      if (decls.length > 0 && decls.every((d) => L.isStdlibFile(d.getSourceFile()))) {
        return { kind: "libCall", fn: "timers.setImmediateFnValue", args: [], type: DYN, loc: locOf(node) };
      }
    }
    const cb = L.lowerExpr(node);
    if (cb.type.kind === "dyn") return cb;
    if (
      cb.type.kind === "func" &&
      canBoxFuncIntoDyn(cb.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      return { kind: "dynFrom", value: cb, type: DYN, loc: locOf(node) };
    }
    L.unsupported(
      "SC1090",
      node,
      `channel subscribers of type '${L.fmt(cb.type)}' (subscribers cross as dyn functions — parameters must be dyn-representable)`,
    );
  }

  /** A published message as a dyn value: dyn passes through, everything
   * in the dynFrom domain (JSON-safe data, bytes, %Error, boxable
   * functions, handle kinds) boxes; the rest fences with the domain named. */
  function dcMessageArg(L: Lowerer, node: ts.Expression): IrExpr {
    // An explicit `undefined` argument (tracePromise(fn, ctx, undefined,
    // ...args) — Node's own no-this spelling) is the undefined dyn value,
    // exactly what an omitted slot defaults to.
    if (ts.isIdentifier(node) && node.text === "undefined") {
      return dynUndefinedExpr(locOf(node));
    }
    const msg = L.lowerExpr(node);
    if (msg.type.kind === "dyn") return msg;
    if (canConvertToDyn(msg.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))) {
      return { kind: "dynFrom", value: msg, type: DYN, loc: locOf(node) };
    }
    L.unsupported(
      "SC1090",
      node,
      `publishing '${L.fmt(msg.type)}' messages (messages cross as dyn values — JSON-safe data, Uint8Array, errors, and functions)`,
    );
  }

  /** The checker type a dc receiver is tested by. Inside an optional chain the
   * receiver is a chain-bound handle (`ch?.publish()`): the body only runs when
   * it is non-nullish, so its `Channel | undefined` union is read as the Channel. */
  function dcReceiverType(L: Lowerer, node: ts.Expression): ts.Type {
    const t = L.typeOf(node);
    return L.chainRecvByNode.has(node) ? L.checker.getNonNullableType(t) : t;
  }

  /** True when `node`'s checker type is diagnostics_channel's Channel
   * (stdlib provenance plus the ambient module, the readline.Interface
   * technique — the value itself is an f64 handle, types.ts). */
  function isDcChannelTyped(L: Lowerer, node: ts.Expression): boolean {
    const t = dcReceiverType(L, node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== "Channel") return false;
    return L.checker.declarationsOf(sym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        L.isStdlibFile(d.getSourceFile()),
    );
  }

  /** Method calls on diagnostics_channel Channel receivers:
   * publish(message), subscribe(fn), unsubscribe(fn) — over the f64
   * channel handle. The rest of the declared surface (bindStore,
   * runStores) fences member-qualified. Null for non-Channel receivers. */
  export function lowerDcChannelMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!isDcChannelTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "publish" && call.arguments.length === 1) {
      const receiver = dcHandleArg(L, access.expression, "dc.unboxChan");
      const msg = dcMessageArg(L, call.arguments[0]!);
      return { kind: "libCall", fn: "dc.publish", args: [receiver, msg], type: VOID, loc };
    }
    if ((name === "subscribe" || name === "unsubscribe") && call.arguments.length === 1) {
      const receiver = dcHandleArg(L, access.expression, "dc.unboxChan");
      const cb = dcSubscriberArg(L, call.arguments[0]!);
      return name === "subscribe"
        ? { kind: "libCall", fn: "dc.chanSubscribe", args: [receiver, cb], type: VOID, loc }
        : { kind: "libCall", fn: "dc.chanUnsubscribe", args: [receiver, cb], type: BOOL, loc };
    }
    // bindStore(store[, transform]) / unbindStore(store) / runStores(data,
    // fn[, thisArg[, ...args]]): the AsyncLocalStorage integration — the
    // store argument is the ALS f64 handle; the transform crosses as a
    // dyn function (absent = identity, the undefined dyn value); runStores
    // enters the bound stores, publishes inside them, and forwards
    // this/arguments to fn exactly like the trace calls.
    if ((name === "bindStore" || name === "unbindStore") &&
        call.arguments.length >= 1 && call.arguments.length <= (name === "bindStore" ? 2 : 1)) {
      if (!isAlsTyped(L, call.arguments[0]!)) {
        L.noLowering(
          `Channel.${name} with this store argument`,
          call.arguments[0]!,
          "an AsyncLocalStorage instance (node:async_hooks) is the supported store",
        );
      }
      const receiver = dcHandleArg(L, access.expression, "dc.unboxChan");
      const store = L.lowerExprExpecting(call.arguments[0]!, F64);
      if (name === "unbindStore") {
        return { kind: "libCall", fn: "dc.chanUnbindStore", args: [receiver, store], type: BOOL, loc };
      }
      const transform: IrExpr = call.arguments[1] !== undefined
        ? dcSubscriberArg(L, call.arguments[1]!)
        : dynUndefinedExpr(loc);
      return { kind: "libCall", fn: "dc.chanBindStore", args: [receiver, store, transform], type: VOID, loc };
    }
    if (name === "runStores" && call.arguments.length >= 2) {
      const receiver = dcHandleArg(L, access.expression, "dc.unboxChan");
      const data = dcMessageArg(L, call.arguments[0]!);
      const fn = dcSubscriberArg(L, call.arguments[1]!);
      const thisArg: IrExpr = call.arguments[2] !== undefined
        ? dcMessageArg(L, call.arguments[2]!)
        : dynUndefinedExpr(loc);
      const rest = dcTraceArgsArr(L, call.arguments.slice(3), loc);
      return { kind: "libCall", fn: "dc.chanRunStores", args: [receiver, data, fn, thisArg, rest], type: DYN, loc };
    }
    L.noLowering(
      `Channel.${name}`,
      call,
      "publish(message), subscribe(fn), unsubscribe(fn), bindStore/unbindStore/runStores, and the name/hasSubscribers reads are the supported Channel members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

  /** True when `node`'s checker type is async_hooks' AsyncLocalStorage
   * (the Channel detection's shape — the value is an f64 store handle,
   * types.ts). */
  function isAlsTyped(L: Lowerer, node: ts.Expression): boolean {
    const t = L.typeOf(node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== "AsyncLocalStorage") return false;
    return L.checker.declarationsOf(sym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        L.isStdlibFile(d.getSourceFile()),
    );
  }

  /** Method calls on AsyncLocalStorage receivers: run(store, fn, ...args),
   * exit(fn, ...args), getStore(), enterWith(store), disable() — over the
   * f64 store handle (als.* libCalls; values cross as dyn values). Null
   * for non-ALS receivers. */
  export function lowerAlsMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!isAlsTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "getStore" && call.arguments.length === 0) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      return { kind: "libCall", fn: "als.get", args: [receiver], type: DYN, loc };
    }
    if (name === "run" && call.arguments.length >= 2) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      const value = dcMessageArg(L, call.arguments[0]!);
      const fn = dcSubscriberArg(L, call.arguments[1]!);
      const rest = dcTraceArgsArr(L, call.arguments.slice(2), loc);
      return { kind: "libCall", fn: "als.run", args: [receiver, value, fn, rest], type: DYN, loc };
    }
    if (name === "exit" && call.arguments.length >= 1) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      const fn = dcSubscriberArg(L, call.arguments[0]!);
      const rest = dcTraceArgsArr(L, call.arguments.slice(1), loc);
      return { kind: "libCall", fn: "als.exitRun", args: [receiver, fn, rest], type: DYN, loc };
    }
    if (name === "enterWith" && call.arguments.length === 1) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      const value = dcMessageArg(L, call.arguments[0]!);
      return { kind: "libCall", fn: "als.enterWith", args: [receiver, value], type: VOID, loc };
    }
    if (name === "disable" && call.arguments.length === 0) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      return { kind: "libCall", fn: "als.disable", args: [receiver], type: VOID, loc };
    }
    L.noLowering(
      `AsyncLocalStorage.${name}`,
      call,
      "run(store, fn, ...args), exit(fn, ...args), getStore(), enterWith(store), and disable() are the supported AsyncLocalStorage members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

  /** Property reads on Channel receivers: `.name` (the registration
   * string) and `.hasSubscribers` (the publish guard). Null for
   * non-Channel receivers and other members (the method fence owns them). */
  export function lowerDcChannelProperty(L: Lowerer, access: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(access)) return null;
    const name = access.name.text;
    if (name !== "name" && name !== "hasSubscribers") return null;
    if (!isDcChannelTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const loc = locOf(access);
    const receiver = dcHandleArg(L, access.expression, "dc.unboxChan");
    return name === "name"
      ? { kind: "libCall", fn: "dc.chanName", args: [receiver], type: STRING, loc }
      : { kind: "libCall", fn: "dc.chanHasSubscribers", args: [receiver], type: BOOL, loc };
  }

  /** True when `node`'s checker type is diagnostics_channel's
   * TracingChannel (the Channel detection's shape — the value is an f64
   * handle into the tracing registry, types.ts). */
  function isDcTracingChannelTyped(L: Lowerer, node: ts.Expression): boolean {
    const t = dcReceiverType(L, node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== "TracingChannel") return false;
    return L.checker.declarationsOf(sym).some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
        L.isStdlibFile(d.getSourceFile()),
    );
  }

  /** A Channel or TracingChannel value as the f64 registry id the dc.* libCalls
   * take. The static type is a dyn HANDLE box (types.ts), so it unboxes here;
   * a value that already lowered to f64 passes through. */
  function dcHandleArg(L: Lowerer, node: ts.Expression, unbox: "dc.unboxChan" | "dc.unboxTc"): IrExpr {
    const e = L.lowerExpr(node);
    if (e.type.kind === "f64") return e;
    if (e.type.kind === "dyn") return { kind: "libCall", fn: unbox, args: [e], type: F64, loc: locOf(node) };
    return L.badType(node, L.typeOf(node));
  }

  const DC_TRACE_EVENTS = ["start", "end", "asyncStart", "asyncEnd", "error"] as const;

  /** A TracingChannel handlers object as a dyn value: dyn passes through;
   * an INLINE object literal of plain event-name properties builds the checked-dynamic tree
   * object member-by-member (each value through the message conversion —
   * closures box by identity, so unsubscribe still matches), covering the
   * `{ start: () => {} }` spelling whose record type (function members)
   * has no whole-value conversion. Everything else rides dcMessageArg. */
  function dcHandlersArg(L: Lowerer, node: ts.Expression): IrExpr {
    let e = node;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (
      ts.isObjectLiteralExpression(e) &&
      L.mapTypeOf(L.typeOf(e))?.kind === "record" &&
      e.properties.length > 0 &&
      e.properties.every((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name))
    ) {
      const loc = locOf(e);
      return {
        kind: "dynObjLit",
        fields: e.properties.map((p) => {
          const pa = p as ts.PropertyAssignment;
          return {
            key: { kind: "strLit", value: (pa.name as ts.Identifier).text, type: STRING, loc: locOf(pa) },
            value: dcMessageArg(L, pa.initializer),
          };
        }),
        type: DYN,
        loc,
      };
    }
    return dcMessageArg(L, node);
  }

  /** A trace-call argument list's tail as ONE dyn array (dynArrLit over
   * per-element conversions). Spread arguments fence — the built array
   * must mirror the call site's argument vector exactly. */
  function dcTraceArgsArr(L: Lowerer, args: readonly ts.Expression[], loc: SrcLoc): IrExpr {
    const elems = args.map((a) => {
      if (ts.isSpreadElement(a)) {
        L.noLowering(
          "trace calls with spread arguments",
          a,
          "write the traced arguments positionally",
        );
      }
      return dcMessageArg(L, a);
    });
    return { kind: "dynArrLit", elems, type: DYN, loc };
  }

  /** Method calls on TracingChannel receivers: subscribe/unsubscribe over
   * a dyn handlers object, traceSync/traceCallback through the runtime's
   * publish choreography (dc.tcTraceSync/dc.tcTraceCallback — fn, context,
   * thisArg, and the argument vector all cross as dyn values; context
   * defaults to a fresh `{}` and thisArg to undefined, Node's defaults),
   * and tracePromise through the reaction-fiber choreography
   * (dc.tcTracePromise — the result is the reaction promise, typed
   * promise<dyn> so .then/.catch chains ride the promise lowerings).
   * Null for non-TracingChannel receivers. */
  export function lowerDcTracingChannelMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!isDcTracingChannelTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if ((name === "subscribe" || name === "unsubscribe") && call.arguments.length === 1) {
      const receiver = dcHandleArg(L, access.expression, "dc.unboxTc");
      const handlers = dcHandlersArg(L, call.arguments[0]!);
      return name === "subscribe"
        ? { kind: "libCall", fn: "dc.tcSubscribe", args: [receiver, handlers], type: VOID, loc }
        : { kind: "libCall", fn: "dc.tcUnsubscribe", args: [receiver, handlers], type: BOOL, loc };
    }
    if ((name === "traceSync" || name === "traceCallback" || name === "tracePromise") &&
        call.arguments.length >= 1) {
      const receiver = dcHandleArg(L, access.expression, "dc.unboxTc");
      const fn = dcSubscriberArg(L, call.arguments[0]!);
      // traceSync(fn, context?, thisArg?, ...args) /
      // tracePromise(fn, context?, thisArg?, ...args) /
      // traceCallback(fn, position?, context?, thisArg?, ...args)
      const shift = name === "traceCallback" ? 1 : 0;
      const ctxNode = call.arguments[1 + shift];
      const thisNode = call.arguments[2 + shift];
      const ctx: IrExpr = ctxNode !== undefined
        ? dcMessageArg(L, ctxNode)
        : { kind: "dynObjLit", fields: [], type: DYN, loc };
      const thisArg: IrExpr = thisNode !== undefined ? dcMessageArg(L, thisNode) : dynUndefinedExpr(loc);
      const rest = dcTraceArgsArr(L, call.arguments.slice(3 + shift), loc);
      if (name === "traceSync") {
        return { kind: "libCall", fn: "dc.tcTraceSync", args: [receiver, fn, ctx, thisArg, rest], type: DYN, loc };
      }
      if (name === "tracePromise") {
        // The runtime returns the REACTION promise (dyn payload), so the
        // call site's .then/.catch chains ride the promise<dyn> lowerings.
        // A non-promise traced return wraps (PromiseResolve, Node) — on
        // the no-subscriber early exit too, where Node returns it raw
        // (SEMANTICS.md).
        return {
          kind: "libCall",
          fn: "dc.tcTracePromise",
          args: [receiver, fn, ctx, thisArg, rest],
          type: { kind: "promise", inner: DYN },
          loc,
        };
      }
      const pos: IrExpr = call.arguments[1] !== undefined
        ? L.lowerExprExpecting(call.arguments[1]!, F64)
        : { kind: "numLit", value: -1, type: F64, loc };
      return {
        kind: "libCall",
        fn: "dc.tcTraceCallback",
        args: [receiver, fn, pos, ctx, thisArg, rest],
        type: DYN,
        loc,
      };
    }
    L.noLowering(
      `TracingChannel.${name}`,
      call,
      "subscribe(handlers), unsubscribe(handlers), traceSync(fn, ...), traceCallback(fn, ...), tracePromise(fn, ...), and the per-event channel/hasSubscribers reads are the supported TracingChannel members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

  /** Property reads on TracingChannel receivers: the five event channels
   * (`.start` … `.error` — Channel-typed f64 handles the Channel lowerings
   * take over) and `.hasSubscribers` (the five-channel disjunction). Null
   * for other members and non-TracingChannel receivers. */
  export function lowerDcTracingChannelProperty(L: Lowerer, access: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(access)) return null;
    const name = access.name.text;
    const idx = (DC_TRACE_EVENTS as readonly string[]).indexOf(name);
    if (idx < 0 && name !== "hasSubscribers") return null;
    if (!isDcTracingChannelTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const loc = locOf(access);
    const receiver = dcHandleArg(L, access.expression, "dc.unboxTc");
    return idx >= 0
      ? {
          kind: "libCall",
          fn: "dc.boxChan",
          args: [{
            kind: "libCall",
            fn: "dc.tcChannel",
            args: [receiver, { kind: "numLit", value: idx, type: F64, loc }],
            type: F64,
            loc,
          }],
          type: DYN,
          loc,
        }
      : { kind: "libCall", fn: "dc.tcHasSubscribers", args: [receiver], type: BOOL, loc };
  }

  export function lowerReadlineMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!isReadlineTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "question" && call.arguments.length === 2) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      const query = L.lowerExprExpecting(call.arguments[0]!, STRING);
      const cb = L.lowerExpr(call.arguments[1]!);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 1) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          "question callbacks with more than one parameter or a return value",
        );
      }
      const param = cb.type.params[0];
      if (param !== undefined && param.kind !== "string") {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          `question callbacks whose parameter is not 'string' (got '${L.fmt(param)}')`,
        );
      }
      return { kind: "libCall", fn: "rl.question", args: [receiver, query, cb], type: VOID, loc };
    }
    if (name === "close" && call.arguments.length === 0) {
      const receiver = L.lowerExprExpecting(access.expression, F64);
      return { kind: "libCall", fn: "rl.close", args: [receiver], type: VOID, loc };
    }
    if (name === "on" && call.arguments.length === 2) {
      const evT = L.typeOf(call.arguments[0]!);
      const event = evT.isStringLiteralType() ? evT.value : null;
      if (event !== "close") {
        L.noLowering(
          `readline.Interface.on(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
          call.arguments[0]!,
          '"close" is the supported readline event (question(query, cb) is the line consumer)',
        );
      }
      if (!ts.isExpressionStatement(call.parent)) {
        L.unsupported(
          "SC1090",
          call,
          "chaining readline listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const receiver = L.lowerExprExpecting(access.expression, F64);
      const cb = L.lowerExpr(call.arguments[1]!);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 0) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          "close listeners with parameters or a return value (use ())",
        );
      }
      return { kind: "libCall", fn: "rl.onClose", args: [receiver, cb], type: VOID, loc };
    }
    L.noLowering(
      `readline.Interface.${name}`,
      call,
      'question(query, cb), close(), and on("close", cb) are the supported Interface members',
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** True when `node`'s checker type is the node:string_decoder
   * StringDecoder (stdlib provenance, the isTimeoutTyped technique) — the
   * decoder maps to its one-field pending record, so the IR type alone
   * cannot discriminate it from a user record. */
  function isStringDecoderTyped(L: Lowerer, node: ts.Expression): boolean {
    const t = L.typeOf(node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== "StringDecoder") return false;
    return L.checker.declarationsOf(sym).some(
      (d) =>
        (ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d)) &&
        L.isStdlibFile(d.getSourceFile()),
    );
  }

/** Method calls on StringDecoder receivers: `d.write(chunk)` decodes the
   * complete prefix of pending+chunk and re-buffers the trailing partial
   * sequence; `d.end()` flushes the buffered partial as its replacement
   * chars — Node's utf8 StringDecoder exactly (SEMANTICS.md), through the
   * interned %strdec helpers over the packed-f64 pending field. end(buf)
   * and the rest of @types/node's surface fence per member. Null for
   * non-decoder receivers. */
  export function lowerStringDecoderMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!isStringDecoderTyped(L, access.expression)) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "write" && call.arguments.length === 1) {
      const receiver = L.lowerExpr(access.expression);
      if (receiver.type.kind !== "record") L.badType(access.expression, L.typeOf(access.expression));
      const chunk = L.lowerExpr(call.arguments[0]!);
      if (!(chunk.type.kind === "bytes" && chunk.type.elem === "u8")) {
        L.noLowering(
          `StringDecoder.write of '${L.fmt(chunk.type)}' data`,
          call.arguments[0]!,
          "Buffer/Uint8Array chunks decode (narrow unions first)",
        );
      }
      const helper = L.strdecHelper("write", receiver.type.shapeId, loc);
      return { kind: "call", callee: helper, args: [receiver, chunk], type: STRING, loc };
    }
    if (name === "end") {
      if (call.arguments.length !== 0) {
        L.noLowering(
          "StringDecoder.end with a buffer argument",
          call,
          "write the buffer, then end(): d.write(buf) + d.end() is Node's own equivalence",
        );
      }
      const receiver = L.lowerExpr(access.expression);
      if (receiver.type.kind !== "record") L.badType(access.expression, L.typeOf(access.expression));
      const helper = L.strdecHelper("end", receiver.type.shapeId, loc);
      return { kind: "call", callee: helper, args: [receiver], type: STRING, loc };
    }
    L.noLowering(
      `StringDecoder.${name}`,
      call,
      "write(buffer) and end() are the supported StringDecoder members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** The interned %strdec helpers: write(d, chunk) returns the decoded
   * complete prefix and re-buffers the trailing partial into the pending
   * field; end(d) flushes it. Both thread the packed-f64 state through
   * the pure strdec.* libCalls. */
  export function strdecHelper(L: Lowerer, op: "write" | "end", shapeId: string, loc: SrcLoc): string {
    const key = `strdec.${op}`;
    const existing = L.widthHelpers.get(key);
    if (existing) return existing;
    const name = `%strdec.${op}.${L.widthHelpers.size}`;
    L.widthHelpers.set(key, name);
    const recT: IrType = { kind: "record", shapeId };
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const pendingRead = (): IrExpr => ({
      kind: "recordGet",
      obj: ref("d.0", recT),
      shapeId,
      field: "%pending",
      type: F64,
      loc,
    });
    const encRead = (): IrExpr => ({
      kind: "recordGet",
      obj: ref("d.0", recT),
      shapeId,
      field: "encoding",
      type: STRING,
      loc,
    });
    const params: { localId: string; name: string; type: IrType }[] = [
      { localId: "d.0", name: "d", type: recT },
    ];
    const locals: { id: string; name: string; type: IrType; mutable: boolean }[] = [
      { id: "d.0", name: "d", type: recT, mutable: false },
      { id: "s.0", name: "s", type: STRING, mutable: false },
    ];
    let body: IrStmt[];
    if (op === "write") {
      params.push({ localId: "chunk.0", name: "chunk", type: BYTES_U8 });
      locals.splice(1, 0, { id: "chunk.0", name: "chunk", type: BYTES_U8, mutable: false });
      body = [
        {
          kind: "varDecl",
          localId: "s.0",
          init: { kind: "libCall", fn: "strdec.write", args: [encRead(), pendingRead(), ref("chunk.0", BYTES_U8)], type: STRING, loc },
          loc,
        },
        {
          kind: "recordSet",
          obj: ref("d.0", recT),
          shapeId,
          field: "%pending",
          value: { kind: "libCall", fn: "strdec.next", args: [encRead(), pendingRead(), ref("chunk.0", BYTES_U8)], type: F64, loc },
          loc,
        },
        { kind: "return", value: ref("s.0", STRING), loc },
      ];
    } else {
      body = [
        {
          kind: "varDecl",
          localId: "s.0",
          init: { kind: "libCall", fn: "strdec.end", args: [encRead(), pendingRead()], type: STRING, loc },
          loc,
        },
        {
          kind: "recordSet",
          obj: ref("d.0", recT),
          shapeId,
          field: "%pending",
          value: { kind: "numLit", value: 0, type: F64, loc },
          loc,
        },
        { kind: "return", value: ref("s.0", STRING), loc },
      ];
    }
    L.liftedFns.push({ name, params, returnType: STRING, locals, body, loc });
    return name;
  }

/** `JSON.parse(text)` / `JSON.stringify(value)`.
   * - parse → a may-throw `libCall` producing a dyn value (the runtime JSON
   *   dyn); malformed input throws a catchable SyntaxError-shaped string.
   *   The divergence override types the one-argument form `unknown`; the
   *   lib's reviver form typechecks (returning `any`) and is fenced here.
   * - stringify → the type-DIRECTED `jsonStringify` node: the lib
   *   signature honestly says `any`, but lowering requires the argument's
   *   STATIC IR type to be JSON-safe — the backend emits a per-type
   *   serializer, never a dynamic walk, so dyn (and closures/class
   *   instances) are rejected here with a specific message. The
   *   `stringify(v, null, space)` pretty-print form compiles when the
   *   replacer is the literal null (or undefined) and the space is a
   *   LITERAL — Node's rules apply at compile time (numbers clamp to 0–10
   *   spaces, strings truncate to 10 code units) and the resolved indent
   *   rides the node to the backend's re-indenter. Function replacers and
   *   non-literal spaces stay fenced.
   * Null when this isn't a JSON member call. */
  export function lowerJsonMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    const member = L.stdlibGlobalMember(access, "JSON");
    if (member === null) return null;
    const loc = locOf(call);
    if (member === "parse" && call.arguments.length === 2 && !call.arguments.some((a) => ts.isSpreadElement(a))) {
      // JSON.parse(text, reviver): the walk runs in the runtime
      // (scr_json_parse_revive), calling the reviver with (key, value,
      // context) and this = holder. The reviver crosses as a dyn function.
      const text = L.lowerExprExpecting(call.arguments[0]!, STRING);
      const reviver = L.lowerExprExpecting(call.arguments[1]!, DYN);
      if (reviver.type.kind === "dyn") {
        return { kind: "libCall", fn: "json.parseRevive", args: [text, reviver], type: DYN, loc };
      }
    }
    if (member === "parse" && call.arguments.length !== 1) {
      L.noLowering(
        "JSON.parse with a reviver",
        call,
        "parse to `unknown` and validate with a checked cast ('as T') instead",
      );
    }
    if (member === "parse") {
      const text = L.lowerExprExpecting(call.arguments[0]!, STRING);
      return { kind: "libCall", fn: "json.parse", args: [text], type: DYN, loc };
    }
    if (member === "stringify") {
      const indent = stringifySpaceIndent(L, call);
      const argNode = call.arguments[0]!;
      // A require() value whose module has ENUMERABLE accessor exports: their
      // values are getter calls, and the serializer below walks the static
      // record, which holds no accessor slot. Refuse loudly rather than omit them.
      if (ts.isIdentifier(argNode) && isRequireBindingIdent(L, argNode)) {
        const depSf = moduleNsSourceFileOf(L, argNode);
        const acc = depSf !== null ? cjsEnumerableAccessorNames(depSf) : [];
        if (acc.length > 0) {
          L.unsupported(
            "SC1013",
            call,
            `JSON.stringify of the module value '${argNode.text}' with enumerable accessor exports (${acc.join(", ")}): each accessor's value is a getter call the serializer does not make`,
          );
        }
      }
      let value = L.lowerExpr(argNode);
      // A read maybeNarrow bridged out of a dyn with a VALIDATED extraction
      // is asked for the dyn UNDERNEATH here, and only when the extracted
      // type is one the type-directed serializer would refuse. The walker
      // is strictly more capable than the serializer for at least one kind:
      // a bigint reaches its BigInt case and throws V8's own "Do not know
      // how to serialize a BigInt", which is Node's answer byte for byte,
      // while the static bigint arm is a COMPILE-TIME refusal of a program
      // that ran correctly. Corpus 3542 is the fixture that records this,
      // and it is the audit that file demands of anyone widening the
      // bridge. Gated on jsonSafe so it can only turn a refusal into the
      // dyn path: a bridged f64/bool/string is already serializable and
      // keeps the per-type serializer it has always had.
      if (!L.jsonStringifiable(value.type)) {
        const under = narrowBridgeDyn(value);
        if (under !== null) value = under;
      }
      // An ISLAND value (`JSON.stringify(err)` on a package handle — the
      // island error-inspection idiom): the ENGINE's own JSON.stringify
      // runs, so key order, nesting, toJSON, and getters match Node by
      // construction, and the result converts to a static string through
      // the engine's own ToString — a root the stringify DROPS (undefined,
      // a bare function, a symbol) produces the TEXT "undefined" where
      // Node produces the undefined VALUE, exactly the dyn-root rule
      // (SEMANTICS.md 285: tsc's own lib types the return `string`, so no
      // statically-typed consumer can distinguish them). The compile-time-
      // resolved indent rides as the engine's own space argument.
      if (value.type.kind === "jsval") {
        const json: IrExpr = { kind: "jsOp", op: "globalGet", name: "JSON", args: [], type: JSVAL, loc };
        const args: IrExpr[] = [json, value];
        if (indent !== "") {
          args.push(
            { kind: "jsOp", op: "nullLit", args: [], type: JSVAL, loc },
            { kind: "jsMarshal", value: { kind: "strLit", value: indent, type: STRING, loc }, type: JSVAL, loc },
          );
        }
        const raw: IrExpr = { kind: "jsOp", op: "callMethod", name: "stringify", args, type: JSVAL, loc };
        return { kind: "jsOp", op: "toStr", args: [raw], type: STRING, loc };
      }
      // A dyn ROOT (`JSON.stringify(u)` over unknown / `{}` / `Object` /
      // `object` slots, the JSON.parse round-trip) serializes with the
      // runtime's dyn walker instead of a type-directed serializer — the
      // dyn is JSON-representable by construction (non-JSON values fenced
      // at their conversion INTO the slot). Two edges, both documented:
      // a root the stringify drops (runtime undefined) produces the TEXT
      // "undefined" where Node produces the undefined VALUE (tsc's own lib
      // types the return `string`, so no static consumer can tell), and a
      // runtime handle inside the tree throws (Node would walk its own
      // enumerable props, which the handle does not model).
      // An ADOPTED class instance in a record-typed slot. lowerVarDecl
      // keeps the INSTANCE type for a const whose declared type maps to a
      // record ("the interface is erasure over a nominal value"), so
      // JSON.stringify arrived with an `object` and no shape to walk --
      // while the SAME value passed to a record-typed parameter projects
      // at the boundary and stringifies fine. Project it here too, with
      // the width lift's own helper: stringify READS, so the copy is
      // unobservable, and the fields it walks are exactly the ones the
      // checker's record names. Gated on the projection plan existing, so
      // it can only turn a fence into an answer -- an instance whose class
      // cannot serve the shape still fences below, unchanged.
      if (value.type.kind === "object") {
        const want = L.mapTypeOf(L.typeOf(argNode));
        if (want?.kind === "record" && L.objToRecordPlan(value.type.className, want.shapeId) !== null) {
          const helper = L.objRecordWidthHelper(value.type.className, want.shapeId, loc);
          if (helper !== null) value = { kind: "call", callee: helper, args: [value], type: want, loc };
        }
      }
      // An any[] (dyn elements, possibly nested in arrays): the value crosses
      // as a dyn tree and the dyn serializer walks it, exactly Node's walk.
      const dynElemChain = (t: IrType): boolean => t.kind === "array" && (t.elem.kind === "dyn" || dynElemChain(t.elem));
      if (dynElemChain(value.type)) {
        value = { kind: "dynFrom", value, type: DYN, loc };
      }
      // A value of any other type the checked-dynamic tree can carry (a tuple of `Error | null` and `unknown`, ioredis' pipeline result) crosses as a
      // dyn tree and the dyn serializer walks it, as for an `any[]`: Node's own walk is over values, not types.
      const viaDynOk = (t: IrType, seen: Set<string>): boolean => {
        switch (t.kind) {
          case "dyn": case "f64": case "string": case "bool": case "nullT": return true;
          case "object": return isDynErrorClass(t.className);
          case "array": return viaDynOk(t.elem, seen);
          case "record": {
            const shape = L.shapes.get(t.shapeId);
            if (shape === undefined) return false;
            if (seen.has(t.shapeId)) return true;
            seen.add(t.shapeId);
            return shape.fields.every((f) => viaDynOk(f.type, seen)) && (shape.indexValue === undefined || viaDynOk(shape.indexValue, seen));
          }
          case "union": {
            // A recursive union (`V = ... | V[] | { [k: string]: V }`) re-enters itself through its own arms.
            if (seen.has(`u:${t.unionId}`)) return true;
            seen.add(`u:${t.unionId}`);
            const def = L.unions.get(t.unionId);
            return def !== undefined && def.arms.every((a) => viaDynOk(a, seen));
          }
          // The Blob arm holds its own dyn value.
          case "opaque": return isBlobArm(t);
          default: return false;
        }
      };
      // Only trees built from numbers, strings, booleans, null, arrays, tuples, records, Error instances and unknown take this path; Maps, Sets, closures and
      // class instances keep their refusal (their dyn walk is not proven to answer what Node does).
      if (!L.jsonStringifiable(value.type) && value.type.kind !== "dyn" && !L.bareUndefinedArmedUnion(value.type) && L.dynConvertible(value.type) && viaDynOk(value.type, new Set())) {
        value = { kind: "dynFrom", value, type: DYN, loc };
      }
      if (!L.jsonStringifiable(value.type) && value.type.kind !== "dyn") {
        // Bare undefined-armed unions get their own wording: Node's
        // stringify of bare undefined is not a string at all — per-type
        // serialization cannot match that exactly, so the fence is
        // deliberate, not a gap. (Undefined-armed RECORD FIELDS pass the
        // fence: the field drops from the output, exactly Node.)
        if (L.bareUndefinedArmedUnion(value.type)) {
          L.unsupported(
            "SC1090",
            argNode,
            `JSON.stringify of '${L.fmt(value.type)}' values ` +
              `(Node's stringify of bare undefined is not a string at all — ` +
              `narrow with '!== undefined' first, model absence with a null arm, ` +
              `or use an optional record field ('{ a?: string }'), which drops ` +
              `from the output like Node's)`,
          );
        }
        L.unsupported(
          "SC1090",
          argNode,
          `JSON.stringify of '${L.fmt(value.type)}' values ` +
            `(only number, string, boolean, records, arrays, unions of those, and 'unknown' stringify)`,
        );
      }
      L.noteKeyEnumeration(value, loc, "JSON.stringify");
      const node: IrExpr = { kind: "jsonStringify", value, type: STRING, loc };
      if (indent !== "") {
        // The compile-time-resolved indent rides as an extra property (the
        // node shape in ir/nodes.ts is unchanged); the backend re-indents
        // the compact serializer output with Node's gap algorithm.
        (node as { indent?: string }).indent = indent;
      }
      return node;
    }
    return null; // unknown members are tsc errors before lowering
  }

/** The compile-time indent of a `JSON.stringify(v[, replacer[, space]])`
   * call, with Node's space rules applied: a number clamps to 0–10 spaces
   * (ToInteger truncation), a string truncates to its first 10 code units,
   * and null/undefined/0/"" mean compact ("" here). Only literal
   * replacer/space spellings compile — the replacer must be `null` (or
   * `undefined`), the space a numeric/string literal or `null`/`undefined`;
   * everything else keeps the existing fence. */
  function stringifySpaceIndent(L: Lowerer, call: ts.CallExpression): string {
    const fence = (): never =>
      L.noLowering(
        "JSON.stringify with replacer/space parameters",
        call,
        "the serializer is type-directed — shape the value before stringifying",
      );
    if (call.arguments.length <= 1) return "";
    const unwrap = (e: ts.Expression): ts.Expression =>
      ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e;
    const isUndefined = (e: ts.Expression): boolean =>
      ts.isIdentifier(e) && e.text === "undefined";
    const replacer = unwrap(call.arguments[1]!);
    if (replacer.kind !== ts.SyntaxKind.NullKeyword && !isUndefined(replacer)) fence();
    if (call.arguments.length === 2) return "";
    const space = unwrap(call.arguments[2]!);
    if (space.kind === ts.SyntaxKind.NullKeyword || isUndefined(space)) return "";
    if (ts.isNumericLiteral(space)) {
      const n = Number(space.text.replace(/_/g, ""));
      return " ".repeat(Math.min(10, Math.max(0, Math.trunc(n))));
    }
    // A negative space literal (`-2`) clamps to 0 — compact, like Node.
    if (
      ts.isPrefixUnaryExpression(space) &&
      space.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(unwrap(space.operand))
    ) {
      return "";
    }
    if (ts.isStringLiteral(space) || ts.isNoSubstitutionTemplateLiteral(space)) {
      return space.text.slice(0, 10); // first 10 code units, like Node
    }
    fence();
    throw new Error("unreachable"); // fence() never returns
  }

/** The module specifier when `ident` is an import binding (named,
   * default, or namespace) from a node BUILTIN module with no scriptc
   * support — "child_process", "net", ... — or null. The coverage story's
   * use-site half: preflight fenced the import line; statements using the
   * binding poison with the same module-naming diagnostic. */
  export function fencedBuiltinImportOf(L: Lowerer, ident: ts.Identifier): string | null {
    const symbol = L.checker.getSymbolAtLocation(ident);
    const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
    if (!decl) return null;
    // The CommonJS twins: `const x = require("net")` and
    // `const { createServer } = require("net")` — the require statement
    // was fenced at preflight; uses of the bindings poison with the same
    // module name.
    {
      const varDecl = ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)
        ? decl.parent.parent
        : decl;
      if (ts.isVariableDeclaration(varDecl) && varDecl.initializer !== undefined) {
        const spec = requireSpecOf(varDecl.initializer);
        if (spec !== null) {
          const isBuiltin = spec.startsWith("node:") || builtinModules.includes(spec);
          return isBuiltin && canonicalBuiltinModule(spec) === null ? spec : null;
        }
      }
    }
    let importDecl: ts.Node;
    if (ts.isImportSpecifier(decl)) importDecl = decl.parent.parent.parent;
    else if (ts.isNamespaceImport(decl)) importDecl = decl.parent.parent;
    else if (ts.isImportClause(decl)) importDecl = decl.parent;
    else return null;
    if (!ts.isImportDeclaration(importDecl) || !ts.isStringLiteral(importDecl.moduleSpecifier)) {
      return null;
    }
    const spec = importDecl.moduleSpecifier.text;
    const isBuiltin = spec.startsWith("node:") || builtinModules.includes(spec);
    if (!isBuiltin || canonicalBuiltinModule(spec) !== null) return null;
    return spec;
  }

/** The composed crypto pattern: `randomBytes(n).toString(enc)` lowers
   * as ONE string-producing libCall — the Buffer between the two calls
   * never exists at runtime. Only literal "hex"/"base64" encodings lower
   * (the runtime implements exactly those); everything else — including a
   * bare randomBytes(n) — fences with the Buffer story. Null when this
   * isn't a toString on a crypto.randomBytes call. */
  export function lowerCryptoComposedCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    // The FUSED chain gets first refusal; only what it does not recognize
    // as a chain falls through to the materialized handle. That ordering
    // is what keeps the fast path exactly as it was.
    if (access.name.text === "digest") {
      return lowerHashDigestChain(L, call, access) ?? lowerHashHandleCall(L, call, access);
    }
    if (access.name.text === "update") {
      return lowerCipherHandleCall(L, call, access) ?? lowerHashHandleCall(L, call, access);
    }
    if (
      access.name.text === "final" || access.name.text === "setAAD" ||
      access.name.text === "getAuthTag" || access.name.text === "setAuthTag"
    ) {
      return lowerCipherHandleCall(L, call, access);
    }
    if (access.name.text !== "toString") return null;
    const recv = access.expression;
    if (!ts.isCallExpression(recv) || recv.questionDotToken) return null;
    if (!ts.isIdentifier(recv.expression)) return null;
    const bi = L.builtinImportOf(recv.expression);
    if (!bi || bi.module !== "crypto" || bi.member !== "randomBytes") return null;
    const loc = locOf(call);
    // Only the exact composed shape fuses — one size argument, one literal
    // "hex"/"base64" encoding. Anything else falls through (null): bare
    // randomBytes lowers to a real Buffer through the crypto table, and
    // the .toString rides the ordinary Buffer method lowering.
    if (recv.arguments.length !== 1) return null;
    const encNode = call.arguments[0];
    const encT = encNode ? L.typeOf(encNode) : undefined;
    if (
      call.arguments.length !== 1 ||
      !encT?.isStringLiteralType() ||
      (encT.value !== "hex" && encT.value !== "base64")
    ) {
      return null;
    }
    const size = L.lowerExprExpecting(recv.arguments[0]!, F64);
    const enc = L.lowerExprExpecting(encNode!, STRING);
    return { kind: "libCall", fn: "crypto.randomBytesToString", args: [size, enc], type: STRING, loc };
  }

/** The algorithm literals `createHash` lowers. The runtime implements
   * exactly these four (scr_lib.c): every other name keeps its fence,
   * because a hash lowered to the wrong function is silently wrong —
   * scr_alg_id/scr_hash_by_name FALL THROUGH to sha256 for anything they do
   * not recognize, so this set and those two functions must name the same
   * algorithms or the fall-through becomes a silently wrong digest. */
  const LOWERED_HASH_ALGS = new Set(["sha256", "sha512", "sha1", "md5"]);

/** The cipher names the runtime implements (scr_cipher.c). AES-256 only,
   * in the three modes zapo's Noise channel uses. */
  const LOWERED_CIPHER_ALGS = new Set(["aes-256-gcm", "aes-256-cbc", "aes-256-ctr"]);

/** The tags of a `Buffer | KeyObject` union — the shape `createCipheriv`'s
   * key parameter has. Null unless the union is EXACTLY those two arms, so
   * a wider one keeps its fence rather than being dispatched on a guess. */
  function bytesKeyobjUnionArms(L: Lowerer, unionId: string,
  ): { bytesTag: number; keyobjTag: number } | null {
    const def = L.unions.get(unionId);
    if (!def || def.arms.length !== 2) return null;
    const bytesTag = def.arms.findIndex((a) => a.kind === "bytes" && a.elem === "u8");
    const keyobjTag = def.arms.findIndex((a) => a.kind === "keyobj");
    if (bytesTag < 0 || keyobjTag < 0) return null;
    return { bytesTag, keyobjTag };
  }

/** How many update arguments took the VALUE-dispatched digest input.
 * SCRIPTC_DIGESTIN_WHY prints each with its checker spelling. */
let digestInputValueDispatches = 0;

/** The digest input of `update(data)`, when the CHECKER TYPE cannot name it.
 * `Array.isArray(chunks)` over a `Uint8Array | readonly Uint8Array[]` union
 * narrows the true branch to tsc's `arg is any[]` predicate type, so
 * `chunks[i]` reads back as `any` and maps to nothing — while the VALUE
 * lowered from the union's one array arm and is a perfectly ordinary
 * Uint8Array (maybeNarrow's isArray bridge, riding the runtime tag test
 * lowerArrayIsArrayCall emitted for the guard). Dispatch follows the
 * RUNTIME world here, the same stance the jsval and uniform-tuple element
 * reads take: the lowered expression IS what the C code holds, so its IR
 * type is the honest answer to "what does this update feed".
 *
 * Only consulted where the mapped type answered NOTHING — every site that
 * lowers today keeps the type it had, so this can turn a fence into a
 * lowering and can never re-point one. Probed (not lowered outright) so a
 * data expression with a fence of its own keeps reporting the update
 * surface rather than a deeper diagnostic; the probed node is used
 * directly, so it lowers exactly once, after the receiver. Null when the
 * value is neither a byte view nor a string — those keep the fence. */
  function valueDispatchedDigestInput(L: Lowerer, dataNode: ts.Expression): IrExpr | null {
    const probed = probeLower(L, dataNode);
    if (!probed || (probed.type.kind !== "bytes" && probed.type.kind !== "string")) return null;
    digestInputValueDispatches += 1;
    if (process.env["SCRIPTC_DIGESTIN_WHY"] !== undefined) {
      console.error(
        `[digestin] #${digestInputValueDispatches} ${locOf(dataNode).file}@${locOf(dataNode).start}` +
          ` '${dataNode.getText().slice(0, 40)}' checker='${L.checker.typeToString(L.typeOf(dataNode))}'` +
          ` -> ${L.fmt(probed.type)}`,
      );
    }
    return probed;
  }

/** A Hash/Hmac update input the checker leaves untyped (`any`/`unknown`): when
   * the LOWERED value is checked-dynamic, the bytes come out through the
   * runtime's validated exit (string -> UTF-8, typed array -> its bytes,
   * ERR_INVALID_ARG_TYPE otherwise — Node's own ladder). Null for every
   * other lowered type. */
  function dynDigestInput(L: Lowerer, dataNode: ts.Expression): IrExpr | null {
    const probed = probeLower(L, dataNode);
    if (!probed || probed.type.kind !== "dyn") return null;
    return { kind: "libCall", fn: "crypto.inputBytes", args: [probed], type: BYTES_U8, loc: locOf(dataNode) };
  }

/** The encoding argument of `update(data, enc)` as IR. A string literal folds
   * to its value (the runtime canonicalises it, case-insensitively, with an
   * unknown name meaning utf8); undefined and null mean Node's default utf8; any
   * other string-typed expression lowers and is canonicalised at run time. Null
   * for every other type, which the caller fences. */
  function digestEncodingArg(L: Lowerer, encNode: ts.Expression, loc: SrcLoc): IrExpr | null {
    // Syntax decides the fold, never the checker type: a cast can give a
    // run-time value a literal type, and the runtime must see the value.
    // Casts and parentheses around a literal carry no run-time meaning.
    let bare: ts.Expression = encNode;
    while (ts.isAsExpression(bare) || ts.isParenthesizedExpression(bare) || ts.isNonNullExpression(bare)) {
      bare = bare.expression;
    }
    if (ts.isStringLiteral(bare) || ts.isNoSubstitutionTemplateLiteral(bare)) {
      return { kind: "strLit", value: bare.text, type: STRING, loc };
    }
    if (bare.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(bare) && bare.text === "undefined")) {
      return { kind: "strLit", value: "utf8", type: STRING, loc };
    }
    if (L.mapTypeOf(L.typeOf(encNode))?.kind === "string") return L.lowerExprExpecting(encNode, STRING);
    return null;
  }

/** The IR bytes a Hash/Hmac `update(data, enc)` hashes, or null when the data
   * or the encoding has no lowering. A string takes the encoding; a view
   * (Buffer, typed array) ignores it, which Node does too. A checked-dynamic
   * value takes the dyn ladder with the encoding. */
  function encodedDigestInput(L: Lowerer, dataNode: ts.Expression, encNode: ts.Expression,
    loc: SrcLoc): IrExpr | null {
    const enc = digestEncodingArg(L, encNode, loc);
    if (enc === null) return null;
    const dataIr = L.mapTypeOf(L.typeOf(dataNode));
    if (dataIr?.kind === "bytes") {
      const data = L.lowerExpr(dataNode);
      return { kind: "libCall", fn: "crypto.updateBytesEnc", args: [data, enc], type: BYTES_U8, loc };
    }
    if (dataIr?.kind === "string") {
      const data = L.lowerExprExpecting(dataNode, STRING);
      return { kind: "libCall", fn: "crypto.updateStrEnc", args: [data, enc], type: BYTES_U8, loc };
    }
    if (dataIr === null) {
      const probed = valueDispatchedDigestInput(L, dataNode);
      if (probed) {
        const fn: IrLibFn = probed.type.kind === "bytes" ? "crypto.updateBytesEnc" : "crypto.updateStrEnc";
        return { kind: "libCall", fn, args: [probed, enc], type: BYTES_U8, loc };
      }
      const dyn = probeLower(L, dataNode);
      if (dyn && dyn.type.kind === "dyn") {
        return { kind: "libCall", fn: "crypto.inputBytesEnc", args: [dyn, enc], type: BYTES_U8, loc };
      }
    }
    return null;
  }

/** The composed hash chain — `createHash("sha256").update(data).digest("hex")`
   * — fused into ONE libCall: the Hash handle never materializes (no Hash
   * type exists in the value model), exactly the randomBytesToString
   * stance. Both import spellings reach here (the named `createHash(...)`
   * and the namespace `crypto.createHash(...)`). Once the chain is
   * recognized, the narrow forms FENCE with pointed hints instead of
   * falling to the generic member fence: sha256 is the lowered algorithm,
   * one string- or Buffer-typed update, hex digests. Null when the callee
   * isn't this chain at all (other Hash-typed code lands on the ordinary
   * Hash.<member> fences). */
  function lowerHashDigestChain(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const updateCall = access.expression;
    if (!ts.isCallExpression(updateCall) || updateCall.questionDotToken) return null;
    const updAccess = updateCall.expression;
    if (
      !ts.isPropertyAccessExpression(updAccess) ||
      updAccess.questionDotToken ||
      updAccess.name.text !== "update"
    ) {
      return null;
    }
    const chCall = updAccess.expression;
    if (!ts.isCallExpression(chCall) || chCall.questionDotToken) return null;
    const callee = chCall.expression;
    const bi = ts.isIdentifier(callee)
      ? L.builtinImportOf(callee)
      : ts.isPropertyAccessExpression(callee)
        ? L.builtinMemberOf(callee)
        : null;
    if (!bi || bi.module !== "crypto" || bi.member !== "createHash") return null;
    const loc = locOf(call);
    const algT = chCall.arguments.length === 1 ? L.typeOf(chCall.arguments[0]!) : undefined;
    if (!algT?.isStringLiteralType() || !LOWERED_HASH_ALGS.has(algT.value)) {
      L.noLowering(
        "createHash with this algorithm",
        chCall,
        'sha256, sha512, sha1 and md5 are the lowered algorithms: createHash("sha256") ' +
          "(sha1 exists for the RFC 6455 Sec-WebSocket-Accept hash, sha512 for the " +
          "Noise handshake, md5 for legacy wire formats that specify it)",
      );
    }
    if (updateCall.arguments.length < 1 || updateCall.arguments.length > 2) {
      L.noLowering(
        `Hash.update with ${updateCall.arguments.length} arguments`,
        updateCall,
        "one string or Buffer argument, or a string or Buffer with an input encoding, is the lowered update",
      );
    }
    // A BARE `.digest()` (no argument) is Node's raw-Buffer digest — the
    // encoded forms take "hex"/"base64". Both lower; only other encodings
    // fence.
    const bare = call.arguments.length === 0;
    const encT = call.arguments.length === 1 ? L.typeOf(call.arguments[0]!) : undefined;
    if (!bare && (!encT?.isStringLiteralType() || (encT.value !== "hex" && encT.value !== "base64"))) {
      L.noLowering(
        "Hash.digest with this encoding",
        call,
        'hex and base64 are the lowered digests: .digest("hex"), or a bare .digest() for the raw Buffer',
      );
    }
    // alg and enc are proven literals (fenced above), so lowering them
    // out of source position observes nothing; the data lowers between
    // them in its own source order.
    const alg = L.lowerExprExpecting(chCall.arguments[0]!, STRING);
    if (updateCall.arguments.length === 2) {
      const input = encodedDigestInput(L, updateCall.arguments[0]!, updateCall.arguments[1]!, loc);
      if (input === null) {
        L.noLowering(
          "Hash.update with this input encoding",
          updateCall.arguments[1]!,
          "the encoding is a string literal, undefined/null (utf8), or a string-typed value",
        );
      }
      if (bare) return { kind: "libCall", fn: "crypto.hashDigestBytesRaw", args: [alg, input], type: BYTES_U8, loc };
      const enc = L.lowerExprExpecting(call.arguments[0]!, STRING);
      return { kind: "libCall", fn: "crypto.hashDigestBytes", args: [alg, input, enc], type: STRING, loc };
    }
    // The data picks the runtime entry by its static type, the
    // fileURLToPath convention: strings hash their UTF-8 bytes (Node's
    // default input encoding), Buffers/typed arrays hash their bytes.
    const dataNode = updateCall.arguments[0]!;
    const dataIr = L.mapTypeOf(L.typeOf(dataNode));
    if (dataIr?.kind === "bytes") {
      const data = L.lowerExpr(dataNode);
      if (bare) return { kind: "libCall", fn: "crypto.hashDigestBytesRaw", args: [alg, data], type: BYTES_U8, loc };
      const enc = L.lowerExprExpecting(call.arguments[0]!, STRING);
      return { kind: "libCall", fn: "crypto.hashDigestBytes", args: [alg, data, enc], type: STRING, loc };
    }
    if (dataIr?.kind === "string") {
      const data = L.lowerExprExpecting(dataNode, STRING);
      if (bare) return { kind: "libCall", fn: "crypto.hashDigestStrRaw", args: [alg, data], type: BYTES_U8, loc };
      const enc = L.lowerExprExpecting(call.arguments[0]!, STRING);
      return { kind: "libCall", fn: "crypto.hashDigestStr", args: [alg, data, enc], type: STRING, loc };
    }
    // The checker named nothing: let the LOWERED value answer.
    if (dataIr === null) {
      const data = valueDispatchedDigestInput(L, dataNode);
      if (data) {
        const bytes = data.type.kind === "bytes";
        const enc = bare ? null : L.lowerExprExpecting(call.arguments[0]!, STRING);
        if (enc === null) {
          const fn: IrLibFn = bytes ? "crypto.hashDigestBytesRaw" : "crypto.hashDigestStrRaw";
          return { kind: "libCall", fn, args: [alg, data], type: BYTES_U8, loc };
        }
        const fn: IrLibFn = bytes ? "crypto.hashDigestBytes" : "crypto.hashDigestStr";
        return { kind: "libCall", fn, args: [alg, data, enc], type: STRING, loc };
      }
      const dynData = dynDigestInput(L, dataNode);
      if (dynData) {
        const enc = bare ? null : L.lowerExprExpecting(call.arguments[0]!, STRING);
        if (enc === null) return { kind: "libCall", fn: "crypto.hashDigestBytesRaw", args: [alg, dynData], type: BYTES_U8, loc };
        return { kind: "libCall", fn: "crypto.hashDigestBytes", args: [alg, dynData, enc], type: STRING, loc };
      }
    }
    L.noLowering(
      `Hash.update of '${dataIr ? L.fmt(dataIr) : L.checker.typeToString(L.typeOf(dataNode))}' values`,
      dataNode,
      "string and Buffer/Uint8Array inputs are the lowered update forms",
    );
  }

/** `update` / `final` / `setAAD` / `getAuthTag` / `setAuthTag` on a Cipher
   * or Decipher handle. The handle is local and straight-line in every
   * caller seen so far, but it is NOT fused into one call the way the hash
   * chain is: `setAAD` is CONDITIONAL at its call sites, and the fused
   * trick matches one expression, never a statement sequence with a branch
   * in it. Null when the receiver is neither handle. */
  function lowerCipherHandleCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const recvKind = L.mapTypeOf(L.typeOf(access.expression))?.kind;
    const dec = recvKind === "decipher";
    if (recvKind !== "cipher" && !dec) return null;
    const loc = locOf(call);
    const self = dec ? DECIPHER_T : CIPHER_T;
    const name = dec ? "Decipher" : "Cipher";
    const member = access.name.text;

    // The zero-argument member.
    if (member === "final" || member === "getAuthTag") {
      if (call.arguments.length !== 0) {
        L.noLowering(
          `${name}.${member} with arguments`,
          call,
          `${member}() takes none — the output-encoding forms have no lowering`,
        );
      }
      if (member === "getAuthTag" && dec) return null; // not a Decipher member
      const recv = L.lowerExpr(access.expression);
      const fn: IrLibFn = member === "final"
        ? (dec ? "decipher.final" : "cipher.final")
        : "cipher.getAuthTag";
      return { kind: "libCall", fn, args: [recv], type: BYTES_U8, loc };
    }
    if (member === "setAuthTag" && !dec) return null; // not a Cipher member

    // The one-Buffer-argument members.
    if (call.arguments.length !== 1) {
      L.noLowering(
        `${name}.${member} with ${call.arguments.length} arguments`,
        call,
        "one Buffer argument is the lowered form (the encoding overloads have no lowering)",
      );
    }
    const dataNode = call.arguments[0]!;
    const dataIr = L.mapTypeOf(L.typeOf(dataNode));
    if (dataIr?.kind !== "bytes") {
      L.noLowering(
        `${name}.${member} of '${dataIr ? L.fmt(dataIr) : L.checker.typeToString(L.typeOf(dataNode))}' values`,
        dataNode,
        "Buffer/Uint8Array input is the lowered form (a string input needs an " +
          "input encoding, which has no lowering)",
      );
    }
    const recv = L.lowerExpr(access.expression);
    const data = L.lowerExpr(dataNode);
    if (member === "update") {
      const fn: IrLibFn = dec ? "decipher.update" : "cipher.update";
      return { kind: "libCall", fn, args: [recv, data], type: BYTES_U8, loc };
    }
    if (member === "setAAD") {
      const fn: IrLibFn = dec ? "decipher.setAAD" : "cipher.setAAD";
      return { kind: "libCall", fn, args: [recv, data], type: self, loc };
    }
    return { kind: "libCall", fn: "decipher.setAuthTag", args: [recv, data], type: self, loc };
  }

/** Which digest handle a member call's receiver is, if either. The
   * checker answers directly for an ordinary Hash/Hmac-typed expression. Inside a
   * MONOMORPHIZED GENERIC BODY it does not: a parameter declared
   * `target: T` where `T extends Hash | Hmac` reads as its CONSTRAINT
   * there — the union — however the instance was actually made, which is
   * exactly zapo's `feed(target, input)`. The specialized parameter's
   * LOCAL carries the real binding, so an identifier receiver is settled
   * by its IR type. peekLocal is the read-only probe for that (resolveLocal
   * would thread captures as a side effect of a question). */
  function digestKindOf(L: Lowerer, recv: ts.Expression): "hash" | "hmac" | null {
    const mapped = L.mapTypeOf(L.typeOf(recv))?.kind;
    if (mapped === "hash" || mapped === "hmac") return mapped;
    if (!ts.isIdentifier(recv)) return null;
    const local = L.peekLocal(recv)?.type.kind;
    return local === "hash" || local === "hmac" ? local : null;
  }

/** `update` / `digest` on a MATERIALIZED Hash or Hmac handle — the shape
   * the fused chain cannot see, because the handle passes through a
   * variable, a parameter, or a return before it is digested. `update`
   * answers the SAME handle (Node returns `this`, and callers chain on
   * it), `digest` hashes whatever accumulated. Null when the receiver is
   * neither handle, so every other receiver keeps whatever lowering or
   * fence it had; null also for the other members (copy, setAAD, the
   * stream surface), which keep their fence rather than being silently
   * mislowered. */
  function lowerHashHandleCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const kind = digestKindOf(L, access.expression);
    if (kind === null) return null;
    const isHash = kind === "hash";
    const name = isHash ? "Hash" : "Hmac";
    const self: IrType = isHash ? HASH_T : HMAC_T;
    const loc = locOf(call);
    if (access.name.text === "update") {
      if (call.arguments.length < 1 || call.arguments.length > 2) {
        L.noLowering(
          `${name}.update with ${call.arguments.length} arguments`,
          call,
          "one string or Buffer argument, or a string or Buffer with an input encoding, is the lowered update",
        );
      }
      if (call.arguments.length === 2) {
        const recvE = L.lowerExpr(access.expression);
        const input = encodedDigestInput(L, call.arguments[0]!, call.arguments[1]!, loc);
        if (input === null) {
          L.noLowering(
            `${name}.update with this input encoding`,
            call.arguments[1]!,
            "the encoding is a string literal, undefined/null (utf8), or a string-typed value",
          );
        }
        const fnE: IrLibFn = isHash ? "crypto.hashUpdateBytes" : "crypto.hmacUpdateBytes";
        return { kind: "libCall", fn: fnE, args: [recvE, input], type: self, loc };
      }
      const dataNode = call.arguments[0]!;
      const dataIr = L.mapTypeOf(L.typeOf(dataNode));
      // Receiver before argument — JS evaluates it that way and the
      // argument may have effects.
      const recv = L.lowerExpr(access.expression);
      if (dataIr?.kind === "bytes") {
        const data = L.lowerExpr(dataNode);
        const fn: IrLibFn = isHash ? "crypto.hashUpdateBytes" : "crypto.hmacUpdateBytes";
        return { kind: "libCall", fn, args: [recv, data], type: self, loc };
      }
      if (dataIr?.kind === "string") {
        const data = L.lowerExprExpecting(dataNode, STRING);
        const fn: IrLibFn = isHash ? "crypto.hashUpdateStr" : "crypto.hmacUpdateStr";
        return { kind: "libCall", fn, args: [recv, data], type: self, loc };
      }
      // The checker named nothing: let the LOWERED value answer. This is
      // `feed(target, input)`'s `target.update(input[i])` inside the
      // Array.isArray guard — every mixHash of a Noise handshake.
      if (dataIr === null) {
        const data = valueDispatchedDigestInput(L, dataNode);
        if (data) {
          const bytes = data.type.kind === "bytes";
          const fn: IrLibFn = bytes
            ? (isHash ? "crypto.hashUpdateBytes" : "crypto.hmacUpdateBytes")
            : (isHash ? "crypto.hashUpdateStr" : "crypto.hmacUpdateStr");
          return { kind: "libCall", fn, args: [recv, data], type: self, loc };
        }
        const dynData = dynDigestInput(L, dataNode);
        if (dynData) {
          const fn: IrLibFn = isHash ? "crypto.hashUpdateBytes" : "crypto.hmacUpdateBytes";
          return { kind: "libCall", fn, args: [recv, dynData], type: self, loc };
        }
      }
      L.noLowering(
        `${name}.update of '${dataIr ? L.fmt(dataIr) : L.checker.typeToString(L.typeOf(dataNode))}' values`,
        dataNode,
        "string and Buffer/Uint8Array inputs are the lowered update forms",
      );
    }
    if (access.name.text !== "digest") return null;
    // A bare digest answers the raw Buffer; the encoded forms take the
    // same two literals the fused chain takes.
    const bare = call.arguments.length === 0;
    const encT = call.arguments.length === 1 ? L.typeOf(call.arguments[0]!) : undefined;
    if (!bare && (!encT?.isStringLiteralType() || (encT.value !== "hex" && encT.value !== "base64"))) {
      L.noLowering(
        `${name}.digest with this encoding`,
        call,
        'hex and base64 are the lowered digests: .digest("hex"), or a bare .digest() for the raw Buffer',
      );
    }
    const recv = L.lowerExpr(access.expression);
    if (bare) {
      const fn: IrLibFn = isHash ? "crypto.hashDigestRaw" : "crypto.hmacDigestRaw";
      return { kind: "libCall", fn, args: [recv], type: BYTES_U8, loc };
    }
    const enc = L.lowerExprExpecting(call.arguments[0]!, STRING);
    const fn: IrLibFn = isHash ? "crypto.hashDigestEnc" : "crypto.hmacDigestEnc";
    return { kind: "libCall", fn, args: [recv, enc], type: STRING, loc };
  }

/** The node:crypto introspection statics — build-time constants of the
   * compiled runtime, baked at the call site (the http2.constants stance
   * extended to calls): getFips() answers 0 (no FIPS provider can ever
   * load into a compiled binary — Node's own answer for a non-FIPS
   * build), and getCiphers()/getHashes()/getCurves() answer Node v24's
   * name lists as fresh string[] literals. The lists are INTROSPECTION
   * data (Node's contract is "names the provider recognizes"); the
   * operations behind the names keep their per-member fences — a program
   * that probes the list and then constructs a cipher fences at the
   * construction site, never here. Null for other members (the dispatch
   * keeps trying). */
/** The key types this runtime implements, as its SCR_CURVE_* numbers. RSA
   * and the NIST curves keep their fence. */
  const ASYM_CURVES: Record<string, number | undefined> = {
    "x25519": 0,
    "ed25519": 1,
    "ml-kem-512": 3,
    "ml-kem-768": 4,
    "ml-kem-1024": 5,
  };

/** The curve a generateKeyPair call names: the number for a literal, a
   * runtime lookup for a variable whose type is a union of implemented
   * names (the value is read once per half, so only a plain binding). */
  function asymCurveOf(L: Lowerer, expr: ts.CallExpression): IrExpr | null {
    const first = expr.arguments[0];
    if (!first) return null;
    const loc = locOf(first);
    if (ts.isStringLiteral(first)) {
      const curve = own(ASYM_CURVES, first.text);
      return curve === undefined ? null : { kind: "numLit", value: curve, type: F64, loc };
    }
    if (!ts.isIdentifier(first)) return null;
    const t = L.typeOf(first);
    const arms = t.isUnionType() ? ts.constituentTypes(t) : [t];
    if (!arms.every((a) => a.isStringLiteralType() && own(ASYM_CURVES, String(a.value)) !== undefined)) return null;
    const name = L.lowerExprExpecting(first, STRING);
    return name.type.kind === "string" ? { kind: "libCall", fn: "key.curveNamed", args: [name], type: F64, loc } : null;
  }

/** `crypto.encapsulate(key)` -> `{ sharedKey, ciphertext }`: the two halves of
   * one encapsulation, shared key first (scr_key_encap keeps the ciphertext
   * for the second read). A lifted function, so the key is evaluated once. */
  function encapsulateCall(L: Lowerer, key: IrExpr, shapeId: string, loc: SrcLoc): IrExpr {
    const name = `%crypto.encapsulate.${shapeId}`;
    const type: IrType = { kind: "record", shapeId };
    if (!L.liftedFns.some((f) => f.name === name)) {
      const half = (ciphertext: boolean): IrExpr => ({
        kind: "libCall",
        fn: "key.encap",
        args: [
          { kind: "varRef", localId: "key.0", type: KEYOBJ, loc },
          { kind: "boolLit", value: ciphertext, type: BOOL, loc },
        ],
        type: BYTES_U8,
        loc,
      });
      L.liftedFns.push({
        name,
        params: [{ localId: "key.0", name: "key", type: KEYOBJ }],
        returnType: type,
        locals: [{ id: "key.0", name: "key", type: KEYOBJ, mutable: false }],
        body: [{
          kind: "return",
          value: {
            kind: "recordLit",
            fields: [{ name: "sharedKey", value: half(false) }, { name: "ciphertext", value: half(true) }],
            type,
            loc,
          },
          loc,
        }],
        loc,
      });
    }
    return { kind: "call", callee: name, args: [key], type, loc };
  }

  export function lowerCryptoModuleCall(L: Lowerer, expr: ts.CallExpression,
    bi: { module: string; member: string },
    loc: SrcLoc,): IrExpr | null {
    if (bi.module !== "crypto") return null;
    // `randomFill(buf, cb)` / `(buf, offset, cb)` / `(buf, offset, size, cb)`
    // — randomBytes's draw over a buffer the caller owns, with the answer
    // arriving through a callback instead of a return value.
    //
    // The fill is trivial; the CALLBACK is the whole feature. Node invokes
    // it asynchronously, and every deferral queue in this runtime holds one
    // ZERO-argument closure per entry — so the call is built HERE, as a
    // thunk that captures the callback and the arguments Node passes it
    // (`(null, buf)`), and the queue carries the thunk. The argument's
    // ownership is then the capture box's: released with the closure
    // exactly once, whether the deferral fires or the loop's teardown drops
    // it at exit. Nothing in the queue, the call convention or the teardown
    // had to learn about arguments — which is also why WHICH queue serves
    // it is a free choice the runtime makes (scr_random_fill.c measures the
    // three candidates against Node and takes the check phase).
    if (bi.member === "randomFillSync") {
      const n = expr.arguments.length;
      if (n < 1 || n > 3 || expr.arguments.some(ts.isSpreadElement)) {
        L.noLowering(
          `randomFillSync with ${n} arguments`,
          expr,
          "the supported forms are randomFillSync(buf), randomFillSync(buf, offset) and randomFillSync(buf, offset, size)",
        );
      }
      const bufNode = expr.arguments[0]!;
      const bufT = L.mapTypeOf(L.typeOf(bufNode));
      // An untyped target (`let pool;` filled with a Buffer later): the runtime fills the value's own storage.
      // The value decides, not the checker: a module-level `let pool;` reads `undefined` outside its assigning function.
      if (bufT?.kind !== "bytes" && L.lowerExpr(bufNode).type.kind === "dyn") {
        const at = (k: number): IrExpr =>
          n > k ? L.lowerExprExpecting(expr.arguments[k]!, F64) : { kind: "numLit", value: 0, type: F64, loc };
        const target = L.lowerExprExpecting(bufNode, DYN);
        return {
          kind: "libCall",
          fn: "crypto.randomFillSyncDyn",
          args: [target, at(1), at(2), { kind: "boolLit", value: n === 3, type: BOOL, loc }],
          type: DYN,
          loc,
        };
      }
      if (bufT?.kind !== "bytes" || bufT.elem !== "u8") {
        L.noLowering(
          `randomFillSync into a '${bufT ? L.fmt(bufT) : L.checker.typeToString(L.typeOf(bufNode))}' target`,
          bufNode,
          "the lowered target is a Uint8Array or Buffer — a wider view's element size would change Node's offset and size arithmetic",
        );
      }
      const buf = L.lowerExpr(bufNode);
      const offset = n >= 2 ? L.lowerExprExpecting(expr.arguments[1]!, F64) : ({ kind: "numLit", value: 0, type: F64, loc } as IrExpr);
      const size = n === 3 ? L.lowerExprExpecting(expr.arguments[2]!, F64) : ({ kind: "numLit", value: 0, type: F64, loc } as IrExpr);
      return {
        kind: "libCall",
        fn: "crypto.randomFillSync",
        args: [buf, offset, size, { kind: "boolLit", value: n === 3, type: BOOL, loc }],
        type: buf.type,
        loc,
      };
    }
    if (bi.member === "randomFill") {
      const n = expr.arguments.length;
      if (n < 2 || n > 4 || expr.arguments.some(ts.isSpreadElement)) {
        L.noLowering(
          `randomFill with ${n} arguments`,
          expr,
          "the supported forms are randomFill(buf, cb), randomFill(buf, offset, cb) and randomFill(buf, offset, size, cb)",
        );
      }
      const bufNode = expr.arguments[0]!;
      const bufT = L.mapTypeOf(L.typeOf(bufNode));
      if (bufT?.kind !== "bytes" || bufT.elem !== "u8") {
        L.noLowering(
          `randomFill into a '${bufT ? L.fmt(bufT) : L.checker.typeToString(L.typeOf(bufNode))}' target`,
          bufNode,
          "the lowered target is a Uint8Array or Buffer — a wider view's element size would change Node's offset and size arithmetic",
        );
      }
      const cbNode = expr.arguments[n - 1]!;
      const cb = L.lowerExpr(cbNode);
      const buf = L.lowerExpr(bufNode);
      const offset = n >= 3 ? L.lowerExprExpecting(expr.arguments[1]!, F64) : ({ kind: "numLit", value: 0, type: F64, loc } as IrExpr);
      const sizeGiven = n === 4;
      const size = sizeGiven
        ? L.lowerExprExpecting(expr.arguments[2]!, F64)
        : ({ kind: "numLit", value: 0, type: F64, loc } as IrExpr);
      // Node calls back with `(null, buf)` — the SAME buffer object, never
      // a copy. A callback that declares the second parameter therefore
      // needs the target twice (once as the fill's subject, once as the
      // argument), and re-reading it is only free when the expression is
      // an identifier; anything else keeps a pointed fence rather than
      // evaluating the caller's expression twice.
      const wantsBuf = cb.type.kind === "func" && cb.type.params.length >= 2;
      if (wantsBuf && !ts.isIdentifier(bufNode)) {
        L.noLowering(
          "randomFill with a two-parameter callback over this target expression",
          bufNode,
          "Node passes the SAME buffer to the callback — bind the target to a name first, or drop the callback's second parameter",
        );
      }
      const cbArgs: IrExpr[] = [{ kind: "unitLit", unit: "null", type: NULL_T, loc }];
      if (wantsBuf) cbArgs.push(L.lowerExpr(bufNode));
      const done = deferredCallThunk(L, cb, cbArgs, loc);
      if (done === null) {
        L.noLowering(
          `randomFill with a '${L.fmt(cb.type)}' callback`,
          cbNode,
          "the callback's parameters must accept Node's (error, buffer) arguments — error is always null here (the draw cannot fail)",
        );
      }
      return {
        kind: "libCall",
        fn: "crypto.randomFillDeferred",
        args: [buf, offset, size, { kind: "boolLit", value: sizeGiven, type: BOOL, loc }, done],
        type: VOID,
        loc,
      };
    }
    // `createHash(alg)` STANDING ALONE — the handle the fused chain never
    // needs. Reached only when the chain did not claim the call (the
    // handle is bound, passed, or updated more than once), so the fast
    // path is untouched. The algorithm still has to be a literal this
    // runtime implements: the name is baked into the handle at
    // construction, and a hash lowered to the wrong function is silently
    // wrong.
    if (bi.member === "createHash") {
      const algNode = expr.arguments.length === 1 ? expr.arguments[0] : undefined;
      const algT = algNode ? L.typeOf(algNode) : undefined;
      if (!algT?.isStringLiteralType() || !LOWERED_HASH_ALGS.has(algT.value)) {
        L.noLowering(
          "createHash with this algorithm",
          expr,
          'sha256, sha512, sha1 and md5 are the lowered algorithms: createHash("sha256") ' +
            "(sha1 exists for the RFC 6455 Sec-WebSocket-Accept hash, sha512 for the " +
            "Noise handshake, md5 for legacy wire formats that specify it)",
        );
      }
      const alg = L.lowerExprExpecting(algNode!, STRING);
      return { kind: "libCall", fn: "crypto.createHash", args: [alg], type: HASH_T, loc };
    }
    // `createCipheriv(alg, key, iv)` / `createDecipheriv(...)`. The
    // algorithm must be one of the three AES-256 modes the runtime
    // implements, as a literal: it decides the mode at construction and a
    // cipher lowered to the wrong mode is silently wrong.
    if (bi.member === "createCipheriv" || bi.member === "createDecipheriv") {
      const dec = bi.member === "createDecipheriv";
      const algNode = expr.arguments.length === 3 ? expr.arguments[0] : undefined;
      const algT = algNode ? L.typeOf(algNode) : undefined;
      if (!algT?.isStringLiteralType() || !LOWERED_CIPHER_ALGS.has(algT.value)) {
        L.noLowering(
          `${bi.member} with this algorithm`,
          expr,
          "aes-256-gcm, aes-256-cbc and aes-256-ctr are the lowered ciphers " +
            "(the options argument has no lowering either)",
        );
      }
      const keyNode = expr.arguments[1]!;
      const ivNode = expr.arguments[2]!;
      const alg = L.lowerExprExpecting(algNode!, STRING);
      const keyIr = L.mapTypeOf(L.typeOf(keyNode));
      const loc2 = locOf(expr);
      const self = dec ? DECIPHER_T : CIPHER_T;
      if (keyIr?.kind === "bytes") {
        const key = L.lowerExpr(keyNode);
        const iv = L.lowerExpr(ivNode);
        const fn: IrLibFn = dec ? "decipher.newBytes" : "cipher.newBytes";
        return { kind: "libCall", fn, args: [alg, key, iv], type: self, loc: loc2 };
      }
      if (keyIr?.kind === "keyobj") {
        const key = L.lowerExpr(keyNode);
        const iv = L.lowerExpr(ivNode);
        const fn: IrLibFn = dec ? "decipher.newKey" : "cipher.newKey";
        return { kind: "libCall", fn, args: [alg, key, iv], type: self, loc: loc2 };
      }
      // `BinaryLike | KeyObject` — the shape zapo's `AesKey` alias has, and
      // the one @types/node declares. Both arms are lowerable, just by
      // DIFFERENT runtime entry points, so the choice is made at runtime on
      // the union's own tag. The key expression is read twice (once by the
      // test, once by the chosen arm), so this is only taken when reading it
      // twice is free and cannot repeat a side effect: a plain identifier.
      const armed = keyIr?.kind === "union" ? bytesKeyobjUnionArms(L, keyIr.unionId) : null;
      if (armed !== null && ts.isIdentifier(keyNode)) {
        const iv = L.lowerExpr(ivNode);
        const mkArm = (tag: number, armT: IrType, fn: IrLibFn): IrExpr => ({
          kind: "libCall",
          fn,
          args: [
            alg,
            { kind: "unionNarrow", unionId: (keyIr as { unionId: string }).unionId, tag, value: L.lowerExpr(keyNode), type: armT, loc: loc2 },
            iv,
          ],
          type: self,
          loc: loc2,
        });
        return {
          kind: "ternary",
          cond: {
            kind: "unionIsTag",
            unionId: (keyIr as { unionId: string }).unionId,
            tag: armed.keyobjTag,
            negated: false,
            value: L.lowerExpr(keyNode),
            type: BOOL,
            loc: loc2,
          },
          then: mkArm(armed.keyobjTag, KEYOBJ, dec ? "decipher.newKey" : "cipher.newKey"),
          else_: mkArm(armed.bytesTag, BYTES_U8, dec ? "decipher.newBytes" : "cipher.newBytes"),
          type: self,
          loc: loc2,
        };
      }
      L.noLowering(
        `${bi.member} keyed by '${keyIr ? L.fmt(keyIr) : L.checker.typeToString(L.typeOf(keyNode))}' values`,
        keyNode,
        "a Buffer/Uint8Array key, a secret KeyObject, or a plain variable holding " +
          "either (the two-armed union is chosen at runtime) are the lowered forms",
      );
    }
    // `createSecretKey(key)` — the SYMMETRIC KeyObject. Node also takes an
    // encoding for a string key; only the default (utf8) is lowered,
    // because ScrStr storage IS utf8 and any other encoding would need a
    // decode this call has no business doing.
    if (bi.member === "createSecretKey" && expr.arguments.length === 1) {
      const keyNode = expr.arguments[0]!;
      const keyIr = L.mapTypeOf(L.typeOf(keyNode));
      if (keyIr?.kind === "bytes") {
        const key = L.lowerExpr(keyNode);
        return { kind: "libCall", fn: "key.secretBytes", args: [key], type: KEYOBJ, loc };
      }
      if (keyIr?.kind === "string") {
        const key = L.lowerExprExpecting(keyNode, STRING);
        return { kind: "libCall", fn: "key.secretStr", args: [key], type: KEYOBJ, loc };
      }
      L.noLowering(
        `createSecretKey over '${keyIr ? L.fmt(keyIr) : L.checker.typeToString(L.typeOf(keyNode))}' values`,
        keyNode,
        "string and Buffer/Uint8Array key material are the lowered forms",
      );
    }
    // `createHmac(alg, key)` — Hash's twin. Same algorithm gate; the key
    // is a Buffer, a string, or a secret KeyObject (Node's BinaryLike |
    // KeyObject). An ASYMMETRIC KeyObject reaches the same call — nothing
    // in the type distinguishes them — and the runtime refuses it there,
    // which is what Node does too.
    if (bi.member === "createHmac") {
      const algNode = expr.arguments.length === 2 ? expr.arguments[0] : undefined;
      const algT = algNode ? L.typeOf(algNode) : undefined;
      if (!algT?.isStringLiteralType() || !LOWERED_HASH_ALGS.has(algT.value)) {
        L.noLowering(
          "createHmac with this algorithm",
          expr,
          'sha256, sha512, sha1 and md5 are the lowered algorithms: createHmac("sha256", key)',
        );
      }
      const keyNode = expr.arguments[1]!;
      const keyIr = L.mapTypeOf(L.typeOf(keyNode));
      const alg = L.lowerExprExpecting(algNode!, STRING);
      if (keyIr?.kind === "bytes") {
        const key = L.lowerExpr(keyNode);
        return { kind: "libCall", fn: "crypto.createHmacBytes", args: [alg, key], type: HMAC_T, loc };
      }
      if (keyIr?.kind === "string") {
        const key = L.lowerExprExpecting(keyNode, STRING);
        return { kind: "libCall", fn: "crypto.createHmacStr", args: [alg, key], type: HMAC_T, loc };
      }
      if (keyIr?.kind === "keyobj") {
        const key = L.lowerExpr(keyNode);
        return { kind: "libCall", fn: "crypto.createHmacKey", args: [alg, key], type: HMAC_T, loc };
      }
      L.noLowering(
        `createHmac keyed by '${keyIr ? L.fmt(keyIr) : L.checker.typeToString(L.typeOf(keyNode))}' values`,
        keyNode,
        "string and Buffer/Uint8Array keys are the lowered forms (a KeyObject key needs the " +
          "secret-key surface, which has no lowering)",
      );
    }
    // `publicEncrypt({ key, oaepHash?, oaepLabel?, padding? }, data)` —
    // every padding (OAEP, PKCS#1 v1.5, NO_PADDING) and every oaepHash
    // literal, with an optional oaepLabel. The key, the data and the label
    // are checked-dynamic values, so the runtime owns Node's ladder for
    // them (scr_rsa_pubenc.c). A KeyObject key, a non-literal padding or
    // oaepHash, and a non-object first argument fall through to the general
    // fence (surfaces.ts's crypto.publicEncrypt entry).
    if (bi.member === "publicEncrypt") {
      if (expr.arguments.length !== 2 || expr.arguments.some(ts.isSpreadElement)) return null;
      const shape = rsaPublicEncryptOptions(L, expr.arguments[0]!);
      if (shape === null) return null;
      const data = L.lowerExprExpecting(expr.arguments[1]!, DYN);
      const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
      const args: IrExpr[] = [shape.key, data, num(shape.padding), num(shape.hash)];
      if (shape.label !== null) args.push(shape.label);
      return {
        kind: "libCall",
        fn: shape.label === null ? "rsa.publicEncrypt" : "rsa.publicEncryptLabel",
        args,
        type: BYTES_U8,
        loc,
      };
    }
    // `timingSafeEqual(a, b)` — the constant-time compare. Both
    // arguments must be typed-array/Buffer values; @types/node declares
    // them as the wide NodeJS.ArrayBufferView, so the check is on the
    // MAPPED type and any element width is admitted (Node's contract is
    // byte length, and the runtime folds the widths). An ArrayBuffer
    // argument keeps its fence: it has no representation here.
    //
    // Nothing about the length is decided at this level. The
    // length-mismatch RangeError is a SPECIFIED behaviour of the call,
    // so it belongs where the lengths are — lowering it into a
    // compile-time refusal, or into a `false`, would turn a contract
    // into a wrong answer.
    if (bi.member === "timingSafeEqual") {
      if (expr.arguments.length !== 2 || expr.arguments.some(ts.isSpreadElement)) {
        L.noLowering(
          `timingSafeEqual with ${expr.arguments.length} arguments`,
          expr,
          "pass exactly two Buffer/typed-array values",
        );
      }
      const [aNode, bNode] = [expr.arguments[0]!, expr.arguments[1]!];
      const aT = L.mapTypeOf(L.typeOf(aNode));
      const bT = L.mapTypeOf(L.typeOf(bNode));
      if (aT?.kind !== "bytes" || bT?.kind !== "bytes") {
        const bad = aT?.kind !== "bytes" ? aNode : bNode;
        const badT = aT?.kind !== "bytes" ? aT : bT;
        L.noLowering(
          `timingSafeEqual over '${badT ? L.fmt(badT) : L.checker.typeToString(L.typeOf(bad))}' values`,
          bad,
          "Buffer/Uint8Array (and the other typed-array widths) are the lowered forms",
        );
      }
      return {
        kind: "libCall",
        fn: "crypto.timingSafeEqual",
        args: [L.lowerExpr(aNode), L.lowerExpr(bNode)],
        type: BOOL,
        loc,
      };
    }
    // `pbkdf2Sync(password, salt, iterations, keylen, digest)` — the
    // SHA-256 derivation. The digest name must be a literal and must
    // spell sha256: deriving with a different PRF silently produces a
    // different key, so anything else fences rather than lowering to the
    // wrong function. The callback form (pbkdf2) rides util.promisify.
    // createPrivateKey / createPublicKey over the DER option object. Only
    // the raw-DER form is lowered: PEM would need a base64+header reader,
    // and every caller that reaches here builds the DER itself.
    if (bi.member === "createPrivateKey" || bi.member === "createPublicKey") {
      const isPriv = bi.member === "createPrivateKey";
      const optNode = expr.arguments[0];
      if (expr.arguments.length !== 1 || !optNode || !ts.isObjectLiteralExpression(optNode)) {
        return null;
      }
      let keyNode: ts.Expression | undefined;
      let format: string | undefined;
      let type: string | undefined;
      for (const prop of optNode.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) return null;
        const n = prop.name.text;
        if (n === "key") keyNode = prop.initializer;
        else if (n === "format" && ts.isStringLiteral(prop.initializer)) format = prop.initializer.text;
        else if (n === "type" && ts.isStringLiteral(prop.initializer)) type = prop.initializer.text;
        else return null;
      }
      if (!keyNode || format !== "der") return null;
      if (type !== (isPriv ? "pkcs8" : "spki")) return null;
      const der = L.lowerExprExpecting(keyNode, { kind: "bytes", elem: "u8" });
      if (der.type.kind !== "bytes") return null;
      return {
        kind: "libCall",
        fn: isPriv ? "key.fromPkcs8" : "key.fromSpki",
        args: [der],
        type: KEYOBJ,
        loc,
      };
    }
    // generateKeyPairSync(curve) — the { publicKey, privateKey } pair. Both
    // halves come off ONE draw: key.gen with want_private true generates and
    // caches, false reads the public side of that same pair back.
    if (bi.member === "generateKeyPairSync") {
      const curve = asymCurveOf(L, expr);
      if (curve === null) return null;
      const priv: IrExpr = {
        kind: "libCall",
        fn: "key.gen",
        args: [
          curve,
          { kind: "boolLit", value: true, type: BOOL, loc },
        ],
        type: KEYOBJ,
        loc,
      };
      const pub: IrExpr = {
        kind: "libCall",
        fn: "key.gen",
        args: [
          curve,
          { kind: "boolLit", value: false, type: BOOL, loc },
        ],
        type: KEYOBJ,
        loc,
      };
      const shapeId = L.shapes.intern([
        { name: "privateKey", type: KEYOBJ },
        { name: "publicKey", type: KEYOBJ },
      ]);
      return {
        kind: "recordLit",
        fields: [
          { name: "privateKey", value: priv },
          { name: "publicKey", value: pub },
        ],
        type: { kind: "record", shapeId },
        loc,
      };
    }
    // sign(null, message, key) / verify(null, message, key, signature) — the
    // Ed25519 forms. The algorithm argument must be the literal `null`:
    // Ed25519 prescribes its own hash (SHA-512), and Node itself rejects a
    // named digest for these keys.
    if (bi.member === "sign" || bi.member === "verify") {
      const isSign = bi.member === "sign";
      const want = isSign ? 3 : 4;
      if (expr.arguments.length !== want) return null;
      const algo = expr.arguments[0]!;
      if (algo.kind !== ts.SyntaxKind.NullKeyword) return null;
      const bytesT: IrType = { kind: "bytes", elem: "u8" };
      const msg = L.lowerExprExpecting(expr.arguments[1]!, bytesT);
      const key = L.lowerExpr(expr.arguments[2]!);
      if (msg.type.kind !== "bytes" || key.type.kind !== "keyobj") return null;
      if (isSign) {
        return { kind: "libCall", fn: "key.sign", args: [msg, key], type: bytesT, loc };
      }
      const sig = L.lowerExprExpecting(expr.arguments[3]!, bytesT);
      if (sig.type.kind !== "bytes") return null;
      return { kind: "libCall", fn: "key.verify", args: [msg, key, sig], type: BOOL, loc };
    }
    // encapsulate(key) / decapsulate(key, ciphertext) — the KEM pair. The
    // callback forms keep their fence.
    if (bi.member === "encapsulate") {
      if (expr.arguments.length !== 1) return null;
      const key = L.lowerExpr(expr.arguments[0]!);
      if (key.type.kind !== "keyobj") return null;
      const mapped = L.mapTypeOf(L.typeOf(expr));
      if (mapped?.kind !== "record") return null;
      const fields = L.shapes.get(mapped.shapeId)?.fields;
      const bytesField = (n: string): boolean => fields?.some((f) => f.name === n && f.type.kind === "bytes") === true;
      if (fields?.length !== 2 || !bytesField("sharedKey") || !bytesField("ciphertext")) return null;
      return encapsulateCall(L, key, mapped.shapeId, loc);
    }
    if (bi.member === "decapsulate") {
      if (expr.arguments.length !== 2) return null;
      const key = L.lowerExpr(expr.arguments[0]!);
      if (key.type.kind !== "keyobj") return null;
      const ct = L.lowerExprExpecting(expr.arguments[1]!, BYTES_U8);
      if (ct.type.kind !== "bytes") return null;
      return { kind: "libCall", fn: "key.decap", args: [key, ct], type: BYTES_U8, loc };
    }
    // diffieHellman({ privateKey, publicKey }) — the X25519 agreement.
    if (bi.member === "diffieHellman") {
      const optNode = expr.arguments[0];
      if (expr.arguments.length !== 1 || !optNode) return null;
      // The options as a BOUND record rather than a literal at the call:
      // `const opts = { privateKey, publicKey }; diffieHellman(opts)`, which
      // is what a caller writes when the same options also feed a
      // promisified path. The two keys read off the record; a bare
      // identifier read is pure, so reading it twice is unobservable (the
      // repeatability rule the compound-assignment and spread paths use).
      if (!ts.isObjectLiteralExpression(optNode)) {
        if (!ts.isIdentifier(optNode)) return null;
        const rec = L.lowerExpr(optNode);
        if (rec.type.kind !== "record") return null;
        const shapeId = rec.type.shapeId;
        const shape = L.shapes.get(shapeId);
        const privF = shape?.fields.find((f) => f.name === "privateKey");
        const pubF = shape?.fields.find((f) => f.name === "publicKey");
        if (!shape || shape.fields.length !== 2 || !privF || !pubF) return null;
        if (privF.type.kind !== "keyobj" || pubF.type.kind !== "keyobj") return null;
        const readF = (name: string, t: IrType): IrExpr => ({
          kind: "recordGet", obj: L.lowerExpr(optNode), shapeId, field: name, type: t, loc,
        });
        return {
          kind: "libCall",
          fn: "key.dh",
          args: [readF("privateKey", privF.type), readF("publicKey", pubF.type)],
          type: { kind: "bytes", elem: "u8" },
          loc,
        };
      }
      let privNode: ts.Expression | undefined;
      let pubNode: ts.Expression | undefined;
      for (const prop of optNode.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) return null;
        if (prop.name.text === "privateKey") privNode = prop.initializer;
        else if (prop.name.text === "publicKey") pubNode = prop.initializer;
        else return null;
      }
      if (!privNode || !pubNode) return null;
      const priv = L.lowerExpr(privNode);
      const pub = L.lowerExpr(pubNode);
      if (priv.type.kind !== "keyobj" || pub.type.kind !== "keyobj") return null;
      return {
        kind: "libCall",
        fn: "key.dh",
        args: [priv, pub],
        type: { kind: "bytes", elem: "u8" },
        loc,
      };
    }
    if (bi.member === "pbkdf2Sync") {
      if (expr.arguments.length !== 5 || expr.arguments.some(ts.isSpreadElement)) {
        L.noLowering(
          `crypto.pbkdf2Sync with ${expr.arguments.length} arguments`,
          expr,
          "the supported form is pbkdf2Sync(password, salt, iterations, keylen, 'sha256')",
        );
      }
      const digestT = L.typeOf(expr.arguments[4]!);
      if (!digestT.isStringLiteralType() || digestT.value !== "sha256") {
        L.noLowering(
          "crypto.pbkdf2Sync with this digest",
          expr.arguments[4]!,
          "sha256 is the derived PRF — pass it as a literal (another digest would derive a different key)",
        );
      }
      return {
        kind: "libCall",
        fn: "crypto.pbkdf2Sha256",
        args: [
          L.lowerExprExpecting(expr.arguments[0]!, BYTES_U8),
          L.lowerExprExpecting(expr.arguments[1]!, BYTES_U8),
          L.lowerExprExpecting(expr.arguments[2]!, F64),
          L.lowerExprExpecting(expr.arguments[3]!, F64),
        ],
        type: BYTES_U8,
        loc,
      };
    }
    // hkdfSync(digest, ikm, salt, info, keylen) -> ArrayBuffer. The return
    // type is the OPAQUE bytes flavor, which is exactly what @types/node
    // declares and what types.ts has always mapped ArrayBuffer to; its one
    // consumer is the view `new Uint8Array(buf)` takes over it. sha256 only,
    // the pbkdf2 stance beside this: another digest would derive a different
    // key, and the one-shot HMAC's 64-byte block is right for exactly the
    // digests the runtime's digest dispatcher names. KeyObject inputs fence
    // through the BYTES_U8 expectation, like every other crypto surface.
    if (bi.member === "hkdfSync") {
      if (expr.arguments.length !== 5 || expr.arguments.some(ts.isSpreadElement)) {
        L.noLowering(
          `crypto.hkdfSync with ${expr.arguments.length} arguments`,
          expr,
          "the supported form is hkdfSync('sha256', ikm, salt, info, keylen)",
        );
      }
      const digestT = L.typeOf(expr.arguments[0]!);
      if (!digestT.isStringLiteralType() || digestT.value !== "sha256") {
        L.noLowering(
          "crypto.hkdfSync with this digest",
          expr.arguments[0]!,
          "sha256 is the derived PRF — pass it as a literal (another digest would derive different bytes)",
        );
      }
      hkdfSyncCalls++;
      if (process.env["SCRIPTC_HKDF_WHY"] !== undefined) {
        console.error(
          `[hkdfwhy] #${hkdfSyncCalls} ${expr.getSourceFile().fileName}:` +
            `${expr.getSourceFile().getLineAndCharacterOfPosition(expr.getStart()).line + 1}`,
        );
      }
      return {
        kind: "libCall",
        fn: "crypto.hkdfSha256",
        args: [
          L.lowerExprExpecting(expr.arguments[1]!, BYTES_U8),
          L.lowerExprExpecting(expr.arguments[2]!, BYTES_U8),
          L.lowerExprExpecting(expr.arguments[3]!, BYTES_U8),
          L.lowerExprExpecting(expr.arguments[4]!, F64),
        ],
        type: { kind: "bytes", elem: "buf" },
        loc,
      };
    }
    const LISTS: Record<string, readonly string[] | undefined> = {
      getCiphers: CRYPTO_CIPHERS,
      getHashes: CRYPTO_HASHES,
      getCurves: CRYPTO_CURVES,
    };
    const list = own(LISTS, bi.member);
    if (bi.member !== "getFips" && list === undefined) return null;
    if (expr.arguments.length !== 0) {
      L.noLowering(`crypto.${bi.member} with ${expr.arguments.length} arguments`, expr);
    }
    if (bi.member === "getFips") {
      return { kind: "numLit", value: 0, type: F64, loc };
    }
    return {
      kind: "arrayLit",
      elems: list!.map((s): IrExpr => ({ kind: "strLit", value: s, type: STRING, loc })),
      type: arrayOf(STRING),
      loc,
    };
  }

/** Method calls on URL-typed receivers: `u.toString()` is Node's href
   * serialization (the href getter's libCall). Everything else the lib
   * declares fences member-qualified. Null for non-URL receivers. */
  export function lowerUrlMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "url") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    if ((name === "toString" || name === "toJSON") && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "url.href", args: [receiver], type: STRING, loc: locOf(call) };
    }
    L.noLowering(
      `URL.${name}`,
      call,
      "protocol, pathname, href, and toString() are the supported URL members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

  /** Members read off a Date VALUE -- the handle lower-classes.ts now
   * constructs. Every member served here is a PURE FUNCTION of the time
   * value: getTime/valueOf ARE the value, toISOString is the shipping
   * scr_date_to_iso, and the seven getUTC* reads are the civil walk that
   * same string already performs. None of them can depend on the host.
   *
   * The seven LOCAL getters (getFullYear .. getMilliseconds) are
   * deliberately NOT here: their answers need the run host's zone HISTORY,
   * and lower-classes.ts's constructor note carries the measurement.
   *
   * Returning null rather than fencing for an unhandled member is also
   * deliberate -- it leaves the existing stdlibMemberFence diagnostic
   * exactly as it was, so this change moves only the members it serves. */
  const DATE_UTC_GETTERS: Readonly<Record<string, IrLibFn>> = {
    getUTCFullYear: "date.getUTCFullYear",
    getUTCMonth: "date.getUTCMonth",
    getUTCDate: "date.getUTCDate",
    getUTCHours: "date.getUTCHours",
    getUTCMinutes: "date.getUTCMinutes",
    getUTCSeconds: "date.getUTCSeconds",
    getUTCMilliseconds: "date.getUTCMilliseconds",
    getUTCDay: "date.getUTCDay",
  };

  /** The LOCAL getters: the matching UTC read applied to LocalTime(t). */
  const DATE_LOCAL_GETTERS: Readonly<Record<string, IrLibFn>> = {
    getFullYear: "date.getUTCFullYear",
    getMonth: "date.getUTCMonth",
    getDate: "date.getUTCDate",
    getHours: "date.getUTCHours",
    getMinutes: "date.getUTCMinutes",
    getSeconds: "date.getUTCSeconds",
    getMilliseconds: "date.getUTCMilliseconds",
    getDay: "date.getUTCDay",
  };

  /** Setter name -> [opcode (scr_date.c's SCR_DSET_*), max arguments]. */
  const DATE_SETTERS: Readonly<Record<string, readonly [number, number]>> = {
    setMilliseconds: [0, 1], setSeconds: [1, 2], setMinutes: [2, 3], setHours: [3, 4],
    setDate: [4, 1], setMonth: [5, 2], setFullYear: [6, 3],
    setUTCMilliseconds: [7, 1], setUTCSeconds: [8, 2], setUTCMinutes: [9, 3], setUTCHours: [10, 4],
    setUTCDate: [11, 1], setUTCMonth: [12, 2], setUTCFullYear: [13, 3],
    setTime: [14, 1], setYear: [15, 1],
  };

  /** Formatter name -> kind (scr_date_fmt.c; 0 is the existing date.toString). */
  const DATE_FORMATS: Readonly<Record<string, number>> = {
    toString: 0, toDateString: 1, toTimeString: 2, toUTCString: 3, toGMTString: 3,
    toLocaleString: 4, toLocaleDateString: 5, toLocaleTimeString: 6,
  };

  /** `d.toLocaleString(locales, options)` and the Date / Time twins: the locales cross as one text and the options as
   * alternating names and tagged values (lower-numfmt.ts), for every locale, calendar and numbering system. */
  function lowerDateLocaleCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression, name: string, kind: number): IrExpr {
    const loc = locOf(call);
    const args = call.arguments;
    if (args.length > 2 || args.some(ts.isSpreadElement)) {
      L.noLowering(`Date.${name} with ${args.length} arguments`, call);
    }
    const ms: IrExpr = { kind: "libCall", fn: "date.value", args: [L.lowerExpr(access.expression)], type: F64, loc };
    return lowerDateLocaleFormat(L, ms, kind, args[0], args[1], loc, `Date.${name}`);
  }

  /** `d.toJSON()`: the ISO string, or null for an invalid Date, exactly as Node answers (tsc types it `string`;
   * the value is the union `string | null`). The union is read like any slot that may hold Node's null: printing,
   * serialising, templates, comparisons, `??`, `?.`, conditions and a declaration keep the union (a declaration
   * always does: its reads classify like a `!` binding's), a property use throws Node's TypeError naming the
   * property, and a consumer that needs a plain string extracts it with the checked narrowing. A lifted helper so
   * the receiver evaluates once. */
  function lowerDateToJson(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression, loc: SrcLoc): IrExpr {
    let par: ts.Node = call.parent;
    let top: ts.Node = call;
    while (ts.isParenthesizedExpression(par) || ts.isNonNullExpression(par) || ts.isAsExpression(par) || ts.isSatisfiesExpression(par)) {
      top = par;
      par = par.parent;
    }
    const keepsUnion =
      (ts.isVariableDeclaration(par) && par.initializer === top && ts.isIdentifier(par.name)) ||
      (ts.isCallExpression(par) && par.arguments.includes(top as ts.Expression) &&
        ts.isPropertyAccessExpression(par.expression) && ts.isIdentifier(par.expression.expression) &&
        (par.expression.expression.text === "console" || par.expression.expression.text === "JSON"));
    const unionId = L.unions.intern([STRING, NULL_T]);
    const retT: IrType = { kind: "union", unionId };
    const key = "dateToJSON";
    let name = L.arrHofHelpers.get(key);
    if (!name) {
      name = `%dateToJSON.${L.arrHofHelpers.size}`;
      L.arrHofHelpers.set(key, name);
      const d: IrExpr = { kind: "varRef", localId: "d.0", type: DATE_T, loc };
      const ms: IrExpr = { kind: "libCall", fn: "date.value", args: [d], type: F64, loc };
      const iso: IrExpr = { kind: "libCall", fn: "date.toISOString", args: [ms], type: STRING, loc };
      L.liftedFns.push({
        name,
        params: [{ localId: "d.0", name: "d", type: DATE_T }],
        returnType: retT,
        locals: [{ id: "d.0", name: "d", type: DATE_T, mutable: false }],
        body: [{
          kind: "return",
          value: {
            kind: "ternary",
            cond: { kind: "bin", op: "===", left: ms, right: ms, type: BOOL, loc },
            then: { kind: "unionWrap", unionId, tag: 0, value: iso, type: retT, loc },
            else_: { kind: "unionWrap", unionId, tag: 1, value: { kind: "unitLit", unit: "null", type: NULL_T, loc }, type: retT, loc },
            type: retT,
            loc,
          },
          loc,
        }],
        loc,
      });
    }
    const u: IrExpr = { kind: "call", callee: name, args: [L.lowerExpr(access.expression)], type: retT, loc };
    if (keepsUnion) {
      L.lyingResults.add(u);
      return u;
    }
    return L.lyingRead(u, call) ?? u;
  }

  export function lowerDateMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "date") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const fmtKind = Object.prototype.hasOwnProperty.call(DATE_FORMATS, name) ? DATE_FORMATS[name]! : undefined;
    if (fmtKind !== undefined) {
      if (fmtKind >= 4 && call.arguments.length !== 0) return lowerDateLocaleCall(L, call, access, name, fmtKind);
      if (call.arguments.length !== 0) {
        L.noLowering(
          `Date.${name} with ${call.arguments.length} arguments`,
          call,
          "locale and options arguments (ICU formatting) have no lowering; the no-argument en-US forms do",
        );
      }
      const floc = locOf(call);
      const fms: IrExpr = { kind: "libCall", fn: "date.value", args: [L.lowerExpr(access.expression)], type: F64, loc: floc };
      if (fmtKind === 0) return { kind: "libCall", fn: "date.toString", args: [fms], type: STRING, loc: floc };
      return {
        kind: "libCall", fn: "date.format",
        args: [fms, { kind: "numLit", value: fmtKind, type: F64, loc: floc }], type: STRING, loc: floc,
      };
    }
    if (name === "getYear") {
      if (call.arguments.length !== 0) L.noLowering(`Date.getYear with ${call.arguments.length} arguments`, call);
      const yloc = locOf(call);
      const yms: IrExpr = { kind: "libCall", fn: "date.value", args: [L.lowerExpr(access.expression)], type: F64, loc: yloc };
      const ylocal: IrExpr = { kind: "libCall", fn: "date.localTime", args: [yms], type: F64, loc: yloc };
      const yfull: IrExpr = { kind: "libCall", fn: "date.getUTCFullYear", args: [ylocal], type: F64, loc: yloc };
      return { kind: "bin", op: "-", left: yfull, right: { kind: "numLit", value: 1900, type: F64, loc: yloc }, type: F64, loc: yloc };
    }
    const setter = Object.prototype.hasOwnProperty.call(DATE_SETTERS, name) ? DATE_SETTERS[name]! : undefined;
    if (setter !== undefined) {
      const sloc = locOf(call);
      if (call.arguments.length < 1 || call.arguments.length > setter[1] || call.arguments.some(ts.isSpreadElement)) {
        L.noLowering(`Date.${name} with ${call.arguments.length} arguments`, call);
      }
      const recv = L.lowerExpr(access.expression);
      const sargs: IrExpr[] = call.arguments.map((a) => L.lowerExprExpecting(a, F64));
      const argc = sargs.length;
      while (sargs.length < 4) sargs.push({ kind: "numLit", value: 0, type: F64, loc: sloc });
      return {
        kind: "libCall", fn: "date.set",
        args: [recv, { kind: "numLit", value: setter[0], type: F64, loc: sloc },
               { kind: "numLit", value: argc, type: F64, loc: sloc }, ...sargs],
        type: F64, loc: sloc,
      };
    }
    const getter = DATE_UTC_GETTERS[name];
    const localGetter = DATE_LOCAL_GETTERS[name];
    const isValue = name === "getTime" || name === "valueOf";
    const isIso = name === "toISOString";
    const isTzOffset = name === "getTimezoneOffset";
    if (name === "toJSON" && call.arguments.length === 0) return lowerDateToJson(L, call, access, locOf(call));
    if (!isValue && !isIso && !isTzOffset && getter === undefined && localGetter === undefined) return null;
    if (call.arguments.length !== 0) {
      L.noLowering(`Date.${name} with ${call.arguments.length} arguments`, call);
    }
    const loc = locOf(call);
    const recv = L.lowerExpr(access.expression);
    const ms: IrExpr = { kind: "libCall", fn: "date.value", args: [recv], type: F64, loc };
    if (isValue) return ms;
    if (isTzOffset) return { kind: "libCall", fn: "date.tzOffset", args: [ms], type: F64, loc };
    if (localGetter !== undefined) {
      const local: IrExpr = { kind: "libCall", fn: "date.localTime", args: [ms], type: F64, loc };
      return { kind: "libCall", fn: localGetter, args: [local], type: F64, loc };
    }
    if (isIso) {
      return { kind: "libCall", fn: "date.toISOString", args: [ms], type: STRING, loc };
    }
    // noUncheckedIndexedAccess types the table read as possibly
    // undefined; the guard above already excluded that, so this is the
    // invariant written down rather than a second check.
    if (getter === undefined) throw new Error("lowering bug: a Date member passed the guard with no getter");
    return { kind: "libCall", fn: getter, args: [ms], type: F64, loc };
  }

/** `new URLSearchParams(init?)` — the WHATWG constructor's lowered init
   * shapes: omitted / literal `undefined` (empty list), a string (parsed,
   * one leading '?' strips), another URLSearchParams (snapshot copy — a
   * `u.searchParams` argument included), a string[][] value (pairs;
   * Node's ERR_INVALID_TUPLE TypeError on a non-pair row, thrown by the
   * runtime), and an OBJECT LITERAL (each property appends in source
   * order — folded to a sp.with chain at compile time; keys are the
   * record-literal key forms, values coerce as strings). Tuple-typed pair
   * arrays and unions keep named fences. */
  export function lowerSearchParamsNew(L: Lowerer, expr: ts.NewExpression, loc: SrcLoc): IrExpr {
    const args = expr.arguments ?? [];
    if (args.length > 1) {
      L.noLowering(`new URLSearchParams with ${args.length} arguments`, expr, "one init argument is the WHATWG surface");
    }
    const arg = args[0];
    if (arg === undefined || (ts.isIdentifier(arg) && arg.text === "undefined")) {
      return { kind: "libCall", fn: "sp.new", args: [], type: SEARCH_PARAMS_T, loc };
    }
    // The object-literal init: `{ a: "1", b: "2" }` appends pairs in
    // source order — fold to nested sp.with calls over the empty list.
    // Only plain property assignments (tsc's index-signature contextual
    // type already rejects spreads' surprises, but keep the fence tight).
    if (ts.isObjectLiteralExpression(arg)) {
      let acc: IrExpr = { kind: "libCall", fn: "sp.new", args: [], type: SEARCH_PARAMS_T, loc };
      for (const prop of arg.properties) {
        if (!ts.isPropertyAssignment(prop) || prop.name === undefined) {
          L.unsupported("SC1090", prop, "URLSearchParams record inits with spreads, accessors, or shorthand entries");
        }
        let key: string;
        if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
          key = prop.name.text;
        } else {
          L.unsupported("SC1090", prop.name, "non-literal keys in a URLSearchParams record init");
        }
        const value = L.lowerExprExpecting(prop.initializer, STRING);
        const keyExpr: IrExpr = { kind: "strLit", value: key, type: STRING, loc: locOf(prop.name) };
        acc = { kind: "libCall", fn: "sp.with", args: [acc, keyExpr, value], type: SEARCH_PARAMS_T, loc };
      }
      return acc;
    }
    const init = L.lowerExpr(arg);
    if (init.type.kind === "string") {
      return { kind: "libCall", fn: "sp.parse", args: [init], type: SEARCH_PARAMS_T, loc };
    }
    if (init.type.kind === "searchParams") {
      // Node ITERATES the source list — the copy is a snapshot, not a
      // live alias (mutating the copy never touches the source or its
      // URL).
      return { kind: "libCall", fn: "sp.copy", args: [init], type: SEARCH_PARAMS_T, loc };
    }
    if (init.type.kind === "array" && init.type.elem.kind === "array" && init.type.elem.elem.kind === "string") {
      return { kind: "libCall", fn: "sp.fromPairs", args: [init], type: SEARCH_PARAMS_T, loc };
    }
    // A checked-dynamic init (an untyped JS value, `rawUrl.slice(i)` over an untyped parameter): the run-time kind picks the form.
    if (init.type.kind === "dyn" && isJsSourceFile(expr.getSourceFile())) {
      return { kind: "libCall", fn: "sp.fromDyn", args: [init], type: SEARCH_PARAMS_T, loc };
    }
    if (init.type.kind === "array" && init.type.elem.kind === "record") {
      L.unsupported(
        "SC1090",
        arg,
        "URLSearchParams from tuple-typed pairs (type the pairs as string[][] — the tuple rows have a different layout)",
      );
    }
    L.unsupported(
      "SC1090",
      arg,
      `URLSearchParams from '${L.fmt(init.type)}' inits (a string, a string[][], another URLSearchParams, or an inline { key: value } literal — narrow unions first)`,
    );
  }

/** Method calls on URLSearchParams-typed receivers — the WHATWG list
   * surface over the runtime's decoded pairs. get answers `string | null`
   * (the checker's own union; the runtime's +1-or-NULL builds the arms);
   * has/delete take the value-aware second argument (an explicitly
   * `undefined`-typed second argument means the name-only form, Node's
   * treatment); forEach desugars to a synthesized index loop over the
   * LIVE list (sp.size re-reads every pass — appends mid-walk are
   * visited, deletes shift, the spec's index-based iteration).
   * keys()/values()/entries() lower only in a for-of head (lower-stmts
   * routes them before this table) — stored iterator objects keep the
   * drain fence. Null for non-searchParams receivers. */
  export function lowerSearchParamsMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "searchParams") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    const args = call.arguments;
    // The WHATWG arity ladder: too few arguments throw Node's
    // ERR_MISSING_ARGS before any conversion (the invalid-input probes'
    // `params.get()`). Claimed for effect-free receivers only — the
    // throw replaces the whole call, so an effectful receiver expression
    // keeps the fence below.
    const required: Record<string, [number, string] | undefined> = {
      get: [1, 'The "name" argument must be specified'],
      getAll: [1, 'The "name" argument must be specified'],
      has: [1, 'The "name" argument must be specified'],
      delete: [1, 'The "name" argument must be specified'],
      append: [2, 'The "name" and "value" arguments must be specified'],
      set: [2, 'The "name" and "value" arguments must be specified'],
    };
    const req = own(required, name);
    if (req && args.length < req[0] && ts.isIdentifier(access.expression)) {
      // The present-but-short forms still convert nothing in Node — the
      // arity check runs first; present arguments are identifierish
      // probes ('a') whose evaluation is pure in every suite shape, and
      // effectful ones would land here too (statement-coarsening, the
      // runtimeFence precedent).
      return nodeThrowExpr(1, "ERR_MISSING_ARGS", req[1], L.mapTypeOf(L.typeOf(call)) ?? VOID, loc);
    }
    // One name/value slot, WHATWG USVString rules: statically-string
    // arguments lower directly; a symbol can never convert (V8's
    // TypeError, statically decided); everything else crosses into the
    // dyn and coerces at runtime with the object protocol (a user
    // toString/valueOf runs and its throw propagates).
    const strArg = (i: number): IrExpr => {
      const node = args[i]!;
      const t = L.mapTypeOf(L.typeOf(node));
      if (t?.kind === "string") return L.lowerExprExpecting(node, STRING);
      if (t?.kind === "symbol") {
        return nodeThrowExpr(1, "", "Cannot convert a Symbol value to a string", STRING, loc);
      }
      let v: IrExpr;
      if (ts.isObjectLiteralExpression(node)) {
        // Object literals take the dyn literal path directly (method
        // members box as dyn functions — the typed record fence never
        // applies to the coercion probes).
        v = lowerDynObjectLiteral(L, node);
      } else {
        const raw = L.lowerExpr(node);
        if (raw.type.kind === "dyn") v = raw;
        else if (raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
          v = { kind: "dynFrom", value: raw, type: DYN, loc: raw.loc };
        } else if (raw.type.kind === "record") {
          // A RECORD-represented value that cannot cross into the checked-dynamic tree (a
          // func-carrying shape — the throwing-toString probes): run
          // ToPrimitive's string hint STATICALLY. A zero-parameter
          // toString func member is called (its throw propagates); a
          // string answer is the conversion, and a void/never-typed one
          // (the always-throwing probe shape, or a bare undefined return)
          // stringifies as ToString(undefined). Other shapes keep the
          // fence — honesty over coverage.
          const shape = L.shapes.get(raw.type.shapeId);
          const tsMember = shape?.fields.find((f) => f.name === "toString");
          if (
            shape &&
            tsMember &&
            tsMember.type.kind === "func" &&
            tsMember.type.params.length === 0 &&
            L.dynConvertible(tsMember.type)
          ) {
            // Box just the toString member into a fresh dyn carrier and
            // run the protocol at runtime — the boxed call propagates its
            // throw, string answers convert, and a bare (void) return is
            // ToString(undefined), all through one path.
            const member: IrExpr = { kind: "recordGet", obj: raw, shapeId: raw.type.shapeId, field: "toString", type: tsMember.type, loc };
            v = {
              kind: "dynObjLit",
              fields: [{
                key: { kind: "strLit", value: "toString", type: STRING, loc },
                value: { kind: "dynFrom", value: member, type: DYN, loc },
              }],
              type: DYN,
              loc,
            };
          } else {
            L.noLowering(
              `URLSearchParams.${name} with a '${L.fmt(raw.type)}' argument`,
              node,
              "string arguments are the lowered shape (other values coerce through the checked-dynamic tree — narrow unions first)",
            );
          }
        } else {
          L.noLowering(
            `URLSearchParams.${name} with a '${L.fmt(raw.type)}' argument`,
            node,
            "string arguments are the lowered shape (other values coerce through the checked-dynamic tree — narrow unions first)",
          );
        }
      }
      return { kind: "libCall", fn: "dyn.toStringCoerce", args: [v], type: STRING, loc };
    };
    // has/delete's OPTIONAL value argument: absent, or an explicitly
    // undefined-typed expression (Node treats explicit undefined as the
    // name-only form). A `string | undefined` union has two behaviors in
    // one value — narrow first.
    const optionalValueArg = (): IrExpr | null => {
      if (args.length === 1) return null;
      const t = L.mapTypeOf(L.typeOf(args[1]!));
      if (t?.kind === "undefinedT") return null;
      if (t?.kind === "string") return strArg(1);
      L.unsupported(
        "SC1090",
        args[1]!,
        `URLSearchParams.${name} with a '${L.checker.typeToString(L.typeOf(args[1]!))}' value argument (pass a string, or narrow '| undefined' unions to the two call forms first)`,
      );
    };
    if (name === "get" && args.length === 1) {
      const receiver = L.lowerExpr(access.expression);
      const type: IrType = { kind: "union", unionId: L.unions.intern([STRING, NULL_T]) };
      return { kind: "libCall", fn: "sp.get", args: [receiver, strArg(0)], type, loc };
    }
    if (name === "getAll" && args.length === 1) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "sp.getAll", args: [receiver, strArg(0)], type: arrayOf(STRING), loc };
    }
    if ((name === "append" || name === "set") && args.length === 2) {
      const receiver = L.lowerExpr(access.expression);
      const fn = name === "append" ? "sp.append" : "sp.set";
      return { kind: "libCall", fn, args: [receiver, strArg(0), strArg(1)], type: VOID, loc };
    }
    if (name === "delete" && (args.length === 1 || args.length === 2)) {
      const receiver = L.lowerExpr(access.expression);
      const nameArg = strArg(0);
      const value = optionalValueArg();
      return value === null
        ? { kind: "libCall", fn: "sp.delete", args: [receiver, nameArg], type: VOID, loc }
        : { kind: "libCall", fn: "sp.deleteValue", args: [receiver, nameArg, value], type: VOID, loc };
    }
    if (name === "has" && (args.length === 1 || args.length === 2)) {
      const receiver = L.lowerExpr(access.expression);
      const nameArg = strArg(0);
      const value = optionalValueArg();
      return value === null
        ? { kind: "libCall", fn: "sp.has", args: [receiver, nameArg], type: BOOL, loc }
        : { kind: "libCall", fn: "sp.hasValue", args: [receiver, nameArg, value], type: BOOL, loc };
    }
    if (name === "sort" && args.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "sp.sort", args: [receiver], type: VOID, loc };
    }
    if (name === "toString" && args.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "sp.toString", args: [receiver], type: STRING, loc };
    }
    if (name === "forEach" && args.length === 1) {
      return lowerSpForEachCall(L, call, access);
    }
    if (name === "keys" || name === "values" || name === "entries") {
      L.unsupported(
        "SC1090",
        call,
        `URLSearchParams iterator objects outside a for-of head (write \`for (const x of sp.${name}())\` directly)`,
      );
    }
    L.noLowering(
      `URLSearchParams.${name}`,
      call,
      "get, getAll, set, append, delete, has, sort, size, toString(), forEach, and for-of iteration are the supported URLSearchParams members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** `sp.forEach(fn)` — a synthesized module function per callback arity
   * (interned), whose body is the LIVE index walk:
   *
   *   for (i = 0; i < sp.size; i++) { v = sp.valAt(i); k = sp.keyAt(i); f(v, k, sp?); }
   *
   * sp.size re-reads every pass — the spec's index-based iteration (Map's
   * forEach precedent, minus the tombstone machinery the pair list
   * doesn't need: deletes compact immediately). The callback receives
   * (value, name, searchParams) like the WHATWG signature; declaring
   * fewer parameters is ordinary TS. */
  function lowerSpForEachCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr {
    const loc = locOf(call);
    const argNode = call.arguments[0]!;
    const fnArg = L.lowerExpr(argNode);
    if (
      fnArg.type.kind !== "func" ||
      fnArg.type.params.length > 3 ||
      (fnArg.type.params.length >= 1 && fnArg.type.params[0]!.kind !== "string") ||
      (fnArg.type.params.length >= 2 && fnArg.type.params[1]!.kind !== "string") ||
      (fnArg.type.params.length === 3 && fnArg.type.params[2]!.kind !== "searchParams")
    ) {
      L.badType(argNode, L.typeOf(argNode));
    }
    const receiver = L.lowerExpr(access.expression);
    const arity = fnArg.type.params.length;
    const fnRet = fnArg.type.ret;
    const key = `${arity}:${typeKey(fnRet)}`;
    let helper = L.spHofHelpers.get(key);
    if (!helper) {
      helper = `%sp.forEach.${L.spHofHelpers.size}`;
      L.spHofHelpers.set(key, helper);
      L.liftedFns.push(buildSpForEachFn(helper, arity, fnRet, loc));
    }
    return { kind: "call", callee: helper, args: [receiver, fnArg], type: VOID, loc };
  }

/** The Sp.forEach helper's body (see lowerSpForEachCall). */
  function buildSpForEachFn(name: string, arity: number, fnRet: IrType, loc: SrcLoc): IrFunction {
    const paramTypes: IrType[] =
      arity === 0 ? [] : arity === 1 ? [STRING] : arity === 2 ? [STRING, STRING] : [STRING, STRING, SEARCH_PARAMS_T];
    const fnT = funcOf(paramTypes, fnRet);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    const sp = (fn: "sp.size" | "sp.keyAt" | "sp.valAt", extra: IrExpr[], type: IrType): IrExpr => ({
      kind: "libCall",
      fn,
      args: [ref("sp.0", SEARCH_PARAMS_T), ...extra],
      type,
      loc,
    });
    const locals: IrLocal[] = [
      { id: "sp.0", name: "sp", type: SEARCH_PARAMS_T, mutable: true },
      { id: "f.0", name: "f", type: fnT, mutable: true },
      { id: "i.0", name: "i", type: F64, mutable: true },
    ];
    const callArgs: IrExpr[] = [];
    const body: IrStmt[] = [];
    if (arity >= 1) {
      locals.push({ id: "v.0", name: "v", type: STRING, mutable: false });
      body.push({ kind: "varDecl", localId: "v.0", init: sp("sp.valAt", [ref("i.0", F64)], STRING), loc });
      callArgs.push(ref("v.0", STRING));
    }
    if (arity >= 2) {
      locals.push({ id: "k.0", name: "k", type: STRING, mutable: false });
      body.push({ kind: "varDecl", localId: "k.0", init: sp("sp.keyAt", [ref("i.0", F64)], STRING), loc });
      callArgs.push(ref("k.0", STRING));
    }
    if (arity === 3) callArgs.push(ref("sp.0", SEARCH_PARAMS_T));
    body.push({
      kind: "exprStmt",
      expr: { kind: "callValue", callee: ref("f.0", fnT), args: callArgs, type: fnRet, loc },
      loc,
    });
    const loop: IrStmt = {
      kind: "for",
      init: { kind: "varDecl", localId: "i.0", init: num(0), loc },
      cond: { kind: "bin", op: "<", left: ref("i.0", F64), right: sp("sp.size", [], F64), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "i.0",
        value: { kind: "bin", op: "+", left: ref("i.0", F64), right: num(1), type: F64, loc },
        loc,
      },
      body,
      loc,
    };
    return {
      name,
      params: [
        { localId: "sp.0", name: "sp", type: SEARCH_PARAMS_T },
        { localId: "f.0", name: "f", type: fnT },
      ],
      returnType: VOID,
      locals,
      body: [loop],
      loc,
    };
  }

/** Method calls on Stats-typed receivers: isFile()/isDirectory()/
   * isSymbolicLink() are pure reads on the stat snapshot (a followed
   * statSync snapshot never answers true to isSymbolicLink — take
   * lstatSync's, Node's own split). Everything else @types/node declares
   * (mtime, mode, ...) fences member-qualified. Null for non-Stats
   * receivers. */
  export function lowerStatsMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "stats") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const typeIdx = STATS_TYPE_INDEX.get(name);
    if (typeIdx !== undefined && call.arguments.length === 0) {
      const receiver = L.lowerStatsReceiver(access.expression);
      const idx: IrExpr = { kind: "numLit", value: typeIdx, type: F64, loc: locOf(call) };
      return { kind: "libCall", fn: "stats.isType", args: [receiver, idx], type: BOOL, loc: locOf(call) };
    }
    if (
      (name === "isFile" || name === "isDirectory" || name === "isSymbolicLink") &&
      call.arguments.length === 0
    ) {
      const receiver = L.lowerStatsReceiver(access.expression);
      const fn =
        name === "isFile" ? "stats.isFile"
        : name === "isDirectory" ? "stats.isDirectory"
        : "stats.isSymbolicLink";
      return { kind: "libCall", fn, args: [receiver], type: BOOL, loc: locOf(call) };
    }
    L.noLowering(
      `Stats.${name}`,
      call,
      "every fs.Stats method is supported (see the Stats table)",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** Method calls on FileHandle-typed receivers (fs/promises.open's
   * result). Three members lower: `read` in Node's four-argument buffer
   * form, `close`, and the `fd` read (handled as a property elsewhere).
   * Everything else @types/node declares — readFile, write, writeFile,
   * stat, truncate, createReadStream, the options-object read forms —
   * fences member-qualified. Null for non-FileHandle receivers.
   *
   * `read` is the interesting one. Node resolves it with
   * `{ bytesRead, buffer }` where `buffer` is THE SAME object that went
   * in (measured: `res.buffer === buf` is true), so the record's buffer
   * field is the receiver-side value re-read from a hidden local, never a
   * copy — identity survives. The syscall itself is a libCall that is
   * deliberately NOT in MAY_THROW_LIB_FNS: it leaves a failure in the
   * pending exception cell, and the `promise.settled` wrapped around the
   * record turns that cell into the REJECTION Node produces. Doing it the
   * obvious way instead — a may-throw call plus promise.resolve — would
   * make an un-awaited `fh.read(...)` throw synchronously where Node
   * hands back a rejected promise. */
  export function lowerFileHandleMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "fileHandle") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);

    if (name === "close" && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return {
        kind: "libCall", fn: "fh.close", args: [receiver],
        type: { kind: "promise", inner: VOID }, loc,
      };
    }

    if (name === "read" && call.arguments.length === 4) {
      // The result record comes from the CHECKER (FileReadResult<T>), so
      // its shape id, field order and field types are the ones every
      // other site in the program already agrees on — nothing is interned
      // by hand here.
      const resultT = L.mapTypeOf(L.typeOf(call));
      const bufT = L.mapTypeOf(L.typeOf(call.arguments[0]!));
      const offT = L.mapTypeOf(L.typeOf(call.arguments[1]!));
      const lenT = L.mapTypeOf(L.typeOf(call.arguments[2]!));
      const posArg = call.arguments[3]!;
      const posT = L.mapTypeOf(L.typeOf(posArg));
      // Node's `position` is `number | null`: a number reads from there
      // and LEAVES THE FILE POSITION ALONE, null reads from and advances
      // it. They are two different syscalls, so they are two different
      // libCalls — the alternative is a number that means "not a number",
      // which is the sentinel the fs-options block got wrong twice. A
      // position whose type is neither (a `number | null` variable) is
      // not resolvable here and falls through to the fence.
      // The null/undefined spelling is recognised SYNTACTICALLY: the
      // contextual type of a bare `null` argument is the parameter's own
      // `ReadPosition | null`, which maps to a union rather than to nullT,
      // so asking mapType alone answers "neither" for the commonest call
      // in the surface.
      const posIsNullish =
        posArg.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(posArg) && posArg.text === "undefined") ||
        posT?.kind === "nullT" || posT?.kind === "undefinedT";
      const positioned = posIsNullish ? false : posT?.kind === "f64" ? true : null;
      if (
        resultT?.kind === "promise" && resultT.inner.kind === "record" &&
        bufT !== null && typeEquals(bufT, BYTES_U8) &&
        offT?.kind === "f64" && lenT?.kind === "f64" && positioned !== null
      ) {
        const shape = L.shapes.get(resultT.inner.shapeId);
        const fields = shape?.fields ?? [];
        // Only the exact two-field Node shape; anything else (a widened
        // or renamed FileReadResult) falls through to the fence rather
        // than being filled in positionally.
        if (
          fields.length === 2 &&
          fields.some((f) => f.name === "bytesRead" && f.type.kind === "f64") &&
          fields.some((f) => f.name === "buffer" && typeEquals(f.type, BYTES_U8))
        ) {
          const receiver = L.lowerExpr(access.expression);
          const buffer = L.lowerExpr(call.arguments[0]!);
          const offset = L.lowerExpr(call.arguments[1]!);
          const length = L.lowerExpr(call.arguments[2]!);
          // The buffer is used TWICE — as the read destination and as the
          // resolved record's `buffer` field — so it binds to a hidden
          // local and is read from there both times. Evaluating the
          // argument expression twice would run its side effects twice
          // and, for a fresh `new Uint8Array(n)`, hand back a DIFFERENT
          // object than the one that was filled.
          const bufLocal = L.declareHiddenLocal("%fhbuf", BYTES_U8);
          const bufRef = (): IrExpr =>
            ({ kind: "varRef", localId: bufLocal.id, type: BYTES_U8, loc });
          const args: IrExpr[] = positioned
            ? [receiver, bufRef(), offset, length, L.lowerExpr(posArg)]
            : [receiver, bufRef(), offset, length];
          const nLocal = L.declareHiddenLocal("%fhread", F64);
          const readCall: IrExpr = {
            kind: "libCall", fn: positioned ? "fh.read" : "fh.readCur",
            args, type: F64, loc,
          };
          const rec: IrExpr = {
            kind: "recordLit",
            fields: [
              { name: "bytesRead", value: { kind: "varRef", localId: nLocal.id, type: F64, loc } },
              { name: "buffer", value: bufRef() },
            ],
            type: resultT.inner, loc,
          };
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: bufLocal.id, init: buffer, loc },
              { kind: "varDecl", localId: nLocal.id, init: readCall, loc },
            ],
            result: { kind: "intrinsic", name: "promise.settled", args: [rec], type: resultT, loc },
            type: resultT, loc,
          };
        }
      }
    }

    L.noLowering(
      `FileHandle.${name}`,
      call,
      "read(buffer, offset, length, position) and close() are the supported FileHandle members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** `Atomics.wait(int32Array, idx, expected, timeoutMs)` — the
   * synchronous-sleep idiom (RouteStore's
   * `Atomics.wait(sleepBuffer, 0, 0, ms)`): scriptc has no threads, so
   * nothing can ever notify a waiter and the spec's behavior for every
   * compilable program is exactly "compare, then sleep out the timeout"
   * — "not-equal" when the element differs, a real nanosleep and
   * "timed-out" otherwise ("ok" is unreachable). The timeout argument is
   * REQUIRED: without it Node blocks until a notify that cannot exist
   * here — a certain deadlock, fenced with that explanation. Every other
   * Atomics member (notify has no one to wake; add/load/... — nothing
   * races) fences member-qualified. Null for non-Atomics receivers. */
  export function lowerAtomicsCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    const member = L.stdlibGlobalMember(access, "Atomics");
    if (member === null) return null;
    const loc = locOf(call);
    if (member !== "wait") {
      L.noLowering(
        `Atomics.${member}`,
        call,
        "Atomics.wait(int32Array, idx, expected, timeoutMs) is the supported Atomics surface " +
          "(scriptc has no threads — wait is the synchronous-sleep idiom, and nothing else has anyone to race)",
        L.checker.getSymbolAtLocation(access.name),
      );
    }
    if (call.arguments.length !== 4 || call.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        `Atomics.wait with ${call.arguments.length} arguments`,
        call,
        "the timeout is required: without it the wait blocks forever — scriptc has no threads, " +
          "so no notify can ever arrive (Atomics.wait(arr, idx, expected, timeoutMs))",
      );
    }
    const arrNode = call.arguments[0]!;
    const arrIr = L.mapTypeOf(L.typeOf(arrNode));
    if (!(arrIr?.kind === "bytes" && arrIr.elem === "i32")) {
      L.noLowering(
        `Atomics.wait over '${L.checker.typeToString(L.typeOf(arrNode))}' values`,
        arrNode,
        "an Int32Array is the supported waitable array",
      );
    }
    const arr = L.lowerExpr(arrNode);
    const idx = L.lowerExprExpecting(call.arguments[1]!, F64);
    const expected = L.lowerExprExpecting(call.arguments[2]!, F64);
    const timeout = L.lowerExprExpecting(call.arguments[3]!, F64);
    return { kind: "libCall", fn: "atomics.wait", args: [arr, idx, expected, timeout], type: STRING, loc };
  }

/** The property-read extensions this spoke owns, tried BEFORE the
   * lower-exprs intrinsic-property fallback (the lowerer's wrapper chains
   * them): Stats.mtimeMs (milliseconds with the nanosecond fraction,
   * Node's arithmetic) and SpawnSyncReturns.signal (the termination
   * signal's name as the call site's `Signals | null` union — null for a
   * normal exit or spawn failure; a timeout kill reports its killSignal,
   * Node's shape). Null for everything else, so the ordinary chain (and
   * its fences) keeps going. */
  export function lowerBuiltinExtraProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.questionDotToken && !L.chainHandled.has(expr)) return null;
    // `Object.prototype` as a value: the one immortal object every plain object's getPrototypeOf answers, so the identity tests
    // (`Object.getPrototypeOf(v) === Object.prototype`) hold. Members it really carries are not modelled on it.
    if (expr.name.text === "prototype" && ts.isIdentifier(expr.expression) && L.isStdlibGlobal(expr.expression, "Object") && !L.dynamic) {
      return { kind: "libCall", fn: "dyn.objectPrototype", args: [], type: DYN, loc: locOf(expr) };
    }
    // decoder.encoding on a StringDecoder-typed receiver: the record's
    // canonical-name field (construction folded the aliases — exactly what
    // Node's normalized `.encoding` answers). It is a VISIBLE key, and
    // Node's own `Object.keys(decoder)` is `["encoding"]`, so the read and
    // the enumeration answer the same one field.
    if (expr.name.text === "encoding" && isStringDecoderTyped(L, expr.expression) && L.isStdlibMember(expr)) {
      const receiver = L.lowerExpr(expr.expression);
      if (receiver.type.kind !== "record") L.badType(expr.expression, L.typeOf(expr.expression));
      return { kind: "recordGet", obj: receiver, shapeId: receiver.type.shapeId, field: "encoding", type: STRING, loc: locOf(expr) };
    }
    // codec.encoding on a TextEncoder/TextDecoder: the canonical name read off the
    // receiver's value (its cap says which encoding; the encoder is utf-8). NOT the
    // receiver itself, which is one of the runtime's immortal codec strings
    // (scr_dyn_new_str boxes those as a handle): a read that handed the receiver back
    // would make `use(codec.encoding)` cross the boundary as a TextEncoder.
    if (
      expr.name.text === "encoding" &&
      (isStdlibInstanceOf(L, expr.expression, "TextEncoder") ||
        isStdlibInstanceOf(L, expr.expression, "TextDecoder"))
    ) {
      const loc = locOf(expr);
      return {
        kind: "libCall",
        fn: "text.codecEncoding",
        args: [L.lowerExprExpecting(expr.expression, STRING)],
        type: STRING,
        loc,
      };
    }
    // codec.fatal / codec.ignoreBOM on a TextDecoder: the flags are the
    // receiver's value (the immortal string says which decoder it is).
    if (
      (expr.name.text === "fatal" || expr.name.text === "ignoreBOM") &&
      isStdlibInstanceOf(L, expr.expression, "TextDecoder")
    ) {
      const loc = locOf(expr);
      return {
        kind: "libCall",
        fn: expr.name.text === "fatal" ? "text.decoderFatal" : "text.decoderIgnoreBOM",
        args: [L.lowerExprExpecting(expr.expression, STRING)],
        type: BOOL,
        loc,
      };
    }
    const kind = L.mapTypeOf(L.typeOf(expr.expression))?.kind;
    if (kind !== "stats" && kind !== "spawnRes" && kind !== "child") return null;
    if (kind === "child" ? !isChildSurfaceMember(L, expr) : !L.isStdlibMember(expr)) return null;
    const name = expr.name.text;
    const loc = locOf(expr);
    // child.stdout / child.stderr — the piped-output streams: the
    // checker's `NodeJS.ReadableStream | null` (fallback) or `Readable |
    // null` (@types/node), null exactly when the slot was not piped,
    // constructed type-directedly in the backend over the +1-or-NULL
    // runtime pair. The IR type is childStream under BOTH spellings —
    // isChildStdioAccess, not the checker type, is what identifies these
    // slots, so @types/node's `Readable` stays free to mean the runtime
    // stream class everywhere else.
    if (isChildStdioAccess(L, expr)) {
      const receiver = L.lowerExpr(expr.expression);
      // The union is NOT the checker's opinion, it is the RUNTIME ABI:
      // scr_child_stdout / scr_child_stderr answer a +1 handle OR NULL, and
      // both emitters materialise exactly that as
      //   raw != NULL ? scr_union_new_ref(streamTag, raw, ...) : <null arm>
      // (emission/emit-exprs.ts and llvm/emitter.ts, each of which THROWS if
      // this result is not a two-armed union; ir/validate.ts asserts the same
      // contract). So the null arm is minted unconditionally even where the
      // checker pins the slot non-null -- @types/node's tuple-stdio overload
      // returns ChildProcessByStdio<I, O, E>, whose `stdout` is `Readable`
      // rather than `Readable | null`.
      //
      // Minting a bare childStream there instead is a REAL BUG, not an
      // optimisation, and it is invisible to a site count: analyze() never
      // runs the validator or an emitter, so it reports a clean program while
      // the build ICEs (SC9001) -- or, had the assertion been relaxed, while
      // a NULL flowed on as a live stream handle. Narrowing the checker's
      // non-null view belongs at the USE, through the checked extraction
      // maybeNarrow and the `!` path already build, never here.
      const type: IrType = {
        kind: "union",
        unionId: L.unions.intern([CHILDSTREAM_T, { kind: "nullT" }]),
      };
      const read: IrExpr = {
        kind: "libCall",
        fn: name === "stdout" ? "child.stdout" : "child.stderr",
        args: [receiver],
        type,
        loc,
      };
      return L.maybeNarrow(read, expr);
    }
    if (kind === "child") return null; // pid/exitCode/killed live in lowerIntrinsicProperty
    if (kind === "stats" && name === "mtimeMs") {
      const receiver = L.lowerStatsReceiver(expr.expression);
      return { kind: "libCall", fn: "stats.mtimeMs", args: [receiver], type: F64, loc };
    }
    if (kind === "spawnRes" && name === "signal") {
      const receiver = L.lowerExpr(expr.expression);
      const type: IrType = {
        kind: "union",
        unionId: L.unions.intern([STRING, { kind: "nullT" }]),
      };
      const read: IrExpr = { kind: "libCall", fn: "spawnRes.signal", args: [receiver], type, loc };
      return L.maybeNarrow(read, expr);
    }
    return null;
  }

/** Method calls on ChildProcess receivers: `child.on("exit"|"error", cb)`
   * registers a listener with the event loop's child registry. The event
   * name must be one of the two terminal-event LITERALS; the callback
   * takes at most one parameter — `(code: number | null)` for exit (the
   * signal parameter has no lowering), `(err: Error)` for error — or none.
   * `on` is statement-only (Node returns the child for chaining; here the
   * result is void and chaining is fenced). kill(signal?) and unref()
   * lower too (the property reads — pid/exitCode/killed — live in
   * lowerIntrinsicProperty). Everything else @types/node declares on
   * ChildProcess (stdout, once, ...) fences member-qualified. Null for
   * non-child receivers. */
  export function lowerChildMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "child") return null;
    if (!isChildSurfaceMember(L, access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "on" && call.arguments.length === 2) {
      const evT = L.typeOf(call.arguments[0]!);
      const event = evT.isStringLiteralType() ? evT.value : null;
      if (event !== "exit" && event !== "error") {
        L.noLowering(
          `child.on(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
          call.arguments[0]!,
          '"exit" and "error" are the supported child events (as literals)',
        );
      }
      if (!ts.isExpressionStatement(call.parent)) {
        L.unsupported(
          "SC1090",
          call,
          "chaining child.on(...) (the result is void here — register each listener as its own statement)",
        );
      }
      const receiver = L.lowerExpr(access.expression);
      const cb = L.lowerExpr(call.arguments[1]!);
      if (cb.type.kind !== "func" || cb.type.params.length > (event === "exit" ? 2 : 1)) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          event === "exit"
            ? "exit listeners with more than two parameters (use (code, signal), (code), or ())"
            : "error listeners with more than one parameter (use (err) or ())",
        );
      }
      if (cb.type.ret.kind !== "void") {
        // `() => 5` IS assignable to a void-returning listener slot; the
        // registry's call ABI is void, so a value-returning closure is
        // fenced instead of silently called wrong.
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          "listeners returning a value (make the callback body a block, or return nothing)",
        );
      }
      const param = cb.type.params[0];
      if (event === "exit") {
        const armsOk =
          param === undefined ||
          (param.kind === "union" &&
            (() => {
              const def = L.unions.get(param.unionId);
              return (
                def?.arms.length === 2 &&
                def.arms[0]!.kind === "f64" &&
                def.arms[1]!.kind === "nullT"
              );
            })());
        if (!armsOk) {
          L.unsupported(
            "SC1090",
            call.arguments[1]!,
            `exit listeners whose parameter is not 'number | null' (got '${L.fmt(param!)}')`,
          );
        }
        // The optional SECOND parameter is Node's signal: the terminating
        // signal's name as `Signals | null` — a string | null union here
        // (the interned adapter builds it at fire time).
        const sigParam = cb.type.params[1];
        const sigOk =
          sigParam === undefined ||
          (sigParam.kind === "union" &&
            (() => {
              const def = L.unions.get(sigParam.unionId);
              return (
                def?.arms.length === 2 &&
                def.arms.some((a) => a.kind === "string") &&
                def.arms.some((a) => a.kind === "nullT")
              );
            })());
        if (!sigOk) {
          L.unsupported(
            "SC1090",
            call.arguments[1]!,
            `exit listeners whose signal parameter is not 'Signals | null' (got '${L.fmt(sigParam!)}')`,
          );
        }
        return { kind: "libCall", fn: "child.onExit", args: [receiver, cb], type: VOID, loc };
      }
      if (param !== undefined && !(param.kind === "object" && param.className === "%Error")) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          `error listeners whose parameter is not 'Error' (got '${L.fmt(param)}')`,
        );
      }
      return { kind: "libCall", fn: "child.onError", args: [receiver, cb], type: VOID, loc };
    }
    // child.kill(signal?) — Node's semantics exactly: the name resolves
    // through Node's signal table (unknown names throw the ERR_UNKNOWN_SIGNAL
    // TypeError), numbers pass through (0 probes), the omitted signal is
    // SIGTERM; true when the signal was sent, false once the child was
    // reaped or never spawned (Node's null-handle answer), and a successful
    // send sets `killed`.
    if (name === "kill") {
      if (call.arguments.length > 1) {
        L.noLowering(`child.kill with ${call.arguments.length} arguments`, call);
      }
      const receiver = L.lowerExpr(access.expression);
      const sigNode = call.arguments[0];
      if (!sigNode) {
        const dflt: IrExpr = { kind: "strLit", value: "SIGTERM", type: STRING, loc };
        return { kind: "libCall", fn: "child.kill", args: [receiver, dflt], type: BOOL, loc };
      }
      const sig = L.lowerExpr(sigNode);
      if (sig.type.kind === "f64") {
        return { kind: "libCall", fn: "child.killNum", args: [receiver, sig], type: BOOL, loc };
      }
      if (sig.type.kind === "string") {
        return { kind: "libCall", fn: "child.kill", args: [receiver, sig], type: BOOL, loc };
      }
      L.noLowering(
        `child.kill with a '${L.fmt(sig.type)}' signal`,
        sigNode,
        "pass a signal name string or number (narrow unions first)",
      );
    }
    // child.unref(): drops the child from the event loop's keep-alive set
    // (the process may exit while the child runs — Node's semantics; the
    // child is still reaped while the loop runs for other reasons).
    if (name === "unref" && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "child.unref", args: [receiver], type: VOID, loc };
    }
    L.noLowering(
      `ChildProcess.${name}`,
      call,
      "on(\"exit\" | \"error\", cb), pid, exitCode, killed, kill(signal?), and unref() are the supported ChildProcess members",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** True when `node` READS child.stdout / child.stderr off a child-kinded
   * receiver — the only expressions in a static program that produce a
   * piped child-output stream. THE ONE answer to "is this child stdio",
   * consulted by the producing site (which mints the childStream IR type)
   * and by the method spoke (which must recognise the receiver even when
   * the checker calls it `stream.Readable`, as @types/node does).
   * Parentheses, `!`, and the `?.` link are transparent. */
  export function isChildStdioAccess(L: Lowerer, node: ts.Expression): boolean {
    let e: ts.Expression = node;
    for (;;) {
      if (ts.isParenthesizedExpression(e)) { e = e.expression; continue; }
      if (ts.isNonNullExpression(e)) { e = e.expression; continue; }
      break;
    }
    if (!ts.isPropertyAccessExpression(e)) return false;
    const name = e.name.text;
    if (name !== "stdout" && name !== "stderr") return false;
    if (L.mapTypeOf(L.typeOf(e.expression))?.kind !== "child") return false;
    return isChildSurfaceMember(L, e);
  }

/** Method calls on piped child-output stream receivers (child.stdout /
   * child.stderr — the childStream kind): on/once("data" | "end").
   * 'data' listeners take zero parameters, `(chunk: Buffer)`, or a
   * `Buffer | string`-union chunk (the ngrok appendOutput shape — the
   * runtime only ever fires Buffers; the compiler-emitted adapter wraps
   * the chunk at the union's Buffer arm); 'end' listeners take none.
   * The result is the receiver (Node's `this`), so `s.on(a).on(b)` and
   * `const r = s.on(a); r === s` work: the emitter answers the receiver +1.
   * Chained receivers (`child.stdout?.on(...)`) ride the optional-chain
   * re-dispatch (chainBlocked). Everything else
   * @types/node declares on Readable fences member-qualified. Null for
   * non-stream receivers.
   *
   * The receiver test is TWO-SOURCED because the two declaration sources
   * disagree about the slot's type. Under the shipped fallback
   * ChildProcess.stdout is NodeJS.ReadableStream, which maps to the
   * childStream kind. Under @types/node it is `stream.Readable`, which now
   * maps to the runtime %Readable class (so real user streams compile) —
   * the type no longer identifies child stdio, so the PRODUCING SYNTAX
   * does: a stdout/stderr read off a child-kinded receiver. Both answers
   * come from isChildStdioAccess, which is also what the producing site
   * uses to mint the childStream IR type. */
  export function lowerChildStreamMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (
      L.mapTypeOf(L.typeOf(access.expression))?.kind !== "childStream" &&
      !isChildStdioAccess(L, access.expression)
    ) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if ((name === "on" || name === "once") && call.arguments.length === 2) {
      const evT = L.typeOf(call.arguments[0]!);
      const event = evT.isStringLiteralType() ? evT.value : null;
      if (event !== "data" && event !== "end") {
        L.noLowering(
          `stream.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
          call.arguments[0]!,
          '"data" and "end" are the supported child-stream events (as literals)',
        );
      }
      const receiver = L.lowerExpr(access.expression);
      const cb = L.lowerExpr(call.arguments[1]!);
      const once: IrExpr = { kind: "boolLit", value: name === "once", type: BOOL, loc };
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" ||
          cb.type.params.length > (event === "data" ? 1 : 0)) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          event === "data"
            ? "data listeners with more than one parameter or a return value (use (chunk) or ())"
            : "end listeners with parameters or a return value (use ())",
        );
      }
      // The result is the receiver only when a value uses it. In statement
      // position (`child.stdout?.on(...)`, where the optional chain wraps the
      // call in `T | undefined`) it stays void, as before.
      const resultT = ts.isExpressionStatement(call.parent) ? VOID : CHILDSTREAM_T;
      if (event === "end") {
        return { kind: "libCall", fn: "stream.onEnd", args: [receiver, cb, once], type: resultT, loc };
      }
      const param = cb.type.params[0];
      const unionOk = (p: IrType): boolean => {
        if (p.kind !== "union") return false;
        const def = L.unions.get(p.unionId);
        return !!def && def.arms.some((a) => a.kind === "bytes" && a.elem === "u8");
      };
      if (param !== undefined && !(param.kind === "bytes" && param.elem === "u8") && !unionOk(param)) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          `data listeners whose parameter is not 'Buffer' (or a Buffer-armed union; got '${L.fmt(param)}')`,
        );
      }
      return { kind: "libCall", fn: "stream.onData", args: [receiver, cb, once], type: resultT, loc };
    }
    L.noLowering(
      `ReadableStream.${name}`,
      call,
      'on/once("data" | "end", cb) are the supported child-stream members',
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** Method calls on first-class process-stream receivers (procStream —
   * a WritableStream-typed value like prefixStream's `output` param):
   * write(data) with one string, dispatched at runtime onto the exact
   * stdout/stderr write paths (the fd IS the value). Everything else
   * @types/node declares on WritableStream fences member-qualified.
   * Null for non-procStream receivers. */
  export function lowerProcStreamMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "procStream") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "write" && call.arguments.length === 1) {
      const receiver = L.lowerExpr(access.expression);
      const data = L.lowerExpr(call.arguments[0]!);
      if (data.type.kind !== "string") {
        L.noLowering(
          `write of '${L.fmt(data.type)}' data on a stream value`,
          call.arguments[0]!,
          "one string is the supported form here — narrow unions first",
        );
      }
      return { kind: "libCall", fn: "procStream.write", args: [receiver, data], type: BOOL, loc };
    }
    L.noLowering(
      `WritableStream.${name}`,
      call,
      "write(data) with one string is the supported stream-value member",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** `fs.watch(path[, options][, listener])` → the fs.watch libCall
   * (scr_watch.c — kqueue EVFILT_VNODE on the opened path; an unopenable
   * path THROWS Node's fs error synchronously, the polling-fallback catch
   * shape). The listener fires with "rename"/"change" and takes zero
   * parameters or the eventType string — the filename parameter has no
   * lowering (kqueue watches the inode, not the directory entry; you
   * watched one path). The options record follows the options-record
   * stance: persistent: true, recursive: false, and encoding: "utf8"
   * state the lowered behavior and are accepted; persistent: false
   * (a watcher that does NOT hold the loop), recursive: true (kqueue
   * watches one inode), signal, and non-utf8 encodings fence by name;
   * undocumented keys drop like Node. An open watcher keeps the loop
   * alive until watcher.close(). */
  export function lowerFsWatchCall(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (expr.arguments.length < 1 || expr.arguments.length > 3 || expr.arguments.some(ts.isSpreadElement)) {
      L.noLowering(
        "fs.watch with this argument shape",
        expr,
        "the supported forms are watch(path[, options][, listener])",
      );
    }
    const hasOptions = expr.arguments.length >= 2 && ts.isObjectLiteralExpression(expr.arguments[1]!);
    if (expr.arguments.length === 3 && !hasOptions) {
      L.noLowering(
        "fs.watch with a non-literal options argument",
        expr.arguments[1]!,
        "pass the options as an object literal: watch(path, { recursive?, persistent?, encoding? }, listener)",
      );
    }
    if (hasOptions) {
      for (const prop of (expr.arguments[1] as ts.ObjectLiteralExpression).properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
          L.noLowering(
            "fs.watch options with computed keys or spreads",
            prop,
            "each option must be a plain `name: value` entry with a literal key",
          );
        }
        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
          L.noLowering(
            "fs.watch options with computed keys",
            prop,
            "each option must be a plain `name: value` entry with a literal key",
          );
        }
        const key = prop.name.text;
        const init = ts.isPropertyAssignment(prop) ? prop.initializer : null;
        if (key === "persistent") {
          // true IS the lowering (an open watcher holds the loop) —
          // stating the default is a no-op; false has no lowering.
          if (init !== null && init.kind === ts.SyntaxKind.TrueKeyword) continue;
          L.noLowering(
            "fs.watch with persistent disabled",
            prop,
            "an open watcher keeps the loop alive until close() — that IS the lowering; " +
              "persistent: false (a watcher the process does not wait for) has no lowering",
          );
        }
        if (key === "recursive") {
          if (init !== null && init.kind === ts.SyntaxKind.FalseKeyword) continue;
          L.noLowering(
            "fs.watch with the recursive option",
            prop,
            "recursive watching has no lowering yet — kqueue watches the one opened path; watch each path",
          );
        }
        if (key === "encoding") {
          const enc = init !== null && ts.isStringLiteralLike(init) ? init.text : null;
          if (enc === "utf8" || enc === "utf-8") continue;
          L.noLowering(
            "fs.watch with a non-utf8 encoding",
            prop,
            "the encoding applies to the filename argument, which has no lowering — utf8 (the default) is accepted",
          );
        }
        if (key === "signal") {
          L.noLowering(
            "fs.watch with an abort signal",
            prop,
            "abortable watchers have no lowering — call watcher.close() instead",
          );
        }
        fenceOrDropOptionKey(
          L, prop, key, "fs.watch", FS_WATCH_DOCUMENTED_OPTIONS,
          "persistent: true, recursive: false, and encoding: \"utf8\" are the accepted options",
        );
        // An undocumented key, dropped like Node drops it.
      }
    }
    const path = L.lowerExprExpecting(expr.arguments[0]!, STRING);
    const args: IrExpr[] = [path];
    const listenerArg = hasOptions
      ? (expr.arguments.length === 3 ? expr.arguments[2]! : null)
      : (expr.arguments.length === 2 ? expr.arguments[1]! : null);
    if (listenerArg !== null) {
      const cb = L.lowerExpr(listenerArg);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 1) {
        L.noLowering(
          "fs.watch with this listener shape",
          listenerArg,
          "the listener takes () or (eventType: string) — the filename parameter has no lowering (you watched one path)",
        );
      }
      const param = cb.type.params[0];
      if (param !== undefined && param.kind !== "string") {
        L.unsupported(
          "SC1090",
          listenerArg,
          `watch listeners whose parameter is not the eventType string (got '${L.fmt(param)}')`,
        );
      }
      args.push(cb);
    }
    return { kind: "libCall", fn: args.length === 2 ? "fs.watchCb" : "fs.watch", args, type: FSWATCHER_T, loc };
  }

/** Method calls on FSWatcher receivers: close() — idempotent, statement
   * position (Node returns void there too). Everything else @types/node
   * declares (ref/unref, the EventEmitter surface) fences member-
   * qualified. Null for non-watcher receivers. */
  export function lowerWatcherMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "fsWatcher") return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if (name === "close" && call.arguments.length === 0) {
      const receiver = L.lowerExpr(access.expression);
      return { kind: "libCall", fn: "watcher.close", args: [receiver], type: VOID, loc };
    }
    L.noLowering(
      `FSWatcher.${name}`,
      call,
      "close() is the supported FSWatcher member",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** `.code` and `.stack` on an error-hierarchy receiver.
   *
   * `.code` is NodeJS.ErrnoException's member (the fallback declares the
   * same shape): the runtime Error's code slot as `string | undefined` —
   * the errno name where a throw site stamped one (fs, exec spawn/timeout,
   * process.kill, the spawn 'error' event), undefined everywhere else.
   *
   * `.stack` is `stack?: string` from lib.es5.d.ts, answered as the header
   * line a zero-frame capture produces — see the measurement at the arm
   * below, which is why the two live in one function on one receiver test.
   *
   * Stdlib provenance required for both (a user class's own `code` or
   * `stack` field takes the ordinary field paths — its declaration is not
   * stdlib). Reads only: writes keep their fence (no compiled program
   * constructs an errno error, and none writes a frame list). Null for
   * non-error receivers and non-stdlib members, so the chain keeps
   * trying. */
  export function lowerErrorCodeProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    // `?.code` re-dispatches through the optional-chain machinery (the
    // mdns `(r.error as ErrnoException | undefined)?.code` idiom): the
    // chain-handled marker means the receiver already narrowed to the
    // non-unit arm and reads as chainRecv below.
    if (expr.questionDotToken && !L.chainHandled.has(expr)) return null;
    const recvT = L.mapTypeOf(L.typeOf(expr.expression));
    if (recvT?.kind !== "object") return null;
    // %DOMException's OWN read surface first: `code` is the WebIDL legacy
    // NUMBER (never the errno string slot), and `cause` reads the options
    // form's stored value (Node's undefined when absent). Both live in
    // runtime slots beyond the ScrError prefix, reached by dedicated
    // libCalls.
    if (recvT.className === "%DOMException" && L.isStdlibMember(expr)) {
      if (expr.name.text === "code") {
        const receiver = L.lowerExpr(expr.expression);
        return { kind: "libCall", fn: "error.domCode", args: [receiver], type: F64, loc: locOf(expr) };
      }
      if (expr.name.text === "cause") {
        const receiver = L.lowerExpr(expr.expression);
        return { kind: "libCall", fn: "error.domCause", args: [receiver], type: DYN, loc: locOf(expr) };
      }
    }
    const member = expr.name.text;
    if (member === "errno" || member === "syscall" || member === "path" || member === "dest" || member === "hostname") {
      let eInfo = L.classes.get(recvT.className) ?? null;
      while (eInfo && eInfo.base) eInfo = eInfo.base;
      if (!eInfo || eInfo.def.name !== "%Error" || !L.isStdlibMember(expr)) return null;
      const eloc = locOf(expr);
      const erecv = L.lowerExpr(expr.expression);
      const ekey: IrExpr = { kind: "strLit", value: member, type: STRING, loc: eloc };
      return { kind: "libCall", fn: "error.ext", args: [erecv, ekey], type: DYN, loc: eloc };
    }
    if (member === "cause") {
      // ES2022 `Error.cause`: the own property the options form stored in
      // the expando bag (the dyn undefined when none was).
      let cInfo = L.classes.get(recvT.className) ?? null;
      while (cInfo && cInfo.base) cInfo = cInfo.base;
      if (!cInfo || cInfo.def.name !== "%Error" || !L.isStdlibMember(expr)) return null;
      const cloc = locOf(expr);
      const crecv = L.lowerExpr(expr.expression);
      return {
        kind: "libCall",
        fn: "error.propGet",
        args: [L.upcastTo(crecv, "%Error"), { kind: "strLit", value: "cause", type: STRING, loc: cloc }],
        type: DYN,
        loc: cloc,
      };
    }
    if (member !== "code" && member !== "stack") return null;
    // Error-rooted classes only — builtin or user subclass (both embed the
    // code slot in their layout prefix).
    let info = L.classes.get(recvT.className) ?? null;
    while (info && info.base) info = info.base;
    if (!info || info.def.name !== "%Error") return null;
    if (!L.isStdlibMember(expr)) return null;
    const loc = locOf(expr);
    const receiver = L.lowerExpr(expr.expression);
    // `.stack` — V8's non-standard stack property, `stack?: string` in
    // lib.es5.d.ts. This runtime captures no frames, and the question the
    // fence used to refuse to answer is: what does a frameless capture
    // answer? MEASURED on node v25.9.0 rather than argued:
    //
    //     Error.stackTraceLimit = 0
    //     new Error("boom").stack   === "Error: boom"
    //     new TypeError("t").stack  === "TypeError: t"
    //     new Error().stack         === "Error"
    //
    // — that is V8's own answer when it captures zero frames, and it is
    // ECMA-262's `Error.prototype.toString` over the same two slots, which
    // is why this needs no new runtime code and no new libCall: it is the
    // `error.toString` the compiler already emits, wrapped into the
    // declared `string | undefined` at its string arm.
    //
    // Why a STRING and not `undefined`, the other type-correct answer:
    // `undefined` differs from Node in TYPE under EVERY configuration of
    // Node, so `e.stack.split("\n")` — a working expression in Node —
    // becomes a TypeError, while `"Error: boom"` is byte-identical to a
    // real Node run under `Error.stackTraceLimit = 0`. That is the same
    // discriminator this project used to REFUSE `Function.prototype
    // .toString`: `[native code]` is a string no Node produces for a user
    // function, so it would be a fabrication; this one Node produces.
    //
    // The named cost, and it is the whole cost: the FRAME LINES are
    // absent, because there are no frames. `typeof`, truthiness, the
    // header line and everything derived from it agree with Node; the
    // line COUNT does not. `surfaces.ts`'s EXISTENCE_REFUSED entry already
    // priced this out loud — "err.stack is scriptc's stack string rather
    // than V8's frame list" — and this is that string.
    //
    // V8 formats the header at FIRST READ and memoises it, so a later
    // `e.name = "X"` or `e.message = "y"` does not change a later read.
    // THAT IS MATCHED HERE, through the `%stack` memo slot, and the text
    // this replaces said it did not need to be: "Unreachable here — a
    // write to an error's `.name` has no lowering (the fence stands), so
    // no compiled program can observe the difference."
    //
    // The precondition was FALSE, and not subtly: `name` and `message` are
    // exactly %Error's two declared fields (registerBuiltinErrorClasses),
    // so both writes resolve a fieldTarget and lower through the ordinary
    // field route. MEASURED on the parent commit: a four-statement program
    // that reads `.stack`, assigns `.name`, and reads `.stack` again
    // compiles with ZERO fences, and the binary printed "Error: boom" then
    // "Renamed: boom" where node v22.18.0 and v25.9.0 both print
    // "Error: boom" twice. A `message` write diverged the same way and the
    // old text did not mention it at all.
    //
    // So the read goes through error.stack rather than error.toString: it
    // fills the slot on the first read and answers from it afterwards.
    // `toString` keeps recomputing, because node recomputes IT -- the same
    // program's `e.toString()` answers "Renamed: boom".
    if (member === "stack") {
      const t = L.envValueType();
      if (t.kind !== "union") throw new Error("lowerer bug: envValueType is not a union");
      const strTag = (L.unions.get(t.unionId)?.arms ?? []).findIndex((a) => a.kind === "string");
      if (strTag < 0) throw new Error("lowerer bug: the 'string | undefined' union has no string arm");
      return {
        kind: "unionWrap",
        unionId: t.unionId,
        tag: strTag,
        value: { kind: "libCall", fn: "error.stack", args: [L.upcastTo(receiver, "%Error")], type: STRING, loc },
        type: t,
        loc,
      };
    }
    // A program Error subclass that DECLARES `code` (pg-protocol's DatabaseError) keeps it in the instance's
    // field, not in the runtime error's code cell: the keyed read reaches the field first, then the cell.
    for (const info of L.classes.values()) {
      if (info.decl === null || !info.def.fields.some((f) => f.name === "code") || !L.isSubclassOf(info.def.name, "%Error")) continue;
      const boxed = L.coerceToExpected(receiver, DYN);
      if (boxed.type.kind !== "dyn") break;
      return {
        kind: "dynCheck",
        value: { kind: "dynKeyGet", key: { kind: "strLit", value: "code", type: STRING, loc }, value: boxed, type: DYN, loc },
        type: L.envValueType(),
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "error.code",
      args: [receiver],
      type: L.envValueType(),
      loc,
    };
  }

/** `Error.prototype` as a VALUE — the process singleton standing for
   * %Error.prototype% (`dyn.errorProto`).
   *
   * The whole population in protobufjs's shipped bundle is ONE site, and
   * it is the reason this exists: `util.newError` spells a custom error
   * type as
   *
   *     CustomError.prototype = Object.create(Error.prototype, { … })
   *
   * and `Object.create`'s prototype argument has to be a real dyn OBJ for
   * the [[Prototype]] link to exist at all. It is the only prototype
   * object of a standard-library constructor this compiler holds, and it
   * is held by NAME rather than by an `ErrorConstructor` surface: `Error`
   * in a value position stays the SC2020 lib fence, because there is no
   * function object behind it here (`new Error(...)` compiles to a
   * runtime error object, not a call through a function box).
   *
   * Everything else on the `Error` global — captureStackTrace,
   * stackTraceLimit, `Error` itself as a value — keeps its fence. So does
   * this member under --dynamic, where the engine owns the real one and a
   * second, static, `Error.prototype` would be a DIFFERENT object from
   * the one every engine-side value is linked to.
   *
   * The prototype objects of the SUBCLASS constructors (TypeError,
   * RangeError, …) are deliberately NOT claimed: each would need its own
   * singleton linked to this one, and none occurs. They fence by name.
   *
   * Null for every other receiver, so the property chain keeps trying. */
  export function lowerErrorPrototypeProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (L.dynamic) return null;
    if (L.stdlibGlobalMember(expr, "Error") !== "prototype") return null;
    return { kind: "libCall", fn: "dyn.errorProto", args: [], type: DYN, loc: locOf(expr) };
  }

/** `Uint8Array.prototype` as a VALUE — the process singleton
   * (`dyn.u8Proto`), the same object `Uint8Array`'s own `prototype` is
   * pinned to.
   *
   * The spelling that MATTERS in protobufjs is not this one: the bundle
   * reads `util.Array.prototype.subarray`, through a property, so the
   * access is a runtime dyn keyed read and never reaches a lowering at
   * all. This claims the STATIC spelling so the two cannot answer
   * different objects — `Uint8Array.prototype === Uint8Array.prototype`,
   * and an instance's [[Prototype]] link, both read identity.
   *
   * The other members of the `Uint8Array` global (`BYTES_PER_ELEMENT`,
   * `from`, `of`) keep their fences; the value `Uint8Array` itself is the
   * identifier chokepoint's business, and in a TypeScript source it stays
   * SC2020 while this member lowers — exactly the split `Error.prototype`
   * has. Under --dynamic the engine owns the real one.
   *
   * Null for every other receiver, so the property chain keeps trying. */
  export function lowerUint8ArrayPrototypeProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (L.dynamic) return null;
    if (L.stdlibGlobalMember(expr, "Uint8Array") !== "prototype") return null;
    return { kind: "libCall", fn: "dyn.u8Proto", args: [], type: DYN, loc: locOf(expr) };
  }

/** `Uint8Array.from` / `Uint8Array.of` as VALUES — the two process
   * singleton function objects, the same boxes a keyed read off the
   * constructor answers.
   *
   * This is the spelling protobufjs actually writes, and unlike
   * `.prototype` it is written STATICALLY:
   *
   *   util._Buffer_from = Buffer.from !== Uint8Array.from && Buffer.from
   *                    || function (value, encoding) { … };
   *
   * The read is the whole of the use — the value is only ever compared —
   * but it could not be read at all: tsc types
   * `Uint8ArrayConstructor.from` as a generic callable member, so
   * lowerFieldRead's object-literal-method rule claimed it with SC1090
   * before the identifier chokepoint's singleton could be reached. That
   * trap sat in the NOT-TAKEN arm of a conditional (`util.Buffer` is null
   * in a compiled program — there is no Buffer object for the feature
   * test to find), and the poison widened over the whole statement, so
   * `util._configure()` threw where Node runs it and assigns null.
   *
   * Only `from` and `of` — every other member of the `Uint8Array` global
   * keeps its fence, and in a TypeScript source a CALL through either
   * keeps its own SC2020 (the static call has no lowering; this is the
   * value). Null for every other receiver and member, so the property
   * chain keeps trying. */
  export function lowerUint8ArrayStaticProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.questionDotToken) return null;
    if (L.dynamic) return null;
    const member = L.stdlibGlobalMember(expr, "Uint8Array");
    if (member !== "from" && member !== "of") return null;
    return {
      kind: "libCall",
      fn: member === "from" ? "dyn.u8From" : "dyn.u8Of",
      args: [],
      type: DYN,
      loc: locOf(expr),
    };
  }

/** `JSON.parse` / `JSON.stringify` referenced without a call: rejected
   * specifically, like process methods as values. Null for non-JSON
   * receivers (the property chain keeps trying other lowerings). */
  export function lowerJsonProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    const member = L.stdlibGlobalMember(expr, "JSON");
    if (member === null) return null;
    // `JSON.parse` taken as a VALUE (pg-types registers `JSON.parse` and
    // `JSON.parse.bind(JSON)` as its json parsers): the interned zero-capture
    // closure whose body IS the one-argument call form's json.parse. The
    // reviver form stays fenced where it is spelled as a call.
    if (member === "parse" && !L.dynamic) {
      const loc = locOf(expr);
      const name = "%json.parse.value";
      const fnT = funcOf([STRING], DYN);
      if (!L.liftedFns.some((f) => f.name === name)) {
        const text: IrExpr = { kind: "varRef", localId: "text.0", type: STRING, loc };
        L.liftedFns.push({
          name,
          params: [{ localId: "text.0", name: "text", type: STRING }],
          returnType: DYN,
          locals: [{ id: "text.0", name: "text", type: STRING, mutable: false }],
          body: [{ kind: "return", value: { kind: "libCall", fn: "json.parse", args: [text], type: DYN, loc }, loc }],
          loc,
        });
      }
      return { kind: "closure", fnName: name, captures: [], type: fnT, loc };
    }
    // JSON.stringify as a VALUE: the DYN-signature form (lower-fnvalue.ts).
    if (member === "stringify" && !L.dynamic) return dynBuiltinFnValueOf(L, "JSON.stringify", locOf(expr));
    L.unsupported("SC1090", expr, `JSON methods as values (call '${member}' directly)`);
  }

/** `constants.X_OK` where `constants` is a named fs import: the access-
   * mode bits bake as number literals (POSIX values — Node's own on the
   * supported hosts). Other fs.constants members (COPYFILE_*, O_*) fence
   * by name. Null for non-fs-constants receivers. */
  export function lowerFsConstantsProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (!ts.isIdentifier(expr.expression)) return null;
    const bi = L.builtinImportOf(expr.expression);
    if (!bi || bi.module !== "fs" || bi.member !== "constants") return null;
    const MODES: Record<string, number | undefined> = { F_OK: 0, X_OK: 1, W_OK: 2, R_OK: 4 };
    const value = own(MODES, expr.name.text);
    if (value === undefined) {
      L.noLowering(
        `fs.constants.${expr.name.text}`,
        expr,
        "F_OK, R_OK, W_OK, and X_OK are the lowered constants",
      );
    }
    return { kind: "numLit", value, type: F64, loc: locOf(expr) };
  }

/** `process.stdin/stdout/stderr.isTTY` → isatty(3) on the stream's fd
   * (a REAL boolean: Node's non-TTY streams expose `undefined` here — the
   * documented divergence; truthiness tests, the actual usage, agree), and
   * `process.stdout/stderr.columns` → ioctl(TIOCGWINSZ) on the fd, with
   * Node's non-TTY answer intact: the read is `number | undefined` and a
   * non-TTY (or ioctl-refusing) stream yields the undefined arm. The
   * receiver match sees through parens and as-casts to the SYMBOL —
   * `(process.stderr as typeof process.stderr & { columns?: number })
   * .columns` is the wild widening pattern (@types/node declares a plain
   * `number`, so honest code casts the undefined possibility back in), and
   * the cast changes the expression's TYPE, never the value. columns sites
   * whose checker type does NOT admit undefined are fenced with that exact
   * fix instead of lowering to a lie. Null for anything else, so the
   * property chain keeps trying. */
  export function lowerProcessStreamProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    const member = expr.name.text;
    if (member !== "isTTY" && member !== "columns" && member !== "fd") return null;
    let recv: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(recv) || ts.isAsExpression(recv) || ts.isTypeAssertion(recv)) recv = recv.expression;
    if (!ts.isPropertyAccessExpression(recv)) return null;
    const stream = L.stdlibGlobalMember(recv, "process");
    if (stream !== "stdin" && stream !== "stdout" && stream !== "stderr") return null;
    const loc = locOf(expr);
    // process.stdin/stdout/stderr.fd: Node's standard descriptors, 0/1/2, a
    // constant read (the same fd literal the isTTY read below asks isatty(3) about).
    if (member === "fd") {
      return { kind: "numLit", value: stream === "stdin" ? 0 : stream === "stdout" ? 1 : 2, type: F64, loc };
    }
    const fd: IrExpr = {
      kind: "numLit",
      value: stream === "stdin" ? 0 : stream === "stdout" ? 1 : 2,
      type: F64,
      loc,
    };
    if (member === "isTTY") {
      return { kind: "libCall", fn: "process.isTTY", args: [fd], type: BOOL, loc };
    }
    if (stream === "stdin") return null; // no columns on a ReadStream — generic fences apply
    const declared = L.mapTypeOf(L.typeOf(expr));
    const want = L.withUndefinedArm(F64);
    // JS files skip the annotation fence: there is no annotation to fix —
    // the read IS Node's `number | undefined` and lowers to exactly that
    // (commander's `isTTY ? columns : undefined` help-width probes).
    if ((!declared || typeKey(declared) !== typeKey(want)) && !isJsSourceFile(expr.getSourceFile())) {
      L.noLowering(
        `process.${stream}.columns as a plain number`,
        expr,
        "on a non-TTY stream Node's .columns is undefined — type the read to admit it: " +
          `(process.${stream} as typeof process.${stream} & { columns?: number }).columns`,
      );
    }
    return { kind: "libCall", fn: "process.columns", args: [fd], type: want, loc };
  }

/** The WriteStream state reads on a first-class process-stream value
   * (procStream: process.stdout/stderr, or a variable holding one, typed
   * `WriteStream & { fd: 1 | 2 }` by @types/node). Each value is the one
   * Node answers on EVERY stdio kind it can be (pipe, file, TTY), measured
   * on $NODE_CI v24.15.0, and each stays constant across the whole
   * supported surface: the only writes are the static/dyn write (a
   * synchronous write(2), so nothing ever queues) and nothing can end,
   * destroy or cork the stream. The runtime twin is scr_ps_dynh_get
   * (scr_proc_dyn.c), so the typed and dynamic reads agree.
   *
   * NOT here, on purpose: writableHighWaterMark (65536 on Linux for pipe,
   * file and TTY, but 16384 on Windows: it depends on the platform, so it keeps
   * its fence rather than a constant), writableLength and writableNeedDrain. Node's
   * pipe stdout queues what the kernel does not take at once (a 1 MiB
   * write leaves writableLength 1048576 and writableNeedDrain true), so a
   * constant would be a silent divergence; they keep their SC2020 / SC1090
   * fences. writableAborted and errored are unlowered for the same kind of
   * reason (writableAborted is undefined on a pipe and false on a file). */
  const PROC_STREAM_STATE_BOOL: ReadonlyMap<string, boolean> = new Map([
    ["writable", true],
    ["writableEnded", false],
    ["writableFinished", false],
    ["writableObjectMode", false],
    ["destroyed", false],
    ["closed", false],
  ]);
  const PROC_STREAM_STATE_NUM: ReadonlyMap<string, number> = new Map([
    ["writableCorked", 0],
  ]);

  export function lowerProcStreamStateProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    const name = expr.name.text;
    const isBool = PROC_STREAM_STATE_BOOL.has(name);
    const num = PROC_STREAM_STATE_NUM.get(name);
    if (!isBool && num === undefined) return null;
    if (L.chainBlocked(expr)) return null;
    if (L.mapTypeOf(L.typeOf(expr.expression))?.kind !== "procStream") return null;
    if (!L.isStdlibMember(expr)) return null;
    const loc = locOf(expr);
    const value: IrExpr = isBool
      ? { kind: "boolLit", value: PROC_STREAM_STATE_BOOL.get(name)!, type: BOOL, loc }
      : { kind: "numLit", value: num!, type: F64, loc };
    // The receiver is evaluated for its side effects, as the read would be.
    const recv = L.lowerExpr(expr.expression);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: recv, loc }],
      result: value,
      type: value.type,
      loc,
    };
  }

/** `process.versions.node` / `.openssl` in ANY spelling the access chain
   * admits: the plain one, `process?.versions?.node`, and the read off a
   * SNAPSHOT alias (`const p = (globalThis as ...).process` — zapo's
   * `resolveSocketRuntime` writes it that way, and stdlibGlobalNameOf
   * resolves the alias and peels the cast).
   *
   * The optional links are accepted rather than fenced because neither can
   * short-circuit: the process global is always present in a compiled
   * binary and its `versions` is always an object, so every spelling names
   * the same value. That is the `require.main?.filename` stance — the
   * checker types the chain `string | undefined`, the value is a
   * compile-time string — and it is why lower-exprs claims this shape
   * BEFORE the optional-chain gate: the guard the gate would build wants
   * `process.versions` as a standalone value, which has no lowering of its
   * own and would fence a chain whose result is already known.
   *
   * The answer itself is unchanged and pre-decided: there is no Node under
   * the binary, so the honest string is the runtime's own Node
   * compatibility target (divergence 60, the execPath stance).
   * versions.openssl answers the compat target's string for the same
   * reason — Boolean(versions.openssl) is Node's own "is crypto available"
   * probe, and the crypto module exists here. Other versions members
   * (v8, ...) name components that do not exist and keep the member
   * fence. */
  export function processVersionsMember(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (expr.name.text !== "node" && expr.name.text !== "openssl") return null;
    const recv = expr.expression;
    if (!ts.isPropertyAccessExpression(recv) || recv.name.text !== "versions") return null;
    if (!L.isStdlibGlobal(recv.expression, "process")) return null;
    const fn = expr.name.text === "node" ? "process.versionsNode" : "process.versionsOpenssl";
    return { kind: "libCall", fn, args: [], type: STRING, loc: locOf(expr) };
  }

/** `process.argv` / `process.platform` / `process.pid` property READS
   * lower to zero-arg libCalls (argv returns +1 on one interned array —
   * identity and mutation semantics match Node's stable process.argv).
   * `process.env` as a WHOLE value lowers to a fresh SNAPSHOT record —
   * `{ [k: string]: string | undefined }` built over environ by the
   * interned %env.snapshot helper: `{ ...process.env }`, Object.keys, and
   * spawn-env flows all snapshot at the read, exactly what Node's own
   * spread does (and nothing in a compiled program mutates environ between
   * a snapshot and its use except process.env writes, which precede the
   * read in source order). Method members referenced without a call are
   * rejected specifically. Null for non-process receivers (the chain keeps
   * trying other property lowerings). */
  /** The `navigator` global (Node 21+): userAgent, platform, language,
   * languages, hardwareConcurrency. `language` is the default-locale read
   * `Intl.DateTimeFormat().resolvedOptions().locale` already is (Node derives
   * it from ICU's default), `languages` is the one-element array of it, and the
   * other three are runtime reads (scr_navigator_*). Null for other receivers;
   * any other member keeps the generic fence. */
  export function lowerNavigatorProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr) || !L.isStdlibGlobal(expr.expression, "navigator")) return null;
    const loc = locOf(expr);
    switch (expr.name.text) {
      case "userAgent":
        return { kind: "libCall", fn: "navigator.userAgent", args: [], type: STRING, loc };
      case "platform":
        return { kind: "libCall", fn: "navigator.platform", args: [], type: STRING, loc };
      case "hardwareConcurrency":
        return { kind: "libCall", fn: "navigator.hardwareConcurrency", args: [], type: F64, loc };
      case "language":
        return { kind: "libCall", fn: "intl.defaultLocale", args: [], type: STRING, loc };
      case "languages":
        return {
          kind: "arrayLit",
          elems: [{ kind: "libCall", fn: "intl.defaultLocale", args: [], type: STRING, loc }],
          type: arrayOf(STRING),
          loc,
        };
      default:
        return null;
    }
  }

  export function lowerProcessProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    // process.versions.node / .openssl — the ONE lowered member family of
    // process.versions, in every spelling of the chain (see
    // processVersionsMember, which lower-exprs also reads for the optional
    // spellings, before the optional-chain gate).
    {
      const v = processVersionsMember(L, expr);
      if (v) return v;
    }
    // Every OTHER member of `process.versions`, in one rule, because the
    // container is about to have a value in JavaScript sources (below) and
    // a member the container answers quietly is a member this file no
    // longer gets to leave unsaid. The test is the DECLARATION, and it is
    // the honest one:
    //
    //  - a component the surface in play DECLARES, that nothing above
    //    answered (v8, uv, zlib, ares, modules, http_parser under
    //    @types/node) — Node ALWAYS has it and this binary links none of
    //    it, so it refuses by NAME. It used to refuse at the container,
    //    which said less.
    //  - anything the surface does NOT declare — versions.electron
    //    (commander's Electron probe), versions.icu, and the other-runtime
    //    probes below — is ABSENT, and absent is a real answer: it is what
    //    Node itself returns for a component it did not compile in, and it
    //    is already what versions.bun/.deno answer. The fallback ambient
    //    declares exactly the three a compiled binary can have, so under it
    //    a read of anything else is asking after something the surface
    //    itself says is not there.
    //
    // Written out rather than routed through stdlibMemberFence, whose
    // first rule stands down for a receiver that maps to the checked-
    // dynamic tree — which this one does, and which is precisely the case
    // that needs the refusal once the container has a value.
    {
      const recv = expr.expression;
      const name = expr.name.text;
      if (
        ts.isPropertyAccessExpression(recv) &&
        recv.name.text === "versions" &&
        L.isStdlibGlobal(recv.expression, "process")
      ) {
        // Resolved off the RECEIVER'S TYPE, never off the access:
        // getSymbolAtLocation answers @types/node's `Dict<string>` INDEX
        // SIGNATURE for an undeclared key, which would fence
        // versions.electron — the one read this rule most needs to let
        // through. getPropertyOfType answers declared members only, which
        // is the question being asked.
        const sym = L.checker.getPropertyOfType(L.typeOf(recv), name);
        // `sqlite` is the one DECLARED component with a decided answer:
        // the fallback ambient declares it optional precisely to say a
        // compiled binary has no SQLite component, so it reads absent
        // instead of refusing.
        if (name !== "sqlite" && L.isStdlibSymbol(sym ?? undefined)) {
          L.noLowering(
            `process.versions.${name}`,
            expr,
            "a compiled binary links no such component — process.versions.node and .openssl are the " +
              "two that answer (both report the runtime's Node compatibility target)",
            sym,
          );
        }
        return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
      }
    }
    // The capability-probe members that honestly DON'T EXIST in a
    // compiled binary — each reads undefined (their declared types carry
    // the undefined arm), so feature probes take their documented
    // fallbacks: no gyp build config (process.config.variables.* — no ICU,
    // no QUIC — and process.config.target_defaults), no feature flags
    // (process.features.* — no inspector, not a debug build).
    if (!expr.questionDotToken && ts.isPropertyAccessExpression(expr.expression)) {
      const container = L.stdlibGlobalMember(expr.expression, "process");
      if (container === "features") {
        return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
      }
      if (container === "config" && (expr.name.text === "variables" || expr.name.text === "target_defaults")) {
        // `target_defaults` reads undefined directly. `variables` only
        // appears as the receiver of a member read — that OUTER access is
        // the undefined answer (below); a bare `variables` value fences.
        if (expr.name.text === "target_defaults") {
          return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
        }
      }
      // process.config.variables.<name> — the full chain.
      if (
        ts.isPropertyAccessExpression(expr.expression.expression) &&
        expr.expression.name.text === "variables" &&
        L.stdlibGlobalMember(expr.expression.expression, "process") === "config"
      ) {
        return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
      }
    }
    const member = L.stdlibGlobalMember(expr, "process");
    if (member === null) return null;
    const loc = locOf(expr);
    if (member === "argv") {
      return { kind: "libCall", fn: "process.argv", args: [], type: arrayOf(STRING), loc };
    }
    // process.exitCode: Node's int32 slot, undefined until assigned. The
    // runtime answers a dyn (the number or undefined); a typed read
    // (`number | string | undefined` under @types/node) crosses the
    // validated dyn boundary like every other dyn-to-static read.
    // `process.nextTick` as a VALUE (`options.callback || process.nextTick`): a variadic function `(callback, ...args)` over the
    // checked-dynamic tick scheduler, which validates the callback and calls it with the trailing arguments on the next tick.
    if (member === "nextTick" && !L.dynamic) {
      const name = "%builtin.process.nextTick.value";
      const ft: IrType = { kind: "func", params: [DYN], ret: VOID, rest: true };
      if (!L.liftedFns.some((f) => f.name === name)) {
        L.liftedFns.push({
          name,
          jsName: "nextTick",
          valueCode: 4,
          params: [{ localId: "cb.0", name: "cb", type: DYN }, { localId: "pk.0", name: "pk", type: DYN }],
          returnType: VOID,
          locals: [{ id: "cb.0", name: "cb", type: DYN, mutable: false }, { id: "pk.0", name: "pk", type: DYN, mutable: false }],
          body: [{
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "process.nextTickDyn", args: [{ kind: "varRef", localId: "cb.0", type: DYN, loc }, { kind: "varRef", localId: "pk.0", type: DYN, loc }], type: VOID, loc },
            loc,
          }],
          loc,
        });
      }
      return { kind: "closure", fnName: name, captures: [], type: ft, loc };
    }
    // process.noDeprecation / throwDeprecation / traceDeprecation: plain writable slots (any value), read back as stored.
    const depFlag = member === "noDeprecation" ? 0 : member === "throwDeprecation" ? 1 : member === "traceDeprecation" ? 2 : -1;
    if (depFlag >= 0) {
      const raw: IrExpr = { kind: "libCall", fn: "process.depFlagGet", args: [{ kind: "numLit", value: depFlag, type: F64, loc }], type: DYN, loc };
      const want = L.mapTypeOf(L.typeOf(expr));
      return want !== null && want.kind !== "dyn" ? L.coerceToExpected(raw, want) : raw;
    }
    if (member === "exitCode") {
      const raw: IrExpr = { kind: "libCall", fn: "process.exitCodeGet", args: [], type: DYN, loc };
      const want = L.mapTypeOf(L.typeOf(expr));
      return want !== null && want.kind !== "dyn" ? L.coerceToExpected(raw, want) : raw;
    }
    // `process.versions` as a STANDALONE value, in a JavaScript source.
    //
    // The runtime-detection idiom reads the CONTAINER one link before the
    // member that already lowers — protobufjs's util.isNode is
    // `Boolean(typeof global !== "undefined" && global && global.process &&
    // global.process.versions && global.process.versions.node)`, and every
    // link of that chain is a value the compiled binary knows. There IS an
    // object there: "the process global is always present in a compiled
    // binary and its versions is always an object" is the same fact
    // processVersionsMember's optional links already rest on, and stating
    // it as a fence was the gap — the chain died on the container while
    // the member it guards was a compile-time string.
    //
    // The object carries exactly the components that EXIST: node and
    // openssl, from the same two constant libCalls the direct member reads
    // answer with. Everything else is ABSENT, which is what a component
    // that is not in the build should read as, and what the sqlite/bun/deno
    // probes already answer — while the DECLARED components keep the loud
    // refusal, above, so no read of a missing one turns quiet.
    //
    // JavaScript sources only — the identity-token rule's split, for the
    // same reason. A TypeScript read is typed `NodeJS.ProcessVersions`,
    // eight declared string members of which this value has two; it cannot
    // inhabit that slot without inventing the other six, so it keeps the
    // SC2020 fence there and the fix is to read the member directly.
    //
    // In the JS lane that same arithmetic is not a fence but a CHECK, and
    // it already exists: binding the container into a slot declared
    // `ProcessVersions` runs the checked-dynamic boundary check, which
    // throws naming the first component the binary does not link
    // ("expected string at $.ares"). That is the loud answer, at the line
    // that demanded the component, and it costs the probes nothing — a
    // truthiness chain and a member read cross no typed boundary.
    if (member === "versions" && isJsSourceFile(expr.getSourceFile())) {
      const component = (name: string, fn: IrLibFn) => ({
        key: { kind: "strLit" as const, value: name, type: STRING, loc },
        value: {
          kind: "dynFrom" as const,
          value: { kind: "libCall" as const, fn, args: [], type: STRING, loc },
          type: DYN,
          loc,
        },
      });
      return {
        kind: "dynObjLit",
        fields: [component("node", "process.versionsNode"), component("openssl", "process.versionsOpenssl")],
        type: DYN,
        loc,
      };
    }
    // process.execArgv: the extra CLI arguments Node itself consumed — a
    // compiled binary consumed none, so the honest answer is a fresh [].
    if (member === "execArgv") {
      return { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
    }
    // process._exiting — the runtime's exit-sequence flag (true while
    // 'exit' listeners run), Node's own undocumented member.
    if (member === "_exiting") {
      return { kind: "libCall", fn: "process.exiting", args: [], type: BOOL, loc };
    }
    if (member === "platform") {
      return { kind: "libCall", fn: "process.platform", args: [], type: STRING, loc };
    }
    // process.version: "v" + process.versions.node, the same compatibility
    // target (SEMANTICS.md divergence 60).
    if (member === "version") {
      return { kind: "libCall", fn: "process.version", args: [], type: STRING, loc };
    }

    // process.domain: null (Node's bootstrap defines it as null; the domain
    // module sets it only while a domain is entered). That module has no
    // lowering (a program naming it is refused at its import), so in a
    // compiled binary the slot is always null — the probe
    // `if (process.domain && cb)` pg's Query runs per construction.
    if (member === "domain") {
      return { kind: "unitLit", unit: "null", type: NULL_T, loc };
    }
    // process.arch: the compiled binary's OWN architecture ("arm64",
    // "x64") — the same answer Node gives for its own build on the same
    // machine.
    if (member === "arch") {
      return { kind: "libCall", fn: "process.arch", args: [], type: STRING, loc };
    }
    if (member === "pid") {
      return { kind: "libCall", fn: "process.pid", args: [], type: F64, loc };
    }
    // process.execPath: the compiled binary's own resolved absolute path —
    // the honest answer where Node's is the node executable's (SEMANTICS.md
    // divergence 12, the argv[0]/argv[1] precedent).
    if (member === "execPath") {
      return { kind: "libCall", fn: "process.execPath", args: [], type: STRING, loc };
    }
    if (member === "env") {
      const mapped = L.mapTypeOf(L.typeOf(expr));
      if (mapped?.kind === "record") {
        const helper = L.envSnapshotHelper(mapped.shapeId, loc);
        if (helper !== null) {
          return { kind: "call", callee: helper, args: [], type: mapped, loc };
        }
      }
      L.unsupported(
        "SC1090",
        expr,
        "process.env as a value of this type (read one variable: process.env.NAME or process.env[name])",
      );
    }
    if (member === "exit" || member === "cwd" || member === "getuid" || member === "kill") {
      L.unsupported("SC1090", expr, `process methods as values (call '${member}' directly)`);
    }
    // process.stdout / process.stderr as first-class VALUES (flowing into
    // a `NodeJS.WritableStream` slot — the prefixStream idiom): the
    // procStream scalar, minted as the stream's fd. Member reads
    // (`process.stdout.isTTY`, `.write(...)`) never reach here — their
    // OUTER expressions dispatch first.
    if (member === "stdout" || member === "stderr") {
      return { kind: "numLit", value: member === "stdout" ? 1 : 2, type: PROCSTREAM_T, loc };
    }
    // Other members: type errors under the fallback declarations; with
    // @types/node they typecheck and fall through to stdlibMemberFence
    // (SC2020 naming process.<member>, with the console.log hint for
    // stdout/stderr).
    return null;
  }

/** True iff `node` is THE ambient `process.env` object itself (the
   * receiver of an env read). */
  export function isProcessEnv(L: Lowerer, node: ts.Expression): boolean {
    return ts.isPropertyAccessExpression(node) && L.stdlibGlobalMember(node, "process") === "env";
  }

/** The interned `string | undefined` union — the type every env read
   * produces (withUndefinedArm interns [string, undefined] in canonical
   * order, so the string arm's tag is 0 and the undefined arm's is 1,
   * program-wide). */
  export function envValueType(L: Lowerer): IrType {
    return L.withUndefinedArm(STRING);
  }

/** `os.networkInterfaces()` — getifaddrs(3) behind Node's exact result
   * type. The libCall's type is the CALL SITE's mapped
   * `NodeJS.Dict<NetworkInterfaceInfo[]>`: a pure index-signature record
   * whose value is `Info[] | undefined`, Info the two-record union
   * @types/node declares (IPv4: `scopeid?: number` — the undefined-armed
   * union — and IPv6: `scopeid: number`; family literal types collapse to
   * string in both). The emitter derives every shape/union/tag from that
   * type, so the structure is verified HERE and anything else (an older
   * @types/node, a user alias reshaping the result) fences honestly. Key
   * and row order follow getifaddrs enumeration — Node itself guarantees
   * no order (compare structurally). */
/** `fs.createReadStream(path, options)` / `createWriteStream(path, options)`
   * — the option surface, over the same fs-backed Readable/Writable the
   * path-only pair builds.
   *
   * THE OPTIONS MUST BE AN OBJECT LITERAL, and that is the whole safety
   * argument rather than a convenience: the runtime call has one fixed
   * shape whose absent members are sentinels, so the compiler has to know
   * every key the program wrote. Handed an opaque options VALUE it would
   * have to either ignore the keys it cannot see or invent them, and
   * `{ flags: "a" }` silently ignored TRUNCATES a file the caller meant to
   * append to — a wrong answer no trap census can see. A non-literal
   * fences.
   *
   * Each lowered member is checked at its own use site, so a wrong TYPE is
   * a fence rather than a coercion, and the two byte-range members are
   * spelled out in the runtime (`end` is INCLUSIVE and is spent against
   * bytes delivered): an off-by-one there is the same class of invisible
   * wrong answer as the append case.
   *
   * `fd`, `signal` and `fs` are documented keys that do NOT lower and
   * fence BY NAME. Undocumented keys drop exactly as Node drops them (the
   * options-record stance) — including `end` on a write stream, which
   * WriteStream's constructor genuinely never reads.
   *
   * Null when this is not the lowerable shape (a non-string path), which
   * leaves the historical arity fence exactly where it was. */
  export function lowerFsCreateStreamOptsCall(L: Lowerer, call: ts.CallExpression,
    member: string, loc: SrcLoc,): IrExpr | null {
    const read = member === "createReadStream";
    const pathNode = call.arguments[0]!;
    if (ts.isSpreadElement(pathNode)) return null;
    if (L.mapTypeOf(L.typeOf(pathNode))?.kind !== "string") return null;
    const optsNode = call.arguments[1]!;
    // The explicit-undefined spelling IS the path-only call; the table row
    // already lowers it, so hand it back rather than claiming it here.
    if (ts.isIdentifier(optsNode) && optsNode.text === "undefined") return null;
    // Node's SECOND spelling of the same thing: a bare encoding string is
    // `{ encoding }` and nothing else (createReadStream(path, "utf8")).
    // It folds through the same bufEncoding gate, so an unknown spelling
    // fences by name rather than reaching the runtime.
    if (!ts.isObjectLiteralExpression(optsNode)) {
      if (L.mapTypeOf(L.typeOf(optsNode))?.kind === "string") {
        const canon = bufEncoding(L, `${member} encoding`, optsNode);
        if (!read && canon !== "utf8") {
          L.noLowering(
            `createWriteStream with the '${canon}' encoding`,
            optsNode,
            "utf8 is the write side's default and the only lowered spelling; encode the bytes yourself and write a Buffer",
          );
        }
        return {
          kind: "libCall",
          fn: read ? "fs.readStreamOpts" : "fs.writeStreamOpts",
          args: [
            L.lowerExprExpecting(pathNode, STRING),
            { kind: "strLit", value: "", type: STRING, loc },
            { kind: "strLit", value: canon, type: STRING, loc },
            { kind: "numLit", value: 0, type: F64, loc },
            { kind: "numLit", value: 0, type: F64, loc },
            { kind: "numLit", value: 0, type: F64, loc },
            { kind: "numLit", value: 0, type: F64, loc },
            { kind: "numLit", value: 0, type: F64, loc }, // present: nothing but the encoding
            { kind: "boolLit", value: true, type: BOOL, loc },
            { kind: "boolLit", value: true, type: BOOL, loc },
          ],
          type: { kind: "object", className: read ? "%Readable" : "%Writable" },
          loc,
        };
      }
      L.noLowering(
        `${member} with a non-literal options argument`,
        optsNode,
        "pass the options inline so each member can be checked: createReadStream(path, { start: 0, end: 9 }) — an opaque options value would hide a 'flags' this compiler must not guess at",
      );
    }
    const num = (v: number): IrExpr => ({ kind: "numLit", value: v, type: F64, loc });
    const str = (v: string): IrExpr => ({ kind: "strLit", value: v, type: STRING, loc });
    const bool = (v: boolean): IrExpr => ({ kind: "boolLit", value: v, type: BOOL, loc });
    // WHICH members the literal wrote travels as a BITMASK, not as
    // sentinel VALUES. A sentinel cannot carry it: `{ start: NaN }` and
    // `{ flags: "" }` are programs a user can write, and Node answers both
    // by name (ERR_OUT_OF_RANGE "must be an integer. Received NaN";
    // "The argument 'flags' is invalid. Received ''"). Reading either as
    // "absent" would be a silent wrong answer — the first draft did
    // exactly that, and it is the reason this argument exists.
    const PRESENT = { start: 1, end: 2, highWaterMark: 4, mode: 8, flags: 16 } as const;
    let present = 0;
    let flags = str(""), enc = str("");
    let start = num(0), end = num(0), hwm = num(0), mode = num(0);
    let autoClose = bool(true), emitClose = bool(true);
    const seen = new Set<string>();
    for (const p of optsNode.properties) {
      const m = optionMember(p);
      if (!m) {
        L.noLowering(
          `${member} with this options shape`,
          p,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      // `{ start: undefined }` is Node's own spelling of "absent" and the
      // shape an optional field forwards; it leaves the sentinel alone.
      const absent = ts.isIdentifier(m.value) && m.value.text === "undefined";
      if (!seen.add(m.name)) {
        L.noLowering(
          `${member} with a repeated '${m.name}' option`,
          p,
          "the last spelling would win at runtime and the first one's effects would still happen — write the key once",
        );
      }
      if (absent && m.name !== "encoding") continue;
      switch (m.name) {
        case "start":
          start = L.lowerExprExpecting(m.value, F64);
          present |= PRESENT.start;
          break;
        case "end":
          // Read side only. On a write stream 'end' is undocumented and
          // drops, which is Node's own behaviour — its WriteStream
          // constructor never reads the member.
          if (!read) {
            fenceOrDropOptionKey(
              L, p, m.name, member, FS_WRITE_STREAM_DOCUMENTED_OPTIONS,
              "'end' bounds a READ; a write stream stops where the program stops writing",
            );
            break;
          }
          end = L.lowerExprExpecting(m.value, F64);
          present |= PRESENT.end;
          break;
        case "highWaterMark":
          hwm = L.lowerExprExpecting(m.value, F64);
          present |= PRESENT.highWaterMark;
          break;
        case "mode":
          mode = L.lowerExprExpecting(m.value, F64);
          present |= PRESENT.mode;
          break;
        case "flags":
          // Left as a runtime string on purpose: Node converts the
          // spelling inside open() and reports an unknown one as an
          // asynchronous ERR_INVALID_ARG_VALUE 'error' event, so folding
          // it to a compile fence here would answer a different program.
          flags = L.lowerExprExpecting(m.value, STRING);
          present |= PRESENT.flags;
          break;
        case "encoding": {
          if (absent) break;
          const canon = bufEncoding(L, `${member} encoding`, m.value);
          if (!read && canon !== "utf8") {
            // The setDefaultEncoding stance, verbatim: utf8 IS the write
            // side's default, and any other encoding would change what
            // write(string) means — which this sink does not implement.
            L.noLowering(
              `createWriteStream with the '${canon}' encoding`,
              m.value,
              "utf8 is the write side's default and the only lowered spelling; encode the bytes yourself and write a Buffer",
            );
          }
          enc = str(canon);
          break;
        }
        case "autoClose":
          autoClose = L.lowerExprExpecting(m.value, BOOL);
          break;
        case "emitClose":
          emitClose = L.lowerExprExpecting(m.value, BOOL);
          break;
        default:
          fenceOrDropOptionKey(
            L, p, m.name, member,
            read ? FS_READ_STREAM_DOCUMENTED_OPTIONS : FS_WRITE_STREAM_DOCUMENTED_OPTIONS,
            "flags, encoding, start, end, highWaterMark, mode, autoClose and emitClose are the lowered options",
            FS_STREAM_OPTION_HINTS,
          );
      }
    }
    const result: IrType = { kind: "object", className: read ? "%Readable" : "%Writable" };
    const mapped = L.mapTypeOf(L.typeOf(call));
    if (mapped === null || mapped.kind !== "object" || mapped.className !== result.className) {
      // fs.ReadStream maps to %Readable (fsStreamClassOf); anything else
      // at this call site is a reshaped alias the value does not have.
      L.noLowering(
        `${member} where the result is not the fs stream`,
        call,
        "the value is a node:stream Readable/Writable with a file underneath it",
      );
    }
    const path = L.lowerExprExpecting(pathNode, STRING);
    return {
      kind: "libCall",
      fn: read ? "fs.readStreamOpts" : "fs.writeStreamOpts",
      args: [path, flags, enc, start, end, hwm, mode, num(present), autoClose, emitClose],
      type: result,
      loc,
    };
  }

  /** `fs.readdirSync(path, { withFileTypes: true })` — Dirent rows: name +
   * parentPath (the path argument as given, Node's own rule) + the hidden
   * %dtype entry kind (libuv's UV_DIRENT encoding; DT_UNKNOWN falls back
   * to lstat, Node's getDirents rule). The options literal is checked
   * member-by-member; the result type must be the interned Dirent record
   * array from types.ts — anything else (encoding: 'buffer', a user alias
   * reshaping Dirent) fences honestly. */
  export function lowerFsReaddirTypesCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
    const optsNode = call.arguments[1]!;
    // Every options form but the plain typed Dirent one rides the checked-dynamic ladder (encoding, recursive, a non-literal or string options
    // value): the runtime validates in lib/fs.js's order and lists, and the result meets the checker's type through a checked coercion.
    const typedForm =
      ts.isObjectLiteralExpression(optsNode) &&
      optsNode.properties.length > 0 &&
      optsNode.properties.every((p) => {
        const m = optionMember(p);
        if (!m) return false;
        const t = L.typeOf(m.value);
        if (m.name === "withFileTypes") return (t.flags & ts.TypeFlags.BooleanLiteral) !== 0 && L.checker.typeToString(t) === "true";
        if (m.name === "encoding") return t.isStringLiteralType() && (t.value === "utf8" || t.value === "utf-8");
        return false;
      }) &&
      optsNode.properties.some((p) => optionMember(p)?.name === "withFileTypes");
    if (!typedForm && !call.arguments.some(ts.isSpreadElement)) {
      const path = L.lowerExprExpecting(call.arguments[0]!, DYN);
      const opts = L.lowerExprExpecting(optsNode, DYN);
      const listing: IrExpr = { kind: "libCall", fn: "fs.readdirDyn", args: [path, opts], type: DYN, loc };
      const want = L.irTypeOf(call);
      return want.kind === "dyn" ? listing : L.coerceToExpected(listing, want);
    }
    if (!ts.isObjectLiteralExpression(optsNode)) {
      L.noLowering(
        "readdirSync with a non-literal options argument",
        optsNode,
        "pass the options inline so each member can be checked: readdirSync(path, { withFileTypes: true })",
      );
    }
    let sawWithFileTypes = false;
    for (const p of optsNode.properties) {
      const m = optionMember(p);
      if (!m) {
        L.noLowering(
          "readdirSync with this options shape",
          p,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      if (m.name === "withFileTypes") {
        const t = L.typeOf(m.value);
        if (!(t.flags & ts.TypeFlags.BooleanLiteral) || L.checker.typeToString(t) !== "true") {
          L.noLowering(
            "readdirSync with a non-literal-true withFileTypes",
            m.value,
            "withFileTypes: true is the Dirent form; omit the options for plain names",
          );
        }
        sawWithFileTypes = true;
      } else if (m.name === "encoding") {
        const t = L.typeOf(m.value);
        if (!t.isStringLiteralType() || (t.value !== "utf8" && t.value !== "utf-8")) {
          L.noLowering(
            "readdirSync with a non-utf8 encoding",
            m.value,
            "names decode as utf8 (the default); encoding: 'buffer' has no lowering",
          );
        }
      } else {
        // The options-record stance: recursive (a documented knob with
        // no lowering) fences by name; undocumented keys drop like Node.
        fenceOrDropOptionKey(
          L, p, m.name, "readdirSync", FS_READDIR_DOCUMENTED_OPTIONS,
          "withFileTypes: true (and the default encoding) is the supported options surface — recursive listings want an explicit walk",
        );
      }
    }
    if (!sawWithFileTypes) {
      L.noLowering(
        "readdirSync with 2 arguments",
        call,
        "readdirSync(path) lists names; readdirSync(path, { withFileTypes: true }) lists Dirents",
      );
    }
    const fence: () => never = () =>
      L.noLowering(
        "readdirSync(path, { withFileTypes: true }) where the result is not the Dirent array",
        call,
        "{ name, parentPath, isFile(), isDirectory(), isSymbolicLink() } rows are the supported result shape",
      );
    const result = L.mapTypeOf(L.typeOf(call));
    if (result?.kind !== "array" || result.elem.kind !== "record") fence();
    const shape = L.shapes.get(result.elem.shapeId);
    if (
      !shape ||
      shape.tuple ||
      shape.indexValue ||
      shape.fields.length !== 3 ||
      !shape.fields.some((f) => f.name === "%dtype")
    ) {
      fence();
    }
    const path = L.lowerExprExpecting(call.arguments[0]!, STRING);
    return { kind: "libCall", fn: "fs.readdirTypesSync", args: [path], type: result, loc };
  }

/** `d.isFile()` / `d.isDirectory()` / `d.isSymbolicLink()` on a Dirent-
   * typed receiver (the interned record — provenance via the checker's
   * Dirent symbol, the StringDecoder pattern): a read of the hidden
   * %dtype field compared against libuv's UV_DIRENT code. Node's other
   * type probes (isBlockDevice, ...) fence with the supported list. */
  export function lowerDirentMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (!L.isStdlibMember(access)) return null;
    const recvSym = L.typeOf(access.expression).getSymbol();
    if (recvSym?.name !== "Dirent") return null;
    const receiver = L.lowerExpr(access.expression);
    if (receiver.type.kind !== "record") return null;
    const shape = L.shapes.get(receiver.type.shapeId);
    if (!shape?.fields.some((f) => f.name === "%dtype")) return null;
    const name = access.name.text;
    const loc = locOf(call);
    // libuv's UV_DIRENT encoding (scr_fs_scandir answers it).
    const code = name === "isFile" ? 1 : name === "isDirectory" ? 2 : name === "isSymbolicLink" ? 3 : -1;
    if (code < 0) {
      L.noLowering(
        `Dirent.${name}`,
        call,
        "name, parentPath, isFile(), isDirectory(), and isSymbolicLink() are the supported Dirent members",
        L.checker.getSymbolAtLocation(access.name),
      );
    }
    if (call.arguments.length !== 0) L.noLowering(`Dirent.${name} with arguments`, call);
    const dtype: IrExpr = {
      kind: "recordGet",
      obj: receiver,
      shapeId: receiver.type.shapeId,
      field: "%dtype",
      type: F64,
      loc,
    };
    return {
      kind: "bin",
      op: "===",
      left: dtype,
      right: { kind: "numLit", value: code, type: F64, loc },
      type: BOOL,
      loc,
    };
  }

/** `os.userInfo()` — the passwd-entry snapshot, Node's uv_os_get_passwd
   * behind the call site's own mapped record shape: username = pw_name,
   * uid/gid = os.userUid/os.userGid — NOT process.getuid/getgid, which
   * do not exist on Windows Node and whose call is a TypeError there
   * while userInfo answers -1, shell = pw_shell (as the `string | null`
   * union @types/node declares — POSIX always answers the string arm;
   * null is Node's Windows answer, selected at runtime through
   * os.userShellNull), homedir = pw_dir (the PASSWD home,
   * NOT os.homedir's $HOME-first cascade — Node's own split). The record
   * assembles field-by-field from scalar libCalls in the shape's
   * declaration order; unknown fields and the options argument fence. */
  function lowerOsUserInfoCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (call.arguments.length !== 0) {
      L.noLowering(
        "userInfo with options",
        call,
        "the zero-argument call is the lowered form (Node's buffer encoding option has no lowering)",
      );
    }
    const fence: () => never = () =>
      L.noLowering(
        "userInfo() where the result is not the UserInfo record",
        call,
        "{ username, uid, gid, shell, homedir } is the supported result shape",
      );
    const result = L.mapTypeOf(L.typeOf(call));
    if (result?.kind !== "record") fence();
    const shape = L.shapes.get(result.shapeId);
    if (!shape || shape.tuple || shape.indexValue || shape.fields.length === 0) fence();
    const fields: { name: string; value: IrExpr }[] = [];
    for (const f of shape.fields) {
      if (f.name === "username" && f.type.kind === "string") {
        fields.push({ name: f.name, value: { kind: "libCall", fn: "os.userName", args: [], type: STRING, loc } });
      } else if (f.name === "uid" && f.type.kind === "f64") {
        fields.push({ name: f.name, value: { kind: "libCall", fn: "os.userUid", args: [], type: F64, loc } });
      } else if (f.name === "gid" && f.type.kind === "f64") {
        fields.push({ name: f.name, value: { kind: "libCall", fn: "os.userGid", args: [], type: F64, loc } });
      } else if (f.name === "homedir" && f.type.kind === "string") {
        fields.push({ name: f.name, value: { kind: "libCall", fn: "os.userHomedir", args: [], type: STRING, loc } });
      } else if (f.name === "shell") {
        // `string | null` (the @types/node shape) wraps the always-string
        // POSIX answer into its arm; a plain-string mapping takes it raw.
        const raw: IrExpr = { kind: "libCall", fn: "os.userShell", args: [], type: STRING, loc };
        if (f.type.kind === "string") {
          fields.push({ name: f.name, value: raw });
        } else if (f.type.kind === "union") {
          const tag = L.armTag(f.type.unionId, STRING);
          if (tag < 0) fence();
          const strArm: IrExpr = {
            kind: "unionWrap", unionId: f.type.unionId, tag, value: raw, type: f.type, loc,
          };
          // Node's Windows answer is null, not "": uv_os_get_passwd leaves
          // pw_shell unset there. Which arm that is depends on the HOST and
          // this compiler cross-compiles, so it is a runtime branch on
          // os.userShellNull rather than a build-time constant. A mapping
          // with no null arm (plain `shell: string`) keeps the string one.
          const nullTag = L.armTag(f.type.unionId, NULL_T);
          fields.push({
            name: f.name,
            value:
              nullTag < 0
                ? strArm
                : {
                    kind: "ternary",
                    cond: { kind: "libCall", fn: "os.userShellNull", args: [], type: BOOL, loc },
                    then: {
                      kind: "unionWrap", unionId: f.type.unionId, tag: nullTag,
                      value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
                      type: f.type, loc,
                    },
                    else_: strArm,
                    type: f.type,
                    loc,
                  },
          });
        } else {
          fence();
        }
      } else {
        fence();
      }
    }
    return { kind: "recordLit", fields, type: result, loc };
  }

  /** querystring's sep/eq arguments: an omitted argument, the literal
   * null, and the literal undefined all mean the default (Node's falsy
   * rule — parse(s, null, null, opts) is the canonical maxKeys spelling);
   * a string expression passes through (the runtime applies the same
   * falsy rule to '' at runtime). Everything else fences. */
  function qsSepEqArg(L: Lowerer, node: ts.Expression | undefined, dflt: string,
    what: string, loc: SrcLoc,): IrExpr {
    if (
      !node ||
      node.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(node) && node.text === "undefined")
    ) {
      return { kind: "strLit", value: dflt, type: STRING, loc };
    }
    const v = L.lowerExpr(node);
    if (v.type.kind !== "string") {
      L.noLowering(
        `${what} with a '${L.fmt(v.type)}' separator`,
        node,
        "pass a string, or null/undefined for the default (narrow unions first)",
      );
    }
    return v;
  }

  /** querystring.parse / querystring.decode: the scan runs in the runtime
   * (scr_qs_parse_into fills the result dictionary's overflow map), so the
   * frontend completes sep/eq/maxKeys to Node's defaults and verifies the
   * call site's mapped result IS the ParsedUrlQuery dictionary — a pure
   * index-signature record over `string | string[]` (an undefined arm
   * tolerated: @types/node's Dict) — the networkInterfaces verification
   * stance. The default decoder is the one lowered decoder; a custom
   * decodeURIComponent option fences by name. */
  export function lowerQuerystringParseCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (call.arguments.length > 4 || call.arguments.some(ts.isSpreadElement)) {
      L.noLowering(`querystring.parse with ${call.arguments.length} arguments`, call);
    }
    const fence: () => never = () =>
      L.noLowering(
        "querystring.parse where the result is not the ParsedUrlQuery dictionary",
        call,
        "the `{ [key: string]: string | string[] }` shape is the supported result",
      );
    const result = L.mapTypeOf(L.typeOf(call));
    if (result?.kind !== "record") fence();
    const dictShape = L.shapes.get(result.shapeId);
    if (!dictShape || dictShape.tuple || dictShape.fields.length > 0 || !dictShape.indexValue) fence();
    const iv = dictShape.indexValue;
    if (iv.kind !== "union") fence();
    const ivDef = L.unions.get(iv.unionId);
    if (!ivDef) fence();
    let sawStr = false;
    let sawArr = false;
    for (const arm of ivDef.arms) {
      if (arm.kind === "string") sawStr = true;
      else if (arm.kind === "array" && arm.elem.kind === "string") sawArr = true;
      // undefined rides @types/node's Dict; the f64 arm is the
      // header-family canonicalization (types.ts interns every
      // `string | string[]`-slotted dictionary as the one canonical
      // header shape, whose slot adds number type-level only — parse
      // never stores one).
      else if (arm.kind !== "undefinedT" && arm.kind !== "f64") fence();
    }
    if (!sawStr || !sawArr) fence();
    const str = call.arguments[0]
      ? L.lowerExprExpecting(call.arguments[0], STRING)
      : L.noLowering("querystring.parse without a query string", call);
    const sep = qsSepEqArg(L, call.arguments[1], "&", "querystring.parse", loc);
    const eq = qsSepEqArg(L, call.arguments[2], "=", "querystring.parse", loc);
    // The options walk: maxKeys lowers (Node's rule — > 0 caps the pair
    // count, 0 and negatives mean unlimited — lives in the runtime, so
    // any number expression works); a custom decodeURIComponent changes
    // every decoded byte and fences by name.
    let maxKeys: IrExpr = { kind: "numLit", value: 1000, type: F64, loc };
    const optsNode = call.arguments[3];
    if (optsNode) {
      if (!ts.isObjectLiteralExpression(optsNode)) {
        L.noLowering(
          "querystring.parse with a non-literal options argument",
          optsNode,
          "the supported form spells the options inline: parse(s, sep, eq, { maxKeys: n })",
        );
      }
      for (const p of optsNode.properties) {
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            "querystring.parse with this options shape",
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        if (m.name === "maxKeys") {
          maxKeys = L.lowerExprExpecting(m.value, F64);
        } else if (m.name === "decodeURIComponent") {
          L.noLowering(
            "querystring.parse with a custom decodeURIComponent",
            p,
            "the default decoder is the lowered surface (strict decodeURIComponent with Node's lenient fallback)",
          );
        } else {
          fenceOrDropOptionKey(
            L, p, m.name, "querystring.parse", QS_PARSE_DOCUMENTED_OPTIONS,
            "maxKeys is the supported option",
          );
        }
      }
    }
    return { kind: "libCall", fn: "qs.parse", args: [str, sep, eq, maxKeys], type: result, loc };
  }

  /** querystring.stringify / querystring.encode: the object crosses as a
   * dyn value (dynFrom — JSON-safe records and, in JS sources, dyn values
   * directly) and Node's encodeStringified rules run in the runtime
   * (scr_qs_stringify), so arrays expand to repeated keys and
   * null/undefined values are empty. The default encoder is the one
   * lowered encoder; a custom encodeURIComponent option fences by name. */
  export function lowerQuerystringStringifyCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (call.arguments.length > 4 || call.arguments.some(ts.isSpreadElement)) {
      L.noLowering(`querystring.stringify with ${call.arguments.length} arguments`, call);
    }
    const objNode = call.arguments[0];
    // stringify() / stringify(undefined) / stringify(null): Node answers
    // '' for every non-object — the constant folds.
    if (
      !objNode ||
      objNode.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(objNode) && objNode.text === "undefined")
    ) {
      return { kind: "strLit", value: "", type: STRING, loc };
    }
    const objV = L.lowerExpr(objNode);
    let obj: IrExpr;
    if (objV.type.kind === "dyn") {
      obj = objV;
    } else if (objV.type.kind === "record" && L.dynConvertible(objV.type)) {
      obj = { kind: "dynFrom", value: objV, type: DYN, loc };
    } else {
      L.noLowering(
        `querystring.stringify of '${L.fmt(objV.type)}' values`,
        objNode,
        "pass a record of string/number/boolean values (arrays of those expand to repeated keys; null/undefined values serialize empty)",
      );
    }
    const sep = qsSepEqArg(L, call.arguments[1], "&", "querystring.stringify", loc);
    const eq = qsSepEqArg(L, call.arguments[2], "=", "querystring.stringify", loc);
    const optsNode = call.arguments[3];
    if (optsNode) {
      if (!ts.isObjectLiteralExpression(optsNode)) {
        L.noLowering(
          "querystring.stringify with a non-literal options argument",
          optsNode,
          "the supported form spells the options inline (and the only documented option, encodeURIComponent, has no lowering)",
        );
      }
      for (const p of optsNode.properties) {
        const m = optionMember(p);
        if (!m) {
          L.noLowering(
            "querystring.stringify with this options shape",
            p,
            "spreads and computed keys have no lowering — write each member inline",
          );
        }
        if (m.name === "encodeURIComponent") {
          L.noLowering(
            "querystring.stringify with a custom encodeURIComponent",
            p,
            "the default encoder (querystring.escape's component set) is the lowered surface",
          );
        } else {
          fenceOrDropOptionKey(
            L, p, m.name, "querystring.stringify", QS_STRINGIFY_DOCUMENTED_OPTIONS,
            "no stringify options have a lowering",
          );
        }
      }
    }
    return { kind: "libCall", fn: "qs.stringify", args: [obj, sep, eq], type: STRING, loc };
  }

  export function lowerOsNetworkInterfacesCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
    if (call.arguments.length !== 0) {
      L.noLowering(`networkInterfaces with ${call.arguments.length} arguments`, call, "networkInterfaces() takes no arguments");
    }
    // Annotated as a never-returning const so tsc's control flow narrows
    // through the structural checks below.
    const fence: () => never = () =>
      L.noLowering(
        "networkInterfaces() where the result is not the NetworkInterfaceInfo dictionary",
        call,
        "@types/node's NodeJS.Dict<NetworkInterfaceInfo[]> shape is the supported result",
      );
    const result = L.mapTypeOf(L.typeOf(call));
    if (result?.kind !== "record") fence();
    const dictShape = L.shapes.get(result.shapeId);
    if (!dictShape || dictShape.tuple || dictShape.fields.length > 0 || !dictShape.indexValue) fence();
    const iv = dictShape.indexValue;
    if (iv.kind !== "union") fence();
    const ivDef = L.unions.get(iv.unionId);
    const arrArm = ivDef?.arms.find((a) => a.kind === "array");
    if (!ivDef || ivDef.arms.length !== 2 || arrArm?.kind !== "array" || !ivDef.arms.some((a) => a.kind === "undefinedT")) fence();
    const info = arrArm.elem;
    if (info.kind !== "union") fence();
    const infoDef = L.unions.get(info.unionId);
    if (!infoDef || infoDef.arms.length !== 2) fence();
    // One arm per family, distinguished by scopeid: plain number = IPv6,
    // `number | undefined` = IPv4. Every other field is shared.
    let saw4 = false;
    let saw6 = false;
    for (const arm of infoDef.arms) {
      if (arm.kind !== "record") fence();
      const shape = L.shapes.get(arm.shapeId);
      if (!shape || shape.tuple || shape.indexValue || shape.fields.length !== 7) fence();
      const f = (name: string): IrType | undefined => shape.fields.find((x) => x.name === name)?.type;
      for (const s of ["address", "family", "mac", "netmask"]) {
        if (f(s)?.kind !== "string") fence();
      }
      if (f("internal")?.kind !== "bool") fence();
      const cidr = f("cidr");
      const cidrDef = cidr?.kind === "union" ? L.unions.get(cidr.unionId) : undefined;
      if (
        !cidrDef ||
        cidrDef.arms.length !== 2 ||
        !cidrDef.arms.some((a) => a.kind === "string") ||
        !cidrDef.arms.some((a) => a.kind === "nullT")
      ) {
        fence();
      }
      const scopeid = f("scopeid");
      if (scopeid?.kind === "f64") {
        saw6 = true;
      } else {
        const sDef = scopeid?.kind === "union" ? L.unions.get(scopeid.unionId) : undefined;
        if (
          !sDef ||
          sDef.arms.length !== 2 ||
          !sDef.arms.some((a) => a.kind === "f64") ||
          !sDef.arms.some((a) => a.kind === "undefinedT")
        ) {
          fence();
        }
        saw4 = true;
      }
    }
    if (!saw4 || !saw6) fence();
    return { kind: "libCall", fn: "os.networkInterfaces", args: [], type: result, loc };
  }

/** `process.env.NAME` → the process.envGet intrinsic with a literal key
   * (the element form lands in lowerElementAccess). getenv(3) at runtime:
   * present wraps the string arm, absent yields the interned
   * undefined-arm instance. Null for non-env receivers. */
  export function lowerProcessEnvGet(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (!L.isProcessEnv(expr.expression)) return null;
    const loc = locOf(expr);
    const key: IrExpr = { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) };
    return { kind: "libCall", fn: "process.envGet", args: [key], type: L.envValueType(), loc };
  }

/** `process.exit(code)` / `process.cwd()` → libCall. The fallback
   * declaration makes exit's code required; @types/node declares it
   * optional, and a bare `process.exit()` lowers as exit(0) — exactly
   * Node's behavior when process.exitCode was never set (setting exitCode
   * is fenced like every other unsupported process member, so "never set"
   * always holds in a compiled program). */
  export function lowerProcessMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    // process.stdout.write(s) / process.stderr.write(s): the raw byte
    // write — no newline, no formatting. stdout shares console.log's
    // promptly-submitted stream, preserving source order. Node's boolean
    // is a backpressure signal; this synchronous write is constantly true.
    // @types/node's wider forms (Buffer data, encoding, callback) typecheck
    // and fence here.
    // process.memoryUsage.rss(): Node's own single-value spelling of the
    // one field of the memoryUsage() record this runtime can answer
    // honestly. Its own arm, ahead of the `process.<member>` switch,
    // because the RECEIVER here is `process.memoryUsage` — the record
    // form's function object — and stdlibGlobalMember only recognises a
    // direct member of `process`.
    // process.hrtime.bigint(): the nanoseconds of the same monotonic clock process.hrtime() reads (an arbitrary origin, as Node's), as a bigint.
    if (
      access.name.text === "bigint" &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.stdlibGlobalMember(access.expression, "process") === "hrtime"
    ) {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.hrtime.bigint with ${call.arguments.length} arguments`, call);
      }
      const loc = locOf(call);
      const ns: IrExpr = {
        kind: "libCall", fn: "math.floor",
        args: [{ kind: "bin", op: "*", left: { kind: "libCall", fn: "perf.now", args: [], type: F64, loc }, right: { kind: "numLit", value: 1e6, type: F64, loc }, type: F64, loc }],
        type: F64, loc,
      };
      return { kind: "libCall", fn: "big.fromF64", args: [ns], type: BIGINT, loc };
    }
    if (
      access.name.text === "rss" &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.stdlibGlobalMember(access.expression, "process") === "memoryUsage"
    ) {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.memoryUsage.rss with ${call.arguments.length} arguments`, call);
      }
      return { kind: "libCall", fn: "process.rss", args: [], type: F64, loc: locOf(call) };
    }
    // process.stdin.destroy(): a deliberate no-op — no stream machinery
    // exists to tear down, and no other stdin surface observes the
    // destroyed state (SEMANTICS.md documents it).
    if (
      access.name.text === "destroy" &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.stdlibGlobalMember(access.expression, "process") === "stdin"
    ) {
      if (call.arguments.length !== 0) {
        L.noLowering("stdin.destroy with arguments", call);
      }
      return { kind: "libCall", fn: "process.stdinDestroy", args: [], type: VOID, loc: locOf(call) };
    }
    // process.stdin.setRawMode(mode): termios raw mode when stdin IS a
    // TTY (libuv's UV_TTY_MODE_RAW — the flag set Node applies; false
    // restores the entry state). When stdin is NOT a TTY, Node's
    // process.stdin is a Socket with no setRawMode member at all, so the
    // call throws Node's exact catchable TypeError — the portless
    // exit-hook wraps it in try/catch and relies on exactly that. Node
    // returns `this` for chaining; that composition has no lowering, so
    // statement position (or a concise arrow body) is required.
    if (
      access.name.text === "setRawMode" &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.stdlibGlobalMember(access.expression, "process") === "stdin"
    ) {
      const loc = locOf(call);
      if (!ts.isExpressionStatement(call.parent) && !ts.isArrowFunction(call.parent)) {
        L.unsupported(
          "SC1090",
          call,
          "using the result of stdin.setRawMode(...) (the ReadStream chain — call it as its own statement)",
        );
      }
      if (call.arguments.length !== 1) {
        L.noLowering(
          `stdin.setRawMode with ${call.arguments.length} arguments`,
          call,
          "the supported form is setRawMode(mode) with one boolean",
        );
      }
      const mode = L.lowerExpr(call.arguments[0]!);
      if (mode.type.kind !== "bool") {
        L.noLowering(
          `stdin.setRawMode of '${L.fmt(mode.type)}' modes`,
          call.arguments[0]!,
          "the mode is a boolean here — narrow unions first",
        );
      }
      return { kind: "libCall", fn: "process.stdinSetRawMode", args: [mode], type: VOID, loc };
    }
    // process.stdin.on/once("data" | "end" | "error", cb): the piped-stdin
    // event slice. A 'data' listener keeps the event loop alive until EOF
    // (Node's flowing stdin); 'end'/'error' listeners alone do not. `once`
    // auto-removes after the first delivery. Listener shapes are pinned
    // per event — the runtime adapters cover exactly these.
    if (
      (access.name.text === "on" || access.name.text === "once") &&
      ts.isPropertyAccessExpression(access.expression) &&
      L.stdlibGlobalMember(access.expression, "process") === "stdin"
    ) {
      const loc = locOf(call);
      const once = access.name.text === "once";
      if (call.arguments.length !== 2) {
        L.noLowering(`stdin.${access.name.text} with ${call.arguments.length} arguments`, call);
      }
      const evT = L.typeOf(call.arguments[0]!);
      const event = evT.isStringLiteralType() ? evT.value : null;
      if (event !== "data" && event !== "end" && event !== "error") {
        L.noLowering(
          `stdin.${access.name.text}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
          call.arguments[0]!,
          '"data", "end", and "error" are the supported stdin events (as literals)',
        );
      }
      if (!ts.isExpressionStatement(call.parent)) {
        L.unsupported(
          "SC1090",
          call,
          "chaining stdin listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const cb = L.lowerExpr(call.arguments[1]!);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 1) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          "stdin listeners with more than one parameter or a return value",
        );
      }
      const param = cb.type.params[0];
      const onceArg: IrExpr = { kind: "boolLit", value: once, type: BOOL, loc };
      if (event === "data") {
        if (param !== undefined && !(param.kind === "bytes" && param.elem === "u8")) {
          L.unsupported(
            "SC1090",
            call.arguments[1]!,
            `data listeners whose parameter is not 'Uint8Array' (got '${L.fmt(param)}')`,
          );
        }
        return { kind: "libCall", fn: "stdin.onData", args: [cb, onceArg], type: VOID, loc };
      }
      if (event === "end") {
        if (param !== undefined) {
          L.unsupported("SC1090", call.arguments[1]!, "end listeners with parameters (use ())");
        }
        return { kind: "libCall", fn: "stdin.onEnd", args: [cb, onceArg], type: VOID, loc };
      }
      if (param !== undefined && !(param.kind === "object" && param.className === "%Error")) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          `error listeners whose parameter is not 'Error' (got '${L.fmt(param)}')`,
        );
      }
      return { kind: "libCall", fn: "stdin.onError", args: [cb, onceArg], type: VOID, loc };
    }
    if (access.name.text === "write" && ts.isPropertyAccessExpression(access.expression)) {
      const stream = L.stdlibGlobalMember(access.expression, "process");
      if (stream === "stdout" || stream === "stderr") {
        const loc = locOf(call);
        if (call.arguments.length !== 1) {
          L.noLowering(
            `process.${stream}.write with ${call.arguments.length} arguments`,
            call,
            "the supported form is write(data) with one string — encodings and callbacks have no lowering",
          );
        }
        let data = L.lowerExpr(call.arguments[0]!);
        // A checked-dynamic argument in a JS file takes the validated
        // string exit (the trust-but-verify boundary: commander's
        // `writeOut: (str) => process.stdout.write(str)` — str untyped):
        // a runtime string writes; anything else throws the dynCheck's
        // honest TypeError at the call.
        if (data.type.kind === "dyn" && isJsSourceFile(call.getSourceFile())) {
          data = { kind: "dynCheck", value: data, type: STRING, loc };
        }
        // The Buffer overload writes raw bytes through the same promptly
        // submitted streams.
        if (data.type.kind === "bytes" && data.type.elem === "u8") {
          return {
            kind: "libCall",
            fn: stream === "stdout" ? "process.stdoutWriteBytes" : "process.stderrWriteBytes",
            args: [data],
            type: BOOL,
            loc,
          };
        }
        if (data.type.kind !== "string") {
          L.noLowering(
            `process.${stream}.write of non-string data`,
            call.arguments[0]!,
            "strings and Buffer/Uint8Array values write; narrow unions first",
          );
        }
        return {
          kind: "libCall",
          fn: stream === "stdout" ? "process.stdoutWrite" : "process.stderrWrite",
          args: [data],
          type: BOOL,
          loc,
        };
      }
    }
    const member = L.stdlibGlobalMember(access, "process");
    if (member === null) return null;
    const loc = locOf(call);
    // process.on/once/off: the CLI event slice — the SIGINT/SIGTERM
    // signal handlers and the 'exit' hook. Signal listeners run as
    // macrotasks at loop turns, replace the default disposition while
    // registered (removing the last restores Ctrl-C death), and never
    // keep the loop alive; 'exit' listeners run synchronously at
    // termination (normal exit, process.exit, the exit-1 paths) with the
    // exit code. `once` auto-removes; `off` removes by identity (bind
    // the listener to a const so both sites see the same value), and
    // `removeListener` IS `off` — Node aliases them.
    const isOff = member === "off" || member === "removeListener";
    if (member === "on" || member === "once" || isOff) {
      if (call.arguments.length !== 2) {
        L.noLowering(`process.${member} with ${call.arguments.length} arguments`, call);
      }
      const evT = L.typeOf(call.arguments[0]!);
      const event = evT.isStringLiteralType() ? evT.value : null;
      // own(), not a bare index: the key is a USER-written event name,
      // and `{ SIGINT: 2 }["__proto__"]` answers Object.prototype — an
      // object flowed into a numLit and emitted itself into the C
      // (test-event-emitter-special-event-names.js's process.on).
      const SIGNALS: Record<string, number | undefined> = { SIGINT: 2, SIGTERM: 15 };
      const signo = event !== null ? own(SIGNALS, event) : undefined;
      // 'unhandledRejection': the listener crosses as a dyn function and
      // the completed-checkpoint report dispatches it (reason, promise) per
      // never-observed rejection instead of printing and exiting 1
      // (scr_async.c). `once` auto-removes after one delivery and
      // `off`/`removeListener` remove by closure identity — the warning
      // registry's story. 'rejectionHandled' is the sibling registry:
      // a handler attached after delivery fires it once, synchronously
      // with the promise.
      if (event === "unhandledRejection" || event === "rejectionHandled") {
        if (!ts.isExpressionStatement(call.parent)) {
          L.unsupported(
            "SC1090",
            call,
            "chaining process listener registration (the result is void here — register each listener as its own statement)",
          );
        }
        const cb = dcSubscriberArg(L, call.arguments[1]!);
        const onceArg: IrExpr = { kind: "boolLit", value: member === "once", type: BOOL, loc };
        const fn: IrLibFn = event === "unhandledRejection"
          ? (isOff ? "process.offUnhandledRejection" : "process.onUnhandledRejection")
          : (isOff ? "process.offRejectionHandled" : "process.onRejectionHandled");
        return { kind: "libCall", fn, args: isOff ? [cb] : [cb, onceArg], type: VOID, loc };
      }
      // 'warning': the listener crosses as a dyn function; emitWarning
      // and the runtime deprecation sites dispatch synchronously
      // (SEMANTICS.md). off/removeListener remove by closure identity.
      if (event === "warning" && (member === "on" || isOff)) {
        if (!ts.isExpressionStatement(call.parent)) {
          L.unsupported(
            "SC1090",
            call,
            "chaining process listener registration (the result is void here — register each listener as its own statement)",
          );
        }
        const cb = dcSubscriberArg(L, call.arguments[1]!);
        return {
          kind: "libCall",
          fn: isOff ? "process.offWarning" : "process.onWarning",
          args: [cb],
          type: VOID,
          loc,
        };
      }
      // 'uncaughtException' (and its monitor twin) is a BEHAVIOUR, not a
      // value, and this runtime cannot honour the behaviour — so it is
      // refused by name, with the reason, instead of being registered as a
      // listener that could never fire. A handler the program believes is
      // installed and that never runs is worse than a refusal: the bench
      // this fence was written against registers one precisely so an
      // escaped throw still stops the profiler.
      //
      // What the runtime actually does, measured on both backends: an
      // uncaught throw — synchronous, or from inside a loop turn — prints
      // "Uncaught <error>" to stderr and exits 1 AT THE THROW; no further
      // turn runs (a second setTimeout armed before it never fires).
      // Node's contract is the opposite: the listener is called and the
      // loop CONTINUES. The two are one line apart —
      //
      //   process.on('uncaughtException', e => console.log('caught', e.message))
      //   setTimeout(() => { throw new Error('x') }, 0)
      //   setTimeout(() => console.log('still alive'), 20)
      //
      // Node prints both lines and exits 0. A "call the listener, then
      // exit" half-implementation prints the first and stops, so it would
      // be a measurable wrong answer, not an approximation.
      //
      // The hint's advice is compiled and run (tests/fixtures/node-types
      // probes u4/u5): 'exit' listeners DO fire on the uncaught path, with
      // code 1, byte-exact with Node.
      // 'uncaughtException': the listener crosses as a dyn function; the
      // escaped throw (the entry's, or a later turn's) is handed to it as
      // (error, "uncaughtException") and execution continues (Node's
      // contract). A throw inside the listener is fatal (status 7).
      if (event === "uncaughtException" && (member === "on" || member === "once" || isOff)) {
        if (!ts.isExpressionStatement(call.parent)) {
          L.unsupported(
            "SC1090",
            call,
            "chaining process listener registration (the result is void here — register each listener as its own statement)",
          );
        }
        const cb = dcSubscriberArg(L, call.arguments[1]!);
        const onceArg: IrExpr = { kind: "boolLit", value: member === "once", type: BOOL, loc };
        return isOff
          ? { kind: "libCall", fn: "process.offUncaught", args: [cb], type: VOID, loc }
          : { kind: "libCall", fn: "process.onUncaught", args: [cb, onceArg], type: VOID, loc };
      }
      if (
        event === "uncaughtExceptionMonitor" &&
        (member === "on" || member === "once" || isOff)
      ) {
        L.noLowering(
          `process.${member}("${event}", ...)`,
          call.arguments[0]!,
          "the monitor sees the escaped throw and the process still prints it and exits 1; that print-and-exit path does not call listeners first yet. process.on('uncaughtException') lowers (it consumes the throw and the loop continues), and 'exit' listeners fire with code 1 on this path",
          // The provenance, so the report reads honestly: `process.on` is
          // @types/node's declaration in a project that has it, and the
          // fallback's own in a project that does not.
          L.checker.getSymbolAtLocation(access.name),
        );
      }
      if (signo === undefined && event !== "exit") {
        L.noLowering(
          `process.${member}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
          call.arguments[0]!,
          '"SIGINT", "SIGTERM", "exit", "warning", "unhandledRejection", and "rejectionHandled" are the supported process events (as literals)',
        );
      }
      if (!ts.isExpressionStatement(call.parent)) {
        L.unsupported(
          "SC1090",
          call,
          "chaining process listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      let cb = L.lowerExpr(call.arguments[1]!);
      // The checked-dynamic listener (test/common's `process.on('exit',
      // runCallChecks)` — an implicit-any JS function, func(dyn)=>dyn, or
      // a dyn VALUE that rode an untyped binding): adapt through the dyn
      // function boundary to the registry's exact shape — box (dynFrom)
      // when needed, then dynCheck into (number)=>void / ()=>void. The
      // adapter delivers the exit code as a dyn argument and releases the
      // result; a non-function dyn value throws the catchable TypeError
      // at REGISTRATION (Node's ERR_INVALID_ARG_TYPE moment).
      {
        const target = funcOf(signo !== undefined || event !== "exit" ? [] : [F64], VOID);
        const exact =
          cb.type.kind === "func" &&
          cb.type.ret.kind === "void" &&
          cb.type.params.length <= 1 &&
          (cb.type.params[0] === undefined || cb.type.params[0].kind === "f64");
        if (!exact) {
          if (cb.type.kind === "dyn") {
            cb = { kind: "dynCheck", value: cb, type: target, loc };
          } else if (
            cb.type.kind === "func" &&
            canBoxFuncIntoDyn(cb.type, (id) => L.shapes.get(id), (id) => L.unions.get(id))
          ) {
            cb = {
              kind: "dynCheck",
              value: { kind: "dynFrom", value: cb, type: DYN, loc },
              type: target,
              loc,
            };
          }
        }
      }
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 1) {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          "process listeners with more than one parameter or a return value",
        );
      }
      const param = cb.type.params[0];
      const onceArg: IrExpr = { kind: "boolLit", value: member === "once", type: BOOL, loc };
      if (signo !== undefined) {
        if (param !== undefined) {
          L.unsupported(
            "SC1090",
            call.arguments[1]!,
            "signal listeners with parameters (the signal name argument has no lowering — use ())",
          );
        }
        const sig: IrExpr = { kind: "numLit", value: signo, type: F64, loc };
        if (isOff) {
          return { kind: "libCall", fn: "process.offSignal", args: [sig, cb], type: VOID, loc };
        }
        return { kind: "libCall", fn: "process.onSignal", args: [sig, cb, onceArg], type: VOID, loc };
      }
      if (param !== undefined && param.kind !== "f64") {
        L.unsupported(
          "SC1090",
          call.arguments[1]!,
          `exit listeners whose parameter is not 'number' (got '${L.fmt(param)}')`,
        );
      }
      if (isOff) {
        return { kind: "libCall", fn: "process.offExit", args: [cb], type: VOID, loc };
      }
      return { kind: "libCall", fn: "process.onExit", args: [cb, onceArg], type: VOID, loc };
    }
    // process.emitWarning(...): the argument vector crosses as ONE dyn
    // array and the runtime applies Node's full grammar (string or Error
    // warning; type/ctor/options second; code/ctor third — wrong kinds
    // throw ERR_INVALID_ARG_TYPE). A single SPREAD of a checked-dynamic
    // array passes that array directly (the suite's forEach-spread
    // shape: `.forEach((args) => process.emitWarning(...args))`).
    if (member === "emitWarning") {
      let argsArr: IrExpr | null = null;
      if (call.arguments.length === 1 && ts.isSpreadElement(call.arguments[0]!)) {
        const spread = L.lowerExpr(call.arguments[0]!.expression);
        if (spread.type.kind === "dyn") {
          argsArr = spread;
        } else {
          L.noLowering(
            "process.emitWarning with a typed spread argument",
            call.arguments[0]!,
            "spread an untyped (checked-dynamic) array, or write the arguments positionally",
          );
        }
      } else {
        argsArr = dcTraceArgsArr(L, call.arguments, loc);
      }
      return { kind: "libCall", fn: "process.emitWarning", args: [argsArr], type: VOID, loc };
    }
    if (member === "cwd") {
      return { kind: "libCall", fn: "process.cwd", args: [], type: STRING, loc };
    }
    // process.nextTick(cb, ...args): the user tick queue — callbacks
    // drain before promise jobs at every loop checkpoint (Node's tick-
    // then-microtask order; the station-time divergence for ticks
    // scheduled by station listeners is SEMANTICS.md territory). The
    // callback adapts exactly like setImmediate's: zero-param passes
    // through, boxable parameterized shapes ride the checked-dynamic
    // boundary, trailing call arguments ride the interned dyn thunk.
    if (member === "nextTick") {
      if (call.arguments.length === 0) {
        L.noLowering(
          "process.nextTick with 0 arguments",
          call,
          "the supported form is process.nextTick(callback, ...args)",
        );
      }
      const cb = timerStyleCallback(L, call.arguments, "process.nextTick", loc);
      return { kind: "libCall", fn: "process.nextTick", args: [cb], type: VOID, loc };
    }
    // process.memoryUsage() — the RECORD form. REFUSED, by name, with the
    // fields named: of Node's five, exactly one is a fact about the
    // operating-system process and four are V8 heap statistics.
    //
    //   rss           an OS fact — the resident set. This binary has it,
    //                 and process.memoryUsage.rss() below answers it from
    //                 the same place libuv reads Node's.
    //   heapTotal     V8's heap, reserved
    //   heapUsed      V8's heap, live
    //   external      V8's off-heap accounting
    //   arrayBuffers  the ArrayBuffer share of `external`
    //
    // There is no V8 heap in a compiled binary and no refcounted analogue
    // that means the same thing, so the four have nothing behind them.
    // Answering 0 for them is not the conservative choice it looks like:
    // `process.memoryUsage().heapUsed > 0` is true under Node on every
    // host and would come back FALSE here, and a bench differencing
    // heapUsed across a scenario would report a real-looking zero delta.
    // One measurable wrong answer is worse than the refusal, so the record
    // is refused and the honest field is offered by its own Node spelling.
    if (member === "memoryUsage") {
      L.noLowering(
        "process.memoryUsage()",
        call,
        "four of its five fields are V8 heap statistics (heapTotal, heapUsed, external, arrayBuffers) and there is no V8 heap in a compiled binary — reporting 0 for them would read as a measurement rather than an absence. The fifth is an operating-system fact this process does have: process.memoryUsage.rss() lowers and answers the resident set in bytes, from the same place Node reads it. For peak instead of current, process.resourceUsage().maxRSS lowers too (kilobytes, Node's units)",
        L.checker.getSymbolAtLocation(access.name),
      );
    }
    // The process introspection statics — plain reads of the process's
    // own clocks and counters, Node's shapes exactly.
    if (member === "uptime" || member === "availableMemory" || member === "constrainedMemory") {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.${member} with ${call.arguments.length} arguments`, call);
      }
      const fn = member === "uptime" ? "process.uptime"
        : member === "availableMemory" ? "process.availableMemory" : "process.constrainedMemory";
      return { kind: "libCall", fn, args: [], type: F64, loc };
    }
    // process.hrtime(): the [seconds, nanoseconds] pair of a monotonic clock
    // with an arbitrary origin (Node's own is the system boot-relative one), built
    // from the live clock's milliseconds since process start. The diff form
    // hrtime(prev) and hrtime.bigint() keep their refusals.
    if (member === "hrtime" && call.arguments.length === 0) {
      const t = L.mapTypeOf(L.typeOf(call));
      if (t?.kind === "record") {
        const shape = L.shapes.get(t.shapeId);
        if (shape?.tuple === true && shape.fields.length === 2 && shape.fields.every((f) => f.type.kind === "f64")) {
          const ms = L.declareHiddenLocal("%hrms", F64);
          const msRef = (): IrExpr => ({ kind: "varRef", localId: ms.id, type: F64, loc });
          const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
          const sec: IrExpr = {
            kind: "libCall", fn: "math.floor",
            args: [{ kind: "bin", op: "/", left: msRef(), right: num(1000), type: F64, loc }],
            type: F64, loc,
          };
          const nanos: IrExpr = {
            kind: "libCall", fn: "math.floor",
            args: [{
              kind: "bin", op: "*",
              left: { kind: "bin", op: "-", left: msRef(), right: { kind: "bin", op: "*", left: sec, right: num(1000), type: F64, loc }, type: F64, loc },
              right: num(1e6), type: F64, loc,
            }],
            type: F64, loc,
          };
          return {
            kind: "seqExpr",
            stmts: [{ kind: "varDecl", localId: ms.id, init: { kind: "libCall", fn: "perf.now", args: [], type: F64, loc }, loc }],
            result: { kind: "recordLit", fields: [{ name: shape.fields[0]!.name, value: sec }, { name: shape.fields[1]!.name, value: nanos }], type: t, loc },
            type: t,
            loc,
          };
        }
      }
    }
    // process.cpuUsage(prev?) / process.threadCpuUsage(prev?) — the
    // {user, system} microsecond records (getrusage / the thread clock).
    // The prev form validates Node-style (prevValue.user then .system,
    // the ERR_INVALID_ARG_VALUE RangeError with the received number) and
    // answers the per-field diffs; the record evaluates ONCE through an
    // interned helper (the X509Certificate precedent). Typed non-record
    // prevs (Node's ERR_INVALID_ARG_TYPE shapes) keep a pointed fence.
    if (member === "cpuUsage" || member === "threadCpuUsage") {
      const prefix = member === "cpuUsage" ? "cpu" : "threadCpu";
      const t = L.mapTypeOf(L.typeOf(call));
      if (t?.kind !== "record") L.badType(call, L.typeOf(call));
      const shape = L.shapes.get(t.shapeId);
      if (!shape || shape.fields.length !== 2 || !shape.fields.every((f) => f.type.kind === "f64")) {
        L.badType(call, L.typeOf(call));
      }
      const sampleField = (name: string): IrExpr => ({
        kind: "libCall",
        fn: (name === "user" ? `process.${prefix}User` : `process.${prefix}System`) as IrLibFn,
        args: [],
        type: F64,
        loc,
      });
      if (call.arguments.length === 0) {
        return {
          kind: "recordLit",
          fields: shape.fields.map((f) => ({ name: f.name, value: sampleField(f.name) })),
          type: t,
          loc,
        };
      }
      if (call.arguments.length !== 1) {
        L.noLowering(`process.${member} with ${call.arguments.length} arguments`, call);
      }
      const prev = L.lowerExpr(call.arguments[0]!);
      const prevShape = prev.type.kind === "record" ? L.shapes.get(prev.type.shapeId) : undefined;
      const prevOk =
        prevShape !== undefined &&
        ["user", "system"].every((n) => prevShape.fields.some((f) => f.name === n && f.type.kind === "f64"));
      if (prev.type.kind !== "record" || !prevOk) {
        L.noLowering(
          `process.${member} of a '${L.fmt(prev.type)}' previous value`,
          call.arguments[0]!,
          "the previous value is the record a prior call answered ({ user, system } numbers) — Node's ERR_INVALID_ARG_TYPE shapes have no lowering",
        );
      }
      const prevT = prev.type;
      const key = `${prefix}usage.diff:${prevT.shapeId}:${t.shapeId}`;
      let helper = L.widthHelpers.get(key);
      if (!helper) {
        helper = `%${prefix}usage.diff.${L.widthHelpers.size}`;
        L.widthHelpers.set(key, helper);
        const pRef: IrExpr = { kind: "varRef", localId: "p.0", type: prevT, loc };
        const fieldOf = (name: string): IrExpr => ({
          kind: "recordGet", obj: pRef, shapeId: prevT.shapeId, field: name, type: F64, loc,
        });
        const diffField = (name: string): IrExpr => ({
          kind: "libCall",
          fn: (name === "user" ? `process.${prefix}UserDiff` : `process.${prefix}SystemDiff`) as IrLibFn,
          args: [fieldOf(name)],
          type: F64,
          loc,
        });
        L.liftedFns.push({
          name: helper,
          params: [{ localId: "p.0", name: "p", type: prevT }],
          returnType: t,
          locals: [{ id: "p.0", name: "p", type: prevT, mutable: false }],
          body: [
            // Node validates prevValue.user THEN prevValue.system, before
            // any sampling — the RangeError order the suite pins.
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall", fn: "process.cpuPrevValidate",
                args: [fieldOf("user"), fieldOf("system")], type: VOID, loc,
              },
              loc,
            },
            {
              kind: "return",
              value: {
                kind: "recordLit",
                fields: shape.fields.map((f) => ({ name: f.name, value: diffField(f.name) })),
                type: t,
                loc,
              },
              loc,
            },
          ],
          loc,
        });
      }
      return { kind: "call", callee: helper, args: [prev], type: t, loc };
    }
    // process.resourceUsage() — getrusage's 16 fields in Node's names and
    // units (CPU times in microseconds, maxRSS in kilobytes).
    if (member === "resourceUsage") {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.resourceUsage with ${call.arguments.length} arguments`, call);
      }
      const t = L.mapTypeOf(L.typeOf(call));
      if (t?.kind !== "record") L.badType(call, L.typeOf(call));
      const shape = L.shapes.get(t.shapeId);
      const RUSAGE_FIELDS = [
        "userCPUTime", "systemCPUTime", "maxRSS", "sharedMemorySize",
        "unsharedDataSize", "unsharedStackSize", "minorPageFault",
        "majorPageFault", "swappedOut", "fsRead", "fsWrite", "ipcSent",
        "ipcReceived", "signalsCount", "voluntaryContextSwitches",
        "involuntaryContextSwitches",
      ];
      if (!shape || !shape.fields.every((f) => RUSAGE_FIELDS.includes(f.name) && f.type.kind === "f64")) {
        L.badType(call, L.typeOf(call));
      }
      return {
        kind: "recordLit",
        fields: shape.fields.map((f) => ({
          name: f.name,
          value: {
            kind: "libCall", fn: "process.rusage",
            args: [{ kind: "numLit", value: RUSAGE_FIELDS.indexOf(f.name), type: F64, loc }],
            type: F64, loc,
          } as IrExpr,
        })),
        type: t,
        loc,
      };
    }
    // process.getActiveResourcesInfo() — the loop's own bookkeeping:
    // 'Timeout' per armed timer (a firing, uncleared one included —
    // Node's lifetime) and 'Immediate' per queued, unfired immediate.
    // DIVERGENCE (SEMANTICS.md): resources this runtime does not model
    // as loop handles (TCP wraps, FS requests) are absent from the answer.
    if (member === "getActiveResourcesInfo") {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.getActiveResourcesInfo with ${call.arguments.length} arguments`, call);
      }
      return { kind: "libCall", fn: "process.activeResources", args: [], type: arrayOf(STRING), loc };
    }
    // umask(2): the no-argument form reads without setting (the frontend
    // completes it to the -1 read sentinel); umask(mask) sets and answers
    // the previous mask, Node's shape either way.
    if (member === "umask") {
      if (call.arguments.length > 1) {
        L.noLowering(`process.umask with ${call.arguments.length} arguments`, call);
      }
      const mask: IrExpr =
        call.arguments.length === 1
          ? L.lowerExpr(call.arguments[0]!)
          : { kind: "numLit", value: -1, type: F64, loc };
      if (mask.type.kind !== "f64") {
        L.noLowering("process.umask of non-number masks", call.arguments[0]!);
      }
      return { kind: "libCall", fn: "process.umask", args: [mask], type: F64, loc };
    }
    // chdir(2) — throws Node's fs-shaped error on failure.
    if (member === "chdir") {
      if (call.arguments.length !== 1) {
        L.noLowering(`process.chdir with ${call.arguments.length} arguments`, call);
      }
      const dir = L.lowerExpr(call.arguments[0]!);
      if (dir.type.kind !== "string") {
        L.noLowering("process.chdir of non-string paths", call.arguments[0]!);
      }
      return { kind: "libCall", fn: "process.chdir", args: [dir], type: VOID, loc };
    }
    // getuid(2): POSIX-only target, so the call always answers a number —
    // the plain-f64 result is honest here even though @types/node declares
    // the member optional (that optionality covers Windows). The `?.()`
    // spelling routes here through lowerProcessOptionalMethodCall.
    if (member === "getuid" || member === "getgid") {
      if (call.arguments.length !== 0) {
        L.noLowering(`process.${member} with ${call.arguments.length} arguments`, call);
      }
      return { kind: "libCall", fn: member === "getuid" ? "process.getuid" : "process.getgid", args: [], type: F64, loc };
    }
    // process.kill(pid, signal?) — Node's semantics exactly: the signal is
    // a name string (the runtime resolves Node's signal table; unknown
    // names throw the ERR_UNKNOWN_SIGNAL TypeError), a number (0 probes),
    // or omitted (SIGTERM); a non-int32 pid throws Node's
    // ERR_INVALID_ARG_TYPE TypeError text, and kill(2) failures throw
    // Node's `kill ESRCH`/`kill EPERM` Error. The result is Node's
    // constant true.
    if (member === "kill") {
      if (call.arguments.length < 1 || call.arguments.length > 2) {
        L.noLowering(`process.kill with ${call.arguments.length} arguments`, call);
      }
      const pid = L.lowerExprExpecting(call.arguments[0]!, F64);
      const sigNode = call.arguments[1];
      if (!sigNode) {
        const dflt: IrExpr = { kind: "strLit", value: "SIGTERM", type: STRING, loc };
        return { kind: "libCall", fn: "process.kill", args: [pid, dflt], type: BOOL, loc };
      }
      const sig = L.lowerExpr(sigNode);
      if (sig.type.kind === "f64") {
        return { kind: "libCall", fn: "process.killNum", args: [pid, sig], type: BOOL, loc };
      }
      if (sig.type.kind === "string") {
        return { kind: "libCall", fn: "process.kill", args: [pid, sig], type: BOOL, loc };
      }
      L.noLowering(
        `process.kill with a '${L.fmt(sig.type)}' signal`,
        sigNode,
        "pass a signal name string or number (narrow unions first)",
      );
    }
    if (member === "exit") {
      const arg = call.arguments[0];
      // No argument: the status is process.exitCode (0 while unset).
      if (arg === undefined) return { kind: "libCall", fn: "process.exitDefault", args: [], type: VOID, loc };
      // A value that is not statically a number goes through the validating
      // setter at run time (process.exit("x") throws ERR_INVALID_ARG_TYPE).
      const lowered = L.lowerExpr(arg);
      if (lowered.type.kind === "f64") return { kind: "libCall", fn: "process.exit", args: [lowered], type: VOID, loc };
      const boxed = L.coerceToExpected(lowered, DYN);
      if (boxed.type.kind !== "dyn") L.unsupported("SC1090", arg, `process.exit with a '${L.fmt(lowered.type)}' code`);
      return { kind: "libCall", fn: "process.exitDyn", args: [boxed], type: VOID, loc };
    }
    return null; // process.argv(...) etc. are tsc errors before lowering
  }

/** The lowered Number statics, by member name. The predicate quartet has
 * static C implementations (JS-exact: the ES2015 statics never coerce, so
 * only f64-typed arguments route through — anything else fences honestly
 * instead of folding to false past possible side effects). */
const NUMBER_STATIC_PREDICATES: Record<string, IrLibFn | undefined> = {
  isFinite: "number.isFinite",
  isNaN: "number.isNaN",
  isInteger: "number.isInteger",
  isSafeInteger: "number.isSafeInteger",
};

/** The lift's function type. `(number: unknown) => boolean` is what the
 * standard library declares for all four predicates, and it maps to
 * exactly this — so the lifted closure's type IS the checker's type, in
 * TypeScript as much as in JavaScript. */
const NUMBER_PREDICATE_FN_T: IrType = funcOf([DYN], BOOL);

/** A Number PREDICATE static — `isInteger`, `isFinite`, `isNaN`,
 * `isSafeInteger` — taken as a VALUE rather than called, as a memoized
 * lifted function. The `objectStaticFnValueOf` lift, one surface over.
 *
 * A builtin has no closure representation: it lowers to a libCall at its
 * CALL sites, so the bare member read fences. protobufjs's `util.js`
 * needs the value itself:
 *
 *     util.isInteger = Number.isInteger || function (value) {
 *       return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
 *     };
 *
 * — the static bound once at module scope and called through the
 * property afterwards. This is a genuine VALUE position: `||` yields an
 * OPERAND, not a boolean, so the read escapes and is CALLED. That is
 * precisely the case the capability-test rule (stdlibExistenceTestOf)
 * excludes `&&`/`||` for, and precisely where an opaque identity token
 * would be a silent wrong answer — the read would succeed and the later
 * call would fail as "not a function", or worse, answer for a token. The
 * honest answer is a real function whose body IS the call form's
 * lowering.
 *
 * The body is that lowering plus the kind test the call form gets from
 * the checker instead:
 *
 *     function (v) { if (typeof v === "number") return <number.isX>(v); return false; }
 *
 * `NUMBER_STATIC_PREDICATES` maps each member to a libCall over **f64**,
 * and the ES2015 statics NEVER COERCE — `Number.isInteger("3")` is
 * `false` where the ES5 global `isNaN`'s ToNumber would have said
 * otherwise. So `false` for every non-number kind is not a fallback for
 * an unhandled case, it is the specified answer for it, and the f64 arm
 * is byte-for-byte the static that a spelled-out call site gets. (This
 * is the same fact the call form's own comment states, read in the other
 * direction: it fences non-f64 arguments only because folding to false
 * there would step past the argument's side effects — a lifted body
 * receives an already-evaluated value, so it has no effects left to
 * skip and can answer.)
 *
 * The RECEIVER protocol is `undefined` by construction, and that is
 * decided rather than omitted: all four are properties of the `Number`
 * constructor whose spec algorithms read no `this` at any step, so
 * `f.call(anything, x)` is `f(x)`. The lifted body reads no receiver, so
 * a detached call has nothing to get wrong. (Contrast the `charCodeAt`
 * lift, whose body MUST resolve an ambient receiver — omitting that
 * there made `charCodeAt.call(undefined, 0)` answer 117.)
 *
 * The gate is the checker's OWN mapped type for the read: the lift is
 * built only when that type is exactly `(dyn) => bool`. So the value
 * handed back is what the annotation at the use site promised, and a
 * declaration that reshaped the member keeps its fence rather than being
 * answered in a shape this body does not implement.
 *
 * STATIC builds only. Under --dynamic a JS value is an island HANDLE
 * rather than a dyn node, so the kind test would be asking the wrong
 * question; the island surface owns that build's value position, exactly
 * as the argument-side island arm of the call form does.
 *
 * One divergence, stated: the closure is a fresh allocation per read, so
 * `Number.isInteger === Number.isInteger` is false where Node says true.
 * Both lifts above have the same property; no lowered function value in
 * this compiler carries JS's identity.
 *
 * Memoized per program, per member. Null for everything else — the
 * caller keeps its SC2020 fence. */
  function numberStaticPredicateFnValueOf(
    L: Lowerer,
    expr: ts.PropertyAccessExpression,
    member: string,
  ): IrExpr | null {
    if (L.chainBlocked(expr)) return null;
    if (L.dynamic) return null;
    // The CALL form is lowerNumberStaticCall's — including the arities and
    // the island/nullish argument arms it handles, which must keep their
    // own paths rather than becoming an arity error against a closure.
    const parent = expr.parent;
    if (parent && ts.isCallExpression(parent) && parent.expression === expr) return null;
    const fn = own(NUMBER_STATIC_PREDICATES, member);
    if (fn === undefined) return null;
    const ft = L.mapTypeOf(L.typeOf(expr));
    if (ft === null || ft === undefined || !typeEquals(ft, NUMBER_PREDICATE_FN_T)) return null;
    const loc = locOf(expr);
    const name = numberPredicateLift(L, member, fn, loc);
    return { kind: "closure", fnName: name, captures: [], type: NUMBER_PREDICATE_FN_T, loc };
  }

/** The lifted `(dyn) => bool` body for one predicate, interned per program
   * and per member: `function (v) { if (typeof v === "number") return
   * <number.isX>(v); return false; }`.
   *
   * Both the VALUE position above and the CALL form's dyn argument want
   * exactly this function -- the statics never coerce, so `false` for every
   * non-number kind is the specified answer and the f64 arm is the same
   * static a spelled-out f64 call site gets. Returns the lift's name. */
  function numberPredicateLift(L: Lowerer, member: string, fn: IrLibFn, loc: SrcLoc): string {
    const name = `%number.${member}.value`;
    if (!L.liftedFns.some((f) => f.name === name)) {
      const argId = "v.0";
      const vRef: IrExpr = { kind: "varRef", localId: argId, type: DYN, loc };
      L.liftedFns.push({
        name,
        params: [{ localId: argId, name: "v", type: DYN }],
        returnType: BOOL,
        locals: [{ id: argId, name: "v", type: DYN, mutable: false }],
        body: [
          {
            kind: "if",
            cond: { kind: "dynTest", test: "number", value: vRef, type: BOOL, loc },
            then: [
              {
                kind: "return",
                value: {
                  kind: "libCall",
                  fn,
                  args: [{ kind: "dynCheck", value: vRef, type: F64, loc }],
                  type: BOOL,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          { kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        ],
        loc,
      });
    }
    if (process.env["SCRIPTC_NUMFNVALUE_WHY"] !== undefined) {
      console.error(`[numfnvalue] lift ${loc.file}:${loc.start} ${name}`);
    }
    return name;
  }

/** The Number constants, baked as literals — non-finite ones included
 * (numLits carry NaN and the infinities; both backends spell them). */
const NUMBER_CONSTANTS: Record<string, number | undefined> = {
  MAX_SAFE_INTEGER: 9007199254740991,
  MIN_SAFE_INTEGER: -9007199254740991,
  EPSILON: 2.220446049250313e-16,
  MAX_VALUE: 1.7976931348623157e308,
  MIN_VALUE: 5e-324,
  NaN: NaN,
  POSITIVE_INFINITY: Infinity,
  NEGATIVE_INFINITY: -Infinity,
};

/** Method calls on THE `Number` global: the predicate statics lower to
   * plain C over f64 arguments; `Number.parseFloat`/`Number.parseInt` ARE
   * the global parsers (the spec aliases them), so they get the same
   * island lowering — engine execution under --dynamic, per-site SC2012
   * without it (parseInt takes an explicit radix, like the global). Null
   * for non-Number receivers. */
  export function lowerNumberStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    const member = L.stdlibGlobalMember(access, "Number");
    if (member === null) return null;
    const loc = locOf(call);
    const fn = own(NUMBER_STATIC_PREDICATES, member);
    if (fn !== undefined) {
      if (call.arguments.length !== 1) {
        L.noLowering(`Number.${member} with ${call.arguments.length} arguments`, call);
      }
      const argNode = call.arguments[0]!;
      const arg = L.lowerExpr(argNode);
      // An ISLAND ('any'-typed) argument evaluates the predicate in the
      // engine — the statics never coerce, so the engine's answer over the
      // real value is JS-exact where a static fence would refuse the
      // editorconfig `(value) => Number.isSafeInteger(value)` shape; the
      // boolean exits validated like every island boolean.
      if (arg.type.kind === "jsval") {
        L.requireDynamicApi(`'Number.${member}'`, call);
        const numberGlobal: IrExpr = { kind: "jsOp", op: "globalGet", name: "Number", args: [], type: JSVAL, loc };
        const raw: IrExpr = { kind: "jsOp", op: "callMethod", name: member, args: [numberGlobal, arg], type: JSVAL, loc };
        return { kind: "jsExit", value: raw, type: BOOL, loc };
      }
      if (arg.type.kind !== "f64") {
        // A NUMBER-PLUS-NULLISH argument (`Number.isFinite(value)` over an
        // optional, or over the `number | null | undefined` a nullable
        // clock-skew getter answers): the statics never coerce, so every
        // nullish arm is constantly false while a present number answers
        // exactly. Replace THOSE arms (`?? sentinel`, which keeps a real
        // NaN — NaN is not nullish) with a value the predicate reads as
        // false, then run the f64 static. isNaN's sentinel is 0
        // (isNaN(0) === false); the others take NaN (non-finite,
        // non-integer).
        //
        // The condition is "exactly one f64 arm and every other arm
        // nullish", not a two-arm shape: `??` catches null and undefined
        // and NOTHING else, so the residue it hands the static is exactly
        // the f64 arm. An arm of any other kind would survive the `??` and
        // be read as an f64 it is not, so those keep the fence below — a
        // `number | string` argument is a real question (JS answers false
        // for the string) that this rewrite has no honest answer for.
        const u = arg.type.kind === "union" ? L.unions.get(arg.type.unionId) : undefined;
        if (
          u !== undefined &&
          u.arms.filter((a) => a.kind === "f64").length === 1 &&
          u.arms.every((a) => a.kind === "f64" || isUnitType(a))
        ) {
          const sentinel = member === "isNaN" ? 0 : NaN;
          const coerced: IrExpr = {
            kind: "nullish",
            left: arg,
            right: { kind: "numLit", value: sentinel, type: F64, loc },
            type: F64,
            loc,
          };
          return { kind: "libCall", fn, args: [coerced], type: BOOL, loc };
        }
        // A CHECKED-DYNAMIC argument is the one non-f64 kind that can be
        // ANSWERED rather than fenced. The side-effect worry the fence
        // above exists for does not apply: `arg` is already the lowered
        // value, so nothing is skipped by testing its kind, and the
        // statics never coerce — `false` for every non-number kind is
        // the specified answer, not a fallback. The body is the lift the
        // value position already uses, so the two spellings of the same
        // question compile to the same code.
        //
        // This is `Number.isInteger(max)` over a destructured untyped
        // option (mysql2 → lru.min's `createLRU`), and the shape every
        // untyped JS argument validator has.
        if (arg.type.kind === "dyn") {
          const lift = numberPredicateLift(L, member, fn, loc);
          return { kind: "call", callee: lift, args: [arg], type: BOOL, loc };
        }
        L.noLowering(
          `Number.${member} of '${L.fmt(arg.type)}' values`,
          argNode,
          "the Number statics never coerce — a statically non-number argument is constantly false in JS (narrow unions first, or write the constant)",
        );
      }
      return { kind: "libCall", fn, args: [arg], type: BOOL, loc };
    }
    if (member === "parseFloat" || member === "parseInt") {
      const want = member === "parseFloat" ? 1 : 2;
      if (call.arguments.length !== want) {
        L.noLowering(
          `Number.${member} with ${call.arguments.length} argument${call.arguments.length === 1 ? "" : "s"}`,
          call,
          member === "parseInt" ? "pass an explicit radix: Number.parseInt(s, 10)" : undefined,
        );
      }
      // The spec ALIASES these to the global parsers, and the globals
      // have a static lowering over exactly-typed arguments (num.parseInt
      // / num.parseFloat in scr_string.c). Same function, so the same
      // lowering -- routing only the namespaced spelling to the engine
      // made `Number.parseInt(s, 10)` need --dynamic while a bare
      // `parseInt(s, 10)` beside it compiled.
      //
      // Probed, not forced: the ToNumber/ToString coercions over
      // arbitrary values stay engine territory, exactly as they do for
      // the globals, so a non-string argument still falls through.
      {
        const sProbe = probeLower(L, call.arguments[0]!);
        if (sProbe?.type.kind === "string") {
          if (member === "parseFloat") {
            return { kind: "libCall", fn: "num.parseFloat", args: [sProbe], type: F64, loc };
          }
          const radix = probeLower(L, call.arguments[1]!);
          if (radix?.type.kind === "f64") {
            return { kind: "libCall", fn: "num.parseInt", args: [sProbe, radix], type: F64, loc };
          }
        }
        // A CHECKED-DYNAMIC argument. ECMA 19.2.5 step 1 and 19.2.4 step 1
        // are both `inputString = ToString(string)`, and dyn.toStringCoerce
        // IS that ToString over a dyn value -- the string hint, the user
        // toString/valueOf protocol, "Cannot convert object to primitive
        // value" where the protocol is exhausted, units rendering
        // "null"/"undefined". So the parse composes exactly: coerce, then
        // run the same scr_string.c parser the string arm runs. Nothing is
        // assumed about the dyn's kind, which is why this is an ANSWER and
        // not a guess -- a number, an array, an object with a toString all
        // reach the parser through the conversion JS specifies for them.
        //
        // The reachable shape is a chain the checker types `any`:
        // `Number.parseInt(error?.attrs.code ?? '', 10)` (zapo's
        // WaWamUploader) is a string at run time and reported SC2012.
        if (sProbe?.type.kind === "dyn") {
          const s: IrExpr = { kind: "libCall", fn: "dyn.toStringCoerce", args: [sProbe], type: STRING, loc };
          if (member === "parseFloat") {
            return { kind: "libCall", fn: "num.parseFloat", args: [s], type: F64, loc };
          }
          const radixDyn = probeLower(L, call.arguments[1]!);
          if (radixDyn?.type.kind === "f64") {
            return { kind: "libCall", fn: "num.parseInt", args: [s, radixDyn], type: F64, loc };
          }
        }
      }
      L.requireDynamicApi(`'Number.${member}'`, call);
      const callee: IrExpr = { kind: "jsOp", op: "globalGet", name: member, args: [], type: JSVAL, loc };
      const args = call.arguments.map((a) => L.jsvalIn(L.lowerExpr(a), a));
      const result: IrExpr = { kind: "jsOp", op: "callFn", args: [callee, ...args], type: JSVAL, loc };
      return { kind: "jsExit", value: result, type: F64, loc };
    }
    return null; // other Number statics land on the member fence
  }

/** The Date slice: `Date.now()` and the COMPOSED
   * `new Date(ms?).toISOString()` — the Date object between the two calls
   * never exists (the crypto randomBytes(n).toString(enc) precedent). An
   * omitted constructor argument completes with date.now; a one-argument
   * form takes the milliseconds. String parsing, Y/M/D fields (local-time
   * semantics) stay fenced here. Date VALUES do NOT: lowerNew builds one
   * (lower-classes.ts), and lowerDateMethodCall above reads getTime,
   * valueOf, toISOString and the seven getUTC* off it. This function
   * keeps the COMPOSED forms because they never materialise the Date at
   * all, which is still the cheaper lowering where it applies.
   * Null when this is neither form. */
  /** One numeric argument of a Date constructor / Date.UTC. In a JavaScript
   * source an argument the checker types `string` or `boolean` (a regex
   * capture group: `new Date(year, month, matches[3])`) is converted by the
   * function itself with ToNumber, exactly like `Number(x)`; every other
   * argument lowers at its own number type as before. TypeScript sources keep
   * the type error they already had. */
  export function lowerDateNumArg(L: Lowerer, a: ts.Expression): IrExpr {
    if (isJsSourceFile(a.getSourceFile())) {
      const k = L.mapTypeOf(L.typeOf(a))?.kind;
      if (k === "string") {
        const v = L.lowerExpr(a);
        if (v.type.kind === "string") return { kind: "libCall", fn: "num.fromString", args: [v], type: F64, loc: locOf(a) };
        return L.coerceToExpected(v, F64);
      }
      if (k === "bool") {
        const v = L.lowerExpr(a);
        if (v.type.kind === "bool") {
          const loc = locOf(a);
          return { kind: "ternary", cond: v, then: { kind: "numLit", value: 1, type: F64, loc }, else_: { kind: "numLit", value: 0, type: F64, loc }, type: F64, loc };
        }
        return L.coerceToExpected(v, F64);
      }
    }
    return L.lowerExprExpecting(a, F64);
  }

  export function lowerDateCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    const loc = locOf(call);
    if (L.stdlibGlobalMember(access, "Date") === "now") {
      if (call.arguments.length !== 0) {
        L.noLowering(`Date.now with ${call.arguments.length} arguments`, call);
      }
      return { kind: "libCall", fn: "date.now", args: [], type: F64, loc };
    }
    // Date.UTC(year[, month[, date[, hours[, minutes[, seconds[, ms]]]]]]):
    // a pure function of its numbers — the runtime's MakeDay/MakeTime/
    // TimeClip. Omitted trailing arguments complete with the spec's
    // defaults (month 0, date 1, time parts 0); tsc pins every present
    // argument to number, so the seven-f64 ABI is exact.
    if (L.stdlibGlobalMember(access, "Date") === "UTC") {
      if (call.arguments.length < 1 || call.arguments.length > 7 ||
          call.arguments.some((a) => ts.isSpreadElement(a))) {
        L.noLowering(`Date.UTC with ${call.arguments.length} arguments`, call);
      }
      const defaults = [0, 0, 1, 0, 0, 0, 0]; // year is always present (arity ≥ 1)
      const args: IrExpr[] = [];
      for (let i = 0; i < 7; i++) {
        const a = call.arguments[i];
        args.push(a !== undefined
          ? lowerDateNumArg(L, a)
          : { kind: "numLit", value: defaults[i]!, type: F64, loc });
      }
      return { kind: "libCall", fn: "date.utc", args, type: F64, loc };
    }
    // Date.parse(string): the same V8 date-string parser new Date(string)
    // uses (scr_date_parse_get_time, scr_lib.c), so the value is V8's for
    // every string. A non-string argument (tsc accepts any value) is fenced:
    // its ToString is not modelled here.
    if (L.stdlibGlobalMember(access, "Date") === "parse") {
      if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) {
        L.noLowering(`Date.parse with ${call.arguments.length} arguments`, call);
      }
      const arg = L.lowerExpr(call.arguments[0]!);
      if (arg.type.kind !== "string") {
        L.noLowering(
          `Date.parse of '${L.fmt(arg.type)}' values`,
          call.arguments[0]!,
          "Date.parse takes a string — narrow the union to string first",
        );
      }
      return { kind: "libCall", fn: "date.parseGetTime", args: [arg], type: F64, loc };
    }
    if (
      access.name.text !== "toISOString" &&
      access.name.text !== "getTime" &&
      access.name.text !== "getHours"
    ) {
      return null;
    }
    const recv = access.expression;
    if (!ts.isNewExpression(recv) || !ts.isIdentifier(recv.expression)) return null;
    const sym = L.resolveValueSymbol(recv.expression);
    if (!sym || sym.name !== "Date" || !L.isStdlibSymbol(sym)) return null;
    if (access.name.text === "getHours") {
      // The composed `new Date().getHours()` read -- the LOCAL-time hour of
      // the live clock. Any `new Date(arg).getHours()` is declined here (null)
      // and served by lowerDateMethodCall over the Date VALUE, whose local
      // fields read the host zone database per instant (scr_date.c's
      // scr_date_tza: POSIX localtime/gmtime, Windows
      // SystemTimeToTzSpecificLocalTimeEx, which carries zone history where
      // the CRT's localtime does not).
      if (call.arguments.length !== 0) {
        L.noLowering("getHours with arguments", call);
      }
      const hourCtorArgs = recv.arguments ?? [];
      if (hourCtorArgs.length !== 0) return null;
      const hourMs: IrExpr = { kind: "libCall", fn: "date.now", args: [], type: F64, loc };
      return { kind: "libCall", fn: "date.getHours", args: [hourMs], type: F64, loc };
    }
    if (access.name.text === "getTime") {
      // The composed `new Date(x).getTime()` read — the Date value
      // between the two never materializes (the toISOString precedent).
      // new Date().getTime() IS Date.now(); the STRING form is V8's date
      // parser (scr_date_parse_get_time), the same one Date.parse uses. The
      // ms form is pointless composition; the fence points at the value.
      if (call.arguments.length !== 0) {
        L.noLowering("getTime with arguments", call);
      }
      const ctorArgs = recv.arguments ?? [];
      if (ctorArgs.length === 0) {
        return { kind: "libCall", fn: "date.now", args: [], type: F64, loc };
      }
      // The field constructor (year, month, ...) is local-time and builds a
      // real Date value (date.newParts), which the ordinary member path reads.
      if (ctorArgs.length !== 1) return null;
      const arg = L.lowerExpr(ctorArgs[0]!);
      if (arg.type.kind !== "string") {
        L.noLowering(
          `new Date of '${L.fmt(arg.type)}' values composed with .getTime()`,
          ctorArgs[0]!,
          arg.type.kind === "f64"
            ? "new Date(ms).getTime() is the ms value — use it directly (or Date.now())"
            : "the composed form parses date STRINGS — narrow unions first",
        );
      }
      return { kind: "libCall", fn: "date.parseGetTime", args: [arg], type: F64, loc };
    }
    if (call.arguments.length !== 0) {
      L.noLowering("toISOString with arguments", call);
    }
    const ctorArgs = recv.arguments ?? [];
    let ms: IrExpr;
    if (ctorArgs.length === 0) {
      ms = { kind: "libCall", fn: "date.now", args: [], type: F64, loc };
    } else if (ctorArgs.length === 1) {
      const arg = L.lowerExpr(ctorArgs[0]!);
      if (arg.type.kind !== "f64") {
        L.noLowering(
          `new Date of '${L.fmt(arg.type)}' values`,
          ctorArgs[0]!,
          "only the milliseconds form composes — new Date(ms).toISOString(); date-string parsing has no lowering",
        );
      }
      ms = arg;
    } else {
      return null; // the field constructor builds a real Date; the member path reads it
    }
    return { kind: "libCall", fn: "date.toISOString", args: [ms], type: STRING, loc };
  }

/** The WHATWG encoder pair, COMPOSED: `new TextDecoder().decode(bytes)`
   * and `new TextEncoder().encode(s)` — the encoder object between the two
   * calls never exists (the crypto/Date precedent; bare construction is
   * fenced in lowerNew with the composed hint). decode is the runtime's
   * WHATWG utf-8 decode with the leading BOM stripped; a zero-argument
   * decode() is "" like the spec's. encode IS Buffer.from(s, "utf8") —
   * ScrStr storage is well-formed UTF-8, so the bytes are identical (lone
   * surrogates became U+FFFD at string construction, exactly what the
   * spec's encoder emits). Null when this is neither composed form. */
  /** True when `node`'s checker type is the STDLIB interface `name` —
   * provenance, not the name, so a user's own same-named interface never
   * matches (isTimerHandleTyped's technique, for a stored instance whose
   * IR type alone cannot discriminate it). */
  /** The codec global (TextEncoder/TextDecoder) a value symbol denotes for this
   * lowerer: the stdlib global, or a program's proven ambient shadow (codec-shadow.ts). */
  function codecOfLowerer(L: Lowerer, symbol: ts.Symbol | null | undefined): CodecGlobalName | null {
    return codecGlobalName(
      { checker: L.checker, isStdlibFile: L.isStdlibFile, isStdlibSymbol: (s) => L.isStdlibSymbol(s) },
      symbol ?? undefined,
    );
  }

  function isStdlibInstanceOf(L: Lowerer, node: ts.Expression, name: string): boolean {
    const t = L.typeOf(node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== name) return false;
    // A program's ambient `declare const TextDecoder` shadow whose type alias is proven
    // to be the codec's own shape (codec-shadow.ts) is the same instance type.
    if (codecOfLowerer(L, sym) === name) return true;
    return L.checker.declarationsOf(sym).some(
      (d) => (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) && L.isStdlibFile(d.getSourceFile()),
    );
  }

  /** The stream flag of a decode's options argument: only a literal true or false (or an absent, null or
   * undefined option: a flush) lowers. Node reads `options.stream` truthily, so anything else refuses by name. */
  function decodeStreamOption(L: Lowerer, opt0: ts.Expression | undefined): boolean {
    let opt = opt0;
    while (opt !== undefined && (ts.isAsExpression(opt) || ts.isParenthesizedExpression(opt))) opt = opt.expression;
    if (opt === undefined || opt.kind === ts.SyntaxKind.NullKeyword) return false;
    if (ts.isIdentifier(opt) && opt.text === "undefined") return false;
    if (!ts.isObjectLiteralExpression(opt)) {
      L.noLowering("decode with a non-literal options object", opt, "pass the options inline: decode(bytes, { stream: true })");
    }
    let stream = false;
    for (const p of opt.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text !== "stream") {
        if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) continue;
        L.noLowering("decode with a spread in its options", p, "pass the options inline: decode(bytes, { stream: true })");
      }
      const v = p.initializer;
      if (v.kind === ts.SyntaxKind.TrueKeyword) stream = true;
      else if (v.kind === ts.SyntaxKind.FalseKeyword) stream = false;
      else L.noLowering("decode with a non-literal stream option", v, "the stream option must be the literal true or false");
    }
    return stream;
  }

  export function lowerTextCodecCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    const member = access.name.text;
    if (member !== "decode" && member !== "encode" && member !== "encodeInto") return null;
    const recv = access.expression;
    let cls: string | undefined;
    /** The `new TextEncoder()` node when the receiver IS the construction
     * (`new TextEncoder().encode(s)`); absent when the instance was STORED
     * first, the shape real code uses — one module-level codec reused
     * everywhere. A stored codec is safe to serve: both are STATELESS
     * (types.ts maps them to their constant `encoding`) because the
     * constructor fences every argument, so the call needs nothing from
     * the receiver but its existence. */
    let ctorNode: ts.NewExpression | null = null;
    if (ts.isNewExpression(recv) && ts.isIdentifier(recv.expression)) {
      const codec = codecOfLowerer(L, L.resolveValueSymbol(recv.expression));
      if (codec === null) return null;
      cls = codec;
      ctorNode = recv;
    } else if ((member === "encode" || member === "encodeInto") && isStdlibInstanceOf(L, recv, "TextEncoder")) {
      cls = "TextEncoder";
    } else if (member === "decode" && isStdlibInstanceOf(L, recv, "TextDecoder")) {
      cls = "TextDecoder";
    }
    if (
      !(cls === "TextDecoder" && member === "decode") &&
      !(cls === "TextEncoder" && (member === "encode" || member === "encodeInto"))
    ) {
      return null;
    }
    const loc = locOf(call);
    const ctorArgs = ctorNode?.arguments ?? [];
    if (cls === "TextDecoder") {
      // The stream option (the second argument): only a literal true or false, or an absent,
      // null or undefined option (a flush), lowers. Node reads `options.stream` truthily.
      const stream = decodeStreamOption(L, call.arguments[1]);
      const argNode = call.arguments[0];
      const undefinedInput = argNode === undefined || (ts.isIdentifier(argNode) && argNode.text === "undefined");
      const streamFlag: IrExpr = { kind: "numLit", value: stream ? 1 : 0, type: F64, loc };
      if (ctorNode !== null) {
        // A COMPOSED decoder: a fresh one per call, so the immortal form serves a flush and a fresh
        // heap-free call serves a stream (its pending state is dropped, Node's answer for an unshared decoder).
        const spec = decoderCtorSpec(L, ctorNode);
        const nameLit: IrExpr = { kind: "strLit", value: spec.enc, type: STRING, loc };
        const flagsLit: IrExpr = { kind: "numLit", value: spec.flags, type: F64, loc };
        const immortal: IrExpr =
          spec.enc !== "utf-8"
            ? { kind: "libCall", fn: "text.decoderNamed", args: [nameLit, flagsLit], type: STRING, loc }
            : spec.flags === 0
              ? { kind: "libCall", fn: "text.decoder", args: [], type: STRING, loc }
              : { kind: "libCall", fn: "text.decoderOpt", args: [flagsLit], type: STRING, loc };
        if (undefinedInput) return { kind: "strLit", value: "", type: STRING, loc };
        const arg = L.lowerExpr(argNode!);
        if (stream) {
          if (arg.type.kind === "dyn") {
            return { kind: "libCall", fn: "text.decodeFreshDyn", args: [nameLit, flagsLit, arg], type: STRING, loc };
          }
          if (arg.type.kind === "bytes") {
            return { kind: "libCall", fn: "text.decodeFresh", args: [nameLit, flagsLit, arg], type: STRING, loc };
          }
          L.noLowering(
            `TextDecoder.decode of '${L.fmt(arg.type)}' values`,
            argNode!,
            "a Uint8Array, Buffer, typed array or ArrayBuffer input decodes",
          );
        }
        if (arg.type.kind === "dyn") {
          return spec.enc === "utf-8" && spec.flags === 0
            ? { kind: "libCall", fn: "text.decodeDyn", args: [arg], type: STRING, loc }
            : { kind: "libCall", fn: "text.decodeOptDyn", args: [immortal, arg], type: STRING, loc };
        }
        if (arg.type.kind === "bytes" && arg.type.elem !== "u8") {
          return { kind: "libCall", fn: "text.decodeView", args: [immortal, arg], type: STRING, loc };
        }
        if (!(arg.type.kind === "bytes" && arg.type.elem === "u8")) {
          L.noLowering(
            `TextDecoder.decode of '${L.fmt(arg.type)}' values`,
            argNode!,
            "a Uint8Array, Buffer, typed array or ArrayBuffer input decodes",
          );
        }
        return spec.enc === "utf-8" && spec.flags === 0
          ? { kind: "libCall", fn: "text.decode", args: [arg], type: STRING, loc }
          : { kind: "libCall", fn: "text.decodeOpt", args: [immortal, arg], type: STRING, loc };
      }
      // A STORED decoder: its heap codec carries the pending state across calls, so every call goes through it.
      const decoder = L.lowerExpr(recv);
      if (undefinedInput) {
        return { kind: "libCall", fn: "text.decodeEnd", args: [decoder, streamFlag], type: STRING, loc };
      }
      const arg = L.lowerExpr(argNode!);
      if (arg.type.kind === "dyn") {
        return { kind: "libCall", fn: "text.decodeStateDyn", args: [decoder, arg, streamFlag], type: STRING, loc };
      }
      if (arg.type.kind === "bytes") {
        return { kind: "libCall", fn: "text.decodeState", args: [decoder, arg, streamFlag], type: STRING, loc };
      }
      L.noLowering(
        `TextDecoder.decode of '${L.fmt(arg.type)}' values`,
        argNode!,
        "a Uint8Array, Buffer, typed array or ArrayBuffer input decodes",
      );
    }
    if (ctorArgs.length > 0) {
      L.noLowering("new TextEncoder with arguments", recv);
    }
    if (member === "encodeInto") return lowerEncodeInto(L, call, recv, loc);
    if (call.arguments.length !== 1) {
      L.noLowering(
        `TextEncoder.encode with ${call.arguments.length} arguments`,
        call,
        call.arguments.length === 0 ? "pass the string (a zero-argument encode is an empty Uint8Array)" : undefined,
      );
    }
    const s = L.lowerExprExpecting(call.arguments[0]!, STRING);
    const enc: IrExpr = { kind: "strLit", value: "utf8", type: STRING, loc };
    // TextEncoder.encode answers a plain Uint8Array; buffer.fromStr is
    // shared with Buffer.from(string), so the flavor is stamped here.
    return {
      kind: "libCall",
      fn: "bytes.markPlain",
      args: [{ kind: "libCall", fn: "buffer.fromStr", args: [s, enc], type: BYTES_U8, loc }],
      type: BYTES_U8,
      loc,
    };
  }

/** `enc.encodeInto(src, dest)` — the WHATWG encoder's IN-PLACE half.
   *
   * Two facts make this exact rather than approximate, and both are
   * already in the tree:
   *
   *  1. THE TRUNCATION. `scr_bytes_write_str` (Buffer.prototype.write's
   *     runtime) already backs a split multi-byte sequence off to its lead
   *     byte — "whole chars only" — which is the encodeInto rule verbatim
   *     ("partially encoded characters will not be written"). So `written`
   *     is that call's own return value, with the length argument omitted
   *     so the budget IS the destination's length. No new runtime unit,
   *     no new always-linked byte.
   *
   *  2. THE COUNT. `read` is UTF-16 CODE UNITS, and the bytes just written
   *     say how many: every non-continuation byte starts one code point,
   *     which is one code unit below U+10000 and a surrogate PAIR — two —
   *     at or above it, and the UTF-8 lead byte for that boundary is
   *     exactly 0xF0. So the count is a walk of the written prefix, and it
   *     needs nothing from the source string.
   *
   * Counting off the OUTPUT is also what makes the lone-surrogate corner
   * come out right for free. ScrStr storage is well-formed UTF-8 (a lone
   * surrogate became U+FFFD at string construction — the documented
   * divergence), so a source Node would have read as one code unit and
   * written as three bytes is stored as one U+FFFD and written as the same
   * three bytes; the lead byte 0xEF counts 1, which is Node's `read`.
   * Measured against Node v25.9.0 across the truncation corners — a
   * destination too small for the last character, a destination of length
   * 0, an astral character straddling the boundary, an unpaired surrogate
   * at and one byte under its three-byte cost.
   *
   * The result is the checker's own EncodeIntoResult record, so a
   * destructuring consumer and a `.written` reader see the shape the rest
   * of the program agreed on. A destination that is not bytes<u8> fences:
   * ArrayBuffer values have no representation, and encodeInto's whole
   * point is writing THROUGH the argument (a subarray view aliases its
   * backing — lower-containers' subarray discipline — which is what
   * zapo's `writeUtf8` relies on). */
  function lowerEncodeInto(L: Lowerer, call: ts.CallExpression, recv: ts.Expression, loc: SrcLoc): IrExpr {
    if (call.arguments.length !== 2) {
      L.noLowering(
        `TextEncoder.encodeInto with ${call.arguments.length} arguments`,
        call,
        "encodeInto takes the source string and the destination Uint8Array",
      );
    }
    const src = L.lowerExprExpecting(call.arguments[0]!, STRING);
    const destNode = call.arguments[1]!;
    const destRaw = L.lowerExpr(destNode);
    // A checked-dynamic destination: a Uint8Array/Buffer is accepted at runtime, anything else throws
    // Node's ERR_INVALID_ARG_TYPE (text.destDyn, scr_json.c). It then writes through the same payload.
    const dest: IrExpr = destRaw.type.kind === "dyn"
      ? { kind: "libCall", fn: "text.destDyn", args: [destRaw], type: BYTES_U8, loc: destRaw.loc }
      : destRaw;
    if (!(dest.type.kind === "bytes" && dest.type.elem === "u8")) {
      L.noLowering(
        `TextEncoder.encodeInto into '${L.fmt(dest.type)}' values`,
        destNode,
        "the destination is a Uint8Array or Buffer (ArrayBuffer values have no representation)",
      );
    }
    // The RESULT record comes from the checker, not from a shape this
    // lowering invents: consumers already read `read`/`written` off that
    // type, and a shape of our own would not be the one they hold.
    const resT = L.mapTypeOf(L.typeOf(call));
    const shape = resT !== null && resT.kind === "record" ? L.shapes.get(resT.shapeId) : undefined;
    const numeric = (name: string): boolean =>
      shape !== undefined && shape.fields.some((f) => f.name === name && f.type.kind === "f64");
    if (resT === null || resT.kind !== "record" || shape === undefined ||
        shape.fields.length !== 2 || !numeric("read") || !numeric("written")) {
      L.noLowering(
        "TextEncoder.encodeInto's result type",
        call,
        "the answer is the two-number { read, written } record encodeInto is declared to return",
      );
    }
    const helper = internEncodeIntoHelper(L, resT, loc);
    return { kind: "call", callee: helper, args: [src, dest], type: resT, loc };
  }

/** One `%text.encodeInto(s, dest)` per RESULT SHAPE, memoized per program:
   *
   *   %text.encodeInto(s, d) {
   *     w = d.write(s, "utf8", 0);      // whole characters only
   *     r = 0; i = 0;
   *     while (i < w) {
   *       b = d[i];
   *       if ((b & 0xC0) !== 0x80) r = r + (b < 0xF0 ? 1 : 2);
   *       i = i + 1;
   *     }
   *     return { read: r, written: w };
   *   }
   *
   * A lifted function and not an inline expression because `read` is a
   * walk, and because the destination must be evaluated ONCE — it is an
   * lvalue the write goes through, and re-lowering `buf.subarray(off)` for
   * the count would walk a second view. */
  function internEncodeIntoHelper(L: Lowerer, resT: IrType & { kind: "record" }, loc: SrcLoc): string {
    const key = `text:encodeInto:${resT.shapeId}`;
    const found = L.arrHofHelpers.get(key);
    if (found !== undefined) return found;
    const name = `%text.encodeInto.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, name);
    const s = (): IrExpr => ({ kind: "varRef", localId: "s.0", type: STRING, loc });
    const d = (): IrExpr => ({ kind: "varRef", localId: "d.0", type: BYTES_U8, loc });
    const w = (): IrExpr => ({ kind: "varRef", localId: "w.0", type: F64, loc });
    const r = (): IrExpr => ({ kind: "varRef", localId: "r.0", type: F64, loc });
    const i = (): IrExpr => ({ kind: "varRef", localId: "i.0", type: F64, loc });
    const b = (): IrExpr => ({ kind: "varRef", localId: "b.0", type: F64, loc });
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    const bin = (op: "+" | "&", left: IrExpr, right: IrExpr): IrExpr =>
      ({ kind: "bin", op, left, right, type: F64, loc });
    const test = (op: "<" | "!==", left: IrExpr, right: IrExpr): IrExpr =>
      ({ kind: "bin", op, left, right, type: BOOL, loc });
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "w.0",
        // The LENGTH argument is omitted, so the runtime's budget is the
        // destination's own length — encodeInto's "as much as fits".
        init: {
          kind: "bytesIntrinsic",
          method: "writeStr",
          receiver: d(),
          args: [s(), { kind: "strLit", value: "utf8", type: STRING, loc }, num(0)],
          type: F64,
          loc,
        },
        loc,
      },
      { kind: "varDecl", localId: "r.0", init: num(0), loc },
      { kind: "varDecl", localId: "i.0", init: num(0), loc },
      {
        kind: "while",
        cond: test("<", i(), w()),
        body: [
          {
            kind: "varDecl",
            localId: "b.0",
            init: { kind: "bytesIntrinsic", method: "get", receiver: d(), args: [i()], type: F64, loc },
            loc,
          },
          {
            // A CONTINUATION byte (10xxxxxx) continues a code point that
            // an earlier lead byte already counted.
            kind: "if",
            cond: test("!==", bin("&", b(), num(0xc0)), num(0x80)),
            then: [
              {
                kind: "assign",
                localId: "r.0",
                value: bin("+", r(), {
                  // 0xF0 is the four-byte lead boundary, which is exactly
                  // the U+10000 boundary UTF-16 spends a surrogate pair on.
                  kind: "ternary",
                  cond: test("<", b(), num(0xf0)),
                  then: num(1),
                  else_: num(2),
                  type: F64,
                  loc,
                }),
                loc,
              },
            ],
            else_: null,
            loc,
          },
          { kind: "assign", localId: "i.0", value: bin("+", i(), num(1)), loc },
        ],
        loc,
      },
      {
        kind: "return",
        value: {
          kind: "recordLit",
          fields: [
            { name: "read", value: r() },
            { name: "written", value: w() },
          ],
          type: resT,
          loc,
        },
        loc,
      },
    ];
    const locals: IrLocal[] = [
      { id: "s.0", name: "s", type: STRING, mutable: false },
      { id: "d.0", name: "d", type: BYTES_U8, mutable: false },
      { id: "w.0", name: "w", type: F64, mutable: false },
      { id: "r.0", name: "r", type: F64, mutable: true },
      { id: "i.0", name: "i", type: F64, mutable: true },
      { id: "b.0", name: "b", type: F64, mutable: false },
    ];
    const fn: IrFunction = {
      name,
      params: [
        { localId: "s.0", name: "s", type: STRING },
        { localId: "d.0", name: "d", type: BYTES_U8 },
      ],
      returnType: resT,
      locals,
      body,
      loc,
    };
    L.liftedFns.push(fn);
    return name;
  }

/** `String.fromCodePoint(...points)`, interned once per program. Takes
   * the WHOLE argument list as one f64[] and answers one string:
   *
   *   %str.codePoints(points) {
   *     units = [];
   *     for (i = 0; i < points.length; i++) {
   *       cp = points[i];
   *       if (!(cp >= 0) || !(cp <= 0x10FFFF) || cp !== cp || cp % 1 !== 0)
   *         throw RangeError(`Invalid code point ${cp}`);
   *       if (cp < 0x10000) units.push(cp);
   *       else { v = cp - 0x10000;
   *              units.push(0xD800 + (v - v % 1024) / 1024);
   *              units.push(0xDC00 + v % 1024); }
   *     }
   *     return String.fromCharCode(units);   // ONE call, all the units
   *   }
   *
   * No new runtime unit: `scr_str_from_units` — the one `fromCharCode`
   * already calls — recombines an adjacent surrogate pair into the code
   * point and UTF-8 encodes it.
   *
   * ONE call over the whole unit list is the load-bearing part, and it is
   * what a per-argument encoder cannot do. fromCodePoint appends UTF-16
   * CODE UNITS, so two adjacent lone-surrogate ARGUMENTS form a real pair:
   * Node's `String.fromCodePoint(0xD83D, 0xDE00)` is U+1F600. Encoding each
   * argument on its own and concatenating hands `scr_str_from_units` a
   * one-unit array per argument, where the pairing lookahead has nothing to
   * look ahead at, so each lone surrogate meets divergence 1's storage
   * policy separately and the answer is two U+FFFD. Measured against Node
   * on both backends before and after; fixture 3554 pins it.
   *
   * Collecting the units first also makes the SPREAD form fall out: a
   * spread is already an f64[] of code points, so it is the same call.
   *
   * The three refusals in the guard are the spec's, and each is spelled so
   * that the exceptional Numbers fall on the right side: NaN fails
   * `cp >= 0`, Infinity fails `cp <= 0x10FFFF`, and `cp % 1 !== 0` catches
   * fractions while leaving -0 alone (`-0 % 1` is `-0`, and `-0 !== 0` is
   * false — Node's `String.fromCodePoint(-0)` is U+0000, not a throw).
   * The message carries the RAW argument through the static ToString, the
   * budget checker's convention. */
  function internCodePointEncoder(L: Lowerer, loc: SrcLoc): string {
    const key = "str:fromCodePoint";
    const found = L.arrHofHelpers.get(key);
    if (found !== undefined) return found;
    const name = "%str.codePoints";
    L.arrHofHelpers.set(key, name);
    const listT = arrayOf(F64);
    const points = (): IrExpr => ({ kind: "varRef", localId: "ps.0", type: listT, loc });
    const out = (): IrExpr => ({ kind: "varRef", localId: "u.0", type: listT, loc });
    const i = (): IrExpr => ({ kind: "varRef", localId: "i.0", type: F64, loc });
    const cp = (): IrExpr => ({ kind: "varRef", localId: "cp.0", type: F64, loc });
    const v = (): IrExpr => ({ kind: "varRef", localId: "v.0", type: F64, loc });
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    const bin = (op: "+" | "-" | "*" | "/" | "%", left: IrExpr, right: IrExpr): IrExpr =>
      ({ kind: "bin", op, left, right, type: F64, loc });
    const test = (op: "<" | ">" | "!==", left: IrExpr, right: IrExpr): IrExpr =>
      ({ kind: "bin", op, left, right, type: BOOL, loc });
    const or = (left: IrExpr, right: IrExpr): IrExpr =>
      ({ kind: "logical", op: "||", left, right, type: BOOL, loc });
    const push = (value: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "arrIntrinsic", method: "push", receiver: out(), args: [value], type: F64, loc },
      loc,
    });
    // `!(cp >= 0)` and `!(cp <= max)` spelled as the strict complements, so
    // NaN — which compares false either way — lands in the throw.
    const bad = or(
      or(test("<", cp(), num(0)), test(">", cp(), num(0x10ffff))),
      or(
        test("!==", cp(), cp()), // NaN
        test("!==", bin("%", cp(), num(1)), num(0)),
      ),
    );
    const throwBad: IrStmt = {
        kind: "if",
        cond: bad,
        then: [
          {
            kind: "throw",
            value: {
              kind: "libCall",
              fn: "error.new",
              args: [
                {
                  kind: "strConcat",
                  left: { kind: "strLit", value: "Invalid code point ", type: STRING, loc },
                  right: { kind: "toString", operand: cp(), type: STRING, loc },
                  type: STRING,
                  loc,
                },
              ],
              type: { kind: "object", className: "%RangeError" },
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      };
    // UTF16EncodeCodePoint, appending UNITS to the shared list rather than
    // producing a string per argument.
    const encodeOne: IrStmt = {
      kind: "if",
      cond: test("<", cp(), num(0x10000)),
      then: [push(cp())],
      else_: [
        { kind: "assign", localId: "v.0", value: bin("-", cp(), num(0x10000)), loc },
        push(bin("+", num(0xd800), bin("/", bin("-", v(), bin("%", v(), num(1024))), num(1024)))),
        push(bin("+", num(0xdc00), bin("%", v(), num(1024)))),
      ],
      loc,
    };
    const body: IrStmt[] = [
      { kind: "varDecl", localId: "u.0", init: { kind: "arrayLit", elems: [], type: listT, loc }, loc },
      { kind: "varDecl", localId: "i.0", init: num(0), loc },
      {
        kind: "while",
        cond: {
          kind: "bin", op: "<", left: i(),
          right: { kind: "arrIntrinsic", method: "length", receiver: points(), args: [], type: F64, loc },
          type: BOOL, loc,
        },
        body: [
          { kind: "varDecl", localId: "cp.0", init: { kind: "arrayGet", arr: points(), index: i(), type: F64, loc }, loc },
          throwBad,
          encodeOne,
          { kind: "assign", localId: "i.0", value: bin("+", i(), num(1)), loc },
        ],
        loc,
      },
      // ONE fromCharCode over every unit: this is where an adjacent
      // surrogate pair contributed by two separate ARGUMENTS recombines.
      {
        kind: "return",
        value: { kind: "libCall", fn: "string.fromCharCode", args: [out()], type: STRING, loc },
        loc,
      },
    ];
    L.liftedFns.push({
      name,
      params: [{ localId: "ps.0", name: "ps", type: listT }],
      returnType: STRING,
      locals: [
        { id: "ps.0", name: "ps", type: listT, mutable: true },
        { id: "u.0", name: "u", type: listT, mutable: false },
        { id: "i.0", name: "i", type: F64, mutable: true },
        { id: "cp.0", name: "cp", type: F64, mutable: true },
        { id: "v.0", name: "v", type: F64, mutable: true },
      ],
      body,
      loc,
    });
    return name;
  }

/** `String.fromCharCode(...codes)` on THE String global: every argument
   * lowers as a number and packs into ONE f64[] array-literal argument
   * (the path.join convention) — or ONE whole-array spread forwards the
   * array itself. `String.fromCodePoint(...)` rides the encoder above with
   * ONE call over the whole argument list, packed the same way — the
   * spec's loop order is preserved inside the helper (it validates and
   * encodes left to right, so `String.fromCodePoint(65, -1)` still throws
   * naming -1, and nothing observes the partial result), and because every
   * unit reaches `scr_str_from_units` in one array, two adjacent
   * lone-surrogate arguments recombine the way Node's do. The SPREAD form
   * lowers too: a spread is already the f64[] the helper wants.
   * `String.raw` is handled below. Null for non-String receivers. */
  export function lowerStringStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    const member = L.stdlibGlobalMember(access, "String");
    if (member === "fromCodePoint") {
      const loc0 = locOf(call);
      if (call.arguments.length === 0) return { kind: "strLit", value: "", type: STRING, loc: loc0 };
      const cpSpread = call.arguments.find(ts.isSpreadElement);
      let packed: IrExpr;
      if (cpSpread) {
        // A whole-array spread forwards the array itself, the
        // fromCharCode convention. Mixing a spread with plain arguments
        // would need a runtime concat of the two, which nothing spells.
        if (call.arguments.length !== 1) {
          L.noLowering(
            "String.fromCodePoint with a mixed spread call",
            call,
            "spread a whole array (String.fromCodePoint(...points)) or pass plain arguments",
          );
        }
        packed = L.lowerExprExpecting(cpSpread.expression, arrayOf(F64));
      } else {
        packed = {
          kind: "arrayLit",
          elems: call.arguments.map((a) => L.lowerExprExpecting(a, F64)),
          type: arrayOf(F64),
          loc: loc0,
        };
      }
      const helper = internCodePointEncoder(L, loc0);
      return { kind: "call", callee: helper, args: [packed], type: STRING, loc: loc0 };
    }
    if (member !== "fromCharCode" && member !== "raw") return null;
    const loc = locOf(call);
    // String.raw(template, ...substitutions): the template's `raw` member
    // is a string[] read off any record that carries one (the lib's
    // parameter type — an object literal or a TemplateStringsArray-shaped
    // record); each substitution stringifies through the static ToString
    // (numbers/booleans/strings — the toString node; records print
    // "[object Object]" there like JS) and packs into ONE string[]
    // literal, the fromCharCode convention. The runtime interleaves per
    // the spec's loop.
    if (member === "raw") {
      if (call.arguments.length < 1 || call.arguments.some((a) => ts.isSpreadElement(a))) {
        L.noLowering(
          `String.raw with ${call.arguments.length === 0 ? "no template" : "spread substitutions"}`,
          call,
        );
      }
      const tmplNode = call.arguments[0]!;
      const rawT = arrayOf(STRING);
      let raw: IrExpr | null = null;
      // The INLINE object literal — `String.raw({ raw: [...] }, ...subs)`,
      // the exact spelling the comment above advertises and the hint below
      // prints. Lower its `raw` initializer DIRECTLY at string[] instead of
      // building a record first: the lib types the parameter
      // `{ raw: readonly any[] | ArrayLike<string> }`, and that contextual
      // type widens the literal's field to a UNION, which the exact-equality
      // check below then refuses. A separately-declared `const obj = { raw:
      // [...] }` keeps string[] and always worked, so the advertised form was
      // the only one that did not — the fence fired on its own hint.
      // Exactly one property, so no sibling initializer's side effects can be
      // dropped by not lowering the object; anything else keeps the record
      // path unchanged.
      if (ts.isObjectLiteralExpression(tmplNode) && tmplNode.properties.length === 1) {
        const only = tmplNode.properties[0]!;
        if (ts.isPropertyAssignment(only) && !ts.isComputedPropertyName(only.name) && only.name.getText() === "raw") {
          raw = L.lowerExprExpecting(only.initializer, rawT);
          if (!typeEquals(raw.type, rawT)) raw = null;
        }
      }
      const tmpl = raw === null ? L.lowerExpr(tmplNode) : null;
      if (raw === null && tmpl!.type.kind === "record") {
        const shape = L.shapes.get(tmpl!.type.shapeId);
        const rawField = shape?.fields.find((f) => f.name === "raw");
        if (rawField && typeEquals(rawField.type, rawT)) {
          raw = { kind: "recordGet", obj: tmpl!, shapeId: tmpl!.type.shapeId, field: "raw", type: rawT, loc };
        }
      }
      if (raw === null) {
        L.noLowering(
          "String.raw over this template shape",
          tmplNode,
          "the template must carry a string[] `raw` member: String.raw({ raw: [...] }, ...subs)",
        );
      }
      const subs = call.arguments.slice(1).map((a): IrExpr => {
        const v = L.lowerExpr(a);
        if (v.type.kind === "string") return v;
        if (v.type.kind === "f64" || v.type.kind === "bool" || v.type.kind === "record") {
          return { kind: "toString", operand: v, type: STRING, loc };
        }
        L.noLowering(
          `String.raw substitutions of type '${L.fmt(v.type)}'`,
          a,
          "numbers, strings, booleans, and records stringify statically",
        );
      });
      const packedSubs: IrExpr = { kind: "arrayLit", elems: subs, type: rawT, loc };
      return { kind: "libCall", fn: "string.raw", args: [raw, packedSubs], type: STRING, loc };
    }
    const spread = call.arguments.find(ts.isSpreadElement);
    if (spread) {
      if (call.arguments.length !== 1) {
        L.noLowering(
          "String.fromCharCode with a mixed spread call",
          call,
          "spread a whole array (String.fromCharCode(...codes)) or pass plain arguments",
        );
      }
      // A typed-array/Buffer spread (String.fromCharCode(...data.slice(4, 8))
      // — the magic-number ASCII probe) passes the bytes value through; the
      // runtime reads its elements like the packed-array form.
      const spreadT = L.mapTypeOf(L.typeOf(spread.expression));
      if (spreadT?.kind === "bytes") {
        const packed = L.lowerExpr(spread.expression);
        if (packed.type.kind !== "bytes") L.badType(spread.expression, L.typeOf(spread.expression));
        return { kind: "libCall", fn: "string.fromCharCode", args: [packed], type: STRING, loc };
      }
      const packed = L.lowerExprExpecting(spread.expression, arrayOf(F64));
      return { kind: "libCall", fn: "string.fromCharCode", args: [packed], type: STRING, loc };
    }
    const elems = call.arguments.map((a) => L.lowerExprExpecting(a, F64));
    const packed: IrExpr = { kind: "arrayLit", elems, type: arrayOf(F64), loc };
    return { kind: "libCall", fn: "string.fromCharCode", args: [packed], type: STRING, loc };
  }

/** `const stringFromCharCode = String.fromCharCode;` — a module-level
   * const bound to the String global's fromCharCode, every reference to
   * which is a CALL (punycode.js: `stringFromCharCode(cp)` at each code
   * unit it emits). The member has no value form (a variadic builtin
   * method, lower-island's mathStaticFnValueOf keeps its own fence for
   * the same reason), so the binding is not given storage. Each call is
   * lowered as `String.fromCharCode(...)` itself, which is exact because
   * the binding IS that function for its whole life: a never-reassigned
   * const, initialized with the String global's own member.
   *
   * The binding is admitted only when no use could observe a missing
   * value or run code before the binding exists (TDZ): the declaration is
   * a plain (non-exported) module-level const in a file with no import
   * declarations, every statement before it is inert (function and
   * object-creation only, no call, no getter, no coercion of an object),
   * and every reference is the callee of a call. Anything else keeps the
   * SC2020 member fence on the initializer. Null when the identifier is
   * not such a binding. */
const stringCallAliasCache = new WeakMap<ts.Symbol, ts.PropertyAccessExpression | null>();
function stringCallAliasOfSymbol(L: Lowerer, sym: ts.Symbol): ts.PropertyAccessExpression | null {
  if (stringCallAliasCache.has(sym)) return stringCallAliasCache.get(sym) ?? null;
  const found = computeStringCallAlias(L, sym);
  stringCallAliasCache.set(sym, found);
  return found;
}

/** The String.fromCharCode member a call-only alias binding names, or null. */
export function stringFromCharCodeCallAliasOf(L: Lowerer, id: ts.Identifier): ts.PropertyAccessExpression | null {
  const sym = L.resolveValueSymbol(id);
  return sym ? stringCallAliasOfSymbol(L, sym) : null;
}

/** The statement-level twin: true when `decl` is the declaration such a
 * binding names, so the statement registers no global and emits nothing. */
export function isStringCallAliasDecl(L: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(decl.name)) return false;
  const sym = L.checker.getSymbolAtLocation(decl.name);
  return sym ? stringCallAliasOfSymbol(L, sym) !== null : false;
}

function computeStringCallAlias(L: Lowerer, sym: ts.Symbol): ts.PropertyAccessExpression | null {
  const decls = L.checker.declarationsOf(sym);
  if (decls.length !== 1) return null;
  const d = decls[0];
  if (d === undefined || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || d.initializer === undefined) return null;
  if ((ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) === 0) return null;
  let init: ts.Expression = d.initializer;
  while (
    ts.isParenthesizedExpression(init) || ts.isAsExpression(init) ||
    ts.isSatisfiesExpression(init) || ts.isAssertionExpression(init) || ts.isNonNullExpression(init)
  ) {
    init = init.expression;
  }
  if (!ts.isPropertyAccessExpression(init) || !ts.isIdentifier(init.expression)) return null;
  if (init.name.text !== "fromCharCode" || L.stdlibGlobalMember(init, "String") !== "fromCharCode") return null;
  const stmt = d.parent.parent;
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return null;
  if (ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true) return null;
  const sf = stmt.parent;
  if (sf.statements.some((s) => ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s))) return null;
  const idx = sf.statements.indexOf(stmt);
  for (let i = 0; i < idx; i++) {
    if (!inertAliasStatement(L, sf.statements[i]!)) return null;
  }
  let ok = true;
  const name = d.name.text;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isIdentifier(n) && n.text === name && n !== d.name) {
      if (ts.isShorthandPropertyAssignment(n.parent)) {
        ok = false;
        return;
      }
      if (L.checker.getSymbolAtLocation(n) === sym) {
        const p = n.parent;
        if (!(ts.isCallExpression(p) && p.expression === n)) ok = false;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return ok ? init : null;
}

/** A top-level statement that runs no user code and coerces no object,
 * for the TDZ rule of computeStringCallAlias. Function declarations and
 * closure/regex/object creation are inert; a call, a `new`, a class (its
 * static blocks run), a getter-capable property read off a non-stdlib
 * value, an object-to-primitive operator, or a property write is not. */
function inertAliasStatement(L: Lowerer, s: ts.Statement): boolean {
  if (ts.isFunctionDeclaration(s) || ts.isEmptyStatement(s)) return true;
  if (ts.isExpressionStatement(s)) return ts.isStringLiteral(s.expression) || inertAliasExpr(L, s.expression);
  if (ts.isVariableStatement(s)) {
    return s.declarationList.declarations.every((d) => d.initializer === undefined || inertAliasExpr(L, d.initializer));
  }
  return false;
}

function primitiveAliasType(L: Lowerer, e: ts.Expression): boolean {
  const flags = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  const t = L.typeOf(e);
  if (t.isUnionType()) return ts.constituentTypes(t).every((u) => (u.flags & flags) !== 0);
  return (t.flags & flags) !== 0;
}

function inertAliasExpr(L: Lowerer, e: ts.Expression): boolean {
  if (
    ts.isNumericLiteral(e) || ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ||
    ts.isBigIntLiteral(e) || ts.isRegularExpressionLiteral(e) || ts.isIdentifier(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword || ts.isFunctionExpression(e) || ts.isArrowFunction(e)
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) {
    return inertAliasExpr(L, e.expression);
  }
  if (ts.isPrefixUnaryExpression(e)) {
    return e.operator !== ts.SyntaxKind.MinusMinusToken && e.operator !== ts.SyntaxKind.PlusPlusToken
      ? primitiveAliasType(L, e.operand) && inertAliasExpr(L, e.operand)
      : false;
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsToken) {
      return ts.isIdentifier(e.left) && inertAliasExpr(L, e.right);
    }
    if (op === ts.SyntaxKind.InstanceOfKeyword || op === ts.SyntaxKind.InKeyword) return false;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.CommaToken) {
      return inertAliasExpr(L, e.left) && inertAliasExpr(L, e.right);
    }
    return primitiveAliasType(L, e.left) && primitiveAliasType(L, e.right) &&
      inertAliasExpr(L, e.left) && inertAliasExpr(L, e.right);
  }
  if (ts.isConditionalExpression(e)) {
    return inertAliasExpr(L, e.condition) && inertAliasExpr(L, e.whenTrue) && inertAliasExpr(L, e.whenFalse);
  }
  if (ts.isArrayLiteralExpression(e)) {
    return e.elements.every((x) => !ts.isSpreadElement(x) && inertAliasExpr(L, x));
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.every((p) => {
      if (ts.isMethodDeclaration(p)) return ts.isIdentifier(p.name) || ts.isStringLiteral(p.name);
      if (ts.isShorthandPropertyAssignment(p)) return true;
      if (ts.isPropertyAssignment(p)) {
        return (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) &&
          inertAliasExpr(L, p.initializer);
      }
      return false;
    });
  }
  if (ts.isPropertyAccessExpression(e)) {
    // A read off a stdlib global (Math.floor, Number.MAX_SAFE_INTEGER) runs
    // no user code; any other read may be a getter.
    return ts.isIdentifier(e.expression) && L.isStdlibSymbol(L.resolveValueSymbol(e.expression) ?? undefined);
  }
  return false;
}

/** `s.lastIndexOf(needle)` on string receivers — a libCall (scr_lib.c)
   * rather than a strIntrinsic, but the same UTF-16 index semantics as
   * indexOf. The lib's fromIndex parameter has no lowering (Node clamps
   * it with ToIntegerOrInfinity; nothing in the corpus wants it) and
   * fences per site. Null for non-string receivers / other members. */
  export function lowerStringLastIndexOfCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    if (access.name.text !== "lastIndexOf") return null;
    if (L.mapTypeOf(L.typeOf(access.expression))?.kind !== "string") return null;
    if (!L.isStdlibMember(access)) return null;
    const loc = locOf(call);
    if (call.arguments.length !== 1) {
      L.noLowering(
        "lastIndexOf with a fromIndex argument",
        call,
        "the one-argument form lowers",
      );
    }
    const receiver = L.lowerExprExpecting(access.expression, STRING);
    const needle = L.lowerExprExpecting(call.arguments[0]!, STRING);
    return { kind: "libCall", fn: "string.lastIndexOf", args: [receiver, needle], type: F64, loc };
  }

/** `s.replace(pat, rep)` / `s.replaceAll(pat, rep)` where the pattern AND the
   * replacement are strings (a regex pattern is lowerRegexMethodCall's, a
   * function replacement keeps its fence). A libCall over scr_str_replace_str:
   * the first occurrence (replace) or every non-overlapping one (replaceAll),
   * the replacement expanded through GetSubstitution without captures. */
  export function lowerStringReplaceStrCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression, checkedRecv?: () => IrExpr,): IrExpr | null {
    if (L.chainBlocked(call, access)) return null;
    const name = access.name.text;
    if (name !== "replace" && name !== "replaceAll") return null;
    if (call.arguments.length !== 2 || call.arguments.some((a) => ts.isSpreadElement(a))) return null;
    // `checkedRecv` is the untyped-receiver spelling: the receiver is a dyn
    // value the caller validates as a string (or throws Node's TypeError).
    if (checkedRecv === undefined && L.mapTypeOf(L.typeOf(access.expression))?.kind !== "string") return null;
    if (L.mapTypeOf(L.typeOf(call.arguments[0]!))?.kind !== "string") return null;
    if (L.mapTypeOf(L.typeOf(call.arguments[1]!))?.kind !== "string") return null;
    if (checkedRecv === undefined && !L.isStdlibMember(access)) return null;
    const loc = locOf(call);
    const receiver = checkedRecv !== undefined ? checkedRecv() : L.lowerExprExpecting(access.expression, STRING);
    const pat = L.lowerExprExpecting(call.arguments[0]!, STRING);
    const rep = L.lowerExprExpecting(call.arguments[1]!, STRING);
    const all: IrExpr = { kind: "boolLit", value: name === "replaceAll", type: BOOL, loc };
    return { kind: "libCall", fn: "string.replaceStr", args: [receiver, pat, rep, all], type: STRING, loc };
  }

/** `Promise.race([...])` on THE Promise global: the entries lower
   * individually (the array never materializes — promise-element arrays
   * have no representation) into a promise.race intrinsic; the result
   * type is the checker's combined promise, and each entry's inner type
   * must be that inner type, one of its union arms, or a sub-union of it
   * (the backend's interned adapters wrap/re-tag fulfillments; a wider
   * entry would need machinery that doesn't exist and fences).
   * Promise.all/allSettled/any fence with the sequential-await hint;
   * resolve/reject and the rest fall to the member fence. Null for
   * non-Promise receivers. */
/** `Promise.allSettled(ps)` over an array EXPRESSION (`Promise.allSettled(pending)`):
   * the settle-counting combinator (settledCountdown), which reacts to each
   * entry in its own settle turn, exactly as Node does. Null when the settled
   * description is not the value/reason pair, and the caller fences. */
  function allSettledOverArray(L: Lowerer, entries: IrExpr,
    entryT: IrType & { kind: "promise" },
    settledElem: IrType,
    loc: SrcLoc,): IrExpr | null {
    return settledCountdown(L, entries, entryT, settledElem, loc);
  }

  /** The value and reason arms of an allSettled description, read off the
   * union the checker's PromiseSettledResult maps to. Null when the union is
   * not exactly that pair. */
  function settledArmsOf(L: Lowerer, settledT: IrType): {
    unionId: string;
    okTag: number; okShapeId: string; okFields: { name: string; type: IrType }[];
    errTag: number; errShapeId: string; errFields: { name: string; type: IrType }[];
  } | null {
    if (settledT.kind !== "union") return null;
    const def = L.unions.get(settledT.unionId);
    if (!def || def.arms.length !== 2) return null;
    const armOf = (field: string): { tag: number; shapeId: string } | null => {
      for (const [i, arm] of def.arms.entries()) {
        if (arm.kind !== "record") continue;
        if (L.shapes.get(arm.shapeId)?.fields.some((f) => f.name === field)) {
          return { tag: i, shapeId: arm.shapeId };
        }
      }
      return null;
    };
    const okArm = armOf("value");
    const errArm = armOf("reason");
    if (!okArm || !errArm || okArm.tag === errArm.tag) return null;
    const okShape = L.shapes.get(okArm.shapeId);
    const errShape = L.shapes.get(errArm.shapeId);
    if (!okShape || !errShape) return null;
    if (errShape.fields.find((f) => f.name === "reason")?.type.kind !== "dyn") return null;
    return {
      unionId: settledT.unionId,
      okTag: okArm.tag, okShapeId: okArm.shapeId, okFields: okShape.fields,
      errTag: errArm.tag, errShapeId: errArm.shapeId, errFields: errShape.fields,
    };
  }

  /** The async helper a dyn combinator calls when its argument is NOT
   * iterable. Node answers such a call with a REJECTED promise (the TypeError
   * from the iteration), while the synchronous path of the combinator would
   * throw at the call. The helper's body is the same iteration, so it throws
   * again inside an async function, which is exactly that rejection. */
  function dynNotIterableHelper(L: Lowerer, retT: IrType & { kind: "promise" }, loc: SrcLoc): string {
    const key = `dynnotiter:${typeKey(retT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing) return existing;
    const name = `%promise.dynnotiter.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);
    const funcType: IrType & { kind: "func" } = { kind: "func", params: [DYN], ret: retT };
    const fnCtx = newFnCtx(true, null, funcType, retT.inner);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const psLocal = L.declareHiddenLocal("ps", DYN);
      const psRef: IrExpr = { kind: "varRef", localId: psLocal.id, type: DYN, loc };
      const body: IrStmt[] = [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall", fn: "dyn.iterPack",
            args: [psRef, { kind: "strLit", value: "", type: STRING, loc }], type: DYN, loc,
          },
          loc,
        },
      ];
      // Unreachable for a non-iterable argument (the iteration throws above);
      // present so every path of the async body returns the payload type.
      body.push(retT.inner.kind === "void"
        ? { kind: "return", value: null, loc }
        : { kind: "return", value: retT.inner.kind === "dyn"
          ? L.coerceToExpected({ kind: "arrayNewLen", length: { kind: "numLit", value: 0, type: F64, loc }, type: arrayOf(DYN), loc }, DYN)
          : { kind: "arrayNewLen", length: { kind: "numLit", value: 0, type: F64, loc }, type: retT.inner, loc }, loc });
      const ctx = L.ctx;
      L.liftedFns.push({
        name,
        params: [{ localId: psLocal.id, name: psLocal.name, type: DYN }],
        returnType: retT.inner,
        locals: ctx.locals,
        body,
        loc,
        async: true,
      });
      return name;
    } finally {
      L.fnStack.pop();
    }
  }

  /** The iterator pack of a dyn combinator argument, with the not-iterable
   * case routed to dynNotIterableHelper. Returns the statements that set
   * `pack` (a mutable dyn local) and, on the not-iterable path, return the
   * helper's promise. */
  function dynPackStmts(
    L: Lowerer,
    psRef: IrExpr,
    packLocal: IrLocal,
    retT: IrType & { kind: "promise" },
    loc: SrcLoc,
  ): IrStmt[] {
    const catchLocal = L.declareHiddenLocal("e", CAUGHT);
    const helper = dynNotIterableHelper(L, retT, loc);
    return [{
      kind: "tryCatch",
      tryBody: [{
        kind: "assign",
        localId: packLocal.id,
        value: { kind: "libCall", fn: "dyn.iterPack", args: [psRef, { kind: "strLit", value: "", type: STRING, loc }], type: DYN, loc },
        loc,
      }],
      catchBody: [{
        kind: "return",
        value: { kind: "call", callee: helper, args: [psRef], type: retT, loc },
        loc,
      }],
      catchLocalId: catchLocal.id,
      finallyBody: null,
      loc,
    }];
  }

  /** The settle-counting combinator behind Promise.all, Promise.allSettled and
   * the void collapse, with Node's SETTLEMENT TICKS.
   *
   * A wrapper promise per entry costs one tick too many, and the runtime's
   * own all combinator runs its countdown inside the settle wake, one turn
   * before Node resumes the awaiters. Node reacts to each entry in the
   * microtask turn that entry settles, and resolves the result in that same
   * turn. So the countdown lives INSIDE each entry's settle step:
   *
   *   step = async (p, i, values, cnt, done, fail) => {
   *     try { const v = await p; values[i] = v;        // mode "values"
   *           cnt[0] = cnt[0] - 1; if (cnt[0] === 0) done(values); }
   *     catch (e) { fail(e); }                          // first rejection wins
   *   }
   *   combined = (ps) => {
   *     const w = Promise.withResolvers();
   *     const n = ps.length; const values = [absent x n]; const cnt = [n];
   *     if (n === 0) w.resolve(values);
   *     let i = 0; while (i < n) { step(ps[i], i, values, cnt, w.resolve, w.reject); i = i + 1; }
   *     return w.promise;
   *   }
   *
   * Modes: "settled" (allSettled: each entry stores its settled record and a
   * rejection never reaches the result), "values" (all: the value array, a
   * rejection rejects the result), "void" (all whose result is only awaited:
   * no array, the result resolves with nothing). The step is not awaited;
   * nothing observes it and its stores cannot throw. `entryT` DYN: entries
   * are checked-dynamic (await adopts a dyn promise and passes a plain value
   * through) and are read through the iterator pack; a non-iterable argument
   * rejects. Null when the description has no lowering. */
  function countdown(
    L: Lowerer,
    entries: IrExpr,
    entryT: IrType,
    mode: "settled" | "values" | "void",
    elemT: IrType,
    loc: SrcLoc,
  ): IrExpr | null {
    // `packed`: the argument is ONE checked-dynamic array (the driver packs
    // it and reads it through dyn.arrAt / dyn.arrLen). `dyn` alone says the
    // ENTRIES are checked-dynamic values, which a static array of dyn boxes
    // (`arrayOf(DYN)`, the element type of `Promise<any[]>`'s payload and of
    // a Set of any) also is; that array is read with static indexing.
    const dyn = entryT.kind === "dyn";
    const packed = entries.type.kind === "dyn";
    if (!dyn && entryT.kind !== "promise") return null;
    const innerT: IrType = dyn ? DYN : entryT.inner;
    if (mode === "values" && innerT.kind === "void") return null;
    let settleArms: ReturnType<typeof settledArmsOf> = null;
    if (mode === "settled") {
      settleArms = settledArmsOf(L, elemT);
      if (!settleArms) return null;
    }
    const storeT: IrType = mode === "settled" ? elemT : mode === "values" ? innerT : VOID;
    // The VALUES storage is always a static array; the PAYLOAD collapses to
    // the checked-dynamic array when its elements are dyn (`unknown[]` and
    // `any[]` are DYN in this mapping: types.ts' collapse, the same type a
    // Promise<any[]> payload maps to), so the resolved value is the one the
    // mapper gives the combined result.
    const collapse = mode === "values" && innerT.kind === "dyn";
    const valuesT: IrType = arrayOf(storeT);
    const outT: IrType = mode === "void" ? VOID : collapse ? DYN : valuesT;
    const psT: IrType = packed ? DYN : arrayOf(entryT);
    const key = `countdown:${mode}:${typeKey(entryT)}:${typeKey(storeT)}:${packed ? "packed" : "static"}`;
    const retT: IrType = { kind: "promise", inner: outT };
    const resolveT: IrType = { kind: "func", params: mode === "void" ? [] : [outT], ret: VOID };
    const rejectT: IrType = { kind: "func", params: [DYN], ret: VOID };
    // The withResolvers record, interned exactly as the type mapper interns
    // Promise.withResolvers<T>(): promise, reject (dyn), resolve (T).
    const wShapeId = L.shapes.intern(
      [
        { name: "promise", type: retT },
        { name: "reject", type: rejectT },
        { name: "resolve", type: resolveT },
      ],
      false,
      undefined,
      ["promise", "resolve", "reject"],
    );
    const wT: IrType = { kind: "record", shapeId: wShapeId };
    const withValues = mode !== "void";
    const stepSettledKey = `countstep:${key}`;
    let step = L.retagHelpers.get(stepSettledKey);
    if (!step) {
      step = `%promise.countstep.${L.retagHelpers.size}`;
      L.retagHelpers.set(stepSettledKey, step);
      const pT: IrType = dyn ? DYN : entryT;
      const stepParamTs: IrType[] = [pT, F64, ...(withValues ? [valuesT] : []), arrayOf(F64), resolveT, ...(mode === "settled" ? [] : [rejectT])];
      const stepFnT: IrType & { kind: "func" } = { kind: "func", params: stepParamTs, ret: VOID };
      const fnCtx = newFnCtx(true, null, stepFnT, VOID);
      fnCtx.isAsync = true;
      L.fnStack.push(fnCtx);
      try {
        const pLocal = L.declareHiddenLocal("p", pT);
        const iLocal = L.declareHiddenLocal("i", F64);
        const valuesLocal = withValues ? L.declareHiddenLocal("values", valuesT) : null;
        const cntLocal = L.declareHiddenLocal("cnt", arrayOf(F64));
        const doneLocal = L.declareHiddenLocal("done", resolveT);
        const failLocal = mode === "settled" ? null : L.declareHiddenLocal("fail", rejectT);
        const eLocal = L.declareHiddenLocal("e", CAUGHT);
        const stepParams = [pLocal, iLocal, ...(valuesLocal ? [valuesLocal] : []), cntLocal, doneLocal, ...(failLocal ? [failLocal] : [])];
        const pRef: IrExpr = { kind: "varRef", localId: pLocal.id, type: pT, loc };
        const iRef: IrExpr = { kind: "varRef", localId: iLocal.id, type: F64, loc };
        const cntRef: IrExpr = { kind: "varRef", localId: cntLocal.id, type: arrayOf(F64), loc };
        const doneRef: IrExpr = { kind: "varRef", localId: doneLocal.id, type: resolveT, loc };
        const valuesRef: IrExpr | null = valuesLocal ? { kind: "varRef", localId: valuesLocal.id, type: valuesT, loc } : null;
        const failRef: IrExpr | null = failLocal ? { kind: "varRef", localId: failLocal.id, type: rejectT, loc } : null;
        const eRef: IrExpr = { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc };
        const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
        const str = (s: string): IrExpr => ({ kind: "strLit", value: s, type: STRING, loc });
        const recLit = (shapeId: string, fields: { name: string; value: IrExpr }[]): IrExpr =>
          ({ kind: "recordLit", fields, type: { kind: "record", shapeId }, loc });
        // Count down; the last settle hands the result to done.
        const count: IrStmt[] = [
          {
            kind: "arraySet", arr: cntRef, index: zero,
            value: {
              kind: "bin", op: "-",
              left: { kind: "arrayGet", arr: cntRef, index: zero, type: F64, loc },
              right: { kind: "numLit", value: 1, type: F64, loc },
              type: F64, loc,
            },
            loc,
          },
          {
            kind: "if",
            cond: {
              kind: "bin", op: "===",
              left: { kind: "arrayGet", arr: cntRef, index: zero, type: F64, loc },
              right: zero,
              type: BOOL, loc,
            },
            then: [{
              kind: "exprStmt",
              expr: { kind: "callValue", callee: doneRef, args: valuesRef ? [collapse ? L.coerceToExpected(valuesRef, DYN) : valuesRef] : [], type: VOID, loc },
              loc,
            }],
            else_: null,
            loc,
          },
        ];
        // The awaited value, and the statements that wait for it.
        const tryBody: IrStmt[] = [];
        let okValue: IrExpr | null = null;
        if (dyn) {
          const vLocal = L.declareHiddenLocal("v", DYN);
          tryBody.push({
            kind: "varDecl", localId: vLocal.id,
            init: awaitDynOf(pRef, loc),
            loc,
          });
          okValue = { kind: "varRef", localId: vLocal.id, type: DYN, loc };
        } else if (innerT.kind === "void") {
          tryBody.push({ kind: "exprStmt", expr: { kind: "awaitExpr", value: pRef, type: VOID, loc }, loc });
          okValue = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
        } else {
          const vLocal = L.declareHiddenLocal("v", innerT);
          tryBody.push({
            kind: "varDecl", localId: vLocal.id,
            init: { kind: "awaitExpr", value: pRef, type: innerT, loc },
            loc,
          });
          okValue = { kind: "varRef", localId: vLocal.id, type: innerT, loc };
        }
        if (mode === "settled") {
          const arms = settleArms!;
          const okRec: IrExpr = {
            kind: "unionWrap", unionId: arms.unionId, tag: arms.okTag,
            value: recLit(arms.okShapeId, arms.okFields.map((f): { name: string; value: IrExpr } =>
              f.name === "status" ? { name: f.name, value: str("fulfilled") }
                : { name: f.name, value: L.coerceToExpected(okValue!, f.type) })),
            type: elemT, loc,
          };
          tryBody.push({ kind: "arraySet", arr: valuesRef!, index: iRef, value: okRec, loc }, ...count);
        } else if (mode === "values") {
          tryBody.push({ kind: "arraySet", arr: valuesRef!, index: iRef, value: okValue!, loc }, ...count);
        } else {
          tryBody.push(...count);
        }
        const errRecord = (e: IrExpr): IrExpr => {
          const arms = settleArms!;
          return {
            kind: "unionWrap", unionId: arms.unionId, tag: arms.errTag,
            value: recLit(arms.errShapeId, arms.errFields.map((f): { name: string; value: IrExpr } =>
              f.name === "status" ? { name: f.name, value: str("rejected") }
                : { name: f.name, value: { kind: "caughtToDyn", value: e, type: DYN, loc } })),
            type: elemT, loc,
          };
        };
        const catchBody: IrStmt[] = mode === "settled"
          ? [{ kind: "arraySet", arr: valuesRef!, index: iRef, value: errRecord(eRef), loc }, ...count]
          : [{
            kind: "exprStmt",
            expr: { kind: "callValue", callee: failRef!, args: [{ kind: "caughtToDyn", value: eRef, type: DYN, loc }], type: VOID, loc },
            loc,
          }];
        const ctx = L.ctx;
        L.liftedFns.push({
          name: step,
          params: stepParams.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
          returnType: VOID,
          locals: ctx.locals,
          body: [{
            kind: "tryCatch",
            tryBody,
            catchBody,
            catchLocalId: eLocal.id,
            finallyBody: null,
            loc,
          }],
          loc,
          async: true,
        });
      } finally {
        L.fnStack.pop();
      }
    }

    // The combinator: a plain helper returning the pending result promise.
    // Nothing between the last settle and the awaiters is a wrapper.
    const existing = L.retagHelpers.get(key);
    if (existing) return { kind: "call", callee: existing, args: [entries], type: retT, loc };
    const name = `%promise.countdown.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);
    const funcType: IrType & { kind: "func" } = { kind: "func", params: [psT], ret: retT };
    const fnCtx = newFnCtx(true, null, funcType, outT);
    L.fnStack.push(fnCtx);
    try {
      const psLocal = L.declareHiddenLocal("ps", psT);
      const wLocal = L.declareHiddenLocal("w", wT);
      const packLocal = L.declareHiddenLocal("pack", DYN);
      packLocal.mutable = true;
      const nLocal = L.declareHiddenLocal("n", F64);
      const valuesLocal = withValues ? L.declareHiddenLocal("values", valuesT) : null;
      const cntLocal = L.declareHiddenLocal("cnt", arrayOf(F64));
      const iLocal = L.declareHiddenLocal("i", F64);
      iLocal.mutable = true;
      const psRef: IrExpr = { kind: "varRef", localId: psLocal.id, type: psT, loc };
      const wRef: IrExpr = { kind: "varRef", localId: wLocal.id, type: wT, loc };
      const packRef: IrExpr = { kind: "varRef", localId: packLocal.id, type: DYN, loc };
      const nRef: IrExpr = { kind: "varRef", localId: nLocal.id, type: F64, loc };
      const valuesRef: IrExpr | null = valuesLocal ? { kind: "varRef", localId: valuesLocal.id, type: valuesT, loc } : null;
      const cntRef: IrExpr = { kind: "varRef", localId: cntLocal.id, type: arrayOf(F64), loc };
      const iRef: IrExpr = { kind: "varRef", localId: iLocal.id, type: F64, loc };
      const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
      const resolveOf: IrExpr = { kind: "recordGet", obj: wRef, shapeId: wShapeId, field: "resolve", type: resolveT, loc };
      const rejectOf: IrExpr = { kind: "recordGet", obj: wRef, shapeId: wShapeId, field: "reject", type: rejectT, loc };
      const elemOf: IrExpr = packed
        ? { kind: "libCall", fn: "dyn.arrAt", args: [packRef, iRef], type: DYN, loc }
        : { kind: "arrayGet", arr: psRef, index: iRef, type: entryT, loc };
      const lenOf: IrExpr = packed
        ? { kind: "libCall", fn: "dyn.arrLen", args: [packRef], type: F64, loc }
        : { kind: "arrIntrinsic", method: "length", receiver: psRef, args: [], type: F64, loc };
      const body: IrStmt[] = [];
      if (packed) {
        body.push(
          { kind: "varDecl", localId: packLocal.id, init: dynUndefinedExpr(loc), loc },
          ...dynPackStmts(L, psRef, packLocal, retT as IrType & { kind: "promise" }, loc),
        );
      }
      body.push(
        { kind: "varDecl", localId: wLocal.id, init: { kind: "promiseWithResolvers", type: wT, loc }, loc },
        { kind: "varDecl", localId: nLocal.id, init: lenOf, loc },
        ...(valuesLocal ? [{ kind: "varDecl" as const, localId: valuesLocal.id, init: { kind: "arrayNewLen" as const, length: nRef, type: valuesT, loc }, loc }] : []),
        { kind: "varDecl", localId: cntLocal.id, init: { kind: "arrayLit", elems: [nRef], type: arrayOf(F64), loc }, loc },
        {
          kind: "if",
          cond: { kind: "bin", op: "===", left: nRef, right: zero, type: BOOL, loc },
          then: [{ kind: "exprStmt", expr: { kind: "callValue", callee: resolveOf, args: valuesRef ? [collapse ? L.coerceToExpected(valuesRef, DYN) : valuesRef] : [], type: VOID, loc }, loc }],
          else_: null,
          loc,
        },
        { kind: "varDecl", localId: iLocal.id, init: zero, loc },
        {
          kind: "while",
          cond: { kind: "bin", op: "<", left: iRef, right: nRef, type: BOOL, loc },
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "call", callee: step,
                args: [
                  elemOf, iRef,
                  ...(valuesRef ? [valuesRef] : []),
                  cntRef, resolveOf,
                  ...(mode === "settled" ? [] : [rejectOf]),
                ],
                type: { kind: "promise", inner: VOID }, loc,
              },
              loc,
            },
            {
              kind: "assign",
              localId: iLocal.id,
              value: { kind: "bin", op: "+", left: iRef, right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc },
              loc,
            },
          ],
          loc,
        },
        {
          kind: "return",
          value: { kind: "recordGet", obj: wRef, shapeId: wShapeId, field: "promise", type: retT, loc },
          loc,
        },
      );
      const ctx = L.ctx;
      L.liftedFns.push({
        name,
        params: [{ localId: psLocal.id, name: psLocal.name, type: psT }],
        returnType: retT,
        locals: ctx.locals,
        body,
        loc,
      });
      return { kind: "call", callee: name, args: [entries], type: retT, loc };
    } finally {
      L.fnStack.pop();
    }
  }

  /** `Promise.allSettled(entries)` (see countdown). */
  function settledCountdown(
    L: Lowerer,
    entries: IrExpr,
    entryT: IrType,
    settledT: IrType,
    loc: SrcLoc,
  ): IrExpr | null {
    return countdown(L, entries, entryT, "settled", settledT, loc);
  }

  /** `Promise.all(entries)` whose result is discarded (or void-typed): no
   * values array, the result resolves once every entry has, and the first
   * rejection rejects it. Covers untyped (dyn) entries. */
  /** A static record with a callable `then` member: a thenable under PromiseResolve. */
  function staticThenableValue(L: Lowerer, t: IrType): boolean {
    if (t.kind !== "record") return false;
    const shape = L.shapes.get(t.shapeId);
    return shape?.fields.some((f) => f.name === "then" && f.type.kind === "func") ?? false;
  }

  export function voidCountdown(L: Lowerer, entries: IrExpr, entryT: IrType, loc: SrcLoc): IrExpr | null {
    return countdown(L, entries, entryT, "void", VOID, loc);
  }

  /** `Promise.all(entries)` over promises of one type with a value per entry. */
  export function valuesCountdown(L: Lowerer, entries: IrExpr, entryT: IrType, loc: SrcLoc): IrExpr | null {
    return countdown(L, entries, entryT, "values", VOID, loc);
  }

  /** `Promise.all(ps)` over a CHECKED-DYNAMIC argument whose combined result is
   * discarded (`await Promise.all(commands.map(...))` where `commands` is
   * untyped). The argument stays dyn; entries are awaited as checked-dynamic
   * values by voidCountdown. A non-iterable argument rejects (dynPackStmts). */
  function dynAllOverArray(L: Lowerer, entries: IrExpr, loc: SrcLoc): IrExpr | null {
    return voidCountdown(L, entries, DYN, loc);
  }

/** `Promise.all(ps)` over a `Promise<void>[]` whose result is held rather
   * than awaited for its effect: the array of `undefined`s Node produces.
   *
   * No runtime function and no emitter case: `voidEntryAdapter` — written
   * for a void ENTRY of the heterogeneous tuple — already turns one
   * `Promise<void>` into a promise of the unit-only union, awaiting first so
   * the entry's WORK happens and its rejection arrives in the same time
   * order Node reports. The wrapping loop is the one allSettledOverArray
   * already writes, and it finishes before the single await for the same
   * reason: every entry has its handler attached while they are all still in
   * flight.
   *
   *   async (ps) => {
   *     const wrapped = [];
   *     let i = 0;
   *     while (i < ps.length) { wrapped.push(voidAdapt(ps[i])); i = i + 1; }
   *     return await all(wrapped);
   *   }
   *
   * The result is `promise<array<unit>>` — the checker's own type for the
   * call — so the site needs no further coercion. Null when the checker says
   * something else, and the caller keeps its fence. */
  function voidAllOverArray(
    L: Lowerer,
    call: ts.CallExpression,
    entries: IrExpr,
    psT: IrType & { kind: "array" },
    loc: SrcLoc,
  ): IrExpr | null {
    const unitT = unitOnlyUnion(L.unions);
    const outT = arrayOf(unitT);
    // The checker's own answer, accepted in either of its two spellings.
    // An array ARGUMENT types the call `Promise<void[]>`; an array LITERAL
    // selects the tuple overload and types it `Promise<[void, void]>`. The
    // uniform-literal path one block up already treats those as the same
    // thing ("the tuple IS an array — destructuring reads it exactly like
    // the tuple"), and every position here is the identical unit-only
    // union, so the equivalence holds for the same reason.
    const declared = L.mapTypeOf(L.typeOf(call));
    if (process.env["SCRIPTC_PALL_TRACE"]) {
      process.stderr.write(`ALLVOID ${loc.file}@${loc.start} declared=${declared ? typeKey(declared).slice(0, 90) : "null"} want=${typeKey(outT)}
`);
    }
    if (declared?.kind !== "promise") return null;
    const asArray = typeEquals(declared.inner, outT);
    const asTuple = (): boolean => {
      if (declared.inner.kind !== "record") return false;
      const shape = L.shapes.get(declared.inner.shapeId);
      return shape?.tuple === true && shape.fields.length > 0 &&
        shape.fields.every((f) => typeEquals(f.type, unitT));
    };
    if (!asArray && !asTuple()) return null;
    const adapter = voidEntryAdapter(L, unitT, loc);
    if (adapter === null) return null;

    const entryT = psT.elem;
    const wrappedT: IrType = { kind: "promise", inner: unitT };
    const listT = arrayOf(wrappedT);
    const retT: IrType = { kind: "promise", inner: outT };

    const key = `allvoid:${typeKey(psT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing) return { kind: "call", callee: existing, args: [entries], type: retT, loc };
    const name = `%promise.allvoid.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);

    const funcType: IrType & { kind: "func" } = { kind: "func", params: [psT], ret: retT };
    const fnCtx = newFnCtx(true, null, funcType, outT);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const psLocal = L.declareHiddenLocal("ps", psT);
      const listLocal = L.declareHiddenLocal("wrapped", listT);
      const iLocal = L.declareHiddenLocal("i", F64);
      iLocal.mutable = true;
      const psRef: IrExpr = { kind: "varRef", localId: psLocal.id, type: psT, loc };
      const listRef: IrExpr = { kind: "varRef", localId: listLocal.id, type: listT, loc };
      const iRef: IrExpr = { kind: "varRef", localId: iLocal.id, type: F64, loc };
      const wrapCall: IrExpr = {
        kind: "call",
        callee: adapter,
        args: [{ kind: "arrayGet", arr: psRef, index: iRef, type: entryT, loc }],
        type: wrappedT,
        loc,
      };
      const body: IrStmt[] = [
        { kind: "varDecl", localId: listLocal.id, init: { kind: "arrayLit", elems: [], type: listT, loc }, loc },
        { kind: "varDecl", localId: iLocal.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
        {
          kind: "while",
          cond: {
            kind: "bin", op: "<", left: iRef,
            right: { kind: "arrIntrinsic", method: "length", receiver: psRef, args: [], type: F64, loc },
            type: BOOL, loc,
          },
          body: [
            {
              kind: "exprStmt",
              expr: { kind: "arrIntrinsic", method: "push", receiver: listRef, args: [wrapCall], type: F64, loc },
              loc,
            },
            {
              kind: "assign",
              localId: iLocal.id,
              value: { kind: "bin", op: "+", left: iRef, right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc },
              loc,
            },
          ],
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "awaitExpr",
            value: { kind: "intrinsic", name: "promise.all", args: [listRef], type: { kind: "promise", inner: outT }, loc },
            type: outT,
            loc,
          },
          loc,
        },
      ];
      const ctx = L.ctx;
      L.liftedFns.push({
        name,
        params: [{ localId: psLocal.id, name: psLocal.name, type: psT }],
        returnType: outT,
        locals: ctx.locals,
        body,
        loc,
        async: true,
      });
      return { kind: "call", callee: name, args: [entries], type: retT, loc };
    } finally {
      L.fnStack.pop();
    }
  }

/** The settled-result descriptions behind an allSettled call, ONE PER
   * POSITION, read off the CHECKER's own result type: `Promise<R[]>` for an
   * array argument (every position R), or `Promise<[R0, R1, ...]>` for the
   * tuple overload an array literal selects. Null when the result is not a
   * promise of an array or of a tuple with exactly `n` positions.
   *
   * The per-position list is what a HETEROGENEOUS literal needs:
   * `Promise.allSettled([upload, process])` types as
   * `[PromiseSettledResult<Uploaded>, PromiseSettledResult<Processed>]`, and
   * the two descriptions differ only in their fulfilled arm's `value`. The
   * uniform reader below is this one plus the question "is every position the
   * same R". */
  function allSettledElemTypes(L: Lowerer, call: ts.CallExpression, n: number): IrType[] | null {
    const t = L.mapTypeOf(L.typeOf(call));
    if (t?.kind !== "promise") return null;
    const payload = t.inner;
    if (payload.kind === "array") return Array.from({ length: n }, () => payload.elem);
    if (payload.kind !== "record") return null;
    const shape = L.shapes.get(payload.shapeId);
    if (!shape?.tuple || shape.fields.length !== n) return null;
    const out: IrType[] = [];
    for (let i = 0; i < n; i++) {
      const f = shape.fields.find((g) => g.name === String(i));
      if (!f) return null;
      out.push(f.type);
    }
    return out;
  }

/** `Promise.allSettled([a(), b()])` over promises with DIFFERENT payloads.
   *
   * Every piece of this already existed and only the routing did not. Each
   * entry wraps through its OWN `settledWrapAdapter` — the same helper the
   * uniform form uses, asked for a different settled description per
   * position — and the wrapped promises, which cannot reject, are handed to
   * `heterogeneousAll`. That combinator's contract is exactly what is left
   * over: promises with differing payloads, a checker tuple result, one
   * shared union to travel in and a per-position narrow back out.
   *
   * Wrapping still happens BEFORE any await, for the reason the uniform form
   * wraps first: the wrapper attaches its handler immediately, so an entry
   * rejecting while another is in flight is observed rather than left
   * unhandled until its turn.
   *
   * The narrow back out is a re-tag, not a bare extraction: position i's
   * description is a two-arm union and the shared union carries the other
   * positions' fulfilled arms too, so `heterogeneousAll` marks those
   * trappable and a value carrying one THROWS. Nothing here trusts a
   * position to hold what the checker said beyond what a tag test can
   * confirm. Null when any piece declines, and the caller keeps its fence. */
  function heterogeneousAllSettled(
    L: Lowerer,
    call: ts.CallExpression,
    elems: readonly IrExpr[],
    loc: SrcLoc,
  ): IrExpr | null {
    const no = (why: string): null => {
      if (process.env["SCRIPTC_PALL_TRACE"]) process.stderr.write(`ALLSETTLED declina: ${why}\n`);
      return null;
    };
    const perPos = allSettledElemTypes(L, call, elems.length);
    if (!perPos) return no("the result is not a settled tuple with one position per entry");
    const wrapped: IrExpr[] = [];
    for (const [i, e] of elems.entries()) {
      if (e.type.kind !== "promise") return no("an entry is not a promise");
      const settledT = perPos[i]!;
      const wrapper = settledWrapAdapter(L, e.type, settledT, loc);
      if (wrapper === null) return no("an entry's settled description is not the expected value/reason pair");
      wrapped.push({
        kind: "call", callee: wrapper, args: [e], type: { kind: "promise", inner: settledT }, loc,
      });
    }
    return heterogeneousAll(L, call, wrapped, loc);
  }

/** `await Promise.allSettled([a, b])` as a statement: nothing reads the descriptions, so none is built. */
function discardsResult(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent) || ts.isAwaitExpression(node.parent) || ts.isVoidExpression(node.parent)) node = node.parent;
  return ts.isExpressionStatement(node.parent);
}

/** The discarded form of `Promise.allSettled([...])`, over entries of any mix of promise types, `null` and `undefined` included: one step per entry
 * subscribes synchronously in order, a rejection counts like a fulfilment, a non-promise takes the one turn its Promise.resolve would, and the
 * last step resolves the pending result with nothing between it and the awaiter (the turns of countdown(), which is Node's own shape). */
function allSettledDrain(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr | null {
  const argNode = call.arguments.length === 1 ? call.arguments[0]! : null;
  if (!argNode || !ts.isArrayLiteralExpression(argNode) || argNode.elements.length === 0 || argNode.elements.some(ts.isSpreadElement)) return null;
  const elems = argNode.elements.map((el) => L.lowerExpr(el));
  const armsOf = (t: IrType): readonly IrType[] => (t.kind === "union" ? L.unions.get(t.unionId)?.arms ?? [] : [t]);
  for (const e of elems) {
    const arms = armsOf(e.type);
    if (!arms.every((a) => a.kind === "promise" || isUnitType(a)) || arms.filter((a) => a.kind === "promise").length > 1) return null;
  }
  const retT: IrType = { kind: "promise", inner: VOID };
  const resolveT: IrType = { kind: "func", params: [], ret: VOID };
  const rejectT: IrType = { kind: "func", params: [DYN], ret: VOID };
  const wShapeId = L.shapes.intern(
    [{ name: "promise", type: retT }, { name: "reject", type: rejectT }, { name: "resolve", type: resolveT }],
    false, undefined, ["promise", "resolve", "reject"],
  );
  const wT: IrType = { kind: "record", shapeId: wShapeId };
  const cntT = arrayOf(F64);
  const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
  const stepOf = (pT: IrType): string => {
    const key = `drainstep:${typeKey(pT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing) return existing;
    const name = `%promise.drainstep.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);
    const fnCtx = newFnCtx(true, null, { kind: "func", params: [pT, cntT, resolveT], ret: VOID }, VOID);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const p = L.declareHiddenLocal("p", pT);
      const cnt = L.declareHiddenLocal("cnt", cntT);
      const done = L.declareHiddenLocal("done", resolveT);
      const caught = L.declareHiddenLocal("e", CAUGHT);
      const ref = (l: { id: string; type: IrType }): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
      const left: IrExpr = { kind: "arrayGet", arr: ref(cnt), index: zero, type: F64, loc };
      const count: IrStmt[] = [
        { kind: "arraySet", arr: ref(cnt), index: zero, value: { kind: "bin", op: "-", left, right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc }, loc },
        {
          kind: "if",
          cond: { kind: "bin", op: "===", left, right: zero, type: BOOL, loc },
          then: [{ kind: "exprStmt", expr: { kind: "callValue", callee: ref(done), args: [], type: VOID, loc }, loc }],
          else_: null,
          loc,
        },
      ];
      const arms = armsOf(pT);
      const tag = arms.findIndex((a) => a.kind === "promise");
      const promT = arms[tag] as (IrType & { kind: "promise" }) | undefined;
      const hop: IrStmt = { kind: "exprStmt", expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc }, loc };
      let wait: IrStmt = hop;
      if (promT) {
        const value: IrExpr = pT.kind === "union" ? { kind: "unionNarrow", unionId: pT.unionId, tag, value: ref(p), type: promT, loc } : ref(p);
        const awaited: IrStmt = { kind: "exprStmt", expr: { kind: "awaitExpr", value, type: promT.inner, loc }, loc };
        wait = pT.kind === "union"
          ? { kind: "if", cond: { kind: "unionIsTag", unionId: pT.unionId, tag, negated: false, value: ref(p), type: BOOL, loc }, then: [awaited], else_: [hop], loc }
          : awaited;
      }
      L.liftedFns.push({
        name,
        params: [p, cnt, done].map((l) => ({ localId: l.id, name: l.name, type: l.type })),
        returnType: VOID,
        locals: L.ctx.locals,
        body: [{ kind: "tryCatch", tryBody: [wait], catchBody: [], catchLocalId: caught.id, finallyBody: null, loc }, ...count],
        loc,
        async: true,
      });
    } finally {
      L.fnStack.pop();
    }
    return name;
  };
  const types = elems.map((e) => e.type);
  const key = `drain:${types.map(typeKey).join(",")}`;
  let driver = L.retagHelpers.get(key);
  if (!driver) {
    const steps = types.map(stepOf);
    driver = `%promise.drain.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, driver);
    const fnCtx = newFnCtx(true, null, { kind: "func", params: types, ret: retT }, VOID);
    L.fnStack.push(fnCtx);
    try {
      const params = types.map((t, i) => L.declareHiddenLocal(`p${i}`, t));
      const w = L.declareHiddenLocal("w", wT);
      const cnt = L.declareHiddenLocal("cnt", cntT);
      const ref = (l: { id: string; type: IrType }): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
      const resolve: IrExpr = { kind: "recordGet", obj: ref(w), shapeId: wShapeId, field: "resolve", type: resolveT, loc };
      L.liftedFns.push({
        name: driver,
        params: params.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
        returnType: retT,
        locals: L.ctx.locals,
        body: [
          { kind: "varDecl", localId: w.id, init: { kind: "promiseWithResolvers", type: wT, loc }, loc },
          { kind: "varDecl", localId: cnt.id, init: { kind: "arrayLit", elems: [{ kind: "numLit", value: types.length, type: F64, loc }], type: cntT, loc }, loc },
          ...params.map((p, i): IrStmt => ({ kind: "exprStmt", expr: { kind: "call", callee: steps[i]!, args: [ref(p), ref(cnt), resolve], type: retT, loc }, loc })),
          { kind: "return", value: { kind: "recordGet", obj: ref(w), shapeId: wShapeId, field: "promise", type: retT, loc }, loc },
        ],
        loc,
      });
    } finally {
      L.fnStack.pop();
    }
  }
  return { kind: "call", callee: driver, args: elems, type: retT, loc };
}

/** The settled-result element behind an allSettled call, read off the
   * CHECKER's own result type: `Promise<R[]>` for an array argument, or
   * `Promise<[R, R, ...]>` for the tuple overload an array literal selects —
   * with one shared R the tuple IS an array, the same equivalence
   * Promise.all already relies on. Null for any other shape. */
  function allSettledElemType(L: Lowerer, call: ts.CallExpression): IrType | null {
    const t = L.mapTypeOf(L.typeOf(call));
    if (t?.kind !== "promise") return null;
    const payload = t.inner;
    if (payload.kind === "array") return payload.elem;
    if (payload.kind !== "record") return null;
    const shape = L.shapes.get(payload.shapeId);
    if (!shape?.tuple || shape.fields.length === 0) return null;
    const first = shape.fields[0]!.type;
    return shape.fields.every((f) => typeEquals(f.type, first)) ? first : null;
  }

/** `Promise<T>` into a promise of its SETTLED description — the helper that
   * makes allSettled's entries unable to reject:
   *
   *   async (p) => { try { return {status:"fulfilled", value: await p}; }
   *                  catch (e) { return {status:"rejected", reason: e}; } }
   *
   * Both arms come from the checker's own PromiseSettledResult mapping, so
   * the field names and the reason's checked-dynamic type are its, not a
   * shape invented here. Null when that mapping is not the expected pair of
   * a value-carrying and a reason-carrying record — the caller then fences
   * instead of guessing which arm is which. */
  function settledWrapAdapter(L: Lowerer, promT: IrType & { kind: "promise" },
    settledT: IrType,
    loc: SrcLoc,): string | null {
    if (settledT.kind !== "union") return null;
    const def = L.unions.get(settledT.unionId);
    if (!def || def.arms.length !== 2) return null;
    const armOf = (field: string): { tag: number; shapeId: string } | null => {
      for (const [i, arm] of def.arms.entries()) {
        if (arm.kind !== "record") continue;
        if (L.shapes.get(arm.shapeId)?.fields.some((f) => f.name === field)) {
          return { tag: i, shapeId: arm.shapeId };
        }
      }
      return null;
    };
    const okArm = armOf("value");
    const errArm = armOf("reason");
    if (!okArm || !errArm || okArm.tag === errArm.tag) return null;
    const okShape = L.shapes.get(okArm.shapeId);
    const errShape = L.shapes.get(errArm.shapeId);
    if (!okShape || !errShape) return null;
    if (errShape.fields.find((f) => f.name === "reason")?.type.kind !== "dyn") return null;

    const key = `settledwrap:${typeKey(promT)}:${typeKey(settledT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing) return existing;
    const name = `%promise.settled.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);

    const funcType: IrType & { kind: "func" } = {
      kind: "func", params: [promT], ret: { kind: "promise", inner: settledT },
    };
    const fnCtx = newFnCtx(true, null, funcType, settledT);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const pLocal = L.declareHiddenLocal("p", promT);
      const eLocal = L.declareHiddenLocal("e", CAUGHT);
      const awaited: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: promT.inner,
        loc,
      };
      // A record literal presents its fields exactly as the interned shape
      // declares them, so both arms are built from the shape's own list.
      const litFor = (shapeId: string, fields: { name: string; type: IrType }[],
        supply: (f: { name: string; type: IrType }) => IrExpr | null): IrExpr | null => {
        const out: { name: string; value: IrExpr }[] = [];
        for (const f of fields) {
          const v = supply(f);
          if (!v) return null;
          out.push({ name: f.name, value: v });
        }
        return { kind: "recordLit", fields: out, type: { kind: "record", shapeId }, loc };
      };
      const statusLit = (s: string): IrExpr => ({ kind: "strLit", value: s, type: STRING, loc });
      // A void-settling entry carries the unit it actually settles with.
      const okLit = litFor(okArm.shapeId, okShape.fields, (f) =>
        f.name === "status" ? statusLit("fulfilled")
          : f.name === "value"
            ? L.coerceToExpected(
                promT.inner.kind === "void"
                  ? { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }
                  : awaited,
                f.type,
              )
            : null);
      const errLit = litFor(errArm.shapeId, errShape.fields, (f) =>
        f.name === "status" ? statusLit("rejected")
          : f.name === "reason"
            ? { kind: "caughtToDyn", value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc }, type: DYN, loc }
            : null);
      if (!okLit || !errLit) {
        L.retagHelpers.delete(key);
        return null;
      }
      const tryBody: IrStmt[] = [];
      // A void entry still has to AWAIT before it can answer.
      if (promT.inner.kind === "void") tryBody.push({ kind: "exprStmt", expr: awaited, loc });
      tryBody.push({
        kind: "return",
        value: { kind: "unionWrap", unionId: settledT.unionId, tag: okArm.tag, value: okLit, type: settledT, loc },
        loc,
      });
      const catchBody: IrStmt[] = [{
        kind: "return",
        value: { kind: "unionWrap", unionId: settledT.unionId, tag: errArm.tag, value: errLit, type: settledT, loc },
        loc,
      }];
      const ctx = L.ctx;
      L.liftedFns.push({
        name,
        params: [{ localId: pLocal.id, name: pLocal.name, type: promT }],
        returnType: settledT,
        locals: ctx.locals,
        // No captures: the promise arrives as a PARAMETER, so this is a
        // plain module function every site calls directly.
        body: [{ kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc }],
        loc,
        async: true,
      });
      return name;
    } finally {
      L.fnStack.pop();
    }
  }

/** Whether a `Promise.all(...)` call's combined result is DISCARDED —
   * the call is its own expression statement, or it is awaited and that
   * await is. Stricter than voidAllResultIsAValue, deliberately: that
   * predicate answers "not a value" for `const r = await Promise.all(ps)`
   * too (the call's parent is the await either way), which is fine where
   * both readings fulfil with a representable value and is NOT fine where
   * the collapse is the only lowering — a bound name would silently
   * receive void instead of the array. */
  function allResultIsDiscarded(call: ts.CallExpression): boolean {
    const p = call.parent as ts.Node | undefined;
    if (p === undefined) return false;
    if (ts.isExpressionStatement(p)) return true;
    return ts.isAwaitExpression(p) && ts.isExpressionStatement(p.parent);
  }

  export function lowerPromiseStaticCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    if (L.chainBlocked(call)) return null;
    const member = L.stdlibGlobalMember(access, "Promise");
    if (member === null) return null;
    const loc = locOf(call);
    if (member === "race") {
      const argNode = call.arguments.length === 1 ? call.arguments[0]! : null;
      if (
        !argNode ||
        !ts.isArrayLiteralExpression(argNode) ||
        argNode.elements.some(ts.isSpreadElement) ||
        argNode.elements.length === 0
      ) {
        L.noLowering(
          "Promise.race over this argument shape",
          call,
          "a non-empty array LITERAL of promises is the supported form: Promise.race([p, q])",
        );
      }
      const resultT = L.mapTypeOf(L.typeOf(call));
      if (resultT?.kind !== "promise") {
        L.noLowering(
          "Promise.race with this combined result type",
          call,
          "the entries' value types must combine into a representable union",
        );
      }
      const resultArms =
        resultT.inner.kind === "union" ? (L.unions.get(resultT.inner.unionId)?.arms ?? []) : null;
      const compatible = (inner: IrType): boolean => {
        if (typeEquals(inner, resultT.inner)) return true;
        if (!resultArms) return false;
        if (inner.kind === "union") {
          const arms = L.unions.get(inner.unionId)?.arms ?? [];
          return arms.every((a) => resultArms.some((b) => typeEquals(a, b)));
        }
        return resultArms.some((a) => typeEquals(a, inner));
      };
      const entries = argNode.elements.map((el) => {
        const entry = L.lowerExpr(el);
        if (entry.type.kind !== "promise") {
          L.noLowering(
            "Promise.race over non-promise entries",
            el,
            "JS would resolve plain values — wrap them: new Promise((r) => r(v))",
          );
        }
        if (!compatible(entry.type.inner)) {
          L.unsupported(
            "SC1090",
            el,
            `Promise.race entries of inner type '${L.fmt(entry.type.inner)}' under a ` +
              `'${L.fmt(resultT.inner)}' result (every entry must be the result type, one ` +
              `of its arms, or a sub-union of it)`,
          );
        }
        return entry;
      });
      return { kind: "intrinsic", name: "promise.race", args: entries, type: resultT, loc };
    }
    // `Promise.all(ps)` over ONE promise type: the argument is any
    // expression of type Promise<T>[] (promise-element arrays are real —
    // `refs.map(loadAsync)`, an annotated literal) and the result is the
    // checker's Promise<T[]>. Node-exact through the runtime's countdown
    // combinator: the values array is filled per INPUT index regardless of
    // settlement order, the first rejection (in settlement order) wins and
    // later ones count as handled, the empty array resolves immediately,
    // and already-settled entries settle inline. Promise<void> entries
    // collapse to a `Promise<void>` result (a void[] value has no
    // representation; `await Promise.all(voids)` is the supported shape).
    // Heterogeneous ARRAY LITERALS land on the tuple overload
    // (Promise<[A, B]>) and fence here — one promise type is the bound.
    if (member === "all") {
      const argNode = call.arguments.length === 1 ? call.arguments[0]! : null;
      if (!argNode) {
        L.noLowering(
          "Promise.all with this argument shape",
          call,
          "one array of promises is the supported form: Promise.all(ps) with ps: Promise<T>[]",
        );
      }
      // A UNIFORM array literal — `Promise.all([readFile(a), readFile(b)])`
      // where every entry is the SAME Promise<T> (the portless
      // generateHostCertAsync pair): the checker's tuple overload types
      // the literal as [Promise<T>, Promise<T>], but with one shared T
      // the tuple IS an array — the entries lower into a Promise<T>[]
      // and the result is Promise<T[]> (destructuring reads it exactly
      // like the tuple; the elements are the same T either way).
      if (
        ts.isArrayLiteralExpression(argNode) &&
        !argNode.elements.some(ts.isSpreadElement) &&
        argNode.elements.length > 0
      ) {
        const elems = argNode.elements.map((el) => L.lowerExpr(el));
        const first = elems[0]!.type;
        if (
          first.kind === "promise" &&
          elems.every((e) => e.type.kind === "promise" && typeEquals(e.type, first))
        ) {
          const entriesArr: IrExpr = { kind: "arrayLit", elems, type: arrayOf(first), loc };
          // An ALL-VOID literal whose result is held rather than awaited for
          // its effect: the same story as the array-expression form one
          // block down. The void collapse below answers `await
          // Promise.all([a(), b()])` with a `Promise<void>` and builds
          // nothing; a held value needs the array of undefineds Node
          // fulfils with.
          if (first.inner.kind === "void" && voidAllResultIsAValue(call)) {
            const built = voidAllOverArray(L, call, entriesArr, { kind: "array", elem: first }, loc);
            if (built) return built;
          }
          const resultT: IrType = {
            kind: "promise",
            inner: first.inner.kind === "void" ? VOID : arrayOf(first.inner),
          };
          // Node's settlement turns: the settle-counting combinator, not the
          // runtime's all (which resumes awaiters a tick early).
          const counted = first.inner.kind === "void"
            ? voidCountdown(L, entriesArr, first, loc)
            : valuesCountdown(L, entriesArr, first, loc);
          if (counted) return counted;
          return { kind: "intrinsic", name: "promise.all", args: [entriesArr], type: resultT, loc };
        }
        // MIXED entries where some entry is already an ISLAND value (the
        // withPlugins shape: Promise.all([loadBuiltinPlugins(),
        // loadPlugins(plugins)]) with an 'any'-typed loader): the
        // ENGINE's own Promise.all runs — island entries pass through,
        // STATIC promises cross as real engine thenables (the reverse
        // bridge, payload-domain gated), plain values marshal per the
        // boundary — and the combined result stays an island value
        // (awaiting it rides the island→static promise bridge; element
        // reads are the routed keyed ops). All-static tuples keep the
        // typed fence hint below. --dynamic only by construction: jsval
        // entries exist only there.
        if (elems.some((e) => e.type.kind === "jsval")) {
          const diagsBefore = L.diags.length;
          try {
            const marshaled = argNode.elements.map((el, i) => L.jsvalIn(elems[i]!, el));
            return {
              kind: "jsOp",
              op: "callMethod",
              name: "all",
              args: [
                { kind: "jsOp", op: "globalGet", name: "Promise", args: [], type: JSVAL, loc },
                { kind: "jsOp", op: "arrLit", args: marshaled, type: JSVAL, loc },
              ],
              type: JSVAL,
              loc,
            };
          } catch (err) {
            // An entry outside every crossing domain: drop the boundary
            // diagnostics and let the shape fence below name the fix.
            if (!(err instanceof PoisonError)) throw err;
            L.diags.splice(diagsBefore);
          }
        }
        {
          const hetero = heterogeneousAll(L, call, elems, loc);
          if (hetero) return hetero;
        }
        L.noLowering(
          "Promise.all over this argument shape",
          argNode,
          "the entries must share ONE promise type — Promise.all([p, q]) lowers when p and q are the same Promise<T>",
        );
      }
      let entries = L.lowerExpr(argNode);
      // A SET of promises (`Promise.all(preparations)` over a `Set` the
      // caller filled with `add(promise)`): Promise.all reads the set's
      // values in insertion order at the call, the same snapshot `[...s]`
      // and Array.from(s) take, so it lowers as the array form over that
      // drain. Element types that are not promises keep the fence below.
      if (entries.type.kind === "set" && (entries.type.elem.kind === "promise" || entries.type.elem.kind === "dyn")) {
        entries = {
          kind: "setIntrinsic", method: "toArray", receiver: entries, args: [],
          type: arrayOf(entries.type.elem), loc,
        };
      }
      // A NON-literal island argument (`Promise.all(plugins.map((p) =>
      // loadPlugin(p)))` — the loadPlugins shape, where the checker
      // spells `any[]`): the ENGINE's own Promise.all runs over the
      // marshaled array (an 'any' value passes through; an `any[]` value
      // lifts per element by reference), the result staying an island
      // value the static side awaits through the island→static bridge.
      if (
        entries.type.kind === "jsval" ||
        (entries.type.kind === "array" && entries.type.elem.kind === "jsval")
      ) {
        const diagsBefore = L.diags.length;
        try {
          const arg = L.jsvalIn(entries, argNode);
          return {
            kind: "jsOp",
            op: "callMethod",
            name: "all",
            args: [{ kind: "jsOp", op: "globalGet", name: "Promise", args: [], type: JSVAL, loc }, arg],
            type: JSVAL,
            loc,
          };
        } catch (err) {
          if (!(err instanceof PoisonError)) throw err;
          L.diags.splice(diagsBefore);
        }
      }
      if (entries.type.kind === "dyn" && allResultIsDiscarded(call)) {
        const built = dynAllOverArray(L, entries, loc);
        if (built) return built;
      }
      // Promise.all over checked-dynamic entries whose combined result is
      // USED (`Promise<any[]>`: a JS array or Set of promises the checker
      // types any): each entry is awaited as a checked-dynamic value, the
      // same settlement turn the promise countdown gives every entry, and
      // the payload is the array of those values. The whole dyn array and
      // a static array of dyn boxes both ride the countdown.
      if (
        entries.type.kind === "dyn" ||
        (entries.type.kind === "array" && entries.type.elem.kind === "dyn")
      ) {
        const built = valuesCountdown(L, entries, DYN, loc);
        if (built) return built;
      }
      if (entries.type.kind !== "array" || entries.type.elem.kind !== "promise") {
        // The heterogeneous-literal case: the checker's tuple overload
        // types the literal as a TUPLE of promises (a tuple-flagged record
        // here), or a union-of-promises element survives as the array's
        // elem — either way the fix is one shared promise type, so say
        // that.
        const tupleFields =
          entries.type.kind === "record" ? L.shapes.get(entries.type.shapeId) : undefined;
        const mixedPromises =
          (entries.type.kind === "array" &&
            entries.type.elem.kind === "union" &&
            (L.unions.get(entries.type.elem.unionId)?.arms ?? []).every(
              (a) => a.kind === "promise",
            )) ||
          (tupleFields?.tuple === true &&
            tupleFields.fields.every((f) => f.type.kind === "promise"));
        L.noLowering(
          "Promise.all over this argument shape",
          argNode,
          mixedPromises
            ? "the entries must share ONE promise type — annotate the array (const ps: Promise<T>[] = [...]) " +
              "so the result is Promise<T[]>, not a tuple"
            : "an array of promises (Promise<T>[]) is the supported form",
        );
      }
      const inner = entries.type.elem.inner;
      // `Promise<void>[]` whose combined result is USED as a value —
      // `const settled = Promise.all(pendingWrites)`, zapo's history-sync
      // shape. The collapse below answers `await Promise.all(voids)` with a
      // `Promise<void>` and builds no array at all, which is right exactly
      // while nothing reads the payload; bound to a name it is not, because
      // the checker types the call `Promise<void[]>` — spelled
      // `Promise<(null | undefined)[]>` by the type mapping — and a void
      // promise does not fit that slot.
      if (inner.kind === "void" && voidAllResultIsAValue(call)) {
        const built = voidAllOverArray(L, call, entries, entries.type, loc);
        if (built) return built;
      }
      // `await Promise.all(ps)` as a STATEMENT, over entries whose payload
      // is the checked-dynamic value (`Promise<unknown>[]` — zapo's
      // messaging send fan-out): the payload array has no static
      // representation (see the fence below), but nothing reads it. The
      // void-collapsing form is then exact and not an approximation: the
      // combinator still subscribes to every entry, still settles when the
      // last one does, and the FIRST rejection still wins — it just passes
      // no values array, exactly as an all-void `Promise.all` already does
      // in this same position.
      if (inner.kind === "dyn" && allResultIsDiscarded(call)) {
        return {
          kind: "intrinsic",
          name: "promise.all",
          args: [entries],
          type: { kind: "promise", inner: VOID },
          loc,
        };
      }
      // A checked-dynamic payload with the combined result USED (`Promise<any[]>`
      // bound to a name, returned, or chained): the values countdown, whose
      // payload collapses to the checked-dynamic array the mapping gives
      // `Promise<any[]>` (see countdown's `collapse`).
      if (inner.kind === "dyn") {
        const collapsed = valuesCountdown(L, entries, entries.type.elem, loc);
        if (collapsed) return collapsed;
      }
      const resultT: IrType | null =
        inner.kind === "void"
          ? { kind: "promise", inner: VOID }
          : L.mapTypeOf(L.typeOf(call));
      if (
        resultT?.kind !== "promise" ||
        (inner.kind !== "void" &&
          (resultT.inner.kind !== "array" || !typeEquals(resultT.inner.elem, inner)))
      ) {
        // A CHECKED-DYNAMIC entry payload (`Promise<unknown>[]`,
        // `Promise<object>[]`) reaches here for a reason that has nothing
        // to do with tuples: the combined result is `unknown[]`, and an
        // array whose element is dyn IS the dyn (types.ts' collapse —
        // ScrArr has no dyn element kind), so `resultT.inner` is `dyn`
        // and there is no values array for the countdown combinator to
        // pre-size. Saying "annotate the array so the result is
        // Promise<T[]>" there is advice the source has ALREADY taken.
        if (inner.kind === "dyn") {
          L.noLowering(
            "Promise.all whose combined result is a checked-dynamic array",
            call,
            "the entries' payload is 'unknown'/'object', so the result array is the checked-dynamic value " +
              "and the combinator has no static array to fill — give the entries a concrete payload " +
              "(Promise<T>[] for some representable T), or discard the result (`await Promise.all(ps)` as a " +
              "statement) when it is awaited only for its settling",
          );
        }
        L.noLowering(
          "Promise.all with this combined result type",
          call,
          "the entries must share ONE promise type — annotate the array (const ps: Promise<T>[] = [...]) " +
            "so the result is Promise<T[]>, not a tuple",
        );
      }
      const counted = inner.kind === "void" || inner.kind === "dyn"
        ? voidCountdown(L, entries, entries.type.elem, loc)
        : valuesCountdown(L, entries, entries.type.elem, loc);
      if (counted) return counted;
      return { kind: "intrinsic", name: "promise.all", args: [entries], type: resultT, loc };
    }
    // `Promise.allSettled([...])` over a UNIFORM array literal: each entry is
    // WRAPPED first — synchronously — into a promise that cannot reject, and
    // only then does the existing all-combinator run over them.
    //
    // Wrapping first is the point, not a detail. Awaiting the entries in
    // sequence would build the same array, but an entry rejecting while an
    // earlier one is still pending would sit UNHANDLED until its turn, and
    // Node reports that. The wrapper call attaches its handler immediately,
    // so no entry is ever unobserved, and `all` over promises that cannot
    // reject settles exactly when the last one does.
    if (member === "allSettled") {
      if (discardsResult(call)) {
        const drained = allSettledDrain(L, call, loc);
        if (drained) return drained;
      }
      const argNode = call.arguments.length === 1 ? call.arguments[0]! : null;
      const settledElem = allSettledElemType(L, call);
      if (
        argNode &&
        ts.isArrayLiteralExpression(argNode) &&
        !argNode.elements.some(ts.isSpreadElement) &&
        argNode.elements.length > 0
      ) {
        const elems = argNode.elements.map((el) => L.lowerExpr(el));
        const first = elems[0]!.type;
        if (
          settledElem &&
          first.kind === "promise" &&
          elems.every((e) => e.type.kind === "promise" && typeEquals(e.type, first))
        ) {
          const counted = settledCountdown(
            L,
            { kind: "arrayLit", elems, type: arrayOf(first), loc },
            first,
            settledElem,
            loc,
          );
          if (counted) return counted;
          const wrapper = settledWrapAdapter(L, first, settledElem, loc);
          if (wrapper) {
            const wrappedT: IrType = { kind: "promise", inner: settledElem };
            const wrapped = elems.map((e): IrExpr => ({
              kind: "call", callee: wrapper, args: [e], type: wrappedT, loc,
            }));
            const entriesArr: IrExpr = { kind: "arrayLit", elems: wrapped, type: arrayOf(wrappedT), loc };
            const resultT: IrType = { kind: "promise", inner: arrayOf(settledElem) };
            return { kind: "intrinsic", name: "promise.all", args: [entriesArr], type: resultT, loc };
          }
        }
        // The same literal with DIFFERENT payloads per entry: one settled
        // wrapper per position, then the heterogeneous tuple combinator
        // Promise.all has had all along. `settledElem` is null for exactly
        // this shape — it asks whether every position shares one description
        // — so the uniform path above cannot have taken it.
        const hetero = heterogeneousAllSettled(L, call, elems, loc);
        if (hetero) return hetero;
      }
      // The same over an ARRAY EXPRESSION (`Promise.allSettled(pending)`):
      // one lifted helper wraps every entry FIRST, in a plain loop, and only
      // then hands the wrapped array to the combinator. The wrapping loop
      // runs to completion before a single await, so no entry's rejection is
      // ever unobserved — the same reason the literal form wraps before it
      // combines.
      if (argNode && settledElem) {
        const entries = L.lowerExpr(argNode);
        if (entries.type.kind === "array" && entries.type.elem.kind === "promise") {
          const built = allSettledOverArray(L, entries, entries.type.elem, settledElem, loc);
          if (built) return built;
        }
        if (entries.type.kind === "dyn" && settledElem) {
          const counted = settledCountdown(L, entries, DYN, settledElem, loc);
          if (counted) return counted;
        }
      }
      L.noLowering(
        "Promise.allSettled over this argument shape",
        call,
        "an array of promises sharing ONE type is the supported form",
      );
    }
    if (member === "any") {
      L.noLowering(
        `Promise.${member}`,
        call,
        "await each element in a loop (Promise.all compiles over a Promise<T>[] array, " +
          "Promise.race over an array literal)",
      );
    }
    // Promise.withResolvers<T>(): the executor pieces without an
    // executor — a pending promise plus its runtime resolve/reject
    // closures in the `{ promise, resolve, reject }` record. The
    // overrides declaration shapes the record so its fields map exactly
    // (plain-value resolve, Error-pinned reject); the emitter assembles
    // the record from the newPromise machinery.
    if (member === "withResolvers") {
      if (call.arguments.length !== 0) {
        L.noLowering(`Promise.withResolvers with arguments`, call);
      }
      // The type mapper owns the record shape (its withResolvers
      // special-case — the anonymous ambient literal fails the record
      // provenance gate, so the mapper interns the shape manually).
      const resultT = L.mapTypeOf(L.typeOf(call));
      if (resultT?.kind !== "record") {
        L.noLowering(
          "Promise.withResolvers at this type",
          call,
          "the promised value's type must be representable — annotate it: Promise.withResolvers<T>()",
        );
      }
      return { kind: "promiseWithResolvers", type: resultT, loc };
    }
    // Promise.try(f) — call f SYNCHRONOUSLY, fulfill with its plain
    // result, adopt a returned promise, and turn a synchronous throw
    // into a rejection. That is observably `(async () => f())()` —
    // tick-for-tick in Node for plain results (probed), with the
    // promise-returning form riding the async return-adoption machinery
    // (its one-tick residue is SEMANTICS.md 358) — so the lowering IS
    // that wrapper: one interned async helper per callback type. The
    // ...args form fences (close over the values instead).
    if (member === "try") {
      const fNode = call.arguments[0];
      if (call.arguments.length !== 1 || fNode === undefined || ts.isSpreadElement(fNode)) {
        L.noLowering(
          `Promise.try with ${call.arguments.length} arguments`,
          call,
          "the ...args form has no lowering — close over the values: Promise.try(() => f(a, b))",
        );
      }
      const f = L.lowerExpr(fNode);
      if (f.type.kind !== "func" || f.type.params.length !== 0) {
        L.noLowering(
          `Promise.try over a callback of type '${L.checker.typeToString(L.typeOf(fNode))}'`,
          fNode,
          "a zero-parameter function is the supported form",
        );
      }
      const resultT = L.mapTypeOf(L.typeOf(call));
      if (resultT?.kind !== "promise") {
        L.noLowering(
          "Promise.try at this type",
          call,
          "the promised value's type must be representable — annotate it: Promise.try<T>(f)",
        );
      }
      const inner = resultT.inner;
      const ret = f.type.ret;
      // The helper's return must BE the callback's result (fulfillment)
      // or its adopted settlement (promise results) — anything the
      // checker widened past that has no adapter here.
      const settled = ret.kind === "promise" ? ret.inner : ret;
      if (!typeEquals(settled, inner) && !(isUnitType(settled) && inner.kind === "void") && !(settled.kind === "void" && inner.kind === "void")) {
        L.noLowering(
          "Promise.try where the callback's result type differs from the promised type",
          call,
          "annotate both to one T: Promise.try<T>(f) with f returning T or Promise<T>",
        );
      }
      const key = `promise.try:${typeKey(f.type)}`;
      let helper = L.arrHofHelpers.get(key);
      if (!helper) {
        helper = `%promise.try.${L.arrHofHelpers.size}`;
        L.arrHofHelpers.set(key, helper);
        const fRef: IrExpr = { kind: "varRef", localId: "f.0", type: f.type, loc };
        const callF: IrExpr = { kind: "callValue", callee: fRef, args: [], type: ret, loc };
        const body: IrStmt[] = [];
        if (inner.kind === "void") {
          // Void settlements: evaluate (awaiting a promise result) and
          // complete — the async machinery fulfills the void promise.
          const effect: IrExpr =
            ret.kind === "promise" ? { kind: "awaitExpr", value: callF, type: ret.inner, loc } : callF;
          body.push({ kind: "exprStmt", expr: effect, loc });
          body.push({ kind: "return", value: null, loc });
        } else {
          // lowerReturnValue's async rule, mirrored: a promise result
          // awaits (adoption), a plain result returns directly.
          const value: IrExpr =
            ret.kind === "promise" ? { kind: "awaitExpr", value: callF, type: ret.inner, loc } : callF;
          body.push({ kind: "return", value, loc });
        }
        const lifted: IrFunction = {
          name: helper,
          params: [{ localId: "f.0", name: "f", type: f.type }],
          returnType: inner,
          locals: [{ id: "f.0", name: "f", type: f.type, mutable: true }],
          body,
          loc,
          async: true,
        };
        L.liftedFns.push(lifted);
      }
      return { kind: "call", callee: helper, args: [f], type: resultT, loc };
    }
    // Promise.resolve — the already-settled promise. Zero arguments is
    // Promise<void>; a PROMISE argument is returned as-is (the spec's
    // native-promise identity — every scriptc promise is native, so
    // Promise.resolve(p) === p exactly); a plain representable value
    // fulfills a fresh promise immediately. Thenables (a `then`-carrying
    // object would be ADOPTED in JS, not wrapped) and promise-armed
    // unions (wrap-or-identity depends on the runtime arm) fence.
    if (member === "resolve") {
      if (call.arguments.length > 1 || call.arguments.some((a) => ts.isSpreadElement(a))) {
        L.noLowering(`Promise.resolve with ${call.arguments.length} arguments`, call);
      }
      const argNode = call.arguments[0];
      if (argNode !== undefined) {
        const argT = L.typeOf(argNode);
        const argIr = L.mapTypeOf(argT);
        if (argIr?.kind === "promise") {
          const v = L.lowerExpr(argNode);
          if (v.type.kind !== "promise") L.badType(argNode, argT);
          return v;
        }
        if (argIr?.kind === "union" &&
            (L.unions.get(argIr.unionId)?.arms ?? []).some((a) => a.kind === "promise")) {
          // "wrap-or-identity depends on the runtime arm" is a REASON TO
          // TEST THE ARM, not a reason to refuse — and for the SETTLE-OR-
          // VALUE shape (`Promise<T> | T`) the compiler already tests it:
          // `await` on this exact union walks the tag and picks the branch
          // (settleOrValueAwait). Promise.resolve is the same union asked
          // the other question, so it takes the same walk with the wrap
          // where the await was. Only that shape — a union whose non-
          // promise arms are exactly the promise's payload — crosses; a
          // union hiding a DIFFERENT payload keeps the fence below,
          // because there the answer really would depend on which arm.
          // The shape is decided BEFORE the argument is lowered. Lowering
          // first and asking afterwards would run the operand's lowering on
          // the way to a fence, and a fence is not where a second, unrelated
          // diagnostic should come from: every union this rule declines must
          // keep reporting exactly the SC2020 it reported before.
          const uArms = L.unions.get(argIr.unionId)?.arms ?? [];
          const pArm = uArms.find((a) => a.kind === "promise");
          if (pArm?.kind === "promise" && L.settleOrValueAwaitYields(argIr, pArm.inner)) {
            let operand = L.lowerExpr(argNode);
            // The operand can carry more arms than the checker's narrowed type (`if (!v) return; Promise.resolve(v)` of a `boolean |
            // Promise<boolean> | undefined`): it is re-tagged into the narrowed union first, the unit arms the narrowing excluded trapping.
            if (operand.type.kind === "union" && operand.type.unionId !== argIr.unionId) {
              const excluded = new Set<number>();
              (L.unions.get(operand.type.unionId)?.arms ?? []).forEach((arm, i) => {
                if (isUnitType(arm) && L.armTag(argIr.unionId, arm) < 0) excluded.add(i);
              });
              const retag = excluded.size > 0 ? L.unionRetagHelper(operand.type.unionId, argIr.unionId, locOf(argNode), excluded) : null;
              if (retag) operand = { kind: "call", callee: retag, args: [operand], type: argIr, loc: locOf(argNode) };
            }
            const bridged = L.settleOrValueResolve(operand, locOf(argNode));
            if (bridged !== null) return bridged;
          }
          // `Promise<void> | undefined` (a sink's `void | Promise<void>` result): the only data arm is the unit `undefined`, which Promise.resolve wraps
          // into the already-settled payload-less promise (the zero-argument form), and the promise arm passes through identically. The union's tag picks.
          if (pArm?.kind === "promise" && pArm.inner.kind === "void" && uArms.every((a) => a === pArm || a.kind === "undefinedT")) {
            const lv = L.lowerExpr(argNode);
            if (lv.type.kind === "union" && lv.type.unionId === argIr.unionId) {
              const pTag = uArms.indexOf(pArm);
              const slot = L.declareHiddenLocal("%presolveV", lv.type);
              const ref: IrExpr = { kind: "varRef", localId: slot.id, type: lv.type, loc: locOf(argNode) };
              const l0 = locOf(argNode);
              return {
                kind: "seqExpr",
                stmts: [{ kind: "varDecl", localId: slot.id, init: lv, loc: l0 }],
                result: {
                  kind: "ternary",
                  cond: { kind: "unionIsTag", unionId: argIr.unionId, tag: pTag, negated: false, value: ref, type: BOOL, loc: l0 },
                  then: { kind: "unionNarrow", unionId: argIr.unionId, tag: pTag, value: ref, type: pArm, loc: l0 },
                  else_: { kind: "intrinsic", name: "promise.resolve", args: [], type: pArm, loc: l0 },
                  type: pArm,
                  loc: l0,
                },
                type: pArm,
                loc: l0,
              };
            }
          }
          L.noLowering(
            "Promise.resolve over a value that may already be a promise",
            argNode,
            "narrow first: a plain value wraps, a promise passes through identically — the union hides which",
          );
        }
        if (argIr?.kind === "record" || argIr?.kind === "object") {
          const thenSym = L.checker.getPropertyOfType(argT, "then");
          if (thenSym !== undefined) {
            L.noLowering(
              "Promise.resolve of a thenable",
              argNode,
              "JS would ADOPT the then method, not wrap the object — await the thenable's settlement explicitly",
            );
          }
        }
      }
      // tsc types `Promise.resolve([])` as `Promise<never[]>`: the empty
      // literal has no element of its own, and `resolve<T>(value: T):
      // Promise<Awaited<T>>` puts a conditional type between the slot's
      // contextual type and T, so the inference that supplies an element
      // in every ordinary slot never runs here. `never[]` then maps to
      // the f64 array — the uninhabited's representation, not the slot's
      // element — and the coercion at the return fences on a
      // 'Promise<number[]>' the source never wrote.
      //
      // Two places already state this rule for a bare `[]`
      // (lowerExprExpecting's array slot and lowerReturnValue's return
      // slot, both for the same reason); this is the same rule one
      // wrapper out. It is sound for the same reason those are: the
      // literal is EMPTY, so the element type it is BUILT at is
      // unobservable — no element exists to read, and the array's own
      // element vtable only ever runs over elements. Only the slot has
      // an opinion, so ask the slot. A NON-EMPTY literal keeps the
      // checker's answer: there the payload has an identity a caller can
      // observe (`Promise.resolve(arr)` then `(await p) === arr`), and
      // rebuilding it at a different width would be a COPY.
      //
      // An ASYNC return slot contributes the awaited-or-thenable union
      // (`readonly Row[] | PromiseLike<readonly Row[]>`) rather than a
      // promise, which is exactly the shape lowerReturnValue's own note
      // says defeated the bare-`[]` rule until it asked ctx.returnType
      // instead. Both constituents name the same array here, so the
      // constituents are mapped and the answer taken only when they
      // AGREE on one — two different array payloads, or none, decline.
      let resultT = L.mapTypeOf(L.typeOf(call));
      if (argNode !== undefined && resultT?.kind === "promise" && resultT.inner.kind === "array") {
        let bare: ts.Expression = argNode;
        while (ts.isParenthesizedExpression(bare)) bare = bare.expression;
        if (ts.isArrayLiteralExpression(bare) && bare.elements.length === 0) {
          const ctx = L.checker.getContextualType(call);
          const parts: readonly ts.Type[] =
            ctx === undefined ? [] : ctx.isUnionType() ? ts.constituentTypes(ctx) : [ctx];
          const payloads = new Map<string, IrType>();
          for (const part of parts) {
            const m = L.mapTypeOf(part);
            const arr = m?.kind === "promise" ? m.inner : m;
            if (arr?.kind === "array") payloads.set(typeKey(arr), arr);
          }
          const only = payloads.size === 1 ? [...payloads.values()][0]! : null;
          if (only !== null) resultT = { kind: "promise", inner: only };
        }
      }
      // THE OBJECT LITERAL WRITTEN AT THE CALL, built at the SLOT's shape.
      // Same defect as the bare `[]` above, one type-kind over, and the
      // same cause: `resolve<T>(value: T): Promise<Awaited<T>>` puts a
      // conditional type between the slot and T, so a literal written
      // inside the call keeps its OWN inferred type and the slot's never
      // reaches it. `Promise.resolve({ phash })` into a
      // `Promise<{ a?; b?; phash? }> | { a?; b?; phash? }` slot therefore
      // arrives as `Promise<{ phash: string }>` -- a PROMISE PAYLOAD that
      // needs a width coercion, which is the one conversion
      // `coercibleValue` does not carry, so `promiseCoerceAdapter`
      // declines and the union coercion reports SC2003: a message about
      // unions for a source that is not one. (zapo-js 1.8.2's
      // `client/coordinators/WaMessageDispatchCoordinator.ts:867` is the
      // site: the sender-key fanout hook returns
      // `Promise.resolve({ phash: computePhashV2(t) })` into the
      // customize slot's settle-or-value union.)
      //
      // The literal is BUILT AT THE SLOT, which costs NOTHING: the
      // completion rule fills each missing optional-flavored member with
      // its undefined arm exactly as `const v: C = { phash }` does one
      // line up, the promise is constructed at the slot's payload, and no
      // conversion exists to run. Teaching the width family into the
      // payload instead would have routed it through
      // `promiseCoerceAdapter`'s `async (p) => coerce(await p)`, and that
      // is a MICROTASK TURN node does not take: `const q: Promise<Wide> =
      // p` is a relabel in JS, not a re-fulfilment (7791's header).
      //
      // AT the slot and not COERCED INTO it, and the difference is
      // observable. Lowered at its own members and width-copied
      // afterwards, the value is a fresh struct that enumerates in the
      // TARGET shape's declared order -- `{ c, a }` into `{ a?; b?; c? }`
      // prints `a,c` where node prints `c,a`. Built at the slot it is one
      // recordLit whose spelling reconcileKeyOrders sees and adopts, which
      // is what every ordinary contextually-typed literal already gets.
      // The override is the only way to say that here: the checker's
      // contextual type at this position IS the literal's own.
      //
      // Sound because the literal is WRITTEN HERE: nothing else holds a
      // reference to it, so there is no identity to preserve -- the very
      // distinction the array rule above draws between a bare `[]` and a
      // named `arr`. Guarded three ways, each an under-approximation:
      //   - a SPREAD in the literal could carry runtime keys the slot's
      //     shape has no slot for, and those would DROP;
      //   - every member the literal names must exist on the slot's
      //     shape, or building there would drop it (tsc never freshness-
      //     checks this position, so an excess member really can arrive);
      //   - `recordWidthPlan` must answer for the pair, which is the
      //     width family's own statement that every slot member either
      //     copies off the literal or completes to its undefined arm.
      let literalAtSlot: ts.ObjectLiteralExpression | null = null;
      if (argNode !== undefined && resultT?.kind === "promise" && resultT.inner.kind === "record") {
        let bare: ts.Expression = argNode;
        while (ts.isParenthesizedExpression(bare)) bare = bare.expression;
        if (ts.isObjectLiteralExpression(bare) && !bare.properties.some((pr) => ts.isSpreadAssignment(pr))) {
          const ctxTs = L.checker.getContextualType(call);
          const parts: readonly ts.Type[] =
            ctxTs === undefined ? [] : ctxTs.isUnionType() ? ts.constituentTypes(ctxTs) : [ctxTs];
          // Each constituent's PAYLOAD, as a checker type: a promise arm
          // contributes its type argument, a plain arm contributes itself
          // (the settle-or-value slot spells both and they name one type).
          const payloads = new Map<string, { ir: IrType; ts: ts.Type }>();
          for (const part of parts) {
            const m = L.mapTypeOf(part);
            const payloadTs =
              m?.kind === "promise"
                ? L.checker.getTypeArguments(part as ts.TypeReference)[0]
                : part;
            if (payloadTs === undefined) continue;
            const ir = m?.kind === "promise" ? m.inner : m;
            if (ir?.kind !== "record") continue;
            // The type ARGUMENT must map to the same record the promise
            // arm's payload does, or the override would build the literal
            // at something the slot is not.
            const argIr = L.mapTypeOf(payloadTs);
            if (argIr === null || !typeEquals(argIr, ir)) continue;
            payloads.set(typeKey(ir), { ir, ts: payloadTs });
          }
          const only = payloads.size === 1 ? [...payloads.values()][0]! : null;
          const from = L.shapes.get(resultT.inner.shapeId);
          const to = only !== null && only.ir.kind === "record" ? L.shapes.get(only.ir.shapeId) : undefined;
          if (
            only !== null &&
            only.ir.kind === "record" &&
            from !== undefined &&
            to !== undefined &&
            !typeEquals(only.ir, resultT.inner) &&
            from.fields.every((f) => to.fields.some((t) => t.name === f.name)) &&
            L.recordWidthPlan(resultT.inner.shapeId, only.ir.shapeId) !== null
          ) {
            resultT = { kind: "promise", inner: only.ir };
            literalAtSlot = bare;
            L.literalCtxOverride.set(bare, only.ts);
          }
        }
      }
      if (resultT?.kind !== "promise") {
        L.noLowering(
          "Promise.resolve at this type",
          call,
          "the promised value's type must be representable — annotate it: Promise.resolve<T>(v)",
        );
      }
      if (argNode === undefined) {
        return { kind: "intrinsic", name: "promise.resolve", args: [], type: { kind: "promise", inner: VOID }, loc };
      }
      if (resultT.inner.kind === "void") {
        // ONE effect-free spelling now has a destination that can hold what
        // it produces: `Promise.resolve(null as never)` initializing a
        // record field. The checker types the call `Promise<never>`, which
        // maps to promise<void> on the ground that a throw-only promise
        // never fulfils — but this one FULFILS, with `null`, into a slot
        // spelled `Promise<S>`. No record slot holds a null, so the FIELD's
        // payload is void (mapType's nullPayloadPromiseProp) and the
        // placeholder is the already-settled payload-less promise: it
        // settles when node's settles, a rejection still propagates, and
        // every attempt to READ the fulfillment value refuses at compile
        // time rather than answering something node did not say. The type
        // is read back off the interned shape, so producer and slot cannot
        // drift. The argument is a bare `null` (nullPromisePlaceholderArg),
        // which has no effects to drop.
        const slot = L.nullPlaceholderFieldType(call);
        if (slot !== null) {
          return { kind: "intrinsic", name: "promise.resolve", args: [], type: slot, loc };
        }
        // Every other spelling keeps the fence: the argument's effects must
        // still run — no statement slot exists here for them, so only
        // effect-free spellings could drop it honestly; fence rather than
        // model that corner.
        L.noLowering("Promise.resolve with an argument at a void-promise type", call);
      }
      if (isUnitType(resultT.inner)) {
        // A unit payload (Promise<undefined>/Promise<null>) has no
        // fulfill adapter — await it as the void promise instead.
        L.noLowering("Promise.resolve at a unit-typed promise", call);
      }
      let value: IrExpr;
      try {
        value = L.lowerExprExpecting(argNode, resultT.inner);
      } finally {
        if (literalAtSlot !== null) L.literalCtxOverride.delete(literalAtSlot);
      }
      // An untyped value is PromiseResolve(v): a thenable is adopted through
      // its then (dyn.adoptPromise), not fulfilled with the object itself.
      if (value.type.kind === "dyn") {
        return { kind: "libCall", fn: "dyn.adoptPromise", args: [value], type: resultT, loc };
      }
      if (staticThenableValue(L, value.type)) {
        return {
          kind: "libCall", fn: "dyn.adoptPromise",
          args: [{ kind: "dynFrom", value, type: DYN, loc }], type: resultT, loc,
        };
      }
      return { kind: "intrinsic", name: "promise.resolve", args: [value], type: resultT, loc };
    }
    return null; // reject lands on lowerPromiseRejectCall / the member fence
  }

/** Property READS on THE `Number` global: the constants bake as number
   * literals (the non-finite ones included — numLits carry NaN and the
   * infinities), and the four PREDICATE statics read as values lift to
   * real functions over the same libCall their call sites take. Every
   * other member as a value falls through to the member fence. Null for
   * non-Number receivers. */
  export function lowerNumberStaticProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
    const member = L.stdlibGlobalMember(expr, "Number");
    if (member === null) return null;
    const value = own(NUMBER_CONSTANTS, member);
    if (value === undefined) return numberStaticPredicateFnValueOf(L, expr, member);
    return { kind: "numLit", value, type: F64, loc: locOf(expr) };
  }

/** True when `node`'s checker type is the timer `Timeout` handle (the
   * fallback's `Timeout` or @types/node's `NodeJS.Timeout`) — provenance,
   * not name, so a user's own `Timeout` never matches. The handle maps to
   * f64, so the method calls below can't tell it from a plain number by IR
   * type alone; this is the discriminator. */
  function isTimerHandleTyped(L: Lowerer, node: ts.Expression, name: "Timeout" | "Immediate"): boolean {
    const t = L.typeOf(node);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym?.name !== name) return false;
    return L.checker.declarationsOf(sym).some(
      (d) => ts.isInterfaceDeclaration(d) && L.isStdlibFile(d.getSourceFile()),
    );
  }
  export function isTimeoutTyped(L: Lowerer, node: ts.Expression): boolean {
    return isTimerHandleTyped(L, node, "Timeout");
  }

/** `t.unref()` / `t.ref()` / `t.hasRef()` on a Timeout handle — loop-
   * liveness bookkeeping over the numeric timer id (the handle is f64).
   * unref/ref return the handle for chaining (Node); hasRef returns a
   * bool. `refresh` and the rest of @types/node's Timeout surface fence.
   * Null when the receiver isn't a Timeout handle. */
  export function lowerTimeoutMethodCall(L: Lowerer, call: ts.CallExpression,
    access: ts.PropertyAccessExpression,): IrExpr | null {
    // `t.unref?.()` (the defensive optional CALL — mdns's timer.unref?.())
    // is the plain call: the method always exists on a Timeout handle. A
    // `t?.unref()` receiver guard is real narrowing and stays with the
    // chain machinery.
    if (L.chainBlocked(access)) return null;
    const isTimeout = isTimeoutTyped(L, access.expression);
    const isImmediate = !isTimeout && isTimerHandleTyped(L, access.expression, "Immediate");
    if (!isTimeout && !isImmediate) return null;
    if (!L.isStdlibMember(access)) return null;
    const name = access.name.text;
    const loc = locOf(call);
    if ((name === "unref" || name === "ref") && call.arguments.length === 0) {
      const handle = L.lowerExprExpecting(access.expression, F64);
      const fn = isImmediate
        ? name === "unref" ? "timers.immediateUnref" : "timers.immediateRef"
        : name === "unref" ? "timers.unref" : "timers.ref";
      // Returns the handle for chaining (`setTimeout(...).unref()` — Node
      // returns the Timeout/Immediate); the libCall yields the f64 back.
      return { kind: "libCall", fn, args: [handle], type: F64, loc };
    }
    if (name === "hasRef" && call.arguments.length === 0) {
      const handle = L.lowerExprExpecting(access.expression, F64);
      const fn = isImmediate ? "timers.immediateHasRef" : "timers.hasRef";
      return { kind: "libCall", fn, args: [handle], type: BOOL, loc };
    }
    if (name === "refresh" && call.arguments.length === 0 && !isImmediate) {
      // Re-arms to now + the original delay; yields the handle back for
      // chaining, like unref/ref.
      const handle = L.lowerExprExpecting(access.expression, F64);
      return { kind: "libCall", fn: "timers.refresh", args: [handle], type: F64, loc };
    }
    L.noLowering(
      `${isImmediate ? "Immediate" : "Timeout"}.${name}`,
      call,
      isImmediate
        ? "unref(), ref(), and hasRef() are the supported Immediate methods"
        : "unref(), ref(), hasRef(), and refresh() are the supported Timeout methods",
      L.checker.getSymbolAtLocation(access.name),
    );
  }

/** `process.getuid?.()` — the optional call of an optional process
   * method, and the `?.` is load-bearing on exactly one target. Node puts
   * getuid/getgid on `process` under POSIX and leaves them OFF under
   * Windows, so the guarded call answers a number there and `undefined`
   * here; the checker's type is `number | undefined` for that reason and
   * not as a formality. A program compiles for ONE platform
   * (Lowerer.targetPlatform), so which arm this is a compile-time
   * constant of the build, not a runtime probe — and the union is what
   * `?? -1` and `?.toString()` are written against.
   *
   * This used to lower as the plain number on every target, which under a
   * windows triple made `process.getuid?.() ?? -1` answer 0 on a machine
   * that has no uids. The runtime now raises the property-access
   * TypeError those calls really produce (MAY_THROW_LIB_FNS), so the wrong
   * value became a loud throw — but the throw is wrong too: Node does not
   * throw here, the `?.` is precisely the guard that stops it. Only the
   * undefined arm is Node's answer.
   *
   * Intercepted BEFORE the optional-chain machinery: `process.getuid` has
   * no value lowering for the chain to guard. Null when this isn't that
   * shape. */
  export function lowerProcessOptionalMethodCall(L: Lowerer, expr: ts.CallExpression): IrExpr | null {
    if (!expr.questionDotToken) return null;
    if (!ts.isPropertyAccessExpression(expr.expression)) return null;
    const member = L.stdlibGlobalMember(expr.expression, "process");
    if (member !== "getuid" && member !== "getgid") return null;
    if (expr.arguments.length !== 0) {
      L.noLowering(`process.${member} with ${expr.arguments.length} arguments`, expr);
    }
    const loc = locOf(expr);
    if (L.targetPlatform === "win32") {
      // The member is absent on the target: the optional call short-
      // circuits and the whole expression IS undefined. Wrapped into the
      // expression's own `number | undefined` union so the consumer sees
      // the type it was written against.
      const t = L.mapTypeOf(L.typeOf(expr));
      const u = t ? L.wrappedUndefined(t, loc) : null;
      if (u) return u;
      // The union collapsed (a cast, or a contextual type that erased the
      // undefined arm) — there is no honest value left to hand back, so
      // fence rather than answer with a number this target cannot produce.
      L.noLowering(
        `process.${member}?.() narrowed to '${L.checker.typeToString(L.typeOf(expr))}'`,
        expr,
        `a windows target has no ${member}, so the guarded call is undefined — keep the ` +
          `'number | undefined' type the optional call really has (don't cast it away)`,
      );
    }
    return { kind: "libCall", fn: member === "getuid" ? "process.getuid" : "process.getgid", args: [], type: F64, loc };
  }

/** The interned `%env.snapshot` helper behind `process.env` as a VALUE: a
   * fresh `{ [k: string]: string | undefined }` record built over environ —
   * envPairs hands the [k0, v0, k1, v1, ...] strings in environ order and
   * the helper keyed-writes each pair into the record's overflow map (JS
   * own-key order follows insertion, exactly Node's Object.keys order over
   * process.env). The target shape must be a pure index-signature record
   * whose value slot is the `string | undefined` union (what ProcessEnv
   * maps to); anything else answers null and the caller keeps its fence. */
  export function envSnapshotHelper(L: Lowerer, shapeId: string, loc: SrcLoc): string | null {
    const shape = L.shapes.get(shapeId);
    if (!shape || shape.tuple || shape.fields.length > 0 || !shape.indexValue) return null;
    const iv = shape.indexValue;
    if (!typeEquals(iv, L.envValueType())) return null;
    if (iv.kind !== "union") return null;
    const strTag = L.armTag(iv.unionId, STRING);
    if (strTag < 0) return null;
    const key = `env.snapshot:${shapeId}`;
    const existing = L.widthHelpers.get(key);
    if (existing) return existing;
    const name = `%env.snapshot.${L.widthHelpers.size}`;
    L.widthHelpers.set(key, name);
    const recT: IrType = { kind: "record", shapeId };
    const pairsT = arrayOf(STRING);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    const pairAt = (offset: number): IrExpr => ({
      kind: "arrayGet",
      arr: ref("ps.0", pairsT),
      index:
        offset === 0
          ? ref("i.0", F64)
          : { kind: "bin", op: "+", left: ref("i.0", F64), right: num(offset), type: F64, loc },
      type: STRING,
      loc,
    });
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "ps.0",
        init: { kind: "libCall", fn: "process.envPairs", args: [], type: pairsT, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: "out.0",
        init: { kind: "recordLit", fields: [], type: recT, loc },
        loc,
      },
      {
        kind: "for",
        init: { kind: "varDecl", localId: "i.0", init: num(0), loc },
        cond: {
          kind: "bin",
          op: "<",
          left: ref("i.0", F64),
          right: { kind: "arrIntrinsic", method: "length", receiver: ref("ps.0", pairsT), args: [], type: F64, loc },
          type: BOOL,
          loc,
        },
        update: {
          kind: "assign",
          localId: "i.0",
          value: { kind: "bin", op: "+", left: ref("i.0", F64), right: num(2), type: F64, loc },
          loc,
        },
        body: [
          {
            kind: "recordKeySet",
            obj: ref("out.0", recT),
            shapeId,
            key: pairAt(0),
            value: { kind: "unionWrap", unionId: iv.unionId, tag: strTag, value: pairAt(1), type: iv, loc },
            loc,
          },
        ],
        loc,
      },
      { kind: "return", value: ref("out.0", recT), loc },
    ];
    L.liftedFns.push({
      name,
      params: [],
      returnType: recT,
      locals: [
        { id: "ps.0", name: "ps", type: pairsT, mutable: false },
        { id: "out.0", name: "out", type: recT, mutable: false },
        { id: "i.0", name: "i", type: F64, mutable: true },
      ],
      body,
      loc,
    });
    return name;
  }

export function isConsoleLog(L: Lowerer, call: ts.CallExpression): boolean {
    return consoleCallMember(L, call) === "log";
  }

/** The console member of a `console.<member>(...)` call, for the lowered
   * set: "log"/"info"/"debug" (stdout — Node's info and debug ARE log
   * under other names), and "error"/"warn" (both stderr — Node's warn IS
   * error under another name; the output is identical). Provenance-checked
   * like every stdlib global. Null for anything else (console.table, a
   * user's own console binding, ...). */
  export function consoleCallMember(
    L: Lowerer,
    call: ts.CallExpression,
  ): "log" | "info" | "debug" | "error" | "warn" | "trace" | null {
    if (!ts.isPropertyAccessExpression(call.expression)) return null;
    const access = call.expression;
    if (L.chainBlocked(access, call)) return null;
    const name = access.name.text;
    if (name !== "log" && name !== "info" && name !== "debug" && name !== "error" && name !== "warn" && name !== "trace") return null;
    return L.isStdlibGlobal(access.expression, "console") ? name : null;
  }

  /** `Promise.all([a(), b(), c()])` over promises with DIFFERENT payloads:
   * the checker's tuple overload types the literal as a TUPLE of promises
   * and the result as a tuple of their payloads.
   *
   * Awaiting the entries in sequence would build the same tuple and get
   * the REJECTION wrong -- Promise.all rejects with whichever entry
   * rejected first in TIME, a sequence with whichever rejects first in
   * POSITION. So the existing combinator runs unchanged over a UNIFORM
   * array: every payload widens into one union U (the flattened arms of
   * all of them), and each position narrows back out of it afterwards.
   *
   * The narrow is a re-tag with the arms U has and the position does not
   * marked trappable -- the trust-the-checker stance every narrowing
   * takes, and tsc proved position i's type when it picked the overload.
   *
   * Only the literal-at-the-call-site form: the entries are read off the
   * lowered literal, so nothing is evaluated twice. A tuple VALUE from
   * elsewhere keeps the fence. */
  function heterogeneousAll(
    L: Lowerer,
    call: ts.CallExpression,
    parts: readonly IrExpr[],
    loc: SrcLoc,
  ): IrExpr | null {
    const no = (why: string): null => {
      if (process.env["SCRIPTC_PALL_TRACE"]) process.stderr.write(`PALL declina: ${why}
`);
      return null;
    };
    if (parts.length === 0) return no("no entries");
    // An entry that is a promise OR NOT. `Promise.all` takes an iterable of
    // AWAITABLES, and a plain value is resolved as itself — which is why
    // zapo writes `Promise.all([meUserJid ? this.resolveUserIcdc(me) : null,
    // …])` and `Promise.all([thumbTask, probeTask])` over `Promise<T> | null`
    // consts. The checker awaits each position (`Awaited<Promise<T> | null>`
    // is `T | null`), so the entry contributes ITS OWN null arm to the
    // position's payload alongside the promise's.
    //
    // ONE promise arm and ONE arm that is NOT a promise is the admitted
    // shape: the adapter has to know at runtime which side it holds, and a
    // SECOND PROMISE arm would make the payload a guess (widthLiftPlan's
    // stance, and the same one the promise-into-union coercion above
    // takes). That is the whole reason the rule exists, and it says
    // nothing about WHAT the other arm is — that arm is only ever returned,
    // never awaited, so a record settles its position exactly the way a
    // null does.
    //
    // It was written as "one promise arm and one UNIT arm" because the
    // shapes that asked for it were `Promise<T> | null` consts. The
    // already-resolved spelling is just as ordinary — `Promise.all([
    // options.localIdentity ?? requireLocalIdentity(store),
    // generateSerializedKeyPair()])`, the two session openers in zapo's
    // SignalProtocol — and it is what TypeScript writes wherever a caller
    // MAY pass a value the callee would otherwise fetch.
    //
    // A dyn/jsval other arm stays out: `Promise.all` ADOPTS a thenable
    // entry rather than passing it through, and only a static type can
    // rule that out. For a static arm the checker rules it out for us —
    // `Awaited<V>` unwraps a thenable V, so a thenable arm makes the
    // payload computed here disagree with the checker's own tuple field
    // and the result-shape check below declines.
    const maybeArms = (t: IrType): { p: IrType & { kind: "promise" }; other: IrType } | null => {
      if (t.kind !== "union") return null;
      const def = L.unions.get(t.unionId);
      if (!def || def.arms.length !== 2) return null;
      const p = def.arms.find((a) => a.kind === "promise");
      const other = def.arms.find((a) => a.kind !== "promise");
      if (!p || p.kind !== "promise" || !other) return null;
      if (other.kind === "dyn" || other.kind === "jsval" || other.kind === "void") return null;
      return { p, other };
    };
    const maybes = parts.map((e) => (e.type.kind === "promise" ? null : maybeArms(e.type)));
    if (parts.some((e, i) => e.type.kind !== "promise" && maybes[i] === null)) {
      return no("an entry is neither a promise nor a two-arm union with exactly one promise arm");
    }

    const inners = parts.map((e, i) =>
      e.type.kind === "promise" ? e.type.inner : maybes[i]!.p.inner,
    );
    if (inners.some((t) => t.kind === "jsval" || t.kind === "dyn")) return no("a payload lives in the island");
    if (inners.some((t, i) => t.kind === "void" && maybes[i] !== null)) {
      return no("a promise-or-value entry carries a void payload");
    }
    // A `Promise<void>` ENTRY is the ordinary shape here, not a corner:
    // `const [padded] = await Promise.all([pad(x), ensureSession(a)])` and
    // `const [, session] = await Promise.all([markStale(r), getSession(a)])`
    // are the two spellings zapo writes, and BOTH pair a value-carrying
    // entry with a void one. Its fulfillment IS `undefined` in JS, and the
    // checker agrees: it types the result tuple's position `void`, which
    // the type mapping already spells as the unit-only union in a tuple
    // FIELD (types.ts mapTupleType). So the position's payload here is
    // that same union — not `void` — and the result-shape check below
    // compares like with like.
    //
    // `void` is a statement kind, not a value kind, so a void entry cannot
    // reach the shared union through the ordinary payload adapter (there
    // is no value to coerce). It rides a purpose-built async helper
    // instead: `async (p) => { await p; return undefined; }` — the await
    // keeps the sequencing and the rejection, and the fulfillment is the
    // `undefined` Node produces.
    const voidEntry = inners.map((t) => t.kind === "void");
    const payloads: IrType[] = inners.map((t, i): IrType => {
      if (t.kind === "void") return unitOnlyUnion(L.unions);
      const m = maybes[i];
      if (!m) return t;
      // `Awaited<Promise<P> | V>` is `P | V` — the entry's own non-promise
      // arm joins the promise's payload arms. Where the two coincide (the
      // `options.localIdentity ?? requireLocalIdentity(store)` shape, whose
      // caller-supplied value and loader result are the same type) the
      // merge collapses to ONE type and the position is not a union at
      // all — which the single-type extract below already serves.
      const inner = m.p.inner;
      const armList = inner.kind === "union" ? (L.unions.get(inner.unionId)?.arms ?? [inner]) : [inner];
      const seenArm = new Set<string>();
      const merged = [...armList, m.other].filter((a) => {
        const k = typeKey(a);
        if (seenArm.has(k)) return false;
        seenArm.add(k);
        return true;
      });
      // Sorted by typeKey, the type mapper's own arm order — this payload
      // is compared against the checker's tuple FIELD below, and a union
      // is interned by its arm sequence, so an unsorted merge would build
      // a different union id for the same type and decline every time.
      merged.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
      return merged.length === 1 ? merged[0]! : { kind: "union", unionId: L.unions.intern(merged) };
    });
    // A uniform tuple whose entries are ALL plain, non-void promises is the
    // ordinary array path's business (and the uniform-literal fast path
    // above already took it). Uniform payloads reached through an ADAPTER
    // are not — `Promise.all([a ? f() : null, b ? g() : null])` types as a
    // mutable tuple, so the positional record below is its representation.
    const plainEntries = parts.every((e, i) => e.type.kind === "promise" && !voidEntry[i]);
    if (plainEntries && payloads.every((t) => typeEquals(t, payloads[0]!))) {
      return no("the payloads are uniform (the array path owns it)");
    }
    // All-void is the array path's too (`Promise<void>` result, no tuple).
    if (voidEntry.every((v) => v)) return no("every entry is void (the array path owns it)");

    const arms: IrType[] = [];
    for (const t of payloads) {
      if (t.kind === "union") {
        const def = L.unions.get(t.unionId);
        if (!def) return no("a payload union is not registered");
        arms.push(...def.arms);
      } else {
        arms.push(t);
      }
    }
    // The payloads OVERLAP in practice — three of four carrying `null`
    // is the ordinary shape — and identical arms are an invalid union.
    const seen = new Set<string>();
    const uniqueArms = arms.filter((a) => {
      const k = typeKey(a);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (uniqueArms.length < 2) return no("the flattened arms collapse to fewer than two");
    const uT: IrType = { kind: "union", unionId: L.unions.intern(uniqueArms) };

    const resultT = L.mapTypeOf(L.typeOf(call));
    if (resultT?.kind !== "promise" || resultT.inner.kind !== "record") return no("the call does not type as a promise of a record");
    const outShape = L.shapes.get(resultT.inner.shapeId);
    if (!outShape?.tuple || outShape.fields.length !== payloads.length) return no("the result tuple does not match the entry count");
    for (let i = 0; i < payloads.length; i++) {
      if (!typeEquals(outShape.fields.find((f) => f.name === String(i))?.type ?? VOID, payloads[i]!)) return no("a result position does not match its payload");
    }

    // Each entry widens into promise<U>: a value-carrying one through the
    // ordinary payload adapter, a void one through the await-then-undefined
    // helper. If any declines, so does the whole form.
    const wrapT: IrType = { kind: "promise", inner: uT };
    const wrapped: IrExpr[] = [];
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]!;
      if (voidEntry[i]) {
        const adapter = voidEntryAdapter(L, uT, loc);
        if (adapter === null) return no("undefined does not fit the shared union");
        wrapped.push({ kind: "call", callee: adapter, args: [e], type: wrapT, loc });
        continue;
      }
      const m = maybes[i];
      if (m) {
        const adapter = maybeEntryAdapter(L, e.type as IrType & { kind: "union" }, m.p, m.other, uT, loc);
        if (adapter === null) return no("a promise-or-value entry does not widen into the shared union");
        wrapped.push({ kind: "call", callee: adapter, args: [e], type: wrapT, loc });
        continue;
      }
      const w = L.coerceToExpected(e, wrapT);
      if (!typeEquals(w.type, wrapT)) return no("an entry does not widen into the shared union");
      wrapped.push(w);
    }

    // Per position: U back down to the payload. A union payload re-tags
    // with the surplus arms trappable; a single-type payload extracts its
    // arm directly.
    const extract: ((rs: IrExpr, i: number) => IrExpr | null)[] = payloads.map((t) => {
      if (t.kind === "union") {
        const def = L.unions.get(t.unionId);
        const uDef = L.unions.get(uT.unionId);
        if (!def || !uDef) return () => null;
        const trappable = new Set<number>();
        uDef.arms.forEach((a, i) => {
          if (L.armTag(t.unionId, a) < 0) trappable.add(i);
        });
        const helper = L.unionRetagHelper(uT.unionId, t.unionId, loc, trappable.size > 0 ? trappable : undefined);
        if (!helper) return () => null;
        return (rs, i) => ({
          kind: "call",
          callee: helper,
          args: [{ kind: "arrayGet", arr: rs, index: { kind: "numLit", value: i, type: F64, loc }, type: uT, loc }],
          type: t,
          loc,
        });
      }
      const tag = L.armTag(uT.unionId, t);
      if (tag < 0) return () => null;
      return (rs, i) => ({
        kind: "unionNarrow",
        unionId: uT.unionId,
        tag,
        value: { kind: "arrayGet", arr: rs, index: { kind: "numLit", value: i, type: F64, loc }, type: uT, loc },
        type: t,
        loc,
      });
    });

    const listT = arrayOf(wrapT);
    const rowsT = arrayOf(uT);
    const outT: IrType = { kind: "record", shapeId: resultT.inner.shapeId };
    const key = `pall.hetero:${typeKey(listT)}:${resultT.inner.shapeId}`;
    let name = L.retagHelpers.get(key);
    if (name === undefined) {
      name = `%promise.all.tuple.${L.retagHelpers.size}`;
      L.retagHelpers.set(key, name);
      const funcType: IrType & { kind: "func" } = {
        kind: "func",
        params: [listT],
        ret: { kind: "promise", inner: outT },
      };
      const fnCtx = newFnCtx(true, null, funcType, outT);
      fnCtx.isAsync = true;
      L.fnStack.push(fnCtx);
      try {
        const psLocal = L.declareHiddenLocal("ps", listT);
        const rsLocal = L.declareHiddenLocal("rs", rowsT);
        const psRef: IrExpr = { kind: "varRef", localId: psLocal.id, type: listT, loc };
        const rsRef: IrExpr = { kind: "varRef", localId: rsLocal.id, type: rowsT, loc };
        const fields: { name: string; value: IrExpr }[] = [];
        for (let i = 0; i < payloads.length; i++) {
          const v = extract[i]!(rsRef, i);
          if (v === null) {
            L.fnStack.pop();
            L.retagHelpers.delete(key);
            return no("a position cannot narrow back out of the shared union");
          }
          fields.push({ name: String(i), value: v });
        }
        const body: IrStmt[] = [
          {
            kind: "varDecl",
            localId: rsLocal.id,
            init: {
              kind: "awaitExpr",
              value: { kind: "intrinsic", name: "promise.all", args: [psRef], type: { kind: "promise", inner: rowsT }, loc },
              type: rowsT,
              loc,
            },
            loc,
          },
          { kind: "return", value: { kind: "recordLit", fields, type: outT, loc }, loc },
        ];
        const ctx = L.fnStack[L.fnStack.length - 1]!;
        L.liftedFns.push({
          name,
          params: [{ localId: psLocal.id, name: psLocal.name, type: listT }],
          returnType: outT,
          locals: ctx.locals,
          body,
          async: true,
          loc,
        });
      } finally {
        L.fnStack.pop();
      }
    }
    return {
      kind: "call",
      callee: name,
      args: [{ kind: "arrayLit", elems: wrapped, type: listT, loc }],
      type: { kind: "promise", inner: outT },
      loc,
    };
  }

  /** A `Promise<P> | V` entry of a heterogeneous `Promise.all` widened
   * into the combinator's shared union: `async (v) => v is the promise arm
   * ? await it : v itself`.
   *
   * `Promise.all` resolves a non-promise entry AS ITSELF, so the two arms
   * genuinely settle differently and the branch is the semantics, not an
   * optimization. The `await` sits inside the promise branch only: taking
   * it on the other arm would be harmless for the value but would cost the
   * position a microtask turn it does not take in Node, and that arm is
   * the one that fulfills IMMEDIATELY.
   *
   * `V` is a UNIT arm — the `Promise<T> | null` const — or any other
   * static arm: `options.localIdentity ?? requireLocalIdentity(store)` is
   * a record beside a promise of the same record. A unit keeps its
   * literal (there is nothing to read out of the union box); anything else
   * narrows out of the entry's own union, which is sound for the reason
   * every narrow here is: the tag was just tested.
   *
   * Rejection rides through the awaited arm untouched, so the combinator
   * still sees the first rejection in TIME. Interned per (entry type,
   * shared union) pair. */
  function maybeEntryAdapter(
    L: Lowerer,
    srcT: IrType & { kind: "union" },
    promiseArm: IrType & { kind: "promise" },
    otherArm: IrType,
    uT: IrType,
    loc: SrcLoc,
  ): string | null {
    const key = `pall.maybeentry:${typeKey(srcT)}:${typeKey(uT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing !== undefined) return existing;
    const pTag = L.armTag(srcT.unionId, promiseArm);
    if (pTag < 0) return null;
    const name = `%promise.all.maybe.${L.retagHelpers.size}`;
    // Claimed before the body is built, so a coercion that interns its own
    // helper cannot be handed this name; released again if the body
    // declines (the tuple helper's convention).
    L.retagHelpers.set(key, name);
    let built = false;
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: [srcT],
      ret: { kind: "promise", inner: uT },
    };
    const fnCtx = newFnCtx(true, null, funcType, uT);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const vLocal = L.declareHiddenLocal("v", srcT);
      const vRef: IrExpr = { kind: "varRef", localId: vLocal.id, type: srcT, loc };
      const fromPromise = L.coerceToExpected(
        {
          kind: "awaitExpr",
          value: { kind: "unionNarrow", unionId: srcT.unionId, tag: pTag, value: vRef, type: promiseArm, loc },
          type: promiseArm.inner,
          loc,
        },
        uT,
      );
      if (!typeEquals(fromPromise.type, uT)) return null;
      const otherTag = L.armTag(srcT.unionId, otherArm);
      if (otherTag < 0) return null;
      const fromOther = L.coerceToExpected(
        isUnitType(otherArm)
          ? { kind: "unitLit", unit: otherArm.kind === "nullT" ? "null" : "undefined", type: otherArm, loc }
          : { kind: "unionNarrow", unionId: srcT.unionId, tag: otherTag, value: vRef, type: otherArm, loc },
        uT,
      );
      if (!typeEquals(fromOther.type, uT)) return null;
      const body: IrStmt[] = [
        {
          kind: "if",
          cond: { kind: "unionIsTag", unionId: srcT.unionId, tag: pTag, negated: false, value: vRef, type: BOOL, loc },
          then: [{ kind: "return", value: fromPromise, loc }],
          else_: null,
          loc,
        },
        { kind: "return", value: fromOther, loc },
      ];
      const ctx = L.fnStack[L.fnStack.length - 1]!;
      L.liftedFns.push({
        name,
        params: [{ localId: vLocal.id, name: vLocal.name, type: srcT }],
        returnType: uT,
        locals: ctx.locals,
        body,
        async: true,
        loc,
      });
      built = true;
      return name;
    } finally {
      L.fnStack.pop();
      if (!built) L.retagHelpers.delete(key);
    }
  }

  /** A `Promise<void>` entry of a heterogeneous `Promise.all` widened into
   * the combinator's shared union: `async (p) => { await p; return
   * undefined; }`.
   *
   * The await is the whole point and cannot be dropped. Returning
   * `undefined` without it would settle the position before the entry had
   * run — Promise.all waits for every entry, and a void entry's WORK (the
   * session it ensures, the sender key it marks stale) is the only reason
   * it is in the array. Awaiting also carries the rejection: a rejected
   * void entry rethrows inside the helper and rejects its adapted promise,
   * so the combinator sees the rejection in the same TIME order Node does.
   *
   * Interned per shared union, like every other helper here. Null when
   * `undefined` is not an arm of that union — impossible for a union built
   * from a void entry's own unit-only payload, but the caller fences
   * rather than assume it. */
  function voidEntryAdapter(L: Lowerer, uT: IrType, loc: SrcLoc): string | null {
    const fromT: IrType = { kind: "promise", inner: VOID };
    const key = `pall.voidentry:${typeKey(uT)}`;
    const existing = L.retagHelpers.get(key);
    if (existing !== undefined) return existing;
    const name = `%promise.all.void.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);
    let built = false;
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: [fromT],
      ret: { kind: "promise", inner: uT },
    };
    const fnCtx = newFnCtx(true, null, funcType, uT);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const pLocal = L.declareHiddenLocal("p", fromT);
      const undef = L.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        uT,
      );
      if (!typeEquals(undef.type, uT)) return null;
      const body: IrStmt[] = [
        {
          kind: "exprStmt",
          expr: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: pLocal.id, type: fromT, loc },
            type: VOID,
            loc,
          },
          loc,
        },
        { kind: "return", value: undef, loc },
      ];
      const ctx = L.fnStack[L.fnStack.length - 1]!;
      L.liftedFns.push({
        name,
        params: [{ localId: pLocal.id, name: pLocal.name, type: fromT }],
        returnType: uT,
        locals: ctx.locals,
        body,
        async: true,
        loc,
      });
      built = true;
      return name;
    } finally {
      L.fnStack.pop();
      if (!built) L.retagHelpers.delete(key);
    }
  }

/** A timer's delay argument. A literal `undefined` (the identifier, or
 * `void <numeric literal>`) is Node's 1 ms: Node's Timeout constructor runs
 * `after *= 1`, the NaN fails the range check and the delay becomes 1 with no
 * warning, the same as an omitted delay. Every other expression lowers as
 * before (the delay's own type check decides it). */
export function timerDelayArg(L: Lowerer, arg: ts.Expression, loc: SrcLoc): IrExpr {
  let a: ts.Expression = arg;
  while (ts.isParenthesizedExpression(a)) a = a.expression;
  // The global `undefined` has no declaration (a user binding of that name
  // would have one).
  const undefinedSym = ts.isIdentifier(a) ? L.checker.getSymbolAtLocation(a) : undefined;
  const literalUndefined =
    (ts.isIdentifier(a) && a.text === "undefined" &&
      (undefinedSym === undefined || L.checker.declarationsOf(undefinedSym).length === 0)) ||
    (ts.isVoidExpression(a) && ts.isNumericLiteral(a.expression));
  if (literalUndefined) return { kind: "numLit", value: 1, type: F64, loc };
  return L.lowerExprExpecting(arg, F64);
}

/** The options object of timers/promises setTimeout / setInterval / scheduler.wait:
 * a literal whose members are `signal` (an AbortSignal) and `ref` (a boolean),
 * `signal` before `ref`. Node defaults ref to true. */
export function lowerTpOptions(
  L: Lowerer,
  optionsArg: ts.Expression | undefined,
  loc: SrcLoc,
): { signal: IrExpr | null; refed: IrExpr } {
  let signal: IrExpr | null = null;
  let refed: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
  if (optionsArg) {
    if (!ts.isObjectLiteralExpression(optionsArg)) {
      L.noLowering(
        "timers/promises setTimeout options that are not an object literal",
        optionsArg,
        "pass the options inline: { signal } and/or { ref }",
      );
    }
    let sawRef = false;
    for (const prop of optionsArg.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) {
        L.noLowering(
          "a timers/promises setTimeout option that is not a plain property",
          prop,
          "only { signal } and { ref } are supported",
        );
      }
      const name = prop.name.text;
      if (name === "signal" && !sawRef && signal === null) {
        const s = L.lowerExpr(prop.initializer);
        if (s.type.kind !== "abortSignal") {
          L.noLowering(
            `timers/promises setTimeout option 'signal' of type '${L.fmt(s.type)}'`,
            prop.initializer,
            "the signal must be an AbortSignal",
          );
        }
        signal = s;
      } else if (name === "ref" && !sawRef) {
        sawRef = true;
        const r = L.lowerExpr(prop.initializer);
        if (r.type.kind !== "bool") {
          L.noLowering(
            `timers/promises setTimeout option 'ref' of type '${L.fmt(r.type)}'`,
            prop.initializer,
            "ref must be a boolean",
          );
        }
        refed = r;
      } else {
        L.noLowering(
          `timers/promises setTimeout option '${name}' (or out of order)`,
          prop,
          "the supported options are signal, then ref, each once",
        );
      }
    }
  }
  return { signal, refed };
}

/** scheduler.wait(delay, options?) and scheduler.yield() from node:timers/promises
 * (Node 24: `scheduler` is not a global, only a member of the module). wait is
 * the setTimeout promise with the same options; yield is the setImmediate
 * promise. Null for every other call, so the caller's chain keeps trying. The
 * receiver is `scheduler` (a named import) or `<timers/promises ns>.scheduler`. */
export function lowerTimersSchedulerCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression): IrExpr | null {
  if (!ts.isIdentifier(access.name)) return null;
  const member = access.name.text;
  if (member !== "wait" && member !== "yield") return null;
  const recv = access.expression;
  let isScheduler = false;
  if (ts.isIdentifier(recv)) {
    const bi = L.builtinImportOf(recv);
    isScheduler = bi?.module === "timers/promises" && bi.member === "scheduler";
  } else if (ts.isPropertyAccessExpression(recv) && ts.isIdentifier(recv.name) && recv.name.text === "scheduler") {
    isScheduler = L.builtinNamespaceModuleOf(recv.expression) === "timers/promises";
  }
  if (!isScheduler) return null;
  const loc = locOf(call);
  if (call.arguments.some((a) => ts.isSpreadElement(a))) {
    L.noLowering("scheduler call with a spread argument", call, "scheduler.wait(delay?, options?) and scheduler.yield() are the shapes");
  }
  if (member === "yield") {
    if (call.arguments.length > 0) {
      L.noLowering("scheduler.yield with arguments", call.arguments[0]!, "scheduler.yield() takes no arguments");
    }
    return { kind: "libCall", fn: "tp.setImmediate", args: [], type: { kind: "promise", inner: VOID }, loc };
  }
  if (call.arguments.length > 2) {
    L.noLowering("scheduler.wait with more than two arguments", call.arguments[2]!, "scheduler.wait(delay?, options?) is the shape");
  }
  const [delayArg, optionsArg] = call.arguments;
  if (!optionsArg) {
    const ms: IrExpr = delayArg ? timerDelayArg(L, delayArg, loc) : { kind: "numLit", value: 1, type: F64, loc };
    return { kind: "libCall", fn: "tp.setTimeout", args: [ms], type: { kind: "promise", inner: VOID }, loc };
  }
  return lowerTpSetTimeoutParts(L, call, delayArg, undefined, optionsArg, loc);
}

/** node:timers/promises setTimeout(delay, value, options) — the value and
 * options form. The promise carries the value's own IR type, so an `await`
 * types as TypeScript's Promise<T> does. Arguments evaluate in Node's order:
 * delay, value, then the options object's members. The options object must
 * be a literal whose members are `signal` (an AbortSignal) and `ref` (a
 * boolean), with `signal` written before `ref` when both appear, so the
 * lowered argument order is the source order. Node defaults ref to true.
 * The runtime entry (scr_tp_set_timeout_v, scr_abort.c) settles the promise
 * with the value, rejects with an AbortError whose cause is the signal's
 * reason, and removes the timer on abort. */
function lowerTimersPromisesSetTimeoutValue(L: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  if (expr.arguments.length > 3 || expr.arguments.some((a) => ts.isSpreadElement(a))) {
    L.noLowering(
      "timers/promises setTimeout with more than three arguments or a spread",
      expr,
      "setTimeout(delay?, value?, options?) is the shape",
    );
  }
  const [delayArg, valueArg, optionsArg] = expr.arguments;
  return lowerTpSetTimeoutParts(L, expr, delayArg, valueArg, optionsArg, loc);
}

/** The delay/value/options body shared by timers/promises setTimeout and
 * scheduler.wait(delay, options) (Node: scheduler.wait is
 * setTimeout(delay, undefined, options)). An absent value is undefined. */
function lowerTpSetTimeoutParts(
  L: Lowerer,
  errNode: ts.Node,
  delayArg: ts.Expression | undefined,
  valueArg: ts.Expression | undefined,
  optionsArg: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr {
  const ms: IrExpr = delayArg
    ? timerDelayArg(L, delayArg, loc)
    : { kind: "numLit", value: 1, type: F64, loc };
  const value: IrExpr = valueArg
    ? L.lowerExpr(valueArg)
    : { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  // A literal `undefined` value resolves to void: the void forms carry no
  // value argument (a unit literal cannot ride as an IR argument). Any other
  // unit-typed value is refused rather than dropped.
  const voidValue = isUnitType(value.type);
  if (voidValue && value.kind !== "unitLit") {
    L.noLowering(
      "timers/promises setTimeout with a non-literal undefined-typed value",
      valueArg ?? errNode,
      "pass the value as a literal or omit it",
    );
  }
  const { signal, refed } = lowerTpOptions(L, optionsArg, loc);
  if (voidValue) {
    const args: IrExpr[] = signal ? [ms, signal, refed] : [ms, refed];
    return {
      kind: "libCall",
      fn: signal ? "tp.setTimeoutVoidS" : "tp.setTimeoutVoid",
      args,
      type: { kind: "promise", inner: VOID },
      loc,
    };
  }
  const args: IrExpr[] = signal ? [ms, value, signal, refed] : [ms, value, refed];
  return {
    kind: "libCall",
    fn: signal ? "tp.setTimeoutVS" : "tp.setTimeoutV",
    args,
    type: { kind: "promise", inner: value.type },
    loc,
  };
}
