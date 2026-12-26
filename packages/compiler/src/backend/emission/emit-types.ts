/* Type-directed dispatch tables of the C emitter: the C spelling of every IR
 * type and the per-type runtime entry points (retain/release, box kinds,
 * array element kinds, map key/value kinds), plus C literal spelling. Pure
 * functions of IrType/values — every emission module leans on these, so they
 * live in ONE place with no emitter state. */
import { uc, ANY } from "./union-rep.js";
import type { IrBytesElem, IrType } from "../../ir/nodes.js";
import { isBlobArm, RUNTIME_EMITTER_CLASS, RUNTIME_ERROR_CLASSES, RUNTIME_STREAM_CLASSES } from "../../ir/nodes.js";
import {
  mangleClassRelease,
  mangleClassRetain,
  mangleClassStruct,
  mangleRecordRelease,
  mangleRecordRetain,
  mangleRecordStruct,
} from "../mangle.js";

export function cType(t: IrType): string {
  switch (t.kind) {
    case "f64":
      return "double";
    case "bool":
      return "bool";
    case "string":
      return "ScrStr *";
    case "array":
      return "ScrArr *";
    case "map":
    case "set":
      // Sets ARE the map runtime with the value slot unused (SCR_MAP_VAL_F64
      // storing a constant 0) — one struct, one RC family, one allocator.
      return "ScrMap *";
    // A WeakMap is NOT the map runtime with a flag: it does not retain its
    // keys and it is spliced by the key's own free path, so it is its own
    // struct and its own RC family (scr_weak.c).
    case "weakmap":
      return "ScrWeakMap *";
    case "regex":
      return "ScrRegex *";
    case "bigint":
      return "ScrBigInt *";
    case "keyobj":
      return "ScrKeyObject *";
    case "hash":
      return "ScrHash *";
    case "hmac":
      return "ScrHmac *";
    case "cipher":
    case "decipher":
      return "ScrCipher *";
    case "bytes":
      // One struct for every element kind (the runtime dispatches on the
      // stored elem tag) — exactly the ScrArr pattern.
      return "ScrBytes *";
    case "url":
      return "ScrUrl *";
    case "searchParams":
      return "ScrSearchParams *";
    case "symbol":
      return "ScrSym *";
    case "stats":
      return "ScrStats *";
    case "fileHandle":
      return "ScrFileHandle *";
    case "spawnRes":
      return "ScrSpawnRes *";
    case "child":
      return "ScrChild *";
    case "netServer":
      return "ScrNetServer *";
    case "netSocket":
      return "ScrNetSocket *";
    case "http2Session":
      return "ScrH2Session *";
    case "http2Stream":
      return "ScrH2Stream *";
    case "dgramSocket":
      return "ScrDgramSocket *";
    case "testCtx":
      return "ScrTestCtx *";
    case "httpReq":
      return "ScrHttpReq *";
    case "httpRes":
      return "ScrHttpRes *";
    case "httpClientReq":
      return "ScrHttpClientReq *";
    case "secureCtx":
      return "ScrSecureCtx *";
    case "abortSignal":
      return "ScrAbortSignal *";
    case "response":
      return "ScrResponse *";
    case "headers":
      return "ScrFetchHeaders *";
    case "requestInit":
      return "ScrFetchInit *";
    case "webStream":
      return "ScrResponse *";
    case "webReader":
      return "ScrWebReader *";
    case "request":
      // Declared so the union arm has a C type. Nothing constructs one —
      // see the IrType comment; the pointer is always NULL in practice.
      return "ScrRequest *";
    case "date":
      // Declared so the record field and the union arm have a C type.
      // Nothing constructs one -- see the IrType comment; the pointer is
      // always NULL in practice.
      return "ScrDate *";
    case "opaque":
      // A named stdlib handle (Blob, PromiseConstructor): the pointer is NULL
      // for a Blob, the immortal singleton for the PromiseConstructor.
      return isBlobArm(t) ? "ScrDyn *" : "ScrOpaque *";
    case "rtcPeerConnection":
      // Declared so the record field and the union arm have a C type.
      // Nothing constructs one yet -- see the IrType comment.
      return "ScrRtcPeerConnection *";
    case "rtcDataChannel":
      return "ScrRtcDataChannel *";
    case "abortController":
      return "ScrAbortController *";
    case "event":
      return "ScrEvent *";
    case "fsWatcher":
      return "ScrWatcher *";
    case "sqliteDb":
      return "ScrSqliteDb *";
    case "sqliteStmt":
      return "ScrSqliteStmt *";
    case "childStream":
      return "ScrChildStream *";
    case "procStream":
      // A SCALAR kind: the stream value IS its fd (1 = stdout, 2 =
      // stderr) — no heap, no refcount.
      return "double";
    case "func":
      return "ScrClosure *";
    case "classval":
      // ONE struct type for every class (the fields are class-independent).
      return "ScrClassObj *";
    case "object":
      // Runtime-provided error classes share the runtime's ScrError struct
      // (all four builtins have the same layout; user subclasses embed it
      // as their emitted struct's prefix).
      if (RUNTIME_ERROR_CLASSES.has(t.className)) return "ScrError *";
      // The runtime emitter class shares the runtime's ScrEmitter struct
      // (user subclasses embed its prefix in their emitted structs).
      if (t.className === RUNTIME_EMITTER_CLASS) return "ScrEmitter *";
      // The five runtime stream classes share ONE runtime struct (the
      // emitter prefix plus the stream-state pointer) — upcasts among
      // them and to ScrEmitter are pointer reinterprets.
      if (RUNTIME_STREAM_CLASSES.has(t.className)) return "ScrStream *";
      return `${mangleClassStruct(t.className)} *`;
    case "record":
      return `${mangleRecordStruct(t.shapeId)} *`;
    case "union":
      return "ScrUnion *";
    case "dyn":
      return "ScrDyn *";
    case "jsval":
      return "ScrJsval *";
    case "caught":
      return "ScrCaught *";
    case "promise":
      return "ScrPromise *";
    case "generator":
    // An async generator is the same ScrGen handle; only the resume
    // protocol differs (a promise instead of the record).
    case "asyncGenerator":
      return "ScrGen *";
    case "void":
      return "void";
    case "undefinedT":
    case "nullT":
      // Unit kinds have no C value form: they exist only as union arms
      // (the box carries the tag and nothing else) — a unit type asked to
      // declare a C value is an emitter bug.
      throw new Error(`emitter bug: ${t.kind} has no C value form`);
    default: {
      const _exhaustive: never = t;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** The retain call (+1, returns the value) for one refcounted type. */
export function retainCallC(type: IrType, expr: string): string {
  switch (type.kind) {
    case "string":
      return `scr_str_retain(${expr})`;
    case "array":
      return `scr_arr_retain(${expr})`;
    case "map":
    case "set":
      return `scr_map_retain(${expr})`;
    case "weakmap":
      return `scr_weak_retain(${expr})`;
    case "regex":
      return `scr_regex_retain(${expr})`;
    case "bigint":
      return `scr_big_retain(${expr})`;
    case "keyobj":
      return `scr_keyobj_retain(${expr})`;
    case "hash":
      return `scr_hash_retain(${expr})`;
    case "hmac":
      return `scr_hmac_retain(${expr})`;
    case "cipher":
    case "decipher":
      return `scr_cipher_retain(${expr})`;
    case "bytes":
      return `scr_bytes_retain(${expr})`;
    case "url":
      return `scr_url_retain(${expr})`;
    case "searchParams":
      return `scr_sp_retain(${expr})`;
    case "symbol":
      return `scr_sym_retain(${expr})`;
    case "stats":
      return `scr_stats_retain(${expr})`;
    case "fileHandle":
      return `scr_fh_retain(${expr})`;
    case "spawnRes":
      return `scr_spawn_res_retain(${expr})`;
    case "child":
      return `scr_child_retain(${expr})`;
    case "netServer":
      return `scr_net_server_retain(${expr})`;
    case "netSocket":
      return `scr_net_sock_retain(${expr})`;
    case "http2Session":
      return `scr_http2_session_retain(${expr})`;
    case "http2Stream":
      return `scr_http2_stream_retain(${expr})`;
    case "dgramSocket":
      return `scr_dgram_retain(${expr})`;
    case "testCtx":
      return `scr_testctx_retain(${expr})`;
    case "httpReq":
      return `scr_http_req_retain(${expr})`;
    case "httpRes":
      return `scr_http_res_retain(${expr})`;
    case "httpClientReq":
      return `scr_http_client_retain(${expr})`;
    case "secureCtx":
      return `scr_secure_ctx_retain(${expr})`;
    case "abortSignal":
      return `scr_abort_signal_retain(${expr})`;
    case "response":
      return `scr_response_retain(${expr})`;
    case "headers":
      return `scr_fetch_headers_retain(${expr})`;
    case "requestInit":
      return `scr_fetch_init_retain(${expr})`;
    case "webStream":
      return `scr_response_retain(${expr})`;
    case "webReader":
      return `scr_web_reader_retain(${expr})`;
    case "request":
      return `scr_request_retain(${expr})`;
    case "date":
      return `scr_date_retain(${expr})`;
    case "opaque":
      return isBlobArm(type) ? `scr_dyn_retain(${expr})` : `scr_opaque_retain(${expr})`;
    case "rtcPeerConnection":
      return `scr_rtc_peer_connection_retain(${expr})`;
    case "rtcDataChannel":
      return `scr_rtc_data_channel_retain(${expr})`;
    case "abortController":
      return `scr_abort_controller_retain(${expr})`;
    case "event":
      return `scr_event_retain(${expr})`;
    case "fsWatcher":
      return `scr_watcher_retain(${expr})`;
    case "sqliteDb":
      return `scr_sqlite_db_retain(${expr})`;
    case "sqliteStmt":
      return `scr_sqlite_stmt_retain(${expr})`;
    case "childStream":
      return `scr_child_stream_retain(${expr})`;
    case "func":
      return `scr_closure_retain(${expr})`;
    case "classval":
      // A no-op on the immortal static — kept for ownership uniformity.
      return `scr_classobj_retain(${expr})`;
    case "object":
      if (RUNTIME_ERROR_CLASSES.has(type.className)) return `scr_error_retain(${expr})`;
      if (type.className === RUNTIME_EMITTER_CLASS) return `scr_emitter_retain(${expr})`;
      if (RUNTIME_STREAM_CLASSES.has(type.className)) return `scr_stream_retain(${expr})`;
      return `${mangleClassRetain(type.className)}(${expr})`;
    case "record":
      return `${mangleRecordRetain(type.shapeId)}(${expr})`;
    case "promise":
      return `scr_promise_retain(${expr})`;
    case "generator":
    case "asyncGenerator":
      return `scr_gen_retain(${expr})`;
    case "union":
      return `${uc.retain(ANY, expr)}`;
    case "dyn":
      return `scr_dyn_retain(${expr})`;
    case "jsval":
      return `scr_jsval_retain(${expr})`;
    case "caught":
      return `scr_caught_retain(${expr})`;
    default:
      throw new Error(`emitter bug: retain of non-refcounted type ${type.kind}`);
  }
}

/** The release call for one owned refcounted value (all NULL-tolerant). */
export function releaseCallC(type: IrType, expr: string): string {
  switch (type.kind) {
    case "string":
      return `scr_str_release(${expr})`;
    case "array":
      return `scr_arr_release(${expr})`;
    case "map":
    case "set":
      return `scr_map_release(${expr})`;
    case "weakmap":
      return `scr_weak_release(${expr})`;
    case "regex":
      return `scr_regex_release(${expr})`;
    case "bigint":
      return `scr_big_release(${expr})`;
    case "keyobj":
      return `scr_keyobj_release(${expr})`;
    case "hash":
      return `scr_hash_release(${expr})`;
    case "hmac":
      return `scr_hmac_release(${expr})`;
    case "cipher":
    case "decipher":
      return `scr_cipher_release(${expr})`;
    case "bytes":
      return `scr_bytes_release(${expr})`;
    case "url":
      return `scr_url_release(${expr})`;
    case "searchParams":
      return `scr_sp_release(${expr})`;
    case "symbol":
      return `scr_sym_release(${expr})`;
    case "stats":
      return `scr_stats_release(${expr})`;
    case "fileHandle":
      return `scr_fh_release(${expr})`;
    case "spawnRes":
      return `scr_spawn_res_release(${expr})`;
    case "child":
      return `scr_child_release(${expr})`;
    case "netServer":
      return `scr_net_server_release(${expr})`;
    case "netSocket":
      return `scr_net_sock_release(${expr})`;
    case "http2Session":
      return `scr_http2_session_release(${expr})`;
    case "http2Stream":
      return `scr_http2_stream_release(${expr})`;
    case "dgramSocket":
      return `scr_dgram_release(${expr})`;
    case "testCtx":
      return `scr_testctx_release(${expr})`;
    case "httpReq":
      return `scr_http_req_release(${expr})`;
    case "httpRes":
      return `scr_http_res_release(${expr})`;
    case "httpClientReq":
      return `scr_http_client_release(${expr})`;
    case "secureCtx":
      return `scr_secure_ctx_release(${expr})`;
    case "abortSignal":
      return `scr_abort_signal_release(${expr})`;
    case "response":
      return `scr_response_release(${expr})`;
    case "headers":
      return `scr_fetch_headers_release(${expr})`;
    case "requestInit":
      return `scr_fetch_init_release(${expr})`;
    case "webStream":
      return `scr_response_release(${expr})`;
    case "webReader":
      return `scr_web_reader_release(${expr})`;
    case "request":
      return `scr_request_release(${expr})`;
    case "date":
      return `scr_date_release(${expr})`;
    case "opaque":
      return isBlobArm(type) ? `scr_dyn_release(${expr})` : `scr_opaque_release(${expr})`;
    case "rtcPeerConnection":
      return `scr_rtc_peer_connection_release(${expr})`;
    case "rtcDataChannel":
      return `scr_rtc_data_channel_release(${expr})`;
    case "abortController":
      return `scr_abort_controller_release(${expr})`;
    case "event":
      return `scr_event_release(${expr})`;
    case "fsWatcher":
      return `scr_watcher_release(${expr})`;
    case "sqliteDb":
      return `scr_sqlite_db_release(${expr})`;
    case "sqliteStmt":
      return `scr_sqlite_stmt_release(${expr})`;
    case "childStream":
      return `scr_child_stream_release(${expr})`;
    case "func":
      return `scr_closure_release(${expr})`;
    case "classval":
      return `scr_classobj_release(${expr})`;
    case "object":
      if (RUNTIME_ERROR_CLASSES.has(type.className)) return `scr_error_release(${expr})`;
      if (type.className === RUNTIME_EMITTER_CLASS) return `scr_emitter_release(${expr})`;
      if (RUNTIME_STREAM_CLASSES.has(type.className)) return `scr_stream_release(${expr})`;
      return `${mangleClassRelease(type.className)}(${expr})`;
    case "record":
      return `${mangleRecordRelease(type.shapeId)}(${expr})`;
    case "promise":
      return `scr_promise_release(${expr})`;
    case "generator":
    case "asyncGenerator":
      return `scr_gen_release(${expr})`;
    case "union":
      return `${uc.release(ANY, expr)}`;
    case "dyn":
      return `scr_dyn_release(${expr})`;
    case "jsval":
      return `scr_jsval_release(${expr})`;
    case "caught":
      return `scr_caught_release(${expr})`;
    default:
      throw new Error(`emitter bug: release of non-refcounted type ${type.kind}`);
  }
}

/** The runtime's box-kind tag for a boxed (captured) variable's type. */
export function boxKindC(t: IrType): string {
  switch (t.kind) {
    case "f64":
      return "SCR_BOX_F64";
    case "bool":
      return "SCR_BOX_BOOL";
    case "string":
      return "SCR_BOX_STR";
    case "array":
      return "SCR_BOX_ARR";
    case "func":
      return "SCR_BOX_FUNC";
    case "object":
    case "classval":
    case "record":
    case "union":
    case "map":
    case "set":
    // Boxable: the weak table is an ordinary refcounted pointer from the
    // box's point of view (scr_weak_retain_v/release_v), and boxing does
    // not change how its KEYS are held.
    case "weakmap":
    case "regex":
    case "bigint":
    case "keyobj":
    case "hash":
    case "hmac":
    case "cipher":
    case "decipher":
    case "url":
    case "searchParams":
    case "symbol":
    case "stats":
    case "fileHandle":
    case "spawnRes":
    case "child":
    case "netServer":
    case "netSocket":
    case "http2Session":
    case "http2Stream":
    case "dgramSocket":
    case "testCtx":
    case "httpReq":
    case "httpRes":
    case "httpClientReq":
    case "secureCtx":
    case "fsWatcher":
    case "sqliteDb":
    case "sqliteStmt":
    case "childStream":
    case "abortSignal":
    case "abortController":
    case "event":
    case "response":
    case "webStream":
    case "webReader":
    case "headers":
    case "requestInit":
    case "request":
    case "date":
    case "opaque":
    case "rtcPeerConnection":
    case "rtcDataChannel":
    case "bytes":
      throw new Error(`emitter bug: ${t.kind} boxes go through boxNewC, not boxKindC`);
    case "procStream":
      // Scalar (the fd double) — the f64 box carries it.
      return "SCR_BOX_F64";
    case "dyn":
      // dyn never rides capture boxes (frontend rejects dyn captures).
      throw new Error("emitter bug: box of dyn");
    case "jsval":
      throw new Error("emitter bug: jsval boxes go through boxNewC, not boxKindC");
    case "promise":
      // promises ride obj-boxes (boxNewC), never plain kind boxes
      throw new Error("emitter bug: promise boxes go through boxNewC");
    case "generator":
    case "asyncGenerator":
      // generators ride obj-boxes too (boxNewC — vAdapters carries the
      // ScrGen RC entry points; no trace, like child).
      throw new Error("emitter bug: generator boxes go through boxNewC");
    case "undefinedT":
    case "nullT":
    case "caught":
      // unit kinds never stand alone (and catch bindings never box), so
      // nothing to box
      throw new Error(`emitter bug: box of ${t.kind}`);
    case "void":
      throw new Error("emitter bug: box of void");
    default: {
      const _exhaustive: never = t;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** Where one kind's retain/release entry points come from, and under what
 * BASE name. THE one copy of that fact: `vAdapters` below and the LLVM
 * tier's `vAdapters`/`releaseSym`/`llFieldType` (llvm/shapes.ts) are all
 * pure derivations of this table, so they cannot drift from it — the
 * arrayElemIsRef stance, one level up. Before it existed the two backends
 * each carried their own hand-written switch and the LLVM copy had fallen
 * NINE kinds behind (bigint, keyobj, hash, hmac, cipher, decipher,
 * http2Session, http2Stream, abortSignal): not wrong, just narrow — every
 * one of them refused the tier and fell back to C for no reason.
 *
 * `runtime` — the runtime exports a `void *`-signature pair under exactly
 *   these names (its `_v` thunks). Both backends use the names verbatim;
 *   the LLVM tier additionally emits the `declare`s.
 * `emitted` — the program TU emits its own per-shape helper. C's helper is
 *   TYPED, so C appends `_v` (the emitted void*-thunk) wherever a container
 *   wants a function pointer; in LLVM every value is already `ptr`, so the
 *   base name IS the `_v` shape and serves both roles.
 * `direct`  — the runtime pair exists ONLY with its typed C signature (no
 *   `_v` thunk). Fine as a call target on either backend, but not as C
 *   function-pointer DATA, so C's `vAdapters` refuses it. `caught` is the
 *   only member: a catch-binding snapshot never enters a container.
 *
 * `null` means the kind carries no refcount at all — scalars, the unit
 * types, and procStream's bare fd. Deciding what THAT is stays with the
 * callers, because the two backends disagree on purpose: an unrefcounted
 * type reaching C's RC machinery is an emitter bug, while the LLVM tier
 * turns it into a loud SC3001 refusal and falls back. */
export type RcOrigin = "runtime" | "emitted" | "direct";

export interface RcAdapters {
  origin: RcOrigin;
  retain: string;
  release: string;
}

export function rcAdapters(t: IrType): RcAdapters | null {
  const rt = (retain: string, release: string): RcAdapters => ({ origin: "runtime", retain, release });
  switch (t.kind) {
    case "string":
      return rt("scr_str_retain_v", "scr_str_release_v");
    case "array":
      return rt("scr_arr_retain_v", "scr_arr_release_v");
    case "map":
    case "set":
      return rt("scr_map_retain_v", "scr_map_release_v");
    // No trace, deliberately. A WeakMap holds its keys weakly (so the
    // collector must not see them) and its values strongly but
    // opaquely. Tracing the values would be the first half of
    // ephemeron support and the wrong half on its own: it would keep a
    // value alive past its key. See the head of scr_weak.c.
    case "weakmap":
      return rt("scr_weak_retain_v", "scr_weak_release_v");
    case "regex":
      return rt("scr_regex_retain_v", "scr_regex_release_v");
    case "bigint":
      return rt("scr_big_retain_v", "scr_big_release_v");
    case "keyobj":
      return rt("scr_keyobj_retain_v", "scr_keyobj_release_v");
    case "hash":
      return rt("scr_hash_retain_v", "scr_hash_release_v");
    case "hmac":
      return rt("scr_hmac_retain_v", "scr_hmac_release_v");
    case "cipher":
    case "decipher":
      return rt("scr_cipher_retain_v", "scr_cipher_release_v");
    case "bytes":
      return rt("scr_bytes_retain_v", "scr_bytes_release_v");
    case "url":
      return rt("scr_url_retain_v", "scr_url_release_v");
    case "searchParams":
      return rt("scr_sp_retain_v", "scr_sp_release_v");
    case "symbol":
      return rt("scr_sym_retain_v", "scr_sym_release_v");
    case "stats":
      return rt("scr_stats_retain_v", "scr_stats_release_v");
    case "fileHandle":
      return rt("scr_fh_retain_v", "scr_fh_release_v");
    case "spawnRes":
      return rt("scr_spawn_res_retain_v", "scr_spawn_res_release_v");
    case "child":
      return rt("scr_child_retain_v", "scr_child_release_v");
    case "netServer":
      return rt("scr_net_server_retain_v", "scr_net_server_release_v");
    case "netSocket":
      return rt("scr_net_sock_retain_v", "scr_net_sock_release_v");
    case "http2Session":
      return rt("scr_http2_session_retain_v", "scr_http2_session_release_v");
    case "http2Stream":
      return rt("scr_http2_stream_retain_v", "scr_http2_stream_release_v");
    case "dgramSocket":
      return rt("scr_dgram_retain_v", "scr_dgram_release_v");
    case "testCtx":
      return rt("scr_testctx_retain_v", "scr_testctx_release_v");
    case "httpReq":
      return rt("scr_http_req_retain_v", "scr_http_req_release_v");
    case "httpRes":
      return rt("scr_http_res_retain_v", "scr_http_res_release_v");
    case "httpClientReq":
      return rt("scr_http_client_retain_v", "scr_http_client_release_v");
    case "secureCtx":
      return rt("scr_secure_ctx_retain_v", "scr_secure_ctx_release_v");
    case "abortSignal":
      return rt("scr_abort_signal_retain_v", "scr_abort_signal_release_v");
    case "response":
      return rt("scr_response_retain_v", "scr_response_release_v");
    case "headers":
      return rt("scr_fetch_headers_retain_v", "scr_fetch_headers_release_v");
    case "requestInit":
      return rt("scr_fetch_init_retain_v", "scr_fetch_init_release_v");
    case "webStream":
      return rt("scr_response_retain_v", "scr_response_release_v");
    case "webReader":
      return rt("scr_web_reader_retain_v", "scr_web_reader_release_v");
    case "request":
      return rt("scr_request_retain_v", "scr_request_release_v");
    case "date":
      return rt("scr_date_retain_v", "scr_date_release_v");
    case "opaque":
      return isBlobArm(t) ? rt("scr_dyn_retain_v", "scr_dyn_release_v") : rt("scr_opaque_retain_v", "scr_opaque_release_v");
    case "rtcPeerConnection":
      return rt("scr_rtc_peer_connection_retain_v", "scr_rtc_peer_connection_release_v");
    case "rtcDataChannel":
      return rt("scr_rtc_data_channel_retain_v", "scr_rtc_data_channel_release_v");
    case "abortController":
      return rt("scr_abort_controller_retain_v", "scr_abort_controller_release_v");
    case "event":
      return rt("scr_event_retain_v", "scr_event_release_v");
    case "fsWatcher":
      return rt("scr_watcher_retain_v", "scr_watcher_release_v");
    case "sqliteDb":
      return rt("scr_sqlite_db_retain_v", "scr_sqlite_db_release_v");
    case "sqliteStmt":
      return rt("scr_sqlite_stmt_retain_v", "scr_sqlite_stmt_release_v");
    case "childStream":
      return rt("scr_child_stream_retain_v", "scr_child_stream_release_v");
    case "func":
      return rt("scr_closure_retain_v", "scr_closure_release_v");
    case "classval":
      // No-ops on the immortal class object; the container machinery
      // stays uniform.
      return rt("scr_classobj_retain_v", "scr_classobj_release_v");
    case "union":
      return rt("scr_union_retain_v", "scr_union_release_v");
    case "promise":
      return rt("scr_promise_retain_v", "scr_promise_release_v");
    case "generator":
    case "asyncGenerator":
      return rt("scr_gen_retain_v", "scr_gen_release_v");
    case "dyn":
      return rt("scr_dyn_retain_v", "scr_dyn_release_v");
    case "jsval":
      return rt("scr_jsval_retain_v", "scr_jsval_release_v");
    case "caught":
      // Catch-binding snapshot boxes (ScrCaught): typed C signature only,
      // and none is needed — a caught value is read and rethrown, never
      // handed to a container as data.
      return { origin: "direct", retain: "scr_caught_retain", release: "scr_caught_release" };
    case "object":
      if (RUNTIME_ERROR_CLASSES.has(t.className)) {
        return rt("scr_error_retain_v", "scr_error_release_v");
      }
      if (t.className === RUNTIME_EMITTER_CLASS) {
        // Release dispatches through the stamped vtable, so a base-typed
        // release tears down a user subclass too.
        return rt("scr_emitter_retain_v", "scr_emitter_release_v");
      }
      if (RUNTIME_STREAM_CLASSES.has(t.className)) {
        // The five runtime stream classes share ONE runtime layout; the
        // `_v` pair dispatches teardown through the stamped vtable.
        return rt("scr_stream_retain_v", "scr_stream_release_v");
      }
      return { origin: "emitted", retain: mangleClassRetain(t.className), release: mangleClassRelease(t.className) };
    case "record":
      return { origin: "emitted", retain: mangleRecordRetain(t.shapeId), release: mangleRecordRelease(t.shapeId) };
    default:
      return null;
  }
}

/** The runtime `_v` (void*-signature) RC entry points for one refcounted
 * type — the currency of every generic container that must retain/release
 * payloads whose concrete struct it cannot know: union values, capture
 * boxes, promises, and the exception cell. Classes and records use their
 * emitted per-shape adapters; everything else has runtime-provided ones.
 * Bare symbol names — call sites prefix `&` where a fn ptr is passed.
 * Derived from `rcAdapters`, which is the table. */
export function vAdapters(t: IrType): { retain: string; release: string } {
  const a = rcAdapters(t);
  // A `direct` pair has no void*-thunk to hand a container, and `null` is
  // not refcounted at all: on the C side both are emitter bugs, exactly as
  // the hand-written switch's `default` used to report them.
  if (a === null || a.origin === "direct") throw new Error(`emitter bug: no RC adapters for ${t.kind}`);
  const sfx = a.origin === "emitted" ? "_v" : "";
  return { retain: `${a.retain}${sfx}`, release: `${a.release}${sfx}` };
}

/** Box accessor suffix: scalars stored unboxed, ref kinds as pointers. */
export function boxAccess(t: IrType): "f64" | "bool" | "ref" {
  // procStream is a scalar (the stream's fd double — boxKindC agrees with
  // SCR_BOX_F64), so its captures ride the f64 slot like any number.
  return t.kind === "f64" || t.kind === "procStream" ? "f64" : t.kind === "bool" ? "bool" : "ref";
}

/** C function-pointer cast for calling through a closure: the callee
 * receives its own ScrClosure first, then the declared params. */
export function cFnPtrCast(ft: IrType & { kind: "func" }): string {
  const params = ["ScrClosure *", ...ft.params.map((p) => cType(p).trim())].join(", ");
  return `(${cType(ft.ret).trim()} (*)(${params}))`;
}

/** The runtime's element-kind tag for an array's element type. Record/
 * object/union elements are SCR_ELEM_REF (void* slots + per-array RC entry
 * points); array elements answer SCR_ELEM_ARR here, but a CYCLE-CAPABLE
 * inner array rides SCR_ELEM_REF instead so the outer array's trace can
 * reach it — that answer needs emitter state, so construction goes through
 * CEmitter.arrNewC, which overrides this for traced-array elements. */
export function elemKindC(elem: IrType): string {
  switch (elem.kind) {
    case "f64":
      return "SCR_ELEM_F64";
    case "bool":
      return "SCR_ELEM_BOOL";
    case "string":
      return "SCR_ELEM_STR";
    case "array":
      return "SCR_ELEM_ARR";
    case "bytes":
      return "SCR_ELEM_BYTES";
    case "record":
    case "object":
    case "union":
    // Island handles are ordinary refcounted pointers (scr_jsval_retain/
    // release adapters) — `any[]` under --dynamic is a native array of
    // handles, one element per island value.
    case "jsval":
    // Spawned child handles (ChildProcess[] — the running-apps list):
    // ordinary refcounted pointers, no trace (they drop their closures at
    // reap, so never part of a cycle).
    case "child":
    // Server handles (ProxyServer[] — the [...set] drain of the auxiliary
    // registries): same refcounted-pointer story; listeners drop at close,
    // so a handle-in-array cycle is temporary like child's.
    case "netServer":
    // Socket and ClientRequest handles (an Agent's sockets / requests
    // buckets): refcounted pointers; their listeners drop at close, so a
    // handle-in-array cycle is temporary like netServer's.
    case "netSocket":
    case "httpClientReq":
    // Symbols (symbol[] — heterogeneous sentinel lists): refcounted
    // identity pointers holding only strings — no trace, no cycles ever.
    case "symbol":
    // Class objects ((typeof Shape)[] — the registry idiom): immortal
    // statics behind no-op RC adapters — no trace, no cycles ever;
    // indexOf/includes/=== are the REF kind's pointer identity, exactly
    // JS class identity.
    case "classval":
      return "SCR_ELEM_REF";
    // Closures: refcounted, cycle-headered (captures can reach back
    // through boxes), scr_closure_* `_v` adapters + scr_closure_trace_v.
    // Identity semantics (indexOf/includes/===) are the REF kind's
    // pointer identity — exactly JS function identity.
    case "func":
    // Map/Set elements: the ordinary refcounted ref, the same
    // storage a Map VALUE and an index-signature overflow already
    // use for a nested container.
    case "map":
    case "set":
    // Regex values: scr_regex_retain_v/release_v, no trace — a regex holds
    // only its bytecode and source. The derived-pattern idiom
    // `[bases].map(p => new RegExp(p))` builds real regex arrays, and
    // indexOf/includes/=== are the REF kind's pointer identity, which is
    // exactly JS object identity for RegExp values.
    case "regex":
    // Promise entries (Promise.all's food): refcounted and cycle-headered
    // — scr_promise_retain_v/release_v plus scr_promise_trace_v, the same
    // REF machinery record/object/union elements ride.
    case "promise":
    // BigInts are refcounted heap digits (scr_big_retain_v/release_v, no
    // trace — no references inside), so `bigint[]` is the ordinary ref
    // element. Arithmetic reads them back through the same slot.
    case "bigint":
    // Opaque crypto handles. Every one is an ordinary refcounted pointer
    // with runtime-provided `_v` adapters and nothing to trace: a KeyObject
    // holds parsed key material, a Hash/Hmac its digest state, a Cipher/
    // Decipher its stream state. None can reach back at the array holding
    // it, so a handle-in-array cycle is impossible — the `child`/
    // `netServer` story under a different spelling. `KeyObject[]` (a key
    // ring) and `Hash[]` (a rolling-digest column) are the idioms.
    case "keyobj":
    case "hash":
    case "hmac":
    case "cipher":
    case "decipher":
    // h2 session/stream handles: refcounted like the net pair, and their
    // listeners drop at settlement, so the session↔stream cycle breaks
    // there rather than through the array.
    case "http2Session":
    case "http2Stream":
    // The abort pair: refcounted, and CYCLE-CAPABLE — an element's
    // listener closure can capture the array holding it — so such arrays
    // construct through scr_arr_new_ref with a real trace.
    case "abortSignal":
    case "abortController":
    case "event":
    // A Response array traces (the response's parked body promise is a
    // real edge); a Headers array does not, and elemTraceC decides which
    // — the element CLASS is SCR_ELEM_REF for both.
    case "response":
    case "webStream":
    case "webReader":
    case "headers":
    // A RequestInit array traces (the init's signal edge); a Request array
    // holds nothing that can exist. elemTraceC decides which — the element
    // CLASS is SCR_ELEM_REF for both.
    case "requestInit":
    case "request":
    // A Date[] holds no edge either (nothing constructs a Date, and the
    // struct is a refcount and nothing else), so elemTraceC answers null
    // and the element CLASS is plain REF.
    case "date":
    // Generator handles (sync and async): the ordinary refcounted ref with the scr_gen_retain_v/release_v adapters and no trace -- a handle holds
    // its frame or fiber, never the array that holds the handle. `gens[i].next()` reads the element back through the same slot.
    case "generator":
    case "asyncGenerator":
    // A Blob[] or PromiseConstructor[] holds no edge either: REF, no trace.
    case "opaque":
    // Connection.incomingChannels in zapo is RTCDataChannel[]; the peer
    // connection is included for symmetry. Neither holds an edge, so
    // elemTraceC answers null and the element CLASS is plain REF.
    case "rtcPeerConnection":
    case "rtcDataChannel":
    // A dyn ELEMENT (`any[]` in a program or provenance source): one
    // refcounted ScrDyn* per slot, scr_dyn_retain_v/release_v (rcAdapters),
    // and scr_dyn_trace_v through traceAdapterC for cycle-capable arrays.
    // Holes hold the immortal undefined (absentElemC).
    case "dyn":
      return "SCR_ELEM_REF";
    case "url":
    case "searchParams":
    case "stats":
    case "fileHandle":
    case "spawnRes":
    case "dgramSocket":
    case "testCtx":
    case "httpReq":
    case "httpRes":
    case "secureCtx":
    case "fsWatcher":
    case "sqliteDb":
    case "sqliteStmt":
    case "childStream":
    case "procStream":
    case "caught":
    // WeakMap has no ScrArr element representation: mapTypeInner never
    // produces one, so `WeakMap[]` is refused in the frontend and this
    // arm is unreachable by construction, exactly like the others here.
    case "weakmap":
    case "undefinedT":
    case "nullT":
      // (promise, http2Session, http2Stream and abortSignal were listed
      // here too until the SCR_ELEM_REF group above grew to cover them.
      // A duplicate case label is DEAD — the first match wins — so the
      // four were already returning SCR_ELEM_REF and only this list still
      // claimed otherwise. esbuild flagged all four; they are dropped
      // rather than left to read as a contradiction.)
      // No ScrArr element representation for these kinds. Reaching here is
      // an internal error, NOT a user-facing refusal: the frontend's array
      // rule (mapTypeInner) leaves every one of them unmapped, so a program
      // spelling one gets SC2009 naming the element type. If this fires, the
      // two lists have drifted and the frontend gate is what needs the
      // entry — do not weaken this throw into a guess.
      throw new Error(`emitter bug: no array element representation for ${elem.kind}`);
    case "void":
      throw new Error("emitter bug: array of void");
    default: {
      const _exhaustive: never = elem;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** Does an array of this element construct through scr_arr_new_ref (RC
 * entry points carried as data) rather than plain scr_arr_new with a
 * ScrElemKind tag? This is elemKindC's own answer, so the two can never
 * disagree: exactly the kinds it tags SCR_ELEM_REF take the ref path.
 *
 * Cycle-capable inner ARRAYS also need the ref path — their SCR_ELEM_ARR
 * spelling would hide them from the outer array's trace — but that answer
 * needs emitter state, so the array case stays with the callers
 * (arrNewC/arrNewCall), which consult their trace fixpoint first.
 *
 * Both backends call this. Before it existed, the C emitter, the LLVM
 * emitter and elemKindC each carried their own hand-maintained list; they
 * drifted, and a kind missing from the C list ICEd instead of refusing
 * (`KeyObject[]`, `bigint[]`, `Hash[]`, `Cipher[]`). One list, no drift. */
export function arrayElemIsRef(elem: IrType): boolean {
  if (elem.kind === "array") return false; // caller's trace fixpoint decides
  try {
    return elemKindC(elem) === "SCR_ELEM_REF";
  } catch {
    // Unrepresentable: let the caller's own path raise its own error (the
    // C backend rethrows from elemKindC, LLVM raises LlvmUnsupportedError).
    return false;
  }
}

/** The runtime's element-kind tag for a bytes (typed array) type. */
export function bytesElemKindC(elem: IrBytesElem): string {
  switch (elem) {
    case "u8": return "SCR_BYTES_U8";
    case "u32": return "SCR_BYTES_U32";
    case "i32": return "SCR_BYTES_I32";
    case "f32": return "SCR_BYTES_F32";
    case "f64": return "SCR_BYTES_F64";
    case "i8": return "SCR_BYTES_I8";
    case "i16": return "SCR_BYTES_I16";
    case "u16": return "SCR_BYTES_U16";
    case "buf": return "SCR_BYTES_BUF";
    case "u8c": return "SCR_BYTES_U8C";
    case "f16": return "SCR_BYTES_F16";
    case "i64": return "SCR_BYTES_I64";
    case "u64": return "SCR_BYTES_U64";
  }
}

/** The runtime's ScrBytesNumKind tag + littleEndian flag per readNum/
 * writeNum kind token (the strLit args[0] the frontend mints). The
 * variable-width family's tokens map to sign + endian flags instead. */
export const BYTES_NUM_KIND_C: Record<string, { kind: string; le: boolean } | undefined> = {
  u8: { kind: "SCR_BN_U8", le: false },
  i8: { kind: "SCR_BN_I8", le: false },
  u16be: { kind: "SCR_BN_U16", le: false },
  u16le: { kind: "SCR_BN_U16", le: true },
  i16be: { kind: "SCR_BN_I16", le: false },
  i16le: { kind: "SCR_BN_I16", le: true },
  u32be: { kind: "SCR_BN_U32", le: false },
  u32le: { kind: "SCR_BN_U32", le: true },
  i32be: { kind: "SCR_BN_I32", le: false },
  i32le: { kind: "SCR_BN_I32", le: true },
  f32be: { kind: "SCR_BN_F32", le: false },
  f32le: { kind: "SCR_BN_F32", le: true },
  f64be: { kind: "SCR_BN_F64", le: false },
  f64le: { kind: "SCR_BN_F64", le: true },
};

/** The variable-width (read/writeUIntLE-style) kind tokens: sign + endian. */
export const BYTES_NUM_VAR_C: Record<string, { sign: boolean; le: boolean } | undefined> = {
  ube: { sign: false, le: false },
  ule: { sign: false, le: true },
  ibe: { sign: true, le: false },
  ile: { sign: true, le: true },
};

/** The runtime's ScrDataViewGet tag per dvGet* bytesIntrinsic method. */
export const DV_GET_KIND_C: Record<string, string> = {
  dvGetUint8: "SCR_DV_U8",
  dvGetInt8: "SCR_DV_I8",
  dvGetUint16: "SCR_DV_U16",
  dvGetInt16: "SCR_DV_I16",
  dvGetUint32: "SCR_DV_U32",
  dvGetInt32: "SCR_DV_I32",
  dvGetFloat32: "SCR_DV_F32",
  dvGetFloat64: "SCR_DV_F64",
  dvGetBigUint64Number: "SCR_DV_BIGU64",
  dvGetBigInt64Number: "SCR_DV_BIGI64",
};

/** The runtime's ScrDataViewGet tag per dvSet* bytesIntrinsic method (the
 * setters reuse the getter kinds). The BIG pair is absent BY DESIGN —
 * DV_BIG_SET_METHODS names it; those take scr_dataview_set_big, which
 * needs no tag. */
export const DV_SET_KIND_C: Record<string, string> = {
  dvSetUint8: "SCR_DV_U8",
  dvSetInt8: "SCR_DV_I8",
  dvSetUint16: "SCR_DV_U16",
  dvSetInt16: "SCR_DV_I16",
  dvSetUint32: "SCR_DV_U32",
  dvSetInt32: "SCR_DV_I32",
  dvSetFloat32: "SCR_DV_F32",
  dvSetFloat64: "SCR_DV_F64",
};

/** Runtime accessor suffix for an element type: arrays store f64 and bool
 * unboxed and everything refcounted as a pointer (`_ref`). */
export function elemAccess(elem: IrType): "f64" | "bool" | "ref" {
  return elem.kind === "f64" ? "f64" : elem.kind === "bool" ? "bool" : "ref";
}

/** Runtime suffix for a map's KEY kind (f64 with SameValueZero, or string
 * content) — the first suffix of the scr_map_* two-suffix family. */
export function mapKeyAccess(key: IrType): "f64" | "str" | "ref" {
  if (key.kind === "f64") return "f64";
  if (key.kind === "string") return "str";
  // Handle-kind SET elements (identity hashing — isSupportedSetElem);
  // Map keys proper stay f64/string.
  if (key.kind === "object" || key.kind === "record") return "ref";
  if (key.kind === "netServer" || key.kind === "symbol" || key.kind === "date") return "ref";
  // Promises hash by reference identity like the rest, and the set that
  // holds them is traced on the key side so the pending-task cycle is
  // collectable (scr_set_new_ref_traced).
  if (key.kind === "promise") return "ref";
  // A union element rides the ref-key API; the runtime hashes the box by
  // the value it carries (scr_set_new_union).
  if (key.kind === "union") return "ref";
  // A function value hashes by closure identity (isSupportedSetElem).
  if (key.kind === "func") return "ref";
  throw new Error(`emitter bug: map key of ${key.kind} (frontend rejects these)`);
}

/** One class byte per arm of a union that is a Set ELEMENT, the table the
 * runtime's SCR_MAP_KEY_UNION compares by: '0' scalar slot (number, boolean,
 * unit), '1' string (content), '2' bigint (value), '3' any other arm, an
 * object compared by identity. Interned as a string literal, so the set
 * borrows an immortal. */
export function unionKeyClasses(arms: readonly IrType[]): string {
  return arms
    .map((a) =>
      a.kind === "f64" || a.kind === "bool" || a.kind === "nullT" || a.kind === "undefinedT"
        ? "0"
        : a.kind === "string"
          ? "1"
          : a.kind === "bigint"
            ? "2"
            : "3",
    )
    .join("");
}

/** The runtime's key-kind/value-kind tags for scr_map_new. */
export function mapKeyKindC(key: IrType): string {
  const acc = mapKeyAccess(key);
  return acc === "str" ? "SCR_MAP_KEY_STR" : acc === "ref" ? "SCR_MAP_KEY_REF" : "SCR_MAP_KEY_F64";
}

export function mapValKindC(value: IrType): string {
  return value.kind === "f64"
    ? "SCR_MAP_VAL_F64"
    : value.kind === "bool"
      ? "SCR_MAP_VAL_BOOL"
      : "SCR_MAP_VAL_REF";
}

/** UTF-8 bytes as an unambiguous C string literal (octal escapes are always
 * three digits, so a following digit can never extend them — unlike \xHH). */
export function cStringLiteral(bytes: Buffer): string {
  let out = '"';
  for (const b of bytes) {
    if (b === 0x22) out += '\\"';
    else if (b === 0x5c) out += "\\\\";
    // '?' escapes to defuse TRIGRAPHS: under -std=c11 the preprocessor
    // rewrites `??=` (and the other eight `??x` sequences) INSIDE string
    // literals — an embedded JS `wasmBinaryFile ??= f()` would reach the
    // engine as `wasmBinaryFile #` and die as a SyntaxError. `\?` is
    // standard C, exactly for this.
    else if (b === 0x3f) out += "\\?";
    else if (b >= 0x20 && b < 0x7f) out += String.fromCharCode(b);
    else out += "\\" + b.toString(8).padStart(3, "0");
  }
  return out + '"';
}

/** JS shortest-roundtrip decimal re-parses to the identical double in C
 * (strtod is correctly rounded), so String(value) is a faithful C literal. */
export function cNumberLiteral(value: number): string {
  // ±Infinity and NaN numLits are real (the globals `Infinity`/`NaN`); C
  // spells them with math.h's INFINITY/NAN macros (the emitted unit always
  // includes math.h).
  if (value === Infinity) return "INFINITY";
  if (value === -Infinity) return "-INFINITY";
  if (Number.isNaN(value)) return "NAN";
  if (Object.is(value, -0)) return "-0.0"; // String(-0) is "0", which would lose the sign
  const text = String(value);
  // Integral shortest-roundtrip text ("118059162071741140000") would be a
  // C INTEGER literal — invalid beyond unsigned long long's range, and in
  // [2^63, 2^64) clang's unsigned-interpretation extension would let a
  // NEGATED literal wrap modulo 2^64, a silent wrong value; the ".0" keeps
  // every numLit a double literal (decimal parsing is correctly rounded
  // either way).
  return /[.eE]/.test(text) ? text : text + ".0";
}

/** `<type> <name>` with pointer types spaced C-style (`ScrStr *x`). */
export function cDecl(type: IrType, name: string): string {
  const t = cType(type);
  return t.endsWith("*") ? t + name : `${t} ${name}`;
}
