/* THE program lifecycle: load → preflight — tsconfig adoption, the tsc
 * gate with its project-world second chance, the import/export form
 * fences, CommonJS require discipline, and the module evaluation order —
 * on the native TypeScript compiler (one spawned tsgo server behind
 * Ts7Host, through the ts7/ adapter) with scriptc's OWN resolver
 * (resolve.ts) standing in for ts.resolveModuleName /
 * ts.resolveTypeReferenceDirective, which typescript@7.0.2 no longer
 * ships.
 *
 * HISTORY. This began as a deliberately MECHANICAL PORT of the
 * typescript@5.9.3 checkPreflight (the adapter's design: swap the ts
 * import, keep every spelling), shipped alongside it for phases 2-3 with
 * the order-parity suite holding both lanes to identical diagnostics and
 * module order over the whole corpus. The phase-4 flip deleted the 5.9.3
 * pipeline; its recorded verdicts live on as the canary baselines
 * (test/ts7/baselines/order-parity.json), and the rationale prose the old
 * program.ts carried was folded in here where behavior demands it.
 *
 * Differences from the retired 5.9.3 lane, each deliberate and each
 * pinned by the canary baselines:
 *  - Module resolution is resolve.ts (answer-parity proven by its suite).
 *  - Diagnostics carry pos/end and flat text + messageChain; toPassthrough
 *    renders through the adapter's flattenDiagnosticMessageText, whose
 *    output shape matches 5.9.3's flattener byte for byte.
 *  - Finding 5 (tsgo models CommonJS strictly): TS2309 joins the JS-file
 *    relaxation here — 5.9.3 never fires it on JS CJS files, tsgo does on
 *    the table-then-member pattern. The EXPORT-IDENTITY fences do not live
 *    in tsc codes at all: cjsExportDiscardReason (lowering) names every
 *    genuinely discarded export, so relaxing the checker's stricter
 *    modeling loses nothing.
 *  - isNodeEsmFile: 5.9.3 under bundler sets impliedNodeFormat ONLY for
 *    .mjs/.cjs-family files (probed) and falls back to syntactic module
 *    detection for .js/.ts; 7's client SourceFile has no impliedNodeFormat,
 *    so this lane spells exactly that observed behavior: extensions first,
 *    then externalModuleIndicator.
 *  - Malformed tsconfig.json: tsgo's parseConfigFile swallows JSONC syntax
 *    errors (recovers to empty options) where 5.9.3 reported a passthrough
 *    diagnostic, so this lane validates the config's JSONC syntax itself
 *    (jsoncSyntaxError) and fails preflight like 5.9.3 does — with
 *    JSON.parse's wording rather than tsc's, the one message-text delta on
 *    that path (no snapshot pins it). */

import { checkedAnswer, MEMO_CHECK, memoBypassed } from "../ir/memo-check.js";
import { agentPortPaths, agentPortRoots, isAgentPortFile } from "./node-agent-port.js";
import { span } from "../phase-times.js";
import { builtinModules } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import * as ts from "./ts7/adapter.js";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import {
  strictNullChecksFloorDiag,
  tscPassthroughDiag,
  unsupportedDiag,
} from "../diagnostics/diagnostic.js";
import { moduleSpecifiersLite } from "./provenance.js";
import { provenanceDeclSiblings, provenancePackageOfFile, provenanceRequireRoots, provenanceSpecTwinsInProgram } from "./provenance-registry.js";
import { clearResolveCaches, isNodeModulesPath, noteTypedProjectTwin, nearestPackageTypeOf, nearestPkgJsonPath, projectDtsRuntimeSibling, resolveBareModule, resolveProjectImport, resolveRelativeModule, resolveTypeDirective, setProjectRealm } from "./resolve.js";
import { probeNodeImportRefusal, probeNodeRequireRefusal } from "./npm.js";
import { deadTopLevelStatements, type RequireThrowCtx } from "./require-throws.js";
import { isNpmStaticPackage, npmStaticActive, npmStaticFsShadow, npmStaticPackageOfPath, npmStaticPackages, npmStaticRewroteExports, reportNpmStaticOffender, setNpmStaticPackages } from "./npm-static.js";
import { bodyAcceptsOtherObjects } from "./jsdoc-param-plan.js";
import { isProvenanceSourceFile, isProvenanceSpecifier, provenanceActive as provenanceSourcesActive, provenancePaths, provenanceInstalledCounterpart } from "./provenance-registry.js";
import { trackedReadFile } from "./input-tracker.js";
import { provenanceAliasRewrite, readSourceForRewrite } from "./provenance-rewrite.js";
import { setServedSourceText } from "../source-text.js";
import { jsDesugar } from "./js-desugar.js";
import { applySeedPins, computeSeedPins, type SeedPin } from "./seed-pin.js";
import { programHasTsUntypedWeakNew, scanDefinePropertyShapes, setTsUntypedWeakAdmission, scanUndefArrayElems } from "./types.js";
import { applyRetypePins, computeRetypePins, shiftRetypePins, type RetypePin } from "./retype-pin.js";
import { computeOverridePins } from "./override-pin.js";
import { computeTypeImportPins } from "./type-import-pin.js";
import { computeEmptyCollectionPins } from "./empty-collection-pin.js";
import { cjsLexerVisibleNames } from "./cjs-lexer.js";
import { applyTwinEdits, clearTwinSpans, insideTwinSpan, type TwinEdit } from "./lowering/emitter-twin.js";
import { tsgoPath,
  ADOPTED_OPTIONS,
  ambientDtsPath,
  blobDtsPath,
  canonicalBuiltinModule,
  clearWorkspacePackages,
  fallbackDtsPath,
  isJsSourceFileName,
  isNodeTypesPath,
  isRelativeSpecifier,
  isSqliteTypesPath,
  sqliteDtsPath,
  isServedPackage,
  wrtcDtsPath,
  isWorkspacePackageName,
  JS_ANY_OPERATOR_CODES,
  JS_RELAXED_TSC_CODES,
  overridesDtsPath,
  registerWorkspacePackage,
  SUPPORTED_NODE_MODULES,
  unsupportedModuleFeatureOf,
  workspacePackageOfPath,
} from "./shared.js";

const BASE_OPTIONS: ts.Ts7CompilerOptions = {
  strict: true,
};

const FORCED_OPTIONS: ts.Ts7CompilerOptions = {
  target: ts.ScriptTarget.ESNext as number,
  module: ts.ModuleKind.ESNext as number,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  /* The CHECKER's resolution is tsgo's own, server-side, and bundler
   * resolution matches neither "node" nor "browser". scriptc compiles for
   * NODE, so the "node" condition is enabled here — the supported way to
   * add one without changing the resolution ALGORITHM (extension rules,
   * impliedNodeFormat and the rest stay bundler's).
   *
   * This is not a widening for its own sake: it makes the checker agree
   * with the two resolvers that already enable "node" —
   * npm.ts's resolveExports ({mode, "node", "default"}: what the island
   * loads and what an import edge is judged against) and
   * npm-static.ts's npmStaticTransformPkgJson (which HOISTS the node
   * target before the opted-in lookup, because the browser dist "is a
   * DIFFERENT artifact"). resolve.ts's EXPORT_CONDITIONS carries the
   * matching membership so scriptc's own resolver answers the same file.
   *
   * Without it, a package whose "." is `{ node: {…}, default: {…} }` —
   * file-type@19 is one, and it publishes no "./node" subpath to spell
   * instead — had its TYPES read off the default/browser entry while its
   * VALUES came from the node entry: `fileTypeFromFile` refused to exist
   * on a module the island then loaded it from. */
  customConditions: ["node"],
  lib: ["lib.es2025.d.ts"],
  types: [],
  allowImportingTsExtensions: true,
  allowJs: true,
  checkJs: true,
  resolveJsonModule: true,
  noEmit: true,
};

/** JSONC syntax validation for a tsconfig text: tsgo's parseConfigFile
 * RECOVERS silently over syntax errors (probed: a hard-broken file answers
 * empty options, no diagnostic), where 5.9.3's readConfigFile reported the
 * first parse error — a preflight-visible difference (broken config: fail
 * loudly, never adopt silently). tsconfig's grammar is JSON plus comments
 * and trailing commas, so stripping exactly those and handing the rest to
 * JSON.parse decides validity without either TypeScript's parser. The
 * MESSAGE is JSON.parse's, not 5.9.3's ("'}' expected.") — the one
 * remaining wording delta on this path, unpinned by any snapshot. */
function jsoncSyntaxError(text: string): string | null {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const from = i;
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      out += text.slice(from, i + 1);
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    out += ch;
  }
  // Trailing commas: `,` followed only by whitespace before } or ].
  out = out.replace(/,(\s*[}\]])/g, "$1");
  if (out.trim() === "") return null; // an empty config file is legal
  try {
    JSON.parse(out);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** The project's tsconfig adoption in the 7 world: tsgo's own config parser
 * (extends chains resolved server-side), the ADOPTED_OPTIONS subset taken,
 * the rest forced, the strictNullChecks floor enforced. */
function adoptProjectConfig7(
  host: ts.Ts7Host,
  entryPath: string,
): { configFile: string | null; options: ts.Ts7CompilerOptions; diags: ScrDiagnostic[] } {
  const configFile = ts.findConfigFile(dirname(entryPath), ts.sys.fileExists) ?? null;
  if (!configFile) {
    return { configFile, options: { ...BASE_OPTIONS, ...FORCED_OPTIONS }, diags: [] };
  }
  const diags: ScrDiagnostic[] = [];
  const syntaxError = jsoncSyntaxError(ts.sys.readFile(configFile) ?? "");
  if (syntaxError !== null) {
    diags.push(tscPassthroughDiag(syntaxError, { file: configFile, start: 0, end: 0 }));
    return { configFile, options: { ...BASE_OPTIONS, ...FORCED_OPTIONS }, diags };
  }
  const parsed = host.parseConfigFile(configFile);
  const adopted: Record<string, unknown> = {};
  for (const key of ADOPTED_OPTIONS) {
    const value = parsed.options[key];
    if (value !== undefined) adopted[key] = value;
  }
  const nullChecks = adopted["strictNullChecks"] ?? adopted["strict"] ?? false;
  if (nullChecks !== true) {
    diags.push(strictNullChecksFloorDiag(configFile));
    adopted["strictNullChecks"] = true;
  }
  return { configFile, options: { ...BASE_OPTIONS, ...adopted, ...FORCED_OPTIONS }, diags };
}

/** Does a script file (not a module: its top-level names are global) declare `Blob` or `File` itself? The shipped fallback for
 * the two would merge with or collide with that declaration. */
function declaresGlobalBlob(program: ts.Program): boolean {
  const ours = blobDtsPath();
  const named = (n: ts.Node | undefined): boolean => n !== undefined && ts.isIdentifier(n) && (n.text === "Blob" || n.text === "File");
  return program.getSourceFiles().some((sf) =>
    sf.fileName !== ours && !sf.isDeclarationFile && /\b(Blob|File)\b/.test(sf.text) && !ts.isExternalModule(sf) &&
    sf.statements.some((s) =>
      ts.isVariableStatement(s)
        ? s.declarationList.declarations.some((d) => named(d.name))
        : (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isClassDeclaration(s) ||
           ts.isEnumDeclaration(s) || ts.isFunctionDeclaration(s)) && named(s.name)));
}

/** The target project's @types/node, resolved with the OWN resolver's
 * type-directive lookup anchored at the ENTRY (typeRoots-free — exactly the
 * secondary lookup 5.9.3 ran with typeRoots emptied). */
function resolveNodeTypes7(entryPath: string): string | null {
  const file = resolveTypeDirective("node", entryPath);
  return file !== null && isNodeTypesPath(file) ? file : null;
}

/** True when the project resolves better-sqlite3's OWN types — either the
 * package or its DefinitelyTyped stubs. The shipped ambient module stands
 * down then, exactly as scriptc-node-fallback.d.ts does with @types/node
 * present: TypeScript resolves the import to the real package, and a
 * second `declare module "better-sqlite3"` beside it can only collide. */
function projectHasSqliteTypes(entryPath: string): boolean {
  const npm = resolveNpmImport7(entryPath, "better-sqlite3");
  return npm !== null && isSqliteTypesPath(npm.typesFile);
}

/** The pins a load decided on its plain program (see THE PIN HAND-OVER in loadProgram). */
export interface DecidedPins {
  readonly seed: ReadonlyMap<string, readonly SeedPin[]>;
  readonly retype: ReadonlyMap<string, readonly RetypePin[]>;
}

export interface LoadResult {
  /** The pins this load decided (or was handed), for a reload of the same program to be given back. */
  decidedPins?: DecidedPins;
  program: ts.Program;
  entry: ts.SourceFile;
  /** User source files in Node's evaluation order: depth-first postorder
   * of the import graph from the entry, each module once. The entry is
   * last. Empty until checkPreflight runs (and empty when preflight fails
   * structurally). */
  moduleOrder: ts.SourceFile[];
  /** Node's startup refusal, when the graph carries an import edge Node
   * rejects before ANY module evaluates — a RESOLUTION refusal (a bare
   * specifier nothing installed resolves, an exports/imports map that
   * refuses the subpath or names a missing file, an invalid "#"
   * specifier: fetch/resolve phase, ERR_MODULE_NOT_FOUND and friends) or
   * the module-LINK SyntaxError (a named import of a CommonJS export
   * Node's lexer cannot detect: instantiate phase). Either way Node
   * refuses the whole program before evaluation, so the lowering compiles
   * the program to exactly that startup crash (buildMain); resolution
   * refusals win over the link SyntaxError because Node's fetch phase
   * runs first. Null when the graph resolves and links clean. Set by
   * checkPreflight. */
  startupCrash?: StartupCrash | null;
  configDiags: ScrDiagnostic[];
  projectWorld: () => ts.Program;
}


/** The CONTEXT of a dynamic `import(expr)` whose specifier does not fold: the literal text the expression is certain to start with (`prefix`) and
 * end with (`suffix`), read off a template (`` `./locales/${x}.js` ``) or a `+` chain (`'./plugins/' + name`). Null when the expression has no
 * static part at all, or the prefix is not a relative/absolute path. */
export function contextImportPattern(arg: ts.Expression): { prefix: string; suffix: string } | null {
  let e: ts.Expression = arg;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  let parts: { lit: string | null }[] = [];
  const flatten = (x: ts.Expression): void => {
    let y = x;
    while (ts.isParenthesizedExpression(y)) y = y.expression;
    if (ts.isBinaryExpression(y) && y.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      flatten(y.left);
      flatten(y.right);
    } else if (ts.isStringLiteralLike(y)) parts.push({ lit: y.text });
    else if (ts.isTemplateExpression(y)) {
      parts.push({ lit: y.head.text });
      for (const s of y.templateSpans) {
        parts.push({ lit: null });
        parts.push({ lit: s.literal.text });
      }
    } else parts.push({ lit: null });
  };
  flatten(e);
  if (!parts.some((x) => x.lit === null)) return null; // fully literal: the fold path owns it
  let prefix = "";
  for (const x of parts) {
    if (x.lit === null) break;
    prefix += x.lit;
  }
  let suffix = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    const x = parts[i]!;
    if (x.lit === null) break;
    suffix = x.lit + suffix;
  }
  parts = [];
  if (!prefix.startsWith("./") && !prefix.startsWith("../") && !prefix.startsWith("/")) return null;
  return { prefix, suffix };
}

/** The ESM source files a context import can name: every file under the prefix's directory (recursively, node_modules and dot-directories
 * skipped) whose importer-relative path starts with the prefix and ends with the suffix. */
export function contextImportFiles(importerFile: string, pattern: { prefix: string; suffix: string }): string[] {
  const importerDir = dirname(importerFile);
  const slash = pattern.prefix.lastIndexOf("/");
  const baseDir = resolve(importerDir, pattern.prefix.slice(0, slash + 1));
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true }).map((d) => (d.isDirectory() ? d.name + "/" : d.name));
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (n.endsWith("/")) {
        if (n === "node_modules/" || n.startsWith(".")) continue;
        walk(resolve(dir, n), depth + 1);
        continue;
      }
      if (!/\.(ts|mts|js|mjs|cjs|json)$/.test(n) || n.endsWith(".d.ts") || n.endsWith(".d.mts")) continue;
      const file = resolve(dir, n);
      if (file === importerFile) continue;
      let rel = relative(importerDir, file).split("\\").join("/");
      if (!rel.startsWith(".")) rel = "./" + rel;
      if (rel.length >= pattern.prefix.length + pattern.suffix.length && rel.startsWith(pattern.prefix) && rel.endsWith(pattern.suffix)) out.push(file);
    }
  };
  walk(baseDir, 0);
  return out;
}

/** Every context-import file the program's sources name that the program does not yet contain. */
function contextImportRoots(program: ts.Program): string[] {
  const have = new Set(program.getSourceFiles().map((s) => s.fileName));
  const add = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes("/node_modules/") || !sf.text.includes("import(")) continue;
    ts.walkPreorder(sf, (n) => {
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments.length === 1) {
        const pat = contextImportPattern(n.arguments[0]!);
        if (pat !== null) for (const f of contextImportFiles(sf.fileName, pat)) if (!f.endsWith(".json") && !have.has(f)) add.add(f);
        // A LITERAL relative specifier naming a script file the program does not hold (tsgo does not chase a dynamic import of a .cjs): a root too.
        const a0 = n.arguments[0]!;
        if (ts.isStringLiteralLike(a0) && (a0.text.startsWith("./") || a0.text.startsWith("../")) && /\.(cjs|mjs|js)$/.test(a0.text)) {
          const f = resolve(dirname(sf.fileName), a0.text);
          if (!have.has(f) && existsSync(f)) add.add(f);
        }
      }
      return undefined;
    });
  }
  return [...add];
}

/** See LoadResult.startupCrash: Node's exact error message, the IR error
 * class that carries it (a RUNTIME_ERROR_CLASSES name — %Error for the
 * resolver's ERR_MODULE_NOT_FOUND family, %TypeError for invalid-specifier
 * refusals, %SyntaxError for the CJS link check), and the source position
 * of the refused edge. */
export interface StartupCrash {
  message: string;
  className: "%Error" | "%TypeError" | "%SyntaxError";
  loc: { file: string; start: number; end: number };
}

function loadProgram7(host: ts.Ts7Host, entryPath: string): LoadResult & { disposeAll: () => void } {
  const config = adoptProjectConfig7(host, entryPath);
  const nodeTypes = config.configFile ? resolveNodeTypes7(entryPath) : null;
  // skipLibCheck is FORCED with @types/node in the program: checking a
  // third-party lib's internals against OUR lib choice (es2025, no dyn) is
  // not scriptc's fence and drowns real diagnostics in hundreds of
  // .d.ts-internal errors. Fence discipline never depended on it: the
  // lowerer checks provenance and forms at every use site.
  let options: ts.Ts7CompilerOptions = nodeTypes ? { ...config.options, skipLibCheck: true } : { ...config.options };
  // --npm-static: opted-in packages' shipped JS must be TYPE-INCLUDED (not
  // just resolved) — without maxNodeModuleJsDepth, node_modules JS types as
  // an implicit-any module (TS7016) and nothing infers. Only flagged
  // compiles pay this; flagless builds keep the exact historical options.
  if (npmStaticActive()) options.maxNodeModuleJsDepth = 4;
  // --provenance-sources: the registered entries become tsconfig "paths"
  // so tsgo's OWN resolution of the bare specifiers lands on the same
  // source files the preflight resolver answers — the checker types the
  // driver against the package's real TypeScript, not its shipped .d.ts.
  const paths = provenancePaths();
  if (paths !== null) options = { ...options, paths };
  const coreRoots = [
    entryPath,
    ambientDtsPath(),
    nodeTypes ?? fallbackDtsPath(),
    ...(nodeTypes ? [] : [blobDtsPath()]),
    // better-sqlite3 is the ONE npm package the static lane serves
    // itself (scriptc-sqlite.d.ts's header says why). The declarations
    // ride as an extra root so an import of it typechecks with nothing
    // installed; with the real types present they stand down.
    ...(projectHasSqliteTypes(entryPath) ? [] : [sqliteDtsPath()]),
    // The WebRTC data-channel globals lib.dom.d.ts would otherwise
    // supply. No stand-down condition: with lib forced to es2025 there
    // is no configuration in which these names arrive from anywhere
    // else (scriptc-wrtc.d.ts's header says why the package's own
    // declarations cannot stand in).
    wrtcDtsPath(),
  ];
  // --npm-static: an explicitly-named package joins the program even when
  // no static import statement names it — the optional-dependency shape
  // (`const WS = 'ws'; await import(WS)`): the specifier appears only at
  // a dynamic site tsgo does not chase, yet the static lowering needs the
  // package's inferred surface in the program. The entry rides as an
  // extra root; unresolvable names skip (their import sites report).
  const npmStaticRoots: string[] = [];
  for (const pkg of npmStaticPackages()) {
    const npm = resolveNpmImport7(entryPath, pkg);
    if (process.env["SCRIPTC_DYNNS_TRACE"]) {
      console.error(`[dynns] root probe '${pkg}' -> ${npm === null ? "null" : npm.typesFile}`);
    }
    if (npm !== null && isJsSourceFileName(npm.typesFile)) npmStaticRoots.push(npm.typesFile);
  }
  const baseRoots: string[] = [...coreRoots, overridesDtsPath(), ...projectDeclTwinImpls(entryPath), ...provenanceDeclSiblings(), ...provenanceRequireRoots(), ...npmStaticRoots];
  let program = ts.createProgram(baseRoots, options, host);
  if (!nodeTypes && declaresGlobalBlob(program)) {
    baseRoots.splice(baseRoots.indexOf(blobDtsPath()), 1);
    coreRoots.splice(coreRoots.indexOf(blobDtsPath()), 1); // the project-world second chance reads this list too
    program = ts.createProgram(baseRoots, options, host);
  }
  // CONTEXT imports (`import(`./locales/${x}.js`)`, `import('./plugins/' + name)`): the files the pattern can name join the program as extra
  // roots, so each is a module of the compiled graph (to a fixpoint: an added file may hold its own context imports).
  for (let round = 0; round < 3; round++) {
    const ctx = [...contextImportRoots(program), ...constantImportRoots(program)];
    if (ctx.length === 0) break;
    if (process.env["SCRIPTC_CTXIMPORT_WHY"] !== undefined) console.error(`[ctximport] round ${round}: +${ctx.length} file(s): ${ctx.join(" ")}`);
    baseRoots.push(...ctx);
    program = ts.createProgram(baseRoots, options, host);
  }
  // A class extending http.Agent / https.Agent, or one constructed with options, brings in the port of Node's Agent.
  const portRoots = agentPortRoots(program);
  if (portRoots.length > 0) {
    baseRoots.push(...portRoots);
    program = ts.createProgram(baseRoots, options, host);
  }
  /* The two-phase ORACLE for the prescan`s spec-twin selection (see
   * provenanceSpecTwinsInProgram). Off by default -- the scan already put the
   * reached twins in baseRoots -- and reachable so a new driver`s selection can
   * be re-validated against the exact answer before the cheap one is trusted. */
  if (process.env["SCRIPTC_PROVENANCE_SPEC_TWINS"] === "twophase") {
    const extra = provenanceSpecTwinsInProgram(program.getSourceFiles().map((s) => s.fileName));
    if (process.env["SCRIPTC_PROVENANCE_SPEC_WHY"] !== undefined) {
      console.error(`[spec-twins] twophase: ${extra.length} root(s): ${extra.join(" ")}`);
    }
    if (extra.length > 0) program = ts.createProgram([...baseRoots, ...extra], options, host);
  }
  if (process.env["SCRIPTC_DYNNS_TRACE"]) {
    for (const r of npmStaticRoots) {
      console.error(`[dynns] root in program: ${r} -> ${program.getSourceFile(r) !== undefined}`);
    }
  }
  const entry = program.getSourceFile(entryPath);
  if (!entry) throw new Error(`could not load ${entryPath}`);
  let projectWorld: ts.Program | null = null;
  return {
    program,
    entry,
    moduleOrder: [],
    configDiags: config.diags,
    projectWorld: () => (projectWorld ??= ts.createProgram(coreRoots, options, host)),
    disposeAll: () => {
      projectWorld?.dispose();
      program.dispose();
    },
  };
}

/** The pipeline surface: ONE tsgo program serves preflight AND the
 * lowering. The caller runs checkPreflight, hands program/entry/
 * moduleOrder straight to lowerToIr, and MUST dispose() when done — the
 * spawned tsgo server must not outlive the compile. */
function loadProgramImpl(
  entryPath: string,
  opts?: {
    /** --npm-static: package names whose shipped JS compiles as program
     * modules this load (npm-static.ts owns the doctrine). Every load
     * RESETS the module state, so flagless loads always start clean. */
    npmStatic?: Iterable<string>;
    /** The pin reload's edits (LowerResult.pinReload): per file, spans to
     * wrap in an `any` cast, served on top of whatever the shadows below
     * served. Offsets are into that served text. */
    textEdits?: ReadonlyMap<string, readonly { start: number; end: number; ts: boolean }[]>;
    /** The twin reload's insertions (LowerResult.twinReload), applied after every other edit: offsets
     * are into the text the previous lowering's checker saw (emitter-twin.ts). */
    twinEdits?: ReadonlyMap<string, readonly TwinEdit[]>;
    /** THE PIN HAND-OVER: the pins an earlier load of THIS SAME program (same entry, --npm-static selection and files) of the SAME compile decided
     * (LoadResult.decidedPins). A reload applies them directly instead of opening the plain program to decide them again. */
    decidedPins?: DecidedPins;
    /** The compile's desugar memo (ts7/program.ts DesugarMemo): created by the compile, shared by its loads. */
    desugarMemo?: ts.DesugarMemo;
  },
): LoadResult & { dispose: () => void } {
  // Absolute from the start: tsgo's world is absolute-path-keyed (the CLI
  // resolves before calling; this covers direct API callers too).
  entryPath = resolve(entryPath);
  // The filesystem-derived resolution memos are ONE COMPILE'S VIEW, not
  // facts about a path: package.json contents decide every one of them, and
  // between two compiles in the same process the file can say something
  // else. clearResolveCaches said so in its own comment and was called from
  // two unit tests and nowhere else, so a second in-process compile answered
  // out of the first one's realm -- and the failure does not look like a
  // resolution failure. Measured: rewrite a package.json's "imports" map
  // between two compiles of the same entry and the second refuses with
  //   SC1090 the reference to 'v' (a binding form with no lowering)
  // while a fresh process compiles it and runs. Only programmatic, watch
  // and harness callers reach it; the CLI is one compile per process.
  // Upstream #206 (27729aa2).
  clearResolveCaches();
  setNpmStaticPackages(opts?.npmStatic ?? []);
  // Workspace-package registrations reset per load (same discipline as the
  // npm-static set), then the opted-in names are probed UP FRONT: a
  // workspace-linked opt-in resolves to files whose realpaths carry no
  // node_modules segment, and the tsgo host's fs shadow must already
  // recognize those directories while the PROGRAM is created (hiding the
  // package's declaration twins along its internal relative edges).
  // Non-opted workspace packages register lazily as preflight's own
  // resolver discovers their import edges.
  clearWorkspacePackages();
  for (const pkg of opts?.npmStatic ?? []) {
    const probe = resolveBareModule(entryPath, pkg);
    if (probe?.workspaceDir !== undefined) registerWorkspacePackage(probe.packageName, probe.workspaceDir);
  }
  // Declaration-twin hiding is scoped to the entry's own package realm
  // (see projectDtsRuntimeSibling) — set before the host exists so the
  // program never sees an out-of-realm twin hidden.
  setProjectRealm(entryPath);
  // Two fs shadows compose: --npm-static's per-package hiding, and the
  // always-on project declaration-TWIN hiding (a .d.ts beside runtime JS
  // outside node_modules — the classic typed-JS-library entry — must not exist for
  // the checker, so its resolution lands on the JS Node actually loads;
  // resolve.ts answers the same sibling for scriptc's own edges).
  const npmShadow = npmStaticFsShadow();
  // Three shadows compose now: the third is --provenance-sources' PER-TREE
  // path aliases (provenance-rewrite.ts). tsconfig "paths" is one table per
  // program and two attested checkouts routinely spell the same alias key,
  // so each mapped tree's own alias specifiers are rewritten to relative
  // ones as its source is served — the only hook tsgo has that knows WHICH
  // FILE is asking is this one. Flag off (or no aliases) => every call
  // answers null on the scope lookup and nothing is read or parsed.
  //
  // It sits UNDER npm-static's: a package opted into --npm-static is served
  // that shadow's replacement content, and the rewriter is handed the same
  // bytes to work from rather than the disk's.
  const textEdits = opts?.textEdits;
  clearTwinSpans();
  const twinEdits = opts?.twinEdits;
  const open = (
    pins: ReadonlyMap<string, readonly SeedPin[]> | null,
    retypePins: ReadonlyMap<string, readonly RetypePin[]> | null = null,
    applyEdits = false,
  ): { host: ts.Ts7Host; load: LoadResult & { disposeAll: () => void } } => {
    const fsShadow = {
      readFile: (path: string) => {
        const above = npmShadow?.readFile(path);
        let served: string | undefined = above;
        const rewritten = provenanceAliasRewrite(path, () => above ?? readSourceForRewrite(path));
        if (rewritten !== null) served = rewritten;
        // SEED PINS (seed-pin.ts): the second load re-serves the files whose
        // seeded containers must be dyn-flavoured, with each seed wrapped in
        // an `any` cast. Applied on top of whatever the shadows above
        // served, because the offsets were taken from that text.
        const filePins = pins?.get(path.split("\\").join("/"));
        const fileRetype = retypePins?.get(path.split("\\").join("/"));
        if (filePins !== undefined || fileRetype !== undefined) {
          // The offsets were taken from the text the CHECKER saw, which is the
          // shadows' text AFTER js-desugar (the host desugars what this hook
          // returns). Pin on that same text: desugar here, wrap the seeds,
          // and let the host's own desugar find nothing left to do (it is
          // idempotent on its output).
          const raw = served ?? readSourceForRewrite(path);
          const base = raw === undefined ? undefined : (jsDesugar(path, raw) ?? raw);
          let pinned: string | null = base === undefined ? null : base;
          let retype = fileRetype;
          if (filePins !== undefined) {
            pinned = base === undefined ? null : applySeedPins(base, filePins);
            // The retype offsets were taken on the unpinned text: move them past the
            // seed wrappers inserted before them (an opener before the start, a closer
            // at or before it; a seed inside an initializer widens the initializer).
            if (retype !== undefined) retype = shiftRetypePins(retype, filePins, pinned);
          }
          if (pinned !== null && retype !== undefined) pinned = applyRetypePins(pinned, retype);
          if (pinned === null) {
            throw new Error(`pin: the text of ${path} changed between the two loads`);
          }
          served = pinned;
        }
        // THE DYN PIN RELOAD (LowerResult.pinReload): spans the first lowering
        // named are wrapped in an `any` cast, so the checker itself infers the
        // field they initialize as `any`. Applied LAST, on the final served
        // text: the offsets were taken from the text the first run's checker
        // saw, which is the shadows' text after js-desugar and after the seed
        // and retype pins (this reload re-derives and re-applies the very same
        // pins first, from the same unedited program, so the texts agree).
        const edits = applyEdits ? (textEdits?.get(path) ?? textEdits?.get(path.split("\\").join("/"))) : undefined;
        const twins = applyEdits ? (twinEdits?.get(path) ?? twinEdits?.get(path.split("\\").join("/"))) : undefined;
        if (edits !== undefined) {
          let text: string;
          if (filePins !== undefined || fileRetype !== undefined) {
            text = served!; // already desugared and pinned
          } else {
            const raw = served ?? readSourceForRewrite(path);
            if (raw === undefined) throw new Error(`pin reload: cannot read ${path}`);
            text = jsDesugar(path, raw) ?? raw;
          }
          for (const e of [...edits].sort((x, y) => y.start - x.start)) {
            const inner = text.slice(e.start, e.end);
            text = text.slice(0, e.start) + (e.ts ? `(${inner} as any)` : `/** @type {any} */ (${inner})`) + text.slice(e.end);
          }
          served = text;
        }
        if (twins !== undefined) {
          let text: string;
          if (edits !== undefined || filePins !== undefined || fileRetype !== undefined) {
            text = served!; // already desugared, pinned and edited
          } else {
            const raw = served ?? readSourceForRewrite(path);
            if (raw === undefined) throw new Error(`twin reload: cannot read ${path}`);
            text = jsDesugar(path, raw) ?? raw;
          }
          served = applyTwinEdits(text, twins, path);
        }
        if (served !== undefined && (rewritten !== null || filePins !== undefined || fileRetype !== undefined || edits !== undefined || twins !== undefined)) {
          // srcSite (the C emitter) turns a SrcLoc OFFSET into file:line:col
          // by reading the file off disk a second time. A rewrite changes no
          // lines but does change the offsets after each edit, so the disk
          // index would answer a later line than the offset came from. Record
          // what was actually served.
          setServedSourceText(path, served);
        }
        return served;
      },
      hideFile: (path: string) =>
        (npmShadow?.hideFile(path) ?? false) || projectDtsRuntimeSibling(path) !== null,
    };
    const host = new ts.Ts7Host({ cwd: dirname(entryPath), fsShadow, ...(opts?.desugarMemo !== undefined ? { desugarMemo: opts.desugarMemo } : {}) });
    return { host, load: loadProgram7(host, entryPath) };
  };
  /* THE PIN HAND-OVER. Every load opens the program TWICE: once plain, to decide the retype, empty-collection and seed pins (three scans of the checked
   * program), then again with those pins applied. The plain open depends only on the entry, the --npm-static selection and the files (the edits of a
   * reload are applied by the SECOND open only), and the comment at the edit application below already says a reload "re-derives and re-applies the very
   * same pins first, from the same unedited program". So a reload that is HANDED the pins of the load before it (opts.decidedPins, given only inside one
   * compile) skips the plain program, its snapshot (about 16 s on REST), its desugar and the three scans, and goes straight to the second open. */
  let host!: ts.Ts7Host;
  let load!: LoadResult & { disposeAll: () => void };
  let decided: DecidedPins | undefined = opts?.decidedPins;
  if (decided !== undefined && (decided.seed.size > 0 || decided.retype.size > 0 || textEdits !== undefined || twinEdits !== undefined)) {
    ({ host, load } = open(decided.seed.size > 0 ? decided.seed : null, decided.retype.size > 0 ? decided.retype : null, true));
  } else {
  ({ host, load } = open(null));
  // THE RETYPE PIN (retype-pin.ts) is decided on the same checked program and
  // applied by the same second load as the seed pin.
  const retypePins = process.env["SCRIPTC_RETYPE_PIN"] !== "0" ? computeRetypePins(load.program) : new Map<string, RetypePin[]>();
  // THE EMPTY-COLLECTION PIN (empty-collection-pin.ts): a fresh `new Map()` the checker leaves `Map<any, any>` takes the
  // Map<K, V> its destination declares. Same second load, same replacement edits.
  if (process.env["SCRIPTC_EMPTY_PIN"] !== "0") {
    for (const [file, list] of computeEmptyCollectionPins(load.program)) {
      retypePins.set(file, [...(retypePins.get(file) ?? []), ...list]);
    }
  }
  // THE OVERRIDE PIN (override-pin.ts): a typed override of an untyped parameter keeps the checked-dynamic value.
  for (const [file, list] of computeOverridePins(load.program)) {
    retypePins.set(file, [...(retypePins.get(file) ?? []), ...list]);
  }
  // THE TYPE IMPORT PIN (type-import-pin.ts): a consumer's type names come from the package's own declarations.
  for (const [file, list] of computeTypeImportPins(load.program)) {
    retypePins.set(file, [...(retypePins.get(file) ?? []), ...list]);
  }
  if (retypePins.size > 0 && process.env["SCRIPTC_RETYPE_PIN_WHY"] !== undefined) {
    for (const [file, list] of retypePins) {
      for (const pin of list) process.stderr.write(`[retypepin] ${pin.why} at ${file}:${pin.start}\n`);
    }
  }
  const retypeKeyed = new Map<string, readonly RetypePin[]>();
  for (const [file, list] of retypePins) retypeKeyed.set(file.split("\\").join("/"), list);
  // THE SEED PIN (seed-pin.ts): decided on the checked program, applied by
  // loading it a second time with the named seeds wrapped in an `any` cast.
  // Programs with nothing to pin (every TypeScript program, most JavaScript)
  // pay one walk over the files that mention a container constructor.
  {
    const pins = process.env["SCRIPTC_SEED_PIN"] !== "0" ? computeSeedPins(load.program) : new Map<string, SeedPin[]>();
    if (pins.size > 0 && process.env["SCRIPTC_MAPBOX_WHY"] !== undefined) {
      for (const [file, list] of pins) {
        for (const pin of list) process.stderr.write(`[seedpin] ${pin.why} at ${file}:${pin.start}\n`);
      }
    }
    decided = { seed: pins, retype: retypeKeyed };
    if (pins.size > 0 || retypeKeyed.size > 0 || textEdits !== undefined || twinEdits !== undefined) {
      load.disposeAll();
      host.close();
      ({ host, load } = open(pins.size > 0 ? pins : null, retypeKeyed.size > 0 ? retypeKeyed : null, true));
    }
  }
  }
  // The untyped WeakMap admission is decided on the FINAL load (see types.ts).
  setTsUntypedWeakAdmission(programHasTsUntypedWeakNew(load.program));
  scanDefinePropertyShapes(load.program, (sf) => load.program.isSourceFileDefaultLibrary(sf) || /[\\/]@types[\\/]/.test(sf.fileName));
  scanUndefArrayElems(load.program);
  return {
    ...load,
    ...(decided !== undefined ? { decidedPins: decided } : {}),
    dispose: () => {
      load.disposeAll();
      host.close();
    },
  };
}

