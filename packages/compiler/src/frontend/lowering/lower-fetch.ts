/* The static `fetch` surface: the call, the Response handle, and the
 * Headers view (scr_fetch_static.c).
 *
 * Until this file existed, every `fetch(...)` in a static build was its own
 * SC2012 — the ambient global lives behind requireDynamicApi — and the two
 * types the call answers had no static representation either. The refusal
 * moved rather than shrank if either half landed alone: map the types and
 * it reappears at the call; lower the call and it reappears at the
 * Response the call answers. They land together.
 *
 * `RequestInit` AND `Request` ARE MAPPED NOW, and the two paragraphs this
 * one replaced were right to refuse doing it by halves. They said: map the
 * two types and zapo's `WaFetchVersionOptions` record compiles, and the
 * rest of that function then surfaces as NEW refusals at sites that do not
 * exist today. Measured on a faithful reduction, that was exactly correct
 * — three of them, at `options.fetch ?? fetch`, at `const init:
 * RequestInit = {…}` and at the dispatcher write. What was wrong was only
 * the conclusion drawn from it, that the group could not be taken; it
 * lands here as one change, and the residue is one statement.
 *
 * A RequestInit VALUE carries exactly what scr_fetch_start takes and
 * nothing else. That is the whole design, and it is the same rule the
 * non-literal-init refusal below always stated: the compiler has to know
 * every key the program wrote, so the value is built by THIS file's key
 * walk (initLiteral) at the point the literal is written, and what it
 * stores is the folded head. Which is why no member of one reads back.
 *
 * WHAT IS LOWERED
 *   fetch(url)                       a string, a URL value, OR the ambient
 *                                    signature's own input UNION
 *                                    (`string | Request | URL`), dispatched
 *                                    by tag at the entry point
 *   fetch(url, <object literal>)     method / headers / body / signal
 *   fetch(url, initValue)            a `RequestInit`, or a `RequestInit |
 *                                    undefined` — the undefined arm is an
 *                                    ABSENT init, not an empty one
 *   const init: RequestInit = {…}    the same key walk, folded into a value
 *   response.ok / .status / .statusText / .url / .redirected / .bodyUsed
 *   response.headers                 the Headers view
 *   response.text() / .json() / .arrayBuffer() / .bytes()
 *   response.body                    `ReadableStream<Uint8Array> | null`:
 *                                    locked, cancel(), getReader(), and the
 *                                    reader's read(), releaseLock(), cancel()
 *                                    and closed (scr_fetch_body.c)
 *   headers.get(name) / .has(name)
 *
 * WHAT IS NOT, and why each is a refusal rather than an invention:
 *   - a NON-LITERAL init at the point one is BUILT. The options-record
 *     stance (lower-builtins.ts's fs.createReadStream comment): the
 *     runtime call has one fixed shape whose absent members are sentinels,
 *     so the compiler has to know every key the program wrote. Handed an
 *     opaque init it would have to ignore the keys it cannot see, and an
 *     ignored `signal` is a fetch that never aborts — silently. Passing an
 *     init VALUE around is fine precisely because it was built through
 *     that walk.
 *   - every MEMBER of a RequestInit value (requestInitMemberFence). The
 *     stored form is folded — header names lowercased and flattened, a
 *     string body already encoded — so a read would answer something other
 *     than what the program wrote.
 *   - `dispatcher`, in a literal or written through an assertion. MEASURED
 *     against Node v25.9.0: `fetch(url, { dispatcher })` really does call a
 *     plain object's `dispatch(opts, handler)` and wait for the handler's
 *     callbacks. There is no static representation for an engine object
 *     driving undici's handler protocol, and dropping the key would be a
 *     proxy silently ignored. This is the one refusal zapo still carries in
 *     wa-version-fetcher.ts.
 *   - the stream's tee / pipeTo / pipeThrough / values / async iteration
 *     and a BYOB reader: each is its own machinery, refused by name.
 *   - `new Response(...)` / `new Headers(...)` / `new Request(...)`.
 *     Nothing in reach constructs one, and a constructor that silently
 *     dropped its init would be worse than the fence. `Request` is a TYPE
 *     with no values at all: the union arm exists so the ambient signature
 *     maps, and scr_fetch_start_union's branch for it answers a rejected
 *     promise rather than reading a pointer that cannot be there.
 *   - `headers.forEach` / `entries` / `keys` / `values` / `getSetCookie`.
 *     Not needed by anything reachable, and each is its own iteration
 *     protocol.
 */
import * as ts from "../ts7/adapter.js";
import { newFnCtx, type Lowerer } from "./lowerer.js";
import { locOf } from "../program.js";
import {
  arrayOf,
  BOOL,
  BYTES_U8,
  DYN,
  F64,
  HEADERS_T,
  IrExpr,
  IrStmt,
  IrType,
  NULL_T,
  REQUESTINIT_T,
  RESPONSE_T,
  SrcLoc,
  STRING,
  typeKey,
  UNDEFINED_T,
  VOID,
  WEBREADER_T,
  WEBSTREAM_T,
} from "../../ir/nodes.js";
import { dispatcherCallPlan } from "../../ir/nodes.js";
import { fenceOrDropOptionKey } from "./surfaces.js";

const STREAM_HINT = "locked, cancel(reason) and getReader() are the supported body stream members";
const READER_HINT = "read(), releaseLock(), cancel(reason) and closed are the supported reader members";
const RESPONSE_HINT =
  "ok, status, statusText, url, redirected, bodyUsed, headers, body, and " +
  "text()/json()/arrayBuffer()/bytes() are the supported Response members";
const HEADERS_HINT = "get(name) and has(name) are the supported Headers members";

/** fetch's documented `init` keys (the WHATWG Request class's own member
 * list, which is what undici's RequestInit spells). A documented key this
 * slice does not lower fences BY NAME; an undocumented one drops exactly
 * as Node drops it. */
