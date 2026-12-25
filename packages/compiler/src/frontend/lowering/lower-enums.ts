/* Enum lowering: TypeScript enums fold to their COMPILE-TIME CONSTANT
 * member values — exactly the numbers/strings tsc's own emit stores on the
 * enum object (and inlines for const enums), so every member read is a
 * literal and no runtime object ever materializes. What lowers:
 *   - `E.A` / `E["A"]` member reads (auto-incremented, explicit, and
 *     const-foldable initializers per tsc's own constant computation —
 *     the checker's getConstantValue is the single source of truth);
 *   - `E[0]` REVERSE-mapping reads with a compile-time-constant index:
 *     numeric enums get reverse entries member-by-member in declaration
 *     order (later duplicates overwrite — JS assignment order), string
 *     members never do, and tsc types the read `string` — an index no
 *     member carries is Node's `undefined`, which that type cannot carry,
 *     so it fences instead of lying;
 *   - the DECLARATION itself, to nothing — constant initializers have no
 *     observable evaluation, and the object's creation is unobservable
 *     unless the object is USED as a value, which fences per use site
 *     (lower-exprs' identifier chokepoint);
 *   - ambient (`declare`) enums, const included: Node's transform emits
 *     nothing for the declaration (and does NOT inline ambient const
 *     members the way tsc's emit would — Node is the oracle, measured),
 *     so nothing defines the OBJECT — member reads compile to the
 *     catchable ReferenceError "<E> is not defined" at the access, the
 *     `declare const __VERSION__` stance exactly.
 * What fences: computed members (their initializers are runtime
 * expressions Node evaluates when the declaration executes), reverse
 * lookups through runtime indices, and the enum object as a value.
 * The TYPE side lives in types.ts (enum types map to their underlying
 * primitives) — see mapType's EnumLike branch. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { locOf } from "../program.js";
import { stripTypeCasts } from "./lower-builtins.js";
import { F64, IrExpr, STRING } from "../../ir/nodes.js";

/** The member's source-name text (identifiers and string-literal names —
 * the only name forms tsc allows on enum members). */
function memberNameText(member: ts.EnumMember): string {
  const n = member.name;
  return ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : n.getText();
}

/** Ambient: a `declare`d declaration, or one living in a .d.ts. */
function isAmbientEnumDecl(decl: ts.EnumDeclaration): boolean {
  return (
    (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0 ||
    decl.getSourceFile().isDeclarationFile
  );
}

/** True for receivers whose evaluation is effect-free — a bare identifier
 * or a dotted identifier chain. Folding a member read DROPS the receiver
 * expression, which is only sound when evaluating it could not have been
 * observed. (Any other receiver shape falls through to the ordinary
 * property paths and their fences.) */
function effectFreeReceiver(e: ts.Expression): boolean {
  let cur = e;
  while (
    ts.isParenthesizedExpression(cur) ||
    (ts.isPropertyAccessExpression(cur) && !cur.questionDotToken)
  ) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur);
}

/** The enum a reference names (`E`, `ns.Outer.E`, casts stripped), when its object exists at run time: a declaration that runs, or an ambient one with a
 * compiled JavaScript twin. Null for anything else. */
function enumReferenceSymbol(L: Lowerer, e: ts.Expression): ts.Symbol | null {
  let x = stripTypeCasts(e);
  while (ts.isSatisfiesExpression(x)) x = stripTypeCasts(x.expression);
  let sym: ts.Symbol | null | undefined = null;
  if (ts.isIdentifier(x)) sym = L.resolveValueSymbol(x);
  else if (ts.isPropertyAccessExpression(x) && !x.questionDotToken && effectFreeReceiver(x)) sym = L.checker.getSymbolAtLocation(x.name);
  if (!sym || !(sym.flags & ts.SymbolFlags.Enum)) return null;
  const decls = L.checker.declarationsOf(sym).filter((d): d is ts.EnumDeclaration => ts.isEnumDeclaration(d));
  if (decls.length === 0) return null;
  return decls.every((d) => !isAmbientEnumDecl(d) || L.declTwinCompiled(d.getSourceFile())) ? sym : null;
}