/** tsc diagnostics (syntax + types), the supported-import fence, and the
 * module evaluation order: fills load.moduleOrder (the SourceFiles
 * themselves — the lowering consumes them directly) and returns the
 * preflight diagnostics. The lowerer runs only on programs that pass. */
/** A declaration module's IMPLEMENTATION twin: `index.d.ts` beside `index.js`.
 *
 * Resolution hands a compiler the `.d.ts`, because that is what a type checker
 * wants — and it is the wrong half for us: the module then has a known type
 * surface and an EMPTY body, so every value it exports refuses (the
 * declaration-file rule in types.ts). The `.js` beside it IS the body.
 * Lowering both — the declaration keeping module identity for the checker, the
 * implementation supplying the code — is the only shape that hands a compiler
 * both halves of one module.
 *
 * The twin goes BEFORE its declaration in evaluation order: its top-level
 * statements must have run before anything reads the values. */
/** Does this TypeScript text ask of `spec` something only the declaration beside it can give: a type-only import, a
 * name the declaration declares as an interface, a type or a namespace, or a star re-export of a module with such
 * names? Such an import cannot type-check against the JavaScript alone. */
function needsDeclaredTypes(text: string, spec: string, declaration: string): boolean {
  const typed = new Set<string>();
  for (const m of declaration.matchAll(/^export\s+(?:declare\s+)?(interface|type|namespace)\s+([A-Za-z_$][\w$]*)/gm)) typed.add(m[2]!);
  for (const m of declaration.matchAll(/^export\s+(?:declare\s+)?(?:const|let|var|function|class|enum)\s+([A-Za-z_$][\w$]*)/gm)) typed.delete(m[1]!);
  const quoted = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const statement = new RegExp(`^\\s*(?:import|export)\\s+(type\\s+)?([\\w$*{},\\s]*?)\\s*\\bfrom\\s+['"]${quoted}['"]`, "gm");
  for (const m of text.matchAll(statement)) {
    if (m[1] !== undefined) return true;
    const clause = m[2]!.trim();
    if (clause === "*" && typed.size > 0) return true;
    for (const part of /\{([^}]*)\}/.exec(clause)?.[1]?.split(",") ?? []) {
      const words = part.trim().split(/\s+/);
      if (words.length === 0 || words[0] === "") continue;
      if ((words[0] === "type" && words.length > 1 && words[1] !== "as") || typed.has(words[0]!)) return true;
    }
  }
  return false;
}

/** The implementations of the project declaration twins some TypeScript file needs the declared types of, to be
 * program roots; their declarations stop being hidden (noteTypedProjectTwin). A pair nothing asks types of keeps the
 * JavaScript alone. */
function projectDeclTwinImpls(entryPath: string): string[] {
  const impls: string[] = [];
  const seen = new Set<string>();
  const queue = [resolve(entryPath)];
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    if (seen.has(file) || isNodeModulesPath(file) || isProvenanceSourceFile(file) || !/\.[mc]?[tj]sx?$/.test(file) || file.endsWith(".d.ts")) continue;
    seen.add(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const typed = /\.[mc]?tsx?$/.test(file);
    for (const { spec } of moduleSpecifiersLite(text, file)) {
      const dep = spec.startsWith(".") ? resolveRelativeModule(file, spec) : resolveProjectImport(file, spec);
      if (dep === null) continue;
      if (typed && dep.endsWith(".js")) {
        const dts = tsgoPath(dep.slice(0, -".js".length) + ".d.ts");
        if (existsSync(dts) && projectDtsRuntimeSibling(dts) !== null && needsDeclaredTypes(text, spec, readFileSync(dts, "utf8"))) {
          noteTypedProjectTwin(dts);
          impls.push(dep);
        }
      }
      queue.push(resolve(dep));
    }
  }
  return impls;
}

export function declTwinOf(program: ts.Program, sf: ts.SourceFile): ts.SourceFile | undefined {
  if (!sf.fileName.endsWith(".d.ts")) return undefined;
  const stem = sf.fileName.slice(0, -".d.ts".length);
  for (const ext of [".js", ".mjs", ".cjs"]) {
    const twin = program.getSourceFile(stem + ext);
    if (twin !== undefined) return twin;
  }
  return undefined;
}

function checkPreflightImpl(load: LoadResult): ScrDiagnostic[] {
  const { diags, moduleOrder, startupCrash } = preflight7(load);
  const withTwins: ts.SourceFile[] = [];
  for (const sf of moduleOrder) {
    const twin = declTwinOf(load.program, sf);
    if (twin !== undefined && !withTwins.includes(twin)) withTwins.push(twin);
    withTwins.push(sf);
  }
  // The Agent port imports only builtins and no program file imports it: it evaluates first.
  for (const path of [...agentPortPaths()].reverse()) {
    const agentPort = load.program.getSourceFile(path);
    if (agentPort !== undefined && !withTwins.includes(agentPort)) withTwins.unshift(agentPort);
  }
  load.moduleOrder = withTwins;
  load.startupCrash = startupCrash;
  return diags;
}

/* Finding 5: tsgo's strict CommonJS modeling fires checker codes on JS
 * shapes 5.9.3 accepted, and the real hazards those shapes carry are fenced
 * by scriptc's OWN analysis, never by these codes — so for JS FILES ONLY
 * they join the relaxation (TS sources keep the full gate; the order-parity
 * harness holds both lanes to identical verdicts, so a case where 5.9.3
 * itself raises one of these on a JS file would fail there, not slip by):
 *  - TS2309 ("export assignment with other exported elements") on the
 *    table-then-member pattern — cjsExportDiscardReason names every export
 *    Node actually discards.
 *  - TS2323 ("cannot redeclare exported variable") on symbol-keyed expando
 *    assignments in CJS classes (`this[kSym] = v` under `module.exports =
 *    Class`) — 5.9.3 synthesized expando symbols, tsgo trips its
 *    redeclaration check instead (the corpus's countdown fixture).
 *  - TS2314 ("generic type requires N type arguments") on a bare generic in JSDoc (`@returns {Array}`): in a JS file
 *    5.9.3 reads the missing arguments as `any`, tsgo reports the omission (denque's toArray). */
const TS7_JS_RELAXED_EXTRA: ReadonlySet<number> = new Set([2309, 2323, 2314]);

/** The "implicitly has an 'any' type" family (TS7005..7057). Inside an ERASED TWIN COPY (emitter-twin.ts) they are expected, not errors: the copy's
 * parameters are `any`, so a callback written inside the body (`v.tags.map((t) => t.length)`) loses the contextual type it had over the typed parameter
 * and its own parameter is implicitly `any`, a dynamic value at run time, which is exactly what the twin exists to run. The author never wrote that
 * text, so the strictness gate does not apply to it. */
const TWIN_IMPLICIT_ANY: ReadonlySet<number> = new Set([7005, 7006, 7008, 7010, 7011, 7015, 7019, 7022, 7023, 7024, 7031, 7034, 7053, 7057]);
function twinCopyImplicitAny(d: ts.Diagnostic): boolean {
  return TWIN_IMPLICIT_ANY.has(d.code) && d.fileName !== undefined && d.pos !== undefined && insideTwinSpan(d.fileName, d.pos);
}

function suppressedJsStrictness7(d: ts.Diagnostic): boolean {
  const file = d.fileName;
  if (!file || !isJsSourceFileName(file)) return false;
  if (JS_RELAXED_TSC_CODES.has(d.code) || TS7_JS_RELAXED_EXTRA.has(d.code)) return true;
  // The 8xxx range is TypeScript's JSDoc-specific diagnostic family
  // (malformed tags, signature/tag mismatches): comment semantics with no
  // runtime meaning in a JS file.
  if (d.code >= 8000 && d.code <= 8999) return true;
  if (JS_ANY_OPERATOR_CODES.has(d.code)) {
    return ts.flattenDiagnosticMessageText(d, "\n").includes("'any'");
  }
  return false;
}

/** The specifier of a `require("...")` call: the callee is the bare
 * identifier `require` and the single argument a string literal. The one
 * recognizer preflight edges, global collection, and statement lowering
 * share — anything require-shaped it does NOT match (computed specifiers,
 * extra arguments) is not a module edge and fences at its use site. */
function requireSpecOf7(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "require") return null;
  if (node.arguments.length !== 1) return null;
  const arg = node.arguments[0]!;
  if (!ts.isStringLiteral(arg)) return null;
  // Node defines no `require` in an ES module: the call throws ReferenceError
  // before its specifier is looked at and loads nothing, so it is not a
  // require edge (or alias) for the graph or the lowering.
  const sf = node.getSourceFile();
  if (sf !== undefined && isNodeEsmFile7(sf)) return null;
  return arg.text;
}

/** True for statements that are CommonJS require IMPORTS at a module's top
 * level: `const x = require("s")` / `const { a, b } = require("s")`
 * (every declarator a require), and the bare side-effect `require("s");`.
 * These lower to NOTHING — the bindings are alias plumbing (tsc models
 * them as import aliases) and the module edge lives in the order walk. */
/** True when a JSON require has a shape collectJsonRequires can bake: every
 * declaration binds an identifier (the whole document) or an object pattern
 * (no array pattern, no rest, no rename) over a literal specifier. */
function jsonRequireBakeable(stmt: ts.Statement): boolean {
  if (!ts.isVariableStatement(stmt)) return false;
  return stmt.declarationList.declarations.every((d) => {
    const init = d.initializer;
    if (!init || !ts.isCallExpression(init) || init.arguments.length !== 1) return false;
    const a = init.arguments[0];
    if (!a || !ts.isStringLiteral(a)) return false;
    // A whole-document binding bakes too (collectJsonRequires): the document
    // is typed by its structure, and member reads take that type.
    if (ts.isIdentifier(d.name)) return true;
    if (!ts.isObjectBindingPattern(d.name)) return false;
    return d.name.elements.every(
      (el) =>
        el.dotDotDotToken === undefined &&
        el.propertyName === undefined &&
        el.name !== undefined &&
        ts.isIdentifier(el.name),
    );
  });
}

function isRequireStatement7(stmt: ts.Statement): boolean {
  if (ts.isExpressionStatement(stmt)) return requireSpecOf7(stmt.expression) !== null;
  if (!ts.isVariableStatement(stmt)) return false;
  const decls = stmt.declarationList.declarations;
  return decls.length > 0 && decls.every((d) => d.initializer !== undefined && requireSpecOf7(d.initializer) !== null);
}

/** The require() occurrences of one top-level statement: the declaration
 * forms and the bare side-effect call. Empty for everything else. */
/** `module.exports = require("literal")` as an expression. */
function isWholeExportRequire7(e: ts.Expression): boolean {
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(e.left) &&
    ts.isIdentifier(e.left.expression) &&
    e.left.expression.text === "module" &&
    e.left.name.text === "exports" &&
    requireCallOf7(e.right) !== null
  );
}

/** The `require("s")` call a whole-export right-hand side names: the call
 * itself, or its member read `require("s").member` (ioredis:
 * `module.exports = require("./Redis").default`, the member-of-require
 * alias). Null for anything else. */
function requireCallOf7(e: ts.Expression): ts.CallExpression | null {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isPropertyAccessExpression(x) && !x.questionDotToken && ts.isCallExpression(x.expression)) {
    x = x.expression;
  }
  if (!ts.isCallExpression(x) || requireSpecOf7(x) === null) return null;
  return x;
}

function requiresOf7(
  stmt: ts.Statement,
): { spec: string; node: ts.Node; decl: ts.VariableDeclaration | null }[] {
  if (ts.isExpressionStatement(stmt)) {
    const spec = requireSpecOf7(stmt.expression);
    // `exports = module.exports = require("s").m`: the same pass-through edge,
    // spelled with the `exports` binding rebound (exportsRebindInnerOf).
    const rebind = exportsRebindInnerOf(stmt.expression);
    if (rebind !== null) {
      const call = requireCallOf7(rebind.right);
      if (call !== null) return [{ spec: requireSpecOf7(call)!, node: call, decl: null }];
    }
    if (spec === null && isWholeExportRequire7(stmt.expression)) {
      // `module.exports = require("s")`: the module edge of a pass-through
      // module (its export object IS the required module's).
      const call = requireCallOf7((stmt.expression as ts.BinaryExpression).right)!;
      return [{ spec: requireSpecOf7(call)!, node: call, decl: null }];
    }
    return spec !== null ? [{ spec, node: stmt.expression, decl: null }] : [];
  }
  if (!ts.isVariableStatement(stmt)) return [];
  const out: { spec: string; node: ts.Node; decl: ts.VariableDeclaration | null }[] = [];
  for (const decl of stmt.declarationList.declarations) {
    const spec = decl.initializer !== undefined ? requireSpecOf7(decl.initializer) : null;
    if (spec !== null) out.push({ spec, node: decl, decl });
  }
  return out;
}

/** True for top-level statements that cannot run user code: directives,
 * empty statements, hoisted declarations, require statements themselves,
 * and literal-initialized variables. A require preceded ONLY by these can
 * never have its bindings observed early — nothing above it executes. */
function purePrefixStmt7(s: ts.Statement): boolean {
  if (ts.isEmptyStatement(s) || ts.isFunctionDeclaration(s)) return true;
  if (ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)) return true; // directive
  if (isRequireStatement7(s)) return true;
  if (ts.isVariableStatement(s)) {
    return s.declarationList.declarations.every(
      (d) =>
        d.initializer === undefined ||
        requireSpecOf7(d.initializer) !== null ||
        ts.isStringLiteralLike(d.initializer) ||
        ts.isNumericLiteral(d.initializer) ||
        d.initializer.kind === ts.SyntaxKind.TrueKeyword ||
        d.initializer.kind === ts.SyntaxKind.FalseKeyword ||
        d.initializer.kind === ts.SyntaxKind.NullKeyword,
    );
  }
  return false;
}

/** A literal token in the exports-preamble positions below: the values
 * tsc's descriptor objects and void-0 chains carry. */
function preambleLiteral7(e: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  );
}

/** The tsc CommonJS PREAMBLE statements — purePrefixStmt7's exports-
 * plumbing arm, the emit every compiled ES module opens with before its
 * requires:
 *
 *   Object.defineProperty(exports, "__esModule", { value: true });
 *   exports.a = exports.b = void 0;
 *   exports.f = f;                                   // hoisted function
 *   Object.defineProperty(exports, "x", { enumerable: true, get: ... });
 *
 * All are property writes/definitions on `exports`: they RUN, but they
 * cannot CALL user code and cannot read a require binding themselves — so
 * a require below only-these-shape statements can never have its bindings
 * observed early (the intra-file channel requireTdzRisk7 guards;
 * cross-module cycle reads are the order walk's business). Guardrails
 * that keep the recognition sound rather than syntactic:
 *  - an assignment RHS may be a bare identifier ONLY when it names a
 *    top-level function DECLARATION (hoisted-initialized — a class or
 *    later const would be Node's own TDZ crash at this very statement);
 *  - defineProperty descriptors admit literal and function-expression
 *    property values only (nothing runs while DEFINING an accessor);
 *  - a name defineProperty ever DEFINED is poisoned for later
 *    assignment-form statements (a getter-only or non-writable target
 *    turns a later `exports.x = ...` write into a strict-mode throw). */
function exportsPreambleStmt7(
  stmt: ts.Statement,
  hoistedFns: ReadonlySet<string>,
  definedProps: Set<string>,
): boolean {
  if (!ts.isExpressionStatement(stmt)) return false;
  let e: ts.Expression = stmt.expression;
  if (ts.isCallExpression(e)) {
    // Object.defineProperty(exports, "name", { literal/function values })
    if (
      !ts.isPropertyAccessExpression(e.expression) ||
      !ts.isIdentifier(e.expression.expression) ||
      e.expression.expression.text !== "Object" ||
      e.expression.name.text !== "defineProperty" ||
      e.arguments.length !== 3
    ) {
      return false;
    }
    const [target, name, desc] = e.arguments;
    if (target === undefined || !ts.isIdentifier(target) || target.text !== "exports") return false;
    if (name === undefined || !ts.isStringLiteral(name)) return false;
    if (desc === undefined || !ts.isObjectLiteralExpression(desc)) return false;
    const ok = desc.properties.every((p) => {
      if (ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) return true;
      if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name)) return false;
      const v = p.initializer;
      return preambleLiteral7(v) || ts.isFunctionExpression(v) || ts.isArrowFunction(v);
    });
    if (!ok) return false;
    definedProps.add(name.text);
    return true;
  }
  // exports.a = (exports.b = ...)* <void 0 | literal | hoisted fn name | closure>
  // A closure (arrow or function expression) is STORED, never called, so its
  // body does not run while the store executes. Whoever later calls the stored
  // value is an ordinary statement the TDZ scan sees (storedClosuresOf7).
  const targets: string[] = [];
  while (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(e.left) &&
    ts.isIdentifier(e.left.expression) &&
    e.left.expression.text === "exports" &&
    ts.isIdentifier(e.left.name)
  ) {
    targets.push(e.left.name.text);
    e = e.right;
  }
  if (targets.length === 0) return false;
  if (targets.some((t) => definedProps.has(t))) return false;
  return (
    (ts.isVoidExpression(e) && ts.isNumericLiteral(e.expression)) ||
    preambleLiteral7(e) ||
    (ts.isIdentifier(e) && hoistedFns.has(e.text)) ||
    ts.isArrowFunction(e) ||
    ts.isFunctionExpression(e)
  );
}

/** The closures a preamble statement STORES on the exports object (the
 * `exports.a = (exports.b = ...)* <closure>` shape exportsPreambleStmt7
 * admits): name -> closure node. Empty for every other statement. */
function storedClosuresOf7(stmt: ts.Statement): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>();
  if (!ts.isExpressionStatement(stmt)) return out;
  let e: ts.Expression = stmt.expression;
  const names: string[] = [];
  while (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(e.left) &&
    ts.isIdentifier(e.left.expression) &&
    e.left.expression.text === "exports" &&
    ts.isIdentifier(e.left.name)
  ) {
    names.push(e.left.name.text);
    e = e.right;
  }
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
    for (const n of names) out.set(n, e);
  }
  return out;
}

/** Can code that runs BEFORE the require statement at index `k` reach one
 * of the require's bindings? Node initializes them AT the require (TDZ —
 * earlier access is a ReferenceError), but the lowering aliases reads
 * through to the exporter's storage with no TDZ state, so a reachable
 * early read would silently diverge. Conservative reachability: earlier
 * statements' whole subtrees (arrows and function expressions included)
 * read the binding directly, or reference a hoisted function/class whose
 * body (transitively through other hoisted declarations) reads it — a
 * referenced function value may be invoked immediately by whatever takes
 * it. Asynchronously-scheduled callbacks run after the whole module body,
 * hence after the require: never an early read. Returns the first
 * reachable binding's name, or null when position is provably free.
 * (The CheckerFacade memoizes symbol queries, and 7's client dedupes
 * symbol identity by server handle, so the Map-keyed-by-Symbol discipline
 * carries over from the 5.9.3 original unchanged.) */
function requireTdzRisk7(
  program: ts.Program,
  sf: ts.SourceFile,
  k: number,
  decl: ts.VariableDeclaration,
  /** The recognized exports-preamble statements (exportsPreambleStmt7):
   * skipped by the scan below. Every shape in that set only STORES onto
   * the exports object — `exports.f = f` hands over a hoisted function
   * VALUE without calling it, and a re-export accessor's body runs when
   * the property is READ, which is after this module body finishes.
   * Neither is an early read of the require's binding. (A cycle partner
   * calling back in during init is the order walk's channel — sccVerdict
   * / backEdgeUseOffence7 — not this one.) */
  preamble: ReadonlySet<ts.Statement>,
): string | null {
  const checker = program.getTypeChecker();
  const bound: ts.Identifier[] = [];
  if (ts.isIdentifier(decl.name)) bound.push(decl.name);
  else if (ts.isObjectBindingPattern(decl.name)) {
    for (const el of decl.name.elements) if (el.name !== undefined && ts.isIdentifier(el.name)) bound.push(el.name);
  }
  const bindings = new Map<ts.Symbol, string>();
  for (const id of bound) {
    const sym = checker.getSymbolAtLocation(id);
    if (sym) bindings.set(sym, id.text);
  }
  if (bindings.size === 0) return null;
  const stmts = sf.statements;
  const hoisted = new Map<ts.Symbol, ts.Statement>();
  for (const s of stmts) {
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) {
      const sym = checker.getSymbolAtLocation(s.name);
      if (sym) hoisted.set(sym, s);
    }
  }
  let hit: string | null = null;
  const scanned = new Set<ts.Node>();
  const work: ts.Node[] = [];
  // Closures the skipped preamble statements STORE on exports. Their bodies do
  // not run at the store, but a later statement may call the stored value: a
  // reference to the stored NAME queues its body, and a reference to exports
  // or module (any call through the object) queues every one of them.
  const storedByName = new Map<string, ts.Node>();
  for (let i = 0; i < k; i++) {
    const s = stmts[i]!;
    if (preamble.has(s)) for (const [n, fn] of storedClosuresOf7(s)) storedByName.set(n, fn);
  }
  const enqueue = (n: ts.Node): void => {
    if (!scanned.has(n)) {
      scanned.add(n);
      work.push(n);
    }
  };
  const scan = (root: ts.Node): void => {
    // Iterative walk (walkPreorder): a statement's subtree can be
    // pathologically deep (the binderBinaryExpressionStress chains), and
    // this scan must survive it so the nesting fence can answer later.
    ts.walkPreorder(root, (n) => {
      if (ts.isIdentifier(n)) {
        const sym = checker.getSymbolAtLocation(n);
        if (sym) {
          const name = bindings.get(sym);
          if (name !== undefined) {
            hit = name;
            return "stop";
          }
          const target = hoisted.get(sym);
          if (target) enqueue(target);
        }
        const stored = storedByName.get(n.text);
        if (stored !== undefined) enqueue(stored);
        if (n.text === "exports" || n.text === "module") {
          for (const fn of storedByName.values()) enqueue(fn);
        }
      }
      return undefined;
    });
  };
  for (let i = 0; i < k && hit === null; i++) {
    const s = stmts[i]!;
    if (ts.isFunctionDeclaration(s) || preamble.has(s)) continue;
    scan(s);
  }
  while (hit === null && work.length > 0) {
    scan(work.pop()!);
  }
  return hit;
}

/** Bare `require("...")` EXPRESSION STATEMENTS anywhere below the top
 * level of a file — inside top-level ifs/blocks/loops and inside function
 * bodies (the lazy-require idiom). No bindings, pure side-effect loads. */
function nestedBareRequiresOf7(sf: ts.SourceFile): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  // Iterative walk (walkPreorder): this sweep sees every JS file whole,
  // including pathologically deep expression chains that must live to be
  // fenced by name, not crash a recursive visit.
  ts.walkPreorder(sf, (n) => {
    if (
      ts.isExpressionStatement(n) &&
      !ts.isSourceFile(n.parent) &&
      ts.isCallExpression(n.expression) &&
      requireSpecOf7(n.expression) !== null
    ) {
      out.push(n.expression);
      return;
    }
    // A require below the top level that BINDS or is read inline
    // (`const authSwitch = require('./auth_switch')` inside a method,
    // `require('./x').f`): the same lazy load, so the same program edge -- the
    // module joins the order (cycles still pass through the admission engine)
    // and its %init runs at the require site.
    if (ts.isCallExpression(n) && requireSpecOf7(n) !== null && !(ts.isExpressionStatement(n.parent))) {
      for (let p: ts.Node | undefined = n.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
        if (ts.isFunctionLike(p) || ts.isBlock(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) {
          out.push(n);
          return;
        }
      }
    }
  });
  return out;
}

/** True when Node would treat this file as an ES MODULE (never defining
 * require/__dirname there): .mjs always, .cjs never, and .js/.ts by
 * syntactic module detection — spelled to 5.9.3's OBSERVED bundler-mode
 * behavior (it set impliedNodeFormat only for the mjs/cjs families; 7's
 * client SourceFile has no impliedNodeFormat at all). */
function isNodeEsmFile7(sf: ts.SourceFile): boolean {
  if (sf.fileName.endsWith(".cjs") || sf.fileName.endsWith(".cts")) return false;
  if (sf.fileName.endsWith(".mjs") || sf.fileName.endsWith(".mts")) return true;
  // A .js under the nearest package.json "type": "module" is an ES module
  // whatever its syntax: Node never defines require/module/exports there.
  if (sf.fileName.endsWith(".js") && nearestPackageTypeOf(sf.fileName) === "module") return true;
  // A CommonJS-style .ts file (module.exports, no export syntax) is CJS even
  // when its imports make tsc call it an external module.
  if (isCjsTsFile7(sf)) return false;
  return ts.isExternalModule(sf);
}

/** A JavaScript source file Node treats as CommonJS (not an ES module):
 * ESM namespace/default machinery must not claim it — its export surface
 * is module.exports, read through the CJS interop paths and their own
 * fences. */
function isCjsJsFile7(sf: ts.SourceFile): boolean {
  return (isJsSourceFileName(sf.fileName) && !isNodeEsmFile7(sf)) || isCjsTsFile7(sf);
}

/** A TypeScript source written in CommonJS style: it assigns module.exports at
 * the top level and declares NO ES export syntax (aws-ssl-profiles' index.ts:
 * `import` lines plus `module.exports = profiles`). Its exports are the
 * module.exports object, exactly as for a .js file. A file with `export`
 * syntax stays ESM. */
/** A TypeScript file whose only module syntax is `export = x` (the CJS
 * whole-export). Its named members are properties of the exported value. */
export function isExportEqualsModule(sf: ts.SourceFile): boolean {
  return exportEqualsIsCjs(sf) && sf.statements.some((stmt) => ts.isExportAssignment(stmt) && stmt.isExportEquals);
}

/** THE GATE for `export =` as CommonJS (orchestrator decision): only a .ts
 * served through provenance (an npm dependency's own source, e.g. saslprep)
 * under a package that is not "type": "module" is a CommonJS module whose
 * `export =` is module.exports. Everywhere else (the repo's ESM tree, user
 * files) `export =` keeps main's refusals: SC0001 (TS1203) and SC1012. */
/** `import X = require(m)` whose target is a SUPPORTED builtin module: the
 * runtime form is the binding a default import of that module makes (see
 * the import-equals gate in loadProgram). Any other target is not this form. */
export function importEqualsBuiltinRuntime(stmt: ts.ImportEqualsDeclaration): boolean {
  if (!ts.isExternalModuleReference(stmt.moduleReference)) return false;
  const expr = stmt.moduleReference.expression;
  if (!ts.isStringLiteral(expr)) return false;
  return canonicalBuiltinModule(expr.text) !== null;
}

export function exportEqualsIsCjs(sf: ts.SourceFile): boolean {
  return /\.ts$/.test(sf.fileName) && !sf.isDeclarationFile &&
    isProvenanceSourceFile(sf.fileName) && nearestPackageTypeOf(sf.fileName) !== "module";
}

/** A TypeScript importer Node runs as CommonJS: a .ts file under a package
 * that is not `"type": "module"`. (A .mts, or a .ts under a module package,
 * is an ES module whose named import of a CJS module is Node's link check.) */
export function isCjsEmitImporter(sf: ts.SourceFile): boolean {
  return /\.ts$/.test(sf.fileName) && !sf.isDeclarationFile && nearestPackageTypeOf(sf.fileName) !== "module";
}

function isCjsTsFile7(sf: ts.SourceFile): boolean {
  if (!/\.ts$/.test(sf.fileName) || sf.isDeclarationFile) return false;
  // Asked at every node whose JavaScript-ness matters, and each answer walks the top-level statements. Those are fixed for the parse; whether
  // an `export =` counts depends on the provenance registry, which changes while a program loads, so that is read live and keys the answer.
  let kept = cjsTsAnswers.get(sf);
  if (kept === undefined) cjsTsAnswers.set(sf, (kept = { hasExportEquals: sf.statements.some((s) => ts.isExportAssignment(s) && s.isExportEquals === true), answers: [undefined, undefined] }));
  const exportEquals = kept.hasExportEquals && exportEqualsIsCjs(sf);
  const slot = exportEquals ? 1 : 0;
  const answer = kept.answers[slot];
  if (answer !== undefined && !memoBypassed()) {
    return MEMO_CHECK === undefined ? answer : checkedAnswer("cjs-ts-file", answer, !answer, () => scanCjsTsFile(sf, kept.hasExportEquals && exportEqualsIsCjs(sf)));
  }
  return (kept.answers[slot] = scanCjsTsFile(sf, exportEquals));
}

const cjsTsAnswers = new WeakMap<ts.SourceFile, { hasExportEquals: boolean; answers: [boolean | undefined, boolean | undefined] }>();

function scanCjsTsFile(sf: ts.SourceFile, exportEquals: boolean): boolean {
  let assigns = false;
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && stmt.isExportEquals && exportEquals) {
      assigns = true;
      continue;
    }
    if (ts.isExportAssignment(stmt) || ts.isExportDeclaration(stmt)) return false;
    const mods = (stmt as { modifiers?: readonly ts.Node[] }).modifiers ?? [];
    if (mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return false;
    if (
      ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExportsAccess(stmt.expression.left)
    ) assigns = true;
  }
  return assigns;
}

/** The exported spelling of isCjsJsFile7 (the lowering's gate for
 * module.exports surfaces — `ts.isExternalModule` is NOT the CJS test:
 * tsgo marks CJS files with export assignments as external modules). */
export function isCjsJsFile(sf: ts.SourceFile): boolean {
  return isCjsJsFile7(sf);
}