const FETCH_INIT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "body", "cache", "credentials", "duplex", "headers", "integrity",
  "keepalive", "method", "mode", "priority", "redirect", "referrer",
  "referrerPolicy", "signal", "window", "dispatcher",
]);

const INIT_HINT = "method, headers, body and signal are the lowered fetch init options";

const INIT_POINTED_HINTS: Record<string, string | undefined> = {
  cache: "there is no HTTP cache in this runtime, so every mode but the default would be a lie",
  credentials: "no cookie jar exists here, so 'include' could not include anything",
  keepalive: "there is no connection pool: every request dials its own socket",
  // MEASURED against Node v25.9.0, not assumed: a plain object with a
  // `dispatch` method really is honoured — `fetch(url, { dispatcher })`
  // calls it with (opts, handler) and waits for the handler's callbacks.
  // So there is nothing to drop quietly here; honouring it would mean
  // driving undici's handler protocol from a compiled program.
  //
  // The hint used to send the reader to NODE_USE_ENV_PROXY. That is true
  // of the ISLAND fetch (scr_fetch.c reads it, matching undici's
  // EnvHttpProxyAgent) and FALSE of this one: scr_fetch_static.c dials
  // the origin itself and has no proxy path at all — a fact this file's
  // header already states one line further down about CONNECT. Pointing
  // at an environment variable that changes nothing is worse than saying
  // there is no proxy support, so it says that.
  // A dispatcher this compiler can PROVE callable is now honoured
  // (dispatcherPlanFor / scr_fetch_dispatch.c). This hint is what is left
  // when the proof fails, and it says what the proof wanted: a record
  // with a `dispatch` method whose parameters are `unknown`. A
  // `dispatcher: unknown` or `: object` carries no proof it even HAS a
  // `dispatch`, and delegating through a guess is the one thing worse
  // than refusing — a closure called through the wrong C signature is
  // undefined behaviour, not a diagnosable failure.
  dispatcher:
    "undici's dispatcher must be a record with a dispatch(...args: unknown[]) or " +
    "dispatch(opts: unknown, handler: unknown) method for this build to call it; a " +
    "value whose shape does not prove that carries no proof it has a dispatch at all, " +
    "and this build's fetch has no proxy path of any other kind",
};

/** The dispatcher a program is writing onto a RequestInit, or null when
 * nothing about the value proves it is one.
 *
 * TWO shapes are accepted and they are told apart by TAG, never by
 * truthiness. That distinction is the whole point of this function and it
 * is MEASURED, not assumed: on Node v25.9.0 `fetch(url, { dispatcher:
 * undefined })` dials DIRECT, while `null`, `0`, `false`, `''` and `NaN`
 * every one of them REJECT (an AssertionError out of undici's own
 * `assert(dispatcher)`). A truthiness test would dial direct on all five —
 * a proxy silently bypassed, which is exactly the failure a fence on this
 * key exists to prevent, and exactly the failure a block found on the
 * WebSocket side of the same option.
 *
 *   a plain record        → delegate unconditionally.
 *   `record | undefined`  → delegate when the tag says present, dial
 *                           direct on the undefined arm.
 *
 * Everything else keeps its refusal, INCLUDING a union carrying a `null`
 * arm: Node's answer there is an assertion failure, and minting it would
 * mean reproducing an internal Node assert's text. Refusing is loud and
 * cannot be mistaken for either behaviour. */
interface DispatcherUse {
  /** The dispatcher RECORD value. */
  value: IrExpr;
  /** The record shape carrying `dispatch`. */
  recShapeId: string;
  /** `dispatch`'s own IrType, so the recordGet reads the right slot. */
  fnType: IrType;
  callKind: 0 | 1;
  retKind: 0 | 1 | 2;
}

function dispatcherPlanFor(
  L: Lowerer,
  t: IrType | null,
): Omit<DispatcherUse, "value"> | null {
  if (t === null || t.kind !== "record") return null;
  const getRecord = (id: string) => L.shapes.get(id);
  const call = dispatcherCallPlan(t, getRecord);
  if (call === null) return null;
  const fnType = getRecord(t.shapeId)?.fields.find((f) => f.name === "dispatch")?.type;
  if (fnType === undefined) return null;
  return { ...call, recShapeId: t.shapeId, fnType };
}

/** `init` with the dispatcher written onto it. Answers a fresh init
 * expression, so the literal path chains it onto the value it just built
 * and the statement path discards the answer.
 *
 * THERE IS NO TRUTHINESS TEST ANYWHERE ON THIS PATH, and that is the
 * point. Measured on Node v25.9.0: an `undefined` dispatcher dials DIRECT
 * while every other falsy one — `null`, `0`, `false`, `''`, `NaN` — REJECTS,
 * out of undici's own `assert(dispatcher)`. A truthiness test would dial
 * direct on all five: a proxy silently bypassed, which is the exact
 * failure a block found on the WebSocket side of this same option. None of
 * the six can reach here, because dispatcherPlanFor accepts only a
 * non-nullable RECORD whose `dispatch` shape is proved. Everything else,
 * `D | undefined` included, keeps its refusal and is told to narrow —
 * loud, and it cannot be mistaken for either of Node's two answers. */
function dispatchWrap(
  L: Lowerer,
  d: DispatcherUse,
  make: () => IrExpr,
  loc: SrcLoc,
): IrExpr {
  const set = (recv: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "fetch.initDispatch",
    args: [
      make(),
      { kind: "recordGet", obj: recv, shapeId: d.recShapeId, field: "dispatch", type: d.fnType, loc },
      { kind: "numLit", value: d.callKind, type: F64, loc },
      { kind: "numLit", value: d.retKind, type: F64, loc },
    ],
    type: REQUESTINIT_T,
    loc,
  });
  return set(d.value);
}

