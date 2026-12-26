/* The node:zlib stream lowering: the create* constructors with Node's options object, and the members ZlibBase adds to a
 * Transform (flush, params, reset, close, bytesWritten). The stream surface itself is lower-stream.ts's; the runtime is
 * scr_zlib_stream.c, which parses the options and validates them with Node's messages. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { isJsSourceFile, locOf } from "../program.js";
import { isDeclaredInAmbientModule } from "../types.js";
import { DYN, F64, IrExpr, IrType, SrcLoc, UNDEFINED_T, VOID, funcOf } from "../../ir/nodes.js";

const ZLIB_STREAM: IrType = { kind: "object", className: "%Transform" };

/** The mode numbers of scr_zlib_create_stream. */
const STREAM_MODES: Readonly<Record<string, number>> = {
  createInflate: 0, createInflateRaw: 1, createGunzip: 2, createUnzip: 3,
  createDeflate: 4, createDeflateRaw: 5, createGzip: 6,
};

const num = (value: number, loc: SrcLoc): IrExpr => ({ kind: "numLit", value, type: F64, loc });

/** `zlib.create*(options?)`. The zero-argument decompressors keep their own entry points (null); everything else goes through
 * the one that takes a mode and the options object. */
export function lowerZlibCreate(L: Lowerer, member: string, expr: ts.CallExpression): IrExpr | null {
  const mode = Object.hasOwn(STREAM_MODES, member) ? STREAM_MODES[member]! : null;
  if (mode === null) return null;
  if (mode < 4 && expr.arguments.length === 0) return null;
  if (expr.arguments.length > 1 || expr.arguments.some(ts.isSpreadElement)) {
    L.noLowering(`${member} with ${expr.arguments.length} arguments`, expr, "the signature is (options?)");
  }
  const loc = locOf(expr);
  const arg = expr.arguments[0];
  const opts: IrExpr = arg !== undefined
    ? L.lowerExprExpecting(arg, DYN)
    : { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc };
  return { kind: "libCall", fn: "zlib.createStream", args: [num(mode, loc), opts], type: ZLIB_STREAM, loc };
}

/** True when the member a property access names is one node:zlib's declarations put on a stream (not a program's own). A
 * JavaScript field assigned late is typed with the runtime stream class, which declares no such member at all: the call
 * lowers too, and the runtime answers Node's "is not a function" when the stream turns out not to be a zlib one. */
export function isZlibMember(L: Lowerer, access: ts.PropertyAccessExpression): boolean {
  // The receiver may be typed `InflateRaw | null`: the member is the non-null half's.
  const sym = L.checker.getPropertyOfType(L.checker.getNonNullableType(L.typeOf(access.expression)), access.name.text);
  if (sym === undefined) return isJsSourceFile(access.getSourceFile());
  const decls = L.checker.declarationsOf(sym);
  return decls.length > 0 &&
    decls.every((d) => L.isStdlibFile(d.getSourceFile()) && isDeclaredInAmbientModule(d as ts.Declaration, "zlib"));
}

export const ZLIB_STREAM_METHODS: ReadonlySet<string> = new Set(["flush", "params", "reset", "close"]);

function voidCallback(L: Lowerer, node: ts.Expression, what: string): IrExpr {
  const cb = L.lowerExprExpecting(node, funcOf([], VOID));
  if (cb.type.kind !== "func" || cb.type.params.length > 0) {
    L.noLowering(`${what} callbacks taking arguments`, node, "() => void callbacks are supported (listen for 'error' to observe failures)");
  }
  return cb;
}

/** A zlib stream's flush / params / reset / close. Null when the name is not one of them. */
export function lowerZlibStreamCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression): IrExpr | null {
  const member = access.name.text;
  if (!ZLIB_STREAM_METHODS.has(member) || !isZlibMember(L, access)) return null;
  const loc = locOf(call);
  const args = call.arguments;
  if (args.some(ts.isSpreadElement)) L.noLowering(`${member} with a spread argument`, call);
  const receiver = L.lowerExpr(access.expression);
  if (member === "reset") {
    if (args.length !== 0) L.noLowering("reset with arguments", call);
    return { kind: "libCall", fn: "zlib.reset", args: [receiver], type: VOID, loc };
  }
  if (member === "close") {
    if (args.length > 1) L.noLowering(`close with ${args.length} arguments`, call);
    const cb: IrExpr = args[0] !== undefined
      ? L.lowerExprExpecting(args[0], DYN)
      : { kind: "dynFrom", value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: DYN, loc };
    return { kind: "libCall", fn: "zlib.close", args: [receiver, cb], type: VOID, loc };
  }
  if (member === "params") {
    if (args.length !== 3) L.noLowering(`params with ${args.length} arguments`, call, "the signature is (level, strategy, callback)");
    const level = L.lowerExprExpecting(args[0]!, F64);
    const strategy = L.lowerExprExpecting(args[1]!, F64);
    return { kind: "libCall", fn: "zlib.params", args: [receiver, level, strategy, voidCallback(L, args[2]!, "params")], type: VOID, loc };
  }
  // flush(), flush(callback), flush(kind), flush(kind, callback)
  if (args.length > 2) L.noLowering(`flush with ${args.length} arguments`, call);
  let kindNode: ts.Expression | undefined;
  let cbNode: ts.Expression | undefined;
  if (args.length === 2) {
    [kindNode, cbNode] = [args[0], args[1]];
  } else if (args.length === 1) {
    if (L.mapTypeOf(L.typeOf(args[0]!))?.kind === "func") cbNode = args[0];
    else kindNode = args[0];
  }
  const kind = kindNode !== undefined ? L.lowerExprExpecting(kindNode, F64) : num(-1, loc);
  if (cbNode === undefined) return { kind: "libCall", fn: "zlib.flush", args: [receiver, kind], type: VOID, loc };
  return { kind: "libCall", fn: "zlib.flushCb", args: [receiver, kind, voidCallback(L, cbNode, "flush")], type: VOID, loc };
}

/** `stream.bytesWritten` on a zlib stream. */
export function lowerZlibStreamProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  if (expr.name.text !== "bytesWritten" || !isZlibMember(L, expr)) return null;
  return { kind: "libCall", fn: "zlib.bytesWritten", args: [L.lowerExpr(expr.expression)], type: F64, loc: locOf(expr) };
}