/** True when Node loads the ENTRY file as CommonJS. The format decides the
 * main body's checkpoint order: a CommonJS entry runs synchronously, so its
 * process.nextTick callbacks drain before its promise jobs; an ES-module
 * entry runs inside a promise job, so its jobs drain first. Node's rule:
 * .cjs/.cts are CommonJS, .mjs/.mts are ES modules, a .js/.ts under
 * "type": "module" is an ES module, and any other file is CommonJS unless it
 * has ES module syntax (import/export), which Node's syntax detection
 * promotes to an ES module. */
export function isCjsEntryFile(sf: ts.SourceFile): boolean {
  const name = sf.fileName;
  if (/\.(cjs|cts)$/.test(name)) return true;
  if (/\.(mjs|mts)$/.test(name)) return false;
  if (nearestPackageTypeOf(name) === "module") return false;
  return !ts.isExternalModule(sf);
}

/** The self-import TDZ fences: for `import { x } from "<self>"` (default
 * and namespace forms included), any TOP-LEVEL reference lexically above
 * the aliased declaration observes Node's temporal dead zone — the direct
 * spelling of the same read is tsc's own TS2448, which the import
 * indirection dodges, so preflight restores the bar with SC1030. Function
 * aliases hoist (initialized at link — readable anywhere); references
 * inside function-like bodies follow the direct spelling's existing
 * policy (tsc accepts those too) and are not fenced here. Namespace
 * bindings fence per MEMBER access (`self.x` above x's declaration);
 * the bare namespace binding itself is never TDZ. */
function selfImportTdzFences7(
  program: ts.Program,
  sf: ts.SourceFile,
  clause: ts.ImportClause,
  diags: ScrDiagnostic[],
): void {
  const checker = program.getTypeChecker();
  const insideFunction = (node: ts.Node): boolean => {
    for (let p = node.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
      if (ts.isFunctionLike(p)) return true;
    }
    return false;
  };
  // The aliased declaration's TDZ horizon: the position after which reads
  // are initialized. Hoisted functions have none.
  const tdzEndOf = (aliased: ts.Symbol): number | null => {
    const d = checker.valueDeclarationOf(aliased) ?? checker.declarationsOf(aliased)[0];
    if (d === undefined || d.getSourceFile() !== sf) return null;
    if (ts.isFunctionDeclaration(d)) return null;
    return d.getEnd();
  };
  const fence = (ref: ts.Identifier, name: string): void => {
    diags.push(
      unsupportedDiag(
        "SC1030",
        { file: sf.fileName, start: ref.getStart(sf), end: ref.getEnd() },
        `the self-import binding '${name}' read above its declaration (the import aliases this module's OWN binding — Node initializes it when the declaration executes, so this read throws ReferenceError; move the read below the declaration)`,
      ),
    );
  };
  const checkNamed = (bindingName: ts.Identifier): void => {
    const sym = checker.getSymbolAtLocation(bindingName);
    if (sym === undefined || !(sym.flags & ts.SymbolFlags.Alias)) return;
    const end = tdzEndOf(checker.getAliasedSymbol(sym));
    if (end === null) return;
    const visit = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) &&
        node !== bindingName &&
        node.text === bindingName.text &&
        node.getStart(sf) < end &&
        !insideFunction(node) &&
        checker.getSymbolAtLocation(node) === sym
      ) {
        fence(node, bindingName.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  };
  if (clause.name !== undefined) checkNamed(clause.name);
  if (clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
    for (const el of clause.namedBindings.elements) {
      if (!el.isTypeOnly) checkNamed(el.name);
    }
  }
  if (clause.namedBindings !== undefined && ts.isNamespaceImport(clause.namedBindings)) {
    const nsName = clause.namedBindings.name;
    const nsSym = checker.getSymbolAtLocation(nsName);
    if (nsSym === undefined) return;
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === nsName.text &&
        ts.isIdentifier(node.name) &&
        !insideFunction(node) &&
        checker.getSymbolAtLocation(node.expression) === nsSym
      ) {
        const memberSym = checker.getSymbolAtLocation(node.name);
        if (memberSym !== undefined) {
          const end = tdzEndOf(memberSym);
          if (end !== null && node.getStart(sf) < end) fence(node.expression, `${nsName.text}.${node.name.text}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
}

/** True when every reference to the namespace-import binding `nsName`
 * (outside its own declaration) is exactly a bare expression statement's
 * expression — the shape whose lowering is Node's no-op. A self-import's
 * references all live in the importing file, so one file-local scan
 * answers completely. */
function nsBindingUsesAreBareStatements7(
  program: ts.Program,
  sf: ts.SourceFile,
  nsName: ts.Identifier,
): boolean {
  const checker = program.getTypeChecker();
  const bindingSym = checker.getSymbolAtLocation(nsName);
  if (bindingSym === undefined) return false;
  let bareOnly = true;
  const visit = (node: ts.Node): void => {
    if (!bareOnly) return;
    if (
      ts.isIdentifier(node) &&
      node !== nsName &&
      node.text === nsName.text &&
      checker.getSymbolAtLocation(node) === bindingSym
    ) {
      if (!(node.parent !== undefined && ts.isExpressionStatement(node.parent) && node.parent.expression === node)) {
        bareOnly = false;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return bareOnly;
}

/* ── benign-cycle admission ──────────────────────────────────────────────
 * Node runs legal ESM cycles all over the ecosystem: the revisited module
 * is a cache hit, and the only hazard is a READ of a binding before its
 * declaration executed (TDZ ReferenceError for let/const/class, a stale
 * `undefined` for var) — runtime evaluation-order semantics the static
 * story does not model, so cycles where such a read is REACHABLE keep the
 * SC1016 fence. A cycle is admitted when partial initialization is
 * provably unobservable — the DECLARATION-ONLY INIT WINDOW rule:
 *
 *  1. Every module of the cycle cluster (the strongly-connected component
 *     — any member may be mid-initialization while another's top level
 *     runs, and every module that can even NAME a cluster binding during
 *     the window is itself in the cluster) is an ES module whose top
 *     level is INERT: declarations and expressions that cannot call into
 *     user code (nonInertTopLevel7).
 *  2. Every use of each binding the cycle-closing statement imports sits
 *     in a DEFERRED position — inside a function body, a parameter
 *     default, or an instance-field initializer (inDeferredPosition7).
 *
 * Together: cluster bindings are read only from function bodies, and no
 * top level in the window can call a function, so the first possible read
 * happens after every member initialized — the guarded %init calls then
 * reproduce Node's cache-hit order exactly, and Node's TDZ/stale-slot
 * outcomes are unreachable. */

/** A module edge, carrying what cycle admission needs when it turns out
 * to close one. `stmt` is the importing/re-exporting statement, present
 * for ES-module edges only; `req` carries the CommonJS `require()` form
 * instead — the declaration that binds it (null for a bare side-effect
 * require, which binds nothing readable) and the call site to name in a
 * diagnostic. Exactly one of the two is set. */
export interface CycleEdge {
  dep: ts.SourceFile;
  stmt?: ts.ImportDeclaration | ts.ExportDeclaration;
  req?: { decl: ts.VariableDeclaration | null; node: ts.Node };
}

/** True when the reference at `node` can only evaluate AFTER the module
 * graph finished initializing: inside a function-like BODY, inside a
 * parameter (default initializers evaluate at call time), or inside an
 * INSTANCE field initializer (runs at construction, and no admitted top
 * level constructs). Static field initializers, static blocks, heritage
 * clauses, computed names, and decorators all run at the class statement
 * itself — not deferred. */
function inDeferredPosition7(node: ts.Node): boolean {
  let child: ts.Node = node;
  for (let p: ts.Node | undefined = node.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (p.kind === ts.SyntaxKind.Decorator) return false;
    if (ts.isClassStaticBlockDeclaration(p)) return false;
    if (ts.isFunctionLike(p)) {
      if ((p as { body?: ts.Node }).body === child) return true;
      if (ts.isParameter(child)) return true;
    }
    if (
      ts.isPropertyDeclaration(p) &&
      p.initializer === child &&
      (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Static) === 0
    ) {
      return true;
    }
    child = p;
  }
  return false;
}

/** True for identifiers in pure TYPE positions (annotations, `typeof`
 * queries, interface/alias bodies) — erased at runtime, never a read. A
 * CLASS `extends` heritage expression is the one TypeNode-shaped position
 * that IS a runtime read. */
function inTypePosition7(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isTypeNode(p)) {
      const heritage = p.parent;
      const isClassExtends =
        p.kind === ts.SyntaxKind.ExpressionWithTypeArguments &&
        heritage !== undefined &&
        ts.isHeritageClause(heritage) &&
        heritage.token === ts.SyntaxKind.ExtendsKeyword &&
        (ts.isClassDeclaration(heritage.parent) || ts.isClassExpression(heritage.parent));
      if (!isClassExtends) return true;
    }
    if (ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p)) return true;
  }
  return false;
}

/** The first top-level construct of `sf` that could execute USER code
 * during a cycle's init window, or null when the module's top level is
 * declaration-only ("inert"). The expression whitelist is deliberately
 * conservative — anything that could CALL user code (directly, through a
 * callback-invoking builtin, a getter, an iterator, or an implicit
 * coercion of a user object) disqualifies the module's cycles. */
/** Memoized callee-body verdicts (nonInertTopLevel7's `bodyInert`). Keyed
 * per PROGRAM: the verdict is a pure function of the callee node given a
 * checker, and a cluster's members call the same helpers over and over,
 * but two programs can resolve the same file's identifiers differently. */
const CALLEE_BODY_MEMO7 = new WeakMap<ts.Program, Map<ts.FunctionDeclaration, boolean>>();

function nonInertTopLevel7(
  program: ts.Program,
  sf: ts.SourceFile,
  /** Cycle admission only: true for modules the caller's walk has already
   * finished evaluating. A read rooted in one of those is as safe as a
   * read of a declaration-file global — the storage is initialized and
   * cannot be observed mid-init — which is what lets a cluster member
   * whose top level reads an ALREADY-EVALUATED module still be admitted.
   * Absent (the default) nothing is considered evaluated, so every caller
   * that does not track evaluation keeps the strict bar. */
  evaluated?: (f: ts.SourceFile) => boolean,
  /** The cycle cluster `sf` belongs to (the strongly connected component).
   * Present only on the cycle-admission path; absent, the construction
   * survey below is unavailable and every `new` of a user class refuses,
   * which is the behavior every other caller had. */
  cluster?: readonly ts.SourceFile[],
): ts.Node | null {
  const checker = program.getTypeChecker();
  /** Set while surveying a CALLEE BODY: see dtsRooted and bodyInert. */
  let strictRoots = false;
  /** The OUTERMOST surveyed body, when one is being surveyed. A binding
   * declared inside it is the callee's own local, initialized by the
   * body's own execution; a binding declared outside could be a cluster
   * partner's slot. */
  let surveyedBody: ts.Node | null = null;
  const bodyInFlight = new Set<ts.FunctionDeclaration>();
  const PRIM =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.EnumLike |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Void |
    ts.TypeFlags.Never;
  /** Coercion-safe: the expression's type is primitive in every arm, so
   * ToString/ToNumber/ToPrimitive can never reach a user valueOf. */
  const primitiveTyped = (e: ts.Expression): boolean => {
    const t = checker.getTypeAtLocation(e);
    const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
    return parts.every((p) => (p.flags & PRIM) !== 0);
  };
  /** The identifier's symbol lives entirely in declaration files — a
   * global builtin (process, WeakSet, Object, …) whose property reads and
   * calls are runtime-implemented, never user code. */
  const dtsRooted = (
    e: ts.Expression,
    /** READ positions only (property/element access, a computed key):
     * a root declared EARLIER IN THIS SAME MODULE is initialized by the
     * time the read runs -- reading it observes no other module's init
     * window. Call positions pass false: invoking a same-module function
     * runs user code, which could reach a partner mid-init. */
     sameFileOk = false,
  ): boolean => {
    // Inside a surveyed CALLEE BODY the two relaxations below do not
    // hold: `sf`/`useStart` name the CALLING module, not the callee's,
    // and `evaluated` is a fact about the walk's position, not about the
    // callee. Requiring a declaration-file root there keeps the body
    // verdict a pure function of the callee — which is what makes the
    // memo sound.
    if (strictRoots) sameFileOk = false;
    let root: ts.Expression = e;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
    if (ts.isMetaProperty(root)) return true; // import.meta
    if (!ts.isIdentifier(root)) return false;
    let sym = checker.getSymbolAtLocation(root);
    if (sym === undefined) return false;
    if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const decls = checker.declarationsOf(sym);
    if (decls.length === 0) return false;
    const useStart = root.getStart(sf);
    // The alias resolved to the DECLARING module, so a re-export barrel in
    // the middle is transparent here exactly as it is to Node: the read
    // observes the original declaration's storage, not the barrel's.
    return decls.every(
      (d) =>
        d.getSourceFile().isDeclarationFile ||
        (!strictRoots && (evaluated?.(d.getSourceFile()) ?? false)) ||
        (sameFileOk && d.getSourceFile() === sf && d.getStart() < useStart),
    );
  };
  /** Every declaration of `id`'s symbol sits lexically inside the body
   * currently being surveyed — a parameter, a local, a local function. */
  const declaredWithinSurveyedBody = (id: ts.Identifier): boolean => {
    const root = surveyedBody;
    if (root === null) return false;
    const rf = root.getSourceFile();
    const lo = root.getStart(rf);
    const hi = root.getEnd();
    const sym = checker.getSymbolAtLocation(id);
    if (sym === undefined) return false;
    if (sym.flags & ts.SymbolFlags.Alias) return false; // an import is never a local
    const decls = checker.declarationsOf(sym);
    return (
      decls.length > 0 &&
      decls.every((d) => d.getSourceFile() === rf && d.getStart() >= lo && d.getEnd() <= hi)
    );
  };
  /** The lib containers whose iteration is runtime-implemented. */
  const STDLIB_ITERABLES = new Set(["Array", "ReadonlyArray", "Set", "ReadonlySet", "Map", "ReadonlyMap"]);
  /** Spreading RUNS the operand's iterator. For the lib containers (and
   * strings) that iterator is runtime-provided, so no user code executes
   * and the spread is as inert as the operand; a user iterable's own
   * Symbol.iterator IS user code and keeps the refusal. */
  const stdlibIterableType = (t: ts.Type): boolean => {
    const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
    return parts.every((p) => {
      if ((p.flags & ts.TypeFlags.StringLike) !== 0) return true;
      const s = p.getSymbol();
      if (s === undefined || !STDLIB_ITERABLES.has(s.name)) return false;
      return checker.declarationsOf(s).some((d) => d.getSourceFile().isDeclarationFile);
    });
  };
  const stdlibIterable = (e: ts.Expression): boolean => stdlibIterableType(checker.getTypeAtLocation(e));
  const hasDecorator = (n: ts.Node): boolean =>
    ((n as { modifiers?: readonly ts.Node[] }).modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.Decorator);
  /** No function-like node anywhere in the subtree — arguments to builtin
   * calls must not smuggle a callback the builtin could invoke. */
  const containsFunctionLike = (n: ts.Node): boolean => {
    let found = false;
    ts.walkPreorder(n, (c) => {
      if (ts.isFunctionLike(c) || ts.isClassExpression(c) || ts.isClassDeclaration(c)) {
        found = true;
        return "stop";
      }
      return undefined;
    });
    return found;
  };
  const inertClass = (c: ts.ClassLikeDeclaration): ts.Node | null => {
    if (hasDecorator(c)) return c;
    for (const h of c.heritageClauses ?? []) {
      if (h.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const t of h.types) if (!inert(t.expression)) return t.expression;
    }
    for (const m of c.members) {
      if (ts.isClassStaticBlockDeclaration(m)) return m;
      if (hasDecorator(m)) return m;
      const memberName = (m as { name?: ts.PropertyName }).name;
      if (memberName !== undefined && ts.isComputedPropertyName(memberName)) {
        if (!inert(memberName.expression) || !primitiveTyped(memberName.expression)) return memberName;
      }
      if (
        ts.isPropertyDeclaration(m) &&
        (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0 &&
        m.initializer !== undefined &&
        !inert(m.initializer)
      ) {
        return m.initializer;
      }
    }
    return null;
  };
  const COERCING_FREE = new Set<number>([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.CommaToken,
    ts.SyntaxKind.InstanceOfKeyword,
  ]);
  const inert = (e: ts.Expression): boolean => {
    if (
      ts.isStringLiteral(e) ||
      ts.isNumericLiteral(e) ||
      ts.isBigIntLiteral(e) ||
      ts.isRegularExpressionLiteral(e) ||
      ts.isNoSubstitutionTemplateLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.NullKeyword ||
      ts.isMetaProperty(e) ||
      ts.isArrowFunction(e) ||
      ts.isFunctionExpression(e)
    ) {
      return true;
    }
    if (ts.isIdentifier(e)) {
      // At a MODULE TOP LEVEL a bare identifier read is free here because
      // rule 2 stands behind it: backEdgeUseOffence7 refuses exactly the
      // cycle-crossing binding read outside a deferred position.
      if (!strictRoots) return true;
      // Inside a surveyed CALLEE BODY there is no rule 2. The body runs at
      // the CALL, in the middle of the init window, and a use written
      // inside a function body satisfies rule 2's deferred-position test
      // no matter when that function is actually invoked. So the read has
      // to be answered here: a declaration-file global, or a binding the
      // surveyed body declares itself. Anything else could be a partner's
      // slot, and reading one is Node's ReferenceError.
      return dtsRooted(e) || declaredWithinSurveyedBody(e);
    }
    if (ts.isClassExpression(e)) return inertClass(e) === null;
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) {
      return inert(e.expression);
    }
    if (ts.isPropertyAccessExpression(e)) return dtsRooted(e, true);
    if (ts.isElementAccessExpression(e)) {
      return dtsRooted(e, true) && inert(e.argumentExpression) && primitiveTyped(e.argumentExpression);
    }
    if (ts.isTemplateExpression(e)) {
      return e.templateSpans.every((s) => inert(s.expression) && primitiveTyped(s.expression));
    }
    if (ts.isVoidExpression(e) || ts.isTypeOfExpression(e)) return inert(e.expression);
    if (ts.isPrefixUnaryExpression(e)) {
      if (e.operator === ts.SyntaxKind.ExclamationToken) return inert(e.operand);
      if (
        e.operator === ts.SyntaxKind.PlusToken ||
        e.operator === ts.SyntaxKind.MinusToken ||
        e.operator === ts.SyntaxKind.TildeToken
      ) {
        return inert(e.operand) && primitiveTyped(e.operand);
      }
      return false;
    }
    if (ts.isBinaryExpression(e)) {
      if (!inert(e.left) || !inert(e.right)) return false;
      if (COERCING_FREE.has(e.operatorToken.kind)) return true;
      return primitiveTyped(e.left) && primitiveTyped(e.right);
    }
    if (ts.isConditionalExpression(e)) return inert(e.condition) && inert(e.whenTrue) && inert(e.whenFalse);
    if (ts.isArrayLiteralExpression(e)) {
      return e.elements.every((el) =>
        ts.isSpreadElement(el)
          ? inert(el.expression) && stdlibIterable(el.expression)
          : inert(el),
      );
    }
    if (ts.isObjectLiteralExpression(e)) {
      return e.properties.every((p) => {
        if (ts.isShorthandPropertyAssignment(p)) return true;
        // METHOD SHORTHAND is a function DEFINITION, not a call: `{ f() {} }`
        // creates exactly the closure `{ f: function () {} }` creates, and
        // that spelling is admitted below as a PropertyAssignment whose
        // initializer is a FunctionExpression. Only the two spellings
        // differed, so refusing this one refused mongodb's whole OPTIONS
        // table for containing no executable code at all. Accessors
        // (`get x() {}`) are NOT admitted here: defining one is inert, but
        // it plants user code behind a later property READ, which the
        // property-access arm treats as free.
        if (ts.isMethodDeclaration(p)) {
          return p.name === undefined || !ts.isComputedPropertyName(p.name)
            ? true
            : inert(p.name.expression) && primitiveTyped(p.name.expression);
        }
        if (!ts.isPropertyAssignment(p)) return false;
        // A COMPUTED key is a key expression plus a ToPropertyKey coercion,
        // both inert when the expression is — the bar inertClass already
        // applies to computed member names, mirrored here (the object
        // literal arm refused every computed key outright, which no
        // constant table built from named ids could ever pass).
        if (ts.isComputedPropertyName(p.name)) {
          if (!inert(p.name.expression) || !primitiveTyped(p.name.expression)) return false;
        }
        return inert(p.initializer);
      });
    }
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
      const args = e.arguments ?? [];
      // A CALLABLE argument is admissible when it is itself dts-rooted:
      // a builtin-owned function value (the `promisify(fs.readFile)`
      // at every cycle member's top level) is runtime-implemented — even
      // if the builtin callee invokes it, no user code runs and no
      // cluster binding is observable. Function literals and user
      // callables keep the refusal — EXCEPT where the callee provably
      // does not invoke the argument (`storesItsArgument` below).
      // A CALLBACK LITERAL the builtin invokes runs user code, but user
      // code that provably names nothing in the cluster observes nothing.
      // That is what lets `[...].filter(d => d.default != null)` stand at
      // a cycle member's top level.
      const safeCallback = (a: ts.Expression): boolean =>
        (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) &&
        namesNothingInCluster7(a, new Set());
      const argsInert = (fnAllowedAt: number): boolean =>
        args.every(
          (a, i) =>
            inert(a) &&
            (i === fnAllowedAt || !containsFunctionLike(a) || safeCallback(a)) &&
            (checker.getCallSignatures(checker.getTypeAtLocation(a)).length === 0 ||
              dtsRooted(a) ||
              safeCallback(a)),
        );
      if (dtsRooted(e.expression) && ts.isIdentifier(chainRoot7(e.expression))) {
        return argsInert(storesItsArgument(e) ? 2 : -1);
      }
      // A method on a LIB-TYPED RECEIVER is lib-implemented, whatever the
      // receiver expression was. `dtsRooted` can only see through a chain
      // of property accesses down to a named global, so it answered false
      // for every `f(x).map(…)` — the head of the chain is a call, not an
      // identifier. The receiver's TYPE says what the method is, and it
      // is the same static-type trust `stdlibIterable` already takes to
      // admit a spread.
      if (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        builtinTyped(e.expression.expression) &&
        inert(e.expression.expression)
      ) {
        return argsInert(-1);
      }
      // Not a builtin: the callee is USER code, so the question is what
      // that code does. A call whose callee body is itself inert runs
      // exactly the builtins the whitelist already admits and nothing
      // else — no cluster binding can be observed through it — so the
      // call is as inert as the body. Recursive and memoized; `new` is
      // excluded (a construction also runs field initializers and the
      // whole superclass chain, which this does not survey).
      if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && calleeInert(e.expression)) {
        return argsInert(-1);
      }
      if (ts.isNewExpression(e) && constructionInert(e)) return true;
      return false;
    }
    return false;
  };
  /** `Object.defineProperty(o, k, {…})` — the ONE builtin on this
   * whitelist that takes a function-valued argument and provably never
   * invokes it. Its third argument is a property DESCRIPTOR: the
   * abstract operation reads `value`/`get`/`set`/`writable`/`enumerable`/
   * `configurable` off it and installs them; `value` is stored, and even
   * `get`/`set` are installed as accessors rather than called. Restricted
   * to a literal descriptor so that "reads its properties" is a read of
   * data properties this analysis can see, not a Get() that could land on
   * a user getter. */
  const storesItsArgument = (e: ts.CallExpression | ts.NewExpression): boolean => {
    if (!ts.isCallExpression(e)) return false;
    const callee = e.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (callee.name.text !== "defineProperty") return false;
    const root = callee.expression;
    if (!ts.isIdentifier(root) || root.text !== "Object") return false;
    return e.arguments.length === 3 && ts.isObjectLiteralExpression(e.arguments[2]!);
  };
  /** The type is a primitive or a type the LIB declares — a value that
   * carries no user code into whatever it is handed to. */
  const builtinTyped = (a: ts.Expression): boolean => {
    const t = checker.getTypeAtLocation(a);
    const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
    return parts.every((p) => {
      if ((p.flags & PRIM) !== 0) return true;
      const s = p.getSymbol();
      if (s === undefined) return false;
      const ds = checker.declarationsOf(s);
      return ds.length > 0 && ds.every((d) => d.getSourceFile().isDeclarationFile);
    });
  };
  /** The class chain a `new` runs, nearest first, or null when it does not
   * resolve to declarations. The walk STOPS at the first base whose
   * declarations are all in declaration files — a builtin base (Map,
   * Error, …) whose construction is runtime-implemented. */
  const classChain7 = (root: ts.Expression): ts.ClassDeclaration[] | null => {
    const chain: ts.ClassDeclaration[] = [];
    let cur: ts.Expression = root;
    for (let depth = 0; depth < 16; depth++) {
      if (!ts.isIdentifier(cur)) return null;
      let sym = checker.getSymbolAtLocation(cur);
      if (sym === undefined) return null;
      if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      const decls = checker.declarationsOf(sym);
      if (decls.length === 0) return null;
      if (decls.every((d) => d.getSourceFile().isDeclarationFile)) return chain;
      if (decls.length !== 1) return null;
      const cls = decls[0]!;
      if (!ts.isClassDeclaration(cls) || hasDecorator(cls)) return null;
      chain.push(cls);
      const ext = (cls.heritageClauses ?? []).find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
      if (ext === undefined || ext.types.length === 0) return chain;
      cur = ext.types[0]!.expression;
    }
    return null;
  };
  /** Every `this` in `n` is the receiver of a plain named property access
   * whose name no cluster-side override can claim, and every `super` is a
   * base-constructor call. This is what bounds the CLUSTER-DISJOINT
   * ESCAPE below: a body outside the cluster cannot NAME a cluster
   * binding, but it can still DISPATCH into one through the object being
   * constructed, whose class is inside the cluster. */
  const thisDisciplined7 = (n: ts.Node, dispatch: ReadonlySet<string>): boolean => {
    let ok = true;
    ts.walkPreorder(n, (c) => {
      if (c.kind === ts.SyntaxKind.SuperKeyword) {
        const p = c.parent;
        if (p === undefined || !ts.isCallExpression(p) || p.expression !== c) ok = false;
        return ok ? undefined : "stop";
      }
      if (c.kind === ts.SyntaxKind.ThisKeyword) {
        const p = c.parent;
        if (
          p === undefined ||
          !ts.isPropertyAccessExpression(p) ||
          p.expression !== c ||
          dispatch.has(p.name.text)
        ) {
          ok = false;
          return "stop";
        }
      }
      return undefined;
    });
    return ok;
  };
  /** Iterating this type runs a LIB iterator: an array, a tuple, or one of
   * the named lib containers. Same static-type trust `stdlibIterable`
   * already takes for a spread. */
  const libIterable7 = (t: ts.Type): boolean =>
    stdlibIterableType(t) || checker.isArrayType(t) || checker.isTupleType(t);
  /** Callees that run code chosen at RUNTIME, so no static survey covers
   * them however well-declared they are. */
  const OPAQUE_CALLEES7 = new Set(["eval", "require", "Function", "queueMicrotask", "setTimeout", "setInterval", "setImmediate"]);
  /** True when NOTHING the surveyed body `n` evaluates can NAME a
   * module-scope binding of a cluster module, and nothing it calls can
   * either.
   *
   * This is the survey tier of the same theorem the escape tier uses, run
   * one level finer. The escape tier answers "this whole MODULE cannot
   * reach the cluster"; here the body IS in a cluster module, so the
   * question descends to what it lexically names. A body that names only
   * its own locals, lib globals, and bindings of modules outside the
   * cluster cannot read a cluster binding, so it cannot observe partial
   * initialization — no matter what it does otherwise. Loops, throws and
   * try/catch are therefore all fine here where the top-level whitelist
   * refuses them: they change what the program COMPUTES, which is Node's
   * business, not what it can OBSERVE, which is ours.
   *
   * What can still cross the line is a value: a call landing on user code
   * chosen at runtime, a `this` dispatching into a cluster-side override,
   * or an iterator. Each is bounded below. */
  const namesNothingInCluster7 = (n: ts.Node, dispatch: ReadonlySet<string>): boolean => {
    if (cluster === undefined) return false;
    const cls = cluster;
    /** The symbol has a MODULE-SCOPE value binding in a cluster module.
     * Property signatures, methods and members are not bindings — reading
     * one is a property read, which this analysis treats as free
     * everywhere (as the top-level whitelist already does). */
    const bindsInCluster = (id: ts.Identifier): boolean => {
      let sym = checker.getSymbolAtLocation(id);
      if (sym === undefined) return false;
      if (sym.flags & ts.SymbolFlags.Alias) {
        const a = checker.getAliasedSymbol(sym);
        if (a !== undefined) sym = a;
      }
      return checker.declarationsOf(sym).some((d) => {
        if (!cls.includes(d.getSourceFile())) return false;
        if (
          !ts.isVariableDeclaration(d) &&
          !ts.isFunctionDeclaration(d) &&
          !ts.isClassDeclaration(d) &&
          !ts.isEnumDeclaration(d)
        ) {
          return false;
        }
        for (let p: ts.Node | undefined = d.parent; p !== undefined; p = p.parent) {
          if (ts.isFunctionLike(p)) return false; // a local, not a module binding
          if (ts.isSourceFile(p)) return true;
        }
        return false;
      });
    };
    let ok = true;
    const fail = (): "stop" => {
      ok = false;
      return "stop";
    };
    ts.walkPreorder(n, (c) => {
      if (!ok) return "stop";
      if (c.kind === ts.SyntaxKind.Decorator) return fail();
      // A `new` inside a surveyed body is not surveyed: its own chain
      // would need the whole construction question asked again, against a
      // different set of arguments.
      if (ts.isNewExpression(c)) return fail();
      if (ts.isTaggedTemplateExpression(c)) return fail();
      if (ts.isIdentifier(c)) {
        if (inTypePosition7(c)) return "skip";
        if (bindsInCluster(c)) return fail();
        return undefined;
      }
      if (ts.isCallExpression(c)) {
        const callee = c.expression;
        if (callee.kind === ts.SyntaxKind.SuperKeyword) {
          // `super(...)` runs the BASE constructor. Admitted only where
          // the base is lib-declared, so that constructor is runtime code.
          let k: ts.Node | undefined = c;
          while (k !== undefined && !ts.isClassDeclaration(k) && !ts.isClassExpression(k)) k = k.parent;
          if (k === undefined) return fail();
          const ext = ((k as ts.ClassLikeDeclaration).heritageClauses ?? []).find(
            (h) => h.token === ts.SyntaxKind.ExtendsKeyword,
          );
          const base = ext?.types[0]?.expression;
          if (base === undefined || !ts.isIdentifier(base)) return fail();
          let bs = checker.getSymbolAtLocation(base);
          if (bs === undefined) return fail();
          if (bs.flags & ts.SymbolFlags.Alias) bs = checker.getAliasedSymbol(bs);
          const bd = checker.declarationsOf(bs);
          if (bd.length === 0 || !bd.every((d) => d.getSourceFile().isDeclarationFile)) return fail();
          return undefined;
        }
        if (ts.isIdentifier(callee)) {
          if (OPAQUE_CALLEES7.has(callee.text)) return fail();
          // bindsInCluster answers the identifier itself on the next
          // visit; what it cannot answer is a callee whose VALUE arrived
          // from outside — a parameter holding a function could hold any
          // function at all.
          let s = checker.getSymbolAtLocation(callee);
          if (s === undefined) return fail();
          if (s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
          const ds = checker.declarationsOf(s);
          if (ds.length === 0) return fail();
          if (ds.some((d) => ts.isParameter(d) || ts.isBindingElement(d))) return fail();
          return undefined;
        }
        if (ts.isPropertyAccessExpression(callee)) {
          // A method on a LIB-typed receiver is lib-implemented.
          if (!builtinTyped(callee.expression)) return fail();
          return undefined;
        }
        return fail();
      }
      if (c.kind === ts.SyntaxKind.ThisKeyword) {
        const p = c.parent;
        if (p === undefined || !ts.isPropertyAccessExpression(p) || p.expression !== c || dispatch.has(p.name.text)) {
          return fail();
        }
        return undefined;
      }
      if (c.kind === ts.SyntaxKind.SuperKeyword) {
        // Any `super` that is not the callee handled above (`super.m()`,
        // `super.x`) reaches a member, and a member can be anywhere.
        const p = c.parent;
        if (p === undefined || !ts.isCallExpression(p) || p.expression !== c) return fail();
        return undefined;
      }
      // ITERATION runs an iterator. Array-shaped ones are lib-implemented;
      // anything else is user code chosen by the value.
      if (ts.isArrayBindingPattern(c)) {
        const host = c.parent;
        if (host === undefined) return fail();
        return libIterable7(checker.getTypeAtLocation(host)) ? undefined : fail();
      }
      if (ts.isForOfStatement(c)) {
        return libIterable7(checker.getTypeAtLocation(c.expression)) ? undefined : fail();
      }
      if (ts.isSpreadElement(c)) {
        return libIterable7(checker.getTypeAtLocation(c.expression)) ? undefined : fail();
      }
      return undefined;
    });
    return ok;
  };
  /** A `new C(...)` of a USER class, admitted when nothing it runs can
   * observe a cluster binding.
   *
   * The lever is that the cluster is a STRONGLY CONNECTED COMPONENT. Any
   * module this survey reaches is import-reachable from the cluster — we
   * got to it by resolving a name a cluster module imports. If such a
   * module could reach any cluster member, the two would be mutually
   * reachable and it would BE a cluster member. So "declared outside the
   * cluster" already proves "cannot name a cluster binding", with no
   * import-closure walk and no descent into the body at all.
   *
   * Three things can still carry cluster code across that line, and each
   * is closed here: an ARGUMENT holding a user object whose methods the
   * constructor could call (builtinTyped), a DISPATCH through `this` into
   * an override declared by a chain class that is inside the cluster
   * (thisDisciplined7), and a chain class inside the cluster that
   * contributes a body of its own — which refuses. A class contributing
   * NO constructor and NO instance initializer runs nothing at all, so
   * its own module never matters: that is exactly MongoDBResponse, whose
   * `static empty = new MongoDBResponse(...)` reaches only the base
   * constructor over in on_demand/document.ts. */
  const constructionInert = (e: ts.NewExpression): boolean => {
    if (cluster === undefined || !ts.isIdentifier(e.expression)) return false;
    const chain = classChain7(e.expression);
    if (chain === null || chain.length === 0) return false;
    const dispatch = new Set<string>();
    for (const k of chain) {
      if (!cluster.includes(k.getSourceFile())) continue;
      for (const m of k.members) {
        if (!ts.isMethodDeclaration(m) && !ts.isGetAccessorDeclaration(m) && !ts.isSetAccessorDeclaration(m)) {
          continue;
        }
        if ((ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0) continue;
        const nm = m.name;
        // A computed member name cannot be compared against a `this.x`,
        // so the class could be overriding anything.
        if (nm === undefined || (!ts.isIdentifier(nm) && !ts.isStringLiteral(nm))) return false;
        dispatch.add(nm.text);
      }
    }
    // An ESCAPED body is never read, so what the arguments carry INTO it
    // is unbounded — a user object handed to it brings its own methods,
    // and those can be declared anywhere. A SURVEYED body is read, and
    // its own call discipline already bounds what it can do with anything
    // it is given, so its arguments need no separate bound.
    let escaped = false;
    const chainOk = chain.every((k) => {
      const ctor = k.members.find(
        (m) => ts.isConstructorDeclaration(m) && m.body !== undefined,
      ) as ts.ConstructorDeclaration | undefined;
      const inits = k.members.filter(
        (m) =>
          ts.isPropertyDeclaration(m) &&
          (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) === 0 &&
          m.initializer !== undefined,
      ) as ts.PropertyDeclaration[];
      if (ctor === undefined && inits.length === 0) return true; // runs nothing
      const bodies: ts.Node[] = [...inits.map((p) => p.initializer!), ...(ctor === undefined ? [] : [ctor])];
      if (!cluster.includes(k.getSourceFile())) {
        escaped = true;
        return bodies.every((b) => thisDisciplined7(b, dispatch));
      }
      return bodies.every((b) => namesNothingInCluster7(b, dispatch));
    });
    if (!chainOk) return false;
    const args = e.arguments ?? [];
    return args.every(
      (a) => inert(a) && (!escaped || (!containsFunctionLike(a) && builtinTyped(a))),
    );
  };
  /** True when calling the function `id` names provably executes nothing
   * but runtime-implemented builtins — the same bar `inert` applies to a
   * module's top level, applied to the callee's BODY.
   *
   * Roots are held to declaration files inside the body (`strictRoots`),
   * because the callee's module may itself be mid-initialization: a
   * same-file-earlier read is only safe where "same file" is the file
   * whose evaluation we are reasoning about, and here it is not. That
   * restriction is also what makes the verdict a pure function of the
   * callee node, hence memoizable across every cluster member that calls
   * it. */
  const calleeInert = (id: ts.Identifier): boolean => {
    let sym = checker.getSymbolAtLocation(id);
    if (sym === undefined) return false;
    if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const decls = checker.declarationsOf(sym);
    if (decls.length === 0) return false;
    // Every declaration must be a plain function declaration: a `let`
    // rebound to something else, a class, a method torn off an object —
    // any of those and the callee is not statically known.
    if (!decls.every((d) => ts.isFunctionDeclaration(d))) return false;
    const bodied = decls.filter((d) => (d as ts.FunctionDeclaration).body !== undefined);
    // Overload signatures carry no body; an AMBIENT declaration has none
    // either, and its implementation is not in the program at all.
    if (bodied.length === 0) return false;
    return bodied.every((d) => bodyInert(d as ts.FunctionDeclaration));
  };
  const bodyInert = (fn: ts.FunctionDeclaration): boolean => {
    let memo = CALLEE_BODY_MEMO7.get(program);
    if (memo === undefined) {
      memo = new Map();
      CALLEE_BODY_MEMO7.set(program, memo);
    }
    const hit = memo.get(fn);
    if (hit !== undefined) return hit;
    // Recursion (direct or mutual) answers false rather than assuming its
    // own conclusion, and is NOT memoized — the false is an artifact of
    // where the walk entered, not a fact about the callee.
    if (bodyInFlight.has(fn)) return false;
    if (bodyInFlight.size >= 8) return false; // depth cap: cost, not soundness
    bodyInFlight.add(fn);
    const prevStrict = strictRoots;
    const prevBody = surveyedBody;
    strictRoots = true;
    // The scope root is the body whose expressions are being walked right
    // now, which through a nested survey is the CALLEE's, not the
    // caller's — and it is restored on the way out.
    surveyedBody = fn;
    let ok: boolean;
    try {
      ok = fn.body !== undefined && statementsInert(fn.body.statements);
    } finally {
      strictRoots = prevStrict;
      surveyedBody = prevBody;
      bodyInFlight.delete(fn);
    }
    if (bodyInFlight.size === 0) memo.set(fn, ok);
    return ok;
  };
  /** The statement forms admissible inside a surveyed body. Deliberately
   * narrower than a module top level: no loops, no try, no destructuring —
   * every form here either declares nothing that runs or hands its one
   * expression to `inert`. Anything unlisted refuses. */
  const statementsInert = (stmts: readonly ts.Statement[]): boolean =>
    stmts.every((s) => {
      if (
        ts.isInterfaceDeclaration(s) ||
        ts.isTypeAliasDeclaration(s) ||
        ts.isFunctionDeclaration(s) ||
        ts.isEmptyStatement(s)
      ) {
        return true;
      }
      if (ts.isBlock(s)) return statementsInert(s.statements);
      if (ts.isReturnStatement(s)) return s.expression === undefined || inert(s.expression);
      if (ts.isExpressionStatement(s)) return inert(s.expression);
      if (ts.isVariableStatement(s)) {
        return s.declarationList.declarations.every(
          (d) => ts.isIdentifier(d.name) && (d.initializer === undefined || inert(d.initializer)),
        );
      }
      if (ts.isIfStatement(s)) {
        return (
          inert(s.expression) &&
          statementsInert([s.thenStatement]) &&
          (s.elseStatement === undefined || statementsInert([s.elseStatement]))
        );
      }
      return false;
    });
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isImportEqualsDeclaration(stmt) ||
      ts.isFunctionDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEmptyStatement(stmt) ||
      (ts.getCombinedModifierFlags(stmt as unknown as ts.Declaration) & ts.ModifierFlags.Ambient) !== 0
    ) {
      continue;
    }
    if (ts.isEnumDeclaration(stmt)) {
      const bad = stmt.members.find((m) => m.initializer !== undefined && !inert(m.initializer));
      if (bad !== undefined) return bad;
      continue;
    }
    if (ts.isClassDeclaration(stmt)) {
      const bad = inertClass(stmt);
      if (bad !== null) return bad;
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) return d.name; // patterns can invoke getters/iterators
        if (d.initializer !== undefined && !inert(d.initializer)) return d.initializer;
      }
      continue;
    }
    if (ts.isExpressionStatement(stmt)) {
      if (!inert(stmt.expression)) return stmt;
      continue;
    }
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      if (!inert(stmt.expression)) return stmt;
      continue;
    }
    return stmt;
  }
  return null;
}

/** The head of a property/element-access chain. */
function chainRoot7(e: ts.Expression): ts.Expression {
  let root: ts.Expression = e;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
  return root;
}

/** True when every declaration of `sym` (following the alias chain, so a
 * re-export barrel in the middle is transparent exactly as it is to Node)
 * lives in a declaration file or in a module the walk has already
 * finished evaluating — the binding's storage is initialized before the
 * importer's own body runs, so no read of it can observe a partially
 * initialized module. A symbol with NO declarations answers false: an
 * unknown provenance is not evidence of safety. */
function declarerAlreadyEvaluated7(
  checker: ts.TypeChecker,
  sym: ts.Symbol,
  evaluated: (f: ts.SourceFile) => boolean,
): boolean {
  let target = sym;
  if (target.flags & ts.SymbolFlags.Alias) {
    const aliased = checker.getAliasedSymbol(target);
    if (aliased !== undefined) target = aliased;
  }
  const decls = checker.declarationsOf(target);
  if (decls.length === 0) return false;
  return decls.every((d) => {
    const f = d.getSourceFile();
    return f.isDeclarationFile || evaluated(f);
  });
}

/** The first use of a binding this cycle-closing import introduces that
 * sits OUTSIDE a deferred position (a read there can observe the
 * partially-initialized exporter), or null when every use defers.
 * Re-export statements bind nothing locally — always null: the alias is
 * link-time plumbing, never an evaluation-time read. Export specifiers
 * of an imported binding are the same alias story, not reads. */
function backEdgeUseOffence7(
  program: ts.Program,
  sf: ts.SourceFile,
  stmt: ts.ImportDeclaration | ts.ExportDeclaration,
  /** Modules the caller's walk has already FINISHED evaluating. */
  evaluated: (f: ts.SourceFile) => boolean,
): { name: string; node: ts.Node } | null {
  if (!ts.isImportDeclaration(stmt) || stmt.importClause === undefined) return null;
  const checker = program.getTypeChecker();
  const clause = stmt.importClause;
  const bindingNames: ts.Identifier[] = [];
  if (clause.name !== undefined) bindingNames.push(clause.name);
  if (clause.namedBindings !== undefined) {
    if (ts.isNamespaceImport(clause.namedBindings)) bindingNames.push(clause.namedBindings.name);
    else for (const el of clause.namedBindings.elements) if (!el.isTypeOnly) bindingNames.push(el.name);
  }
  for (const bindingName of bindingNames) {
    const sym = checker.getSymbolAtLocation(bindingName);
    if (sym === undefined) continue;
    // The BARREL exemption. An import specifier names the module the read
    // goes THROUGH; the alias names the module the storage lives in. When
    // every declaration of the aliased symbol sits in a declaration file
    // or in a module the walk already FINISHED, the slot is initialized
    // before any code of this importer runs — the read cannot observe a
    // partial initialization even at the top level, exactly as Node's
    // resolved binding reads the declarer's cell and not the barrel's.
    // A declarer still inside the cluster is never "done" (a done module
    // could not reach the still-visiting importer), so this never lets a
    // real mid-cycle read through. Conservative: a declarer the walk has
    // not reached yet keeps the fence even where it would in fact finish
    // first.
    if (declarerAlreadyEvaluated7(checker, sym, evaluated)) continue;
    let offence: { name: string; node: ts.Node } | null = null;
    const visit = (node: ts.Node): void => {
      if (offence !== null || ts.isImportDeclaration(node)) return;
      if (
        ts.isIdentifier(node) &&
        node.text === bindingName.text &&
        !(node.parent !== undefined && ts.isExportSpecifier(node.parent)) &&
        checker.getSymbolAtLocation(node) === sym &&
        !inTypePosition7(node) &&
        !inDeferredPosition7(node)
      ) {
        offence = { name: bindingName.text, node };
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (offence !== null) return offence;
  }
  return null;
}

/** The first `module.exports = <expr>` anywhere in a CommonJS file, or
 * null. Node REPLACES the export object there: a module that required
 * this one before the assignment keeps a reference to the OLD object and
 * never sees a single member of the new one. */
function cjsWholeExportReplacement7(sf: ts.SourceFile): ts.Node | null {
  // Under --npm-static the export rewrite APPENDS a canonical
  // `module.exports = {...}` table to files that expressed their surface
  // some other way (a getter table, __toCommonJS, per-member
  // defineProperty). That table is the compiler's own spelling, not a
  // replacement the package performs, and reading it as one refused every
  // rewritten package's cycles — mongodb's whole lib/ among them. A file
  // with a REAL module.exports assignment is never rewritten, so nothing
  // is lost by skipping the rewritten ones wholesale.
  if (npmStaticRewroteExports(sf.fileName)) return null;
  const hits: ts.Node[] = [];
  ts.walkPreorder(sf, (n) => {
    if (ts.isBinaryExpression(n) && isCjsWholeExportAssign(n)) hits.push(n);
  });
  return hits[0] ?? null;
}

/** The first reference to `sym` in `sf` that is neither a type position
 * nor a DEFERRED one (function body, parameter default, instance-field
 * initializer) — the read that would execute during the cycle's init
 * window. The declaration's own binding occurrence is not a read. */
function firstNonDeferredRef7(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  name: string,
  sym: ts.Symbol,
): ts.Node | null {
  const hits: ts.Node[] = [];
  ts.walkPreorder(sf, (n) => {
    if (hits.length > 0) return;
    if (!ts.isIdentifier(n) || n.text !== name) return;
    if (n.parent !== undefined && ts.isVariableDeclaration(n.parent) && n.parent.name === n) return;
    if (inTypePosition7(n) || inDeferredPosition7(n)) return;
    if (checker.getSymbolAtLocation(n) !== sym) return;
    hits.push(n);
  });
  return hits[0] ?? null;
}

/** A CommonJS back edge — `importer` requires `e.dep` while `e.dep` is
 * still mid-initialization: the reason it keeps the SC1016 fence, or null
 * to ADMIT.
 *
 * Node answers the require with `e.dep`'s PARTIAL `module.exports`
 * object. There is no temporal dead zone, so a member read during the
 * window is a plain `undefined` and the program runs on; the alias
 * lowering would answer the module's FINAL value at that same point. The
 * bar is therefore that every read of this edge's binding sits in a
 * DEFERRED position — a function body, a parameter default, an instance
 * field initializer — all of which run after the whole graph initialized,
 * where the alias and Node's object hold the same members.
 *
 * Only the BACK edge needs asking. A forward edge's require returns only
 * once the target's body ran to completion, so its binding names a
 * finished module and a top-level read of it is as safe as any other —
 * which is what admits the barrel line every real package has
 * (`exports.Sentinel = Sentinel_1.default` in ioredis's
 * `connectors/index.js`), and, for the same reason, every read in the
 * module the walk ENTERED the cluster through: being first, none of its
 * own edges into the cluster is a back edge. */
function cjsBackEdgeUseOffence7(
  program: ts.Program,
  importer: ts.SourceFile,
  e: CycleEdge,
  lineOf: (node: ts.Node) => string,
): string | null {
  const req = e.req;
  if (req === undefined || req.decl === null) return null; // binds nothing readable
  // `e.dep` REPLACES its export object after handing this edge the old
  // one. Node's binding here keeps the pre-replacement object for the
  // rest of the program and never sees a member of the new one — not
  // from a function body either, so no position rule rescues it, and the
  // alias lowering (which names the declaration) always answers the
  // replacement. Only the edge's OWN target matters: a forward edge's
  // require returns after the body ran, so it already holds the final
  // object.
  const replaced = cjsWholeExportReplacement7(e.dep);
  if (replaced !== null) {
    return `${lineOf(replaced)} replaces the module's export object after this edge read it — the binding keeps the OLD object for the rest of the program (Node), which a require binding with no storage of its own cannot represent`;
  }
  const decl = req.decl;
  if (!ts.isIdentifier(decl.name)) {
    return `the cycle-crossing require at ${lineOf(req.node)} destructures its binding, which reads the partially-initialized module at the require itself`;
  }
  const checker = program.getTypeChecker();
  const sym = checker.getSymbolAtLocation(decl.name);
  if (sym === undefined) return null;
  const off = firstNonDeferredRef7(checker, importer, decl.name.text, sym);
  if (off !== null) {
    return `the cycle-crossing binding '${decl.name.text}' is read at ${lineOf(off)}, outside any function body — the exporter has not attached that member yet, so Node answers 'undefined' there and this lowering would answer the final value`;
  }
  return null;
}

/** True when evaluating `node` at a module's top level can run code of the program: a call (other than `require` and the `__esModule` marker),
 * a construction or a tagged template outside every function body. */
function runsCode7(node: ts.Node): boolean {
  let found = false;
  ts.walkPreorder(node, (n) => {
    if (found || inDeferredPosition7(n)) return;
    if (ts.isNewExpression(n) || ts.isTaggedTemplateExpression(n)) found = true;
    else if (ts.isCallExpression(n)) {
      const callee = n.expression.getText();
      if (callee !== "require" && !(callee === "Object.defineProperty" && n.arguments[1]?.getText().slice(1, -1) === "__esModule")) found = true;
    }
  });
  return found;
}

function resolveImplementation7(program: ts.Program, from: ts.SourceFile, specifier: string): ts.SourceFile | null {
  const to = resolveImport7(program, from, specifier);
  return to === null ? null : (declTwinOf(program, to) ?? to);
}

/** `exports.a = exports.b = x;` (or `module.exports.a`) as a top-level statement: the names and `x`. */
function cjsExportChain7(stmt: ts.Statement): { names: string[]; value: ts.Expression } | null {
  if (!ts.isExpressionStatement(stmt)) return null;
  let x: ts.Expression = stmt.expression;
  const names: string[] = [];
  while (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(x.left)) {
    const owner = x.left.expression.getText();
    if (owner !== "exports" && owner !== "module.exports") break;
    names.push(x.left.name.text);
    x = x.right;
  }
  return names.length === 0 || ts.isVoidExpression(x) ? null : { names, value: x };
}

/** The `require("…")` target of a top-level `const b = require("…")`, an interop wrapper around it included. */
function cjsRequireBindings7(program: ts.Program, sf: ts.SourceFile): { name: ts.Identifier; to: ts.SourceFile }[] {
  const out: { name: ts.Identifier; to: ts.SourceFile }[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      let init = d.initializer;
      if (init !== undefined && ts.isCallExpression(init) && init.expression.getText() !== "require" && init.arguments.length === 1) init = init.arguments[0];
      if (!ts.isIdentifier(d.name) || init === undefined || !ts.isCallExpression(init) || init.expression.getText() !== "require") continue;
      const spec = init.arguments[0];
      const to = spec !== undefined && ts.isStringLiteral(spec) ? resolveImplementation7(program, sf, spec.text) : null;
      if (to !== null) out.push({ name: d.name, to });
    }
  }
  return out;
}

/** True when `sf` exports a class: `exports.C = C` over its own class, or a re-export of such a name from a module it requires. */
function cjsExportsClass7(program: ts.Program, sf: ts.SourceFile, name: string | null, seen: Set<ts.SourceFile>): boolean {
  if (seen.has(sf)) return false;
  seen.add(sf);
  const classes = new Set<string>();
  for (const stmt of sf.statements) if (ts.isClassDeclaration(stmt) && stmt.name !== undefined) classes.add(stmt.name.text);
  const required = new Map(cjsRequireBindings7(program, sf).map((r) => [r.name.text, r.to]));
  const found = sf.statements.some((stmt) => {
    const chain = cjsExportChain7(stmt);
    if (chain === null || (name !== null && !chain.names.includes(name))) return false;
    const x = chain.value;
    if (ts.isClassExpression(x) || (ts.isIdentifier(x) && classes.has(x.text))) return true;
    if (!ts.isPropertyAccessExpression(x) || !ts.isIdentifier(x.expression)) return false;
    const from = required.get(x.expression.text);
    return from !== undefined && cjsExportsClass7(program, from, x.name.text, seen);
  });
  seen.delete(sf);
  return found;
}

/** One test of an export's attached flag: `form` is what the site does with the read, `message` Node's TypeError when the export is not there. */
export interface CycleExportCheck {
  key: string;
  form: "typeof" | "isUndefined" | "isDefined" | "guard" | "guardAfter";
  message: string;
  /** "guardAfter": the export the call reads BEFORE its arguments run and the test after them. */
  callee?: ts.PropertyAccessExpression;
}

interface CycleExportPlan {
  live: Set<ts.SourceFile>;
  /** The statement that attaches an export, to the flags it raises. */
  attaches: Map<ts.Statement, Set<string>>;
  /** The expression the lowering wraps (the read's user, or the last argument of a call), to its tests. */
  checks: Map<ts.Node, CycleExportCheck[]>;
}

const cycleExportPlans = new WeakMap<ts.Program, CycleExportPlan>();

export function cycleExportPlanOf(program: ts.Program): CycleExportPlan {
  let plan = cycleExportPlans.get(program);
  if (plan === undefined) cycleExportPlans.set(program, (plan = { live: new Set(), attaches: new Map(), checks: new Map() }));
  return plan;
}

/** True for a CommonJS module of a require cycle whose member can be read before its `exports.name =` statement ran: its export object is held as
 * the run-time object (cjs-live-exports.ts), so that read answers what Node answers. */
export function isEarlyReadCycleExports(program: ts.Program, sf: ts.SourceFile): boolean {
  return cycleExportPlans.get(program)?.live.has(sf) === true;
}

/** The site that uses the read `access` inside a function, and the test it needs; a string when no test can answer as Node does. */
function cycleReadCheck7(access: ts.PropertyAccessExpression, key: string): { site: ts.Node; check: CycleExportCheck } | string {
  let used: ts.Expression = access;
  let text = access.getText();
  // tsc's `(0, b.f)(…)`.
  const comma = used.parent;
  if (ts.isBinaryExpression(comma) && comma.operatorToken.kind === ts.SyntaxKind.CommaToken && comma.right === used && ts.isParenthesizedExpression(comma.parent)) {
    used = comma.parent;
    text = `(0 , ${text})`;
  }
  const p = used.parent;
  const check = (form: CycleExportCheck["form"], message: string, site: ts.Node): { site: ts.Node; check: CycleExportCheck } => ({ site, check: { key, form, message } });
  if ((ts.isNewExpression(p) || ts.isCallExpression(p)) && p.expression === used) {
    const message = `${text} is not a ${ts.isNewExpression(p) ? "constructor" : "function"}`;
    const last = p.arguments?.at(-1);
    if (last === undefined) return check("guard", message, p);
    if (ts.isSpreadElement(last)) return "spread into a call";
    return { site: last, check: { key, form: "guardAfter", message, callee: access } };
  }
  if (ts.isTypeOfExpression(p)) return check("typeof", "", p);
  if (ts.isPropertyAccessExpression(p) && p.expression === used && p.questionDotToken === undefined) {
    const up = p.parent;
    if (ts.isBinaryExpression(up) && up.left === p && up.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && up.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      return "a member written through it";
    }
    // The read is the first thing the whole chain evaluates (`b.C.prototype.m.call(x)`), so the test goes ahead of the chain's outermost expression.
    let top: ts.Node = p;
    for (let up2 = top.parent; (ts.isPropertyAccessExpression(up2) || ts.isElementAccessExpression(up2) || ts.isCallExpression(up2)) && up2.expression === top; up2 = up2.parent) top = up2;
    return check("guard", `Cannot read properties of undefined (reading '${p.name.text}')`, top);
  }
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind;
    if (op === ts.SyntaxKind.InstanceOfKeyword && p.right === used) return check("guard", "Right-hand side of 'instanceof' is not an object", p);
    const other = p.left === used ? p.right : p.left;
    if (ts.isIdentifier(other) && other.text === "undefined") {
      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) return check("isUndefined", "", p);
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return check("isDefined", "", p);
    }
  }
  return "its bare value";
}