/** A dispatcher of an unproved shape as a dyn value. It must reach the runtime: a value this build cannot convert is a
 * refusal by name, never a dropped key (which would dial direct past the program's proxy). */
function dynDispatcherValue(L: Lowerer, node: ts.Expression): IrExpr {
  const lowered = L.lowerExpr(node);
  if (lowered.type.kind === "dyn") return lowered;
  if (!L.dynConvertible(lowered.type)) L.noLowering("this dispatcher value", node, INIT_POINTED_HINTS.dispatcher!);
  return { kind: "dynFrom", value: lowered, type: DYN, loc: locOf(node) };
}

function dynDispatchWrap(init: IrExpr, dispatcher: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "fetch.initDynDispatch", args: [init, dispatcher], type: REQUESTINIT_T, loc };
}

/** The URL argument. `string` passes through; a `URL` value serializes
 * through url.href, which is exactly what fetch does with one. */
function urlArg(L: Lowerer, node: ts.Expression, loc: SrcLoc): IrExpr {
  const lowered = L.lowerExpr(node);
  if (lowered.type.kind === "string") return lowered;
  if (lowered.type.kind === "url") {
    return { kind: "libCall", fn: "url.href", args: [lowered], type: STRING, loc };
  }
  L.badType(node, L.typeOf(node));
}

interface Init {
  method: IrExpr | null;
  /** True when `body` was WRITTEN as a string rather than as bytes —
   * fetch's content-type derivation reads the BodyInit's kind, which the
   * encoded bytes no longer carry. */
  bodyText: boolean;
  /** A flat [name, value, ...] string array (the object-literal form) or
   * a dyn (the `Record<string, string>` VALUE form) — never both. */
  headerPairs: IrExpr | null;
  headerDyn: IrExpr | null;
  body: IrExpr | null;
  signal: IrExpr | null;
  /** undici's `dispatcher`: the program's own dispatcher RECORD (or the
   * union carrying it), plus the C signature the compiler PROVED for its
   * `dispatch` member and the `undefined` arm's tag when the slot is
   * optional. Unlike every other key this one is not folded into the
   * request head — the init HOLDS it and the transfer delegates instead of
   * dialling. */
  dispatcher: DispatcherUse | null;
  /** `redirect`, a string the runtime checks as Node's Request does. */
  redirect: IrExpr | null;
  /** A dispatcher whose shape is not proved: the value as dyn, decided at run time. Never set with `dispatcher`. */
  dynDispatcher?: IrExpr | undefined;
}

/** The `headers` value. Two shapes reach the wire:
 *
 *   an OBJECT LITERAL   flattened here into [name, value, ...] so the
 *                       keys are compile-time known and a dashed key
 *                       ("content-type") needs no quoting story.
 *   anything else       coerced to a checked-dynamic value and walked at
 *                       runtime (scr_fetch_headers_from_dyn). This is the
 *                       `Record<string, string>` VARIABLE form, which is
 *                       what real code writes when it merges defaults.
 *
 * A `Headers` value is refused rather than accepted: this slice cannot
 * build one, so the only Headers in reach is a RESPONSE's, and forwarding
 * a response's headers into a request is a mistake worth naming. */
function headersValue(L: Lowerer, node: ts.Expression, into: Init, loc: SrcLoc): void {
  if (ts.isObjectLiteralExpression(node)) {
    const parts: IrExpr[] = [];
    for (const p of node.properties) {
      if (!ts.isPropertyAssignment(p)) {
        L.noLowering("a spread or shorthand key in a fetch headers literal", p,
          "{ 'name': value } entries are the lowered form");
      }
      const name = p.name;
      let key: IrExpr;
      if (ts.isIdentifier(name)) {
        key = { kind: "strLit", value: name.text, type: STRING, loc: locOf(name) };
      } else if (ts.isStringLiteralLike(name)) {
        key = { kind: "strLit", value: name.text, type: STRING, loc: locOf(name) };
      } else {
        L.noLowering("a computed key in a fetch headers literal", p,
          "the header name must be written, so the request head is known at compile time");
      }
      const v = L.lowerExpr(p.initializer);
      if (v.type.kind !== "string") L.badType(p.initializer, L.typeOf(p.initializer));
      parts.push(key, v);
    }
    into.headerPairs = { kind: "arrayLit", elems: parts, type: arrayOf(STRING), loc };
    return;
  }
  const lowered = L.lowerExpr(node);
  if (lowered.type.kind === "headers") {
    L.noLowering("a Response's Headers as a fetch request's headers", node,
      "spell the request's headers as a record — a response header list carries " +
      "hop-by-hop fields (content-length, content-encoding) that must not be resent");
  }
  if (lowered.type.kind === "dyn") {
    into.headerDyn = lowered;
    return;
  }
  // The static→dyn deep copy coerceToExpected applies at any 'unknown'
  // slot: the runtime walks the copy's own keys, so nothing aliases the
  // caller's record and a later write to it cannot change a request
  // already on the wire.
  if (!L.dynConvertible(lowered.type)) L.badType(node, L.typeOf(node));
  into.headerDyn = { kind: "dynFrom", value: lowered, type: DYN, loc };
}

/** The init OBJECT LITERAL, walked key by key. */
function initLiteral(L: Lowerer, node: ts.Expression, loc: SrcLoc): Init {
  const into: Init = { method: null, bodyText: false, headerPairs: null, headerDyn: null, body: null, signal: null, dispatcher: null, redirect: null };
  if (!ts.isObjectLiteralExpression(node)) {
    L.noLowering("fetch with a computed init argument", node,
      "an object literal is the lowered form: the request has one fixed shape and " +
      "an option this compiler cannot see would be an option silently dropped");
  }
  for (const p of node.properties) {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) {
      if (ts.isShorthandPropertyAssignment(p) && ts.isIdentifier(p.name)) {
        // `{ signal }` — the shorthand is the same entry with the same name.
        const key = p.name.text;
        const value = p.name;
        applyKey(L, p, key, value, into, loc);
        continue;
      }
      L.noLowering("a spread or computed key in a fetch init literal", p,
        "{ method, headers, body, signal } entries are the lowered form");
    }
    applyKey(L, p, p.name.text, p.initializer, into, loc);
  }
  return into;
}

