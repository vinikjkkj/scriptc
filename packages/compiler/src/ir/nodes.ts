/* scriptc IR — the only interface between frontend and backends.
 *
 * Design rules (node-by-node semantics are the per-node doc comments in THIS file; ir/validate.ts is the executable check):
 * - Plain JSON-safe discriminated unions: no classes, no parent pointers,
 *   no cycles. Cross-references are by string id.
 * - Every node carries `loc` (source span) and every expression carries its
 *   computed `type` — backends never re-derive types.
 * - Structured control flow (statement tree), not basic blocks: the only
 * current backend is C and there are no optimization passes yet. When a mid-end
 *   arrives, a structured→CFG lowering pass slots in after validation.
 * - The type union is deliberately written for extension (`dyn` shipped
 *   with JSON, `promise` with async). All switches over IrType/IrExpr/
 *   IrStmt must have exhaustive `never` default arms so adding a member
 *   turns into compile errors, not silent misbehavior.
 */

import { checkedAnswer, MEMO_CHECK, memoBypassed } from "./memo-check.js";

/** Byte-offset span in the original source file. */
export interface SrcLoc {
  file: string;
  start: number;
  end: number;
}

/* ── types ─────────────────────────────────────────────────────────────── */

/** The typed-array element kinds with a runtime representation: exactly
 * the constructors real CLI code reaches (Uint8Array/Buffer, Uint32Array,
 * Int32Array — the Atomics.wait sleep idiom's array — Float32Array). The
 * other TypedArray flavors stay frontend-fenced. */
/** `"buf"` is ArrayBuffer: the OPAQUE flavor. It shares the ScrBytes
 * representation (so `new Uint8Array(buf)` is the existing view/backing
 * alias, chain depth 1, and `.buffer` hands back the owner), but it is a
 * DISTINCT IR type from `bytes<u8>` — which is what lets `x instanceof
 * Uint8Array` discriminate an `ArrayBuffer | Uint8Array` union arm. It has
 * no elements: element size is 1 byte and indexing is refused (TS gives
 * ArrayBuffer no index signature, so the checker refuses it first). */
export type IrBytesElem = "u8" | "u32" | "i32" | "f32" | "f64" | "i8" | "i16" | "u16" | "buf" | "u8c" | "f16" | "i64" | "u64";

export type IrType =
  | { kind: "f64" }
  | { kind: "string" } // heap, refcounted, UTF-8
  | { kind: "bool" }
  | { kind: "array"; elem: IrType } // heap, refcounted, monomorphic elements
  /** ES `Map<K, V>` — heap, refcounted, insertion-ordered hash map with ONE
   * runtime representation (ScrMap) and type-directed key/value handling,
   * exactly the array pattern (never per-instantiation structs). Keys are
   * f64 or string (SameValueZero); values are f64, string, bool, record,
   * object, union, or array — anything isRefCounted or scalar EXCEPT
   * func/promise/dyn/jsval/map (frontend-fenced, validator-checked). */
  | { kind: "map"; key: IrType; value: IrType; weak?: true }
  /** ES `WeakMap<K, V>` — heap, refcounted, reference-identity keys held
   * WEAKLY (ScrWeakMap). NOT a Map with a flag: the table does not retain
   * its keys, and an entry is removed inside the key's own free path the
   * instant its refcount hits zero. That timing is a correctness
   * requirement rather than a policy — keys are compared by ADDRESS and
   * the string/cycle arenas recycle addresses, so an entry outliving its
   * key would let a later object land on the address and read the dead
   * key's value. Keys are therefore restricted to kinds whose death
   * reaches a chokepoint the runtime owns on EVERY route
   * (`isSupportedWeakKey`: bytes, arrays, user class instances (cycle-headed
   * by the weak-key fixpoint) and the dyn, which is keyed on its payload).
   * Records are refused: they width-coerce. Values are held STRONGLY, so a
   * value that reaches its own key keeps the pair alive until the table is
   * released; ephemerons are not implemented (the collector cannot see
   * through a table). See the head of scr_weak.c. */
  | { kind: "weakmap"; key: IrType; value: IrType }
  /** ES `Set<T>` — heap, refcounted, insertion-ordered. Map's sibling with
   * the value slot removed: ONE runtime representation (the backend lowers
   * sets onto the map runtime with a constant unit value), elements are
   * exactly Map's KEY types — f64 or string, SameValueZero. Same container
   * fences as map (no union arms, no array elements, no map values, no sets
   * of sets, not JSON-safe) and never cycle-capable: elements are scalars
   * or strings, which cannot point back. */
  | { kind: "set"; elem: IrType }
  /** A regular expression — heap, refcounted, IMMUTABLE. No lastIndex
   * statefulness exists: /g and /y are supported only inside
   * replace/replaceAll/split (where the iteration is internal), and test()
   * on them is rejected. Every regex value today originates from a literal,
   * which backends intern as ONE immortal static per (pattern, flags) pair
   * — bytecode compiles lazily at first use, is never freed, and the RC
   * audit ignores immortals. Deliberately narrower than string: no array
   * elements, no map keys/values, no union arms (a regex arm would have no
   * narrowing test), not JSON-safe. */
  | { kind: "regex" }
  /** A typed array / Node Buffer (Uint8Array, Uint32Array, Float32Array;
   * Buffer IS a Uint8Array subclass and shares the u8 kind) — heap,
   * refcounted, MUTABLE, fixed-length, with ONE runtime representation
   * (ScrBytes) that OWNS its storage: no views exist — subarray()/slice()
   * both COPY (documented divergence for subarray), `.buffer`/
   * `.byteOffset`/DataView are frontend-fenced. Element reads widen to
   * f64; writes coerce JS-exactly (ToUint8/ToUint32 modular truncation,
   * double→float rounding). OOB element access traps like arrays. Allowed
   * as array elements and union arms (tag-based narrowing, like url);
   * fenced out of map keys/values, set elements, and JSON. Holds only raw
   * bytes — never part of a cycle, no trace. */
  | { kind: "bytes"; elem: IrBytesElem }
  /** A WHATWG URL instance (scr_url.c): heap, refcounted, IMMUTABLE — the
   * parsed components are frozen at construction, so getters are pure
   * reads (the mutating lib setters are fenced). Constructed by `new URL`
   * and url.pathToFileURL libCalls. Holds only strings — never part of a
   * cycle, no trace. Allowed as a union arm (narrowing is tag-based, like
   * object arms); fenced out of array elements, map keys/values, and JSON
   * like regex. */
  | { kind: "url" }
  /** A URLSearchParams instance (scr_url.c): heap, refcounted, MUTABLE —
   * an ordered list of decoded (name, value) string pairs. Standalone
   * (`new URLSearchParams(...)`) or the LIVE view of a URL's query
   * (`u.searchParams` — cached on the URL, mutations re-serialize into
   * the URL's query so href reflects immediately). Holds only strings
   * plus at most the owning-URL edge (the URL never points back
   * owningly) — never part of a cycle, no trace. Same container rules
   * as url: union arms fine, arrays/maps/JSON fenced. */
  | { kind: "searchParams" }
  /** An ES symbol value (scr_symbol.c — linked only when the IR uses the
   * symbol surface): heap, refcounted, IMMUTABLE — a runtime-unique
   * IDENTITY whose pointer is the identity (`===` is a pointer compare;
   * equal descriptions are still distinct symbols, JS exactly). Holds at
   * most two strings (description + Symbol.for registry key) — never part
   * of a cycle, no trace. Constructed by `Symbol(desc?)` and
   * `Symbol.for(key)`; typeof answers "symbol"; truthiness is constant
   * true (every symbol is truthy). Allowed as union arms (tag-based
   * narrowing — `typeof u === "symbol"` is the test, like url), array
   * elements (SCR_ELEM_REF identity semantics, the child precedent), and
   * Set elements (identity hashing, SCR_MAP_KEY_REF — the netServer
   * precedent); fenced out of map keys/values and JSON (JSON.stringify
   * drops symbols in Node — silent divergence banned, reject instead).
   * Property KEYS stay frontend-fenced: static record/class shapes have
   * no symbol-keyed storage. */
  | { kind: "symbol" }
  /** An fs.Stats instance (statSync / fs.promises.stat): heap, refcounted,
   * IMMUTABLE — a snapshot of stat(2) results. Holds no references —
   * never part of a cycle, no trace. Same container rules as url: union
   * arms fine, arrays/maps/JSON fenced. */
  | { kind: "stats" }
  /** An fs/promises FileHandle (scr_lib.c's ScrFileHandle): heap,
   * refcounted, an OWNED descriptor plus the closed flag. It is a handle
   * kind rather than the raw fd for a correctness reason, not a cosmetic
   * one: close(2) returns the number to the OS free list, so a bare fd
   * that has been closed and reopened elsewhere reads the OTHER file's
   * bytes and reports success — a silent wrong answer with no diagnostic
   * anywhere. The handle remembers it was closed and answers Node's
   * `EBADF: file closed` rejection instead. Being a handle kind also
   * keeps it OUT of DYN_HANDLE_KINDS, so crossing the checked-dynamic
   * boundary, JSON, or an island is REFUSED loudly rather than silently
   * becoming a number. Holds no references — never part of a cycle, no
   * trace. Same container rules as stats. */
  | { kind: "fileHandle" }
  /** A child_process.spawnSync result (scr_child.c): heap, refcounted,
   * IMMUTABLE — the reaped child's status plus its captured utf8 stdout/
   * stderr. Holds only strings — never part of a cycle, no trace. Same
   * container rules as stats. */
  | { kind: "spawnRes" }
  /** A child_process.spawn handle (scr_child.c): heap, refcounted, the
   * ONE mutable builtin value kind — the event loop reaps the child and
   * fires its registered listeners (scr_async.c polls at quiescence).
   * Holds closures until the terminal event fires, then drops them (the
   * registry releases every listener at reap, so a listener capturing its
   * own child never cycles past reap — and every child IS reaped before
   * loop exit, Node's keep-alive semantics). Lean allocation, no trace:
   * the pre-reap closure edges are guaranteed dropped. Same container
   * rules as stats: union arms fine, arrays/maps/JSON fenced. */
  | { kind: "child" }
  /** A node:net server handle (scr_net.c — linked only when the IR uses
   * the net surface). Heap, refcounted, MUTABLE like child: the event
   * loop's net hook accepts connections and fires its listeners.
   * Listeners are held only until the handle settles ('close' fired, or
   * the exit-time cleanup) — the child ownership story, so lean
   * allocation, no trace header. Same container rules as child: union
   * arms fine, arrays/maps/JSON fenced. */
  | { kind: "netServer" }
  /** A node:net socket handle (accepted connection or net.connect
   * client) — the same runtime story as netServer. */
  | { kind: "netSocket" }
  | { kind: "http2Session" }
  | { kind: "http2Stream" }
  /** A node:dgram socket handle (scr_dgram.c — linked only when the IR
   * uses the dgram/dns surface). Heap, refcounted, MUTABLE like
   * netSocket: the loop's dgram hook delivers datagrams and fires its
   * listeners. Listeners are held only until the handle settles ('close'
   * fired, or the exit-time cleanup) — the netSocket ownership story, so
   * lean allocation, no trace header. Same container rules: union arms
   * fine, arrays/maps/JSON fenced. */
  | { kind: "dgramSocket" }
  /** A node:test TestContext handle (scr_test.c — linked only when the
   * IR uses the node:test surface). Heap, refcounted, no cycles (the
   * runner tree owns the children; the parent edge is a borrowed
   * back-pointer): a lean handle like dgramSocket. Test bodies receive
   * it as their parameter; t.test/t.skip/t.todo/t.diagnostic lower to
   * test.* libCalls on it. */
  | { kind: "testCtx" }
  /** A node:http server request (scr_http.c — the parsed head + the body
   * event lists; listeners drop when the body completes, the same
   * settle-releases-listeners story). http.Server itself is a netServer. */
  | { kind: "httpReq" }
  /** A node:http server response (the header list + framing state; holds
   * the socket, never listeners — lean, no trace). */
  | { kind: "httpRes" }
  /** A node:http CLIENT request handle (http.request/http.get — the
   * outbound head + body framing state over a net client socket, with the
   * response/error/timeout/close listener lists; listeners drop at
   * settlement like every other handle). The RESPONSE it delivers is an
   * httpReq — IncomingMessage is one type in Node too. */
  | { kind: "httpClientReq" }
  /** A piped child-output stream (child.stdout / child.stderr — spawn
   * with stdio ["ignore", "pipe", "pipe"]; scr_child.c). Heap, refcounted,
   * MUTABLE like child: the loop's reap pass services the pipe and fires
   * 'data'/'end' listeners, which drop at EOF (the settle-releases-
   * listeners story), so lean allocation, no trace header. Same container
   * rules as child: union arms fine (the checker's `Readable | null`), 
   * arrays/maps/JSON fenced. */
  | { kind: "childStream" }
  /** A process output stream as a FIRST-CLASS value (process.stdout /
   * process.stderr flowing into a `NodeJS.WritableStream` slot — the
   * prefixStream idiom). Representation is the raw FD as a double (1 or
   * 2): a SCALAR kind like f64 — no heap, no refcount, boxes ride
   * SCR_BOX_F64. Truthiness is object-true (Node's streams are objects).
   * The lowered surface is write(string); everything else fences. */
  | { kind: "procStream" }
  /** An fs.FSWatcher handle (scr_watch.c — linked only when the IR uses
   * fs.watch). Heap, refcounted, MUTABLE like child: the event loop's
   * watch hook drains the unit's kqueue (EVFILT_VNODE) and fires its
   * listeners. Listeners are held only until close() (or the exit-time
   * cleanup) — the child ownership story, so lean allocation, no trace
   * header. Same container rules as child: union arms fine (the
   * `FSWatcher | null` polling-fallback local), arrays/maps/JSON fenced. */
  | { kind: "fsWatcher" }
  /** A better-sqlite3 `Database` handle (scr_sqlite.c over the vendored
   * SQLite amalgamation — linked only when the IR uses one). Heap,
   * refcounted, MUTABLE (open/closed, and the engine's own page cache
   * behind it). Holds no reference to any program value — never part of
   * a cycle, no trace header. Union arms fine (`Database | null` is the
   * lazily-opened-connection idiom); arrays/maps/JSON fenced like every
   * other handle. */
  | { kind: "sqliteDb" }
  /** A better-sqlite3 `Statement` handle (scr_sqlite.c). Heap,
   * refcounted, MUTABLE — pluck/raw/expand/safeIntegers set a mode on it
   * and each answers the SAME statement, which is what makes
   * `db.prepare(s).pluck().get()` one object and not three. RETAINS its
   * database, so a statement outliving the binding that opened the
   * database still has a live sqlite3*; better-sqlite3 keeps the same
   * edge through its frozen `stmt.database`. */
  | { kind: "sqliteStmt" }
  /** A tls.SecureContext handle (scr_tls.c): heap, refcounted, IMMUTABLE —
   * a parsed cert/key pair (tls.createSecureContext({ cert, key })) that
   * an SNI callback answers per-servername. Holds no references — never
   * part of a cycle, no trace. Union arms fine (the `ctx?: SecureContext`
   * callback parameter is the `SecureContext | undefined` union); allowed
   * as a Map VALUE (the per-hostname context cache) like child; fenced out
   * of array elements and JSON like the other opaque handles. */
  | { kind: "secureCtx" }
  /** AbortSignal — the fetch-cancellation slice. A refcounted handle
   * that IS cycle-capable, and not accidentally: the canonical program
   *
   *     const onAbort = () => c.abort(signal.reason)
   *     signal.addEventListener('abort', onAbort, { once: true })
   *
   * writes signal -> closure -> signal on purpose. So the handle carries
   * a collector header and its listener vector is a TRACED edge (the
   * abort reason is not traced: no ScrDyn tracing exists anywhere in the
   * runtime, so a cycle through a reason payload is merely never
   * collected). It exists as a TYPE first: a signal is overwhelmingly an
   * optional field on an options record that the program never reads,
   * and mapping it is what lets those records compile. Values arrive
   * with the seven operations in lower-abort.ts; the statics
   * (abort/timeout/any), onabort and throwIfAborted still fence. */
  | { kind: "abortSignal" }
  /** AbortController — the signal's one writer. A refcounted handle
   * holding exactly one signal, minted with it and answered by .signal
   * with stable identity on every read. Cycle-capable through that edge:
   * a listener closure capturing the CONTROLLER closes the same loop one
   * hop longer, so the signal edge is traced too. Kept a DISTINCT kind
   * rather than folded onto the signal it owns: the two are different
   * objects in Node, and making controller.signal answer the controller
   * would be a silently wrong object rather than a refusal. */
  | { kind: "abortController" }
  /** Node's global `Event` — the value an 'abort' listener receives, and
   * what `new Event(type, init?)` builds (scr_event.c, link-gated by
   * moduleUsesEvent). A refcounted handle with a collector header: its
   * target/currentTarget are signals, and a listener may park the event
   * in a closure the signal owns, so both edges are traced. `target` and
   * `currentTarget` answer the AbortSignal (the only EventTarget with a
   * native representation) or null. */
  | { kind: "event" }
  /** A fetch Response — the handle scr_fetch_static.c mints when the
   * response HEAD arrives (not when the body ends: that is where Node
   * settles fetch's promise too). Refcounted and CYCLE-CAPABLE, through
   * exactly one edge: the parked body-consumer promise a `.text()` before
   * the body ended installs. A promise can reach a closure that reaches
   * the response, so the edge is traced; every other edge a Response owns
   * is a string, a byte array or an error, none of which can point back.
   * Distinct from `headers` for the same reason abortSignal is distinct
   * from abortController: they are two objects in Node, and answering one
   * for the other would be a silently wrong object rather than a
   * refusal. */
  | { kind: "response" }
  /** A fetch Headers view — the response's header list, names lowercased,
   * in arrival order. Refcounted but NOT cycle-capable: every edge it
   * owns is a string. It exists as a TYPE first, the abortSignal
   * argument: `Response.headers` appears in options records and return
   * positions that never read it, and mapping it is what lets those
   * compile. */
  | { kind: "headers" }
  /** A fetch `RequestInit` held as a VALUE rather than walked at the call
   * site. It carries exactly what scr_fetch_start takes and nothing else
   * — method, the folded header pair list, an optional body with its
   * text/bytes provenance, an optional signal — because that is the whole
   * of what this runtime can act on: an init able to hold a key the
   * transfer ignores would be a silently dropped option, which is the one
   * failure this slice exists to avoid.
   *
   * Refcounted and CYCLE-CAPABLE through one edge, the signal: an
   * AbortSignal owns a listener vector, a listener closure can capture the
   * init that holds the signal, and that closes the loop. Every other edge
   * it owns is a string, a string array or a byte array, none of which can
   * point back.
   *
   * NO member surface. `init.method` is a refusal, not a read: what is
   * stored is the FOLDED form (header names lowercased and flattened, a
   * string body already utf8-encoded), so answering a read would answer
   * something other than what the program wrote. */
  | { kind: "requestInit" }
  /** `response.body`: a web ReadableStream of bytes. The value is the
   * ScrResponse itself (same pointer and ownership); `webReader` is its
   * default reader, a handle of its own. scr_fetch_body.c. */
  | { kind: "webStream" }
  | { kind: "webReader" }
  /** A fetch `Request`. It exists as a TYPE ONLY — the arm the ambient
   * `fetch` signature spells in its input union (`string | Request |
   * URL`), and mapping it is what lets an options record carrying `typeof
   * fetch` compile. NOTHING in this compiler constructs one: `new
   * Request(...)` is a refusal, no lowering answers a Request and no
   * library entry point returns one. The runtime struct exists so the
   * union arm has a C type and the ownership machinery stays uniform; it
   * is never allocated. */
  | { kind: "request" }
  /** A `Date`. TYPE FIRST, exactly as `request` and `rtcPeerConnection`
   * are: mapping it is what lets a record carrying a `Date` member
   * compile at all. zapo's `CallStateData` (voip's `call/call-state.ts`)
   * is the measured case — `connectedAt?: Date`, `acceptedAt?: Date`,
   * `endedAt?: Date` — and before this kind existed the record type
   * itself reported SC2009, a TYPE-level stop (a build error), which
   * was the single remaining error between voip's
   * package entry and a binary.
   *
   * NOTHING in this compiler constructs one. `new Date(...)` as a VALUE
   * stays fenced (lower-builtins.ts's Date slice: only `Date.now()`,
   * `Date.UTC()` and the COMPOSED `new Date(ms?).getTime()` /
   * `.toISOString()` lower), and every MEMBER refuses through
   * surfaces.ts's stdlibMemberFence. So the handle is representable and
   * inert, and the pointer is always NULL in practice.
   *
   * Deliberately a refcounted HANDLE and not the f64 epoch it would fit
   * in. A scalar would answer `true` for `d1 === d2` on two distinct
   * Dates with the same milliseconds, where node answers `false`, and it
   * would make `if (new Date(0))` false where node makes it true —
   * silent wrong answers in a surface whose whole value here is that it
   * cannot produce one. Not cycle-capable: the struct holds a refcount
   * and nothing else, so traceAdapterC answers null. */
  | { kind: "date" }
  /** A standard-library value type the program can NAME but nothing in this
   * compiler builds: `Blob`, `PromiseConstructor`. TYPE FIRST, exactly as
   * `request`, `date` and `rtcPeerConnection` are, and for the same reason: a
   * record or union that mentions the type has no representation at all
   * without it, so mysql2's `QueryValues` (a union with a `Blob` arm) and
   * `Connection.promise(promiseImpl?: PromiseConstructor)` could not map. One
   * kind with a NAME rather than one kind per type: the representation is the
   * same refcount-only handle (ScrOpaque, scr_opaque.c), and the name is what
   * keeps `Blob` and `PromiseConstructor` distinct types (typeKey, typeEquals
   * and the union arm order all read it).
   *
   * Always truthy (a JS object), refcount-only so never a cycle question, no
   * JSON surface. Every MEMBER still refuses through the standard-library
   * fence, so the handle is representable and inert. The only producer is a
   * lowering that names one: the global `Promise` value is the immortal
   * PromiseConstructor singleton (scr_opaque_promise_ctor); a Blob is never
   * built, so its pointer is always NULL. */
  | { kind: "opaque"; name: string }
  /** An `RTCPeerConnection`. Like `request` above it is a TYPE FIRST:
   * mapping it is what lets zapo's `Connection` record -- whose
   * `peerConnection` field is typed `RTCPeerConnection | null` -- compile
   * at all, and what lets the `Map<string, Connection>` holding those
   * records compile with it. Every MEMBER still refuses through the
   * standard-library fence (surfaces.ts's stdlibMemberFence), so the
   * handle is representable and inert: nothing in this compiler
   * constructs one yet.
   *
   * Refcounted rather than scalar so the ownership machinery stays
   * uniform with every other handle, and NOT cycle-capable: the struct
   * holds a refcount and nothing else, so traceAdapterC answers null and
   * no container ever traces one. */
  | { kind: "rtcPeerConnection" }
  /** An `RTCDataChannel`. The peer connection's companion, and the same
   * type-first stance -- but note it is genuinely held in an ARRAY:
   * zapo's `Connection.incomingChannels` is `RTCDataChannel[]`. That is
   * why this kind stays OUT of NO_ARRAY_ELEM_KINDS and answers
   * SCR_ELEM_REF from elemKindC, following `request` rather than the
   * sqlite handles. */
  | { kind: "rtcDataChannel" }
  /** Heap, refcounted closure. `rest` marks a VARIADIC JS function (a
   * `...args` rest parameter, or a zero-param function body reading
   * `arguments` — test/common's mustCall wrapper): the lifted function
   * takes one extra trailing `ScrDyn *` param — a dyn ARRAY carrying the
   * call's arguments from index params.length on — which the dyn call
   * thunk builds per call. `params` stays the DECLARED (non-rest) list
   * (fn.length semantics). Rest-marked values are only ever CALLED
   * through the dyn boundary (boxed thunks); direct static calls box
   * first (lower-calls). */
  | {
      kind: "func";
      params: IrType[];
      ret: IrType;
      rest?: true;
      restAbi?: "jsval";
      /** The LAST entry of `params` is a declared REST slot, not a fixed
       * parameter -- `(...args: unknown[]) => T`, mapped as a signature
       * rather than lowered from a declaration.
       *
       * It is a different fact from `rest` above, which marks the
       * UNSPELLED trailing dyn array a boxed thunk fills. Here the slot IS
       * spelled: the ABI is one dyn holding the packed arguments, which is
       * exactly the ABI of a fixed `(x: unknown) => T`, and mapType used to
       * throw the distinction away. That made the two signatures the same
       * IrType and therefore the same record shape -- harmless while
       * nothing called such a value from OUTSIDE the compiler, and a silent
       * wrong answer the moment something did: scr_ws_dispatch.c has to
       * choose between handing a dispatcher [opts, handler] and handing it
       * opts, and the two are indistinguishable without this.
       *
       * It participates in typeKey AND typeEquals, deliberately: a marker
       * that split the key without splitting equality would leave two
       * "equal" types interning to different shapes. */
      restIn?: true;
    }
  /* Arbitrary-precision integer (ScrBigInt) — heap, refcounted. Never
   * implicitly convertible with f64: JS itself refuses to mix them in
   * arithmetic, so the fence is the language's, not ours. */
  | { kind: "bigint" }
  /* A node:crypto KeyObject over X25519/Ed25519 (ScrKeyObject) — heap,
   * refcounted, secret wiped on the last release. */
  | { kind: "keyobj" }
  /** A node:crypto Hash over sha256/sha512/sha1 (ScrHash) — heap,
   * refcounted, MUTABLE: `update` appends to the message the handle will
   * digest, `digest` hashes what accumulated. The fused chain
   * `createHash(a).update(d).digest(e)` still lowers to ONE libCall with
   * no handle at all; this kind exists for the shapes that fusion cannot
   * see — a handle stored in a variable, passed to a function, updated in
   * a loop, returned. Holds only bytes, so it is never part of a cycle
   * and has no trace. Container rules follow url's: union arms are fine
   * (tag-based narrowing), arrays/maps/JSON are fenced. */
  | { kind: "hash" }
  /** A node:crypto Hmac (ScrHmac) — Hash's twin, the same handle with a
   * key beside the message. Distinct from hash so the two cannot be
   * confused: a keyed MAC and a bare digest are different answers, and
   * the value model is the only place that distinction survives. */
  | { kind: "hmac" }
  /** A node:crypto Cipher / Decipher (ScrCipher) — the AES-256 handle
   * createCipheriv and createDecipheriv mint. TWO kinds, not one with a
   * direction flag: @types/node spells them apart (Cipher vs Decipher,
   * and the GCM subclasses of each), so the value model can keep
   * getAuthTag off a decryptor and setAuthTag off an encryptor by TYPE
   * rather than by a runtime check. Mutable, refcounted, holds only
   * bytes — never part of a cycle, no trace. */
  | { kind: "cipher" }
  | { kind: "decipher" }
  | { kind: "object"; className: string } // heap, refcounted class instance
  /** The class STATIC side as a value — `typeof C`, the type of the class
   * name itself and of `new (…) => T` constructor-typed slots. Runtime
   * representation is the per-class IMMORTAL class object (ScrClassObj:
   * preorder interval, construct thunk, .name string) emitted once per
   * classRef-referenced class — so identity `===` is one pointer compare
   * and retains/releases are no-ops on the immortal (the regex-literal
   * discipline; isRefCounted says true for container/RC uniformity).
   * Values of `classval:C` are C's class object or a STRICT DESCENDANT's —
   * the object kind's nominal, upcast-only story — and every legal flow
   * preserves the constructor ABI (upcast requires the descendant's
   * completed ctor signature to equal C's), which is what makes `newValue`
   * completion against C's one signature sound. Allowed in locals,
   * globals, params, returns, class/record fields, capture boxes, array
   * elements, Map VALUES, and union arms; fenced out of Map keys, Set
   * elements, JSON, dyn/jsval conversion, and ToString. */
  | { kind: "classval"; className: string }
  /** Structural record shape (object literal / interface / type alias over
   * data properties). `shapeId` indexes IrModule.records; the frontend
   * interns shapes structurally, so equal shapeId ⇔ equal shape and
   * typeEquals may compare ids alone. Heap, refcounted, monomorphic. */
  | { kind: "record"; shapeId: string }
  /** Tagged union (`A | B`). `unionId` indexes IrModule.unions; the frontend
   * interns unions structurally (canonical identity = the sorted arm list),
   * so equal unionId ⇔ equal arm set and typeEquals may compare ids alone.
   * Values are heap, refcounted, IMMUTABLE tagged boxes: a runtime tag (the
   * arm's index in the canonical order) plus one payload slot. */
  | { kind: "union"; unionId: string }
  /** A dynamic value — the type of `unknown` (JSON.parse results and
   * unknown-typed locals/params/returns). Runtime representation is a
   * refcounted JSON dyn tree (ScrDyn). Deliberately NARROW: a dyn value can
   * be stored in locals/globals, passed as a param/call arg, returned,
   * validated with a checked cast (`dynCheck`), CALLED (`dynCall` — the
   * dyn's function kind, boxed closures with per-call argument checks),
   * and captured by closures (an untraced obj-box: cycles through dyn are
   * never collected, SEMANTICS.md); it can NOT ride record/class fields,
   * array elements, union arms, or the exception cell, and every other
   * operation on it (property access, arithmetic, truthiness, `===`,
   * console.log, ...) is frontend-rejected with a "validate with 'as
   * <type>' first" hint — or, in JavaScript sources, met with per-site
   * checked lowerings (SEMANTICS.md 115-117). */
  | { kind: "dyn" }
  /** An island value handle — the type of `any` under --dynamic. Runtime
   * representation is a refcounted cell (ScrJsval) owning one embedded-
   * engine value. Same deliberate NARROWNESS as dyn (locals/globals/
   * params/args/returns only — never record/class fields, array elements,
   * union arms, or capture boxes), but the OPPOSITE operational stance:
   * where every operation on dyn is frontend-rejected, operations on
   * jsval compile to engine calls (jsOp) with JS-exact semantics, and
   * exits back to static types are validated (jsExit). Exists only when
   * the frontend runs with the dynamic option; static builds never see
   * this kind. */
  | { kind: "jsval" }
  /** A catch binding — the type of `catch (e)`'s local, and NOTHING else
   * (never params, returns, fields, arms, elements, globals, captures).
   * Runtime representation is a refcounted snapshot box (ScrCaught) holding
   * the taken exception: a kind tag plus the payload. Even NARROWER than
   * dyn: the only expressions a caught value may appear in are `caughtTest`
   * (kind/instanceof tests), `caughtNarrow` (checker-trusted extraction
   * under a proven test), and the `rethrow` statement — the frontend
   * rejects every other use with the narrowing hint. */
  | { kind: "caught" }
  | { kind: "promise"; inner: IrType } // heap, refcounted, settled-once
  /** A sync generator object (`function*`'s result — scr_async.c's ScrGen):
   * heap, refcounted, MUTABLE — a paused fiber plus the typed value
   * channels. `yieldT` is what `yield e` sends OUT (never yields → the
   * frontend picks the channel off the declared/inferred Generator type;
   * a generator that never yields still carries the type's slot), `retT`
   * what `return v` completes with (VOID when the type carries no return
   * value — the done result's value is then the undefined arm), `nextT`
   * what `.next(v)` sends IN (the yield expression's result type). Lean
   * allocation, NO cycle header: a suspended fiber's stack is untraceable
   * by construction, so a generator captured into a cycle its own locals
   * hold is a documented leak (the abandoned-fiber audit note covers
   * generators still suspended at exit). Fenced out of union arms (no
   * narrowing test — the map/set rule), map keys/values, set elements,
   * array elements, and JSON. */
  | { kind: "generator"; yieldT: IrType; retT: IrType; nextT: IrType }
  /** The object an `async function*` call answers. Deliberately a SEPARATE
   * kind from `generator` rather than a flag on it: every exhaustive
   * switch over IrType kinds has to name it, so a path that would have
   * treated an async generator as a synchronous one fails to compile
   * instead of silently resuming a fiber that is allowed to await. Its
   * `.next()` answers `promise<IteratorResult>`, not the record. */
  | { kind: "asyncGenerator"; yieldT: IrType; retT: IrType; nextT: IrType }
  /** The `undefined` unit type — a payload-less arm kind. Representable
   * ONLY as a union arm (`string | undefined`) or as the type of a
   * `unitLit` on its way into a `unionWrap`; it can never stand alone in
   * locals, globals, record/class fields, array elements, params, or
   * returns (the frontend maps standalone `undefined` to void in return
   * position and rejects it in value position — see mapType). A union
   * instance holding a unit arm carries the tag and NO payload; backends
   * may intern ONE immortal instance per (union, tag). */
  | { kind: "undefinedT" }
  /** The `null` unit type — same fences and representation as undefinedT.
   * Unlike undefinedT it is JSON-representable: JSON `null` matches a
   * nullT arm in dynCheck, and a null-armed union stringifies as `null`. */
  | { kind: "nullT" }
  | { kind: "void" }; // return position only

/** The ref kinds whose values are JS OBJECTS for truthiness: always true
 * ([] and {} included) — toBool accepts them (the operand still evaluates;
 * the test is constant), and per-union truthiness helpers answer their
 * arms with `true`. */
export const REF_TRUTHY_KINDS: ReadonlySet<string> = new Set([
  // symbol is not a JS object, but every symbol is truthy — the same
  // constant-true answer.
  "symbol",
  "array", "map", "set", "regex", "url", "searchParams", "stats", "spawnRes", "child",
  "fileHandle",
  "netServer", "netSocket", "http2Session", "http2Stream", "dgramSocket", "testCtx", "httpReq", "httpRes", "httpClientReq",
  "secureCtx", "abortSignal", "abortController", "event", "fsWatcher", "childStream", "procStream", "bytes", "func", "object", "record", "promise",
  // A Database and a Statement are JS objects: always truthy.
  "sqliteDb", "sqliteStmt",
  // A Response and a Headers view are JS objects: always truthy.
  "response", "headers",
  // A RequestInit is a JS object, and a Request would be one.
  "requestInit", "request",
  "webStream", "webReader",
  // A Date is a JS object: always truthy, INCLUDING new Date(0). That is
  // exactly why this kind is a handle and not the f64 epoch it would fit in.
  "date",
  // A named standard-library handle (Blob, PromiseConstructor) is a JS object.
  "opaque",
  // A peer connection and a data channel are JS objects: always truthy.
  "rtcPeerConnection", "rtcDataChannel",
  // A generator object is a JS object: always truthy.
  "generator",
  "asyncGenerator",
  // A class object is a JS object (constructors are functions): always truthy.
  "classval",
]);
/** The union ARM kinds whose runtime payload is a JS OBJECT: `ToBoolean` is
 * constantly true, and `===` on them is POINTER identity. This is
 * REF_TRUTHY_KINDS plus the five crypto/key handles — those are JS objects
 * too, but they are deliberately absent from REF_TRUTHY_KINDS, which
 * additionally governs whether a BARE value of the kind may be lowered at
 * `toBool` (a separate policy: no program has asked to write `if (hash)`).
 * `symbol` rides along in both sets for the same reason it does there — not
 * an object, but every symbol is truthy AND unique, so both the constant
 * and the identity compare are right.
 *
 * This set is CLOSED on purpose, and the per-union truthiness and equality
 * helpers refuse rather than guess for anything outside it. They used to
 * answer every unenumerated arm kind with a constant, and that open default
 * is exactly how two silent wrong answers reached the shipping lane: `0n` in
 * a `bigint | undefined` union reported TRUTHY on the C lane, and `5n === 5n`
 * reported FALSE on BOTH lanes (two distinct heap ScrBigInts compared by
 * address). A bigint is a PRIMITIVE — its truthiness and its equality are
 * both value-dependent — so it never belonged in the object default. An arm
 * kind that is neither answered explicitly nor listed here is an emitter
 * refusal; a wrong answer is never the safe fallback. */
export const UNION_ARM_JS_OBJECT_KINDS: ReadonlySet<string> = new Set([
  ...REF_TRUTHY_KINDS,
  // A KeyObject, Hash, Hmac, Cipher and Decipher are all JS objects.
  "keyobj", "hash", "hmac", "cipher", "decipher",
]);


export const F64: IrType = { kind: "f64" };
export const BYTES_U8: IrType = { kind: "bytes", elem: "u8" };
export const STRING: IrType = { kind: "string" };
export const BOOL: IrType = { kind: "bool" };
export const REGEX: IrType = { kind: "regex" };
export const BIGINT: IrType = { kind: "bigint" };
export const KEYOBJ: IrType = { kind: "keyobj" };
export const HASH_T: IrType = { kind: "hash" };
export const HMAC_T: IrType = { kind: "hmac" };
export const CIPHER_T: IrType = { kind: "cipher" };
export const DECIPHER_T: IrType = { kind: "decipher" };
export const URL_T: IrType = { kind: "url" };
export const SEARCH_PARAMS_T: IrType = { kind: "searchParams" };
export const SYMBOL_T: IrType = { kind: "symbol" };
export const STATS_T: IrType = { kind: "stats" };

/** The numeric Stats fields and the Date members, by their index in the
 * stats.field libCall (scr_lib.c's scr_stats_field). Indices 14..17 are the
 * time members as rounded milliseconds (Node's dateFromMs), which the static
 * read builds a Date from. */
export const STATS_FIELD_INDEX: ReadonlyMap<string, number> = new Map([
  ["dev", 0], ["mode", 1], ["nlink", 2], ["uid", 3], ["gid", 4], ["rdev", 5], ["blksize", 6], ["ino", 7],
  ["size", 8], ["blocks", 9], ["atimeMs", 10], ["mtimeMs", 11], ["ctimeMs", 12], ["birthtimeMs", 13],
  ["atime", 14], ["mtime", 15], ["ctime", 16], ["birthtime", 17],
]);
/** The type predicates stats.isType answers (isBlockDevice .. isSocket). */
export const STATS_TYPE_INDEX: ReadonlyMap<string, number> = new Map([
  ["isBlockDevice", 0], ["isCharacterDevice", 1], ["isFIFO", 2], ["isSocket", 3],
]);
export const FILEHANDLE_T: IrType = { kind: "fileHandle" };
export const SPAWNRES_T: IrType = { kind: "spawnRes" };
export const CHILD_T: IrType = { kind: "child" };
export const NETSERVER_T: IrType = { kind: "netServer" };
export const NETSOCKET_T: IrType = { kind: "netSocket" };
export const HTTP2SESSION_T: IrType = { kind: "http2Session" };
export const HTTP2STREAM_T: IrType = { kind: "http2Stream" };
export const DGRAMSOCK_T: IrType = { kind: "dgramSocket" };
export const TESTCTX_T: IrType = { kind: "testCtx" };
export const HTTPREQ_T: IrType = { kind: "httpReq" };
/** The stream class an IncomingMessage converts INTO (httpReqIsReadableIn). */
export const READABLE_T: IrType = { kind: "object", className: "%Readable" };
export const HTTPRES_T: IrType = { kind: "httpRes" };
export const HTTPCLIENTREQ_T: IrType = { kind: "httpClientReq" };
export const SECURECTX_T: IrType = { kind: "secureCtx" };
export const ABORTSIGNAL_T: IrType = { kind: "abortSignal" };
export const ABORTCONTROLLER_T: IrType = { kind: "abortController" };
export const EVENT_T: IrType = { kind: "event" };
export const RESPONSE_T: IrType = { kind: "response" };
export const HEADERS_T: IrType = { kind: "headers" };
export const REQUESTINIT_T: IrType = { kind: "requestInit" };
export const WEBSTREAM_T: IrType = { kind: "webStream" };
export const WEBREADER_T: IrType = { kind: "webReader" };
export const REQUEST_T: IrType = { kind: "request" };
export const DATE_T: IrType = { kind: "date" };
export const RTCPEERCONNECTION_T: IrType = { kind: "rtcPeerConnection" };
export const RTCDATACHANNEL_T: IrType = { kind: "rtcDataChannel" };
export const FSWATCHER_T: IrType = { kind: "fsWatcher" };
export const SQLITEDB_T: IrType = { kind: "sqliteDb" };
export const SQLITESTMT_T: IrType = { kind: "sqliteStmt" };
export const CHILDSTREAM_T: IrType = { kind: "childStream" };
export const PROCSTREAM_T: IrType = { kind: "procStream" };
export const VOID: IrType = { kind: "void" };
export const DYN: IrType = { kind: "dyn" };
export const JSVAL: IrType = { kind: "jsval" };
export const CAUGHT: IrType = { kind: "caught" };
export const UNDEFINED_T: IrType = { kind: "undefinedT" };
export const NULL_T: IrType = { kind: "nullT" };

/** True for the payload-less unit kinds (`undefined`/`null`). Unit values
 * exist only inside unions: a unit-armed union instance is tag-only, so
 * wrapping allocates no payload, narrowing to a unit arm produces no value
 * (the frontend never emits it), and releasing has nothing to release. */
/** The JS `Function.prototype.name` of the function VALUE a body backs,
 * or null when this program cannot prove one.
 *
 * Two sources, and neither is a guess. A LIFTED body carries `jsName`,
 * which the lift site read off the creation node under JS's own naming
 * rules (NamedEvaluation included); the empty string there means the
 * value really is anonymous, which is an answer, so it maps to null and
 * the renderers print `[Function (anonymous)]` — what node prints.
 * Anything else is a DECLARED function, whose IR name is the TS name it
 * was declared with: `function helper(){}` is named `helper` however far
 * from the declaration the value travels.
 *
 * A declared function IMPORTED from another module carries the module
 * qualifier (`%m0.libFn`); the qualifier is the compiler's and the tail
 * is the program's, so the tail is the answer.
 *
 * Everything else declines, and the list of what "everything else" is
 * matters more than what is accepted: a MEMBER is `%<class>.<member>`
 * where the member half can be `get:x` / `set:x` / `static:x` /
 * `constructor`, and an accessor's JS name really is `get x` with the
 * space — answering `x` there would be a wrong answer, which is the one
 * outcome this whole item exists to avoid. Compiler-synthesized bodies
 * (`%init_0`, a promise continuation) have no JS name at all. Both fall
 * outside the two accepted shapes by construction: a member's name has
 * either two dots or a colon, and a synthetic one has neither the bare
 * form nor the `%m<N>.` prefix. */
export function irFunctionJsName(fn: IrFunction): string | null {
  if (fn.jsName !== undefined) return fn.jsName === "" ? null : fn.jsName;
  const qualified = /^%m\d+\.([A-Za-z_$][A-Za-z0-9_$]*)(?:%\d+)?$/.exec(fn.name);
  if (qualified) return qualified[1]!;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fn.name) ? fn.name : null;
}

/** The inspect KIND code of a function VALUE, as the runtime's ScrFnName
 * row and FUNC box carry it (scr_runtime.h, SCR_FNK_*): bits 0..1 are the
 * kind (0 Function, 1 AsyncFunction, 2 GeneratorFunction, 3
 * AsyncGeneratorFunction) and bit 2 says the value has no own `prototype`.
 * Set by the lowering from the creation node (`valueCode`); a function the
 * lowering did not stamp takes its kind from the async/generator flags and
 * is treated as having a prototype. */
export function irFunctionValueCode(fn: IrFunction): number {
  if (fn.valueCode !== undefined) return fn.valueCode;
  return (fn.async === true ? 1 : 0) | (fn.generator !== undefined ? 2 : 0);
}

/** The program's interned coercion closures of a global primitive constructor taken as a VALUE (`String`, `Number`, `Boolean`) whose signature is the
 * func type `t`, each with the runtime's builtin index (scr_dyn_builtin_ctor_value: 3 String, 4 Number, 5 Boolean). Two families exist per program:
 * `%builtin.<Name>` (lower-exprs primitiveCtorClosure, `(string) => primitive`) and `%builtin.dyn.<Name>` (lower-fnvalue dynBuiltinFnValueOf, over a
 * dyn operand). Boxing one of those closures into dyn answers the runtime's ONE builtin function box instead of a second function value, so
 * `v.constructor === String` and a Map keyed by the constructor are identity like Node (both emitters' dyn function box helper). Empty for any other
 * signature or a program that never took the constructor as a value. */
export function primitiveCtorBoxOf(t: IrType & { kind: "func" }, fnByName: ReadonlyMap<string, IrFunction>): { fnName: string; which: number }[] {
  const key = typeKey(t);
  const out: { fnName: string; which: number }[] = [];
  for (const prefix of ["%builtin.", "%builtin.dyn."]) {
    for (const [name, which] of [["String", 3], ["Number", 4], ["Boolean", 5]] as const) {
      const fnName = `${prefix}${name}`;
      const fn = fnByName.get(fnName);
      if (fn === undefined || fn.captures !== undefined) continue;
      if (typeKey({ kind: "func", params: fn.params.map((p) => p.type), ret: fn.returnType }) === key) out.push({ fnName, which });
    }
  }
  return out;
}

/** The name-table row code of a function: its inspect kind code, plus the row-only wrapper bits (SCR_FNK_WRAP_MASK in scr_runtime.h) for a lowerer
 * adapter body (`%fn.adapt.N.impl`, one function value in capture 0: 01) and a bound-function body (`%bindthis.N`: 10 with the target in capture 0, 11
 * when a receiver sits in capture 0 and the target in capture 1), whose closure's name is derived from the wrapped closure's at run time. */
export function irFunctionNameRowCode(fn: IrFunction): number {
  const caps = fn.captures;
  if (/^%fn\.adapt\.[0-9a-z]+\.impl$/.test(fn.name) && caps?.length === 1 && caps[0]!.type.kind === "func") return irFunctionValueCode(fn) | 0x40;
  if (fn.name.startsWith("%bindthis.") && caps !== undefined && caps.length >= 1) {
    if (caps[0]!.name === "bt" && caps.length >= 2 && caps[1]!.name === "tf") return irFunctionValueCode(fn) | 0xc0;
    if (caps[0]!.name === "tf") return irFunctionValueCode(fn) | 0x80;
  }
  return irFunctionValueCode(fn);
}

/** The arms of `AsyncIterable<T> | Iterable<U>` (types.ts iterableSourceUnion): one array of U, one generator of U, one async generator of T and any
 * unit arms. It is the one union a generator object is an arm of. Answers the three tags, or null for any other arm list. */
export function iterableSourceArms(arms: readonly IrType[]): { array: number; gen: number; agen: number } | null {
  let array = -1;
  let gen = -1;
  let agen = -1;
  for (let i = 0; i < arms.length; i++) {
    const kind = arms[i]!.kind;
    if (kind === "array" && array < 0) array = i;
    else if (kind === "generator" && gen < 0) gen = i;
    else if (kind === "asyncGenerator" && agen < 0) agen = i;
    else if (kind !== "undefinedT" && kind !== "nullT") return null;
  }
  return array < 0 || gen < 0 || agen < 0 ? null : { array, gen, agen };
}

/** The function-name table's rows, shared by both emitters: one row per
 * closure entry point that has a name OR a non-zero kind code, sorted by
 * symbol so the output is a function of the program. The name is null for a
 * function with no JS name (its code still matters). */
export function fnNameTableRows(
  names: ReadonlyMap<string, string>,
  codes: ReadonlyMap<string, number>,
): [string, string | null, number][] {
  const syms = new Set<string>([...names.keys(), ...codes.keys()]);
  return [...syms]
    .filter((sym) => sym.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((sym) => [sym, names.get(sym) ?? null, codes.get(sym) ?? 0] as [string, string | null, number]);
}

export function isUnitType(t: IrType): boolean {
  return t.kind === "undefinedT" || t.kind === "nullT";
}

export function arrayOf(elem: IrType): IrType {
  return { kind: "array", elem };
}

/** The element kinds a ScrArr has NO representation for -- the exact set
 * emit-types.ts's elemKindC throws `emitter bug: no array element
 * representation for <kind>` on, transcribed here so the FRONTEND can
 * refuse instead of the backend crashing.
 *
 * It is deliberately a DENY list, not an allow list. The array element
 * surface here is wide and still growing -- func (closures), map, set,
 * regex, promise, bigint, the crypto handles, the h2 pair, the abort pair,
 * response/headers/request/requestInit all have representations -- so an
 * allow list copied from anywhere else would start refusing arrays this
 * tree compiles today. Anything not named below is representable, and the
 * ONE authority for the names is elemKindC's own throw list. */
const NO_ARRAY_ELEM_KINDS: ReadonlySet<IrType["kind"]> = new Set([
  "void", "caught", "undefinedT", "nullT",
  "url", "searchParams", "stats", "fileHandle", "spawnRes",
  "dgramSocket", "testCtx", "httpReq", "httpRes", "secureCtx",
  "fsWatcher", "sqliteDb", "sqliteStmt", "childStream", "procStream",
]);

/** Can an array HOLD this element? mapType's array rule already leaves
 * every unrepresentable element unmapped, so a program that SPELLS such an
 * array is refused at its type. This predicate is for the places the
 * frontend SYNTHESIZES an array type out of a signature instead --
 * `arrayOf(fnRet)` -- where no checker type was ever consulted and the
 * unrepresentable kind reaches the emitter as an internal error. */
export function canBeArrayElem(elem: IrType): boolean {
  return !NO_ARRAY_ELEM_KINDS.has(elem.kind);
}

export function bytesOf(elem: IrBytesElem): IrType {
  return { kind: "bytes", elem };
}

/** The value type of one element of a view: a bigint for the BigInt64 and
 * BigUint64 views, a double for every other kind. Reads and writes of a
 * view take exactly this type. */
export function bytesValueType(elem: IrBytesElem): IrType {
  return elem === "i64" || elem === "u64" ? BIGINT : F64;
}

/** The VIEW each bytes elem is spelled as in a diagnostic. Exhaustive by
 * construction: the chain this replaced ended in a DEFAULT arm, so a
 * Float64Array and an Int8Array both read "Float32Array" wherever a
 * message formatted one. */
export const BYTES_ELEM_NAMES: Readonly<Record<IrBytesElem, string>> = {
  u8: "Uint8Array",
  i8: "Int8Array",
  i16: "Int16Array",
  u16: "Uint16Array",
  u32: "Uint32Array",
  i32: "Int32Array",
  f32: "Float32Array",
  f64: "Float64Array",
  buf: "ArrayBuffer",
  u8c: "Uint8ClampedArray",
  f16: "Float16Array",
  i64: "BigInt64Array",
  u64: "BigUint64Array",
};

/** BYTES_PER_ELEMENT, per element kind — the ONE table, because the
 * arithmetic that reads it is the arithmetic a missing kind gets wrong.
 * `buf` is 1: an ArrayBuffer's `len` counts BYTES (scr_runtime.h), so the
 * same `len * size` that gives a view's byteLength gives a buffer's.
 *
 * This replaced an inline `elem === "u8" ? 1 : 4` at the `new T(new
 * ArrayBuffer(n))` lowering, which was wrong for BOTH kinds outside the
 * 4-byte middle: `new Float64Array(new ArrayBuffer(8))` compiled to a
 * TWO-element array (Node: one, byteLength 8 not 16) and `new
 * Int8Array(new ArrayBuffer(3))` was refused as "not divisible by 4"
 * with advice — use 4 — that changes the program. Both predate the
 * 16-bit work and are fixed by reading this table instead. */
export const BYTES_ELEM_SIZE: Readonly<Record<IrBytesElem, number>> = {
  u8: 1,
  i8: 1,
  i16: 2,
  u16: 2,
  u32: 4,
  i32: 4,
  f32: 4,
  f64: 8,
  buf: 1,
  u8c: 1,
  f16: 2,
  i64: 8,
  u64: 8,
};

export function mapOf(key: IrType, value: IrType): IrType {
  return { kind: "map", key, value };
}

/** A WeakMap whose table rides the strong Map representation (a class or record key,
 * which the runtime cannot watch die). The entries and every operation are the Map's;
 * only the identity Node reports differs: inspect prints `WeakMap { <items unknown> }`
 * and String() prints `[object WeakMap]`. The flag is part of the type key. */
export function weakRideMapOf(key: IrType, value: IrType): IrType {
  return { kind: "map", key, value, weak: true };
}

export function weakMapOf(key: IrType, value: IrType): IrType {
  return { kind: "weakmap", key, value };
}

/** WeakMap KEYS. Deliberately NOT isSupportedMapKey, and deliberately not
 * a widening of it: adding `bytes` there would silently legalise
 * `Map<Uint8Array, V>` too, which is a different change with different
 * consequences (a strong Map keyed by reference identity) and it should
 * not ride in under this one.
 *
 * The rule here is not "which types have identity" — records and class
 * instances have identity and JS allows them as WeakMap keys — it is
 * "whose death does this runtime observe at a single point it owns" --
 * on EVERY route the value can die by, not just the common one.
 *
 * There are three such chokepoints and they are all hooked:
 * `scr_bytes_release`, `scr_arr_release`, and -- since phase 3 --
 * `scr_cyc_free`, which is where BOTH deaths of a cycle-headered object
 * converge (ordinary release-to-zero runs the type's teardown, which ends
 * there; the collector's collectWhite calls that same teardown directly).
 *
 * WHAT IS STILL REFUSED, and no longer for want of the collector hook:
 *
 *  - `record`. A record WIDTH-COERCES. Under a strong Map that costs a
 *    wasted slot; under a weak one `set(k, v)` would key the entry on the
 *    coercion's temporary, which dies at the end of the statement -- so
 *    the table either holds an entry on an address the allocator is about
 *    to hand out again (a wrong answer, the exact hazard this design
 *    exists to prevent) or the death hook fires immediately and the cache
 *    is silently useless. The strong-Map version of this is not
 *    hypothetical: it was measured on corpus m32 (see the inference fence
 *    in lower-classes.ts). Records keep the strong-Map ride they have
 *    today, so nothing that compiles stops compiling.
 *  - `object` (a class instance). Not for coercion -- an upcast is a
 *    pointer reinterpret and copies nothing -- but because an ACYCLIC
 *    class is emitted with `calloc` and a lean one-word header, no cycle
 *    header at all, and so it never reaches scr_cyc_free. Whether a given
 *    class is traced is `CEmitter`'s MODULE-level fixpoint, which this
 *    pure IrType predicate cannot reach; admitting the kind would be
 *    admitting a value whose safety depends on a fixpoint it cannot see.
 *    They too keep the strong-Map ride.
 *  - everything else (map, set, promise, func). JS allows them; no demand,
 *    and each owes its own value/ephemeron argument.
 *
 * `dyn` IS ADMITTED, and it is the one kind whose safety is decided at run
 * time rather than here. Bare `object` in TypeScript is the NonPrimitive
 * intrinsic and mapType lowers it to the DYN (types.ts), which is what
 * zapo-js's `WeakMap<object, Uint8Array>` at signal/session/encoding.ts:229
 * spells. Such a table is keyed on the PAYLOAD, never on the box: the box
 * is a boundary artifact, `scr_dyn_strict_eq` says so arm by arm, and two
 * boxes of one instance are ===-equal — so a table over boxes would miss
 * every lookup a program makes.
 *
 * That costs the one property this predicate otherwise guarantees. Every
 * other key kind picks its stamp STATICALLY, so writing a field the value
 * does not have is impossible; a dyn key's kind is not known until it
 * arrives, so the stamp switches on it at run time in scr_weak.c, in one
 * function where each arm derives the address and the stamp together. The
 * payload kinds with no address at all — a number, a bool, a string, a
 * bigint — are refused by `set()` with Node's own
 * `TypeError: Invalid value used as weak map key`, and the ones that have
 * an address this runtime cannot key on soundly (a class instance, a
 * closure, a handle, a promise, an island value, a Map, an ArrayBuffer, and
 * a record or TUPLE boundary copy) are refused with their own text naming
 * the reason. get/has answer
 * undefined/false for both families, exactly as Node does.
 *
 * ADMITTING THE TYPE IS NOT ADMITTING EVERY ARGUMENT. weakKeyArgIsIdentity
 * refuses a key argument whose STATIC type already says the runtime would
 * refuse it, so a record or a number reaching a dyn-keyed table is a
 * diagnostic rather than a throw — a compile-time answer is strictly
 * better whenever the type is enough to give one. */
export function isSupportedWeakKey(t: IrType): boolean {
  if (t.kind === "bytes") return true;
  // ANY array, traced or not, and the distinction that used to gate this
  // now only picks the STAMP. An untraced array is a plain malloc whose
  // one chokepoint is scr_arr_release; a traced one is a cycle node whose
  // two chokepoints both end at scr_cyc_free. The emitter reads the real
  // fixpoint and hands scr_weak_new the matching key_mark -- see the weak
  // arm of mapNew, and note that picking wrong there is a stray store into
  // a struct that has no such field, not a bad answer.
  if (t.kind === "array") return true;
  // The dyn. No stamp is chosen here at all: mapNew passes a NULL key_mark
  // and the emitter routes get/set/has through scr_weak_dyn_*, which pick
  // the address and its stamp together from the value in hand.
  if (t.kind === "dyn") return true;
  // A CLASS INSTANCE. An acyclic class is calloc'd with no cycle header, so
  // its death never reaches scr_cyc_free. The fixpoint now FORCES every
  // user class traced whenever the module holds a weak table keyed on an
  // object or a dyn (moduleUsesObjectWeakKeys), which gives its instances a
  // header the death hook can stamp. The runtime's own classes (errors,
  // the emitter, streams) keep their fixed layouts and stay refused.
  if (t.kind === "object") return !isRuntimeRootedClassName(t.className);
  return false;
}

/** Is `name` a class the runtime itself lays out (an error, the emitter, a
 * stream)? Those never take the compiler-emitted allocation the weak-key
 * fixpoint forces, so they are never weak keys. */
export function isRuntimeRootedClassName(name: string): boolean {
  return RUNTIME_ERROR_CLASSES.has(name) || name === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(name);
}

/** A WeakMap VALUE the weak table can hold: a refcounted kind, or a dyn
 * (`any`), whose retain/release pair is the checked-dynamic one. A dyn
 * value is not refcounted in isRefCounted's sense (no container release
 * is emitted for it on the strong paths), so the weak admission names it
 * explicitly instead of widening isRefCounted for every caller. */
export function isSupportedWeakValue(t: IrType): boolean {
  if (t.kind === "dyn") return true;
  return isSupportedMapValue(t) && isRefCounted(t);
}

/** Does the module hold a WeakMap whose key is a dyn or a class instance?
 * Such a table can receive ANY user class instance as a key, so the trace
 * fixpoint keeps every user class cycle-headed (its cls->cyc flag is then 1,
 * which is what the runtime checks before stamping an instance key). Same
 * walk shape as moduleUsesWeakMap. */
export function moduleUsesObjectWeakKeys(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const k = (v as { kind?: unknown; key?: unknown }).kind;
    if (k === "weakmap") {
      const wm = v as { key: IrType; value: IrType };
      // Only the admitted shapes force the trace: a class-instance key, or
      // a dyn key with a dyn value (the untyped table). A dyn key over a
      // concrete value (WeakMap<object, Uint8Array>) was always a table of
      // its own and keeps its classes as they were.
      if (wm.key && (wm.key.kind === "object" || (wm.key.kind === "dyn" && wm.value?.kind === "dyn"))) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function setOf(elem: IrType): IrType {
  return { kind: "set", elem };
}

/** The Map KEY fence: string (content) or number (SameValueZero) — the two
 * kinds a hash of the VALUE is honest for. Booleans, objects, and the rest
 * of JS's anything-goes keys stay out. Shared by the frontend's
 * type mapping/diagnostics and the validator. Set ELEMENTS use the same
 * fence: a set is hashed storage of its elements exactly as a map is of
 * its keys (isSupportedSetElem is this predicate under its own name). */
export function isSupportedMapKey(t: IrType): boolean {
  // Class INSTANCES key by reference identity (SCR_MAP_KEY_REF), which is
  // exactly JS object-key semantics — SameValueZero on references, never a
  // structural compare. The runtime has hashed identity storage; the map
  // retains its keys like any other refcounted slot.
  // A RECORD keys the same way. Records are heap pointers whose identity
  // is ALREADY observable and JS-exact: `a === b` is false for two
  // literals with equal fields, true through a binding or a parameter, and
  // indexOf finds a value by reference and misses an equal-looking one --
  // all verified against Node. So hashing them by reference adds no
  // divergence that === does not already have; the copy a width coercion
  // makes is the same documented one, and it changes identity in `===`
  // exactly as it would here.
  return (
    t.kind === "f64" || t.kind === "string" || t.kind === "object" || t.kind === "record" ||
    // A DYN key (`Map<unknown, V>`, a Map over a generic bound to any): the box is hashed and
    // compared by the value it carries (SameValueZero, scr_map_new_dyn). Set elements are not
    // admitted through this predicate (isSupportedSetElem excludes dyn).
    t.kind === "dyn" ||
    // a Date keys by reference identity like any object (SameValueZero on an object)
    t.kind === "date" ||
    // A UNION key (`Map<string | number, V>`, `Map<string | Buffer, V>`): the
    // box is hashed and compared by the value it carries, per arm, exactly as
    // a Set element of the same union (scr_map_new_union).
    t.kind === "union"
  );
}

/** The Set ELEMENT fence — Map's key fence plus the refcounted HANDLE
 * kinds stored under identity hashing (SameValueZero for JS objects IS
 * reference identity, so a Set of server handles — portless's auxiliary-
 * server registry — is honest hashed storage; SCR_MAP_KEY_REF in the
 * runtime). netServer is the one handle admitted so far: it drops its
 * listener closures at close, so a set-in-listener cycle is temporary —
 * the child precedent's story. Symbols are identity values by DESIGN —
 * SameValueZero on a symbol IS pointer identity, so a Set of symbols (the
 * sentinel-registry idiom) is the same honest hashed storage with no
 * cycle risk at all (symbols hold only strings). */
export function isSupportedSetElem(t: IrType): boolean {
  return (
    (isSupportedMapKey(t) && t.kind !== "dyn") ||
    t.kind === "netServer" ||
    t.kind === "symbol" ||
    // A Date is an object: SameValueZero on one is reference identity (two Dates with equal times are two
    // members), and the handle holds no reference back, so a Set<Date> cannot cycle.
    t.kind === "date" ||
    // A UNION element (`Set<string | number | Foo[]>`, mysql2's SqlValue):
    // the boxed value is hashed and compared by the VALUE it carries --
    // strings by content, numbers by SameValueZero, bigints by value, every
    // object arm by identity (SCR_MAP_KEY_UNION). Not a new idea of
    // equality: it is `===` over the union's arms plus the -0/NaN rule Set
    // adds, and the arm decides which.
    t.kind === "union" ||
    // Promises key by reference identity like every other heap value, and
    // the pending-task idiom (`set.add(p); p.finally(() => set.delete(p))`)
    // is what asks for it. That closure captures BOTH, so the pair is a
    // cycle through the set's element -- which the collector sees now that
    // a traced set visits its keys (scr_set_new_ref_traced).
    t.kind === "promise" ||
    // A FUNCTION value keys by reference identity (a closure is one heap object, and SameValueZero on a function is
    // `===`): the registry idiom `Set<(tick: number) => void>` with add, delete and iteration. The closure can capture
    // the set that holds it, so the set is traced on the key side like a promise set (traceAdapterC answers for func).
    t.kind === "func"
  );
}

/** The Map VALUE fence: scalars plus every refcounted kind EXCEPT
 * jsval. Record/object/union values can point back at the map holding
 * them, which is exactly why ref-valued maps are cycle-capable (see the
 * backend's cycle analysis in backend/emission/emit-exprs.ts). Shared
 * frontend/validator. */
export function isSupportedMapValue(t: IrType): boolean {
  switch (t.kind) {
    case "f64":
    case "string":
    case "bool":
    case "record":
    case "object":
    case "union":
    case "array":
      return true;
    // A crypto KeyObject (WeakMap<Uint8Array, KeyObject> — zapo-js 1.8.2's
    // X25519 key-object cache, crypto/curves/X25519.ts:116-117). Immutable
    // and holding no references back, so it cannot cycle through the
    // container; it already carries the same scr_keyobj_retain_v/
    // release_v adapters an ARRAY element uses (`KeyObject[]`, the key
    // ring idiom), so admitting it here adds no machinery — only the
    // permission that was missing while the same value was legal one
    // container over.
    case "keyobj":
      return true;
    // A spawned child handle (Map<string, ChildProcess> — the mdns
    // publisher registry): an ordinary refcounted pointer value (the
    // scr_child_retain/release adapters), stored and read like any ref.
    // It holds closures only until its terminal event fires (then drops
    // them), so a child in a map cannot cycle through the map; the RC
    // adapters handle its lifetime.
    case "child":
      return true;
    // A SecureContext handle (Map<string, tls.SecureContext> — the SNI
    // callback's per-hostname cache): immutable, holds no references —
    // the same ordinary refcounted pointer story as child, without even
    // the pre-settle closures.
    case "secureCtx":
      return true;
    // A promise (Map<string, Promise<SecureContext>> — the SNI callback's
    // in-flight dedupe map): refcounted, with trace/cycle support already
    // in place (scr_promise_trace_v — the race machinery's refcounting).
    // It holds reaction closures only until it settles (settled promises
    // drop them), so the child rule's temporary-cycle story applies: a
    // pending promise whose callbacks capture the map is a cycle only
    // until settlement, and the collector handles the never-settling case.
    case "promise":
      return true;
    // A class object (Map<string, typeof Shape> — the registry/factory
    // idiom): an immortal static behind no-op RC adapters — it holds no
    // references at all, so no trace, no cycles, ever.
    case "classval":
      return true;
    // A Date (Record<string, Date>, Map<string, Date>): the regex story
    // exactly -- a refcounted handle (scr_date_retain_v/release_v), no
    // outward edge, so nothing to trace and no cycle to reach.
    case "date":
      return true;
    // A regex (Map<string, RegExp> — the per-EOL pattern table): the
    // array-element story (scr_regex retain/release adapters, no trace —
    // a regex holds no references), map form.
    case "regex":
      return true;
    // A byte buffer (Map<string, Uint8Array> — an appstate collection's
    // index-value table): the regex story exactly. Refcounted through
    // scr_bytes_retain_v/scr_bytes_release_v, and a buffer holds no
    // references, so there is nothing to trace and no cycle to reach.
    case "bytes":
      return true;
    // A nested CONTAINER (Map<string, Set<T>> — a per-key membership
    // table; Map<string, Map<K, V>> likewise). The overflow store of an
    // index-signature record has carried exactly these since it existed
    // (isSupportedIndexValue below), through the same scr_map adapters and
    // the same trace fixpoint that propagates the inner container's own
    // cycle capability — so a user Map holding one is the identical
    // storage under a different spelling.
    case "map":
    case "set":
      return true;
    // A CLOSURE (Map<string, () => void> — the command/handler registry,
    // and mongodb's `Map<string, (props) => AuthProvider>` provider table).
    // The index-signature overflow store has carried func values since it
    // existed (isSupportedIndexValue below) and that store IS a
    // string-keyed ScrMap built by the same scr_map_new call with the same
    // `_v` adapters — scr_closure_retain_v/release_v — and the same
    // trace argument, so a user Map holding one is the identical storage
    // under a different spelling, exactly the argument the nested-container
    // case makes. Closures are cycle-headered and traced
    // (scr_closure_trace_v, unconditional in traceAdapterC), so a handler
    // capturing the very registry that holds it collects; the map inherits
    // the header through traceAdapterC's map rule.
    case "func":
      return true;
    // An `unknown` value (Map<string, unknown> — a per-key bag of
    // opaque payloads). The overflow store of an index-signature
    // record IS a string-keyed map and has carried dyn values since
    // it existed (isSupportedIndexValue below), through the same
    // ScrMap adapters and the same trace fixpoint — so a user Map
    // holding one is the identical storage under a different
    // spelling, exactly the argument the nested-container case
    // makes. Reads surface an ordinary dyn, validated by the usual
    // checked casts.
    case "dyn":
      return true;
    default:
      return false;
  }
}

/** The INDEX-SIGNATURE value fence (`{ [k: string]: V }` shapes): the map
 * VALUE kinds — the overflow portion IS a string-keyed map — plus dyn
 * (`unknown`, an unknown-valued pricing-table shape: overflow reads surface ordinary
 * dyn values validated by the usual checked casts). It is now the map
 * value fence exactly — func, map and set used to be listed here as the
 * kinds the overflow store carried and user Maps did not, and each has
 * since joined isSupportedMapValue on the argument that the overflow store
 * IS a string-keyed ScrMap. The rows stay spelled out because a future
 * narrowing of the map fence must not silently narrow the overflow store.
 * Nested index-signature RECORDS ride the record kind like any other.
 * Shared frontend (mapType) / validator. */
export function isSupportedIndexValue(t: IrType): boolean {
  return (
    t.kind === "dyn" ||
    t.kind === "func" ||
    t.kind === "map" ||
    t.kind === "set" ||
    isSupportedMapValue(t)
  );
}

export function funcOf(params: IrType[], ret: IrType): IrType {
  return { kind: "func", params, ret };
}

/* The union func/set/map-arm sibling rule is gone: every one of these arms has a
 * narrowing test (typeof "function", instanceof Set, instanceof Map -- the tag
 * compare, exact against every sibling), and SEVERAL arms of one constructor
 * are told apart by member dispatch on the tag (lowerUnionContainerDispatch),
 * so no arm combination is refused here. */
/** Canonical, injective text form of an IrType — the building block of
 * shape/union identity keys, generic-function instantiation keys, and the
 * backend's per-type helper interning (jsonStringify/dynCheck walkers).
 * Nested records/unions are represented by their (already interned, already
 * canonical) shapeId/unionId, so keys stay finite and comparable. Lives in
 * the IR (not the frontend) because both ends need it. */
export function typeKey(t: IrType): string {
  switch (t.kind) {
    case "f64":
    case "string":
    case "bool":
    case "regex":
    case "url":
    case "searchParams":
    case "symbol":
    case "stats":
    case "spawnRes":
    case "fileHandle":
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
    case "procStream":
    case "dyn":
    case "jsval":
    case "caught":
    case "void":
      return t.kind;
    case "undefinedT":
      return "undefined";
    case "nullT":
      return "null";
    case "array":
      return `array<${typeKey(t.elem)}>`;
    case "bytes":
      return `bytes<${t.elem}>`;
    case "map":
      return `${t.weak ? "weakride" : ""}map<${typeKey(t.key)},${typeKey(t.value)}>`;
    case "weakmap":
      return `weakmap<${typeKey(t.key)},${typeKey(t.value)}>`;
    case "set":
      return `set<${typeKey(t.elem)}>`;
    case "func":
      return `func(${[...t.params.map((p, i) => (t.restIn === true && i === t.params.length - 1 ? `...${typeKey(p)}` : typeKey(p))), ...(t.rest ? [t.restAbi === "jsval" ? "...jsval[]" : "...dyn[]"] : [])].join(",")})=>${typeKey(t.ret)}`;
    case "object":
      return `object:${t.className}`;
    case "classval":
      return `classval:${t.className}`;
    case "record":
      return `record:${t.shapeId}`;
    case "bigint":
      return "bigint";
    case "keyobj":
      return "keyobj";
    case "hash":
      return "hash";
    case "hmac":
      return "hmac";
    case "cipher":
      return "cipher";
    case "decipher":
      return "decipher";
    case "union":
      return `union:${t.unionId}`;
    case "promise":
      return `promise<${typeKey(t.inner)}>`;
    case "generator":
      return `generator<${typeKey(t.yieldT)},${typeKey(t.retT)},${typeKey(t.nextT)}>`;
    case "asyncGenerator":
      return `asyncGenerator<${typeKey(t.yieldT)},${typeKey(t.retT)},${typeKey(t.nextT)}>`;
    case "abortSignal":
      return "abortSignal";
    case "abortController":
      return "abortController";
    case "event":
      return "event";
    case "response":
      return "response";
    case "headers":
      return "headers";
    case "requestInit":
      return "requestInit";
    case "webStream":
      return "webStream";
    case "webReader":
      return "webReader";
    case "request":
      return "request";
    case "date":
      return "date";
    case "opaque":
      return `opaque:${t.name}`;
    case "rtcPeerConnection":
      return "rtcPeerConnection";
    case "rtcDataChannel":
      return "rtcDataChannel";
    default: {
      const _exhaustive: never = t;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** The tag of the PROMISE arm when `u` is exactly the settle-or-value union
 * over `inner` — `Promise<T> | T`, and the union-payload form
 * `Promise<T | null> | T | null` — and -1 for anything else.
 *
 * The frontend's own recognizer is types.ts's settleOrValueArms, which
 * answers about a union it already holds the definition of. This one takes
 * the arm lookup as a callback so the IR validator and both emitters can ask
 * the same question of their own union tables: a `new Promise` executor
 * whose resolve parameter was widened for ADOPTION carries exactly this
 * union, and every consumer has to agree on which arm is the promise. */
export function settleOrValuePromiseTag(
  u: IrType,
  inner: IrType,
  armsOf: (unionId: string) => readonly IrType[] | undefined,
): number {
  if (u.kind !== "union") return -1;
  const arms = armsOf(u.unionId);
  if (arms === undefined) return -1;
  const tag = arms.findIndex((a) => a.kind === "promise" && typeEquals(a.inner, inner));
  if (tag < 0) return -1;
  const payload = inner.kind === "union" ? armsOf(inner.unionId) : [inner];
  if (payload === undefined) return -1;
  const others = arms.filter((_, i) => i !== tag);
  return others.length === payload.length &&
    others.every((o) => payload.some((q) => typeEquals(q, o)))
    ? tag
    : -1;
}

export function typeEquals(a: IrType, b: IrType): boolean {
  if (a.kind === "array") return b.kind === "array" && typeEquals(a.elem, b.elem);
  if (a.kind === "bytes") return b.kind === "bytes" && a.elem === b.elem;
  if (a.kind === "map") {
    // A weak-riding WeakMap is not the Map it rides (see weakRideMapOf).
    return (
      b.kind === "map" && (a.weak === true) === (b.weak === true) &&
      typeEquals(a.key, b.key) && typeEquals(a.value, b.value)
    );
  }
  if (a.kind === "set") return b.kind === "set" && typeEquals(a.elem, b.elem);
  if (a.kind === "func") {
    return (
      b.kind === "func" &&
      a.params.length === b.params.length &&
      (a.rest === true) === (b.rest === true) &&
      (a.restIn === true) === (b.restIn === true) &&
      a.params.every((p, i) => typeEquals(p, b.params[i]!)) &&
      typeEquals(a.ret, b.ret)
    );
  }
  if (a.kind === "object") return b.kind === "object" && a.className === b.className;
  if (a.kind === "classval") return b.kind === "classval" && a.className === b.className;
  // The frontend deduplicates shapes structurally (one shapeId per canonical
  // field list), so id equality IS structural equality.
  if (a.kind === "record") return b.kind === "record" && a.shapeId === b.shapeId;
  // Unions are interned like shapes: one unionId per canonical arm list.
  if (a.kind === "union") return b.kind === "union" && a.unionId === b.unionId;
  if (a.kind === "promise") return b.kind === "promise" && typeEquals(a.inner, b.inner);
  if (a.kind === "generator" || a.kind === "asyncGenerator") {
    // The two kinds are never equal to each other even with identical
    // channels: they answer .next() differently (a record vs a promise
    // over one), so a path that let them unify would resume an awaiting
    // fiber synchronously.
    return (
      b.kind === a.kind &&
      typeEquals(a.yieldT, b.yieldT) &&
      typeEquals(a.retT, b.retT) &&
      typeEquals(a.nextT, b.nextT)
    );
  }
  return a.kind === b.kind;
}

/** True for types whose values are heap-allocated and reference-counted.
 * The single dispatch point for the backend's RC machinery: retains,
 * releases, frame/scope tracking, and NULL-initialized locals all key off
 * this — adding a refcounted kind must not grow new per-kind checks outside
 * the type-directed helpers.
 *
 * This list and emit-types.ts's `rcAdapters` answer the SAME question and
 * must agree kind for kind: `isRefCounted(t)` iff `rcAdapters(t) !== null`.
 * It cannot literally call the table — that lives in the backend and this
 * is the IR layer — so a test pins the equivalence instead
 * (llvm-runtime-abi.test.ts, over the same exhaustive kind table that
 * test already keeps honest). It had drifted six kinds behind: bigint and
 * the four crypto handles answered FALSE here while both backends carried
 * working RC adapters for them, so their values got no frame tracking on
 * either backend and every one a program made leaked. */
export function isRefCounted(t: IrType): boolean {
  return (
    t.kind === "string" ||
    t.kind === "array" ||
    t.kind === "map" ||
    t.kind === "set" ||
    // A WeakMap is refcounted like any other container. Omitting it here
    // was not a missing optimisation: with weakmap absent the emitter
    // emitted NO release for the table at all, so its strongly-held VALUES
    // were never freed. The RC audit caught it on corpus 7782 as 43 live
    // objects at exit, against a strong-Map control that exited clean.
    t.kind === "weakmap" ||
    // Every regex value is an immortal interned literal today, so its
    // retains/releases are no-ops — riding the uniform machinery anyway
    // means dynamic construction can arrive without a redesign.
    t.kind === "regex" ||
    // URL, Stats, and spawnSync-result instances are ordinary refcounted
    // heap values (immutable, no cycles — strings/scalars inside only).
    t.kind === "url" ||
    // URLSearchParams lists are ordinary refcounted heap values (strings
    // plus at most the owning-URL edge — no cycles).
    t.kind === "searchParams" ||
    // Symbols are the same story: immutable identity values holding at
    // most two strings.
    t.kind === "symbol" ||
    t.kind === "stats" ||
    t.kind === "fileHandle" ||
    t.kind === "spawnRes" ||
    t.kind === "child" ||
    // net handles are refcounted like child (listeners drop at settle,
    // so lean allocation — see the IrType comment).
    t.kind === "netServer" ||
    t.kind === "netSocket" ||
    // h2 sessions/streams are refcounted like the net pair (listeners
    // drop at settlement; the session→stream↔session cycle breaks there).
    t.kind === "http2Session" ||
    t.kind === "http2Stream" ||
    t.kind === "dgramSocket" ||
    // TestContext handles are refcounted like dgramSocket (the runner
    // tree owns children; no cycles through the handle).
    t.kind === "testCtx" ||
    t.kind === "httpReq" ||
    t.kind === "httpRes" ||
    t.kind === "httpClientReq" ||
    // SecureContext handles are refcounted like url/stats (immutable, no
    // cycles — parsed cert/key material inside only).
    t.kind === "secureCtx" ||
    // The abort pair is refcounted like the rest of this list, but UNLIKE
    // the rest it carries a collector header: a listener closure that
    // captures its own signal (or the controller that owns it) is a cycle
    // ordinary code writes on purpose. traceAdapterC answers a real trace
    // for both, so any record or object holding one is cycle-capable
    // through it.
    t.kind === "abortSignal" ||
    t.kind === "abortController" ||
    // An Event holds the signal it is dispatched at (collector header,
    // traced edges): the same cycle story as the abort pair.
    t.kind === "event" ||
    // A fetch Response and its Headers view. The Response carries the
    // collector header (its parked body-consumer promise is a real edge
    // back into the graph, and traceAdapterC answers a trace for it); the
    // Headers view does not, because a list of strings cannot reach
    // anything.
    t.kind === "response" ||
    t.kind === "headers" ||
    // A RequestInit (cycle-capable through its signal edge) and a Request
    // (never constructed, owned uniformly wherever it is typed).
    t.kind === "requestInit" ||
    t.kind === "request" ||
    // The body stream is the Response; its reader is cycle-headered.
    t.kind === "webStream" ||
    t.kind === "webReader" ||
    // A Date. Refcount-only struct with no outward edge, and never
    // constructed -- the same pure-balance case as the two below.
    t.kind === "date" ||
    // A named stdlib handle: refcount-only struct, never a cycle.
    t.kind === "opaque" ||
    // The two WebRTC handles. Refcount-only structs with no outward
    // edge, so like bigint and the crypto handles below this is pure
    // balance and never a cycle question.
    t.kind === "rtcPeerConnection" ||
    t.kind === "rtcDataChannel" ||
    // bigint and the four crypto handles. Ordinary refcounted heap values
    // with NULL-tolerant, immortal-tolerant releases and — decisively —
    // NO collector header and no edge that could point back at anything
    // (digits; a curve scalar; an accumulated message; a key schedule), so
    // traceAdapterC answers null for all six and no container ever traces
    // one. Tracking them is pure balance, never a cycle question.
    t.kind === "bigint" ||
    t.kind === "keyobj" ||
    t.kind === "hash" ||
    t.kind === "hmac" ||
    t.kind === "cipher" ||
    t.kind === "decipher" ||
    // FSWatcher handles are refcounted like child (listeners drop at
    // close, so lean allocation — see the IrType comment).
    t.kind === "fsWatcher" ||
    // The two SQLite handles are refcounted like every other opaque
    // engine handle; neither can point back at a program value, so both
    // keep the lean 1-word header.
    t.kind === "sqliteDb" ||
    t.kind === "sqliteStmt" ||
    // Child-output streams are refcounted like child (listeners drop at
    // EOF — see the IrType comment).
    t.kind === "childStream" ||
    // Typed arrays / Buffers are ordinary refcounted heap values (mutable,
    // no cycles — raw bytes inside only).
    t.kind === "bytes" ||
    t.kind === "func" ||
    t.kind === "object" ||
    // Every class object is an immortal emitted static, so its
    // retains/releases are no-ops — riding the uniform machinery (the
    // regex-literal stance) keeps every container and box path unchanged.
    t.kind === "classval" ||
    t.kind === "record" ||
    // The union CONTAINER is heap/refcounted regardless of which arm it
    // holds (uniform representation keeps the RC discipline simple).
    t.kind === "union" ||
    t.kind === "promise" ||
    // A generator object is a refcounted handle over its paused fiber and
    // typed channel slots (ScrGen — lean allocation, no cycle header).
    t.kind === "generator" ||
    t.kind === "asyncGenerator" ||
    // A dyn value is a refcounted JSON dyn tree (ScrDyn).
    t.kind === "dyn" ||
    // An island value is a refcounted cell owning one engine value.
    t.kind === "jsval" ||
    // A catch binding is a refcounted snapshot box (ScrCaught).
    t.kind === "caught"
  );
}

/* ── module ────────────────────────────────────────────────────────────── */

/** One member of a record parameter that stays dynamic, with the dynamic kinds
 * its declared type admits (ir/lean-record-params.ts). */
export interface IrLeanMember {
  name: string;
  mask: number;
}

/** A closure with a second body for a plain-object argument: the thunk of
 * signature `sigKey` calls `leanName` when the closure it holds is `fnName`
 * and argument `param` passes the check of `members`. */
export interface IrLeanThunk {
  fnName: string;
  leanName: string;
  param: number;
  sigKey: string;
  members: IrLeanMember[];
}

export interface IrModule {
  /** Filled by leanRecordParamsPass, read by both backends' call thunks. */
  leanThunks?: IrLeanThunk[];
  /** Filled by callReusePass, only when a loop was rewritten: the closure bodies the pass marked (flags 1) and the ones whose second run equals
   * their first (flags 2; `dynmask` names the captures that must hold primitives). Both backends emit it as the runtime's table. */
  /** A loop was rewritten to add what an earlier turn added (ir/turn-sum.ts). */
  turnSum?: boolean;
  byteCopy?: { fns: { name: string; own: string | null; flags: number }[]; mode: 0 | 1 | 2 | 3 };
  callReuse?: { fns: { name: string; flags: number; dynmask: number }[]; unmarkedTwins: string[]; audit: 0 | 1 | 2 };
  /** Bumped on any breaking IR change; serialize.ts refuses mismatches. */
  irVersion: 4;
  sourceFile: string;
  functions: IrFunction[];
  /** Class shapes. Constructors and methods are ordinary module functions
   * named `%Class.constructor` / `%Class.method` whose first param is
   * `this`. Dispatch is static by default; single inheritance (`base`)
   * routes the calls that can actually reach an override through per-class
   * vtables (`virtualCall`) — everything else stays a direct `call`. */
  classes?: IrClassDef[];
  /** Module-level variables (file-scope `const`/`let` of every source
   * file). Stable storage for the whole program: cross-module live
   * bindings, and functions can reference them directly (no capture —
   * globals are never boxed). Initialized by assignments inside the
   * per-file `%init.<i>` functions; ids live in a distinct "%g." namespace so
   * they can never collide with function-local ids. */
  globals?: IrGlobal[];
  /** The embedded npm runtime graph (--dynamic builds with npm imports):
   * every reached module's SOURCE, keyed by resolved path, plus the
   * (importer, specifier) → target edges the island's module loader and
   * require shim resolve against. Emitted as static strings — binaries
   * never read node_modules at runtime. Edge targets are module keys or
   * "node:*" builtins (island-shimmed). */
  embedded?: {
    /** `esm` (CommonJS modules only) is the synthesized ESM facade the
     * island loader evaluates when an ES module imports the CJS file:
     * default plus the named exports LEXED from the source at build time
     * (cjs-lexer.ts — the compiler's port of Node's vendored CJS lexer). */
    modules: { key: string; source: string; format: "esm" | "cjs" | "json"; esm?: string }[];
    /** `kind` picks Node's "exports" condition set per CALL FORM: one
     * (from, specifier) can name a dual package's ESM entry behind an
     * "import" edge AND its CJS entry behind a "require" edge; "any"
     * serves both lookups (relative files, builtins). */
    edges: { from: string; specifier: string; to: string; kind: "any" | "import" | "require" }[];
  };
  /** Record shapes, in first-seen (`r0`, `r1`, ...) order. Fields are in
   * CANONICAL order (sorted by name) — the shape's identity; a `recordLit`'s
   * fields stay in source order (evaluation order) independently. The
   * frontend guarantees structural dedup: no two entries share a canonical
   * field list. Backends emit one struct per shape, exactly like classes. */
  records?: IrRecordShape[];
  /** Tagged unions, in first-seen (`u0`, `u1`, ...) order. `arms` are in
   * CANONICAL order (sorted by typeKey) — the union's identity; the arm's
   * INDEX in this list is its runtime tag. The frontend guarantees
   * structural dedup and that arms are pairwise-distinct IR types, none of
   * them void/func/union (the unit kinds undefinedT/nullT ARE valid arms —
   * union membership is the only place they exist). */
  unions?: IrUnionDef[];
  /** Name of the synthetic function holding top-level statements. */
  entry: string;
  /** Outbound native FFI declarations used by `ffiCall` expressions.
   * These are link-time C ABI imports, not runtime dynamic-library handles:
   * executable builds resolve their symbols from the manifest's archive
   * and system-library inputs. Absent when the build has no FFI manifest. */
  ffiImports?: IrFfiImport[];
  /** The entry file is a CommonJS module (Node's format rule, isCjsEntryFile).
   * Its main body drains process.nextTick callbacks before promise jobs at
   * the first checkpoint; absent means an ES-module entry (jobs first). */
  entryCjs?: boolean;
  /** The program can hold the ABSENT string (a regex capture group that did not participate, a split capture: Node's `undefined` in a
   * string-typed slot; Lowerer.absentStrRisk). Both emitters then select the absent-aware string entries (scr_str_concat*_u, scr_str_eq_u,
   * the receiver check of string members); a module without it emits exactly the plain entries. */
  absentStrings?: boolean;
  /** LIBRARY mode: the profile's resolved export map plus the
   * mode-provided symbol names, landed ON the IR so both backends emit the
   * external-linkage wrappers and entries from the same facts — the two
   * emissions stay conformance-identical by construction. Absent on every
   * executable build (the backends emit main() exactly as always). */
  lib?: IrLibSection;
}

/** One outbound native FFI declaration, copied from the validated format-1
 * manifest onto the IR so both backends emit the same C ABI. `string` and
 * `bytes` parameters each expand to `(const uint8_t *, size_t)`; their
 * storage is borrowed only until the native call returns. Integer inputs
 * use JavaScript's ToUint32/ToInt32 coercions before narrowing. */
export interface IrFfiImport {
  /** The signature-only ambient TypeScript binding name. */
  name: string;
  /** The external C symbol. */
  symbol: string;
  params: ("f64" | "bool" | "u8" | "u32" | "i32" | "string" | "bytes")[];
  returns: "f64" | "bool" | "u8" | "u32" | "i32" | "void";
}

/** One export-map entry, resolved: the external ccc symbol, the IR
 * function it wraps, and the marshalling class of each parameter and the
 * return (already validated against the function's IR types — SC4003 ran
 * before this landed on the module). */
export interface IrLibExport {
  symbol: string;
  /** IR function name (entry-file top-level, so unqualified). */
  fnName: string;
  /** i64/u64 (ask 4): int64_t/uint64_t at the C edge — inbound values
   * range-check in the wrapper (`inboundIntTrap`), internal call sites
   * and returns are compile-time proven before this lands on the IR. */
  params: ("f64" | "bool" | "string" | "bytes" | "u8" | "u32" | "i32" | "i64" | "u64")[];
  returns: "f64" | "bool" | "string" | "bytes" | "void" | "i64" | "u64";
  /** The exact sink-message bytes this wrapper passes to the inbound-bytes
   * marshalling helper's trap — present exactly when a parameter is
   * bytes-classed. Already the assembled structured trap-teaching form
   * (library/trap-teaching.ts): 0x01, teaching text, 0x1F, SC4012, 0x1F,
   * this export's C symbol, and the profile's remediation behind one more
   * 0x1F when supplied. Assembled ONCE at export resolution so both
   * backends emit identical bytes by construction. */
  inboundBytesTrap?: string;
  /** The sibling message for the inbound INTEGER host-contract trap
   * (ask 4): present exactly when a parameter is i64/u64-classed, passed
   * to the scr_library_i64_in/u64_in helpers, which trap when the inbound
   * value cannot ride f64 exactly (|v| past 2^53−1). Same assembled
   * structured form and the same SC4012 code — one host-contract story. */
  inboundIntTrap?: string;
}

/** One runtime-trap overlay row: the profile's teaching (replaces the
 * baseline human line as field 0) and/or remediation (the optional fourth
 * field) for one runtime detected-trap code. At least one of the two is
 * present, or the row is not emitted. Text is profile-validated free of
 * the encoding's reserved bytes (SC4001). */
export interface IrLibTrapOverlay {
  code: string;
  teaching?: string;
  remediation?: string;
}

export interface IrLibSection {
  /** The profile's identity string (artifact header comments only). */
  profileName: string;
  /** Symbol-space hygiene: every external definition below carries it. */
  prefix: string;
  initSymbol: string;
  sinkRegisterSymbol: string;
  /** The mode-provided collect entry (cycle collector + arena reset), or
   * null when the profile declares none. */
  collectSymbol: string | null;
  /** The declared result-arena reset entry; null selects the auto-reset
   * posture (every entry prologue resets the arena). */
  resultResetSymbol: string | null;
  exports: IrLibExport[];
  /** Profile-declared teaching/remediation overlays for the runtime
   * detected-trap code family (SC4013–SC4019, diagnostics registry): both
   * backends emit these as the program TU's overlay table
   * (scr_library_trap_overlays — flat code/teaching/remediation triples)
   * that the library trap funnel consults when it assembles a detected
   * trap's structured sink message. Only declared codes appear, in the
   * registry family's order, so the two emissions' data is identical by
   * construction. */
  trapOverlays: IrLibTrapOverlay[];
  /** The ask-2 identity getters (present exactly when the profile
   * declares a sidecar): pure data returns emitted with NO entry
   * prologue — exempt from the poisoned guard and every runtime touch
   * (ratified), so a host can read them before init and after a trap. */
  identity?: IrLibIdentity;
}

/** The profile-declared identity getters' facts, landed on the IR so both
 * backends emit the same constants the sidecar records (V12's identity
 * coherence is one-value-two-writes by construction). */
export interface IrLibIdentity {
  buildIdSymbol: string;
  abiVersionSymbol: string;
  /** The build_id u64 as exactly 16 lowercase hex digits (the sidecar's
   * encoding; backends parse it back to emit the integer constant). */
  buildId: string;
  abiVersion: number;
}

/** The layout name of a class's run-time property table -- the ONE extra
 * field an instance carrying `Object.defineProperty` writes grows. It is
 * `%`-prefixed so no string key can spell it, and it lives HERE rather
 * than in the lowering because both layers have to agree on it: the
 * frontend writes the field and the cls.props* libCalls over it, and the
 * backends read it back off IrClassDef.fields to answer [[Get]] over a
 * boxed instance. A private copy on either side is a rename away from
 * silently disabling the other. */
export const CLASS_PROPS_FIELD = "%props";

/** The ScrError flag slot a store to an Error-rooted class's `name` / `message` field records ("the program assigned it"), or
 * null when the store is to any other field or class. The flag is set AT THE STORE by the emitters, so every spelling of
 * the write (a call result's receiver, an element, a member chain) records it. */
export function errorOwnFlagFor(classes: readonly IrClassDef[], className: string, field: string): "%ownName" | "%ownMessage" | null {
  if (field !== "name" && field !== "message") return null;
  const byName = new Map<string, IrClassDef>();
  for (const c of classes) byName.set(c.name, c);
  for (let c: string | undefined = className; c !== undefined; c = byName.get(c)?.base) {
    if (RUNTIME_ERROR_CLASSES.has(c)) return field === "name" ? "%ownName" : "%ownMessage";
  }
  return null;
}

/** True when some class of `className`'s chain has INFERRED fields (IrClassDef.ordered: a JS constructor or method creates them by assignment,
 * so a `this.name = ...` in the same constructor may run before or after them). Their creation is not recorded for an Error-rooted hierarchy
 * (the order record cannot sit before the runtime's ScrError prefix), so the key position of a `name` / `message` stored there is the one the
 * runtime always gave it: first. A TypeScript class has none: its fields are declared, so they exist before the constructor body runs. */
export function errorChainHasInferredFields(classes: readonly IrClassDef[], className: string): boolean {
  const byName = new Map<string, IrClassDef>();
  for (const c of classes) byName.set(c.name, c);
  for (let c: string | undefined = className; c !== undefined; c = byName.get(c)?.base) {
    if ((byName.get(c)?.ordered?.length ?? 0) > 0) return true;
  }
  return false;
}

/** A class whose instances may carry an OWN property that shadows one of its
 * methods with another method of the same class (`this.parseRow =
 * this._parseRowAsArray`) keeps the choice in a private boolean named
 * `#__sc_own$<method>$<target>$<after>` (js-desugar.ts writes it): the
 * property exists on the instance exactly while the flag is set, its value is
 * the function `<target>`, and it sits in the own-key order right after the
 * field `<after>` (empty: first). The member tables and util.inspect read the
 * name back with this parser, so the three layers cannot disagree about the
 * spelling. Null for every other field name. */
export interface OwnShadow {
  readonly method: string;
  readonly target: string;
  readonly after: string;
}
export function parseOwnShadowField(name: string): OwnShadow | null {
  if (!name.startsWith("#__sc_own$")) return null;
  const parts = name.slice("#__sc_own$".length).split("$");
  if (parts.length !== 3 || parts[0] === "" || parts[1] === "") return null;
  return { method: parts[0]!, target: parts[1]!, after: parts[2]! };
}
export interface IrClassDef {
  name: string;
  /** The JS-observable `.name` of the class (the runtime class object's
   * name string, and what `C.name` folds to). Differs from `name` because
   * IR names are program-qualified (`%m1.C`, `%cx…` for class
   * expressions); jsName follows NamedEvaluation — the declared name, the
   * binding name for `const x = class {}`, or "" for truly anonymous
   * expressions. Absent on the runtime-provided defs (never valuable). */
  jsName?: string;
  /** RUNTIME-PROVIDED class (the builtin Error hierarchy): the struct, RC
   * helpers, and vtable live in the runtime (ScrError / scr_error_*), so
   * backends emit no definitions for it — only the preorder-interval
   * stamping in main() (the intervals are program-dependent; see
   * RUNTIME_ERROR_CLASSES). User subclasses are ordinary emitted classes
   * whose layout prefix embeds ScrError's fields. */
  runtime?: true;
  /** Base class name (single inheritance, `extends`). A class is IN A
   * HIERARCHY when it has a base or is some class's base; hierarchy classes
   * carry a vtable word after `rc` (backends), standalone classes are laid
   * out exactly as before inheritance existed. */
  base?: string;
  /** Node's OWN-PROPERTY CREATION order of the fields (a subset of `fields`
   * names, inherited included, once each): the base chain's order first,
   * then the class's DECLARED fields in declaration order (JS defines them
   * at construction, before the constructor body runs), then the rest in
   * layout order. Absent when it equals the layout order. Key-order surfaces
   * (Object.keys, for-in, util.inspect, JSON) read it; the struct layout
   * does not move. */
  keyOrder?: string[];
  /** The fields THIS class's own code first writes after construction: JS
   * expando fields the class does not declare (`this.x = ...` in a method or a
   * constructor, not a class-body declaration). Their insertion order is per
   * instance, so every instance records it (orderRecordPlanOf). Absent when
   * the class has none. Inherited fields are the base's, not repeated. */
  ordered?: string[];
  /** ALL fields in layout order: the base chain's fields first — an
   * IDENTICAL prefix, so an upcast is a pointer reinterpret and base-field
   * offsets agree through any static type — then this class's own fields.
   * The validator enforces the prefix property. */
  fields: { name: string; type: IrType }[];
  /** NUMBER SLOTS (ir/num-slot.ts): checked-dynamic fields (inherited included) stored as TWO slots, the field's own dyn slot plus the hidden f64
   * `half`. A number lives raw in the half and the dyn slot holds THE immortal marker (scr_numslot_node); any other value lives in the dyn slot
   * and the half is dead. Every reader of the field answers `marker ? box(half) : slot`. The half is also listed in `fields` (hidden, `%`-named,
   * after the class's own fields), so layouts, new and release treat it like any f64 field. */
  numSlots?: { field: string; half: string }[];
  /** NARROW SLOTS (ir/narrow-slot.ts): `fields` are dyn fields that keep their place in `fields` (so every name-based consumer, the member rows, keys,
   * inspect and JSON, still sees them) but own NO struct storage: the value of narrow field i lives in 32-bit lane i of the hidden f64 words `lanes`
   * (two lanes per word, the words are consecutive struct members) when bit i of the 16-bit mask kept in the two adjacent hidden bool bytes `mask` (low) and `maskHi` is set, and
   * otherwise in entry i of the lazily allocated overflow array held by the hidden dyn field `ext` (undefined when there is none). A lane holds an
   * integer 0..4294967295; every other value (a fraction, a negative, -0, NaN, a larger number, a non-number) goes to the overflow array.
   * COLD fields (`coldFrom`: the index in `fields` where they start; they follow the lane fields): dyn fields no constructor writes, absent until written, that own no lane
   * either: field j of the cold tail lives ONLY in an entry of the same overflow array (its position in `fields`) (read as the absent marker or undefined while the entry is unwritten:
   * `coldAbsent` names the ones whose initial value is the absent marker). */
  narrow?: { fields: string[]; lanes: string[]; mask: string; maskHi: string; ext: string; coldFrom?: number; coldAbsent?: string[] };
  /** CONTAINER-BIT GATE (ir/cbit.ts): every field that can hold a reference is a dyn field, and the class is standalone (no base, no subclass). Its instances carry a
   * per-instance bit in the cycle header (scr_runtime.h SCR_CYC_CBIT) that every store of a non-leaf dyn value sets; while it is clear the instance cannot be on a cycle,
   * so its release does not buffer it as a root and its trace visits nothing (its collector teardown then releases the dyn fields itself). */
  cbit?: true;
  /** Field names (inherited included) whose slot's undefined arm means the
   * property does not EXIST yet (a JS field the constructor assigns only in
   * a conditional position): enumeration through a dyn box skips them while
   * the arm is live. */
  absentFields?: string[];
  /** Field names (inherited included) a program made NON-ENUMERABLE with a literal Object.defineProperty(this, 'f', { enumerable: false, ... })
   * (pg's hidden password): the dyn view answers them by name but no enumerating surface lists them. */
  hiddenFields?: string[];
  /** Method names DECLARED on this class (not inherited), in declaration
   * order. Every entry EXCEPT the ones listed in `abstractMethods` has a
   * module function `%<name>.<method>`; the backend derives vtable layout
   * and devirtualization from these plus the base links (a method
   * overridden nowhere keeps direct static calls). Accessors appear as
   * `get:<prop>` / `set:<prop>` entries — names no user identifier can
   * spell — and behave as ordinary methods here. */
  methods?: string[];
  /** JS `fn.length` of each own method/accessor in `methods` (`m`, `get:x`, `set:x`): the parameters before the first default or rest. */
  memberLengths?: Record<string, number>;
  /** IMPLICIT-ANY methods of this class (untyped JS parameters): they own no
   * vtable slot and no `%<class>.<method>` function, because each call site
   * monomorphizes them. A class whose instances box into a dyn value still
   * has to answer `x.m()` by name, so the all-dyn DEFAULT instance of each
   * is compiled and listed here: `fn` is that instance's module function
   * (first parameter the receiver). Only classes the program boxes into
   * dyn carry the list. */
  dynMethods?: { name: string; fn: string }[];
  /** Prototype data a boxed class inherits (`C.prototype.name = v`) under a name that is also a field of its instances: the
   * field row answers this module function (no parameters, the datum as a dyn value) while the instance field is unset, which
   * is the lookup Node performs for an inherited property. */
  dynFieldData?: { name: string; fn: string }[];
  /** Checked-dynamic fields that start as THE absent marker (scr_dyn_absent) instead of undefined: the instance has no own
   * property of that name until a write runs, and an own write of undefined is a real own undefined. Prototype data under the
   * name (`C.prototype.name = v`) is what a read of an absent field answers. Flattened over the base chain. */
  absentInit?: string[];
  /** Instance-override slot fields (inherited ones included): undefined-armed function unions the only cycle-capable edges of the
   * class. A class whose every traced field is listed here buffers a release as a possible cycle root only while one of those
   * slots holds a function (an instance with an empty slot cannot be on a cycle through it). */
  lazyCycle?: string[];
  /** The STATIC side of a class a dyn box can hold, as module functions with
   * no receiver: static methods (`name` -> the `%C.static:name` function),
   * static getters and static field reads (`get:name` -> the function that
   * answers the value), and the two synthesized members the class value
   * needs, `%dynStaticSet(key, value): boolean` and `%dynNew(args): dyn`.
   * OWN statics only (a subclass's table is flattened over its chain at
   * emission, derived first). Only classes some dyn box can hold carry it. */
  dynStatics?: { name: string; fn: string; len?: number }[];
  /** On the STATIC-SIDE class of a per-evaluation class (`%E.%static`): the
   * name of the instance class `%E` it is the evaluation of. A dyn box of an
   * evaluation is a class VALUE (a function object), not an instance box, and
   * its descriptor names the base the `[class X extends Y]` line prints from
   * this class's chain. */
  evalOf?: string;
  /** Declared `abstract class` — never instantiated (tsc rejects `new` on
   * it, including through class values), so its own vtable entries for
   * abstract slots may stay empty. */
  abstract?: true;
  /** The subset of `methods` declared `abstract` (bodies are type-world):
   * no module function exists for them. They still declare vtable slots —
   * the slot's ABI signature comes from any concrete override (the
   * frontend's override-exactness rule makes every implementation ABI-
   * identical), and tsc guarantees each instantiable class in the
   * declaring subtree implements them. */
  abstractMethods?: string[];
  /** GENERIC-CLASS INSTANTIATIONS only (`Box%0` for `Box<number>` — the
   * generic-fn mangle): the FAMILY class's IR name — the synthetic,
   * never-constructed ancestor registered under the generic class's own
   * name that every instantiation extends. JS has ONE `Box` at runtime, so
   * the instantiation's emitted CLASS OBJECT carries the family's preorder
   * interval (instanceof through a class value answers for the whole
   * family, exactly Node); everything else about the instantiation is an
   * ordinary class. The validator checks the family is an ancestor. */
  genericOf?: string;
  loc: SrcLoc;
}

/** The runtime-provided error classes, keyed by IR class name. The names
 * are '%'-prefixed ('%' cannot appear in a TS identifier, so a user's own
 * `class Error` can never collide). `lib` is the standard-library name the
 * frontend recognizes; `kind` is the runtime's SCR_ERR_* index (backends
 * stamp scr_error_vts[kind] and pick constructor kinds by it). Every
 * emitted module carries ALL of these class defs (flagged `runtime`) so the
 * program's preorder numbering always covers them — the runtime's own
 * throws (JSON/dynCheck/regex, and the erased-global read that spells
 * ReferenceError) mint instances of these classes whether or not user code
 * mentions Error. Adding a row therefore shifts every LATER preorder
 * number in every program, which is diff noise in emitted output and not a
 * behaviour change: the intervals still nest the same way. */
export const RUNTIME_ERROR_CLASSES: ReadonlyMap<string, { lib: string; kind: number; base: string | null }> =
  new Map([
    ["%Error", { lib: "Error", kind: 0, base: null }],
    ["%TypeError", { lib: "TypeError", kind: 1, base: "%Error" }],
    ["%RangeError", { lib: "RangeError", kind: 2, base: "%Error" }],
    ["%SyntaxError", { lib: "SyntaxError", kind: 3, base: "%Error" }],
    // DOMException — the web-standard error shape (a Node global since
    // v17). Its extra state (the legacy numeric code, the options form's
    // cause) lives in runtime-side slots BEYOND the ScrError prefix the IR
    // fields describe, reached only through the error.dom* libCalls — so
    // user `extends DOMException` is fenced (the subclass layout would
    // overlap the hidden slots), where the others extend freely.
    ["%DOMException", { lib: "DOMException", kind: 4, base: "%Error" }],
    // ReferenceError. It is LAST so DOMException keeps kind 4 — the runtime
    // has `kind == SCR_ERR_DOMEX` tests and scr_json.c has kind-4 rendering
    // cases, and renumbering them buys nothing.
    //
    // What made it worth a runtime class rather than a name compare: the
    // runtime already THROWS this error — `scr_undef_global_read` is the
    // erased-`declare const` stance and the ES-module `require` rule, whose
    // whole subject is "Node defines no such binding here". Before this row
    // that throw minted an SCR_ERR_ERROR wearing the string
    // "ReferenceError", and `e instanceof ReferenceError` had no lowering
    // at all. Answering it by COMPARING THE NAME would have been a silent
    // wrong answer: `const e = new Error("x"); e.name = "ReferenceError"`
    // compiles here and Node calls that instanceof false. A vtable with its
    // own preorder interval is the only test that agrees with Node, and it
    // is what `dyn.errInstanceof` was already built to ask.
    //
    // The layout is a plain ScrError — no hidden slots — so `extends
    // ReferenceError` compiles like `extends TypeError`.
    ["%ReferenceError", { lib: "ReferenceError", kind: 5, base: "%Error" }],
    // AggregateError (kind 6, appended after ReferenceError). Runtime-minted by
    // autoSelectFamily's failed chain; `errors` is the non-enumerable member.
    ["%AggregateError", { lib: "AggregateError", kind: 6, base: "%Error" }],
  ]);

/** The SCR_ERR_* kind of a runtime error class the CHECKED-DYNAMIC TREE can
 * carry both ways, or null.
 *
 * The tree's error encoding is Node's own shape — a [[Prototype]] link to
 * `%Error.prototype%` plus the name/message/code data — and the runtime
 * keeps an IDENTITY EDGE beside it (`scr_errdyn_cache`) from the dyn node
 * back to the ScrError it was built from. That edge is what makes a
 * SUBCLASS answerable: `scr_dyn_err_instanceof` reads the cached error's
 * own vtable and compares it against `scr_error_vts[kind]`'s preorder
 * interval — the identical test a static `x instanceof TypeError`
 * compiles to, so the two spellings cannot disagree.
 *
 * The comment this replaces said the encoding "records a name string and
 * not a class interval, so a dyn error validated into a %TypeError slot
 * would answer that slot for any error at all". That was true of the
 * MARKER test alone and false of the pair: the marker says "an error", the
 * cache says WHICH one. Validating on the marker only is what would have
 * been wrong; validating on both is exact, and an alien error-shaped
 * object (no cache entry, so no class) answers FALSE — which is Node,
 * where an object carrying Error.prototype is not a TypeError.
 *
 * `%DOMException` rides along, and its WIDER LAYOUT is the reason it is
 * safe rather than the reason to exclude it: the interval test only
 * succeeds on a CACHED pair, so the pointer handed back is the very
 * ScrDomException the value was minted from, never a rebuilt ScrError
 * wearing the name. An alien error-shaped object has no cache entry, so it
 * fails the test and never reaches the extraction at all. (Excluding it
 * left one class of the five ICE-ing where its four siblings answered —
 * `v instanceof DOMException` on an 'unknown', then a read — which is the
 * abort-instead-of-fence shape this tree keeps digging out.)
 *
 * Every builtin error shares the ScrError pointer type in the emitters, so
 * one extraction call serves all of them. */
export function dynErrorClassKind(className: string): number | null {
  return RUNTIME_ERROR_CLASSES.get(className)?.kind ?? null;
}

/** Whether a class is one the error encoding carries — the predicate form
 * of `dynErrorClassKind`, for the many sites that only need the yes/no. */
export function isDynErrorClass(className: string): boolean {
  return dynErrorClassKind(className) !== null;
}

/** The runtime-provided node:events EventEmitter class (ScrEmitter /
 * scr_emitter_*, scr_events_emitter.c — link-gated by moduleUsesEmitter,
 * so unlike the error classes its def rides a module only when the
 * program touches the surface). The '%' name keeps it clear of user
 * identifiers, exactly like the error classes. Backends emit no struct/
 * RC/vtable for it; user subclasses embed the ScrEmitter prefix (the
 * registry pointer and the display-name slot, stamped by the emitted
 * allocation) and main() stamps the runtime vtable's preorder interval.
 * The emitter hierarchy is UNCONDITIONALLY cycle-capable: the registry
 * owns listener closures, whatever the subclass fields say. */
export const RUNTIME_EMITTER_CLASS = "%EventEmitter";

/** The runtime-provided node:stream classes (ScrStream / scr_stream_*,
 * scr_stream.c — link-gated by moduleUsesStream). They root at the
 * emitter class (base chains below), so the emitter method surface and
 * upcasts apply unchanged; every instance shares ONE runtime layout (the
 * ScrEmitter prefix plus a lazily-allocated stream-state pointer), so a
 * Duplex upcast to Readable is the usual pointer reinterpret. `sides`
 * names which halves the class carries — the lowering admits readable
 * members on "r"-siders, writable members on "w"-siders. User `extends`
 * compiles (phase 2): subclass structs embed the full ScrStream prefix
 * (registry, display name, state pointer — one slot past the emitter
 * prefix), construction runs the emitted allocation then a stream .init
 * libCall at super(options), and overridden underscore methods bind as
 * synthesized wrapper closures dispatching through the vtable; main()
 * stamps each runtime vtable's preorder interval like the emitter's. */
export const RUNTIME_STREAM_CLASSES: ReadonlyMap<
  string,
  { lib: string; base: string; sides: "r" | "w" | "rw" }
> = new Map([
  ["%Readable", { lib: "Readable", base: RUNTIME_EMITTER_CLASS, sides: "r" }],
  ["%Writable", { lib: "Writable", base: RUNTIME_EMITTER_CLASS, sides: "w" }],
  ["%Duplex", { lib: "Duplex", base: "%Readable", sides: "rw" }],
  ["%Transform", { lib: "Transform", base: "%Duplex", sides: "rw" }],
  ["%PassThrough", { lib: "PassThrough", base: "%Transform", sides: "rw" }],
]);

/** The DUPLEX WIDENING: a Duplex-rooted stream value flowing into a
 * `%Writable` slot. Node models a Duplex as `class Duplex extends Readable
 * implements Writable` — one prototype chain, TWO interfaces — and the IR
 * class forest can carry only ONE base, so it carries the prototype
 * chain's (`%Duplex` extends `%Readable`) and the WRITABLE half of a
 * Duplex is invisible to the nominal `isSubclassOf` test. This predicate
 * is that missing half, and it is exactly what @types/node admits: a
 * `Readable` is NOT assignable to `Writable`, a `Duplex`/`Transform`/
 * `PassThrough` (and any user subclass of one) is.
 *
 * The reinterpret is sound for the same reason every other stream upcast
 * is: all five runtime stream classes share ONE runtime layout (ScrStream
 * — the ScrEmitter prefix plus the state pointer), and a user subclass
 * embeds that whole prefix, so widening is a pointer cast with no field
 * motion. `isStrictSubclass` is passed IN so the frontend and the IR
 * validator answer from ONE copy of the rule (two copies of a stream
 * predicate have drifted apart in this compiler before).
 *
 * `%Writable` ONLY: a `%Duplex` destination needs both halves, and the
 * widening to `%Readable` is a real extends edge isSubclassOf already
 * answers. The matching RUNTIME question — `x instanceof Writable` — is
 * streamInstanceOfExpr, which admits the same subtree. */
export function streamDuplexWidensToWritable(
  from: string,
  to: string,
  isStrictSubclass: (sub: string, sup: string) => boolean,
): boolean {
  if (to !== "%Writable" || from === "%Writable") return false;
  return from === "%Duplex" || isStrictSubclass(from, "%Duplex");
}

/** An INCOMING MESSAGE flowing into a `Readable` slot (`body: res`,
 * `readAllBytes(res)`, `res` piped through `pipeline`). Node's
 * `class IncomingMessage extends stream.Readable` makes this a plain
 * upcast there; here it is neither an upcast nor a widening, because the
 * two are different REPRESENTATIONS — an httpReq is an ScrHttpReq (a
 * parsed head plus four listener lists) and a %Readable is an ScrStream
 * (the ScrEmitter prefix plus a readable state block). There is no shared
 * prefix to reinterpret, so unlike streamDuplexWidensToWritable directly
 * above, admitting this pair costs a runtime ADAPTER
 * (`http.reqBodyStream` — scr_http_body.c), not a pointer cast.
 *
 * It lives here for the reason that one does: the top-level coercion and
 * the width-lift PLAN each need the answer, and two copies of a stream
 * predicate have drifted apart in this compiler before.
 *
 * `%Readable` exactly. A `%Duplex`/`%Writable` destination wants a
 * writable half a response body does not have, and a user subclass of
 * Readable wants fields the adapter never allocates — both keep their
 * fences.
 *
 * NOT the reverse: nothing converts a Readable into an IncomingMessage,
 * and no slot asks. */
export function httpReqIsReadableIn(from: IrType, to: IrType): boolean {
  return from.kind === "httpReq" && to.kind === "object" && to.className === "%Readable";
}

/** A record shape's field. shapeHasAccessorSlots keeps its answer per field ARRAY and length, reading only names, so both are fixed
 * here: the array is read-only and so is `name`. `type` is writable for its one writer, shape-unify's type rewrite, which no kept
 * answer reads. */
export type IrShapeField = { readonly name: string; type: IrType };

export interface IrRecordShape {
  /** VIEW GRANT (frontend/types.ts viewShapeKeys): the struct carries one hidden trailing `ScrDyn *` member,
   * the OBJECT the record is a view of (NULL when the record was built any other way). Part of the shape's
   * interned identity, like `indexValue`. */
  view?: true;
  /** DYN VIEW IDENTITY: set by viewRewrite on a view shape whose records are the key of a Map / Set / WeakMap or searched by indexOf /
   * includes / lastIndexOf somewhere in the program. Only those shapes build ONE record per (dynamic object, shape) and pay for the
   * registry (scr_dynview_canon); a plain field read of any other view shape builds its record exactly as before. */
  canon?: true;
  /** Frontend-assigned shape id (`r0`, `r1`, ...). */
  id: string;
  /** Sorted by field name (canonical order). Types are never void. */
  fields: readonly IrShapeField[];
  /** A TUPLE shape (`[string, number]`): fields are exactly "0".."n-1" —
   * one per position, arity = fields.length. Same struct/RC/trace emission
   * as any record; the flag changes the SURFACE (literal-index access,
   * constant length, JSON as an array with exact-arity validation) and is
   * part of the shape's interned identity, keeping tuples distinct from
   * numeric-keyed object records (which serialize as objects). */
  tuple?: true;
  /** A STRING INDEX SIGNATURE's value type (`{ input?: string;
   * [key: string]: unknown }`, `Record<string, string>`): the shape is a
   * HYBRID — declared fields keep their static struct slots (field access
   * stays a struct read), and undeclared keys live in an OVERFLOW map the
   * struct embeds (string-keyed, insertion-ordered, values uniformly this
   * type). Part of the interned identity: `{a: string}` with and without
   * an index signature are distinct shapes. `unknown` values are `dyn`
   * (the ONE position besides locals/params where dyn rides a container —
   * internal to the shape, reads surface it as an ordinary dyn value);
   * otherwise the supported value kinds mirror map values. Never combined
   * with `tuple`. dynCheck against such a shape CAPTURES undeclared keys
   * into the overflow (width tolerance becomes width capture — see
   * dynCheck), and JSON serialization appends overflow entries after the
   * declared fields in insertion order. */
  indexValue?: IrType;
  /** Field names in FIRST-SEEN declaration order (the checker's property
   * order of the first ts.Type interned to this shape) — metadata, NOT
   * part of the interned identity: a later structurally-equal type with a
   * different member order shares the shape and the first one's order.
   * JSON.stringify, Object.keys/values/entries, record→dyn conversion,
   * and util.inspect all emit this order; JS's per-object insertion order
   * matches it whenever objects are constructed in declaration order
   * (SEMANTICS.md 36 documents the divergence when they are not).
   * Absent on tuples (positional by construction). Names the shape's
   * fields carry that declaredOrder OMITS are internal '%'-fields (Dirent's
   * %dtype) — hidden from every key-order surface, JSON included. */
  declaredOrder?: string[];
  /** ACCESSOR-carrying shapes only: the FULL own-key order of the literal, with
   * each accessor property named by its property name (not its `%get:`/`%set:`
   * slot). It is what places an accessor among the data keys when the record
   * converts to dyn (emit-walkers.ts / llvm/dyn.ts). Part of the interned
   * identity (keyOf), unlike declaredOrder: two literals with the same
   * members in another order must not share one. Absent when the shape has no accessor
   * slot, or when the mapper did not record one; canConvertToDyn refuses an
   * accessor shape without it. */
  keyOrder?: string[];
  /** The HIDDEN per-instance `toString` slot: not a field, not a key, not
   * part of the interned identity — one trailing struct member
   * (`ScrClosure *`, a `() => string`) both backends lay out after the
   * declared fields and the overflow map, NULL on every fresh record.
   *
   * It exists because MATERIALIZING a record loses a JS object's
   * `toString`. `x as LongLike` is the identity in JS, so `String(x)`
   * still reaches the prototype method; scriptc's dynCheck and its
   * class→record projections COPY the declared members into a struct,
   * after which every ToString question answers Object.prototype's
   * constant — silently wrong for exactly the values (protobuf `Long`, a
   * shipped package's class behind a checked cast) the boundary exists to
   * admit. A `%toString` FIELD cannot carry it: objToRecordPlan and eight
   * more rules DECLINE any shape carrying a `%` field, so the projection
   * that would fill the slot could never run. A shape-level FENCE cannot
   * either: it refuses correct programs (a record literal and a
   * toString-less class project into the same shape, and `[object Object]`
   * is their right answer).
   *
   * So the slot is per-INSTANCE and invisible to every frontend guard and
   * every key-order surface (Object.keys, JSON, util.inspect,
   * declaredOrder — all of which iterate `fields`). NULL means "nothing
   * carried a toString in here", which is precisely when the constant IS
   * Node's answer. Set monotonically during lowering — by a ToString READ
   * site over this shape, and by a projection whose class HAS a callable
   * toString — and read by both backends to size the struct. */
  tostr?: true;
  /** The HIDDEN per-instance OWN-KEY mask: not a field, not a key, not
   * part of the interned identity — one trailing byte array
   * (`1 + ceil(fields.length / 8)` bytes) both backends lay out after the
   * declared fields, the overflow map and the toString slot, ZERO on every
   * fresh record.
   *
   * It exists because MATERIALIZING a record out of a DYNAMIC value loses
   * the source object's OWN-key set. `x as IMsg` is the identity in JS, so
   * `Object.keys(x)` still answers the keys the object really carries;
   * scriptc's dynCheck builder READS every declared member, and a read is
   * JS's [[Get]] — own data, else the PROTOTYPE chain. A prototype-carried
   * default (`Msg.prototype.albumMessage = null`, which is exactly what
   * `pbjs --target static-module` emits, and the shape every JS class has)
   * therefore lands in the struct slot as a value, and every own-key
   * surface downstream reads the slot and answers "present". Measured on
   * zapo: `Object.keys(message)` answered ~200 keys where Node answers one,
   * and 1,790 of the 1,794 payload leaf differences per paired run were
   * this.
   *
   * The slot alone cannot carry it. `{a?: T}` and `{a: T | undefined}`
   * intern to ONE shape (per-instance-keys.test.ts), so the undefined arm
   * is the only presence signal a record has, and it is a signal about the
   * VALUE. Writing the undefined arm for a prototype-inherited member fixes
   * every enumeration and BREAKS every read (`t.albumMessage` answers
   * `undefined` where JS answers `null`) — one silent wrong value traded
   * for another. The mask separates the two facts: the slot keeps the
   * VALUE JS reads, the mask carries the OWN-NESS JS enumerates.
   *
   * BYTE 0 IS THE VALIDITY FLAG, and it is what keeps this additive: 0
   * means "no crossing wrote this instance", which is every record built
   * any other way, and every surface then falls back to the undefined-arm
   * rule it uses today. Only an instance a dynCheck builder materialised
   * carries a 1 there. Field `i` (its index in `fields`) owns bit
   * `1 << (i & 7)` of byte `1 + (i >> 3)`.
   *
   * Armed by armOwnMasks() after lowering, from the dynCheck targets the
   * module actually contains — the same construction SC6002 advises about,
   * which until now printed a note and shipped the wrong value. */
  ownmask?: true;
  /** This shape is the TARGET of a required-absent width completion: some
   * construction of it (recordWidthHelper's completed literal) leaves a
   * REQUIRED field - one with no undefined arm, so no value of its type
   * can mean "absent" - unwritten and its own-key bit CLEAR.
   *
   * `ownmask` alone cannot carry that. Byte 0 tells the enumeration
   * surfaces to read the bits, and they then answer correctly: the key is
   * not own, so Object.keys, JSON.stringify, hasOwn and the record-to-dyn
   * walker all skip it, which is exactly Node's answer. But a plain READ
   * of that field still loads the slot, and the slot holds the allocator's
   * zero - NULL for a record, 0 for an f64 - where JavaScript answers
   * `undefined`. A NULL is a segfault and a 0 is a silent wrong number.
   *
   * So a read of a required field on a shape carrying this flag asks the
   * mask first and THROWS a catchable TypeError when the bit is clear.
   * That is `narrow`'s and `dynOut`'s stance one node over: a checked
   * extraction that throws only where the value genuinely is not there,
   * and never a silent wrong answer. It costs one branch, and only on the
   * shapes a completion actually targeted - every shape armed for a
   * DYNCHECK crossing is untouched, which matters because there a clear
   * bit means "inherited from the prototype", a value the read must still
   * return.
   *
   * Set by armOwnMasks() alongside `ownmask`, from the targets
   * recordWidthPlan's absentRequired arm recorded while lowering. */
  reqabsent?: true;
  /** KEY ORDER INDEX: the several own-key orders this shape's constructions spell (every literal of it that this program
   * writes), `keyOrders[0]` being `declaredOrder`. A record is a monomorphic struct and has one declaredOrder, so a shape
   * that two literals build in two orders enumerated in the first and printed the other wrong. When it has more than one
   * the struct carries a hidden byte (KEYIX_MEMBER) naming the order the instance was built with, a literal stores it
   * (recordLit.ordIx), and every enumeration surface switches on it. Absent on the shape every site agrees on: the
   * layout, the code and the cost are exactly what they were. Set by the post-lowering order pass, not interned. */
  keyOrders?: string[][];
  /** KEY LIST: keys written AFTER construction (an optional member assigned later, or deleted and written again) take their
   * place in the object by WRITE order, which no per-shape order can carry. A shape the order pass found written that way
   * carries a hidden order record (KEYLIST_MEMBER, the class model's `sc_ord`): byte 0 counts the late keys, bytes 1.. are their
   * field ordinals (the index into `fields`) in the order they were first written. A write of an ABSENT key appends it, a
   * delete removes it, and enumeration lists the construction-order keys that are not in the record first, then the record.
   * Absent on every other shape: layout, code and cost unchanged. Set by the post-lowering order pass, not interned. */
  keyList?: true;
  /** With `keyList`: EVERY field is listed, not only the optional ones (the shape is the destination of a spread or rest of a
   * listed record, whose copy writes all its keys in the source's order). */
  keyListAll?: true;
  /** The IteratorResult record (`{ value, done }`): the resume thunk builds it WHOLE, so it writes the own-key mask with both
   * bits set and an undefined `value` prints as `value: undefined`; a literal a program writes into the same shape
   * establishes its own mask (a literal that omits `value` has no such key). Part of the interned identity (keyOf). */
  genResult?: true;
  /** How Node RENDERS a value of this shape, for the shapes the frontend
   * interns from a BUILTIN whose rendering is not a plain object's. Every
   * member is part of the interned identity, on internalFieldNamesOf's
   * argument: a user literal structurally equal to a builtin's row must
   * not inherit the builtin's rendering, and an ABSENT `builtin`
   * contributes nothing to the key, so no existing shape's numbering
   * moves. See IrBuiltinRendering. */
  /** The HIDDEN per-instance SOURCE [[Prototype]]: not a field, not a key,
   * not part of the interned identity — one trailing `ScrDyn *` member
   * (refcounted and traced) both backends lay out LAST, NULL on every
   * fresh record. Written at the dyn→record builder from the source
   * object's own [[Prototype]] link, and read by exactly three places: the
   * record→dyn walker, the dynamic-keyed READ's miss path, and `in`.
   *
   * It exists because a record is a MONOMORPHIC STRUCT with slots for the
   * members its type names and nowhere at all to hold a chain — and the
   * own-key mask, which fixed WHICH members a crossed value enumerates,
   * made that gap observable. The mask lets the record→dyn walker DEMOTE
   * an inherited member instead of writing it as an own key, and before
   * this the walker had to SYNTHESISE a prototype object to demote it
   * into. Two consequences, both measured, both regressions the mask's own
   * report named:
   *
   *   A read of an inherited member through a `Record<string, unknown>`
   *   VIEW of an already-crossed value answered `undefined`, and `in`
   *   answered false, where JS answers the prototype's value and true. The
   *   index-signature capture copies the source's OWN entries into the
   *   overflow map, so the chain simply ended at that second crossing.
   *   (10 cells of an 80-cell population, MATCH→WRONG.)
   *
   *   `deepStrictEqual` compares [[Prototype]]s by IDENTITY — that is what
   *   makes `deepStrictEqual(new A(1), {a: 1})` throw — and a FRESH
   *   prototype per crossing made two crossed values of one shape compare
   *   NOT-EQUAL where Node and a record with no mask both say EQUAL.
   *
   * Carrying the SOURCE's own prototype settles both, and settles the
   * second one honestly: there is exactly one such object per source
   * prototype, so identity is restored rather than approximated by a
   * structural compare (which would turn a loud failure into a silent
   * PASS for two constructors whose prototypes happen to hold equal
   * values — the trade scr_assert.c's slots arm exists to prevent).
   *
   * It is the SOURCE'S PROTOTYPE and not the source OBJECT. The object
   * would keep a whole dynamic graph alive per crossed record; the
   * prototype is one shared object per constructor, it is what every
   * question here actually asks, and it is what JS itself keeps: `x as T`
   * is the identity, so the value's [[Prototype]] never changed.
   *
   * A synthesised prototype has NOT disappeared: a member the source
   * carried as a non-enumerable OWN property is on neither the member
   * table nor the chain, so the walker still demotes THOSE into a fresh
   * object — and links the source's prototype behind it, so nothing is
   * lost and the common case (no such member) keeps one shared object. */
  srcproto?: true;
  builtin?: IrBuiltinRendering;
}

/** How Node renders one interned builtin shape (IrRecordShape.builtin).
 *
 *   ctorName    the constructor name util.inspect prefixes: Node prints
 *               `Dirent { name: 'a.txt', ... }`. It feeds
 *               ScrDyn.v.obj.cname, the field `new F()` already sets and
 *               scr_insp_dyn already prints -- the record-to-dyn
 *               converter simply never set it.
 *   nullProto   the value was built with Object.create(null), so Node
 *               prefixes `[Object: null prototype]` (os.userInfo()'s
 *               result). Feeds ScrDyn.null_proto, which already exists
 *               for Object.create(null) and which deepStrictEqual and
 *               ToPrimitive already read.
 *   slotSymbols for an INTERNAL field (one declaredOrder omits), the
 *               description of the SYMBOL Node keeps the same cell under:
 *               fs.Dirent's `%dtype` is Node's `Symbol(type)`, so the map
 *               is `{ "%dtype": "type" }`. It is also the STORAGE KEY in
 *               the dyn slot table (slotStorageKey), which is what lets
 *               the runtime render it without knowing any shape: a slot
 *               key that does NOT begin with '%' is a Node symbol
 *               description and util.inspect prints
 *               `Symbol(<key>): <value>`; one that does is the compiler's
 *               own and is printed nowhere.
 *
 * StringDecoder's `%pending` is deliberately ABSENT from slotSymbols even
 * though Node keeps that cell under `Symbol(kNativeDecoder)`: Node's
 * value there is a SEVEN-BYTE native state buffer (the buffered bytes,
 * the missing count, the buffered count, the encoding id) and this tier
 * holds a packed f64, so naming the symbol would have printed the packed
 * number on stdout -- the exact leak the reserved-key change removed.
 * Absent means "not rendered", which leaves the decoder's rendering
 * wrong about a cell rather than wrong with a fabricated value. */
export interface IrBuiltinRendering {
  ctorName?: string;
  nullProto?: true;
  slotSymbols?: Readonly<Record<string, string>>;
}

/** The CANONICAL spelling of a builtin rendering, for the interner's key.
 * Empty answers "" and therefore contributes nothing -- the rule the
 * internal field SET follows, for the same reason: every shape without
 * one keeps the exact key it had. */
export function builtinRenderingKey(b: IrBuiltinRendering | undefined): string {
  if (!b) return "";
  const syms = Object.entries(b.slotSymbols ?? {}).sort(([a], [c]) => (a < c ? -1 : 1));
  if (!b.ctorName && !b.nullProto && syms.length === 0) return "";
  return JSON.stringify([b.ctorName ?? "", b.nullProto === true, syms]);
}

/** Where an INTERNAL field's cell lives in the dyn SLOT table: the Node
 * symbol description when the shape names one, else the field name.
 *
 * ONE definition, called by both backends in BOTH directions -- a
 * converter and a check that disagreed here would be a round trip that
 * silently loses its state, which is exactly why internalSlotFields is
 * one function too. */
export function slotStorageKey(shape: IrRecordShape, field: string): string {
  return shape.builtin?.slotSymbols?.[field] ?? field;
}

/** The byte width of a shape's hidden own-key mask: one VALIDITY byte plus
 * one bit per declared field. Stated once so both backends lay out the same
 * struct; `fields` is the canonical (name-sorted) list, so the bit index is
 * a field's position in it and never moves. */
/** THE INFERRED-FIELD ORDER RECORD (per-instance insertion order of the
 * fields a JS class first writes after its declarations). One record per
 * class HIERARCHY: the root's struct carries it as its first member after the
 * prefix (every class of the hierarchy declares it at the same index, so an
 * upcast reads the same record), `ORD_MEMBER`, sized 1 + count bytes: byte 0
 * is how many ordinals are written, bytes 1.. are the ordinals in write order.
 * An ordinal names a field across the whole hierarchy (base first). Null when
 * no class of the hierarchy has inferred fields: such hierarchies are laid out
 * exactly as before. */
export const ORD_MEMBER = "sc_ord";
export interface OrdPlan {
  /** The hierarchy root of a class (the top-most class of its base chain
   * among `classes`), or null for a class outside the list. */
  rootOf(cls: string): string | null;
  /** Bytes of the record the hierarchy of `cls` carries (0 = none). */
  recordBytes(cls: string): number;
  /** The field's ordinal within its hierarchy, or null when the field is not
   * inferred (static slot). */
  ordinalOf(cls: string, field: string): number | null;
  /** The hierarchy's inferred field names by ordinal (for the member table). */
  namesOf(cls: string): string[];
}
const ORD_PLAN_CACHE = new WeakMap<readonly IrClassDef[], OrdPlan>();
/** orderRecordPlanOf, computed once per class list (the emitters ask per class). */
export function orderRecordPlanCached(classes: readonly IrClassDef[]): OrdPlan {
  let p = ORD_PLAN_CACHE.get(classes);
  if (p === undefined) {
    p = orderRecordPlanOf(classes);
    ORD_PLAN_CACHE.set(classes, p);
  }
  return p;
}
export function orderRecordPlanOf(classes: readonly IrClassDef[]): OrdPlan {
  const byName = new Map(classes.map((c) => [c.name, c] as const));
  const rootMemo = new Map<string, string | null>();
  const rootOf = (name: string): string | null => {
    if (rootMemo.has(name)) return rootMemo.get(name)!;
    let cur = byName.get(name);
    if (cur === undefined) { rootMemo.set(name, null); return null; }
    // A chain rooted in a runtime ERROR class has no record: the record would sit before the
    // runtime's ScrError prefix, which the cast to ScrError reads from its first field.
    for (let b: string | undefined = cur.base; b !== undefined; ) {
      if (RUNTIME_ERROR_CLASSES.has(b)) { rootMemo.set(name, null); return null; }
      const bc = byName.get(b);
      if (bc === undefined) break;
      b = bc.base;
    }
    let guard = 0;
    // The root is the first EMITTED class of the chain: a runtime-provided base (EventEmitter,
    // the stream and error classes) has its own struct, and the record lives after its prefix
    // in the first program class below it.
    while (cur.base !== undefined && byName.has(cur.base) && byName.get(cur.base)!.runtime !== true && guard++ < 1000) {
      cur = byName.get(cur.base)!;
    }
    rootMemo.set(name, cur.name);
    return cur.name;
  };
  const ordinals = new Map<string, number>(); // `${root}\0${field}` -> ordinal
  const names = new Map<string, string[]>(); // root -> names by ordinal
  for (const c of classes) {
    const root = rootOf(c.name);
    if (root === null) continue;
    for (const f of c.ordered ?? []) {
      const key = `${root}\0${f}`;
      if (ordinals.has(key)) continue;
      const list = names.get(root) ?? [];
      ordinals.set(key, list.length);
      list.push(f);
      names.set(root, list);
    }
  }
  return {
    rootOf,
    recordBytes(cls) {
      const root = rootOf(cls);
      if (root === null) return 0;
      const n = names.get(root)?.length ?? 0;
      return n === 0 ? 0 : 1 + n;
    },
    ordinalOf(cls, field) {
      const root = rootOf(cls);
      if (root === null) return null;
      return ordinals.get(`${root}\0${field}`) ?? null;
    },
    namesOf(cls) {
      const root = rootOf(cls);
      return root === null ? [] : [...(names.get(root) ?? [])];
    },
  };
}

export function ownMaskBytes(shape: { fields: readonly { name: string }[] }): number {
  return 1 + ((shape.fields.length + 7) >> 3);
}

/** Field `name`'s bit in a shape's own-key mask: which BYTE of the mask
 * holds it and which bit of that byte. Null when the shape does not carry
 * the field (nothing to mask). Byte 0 is the validity flag, so field bits
 * start at byte 1. */
export function ownMaskBit(
  shape: { fields: readonly { name: string }[] },
  name: string,
): { byte: number; bit: number } | null {
  const i = shape.fields.findIndex((f) => f.name === name);
  if (i < 0) return null;
  return { byte: 1 + (i >> 3), bit: 1 << (i & 7) };
}

/** What a literal's `presence` stores into the mask: byte 0 (VALID, plus the
 * shape's own null-prototype claim, which an instance no crossing wrote
 * answers with) and ONE constant per mask byte holding the bits of every
 * field entry flagged `own`. Constants, so a literal costs one byte store
 * per mask byte rather than a read-modify-write per field. Null when the
 * shape did not arm the mask. Both backends call this, so they cannot
 * disagree about which bits a literal sets. */
export function presenceMaskStores(
  shape: OwnMaskShape & { builtin?: { nullProto?: boolean } },
  fields: { name: string; overflow?: true; drop?: true; own?: true; ownIf?: unknown }[],
): { byte: number; value: number }[] | null {
  if (shape.ownmask !== true) return null;
  const bytes = new Map<number, number>();
  bytes.set(0, OWNMASK_VALID | (shape.builtin?.nullProto === true ? OWNMASK_SRC_NULL_PROTO : 0));
  for (const f of fields) {
    if (f.own !== true || f.overflow || f.drop) continue;
    const bit = ownMaskKeyBit(shape, f.name);
    if (bit) bytes.set(bit.byte, (bytes.get(bit.byte) ?? 0) | bit.bit);
  }
  return [...bytes].sort((a, b) => a[0] - b[0]).map(([byte, value]) => ({ byte, value }));
}

/** The shape fields ownMaskKeyBit needs, so both the structural callers
 * (emit-shapes, llvm/shapes) and IrRecordShape itself fit. */
export type OwnMaskShape = {
  ownmask?: true;
  genResult?: true;
  tuple?: true;
  declaredOrder?: string[];
  fields: readonly { name: string }[];
};

/** Field `name`'s bit in a shape's own-key mask, or null when the field
 * takes no bit at all — the ONE question every mask site asks, so the
 * builder that STAMPS a bit and the walker that READS it cannot drift.
 *
 * Null for three reasons, and the third is the one that bites: the shape
 * did not arm; the shape does not carry the field; or the field is an
 * INTERNAL SLOT (internalFieldNamesOf — declaredOrder omits it), which is
 * not a JS key on any surface and travels in ScrDyn's slot table instead
 * of its member table.
 *
 * The test is deliberately NOT on the '%' SPELLING, and it was, on the
 * branch that introduced the mask. '%' is a legal first character of a
 * JavaScript property name, so a user's own `{ "%dtype": 7, name: "n" }`
 * IS in its shape's declaredOrder and IS an ordinary key that has to take
 * a bit like any other. A field one site skips and another masks is worse
 * than either rule alone: the builder never stamps it, the record→dyn
 * walker finds the bit clear, and the key is DEMOTED to the prototype on
 * every crossing — silently, and only for that one namespace. */
export function ownMaskKeyBit(shape: OwnMaskShape, name: string): { byte: number; bit: number } | null {
  if (shape.ownmask !== true) return null;
  const internal = internalFieldNamesOf(shape.fields.map((f) => f.name), shape.declaredOrder, shape.tuple === true);
  if (internal.includes(name)) return null;
  return ownMaskBit(shape, name);
}

/** Byte 0 of the hidden own-key mask is a small BITSET about the crossing
 * itself, not about any one field.
 *
 *   bit 0  VALIDITY — a dynCheck builder wrote this instance. Zero on
 *          every record built any other way, which is what makes the mask
 *          additive (ownMaskBit's row).
 *   bit 1  the SOURCE object's [[Prototype]] was NULL (Object.create(null),
 *          which is how os.userInfo() builds its result). Only meaningful
 *          when bit 0 is set. */
export const OWNMASK_VALID = 1;
export const OWNMASK_SRC_NULL_PROTO = 2;
/** bit 2  the instance was built by a COMPLETED LITERAL - an object
 * literal that omitted a REQUIRED field of its shape, which only an `as`
 * cast can spell (`{} as Record<AbPropName, AbPropConfigEntry>`). Set
 * together with VALID, and the one thing that separates the two
 * populations that now share the mask.
 *
 * Every surface that ENUMERATES asks VALID and nothing else: a crossing
 * and a completion both mean "the bits, not the slots", and they agree.
 * The READ is where they part. On a crossing a clear bit means the source
 * INHERITED the member, and the slot holds the value JS would return, so
 * the read must hand it over. On a completion a clear bit means the slot
 * was never written and holds the allocator's zero, so the read must
 * throw instead (IrRecordShape.reqabsent). One flag, asked only by the
 * read, and the crossing population is bit-for-bit unaffected. */
export const OWNMASK_COMPLETED = 4;

/** Whether one record INSTANCE is a null-prototype object — the single
 * question the record→dyn walker and util.inspect's static renderer both
 * ask, spelled once so one object cannot get two spellings inside one
 * process.
 *
 * It is a fact about the INSTANCE and a record shape is STRUCTURAL, which
 * is the whole difficulty. `IrRecordShape.builtin.nullProto` is a claim
 * about how the RUNTIME builds one builtin (os.userInfo() is
 * Object.create(null)); a value MATERIALISED out of a dynamic one shares
 * the shape and carries whatever ITS source carried. Before this, an
 * armed shape simply gave the claim up for every instance of it — which
 * left `util.inspect(os.userInfo())` printing the plain form AND, worse,
 * `deepStrictEqual(os.userInfo(), {…the same five members…})` answering
 * EQUAL where Node throws: a silent PASS on an assertion that must fail.
 *
 * `const` is every shape no crossing armed: the claim folds at compile
 * time and nothing is emitted. `instance` is an armed shape: mask byte 0
 * decides, and `claim` is what an instance NO crossing wrote still
 * answers. */
export function nullProtoRule(
  shape: OwnMaskShape & { builtin?: IrBuiltinRendering },
): { kind: "const"; value: boolean } | { kind: "instance"; claim: boolean } {
  const claim = shape.builtin?.nullProto === true;
  return shape.ownmask === true ? { kind: "instance", claim } : { kind: "const", value: claim };
}

/** Object-literal ACCESSOR properties (`{ get x() {...}, set x(v) {...} }`)
 * live on the shape as reserved '%'-fields holding closures: `%get:x` a
 * `() => T` invoked once per property READ (side effects and all — JS's
 * evaluation), `%set:x` a `(v: T) => void` invoked per WRITE. The property
 * name itself has NO data slot. Like every '%'-field the slots stay out of
 * declaredOrder — and because the slot types are funcs, accessor-carrying
 * shapes are never JSON-safe or dyn-convertible; the enumeration surfaces
 * Node would answer differently (Object.keys includes accessor names,
 * values/entries and spread invoke the getters) fence by name at their
 * lowerings. */
export function accessorSlotProp(fieldName: string): { kind: "get" | "set"; prop: string } | null {
  if (fieldName.startsWith("%get:")) return { kind: "get", prop: fieldName.slice(5) };
  if (fieldName.startsWith("%set:")) return { kind: "set", prop: fieldName.slice(5) };
  return null;
}

/** An accessor-carrying shape the record-to-dyn walker can build exactly. */
export function accessorShapeCrosses(shape: IrRecordShape): boolean {
  return shape.keyOrder !== undefined && shape.ownmask !== true && shape.srcproto !== true &&
    shape.reqabsent !== true && shape.indexValue === undefined && shape.tuple !== true;
}

/** The full key order of an accessor-carrying shape the walker is about to
 * build. canConvertToDyn admits such a shape only with a recorded keyOrder, so
 * a missing one is an emitter bug, and it stops the compile rather than
 * guessing an order (a guessed order is a silent key-order divergence). */
export function accessorKeyOrderOf(shape: IrRecordShape): string[] {
  if (shape.keyOrder === undefined) throw new Error(`emitter bug: accessor shape ${shape.id} reached the dyn walker without a key order`);
  return shape.keyOrder;
}

/** True when the shape carries at least one accessor slot (see
 * accessorSlotProp) — the predicate behind every enumeration-surface
 * fence. */
export function shapeHasAccessorSlots(shape: IrRecordShape): boolean {
  // Kept per field ARRAY and length: the walkers ask at every record they visit. A field's name never changes; a slot added later either
  // grows the array (the length) or comes with a new one.
  const fields = shape.fields;
  const kept = accessorSlotAnswers.get(fields);
  if (kept !== undefined && kept.length === fields.length && !memoBypassed()) {
    return MEMO_CHECK === undefined ? kept.has : checkedAnswer("accessor-slots", kept.has, !kept.has, () => fieldsHaveAccessorSlots(fields));
  }
  const has = fieldsHaveAccessorSlots(fields);
  if (!memoBypassed()) accessorSlotAnswers.set(fields, { length: fields.length, has });
  return has;
}

const accessorSlotAnswers = new WeakMap<IrRecordShape["fields"], { length: number; has: boolean }>();

function fieldsHaveAccessorSlots(fields: IrRecordShape["fields"]): boolean {
  return fields.some((f) => accessorSlotProp(f.name) !== null);
}

/** The shape's INTERNAL fields: the ones `declaredOrder` omits.
 *
 * `declaredOrder` is the per-SHAPE record of which members are the type's
 * OWN KEYS. A lowering that hides state behind a builtin's surface —
 * fs.Dirent's `%dtype`, StringDecoder's `%pending`, an object literal's
 * `%get:`/`%set:` accessor slots — declares the field but leaves it OUT
 * of that list, and every key-order surface reads the list rather than
 * `fields` (JSON.stringify, Object.keys/values/entries, util.inspect).
 *
 * It is deliberately NOT a test on the SPELLING. `%` is a legal first
 * character of a JavaScript property name, and a user's own
 * `{ "%dtype": 7, name: "n" }` is Node-exact today on every surface
 * precisely because ITS declaredOrder lists `%dtype`. Skipping fields
 * whose name starts with `%` would break that program to fix this one;
 * asking declaredOrder distinguishes the two, and it is the distinction
 * that already exists.
 *
 * A shape with NO declaredOrder (a tuple; the CJS export-table literal;
 * accessor-narrowed JS shapes) has no internal fields by definition — its
 * whole field list IS its key order.
 *
 * Both backends and both directions of the dyn boundary call THIS
 * function, and that is the point: the record-to-dyn converter and the
 * dyn-to-record check must agree about which cells travel out of band, or
 * a round trip silently loses its state. */
export function internalSlotFields(shape: IrRecordShape): string[] {
  return internalFieldNamesOf(shape.fields.map((f) => f.name), shape.declaredOrder, !!shape.tuple);
}

/** internalSlotFields over a field list that is not a shape yet — the
 * form the SHAPE INTERNER needs, because the internal set is part of a
 * shape's IDENTITY and has to be known before the shape exists.
 *
 * It is part of the identity for one measured reason. `declaredOrder` is
 * first-seen METADATA: two structurally equal field lists share one
 * shape and the FIRST one's order. fs.Dirent's row and a user's own
 * `{ name: "z", parentPath: "p", "%dtype": 2 }` are structurally equal,
 * so before this they shared a shape — and whichever the program mapped
 * first decided, for BOTH, whether `%dtype` was a key. Measured on
 * `4d25bf63`: with the literal first, `Object.keys` of a REAL Dirent
 * answered ["name","parentPath","%dtype"] on the static surface too; with
 * the Dirent first, the user's own key vanished from `JSON.stringify` of
 * their own object. Two silently wrong programs, in opposite directions,
 * from one shared cell.
 *
 * Keying on the internal SET separates them, and separates nothing else:
 * a shape with no internal fields produces the empty set and the byte-
 * identical key it produced before, so no existing program's shape
 * numbering moves. */
export function internalFieldNamesOf(
  fieldNames: string[],
  declaredOrder: string[] | undefined,
  tuple: boolean,
): string[] {
  if (tuple || !declaredOrder) return [];
  const inOrder = new Set(declaredOrder);
  return fieldNames.filter((n) => !inOrder.has(n));
}

export interface IrUnionDef {
  /** Frontend-assigned union id (`u0`, `u1`, ...). */
  id: string;
  /** ≥2 pairwise-distinct arm types in canonical (typeKey-sorted) order;
   * an arm's index here is its runtime tag. Never void/func/union; the
   * unit kinds (undefinedT/nullT) are payload-less arms. */
  arms: IrType[];
  /** Per-arm STRING-LITERAL DISCRIMINANTS, aligned one-for-one with
   * `arms`. `armLits[i]` maps a field name declared on arm i's record
   * shape to the SET of strings values of that arm can hold there --
   * what the source wrote as `operation: 'set'`, and what mapping the
   * property to the plain `string` slot erased. Present only when at
   * least two arms genuinely CONFLICT on a shared field (their sets are
   * DISJOINT -- nothing weaker can change which arm a value matches), so
   * the overwhelming majority of unions carry no entry at all.
   *
   * A SET rather than one string, because one string is not enough on
   * the type this whole mechanism exists for. Several of zapo's schema
   * keys share ONE IR shape (same index args, same data block), so the
   * arm holds `schema` values from every one of them; asking for a
   * single value left that arm pinning nothing and it went on stealing
   * its neighbour's values. The arm holds any of ITS OWN and none of the
   * others, which is exactly what a set says.
   *
   * A PREFERENCE, never a veto. It is read where a runtime value has
   * to be matched to an arm (dynCheck's arm chain) as a FIRST pass
   * that skips arms whose literals the value contradicts; a value
   * contradicting every arm still falls through to the ordinary
   * structural pass, so nothing that compiles today starts throwing.
   * That is also the answer to which selector wins when the
   * discriminant and the widest-first order disagree: within a pass
   * width decides, across the passes the discriminant does. */
  armLits?: Record<string, string[]>[];
}

export interface IrFunction {
  /** The LAST parameter is a declared REST slot (`m(a, ...args: unknown[])`): a call through the dyn side (a boxed receiver's member row, scr_dyn_invoke)
   * hands the function its arguments one by one, so the member row packs every argument from this parameter's position on into one array for it. A
   * statically typed call packs at the call site and never reads this. */
  restParam?: true;
  /** The exact Function.prototype.toString text of the function VALUE this
   * body backs (fn-srctext.ts; set by frontend/lowering/fn-srctext-attach.ts
   * only for closure targets of a program that uses `fn.text`). Absent for
   * every other function, so no backend reads it unless the table exists. */
  srcText?: string;
  /** Where the source text of a detached method value lives, when `loc` is the read that made it: the declaration. */
  textLoc?: SrcLoc;
  /** Set (instead of srcText) on an adapter closure body (`%fn.adapt.N.impl`,
   * lowerer funcCoerceAdapter), whose one capture (slot 0) is the function
   * value it wraps. Its text is that closure's, found at run time: the text
   * table row carries a NULL text and scr_fn_text answers through caps[0]. */
  srcForwardCap0?: true;
  /** Original TS name (mangling is a backend concern). Lifted lambdas get
   * synthetic '%'-prefixed names ('%' can't appear in a TS identifier). */
  name: string;
  /** The JS `Function.prototype.name` of the function VALUE this body
   * backs, when the lift site proved one — `name` above is a SYMBOL
   * (`%fn0`), and JS's naming rules are about the CREATION site, not the
   * symbol. `{ inline: (n) => n }` names its arrow `inline` by
   * NamedEvaluation, `{ method(n){} }` names it `method`, and a genuinely
   * anonymous value (`arr.map((x) => x)`) gets `""`.
   *
   * Absent on a function the frontend did not lift as a value: a plain
   * declared function's `name` IS its JS name, and the backends derive
   * that (irFunctionJsName). Read only by the emitted function-name table
   * the walker-built boxes resolve through (scr_runtime.h, ScrFnName) —
   * never by codegen, so a wrong answer here is a wrong PRINTED name and
   * nothing else. */
  jsName?: string;
  /** The inspect kind code of the function value this body backs (see
   * irFunctionValueCode). Stamped by the lowering from the creation node. */
  valueCode?: number;
  params: IrParam[];
  returnType: IrType;
  /** All locals including params, pre-collected and scope-flat: ids are
   * unique per function ("x.0", "x.1" for shadowing). The frontend resolves
   * lexical scoping; backends and future SSA both want exactly this. */
  locals: IrLocal[];
  /** Present on lifted functions that capture enclosing bindings: the boxed
   * variables received through the closure environment, in caps[] order.
   * Each is also listed in `locals` (with boxed: true); it is NOT a param. */
  captures?: IrParam[];
  /** A function only the unlikely side of a branch calls (a miss handler that
   * throws): emitted `cold` and out of line so the hit path stays tight. */
  cold?: true;
  /** Async: the body runs on a fiber; `returnType` is the INNER type T (a
   * `return v` fulfills with v) while call sites receive Promise<T>. */
  async?: true;
  /** Async module initializers only: a module-global Promise<T> slot where
   * the spawn wrapper caches its first evaluation promise. Every later
   * static/dynamic import receives that same promise, including while the
   * first evaluation is suspended. */
  asyncCacheGlobal?: string;
  /** Async cyclic module initializers only: the SCC's shared Promise<T>
   * slot. Eager recursive spawning writes member promises from the inside
   * out, so the member that actually initiated evaluation writes last and
   * becomes the runtime cycle root. Dynamic imports wait on this shared
   * completion verdict instead of a build-time-selected member. */
  asyncCycleCacheGlobal?: string;
  /** Generator (`function*`): the body runs on a fiber created SUSPENDED
   * (nothing runs until the first `.next()`); `returnType` is the
   * generator's TReturn (VOID when it carries no value — `return;`
   * completes with the undefined arm) while call sites receive the
   * generator type `{ yieldT, retT: returnType, nextT }` from an emitted
   * spawn wrapper that only allocates. `yieldT` is what `yield e` sends
   * out, `nextT` what `.next(v)` sends in (the yield expression's result
   * type). Set TOGETHER with `async` for an `async function*`, and only
   * then: the pair IS the async-generator discriminator the backends route
   * on (`fn.generator !== undefined && fn.async === true`). For a plain
   * `function*` `async` stays absent, and for a plain `async function`
   * `generator` does. */
  generator?: {
    yieldT: IrType;
    nextT: IrType;
    /** ASYNC generators only (required there, absent otherwise): the shape
     * id of the interned IteratorResult record. The spawn wrapper has to
     * name the emitted SETTLE thunk at construction time, and that thunk
     * is typed by this record — the backend cannot re-derive it, because
     * the record's value union is interned by the frontend. */
    resultShapeId?: string;
  };
  body: IrStmt[];
  loc: SrcLoc;
}

export interface IrParam {
  localId: string;
  name: string;
  type: IrType;
}

export interface IrGlobal {
  /** "%g.<qualifier>.<name>" — distinct namespace from local ids. */
  id: string;
  name: string;
  type: IrType;
  mutable: boolean;
  /** A compiler-owned slot that reads as mutable and yet is assigned once, at the start of %main, and never again: the value lives until exit. */
  assignedOnce?: boolean;
  /** A module-scope binding read from a function body created ABOVE its
   * declarator: the slot is a raw NULL until the init body reaches the
   * declaration, and a read there is a null dereference, not a value.
   * The global face of IrLocal.tdz and the same sentinel — every read
   * tests the slot and an empty one throws JS's catchable ReferenceError
   * ("Cannot access 'name' before initialization"), which is exactly what
   * Node does for a `let`/`const` in its temporal dead zone. Restricted
   * to pointer-backed slot types (the NULL IS the sentinel); scalars have
   * no spare state and never carry the flag. A `var` prefers the
   * checked-dynamic widening (Node answers `undefined`, not a throw) and
   * only falls back to this when the slot cannot hold a dyn. */
  tdz?: true;
  /** A CommonJS export a require cycle can call before its statement ran: the call reads the slot, still NULL, before it evaluates the
   * arguments and then throws Node's TypeError (lower-cycleflags.ts), so the read's retain tests it. */
  unattached?: true;
  /** A module-scope `const`: written only by its own declaration, so no call, getter or re-entered function can replace the value and a
   * read that only looks at it may borrow it from the slot. */
  fixed?: true;
}

export interface IrLocal {
  id: string;
  name: string;
  type: IrType;
  mutable: boolean;
  /** Captured by a nested function: the variable lives in a refcounted box
   * (a shared binding — mutations are visible through every capture). All
   * access, including in the declaring function, goes through the box. */
  boxed?: true;
  /** A forward-captured const (a function declared BEFORE the const it
   * captures): the box is allocated TDZ-empty at scope entry (a `varDecl`
   * with `init: null`) so earlier closures can capture it, and the source
   * declaration initializes it via `assign`. Every read tests the box —
   * empty throws JS's catchable ReferenceError ("Cannot access 'name'
   * before initialization"), exactly Node's temporal dead zone. Always
   * paired with `boxed`; restricted to pointer-backed types (the NULL slot
   * IS the TDZ sentinel). Capture entries inherit the flag. */
  tdz?: true;
}

/* ── statements ────────────────────────────────────────────────────────── */

export type IrStmt =
  /** First initialization of a local at its source position. `init: null`
   * means "declared, uninitialized" (`let x: number;`) — the local must be
   * `mutable`. SOUNDNESS: tsc strict-mode definite-assignment analysis
   * (TS2454 "used before being assigned") rejects any READ before an
   * assignment on every path, so backends never need a runtime
   * initialized-check; refcounted locals simply stay NULL until the first
   * `assign`. */
  | { kind: "varDecl"; localId: string; init: IrExpr | null; spillAfter?: string[]; loc: SrcLoc }
  /** `spillAfter` (set only by ir/f64-raw.ts, on the last statement of a run of heavy independent accumulations): the emitters store these f64 locals into
   * one scratch array and read them back through a compiler barrier, which hands the vectoriser the consecutive stores it seeds from. No value changes. */
  | { kind: "assign"; localId: string; value: IrExpr; spillAfter?: string[]; loc: SrcLoc }
  | { kind: "exprStmt"; expr: IrExpr; loc: SrcLoc }
  | { kind: "if"; cond: IrExpr; then: IrStmt[]; else_: IrStmt[] | null; loc: SrcLoc }
  /** `labels` (here and on doWhile/for/forOf/switch/block): the JS label
   * names of the enclosing `lbl:` statements, outermost first — the targets
   * a labeled `break lbl`/`continue lbl` names. A statement without labels
   * omits the field. The frontend attaches labels only to constructs a
   * labeled jump can bind to (loops, switch, and the block wrapper it puts
   * around every other labeled statement form); label RESOLUTION is done by
   * matching a jump's `label` against the innermost enclosing statement
   * whose `labels` contains it (names are unique per nesting chain — tsc
   * rejects duplicate labels). */
  | { kind: "while"; cond: IrExpr; body: IrStmt[]; labels?: string[]; loc: SrcLoc }
  /** `do { body } while (cond)`: body executes at least once; the condition
   * (bool-typed, truthiness pre-wrapped like while) evaluates after each
   * pass. `continue` jumps to the CONDITION, not the top of the body. */
  | { kind: "doWhile"; body: IrStmt[]; cond: IrExpr; labels?: string[]; loc: SrcLoc }
  /** JS-exact switch. The discriminant evaluates exactly once; case `test`
   * expressions evaluate lazily IN SOURCE ORDER (a test after the matching
   * one never evaluates), compared against the discriminant with strict
   * equality (f64/bool: `===`; string: content equality). `test: null` is
   * the default clause — it may appear in any position: it is entered only
   * after every test misses, but execution FALLS THROUGH case bodies in
   * source order (default's included) until a `break` or the end. The whole
   * case-body sequence is ONE lexical scope (a `let` in one case is visible
   * in later cases). `break` inside binds to the switch; `continue` binds to
   * the enclosing loop. Discriminant and tests share one IR kind:
   * f64, string, or bool. */
  | {
      kind: "switch";
      disc: IrExpr;
      cases: { test: IrExpr | null; body: IrStmt[] }[];
      labels?: string[];
      loc: SrcLoc;
    }
  | {
      kind: "for";
      init: IrStmt | null; // varDecl or assign
      cond: IrExpr | null;
      update: IrStmt | null; // assign or exprStmt
      body: IrStmt[];
      labels?: string[];
      loc: SrcLoc;
    }
  /** Element write `a[i] = v` — statement-only, like `assign`. Valid indices
   * are [0, length]; i == length appends (JS would create a hole past that —
   * scriptc traps instead, see SEMANTICS.md). Ownership of a refcounted
   * value MOVES into the array; the replaced element is released. */
  /** holeGrow (number elements, STEP 2a): a write past the end of a flagged array fills the gap with holes. */
  | { kind: "arraySet"; arr: IrExpr; index: IrExpr; value: IrExpr; holeGrow?: true; /** Set in a program that freezes arrays of this type: the store goes through the guarded entry point (frozen -> throw in strict code, ignore in sloppy). */ frozenGuard?: "strict" | "sloppy"; loc: SrcLoc }
  /** The TOMBSTONE write `a[i] = null as unknown as T` — arraySet with the
   * element type's ABSENT value, the one arrayNewLen fills with (the
   * interned undefined arm for unions carrying one, NULL for every other
   * refcounted element kind). The GC-drop idiom: read the item out, then
   * clear the slot so the array stops retaining it.
   *
   * It is a statement of its own rather than an arraySet with a unit value
   * because there is no unit VALUE of type T to write — the coercion that
   * would build one is exactly Lowerer.strandedUnitTrap, the catchable
   * throw. Nothing about the slot's TYPE changes here: a hole is already
   * representable in a refcounted element slot (arrayNewLen makes n of
   * them, `a.length = n` grows more) and the read is what refuses it —
   * scr_arr_get_ref traps on an absent slot, so the trap moves from the
   * write, where JS is happy, to the read, where JS reads undefined and
   * scriptc's dense arrays have nothing to answer. The frontend only
   * builds this for a REFCOUNTED, non-union, non-dyn element type; every
   * other shape still meets the stranded-unit trap. */
  | { kind: "arrayClear"; arr: IrExpr; index: IrExpr; loc: SrcLoc; frozenGuard?: "strict" | "sloppy" }
  /** Typed-array element write `b[i] = v` — arraySet's sibling for bytes
   * receivers: statement-only, receiver and index like bytesIntrinsic
   * `get` (any invalid index TRAPS — JS would ignore the write, a
   * documented divergence), value an f64 coerced per the element kind
   * (ToUint8/ToUint32 modular truncation, double→float rounding). Unlike
   * arraySet there is NO append at i == len: typed arrays are
   * fixed-length. */
  | { kind: "bytesSet"; arr: IrExpr; index: IrExpr; value: IrExpr; raw?: true; loc: SrcLoc }
  /** `for (const x of arr)`: iterates by ascending index, re-reading the
   * length each iteration (JS-exact for arrays). `localId` is a fresh const
   * binding per iteration holding the element (for refcounted elements: an
   * owned +1 reference, released when the iteration's scope exits). */
  | { kind: "forOf"; localId: string; iterable: IrExpr; body: IrStmt[]; labels?: string[]; loc: SrcLoc }
  | { kind: "return"; value: IrExpr | null; loc: SrcLoc }
  /** Field write `obj.f = v` — statement-only, like `assign`/`arraySet`.
   * Evaluation order: obj, then value. The old value is released; ownership
   * of a refcounted new value MOVES into the object. */
  | { kind: "fieldSet"; obj: IrExpr; className: string; field: string; value: IrExpr; unset?: true; /** A declared `name` / `message` field of an Error subclass: how many declared fields precede it, where Node lists it. */ declaredAt?: number; loc: SrcLoc }
  /** A creation-order NOTE with no value: a JS class's declared field that Node defines as undefined at
   * construction (no initializer). The record lists the key where Node creates it. */
  | { kind: "ordNote"; obj: IrExpr; className: string; field: string; loc: SrcLoc }
  /** Record field write `r.f = v` — mirrors `fieldSet` exactly (evaluation
   * order obj then value; old value released; refcounted new value moved
   * in), with a shape id in place of a class name. `unset: true` is
   * `delete r.f` of an optional member: the slot takes the undefined arm AND
   * the field's own-key bit CLEARS (a plain write sets it - [[Set]] creates
   * an own property, `r.f = undefined` included). */
  | { kind: "recordSet"; obj: IrExpr; shapeId: string; field: string; value: IrExpr; unset?: true; own?: true; loc: SrcLoc }
  /** Dynamic-keyed record write `r[k] = v` — index-signature shapes only.
   * `value` has the index signature's value type (dyn included). Declared
   * keys write THROUGH to the struct slot: a dyn value validates against
   * the field's type first (the dynCheck walker — a mismatched write
   * throws the catchable TypeError instead of corrupting the slot; JS
   * would store anything, a documented divergence), non-dyn values store
   * directly (their type equals the field's by the index-signature
   * consistency rule). Undeclared keys insert/replace in the overflow map
   * (insertion order preserved, exactly Map). Evaluation order: obj, key,
   * value. Ownership of a refcounted value MOVES in; replaced values are
   * released. MAY THROW when the shape has dyn-valued declared fields to
   * validate (the emitted helper is in the may-throw seed set then).
   * `overflowOnly` (a LITERAL key naming no declared field): a pure
   * overflow insert — no declared collision exists, so no validation, no
   * throw, and declared fields need not take the index-value type. */
  | { kind: "recordKeySet"; obj: IrExpr; shapeId: string; key: IrExpr; value: IrExpr; overflowOnly?: true; loc: SrcLoc;
      /** A signature-free shape written through a `Record<string, unknown>` assertion: the value is dyn, each declared field
       * validates it against its own type, and a key naming no field throws. */
      dynFields?: true }
  /** Statement-position `delete obj[k]` on a PURE index-signature shape
   * (no declared fields — the frontend fences hybrids: a struct slot
   * cannot be removed): drop the overflow entry, releasing its key and
   * value — exactly a Map delete, insertion order of survivors kept.
   * Deleting an absent key is a no-op, like JS. Evaluation order: obj,
   * key; both borrowed. Never throws. */
  | { kind: "recordKeyDelete"; obj: IrExpr; shapeId: string; key: IrExpr; loc: SrcLoc }
  /** Unlabeled: `break` binds to the innermost enclosing loop OR switch
   * (labeled BLOCK targets are skipped); `continue` to the innermost
   * enclosing loop, skipping any switches in between (validated). With
   * `label`: the jump binds to the innermost enclosing statement whose
   * `labels` contains it — any labeled loop/switch/block for `break`, a
   * labeled loop for `continue` (`continue` re-enters at the loop's own
   * continue point: the condition for while/doWhile, the update for
   * for/forOf). The frontend guarantees the label resolves (tsc validates
   * label targets); the validator re-checks. */
  | { kind: "break"; label?: string; loc: SrcLoc }
  | { kind: "continue"; label?: string; loc: SrcLoc }
  /** A bare lexical block `{ ... }` — its own scope. `labels` makes it a
   * labeled-break target (`lbl: { ... break lbl; ... }` and the wrapper
   * the frontend puts around labeled non-loop statements). */
  | { kind: "block"; body: IrStmt[]; labels?: string[]; loc: SrcLoc }
  /** `throw v`. Any non-void value type can be thrown; ownership of a
   * refcounted value MOVES into the runtime's exception cell. Terminates
   * the path like `return`: control unwinds to the innermost enclosing
   * tryCatch handler, or out of the function (backends release the frames
   * and scopes the unwind exits — exactly the release-on-jump discipline). */
  | { kind: "throw"; value: IrExpr; loc: SrcLoc }
  /** A coded runtime throw the lowering emits for a state the program can
   * only reach if the compiler is wrong, or that Node throws too: the SC9002
   * fallthrough guard (appendImplicitUndefinedReturn: tsc proved every path
   * returns), the SC1031 destructuring of null/undefined (Node's own
   * TypeError), the representability strand traps. It is NEVER the
   * deferral of a construct the lowering could not compile: that is a build
   * error. Executing it throws a catchable Error whose message names the
   * state and whose `code` carries the SC code; unwinds exactly like
   * `throw`.
   *
   * `errKind` picks the runtime error CLASS. It defaults to `Error`.
   * `"type"` exists for the
   * representability strand traps (SC9004), which were `throw new
   * TypeError(...)` built out of `error.new` before they were coded: they
   * keep TypeError so no program that catches one sees a different class,
   * and they gain the code that makes them visible to
   * scripts/tu-census.mjs and to SCRIPTC_TRAP_TRACE (whose only hook,
   * scr_trap_trace_note, is called from scr_throw_error_msg_code and
   * nowhere else). */
  | { kind: "runtimeFence"; code: string; message: string; errKind?: "type"; loc: SrcLoc }
  /** Rethrow of a catch binding (`throw e` where e is the binding):
   * re-raises the SAVED exception exactly — kind and payload preserved,
   * payload retained (the binding stays live until its scope exits).
   * Terminates the path like `throw`. */
  | { kind: "rethrow"; localId: string; loc: SrcLoc }
  /** `try { } catch (e)? { } finally { }`. At least one of
   * catchBody/finallyBody is present. `catchBody` runs iff the try body
   * raised; entering it TAKES the exception (the pending flag clears).
   * With `catchLocalId` null (bindingless `catch { }`) the payload is
   * discarded; with a binding, the payload MOVES into a fresh caught
   * snapshot box bound to that local (declared in `locals` with the
   * `caught` type), scoped to the catch body. `finallyBody` runs on normal
   * completion AND on the exception path (after catch, or with the
   * exception still pending when there is no catch — it keeps propagating
   * after the finally completes; a throw inside the finally replaces it).
   * A `return` inside tryBody/catchBody additionally runs the finally on
   * its way out (the backend's PENDING-RETURN path: the value is computed
   * and snapshotted FIRST, every crossed finally runs inner-to-outer, then
   * the function returns — finally mutations of returned locals are
   * invisible, Node-exact; a throw inside such a finally replaces the
   * pending return, releasing the snapshot). The frontend still rejects
   * break/continue crossing a try-with-finally and ANY jump out of a
   * finally body, so normal, exception, and pending-return are the only
   * completions a finally sees; plain try/catch has no such restriction
   * (jumps out release the try scopes like any other jump). Each body is
   * its own lexical scope. */
  | {
      kind: "tryCatch";
      tryBody: IrStmt[];
      catchBody: IrStmt[] | null;
      catchLocalId: string | null;
      finallyBody: IrStmt[] | null;
      loc: SrcLoc;
    };

/* ── expressions ───────────────────────────────────────────────────────── */

/** The complete array method/property surface (mirrors ambient/scriptc.d.ts).
 * `map`/`filter`/`forEach` are NOT here: the frontend desugars them to
 * synthetic loop functions over existing nodes (frontend/lowering/lower-containers.ts). */
/** `slice` is JS-exact shallow copy (ToIntegerOrInfinity indices, negatives
 * from the end, clamping; omitted args omitted from `args` — backends fill
 * 0 / +Infinity, the strIntrinsic convention); ref elements retain into
 * the fresh array. */
export type IrArrIntrinsicMethod =
  | "length"
  /** `hasIndex(i)` -> bool: `i` is an integer in [0, length). The exact
   * question behind Node's `a[i] !== undefined` for a dense array (a
   * negative, fractional, NaN or past-the-end index reads undefined). */
  | "hasIndex"
  /** `hasSlot(i)` -> bool: hasIndex for a LOOP COUNTER the caller owns (a non-negative integer): the slot
   * exists now and is not a hole. No integrality test, so it is the cheap per-iteration check. */
  | "hasSlot"
  /** `hasHoles()` -> bool: some slot is a HOLE (the in-band marker; see scr_arr_slot_is_hole). */
  | "hasHoles"
  /** `compactHoles()` -> f64: move every HOLE to the end (the present elements keep their order) and
   * answer how many are present. sort()'s first step: holes sort after everything. */
  | "compactHoles"
  /** `pushAll(src)` -> length: append src's slots in order, HOLES KEPT (concat's copy; pushSpread yields undefined for them). */
  | "pushAll"
  /** `delete a[i]` -> void: the slot at an in-range integer index becomes a HOLE (a miss is a no-op). */
  | "clearIndex"
  /** `a.length = n` — JS's two-in-one: shrinking DROPS the tail
   * (refcounted elements release), growing appends ABSENT slots, n equal
   * to the current length is a no-op. Which one happens is a RUNTIME
   * fact, so both arms emit; the absent value is arrayNewLen's (the
   * interned undefined arm for unions carrying one, NULL otherwise), and
   * scalar elements have none, so the frontend fences those. Yields
   * nothing. */
  | "setLength"
  /** `fill(value[, start[, end]])`: writes the value over the slice
   * family's clamped range IN PLACE, then answers the receiver (+1) for
   * chaining, exactly like JS. Each write releases the slot it replaces,
   * so filling an array of ABSENT slots (the new Array(n) shape) is as
   * safe as filling one already holding values. */
  | "fill"
  | "push"
  | "pushSpread"
  | "pop"
  /** `unshift(...items)`: push's mirror at the FRONT — the arguments land
   * at index 0 in declaration order and the new length comes back.
   * Ownership of refcounted arguments moves into the array, exactly like
   * push; the zero-argument call is Node's no-op. */
  | "unshift"
  /** `reverse()`: in place, answering the RECEIVER (+1) — the JS identity
   * that makes `a.reverse() === a`. Slots only swap positions, so no
   * element's refcount moves. */
  | "reverse"
  /** `copyWithin(target, start, end)`: the [start, end) run copied over
   * the slots at target IN PLACE (the length never changes), receiver
   * (+1) back. Arguments are always three here — the frontend completes
   * an omitted `end` with +Infinity, the slice convention. */
  | "copyWithin"
  | "indexOf"
  | "includes"
  | "join"
  | "slice"
  | "shift"
  | "splice"
  /** ES2023 copying methods. `toSpliced` receives [start, deleteCount,
   * itemsArray], with omitted arguments completed by the frontend;
   * `with` receives [index, value] and throws Node's catchable RangeError
   * when the relative index is out of range. */
  | "toReversed"
  | "toSpliced"
  | "with";

/** Array intrinsics whose runtime implementation can raise a catchable
 * exception (rather than the static tier's deliberate index traps). */
export const MAY_THROW_ARR_METHODS: ReadonlySet<IrArrIntrinsicMethod> = new Set([
  "with",
  // `a.length = n` runs ArraySetLength's validity gate before it stores:
  // a negative, fractional, NaN or >= 2^32 length is a catchable
  // RangeError, thrown with the array untouched.
  "setLength",
]);

/** The Map method/property surface (mirrors ambient/scriptc.d.ts) plus the
 * iteration primitives behind the forEach desugar. `forEach` itself is NOT
 * here — like array map/filter/forEach it desugars in the frontend to a
 * synthetic loop function whose body walks the dense entries array with
 * `iterCount`/`iterLive`/`iterKey`/`iterValue` (indices stay stable under
 * callback mutation because the runtime never compacts between
 * `iterEnter`/`iterExit` — live-iteration semantics, Node-exact). The iter*
 * members are compiler-internal: no ambient declaration reaches them. */
export type IrMapIntrinsicMethod =
  | "get"
  | "set"
  | "has"
  | "delete"
  | "size"
  | "clear"
  | "iterCount"
  | "iterFirst"
  | "iterLive"
  | "iterKey"
  | "iterValue"
  | "iterEnter"
  | "iterExit";

/** The Set method/property surface — Map's minus get/set/iterValue (there
 * is no value slot; `add` fills set's role) plus `add`. `forEach` desugars
 * in the frontend exactly like Map's, over the same iteration primitives —
 * iterKey doubles as the element read (JS's Set forEach passes the element
 * as both `value` and `key`). */
export type IrSetIntrinsicMethod =
  | "add"
  | "has"
  | "delete"
  | "size"
  | "clear"
  | "iterCount"
  | "iterFirst"
  | "iterLive"
  | "iterKey"
  | "iterEnter"
  | "iterExit"
  /** `[...set]` and friends: drain the live entries into a FRESH elem[]
   * in insertion order (tombstones skipped — the same walk the forEach
   * desugar does, folded into one runtime call; no user code runs during
   * the drain, so live-iteration rules are moot). Receiver borrowed;
   * the array is owned (+1), string elements retained into it. */
  | "toArray";

/** The complete string method/property surface (mirrors ambient/scriptc.d.ts).
 * toLowerCase/toUpperCase are the one lre-backed pair (ECMA Default Case
 * Conversion via libunicode's tables — scr_regex.c): their presence sets
 * the regex LINK flag like a regex literal does (moduleUsesRegex).
 * `split` is the STRING-separator form (regex separators are
 * regexIntrinsic), no limit: args[0] the separator, result a fresh +1
 * string[] — the empty separator splits per UTF-16 code unit (astral
 * halves become U+FFFD, divergence 2). `padStart`/`padEnd` take (target
 * length, fill) — the frontend completes an omitted fill to " ", Node's
 * default. `trimStart`/`trimEnd` are trim's one-sided halves. */
export type IrStrIntrinsicMethod =
  | "length"
  | "charCodeAt"
  | "charAt"
  | "indexOf"
  | "includes"
  | "startsWith"
  | "endsWith"
  | "slice"
  | "substring"
  | "substr"
  | "repeat"
  | "trim"
  | "trimStart"
  | "trimEnd"
  | "split"
  | "padStart"
  | "padEnd"
  | "toLowerCase"
  | "toUpperCase"
  // normalize(form): form is the args[0] STRING (NFC/NFD/NFKC/NFKD; the
  // frontend completes an omitted form to "NFC"). scr_regex.c, lre-linked.
  | "normalize"
  // toLocaleLowerCase(tag) / toLocaleUpperCase(tag): args[0] is the language tag STRING (an invalid tag throws Node's catchable
  // RangeError, scr_str_to_locale_case's exception cell). The no-tag form is toLowerCase/toUpperCase. scr_regex.c, lre-linked.
  | "toLocaleLowerCase"
  | "toLocaleUpperCase"
  // localeCompare(that, locales, options) with a compile-time-known collator: args = [that, mode], mode = strength (1..3) | caseLevel << 2 |
  // caseFirst << 3 (0 off, 1 upper, 2 lower) | numeric << 5 | ignorePunctuation << 6 (scr_str_locale_compare_mode, scr_collate.c).
  | "localeCompareMode"
  // isWellFormed()/toWellFormed() — no-ops over the runtime's well-formed
  // storage (lone surrogates became U+FFFD at their producers): constant
  // true and the identity, per spec on well-formed input.
  | "isWellFormed"
  | "toWellFormed"
  // localeCompare(that): the CLDR root collation, -1/0/1 (scr_collate.c over scr_regex.c's normalizer; one string argument).
  | "localeCompare"
  // The string iterator's step: the full code-POINT character at a UTF-16
  // index (astral chars come back whole where charAt truncates) — for-of
  // over strings desugars onto it, advancing by the result's length.
  | "cpAt";

/** The typed-array/Buffer method surface (bytesIntrinsic). Receiver/arg
 * conventions (validated): `length`/`byteLength` are property reads → f64;
 * `get` takes one f64 index → f64 (trap on any invalid index, like
 * arrayGet — the write side is the bytesSet STATEMENT); `slice` takes
 * 0–2 f64 relative indices (omitted args are OMITTED from `args`, like
 * strIntrinsic — backends fill start 0 / end +Infinity) → a fresh
 * same-elem bytes COPY; `subarray` takes the same 0–2 f64 relative
 * indices → a same-elem VIEW aliasing the receiver's storage (JS's
 * TypedArray.prototype.subarray; Buffer's slice(), subarray's deprecated
 * Node alias, lowers here too — only plain typed arrays' slice copies);
 * `setFrom` (`dst.set(src, offset?)`) takes a
 * same-elem bytes src and an optional f64 offset (omitted = 0) → void,
 * THROWS Node's RangeError on overflow (may-throw seed); `toString` takes
 * one string encoding arg (the frontend completes an omitted one to
 * "utf8" and fences non-literal / unsupported encodings; u8 receivers
 * only) → owned +1 string, never throws; the numeric families (u8
 * receivers only) carry their KIND as args[0], always a strLit the
 * backend maps to the runtime's tag: `readNum` [kind, offset] /
 * `writeNum` [kind, value, offset] cover the fixed widths (kind "u8",
 * "i8", then "u16be"/"u16le"-style width+endian tokens through "f64le");
 * `readNumVar` [kind, offset, byteLength] / `writeNumVar` [kind, value,
 * offset, byteLength] are the variable-width read/writeUIntLE family
 * (kind "ube"/"ule"/"ibe"/"ile"). All four THROW Node's RangeErrors on
 * bad values/offsets/byteLengths (may-throw seeds); writes return
 * offset + width. Receivers and args are BORROWED; refcounted
 * results are owned (+1).
 *
 * The DataView surface rides the same node (DataView maps to bytes<u8> —
 * at runtime a borrowed VIEW aliasing its owner's storage, so no aliasing
 * divergence exists): `byteOffset` is a property read → f64 (0 for owners,
 * the view's offset for a DataView); `dataViewNew` (`new
 * DataView(x.buffer, byteOffset?, byteLength?)`) takes the BYTES value x
 * as the receiver (the frontend peels the syntactic `.buffer`) and 0–2
 * f64 args (omitted args OMITTED, like slice) → a fresh bytes<u8> view
 * retaining x's owner, THROWS Node's RangeErrors on bad indices; the
 * `dvGet*` getters take one f64 byte offset plus, on the multi-byte kinds,
 * an optional bool littleEndian (omitted = big-endian, the JS default) →
 * f64, THROWING Node's constant "Offset is outside the bounds of the
 * DataView" RangeError on any bad offset. `dvGetBigUint64Number`/
 * `dvGetBigInt64Number` are the COMPOSED `Number(view.getBigUint64(...))`
 * lowerings — the bare bigint-returning calls are fenced, the wrapped
 * form converts the 8-byte integer to double exactly as Number(bigint).
 * The `dvSet*` setters mirror the getters: [offset, value] plus the
 * optional bool littleEndian on the multi-byte kinds → void, the same
 * constant RangeError on any bad offset; values coerce JS-exactly
 * (integer kinds by modular truncation, Float32 by double→float
 * rounding). No BIG setters exist — bigint arguments never lower. */
export type IrBytesIntrinsicMethod =
  /** BigInt64Array / BigUint64Array methods (scr_bigint.c): fillBig(value,
   * start?, end?) writes the value's low 64 bits over the range and answers
   * the receiver; indexOfBig / includesBig(value, from?) search by bigint
   * value forwards; sortBig() sorts ascending in place and answers the
   * receiver. */
  | "fillBig"
  | "indexOfBig"
  | "includesBig"
  | "lastIndexOfBig"
  | "toArrayBig"
  | "sortBig"
  /** copyWithin(target[, start[, end]]): an OVERLAPPING in-place move
   * (memmove, not memcpy -- source and destination are one buffer),
   * slice-clamped relative indices, never throws, receiver returned. */
  | "copyWithin"
  | "length"
  | "byteLength"
  /** `f64Ok` [minLen numLit]: the guard of a function versioned by ir/f64-raw.ts. True when the receiver is a Float64Array of at least minLen
   * elements (elem == F64 && len >= minLen); never throws, no side effect. */
  | "f64Ok"
  | "get"
  | "slice"
  | "subarray"
  /** Fresh Uint8Array copying methods. `with` takes [index, value] and
   * throws a catchable RangeError for an invalid relative index. */
  | "toReversed"
  | "with"
  /** Uint8Array.prototype.join(separator), with the omitted separator
   * completed to "," by the frontend. */
  | "join"
  /** Drain numeric typed-array elements into a fresh number[]. Used by
   * array spread and typed-array destructuring rest. */
  | "toArray"
  | "setFrom"
  | "toString"
  | "readNum"
  | "writeNum"
  | "readNumVar"
  | "writeNumVar"
  /** The comparison/search/mutation surface (u8 receivers only; see the
   * runtime contract): `equals` [bytes] → bool (never throws);
   * `compareBuf` [bytes, 0-4 f64 index args — omitted args OMITTED,
   * Node skips their validation] → f64, THROWS; `indexOf`/`lastIndexOf`
   * [bytes needle, f64 align (2 = utf16le's even-offset stride), f64
   * byteOffset?] → f64 and `includes` → bool, never throw (byteOffset
   * coerces; omitted = Node's search-everything default); the *Num
   * flavors take [f64 value, f64 byteOffset?] (the value wraps & 0xFF);
   * `fill` [bytes pattern, 0-2 f64s] / `fillNum`
   * [f64, 0-2 f64s] / `fillStr` [string, strLit enc, 0-2 f64s] → the
   * RECEIVER (+1, chaining), THROW; `copy` [bytes target, 0-3 f64s] →
   * f64 copied count, THROWS; `swap16/32/64` [] → the receiver (+1,
   * in-place), THROW; `writeStr` [string, strLit enc, f64 offset, f64
   * length?] → f64 bytes written, THROWS; `writeStrDyn` [string, string
   * enc (run-time), f64 offset, f64 length?] → f64 bytes written, THROWS
   * (ERR_UNKNOWN_ENCODING for a name outside the alias set). */
  | "equals"
  | "compareBuf"
  | "indexOf"
  | "lastIndexOf"
  | "includes"
  | "indexOfNum"
  | "lastIndexOfNum"
  | "includesNum"
  | "fill"
  | "fillNum"
  | "fillStr"
  /** TypedArray.prototype.fill on NON-u8 receivers: [f64 value, 0-2 f64
   * relative indices] → the RECEIVER (+1, chaining); the value coerces
   * per element kind (the scr_bytes_set discipline), indices clamp like
   * slice, never throws. u8 receivers keep the Buffer fill family above
   * (same observable number-fill result; Buffer's throwing offset
   * validation). */
  | "fillElem"
  | "copy"
  | "swap16"
  | "swap32"
  | "swap64"
  | "writeStr"
  | "writeStrDyn"
  | "byteOffset"
  | "arrayBuffer" /* x.buffer as a value: the ArrayBuffer window over the owner's storage */
  | "dataViewNew"
  | "dvGetUint8"
  | "dvGetInt8"
  | "dvGetUint16"
  | "dvGetInt16"
  | "dvGetUint32"
  | "dvGetInt32"
  | "dvGetFloat32"
  | "dvGetFloat64"
  | "dvGetBigUint64Number"
  | "dvGetBigInt64Number"
  | "dvSetUint8"
  | "dvSetInt8"
  | "dvSetUint16"
  | "dvSetInt16"
  | "dvSetUint32"
  | "dvSetInt32"
  | "dvSetFloat32"
  | "dvSetFloat64"
  | "dvSetBigUint64"
  | "dvSetBigInt64";

/** The dvSet* methods whose VALUE is a bigint rather than a double. They
 * are the one bytesIntrinsic pair with a non-scalar argument, and the one
 * pair with no ScrDataViewGet kind tag: setBigUint64 and setBigInt64
 * store the same eight bytes (the modulus is shared), so both backends
 * route them to a single runtime entry that takes no tag.
 *
 * Declared here because the fact is otherwise written in four places —
 * the two backends' kind maps, the validator's argument signature, and
 * the frontend's setter table — and a fifth place forgetting it is a
 * silent miscompile, not a compile error: an absent kind-map entry
 * stringifies as `undefined` straight into the emitted C. The
 * table-accounting suite reads THIS set and requires every other dvSet*
 * to carry a tag in both backends. */
export const DV_BIG_SET_METHODS: ReadonlySet<IrBytesIntrinsicMethod> = new Set([
  "dvSetBigUint64",
  "dvSetBigInt64",
]);

/** Every bytesIntrinsic method, as a VALUE — the union above is a type,
 * and a type cannot be iterated. A `Record<IrBytesIntrinsicMethod, true>`
 * is TOTAL by construction: adding a member to the union without adding
 * it here fails to typecheck, which is what makes the derived list (and
 * everything the table-accounting suite concludes from it) trustworthy
 * rather than a second hand-maintained copy. */
const BYTES_INTRINSIC_METHOD_SET: Record<IrBytesIntrinsicMethod, true> = {
  copyWithin: true,
  length: true, arrayBuffer: true, byteLength: true, f64Ok: true, get: true, slice: true,
  fillBig: true, indexOfBig: true, includesBig: true, lastIndexOfBig: true, toArrayBig: true, sortBig: true,
  subarray: true, toReversed: true, with: true, join: true,
  toArray: true, setFrom: true, toString: true, readNum: true,
  writeNum: true, readNumVar: true, writeNumVar: true, equals: true,
  compareBuf: true, indexOf: true, lastIndexOf: true, includes: true,
  indexOfNum: true, lastIndexOfNum: true, includesNum: true, fill: true,
  fillNum: true, fillStr: true, fillElem: true, copy: true,
  swap16: true, swap32: true, swap64: true, writeStr: true, writeStrDyn: true,
  byteOffset: true, dataViewNew: true, dvGetUint8: true, dvGetInt8: true,
  dvGetUint16: true, dvGetInt16: true, dvGetUint32: true, dvGetInt32: true,
  dvGetFloat32: true, dvGetFloat64: true, dvGetBigUint64Number: true, dvGetBigInt64Number: true,
  dvSetUint8: true, dvSetInt8: true, dvSetUint16: true, dvSetInt16: true,
  dvSetUint32: true, dvSetInt32: true, dvSetFloat32: true, dvSetFloat64: true,
  dvSetBigUint64: true, dvSetBigInt64: true,
};

export const BYTES_INTRINSIC_METHODS: readonly IrBytesIntrinsicMethod[] =
  Object.keys(BYTES_INTRINSIC_METHOD_SET) as IrBytesIntrinsicMethod[];

/** The bytesIntrinsic methods that can raise a catchable error — backends'
 * may-throw analyses seed on these exactly like MAY_THROW_LIB_FNS. */
export const MAY_THROW_BYTES_METHODS: ReadonlySet<IrBytesIntrinsicMethod> = new Set([
  "with",
  "setFrom",
  "readNum",
  "writeNum",
  "readNumVar",
  "writeNumVar",
  "compareBuf",
  "fill",
  "fillNum",
  "fillStr",
  "copy",
  "swap16",
  "swap32",
  "swap64",
  "writeStr",
  "writeStrDyn",
  "dataViewNew",
  "dvGetUint8",
  "dvGetInt8",
  "dvGetUint16",
  "dvGetInt16",
  "dvGetUint32",
  "dvGetInt32",
  "dvGetFloat32",
  "dvGetFloat64",
  "dvGetBigUint64Number",
  "dvGetBigInt64Number",
  "dvSetUint8",
  "dvSetInt8",
  "dvSetUint16",
  "dvSetInt16",
  "dvSetUint32",
  "dvSetInt32",
  "dvSetFloat32",
  "dvSetFloat64",
  "dvSetBigUint64",
  "dvSetBigInt64",
]);

/** The regex operation surface. Receiver/arg conventions (validated):
 * `test` takes a regex receiver and one string arg (bool result); `source`
 * and `flags` are property reads on a regex receiver (owned string result);
 * `replace`/`replaceAll`/`split` take a STRING receiver with args[0] the
 * regex and (for the replaces) args[1] the replacement template — string
 * replacements only, function replacements are checker-rejected (the
 * ambient overloads accept only strings). `replaceAll` THROWS Node's
 * TypeError when the regex lacks /g and `split` THROWS on a pattern with
 * capture groups (JS would splice the captured values into the result) —
 * both catchable: backends' may-throw analyses must seed on these two
 * methods like a `throw`. */
/** `match` takes a STRING receiver with args[0] the regex (non-g/y — the
 * frontend fences literal g/y flags; a g-flagged value reaching the
 * runtime aborts like test()) and produces the PROGRAM-DEPENDENT
 * `string[] | null` union: the matched slice [whole, ...captures] wrapped
 * into the array arm, or the interned null-arm instance for no match. A
 * NONPARTICIPATING capture holds "" where Node's slot is undefined
 * (SEMANTICS.md divergence). Never throws. */
export type IrRegexIntrinsicMethod =
  | "test"
  | "match"
  /** `re.exec(s)` — match's result shape (the honest `string[] | null`
   * slice), but STATEFUL on a /g or /y regex: it starts at lastIndex and
   * updates it. Records the match's start against the result array (`.index`).
   * Never throws. */
  | "exec"
  /** `re.lastIndex` read: the raw JS number last stored (0 initially). */
  | "lastIndex"
  /** `re.lastIndex = v` (args[0], a number); the call is a statement and
   * its result is void. */
  | "setLastIndex"
  /** The `.index` of a match result: the receiver is the string[] an exec/match/
   * matchAll built; the runtime recorded its UTF-16 start against the array. */
  | "execIndexOf"
  /** Did capture group `args[0]` of this match row NOT participate (the row holds "" there, SEMANTICS.md 51;
   * Node's slot is undefined)? False for an index outside the row and for an array no regex built. Never throws. */
  | "rowAbsent"
  /** A match row as Node's exec-shaped result (a dyn array: undefined for the absent string, plus index, input, groups
   * from the runtime's row table). Only the printer asks, for a string[] it found to be a row; +1. */
  | "rowDyn"
  /** `m.input` of a match row: the subject the regex ran over, +1. */
  | "inputOf"
  /** `s.matchAll(re)` — every match as its honest string[] slice (match's
   * rule), drained EAGERLY into a fresh string[][]: the lazy iterator is
   * unobservable across the lowered surface (strings are immutable; the
   * spec clones the regex at the call, so lastIndex games can't reach the
   * drain either). Non-global regexes THROW Node's exact TypeError
   * (catchable — replaceAll's stance). */
  | "matchAll"
  /** matchAll's companion-index form (the for-of-over-matchAll desugar):
   * args[1] is a number[] the drain ALSO fills with each match's UTF-16
   * start index — the row's `.index`, always present (every drained row
   * matched). Same result and throw contract as matchAll. */
  | "matchAllInto"
  /** The function-replacer desugar's drain: matchAllInto's shape, but with
   * RegExp.prototype[Symbol.replace]'s lastIndex rules on the ORIGINAL
   * regex (g: reset to 0 and leave 0, every match; non-g /y: one exec at
   * lastIndex, storing the end; plain: one exec from 0, no state). Never
   * throws. */
  | "replaceRowsInto"
  /** `s.search(re)` — the first match's UTF-16 index, or -1. Symbol.search
   * neither reads nor writes lastIndex (a fresh exec from position 0), so
   * no g/y fence applies: /g is irrelevant and /y anchors at 0 — exactly
   * Node. Never throws. */
  | "search"
  | "source"
  | "flags"
  | "replace"
  | "replaceAll"
  | "split";

/** The complete standard-library surface (mirrors ambient/scriptc.d.ts: the
 * `process` and `JSON` globals and `declare module "node:fs"`). A closed
 * union — every member has a signature in the validator's LIB_FN_SIGS and a
 * scr_* implementation in the runtime (scr_lib.c / scr_json.c). fs.*
 * failures and json.parse syntax errors THROW (catchable, via the runtime
 * exception cell); process.* members never throw. JSON.stringify is NOT a
 * libCall — it lowers to the type-directed `jsonStringify` node below.
 * island.eval (the internal __island_eval testing hook) exists only in
 * --dynamic builds — the frontend rejects it otherwise, so backends may
 * assume the island runtime is linked when they see it; island exceptions
 * bridge into the exception cell as catchable strings (may-throw). */
export type IrLibFn =
  | "island.eval"
  /** Load an embedded npm package's runtime entry in the island (cached by
   * the engine's module registry) and take one export: args are the entry
   * KEY (an embedded module's key, from IrModule.embedded) and the export
   * name — "default" for default imports, "*" for the namespace object.
   * --dynamic only, like island.eval; result is an owned jsval. May throw
   * (a package's top-level code can), bridged catchably. */
  | "island.import"
  /** Dynamic `import(spec)`: load a module through the island's module
   * system — an embedded module's key or a builtin shim's "node:x" key —
   * and answer an ENGINE promise of its namespace object (always a
   * promise, never a throw: load and evaluation failures REJECT it,
   * Node's shape). The frontend wraps the result in jsBridgePromise, so
   * awaiting parks the fiber and a rejection crosses catchably. --dynamic
   * only; result is an owned jsval holding the engine promise. */
  | "island.importDyn"
  /** A checked cast the boundary can never satisfy, DEFERRED to runtime:
   * `islandValue as Promise<T>` — the value is an ENGINE promise and T
   * has no validated exit (Node-typed async APIs put class-shaped
   * interfaces there), so instead of refusing the build the cast throws a
   * catchable TypeError AT THE CAST naming the target type (args: the
   * island value — evaluated, borrowed — and the type name). The result
   * type is the cast's mapped target (a typed dummy; the exception is
   * pending). Documented divergence: JS `as` never checks — like the dyn
   * boundary, a conversion that cannot happen throws instead of lying.
   * --dynamic only. */
  | "island.castFail"
  | "json.parse"
  | "json.parseRevive"
  /* ── better-sqlite3 over the vendored amalgamation (scr_sqlite.c) ────
   * The whole surface the static lane serves, and nothing beside it: a
   * member with no entry here has no lowering, and lower-sqlite.ts
   * refuses it BY NAME rather than answering undefined.
   *
   * `run` / `get` / `all` take the call's ARGUMENT LIST as a static
   * `dyn[]` — one element per argument the site wrote. That is the
   * static lane's spelling of the `arguments` object better-sqlite3's
   * Binder walks, and it is what lets one lowering serve all three
   * documented call forms (varargs, one array, one named-parameter
   * object) without a variadic libCall.
   *
   * Every one of the three answers DYN, because a row's shape is a
   * property of the SQL text and not of the program's types — the same
   * honest boundary json.parse takes, and the same `as T` checked cast
   * gets a typed value back out of it. */
  | "sqlite.open"
  | "sqlite.prepare"
  | "sqlite.exec"
  | "sqlite.close"
  | "sqlite.pragma"
  | "sqlite.dbName"
  | "sqlite.dbOpen"
  | "sqlite.dbReadonly"
  | "sqlite.dbMemory"
  | "sqlite.dbInTx"
  | "sqlite.argsNew"
  | "sqlite.argsPush"
  | "sqlite.argsPushSpread"
  | "sqlite.run"
  | "sqlite.get"
  | "sqlite.all"
  | "sqlite.pluck"
  | "sqlite.raw"
  | "sqlite.expand"
  | "sqlite.safeIntegers"
  | "sqlite.columns"
  | "sqlite.stmtSource"
  | "sqlite.stmtReader"
  | "sqlite.stmtReadonly"
  | "sqlite.stmtBusy"
  /* better-sqlite3 as VALUES (scr_sqlite_value.c). The namespace's three
   * exports, as real callables rather than the trap functions they were:
   * `default` and `module.exports` are the constructor
   * (sqlite.ctorValue), `SqliteError` is the error class
   * (sqlite.errorClassValue). Neither CALL is made here — these produce
   * the VALUE — so neither is in the may-throw seed set; the throw a
   * construction can raise rides `dyn.construct`, which already is. */
  | "sqlite.ctorValue"
  | "sqlite.errorClassValue"
  /** node:sqlite (scr_node_sqlite.c): the module's values by index (0 the
   * CommonJS exports, 1 the ESM namespace, 2.. its members). Everything
   * else about the module is ordinary dyn get, call and construct. */
  | "nodeSqlite.value"
  /** Brackets a `new` through a function-typed slot in a program that
   * loads node:sqlite (1 before, 0 after). */
  | "nodeSqlite.constructing"
  /** Keyed WRITE on a dyn value — `h.onDone = cb` / `h["k"] = v` on a
   * checked-dynamic object (args: receiver, key string, value — all
   * borrowed; the runtime copies the key and retains the value in). An
   * OBJ receiver sets the member (later writes win, insertion order
   * preserved — JS exactly); undefined/null throws Node's catchable
   * "Cannot set properties of undefined (setting 'k')"; every other kind
   * throws Node's STRICT-mode "Cannot create property 'k' on <kind>" —
   * primitives quoting their rendering, V8's "on number '5'"
   * (sloppy mode would silently ignore — suite tests are 'use strict';
   * SEMANTICS.md notes the sloppy divergence: loud, never silent). Void
   * result; in the may-throw seed set. */
  | "dyn.keySet"
  /** `dyn.keySet` at a SLOPPY-mode site (CommonJS without "use strict", outside a class body): an assignment to a non-writable property (a class's `prototype`) is ignored silently, as Node does. */
  | "dyn.keySetSloppy"
  /** `dyn.keySet(recv, "k", thunk())` with the call DEFERRED (ir/lazy-init.ts): the third argument is a zero-argument function VALUE and the fourth the install-time GUARD (false: the thunk runs now); the member stands as an
   * enumerable accessor until the first operation that needs the value runs it once (runtime: scr_dyn_key_set_lazy). A receiver the lazy form cannot
   * represent exactly runs the thunk now. Straight-line (usable inside a seqExpr). All borrowed; void; in the may-throw seed set (the eager fallback can throw). */
  | "dyn.keySetLazy"
  /** The install-time guard of a lazy member: is the dyn value a function value whose source text is exactly the string literal (scr_dyn_fn_src_is). Both
   * borrowed, never throws. */
  | "dyn.fnSrcIs"
  /** Is `recv[key]` (a string literal key) an OWN plain data member of an ordinary object: not a proxy, not a function, no accessor, not a lazy slot, so a keyed read cannot run code or throw (scr_dyn_is_plain_data). Both borrowed, never throws. */
  | "dyn.isPlainData"
  /** Binds a compiled function value's LIFTED member (an expando
   * member the frontend stores in a module global — lower-expando.ts) to
   * an accessor PAIR, so a dyn box over that function reaches the same
   * storage the name-spelled read and write use. Emitted once per member
   * into the declaring module's %init; args are (the function value, the
   * member key, a `() => dyn` getter, a `(dyn) => void` setter). Void
   * result; the bind itself never throws (the ACCESSORS can — they are
   * compiled code — but they run from the keyed read/write, which is
   * already in the may-throw seed set). */
  | "dyn.expandoBind"
  /** `delete d[k]` over a dyn receiver — JS's [[Delete]], which is an
   * own-property operation and an ANSWER (bool), not a void statement:
   * true when the key was absent or was removed, and V8's strict-mode
   * TypeError for a non-configurable own accessor (sloppy mode's quiet
   * `false` is the one answer this runtime will not give). Data members
   * and accessor properties
   * live in two tables, and the delete drops from whichever holds the
   * key, so an accessor never survives as a phantom key nor a data
   * member as a phantom accessor. Both arguments borrowed. Throws Node's
   * ToObject TypeError on an undefined/null receiver, and refuses an
   * array-element delete loudly (a hole has no representation): in the
   * may-throw seed set. */
  | "dyn.keyDelete"
  /** dyn.keyDelete from sloppy code: a delete a frozen array refuses answers false instead of throwing. */
  | "dyn.keyDeleteSloppy"
  /** Destructuring pack over a dyn source — `const [a, b] = d`, a
   * destructured dyn callback param (args: the source and the STATIC
   * TypeError spelling, "" when the source has none — both borrowed;
   * result: a fresh dyn array, +1). Iterable kinds collect like spread
   * (arrays element-by-element, strings by code point, bytes by byte);
   * every other kind throws V8's destructuring TypeError — the spelling
   * verbatim when non-empty, else the runtime kind wording ("number 5 is
   * not iterable (cannot read property Symbol(Symbol.iterator))"). In the
   * may-throw seed set. */
  | "dyn.iterPack"
  /** The for-of-over-dyn pack accessors — the emitted index loop drives
   * them over a dyn.iterPack result (ARR by construction). arrLen: the
   * ARR length as f64 (0 for non-ARR kinds; arg borrowed). arrAt: the
   * element at index (+1; the undefined singleton past the end). Neither
   * throws. */
  | "dyn.arrLen"
  | "dyn.arrAt"
  /** LAZY for-of over a dyn value (scr_dyn_iter_open & co; the protocol contract is at scr_dyn_iter_proto in scr_runtime.h).
   * iterOpen(value, spelling) answers the packed array for the eager kinds or a hidden iterator-state object; iterStep(it, i) answers
   * whether element i exists (it runs next() on a state); iterVal(it, i) is that element (+1, never throws); iterClose(it) is
   * IteratorClose (return()) and answers true. iterOpen and iterClose are in the may-throw seed set; iterStep deliberately is NOT: a
   * lazy step that throws leaves the exception pending and answers false, the loop leaves, and iterClose (always run, may-throw) is
   * the pending check that propagates it, which keeps the packed-array loop free of a per-element exception test. */
  | "dyn.iterOpen"
  | "dyn.iterStep"
  | "dyn.iterVal"
  | "dyn.iterClose"
  /* `for await` over a checked-dynamic value (scr_dyn_aiter.c): the iterator state, one step, its value and IteratorClose. */
  | "dyn.aiterOpen"
  | "dyn.aiterNext"
  | "dyn.aiterStep"
  | "dyn.aiterValue"
  | "dyn.aiterLive"
  | "dyn.aiterClose"
  | "dyn.aiterClosed"
  /** The checked-dynamic value as a promise, for the all combinators' entries
   * (args: value dyn; result promise<dyn>, +1): a boxed promise is the promise
   * itself, any other value a promise fulfilled with it — Promise.resolve(v).
   * Borrows the value. Never throws. */
  | "dyn.adoptPromise"
  /** Is `v` a promise or an object with a callable `then` (args: value dyn; result bool)? Borrows the value. Never throws. */
  | "dyn.isThenable"
  /** `key in v` with a RUNTIME (string) key on a checked-dynamic
   * receiver (args: value dyn, key string; result bool): OBJ answers
   * own-member presence, ARR answers 'length'/a valid index — exactly
   * the compile-time dynHasKey fold, per value. Never throws. */
  | "dyn.hasKey"
  /** `recv.m(a, ...xs)` through a dyn receiver with a spread argument
   * (scr_dyn_invoke.c): args are [recv, pack (a dyn array the lowering built
   * with dynArrLit spreads, so the arguments are already flattened), method
   * name, spelling]; dispatches exactly like dynInvoke over the pack's
   * elements. All borrowed; +1 dyn result; may throw. */
  | "dyn.invokePack"
  /** new Proxy(target, handler, strict): a SCR_DYN_PROXY dyn value. May throw
   * (a non-object target or handler). */
  | "dyn.proxyNew"
  /** Proxy.revocable(target, handler, strict) -> { proxy, revoke } (dyn). */
  | "dyn.proxyRevocable"
  /** Reflect.set / deleteProperty / defineProperty over a dyn target: the
   * boolean the operation answers (a falsish proxy trap is false, never the
   * strict-mode TypeError). reflectDefine lives in the gated
   * prototype-dispatch unit with the property definers. */
  | "dyn.reflectSet"
  | "dyn.reflectDelete"
  | "dyn.reflectDefine"
  /** `new f(...)` over a checked-dynamic FUNCTION value — JS's
   * [[Construct]] for the pre-class constructor idiom (args: the boxed
   * callee, a dyn ARRAY of the already-boxed arguments, and the callee's
   * source spelling for the error text; result: the constructed value,
   * +1). The runtime allocates a fresh OBJ whose [[Prototype]] is
   * `f.prototype` (minted on demand), binds it as the ambient receiver so
   * the body's `this.x = v` lands on it, and answers the constructor's
   * OBJECT result when it returned one, else the instance. A non-function
   * callee throws Node's "<name> is not a constructor". In the may-throw
   * seed set. */
  | "dyn.construct"
  /** `Reflect.apply(target, thisArg, argumentsList)` over a checked-dynamic
   * target (args: target, thisArg, list, all borrowed dyn; result owned dyn).
   * Node's exact TypeErrors (a non-callable target, a non-object list) come
   * from the runtime; the call runs with thisArg as the receiver. MAY THROW. */
  | "dyn.reflectApply"
  /** `Reflect.construct(target, argumentsList)` over a checked-dynamic target
   * (args: target, list; result owned dyn). newTarget is the target: the
   * lowering refuses every other newTarget at build time. A non-constructor
   * target throws Node's "<V8 rendering> is not a constructor". MAY THROW. */
  | "dyn.reflectConstruct"
  /** `v instanceof f` over a checked-dynamic value and a boxed FUNCTION
   * value (args: both borrowed dyn; result bool). JS's
   * OrdinaryHasInstance: walk the value's [[Prototype]] chain looking for
   * the SAME object `f.prototype` answers. Never throws — a value that
   * was not constructed by `f` answers false, exactly Node. */
  | "dyn.instanceOf"
  /** Object.defineProperties over dyn values (args: target, descriptors —
   * both borrowed dyn; result: the target, +1 — JS's return value).
   * Value descriptors become plain own properties on OBJ and FUNC targets
   * (writable/enumerable/configurable accepted and IGNORED — dyn
   * properties are plain data properties, SEMANTICS.md); an ACCESSOR
   * descriptor over an OBJ target defines a real accessor property (the
   * singular form's rule, shared); non-object targets/descriptors throw
   * catchably (Node's TypeError texts). In the may-throw seed set. */
  | "dyn.defineProps"
  /** `Object.defineProperty(target, key, descriptor)` over a
   * checked-dynamic target — args (dyn target, string key, dyn
   * descriptor), all borrowed; result the TARGET (+1, JS's return).
   *
   * The singular form is not the plural one with a single entry: it is
   * the spelling an ACCESSOR descriptor arrives in, and it is the single
   * most common refusal in the zapo artifact (`pbjs --target
   * static-module` emits one per proto3 `optional` field). An OBJ target
   * takes `{get,set}` as a real accessor property — reads call the
   * getter and writes the setter with `this` bound to the receiver, and
   * a NON-enumerable one stays off Object.keys because it is not an own
   * enumerable key.
   *
   * An ENUMERABLE accessor lands too, and did not use to: the descriptor
   * goes to the OBJ node's `hidden` table as before and the property
   * ALSO takes a SLOT in the member table, which is what gives it a
   * creation position and therefore a place in Object.keys' order
   * (scr_dyn_acc_slot's header comment carries the representation). A
   * FUNC target keeps a loud runtime refusal — a function's own
   * properties live in its closure's table, which the accessor walk does
   * not reach. In the may-throw seed set. */
  | "dyn.defineProp"
  | "dyn.captureStack"
  /** The per-instance property table a COMPILED class instance carries
   * as its one extra `%props` field — the receiver row of
   * `Object.defineProperty` that has no dyn spelling at all, because a
   * class instance is a C struct with one cell per DECLARED member and a
   * run-time string key names none of them (zapo's `install.ts:114`).
   *
   * `cls.propsEnsure` answers the table to store back into the field:
   * the existing one, or a fresh one on the first define. Never throws.
   *
   * `cls.propsDefine` is ValidateAndApplyPropertyDescriptor over it —
   * args (the table, the run-time key, the descriptor, whether the key
   * names a DECLARED member, the class's display name), no result
   * (statement position only, like the hidden-symbol-slot define). LOUD
   * for the two shapes this representation cannot hold, catchable for
   * every shape JS itself rejects. In the may-throw seed set.
   *
   * `cls.propsHas` is the table's contribution to `in` over a class
   * receiver — the closed-member-set helper ORs it in, and MUST, because
   * what made that set closed was precisely that this define had no
   * lowering. Never throws.
   *
   * `cls.propsGet` is [[Get]] over the table: a data property answers
   * its value, an accessor RUNS its getter (in the may-throw seed set —
   * the getter is user code). */
  | "cls.propsEnsure"
  | "cls.propsDefine"
  | "cls.propsHas"
  /** Records that own field `key` was just created on the instance whose table is arg 0 (a no-op once recorded): a non-enumerable
   * marker row in the table, so the table's insertion order is the instance's own-key CREATION order. Statement position; both borrowed. */
  | "cls.propsNote"
  /** The enumerable keys of the table as a dyn array of strings (a prototype table's listing for for-in). +1, never throws. */
  | "cls.propsKeys"
  /** How many ENUMERABLE properties the table holds — the one thing
   * util.inspect has to know BEFORE the depth gate, because Node prints
   * `C {}` for an object with no keys whatever the depth budget says,
   * and a class whose only possible keys are run-time ones cannot answer
   * that statically. Never throws. */
  | "cls.propsCount"
  | "cls.propsGet"
  /** `x.k = v` over the table (a plain [[Set]]): an existing writable data
   * entry takes the value, a missing key creates an ordinary enumerable data
   * property, a non-writable or getter-only entry throws the strict-mode
   * TypeError. Statement position; args (table, key, value), all borrowed. In
   * the may-throw seed set. */
  | "cls.propsSet"
  /** `x.k` over the table as a plain property READ: the data value, the getter's
   * answer, or the undefined dyn when the key is absent (unlike `cls.propsGet`,
   * whose NULL means absent). +1, never NULL. In the may-throw seed set. */
  | "cls.propsRead"
  /** The function value a READ of an EventEmitter.prototype member answers (`emit`, `on`, ...), from its NAME alone (arg: the name, borrowed; result:
   * the interned function, +1; undefined for a name that is not the emitter's). The receiver is not an argument: the function reads the ambient `this`
   * when called. Never throws. */
  | "ee.member"
  /** Bare `typeof v` on a dyn value AS A STRING (arg: the dyn value,
   * borrowed; result: an owned string) — the dyn kind's JS answer:
   * undefined→"undefined", null/object/array/bytes→"object" (JS's oldest
   * wart preserved), boolean/number/string by kind, function→"function".
   * Never throws. */
  | "dyn.typeof"
  /** toString() on a checked-dynamic receiver: runtime kind dispatch
   * (bytes decode per the literal encoding — utf8 default; strings,
   * numbers, booleans, arrays, objects answer JS-exactly; undefined and
   * null throw the catchable TypeError). */
  | "dyn.toString"
  /** `d.toString(enc, start[, end])` — the Buffer decode-a-window form
   * over a dyn receiver. A Buffer decodes the clamped [start, end); a
   * NUMBER takes V8's radix RangeError (an encoding is not a radix);
   * every other kind ignores both extra arguments, exactly Node. */
  | "dyn.toStringRange"
  /** The range form with an encoding that is a RUN-TIME value (scr_json.c):
   * args [recv, enc dyn, start, end, spelling]. The encoding is normalised
   * (strictly: an unknown name throws ERR_UNKNOWN_ENCODING) only for the one
   * receiver kind that uses it, a Buffer. May throw. */
  | "dyn.toStringRangeDyn"
  /** `Buffer.from(value, encoding)` with an untyped value and/or a run-time
   * encoding (scr_json.c): a string decodes per the normalised encoding
   * (unknown throws ERR_UNKNOWN_ENCODING), every other value takes the
   * `Buffer.from(dyn)` ladder with the encoding ignored. May throw. */
  | "buffer.fromDynEnc"
  /** `Buffer.from(arrayBuffer, byteOffset, length)` over an ArrayBuffer value (scr_buffer_val.c):
   * Node's fromArrayBuffer checks (ERR_BUFFER_OUT_OF_BOUNDS "offset" / "length"), then a Buffer
   * view sharing the ArrayBuffer's storage. The offset and length are dyn (an omitted length is
   * the undefined literal). May throw. */
  | "buffer.fromDyn3"
  | "fs.readFileSync"
  /** readFileSync(path) — the Buffer read (+1 bytes); throws catchably
   * like the utf8 form. */
  | "fs.readFileSyncBuf"
  /** readFileSync(path, enc) with a RUNTIME encoding (an untyped JS
   * parameter): undefined/null answer Buffers, utf8 a string, other real
   * encodings fence loudly, unknown names throw ERR_UNKNOWN_ENCODING. */
  | "fs.readFileSyncDyn"
  | "fs.writeFileSync"
  | "fs.appendFileSync"
  | "fs.existsSync"
  | "fs.mkdirSync"
  | "fs.rmSync"
  | "fs.rmdirSync"
  | "fs.readdirSync"
  /** node:path (scr_path.c ports BOTH of Node's implementations
   * function-by-function): the `path.*` family is posix, the
   * `path.win32*` family is Node v24's path.win32 byte-for-byte — the
   * frontend binds the bare module to the TARGET platform's family
   * (Node on Windows IS path.win32) and the path.posix / path.win32
   * namespaces to their own family everywhere. join and resolve take ONE
   * string[] arg — the frontend packs the variadic call's arguments into
   * an array literal. basename always receives its suffix (the frontend
   * completes an omitted one with "", a Node no-op). toNamespacedPath is
   * the posix identity and the win32 \\?\-prefixer. None of these throw;
   * the resolves consult the process cwd like Node's. */
  | "path.join"
  | "path.resolve"
  | "path.normalize"
  | "path.dirname"
  | "path.basename"
  | "path.extname"
  | "path.isAbsolute"
  | "path.relative"
  | "path.toNamespacedPath"
  | "path.win32Join"
  | "path.win32Resolve"
  | "path.win32Normalize"
  | "path.win32Dirname"
  | "path.win32Basename"
  | "path.win32Extname"
  | "path.win32IsAbsolute"
  | "path.win32Relative"
  | "path.win32ToNamespacedPath"
  /** node:os: homedir is $HOME else getpwuid(3); tmpdir is Node's env
   * cascade ($TMPDIR/$TMP/$TEMP else /tmp, one trailing slash trimmed).
   * os.platform() lowers to process.platform — one implementation. */
  | "os.homedir"
  /** os.release(): uname(2)'s release field — Node's own implementation
   * (the kernel version string, e.g. "24.6.0" on macOS 15). Interned; +1
   * per read. Never throws. */
  | "os.release"
  /** The os.userInfo() field trio (uv_os_get_passwd's slices): pw_name,
   * pw_shell, pw_dir — the PASSWD homedir, not os.homedir's $HOME-first
   * cascade (Node's own split). The frontend assembles the UserInfo
   * record from these plus getuid/getgid. +1 fresh strings; a passwd
   * lookup failure aborts (Node throws a system error there — no
   * compiled program path reaches it for the running uid). */
  | "os.userName"
  /** os.userInfo()'s uid/gid, which are NOT process.getuid/getgid: on
   * Windows those two do not exist on Node's process object and calling
   * them is a TypeError, while userInfo answers -1 for both. Assembling
   * the record from the process pair made every os.userInfo() call on
   * that host throw. Never throws. */
  | "os.userUid"
  | "os.userGid"
  | "os.userShell"
  /** True where userInfo().shell is null rather than a string (Windows).
   * The record's `string | null` arm branches on this at RUNTIME: the
   * compiler cross-compiles, so the host is not known at lowering. Never
   * throws. */
  | "os.userShellNull"
  | "os.userHomedir"
  | "os.tmpdir"
  /** os.networkInterfaces(): getifaddrs(3) → the Dict<NetworkInterfaceInfo[]>
   * record, built inline by the emitter from a runtime snapshot (scr_lib.c).
   * The result type is the CALL SITE's mapped @types/node shape — a pure
   * index-signature record whose value is `Info[] | undefined`, Info a
   * two-record union (IPv4: scopeid `number | undefined` holding undefined;
   * IPv6: scopeid number) — verified structurally by the frontend. Rows
   * match libuv's filter (IFF_UP && IFF_RUNNING, AF_INET/AF_INET6; loopback
   * = internal; MACs from the interface's link-level sibling entry, zeros
   * when absent; cidr from the netmask's contiguous prefix, the null arm
   * when it is missing or non-contiguous). Key/row order follows the OS's
   * getifaddrs enumeration — Node itself does not guarantee an order.
   * Fresh +1 record; never throws (a getifaddrs failure yields {}). */
  | "os.networkInterfaces"
  /** `Math.max(...xs)` / `Math.min(...xs)` over one spread number[]
   * (scr_number.c): the JS fold exactly — any NaN element poisons the
   * result, ±0 order by the JS comparison (max prefers +0, min prefers
   * -0), and the empty array yields -Infinity / +Infinity like the
   * zero-argument calls. Borrows the array; never throws. */
  | "math.maxArr"
  | "math.minArr"
  /** `fs.readdirSync(path, { withFileTypes: true })` — Dirent rows over
   * one readdir pass (scr_lib.c's scandir snapshot; DT_UNKNOWN falls back
   * to lstat, Node's getDirents rule). The result type is the call site's
   * interned Dirent record array (name, parentPath, hidden %dtype in
   * libuv's UV_DIRENT encoding) — verified by the frontend; the emitter
   * assembles the rows from the snapshot. OS order, no "."/"..". Throws
   * Node's scandir errno error (may-throw seed set); fresh +1 array. */
  | "fs.readdirTypesSync"
  /** `Math.floor(x)` — C floor() IS the JS operation (NaN/±0/±Infinity
   * pass through bit-exactly). Never throws. */
  | "math.floor"
  /** `Math.min(a, b)` / `Math.max(a, b)` — the two-argument scalar forms
   * (scr_lib.c), JS-exact like the Arr folds: NaN poisons, max prefers +0
   * over -0 (min the reverse). C fmin/fmax are NOT these (they drop NaN).
   * Never throw. */
  | "math.min"
  | "math.max"
  /** `Math.random()` — a uniform double in [0,1) with the spec's 53-bit
   * granularity, drawn from arc4random_buf (the CSPRNG behind the crypto
   * lowerings). Same distribution as Node, NECESSARILY different sequence
   * (SEMANTICS.md 62 — no seeded sequence exists to match). Never throws. */
  | "math.random"
  /** Math.abs (C fabs — IS the JS operation) and Math.round (scr_lib.c:
   * ECMA half-toward-+Infinity with the exact-fraction comparison — C
   * round() is half-away-from-zero and floor(x+0.5) drifts at the
   * epsilon boundary). Borrow nothing; never throw. */
  | "math.abs"
  | "math.round"
  /** Math.trunc / Math.ceil — C trunc()/ceil() ARE the JS operations
   * (NaN/±0/±Infinity pass through bit-exactly; ceil(-0.5) is -0 in IEEE
   * round-toward-+Infinity exactly as ECMA says). Static like floor —
   * they are ask-4's wholeness-discharge operators, so the library
   * inference needs them compiled, not island-served. Never throw. */
  | "math.trunc"
  | "math.ceil"
  /** `Math.pow(x, y)` — and the `**` operator, which is the SAME spec
   * operation (ECMA-262 Number::exponentiate). C pow() is not it: pow(1,
   * NaN) and pow(-1, ±Infinity) are 1.0 in C where JS answers NaN, so
   * scr_math_pow wraps the three guards the spec orders first. Never
   * throws. */
  | "math.pow"
  /** `Math.log(x)` — C log() IS the JS operation at every edge the spec
   * names (log(±0) is -Infinity, log(x<0) and log(NaN) are NaN, log(1) is
   * +0, log(+Infinity) is +Infinity). Never throws. */
  | "math.log"
  /** `Math.clz32(x)` — leading zeros of ToUint32(x), 32 for zero
   * (scr_lib.c: the ToUint32 wrap the bitwise six already use, then the
   * count). Never throws. */
  | "math.clz32"
  /** `Math.imul(a, b)` — ECMA-262 Math.imul: the product of the two
   * ToUint32 values, truncated to 32 bits and read back as a signed
   * int32 (scr_lib.c: the same ToUint32 wrap clz32 uses, then one
   * unsigned multiply, whose overflow C defines). Never throws. */
  | "math.imul"
  /** `Math.fround(x)` — the nearest binary32 value to x, ties to even, as a
   * double (ECMA-262 21.3.2.17; scr_lib.c). NaN and ±Infinity pass through,
   * the sign of zero survives, overflow past the binary32 midpoint answers
   * ±Infinity. Never throws. */
  | "math.fround"
  /** The static global parsers/tests (scr_string.c). num.parseInt is
   * ECMA-262 19.2.5 exactly — JS whitespace, sign, ToInt32 radix (the
   * frontend completes an omitted radix to 0 = the spec's "undefined":
   * base 10 with the 0x hex escape), longest digit prefix, and the exact
   * mathematical value correctly rounded (u64 fast path, bignum beyond —
   * overflow is ±Infinity). num.isNaN is the NaN self-test on an
   * already-number argument (tsc pins the argument to number, so no
   * ToNumber coercion exists to model). Borrow; never throw. */
  | "num.parseInt"
  | "num.isNaN"
  /** NaN-marked undefined (scr_runtime.h): the bit test, the NaN canonicaliser, the marker value. */
  | "num.isUndef"
  | "num.canon"
  | "num.undef"
  /** ES parseFloat (scr_string.c): the longest StrDecimalLiteral prefix
   * of the trimmed input (no hex, "Infinity" exact-case), NaN when none —
   * ECMA-262 19.2.4 over a string argument (non-string arguments keep the
   * fence: Node would ToNumber-coerce). Borrows; never throws. */
  | "num.parseFloat"
  /* ToNumber(string) — ECMA-262 7.1.4.1 StringToNumber (scr_string.c):
   * trim the JS StrWhiteSpace set, empty/whitespace-only → +0, then the
   * whole span must be one StrNumericLiteral — signed decimal (Infinity
   * included, strtod-over-validated-span correct rounding) or unsigned
   * 0x/0o/0b (exact value, nearest-even; signed forms are NaN) — with
   * any trailing garbage answering NaN. Number(aString), unary + on
   * strings, and util.format %d over strings lower here. Borrows; never
   * throws. */
  | "num.fromString"
  /** The static URI component codecs (scr_string.c), ECMA-262 Encode/
   * Decode with the component sets over the runtime's UTF-8 strings.
   * str.encodeUriComponent percent-encodes every byte outside the
   * unreserved component set (ALPHA/DIGIT/- _ . ! ~ * ' ( )) as uppercase
   * %XX — the spec's per-code-point UTF-8 encoding IS a byte scan here —
   * and never throws (the spec's URIError case is an unpaired surrogate,
   * which cannot exist in well-formed UTF-8). str.decodeUriComponent
   * decodes %XX escapes bytewise (raw non-escape bytes copy through) and
   * requires the escaped bytes to form strictly valid UTF-8 (overlong
   * forms, surrogate code points, and >U+10FFFF refused, per UTF8-decode
   * without replacement); bad hex or an invalid sequence THROWS the
   * spec's URIError ("URI malformed"), catchable. Borrow; results +1. */
  | "str.encodeUriComponent"
  | "str.decodeUriComponent"
  /** decodeURI: str.decodeUriComponent except that an escape of one of the
   * reserved characters `;/?:@&=+$,#` stays as written. Throws the same
   * URIError; borrows; result +1. */
  | "str.decodeUri"
  /** The Annex B `escape` / `unescape` globals over UTF-16 code units:
   * escape leaves A-Za-z0-9@*_+-./ and writes every other unit as %XX
   * (below 256) or %uXXXX; unescape reads %XX and %uXXXX and leaves any
   * other text, a malformed escape included, as written. Lone surrogates
   * become U+FFFD (the string policy). Total; borrow; result +1. */
  | "str.escape"
  | "str.unescape"
  /** RegExp.escape (ES2025): per-code-point EncodeForRegExpEscape —
   * leading ASCII alphanumeric hex-escapes, syntax characters and '/'
   * take a backslash, other punctuators/whitespace/line terminators
   * hex-escape, the rest passes through. Total; borrows; result +1. */
  | "regexp.escape"
  /** encodeURI: the same Encode() keeping the reserved set and '#'
   * unescaped — total like the component encoder. Borrow; result +1. */
  | "str.encodeUri"
  /** Is this string the immortal ABSENT string (a split capture group that
   * did not participate: Node's undefined)? Pointer identity; total, borrows. */
  | "str.isAbsent"
  // The bytes of an earlier writer call copied (ir/byte-copy.ts, runtime scr_bytecopy.c).
  | "bc.new" | "bc.try" | "bc.keep"
  // One pointer a turn (ir/turn-copy.ts, runtime scr_bytecopy.c).
  | "tc.new" | "tc.find" | "tc.keep" | "tc.site" | "tc.flush"
  | "tsum.new" | "tsum.find" | "tsum.addend" | "tsum.keep" | "tsum.flush"
  // The reuse of an earlier call result (ir/call-reuse.ts, runtime scr_callreuse.c).
  | "cr.new" | "cr.begin" | "cr.arg" | "cr.obj" | "cr.field" | "cr.on" | "cr.find" | "cr.hit" | "cr.enter" | "cr.leave" | "cr.mark" | "cr.audit" | "cr.store" | "cr.end" | "cr.check" | "cr.door"
  /** The WHATWG base64 globals (scr_string.c), Node-global since v16.
   * Arguments are borrowed dyn values — WebIDL ToString runs in the
   * runtime over the dyn kind (String(null) is "null": the html spec's
   * coercion, which Node's atob(null) exercises). str.atob decodes
   * forgiving-base64 (ASCII whitespace stripped, %4==0 strips up to two
   * '=', %4==1 refuses, leftover bits discarded) into the latin1 code
   * points as a string; a malformed input THROWS the catchable
   * DOMException InvalidCharacterError ("The string to be decoded is not
   * correctly encoded."). str.btoa encodes the string's code points as
   * base64; any code point over U+00FF THROWS InvalidCharacterError
   * ("Invalid character"). str.b64Missing is the zero-argument call of
   * either: always throws Node's TypeError [ERR_MISSING_ARGS] "The
   * \"input\" argument must be specified". Results +1. */
  | "str.atob"
  | "str.btoa"
  | "str.b64Missing"
  /** Number.prototype formatters (scr_lib.c), JS-exact:
   * num.toExponential is toExponential() with the spec's "as many digits
   * as necessary"; num.toFixed0 is the non-throwing omitted-argument
   * toFixed() fast path; num.toFixed implements an explicit fractionDigits
   * with exact binary-value rounding and THROWS RangeError outside 0..100.
   * Successful results +1. */
  | "num.toExponential"
  | "num.toFixed0"
  | "num.toFixed"
  | "num.toExponentialDigits"
  | "num.toPrecision"
  | "num.toStringRadix"
  /** Object.is over two numbers — the spec's SameValue on doubles: NaN
   * equals NaN, +0 differs from -0, everything else is `===`. Plain bool
   * result; never throws. (Union-armed operands take unionEq's sameValue
   * flag instead — this is the both-f64 fast path.) */
  | "num.sameValue"
  /** `new Intl.NumberFormat("en-US").format(x)` and
   * `x.toLocaleString("en-US")` with DEFAULT options — the one locale
   * whose data the runtime embeds (Node's default-build locale): decimal
   * notation, 0–3 fraction digits rounded half-up on the SHORTEST
   * round-tripping decimal (ICU's rounding input, probed vs Node —
   * format(1.0005) is "1.001" though toFixed(3) answers "1.000"), ","
   * grouping every three integer digits, "∞"/"NaN" texts, and "-0" for
   * negative inputs rounding to zero. Result +1; never throws. */
  | "intl.numFormatEnUs"
  /** `x.toLocaleString(locales, options)` / `new Intl.NumberFormat(locales, options).format(x)` for a number
   * (intl.numFormat) or a bigint's decimal text (intl.numFormatBig), over the ICU locale data (scr_nf.c). args:
   * the value, the locales text ("" = the default locale; several joined with ","), and a string[] of alternating
   * option name and TAGGED value ('s' string, 'n' number, 'b' boolean, 'u' undefined). Result +1; a bad locale or
   * option is a catchable RangeError / TypeError (may-throw seed set). */
  | "intl.numFormat"
  | "intl.numFormatBig"
  /** The same with the options as a checked-dynamic (any / unknown typed) value: args value, locales text, options. */
  | "intl.numFormatDyn"
  | "intl.numFormatBigDyn"
  /** `Intl.DateTimeFormat().resolvedOptions().locale` — the ENVIRONMENT's
   * default locale as a BCP-47 tag, read from the machine at runtime
   * (scr_intl_default_locale: GetUserDefaultLocaleName on win32, ICU's
   * LC_ALL / LC_MESSAGES / LANG order on POSIX, "en-US" for the C locale
   * like V8's Intl::DefaultLocale). A locale NAME, not locale DATA — the
   * process.platform stance, NOT the process.versions.node one: a
   * compile-time constant would be right only on the build host, and this
   * string reaches the wire in zapo's ClientPayload. Interned in the
   * runtime, so repeated reads answer one identity; +1 per read; never
   * throws. */
  | "intl.defaultLocale"
  /** `delete process.env[NAME]` — unsetenv(3): the mutation is visible to
   * every later read (process.envGet asks getenv fresh) and inherited by
   * spawned children, exactly Node. Statement position only (JS's boolean
   * result is constant true there). Borrows the name; never throws. */
  | "process.envUnset"
  /** node:url + the URL class (scr_url.c). url.new parses one absolute
   * URL string into an immutable URL value (+1) — invalid input THROWS a
   * catchable TypeError ("Invalid URL"), like Node's constructor. The
   * getters (borrowed receiver, +1 string) never throw; url.href doubles
   * as toString(). fileURLToPath has one libFn per receiver form (URL
   * value / string) — both THROW Node's TypeErrors on non-file schemes,
   * encoded slashes, and non-empty hosts. url.pathToFileURL resolves the
   * path (getcwd) and never throws. */
  | "url.new"
  /** new URL(input, base): the WHATWG relative resolution. The base is
   * an ALREADY PARSED URL value (a string base lowers as url.new first),
   * and the result is url.new's, over the absolute spelling the
   * resolution builds -- so the "Invalid URL" TypeError, dot-segment
   * removal and percent encoding are the one-argument form's. */
  | "url.newRel"
  | "url.protocol"
  | "url.host"
  | "url.hostname"
  /** The URL's origin: scheme://host[:port] for a special non-file scheme,
   * the inner URL's for blob:, "null" for the rest. +1 string. */
  | "url.origin"
  | "url.pathname"
  | "url.href"
  | "url.fileURLToPathUrl"
  | "url.fileURLToPathStr"
  | "url.pathToFileURL"
  /** pathToFileURL under a win32 TARGET: the same scr_url_from_path call
   * (the runtime selects the win32 arm by _WIN32), but a distinct IR name
   * because that arm THROWS for malformed UNC inputs — may-throw seeds on
   * it while posix pathToFileURL emission stays byte-identical. */
  | "url.pathToFileURLWin32"
  /** URLSearchParams (scr_url.c — always linked with the url unit).
   * Construction: sp.new (empty), sp.parse (one borrowed init string —
   * a single leading '?' strips, Node's constructor), sp.copy (snapshot
   * of another list), sp.fromPairs (a string[][] value — THROWS Node's
   * ERR_INVALID_TUPLE TypeError on a non-[name, value] row; the one
   * throwing entry in the family), sp.with (the record-literal init
   * desugar: append one pair, answer the same list +1 — chains fold
   * `new URLSearchParams({...})` into nested calls). url.searchParams
   * answers the URL's LIVE cached view (+1, one identity per URL);
   * url.search is the WHATWG search getter ("" for no/empty query).
   * Methods mirror the WHATWG surface: sp.get answers +1-or-NULL (the
   * sym.desc union pattern, null arm), sp.getAll a fresh string[];
   * sp.append/sp.set/sp.delete/sp.deleteValue/sp.sort mutate and
   * re-serialize a live view's URL query; sp.has/sp.hasValue answer
   * bools; sp.size/sp.toString are pure reads. sp.keyAt/sp.valAt are
   * the for-of/forEach desugar's index reads (live — the loop re-reads
   * sp.size each pass). */
  | "sp.new"
  | "sp.parse"
  | "sp.copy"
  | "sp.fromPairs"
  /** URLSearchParams from a checked-dynamic init (an untyped JS value): the run-time kind picks the WHATWG form. MAY THROW. */
  | "sp.fromDyn"
  /** Object.freeze over a typed array: sets the array's frozen bit, answers the same array (+1). */
  | "arr.freeze"
  /** Object.freeze over a FRESH dyn array (sets the frozen flag, answers the same dyn). */
  | "dyn.freezeArr"
  /** The frozen bit (Object.isFrozen / isSealed over a typed array, and the guard of a mutation in a program that freezes arrays). */
  | "arr.isFrozen"
  /** arr.isFrozen over an array reference that may still be NULL (a hoisted loop-entry test: the loop may never touch the array): NULL answers false. */
  | "arr.isFrozenNullSafe"
  /** The TypeError a mutation of a FROZEN array throws (scr_arr_frozen_fail: op, x, y, z). MAY THROW. */
  | "arr.frozenFail"
  | "sp.with"
  | "url.searchParams"
  | "url.search"
  | "url.hash"
  | "url.port"
  | "url.username"
  | "url.password"
  | "url.setProtocol"
  /** The other WHATWG URL setters, `part` picking the member (a numeric
   * literal): 0 pathname 1 search 2 hash 3 port 4 hostname 5 host 6 username
   * 7 password 8 href (href throws the constructor's TypeError). */
  | "url.setPart"
  | "sp.get"
  | "sp.getAll"
  | "sp.append"
  | "sp.set"
  | "sp.delete"
  | "sp.deleteValue"
  | "sp.has"
  | "sp.hasValue"
  | "sp.sort"
  | "sp.size"
  | "sp.toString"
  | "sp.keyAt"
  | "sp.valAt"
  /** node:querystring (scr_qs.c — link-gated by moduleUsesQs; NOT
   * URLSearchParams: the legacy codec's escaping and '+' rules differ).
   * qs.escape is Node's qsEscape, which encodes exactly the component
   * unreserved set — it emits the always-linked
   * scr_str_encode_uri_component, so escape-only programs never pull the
   * unit. qs.unescape is Node's qsUnescape: strict decodeURIComponent
   * first, the lenient legacy unescapeBuffer fallback on failure (never
   * throws). qs.parse takes (str, sep, eq, maxKeys) — the frontend
   * completes omitted/null sep/eq to "&"/"=" and the omitted maxKeys
   * option to Node's 1000 (0 and negatives mean unlimited, Node's rule) —
   * and its result type is the CALL SITE's mapped ParsedUrlQuery shape (a
   * pure index-signature record over `string | string[]`, an undefined
   * arm tolerated — @types/node's Dict), verified structurally by the
   * frontend (lowerQuerystringParseCall); the emitters construct the
   * record and hand its overflow map to scr_qs_parse_into with the two
   * union tags. qs.stringify takes (obj, sep, eq) with obj a dyn value
   * (the frontend dynFroms the typed record; JS-world dyn values pass
   * through) — Node's encodeStringified rules run in the runtime, so
   * arrays expand to repeated keys and null/undefined/nested objects are
   * empty values. Custom encoder/decoder options fence at compile time.
   * All borrow; string results +1; none throw. */
  | "qs.parse"
  | "qs.stringify"
  | "qs.escape"
  | "qs.unescape"
  /** ES Symbol values (scr_symbol.c — link-gated by moduleUsesSymbol).
   * sym.newTagged / sym.newAnonTagged are the same with the creation SITE (a "file:offset" string, arg 1 / arg 0) a class member table
   * matches by identity; symSite on a sym.new node is the pre-pass form of it. sym.new: `Symbol(desc)` — a fresh runtime-unique identity (+1) whose
   * one arg is the description string (borrowed); sym.newAnon is the
   * description-less `Symbol()` form. sym.for: the Symbol.for global
   * registry — one interned symbol per key (borrowed), +1 on every call.
   * sym.toString: "Symbol(desc)" (+1 string; "Symbol()" when absent).
   * sym.desc / sym.keyFor answer the interned `string | undefined` union
   * (the runtime returns +1-or-NULL; the backend builds the union arms —
   * the child.stdout pattern). None of these throw. */
  | "sym.new"
  | "sym.newAnon"
  | "sym.newTagged"
  | "sym.newAnonTagged"
  | "sym.for"
  | "sym.wellKnown"
  | "sym.keyFor"
  | "sym.desc"
  | "sym.toString"
  /** Symbol-KEYED properties over a checked-dynamic receiver (scr_symbol.c): arg 0 the receiver dyn, arg 1 the symbol key,
   * borrowed. dynGet answers +1 (undefined when absent; walks the prototype chain), dynSet stores (arg 2 the value),
   * dynHas is `in`, dynHasOwn Object.hasOwn, isSym / any* serve a dynamic key whose static type is not a symbol: isSym tests a dyn value for a Symbol handle, and anySet / anySetSloppy / anyDelete / anyHas /
   * anyHasOwn / anyDefine take (receiver, the key as a dyn, the key already converted to a string, ...rest) and route a symbol key to the symbol
   * table and any other key to the string-keyed operation they replace. dynTag is `recv[Symbol.toStringTag]` (arg 0 the receiver; the built-in tag of its kind), dynGetOpt is the optional-chain read (a nullish receiver answers undefined), dynGetSelf / dynSetSelf (+Sloppy) take the receiver an accessor runs with as a last argument and hasAcc asks whether the
   * table holds an accessor row (a class instance keeps its symbol table on a bag, but its accessors run with the instance);
   * dynDelete `delete` (bool; the Sloppy twins of set and delete are the non-strict file's quiet answers), dynDefine is Object.defineProperty (arg 2 the
   * descriptor object; answers the receiver, +1), dynOwnKeys / dynOwnEnumKeys the +1 symbol[]. All
   * can throw Node's TypeErrors on a nullish receiver. */
  | "sym.dynGet"
  | "sym.dynSet"
  | "sym.isSym"
  | "sym.anySet"
  | "sym.anySetSloppy"
  | "sym.anyDelete"
  | "sym.anyHas"
  | "sym.anyHasOwn"
  | "sym.anyGetOwnDesc"
  | "sym.dynGetOwnDesc"
  | "sym.anyDefine"
  | "sym.dynGetSelf"
  | "sym.dynGetOpt"
  | "sym.dynTag"
  | "sym.dynSetSelf"
  | "sym.dynSetSelfSloppy"
  | "sym.hasAcc"
  | "sym.dynAppendSyms"
  | "sym.dynSetSloppy"
  | "sym.dynDeleteSloppy"
  | "sym.dynHas"
  | "sym.dynHasOwn"
  | "sym.dynDelete"
  | "sym.dynDefine"
  | "sym.dynOwnKeys"
  | "sym.dynOwnEnumKeys"
  /** Function.prototype.toString of a function VALUE (arg 0, func-typed):
   * the closure entry's exact source text (IrFunction.srcText, emitted as
   * the ScrFnText table only when a program uses this, scr_fntext.c). +1 string. */
  | "fn.text"
  /** A function-typed record member read as a VALUE, in a module that runs engine code (arg 0, func-typed, borrowed; +1, the
   * same type): the adapter of a bound engine method answers the adapter of the engine function it names, with no receiver -
   * what `const f = field.buffer` is in Node. Any other closure answers itself (scr_fn_unbind). */
  | "fn.unbind"
  /** fs.statSync → a Stats value (may throw, like the other sync fs
   * calls); the stats.* getters are pure reads on it. */
  | "fs.statSync"
  | "stats.isFile"
  | "stats.isDirectory"
  | "stats.size"
  /** child_process.spawnSync (scr_child.c): posix_spawn + waitpid + piped
   * utf8 capture — cmd borrowed, args one borrowed string[] (the frontend
   * completes an omitted list to an empty literal), result an owned (+1)
   * spawnRes. NEVER throws: spawn failure (nonexistent binary, EACCES) is
   * data, like Node's error property — status null and empty outputs
   * (SEMANTICS.md documents the divergence from Node's null stdout).
   * The getters are pure reads: status is the interned `number | null`
   * union (null = spawn failure or signal death, type-directed
   * construction in the backend like process.envGet); stdout/stderr are
   * +1 strings. */
  | "cp.spawnSync"
  | "spawnRes.status"
  | "spawnRes.stdout"
  | "spawnRes.stderr"
  /** Node's `result.output !== null` — false EXACTLY when the spawn
   * itself failed. v25 derives the streams as `result.output?.[1]` /
   * `?.[2]`, so both read `undefined` in that state rather than "" (the
   * two getters above still answer "" there, which is what every reader
   * that has not asked this predicate keeps seeing). The undefined-armed
   * `.stdout` / `.stderr` read builds its union over this. */
  | "spawnRes.hasOutput"
  /** Node's spawn-failure carrier `error?: Error`: a fresh +1 %Error
   * ("spawnSync <file> ENOENT", `code` stamped) when the spawn itself
   * failed, the interned undefined arm otherwise — the result type is the
   * call site's `Error | undefined` union, constructed type-directedly in
   * the backend (the envGet convention). Never throws. */
  | "spawnRes.error"
  /** child_process.spawn (scr_child.c + the scr_async.c loop): posix_spawnp
   * with stdio "ignore" (all three fds on /dev/null — the only supported
   * stdio; "pipe"/"inherit" are frontend-fenced), the child registered
   * with the event loop, which polls waitpid(WNOHANG) at quiescence like
   * timers (kqueue is the follow-up; SEMANTICS.md documents the polling).
   * NEVER throws: spawn failure defers to the "error" event, Node-exact
   * (the error message is Node's "spawn <cmd> <ERRNO-NAME>"; an "error"
   * event with no listener prints it and exits 1 like an EventEmitter).
   * cmd/args borrowed; result an owned (+1) child handle. The loop will
   * not exhaust while any spawned child is unreaped — Node's keep-alive.
   *
   * child.onExit / child.onError — `child.on("exit"|"error", cb)`: the
   * receiver is borrowed, the CALLBACK MOVES into the child's listener
   * registry (released after the terminal event fires, or at reap for
   * the event that never fires). Both are void (chaining is fenced).
   * onExit's third emitted ingredient is an ADAPTER the backend interns
   * per callback shape: the runtime invokes adapter(cb, has_code, code)
   * and the adapter builds the `number | null` union (tags are program-
   * dependent) or ignores the code for a zero-param callback. onError's
   * adapters are runtime-provided (zero-param, or the %Error one-param
   * shape — scr_error_new needs no program types). "exit" fires once
   * with the code (f64 arm) or null (signal death); "error" fires only
   * for spawn failure, exactly Node's split. */
  | "cp.spawn"
  | "child.onExit"
  | "child.onError"
  /** The ChildProcess lifecycle members (scr_child.c), Node's shapes
   * exactly (SEMANTICS.md has the pinned matrix). child.pid is the
   * checker's `number | undefined` (undefined = spawn failure) and
   * child.exitCode its `number | null` (null while running and after a
   * signal death; -errno once a spawn failure settled) — both unions are
   * type-directed constructions in the backend over a has/get runtime
   * pair, the spawnRes.status pattern. child.killed is Node's
   * sent-a-signal flag. child.kill sends while the child is un-reaped
   * (false after — Node's null-handle answer) and THROWS the
   * Unknown-signal TypeError on bad names (may-throw); killNum passes
   * numbers through (0 probes; never throws). child.unref drops the
   * child from the loop's keep-alive set — it is still reaped while the
   * loop runs for other reasons, and one the loop never reaps is left to
   * the OS at exit. All receivers borrowed. */
  | "child.pid"
  | "child.exitCode"
  | "child.killed"
  | "child.kill"
  | "child.killNum"
  | "child.unref"
  /** The piped-output streams (stdio mode 3 — scr_child.c's stream
   * slice). child.stdout/child.stderr answer the checker's
   * `Readable | null` union (type-directed construction in the backend
   * over the +1-or-NULL runtime pair — the child.pid pattern with a ref
   * arm). stream.onData/onEnd register 'data'/'end' listeners (receiver
   * borrowed, CALLBACK MOVES, trailing once-flag; the result is the
   * receiver +1, Node's `this`, so chains work): 'data' fires one Buffer chunk per read (zero-param and
   * Buffer-param adapters are runtime-provided; a union-param listener —
   * ngrok's `Buffer | string` — gets a compiler-emitted adapter wrapping
   * the chunk at its Buffer arm), 'end' fires once at EOF, always BEFORE
   * the child's 'exit' (the pinned ordering). A flowing stream keeps the
   * loop alive: usesTimers. */
  | "child.stdout"
  | "child.stderr"
  | "stream.onData"
  | "stream.onEnd"
  /** The first-class WritableStream write (`output.write(line)` — the
   * prefixStream idiom): the receiver IS the fd scalar (process.stdout/
   * stderr reads mint 1/2), dispatched onto the exact stdoutWrite/
   * stderrWrite paths so buffering and ordering stay identical. Data
   * borrowed; the bool is Node's always-true backpressure signal. */
  | "procStream.write"
  /** node:net (scr_net.c — linked, and scr_net_install() emitted, only
   * when one of these appears on the IR; moduleUsesNet is the switch).
   * Receivers are borrowed; CALLBACKS MOVE into the handle's listener
   * registry and are released at settlement (the child.onExit story).
   * All listener registrations carry a trailing BOOL once-flag (`on` vs
   * `once`) and are void — chaining is fenced. None of these throw:
   * listen/connect failures are the async 'error' event, like Node.
   *
   * net.createServer's optional connection handler and the
   * serverOnConnection listeners take the runtime-provided adapters
   * (zero-param, or the one-param socket shape); sockOnData's adapters
   * are the stdin pair's shapes (zero-param / bytes chunk); the error
   * events reuse the child %Error adapters. net.listen/net.listenCb bind
   * NOW and defer 'listening' to the next loop turn (Node's next-tick
   * emit); net.serverPort is the composed `server.address().port` read.
   * net.connect's host argument is a string ("localhost" pins to
   * 127.0.0.1 — SEMANTICS.md); the connect callback is once('connect'). */
  | "net.createServer"
  | "net.createServerCb"
  | "net.listen"
  | "net.listenCb"
  /** listen({ port, host, ipv6Only }[, cb]) — the explicit-interface bind
   * (portless's listenOnProxyInterface): args [server, port, host,
   * ipv6Only]. host is an IP literal string ("" = the host-less
   * dual-stack any default); ipv6Only sets IPV6_V6ONLY before the bind.
   * Failures are the async 'error', message in Node's listen shape with
   * the requested host. Never throws. */
  | "net.listenOpts"
  | "net.listenOptsCb"
  | "net.listenNode" /* listen(port, host, backlog, callback), Node's normalization at run time */
  | "net.serverPort"
  /** server.address() as the full AddressInfo record (the dgram.address
   * materialization pattern: the emitter builds the record from the three
   * runtime reads; the frontend pinned the shape). Never throws — before
   * listen it answers the any-form defaults with port 0 where Node
   * answers null (the serverPort stance). */
  | "net.serverAddress"
  /* address()'s null discriminator: true while the handle is bound. The
   * real-@types/node `AddressInfo | string | null` return lowers to a
   * ternary over it (lower-server.ts). */
  | "net.serverListening"
  | "net.serverClose"
  | "net.serverCloseCb"
  /** The close-override pair (the portless close-proxy idiom).
   * serverCloseBind is `wrapper.close.bind(wrapper)` as a VALUE: a
   * compiler-emitted closure over the server whose invocation runs the
   * REAL close (scr_net_server_close_direct — never the override), so
   * the override body's `origClose(cb)` cannot recurse; its callback
   * argument (the `((err?: Error) => void) | undefined` union) registers
   * as a once-'close' listener, a one-param callback wrapped by an
   * emitted zero-arg trampoline firing the undefined arm (a clean close
   * carries no error). serverSetCloseOverride is `wrapper.close = fn`:
   * the override MOVES in behind an emitted zero-arg wrapper (it invokes
   * the user function with the undefined-arm callback — tags are program
   * data), and server.close() consults it before closing. */
  | "net.serverCloseBind"
  | "net.serverSetCloseOverride"
  | "net.serverOnError"
  | "net.serverOnClose"
  | "net.serverOnConnection"
  /** 'secureConnection' — the TLS server's deferred 'connection' list
   * (handshake-completion timing); on a server without deferred
   * connections (a plain net server) the registration never fires,
   * exactly Node's split. */
  | "net.serverOnSecureConnection"
  | "net.connect"
  | "net.sockNew"
  /** connect with a validated autoSelectFamilyAttemptTimeout option (the
   * budget runs Node's validateInt32-from-1 ladder and is then inert —
   * the single dial has nothing to time). May-throw. */
  | "net.connectAttempt"
  /** createConnection({ port, host, timeout }) with a number timeout: Node's truthiness
   * (0 and NaN skip), the delay validates before the dial (may-throw). Args [port, host, ms]. */
  | "net.connectTimed"
  | "net.connectTimedCb"
  /** connect over a RUNTIME argument (a computed-key option bag, a value of
   * unknown type): Node's validation order, then the dial. May-throw. */
  | "net.connectDyn"
  | "net.sockConnectAny"
  | "net.connectCb"
  /** connect({ port, host, autoSelectFamily: true, lookup }) — the
   * caller-resolver dial (portless's createLoopbackConnection): args
   * [port, host, lookup]. The runtime creates the (connecting) socket
   * handle, invokes the lookup as Node does — lookup(hostname, options,
   * callback), options crossing as the dyn undefined — and the answer
   * closure (an emitter-synthesized per-shape thunk over a boxed socket,
   * the SNI-answer pattern) dials the answered addresses IN ORDER: each
   * connect failure tries the next, the LAST failure's message is the
   * socket's 'error' (Node's autoSelectFamily aggregate is a documented
   * divergence), and a lookup error surfaces as the deferred socket
   * 'error'. A synchronous throw INSIDE the lookup propagates out of the
   * connect call (may-throw seed). */
  | "net.connectLookup"
  | "net.sockWrite"
  | "net.sockWriteBytes"
  | "net.sockEnd"
  | "net.sockEndStr"
  | "net.sockEndBytes"
  /** write/end with a CHECKED-DYNAMIC chunk (an untyped JS payload into a
   * typed socket): the runtime dispatches STR/BYTES and throws Node's
   * ERR_INVALID_ARG_TYPE chunk TypeError on any other kind. */
  | "net.sockWriteDyn"
  | "net.sockEndDyn"
  | "net.sockDestroy"
  | "net.sockDestroyErr"
  | "net.sockPipe"
  /** socket.pipe(res) — raw socket chunks into a ServerResponse body
   * (the extended-CONNECT bridge leg): each chunk is a body write (the
   * response's own framing applies); source EOF end()s the response,
   * pipe's default. Borrows both. Never throws. */
  | "net.sockPipeRes"
  | "net.sockOnData"
  | "net.sockOnEnd"
  | "net.sockOnClose"
  | "net.sockOnError"
  | "net.sockOnConnect"
  /** node:dgram + node:dns (scr_dgram.c — linked, and
   * scr_dgram_install() emitted, only when one of these appears on the
   * IR; moduleUsesDgram is the switch — dns.lookup rides the same unit).
   * The net listener discipline verbatim: receivers borrowed, CALLBACKS
   * MOVE into the handle's registry and release at settlement, `on` vs
   * `once` is the trailing bool, registrations are void. bind/connect
   * bind NOW and defer 'listening'/'connect' to the next loop turn (the
   * net.listen story); their optional-host completions are ""
   * (bind → 0.0.0.0) and "127.0.0.1" (connect — udp4's Node default).
   * bind/connect/send/close/address THROW Node's state errors ("Socket
   * is already bound", "Already connected", "Not running") — may-throw
   * seeded. dgram.address returns the AddressInfo RECORD (the frontend
   * pins the {address, family, port} shape; the emitter builds it from
   * runtime parts). onMessage adapters are emitted per rinfo record
   * shape (the child.onExit precedent); onError reuses the child %Error
   * adapters. dns.lookup resolves via getaddrinfo AT CALL TIME and
   * defers the callback to the next turn (SEMANTICS.md documents the
   * blocking divergence); its per-union adapter builds the
   * `Error | null` first argument. */
  | "dgram.createSocket"
  | "dgram.bind"
  | "dgram.bindCb"
  | "dgram.connect"
  | "dgram.connectCb"
  | "dgram.sendStr"
  | "dgram.sendBytes"
  /** send(msg) on a CONNECTED socket -- the destination is the one
   * connect(2) installed, so there is no port/address argument. zapo's
   * WaSctpRelay.ts:663 spelling, and the only send its FNA relay path
   * uses. On an UNCONNECTED socket these throw ERR_SOCKET_BAD_PORT,
   * matching Node, which validates the absent port before anything
   * else. May-throw. */
  | "dgram.sendConnStr"
  | "dgram.sendConnBytes"
  /** send over dyn arguments (any of Node's argument shapes: offset/length
   * slices, buffer lists, callbacks, connected sockets): args [socket, 6 dyn
   * slots]; the runtime validates in Node's order and sends. May-throw. */
  | "dgram.sendDyn"
  /** The WebRTC peer-connection and data-channel surface. The
   * SYNCHRONOUS half only: construction, the state properties, the
   * channel properties and close. Nothing here touches the network,
   * so the transport states answer "new" honestly and every value is
   * the one node v25.9.0 running @roamhq/wrtc answers. May-throw is
   * NOT claimed: none of these can fail. */
  | "wrtc.newPeer"
  | "wrtc.pcSignalingState"
  | "wrtc.pcIceConnectionState"
  | "wrtc.pcIceGatheringState"
  | "wrtc.pcConnectionState"
  | "wrtc.pcClose"
  | "wrtc.pcCreateDataChannel"
  | "wrtc.dcLabel"
  | "wrtc.dcProtocol"
  | "wrtc.dcOrdered"
  | "wrtc.dcReadyState"
  | "wrtc.dcBinaryType"
  | "wrtc.dcBufferedAmount"
  | "wrtc.dcSetBinaryType"
  | "wrtc.dcClose"
  | "wrtc.pcCreateOffer"
  | "wrtc.pcSetLocalDesc"
  | "wrtc.pcSetRemoteDesc"
  | "wrtc.pcOnIceConnectionStateChange"
  | "wrtc.pcOnIceGatheringStateChange"
  | "wrtc.pcOnSignalingStateChange"
  | "wrtc.pcOnConnectionStateChange"
  | "wrtc.dcOnOpen"
  | "wrtc.dcOnClose"
  | "wrtc.dcOnError"
  | "wrtc.dcOnMessage"
  | "wrtc.dcSendStr"
  | "wrtc.dcSendBytes"
  | "dgram.address"
  | "dgram.close"
  | "dgram.closeCb"
  | "dgram.unref"
  | "dgram.ref"
  | "dgram.onMessage"
  | "dgram.onError"
  | "dgram.onListening"
  | "dgram.onClose"
  | "dgram.onConnect"
  | "dns.lookup"
  /** `dns.resolveSrv` / `dns.setServers` / `dns.getServers` as VALUES (scr_dgram.c): the runtime's own dyn function boxes, one immortal
   * closure each, so every spelling of the member is the same function and a call through the stored value runs the same native
   * resolver (a c-ares-shaped, non-blocking DNS client on the dgram poller). Never throw; calling the box may. */
  | "dns.resolveSrvFnValue"
  | "dns.setServersFnValue"
  | "dns.getServersFnValue"
  /** `dns.lookup` as a VALUE: the same getaddrinfo entry the call form uses, behind the runtime's function box. */
  | "dns.lookupFnValue"
  /** `dns.Resolver`, the constructible class value (scr_dgram.c): `new` goes through dyn.construct over it. */
  | "dns.resolverCtorFnValue"
  /** fs.stat(path, cb) (scr_async.c): the stat runs at the call; the typed
   * callback (err: Error | null, stats: Stats) fires on the next loop turn
   * through the emitted per-shape adapter. */
  | "fs.statCb"
  /** node:test (scr_test.c — linked only when one of these appears on
   * the IR; moduleUsesNodeTest is the switch, and the main epilogue asks
   * scr_test_exit_code() for the process's exit status). Strings are
   * BORROWED, callbacks MOVE. register/suite/hook attach to the runner
   * tree (register: name, mode 0|1|2 run/skip/todo, directive message ""
   * = none, cb or absent via registerEmpty, flags 1 async | 2 takes-ctx
   * | 4 only, "file:line:col"); suite runs its body AT registration
   * (Node's collection phase). sub is t.test — runs the subtest INLINE
   * on the runner fiber and returns the settled promise the await
   * consumes. ctxSkip/ctxTodo mark the running test; ctxDiagnostic
   * queues an ℹ line; ctxName reads t.name. Every registration keeps
   * the loop-run emitted (usesTimers) so the runner fiber drains. */
  | "test.register"
  | "test.registerEmpty"
  | "test.suite"
  | "test.hook"
  | "test.sub"
  | "test.subEmpty"
  | "test.ctxSkip"
  | "test.ctxTodo"
  | "test.ctxDiagnostic"
  | "test.ctxName"
  /** node:http, the server slice (scr_http.c over scr_net.c — linked
   * only when these appear on the IR; moduleUsesHttpServer is the
   * switch, and any http.* libCall also counts as net use so scr_net.c
   * links and installs). http.createServer's handler MOVES in and takes
   * the runtime adapters for its (req, res) / (req) / () shapes; req
   * body listeners follow the net.sockOnData story (bytes chunks, once
   * flags); reqHeader answers the interned `string | undefined` union
   * exactly like process.envGet; the res writers are borrowed-argument
   * voids with Node's framing decided in the runtime (Content-Length
   * for end-before-head, chunked after an explicit writeHead/write). */
  | "http.createServer"
  /** http.createServer() / http.Server() with no handler — the
   * on("request") route; createServerOpts is the (options[, listener])
   * overload's twin carrying the two lowered parser flags
   * (requireHostHeader: false is already this parser's behavior;
   * joinDuplicateHeaders joins repeated request-header reads ", "). */
  | "http.createServerEmpty"
  | "http.serverJoinDupHeaders"
  /** createServer({ headersTimeout, requestTimeout, connectionsCheckingInterval })
   * after construction: (server, requestTimeout, headersTimeout, interval, flags). */
  | "http.serverSetTimeouts"
  /** server.on("listening", cb) — the deferred listen-callback list. */
  | "net.serverOnListening"
  /** The ServerResponse member surface: statusCode/statusMessage reads
   * and assignments (Node's writable properties), the header CRUD trio
   * (getHeader answers `string | undefined` like reqHeader), and
   * end(cb)'s finish slot (resOnFinish registers, the end call follows —
   * the callback fires deferred, Node's 'finish' emit). writeHead's
   * statusMessage forms compose in interned helpers: resStatusMsgSet
   * then the ordinary writeHead entry. */
  | "http.resStatusGet"
  | "http.resStatusSet"
  | "http.resStatusMsgGet"
  | "http.resStatusMsgSet"
  | "http.resGetHeader"
  | "http.resHasHeader"
  | "http.resRemoveHeader"
  | "http.resOnFinish"
  | "http.reqUrl"
  | "http.reqMethod"
  | "http.reqHeader"
  | "http.reqOnData"
  | "http.reqOnEnd"
  | "http.resSetHeader"
  | "http.resWriteHead"
  | "http.resWriteHeadN"
  | "http.resWrite"
  | "http.resWriteBytes"
  | "http.resEnd"
  | "http.resEndStr"
  | "http.resEndBytes"
  /** The checked-dynamic chunk twins (the net.sockWriteDyn story). */
  | "http.resWriteDyn"
  | "http.resEndDyn"
  | "http.resHeadersSent"
  /** The server-surface member follow-ups: reqStatusCode answers the
   * interned `number | undefined` union (negative = the undefined arm —
   * a SERVER request, where Node's statusCode is undefined; every client
   * response carries a real status); reqSocket is the underlying
   * connection (+1, the same handle net.connect would give);
   * sockRemoteAddress answers `string | undefined` (NULL after the fd
   * closed, Node's destroyed-socket undefined; a dual-stack accept of an
   * IPv4 peer reads "::ffff:a.b.c.d" like Node). reqResume/reqDestroy and
   * the req error/close listener slots complete the IncomingMessage
   * surface portless's client responses use; resDestroy/resOnClose and
   * resWriteHeadPairs ([k0,v0,k1,v1,...] — the env.pairs helper's flat
   * shape) complete ServerResponse. sockSetTimeout arms the idle
   * EVFILT_TIMER ('timeout' fires after ms of inactivity, once per idle
   * period, never destroying the socket — Node's semantics). */
  | "http.reqStatusCode"
  | "http.reqSocket"
  | "http.reqResume"
  /** req.rawHeaders — [name, value, name, value, ...] in arrival order,
   * names in their ORIGINAL case (Node's shape); a fresh string[] per
   * read. reqStatusMessage answers the interned `string | undefined`
   * union — the reason phrase on client responses ("" when the status
   * line carried none), the undefined arm on server requests (the
   * statusCode split). sockDestroyed is socket.destroyed — true once the
   * fd is gone (destroy() or full close). */
  | "http.reqRawHeaders"
  | "http.reqStatusMessage"
  /** The `{ ...req.headers }` snapshot feed: [lowercased name, value,
   * ...] pairs in arrival order — the interned %headers.snapshot helper
   * builds the record over it, exactly the process.envPairs pattern. */
  | "http.reqHeaderPairs"
  | "net.sockDestroyed"
  /** socket.writable — the write half is open: no end() yet, no FIN sent,
   * fd alive (connecting sockets answer true; writes queue). Node's
   * stream flag. Borrows; never throws. */
  | "net.sockWritable"
  /** The 'upgrade' events, both sides (SEMANTICS.md — the WebSocket
   * proxying surface): serverOnUpgrade registers (req, socket, head)
   * listeners fired INSTEAD of 'request' for Connection: upgrade
   * requests (the parser steps aside; the socket is raw; `head` carries
   * bytes past the request head; no listener = the socket destroys,
   * Node's default). clientOnUpgrade is the client twin: a 101 response
   * fires (res, socket, head) INSTEAD of 'response'. */
  | "http.serverOnUpgrade"
  | "http.clientOnUpgrade"
  /** server.on("connect", ...) — HTTP CONNECT tunneling, the 'upgrade'
   * machinery's twin: (req, socket, head) fired INSTEAD of 'request' for
   * CONNECT-method requests (no listener = the socket destroys, Node's
   * default). The h2 compat server's 'connect' (portless's RFC 8441
   * handler) only ever sees the HTTP/1.1 arm under the allowHTTP1
   * lowering, so a listener whose second parameter is a UNION with a
   * netSocket arm takes the socket wrapped at that arm (an emitted
   * per-shape adapter — the tags are program data). */
  | "http.serverOnConnect"
  /** req.pipe(dest) — the IncomingMessage body streaming into a
   * ServerResponse (the proxy's response leg), a ClientRequest (the
   * request-body forward), or a raw socket (the upgrade-rejection leg);
   * chunk-for-chunk, natural end ends the destination (Node's pipe
   * default; no backpressure — divergence 54's stream model). */
  /** An IncomingMessage IN a `Readable` slot (`body: res`) — the value,
  * not a pipe. Node's IncomingMessage IS a Readable (one class, one
  * object); here httpReq and %Readable are different runtime structs, so
  * this is a CONVERSION and not the pointer reinterpret
  * streamDuplexWidensToWritable admits. The result is a native Readable
  * whose source is the body (scr_http_body.c), MEMOIZED on the request:
  * converting the same response twice answers the same stream, which is
  * the closest this representation gets to Node's one object. Never
  * throws; the result is +1. */
  | "http.reqBodyStream"
  | "http.reqPipeRes"
  | "http.reqPipeClient"
  | "http.reqPipeSock"
  | "http.reqDestroy"
  | "http.reqDestroyErr"
  | "http.reqDestroyDyn"
  | "http.reqOnError"
  | "http.reqOnClose"
  | "http.reqOnAborted"
  | "http.reqHttpVersion"
  | "http.reqHttpVersionMajor"
  | "http.reqHttpVersionMinor"
  | "http.reqAborted"
  | "http.reqComplete"
  | "http.resDestroy"
  | "http.resDestroyErr"
  | "http.resOnClose"
  | "http.resWriteHeadPairs"
  /** writeHead(status, headers) with a checked-dynamic headers value —
   * the runtime OBJ walk (string/number values; loud fences otherwise;
   * may throw). */
  | "http.resWriteHeadDyn"
  | "net.sockSetTimeout"
  | "net.sockSetTimeoutOn"
  /** setEncoding('utf8') — 'data' delivers strings inside the chunk-encoding window; other real encodings fence loudly, unknown names throw ERR_UNKNOWN_ENCODING (may throw). */
  | "net.sockSetEncoding"
  | "http.reqSetEncoding"
  | "net.sockOnTimeout"
  | "net.sockRemoteAddress"
  /** The paused-mode demux surface (portless's first-byte TLS peek:
   * once('readable') + read(1) + unshift + emit('connection')).
   * sockOnReadable registers a zero-param listener (a consumer: arrived
   * bytes buffer instead of flowing, and EOF announces too); sockRead
   * answers `Buffer | null` (exactly n buffered bytes, or null — Node's
   * less-than-n answer; n <= 0 drains everything); sockUnshift returns
   * bytes to the front of the stream; serverEmitConnection routes a
   * socket into another server's protocol layer (a TLS target's
   * 'connection' waits for its handshake). */
  | "net.sockOnReadable"
  | "net.sockRead"
  | "net.sockUnshift"
  /** Socket flow control and the compat surface: pause/resume (reads
   * gate off/on — kernel backpressure holds paused bytes; resume flows
   * and discards sans listeners) and setNoDelay answer the SOCKET (+1,
   * Node's chaining); destroySoon ends now and destroys once the FIN
   * flushed; bytesWritten counts accepted bytes; readable is true until
   * the read half ends. */
  | "net.sockPause"
  | "net.sockResume"
  | "net.sockSetNoDelay"
  | "net.sockOption"
  | "net.blockListNew"
  | "net.isBlockList"
  | "net.sockBlockList"
  | "net.serverBlockList"
  | "net.sockSetSide"
  | "net.sockConnect"
  | "net.sockConnectCb"
  | "net.sockSetKeepAlive"
  | "net.sockRef"
  | "net.sockUnref"
  | "net.sockDestroySoon"
  | "net.sockBytesWritten"
  | "net.serverRef"
  /** server.setTimeout(ms[, cb]) and server.timeout = ms (Node: stored, validated per accepted socket) / server.timeout reads. */
  | "net.serverSetTimeout"
  | "net.serverSetTimeoutOn"
  | "net.serverTimeoutGet"
  /** createServer({ keepAliveTimeout }) (validated at construction, may-throw), server.keepAliveTimeout = ms and reads. */
  | "http.serverKeepAlive"
  | "net.serverKeepAliveSet"
  | "net.serverKeepAliveGet"
  | "net.serverUnref"
  | "net.sockReadable"
  /** socket.on('finish', cb) / end(cb): fires once when the FIN goes out
   * (sweep-deferred, never the registering stack). */
  | "net.sockOnFinish"
  | "net.serverEmitConnection"
  /** node:http, the CLIENT slice (http.request/http.get over the net
   * client machinery): request/requestCb take (host, port, path, method,
   * timeoutMs, headerPairs, autoEnd[, responseCb]) — headerPairs is the
   * flat [k0,v0,...] array (empty for none), autoEnd true is http.get's
   * eager end(). The handle takes a kept connection or dials one (Node's
   * global agent; the wire carries Node's exact head: user headers, then
   * Host, Connection: keep-alive, and the framing header). The response delivered to responseCb /
   * 'response' listeners IS an httpReq (IncomingMessage), status and
   * headers parsed from the wire, body via reqOnData/reqOnEnd. Errors are
   * Node-shaped ('connect ECONNREFUSED ip:port', 'socket hang up') and
   * fire 'error' then 'close'; an unhandled 'error' exits 1 like every
   * net handle. clientWrite before end commits to chunked framing unless
   * the caller set content-length; clientEnd(data) before any write sends
   * Content-Length exactly like Node. */
  | "http.request"
  | "http.requestCb"
  /** new http.Agent(opts) / new https.Agent(opts): (secure, keepAlive,
   * keepAliveMsecs, maxSockets, maxFreeSockets, timeoutMs, port) — the
   * numeric options arrive < 0 for "unset" (Infinity/256/none; port
   * seeds the settable defaultPort, Node's option merge). Returns the
   * Agent as a checked-dynamic HANDLE (getName/destroy and the
   * sockets/requests/freeSockets counters dispatch through the dyn
   * handle ops). keepAlive: true THROWS the named construction fence —
   * socket POOLING is not modeled (one dial per request); maxSockets
   * accounting is real: over-limit requests defer their dial and queue.
   * MAY THROW. */
  | "http.agentNew"
  /** The agent-threaded request rows: the http.request/https.request
   * shape with a trailing `agent` dyn argument (an Agent handle, false —
   * the one-shot Connection: close dial — or null/undefined for the
   * default path). port < 0 means "no port option": the agent's settable
   * defaultPort, then the scheme's. MAY THROW (a non-Agent value is
   * Node's ERR_INVALID_ARG_TYPE). */
  | "http.requestAgent"
  | "http.requestAgentCb"
  | "https.requestAgent"
  | "https.requestAgentCb"
  /** The createConnection form (the proxy's own dialer): args are
   * (connCb, path, method, timeout, headers, autoEnd[, cb]) — connCb is
   * a `() => net.Socket` closure the runtime invokes ONCE, synchronously
   * (Node's onSocket timing); everything else matches http.request. The
   * Host header defaults to "localhost" — a headers.host entry wins
   * verbatim, the proxy shape. */
  | "http.requestConn"
  | "http.requestConnCb"
  /** node:tls + node:https (scr_tls.c over scr_net.c/scr_http.c, with
   * the vendored mbedTLS archive — linked only when one of these appears
   * on the IR; moduleUsesTls is the switch, and every tls/https libCall
   * also counts as net AND http use so both units link and install).
   * tls.createServer takes (cert, key[, handler]) — cert/key are PEM
   * strings or Buffers (the emitter passes data+len for either); the
   * handler is Node's 'secureConnection' (fires post-handshake with a
   * socket that behaves exactly like a net socket, the same adapters as
   * net.createServer). https.createServer is (cert, key, handler) with
   * the http request-handler adapters. https.request/requestCb extend
   * the http client row with (…, rejectUnauthorized: bool, ca: PEM
   * string/Buffer — "" for none) and default port 443; everything else
   * (write/end/destroy/events, the response surface) IS the http client
   * surface — the handles are the same kinds. */
  | "tls.createServer"
  | "tls.createServerCb"
  /** RUNTIME options records (the divergence-66 stance): the *Dyn
   * creators take a checked-dynamic (dyn) options value whose members
   * read at runtime — cert/key extract like the literal path, members
   * whose literal forms fence THROW the catchable fence at runtime, and
   * undocumented keys drop like Node drops them. tls.pemDyn is the
   * literal walk's runtime-valued cert/key extraction: (value, whatLit)
   * → PEM bytes (strings/Buffers/one-element arrays of those) or the
   * thrown fence. All of them may throw. */
  | "tls.pemDyn"
  | "tls.createServerDyn"
  | "tls.createServerDynCb"
  | "https.createServerDyn"
  | "https.createServerDynCb"
  /** tls.connect — the TLS client socket: (port, host, opts[, cb]) where
   * port -1 reads options.port, host "" reads options.host, and opts is
   * the runtime (dyn) options record (rejectUnauthorized/ca/servername
   * implemented; other documented members throw the runtime fence). The
   * callback fires post-handshake — Node's secureConnect timing. */
  | "tls.connect"
  | "tls.connectCb"
  /** The TLSSocket member surface on the socket kind: authorized (bool —
   * Node's verify verdict), authorizationError (the verify-failure CODE
   * STRING or null), the 'secureConnect' registration (a TLS socket's
   * conn list fires at establishment; plain sockets never fire it), and
   * the 'session' registration (fires once with the serialized session —
   * a Buffer; the received-ticket event). */
  | "tls.sockAuthorized"
  | "tls.sockAuthError"
  | "tls.sockSessionReused"
  | "tls.sockGetSession"
  | "tls.sockPeerCert"
  | "tls.sockOnSecureConnect"
  | "tls.sockOnSession"
  /** tls.createSecureContext({ cert, key }) — parses the PEM pair into an
   * opaque SecureContext handle (secureCtx kind) for SNI callbacks to
   * answer with; cert/key are PEM strings or Buffers like createServer's. */
  | "tls.createSecureContext"
  /** createSecureContext over a RUNTIME options record (the checked-
   * dynamic lane): Node's typed option validations first (the ciphers/
   * passphrase/engine/version/timeout/ticketKeys ladders), then the pem
   * walk — a validated { cert, key } bag builds the real context.
   * May-throw. */
  | "tls.createSecureContextDyn"
  /** tls.getCACertificates over a checked-dynamic argument (a JS value whose
   * type is known only at run time): validateString (ERR_INVALID_ARG_TYPE),
   * then the real per-type answer (ERR_INVALID_ARG_VALUE for an unknown
   * name). May-throw seed. */
  | "tlsca.getDyn"
  /** The CA-store introspection surface (scr_tls_ca.c — its own unit and
   * link gate, "tlsca." NOT "tls.", so a getCACertificates-only binary
   * never pulls mbedTLS): tlsca.get is tls.getCACertificates(type) — the
   * cached per-type string[] of PEM blocks (identity-stable across calls,
   * Node's caching; an unknown type throws Node's ERR_INVALID_ARG_VALUE
   * TypeError); tlsca.root is the tls.rootCertificates value read;
   * tlsca.set is tls.setDefaultCACertificates(certs) — replaces the
   * default set (deduped) and the anchors the TLS client verifies
   * against, throwing Node's ERR_CRYPTO_OPERATION_FAILED when no entry
   * carries a certificate block. */
  | "tlsca.get"
  | "tlsca.root"
  | "tlsca.set"
  | "tls.checkServerIdentity"
  | "https.createServer"
  | "https.createServerNoHandler"
  | "https.request"
  | "https.requestCb"
  /** request(options[, cb]) with options known only at run time: [options, secure, autoEnd[, cb]] (scr_http_agentlike.c). */
  | "http.requestOpts"
  | "http.requestOptsCb"
  | "http.requestAny"
  | "https.requestOpts"
  | "https.requestOptsCb"
  /** The URL-string first argument, the http.requestUrl row over TLS:
   * no options means Node's defaults (verification on, default trust
   * anchors), and a non-https scheme is ERR_INVALID_PROTOCOL. */
  | "https.requestUrl"
  | "https.requestUrlCb"
  /** The three-argument form over TLS: http.requestUrlOpts plus the
   * https extras the options record can carry (rejectUnauthorized, ca).
   * Args are (url, method, timeoutMs, headers, autoEnd, reject, ca). */
  | "https.requestUrlOpts"
  | "https.requestUrlOptsCb"
  /** The agent-threaded URL form over TLS (http.requestUrlAgent's twin). */
  | "https.requestUrlAgent"
  | "https.requestUrlAgentCb"
  /** A call through a `const requestFn = tls ? https.request :
   * http.request` binding — the module-function-as-value ternary between
   * the two known clients: the https.request row with a leading `secure`
   * bool that picks the dial at RUNTIME (true = the TLS client, exactly
   * https.request; false = the plain client, exactly http.request —
   * rejectUnauthorized/ca ignored there like Node ignores TLS options on
   * http.request). The "https." prefix keeps the TLS unit linked. */
  | "https.requestFn"
  | "https.requestFnCb"
  /** node:http2, the compatibility slice (SEMANTICS.md divergence 57):
   * createSecureServer is the https server WITHOUT an eager handler —
   * the same scr_https_create_server with a NULL closure (ALPN
   * advertises http/1.1 only; every connection serves HTTP/1.1).
   * serverOnRequest installs 'request' listeners after creation (the
   * http adapters pick the (req, res)/(req)/() shape; a once flag rides
   * along; on a server with no HTTP parser the registration is dead
   * weight, like Node's never-fired 'request' on a net server).
   * serverOnSessionError evaluates and releases its callback — no h2
   * session ever exists, so the event NEVER fires. */
  | "http2.createSecureServer"
  /** createSecureServer(options, handler) — the eager COMPAT handler as
   * the first 'request' listener (Node's exact route), on both literal
   * flavors: Req is the allowHTTP1 server (scr_https_create_server with
   * the closure — HTTP/1.1 req/res handles), H2Req the ALPN=h2 server
   * (the compat handles over h2 streams — scr_http2.c's layer). Args are
   * (cert, key, cb). */
  | "http2.createSecureServerReq"
  | "http2.createSecureServerH2Req"
  /** createSecureServer with a RUNTIME options record (the divergence-66
   * stance): allowHTTP1/cert/key read at runtime — allowHTTP1 picks the
   * flavor, the TLS server walk fences its out-of-bounds members with
   * the catchable runtime fence, and h2 session-tuning keys drop exactly
   * like the literal walk ignores them. May throw. The Cb form carries
   * the eager compat handler. */
  | "http2.createSecureServerDyn"
  | "http2.createSecureServerDynCb"
  /** createSecureServer with an SNI callback: args are (cert, key, sniCb)
   * where sniCb is the JS SNICallback — a `(servername, cb) => void`
   * closure, or the `SNICallback | undefined` union from the conditional-
   * spread spelling (`...(x ? { SNICallback: x } : {})`; the emitter
   * unwraps the union — the undefined arm means "no callback", exactly
   * the no-SNI server). The runtime parses each connection's ClientHello
   * for the server_name extension BEFORE the TLS handshake begins, calls
   * the callback with (servername, answer-closure), and resumes the
   * handshake when the answer arrives — cb(err) tears the socket down
   * silently (Node's 'tlsClientError' default), cb(null, ctx) serves
   * ctx's cert/key, cb(null, undefined) serves the default pair. */
  | "http2.createSecureServerSni"
  /** The REAL h2-over-TLS server (createSecureServer WITHOUT allowHTTP1):
   * scr_http2_create_secure_server — the h2c session machinery behind an
   * mbedTLS handshake whose ALPN advertises h2 alone (an http/1.1-only
   * client fails the handshake with no_application_protocol, Node's
   * h2-only split). args are (cert, key) — PEM strings or Buffers. */
  | "http2.createSecureServerH2"
  | "http.serverOnRequest"
  | "http2.serverOnSessionError"
  /** The guarded h2-only stream call (`req.stream?.on(...)`): stream is
   * undefined on every connection the allowHTTP1 lowering accepts, so
   * the optional chain short-circuits — a VOID no-op the emitter drops
   * (statement position enforced by the frontend). */
  | "http2.streamNoop"
  /** The UNGUARDED h2-only stream call (`req.stream.on(...)`): stream is
   * undefined on every connection the allowHTTP1 lowering accepts — and
   * on every HTTP/1.1 connection of Node's own allowHTTP1 server — so the
   * call IS Node's member read on undefined: throws the exact catchable
   * TypeError ("Cannot read properties of undefined (reading 'on')").
   * One arg: the read member's name (a string literal). Never returns. */
  | "http2.streamUndefCall"
  /** node:http2, the REAL h2c surface (scr_http2.c — frame codec + HPACK
   * over the net loop; the design note atop that file has the story).
   * Sessions and streams are first-class handle kinds; 'stream'/'response'
   * payloads cross as flat [name, value, ...] pairs arrays and an EMITTED
   * adapter closure builds the program-side headers record (the response
   * :status rides separately as a number). */
  | "http2.createServer"
  | "http2.createServerReq"
  | "http2.serverOnStream"
  | "http2.serverOnSession"
  /** connect(authority[, listener]) — h2c prior knowledge; the listener
   * closure (if any) is the 'connect' once-listener. */
  | "http2.connect"
  | "http2.connectCb"
  /** session.request(pairs?, endStream) — endStream is a tri-state f64:
   * -1 the method's payload-meaningless default, 0/1 explicit. */
  | "http2.sessionRequest"
  | "http2.sessionClose"
  | "http2.sessionCloseCb"
  | "http2.sessionDestroy"
  | "http2.sessionOnClose"
  | "http2.sessionOnError"
  | "http2.sessionOnConnect"
  | "http2.sessionOnStream"
  | "http2.sessionOnGoaway"
  | "http2.sessionSettings0"
  | "http2.sessionSettings"
  | "http2.sessionSettingsDynCb"
  | "http2.sessionSettingsCb0"
  | "http2.sessionOnSettingsDyn"
  | "http2.sessionOnSettings0"
  | "http2.sessionSettingsGet"
  | "http2.sessionPendingSettingsAck"
  | "http2.getDefaultSettings"
  | "http2.sessionClosed"
  | "http2.sessionDestroyed"
  | "http2.sessionEncrypted"
  | "http2.sessionType"
  | "http2.sessionAlpn"
  | "http2.sessionSocket"
  /** stream.respond(pairs?, endStream) — the server answer. */
  | "http2.streamRespond"
  | "http2.streamWrite"
  | "http2.streamWriteBytes"
  | "http2.streamEnd"
  | "http2.streamEndStr"
  | "http2.streamEndBytes"
  | "http2.streamClose"
  | "http2.streamCloseCb"
  | "http2.streamDestroy"
  | "http2.streamSetEncoding"
  | "http2.streamSetEncodingRet"
  | "http2.streamResume"
  | "http2.streamPause"
  | "http2.streamOnData"
  | "http2.streamOnEnd"
  | "http2.streamOnClose"
  | "http2.streamOnAborted"
  | "http2.streamOnError"
  | "http2.streamOnResponse"
  | "http2.streamId"
  | "http2.streamRstCode"
  | "http2.streamDestroyed"
  | "http2.streamClosed"
  | "http2.streamAborted"
  | "http2.streamPending"
  | "http2.streamSession"
  /** socket.encrypted — `boolean | undefined`: the true arm iff the
   * socket carries a TLS transport (Node types `encrypted: true` on
   * TLSSocket; plain sockets answer undefined — the proxy.ts isEncrypted
   * idiom reads it through a cast). */
  | "net.sockEncrypted"
  | "http.clientWrite"
  | "http.clientWriteBytes"
  | "http.clientEnd"
  | "http.clientEndStr"
  | "http.clientEndBytes"
  /** The checked-dynamic chunk twins (the net.sockWriteDyn story). */
  | "http.clientWriteDyn"
  | "http.clientEndDyn"
  /** request/get with a URL-STRING first argument: the runtime parses it
   * (WHATWG) and dials — throws catchably on an unparsable input or a
   * non-http scheme. */
  | "http.requestUrl"
  | "http.requestUrlCb"
  /** Node's THREE-argument `request(url, options, callback)` (and its
   * two-argument `request(url, options)` sibling): the URL supplies
   * host/port/path exactly as http.requestUrl does, and the options
   * record supplies method/timeout/headers — Node merges the options
   * OVER the URL's parts, and the keys that would OVERRIDE a URL part
   * (host/hostname/port/path) fence at the call rather than lower to a
   * silent half-merge. Args are (url, method, timeoutMs, headers,
   * autoEnd[, cb]). MAY THROW, exactly http.requestUrl's parse. */
  | "http.requestUrlOpts"
  | "http.requestUrlOptsCb"
  /** The three-argument form threading an AGENT: requestUrlOpts plus
   * the agent dyn, which is where the getName-keyed maxSockets
   * accounting lives. The URL row and the agent rows disagreed about
   * one thing only — where host/port/path come from — so this is that
   * parse feeding request_agent_ex. A PORTLESS url passes the -1
   * sentinel on, because Node's merge lets agent.defaultPort decide
   * exactly when the authority wrote no port. MAY THROW (the parse). */
  | "http.requestUrlAgent"
  | "http.requestUrlAgentCb"
  /** The `signal` option: an AbortSignal wired into a request that has
   * just been constructed, answering that SAME handle (+1). A pass
   * through rather than a wider row on each of the nine request rows —
   * options / URL / URL+options / agent / createConnection / the requestFn
   * binding, each with and without a callback — because the signal is the
   * one option that configures the handle rather than the wire, and Node
   * itself applies it after the ClientRequest exists. The signal argument
   * evaluates FIRST (arg 0), which keeps the whole options record
   * evaluating before the request is made, exactly as Node's caller does.
   * Never throws: an already-aborted signal tears the request down, and
   * that error is delivered through the queue like every other one. */
  | "http.clientSignal"
  /** An agent that is not the runtime's Agent handle (an object with
   * addRequest), passed to http.request: answers the same value and installs
   * scr_http_agentlike.c's dispatch. */
  | "http.agentLike"
  | "http.clientEvents"
  /** req.on('socket', cb) and req.onSocket(socket). */
  | "http.clientOnSocket"
  | "http.clientAssignSocket"
  | "http.clientDestroy"
  | "http.clientDestroyErr"
  | "http.clientDestroyDyn"
  | "http.clientPipeFrom"
  | "http.clientDestroyed"
  | "http.clientReusedSocket"
  | "http.clientOnResponse"
  | "http.clientOnError"
  | "http.clientOnTimeout"
  /** setTimeout(ms) / setTimeout(ms, cb) on a ClientRequest, IncomingMessage or ServerResponse
   * (Node's delegations): the delay validates in the runtime (may-throw); the On forms take the callback
   * (moves). Each answers the receiver. */
  | "http.clientSetTimeout"
  | "http.clientSetTimeoutOn"
  | "http.reqSetTimeout"
  | "http.reqSetTimeoutOn"
  | "http.resSetTimeout"
  | "http.resSetTimeoutOn"
  | "http.clientOnClose"
  /** fs/promises (scr_lib.c over scr_async.c's settled minting): the SAME
   * sync syscalls, wrapped in an ALREADY-SETTLED promise — failure
   * REJECTS (catchable at the await) instead of throwing, so none of
   * these are in the may-throw seed. readFile is utf8-fenced like
   * readFileSync. The non-interleaving divergence is documented in
   * SEMANTICS.md. */
  /** node:crypto, the string-producing slice: randomUUID (never throws)
   * and the COMPOSED randomBytes(n).toString("hex"|"base64") — one
   * libCall, the Buffer never escapes (bare randomBytes is fenced).
   * randomBytesToString THROWS Node's RangeError on out-of-range sizes. */
  | "crypto.randomUUID"
  | "crypto.randomBytesToString"
  /** crypto.timingSafeEqual(a, b): constant-time equality over the two
   * values' BYTES (element widths folded — Node's contract is byte
   * length). THROWS the ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH RangeError
   * when the byte lengths differ; that is a specified behaviour of the
   * call and NOT a refusal, so the member is in the may-throw seed and
   * answers a plain bool otherwise. Borrowed args. */
  | "crypto.timingSafeEqual"
  /** crypto.randomFill(buf, offset, size, cb) — the fill, plus a DEFERRED
   * call. args are (bytes, offset, size, sizeGiven, thunk). The thunk is a
   * ZERO-argument closure that already captured the callback and the
   * (err, buf) arguments it will be called with (deferredCallThunk), so a
   * deferral queue's one-closure entry carries the whole call and the
   * arguments' ownership is the closure's. `sizeGiven` false means the
   * call omitted the size and the fill runs to the end — no numeric
   * sentinel can say that, because every candidate is a value Node
   * rejects with an error this would then stop reporting. The thunk MOVES
   * into the libCall. THROWS Node's ERR_OUT_OF_RANGE ladder for
   * offset/size, releasing the thunk on the way out. */
  | "crypto.randomFillDeferred"
  /** The COMPOSED hash chain createHash(alg).update(data).digest(enc)
   * fused into one call — the Hash handle never materializes. Args are
   * (alg, data, enc); alg is "sha256" | "sha1" and enc "hex" | "base64",
   * both compile-time literals (frontend-fenced). Strings hash their
   * UTF-8 bytes (Node's default input encoding); the bytes form hashes a
   * Buffer/typed array's bytes. Pure; never throw. */
  | "crypto.hashDigestStr"
  | "crypto.hashDigestBytes"
  /** The bare `.digest()` (no encoding): the raw digest as a u8 Buffer
   * (+1), rather than the hex/base64 string the encoded forms give. */
  | "crypto.hashDigestStrRaw"
  | "crypto.hashDigestBytesRaw"
  | "crypto.updateStrEnc"
  | "crypto.updateBytesEnc"
  | "crypto.inputBytesEnc"
  /** The MATERIALIZED Hash handle (ScrHash, +1): `createHash(alg)` on its
   * own, then update/digest as ordinary methods. The four fused calls
   * above stay — a chain the compiler can see whole never allocates a
   * handle. `hashUpdate*` answer the SAME handle Node's update returns
   * (+1 for the chained value); `hashDigestRaw` answers the raw u8 Buffer
   * and `hashDigestEnc` the hex/base64 string. */
  | "crypto.createHash"
  | "crypto.hashUpdateStr"
  | "crypto.hashUpdateBytes"
  | "crypto.hashDigestRaw"
  | "crypto.hashDigestEnc"
  /** The Hmac handle (ScrHmac, +1): the same five calls with a key beside
   * the message. The key is copied at construction and wiped on the last
   * release. */
  | "crypto.createHmacBytes"
  | "crypto.createHmacStr"
  /** ...and keyed by a secret KeyObject. An ASYMMETRIC KeyObject reaches
   * the same call — @types/node has one spelling for both — and the
   * runtime refuses it, as Node does. */
  | "crypto.createHmacKey"
  /** The AES-256 Cipher/Decipher handle (ScrCipher, +1). Two
   * constructors per direction — a Buffer key and a secret KeyObject —
   * because @types/node's `BinaryLike | KeyObject` is a union and the
   * two arms need different runtime entry points. update/final answer
   * Buffers with Node's own CHUNKING; setAAD/setAuthTag answer the
   * handle (Node returns `this`). */
  | "cipher.newBytes"
  | "cipher.newKey"
  | "decipher.newBytes"
  | "decipher.newKey"
  | "cipher.update"
  | "cipher.final"
  | "cipher.setAAD"
  | "cipher.getAuthTag"
  | "decipher.update"
  | "decipher.final"
  | "decipher.setAAD"
  | "decipher.setAuthTag"
  | "crypto.hmacUpdateStr"
  | "crypto.hmacUpdateBytes"
  | "crypto.hmacDigestRaw"
  | "crypto.hmacDigestEnc"
  /** crypto.randomBytes(n) → a real u8 Buffer (+1). THROWS Node's
   * RangeError on out-of-range sizes, exactly like the composed
   * randomBytesToString (which keeps its one-libCall lowering — the two
   * coexist: the composed form never materializes the Buffer). */
  | "crypto.randomBytes"
  /** crypto.randomFillSync(buf, offset, size): the CSPRNG fill of a caller-owned Uint8Array/Buffer, answering it
   * (+1). args[3] says whether size was written; an omitted size fills to the end. */
  | "crypto.randomFillSync"
  /** The same over an untyped target (scr_crypto_random_fill_dyn): args[0] is dyn, the answer is that same value. */
  | "crypto.randomFillSyncDyn"
  /** crypto.getRandomValues(a) on a STATIC integer typed array (the lowering of `crypto.getRandomValues(a)` in a
   * TypeScript source, and the JavaScript call over a typed array): the runtime fills `a` from the CSPRNG and answers
   * the SAME array (Node identity). Node's checks run in the runtime (TypeMismatchError for non-integer element
   * types, QuotaExceededError past 65,536 bytes). Result type = argument type. */
  | "crypto.getRandomValues"
  /** crypto.randomInt(min, max): a uniform integer in [min, max) by
   * rejection sampling. Throws Node's range errors (safe-integer bounds,
   * max > min, a range at or under 2^48). */
  | "crypto.randomInt"
  /** util.promisify(randomInt): the same draw behind an ALREADY SETTLED
   * promise (the fs/promises stance). A range error REJECTS. */
  | "crypto.randomIntAsync"
  /** util.promisify(randomBytes): the draw behind a settled promise. */
  | "crypto.randomBytesAsync"
  /** PBKDF2-HMAC-SHA256 (RFC 8018). Throws Node's range errors on a bad
   * iteration count or key length; the Async twin rejects instead. */
  | "crypto.pbkdf2Sha256"
  | "crypto.pbkdf2Sha256Async"
  /** HKDF-HMAC-SHA256 (RFC 5869) — extract then expand, over the same
   * one-shot HMAC. The result is bytes<buf>, the OPAQUE flavor, because
   * that is the ArrayBuffer Node answers; its consumer is the view a
   * Uint8Array constructor takes. Throws Node's length ladder. */
  | "crypto.hkdfSha256"
  /** The Buffer statics with fixed (always-u8) signatures. fromStr is
   * `Buffer.from(string, enc)` — the frontend completes an omitted
   * encoding to "utf8" and fences non-literal/unsupported ones; hex and
   * base64 decode Node-leniently, so it never throws. concat takes ONE
   * bytes<u8>[] arg (the list) and returns a fresh copy. `Buffer.from(u8)`
   * and `Buffer.alloc(n)` need no libFn — they lower to bytesNew. */
  | "buffer.fromStr"
  /** `Buffer.from(x)` over a checked-dynamic x (scr_json.c): UTF-8 for a string,
   * a copy for bytes / ArrayBuffer, a ToUint8 pack for an array, Node's
   * ERR_INVALID_ARG_TYPE otherwise. Borrowed dyn in, +1 u8 bytes out. May throw. */
  | "buffer.fromDyn"
  | "buffer.byteLenDyn"
  | "buffer.isEncodingDyn"
  /** A checked-dynamic Hash/Hmac update input (scr_json.c): UTF-8 bytes for a
   * string, the bytes of a typed array, Node's ERR_INVALID_ARG_TYPE otherwise.
   * Borrowed dyn in, +1 u8 bytes out. May throw. */
  | "crypto.inputBytes"
  /** A checked-dynamic Buffer/Uint8Array argument (`buf.copy(target)`): the same
   * payload +1 when it is a Uint8Array, ERR_INVALID_ARG_TYPE naming the string
   * argument otherwise. May throw. */
  | "bytes.argChk"
  | "text.decodeDyn"
  | "text.destDyn"
  | "buffer.concat"
  /** Buffer.byteLength(string, enc) — enc a NORMALIZED literal like
   * fromStr's — and Buffer.isEncoding(name) over a runtime string
   * (case-insensitive against Node's alias set). Pure; never throw. */
  | "buffer.byteLenStr"
  | "buffer.isEncoding"
  /** Buffer.concat(list, totalLength): the concatenation truncated or
   * zero-padded to the total. THROWS Node's 'length' RangeError on a
   * negative/non-integer total (may-throw seed). */
  | "buffer.concatLen"
  /** Buffer.concat over a checked-dynamic list: Node's list and list[i]
   * ERR_INVALID_ARG_TYPE ladder, then the static concatenation (concatDynLen
   * adds the totalLength truncate or zero-pad). Borrows; may throw. */
  | "buffer.concatDyn"
  /** A dyn iterable spread into an any[] literal: its pack elements as dyn boxes. May throw (not iterable). */
  | "array.fromDynIter"
  /** An any[] as the f64[] of its ToNumber values (a copy): a fromCharCode.apply argument list. May throw. */
  | "array.toF64Dyn"
  /** sort() / toSorted() with no comparator over a dyn-element array: the
   * ToString order (UTF-16), undefined last, stable. Borrows; +1 (the
   * receiver itself for sort). May throw (a toString). */
  | "array.sortDyn"
  | "array.toSortedDyn"
  | "buffer.concatDynLen"
  /** `new DataView(buffer, off?, len?)` / `new Uint8Array(buffer, off?,
   * len?)` over a checked-dynamic first argument (the ArrayBuffer box an
   * untyped `x.buffer` answers): scr_dyn_dataview_new / scr_dyn_u8view_new.
   * Args [buffer, byteOffset, length] as dyn (undefined for omitted); borrows;
   * +1 view or Node's TypeError/RangeError (may-throw seed). */
  | "dyn.dataViewNew"
  | "dyn.u8ViewNew"
  /** The checked-dynamic compare/equals validators (scr_bytes_io.c) —
   * the lowered form when an argument is NOT statically bytes<u8> (the
   * invalid-input probes; a dyn from an untyped JS helper): Node's own
   * argument ladders run at runtime — ERR_INVALID_ARG_TYPE with the
   * API's argument name ("buf1"/"buf2", "otherBuffer", "target"; offsets
   * "of type number"), validateOffset's ERR_OUT_OF_RANGE for bad
   * numbers, undefined offsets taking their Node defaults — and a
   * well-typed value still computes the real answer. All args borrowed
   * dyn; compareChk's four offset slots pass the undefined dyn when
   * syntactically absent. May-throw seeds. */
  | "buffer.compareChk"
  | "bytes.equalsChk"
  | "bytes.compareChk"
  /** The BUFFER-NESS of a bytes value, carried by the value itself.
   *
   * ONE ScrBytes representation serves Uint8Array AND Buffer (types.ts:
   * "Node's Buffer IS a Uint8Array subclass -- ONE runtime
   * representation"), which is what makes every Buffer assignable to
   * every Uint8Array slot for free. The price is that `x.constructor` --
   * the one question that SEPARATES the two, where `instanceof
   * Uint8Array` merely joins them -- has no static answer: the checker
   * type of the SLOT says Uint8Array while the value in it is a Buffer,
   * and folding from the slot answers TRUE where Node answers false.
   * Measured, not assumed: a `createHash().digest()` through a
   * Uint8Array-typed parameter.
   *
   * So the answer rides the VALUE. markBuffer/markPlain stamp a freshly
   * constructed bytes value with the flavor its Node spelling produces
   * (Buffer.alloc vs new Uint8Array over the SAME scr_bytes_new);
   * isBuffer reads it. Both marks answer THE SAME value -- no copy --
   * retained, because that is the libFn convention (borrowed argument,
   * owned result: the emitter releases the argument temp and keeps the
   * result). They belong ONLY on a fresh construction: stamping an
   * aliased value would rewrite a flavor its other holders can see.
   *
   * A bytes value nobody has classified stays UNKNOWN, and isBuffer
   * THROWS on it (may-throw seed) naming the read site. That is
   * deliberate and it is the whole safety argument: the failure mode of
   * a missed producer is a LOUD fence at the read, never a silent wrong
   * answer -- the exact failure mode that got the static fold reverted. */
  | "bytes.markBuffer"
  | "bytes.markPlain"
  | "bytes.isBuffer"
  /** The length of an all-ASCII string, 0 for any other (str-ascii-span.ts). Borrows, never throws. */
  | "str.asciiSpan"
  /** copy-ascii-loop.ts: copy an ASCII range into a Uint8Array and answer true, or answer false having written nothing. Borrows, never throws. */
  | "bytes.copyAsciiLoop"
  /** skip-equal-loop.ts: the first counter value of a byte comparison loop that has something to do. Borrows, never throws. */
  | "bytes.skipEqual"
  /** Whether a bytes value takes the native method directly: no own named property, and the flavor the second argument names (0 any
   * typed array, 1 plain, 2 Buffer). Borrows, never throws. */
  | "bytes.takesNative"
  /** `buf.toString(enc, start, end)` with a run-time encoding string and numeric bounds: args [bytes, string, f64, f64].
   * Borrows. May throw ERR_UNKNOWN_ENCODING. */
  | "bytes.toStringEnc"
  /** Buffer.isBuffer over a checked-dynamic value: false for every kind but
   * a bytes box, whose flavor stamp answers (borrows; throws only for an
   * unclassified producer, like bytes.isBuffer). */
  | "dyn.isBuffer"
  /** The THIRD u8 spelling, and the one `instanceof` needs.
   *
   * DataView maps to bytes<u8> (types.ts: "the ONE view kind") so a view
   * aliases its owner's storage for free. That erased the only question
   * `instanceof Uint8Array` still had to answer over a u8 value -- a
   * DataView is NOT a Uint8Array, and Node says false -- and the answer
   * came back TRUE with no diagnostic and exit 0, in the default static
   * lane with no flags. Measured across 1,056 (value, slot shape,
   * constructor) cells: it was the ONLY silently wrong cell in the whole
   * typed-array lattice, and it was wrong in all five slot shapes
   * (estado-viewtype.md).
   *
   * markDataView stamps a freshly constructed view, on the markBuffer/
   * markPlain footing exactly (borrowed argument, owned result, fresh
   * constructions only). isDataView reads it and, unlike isBuffer, never
   * throws on an UNCLASSIFIED value: this flavor has exactly ONE
   * producer, so "nobody stamped it" IS the answer "not a DataView" --
   * where isBuffer's two answers both have producers and neither is the
   * default. That is what lets `instanceof Uint8Array` keep answering
   * for the unstamped values it already answered for. */
  | "bytes.markDataView"
  | "bytes.isDataView"
  /** `x.constructor === Uint8Array` -- the POSITIVE half of the flavor
   * read, and its own libFn because the question became three-way.
   *
   * It used to be spelled `!bytes.isBuffer`, which was exact while u8
   * meant Uint8Array-or-Buffer. It stopped being exact the moment
   * DataView acquired a flavor: `!isBuffer` answers TRUE for a DataView,
   * where Node answers false. May-throw, exactly like isBuffer and for
   * the same reason -- an UNCLASSIFIED value has no honest answer. */
  | "bytes.isPlainU8"
  /** The deprecated `new Buffer(number, 'enc')` string-arm rejection:
   * always throws Node's ERR_INVALID_ARG_TYPE ("The \"string\" argument
   * must be of type string. Received ..."). Borrowed dyn; may-throw. */
  | "buffer.newStringFail"
  /** fs._toUnixTimestamp(time) over a dyn value: numeric strings and
   * finite numbers coerce (negatives answer now/1000, Node's shape);
   * everything else throws Node's ERR_INVALID_ARG_TYPE. May-throw. */
  | "fs.toUnixTimestamp"
  /** The fs argument-validation ladders (checked-dynamic lane) whose valid
   * path is a REAL operation: each Chk replicates its API's Node-order
   * validation over dyn values (Node's exact typed errors —
   * ERR_INVALID_ARG_TYPE/VALUE, ERR_OUT_OF_RANGE) and then runs it (exists'
   * callback contract; the lchmod sync/promise pair — macOS lchmod(2);
   * non-APPLE answers Node's not-a-function / ERR_METHOD_NOT_IMPLEMENTED
   * shapes). May-throw seeds, all of them. */
  | "fs.existsChk"
  /** The callback fs forms and mkdtempSync's option form over dyn arguments
   * (lib/fs.js argument order; the operation runs one loop turn later for
   * the callback forms): readFile(path, opts, cb), mkdtemp(prefix, opts, cb),
   * read(fd, buf, a2, a3, a4, a5, argc), lchmod(path, mode, cb) — all answer
   * the dyn undefined — and mkdtempSync(prefix, opts) answering the path in
   * the requested encoding. May-throw seeds. */
  | "fs.readFileCb"
  | "fs.writeFileCb"
  | "fs.writeFileOpts"
  | "fsp.writeFileOpts"
  | "fs.appendFileCb"
  | "fs.mkdirCb"
  | "fs.unlinkCb"
  | "fs.renameCb"
  | "fs.openCb"
  | "fs.closeCb"
  | "fs.writeCb"
  | "fs.chmodCb"
  | "fs.mkdtempCb"
  /** `fs.readdir(path, options?, cb)`, callback boxed dyn: the runtime ladder validates in lib/fs.js order and calls back (err, names | Buffers | Dirents) one loop turn later. */
  | "fs.readdirCb"
  /** `fs.readdirSync(path, options)` over the checked-dynamic option forms (encoding, recursive, withFileTypes): the same ladder and listing, synchronous. */
  | "fs.readdirDyn"
  | "fs.mkdtempSyncOpts"
  | "fs.readCb"
  | "fs.lchmodCb"
  | "fs.lchmodSyncChk"
  | "fsp.lchmodChk"
  /** fs/promises.readdir(path, options): the checked-dynamic option ladder (scr_fs_readdir_dyn) behind a settled promise of the dyn listing. */
  | "fsp.readdirDyn"
  /** The compiler-resolved ERR_INVALID_ARG_TYPE throw with a RUNTIME-
   * rendered Received tail: args [argname, "of type ..." clause, the
   * offending dyn value]. ALWAYS THROWS; polymorphic result (the
   * error.nodeThrow pattern). May-throw seed. */
  | "error.argTypeThrow"
  /** The property flavor of argTypeThrow ("The \"options.x\" property
   * must be ..."): the option-bag ladders' provably-invalid arms. ALWAYS
   * THROWS; polymorphic result. May-throw seed. */
  | "error.propTypeThrow"
  /** The checked-dynamic max-listeners ladders: setMaxChk is the
   * instance form over a dyn n (non-numbers ERR_INVALID_ARG_TYPE,
   * negatives/NaN ERR_OUT_OF_RANGE; +1 receiver back — chaining);
   * setDefaultMaxChk is the static/property form, its second argument
   * naming the message slot ("setMaxListeners" for the static call,
   * "defaultMaxListeners" for the module-property assignment). */
  | "emitter.setMaxChk"
  | "emitter.setDefaultMaxChk"
  /** The Buffer forms of the fs quartet: readFileSync(path) with NO
   * encoding → bytes<u8> (+1), writeFileSync(path, bytes), and the
   * fs/promises readFile(path) no-encoding form (an already-settled
   * promise, rejecting on failure like the other fsp members). The sync
   * pair THROWS catchably on failure exactly like the utf8 forms. */
  | "fs.readFileSyncBytes"
  | "fs.writeFileSyncBytes"
  | "fsp.readFileBytes"
  /** node:zlib (scr_zlib.c — cc.ts compiles/links it ONLY when these
   * appear on the IR, the regex/libcurl gating precedent): deflateSync/
   * inflateSync over u8 bytes with Node's default options. deflate never
   * throws (OOM aborts); inflate of corrupt input THROWS Node's error
   * catchably. */
  | "zlib.deflateSync"
  | "zlib.syncDyn"
  | "zlib.cbDyn"
  | "zlib.inflateSync"
  /** The gzip-container twins over the same codec — gunzip demands the
   * gzip header, unzip auto-detects zlib vs gzip (Node's unzip), and both
   * throw catchably on input the header check rejects. */
  | "zlib.gzipSync"
  | "zlib.gunzipSync"
  | "zlib.unzipSync"
  /** The promisified twins (util.promisify(deflate) / (unzip)): the codec
   * runs synchronously and answers an ALREADY SETTLED promise — the
   * fs/promises stance (divergence 23). */
  | "zlib.deflateAsync"
  /** util.promisify(deflate) called WITH `{ level }`: the level reaches the
   * codec, because it changes the compressed bytes. */
  | "zlib.deflateAsyncLevel"
  | "zlib.unzipAsync"
  /** The RAW twins: headerless DEFLATE, for framing layers that carry
   * their own length and checksum. */
  | "zlib.deflateRawSync"
  | "zlib.inflateRawSync"
  | "zlib.deflateRawAsync"
  | "zlib.inflateRawAsync"
  /** node:zlib's STREAMING decompressors (scr_zlib_stream.c — its own
   * unit, gated on these four, because it bridges zlib to scr_stream.c
   * and a gunzipSync-only program must not owe the linker the stream
   * engine). Each answers a `%Transform` owning a z_stream that survives
   * between writes, so a member split across chunk boundaries inflates
   * with a 16 KiB peak instead of a whole-payload one. Errors reach the
   * consumer as a stream 'error', never a throw — the streaming
   * counterpart of the one-shot forms' catchable throw. */
  | "zlib.createInflate"
  | "zlib.createInflateRaw"
  | "zlib.createGunzip"
  | "zlib.createUnzip"
  // Any zlib stream with Node's options object (mode, options), and the members ZlibBase adds to a Transform.
  | "zlib.createStream"
  | "zlib.flush"
  | "zlib.flushCb"
  | "zlib.params"
  | "zlib.reset"
  | "zlib.close"
  | "zlib.bytesWritten"
  /** The Buffer overloads of the raw stream writes — same promptly
   * submitted streams as process.stdoutWrite/stderrWrite, constantly true. */
  | "process.stdoutWriteBytes"
  | "process.stderrWriteBytes"
  | "fsp.readFile"
  | "fsp.writeFile"
  | "fsp.mkdir"
  /** The fs/promises option/member tail the certs pipeline uses: mkdir's
   * literal { recursive?, mode? } options (the mkdirSync matrix behind
   * settled promises), unlink, chmod. Failures REJECT (catchable at the
   * await), like the rest of the fsp family. */
  | "fsp.mkdirMode"
  | "fsp.mkdirRecursive"
  | "fsp.mkdirRecursiveMode"
  | "fsp.unlink"
  | "fsp.rename"
  | "fsp.chmod"
  | "fsp.readdir"
  | "fsp.rm"
  | "fsp.rmOpts"
  | "fsp.stat"
  /** fs/promises FileHandle. `fsp.open` mints the OWNED handle (never the
   * raw fd — see the fileHandle IrType comment) behind a settled promise.
   * The read pair is deliberately SPLIT rather than carrying an "absent
   * position" sentinel in one entry: `fh.read` is Node's numeric-position
   * form (the file position is left unchanged, pread) and `fh.readCur` is
   * the position:null form (reads from, and advances, the position). A
   * sentinel would have to be a number that means "no number", which is
   * how the fs-options block shipped -1 and then NaN and got the same bug
   * twice. Neither read is in MAY_THROW_LIB_FNS: both leave the failure
   * in the pending cell for the `promise.settled` that immediately
   * follows, exactly as scr_fsp_stat does one call further in. */
  | "fsp.open"
  | "fh.read"
  | "fh.readCur"
  | "fh.close"
  | "fh.fd"
  | "process.argv"
  | "process.platform"
  /** getenv(3): one string key arg → the interned `string | undefined`
   * union (present: +1 string wrapped into the string arm; absent: the
   * interned undefined-arm instance). BOTH source forms — `process.env.FOO`
   * and `process.env[expr]` — lower here. Purely static; never throws. */
  | "process.envGet"
  /** setenv(3): (name, value) string args → void. Later envGet reads and
   * spawned children observe the write, like Node (values are strings —
   * the frontend fences non-string RHS). Never throws. */
  | "process.envSet"
  /** The whole environment as alternating [k0, v0, k1, v1, ...] strings in
   * environ order — the raw material of the process.env SNAPSHOT record
   * (the frontend's interned %env.snapshot helper keyed-writes the pairs
   * into a fresh `{ [k: string]: string | undefined }` record). Fresh +1
   * array; never throws. */
  | "process.envPairs"
  | "process.exit"
  /** process.exit() with no argument: ends with process.exitCode (or 0). */
  | "process.exitDefault"
  /** process.on/once/off("uncaughtException", fn): fn crosses as a dyn function. */
  | "process.onUncaught"
  | "process.offUncaught"
  | "process.exitDyn"
  /** process.exitCode = v over a number / over a dyn value: Node's
   * validating setter (throws ERR_INVALID_ARG_TYPE / ERR_OUT_OF_RANGE). */
  | "process.exitCodeSetF64"
  | "process.exitCodeSet"
  /** process.exitCode read: a +1 dyn, the stored number or undefined. */
  | "process.exitCodeGet"
  | "process.depFlagGet"
  | "process.depFlagSet"
  | "process.noDeprecationIsTrue"
  | "process.nextTickDyn"
  | "process.cwd"
  /** getpid(2) / getuid(2): zero args → f64. `process.pid` never throws.
   * getuid/getgid answer only on a POSIX target: under a windows triple
   * Node's process object has no such member, so the runtime raises the
   * property-access TypeError instead of inventing a uid, and both are in
   * MAY_THROW_LIB_FNS for it. The GUARDED spelling
   * `process.getuid?.()` never reaches this libCall on that target —
   * lowerProcessOptionalMethodCall answers the undefined arm of its
   * `number | undefined` type directly, which is what Node does. */
  | "process.pid"
  | "process.getuid"
  | "process.getgid"
  /** The ambient receiver — JS `this` in a plain (non-method) function
   * body: the innermost binding the current firing/dispatch window
   * pushed (Node's listener receiver, a dyn OBJ method's object, an
   * apply/call thisArg), or the undefined dyn singleton with none bound
   * (the strict-mode plain-call answer, the old constant). Zero args →
   * dyn (+1). Never throws. */
  | "dyn.this"
  /** The ABSENT message of an Error constructor call (`new Error()`, `super(undefined)`): a NULL string, which the error
   * unit reads as "no own `message`". No arguments. */
  | "error.noMessage"
  | "dyn.thisSloppy"
  | "dyn.isGlobalThis"
  | "dyn.isAbsent"
  /** The checked method boundary of a record VIEW over a dynamic object: (member value, member name, absent-ok flag). A member that is not callable throws the checked cast's path-annotated TypeError (`expected function at $.name, got <kind>`). */
  | "dyn.requireFn"
  /** (dyn, signature key): true when the value is a function boxed at EXACTLY that interned signature (the checked cast's exact-unwrap test). */
  | "dyn.fnIsSig"
  /** The hidden toString slot fill of a record VIEW over a dynamic object (scr_dyn_tostr_closure): a `() => string` closure over the object, or NULL when it has no callable toString. */
  | "dyn.tostrClosure"
  /** A finished module namespace over a built dyn object: null prototype, namespace marking (Module tag, [[Set]]/[[Delete]] TypeErrors). */
  | "dyn.moduleNsFinish"
  /** Object.isFrozen (0) / isSealed (1) / isExtensible (2) over a checked-dynamic value: (value, which) -> boolean. */
  | "dyn.integrity"
  /** OPEN an ambient-receiver window: bind the dyn operand as `this` for
   * everything the current frame calls until the matching `dyn.thisPop`.
   * The operand is BORROWED at the call and retained for the window
   * (scr_dyn_this_push_dyn). Emitted only as the head of a bound-function
   * wrapper (`%bindthis.<n>` — Function.prototype.bind/call/apply over a
   * compiled function value), whose body pairs it with a `finally` that
   * pops, so an exception unwinding out of the wrapped call cannot leave
   * the stack out of balance. Never throws. */
  | "dyn.thisPush"
  /** CLOSE the innermost ambient-receiver window (scr_dyn_this_pop —
   * releases the pushed value). Only ever emitted in the `finally` of the
   * wrapper that pushed. Never throws. */
  | "dyn.thisPop"
  /** process.execPath: the compiled binary's own resolved absolute path
   * (one interned string, +1 per read) — the honest answer where Node's
   * is the node executable's (SEMANTICS.md divergence 12). Never throws. */
  | "process.execPath"
  /** process.arch: the compiled binary's OWN architecture ("arm64",
   * "x64") — Node's answer for its own build on the same machine.
   * Interned; +1 per read. Never throws. */
  | "process.arch"
  /** process.versions.node: the runtime's Node COMPATIBILITY TARGET —
   * there is no Node under the binary, so this reports the version whose
   * semantics the runtime implements (SEMANTICS.md divergence 60, the
   * execPath stance). Interned; +1 per read. Never throws. */
  | "process.versionsNode"
  /** process.version: "v" + the compatibility target of process.versions.node. */
  | "process.version"
  | "process.versionsOpenssl"
  /** umask(2): arg < 0 reads without setting (umask has no read-only form
   * — set 0, restore); otherwise sets and answers the PREVIOUS mask.
   * Never throws. */
  | "process.umask"
  /** chdir(2) — throws Node's fs-shaped error (ENOENT/EACCES/ENOTDIR,
   * syscall "chdir") on failure. */
  | "process.chdir"
  /** process._exiting: true once the exit sequence began (exit listeners
   * running) — the runtime flag scr_run_exit_listeners/process.exit set.
   * Never throws. */
  | "process.exiting"
  /** os.type(): uname(2)'s sysname ("Darwin", "Linux"; "Windows_NT" on
   * win32) — Node's uv_os_uname answer. Interned per call; never throws. */
  | "os.type"
  /** os.totalmem(): total physical memory in bytes. Never throws. */
  | "os.totalmem"
  /** net's process-wide happy-eyeballs attempt budget (Node's default
   * 250ms): one runtime double in the core unit, so reading/writing it
   * never forces the net unit into the link. Never throw. */
  | "net.getAutoSelTimeout"
  | "net.setAutoSelTimeout"
  /** node:net's isIP / isIPv4 / isIPv6 over a string (internal/net.js's
   * regular expressions, ported byte-exact): pure, never throw, no
   * allocation. Their own `netaddr.` prefix keeps the socket unit out of the
   * link: an address test needs none of it. */
  /** navigator.userAgent ("Node.js/" + the compatibility target's major),
   * navigator.platform (Node's navigator.js mapping from platform and arch)
   * and navigator.hardwareConcurrency (the processors this process may run
   * on). Interned strings (+1 per read); never throw. navigator.language is
   * the existing intl.defaultLocale read. */
  | "navigator.userAgent"
  | "navigator.platform"
  | "navigator.hardwareConcurrency"
  | "netaddr.isIP"
  | "netaddr.isIPv4"
  | "netaddr.isIPv6"
  /** realpath(3) with Node's error shape (syscall "lstat" in the message,
   * Node's own spelling for realpathSync failures). +1 fresh string. */
  | "fs.realpathSync"
  /** kill(2) with Node's exact semantics and error shapes: the pid must be
   * an int32 (else the ERR_INVALID_ARG_TYPE TypeError text), the named
   * form resolves Node's signal-name table (unknown names throw the
   * ERR_UNKNOWN_SIGNAL TypeError), an omitted signal completes to
   * "SIGTERM" in the frontend, signal 0 probes, and a kill(2) failure
   * throws Node's `kill ESRCH`/`kill EPERM` Error. Result is Node's
   * constant true. */
  | "process.kill"
  | "process.killNum"
  /** execFileSync/execSync as ONE entry (args: cmd, argv, shell, input,
   * cwd, hasEnv, envPairs, timeoutMs, stdoutMode, stderrMode — see
   * scr_runtime.h). Throws Node's exact errors: "Command failed: <cmd>"
   * (+ captured stderr) on non-zero exit or signal death, "spawnSync
   * <file> ENOENT" on spawn failure, "spawnSync <file> ETIMEDOUT" after
   * the SIGTERM timeout. Result is the captured utf8 stdout (+1). */
  | "cp.execSync"
  /** The promisified-execFile capture (args: cmd, argv, cwd, hasEnv,
   * envPairs, timeoutMs): the same exec core in the async shape — both
   * streams captured, no echo, Node's ASYNC messages on the throw paths
   * ("Command failed: <cmd>\n<stderr>" with the unconditional newline,
   * "spawn <file> ENOENT" with .code, timeouts reporting as ordinary
   * SIGTERM command failures — never ETIMEDOUT). Result reuses the
   * ScrSpawnRes container (+1; stdout/stderr strings, status unused).
   * Called only from the frontend's interned %execFileAsync ASYNC helper,
   * whose fiber turns the throw into the rejection. */
  | "cp.execCapture"
  /** The raw byte writes: one borrowed string arg → bool (constantly true
   * — this synchronous runtime never queues backpressure). stdoutWrite
   * shares console.log's stream, each call is submitted promptly, and
   * interleaved output keeps source order. No newline, no formatting,
   * never throws. */
  | "process.stdoutWrite"
  | "process.stderrWrite"
  | "timers.setTimeout"
  /** The repeating timer pair. setInterval takes (callback, ms) like
   * setTimeout and RETURNS the f64 handle the fallback declarations
   * promise (ids start at 1, so truthiness narrowing works); the loop
   * owns the callback until clearInterval removes the entry (eagerly — a
   * live interval keeps the loop alive, a cleared one releases it, like
   * Node). Neither throws; a throw ESCAPING an interval callback ends the
   * program like a setTimeout throw. */
  | "timers.setInterval"
  | "timers.clearInterval"
  /** setTimeout WITH a clear handle (the f64 id) — the clearable/unref-able
   * one-shot; clearTimeout cancels it, .unref() drops it from loop
   * liveness. The plain timers.setTimeout stays the handle-less
   * fire-and-forget. */
  | "timers.setTimeoutHandle"
  | "timers.clearTimeout"
  /** Timeout.unref()/ref()/hasRef() — loop-liveness bookkeeping over the
   * handle id. unref/ref RETURN the handle (f64) for chaining; hasRef
   * returns bool. */
  | "timers.unref"
  | "timers.ref"
  | "timers.hasRef"
  /** Timeout.refresh() — re-arm to now + the original delay (from the
   * heap or from inside the firing callback; a one-shot that fired on an
   * earlier turn is gone and no-ops — documented divergence). Returns
   * the handle for chaining like unref/ref. */
  | "timers.refresh"
  /** setImmediate/clearImmediate — Node's check phase: callbacks run
   * once per loop turn AFTER due timers, FIFO, and immediates queued
   * mid-phase wait for the next turn. setImmediate returns the f64
   * handle (its own id space — clearTimeout of an Immediate no-ops,
   * like Node); the Immediate ref trio mirrors the Timeout one (an
   * unref'd pending immediate neither keeps the loop alive nor fires
   * once nothing reffed remains). */
  | "timers.setImmediate"
  | "timers.clearImmediate"
  | "timers.immediateUnref"
  | "timers.immediateRef"
  | "timers.immediateHasRef"
  /** queueMicrotask (scr_async.c): the callback enters the SAME FIFO
   * promise continuations ride — one microtask order, like V8's queue —
   * and a throw is an UNCAUGHT exception (never a rejection).
   * timers.queueMicrotask takes an owned zero-param closure and never
   * throws; the Dyn form (checked-dynamic arguments — the mustCall
   * wrapper, the suite's invalid-input probes) throws Node's
   * ERR_INVALID_ARG_TYPE synchronously on a non-function value and calls
   * the function with zero arguments at drain. */
  | "timers.queueMicrotask"
  | "timers.queueMicrotaskDyn"
  /** The tolerated non-handle clear (`clearTimeout(null)`,
   * `clearInterval({})`, zero-argument forms): Node silently ignores
   * anything that is not a live handle — a VOID no-op the emitter drops
   * (only syntactically side-effect-free arguments take this path). */
  | "timers.clearNoop"
  /** The value of `void e` in VALUE position: JS's void operator yields
   * `undefined` after evaluating its operand, and the operand's effect
   * rides the enclosing seqExpr's statement list. This is the void-typed
   * LEAF that seqExpr's result slot needs — a no-op the emitter drops,
   * exactly like timers.clearNoop. Typing it `void` rather than
   * `undefinedT` is what lets every existing consumer work unchanged:
   * unionWrap already has a VOID-payload rule (evaluate for effects,
   * produce the interned unit instance), which a bare unitLit result
   * could not use. */
  | "js.voidOperand"
  /** process.nextTick(cb, ...args) — the user tick queue. args: [cb
   * (() => void; trailing call arguments ride the timer surface's
   * interned dyn thunk)]. Ticks drain BEFORE promise jobs at every loop
   * checkpoint, to joint exhaustion with them (Node's tick-then-
   * microtask order); ticks enqueued by station listeners run at the
   * NEXT checkpoint (the stream-tick station divergence, SEMANTICS.md).
   * Pending ticks are always-ready work — the loop neither sleeps nor
   * exits while any exist; ticks scheduled from 'exit' listeners never
   * run (Node). The enqueue itself never throws. */
  | "process.nextTick"
  /** The process introspection statics. uptime: seconds since the
   * binary's own start (fractional — a load-time monotonic anchor).
   * availableMemory/constrainedMemory: libuv's numbers (free-ish bytes;
   * the cgroup cap or 0). cpuUser/cpuSystem (+ threadCpu twins): the
   * process/thread CPU clocks in microseconds — the frontend composes
   * the {user, system} records. The *Diff forms answer current − prev
   * for one field; cpuPrevValidate throws Node's ERR_INVALID_ARG_VALUE
   * RangeError for negative/non-finite prev fields (user first, then
   * system — Node's order; MAY THROW). rusage(idx): one
   * process.resourceUsage() field by canonical index (Node's units).
   * activeResources: the loop's own bookkeeping — 'Timeout' per armed
   * (or firing, uncleared) timer, 'Immediate' per queued unfired
   * immediate; unmodeled resource kinds are absent (SEMANTICS.md). */
  | "process.uptime"
  /** perf_hooks performance.now(): fractional ms since process start. */
  | "perf.now"
  /** process.memoryUsage.rss(): the resident set in bytes, from the
   * same place uv_resident_set_memory reads it (WorkingSetSize /
   * /proc/self/statm / task_info). The RECORD form memoryUsage()
   * carries no spelling and is refused at the frontend: four of its
   * five fields are V8 heap statistics with nothing behind them here,
   * and 0 would read as a measurement. */
  | "process.rss"
  | "process.availableMemory"
  | "process.constrainedMemory"
  | "process.cpuUser"
  | "process.cpuSystem"
  | "process.cpuUserDiff"
  | "process.cpuSystemDiff"
  | "process.threadCpuUser"
  | "process.threadCpuSystem"
  | "process.threadCpuUserDiff"
  | "process.threadCpuSystemDiff"
  | "process.cpuPrevValidate"
  | "process.rusage"
  | "process.activeResources"
  /** Process signal events — process.on/once/off("SIGINT" | "SIGTERM").
   * args: [signo f64 (the frontend bakes the POSIX number), cb, once
   * bool] for on; [signo, cb] for off (cb borrowed, removed by pointer
   * identity — Node's removeListener contract). Handlers run as
   * macrotasks at loop turns; watching replaces the default disposition
   * and removing the last listener restores it; signal listeners never
   * keep the loop alive (Node). Zero-param callbacks only (the ambient
   * shape). Never throw. */
  | "process.onSignal"
  | "process.offSignal"
  /** The process 'exit' event — process.on/once/off("exit"). args: [cb,
   * once bool] / [cb]. Listeners run SYNCHRONOUSLY at termination
   * (normal exit, process.exit(), the uncaught/unhandled exit-1 paths)
   * with the exit code; anything they schedule never runs, like Node.
   * Callback shapes: () => void or (code: number) => void — the emitter
   * picks the runtime adapter. Never throw. */
  | "process.onExit"
  | "process.offExit"
  /** process.stdin listener registration — stdin.on/once("data" | "end" |
   * "error", cb). args: [cb, once bool]. data callbacks: () => void or
   * (chunk: Uint8Array) => void; end: () => void; error: () => void or
   * (err: Error) => void (the child error adapters are reused). While a
   * data listener (or a parked for-await chunk promise) exists, stdin
   * keeps the loop alive — Node's flowing-stdin keep-alive. Never
   * throw. */
  | "stdin.onData"
  | "stdin.onEnd"
  | "stdin.onError"
  /** The for-await chunk source over process.stdin: no args, result
   * Promise<Uint8Array> (+1). Fulfills with the next arrived chunk; the
   * EMPTY bytes value is the done sentinel (POSIX reads never deliver
   * empty data chunks), which the for-await desugar turns into loop
   * exit. Never throws itself; awaiting it re-throws nothing (stdin
   * errors surface through 'error' listeners, not the iterator). */
  | "stdin.nextChunk"
  /** The runtime-provided Error hierarchy's entry points (scr_error.c).
   * error.new: one borrowed string arg (the message), result an owned (+1)
   * builtin error instance — the result TYPE names which builtin class
   * (backends derive the runtime kind from it). error.ctor: the
   * super(message) call of an `extends Error` constructor — borrowed
   * receiver (already allocated by the derived class's new) + borrowed
   * message, void; the receiver's type names the builtin class whose name
   * field to stamp. error.toString: borrowed `%Error`-typed receiver, +1
   * string in Node's "name: message" shape. None of the three throws. */
  | "error.new"
  /** The compiler-resolved Node-parity throw for always-throwing lowered
   * arms (ERR_INVALID_THIS receivers, ERR_MISSING_ARGS arity ladders,
   * the symbol-to-string TypeError): args are [error-kind f64 (the
   * SCR_ERR_* index: 0 Error, 1 TypeError, 2 RangeError), code (empty =
   * no code slot), message]. ALWAYS THROWS catchably; the result type is
   * the replaced expression's own (never materialized — the
   * global.undefRead pattern). May-throw seed. */
  | "error.nodeThrow"
  /** JS ToString over a dyn value WITH the object protocol (a user
   * toString/valueOf member is CALLED and its throw propagates;
   * exhaustion throws "Cannot convert object to primitive value"; units
   * render "null"/"undefined") — the WHATWG USVString conversions
   * (URLSearchParams names/values). Borrowed dyn; +1 string. May-throw. */
  | "dyn.toStringCoerce"
  /** The message of `new Error(m)` over an untyped m (scr_dyn_ext.c): the
   * dyn undefined answers "", anything else its ToString with the object
   * protocol (so a user toString throw propagates). Borrowed dyn; +1 string.
   * May throw. */
  | "error.msgDyn"
  /** A read of a `declare`d const NOTHING defines (the bundler-define
   * pattern — __VERSION__): always throws the catchable ReferenceError
   * Node raises at the access ("<name> is not defined"). args[0] is the
   * name; the result type is the read's declared type (a typed dummy the
   * unwind abandons — the value never exists). */
  | "global.undefRead"
  /** An ES module's `require` read (the same ReferenceError as undefRead).
   * args[0] is the name, args[1] the decoration Node's UNCAUGHT report adds
   * (" in ES module scope, you can use import instead" and the package note),
   * or "" when the report is undecorated. Caught reads never show it. */
  | "global.esmRequireThrow"
  /** `X.name` through a class VALUE (scr_object.c): args[0] is a borrowed
   * classval; the result is the class object's stored .name string,
   * retained (+1 — the string is an interned immortal, so the retain is a
   * no-op, kept for ownership uniformity). Never throws. A direct
   * `C.name` on the class name itself folds to a strLit instead. */
  | "class.name"
  /** `obj.constructor.name` where obj is an instance of a vtable hierarchy
   * class (scr_object.c): args[0] is a borrowed class-instance value; the
   * result is the name of the instance's DYNAMIC class, +1 (an interned
   * immortal, so the retain is a no-op). The emitters stamp every user
   * hierarchy vtable with its class name exactly when the module has one of
   * these (moduleUsesCtorName). Never throws. An instance of a class that is
   * not in a hierarchy has no dynamic class to ask: the lowering folds that
   * to the class's name instead. */
  | "class.instanceName"
  /** `Error.stackTraceLimit` (scr_error.c): the process-wide number V8 caps
   * captured frames with. A compiled binary captures none, so the value only
   * has to BE what the program stored — default 10, as in Node. The read answers
   * the slot, the write replaces it; neither throws. */
  | "error.stackLimitGet"
  | "error.stackLimitSet"
  | "error.ctor"
  | "error.toString"
  /** `e.stack` (scr_error.c): borrowed `%Error`-rooted receiver, +1 the
   * header line a zero-frame capture produces -- MEMOISED into the error's
   * `%stack` slot at the first read, because V8 formats once at first
   * access and a later `name`/`message` write cannot reach it. Distinct
   * from error.toString, which node recomputes on every call. Never
   * throws.
   *
   * NOT PURE, and this is the one thing about it that must survive: it
   * WRITES the receiver's `%stack` slot on the first read, so it may
   * never be folded with a second call, hoisted above a `name` or
   * `message` write, or declared readonly/readnone. Nothing does any of
   * those today -- the runtime declarations carry no LLVM attributes and
   * the frontend emits one call per read -- and "nothing does it today"
   * is exactly the kind of sentence this slot exists because somebody
   * else wrote. error.toString, beside it, IS free of this: it reads two
   * slots and writes none. */
  | "error.stack"
  /** `Error.captureStackTrace(err)` over an %Error-rooted receiver: a new capture
   * replaces the old one, and V8 formats the stack header lazily at the first READ
   * of `err.stack`, so the zero-frame capture this runtime has only forgets the
   * memoised `%stack` header (the next read formats it from the then-current name
   * and message). Answers nothing. Borrowed `%Error` receiver. Never throws. */
  | "error.captureStack"
  /** `err.name = v` / `err.name` over an error-hierarchy receiver for a
   * property the class does not declare (scr_json.c): the error's OWN
   * EXPANDO bag, a dyn object in its `%props` slot. propSet's args are the
   * borrowed receiver, the borrowed key string and the borrowed dyn value
   * (stored as a +1 copy; the key "stack" with a string value replaces the
   * `.stack` memo); propGet answers +1, the dyn undefined for an absent
   * property, falling back to the errno `code` slot and the stack memo for
   * those two names. Neither throws. */
  | "error.propSet"
  | "error.propGet"
  /** The `cause` of `new Error(msg, { cause })` / `super(msg, { cause })`
   * (scr_json.c): borrowed %Error-rooted receiver and borrowed dyn value,
   * stored as the error's own NON-ENUMERABLE `cause` (hidden data in the
   * expando bag). Separate from propSet because an ASSIGNED `e.cause = v`
   * creates an ordinary enumerable property, and only the constructor
   * option is hidden. Never throws. */
  | "error.setCause"
  /** `super(message, options)` / `new Error(message, options)` with a
   * NON-literal options value (a dyn box): InstallErrorCause (ES2022) at
   * run time. Borrowed receiver and dyn options; scr_error_install_options
   * does the [[HasProperty]] test, the single [[Get]] of `cause`, and the
   * own non-enumerable install. */
  | "error.installOptions"
  /** The same install for an options value whose static type REQUIRES a
   * `cause` member: present by type, so installed unconditionally
   * (scr_error_install_required_cause). */
  | "error.installRequiredCause"
  /** `new DOMException(message?, nameOrOptions?)` (scr_error.c): both args
   * are borrowed dyn values (the lowering passes the dyn undefined for an
   * absent argument, so WebIDL's optionality lives in one place). The
   * runtime ToStrings the message ("" for absent/undefined), resolves the
   * name — absent/undefined → "Error", a non-null object → ToString of its
   * `name` member plus the `cause` own-property record, anything else →
   * ToString — and stamps the legacy code from the WebIDL name table (0
   * off-table). Result is an owned (+1) %DOMException. Never throws (dyn
   * ToString is total). */
  | "error.newDom"
  /** DOMException's own read surface (scr_error.c; %DOMException receivers
   * only — borrowed). domCode: the legacy numeric code. domHasCause: the
   * options form's own-property record (`'cause' in e`). domCause: the
   * cause value, +1 (the dyn undefined when absent — matching Node's
   * undefined read). None throws. */
  | "error.domCode"
  | "error.domHasCause"
  | "error.domCause"
  /** `.errno` / `.syscall` / `.path` / `.dest` of an error-hierarchy receiver
   * (scr_error_ext_dyn; args: receiver, key string): the value the throw
   * site stamped, +1, or the dyn undefined. Never throws. */
  | "error.ext"
  /** structuredClone of a %DOMException receiver (scr_error.c): WebIDL
   * serialization — name/message copy, the legacy code re-derives, cause
   * does not serialize. args are the borrowed receiver and the borrowed
   * options dyn value (the dyn undefined when absent — the shared
   * validation throws Node's exact option errors; any non-empty transfer
   * list throws DataCloneError, nothing static is transferable). Result
   * +1 %DOMException. */
  | "error.domClone"
  /** `d instanceof TypeError` (and the other BUILTIN error classes) on a
   * checked-dynamic value (scr_json.c): the from_error cache holds the
   * dyn↔error identity edge, so the test resolves the runtime error and
   * asks its vtable's stamped preorder interval — exact for every error
   * that crossed the boundary. A dyn object that never came from an
   * error (a hand-built {%error} literal) answers false: subclass
   * identity is unknowable there (the root keeps dynTest's marker
   * answer). args are the borrowed dyn and the SCR_ERR_* kind literal.
   * Never throws. */
  | "dyn.errInstanceof"
  | "tls.dynInstanceOf"
  | "url.dynInstanceOf"
  | "url.dynIsSearchParams"
  /** `u instanceof <runtime class>` on an unknown value (scr_stream.c, arg 1 = the class
   * code): the stream and emitter vtable intervals for objects, the handle-kind table for
   * sockets, http messages, child stdio, servers. */
  | "stream.dynInstanceOf"
  /** ToNumber (ECMA-262 7.1.4) over a checked-dynamic operand
   * (scr_json.c) — the numeric sibling of scr_dyn_truthy (ToBoolean) and
   * scr_dyn_string_coerce (ToString), and the conversion every
   * arithmetic, bitwise and relational operator performs on an untyped JS
   * operand before it computes: numbers pass through, strings run the
   * ECMA-exact StringToNumber, booleans are 1/0, null is +0, undefined is
   * NaN. The REFERENCE kinds (object/array/function/bytes/handle/promise/
   * island value) are deliberately absent — their ToNumber runs
   * ToPrimitive, which calls a user valueOf/toString the dyn model holds
   * no prototype chain for, so they keep the LOUD dynCheck throw
   * ("expected number at $, got object") that names the site. Borrows;
   * throws only on those kinds (may-throw seed set). */
  | "dyn.toNumber"
  /** Number(v) over a checked-dynamic value: the same ToNumber as dyn.toNumber, except a BigInt answers its nearest double (Number(5n) is 5; the arithmetic conversion refuses it) and a Symbol throws the TypeError Number() throws. Borrows; throws on the reference kinds like dyn.toNumber. */
  | "dyn.numberOf"
  /** JS `+` over checked-dynamic operands (ECMA-262 13.15.3,
   * ApplyStringOrNumericBinaryOperator): ToPrimitive both with no hint,
   * then EITHER side being a String makes it CONCATENATION of the two
   * ToString results, and only otherwise is it ToNumber addition. `+` is
   * the one arithmetic operator that is not a number context, which is
   * exactly why it cannot be a checked cast to number — the result kind
   * is a runtime property of the operands, so the node's type is DYN.
   * Borrows both; +1 result; throws on the reference kinds. */
  | "dyn.add"
  /** Abstract relational comparison (ECMA-262 7.2.13 IsLessThan) over two
   * checked-dynamic operands, one entry per operator (scr_json.c): both
   * sides ToPrimitive with the number hint, and when BOTH results are
   * strings the answer is the string ordering — `'a' < 'b'` is not a
   * number question — otherwise both go through ToNumber and an
   * unordered (NaN) result answers false for all four. String ordering is
   * scr_str_cmp, ECMAScript's UTF-16 code-unit order, the same order
   * the statically-typed `<` on strings uses (strCmp). Borrows; throws on the reference kinds. */
  | "dyn.lt"
  | "dyn.le"
  | "dyn.gt"
  | "dyn.ge"
  /** IsLooselyEqual (ECMA-262 7.2.14) with a NUMBER on one side and a
   * checked-dynamic value on the other (scr_json.c) - `n == v` / `n != v`,
   * the one mixed-kind loose comparison with a runtime answer.
   *
   * It is a libCall rather than an IR ladder because the spec compares
   * TYPES before it converts and the ordering is not expressible as a
   * tag test plus a ToNumber: null and undefined answer FALSE without
   * being converted (Number(null) is 0, but `0 == null` is false), an
   * OBJECT runs ToPrimitive with no hint and then the whole comparison
   * repeats on its result - so `0 == {valueOf(){return null}}` is false
   * too - and only what survives both runs ToNumber. Doing it here also
   * evaluates each operand exactly once with no hidden temp.
   *
   * Args borrowed, no allocation for the number side; throws only where
   * ToPrimitive does (a user valueOf/toString that throws, a
   * null-prototype object, a bigint's kept refusal), so it is in the
   * may-throw seed set. */
  | "dyn.looseEqNum"
  /** The sunk object literal (ir/sink-literal.ts). sinkIs: is (callee) the
   * named closure and does each (mask, value) pair pass; sinkCall: call the
   * named second body with that closure's environment, args borrowed;
   * sinkBail: the sentinel such a body returns; sinkBailed: is it that. */
  | "dyn.sinkIs"
  | "dyn.sinkCall"
  | "dyn.sinkBail"
  | "dyn.sinkBailed"
  /** IsLooselyEqual over two checked-dynamic operands (scr_dyn_loose_eq):
   * null/undefined only equal each other, same kinds compare strictly,
   * number/string/boolean/bigint coerce per 7.2.14, and an object runs
   * ToPrimitive with no hint and compares again. Borrows both; throws only
   * where a user valueOf/toString does. */
  | "dyn.looseEq"
  /** Object.keys/values/entries over a CHECKED-DYNAMIC receiver
   * (scr_json.c): the runtime walks the dyn node's own members in JS
   * own-key order (array-index keys ascending first, then insertion
   * order) and answers a dyn array (entries: an array of [key, value]
   * pairs; values RETAIN the member nodes — reference semantics, like
   * JS). Strings/arrays/bytes answer their index keys; other scalars an
   * empty array; null/undefined throw Node's catchable TypeError
   * ("Cannot convert undefined or null to object"). */
  | "dyn.objKeys"
  | "dyn.hasOwn"
  /** Object.getOwnPropertyDescriptor over a dyn receiver (scr_dyn_gopd.c): the own property's descriptor object or undefined; throws on nullish. */
  | "dyn.getOwnPropDesc"
  /** The for-in visit guard's accessor arm: an own enumerable accessor key of a dyn object (no getter runs). */
  | "dyn.forInAccessor"
  /** for-in's key list over a dyn object: Object.keys, plus an EventEmitter-rooted instance's inherited enumerable keys. */
  | "dyn.forInKeys"
  /** for-in's visit guard: a key visited without a value check (an EventEmitter-rooted instance's own/inherited key). */
  | "dyn.forInCertain"
  /** for-in's visit guard: the own-key test for every other receiver. */
  | "dyn.forInPlain"
  /** Object.prototype.toString.call(v) over a dyn operand: "[object Tag]". */
  | "dyn.objectToString"
  | "dyn.assign"
  | "dyn.restOf"
  /** Variadic Object.assign over CHECKED-DYNAMIC targets (`Object.assign(
   * {}, ...arr.map(f), tail)` — the option-table merge): the lowering
   * builds one fresh dyn pack of sources (packPush retains a plain source
   * in; packPushSpread flattens a spread source through the spread-call
   * walk — V8's exact TypeError texts, the string arg spelling the spread
   * expression for the nullish form), so every source evaluates and
   * flattens BEFORE any copying (JS's ArgumentListEvaluation), then
   * assignAll copies each pack element's own enumerable keys onto the
   * target left to right and answers the TARGET (+1) — identity, like JS.
   * assignAll throws Node's ToObject TypeError on a nullish target. */
  | "dyn.packPush"
  | "dyn.packPushSpread"
  /** The iterated-path spread twin: V8 spells the optimized apply-path
   * texts (packPushSpread's — the expression named for nullish sources)
   * only for the SINGLE LAST argument's spread; any other spread position
   * drives the real iterator protocol, whose failure describes the VALUE
   * ("object null is not iterable (cannot read property
   * Symbol(Symbol.iterator))"). The frontend picks by position. */
  | "dyn.packPushSpreadIter"
  | "dyn.assignAll"
  /** `Object.create(null)` (scr_json.c): a fresh NULL-PROTOTYPE dyn
   * dictionary. The checked-dynamic tree's OBJ dispatch is already own-member-only —
   * Node's null-proto answer — so the flag's whole job is the observations
   * that SEE the prototype: inspect's "[Object: null prototype]" prefix
   * and deepStrictEqual's prototype gate. Never throws. Static builds
   * only; --dynamic routes Object.create through the engine instead. */
  | "dyn.objCreateNullProto"
  /** `Error.prototype` as a VALUE (scr_json.c): the process singleton
   * standing for %Error.prototype%.
   *
   * It exists because `Object.create(<proto>, <descs>)` needs a real dyn
   * OBJ for its first argument, and the one two-argument Object.create
   * in protobufjs's shipped bundle passes `Error.prototype` —
   * `util.newError`, the custom error type every decoder throws. The
   * object carries Node's three own NON-ENUMERABLE members (`name`
   * "Error", `message` "", a native `toString`), so `Object.keys` of it
   * is `[]` and a descendant's `String(e)` runs a real toString; the
   * fourth, `constructor`, has no value to name in a static build and
   * throws a loud fence rather than answering undefined.
   *
   * One node per PROCESS: `Error.prototype === Error.prototype` and the
   * chain walk both depend on identity. Never throws. Static builds
   * only — under --dynamic the engine owns the real one, and the member
   * read keeps its fence. */
  | "dyn.errorProto"
  | "dyn.errorClass"
  /** `Uint8Array` as a VALUE in a JavaScript source (scr_json.c): the
   * process singleton standing for the CONSTRUCTOR FUNCTION object.
   *
   * Every other stdlib global in that position is the identifier
   * chokepoint's opaque identity token — an interned string naming it —
   * and this one cannot be, because programs read THROUGH it. protobufjs
   * stores it (`util.Array = typeof Uint8Array !== "undefined" ?
   * Uint8Array : Array`) and then reads `util.Array.prototype.subarray`
   * at module init, in both halves of the codec. A string has no
   * `prototype`, so the read answered `undefined` with no diagnostic and
   * the failure surfaced two reads later — the silent kind of wrong the
   * token rule's per-site fences cannot catch. It is a VALUE and not a
   * lowered member because the access is on a runtime dyn by then: no
   * frontend lift can see it at all.
   *
   * typeof "function", `name`, `length` 3, `BYTES_PER_ELEMENT` 1, a
   * PINNED `prototype`, Node's requires-'new' TypeError for a plain
   * call, and `new` through it building a typed array. One node per
   * PROCESS — `===`, the pinned prototype and the chain all read
   * identity. Never throws. Static builds only; under --dynamic the
   * engine owns the real one. */
  | "dyn.u8Ctor"
  /** The `Promise` global as a VALUE in a JavaScript source (scr_async_dyn.c): a function object,
   * one process singleton, whose `new` runs a checked-dynamic executor. Never throws. Static
   * builds only; links the dyn async unit. */
  | "dyn.promiseCtor"
  /** A builtin `buffer` module member, or the Buffer class, as a VALUE (scr_json.c).
   * `args[0]` is the member index in that section order (0 Buffer ... 11 resolveObjectURL).
   * The class is one process singleton, so `===` holds across spellings. Never throws. */
  | "dyn.bufferValue"
  /** `globalThis.crypto` (the WebCrypto object) as a VALUE: the process
   * singleton scr_dyn_web_crypto. One object per process, so `===` and the
   * `require('crypto').webcrypto` spelling agree. */
  | "dyn.webCrypto"
  /** `Uint8Array.prototype` as a VALUE (scr_json.c): the same process
   * singleton `dyn.u8Ctor`'s `prototype` is pinned to, so the two
   * spellings answer ONE object and `Uint8Array.prototype ===
   * Uint8Array.prototype` holds. Node's own members and no others
   * (`constructor`, `BYTES_PER_ELEMENT`, and v25's four base64/hex
   * methods); every other method is INHERITED from a
   * %TypedArray%.prototype singleton, which is what makes
   * `Object.hasOwn(Uint8Array.prototype, "subarray")` Node's false while
   * `in` stays Node's true. Never throws. Static builds only. */
  | "dyn.u8Proto"
  /** `Uint8Array.from` / `Uint8Array.of` as VALUES (scr_json.c): the two
   * static methods, one box each for the process.
   *
   * protobufjs reads the first one as a value and never calls it —
   * `util._Buffer_from = Buffer.from !== Uint8Array.from && Buffer.from
   * || …` — and the read is the whole blocker: tsc types
   * `Uint8ArrayConstructor.from` as a GENERIC callable member, so the
   * object-literal-method fence claimed it (SC1090) before any dyn
   * lowering could, and the trap sat in the not-taken arm of a
   * conditional whose poison widened over the whole statement. A value
   * that cannot be read is not a value; these two are real functions.
   *
   * Node inherits both from %TypedArray%, so they are answered off the
   * constructor BOX and never enter its property table —
   * `Object.hasOwn(Uint8Array, "from")` is false there. Never throws at
   * the READ (the call has Node's TypeErrors). Static builds only. */
  | "dyn.u8From"
  | "dyn.u8Of"
  /** `Object.create(<proto>)` over a dyn prototype (scr_json.c): a fresh
   * OBJ whose [[Prototype]] link is the argument. The link is the SAME
   * one `new` installs, so delegation is LIVE — a member added to the
   * prototype afterwards shows through the created object, and the
   * created object lists no own keys — which is exactly what the
   * own-copy stand-in this replaces could not honor, and the reason
   * this fenced until the link existed.
   *
   * It is also what makes a chain longer than one link reachable at all:
   * `Child.prototype = Object.create(Parent.prototype)` is how every
   * pre-class program spells inheritance, and without it `instanceof`
   * only ever walks a single step. Throws Node's catchable "Object
   * prototype may only be an Object or null: X" for a primitive
   * argument (may-throw seed set). Static builds only. */
  | "dyn.objCreateProto"
  /** `Object.create(<proto>, <descriptors>)` and its null-prototype twin
   * (scr_dyn_invoke.c): create the object, then install every own
   * property the descriptor map declares — ES's ObjectDefineProperties,
   * which is literally how the spec defines the two-argument form.
   *
   * The descriptors go through the SAME exact-or-loud installer the
   * singular `Object.defineProperty` uses, not the plural form's
   * grandfathered flags-are-ignored arm: a fresh object's own-key set is
   * exactly what `Object.keys` of the result reports, so silently
   * promoting a `{ value }` descriptor (all flags FALSE) to an
   * enumerable writable member would answer that set wrongly on the one
   * object whose keys the caller is defining. `enumerable: false` is now
   * representable (the OBJ node's `hidden` table), which is what makes
   * the exact answer available at all.
   *
   * Throws Node's "Object prototype may only be an Object or null: X",
   * "Property description must be an object: X", and whatever the
   * installer refuses by name (may-throw seed set). Static builds
   * only; --dynamic keeps the fence. */
  | "dyn.objCreateDescs"
  | "dyn.objCreateNullDescs"
  /** Object.create(getPrototypeOf(src), getOwnPropertyDescriptors(src)) over a dyn
   * source: the clone of the instance or plain object (scr_dyn_clone_own). Borrowed
   * argument, +1 DYN result; throws for a value no clone can hold. */
  | "dyn.cloneOwn"
  /** The run-time property table of a class instance, cloned (scr_cls_props_clone). */
  | "cls.propsClone"
  /** The `Object.getOwnPropertyNames` guard (scr_json.c): the own-names
   * walk is `Object.keys` plus `length`, which is exact for a receiver
   * whose own properties are all ENUMERABLE and wrong for one that
   * carries non-enumerable ones — those are the names the two functions
   * disagree about, and they are precisely what this walk cannot see
   * (they live in the OBJ node's separate table, and their creation
   * ORDER relative to the enumerable members is not recorded, so even
   * membership alone would not give Node's list).
   *
   * A short list is the silent kind of wrong, so the receiver is
   * TESTED: no hidden properties, no cost and no change; any hidden
   * property, and the walk refuses by name instead of answering. Never
   * throws for any other kind.
   *
   * TWO hidden properties are exempt, and only because BOTH halves of
   * that argument fail for each. A minted prototype's `constructor` is
   * put back by dyn.ownNamesCtor and is born at position 0. And an
   * ENUMERABLE ACCESSOR is not missing from the keys walk at all — it
   * holds a SLOT in the member table, which is both its membership and
   * its recorded creation order. A TOMBSTONE (an accessor that once was
   * enumerable and is not now) still refuses: its position is known but
   * the keys walk skips it, so the list would be short by it. */
  | "dyn.ownNamesFence"
  /** The own-names walk's OTHER half (scr_json.c): put back the one own
   * property the keys walk cannot see because nothing STORES it. A
   * function's minted prototype object is born carrying `constructor`
   * — an own data property { writable, NON-enumerable, configurable } in
   * Node — and this tier answers its VALUE out of the constructor
   * registry rather than holding it, precisely so the prototype does not
   * retain the function. Object.hasOwn and `in` already say the property
   * exists; without this the own-names list was silently SHORT by
   * exactly that name (measured: `[]` where v25.9.0 answers
   * `["constructor"]`). Mutates the list in place, at index 0 — a
   * prototype is born with it, so it is first in CREATION order, which
   * is the order JS lists own string keys in. A no-op for every other
   * receiver, which is why the fence above still refuses those. */
  | "dyn.ownNamesCtor"
  | "dyn.objValues"
  | "dyn.objEntries"
  /** structuredClone over the checked-dynamic tree (scr_json.c): the JSON-safe subset plus
   * bytes (a fresh copy — a Buffer clones as a plain Uint8Array, like
   * Node), deep. Functions and handle kinds throw the spec's catchable
   * DataCloneError; CYCLES throw the scriptc fence (the checked-dynamic tree cannot
   * represent them — Node clones cycles; documented divergence). The
   * options dyn value validates with Node's exact errors (dictionary
   * conversion, the transfer-sequence member; any non-empty transfer
   * list throws DataCloneError). dyn.cloneMissing is the zero-argument
   * call: always throws Node's TypeError [ERR_MISSING_ARGS] with Node's
   * own (verbatim, doubly-wrapped) message. */
  | "dyn.structuredClone"
  | "dyn.cloneMissing"
  /** `new RegExp(pattern, flags?)` (scr_regex.c): a heap regex over the
   * same libregexp engine the literals use. The pattern compiles EAGERLY
   * so an invalid pattern (or an unknown flag letter) throws Node's
   * catchable SyntaxError at construction — Node's message shape with
   * libregexp's detail text (approximate fidelity; e.name exact). An
   * empty pattern stores the spec's "(?:)" source. Both args borrowed
   * strings (the lowering completes an absent flags to ""); result +1.
   * The result TYPE is the regex kind, so the link switch pulls the
   * engine exactly like a literal. */
  | "regex.new"
  /** structuredClone with a NON-EMPTY transfer array of static values:
   * nothing static is transferable, so the call always throws Node's
   * catchable DataCloneError ("Found invalid value in transferList.") —
   * lowered directly (the list's values need no dyn representation to
   * fail). */
  | "dyn.cloneTransferFail"
  /** node:events EventEmitter (scr_events_emitter.c, link-gated by
   * moduleUsesEmitter). The receiver of every instance form is a borrowed
   * emitter-hierarchy object (`%EventEmitter` or a user subclass — the
   * backend reinterprets to ScrEmitter*, the identical prefix); event
   * names are borrowed strings (compile-time literals — the frontend
   * fences non-literals and unifies each event's argument tuple program-
   * wide). The chaining forms (on/off/removeAll/setMax) return the
   * receiver +1 typed as its static class, Node's `return this`.
   *
   * emitter.new: `new EventEmitter()` → a +1 bare emitter. emitter.ctor:
   * super() into the prefix of an emitted subclass (borrowed receiver,
   * void — allocation already initialized the prefix). emitter.on:
   * (recv, name, cb /moves/, once, prepend) — the backend synthesizes the
   * per-signature va_list invoke adapter from the cb's func type.
   * emitter.emit: (recv, name, ...tuple) — VARIADIC, the one libCall
   * whose arg count exceeds its signature; args are borrowed, result is
   * the had-listeners bool. emitter.emitError: emit('error', err) —
   * throws err when unhandled. count/countFn/names/listeners/getMax/
   * setMax/setDefaultMax/getDefaultMax are the introspection surface. */
  | "emitter.new"
  | "emitter.ctor"
  | "emitter.bindNextThis"
  /** A mixed-in instance's hidden emitter learns its instance (scr_emitter_set_owner), so a listener reading `this`
   * gets the instance. Never throws. */
  | "emitter.setOwner"
  | "http.statusCodes"
  | "emitter.on"
  /* emitter.onTwin: (recv, name, cb /moves/, once, prepend, twin /moves/) -- emitter.on for a listener a
   * dynamic emit can reach: `twin` is the SAME listener lowered a second time with its annotated parameter
   * types erased to dyn (frontend twin reload), the function a dynamic-list emit calls so the listener sees
   * each value exactly as Node passes it. cb stays what the static emits invoke. */
  | "emitter.onTwin"
  | "emitter.off"
  | "emitter.checkListener"
  | "emitter.onDyn"
  | "emitter.offDyn"
  | "emitter.removeAll"
  | "emitter.emit"
  | "emitter.emitError"
  | "emitter.emitDyn"
  /** The ScrEmitter (+1) of a dyn-boxed emitter instance: the prefix of an emitter-rooted
   * class, the hidden slot of a grafted one. Only evaluated after the emitterApi dynTest. */
  | "emitter.fromDyn"
  | "emitter.count"
  | "emitter.countFn"
  | "emitter.names"
  | "emitter.listeners"
  | "emitter.setMax"
  | "emitter.getMax"
  /** The emitter of a CLONE of an emitter instance (%dynClone's emitter slot): a new emitter over the same listener
   * table with its own copy of the counts (scr_emitter_fork). +1; never throws. A program that has one compiles the
   * runtime with SCR_EE_SHARED (moduleUsesEmitterFork). */
  | "emitter.fork"
  /** (clone, source) of one class: the clone takes the source's order record. Nothing for a class without one. */
  | "cls.ordCopy"
  /** Stream-'data' registration twins of emitter.on/onDyn (same args):
   * chosen at registration sites whose receiver is stream-rooted, so the
   * backend emits DATA thunks — the runtime's 'data' emission carries
   * BOTH payload slots (bytes, string; exactly one non-NULL — encoded
   * streams deliver strings), and the thunk unwraps the listener's
   * declared side (typed) or boxes by tag (dyn). emitter.emitData is the
   * user-emit form: (recv, name, chunk) with a bytes OR string chunk. */
  | "emitter.onData"
  | "emitter.onDataDyn"
  | "emitter.emitData"
  | "emitter.setDefaultMax"
  | "emitter.getDefaultMax"
  /** node:stream (scr_stream.c, link-gated by moduleUsesStream — which
   * implies the emitter unit: stream events dispatch through the embedded
   * ScrEmitter registry). Receivers are borrowed stream-class objects
   * (`%Readable`/`%Writable`/`%Duplex`/`%Transform`/`%PassThrough` — one
   * runtime layout, reinterpreted by side).
   *
   * Constructors (`readable.new` et al): args are [hwmR, hwmW, flags]
   * followed by the PRESENT user callbacks in canonical order (read,
   * write, final, destroy, transform, flush — the flags f64 is a bitmask
   * naming which follow; absent ones emit NULL). Every callback closure
   * MOVES and carries a leading `this` param (the stream), invoked
   * through compiler-emitted adapters. Results are +1.
   *
   * readable.push / readable.pushStr / readable.pushNull: Node's push —
   * buffers or delivers (bytes chunk borrowed; string converted utf8);
   * returns the below-hwm answer. readable.read: (recv, size — -1 for
   * absent) → Buffer|null union. pause/resume return recv +1 (`this`);
   * isPaused answers the flag. readable.pipe: (recv, dst, end) → dst +1,
   * fires 'pipe' on dst; readable.unpipe (recv[, dst]) → recv +1.
   * writable.write/writeStr: (recv, chunk[, cb]) → below-hwm bool (cb
   * MOVES when present, called after the user write completes).
   * writable.end: (recv, flags[, chunk][, cb]) → recv +1. cork/uncork are
   * void. stream.destroy/destroyErr: (recv[, err]) → recv +1.
   * stream.prop: (recv, name-literal) → the flag/number the name asks
   * for; stream.errored → Error|null union; readable.flowing →
   * bool|null union. All may leave a listener's exception pending
   * (dispatch runs user code synchronously, like emit). */
  | "readable.new"
  | "writable.new"
  | "duplex.new"
  | "transform.new"
  | "passthrough.new"
  /** Subclass initialization (`super(options?)` in a user `extends
   * Readable` constructor): same tail as the `.new` forms, prefixed with
   * the BORROWED receiver (the emitted subclass allocation — vtable and
   * display name stamped, state NULL until here). Overridden underscore
   * methods arrive as synthesized wrapper closures dispatching through
   * the vtable. Void result. */
  | "readable.init"
  | "writable.init"
  | "duplex.init"
  | "transform.init"
  | "passthrough.init"
  /** The dyn-options twins (a checked-dynamic options record — the JS
   * lane's `super(options)` forwarding and `new Readable(dynVar)`): the
   * option walk runs at RUNTIME with Node's reading rules. newDyn:
   * (optsDyn) → the fresh stream; initDyn: (recv, optsDyn, flags,
   * ...fallback wrapper closures in canonical order — the flags literal
   * names which ride, exactly the .init callback ABI). MAY THROW (a
   * consumed-but-unlowered option is the compile fence's runtime twin). */
  /** stream.finished(s, cb) — the callback form: the watcher fires once
   * at the terminal point with the finish status; the result is the +1
   * cleanup closure. stream.pipeline(count, s1..sn, cb): chains pipes,
   * propagates the first error by destroying the rest, calls cb after the
   * last 'close'; answers the destination +1. The Dyn twins take the
   * callback as a checked-dynamic VALUE (mustCall wrappers). */
  | "stream.finished"
  | "stream.finishedDyn"
  | "stream.pipeline"
  | "stream.pipelineDyn"
  /** node:stream/promises — the promise forms over the same machinery:
   * sp.finished: (s) → a pending void promise the terminal watcher
   * settles; sp.pipeline: (count, s1..sn) → the callback pipeline's
   * chaining/destroyer semantics settling a void promise (fulfilled on a
   * clean finish, rejected with the finish status otherwise). */
  | "sp.finished"
  | "sp.pipeline"
  /** node:stream/consumers — the promise consumers over the readable
   * machinery: (s) → a pending promise settled at the terminal point
   * with the accumulated result (sc.text: the utf8 decode, sc.json: the
   * parsed dyn — malformed input rejects with the parse's SyntaxError,
   * sc.buffer: the concatenated bytes) or rejected with the stream's
   * error / ERR_STREAM_PREMATURE_CLOSE. */
  | "sc.text"
  | "sc.json"
  | "sc.buffer"
  | "readable.newDyn"
  | "writable.newDyn"
  | "duplex.newDyn"
  | "stream.dynThis"
  | "stream.hookOwn"
  | "transform.newDyn"
  | "passthrough.newDyn"
  | "readable.initDyn"
  | "writable.initDyn"
  | "duplex.initDyn"
  | "transform.initDyn"
  | "passthrough.initDyn"
  | "readable.push"
  | "readable.pushStr"
  | "readable.pushNull"
  | "readable.pushU"
  | "readable.pushDyn"
  | "readable.unshift"
  | "readable.unshiftStr"
  | "readable.read"
  | "readable.readDyn"
  | "readable.objectMode"
  | "stream.destroyDyn"
  | "readable.pause"
  | "readable.resume"
  | "readable.setEncoding"
  /** push(chunk, enc) with a literal non-utf8 encoding, and the
   * defaultEncoding option's push side (how push(string) decodes —
   * Buffer.from(chunk, enc)); both carry the CANONICAL literal. */
  | "readable.pushStrEnc"
  | "readable.pushEncoding"
  /** for-await over a readable (the desugared loop's per-pass promise):
   * +1 promise of the next chunk — buffered content, the EOF sentinel
   * (empty Buffer / dyn undefined), or a rejection with the stream's
   * error. The Dyn twin boxes chunks by runtime tag (the JS lane).
   * readable.fromArr is Readable.from(array): a fully-seeded object-
   * entry stream (one whole chunk per element; strings per the flag).
   * readable.fromAgen is Readable.from(asyncGenerator): the same
   * object-entry stream, PULLING one entry per _read from the generator
   * instead of holding a parked array — Node's from() wrapper, including
   * its back-pressure (the loop stops when push() answers false) and its
   * _destroy (the generator is closed, so its finallys run). The second
   * argument says the yield type is string rather than bytes; the
   * frontend admits no other yield type, because the runtime pump reads
   * the generator's OUT slot directly and both of those are reference
   * kinds it can hand to the readable buffer unchanged. */
  | "readable.nextChunk"
  | "readable.nextChunkDyn"
  | "readable.fromArr"
  | "readable.fromAgen"
  | "readable.isPaused"
  | "readable.pipe"
  | "readable.unpipe"
  | "readable.flowing"
  | "writable.write"
  | "writable.writeStr"
  | "writable.writeU"
  | "writable.writeDyn"
  | "writable.end"
  | "writable.cork"
  | "writable.uncork"
  | "stream.destroy"
  | "stream.destroyErr"
  | "stream.prop"
  | "stream.errored"
  /** The underscore-method assignment surface (`r._read = fn` after
   * construction — Node's own-property shadow of the prototype method):
   * args [stream receiver (borrowed), callback closure (+1 moves)]. The
   * runtime slot the matching option callback fills swaps its closure
   * and invoke thunk; the next dispatch uses it (Node's timing). The
   * setters themselves never throw. */
  | "stream.setRead"
  | "stream.setWrite"
  | "stream.setFinal"
  | "stream.setDestroy"
  | "stream.setTransform"
  | "stream.setFlush"
  /** NodeJS.ErrnoException's `.code` read: borrowed error-hierarchy
   * receiver → the interned `string | undefined` union (type-directed
   * construction in the backend, the process.envGet pattern) — the errno
   * name where a throw site stamped one (fs, exec spawn/timeout,
   * process.kill, the spawn 'error' event), the undefined arm everywhere
   * else. Never throws. */
  | "error.code"
  /** node:assert (scr_assert.c; assert.match in scr_regex.c — every call
   * site carries a regex value, so the regex link switch is already on).
   * Failures throw a catchable AssertionError — a runtime %Error whose
   * name is "AssertionError" and whose code slot is "ERR_ASSERTION" — so
   * `instanceof Error`, `.name`, `.message`, and `.code` all answer like
   * Node's. Generated messages are Node's assertion_error.js scalar forms
   * byte-exactly (the short `a !== b` form, the stacked `+ actual
   * - expected` diff with the string `^` indicator, the inline-vs-block
   * not-equal split); composite deep failures carry the header line
   * without the rendered inspect diff (documented divergence).
   *
   * assert.ok: (pass, message) — the frontend computed the truthiness AND
   * the full message (the user's, or the compile-time source-text form —
   * assert.fail lowers here too with pass=false). assert.eqF64/eqStr/
   * eqBool: (a, b, negated, deep, msg, hasMsg) — Object.is comparison,
   * covering strictEqual/notStrictEqual and the scalar deepStrictEqual
   * pair; msg is a typed dummy ("" literal) when hasMsg is false (Node
   * distinguishes an omitted message from an empty one per operator).
   * assert.deepResult: (equal, negated, msg, hasMsg) — the verdict of a
   * frontend-synthesized structural comparison, turned into Node's throw.
   * assert.sameValue: Object.is over doubles (the deep-equal helpers'
   * number leaf; never throws). assert.match: (s, regex, negated, msg,
   * hasMsg) — a fresh exec from index 0. assert.throwsNone: (rejection,
   * ename, hasEname, msg, hasMsg) — the "Missing expected
   * exception|rejection" throw of assert.throws/rejects whose callback
   * returned (fulfilled) normally, with Node's ` (${expected.name})`
   * detail when the expected class or shape carries a name.
   * assert.throwsMismatch: (expectedName, error) — the wrong-class throw
   * of the assert.throws(fn, ErrorClass) form. assert.eqSym:
   * (a, b, negated, deep, msg, hasMsg) — strict equality over symbol
   * values, pointer identity with v24's "Symbol(desc)" stacked-diff
   * messages (scr_symbol.c, the assert.match pattern — symbol-typed
   * slots already flip the symbol link switch). assert.eqDyn:
   * (a, b, negated, deep, msg, hasMsg) — the whole quartet over
   * checked-dynamic operands (both slots dyn; the frontend boxes a
   * static side with dynFrom first): SameValue for the strict pair over
   * the dyn kinds (boxed-closure identity for functions), the structural
   * dyn walk for the deep pair, with assertion_error.js's messages —
   * scalar forms byte-exact, composites rendered compact:false/sorted
   * through the checked-dynamic tree and diffed with the real myers line printer.
   *
   * The assert.throws(fn, {name/code/message}) shape check
   * (expectedException over the static error surface): shapeBegin
   * stashes the caught error, shapeStr/shapeRe add one expected key each
   * (key ids 0 code / 1 message / 2 name; shapeRe lives in scr_regex.c —
   * its regex argument flips the regex link switch — and tests eagerly
   * so scr_assert.c stays libregexp-free), then shapeEnd throws Node's
   * deep-equal Comparison diff BYTE-EXACTLY (the bounded key set makes
   * the rendering enumerable) or the custom message.
   * assert.throwsRegex: (regex, error, msg, hasMsg) — the
   * assert.throws(fn, /re/) check over String(error), Node's
   * regex-mismatch message. assert.regexErrTest: doesNotReject's silent
   * regex predicate over String(error) (never throws).
   * assert.unwantedRejection: (error, msg, hasMsg) — doesNotReject's
   * "Got unwanted rejection" throw.
   * assert.ifErrorErr/F64/Str/Bool: assert.ifError's per-type throws
   * ("ifError got unwanted exception: " + the error's message/name or
   * the value's inspection) — the frontend routes null/undefined to a
   * no-op and everything else here (Node throws for falsy values too).
   * All arguments are borrowed. */
  | "assert.ok"
  | "assert.eqF64"
  | "assert.eqStr"
  | "assert.eqBool"
  | "assert.eqSym"
  | "assert.eqDyn"
  | "assert.deepResult"
  | "assert.sameValue"
  /* deepStrictEqual's pair memo over cycle-capable types: enter answers
   * true for a pair already being compared (Node's memo — equal cyclic
   * structures compare true); leave pops. */
  | "assert.deqEnter"
  | "assert.deqLeave"
  | "assert.match"
  | "assert.throwsNone"
  | "assert.throwsMismatch"
  | "assert.throwsRegex"
  | "assert.shapeBegin"
  | "assert.shapeStr"
  | "assert.shapeRe"
  | "assert.shapeEnd"
  | "assert.regexErrTest"
  | "assert.unwantedRejection"
  /** Node's expectsError over an error-INSTANCE expected (assert.throws/
   * rejects second argument): walk the expected dyn error's keys (name,
   * message, code — the %error marker skipped) and deep-compare each
   * against the caught value's; a mismatch throws the deep-equal
   * AssertionError (scr_assert.c). MAY THROW by design. */
  | "assert.expectsErrDyn"
  | "assert.ifErrorErr"
  | "assert.ifErrorF64"
  | "assert.ifErrorStr"
  | "assert.ifErrorBool"
  | "assert.ifErrorDyn"
  | "assert.refEqBytes"
  | "assert.refEqFn"
  | "assert.bytesDeepEq"
  /** util.inspect (scr_inspect.c — its own link switch, moduleUsesInspect):
   * the runtime half of the static rendering. Scalar formatters return +1
   * strings (insp.f64: JS ToString except -0; insp.str: the quoting
   * ladder + line splitting; insp.regex: /source/flags; insp.buffer:
   * <Buffer aa ..>). insp.error renders the STACKLESS [Name: message]
   * form with the code slot as its one property. insp.dyn walks the
   * checked-dynamic tree entirely in the runtime (its shape lives in the
   * value); insp.dynS is format's %s twin (dyn strings pass verbatim).
   * insp.jsval ([value, recurse, depth], --dynamic only) renders the
   * island scalars and THROWS a catchable TypeError on composites (the
   * may-throw seed set). begin/entry/moreItems/end drive the frame
   * engine from the compiler-synthesized per-type traversal helpers
   * (%util.insp.N — the deepStrictEqual precedent). */
  | "insp.f64"
  /** util.format %j over a checked-dynamic argument: the runtime dyn
   * walk (JS-exact stringify; root undefined/function prints
   * "undefined"; a handle in the tree throws the loud fence). */
  | "insp.jsonDyn"
  | "insp.str"
  | "insp.regex"
  | "insp.date"
  | "insp.buffer"
  | "insp.typed"
  | "insp.typedBig"
  | "insp.error"
  | "insp.errorx"
  | "insp.dyn"
  | "insp.dynS"
  | "insp.dynH"
  | "insp.fmtS"
  | "big.str"
  | "key.fromPkcs8"
  | "key.fromSpki"
  /** createSecretKey(bytes | string): the SYMMETRIC KeyObject. Same
   * value-model kind as the asymmetric one, because @types/node gives no
   * way to tell them apart — both spellings are just `KeyObject`. The
   * runtime carries which it is and every asymmetric operation refuses a
   * secret by that tag, exactly as Node does. Throws Node's RangeError on
   * an empty key. */
  | "key.secretBytes"
  | "key.secretStr"
  | "key.dh"
  | "key.sign"
  | "key.verify"
  | "key.pubRaw"
  | "key.raw"
  | "key.gen"
  | "key.jwkX"
  | "key.jwkD"
  | "key.isPriv"
  | "key.crv"
  | "key.signAsync"
  | "key.verifyAsync"
  | "key.genAsync"
  /** KeyObject.export({ format: "der", type }): the bool selects SPKI. */
  | "key.exportDer"
  /** The runtime curve number of a generateKeyPair type held in a variable. */
  | "key.curveNamed"
  /** crypto.encapsulate, one half per call: false the shared key (which runs
   * the encapsulation), true the ciphertext of that same one. */
  | "key.encap"
  | "key.decap"
  /** crypto.publicEncrypt, the one shape this runtime lowers: an RSA
   * public key (PEM string or DER/PEM Buffer — the two variants below),
   * PKCS#1 v2.1 OAEP padding, SHA-1 MGF1/label hash, empty label, a Buffer
   * plaintext. Not a KeyObject input — stateless and one-shot, scr_rsa_pubenc.c.
   * Every other publicEncrypt/publicDecrypt/privateEncrypt/privateDecrypt
   * shape stays refused (surfaces.ts). */
  | "rsa.publicEncrypt"
  | "rsa.publicEncryptLabel"
  | "big.add"
  | "big.sub"
  | "big.mul"
  | "big.div"
  | "big.rem"
  | "big.pow"
  | "big.shl"
  | "big.shr"
  | "big.and"
  | "big.or"
  | "big.xor"
  | "big.neg"
  | "big.not"
  | "big.cmp"
  | "big.eq"
  | "big.fromF64"
  | "big.fromDyn"
  | "big.toBigInt"
  | "big.fromStr"
  | "big.toF64"
  | "big.asIntN"
  | "big.asUintN"
  | "big.asIntNDyn"
  | "big.asUintNDyn"
  | "insp.dynSpread"
  | "insp.format"
  | "insp.jsval"
  | "insp.begin"
  /** util.inspect options (scr_inspect.c's InspOpts): optsPush installs an
   * options object (a DYN, read by the runtime with Node's defaults) as the
   * active set and saves the previous one; optsPop restores it. optDepth and
   * shown and rem read the entry cap of a composite. */
  | "insp.optsPush"
  | "insp.optsPop"
  /** customOpts(stylize): the options object a [util.inspect.custom] method receives, built from the active set with the
   * given dyn function as its `stylize`. customResult(ret, recurse, depth): what the inspect of an instance answers for a
   * custom method's return value: a string takes the current indentation on its newlines, anything else is inspected. */
  | "insp.customRegister"
  | "insp.customOpts"
  | "insp.customResult"
  | "dyn.getPrototypeOf"
  | "insp.styles"
  | "insp.colorTable"
  | "dyn.objectPrototype"
  | "dyn.primPrototype"
  | "dyn.primInstanceOf"
  | "http.isNativeAgent"
  | "https.caText"
  | "dyn.primInit"
  | "dyn.unwrapPrimStr"
  | "dyn.setPrototypeOf"
  | "dyn.toObject"
  | "dyn.unwrapPrim"
  | "dyn.objectCtor"
  /** A bare String/Number/Boolean/Array/Function/Object constructor read as a value: the runtime's builtin function box (arg = table index). */
  | "dyn.builtinCtor"
  | "insp.optDepth"
  | "insp.shown"
  | "insp.rem"
  | "insp.entry"
  /** The frame entries for a compiled class instance's run-time property
   * table (args: the `%props` dyn table, recurse, depth) — one per
   * ENUMERABLE key, in JS own-key order, emitted right after the
   * declared fields' entries — TWICE, because OrdinaryOwnPropertyKeys puts
 * every ARRAY-INDEX key ahead of every string key ACROSS THE WHOLE
 * object and the declared fields sit between the two halves. The fourth
 * argument selects the half: true for the index keys (emitted before the
 * fields), false for the rest (after). An accessor renders `[Getter]` /
   * `[Setter]` / `[Getter/Setter]` and is NOT invoked, which is Node's
   * answer. Never throws. */
  | "insp.clsProps"
  | "insp.key"
  | "insp.moreItems"
  /* Circular references over cycle-capable composites (recursive record/
   * class types): circCheck answers a value's circular id when it is
   * already on the traversal stack (0 otherwise), seenPush/refWrap
   * bracket the frame (refWrap adds Node's "<ref *N> " prefix to values
   * the walk found circular), circular renders "[Circular *N]". */
  | "insp.circCheck"
  | "insp.seenPush"
  | "insp.refWrap"
  | "insp.circular"
  | "insp.end"
  /** node:string_decoder's utf8 StringDecoder (scr_string.c): the decoder
   * value is a one-field record whose f64 PACKS the pending partial
   * sequence (count + up to 3 raw bytes — Node buffers at most 3 for
   * every encoding); the frontend's interned %strdec helpers thread it,
   * with the decoder's CANONICAL encoding name first, through these pure
   * functions. write: (enc, pending, chunk) → the decoded complete
   * prefix of pending+chunk (+1); next: (enc, pending, chunk) → the
   * packed NEW pending; end: (enc, pending) → the buffered partial's
   * flush (+1). Node-exact per encoding (oracle-pinned); none throws. */
  | "strdec.write"
  | "strdec.next"
  | "strdec.end"
  | "strdec.encOf"
  | "arrlike.from"
  | "arrlike.fromRead"
  /** node:readline's question/close slice (scr_readline.c, linked under
   * the events gate — these fns imply moduleUsesProcessEvents). The
   * interface value is an f64 handle (the Timeout-id precedent).
   * rl.create: [] → f64 — createInterface({ input: process.stdin,
   * output: process.stdout }), registering the unit's shared stdin
   * consumer (an OPEN interface keeps the loop alive until close/EOF,
   * Node's semantics). rl.question: [handle, query, cb] — writes the
   * query to stdout (Node writes under pipes too) and delivers the next
   * line's text through a backend-picked adapter (zero-param or
   * (answer: string)); THROWS Node's "readline was closed" on a closed
   * interface (may-throw). rl.close: [handle] — fires 'close' listeners
   * SYNCHRONOUSLY (Node's inline emit) and detaches the consumer (the
   * loop stops waiting on fd 0). rl.onClose: [handle, cb] — a zero-arg
   * listener (moves); stdin EOF closes every open interface with the
   * buffered partial line DISCARDED, like Node. */
  | "rl.create"
  | "rl.question"
  | "rl.close"
  | "rl.onClose"
  /** node:timers/promises — the promisified pair (scr_async.c, beside
   * the timer heap they ride): tp.setTimeout: [ms] → a pending void
   * promise a one-shot heap timer fulfills (the loop's timer phase, FIFO
   * against equal deadlines like Node); tp.setImmediate: [] → the same
   * through the immediate queue (fires before due timers of later loop
   * turns, Node's check phase). Neither throws. */
  | "tp.setTimeout"
  | "tp.setImmediate"
  /** timers/promises setTimeout(delay, value[, options]) with a value or options:
   * tp.setTimeoutV = [ms, value, refed], tp.setTimeoutVS = [ms, value, signal, refed]
   * (scr_tp_set_timeout_v in scr_abort.c). The promise inner is the value type. */
  | "tp.setTimeoutV"
  | "tp.setTimeoutVS"
  | "tp.setTimeoutVoid"
  | "tp.setTimeoutVoidS"
  /** timers/promises setInterval as a for-await iterable (scr_tp_interval.c):
   * tp.intervalOpen = [ms, refed] / tp.intervalOpenS = [ms, signal, refed]
   * arm the interval once and return its record (an f64 handle);
   * tp.intervalNext = [h] is the promise of one tick (AbortError on abort);
   * tp.intervalClose = [h] clears it and releases the record; tp.intervalCloseP
   * is the same close answering the promise the loop awaits; tp.intervalAwaitClose
   * = [h] says whether the exit must await it (false after a rejected next()). */
  | "tp.intervalOpen"
  | "tp.intervalOpenS"
  | "tp.intervalNext"
  | "tp.intervalClose"
  | "tp.intervalCloseP"
  | "tp.intervalAwaitClose"
  /** node:diagnostics_channel (scr_dc.c, linked when any dc.* appears —
   * the zlib gating precedent): a process-global name→channel registry;
   * channel values are f64 handles (types.ts maps Channel to F64, the
   * readline.Interface pattern). Subscribers are dyn function values —
   * identity-compared by unsubscribe, called (message, name) by publish
   * over a SNAPSHOT of the list (a subscriber unsubscribing itself
   * mid-publish still lets its siblings fire, Node's behavior). dc.publish
   * MAY THROW: a subscriber's throw propagates out of publish (catchable
   * there) where Node routes it to triggerUncaughtException — the
   * documented divergence. subscribe/unsubscribe throw Node's
   * ERR_INVALID_ARG_TYPE TypeError for non-function subscribers. */
  | "dc.channel"
  | "dc.channelDyn"
  | "dc.tracingChannelDyn"
  | "dc.boxChan"
  | "dc.boxTc"
  | "dc.unboxChan"
  | "dc.unboxTc"
  | "dc.subscribe"
  | "dc.unsubscribe"
  | "dc.hasSubscribers"
  | "dc.publish"
  | "dc.chanSubscribe"
  | "dc.chanUnsubscribe"
  | "dc.chanHasSubscribers"
  | "dc.chanName"
  /** TracingChannel (dc.tracingChannel): a registry entry of the five
   * event channels, an f64 handle like Channel (types.ts). tcSubscribe/
   * tcUnsubscribe walk a dyn handlers object's five event keys (truthy
   * non-function slots throw the per-channel ERR_INVALID_ARG_TYPE);
   * tcTraceSync/tcTraceCallback/tcTracePromise run Node's publish choreography in C over
   * dyn values (fn, ctx, thisArg, args-array) with thisArg bound as the
   * ambient receiver — the traced call's throw and any subscriber throw
   * both propagate (MAY THROW). tcTraceCallback wraps args[position] in a
   * native error/result + asyncStart/asyncEnd publisher and throws Node's
   * TypeError when that slot is not callable. tracingChannelOf is the
   * five-Channel collection form of the constructor. */
  /** setImmediate as a first-class dyn value (scr_async.c): a minted dyn
   * callable scheduling args[0](args[1..]) on the immediate queue — the
   * Node-suite traceCallback shape (`traceCallback(setImmediate, ...)`).
   * Calling it validates the callback (the dyn call machinery); minting
   * never throws. */
  | "timers.setImmediateFnValue"
  /** setTimeout / setInterval as first-class dyn values (scr_async.c): one
   * immortal native closure each, so the global is equal to itself; calling
   * the value schedules args[0](args[2..]) after ToNumber(args[1]) and answers
   * the clearable handle. Minting never throws. */
  | "timers.setTimeoutFnValue"
  | "timers.setIntervalFnValue"
  /** structuredClone as a first-class dyn value (scr_json.c): zero arguments
   * throw the ERR_MISSING_ARGS the static spelling throws. Never throws to
   * mint. */
  | "dyn.structuredCloneFnValue"
  /** `new Promise(setImmediate)` (the Node-suite early-exit shape): a
   * fresh promise an immediate fulfills with the undefined dyn value —
   * the executor IS setImmediate, so resolve rides the immediate queue
   * (scr_async.c). Never throws. */
  | "timers.immediatePromise"
  | "dc.tracingChannel"
  | "dc.tracingChannelOf"
  | "dc.tcChannel"
  | "dc.tcHasSubscribers"
  | "dc.tcSubscribe"
  | "dc.tcUnsubscribe"
  | "dc.tcTraceSync"
  | "dc.tcTraceCallback"
  /** tracePromise (scr_dc.c): start publish, the traced call, a wrap of
   * non-promise results, the end publish, and a REACTION FIBER that
   * awaits the traced promise and publishes asyncStart/asyncEnd (error
   * first on rejection) before settling the returned promise<dyn> with
   * the passed-through outcome. MAY THROW (the traced call and the
   * synchronous publishes). */
  | "dc.tcTracePromise"
  /** AsyncLocalStorage (node:async_hooks — scr_async.c): stores are f64
   * handles; contexts are immutable fiber-carried snapshots (spawned
   * fibers inherit the spawner's — Node's init-time capture). run/exit
   * enter (or clear) the store, call the dyn function with forwarded
   * arguments, and restore (the finally); getStore answers the current
   * dyn value or undefined; enterWith installs with no restore point.
   * run/exit MAY THROW (the callback's own throws propagate). */
  /** `await v` over a checked-dynamic VALUE (scr_async.c): a dyn promise
   * adopts (rejections re-throw — MAY THROW), anything else takes JS's
   * one-microtask non-thenable await and answers itself. Only emitted
   * inside async bodies (the frontend's isAsync gate). */
  | "async.awaitDyn"
  /** The bare one-microtask hop (scr_await_hop): `await v` over a typed
   * NON-promise value — JS awaits non-thenables through exactly one
   * microtask turn and yields the value itself. Never throws. */
  | "async.hop"
  /** The promise payload-conversion MEMO (scr_async.c). A promise's
   * payload slot is typed per kind, so `Promise<T>` entering a
   * `Promise<unknown>` slot is bridged by an emitted async adapter that
   * awaits the source and converts what comes out -- a FRESH promise,
   * where JavaScript's assignment creates none. These three make the
   * bridge idempotent, keyed by the (source promise, adapter id) PAIR, so
   * the same source always converts to the same object and every pointer
   * identity site answers what Node answers. `adaptPut` files its third
   * argument and passes it through (+1); `adaptGet` answers the filed
   * promise (+1) and is only ever reached under `adaptHas`. None throws. */
  | "promise.adaptHas"
  | "promise.adaptGet"
  | "promise.adaptPut"
  /** Declaration claim of a promise whose payload representation differs
   * (scr_promise_claim): args (source promise, adapter id, closure of the
   * conversion helper); answers the derived promise +1, memoised per
   * (source, id), settling inside the source's own settle. The helper
   * reads the settled payload with the four accessors below (no await,
   * so it returns an already-settled promise). None throws. */
  | "promise.claim"
  /** `Promise<T>` cast to `Promise<unknown>` and back: the SAME promise (scr_async.c). asDyn(source, T's id, claim closure converting T to the
   *  unknown value); asTyped(source, adapter id, claim closure converting the unknown value to T, T's id). */
  | "promise.asDyn"
  | "promise.asTyped"
  | "promise.payloadF64"
  | "promise.payloadBool"
  | "promise.payloadStr"
  | "promise.payloadRef"
  | "als.new"
  | "als.get"
  | "als.run"
  | "als.exitRun"
  | "als.enterWith"
  | "als.disable"
  /** Channel.bindStore/unbindStore/runStores (scr_dc.c): the
   * AsyncLocalStorage integration — set-semantics bindings per store,
   * runStores entering every bound store with transform(data) around the
   * publish and the callback (MAY THROW: transforms, subscribers, and
   * the callback all run). */
  | "dc.chanBindStore"
  | "dc.chanUnbindStore"
  | "dc.chanRunStores"
  /** process warnings (scr_lib.c): onWarning/offWarning register dyn
   * listeners; emitWarning applies Node's full argument grammar over the
   * call's dyn argument vector (ERR_INVALID_ARG_TYPE TypeErrors — MAY
   * THROW; a listener throw propagates too) and always prints Node's
   * stderr report. Emission is synchronous (SEMANTICS.md). */
  | "process.onWarning"
  | "process.offWarning"
  | "process.emitWarning"
  /** The export object of a CommonJS module in a require cycle, while its init runs: a read of a property it does not
   * have yet warns as Node does. args: [exports]. */
  | "cjs.cycleLoading"
  | "cjs.cycleLoaded"
  /** util.deprecate's wrapper warning: the emitWarning argument vector, once
   * per code (Node's codesWarned set; no code, no dedup here). */
  | "util.deprecationWarn"
  /** process.on/once('unhandledRejection', fn): registers a dyn listener
   * the checkpoint report dispatches per never-observed rejection —
   * (reason, promise) — instead of printing and exiting 1 (scr_async.c).
   * The bool second arg is `once` (auto-removed after one delivery,
   * Node's once); off/removeListener remove by closure identity, the
   * offWarning stance. Throws Node's ERR_INVALID_ARG_TYPE on a
   * non-function. */
  | "process.onUnhandledRejection"
  | "process.offUnhandledRejection"
  /** process.on/once/off('rejectionHandled', fn): the sibling registry.
   * A handler attached after unhandledRejection delivery fires the event
   * once. Dispatch is synchronous at the attach, with the promise,
   * Node's payload. */
  | "process.onRejectionHandled"
  | "process.offRejectionHandled"
  /** The Number statics with a static C implementation (scr_lib.c): one
   * f64 arg → bool, JS-exact BY CONSTRUCTION — Number.isFinite/isNaN/
   * isInteger/isSafeInteger never coerce, and the frontend routes only
   * f64-typed arguments here (other static types fence). None throws. */
  | "number.isFinite"
  | "number.isNaN"
  | "number.isInteger"
  | "number.isSafeInteger"
  /** Date, the composed slice (scr_lib.c). Date VALUES have no
   * representation — exactly `Date.now()` and the composed
   * `new Date(ms?).toISOString()` forms lower. date.now is Node's integer
   * milliseconds since epoch (never throws); date.toISOString formats one
   * f64 millisecond time value with Node's exact rules (UTC,
   * YYYY-MM-DDTHH:mm:ss.sssZ, expanded ±YYYYYY years outside 0–9999,
   * ToInteger truncation of fractional ms) and THROWS Node's "Invalid
   * time value" RangeError on NaN / out-of-range input (may-throw seed).
   * Results: f64 / owned (+1) string. */
  | "date.now"
  /** The immortal PromiseConstructor singleton (scr_opaque.c): what the bare
   * global `Promise` identifier lowers to when it is used as a VALUE, so a
   * `PromiseConstructor`-typed slot (mysql2's `Connection.promise(impl?)`) can be
   * filled. No arguments; the result is the `opaque` handle, never NULL. */
  | "opaque.promiseCtor"
  | "date.toISOString"
  /** The composed `new Date(dateString).getTime()` read and Date.parse(string): one borrowed
   * string, f64 milliseconds since epoch. The parser is V8's (scr_lib.c): the ES5 ISO
   * date-time grammar, then the legacy grammar V8 accepts, with a zone-less date-time read as
   * local time. Never throws. */
  | "date.parseGetTime"
  /** `Date.UTC(...)` — seven f64 arguments (the frontend completes the
   * spec's defaults for omitted trailing parts: month 0, date 1, time
   * parts 0), the spec's MakeDay/MakeTime/TimeClip exactly: 0–99 years
   * map to 1900+year, out-of-range months/dates roll over, non-finite
   * parts and out-of-range results answer NaN. Never throws. */
  | "date.utc"
  /** The composed `new Date(ms?).getHours()` read — the first LOCAL-time
   * field on this surface, and the reason it is separate from every UTC
   * entry above: it is not a pure function of its milliseconds. The
   * runtime asks the HOST's zone database for the offset AT THAT INSTANT
   * (so DST and historical changes are the platform's answer, exactly as
   * Node takes ICU's), then reads HourFromTime of the shifted value: an
   * f64 in 0..23. NaN for NaN / out-of-range ms, and for an instant the
   * platform's `localtime` cannot express (the declared divergence in
   * scr_lib.c). Never throws. */
  | "date.getHours"
  /** Date VALUES (scr_date.c). `date.new` TimeClips an f64 and comes back
   * +1; `date.newStr` runs the SAME parser date.parseGetTime uses, so a
   * value and a composed read of one string cannot disagree.
   * `date.value` is getTime()/valueOf() over a borrowed receiver. The
   * seven UTC field reads take the TIME VALUE (composed with date.value
   * at the lowering), are pure arithmetic with no host state, and answer
   * NaN on an invalid Date. None of them throws. The LOCAL field reads
   * are deliberately absent -- see lower-classes.ts's constructor note.
   *
   * That purity is about each call's OWN code, not about the attestation:
   * LIB_NONDETERMINISTIC_PREFIXES's "date." entry sweeps this whole family
   * on purpose (see that table's policy comment above it, written before
   * this slice existed), so all ten still demote `deterministic` and are
   * denied only by an explicit fence -- surfaces.ts's AMBIENT_SURFACE_FNS
   * carries one stdlib.date.* row per spelling above. */
  | "date.new"
  | "date.newStr"
  /** new Date(y, mo, d, h, mi, s, ms): LOCAL wall time (2-digit-year rule,
   * overflow normalisation, UTC(t) with the spec's gap/overlap rule). Reads
   * the host zone, so it shares the local getters' machine-state story. */
  | "date.newParts"
  /** Every Date setter: (receiver, opcode, argc, a0..a3) -> the new time
   * value; MUTATES the handle. The opcode table lives in scr_date.c. */
  | "date.set"
  | "date.value"
  | "date.getUTCFullYear"
  | "date.getUTCMonth"
  | "date.getUTCDate"
  | "date.getUTCHours"
  | "date.getUTCMinutes"
  | "date.getUTCSeconds"
  | "date.getUTCMilliseconds"
  /** getUTCDay/getDay's weekday over a time value, pure arithmetic. */
  | "date.getUTCDay"
  /** LocalTime(t) as a time value, and getTimezoneOffset: both read the
   * HOST's zone database (scr_date.c), so unlike the UTC reads above they
   * are machine state. The local field getters lower as the UTC getters
   * applied to date.localTime. */
  | "date.localTime"
  | "date.tzOffset"
  /** String(date): Date.prototype.toString over a time value. Throws a
   * catchable Error for a zone whose long display name needs ICU data. */
  | "date.toString"
  /** The other formatters over a time value: (ms, kind) with kind 1 toDateString,
   * 2 toTimeString, 3 toUTCString, 4/5/6 toLocale{,Date,Time}String (en-US, no
   * arguments). Never throws. Linked with the zone-name table (moduleUsesDateFmt). */
  | "date.format"
  /** toLocale{,Date,Time}String(locales, options) (kind 4 / 5 / 6) and Intl.DateTimeFormat#format (kind 7):
   * (ms, kind, locales text, option name / tagged value string[]) -> string, every ICU locale (scr_date_intl.c over
   * scr_dtf.c). A catchable RangeError/TypeError for what Node throws on. */
  | "date.formatOpts"
  /** The same with the options as a checked-dynamic (any / unknown typed) value: args ms, kind, locales text, options. */
  | "date.formatOptsDyn"
  /** String(bytes): Buffer decodes utf8, a plain Uint8Array joins its
   * elements with commas, a DataView is "[object DataView]"; an unstamped
   * value throws a catchable Error (the Buffer-ness is unknown). */
  | "bytes.jsString"
  /** The fs option forms and friends (scr_lib.c), all throwing catchably
   * like the rest of sync fs. mkdirRecursiveSync is Node's recursive
   * algorithm (try mkdir, EEXIST-dir is fine, ENOENT creates the parent
   * first — errors report Node's errno at Node's path, EEXIST at a file
   * target, ENOTDIR at the full path past a file); the first-created-dir
   * return value has no lowering (statement position only, frontend-
   * fenced). rmOptsSync is rmSync with (recursive, force) bools: force
   * swallows ENOENT, recursive removes trees post-order, a directory
   * without recursive throws the EISDIR-worded error (divergence 13's
   * wording note). mkdtempSync appends the six X's and returns the
   * created path (+1). accessSync takes the F_OK/R_OK/W_OK/X_OK bits as
   * one f64 (the frontend bakes fs.constants.* as literals and completes
   * an omitted mode to 0). readFdSync/readFdSyncBytes are the
   * readFileSync(fd[, "utf8"]) forms — a read(2) loop to EOF on the fd
   * (the stdin path); errors carry Node's no-path message shape. */
  | "fs.mkdirRecursiveSync"
  | "fs.rmOptsSync"
  /** rmOptsSync's maxRetries/retryDelay form (path, recursive, force,
   * maxRetries, retryDelay): Node's linear-backoff retry on
   * EBUSY/EMFILE/ENFILE/ENOTEMPTY/EPERM — the tmpdir-harness shape
   * rmSync(p, { maxRetries: 3, recursive: true, force: true }). */
  | "fs.rmRetrySync"
  | "fs.mkdtempSync"
  | "fs.accessSync"
  | "fs.readFdSync"
  | "fs.readFdSyncBytes"
  /** isatty(3) over an fd literal (0/1/2 — process.stdin/stdout/stderr
   * .isTTY reads). A real boolean: false where Node's non-TTY streams
   * expose undefined (documented divergence). Never throws. */
  | "process.isTTY"
  /** process.stdin.destroy(): a deliberate no-op (no stream machinery
   * exists to tear down; documented in SEMANTICS.md). */
  | "process.stdinDestroy"
  /** process.stdin.setRawMode(mode) — one borrowed bool arg, void. On a
   * TTY stdin: termios raw mode on/off (libuv's UV_TTY_MODE_RAW flag set,
   * the mode Node's setRawMode(true) applies; false restores the entry
   * state). On a NON-TTY stdin Node's process.stdin has no such method at
   * all, so the call throws Node's exact catchable TypeError
   * ("process.stdin.setRawMode is not a function") — the may-throw seed
   * carries it. */
  | "process.stdinSetRawMode"
  /** Terminal width over an fd literal (1/2 — process.stdout/stderr
   * .columns): ioctl(TIOCGWINSZ). The result is the module's interned
   * `number | undefined` union — a non-TTY stream (or an ioctl refusal)
   * yields the undefined arm, exactly Node's missing `.columns`. Never
   * throws. */
  | "process.columns"
  /** String surface with scr_lib.c implementations. fromCharCode takes
   * ONE f64[] arg (the frontend packs plain arguments into an array
   * literal, or forwards a whole-array spread — the path.join
   * convention) and builds the string from UTF-16 code units: each code
   * goes through ToUint16, adjacent surrogate pairs combine into one
   * code point, and LONE surrogates become U+FFFD (divergence 1's
   * storage policy — printed output still matches Node byte-for-byte).
   * lastIndexOf is the one-argument form: the LAST occurrence as a
   * UTF-16 index (-1 when absent; the empty needle finds the length,
   * per spec). Borrowed args; +1 string / plain f64; neither throws. */
  | "string.fromCharCode"
  | "string.lastIndexOf"
  /** s.replace(str, str) / s.replaceAll(str, str); args [s, pat, rep, all]. */
  | "string.replaceStr"
  /** String.raw(template, ...subs): the raw literals array (a string[]
   * read off the template record) interleaved with the PRE-STRINGIFIED
   * substitutions (the frontend applies the static ToString and packs
   * them into one string[] literal) — extra substitutions drop, missing
   * ones skip, the spec's loop exactly (scr_array.c). Borrowed args;
   * +1 string; never throws. */
  | "string.raw"
  /** WHATWG TextDecoder.decode over u8 bytes (scr_bytes.c): utf-8 with
   * default options — the same maximal-subpart replacement decode as
   * Buffer.toString("utf8"), with the leading BOM stripped (the one
   * behavioral difference; ignoreBOM defaults to false). Only the
   * COMPOSED `new TextDecoder().decode(bytes)` form lowers — decoder
   * values have no representation. TextEncoder.encode needs no libFn:
   * `new TextEncoder().encode(s)` lowers to buffer.fromStr(s, "utf8")
   * (identical bytes — ScrStr storage is well-formed UTF-8). Borrowed
   * arg; owned (+1) string; never throws. */
  | "text.decode"
  /** `new TextEncoder()` / `new TextDecoder()`: the instance IS a string
   * (types.ts), and these two answer the two IMMORTAL strings the runtime
   * holds for them (scr_text_encoder_value / scr_text_decoder_value)
   * instead of a fresh "utf-8" — so the boundary can tell a codec from a
   * string when it escapes into the checked-dynamic tree (scr_dyn_new_str
   * boxes exactly those two as a handle). No arguments; +1 (immortal, so a
   * no-op count); never throws. */
  | "text.encoder"
  | "text.decoder"
  /** `new TextDecoder(label, { fatal, ignoreBOM })` with literal utf-8 options: the immortal
   * decoder string for the flags (bit 0 fatal, bit 1 ignoreBOM); the flags ride the value so a
   * stored decoder keeps them. No runtime input; +1 (immortal); never throws. */
  | "text.decoderOpt"
  /** `new TextDecoder(canonical, { fatal, ignoreBOM })` for a CONSTANT WHATWG encoding name the
   * lowering resolved (args: the name string, the flags as a number): the immortal codec of that
   * encoding and flags (scr_text_decoder_named). No runtime input; +1 (immortal); never throws. */
  | "text.decoderNamed"
  /** The canonical encoding name of a codec value (scr_text_codec_encoding): a fresh +1 string. Never throws. */
  | "text.codecEncoding"
  /** decode(bytes) on a decoder value with flags (scr_text_decode_opt): fatal validation throws
   * the TypeError ERR_ENCODING_INVALID_ENCODED_DATA; a BOM is stripped unless ignoreBOM. May throw. */
  | "text.decodeOpt"
  | "text.decodeOptDyn"
  /** decode of a typed array or ArrayBuffer of ANY element kind on a decoder value (scr_text_decode_view): the
   * view's own bytes (len elements of elem_size bytes). Fatal validation throws the TypeError. */
  | "text.decodeView"
  /** A STORED decoder: a fresh heap codec for a canonical name and flags (+1). Carries the streaming state. Never throws. */
  | "text.decoderNew"
  /** decode(bytes, flag) on a stored decoder (scr_text_decode_state): flag 1 streams (keeps the pending state), 0 flushes. Fatal errors throw. */
  | "text.decodeState"
  | "text.decodeStateDyn"
  /** decode() / decode(undefined) on a stored decoder: the flag decides flush (0) or keep (1). */
  | "text.decodeEnd"
  /** decode(bytes, { stream: true }) on a COMPOSED decoder: a fresh decoder whose state is dropped after the call. */
  | "text.decodeFresh"
  | "text.decodeFreshDyn"
  /** The fatal and ignoreBOM flags of a decoder value (a boolean read of the immortal). Never throws. */
  | "text.decoderFatal"
  | "text.decoderIgnoreBOM"
  /** The wider sync fs slice (scr_lib.c), all throwing catchably with
   * Node's errno message shapes and `.code` stamped like the rest of
   * sync fs. unlink/chmod/chown wrap the syscalls 1:1 (Node reports the
   * syscall's own name). copyFileSync copies contents into a fresh (or
   * truncated) destination carrying the SOURCE's mode (libuv's
   * uv_fs_copyfile behavior); its errors carry BOTH paths — Node's
   * "copyfile 'src' -> 'dest'". lstatSync is statSync without following
   * a trailing symlink (Node reports lstat); stats.isSymbolicLink /
   * stats.mtimeMs are pure reads on the widened snapshot (mtimeMs is
   * milliseconds with the nanosecond fraction, Node's arithmetic).
   * writeFileModeSync is writeFileSync(path, data, { mode }): the mode
   * applies at CREATION only (open(2) with O_CREAT, umask applying),
   * exactly Node — an existing file keeps its permissions. mkdirModeSync
   * / mkdirRecursiveModeSync are the mkdirSync option forms with an
   * explicit mode (the recursive walk passes it to every directory it
   * creates, like Node's). */
  | "fs.unlinkSync"
  | "fs.renameSync"
  | "fs.chmodSync"
  | "fs.chownSync"
  | "fs.copyFileSync"
  | "fs.lstatSync"
  /** fs.openSync(path, flags) → the raw fd as f64, and fs.closeSync(fd)
   * — the pair behind spawn's fd-stdio form. flags is Node's string
   * grammar ("r", "w", "a" and the +/x variants; unknown flags throw
   * Node's ERR_INVALID_ARG_VALUE TypeError text). Both throw Node-shaped
   * fs errors (openSync ENOENT/EACCES..., closeSync EBADF). */
  | "fs.openSync"
  | "fs.readSync"
  | "fs.closeSync"
  /** fs.createReadStream(path) / fs.createWriteStream(path) — a file
   * source and a file sink UNDER the node:stream machinery: the results
   * are ordinary `%Readable` / `%Writable` values whose _read/_write/
   * _destroy the runtime supplies natively, so pipe/pipeline/for-await/
   * backpressure/event order are the shared implementation. Every
   * syscall is deferred by one stream tick, so an open(2) failure is an
   * 'error' EVENT (a pipeline REJECTS; nothing throws at the call) —
   * these are NOT may-throw. The OPTIONS forms (start/end/encoding/
   * highWaterMark/flags/fd/autoClose) are not this surface: they fence
   * by arity. */
  | "fs.readStream"
  | "fs.readStreamOpts"
  | "fs.writeStreamOpts"
  | "fs.writeStream"
  /** fs.watch(path, listener?) → an FSWatcher handle (scr_watch.c —
   * linked, and scr_watch_install() emitted, only when these appear on
   * the IR; moduleUsesFsWatch is the switch). The path opens NOW —
   * failure throws Node's fs error synchronously ("ENOENT: ..., watch
   * 'x'", the polling-fallback catch shape) — and the unit's kqueue
   * (EVFILT_VNODE) delivers "rename"/"change" through the loop's watch
   * hook. The callback (nullable) MOVES in with an adapter per listener
   * shape (zero-param, or the (eventType: string) form — runtime-
   * provided); an open watcher keeps the loop alive until watcher.close()
   * (idempotent, receiver borrowed, statement position only). */
  | "fs.watch"
  | "fs.watchCb"
  | "watcher.close"
  /** The AbortController / AbortSignal value surface (scr_abort.c —
   * link-gated by moduleUsesAbortSignal). newController mints the
   * controller AND its one signal; `signal` answers that same object on
   * every read. `abort` with no reason mints the AbortError DOMException
   * (WebIDL legacy code 20) in the runtime; `abortReason` stores the dyn
   * it is given BY REFERENCE — Node leaves signal.reason === err with
   * .code intact, and rebuilding the error from its message would
   * silently drop .code. The FIRST abort wins: a second is a no-op that
   * does not change the reason, which is what makes abort()-after-the-
   * operation-completed quiet rather than a late rejection. `on` MOVES the
   * listener closure in and ignores a repeat of the same callback
   * (EventTarget keys its set on (type, callback, capture)); `off` removes
   * by identity and RELEASES, which is the difference between a remove
   * and a leak. */
  | "abort.newController"
  // AbortSignal.timeout(ms) (+1; unref'd timer, TimeoutError) and AbortSignal.any(signals) (+1).
  | "abort.timeout"
  | "abort.any"
  | "abort.signal"
  | "abort.abort"
  | "abort.abortReason"
  | "abort.aborted"
  | "abort.reason"
  | "abort.on"
  | "abort.off"
  /** signal.throwIfAborted(): throws the signal's own reason when aborted (may-throw). */
  | "abort.throwIfAborted"
  /** The Event value surface (scr_event.c). `new` takes the type string and
   * the three init booleans; the getters borrow the receiver; the listener
   * form `abort.onEv` MOVES a closure whose ABI is (closure, event) in,
   * with the third argument = once and the fourth = Node's
   * kResistStopPropagation (events.addAbortListener sets it). */
  | "evt.new"
  | "evt.newMissing"
  | "evt.newDyn"
  | "evt.type"
  | "evt.defaultPrevented"
  | "evt.cancelable"
  | "evt.bubbles"
  | "evt.composed"
  | "evt.isTrusted"
  | "evt.timeStamp"
  | "evt.eventPhase"
  | "evt.cancelBubble"
  | "evt.returnValue"
  | "evt.target"
  | "evt.currentTarget"
  | "evt.hasTarget"
  | "evt.hasCurrentTarget"
  | "evt.composedPath"
  | "evt.preventDefault"
  | "evt.stopPropagation"
  | "evt.stopImmediate"
  | "evt.setCancelBubble"
  | "evt.setReturnValue"
  | "evt.init"
  | "evt.missingType"
  | "abort.onEv"
  /** The static fetch surface (scr_fetch_static.c). Four call entry
   * points rather than sentinel arguments, the abort.abort /
   * abort.abortReason precedent: an omitted body is not an empty one (a
   * POST with content-length 0 is a DIFFERENT request from a GET) and an
   * omitted signal is not an unaborted one, so the presence lives in the
   * NAME where the IR's arity check can see it. Every one answers a
   * `promise of response` — fetch settles when the HEAD arrives, which is
   * where Node settles it too. */
  | "fetch.go"
  | "fetch.goBody"
  | "fetch.goSignal"
  | "fetch.goBodySignal"
  /** The two header-list builders the call emits in front of itself:
   * `headersNorm` folds a written object literal's names, `headersFromDyn`
   * walks a `Record<string, string>` VALUE at runtime. Both answer the
   * same flat [name, value, ...] string array, so the fold happens in
   * exactly one place. A string BODY needs no row of its own: it lowers
   * through buffer.fromStr with an explicit "utf8", which is the same
   * conversion `Buffer.from(s)` makes and is fetch's encoding for one. */
  | "fetch.headersNorm"
  | "fetch.headersFromDyn"
  /** A `RequestInit` VALUE. The same four-way presence split as the call
   * entry points, and for the same reason. `goInit` is the call that takes
   * one; `goValue` is the entry the `fetch`-as-a-VALUE closure calls, and
   * it is the only row whose two arguments are UNIONS (`string | Request |
   * URL` and `RequestInit | undefined` — the shapes the ambient signature
   * spells), unpacked by tag in the backends. */
  | "fetch.initNew"
  | "fetch.initNewBody"
  | "fetch.initNewSignal"
  | "fetch.initNewBodySignal"
  | "fetch.goInit"
  | "fetch.goInitOpt"
  | "fetch.goUnion"
  | "fetch.goUnionInit"
  | "fetch.goValue"
  /** `init.dispatcher = d` — undici's proxy engine written onto a
   * RequestInit VALUE. The only WRITE in the whole fetch surface, and the
   * arguments are the init, the program's own `dispatch` closure (or the
   * UNION carrying it, when the slot is optional) and the two integers
   * that are its proved C signature. `Opt` is the `Dispatcher | undefined`
   * spelling: the undefined arm CLEARS the dispatcher and dials direct,
   * which is where Node puts an `undefined` dispatcher — and the arm is
   * chosen by TAG, never by truthiness, because `null`/`0`/`false`/`''`/`NaN`
   * are all errors in the oracle and a truthiness test would dial DIRECT
   * on every one of them. */
  | "fetch.initDispatch"
  // `init.dispatcher = d` for a value only known at run time (undefined dials direct, anything else is undici's answer).
  | "fetch.initDynDispatch"
  // `init.redirect` written onto a RequestInit value (the same handle, +1).
  | "fetch.initRedirect"
  /** Response reads. `status` is a double because every numeric IR value
   * is; `headers` answers the Headers VIEW with the response's own
   * identity, so two reads compare equal the way Node's getter does. */
  | "resp.ok"
  | "resp.status"
  | "resp.statusText"
  | "resp.url"
  | "resp.redirected"
  | "resp.bodyUsed"
  | "resp.headers"
  /** `response.body` (`ReadableStream | null`) and the stream and default
   * reader members (scr_fetch_body.c). read() answers a promise of bytes
   * whose EMPTY value means done; the lowering builds the result record. */
  | "resp.body"
  | "webstream.locked"
  | "webstream.cancel"
  | "webstream.getReader"
  | "webreader.read"
  | "webreader.releaseLock"
  | "webreader.cancel"
  | "webreader.closed"
  /** The four body consumers. Each is a promise; a SECOND read throws
   * Node's TypeError synchronously rather than rejecting, which is where
   * Node puts it. */
  | "resp.text"
  | "resp.json"
  | "resp.arrayBuffer"
  | "resp.bytes"
  /** Headers reads. `get` answers `string | null` — the sp.get pattern,
   * with the runtime's NULL taking the null arm. */
  | "headers.get"
  | "headers.has"
  /** The composed `new crypto.X509Certificate(data).fingerprint` read
   * (scr_lib.c — no certificate handle exists): the SHA-1 of the DER,
   * uppercase colon-separated, over PEM or raw-DER Buffer input; other
   * inputs throw Node's ERR_OSSL_PEM_NO_START_LINE Error (may-throw). */
  | "crypto.x509Fingerprint"
  | "crypto.x509FingerprintStr"
  /** The certificate's Validity window (validFrom / validTo reads —
   * scr_lib.c's minimal ASN.1 walk to the TBSCertificate validity
   * SEQUENCE): UTCTime and GeneralizedTime render in Node's exact
   * ASN1_TIME_print shape ("Jul  1 00:00:00 2026 GMT" — %2d space-padded
   * day). Same input contract and PEM error as the fingerprint pair
   * (may-throw). */
  | "crypto.x509ValidFrom"
  | "crypto.x509ValidFromStr"
  | "crypto.x509ValidTo"
  | "crypto.x509ValidToStr"
  | "stats.isSymbolicLink"
  | "stats.mtimeMs"
  /** Stats.mode (the full st_mode, file-type bits included). */
  | "stats.mode"
  | "stats.field"
  | "stats.date"
  | "stats.isType"
  | "fs.writeFileModeSync"
  | "fs.mkdirModeSync"
  | "fs.mkdirRecursiveModeSync"
  /** spawnSync with options (scr_child.c): the cp.spawnSync core plus the
   * option slice portless-class CLIs pass — timeout (killSignal fires at
   * the deadline and the result carries error: ETIMEDOUT + the signal,
   * Node's shape), killSignal (a signal NAME; "" = the SIGTERM default),
   * and per-fd stdio modes (in: 0 /dev/null, 1 ignore, 2 inherit; out/
   * err: 0 capture, 1 ignore → "", 2 inherit → ""). NEVER throws — spawn
   * failure and timeout are data on the result, like Node's error
   * property. spawnRes.signal is the result's termination signal as the
   * call site's `Signals | null` union (null = exited normally or spawn
   * failure), constructed type-directedly like spawnRes.status. */
  | "cp.spawnSyncOpts"
  /** cp.spawnSyncOpts with the stdio carried as a RUNTIME string —
   * "pipe" | "ignore" | "inherit", proven by the call site's TYPE (the
   * defaultRunner idiom `stdio: options?.stdio ?? "pipe"`); the runtime
   * maps the value to the three modes. Args (cmd, argv, timeout,
   * killSignal, stdio). Never throws, like the other spawnSync forms. */
  | "cp.spawnSyncStdioStr"
  | "spawnRes.signal"
  /** spawn with options (scr_child.c): the cp.spawn core plus PER-SLOT
   * stdio — args are (cmd, argv, inMode, outMode, errMode, outFd, errFd,
   * detached, hasEnv, envPairs, cwd); modes 0 ignore (/dev/null), 1
   * inherit, 2 fd (out/err only — the fd dup2s into the child's slot,
   * Node's stdio fd form; the daemon-log idiom ["ignore", logFd, logFd]).
   * detached is POSIX_SPAWN_SETSID (the child gets its own session and
   * process group, Node's semantics), env is a REPLACEMENT ([k,v,...]
   * pairs like cp.execSync's), cwd ""=inherit. Same event/loop story as
   * cp.spawn. */
  | "cp.spawnOpts"
  /** Atomics.wait(int32Array, idx, expected, timeoutMs) → "not-equal"
   * when the element differs from `expected`, else a real nanosleep for
   * the timeout and "timed-out" (scr_lib.c). scriptc has no threads —
   * no other agent can ever notify, so for every compilable program this
   * IS the spec's behavior, and "ok" is unreachable; the frontend
   * REQUIRES the timeout argument (an infinite wait here is a certain
   * deadlock, fenced). The SharedArrayBuffer the lib types demand exists
   * only syntactically (new Int32Array(new SharedArrayBuffer(n)) lowers
   * to a plain i32 typed array — sharing is unobservable without
   * threads; SEMANTICS.md documents the stance). Never throws; +1 string
   * result. */
  | "atomics.wait";

/** Numeric binary ops. The bitwise six (`&`/`|`/`^`/`<<`/`>>`/`>>>`) have
 * JS ToInt32/ToUint32 semantics — operands convert (NaN/±Infinity → 0,
 * truncate, wrap mod 2^32), the operation runs in 32-bit space (shift
 * counts mask to 5 bits), and the result returns to f64 (`>>>` as Uint32,
 * the rest as Int32) — backends emit the scr_bit_* runtime helpers. */
export type IrNumBinOp =
  | "+" | "-" | "*" | "/" | "%" | "**"
  | "&" | "|" | "^" | "<<" | ">>" | ">>>"
  | "<" | "<=" | ">" | ">=" | "===" | "!==";
export type IrStrCmpOp = "<" | "<=" | ">" | ">=";

export type IrExpr =
  /** `spelling` (ask 4's representability input) is the author's SOURCE
   * spelling of a decimal integer literal, present exactly when that
   * spelling does not round-trip f64 (`9007199254740993` reads back as
   * 9007199254740992) — the library integer-boundary check refuses on the
   * spelling, never on the already-rounded value. Round-tripping literals
   * and non-integer spellings carry nothing, so the IR is byte-identical
   * for every program that held its numbers. */
  | { kind: "numLit"; value: number; spelling?: string; type: IrType; loc: SrcLoc }
  | { kind: "strLit"; value: string; type: IrType; loc: SrcLoc }
  /* A bigint literal, carrying its own SPELLING (decimal or 0x/0o/0b, `n`
   * suffix and numeric separators already stripped). The value is built at
   * runtime: a 253-bit constant has no host slot to fold into. */
  | { kind: "bigLit"; text: string; type: IrType; loc: SrcLoc }
  | { kind: "boolLit"; value: boolean; type: IrType; loc: SrcLoc }
  /** An `undefined` or `null` literal; `type` is the matching unit kind.
   * Valid ONLY as the immediate value of a `unionWrap` (the frontend's slot
   * coercion wraps it with the unit arm's tag) — unit types have no
   * standalone runtime value, so a bare unitLit anywhere else is a
   * validator error and an emitter bug. */
  | { kind: "unitLit"; unit: "undefined" | "null"; type: IrType; loc: SrcLoc }
  | { kind: "varRef"; localId: string; type: IrType;
      /** BOOL-typed: the pointer-backed binding holds NULL (an element read
       * that named no element). Reads the slot without retaining it. */
      nullTest?: true; loc: SrcLoc }
  /** Numeric operands; comparisons yield bool. `===`/`!==` additionally
   * accept two same-typed arrays: reference identity (pointer compare),
   * matching JS object equality — and two same-typed CLASS VALUES, where
   * the pointer compare IS class identity (one immortal object per
   * class). */
  | { kind: "bin"; op: IrNumBinOp; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** `~` is JS bitwise NOT: ToInt32 the operand, complement, back to f64. */
  | { kind: "unary"; op: "-" | "!" | "~"; operand: IrExpr; type: IrType; loc: SrcLoc }
  /** `x++` / `x--` / `++x` / `--x` in EXPRESSION position over an f64 local
   * or module global: reads the binding, writes the binding ±1, and yields
   * the OLD value (postfix, prefix=false) or the NEW value (prefix=true) —
   * JS-exact for typed-number receivers (no ToNumber coercion can be
   * observed). Statement-position ++/-- keeps its historic `assign`
   * desugar; this node exists for value positions (`arr[i++]`, `{ index:
   * jobIndex++ }`). Type is always f64. */
  | { kind: "incDec"; op: "+" | "-"; prefix: boolean; localId: string; type: IrType; loc: SrcLoc }
  /** `--obj.f` / `obj.f++` in EXPRESSION position over a CLASS field: one
   * receiver evaluation, read-modify-write of the field, yielding the OLD
   * (postfix) or NEW (prefix) value — countdown.js's `if (--this.limit ===
   * 0)`. f64 fields compute in place (JS-exact); fieldDyn marks a
   * CHECKED-DYNAMIC field (a JS implicit-any ctor assignment): the number
   * validates OUT of the box (dynCheck's catchable TypeError on
   * non-numbers — the documented dyn arithmetic stance, never a silent
   * ToNumber), computes, and boxes back into the slot (old box released
   * after the unlink, like fieldSet). Type is always f64. */
  | { kind: "fieldIncDec"; op: "+" | "-"; prefix: boolean; obj: IrExpr; className: string; field: string; fieldDyn: boolean; type: IrType; loc: SrcLoc }
  /** `x = e` in EXPRESSION position over a local or module global: evaluates
   * `value` once, writes the binding, and yields the assigned value — JS
   * evaluation order (`while ((idx = s.indexOf("\n")) !== -1)`). The type is
   * the binding's type (the frontend coerces the RHS into it, exactly like
   * statement-position `assign`). Statement position keeps the `assign`
   * statement; this node exists for value positions. */
  | { kind: "assignExpr"; localId: string; value: IrExpr; type: IrType; loc: SrcLoc }
  /** JS ToBoolean: f64 is false iff 0, -0, or NaN; string is false iff empty.
   * Operand is f64|string (bool needs no conversion) or a UNION — the ARM
   * value's ToBoolean via a per-union interned helper (unit arms false;
   * f64/string/bool arms per-value; ref arms — arrays, records, objects,
   * functions, maps, sets, promises, ... — always true; jsval arms ask the
   * engine). Result is bool. */
  | { kind: "toBool"; operand: IrExpr; type: IrType; loc: SrcLoc }
  /** Distinct from `bin`: short-circuits, and has JS value semantics — the
   * result is the deciding operand itself (`a && b` ≡ `toBool(a) ? b : a`),
   * not a bool. Operands and result share one kind: f64, string, bool, or
   * one UNION type (the deciding test is the union's per-arm ToBoolean; the
   * frontend pre-coerces plain arm operands into the union, so both sides
   * arrive union-typed). */
  | { kind: "logical"; op: "&&" | "||"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "strConcat"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "strEq"; negated: boolean; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** String ordering: ECMAScript's UTF-16 code-unit order, with or without `utf16` (the flag is kept for the default Array sort comparator and
   * names the same order). */
  | { kind: "strCmp"; op: IrStrCmpOp; left: IrExpr; right: IrExpr; utf16?: boolean; type: IrType; loc: SrcLoc }
  /** f64|bool → string, JS-exact (Number::toString / "true"/"false").
   * Union operands dispatch through the per-union ToString helper (arms
   * fenced to unit/string/f64/bool by the frontend); a CAUGHT operand is
   * `String(e)` over the exception snapshot (scr_caught_to_string).
   *
   * `hint` names WHICH ToPrimitive this conversion is, and it matters for
   * exactly one operand shape: an untyped object carrying both `valueOf`
   * and `toString`. The default (absent) is ECMAScript's STRING hint —
   * `String(v)`, a template span, a computed key — which tries `toString`
   * first. `"default"` is what `+` performs, and it tries `valueOf`
   * first, so `"" + o` and `String(o)` answer differently for the same
   * object. Only the `dyn` operand branch reads it; every other operand
   * kind has one conversion. */
  | { kind: "toString"; operand: IrExpr; hint?: "default" | "template"; type: IrType; loc: SrcLoc }
  /** Lazily-branched conditional: exactly one arm evaluates. */
  | { kind: "ternary"; cond: IrExpr; then: IrExpr; else_: IrExpr; type: IrType; loc: SrcLoc }
  /** Nullish coalescing `a ?? b` — `logical`'s lazily-branched shape with
   * the left's runtime TAG against its unit arms as the test instead of
   * ToBoolean (JS-exact: ONLY null/undefined take the right side — 0, "",
   * and false do not). `left` is a unit-armed union; `right` evaluates
   * lazily, only when the tag IS a unit arm, and has the node's type.
   * Exactly three result shapes exist (frontend-enforced, validated):
   * pass-through — `type` equals `left.type` and the non-unit left value is
   * the result box itself; narrowed — the union has ONE non-unit arm,
   * `type` equals it, and the payload is extracted unionNarrow-style (+1
   * for ref kinds) under the checker's proof that the tag matches; and
   * RETAGGED — `type` is a union carrying an IDENTICAL arm for every
   * non-unit arm of the left (the default widened the result), and the
   * non-nullish branch extracts the payload and wraps it into the matching
   * result arm, arm-wise. The retagged shape is what keeps an EFFECTFUL
   * default lazy: the helper it replaced took the default as an argument.
   * A left narrowing to a sub-union the RESULT does not carry is fenced. */
  | { kind: "nullish"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** `u || d` where u is a union and the checker types the RESULT as u's
   * single non-unit arm (`value || null`-style picks resolved to a plain
   * default: `marker() || "default"`): evaluate u exactly ONCE, ToBoolean
   * of the ARM value (the per-union truthy helper — unit arms falsy,
   * ""/0/NaN/false falsy, object arms truthy), extract the arm when
   * truthy (+1 for ref kinds — the only truthy values live in that arm),
   * evaluate d lazily otherwise. JS value semantics exactly; `nullish`'s
   * sibling with truthiness in place of the unit-tag test.
   *
   * `retag` widens that to the case where the checker types the result as
   * ANOTHER UNION (`process.env.X || null` is `string | null`; `||
   * 3000` is `string | number`): `type` is then that union and the truthy
   * side hands the whole left box to the named union→union retag helper
   * instead of extracting one arm, so u may have any number of non-unit
   * arms. The helper's stranded-unit-arm throw is unreachable here BY
   * CONSTRUCTION — the truthiness test has already ruled those arms out,
   * which is exactly why the left cannot be coerced eagerly into a target
   * the checker built by DROPPING them. The helper consumes its argument
   * (the ordinary call convention), so the truthy side must not also
   * release the left.
   *
   * `negated` INVERTS the verdict that keeps the left — the `&&` mirror
   * (`a && b` is `toBool(a) ? b : a`, `a || b` is `toBool(a) ? a : b`):
   * the FALSY side retags the left, the truthy side runs the right. Same
   * single evaluation, same ownership dance, branches swapped. There the
   * unreachable-by-construction arms are the always-TRUTHY ones (the
   * checker drops them from the result of `&&` exactly as it drops the
   * falsy ones from the result of `||`), so `negated` only ever pairs
   * with `retag` — a stranded-arm throw on that side is dead code for
   * the mirrored reason. */
  | { kind: "orDefault"; left: IrExpr; right: IrExpr; retag?: string; negated?: true; type: IrType; loc: SrcLoc }
  /** Optional chaining `a?.b` / `a?.m(...)` / `f?.()` / `a?.[i]` — the
   * `nullish` test inverted: `receiver` is a unit-armed union with exactly
   * ONE non-unit arm, evaluated exactly once; when its runtime tag is a
   * unit arm the result is the interned undefined arm of `type` (JS-exact:
   * a null receiver still yields undefined) and `body` never evaluates —
   * argument side effects included. Otherwise the narrowed receiver binds
   * to `id` (read via chainRecv inside `body`, +1 per read for ref kinds)
   * and `body` produces the result: `type` when non-void (an
   * undefined-armed union; the frontend pre-wraps the member value into
   * it), or nothing (`type` void — the `cb?.()` statement form, where the
   * checker's `void | undefined` maps to void). */
  | { kind: "optChain"; id: string; receiver: IrExpr; body: IrExpr; type: IrType; loc: SrcLoc }
  /** The narrowed receiver inside an enclosing optChain's `body`, by the
   * chain's `id` — typed as the union's single non-unit arm; each read is
   * +1 for ref kinds (a borrowed bind temp backs it). Valid nowhere else
   * (validated against the active-chain stack). */
  | { kind: "chainRecv"; id: string; type: IrType; loc: SrcLoc }
  /** String method/property with UTF-16 (JS-exact) index semantics. Optional
   * arguments are OMITTED from `args` (never encoded as non-finite literals —
   * the IR must stay JSON-safe); backends fill the defaults: indexOf position
   * 0, slice start 0, slice end +Infinity. */
  | {
      kind: "strIntrinsic";
      method: IrStrIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      /** charCodeAt in a loop (str-ascii-span.ts): the f64 local holding the receiver's ASCII span. */
      asciiSpan?: string;
      loc: SrcLoc;
    }
  /** A regex literal `/ab+c/gi`. `pattern` is the text between the slashes
   * exactly as written (escapes UNprocessed — the regex engine parses them),
   * `flags` the trailing flags in the GETTER order JS reports them in
   * (dgimsuvy), not source order — lowerRegexLiteral normalises them there,
   * because the string is observable through `re.flags`, inspect and the
   * engine's SyntaxError text, and node answers /x/ysmig.flags with
   * "gimsy" (alphabet fenced to gimsuvy by the frontend). Backends intern ONE immortal static per (pattern, flags)
   * pair — like string literals, so repeated evaluation is free and
   * `re === re` would hold — and compile the pattern lazily at first use
   * (a pattern the engine rejects aborts with a clear message; Node throws
   * SyntaxError at parse time — documented divergence). Result is +1 (a
   * no-op retain on the immortal). */
  | { kind: "regexLit"; pattern: string; flags: string; fresh?: boolean; type: IrType; loc: SrcLoc }
  /** The strings object of a tagged template `tag\`a${x}b\`` — the COOKED
   * span texts. `key` is a per-SITE identity (the spec canonicalizes the
   * template object per template-literal occurrence, so two sites with
   * identical text are DISTINCT objects while one site evaluated twice is
   * the SAME object — the memoizing-tag idiom): backends intern ONE
   * immortal static string array per key, like regex literals. `type` is
   * always string[]. Result is +1 (a no-op retain on the immortal).
   * Divergences live at the frontend: the array is not frozen (a tag
   * mutating its readonly parameter would diverge — tsc rejects the
   * spelling) and `.raw` does not exist on it (reads fence by name;
   * String.raw itself lowers separately, splicing raw text directly). */
  | { kind: "templateStrings"; key: string; cooked: string[]; type: IrType; loc: SrcLoc }
  /** A regex operation (see IrRegexIntrinsicMethod for the surface and the
   * receiver/arg conventions). The receiver and args are BORROWED;
   * string/array results are owned (+1). `replaceAll` and `split` MAY THROW
   * catchable TypeErrors (backends seed their may-throw analyses on them);
   * `test` on a g/y-flagged regex aborts at runtime (the frontend rejects
   * the literal-receiver cases it can see at compile time). */
  | {
      kind: "regexIntrinsic";
      method: IrRegexIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Array literal `[a, b, c]`, spreads included (`[...xs, b]`). `type` is
   * the array type; every element's type is `type.elem` EXCEPT positions
   * listed in `spreads`, whose expressions are same-typed ARRAYS copied
   * element-by-element at construction (JS-exact: a fresh array, source
   * untouched). Allocates; the result is owned (+1); ownership of
   * refcounted plain elements MOVES into the array, spread sources are
   * BORROWED (their elements copy in retained). */
  | { kind: "arrayLit"; elems: IrExpr[]; spreads?: number[]; /** Positions that are elisions (`[1,,3]`): the slot is a HOLE; the element there is a typed placeholder that is never emitted. */ holes?: number[]; type: IrType; loc: SrcLoc }
  /** Mapper-less `Array.from({ length: n })` — a length-n array of ABSENT
   * slots: unions carrying an undefined arm hold the interned undefined
   * instance (reads are JS-exact), every other refcounted element kind
   * holds NULL — a slot that MUST be assigned before it is read (the
   * pMap/allSettled fill-by-index pattern; reads of unassigned slots trap
   * where Node yields undefined — SEMANTICS.md 46). Scalar elements have
   * no absent value and are fenced by the frontend. The bound is ToLength
   * via the `i <= n - 1` loop form (fractions truncate; negative/NaN give
   * an empty array). Allocates; the result is owned (+1).
   *
   * `checked` marks the `new Array(n)` producer: its length is the spec's
   * ArrayCreate, not ToLength. A negative, fractional, NaN or >= 2^32 length
   * is V8's catchable `RangeError: Invalid array length` (the emitters run
   * scr_arr_length_gate before anything is allocated). MAY THROW when set. */
  | { kind: "arrayNewLen"; length: IrExpr; type: IrType; loc: SrcLoc; checked?: true;
      /** `new Array(n).fill(+0)` as one operation: a number[] of n zeros built from untouched zero memory (set only with `checked`). */
      zeros?: true }
  /** Element read `a[i]`. Index is f64; a non-integer or out-of-bounds index
   * traps at runtime (JS returns undefined — documented divergence). For
   * refcounted elements the result is a fresh owned (+1) reference. */
  | { kind: "arrayGet"; arr: IrExpr; index: IrExpr; type: IrType;
      /** NUMBER elements only: a miss (negative, fractional, NaN, or past the
       * end) answers NaN instead of trapping. The consumer is arithmetic or a
       * comparison, where Node's `undefined` and NaN behave alike. */
      nanOnMiss?: true;
      /** A dominating `hasIndex` test (same array, same index) already proved
       * the index is an element: number and boolean elements are read with no
       * bounds check and no call; reference elements keep their checked read
       * (retain and the absent-slot trap live there). */
      inRange?: true;
      /** REFERENCE elements only: a miss (no such index, or a hole) answers
       * NULL instead of trapping; a hit is the same +1 read. The consumer
       * tests the binding it lands in for NULL (varRef nullTest). */
      tryRef?: true;
      /** NUMBER elements of a flagged array (STEP 2a): a hole reads as the marker, and so does a miss. */
      holeOnMiss?: true; loc: SrcLoc }
  /** Array method/property on an array receiver: `length` (f64), `push`
   * (VARIADIC like JS — zero or more elem-typed args; every argument
   * evaluates before any appends, then each appends in order; returns the
   * new length as f64, the unchanged length for the zero-argument call —
   * ownership of refcounted args MOVES into the array), `pushSpread` (`a.push(...src)`:
   * one arg of the RECEIVER's own array type, BORROWED — its elements
   * append in order, count snapshotted first so `a.push(...a)` duplicates
   * exactly like JS; returns the new length), `pop` (returns elem — traps on an
   * empty array; ownership moves OUT to the caller), `indexOf` (one
   * elem-typed arg, BORROWED; strict equality — NaN never matches; → f64),
   * `includes` (one elem-typed arg, borrowed; SameValueZero — NaN DOES
   * match; → bool), `join` (one string arg, borrowed; f64/bool/string
   * elements only — validated; → owned string), `shift` (zero args; JS
   * shift exactly — undefined on an empty array, else the first element
   * out with the tail sliding down; the result type is the interned
   * `elem | undefined` union — union ELEMENTS are frontend-fenced, so the
   * arms never collide; ref ownership moves out into the box), and
   * `splice` (the REMOVAL forms only — one or two f64 args, Node's
   * relative/clamped start and clamped count, an omitted count removes to
   * the end [backends fill +Infinity, the slice convention]; the result is
   * a fresh +1 array of the removed elements IN ORDER, their ownership
   * MOVED from the receiver; insertion forms are frontend-fenced). */
  | {
      kind: "arrIntrinsic";
      method: IrArrIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      /** Set on the removal splice `a.length = 0` lowers to: a length WRITE (a frozen array refuses it like one), not a call of splice. */
      lenWrite?: true;
      /** Set on a single-value `push` in a program that freezes arrays of the receiver's type: the guarded push (a frozen array throws in any code). */
      frozenGuard?: "strict";
      loc: SrcLoc;
    }
  /** Typed-array / Buffer construction — `new Uint8Array(x)`,
   * `Buffer.from(u8 | number[])`, `Buffer.alloc(n)`. `type` is the bytes
   * type; the SOURCE's static type picks the form:
   * - null — `new Uint8Array()`: a fresh zero-length buffer. Never throws.
   * - f64 — a zero-filled buffer of that length (ToIndex: NaN → 0,
   *   truncate; a negative/huge result THROWS Node's "Invalid typed array
   *   length" RangeError catchably — backends' may-throw analyses seed on
   *   bytesNew with a non-bytes, non-array source).
   * - bytes (same elem — frontend-fenced) — an independent COPY. Never
   *   throws.
   * - array of f64 — a per-element-coerced copy (ToUint8/ToUint32/float).
   *   Never throws.
   * The source is BORROWED; the result is owned (+1). */
  | { kind: "bytesNew"; source: IrExpr | null; type: IrType; loc: SrcLoc }
  /** Typed-array/Buffer method or property on a bytes receiver — see
   * IrBytesIntrinsicMethod for the surface and conventions. Methods in
   * MAY_THROW_BYTES_METHODS raise catchable RangeErrors (may-throw
   * seeds); `get` traps on invalid indices instead (the array runtime's
   * discipline — never catchable). */
  | {
      kind: "bytesIntrinsic";
      method: IrBytesIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      /** `get` only: the read's value is the ToNumeric of the element (an increment's old value), so an index naming no element answers a plain
       * NaN, never the NaN-marked undefined, wherever the value goes. */
      numeric?: true;
      /** `get` on a Float64Array only: the receiver is proven an F64 view whose length covers this index (ir/f64-raw.ts guards the whole function
       * with `f64Ok`), so the emitters read the element straight from memory: no kind test, no bound test. */
      raw?: true;
      loc: SrcLoc;
    }
  /** `new Map<K, V>()` — allocate an empty map. `type` is the map type
   * (key/value fences already enforced by the frontend); the result is
   * owned (+1). `seed` carries the entries of the SUPPORTED seeded form —
   * `new Map([[k, v], ...])`, an array literal of pair literals at the
   * construction site — lowered pairwise (each key K-typed, each value
   * V-typed, source order; a repeated key overwrites like set()). The
   * entries array itself never exists at runtime: backends construct the
   * empty map and set() each pair. Tuple-array VALUE seeds desugar in the
   * frontend to a construct-and-set loop (lowerMapSeedArrayNew) and never
   * reach this node; other argument shapes (iterables, another Map) stay
   * frontend-fenced. */
  | { kind: "mapNew"; seed?: { key: IrExpr; value: IrExpr }[]; type: IrType; loc: SrcLoc }
  /** Map method/property on a map receiver (`type` of the receiver is the
   * map; K/V below are its key/value types): `get` (one K arg, borrowed →
   * the interned `V | undefined` union, owned +1 — the undefined arm is the
   * miss; because `undefined` sorts LAST in canonical arm order, a union V
   * keeps its tags and the stored box IS the result), `set` (K borrowed,
   * V moves in; replacing releases the old value; → void — the ambient
   * declares void, not the JS `this`, so chaining is a type error), `has`
   * (K borrowed → bool, SameValueZero), `delete` (K borrowed → bool;
   * releases the entry), `size` (→ f64 live count), `clear` (→ void), and
   * the desugar-internal iteration primitives: `iterCount` (→ f64, dense
   * entries INCLUDING tombstones — re-read each pass so callback appends
   * are visited), `iterLive` (f64 index → bool), `iterKey` (f64 index → K,
   * +1 for strings), `iterValue` (f64 index → V, +1 for ref kinds),
   * `iterEnter`/`iterExit` (→ void, bracket a forEach loop: no compaction
   * while the depth is nonzero). The receiver is borrowed. */
  | {
      kind: "mapIntrinsic";
      method: IrMapIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** `new Set<T>()` — allocate an empty set. `type` is the set type (the
   * element fence already enforced by the frontend); the result is owned
   * (+1). `seed` carries the SUPPORTED seeded form — `new Set(values)`
   * where values is any T[]-typed expression (literal or variable; T
   * already a legal element type) — one borrowed array whose elements
   * add() in order (duplicates collapse, first insertion position wins,
   * SameValueZero — exactly JS). Non-array seeds (another Set, general
   * iterables) stay frontend-fenced. */
  | { kind: "setNew"; seed?: IrExpr; type: IrType; loc: SrcLoc }
  /** Set method/property on a set receiver (`type` of the receiver is the
   * set; T below is its element type): `add` (one T arg, borrowed — the
   * runtime retains stored strings; → void, the JS `this` result is
   * frontend-fenced like Map set's chaining), `has`/`delete` (T borrowed →
   * bool, SameValueZero), `size` (→ f64 live count), `clear` (→ void), and
   * the desugar-internal iteration primitives with mapIntrinsic's exact
   * contract — `iterKey` reads the ELEMENT (f64 index → T, +1 for
   * strings); there is no iterValue. The receiver is borrowed. */
  | {
      kind: "setIntrinsic";
      method: IrSetIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Call of a user function declared in this module, by name.
   *
   * `narrowBridge` marks a checker-driven NARROWING bridge maybeNarrow
   * builds. Two callees carry it, and they are the same statement about
   * two representations:
   *
   *   `%union.narrow.<n>(u)` (narrowedArmHelper) — tsc narrowed a
   *   union-typed reference to one arm, and the payload comes out through
   *   a TAG-CHECKED extraction rather than a bare unionNarrow.
   *
   *   `%class.narrow.<n>(o)` (narrowedClassHelper) — tsc narrowed a class
   *   reference to a subclass, and the pointer is reinterpreted through an
   *   INSTANCEOF-CHECKED downcast rather than a bare one.
   *
   * Either way a narrowing the runtime cannot confirm throws the catchable
   * TypeError instead of serving another arm's slot or another subclass's
   * field. The flag says only "this call is that bridge over `args[0]`,
   * and args[0] is the pre-narrowing value": the read-shape predicates
   * that used to recognise the unionNarrow/downcast node (purity, the
   * instanceof folds, the volatile env read, int refinement) look through
   * it with narrowBridgeArm. Nothing else may be read from the flag, and
   * it never changes how the call is emitted. */
  | { kind: "call"; callee: string; args: IrExpr[]; type: IrType; narrowBridge?: true; loc: SrcLoc }
  /** Direct call of a manifest-bound native C symbol. Arguments are
   * borrowed (native code may inspect but never retain string/bytes
   * pointers); scalar results return by value. The import's ABI signature
   * lives once on IrModule.ffiImports and the validator checks this call
   * against it. Native code is outside scriptc's exception protocol: it
   * must return normally and must not retain or mutate borrowed storage. */
  | { kind: "ffiCall"; import: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Closure creation: a function value over `fnName` (a module function),
   * capturing the listed boxed locals of the CREATING function (localIds,
   * in the callee's captures[] order). The result is owned (+1); the closure
   * itself retains each captured box. A reference to a top-level declared
   * function lowers to a zero-capture closure — backends must intern that
   * case so `f === f` is true (JS function identity). */
  | { kind: "closure"; fnName: string; captures: string[]; type: IrType; loc: SrcLoc }
  /** Indirect call of a func-typed value. Args follow `call`'s convention
   * (callee owns its params, callers pass +1). The callee expression is an
   * ordinary owned temp, released at statement end. */
  /* `construct`: the call is `new v(...)` through a construct-signature slot, whose closure may be the adapter of a dynamic
   * class value (the backends answer it with scr_dyn_construct_view). */
  | { kind: "callValue"; callee: IrExpr; args: IrExpr[]; type: IrType; loc: SrcLoc; construct?: boolean }
  /** The currently-executing closure, as a value (+1). Valid only inside a
   * lifted function. Exists so a named nested function can recurse on itself
   * WITHOUT capturing its own binding — a box holding its own closure would
   * be a reference cycle, which naive RC can never free. */
  | { kind: "selfRef"; type: IrType; loc: SrcLoc }
  /** `yield e` — only inside generator functions (validated). Stores the
   * operand in the generator's out-slot (moved in, typed `yieldT`; null =
   * `yield;`, the undefined arm — the frontend guarantees yieldT admits
   * it) and switches back to the resumer; the expression's value is the
   * NEXT `.next(v)` argument (typed `nextT`, +1 for refcounted kinds).
   * MAY-THROW SEED: a consumer `.throw(e)` surfaces here as the pending
   * exception (catchable by the body's own try/catch), and `.return(v)`
   * as the GENRET sentinel — pending like an exception, it unwinds
   * through finally blocks but must NOT be taken by catch handlers
   * (backends emit a sentinel re-unwind prologue at catch entry inside
   * generator bodies; scr_exc_genret_pending answers it).
   *
   * `async: true` marks a yield in an ASYNC generator body. It is carried
   * on the node rather than inferred from the enclosing function so a
   * backend cannot emit the synchronous yield helper for it by omission:
   * the async form additionally takes JS's AsyncGeneratorYield microtask
   * hop and SETTLES the in-flight request promise before suspending. */
  | { kind: "yieldExpr"; value: IrExpr | null; async?: true; type: IrType; loc: SrcLoc }
  /** One consumer resume of a generator: `g.next(arg)`, `g.return(arg)`,
   * `g.throw(arg)`, and the for-of/yield* desugars. `gen` is a borrowed
   * generator-typed temp. `arg` is the sent value (moves in): next's
   * TNext (null = valueless resume — only when nextT is the undefined
   * unit or dyn), return's TReturn (null = `.return()`, the undefined
   * done-value), throw's payload (any throwable type — the throw
   * statement's operand contract). Result is the interned IteratorResult
   * record `{ done: bool, value: V }` (+1) where V is the canonical union
   * of yieldT, retT (when it carries a value), and undefined — collapsed
   * when one member survives. Semantics per mode on an UNSTARTED /
   * SUSPENDED / DONE generator: next runs the body to its next
   * suspension or completion / return completes without running the body
   * unless suspended (then the GENRET unwind runs finallys; a finally
   * yield answers done:false and parks the return value) / throw on a
   * non-suspended generator marks it done and re-throws at the call site.
   * MAY-THROW SEED: a body exception (or the injected throw) propagates
   * into the caller synchronously. */
  | { kind: "genResume"; mode: "next" | "return" | "throw"; gen: IrExpr; arg: IrExpr | null; type: IrType; loc: SrcLoc }

  /** One consumer resume of an ASYNC generator. Deliberately a separate
   * node kind from `genResume` rather than a mode on it: the two answer
   * different things (a record vs a `promise<record>`) and suspend for
   * different reasons, so a backend that has not been taught this one
   * fails on an unknown expression kind instead of quietly emitting a
   * SYNCHRONOUS resume for a fiber that is allowed to await — which would
   * come back with a stale out-slot and no diagnostic.
   *
   * `gen` is a borrowed asyncGenerator-typed temp; `arg` follows
   * genResume's convention exactly. Result is `promise<R>` where R is the
   * same interned IteratorResult record the synchronous lane builds (+1
   * on the promise). NOT a may-throw seed: an async generator reports a
   * body failure by REJECTING the promise, so the throw surfaces at the
   * `await`, not here.
   *
   * The consumers are compiler-generated only — the `for await` desugar
   * and the Readable.from bridge — because the runtime keeps no request
   * queue; the frontend refuses the user-facing `.next()`/`.return()`/
   * `.throw()` surface. */
  | { kind: "agenResume"; mode: "next" | "return" | "throw"; gen: IrExpr; arg: IrExpr | null; type: IrType; loc: SrcLoc }
  /** Await a promise: parks the current fiber until it settles; a rejected
   * promise re-throws into the awaiter (may-throw seed). Result is the
   * promise's inner value (+1 for refcounted kinds). Only inside async fns. */
  | { kind: "awaitExpr"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Await of a promise-or-absent union (`Promise<T> | undefined`, the
   * mapped `Promise<T> | void`): `value` is a union whose arm `promiseTag`
   * is a promise and whose other arms are all units. The promise arm awaits
   * like awaitExpr (parks, re-throws rejections — may-throw seed); a unit
   * arm takes exactly ONE microtask hop (JS: await of a non-thenable) and
   * yields itself. `type` is void when the promise's inner is void and the
   * only unit arm is undefined; otherwise the interned union of the inner
   * type and the unit arms (+1). Only inside async fns. */
  | { kind: "awaitUnionExpr"; value: IrExpr; promiseTag: number; type: IrType; loc: SrcLoc }
  /** `new Promise<T>((resolve) => ...)`: creates a pending promise and runs
   * the executor synchronously with a resolve closure; an executor throw
   * rejects the promise (JS-exact). Result +1. */
  | { kind: "newPromise"; executor: IrExpr; type: IrType; loc: SrcLoc }
  /** `Promise.withResolvers<T>()`: a pending promise plus its runtime
   * resolve/reject closures (the newPromise pieces without an executor),
   * assembled into the record `{ promise, resolve, reject }` — `type` is
   * that record; the shape's promise field carries T, resolve is
   * (T) => void (() => void for void T), reject is (%Error) => void.
   * Result +1; never throws. */
  | { kind: "promiseWithResolvers"; type: IrType; loc: SrcLoc }
  /** `globalThis.WebSocket` — the WHATWG WebSocket global's CONSTRUCTOR,
   * taken as a value. `type` is the construct signature's func type:
   * (url: string, protocols?, options?) => <the API record>, and the
   * frontend has already proved that record IS the WebSocket surface
   * (wsGlobalPlan) — nothing else reaches here.
   *
   * The value is ONE interned immortal closure per func type, exactly
   * like a declared function used as a value, because JS has one
   * WebSocket object: `globalThis.WebSocket === globalThis.WebSocket`
   * must hold (zapo's WaWebSocket compares the ctor it was handed
   * against the global one to decide whether it may pass headers).
   * Borrowed, never released. This node NEVER throws — the dial happens
   * when the closure is CALLED. */
  | {
      kind: "wsCtor";
      type: IrType;
      /** `file:line` of THIS read, pre-rendered by the lowering (the
       * backends have no source text to resolve an offset with). The
       * emitted ctor wrapper is interned per construct-signature TYPE and
       * shared by every read, so the FIRST read to intern it donates the
       * site its deferred refusals tag with — the two `ws` init-bag
       * refusals (`agent`, `dispatcher`) are raised in the BACKEND, with no
       * diagnostic and no location of their own, and were the only rows in
       * zapo's TU that no bracket-keyed instrument could see. */
      site?: string;
      loc: SrcLoc;
    }
  /** `new C(args)`: allocate (fields zeroed), then call `%C.constructor`
   * with the new object as arg 0 (retained — the ctor owns and releases its
   * `this` param like any callee). Result is owned (+1).
   *
   * `allocOnly: true` is the ALLOCATION ALONE: no constructor runs, `args`
   * is empty, and the result is the same zero-filled, vtable-stamped object.
   * Only a caller that writes every own field itself may use it (the
   * Object.create(Object.getPrototypeOf(x), Object.getOwnPropertyDescriptors(x))
   * clone in lower-calls.ts copies each layout field from the source). */
  | { kind: "new"; className: string; args: IrExpr[]; type: IrType; allocOnly?: true; loc: SrcLoc }
  /** The class itself as a value: a pointer to `className`'s immortal
   * class object (type `classval:className`, +1 — a no-op retain on the
   * immortal, kept for the uniform owned-temp discipline, the regexLit
   * pattern). The frontend notes an edge to `%className.constructor` at
   * every classRef, so a value's construct thunk always has a constructor
   * to call; backends emit class objects (and thunks) for exactly the
   * classes some classRef in the module names. */
  | { kind: "classRef"; className: string; type: IrType; loc: SrcLoc }
  /** `new X(args)` through a class VALUE: call the class object's
   * construct thunk. `callee` is classval-typed; args are completed
   * against `%<callee.className>.constructor`'s ABI — sound because every
   * legal classval flow preserves the constructor ABI (the upcast rule) —
   * and follow `call`'s ownership (callee owns, +1 in). `type` is
   * `object:<callee.className>` (a runtime descendant rides the ordinary
   * upcast story); result owned (+1). May throw whenever constructors may
   * (backends treat it like an indirect call). */
  | { kind: "newValue"; callee: IrExpr; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** `x instanceof X` with a DYNAMIC right-hand side (a classval-typed
   * value): the preorder-interval check with the interval loaded from the
   * class object — `vt(x)->pre` within `[X->pre, X->post]`. The frontend
   * emits this only when the operand's static class and the target
   * classval's class are both hierarchy members (the operand carries a
   * vt; a standalone target has exactly one possible runtime value and
   * folds statically instead). Operands borrowed; result bool. */
  | { kind: "instanceOfValue"; value: IrExpr; classValue: IrExpr; type: IrType; loc: SrcLoc }
  /** Implicit widening of a derived-class value into a base-class slot
   * (`type` is the base; the operand's class is a strict descendant).
   * Prefix layout makes this a pointer reinterpret: SAME object, no RC
   * traffic — ownership of the operand transfers to the result. Also
   * widens CLASS VALUES (`classval:D` into `classval:C`): the identical
   * pointer, type-only — legal exactly when D strictly descends from C
   * AND the two constructors' completed ABIs are equal (param-wise
   * typeEquals; validator-enforced), the invariant `newValue` completion
   * rests on. */
  | { kind: "upcast"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Implicit widening of a promise value into a VOID-promise slot (an
   * inferred Promise<never>/Promise<void> return whose body built a
   * concrete-inner promise — `return Promise.reject(value)` typed
   * promise<dyn>). One C representation (ScrPromise*), so this is a
   * type-only reinterpret: awaiting through the slot ignores the
   * fulfillment payload (scr_await_void) and rejections flow untyped.
   * Ownership of the operand transfers to the result, like upcast. */
  | { kind: "promiseVoidWiden"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** A typed map retyped as a `Map<K, unknown>` for a parameter whose every use is value-independent (frontend/lowering/
   * lower-erasedmap.ts decides): the SAME ScrMap*, the key type equal, the static value type replaced by dyn. The runtime map
   * operations a value-free use needs (identity, size, has, delete, clear, pass-through) work from the map's own adapters.
   * Ownership of the operand transfers to the result, like upcast. */
  | { kind: "mapEraseView"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Checker-trusted narrowing of a base-class value to a subclass (`type`
   * is the subclass). The frontend emits this only where tsc's control-flow
   * narrowing has already proven the dynamic class (an `instanceof` guard)
   * — the same trust-the-checker contract as unionNarrow: no runtime check,
   * a pointer reinterpret with ownership transferring like upcast. */
  | { kind: "downcast"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** `x instanceof C` where x's static class and C are both in extends-
   * hierarchies: an O(1) preorder-interval check against the vtable the
   * value carries (`C.pre <= vt(x)->pre <= C.post`). Statically-decided
   * cases (standalone classes, and always-true/unrelated combinations)
   * never reach the IR — the frontend folds them. The operand is borrowed;
   * the result is a plain bool. */
  | { kind: "instanceOf"; value: IrExpr; className: string; type: IrType; loc: SrcLoc }
  /** Method call that must dispatch on the receiver's DYNAMIC class:
   * `className` is the receiver's static class, `args[0]` the receiver
   * (typed exactly `object:className`), and some strict subclass overrides
   * `method` — the backend calls through the vtable slot of the method's
   * root-most declaring class. Monomorphic calls (no override reachable
   * from the static class) stay ordinary `call` nodes — whole-program
   * devirtualization is the frontend's job. Ownership follows `call`:
   * callees own their params, callers pass +1. */
  | { kind: "virtualCall"; className: string; method: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Field read `obj.f`. Refcounted fields come out retained (+1). */
  | { kind: "fieldGet"; obj: IrExpr; className: string; field: string; type: IrType;
      /** BOOL-typed: the slot holds NULL (a pointer-backed field no
       * assignment has reached: `cache!: Map<..>` before its init). Reads the
       * slot without retaining it. */
      nullTest?: true;
      /** BOOL-typed, over a UNION-typed field: the slot's union box carries (or, negated, does not carry) arm `tag`. A pure tag
       * compare on the borrowed box: the slot is read without retaining it. */
      tagTest?: { tag: number; negated?: true }; loc: SrcLoc }
  /** Record literal `{ a: 1, b: "x" }`. `type` is the record type; `fields`
   * are in SOURCE order (JS evaluates property values in source order) and
   * cover the shape's fields exactly once each (validated — a source literal
   * omitting OPTIONAL fields reaches the IR already completed: the frontend
   * appends the wrapped undefined arm for each omitted one). Allocates
   * (fields zeroed) and returns owned (+1); ownership of refcounted field
   * values MOVES into the record. */
  /** Entries flagged `overflow` are UNDECLARED keys of an index-signature
   * shape (their values have the shape's indexValue type — dyn included);
   * they insert into the overflow map in list order, interleaved with the
   * declared writes (one list keeps JS source-order evaluation). */
  /** Entries flagged `drop` are fields the shape MAPPING dropped (the
   * PromiseSettledResult honest subset — SEMANTICS.md 46): the value
   * expression still evaluates in its source-order slot (the awaited
   * mapper in `{ status: "fulfilled", value: await fn(...) }` must run and
   * may throw), but nothing is stored — the emitter releases the result
   * with the statement frame. Any value type is legal here, void included
   * (an awaited Promise<void>). */
  /** `toStr` fills the shape's HIDDEN per-instance toString slot
   * (IrRecordShape.tostr): a `() => string` closure, written after every
   * declared field, present ONLY on the class→record projection builders
   * whose class has a callable toString. It is not a field, carries no
   * key, and never appears on a source literal — a literal that names no
   * toString genuinely has none, and NULL is Node's answer. */
  /** `ownmask: true` makes this literal ESTABLISH the instance's own-key
   * mask instead of leaving it zeroed: byte 0 gets OWNMASK_VALID |
   * OWNMASK_COMPLETED, and the bit of every field the literal WRITES is
   * set. The fields it does NOT write - and it is the one literal allowed
   * to omit any - keep a clear bit, which is what makes them absent to
   * Object.keys, JSON.stringify, hasOwn and the record-to-dyn walker.
   *
   * The written bits are unconditional here, and that is exact rather than
   * approximate: an object literal's properties ARE its own keys, all of
   * them, whatever their values. (`{a: undefined}` has own key "a" in
   * Node, and this is the one construction that can now say so.)
   *
   * It exists for the REQUIRED-absent completion: `{} as Record<K, V>`
   * where V has no undefined arm. Only an `as` cast can spell an object
   * literal missing a required member, which is why nothing else sets
   * this. */
  /** `presence: true` marks a literal whose PROPERTIES are all written by
   * the source (no spread, no builder desugar): when its shape armed the
   * own-key mask the literal ESTABLISHES it, byte 0 = OWNMASK_VALID (plus the
   * shape's own null-prototype claim) and the bit of every field entry
   * flagged `own: true`. An entry WITHOUT `own` is a COMPLETION - the
   * undefined arm a literal that omitted an optional member is given, or
   * what a width merge (shape-unify) adds for a member a sibling literal
   * has - and keeps a clear bit: `{ a: 1 }` against `{ a?: number; c?:
   * number }` has ONE own key however wide the struct is, while an explicit
   * `{ c: undefined }` has its key. Without this the slot's undefined arm
   * was the only presence signal, so "written undefined" and "never
   * written" were one value (IrRecordShape.ownmask, SEMANTICS 55).
   * `ownIf` is the same bit decided at RUN TIME by a bool expression (a
   * width copy: the member is own in the copy exactly when it is own in the
   * source), evaluated after the fields and before the literal's value is
   * used. Ignored when the shape did not arm; the arm is decided after the walk
   * (Lowerer.armOwnMasks). The bits are constants, stored after the last
   * field, so an unwinding half-built literal stays mask-less. */
  | { kind: "recordLit"; fields: { name: string; value: IrExpr; overflow?: true; drop?: true; own?: true; ownIf?: IrExpr; /** The entry is the VIEW SLOT of a view-capable shape: `value` is the dyn object the new record is a view of (moved in). */ viewSlot?: true; /** A DATA member of a view-capable shape whose value is read through the view on every access: nothing is read at construction (a getter must not run), the slot stays zero. `value` is never evaluated. */ viewLazy?: true }[]; toStr?: IrExpr; ownmask?: true; presence?: true; /** The index into the shape's `keyOrders` this literal's written key order is (set only on a shape that has several; 0 = the shape's declaredOrder and needs no store). */ ordIx?: number; /** The same index decided at RUN TIME: an f64 expression naming the order (a spread or rest of a source that has several orders takes the order of the source it copies). Wins over ordIx. */ ordIxExpr?: IrExpr; type: IrType; loc: SrcLoc }
  /** Record field read `r.f` — mirrors `fieldGet`: refcounted fields come
   * out retained (+1). */
  | { kind: "recordGet"; obj: IrExpr; shapeId: string; field: string; type: IrType; loc: SrcLoc }
  /** Is `field` one of `obj`'s OWN keys? — the single question every
   * own-key surface asks (Object.keys/values/entries, Object.hasOwn, the
   * JSON writer, the record→dyn walker), spelled ONCE so they cannot drift
   * apart from each other.
   *
   * On a shape that did NOT arm the hidden own-key mask this is exactly
   * the undefined-arm tag test those surfaces have always emitted — the
   * key exists precisely when the arm is not undefined — and the emitted
   * code is byte-identical to the `unionIsTag` it replaced. On an ARMED
   * shape (IrRecordShape.ownmask) the instance's mask decides when it
   * carries one, and falls back to the same tag test when it does not, so
   * the answer is the SOURCE object's own-key set for a record a dynCheck
   * materialised and the shape's declared list for every other record.
   *
   * The frontend cannot know which it will be — arming is decided after
   * the whole walk (armOwnMasks), so that the answer does not depend on
   * declaration order — which is exactly why this is a node and not two
   * spellings chosen at lowering time. */
  /** `orSlot: true` is `in`'s spelling of the question: own OR carried in
   * the slot. A record a crossing materialised can hold a member its source
   * only INHERITED (clear bit, value in the slot), which `in` answers true
   * for and Object.keys does not. */
  /** Was this record built in the shape's `ix`-th own-key order (IrRecordShape.keyOrders)? The per-instance index a literal
   * stored (recordLit.ordIx); 0, the declared order, on every record built any other way. */
  | { kind: "recordKeyOrderIs"; obj: IrExpr; shapeId: string; ix: number; type: IrType; loc: SrcLoc }
  /** The KEY LIST of a record (IrRecordShape.keyList): `has` (bool) = is field ordinal `ord` (the index into `fields`) among the
   * keys written after construction; `count` (f64) = how many there are; `at` (f64) = the ordinal at position `idx` (0-based, an
   * f64 expression), in the order they were first written; `empty` (bool) = no key was written late; `isAt` (bool) = the ordinal at position `idx` is `ord`; `note` (bool, always true) appends `ord` when absent (a spread or rest
   * copy fills its destination's list this way). */
  | { kind: "recordOrd"; op: "has" | "count" | "at" | "note" | "isAt" | "empty"; obj: IrExpr; shapeId: string; ord?: number; idx?: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "recordKeyPresent"; obj: IrExpr; shapeId: string; field: string; orSlot?: true; type: IrType; loc: SrcLoc }
  /** THE FIELD-RUN LOOP's three reads (ir/field-run-loops.ts builds them; nothing in the source language spells them). A RUN is a list of field names of one
   * record shape whose members have ONE type and are handled alike; the loop's index counts over the run. Each node means EXACTLY what its per-field twin means
   * for the field `run[index]` -- the pass only builds them from statements that were, after replacing the field name, the same statement for every member.
   *   recordGetAt          = recordGet of field run[index]            (type = the run's field type)
   *   recordKeyPresentAt   = recordKeyPresent of field run[index]     (bool; orSlot as in recordKeyPresent)
   *   runKeyAt             = the string literal run[index]            (string; an immortal literal like strLit)
   * `index` is an f64 expression that must be an integer in [0, run.length) whenever the node runs: the validator rejects a constant index outside the run and a
   * non-f64 index; the loop the pass builds counts exactly 0..run.length-1. */
  | { kind: "recordGetAt"; obj: IrExpr; shapeId: string; run: string[]; index: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "recordKeyPresentAt"; obj: IrExpr; shapeId: string; run: string[]; index: IrExpr; orSlot?: true; type: IrType; loc: SrcLoc }
  | { kind: "runKeyAt"; run: string[]; index: IrExpr; type: IrType; loc: SrcLoc }
  /** The MIXED run's kind table (ir/field-run-loops.ts): `kinds[index]` as an f64, the small integer naming which of the loop's bodies handles member `index` of the whole
   * member list. Each kind's body reads its own members through a run of that kind and a running counter. `index` is an f64 integer in [0, kinds.length); every entry is
   * an integer in [0, 256). The validator rejects a constant index outside the table, a non-f64 index, an empty table and an entry out of range. */
  | { kind: "runKindAt"; kinds: number[]; index: IrExpr; type: IrType; loc: SrcLoc }
  /** `in`'s question about a REQUIRED field of a shape some literal
   * COMPLETED: was this slot ever written on THIS instance?
   *
   * It is not recordKeyPresent, and the difference is the whole reason it
   * exists. `in` is "own OR INHERITED", and the two populations that carry
   * a mask answer a clear bit oppositely: on a CROSSING a clear bit means
   * the source object inherited the member from its prototype, and `in` is
   * TRUE there (the value is even in the slot); on a COMPLETION it means
   * the slot was never written at all, and `in` is FALSE. So this asks
   * OWNMASK_COMPLETED first and answers `true` for everything else -
   * which folds to the literal `true` this node replaced on every shape no
   * completion targeted, so their emitted code does not move.
   *
   * Only REQUIRED fields need it. A field with an undefined arm carries
   * "absent" in the slot where `in`'s existing tag test already reads it. */
  | { kind: "recordSlotFilled"; obj: IrExpr; shapeId: string; field: string; type: IrType; loc: SrcLoc }
  /** Is `obj` a NULL-PROTOTYPE object? — nullProtoRule's question, as a
   * node, for the same reason recordKeyPresent is one: the answer depends
   * on ARMING, and arming is decided after the whole walk.
   *
   * On a shape no crossing armed it folds to the shape's own claim
   * (`IrRecordShape.builtin.nullProto`) at emission and nothing is
   * emitted. On an armed shape the instance's own-key mask decides, so
   * `util.inspect(os.userInfo())` keeps Node's `[Object: null prototype]`
   * prefix in a module that ALSO materialises os.UserInfo out of a
   * dynamic value, while the materialised one prints plain. */
  | { kind: "recordNullProto"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** VIEW GRANT (frontend/types.ts viewShapeKeys). Is `obj` a VIEW: a record a checked cast built over a
   * dynamic object, whose `%view` member holds that object? False for a record built any other way
   * (the member is empty). Only a shape carrying the view member (IrRecordShape.view) may ask. Borrowed operand, never
   * throws. */
  | { kind: "recordIsView"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** Brings a VIEW's snapshot (the overflow map of an index-signature shape, the declared slots) up to date from the
   * object it views: the checked builder reads the object again and the fresh contents replace the old. A no-op on a
   * record that is not a view. Void; MAY THROW (the read can fail a type check or run a getter). */
  | { kind: "recordViewSync"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** The runtime keys of an object spread's sources, carried into the literal's record (`obj`, a shape with a granted `dyn`
   * overflow) with the key order JS gives the result. One part per contributor, in source order: `src` is the spread record
   * (null for a named property) and `names` what it declares or writes. `skip` lists the names whose value the literal supplies
   * itself. Nothing is done while every source's overflow is empty. All operands are borrowed; void. */
  | { kind: "recordOvfSpread"; obj: IrExpr; shapeId: string; parts: { src: IrExpr | null; names: string[] }[]; skip: string[]; type: IrType; loc: SrcLoc }
  /** The object `obj` is a view of, as an owned (+1) dyn - THE SAME object the cast read (identity),
   * not a copy. The undefined singleton when `obj` is not a view (recordIsView asks first). */
  | { kind: "recordView"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** STRUCT VIEW (value model). A record of a view-granted shape may be a view of ANOTHER record's struct: its view slot then holds
   * a SCR_DYNH_RECSRC box naming the source struct and the static map of the (source shape, this shape) pair. recordHasSrc asks
   * (false for a plain struct and for a view of a dynamic object); recordSrcGet / recordSrcSet read and write the field IN the
   * source struct, at the offset the map names, with the field kind's own retain and release; a write is an own key of the source
   * exactly as a recordSet of the source would make it. recordSrcView builds a record of `shapeId` (a view-granted shape) that views
   * `src`, a record of `srcShapeId`; every field of the target exists in the source at the identical type. */
  | { kind: "recordHasSrc"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  | { kind: "recordSrcGet"; obj: IrExpr; shapeId: string; field: string; own?: true; type: IrType; loc: SrcLoc }
  | { kind: "recordSrcSet"; obj: IrExpr; shapeId: string; field: string; value: IrExpr; unset?: true; type: IrType; loc: SrcLoc }
  /** STRUCT VIEW: the own-key question of one target field, answered from the SOURCE struct (recordKeyPresent's twin for a record whose view slot holds a source): the source's own-key mask when it carries one and the field has a bit, otherwise the field's undefined-arm tag test. Needs no dynamic copy of the source, so a source with a platform-object member (an AbortSignal, an agent) answers it. `orSlot` is `in`'s question. */
  | { kind: "recordSrcPresent"; obj: IrExpr; shapeId: string; field: string; orSlot?: true; type: IrType; loc: SrcLoc }
  /** Is the struct view member of `obj` (a record of `viewShapeId`) a view of a `srcShapeId` struct? `viewConv` is that pair's
   * converted fields (it names the pair's map). recordSrcOf answers the source struct itself, retained; only under a true recordSrcIs. */
  | { kind: "recordSrcIs"; obj: IrExpr; srcShapeId: string; viewShapeId: string; viewConv?: { field: string; fn: string }[]; type: IrType; loc: SrcLoc }
  | { kind: "recordSrcOf"; obj: IrExpr; srcShapeId: string; viewShapeId: string; viewConv?: { field: string; fn: string }[]; type: IrType; loc: SrcLoc }
  | { kind: "recordSrcView"; src: IrExpr; srcShapeId: string; shapeId: string; /** Fields whose nested record type differs: held in the view's own slot, converted by `fn(src)` on first read and again when the source's value changes. */ conv?: { field: string; fn: string }[]; /** The hidden toString slot fill (a `() => string` closure over the source), as recordLit's: present only on a class view whose class has a callable toString. */ toStr?: IrExpr; type: IrType; loc: SrcLoc }
  /** Does `obj`'s SOURCE [[Prototype]] chain carry `key`? — the `in`
   * operator's last question, after the declared names and the overflow
   * map have both answered no. False for any record that did not come out
   * of a crossing (IrRecordShape.srcproto absent, or the slot NULL), which
   * is every record built any other way, so this is additive exactly like
   * the mask. */
  | { kind: "recordProtoHasKey"; obj: IrExpr; shapeId: string; key: IrExpr; type: IrType; loc: SrcLoc }
  /** Dynamic-keyed record read `r[k]` (string key, evaluated at runtime).
   * Declared fields are tried FIRST (an emitted string-switch — field
   * access exactness is preserved: a declared name always answers from the
   * struct slot), then the overflow map on index-signature shapes. `type`
   * is the CHECKER's type for the access: the index signature's value type
   * (dyn for `unknown`; with noUncheckedIndexedAccess, its
   * `V | undefined` union). A MISSING key produces: the undefined dyn
   * singleton when `type` is dyn; the undefined arm when `type` is an
   * undefined-armed union; otherwise a TRAP — the checker claimed V and no
   * undefined is representable (the array OOB policy; on declared-only
   * shapes tsc's keyof check makes the trap unreachable without an `as`
   * smuggle). Declared-field values surface as `type`: V-typed fields read
   * directly, dyn results build a dyn COPY of the field value (the dynFrom
   * conversion — deep for composites, documented), union results wrap.
   * The key and object are borrowed; refcounted results are owned (+1).
   * `overflowOnly` (set when the key is a LITERAL that names no declared
   * field): the read touches only the overflow map — declared fields need
   * not surface as `type`, and the emitted helper skips the string-switch. */
  | { kind: "recordKeyGet"; obj: IrExpr; shapeId: string; key: IrExpr; overflowOnly?: true; type: IrType; loc: SrcLoc }
  /** Static value → dyn conversion (`type` is always dyn): the operand
   * (a JSON-safe type — f64/string/bool/record/array/union, validated)
   * converts to a fresh dyn tree, DEEP-COPYING composites (the jsMarshal
   * aliasing stance; a dyn value can never alias static storage). An
   * undefined-armed union's undefined arm becomes the undefined dyn
   * singleton. A FUNCTION operand (canBoxFuncIntoDyn — the mustCall shape:
   * a typed closure flowing into an untyped JS helper's implicit-any
   * param) BOXES instead of copying: the checked-dynamic tree's function kind carries the
   * retained closure, a compiled per-signature call thunk (per-argument
   * dynCheck into the declared param types, result dynFrom'd back — JS
   * arity: extras ignored, missing args are the undefined dyn value and
   * must satisfy the param's type or the thunk throws the catchable
   * TypeError), the interned signature key (dynCheck's exact-unwrap fast
   * path), and `fnName` — the best-effort static spelling for inspect
   * ([Function: name]) and Node-shaped call errors. The operand is
   * borrowed; the result is owned (+1). Never throws.
   *
   * `fnSrc` is what Function.prototype.toString must answer: JS returns
   * the function's SOURCE TEXT, exactly as written, and `[native code]`
   * is truthful only for a function that has none. Three states:
   *
   *   - `{ text }` — the creation site's source text (jsFuncValueSourceOf
   *     proved which function the value IS, the same walk fnName uses);
   *   - `"bound"` — the value came from `Function#bind`, whose toString
   *     is `function () { [native code] }`, nameless, in every engine;
   *   - absent — no creation site was provable. The box carries NULL and
   *     stringifying it REFUSES loudly, because a compiled user function
   *     printed as `[native code]` is a silent wrong answer.
   *
   * Only JAVASCRIPT creation sites carry text. Node runs a `.ts` program
   * through type STRIPPING, so its `toString` answers the erased text
   * (annotations replaced by spaces, offsets preserved) — reproducing
   * that byte-exactly is a separate piece of work, and until it exists a
   * TypeScript function's text would be wrong in a way no one could see.
   * The TypeScript arms stay loud. */
  | { kind: "dynFrom"; value: IrExpr; fnName?: string; fnSrc?: { text: string } | "bound"; fnCode?: number; staticBindCtor?: true; srcDead?: true; noOrigin?: true; type: IrType; loc: SrcLoc }
  /** Island value → dyn conversion (`type` is always dyn; the operand
   * is always jsval): the jsval→dyn crossing — an 'any'-typed engine
   * value flowing into an 'unknown'/'object'/JS-residue slot wraps BY
   * REFERENCE as the checked-dynamic tree's SCR_DYN_JSVAL kind (scr_dyn_from_jsval).
   * Engine scalars (number/string/boolean/null/undefined) normalize to
   * the native dyn kinds at wrap time, so wrapped nodes only ever hold
   * engine objects/arrays/functions; typeof/truthiness/String()/=== on
   * the wrapped node route to the engine, un-armed dyn walks fence
   * loudly, and scr_jsval_from_dyn unwraps the SAME engine value back
   * (identity round trip). The operand is borrowed; the result is owned
   * (+1). Never throws. */
  | { kind: "dynFromJsval"; value: IrExpr; type: IrType; loc: SrcLoc; fnBox?: true }
  /** CALLING a dyn value — `fn(a, b)` where fn is checked-dynamic (an
   * implicit-any JS binding, a dyn record member, a dynKeyGet result).
   * Arguments are ALREADY dyn-typed (typed values box through dynFrom at
   * the call's coercion — function args included); `type` is always dyn.
   * A non-function callee kind throws the catchable Node-shaped TypeError
   * "`calleeName` is not a function" BEFORE evaluating no arguments —
   * actually args evaluate first, source order, then the callee kind is
   * tested (JS evaluates callee before args, but the callee EXPRESSION
   * already evaluated; only the callability test is deferred — Node's
   * message exactly). A function callee calls through the boxed thunk:
   * per-arg validation against the boxed signature (mismatches throw the
   * path-annotated TypeError), result converted back to dyn. Callee and
   * args are borrowed; the result is owned (+1). MAY THROW.
   *
   * `spreads` (the runtime-arity form — `f(...args)`, the rest-forwarding
   * idiom): entries name indices into `args` whose dyn values FLATTEN into
   * the argument vector at the call — JS's spread over the checked-dynamic tree's iterable
   * kinds (arrays element-by-element, strings by code point, bytes by
   * byte; every other kind throws V8's exact spread-call TypeError,
   * catchably — `what` is the spread expression's source spelling, which
   * the nullish text spells), evaluated and flattened left-to-right (JS's
   * ArgumentListEvaluation). The emitters build one fresh argument array
   * and apply through it. */
  | { kind: "dynCall"; callee: IrExpr; calleeName: string; args: IrExpr[]; spreads?: { arg: number; what: string }[]; type: IrType; loc: SrcLoc }
  /** Prototype-method DISPATCH on a dyn receiver — `recv.m(...)` where `m`
   * is a name a dyn-representable prototype declares (Array/String/
   * Function shared names: push, slice, join, forEach, map, apply, ...),
   * so a stored-member read would silently mis-answer real methods. The
   * runtime (scr_dyn_invoke) dispatches on the receiver's KIND:
   * implemented (kind, name) pairs run JS-exact semantics; a real-but-
   * unimplemented method throws a LOUD "not supported yet" Error; a name
   * the kind's prototype lacks throws Node's catchable "<calleeName> is
   * not a function"; OBJ receivers call the own member (own properties
   * shadow prototypes in JS too); undefined/null receivers throw Node's
   * "Cannot read properties of ...". Arguments are already dyn.
   * `calleeName` is the source spelling for the error texts. Receiver and
   * args are borrowed; the result is owned (+1). MAY THROW.
   *
   * `methodKey`, when present, is the ELEMENT spelling `recv[k](...)`: the
   * member name is a runtime STRING rather than a compile-time one, and
   * `method` carries the source spelling of the key for the diagnostics
   * only. The key is reduced to a string by the same rule the keyed READ
   * uses (a string key rides, an f64 key takes toString), so `o[k]` and
   * `o[k]()` name the same member by construction. Evaluation order is
   * recv, key, args -- the Get itself happens inside the runtime, AFTER
   * the arguments evaluate, which is the same ordering divergence the
   * name-keyed arm already documents.
   *
   * LINK SWITCH, measured because the obvious guess is wrong: this is a
   * dynInvoke, so moduleUsesDynInvoke claims it, so a program whose ONLY
   * dyn method call is the element spelling now pulls scr_dyn_invoke.c
   * where it previously did not. A program that is one `o[k]()` and
   * nothing else goes 648 704 -> 674 816 bytes, +26 112 -- the dispatch it
   * now calls. A program with no dyn method call of either spelling is
   * byte-for-byte unchanged (hello-world: 645 632 both sides, identical
   * TU), so the historical size classes only move for programs that use
   * the construct. */
  | { kind: "dynInvoke"; recv: IrExpr; method: string; methodKey?: IrExpr; calleeName: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** A dyn ARRAY built element-by-element (JS mixed-element literals —
   * `['pwd', []]` — and evolving `[]` declarations): each element is
   * already a dyn value; the result owns them.
   *
   * An element listed in `spreads` FLATTENS instead of being pushed: its
   * dyn value is walked by JS's spread rule (arrays element-by-element,
   * strings by code point, bytes by byte, engine values through their own
   * iterator protocol) and every element lands in this array. A
   * non-iterable dyn kind throws, so a spread element — and ONLY a spread
   * element — can throw, and WHICH text it throws depends on the spread's
   * syntactic position, exactly as the variadic Object.assign pack picks
   * it: `what` spells the spread expression for V8's optimized apply-path
   * text ("v is not iterable (cannot read property undefined)"), taken
   * only when this is the sole spread AND the last element; `null` selects
   * the iterator-protocol texts, which describe the VALUE instead.
   *
   * This is the runtime-arity form of a DYN rest pack: `f(...params)`
   * where the callee's rest slot is one checked-dynamic array, so the
   * array's length is the call's arity and no fixed ABI slot has to be
   * decided at compile time. */
  | { kind: "dynArrLit"; elems: IrExpr[]; spreads?: { at: number; what: string | null }[]; /** Element positions that are elisions (`[1,,3]`): the slot is a HOLE, not undefined. */ holes?: number[]; type: IrType; loc: SrcLoc }
  /** The `Array` CONSTRUCTOR over a runtime-arity length — the dyn twin of
   * arrayNewLen, for `new Array(n)` where the element type has no static
   * home (`any[]` in a JavaScript source, an `unknown[]` slot). `arg` is
   * either f64 (the length is statically a number: the spec's ArrayCreate,
   * `scr_dyn_new_arr_len`) or dyn (the static type does NOT decide whether
   * the one argument is a length or the array's single element — JS asks the
   * runtime VALUE, and so does `scr_dyn_new_arr_ctor1`; `new Array('3')` is
   * `['3']`). The slots read undefined, which is what a JS hole reads —
   * the padding stance scr_dyn_key_set's index growth already ratified, and
   * the only observable difference is `in`/Object.keys/forEach's skip.
   * The operand is borrowed; the result is owned (+1).
   * MAY THROW: a length that is not a non-negative integer below 2^32 is
   * V8's catchable `RangeError: Invalid array length`. */
  | { kind: "dynArrNew"; arg: IrExpr; type: IrType; loc: SrcLoc }
  /** `new Map()` / `new Set()` in untyped JavaScript, where every type
   * argument of the constructor is `any` (no annotation, no contextual type,
   * no use that fixes one): a SCR_DYN_MAP box over a ScrMap whose KEYS and
   * VALUES are dyn boxes, keys hashed and compared by the value they carry
   * (SameValueZero — scr_map.c's SCR_MAP_KEY_DYN). The methods are the
   * runtime's (`dynInvoke` on the box reaches scr_dyn_map_invoke; `size` is
   * the keyed read's MAP arm; iteration drains through the iter-pack), so
   * the value rides every dyn slot the way any other dyn value does.
   *
   * This node REPLACES the opaque `dynObjLit` these constructors used to
   * lower to: a plain object with no member table, on which `m.set` answered
   * "m.set is not a function" for a method Node has and the build said
   * nothing.
   *
   * The weak flavors (`new WeakMap()` / `new WeakSet()`) hold their entries
   * strongly (no collector hook exists for a dyn key), refuse a primitive
   * key with V8's own TypeError, and carry neither `size` nor iteration.
   *
   * `seed` is the constructor's one iterable argument (a dyn operand,
   * borrowed): `new Map([[k, v]])` / `new Map(other)` / `new Set(xs)`. It is
   * drained once, at construction, in order. MAY THROW: a Map seed entry
   * that is not an entry object is V8's catchable TypeError. */
  | { kind: "dynMapNew"; flavor: "map" | "set" | "weakmap" | "weakset"; seed?: IrExpr; type: IrType; loc: SrcLoc }
  /** A dyn OBJECT built member-by-member. With no `fields` it is the empty
   * object (the JS stand-in for opaque container values — `new WeakMap()`
   * in harness code: the value exists for identity; every reached METHOD
   * use meets its own fence). With `fields` it is a JS object literal whose
   * keys are RUNTIME values (the computed-key idiom `{ [field]: criteria,
   * actual: 0 }` in test/common's _mustCallInner): each entry's key is a
   * string-typed expression (identifier/string keys lower to strLits;
   * computed keys evaluate their expression and pass through ToString —
   * JS's ToPropertyKey on the string side), each value is already dyn, and
   * entries evaluate key-then-value in SOURCE order (JS's object-literal
   * evaluation order; later duplicate keys win, insertion order preserved —
   * the checked-dynamic tree's own set semantics). Keys and values are borrowed (the member
   * retains the value in). Never throws itself. */
  | {
      kind: "dynObjLit";
      fields?: { key: IrExpr; value: IrExpr }[];
      /** Mark the finished object a STATIC COPY (scr_dyn_mark_static_copy),
       * so every mutating entry point refuses loudly on it instead of
       * writing where the write cannot be observed. Set by the module
       * NAMESPACE builders: the object is a snapshot of a module's export
       * storage, and Node's namespace is [[Set]]-proof and
       * [[Delete]]-proof — measured on v25.9.0, `ns.konst = 99` and
       * `delete ns.konst` both throw TypeError there, while an unmarked
       * literal silently accepted both and then read back 99. The refusal
       * is a DIVERGENCE from Node's TypeError, not a match; what it buys
       * is that the wrong value never reaches the program. */
      staticCopy?: boolean;
      type: IrType;
      loc: SrcLoc;
    }
  /** Runtime kind test on a dyn value — the narrowing tests tsc's
   * control flow understands on `unknown`: `typeof v === "string" |
   * "number" | "boolean" | "undefined"` and the unit comparisons `v ===
   * undefined` / `v === null` (`"nullish"` is the LOOSE `v == null` pair —
   * undefined or null in one test), and `v instanceof Uint8Array`
   * (`"bytes"` — the checked-dynamic tree's bytes kind; Node's Buffer IS a Uint8Array
   * subclass and both worlds answer true for it, SEMANTICS.md 45), plus
   * the two object-family tests: `"object"` is `typeof v === "object"`
   * exactly (true for the checked-dynamic tree's object, array, bytes, AND null kinds —
   * JS's oldest wart preserved), `"array"` is `Array.isArray(v)` (the
   * array kind alone), and `"truthy"` is ToBoolean over the whole dyn
   * (`if (v)` on unknown): undefined/null false, bool by value, number
   * falsy exactly for 0, -0, and NaN, string falsy exactly when empty,
   * object/array/bytes always true — JS-exact for every kind. A pure
   * kind-tag compare against the dyn node's kind (truthy also reads the
   * scalar payload); the operand is
   * borrowed, nothing allocates, never throws. Result is bool. Narrowed
   * READS afterwards bridge through `dynCheck` extraction
   * (trust-but-VERIFY: unlike unionNarrow, a read reached with a lying
   * kind throws instead of misreading the payload). `"error"` is
   * `v instanceof Error` on an unknown value: true exactly for the checked-dynamic tree's
   * error encoding — an object carrying the reserved "%error" key, the
   * shape caughtToDyn builds for Error payloads (SEMANTICS.md 67) — so a
   * caught Error passed through an unknown slot answers true like Node;
   * dynCheck against %Error extracts it. `"function"` is `typeof v ===
   * "function"` — true exactly for the checked-dynamic tree's function kind (boxed
   * closures); function values are truthy and answer FALSE to the
   * `"object"` test, JS-exact.
   *
   * `"arraybuffer"` is `v instanceof ArrayBuffer` on an unknown value —
   * the SIBLING of `"bytes"`, and it exists for the reason the two dyn
   * kinds exist at all. `bytes<buf>` boxes into its OWN kind
   * (SCR_DYN_ARRBUF; DYN_BYTES_KINDS), precisely so that an ArrayBuffer
   * cannot answer a Uint8Array test, so the test for it is the compare
   * against that kind. Without this arm the `unknown`-typed
   * `data instanceof ArrayBuffer` that every WebSocket message handler
   * writes was a refusal, and the `instanceof Uint8Array` line ABOVE it
   * silently decided the dispatch on its own. */
  /** `"map"` is `v instanceof Map` and `"set"` is `v instanceof Set` on an
   * unknown value. Both ride the SAME dyn kind (SCR_DYN_MAP is shared --
   * `Map<K,V>` and `Set<E>` collapse to identical ScrMap storage, told
   * apart only by the boxed type key's first byte, scr_dyn_map_cls's own
   * reasoning), so the bare kind compare answers for neither -- each test
   * is the runtime predicate that adds that one-byte discriminant
   * (scr_dyn_is_map / scr_dyn_is_set), the same shape `u8array` takes
   * below for the kind SCR_DYN_BYTES shares with DataView. */
  /** `view` is `ArrayBuffer.isView(v)` on an unknown value: `bytes` (every typed array AND DataView rides SCR_DYN_BYTES), plus, in a
   * module that links the engine, a typed array or DataView the ENGINE built and holds by reference. */
  /** `typedarray` is `v instanceof Int8Array | Uint8ClampedArray | Int16Array | ... | DataView` on an unknown value: `className` names the
   * element (an IrBytesElem, or "dataview"); the answer is the runtime's scr_dyn_is_typed, native and engine-held values alike. */
  /** `u8array` is `bytes` MINUS the DataViews: SCR_DYN_BYTES carries both
   * (DataView maps to bytes<u8>), so the bare kind compare answers TRUE
   * for a boxed DataView where Node's `instanceof Uint8Array` answers
   * false. `bytes` keeps its meaning -- "this dyn holds u8 bytes", which
   * is what every narrowing extraction wants -- and the instanceof site
   * uses the flavor-aware one. */
  /** `member` (with "class" only): the instance's class table must have NO
   * member of that name, so a user override or own member keeps the call
   * (lowerDynEmitterReceiverCall's gate on the builtin emitter). */
  | { kind: "dynTest"; test: "string" | "number" | "boolean" | "undefined" | "null" | "nullish" | "bytes" | "view" | "u8array" | "typedarray" | "arraybuffer" | "object" | "array" | "truthy" | "error" | "function" | "bigint" | "map" | "set" | "date" | "regex" | "class"; className?: string; member?: string; negated?: true; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Keyed read on a dyn value — `pkg.name` / `pkg["k"]` / the
   * `pkg?.scripts` chain step on a JSON.parse result. `key` is
   * string-typed (a strLit for the dot form); `type` is always dyn. An
   * OBJ receiver answers the member (+1) or the undefined singleton (the
   * own-property answer — prototype members like `toString` answer
   * undefined, SEMANTICS.md); ARR answers `length` and canonical
   * in-range indices, STR answers `length` (UTF-16-exact), both
   * undefined otherwise; NUM/BOOL/BYTES answer undefined. An
   * undefined/null receiver THROWS the catchable Node-shaped TypeError
   * ("Cannot read properties of undefined (reading 'k')") — unless
   * `optional` is set (a `?.` step, or a later step of a chain whose
   * earlier `?.` guards it): then it answers the undefined singleton,
   * JS's short-circuit. Receiver and key are borrowed; the result is
   * owned (+1). */
  /* `option`: the receiver is a net / tls connect-option value, so a checked cast of this read names the option. */
  | { kind: "dynKeyGet"; key: IrExpr; optional?: true; option?: true; indexKey?: true; value: IrExpr; type: IrType; loc: SrcLoc }
  /** `"k" in pkg` on a dyn receiver (literal keys only): OBJ answers
   * own-member presence (a member holding the undefined value still
   * answers true — the checked-dynamic tree stores presence, unlike the record form's
   * SEMANTICS.md 55 stance), ARR answers true for "length" and canonical
   * in-range indices, everything else answers false (tsc admits `in`
   * only on object-typed operands, so unit receivers — where JS throws —
   * are checker-unreachable and answer false). Borrowed operand, no
   * allocation, never throws. Result is bool. */
  | { kind: "dynHasKey"; key: string; negated?: true; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Strict equality between a dyn value and a SCALAR-typed value
   * (`v !== ""`, `v === 5` — one side `unknown`, the other f64/string/
   * bool): a guarded kind test plus payload compare — true exactly when
   * the checked-dynamic tree holds that scalar kind AND the payloads are strictly equal
   * (C == for numbers: NaN false, ±0 equal — JS-exact; bytewise for
   * strings). `left`/`right` keep SOURCE order (evaluation order is
   * JS's); at least one side is dyn-typed — BOTH-dyn compares run the
   * runtime's whole-dyn strict equality (scr_dyn_strict_eq: scalars by
   * value, units by kind, reference kinds by node identity — JS-exact
   * within the checked-dynamic tree's aliasing story). Both operands are borrowed,
   * nothing allocates, never throws. Result is bool. */
  | { kind: "dynScalarEq"; left: IrExpr; right: IrExpr; negated?: true; sameValue?: true; type: IrType; loc: SrcLoc }
  /** Statements inside an expression: `stmts` run in order, then `result`
   * is the expression's value — the lift behind assignment-as-expression
   * forms whose statement lowering needs temps and writes (destructuring
   * assignments in value position, keyed dyn writes yielding the RHS).
   * `type` IS result's type. Restricted on purpose: stmts must be
   * straight-line (varDecl/assign/exprStmt/field-and-record writes — no
   * control flow, no jumps; the validator enforces the subset), and any
   * varDecl-introduced local is a function local like every hidden temp. */
  | { kind: "seqExpr"; stmts: IrStmt[]; result: IrExpr; type: IrType; loc: SrcLoc; memberRead?: { keyed: boolean; unionId: string; field: string } }
  /** RequireObjectCoercible with V8's destructuring TypeError: throws
   * "Cannot destructure 'SPELLING' as it is undefined." (or "…null.") on
   * a nullish value — the property form "Cannot destructure property
   * 'FIRSTPROP' of 'SPELLING' …" when `firstProp` is set (V8 names the
   * pattern's first property) — and yields the value unchanged otherwise.
   * `spelling` is the RHS's compile-time source spelling. Value and type
   * are dyn (the dyn helper) or jsval (the island's prelude guard —
   * engine-thrown, catchable like every boundary throw). */
  | { kind: "dynDestrCheck"; value: IrExpr; spelling: string; firstProp?: string; type: IrType; loc: SrcLoc }
  /** GetIterator + the first `count` steps, as array destructuring sees
   * it. Over a dyn value: arrays step by index, strings by code point,
   * Buffers by byte; everything else throws V8's exact "<desc> is not
   * iterable (cannot read property Symbol(Symbol.iterator))" TypeError.
   * Over an island (jsval) value the engine runs the REAL iterator
   * protocol (user iterables included, IteratorClose per spec) behind the
   * same V8 message for non-iterables. The result is a FRESH array (dyn
   * or engine, matching the operand) of exactly `count` elements
   * (undefined-padded past the end) — the empty pattern passes count 0
   * and uses only the validation. Value is borrowed; the result is owned
   * (+1). */
  | { kind: "dynIterN"; value: IrExpr; count: number; type: IrType; loc: SrcLoc }
  /** `Array.from(src)` with no mapper over an untyped (checked-dynamic) source
   * in a JS file: the runtime's array-from walk (scr_dyn_arr_from) — string
   * code points, an array's copy, a Map/Set/typed-array's values, or an
   * array-like's `length` and indices. Value is borrowed; the result is a
   * fresh dyn array (+1) and the walk can throw (nullish, a getter). */
  | { kind: "dynArrFrom"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** The OVERFLOW key list of an index-signature record, in JS OWN-KEY
   * order (canonical array indices ascending first, then insertion order —
   * the runtime's scr_map_keys_js_order): a fresh string[] snapshot, the
   * iteration surface behind Object.keys/values/entries over hybrid
   * shapes. `obj` must be a record whose shape carries an indexValue; the
   * receiver is borrowed, the array is owned (+1). Declared fields are NOT
   * listed (they never live in the overflow map — the lowering prepends
   * them from the shape). Never throws. */
  | { kind: "recordOvfKeys"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** Is `key` a LIVE entry of the overflow map of an index-signature record
   * (scr_map_has_str)? The exact own-key membership of a PURE index shape,
   * whatever its value type: unlike a widened keyed read it cannot confuse a
   * missing key with a stored undefined, and it needs no undefined arm on
   * the value type. `obj` and `key` are borrowed; bool; never throws. */
  | { kind: "recordOvfHas"; obj: IrExpr; shapeId: string; key: IrExpr; type: IrType; loc: SrcLoc }
  /** The same enumeration as SLOT INDICES: a fresh f64[] of the overflow
   * map's LIVE entry slots, in exactly the JS own-key order recordOvfKeys
   * lists (the runtime's scr_map_slots_js_order). It exists so a generated
   * record walker can take the key and the value out of ONE entry
   * (recordOvfSlotGet) instead of snapshotting the keys and reading each
   * one BACK by key: the by-key read has a miss path, and on a shape whose
   * value width cannot represent undefined that miss path is the "record
   * has no key" trap. A walker that enumerates and then re-reads can never
   * take it, but "can never" is an argument about the surrounding code; an
   * entry read has no miss to answer at all, which is a property of the
   * operation. `obj` must be a record whose shape carries an indexValue;
   * the receiver is borrowed, the array is owned (+1). Never throws. */
  | { kind: "recordOvfSlots"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** The key (`part: "key"`, always string) or the value (`part: "value"`,
   * the shape's indexValue width) of ONE overflow entry, addressed by a
   * slot index that came from recordOvfSlots on the SAME record. There is
   * no lookup and therefore no miss: both parts read the entry the index
   * names. `slot` is f64; receiver and slot are borrowed, a refcounted
   * result is owned (+1). Never throws.
   *
   * The index is only meaningful while the map is unmodified — the same
   * condition the key snapshot already needed to name the same entry, so
   * this is not a new obligation. Every generated user is a walker that
   * writes only to a FRESH record it is building. */
  | { kind: "recordOvfSlotGet"; obj: IrExpr; shapeId: string; slot: IrExpr; part: "key" | "value"; type: IrType; loc: SrcLoc }
  /** Union construction: wrap an arm value into a fresh tagged box (the
   * frontend inserts these wherever a `B` flows into an `A | B` slot).
   * `tag` is the arm's index in the union's canonical arm list; `value` has
   * exactly that arm's type; `type` is the union. Allocates, returns owned
   * (+1); ownership of a refcounted payload MOVES into the union. Unions are
   * immutable once constructed. */
  | { kind: "unionWrap"; unionId: string; tag: number; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Runtime test on a catch binding (`value` is a caught-typed varRef,
   * borrowed). The primitive tests ("string"/"number"/"boolean") compare
   * the snapshot's kind tag — exactly what `typeof e === "..."` observes;
   * "instanceof" requires `className` (a hierarchy class) and tests an OBJ
   * payload's vtable preorder against its interval (false for every other
   * payload kind). `negated` flips the result (the `!==` spelling). */
  | {
      kind: "caughtTest";
      value: IrExpr;
      test: "string" | "number" | "boolean" | "instanceof";
      className?: string;
      negated?: boolean;
      type: IrType;
      loc: SrcLoc;
    }
  /** Checker-trusted extraction of a catch binding's payload as `type` —
   * the caught analog of unionNarrow: the frontend emits this only where
   * tsc's control-flow narrowing has already proven the matching test
   * (`e instanceof C` / `typeof e === "string"`), so the read is
   * kind-UNCHECKED at runtime. `type` is f64, bool, string, or a
   * hierarchy-class object; refcounted results come out retained (+1). */
  | { kind: "caughtNarrow"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** CHECKED extraction of a catch binding's payload as a hierarchy-class
   * instance — the caught analog of dynCheck, emitted for `e as C` casts
   * on catch bindings (the `(err as Error).message` idiom): an OBJ payload
   * inside C's preorder interval extracts (+1); every other payload THROWS
   * a catchable TypeError naming the class. Node's `as` is erasure — the
   * checked cast is the documented trust-but-verify stance for dynamic
   * values, extended to exception payloads. `type` is C's object type;
   * may-throw seeds like dynCheck. */
  | { kind: "caughtCheck"; value: IrExpr; className: string; type: IrType; loc: SrcLoc }
  /** A catch binding flowing into an `unknown` slot (`options.onError?.(e)`
   * — the caught snapshot converting to a dyn value, the typed→unknown
   * deep-copy stance extended to exception payloads, SEMANTICS.md 67).
   * Runtime dispatch on the snapshot's kind: string/number/boolean payloads
   * become the exact dyn scalars; an Error-family OBJ payload becomes the
   * dyn's error encoding — an object with the reserved "%error" marker key
   * plus "name"/"message" (and "code" when stamped), so `instanceof Error`
   * (dynTest "error"), the %Error dynCheck extraction, and String() answer
   * like Node; every other payload (records, arrays, closures, unions,
   * non-Error hierarchy objects — type-erased at runtime) becomes an EMPTY
   * dyn object: truthy, typeof "object", fields unreadable — the
   * "[object Object]" approximation, documented. `value` is a caught-typed
   * varRef (borrowed); `type` is dyn; the result is a fresh tree (+1),
   * never aliasing the payload. Never throws. */
  | { kind: "caughtToDyn"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Union payload extraction, tag-UNCHECKED: `value` is union-typed,
   * `type` is arms[tag], and the backend reads the payload assuming the
   * tag. Emitted only where the TAG IS ALREADY PROVEN AT RUNTIME: inside a
   * switch on `->tag` the compiler wrote, after a `unionIsTag` it wrote,
   * or as the one fall-through arm of an interned narrow/retag/field
   * helper whose other arms all throw. It is NO LONGER how a
   * checker-driven narrowing reaches its arm — maybeNarrow's bridge goes
   * through narrowedArmHelper now, because tsc being right is not the
   * same proposition as the value carrying the tag, and union arms
   * routinely share a runtime layout, so the difference is a wrong field
   * or a wild pointer rather than a diagnostic. Refcounted payloads come
   * out retained (+1). */
  | { kind: "unionNarrow"; unionId: string; tag: number; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Discriminant read `r.kind` on a union receiver: every arm is a
   * record/class possessing field `field` with the SAME primitive IR type
   * (f64|string|bool — `type`). Backends switch on the runtime tag and read
   * the field from the concretely-typed payload; string results come out
   * retained (+1). Composes with existing `strEq`/`bin`/`switch` nodes for
   * the narrowing tests themselves. */
  | { kind: "unionDisc"; unionId: string; field: string; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Keyed read `r.f` / `r[k]` on a union receiver whose arms answer
   * DIFFERENT (but joinable) types — the unionDisc generalization for
   * index-signature and optional-chain shapes (`env.PORTLESS_PORT` on
   * `ProcessEnv | Record<string, string>`, the tail read of
   * `loaded?.config.script`). `key` is a string-typed expression (a strLit
   * for dot access), evaluated ONCE before the tag switch. `type` is the
   * JOIN of the per-arm answers (each arm's declared answer is `type`
   * itself or one of its arms). Per arm, the backend answers: a record arm
   * with the key as a DECLARED field (literal keys only) reads the slot
   * and wraps into `type` when needed; a record arm with an index
   * signature goes through the per-(shape, type) keyed-read helper (the
   * recordKeyGet machinery — missing keys yield the undefined arm of
   * `type`, or trap when `type` has none, the same policy as the
   * single-record read); a UNIT arm (undefined/null — reachable only
   * through optional-chain tails, where JS answers undefined) yields the
   * interned undefined arm of `type`. The receiver and key are borrowed;
   * refcounted results are owned (+1). Never throws (a smuggled miss
   * traps in the helper). */
  | { kind: "unionKeyGet"; unionId: string; key: IrExpr; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Union tag test: true iff `value`'s runtime tag equals `tag` (negated:
   * differs). The narrowing test for UNIT arms — the frontend lowers
   * `v === undefined` / `v !== null` on a union-typed v here (tsc's
   * control-flow narrowing then types the branches, and reads inside them
   * bridge via unionNarrow as usual). Composes like unionDisc: the result
   * is a plain bool for if/while/ternary/! to consume. The union operand is
   * an ordinary borrowed temp; no ownership changes. */
  | {
      kind: "unionIsTag";
      unionId: string;
      tag: number;
      negated: boolean;
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** `===`/`!==` between two values of the SAME union: JS-exact strict
   * equality of the ARM values via a per-union interned helper — different
   * tags are never equal (distinct types, and null !== undefined), unit
   * arms of equal tag are equal, f64 arms compare with C `==` (NaN !== NaN,
   * +0 === -0), string arms compare bytes, bool arms compare values, and
   * ref arms (arrays, records, objects, functions, maps, sets, ...) compare
   * POINTER IDENTITY — exactly JS object equality. A union-vs-plain-arm
   * comparison (`u === "text"`) arrives here after the frontend wraps the
   * plain side (payload identity is preserved by the wrap, so ref-arm
   * semantics stay JS-exact). Operands are borrowed; result is a plain
   * bool. `negated` is the `!==` spelling. `sameValue` upgrades the f64
   * arm's compare from `===` to SameValue (NaN equals NaN, +0 differs
   * from -0) — the Object.is lowering; every other arm's compare is
   * shared between the two semantics. */
  | {
      kind: "unionEq";
      unionId: string;
      negated: boolean;
      sameValue: boolean;
      left: IrExpr;
      right: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** Backend-special-cased operations. console.log: f64/string/bool args,
   * void. console.error (console.warn lowers here too — Node's warn IS
   * error): the same args and formatting, written to STDERR; stdout
   * flushes first so merged (2>&1) output keeps source order.
   * promise.race: every arg is a PROMISE (the array literal's
   * entries, lowered individually — the array never materializes), the
   * type is the checker's combined result promise; the backend emits a
   * fresh promise plus one scr_promise_race_add per entry with an
   * interned per-(entry-inner → result-inner) adapter (raceAdapterFor) —
   * same-type entries share the runtime's copy adapter, arm entries wrap
   * into the result union, sub-union entries re-tag arm-wise. First
   * settle wins; rejections copy raw and count handled on the entry.
   * promise.reject: one %Error-rooted arg (the reason — rejection
   * payloads share the thrown-Error representation), type is the
   * context-named result promise; the backend mints a fresh promise and
   * rejects it through the exception cell (scr_throw_obj +
   * scr_promise_reject_pending), so the result enters the unhandled
   * ledger until observed, exactly like a reject() call.
   * promise.resolve: zero args (Promise<void>) or one PLAIN value of the
   * result's inner type (promise arguments never reach here — the
   * frontend returns them as-is, the spec's native-promise identity;
   * thenables and promise-armed unions fence); the backend mints a fresh
   * promise and fulfills it immediately per the inner kind. */
  | { kind: "intrinsic"; name: "console.log" | "console.error" | "promise.race" | "promise.all" | "promise.reject" | "promise.resolve" | "promise.settled" | "module.await" | "module.pending"; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Standard-library call (`process` members, node:fs functions). `fn` is a
   * closed union; arg/result types are fixed per member (validated against
   * LIB_FN_SIGS). Property READS (`process.argv`, `process.platform`) are
   * zero-arg libCalls. Args are BORROWED by the operation (frame temps
   * release at statement end); refcounted results come back owned (+1) —
   * `process.argv` returns +1 on ONE interned array (JS identity:
   * `process.argv === process.argv` is true; mutations persist across
   * reads), everything else is fresh. fs.* members can throw (catchable
   * string payloads formatted like Node's messages) — backends must consult
   * the may-throw seed set (MAY_THROW_LIB_FNS) in their analysis and emit
   * pending checks; process.* members never throw. `process.exit` flushes
   * stdout and terminates the process without running exit handlers. */
  | { kind: "libCall"; fn: IrLibFn; args: IrExpr[]; type: IrType; loc: SrcLoc; symSite?: string }
  /** `JSON.stringify(v)` — type-DIRECTED serialization: `value`'s static IR
   * type must be JSON-safe (f64/string/bool/record/array/union of those,
   * recursively — validated), and backends emit one serializer per type used
   * in stringify position (interned, like the array-HOF desugars) instead of
   * walking any runtime tag. Output is Node-compatible byte-for-byte with
   * ONE documented divergence: record fields serialize in canonical (sorted)
   * order, not insertion order (SEMANTICS.md). NaN/±Infinity stringify as
   * `null` and -0 as `0`, exactly like JS; a record field holding the
   * undefined arm of its union (an optional field) is DROPPED from the
   * output — Node's rule for undefined-valued properties. The value is
   * BORROWED; the result string is owned (+1). Never throws. */
  | { kind: "jsonStringify"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** The dynamic-boundary check — a CHECKED cast `dynValue as T`: validate
   * the dyn value's JSON dyn against `type` (a non-dyn, JSON-representable
   * IR type) and BUILD the typed value (+1), or THROW a catchable
   * TypeError-flavored, path-annotated string ("TypeError: expected number
   * at $.items[2].price, got string") through the exception cell. Semantics:
   * numbers/strings/bools match strictly (no coercions); records are
   * WIDTH-TOLERANT (extra JSON keys are ignored — this is check-and-extract,
   * not shape equality; missing or wrong-typed fields throw, EXCEPT that a
   * missing key for an undefined-armed union field — an optional field —
   * builds the interned undefined arm instead); arrays check every element;
   * unions try arms in canonical order and the first FULL match wins (no
   * match → throw; an undefined arm matches no dyn value); JSON null matches
   * exactly the nullT arm of a union target (bare null targets cannot
   * exist). MAY THROW:
   * backends' may-throw analyses must treat it like a `throw` statement.
   * The dyn operand is borrowed; the result is owned (+1). This is
   * scriptc-specific behavior — JS `as` never checks (SEMANTICS.md
   * documents it as the headline divergence: a lying cast throws instead of
   * corrupting memory). */
  /** `narrowBridge` marks the checker-driven scalar bridge maybeNarrow
   * builds over a dyn read (tsc narrowed the reference to f64/bool/string).
   * A TEST of such a value asks the dyn itself instead (narrowBridgeDyn):
   * where the narrowing is sound the answers are identical, and where the
   * checker's type is wider than it knows — a keyed read whose local holds
   * an absent key's undefined — the test is the one reader that must not
   * throw. Nothing else may be read from the flag. */
  | { kind: "dynCheck"; value: IrExpr; type: IrType; narrowBridge?: true; loc: SrcLoc }
  /** Static → island marshal (--dynamic builds only). `value`'s type is
   * f64/string/bool (marshaled by value) or a JSON-safe composite
   * (record/array/union — marshaled as a DEEP COPY through the emitted
   * type-directed JSON serializer and the engine's JSON parser; the
   * aliasing divergence is documented in SEMANTICS.md). Result is an
   * owned (+1) jsval; the operand is borrowed. Never throws. */
  | { kind: "jsMarshal"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** An operation on island values (--dynamic builds only), executed by
   * the embedded engine with JS-exact semantics (coercions come from
   * pinned prelude closures, not C reimplementations). `args` are
   * jsval-typed and borrowed. Result `type` per op: arithmetic
   * (add/sub/mul/div/mod/pow), unary neg/plus, getProp/getIdx,
   * callMethod/callFn/globalGet → jsval (+1); comparisons
   * (lt/le/gt/ge/eq/neq), truthy, not → bool; typeof, toStr → string (+1);
   * setProp/setIdx → void. `name` carries the property/method identifier
   * for getProp/setProp/callMethod/globalGet, absent otherwise. MAY THROW
   * (engine
   * exceptions bridge into the exception cell, catchably) — backends'
   * may-throw analyses must seed on every jsOp like a `throw`. */
  | { kind: "jsOp"; op: IrJsOp; name?: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Island → static validated exit (--dynamic builds only): `value` is
   * jsval-typed, `type` is the static target. STRICT for primitives (a
   * non-number refuses to exit as number — no coercion); composite
   * targets round-trip through the engine's JSON.stringify and the
   * existing dynCheck walker for the target (width-tolerant records,
   * path-annotated failures — identical semantics to `dyn as T`). MAY
   * THROW a catchable TypeError-shaped string. The operand is borrowed;
   * the result is owned (+1) for refcounted targets. */
  | { kind: "jsExit"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Island → static PROMISE bridge (--dynamic builds only): `value` is a
   * jsval whose declared type is Promise<T> (a package call's promise —
   * it lives in the engine); the result is a fresh pending static promise
   * the engine promise settles. `type` is promise-of-jsval (the settled
   * engine value crosses as a retained handle; typed uses exit like any
   * jsval) or promise-of-void (T mapped to void — nothing to carry).
   * Fulfillment wakes parked awaiters through the ready queue; rejection
   * crosses like a bridged exception (engine Errors become real static
   * Errors) and re-throws at the await or enters the unhandled ledger.
   * Bridging one engine promise twice makes two independent static
   * observers of the same settlement — semantically equivalent, slightly
   * redundant (SEMANTICS.md). Operand borrowed; result +1. MAY THROW
   * only on an engine-level surprise minting the subscription — backends
   * seed may-throw and emit the pending check like other island ops. */
  | { kind: "jsBridgePromise"; value: IrExpr; type: IrType; loc: SrcLoc };

/** The island operation set. Grouped by result type — see the jsOp node
 * doc. A closed union: every member has a lowering rule in the frontend,
 * a validation rule, and a scr_jsval_* implementation in scr_island.c. */
export type IrJsOp =
  | "add" | "sub" | "mul" | "div" | "mod" | "pow"
  | "neg" | "plus"
  | "lt" | "le" | "gt" | "ge" | "eq" | "neq"
  /** `v instanceof C` where BOTH sides are island values (a package-
   * exported class as the RHS): the spec's InstanceofOperator in the
   * engine, Symbol.hasInstance included; a non-object RHS throws the
   * engine's own TypeError, bridged catchably. */
  | "instanceOf"
  | "truthy" | "not" | "typeof" | "toStr"
  | "getProp" | "setProp" | "getIdx" | "setIdx"
  | "callMethod" | "callFn"
  /** Spread application on an island callee — `f(...pre, ...s)`, the
   * rest-forwarding idiom (`(...args) => g(...args)` under --dynamic).
   * Args are exactly (callee, pre, spread): `pre` is the engine array of
   * leading fixed arguments (jsOp arrLit), `spread` the spread source;
   * `name` carries the spread expression's source spelling (V8's nullish
   * spread-call TypeError spells it). The prelude helper uses REAL spread
   * syntax, so iterator protocols are the engine's own, with guards
   * front-running V8's exact spread-call TypeError texts. May throw. */
  | "callSpread"
  /** `new X(...)` where X is jsval-typed (package-declared classes):
   * JS_CallConstructor — args are the callee then the constructor
   * arguments, mirroring callFn. */
  | "construct"
  /** A member of the engine's global object by name (Math, parseFloat, ...)
   * — the receiver/callee for the island-backed ambient surface. Zero args;
   * `name` carries the global's identifier. May-throw for uniformity with
   * the other engine entries (the emitter's pending check runs after it). */
  | "globalGet"
  /** Island-native literals: an object literal / array literal whose
   * contextual type is `any` builds directly in the engine — objLit args
   * are alternating key/value jsvals (keys are marshaled strings), arrLit
   * args are the elements. Never throw. */
  | "objLit" | "arrLit"
  /** The engine-native TemplateStringsArray for an ISLAND TAG call: args
   * are 2n marshaled strings — n cooked then n raw — building a fresh
   * engine array whose `.raw` carries the raw spellings (tags dispatch on
   * it). Never throws. */
  | "tplStrings"
  /** Spread completion for an island-native object literal: copies
   * args[1]'s own enumerable properties onto args[0] (the spec's
   * CopyDataProperties — the engine's own Object.assign; null/undefined
   * sources spread nothing) and answers args[0] for chaining. May throw
   * (getters run). */
  | "objSpread"
  /** Accessor completion for an island-native object literal: defines a
   * GETTER property on args[0] (the object) — args are (obj, key string
   * marshal, getter function handle) — and answers the same object (the
   * chainable spelling: `defineGetter(objLit(...), k, f)`). The
   * self-referential doc-printer root-indent shape. Never throws. */
  | "defineGetter"
  /** The engine's own undefined / null as island values (zero args, never
   * throw): the unit arms of a union marshaling IN (`string | undefined`
   * into an 'any' slot — the undefined arm IS the engine undefined), and
   * conceptually the unit path of `x?.y` on 'any' (the emitter inlines
   * that one). */
  | "undefLit" | "nullLit"
  /** GetIterator over an island value — the for-of head over 'any' (the
   * engine's own protocol lookup; V8's not-iterable TypeError on refusal).
   * The loop drives next() through callMethod and reads value/done with
   * getProp/truthy. */
  | "iterNew"
  /** `o.name?.(...)` — the optional METHOD call on an island receiver: a
   * nullish member answers the engine's undefined, anything else calls
   * with `this = o` (JS-exact; non-callables throw in the engine). */
  | "optCallMethod";

/** Result-type rule for each island op (the validator enforces it; the
 * frontend constructs nodes with exactly these). */
export function jsOpResultKind(op: IrJsOp): "jsval" | "bool" | "string" | "void" {
  switch (op) {
    case "add": case "sub": case "mul": case "div": case "mod": case "pow":
    case "neg": case "plus":
    case "getProp": case "getIdx": case "callMethod": case "callFn":
    case "callSpread":
    case "construct":
    case "globalGet":
    case "objLit": case "arrLit": case "defineGetter": case "tplStrings": case "objSpread":
    case "undefLit": case "nullLit":
    case "iterNew": case "optCallMethod":
      return "jsval";
    case "lt": case "le": case "gt": case "ge": case "eq": case "neq":
    case "instanceOf":
    case "truthy": case "not":
      return "bool";
    case "typeof": case "toStr":
      return "string";
    case "setProp": case "setIdx":
      return "void";
    default: {
      const _exhaustive: never = op;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** True when a type is a union with an undefined arm — the optional-flavored
 * slot marker shared by the frontend (record literals may omit such fields)
 * and backends (JSON serializers DROP such fields when they hold undefined,
 * dynCheck builders produce the undefined arm for a MISSING key). Note the
 * question is about the TYPE, not a declaration's `?:` token: without
 * exactOptionalPropertyTypes, `{a?: string}` and `{a: string | undefined}`
 * are the same shape and behave identically — which is exactly Node's rule
 * (JSON.stringify drops ANY undefined-valued field, declared optional or
 * not). */
export function isUndefinedArmedUnion(
  t: IrType,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (t.kind !== "union") return false;
  const def = getUnion(t.unionId);
  return !!def && def.arms.some((a) => a.kind === "undefinedT");
}

/** True when a type is JSON-representable — the shared fence for
 * `jsonStringify` (what can be serialized) and `dynCheck` (what a dyn value
 * can be validated against): f64, string, bool, records, arrays, and unions
 * of those, recursively. Closures, class instances, dyn itself, and void are
 * not JSON. Registry lookups are parameters because the frontend holds
 * registries and the validator/backend hold maps. RECURSIVE shapes/unions
 * are handled COINDUCTIVELY (a revisited shape answers true — safety is
 * decided by the rest of the graph): a recursive TYPE is JSON-safe when
 * every reachable constituent is; a cyclic VALUE of such a type throws
 * Node's circular-structure TypeError at runtime instead. */
/** Does a static→dyn conversion of this operand produce a copy whose
 * later MUTATION would be silently lost?
 *
 * The static→dyn boundary deep-copies composites (toDynHelper), so a write
 * through the resulting dyn value lands on the copy. Node has no copy: the
 * callee writes the caller's object. The divergence is only OBSERVABLE
 * when the caller still holds a reference to the source — i.e. when the
 * converted operand is an lvalue (a variable, a field, an element) rather
 * than a value the conversion itself consumes (a literal, a call result).
 * `f({ a: 1 })` mutated inside `f` diverges from Node in a way nothing can
 * read, and must keep compiling; `f(cfg)` does not.
 *
 * ARRAYS and RECORDS answer true: their two representations are physically
 * different memory (a packed ScrArr / a C struct against a ScrDyn vector /
 * a key-value table), so aliasing is not available and the runtime marks
 * the copy instead — a write through it TRAPS with the reason rather than
 * being dropped. BYTES answer false: ScrBytes is refcounted and shared by
 * reference across the boundary, so those writes land. */
export function dynCopyIsObservable(e: IrExpr): boolean {
  const t = e.type;
  if (t.kind !== "array" && t.kind !== "record") return false;
  switch (e.kind) {
    // The caller keeps a name for the value, so the callee's write is
    // observable through it.
    case "varRef":
    case "selfRef":
    case "fieldGet":
    case "recordGet":
    case "arrayGet":
    case "recordKeyGet":
      return true;
    // Transparent re-typings of an operand: ask the value underneath.
    case "upcast":
    case "unionNarrow":
      return dynCopyIsObservable(e.value);
    default:
      return false;
  }
}

/** Does the dyn copy of this ARRAY expression stay a LIVE VIEW of the array
 * it was made from (runtime/src/scr_json.c, "live array views")?
 *
 * dynCopyIsObservable answers "is the caller still holding a NAME for the
 * value", which is true for an lvalue and false for anything a conversion
 * consumes. That is the right question for a copy nothing can keep in sync;
 * it is the wrong one for a view, because an array a call RETURNS, or a
 * container hands out, is usually still reachable from somewhere else
 * (`const ys = m.get(k)`, `const l = o.items()`): the write through the
 * dyn copy must reach that array too. So every crossing of an array whose
 * elements the view can write back (number, boolean, string, dyn) records
 * its origin, and only a LITERAL, which no one else can name, skips it.
 * Arrays of arrays, records and instances keep the lvalue-only mark and the
 * loud refusal: their elements are copies with no origin of their own. */
export function dynCopyHasLiveView(e: IrExpr): boolean {
  return arrayTypeHasLiveView(e.type) && e.kind !== "arrayLit" && e.kind !== "arrayNewLen";
}

/** The array types whose dyn copy can be a live view: the elements the
 * runtime can write back without a type change. */
export function arrayTypeHasLiveView(t: IrType): boolean {
  if (t.kind !== "array") return false;
  const k = t.elem.kind;
  // A UNION element boxes through the converters its crossing carries (ScrDynElemOps); a union that cannot
  // be boxed and checked keeps the plain copy (the emitter passes NULL ops).
  return k === "f64" || k === "bool" || k === "string" || k === "dyn" || k === "union";
}

/** The element shape of a record[] whose crossing into a dyn array is remembered so the cast back hands out the same array
 * (scr_dyn_arr_note_source): a VIEW SHAPE, whose elements' view slot says which dyn item each one is, so the runtime can check the two still
 * agree. A canon shape (one record per object, shape) is left alone: its records must come from the canon table. */
export function viewElemShape(records: ReadonlyMap<string, IrRecordShape>, elem: IrType): IrRecordShape | null {
  if (elem.kind !== "record") return null;
  const shape = records.get(elem.shapeId);
  return shape?.view === true && shape.canon !== true && !shape.tuple ? shape : null;
}

export function isJsonSafeType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  dateOk = false,
  dynFieldsOk = false,
): boolean {
  return isJsonSafeAt(t, getRecord, getUnion, false, new Set(), dateOk, dynFieldsOk);
}

/** The recursion behind isJsonSafeType. `inRecordField` is the ONE position
 * where an undefined arm is JSON-representable: an undefined-armed union as
 * a record field (the `a?: T` spelling) serializes by DROPPING the field
 * when it holds undefined and validates a MISSING key as the undefined arm
 * — both exactly Node. Everywhere else (a bare `T | undefined` value,
 * stringified whole or cast to) exactness is unreachable: Node's stringify
 * of bare undefined is not a string at all, and JSON text can never contain
 * a value that matches the arm. */
function isJsonSafeAt(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  inRecordField: boolean,
  visiting: Set<string>,
  dateOk: boolean,
  dynFieldsOk: boolean,
): boolean {
  switch (t.kind) {
    case "f64":
    case "string":
    case "bool":
      return true;
    case "array":
      return isJsonSafeAt(t.elem, getRecord, getUnion, false, visiting, dateOk, dynFieldsOk);
    case "record": {
      const shape = getRecord(t.shapeId);
      if (!shape) return false;
      // The recursive knot: answer true and let the rest of the graph
      // decide (any unsafe constituent is found on its own path; a false
      // short-circuits every `every` up the walk).
      if (visiting.has(t.shapeId)) return true;
      visiting.add(t.shapeId);
      // TUPLE positions are array slots, not droppable object keys: an
      // undefined-armed position stringifies as `null` in JS (not drop),
      // and both writers spell exactly that.
      if (!shape.fields.every((f) => isJsonSafeAt(f.type, getRecord, getUnion, true, visiting, dateOk, dynFieldsOk))) {
        return false;
      }
      // Overflow values sit in record-key position too: dyn is JSON-safe
      // HERE (the checked-dynamic tree serializes itself; undefined-valued entries drop
      // like any undefined-valued key), everything else follows the
      // record-field rule.
      if (shape.indexValue && shape.indexValue.kind !== "dyn") {
        return isJsonSafeAt(shape.indexValue, getRecord, getUnion, true, visiting, dateOk, dynFieldsOk);
      }
      return true;
    }
    case "union": {
      const def = getUnion(t.unionId);
      if (!def) return false;
      const key = `${t.unionId}:${inRecordField}`;
      if (visiting.has(key)) return true; // the recursive knot, union-flavored
      visiting.add(key);
      return def.arms.every((a) => isJsonSafeAt(a, getRecord, getUnion, inRecordField, visiting, dateOk, dynFieldsOk));
    }
    case "func":
    case "object":
    // Class values stringify as "{}" husks in Node (own enumerable statics
    // aside — not representable type-directedly); rejected like Maps.
    case "classval":
    // Maps are not JSON (JSON.stringify(new Map()) is "{}" in Node — an
    // empty-object husk nobody wants; stringify/dynCheck reject instead).
    case "map":
    // A WeakMap stringifies as "{}" for the same reason a Map does, and
    // it could not honestly enumerate even if it wanted to: its entries
    // are not reachable from the value.
    case "weakmap":
    // Sets stringify as the same "{}" husk — rejected like Maps.
    case "set":
    // Regexes are not JSON (JSON.stringify(/a/) is "{}" in Node — the same
    // empty-object husk as Maps; stringify/dynCheck reject instead).
    case "regex":
    // URLs stringify as "{}" husks in Node too (data properties live on
    // internal slots) — rejected the same way; use url.href instead.
    case "url":
    // URLSearchParams stringifies as the same "{}" husk — rejected; use
    // sp.toString() instead.
    case "searchParams":
    // Symbols are DROPPED by Node's stringify (undefined at the top level,
    // omitted as object values) — silent divergence banned; rejected.
    case "symbol":
    // Typed arrays stringify as index-keyed objects ({"0":1,...}) and
    // Buffers as {type:"Buffer",data:[...]} in Node — neither shape is
    // representable type-directedly; rejected like Maps.
    case "bytes":
    case "stats":
    case "spawnRes":
    case "fileHandle":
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
    // A Database / Statement stringifies as the same "{}" husk in Node —
    // every data property lives on an internal slot. Rejected like Maps.
    case "sqliteDb":
    case "sqliteStmt":
    case "childStream":
    case "procStream":
    case "jsval":
    case "caught":
    case "promise":
    case "generator":
    case "asyncGenerator":
    case "void":
      return false;
    // A DYN value in record-field position serializes through the checked-
    // dynamic tree, exactly as an overflow value does above, but ONLY for
    // JSON.stringify (dynFieldsOk): the same predicate also gates the checked
    // casts, where a dyn-field record must keep the dyn value, not dynCheck
    // into the record. Array slots keep the refusal (undefined -> null).
    // ORCHESTRATOR EXTENSION (mgresp, 2026-10-29).
    case "dyn":
      return dynFieldsOk && inRecordField;
    // Representable exactly as a union arm in record-field position (the
    // optional-field story above); bare undefined-armed unions stay fenced
    // out of both stringify and dynCheck (narrow with '!== undefined'
    // first, or model absence with a null arm).
    case "undefinedT":
      return inRecordField;
    // JSON null ↔ the nullT arm: null-armed unions stringify (`null`) and
    // validate (a JSON null matches exactly the nullT arm).
    case "nullT":
      return true;
    // A Date serialises as its ISO string (toJSON), null when invalid --
    // but only on the STRINGIFY side (dateOk): a JSON text never holds a
    // Date, so a checked cast out of the dynamic tree to a Date-bearing
    // type stays fenced (its own leaf rule, not this one).
    case "date":
      return dateOk;
    // JSON.stringify THROWS on a bigint ("Do not know how to serialize"),
    // so no JSON surface may carry one.
    case "bigint":
    // A KeyObject has no JSON form either (Node stringifies it to {}).
    case "keyobj":
    // Node stringifies a Hash or an Hmac to {} as well — the accumulated
    // message is internal state, not an enumerable property.
    case "hash":
    case "hmac":
    // A Cipher is a stream object whose every field is internal state;
    // no honest JSON surface either.
    case "cipher":
    case "decipher":
    // An AbortSignal is an object with no own enumerable properties, so
    // Node stringifies it to {} — no honest JSON surface either, and an
    // AbortController (one internal signal slot) is the same answer.
    case "abortSignal":
    case "abortController":
    // An Event stringifies to {} (every member is a prototype accessor).
    case "event":
    // A Response's own enumerable properties are none (status/ok/headers
    // are accessors on the prototype), so Node stringifies it to {} — no
    // honest JSON surface. A Headers view is the same answer.
    case "response":
    case "headers":
    // A RequestInit does not keep the keys the program wrote in the form
    // it wrote them, and a Request is never constructed: neither has an
    // honest JSON surface.
    case "requestInit":
    case "request":
    // Node serialises a stream and a reader as {}; no surface here.
    case "webStream":
    case "webReader":
    // A Blob / PromiseConstructor handle has no honest JSON surface either:
    // Node serialises a Blob as {} and a constructor not at all.
    case "opaque":
    // Neither WebRTC handle has an honest JSON surface: nothing
    // constructs one, and its members do not lower.
    case "rtcPeerConnection":
    case "rtcDataChannel":
      return false;
    default: {
      const _exhaustive: never = t;
      void _exhaustive;
      throw new Error("unreachable");
    }
  }
}

/** THE island boundary predicate: true when a static type can cross into
 * the island (jsMarshal — primitives by value, composites as deep JSON
 * copies) and back out (jsExit — strict primitive extraction, composites
 * through the dynCheck walker). Primitives are JSON-safe, so the rule
 * coincides with isJsonSafeType; it has its own name because the boundary
 * is its own concept — the frontend's implicit coercions, the explicit-cast
 * lowering, and the validator's jsMarshal/jsExit rules all ask this ONE
 * question, and the boundary rejection messages describe exactly this set. */
export function canCrossIslandBoundary(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return isJsonSafeType(t, getRecord, getUnion);
}

/** True for a closure type that can cross INTO the island as a host
 * function: every parameter jsval (the engine's arguments pass through as
 * handles — no per-type extraction exists inside a host call) and the
 * result jsval, void, or a primitive (which marshals back by value —
 * `(x) => x * 2` on an 'any' x infers a number return). Contextual typing
 * produces exactly this shape for callbacks passed to package APIs
 * (`.action((a, b) => ...)` against `(...args: any[]) => void`). Arity is
 * capped by the runtime's host-call argument buffer (scr_island.c). */
export const MAX_ISLAND_CALLBACK_ARITY = 16;
export function canMarshalFuncIntoIsland(t: IrType): boolean {
  return (
    t.kind === "func" &&
    t.rest !== true &&
    t.params.length <= MAX_ISLAND_CALLBACK_ARITY &&
    t.params.every((p) => p.kind === "jsval") &&
    (t.ret.kind === "jsval" || t.ret.kind === "void" ||
      t.ret.kind === "f64" || t.ret.kind === "bool" || t.ret.kind === "string")
  );
}

/** Parameter types a TYPED closure may declare when it crosses INTO the
 * island as a host function: jsval params take the engine argument as a
 * handle (the all-'any' shape above); every other admitted type converts
 * AT CALL TIME through the validated-exit machinery — strict primitives,
 * JSON round-trip composites (the dynCheck walker: width-tolerant records,
 * path-annotated failures). On top of the jsExit set, a bare `T | undefined`
 * union is admitted here — an absent or undefined engine argument takes the
 * undefined arm, exactly the missing-optional-field rule (and exactly the
 * commander case: `.action((text: string | undefined, opts) => ...)` sees
 * undefined when the command argument is omitted). */
export function isIslandCallbackParamType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (t.kind === "jsval") return true;
  if (isJsonSafeType(t, getRecord, getUnion)) return true;
  if (t.kind === "union") {
    // A bare undefined-armed union: every non-undefined arm must be
    // JSON-safe (arms never nest unions, so plain isJsonSafeType applies).
    const def = getUnion(t.unionId);
    return !!def && def.arms.every((a) => a.kind === "undefinedT" || isJsonSafeType(a, getRecord, getUnion));
  }
  return false;
}

/** Classify a typed island callback's RETURN for adapter synthesis: sync
 * kinds marshal back by value ('void'|'jsval'|'f64'|'bool'|'string' — the
 * canMarshalFuncIntoIsland set), 'json' marshals a JSON-safe composite
 * through the type-directed serializer + engine parse (the jsMarshal
 * composite path — commander's option-argument collectors return arrays
 * this way), and a Promise of the by-value kinds wraps as an engine
 * promise settled when the scriptc promise settles (async callbacks —
 * the `.action(async ...)` case). Null for anything else (Promise of
 * composites: still fenced). */
export function islandCallbackRet(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): { async: boolean; tag: "void" | "jsval" | "f64" | "bool" | "string" | "json" | "dyn" } | null {
  const tagOf = (r: IrType) =>
    r.kind === "void" || r.kind === "jsval" || r.kind === "f64" || r.kind === "bool" || r.kind === "string"
      ? r.kind
      : null;
  if (t.kind === "promise") {
    const tag = tagOf(t.inner);
    return tag ? { async: true, tag } : null;
  }
  const tag = tagOf(t);
  if (tag) return { async: false, tag };
  // A CHECKED-DYNAMIC result (a JS getter/callback whose inferred return
  // degraded — the doc-printer root-indent getter): the dyn value deep-
  // copies into the engine on return, exactly the jsMarshal dyn rule
  // (data kinds only; boxed functions/handles throw the catchable
  // TypeError). Sync only — no engine-promise tag exists for dyn values.
  if (t.kind === "dyn") return { async: false, tag: "dyn" };
  return isJsonSafeType(t, getRecord, getUnion) ? { async: false, tag: "json" } : null;
}

/** The TYPED extension of canMarshalFuncIntoIsland (a strict superset):
 * closures whose params are per-argument-convertible at call time
 * (isIslandCallbackParamType) and whose return classifies
 * (islandCallbackRet). Same arity cap — the runtime's host-call argument
 * buffer. Closures taking closures and 'unknown'-typed params stay fenced
 * (no per-type extraction exists for them inside a host call). */
export function canMarshalTypedFuncIntoIsland(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (t.kind !== "func") return false;
  // The ISLAND-REST form (`async (...args) =>` in JS under --dynamic —
  // the withPlugins wrapper): the trailing ABI param is the ENGINE array
  // of the call's surplus arguments; leading params convert per argument
  // like any typed callback. Plain rest signatures (dynRest, typed
  // rests) stay out — no completed-ABI spelling exists for them here.
  if (t.rest === true) {
    return (
      t.restAbi === "jsval" &&
      t.params.length >= 1 &&
      t.params.length <= MAX_ISLAND_CALLBACK_ARITY &&
      t.params[t.params.length - 1]!.kind === "jsval" &&
      t.params.slice(0, -1).every((p) => isIslandCallbackParamType(p, getRecord, getUnion)) &&
      islandCallbackRet(t.ret, getRecord, getUnion) !== null
    );
  }
  return (
    t.params.length <= MAX_ISLAND_CALLBACK_ARITY &&
    t.params.every((p) => isIslandCallbackParamType(p, getRecord, getUnion)) &&
    islandCallbackRet(t.ret, getRecord, getUnion) !== null
  );
}

/* ── the checked-dynamic FUNCTION boundary ──────────────────────────────
 * The STATIC twin of the island's typed-function marshaling
 * (canMarshalTypedFuncIntoIsland): closures cross the dyn boundary as a
 * callable dyn kind carrying the closure + a compiled per-signature call
 * thunk. Two directions, two predicates, mutually recursive with the
 * conversion domains (function types cannot ride records/unions — jsonSafe
 * excludes them — so the recursion terminates):
 *
 * IN (canBoxFuncIntoDyn, the dynFrom domain's function arm): calling the
 * box happens with DYN arguments, so every declared param must be
 * dynCheckABLE (the thunk validates each argument into it) and the result
 * must convert BACK to dyn (dynFrom's domain, functions included — a
 * wrapper returning a wrapper boxes recursively).
 *
 * OUT (the dynCheck domain's function arm): a dyn function landing in a
 * typed func slot either unwraps directly (the boxed signature key equals
 * the target's — same type, same ABI) or, when canAdaptDynFuncTo says the
 * pieces convert, wraps in a per-target ADAPTER closure that converts each
 * typed argument INTO dyn and validates the dyn result into the target's
 * return type.
 *
 * The ADAPTER is the optional half, and canDynCheckTo says so: EVERY func
 * target is checkable, because the exact-signature unwrap is a complete
 * answer on its own and both emitters emit it unconditionally. A target
 * they cannot adapt they can still exact-unwrap; anything else throws the
 * path-annotated TypeError. canDynCheckTo used to answer canAdaptDynFuncTo
 * here while its own nested walker answered true, which made one IR type
 * checkable as a record field and uncheckable standing alone — see the
 * comment on the func arm of canDynCheckTo below.
 *
 * Deliberately fenced OUT of both directions: generic signatures (no
 * concrete IR type exists), this-parameters, construct signatures (`new`
 * through a dyn value), properties ON function values, and params/results
 * outside the conversion domains (Maps above all — there is no dyn kind
 * for one at all). Promises CONVERT in (canConvertToDyn's promise arm — an
 * async dyn-boxed closure's return) but do not check OUT (`u as Promise<T>`
 * stays fenced).
 */

/** The runtime HANDLE kinds that cross the checked-dynamic boundary as
 * the checked-dynamic tree's HANDLE kind (SCR_DYN_HANDLE): boxed by REFERENCE (identity —
 * stateful I/O objects never copy), unboxed by tag check, members
 * dispatched at runtime onto the same entry points the static lowerings
 * use. The set is deliberately the handles whose member surfaces have
 * complete static lowerings (the http/net receiver surface —
 * `server.on('request', mustCall((req, res) => ...))` is the canonical
 * crossing); other handle kinds keep the honest cannot-box fence. Each
 * entry carries the runtime tag spelling and the class display name
 * (dynCheck's "expected IncomingMessage ..." texts). */
export const DYN_HANDLE_KINDS: ReadonlyMap<string, { tag: string; cls: string }> = new Map([
  ["httpReq", { tag: "SCR_DYNH_HTTP_REQ", cls: "IncomingMessage" }],
  ["httpRes", { tag: "SCR_DYNH_HTTP_RES", cls: "ServerResponse" }],
  ["netSocket", { tag: "SCR_DYNH_NET_SOCKET", cls: "Socket" }],
  ["netServer", { tag: "SCR_DYNH_NET_SERVER", cls: "Server" }],
  ["http2Session", { tag: "SCR_DYNH_H2_SESSION", cls: "Http2Session" }],
  ["http2Stream", { tag: "SCR_DYNH_H2_STREAM", cls: "Http2Stream" }],
  ["httpClientReq", { tag: "SCR_DYNH_HTTP_CLIENT", cls: "ClientRequest" }],
  ["regex", { tag: "SCR_DYNH_REGEX", cls: "RegExp" }],
  ["date", { tag: "SCR_DYNH_DATE", cls: "Date" }],
  // child stdio (`child.stdout` / `child.stderr`, and NodeJS.ReadableStream
  // under @types/node — types.ts maps the SPELLING `Readable` here, while
  // the shipped fallback declarations map the same name to the runtime
  // stream CLASS. A record field typed `Readable` inside a wide union is
  // therefore this kind, not `object:%Readable`, which is why a minimal
  // reproducer written against the fallback proves nothing about a site
  // reached through @types/node.) Its whole modeled surface is
  // on/once("data" | "end"), and the dyn dispatch reaches the SAME
  // scr_child_stream_on_* entry points the static lowering does.
  ["childStream", { tag: "SCR_DYNH_CHILD_STREAM", cls: "Readable" }],
  // An ES Symbol: an immutable identity value that boxes by REFERENCE (the
  // round trip keeps identity). Its dispatch ops live in scr_symbol.c and are
  // installed by the emitted main() exactly when that unit links
  // (moduleUsesSymbol). typeof answers "symbol".
  ["symbol", { tag: "SCR_DYNH_SYMBOL", cls: "Symbol" }],
  // A tls.SecureContext (scr_tls.c): the parsed cert/key pair is immutable and
  // boxes by REFERENCE, so the same context comes back out of an 'unknown'
  // slot (a Map value, a record field, an untyped return) with its identity.
  // Its ops are installed by the emitted main() exactly when the tls surface
  // links (moduleUsesTls, cc.ts's gate).
  ["secureCtx", { tag: "SCR_DYNH_SECURE_CTX", cls: "SecureContext" }],
  // crypto.KeyObject (createPrivateKey & co, and the tls `key` member): by
  // reference. Its members are not modeled through unknown (scr_asym.c's ladder).
  ["keyobj", { tag: "SCR_DYNH_KEYOBJ", cls: "KeyObject" }],
  // fs.Stats (fs.stat's callback value, statSync's result): by reference; the
  // size/mode/mtimeMs reads answer through the handle, the rest fence by name
  // (scr_lib.c's Stats ops).
  ["stats", { tag: "SCR_DYNH_STATS", cls: "Stats" }],
  // process.stdout / process.stderr (the procStream scalar, its value the fd): boxed by the fd
  // itself (scr_lib.c's scr_proc_stream_box), so the box's identity is the stream's. Emitters convert
  // the double to and from the handle pointer (C: uintptr_t casts; LLVM: fptoui/inttoptr).
  ["procStream", { tag: "SCR_DYNH_PROC_STREAM", cls: "WriteStream" }],
  // A WHATWG URL (scr_url_dyn.c): by reference, getters, setters, toString/toJSON and searchParams.
  ["url", { tag: "SCR_DYNH_URL", cls: "URL" }],
  // Its searchParams, or one the program constructed (same unit): the methods, and live iteration.
  ["searchParams", { tag: "SCR_DYNH_SEARCHPARAMS", cls: "URLSearchParams" }],
]);

/** The bytes ELEMENT kinds that cross the checked-dynamic boundary, each
 * with the dyn KIND that carries it. THE single source: both directions
 * (canConvertToDyn / canDynCheckTo, and their nested walkers) and both
 * backends read this map, so no lane can admit an element the other
 * refuses and no emitter can name a kind the predicates never let reach
 * it. `dynBytesAccounting`'s test fails if the map and the predicates
 * stop agreeing.
 *
 * `u8` and `buf` share ONE runtime representation (ScrBytes) and are
 * nonetheless two dyn KINDS rather than one kind carrying an element
 * tag. That is the whole safety argument for the pair. Sixty places in
 * the runtime ask `d->kind == SCR_DYN_BYTES` and then read `len`, index
 * bytes, join elements, or hand the payload to a socket write — every
 * one of them correct for a typed array and wrong for an ArrayBuffer,
 * which in Node has no length, no indices, no elements and is not a
 * valid chunk. A shared kind would have made each of those sixty a site
 * to audit and re-audit; a distinct kind makes them all exclude an
 * ArrayBuffer by construction, and the ones that SHOULD accept one opt
 * in by name. dynMatch is the sharpest case: it tests the KIND only, so
 * with a shared kind a `Uint8Array` would have matched an `ArrayBuffer`
 * union arm and the union would have worn the wrong tag — a silent
 * wrong answer, not a fence. With two kinds the existing test is right
 * again for free.
 *
 * The other typed-array elements (u32/i32/f32/f64/i8) stay out: the
 * checked-dynamic tree's element story is byte-shaped, and a wider
 * element would need its own read/write coercions to answer anything.
 * They keep the honest cannot-box fence. */
export const DYN_BYTES_KINDS: ReadonlyMap<IrBytesElem, { kind: string; dk: "BYTES" | "ARRBUF"; cls: string }> =
  new Map([
    ["u8", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Uint8Array" }],
    ["buf", { kind: "SCR_DYN_ARRBUF", dk: "ARRBUF", cls: "ArrayBuffer" }],
    // Every other view boxes as SCR_DYN_BYTES too, with its element kind
    // carried by the ScrBytes payload (elem). The kind alone cannot tell
    // the flavors apart, so every match and every extraction of these
    // arms also compares the element (scr_dyn_bytes_is): without that
    // compare an Int8Array box answers `instanceof Uint8Array` and a
    // Float32Array box matches the Int16Array arm of a union. The bigint
    // views (scr_json.c's bigint hooks) take the same route.
    ["i8", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Int8Array" }],
    ["i16", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Int16Array" }],
    ["u16", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Uint16Array" }],
    ["i32", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Int32Array" }],
    ["u32", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Uint32Array" }],
    ["f32", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Float32Array" }],
    ["f64", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Float64Array" }],
    ["u8c", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Uint8ClampedArray" }],
    ["f16", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "Float16Array" }],
    ["i64", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "BigInt64Array" }],
    ["u64", { kind: "SCR_DYN_BYTES", dk: "BYTES", cls: "BigUint64Array" }],
  ]);

/** The dyn->static extraction of a `bytes` value: `true` (the default)
 * returns the SAME payload retained, `false` returns a fresh copy.
 *
 * ONE definition, read by both backends, because a lane that copied while
 * the other aliased would be a differential failure with no diagnostic:
 * the two answers differ only in whether a later write is visible.
 *
 * `SCRIPTC_BYTESALIAS_OFF=1` is the REMOVAL CONTROL. It restores the
 * pre-change lowering exactly (scr_dyn_bytes_copy_out), so the fixtures
 * that fail on base can be shown to fail with the dial off on this branch
 * too, which is what separates "the change did it" from "something else in
 * the tree did it". */
export function bytesAliasOnExtract(): boolean {
  return !["1", "true"].includes(process.env["SCRIPTC_BYTESALIAS_OFF"] ?? "");
}

/** Whether a `bytes` type crosses the boundary at all — the one spelling
 * of the element test, so a new element kind is admitted in one place
 * rather than in the five predicates and two emitters that used to write
 * `t.elem === "u8"` out longhand. */
export function isDynBytes(t: IrType): boolean {
  return t.kind === "bytes" && DYN_BYTES_KINDS.has(t.elem);
}

/** A CLASS INSTANCE that crosses the checked-dynamic boundary as the
 * tree's instance kind (SCR_DYN_OBJINST): boxed by REFERENCE, narrowed
 * back by the same preorder-interval test `instanceof` uses, opaque in
 * between. THE single source for "may this class box" — both directions
 * (canConvertToDyn / canDynCheckTo) and both backends read it, so the
 * two lanes cannot admit different sets, and `dynClassDescs`' accounting
 * test fails if an emitter ever boxes a class this refuses.
 *
 * The ERROR hierarchy stays out, and not because it could not box. It
 * ALREADY has a dyn representation — `%Error` converts to the checked-
 * dynamic tree's error encoding ({%error, name, message, code?}: the
 * caughtToDyn shape every `catch (e)` payload and every rejection
 * reason arrives as) and dynCheck extracts a real ScrError back out of
 * it. Admitting the hierarchy here would give one value two
 * representations chosen by which conversion site it happened to reach,
 * and `u as Error` would then work or fail depending on that history.
 * One encoding per value is worth more than the two extra classes. */
/** Classes grafted with the EventEmitter API by applyMixin(Y, EventEmitter)
 * (lower-emitter-mixin.ts), and their subclasses. Their instances do not box
 * into a dyn slot: the dyn view of the instance has no emitter members
 * (`typeof x.emit` is 'undefined', `x.on` throws), which is the OPEN dyn
 * emitter defect (dynx1). Refused at compile time instead. Filled per
 * lowering by the class collector and reset when a lowerer starts. */
export const GRAFTED_EMITTER_CLASSES = new Set<string>();

/** The grafted classes (GRAFTED_EMITTER_CLASSES members) whose constructor runs `EventEmitter.call(this)` as an
 * unconditional top-level statement: the emitter's own keys (_events, _eventsCount, _maxListeners) are born at that
 * statement, so the instance's order record notes them there (IrClassDef.ordered carries the three names) and the
 * member table lists them as rows at that place (DynMemberRow "eeCell"). Per lowering, reset with the set above. */
export const GRAFTED_EMITTER_CELL_CLASSES = new Set<string>();

/** The three own keys `EventEmitter.call(this)` creates, in the order events.js assigns them. */
export const EMITTER_CELL_NAMES = ["_events", "_eventsCount", "_maxListeners"] as const;

/** The per-evaluation STATIC-SIDE classes (frontend/lowering/lower-evalclass.ts):
 * objects standing for a CLASS VALUE minted by a class expression inside a
 * function. They box into dyn as a class VALUE (a function object that holds the
 * evaluation: scr_dyn_new_evalclass), never as an instance bag of hidden captured
 * fields. Per lowering, reset with the set above. */
export const EVAL_STATIC_CLASSES = new Set<string>();

/** The hidden instance slot holding the ScrEmitter of an applyMixin(Y, EventEmitter) class. */
export const EMITTER_MIXIN_FIELD_NAME = "__scrEmitter";

/** The per-evaluation static sides whose class source text is not exact in this build (a module Node refuses, a decorated
 * class): their class value keeps the compile-time refusal into dyn, because `String(V)` must print Node's text. */
export const EVAL_NO_SRC_CLASSES = new Set<string>();

/** Classes whose class value cannot be constructed through dyn (no synthesizable `%dynNew`: abstract, generic, a lifted class
 * capturing bindings, a prototype-class, a builtin-derived constructor, or a constructor parameter with no dyn check), and every
 * class with such a descendant. Such a class value keeps the compile-time refusal wherever it would newly cross into dyn
 * (nested in a record/array/union, or an evaluated class). The BARE declared value predates this and keeps boxing. */
export const CLASS_NO_DYN_NEW = new Set<string>();

/** Declared classes whose constructor is INHERITED from a runtime emitter or stream base (no declared constructor on the way
 * up): `new C(opts)` through the class value would have to apply Node's emitter/stream options, which no dyn construct
 * row models. Such a class value keeps the compile-time refusal into dyn (a typed `new` of it is fenced the same way). */
export const CLASS_BUILTIN_CTORLESS = new Set<string>();
/** > 0 while the type layer (frontend/types.ts) asks canConvertToDyn: its decisions (a record or literal folded to a dyn container)
 * predate class values in dyn and keep their answer, which is "a class value does not convert". */
export const CLASSVAL_DYN = { off: 0 };

export function canBoxClassIntoDyn(className: string): boolean {
  return !RUNTIME_ERROR_CLASSES.has(className);
}

/** A static type that CONVERTS into a dyn value — the dynFrom domain:
 * JSON-safe data, bytes<u8> (payload copied), undefined-armed unions of
 * JSON-safe arms, boxable function types, and the runtime HANDLE kinds
 * (boxed by reference — DYN_HANDLE_KINDS), and CLASS INSTANCES
 * (boxed by reference too — canBoxClassIntoDyn). */
export function canConvertToDyn(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  if (isJsonSafeType(t, getRecord, getUnion)) return true;
  // bytes<u8> is a dyn kind the walker boxes ANYWHERE (payload copied),
  // including nested in records/arrays/unions — the tls/https options
  // record's cert/key/ca Buffers. isJsonSafeType rejects nested bytes
  // (no JSON-exact round trip), but dynFrom needs only that the walker
  // can build the dyn value, which it can — so canConvertToDyn folds the
  // bytes-bearing composites in beyond the JSON-safe core.
  if (canBoxBytesComposite(t, getRecord, getUnion)) return true;
  if (isDynBytes(t)) return true;
  // A BIGINT boxes as SCR_DYN_BIG — the digits retained, the value
  // shared. Admitted here and NOT in isJsonSafeType, and the split is
  // the whole story of the kind: a bigint has a perfectly good dynamic
  // representation and NO JSON one, because JSON.stringify(5n) throws in
  // V8. Folding it into the JSON-safe core would have made the emitted
  // stringify walkers claim a serialization that does not exist.
  if (t.kind === "bigint") return true;
  // The builtin error classes convert as the checked-dynamic tree's error
  // encoding ({%error, name, message, code?} — the caughtToDyn shape,
  // scr_dyn_from_error): the dyn 'error' listener boundary (a
  // mustCall-wrapped handler receiving the payload). One call serves the
  // whole hierarchy — the encoding carries the name and the identity edge
  // carries the class, so a %TypeError going in comes back a %TypeError.
  if (t.kind === "object" && isDynErrorClass(t.className)) return true;
  // Every OTHER class instance boxes by REFERENCE (SCR_DYN_OBJINST): the
  // object pointer plus its emitted descriptor, no copy, identity
  // preserved through the round trip. Nested leaves ride the same rule —
  // a record field or union arm of class type boxes exactly as the bare
  // type does, which is what lets a deep-copying record carry a class
  // member without the copy lying about it.
  if (t.kind === "object" && canBoxClassIntoDyn(t.className)) {
    return !EVAL_NO_SRC_CLASSES.has(t.className) && !(EVAL_STATIC_CLASSES.has(t.className) && CLASS_NO_DYN_NEW.has(t.className));
  }
  // A CLASS VALUE boxes as a function object (scr_dyn_class_value; an
  // evaluation's static side as a non-immortal one that holds the evaluation).
  if (t.kind === "classval" && CLASSVAL_DYN.off === 0 && canBoxClassIntoDyn(t.className)) return !CLASS_NO_DYN_NEW.has(t.className) && !CLASS_BUILTIN_CTORLESS.has(t.className);
  if (t.kind === "func") return canBoxFuncIntoDyn(t, getRecord, getUnion, visiting);
  // A MAP or a SET boxes by REFERENCE (SCR_DYN_MAP): the retained ScrMap
  // plus the interned typeKey of THIS type, a static emitted literal
  // exactly like the FUNC box's `sig`. No condition on the key or value
  // type, and that is sound rather than lax: the contents are never
  // converted and never readable through the dyn side (the box meets the
  // loud ladder for `get`, `size`, indexing and iteration), so the only
  // thing the crossing can do with a map is CARRY it and hand it back
  // through canDynCheckTo's twin — which demands the same typeKey and so
  // returns the identical static type.
  //
  // The typeKey is what makes admitting this a closure and not a wrong
  // answer. ScrMap names no IR type: `Map<string, number>` and
  // `Set<string>` both emit
  // `scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_F64, NULL, NULL, NULL)`,
  // byte for byte, so a keyless box would let `u as Map<string, number>`
  // unwrap a Set and answer its unused f64 slot from `m.get(k)` where
  // Node throws "m.get is not a function".
  if (t.kind === "map" || t.kind === "set") return true;
  if (DYN_HANDLE_KINDS.has(t.kind)) return true;
  // Promises box by REFERENCE (SCR_DYN_PROMISE): promise<dyn> carries its
  // ScrPromise directly (the payload is already a dyn value), any other
  // convertible-or-void inner boxes an ADAPTER promise whose emitted
  // settle callback converts the payload (rejections copy raw — reasons
  // are dynamically tagged). The dc tracePromise boundary and dyn-boxed
  // async closures are the crossings.
  if (t.kind === "promise") {
    return (
      t.inner.kind === "dyn" ||
      t.inner.kind === "void" ||
      canConvertToDyn(t.inner, getRecord, getUnion)
    );
  }
  if (t.kind === "union") {
    const def = getUnion(t.unionId);
    // The recursive knot, union-flavored: a union whose arms reach the same
    // union again (`type V = string | V[] | Map<string, V>`) is being
    // decided already further up the walk. Answer true HERE and let the
    // rest of the arms decide -- any arm that cannot convert still makes
    // the outermost `every` false. Without the guard the walk never
    // terminated: a Maximum-call-stack crash of the compiler itself.
    const knot = `union:${t.unionId}`;
    if (visiting.has(knot)) return true;
    visiting.add(knot);
    // JSON-safe arms box as before; BOXABLE FUNCTION arms join them (the
    // invalid-input probes iterate `[1, null, () => {}, true]` — the
    // union's func arm crosses through the checked-dynamic function
    // boundary exactly like a bare func dynFrom).
    //
    // A non-func ARM follows THIS SAME predicate, not the JSON-safe one:
    // both emitters lower a union's non-scalar arm by calling the arm's own
    // sc_td_* converter, so an arm boxes exactly as the same type would
    // bare. Keeping the arm on isJsonSafeType made a protobuf
    // `Long | number | null | undefined` (whose Long arm is a record
    // carrying `toNumber(): number` beside its data fields) fence while the
    // bare record crossed — the same value reached two ways. A bare FUNC
    // arm keeps its own stricter clause above.
    //
    // A METHOD BUNDLE arm (a record whose every member is a function — the
    // store-backend `{ auth(id), signal(id), ... }` shape) used to be
    // refused here too, and the reason was never about this direction: a
    // bundle boxes fine, but the `as unknown as Record<string, (id) => T>`
    // idiom immediately asks for it BACK, and canDynCheckTo could not
    // validate a record of funcs, so letting the value in only relocated
    // the fence to a declaration and poisoned its use sites. That out-
    // direction now walks func leaves, so the relocation does not happen
    // and the cut has no reason left.
    if (!def) return false;
    // The recursion guard the record case below already has. A RECURSIVE union
    // (`V = ... | V[] | { [k: string]: V }`, mysql2's ExecuteValues) re-enters
    // itself through its own array arm; a union whose arms are all JSON-safe
    // answers before this point, which is why only one with a non-JSON arm
    // (bigint, Date, Buffer) ever recursed without end. An in-progress union
    // answers true: any unconvertible arm is found on its own path.
    const unionKey = `u:${t.unionId}`;
    if (visiting.has(unionKey)) return true;
    visiting.add(unionKey);
    try {
      return def.arms.every((a) =>
        a.kind === "undefinedT" || isBlobArm(a) || isJsonSafeType(a, getRecord, getUnion) ||
        (a.kind === "func" && canBoxFuncIntoDyn(a, getRecord, getUnion, visiting)) ||
        (a.kind !== "func" &&
          canConvertToDyn(a, getRecord, getUnion, visiting)),
      );
    } finally {
      visiting.delete(unionKey);
    }
  }
  // An ARRAY of a convertible ELEMENT, by the same argument as the union
  // arm above: the emitted array converter pushes `sc_td_<elem>(e)` per
  // slot, so whatever the element boxes to, the array does — the container
  // adds nothing the walker must decide. isJsonSafeType and
  // canBoxBytesComposite already answer the scalar and bytes-bearing
  // element types; this rule adds the ones the record rule below admits.
  // FUNC elements stay out: the per-type converter has no func case at all
  // (a func boxes through the closure path, which only the record-field
  // and union-arm emitters reach), so admitting them would trade a fence
  // for an emitter crash. A METHOD BUNDLE element is in, for the reason
  // the union arm now admits one.
  if (t.kind === "array" && t.elem.kind !== "func") {
    return canConvertToDyn(t.elem, getRecord, getUnion, visiting);
  }
  // A FUNCTION element boxes through the per-type converter's func case (the
  // same checked-dynamic function box a record field gets), and only when the
  // signature is really callable through dyn: a `Function[]` (listeners()) is
  // an array of `(...unknown[]) => unknown` boxes, never stranded ones.
  if (t.kind === "array" && t.elem.kind === "func") {
    return canBoxFuncIntoDyn(t.elem, getRecord, getUnion, visiting);
  }
  // A RECORD carrying FUNCTION fields — a store bundle handed to an
  // `unknown` parameter. The walker boxes each field by its own kind, so a
  // boxable func field is exactly the union-arm rule above, one container
  // over. Index-signature shapes stay out: the overflow store's values have
  // no per-key kind to box against. `visiting` breaks recursive shapes (a
  // field whose type reaches its own record) the way the bytes walker does.
  if (t.kind === "record") {
    const shape = getRecord(t.shapeId);
    if (!shape) return false;
    // An INDEX-SIGNATURE record converts when its VALUE type does: the emitted
    // converter walks the overflow store in JS own-key order and boxes every
    // entry through the value type's own converter (a function value through
    // the checked-dynamic function box), so the entries DO have a per-key kind
    // to box against — the one the signature declares. The old refusal said
    // otherwise and kept `{ [name: string]: Closure }` (mysql2's authPlugins)
    // out of every dyn crossing. A JSON-safe signature never reached this
    // line (isJsonSafeType answered above).
    if (shape.indexValue !== undefined && !canConvertToDyn(shape.indexValue, getRecord, getUnion, visiting)) {
      return false;
    }
    // ACCESSOR SLOTS (`%get:x` / `%set:x`, accessorSlotProp) cross only as
    // real accessors: the record-to-dyn walker installs each one through the
    // runtime's accessor define (scr_dyn_obj_define_accessor), boxing the
    // closure as a dyn function, and places the property at its declared
    // position (keyOrder). A stranded box would make the property read
    // throw, so each accessor closure must box for real (checked below).
    // The reverse direction stays refused (canDynCheckTo), and a checked
    // cast of the crossed value into a DATA record copies its members
    // (see the accessor notes in the change report).
    // An accessor-carrying shape crosses only when the walker can build the
    // whole object: the mapper recorded the literal's key order, and the
    // shape is a plain literal (no owned-mask instance, no completed-literal
    // liveness, no overflow store, no tuple). Anything else keeps the fence.
    if (shapeHasAccessorSlots(shape) && !accessorShapeCrosses(shape)) return false;
    if (visiting.has(t.shapeId)) return true;
    visiting.add(t.shapeId);
    try {
      // An ACCESSOR slot must box for real: a stranded getter would be a
      // property whose read throws, which is a runtime throw in place of a
      // refusal. So its closure has to be callable through dyn.
      if (shapeHasAccessorSlots(shape)) {
        return shape.fields.every((f) =>
          accessorSlotProp(f.name) !== null
            ? canBoxFuncIntoDyn(f.type, getRecord, getUnion, visiting)
            : f.type.kind === "func" || canConvertToDyn(f.type, getRecord, getUnion, visiting));
      }
      // A FUNCTION field boxes either way: with its dyn call thunk when the
      // signature has one, and STRANDED — present, uncallable through the
      // dyn side — when it does not. The record is being CARRIED here (an
      // `unknown` parameter that probes for one method and ignores the
      // rest), so refusing the whole value because one field it never calls
      // has an unvalidatable parameter would be the wrong trade. A bare
      // function and a union arm keep the compile-time fence: there the
      // value exists to be called.
      return shape.fields.every((f) =>
        f.type.kind === "func" || canConvertToDyn(f.type, getRecord, getUnion, visiting));
    } finally {
      visiting.delete(t.shapeId);
    }
  }
  return false;
}

/** The bytes-bearing extension of the dynFrom domain: JSON-safe scalars
 * plus bytes<u8> anywhere, recursing through records (fields + index
 * value), arrays, and unit-armed unions — exactly the sc_td_* walker's
 * capability for the tls/https options-record shapes. Returns false for
 * a composite carrying any kind the walker cannot box (funcs, Maps,
 * handles nested in a record); those still fence. */
function canBoxBytesComposite(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  switch (t.kind) {
    case "f64":
    case "string":
    case "bool":
    case "dyn":
    case "undefinedT":
    case "nullT":
      return true;
    case "bytes":
      return DYN_BYTES_KINDS.has(t.elem);
    case "array":
      return canBoxBytesComposite(t.elem, getRecord, getUnion, visiting);
    case "record": {
      const shape = getRecord(t.shapeId);
      if (!shape) return false;
      // Recursive shapes answer coinductively, like isJsonSafeType.
      if (visiting.has(t.shapeId)) return true;
      visiting.add(t.shapeId);
      if (!shape.fields.every((f) => canBoxBytesComposite(f.type, getRecord, getUnion, visiting))) return false;
      return !shape.indexValue || canBoxBytesComposite(shape.indexValue, getRecord, getUnion, visiting);
    }
    case "union": {
      const def = getUnion(t.unionId);
      if (!def) return false;
      if (visiting.has(t.unionId)) return true;
      visiting.add(t.unionId);
      return def.arms.every((a) => canBoxBytesComposite(a, getRecord, getUnion, visiting));
    }
    default:
      return false;
  }
}

/** A type a dyn value can be VALIDATED into — the dynCheck domain:
 * JSON-safe data, bytes<u8> (a fresh copy out), the %Error extraction,
 * undefined-armed unions of JSON-safe arms, adaptable function types,
 * CLASS INSTANCES (an interval-checked reference unwrap — the widening
 * direction's twin, so nothing crosses in and is stranded), and the
 * runtime HANDLE kinds (a tag-checked reference unwrap —
 * DYN_HANDLE_KINDS). */
/** The order dynCheck must TRY a union's arms in: MOST SPECIFIC FIRST.
 *
 * Both emitters build a union's checked extraction as a chain of arm
 * MATCH tests, first hit wins, and both used the arms' canonical
 * (typeKey-sorted) order with the note "discriminated unions disambiguate
 * naturally: the arm whose declared fields all fit". They do not. A record
 * match is WIDTH-TOLERANT by construction -- dynMatch examines only the
 * arm's declared fields and ignores every other key -- so an arm whose
 * field-name set is a SUBSET of another arm's matches every value of the
 * bigger arm too, and canonical order decided which one won by an accident
 * of type-key spelling.
 *
 * Measured, on base, through the ordinary `as` spelling of a dyn:
 *
 *     type Mute = { schema: 'Mute'; chatJid: string }
 *     type Pin  = { schema: 'Pin'; chatJid: string; pinned: boolean }
 *     const ev = pinBag as (Mute | Pin); JSON.stringify(ev)
 *
 *   Node       {"schema":"Pin","chatJid":"5522@s.whatsapp.net","pinned":false}
 *   compiled   {"schema":"Pin","chatJid":"5522@s.whatsapp.net"}
 *
 * exit 0 both ways -- a SILENT wrong answer, not a fence: the value was
 * tagged Mute, so `pinned` had nowhere to live, and a later
 * `ev.schema === 'Pin'` narrowing threw the stranded-arm TypeError instead
 * of reading it.
 *
 * Ordering the record arms by DESCENDING declared-field count fixes exactly
 * that: a strict superset has strictly more fields, so it is always tried
 * before its subsets, and a value that genuinely lacks the bigger arm's
 * fields still falls through to the smaller one. Ties keep canonical order,
 * so the choice stays deterministic and both backends make it identically.
 *
 * Only the RECORD arms move, and only among their own positions: every
 * other kind matches a disjoint dyn kind (a string arm can never take an
 * object's match), so their order is unobservable, and leaving them pinned
 * keeps the emitted chain byte-identical for every union whose record arms
 * are already widest-first. This does NOT make an arbitrary overlap
 * decidable -- two arms in no subset relation can still both match a value
 * carrying the union of their fields, which is inherent to extracting a
 * tagged representation from an untagged one -- it removes the case where
 * one arm PROVABLY shadows another. */
export function dynCheckArmOrder(
  def: IrUnionDef,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
): number[] {
  const out = def.arms.map((_, i) => i);
  const recPos = out.filter((i) => def.arms[i]!.kind === "record");
  if (recPos.length >= 2) {
    const width = (i: number): number => {
      const arm = def.arms[i]!;
      return arm.kind === "record" ? (getRecord(arm.shapeId)?.fields.length ?? 0) : -1;
    };
    const sorted = [...recPos].sort((a, b) => width(b) - width(a) || a - b);
    recPos.forEach((p, k) => {
      out[p] = sorted[k]!;
    });
  }
  // The same rule for ARRAYS OF RECORDS: `RowDataPacket[] | FieldPacket[]` (mysql2's execute result, erased to one union) holds the
  // loose catch-all (a `constructor` member and an index signature, which any object satisfies) BEFORE the strict sibling, so the
  // first full match took every fields array as the loose arm and the position that wanted the strict one then trapped. Widest
  // first, and a record with an index signature counts as the narrowest of its width (it accepts what the others describe).
  const arrPos = out.filter((i) => {
    const a = def.arms[i]!;
    return a.kind === "array" && a.elem.kind === "record";
  });
  if (arrPos.length >= 2) {
    const awidth = (i: number): number => {
      const a = def.arms[i]!;
      if (a.kind !== "array" || a.elem.kind !== "record") return -1;
      const sh = getRecord(a.elem.shapeId);
      return (sh?.fields.length ?? 0) - (sh?.indexValue !== undefined ? 0.5 : 0);
    };
    const asorted = [...arrPos].sort((a, b) => awidth(b) - awidth(a) || a - b);
    arrPos.forEach((p, k) => {
      out[p] = asorted[k]!;
    });
  }
  return blobArmLate(def, out);
}

/** The walk order with the `Blob` arm as late as it can be, so that the values a program actually binds never pay its test. A
 * Blob is an object: an index-signature record arm would take it by width, so its arm stays ahead of the records. The scalar and
 * unit arms can take no object, so they move ahead of it from wherever they stood. */
function blobArmLate(def: IrUnionDef, order: number[]): number[] {
  const blob = order.filter((i) => isBlobArm(def.arms[i]!));
  if (blob.length === 0) return order;
  const rest = order.filter((i) => !isBlobArm(def.arms[i]!));
  const at = rest.findIndex((i) => def.arms[i]!.kind === "record");
  if (at < 0) return [...rest, ...blob];
  const scalar = (i: number): boolean => ["f64", "string", "bool", "bigint", "nullT", "undefinedT"].includes(def.arms[i]!.kind);
  const tail = rest.slice(at);
  return [...rest.slice(0, at), ...tail.filter(scalar), ...blob, ...tail.filter((i) => !scalar(i))];
}

/** How many distinct strings one field's discriminant set may carry
 * before the field is dropped as unconstrained. The emitted predicate is
 * one length-and-memcmp per member, so the cap is about the TU, not about
 * soundness: dropping a field only ever makes an arm easier to match.
 * Sized well past zapo's schema table (about twenty keys). */
export const DISCRIM_SET_MAX = 64;

/** Arm `i`'s string-literal discriminants, empty when the union carries
 * none. The one reader of IrUnionDef.armLits every other rule goes
 * through, so a def built before the field existed answers `{}` rather
 * than undefined. */
export function armDiscrimLits(def: IrUnionDef, i: number): Record<string, string[]> {
  return def.armLits?.[i] ?? {};
}

/** True when SOME arm carries a literal discriminant -- the condition
 * both emitters gate their discriminant-preferring first arm pass on, so
 * a union without one emits exactly the code it emitted before. */
export function unionHasDiscrim(def: IrUnionDef): boolean {
  return (def.armLits ?? []).some((m) => Object.keys(m).length > 0);
}

/** True when arms `a` and `b` are told apart by a literal discriminant:
 * some field BOTH constrain, to DISJOINT sets. One-sided knowledge does
 * NOT separate -- an arm that says nothing about `operation` can still
 * hold any value of it, so it steals its neighbour's values exactly as
 * before. */
export function discrimSeparates(def: IrUnionDef, a: number, b: number): boolean {
  const la = armDiscrimLits(def, a);
  const lb = armDiscrimLits(def, b);
  for (const k of Object.keys(la)) {
    const mine = la[k];
    const theirs = lb[k];
    if (mine === undefined || theirs === undefined) continue;
    if (!mine.some((v) => theirs.includes(v))) return true;
  }
  return false;
}

/** True when a per-arm literal table is worth KEEPING: two arms whose
 * sets for a shared field are DISJOINT. Anything weaker can never change
 * which arm a value matches, so the registry drops it rather than intern
 * a table that only grows the IR. */
export function armLitsConflict(lits: readonly Record<string, string[]>[]): boolean {
  for (let i = 0; i < lits.length; i++) {
    for (let j = i + 1; j < lits.length; j++) {
      const a = lits[i], b = lits[j];
      if (a === undefined || b === undefined) continue;
      for (const k of Object.keys(a)) {
        const mine = a[k];
        const theirs = b[k];
        if (mine === undefined || theirs === undefined) continue;
        if (!mine.some((v) => theirs.includes(v))) return true;
      }
    }
  }
  return false;
}

/** The MERGE of two per-arm literal observations of the SAME arm: a field
 * both sides constrain keeps the UNION of their sets (the arm holds
 * values of either), and a field either side leaves open is dropped (an
 * unconstrained field constrains nothing). Over the cap the field is
 * dropped too. Monotone downward -- a field, once gone, never returns. */
export function mergeArmLitSets(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const k of Object.keys(a)) {
    const mine = a[k];
    const theirs = b[k];
    if (mine === undefined || theirs === undefined) continue;
    const set = [...new Set([...mine, ...theirs])].sort();
    if (set.length > DISCRIM_SET_MAX) continue;
    out[k] = set;
  }
  return out;
}

/** The `Blob` ARM of a union that cannot collapse to the checked-dynamic tree (mysql2's `ExecuteValues`). A Blob alone is
 * DYN, a runtime function object; this arm holds that same ScrDyn pointer under a tag of its own, so every ownership operation
 * on it is the dyn one, `checked into` it asks whether the value is a Blob, and boxing it back hands out the pointer. */
export function isBlobArm(t: IrType): boolean {
  return t.kind === "opaque" && t.name === "Blob";
}

/** A union ARM no checked-dynamic value can be. The dyn tree has no kind for the named stdlib handle PromiseConstructor and
 * canConvertToDyn refuses it, so no static value crosses INTO an `unknown` as one: the arm is skipped by the matcher and by the
 * arm chain (both backends) rather than failing the whole union. Only a union ARM qualifies, and only beside at least one live
 * arm: a bare field of this kind would be a check that can never succeed, which stays a refusal. (`Blob` has a real arm,
 * isBlobArm.) */
export function dynNeverArm(t: IrType): boolean {
  return t.kind === "opaque" && !isBlobArm(t);
}

/** The two memos of canDynCheckTo, for a caller whose record and union tables no longer change (see the note inside it). */
export interface DynCheckMemo {
  jsonSafe: Map<IrType, boolean>;
  nested: Map<IrType, boolean>;
}

export function canDynCheckTo(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  seen: ReadonlySet<IrType> = new Set(),
  frozen?: DynCheckMemo,
): boolean {
  /* ONE memo for the duration of THIS call, and never wider.
   *
   * nestedOk below asks isJsonSafeType about every node it visits, and
   * isJsonSafeType is itself a full recursive walk of the record/union
   * graph -- so the pair is quadratic in the size of the type graph, and
   * generated protobuf types are where that bites. Counted on zapo-rest
   * app182 (--provenance-sources): 18,320 canDynCheckTo calls made
   * 5,591,101,070 nested isJsonSafeType calls over 444,399 distinct
   * types -- about 24 distinct per call, a 12,581x repeat. The worst
   * single call asked 169,890,601 times. With this memo the same build
   * runs 444,970 of those walks instead of 5,591,101,070 (12,565x fewer,
   * 99.992% hit rate) and the worst call drops from 169,890,601 to 995.
   *
   * PER CALL, NEVER GLOBAL. isJsonSafeAt answers FALSE for a shapeId the
   * record table does not hold YET, and that table GROWS during lowering,
   * so one type can legitimately answer false now and true later. A memo
   * outliving the call would serve the stale false after the growth --
   * a silent miscompile, not a slow build. A per-call memo cannot observe
   * the change, because nothing is interned while the predicate walks.
   *
   * Keyed on IrType IDENTITY: two structurally equal but distinct objects
   * simply miss, which costs a walk and can never answer wrong. */
  /* The one caller that may keep both memos between calls is the validator: it
   * only reads the finished module, so no shape, union or class set can change
   * under an entry. What is kept is context-free either way (a nested answer
   * that leaned on a type above it on the walk stack is never recorded, below).
   * Lowering must not pass `frozen`: its shapes are widened in place. */
  const jsonSafeMemo = frozen?.jsonSafe ?? new Map<IrType, boolean>();
  const jsonSafe = (x: IrType): boolean => {
    const hit = jsonSafeMemo.get(x);
    if (hit !== undefined) return hit;
    const v = isJsonSafeType(x, getRecord, getUnion);
    jsonSafeMemo.set(x, v);
    return v;
  };
  if (jsonSafe(t)) return true;
  if (isDynBytes(t)) return true;
  // The OUT direction of the bigint box: a kind test and a retained
  // unwrap. Admitted in lockstep with canConvertToDyn above, and the
  // lockstep is load-bearing rather than tidy — letting a bigint IN
  // without letting it back OUT is what stranded the method bundles, and
  // it would have stranded exactly the value `BigInt.asIntN(32, e)`
  // needs to read back out of an 'unknown' parameter.
  if (t.kind === "bigint") return true;
  // The OUT direction of the error encoding: the marker test, plus — for a
  // SUBCLASS target — the identity cache's interval test (dynErrorClassKind).
  if (t.kind === "object" && isDynErrorClass(t.className)) return true;
  // The OUT direction of the instance box: an interval-checked
  // reference unwrap against the class's preorder interval (+1 — the
  // same object, never a copy, so identity survives the round trip).
  // Unlike the runtime handle kinds this is admitted NESTED as well (the
  // walker below): the emitted matcher has an interval test to answer a
  // class leaf with, which is exactly what the handle kinds lack.
  if (t.kind === "object" && canBoxClassIntoDyn(t.className)) return true;
  // The OUT direction of a declared class's VALUE: the function box's class descriptor names the class (a
  // per-evaluation class value is an `object` of its static side, above).
  if (t.kind === "classval" && canBoxClassIntoDyn(t.className) && !EVAL_STATIC_CLASSES.has(t.className)) return true;
  // A FUNCTION target, at the TOP level, answers exactly what the same
  // type answers as a nested LEAF (`nestedOk`'s func case below): YES,
  // unconditionally. The two used to disagree — the leaf said true with a
  // comment explaining why, and this line said `canAdaptDynFuncTo`, so one
  // IR type was checkable as a record field and uncheckable standing
  // alone. Nothing in either emitter needed the stricter answer:
  //
  //   * dynMatchHelper's func case is the exact-signature strcmp, with no
  //     adaptability condition at all (emit-walkers.ts:1022, llvm/dyn.ts:585);
  //   * dynCheckHelper's func case emits the kind test, the exact unwrap,
  //     and THEN branches on canAdaptDynFuncTo for the optional adapter —
  //     its own comment says "NON-adaptable targets have no adapter to wrap
  //     in: exact unwrap or the path-annotated TypeError"
  //     (emit-walkers.ts:1640, llvm/dyn.ts:1088);
  //   * and the frontend's `as` path has ALWAYS admitted every func target
  //     for that reason (lower-exprs.ts:10697, "NON-adaptable signatures …
  //     cast too, with EXACT-UNWRAP-ONLY semantics").
  //
  // So this was a gate narrower than the capability behind it, and the
  // narrowness was not visible where it cost: it reached zapo through
  // canBoxFuncIntoDyn's PARAMETER test, where a store method taking a
  // `(id: number) => Rec | Promise<Rec>` generator could not be boxed
  // callably — not because a dyn value cannot be validated into that
  // generator (it can, by exact unwrap) but because it cannot be ADAPTED
  // into one. Two of zapo's five stranded dyn-func boxes are that, and
  // nothing else (estado-dynfunc.md; probes d1/d2/d1c).
  //
  // Semantics, stated so the widening is not mistaken for a loosening: a
  // dyn function fills a func slot only if it was boxed FROM that slot's
  // own type (same interned typeKey ⇔ same IR type ⇔ same ABI) or can be
  // adapted; anything else throws the path-annotated TypeError. Admitting
  // the target here adds no silent conversion — it replaces a compile-time
  // refusal with the runtime answer the `as` spelling of the identical
  // cast already gives.
  if (t.kind === "func") return true;
  // The OUT direction of the map box: a kind test, a typeKey strcmp and a
  // RETAINED unwrap (+1 — the same ScrMap, so identity survives the round
  // trip). Admitted in lockstep with canConvertToDyn above, and the
  // lockstep is the load-bearing half rather than the tidy one: letting a
  // map IN without letting it back OUT is exactly what stranded the
  // method bundles, and here it would strand every record that carries a
  // `ReadonlyMap` — which is the whole population this kind exists for.
  if (t.kind === "map" || t.kind === "set") return true;
  if (DYN_HANDLE_KINDS.has(t.kind)) return true;
  if (t.kind === "union") {
    const def = getUnion(t.unionId);
    if (!!def && def.arms.every((a) => a.kind === "undefinedT" || jsonSafe(a))) {
      return true;
    }
  }
  // Containers whose every leaf is one the nested walkers can emit:
  // JSON-safe data, bytes<u8>, a dyn ('unknown') leaf, a CLASS INSTANCE
  // leaf, or a FUNCTION leaf (dynMatch tests the boxed signature,
  // dynCheck unwraps or adapts it). Runtime HANDLE leaves are still
  // refused — canDynCheckTo grants those STANDING ALONE, but dynMatch has
  // no tag test for one, so admitting them here would trade a fence for
  // an emitter crash.
  //
  // `seen` guards the walk: a self-referential shape would recurse
  // forever. A shape already on the stack answers TRUE, since the check
  // being built for it is the one that will validate it.
  /* ONE memo for nestedOk's OWN answers, for the duration of THIS call.
   *
   * The jsonSafe memo above made each nested question cheap; it did not stop
   * the questions being asked. nestedOk has no memo of its own, so a type
   * graph that is a DAG is walked as if it were a TREE: every path to a
   * shared subtree re-walks it, and the count is multiplicative in the
   * sharing. Measured on zapo-rest app182 (--provenance-sources) that is the
   * dominant cost of the whole frontend -- 18,320 canDynCheckTo calls
   * visited 5,591,101,070 nodes standing on only ~24 DISTINCT types per
   * call, so 99.99% of the visits re-derived an answer already derived.
   *
   * WHY IT IS SOUND, AND WHY THE ASSUMPTION BOOKKEEPING IS NOT OPTIONAL.
   * The recursion is COINDUCTIVE: a type already on the walk stack answers
   * TRUE (the check being built for it is the one that will validate it).
   * That answer is an ASSUMPTION about an ancestor, so a result derived
   * under it is NOT a property of the type alone -- it is the answer FOR
   * THAT PATH. Caching one would serve a path-conditional true to a
   * different path. Concretely, with `A = { f: B, g: promise }` and
   * `B = { f: A }`: asked from A, B answers true (A is on the stack); asked
   * on its own, B answers false (A is expanded, and its promise field
   * refuses). Two different answers for one type, both correct where they
   * were produced.
   *
   * So the memo records an entry ONLY when the computation demonstrably
   * consulted nothing above the node: `minAssumed` carries the SHALLOWEST
   * stack depth any descendant read, and an entry is written only when that
   * depth is the node's own or deeper -- i.e. every cycle the subtree closed
   * was contained inside it. Such a result is the same in every context,
   * because the computation never looked at the context.
   *
   * That this leaves the ANSWER unchanged, not merely sound: the recursion
   * is a conjunction of subgoals whose disjuncts are all context-free, so a
   * successful derivation is a coinductive proof and every type appearing in
   * one is itself derivable standing alone -- which is exactly the value the
   * memo holds. A cached value can therefore never be the one that turns a
   * true root false, and since a cached value is never MORE permissive than
   * the path-conditional one it replaces, no false root can turn true.
   *
   * PER CALL, NEVER GLOBAL -- the same reason the jsonSafe memo above is:
   * getRecord answers undefined for a shapeId the table does not hold YET,
   * and the table grows during lowering. Nothing is interned while the
   * predicate walks, so a per-call memo cannot observe the growth. */
  const nestedMemo = frozen?.nested ?? new Map<IrType, boolean>();
  /* The walk stack as type -> the DEPTH it was pushed at, so a coinductive
   * hit can say how far ABOVE the current node it reached. `seen` (empty
   * from every call site today) seeds at -1: an assumption from outside this
   * walk is shallower than anything in it, so nothing under it is cached. */
  const stack = new Map<IrType, number>();
  let depth = 0;
  let minAssumed = Number.POSITIVE_INFINITY;
  const nestedOk = (x: IrType): boolean => {
    const hit = nestedMemo.get(x);
    if (hit !== undefined) return hit;
    if (jsonSafe(x)) {
      nestedMemo.set(x, true);
      return true;
    }
    if (isDynBytes(x)) {
      nestedMemo.set(x, true);
      return true;
    }
    // A dyn ('unknown') LEAF: the target itself says "anything fits here",
    // so there is nothing to validate. Both walkers have said so since
    // they were written — dynMatch's record case skips dyn fields
    // outright and its bare `dyn` case returns true; dynCheck's record
    // case retains the subtree (a MISSING key becoming the undefined dyn
    // value, JS's own missing-property read). Only the predicate had no
    // case for it.
    if (x.kind === "dyn") {
      nestedMemo.set(x, true);
      return true;
    }
    // A BIGINT leaf — the union arm that `bigint | boolean | number |
    // string` (BigInt's own parameter type) is made of, and a record
    // field carrying one. dynMatch tests the kind and dynCheck unwraps
    // it, so a leaf is exactly as emittable as the bare type.
    if (x.kind === "bigint") {
      nestedMemo.set(x, true);
      return true;
    }
    // A CLASS INSTANCE leaf — the record field or union arm a widened
    // value carries one container down (a media union's `Readable` arm
    // inside a message record). It is admitted here for the same reason
    // the func leaf is, and the walkers can emit it for the same reason:
    // dynMatch has the interval test (scr_dyn_objinst_is) and dynCheck
    // has the interval-checked unwrap, both added with the kind.
    //
    // The symmetry is the point, not a bonus. canConvertToDyn admits a
    // class leaf through its record and array rules, so refusing it here
    // would let the value IN and strand it — the method-bundle lesson the
    // union-arm comment above records, where the fence merely moved to
    // the declaration that asked for the value back.
    // An %Error LEAF — the record field a widened value carries one
    // container down, which is the shape zapo's whole plugin surface turns
    // on: `debug_client_error` carries `{ error: Error }`.
    //
    // This line and the TOP-LEVEL arm sixty lines above it (`t.kind ===
    // "object" && t.className === "%Error"`) used to disagree about the
    // SAME IR type — the rows-3-and-4 shape exactly, a predicate answering
    // one way standing alone and another as a record field. And the
    // disagreement was one-directional in the worst way: canConvertToDyn's
    // record rule recurses with the FULL predicate, so an %Error field has
    // ALWAYS converted IN. Letting a value in without letting it back out
    // is the method-bundle lesson, and here it stranded every record that
    // carries an Error.
    //
    // The walkers can emit the leaf for the reason the class leaf can:
    // dynCheck has the %error-marker test and the identity-cached
    // extraction (emit-walkers.ts's object case, llvm/dyn.ts's), and
    // dynMatch has the marker test added beside it — the SAME test
    // dynCheck performs, so no arm can match and then fail to check.
    //
    // The hierarchy's SUBCLASSES ride the same leaf: the marker test says
    // "an error" and the identity cache's interval test says WHICH, so a
    // %TypeError or %ReferenceError leaf is as exact as the root's
    // (dynErrorClassKind states why, %DOMException included).
    // canBoxClassIntoDyn remains the answer for every other class.
    if (x.kind === "object") {
      const okObj = isDynErrorClass(x.className) || canBoxClassIntoDyn(x.className);
      nestedMemo.set(x, okObj);
      return okObj;
    }
    if (x.kind === "classval") {
      const okCv = canBoxClassIntoDyn(x.className) && !EVAL_STATIC_CLASSES.has(x.className);
      nestedMemo.set(x, okCv);
      return okCv;
    }
    // A MAP or SET leaf — the record field a widened value carries one
    // container down, which is the ONLY shape zapo needs: the
    // `ReadonlyMap` inside `getCollectionState`'s returned record and
    // inside `setCollectionStates`' accepted one. Admitted here for the
    // reason the class leaf is, and the walkers can emit it for the same
    // reason: dynMatch has the typeKey strcmp and dynCheck has the
    // key-checked retained unwrap, both added with the kind. Refusing it
    // here while canConvertToDyn admits it would let the value IN and
    // strand it — the method-bundle lesson, one container down.
    if (x.kind === "map" || x.kind === "set") {
      nestedMemo.set(x, true);
      return true;
    }
    // A runtime HANDLE leaf (a Symbol, a Date, a socket): the matcher is the
    // tag test (`d->kind == HANDLE && tag == T`) and the arm/builder is the
    // tag-checked reference unwrap, the same pair the top-level target uses.
    // It had no nested answer while dynMatch had no tag test.
    if (DYN_HANDLE_KINDS.has(x.kind)) {
      nestedMemo.set(x, true);
      return true;
    }
    /* The coinductive hit. It is the ONE answer that is not a property of
     * the type alone, so it is never memoised, and it publishes how far up
     * it reached so no ancestor between here and there is memoised either. */
    const at = stack.get(x);
    if (at !== undefined) {
      if (at < minAssumed) minAssumed = at;
      return true;
    }
    /* PUSH/POP, not COPY. This was `const deeper = new Set(stack).add(x)`,
     * which allocated and filled a fresh Set at EVERY node of the walk — so
     * a walk of N nodes at depth d cost O(N*d) set inserts before it looked
     * at a single field. The contents handed to each recursive call are
     * identical either way (the ancestors on the current path, plus x), so
     * this is the same predicate; it just stops rebuilding the path at every
     * step. Measured on zapo's protobuf shapes, this arrow was the single
     * largest self-time frame in the whole frontend. */
    const myDepth = depth++;
    stack.set(x, myDepth);
    const outerAssumed = minAssumed;
    minAssumed = Number.POSITIVE_INFINITY;
    const ok = nestedBody(x);
    const innerAssumed = minAssumed;
    stack.delete(x);
    depth--;
    // Self-contained: nothing this subtree read lives above it, so the
    // answer is context-free and may be served to any other path.
    if (innerAssumed >= myDepth) nestedMemo.set(x, ok);
    minAssumed = innerAssumed < outerAssumed ? innerAssumed : outerAssumed;
    return ok;
  };
  /* The kind dispatch of nestedOk, split out so the push above has exactly
   * one matching pop no matter which arm answers. */
  const nestedBody = (x: IrType): boolean => {
    // A FUNCTION leaf — a callable record field, which is how every
    // protobuf message type reaches here (the Long's `toNumber`). The
    // checked-dynamic tree's function box carries the interned typeKey it
    // was boxed from, so dynMatch answers by comparing that signature and
    // dynCheck unwraps the very closure. No condition on the signature is
    // needed for the walkers to be emittable: a target they cannot ADAPT
    // they can still exact-unwrap, and the matcher is the exact-unwrap
    // test either way.
    if (x.kind === "func") return true;
    if (x.kind === "array") return nestedOk(x.elem);
    if (x.kind === "record") {
      const shape = getRecord(x.shapeId);
      // A TUPLE is admitted like any record: both walkers already validate
      // it positionally (a JSON array of exactly the arity, an index path in
      // the TypeError) and recurse into every element with the generic leaf
      // helper, so only the predicate said no -- and only for tuples with a
      // leaf jsonSafe does not cover (a dyn element, a class, a Map).
      if (!shape) return false;
      // ACCESSOR SLOTS, refused for the SYMMETRY this file argues for
      // three times above: canConvertToDyn refuses an accessor-carrying
      // shape IN (its `%get:x`/`%set:x` closure slots have no dyn
      // representation — not because the dyn object cannot hold an
      // ENUMERABLE accessor, which it now can via scr_dyn_acc_slot, but
      // because the converter builds no closure to put behind one), so
      // admitting one OUT would validate a target no value can ever
      // legitimately satisfy. The func-leaf rule above admits `%get:a` by accident,
      // exactly as canConvertToDyn's did: the slot's type is `func`. The
      // observable difference is where the failure lands — today every
      // such cast reaches the walker and throws
      // `expected function at $.%get:a, got undefined`, spelling a
      // RESERVED internal marker into a user's TypeError path.
      if (shapeHasAccessorSlots(shape)) return false;
      return (
        shape.fields.every((f) => nestedOk(f.type)) &&
        (shape.indexValue === undefined || nestedOk(shape.indexValue))
      );
    }
    if (x.kind === "union") {
      const def = getUnion(x.unionId);
      // A func ARM is admitted like any other. It is the OPTIONAL METHOD
      // spelling — `toNumber?: () => number` interns as
      // union{func()=>f64, undefined} — and it stays unambiguous because
      // the func matcher compares the boxed signature: two arms that
      // matched the same function value would have to have the same
      // typeKey, and a union cannot hold the same type twice.
      return (
        !!def &&
        def.arms.some((a) => !dynNeverArm(a)) &&
        def.arms.every((a) => a.kind === "undefinedT" || isBlobArm(a) || dynNeverArm(a) || nestedOk(a))
      );
    }
    return false;
  };
  if (t.kind === "array" || t.kind === "record" || t.kind === "union") {
    for (const s of seen) stack.set(s, -1);
    if (nestedOk(t)) return true;
  }
  return false;
}

/** A closure type that can BOX into the checked-dynamic tree's function kind (dynFrom):
 * every param dyn or dynCheckable (the thunk validates dyn arguments into
 * them), return void, dyn, or dyn-convertible (the thunk converts it
 * back). */
export function canBoxFuncIntoDyn(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  /** The caller's recursion guard (canConvertToDyn's `visiting`): a function
   * whose result is a record that holds that function again (a `this`-returning
   * method of a mapped class) must not restart the walk at every hop. */
  visiting?: Set<string>,
): boolean {
  return (
    t.kind === "func" &&
    // A jsval (island) param converts through scr_jsval_from_dyn in the
    // thunk (wrapped cells unwrap by reference, dyn data deep-copies) —
    // the checker-'any' callback params of the routed-dispatch lane
    // (`bag.list.map((x) => ...)` with x typed any).
    t.params.every((p) => p.kind === "dyn" || p.kind === "jsval" || canDynCheckTo(p, getRecord, getUnion)) &&
    // A jsval return converts through the by-reference wrap
    // (dynFromJsval — the thunk's result conversion), so engine-returning
    // callbacks box too: the routed-dispatch lane's flatMap shape.
    (t.ret.kind === "void" || t.ret.kind === "dyn" || t.ret.kind === "jsval" || canConvertToDyn(t.ret, getRecord, getUnion, visiting))
  );
}

/** WHY canBoxFuncIntoDyn declined - the message body BOTH backends' stranded
 * box uses, so the two lanes cannot drift and so the reason is DERIVED from
 * the predicate rather than restated beside it.
 *
 * It exists because the text it replaces was wrong on most of its
 * population. Both stranded boxes said "its parameters have no
 * checked-dynamic form" for every decline, and of zapo's five rows only
 * THREE decline on a parameter: `getCollectionState`
 * (`func(string)=>promise<record:r145>`) and `getCollectionStates` decline on
 * the RETURN, whose record carries a `ReadonlyMap` that has no dyn
 * representation at all. A reader who took the message at face value would
 * have gone looking at `collection: AppStateCollectionName`, which is a
 * string and converts fine.
 *
 * Since the func arm of canDynCheckTo stopped being narrower than the
 * emitters behind it, TWO of those five box and only ONE still declines on a
 * parameter — `setCollectionStates`, whose `array<record>` carries the same
 * `ReadonlyMap`. So all three surviving rows have ONE leaf between them, and
 * it is the Map, in both directions: the two RETURN rows need a map→dyn
 * conversion and the parameter row needs the reverse. Neither exists,
 * because no `SCR_DYN_MAP` exists (scr_runtime.h lists fifteen dyn kinds and
 * a Map is none of them).
 *
 * The idiom is componentTypeDiag's (diagnostics/diagnostic.ts): the container
 * is not the blocker, the named COMPONENT and the slot it cannot fill are.
 * Never returns "": callers reach it only when the predicate already said no,
 * and if a future predicate change made the two disagree the fallback says
 * that rather than emitting a confident lie. */
export function strandedFuncReason(
  t: IrType & { kind: "func" },
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  fmt: (x: IrType) => string = typeKey,
): string {
  for (let i = 0; i < t.params.length; i++) {
    const p = t.params[i]!;
    if (p.kind === "dyn" || p.kind === "jsval" || canDynCheckTo(p, getRecord, getUnion)) continue;
    return `its parameter ${i + 1} '${fmt(p)}' cannot be validated out of a dynamic value`;
  }
  const r = t.ret;
  if (!(r.kind === "void" || r.kind === "dyn" || r.kind === "jsval" || canConvertToDyn(r, getRecord, getUnion))) {
    return `its return '${fmt(r)}' has no dynamic conversion`;
  }
  return "its signature has no checked-dynamic form";
}

/** A closure type a dyn function value can ADAPT to (dynCheck): every
 * param dyn or dyn-convertible (the adapter converts typed arguments into
 * dyn), return void, dyn, or dynCheckable (the adapter validates the dyn
 * result). */
/** A REST-slot function TARGET whose pack IS the whole argument list, and
 * whose pack is the checked-dynamic array: the one rest shape the
 * dyn-function adapter can serve, because the array's items are already
 * the positional vector the boxed thunk wants (scr_dyn_thunk_apply). A
 * rest behind FIXED parameters would have to prepend them into a fresh
 * array, and a typed `...xs: T[]` pack is not a dyn array at all; neither
 * is one. Lives here, not in a backend, because both backends must answer
 * it identically -- a shape one lane adapts and the other refuses is the
 * two-lanes-one-question defect this layer exists to avoid. */
export function dynRestApplyable(t: IrType & { kind: "func" }): boolean {
  return t.restIn === true && t.params.length === 1 && t.params[0]!.kind === "dyn";
}

/** A stream completion callback typed `Function` (JSDoc `@param {Function}
 * cb`): the one func shape a stream done closure can take besides the typed
 * (error?: Error | null) => void -- its ABI is the packed-arguments dyn
 * array and it answers a dyn. */
export function isDynPackFunc(t: IrType & { kind: "func" }): boolean {
  return dynRestApplyable(t) && t.ret.kind === "dyn";
}

export function canAdaptDynFuncTo(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return (
    t.kind === "func" &&
    // A variadic (rest-marked) target would need the trailing rest-array
    // param synthesized by the adapter — no adapter models that; variadic
    // values live boxed and are called through their own thunks.
    t.rest !== true &&
    t.params.every((p) => p.kind === "dyn" || canConvertToDyn(p, getRecord, getUnion)) &&
    (t.ret.kind === "void" || t.ret.kind === "dyn" || canDynCheckTo(t.ret, getRecord, getUnion))
  );
}

/** The MARSHAL-direction boundary (jsMarshal): everything that can cross
 * out and back (canCrossIslandBoundary) plus qualifying closures — those
 * enter as host functions but never EXIT (jsExit keeps the narrower
 * predicate). */
export function canMarshalIntoIsland(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return isJsonSafeType(t, getRecord, getUnion) || canMarshalFuncIntoIsland(t);
}

/** The EXIT-direction boundary (jsExit): everything round-trippable
 * (canCrossIslandBoundary) plus BARE undefined/null-armed unions whose
 * data arms are all JSON-safe — the engine's undefined takes the
 * undefined arm before the JSON detour (JSON cannot spell undefined, and
 * bare undefined-armed unions are JSON-unsafe for exactly that reason),
 * null and data ride the round trip into the union's dynCheck. The
 * package-API shape `result.headers` : `Record<string, string> |
 * undefined` is the motivating case. */
/** The static-promise→engine bridge's payload domain: the fulfillment
 * types a scriptc promise may deliver INTO the island as a real engine
 * thenable (scr_jsval_from_promise — the async-callback return bridge,
 * reused by promise VALUES crossing at jsvalIn edges and the island
 * Promise.all arm). Null = outside the domain (the boundary fence). */
export function islandPromisePayloadTag(
  inner: IrType,
): "void" | "f64" | "bool" | "string" | "jsval" | "jsvalArr" | null {
  switch (inner.kind) {
    case "void": return "void";
    case "f64": return "f64";
    case "bool": return "bool";
    case "string": return "string";
    case "jsval": return "jsval";
    case "array": return inner.elem.kind === "jsval" ? "jsvalArr" : null;
    default: return null;
  }
}

export function canExitIslandToType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (canCrossIslandBoundary(t, getRecord, getUnion)) return true;
  // Uint8Array exits with a validated kind check + copy (engine Buffers
  // pass — they ARE Uint8Arrays); other element widths stay out.
  if (t.kind === "bytes" && t.elem === "u8") return true;
  // `any[]`-declared slots (the jsval-element-array spelling): the engine
  // array exits Array.isArray-gated, elements BY REFERENCE (identity
  // crosses; the withPlugins `loadPlugins(plugins)` boundary).
  if (t.kind === "array" && t.elem.kind === "jsval") return true;
  if (t.kind === "union") {
    const def = getUnion(t.unionId);
    if (!def || !def.arms.some((a) => a.kind === "undefinedT")) return false;
    if (def.arms.every((a) => isUnitType(a) || isJsonSafeType(a, getRecord, getUnion))) return true;
    // `any[] | undefined` (the defaulted-parameter spelling): exactly one
    // jsval-element-array data arm beside units — the engine's undefined
    // takes the undefined arm, everything else the array exit.
    const dataArms = def.arms.filter((a) => !isUnitType(a));
    return dataArms.length === 1 && dataArms[0]!.kind === "array" && dataArms[0]!.elem.kind === "jsval";
  }
  return false;
}

/** True when the module contains a `childStream`-typed slot anywhere —
 * the gate for stamping the child-stdio handle-dispatch ops into the dyn
 * core (SCR_DYNH_CHILD_STREAM). Unlike the regex switch this is not a
 * LINK gate: scr_child.c is always linked (cc.ts's RUNTIME_SOURCES), so
 * the only thing riding this predicate is the install call itself. The
 * gate is still exact for the reason that matters — a program that can
 * BOX a child stream necessarily has one in its types, so the call and
 * the boxing site appear together or not at all. Same generic JSON walk
 * as moduleUsesRegex: `kind` discriminants live only on IR objects, so
 * user string VALUES can never false-positive. */
/** True when a process.stdout / process.stderr value is converted into the
 * checked-dynamic tree anywhere in the module. A boxed stream's write(data, cb)
 * answers its callback on the next tick, so the program must run the loop
 * that drains the tick queue (emitter.ts's loop gate reads this). */
/** The stream-surface member names a dynamic process-stream value answers
 * through its handle ladder (scr_proc_dyn.c) and that have no lowering: a
 * read or call of one of these on a dynamic value that may be a stream
 * must refuse at compile time, never throw at run time. */
export const PROC_STREAM_LADDER_NAMES: ReadonlySet<string> = new Set([
  "on", "once", "off", "addListener", "removeListener", "removeAllListeners", "prependListener",
  "prependOnceListener", "emit", "listeners", "rawListeners", "listenerCount", "eventNames",
  "setMaxListeners", "getMaxListeners", "end", "cork", "uncork", "destroy", "pipe", "unpipe",
  "setDefaultEncoding", "_write", "_writev", "_destroy", "writableLength", "writableNeedDrain",
  "writableHighWaterMark", "writableAborted", "errored", "constructor", "getColorDepth", "hasColors",
  "getWindowSize", "clearLine", "clearScreenDown", "cursorTo", "moveCursor", "isRaw", "setRawMode",
  "_type", "_isStdio", "_handle", "_writableState",
]);

/** The first dynamic member access in a module that boxes a process stream
 * and that the stream's handle ladder would answer by throwing: a literal
 * ladder name (`x.on(...)`, `x.destroyed`), or a COMPUTED key on a dynamic
 * receiver (the name is only known at run time). Null when the module boxes
 * no stream or has no such access. The fence is the compile-time answer the
 * ladder cannot give. */
export function procStreamDynMemberFence(mod: IrModule): { loc: SrcLoc; name: string | null } | null {
  if (!moduleBoxesProcStream(mod)) return null;
  let found: { loc: SrcLoc; name: string | null } | null = null;
  const visit = (v: unknown): void => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const o = v as {
      kind?: unknown; loc?: SrcLoc; key?: { kind?: unknown; value?: unknown }; method?: unknown;
      methodKey?: unknown;
    };
    // A dynInvoke with a RUNTIME key (`s[k](...)`) names its method only at run time.
    if (o.kind === "dynInvoke" && o.methodKey != null && o.loc !== undefined) {
      found = { loc: o.loc, name: null };
      return;
    }
    if (o.kind === "dynKeyGet" || o.kind === "dynInvoke") {
      const name = o.kind === "dynKeyGet"
        ? (o.key?.kind === "strLit" ? (typeof o.key.value === "string" ? o.key.value : null) : undefined)
        : (typeof o.method === "string" ? o.method : undefined);
      if (name === undefined) {
        // a computed key the ladder would answer by name at run time
        if (o.loc !== undefined) { found = { loc: o.loc, name: null }; return; }
      } else if (name !== null && PROC_STREAM_LADDER_NAMES.has(name) && o.loc !== undefined) {
        found = { loc: o.loc, name };
        return;
      }
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** The first write a library build cannot deliver: a write with more than one
 * argument (the callback form, or an encoding) or a `write` read as a value,
 * on a dynamic value in a module that boxes a process stream. A library
 * artifact links no event loop, so a write callback has nowhere to fire; the
 * single-argument write is synchronous and exact. Null when the module boxes
 * no stream or has no such access. */
export function procStreamLibWriteFence(mod: IrModule): { loc: SrcLoc } | null {
  if (!moduleBoxesProcStream(mod)) return null;
  let found: { loc: SrcLoc } | null = null;
  const visit = (v: unknown): void => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const o = v as {
      kind?: unknown; loc?: SrcLoc; key?: { kind?: unknown; value?: unknown };
      method?: unknown; args?: unknown[];
    };
    if (o.loc !== undefined) {
      if (o.kind === "dynInvoke" && o.method === "write" && Array.isArray(o.args) && o.args.length >= 2) {
        found = { loc: o.loc };
        return;
      }
      if (o.kind === "dynKeyGet" && o.key?.kind === "strLit" && o.key.value === "write") {
        found = { loc: o.loc };
        return;
      }
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

export function moduleBoxesProcStream(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const o = v as { kind?: unknown; value?: { type?: { kind?: unknown } } };
    if (o.kind === "dynFrom" && o.value?.type?.kind === "procStream") {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** A URL can reach the dynamic tree (the program has both): scr_url_dyn.c's handles must be installed and linked. */
export function moduleBoxesUrl(mod: IrModule): boolean {
  if (!moduleUsesUrl(mod) && !moduleUsesSearchParams(mod)) return false;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "dyn") {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

export function moduleUsesChildStream(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "childStream") {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module contains an `abortSignal`-typed slot anywhere —
 * the LINK gate for scr_abort.c (cc.ts). The unit used to be
 * unconditional, which was affordable only while it was forty lines of
 * pure refcount: the link line has no --gc-sections, so every line added
 * to it is paid by every binary in the project (a measured 512 bytes per
 * ten lines on a stream-free hello-world). Nothing outside scr_abort.c
 * names its symbols, so the emitted program TU is its only caller, and
 * the TU names them exactly when an abortSignal-typed slot exists —
 * which is what makes a TYPE walk the precise gate here. Same generic
 * JSON walk as moduleUsesChildStream: `kind` discriminants live only on
 * IR objects, so user string VALUES can never false-positive. */
/** The timers/promises value/options entries (tp.setTimeoutV and friends).
 * scr_abort.c carries them and its warning path rides scr_async_dyn.c, so
 * this gate also turns on the dyn-async unit. Same JSON walk as above. */
export function moduleUsesTimersPromisesValue(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "libCall") {
      const fn = (v as { fn?: unknown }).fn;
      if (typeof fn === "string" && (fn.startsWith("tp.setTimeoutV") || fn.startsWith("tp.interval"))) {
        found = true;
        return;
      }
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

export function moduleUsesAbortSignal(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const k = (v as { kind?: unknown }).kind;
    if (k === "abortSignal" || k === "abortController") {
      found = true;
      return;
    }
    // The timers/promises value/options entry lives in scr_abort.c too, so
    // it gates the unit even when no signal is passed (tp.setTimeoutV).
    if (k === "libCall") {
      const fn = (v as { fn?: unknown }).fn;
      if (fn === "tp.setTimeoutV" || fn === "tp.setTimeoutVS" || fn === "tp.setTimeoutVoid" || fn === "tp.setTimeoutVoidS") {
        found = true;
        return;
      }
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module contains an `event`-typed slot or an evt.* /
 * abort.onEv libCall anywhere -- the LINK gate for scr_event.c and the
 * -DSCR_ABORT_EV variant of scr_abort.c (cc.ts). Same generic JSON walk as
 * moduleUsesAbortSignal: `kind` discriminants live only on IR objects, so
 * user string VALUES can never false-positive. */
export function moduleUsesEvent(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const k = (v as { kind?: unknown }).kind;
    if (k === "event") {
      found = true;
      return;
    }
    if (k === "libCall") {
      const fn = (v as { fn?: unknown }).fn;
      if (typeof fn === "string" && (fn.startsWith("evt.") || fn === "abort.onEv")) {
        found = true;
        return;
      }
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module has a static-fetch value anywhere — a `response`
 * or `headers` typed slot, or one of the fetch.* / resp.* / headers.*
 * libCalls. Both halves are needed and neither implies the other: a
 * program can hold a `Response` in an options record it never fetches
 * into (the TYPE walk), and `fetch(u).then(...)` never names a Response
 * type at all if the callback's parameter is inferred away (the libCall
 * walk). Same generic JSON walk as moduleUsesAbortSignal, and the same
 * reason it cannot false-positive on user strings: `kind`/`fn`
 * discriminants live only on IR objects. */
export function moduleUsesFetchStatic(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const rec = v as { kind?: unknown; fn?: unknown };
    if (
      rec.kind === "response" ||
      rec.kind === "headers" ||
      rec.kind === "requestInit" ||
      rec.kind === "request" ||
      rec.kind === "webStream" ||
      rec.kind === "webReader"
    ) {
      found = true;
      return;
    }
    if (
      rec.kind === "libCall" &&
      typeof rec.fn === "string" &&
      (rec.fn.startsWith("fetch.") || rec.fn.startsWith("resp.") || rec.fn.startsWith("headers.") ||
        rec.fn.startsWith("webstream.") || rec.fn.startsWith("webreader."))
    ) {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** The link switch for scr_fetch_body.c and its install call: a stream or
 * reader type, or `response.body` itself, anywhere on the IR. */
export function moduleUsesFetchBody(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const rec = v as { kind?: unknown; fn?: unknown };
    if (
      rec.kind === "webStream" ||
      rec.kind === "webReader" ||
      (rec.kind === "libCall" && typeof rec.fn === "string" &&
        (rec.fn === "resp.body" || rec.fn.startsWith("webstream.") || rec.fn.startsWith("webreader.")))
    ) {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module holds a SQLite handle or calls one of the
 * `sqlite.*` libCalls — the link switch for scr_sqlite.c AND for the
 * vendored amalgamation's object (cc.ts).
 *
 * This gate carries more weight than any other in the file. sqlite3.c is
 * 269,649 lines; its object is larger than every other runtime unit put
 * together, so a program that never touches SQLite must not link one byte
 * of it — proved by md5 against the same program built before the unit
 * existed, not asserted.
 *
 * BOTH halves are needed, for moduleUsesFetchStatic's reason: a fenced
 * statement can leave a `sqliteDb` TYPE behind with no libCall beside it
 * (the emitted release still names scr_sqlite_db_release), and a
 * `db.exec(sql)` whose result nothing binds is a libCall with no typed
 * slot. Same generic JSON walk, and the same reason it cannot
 * false-positive on user strings: `kind`/`fn` discriminants live only on
 * IR objects. */
export function moduleUsesSqlite(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const rec = v as { kind?: unknown; fn?: unknown };
    if (rec.kind === "sqliteDb" || rec.kind === "sqliteStmt") {
      found = true;
      return;
    }
    if (rec.kind === "libCall" && typeof rec.fn === "string" && rec.fn.startsWith("sqlite.")) {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module mints better-sqlite3's VALUE surface — the link
 * switch for scr_sqlite_value.c.
 *
 * Narrower than moduleUsesSqlite on purpose: a program that keeps the
 * namespace's TYPE from the import to the construction never reaches a
 * checked-dynamic Database at all, and must keep its exact bytes. The two
 * libCalls below are the only producers of one, so asking for them is
 * asking exactly the right question. */
export function moduleUsesSqliteValue(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const rec = v as { kind?: unknown; fn?: unknown };
    if (rec.kind === "libCall" && (rec.fn === "sqlite.ctorValue" || rec.fn === "sqlite.errorClassValue")) {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module loads node:sqlite — the link switch for
 * scr_node_sqlite.c. Every use of the module goes through this libCall. */
export function moduleUsesNodeSqlite(mod: IrModule): boolean {
  let found = false;
  const work: unknown[] = [mod];
  while (!found && work.length > 0) {
    const v = work.pop();
    if (v === null || typeof v !== "object") continue;
    const rec = v as { kind?: unknown; fn?: unknown };
    if (rec.kind === "libCall" && typeof rec.fn === "string" && rec.fn.startsWith("nodeSqlite.")) found = true;
    else for (const x of Object.values(v as Record<string, unknown>)) work.push(x);
  }
  return found;
}

/** True when the module WRITES a dispatcher onto a RequestInit — the link
 * switch for scr_fetch_dispatch.c.
 *
 * Apart from `moduleUsesFetchStatic`, exactly as `moduleUsesWsDispatch` is
 * apart from `wsGlobal`: the delegation drags the whole checked-dynamic
 * object surface (a dyn object per request, ten dyn closures per hop), and
 * a fetch program with no proxy must not pay for any of it. */
export function moduleUsesFetchDispatch(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const rec = v as { kind?: unknown; fn?: unknown };
    if (rec.kind === "libCall" && (rec.fn === "fetch.initDispatch" || rec.fn === "fetch.initDynDispatch")) {
      found = true;
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) visit(x);
  };
  visit(mod);
  return found;
}

/** True when the module contains any regex construct — a regexLit /
 * regexIntrinsic node or a regex-typed slot anywhere. This is the link
 * switch that pulls scr_regex.c + the vendored libregexp into the binary
 * (cc.ts); regex-free programs keep the historical command line. A generic
 * JSON walk: `kind` discriminants live only on IR objects, so user string
 * VALUES can never false-positive. */
/** RegExp.prototype.exec on a dynamic receiver is reachable only through the
 * dyn dispatch unit (scr_dyn_invoke.c), so its body -- the array and object
 * machinery an exec result is built from -- installs only into a program that
 * links BOTH the regex unit and the dispatch unit (scr_regex_dyn_exec_install).
 * A static regex program never pays for it: unconditionally, it measured
 * +12.6 KB of .text in every regex program. A LINK/INSTALL GATE, not a fence:
 * a wrong `false` is a loud internal-error throw at the first exec. */
export function moduleUsesRegexExecDyn(mod: IrModule): boolean {
  return moduleUsesRegex(mod) && moduleUsesDynInvoke(mod);
}

export function moduleUsesRegex(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const kind = (v as { kind?: unknown }).kind;
    if (kind === "regex" || kind === "regexLit" || kind === "regexIntrinsic") {
      found = true;
      return;
    }
    // The lre-backed case conversions live in scr_regex.c (libunicode's
    // case tables): they ride the same link switch as regex nodes.
    if (kind === "strIntrinsic") {
      const method = (v as { method?: unknown }).method;
      if (method === "toLowerCase" || method === "toUpperCase" || method === "normalize" || method === "localeCompare" || method === "localeCompareMode" || method === "toLocaleLowerCase" || method === "toLocaleUpperCase") {
        found = true;
        return;
      }
    }
    // RegExp.escape lives in scr_regex.c too (needing no engine — it
    // keeps the always-linked string TU out of hello-world's size class).
    // A dyn String method that scr_dyn_str_ext_hook (scr_regex.c) runs: the hook exists only where this unit links.
    if (kind === "dynInvoke") {
      const m = (v as { method?: unknown }).method;
      if (m === "split" || m === "match" || m === "matchAll" || m === "replace" || m === "replaceAll" || m === "search" || m === "normalize" || m === "codePointAt" ||
          m === "isWellFormed" || m === "toWellFormed" || m === "toLocaleLowerCase" || m === "toLocaleUpperCase" || m === "localeCompare") {
        found = true;
        return;
      }
    }
    // String.prototype as a VALUE: its borrowed toUpperCase/toLowerCase reach the lre case tables through scr_dyn_str_case_hook.
    if (kind === "libCall" && ((v as { fn?: unknown }).fn === "regexp.escape" || (v as { fn?: unknown }).fn === "dyn.primPrototype")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains an intrinsic whose implementation lives
 * in scr_copying.c. This is the link switch that keeps the optional
 * Array-copying and typed-array bridge TU out of unrelated binaries. */
export function moduleUsesCopying(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; method?: unknown; fn?: unknown };
    if (
      node.kind === "libCall" &&
      (node.fn === "bytes.jsString" || node.fn === "string.replaceStr" || node.fn === "dyn.objectToString")
    ) {
      found = true;
      return;
    }
    if (
      node.kind === "arrIntrinsic" &&
      (node.method === "toReversed" ||
        node.method === "toSpliced" ||
        node.method === "with")
    ) {
      found = true;
      return;
    }
    if (
      node.kind === "bytesIntrinsic" &&
      (node.method === "toReversed" ||
        node.method === "with" ||
        node.method === "join" ||
        node.method === "toArray")
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the embedded npm graph references fetch — the link switch
 * that pulls scr_fetch.c + its socket/tls/zlib dependencies into the binary (cc.ts) and
 * has the emitted main call scr_fetch_install. A word-boundary scan over
 * the embedded SOURCES, erring toward linking: a false positive costs one
 * dylib reference; a false negative would leave embedded code without the
 * global at runtime. Static builds and fetch-free graphs keep their exact
 * historical link lines. */
export function moduleUsesFetch(mod: IrModule): boolean {
  const embedded = mod.embedded;
  if (embedded && embedded.modules.some((m) => /\bfetch\b/.test(m.source))) return true;
  // USER-code fetch (the island-backed ambient): its lowering reads the
  // engine's fetch global — the same jsOp walk shape as moduleUsesZlib.
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; op?: unknown; name?: unknown };
    if (node.kind === "jsOp" && node.op === "globalGet" && node.name === "fetch") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The libCall fns served by the OPTIONAL events unit (scr_events.c):
 * process signal/exit listeners and the piped-stdin surface. */
const PROCESS_EVENT_LIB_FNS: ReadonlySet<string> = new Set([
  "process.onSignal",
  "process.offSignal",
  "process.onExit",
  "process.offExit",
  "stdin.onData",
  "stdin.onEnd",
  "stdin.onError",
  "stdin.nextChunk",
  // node:readline rides the stdin unit (scr_readline.c links beside
  // scr_events.c under the same gate).
  "rl.create",
  "rl.question",
  "rl.close",
  "rl.onClose",
]);

/** True when the module uses the process-events surface — the link switch
 * that pulls scr_events.c into the binary and has the emitted main call
 * scr_events_install (cc.ts + emitter; the scr_regex/scr_fetch/scr_zlib
 * gating precedent). Event-free programs pay zero bytes and keep their
 * exact link line. Same generic-walk shape as moduleUsesRegex. */
export function moduleUsesProcessEvents(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && PROCESS_EVENT_LIB_FNS.has(node.fn)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module uses the node:events EventEmitter surface — the
 * link switch that pulls scr_events_emitter.c into the binary (cc.ts; the
 * scr_events.c gating precedent, but pure data structure: no install, no
 * loop hooks). Two signals: the `%EventEmitter` class def rides the
 * module (any emitter-typed value or `extends EventEmitter` subclass
 * references it, and the emitted RC/trace helpers call scr_emitter_*),
 * or an emitter.* libCall survived (the defaultMaxListeners statics carry
 * no emitter-typed value). Emitter-free programs pay zero bytes and keep
 * their exact link line. */
export function moduleUsesEmitter(mod: IrModule): boolean {
  if ((mod.classes ?? []).some((c) => c.name === RUNTIME_EMITTER_CLASS)) return true;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("emitter.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** Does the module let an EventEmitter instance reach a dynamic value (a class that is an
 * emitter, or grafted with the emitter API, boxed into a dyn slot), or emit with a runtime
 * argument list? Then a dynamic-list emit (`x.emit(...)` through the dyn view, `emit.apply`)
 * can reach ANY listener the module registers, so each typed listener also carries the dyn
 * function box the compiler built for it (scr_emitter_on_boxed). False keeps the registration
 * exactly as it was, byte for byte. */
export function moduleBoxesEmitters(mod: IrModule, skip?: (loc: SrcLoc) => boolean): boolean {
  const byName = new Map((mod.classes ?? []).map((c) => [c.name, c] as const));
  const emitterish = new Map<string, boolean>();
  const isEmitterish = (name: string): boolean => {
    const known = emitterish.get(name);
    if (known !== undefined) return known;
    emitterish.set(name, false);
    const c = byName.get(name);
    let r = false;
    if (c !== undefined) {
      r = c.name === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(c.name) ||
        c.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME) || (c.base !== undefined && isEmitterish(c.base));
    }
    emitterish.set(name, r);
    return r;
  };
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; loc?: SrcLoc; value?: { type?: { kind?: unknown; className?: unknown } } };
    if (skip !== undefined && node.loc !== undefined && skip(node.loc)) return; // code the caller leaves out (a twin copy)
    if (node.kind === "libCall" && node.fn === "emitter.emitDyn") {
      found = true;
      return;
    }
    if (node.kind === "dynFrom" && node.value?.type?.kind === "object" && typeof node.value.type.className === "string" &&
        isEmitterish(node.value.type.className) && canBoxClassIntoDyn(node.value.type.className)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod.functions);
  return found;
}

/** The first IR node that ENUMERATES or PRINTS a dynamic value (Object.keys/values/entries/assign, spread, for-in,
 * hasOwnProperty, structuredClone, JSON.stringify, console / util.inspect / format over a dyn argument, Object.create
 * over a dyn source, a `.constructor` read), as `fn@file:line`, or null. A class grafted with the emitter API owns the
 * emitter's state keys (_events, _eventsCount, _maxListeners, two symbols) at a position its constructor decides and
 * with listener tables as values: none of the surfaces above can answer for such an instance exactly, so a program that
 * both boxes one and contains any of them keeps the compile-time refusal (graftedDynFence). */
/** Is the expression a value built in the program that cannot be an emitter-rooted or grafted instance (an object literal, a
 * record, an array, a scalar), or a local every definition of which is one? `Object.create(proto)` over such a value
 * cannot be a [[Prototype]] link over an instance. Computed on demand over every function (a captured local is defined in
 * one function and written in another; a local id shared by two functions simply unions their definitions). A parameter,
 * a loop or catch binding, and a local with a definition of any other kind are NOT fresh. */
function makeFreshObjectTest(functions: readonly IrFunction[]): (e: unknown, fnIdx: number) => boolean {
  type N = { kind?: string; localId?: string; init?: unknown; captures?: string[]; value?: { kind?: string; type?: { kind?: string } } };
  type Scope = { defs: Map<string, unknown[]>; opaque: Set<string>; captured: Set<string>; memo: Map<string, boolean> };
  const mkScope = (): Scope => ({ defs: new Map(), opaque: new Set(), captured: new Set(), memo: new Map() });
  // One scope per function (a local id is unique inside its function; the same spelling in another function is another
  // local), plus a program-wide scope used for a local that a closure captures (it can be written from another function).
  const global = mkScope();
  const scopes = functions.map(() => mkScope());
  const addDef = (sc: Scope, id: string, d: unknown): void => {
    (sc.defs.get(id) ?? sc.defs.set(id, []).get(id)!).push(d);
  };
  const seen = new WeakSet<object>();
  functions.forEach((f, idx) => {
    const sc = scopes[idx]!;
    for (const p of f.params as unknown as { localId?: string; id?: string }[]) {
      const id = p.localId ?? p.id;
      if (typeof id === "string") {
        sc.opaque.add(id);
        global.opaque.add(id);
      }
    }
    const stack: unknown[] = [f.body];
    while (stack.length > 0) {
      const v = stack.pop();
      if (v === null || typeof v !== "object" || seen.has(v)) continue;
      seen.add(v);
      if (Array.isArray(v)) {
        for (const item of v) stack.push(item);
        continue;
      }
      const n = v as N;
      if (n.kind === "closure" && Array.isArray(n.captures)) for (const id of n.captures) sc.captured.add(id);
      if (typeof n.localId === "string") {
        if (n.kind === "varDecl") {
          addDef(sc, n.localId, n.init ?? undefined);
          addDef(global, n.localId, n.init ?? undefined);
        } else if (n.kind === "assign" || n.kind === "assignExpr") {
          addDef(sc, n.localId, (n as { value?: unknown }).value);
          addDef(global, n.localId, (n as { value?: unknown }).value);
        } else if (n.kind !== "varRef") {
          sc.opaque.add(n.localId); // a loop / catch binding, an increment: not a value built here
          global.opaque.add(n.localId);
        }
      }
      for (const key of Object.keys(v)) if (key !== "type" && key !== "loc") stack.push((v as Record<string, unknown>)[key]);
    }
  });
  const FRESH_TYPES = new Set(["record", "array", "string", "f64", "bool", "bigint", "map", "set"]);
  const localFresh = (sc: Scope, id: string, active: Set<string>): boolean => {
    const known = sc.memo.get(id);
    if (known !== undefined) return known;
    if (sc.opaque.has(id)) return false;
    if (active.has(id)) return true; // a cycle of copies adds no new source
    const ds = sc.defs.get(id);
    if (ds === undefined) return false;
    active.add(id);
    const r = ds.every((d) => d === undefined || exprFresh(sc, d, active));
    active.delete(id);
    sc.memo.set(id, r);
    return r;
  };
  const exprFresh = (sc: Scope, e: unknown, active: Set<string>): boolean => {
    const x = e as N | null | undefined;
    if (x === null || x === undefined) return false;
    if (x.kind === "dynObjLit") return true;
    // Error.prototype (protobufjs's `Object.create(Error.prototype, { ... })`) and a null-prototype object are built-ins, no instance.
    if (x.kind === "libCall" && ((x as { fn?: string }).fn === "dyn.errorProto" || (x as { fn?: string }).fn === "dyn.objCreateNullProto")) return true;
    // `X.prototype` is a prototype object, never an instance (the ES5 inheritance idiom `Object.create(Base.prototype)`).
    if (x.kind === "dynKeyGet" && (x as { key?: { kind?: string; value?: string } }).key?.kind === "strLit" &&
        (x as { key?: { value?: string } }).key?.value === "prototype") return true;
    if (x.kind === "dynFrom") {
      const inner = x.value;
      return inner?.kind === "unitLit" || (inner?.type?.kind !== undefined && FRESH_TYPES.has(inner.type.kind));
    }
    if (x.kind === "varRef" && typeof x.localId === "string") return localFresh(sc, x.localId, active);
    return false;
  };
  return (e, fnIdx) => {
    const sc = scopes[fnIdx]!;
    const x = e as N | null | undefined;
    // a local that a closure of this function captures can be written from another function: judge it program-wide
    const useGlobal = x?.kind === "varRef" && typeof x.localId === "string" && sc.captured.has(x.localId);
    return exprFresh(useGlobal ? global : sc, e, new Set());
  };
}

export function dynReflectionSite(functions: readonly IrFunction[], fenced: (op: string) => boolean = () => true): string | null {
  let fresh: ((e: unknown, fnIdx: number) => boolean) | null = null;
  let curIdx = 0;
  const REFLECT_FNS = new Set([
    "dyn.assign", "dyn.restOf", "dyn.assignAll", "dyn.hasOwn", "dyn.getOwnPropDesc", "dyn.forInKeys", "dyn.forInCertain", "dyn.forInPlain", "dyn.forInAccessor",
    "dyn.objKeys", "dyn.objValues", "dyn.objEntries", "dyn.structuredClone", "dyn.cloneOwn", "dyn.ownNamesCtor",
    "dyn.ownNamesFence", "dyn.objCreateProto", "dyn.objCreateDescs",
  ]);
  let found: string | null = null;
  let cur = "";
  const hit = (what: string, n: { loc?: SrcLoc }): void => {
    // `op` is the operation's kind (the lib fn, or the surface's name), what `fenced` judges per class tier.
    if (found === null && fenced(what.replace(/ .*/, ""))) found = `${what} (in ${cur}${n.loc ? ` at ${n.loc.file}@${n.loc.start}` : ""})`;
  };
  const hasDynArg = (args: unknown): boolean =>
    Array.isArray(args) && args.some((a) => (a as { type?: { kind?: string } })?.type?.kind === "dyn");
  type Parent = { kind?: string; key?: { kind?: string; value?: string }; value?: unknown; recv?: unknown; method?: string; fn?: string; args?: unknown } | null;
  const visit = (v: unknown, parent: Parent = null): void => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item, parent);
      return;
    }
    const n = v as { kind?: string; fn?: string; name?: string; args?: unknown; value?: { type?: { kind?: string } }; method?: string; key?: { kind?: string; value?: string }; fields?: unknown; spreads?: unknown; loc?: SrcLoc };
    if (n.kind === "libCall" && typeof n.fn === "string") {
      // Object.create over a value built in the program (an object literal and the like) is no prototype link over an instance.
      if ((n.fn === "dyn.objCreateProto" || n.fn === "dyn.objCreateDescs") && Array.isArray(n.args) && n.args.length > 0 &&
          (fresh ??= makeFreshObjectTest(functions))(n.args[0], curIdx)) {
        // exact: a plain-object prototype
      } else if (REFLECT_FNS.has(n.fn)) hit(n.fn, n);
      else if ((n.fn.startsWith("insp.") || n.fn.startsWith("util.") || /format|inspect/i.test(n.fn)) && hasDynArg(n.args)) hit(n.fn, n);
    } else if (n.kind === "jsonStringify" && n.value?.type?.kind === "dyn") hit("JSON.stringify", n);
    else if (n.kind === "intrinsic" && (n.name === "console.log" || n.name === "console.error") && hasDynArg(n.args)) hit(n.name, n);
    else if (n.kind === "dynInvoke" && (n.method === "hasOwnProperty" || n.method === "constructor")) hit(n.method === "constructor" ? "constructor-call" : n.method, n);
    else if (n.kind === "dynKeyGet" && n.key?.kind === "strLit" && n.key.value === "constructor") {
      // A read whose only use is `.name` or a (strict) comparison is answered exactly for a grafted instance (the class value
      // is EventEmitter's, or the subclass's own); any other use of the class value (new, .prototype, String) is not.
      // A static member of the class value that EventEmitter's function object (and Function/Object.prototype) does not have
      // (protobufjs's `this.constructor.alloc(n)`) reads undefined in Node, as the class value's static table answers.
      const unknownStatic = (k: string | undefined): boolean => k !== undefined && !EVENT_EMITTER_FUNCTION_NAMES.has(k);
      const used = parent !== null && (
        (parent.kind === "dynKeyGet" && parent.value === n && parent.key?.kind === "strLit" && (parent.key.value === "name" || unknownStatic(parent.key.value))) ||
        (parent.kind === "dynInvoke" && parent.recv === n && unknownStatic(parent.method)) ||
        // `new C(...)` over the class value: EventEmitter's class value constructs a bare emitter (scr_dyn_class.c)
        (parent.kind === "libCall" && parent.fn === "dyn.construct" && Array.isArray(parent.args) && parent.args[0] === n) ||
        parent.kind === "dynScalarEq");
      hit(used ? "constructor" : "constructor-value", n);
    }
    else if (n.kind === "dynObjLit" && Array.isArray(n.spreads) && n.spreads.length > 0) hit("object spread", n);
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key], n as Parent);
  };
  for (let fi = 0; fi < functions.length; fi++) {
    const f = functions[fi]!;
    curIdx = fi;
    cur = f.name;
    visit(f.body);
    if (found !== null) break;
  }
  return found;
}

/** The reflective operations (dynReflectionSite's op kinds) a grafted instance whose emitter keys are member rows
 * (GRAFTED_EMITTER_CELL_CLASSES, no run-time property table) still cannot answer exactly: a clone that would have to
 * duplicate the emitter (structuredClone, the Object.create(getPrototypeOf(o), getOwnPropertyDescriptors(o)) idiom),
 * a prototype link over the instance, and any use of the `constructor` class value but `.name` and a strict comparison
 * (a read answers EventEmitter's class value for the class that applied the graft, and the subclass's own otherwise;
 * `new`, `.prototype` and String() over EventEmitter's class value are not lowered yet). Every other surface (for-in, Object.keys/values/entries/assign, spread,
 * hasOwn, JSON.stringify, util.inspect, console) walks the member rows exactly. */
/** Every property name Node 24.15's `events.EventEmitter` function object answers (own statics, Function.prototype and
 * Object.prototype members): reading any other name off its class value is `undefined`. */
const EVENT_EMITTER_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "EventEmitter", "EventEmitterAsyncResource", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "__proto__",
  "addAbortListener", "apply", "arguments", "bind", "call", "caller", "captureRejectionSymbol", "captureRejections", "constructor",
  "defaultMaxListeners", "errorMonitor", "getEventListeners", "getMaxListeners", "hasOwnProperty", "init", "isPrototypeOf",
  "kMaxEventTargetListeners", "kMaxEventTargetListenersWarned", "length", "listenerCount", "name", "on", "once", "propertyIsEnumerable",
  "prototype", "setMaxListeners", "toLocaleString", "toString", "usingDomains", "valueOf",
]);
export const GRAFTED_ROWS_FENCED_OPS: ReadonlySet<string> = new Set([
  "dyn.structuredClone", "dyn.cloneOwn", "dyn.objCreateProto", "dyn.objCreateDescs", "constructor-call", "constructor-value",
]);
/** The same for such a class that ALSO carries a run-time property table (its values, entries, JSON and inspect keep the
 * table walk's fence): only the key-listing surfaces below are exact there. */
export const GRAFTED_PROPS_EXACT_OPS: ReadonlySet<string> = new Set([
  "dyn.forInKeys", "dyn.forInCertain", "dyn.forInPlain", "dyn.forInAccessor", "dyn.objKeys", "dyn.hasOwn", "hasOwnProperty",
]);

/** The writes and deletes of an emitter's state cells that a program which lets an EventEmitter instance reach a
 * dynamic value may not contain, because the runtime cannot make them behave as events.js does: a literal
 * `_events` write, a literal `_eventsCount` / `_maxListeners` write whose value is not a number (undefined for the
 * latter), and a delete of any of the three. The receiver is skipped when every definition of it is a value built in
 * the program that is not an emitter-rooted instance (a plain object, a record, an array, a copy of one: it cannot be
 * an emitter). A COMPUTED key is not judged here: the runtime stores the numbers its registry can hold and names
 * what it cannot (a key that equals one of the three at run time cannot be known now, and refusing every computed
 * write of a program that boxes an emitter refused thousands of ordinary sites in the driver builds). Returns the
 * sites (loc + what). The caller gates on moduleBoxesEmitters. */
export function emitterStateWriteSites(functions: readonly IrFunction[], classes: readonly IrClassDef[]): { loc: SrcLoc; what: string }[] {
  const CELLS = new Set(["_events", "_eventsCount", "_maxListeners"]);
  const out: { loc: SrcLoc; what: string }[] = [];
  const byName = new Map(classes.map((c) => [c.name, c] as const));
  const emitterish = new Map<string, boolean>();
  const isEmitterish = (name: string): boolean => {
    const known = emitterish.get(name);
    if (known !== undefined) return known;
    emitterish.set(name, false);
    const c = byName.get(name);
    const r = c !== undefined && (c.name === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(c.name) ||
      c.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME) || (c.base !== undefined && isEmitterish(c.base)));
    emitterish.set(name, r);
    return r;
  };
  const isNumberValue = (v: unknown, orUndefined: boolean): boolean => {
    const n = v as { kind?: string; value?: { kind?: string; type?: { kind?: string } }; type?: { kind?: string } } | undefined;
    if (n === undefined) return false;
    if (n.kind === "dynFrom") return n.value?.type?.kind === "f64" || (orUndefined && (n.value as { unit?: string } | undefined)?.unit === "undefined");
    return n.type?.kind === "f64";
  };
  type Node = { kind?: string; fn?: string; args?: unknown[]; loc?: SrcLoc; localId?: string; init?: unknown; value?: { type?: { kind?: string; className?: string } } };
  // Every definition of every local of the program (a captured variable is defined in one function and written in
  // another; a local id shared by two functions simply unions their definitions): a receiver is FRESH (cannot be an
  // emitter or its view) when each of its definitions is a value built in the program that is not an emitter-rooted
  // instance (a record, an array, a plain object, a copy of another fresh local). A parameter, or a local with a
  // definition of any other kind, is not.
  const defs = new Map<string, unknown[]>();
  const perFn: Node[][] = [];
  const visited = new WeakSet<object>();
  for (const f of functions) {
    const sites: Node[] = [];
    perFn.push(sites);
    const skip = f.name.includes(".%"); // the compiler's own synthesized members (%dynSet, %dynDel, ...) write the property table by key
    const stack: unknown[] = [f.body];
    while (stack.length > 0) {
      const v = stack.pop();
      if (v === null || typeof v !== "object") continue;
      if (visited.has(v)) continue; // IR nodes are shared (a DAG): each is read once
      visited.add(v);
      if (Array.isArray(v)) {
        for (const item of v) stack.push(item);
        continue;
      }
      const n = v as Node;
      if (n.kind === "varDecl" && typeof n.localId === "string") (defs.get(n.localId) ?? defs.set(n.localId, []).get(n.localId)!).push(n.init ?? null);
      else if (n.kind === "assign" && typeof n.localId === "string") (defs.get(n.localId) ?? defs.set(n.localId, []).get(n.localId)!).push((n as { value?: unknown }).value ?? null);
      else if (!skip && n.kind === "libCall" && (n.fn === "dyn.keySet" || n.fn === "dyn.keyDelete") && Array.isArray(n.args) && n.loc !== undefined) sites.push(n);
      for (const key of Object.keys(v)) if (key !== "type" && key !== "loc") stack.push((v as Record<string, unknown>)[key]);
    }
  }
  {
    const freshMemo = new Map<string, boolean>();
    const freshExpr = (e: unknown, seen: Set<string>): boolean => {
      const x = e as Node | null;
      if (x === null || x === undefined) return false;
      if (x.kind === "dynObjLit") return true;
      if (x.kind === "dynFrom") {
        const vt = x.value?.type;
        return vt !== undefined && !(vt.kind === "object" && typeof vt.className === "string" && isEmitterish(vt.className)) && vt.kind !== "dyn";
      }
      if (x.kind === "varRef" && typeof x.localId === "string") return freshLocal(x.localId, seen);
      return false;
    };
    const freshLocal = (id: string, seen: Set<string>): boolean => {
      const known = freshMemo.get(id);
      if (known !== undefined) return known;
      if (seen.has(id)) return true; // a cycle of copies adds no new source
      const ds = defs.get(id);
      if (ds === undefined || ds.length === 0) return false;
      seen.add(id);
      const r = ds.every((d) => freshExpr(d, seen));
      seen.delete(id);
      freshMemo.set(id, r);
      return r;
    };
    for (const n of perFn.flat()) {
      const args = n.args!;
      if (freshExpr(args[0], new Set())) continue;
      const key = args[1] as { kind?: string; value?: string } | undefined;
      const lit = key?.kind === "strLit" ? key.value : undefined;
      const loc = n.loc!;
      // A computed key is judged at run time (the runtime stores what an emitter's registry can hold and names what
      // it cannot): refusing it here would also refuse every keyed write of a program that merely boxes an emitter.
      if (lit === undefined || !CELLS.has(lit)) continue;
      if (n.fn === "dyn.keyDelete") out.push({ loc, what: `delete of ${lit}` });
      else if (lit === "_events") out.push({ loc, what: "write of _events" });
      else if ((lit === "_eventsCount" || lit === "_maxListeners") && !isNumberValue(args[2], lit === "_maxListeners")) out.push({ loc, what: `write of ${lit} with a value that is not a number` });
    }
  }
  return out;
}

/** The dynFrom sites that box an instance of a class grafted with the emitter API (loc of each). */
export function graftedBoxSites(functions: readonly IrFunction[]): { loc: SrcLoc; className: string }[] {
  const out: { loc: SrcLoc; className: string }[] = [];
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const n = v as { kind?: string; value?: { type?: { kind?: string; className?: string } }; loc?: SrcLoc };
    if (n.kind === "dynFrom" && n.value?.type?.kind === "object" && typeof n.value.type.className === "string" &&
        GRAFTED_EMITTER_CLASSES.has(n.value.type.className) && n.loc !== undefined) out.push({ loc: n.loc, className: n.value.type.className });
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  for (const f of functions) visit(f.body);
  return out;
}

/** The four lib fns scr_zlib_stream.c implements. Named once because
 * THREE gates read it and they must agree: moduleUsesStream (link
 * scr_stream.c), moduleUsesZlib (link scr_zlib.c + libz), and
 * moduleUsesZlibStream (link the bridge unit itself). The
 * moduleEmbedsNetIsland lesson — three readers of one predicate that
 * disagreed produced a binary that linked a bridge it never registered. */
function isZlibStreamFn(fn: string): boolean {
  return (
    fn === "zlib.createInflate" || fn === "zlib.createInflateRaw" ||
    fn === "zlib.createGunzip" || fn === "zlib.createUnzip" || fn === "zlib.createStream" || fn === "zlib.flush" ||
    fn === "zlib.flushCb" || fn === "zlib.params" || fn === "zlib.reset" || fn === "zlib.close" || fn === "zlib.bytesWritten"
  );
}

/** True when the program builds a streaming zlib decompressor — the link
 * switch for scr_zlib_stream.c, which bridges the two units it is gated
 * beside (scr_zlib.c through moduleUsesZlib, since every one of these fns
 * starts with "zlib."; scr_stream.c through moduleUsesStream, which reads
 * the same predicate). The scr_http_body.c shape: a bridge TU gated on
 * its own use so neither half it joins pays for it. */
/** The multi-byte codec names whose decoders are the gated scr_text_mb.c unit (the generated label table's set). */
const TEXT_MB_NAMES: ReadonlySet<string> = new Set(["gbk", "gb18030", "big5", "euc-jp", "shift_jis", "euc-kr"]);
/** Calls that construct or stream a codec by a constant name: a multi-byte name among them links scr_text_mb.c. */
const TEXT_CODEC_NAMED_FNS: ReadonlySet<string> = new Set(["text.decoderNamed", "text.decoderNew", "text.decodeFresh", "text.decodeFreshDyn"]);
/** The link gate for the multi-byte WHATWG decoders (scr_text_mb.c, with its index tables): a program that
 * constructs a decoder of a multi-byte encoding by a constant label. Other programs keep their exact link line. */
export function moduleUsesTextMb(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; args?: unknown; value?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && TEXT_CODEC_NAMED_FNS.has(node.fn)) {
      const first = Array.isArray(node.args) ? (node.args[0] as { kind?: unknown; value?: unknown } | undefined) : undefined;
      if (first?.kind === "strLit" && typeof first.value === "string" && TEXT_MB_NAMES.has(first.value)) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesZlibStream(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && isZlibStreamFn(node.fn)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the program touches the node:stream surface (scr_stream.c —
 * the moduleUsesEmitter story: the class defs ride the module whenever a
 * stream-typed value exists, and every stream libCall names its unit).
 * Stream programs always use the emitter unit too — the stream class
 * defs pull `%EventEmitter` through their base chain, so
 * moduleUsesEmitter answers true whenever this does. Stream-free
 * programs pay zero bytes and keep their exact link line. */
export function moduleUsesStream(mod: IrModule): boolean {
  if ((mod.classes ?? []).some((c) => RUNTIME_STREAM_CLASSES.has(c.name))) return true;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (
      node.kind === "libCall" &&
      typeof node.fn === "string" &&
      (node.fn.startsWith("readable.") || node.fn.startsWith("writable.") ||
        node.fn.startsWith("duplex.") || node.fn.startsWith("transform.") ||
        node.fn.startsWith("passthrough.") ||
        node.fn === "stream.destroy" || node.fn === "stream.destroyErr" ||
        node.fn === "stream.prop" || node.fn === "stream.errored" ||
        node.fn === "sp.finished" || node.fn === "sp.pipeline" ||
        node.fn.startsWith("sc.") ||
        // The fs-backed source and sink live IN scr_stream.c (they are
        // Readable/Writable values with native option callbacks), so a
        // program whose only stream is a createReadStream still links it.
        node.fn === "fs.readStream" || node.fn === "fs.writeStream" ||
        node.fn === "fs.readStreamOpts" || node.fn === "fs.writeStreamOpts" ||
        // node:zlib's create* answer a %Transform built by
        // scr_zlib_stream.c out of scr_stream.c's constructor, so a
        // program whose only stream is a createUnzip() still links the
        // stream unit. The class-def test above answers true for the
        // common case (a %Transform-typed value pulls the class defs in),
        // but this walk is what the fs.readStream row exists for and the
        // same hazard applies verbatim: a gate that misses here surfaces
        // as "undefined symbol: scr_stream_new_transform".
        isZlibStreamFn(node.fn) ||
        node.fn.startsWith("stream.set") ||
        node.fn === "stream.dynInstanceOf")
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the embedded npm graph has an edge into `builtin` — the
 * island shim needs the corresponding native bridge linked (zlib's is
 * the first; the emitted main installs it before any island entry). */
export function moduleEmbedsBuiltin(mod: IrModule, builtin: string): boolean {
  return mod.embedded !== undefined && mod.embedded.edges.some((e) => e.to === builtin);
}

/** The ONE predicate for the island's socket bridge (scr_net_island.c).
 *
 * It has to be one, because it is read in three places that must agree:
 * index.ts's `netIsland` link switch, and BOTH backends' emitted `main`,
 * which calls `scr_net_island_install()`. They did not agree. The link
 * switch listed all four socket builtins; the two emitters listed
 * node:http and node:https only. A graph whose only builtin edge is
 * node:net — which is EVERY TCP database driver, and every raw-socket
 * program — linked the bridge and never registered it, so
 * `isl_netmod_attach` stayed NULL and the island denied a builtin it was
 * carrying: "the island does not provide the 'node:net' builtin". Adding
 * one unused `require('http')` to the same program made it work, on a
 * binary of the same size. */
export function moduleEmbedsNetIsland(mod: IrModule): boolean {
  return (
    moduleEmbedsBuiltin(mod, "node:http") ||
    moduleEmbedsBuiltin(mod, "node:https") ||
    moduleEmbedsBuiltin(mod, "node:net") ||
    moduleEmbedsBuiltin(mod, "node:tls")
  );
}

/** Embedded module texts at least this long are DEFLATE-compressed into
 * the emitted C (emit-island.ts; each stays plain when deflate does not
 * shrink it) and inflated lazily by the island's module loader at first
 * load. Below it the zlib round trip cannot pay for itself. */
export const NPM_COMPRESS_MIN = 1024;

/** True when the emitted npm tables will carry compressed module text —
 * the SAME candidate test emit-island.ts compresses by, so index.ts's
 * zlib link switch and emitter.ts's inflater installation stay in
 * lockstep with the emission (a candidate whose deflate happens not to
 * shrink stays plain; the installed inflater is then just unused). */
export function moduleEmbedsCompressedNpm(mod: IrModule): boolean {
  return (
    mod.embedded !== undefined &&
    mod.embedded.modules.some(
      (m) => m.source.length >= NPM_COMPRESS_MIN || (m.esm ?? "").length >= NPM_COMPRESS_MIN,
    )
  );
}

/** True when the module contains any zlib libCall (the static lowering)
 * OR the embedded npm graph imports node:zlib (the island shim) — the
 * link switch that pulls scr_zlib.c + the system libz into the binary
 * (cc.ts); zlib-free programs keep their exact link line. Same
 * generic-walk shape as moduleUsesRegex: `kind`/`fn` discriminants live
 * only on IR objects. */
export function moduleUsesZlib(mod: IrModule): boolean {
  if (moduleEmbedsBuiltin(mod, "node:zlib")) return true;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("zlib.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when any value in the module is a bigint — the link switch that
 * pulls scr_bigint.c in (cc.ts), the zlib/regex gating precedent, so
 * bigint-free binaries keep their exact size class. Types are what is
 * probed, not calls: a bigint reaches the runtime through operators and
 * literals, not through one named surface. */
export function moduleUsesBigInt(mod: IrModule): boolean {
  // The dyn dispatch unit (scr_dyn_invoke.c) answers DataView's
  // getBigInt64/getBigUint64 on a dynamic receiver with a bigint no static
  // node ever spelled, and the box is built by THIS unit (scr_big_dyn_install
  // fills the pointer the dispatch unit calls it through, because naming the
  // constructor directly is an undefined symbol in every bigint-free link).
  // The name can reach that arm by a spelling no IR node shows -- `x[k](0)`,
  // or a bound method read off the value and called later -- so the gate is
  // the dispatch unit's own link switch rather than a sniff for the two
  // names: whoever links scr_dyn_invoke.c links this unit and installs the
  // pointer. Measured cost is the unit's size, in the programs that already
  // carry the dynamic dispatch.
  if (moduleUsesDynInvoke(mod)) return true;
  // The %Buffer.prototype% value (scr_buffer_val.c) answers the BigInt read/write names by the same hook.
  if (moduleUsesBufferValue(mod)) return true;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "bigint") {
      found = true;
      return;
    }
    // A bigint VIEW is a bigint program even before it indexes an element:
    // its console.log form and its element accesses both live in the gated
    // unit (scr_insp_typed_big, scr_bytes_get_big).
    const asBytes = v as { kind?: unknown; elem?: unknown };
    if (asBytes.kind === "bytes" && (asBytes.elem === "i64" || asBytes.elem === "u64")) {
      found = true;
      return;
    }
    // The BigInt view renderer (scr_bigint_inspect.c) is gated on bigint AND
    // inspect; a typed-view inspect call names a view, so it is a bigint
    // program even when no element access reaches the IR.
    if ((v as { kind?: unknown; fn?: unknown }).kind === "libCall" && (v as { fn?: unknown }).fn === "insp.typedBig") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module reaches an asymmetric-key surface — a KeyObject
 * value or any key.* libCall — the link switch that pulls scr_asym.c and the
 * vendored Monocypher in (cc.ts). Both are probed: a program can hold a
 * KeyObject without calling one of the operations, and generateKeyPair
 * produces one without a spelled KeyObject type anywhere. */
/** Whether the AES unit has to be linked. Gated exactly like asym: a
 * cipher/decipher VALUE in the IR, or one of the cipher libCalls. The
 * two units go in together — scr_cipher.c is the primitive and
 * scr_cipher_value.c the handle over it. */
export function moduleUsesCipher(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "cipher" || node.kind === "decipher") {
      found = true;
      return;
    }
    if (
      node.kind === "libCall" && typeof node.fn === "string" &&
      (node.fn.startsWith("cipher.") || node.fn.startsWith("decipher."))
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesAsym(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "keyobj") {
      found = true;
      return;
    }
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("key.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** Whether the program can ever hold an ML-KEM key, which decides between the
 * ML-KEM arithmetic and its stub beside scr_asym.c. A key is born from DER or
 * PEM (the bytes decide the type, at run time), or from generateKeyPair with a
 * type that is ml-kem or not known at compile time. */
export function moduleUsesMlkem(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; args?: { kind?: unknown; value?: unknown }[] };
    if (node.kind === "libCall") {
      const curve = node.args?.[0];
      if (
        node.fn === "key.fromPkcs8" ||
        node.fn === "key.fromSpki" ||
        node.fn === "key.curveNamed" ||
        // 0 and 1 are x25519 and ed25519 (SCR_CURVE_* in scr_runtime.h).
        ((node.fn === "key.gen" || node.fn === "key.genAsync") && !(curve?.kind === "numLit" && (curve.value === 0 || curve.value === 1)))
      ) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module reaches the one crypto.publicEncrypt shape this
 * runtime lowers (RSA public key, OAEP padding, SHA-1 hash) — the link
 * switch that pulls scr_rsa_pubenc.c and the vendored mbedTLS RSA/PK/entropy
 * stack in (cc.ts), independent of whether the program also uses tls/wrtc.
 * A prefix matcher over the rsa.* namespace, not the one name that exists
 * today, the same discipline moduleUsesCipher/moduleUsesAsym use — so a
 * second rsa.* libCall added later is covered by construction. */
export function moduleUsesRsaPubEnc(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("rsa.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any dc.* libCall — the link switch that
 * pulls scr_dc.c (the diagnostics_channel registry and pub/sub) into the
 * binary (cc.ts). Channel-free binaries keep their exact size class.
 * Same walk shape as moduleUsesZlib. */
export function moduleUsesDc(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("dc.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module reads WebCrypto (globalThis.crypto, require('crypto').webcrypto,
 * the SubtleCrypto surface): the dyn.webCrypto libCall links scr_webcrypto.c. */
export function moduleUsesWebCrypto(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && (node.fn === "dyn.webCrypto" || node.fn === "crypto.getRandomValues")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module registers an 'uncaughtException' listener. */
export function moduleUsesUncaughtListener(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "process.onUncaught") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module creates a promise outside an async function
 * (`Promise.reject(e)`, `new Promise(...)`, `Promise.withResolvers()`, the
 * combinators). Node runs its event loop for every program, and a rejection
 * nobody handled by the end of the loop's first checkpoint is fatal (exit 1);
 * a binary with no async function, timer or generator would otherwise return
 * from main without ever reporting it. */
export function moduleCreatesPromises(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; name?: unknown; fn?: unknown };
    if (
      node.kind === "newPromise" || node.kind === "promiseWithResolvers" ||
      (node.kind === "intrinsic" && typeof node.name === "string" && node.name.startsWith("promise.")) ||
      // A dyn value's promise resolution queues its thenable job on the
      // microtask queue, which only the loop drains.
      (node.kind === "libCall" && node.fn === "dyn.adoptPromise") ||
      // A Blob read (text, arrayBuffer, bytes) settles in a later turn through the immediate queue,
      // which only the loop drains (scr_dyn_ext.c). A buffer value may be one of those reads.
      (node.kind === "libCall" && node.fn === "dyn.bufferValue")
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any assert libCall — the link switch
 * that pulls scr_assert.c into the binary (cc.ts). scr_regex.c calls the
 * assert throw/inspect helpers (assert.match lives there), so the regex
 * switch also pulls scr_assert.c; assert-free, regex-free binaries keep
 * the historical command line and size. Same walk shape as
 * moduleUsesZlib. */
export function moduleUsesAssert(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("assert.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any dynInvoke node or one of the
 * property-DEFINING libCalls — the link switch that pulls
 * scr_dyn_invoke.c (the prototype-method dispatch on dyn receivers, plus
 * scr_dyn_define_prop / scr_dyn_define_props and the
 * Object.create-with-descriptors pair that shares their installer) into
 * the binary (cc.ts; the assert gating
 * precedent — dispatch-free binaries keep their exact size class). Same
 * walk shape as moduleUsesZlib. */
/** The program declares a class a dyn box can hold: links scr_dyn_class.c (the
 * class-instance writes, deletes, class values and Error-rooted members) and
 * its emitted main installs it. A program with no class never reaches any of
 * it, so the always-linked scr_json.c carries none of that code. */
/** Does the module declare a class a dyn box can hold that has an ASYNC method? Its dyn member wrapper boxes the method's Promise through
 * scr_dyn_new_promise_adapting (scr_async_dyn.c), a unit nothing else on the IR may have asked for. */
export function moduleBoxesAsyncClassMethod(mod: IrModule): boolean {
  const boxable = (mod.classes ?? []).filter((c) => c.name !== RUNTIME_EMITTER_CLASS && !RUNTIME_STREAM_CLASSES.has(c.name) && canBoxClassIntoDyn(c.name)).map((c) => `%${c.name}.`);
  if (boxable.length === 0) return false;
  return mod.functions.some((f) => f.async === true && boxable.some((p) => f.name.startsWith(p)));
}

export function moduleUsesDynClass(mod: IrModule): boolean {
  if ((mod.classes ?? []).some(
    (c) => c.name !== RUNTIME_EMITTER_CLASS && !RUNTIME_STREAM_CLASSES.has(c.name) && canBoxClassIntoDyn(c.name),
  )) return true;
  // The dyn for-in walk (scr_dyn_forin_keys / _certain / _plain) lives in this unit too, so a
  // program that walks a dyn receiver's keys links it even when it declares no class.
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("dyn.forIn")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v as object)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod.functions);
  return found;
}

const boxableClassMemo = new WeakMap<IrModule, boolean>();

/** Does the module declare a class an untyped slot can hold as a boxed instance? Without one a keyed read never meets a class instance. */
function moduleHasBoxableClass(mod: IrModule): boolean {
  let r = boxableClassMemo.get(mod);
  if (r === undefined) {
    r = (mod.classes ?? []).some(
      (c) => c.name !== RUNTIME_EMITTER_CLASS && !RUNTIME_STREAM_CLASSES.has(c.name) && canBoxClassIntoDyn(c.name),
    );
    boxableClassMemo.set(mod, r);
  }
  return r;
}

/** The shape both emitters' class metadata share for the property-table question. */
export interface PropsTableMeta {
  readonly def: { readonly name: string; readonly fields: readonly { readonly name: string }[] };
  readonly base?: PropsTableMeta | null;
}

/** The class that DEFINES the run-time property table an instance of `meta` carries, or null when the instance has none the keyed read
 * can reach. The table's pointer is the CLASS_PROPS_FIELD slot of the nearest ancestor-or-self whose base lacks the field (a subclass's
 * layout opens with its base chain's fields as an identical prefix, so the offset is the same in every class below it). A root that
 * cannot box into a dyn (the runtime's own Error, whose `%props` cell is its expando bag and which has no struct of its own to take an
 * offset from) never carried a table the read consults, so its subclasses answer null: both emitters decide "no table" through this one
 * function, for the descriptor's offset and for whether the keyed read asks at all. */
export function propsTableRoot(meta: PropsTableMeta): PropsTableMeta | null {
  if (!meta.def.fields.some((f) => f.name === CLASS_PROPS_FIELD)) return null;
  let root: PropsTableMeta = meta;
  while (root.base?.def.fields.some((f) => f.name === CLASS_PROPS_FIELD)) root = root.base;
  return canBoxClassIntoDyn(root.def.name) ? root : null;
}

/** The Buffer numeric accessor method names (read/write Int8..Double, LE/BE, the variable-width ones): a `dynInvoke` of one of these on a
 * dyn receiver calls scr_dyn_invoke_bufnum, which goes straight to the accessor for a Buffer receiver. MUST equal the rows of
 * dyn_bufnum_rows in scr_dyn_invoke.c (a test pins the two together): a name here the runtime table lacks would find no row and fall back
 * to the general invoke, so a stale entry is slow, never wrong; a table row missing here is merely not fast. */
export const BUFFER_NUM_ACCESSOR_METHODS: ReadonlySet<string> = new Set([
  "readUInt8", "readUint8", "readInt8", "readUInt16LE", "readUint16LE", "readUInt16BE",
  "readUint16BE", "readInt16LE", "readInt16BE", "readUInt32LE", "readUint32LE", "readUInt32BE",
  "readUint32BE", "readInt32LE", "readInt32BE", "readFloatLE", "readFloatBE", "readDoubleLE",
  "readDoubleBE", "writeUInt8", "writeUint8", "writeInt8", "writeUInt16LE", "writeUint16LE",
  "writeUInt16BE", "writeUint16BE", "writeInt16LE", "writeInt16BE", "writeUInt32LE", "writeUint32LE",
  "writeUInt32BE", "writeUint32BE", "writeInt32LE", "writeInt32BE", "writeFloatLE", "writeFloatBE",
  "writeDoubleLE", "writeDoubleBE", "readUIntLE", "readUintLE", "readUIntBE", "readUintBE",
  "readIntLE", "readIntBE", "writeUIntLE", "writeUintLE", "writeUIntBE", "writeUintBE",
  "writeIntLE", "writeIntBE",
]);

/** Does this keyed read of a dyn value take the LITERAL-KEY twin of the read helper (sc_dyn_key_get_lit, answered for a class instance
 * from the member memo)? Only a key that is an emitted string literal (an immortal interned static, so its address names its bytes
 * forever), in a module that has a class to box, and not `length`: the receiver of `.length` is an array or a string, which the twin
 * answers exactly as the general helper does. Both emitters ask this one function, so the lanes cannot split. */
export function dynKeyGetUsesLitTwin(mod: IrModule, key: IrExpr): boolean {
  if (key.kind !== "strLit" || key.type.kind !== "string") return false;
  if (key.value === "length") return false;
  return moduleHasBoxableClass(mod);
}

/** `x === bag.K`: a strict equality whose right side reads a literal key of a CommonJS export bag (`const T = require(...)` then `case T.K:`).
 * Both emitters answer it through scr_dyn_member_strict_eq, which compares the member in place while it is a plain own data scalar and otherwise
 * says so, and then they run the ordinary read. `init` is the requirer's module guard (it runs first, as before); `bag` is the bag's module
 * global, borrowed by the in-place compare (it runs no code), and `read` is the read without the guard. */
export function exportMemberCompare(e: IrExpr & { kind: "dynScalarEq" }): { init: readonly IrStmt[]; bag: string; key: string; read: IrExpr } | null {
  const read = e.right;
  if (e.sameValue === true || e.left.type.kind !== "dyn" || read.kind !== "dynKeyGet" || read.key.kind !== "strLit") return null;
  let bag = read.value;
  let init: readonly IrStmt[] = [];
  if (bag.kind === "seqExpr") {
    init = bag.stmts;
    bag = bag.result;
  }
  if (bag.kind !== "varRef" || !bag.localId.endsWith("%exportsbag")) return null;
  if (!init.every((s) => s.kind === "exprStmt" && s.expr.kind === "call" && s.expr.type.kind === "void")) return null;
  return { init, bag: bag.localId, key: read.key.value, read: { ...read, value: bag } };
}

/** The record builder's INSTANCE lane (backend/kindgate.ts kindgateInstanceLane) is emitted
 * only for a module that can hold both halves of it: a class that boxes into the dyn
 * tree by reference (an instance receiver can exist) and a `dynCheck` (a checked cast
 * that can name a record). The lane reads members through `sc_dyn_key_get`, which lives
 * in the gated dispatch unit, so the same predicate also switches that unit on
 * (moduleUsesDynInvoke); every other program keeps its exact TU and link line. */
const INSTANCE_LANE_MEMO = new WeakMap<IrModule, boolean>();
export function moduleUsesInstanceRecordLane(mod: IrModule): boolean {
  const memo = INSTANCE_LANE_MEMO.get(mod);
  if (memo !== undefined) return memo;
  let found = false;
  if (
    (mod.classes ?? []).some(
      (c) => c.name !== RUNTIME_EMITTER_CLASS && !RUNTIME_STREAM_CLASSES.has(c.name) && canBoxClassIntoDyn(c.name),
    )
  ) {
    const visit = (v: unknown): void => {
      if (found || v === null || typeof v !== "object") return;
      if (Array.isArray(v)) {
        for (const item of v) visit(item);
        return;
      }
      if ((v as { kind?: unknown }).kind === "dynCheck") {
        found = true;
        return;
      }
      for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
    };
    visit(mod.functions);
  }
  INSTANCE_LANE_MEMO.set(mod, found);
  return found;
}

/** Does the instance lane need the emitted keyed read (`sc_dyn_key_get`, which lives in the gated
 * dispatch unit) rather than its own member-table read? Yes exactly when a member it could be asked
 * for is NOT a table row's data: a record field that may hold a FUNCTION (a method comes back as a
 * function box the dispatch unit mints), a name Object.prototype answers (`toString`, `constructor`,
 * ...), or an instance whose class keeps its members somewhere the table does not list (a run-time
 * property table, an EventEmitter or stream root, an EventEmitter graft). Every other module reads
 * its instances straight off the always-linked member table, so a program with a class and a checked
 * cast keeps its size class. */
const OBJECT_PROTO_NAMES: ReadonlySet<string> = new Set([
  "constructor", "toString", "toLocaleString", "valueOf", "hasOwnProperty", "isPrototypeOf",
  "propertyIsEnumerable", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
]);
/** Does the module box a function, a class value or a class instance into the checked-dynamic tree?
 * Only then can a function value reach a record cast, so only then does the function lane of the record
 * kind gate (backend/kindgate.ts kindgateFuncLane) have a receiver to serve; every other program keeps
 * the exact record validator it always had. */
const BOXES_FN_LIKE_MEMO = new WeakMap<IrModule, boolean>();
export function moduleBoxesFunctionLikeValues(mod: IrModule): boolean {
  const memo = BOXES_FN_LIKE_MEMO.get(mod);
  if (memo !== undefined) return memo;
  const unions = new Map((mod.unions ?? []).map((u) => [u.id, u] as const));
  const fnLike = (t: IrType | undefined): boolean => {
    if (t === undefined) return false;
    if (t.kind === "func" || t.kind === "classval" || t.kind === "object") return true;
    if (t.kind === "union") return (unions.get(t.unionId)?.arms ?? []).some((a) => fnLike(a));
    return false;
  };
  let found = false;
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (found || n === null || typeof n !== "object") return;
    if (seen.has(n as object)) return;
    seen.add(n as object);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as { kind?: unknown; value?: { type?: IrType } };
    if (o.kind === "dynFrom" && fnLike(o.value?.type)) {
      found = true;
      return;
    }
    for (const v of Object.values(o)) walk(v);
  };
  for (const fn of mod.functions) {
    walk(fn.body);
    if (found) break;
  }
  BOXES_FN_LIKE_MEMO.set(mod, found);
  return found;
}
/** The record shapes the FUNCTION lane of the record kind gate may serve in this module: a record of
 * `name`/`length` members only whose every use is a plain declared-member read or a hand-off (a binding,
 * an assignment, a return, a call argument). A function read through such a record answers its members
 * exactly, but `typeof`, `String`, `JSON.stringify`, `console.log`, spreading and equality would answer
 * about a plain struct where Node answers about the function; a shape with any such use keeps the
 * refusal. Memoized per module; the empty set when the module boxes no function-like value. */
const FUNC_LANE_MEMO = new WeakMap<IrModule, Set<string>>();
export function moduleFuncLaneShapes(mod: IrModule): Set<string> {
  const hit = FUNC_LANE_MEMO.get(mod);
  if (hit !== undefined) return hit;
  const out = new Set<string>();
  FUNC_LANE_MEMO.set(mod, out);
  if (!moduleBoxesFunctionLikeValues(mod)) return out;
  const eligible = new Set<string>();
  for (const sh of mod.records ?? []) {
    if (!sh.tuple && sh.indexValue === undefined && sh.fields.length > 0 && sh.fields.every((f) => f.name === "name" || f.name === "length")) eligible.add(sh.id);
  }
  if (eligible.size === 0) return out;
  const bad = new Set<string>();
  const allowed = (kind: unknown, key: string): boolean =>
    ((kind === "recordGet" || kind === "recordIsView" || kind === "recordView") && key === "obj") || (kind === "varDecl" && key === "init") || (kind === "assign" && key === "value") ||
    (kind === "return" && key === "value") || (kind === "call" && key === "args") || (kind === "ternary" && (key === "then" || key === "else_")) ||
    (kind === "seqExpr" && key === "result");
  const isEligibleExpr = (v: unknown): string | null => {
    const t = (v as { type?: IrType } | null)?.type;
    return t !== undefined && t.kind === "record" && eligible.has(t.shapeId) ? t.shapeId : null;
  };
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || seen.has(n as object)) return;
    seen.add(n as object);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    for (const [k, v] of Object.entries(o)) {
      if (k === "type" || k === "loc") continue;
      const items = Array.isArray(v) ? v : [v];
      for (const it of items) {
        const sid = it !== null && typeof it === "object" && typeof (it as { kind?: unknown }).kind === "string" ? isEligibleExpr(it) : null;
        // A record literal's field entry (no kind of its own) fed by the view-or-copy desugar of a same-shape copy
        // (`isView ? view : copy`) is a hand-off too: the copy keeps the function value as it was.
        const copyHandOff =
          o["kind"] === undefined && k === "value" &&
          (it as { kind?: unknown; cond?: { kind?: unknown } }).kind === "ternary" &&
          (it as { cond?: { kind?: unknown } }).cond?.kind === "recordIsView";
        if (sid !== null && !allowed(o["kind"], k) && !copyHandOff) bad.add(sid);
      }
      walk(v);
    }
  };
  for (const fn of mod.functions) walk(fn.body);
  for (const id of eligible) if (!bad.has(id)) out.add(id);
  return out;
}
const INSTANCE_LANE_KG_MEMO = new WeakMap<IrModule, boolean>();
export function moduleInstanceLaneNeedsKg(mod: IrModule): boolean {
  const memo = INSTANCE_LANE_KG_MEMO.get(mod);
  if (memo !== undefined) return memo;
  const unions = new Map((mod.unions ?? []).map((u) => [u.id, u] as const));
  const mayHoldFn = (t: IrType): boolean =>
    t.kind === "func" ||
    t.kind === "dyn" ||
    (t.kind === "union" && (unions.get(t.unionId)?.arms ?? []).some((a) => a.kind === "func" || a.kind === "dyn"));
  let need = false;
  const byName = new Map((mod.classes ?? []).map((c) => [c.name, c] as const));
  const errorRooted = (c: IrClassDef): boolean => {
    for (let x: IrClassDef | undefined = c; x !== undefined; x = x.base === undefined ? undefined : byName.get(x.base)) {
      if (RUNTIME_ERROR_CLASSES.has(x.name)) return true;
    }
    return false;
  };
  for (const c of mod.classes ?? []) {
    // An Error-rooted instance answers its members from the ScrError it holds (the class ops), whatever
    // property table its layout prefix carries.
    if (errorRooted(c)) continue;
    if (
      c.fields.some((f) => f.name === CLASS_PROPS_FIELD || f.name === EMITTER_MIXIN_FIELD_NAME) ||
      c.name === RUNTIME_EMITTER_CLASS ||
      RUNTIME_STREAM_CLASSES.has(c.name)
    ) {
      need = true;
      break;
    }
    // A class that EXTENDS the emitter or a stream root carries the root's members outside the table.
    let b: string | undefined = c.base;
    while (b !== undefined && !need) {
      if (b === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(b)) need = true;
      const up: string = b;
      b = (mod.classes ?? []).find((x) => x.name === up)?.base;
    }
    if (need) break;
  }
  if (!need) {
    // The record shapes a checked cast can name: every dynCheck target, and what its type reaches.
    const recs = new Map((mod.records ?? []).map((r) => [r.id, r] as const));
    const seenShapes = new Set<string>();
    const reach: IrType[] = [];
    const scan: unknown[] = [mod.functions];
    while (scan.length > 0) {
      const n = scan.pop();
      if (n === null || typeof n !== "object") continue;
      if (Array.isArray(n)) {
        for (const x of n) scan.push(x);
        continue;
      }
      const o = n as { kind?: unknown; type?: IrType };
      if (o.kind === "dynCheck" && o.type !== undefined) reach.push(o.type);
      for (const v of Object.values(n)) scan.push(v);
    }
    const seenTypes = new Set<unknown>();
    while (reach.length > 0 && !need) {
      const t = reach.pop()!;
      if (seenTypes.has(t)) continue;
      seenTypes.add(t);
      switch (t.kind) {
        case "array":
          reach.push(t.elem);
          break;
        case "union":
          reach.push(...(unions.get(t.unionId)?.arms ?? []));
          break;
        case "func":
          // a function crossing from dynamic answers through an adapter that checks its result: `new v(...)` through a
          // construct-signature slot casts the instance here.
          reach.push(t.ret);
          break;
        case "record": {
          if (seenShapes.has(t.shapeId)) break;
          seenShapes.add(t.shapeId);
          const r = recs.get(t.shapeId);
          if (r === undefined) break;
          if (r.tuple !== true && r.fields.some((f) => OBJECT_PROTO_NAMES.has(f.name) || mayHoldFn(f.type))) need = true;
          for (const f of r.fields) reach.push(f.type);
          if (r.indexValue !== undefined) reach.push(r.indexValue);
          break;
        }
        default:
          break;
      }
    }
  }
  INSTANCE_LANE_KG_MEMO.set(mod, need);
  return need;
}

export function moduleUsesDynInvoke(mod: IrModule): boolean {
  if (moduleUsesInstanceRecordLane(mod) && moduleInstanceLaneNeedsKg(mod)) return true;
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    // A thenable's then is called through the dyn invoke path (scr_dyn_invoke_key),
    // and the thenable reads of await and adoption reach it.
    if (
      (node.kind === "libCall" && (node.fn === "dyn.adoptPromise" || node.fn === "async.awaitDyn" || node.fn === "fetch.initDynDispatch")) ||
      node.kind === "dynInvoke" ||
      // Array.from over a dyn source: scr_dyn_arr_from lives in this unit.
      node.kind === "dynArrFrom" ||
      // The keyed/dot READ on a dyn value. `sc_dyn_key_get` now asks
      // scr_dyn_intrinsic_method_get whether the receiver's PROTOTYPE has
      // the name before answering undefined — Object.prototype's methods
      // and every primitive prototype's live in that unit as dispatch
      // arms, not as a stored chain, which is why the read and the CALL
      // used to disagree about the same member on the same object.
      //
      // Gated together rather than behind a registration table ON
      // PURPOSE: a table installed only when the program happens to make
      // a dyn method call somewhere else would make `typeof o[k]` answer
      // differently in two programs that spell it identically, which is a
      // worse failure than the size class it would save. Measured: a
      // minimal keyed-read program grows 651 776 -> 680 448 bytes.
      node.kind === "dynKeyGet" ||
      // `k in o` rides the same table, for the same reason: `in` walks
      // the prototype chain, so a name the read answers has to be a name
      // `in` reports.
      node.kind === "dynHasKey" ||
      (node.kind === "libCall" &&
        // dyn.hasKey is the RUNTIME-key spelling of `in`, and it names
        // scr_dyn_has_key_full, which lives in the gated unit for the
        // same reason the read's helper does: scr_json.c is always
        // linked and must not name the dispatch.
        // sym.anyHas / sym.anyDefine are those two operations after the untyped-key rewrite (symbol-record-fence.ts): their
        // string arm calls scr_dyn_has_key_full / scr_dyn_define_prop from scr_symbol.c, so they pull this unit too.
        (node.fn === "dyn.hasKey" || node.fn === "sym.anyHas" || node.fn === "sym.anyDefine" || node.fn === "dyn.invokePack" ||
          // sloppy this and the globalThis identity: the stand-in and its
          // test live in the gated dispatch unit, so a program that never
          // reads sloppy this links neither.
          node.fn === "dyn.thisSloppy" || node.fn === "dyn.isGlobalThis" ||
          node.fn === "dyn.defineProps" || node.fn === "dyn.defineProp" || node.fn === "dyn.reflectDefine" ||
          node.fn === "dyn.captureStack" ||
          node.fn === "dyn.proxyNew" || node.fn === "dyn.proxyRevocable" ||
          node.fn === "dyn.reflectSet" || node.fn === "dyn.reflectDelete" ||
          node.fn === "dyn.reflectApply" || node.fn === "dyn.reflectConstruct" ||
          node.fn === "dyn.objCreateDescs" || node.fn === "dyn.objCreateNullDescs" ||
          node.fn === "dyn.cloneOwn" || node.fn === "cls.propsClone" ||
          // The per-instance property table of a compiled class instance
          // lives in the same unit as the property definers beside it,
          // and for the same reason: in the always-linked scr_json.c it
          // cost EVERY binary 6 144 bytes (the island/regex size-class
          // pair measured it) for a table almost no program has. All five
          // entry points gate together — `in` reads the table through
          // cls.propsHas without ever defining anything, so gating only
          // the definer would leave that program calling a symbol its
          // link line does not carry.
          node.fn === "cls.propsEnsure" || node.fn === "cls.propsDefine" ||
          node.fn === "cls.propsHas" || node.fn === "cls.propsGet" || node.fn === "cls.propsSet" || node.fn === "cls.propsRead" || node.fn === "cls.propsNote" || node.fn === "cls.propsKeys" ||
          node.fn === "cls.propsCount"))
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module holds a libCall of the checked-dynamic extensions
 * unit (scr_dyn_ext.c): the fs callback forms, Buffer.concat / isBuffer over
 * dyn values, loose equality over dyn values, the errno/syscall/path reads of
 * an error. Hello-world-class binaries do not carry them. Same walk shape as
 * moduleUsesZlib. */
const DYN_EXT_LIB_FNS: ReadonlySet<string> = new Set([
  "fs.readFileCb", "fs.writeFileCb", "fs.appendFileCb", "fs.mkdirCb", "fs.unlinkCb", "fs.renameCb",
  "fs.mkdtempCb", "fs.mkdtempSyncOpts", "fs.readCb", "fs.lchmodCb", "fs.lchmodSyncChk", "fsp.lchmodChk", "fs.openCb", "fs.closeCb", "fs.writeCb", "fs.chmodCb",
  "fs.readdirCb", "fs.readdirDyn", "fsp.readdirDyn",
  "fs.writeFileOpts", "fsp.writeFileOpts",
  "buffer.concatDyn", "buffer.concatDynLen", "buffer.byteLenDyn", "buffer.isEncodingDyn", "error.msgDyn", "dyn.isBuffer", "dyn.looseEq", "error.ext",
  "dyn.bufferValue",
]);
/** True when the module holds a dyn.bufferValue libCall: the buffer module values and Blob/File
 * (scr_buffer_val.c, cc.ts bufferVal). Same walk as moduleUsesDynExt. */
/** The program can write a named property onto a bytes value: it holds a dyn keyed or reflective write, a dyn
 * defineProperty, or a dyn assign (the lowering's only sinks for non-index names). Such a program links
 * scr_bytes_own.c and installs its ops (cc.ts / the install call). Programs without one keep their size class. */
export function moduleUsesBytesOwn(mod: IrModule): boolean {
  let found = false;
  const SINKS = new Set(["dyn.keySet", "dyn.keySetSloppy", "dyn.keySetLazy", "dyn.reflectSet", "dyn.reflectDefine", "dyn.defineProp", "dyn.defineProps", "dyn.assign", "dyn.restOf", "dyn.assignAll", "sym.dynSet", "sym.dynSetSloppy", "sym.dynSetSelf", "sym.dynSetSelfSloppy", "sym.dynDefine"]);
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && SINKS.has(node.fn)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesBufferValue(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; key?: { kind?: unknown; value?: unknown } };
    if (node.kind === "libCall" && (node.fn === "dyn.bufferValue" || node.fn === "buffer.fromDyn" || node.fn === "buffer.fromDynEnc" || node.fn === "buffer.fromDyn3")) {
      found = true;
      return;
    }
    // A `.constructor` read off an untyped value may be a Buffer's, whose answer is the class object this unit owns.
    if (node.kind === "dynKeyGet" && node.key?.kind === "strLit" && node.key.value === "constructor") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The arrIntrinsic methods whose dyn-element form lives in scr_array_dyn.c (C and LLVM emitters). */
const DYN_ARRAY_METHODS: ReadonlySet<string> = new Set(["pop", "shift", "join", "splice", "sort", "toSorted"]);
/** The library calls whose lowering is scr_array_dyn.c (LLVM emitter table and the C emitter). */
const DYN_ARRAY_LIB_FNS: ReadonlySet<string> = new Set(["array.sortDyn", "array.toSortedDyn", "array.fromDynIter", "array.toF64Dyn"]);

/** The library calls that live in scr_array_frozen.c. */
const FROZEN_ARRAY_LIB_FNS: ReadonlySet<string> = new Set(["arr.freeze", "arr.frozenFail", "dyn.freezeArr"]);

/** True when the module freezes an array or guards the writes of one (a frozenGuard marker, a freeze libCall): the link switch for scr_array_frozen.c, so a
 * program that freezes no array carries none of it. */
export function moduleUsesFrozenArrays(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; frozenGuard?: unknown };
    if (node.frozenGuard !== undefined || (node.kind === "libCall" && typeof node.fn === "string" && FROZEN_ARRAY_LIB_FNS.has(node.fn))) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module holds an operation whose dyn-element form is scr_array_dyn.c (the link switch). */
export function moduleUsesDynArrayOps(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; method?: unknown; args?: unknown[]; receiver?: { type?: { kind?: unknown; elem?: { kind?: unknown } } } };
    if (node.kind === "libCall" && typeof node.fn === "string" && DYN_ARRAY_LIB_FNS.has(node.fn)) {
      found = true;
      return;
    }
    // The insertion splice (`a.splice(i, n, ...items)`) of ANY element kind runs scr_arr_splice_ins, which lives in this unit.
    if (node.kind === "arrIntrinsic" && node.method === "splice" && Array.isArray(node.args) && node.args.length === 3 && node.receiver?.type?.kind === "array") {
      found = true;
      return;
    }
    if (
      node.kind === "arrIntrinsic" && typeof node.method === "string" && DYN_ARRAY_METHODS.has(node.method) &&
      node.receiver?.type?.kind === "array" && node.receiver.type.elem?.kind === "dyn"
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesDynExt(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && DYN_EXT_LIB_FNS.has(node.fn)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any insp libCall — the link switch that
 * pulls scr_inspect.c into the binary (cc.ts; the assert gating
 * precedent — inspect-free binaries keep the historical command line and
 * size class). Same walk shape as moduleUsesZlib. */
/** True when the module needs scr_async_dyn.c — the checked-dynamic
 * async surfaces (dyn-promise then/catch/finally reactions, await of a
 * dyn value, `new Promise(setImmediate)`, AsyncLocalStorage, the
 * unhandledRejection/warning process events). Also pulled by the
 * dynInvoke and dc gates (their TUs call into this one) — cc.ts. Same
 * walk shape as moduleUsesZlib. */
/** Whether the dyn CONVERSION walk over `t` reaches a promise — the
 * structural twin of canConvertToDyn / canDynCheckTo's recursion, kept
 * beside the link switch that needs it (moduleUsesDynAsync). It follows
 * exactly what the emitted walkers descend into: array elements, record
 * fields and index values, union arms, and a function's params and
 * return (a boxed function's thunk converts its RESULT and validates its
 * ARGUMENTS, and a per-target adapter does the mirror). `seen` guards
 * recursive shapes by id, the way the two predicates do. */
function typeReachesPromise(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  seen: Set<string>,
): boolean {
  switch (t.kind) {
    case "promise":
      return true;
    case "array":
      return typeReachesPromise(t.elem, getRecord, getUnion, seen);
    case "func":
      return (
        t.params.some((p) => typeReachesPromise(p, getRecord, getUnion, seen)) ||
        typeReachesPromise(t.ret, getRecord, getUnion, seen)
      );
    case "record": {
      if (seen.has(t.shapeId)) return false;
      seen.add(t.shapeId);
      const shape = getRecord(t.shapeId);
      if (!shape) return false;
      return (
        shape.fields.some((f) => typeReachesPromise(f.type, getRecord, getUnion, seen)) ||
        (shape.indexValue !== undefined && typeReachesPromise(shape.indexValue, getRecord, getUnion, seen))
      );
    }
    case "union": {
      if (seen.has(t.unionId)) return false;
      seen.add(t.unionId);
      const def = getUnion(t.unionId);
      return !!def && def.arms.some((a) => typeReachesPromise(a, getRecord, getUnion, seen));
    }
    default:
      return false;
  }
}

export function moduleUsesDynAsync(mod: IrModule): boolean {
  const fns = new Set([
    "async.awaitDyn", "dyn.adoptPromise", "timers.immediatePromise",
    "process.onUnhandledRejection", "process.offUnhandledRejection",
    "process.onUncaught", "process.offUncaught",
    "process.onRejectionHandled", "process.offRejectionHandled",
    "process.onWarning", "process.offWarning", "process.emitWarning", "util.deprecationWarn", "process.nextTickDyn",
    "als.new", "als.get", "als.run", "als.exitRun", "als.enterWith", "als.disable",
    "dc.chanBindStore", "dc.chanUnbindStore", "dc.chanRunStores",
    // Blob and File are promise-returning classes (text, arrayBuffer, bytes): their values link scr_async_dyn.c.
    "dyn.bufferValue",
    // The Promise constructor value (new through a checked-dynamic Promise): the construct hook lives here.
    "dyn.promiseCtor",
    // WebCrypto (globalThis.crypto.subtle): the subtle members answer promises of the dyn tree (scr_lib.c).
    "dyn.webCrypto",
    // crypto.getRandomValues (static): its link set is scr_webcrypto.c, which rides scr_async_dyn.c.
    "crypto.getRandomValues",
    // dns.lookup's empty-name DEP0118 goes through the warning channel (scr_dgram.c).
    "dns.lookup",
  ]);
  const recs = new Map((mod.records ?? []).map((r) => [r.id, r] as const));
  const uns = new Map((mod.unions ?? []).map((u) => [u.id, u] as const));
  const getRecord = (id: string): IrRecordShape | undefined => recs.get(id);
  const getUnion = (id: string): IrUnionDef | undefined => uns.get(id);
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; type?: { kind?: unknown } };
    if (node.kind === "libCall" && typeof node.fn === "string" && fns.has(node.fn)) {
      found = true;
      return;
    }
    // A DYN-typed await reads through scr_await_dyn (the checked-dynamic tree-crossing
    // await lives in the gated TU) — promise<dyn> receivers' awaits and
    // the lifted then/catch helpers alike.
    if (node.kind === "awaitExpr" && node.type !== undefined && node.type.kind === "dyn") {
      found = true;
      return;
    }
    // A PROMISE crossing the static→dyn boundary. toDynHelper's promise arm
    // emits `scr_dyn_new_promise_adapting` (emit-walkers.ts:1889,
    // llvm/dyn.ts:1553) and that symbol lives in scr_async_dyn.c — but the
    // gate above only ever looked at libCalls and dyn-typed awaits, so a
    // program that merely CONVERTS a promise into 'unknown' emitted a call
    // to a unit it never asked the linker for:
    //
    //     const p: Promise<number> = mk();
    //     const u: unknown = p;          // lld-link: undefined symbol:
    //                                    // scr_dyn_new_promise_adapting
    //
    // That is probe e1 in estado-dynfunc.md, and it fails at c0f60a68 with
    // no compiler change at all — a pre-existing link-switch gap, not a
    // regression. It is repaired here because relaxing the func arm of
    // canDynCheckTo above makes it far easier to reach: any BOXED method
    // returning a promise (zapo's `getOrGenPreKeys(): Promise<readonly
    // PreKeyRecord[]>`) now emits the adapting constructor inside its call
    // thunk, where before the whole method was a stranded box that emitted
    // nothing.
    //
    // The rule mirrors the emitter rather than approximating it: only the
    // two nodes that make the walkers run (dynFrom / dynCheck) are
    // considered, and only a promise the CONVERSION WALK can actually
    // reach — through record fields, array elements, union arms and a
    // function's params/return, which is exactly the recursion
    // canConvertToDyn / canDynCheckTo perform. A promise sitting in an
    // unrelated local does not pull the unit in, so no program that did
    // not already need scr_async_dyn.c grows by a byte.
    // NB the type to read differs per node, and reading the wrong one is a
    // silent no-op: a `dynFrom`'s own `.type` is its RESULT (always plain
    // `dyn`), so the source shape is `value.type`; a `dynCheck`'s `.type` is
    // its TARGET, which is the shape its adapter converts arguments into.
    const conv = node as { kind?: unknown; type?: IrType; value?: { type?: IrType } };
    const src = conv.kind === "dynFrom" ? conv.value?.type : conv.kind === "dynCheck" ? conv.type : undefined;
    if (src !== undefined && typeReachesPromise(src, getRecord, getUnion, new Set())) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The SCR_ENGINE link switch: a non-foldable Function-constructor site
 * lowered to the engine (lower-engine-fn.ts), i.e. a jsOp globalGet of
 * `Function`. Every other module keeps its static link line. */
const ENGINE_FN_MEMO = new WeakMap<IrModule, boolean>();

/** A link in the chain from an IR node up to the module: the parent node and the field of it the child hangs off. */
interface IrUp { node: Record<string, unknown>; field: string; index: number; up: IrUp | null }

const CTOR_BENIGN_KEYS = new Set(["name", "length", "prototype", "displayName"]);
/** A method called ON the value never runs text unless it is one of the four that reach the Function constructor's behavior: `call`, `apply`
 * and `bind` (Function.call(null, "return 1") builds a function) and `constructor` (Function.constructor is Function). Every other method
 * name (toString, hasOwnProperty, a static like `alloc`) answers a string, a boolean, or throws "is not a function", none of which is the
 * Function constructor again. `valueOf` returns the receiver itself, so it passes the carrier on instead of ending it. */
const CTOR_TEXT_METHODS = new Set(["call", "apply", "bind", "constructor"]);

/** The same IR expression, ignoring source locations and types. */
function irSame(a: unknown, b: unknown): boolean {
  const strip = (_k: string, v: unknown): unknown => (_k === "loc" || _k === "type" ? undefined : v);
  return JSON.stringify(a, strip) === JSON.stringify(b, strip);
}

/** True when `at` sits in the else branch of `X === Function ? <staged function> : ...` where X is the same expression as `carrier`: the
 * guard the Function-constructor staging (frontend/fn-ctor-desugar.ts, rewriteDyn) emits, which proves the value is NOT the Function
 * constructor wherever the else branch uses it. */
function elseOfFunctionGuard(at: IrUp | null, same: (x: unknown) => boolean): boolean {
  for (let u = at; u !== null; u = u.up) {
    if (u.node["kind"] !== "ternary" || u.field !== "else_") continue;
    const c = u.node["cond"] as Record<string, unknown> | undefined;
    if (c === undefined || c["kind"] !== "dynScalarEq" || c["negated"] === true) continue;
    const isFn = (x: unknown): boolean => {
      const r = x as { kind?: unknown; fn?: unknown; args?: { value?: unknown }[] };
      return r?.kind === "libCall" && r.fn === "dyn.builtinCtor" && r.args?.[0]?.value === 2;
    };
    if ((isFn(c["right"]) && same(c["left"])) || (isFn(c["left"]) && same(c["right"]))) return true;
  }
  return false;
}

/** `recv.constructor(args)` in the else branch of `recv.constructor === Function ? <staged> : recv.constructor(args)`. */
function elseOfCallGuard(at: IrUp | null, call: Record<string, unknown>): boolean {
  return elseOfFunctionGuard(at, (x) => {
    const r = x as { kind?: unknown; key?: { value?: unknown }; value?: unknown };
    return r?.kind === "dynKeyGet" && r.key?.value === "constructor" && irSame(r.value, call["recv"]);
  });
}

/** Where does a value that might be the Function constructor GO? `Object.getPrototypeOf(f).constructor` of a function yields the Function
 * constructor value, and CALLING it with text is the one thing here that needs the embedded engine (an `eval`-class use, which is allowed and
 * link-gated). Everything else a program does with the value (read its name, test its type, compare it with `instanceof`, hand it to a
 * function as the `this` of a call) never runs text. This walks up from a carrier expression (the `.constructor` read, or a read of a
 * local that holds one) through the wrappers that pass the value on, and answers "benign" for those consumers, "taint L" for a store into
 * a local (whose reads are carriers in turn), and "escapes" for any other use (a call argument, a return, a field, a callee, a capture):
 * escaping is the conservative answer, so the engine links for it. */
function ctorCarrierUse(at: IrUp | null, carrier: unknown): "benign" | "escapes" | { taint: string } {
  for (let up = at; up !== null; up = up.up) {
    const p = up.node;
    const k = p["kind"];
    if (k === "logical" || k === "nullish" || k === "dynFrom" || k === "unionWrap") continue;
    if (k === "ternary") {
      if (up.field === "cond") return "benign"; // the value only decides a branch
      continue;
    }
    if (k === "varDecl" && up.field === "init") return { taint: String(p["localId"]) };
    if ((k === "assign" || k === "assignExpr") && up.field === "value") return { taint: String(p["localId"]) };
    if (k === "exprStmt") return "benign";
    if (k === "dynTest" || k === "dynScalarEq") return "benign"; // a type test, an identity comparison
    // instanceOf/typeof answer a boolean/string about the value; dyn.toString is `value.toString()` (a string, never the value again)
    if (k === "libCall" && (p["fn"] === "dyn.instanceOf" || p["fn"] === "dyn.typeof" || p["fn"] === "dyn.toString")) return "benign";
    if (k === "dynKeyGet" && up.field === "value") {
      const key = p["key"] as { kind?: unknown; value?: unknown } | undefined;
      return key?.kind === "strLit" && typeof key.value === "string" && CTOR_BENIGN_KEYS.has(key.value) ? "benign" : "escapes";
    }
    // `new X(args)` / `X(args)` in the else branch of the staging guard: X was just shown not to be the Function constructor.
    if (k === "libCall" && p["fn"] === "dyn.construct" && up.field === "args" && up.index === 0 && elseOfFunctionGuard(up.up, (x) => irSame(x, carrier))) return "benign";
    if (k === "dynInvoke") {
      if (up.field === "recv") {
        const m = p["method"];
        if (typeof m !== "string" || CTOR_TEXT_METHODS.has(m)) return "escapes";
        if (m === "valueOf") continue; // the receiver itself comes back: the call's result is a carrier too
        return "benign";
      }
      // `f.call(value)` / `f.apply(value, ...)`: the value is only the `this` of f, which is not the Function constructor itself (a tainted
      // or call/apply-read receiver is its own escape: it is judged where it is read).
      if (up.field === "args" && up.index === 0 && (p["method"] === "call" || p["method"] === "apply")) {
        const recv = p["recv"] as { kind?: unknown; key?: { value?: unknown } } | undefined;
        const viaCallRead = recv?.kind === "dynKeyGet" && (recv.key?.value === "call" || recv.key?.value === "apply" || recv.key?.value === "bind");
        return viaCallRead ? "escapes" : "benign";
      }
      return "escapes";
    }
    return "escapes";
  }
  return "escapes";
}

/** SCRIPTC_ENGINE_WHY=1: names the IR site that links the embedded engine (stderr), so a binary that links it can be explained. */
function engineWhy(reason: string, node: Record<string, unknown> | null, up: IrUp | null): void {
  const mode = process.env["SCRIPTC_ENGINE_WHY"];
  if (mode !== "1" && mode !== "2") return;
  const label = (n: Record<string, unknown>): string => {
    const extra = [n["fn"], n["method"], n["name"], n["op"]].find((x) => typeof x === "string");
    return `${String(n["kind"])}${typeof extra === "string" ? `(${extra})` : ""}`;
  };
  const chain: string[] = [];
  let loc = node === null ? undefined : (node["loc"] as { file?: unknown; start?: unknown } | undefined);
  for (let u = up; u !== null && chain.length < 8; u = u.up) {
    chain.push(`${label(u.node)}.${u.field}`);
    if (loc === undefined) loc = u.node["loc"] as { file?: unknown; start?: unknown } | undefined;
  }
  const at = loc ? ` at ${String(loc.file)} offset ${String(loc.start)}` : "";
  const self = node === null ? "" : ` node=${label(node)}`;
  process.stderr.write(`scriptc: engine linked: ${reason}${self}${at} (inside ${chain.join(" < ")})\n`);
}

export function moduleUsesEngineFn(mod: IrModule): boolean {
  const memo = ENGINE_FN_MEMO.get(mod);
  if (memo !== undefined) return memo;
  let found = false;
  let sawConstructorCall = false;
  const ctorReads: { node: Record<string, unknown>; up: IrUp | null }[] = [];
  const localReads: { id: string; node: Record<string, unknown>; up: IrUp | null }[] = [];
  const captured = new Set<string>();
  const visit = (v: unknown, up: IrUp | null): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const item = v[i];
        if (item !== null && typeof item === "object" && !Array.isArray(item) && up !== null) {
          visit(item, { node: up.node, field: up.field, index: i, up: up.up });
        } else visit(item, up);
      }
      return;
    }
    const node = v as Record<string, unknown> & { kind?: unknown; op?: unknown; name?: unknown; fn?: unknown; method?: unknown; key?: { kind?: unknown; value?: unknown } };
    if (node.kind === "jsOp" && node.op === "globalGet" && node.name === "Function") {
      found = true;
      engineWhy("globalGet Function", node, up);
      return;
    }
    if (node.kind === "dynKeyGet" && node.key?.kind === "strLit" && node.key.value === "constructor") ctorReads.push({ node, up });
    if (node.kind === "dynInvoke" && node.method === "constructor" && !elseOfCallGuard(up, node)) sawConstructorCall = true;
    if (node.kind === "varRef" && typeof node.localId === "string") localReads.push({ id: node.localId, node, up });
    if (node.kind === "closure" && Array.isArray(node.captures)) for (const c of node.captures) if (typeof c === "string") captured.add(c);
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "type") continue;
      visit(node[key], { node, field: key, index: -1, up });
    }
  };
  visit(mod, null);
  // The Function constructor VALUE (`Object.getPrototypeOf(f).constructor`) can only run text when the program CALLS it: a
  // `proto.constructor(...)` call, or a `constructor` read whose value can reach a call (it escapes the benign consumers above, directly or
  // through the locals it is stored in). Taking the prototype and reading, testing or comparing `.constructor` never needs the engine.
  let escapes = false;
  const tainted = new Set<string>();
  const judge = (use: "benign" | "escapes" | { taint: string }, site?: { node: Record<string, unknown>; up: IrUp | null }): void => {
    if (use === "escapes") {
      if (site !== undefined) engineWhy("a constructor read escapes", site.node, site.up);
      escapes = true;
    }
    else if (use !== "benign") tainted.add(use.taint);
  };
  for (const r of ctorReads) judge(ctorCarrierUse(r.up, r.node), r);
  for (let changed = true; changed && !escapes;) {
    changed = false;
    const before = tainted.size;
    for (const r of localReads) if (tainted.has(r.id)) judge(ctorCarrierUse(r.up, r.node), r);
    if (tainted.size !== before) changed = true;
  }
  for (const id of tainted) if (captured.has(id) && !escapes) { engineWhy(`a local holding a constructor read is captured by a closure (local ${id})`, null, null); escapes = true; }
  const viaCtor = sawConstructorCall || escapes;
  if (process.env["SCRIPTC_ENGINE_WHY"] === "2" && !ENGINE_FN_MEMO.has(mod)) {
    if (found || viaCtor) process.stderr.write("scriptc: engine linked: analysis complete\n");
    else process.stderr.write("scriptc: engine NOT linked by moduleUsesEngineFn\n");
    process.exit(0);
  }
  if (viaCtor && !found) engineWhy(`Function constructor reached through getPrototypeOf (constructorCall=${sawConstructorCall}, escapes=${escapes})`, null, null);
  const result = found || viaCtor;
  ENGINE_FN_MEMO.set(mod, result);
  return result;
}

/** stream.destroyDyn on the IR: the dyn destroy unit (scr_stream_dyn.c). */
export function moduleUsesDestroyDyn(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "stream.destroyDyn") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** http.clientDestroyDyn / http.reqDestroyDyn on the IR: the dyn destroy unit (scr_http_dyn.c). */
export function moduleUsesHttpDestroyDyn(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && (node.fn === "http.clientDestroyDyn" || node.fn === "http.reqDestroyDyn")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesInspect(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("insp.") || node.fn === "stream.destroyDyn")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any net libCall — the link switch that
 * pulls scr_net.c into the binary and has the emitted main call
 * scr_net_install (cc.ts + emitter; the scr_events gating precedent).
 * Net-free programs pay zero bytes and keep their exact link line. Same
 * generic-walk shape as moduleUsesZlib. */
export function moduleUsesNet(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("net.") || node.fn.startsWith("http.") ||
         node.fn.startsWith("tls.") || node.fn.startsWith("https.") ||
         node.fn.startsWith("http2."))) {
      // http/tls/https/http2 all ride ON net: their libCalls need scr_net.c
      // linked and installed too, so the net switch answers for every
      // server-family prefix.
      found = true;
      return;
    }
    // A net-family HANDLE TYPE anywhere in the IR (a global or local whose
    // initializing statement compiled to a runtime fence still carries the
    // type): its emitted release call needs the unit linked even when no
    // libCall survived the fencing.
    if (node.kind === "netServer" || node.kind === "netSocket" ||
        node.kind === "http2Session" || node.kind === "http2Stream" ||
        node.kind === "httpReq" || node.kind === "httpRes" ||
        node.kind === "httpClientReq" || node.kind === "secureCtx") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any sym.* libCall or a symbol-kind type
 * anywhere in the IR — the link switch that pulls scr_symbol.c into the
 * binary (cc.ts; the scr_net gating precedent — no install call, the
 * Symbol.for registry initializes lazily). The TYPE check matters like
 * net's: a symbol-typed local whose initializer compiled to a runtime
 * fence still emits release calls that need the unit linked. Symbol-free
 * programs pay zero bytes and keep their exact link line. */
/** True when the program converts a function VALUE to its source text
 * (`fn.text`): the link switch for scr_fntext.c and its ScrFnText table. */
export function moduleUsesFnText(mod: IrModule): boolean {
  let found = false;
  let funcToDyn = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; name?: unknown; value?: { type?: { kind?: unknown } }; args?: { kind?: unknown; value?: { type?: { kind?: unknown } } }[] };
    // A construct site over a checked-dynamic value names a non-constructor's
    // text in its TypeError, so the text table is needed there too.
    if (node.kind === "libCall" && (node.fn === "fn.text" || node.fn === "dyn.construct" || node.fn === "dyn.reflectConstruct")) {
      found = true;
      return;
    }
    // A function thrown or rejected with: an unhandled rejection's report names the reason by its source text (Node's UnhandledPromiseRejection).
    if ((node.kind === "throw" && node.value?.type?.kind === "func") ||
        (node.kind === "intrinsic" && node.name === "promise.reject" && node.args?.[0]?.kind === "dynFrom" && node.args[0].value?.type?.kind === "func")) {
      found = true;
      return;
    }
    // A function value boxed into a dyn value: it can reach an unhandled-rejection report as an untyped reason, which names it by source text.
    if (node.kind === "dynFrom" && node.value?.type?.kind === "func") funcToDyn = true;
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod.functions);
  if (found) return true;
  // The closing rule: a program that has a promise rejection path (an async function or a created promise) AND a function that escapes to dyn
  // links the text table, so the report never meets a function it cannot name. A program without async (hello world) is unaffected.
  return funcToDyn && (moduleCreatesPromises(mod) || mod.functions.some((f) => f.async === true));
}

export function moduleUsesSymbol(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    // sym.isSym is the kind test `typeof v === "symbol"` lowers to: a program that holds no symbol is not made a symbol program by asking
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("sym.") && node.fn !== "sym.isSym") {
      found = true;
      return;
    }
    if (node.kind === "symbol") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when any weakmap-kind type appears in the IR — the link switch
 * that pulls scr_weak.c into the binary, on the scr_symbol.c precedent.
 *
 * The TYPE check is the whole test and is enough: a WeakMap value cannot
 * exist without a weakmap-typed expression somewhere (its construction, its
 * local, or its field), and every operation on one goes through a receiver
 * of that type.
 *
 * A program with no WeakMap keeps its exact link line, and that half is now
 * MEASURED rather than argued (tests/harness/size-class.ts, 2026-09-06): a
 * hello-world compiles twenty runtime units and scr_weak.o is not among
 * them, while tests/corpus/7782 compiles twenty-two and it is — 1,806 bytes
 * of .text that only a program using the feature pays.
 *
 * An earlier version of this comment also claimed scr_bytes_release stays
 * BYTE-IDENTICAL to the pre-WeakMap runtime, and that part was wrong. Only
 * the hook's INSTALLATION is gated (scr_weak_new does it); the
 * `weakkey && scr_weak_died_hook` test compiles into scr_bytes_release and
 * scr_arr_release unconditionally, and they are 96/240 bytes before and
 * 128/272 after. With the two key stamps and the hook pointer that is 104
 * bytes every binary carries. It cost the static class ZERO because it fell
 * inside padding that was already there — which is a different statement,
 * and only one of the two survives the next unit that shifts the grain. */
export function moduleUsesWeakMap(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "weakmap") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module reads `obj.constructor.name` over a vtable-hierarchy
 * instance (the class.instanceName libCall): the one reason a vtable carries
 * its class's name. Gated so every other program's vtables and literal table
 * stay byte-identical. Same walk shape as moduleUsesWeakMap. */
export function moduleUsesCtorName(mod: IrModule): boolean {
  // An Error subclass prints its CONSTRUCTOR name in util.inspect when its inherited `name` differs (Node's improveStack:
  // `[Quiet [Error]: q]`), so a module with one stamps the class name on the vtable too.
  if (mod.classes !== undefined) {
    const byName = new Map<string, IrClassDef>();
    for (const c of mod.classes) byName.set(c.name, c);
    for (const c of mod.classes) {
      for (let k: string | undefined = c.base; k !== undefined; k = byName.get(k)?.base) {
        if (RUNTIME_ERROR_CLASSES.has(k)) return true;
      }
    }
  }
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "class.instanceName") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod.functions);
  return found;
}

/** True when the module uses the WHATWG URL surface — url.* libCalls or a
 * url-kind type anywhere on the IR (a fenced statement can leave a typed
 * local whose release call still needs scr_url_release linked, the
 * moduleUsesSearchParams reason) — the link switch that pulls scr_url.c
 * into the binary.
 *
 * scr_url.c was UNCONDITIONAL until a measurement said what that cost: a
 * hello-world that has never heard of a URL links the whole parser, and
 * dropping the unit from its link set leaves it linking CLEAN at 637,952
 * bytes against 654,336 — 16,384 bytes, four win32 pages, on EVERY binary
 * in the project. The unit is also what CROSSED the static size class:
 * 68f2e12b (new URL(input, base), 145 lines into this TU) took a
 * hello-world from 645,632 to 649,216 past a 646,000 bound, and no
 * hello-world can reach a line of it.
 *
 * The gate is the moduleUsesSearchParams shape because scr_url.c is the
 * same kind of unit: pure parsing/data, no loop hooks, cross-compiles
 * everywhere. Four other units call into it (scr_http.c, scr_url_params.c,
 * scr_ws_client.c, scr_ws_global.c, plus scr_fetch.c and scr_island.c on
 * the dynamic side) — cc.ts's derived `url` closes over their gates and
 * RUNTIME_UNIT_DEPS holds the measured edges, so a missing implication is
 * a named build error and never an lld-link "undefined symbol". */
export function moduleUsesUrl(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("url.")) {
      found = true;
      return;
    }
    if (node.kind === "url") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module uses the URLSearchParams surface — sp.* libCalls,
 * the url.searchParams getter, or a searchParams-kind type anywhere on
 * the IR (a fenced statement can leave a typed local whose release call
 * still needs the unit linked) — the link switch that pulls
 * scr_url_params.c into the binary (the moduleUsesSymbol precedent: pure
 * data structure, no loop hooks, cross-compiles everywhere). sp-free
 * programs keep their exact link line. scr_url.c is itself link-gated now
 * (moduleUsesUrl); this unit calls into it, so cc.ts's derived `url`
 * closes over the searchParams gate. */
export function moduleUsesSearchParams(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("sp.") || node.fn === "url.searchParams")) {
      found = true;
      return;
    }
    if (node.kind === "searchParams") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module uses the node:querystring surface — the qs.*
 * libCalls that live in scr_qs.c (parse/stringify/unescape; qs.escape
 * emits the always-linked component encoder and deliberately does NOT
 * flip this switch) — the link switch that pulls scr_qs.c into the
 * binary (the moduleUsesSearchParams precedent: pure data transforms, no
 * loop hooks, cross-compiles everywhere). qs-free programs keep their
 * exact link line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesQs(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn === "qs.parse" || node.fn === "qs.stringify" || node.fn === "qs.unescape")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any fs.watch/watcher.* libCall — the
 * link switch that pulls scr_watch.c into the binary and has the emitted
 * main call scr_watch_install (cc.ts + emitter; the scr_net gating
 * precedent). Watch-free programs pay zero bytes and keep their exact
 * link line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesFsWatch(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("fs.watch") || node.fn.startsWith("watcher."))) {
      found = true;
      return;
    }
    // A watcher HANDLE TYPE left behind by a fenced statement still emits
    // scr_watcher_release — the unit must link.
    if (node.kind === "fsWatcher") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program holds a Date VALUE, or reads a LOCAL-TIME field: compiles
 * scr_date.c in. A LINK GATE, not a fence -- a wrong `false` is a loud
 * unresolved-symbol link error, never a wrong answer.
 *
 * TWO triggers now. The HANDLE TYPE used to be the only one, and the
 * reason given here was that "nothing constructs a Date, so there are no
 * `date.*` libCalls to look for". There is one: `date.getHours` needs the
 * host's zone table, and on win32 `localtime`/`gmtime` drag the CRT's
 * timezone machinery in with them -- 1,536 bytes on both backends, in a
 * hello-world that never mentions Date, if the function sits in the
 * always-linked TU. It lives in scr_date.c instead, so this gate has to
 * see the CALL and not only the type. (Every other Date entry point is
 * pure arithmetic over its milliseconds and stays in scr_lib.c.)
 *
 * A record field typed `Date | undefined` still emits scr_date_release,
 * and a Date[] still emits the element adapters, so the unit must link
 * for a program that merely DECLARES the shape and refuses every member
 * -- which is exactly the state zapo's voip/call/call-state.ts is in.
 * Same generic-walk shape as moduleUsesWrtc below. */
export function moduleUsesDate(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    // A Stats value carries Date members (atime, mtime, ctime, birthtime), so it
    // links the Date unit that boxes them.
    if (node.kind === "date" || node.kind === "stats") {
      found = true;
      return;
    }
    if (
      node.kind === "libCall" &&
      (node.fn === "date.getHours" || node.fn === "date.localTime" || node.fn === "date.tzOffset" || node.fn === "date.formatOpts" || node.fn === "date.formatOptsDyn" ||
        // The date-string parser (Date.parse, new Date(s).getTime()) converts a zone-less
        // date-time through the zone table, so it links the Date unit (and with it the table).
        node.fn === "date.parseGetTime")
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program holds a named stdlib handle (`opaque`: Blob, PromiseConstructor)
 * or produces the PromiseConstructor singleton: compiles scr_opaque.c in. A
 * LINK GATE, not a fence -- a wrong `false` is a loud unresolved-symbol link
 * error, never a wrong answer. A record field typed `Blob | undefined` still
 * emits scr_opaque_release, so the type alone must link the unit. */
export function moduleUsesOpaque(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "opaque" || (node.kind === "libCall" && node.fn === "opaque.promiseCtor")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program can hold the Promise constructor VALUE and so read its statics (scr_promise_static.c): the dyn.promiseCtor libCall, or a
 * getPrototypeOf over a program that boxes promises (a promise's prototype names the constructor). A LINK GATE for the unit that
 * installs the statics hook; it rides the dyn promise unit, so it is only ever selected with it. */
export function moduleUsesPromiseStatics(mod: IrModule): boolean {
  let ctor = false;
  let proto = false;
  const visit = (v: unknown): void => {
    if (ctor || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "dyn.promiseCtor") {
      ctor = true;
      return;
    }
    if (node.kind === "libCall" && node.fn === "dyn.getPrototypeOf") proto = true;
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return ctor || (proto && moduleUsesDynAsync(mod));
}

/** The program can hold a primitive-wrapper SUBCLASS instance or relink a prototype (dyn.primInit from a `class C extends String` rewrite,
 * or Object.setPrototypeOf): the runtime then compiles in the epoch bookkeeping of its wrapper cache (-DSCR_WRAP_WATCH). Every other program
 * keeps the dyn-key insertion path exactly as before. A wrong `false` is a stale cache, so this matches the two libCalls exactly. */
export function moduleUsesEmitterFork(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "emitter.fork") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program can relink a primitive-wrapper's prototype: see below. */
export function moduleUsesWrapWatch(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && (node.fn === "dyn.primInit" || node.fn === "dyn.setPrototypeOf")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program lowers Object.getOwnPropertyDescriptor over a dyn receiver (dyn.getOwnPropDesc): compiles scr_dyn_gopd.c. A LINK GATE, not a fence:
 * a wrong `false` is a loud unresolved-symbol link error, never a wrong answer. */
export function moduleUsesDynGopd(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && (node.fn === "dyn.getOwnPropDesc" || node.fn === "sym.anyGetOwnDesc")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program lowers Object.getOwnPropertyDescriptor over an UNTYPED key (sym.anyGetOwnDesc): compiles scr_dyn_gopd_any.c, which needs the symbol and
 * string-key units (RUNTIME_UNIT_DEPS; moduleUsesSymbol and moduleUsesDynGopd both hold for this libCall). A LINK GATE, not a fence. */
export function moduleUsesDynGopdAny(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "sym.anyGetOwnDesc") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program may ask util.inspect / util.format for colors: an options object that is only known at run time (anything but an inline
 * object literal) or an inline literal that names `colors`. Only then does the runtime compile its stylize paths in (-DSCR_INSP_COLORS);
 * every other program keeps the renderer exactly as it was. A wrong `false` would print uncolored text where Node colors, so the
 * test is conservative: every insp.optsPush whose argument is not a literal without a `colors` key counts. */
/** util.inspect option keys whose rendering the run-time linked-in extension (-DSCR_INSP_COLORS) carries: colors, compact (true), and the
 * rest of Node's options beyond the layout numbers. A literal naming any of them gates the extension in. */
const INSP_EXT_KEYS: ReadonlySet<string> = new Set(["colors", "compact", "showHidden", "showProxy", "getters", "customInspect", "sorted", "stylize"]);

/** True when an accessor's compiled body never touches its receiver: no read of the `this` parameter, no capture of it by a closure, no `super`. Run
 * with any receiver (the renderer passes none) it computes what Node computes with the prototype object as `this`. A body that reads a captured
 * binding of a per-evaluation class reads it through `this`, so it is NOT receiver-free here. */
export function accessorIgnoresThis(fn: IrFunction): boolean {
  const self = fn.params[0]?.localId;
  if (self === undefined) return true;
  const stack: unknown[] = [fn.body];
  while (stack.length > 0) {
    const n = stack.pop();
    if (n === null || typeof n !== "object") continue;
    if (Array.isArray(n)) {
      for (const x of n) stack.push(x);
      continue;
    }
    const o = n as { kind?: unknown; localId?: unknown; captures?: unknown };
    if (o.localId === self) return false;
    if (typeof o.kind === "string" && (o.kind.includes("super") || o.kind.includes("Super") || o.kind === "this")) return false;
    if (Array.isArray(o.captures) && o.captures.includes(self)) return false;
    for (const v of Object.values(n as Record<string, unknown>)) if (v !== null && typeof v === "object") stack.push(v);
  }
  return true;
}

const inspColorsMemo = new WeakMap<IrModule, boolean>();
export function moduleUsesInspColors(mod: IrModule): boolean {
  const memo = inspColorsMemo.get(mod);
  if (memo !== undefined) return memo;
  const r = moduleUsesInspColorsWalk(mod);
  inspColorsMemo.set(mod, r);
  return r;
}

function moduleUsesInspColorsWalk(mod: IrModule): boolean {
  let found = false;
  const plainLiteral = (a: unknown): boolean => {
    const o = a as { kind?: string; fields?: { key?: { kind?: string; value?: string } }[] } | undefined;
    return o !== undefined && o.kind === "dynObjLit" && !(o.fields ?? []).some((f) => f.key?.kind === "strLit" && typeof f.key.value === "string" && INSP_EXT_KEYS.has(f.key.value));
  };
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; callee?: unknown; args?: unknown; name?: unknown };
    // A "%o" in a string literal: util.format / console.log with it inspect with showHidden, which the extension renders.
    if (node.kind === "strLit" && typeof (node as { value?: unknown }).value === "string" && ((node as { value: string }).value).includes("%o")) {
      found = true;
      return;
    }
    // util.inspect.styles / .colors read as live tables.
    if (node.kind === "libCall" && (node.fn === "insp.styles" || node.fn === "insp.colorTable")) {
      found = true;
      return;
    }
    // The `inspect` function value a [util.inspect.custom] method receives forwards the caller's options at run time.
    if (typeof node.name === "string" && node.name.startsWith("%util.inspcustom.inspect.")) {
      found = true;
      return;
    }
    if (node.kind === "call" && typeof node.callee === "string" && Array.isArray(node.args)) {
      const opts = node.callee.startsWith("%util.inspopts.") ? node.args[1] : node.callee.startsWith("%util.fmtopts.") ? node.args[0] : undefined;
      if (node.callee.startsWith("%util.inspopts.") || node.callee.startsWith("%util.fmtopts.")) {
        if (!plainLiteral(opts)) {
          found = true;
          return;
        }
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program compares strings by the CLDR root collation (a localeCompare intrinsic, or a dyn localeCompare the String
 * extension hook runs): links scr_collate.c and its tables (moduleUsesRegex is on too: the unit uses the lre normalizer). */
export function moduleUsesCollate(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; method?: unknown };
    if ((node.kind === "strIntrinsic" || node.kind === "dynInvoke") && (node.method === "localeCompare" || node.method === "localeCompareMode")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program reaches the intrinsic-prototype / wrapper-object / builtin-function machinery (scr_dyn_proto.c): Object.getPrototypeOf,
 * Object.prototype as a value, Object(x) over a dyn, the wrapper unwrap and `Object` as a value. A LINK GATE, not a fence -- a wrong
 * `false` is a loud unresolved-symbol link error, never a wrong answer. Without it the dyn core carries none of that code. */
export function moduleUsesDynProto(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; method?: unknown; key?: { kind?: unknown; value?: unknown } };
    // A `.constructor` read or call on a dyn value: a function value's (and a builtin prototype's) constructor is the builtin Function/Object/... value
    // the prototype unit provides.
    if ((node.kind === "dynKeyGet" && node.key?.kind === "strLit" && node.key.value === "constructor") || (node.kind === "dynInvoke" && node.method === "constructor")) {
      found = true;
      return;
    }
    if (
      node.kind === "libCall" &&
      (node.fn === "dyn.getPrototypeOf" || node.fn === "dyn.objectPrototype" || node.fn === "dyn.primPrototype" || node.fn === "dyn.primInit" || node.fn === "dyn.unwrapPrimStr" || node.fn === "dyn.setPrototypeOf" || node.fn === "dyn.toObject" ||
        node.fn === "dyn.unwrapPrim" || node.fn === "dyn.objectCtor" || node.fn === "dyn.builtinCtor")
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  if (found) return true;
  // A program that takes the global String / Number / Boolean as a value boxes it as the runtime's builtin function box
  // (primitiveCtorBoxOf): the dyn function box helper calls scr_dyn_builtin_ctor_value.
  return mod.functions.some((f) => PRIMITIVE_CTOR_FN_NAMES.has(f.name));
}
const PRIMITIVE_CTOR_FN_NAMES: ReadonlySet<string> = new Set(
  ["%builtin.", "%builtin.dyn."].flatMap((p) => ["String", "Number", "Boolean"].map((n) => p + n)),
);

/** The unhandled-rejection report must name a non-scalar reason (scr_urj_reason.c, gated): the program has a promise rejection path (an async
 * function or a created promise) AND holds dyn values or typed payloads registered for conversion. A program with no dyn values reports only
 * scalar reasons, which scr_async.c prints alone. A LINK GATE, not a fence: a wrong `false` leaves the old "[object]" text. */
const urjMemo = new WeakMap<IrModule, boolean>();
export function moduleUsesUrjReason(mod: IrModule): boolean {
  const hit = urjMemo.get(mod);
  if (hit !== undefined) return hit;
  let r = false;
  if (moduleCreatesPromises(mod) || mod.functions.some((f) => f.async === true)) {
    const seen = new Set<object>();
    const visit = (v: unknown): void => {
      if (r || v === null || typeof v !== "object" || seen.has(v as object)) return;
      seen.add(v as object);
      if (Array.isArray(v)) {
        for (const item of v) visit(item);
        return;
      }
      const o = v as { kind?: unknown; type?: { kind?: unknown } };
      if (o.kind === "dynFrom" || o.type?.kind === "dyn") {
        r = true;
        return;
      }
      // A thrown typed value (a record, array, map, set, class instance or function) rides the cell typed; its throw site registers a to-dyn
      // converter the report reads through this unit.
      const tv = o.kind === "throw" ? (o as { value?: { type?: { kind?: unknown } } }).value?.type?.kind : undefined;
      if (tv === "record" || tv === "array" || tv === "map" || tv === "set" || tv === "object" || tv === "func") {
        r = true;
        return;
      }
      for (const key of Object.keys(v)) {
        if (key === "loc") continue;
        visit((v as Record<string, unknown>)[key]);
      }
    };
    visit(mod.functions);
  }
  urjMemo.set(mod, r);
  return r;
}

/** Does any catch binding of the module convert its payload to a dyn value (a `caughtToDyn` node)? Memoized. */
const caughtToDynMemo = new WeakMap<IrModule, boolean>();
export function moduleUsesCaughtToDyn(mod: IrModule): boolean {
  const hit = caughtToDynMemo.get(mod);
  if (hit !== undefined) return hit;
  let found = false;
  const seen = new Set<object>();
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object" || seen.has(v as object)) return;
    seen.add(v as object);
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "caughtToDyn") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) {
      if (key === "loc" || key === "type") continue;
      visit((v as Record<string, unknown>)[key]);
    }
  };
  visit(mod.functions);
  caughtToDynMemo.set(mod, found);
  return found;
}

/** A thrown value of type `t` rides the exception cell as a TYPED payload (a record, array, map or set the runtime cannot read by name). When the
 * module reads a catch binding untyped (`catch (e: any) { e.code }`, a rejection handler's reason) the throw site registers the type's to-dyn
 * converter (scr_exc_todyn_register) so the catch converts the payload instead of answering an empty object. True when this throw registers one. */
const throwDynMemo = new WeakMap<IrModule, { records: Map<string, IrRecordShape>; unions: Map<string, IrUnionDef> }>();
export function throwPayloadToDyn(mod: IrModule, t: IrType, errorRooted: (className: string) => boolean): boolean {
  // A class instance that is not Error-rooted (an Error-rooted one crosses as its own error encoding) is boxed by reference.
  if (t.kind === "object") {
    if (!canBoxClassIntoDyn(t.className) || errorRooted(t.className)) return false;
  } else if (t.kind !== "record" && t.kind !== "array" && t.kind !== "map" && t.kind !== "set" && t.kind !== "func") return false;
  // A catch binding read untyped, or a promise whose unhandled rejection the default report must name (Node's UnhandledPromiseRejection text).
  if (!moduleUsesCaughtToDyn(mod) && !moduleCreatesPromises(mod) && !mod.functions.some((f) => f.async === true)) return false;
  let m = throwDynMemo.get(mod);
  if (m === undefined) {
    m = { records: new Map((mod.records ?? []).map((r) => [r.id, r] as const)), unions: new Map((mod.unions ?? []).map((u) => [u.id, u] as const)) };
    throwDynMemo.set(mod, m);
  }
  const mm = m;
  return canConvertToDyn(t, (id) => mm.records.get(id), (id) => mm.unions.get(id));
}

/** The program formats a Date as text (scr_date_fmt.c plus the generated ICU
 * zone-name table, ~35 KB): a date.toString/date.format libCall, or a Date
 * crossing the checked-dynamic boundary (whose handle serves the formatters at
 * runtime). A LINK GATE, not a fence: a wrong `false` is a loud
 * unresolved-symbol link error. */
export function moduleUsesDateFmt(mod: IrModule): boolean {
  return dateGates(mod).fmt || dateGates(mod).dyn;
}

/** The program converts an ARRAY the runtime can keep a live view of
 * (number[], boolean[], string[] or a dyn-element array, reached directly or
 * through a record field, a union arm, a map value or a closure result) into a
 * dyn value: links scr_dyn_view.c, and its emitted main installs it. A program
 * that never lets such an array cross pays nothing for the view (its code,
 * which is the whole of a +1,500-byte .text growth in the regex program, stays
 * out of the link). A LINK GATE: a wrong `false` leaves the dyn copy a plain
 * snapshot, whose in-place writes refuse loudly as before the view existed. */
const dynViewMemo = new WeakMap<IrModule, boolean>();
export function moduleUsesDynView(mod: IrModule): boolean {
  const hit = dynViewMemo.get(mod);
  if (hit !== undefined) return hit;
  const r = dynViewScan(mod);
  dynViewMemo.set(mod, r);
  return r;
}

function dynViewScan(mod: IrModule): boolean {
  const records = new Map((mod.records ?? []).map((r) => [r.id, r] as const));
  const unions = new Map((mod.unions ?? []).map((u) => [u.id, u] as const));
  const memo = new Map<string, boolean>();
  const reaches = (t: IrType, depth: number): boolean => {
    if (depth > 12) return true; // deeper than any real shape: assume yes
    if (arrayTypeHasLiveView(t)) return true;
    switch (t.kind) {
      case "array":
      case "set":
        return reaches(t.kind === "array" ? t.elem : t.elem, depth + 1);
      case "map":
      case "weakmap":
        return reaches(t.value, depth + 1);
      case "func":
        return reaches(t.ret, depth + 1);
      case "record":
      case "union": {
        const id = t.kind === "record" ? t.shapeId : t.unionId;
        const hit = memo.get(id);
        if (hit !== undefined) return hit;
        memo.set(id, false); // a cycle adds nothing the first visit did not
        const parts = t.kind === "record" ? (records.get(id)?.fields ?? []).map((f) => f.type) : (unions.get(id)?.arms ?? []);
        const r = parts.some((p) => reaches(p, depth + 1));
        memo.set(id, r);
        return r;
      }
      default:
        return false;
    }
  };
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; value?: { type?: IrType } };
    if (node.kind === "dynFrom" && node.value?.type !== undefined && reaches(node.value.type, 0)) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod.functions);
  // A class instance that crosses into dyn reads its fields through the
  // member getters (emit-walkers / llvm dyn.ts), which mark a live array
  // field's copy with that field as origin: a boxable class with such a
  // field needs the view unit too.
  if (!found && moduleUsesDynClass(mod)) {
    found = (mod.classes ?? []).some((c) => c.fields.some((f) => reaches(f.type, 0)));
  }
  return found;
}

/** A Date and an `unknown` in one program: the checked-dynamic Date handle
 * (scr_date_dyn.c) and, through it, the formatters. */
export function moduleUsesDateDyn(mod: IrModule): boolean {
  return dateGates(mod).dyn;
}

/** The program reads LOCAL time (a local getter, a local setter or the
 * component constructor, getTimezoneOffset, a formatter, or a Date that
 * crosses into `unknown`): links the zone database (scr_date_tz.c plus the
 * generated scr_date_tzdb.c) instead of the one-function stub. UTC-only Date
 * programs (Date.UTC, getUTC*, toISOString, the UTC setters, setTime) pay
 * nothing for it. A LINK GATE: a wrong `false` is a loud runtime trap in the
 * stub, never a wrong answer. */
export function moduleUsesDateTz(mod: IrModule): boolean {
  return dateGates(mod).tz || dateGates(mod).dyn;
}

/** The program formats a Date with a locale/options bag (date.formatOpts) or a Date meets `unknown` (whose handle
 * serves toLocale*String with arguments): links scr_date_intl.c and the date formatter over the ICU locale data
 * (scr_dtf.c and the units it stands on). A LINK GATE, not a fence. */
export function moduleUsesDateIntl(mod: IrModule): boolean {
  return dateGates(mod).intl || dateGates(mod).dyn;
}

/** date.set ops (lower-builtins DATE_SETTERS) that are pure UTC arithmetic:
 * the setUTC* family (7..13) and setTime (14). */
function isUtcSetOp(op: unknown): boolean {
  const v = (op as { kind?: unknown; value?: unknown } | undefined);
  return v?.kind === "numLit" && typeof v.value === "number" && v.value >= 7 && v.value <= 14;
}

function dateGates(mod: IrModule): { fmt: boolean; dyn: boolean; tz: boolean; intl: boolean } {
  let fmt = false;
  let date = false;
  let dyn = false;
  let stats = false;
  let tz = false;
  let intl = false;
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "date") date = true;
    if (node.kind === "dyn") dyn = true;
    if (node.kind === "stats") stats = true;
    if (node.kind === "libCall" && (node.fn === "date.toString" || node.fn === "date.format")) {
      fmt = true;
      tz = true;
    }
    if (
      node.kind === "libCall" &&
      (node.fn === "date.getHours" || node.fn === "date.localTime" || node.fn === "date.tzOffset" || node.fn === "date.newParts")
    ) {
      tz = true;
    }
    if (node.kind === "libCall" && (node.fn === "date.formatOpts" || node.fn === "date.formatOptsDyn")) {
      intl = true;
      tz = true;
    }
    // A date string with no offset is LOCAL time: the V8 parser (scr_lib.c) converts it through the
    // zone table, which therefore links whenever the parse is reachable (date.parseGetTime).
    if (node.kind === "libCall" && node.fn === "date.parseGetTime") tz = true;
    if (node.kind === "libCall" && node.fn === "date.set" && !isUtcSetOp((node as { args?: unknown[] }).args?.[1])) tz = true;
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  // A Stats value's Date members box through the Date handle (scr_date_dyn.c),
  // so a Stats program links that unit like a Date-meets-unknown program.
  return { fmt, dyn: (date && dyn) || stats, tz, intl };
}

/** What a program asks of the ICU locale data (scr_ures.c): `langs` the languages its literal locales name (null:
 * a locale is computed, so every locale is carried), `curr` / `unit` whether currency or unit names can be read.
 * `nf` says the number formatter itself links. A LINK GATE, not a fence: a wrong `false` is a loud
 * unresolved-symbol link error or a missing-data answer for a locale the program names. */
export interface IcuUse {
  nf: boolean;
  langs: string[] | null;
  curr: boolean;
  unit: boolean;
  /** the zone-name package (Date formatting reads localized zone names, metazones and region names) */
  zone: boolean;
  /** the date formatter links: calendar, field-name and pattern data, supplemental bundles, zone rules */
  date: boolean;
}
export function moduleIcuUse(mod: IrModule): IcuUse {
  const use: IcuUse = { nf: false, langs: [], curr: false, unit: false, zone: false, date: false };
  const langs = new Set<string>();
  const addLocale = (e: unknown): void => {
    const node = e as { kind?: string; value?: unknown } | undefined;
    if (node?.kind === "strLit" && typeof node.value === "string") {
      for (const tag of node.value.split(",")) {
        const lang = tag.trim().split(/[-_]/)[0]!.toLowerCase();
        if (lang !== "") langs.add(lang);
      }
      if (node.value === "") langs.add("");
    } else use.langs = null;
  };
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; method?: unknown; methodKey?: unknown; args?: unknown[] };
    if (node.kind === "libCall" && (node.fn === "intl.numFormatDyn" || node.fn === "intl.numFormatBigDyn")) {
      use.nf = true;
      addLocale(node.args?.[1]);
      use.curr = use.unit = true;
    }
    if (node.kind === "libCall" && (node.fn === "intl.numFormat" || node.fn === "intl.numFormatBig")) {
      use.nf = true;
      addLocale(node.args?.[1]);
      const kv = node.args?.[2] as { kind?: string; elems?: { kind?: string; value?: unknown }[] } | undefined;
      if (kv?.kind === "arrayLit" && Array.isArray(kv.elems)) {
        for (let i = 0; i + 1 < kv.elems.length; i += 2) {
          const key = kv.elems[i];
          const val = kv.elems[i + 1];
          if (key?.kind !== "strLit") { use.curr = use.unit = true; continue; }
          if (key.value === "style" || key.value === "currency" || key.value === "unit") {
            if (val?.kind === "strLit" && typeof val.value === "string") {
              if (val.value === "scurrency") use.curr = true;
              else if (val.value === "sunit") use.unit = true;
              else if (key.value === "currency") use.curr = true;
              else if (key.value === "unit") use.unit = true;
            } else use.curr = use.unit = true;
          }
        }
      } else use.curr = use.unit = true;
    }
    if (node.kind === "libCall" && (node.fn === "date.formatOpts" || node.fn === "date.formatOptsDyn")) {
      use.date = use.zone = true;
      addLocale(node.args?.[2]);
    }
    if (node.kind === "dynInvoke" && (node.method === "toLocaleString" || node.methodKey !== undefined)) {
      use.nf = true;
      use.langs = null;
      use.curr = use.unit = true;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  if (moduleUsesDateDyn(mod)) {
    // a Date behind `unknown` can be asked for any locale
    use.date = use.zone = true;
    use.langs = null;
  }
  if (use.langs !== null) use.langs = [...langs].sort();
  return use;
}

/** The program holds an RTCPeerConnection or an RTCDataChannel: compiles
 * scr_wrtc.c in. A LINK GATE, not a fence -- a wrong `false` is a loud
 * unresolved-symbol link error, never a wrong answer.
 *
 * The HANDLE TYPE alone is enough, and today it is the ONLY trigger:
 * nothing constructs either handle, so there are no `rtc.*` libCalls to
 * look for. A record field typed `RTCPeerConnection | null` still emits
 * scr_rtc_peer_connection_release, and an RTCDataChannel[] still emits the
 * element adapters, so the unit must link for a program that merely
 * DECLARES the shapes and refuses every member -- which is exactly the
 * state zapo's WaSctpRelay.ts is in. Same generic-walk shape as
 * moduleUsesFsWatch above. */
export function moduleUsesWrtc(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown };
    if (node.kind === "rtcPeerConnection" || node.kind === "rtcDataChannel") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program touches fs/promises.open (moduleUsesFileHandle on the IR):
 * compiles scr_filehandle.c in. It is a LINK GATE, not a fence — a wrong
 * `false` is a loud unresolved-symbol link error, never a wrong answer.
 * It is a separate unit purely for SIZE: scr_lib.c and scr_async.c are
 * unconditionally linked and the win32/linux links carry no
 * --gc-sections, so a FileHandle section living there costs every binary
 * in the world 2 048 bytes (measured, and reverted). */
export function moduleUsesFileHandle(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn === "fsp.open" || node.fn.startsWith("fh."))) {
      found = true;
      return;
    }
    // A handle TYPE left behind by a fenced statement still emits
    // scr_fh_release — the unit must link. (The fsWatcher precedent
    // directly above; it is why that probe exists.)
    if (node.kind === "fileHandle") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program pipes a Readable INTO a ClientRequest (the
 * `http.clientPipeFrom` libCall): compiles scr_http_pipe.c in. A LINK
 * GATE, not a fence — a wrong `false` is a loud unresolved symbol, never
 * a wrong answer.
 *
 * Unlike moduleUsesFileHandle there is no TYPE to probe beside the
 * libCall, and there does not need to be: the adapter is a runtime-only
 * value that never appears in the IR, so nothing but this call can
 * reference the unit. It is gated for the reason a plain `http.request`
 * probe demonstrated — with the adapter inside scr_http.c, every http
 * program owed the linker scr_stream_pipe and five of its neighbours. */
export function moduleUsesHttpPipe(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "http.clientPipeFrom") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program converts an IncomingMessage INTO a Readable (the
 * `http.reqBodyStream` libCall): compiles scr_http_body.c in. A LINK
 * GATE, not a fence — a wrong `false` is a loud unresolved symbol, never
 * a wrong answer.
 *
 * The moduleUsesHttpPipe shape, mirrored: the adapter is a runtime-only
 * object with no IR presence of its own (the libCall answers a plain
 * %Readable), so nothing but this call can reference the unit. It is
 * gated for the reason that probe measured one direction over — with the
 * adapter inside scr_http.c, every http program would owe the linker
 * scr_stream_new_readable and five of its neighbours.
 *
 * cc.ts ORs it into the stream gate as well: a program can reach this
 * call without ever writing `new Readable`, so moduleUsesStream may
 * legitimately answer false while scr_http_body.o needs the unit's
 * symbols. The RUNTIME_UNIT_DEPS edge turns a wrong gate into a named
 * selection error instead of an lld-link undefined symbol. */
/** `for await` over a checked-dynamic value: links scr_dyn_aiter.c. */
export function moduleUsesDynAiter(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "dyn.aiterOpen") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

export function moduleUsesHttpBody(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "http.reqBodyStream") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program wires an AbortSignal into an http client request (the
 * `http.clientSignal` libCall): compiles scr_abort_http.c in, and in
 * cc.ts implies BOTH units it bridges. A LINK GATE, not a fence — a wrong
 * `false` is a loud unresolved symbol, never a wrong answer.
 *
 * Keyed on the libCall alone, the moduleUsesHttpPipe shape: there is no
 * type to probe beside it, because the seam owns no value — the signal is
 * an abortSignal (moduleUsesAbortSignal's business) and the request is an
 * httpClientReq (moduleUsesHttpServer's). */
export function moduleUsesAbortHttp(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === "http.clientSignal") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The program passes its own agent to an http client request (the
 * `http.agentLike` libCall): compiles scr_http_agentlike.c in. */
export function moduleUsesAgentLike(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && (node.fn === "http.agentLike" || node.fn === "http.clientEvents" || /^https?\.requestOpts(Cb)?$|^http\.requestAny$/.test(node.fn))) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any test.* libCall or a testCtx handle
 * type — the link switch that pulls scr_test.c into the binary and has
 * the emitted main return scr_test_exit_code() after the loop drains
 * (cc.ts + emitter; the moduleUsesDgram shape). Test-free programs pay
 * zero bytes and keep their exact link line. */
export function moduleUsesNodeTest(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("test.")) {
      found = true;
      return;
    }
    // A TestContext HANDLE TYPE left behind by a fenced statement still
    // emits a release call — the unit must link (the dgram type story).
    if (node.kind === "testCtx") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any dgram.* or dns.* libCall — the
 * link switch that pulls scr_dgram.c into the binary and has the emitted
 * main call scr_dgram_install (cc.ts + emitter; the scr_net gating
 * precedent — dns.lookup lives in the same unit, so either prefix
 * answers). Dgram-free programs pay zero bytes and keep their exact link
 * line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesDgram(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("dgram.") || node.fn.startsWith("dns."))) {
      found = true;
      return;
    }
    // A dgram HANDLE TYPE left behind by a fenced statement still emits a
    // release call — the unit must link (the moduleUsesNet type story).
    if (node.kind === "dgramSocket") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module contains any http.* libCall — the link switch
 * that pulls scr_http.c into the binary (cc.ts; moduleUsesNet already
 * answers true for these, so scr_net.c comes along). */
export function moduleUsesHttpServer(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("http.") || node.fn.startsWith("tls.") || node.fn.startsWith("https.") ||
         node.fn.startsWith("http2."))) {
      // scr_tls.c calls into scr_http.c unconditionally (the https server
      // and client are the http ones over a transport), so any tls/https
      // use pulls the http unit too.
      found = true;
      return;
    }
    // An http-family HANDLE TYPE left behind by a fenced statement still
    // emits its release call — the unit must link (the moduleUsesNet type
    // story; secureCtx rides here because scr_tls.c calls into scr_http.c).
    if (node.kind === "httpReq" || node.kind === "httpRes" ||
        node.kind === "httpClientReq" || node.kind === "secureCtx") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The legacy http2.* libCalls implemented by scr_http.c/scr_tls.c (the
 * allowHTTP1 compatibility slice) — they must NOT pull scr_http2.c, so
 * divergence-57 binaries keep their exact link line. */
const HTTP2_LEGACY_FNS = new Set([
  "http2.createSecureServer", "http2.createSecureServerSni",
  "http2.serverOnSessionError", "http2.streamNoop", "http2.streamUndefCall",
]);

/** True when the module uses the REAL h2 surface (scr_http2.c): any core
 * http2.* libCall, or an h2 handle type left behind by a fenced statement
 * (its emitted release call needs the unit — the moduleUsesNet story). */
export function moduleUsesHttp2(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        node.fn.startsWith("http2.") && !HTTP2_LEGACY_FNS.has(node.fn)) {
      found = true;
      return;
    }
    if (node.kind === "http2Session" || node.kind === "http2Stream") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** http.requestAny's last argument: false only where no call of the site can reach the https module. */
function mayDialTls(node: unknown): boolean {
  const flag = (node as { args?: { kind?: string; value?: unknown }[] }).args?.[5];
  return !(flag?.kind === "boolLit" && flag.value === false);
}

/** True when the module contains any tls.* or https.* libCall — the link
 * switch that pulls scr_tls.c and the vendored mbedTLS archive into the
 * binary (cc.ts; moduleUsesNet and moduleUsesHttpServer already answer
 * true for these, so scr_net.c and scr_http.c come along). TLS-free
 * programs keep their exact link line and never build mbedTLS. */
export function moduleUsesTls(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" &&
        (node.fn.startsWith("tls.") || node.fn.startsWith("https.") || (node.fn === "http.requestAny" && mayDialTls(v)) ||
         node.fn.startsWith("http2."))) {
      found = true;
      return;
    }
    // A secureCtx HANDLE TYPE left behind by a fenced statement still
    // emits scr_secure_ctx_release — the unit must link.
    if (node.kind === "secureCtx") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when the module takes `globalThis.WebSocket` as a value — the
 * link switch for the WebSocket client family (scr_websocket.c's frame
 * codec, scr_ws_client.c's transport, scr_ws_global.c's API-object
 * glue). It implies BOTH the socket units and TLS: the codec dials over
 * scr_net, and a WebSocket that could not reach `wss://` would not be
 * one — the native fetch bridge's stance, for the same reason. Programs
 * that never name the global keep their exact link line and never build
 * mbedTLS. */
export function moduleUsesWsGlobal(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    if ((v as { kind?: unknown }).kind === "wsCtor") {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** True when some `globalThis.WebSocket` construct signature carries an
 * init bag whose `dispatcher` this compiler DELEGATES — the link switch
 * for scr_ws_dispatch.c.
 *
 * Gated separately from moduleUsesWsGlobal on purpose: the delegation
 * drags the whole checked-dynamic object surface (an opts record, ten
 * boxed callables) into a binary, and a WebSocket program that never
 * mentions a dispatcher must not pay for it. It is the type that decides,
 * not a value — the same fact that made the refusal it replaces visible in
 * zapo's translation unit whether or not zapo ever configured a proxy. */
export function moduleUsesWsDispatch(mod: IrModule): boolean {
  const records = new Map((mod.records ?? []).map((r) => [r.id, r]));
  const unions = new Map((mod.unions ?? []).map((u) => [u.id, u]));
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; type?: IrType };
    if (node.kind === "wsCtor" && node.type !== undefined) {
      const plan = wsGlobalPlan(node.type, (id) => records.get(id), (id) => unions.get(id));
      if (plan !== null && plan.initBag !== null && plan.initBag.dispatcher !== null) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/* ── the WebSocket global's shape ─────────────────────────────────────
 *
 * `globalThis.WebSocket` is unusual among lowered globals: the value it
 * must produce is a record whose shape comes from the PROGRAM's own
 * declaration of the API (zapo writes its own `RawWebSocket` interface
 * and casts globalThis to a type carrying it — there is no lib.dom here
 * to anchor on). So the surface is matched STRUCTURALLY, and it is
 * matched in exactly one place: the frontend gate, the IR validator and
 * the C emitter all call wsGlobalPlan, and a shape it declines keeps the
 * site's existing SC2020 fence. A field this compiler cannot fill would
 * otherwise be read out of uninitialized memory.
 */

/** One `onopen`/`onmessage`/`onclose`/`onerror` slot: a union of the
 * listener function and an absent arm, the shape every browser
 * WebSocket carries. */
export interface WsGlobalHandlerPlan {
  /** "onopen" | "onmessage" | "onclose" | "onerror" */
  field: string;
  unionId: string;
  /** Arm index of the listener function. */
  fnTag: number;
  /** Arm index of the null/undefined the slot starts at. */
  absentTag: number;
  /** The listener's one parameter: the event record. */
  eventShapeId: string;
  fnType: IrType;
}

/** The event record the listeners take — a subset of WHATWG's
 * `{ code, reason, wasClean, data }`, each optionally undefined-armed. */
export interface WsGlobalEventPlan {
  shapeId: string;
  /** Field name → its slot type, and the union tags when the slot admits
   * undefined (the emitter wraps or writes the unit arm accordingly). */
  fields: { name: string; type: IrType; unionId?: string; valueTag?: number; absentTag?: number }[];
}

/** What the `protocols` argument's arms are, positionally: index i is
 * the union's tag i (or the single entry for a non-union parameter).
 *  - "absent"   undefined/null — no Sec-WebSocket-Protocol header
 *  - "string"   the value verbatim
 *  - "strArray" joined with ", " (undici's list spelling, byte-checked)
 *  - "init"     the `ws`/undici INIT BAG in the second position
 *               (`new WebSocket(url, { protocols, headers })`). Node's
 *               global WebSocket honours it -- measured against v25.9.0:
 *               the bag's `headers` go out on the upgrade request, while
 *               the same names in a THIRD argument are ignored by both
 *               runtimes. So this arm is LOWERED, not fenced, whenever
 *               wsInitBagPlan can account for every field of it.
 *  - "fence"    a shape with no WebSocket meaning, or an init bag
 *               carrying something this compiler cannot honour (a proxy
 *               `dispatcher`/`agent`). Reached only if the program
 *               actually passes one; the arm throws the deferred fence
 *               rather than silently dropping headers on the floor. */
export type WsProtocolsArm = "absent" | "string" | "strArray" | "init" | "fence";

/** One field of the init bag that this lowering cannot honour, and the
 * runtime test that says whether the program actually supplied it. A bag
 * with `dispatcher: undefined` is lowerable; the same bag with ANY other
 * dispatcher value is not, and the difference is only visible at runtime.
 *
 * There is exactly ONE such field, `dispatcher`, because it is the only
 * member of the oracle's init bag that this unit reads and cannot honour.
 * The others the oracle never reads (wsInitBagPlan). */
/** The init bag's `dispatcher`, LOWERED — the shape scriptc can hand the
 * upgrade to instead of refusing it.
 *
 * The oracle does not dial when the bag carries one: it builds undici's
 * request-options record and a ten-member handler and calls
 * `dispatcher.dispatch(opts, handler)`, and the connection reaches the
 * origin only if the dispatcher takes it there. scr_ws_dispatch.c does the
 * same, and gets the socket back through `handler.onUpgrade(status,
 * headers, socket)`.
 *
 * WHAT MAKES THIS TRACTABLE, and it is the opposite of what was recorded:
 * the socket a dispatcher hands back was priced as needing "a duplex
 * bridge from a compiled program object into ScrNetSocket -- Node-streams
 * interop". In a COMPILED program there is no such object. The only value
 * a scriptc program can produce that carries real bytes is a runtime
 * handle, and `net.connect` boxes one as SCR_DYNH_NET_SOCKET, which is an
 * ScrNetSocket the transport already pumps. There is nothing to bridge.
 *
 * The C signature of `dispatch` is proved HERE and passed down, because a
 * closure called through the wrong signature is undefined behaviour rather
 * than a diagnosable failure. Everything this cannot prove keeps the
 * refusal (WsInitRefusal): declining is the loud direction. */
export interface WsInitDispatcher {
  /** The bag field's name. `dispatcher` today; the type stays general. */
  name: string;
  /** The `undefined` arm of the bag field's union, or -1 for a MANDATORY
   * dispatcher (a slot with no absence: always delegated). */
  absentTag: number;
  /** The dispatcher record's shape, reached through the union's value
   * arm — the struct the emitters cast to for the method. */
  recShapeId: string;
  /** The method field on that record. `dispatch`. */
  method: string;
  /** SCR_WSD_CALL_REST (0) — one dyn parameter, the rest array, which is
   *  how `dispatch(...args: unknown[])` lowers (zapo's spelling);
   *  SCR_WSD_CALL_TWO (1) — two dyn parameters. */
  callKind: 0 | 1;
  /** SCR_WSD_RET_DYN (0) / _BOOL (1) / _VOID (2). */
  retKind: 0 | 1 | 2;
}

export interface WsInitRefusal {
  /** The bag field's name. `dispatcher` today; the type stays general. */
  name: string;
  /** `union`: absent only at `absentTag`, which is the `undefined` ARM
   *    specifically -- not merely a unit arm, since a `null` dispatcher
   *    throws in Node rather than falling back to a direct dial.
   *  `dyn`: absent only when the value IS `undefined`. NOT a truthiness
   *    test: `null`/`0`/`false`/`''`/`NaN` are all errors in the oracle,
   *    and a truthiness test would dial direct on every one of them. */
  kind: "union" | "dyn";
  absentTag?: number;
}

/** The init bag, when scriptc can build the dial from it. Every field of
 * the bag record is accounted for: `protocols` and `headers` are LOWERED,
 * anything else must be provably absent at runtime (WsInitRefusal) or the
 * deferred fence fires -- an unaccounted field would otherwise be dropped
 * in silence, which is the failure this plan exists to prevent. */
export interface WsInitBagPlan {
  /** The bag record's shape. */
  shapeId: string;
  /** Which arm of the `protocols` parameter union the bag is. */
  tag: number;
  /** The bag's own `protocols`, planned exactly like the top-level one. */
  protocols: { type: IrType; unionId?: string; arms: readonly WsProtocolsArm[] } | null;
  /** The bag's `headers`: a string-keyed record with NO declared fields,
   * so every entry lives in the overflow map the runtime flattens. */
  headers: { unionId: string; valueTag: number; absentTag: number; recShapeId: string } | null;
  /** Fields with no lowering, tested at runtime. */
  refuseIfPresent: readonly WsInitRefusal[];
  /** `dispatcher`, when its shape can be handed the upgrade. Mutually
   * exclusive with a `dispatcher` entry in `refuseIfPresent`. */
  dispatcher: WsInitDispatcher | null;
}

export interface WsGlobalPlan {
  /** The API record. */
  shapeId: string;
  /** The construct signature's parameters, after the url. */
  protocolsParam: IrType | undefined;
  /** Per-arm handling of `protocols`; empty when the signature has none. */
  protocolsArms: readonly WsProtocolsArm[];
  /** The plan for the "init" arm, when there is one. */
  initBag: WsInitBagPlan | null;
  /** Arity of the construct signature (1..3). Anything past `protocols`
   * is IGNORED, exactly as a browser's WebSocket ignores it. */
  arity: number;
  handlers: WsGlobalHandlerPlan[];
  event: WsGlobalEventPlan;
  /** send's single parameter. */
  sendParam: IrType;
  /** Its arms, tag-indexed (one entry for a non-union parameter): each
   * is a string (text frame) or bytes (binary frame). */
  sendArms: readonly IrType[];
  /** close's parameters, in order (0..2 of them). */
  closeParams: readonly IrType[];
  /** Per close parameter, the union tags when it is the `T | undefined`
   * spelling — null for a bare parameter the caller always supplies. */
  closeArms: readonly ({ valueTag: number; absentTag: number } | null)[];
}

/** The undefined/null arm index of a two-armed union, or null when the
 * union is not `T | undefined` / `T | null` in the expected direction. */
function wsUnitArm(arms: readonly IrType[]): { valueTag: number; absentTag: number } | null {
  if (arms.length !== 2) return null;
  const unit = (t: IrType): boolean => t.kind === "undefinedT" || t.kind === "nullT";
  if (unit(arms[0]!) && !unit(arms[1]!)) return { valueTag: 1, absentTag: 0 };
  if (unit(arms[1]!) && !unit(arms[0]!)) return { valueTag: 0, absentTag: 1 };
  return null;
}

/** `T` or `T | undefined`, answering the arm layout when it is the
 * union spelling. */
function wsOptional(
  t: IrType,
  want: (a: IrType) => boolean,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): { unionId?: string; valueTag?: number; absentTag?: number } | null {
  if (want(t)) return {};
  if (t.kind !== "union") return null;
  const def = getUnion(t.unionId);
  if (!def) return null;
  const layout = wsUnitArm(def.arms);
  if (!layout || !want(def.arms[layout.valueTag]!)) return null;
  return { unionId: t.unionId, ...layout };
}

/** The init bag's plan, or null when the bag carries something with no
 * lowering. `protoArm` is the caller's arm classifier, reused so the
 * bag's `protocols` is read by exactly the same rules as the top-level
 * one -- two spellings of the same argument must not diverge. */
function wsInitBagPlan(
  a: IrType,
  tag: number,
  protoArm: (x: IrType) => WsProtocolsArm,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): WsInitBagPlan | null {
  if (a.kind !== "record") return null;
  const shape = getRecord(a.shapeId);
  if (!shape || shape.tuple || shape.indexValue !== undefined || shapeHasAccessorSlots(shape)) {
    return null;
  }
  let protocols: WsInitBagPlan["protocols"] = null;
  let headers: WsInitBagPlan["headers"] = null;
  const refuseIfPresent: WsInitRefusal[] = [];
  let dispatcher: WsInitDispatcher | null = null;
  let sawDispatcher = false;
  for (const f of shape.fields) {
    if (f.name === "protocols") {
      let arms: WsProtocolsArm[];
      let unionId: string | undefined;
      if (f.type.kind === "union") {
        const def = getUnion(f.type.unionId);
        if (!def) return null;
        arms = def.arms.map(protoArm);
        unionId = f.type.unionId;
      } else {
        arms = [protoArm(f.type)];
      }
      // A bag whose own `protocols` is another bag is not a shape this
      // unit can unfold, and nesting it would hide the same defect one
      // level down.
      if (arms.some((k) => k !== "absent" && k !== "string" && k !== "strArray")) return null;
      protocols = unionId === undefined ? { type: f.type, arms } : { type: f.type, unionId, arms };
      continue;
    }
    if (f.name === "headers") {
      if (f.type.kind !== "union") return null;
      const def = getUnion(f.type.unionId);
      if (!def) return null;
      const layout = wsUnitArm(def.arms);
      if (!layout) return null;
      const rec = def.arms[layout.valueTag]!;
      if (rec.kind !== "record") return null;
      const rshape = getRecord(rec.shapeId);
      // `Record<string, string>` and nothing else: every entry lives in
      // the overflow map, which is the only thing the runtime block
      // builder can walk. A shape with declared fields would lose them.
      if (!rshape || rshape.tuple || rshape.fields.length !== 0) return null;
      if (rshape.indexValue === undefined || rshape.indexValue.kind !== "string") return null;
      headers = {
        unionId: f.type.unionId,
        valueTag: layout.valueTag,
        absentTag: layout.absentTag,
        recShapeId: rec.shapeId,
      };
      continue;
    }
    // EVERY OTHER MEMBER IS IGNORED, because the ORACLE ignores it.
    //
    // MEASURED against Node v25.9.0 (tests/harness/ws-init-bag.test.ts
    // re-runs the probe on every gate): the global WebSocket's init bag is
    // a WebIDL dictionary with exactly three members, and a bag built out
    // of getters records reads of `protocols`, `headers` and `dispatcher`
    // AND OF NOTHING ELSE. `agent`, `origin`, `ca`, `rejectUnauthorized`,
    // `followRedirects`, `perMessageDeflate`, `handshakeTimeout`,
    // `localAddress`, `servername` are never so much as READ: the upgrade
    // request a bag carrying a LIVE `agent` sends is byte-equal to the one
    // the same bag without it sends, and the agent's `addRequest` is never
    // called.
    //
    // So refusing on a live `agent` was never a safety net -- it was a
    // divergence from the oracle, and in the direction that costs a whole
    // program: scriptc refused what Node runs, and what Node runs by
    // connecting DIRECT. Those names are the `ws` PACKAGE's options, and
    // the `ws` package is not what this bag reaches; a program that means
    // them passes the third argument, which both runtimes drop on the
    // floor (the "init" note above).
    if (f.name !== "dispatcher") continue;
    // `dispatcher` the oracle HONOURS: it hands the entire upgrade to
    // `dispatcher.dispatch(opts, handler)` and the connection never
    // reaches the origin. There is no lowering for that, so the bag has to
    // be provably WITHOUT one -- and "without" means `undefined`, nothing
    // else. undici asserts the dispatcher truthy AFTER the dictionary
    // default fills it in, so `null`, `0`, `false`, `''` and `NaN` all
    // THROW rather than falling back to a direct dial (all five measured).
    // A truthiness test here let every one of them through to a silent
    // direct connection: precisely the wrong-answer-for-a-refusal trade
    // this fence exists to prevent.
    sawDispatcher = true;
    if (f.type.kind === "undefinedT") continue; // no dispatcher possible: nothing to refuse
    if (f.type.kind === "dyn") {
      // A `dispatcher: unknown` carries no proof that it HAS a `dispatch`,
      // let alone what signature. Delegating through a guess is the one
      // thing worse than refusing.
      refuseIfPresent.push({ name: f.name, kind: "dyn" });
      continue;
    }
    if (f.type.kind === "union") {
      const def = getUnion(f.type.unionId);
      if (!def) return null;
      // Specifically the `undefined` arm. A `Dispatcher | null` slot has no
      // way to spell an absence the oracle accepts, so decline the bag and
      // leave the site its unconditional fence rather than dial on null.
      const undefTag = def.arms.findIndex((x) => x.kind === "undefinedT");
      if (undefTag < 0) return null;
      if (def.arms.length === 2) {
        const d = wsDispatcherPlan(f.name, def.arms[1 - undefTag]!, undefTag, getRecord);
        if (d !== null) {
          dispatcher = d;
          continue;
        }
      }
      refuseIfPresent.push({ name: f.name, kind: "union", absentTag: undefTag });
      continue;
    }
    {
      // A MANDATORY dispatcher: never absent, so the delegation is
      // unconditional. Before scr_ws_dispatch.c this had to decline the
      // whole bag, because a slot with no absence had no lowerable state.
      const d = wsDispatcherPlan(f.name, f.type, -1, getRecord);
      if (d === null) return null;
      dispatcher = d;
    }
  }
  // The record still has to LOOK like a WebSocketInit: a `protocols` union
  // arm that is some unrelated record must keep the site's fence rather
  // than be dialled as a bag whose every member happened to be one this
  // unit ignores.
  if (protocols === null && headers === null && !sawDispatcher) return null;
  return { shapeId: a.shapeId, tag, protocols, headers, refuseIfPresent, dispatcher };
}

/** The dispatcher VALUE's shape: a record carrying a `dispatch` this
 * compiler can call, or null (which leaves the refusal standing).
 *
 * The two spellings accepted are the two that exist in the wild and the
 * two whose C signature is unambiguous:
 *
 *     dispatch(...args: readonly unknown[]): unknown   // zapo's, and
 *                                                      // undici's own
 *     dispatch(opts: unknown, handler: unknown): boolean
 *
 * A rest parameter lowers to ONE dyn holding the argument array; two
 * declared parameters lower to two dyns. Both were read off the emitted C
 * rather than inferred, because getting this wrong is a call through a
 * mismatched signature, which no diagnostic can catch.
 *
 * Anything narrower than `unknown` in a parameter is DECLINED rather than
 * coerced: `opts` and the handler are dyn objects this runtime builds, and
 * a program that declared a record parameter would be handed a value of a
 * shape it never had. */
function wsDispatcherPlan(
  name: string,
  value: IrType,
  absentTag: number,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
): WsInitDispatcher | null {
  const call = dispatcherCallPlan(value, getRecord);
  if (call === null || value.kind !== "record") return null;
  return {
    name,
    absentTag,
    recShapeId: value.shapeId,
    method: "dispatch",
    callKind: call.callKind,
    retKind: call.retKind,
  };
}

/** The C SIGNATURE of a program's `dispatch`, proved rather than guessed.
 *
 * Shared by the WebSocket init bag (wsDispatcherPlan) and by fetch's
 * `RequestInit.dispatcher` (lower-fetch.ts), because it is the same undici
 * dispatcher record in both places — zapo's is literally the one
 * `WaProxyDispatcher` interface, reached from `WaSocketConfig.dispatcher`
 * on one path and from `toProxyDispatcher(options.proxy)` on the other.
 * Two copies of this proof would be two chances for one of them to accept
 * a shape the runtime calls through the wrong C signature, which is
 * undefined behaviour rather than a diagnosable failure.
 *
 * Anything narrower than `unknown` in a parameter is DECLINED rather than
 * coerced: `opts` and the handler are dyn objects the runtime builds, and
 * a program that declared a record parameter would be handed a value of a
 * shape it never had. Null keeps the caller's refusal — declining is the
 * loud direction. */
export function dispatcherCallPlan(
  value: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
): { callKind: 0 | 1; retKind: 0 | 1 | 2 } | null {
  if (value.kind !== "record") return null;
  const shape = getRecord(value.shapeId);
  if (!shape || shape.tuple || shape.indexValue !== undefined || shapeHasAccessorSlots(shape)) {
    return null;
  }
  const f = shape.fields.find((x) => x.name === "dispatch");
  if (f === undefined || f.type.kind !== "func") return null;
  const fn = f.type;
  let callKind: 0 | 1;
  // The island rest ABI packs into a JSValue, and the UNSPELLED dyn rest
  // (`rest`) is a slot no direct call fills — both are different calls
  // entirely from the one these units build arguments for.
  if (fn.rest === true || fn.restAbi !== undefined) return null;
  if (fn.restIn === true) {
    if (fn.params.length !== 1 || fn.params[0]!.kind !== "dyn") return null;
    callKind = 0;
  } else {
    if (fn.params.length !== 2) return null;
    if (fn.params[0]!.kind !== "dyn" || fn.params[1]!.kind !== "dyn") return null;
    callKind = 1;
  }
  const retKind: 0 | 1 | 2 | null =
    fn.ret.kind === "dyn"
      ? 0
      : fn.ret.kind === "bool"
        ? 1
        : fn.ret.kind === "void" || fn.ret.kind === "undefinedT"
          ? 2
          : null;
  if (retKind === null) return null;
  return { callKind, retKind };
}

/** The WS deferred refusal's text, TAGGED. Both backends build the same
 * two messages and must build them byte for byte alike, so the tagging
 * lives here rather than twice.
 *
 * WHY IT MATTERS: these are the only refusals a scriptc BACKEND raises on
 * its own. They have no diagnostic and no source location, so until the
 * lowering started donating the `globalThis.WebSocket` read's site they
 * carried a code and no `[SCxxxx at file:line]` — which made them
 * invisible to every bracket-keyed instrument this project owns. In zapo's
 * TU they were BOTH of the untagged rows (`agent` and `dispatcher`), and
 * only scripts/tu-census.mjs, which classifies by host, could see them.
 *
 * The site named is the READ that interned this wrapper, not the `new`
 * that will refuse: one wrapper serves every construct through the same
 * closure value, so there is no per-construct code to anchor to. It is the
 * one real source location on the path, and it is in the function that
 * builds the bag.
 */
export function wsRefusalText(msg: string, site: string | undefined): string {
  return site === undefined ? msg : `${msg} [SC2020 at ${site}]`;
}

/** The code every REPRESENTABILITY STRAND TRAP carries.
 *
 * A strand trap is the statement the lowering plants where a value flowed
 * into a slot, a union arm, a class or a function signature that cannot
 * hold it. The construct COMPILED; what the trap reports is a state the
 * program reached, so — exactly like SC9003's keyed-read-miss throw (a
 * catchable TypeError since 2026-10-19, the same answer this code gives
 * the identical "no sound value" question) — the code belongs to the
 * SC9xxx family and has no FENCE_CODES registry entry: it is not a
 * surface the compiler declined at compile time.
 *
 * WHY IT EXISTS AT ALL. Every one of these was `throw new TypeError(msg)`
 * built out of `error.new` + `scr_throw_obj`. In the emitted TU that is
 * byte-for-byte a USER's `throw new TypeError(...)`, so:
 *   - scripts/tu-census.mjs counted it under "the program's own throw",
 *     a category it explicitly never counts as a compiler failure, and
 *     exited 0 reporting zero refusals;
 *   - SCRIPTC_TRAP_TRACE could not see it either, because its only hook
 *     (scr_trap_trace_note) is called from scr_throw_error_msg_code and
 *     nowhere else.
 * A refusal no instrument can see is a refusal that cannot be counted, and
 * every "N refusals left" number this project has quoted was produced by
 * an instrument with this hole in it.
 *
 * The class stays TypeError (errKind "type") so no program that catches
 * one observes a different error; what changes is that the throw now
 * carries a code. */
export const STRAND_TRAP_CODE = "SC9004";

/** The REQUIRED-ABSENT READ trap's code (IrRecordShape.reqabsent): a read
 * of a required field whose own-key bit is clear on this instance, i.e. a
 * key the value genuinely does not have and whose type has no `undefined`
 * to hand back. Coded for the same reason SC9004 is - an uncoded throw is
 * a refusal no instrument can count - and TypeError for the same reason
 * too: it is the error JavaScript itself produces one step later, when the
 * `undefined` it would have returned is used.
 *
 * A program that never reads an absent key never sees it. zapo's
 * AB_PROP_CONFIGS is the motivating case and fills all 1,900 before the
 * value escapes, so the trap is emitted and never taken. */
export const ABSENT_KEY_TRAP_CODE = "SC9005";

/** `throw new TypeError(message)` as a CODED fence — the one constructor
 * for a representability strand trap, so no site can reintroduce the
 * uncoded spelling by copying its neighbour. */
export function strandTrap(message: string, loc: SrcLoc): IrStmt {
  return { kind: "runtimeFence", code: STRAND_TRAP_CODE, message, errKind: "type", loc };
}

/** Structural proof that `t` is the WebSocket global's construct
 * signature over a record this compiler can BUILD — every field
 * accounted for, every callback's event record fillable. Null means
 * "not the surface", and every caller must then leave the site fenced.
 *
 * The rules are deliberately tight. A record with one extra field would
 * leave that field unwritten (scr_cyc_alloc does not zero), and a
 * listener whose event carries something this unit cannot produce would
 * hand the program a value it never had. */
export function wsGlobalPlan(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): WsGlobalPlan | null {
  if (t.kind !== "func" || t.params.length < 1 || t.params.length > 3) return null;
  if (t.params[0]!.kind !== "string") return null;
  if (t.ret.kind !== "record") return null;
  const shape = getRecord(t.ret.shapeId);
  if (!shape || shape.tuple || shape.indexValue !== undefined || shapeHasAccessorSlots(shape)) {
    return null;
  }
  const names = shape.fields.map((f) => f.name).join(",");
  if (names !== "binaryType,close,onclose,onerror,onmessage,onopen,readyState,send") return null;
  const fieldT = (n: string): IrType => shape.fields.find((f) => f.name === n)!.type;
  if (fieldT("binaryType").kind !== "string") return null;
  if (fieldT("readyState").kind !== "f64") return null;

  // send(data): one parameter, and every arm of it something the wire
  // can carry — a string (text frame) or u8/ArrayBuffer bytes (binary).
  const sendT = fieldT("send");
  if (sendT.kind !== "func" || sendT.ret.kind !== "void" || sendT.params.length !== 1) return null;
  const sendable = (a: IrType): boolean =>
    a.kind === "string" || (a.kind === "bytes" && (a.elem === "u8" || a.elem === "buf"));
  const sendParam = sendT.params[0]!;
  let sendArms: IrType[];
  if (sendParam.kind === "union") {
    const def = getUnion(sendParam.unionId);
    if (!def || !def.arms.every(sendable)) return null;
    sendArms = [...def.arms];
  } else if (!sendable(sendParam)) {
    return null;
  } else {
    sendArms = [sendParam];
  }

  // close(code?, reason?): a number and a string, either bare or
  // undefined-armed. More than two parameters is not this API.
  const closeT = fieldT("close");
  if (closeT.kind !== "func" || closeT.ret.kind !== "void" || closeT.params.length > 2) return null;
  const closeWants: ((a: IrType) => boolean)[] = [
    (a) => a.kind === "f64",
    (a) => a.kind === "string",
  ];
  const closeArms: ({ valueTag: number; absentTag: number } | null)[] = [];
  for (let i = 0; i < closeT.params.length; i++) {
    const opt = wsOptional(closeT.params[i]!, closeWants[i]!, getUnion);
    if (opt === null) return null;
    closeArms.push(
      opt.valueTag === undefined ? null : { valueTag: opt.valueTag, absentTag: opt.absentTag! },
    );
  }

  // The four listener slots, and the ONE event record they share.
  const handlers: WsGlobalHandlerPlan[] = [];
  let eventShapeId: string | null = null;
  for (const field of ["onclose", "onerror", "onmessage", "onopen"]) {
    const ht = fieldT(field);
    if (ht.kind !== "union") return null;
    const def = getUnion(ht.unionId);
    if (!def) return null;
    const layout = wsUnitArm(def.arms);
    if (!layout) return null;
    const fnType = def.arms[layout.valueTag]!;
    if (fnType.kind !== "func" || fnType.ret.kind !== "void" || fnType.params.length !== 1) {
      return null;
    }
    const evT = fnType.params[0]!;
    if (evT.kind !== "record") return null;
    if (eventShapeId !== null && eventShapeId !== evT.shapeId) return null;
    eventShapeId = evT.shapeId;
    handlers.push({
      field,
      unionId: ht.unionId,
      fnTag: layout.valueTag,
      absentTag: layout.absentTag,
      eventShapeId: evT.shapeId,
      fnType,
    });
  }
  if (eventShapeId === null) return null;
  const evShape = getRecord(eventShapeId);
  if (!evShape || evShape.tuple || evShape.indexValue !== undefined || shapeHasAccessorSlots(evShape)) {
    return null;
  }
  const evWants: Record<string, (a: IrType) => boolean> = {
    code: (a) => a.kind === "f64",
    reason: (a) => a.kind === "string",
    wasClean: (a) => a.kind === "bool",
    // `data: unknown` — the checked-dynamic slot. A frame becomes a
    // string or an ArrayBuffer there, chosen by binaryType at delivery.
    data: (a) => a.kind === "dyn",
  };
  const eventFields: WsGlobalEventPlan["fields"] = [];
  for (const f of evShape.fields) {
    const want = evWants[f.name];
    if (!want) return null; // a field this unit cannot fill
    const opt = wsOptional(f.type, want, getUnion);
    if (opt === null) return null;
    // code/reason/wasClean exist only on a CLOSE event. A shape that
    // declares one of them non-optional has nowhere to put "absent",
    // and inventing a 0 / "" / false on an open or message event would
    // be a value the program never had — decline the whole surface.
    if (f.name !== "data" && opt.unionId === undefined) return null;
    eventFields.push({ name: f.name, type: f.type, ...opt });
  }

  // `protocols`, arm by arm. A union of arms is the ordinary spelling;
  // a bare type is the one-entry case.
  const protoArm = (a: IrType): WsProtocolsArm =>
    a.kind === "undefinedT" || a.kind === "nullT"
      ? "absent"
      : a.kind === "string"
        ? "string"
        : a.kind === "array" && a.elem.kind === "string"
          ? "strArray"
          : "fence";
  const protocolsParam = t.params[1];
  let protocolsArms: WsProtocolsArm[] = [];
  let protocolsArmTypes: readonly IrType[] = [];
  if (protocolsParam !== undefined) {
    if (protocolsParam.kind === "union") {
      const def = getUnion(protocolsParam.unionId);
      if (!def) return null;
      protocolsArms = def.arms.map(protoArm);
      protocolsArmTypes = def.arms;
    } else {
      protocolsArms = [protoArm(protocolsParam)];
      protocolsArmTypes = [protocolsParam];
    }
  }

  // A fenced arm gets one more look: the `ws`/undici init bag in the
  // SECOND position is a real overload that Node honours (measured), so
  // a bag this unit can account for is LOWERED. Exactly one may be:
  // two record arms would make the dial's headers depend on which one
  // the checker happened to order first.
  let initBag: WsInitBagPlan | null = null;
  const fenced = protocolsArms.map((k, i) => (k === "fence" ? i : -1)).filter((i) => i >= 0);
  if (fenced.length === 1) {
    const tag = fenced[0]!;
    const planned = wsInitBagPlan(protocolsArmTypes[tag]!, tag, protoArm, getRecord, getUnion);
    if (planned !== null) {
      initBag = planned;
      protocolsArms = protocolsArms.map((k, i) => (i === tag ? "init" : k));
    }
  }

  return {
    shapeId: t.ret.shapeId,
    protocolsParam,
    protocolsArms,
    initBag,
    arity: t.params.length,
    handlers,
    event: { shapeId: eventShapeId, fields: eventFields },
    sendParam,
    sendArms,
    closeParams: closeT.params,
    closeArms,
  };
}

/** True when the module contains any tlsca.* libCall — the link switch
 * for scr_tls_ca.c, the CA-store introspection unit (getCACertificates /
 * rootCertificates / setDefaultCACertificates). Deliberately SEPARATE
 * from moduleUsesTls: the unit is plain PEM-block bookkeeping, so a
 * program that only inspects the CA store never pulls mbedTLS. cc.ts
 * also compiles the unit whenever TLS itself links — scr_tls.c consults
 * the unit's default-set override for its trust anchors. */
export function moduleUsesTlsCa(mod: IrModule): boolean {
  let found = false;
  const visit = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string" && node.fn.startsWith("tlsca.")) {
      found = true;
      return;
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/* ── library mode's async_free gate ──────────────────────────────────────
 * v1 library mode REQUIRES an async_free module graph (ratified): no async
 * functions, no generators, no timers, no event-loop or ambient-process
 * surface anywhere the entry reaches — a static fact of the graph, never a
 * runtime observation. The detector below answers "what does this graph
 * reach that a library artifact cannot link?", first offender with its source anchor;
 * the structural consequence (scr_async.c / scr_child.c and every
 * loop-hooked unit never join a library link) is safe exactly because this
 * refusal ran first. */

/** libCall families a v1 library artifact refuses, with the surface name the SC4005
 * teaching uses. Prefix match over IrLibFn spellings. */
const LIB_MODE_REFUSED_PREFIXES: readonly [string, string][] = [
  // fs.exists is the one CALLBACK-async fs op with a real implementation:
  // its fire rides the timer queue (scr_bytes_io.c), which library links
  // exclude — refuse the surface like the rest of the event-loop family.
  ["fs.existsChk", "the async fs callback surface (fs.exists)"],
  ["fs.readFileCb", "the async fs callback surface (fs.readFile)"],
  ["fs.writeFileCb", "the async fs callback surface (fs.writeFile)"],
  ["fs.writeFileOpts", "writeFileSync/appendFileSync with options"],
  ["fsp.writeFileOpts", "fs/promises writeFile/appendFile with options"],
  ["fs.appendFileCb", "the async fs callback surface (fs.appendFile)"],
  ["fs.mkdirCb", "the async fs callback surface (fs.mkdir)"],
  ["fs.unlinkCb", "the async fs callback surface (fs.unlink)"],
  ["fs.renameCb", "the async fs callback surface (fs.rename)"],
  ["fs.statCb", "the async fs callback surface (fs.stat)"],
  ["fs.mkdtempCb", "the async fs callback surface (fs.mkdtemp)"],
  ["fs.readdirCb", "the async fs callback surface (fs.readdir)"],
  ["fs.readdirDyn", "fs.readdirSync over the checked-dynamic option forms"],
  ["fsp.readdirDyn", "fs/promises.readdir over the checked-dynamic option forms"],
  ["fs.readCb", "the async fs callback surface (fs.read)"],
  ["fs.lchmodCb", "the async fs callback surface (fs.lchmod)"],
  ["fs.openCb", "the async fs callback surface (fs.open)"],
  ["fs.closeCb", "the async fs callback surface (fs.close)"],
  ["fs.writeCb", "the async fs callback surface (fs.write)"],
  ["fs.chmodCb", "the async fs callback surface (fs.chmod)"],
  // randomFill's callback rides the check phase (scr_random_fill.c), which
  // library links exclude with the rest of the loop — refuse the surface
  // by name instead of owing the embedder scr_set_immediate.
  ["crypto.randomFillDeferred", "the async crypto callback surface (crypto.randomFill)"],
  ["timers.", "the timers surface (setTimeout family)"],
  ["tp.", "the timers/promises surface"],
  ["cp.", "the child_process surface"],
  ["child.", "the child_process surface"],
  ["spawnRes.", "the child_process surface"],
  ["process.on", "process signal/exit listeners"],
  ["process.off", "process signal/exit listeners"],
  ["stdin.", "the stdin event surface"],
  ["rl.", "the node:readline surface"],
  ["net.", "the node:net surface"],
  ["http.", "the node:http surface"],
  ["https.", "the node:https surface"],
  ["http2.", "the node:http2 surface"],
  ["h2.", "the node:http2 surface"],
  ["dgram.", "the node:dgram surface"],
  ["dns.", "the node:dns surface"],
  ["tls.", "the node:tls surface"],
  ["fs.watch", "fs.watch"],
  ["watcher.", "fs.watch"],
  ["test.", "the node:test surface"],
  ["readable.", "the node:stream surface"],
  ["writable.", "the node:stream surface"],
  ["duplex.", "the node:stream surface"],
  ["transform.", "the node:stream surface"],
  ["passthrough.", "the node:stream surface"],
  ["stream.", "the node:stream surface"],
  ["als.", "AsyncLocalStorage"],
  ["urj.", "unhandled-rejection tracking"],
  ["dc.", "the diagnostics_channel surface"],
  // NOT the whole "dyn." family: the checked-dynamic tree (ScrDyn) is
  // static-tier surface hosted by always-linked units; only the two
  // property definers drag the prototype-dispatch unit
  // (scr_dyn_invoke.c → scr_async_dyn.c).
  ["dyn.defineProps", "checked-dynamic prototype dispatch"],
  ["dyn.defineProp", "checked-dynamic prototype dispatch"],
  ["dyn.captureStack", "checked-dynamic prototype dispatch"],
  ["dyn.reflectDefine", "checked-dynamic prototype dispatch"],
  ["dyn.reflectSet", "checked-dynamic prototype dispatch"],
  ["dyn.reflectApply", "checked-dynamic prototype dispatch"],
  ["dyn.reflectConstruct", "checked-dynamic prototype dispatch"],
  ["dyn.reflectDelete", "checked-dynamic prototype dispatch"],
  ["dyn.proxyNew", "checked-dynamic prototype dispatch"],
  ["dyn.proxyRevocable", "checked-dynamic prototype dispatch"],
  ["cls.props", "checked-dynamic prototype dispatch"],
  ["dyn.objCreateDescs", "checked-dynamic prototype dispatch"],
  ["dyn.objCreateNullDescs", "checked-dynamic prototype dispatch"],
];

/** Value/type kinds whose mere presence means an excluded unit's code (or
 * a fiber) would have to link. */
const LIB_MODE_REFUSED_KINDS: ReadonlyMap<string, string> = new Map([
  ["promise", "promise values"],
  ["generator", "generator values"],
  ["awaitExpr", "await"],
  ["awaitUnionExpr", "await"],
  ["yieldExpr", "yield"],
  ["child", "the child_process surface"],
  ["spawnRes", "the child_process surface"],
  ["childStream", "the child_process surface"],
  ["netServer", "the node:net surface"],
  ["netSocket", "the node:net surface"],
  ["http2Session", "the node:http2 surface"],
  ["http2Stream", "the node:http2 surface"],
  ["dgramSocket", "the node:dgram surface"],
  ["fsWatcher", "fs.watch"],
  ["sqliteDb", "the better-sqlite3 surface"],
  ["sqliteStmt", "the better-sqlite3 surface"],
  ["testCtx", "the node:test surface"],
  ["httpReq", "the node:http surface"],
  ["httpRes", "the node:http surface"],
  ["httpClientReq", "the node:http surface"],
  ["secureCtx", "the node:tls surface"],
  ["abortSignal", "the AbortSignal surface"],
  ["abortController", "the AbortSignal surface"],
  ["event", "the Event surface"],
  ["response", "the fetch surface"],
  ["headers", "the fetch surface"],
  ["requestInit", "the fetch surface"],
  ["request", "the fetch surface"],
  ["webStream", "the fetch surface"],
  ["webReader", "the fetch surface"],
  ["date", "Date values"],
  ["opaque", "named standard-library handles (Blob, PromiseConstructor)"],
  ["rtcPeerConnection", "the WebRTC data-channel surface"],
  ["rtcDataChannel", "the WebRTC data-channel surface"],
  ["dynInvoke", "checked-dynamic prototype dispatch"],
]);

/** First async/event-loop/ambient-process surface the module graph
 * reaches, or null when the graph is async_free (the v1 library requirement).
 * The generic-walk shape of moduleUsesRegex, tracking the nearest
 * enclosing `loc` so the refusal anchors at the reaching construct; the
 * coarse moduleUses* predicates are the safety net behind the fine-grained
 * table (a surface reached only through a spelling the table misses still
 * refuses, anchored at the entry). */
export function moduleLibAsyncSurface(mod: IrModule): { surface: string; loc: SrcLoc } | null {
  for (const fn of mod.functions) {
    if (fn.async === true) return { surface: `an async function ('${fn.name.replace(/^%/, "")}')`, loc: fn.loc };
    if (fn.generator !== undefined) {
      return { surface: `a generator function ('${fn.name.replace(/^%/, "")}')`, loc: fn.loc };
    }
  }
  const entryLoc: SrcLoc = { file: mod.sourceFile, start: 0, end: 0 };
  let found: { surface: string; loc: SrcLoc } | null = null;
  const visit = (v: unknown, loc: SrcLoc): void => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item, loc);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown; loc?: SrcLoc };
    const here = node.loc ?? loc;
    if (typeof node.kind === "string") {
      const bad = LIB_MODE_REFUSED_KINDS.get(node.kind);
      if (bad !== undefined) {
        found = { surface: bad, loc: here };
        return;
      }
      if (node.kind === "libCall" && typeof node.fn === "string") {
        for (const [prefix, surface] of LIB_MODE_REFUSED_PREFIXES) {
          if (node.fn.startsWith(prefix)) {
            found = { surface, loc: here };
            return;
          }
        }
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key], here);
  };
  visit(mod, entryLoc);
  if (found !== null) return found;
  // Safety net: the coarse unit predicates, entry-anchored. Every one of
  // these units is excluded from library links, so a true answer that the
  // fine-grained table missed must still refuse.
  const coarse: [boolean, string][] = [
    [moduleUsesProcessEvents(mod), "process signal/exit listeners or the stdin event surface"],
    [moduleUsesNet(mod), "the node:net surface"],
    [moduleUsesHttpServer(mod), "the node:http surface"],
    [moduleUsesHttp2(mod), "the node:http2 surface"],
    [moduleUsesDgram(mod), "the node:dgram surface"],
    [moduleUsesFsWatch(mod), "fs.watch"],
    [moduleUsesStream(mod), "the node:stream surface"],
    [moduleUsesTls(mod), "the node:tls surface"],
    [moduleUsesFetch(mod), "fetch"],
    [moduleUsesNodeTest(mod), "the node:test surface"],
    [moduleUsesDynAsync(mod), "the checked-dynamic async surface"],
    [moduleUsesDc(mod), "the diagnostics_channel surface"],
    [moduleUsesDynInvoke(mod), "checked-dynamic prototype dispatch"],
  ];
  for (const [on, surface] of coarse) {
    if (on) return { surface, loc: entryLoc };
  }
  return null;
}

/* ── the sidecar's determinism attestation ───────────────────────────────
 * `deterministic` is true exactly when the compiled module graph reaches
 * no ambient-nondeterminism or ambient-authority surface (random, live
 * clock, environment, filesystem, machine identity) — a static fact of
 * the graph, proven at compile time, never a runtime hope. Network,
 * timers, scheduling, and child processes are already impossible here:
 * the SC4005 async_free gate refused them before any library artifact
 * emitted. The scan is CONSERVATIVE by design: an ambient family reached
 * anywhere in the graph demotes the attestation even when a finer
 * analysis might prove the specific call pure (e.g. date formatting of a
 * stored value) — the attestation may honestly under-claim, never
 * over-claim (schema rule V14: computed, never defaulted). */

/** libCall families that demote `deterministic` (prefix match over
 * IrLibFn spellings). process.stdout/stderr writes are deliberately NOT
 * here: output is an effect, not a nondeterminism input, and console
 * policy is the profile's ask-5 business. process.platform/arch and the
 * version constants fold at compile time, so they are per-binary
 * constants, not ambient reads. Exported for the attestation-parity test
 * (tests/harness/surface-manifest.test.ts): every spelling this table
 * demotes on must be deniable by a manifest-id fence, or the ask-5 §4
 * invariant (compiles under full fences ⇒ deterministic) cannot be
 * stated. */
export const LIB_NONDETERMINISTIC_PREFIXES: readonly [string, string][] = [
  ["math.random", "Math.random"],
  ["crypto.random", "crypto randomness"],
  ["date.", "the live clock (Date)"],
  ["perf.", "the live clock (performance)"],
  ["process.env", "environment reads"],
  ["process.argv", "process.argv"],
  ["process.cwd", "process.cwd"],
  ["process.chdir", "process.chdir"],
  ["process.pid", "process identity"],
  ["process.getuid", "process identity"],
  ["process.getgid", "process identity"],
  ["process.execPath", "process identity"],
  ["process.uptime", "the live clock (process.uptime)"],
  ["process.availableMemory", "machine memory state"],
  ["process.constrainedMemory", "machine memory state"],
  // process.memoryUsage() — the RECORD form — still carries no row:
  // nothing lowers it, and nothing should (four of its five fields are
  // V8 heap statistics a binary with no JavaScript heap cannot supply;
  // lower-builtins.ts refuses it by name and says which four). The
  // SINGLE-VALUE form process.memoryUsage.rss() does lower, and its
  // spelling is here: the resident set is live machine state, sampled
  // fresh on every call, exactly like the maxRSS row above.
  ["process.rss", "machine memory state (process.memoryUsage.rss)"],
  ["process.rusage", "machine resource usage (process.resourceUsage)"],
  ["process.cpu", "the process CPU clock (process.cpuUsage)"],
  ["process.threadCpu", "the thread CPU clock (process.threadCpuUsage)"],
  ["process.isTTY", "terminal attachment (isTTY)"],
  ["process.columns", "terminal geometry (columns)"],
  ["process.kill", "process authority (kill)"],
  ["process.umask", "process authority (umask)"],
  ["process.exit", "process authority (exit)"],
  ["fs.", "the filesystem"],
  ["os.", "machine/OS identity"],
  // The CA-store surface reads the host's certificate bundle (and the
  // NODE_EXTRA_CA_CERTS environment) — machine identity by another name.
  ["tlsca.", "the host CA store"],
];

/** First ambient-nondeterminism or ambient-authority surface the module
 * graph reaches, or null when the graph is clean (the sidecar then
 * attests `deterministic: true`). */
export function moduleLibNondeterministicSurface(mod: IrModule): string | null {
  let found: string | null = null;
  const visit = (v: unknown): void => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const node = v as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string") {
      for (const [prefix, surface] of LIB_NONDETERMINISTIC_PREFIXES) {
        if (node.fn.startsWith(prefix)) {
          found = surface;
          return;
        }
      }
    }
    for (const key of Object.keys(v)) visit((v as Record<string, unknown>)[key]);
  };
  visit(mod);
  return found;
}

/** The may-throw seed: libCall members that can raise. Every fs.* member
 * EXCEPT existsSync (which, like Node's, swallows errors and returns false)
 * throws a catchable error on failure; json.parse throws a catchable
 * SyntaxError-shaped string on malformed input; process.* members never
 * throw. Backends' may-throw analyses must treat a function containing one
 * of these as throwing, exactly like a `throw` statement (and must ALSO
 * seed on `dynCheck` and `awaitExpr` nodes, which throw on validation
 * failure / promise rejection). */
export const MAY_THROW_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  // crypto.getRandomValues: Node's TypeMismatchError and QuotaExceededError (scr_webcrypto.c).
  "crypto.getRandomValues",
  "net.sockConnect", "net.sockConnectCb",
  // socket.setTimeout(ms[, cb]): Node validates the delay (getTimerDuration:
  // ERR_OUT_OF_RANGE for negative / NaN / infinite, msecs) and throws
  // synchronously; the runtime answers with the pending exception.
  "net.sockSetTimeout",
  "net.sockSetTimeoutOn",
  // createServer({ headersTimeout, requestTimeout, connectionsCheckingInterval }):
  // Node validates at construction (validateInteger, the headers <= request check)
  // and throws ERR_OUT_OF_RANGE synchronously; the runtime answers with the pending exception.
  "http.serverSetTimeouts",
  // crypto.publicEncrypt, RSA-OAEP/SHA-1 only (scr_rsa_pubenc.c). The RSA
  // key is a REMOTE peer's, not local configuration -- bad/unparseable key
  // material, a non-RSA key, or an OAEP-too-long input throws a catchable
  // Error naming the call site and carrying Node's own ERR_OSSL_* code
  // (measured against node v22.18.0), the sc_bad_key precedent
  // (43bae03e0..6a66b3c4f: a remote-reachable uncatchable abort converted
  // to a catchable throw after a live fire-test). Both backends emit the
  // pending check through this set (emit-exprs.ts's finish(),
  // llvm/emitter.ts's bespoke case ahead of the MAY_THROW_LIB_FNS/
  // LIB_FN_SYMS guard), and may-throw.ts's generic `case "libCall"` seed
  // reads this same set, so no bespoke fixpoint entry is needed the way
  // recordKeyGet/unionKeyGet needed one -- those are a different IR node
  // KIND, not a libCall.
  "net.listenNode",
  "rsa.publicEncrypt",
  "rsa.publicEncryptLabel",
  // RTCDataChannel.send on a channel that is not open. Node's
  // @roamhq/wrtc throws InvalidStateError SYNCHRONOUSLY (message
  // "RTCDataChannel.readyState is not 'open'" -- captured from the
  // oracle, not guessed), so the send is a may-throw. Its promise-shaped
  // neighbours setLocalDescription/setRemoteDescription are NOT here:
  // they REJECT, which the runtime does by minting an already-settled
  // promise from the pending throw.
  "wrtc.dcSendStr",
  "wrtc.dcSendBytes",
  // The fs stream OPTIONS forms only: Node validates start/end/
  // highWaterMark/mode in the constructor and throws there (measured —
  // `{ start: -1 }` is a synchronous ERR_OUT_OF_RANGE). The path-only
  // pair stays out: its single failure mode is the asynchronous open,
  // which is an 'error' EVENT.
  "fs.readStreamOpts",
  "fs.writeStreamOpts",
  "num.toFixed",
  "num.toExponentialDigits",
  "num.toPrecision",
  "num.toStringRadix",
  // The four fetch body consumers: a SECOND read of a body throws Node's
  // TypeError SYNCHRONOUSLY (not a rejection), which is where Node puts
  // it, so the runtime answers NULL with a pending exception. Both
  // backends need the seed — without it the LLVM lane read the NULL
  // promise and took an access violation (measured), where the C lane's
  // explicit fallibleTemp had already covered it.
  "resp.text",
  "resp.json",
  "resp.arrayBuffer",
  "resp.bytes",
  // getReader() of a locked stream throws Node's TypeError
  "webstream.getReader",
  "insp.jsonDyn",
  // diagnostics_channel: publish runs subscribers synchronously (a throw
  // propagates — the documented divergence from triggerUncaughtException);
  // the subscribe/unsubscribe forms throw Node's ERR_INVALID_ARG_TYPE for
  // non-function subscribers.
  "dc.publish",
  "dc.subscribe",
  "dc.unsubscribe",
  "dc.chanSubscribe",
  "dc.chanUnsubscribe",
  "dc.tcSubscribe",
  "dc.tcUnsubscribe",
  "dc.tcTraceSync",
  "dc.tcTraceCallback",
  "dc.tcTracePromise",
  "process.onUnhandledRejection",
  "process.onRejectionHandled",
  "process.onUncaught",
  "async.awaitDyn",
  "als.run",
  "als.exitRun",
  "dc.chanBindStore",
  "dc.chanRunStores",
  "http.resWriteHeadDyn",
  // Node's header and reason-phrase checks: setHeader/writeHead throw on a bad name or value, and every call that
  // sends the implicit head throws on a bad statusMessage.
  "http.resSetHeader",
  "http.resWriteHead",
  "http.resWriteHeadN",
  "http.resWriteHeadPairs",
  "http.resWrite",
  "http.resWriteBytes",
  "http.resEnd",
  "http.resEndStr",
  "http.resEndBytes",
  "net.sockSetEncoding",
  "http.reqSetEncoding",
  "fs.readFileSyncBuf",
  "fs.readFileSyncDyn",
  // tls/https runtime options records: the walks throw the catchable
  // runtime fence for out-of-bounds members and non-PEM values (the
  // divergence-66 stance).
  "tls.pemDyn",
  "tls.createServerDyn",
  "tls.createSecureContextDyn",
  "tlsca.getDyn",
  "tls.createServerDynCb",
  "https.createServerDyn",
  "https.createServerDynCb",
  "http2.createSecureServerDyn",
  "http2.createSecureServerDynCb",
  "tls.connect",
  "tls.connectCb",
  "tls.checkServerIdentity",
  // The CA-store surface: an unknown getCACertificates type throws
  // Node's ERR_INVALID_ARG_VALUE TypeError; setDefaultCACertificates
  // throws Node's ERR_CRYPTO_OPERATION_FAILED on a certificate-free
  // array.
  "tlsca.get",
  "tlsca.set",
  // EventEmitter dispatch runs user listeners synchronously (emit), and
  // the mutation forms fire the newListener/removeListener meta events —
  // any of them can throw. emitError additionally THROWS its payload when
  // 'error' has no listener, Node's unhandled-'error' contract.
  "emitter.emit",
  "emitter.emitError",
  "emitter.emitDyn",
  "emitter.on",
  "emitter.onTwin",
  "emitter.off",
  "emitter.checkListener",
  "emitter.onDyn",
  "emitter.offDyn",
  "emitter.onData",
  "emitter.onDataDyn",
  "emitter.emitData",
  "readable.nextChunk",
  "readable.nextChunkDyn",
  // The checked-dynamic chunk forms throw Node's ERR_INVALID_ARG_TYPE
  // chunk TypeError on a non-string/Buffer dyn kind.
  "net.sockWriteDyn",
  "net.sockEndDyn",
  "http.resWriteDyn",
  "http.resEndDyn",
  "http.clientWriteDyn",
  "http.clientEndDyn",
  // The URL-string client form throws catchably on an unparsable input
  // ("Invalid URL") or a non-http scheme (ERR_INVALID_PROTOCOL).
  "http.requestUrl",
  "http.requestUrlCb",
  "http.requestOpts", "http.requestOptsCb", "https.requestOpts", "https.requestOptsCb", "http.requestAny",
  "http.requestUrlOpts",
  "http.requestUrlOptsCb",
  "http.requestUrlAgent",
  "http.requestUrlAgentCb",
  // The h2 client's throwing entries: connect on a bad/non-http
  // authority (ERR_INVALID_URL / ERR_INVALID_PROTOCOL), request on a
  // closed/destroyed session (ERR_HTTP2_INVALID_SESSION), setEncoding on
  // an unknown name (ERR_UNKNOWN_ENCODING). Event fires run user code
  // synchronously (the stream-operations stance below), so the data/
  // write paths that can fire inline join too.
  "http2.connect",
  "http2.connectCb",
  "http2.sessionRequest",
  "http2.streamSetEncoding",
  "http2.streamRespond",
  "http2.streamWrite",
  "http2.streamWriteBytes",
  "http2.streamEnd",
  "http2.streamEndStr",
  "http2.streamEndBytes",
  "emitter.removeAll",
  // Stream operations run user code synchronously (option callbacks and
  // 'data'/'drain'/... listeners on the caller's stack, like emit) — any
  // of them may leave a listener's throw pending. destroy with no 'error'
  // listener throws the payload itself (the emitter.emitError contract).
  // The dyn-options constructors walk the record at runtime: a consumed-
  // but-unlowered option (objectMode, construct, ...) throws the compile
  // fence's runtime twin; a bad encoding throws ERR_UNKNOWN_ENCODING.
  "stream.finished",
  "stream.finishedDyn",
  "stream.pipeline",
  "stream.pipelineDyn",
  "sp.finished",
  "sp.pipeline",
  "sc.text",
  "sc.json",
  "sc.buffer",
  "readable.newDyn",
  "writable.newDyn",
  "duplex.newDyn",
  "transform.newDyn",
  "passthrough.newDyn",
  "readable.initDyn",
  "writable.initDyn",
  "duplex.initDyn",
  "transform.initDyn",
  "passthrough.initDyn",
  "readable.push",
  "readable.pushStr",
  "readable.pushStrEnc",
  "readable.pushNull",
  "readable.pushU",
  "readable.pushDyn",
  "readable.unshift",
  "readable.unshiftStr",
  "readable.read",
  "readable.resume",
  "readable.pipe",
  "readable.unpipe",
  "writable.write",
  "writable.writeStr",
  "writable.writeU",
  "writable.writeDyn",
  "writable.end",
  "writable.uncork",
  "stream.destroy",
  "stream.destroyErr",
  "stream.destroyDyn",
  "readable.readDyn",
  "readable.objectMode",
  // setMaxListeners(n) throws Node's ERR_OUT_OF_RANGE RangeError for
  // negative/NaN arguments; the static form's default-max write validates
  // identically (Node's validateNumber(n, "setMaxListeners", 0)).
  "emitter.setMax",
  "emitter.setDefaultMax",
  // The createConnection request forms run the caller's dialer closure
  // synchronously — a throw there propagates like Node's.
  "http.requestConn",
  "http.requestConnCb",
  "process.kill",
  "process.killNum",
  // process.exit(code) validates the code like the exitCode setter does.
  "process.exit",
  "process.exitDyn",
  "process.exitCodeSetF64",
  "process.exitCodeSet",
  // cpuUsage(prev)'s field validation: negative/non-finite prev fields
  // throw Node's ERR_INVALID_ARG_VALUE RangeError, catchably.
  "process.cpuPrevValidate",
  // Non-TTY stdin: Node's stdin has no setRawMode member, so the call is
  // the exact catchable TypeError.
  "process.stdinSetRawMode",
  // The unguarded h2-only stream call: always throws Node's TypeError.
  "http2.streamUndefCall",
  // A read of a declare-d const nothing defines: always throws Node's
  // catchable ReferenceError.
  "global.undefRead",
  "global.esmRequireThrow",
  // The compiler-resolved Node-parity throw: always throws, catchably.
  "error.nodeThrow",
  // USVString coercion runs user toString/valueOf — throws propagate.
  "dyn.toStringCoerce",
  "error.msgDyn",
  "child.kill",
  // The caller's lookup runs synchronously inside the connect call — a
  // throw there propagates like Node's.
  "net.connectLookup",
  "cp.execSync",
  "cp.execCapture",
  // The client request constructors validate the method token
  // synchronously (Node's ClientRequest ctor throw:
  // ERR_INVALID_HTTP_TOKEN).
  "http.request",
  "http.requestCb",
  "http.requestConn",
  "http.requestConnCb",
  // The agent rows add the runtime agent-value gates (a non-Agent value
  // is Node's ERR_INVALID_ARG_TYPE); agentNew's keepAlive: true throws
  // the named pooling fence.
  "http.agentNew",
  "http.requestAgent",
  "http.requestAgentCb",
  "https.requestAgent",
  "https.requestAgentCb",
  "https.request",
  "https.requestCb",
  // The URL-string form's parse, exactly http.requestUrl's (an
  // unparsable input, or a scheme that is not https).
  "https.requestUrl",
  "https.requestUrlCb",
  "https.requestUrlOpts",
  "https.requestUrlOptsCb",
  "https.requestUrlAgent",
  "https.requestUrlAgentCb",
  "https.requestFn",
  "https.requestFnCb",
  "rl.question",
  "island.eval",
  "island.import",
  "island.castFail",
  "json.parse",
  "json.parseRevive",
  /* Every SQLite entry point that reaches the engine can raise the
   * SqliteError-shaped throw, and the binder can raise the TypeError and
   * the two RangeErrors before the engine is reached. The four pure
   * getters below it (dbOpen/dbReadonly/dbMemory/stmtReader/
   * stmtReadonly/stmtBusy/dbName/stmtSource) read a field and never
   * throw, so they stay out — a seed that is wider than the truth costs
   * every caller a landing pad. */
  "sqlite.open",
  "sqlite.prepare",
  "sqlite.exec",
  "sqlite.close",
  "sqlite.pragma",
  "sqlite.dbInTx",
  "sqlite.run",
  "sqlite.get",
  "sqlite.all",
  "sqlite.pluck",
  "sqlite.raw",
  "sqlite.expand",
  "sqlite.safeIntegers",
  "sqlite.columns",
  // decodeURIComponent throws the spec's URIError on bad hex/invalid
  // UTF-8 octets (encodeURIComponent never throws — see the IrLibFn doc).
  "str.decodeUriComponent",
  "str.decodeUri",
  // The base64 globals: atob/btoa throw the catchable DOMException
  // InvalidCharacterError on malformed input; the zero-argument form
  // always throws Node's TypeError [ERR_MISSING_ARGS].
  "str.atob",
  "str.btoa",
  "str.b64Missing",
  // `new Event()` with no type, the zero-argument initEvent(), and `new
  // Event(t, nonObject)` throw Node's TypeErrors (ERR_MISSING_ARGS /
  // ERR_INVALID_ARG_TYPE).
  "abort.throwIfAborted",
  "abort.timeout",
  "evt.newMissing",
  "evt.newDyn",
  "evt.missingType",
  // queueMicrotask's checked-dynamic form throws ERR_INVALID_ARG_TYPE
  // synchronously on a non-function argument (the closure form never
  // throws — the callback's own throw surfaces at drain, uncaught).
  "timers.queueMicrotaskDyn",
  // structuredClone: option validation throws Node's TypeErrors,
  // functions/handles the spec's DataCloneError, cycles the scriptc
  // fence; the zero-argument form always throws ERR_MISSING_ARGS. The
  // DOMException clone shares the option validation.
  "dyn.structuredClone",
  "dyn.cloneMissing",
  "dyn.cloneTransferFail",
  // The JS operator conversions over a dyn operand: exact for every
  // PRIMITIVE kind, and a loud dynCheck throw naming the site for the
  // reference kinds, whose ToPrimitive would need a prototype chain the
  // dyn model does not hold.
  "dyn.toNumber",
  "dyn.numberOf",
  "dyn.add",
  "dyn.lt",
  "dyn.le",
  "dyn.gt",
  "dyn.ge",
  "dyn.looseEqNum",
  "dyn.sinkCall",
  "dyn.looseEq",
  // the dyn Object walks throw on null/undefined receivers
  "dyn.objKeys",
  "dyn.forInKeys",
  "dyn.hasOwn",
  "dyn.getOwnPropDesc",
  "dyn.assign",
  "dyn.restOf",
  // variadic Object.assign: spread flattening throws V8's spread-call
  // TypeErrors; the final copy throws ToObject on a nullish target
  "dyn.packPushSpread",
  "dyn.packPushSpreadIter",
  // a spread argument to a prepared statement flattens through the same
  // walk, so it throws the same V8 spread-call TypeErrors
  "sqlite.argsPushSpread",
  "dyn.assignAll",
  "dyn.objValues",
  "dyn.objEntries",
  "error.domClone",
  // new RegExp compiles the pattern eagerly: an invalid pattern or flag
  // throws Node's catchable SyntaxError at construction.
  "regex.new",
  "dyn.keySet",
  "dyn.keySetSloppy",
  "dyn.keySetLazy",
  "sym.dynGet",
  "sym.anySet",
  "sym.anySetSloppy",
  "sym.anyDelete",
  "sym.anyHas",
  "sym.anyHasOwn",
  "sym.anyGetOwnDesc",
  "sym.dynGetOwnDesc",
  "sym.anyDefine",
  "sym.dynGetSelf",
  "sym.dynGetOpt",
  "sym.dynTag",
  "sym.dynSetSelf",
  "sym.dynSetSelfSloppy",
  "sym.dynAppendSyms",
  "sym.dynSetSloppy",
  "sym.dynDeleteSloppy",
  "sym.dynSet",
  "sym.dynHas",
  "sym.dynHasOwn",
  "sym.dynDelete",
  "sym.dynDefine",
  "sym.dynOwnKeys",
  "sym.dynOwnEnumKeys",
  // new Proxy throws on a non-object target/handler; `in` runs a has trap.
  "dyn.proxyNew",
  "dyn.proxyRevocable",
  "dyn.reflectSet",
  "dyn.reflectDelete",
  "dyn.reflectDefine",
  "dyn.hasKey",
  "dyn.invokePack",
  // delete: ToObject on a nullish receiver, and the array-element hole
  // this representation refuses rather than fakes.
  "dyn.keyDelete",
  "dyn.keyDeleteSloppy",
  // `new f(...)` throws "is not a constructor", and the constructor BODY
  // throws whatever it throws — through the boxed thunk, catchably
  "dyn.construct",
  // Reflect.apply / Reflect.construct over a dyn target: the callable and
  // constructor checks and the list conversion throw Node's TypeErrors, and
  // the call itself throws whatever the target throws
  "dyn.reflectApply",
  "dyn.reflectConstruct",
  // `v instanceof f` throws THREE of JS's TypeErrors, all of them about
  // the right operand: not an object, not callable, and a `prototype`
  // that is not an object. Only a primitive LEFT operand is a false.
  "dyn.instanceOf",
  // Object.create(<proto>) throws "Object prototype may only be an
  // Object or null" for a primitive argument
  "dyn.objCreateProto",
  // ... and the descriptor forms throw that PLUS everything the
  // property installer refuses (bad descriptor, non-function getter,
  // a shape this representation would have to answer wrongly)
  "dyn.objCreateDescs",
  "dyn.objCreateNullDescs",
  "dyn.cloneOwn",
  // the own-names walk refuses a receiver carrying non-enumerable own
  // properties rather than answering a list Node disagrees with
  "dyn.ownNamesFence",
  // the destructuring pack throws V8's TypeError on non-iterable dyn kinds
  "dyn.iterPack",
  "dyn.iterOpen",
  "dyn.iterClose",
  "dyn.aiterOpen",
  "dyn.aiterNext",
  "dyn.aiterStep",
  "dyn.aiterClose",
  "dyn.aiterClosed",
  "dyn.requireFn",
  "dyn.toString",
  // the range twin throws the same nullish/null-prototype TypeErrors,
  // plus the number receiver's radix RangeError
  "dyn.toStringRange",
  "dyn.toStringRangeDyn",
  "bytes.toStringEnc",
  "buffer.fromDynEnc",
  "buffer.fromDyn3",
  // util.format's %s runs an object's OWN toString (Node's
  // hasBuiltInToString test) — user code, so its throw is the
  // program's.
  "insp.fmtS",
  // The REST-ARG twins inspect rather than convert, and inspecting
  // THROWS: scr_insp_dyn fences loudly on four dyn kinds it cannot
  // render — MAP, SET (one arm), OBJINST and HANDLE — each raising
  // "util.inspect of a dynamic <cls> is not supported yet" and
  // answering the empty string so the pending throw wins. Without the
  // seed nothing checks, so that DELIBERATELY LOUD fence became a
  // silent one: `const u: unknown = new Map([["k",1]]); console.log(u)`
  // printed an empty field where Node prints `Map(1) { 'k' => 1 }`, and
  // the exception stayed in the cell until the next unrelated pending
  // check returned out of the enclosing function — the rest of the
  // program simply did not run, at exit 0. Measured on both backends.
  "insp.dyn",
  "insp.dynS",
  // util.format %o over a function value: showHidden on the function box.
  "insp.dynH",
  "insp.dynSpread",
  // util.format over a RUNTIME argument list: a %o over a dyn array/function and a
  // user toString under %s/%d/%i/%f leave a pending exception.
  "insp.format",
  // a custom inspect result that is not a string is inspected (the dyn walk may fence)
  "insp.customResult",
  // Object.getPrototypeOf(null | undefined) throws the TypeError
  "dyn.getPrototypeOf",
  // Object(primitive) throws the named wrapper-object error
  "dyn.toObject",
  // Object.setPrototypeOf: non-object proto, a cyclic link; super(x) of a String subclass: a Symbol argument
  "dyn.setPrototypeOf",
  "dyn.primInit",
  "dyn.unwrapPrimStr",
  "dyn.defineProps",
  "dyn.defineProp",
  "dyn.captureStack",
  "cls.propsDefine",
  "cls.propsGet",
  "cls.propsSet",
  "cls.propsRead",
  "process.chdir",
  "fs.realpathSync",
  "fs.readFileSync",
  "fs.writeFileSync",
  "fs.appendFileSync",
  "fs.mkdirSync",
  "fs.rmSync",
  "fs.rmdirSync",
  "fs.readdirSync",
  "fs.readdirTypesSync",
  "url.new",
  "url.setPart",
  "url.newRel",
  "url.fileURLToPathUrl",
  "url.fileURLToPathStr",
  // The win32-target flavor of pathToFileURL (same runtime entry point —
  // the bridge dispatches by the binary's platform): Node's win32 arm
  // raises ERR_INVALID_ARG_VALUE TypeErrors for malformed UNC inputs, so
  // only THIS flavor seeds may-throw — posix emission stays untouched.
  "url.pathToFileURLWin32",
  // URLSearchParams from a string[][]: Node's ERR_INVALID_TUPLE TypeError
  // on a row that is not a [name, value] pair. The rest of the sp family
  // never throws.
  "sp.fromPairs",
  "sp.fromDyn",
  "arr.frozenFail",
  "dyn.freezeArr",
  "fs.statSync",
  "crypto.randomBytesToString",
  "crypto.randomBytes",
  // The offset/size ladder throws Node's ERR_OUT_OF_RANGE.
  "crypto.randomFillSync",
  "crypto.randomFillSyncDyn",
  // The offset/size ladder throws BEFORE the deferral is scheduled (and
  // releases the thunk on the way out) — Node validates synchronously
  // too, so the RangeError reaches the caller's catch, never the callback.
  "crypto.randomFillDeferred",
  "crypto.randomInt",
  "crypto.pbkdf2Sha256",
  // The same length ladder pbkdf2 has, plus OpenSSL's bare "Deriving bits
  // failed" for a zero length and ERR_CRYPTO_INVALID_KEYLEN past 255*32.
  "crypto.hkdfSha256",
  // The KeyObject family. Every one of these refuses something Node also
  // refuses — a DER framing these two curves do not use, an operation
  // asked for the wrong half of a pair, and now a SECRET key handed to an
  // asymmetric operation (or the reverse). The set was missing all of
  // them, so those throws escaped the enclosing try instead of being
  // caught at the call: the differential for the secret key caught it,
  // with a `catch` that never ran and the refusal surfacing later as an
  // uncaught error. The async twins stay out, matching pbkdf2Sha256Async
  // beside them. key.gen/key.isPriv/key.secret* cannot throw.
  "key.fromPkcs8",
  "key.fromSpki",
  "key.dh",
  "key.sign",
  "key.verify",
  "key.pubRaw",
  "key.raw",
  "key.jwkX",
  "key.jwkD",
  "key.crv",
  "key.exportDer",
  "key.curveNamed",
  "key.encap",
  "key.decap",
  "crypto.createHmacKey",
  // The cipher family: every one of these raises one of Node's own
  // refusals — a wrong key/iv length at construction, a member called in
  // a state Node rejects, a CBC pad that does not check out, and a GCM
  // tag that does not authenticate.
  "cipher.newBytes",
  "cipher.newKey",
  "decipher.newBytes",
  "decipher.newKey",
  "cipher.update",
  "cipher.final",
  "cipher.setAAD",
  "cipher.getAuthTag",
  "decipher.update",
  "decipher.final",
  "decipher.setAAD",
  "decipher.setAuthTag",
  "buffer.concatLen",
  "buffer.concatDyn",
  "buffer.concatDynLen",
  "array.sortDyn",
  "array.toSortedDyn",
  "array.fromDynIter",
  "array.toF64Dyn",
  "dyn.dataViewNew",
  "dyn.u8ViewNew",
  "buffer.byteLenDyn",
  // The checked-dynamic compare/equals validators: Node's argument
  // ladders throw ERR_INVALID_ARG_TYPE / ERR_OUT_OF_RANGE catchably.
  "buffer.compareChk",
  "buffer.fromDyn",
  "crypto.inputBytes",
  "crypto.updateStrEnc",
  "crypto.inputBytesEnc",
  "bytes.argChk",
  "text.decodeDyn",
  "text.decodeOpt",
  "text.decodeOptDyn",
  "text.decodeView",
  "text.decodeState",
  "text.decodeStateDyn",
  "text.decodeEnd",
  "text.decodeFresh",
  "text.decodeFreshDyn",
  "text.destDyn",
  "bytes.equalsChk",
  "bytes.compareChk",
  // Reading the Buffer-ness of a value whose producer nobody classified:
  // the honest answer is a refusal, and it is a RUNTIME one because the
  // flavor is a runtime property. The two marks never throw.
  "bytes.isBuffer",
  "dyn.isBuffer",
  "bytes.isPlainU8",
  "buffer.newStringFail",
  "fs.toUnixTimestamp",
  "fs.existsChk",
  "fs.readFileCb",
  "fs.writeFileCb",
  "fs.appendFileCb",
  "fs.mkdirCb",
  "fs.unlinkCb",
  "fs.renameCb",
  "fs.mkdtempCb",
  "fs.readdirCb",
  "fs.readdirDyn",
  "fs.mkdtempSyncOpts",
  "fs.readCb",
  "fs.lchmodCb",
  "fs.openCb",
  "fs.closeCb",
  "fs.writeCb",
  "fs.chmodCb",
  "fs.lchmodSyncChk",
  "fsp.lchmodChk",
  "fsp.readdirDyn",
  "net.connect",
  "net.connectCb",
  "net.connectAttempt",
  "net.connectTimed",
  "net.connectTimedCb",
  "http.serverKeepAlive",
  "http.clientSetTimeout",
  "http.clientSetTimeoutOn",
  "http.reqSetTimeout",
  "http.reqSetTimeoutOn",
  "http.resSetTimeout",
  "http.resSetTimeoutOn",
  "net.connectDyn",
  "net.sockBlockList",
  "net.serverBlockList",
  "net.sockConnectAny",
  "net.setAutoSelTimeout",
  "error.argTypeThrow",
  "error.propTypeThrow",
  "emitter.setMaxChk",
  "emitter.setDefaultMaxChk",
  "fs.readFileSyncBytes",
  "fs.writeFileSyncBytes",
  "zlib.inflateSync",
  "zlib.syncDyn",
  "zlib.cbDyn",
  "zlib.createStream",
  "zlib.flush",
  "zlib.flushCb",
  "zlib.params",
  "zlib.reset",
  "zlib.close",
  // Both decompressors reject input their header check refuses, the same
  // catchable throw inflate raises (gunzip demands gzip framing; unzip
  // accepts either and refuses the rest).
  "zlib.gunzipSync",
  "zlib.unzipSync",
  "zlib.inflateRawSync",
  "date.toISOString",
  "date.toString",
  "date.formatOpts",
  "date.formatOptsDyn",
  "intl.numFormat",
  "intl.numFormatBig",
  "intl.numFormatDyn",
  "intl.numFormatBigDyn",
  "bytes.jsString",
  // The length-mismatch RangeError, which is a contract of the call.
  "crypto.timingSafeEqual",
  "fs.mkdirRecursiveSync",
  "fs.rmOptsSync",
  "fs.rmRetrySync",
  "fs.mkdtempSync",
  "fs.accessSync",
  "fs.readFdSync",
  "fs.readFdSyncBytes",
  // node:dgram state errors (Node throws synchronously): bind on a bound
  // socket, connect on a connected one, send/close/address on a closed or
  // never-bound one.
  "dgram.bind",
  "dgram.bindCb",
  "dgram.connect",
  "dgram.connectCb",
  "dgram.sendStr",
  "dgram.sendBytes",
  "dgram.sendConnStr",
  "dgram.sendConnBytes",
  "dgram.sendDyn",
  "dgram.address",
  "dgram.close",
  "dgram.closeCb",
  // The assert surface: every entry point except sameValue, bytesDeepEq,
  // and the shape accumulator's begin/slot/test calls throws the
  // catchable AssertionError on failure.
  "assert.ok",
  "assert.eqF64",
  "assert.eqStr",
  "assert.eqBool",
  "assert.eqSym",
  "assert.eqDyn",
  "assert.deepResult",
  "assert.match",
  "assert.refEqBytes",
  "assert.refEqFn",
  "assert.throwsNone",
  "assert.throwsMismatch",
  "assert.throwsRegex",
  "assert.shapeEnd",
  "assert.unwantedRejection",
  "assert.expectsErrDyn",
  "assert.ifErrorErr",
  "assert.ifErrorF64",
  "assert.ifErrorStr",
  "assert.ifErrorBool",
  "assert.ifErrorDyn",
  // util.inspect of an island `any` composite: the runtime tag is all
  // there is, so the honest answer is a catchable TypeError.
  "insp.jsval",
  // The wider sync fs slice: same catchable errno throws as the rest.
  "fs.unlinkSync",
  "fs.renameSync",
  "fs.chmodSync",
  "fs.chownSync",
  "fs.copyFileSync",
  "fs.lstatSync",
  "fs.writeFileModeSync",
  "fs.writeFileOpts",
  "fs.mkdirModeSync",
  "fs.mkdirRecursiveModeSync",
  "fs.openSync",
  "fs.readSync",
  "fs.closeSync",
  // new StringDecoder(enc) with a run-time encoding: an unknown name throws.
  "strdec.encOf",
  // Array.prototype.<m>.call(recv): the array-like copy; null/undefined throw.
  "arrlike.from",
  "arrlike.fromRead",
  "fs.readStream",
  "fs.readStreamOpts",
  "fs.writeStreamOpts",
  "fs.writeStream",
  "fs.watch",
  "fs.watchCb",
  "crypto.x509Fingerprint",
  "crypto.x509FingerprintStr",
  "crypto.x509ValidFrom",
  "crypto.x509ValidFromStr",
  "crypto.x509ValidTo",
  "crypto.x509ValidToStr",
  // ── the BigInt family's four RangeErrors (scr_bigint.c) ────────────
  // ECMA-262 raises on `1n / 0n`, `1n % 0n`, a negative exponent, and
  // BigInt(non-integer). The runtime raises all four catchably and then
  // returns a zero BigInt so the C signature stays total — which is
  // exactly why the missing seed was invisible: with no pending check
  // the emitted call site USED the zero, printed `0`, and the `catch`
  // never ran. The whole family was outside this set; only the four
  // that actually raise join it.
  "big.div",
  "big.rem",
  "big.pow",
  "big.fromF64",
  // ToBigInt over a dyn: RangeError on a non-integral number, Node's
  // TypeError on a kind with no conversion, and the loud fence on the
  // string arm — three ways out, so a may-throw seed.
  "big.fromDyn",
  "big.toBigInt",
  "big.fromStr",
  // asIntN/asUintN raise the same way on a width outside ToIndex, and on
  // the one width that would need a bigger BigInt than V8 will build.
  "big.asIntN",
  "big.asUintN",
  // The dyn-operand pair: the same RangeError, and the value's TypeError,
  // in the spec's order (scr_big_as_n_dyn).
  "big.asIntNDyn",
  "big.asUintNDyn",
  // ── the platform-conditional process members ───────────────────────
  // On a Windows target Node's process object has no getuid/getgid, so
  // the runtime raises the property-access TypeError those calls really
  // produce (scr_lib.c). It then `return 0`, and with no pending check
  // the 0 was the answer: a deliberate refusal turned into a wrong
  // value. Same target-conditional shape as url.pathToFileURL below.
  "process.getuid",
  "process.getgid",
  // process.on("warning", x) rejects a non-function listener and
  // emitWarning's argument grammar rejects wrong kinds, both with
  // ERR_INVALID_ARG_TYPE; emitWarning additionally runs the registered
  // listeners SYNCHRONOUSLY, so a listener's throw lands here too (the
  // emitter.emit stance).
  "process.onWarning",
  "process.nextTickDyn",
  "process.emitWarning",
  "util.deprecationWarn",
  // The chaining spelling of http2's setEncoding. Its void twin
  // (http2.streamSetEncoding) has been seeded since it landed; the
  // `-Ret` variant calls the SAME function and was missed — the
  // ERR_UNKNOWN_ENCODING it raises was dropped and the receiver
  // returned as if the encoding had been accepted.
  "http2.streamSetEncodingRet",
  // The two h2 settings members that take a dyn LISTENER: both walk it
  // through scr_dyn_check_listener, which raises Node's
  // ERR_INVALID_ARG_TYPE for a non-function. Neither was seeded and
  // neither is in the LLVM backend's table, so the C lane was the only
  // one that reached them at all — and it dropped the TypeError.
  "http2.sessionSettingsDynCb",
  "http2.sessionOnSettingsDyn",
  // url.pathToFileURL dispatches on the HOST at runtime: on Windows it
  // is scr_url_from_path_impl(path, true), which raises Node's
  // ERR_INVALID_ARG_VALUE for a malformed UNC path. The explicitly
  // win32-flavored entry point (url.pathToFileURLWin32) was seeded; the
  // target-dispatching one was not, so the same throw was catchable
  // through one spelling and swallowed through the other.
  "url.pathToFileURL",
  // error.installOptions: InstallErrorCause reads options.cause ([[Get]]), and a
  // getter that throws leaves its exception pending for the construction.
  "error.installOptions",
  "error.installRequiredCause",
]);

/** An integer-like property name (a canonical array index): JS enumerates these first, ascending, however they were written, so a
 * key list (IrRecordShape.keyList) never orders them. */
export function isIntegerKeyName(n: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(n) && Number(n) < 4294967295;
}

const NARROW_CACHE = new WeakMap<readonly IrClassDef[], Map<string, { def: IrClassDef; idx: number; cold?: { absent: boolean } }> | null>();
/** The narrow-slot position of `field` of `className` (the class's `narrow` metadata and the field's index in it), or undefined for an ordinary field. */
export function narrowSlotOf(classes: readonly IrClassDef[] | undefined, className: string, field: string): { def: IrClassDef; idx: number; cold?: { absent: boolean } } | undefined {
  if (classes === undefined) return undefined;
  let t = NARROW_CACHE.get(classes);
  if (t === undefined) {
    t = null;
    for (const c of classes) {
      const cf = c.narrow?.coldFrom;
      for (const [i, f] of (c.narrow?.fields ?? []).entries()) {
        if (t === null) t = new Map();
        // a field's slot is its position in `fields`: the lanes first (they also own a presence bit), then the cold tail, so the overflow array is never longer than the field list
        t.set(`${c.name}\0${f}`, cf !== undefined && i >= cf ? { def: c, idx: i, cold: { absent: c.narrow!.coldAbsent?.includes(f) === true } } : { def: c, idx: i });
      }
    }
    NARROW_CACHE.set(classes, t);
  }
  return t === null ? undefined : t.get(`${className}\0${field}`);
}
/** The overflow-array size argument of scr_nw_put / scr_nc_put for a narrowed class: the entry count in the low byte and, for a class with cold fields, the index where they
 * start in the next byte and, in the high half, bit k set when cold field k starts as the ABSENT marker, which is what the array's unwritten entries must read as when it is
 * created by a lane overflow or by another cold write. A class without cold fields keeps the plain field count, so its emitted code is unchanged. */
export function narrowExtArg(d: NonNullable<IrClassDef["narrow"]>): number {
  if (d.coldFrom === undefined) return d.fields.length;
  const cold = d.fields.slice(d.coldFrom);
  let mask = 0;
  cold.forEach((f, k) => { if (d.coldAbsent?.includes(f) === true) mask |= 1 << k; });
  return (d.fields.length | (d.coldFrom << 8) | (mask << 16)) >>> 0;
}
/** The fields of `def` that own struct storage: its layout with the narrow fields taken out (the fields themselves stay in `def.fields` for every name-based consumer). */
export function storageFields(def: IrClassDef): IrClassDef["fields"] {
  const n = def.narrow;
  return n === undefined ? def.fields : def.fields.filter((f) => !n.fields.includes(f.name));
}

const NUMSLOT_CACHE = new WeakMap<readonly IrClassDef[], Map<string, string> | null>();
/** The hidden f64 half of a number-slot field, or undefined when `field` of `className` is an ordinary slot (one table build per module, then one lookup). */
export function numSlotHalf(classes: readonly IrClassDef[] | undefined, className: string, field: string): string | undefined {
  if (classes === undefined) return undefined;
  let t = NUMSLOT_CACHE.get(classes);
  if (t === undefined) {
    t = null;
    for (const c of classes) {
      for (const x of c.numSlots ?? []) {
        if (t === null) t = new Map();
        t.set(`${c.name}\0${x.field}`, x.half);
      }
    }
    NUMSLOT_CACHE.set(classes, t);
  }
  return t === null ? undefined : t.get(`${className}\0${field}`);
}

const CBIT_CACHE = new WeakMap<readonly IrClassDef[], Set<string>>();
/** True when `className` is container-bit gated (ir/cbit.ts): one set build per module, then one lookup. */
export function classCbit(classes: readonly IrClassDef[] | undefined, className: string): boolean {
  if (classes === undefined) return false;
  let t = CBIT_CACHE.get(classes);
  if (t === undefined) {
    t = new Set(classes.filter((c) => c.cbit === true).map((c) => c.name));
    CBIT_CACHE.set(classes, t);
  }
  return t.has(className);
}

const PRESENCE_SHAPES = new WeakMap<object, Set<string>>();
/** The record shapes some node of the module asks for the presence of a member. These need their own-key mask filled when a
 * record is made without reading its members (the view of a class instance). The generated walkers and the key-list write answer
 * for a view from its object before they reach the mask. */
export function presenceTestedShapes(mod: { functions: unknown }): Set<string> {
  let found = PRESENCE_SHAPES.get(mod);
  if (found) return found;
  const shapes = (found = new Set<string>());
  const seen = new Set<object>();
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    const o = node as Record<string, unknown>;
    const k = o["kind"];
    if (k === "recordKeyPresent" || k === "recordKeyPresentAt" || k === "recordOvfHas" || k === "recordOvfKeys" || k === "recordOvfSlots") shapes.add(o["shapeId"] as string);
    // a view of another record's struct reads that record's mask at run time (ScrRecSrcMap own_off)
    if (k === "recordSrcView" || k === "recordSrcIs" || k === "recordSrcOf") shapes.add(o["srcShapeId"] as string);
    for (const v of Object.values(o)) walk(v);
  };
  walk(mod.functions);
  PRESENCE_SHAPES.set(mod, shapes);
  return shapes;
}