/** Plans what keeps a read of `e.dep`'s exports from inside its require cycle equal to Node when it can run before the export is attached: a module
 * with no class export is held as the run-time object; one with a class stays static and each such read tests a flag the attaching statement
 * raises. A string: a read with no exact test (the cycle is refused). */
function cjsEarlyCycleReads7(
  program: ts.Program,
  e: CycleEdge,
  comp: readonly ts.SourceFile[],
  lineOf: (node: ts.Node) => string,
): string | null {
  // A typed package's cycle runs through its declaration files; the statements and reads are in the JavaScript beside them.
  const dep = declTwinOf(program, e.dep) ?? e.dep;
  comp = comp.map((m) => declTwinOf(program, m) ?? m);
  const checker = program.getTypeChecker();
  const reads: ts.PropertyAccessExpression[] = [];
  for (const m of comp) {
    for (const binding of cjsRequireBindings7(program, m)) {
      if (binding.to !== dep) continue;
      const sym = checker.getSymbolAtLocation(binding.name);
      ts.walkPreorder(m, (n) => {
        if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === binding.name.text && checker.getSymbolAtLocation(n.expression) === sym) reads.push(n);
      });
    }
  }
  // `const { C } = b` (or `= require("./b")`) and `b["C"]` copy an export without the property access the tests below hang on.
  const copies: { name: string; node: ts.Node }[] = [];
  // The binding passed on whole (`use(b)`, `const m = b`): the reader of its members is out of sight.
  let whole: ts.Node | undefined;
  for (const m of comp) {
    const bound = cjsRequireBindings7(program, m).filter((b) => b.to === dep);
    ts.walkPreorder(m, (n) => {
      if (whole === undefined && ts.isIdentifier(n) && bound.some((b) => b.name !== n && b.name.text === n.text && checker.getSymbolAtLocation(b.name) === checker.getSymbolAtLocation(n))) {
        const p = n.parent;
        const member = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n;
        const pattern = ts.isVariableDeclaration(p) && ts.isObjectBindingPattern(p.name) && p.initializer === n;
        if (!member && !pattern && inDeferredPosition7(n)) whole = n;
      }
      let from: ts.Expression | undefined;
      let names: string[] = [];
      if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name)) {
        from = n.initializer;
        names = n.name.elements.map((el) => (el.propertyName ?? el.name)?.getText() ?? "");
      } else if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression)) {
        from = n.expression;
        names = [n.argumentExpression.text];
      }
      if (from === undefined || !inDeferredPosition7(n)) return;
      const spec = ts.isCallExpression(from) && from.expression.getText() === "require" ? from.arguments?.[0] : undefined;
      const ofDep = spec !== undefined && ts.isStringLiteral(spec)
        ? resolveImplementation7(program, m, spec.text) === dep
        : ts.isIdentifier(from) && bound.some((b) => checker.getSymbolAtLocation(b.name) === checker.getSymbolAtLocation(from));
      if (ofDep) for (const name of names) copies.push({ name, node: n });
    });
  }
  const read = new Set([...reads.map((r) => r.name.text), ...copies.map((c) => c.name)]);
  if (whole !== undefined) for (const stmt of dep.statements) for (const name of cjsExportChain7(stmt)?.names ?? []) read.add(name);
  const attaching = dep.statements.flatMap((stmt) => {
    const names = cjsExportChain7(stmt)?.names.filter((n) => read.has(n)) ?? [];
    return names.length === 0 ? [] : [{ stmt, names }];
  });
  const last = attaching.at(-1);
  if (last === undefined) return null;
  const at = last.stmt.getStart(dep);
  if (!requiresCycleBefore7(program, dep, comp, at)) return null;
  if (!comp.some((m) => m.statements.some((s) => !(m === dep && s.getStart(dep) >= at) && runsCode7(s)))) return null;
  const plan = cycleExportPlanOf(program);
  if (!cjsExportsClass7(program, dep, null, new Set())) {
    plan.live.add(dep);
    return null;
  }
  const attached = new Set(attaching.flatMap((a) => a.names));
  if (whole !== undefined) return `'${whole.getText()}' is passed on whole at ${lineOf(whole)} inside the cycle, and a module whose classes are exported has no object that fills in as Node's does`;
  const copy = copies.find((c) => attached.has(c.name));
  if (copy !== undefined) return `'${copy.name}' is destructured or indexed at ${lineOf(copy.node)}, which can run before the exporter attaches it, and has no test that answers as Node does before that`;
  for (const access of reads) {
    const name = access.name.text;
    const up = access.parent;
    if (!attached.has(name) || !inDeferredPosition7(access) || (ts.isBinaryExpression(up) && up.left === access && up.operatorToken.kind === ts.SyntaxKind.EqualsToken)) continue;
    const key = `${dep.fileName}|${name}`;
    const planned = cycleReadCheck7(access, key);
    if (typeof planned === "string") {
      return `'${access.getText()}' at ${lineOf(access)} can run before ${lineOf(attaching.find((a) => a.names.includes(name))!.stmt)} attaches it, and ${planned} has no test that answers as Node does before that`;
    }
    const list = plan.checks.get(planned.site) ?? [];
    if (!list.some((c) => c.key === key && c.message === planned.check.message && c.form === planned.check.form)) list.push(planned.check);
    plan.checks.set(planned.site, list);
    for (const a of attaching) {
      if (!a.names.includes(name)) continue;
      let keys = plan.attaches.get(a.stmt);
      if (keys === undefined) plan.attaches.set(a.stmt, (keys = new Set()));
      keys.add(key);
    }
  }
  return null;
}

/** True when `dep` requires a member of its cycle textually before `at`, or from inside a function. */
function requiresCycleBefore7(program: ts.Program, dep: ts.SourceFile, comp: readonly ts.SourceFile[], at: number): boolean {
  const members = new Set(comp);
  let early = false;
  ts.walkPreorder(dep, (n) => {
    if (early || !ts.isCallExpression(n) || n.expression.getText() !== "require") return;
    const spec = n.arguments[0];
    if (spec === undefined || !ts.isStringLiteral(spec)) return;
    const to = resolveImplementation7(program, dep, spec.text);
    if (to !== null && to !== dep && members.has(to) && (n.getStart(dep) < at || inDeferredPosition7(n))) early = true;
  });
  return early;
}

/** The benign-cycle admission engine over one import graph, shared by
 * preflight's static-module walk and the --dynamic subgraph walk
 * (appendDynamicImportModules). Given a BACK edge (importer → e.dep with
 * e.dep already mid-initialization in a depth-first walk), answers null
 * to ADMIT the cycle — the guarded %init calls reproduce Node's cache-hit
 * order and nothing can observe the partial initialization — or the
 * human-readable reason it keeps the SC1016 fence. Two admission chances:
 *  - the CHEAP PER-EDGE rule: the closing statement binds nothing (a
 *    side-effect import) or binds only namespace objects whose every use
 *    is a bare expression statement — no read crosses the edge at all;
 *  - the DECLARATION-ONLY INIT WINDOW rule (the admission block above):
 *    every cluster member is an ES module with an inert top level, and
 *    the closing edge's bindings are used only in deferred positions;
 *  - for a cluster of CommonJS modules only, the CJS PARTIAL-EXPORTS rule
 *    (cjsBackEdgeUseOffence7), which is per-EDGE rather than per-cluster:
 *    the required module does not replace its export object, and this
 *    edge's require binding is read only in deferred positions.
 * Tarjan SCCs (lazy, rooted at each queried importer) and cluster
 * verdicts are memoized across calls, so `edgesOf` must answer the same
 * edges for the same file every time.
 *
 * `stack` is the caller's live DFS path (roots first). ES-module bodies
 * evaluate in DFS POSTORDER, so the cluster's shallowest member on that
 * path — the module the walk ENTERED the cluster through — is the last
 * of them to run, with every other member already done. Its top level
 * therefore cannot observe a partial initialization, and it is exempt
 * from the inert-top-level bar the other members must meet.
 *
 * `evaluated` answers whether the walk has already FINISHED a module. A
 * module that is done stays done, so a top-level read rooted in one is
 * safe for every member's body — including bodies that have not run yet.
 * That is what admits the barrel shape real libraries are built from: a
 * cluster member reading `WA_DEFAULTS` through a re-export barrel reads
 * the DECLARING module's storage (aliases resolve past the barrel, as in
 * Node), and when that module was evaluated earlier in the walk the read
 * cannot observe a partial initialization. Conservative by construction:
 * a module not yet done is treated as unsafe even if it would in fact
 * finish first. */