function applyKey(
  L: Lowerer,
  prop: ts.ObjectLiteralElementLike,
  key: string,
  value: ts.Expression,
  into: Init,
  loc: SrcLoc,
): void {
  switch (key) {
    case "method": {
      const v = L.lowerExpr(value);
      if (v.type.kind !== "string") L.badType(value, L.typeOf(value));
      into.method = v;
      return;
    }
    case "headers":
      headersValue(L, value, into, loc);
      return;
    case "body": {
      const v = L.lowerExpr(value);
      if (v.type.kind === "string") {
        // utf8 — fetch's encoding for a string body, and the same
        // conversion `Buffer.from(s)` makes, so it reuses that row rather
        // than minting a second one.
        const enc: IrExpr = { kind: "strLit", value: "utf8", type: STRING, loc };
        into.body = { kind: "libCall", fn: "buffer.fromStr", args: [v, enc], type: BYTES_U8, loc };
        into.bodyText = true;
        return;
      }
      if (v.type.kind === "bytes") {
        into.body = v;
        return;
      }
      L.noLowering("a fetch body that is not a string or a Uint8Array", value,
        "string and Uint8Array/Buffer bodies are lowered; FormData, URLSearchParams and " +
        "streams each need a body representation this slice does not have");
    }
    case "signal": {
      const v = L.lowerExpr(value);
      if (v.type.kind !== "abortSignal") L.badType(value, L.typeOf(value));
      into.signal = v;
      return;
    }
    case "redirect": {
      const v = L.lowerExpr(value);
      if (v.type.kind !== "string") L.badType(value, L.typeOf(value));
      into.redirect = v;
      return;
    }
    case "dispatcher": {
      const plan = dispatcherPlanFor(L, L.mapTypeOf(L.typeOf(value)));
      into.dispatcher = plan === null ? null : { ...plan, value: L.lowerExpr(value) };
      into.dynDispatcher = plan === null ? dynDispatcherValue(L, value) : undefined;
      return;
    }
    default:
      fenceOrDropOptionKey(L, prop, key, "fetch init", FETCH_INIT_DOCUMENTED_OPTIONS, INIT_HINT, INIT_POINTED_HINTS);
  }
}

/** The two arguments every fetch entry point takes ahead of the optional
 * body and signal. Factored out because THREE spellings now build them —
 * the call with a literal init, the call with no init, and the
 * `RequestInit` VALUE constructor — and a fourth copy of the "GET" default
 * or of the header-fold choice is exactly how two spellings of one request
 * start diverging. */