/** `const CODES = a.b.SomeEnum`: the enum object under another name. The declaration stores nothing: member reads through the name fold like reads through
 * the enum's own, and a use of the object itself meets the same refusal the enum would. */
export function enumAliasSymbolOf(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): ts.Symbol | null {
  if (!init || !ts.isIdentifier(nameNode)) return null;
  const decl = nameNode.parent;
  if (!ts.isVariableDeclaration(decl) || (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return null;
  return enumReferenceSymbol(L, init);
}

/** The constant one element of `const { A, B: b } = SomeEnum` binds, or undefined where the element is not of that form. */
function enumBindingValue(L: Lowerer, el: ts.BindingElement, enumSym: ts.Symbol): string | number | undefined {
  if (el.dotDotDotToken || el.initializer !== undefined || el.name === undefined || !ts.isIdentifier(el.name)) return undefined;
  const keyNode = el.propertyName ?? el.name;
  if (!ts.isIdentifier(keyNode) && !ts.isStringLiteralLike(keyNode)) return undefined;
  for (const d of L.checker.declarationsOf(enumSym)) {
    if (!ts.isEnumDeclaration(d)) continue;
    for (const member of d.members) {
      if (memberNameText(member) !== keyNode.text) continue;
      const value = L.checker.getConstantValue(member);
      return typeof value === "number" && Number.isNaN(value) ? undefined : value;
    }
  }
  return undefined;
}

/** `const { A, B: b } = SomeEnum` with every name a constant member: the declaration stores nothing, and each use reads its literal. */
export function enumDestructureDecl(L: Lowerer, nameNode: ts.Node, init: ts.Expression | undefined): boolean {
  if (!init || !ts.isObjectBindingPattern(nameNode)) return false;
  const decl = nameNode.parent;
  if (!ts.isVariableDeclaration(decl) || (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return false;
  const enumSym = enumReferenceSymbol(L, init);
  return enumSym !== null && nameNode.elements.every((el) => enumBindingValue(L, el, enumSym) !== undefined);
}

/** The literal behind an identifier an enumDestructureDecl bound, or null for every other binding. */
export function enumConstantBindingOf(L: Lowerer, ident: ts.Identifier): IrExpr | null {
  const symbol = L.resolveValueSymbol(ident);
  const decl = symbol ? L.checker.declarationsOf(symbol)[0] : undefined;
  if (!decl || !ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent)) return null;
  const varDecl = decl.parent.parent;
  if (!ts.isVariableDeclaration(varDecl) || !enumDestructureDecl(L, decl.parent, varDecl.initializer)) return null;
  const value = enumBindingValue(L, decl, enumReferenceSymbol(L, varDecl.initializer!)!);
  const loc = locOf(ident);
  return typeof value === "string" ? { kind: "strLit", value, type: STRING, loc } : { kind: "numLit", value: value!, type: F64, loc };
}

/** The enum behind a value symbol: itself, or the one a const alias names. */
function enumBehind(L: Lowerer, sym: ts.Symbol): ts.Symbol | null {
  if (sym.flags & ts.SymbolFlags.Enum) return sym;
  const decl = L.checker.valueDeclarationOf(sym);
  return decl && ts.isVariableDeclaration(decl) ? enumAliasSymbolOf(L, decl.name, decl.initializer) : null;
}

/** The access-site chokepoint, tried FIRST by both the property- and
 * element-access lowerings: claims enum member reads (fold to the constant)
 * and enum reverse-mapping reads. Null when the access is not enum-shaped
 * at all — the caller's ordinary paths apply. */
export function lowerEnumAccess(
  L: Lowerer,
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): IrExpr | null {
  if (ts.isPropertyAccessExpression(expr)) {
    const sym = L.checker.getSymbolAtLocation(expr.name);
    if (sym && sym.flags & ts.SymbolFlags.EnumMember) {
      const decl = L.checker.valueDeclarationOf(sym);
      if (decl && ts.isEnumMember(decl) && effectFreeReceiver(expr.expression)) {
        return lowerEnumMemberRead(L, expr, decl);
      }
    }
    return null;
  }
  // Element access: tsgo answers no symbol at the access node itself, so
  // both key forms resolve through the RECEIVER's enum symbol.
  const recv = expr.expression;
  if (!ts.isIdentifier(recv)) return null;
  const named = L.resolveValueSymbol(recv);
  const recvSym = named ? enumBehind(L, named) : null;
  if (!recvSym) return null;
  const decls = L.checker.declarationsOf(recvSym).filter((d): d is ts.EnumDeclaration => ts.isEnumDeclaration(d));
  if (decls.length === 0) return null;
  let key = expr.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  // `E["A"]` — the FORWARD member read in element clothing: find the named
  // member (merged declarations scan in declaration order).
  if (ts.isStringLiteralLike(key)) {
    for (const d of decls) {
      for (const member of d.members) {
        if (memberNameText(member) === key.text) return lowerEnumMemberRead(L, expr, member);
      }
    }
    // tsc resolved the name (or rejected the program); nothing to claim.
    return null;
  }
  return lowerEnumReverseRead(L, expr, recvSym, decls, key);
}

/** One member read, folded to its constant — or the ambient/computed
 * stories (see the module comment). `expr` is the access carrying the
 * source span; `member` the resolved member declaration. */
function lowerEnumMemberRead(
  L: Lowerer,
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  member: ts.EnumMember,
): IrExpr | null {
  const enumDecl = member.parent;
  if (!ts.isEnumDeclaration(enumDecl)) return null;
  const loc = locOf(expr);
  if (isAmbientEnumDecl(enumDecl)) {
    // An ambient enum's OBJECT is never defined — Node's transform emits
    // nothing for `declare enum` AND `declare const enum` alike (it does
    // NOT inline ambient const members the way tsc's emit would; Node is
    // the oracle, measured). Two worlds where the object IS defined stand
    // aside: stdlib/@types/node declarations describe real runtime values
    // (the SC2020-family member fences own those), and npm-declared enums
    // under --dynamic live in the embedded engine (the island paths own
    // them). What remains is the user's own `declare enum` — the
    // `declare const __VERSION__` stance: ReferenceError at the access.
    const sf = enumDecl.getSourceFile();
    if (L.isStdlibFile(sf) || (L.dynamic && L.isNpmFile(sf))) return null;
    // An ambient enum whose declaration file has a real runtime JS twin in
    // this program IS defined at runtime — protobufjs emits the enum OBJECT
    // beside its `.d.ts`, and Node loads that module and reads the member.
    // The `.d.ts` initializers are generated from the same source, so they
    // match the object; fold to the constant (the value Node produces)
    // instead of the ReferenceError stance below, which is correct only for
    // a bare `declare enum` with NO backing runtime. Folding also frees the
    // static binary from needing the (uncompilable, trapped) enum object.
    if (L.declTwinCompiled(sf)) {
      const twinValue = L.checker.getConstantValue(member);
      if (twinValue !== undefined && !(typeof twinValue === "number" && Number.isNaN(twinValue))) {
        return typeof twinValue === "string"
          ? { kind: "strLit", value: twinValue, type: STRING, loc }
          : { kind: "numLit", value: twinValue, type: F64, loc };
      }
    }
    const declared = L.mapTypeOf(L.typeOf(expr));
    if (!declared || declared.kind === "void") return null;
    return {
      kind: "libCall",
      fn: "global.undefRead",
      args: [{ kind: "strLit", value: enumDecl.name.text, type: STRING, loc }],
      type: declared,
      loc,
    };
  }
  const value = L.checker.getConstantValue(member);
  if (value === undefined || (typeof value === "number" && Number.isNaN(value))) {
    L.unsupported(
      "SC1090",
      expr,
      `the enum member '${enumDecl.name.text}.${memberNameText(member)}' (its value is not a compile-time constant — the initializer runs when the declaration executes)`,
    );
  }
  return typeof value === "string"
    ? { kind: "strLit", value, type: STRING, loc }
    : { kind: "numLit", value, type: F64, loc };
}

/** `E[<number>]` — the reverse mapping. Numeric members write reverse
 * entries in declaration order (merged declarations included), so the LAST
 * member carrying the index's value answers, exactly the object JS builds.
 * Only compile-time-constant indices lower; a matchless constant index is
 * Node's undefined, which the read's `string` type cannot carry — both
 * fence by name. */
function lowerEnumReverseRead(
  L: Lowerer,
  expr: ts.ElementAccessExpression,
  recvSym: ts.Symbol,
  decls: readonly ts.EnumDeclaration[],
  key: ts.Expression,
): IrExpr | null {
  const loc = locOf(expr);
  const enumName = recvSym.name;
  // Ambient: no object exists — the member-read stance.
  if (decls.every((d) => isAmbientEnumDecl(d))) {
    if (decls.some((d) => L.isStdlibFile(d.getSourceFile()) || (L.dynamic && L.isNpmFile(d.getSourceFile())))) {
      return null;
    }
    return {
      kind: "libCall",
      fn: "global.undefRead",
      args: [{ kind: "strLit", value: enumName, type: STRING, loc }],
      type: STRING,
      loc,
    };
  }
  // A mix of ambient and runtime declarations would need per-member
  // existence tracking; nothing needs it — fence through the generic path.
  if (decls.some((d) => isAmbientEnumDecl(d))) return null;
  const idx = foldConstIndex(L, key);
  if (idx === null) {
    L.unsupported(
      "SC1090",
      expr,
      `enum reverse lookups ('${enumName}[i]' where the index is a runtime value — only compile-time-constant indices lower)`,
    );
  }
  let name: string | null = null;
  for (const d of decls) {
    for (const member of d.members) {
      const v = L.checker.getConstantValue(member);
      if (typeof v === "number" && v === idx) name = memberNameText(member);
    }
  }
  if (name === null) {
    L.unsupported(
      "SC1090",
      expr,
      `'${enumName}[${idx}]' (no member of '${enumName}' has this value — Node answers undefined, which the reverse mapping's 'string' type cannot carry)`,
    );
  }
  return { kind: "strLit", value: name, type: STRING, loc };
}

/** A compile-time-constant NUMERIC index: a numeric literal, its negation,
 * or an enum member read whose constant is a number. */
function foldConstIndex(L: Lowerer, e: ts.Expression): number | null {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isNumericLiteral(x)) return Number(x.text);
  if (
    ts.isPrefixUnaryExpression(x) &&
    x.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(x.operand)
  ) {
    return -Number(x.operand.text);
  }
  if (ts.isPropertyAccessExpression(x)) {
    const sym = L.checker.getSymbolAtLocation(x.name);
    if (sym && sym.flags & ts.SymbolFlags.EnumMember) {
      const decl = L.checker.valueDeclarationOf(sym);
      if (decl && ts.isEnumMember(decl)) {
        const v = L.checker.getConstantValue(decl);
        if (typeof v === "number") return v;
      }
    }
  }
  return null;
}

/** The declaration statement. Ambient declarations emit nothing (Node's
 * type stripping drops them too). Runtime declarations whose members are
 * ALL compile-time constants also emit nothing: constant initializers have
 * no observable evaluation, member reads fold at their sites, and the
 * object's creation is only observable through object-valued uses — which
 * fence per site. A computed member's initializer is a runtime expression
 * Node evaluates at the declaration — dropping it would be observable, so
 * the declaration fences on that member. */
export function lowerEnumDeclaration(L: Lowerer, stmt: ts.EnumDeclaration): null {
  if (isAmbientEnumDecl(stmt)) return null;
  for (const member of stmt.members) {
    if (L.checker.getConstantValue(member) === undefined) {
      L.unsupported(
        "SC1090",
        member,
        `enums with computed members ('${memberNameText(member)}' — the initializer is a runtime expression evaluated when the declaration executes; only compile-time-constant enum members lower)`,
      );
    }
  }
  return null;
}

/** The identifier chokepoint's enum arm: the enum OBJECT used as a VALUE
 * (passed around, iterated, stored). Member reads never reach here (the
 * access hook claims them); everything else is the object itself, which
 * has no lowering. Returns false when the symbol is not an enum. */
export function fenceEnumObjectValue(L: Lowerer, expr: ts.Identifier, sym: ts.Symbol): void {
  if (enumBehind(L, sym) === null) return;
  L.unsupported(
    "SC1090",
    expr,
    `enum objects as values ('${expr.text}' — member reads like '${expr.text}.A' compile to constants; the object itself has no runtime representation)`,
  );
}