export function makeCycleAdmission(
  program: ts.Program,
  edgesOf: (sf: ts.SourceFile) => readonly CycleEdge[],
): (
  importer: ts.SourceFile,
  e: CycleEdge,
  stack: readonly ts.SourceFile[],
  evaluated: (f: ts.SourceFile) => boolean,
) => string | null {
  // Tarjan over the same edges the order walk uses (self-edges skipped —
  // Node's self-reference rule makes those benign before admission is
  // ever asked). State persists across lazily-added roots: a later
  // strongconnect over an unvisited root composes with earlier runs
  // exactly like the classic all-roots loop.
  const sccOf = new Map<ts.SourceFile, ts.SourceFile[]>();
  const index = new Map<ts.SourceFile, number>();
  const low = new Map<ts.SourceFile, number>();
  const onStack = new Set<ts.SourceFile>();
  const tstack: ts.SourceFile[] = [];
  let next = 0;
  const strongconnect = (v: ts.SourceFile): void => {
    index.set(v, next);
    low.set(v, next);
    next++;
    tstack.push(v);
    onStack.add(v);
    for (const e of edgesOf(v)) {
      const w = e.dep;
      if (w === v) continue;
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: ts.SourceFile[] = [];
      for (;;) {
        const w = tstack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      for (const w of comp) sccOf.set(w, comp);
    }
  };
  const lineOf = (node: ts.Node): string => {
    const nsf = node.getSourceFile();
    return `${nsf.fileName}:${ts.getLineAndCharacterOfPosition(nsf, node.getStart(nsf)).line + 1}`;
  };
  // Cluster verdict memo (keyed by the component array identity): the
  // reason the cluster's cycles stay fenced, or null when its every
  // member passes the inert-top-level bar.
  const sccVerdict = new Map<ts.SourceFile[], string | null>();
  return (
    importer: ts.SourceFile,
    e: CycleEdge,
    stack: readonly ts.SourceFile[],
    evaluated: (f: ts.SourceFile) => boolean,
  ): string | null => {
    // Cheap per-edge admission (ES-module edges): nothing readable binds
    // through the edge. A require() edge has no import clause to inspect;
    // the whole-CommonJS cluster rule below judges its bindings instead.
    if (e.stmt !== undefined && ts.isImportDeclaration(e.stmt)) {
      const clause = e.stmt.importClause;
      if (
        clause === undefined ||
        (clause.name === undefined &&
          (clause.namedBindings === undefined ||
            (ts.isNamespaceImport(clause.namedBindings) &&
              nsBindingUsesAreBareStatements7(program, importer, clause.namedBindings.name))))
      ) {
        return null;
      }
    }
    if (!index.has(importer)) strongconnect(importer);
    const comp = sccOf.get(e.dep);
    if (comp === undefined || comp.length < 2 || !comp.includes(importer)) {
      return "the cycle's module cluster could not be analyzed";
    }
    if (!sccVerdict.has(comp)) {
      // The cluster member the walk entered through: the shallowest one on
      // the live DFS path. Postorder evaluation runs it LAST among the
      // cluster, so nothing is mid-initialization when its body executes
      // and its top level need not be inert. Every back edge of one
      // cluster is discovered while that same module sits on the path, so
      // the exemption is stable across the memoized verdict.
      const entered = stack.find((m) => comp.includes(m)) ?? null;
      let reason: string | null = null;
      // A cluster of CommonJS modules only decides NOTHING here: Node's
      // semantics on a require() back edge are the partial EXPORT OBJECT
      // rather than a TDZ slot, and what can observe the difference is
      // per-EDGE (cjsBackEdgeUseOffence7, below). A MIXED cluster takes
      // the loop and keeps the fence on its first CommonJS member — the
      // two module systems' init windows interleave in ways neither
      // analysis models.
      if (!comp.every((m) => m.isDeclarationFile || isCjsJsFile7(m))) {
        // The whole cluster is surveyed, not just up to the first
        // offender, and the count rides the message.
        //
        // A cluster is admitted only when EVERY member's top level is
        // inert, so naming one offending line and stopping told the
        // reader to go fix a line that is one of N — they fix it, rebuild,
        // and get the identical refusal at a different line, N-1 times.
        // The count is the only part of this that says how big the job
        // is, and it is what turns "mongodb's src has a cycle problem"
        // into a number. Paid once per cluster (the verdict memo), and
        // only for clusters that are already failing.
        let offenders = 0;
        let firstOff: ts.Node | null = null;
        /** A CommonJS member ends the survey. Which reason WINS is
         * unchanged from before the survey existed — whichever of the two
         * comes first in cluster order — so a mixed cluster still reports
         * the CommonJS line; the count then covers only the prefix walked
         * and says so. */
        let partial = false;
        for (const m of comp) {
          if (isCjsJsFile7(m)) {
            if (offenders === 0) {
              reason = `${m.fileName} is a CommonJS module — admission covers ES-module cycles only`;
            } else {
              partial = true;
            }
            break;
          }
          if (m === entered) continue;
          const off = nonInertTopLevel7(program, m, evaluated, comp);
          if (off !== null) {
            offenders++;
            firstOff ??= off;
            // The count says how big the job is; this says WHERE. Off by
            // default, printed to stderr, same shape as
            // SCRIPTC_NPMSTATIC_WHY and SCRIPTC_ABSENTGLOBAL_WHY.
            if (process.env["SCRIPTC_CYCLE_WHY"] !== undefined) {
              console.error(`[cycle] non-inert top level ${lineOf(off)} (cluster of ${comp.length})`);
            }
          }
        }
        if (reason === null && firstOff !== null) {
          const rest =
            offenders === 1 && !partial
              ? ""
              : ` (and ${partial ? "at least " : ""}${offenders - 1} more of the ${comp.length} modules in this cluster)`;
          reason = `top-level code at ${lineOf(firstOff)} can run user code during the cycle's init window — only declaration-only module bodies are admitted${rest}`;
        }
      }
      sccVerdict.set(comp, reason);
    }
    const clusterReason = sccVerdict.get(comp)!;
    if (clusterReason !== null) return clusterReason;
    // A require() edge closing a whole-CommonJS cluster: its own binding
    // is the only one that can observe e.dep partially initialized. The
    // all-CommonJS test is repeated rather than assumed — a require()
    // edge reaching an ES-module cluster has no honest reading here (and
    // preflight refuses require() in an ES module long before this), so
    // it keeps the fence.
    if (e.stmt === undefined) {
      return comp.every((m) => m.isDeclarationFile || isCjsJsFile7(m))
        ? cjsBackEdgeUseOffence7(program, importer, e, lineOf) ?? cjsEarlyCycleReads7(program, e, comp, lineOf)
        : "the cycle closes through a require() edge into a module cluster that is not all CommonJS";
    }
    const use = backEdgeUseOffence7(program, importer, e.stmt, evaluated);
    if (use !== null) {
      return `the cycle-crossing binding '${use.name}' is read at ${lineOf(use.node)}, outside any function body — a read during the init window observes the partially-initialized module (Node's TDZ ReferenceError / stale var), which is not modeled`;
    }
    return null;
  };
}

/** Resolves an import specifier from `from` to a source file of the
 * program, or null (unresolvable / outside the program). Exported (as
 * resolveImport) for the lowering: CommonJS require statements lower to
 * guarded %init calls of exactly the module preflight resolved here. */
function resolveImport7(program: ts.Program, from: ts.SourceFile, specifier: string): ts.SourceFile | null {
  const resolved = resolveRelativeModule(from.fileName, specifier);
  if (resolved === null) return null;
  return program.getSourceFile(resolved) ?? null;
}

/** An import that resolves into node_modules: the package's shipped .d.ts
 * is the type surface, and the package's shipped JS runs in the dynamic
 * island under --dynamic. Resolution rides the own resolver (resolve.ts).
 * Null for relative and node: specifiers, and for anything that doesn't
 * resolve into node_modules. */
function resolveNpmImport7(
  fromFileName: string,
  specifier: string,
): { packageName: string; version?: string; typesFile: string } | null {
  if (isRelativeSpecifier(specifier) || specifier.startsWith("node:")) {
    return null;
  }
  // A bare builtin name is the BUILTIN, never an installed package of the same
  // name: Node serves the builtin for every bare spelling except the prefix-only
  // ones (canonicalBuiltinModule answers null for those, so they still resolve
  // as packages). `import { Buffer } from "buffer"` with the npm polyfill
  // `buffer` installed (a transitive dep of better-sqlite3's install chain)
  // used to resolve to the polyfill and report SC2013.
  if (canonicalBuiltinModule(specifier) !== null) return null;
  // --provenance-sources: a registered specifier is NOT an npm import —
  // its attested source compiles as program modules (resolveProjectImport
  // answers the entry), so no island embed and no .d.ts type surface.
  // A source tree's own path alias counts: it names source in the tree,
  // and nothing by that name is installed to resolve against anyway.
  if (isProvenanceSpecifier(specifier)) return null;
  const resolved = resolveBareModule(fromFileName, specifier);
  if (!resolved) return null;
  if (!isNodeModulesPath(resolved.typesFile)) {
    // A workspace-linked package (the node_modules entry is a symlink into
    // the project — every monorepo tool's internal-package install): Node
    // resolves and runs it exactly like any installed package, so it IS an
    // npm import; the realpath'd answer escaping node_modules must not
    // refuse the edge. Registered so path-keyed package attribution
    // (shared.ts) recognizes the package's real files. Anything else
    // whose answer left node_modules stays refused.
    if (resolved.workspaceDir === undefined) return null;
    registerWorkspacePackage(resolved.packageName, resolved.workspaceDir);
  }
  // The package this IMPORT names, not the package the DECLARATIONS came
  // from. They differ for exactly one shape -- a runtime package whose
  // types live in the mangled @types twin (`pg` + `@types/pg`) -- and
  // every consumer here (the island SC2013 attribution, the --npm-static
  // opt-in and its `auto` detection, path-keyed package attribution) is
  // asking about the thing Node LOADS. resolve.ts keeps packageName on
  // packageId parity with 5.9.3 and reports the specifier's package
  // separately; see BareResolution.importedPackageName for what naming
  // the wrong one cost.
  return {
    packageName: resolved.importedPackageName ?? resolved.packageName,
    ...(resolved.version !== undefined ? { version: resolved.version } : {}),
    typesFile: resolved.typesFile,
  };
}

function locOf7(node: ts.Node): { file: string; start: number; end: number } {
  const sf = node.getSourceFile();
  return { file: sf.fileName, start: node.getStart(sf), end: node.getEnd() };
}

/** The PROGRAM source file an opted-in --npm-static package's resolved
 * entry maps to, or null with the package marked an offender (resolution
 * still answering declarations, or the file missing from the type-checked
 * program — a path-identity mismatch between the two resolvers). */
function npmStaticProgramDep(
  program: ts.Program,
  packageName: string,
  resolvedFile: string,
): ts.SourceFile | null {
  if (!isJsSourceFileName(resolvedFile)) {
    reportNpmStaticOffender(
      packageName,
      `its import resolves to '${resolvedFile}', not to runtime JavaScript`,
    );
    return null;
  }
  let dep = program.getSourceFile(resolvedFile) ?? null;
  if (dep === null) {
    // A workspace-linked package shipping its .ts SOURCE beside the
    // compiled .js: the checker's resolution preferred the source (it
    // outranks the sibling .js under bundler resolution), so the program
    // holds the .ts twin at the same stem — the same module, in its
    // richer spelling.
    for (const ext of [".ts", ".tsx", ".mts", ".cts"]) {
      dep = program.getSourceFile(resolvedFile.replace(/\.(js|mjs|cjs)$/, ext)) ?? null;
      if (dep !== null) break;
    }
  }
  if (dep === null) {
    reportNpmStaticOffender(
      packageName,
      `its entry '${resolvedFile}' did not join the type-checked program`,
    );
    return null;
  }
  return dep;
}

/** `const process = require('node:process')` (identifier binding) and the
 * bare side-effect `require('node:process')`: Node's process module IS
 * the global process object, so the binding is a stdlib-global alias
 * (surfaces.ts registers it; reads lower through the process surface) and
 * the bare load is a no-op. These forms are exempt from the SC1010
 * builtin fence; every other shape (destructuring, subpath) keeps it. */
function processModuleAliasRequire7(spec: string, decl: ts.VariableDeclaration | null): boolean {
  if (spec !== "process" && spec !== "node:process") return false;
  return decl === null || ts.isIdentifier(decl.name);
}

/** The ESM spelling of the same thing: `import * as process from 'process'`,
 * `import process from 'process'`, and the bare side-effect import.
 *
 * @types/node declares the module as `export = process` over the GLOBAL
 * `process` variable, so a namespace or default binding of it aliases to
 * that one global symbol — which is exactly what stdlibGlobalNameOf
 * already resolves (the "imported binding of a builtin module's
 * re-exported global" arm it was given for `import { Buffer } from
 * "node:buffer"`). The reads therefore lower through the process surface
 * with no new machinery; only this gate stood in front of them, and it
 * stood there because the require form was taught and the import form was
 * not. mongodb's client_metadata.ts opens with the namespace spelling.
 *
 * NAMED bindings keep the fence, for the require form's reason: `import
 * { env } from 'process'` binds a MEMBER, not the object, and a member
 * binding has no receiver for the surface to lower through. */
function processModuleAliasImport7(spec: string, clause: ts.ImportClause | undefined): boolean {
  if (spec !== "process" && spec !== "node:process") return false;
  if (clause === undefined) return true; // bare side-effect import
  const bindings = clause.namedBindings;
  if (bindings !== undefined && !ts.isNamespaceImport(bindings)) return false;
  return true;
}

/** The whole TS7-lane lifecycle for one entry: spawn (or share) a tsgo
 * host, build the lowering-world program, run the ported preflight, and
 * dispose EVERYTHING before returning — the CLI process must exit promptly,
 * so no snapshot or tsgo child outlives the call. */
export function checkPreflightTs7(
  entryPath: string,
  sharedHost?: ts.Ts7Host,
): { diags: ScrDiagnostic[]; moduleOrder: string[] } {
  const host = sharedHost ?? new ts.Ts7Host({ cwd: dirname(entryPath) });
  try {
    const load = loadProgram7(host, entryPath);
    try {
      const { diags, moduleOrder } = preflight7(load);
      return { diags, moduleOrder: moduleOrder.map((sf) => sf.fileName) };
    } finally {
      load.disposeAll();
    }
  } finally {
    if (!sharedHost) host.close();
  }
}

function preflight7(load: LoadResult): {
  diags: ScrDiagnostic[];
  moduleOrder: ts.SourceFile[];
  startupCrash: StartupCrash | null;
} {
  const { program, entry } = load;
  const diags: ScrDiagnostic[] = [...load.configDiags];

  // Workspace-linked packages register BEFORE the tsc gate. Their files
  // live at realpaths OUTSIDE node_modules (the monorepo-tool symlink
  // shape), so nothing path-shaped marks them as npm surface — yet their
  // shipped JS is the identical foreign-tsconfig story as node_modules JS
  // (the island executes it under --dynamic; the author's own build
  // checked it, the program's author cannot fix it). The lazy
  // registration inside the import-fence walk below runs AFTER errorsOf,
  // too late for the gate, so one pass over the program's import edges
  // registers them up front: every bare specifier any program file loads —
  // import/export declarations, dynamic import("literal") (tsgo chases
  // those into the program too; a CLI reaches its workspace sibling exactly
  // that way), require("literal") — resolved with the own resolver,
  // workspace answers recorded.
  {
    const supportedBuiltins = new Set<string>(SUPPORTED_NODE_MODULES);
    const probed = new Set<string>();
    const probe = (fromFile: string, spec: string): void => {
      if (
        isRelativeSpecifier(spec) ||
        spec.startsWith("#") ||
        spec.startsWith("node:") ||
        supportedBuiltins.has(spec)
      ) {
        return;
      }
      const key = `${dirname(fromFile)} ${spec}`;
      if (probed.has(key)) return;
      probed.add(key);
      const r = resolveBareModule(fromFile, spec);
      if (r !== null && r.workspaceDir !== undefined) registerWorkspacePackage(r.packageName, r.workspaceDir);
    };
    for (const sf of program.getSourceFiles()) {
      if (sf.isDeclarationFile || sf.fileName.endsWith(".json")) continue;
      ts.walkPreorder(sf, (n) => {
        if (
          (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
          n.moduleSpecifier !== undefined &&
          ts.isStringLiteral(n.moduleSpecifier)
        ) {
          probe(sf.fileName, n.moduleSpecifier.text);
          return "skip";
        }
        if (ts.isCallExpression(n)) {
          const arg = n.arguments[0];
          const isImportCall = n.expression.kind === ts.SyntaxKind.ImportKeyword;
          const isRequireCall = ts.isIdentifier(n.expression) && n.expression.text === "require";
          if ((isImportCall || isRequireCall) && arg !== undefined && ts.isStringLiteralLike(arg)) {
            probe(sf.fileName, arg.text);
          }
        }
        return undefined;
      });
    }
  }

  const toPassthrough = (d: ts.Diagnostic): ScrDiagnostic => {
    const message = ts.flattenDiagnosticMessageText(d, "\n");
    // File-less (global/options) diagnostics anchor at the entry with a
    // zero span, exactly like the 5.9.3 lane's `d.start ?? 0` fallback.
    const file = d.fileName ?? entry.fileName;
    const start = d.fileName !== undefined ? d.pos : 0;
    const end = d.fileName !== undefined ? d.end : 0;
    return tscPassthroughDiag(message, { file, start, end });
  };
  /* TS7 checker change (not finding 5, same discipline): tsgo types a
   * NAMESPACE import as the spec's non-callable module namespace object
   * even when the module is declared with the callable `export =` shape —
   * 5.9.3 bound the callable value directly, so `import * as a from
   * "node:assert"; a(x)` typechecked there and draws TS2349 here. Those
   * callable module objects are scriptc's OWN declared surface, and calls
   * through the namespace binding are fenced per site by the lowering (the
   * assert-fences fixture pins the wording), so tsgo's extra TS2349 on
   * exactly those callees — an identifier that is a namespace-import
   * binding of a supported builtin module — is suppressed to the 5.9.3
   * verdict. Nothing else rides this: any other non-callable call keeps
   * tsc's voice in both lanes. */
  const builtinNamespaceNames = new Map<string, Set<string>>();
  const namespaceCalleeSuppressed = (p: ts.Program, d: ts.Diagnostic): boolean => {
    if (d.code !== 2349 || d.fileName === undefined) return false;
    let names = builtinNamespaceNames.get(d.fileName);
    if (!names) {
      names = new Set();
      builtinNamespaceNames.set(d.fileName, names);
      const sf = p.getSourceFile(d.fileName);
      for (const stmt of sf?.statements ?? []) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        if (canonicalBuiltinModule(stmt.moduleSpecifier.text) === null) continue;
        const bindings = stmt.importClause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
      }
    }
    if (names.size === 0) return false;
    const sf = p.getSourceFile(d.fileName);
    return sf !== undefined && names.has(sf.text.slice(d.pos, d.end));
  };
  /* --npm-static: checker errors INSIDE an opted-in package's files never
   * gate the build — the package's author checked that JS under a foreign
   * tsconfig (their own lib choices, their own strictness), the program's
   * author cannot fix it, and the JS design already names where inference
   * gaps land: the per-statement runtime fences (trust-but-verify — a
   * statement the checker could not prove compiles to its honest trap,
   * never to a silent guess). scriptc's OWN SC1xxx fences in those files
   * still count — preflight structure problems mark the package an
   * offender and it falls back to the island. */
  const npmStaticFileSuppressed = (d: ts.Diagnostic): boolean =>
    d.fileName !== undefined && npmStaticPackageOfPath(d.fileName) !== null;
  /* --provenance-sources: the SAME doctrine at the same chokepoint, for
   * the same reason, and the argument is stronger here than for
   * --npm-static.
   *
   * These files are the package author's own TypeScript, fetched from the
   * commit its published dist attests to. The author checked them under
   * THEIR tsconfig — their target, their lib, their strictness, their
   * TypeScript version — and shipped. The program's author cannot fix
   * them: they are not in the tree, they are a content-addressed checkout
   * the compiler chose to read. Yet the flag re-checks that whole source
   * tree under scriptc's forced option set with tsgo, and any disagreement
   * — a lib the author did not target, a strictness flag they did not set,
   * a narrowing the checker version lost — became a preflight FAILURE for
   * a program that compiles fine with the flag off.
   *
   * That asymmetry was ours, and it was invisible: with the flag off the
   * same package is consumed through its shipped .d.ts under
   * skipLibCheck, so scriptc never looked at those declarations at all.
   * Turning on source mapping must not newly gate the build on a third
   * party's own typecheck.
   *
   * The safety net is the one the --npm-static comment names, and it is
   * the same net because it is the same lowering: a type the checker could
   * not prove does not map, and a statement whose types do not map
   * compiles to its honest per-site refusal, never to a silent guess. And
   * scriptc's OWN codes are untouched — SC1010 (an unsupported builtin),
   * SC1016 (a module-cycle shape), every SC1xxx preflight structure
   * finding still gates from inside a provenance file exactly as before.
   * Only the TypeScript passthrough (SC0001) stops speaking there. */
  const provenanceFileSuppressed = (d: ts.Diagnostic): boolean =>
    d.fileName !== undefined && isProvenanceSourceFile(d.fileName);
  /* The same doctrine for node_modules JS the opt-in never NAMED:
   * maxNodeModuleJsDepth (set only on --npm-static loads) admits ANY
   * node_modules JavaScript the checker's resolution touches — e.g. an
   * ambient `declare module "punycode"` in @types/node now loses to an
   * INSTALLED punycode package's JS, which checkJs then checks. Those
   * files' errors are the identical foreign-tsconfig story (third-party
   * shipped JS the program's author cannot fix), they were invisible to
   * every flagless compile (depth 0 keeps node_modules JS out of the
   * program), and the packages themselves still island — so their checker
   * errors never gate a build. */
  /* WORKSPACE-LINKED shipped JS is the same story at a different path: the
   * package's files realpath OUTSIDE node_modules (so depth-0 exclusion
   * never saw them and allowJs+checkJs pulls them straight into the
   * program), but they are npm surface all the same — the island executes
   * them, the program's author cannot fix them (a workspace package shipping
   * an ncc bundle with dozens of checker errors). Registered up front (the
   * pass above), suppressed here unless --npm-static opted them into being
   * program modules. */
  const islandJsFile = (file: string): boolean =>
    isJsSourceFileName(file) &&
    npmStaticPackageOfPath(file) === null &&
    (isNodeModulesPath(file) || workspacePackageOfPath(file) !== null);
  const nodeModulesJsSuppressed = (d: ts.Diagnostic): boolean =>
    d.fileName !== undefined && islandJsFile(d.fileName);
  /* JSDoc TYPE positions in JS files are documentation Node never reads:
   * a name-resolution failure THERE (2304/2552 — the pattern's utilities.js
   * spells a mapped type over a @template name it never declared) types
   * as the error-any and the per-site fences apply, same stance as the
   * strictness families above. A 2300 duplicate-identifier PAIR formed by
   * a @typedef and a same-named class/function is the same story — the
   * typedef half sits inside the comment, and the code half is suppressed
   * exactly when its partner (same file, same name) was comment-side, so
   * a REAL duplicate declaration (both halves in code — Node's own
   * SyntaxError) keeps tsc's voice. */
  const insideBlockComment = (text: string, pos: number): boolean => {
    const open = text.lastIndexOf("/*", pos);
    if (open < 0) return false;
    const close = text.indexOf("*/", open + 2);
    return close === -1 || close >= pos;
  };
  const jsdocTypeSuppressed = (p: ts.Program, d: ts.Diagnostic, commentDup: Set<string>): boolean => {
    if (d.fileName === undefined || !isJsSourceFileName(d.fileName)) return false;
    if (d.code !== 2304 && d.code !== 2552 && d.code !== 2300 && d.code !== 1003) return false;
    if (d.pos === undefined) return false;
    const sf = p.getSourceFile(d.fileName);
    if (!sf) return false;
    if (insideBlockComment(sf.text, d.pos)) return true;
    return d.code === 2300 && commentDup.has(`${d.fileName}:${sf.text.slice(d.pos, d.end)}`);
  };
  /* A package compiled from its JS is typed by its JSDoc, not by the declarations the program's author compiles against.
   * An argument refused by a `@param` claim that the callee's own body contradicts (it tests the parameter for being
   * another object: ws takes its options in the `protocols` position) is not the author's error. */
  const jsBodyClaimSuppressed = (p: ts.Program, d: ts.Diagnostic): boolean => {
    if ((d.code !== 2353 && d.code !== 2345 && d.code !== 2769) || d.fileName === undefined || d.pos === undefined) return false;
    const sf = p.getSourceFile(d.fileName);
    if (!sf) return false;
    const pos = d.pos;
    let found: { call: ts.CallExpression | ts.NewExpression; index: number } | null = null;
    const visit = (n: ts.Node): void => {
      if (pos < n.pos || pos >= n.end) return;
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const index = (n.arguments ?? []).findIndex((a) => pos >= a.pos && pos < a.end);
        if (index >= 0) found = { call: n, index };
      }
      n.forEachChild(visit);
    };
    sf.forEachChild(visit);
    if (found === null) return false;
    const { call, index } = found as { call: ts.CallExpression | ts.NewExpression; index: number };
    const checker = p.getTypeChecker();
    const sig = checker.getResolvedSignature(call);
    const decl = sig === undefined ? undefined : checker.signatureDeclaration(sig);
    if (decl === undefined || !ts.isFunctionLike(decl) || !("body" in decl) || decl.body === undefined) return false;
    const file = decl.getSourceFile().fileName;
    if (!isJsSourceFileName(file) || (npmStaticPackageOfPath(file) === null && provenancePackageOfFile(file) === null)) return false;
    const param = decl.parameters[index];
    return param !== undefined && ts.isIdentifier(param.name) && bodyAcceptsOtherObjects(checker, param, decl.body as ts.Node);
  };
  /* A workspace member installed by COPY ships its JS inside node_modules,
   * where depth-0 exclusion keeps it out of the checker's program — an
   * UNTYPED member then types as an implicit-any module (TS7016) at every
   * import site. The symlinked install of the same tree never sees this
   * (the realpath escapes node_modules and allowJs types the member from
   * its JS), and the package is the program author's own workspace code
   * with the island as its execution home — "install @types" is not
   * actionable — so the copied shape must not gate either: a 7016 whose
   * specifier names a REGISTERED workspace package (the eager
   * registration pass above runs first) is suppressed, and the import
   * takes the same per-site island story as any untyped npm package. */
  const workspaceImplicitAnySuppressed = (p: ts.Program, d: ts.Diagnostic): boolean => {
    if (d.code !== 7016 || d.fileName === undefined || d.pos === undefined || d.end === undefined) return false;
    const sf = p.getSourceFile(d.fileName);
    if (!sf) return false;
    const spec = sf.text.slice(d.pos, d.end).replace(/^['"]|['"]$/g, "");
    const prefix = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
    return isWorkspacePackageName(prefix);
  };
  /* TS1203 "Export assignment cannot be used when targeting ECMAScript
   * modules" fires on a TS `export = x` because the frontend forces the
   * ESNext module world. `export = x` is the CommonJS module.exports
   * assignment (exportEqualsModuleView), so the forced module world's
   * objection is to a shape the lowering supports. Only .ts export=
   * statements are forgiven; the rest of the checker stays on. */
  /* TS1202 "Import assignment cannot be used when targeting ECMAScript
   * modules" fires on a TS `import x = require(m)` under the forced ESNext
   * module world. Forgiven for the statements whose runtime form is the
   * supported-builtin binding (importEqualsBuiltinRuntime) in .ts files;
   * every other import-equals keeps the passthrough. */
  const importEqualsTsSuppressed = (p: ts.Program, d: ts.Diagnostic): boolean => {
    if (d.code !== 1202 || d.fileName === undefined || d.pos === undefined) return false;
    const sf = p.getSourceFile(d.fileName);
    if (sf === undefined || sf.isDeclarationFile || !/\.ts$/.test(sf.fileName)) return false;
    return sf.statements.some(
      (s) => ts.isImportEqualsDeclaration(s) && s.getStart(sf) === d.pos && importEqualsBuiltinRuntime(s),
    );
  };
  const exportEqualsTsSuppressed = (p: ts.Program, d: ts.Diagnostic): boolean => {
    if (d.code !== 1203 || d.fileName === undefined || d.pos === undefined) return false;
    const sf = p.getSourceFile(d.fileName);
    return sf !== undefined && exportEqualsIsCjs(sf);
  };
  const errorsOf = (p: ts.Program): ts.Diagnostic[] => {
    const all = ts.getPreEmitDiagnostics(p);
    // First pass: every comment-side 2300's (file, name) — the partners
    // the second pass forgives.
    const commentDup = new Set<string>();
    for (const d of all) {
      if (d.code !== 2300 || d.fileName === undefined || d.pos === undefined || d.end === undefined) continue;
      if (!isJsSourceFileName(d.fileName)) continue;
      const sf = p.getSourceFile(d.fileName);
      if (sf && insideBlockComment(sf.text, d.pos)) commentDup.add(`${d.fileName}:${sf.text.slice(d.pos, d.end)}`);
    }
    return all.filter(
      (d) =>
        d.category === ts.DiagnosticCategory.Error &&
        !suppressedJsStrictness7(d) &&
        !twinCopyImplicitAny(d) &&
        !npmStaticFileSuppressed(d) &&
        !provenanceFileSuppressed(d) &&
        !nodeModulesJsSuppressed(d) &&
        !namespaceCalleeSuppressed(p, d) &&
        !workspaceImplicitAnySuppressed(p, d) &&
        !jsdocTypeSuppressed(p, d, commentDup) &&
        !jsBodyClaimSuppressed(p, d) &&
        !exportEqualsTsSuppressed(p, d) &&
        !importEqualsTsSuppressed(p, d),
    );
  };

  // The tsc gate, with a second chance: the LOWERING world's checker
  // includes the divergence overrides (JSON.parse(): unknown, the Promise
  // executor shape, ...), which are TIGHTER than the standard lib — a
  // project that typechecks clean under its own tsc can still error here
  // (any-typed JSON.parse results, most commonly). Those errors are OURS,
  // not the project's, so they must not fail preflight: when the lowering
  // world has errors, the PROJECT world (same program without the override
  // declarations) is built and consulted. Clean there → preflight passes
  // and the override-affected sites meet the lowerer's honest fences
  // instead (the SC1100 checked-cast family). Dirty there → the project-
  // world errors are the ones reported: they are reproducible with the
  // project's own tsc, which is what "fix type errors first" asks for.
  const tscErrors = errorsOf(program);
  if (tscErrors.length > 0) {
    for (const d of errorsOf(load.projectWorld())) diags.push(toPassthrough(d));
  }

  const ambient = ambientDtsPath();
  // node_modules JS that no --npm-static opt-in claims is NOT program
  // source even when maxNodeModuleJsDepth pulled it into the checker's
  // program (see nodeModulesJsSuppressed above): its execution home is the
  // island, so preflight's statement walks skip it — no import fences, no
  // module edges, no statement counts from files the lowering never lowers.
  const userFiles = program
    .getSourceFiles()
    .filter(
      (sf) =>
        sf.fileName !== ambient &&
        !sf.isDeclarationFile &&
        !sf.fileName.endsWith(".json") &&
        (!isNodeModulesPath(sf.fileName) || npmStaticPackageOfPath(sf.fileName) !== null || isAgentPortFile(sf.fileName)) &&
        // Workspace-linked shipped JS (see islandJsFile): its execution
        // home is the island exactly like node_modules JS, so no import
        // fences, no module edges, no statement counts from it. Its .ts
        // files (a workspace package imported bare AND reached relatively)
        // stay program source — only the island-bound JS steps out.
        !islandJsFile(sf.fileName),
    );

  const ambientModules = new Set<string>(SUPPORTED_NODE_MODULES);
  /* better-sqlite3, when the project installs nothing.
   *
   * It is the ONE npm package the static lane serves itself — over the
   * vendored SQLite amalgamation, because the package has no JS worth
   * compiling (see ambient/scriptc-sqlite.d.ts). The shipped ambient
   * module IS the specifier's declaration then, so the import must not
   * meet the "Cannot find package" startup crash Node would report for a
   * package that is genuinely absent: nothing has to be installed for a
   * compiled binary to talk to SQLite, and requiring an install just to
   * satisfy a resolver the binary never runs would be theatre.
   *
   * Conditional on the package NOT resolving, deliberately: with
   * better-sqlite3 (or @types/better-sqlite3) installed, resolution
   * answers it and every path here is exactly what it was — the
   * interception happens later, at lowering, on the mapped handle type. */
  if (resolveNpmImport7(entry.fileName, "better-sqlite3") === null) {
    ambientModules.add("better-sqlite3");
  }
  /* @roamhq/wrtc, for the same reason and on the same condition.
   *
   * The package is a native addon: 0.10 ships a .node binary that a
   * compiled scriptc binary has no loader for, and the whole point of
   * this clause is that the WebRTC data channel is served in C
   * instead (scr_wrtc.c). So a binary that talks to a data channel
   * needs NOTHING installed, and reproducing Node's "Cannot find
   * package" startup crash for a specifier the binary never resolves
   * is the theatre the row above describes.
   *
   * Measured before adding this: the compiled probe threw
   * "Cannot find package '@roamhq/wrtc'" at startup while the oracle
   * ran fine, which is the compiler faithfully emulating Node in a
   * project where Node would also fail -- correct, and not the
   * comparison the differential needs.
   *
   * Conditional on non-resolution, exactly like sqlite: with the
   * package installed, resolution answers it and nothing here
   * changes. Note its .d.ts only RE-EXPORTS the global RTC types
   * rather than declaring them, so the shipped ambient globals are
   * the type surface either way. */
  if (resolveNpmImport7(entry.fileName, "@roamhq/wrtc") === null) {
    ambientModules.add("@roamhq/wrtc");
  }

  // Ambient `declare module "name"` declarations anywhere in the program —
  // exact names and `*` patterns — so the import fence can say "type
  // surface only, no runtime module" instead of the generic package story.
  // Computed lazily: the scan only runs when a bare-import fence is about
  // to fire.
  let ambientModuleDecls: { names: Set<string>; patterns: string[] } | null = null;
  const ambientDeclared = (spec: string): boolean => {
    if (ambientModuleDecls === null) {
      ambientModuleDecls = { names: new Set(), patterns: [] };
      for (const f of program.getSourceFiles()) {
        for (const s of f.statements) {
          if (!ts.isModuleDeclaration(s) || !ts.isStringLiteral(s.name)) continue;
          const name = s.name.text;
          if (name.includes("*")) ambientModuleDecls.patterns.push(name);
          else ambientModuleDecls.names.add(name);
        }
      }
    }
    if (ambientModuleDecls.names.has(spec)) return true;
    return ambientModuleDecls.patterns.some((p) => {
      const star = p.indexOf("*");
      return (
        spec.length >= p.length - 1 &&
        spec.startsWith(p.slice(0, star)) &&
        spec.endsWith(p.slice(star + 1))
      );
    });
  };

  // Module edges. An edge that closes a cycle is judged by the shared
  // admission engine (makeCycleAdmission): admissible when nothing can
  // OBSERVE the partially-initialized module through it — the importing
  // statement binds nothing (side-effect import) or binds only NAMESPACE
  // objects (initialized at link, never TDZ) whose every use is a bare
  // expression statement (the no-op lowering; no member is ever read),
  // or the cycle passes the declaration-only init window analysis (the
  // benign-cycle admission block above). Node evaluates such cycles
  // benignly (the revisited module is a cache hit, and no binding read
  // can hit TDZ or a stale slot), so the guarded %init calls reproduce
  // its order exactly. Cycles that fail both keep the SC1016 fence,
  // because a read through them mid-cycle observes TDZ (let/const) or
  // undefined (var) in Node — runtime evaluation-order semantics the
  // static story does not model.
  const edges = new Map<ts.SourceFile, CycleEdge[]>();
  // Import edges Node's RESOLUTION refuses before any module evaluates —
  // recorded in source order per file (interleaved with the resolved deps
  // via `pos`) so the Node-order walk below can answer which refusal Node
  // reports first. Each carries a fallback fence: a refusal in a module
  // the entry never reaches contributes no startup crash (Node never
  // resolves it), so it keeps today's compile-time diagnostic instead.
  interface RefusalCandidate {
    crash: StartupCrash;
    fallback: ScrDiagnostic;
    pos: number;
  }
  const refusals = new Map<ts.SourceFile, RefusalCandidate[]>();
  const depPositions = new Map<ts.SourceFile, { dep: ts.SourceFile; pos: number }[]>();
  for (const sf of userFiles) {
    const deps: CycleEdge[] = [];
    edges.set(sf, deps);
    refusals.set(sf, []);
    depPositions.set(sf, []);
    for (const stmt of sf.statements) {
      if (ts.isImportEqualsDeclaration(stmt)) {
        // The ENTITY form (`import a = A`, `import x = N.y`) is namespace
        // alias plumbing — the lowerer resolves references through it and
        // fences what it cannot honor (lower-namespaces.ts). Only the
        // require form is a module edge, and its RUNTIME form stays fenced
        // (under the forced ESNext module world tsc itself rejects it, so
        // only nested/namespace-internal sites can reach the lowering's
        // fence); `import type x = require(...)` is pure type surface and
        // lowers to nothing.
        // A DECLARATION file's `import X = require(m)` emits nothing: it is a
        // type-level alias of the module's export= (the checker resolves it;
        // the JS twin supplies the value), so it is not a runtime gate.
        // In a .ts program the RUNTIME form of a SUPPORTED BUILTIN module is
        // the same binding a default import makes (Node's require returns the
        // module object; `import X = require("events")` is the EventEmitter
        // class, `import p = require("path")` the path namespace), so it
        // lowers through that path; the TS1202 that tsc raises for it under
        // the forced ESNext world is forgiven by errorsOf (importEqualsTsSuppressed).
        // Every other external target (program, npm or unknown module) keeps SC1013.
        if (
          ts.isExternalModuleReference(stmt.moduleReference) && !stmt.isTypeOnly &&
          !sf.isDeclarationFile && !importEqualsBuiltinRuntime(stmt)
        ) {
          diags.push(unsupportedDiag("SC1013", locOf7(stmt), "import = require(...) assignments"));
        }
        continue;
      }
      if (ts.isExportAssignment(stmt)) {
        if (stmt.isExportEquals && !exportEqualsIsCjs(sf)) {
          diags.push(unsupportedDiag("SC1012", locOf7(stmt), "export = assignments"));
        }
        continue;
      }
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly || erasedTypeOnlyReexport(stmt)) continue;
        if (!stmt.moduleSpecifier) continue;
        const fromSpec = ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : "";
        // A PROJECT-INTERNAL specifier that resolves to one of the
        // program's own sources — `#alias`, a self-name reference, or a
        // provenance source tree's own tsconfig path alias ("@client") —
        // is an ordinary user-module edge: bare-LOOKING, but the checker
        // bound it to a program file, so it re-exports like a relative
        // specifier rather than meeting the package fence below.
        const projReSpec =
          !isRelativeSpecifier(fromSpec) && resolveProjectImport(sf.fileName, fromSpec) !== null;
        if (!isRelativeSpecifier(fromSpec) && !projReSpec) {
          // NAMED re-exports from a SUPPORTED builtin pass (`export { ok }
          // from "node:assert"` — a universal re-export facade facade): the
          // statement binds nothing locally and evaluates nothing (builtins
          // have no %init), and importers' references chase the alias to
          // the builtin's own declarations exactly as if they imported the
          // builtin directly — per-member support stays the lowering's
          // per-site business. Star and namespace re-exports and package
          // specifiers keep the fence.
          if (
            canonicalBuiltinModule(fromSpec) !== null &&
            stmt.exportClause !== undefined &&
            ts.isNamedExports(stmt.exportClause)
          ) {
            continue;
          }
          // NAMED re-exports from an INSTALLED npm package (`export
          // { isUrl } from "url-or-path"` — the pattern's universal facade,
          // `export { visitorKeys as default } from "@glimmer/syntax"`):
          // import-plus-export plumbing. collectNpmImports registers the
          // island load at this statement's position in the exporter's
          // init and keys each binding by the same aliased symbol a
          // direct import would, so consumer reads resolve identically
          // through the alias chain. Star re-exports and unresolvable
          // specifiers keep the fence (no member list to bind / nothing
          // installed to load).
          if (
            stmt.exportClause !== undefined &&
            ts.isNamedExports(stmt.exportClause) &&
            !fromSpec.startsWith("#") &&
            resolveNpmImport7(sf.fileName, fromSpec) !== null
          ) {
            continue;
          }
          diags.push(unsupportedDiag("SC1014", locOf7(stmt), "re-exports from packages or builtin modules"));
          continue;
        }
        const reDep = projReSpec
          ? (() => {
              const p = resolveProjectImport(sf.fileName, fromSpec);
              return p !== null ? (program.getSourceFile(p) ?? null) : null;
            })()
          : resolveImport7(program, sf, fromSpec);
        // `export * as ns from "./m"` re-exports the module NAMESPACE
        // object under a name: importers' `x.ns.member` reads resolve
        // statically through the same alias machinery as `import * as ns`
        // (moduleNsSymbolOf follows the chain to the module symbol), so a
        // RESOLVED user module lowers; everything else keeps the fence —
        // there is no namespace object to materialize.
        if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause)) {
          if (reDep === null || reDep.fileName.endsWith(".json") || isCjsJsFile7(reDep)) {
            diags.push(unsupportedDiag("SC1013", locOf7(stmt), "namespace re-exports (export * as ns) of this module form"));
            continue;
          }
        }
        if (reDep && !reDep.fileName.endsWith(".json")) {
          deps.push({ dep: reDep, stmt });
          depPositions.get(sf)!.push({ dep: reDep, pos: stmt.getStart(sf) });
        }
        continue;
      }
      if (!ts.isImportDeclaration(stmt)) continue;
      if (erasedTypeOnlyImport(stmt)) continue;

      // Import-like nodes whose specifier the parse could not shape into a
      // string literal — the jsdoc `/** @import x = require(...) */`
      // materialization and `import defer type * as ns` both arrive here
      // with no specifier text. Neither is a runtime module edge (both are
      // type-only forms), and where the form is malformed TS the SC0001
      // passthrough above already names it — never a crash here.
      const specNode: ts.Expression | undefined = stmt.moduleSpecifier;
      if (specNode === undefined || !ts.isStringLiteral(specNode)) continue;
      const spec = specNode.text;
      const isRelative = isRelativeSpecifier(spec);
      const isBare = !isRelative && !ambientModules.has(spec);
      // --npm-static: an opted-in package importing node:module admits
      // for PROGRAM code (per-member fences, divergence 370) but marks
      // the PACKAGE an offender — createRequire's static story covers
      // only literal-specifier requires, and bundler banners (esbuild's
      // __createRequire(import.meta.url) prologue) feed the returned
      // require COMPUTED specifiers at module INIT, so a static compile
      // would fence at load where the island runs the package as shipped.
      if (canonicalBuiltinModule(spec) === "module") {
        const pkg = npmStaticPackageOfPath(sf.fileName);
        if (pkg !== null) {
          reportNpmStaticOffender(pkg, "it imports node:module (bundler banners drive createRequire's require with computed specifiers; the island serves the package)");
        }
      }
      // An import edge Node's own resolution refuses BEFORE any module
      // evaluates: recorded as a startup-crash candidate (the Node-order
      // walk below picks the first one Node would report; the program
      // compiles to exactly that crash — buildMain) with a compile-fence
      // fallback for candidates the entry never reaches. The bindings of a
      // refused edge never link, so every clause fence below is skipped —
      // their uses meet the lowering's own fences if the code demands
      // values from them.
      const refuse = (
        message: string,
        className: StartupCrash["className"],
        fallbackFeature: string,
      ): void => {
        refusals.get(sf)!.push({
          crash: { message, className, loc: locOf7(stmt) },
          fallback: unsupportedDiag("SC1010", locOf7(stmt), fallbackFeature),
          pos: stmt.getStart(sf),
        });
      };
      // "#" specifiers can never name an npm package — they are the
      // imports-field family, resolved below.
      const npm = isBare && !spec.startsWith("#") ? resolveNpmImport7(sf.fileName, spec) : null;
      if (npm && isNodeTypesPath(npm.typesFile)) {
        if (processModuleAliasImport7(spec, stmt.importClause)) continue;
        diags.push(unsupportedDiag("SC1010", locOf7(stmt), unsupportedModuleFeatureOf(spec)));
        continue;
      }
      // --npm-static: an opted-in package's import is a PROGRAM-MODULE
      // edge — its resolution (types stripped) answered the shipped JS,
      // which allowJs + maxNodeModuleJsDepth pulled into the program, so
      // the entry joins the module order like any user module and the
      // clause fences below apply to it as to program JS. A miss (the
      // resolution still answers declarations, or the file never joined
      // the program) marks the package an OFFENDER: the frontend's
      // fallback loop rebuilds without it and the import islands as ever.
      let npmStaticDep: ts.SourceFile | null = null;
      if (npm !== null) {
        if (isNpmStaticPackage(npm.packageName)) {
          npmStaticDep = npmStaticProgramDep(program, npm.packageName, npm.typesFile);
          if (npmStaticDep === null) continue;
        } else {
          // Types resolved, but Node's RUNTIME resolution can still refuse
          // the edge (a types-only package whose exports target ships no JS,
          // most commonly): that program is Node's startup crash, not an
          // island candidate — there is nothing to execute anywhere.
          const refusal = probeNodeImportRefusal(sf.fileName, spec);
          if (refusal !== null) {
            refuse(refusal.message, "%Error", `the '${spec}' package (its runtime resolution fails: ${refusal.message})`);
          }
          continue;
        }
      }
      // PROJECT imports: package.json-mediated specifiers that resolve to
      // the program's own sources — `#alias` (the imports field) and
      // self-name references (the nearest package.json's name through its
      // exports). A source answer is an ordinary user-module edge, exactly
      // like a relative import (the checker resolved the bindings the same
      // way); a refused resolution is Node's startup crash with Node's
      // exact message; what keeps a compile fence: the unsupported
      // builtin and the types-only resolution (Node-hostable or ambiguous
      // — scriptc's own limitations, named as such).
      let projDep: ts.SourceFile | null = null;
      if (isBare && npmStaticDep === null) {
        const resolved = resolveProjectImport(sf.fileName, spec);
        projDep = resolved !== null ? (program.getSourceFile(resolved) ?? null) : null;
        /* "Only type declarations" has to mean the IMPLEMENTATION IS ABSENT,
         * not merely that the resolution landed on a `.d.ts`. A declaration
         * with its `.js` twin in the program is a module with both halves:
         * declTwinOf puts the twin into module order ahead of its
         * declaration, and lowering reads the values out of it — the shape
         * zapo-js's own `spec/proto/index.js` has always taken.
         *
         * The distinction only became reachable when mapEntryToSource began
         * mapping an authored-JavaScript package to the `.d.ts` beside the
         * file it publishes: every value @vinikjkkj/wa-wam exports refused
         * here with "there is no runtime implementation to compile" while
         * its 28,725-line implementation sat in the program as a root.
         *
         * The twin is looked up in the PROGRAM, not on disk, so this relaxes
         * nothing on its own: a `.d.ts` whose sibling was never loaded still
         * has no compiled implementation and still refuses, with the same
         * message. */
        if (projDep !== null && projDep.isDeclarationFile && declTwinOf(program, projDep) === undefined) {
          diags.push(
            unsupportedDiag(
              "SC1010",
              locOf7(stmt),
              `the '${spec}' import (it resolves only to type declarations — there is no runtime implementation to compile)`,
            ),
          );
          continue;
        }
        if (projDep === null) {
          const nodeBuiltin = spec.startsWith("node:") || nodeBuiltinNames.has(spec);
          if (nodeBuiltin) {
            // The process-module alias reaches this arm, not the npm one
            // above: nothing named "process" is INSTALLED, so the npm
            // resolution answers nothing and the bare name is judged here
            // against Node's builtin list. Same admission, both arms.
            if (processModuleAliasImport7(spec, stmt.importClause)) continue;
            diags.push(unsupportedDiag("SC1010", locOf7(stmt), unsupportedModuleFeatureOf(spec)));
            continue;
          }
          if (spec === "#") {
            refuse(
              `Invalid module "#" is not a valid internal imports specifier name imported from ${sf.fileName}`,
              "%TypeError",
              `the '#' import (Node rejects the bare '#' specifier as invalid)`,
            );
            continue;
          }
          if (spec.startsWith("#")) {
            const pkgJson = nearestPkgJsonPath(sf.fileName);
            refuse(
              `Package import specifier "${spec}" is not defined${pkgJson !== null ? ` in package ${pkgJson}` : ""} imported from ${sf.fileName}`,
              "%TypeError",
              `the '${spec}' import (no package.json imports-field entry maps it)`,
            );
            continue;
          }
          const refusal = probeNodeImportRefusal(sf.fileName, spec);
          if (refusal !== null) {
            const ambientNote = ambientDeclared(spec)
              ? `the '${spec}' module (it exists only as an ambient 'declare module' type surface — there is no runtime module to import)`
              : `the '${spec}' package (nothing installed resolves it)`;
            refuse(refusal.message, "%Error", ambientNote);
            continue;
          }
          // Runtime-resolvable (or a shape the probe stays conservative
          // about) with no compilable types answer: scriptc's fence.
          diags.push(
            unsupportedDiag(
              "SC1010",
              locOf7(stmt),
              ambientDeclared(spec)
                ? `the '${spec}' module (it exists only as an ambient 'declare module' type surface — there is no runtime module to import)`
                : `the '${spec}' package (nothing installed resolves it)`,
            ),
          );
          continue;
        }
      }
      const clause = stmt.importClause;
      const dep = isRelative ? resolveImport7(program, sf, spec) : (npmStaticDep ?? projDep);
      const isJson = dep !== null && dep.fileName.endsWith(".json");
      // SELF-imports: the bindings alias this module's OWN declarations,
      // so a TOP-LEVEL read lexically above the aliased declaration is
      // Node's TDZ ReferenceError at runtime (exactly what tsc's TS2448
      // refuses for the DIRECT spelling — imports are exempt from that
      // check, so the fence restores the same bar). Hoisted function
      // aliases initialize at link and read fine anywhere; reads inside
      // function bodies keep the direct spelling's existing policy.
      if (dep === sf && clause !== undefined) {
        selfImportTdzFences7(program, sf, clause, diags);
      }
      if (clause) {
        // Default imports of SUPPORTED builtins pass in JS and TS alike,
        // whatever the module/interop settings: Node's default export of a
        // CJS builtin IS the module object, so the binding exposes exactly
        // the namespace-import surface and the lowering keys the same
        // tables (builtinNamespaceModuleOf's default-import twin). Under
        // esModuleInterop off, the zapo-js spelling `import http from
        // 'node:http'` was the refusal that stopped the pg driver build.
        const defaultOk =
          canonicalBuiltinModule(spec) !== null ||
          // better-sqlite3's module object IS its Database constructor
          // (`module.exports = createDatabase(...)`), so the default
          // import is not merely legal there — it is the ONLY spelling
          // the package documents, and the shipped declarations export
          // exactly that. The callable-module-object row above under a
          // different name.
          spec === "better-sqlite3" ||
          /* @roamhq/wrtc, the callable-module-object row again. Its
           * default export IS the module object carrying the
           * constructors, `new wrtc.RTCPeerConnection(...)` is the only
           * spelling the package documents, and it is what zapo writes
           * at WaSctpRelay.ts:5. The shipped ambient module declares
           * exactly that default. */
          spec === "@roamhq/wrtc";
        if (clause.name && !isJson && dep === null && !defaultOk) {
          diags.push(unsupportedDiag("SC1012", locOf7(clause.name)));
        }
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings) && isJson) {
          diags.push(
            unsupportedDiag(
              "SC1012",
              locOf7(clause.namedBindings),
              "named imports from JSON modules",
            ),
          );
        }
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          // `import * as ns from "./m"` of a RESOLVED user module lowers:
          // ns.member accesses resolve statically through the checker to
          // the exporter's own registrations (lower-namespaces.ts's
          // module-namespace paths); the ns OBJECT as a first-class value
          // fences per site. What keeps a fence here: JSON modules (their
          // namespace object has no static story — default imports bake
          // the data), CommonJS JS modules (Node builds their namespace
          // from its lexer's static analysis, a different surface),
          // and unresolved specifiers. Supported builtins pass through as
          // before (their namespace members are the declared surface).
          if (isJson) {
            diags.push(unsupportedDiag("SC1013", locOf7(clause.namedBindings), "namespace imports of JSON modules"));
          } else if (dep !== null && isCjsJsFile7(cjsRuntimeOf7(program, dep))) {
            // A CJS namespace binding whose every use is a bare expression
            // statement (`cjs;` — the corpus's "the import linked"
            // assertion) carries no surface question: the statement lowers
            // to Node's no-op, the module still evaluates through its
            // ordinary init edge, and no member is ever read through the
            // lexer facade (self-imports of a CJS module included — the
            // partially-built exports are never observed). Any OTHER use
            // keeps the fence.
            if (!nsBindingUsesAreBareStatements7(program, sf, clause.namedBindings.name)) {
              diags.push(unsupportedDiag("SC1013", locOf7(clause.namedBindings), "namespace imports of CommonJS modules"));
            }
          } else if (dep === null && !(!isRelative && ambientModules.has(spec))) {
            diags.push(unsupportedDiag("SC1013", locOf7(clause.namedBindings)));
          }
        }
      }
      if (dep && !isJson) {
        deps.push({ dep, stmt });
        depPositions.get(sf)!.push({ dep, pos: stmt.getStart(sf) });
      }
    }
    if (isJsSourceFileName(sf.fileName)) {
      const stmts = sf.statements;
      const hoistedFns = new Set<string>();
      for (const s of stmts) {
        if (ts.isFunctionDeclaration(s) && s.name !== undefined) hoistedFns.add(s.name.text);
      }
      const definedProps = new Set<string>();
      const preamble = new Set<ts.Statement>();
      let firstRunnable = -1;
      stmts.forEach((s, i) => {
        if (exportsPreambleStmt7(s, hoistedFns, definedProps)) {
          preamble.add(s);
          return;
        }
        if (firstRunnable < 0 && !purePrefixStmt7(s)) firstRunnable = i;
      });
      // Statements after one that throws MODULE_NOT_FOUND every time it runs
      // never execute (require-throws.ts), and the modules their requires
      // would load are never loaded: the lowering does not lower them, so the
      // graph does not follow them.
      const throwCtx: RequireThrowCtx = {
        program,
        depOf: (from, spec) =>
          isRelativeSpecifier(spec)
            ? resolveImport7(program, from, spec)
            : (npmStaticDepSf7(program, from, spec) ?? resolveProjectImportSf7(program, from, spec)),
      };
      const deadStmts = new Set<ts.Node>(deadTopLevelStatements(throwCtx, sf));
      for (let k = 0; k < stmts.length; k++) {
        const stmt = stmts[k]!;
        if (deadStmts.has(stmt)) continue;
        for (const req of requiresOf7(stmt)) {
          const loc = { file: sf.fileName, start: req.node.getStart(sf), end: req.node.getEnd() };
          if (req.decl && ts.isArrayBindingPattern(req.decl.name)) {
            diags.push(unsupportedDiag("SC1012", loc, "array-destructuring require() bindings"));
            continue;
          }
          if (req.decl && ts.isObjectBindingPattern(req.decl.name)) {
            const bad = req.decl.name.elements.find(
              (e) => e.name === undefined || !ts.isIdentifier(e.name) || e.initializer !== undefined || e.dotDotDotToken !== undefined,
            );
            if (bad) {
              diags.push(
                unsupportedDiag("SC1012", loc, "require() destructuring with defaults, rest, or nested patterns"),
              );
              continue;
            }
          }
          const isRelative = isRelativeSpecifier(req.spec);
          let dep: ts.SourceFile | null = null;
          if (!isRelative) {
            // --npm-static: a require() of an OPTED-IN package is a
            // program-module edge exactly like the import-declaration
            // form above (bundle dists require their workspace siblings —
            // the same resolution, the same offender discipline on a
            // miss).
            const npmReq = !req.spec.startsWith("#") ? resolveNpmImport7(sf.fileName, req.spec) : null;
            if (npmReq !== null && isNpmStaticPackage(npmReq.packageName)) {
              dep = npmStaticProgramDep(program, npmReq.packageName, npmReq.typesFile);
              if (dep === null) continue; // offender recorded — the fallback loop reloads
            } else if (resolveProjectImportSf7(program, sf, req.spec) !== null) {
              /* A PROJECT import reached through require().
               *
               * The import-declaration branch above has consulted
               * resolveProjectImport since provenance existed, so
               * `import x from 'pkg'` of a mapped package is an ordinary
               * user-module edge. The require() branch never did, and the two
               * answers disagreed for the same specifier in the same program:
               * the ESM spelling compiled, the CommonJS spelling fenced
               * `the 'pkg' module is not supported yet`.
               *
               * It is the AUTHORED-JavaScript lane that makes the asymmetry
               * load-bearing rather than cosmetic. A package mapped through
               * that lane is CommonJS -- every edge it has to its own
               * dependencies is a require() -- so for such a package the
               * branch that was taught provenance is the one it never uses.
               * Measured on mysql2@3.24.5: seven installed packages, every one
               * of them resolvable, all refused at thirteen sites.
               *
               * resolveProjectImportSf7 is the same resolution the import
               * branch takes, GUARD INCLUDED: a `.d.ts` whose implementation
               * twin is not in the program still answers null, so a
               * declaration with no body to compile keeps the refusal it has
               * today rather than becoming a body-less module edge. Nothing
               * that resolved to null before resolves to a dep now. */
              dep = resolveProjectImportSf7(program, sf, req.spec);
            } else {
              if (
                canonicalBuiltinModule(req.spec) === null &&
                !processModuleAliasRequire7(req.spec, req.decl)
              ) {
                // A binding-less require of a package NOTHING resolves:
                // Node throws MODULE_NOT_FOUND at the require site — the
                // lowering compiles exactly that catchable throw (the
                // optional-dependency try/require pattern), so no fence.
                //
                // A BINDING form is the same throw. The binding was said
                // to keep the fence because "its downstream reads would
                // need the module that never loads" — but there are no
                // downstream reads: the require THROWS, so nothing after
                // it in that path runs, and Node's own answer to
                // `const m = require("nope")` is the identical
                // MODULE_NOT_FOUND at the identical position. The
                // declaration takes the ordinary variable path
                // (lower-stmts skips its require arm for exactly this
                // specifier) and its initializer compiles to the throw.
                if (probeNodeRequireRefusal(sf.fileName, req.spec) === null) {
                  diags.push(unsupportedDiag("SC1010", loc, unsupportedModuleFeatureOf(req.spec)));
                }
              }
              continue;
            }
          } else {
            dep = resolveImport7(program, sf, req.spec);
          }
          if (dep && dep.fileName.endsWith(".json")) {
            // A JSON require BAKES at compile time (collectJsonRequires), the
            // same as the ESM default import — both forms hand back the parsed
            // document, and neither has a body to import from. Only a form the
            // bake cannot reach keeps the fence: a non-literal specifier, or a
            // binding that is neither an identifier nor an object pattern.
            if (!jsonRequireBakeable(stmt)) {
              diags.push(unsupportedDiag("SC1012", loc, "require() of JSON modules"));
            }
            continue;
          }
          const tdzName =
            firstRunnable >= 0 && firstRunnable < k && req.decl
              ? requireTdzRisk7(program, sf, k, req.decl, preamble)
              : null;
          if (tdzName !== null) {
            diags.push(
              unsupportedDiag(
                "SC1013",
                loc,
                `require() below code that can reach its binding '${tdzName}' (Node initializes the binding AT the require and throws ReferenceError on any earlier access, which is not modeled — move the require above the code that can run first)`,
              ),
            );
            continue;
          }
          if (dep) deps.push({ dep, req: { decl: req.decl, node: req.node } });
        }
      }
      if (!ts.isExternalModule(sf)) {
        for (const call of nestedBareRequiresOf7(sf)) {
          if (deadStmts.size > 0) {
            let top: ts.Node = call;
            while (top.parent !== undefined && !ts.isSourceFile(top.parent)) top = top.parent;
            if (deadStmts.has(top)) continue;
          }
          const spec = requireSpecOf7(call)!;
          const loc = { file: sf.fileName, start: call.getStart(sf), end: call.getEnd() };
          if (!isRelativeSpecifier(spec)) {
            // --npm-static: opted-in packages ride the program-module edge
            // (the statement-level require branch above).
            const npmReq = !spec.startsWith("#") ? resolveNpmImport7(sf.fileName, spec) : null;
            if (npmReq !== null && isNpmStaticPackage(npmReq.packageName)) {
              const nDep = npmStaticProgramDep(program, npmReq.packageName, npmReq.typesFile);
              if (nDep !== null) deps.push({ dep: nDep });
              continue;
            }
            // A PROJECT import (a provenance-mapped package) read below the top
            // level: the same program-module edge the statement-level form takes.
            const projDep = resolveProjectImportSf7(program, sf, spec);
            if (projDep !== null) {
              deps.push({ dep: projDep });
              continue;
            }
            if (canonicalBuiltinModule(spec) === null && !processModuleAliasRequire7(spec, null)) {
              // Binding-less by construction — same require-site throw
              // channel as the statement-level form above.
              if (probeNodeRequireRefusal(sf.fileName, spec) === null) {
                diags.push(unsupportedDiag("SC1010", loc, unsupportedModuleFeatureOf(spec)));
              }
            }
            continue;
          }
          const dep = resolveImport7(program, sf, spec);
          if (dep && dep.fileName.endsWith(".json")) {
            // A JSON require below the top level (iconv-lite's lazy tables)
            // bakes as a value read (collectNestedJsonRequires): a literal
            // specifier, so the document is known at build time.
            continue;
          }
          if (dep) deps.push({ dep });
        }
      }
    }
  }

  // Node's evaluation order: depth-first postorder from the entry, each
  // module once, back-edges answered from the cache (a module already
  // evaluating is skipped) — which the guarded %init calls reproduce
  // exactly. Cycles are admitted only where Node's partially-initialized
  // semantics are UNOBSERVABLE (JS's partial-initialization is otherwise a
  // silent-misbehavior trap, so SC1016 stays for the rest):
  //  - a DIRECT SELF-IMPORT (the package self-name reference resolving to
  //    the importing module itself — Node's self-reference rule): the
  //    imported bindings alias the module's OWN top-level bindings with
  //    identical timing, evaluation happens once — always benign;
  //  - a back edge the shared admission engine (makeCycleAdmission)
  //    clears: the cheap per-edge rule (nothing binds, or only namespace
  //    objects bound to bare-statement uses — no read can hit TDZ or a
  //    stale slot) or the DECLARATION-ONLY INIT WINDOW analysis (the
  //    benign-cycle admission block: every module of the cycle's
  //    strongly-connected component has an inert top level and the
  //    closing edge's bindings are used only in deferred positions, so no
  //    read can execute before every member initialized).
  /* A DECLARATION module's edges are its IMPLEMENTATION TWIN's edges.
   *
   * `edges` is keyed by userFile, and a `.d.ts` is never one — it has no
   * statements to walk and no runtime behaviour of its own. The twin DOES:
   * checkPreflight splices it into moduleOrder right ahead of its
   * declaration (declTwinOf), so the twin's top level is LOWERED and its
   * requires/imports run at startup. Until this line the walk asked the
   * declaration for its dependencies, got nothing, and stopped — so every
   * module reachable ONLY through a twin was in the PROGRAM and absent from
   * the MODULE ORDER, i.e. never lowered.
   *
   * Measured on the real zapo-rest entry under --provenance-sources: mysql2 maps to its attested
   * `promise.d.ts`, whose twin `promise.js` acquires its whole package in
   * sixteen `const X = require('./lib/...')` statements. Of mysql2's 92
   * attested `lib/` files in the program, exactly ONE had a statsByFile key
   * — the twin itself — and every reference in it to one of those bindings
   * refused with "a binding form with no lowering", because the module that
   * registers the binding had never been lowered. The refusal was correct;
   * the graph was short one edge.
   *
   * It is the same edge list, read through one indirection — not a new
   * kind of edge — so the cycle admission reads it too (its contract is
   * that `edgesOf` answers the same edges for the same file every time),
   * and the twin lands ahead of its declaration exactly as before. A
   * declaration with no compiled twin answers the empty list it always
   * did. */
  const edgesOf = (sf: ts.SourceFile): readonly CycleEdge[] => {
    const own = edges.get(sf);
    if (own !== undefined) return own;
    const twin = declTwinOf(program, sf);
    return twin !== undefined ? edges.get(twin) ?? [] : [];
  };
  const cycleAdmissionReason = makeCycleAdmission(program, edgesOf);
  const order: ts.SourceFile[] = [];
  const state = new Map<ts.SourceFile, "visiting" | "done">();
  const stack: string[] = [];
  /** The same live path as `stack`, as SourceFiles — the cycle admission
   * reads it to find which cluster member the walk entered through. */
  const sfStack: ts.SourceFile[] = [];
  const visit = (sf: ts.SourceFile): void => {
    state.set(sf, "visiting");
    stack.push(sf.fileName);
    sfStack.push(sf);
    for (const e of edgesOf(sf)) {
      if (e.dep === sf) continue; // self-import: a Node cache hit, not a cycle
      const s = state.get(e.dep);
      if (s === "done") continue;
      if (s === "visiting") {
        // A back-edge: Node answers it from the cache (the module is
        // already evaluating) — benign exactly when nothing can observe
        // the partial initialization through this edge's bindings, by the
        // cheap per-edge rule or the declaration-only init window rule.
        const reason = cycleAdmissionReason(sf, e, sfStack, (f) => state.get(f) === "done");
        if (reason !== null) {
          const cycleStart = stack.indexOf(e.dep.fileName);
          const cycle = [...stack.slice(cycleStart), e.dep.fileName].join(" → ");
          diags.push(
            unsupportedDiag(
              "SC1016",
              { file: e.dep.fileName, start: 0, end: 0 },
              `circular imports (${cycle}; ${reason})`,
            ),
          );
        }
        continue;
      }
      visit(e.dep);
    }
    stack.pop();
    sfStack.pop();
    state.set(sf, "done");
    order.push(sf);
  };
  visit(entry);

  // Dynamic `import()` of an opted-in --npm-static package (the
  // optional-dependency shape — `const WS = 'ws'; await import(WS)`): the
  // package is a PROGRAM-MODULE dependency reached only at the import()
  // site, so no static edge above ever walked it. Its subgraph joins the
  // order here — same edges map, same cycle admission — spliced BEFORE
  // the entry (which stays last). Nothing calls the appended modules'
  // %init at startup; the import() site's lowering runs the guarded init.
  if (npmStaticActive() || provenanceSourcesActive()) {
    const checker = program.getTypeChecker();
    const dynDeps: ts.SourceFile[] = [];
    for (const sf of userFiles) {
      ts.walkPreorder(sf, (n) => {
        if (
          ts.isCallExpression(n) &&
          n.expression.kind === ts.SyntaxKind.ImportKeyword &&
          n.arguments[0] !== undefined
        ) {
          const spec = dynamicImportSpecOf(checker, n.arguments[0]);
          if (
            spec !== null &&
            !isRelativeSpecifier(spec) &&
            !spec.startsWith("#") &&
            !spec.startsWith("node:")
          ) {
            const npm = resolveNpmImport7(sf.fileName, spec);
            if (npm !== null && isNpmStaticPackage(npm.packageName)) {
              const dep = npmStaticProgramDep(program, npm.packageName, npm.typesFile);
              if (dep !== null && state.get(dep) === undefined && !dynDeps.includes(dep)) {
                dynDeps.push(dep);
              }
            }
            // --provenance-sources: a registered specifier reached ONLY through
            // import() (zapo's `await import('@zapo-js/store-mysql')`) has no static
            // edge either, so its subgraph (and every declaration twin it names:
            // mysql2/promise.d.ts -> promise.js) never entered the module order and
            // each call into it refused "ships only a declaration file".
            if (provenanceSourcesActive() && isProvenanceSpecifier(spec)) {
              const dep = resolveProjectImportSf7(program, sf, spec);
              if (dep !== null && state.get(dep) === undefined && !dynDeps.includes(dep)) {
                dynDeps.push(dep);
              }
            }
          }
        }
        return undefined;
      });
    }
    if (dynDeps.length > 0) {
      const before = order.length; // entry sits at before-1
      for (const dep of dynDeps) if (state.get(dep) === undefined) visit(dep);
      const added = order.splice(before);
      order.splice(before - 1, 0, ...added);
    }
  }

  // The startup crash Node's RESOLUTION phase reports: modules resolve
  // their request specifiers in source order, children linking depth-first
  // as each resolves (ModuleJob.syncLink) — a preorder walk over the
  // resolved edges, statement-interleaved, so the first refusal found here
  // is the one Node reports. Refusal candidates in modules the entry never
  // reaches keep their compile-fence fallback instead (Node never resolves
  // them). A found resolution crash wins over the CJS link check below:
  // Node's fetch/resolve phase runs before instantiate.
  let resolveCrash: StartupCrash | null = null;
  {
    const seen = new Set<ts.SourceFile>();
    const walk = (sf: ts.SourceFile): StartupCrash | null => {
      if (seen.has(sf)) return null;
      seen.add(sf);
      const steps: { pos: number; dep?: ts.SourceFile; crash?: StartupCrash }[] = [
        ...(depPositions.get(sf) ?? []),
        ...(refusals.get(sf) ?? []).map((r) => ({ pos: r.pos, crash: r.crash })),
      ].sort((a, b) => a.pos - b.pos);
      for (const step of steps) {
        if (step.crash !== undefined) return step.crash;
        if (step.dep !== undefined && step.dep !== sf) {
          const hit = walk(step.dep);
          if (hit !== null) return hit;
        }
      }
      return null;
    };
    resolveCrash = walk(entry);
    // The crash channel engages only for programs that OTHERWISE pass
    // preflight: when any other diagnostic already fails the build, every
    // refusal keeps its compile-fence fallback instead — the report names
    // each import's story rather than silently dropping edges whose crash
    // will never compile. (No reachable refusal → same: fallbacks only.)
    if (resolveCrash === null || diags.length > 0) {
      resolveCrash = null;
      for (const cands of refusals.values()) {
        for (const c of cands) diags.push(c.fallback);
      }
    }
  }

  const linkCrash = resolveCrash !== null ? null : cjsNamedImportLinkCheck(program, entry, order, diags);

  return { diags, moduleOrder: order, startupCrash: resolveCrash ?? linkCrash };
}