function initHead(init: Init, loc: SrcLoc): { method: IrExpr; headers: IrExpr } {
  const method: IrExpr = init.method ?? { kind: "strLit", value: "GET", type: STRING, loc };
  // The header list is built by the runtime in both arms so the names are
  // folded in exactly one place: a literal's written names go through
  // _normalize, a record VALUE through _from_dyn.
  const headers: IrExpr =
    init.headerPairs !== null
      ? { kind: "libCall", fn: "fetch.headersNorm", args: [init.headerPairs], type: arrayOf(STRING), loc }
      : init.headerDyn !== null
        ? { kind: "libCall", fn: "fetch.headersFromDyn", args: [init.headerDyn], type: arrayOf(STRING), loc }
        : { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  return { method, headers };
}

/** The `RequestInit` VALUE expression for an already-walked init: the
 * four-way presence split that keeps an omitted body from becoming an
 * empty one. Shared by the literal-in-a-slot path and the union-input
 * call, so both build the identical handle. */
function initValueExpr(L: Lowerer, init: Init, loc: SrcLoc): IrExpr {
  const bare = (): IrExpr => {
    const { method, headers } = initHead(init, loc);
    const hasBody = init.body !== null;
    const hasSignal = init.signal !== null;
    const fn = hasBody
      ? hasSignal
        ? "fetch.initNewBodySignal"
        : "fetch.initNewBody"
      : hasSignal
        ? "fetch.initNewSignal"
        : "fetch.initNew";
    const args: IrExpr[] = [method, headers];
    if (hasBody) args.push(init.body!, { kind: "boolLit", value: init.bodyText, type: BOOL, loc });
    if (hasSignal) args.push(init.signal!);
    return { kind: "libCall", fn, args, type: REQUESTINIT_T, loc };
  };
  const whole = (): IrExpr =>
    init.redirect === null ? bare() : { kind: "libCall", fn: "fetch.initRedirect", args: [bare(), init.redirect], type: REQUESTINIT_T, loc };
  if (init.dynDispatcher !== undefined) return dynDispatchWrap(whole(), init.dynDispatcher, loc);
  return init.dispatcher === null ? whole() : dispatchWrap(L, init.dispatcher, whole, loc);
}

/** Is `t` exactly `RequestInit | undefined` — the slot an optional init
 * parameter takes? The undefined arm is an ABSENT init, told apart by tag
 * at the entry point, never an empty one. */
function optionalInitUnion(L: Lowerer, t: IrType): boolean {
  if (t.kind !== "union") return false;
  const arms = L.unions.get(t.unionId)?.arms ?? [];
  return (
    arms.length === 2 &&
    arms.some((a) => a.kind === "requestInit") &&
    arms.some((a) => a.kind === "undefinedT")
  );
}

/** The URL argument when it is the ambient signature's own INPUT UNION
 * (`string | Request | URL`, or any subset carrying the string arm). The
 * lowered union value, or null when the argument is not one — in which
 * case urlArg's single-type path takes it. */
function unionUrlArg(L: Lowerer, node: ts.Expression): IrExpr | null {
  const t = L.mapTypeOf(L.typeOf(node));
  if (t === null || t.kind !== "union") return null;
  const arms = L.unions.get(t.unionId)?.arms ?? [];
  if (arms.length === 0 || !arms.some((a) => a.kind === "string")) return null;
  if (arms.some((a) => a.kind !== "string" && a.kind !== "url" && a.kind !== "request")) return null;
  return L.lowerExpr(node);
}

/** An object literal in a `RequestInit` SLOT — `const init: RequestInit =
 * { … }`, an argument at a `RequestInit` parameter, a field of that type.
 * Null for every other literal, so lowerObjectLiteral keeps its record
 * path.
 *
 * The value is the SAME walk the call-site literal takes (initLiteral), so
 * `fetch(url, { … })` and `const i: RequestInit = { … }; fetch(url, i)`
 * cannot describe two different requests — one walk, one set of key
 * fences, one folded form. What is stored is that folded form, which is
 * why no member of the result can be read back: see requestInitMemberFence.
 *
 * The contextual type may be `RequestInit | undefined` (an optional
 * parameter's slot), which is the union the arm below accepts as well. */
export function lowerRequestInitLiteral(
  L: Lowerer,
  expr: ts.ObjectLiteralExpression,
  ctxType: ts.Type | undefined,
): IrExpr | null {
  if (L.dynamic || ctxType === undefined) return null;
  const mapped = L.mapTypeOf(ctxType);
  if (mapped === null) return null;
  const isInit =
    mapped.kind === "requestInit" ||
    (mapped.kind === "union" &&
      (L.unions.get(mapped.unionId)?.arms ?? []).some((a) => a.kind === "requestInit"));
  if (!isInit) return null;
  const loc = locOf(expr);
  return initValueExpr(L, initLiteral(L, expr, loc), loc);
}

/** Every member of a `RequestInit` value is a refusal, and this is the
 * one place that says so.
 *
 * It is NOT an omission. What the value holds is the FOLDED request head —
 * header names already lowercased and flattened into the wire list, a
 * string body already utf8-encoded — so `init.headers` would answer a
 * string array where the program wrote a record, and `init.body` a byte
 * array where it wrote a string. A read that answers something other than
 * what was written is the failure this whole slice is built to avoid, so
 * the read refuses and names the member.
 *
 * A WRITE lands here too, and `dispatcher` is the one that matters:
 * `(init as { dispatcher?: unknown }).dispatcher = d` is how a program
 * configures an undici proxy, Node v25.9.0 really does call that object's
 * `dispatch(opts, handler)` — measured, not assumed — and there is no
 * static representation for an engine object implementing undici's handler
 * protocol. Dropping the key would be a proxy silently ignored. */
export function requestInitMemberFence(L: Lowerer, node: ts.Node, name: string): never {
  const pointed = INIT_POINTED_HINTS[name];
  L.noLowering(
    `RequestInit.${name}`,
    node,
    pointed ??
      "a RequestInit value carries the FOLDED request head (lowercased header pairs, an " +
      "encoded body), not the members as they were written, so no member of one reads back; " +
      "write the options at the fetch call site instead",
  );
}

/** A WRITE to a member of a RequestInit value, THROUGH an assertion or
 * not: `(init as { dispatcher?: unknown }).dispatcher = d`.
 *
 * The assertion is why this needs its own test. `typeOf` on the receiver
 * answers the ASSERTED shape — an ordinary record — so nothing downstream
 * can tell what is being written to, and the write falls all the way to
 * "assignment to non-variables", a message that names neither the value
 * nor the reason. Peeling the assertions is what lets the refusal say
 * `RequestInit.dispatcher` and carry the pointed hint. Returns null when
 * the receiver is not a RequestInit, so every other write keeps its own
 * path. */
export function requestInitWriteFence(
  L: Lowerer,
  assign: ts.BinaryExpression,
  target: ts.PropertyAccessExpression,
): IrStmt | null {
  let recv: ts.Expression = target.expression;
  for (;;) {
    if (ts.isParenthesizedExpression(recv)) { recv = recv.expression; continue; }
    if (ts.isAsExpression(recv)) { recv = recv.expression; continue; }
    break;
  }
  if (L.mapTypeOf(L.typeOf(recv))?.kind !== "requestInit") return null;
  // `dispatcher` is the one member that is WRITTEN rather than read, and
  // it is now honoured when the value's shape PROVES a callable dispatch.
  // Everything else about a RequestInit still refuses, including a
  // dispatcher whose shape proves nothing: a closure called through the
  // wrong C signature is undefined behaviour rather than a diagnosable
  // failure, so declining is the loud direction.
  if (target.name.text === "dispatcher") {
    const plan = dispatcherPlanFor(L, L.mapTypeOf(L.typeOf(assign.right)));
    if (plan !== null) {
      const loc = locOf(assign);
      const use: DispatcherUse = { ...plan, value: L.lowerExpr(assign.right) };
      const initExpr = L.lowerExpr(recv);
      return {
        kind: "exprStmt",
        expr: dispatchWrap(L, use, () => initExpr, loc),
        loc,
      };
    }
  }
  if (target.name.text === "dispatcher") {
    const loc = locOf(assign);
    const initExpr = L.lowerExpr(recv);
    return { kind: "exprStmt", expr: dynDispatchWrap(initExpr, dynDispatcherValue(L, assign.right), loc), loc };
  }
  requestInitMemberFence(L, target, target.name.text);
}

/** USER-code `fetch(url)` / `fetch(url, init)` in a STATIC build.
 * Provenance, not the name: a user's own `fetch` never matches. Null for
 * anything that is not THE ambient fetch, so lowerCall keeps trying — and
 * null under --dynamic, where lowerFetchCall (lower-island.ts) still owns
 * the site and the island still mints the Response. */
export function lowerStaticFetchCall(L: Lowerer, call: ts.CallExpression): IrExpr | null {
  if (L.dynamic) return null;
  const callee = call.expression;
  if (!ts.isIdentifier(callee) || callee.text !== "fetch") return null;
  if (L.chainBlocked(call)) return null;
  const symbol = L.resolveValueSymbol(callee);
  if (symbol === null || symbol === undefined || !L.isStdlibSymbol(symbol)) return null;
  const loc = locOf(call);
  if (call.arguments.length < 1 || call.arguments.length > 2) {
    L.noLowering(
      `fetch with ${call.arguments.length} argument${call.arguments.length === 1 ? "" : "s"}`,
      call,
      "fetch(url) and fetch(url, init) are the shapes",
    );
  }
  // A UNION input (`string | Request | URL`) — the ambient signature's own
  // parameter type, which a program can now write because `typeof fetch`
  // maps. A forwarding stub (`const mine: typeof fetch = (input, init) =>
  // fetch(input, init)`) is the shape that needs it, and it is the shape
  // the `fetch` OPTION on an options record exists to let people write.
  // The arm is chosen at runtime by tag; the Request arm cannot be
  // inhabited and answers a rejected promise rather than reading a wild
  // pointer.
  const unionInput = unionUrlArg(L, call.arguments[0]!);
  if (unionInput !== null) {
    const promiseT: IrType = { kind: "promise", inner: RESPONSE_T };
    if (call.arguments.length === 1) {
      return { kind: "libCall", fn: "fetch.goUnion", args: [unionInput], type: promiseT, loc };
    }
    const initArg = call.arguments[1]!;
    const initT = L.mapTypeOf(L.typeOf(initArg));
    if (initT !== null && initT.kind === "requestInit") {
      return {
        kind: "libCall",
        fn: "fetch.goUnionInit",
        args: [unionInput, L.lowerExpr(initArg)],
        type: promiseT,
        loc,
      };
    }
    if (initT !== null && optionalInitUnion(L, initT)) {
      return {
        kind: "libCall",
        fn: "fetch.goValue",
        args: [unionInput, L.lowerExpr(initArg)],
        type: promiseT,
        loc,
      };
    }
    // An init LITERAL beside a union input: build the init as a VALUE
    // first, through the same walk, and hand it to the same entry.
    const lit = initLiteral(L, initArg, loc);
    return {
      kind: "libCall",
      fn: "fetch.goUnionInit",
      args: [unionInput, initValueExpr(L, lit, loc)],
      type: promiseT,
      loc,
    };
  }
  const url = urlArg(L, call.arguments[0]!, loc);
  // `fetch(url, initValue)` — the init held as a VALUE rather than written
  // at the call. One entry point, and it unpacks into the same transfer:
  // the two spellings cannot describe different requests.
  if (call.arguments.length === 2) {
    const argT = L.mapTypeOf(L.typeOf(call.arguments[1]!));
    // `RequestInit | undefined` reaches here too — a call through a
    // parameter (`function via(url, init?) { return fetch(url, init) }`,
    // which is what an injected fetch stub is). The undefined arm is an
    // ABSENT init, told apart by tag at the entry, never an empty one.
    const optInit =
      argT !== null &&
      argT.kind === "union" &&
      (() => {
        const arms = L.unions.get(argT.unionId)?.arms ?? [];
        return (
          arms.length === 2 &&
          arms.some((a) => a.kind === "requestInit") &&
          arms.some((a) => a.kind === "undefinedT")
        );
      })();
    if (argT !== null && (argT.kind === "requestInit" || optInit)) {
      return {
        kind: "libCall",
        fn: optInit ? "fetch.goInitOpt" : "fetch.goInit",
        args: [url, L.lowerExpr(call.arguments[1]!)],
        type: { kind: "promise", inner: RESPONSE_T },
        loc,
      };
    }
  }
  const init =
    call.arguments.length === 2
      ? initLiteral(L, call.arguments[1]!, loc)
      : { method: null, bodyText: false, headerPairs: null, headerDyn: null, body: null, signal: null, dispatcher: null, redirect: null };

  // A dispatcher was written at the call site. The four go* entries take a
  // folded head and no dispatcher, so this builds the init as a VALUE
  // through the SAME key walk and hands it to goInit — one transfer path,
  // and the two spellings cannot describe different requests.
  if (init.dispatcher !== null || init.dynDispatcher !== undefined || init.redirect !== null) {
    return {
      kind: "libCall",
      fn: "fetch.goInit",
      args: [url, initValueExpr(L, init, loc)],
      type: { kind: "promise", inner: RESPONSE_T },
      loc,
    };
  }
  const { method, headers } = initHead(init, loc);
  // Four entry points rather than sentinel arguments, the abort.abort /
  // abort.abortReason precedent: an omitted body is not an empty one (a
  // POST with `content-length: 0` is a different request from a GET), and
  // an omitted signal is not an unaborted one.
  const hasBody = init.body !== null;
  const hasSignal = init.signal !== null;
  const fn = hasBody
    ? hasSignal
      ? "fetch.goBodySignal"
      : "fetch.goBody"
    : hasSignal
      ? "fetch.goSignal"
      : "fetch.go";
  const args: IrExpr[] = [url, method, headers];
  if (hasBody) args.push(init.body!, { kind: "boolLit", value: init.bodyText, type: BOOL, loc });
  if (hasSignal) args.push(init.signal!);
  return { kind: "libCall", fn, args, type: { kind: "promise", inner: RESPONSE_T }, loc };
}

/** Property reads on a response / headers receiver. Null for every other
 * receiver, so the property chain keeps trying. */
export function lowerFetchProperty(L: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  const kind = L.mapTypeOf(L.typeOf(expr.expression))?.kind;
  if (kind === "requestInit") requestInitMemberFence(L, expr, expr.name.text);
  if (kind !== "response" && kind !== "headers" && kind !== "webStream" && kind !== "webReader") return null;
  if (!L.isStdlibMember(expr)) return null;
  const name = expr.name.text;
  const loc = locOf(expr);
  if (kind === "webStream") {
    if (name === "locked") return { kind: "libCall", fn: "webstream.locked", args: [L.lowerExpr(expr.expression)], type: BOOL, loc };
    if (name === "cancel" || name === "getReader") {
      L.unsupported("SC1090", expr, `ReadableStream.${name} as a value (call it directly)`);
    }
    L.noLowering(`ReadableStream.${name}`, expr, STREAM_HINT, L.checker.getSymbolAtLocation(expr.name));
  }
  if (kind === "webReader") {
    if (name === "closed") {
      return { kind: "libCall", fn: "webreader.closed", args: [L.lowerExpr(expr.expression)], type: { kind: "promise", inner: VOID }, loc };
    }
    if (name === "read" || name === "releaseLock" || name === "cancel") {
      L.unsupported("SC1090", expr, `ReadableStreamDefaultReader.${name} as a value (call it directly)`);
    }
    L.noLowering(`ReadableStreamDefaultReader.${name}`, expr, READER_HINT, L.checker.getSymbolAtLocation(expr.name));
  }
  if (kind === "headers") {
    if (name === "get" || name === "has") {
      L.unsupported("SC1090", expr, `Headers.${name} as a value (call it directly)`);
    }
    L.noLowering(`Headers.${name}`, expr, HEADERS_HINT, L.checker.getSymbolAtLocation(expr.name));
  }
  const receiver = (): IrExpr => L.lowerExpr(expr.expression);
  switch (name) {
    case "ok":
      return { kind: "libCall", fn: "resp.ok", args: [receiver()], type: BOOL, loc };
    case "status":
      return { kind: "libCall", fn: "resp.status", args: [receiver()], type: F64, loc };
    case "statusText":
      return { kind: "libCall", fn: "resp.statusText", args: [receiver()], type: STRING, loc };
    case "url":
      return { kind: "libCall", fn: "resp.url", args: [receiver()], type: STRING, loc };
    case "redirected":
      return { kind: "libCall", fn: "resp.redirected", args: [receiver()], type: BOOL, loc };
    case "bodyUsed":
      return { kind: "libCall", fn: "resp.bodyUsed", args: [receiver()], type: BOOL, loc };
    case "headers":
      return { kind: "libCall", fn: "resp.headers", args: [receiver()], type: HEADERS_T, loc };
    case "body": {
      const type: IrType = { kind: "union", unionId: L.unions.intern([WEBSTREAM_T, NULL_T]) };
      return { kind: "libCall", fn: "resp.body", args: [receiver()], type, loc };
    }
    case "text":
    case "json":
    case "arrayBuffer":
    case "bytes":
    case "clone":
    case "formData":
    case "blob":
      L.unsupported("SC1090", expr, `Response.${name} as a value (call it directly)`);
      break;
    default:
      break;
  }
  L.noLowering(`Response.${name}`, expr, RESPONSE_HINT, L.checker.getSymbolAtLocation(expr.name));
}

/** Method calls on a response / headers receiver. */
export function lowerFetchMethodCall(
  L: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (L.chainBlocked(call, access)) return null;
  const kind = L.mapTypeOf(L.typeOf(access.expression))?.kind;
  if (kind !== "response" && kind !== "headers" && kind !== "webStream" && kind !== "webReader") return null;
  if (!L.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if (kind === "webStream") {
    if (name === "getReader") {
      if (call.arguments.length !== 0) {
        L.noLowering("ReadableStream.getReader with options", call, "only the default reader exists here (no BYOB mode)");
      }
      return { kind: "libCall", fn: "webstream.getReader", args: [L.lowerExpr(access.expression)], type: WEBREADER_T, loc };
    }
    if (name === "cancel") return cancelCall(L, call, access, "webstream.cancel", loc);
    L.noLowering(`ReadableStream.${name}`, call, STREAM_HINT, L.checker.getSymbolAtLocation(access.name));
  }
  if (kind === "webReader") {
    if (name === "cancel") return cancelCall(L, call, access, "webreader.cancel", loc);
    if (name === "read" || name === "releaseLock") {
      if (call.arguments.length !== 0) {
        L.noLowering(`ReadableStreamDefaultReader.${name} with ${call.arguments.length} arguments`, call, `${name}() takes none`);
      }
      if (name === "releaseLock") {
        return { kind: "libCall", fn: "webreader.releaseLock", args: [L.lowerExpr(access.expression)], type: VOID, loc };
      }
      const answerT = L.mapTypeOf(L.typeOf(call));
      if (answerT === null || answerT.kind !== "promise" || answerT.inner.kind !== "record") {
        L.badType(call, L.typeOf(call));
      }
      return readCall(L, L.lowerExpr(access.expression), answerT.inner, loc);
    }
    L.noLowering(`ReadableStreamDefaultReader.${name}`, call, READER_HINT, L.checker.getSymbolAtLocation(access.name));
  }
  if (kind === "headers") {
    if (name === "get" || name === "has") {
      if (call.arguments.length !== 1) {
        L.noLowering(`Headers.${name} with ${call.arguments.length} arguments`, call,
          `${name}(name) is the shape`);
      }
      const receiver = L.lowerExpr(access.expression);
      const arg = L.lowerExpr(call.arguments[0]!);
      if (arg.type.kind !== "string") L.badType(call.arguments[0]!, L.typeOf(call.arguments[0]!));
      // get answers `string | null` — Node's absent arm is null, not "".
      if (name === "get") {
        const type: IrType = { kind: "union", unionId: L.unions.intern([STRING, NULL_T]) };
        return { kind: "libCall", fn: "headers.get", args: [receiver, arg], type, loc };
      }
      return { kind: "libCall", fn: "headers.has", args: [receiver, arg], type: BOOL, loc };
    }
    L.noLowering(`Headers.${name}`, call, HEADERS_HINT, L.checker.getSymbolAtLocation(access.name));
  }
  const body = (fn: "resp.text" | "resp.json" | "resp.arrayBuffer" | "resp.bytes", inner: IrType): IrExpr => {
    if (call.arguments.length !== 0) {
      L.noLowering(`Response.${name} with ${call.arguments.length} arguments`, call, `${name}() takes none`);
    }
    const receiver = L.lowerExpr(access.expression);
    return { kind: "libCall", fn, args: [receiver], type: { kind: "promise", inner }, loc };
  };
  switch (name) {
    case "text":
      return body("resp.text", STRING);
    case "json":
      // Node's `json()` answers the parsed document: `any` there, a
      // checked-dynamic value here, narrowed at the program's own read.
      return body("resp.json", DYN);
    case "arrayBuffer":
      return body("resp.arrayBuffer", BYTES_U8);
    case "bytes":
      return body("resp.bytes", BYTES_U8);
    default:
      break;
  }
  L.noLowering(`Response.${name}`, call, RESPONSE_HINT, L.checker.getSymbolAtLocation(access.name));
}

/** `cancel(reason?)` of the body stream or its reader. The server cannot
 * observe the reason, so it is evaluated, after the receiver, and dropped. */
function cancelCall(
  L: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  fn: "webstream.cancel" | "webreader.cancel",
  loc: SrcLoc,
): IrExpr {
  if (call.arguments.length > 1) {
    L.noLowering(`cancel with ${call.arguments.length} arguments`, call, "cancel(reason) is the shape");
  }
  let receiver = L.lowerExpr(access.expression);
  const type: IrType = { kind: "promise", inner: VOID };
  if (call.arguments.length === 0) return { kind: "libCall", fn, args: [receiver], type, loc };
  const held = L.declareHiddenLocal("%cancelled", receiver.type);
  const reason = L.lowerExpr(call.arguments[0]!);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: held.id, init: receiver, loc },
    { kind: "exprStmt", expr: reason, loc },
  ];
  receiver = { kind: "varRef", localId: held.id, type: receiver.type, loc };
  return { kind: "seqExpr", stmts, result: { kind: "libCall", fn, args: [receiver], type, loc }, type, loc };
}

