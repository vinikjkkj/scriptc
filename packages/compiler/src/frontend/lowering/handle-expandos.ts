// Own properties a program stores on a runtime handle that has a property table
// (net.Socket and http.ClientRequest): a name Node does not put on the object is
// the program's own, so the write and the read go to that table through the
// boxed handle. A stored `then` makes the handle a thenable, as in Node.
import * as ts from "../ts7/adapter.js";
import { DYN, STRING, type IrExpr, type IrType, type SrcLoc } from "../../ir/nodes.js";
import { locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";

/** Every name Node itself has on the object (own and inherited, measured on v24):
 *  those keep their own lowering or refusal, never the program's table. */
const NODE_MEMBERS: Record<string, ReadonlySet<string>> = {
  httpClientReq: new Set(("_closed _contentLength _defaultKeepAlive _deferToConnect _ended _events _eventsCount _finish _flush " +
    "_flushOutput _hasBody _header _headerSent _implicitHeader _keepAliveTimeout _last _maxListeners _onPendingData " +
    "_removedConnection _removedContLen _removedTE _renderHeaders _send _storeHeader _trailer _writeRaw abort aborted " +
    "addListener addTrailers agent appendHeader chunkedEncoding clearTimeout closed connection cork destroy destroyed emit end " +
    "errored eventNames finished flushHeaders getHeader getHeaderNames getHeaders getMaxListeners getRawHeaderNames hasHeader " +
    "headersSent host insecureHTTPParser joinDuplicateHeaders listenerCount listeners maxHeaderSize maxHeadersCount " +
    "maxRequestsOnConnectionReached method off on onSocket once outputData outputSize parser path pipe prependListener " +
    "prependOnceListener protocol rawListeners removeAllListeners removeHeader removeListener res reusedSocket sendDate " +
    "setHeader setHeaders setMaxListeners setNoDelay setSocketKeepAlive setTimeout shouldKeepAlive socket socketPath " +
    "strictContentLength timeoutCb uncork upgradeOrConnect useChunkedEncodingByDefault writable writableCorked writableEnded " +
    "writableFinished writableHighWaterMark writableLength writableNeedDrain writableObjectMode write").split(" ")),
  netSocket: new Set(("_bytesDispatched _closeAfterHandlingError _connecting _destroy _events _eventsCount _final _getpeername " +
    "_getsockname _hadError _handle _host _maxListeners _onTimeout _parent _pendingData _pendingEncoding _read _readableState " +
    "_reset _server _sockname _undestroy _unrefTimer _writableState _write _writeGeneric _writev addListener address " +
    "allowHalfOpen autoSelectFamilyAttemptedAddresses bufferSize bytesRead bytesWritten closed compose connect connecting cork " +
    "destroy destroySoon destroyed drop emit end errored eventNames every filter find flatMap forEach getMaxListeners " +
    "getTypeOfService isPaused iterator listenerCount listeners localAddress localFamily localPort map off on once pause " +
    "pending pipe prependListener prependOnceListener push rawListeners read readable readableAborted readableBuffer " +
    "readableDidRead readableEncoding readableEnded readableFlowing readableHighWaterMark readableLength readableObjectMode " +
    "readyState reduce ref remoteAddress remoteFamily remotePort removeAllListeners removeListener resetAndDestroy resume " +
    "server setDefaultEncoding setEncoding setKeepAlive setMaxListeners setNoDelay setTimeout setTypeOfService some take " +
    "toArray uncork unpipe unref unshift wrap writable writableBuffer writableCorked writableEnded writableFinished " +
    "writableHighWaterMark writableLength writableNeedDrain writableObjectMode write").split(" ")),
};

function handleKind(L: Lowerer, e: ts.Expression): "netSocket" | "httpClientReq" | null {
  const kind = L.mapTypeOf(L.typeOf(e))?.kind;
  return kind === "netSocket" || kind === "httpClientReq" ? kind : null;
}

/** The boxed receiver and key of `handle.name` when `name` is the program's own
 *  property; null for every other access. */
export function handleExpando(L: Lowerer, access: ts.PropertyAccessExpression): { recv: IrExpr; key: IrExpr } | null {
  if (access.questionDotToken || !ts.isIdentifier(access.name)) return null;
  const kind = handleKind(L, access.expression);
  const name = access.name.text;
  // A type may declare the `then` the program is about to store (a thenable request).
  if (kind === null || NODE_MEMBERS[kind]!.has(name)) return null;
  if (name !== "then" && L.checker.getPropertyOfType(L.typeOf(access.expression), name) !== undefined) return null;
  const value = L.lowerExpr(access.expression);
  if (value.type.kind !== kind) return null;
  const loc = locOf(access);
  return { recv: { kind: "dynFrom", value, type: DYN, loc }, key: { kind: "strLit", value: name, type: STRING, loc } };
}

/** `handle.then(...)`: the program's stored `then`, invoked on the boxed handle. */
export function lowerHandleThenCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== "then") return null;
  if (call.arguments.some((a) => ts.isSpreadElement(a))) return null;
  const own = handleExpando(L, access);
  if (own === null) return null;
  const args = call.arguments.map((a) => L.lowerExprExpecting(a, DYN));
  if (args.some((a) => a.type.kind !== "dyn")) return null;
  return { kind: "dynInvoke", recv: own.recv, method: "then", calleeName: "then", args, type: DYN, loc: locOf(call) };
}

const storesThen = new WeakMap<ts.Program, Set<string>>();

/** Whether the program stores `then` on a handle of this kind anywhere. Walked
 *  only when such a handle is awaited, once per program. */
function programStoresThen(L: Lowerer, kind: string): boolean {
  let kinds = storesThen.get(L.program);
  if (kinds === undefined) {
    const found = new Set<string>();
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(n.left) && n.left.name.text === "then") {
        const k = handleKind(L, n.left.expression);
        if (k !== null) found.add(k);
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of L.program.getSourceFiles()) if (!sf.isDeclarationFile) visit(sf);
    storesThen.set(L.program, (kinds = found));
  }
  return kinds.has(kind);
}

/** `await handle`: the checked-dynamic await for a handle typed as a thenable,
 *  with the result checked back into the awaited type. null = not a thenable. */
export function awaitHandle(
  L: Lowerer, expr: ts.AwaitExpression, value: IrExpr, awaitDyn: (v: IrExpr, loc: SrcLoc) => IrExpr,
): IrExpr | null {
  const kind = value.type.kind;
  if (kind !== "netSocket" && kind !== "httpClientReq") return null;
  const loc = locOf(expr);
  if (L.checker.getPropertyOfType(L.typeOf(expr.expression), "then") === undefined) {
    if (programStoresThen(L, kind)) {
      L.unsupported("SC1090", expr,
        "awaiting a handle the program stores 'then' on, through a type that does not declare it (type the value as the thenable it is)");
    }
    return null;
  }
  const result: IrType | null = L.mapTypeOf(L.typeOf(expr));
  if (result === null) return null;
  const awaited = awaitDyn({ kind: "dynFrom", value, type: DYN, loc }, loc);
  return result.kind === "dyn" ? awaited : { kind: "dynCheck", value: awaited, type: result, loc };
}