/* ── the CJS named-import link check ─────────────────────────────────────
 * Node builds a CommonJS module's ESM facade from its LEXER (cjs-lexer.ts
 * mirrors it), never from execution — so a named import the checker binds
 * happily can still fail Node's instantiate phase with a SyntaxError,
 * thrown before ANY module in the graph evaluates. The checker's word is
 * NOT Node's word exactly here, and shipping the checker's answer is the
 * silent-divergence trap (`module.exports = { a: 7 }` served `a` where
 * Node refuses the program). This walk asks Node's question at compile
 * time, in Node's exact ORDER, and answers with Node's exact message. */

interface BadCjsImport {
  /** The export name requested from the CJS module. */
  exportName: string;
  /** The import specifier as written. */
  spec: string;
  /** The failing name token (`a` in `import { a }` / `export { a } from`,
   * the PROPERTY name in the aliased forms). */
  nameNode: ts.Node;
  sf: ts.SourceFile;
}

/** Walks the entry's ESM instantiate graph exactly as V8 does — children
 * in request order, each module's own imports checked AFTER its children
 * (postorder), regular imports sorted by LOCAL name (code units), then
 * `export ... from` re-exports in source order — and answers the first
 * named import of a lexer-INVISIBLE CommonJS export as Node's link-time
 * SyntaxError (the caller compiles the program to that startup crash).
 * ESM modules OUTSIDE the instantiate graph (reached only through
 * require() of an ES module from CommonJS) instantiate mid-evaluation in
 * Node, where the SyntaxError interleaves with output already produced —
 * not modeled: those get a pointed fence instead. */