/** `reader.read()`. The runtime answers a promise of bytes in which the empty
 * array means done (the transport delivers no empty chunk); the `{ value,
 * done }` record is built by a helper that runs INSIDE that promise's settle
 * (promise.claim), so it adds no microtask turn. One helper per record shape. */
function readCall(L: Lowerer, reader: IrExpr, recT: IrType & { kind: "record" }, loc: SrcLoc): IrExpr {
  const bytesT: IrType = { kind: "promise", inner: BYTES_U8 };
  const resultT: IrType = { kind: "promise", inner: recT };
  const funcType: IrType & { kind: "func" } = { kind: "func", params: [bytesT], ret: resultT };
  const key = `webread:${typeKey(recT)}`;
  let name = L.retagHelpers.get(key);
  if (!name) {
    name = `%webread.${L.retagHelpers.size}`;
    L.retagHelpers.set(key, name);
    const fnCtx = newFnCtx(true, null, funcType, recT);
    fnCtx.isAsync = true;
    L.fnStack.push(fnCtx);
    try {
      const p = L.declareHiddenLocal("p", bytesT);
      const v = L.declareHiddenLocal("v", BYTES_U8);
      const valueRef = (): IrExpr => ({ kind: "varRef", localId: v.id, type: BYTES_U8, loc });
      const fields = L.shapes.get(recT.shapeId)!.fields;
      const valueT = fields.find((f) => f.name === "value")!.type;
      const answer = (done: boolean): IrStmt => {
        const value = L.coerceToExpected(
          done ? { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc } : valueRef(), valueT);
        const record: IrExpr = {
          kind: "recordLit",
          fields: [{ name: "value", value }, { name: "done", value: { kind: "boolLit", value: done, type: BOOL, loc } }],
          type: recT,
          loc,
        };
        return { kind: "return", value: record, loc };
      };
      const empty: IrExpr = {
        kind: "bin", op: "===",
        left: { kind: "bytesIntrinsic", method: "byteLength", receiver: valueRef(), args: [], type: F64, loc },
        right: { kind: "numLit", value: 0, type: F64, loc },
        type: BOOL, loc,
      };
      L.liftedFns.push({
        name,
        params: [{ localId: p.id, name: p.name, type: bytesT }],
        returnType: recT,
        async: true,
        locals: L.ctx.locals,
        body: [
          { kind: "varDecl", localId: v.id, init: { kind: "libCall", fn: "promise.payloadRef", args: [{ kind: "varRef", localId: p.id, type: bytesT, loc }], type: BYTES_U8, loc }, loc },
          { kind: "if", cond: empty, then: [answer(true)], else_: null, loc },
          answer(false),
        ],
        loc,
      });
    } finally {
      L.fnStack.pop();
    }
  }
  const adaptId = L.promiseAdaptIds++;
  return {
    kind: "libCall",
    fn: "promise.claim",
    args: [
      { kind: "libCall", fn: "webreader.read", args: [reader], type: bytesT, loc },
      { kind: "numLit", value: adaptId, type: F64, loc },
      { kind: "closure", fnName: name, captures: [], type: funcType, loc },
    ],
    type: resultT,
    loc,
  };
}