/** The file whose MODULE FORMAT a namespace import has to answer to: a
 * declaration file answers for its compiled twin, everything else for
 * itself.
 *
 * `import * as ns from 'pkg'` on a CommonJS module is refused, because Node
 * builds that namespace from its lexer's static analysis and the surface is
 * a different one. The test asked `isCjsJsFile` of the RESOLUTION, and a
 * provenance-mapped package resolves to `index.d.ts` -- an ES-module
 * declaration surface -- while the `index.js` beside it, the file Node
 * actually evaluates, is `module.exports = {...}`. So the CJS namespace
 * import walked past its own fence and was refused much later, by the
 * generic namespace-as-value fence in lower-namespaces.ts, whose advice is
 * "access 'ns' members directly: ns.<member>" -- which is what the program
 * was already doing. A fence whose advice restates what the source does
 * cannot be followed.
 *
 * Same shape as the types-only fence one screen up, and for the same
 * reason: a declaration file is a claim about a module, and every question
 * about what the module DOES has to be asked of the twin. */
function cjsRuntimeOf7(program: ts.Program, dep: ts.SourceFile): ts.SourceFile {
  if (!dep.isDeclarationFile) return dep;
  return declTwinOf(program, dep) ?? dep;
}

function cjsNamedImportLinkCheck(
  program: ts.Program,
  entry: ts.SourceFile,
  moduleOrder: ts.SourceFile[],
  diags: ScrDiagnostic[],
): StartupCrash | null {
  const lexMemo = new Map<ts.SourceFile, Set<string>>();
  const isRelative = isRelativeSpecifier;
  // Relative specifiers resolve as ever; PROJECT imports (#alias/self-name
  // — the same package.json-mediated edges preflight admits) join them so
  // a named import THROUGH one of a CommonJS module keeps Node's lexer
  // check. Builtin/npm targets contribute nothing here — except opted-in
  // --npm-static packages, whose CJS entries face Node's lexer exactly
  // like program CJS files (their JS IS the program now).
  const resolveEdge = (from: ts.SourceFile, spec: string): ts.SourceFile | null => {
    if (isRelative(spec)) return resolveImport7(program, from, spec);
    const npmStatic = npmStaticDepSf7(program, from, spec);
    if (npmStatic !== null) return npmStatic;
    const p = resolveProjectImport(from.fileName, spec);
    return p !== null ? (program.getSourceFile(p) ?? null) : null;
  };
  // Reexport targets union in only when they resolve to CommonJS program
  // files (Node's cjsPreparseModuleExports rule).
  const resolveCjsDep = (from: ts.SourceFile, spec: string): ts.SourceFile | null => {
    const dep = resolveEdge(from, spec);
    return dep !== null && isCjsJsFile7(dep) ? dep : null;
  };
  const visible = (dep: ts.SourceFile, name: string): boolean =>
    // `default` is the module.exports binding itself — always provided.
    // (cjs-lexer.ts lexes SOURCE TEXT — only strings cross into the
    // typescript5 island; the SourceFile is just the memo/resolve handle.)
    name === "default" || cjsLexerVisibleNames(dep, (d) => d.text, resolveCjsDep, lexMemo).has(name);

  /** The statement's resolved LOCAL CommonJS dependency, when it is an
   * import/re-export from one. */
  const cjsDepOf = (sf: ts.SourceFile, spec: string): ts.SourceFile | null => {
    const dep = resolveEdge(sf, spec);
    return dep !== null && isCjsJsFile7(dep) ? dep : null;
  };

  /** The first lexer-invisible CJS name request of ONE module, in V8's
   * check order: all regular named imports sorted by local binding name,
   * then `export { x } from` elements in source order. */
  const firstInvisibleOf = (sf: ts.SourceFile): BadCjsImport | null => {
    /* A declaration file is never evaluated, so no import in it is a link
     * Node performs: the implementation twin's own requires are the runtime
     * edges (ioredis built/errors/*.d.ts name `{ RedisError }` from the
     * lexer-opaque redis-errors; built/errors/*.js read it off the require
     * binding). */
    if (sf.isDeclarationFile) return null;
    const entries: { local: string; exportName: string; nameNode: ts.Node; spec: string; dep: ts.SourceFile }[] = [];
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || stmt.moduleSpecifier === undefined || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const clause = stmt.importClause;
      if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
      const spec = stmt.moduleSpecifier.text;
      const dep = cjsDepOf(sf, spec);
      if (dep === null) continue;
      for (const e of clause.namedBindings.elements) {
        if (e.isTypeOnly || elidedBinding7(sf, e.name.text)) continue;
        const nameNode = e.propertyName ?? e.name;
        entries.push({ local: e.name.text, exportName: nameNode.text, nameNode, spec, dep });
      }
    }
    entries.sort((a, b) => (a.local < b.local ? -1 : a.local > b.local ? 1 : 0));
    for (const e of entries) {
      if (visible(e.dep, e.exportName)) continue;
      // A TS `export = x` module: its named members are the properties of
      // the exported value (the tsc CJS emit reads `(0, m_1.name)(...)`).
      // A CJS-run importer reads them as properties; an ESM importer is
      // Node's link-time SyntaxError, refused here at COMPILE time.
      if (isExportEqualsModule(e.dep)) {
        if (isCjsEmitImporter(sf)) continue;
        diags.push(
          unsupportedDiag(
            "SC1013",
            locOf7(e.nameNode),
            `a named import of an 'export =' module from an ES module ('${e.spec}'): Node's ESM link refuses it (import the default and read '${e.exportName}' off it)`,
          ),
        );
        continue;
      }
      return { exportName: e.exportName, spec: e.spec, nameNode: e.nameNode, sf };
    }
    for (const stmt of sf.statements) {
      if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) continue;
      if (stmt.moduleSpecifier === undefined || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue;
      const spec = stmt.moduleSpecifier.text;
      const dep = cjsDepOf(sf, spec);
      if (dep === null) continue;
      for (const e of stmt.exportClause.elements) {
        if (e.isTypeOnly) continue;
        const nameNode = e.propertyName ?? e.name;
        if (!visible(dep, nameNode.text)) return { exportName: nameNode.text, spec, nameNode, sf };
      }
    }
    return null;
  };

  // The instantiate graph: from an ESM entry, every import/re-export
  // request in source order, recursing into ESM dependencies only (CJS
  // and JSON modules are leaves — their own requires never join V8's
  // linking). A CommonJS ENTRY has no instantiate phase at all.
  const visited = new Set<ts.SourceFile>();
  const dfs = (sf: ts.SourceFile): BadCjsImport | null => {
    if (visited.has(sf)) return null;
    visited.add(sf);
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) && !(ts.isExportDeclaration(stmt) && !stmt.isTypeOnly)) continue;
      if (ts.isImportDeclaration(stmt) && stmt.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const specNode = stmt.moduleSpecifier;
      if (specNode === undefined || !ts.isStringLiteral(specNode)) continue;
      const spec = specNode.text;
      const dep = resolveEdge(sf, spec);
      if (dep === null || dep.fileName.endsWith(".json") || !isNodeEsmFile7(dep)) continue;
      const bad = dfs(dep);
      if (bad !== null) return bad;
    }
    return firstInvisibleOf(sf);
  };
  const bad = isNodeEsmFile7(entry) ? dfs(entry) : null;

  // ESM modules only require() reaches: same invisibility, but Node's
  // SyntaxError fires mid-evaluation at the require — a pointed fence
  // instead of a mismodeled crash position.
  for (const sf of moduleOrder) {
    if (!isNodeEsmFile7(sf) || visited.has(sf)) continue;
    const b = firstInvisibleOf(sf);
    if (b !== null) {
      diags.push(
        unsupportedDiag(
          "SC1013",
          locOf7(b.nameNode),
          `a named import of a CommonJS export Node's lexer cannot detect, reached through require() of an ES module (Node throws its SyntaxError mid-evaluation at that require; import the CommonJS module's default and read members off it instead)`,
        ),
      );
    }
  }
  if (bad === null) return null;

  // Node's message: V8's generic missing-export SyntaxError, rewritten to
  // the CommonJS hint form only when the failing SPECIFIER STRING is also
  // one of the ENTRY module's own requests and the entry's resolution of
  // it is CommonJS (module_job.js consults the ROOT job's moduleRequests/
  // commonJsDeps — a deep module's failure keeps the generic wording).
  let flavored = false;
  for (const stmt of entry.statements) {
    if (!ts.isImportDeclaration(stmt) && !(ts.isExportDeclaration(stmt) && !stmt.isTypeOnly)) continue;
    if (ts.isImportDeclaration(stmt) && stmt.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    const specNode = stmt.moduleSpecifier;
    if (specNode === undefined || !ts.isStringLiteral(specNode) || specNode.text !== bad.spec) continue;
    if (cjsDepOf(entry, bad.spec) !== null) {
      flavored = true;
      break;
    }
  }
  const loc = locOf7(bad.nameNode);
  if (!flavored) {
    return { message: `The requested module '${bad.spec}' does not provide an export named '${bad.exportName}'`, className: "%SyntaxError", loc };
  }
  // The destructuring hint: Node regexes the failing name's SOURCE LINE
  // for its brace group (greedy, first `{` to last `}` on the line) and
  // swaps ` as ` for `: ` — reproduced byte for byte, quirks included
  // (multi-line import statements simply lose the hint).
  const text = bad.sf.text;
  const pos = bad.nameNode.getStart(bad.sf);
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineEnd = text.indexOf("\n", pos);
  let line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  const braces = /{.*}/.exec(line);
  const destructuring = braces === null ? null : braces[0].replace(/\s+as\s+/g, ": ");
  return {
    message:
      `Named export '${bad.exportName}' not found. The requested module '${bad.spec}' is a CommonJS module, which may not support all module.exports as named exports.\n` +
      "CommonJS modules can always be imported via the default export, for example using:\n\n" +
      `import pkg from '${bad.spec}';\n` +
      (destructuring !== null ? `const ${destructuring} = pkg;\n` : ""),
    className: "%SyntaxError",
    loc,
  };
}

/* node's builtin-module name list, for the SC1010 wording decision ("the
 * 'fs' module" vs the generic package message) — shared verbatim with the
 * retired 5.9.3 lane's builtinModules use. */
const nodeBuiltinNames: ReadonlySet<string> = new Set(builtinModules);

/* ── the lowering-facing surface ─────────────────────────────────────────
 * A family of world-typed helpers the LOWERING imports (require
 * recognizers, the CJS export-identity analysis, ordered imports,
 * resolution, locations), exported under the names the 5.9.3 program.ts
 * established (the phase-2 port kept every spelling); the world-neutral
 * helpers re-export from shared.ts. */

export {
  ambientDtsPath,
  blobDtsPath,
  canonicalBuiltinModule,
  fallbackDtsPath,
  isNodeTypesPath,
  npmPackageNameOf,
  overridesDtsPath,
  sqliteDtsPath,
  wrtcDtsPath,
  SUPPORTED_BUILTIN_MODULES,
  workspacePackageOfPath,
} from "./shared.js";

export {
  requireSpecOf7 as requireSpecOf,
  isRequireStatement7 as isRequireStatement,
  requiresOf7 as requiresOf,
  isNodeEsmFile7 as isNodeEsmFile,
  resolveImport7 as resolveImport,
  resolveNpmImport7 as resolveNpmImport,
  locOf7 as locOf,
};

/** True for JavaScript source files (.js/.mjs/.cjs) — the files whose
 * types come entirely from inference (checkJs + JSDoc) and whose classes
 * declare fields by constructor assignment. */
export function isJsSourceFile(sf: ts.SourceFile): boolean {
  return isJsSourceFileName(sf.fileName) || isCjsTsFile7(sf);
}

/** `import type …` declarations and named clauses whose every element is
 * `type`-qualified are ERASED by tsc at emit — Node's module graph has no
 * edge there, so module order, cycle detection, init calls, and the
 * startup-refusal probe must not count them either (zod v4's core modules
 * are "cyclic" only through `import type * as ns` namespaces — 27 phantom
 * SC1016 sites against 1 real value-level cycle; and a type-only import
 * of a module Node cannot resolve is NOT a startup crash — Node never
 * resolves it). Originated as the provenance-sources pilot's flag-gated
 * prototype (SCRIPTC_TYPE_ONLY_EDGES), promoted to always-on with the
 * full-suite differential green. Side-effect imports (no clause) stay
 * real edges. In a provenance source tree an unmarked import whose bindings
 * are only named in types erases too (elidedByEmit7). */
function erasedTypeOnlyImport(stmt: ts.ImportDeclaration): boolean {
  const clause = stmt.importClause;
  if (clause === undefined) return false; // side-effect import: a real edge
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  if (
    clause.name === undefined &&
    clause.namedBindings !== undefined &&
    ts.isNamedImports(clause.namedBindings) &&
    clause.namedBindings.elements.length > 0 &&
    clause.namedBindings.elements.every((e) => e.isTypeOnly)
  ) return true;
  return elidedByEmit7(stmt, clause);
}

const elidedImportMemo7 = new WeakMap<ts.ImportDeclaration, boolean>();

/** What runs for a provenance package is its published build, and tsc, esbuild and swc all drop an import none of whose bindings is read as a
 * value (`import { Address4 } from './ipv4'` used in annotations only, which is no cycle in Node). Not under an option that keeps such
 * imports. The user's own sources are not touched: Node's type stripping keeps the statement. Any same-named identifier outside a type counts
 * as a read, so a shadowing name keeps the edge. */
function elidedByEmit7(stmt: ts.ImportDeclaration, clause: ts.ImportClause): boolean {
  let known = elidedImportMemo7.get(stmt);
  if (known !== undefined) return known;
  const sf = stmt.getSourceFile();
  const names = new Set<string>();
  if (clause.name !== undefined) names.add(clause.name.text);
  const bindings = clause.namedBindings;
  if (bindings !== undefined) {
    if (ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
    else for (const el of bindings.elements) if (!el.isTypeOnly) names.add(el.name.text);
  }
  known = names.size > 0 && isProvenanceSourceFile(sf.fileName) && !keepsUnusedImports7(sf.fileName) && !readsAsValue7(sf, names);
  elidedImportMemo7.set(stmt, known);
  return known;
}

/** One binding of an import that stays (`import { Client, ClientOptions } from "pkg"`) in a provenance source, read only in types: what runs is
 * the published build, which cannot name an export the package lacks and still load, so the source's mention of it is no link of Node's. The
 * tsconfig is not asked: it keeps unused values, never a type, and the package's types may not resolve from the source tree. */
function elidedBinding7(sf: ts.SourceFile, name: string): boolean {
  return isProvenanceSourceFile(sf.fileName) && !readsAsValue7(sf, new Set([name]));
}

/** Whether the nearest tsconfig above the file may keep unused imports: it, or a config it extends by a relative path, says so, or it
 * extends one that cannot be read from the source tree (a config package). */
function keepsUnusedImports7(fileName: string): boolean {
  for (let dir = dirname(fileName); ; dir = dirname(dir)) {
    const config = resolve(dir, "tsconfig.json");
    if (existsSync(config)) return configKeepsImports7(config, new Set());
    if (dirname(dir) === dir) return false;
  }
}

function configKeepsImports7(config: string, seen: Set<string>): boolean {
  if (seen.has(config)) return false;
  seen.add(config);
  if (!existsSync(config)) return true;
  const text = readFileSync(config, "utf8");
  if (/"(verbatimModuleSyntax|preserveValueImports)"\s*:\s*true|"importsNotUsedAsValues"\s*:\s*"(preserve|error)"/.test(text)) return true;
  const extended = /"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")/.exec(text);
  if (extended === null) return false;
  return [...extended[1]!.matchAll(/"([^"]*)"/g)].some((m) => {
    const spec = m[1]!;
    if (!spec.startsWith(".")) return true;
    const base = resolve(dirname(config), spec);
    return configKeepsImports7(base.endsWith(".json") ? base : `${base}.json`, seen);
  });
}

function readsAsValue7(sf: ts.SourceFile, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || ts.isImportDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    if (ts.isHeritageClause(n)) {
      // `class X extends B` reads B; `implements` and an interface's `extends` name types.
      if (n.token === ts.SyntaxKind.ExtendsKeyword && !ts.isInterfaceDeclaration(n.parent)) for (const t of n.types) visit(t.expression);
      return;
    }
    if (ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n)) {
      const p = n.parent;
      if (names.has(n.text) && !((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === n)) found = true;
      return;
    }
    n.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return found;
}

/** The re-export twin: `export { type X } from "./m"` with every element
 * `type`-qualified erases at emit exactly like `export type { X } from`
 * (which stmt.isTypeOnly already covers) — no module edge. */
function erasedTypeOnlyReexport(stmt: ts.ExportDeclaration): boolean {
  return (
    stmt.exportClause !== undefined &&
    ts.isNamedExports(stmt.exportClause) &&
    stmt.exportClause.elements.length > 0 &&
    stmt.exportClause.elements.every((e) => e.isTypeOnly)
  );
}

/** A file's import declarations — and value re-exports with a specifier
 * (`export { x } from "./y.js"`, `export * from "./y.js"`), which Node
 * evaluates exactly like imports — in SOURCE ORDER, each with its resolved
 * user-module dependency (null for npm/builtin/JSON specifiers — those are
 * not module-order edges). The per-file %init header (lowerFileInit) uses
 * this to interleave island imports with user-module init calls exactly
 * where Node would evaluate them. CommonJS require statements are
 * deliberately NOT here: Node evaluates a require AT ITS STATEMENT, inline
 * in the module body, so the statement lowering emits their guarded %init
 * calls in place instead of hoisting them. */
export function orderedImportsOf(
  program: ts.Program,
  sf: ts.SourceFile,
): { stmt: ts.Statement; dep: ts.SourceFile | null }[] {
  const out: { stmt: ts.Statement; dep: ts.SourceFile | null }[] = [];
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && (stmt.isTypeOnly || erasedTypeOnlyReexport(stmt) || !stmt.moduleSpecifier)) continue;
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
    if (ts.isImportDeclaration(stmt) && erasedTypeOnlyImport(stmt)) continue;
    if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    const isRelative = isRelativeSpecifier(spec);
    // Relative edges as ever; PROJECT imports (#alias/self-name — the
    // package.json-mediated specifiers preflight admits as user-module
    // edges) resolve to the same dep so the importer's %init header calls
    // theirs. Builtin and npm bare specifiers stay null (resolveProjectImport
    // answers only inside the project) — EXCEPT opted-in --npm-static
    // packages, whose entries are program modules the header must init.
    const dep = isRelative
      ? resolveImport7(program, sf, spec)
      : (npmStaticDepSf7(program, sf, spec) ?? resolveProjectImportSf7(program, sf, spec));
    const isJson = dep !== null && dep.fileName.endsWith(".json");
    if (process.env["SCRIPTC_TWININIT_WHY"] !== undefined) {
      const raw = isRelative ? null : resolveProjectImport(sf.fileName, spec);
      process.stderr.write(
        `TWININIT-EDGE from=${sf.fileName} spec=${spec} relative=${isRelative} ` +
          `dep=${dep === null ? "null" : dep.fileName} proj=${raw ?? "null"}\n`,
      );
    }
    out.push({ stmt, dep: isJson ? null : dep });
  }
  return out;
}

/** The program module a dynamic `import("<provenance package>")` reaches: the mapped
 * entry itself, or, when that is a hand-written `.d.ts` with its `.js` beside it (an
 * authored-JavaScript package such as mysql2/promise), the twin. The import() site builds
 * its namespace the way it does for --npm-static's entry. Null for every other specifier. */
export function provenanceTwinDepSf7(program: ts.Program, sf: ts.SourceFile, spec: string): ts.SourceFile | null {
  if (isRelativeSpecifier(spec) || spec.startsWith("node:") || spec.startsWith("#")) return null;
  if (!isProvenanceSpecifier(spec)) return null;
  const dep = resolveProjectImportSf7(program, sf, spec);
  if (dep === null || dep.fileName.endsWith(".json")) return null;
  // A package that ships its JavaScript entry and no declarations (ws) maps straight to it.
  if (!dep.isDeclarationFile) return dep;
  return declTwinOf(program, dep) ?? null;
}

/** The program source file a bare specifier reaches when it names an
 * opted-in --npm-static package (the shipped-JS entry preflight admitted
 * as a module edge), else null. No offender reporting here — preflight
 * already classified the import; this is the lookup the module-order and
 * lowering paths share. */
export function npmStaticDepSf7(program: ts.Program, sf: ts.SourceFile, spec: string): ts.SourceFile | null {
  if (!npmStaticActive() || isRelativeSpecifier(spec)) return null;
  if (spec.startsWith("node:") || spec.startsWith("#")) return null;
  const npm = resolveNpmImport7(sf.fileName, spec);
  if (npm === null || !isNpmStaticPackage(npm.packageName)) return null;
  if (!isJsSourceFileName(npm.typesFile)) return null;
  return program.getSourceFile(npm.typesFile) ?? null;
}

/** The specifier a dynamic `import()` argument provably names: a string
 * literal's text, or — the named-constant idiom (`const WS_MODULE = 'ws';
 * await import(WS_MODULE)`) — the value of the argument's string LITERAL
 * checker type. The module graph stays a build-time artifact: the fold
 * accepts exactly the arguments whose one runtime value the checker
 * already pinned; genuinely computed specifiers answer null and keep the
 * per-site fence. Collection and lowering must fold through the SAME
 * helper — the dynImports table is keyed by the folded text. */
export function dynamicImportSpecOf(checker: ts.TypeChecker, arg: ts.Expression): string | null {
  if (ts.isStringLiteralLike(arg)) return arg.text;
  const t = checker.getTypeAtLocation(arg);
  return t.isStringLiteralType() ? t.value : null;
}

/** Every string a non-literal `import()` specifier can hold, when the source bounds them: a parameter of a module's unexported function that is only
 * ever called directly, each call passing a constant. Null when any value is open. */
export function boundedImportSpecs(checker: ts.TypeChecker, arg: ts.Expression): string[] | null {
  if (!ts.isIdentifier(arg)) return null;
  const sym = checker.getSymbolAtLocation(arg);
  const decl = sym ? checker.declarationsOf(sym)[0] : undefined;
  if (!decl || !ts.isParameter(decl) || !ts.isIdentifier(decl.name) || decl.initializer !== undefined || decl.dotDotDotToken !== undefined) return null;
  const fn = decl.parent;
  if (!ts.isFunctionDeclaration(fn) || fn.name === undefined || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return null;
  const sf = fn.getSourceFile();
  const isModule = sf.statements.some(
    (s) => ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || ts.isExportAssignment(s) ||
      (ts.canHaveModifiers(s) && (ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false)),
  );
  if (!isModule) return null;
  const index = fn.parameters.indexOf(decl);
  const name = fn.name.text;
  const param = decl.name.text;
  const specs = new Set<string>();
  let open = false;
  const work: ts.Node[] = [sf];
  while (!open && work.length > 0) {
    const node = work.pop()!;
    if (ts.isIdentifier(node) && node !== fn.name) {
      const p = node.parent;
      const memberName = (ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)) && p.name === node;
      if (node.text === name && !memberName) {
        const passed = ts.isCallExpression(p) && p.expression === node ? p.arguments[index] : undefined;
        const spec = passed === undefined ? null : dynamicImportSpecOf(checker, passed);
        if (spec === null) open = true;
        else specs.add(spec);
      }
      // A reassigned parameter holds whatever was assigned.
      if (node.text === param && ts.isBinaryExpression(p) && p.left === node && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) open = true;
    }
    ts.forEachChild(node, (child) => {
      work.push(child);
    });
  }
  return open || specs.size === 0 ? null : [...specs];
}

/** The npm package a specifier names; null for a relative, absolute, `#`, URL-like or builtin specifier. */
export function npmPackageOfSpec(spec: string): string | null {
  if (isRelativeSpecifier(spec) || spec.startsWith("/") || spec.startsWith("#") || spec.includes(":") || spec === "") return null;
  if (canonicalBuiltinModule(spec) !== null) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/** Whether Node, loading `name` from `fromFile`, finds the package: a `node_modules/<name>/package.json` in the file's directory or above. A file of a
 * provenance source tree asks from its installed place. The reads are tracked, so installing the package later invalidates the cached answer. */
export function packageInstalledFrom(fromFile: string, name: string): boolean {
  let dir = dirname(provenanceInstalledCounterpart(fromFile) ?? fromFile);
  for (;;) {
    if (trackedReadFile(resolve(dir, "node_modules", name, "package.json")) !== null) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/** Under --provenance-sources, the entries of the packages the program loads with a constant `import(NAME)`: tsgo follows only a literal
 * specifier, so without a root the package's surface never reaches the program. */
function constantImportRoots(program: ts.Program): string[] {
  if (!provenanceSourcesActive()) return [];
  const have = new Set(program.getSourceFiles().map((s) => s.fileName));
  const found = new Set<string>();
  let checker: ts.TypeChecker | null = null;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.text.includes("import(")) continue;
    checker ??= program.getTypeChecker();
    for (const { spec } of constantImportsOf(checker, sf)) {
      if (!isProvenanceSpecifier(spec)) continue;
      const entry = resolveProjectImport(sf.fileName, spec);
      if (entry !== null && !have.has(entry)) found.add(entry);
    }
  }
  return [...found];
}

/** Every `import()` of a module whose argument the checker pins to one string (or a bounded set of them). */
function constantImportsOf(checker: ts.TypeChecker, sf: ts.SourceFile): { spec: string; node: ts.CallExpression }[] {
  const out: { spec: string; node: ts.CallExpression }[] = [];
  const work: ts.Node[] = [sf];
  while (work.length > 0) {
    const node = work.pop()!;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] !== undefined) {
      const arg = node.arguments[0];
      const one = dynamicImportSpecOf(checker, arg);
      for (const spec of one !== null ? [one] : (boundedImportSpecs(checker, arg) ?? [])) out.push({ spec, node });
    }
    ts.forEachChild(node, (child) => {
      work.push(child);
    });
  }
  return out;
}

/** The installed npm packages the program's modules load with a provably constant `import()`: each joins the statically compiled set, with the site
 * that asked first. `served` names are the runtime's own and are never compiled. Files with no `import(` text cost one substring test. */
export function dynamicImportedPackages(load: LoadResult): Map<string, ReturnType<typeof locOf7>> {
  const found = new Map<string, ReturnType<typeof locOf7>>();
  let checker: ts.TypeChecker | null = null;
  for (const sf of new Set([...load.moduleOrder, load.entry])) {
    if (sf.isDeclarationFile || !sf.text.includes("import(")) continue;
    checker ??= load.program.getTypeChecker();
    for (const { spec, node } of constantImportsOf(checker, sf)) {
      const name = npmPackageOfSpec(spec);
      if (name === null || found.has(name) || isServedPackage(name)) continue;
      // A --provenance-sources tree that already answers the specifier compiles it as a static import of it does.
      const mapped = isProvenanceSpecifier(spec) ? resolveProjectImportSf7(load.program, sf, spec) : null;
      if (mapped !== null && (!mapped.isDeclarationFile || provenanceTwinDepSf7(load.program, sf, spec) !== null)) continue;
      if (packageInstalledFrom(sf.fileName, name)) found.set(name, locOf7(node));
    }
  }
  return found;
}

/** resolveProjectImport lifted to SourceFile answers: the program's file
 * for a `#alias`/self-name resolution, or null (unresolved, or resolved
 * outside the program).
 *
 * A DECLARATION-FILE answer counts as a module-order edge when its
 * implementation twin is in the program — the same question preflight asks
 * of the same resolution (`declTwinOf(program, projDep) === undefined` is
 * what it refuses on), so the two agree about which edges exist. Answering
 * null for a `.d.ts` WITH a twin dropped the edge out of the %init header
 * entirely: the twin was lowered, its init emitted and assigning every
 * global, and nothing ever called it. That is not a redirect choosing
 * wrongly — the redirect below (lower-modules `importBindsStaticTwinGlobal`)
 * never saw an edge to redirect. The globals then kept their C zero value,
 * so a read printed 0 where Node prints the assigned value and the first
 * record dereference was an access violation: a silent wrong answer, then a
 * crash.
 *
 * A `.d.ts` with NO twin still answers null exactly as before — there is no
 * implementation to evaluate, and preflight has already refused the import
 * with SC1010. The twin is looked up in the PROGRAM, not on disk. */
export function resolveProjectImportSf7(
  program: ts.Program,
  sf: ts.SourceFile,
  spec: string,
): ts.SourceFile | null {
  if (spec.startsWith("node:")) return null;
  const p = resolveProjectImport(sf.fileName, spec);
  if (p === null) return null;
  const dep = program.getSourceFile(p) ?? null;
  if (dep === null) return null;
  if (!dep.isDeclarationFile) return dep;
  return declTwinOf(program, dep) !== undefined ? dep : null;
}

/** True when `expr` is the `module.exports` property access. */
export function isModuleExportsAccess(expr: ts.Expression): expr is ts.PropertyAccessExpression {
  return (
    ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "module" &&
    expr.name.text === "exports"
  );
}

/** `module.exports = <expr>` — the whole-export REPLACEMENT, as an
 * expression rather than a statement. */
export function isCjsWholeExportAssign(e: ts.Expression): e is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    isModuleExportsAccess(e.left)
  );
}

/** The `module.exports = <expr>` a top-level expression statement performs,
 * COMMA OPERANDS INCLUDED — null when it performs none.
 *
 * `cjsExportAssignmentOf` reads `ExpressionStatement { BinaryExpression }`
 * and nothing else, so it sees a whole-export replacement only when the
 * source spells it as its own statement. Bundlers do not: esbuild and
 * terser end a generated CommonJS file with ONE expression statement whose
 * last comma operand is the export — zapo's shipped `spec/proto/index.js`
 * is literally `j.waproto = (…265 factories…), module.exports = j`. To a
 * scan that stops at the top level that file exports nothing at all, and
 * its export assignment falls through every CommonJS path to the generic
 * "assignment to non-variables" fence, which aborts the module init at its
 * very last statement.
 *
 * A comma is not a statement (the granularity rule, splitPartsOf) — the
 * operands are independently sequenced, and the export operand is a
 * CommonJS export statement wherever the minifier parked it.
 *
 * The LAST one wins: Node's export object is whatever `module.exports`
 * holds when the body finishes. */
export function exportsRebindInnerOf(e: ts.Expression): ts.BinaryExpression | null {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const chained = chainedExportsRebindView(e);
  if (chained !== null) return chained;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  if (!ts.isIdentifier(e.left) || e.left.text !== "exports") return null;
  let r: ts.Expression = e.right;
  while (ts.isParenthesizedExpression(r)) r = r.expression;
  return isCjsWholeExportAssign(r) ? r : null;
}

/** The chained spelling `module.exports = exports = X`: the one value is
 * assigned to both bindings, so it is the same whole-export replacement as
 * `exports = module.exports = X` (exportsRebindInnerOf). The recognizers read
 * it through this view, a `module.exports = X` binary whose positions and
 * parent chain are the original node's (Object.create, as
 * exportEqualsModuleView does). Without the view a literal table written in
 * this spelling is not recognized: its statement fences as "'module.exports ='
 * with a non-literal value", and a requirer's `ns.f` read fences as "a binding
 * form with no lowering" (whatwg-url's utils.isObject). */
const chainedRebindViews = new WeakMap<ts.BinaryExpression, ts.BinaryExpression>();
export function chainedExportsRebindView(e: ts.Expression): ts.BinaryExpression | null {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  if (!isModuleExportsAccess(e.left)) return null;
  let r: ts.Expression = e.right;
  while (ts.isParenthesizedExpression(r)) r = r.expression;
  if (!ts.isBinaryExpression(r) || r.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  if (!ts.isIdentifier(r.left) || r.left.text !== "exports") return null;
  const cached = chainedRebindViews.get(e);
  if (cached !== undefined) return cached;
  const view = Object.create(e) as ts.BinaryExpression;
  Object.defineProperty(view, "right", { value: r.right });
  chainedRebindViews.set(e, view);
  return view;
}

export function cjsWholeExportAssignmentOf(stmt: ts.Statement): ts.BinaryExpression | null {
  if (ts.isExportAssignment(stmt)) return exportEqualsModuleView(stmt);
  if (!ts.isExpressionStatement(stmt)) return null;
  let found: ts.BinaryExpression | null = null;
  const scan = (e: ts.Expression): void => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      scan(e.left);
      scan(e.right);
      return;
    }
    const chained = chainedExportsRebindView(e);
    if (chained !== null) found = chained;
    else if (isCjsWholeExportAssign(e)) found = e;
    else {
      const rebind = exportsRebindInnerOf(e);
      if (rebind !== null) found = rebind;
    }
  };
  scan(stmt.expression);
  return found;
}

/** The `cjsExportAssignmentOf`-shaped record for a whole-export replacement
 * a top-level statement performs from inside a COMMA — null when it performs
 * none, and null for the plain spelling, which `cjsExportAssignmentOf`
 * already answers. Global registration and the statement lowering read the
 * same record, so the two spellings take exactly one path between them. */
export function commaWholeExportRecordOf(
  stmt: ts.Statement,
): { kind: "table"; obj: ts.ObjectLiteralExpression | null; expr: ts.BinaryExpression } | null {
  if (ts.isExpressionStatement(stmt) && isCjsWholeExportAssign(stmt.expression)) return null;
  const expr = cjsWholeExportAssignmentOf(stmt);
  if (expr === null) return null;
  let rhs: ts.Expression = expr.right;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  return { kind: "table", obj: ts.isObjectLiteralExpression(rhs) ? rhs : null, expr };
}

/** The top-level statement of a JS module file this expression sits in —
 * null when it sits anywhere else. The whole-export routing's gate: a
 * bundler's export assignment is a comma operand, so `expr.parent` is a
 * BinaryExpression and the ordinary `ExpressionStatement`-parent test that
 * lowerStmt uses answers nothing. */
export function topLevelJsStatementOf(expr: ts.Expression): ts.Statement | null {
  let n: ts.Node = expr;
  while (n.parent !== undefined && !ts.isStatement(n)) n = n.parent;
  if (!ts.isStatement(n) || !ts.isExpressionStatement(n)) return null;
  if (!ts.isSourceFile(n.parent) || !isJsSourceFile(n.parent)) return null;
  return n;
}

/** The property a LITERAL element-access key names, with the key NODE — `exports[2]` and
 * `exports['strkey']` attach the properties "2" and "strkey" — or null when
 * the key is not such a literal.
 *
 * NARROW ON PURPOSE, and the narrowness is the soundness argument. A
 * COMPUTED key (`exports[k]`, `exports[n + 1]`, a template) names a
 * property only the runtime knows, so it is not recognized as an export at
 * all and keeps its fence. A NUMERIC literal is admitted only where the
 * property name Node computes (ToString of the literal's VALUE) is the
 * literal's own spelling, which the round trip decides: `exports[1e21]`
 * attaches "1e+21" and `exports[0x10]` attaches "16", and neither may be
 * named by its source text. That test is self-protecting — whichever of the
 * two spellings a scanner stored in `.text`, only the canonical one passes,
 * so the gate cannot mis-name a property however the literal was written. */
function staticElementKey(
  arg: ts.Expression,
): { node: ts.StringLiteral | ts.NumericLiteral; text: string } | null {
  if (ts.isStringLiteral(arg)) return { node: arg, text: arg.text };
  if (ts.isNumericLiteral(arg)) {
    const n = Number(arg.text);
    return Number.isFinite(n) && String(n) === arg.text ? { node: arg, text: arg.text } : null;
  }
  return null;
}

/** Classifies a statement as a CommonJS EXPORT assignment:
 *   - table:  `module.exports = { ... }` — the whole export table at once
 *             (obj is null when the RHS is not an object literal — the
 *             recognized-but-unsupported form, fenced by the caller);
 *   - member: `exports.f = <expr>` / `module.exports.f = <expr>`, and the
 *             ELEMENT-ACCESS spelling of that same attachment when the key
 *             is a literal (`exports[2] = 'EE_READ'`, `exports['f'] = v`).
 *             `text` is the statically-known property name, null only for a
 *             private identifier — the one `MemberName` that names no
 *             export, which the statement lowering fences by name.
 * Null for everything else. Callers gate on top-level position in a JS
 * module file — these forms anywhere else keep their generic fences. */
/* TS `export = e` as the CommonJS whole-export it is. tsc emits exactly
 * `module.exports = e` for it under module commonjs, and Node reads the
 * module's surface from module.exports, so the statement is answered by the
 * SAME records a JS `module.exports = e` statement gets (cjsExportAssignmentOf
 * "table", cjsWholeExportAssignmentOf). The checker keeps seeing `export =`
 * (its typing of importers is the real one); only the CJS predicates read
 * this view. The view is a BinaryExpression whose positions and parent chain
 * are the statement's, cached per statement so its identity is stable. */
const exportEqualsViews = new WeakMap<ts.ExportAssignment, ts.BinaryExpression>();
export function exportEqualsModuleView(stmt: ts.Statement): ts.BinaryExpression | null {
  if (!ts.isExportAssignment(stmt) || !stmt.isExportEquals) return null;
  if (!exportEqualsIsCjs(stmt.getSourceFile())) return null;
  const cached = exportEqualsViews.get(stmt);
  if (cached !== undefined) return cached;
  // The ts7 facade builds no nodes, so the view is the statement's own node
  // (inherited methods, positions, parent chain) with the BinaryExpression
  // fields it needs as own properties. `left` is the `module.exports` shape
  // isModuleExportsAccess reads (module / exports identifiers).
  const moduleIdent = { kind: ts.SyntaxKind.Identifier, text: "module" };
  const exportsIdent = { kind: ts.SyntaxKind.Identifier, text: "exports" };
  const left = { kind: ts.SyntaxKind.PropertyAccessExpression, expression: moduleIdent, name: exportsIdent, questionDotToken: undefined };
  const view = Object.create(stmt) as ts.BinaryExpression;
  Object.defineProperties(view, {
    kind: { value: ts.SyntaxKind.BinaryExpression },
    left: { value: left },
    right: { value: stmt.expression },
    operatorToken: { value: { kind: ts.SyntaxKind.EqualsToken } },
  });
  exportEqualsViews.set(stmt, view);
  return view;
}

export function cjsExportAssignmentOf(stmt: ts.Statement):
  | { kind: "table"; obj: ts.ObjectLiteralExpression | null; expr: ts.BinaryExpression }
  | {
      kind: "member";
      name: ts.MemberName | ts.StringLiteral | ts.NumericLiteral;
      text: string | null;
      value: ts.Expression;
      expr: ts.BinaryExpression;
    }
  | null {
  if (ts.isExportAssignment(stmt)) {
    const view = exportEqualsModuleView(stmt);
    if (view === null) return null;
    return { kind: "table", obj: ts.isObjectLiteralExpression(view.right) ? view.right : null, expr: view };
  }
  if (!ts.isExpressionStatement(stmt)) return null;
  // `module.exports = exports = <obj>` reads as its `module.exports = <obj>` view.
  const e = chainedExportsRebindView(stmt.expression) ?? stmt.expression;
  // `exports = module.exports = <obj>`: the whole-export replacement, spelled
  // with the `exports` binding rebound too (ioredis's index.js). The inner
  // assignment is the statement's whole-export; after it `exports` and
  // `module.exports` are one object.
  const rebind = exportsRebindInnerOf(e);
  if (rebind !== null) {
    return { kind: "table", obj: ts.isObjectLiteralExpression(rebind.right) ? rebind.right : null, expr: rebind };
  }
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  if (isModuleExportsAccess(e.left)) {
    return { kind: "table", obj: ts.isObjectLiteralExpression(e.right) ? e.right : null, expr: e };
  }
  if (ts.isPropertyAccessExpression(e.left) && !e.left.questionDotToken) {
    const recv = e.left.expression;
    const isExports = ts.isIdentifier(recv) && recv.text === "exports";
    if (isExports || isModuleExportsAccess(recv)) {
      const name = e.left.name;
      return {
        kind: "member",
        name,
        text: ts.isIdentifier(name) ? name.text : null,
        value: e.right,
        expr: e,
      };
    }
  }
  // `exports[<literal>] = <expr>` — the SAME attachment the property-access
  // arm above answers, spelled with a key. Node's semantics do not differ by
  // one step: the statement defines the property the key names. Leaving the
  // arm out did not fence a dynamic shape, it made ONE COMPILER DISAGREE
  // WITH ITSELF — cjs-lexer.ts (Node's lexer, mirrored) already reads
  // `exports['f'] =` as an export and binds the name for importers, while
  // this recognizer answered null, so the bare `exports` receiver fell
  // through to lowerExpr's generic "a binding form with no lowering" fence
  // and the attachment deferred to a runtime throw. MEASURED on
  // mysql2@3.x's generated lookup table lib/constants/errors.js: its 1,971
  // `exports.NAME = <int>` lines fence zero times and its 1,971
  // `exports[<int>] = '<name>'` lines fence every time — 1,971 of the
  // package's 2,252 deferred throws, one construct, perfectly symmetric.
  if (ts.isElementAccessExpression(e.left) && !e.left.questionDotToken) {
    const recv = e.left.expression;
    const isExports = ts.isIdentifier(recv) && recv.text === "exports";
    const key = staticElementKey(e.left.argumentExpression);
    if ((isExports || isModuleExportsAccess(recv)) && key !== null) {
      return { kind: "member", name: key.node, text: key.text, value: e.right, expr: e };
    }
  }
  return null;
}

/** The `module.exports = <call result>` replacement of a module (debug's `module.exports = require('./common')(exports)`): the whole
 * export becomes a value computed at run time, a function carrying members the compiler cannot see. The module is LIVE and holds two
 * objects, as Node does: the ORIGINAL `exports` (the module's bag, which a function written before the replacement still names) and
 * `module.exports`, a dyn slot that starts as the same object and is reassigned by this statement (`liveBagRef`, `which`). Gates
 * (any miss keeps today's refusal): a CommonJS JS file whose only whole-export statement is this top-level `module.exports = f(...)`
 * (the callee is not a bare `require("spec")`, which is the re-export alias), not chained with `exports =`. */
const dynReplaceMemo = new WeakMap<ts.SourceFile, ts.BinaryExpression | null>();
export function dynReplaceOf(sf: ts.SourceFile): ts.BinaryExpression | null {
  const known = dynReplaceMemo.get(sf);
  if (known !== undefined) return known;
  let found: ts.BinaryExpression | null = null;
  if (isCjsJsFile(sf)) {
    let whole = 0;
    for (const stmt of sf.statements) {
      const bin = cjsWholeExportAssignmentOf(stmt);
      if (bin === null) continue;
      whole++;
      let rhs: ts.Expression = bin.right;
      while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
      const isRequireAlias =
        ts.isCallExpression(rhs) && ts.isIdentifier(rhs.expression) && rhs.expression.text === "require";
      if (
        whole === 1 && ts.isExpressionStatement(stmt) && stmt.expression === bin && isModuleExportsAccess(bin.left) &&
        ts.isCallExpression(rhs) && !isRequireAlias &&
        // A call the static export machinery resolves to a literal table (picocolors' `module.exports = createColors()`) keeps it.
        cjsExportTargetLiteral(bin.right, sf) === null
      ) found = bin;
      else {
        found = null;
        whole = 99;
      }
    }
  }
  dynReplaceMemo.set(sf, found);
  return found;
}

/** The per-file facts cjsExportDiscardReason needs, computed ONCE per source file: the index of the last statement that
 * replaces the export object (a `module.exports = {...}` table, or a whole-export replacement parked in a comma operand), and
 * each statement's position. The per-call scan was O(statements) per export statement, so a bundled file with thousands of
 * `exports.x = ...` statements cost O(n^2) node reads per lowering pass (and each read of a tsgo node materializes it). */
const exportScans = new WeakMap<ts.SourceFile, { lastTable: number; index: Map<ts.Statement, number> }>();
function exportScanOf(sf: ts.SourceFile): { lastTable: number; index: Map<ts.Statement, number> } {
  const hit = exportScans.get(sf);
  if (hit !== undefined) return hit;
  const stmts = sf.statements;
  const index = new Map<ts.Statement, number>();
  let lastTable = -1;
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i]!;
    if (!index.has(s)) index.set(s, i);
    // Comma operands count: a replacement Node performs is a replacement
    // wherever a minifier parked it (cjsWholeExportAssignmentOf), and the
    // members it discards must fence whether or not the statement that
    // replaced them was spelled on its own.
    if (cjsExportAssignmentOf(s)?.kind === "table" || cjsWholeExportAssignmentOf(s) !== null) lastTable = i;
  }
  const scan = { lastTable, index };
  exportScans.set(sf, scan);
  return scan;
}

/** Why Node would DISCARD this CommonJS export statement, or null when it
 * survives (Node's export-object identity rules — checker-free, pure
 * AST): `module.exports = {...}` REPLACES the export object, so members
 * attached before it (either spelling), any earlier table, and
 * `exports.f =` after it (exports still references the replaced object)
 * are never seen by importers. Lowering fences these instead of shipping
 * the checker's everything-is-live answer — the checker/runtime split is
 * exactly the silent-divergence trap. */
export function cjsExportDiscardReason(stmt: ts.Statement): string | null {
  const sf = stmt.parent;
  if (!ts.isSourceFile(sf)) return null;
  // A module whose whole export is a run-time value keeps `exports` as a live object of its own: its members are real writes.
  if (dynReplaceOf(sf) !== null) return null;
  const mine = cjsExportAssignmentOf(stmt);
  if (!mine) return null;
  const stmts = sf.statements;
  const { lastTable, index } = exportScanOf(sf);
  if (lastTable < 0) return null;
  const myIdx = index.get(stmt) ?? -1;
  // A member written AFTER an `exports = module.exports = X` replacement is
  // live: `exports` now references X itself, so `exports.f =` is X's static.
  if (
    mine.kind === "member" &&
    myIdx > lastTable &&
    exportsRebindInnerOf((stmts[lastTable] as ts.ExpressionStatement).expression) !== null
  ) {
    return null;
  }
  if (mine.kind === "table") {
    return myIdx < lastTable
      ? "multiple 'module.exports =' assignments (Node keeps only the last one — this table is discarded)"
      : null;
  }
  if (myIdx < lastTable) {
    return "export members attached before a 'module.exports =' assignment (Node replaces the export object — importers never see this member; attach it to module.exports AFTER the table)";
  }
  const left = mine.expr.left as ts.PropertyAccessExpression | ts.ElementAccessExpression;
  return ts.isIdentifier(left.expression) && left.expression.text === "exports"
    ? "'exports.f =' after a 'module.exports =' assignment ('exports' still references the replaced object — Node discards this member; write module.exports.f instead)"
    : null;
}

/** The object literal a `module.exports = <expr>` statement's RHS
 * RESOLVES to (syntactically): the literal itself; `new Proxy(target,
 * handler)` — Node programs export identity-forwarding proxies over a
 * table, and the TARGET is the table (traps cannot run in a compiled
 * program: every member access is statically resolved against the
 * target's own type); or an identifier naming a top-level const whose
 * initializer is the literal. Null for everything else. */
export function cjsExportTargetLiteral(e: ts.Expression, sf: ts.SourceFile): ts.ObjectLiteralExpression | null {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isObjectLiteralExpression(e)) return e;
  if (
    ts.isNewExpression(e) &&
    ts.isIdentifier(e.expression) &&
    e.expression.text === "Proxy" &&
    (e.arguments?.length ?? 0) >= 1
  ) {
    return cjsExportTargetLiteral(e.arguments![0]!, sf);
  }
  if (ts.isIdentifier(e)) {
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      if ((stmt.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
      for (const d of stmt.declarationList.declarations) {
        if (d.name !== undefined && ts.isIdentifier(d.name) && d.name.text === e.text && d.initializer) {
          let init: ts.Expression = d.initializer;
          while (ts.isParenthesizedExpression(init)) init = init.expression;
          return ts.isObjectLiteralExpression(init) ? init : null;
        }
      }
    }
  }
  return null;
}

/** The class expression a JS module's WHOLE export is (`module.exports =
 * class …{}`): the kept (last) top-level `module.exports =` statement's
 * paren-unwrapped RHS when it is a class expression, together with the
 * statement it sits in (in-file `module.exports` reads gate on source
 * order against it). Null when the kept export is anything else. */
export function cjsClassExprWholeExportOf(
  sf: ts.SourceFile,
): { classExpr: ts.ClassExpression; stmt: ts.Statement } | null {
  let last: { classExpr: ts.ClassExpression; stmt: ts.Statement } | null = null;
  for (const stmt of sf.statements) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (!cjs || cjs.kind !== "table") continue;
    let rhs: ts.Expression = cjs.expr.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    // Any LATER table replaces the export object — a non-class one takes
    // the class answer back off the table.
    last = ts.isClassExpression(rhs) ? { classExpr: rhs, stmt } : null;
  }
  return last;
}

/** True when `obj` is the effective export-table literal of a JS module:
 * the object literal of a top-level `module.exports = { ... }` statement
 * directly, OR the RESOLVED TARGET of the module's kept `module.exports =`
 * statement (the identifier/Proxy forms — see cjsExportTargetLiteral).
 * The gate for the CJS export-property alias re-resolution
 * (resolveValueSymbol) and the accessor-read lift. */
export function isCjsExportTableLiteral(obj: ts.ObjectLiteralExpression): boolean {
  const assign = obj.parent;
  if (
    ts.isBinaryExpression(assign) &&
    assign.right === obj &&
    isModuleExportsAccess(assign.left) &&
    ts.isExpressionStatement(assign.parent) &&
    ts.isSourceFile(assign.parent.parent)
  ) {
    return isJsSourceFile(assign.parent.parent);
  }
  const sf = obj.getSourceFile();
  if (!isJsSourceFile(sf)) return false;
  // The rebind spellings (`exports = module.exports = {…}` and the chained
  // `module.exports = exports = {…}`): the literal sits inside a top-level
  // statement whose kept whole-export record names it. The first branch
  // cannot see them: its literal's parent is the inner assignment, not a
  // statement, so the table was never the effective one and a requirer's
  // `ns.f` read fenced (whatwg-url's utils.isObject).
  for (let top: ts.Node = obj; top.parent !== undefined; top = top.parent) {
    if (!ts.isSourceFile(top.parent)) continue;
    if (ts.isExpressionStatement(top) && ts.isBinaryExpression(top.expression)) {
      const cjs = cjsExportAssignmentOf(top);
      if (cjs?.kind === "table" && cjsExportDiscardReason(top) === null &&
          cjsExportTargetLiteral(cjs.expr.right, sf) === obj) return true;
    }
    break;
  }
  const decl = obj.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer !== obj) return false;
  for (const stmt of sf.statements) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (cjs?.kind === "table" && cjsExportDiscardReason(stmt) === null) {
      return cjsExportTargetLiteral(cjs.expr.right, sf) === obj;
    }
  }
  return false;
}

/** `Object.defineProperty(exports|module.exports, "K", { enumerable?, configurable?, get: F, set?: G })`
 * in a CommonJS module: the tsc re-export idiom, the expansion of
 * `exports.__defineGetter__("K", F)` (js-desugar), and the pg driver's
 * `isWin` accessor (get + set over module state). The export is an ACCESSOR:
 * every read of `K` through the module calls F and every write calls G
 * (Node's per-read / per-write evaluation), so the statement itself lowers to
 * nothing and the read path lifts F (cjsExportAccessorRead) and the write
 * path lifts G (cjsExportSetterOf). `module.exports` is accepted only in a
 * module with no whole-export replacement (`module.exports = ...`), where
 * the receiver is that one object for the whole file. Returns the name, F and
 * G (null when there is no setter), or null for any other shape: a setter
 * without a getter, a value, computed keys, or a getter/setter function
 * expression whose body reads its own `this` (Node binds it to module.exports;
 * that stays a fence). */
export function cjsExportsGetterDefineOf(
  e: ts.Node,
): { name: string; getter: ts.ArrowFunction | ts.FunctionExpression; setter: ts.ArrowFunction | ts.FunctionExpression | null; enumerable: boolean } | null {
  if (!ts.isCallExpression(e)) return null;
  const callee = e.expression;
  if (
    !ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object" || callee.name.text !== "defineProperty"
  ) {
    return null;
  }
  if (e.arguments.length !== 3) return null;
  const [target, name, desc] = e.arguments as unknown as readonly [ts.Expression, ts.Expression, ts.Expression];
  const isExportsIdentTarget = ts.isIdentifier(target) && target.text === "exports";
  const isModuleExportsTarget = isModuleExportsAccess(target) && !hasWholeExportReplacement(e.getSourceFile());
  if (!isExportsIdentTarget && !isModuleExportsTarget) return null;
  if (!ts.isStringLiteral(name) || !ts.isObjectLiteralExpression(desc)) return null;
  let getter: ts.ArrowFunction | ts.FunctionExpression | undefined;
  let setter: ts.ArrowFunction | ts.FunctionExpression | null = null;
  // defineProperty defaults `enumerable` to FALSE: only a literal `true` makes the
  // export a key of the module object (Object.keys, for-in, JSON).
  let enumerable = false;
  for (const p of desc.properties) {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return null;
    let v: ts.Expression = p.initializer;
    while (ts.isParenthesizedExpression(v)) v = v.expression;
    if (p.name.text === "get") {
      if (!ts.isArrowFunction(v) && !ts.isFunctionExpression(v)) return null;
      getter = v;
    } else if (p.name.text === "set") {
      if (!ts.isArrowFunction(v) && !ts.isFunctionExpression(v)) return null;
      setter = v;
    } else if (p.name.text === "enumerable" || p.name.text === "configurable") {
      if (v.kind !== ts.SyntaxKind.TrueKeyword && v.kind !== ts.SyntaxKind.FalseKeyword) return null;
      if (p.name.text === "enumerable") enumerable = v.kind === ts.SyntaxKind.TrueKeyword;
    } else {
      return null;
    }
  }
  if (getter === undefined) return null;
  for (const fn of setter === null ? [getter] : [getter, setter]) {
    if (ts.isFunctionExpression(fn)) {
      let usesThis = false;
      const walk = (n: ts.Node): void => {
        if (usesThis) return;
        if (n.kind === ts.SyntaxKind.ThisKeyword) { usesThis = true; return; }
        // Only arrows inherit the accessor's receiver; any other function form rebinds it.
        if (n !== fn && ts.isFunctionLike(n) && !ts.isArrowFunction(n)) return;
        ts.forEachChild(n, walk);
      };
      walk(fn.body);
      if (usesThis) return null;
    }
  }
  return { name: name.text, getter, setter, enumerable };
}

/** A CommonJS accessor export defined WITHOUT `enumerable: true`
   * (`Object.defineProperty(exports|module.exports, n, { get, set })`): defineProperty
   * defaults the flag to false, so the name is no key of the module object. */
export function cjsHiddenAccessorExport(dep: ts.SourceFile, name: string): boolean {
    if (!isCjsJsFile(dep)) return false;
    return cjsTopLevelGetterDefines(dep).get(name)?.some((def) => !def.enumerable) === true;
  }

type CjsGetterDefine = NonNullable<ReturnType<typeof cjsExportsGetterDefineOf>>;
const getterDefinesBySf = new WeakMap<ts.SourceFile, Map<string, CjsGetterDefine[]>>();

/** The top-level `Object.defineProperty(exports, "n", { get })` statements of a
 * file by name, each list in statement order. A pure function of the parse, so
 * it is read once per file: it is asked for every export name and every export
 * assignment, and walking all the statements per question is quadratic in a
 * large module. A replaced tree is a new SourceFile, so it is read again. */
export function cjsTopLevelGetterDefines(sf: ts.SourceFile): ReadonlyMap<string, readonly CjsGetterDefine[]> {
  let byName = getterDefinesBySf.get(sf);
  if (byName === undefined) {
    byName = new Map();
    for (const stmt of sf.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const def = cjsExportsGetterDefineOf(stmt.expression);
      if (def === null) continue;
      const list = byName.get(def.name);
      if (list === undefined) byName.set(def.name, [def]);
      else list.push(def);
    }
    getterDefinesBySf.set(sf, byName);
  }
  return byName;
}

/** The names a CommonJS module's export object holds, in Node's INSERTION
 * order (the object's own keys: first assignment, a literal's own order on
 * whole replacement). Only top-level statements are walked; a name written
 * elsewhere (inside a function or a block) is not placed here, and the caller
 * appends it. Null when the object is replaced by something whose key order
 * is not visible here (a non-literal `module.exports = X`, or `exports = X`). */
export function cjsInsertionOrderOf(sf: ts.SourceFile): string[] | null {
  const order: string[] = [];
  const add = (n: string): void => {
    if (!order.includes(n)) order.push(n);
  };
  const isExportsObj = (e: ts.Expression): boolean =>
    (ts.isIdentifier(e) && e.text === "exports") || isModuleExportsAccess(e);
  let unknown = false;
  const visit = (e: ts.BinaryExpression): void => {
    if (e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    let right: ts.Expression = e.right;
    while (ts.isParenthesizedExpression(right)) right = right.expression;
    // `a.x = b.y = v`: the inner assignment runs first.
    if (ts.isBinaryExpression(right)) visit(right);
    const left = e.left;
    if (ts.isIdentifier(left) && left.text === "exports") {
      unknown = true;
    } else if (isModuleExportsAccess(left)) {
      if (!ts.isObjectLiteralExpression(right)) {
        unknown = true;
        return;
      }
      order.length = 0;
      for (const p of right.properties) {
        if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p) && !ts.isMethodDeclaration(p)) {
          unknown = true;
          return;
        }
        if (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)) {
          unknown = true;
          return;
        }
        add(p.name.text);
      }
    } else if (ts.isPropertyAccessExpression(left) && isExportsObj(left.expression) && ts.isIdentifier(left.name)) {
      add(left.name.text);
    }
  };
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const e = stmt.expression;
    if (ts.isBinaryExpression(e)) visit(e);
    else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
      ts.isIdentifier(e.expression.expression) && e.expression.expression.text === "Object" &&
      e.expression.name.text === "defineProperty" && e.arguments.length === 3 &&
      isExportsObj(e.arguments[0]!) && ts.isStringLiteral(e.arguments[1]!)) {
      add((e.arguments[1] as ts.StringLiteral).text);
    }
  }
  return unknown ? null : order;
}

/** The enumerable accessor exports a CommonJS file defines
 * (`Object.defineProperty(exports|module.exports, n, { enumerable: true, get })`):
 * own keys whose values only a getter call yields. */
export function cjsEnumerableAccessorNames(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
    const def = cjsExportsGetterDefineOf(stmt.expression);
    if (def !== null && def.enumerable) out.push(def.name);
  }
  return out;
}

/** True when the file replaces its whole export object (`module.exports = …`
 * or `exports = …`) anywhere: a `module.exports` defineProperty target then
 * may name a different object at run time, so it is not a static receiver. */
function hasWholeExportReplacement(sf: ts.SourceFile): boolean {
  let found = false;
  ts.walkPreorder(sf, (n) => {
    if (found) return;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (isModuleExportsAccess(n.left)) found = true;
      if (ts.isIdentifier(n.left) && n.left.text === "exports") found = true;
    }
  });
  return found;
}

/** A top-level `Object.entries(<const object literal>).forEach(([k, v]) => { … module.exports[k] = v; … })`
 * (mysql2's packets index: one export per key of a literal whose keys are the whole key set). Each key is
 * a member export keyed by the literal's property (its checker symbol names the member, the identifier
 * value is the alias target), and the callback body lowers once per key with `k`/`v` substituted. Null for
 * every other shape: a non-literal source, a computed or spread key, a non-identifier value, a `return`
 * (which would leave the module body), or a body without exactly one `module.exports[k] = v` statement. */
export interface CjsKeyedForEach {
  readonly stmt: ts.ExpressionStatement;
  readonly keyParam: ts.Identifier;
  readonly valueParam: ts.Identifier;
  readonly body: ts.Block;
  /** The one `module.exports[k] = v` statement of the body (registers the members; lowers to nothing). */
  readonly exportStmt: ts.Statement;
  readonly keys: readonly { readonly name: string; readonly nameNode: ts.Identifier | ts.StringLiteral; readonly valueNode: ts.Identifier }[];
}

export function cjsKeyedForEachOf(stmt: ts.Statement, sf: ts.SourceFile): CjsKeyedForEach | null {
  if (!ts.isExpressionStatement(stmt)) return null;
  const call = stmt.expression;
  if (!ts.isCallExpression(call) || call.arguments.length !== 1) return null;
  const forEach = call.expression;
  if (!ts.isPropertyAccessExpression(forEach) || forEach.name.text !== "forEach" || forEach.questionDotToken) return null;
  const entries = forEach.expression;
  if (!ts.isCallExpression(entries) || entries.arguments.length !== 1 || !ts.isIdentifier(entries.arguments[0]!)) return null;
  const oe = entries.expression;
  if (!ts.isPropertyAccessExpression(oe) || !ts.isIdentifier(oe.expression) || oe.expression.text !== "Object" || oe.name.text !== "entries") return null;
  const srcName = (entries.arguments[0] as ts.Identifier).text;
  const fn = call.arguments[0]!;
  if (!ts.isArrowFunction(fn) || fn.body === undefined || !ts.isBlock(fn.body) || fn.parameters.length !== 1) return null;
  const p = fn.parameters[0]!;
  if (p.dotDotDotToken || p.initializer || !ts.isArrayBindingPattern(p.name) || p.name.elements.length !== 2) return null;
  const kEl = p.name.elements[0];
  const vEl = p.name.elements[1];
  if (kEl === undefined || vEl === undefined) return null;
  if (kEl.dotDotDotToken || vEl.dotDotDotToken || kEl.initializer || vEl.initializer || kEl.propertyName || vEl.propertyName) return null;
  const kName: ts.Node | undefined = kEl.name;
  const vName: ts.Node | undefined = vEl.name;
  if (kName === undefined || vName === undefined) return null;
  if (!ts.isIdentifier(kName) || !ts.isIdentifier(vName)) return null;
  const keyParam: ts.Identifier = kName;
  const valueParam: ts.Identifier = vName;
  // The source: a top-level `const <name> = { … }` whose properties all have static keys and identifier values.
  let literal: ts.ObjectLiteralExpression | null = null;
  for (const s of sf.statements) {
    if (!ts.isVariableStatement(s) || (s.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const d of s.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === srcName && d.initializer !== undefined && ts.isObjectLiteralExpression(d.initializer)) literal = d.initializer;
    }
  }
  if (literal === null) return null;
  const keys: { name: string; nameNode: ts.Identifier | ts.StringLiteral; valueNode: ts.Identifier }[] = [];
  const seen = new Set<string>();
  for (const prop of literal.properties) {
    let name: ts.Identifier | ts.StringLiteral | null = null;
    let valueNode: ts.Identifier | null = null;
    if (ts.isShorthandPropertyAssignment(prop)) {
      const sn: ts.Node = prop.name;
      if (ts.isIdentifier(sn)) {
        name = sn;
        valueNode = sn;
      }
    } else if (ts.isPropertyAssignment(prop)) {
      const pn: ts.Node = prop.name;
      const init: ts.Node = prop.initializer;
      if ((ts.isIdentifier(pn) || ts.isStringLiteral(pn)) && ts.isIdentifier(init)) {
        name = pn;
        valueNode = init;
      }
    }
    if (name === null || valueNode === null) return null;
    if (seen.has(name.text)) return null;
    seen.add(name.text);
    keys.push({ name: name.text, nameNode: name, valueNode });
  }
  // The body: exactly one `module.exports[k] = v`, no `return` (it would leave the module body).
  let exportStmt: ts.Statement | null = null;
  let exportCount = 0;
  for (const s of fn.body.statements) {
    if (ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) && s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = s.expression.left;
      const r = s.expression.right;
      if (ts.isElementAccessExpression(l) && isModuleExportsAccess(l.expression) && ts.isIdentifier(l.argumentExpression) &&
          l.argumentExpression.text === keyParam.text && ts.isIdentifier(r) && r.text === valueParam.text) {
        exportStmt = s;
        exportCount++;
      }
    }
  }
  if (exportCount !== 1 || exportStmt === null) return null;
  let hasReturn = false;
  const walk = (n: ts.Node): void => {
    ts.forEachChild(n, (c) => {
      if (hasReturn || ts.isFunctionLike(c)) return;
      if (ts.isReturnStatement(c)) hasReturn = true;
      walk(c);
    });
  };
  walk(fn.body);
  if (hasReturn) return null;
  return { stmt, keyParam, valueParam, body: fn.body, exportStmt, keys };
}

/* LAB timing hooks (phase-times.ts): spans named `load` and `preflight`; `fn()` itself when SCRIPTC_PHASE_TIMES is unset. */
export function loadProgram(...args: Parameters<typeof loadProgramImpl>): ReturnType<typeof loadProgramImpl> {
  return span("load", () => loadProgramImpl(...args));
}
export function checkPreflight(...args: Parameters<typeof checkPreflightImpl>): ReturnType<typeof checkPreflightImpl> {
  return span("preflight", () => checkPreflightImpl(...args));
}
