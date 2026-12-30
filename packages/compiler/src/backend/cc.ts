import { hotLiteralNames, orderedLinkScript, parseLayoutOrder } from "./layout-order.js";
import { execFile } from "node:child_process";
import { tapPhase } from "../phase-tap.js";
import { createHash } from "node:crypto";
// Comment-only edit (cache measurement D2): no emitted byte changes.
import { createRequire } from "node:module";
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { icuDataSource } from "./icu-data.js";
import type { IcuUse } from "../ir/nodes.js";

const execFileAsync = promisify(execFile);

const RUNTIME_SOURCES = ["scr_number.c", "scr_string.c", "scr_array.c", "scr_bytes.c", "scr_bytes_io.c", "scr_map.c", "scr_closure.c", "scr_object.c", "scr_union.c", "scr_exception.c", "scr_error.c", "scr_console.c", "scr_lib.c", "scr_path.c", "scr_json.c", "scr_async.c", "scr_coro.c", "scr_child.c", "scr_cycle.c", "scr_random_fill.c", "scr_pool.c", "scr_crypto_async.c", "scr_stack_margin.c"];

/* ---------------------- the runtime link-closure check ---------------------
 * The selection above and the gated arms in compileC/compileLibArchive are a
 * HAND-MAINTAINED set: each optional runtime unit rides a boolean the IR
 * detectors turn on. Nothing forced that set to be CLOSED — a unit could be
 * selected while a unit it calls into was not, and the only symptom was
 *
 *   lld-link: error: undefined symbol: scr_cipher_new_raw
 *   >>> referenced by .../scr_asym.c:126
 *
 * at the very end of a build, naming a C symbol and no gate.
 *
 * The tables below are the MEASURED cross-unit reference graph, restricted to
 * edges whose TARGET is an optional unit (an edge into one of RUNTIME_SOURCES
 * or scr_win.c can never be unsatisfied — those are unconditional). To
 * regenerate: compile every packages/runtime/src/*.c with the build's cflags,
 * once plain and once with -DSCR_DYNAMIC, then for each object pair the `U`
 * symbols against the `T/D/B/R` symbols of the others.
 *
 * Keeping the tables honest is the point of the closure test in
 * packages/compiler/test/cc-driver.test.ts, and of this check running on the
 * REAL argv of every build (compileC hands it the source list it is about to
 * put on the command line, so the two cannot drift). */
const RUNTIME_UNIT_DEPS: Readonly<Record<string, readonly string[]>> = {
  // The `signal` option's seam: an AbortSignal torn into an in-flight
  // ClientRequest. scr_abort.c and scr_http.c are gated independently (an
  // http program need not have a signal; an AbortController program need
  // not have http), so neither may name the other — this TU names both and
  // is gated on the two together, the scr_cipher_key.c pattern.
  "scr_abort_http.c": ["scr_abort.c", "scr_http.c"],
  // A program's own agent on a client request: calls addRequest through the
  // dispatch unit, and turns onSocket's error argument into an ScrError.
  "scr_http_agentlike.c": ["scr_async_dyn.c", "scr_dyn_invoke.c", "scr_http.c", "scr_http_ownreq.c"],
  // The request such an agent is handed: its listeners live in an EventEmitter.
  "scr_http_ownreq.c": ["scr_async_dyn.c", "scr_dyn_invoke.c", "scr_http.c", "scr_events_emitter.c"],
  // Event (scr_event.c): names scr_abort_signal_* for its target/currentTarget
  // edges, and scr_abort.c's SCR_ABORT_EV dispatch names scr_event_*; the
  // gate (opts.event) implies scr_abort.c.
  "scr_event.c": ["scr_abort.c"],
  // The literal-key class-instance read (scr_dyn_oim.c) finishes through the dispatch unit's row read.
  "scr_dyn_oim.c": ["scr_dyn_invoke.c"],
  // The timers/promises value/options entry (scr_tp_value.c): it names
  // scr_abort_signal_* (scr_abort.c) and reports Node's delay warnings through
  // scr_emit_warning (scr_async_dyn.c). Its gate (tpValue) implies both.
  "scr_tp_value.c": ["scr_abort.c", "scr_async_dyn.c"],
  // The timers/promises setInterval iterator (scr_tp_interval.c): the abort
  // listener and signal reference name scr_abort_signal_* (scr_abort.c); its
  // gate (tpValue) implies scr_abort.c already.
  "scr_tp_interval.c": ["scr_abort.c"],
  // Measured edges: scr_http_request_ex / scr_http_req_* / the client
  // listeners (scr_http.c), scr_tls_fetch_client_ctx and _wrap
  // (scr_tls.c), scr_url_new / scr_url_release (scr_url.c). The socket
  // and DNS half arrives through scr_http.c's own row.
  "scr_fetch_static.c": ["scr_http.c", "scr_net.c", "scr_tls.c", "scr_url.c"],
  // The conjunction seam, scr_abort_http.c's shape: it names
  // scr_abort_signal_* AND scr_http_client_signal (which lives in
  // scr_abort_http.c), plus scr_fetch_abort_seam.
  "scr_fetch_abort.c": ["scr_abort.c", "scr_abort_http.c", "scr_fetch_static.c"],
  // The delegation is dyn objects and dyn closures over the fetch
  // transfer -- no socket, no parser, no stream -- plus the two names a
  // dispatcher's own code is met with: its `dispatch` called dynamically
  // (scr_dyn_invoke) and what it threw as the rejection's cause
  // (scr_caught_to_dyn, scr_async_dyn.c).
  "scr_fetch_dispatch.c": ["scr_fetch_static.c", "scr_dyn_invoke.c", "scr_async_dyn.c"],
  // Response.body as a web stream, over the fetch transfer's hook table.
  "scr_fetch_body.c": ["scr_fetch_static.c"],
  // The number formatter reads ICU bundles through scr_ures.c and resolves locale tags in scr_locale.c; the data
  // unit that supplies scr_ures_image() is generated beside the program.
  "scr_nf.c": ["scr_locale.c", "scr_ures.c"],
  "scr_locale.c": ["scr_ures.c"],
  "scr_cipher_key.c": ["scr_asym.c", "scr_cipher_value.c"],
  "scr_cipher_value.c": ["scr_cipher.c"],
  "scr_dc.c": ["scr_async_dyn.c"],
  // The WebCrypto unit: subtle promises (scr_dyn_new_promise) and the SHA-3
  // ExperimentalWarning (scr_emit_warning) both live in the async unit.
  "scr_webcrypto.c": ["scr_async_dyn.c", "scr_inspect.c"],
  // The three readiness-poller backends are selected together and each is
  // empty off its own platform, so naming all three is platform-neutral.
  "scr_dgram.c": ["scr_loop_kqueue.c", "scr_loop_epoll.c", "scr_loop_wsapoll.c"],
  "scr_dyn_invoke.c": ["scr_async_dyn.c"],
  // The Promise statics ride the dyn promise unit (new_promise, adopt, then, the resolving functions).
  "scr_promise_static.c": ["scr_async_dyn.c"],
  "scr_array_dyn.c": ["scr_json.c", "scr_string.c", "scr_number.c", "scr_bytes.c", "scr_cycle.c"],
  "scr_array_frozen.c": ["scr_array.c", "scr_json.c", "scr_string.c"],
  "scr_events_emitter.c": ["scr_dyn_handle.c"],
  "scr_http.c": ["scr_dyn_handle.c", "scr_net.c", "scr_url.c"],
  // The pipe-into-a-ClientRequest adapter: a Writable over a request, so
  // it needs BOTH sides. Split out of scr_http.c precisely so that plain
  // http programs do not owe the linker the stream unit.
  "scr_http_pipe.c": ["scr_dyn_handle.c", "scr_http.c", "scr_net.c", "scr_stream.c"],
  // The IncomingMessage-as-Readable adapter: the same two sides, the other
  // direction. Split out of scr_http.c for the scr_http_pipe.c reason.
  "scr_http_body.c": ["scr_dyn_handle.c", "scr_http.c", "scr_net.c", "scr_stream.c"],
  "scr_http2.c": ["scr_dyn_handle.c", "scr_http.c", "scr_net.c", "scr_tls.c"],
  "scr_net.c": ["scr_dyn_handle.c", "scr_loop_kqueue.c", "scr_loop_epoll.c", "scr_loop_wsapoll.c"],
  "scr_stream_view.c": ["scr_net.c"],
  "scr_readline.c": ["scr_events.c"],
  "scr_regex.c": ["scr_assert.c"],
  "scr_stream.c": ["scr_events_emitter.c"],
  // The dyn destroy: its non-Error wrapper installs the inspect text into the json
  // hook, so it links the stream and inspect units (streamDyn gate).
  "scr_stream_dyn.c": ["scr_stream.c", "scr_inspect.c", "scr_json.c"],
  // request.destroy(dyn): the http destroy pair (scr_http.c) and the non-Error
  // wrapper (scr_stream_dyn.c, which links the stream and inspect units).
  "scr_http_dyn.c": ["scr_http.c", "scr_net.c", "scr_stream_dyn.c"],
  "scr_symbol.c": ["scr_assert.c"],
  // Object.getOwnPropertyDescriptor over an untyped key calls both the string-key answer and the symbol-key answer.
  "scr_dyn_gopd_any.c": ["scr_dyn_gopd.c", "scr_symbol.c"],
  // safeIntegers() answers a real BigInt and binds one back, so the
  // SQLite gate owes the linker the bigint unit — scr_big_parse,
  // scr_big_eq, scr_big_low_u64, scr_big_release, scr_dyn_from_big.
  // The alternative was to refuse safeIntegers, which would have made
  // every INTEGER past 2^53 read back as a rounded double: a wrong
  // answer where better-sqlite3 has a right one.
  "scr_sqlite.c": ["scr_bigint.c"],
  // node:sqlite: bigint columns and binds, Symbol-keyed members, its
  // iterator helpers' method calls and backup()'s promise.
  "scr_node_sqlite.c": ["scr_bigint.c", "scr_symbol.c", "scr_dyn_invoke.c", "scr_async_dyn.c"],
  // scr_url_params.c retains/releases the ScrUrl its getter came off, so
  // the searchParams gate implies the url one. Measured: scr_url_release,
  // scr_url_retain.
  "scr_url_params.c": ["scr_url.c"],
  "scr_tls.c": ["scr_dyn_handle.c", "scr_http.c", "scr_net.c", "scr_tls_ca.c"],
  "scr_ws_client.c": ["scr_net.c", "scr_url.c", "scr_websocket.c"],
  "scr_ws_global.c": ["scr_tls.c", "scr_url.c", "scr_ws_client.c"],
  "scr_ws_dispatch.c": ["scr_net.c", "scr_url.c", "scr_websocket.c", "scr_ws_client.c", "scr_ws_global.c"],
  "scr_zlib_island.c": ["scr_zlib.c"],
  // The streaming decompressors: zlib on one side (inflate, inflateReset,
  // inflateEnd), the Transform machinery on the other
  // (scr_stream_new_transform, scr_stream_push, scr_stream_transform_done,
  // scr_stream_flush_done, scr_stream_destroy_done, scr_stream_set_ext).
  // The conjunction seam, scr_http_body.c's shape — split out precisely
  // so neither half pays for a program that uses only the other.
  "scr_zlib_stream.c": ["scr_stream.c", "scr_zlib.c"],
  // The BigInt view renderer names BOTH the inspect helpers (scr_insp_*)
  // and the bigint element reader, so it is gated on the two together
  // (scr_cipher_key.c's shape). scr_bigint.c must not name scr_insp_*: it
  // is linked by any program that reaches a bigint, inspect or not.
  "scr_bigint_inspect.c": ["scr_bigint.c", "scr_inspect.c"],
  // The buffer value unit (Buffer and Blob values, and the direct Buffer.from over untyped operands)
  // names the dispatch unit, the ext helpers and the async unit; index.ts widens those gates to it.
  "scr_buffer_val.c": ["scr_async_dyn.c", "scr_dyn_ext.c", "scr_dyn_invoke.c"],
};

/** The edges an SCR_DYNAMIC build ADDS (the island exists only there, and
 * scr_regex.c's host hooks reach for its JSContext only under the define). */
const RUNTIME_UNIT_DEPS_DYNAMIC: Readonly<Record<string, readonly string[]>> = {
  "scr_fetch.c": ["scr_http.c", "scr_island.c", "scr_net.c", "scr_net_island.c", "scr_tls.c", "scr_url.c"],
  "scr_fetch_curl.c": ["scr_island.c"],
  "scr_inspect_island.c": ["scr_inspect.c", "scr_island.c"],
  "scr_island.c": ["scr_url.c", "scr_urj_reason.c", "scr_web.c"],
  "scr_net_island.c": ["scr_http.c", "scr_island.c", "scr_net.c", "scr_tls.c"],
  "scr_regex.c": ["scr_island.c"],
  "scr_web.c": ["scr_island.c"],
  "scr_zlib_island.c": ["scr_island.c"],
};

/** Every unit either table can name — the test asserts these all exist. */
export function runtimeUnitDeps(dynamic: boolean): Readonly<Record<string, readonly string[]>> {
  if (!dynamic) return RUNTIME_UNIT_DEPS;
  const merged: Record<string, string[]> = {};
  for (const [unit, deps] of Object.entries(RUNTIME_UNIT_DEPS)) merged[unit] = [...deps];
  for (const [unit, deps] of Object.entries(RUNTIME_UNIT_DEPS_DYNAMIC)) {
    merged[unit] = [...new Set([...(merged[unit] ?? []), ...deps])];
  }
  return merged;
}

/** Fail the build at SELECTION time, with the gate story, rather than at the
 * linker with a bare symbol name. `units` may be full paths or basenames;
 * anything that is not a runtime `.c` is ignored (vendor sources, the
 * program TU, cached objects). */
export function assertRuntimeUnitsClosed(
  units: readonly string[],
  dynamic: boolean,
  what: string,
): void {
  const table = runtimeUnitDeps(dynamic);
  const rtDir = runtimeSrcDir();
  const selected = new Set(
    units
      .filter((u) => u.endsWith(".c") && (u === basename(u) || dirname(u) === rtDir))
      .map((u) => basename(u)),
  );
  const missing: string[] = [];
  for (const unit of selected) {
    for (const dep of table[unit] ?? []) {
      if (!selected.has(dep)) missing.push(`${unit} needs ${dep}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `scriptc bug: the runtime link set for ${what} is not closed — ` +
        `${missing.length} unit${missing.length === 1 ? "" : "s"} would reach a symbol nobody links:\n` +
        missing.map((m) => `  ${m}`).join("\n") +
        `\n\nA runtime unit's link gate in backend/cc.ts must imply the gate of every unit it ` +
        `calls into (RUNTIME_UNIT_DEPS holds the measured graph). Widen the gate that selects the ` +
        `missing unit, or move the cross-unit call into a TU gated on both halves — the ` +
        `scr_cipher_key.c / scr_inspect_island.c pattern. Left alone this surfaces as ` +
        `"lld-link: undefined symbol" with no gate named.`,
    );
  }
}

/** The pinned quickjs-ng snapshot under packages/runtime/vendor/quickjs-ng
 * (see vendor/README.md — update both together). Keys the archive cache so
 * a vendor bump can never reuse a stale engine build. */
const QJS_COMMIT = "3c8f3d68953955950074c41c6e4d999562ae82a7";

/** Revision of the one local change to the vendored engine (quickjs.c's lre_* hooks answer a NULL opaque; see vendor/README.md).
 * Keys the engine archive cache and the runtime fingerprint, so a stale archive built from the unmodified hooks is never reused. */
const QJS_LOCAL_PATCH = "lre-null-opaque-1+objlike-1+objwalk-1+enterhook-2";

/** The pinned mbedTLS snapshot under packages/runtime/vendor/mbedtls (see
 * vendor/README.md — update both together). Keys the archive cache so a
 * vendor bump can never reuse a stale TLS build, and joins the runtime
 * fingerprint so cached binaries re-key too. */
const MBEDTLS_VERSION = "3.6.7";

/** The pinned zlib snapshot under packages/runtime/vendor/zlib (see
 * vendor/README.md — update both together). Keys the per-target object
 * cache and joins the runtime fingerprint. Host builds never compile it —
 * they keep the historical system `-lz` link; the vendored copy exists so
 * zlib-using programs CROSS-compile and build with zig cc (zig has no sysroot libz). */
const ZLIB_VERSION = "1.3.1";
/** The vendored SQLite amalgamation's version — see vendor/README.md for
 * the release's published SHA3-256 and how it was checked. Bumping this
 * re-keys the object cache; the source itself must be re-fetched. */
const SQLITE_VERSION = "3.53.4";

/** Where the program units' objects are kept between two links of one program (--pgo-run: the plain link, then the ordered one), and how
 * many of them each link took from there. A unit is found again only under the same flags, header and bytes. */
export interface UnitStore {
  dir: string;
  compiled: number;
  reused: number;
}

export interface CcOptions {
  /** Keep the program units' objects here and take them from here; the binary cache is not read, so this link really happens. */
  unitStore?: UnitStore;
  /** Path of the generated (or hand-written) program TU: a .c file, or the
   * LLVM backend's .ll — clang compiles IR text natively on the same
   * command line, so both ride this one seat. */
  cPath: string;
  /** The program's REMAINING translation units, when the emitter split it.
   * Empty (the default) for every program under the split threshold, which
   * keeps their command line byte-identical.
   *
   * They ride the same `zig cc` invocation as `cPath` rather than separate
   * `-c` calls on purpose: zig's driver already schedules one cc1 job per C
   * input across its thread pool, measured at 6x the work for 1.42x the
   * wall on six cores. Handing it N inputs is exactly as parallel as N
   * processes and does not need a scheduler here. */
  programUnits?: readonly string[];
  /** The shared header a split program's units include. Never an input on
   * the command line — the `#include` reaches it — but its bytes join the
   * build-cache key, because a declaration can move without any unit's
   * bytes moving. */
  programHeader?: string;
  /** Path of the native executable to produce. */
  outPath: string;
  /** Build with ASan + the runtime RC audit (test/debug lane). */
  sanitize?: boolean;
  /** --layout-profile: instrument every compiled unit (the program, the runtime, the vendored caches) with sanitizer-coverage guards
   * and link the profiler unit (scr_layout_prof.c) that owns the callbacks. The coverage flag is COMPILE-ONLY by construction: it is
   * on the compile argv and never on the link argv, because clang links its own sanitizer runtime (whose weak callbacks would shadow
   * ours) whenever the flag reaches the link. */
  layoutProfile?: boolean;
  /** --layout-order: the order file the emitters already applied; here it only feeds a linker that supports an ordering file. */
  layoutOrder?: string;
  /** Additional native archives/objects, appended after the generated
   * program TU so their symbols resolve outbound FFI calls. */
  linkInputs?: readonly string[];
  /** Driver-neutral system library names, emitted as `-l<name>` after
   * linkInputs. */
  systemLibraries?: readonly string[];
  /** Embed the dynamic-island engine (--dynamic): compiles scr_island.c,
   * defines SCR_DYNAMIC, and links the cached libqjs.a. Off = the static
   * default, byte-identical to builds predating the flag. */
  dynamic?: boolean;
  /** Link the embedded engine WITHOUT the --dynamic lane (SCR_ENGINE): set
   * by the frontend when a non-foldable Function-constructor site lowers to
   * the engine (lower-engine-fn.ts). Only scr_island.c and its engine
   * surface compile; every other unit keeps its static build. */
  engine?: boolean;
  /** The engine marshals a class instance (scr_island.c SCR_ISL_INST): the dispatch units link with it and the island carries the crossing. */
  islInst?: boolean;
  /** The program contains a regex construct (index.ts detects it on the
   * IR): compiles scr_regex.c and links the vendored libregexp — as cached
   * standalone objects in static builds, from the engine archive under
   * --dynamic (one libregexp per binary; its host hooks want the island's
   * JSContext there). Off = regex-free: the command line is exactly the
   * historical one, so regex-free binaries cannot change by a byte. */
  regex?: boolean;
  /** The program compares strings by the CLDR root collation (moduleUsesCollate): compiles scr_collate.c and its tables.
   * Always with `regex` (the unit uses the lre normalizer). */
  collate?: boolean;
  /** The program uses one of the copying/typed-array bridge intrinsics
   * implemented in scr_copying.c (index.ts detects them on the IR).
   * Off keeps that optional TU out of unrelated binaries. */
  copying?: boolean;
  /** The link switch for scr_coro.c (the stackless async lane): the module
   * emitted at least one coroutine. Computed with coroPlans() -- the SAME
   * call the emitter makes -- because a link line that disagrees with the
   * emitted TU is either an undefined symbol or 4,608 dead bytes in every
   * binary that never suspends. Off only under the opt-out
   * SCRIPTC_STACKLESS=0, where coroPlans() returns empty; the lane ships ON,
   * so this is ON for every module that emits a coroutine at all. */
  coro?: boolean;
  /** The embedded npm graph references fetch (index.ts detects it on the
   * IR): compiles the NATIVE fetch bridge (scr_fetch.c over scr_net +
   * scr_tls + scr_http's client parser + zlib — the socket units join
   * the link implicitly, no libcurl anywhere), which builds for every
   * target the socket units reach: hosts, linux cross, win32 cross. Only
   * meaningful under `dynamic`; fetch-free builds keep their exact link
   * line. SCRIPTC_FETCH_CURL=1 selects the retired curl reference instead
   * (scr_fetch_curl.c + system libcurl on hosts / the generated soname
   * stub on linux cross targets — ensureCurlStub), kept compilable for
   * one release as the flip's reference. */
  fetch?: boolean;
  /** The embedded npm graph imports node:http or node:https (index.ts
   * detects it on the IR): compiles the island's http/https client
   * bridge (scr_net_island.c) and implies the socket units into the
   * link, exactly like fetch. The emitted main calls
   * scr_net_island_install on the same predicate (native-fetch builds
   * also register it from scr_fetch_install). */
  netIsland?: boolean;
  /** The program uses zlib (index.ts detects zlib.* libCalls on the IR):
   * compiles scr_zlib.c — the regex/curl gating precedent, so zlib-free
   * binaries keep their exact link line. Host builds link the SYSTEM libz
   * (macOS ships it), byte-identical to the historical line; cross targets
   * compile the vendored zlib per target instead (ensureZlibObjects — zig
   * has no libz in its sysroots). Compressed bytes may differ between the
   * system and vendored libraries, which is why the corpus only ever
   * compares round-trips and fixed-blob inflation, never raw deflate
   * output. */
  zlib?: boolean;
  /** The program builds a STREAMING zlib decompressor — createUnzip /
   * createGunzip / createInflate / createInflateRaw (moduleUsesZlibStream
   * on the IR): compiles scr_zlib_stream.c, the bridge unit that hangs a
   * persistent z_stream off a Transform. Gated on its own use rather than
   * folded into either half it joins, the scr_http_body.c pattern — a
   * gunzipSync-only program must not owe the linker scr_stream.c, and a
   * stream program with no zlib must not owe it libz. Implies BOTH `zlib`
   * and `stream`: ir/nodes.ts guarantees it (every one of the four fns
   * starts with "zlib." for moduleUsesZlib, and moduleUsesStream reads
   * the same isZlibStreamFn predicate), and RUNTIME_UNIT_DEPS holds the
   * edge so a gate that drifts fails at SELECTION with the gate named,
   * not at the linker with a bare symbol. */
  zlibStream?: boolean;
  /** The multi-byte WHATWG decoders (gbk, gb18030, big5, euc-jp, iso-2022-jp, shift_jis, euc-kr): compiles
   * scr_text_mb.c and its index tables, only for a program that constructs one of these codecs by a constant label. */
  textMb?: boolean;
  /** The stream.destroyDyn gate: scr_stream_dyn.c (links stream + inspect). */
  streamDyn?: boolean;
  /** The http.clientDestroyDyn gate: scr_http_dyn.c (implies scr_stream_dyn.c). */
  httpDyn?: boolean;
  bigint?: boolean;
  asym?: boolean;
  /** The program can hold an ML-KEM key (moduleUsesMlkem): link its arithmetic instead of the stub. */
  mlkem?: boolean;
  rsaPubEnc?: boolean;
  cipher?: boolean;
  /** The program uses node:assert (index.ts detects assert.* libCalls on
   * the IR): compiles scr_assert.c — the zlib gating precedent, so
   * assert-free binaries keep their exact size class. scr_regex.c calls
   * the assert throw/inspect helpers (assert.match lives there) and
   * scr_symbol.c calls the equality message assemblers (assert.eqSym
   * lives there), so the regex and symbol switches also pull this
   * file. */
  assert?: boolean;
  /** The program uses util.inspect/format (index.ts detects insp.*
   * libCalls on the IR): compiles scr_inspect.c — the assert gating
   * precedent, so inspect-free binaries keep their exact size class. */
  inspect?: boolean;
  /** The program dispatches prototype methods on dyn receivers (index.ts
   * detects dynInvoke nodes / dyn.defineProp(s) libCalls on the IR):
   * compiles scr_dyn_invoke.c — the assert gating precedent, so
   * dispatch-free binaries keep their exact size class. */
  dynInvoke?: boolean;
  /** The emitted code names scr_dyn_objinst_member_get_lit (index.ts reads the emitted text): compiles scr_dyn_oim.c. */
  dynOim?: boolean;
  /** The program declares a class a dyn box can hold (moduleUsesDynClass): compiles scr_dyn_class.c. */
  dynClass?: boolean;
  /** The program holds a libCall of the checked-dynamic extensions unit (index.ts
   * detects them on the IR): compiles scr_dyn_ext.c — the fs callback forms,
   * Buffer.concat/isBuffer over dyn, loose equality over dyn, error errno reads. */
  dynExt?: boolean;
  /** The program uses dyn-element array operations (pop/shift/join/splice/sort, the spread and apply forms): compiles scr_array_dyn.c. */
  dynArr?: boolean;
  /** The program freezes an array or guards the writes of one (moduleUsesFrozenArrays): compiles scr_array_frozen.c. */
  frozenArr?: boolean;
  /** The program holds a buffer module value (dyn.bufferValue): compiles scr_buffer_val.c. */
  bufferVal?: boolean;
  /** The program can write a named own property onto a bytes value (moduleUsesBytesOwn): compiles scr_bytes_own.c. */
  bytesOwn?: boolean;
  /** The program uses the diagnostics_channel surface (index.ts detects
   * dc.* libCalls on the IR): compiles scr_dc.c — pure data structure
   * over the checked-dynamic tree (no loop hooks, no install), cross-compiles everywhere.
   * Channel-free binaries keep their exact size class. */
  dc?: boolean;
  /** The program uses the checked-dynamic async surfaces
   * (moduleUsesDynAsync on the IR, or the dynInvoke/dc gates — their TUs
   * call into this one): compiles scr_async_dyn.c — dyn-promise
   * reactions, AsyncLocalStorage, the unhandledRejection/warning
   * process events. */
  dynAsync?: boolean;
  /** `for await` over a checked-dynamic value: compiles scr_dyn_aiter.c in. */
  dynAiter?: boolean;
  /** The program reads WebCrypto (moduleUsesWebCrypto on the IR: the dyn.webCrypto
   * libCall): compiles scr_webcrypto.c, whose promises ride scr_async_dyn.c. */
  webCrypto?: boolean;
  /** The program uses the process-events surface (signal/exit listeners,
   * stdin events, for-await over stdin — moduleUsesProcessEvents on the
   * IR): compiles scr_events.c into the binary. Event-free binaries keep
   * their exact link line and size class. */
  events?: boolean;
  /** The program uses the node:events EventEmitter surface
   * (moduleUsesEmitter on the IR): compiles scr_events_emitter.c into the
   * binary — the events gating precedent, but pure data structure (no
   * loop hooks, no install), so it cross-compiles everywhere win32
   * included. Emitter-free binaries keep their exact link line. */
  emitter?: boolean;
  /** The program uses ES Symbol values (moduleUsesSymbol on the IR):
   * compiles scr_symbol.c into the binary — the emitter gating precedent:
   * pure data structure (no loop hooks, no install; the Symbol.for
   * registry initializes lazily), so it cross-compiles everywhere.
   * Symbol-free binaries keep their exact link line. */
  symbol?: boolean;
  /** The program can hold a primitive-wrapper subclass instance or relink a prototype (moduleUsesWrapWatch): compiles the wrapper
   * cache's epoch bookkeeping in (-DSCR_WRAP_WATCH). Other programs keep the dyn insertion path unchanged. */
  wrapWatch?: boolean;
  /** A loop reuses an earlier call result (ir/call-reuse.ts): the dyn call door compiles in (-DSCR_CALLREUSE) with scr_callreuse.c. */
  callReuse?: boolean;
  /** A loop copies the bytes of an earlier writer call (ir/byte-copy.ts): links scr_bytecopy.c. */
  byteCopy?: boolean;
  /** The program clones an emitter (moduleUsesEmitterFork): listener tables are objects two emitters can share (-DSCR_EE_SHARED). */
  eeShared?: boolean;
  /** The program may ask util.inspect / util.format for colors (moduleUsesInspColors): compiles the stylize paths in (-DSCR_INSP_COLORS). */
  inspColors?: boolean;
  /** The program converts a function value to its source text (moduleUsesFnText
   * on the IR): compiles scr_fntext.c into the binary. Other programs keep
   * their exact link line. */
  fntext?: boolean;
  /** Pull scr_weak.c in. Set from moduleUsesWeakMap; a program with no
   * WeakMap keeps its exact link line and its exact scr_bytes_release. */
  weak?: boolean;
  /** The program uses the WHATWG URL surface (moduleUsesUrl on the IR):
   * compiles scr_url.c into the binary.
   *
   * The unit was UNCONDITIONAL until it was weighed. A hello-world links
   * the whole parser and cannot reach a line of it: dropped from its link
   * set the same program links CLEAN, 637,952 bytes against 654,336 —
   * 16,384 bytes, four win32 pages, on EVERY binary in the project. It is
   * also the unit that CROSSED the static size class (68f2e12b put 145
   * lines of base-URL resolution in it and took a hello-world from
   * 645,632 to 649,216 past a 646,000 bound), which is what makes the
   * gate a size FIX and not a size tidy-up.
   *
   * Six units call in — scr_http.c, scr_url_params.c, scr_ws_client.c and
   * scr_ws_global.c always, scr_fetch.c and scr_island.c under
   * SCR_DYNAMIC — so the derived `url` below closes over their gates and
   * RUNTIME_UNIT_DEPS carries the measured edges. The scr_abort.c
   * precedent applies exactly: gate the unit, and the size class holds. */
  url?: boolean;
  /** The program uses the URLSearchParams surface (moduleUsesSearchParams
   * on the IR): compiles scr_url_params.c into the binary — the symbol
   * gating precedent: pure data structure (no loop hooks, no install),
   * cross-compiles everywhere. sp-free binaries keep their exact link
   * line. The unit retains/releases the ScrUrl its getter came off, so
   * this gate IMPLIES the url one (see the derived `url`). */
  searchParams?: boolean;
  /** The program uses the node:querystring surface (moduleUsesQs on the
   * IR): compiles scr_qs.c into the binary — the searchParams gating
   * precedent: pure data transforms (no loop hooks, no install),
   * cross-compiles everywhere. qs-free binaries keep their exact link
   * line (escape-only programs ride the always-linked component encoder
   * and never flip this). */
  qs?: boolean;
  /** The program uses the node:stream class surface (moduleUsesStream on
   * the IR): compiles scr_stream.c into the binary — always alongside
   * scr_events_emitter.c, which moduleUsesEmitter answers true for
   * whenever this does (the stream classes root at the emitter). Pure
   * data structure plus the loop's deferred-tick hook — no poller, so it
   * cross-compiles everywhere win32 included. */
  stream?: boolean;
  /** The program uses the node:net surface (moduleUsesNet on the IR):
   * compiles scr_net.c into the binary — the events gating precedent, so
   * net-free binaries keep their exact link line. */
  net?: boolean;
  /** The program has a `childStream`-typed slot (moduleUsesChildStream on
   * the IR): pulls in scr_dyn_handle.c, whose child-stdio ops let
   * `child.stdout` cross into the checked-dynamic tree. The STREAM itself
   * lives in the always-linked scr_child.c; only the dyn ops are gated,
   * and they must be, because they use that unit’s listener adapters —
   * an always-linked TU referencing a gated one is an undefined symbol in
   * every handle-free binary. */
  childStream?: boolean;
  /** The program uses the node:http server surface (moduleUsesHttpServer
   * on the IR): compiles scr_http.c — always alongside scr_net.c, which
   * moduleUsesNet answers true for whenever this does. */
  http?: boolean;
  /** The program uses the REAL node:http2 surface (moduleUsesHttp2 on
   * the IR): compiles scr_http2.c — always alongside scr_net.c, which
   * moduleUsesNet answers true for whenever this does. */
  http2?: boolean;
  /** The program uses the node:dgram or node:dns surface (moduleUsesDgram
   * on the IR): compiles scr_dgram.c into the binary — the net gating
   * precedent, so dgram-free binaries keep their exact link line. */
  dgram?: boolean;
  /** The program uses fs.watch (moduleUsesFsWatch on the IR): compiles
   * scr_watch.c into the binary — the net gating precedent, so watch-free
   * binaries keep their exact link line. */
  watch?: boolean;
  /** The program opens an fs/promises FileHandle (moduleUsesFileHandle on
   * the IR): compiles scr_filehandle.c in. Gated for SIZE — the always-
   * linked units have no dead stripping on these targets. */
  fileHandle?: boolean;
  /** The program pipes a Readable INTO a ClientRequest
   * (moduleUsesHttpPipe on the IR): compiles scr_http_pipe.c in. Gated so
   * that a plain http program does not have to link scr_stream.c — the
   * adapter references both sides, and there is no dead stripping here. */
  httpPipe?: boolean;
  /** The program puts an IncomingMessage in a `Readable` slot (the
   * `http.reqBodyStream` libCall on the IR): compiles scr_http_body.c in,
   * and IMPLIES both halves it bridges (scr_http.c, scr_stream.c). Gated
   * for the httpPipe reason, plus one this direction adds: the program can
   * reach the conversion without ever spelling `new Readable`, so
   * moduleUsesStream may legitimately answer false while this unit needs
   * scr_stream.o. */
  httpBody?: boolean;
  /** The program passes an AbortSignal to http.request (the
   * `http.clientSignal` libCall on the IR): compiles scr_abort_http.c in,
   * and IMPLIES both halves it wires (scr_abort.c, scr_http.c) so the link
   * set stays closed. The seam is a separate TU for the httpPipe reason —
   * an abort-free http program and an http-free AbortController program
   * must each link without the other unit. */
  abortHttp?: boolean;
  /** Compiles scr_http_agentlike.c in: a program's own agent on a request. */
  agentLike?: boolean;
  /** The program uses node:test (moduleUsesNodeTest on the IR): compiles
   * scr_test.c into the binary — the net gating precedent, so test-free
   * binaries keep their exact link line. */
  nodeTest?: boolean;
  /** The program uses the node:tls or node:https surface (moduleUsesTls on
   * the IR): compiles scr_tls.c and links the vendored mbedTLS archive
   * (built lazily like the engine archive, cached per flavor). Always
   * alongside scr_net.c and scr_http.c, which moduleUsesNet /
   * moduleUsesHttpServer answer true for whenever this does. TLS-free
   * binaries keep their exact link line and never compile mbedTLS. */
  tls?: boolean;
  /** The program takes globalThis.WebSocket as a value (moduleUsesWsGlobal
   * on the IR): compiles the WebSocket client family - scr_websocket.c
   * (the RFC 6455 frame codec), scr_ws_client.c (the dial and the pump)
   * and scr_ws_global.c (the API-object glue the emitted record drives).
   * Implies the net/http/tls triple the fetch gate pulls, for the same
   * reasons: the codec dials over scr_net, a WebSocket that could not
   * reach wss:// would not be one, and scr_tls.c's https half calls into
   * scr_http.c unconditionally. Programs that never name the global keep
   * their exact link line and never build mbedTLS. */
  wsGlobal?: boolean;
  /** The program's WebSocket init bag carries a `dispatcher` this compiler
   * DELEGATES to (moduleUsesWsDispatch on the IR): compiles
   * scr_ws_dispatch.c, which builds undici's request-options record and
   * its ten-member handler as checked-dynamic values and hands the upgrade
   * to the program. Gated apart from `wsGlobal` because that surface is
   * not free and a WebSocket program with no dispatcher must not carry it;
   * it IMPLIES wsGlobal, since the unit mints the API handle. */
  wsDispatch?: boolean;
  /** The program uses the CA-store introspection surface (moduleUsesTlsCa
   * on the IR — getCACertificates / rootCertificates /
   * setDefaultCACertificates): compiles scr_tls_ca.c, plain PEM-block
   * bookkeeping with NO mbedTLS dependency, so an introspection-only
   * binary never builds the archive. The unit also compiles whenever
   * `tls` does — scr_tls.c consults its default-set override for the
   * client trust anchors. */
  tlsCa?: boolean;
  /** The program has an abortSignal-typed slot anywhere
   * (moduleUsesAbortSignal on the IR): compiles scr_abort.c into the
   * binary. The unit was UNCONDITIONAL while it was forty lines of pure
   * refcount, and that was affordable only while it stayed forty lines:
   * the link line carries no -ffunction-sections and no --gc-sections, so
   * a measured ten lines added to it grew a stream-free hello-world from
   * 642 048 to 642 560 bytes -- 512 bytes on EVERY binary in the project,
   * including ones that have never heard of a signal. The value surface
   * that follows is several hundred lines, so the unit moves behind a gate
   * FIRST and the behaviour lands after, free. Signal-free binaries keep
   * their exact size class; nothing outside scr_abort.c references its
   * symbols, so the emitted TU is the only caller and it names them
   * exactly when an abortSignal-typed slot exists. */
  abortSignal?: boolean;
  /** The program has an `event`-typed slot or an evt.* libCall anywhere
   * (moduleUsesEvent on the IR): compiles scr_event.c (which implies
   * scr_abort.c) and defines SCR_ABORT_EV for the whole TU set, so
   * scr_abort.c builds its Event-aware dispatch. Without it scr_abort.c
   * compiles to the byte-identical pre-Event object. */
  event?: boolean;
  /** The program calls timers/promises setTimeout with a value or options
   * (tp.setTimeoutV*): compiles scr_tp_value.c (implies scr_abort.c, scr_async_dyn.c). */
  tpValue?: boolean;
  /** The program has a static-fetch value anywhere
   * (moduleUsesFetchStatic on the IR): compiles scr_fetch_static.c, and
   * with it the whole net/http/tls/url/zlib stack it stands on. The gate
   * is why a program that never writes `fetch` pays nothing for it —
   * which matters more here than for any other unit in this table,
   * because linking it pulls in mbedTLS. */
  fetchStatic?: boolean;
  /** The program WRITES a dispatcher onto a RequestInit
   * (moduleUsesFetchDispatch on the IR): compiles scr_fetch_dispatch.c.
   * Apart from `fetchStatic` exactly as `wsDispatch` is apart from
   * `wsGlobal` -- the delegation drags the whole checked-dynamic object
   * surface (a dyn object per request, ten dyn closures per hop), and a
   * fetch program with no proxy must not pay for any of it. */
  fetchDispatch?: boolean;
  /** Response.body (moduleUsesFetchBody on the IR): compiles scr_fetch_body.c. */
  fetchBody?: boolean;
  /** The program holds a SQLite handle or calls one of the `sqlite.*`
   * libCalls (moduleUsesSqlite on the IR): compiles scr_sqlite.c AND the
   * vendored SQLite amalgamation (vendor/sqlite/sqlite3.c, cached per
   * flavor like zlib's objects).
   *
   * No gate in this table matters more. The amalgamation is 269,649
   * lines and its object is larger than every other runtime unit put
   * together — an unconditional link would roughly double a hello-world.
   * A SQLite-free program must produce a byte-identical binary to the
   * one it produced before this option existed, which is proved by md5
   * against a build of the same entry at the previous revision. */
  sqlite?: boolean;
  /** The program mints better-sqlite3's checked-dynamic VALUE surface
   * (moduleUsesSqliteValue on the IR): compiles scr_sqlite_value.c.
   *
   * Separate from `sqlite` above, and narrower: the typed lane needs none
   * of it, so a program that keeps the namespace's type from the import
   * to the construction keeps its exact bytes. Implies `sqlite` — the
   * value surface calls the same entry points — but never the reverse. */
  sqliteValue?: boolean;
  /** The program loads node:sqlite (moduleUsesNodeSqlite on the IR):
   * compiles scr_node_sqlite.c over the same vendored amalgamation, with
   * the units its dyn surface calls. */
  nodeSqlite?: boolean;
  /** The program holds an RTCPeerConnection or an RTCDataChannel
   * (moduleUsesWrtc on the IR): compiles scr_wrtc.c. Six functions over
   * two refcount words today, but gated all the same -- the units that
   * will hang off it (ICE, DTLS, SCTP) are not small, and a
   * WebRTC-free program must keep its exact link line and its exact
   * bytes. */
  wrtc?: boolean;
  /** The program holds a Date VALUE (moduleUsesDate on the IR): compiles
   * scr_date.c. Four functions over a refcount-only struct -- nothing
   * constructs one, but a declared shape still emits its release calls
   * and its box adapters. */
  date?: boolean;
  /** The program formats a Date as text (moduleUsesDateFmt): compiles
   * scr_date_fmt.c and the generated zone-name table scr_date_zones.c. */
  dateFmt?: boolean;
  /** The program reads local time (moduleUsesDateTz): compiles the zone database
   * scr_date_tz.c + scr_date_tzdb.c; without it scr_date_tz_stub.c stands in. */
  dateTz?: boolean;
  /** The program formats a Date with a locale/options bag (moduleUsesDateIntl): compiles scr_date_intl.c and the
   * date formatter over the ICU locale data (scr_dtf.c, scr_dtpg.c, scr_dtfmt.c, scr_cal.c, scr_dtz.c, scr_zone.c,
   * scr_rbnf.c, scr_dtloc.c), with the data unit icuDate asks for. */
  dateIntl?: boolean;
  /** What the program asks of the ICU locale data (moduleIcuUse, spelt as flags so they ride the build-cache
   * metadata): icuNf links the number formatter (scr_nf.c, scr_locale.c, scr_ures.c) with a generated data unit
   * cut to the packages (icuCurr, icuUnit, icuZone) and the languages (one `icuLang.<code>` flag each, or icuAll)
   * the program names. */
  icuNf?: boolean;
  icuCurr?: boolean;
  icuUnit?: boolean;
  icuZone?: boolean;
  /** the date formatter (scr_dtf.c over the ICU data: calendars, patterns, zone names) */
  icuDate?: boolean;
  icuAll?: boolean;
  /** A Date and an `unknown` meet (moduleUsesDateDyn): compiles scr_date_dyn.c. */
  dateDyn?: boolean;
  /** A process.stdout / process.stderr value is boxed into the dyn tree (moduleBoxesProcStream): compiles scr_proc_dyn.c. */
  procDyn?: boolean;
  /** A URL can reach the dynamic tree (moduleBoxesUrl): links scr_url_dyn.c. */
  urlDyn?: boolean;
  /** A static array can cross into a dyn slot (moduleUsesDynView): compiles scr_dyn_view.c, the live array view. */
  dynView?: boolean;
  /** The program holds a named stdlib handle, `Blob` or `PromiseConstructor`
   * (moduleUsesOpaque on the IR): compiles scr_opaque.c. Four functions over a
   * refcount-only struct plus the PromiseConstructor singleton -- a declared
   * shape still emits its release calls and its box adapters. */
  opaque?: boolean;
  /** The program reaches Object.getPrototypeOf / Object.prototype / Object(x) over a dyn / `Object` as a value (moduleUsesDynProto):
   * compiles scr_dyn_proto.c, the prototype sentinels, wrapper objects and builtin function values. */
  dynProto?: boolean;
  /** The program has a promise rejection path and holds dyn values (moduleUsesUrjReason): compiles scr_urj_reason.c, the reader that names a
   * non-scalar rejection reason in the unhandled-rejection report. Always linked beside the engine. */
  urjReason?: boolean;
  /** The program lowers Object.getOwnPropertyDescriptor over a dyn receiver (moduleUsesDynGopd): compiles scr_dyn_gopd.c. */
  dynGopd?: boolean;
  /** The program lowers Object.getOwnPropertyDescriptor over an untyped key (moduleUsesDynGopdAny): compiles scr_dyn_gopd_any.c beside the string and symbol units. */
  dynGopdAny?: boolean;
  /** The program can read the Promise constructor value's statics (moduleUsesPromiseStatics): compiles scr_promise_static.c beside
   * the dyn promise unit. */
  promiseStatics?: boolean;
}

/** Structured compiler-driver failure. Most callers still let this surface
 * as an internal build error; the TypeScript compiler pipeline recognizes it
 * when an outbound FFI profile is active and turns user-controlled native
 * link failures into SC5004. */
export class CcCompileError extends Error {
  constructor(
    readonly driver: string,
    readonly stderr: string,
    message: string,
  ) {
    super(message);
    this.name = "CcCompileError";
  }
}

export function runtimeSrcDir(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("@scriptc/runtime/package.json")), "src");
}

/* ── alternate C compiler (SCRIPTC_CC) and cross target (SCRIPTC_TARGET) ──────────
 * SCRIPTC_CC=zigcc swaps the compiler driver to `zig cc` (clang underneath, with
 * zig's bundled sysroots — the door to cross-compiling). Unset or
 * SCRIPTC_CC=clang is the default. Host Linux adds the two glibc requirements
 * that macOS does not need: -D_GNU_SOURCE while compiling, and -lm after all
 * link inputs. Other hosts keep the historical bare-clang command line.
 *
 * SCRIPTC_TARGET=<triple> (zigcc only — plain clang has no cross sysroots here)
 * adds `-target <triple>` to every compile. Linux-gnu triples also add
 * -D_GNU_SOURCE: glibc hides POSIX/GNU declarations (kill, realpath, stpcpy,
 * arc4random_buf, posix_spawn_file_actions_addchdir_np, ...) under plain
 * -std=c11, where macOS exposes everything by default. Pin the glibc minor
 * in the triple (e.g. aarch64-linux-gnu.2.36) so the binary runs on the
 * differential container's distro (see docs/linux-port.md).
 *
 * Fetch is NATIVE everywhere (scr_fetch.c over the socket units — no
 * libcurl), so it cross-compiles wherever net/http/tls do, win32
 * included. The retired curl reference (SCRIPTC_FETCH_CURL=1) keeps the
 * historical host -lcurl link and the linux-gnu import-STUB arm (soname
 * libcurl.so.4 — see ensureCurlStub). The event-loop units
 * (net/http/dgram/watch) cross-compile to Linux: the readiness poller is
 * the scr_platform.h contract with kqueue and epoll backends; libregexp,
 * zlib, mbedTLS, and the engine archive (--dynamic) build per target
 * (ensureLreObjects / ensureZlibObjects / ensureTlsArchive /
 * buildEngineArchiveCross — host zlib builds still link the system libz,
 * byte-identically).
 * Windows triples (x86_64-windows-gnu, mingw-w64 headers and CRT via zig)
 * have no gates left: events, net/http, fetch, watch, zlib, dgram/dns,
 * tls, and the engine archive (--dynamic) all build per target through
 * their win32 arms (mbedTLS compiles unchanged for the triple — its own _WIN32
 * port covers entropy and timing; the archive link adds -lbcrypt for
 * BCryptGenRandom there). They additionally compile
 * scr_win.c, the win32 libc shim TU (stpcpy, arc4random_buf — see the
 * _WIN32 block in scr_runtime.h), linking -ladvapi32 for its CSPRNG
 * (RtlGenRandom) and GetUserNameA. Native zigcc builds (no SCRIPTC_TARGET)
 * support everything: same platform, same archives, just a different
 * driver binary. */
export interface CcDriver {
  /** The compiler argv prefix: ["clang"] (default) or ["zig", "cc"]. */
  argv: string[];
  /** The SCRIPTC_TARGET triple, or null for a host-native build. */
  target: string | null;
  /** Extra compile args the produced platform demands. */
  targetArgs: string[];
  /** Platform libraries appended after every object/archive input. */
  linkArgs: string[];
}

/** The x86-64 baseline of every emitted program (user decision, 2026-11-19): x86-64-v2 = SSE3, SSSE3, SSE4.1, SSE4.2, POPCNT, CMPXCHG16B. It makes
 * Math.floor / ceil / trunc one roundsd (the SSE2 sequence they replace is 12-17 instructions on every link of feMul's carry chain), and lets the
 * compiler use SSE4.1 blends and the rest of v2 anywhere. NOT supported: x86-64 CPUs without SSE4.1/4.2 and POPCNT, i.e. Intel before Nehalem
 * (2008: Core 2, Pentium Dual-Core, early Atom) and AMD before Bulldozer (2011: K8, K10 incl. Phenom II, Athlon II); such a CPU stops with an
 * illegal instruction. Nothing beyond v2 is assumed (no AVX, no AVX2, no FMA, no BMI), and aarch64 targets are untouched. clang spells the level
 * x86-64-v2 and zig cc x86_64_v2. */
const X86_V2_CLANG = "-march=x86-64-v2";
const X86_V2_ZIG = "-march=x86_64_v2";

/** Resolve native platform flags independently of the machine running tests,
 * so the host-Linux contract remains pinned on every development host. */
function nativePlatformArgs(platform: NodeJS.Platform, march: string | null): Pick<CcDriver, "targetArgs" | "linkArgs"> {
  return platform === "linux"
    ? { targetArgs: ["-D_GNU_SOURCE", ...(march === null ? [] : [march])], linkArgs: ["-lm"] }
    : { targetArgs: march === null ? [] : [march], linkArgs: [] };
}

export function resolveCc(
  env: NodeJS.ProcessEnv = process.env,
  hostPlatform: NodeJS.Platform = process.platform,
  hostArch: string = process.arch,
): CcDriver {
  const cc = env["SCRIPTC_CC"] ?? "";
  const target = env["SCRIPTC_TARGET"] ?? "";
  const hostX86 = hostArch === "x64";
  if (cc === "" || cc === "clang") {
    if (target !== "") {
      throw new Error(
        `SCRIPTC_TARGET=${target} requires SCRIPTC_CC=zigcc — the default clang path has no cross-target sysroots.`,
      );
    }
    return { argv: ["clang"], target: null, ...nativePlatformArgs(hostPlatform, hostX86 ? X86_V2_CLANG : null) };
  }
  if (cc !== "zigcc") {
    throw new Error(`unknown SCRIPTC_CC '${cc}' (supported: clang, zigcc)`);
  }
  if (target === "") return { argv: ["zig", "cc"], target: null, ...nativePlatformArgs(hostPlatform, hostX86 ? X86_V2_ZIG : null) };
  const linux = target.includes("linux");
  const x86 = target.startsWith("x86_64");
  return {
    argv: ["zig", "cc"],
    target,
    targetArgs: ["-target", target, ...(linux ? ["-D_GNU_SOURCE"] : []), ...(x86 ? [X86_V2_ZIG] : [])],
    linkArgs: linux ? ["-lm"] : [],
  };
}

/** The OS the produced binary runs on: the triple's OS under SCRIPTC_TARGET,
 * the host's otherwise — so platform-conditional link flags follow the
 * TARGET, not the machine running the compiler. Exported for compile()/
 * analyze(): the FRONTEND consults it too (path.sep / os.EOL literals and
 * the path-module binding follow the target — a win32 triple compiles
 * Node-on-Windows semantics, path.win32 backing the bare module). */
export function targetPlatform(driver: CcDriver): string {
  if (driver.target === null) return process.platform;
  if (driver.target.includes("linux")) return "linux";
  if (driver.target.includes("windows")) return "win32";
  return driver.target.includes("macos") || driver.target.includes("darwin") ? "darwin" : "other";
}

function vendorEngineDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "quickjs-ng");
}

async function fileExists(path: string): Promise<boolean> {
  return stat(path).then(
    (s) => s.isFile(),
    () => false,
  );
}

/* ---------------------------------------------------------------------------
 * VENDOR CACHE TOOLCHAIN STAMP -- a DETECTOR, deliberately not a cache key.
 *
 * vendor/.cache keys the DRIVER as at most one bit:
 *   (driver.argv.length === 1 && driver.argv[0] === "clang") ? "" : "-zigcc"
 * and three of the six cached units (libqjs.a, libmbedtls.a, curl-stub) carry
 * no driver component at all. A bit CLASSIFIES; it does not IDENTIFY. The two
 * zig installs on this host both spell "-zigcc" and share a directory, so an
 * object built by one is silently handed to the other -- observed as
 * libregexp.o/libunicode.o built eleven hours apart under an identical key,
 * the fresh one carrying a clang version banner and a .debug$S section and
 * the stale one carrying neither.
 *
 * Two guards do not cover this. Asserting the zig version protects what a run
 * COMPILES, not what a cache already holds; and vendor/.cache is gitignored,
 * so git status, the gate's dirty-worktree guard and treehash are all blind
 * to it. A run can be clean tree, pinned lane, treehash checked, and still
 * link a foreign object.
 *
 * WHY A DETECTOR AND NOT THE FIX. Widening the key is the fix, and it
 * invalidates every entry in every worktree at once, mid-series, for
 * everyone. This changes NO key: it writes a stamp beside the objects and
 * compares it on a hit. Nobody's cache is invalidated, no window is needed,
 * and it computes exactly the identity the key fix will need.
 *
 * ABSENCE READS UNKNOWN, NEVER MATCH. Caches populated before this existed
 * have no stamp. Treating a missing stamp as agreement would certify every
 * stale object already on the box -- "n/a is not 0", in the one place it
 * would do the most damage.
 *
 * Never throws: a detector that can fail a build is a worse defect than the
 * one it detects. SCRIPTC_VENDOR_CACHE_STRICT=1 upgrades a MISMATCH to an
 * error for a run that wants to refuse rather than report.
 */
const TOOLCHAIN_STAMP = ".toolchain";
const toolchainIds = new Map<string, string>();
const toolchainReported = new Set<string>();

/** realpath + full argv + the compiler's own version line. The version line
 * is the load-bearing part: it carries the embedded clang version, which is
 * the quantity that actually moved codegen. One spawn per driver per
 * process, memoised. */
export async function toolchainId(driver: CcDriver): Promise<string> {
  const memoKey = driver.argv.join(" ");
  const memo = toolchainIds.get(memoKey);
  if (memo !== undefined) return memo;
  const exe = driver.argv[0] ?? "";
  let where = exe;
  try {
    where = await realpath(exe);
  } catch {
    /* a bare name resolved through PATH: keep it as spelled */
  }
  let version = "unavailable";
  try {
    const r = await execFileAsync(exe, [...driver.argv.slice(1), "--version"]);
    const text = r.stdout.length > 0 ? r.stdout : r.stderr;
    const line = text.split("\n")[0];
    if (line !== undefined && line.trim().length > 0) version = line.trim();
  } catch {
    /* no version flag: the hash still separates path and argv */
  }
  const id =
    createHash("sha256").update([where, ...driver.argv.slice(1), version].join(" ")).digest("hex").slice(0, 12) +
    " " + version;
  toolchainIds.set(memoKey, id);
  return id;
}

/** Stamp a STAGING directory before its atomic rename, so the stamp lands
 * with the objects or not at all. */
export async function stampToolchain(stageDir: string, driver: CcDriver): Promise<void> {
  try {
    await writeFile(join(stageDir, TOOLCHAIN_STAMP), (await toolchainId(driver)) + "\n");
  } catch {
    /* never fail a build for a detector */
  }
}

/** Compare on a cache HIT. Deduplicated per process: loud once, not once per
 * compile, because a gate links thousands of programs. */
export async function checkToolchain(cacheDir: string, driver: CcDriver, unit: string): Promise<void> {
  const strict = process.env["SCRIPTC_VENDOR_CACHE_STRICT"] === "1";
  let built: string | null = null;
  let now = "unavailable";
  try {
    try {
      built = (await readFile(join(cacheDir, TOOLCHAIN_STAMP), "utf8")).trim();
    } catch {
      built = null;
    }
    now = await toolchainId(driver);
  } catch {
    return;
  }
  if (built === now) return;
  const kind = built === null ? "VENDOR-CACHE-UNKNOWN" : "VENDOR-CACHE-MISMATCH";
  const line =
    "scriptc: " + kind + " unit=" + unit + " dir=" + basename(cacheDir) +
    " built=" + (built ?? "<no-stamp>") + " now=" + now + "\n";
  if (!toolchainReported.has(line)) {
    toolchainReported.add(line);
    process.stderr.write(line);
  }
  if (built !== null && strict) {
    throw new Error("vendor cache built by a different toolchain: " + unit + " in " + cacheDir);
  }
}

/** -DSCR_RC_AUDIT is a SEPARATE dial from -fsanitize=address, and the two
 * were only ever spelled together because the sanitized lane wanted both.
 * The define costs a live counter per refcounted kind plus an atexit
 * assertion (scr_console.c's scr_rc_audit_at_exit, _Exit(99) on a nonzero
 * count) — pure C with no runtime library behind it, so it LINKS on every
 * toolchain, including the ones that compile ASan instrumentation and then
 * have no asan runtime to link it against (zig's mingw target: the whole
 * reason the win32 lane runs unsanitized). Coupling the two left that lane
 * with no leak detector at all; SCRIPTC_RC_AUDIT=1 turns the audit on by
 * itself. Unset/empty/"0" keeps the historical command line byte for byte,
 * and when it IS set the extra define lands in the build-cache key like any
 * other flag, so audited and unaudited binaries never share an entry. */
function rcAuditRequested(): boolean {
  const v = process.env.SCRIPTC_RC_AUDIT;
  return v !== undefined && v !== "" && v !== "0";
}

/** SCRIPTC_TRAP_TRACE=1 at BUILD time: which lowering traps a run
 * actually EXECUTES. A `runtimeFence` (a coded throw the lowering emits,
 * e.g. the SC9002 unreachable-by-proof guard) does not block the build, so
 * a trap census counts throws the program CARRIES and says nothing about
 * how many it REACHES. The define turns on scr_error.c's SCTRAP marker, which prints
 * the fence's code and message to stderr at the throw, BEFORE the
 * unwind, so a fence the program catches and swallows is still observed.
 *
 * Exactly the SCRIPTC_RC_AUDIT contract, for the same reasons:
 * unset/empty/"0" keeps the historical command line byte for byte (and
 * the instrument is `#ifdef SCR_TRAP_TRACE` in the runtime, so the
 * binary is byte-identical too, not merely the emitted C), and when it
 * IS set the extra define lands in the build-cache key and in the
 * runtime object set key like any other flag, so traced and untraced
 * binaries never share an entry. */
function trapTraceRequested(): boolean {
  const v = process.env.SCRIPTC_TRAP_TRACE;
  return v !== undefined && v !== "" && v !== "0";
}

/** The optimization + audit flags every compile shares: the sanitized lane
 * unchanged, plain builds at -O2 plus the audit define only when asked.
 * compileC's two option sets and compileLibArchive must stay in lockstep —
 * see buildArgs' -fno-strict-aliasing note. */
/** SCRIPTC_OPT_LEVEL at BUILD time: the optimization level plain builds
 * compile at, default "-O2". The performance front needs -Os and -O0 lanes
 * that are otherwise unreachable -- cc.ts's only other -Os is the VENDORED
 * quickjs/mbedtls/lre archives, never scriptc's own runtime or the emitted
 * TU. Same contract as SCRIPTC_RC_AUDIT: unset/empty keeps the historical
 * command line byte for byte, and when it IS set the level lands in the
 * build-cache key like any other flag, so an -Os binary and an -O2 binary
 * never share an entry. Only a -O<x> spelling is accepted, so this knob
 * cannot smuggle arbitrary argv in through the back door. */
/* MEASURED on this toolchain, 2026-08-19 (block/imagesize), because the
 * knob has fewer distinct outcomes than its spelling suggests and one of
 * them is not free. One small program (8 live locals, 80 fallible calls),
 * fresh build per arm, PE section table read from the file:
 *
 *   -O0                       2,687,488 bytes    PDB 4,345,856
 *   -O1  -O2  -O3               713,728 bytes    PDB 2,854,912
 *   -Os  -Oz                    435,712 bytes    PDB NONE
 *
 * -O1, -O2 and -O3 are BYTE-IDENTICAL in .text: 21 bytes differ across the
 * whole file and all 21 are the PE TimeDateStamp (offset 128) and the
 * build-id, both outside .text. -Os and -Oz differ by ZERO bytes. So this
 * knob selects one of THREE builds, not six -- consistent with `zig cc`
 * bucketing clang's -O levels into zig's build modes, and it means an -O3
 * lane is not a lane anyone can measure.
 *
 * -Os/-Oz SUPPRESS THE PDB, exactly as -Wl,--strip-all does. That PDB is
 * this toolchain's only symbolisation route (the PE carries nsyms=0) and
 * both tests/perf/pdb-symbols.mjs and tests/perf/imagesize/ rest on it, so
 * a size-optimised build is a build with no profile and no attribution.
 * There is no spelling that keeps both.
 *
 * On zapo the whole knob is worth -7.25% of the image (30,476,800 ->
 * 28,265,984) -- which is very nearly the whole of the -8.0% that -Os
 * plus -ffunction-sections plus a strip was recorded as buying, so the
 * section flags and the strip add almost nothing on top. And it is the
 * wrong order of magnitude for the target: 93.33% of that image is the
 * emitted TU and 61.72% of the TU's code is one minified vendored bundle
 * compiled through the dyn path; tests/perf/imagesize/README.md carries
 * the method and the numbers.
 *
 * Refused by zig's linker on x86_64-windows-gnu, with transcripts, beside
 * the --wrap note below:  --icf=all, --icf=safe, --no-rosegment
 * ("error: unsupported linker arg: --icf"). -Wl,-O2 is accepted and worth
 * zero bytes. */
function optLevelArg(): string {
  const v = process.env.SCRIPTC_OPT_LEVEL;
  if (v === undefined || v === "") return "-O2";
  if (!/^-O[0123sz]$/.test(v)) throw new Error(`SCRIPTC_OPT_LEVEL must be one of -O0 -O1 -O2 -O3 -Os -Oz (got ${JSON.stringify(v)})`);
  return v;
}

/** SCRIPTC_PROF_CFLAGS at BUILD time: extra flags appended to every compile
 * and to the link, whitespace-separated. This is the profiling seam -- it
 * is what lets a build carry -finstrument-functions (verified working on
 * x86_64-windows-gnu) or -ffunction-sections -Wl,--gc-sections without a
 * source edit per experiment.
 *
 * NOT a general escape hatch, and deliberately last in the argv so it can
 * only ADD. Same contract as the knobs above: unset/empty keeps the
 * historical command line byte for byte, and when set the flags land in the
 * build-cache key, so an instrumented binary never shares a cache entry
 * with a clean one.
 *
 * Recorded for whoever reaches for --wrap: zig's linker REJECTS it on this
 * target -- "error: unsupported linker arg: --wrap" for
 * x86_64-windows-gnu. Allocation interposition has to go through the
 * preprocessor, not the linker. */
function profCflags(): string[] {
  const v = process.env.SCRIPTC_PROF_CFLAGS;
  if (v === undefined || v === "") return [];
  return v.split(/\s+/).filter((s) => s.length > 0);
}

/** --layout-order on the LINK line: only where the linker has an ordering-file option, DETECTED and never assumed. The emitters have
 * already written the program TU's functions in profile order (backend/layout-order.ts), which every linker honours; this adds the
 * runtime's own functions, scattered across ~100 objects, to the same order. zig cc rejects every spelling of it ("unsupported
 * linker arg", measured on zig 0.16, linux-gnu and windows-gnu), so it is skipped there; a linker whose --help names neither option
 * gets nothing. GNU ld spells it --section-ordering-file (binutils >= 2.43), lld --symbol-ordering-file. An older GNU ld without lld takes the same
 * names through its own linker script (orderedLinkScript). */
/** `lld` marks a linker the ORDERED link line switches to (-fuse-ld=lld) because the default GNU ld is too old; a plain link keeps its linker. */
type LayoutLinkKind = { kind: "section"; lld: false } | { kind: "symbol"; lld: boolean } | { kind: "script"; lld: false } | null;

/** The script GNU ld links this driver's programs with, as `--verbose` prints it for a link of a trivial program with the same driver flags, or null. */
async function readLinkScript(driver: CcDriver): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ldscript-"));
  try {
    const src = join(dir, "probe.c");
    await writeFile(src, "int main(void) { return 0; }\n");
    const args = [...driver.argv.slice(1), ...driver.targetArgs, src, ...gcSectionsLinkArgs(driver), "-Wl,--verbose", "-o", join(dir, "probe")];
    const r = await execFileAsync(driver.argv[0] ?? "clang", args, { maxBuffer: 1 << 24 });
    return String(r.stdout).split(/^={20,}[ \t]*$/m)[1] ?? null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Which ordering-file option the build's linker has, or null. Detected once per driver spelling and never assumed. */
const layoutLinkKindCache = new Map<string, Promise<LayoutLinkKind>>();
function detectLayoutLinkKind(driver: CcDriver): Promise<LayoutLinkKind> {
  const key = [...driver.argv, "", ...driver.targetArgs].join("\0");
  let hit = layoutLinkKindCache.get(key);
  if (hit === undefined) {
    hit = (async (): Promise<LayoutLinkKind> => {
      const cc = driver.argv[0] ?? "clang";
      if (/(^|[\\/])zig(\.exe)?$/.test(cc)) return null;
      let ld = "ld";
      try {
        const r = await execFileAsync(cc, [...driver.argv.slice(1), "-print-prog-name=ld"]);
        const got = String(r.stdout).trim();
        if (got !== "") ld = got;
      } catch {
        return null;
      }
      let help = "";
      try {
        help = String((await execFileAsync(ld, ["--help"])).stdout);
      } catch {
        return null;
      }
      // SCRIPTC_LAYOUT_FORCE_LLD=1: skip the GNU ld options so the lld path can be tested on a host whose ld is new enough.
      const forceLld = process.env["SCRIPTC_LAYOUT_FORCE_LLD"] === "1";
      // SCRIPTC_LAYOUT_FORCE_SCRIPT=1: skip the ordering options and ld.lld so the script path can be tested on a host that has either.
      const forceScript = process.env["SCRIPTC_LAYOUT_FORCE_SCRIPT"] === "1";
      if (!forceScript && !forceLld && help.includes("--section-ordering-file")) return { kind: "section", lld: false };
      if (!forceScript && !forceLld && help.includes("--symbol-ordering-file")) return { kind: "symbol", lld: false };
      // GNU ld < 2.43 (the Ubuntu 24.04 runners' 2.42): an ordered build alone is linked by ld.lld when it is installed.
      if (!forceScript) {
        try {
          await execFileAsync("ld.lld", ["--version"]);
          return { kind: "symbol", lld: true };
        } catch {
          /* no lld: the linker's own script below */
        }
      }
      // Without either, GNU ld takes the order through its own linker script, edited. Tried here and not only by version: a script that cannot be
      // edited must be known BEFORE emission, so the emitters order the program instead.
      try {
        if (targetPlatform(driver) !== "linux" || !String((await execFileAsync(ld, ["--version"])).stdout).startsWith("GNU ld ")) return null;
      } catch {
        return null;
      }
      const script = await readLinkScript(driver);
      if (script !== null && orderedLinkScript(script, [], []) !== null) return { kind: "script", lld: false };
      process.stderr.write("scriptc: layout order: GNU ld's linker script could not be edited, the emitters order the program instead\n");
      return null;
    })();
    layoutLinkKindCache.set(key, hit);
  }
  return hit;
}

/** True when the linker alone can apply a --layout-order file (and SCRIPTC_LAYOUT_LINK_ORDER is not 0). The driver then leaves the
 * emitted program TU in its natural order: the TU and its early-cache entry are the same for every order file, so editing the file
 * costs the native compile and link only, never the frontend, lowering or emission. Where this is false (zig cc, a linker that is
 * neither lld nor GNU ld) the emitters order the TU themselves, exactly as before. SCRIPTC_LAYOUT_EMIT_ORDER=1 forces that emission path. */
export async function layoutLinkOrderingAvailable(): Promise<boolean> {
  if (process.env["SCRIPTC_LAYOUT_LINK_ORDER"] === "0") return false;
  if (process.env["SCRIPTC_LAYOUT_EMIT_ORDER"] === "1") return false;
  return (await detectLayoutLinkKind(resolveCc())) !== null;
}

/** The link line's part of an ordered build: `args`, and `file`, the ordering file among them (its bytes belong in the binary cache key: the path alone does
 * not say what is in it). */
async function layoutLinkArgs(driver: CcDriver, orderPath: string | undefined, outPath: string, programFiles: readonly string[]): Promise<{ args: string[]; file: string | null }> {
  const none = { args: [], file: null };
  if (orderPath === undefined) return none;
  // SCRIPTC_LAYOUT_LINK_ORDER=0: emission order only (the knob the tests use to prove the emitters' order does not lean on the linker).
  if (process.env["SCRIPTC_LAYOUT_LINK_ORDER"] === "0") return none;
  const found = await detectLayoutLinkKind(driver);
  if (found === null) return none;
  const order = parseLayoutOrder(await readFile(orderPath, "utf8"));
  const names = [...order.rank.keys()];
  if (names.length === 0) return none;
  // The string literals the ranked functions (and the data tables) use go first among the program's .rodata sections, so the 64 KiB fault-around windows of the section
  // are not all touched (layout-order.ts, data literals). Read from the emitted program text; a failure here only costs the data ordering.
  let lits: string[] = [];
  try {
    const texts = await Promise.all(programFiles.map((f) => readFile(f, "utf8")));
    lits = hotLiteralNames(texts, programFiles[0]?.endsWith(".ll") ? "llvm" : "c", order);
  } catch {
    lits = [];
  }
  const textRules = names.map((n) => `  *(.text.${n} .text.unlikely.${n} .text.hot.${n} .text.startup.${n})`);
  const dataRules = lits.map((n) => `  *(.rodata.${n})`);
  if (found.kind === "script") {
    const script = await readLinkScript(driver);
    const edited = script === null ? null : orderedLinkScript(script, textRules, dataRules);
    if (edited === null) {
      process.stderr.write("scriptc: layout order: GNU ld's linker script could not be edited, this binary is linked unordered\n");
      return none;
    }
    const file = `${outPath}.layout.ld`;
    await writeFile(file, edited);
    return { args: [`-Wl,-T,${file}`], file };
  }
  if (found.kind === "section") {
    const file = `${outPath}.layout.ld`;
    const data = lits.length === 0 ? "" : `.rodata : {\n${dataRules.join("\n")}\n}\n`;
    await writeFile(file, `.text : {\n${textRules.join("\n")}\n}\n${data}`);
    return { args: [`-Wl,--section-ordering-file=${file}`], file };
  }
  const file = `${outPath}.layout.sym`;
  await writeFile(file, `${[...names, ...lits].join("\n")}\n`);
  return { args: [...(found.lld ? ["-fuse-ld=lld"] : []), `-Wl,--symbol-ordering-file=${file}`], file };
}

/** The objcopy a lld-linked (ordered) build clears the merge flag with, or null. Detected once; llvm-objcopy is the fallback. */
let objcopyToolMemo: Promise<string | null> | null = null;
function objcopyTool(): Promise<string | null> {
  objcopyToolMemo ??= (async () => {
    for (const tool of ["objcopy", "llvm-objcopy"]) {
      try {
        await execFileAsync(tool, ["--version"]);
        return tool;
      } catch {
        /* try the next */
      }
    }
    return null;
  })();
  return objcopyToolMemo;
}

/** Clear SHF_MERGE|SHF_STRINGS on an object's string and constant pools. ld.lld places a mergeable section's strings by HASH
 * (MergeNoTailSection shards), which scatters the strings of one function over the whole pool and costs the process about 2 MB
 * of resident rodata on the REST app; GNU ld keeps them in input order. A plain input section is laid out in input order by lld
 * too. The price is the cross-object string dedup the merge flag buys (about 20 KB over the runtime's objects). Ordered (lld)
 * lane only: a plain build never calls this. */
async function clearStringMerge(tool: string, obj: string): Promise<void> {
  await execFileAsync(tool, ["--set-section-flags", ".rodata.str*=alloc,readonly,data", "--set-section-flags", ".rodata.cst*=alloc,readonly,data", obj]);
}

/** --layout-profile is in effect for the build compileC is running (set at its entry; one build per process at a time). */
let layoutProfileActive = false;

/** The compile-only coverage flag of --layout-profile. Deliberately NOT part of profCflags()/optAuditArgs(): those also reach the link
 * line, and the flag must not (see CcOptions.layoutProfile). The vendored caches take it too, with profFlavor() folding it into their
 * key, so an instrumented build can never pick up a clean cached object. */
function layoutCovFlags(): string[] {
  return layoutProfileActive ? ["-fsanitize-coverage=func,trace-pc-guard"] : [];
}

/** The cache-flavor discriminator for SCRIPTC_PROF_CFLAGS, and the reason the
 * vendored units could not be profiled before.
 *
 * The five cached vendored units (the engine archive, lre, zlib, SQLite,
 * mbedTLS) each key their cache on `plain|asan` plus the driver and target,
 * and NOTHING else. So the moment those units started honouring
 * SCRIPTC_PROF_CFLAGS, an instrumented build would find the UNINSTRUMENTED
 * object already sitting in vendor/.cache and link it -- and the profiler
 * would report zero allocations from SQLite, correctly, for a build that
 * never compiled SQLite with the profiler. That is a silent zero of exactly
 * the kind this tree has been bitten by six times, so the flag and the
 * discriminator are one change and must never be separated.
 *
 * The key folds the CONTENTS of every file a -include names, and not just
 * the flag string that names it. Hashing the string alone was this very
 * defect one level up: an instrument lives in a HEADER, so editing the header
 * leaves SCRIPTC_PROF_CFLAGS byte-identical, every one of the five caches
 * hits, and the build hands back a binary carrying the PREVIOUS instrument.
 * A memmap block lost a full build-and-measure cycle to exactly that and
 * reported three runs as successful which had in fact measured the old
 * header. The flag string cannot witness a header edit; only the bytes can.
 *
 * Unset or empty returns "", which keeps every historical cache path byte
 * for byte -- an ordinary build shares its cache entries with every build
 * that came before this. FNV-1a rather than a crypto hash because this is a
 * cache key, not a signature, and it keeps the import list unchanged. */
function profIncludeFiles(v: string): string[] {
  // Both spellings the driver accepts: `-include foo.h` as two arguments and
  // `-includefoo.h` joined. Anything else in the flag string is not a forced
  // include, and the string fold already covers it.
  const parts = v.split(/\s+/).filter((s) => s.length > 0);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === undefined) continue;
    if (p === "-include") {
      const next = parts[i + 1];
      if (next !== undefined) {
        out.push(next);
        i++;
      }
    } else if (p.startsWith("-include")) {
      out.push(p.slice("-include".length));
    }
  }
  return out;
}

export function profFlavor(): string {
  const v = process.env.SCRIPTC_PROF_CFLAGS;
  if (layoutProfileActive && (v === undefined || v === "")) return "-layoutcov";
  if (v === undefined || v === "") return "";
  let h = 0x811c9dc5;
  const fold = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  fold(v);
  for (const f of profIncludeFiles(v)) {
    // Path and contents both, separated by a byte that cannot occur in
    // either, so two files cannot collide by concatenation. latin1 so the
    // fold sees the file's BYTES rather than decoded code points.
    fold("\u0000");
    fold(f);
    fold("\u0000");
    let body: string;
    try {
      body = readFileSync(f, "latin1");
    } catch {
      // Unreadable is a distinct state from any content, and never a silent
      // one: the compile that follows fails on the same missing file.
      body = "\u0000unreadable";
    }
    fold(body);
  }
  return `${layoutProfileActive ? "-layoutcov" : ""}-prof${h.toString(16).padStart(8, "0")}`;
}

/* DEAD-CODE ELIMINATION: every native link the driver performs drops the
 * runtime code a program cannot reach.
 *
 * Until this existed the link line carried no -ffunction-sections and no
 * --gc-sections, so every always-linked runtime unit was paid by every binary
 * whole, and a few lines added to one of them moved every binary's size class
 * (the Windows .text anchors went red on nearly every landing). The earlier
 * "tried and refuted" note ("the runtime is densely cross-referenced through
 * static ops tables ... Do not re-try the flags") measured the flags on
 * x86_64-windows-gnu, where they do nothing for a reason that has NOTHING to do
 * with the runtime: zig's lld-link is handed /DEBUG for the PDB, and /DEBUG
 * turns /OPT:REF off (zig 0.16 passes no /OPT at all, and refuses
 * -Wl,/opt:ref). Measured here on the same hello-world, one flag set:
 *
 *   linux, host clang      .text 331,374 -> 9,902   (-97%)
 *   windows-gnu, zig cc    .text 544,246 -> 72,438  (-87%), with the PDB dropped
 *                          .text 544,246 -> 544,246 (unchanged), with the PDB kept
 *
 * so the runtime is NOT densely cross-referenced; the link was simply never
 * allowed to collect. The per-target spelling lives in gcSectionsLinkArgs.
 *
 * Compile side, every object the final link sees (the program TU, the
 * runtime units, the vendored caches and the library archive's members):
 * one section per function and per datum, so the linker has something finer
 * than a whole translation unit to drop. A .ll program TU takes the same
 * flags through clang's code generator, so the LLVM backend needs no
 * separate path. Constructors (.init_array / .ctors / the PE CRT tables)
 * are linker roots, so the runtime's __attribute__((constructor)) hooks
 * survive; see SCR_RETAIN for the one symbol that is referenced only to be
 * resolved. */
function gcSectionsCompileArgs(): string[] {
  return ["-ffunction-sections", "-fdata-sections"];
}

/** The cache-flavor suffix of every vendored object cache (engine, lre, zlib,
 * sqlite, mbedtls). Those caches key on flavor + driver + target and never on
 * flags, so objects compiled before gcSectionsCompileArgs existed would come
 * back as a HIT and the vendored code would stay one undroppable section per
 * file (sqlite3.o is a single amalgamated object: 100% in or 100% out). A new
 * suffix leaves the old directories orphaned instead of silently reused. */
function gcFlavor(): string {
  return "-gc";
}

/** SCRIPTC_KEEP_PDB at BUILD time: keep the PDB (and with it the debugger's
 * and the profiler's symbols) on the zig x86_64-windows-gnu lane, at the price
 * of the section collector. See gcSectionsLinkArgs. Same contract as the other
 * build knobs: unset/empty/0 is the default, and it lands in the build-cache
 * key through the argv. */
function keepPdbRequested(): boolean {
  const v = process.env.SCRIPTC_KEEP_PDB;
  return v !== undefined && v !== "" && v !== "0";
}

/** The link-side spelling, per TARGET platform:
 *   linux   -Wl,--gc-sections  (GNU ld and lld; zig cc passes it to lld)
 *   darwin  -Wl,-dead_strip    (ld64)
 *   win32   through zig cc: -Wl,--strip-all, and nothing else can do it.
 *
 * WHY STRIP IS THE WIN32 SPELLING. zig 0.16's COFF link hands lld-link /DEBUG
 * (for the PDB) and no /OPT flag, and lld-link defaults /OPT:REF to OFF under
 * /DEBUG. zig then refuses the one flag that would override it ("error:
 * unsupported linker arg: /opt:ref", same for -opt:ref), and accepts
 * --gc-sections / --no-gc-sections without passing anything on. Measured on a
 * 3-function C file and on the runtime: with the PDB the unused functions, and
 * every unreferenced mingw CRT object, stay; -Wl,--strip-all (no /DEBUG)
 * makes lld-link collect. The cost is that the PE carries no PDB, which
 * tests/perf's symbolisation tools and a debugger would have read;
 * SCRIPTC_KEEP_PDB=1 keeps it and gives the collector up.
 *
 * Host clang on a Windows host (MSVC ABI, lld-link or link.exe) needs nothing
 * here: /OPT:REF is the default without /DEBUG, and -ffunction-sections makes
 * COFF COMDATs that /OPT:REF can drop; the driver passes no -g. */
function gcSectionsLinkArgs(driver: CcDriver): string[] {
  const platform = targetPlatform(driver);
  if (platform === "linux") return ["-Wl,--gc-sections"];
  if (platform === "darwin") return ["-Wl,-dead_strip"];
  if (platform === "win32" && driver.argv[0] === "zig" && !keepPdbRequested()) {
    return ["-Wl,--gc-sections", "-Wl,--strip-all"];
  }
  return [];
}

function optAuditArgs(sanitize: boolean): string[] {
  // Appended last and only when asked, so an untraced build's argv is
  // the historical one, element for element.
  const trap = trapTraceRequested() ? ["-DSCR_TRAP_TRACE"] : [];
  const prof = profCflags();
  if (sanitize) return ["-O1", "-fsanitize=address", "-DSCR_RC_AUDIT", ...trap, ...prof];
  const opt = optLevelArg();
  return rcAuditRequested() ? [opt, "-DSCR_RC_AUDIT", ...trap, ...prof] : [opt, ...trap, ...prof];
}

/** Runs `build` while holding a machine-wide lock named by the directory `lockDir` (mkdir is atomic), unless `product`
 * appears first: a caller that finds the lock held waits for the holder to publish `product` (or to release the lock, when
 * it takes over). A lock older than ten minutes is a crashed holder's and is broken. The product is published by an atomic
 * rename elsewhere, so the lock only schedules work: what is built is exactly what an unlocked build would build. */
async function withBuildLock(lockDir: string, product: string, build: () => Promise<string>): Promise<string> {
  const STALE_MS = 10 * 60 * 1000;
  for (;;) {
    try {
      await mkdir(lockDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return build(); // cannot lock (read-only tree): build unlocked
      if (await fileExists(product)) return product;
      const st = await stat(lockDir).catch(() => null);
      if (st !== null && Date.now() - st.mtimeMs > STALE_MS) await rm(lockDir, { recursive: true, force: true });
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    try {
      if (await fileExists(product)) return product;
      return await build();
    } finally {
      await rm(lockDir, { recursive: true, force: true });
    }
  }
}

/** The engine archive for one flavor, built lazily on the first --dynamic
 * compile (~10s) and cached under vendor/.cache/<commit>-<flavor>/ — unlike
 * the runtime's own sources (recompiled every build, ~100ms), the engine is
 * far too big to rebuild per compile. The plain flavor is ALWAYS MinSizeRel
 * regardless of the program's optimization level: measured binary delta is
 * ~620KB vs ~900KB at -O2, and eval-in-an-island workloads don't earn the
 * difference. The asan flavor (Debug + QJS_ENABLE_ASAN) exists so the
 * sanitized test lane checks engine interop under instrumentation.
 *
 * Concurrency: parallel first builds (e.g. test workers) each build in a
 * private temp dir and publish with an atomic rename — first one wins,
 * losers discard their work and use the winner's archive.
 *
 * SCRIPTC_TARGET adds a per-target cache flavor built WITHOUT CMake (the
 * mbedTLS recipe): the qjs library target is just four TUs
 * (QJS_ENGINE_SOURCES) compiled with `zig cc -target <triple>` under the
 * same flags CMake's MinSizeRel/Debug+ASan configurations apply, packed
 * with `zig ar`. Host builds keep the exact historical CMake recipe. */
async function ensureEngineArchive(sanitize: boolean, driver: CcDriver): Promise<string> {
  const flavor = `${sanitize ? "asan" : "plain"}${vendorArchiveToolchain(driver).flavor}${gcFlavor()}${profFlavor()}`;
  const vendor = vendorEngineDir();
  const cacheRoot = join(vendor, "..", ".cache");
  const cacheDir = join(cacheRoot, `${QJS_COMMIT.slice(0, 12)}-${QJS_LOCAL_PATCH}-${flavor}`);
  const archive = join(cacheDir, "libqjs.a");
  if (await fileExists(archive)) {
    await checkToolchain(cacheDir, driver, "qjs");
    return archive;
  }
  await mkdir(cacheRoot, { recursive: true });
  // ONE build per machine at a time: the test workers (and a developer's parallel builds) all miss together on a cold
  // cache, and every one of them used to run the whole CMake build at -j<all cores> beside the others - the same archive
  // built several times over, each slowed by the rest. The first builds; the others wait for its published archive.
  return withBuildLock(`${cacheDir}.lock`, archive, () => buildEngineArchiveLocked(sanitize, driver, cacheRoot, cacheDir, flavor, vendor, archive));
}

async function buildEngineArchiveLocked(
  sanitize: boolean,
  driver: CcDriver,
  cacheRoot: string,
  cacheDir: string,
  flavor: string,
  vendor: string,
  archive: string,
): Promise<string> {
  // CMake would pick the host's own compiler and archiver, so zig builds the units itself, cross target or not
  if (driver.target !== null || driver.argv[0] === "zig") return buildEngineArchiveCross(sanitize, driver, cacheRoot, cacheDir);

  const buildDir = await mkdtemp(join(cacheRoot, `build-${flavor}-`));
  const stageDir = `${buildDir}.stage`;
  try {
    const configureArgs = [
      "-S", vendor,
      "-B", buildDir,
      ...(sanitize
        ? ["-DCMAKE_BUILD_TYPE=Debug", "-DQJS_ENABLE_ASAN=ON"]
        : ["-DCMAKE_BUILD_TYPE=MinSizeRel"]),
      "-DQJS_BUILD_EXAMPLES=OFF",
      "-DQJS_ENABLE_INSTALL=OFF",
      `-DCMAKE_C_FLAGS=${gcSectionsCompileArgs().join(" ")}`,
    ];
    try {
      await execFileAsync("cmake", configureArgs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          "--dynamic builds the embedded engine once with CMake, which was not found on PATH.\n" +
            "Install cmake (e.g. `brew install cmake`) and retry. Static builds do not need it.",
        );
      }
      throw new Error(
        `cmake failed configuring the embedded engine (${vendor}).\n\n` +
          `${(err as { stderr?: string }).stderr ?? String(err)}`,
      );
    }
    await execFileAsync("cmake", [
      "--build", buildDir,
      "--target", "qjs",
      `-j${availableParallelism()}`,
    ]);
    // Publish only the archive, atomically: rename fails if a concurrent
    // build won the race, and the winner's archive is just as good.
    await mkdir(stageDir);
    await copyFile(join(buildDir, "libqjs.a"), join(stageDir, "libqjs.a"));
    await stampToolchain(stageDir, driver);
    await rename(stageDir, cacheDir).catch(() => undefined);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
    await rm(stageDir, { recursive: true, force: true });
  }
  return archive;
}

/** The qjs library target's source list (CMakeLists.txt `qjs_sources` with
 * QJS_BUILD_LIBC off — cutils is header-only): the cross-build recipe
 * compiles exactly these. */
const QJS_ENGINE_SOURCES = ["dtoa.c", "libregexp.c", "libunicode.c", "quickjs.c"];

/** The engine archive for a CROSS target, per-TU `zig cc` compiles + `zig
 * ar` (no CMake — the mbedTLS recipe). The flags mirror what the CMake
 * configurations apply to the qjs library target: gnu11 (CMAKE_C_EXTENSIONS
 * ON), hidden visibility, -funsigned-char, -DQUICKJS_NG_BUILD and
 * -D_GNU_SOURCE (qjs_defines; linux targetArgs already carry the latter),
 * then MinSizeRel (-Os -DNDEBUG) for plain or Debug+QJS_ENABLE_ASAN
 * (-O0 -ggdb -fno-omit-frame-pointer -fsanitize=address
 * -fno-sanitize-recover=all) for asan. Same atomic-rename publish as every
 * vendor cache. */
async function buildEngineArchiveCross(sanitize: boolean, driver: CcDriver, cacheRoot: string, cacheDir: string): Promise<string> {
  const vendor = vendorEngineDir();
  const archive = join(cacheDir, "libqjs.a");
  const arArgv = [...driver.argv.slice(0, 1), "ar"];
  const cflags = [
    "-std=gnu11",
    ...driver.targetArgs,
    "-fvisibility=hidden",
    "-funsigned-char",
    "-DQUICKJS_NG_BUILD",
    "-D_GNU_SOURCE",
    // CMake's qjs_defines on WIN32 (quickjs.c's own _WIN32 arms cover the
    // rest — timezoneapi, intrin, cutils.h's _msize usable-size probe).
    ...(targetPlatform(driver) === "win32" ? ["-DWIN32_LEAN_AND_MEAN", "-D_WIN32_WINNT=0x0601"] : []),
    ...(sanitize
      ? ["-O0", "-ggdb", "-fno-omit-frame-pointer", "-fsanitize=address", "-fno-sanitize-recover=all", "-DQJS_ENABLE_ASAN"]
      : ["-Os", "-DNDEBUG"]),
    ...gcSectionsCompileArgs(),
    "-I", vendor,
  ];
  await mkdir(cacheRoot, { recursive: true });
  const buildDir = await mkdtemp(join(cacheRoot, `build-qjs-${driver.target ?? "host"}-`));
  try {
    const width = Math.min(QJS_ENGINE_SOURCES.length, availableParallelism());
    for (let i = 0; i < QJS_ENGINE_SOURCES.length; i += width) {
      await Promise.all(
        QJS_ENGINE_SOURCES.slice(i, i + width).map((src) =>
          execFileAsync(
            driver.argv[0] ?? "clang",
            [...driver.argv.slice(1), ...cflags, "-c", join(vendor, src), "-o", join(buildDir, `${basename(src, ".c")}.o`)],
            { cwd: buildDir },
          ),
        ),
      );
    }
    await execFileAsync(arArgv[0] ?? "ar", [...arArgv.slice(1), "rcs", join(buildDir, "libqjs.a"), ...QJS_ENGINE_SOURCES.map((s) => join(buildDir, `${basename(s, ".c")}.o`))]);
    // Atomic publish: rename fails if a concurrent build won the race, and
    // the winner's archive is just as good.
    const stageDir = `${buildDir}.stage`;
    await mkdir(stageDir);
    await copyFile(join(buildDir, "libqjs.a"), join(stageDir, "libqjs.a"));
    await stampToolchain(stageDir, driver);
    await rename(stageDir, cacheDir).catch(async () => {
      await rm(stageDir, { recursive: true, force: true });
    });
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return archive;
}

/** The vendor sources behind static-build regex support: quickjs-ng's
 * libregexp and its unicode tables (cutils is header-only). Deliberately
 * NOT the engine — a regex-using static binary links ~110KB of matcher,
 * never the ~620KB island. */
const LRE_SOURCES = ["libregexp.c", "libunicode.c"];

/** The libregexp objects for one flavor, compiled lazily on the first
 * regex-using static build (~1s) and cached like the engine archive —
 * vendor/.cache/<commit>-lre-<flavor>/*.o — with the same atomic-rename
 * publish (parallel first builds race safely; losers discard their work).
 * Plain is -Os (size class matters: the regex fence pins regex-using
 * binaries well under the engine class); asan matches the final link so
 * the sanitized lane instruments the matcher too. Cross targets get their
 * own flavor directory, compiled with the SCRIPTC_CC driver and its target
 * args — libregexp/libunicode are plain C11, so the cross story is exactly
 * the runtime sources' (no host-built inputs); vendored SOURCES are
 * untouched, only the build wiring knows about targets. */
async function ensureLreObjects(sanitize: boolean, driver: CcDriver): Promise<string[]> {
  // The flavor keys the DRIVER as well as the target: a zig-cc-built object
  // set must never be handed to a clang link (or vice versa) off a shared
  // cache directory — the historical `lre-plain`/`lre-asan` names stay
  // clang's alone.
  const flavor =
    (sanitize ? "asan" : "plain") +
    (driver.argv.length === 1 && driver.argv[0] === "clang" ? "" : "-zigcc") +
    (driver.target !== null ? `-${driver.target}` : "") +
    gcFlavor() +
    profFlavor();
  const vendor = vendorEngineDir();
  const cacheRoot = join(vendor, "..", ".cache");
  const cacheDir = join(cacheRoot, `${QJS_COMMIT.slice(0, 12)}-lre-${flavor}`);
  const objects = LRE_SOURCES.map((f) => join(cacheDir, f.replace(/\.c$/, ".o")));
  if ((await Promise.all(objects.map(fileExists))).every(Boolean)) {
    await checkToolchain(cacheDir, driver, "lre");
    return objects;
  }

  await mkdir(cacheRoot, { recursive: true });
  const buildDir = await mkdtemp(join(cacheRoot, `build-lre-${flavor}-`));
  try {
    // One -c per invocation: zig's COFF driver rejects multiple -c inputs
    // in a single command ("coff does not support linking multiple
    // objects"); per-file compiles produce the identical objects on every
    // target.
    for (const f of LRE_SOURCES) {
      await execFileAsync(
        driver.argv[0] ?? "clang",
        [
          ...driver.argv.slice(1),
          "-std=c11",
          ...driver.targetArgs,
          ...(sanitize ? ["-O1", "-fsanitize=address"] : ["-Os"]),
          ...gcSectionsCompileArgs(),
          "-I", vendor,
          "-c", join(vendor, f),
          "-o", join(buildDir, f.replace(/\.c$/, ".o")),
          // Last in the argv, so SCRIPTC_PROF_CFLAGS can only ADD (same
          // contract as optAuditArgs). Paired with profFlavor() in the cache
          // key above: without that, an instrumented build would relink the
          // clean cached object and the profiler would read a truthful zero
          // for a unit it never instrumented.
          ...profCflags(),
          ...layoutCovFlags(),
        ],
        { cwd: buildDir },
      );
    }
    // Atomic publish: rename fails if a concurrent build won the race, and
    // the winner's objects are just as good.
    await stampToolchain(buildDir, driver);
    await rename(buildDir, cacheDir).catch(() => undefined);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return objects;
}

function vendorZlibDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "zlib");
}

/** The vendored zlib TUs behind CROSS-target and zig cc zlib support: every root *.c
 * except the gzFile file-I/O units (gz*.c — nothing in scr_zlib.c
 * references the gzFile API, and those TUs alone want unistd/io headers).
 * Other host builds never touch this list — they link the system libz. */
const ZLIB_SOURCES = ["adler32.c", "compress.c", "crc32.c", "deflate.c", "infback.c", "inffast.c", "inflate.c", "inftrees.c", "trees.c", "uncompr.c", "zutil.c"];

/** The zlib objects for one flavor, compiled lazily on the first zlib-using
 * cross or zig cc build (~1s) and cached like the lre objects —
 * vendor/.cache/zlib-<version>-<flavor>/*.o — with the same atomic-rename
 * publish (parallel first builds race safely; losers discard their work).
 * Plain is -Os, asan matches the final link so the sanitized lane
 * instruments the codec too. The flavor keys the driver and target exactly
 * like the lre flavor: cross and zig cc builds call this, and the keying
 * must never hand a zig-built object set to a clang link off a shared
 * directory. */
async function ensureZlibObjects(sanitize: boolean, driver: CcDriver): Promise<string[]> {
  const flavor =
    (sanitize ? "asan" : "plain") +
    (driver.argv.length === 1 && driver.argv[0] === "clang" ? "" : "-zigcc") +
    (driver.target !== null ? `-${driver.target}` : "") +
    gcFlavor() +
    profFlavor();
  const vendor = vendorZlibDir();
  const cacheRoot = join(vendor, "..", ".cache");
  const cacheDir = join(cacheRoot, `zlib-${ZLIB_VERSION}-${flavor}`);
  const objects = ZLIB_SOURCES.map((f) => join(cacheDir, f.replace(/\.c$/, ".o")));
  if ((await Promise.all(objects.map(fileExists))).every(Boolean)) {
    await checkToolchain(cacheDir, driver, "zlib");
    return objects;
  }

  await mkdir(cacheRoot, { recursive: true });
  const buildDir = await mkdtemp(join(cacheRoot, `build-zlib-${flavor}-`));
  try {
    // One -c per invocation, the lre recipe (zig's COFF driver rejects
    // multiple -c inputs in a single command).
    for (const f of ZLIB_SOURCES) {
      await execFileAsync(
        driver.argv[0] ?? "clang",
        [
          ...driver.argv.slice(1),
          "-std=c11",
          ...driver.targetArgs,
          ...(sanitize ? ["-O1", "-fsanitize=address"] : ["-Os"]),
          ...gcSectionsCompileArgs(),
          "-I", vendor,
          "-c", join(vendor, f),
          "-o", join(buildDir, f.replace(/\.c$/, ".o")),
          // Last in the argv, so SCRIPTC_PROF_CFLAGS can only ADD (same
          // contract as optAuditArgs). Paired with profFlavor() in the cache
          // key above: without that, an instrumented build would relink the
          // clean cached object and the profiler would read a truthful zero
          // for a unit it never instrumented.
          ...profCflags(),
          ...layoutCovFlags(),
        ],
        { cwd: buildDir },
      );
    }
    // Atomic publish: rename fails if a concurrent build won the race, and
    // the winner's objects are just as good.
    await stampToolchain(buildDir, driver);
    await rename(buildDir, cacheDir).catch(() => undefined);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return objects;
}

function vendorSqliteDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "sqlite");
}

/* The compile-time configuration of the vendored engine.
 *
 * These are not preferences. Nine of them are OBSERVABLE through the
 * better-sqlite3 surface, and every one is set to the value
 * better-sqlite3's own prebuilt binary reports from
 * `db.pragma("compile_options")` (read off better-sqlite3 13.0.3 on this
 * host, not off its build script):
 *
 *   DQS=0                    a double-quoted string is an error, not a
 *                            silently-accepted identifier fallback
 *   DEFAULT_FOREIGN_KEYS     foreign keys are ON without a pragma
 *   DEFAULT_RECURSIVE_TRIGGERS, DEFAULT_CACHE_SIZE=-16000,
 *   DEFAULT_WAL_SYNCHRONOUS=1, DEFAULT_MEMSTATUS=0
 *   LIKE_DOESNT_MATCH_BLOBS  LIKE over a BLOB is false, not a coercion
 *   ENABLE_COLUMN_METADATA   what makes stmt.columns() answerable at all
 *   ENABLE_MATH_FUNCTIONS, ENABLE_FTS3/4/5, ENABLE_RTREE, ENABLE_GEOPOLY,
 *   ENABLE_STAT4, ENABLE_DBSTAT_VTAB, ENABLE_UPDATE_DELETE_LIMIT,
 *   SOUNDEX                  SQL surface a program can call
 *   USE_URI                  `file:...?mode=ro` filenames resolve
 *
 * Two DELIBERATE divergences, both named rather than drifted into:
 * THREADSAFE=0 where better-sqlite3 ships 2 (a compiled binary here has
 * one thread and no way to make another reach a handle, and the mutex
 * calls are pure cost), and LOAD_EXTENSION stays omitted because
 * loadExtension is refused by name. Both are visible only to a program
 * that reads `pragma("compile_options")`, which also sees a different
 * COMPILER= line no configuration could match.
 *
 * SQLITE_OMIT_AUTOINIT is NOT here, and its absence is load-bearing: with
 * it, a missed sqlite3_initialize() is a null-dereference at the first
 * open — measured, exit 139, no message. */
const SQLITE_DEFINES = [
  "-DSQLITE_THREADSAFE=0",
  "-DSQLITE_DEFAULT_MEMSTATUS=0",
  "-DSQLITE_DEFAULT_CACHE_SIZE=-16000",
  "-DSQLITE_DEFAULT_FOREIGN_KEYS=1",
  "-DSQLITE_DEFAULT_RECURSIVE_TRIGGERS=1",
  "-DSQLITE_DEFAULT_WAL_SYNCHRONOUS=1",
  "-DSQLITE_DQS=0",
  "-DSQLITE_LIKE_DOESNT_MATCH_BLOBS",
  "-DSQLITE_OMIT_DEPRECATED",
  "-DSQLITE_OMIT_LOAD_EXTENSION",
  "-DSQLITE_OMIT_PROGRESS_CALLBACK",
  "-DSQLITE_OMIT_SHARED_CACHE",
  "-DSQLITE_OMIT_TCL_VARIABLE",
  "-DSQLITE_ENABLE_COLUMN_METADATA",
  "-DSQLITE_ENABLE_MATH_FUNCTIONS",
  "-DSQLITE_ENABLE_FTS3",
  "-DSQLITE_ENABLE_FTS3_PARENTHESIS",
  "-DSQLITE_ENABLE_FTS4",
  "-DSQLITE_ENABLE_FTS5",
  "-DSQLITE_ENABLE_RTREE",
  "-DSQLITE_ENABLE_GEOPOLY",
  "-DSQLITE_ENABLE_STAT4",
  "-DSQLITE_ENABLE_DBSTAT_VTAB",
  "-DSQLITE_ENABLE_UPDATE_DELETE_LIMIT",
  "-DSQLITE_SOUNDEX",
  "-DSQLITE_USE_URI=1",
];

/* The engine node:sqlite serves. Alone, it is configured as Node 24.15
 * configures its own (node.gypi's defines; SQLite's defaults for the
 * rest). */
const NODE_SQLITE_DEFINES = [
  "-DSQLITE_DEFAULT_MEMSTATUS=0",
  "-DSQLITE_ENABLE_COLUMN_METADATA",
  "-DSQLITE_ENABLE_DBSTAT_VTAB",
  "-DSQLITE_ENABLE_FTS3",
  "-DSQLITE_ENABLE_FTS3_PARENTHESIS",
  "-DSQLITE_ENABLE_FTS5",
  "-DSQLITE_ENABLE_GEOPOLY",
  "-DSQLITE_ENABLE_MATH_FUNCTIONS",
  "-DSQLITE_ENABLE_PREUPDATE_HOOK",
  "-DSQLITE_ENABLE_RBU",
  "-DSQLITE_ENABLE_RTREE",
  "-DSQLITE_ENABLE_SESSION",
];

/* A program with BOTH better-sqlite3 and node:sqlite holds one engine:
 * better-sqlite3's configuration plus what Node's surface needs (sessions,
 * loadable extensions). scr_node_sqlite.c gives its own connections Node's
 * defaults. */
const DUAL_SQLITE_DEFINES = [
  ...SQLITE_DEFINES.filter((d) => d !== "-DSQLITE_OMIT_LOAD_EXTENSION"),
  "-DSQLITE_ENABLE_PREUPDATE_HOOK",
  "-DSQLITE_ENABLE_RBU",
  "-DSQLITE_ENABLE_SESSION",
];

/** Which surfaces the program's one SQLite engine serves. */
type SqliteUse = "better" | "node" | "dual";

/** The vendored SQLite object for one flavor, compiled lazily on the
 * first SQLite-using build and cached like the zlib objects —
 * vendor/.cache/sqlite-<version>-<flavor>/sqlite3.o — with the same
 * atomic-rename publish. ONE translation unit, which is the whole point
 * of an amalgamation: it takes a while (roughly a minute at -Os on this
 * host) and then never again for that flavor.
 *
 * -Os, not -O2: the amalgamation's object dominates the image of any
 * binary that links it, and this project's size discipline is measured in
 * kilobytes on hello-world. asan matches the final link so the sanitized
 * lane instruments the engine too. */
async function ensureSqliteObjects(sanitize: boolean, driver: CcDriver, use: SqliteUse): Promise<string[]> {
  const flavor =
    (sanitize ? "asan" : "plain") +
    (driver.argv.length === 1 && driver.argv[0] === "clang" ? "" : "-zigcc") +
    (driver.target !== null ? `-${driver.target}` : "") +
    gcFlavor() +
    profFlavor() +
    (use === "better" ? "" : `-${use}`);
  const defines = use === "better" ? SQLITE_DEFINES : use === "node" ? NODE_SQLITE_DEFINES : DUAL_SQLITE_DEFINES;
  const vendor = vendorSqliteDir();
  const cacheRoot = join(vendor, "..", ".cache");
  const cacheDir = join(cacheRoot, `sqlite-${SQLITE_VERSION}-${flavor}`);
  const objects = [join(cacheDir, "sqlite3.o")];
  if ((await Promise.all(objects.map(fileExists))).every(Boolean)) {
    await checkToolchain(cacheDir, driver, "sqlite");
    return objects;
  }

  await mkdir(cacheRoot, { recursive: true });
  const buildDir = await mkdtemp(join(cacheRoot, `build-sqlite-${flavor}-`));
  try {
    await execFileAsync(
      driver.argv[0] ?? "clang",
      [
        ...driver.argv.slice(1),
        "-std=c11",
        ...driver.targetArgs,
        ...(sanitize ? ["-O1", "-fsanitize=address"] : ["-Os"]),
        ...gcSectionsCompileArgs(),
        ...defines,
        "-I", vendor,
        "-c", join(vendor, "sqlite3.c"),
        "-o", join(buildDir, "sqlite3.o"),
        ...profCflags(),
        ...layoutCovFlags(),
      ],
      { cwd: buildDir },
    );
    await stampToolchain(buildDir, driver);
    await rename(buildDir, cacheDir).catch(() => undefined);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return objects;
}

function vendorCurlDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "curl");
}

/** Every libcurl function scr_fetch_curl.c references — the generated import
 * stub defines exactly these. A new curl call in scr_fetch_curl.c that is
 * missing here fails the CROSS link immediately with the symbol's name
 * (host builds resolve it from the real system libcurl and never look). */
const CURL_STUB_SYMBOLS = [
  "curl_easy_cleanup", "curl_easy_getinfo", "curl_easy_init", "curl_easy_setopt", "curl_easy_strerror",
  "curl_free", "curl_global_cleanup", "curl_global_init",
  "curl_multi_add_handle", "curl_multi_cleanup", "curl_multi_info_read", "curl_multi_init",
  "curl_multi_perform", "curl_multi_poll", "curl_multi_remove_handle",
  "curl_slist_append", "curl_slist_free_all",
  "curl_url", "curl_url_cleanup", "curl_url_get", "curl_url_set",
];

/** The libcurl import stub for one CROSS target, generated lazily on the
 * first fetch-using cross build and cached like the zlib objects —
 * vendor/.cache/curl-stub-<target>/libcurl.so, atomic-rename publish. The
 * stub is empty definitions of CURL_STUB_SYMBOLS compiled `-shared` with
 * `-soname libcurl.so.4`: linking against it satisfies scr_fetch_curl.c's
 * references and records a plain `DT_NEEDED libcurl.so.4`, which the
 * TARGET system's real libcurl satisfies at load time (curl's unversioned
 * exports make the classic import-stub technique sound here — nothing
 * from the stub's bodies ever ships in the binary). One stub per target,
 * no sanitize flavor: the stub's code is never executed or instrumented,
 * and asan links against plain shared libraries freely. */
async function ensureCurlStub(driver: CcDriver): Promise<string> {
  const cacheRoot = join(vendorCurlDir(), "..", ".cache");
  const cacheDir = join(cacheRoot, `curl-stub-${driver.target}`);
  const lib = join(cacheDir, "libcurl.so");
  if (await fileExists(lib)) {
    await checkToolchain(cacheDir, driver, "curl-stub");
    return cacheDir;
  }

  await mkdir(cacheRoot, { recursive: true });
  const buildDir = await mkdtemp(join(cacheRoot, `build-curl-stub-`));
  try {
    const src = join(buildDir, "stub.c");
    await writeFile(src, CURL_STUB_SYMBOLS.map((s) => `void ${s}(void) {}\n`).join(""));
    await execFileAsync(driver.argv[0] ?? "clang", [
      ...driver.argv.slice(1),
      ...driver.targetArgs,
      "-shared", "-fPIC",
      "-Wl,-soname,libcurl.so.4",
      src,
      "-o", join(buildDir, "libcurl.so"),
    ]);
    // Atomic publish: rename fails if a concurrent build won the race, and
    // the winner's stub is just as good.
    const stageDir = `${buildDir}.stage`;
    await mkdir(stageDir);
    await copyFile(join(buildDir, "libcurl.so"), join(stageDir, "libcurl.so"));
    await stampToolchain(stageDir, driver);
    await rename(stageDir, cacheDir).catch(async () => {
      await rm(stageDir, { recursive: true, force: true });
    });
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return cacheDir;
}

/* Monocypher: X25519 + RFC 8032 Ed25519, two translation units, no build
 * system — compiled straight into the program like the runtime's own
 * sources rather than staged into a cached archive (the zlib/mbedTLS
 * shape) because there is nothing to configure. */
function vendorMonocypherDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "monocypher");
}

function vendorTlsDir(): string {
  return join(runtimeSrcDir(), "..", "vendor", "mbedtls");
}

/** What every translation unit that includes an mbedTLS header compiles with, the archive's and the runtime's alike: the vendored
 * headers plus scriptc's user config, which on x86-64 replaces mbedTLS's GCM by the AES-NI/PCLMULQDQ one of src/mbedtls-alt. A unit
 * built without it sees another GCM context, so this is the only spelling of the include path. The revision is a hash of those
 * sources: it names the archive's cache directory and, being a flag, keys the cached runtime objects too. */
function mbedtlsCompileArgs(): string[] {
  return [
    "-I", join(vendorTlsDir(), "include"),
    "-I", mbedtlsAltDir(),
    '-DMBEDTLS_USER_CONFIG_FILE="scr_mbedtls_config.h"',
    `-DSCR_MBEDTLS_ALT_REV=0x${mbedtlsAltRevision()}`,
  ];
}

function mbedtlsAltDir(): string {
  return join(runtimeSrcDir(), "mbedtls-alt");
}

/** The units of src/mbedtls-alt that join libmbedtls.a. */
const MBEDTLS_ALT_SOURCES = ["scr_gcm_alt.c", "scr_gcm_orig.c", "scr_chacha_alt.c", "scr_poly1305_alt.c"];

function mbedtlsAltRevision(): string {
  const hash = createHash("sha256");
  for (const name of ["scr_mbedtls_config.h", "gcm_alt.h", "chacha20_alt.h", "poly1305_alt.h", ...MBEDTLS_ALT_SOURCES, "../scr_aes_kernels.h", "../scr_ghash_kernels.h"]) {
    hash.update(`\0${name}\0`);
    hash.update(readFileSync(join(mbedtlsAltDir(), name)));
  }
  return hash.digest("hex").slice(0, 8);
}

/** The mbedTLS archive for one flavor, compiled lazily on the first
 * TLS-using build (~15s over ~110 TUs, parallelized) and cached like the
 * engine archive — vendor/.cache/mbedtls-<version>-<flavor>/libmbedtls.a —
 * with the same atomic-rename publish (parallel first builds race safely;
 * losers discard their work). Plain is -Os (the TLS stack is link-gated
 * but still wants its size class small); asan matches the final link so
 * the sanitized lane instruments every TLS path too. No CMake: the stock
 * config builds every library/*.c standalone with clang, so the recipe is
 * per-TU `-c` compiles plus one `ar rcs` — vendored-build machinery the
 * lre-objects cache already established.
 *
 * SCRIPTC_TARGET adds a per-target cache flavor (the lre-objects story):
 * TUs compile with `zig cc -target <triple>` and the archive is packed
 * with `zig ar` (llvm-ar — the host BSD ar has no business indexing ELF
 * objects). Host clang builds keep the exact historical clang + ar recipe; a host `zig cc` builds with itself, in a cache of its own. */
/** Who builds a vendored archive (libmbedtls.a, libqjs.a), and what tells its cache directory from another toolchain's: the driver's own compiler, whose
 * spellings its flags are in (`zig cc` with or without a cross target; `clang` otherwise), and the `ar` beside it. */
export function vendorArchiveToolchain(driver: Pick<CcDriver, "argv" | "target">): { compileArgv: string[]; arArgv: string[]; flavor: string } {
  const zig = driver.argv[0] === "zig";
  return {
    compileArgv: driver.argv,
    arArgv: zig ? ["zig", "ar"] : ["ar"],
    flavor: driver.target !== null ? `-${driver.target}` : zig ? "-zigcc" : "",
  };
}

async function ensureTlsArchive(sanitize: boolean, driver: CcDriver): Promise<string> {
  const toolchain = vendorArchiveToolchain(driver);
  const { compileArgv, arArgv } = toolchain;
  const flavor = `${sanitize ? "asan" : "plain"}${toolchain.flavor}${gcFlavor()}${profFlavor()}`;
  const vendor = vendorTlsDir();
  const cacheRoot = join(vendor, "..", ".cache");
  const cacheDir = join(cacheRoot, `mbedtls-${MBEDTLS_VERSION}-${mbedtlsAltRevision()}-${flavor}`);
  const archive = join(cacheDir, "libmbedtls.a");
  if (await fileExists(archive)) {
    await checkToolchain(cacheDir, driver, "mbedtls");
    return archive;
  }

  await mkdir(cacheRoot, { recursive: true });
  // One mbedTLS build per machine at a time (see withBuildLock): the workers that miss together wait for the first.
  return withBuildLock(`${cacheDir}.lock`, archive, () => buildTlsArchiveLocked(sanitize, driver, cacheRoot, cacheDir, flavor, vendor, archive, compileArgv, arArgv));
}

async function buildTlsArchiveLocked(
  sanitize: boolean,
  driver: CcDriver,
  cacheRoot: string,
  cacheDir: string,
  flavor: string,
  vendor: string,
  archive: string,
  compileArgv: string[],
  arArgv: string[],
): Promise<string> {
  const buildDir = await mkdtemp(join(cacheRoot, `build-mbedtls-${flavor}-`));
  try {
    const sources = [
      ...(await readdir(join(vendor, "library"))).filter((n) => n.endsWith(".c")).sort().map((n) => join(vendor, "library", n)),
      ...MBEDTLS_ALT_SOURCES.map((n) => join(mbedtlsAltDir(), n)),
    ];
    const cflags = [
      "-std=c11",
      ...driver.targetArgs,
      ...(sanitize ? ["-O1", "-fsanitize=address"] : ["-Os"]),
      ...gcSectionsCompileArgs(),
      ...mbedtlsCompileArgs(),
      "-I", join(vendor, "library"),
      ...profCflags(),
      ...layoutCovFlags(),
    ];
    const width = availableParallelism();
    for (let i = 0; i < sources.length; i += width) {
      await Promise.all(
        sources.slice(i, i + width).map((src) =>
          execFileAsync(
            compileArgv[0] ?? "clang",
            // The alt units are the record path itself: -O2 over the archive's -Os (a later -O wins).
            [...compileArgv.slice(1), ...cflags, ...(!sanitize && MBEDTLS_ALT_SOURCES.includes(basename(src)) ? ["-O2"] : []), "-c", src, "-o", join(buildDir, `${basename(src, ".c")}.o`)],
          ),
        ),
      );
    }
    await execFileAsync(arArgv[0] ?? "ar", [...arArgv.slice(1), "rcs", join(buildDir, "libmbedtls.a"), ...sources.map((s) => join(buildDir, `${basename(s, ".c")}.o`))]);
    // Atomic publish: rename fails if a concurrent build won the race, and
    // the winner's archive is just as good.
    const stageDir = `${buildDir}.stage`;
    await mkdir(stageDir);
    await copyFile(join(buildDir, "libmbedtls.a"), join(stageDir, "libmbedtls.a"));
    await stampToolchain(stageDir, driver);
    await rename(stageDir, cacheDir).catch(async () => {
      await rm(stageDir, { recursive: true, force: true });
    });
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
  return archive;
}

/* ── library mode: the static-archive artifact ────────────────────────────
 * One `scriptc build --lib` invocation produces <name>.lib.a: the program TU
 * object plus exactly the runtime objects the program's IR gates in, every
 * TU compiled with -DSCR_LIB (the per-flavor discipline that keeps library
 * objects apart from executable-lane objects — here trivially, because library
 * builds compile fresh into the archive and never touch the object cache).
 * The base set narrows from the executable lane's unconditional sources:
 * scr_async.c (fibers, timers, the loop) and scr_child.c drop — the
 * async_free refusal already guarantees nothing references them — and
 * scr_library.c (sink, arena, reset registry, library funnel) joins. The gated
 * units a library may reach are the pure-data ones (regex + the vendored matcher, assert,
 * inspect, symbol, searchParams, emitter+dyn_handle, zlib); every
 * loop-hooked or ambient unit was refused at SC4005 before emission.
 * External-symbol contract: undefined references only to libc/libm — which
 * is why zlib rides the VENDORED per-flavor objects here even on hosts
 * (the executable lane's system `-lz` cannot ride inside an archive). */

/** The library base: the executable lane's unconditional sources minus the
 * fiber/loop and child-process units, plus the library-mode TU.
 * scr_random_fill.c leaves with them: its whole subject is a deferral
 * queue, so it references the check-phase entry point, and an archive
 * carrying it would owe the embedder a symbol from a unit library links
 * exclude (the async_free gate refuses the crypto.randomFill surface long
 * before that, so no library build ever wanted it). */
/* The always-linked core with scr_url.c restored to its HISTORICAL POSITION
 * when the url gate is on — immediately after scr_path.c, where it sat while
 * it was unconditional.
 *
 * The position is not cosmetic. The linker lays .text out in input order, so
 * selecting the unit anywhere else relocates every function after it: measured
 * on zapo (a URL-using program whose link SET is unchanged either way), the
 * binary stayed exactly 29,851,136 bytes but 1,831,052 bytes of .text,
 * 510,120 of .rdata and 25,886 of .pdata differed — pure address shift, no
 * behaviour, and no way to tell that apart from a real change by reading a
 * hash. Placing the gated unit in its old slot makes a URL-using binary
 * BYTE-IDENTICAL to the pre-gate one, which is the standard the `net` gate
 * above already holds itself to ("no currently-linking binary changes by a
 * byte"). Only programs that shed the unit change, and they change by
 * -16,384. */
function coreRuntimeSources(url: boolean, coro: boolean, dynArr: boolean, frozenArr = false): string[] {
  const out: string[] = [];
  for (const f of RUNTIME_SOURCES) {
    // The stackless lane's unit, gated on the same predicate the EMITTER
    // uses (coroPlans().size > 0), so the link line and the emitted TU can
    // never disagree about whether the lane exists. Kept in its historical
    // slot per the rule above: a program that still links it is unchanged
    // by a byte; only programs that shed it move, and a static hello-world
    // sheds 4,608.
    if (f === "scr_coro.c" && !coro) continue;
    out.push(f);
    // The dyn-element array operations link only when the program uses them (dynArr,
    // from the IR): the unit needs the dyn tier, and the arrays it serves are the rare case.
    if (f === "scr_array.c" && dynArr) out.push("scr_array_dyn.c");
    if (f === "scr_array.c" && frozenArr) out.push("scr_array_frozen.c");
    if (url && f === "scr_path.c") out.push("scr_url.c");
  }
  return out;
}

const LIB_RUNTIME_SOURCES = [
  ...RUNTIME_SOURCES.filter(
    (f) => f !== "scr_async.c" && f !== "scr_coro.c" && f !== "scr_child.c" && f !== "scr_random_fill.c" && f !== "scr_pool.c" && f !== "scr_crypto_async.c",
  ),
  // The archive holds the dyn-element unit too: an archive member is pulled only when referenced.
  "scr_array_dyn.c",
  "scr_array_frozen.c",
  "scr_library.c",
];

/** LIB_RUNTIME_SOURCES with scr_url.c in its historical slot when the archive
 * needs it (the searchParams unit calls into it, so that gate implies this
 * one) — the coreRuntimeSources reason, applied to the archive lane. */
const LIB_RUNTIME_SOURCES_ORDERED = (url: boolean): string[] =>
  LIB_RUNTIME_SOURCES.flatMap((f) =>
    url && f === "scr_path.c" ? [f, "scr_url.c"] : [f],
  );

export interface LibArchiveOptions {
  /** The program TU (.c or .ll — clang compiles either with -c). */
  cPath: string;
  /** The archive to produce (<name>.lib.a). */
  outPath: string;
  sanitize?: boolean;
  /** IR-detected link gates (the compileC precedent, refusal-narrowed). */
  regex?: boolean;
  collate?: boolean;
  assert?: boolean;
  inspect?: boolean;
  symbol?: boolean;
  /** The program can hold a primitive-wrapper subclass instance or relink a prototype (moduleUsesWrapWatch): compiles the wrapper
   * cache's epoch bookkeeping in (-DSCR_WRAP_WATCH). Other programs keep the dyn insertion path unchanged. */
  wrapWatch?: boolean;
  /** A loop reuses an earlier call result (ir/call-reuse.ts): the dyn call door compiles in (-DSCR_CALLREUSE) with scr_callreuse.c. */
  callReuse?: boolean;
  /** A loop copies the bytes of an earlier writer call (ir/byte-copy.ts): links scr_bytecopy.c. */
  byteCopy?: boolean;
  /** The program clones an emitter (moduleUsesEmitterFork): listener tables are objects two emitters can share (-DSCR_EE_SHARED). */
  eeShared?: boolean;
  /** The program may ask util.inspect / util.format for colors (moduleUsesInspColors): compiles the stylize paths in (-DSCR_INSP_COLORS). */
  inspColors?: boolean;
  /** The program converts a function value to its source text (moduleUsesFnText
   * on the IR): compiles scr_fntext.c into the binary. Other programs keep
   * their exact link line. */
  fntext?: boolean;
  /** Pull scr_weak.c in. Set from moduleUsesWeakMap; a program with no
   * WeakMap keeps its exact link line and its exact scr_bytes_release. */
  weak?: boolean;
  url?: boolean;
  searchParams?: boolean;
  emitter?: boolean;
  zlib?: boolean;
  bigint?: boolean;
  asym?: boolean;
  /** The program can hold an ML-KEM key (moduleUsesMlkem): link its arithmetic instead of the stub. */
  mlkem?: boolean;
  rsaPubEnc?: boolean;
  cipher?: boolean;
  copying?: boolean;
  abortSignal?: boolean;
  /** An Event value anywhere: compiles scr_event.c and defines SCR_ABORT_EV (see CcOptions.event). */
  event?: boolean;
  /** The program calls timers/promises setTimeout with a value or options
   * (tp.setTimeoutV*): compiles scr_tp_value.c, which implies scr_abort.c and scr_async_dyn.c. */
  tpValue?: boolean;
  /** A process stream value is boxed into the dyn tree: links scr_proc_dyn.c (the same gate as the program lane). */
  procDyn?: boolean;
  /** A URL can reach the dynamic tree (moduleBoxesUrl): links scr_url_dyn.c. */
  urlDyn?: boolean;
}

export async function compileLibArchive(opts: LibArchiveOptions): Promise<void> {
  const rtDir = runtimeSrcDir();
  const driver = resolveCc();
  const sanitize = opts.sanitize ?? false;
  const regex = opts.regex ?? false;
  const lreObjects = regex ? await ensureLreObjects(sanitize, driver) : [];
  const zlibObjects = opts.zlib ? await ensureZlibObjects(sanitize, driver) : [];
  const sources = [
    ...LIB_RUNTIME_SOURCES_ORDERED(opts.url || opts.searchParams || false),
    // win32 targets compile the libc-shim TU into the archive (stpcpy,
    // arc4random_buf — scr_number.c/scr_lib.c/scr_bytes_io.c call them and
    // mingw's CRT has neither), exactly like compileC's unconditional win32
    // arm. The system-DLL imports the shim and scr_lib.c reference
    // (advapi32's CSPRNG/GetUserNameA, iphlpapi's GetAdaptersAddresses,
    // ws2_32's inet_ntop/htonl) stay the EMBEDDER's link line — an archive
    // carries no -l flags. Never present off win32, so host archives
    // cannot change by a byte.
    ...(targetPlatform(driver) === "win32" ? ["scr_win.c"] : []),
    ...(regex ? ["scr_regex.c"] : []),
    ...(regex && opts.collate ? ["scr_collate.c"] : []),
    ...(opts.assert || regex || opts.symbol ? ["scr_assert.c"] : []),
    ...(opts.inspect ? ["scr_inspect.c"] : []),
    ...(opts.symbol ? ["scr_symbol.c"] : []),
    ...(opts.fntext ? ["scr_fntext.c"] : []),
    ...(opts.weak ? ["scr_weak.c"] : []),
    ...(opts.searchParams || opts.urlDyn ? ["scr_url_params.c"] : []),
    ...(opts.emitter ? ["scr_events_emitter.c", "scr_dyn_handle.c"] : []),
    // scr_zlib_stream.c is deliberately absent: it needs scr_stream.c,
    // and library mode has no stream surface at all (no `stream` gate
    // above), so a zlibStream archive could not be link-closed. A library
    // that wants a streaming inflater exports the one-shot codec and lets
    // the embedder's own stream do the framing.
    ...(opts.zlib ? ["scr_zlib.c"] : []),
    ...(opts.bigint ? ["scr_bigint.c"] : []),
    ...(opts.procDyn ? ["scr_proc_dyn.c"] : []),
    ...(opts.urlDyn ? ["scr_url_dyn.c"] : []),
    ...(opts.bigint && opts.inspect ? ["scr_bigint_inspect.c"] : []),
    ...(opts.asym ? ["scr_asym.c", opts.mlkem ? "scr_mlkem.c" : "scr_mlkem_none.c"] : []),
    ...(opts.cipher ? ["scr_cipher.c", "scr_cipher_value.c"] : []),
    // The two-gate keyobj ↔ cipher bridge — see compileC's arm.
    ...(opts.asym && opts.cipher ? ["scr_cipher_key.c"] : []),
    ...(opts.copying ? ["scr_copying.c"] : []),
    ...(opts.abortSignal || opts.event ? ["scr_abort.c"] : []),
    ...(opts.event ? ["scr_event.c"] : []),
  ];
  assertRuntimeUnitsClosed(sources, false, "the library archive");
  const cflags = [
    "-std=c11",
    ...driver.targetArgs,
    ...optAuditArgs(sanitize),
    ...(opts.wrapWatch ? ["-DSCR_WRAP_WATCH"] : []),
    ...(opts.callReuse ? ["-DSCR_CALLREUSE"] : []),
    ...(opts.eeShared ? ["-DSCR_EE_SHARED"] : []),
    ...(opts.inspColors ? ["-DSCR_INSP_COLORS"] : []),
    ...(opts.symbol ? ["-DSCR_SYMTAB"] : []), // the runtime's symbol-property code is compiled in only for a program that links the symbol unit
    ...(opts.event ? ["-DSCR_ABORT_EV"] : []), // scr_abort.c's Event-aware dispatch, only for a program that links scr_event.c
    "-fno-math-errno",
    "-fno-strict-aliasing", // the emitted object model type-puns — see compileC's buildArgs
    ...gcSectionsCompileArgs(),
    "-Wno-deprecated-declarations",
    "-DSCR_LIB",
    // Same rule as compileC, same derivation: defined exactly when
    // scr_coro.c is in the link. The library path links it UNCONDITIONALLY
    // (LIB_RUNTIME_SOURCES carries both it and scr_async.c), so this is
    // unconditional too -- gating it on a coro flag the library path never
    // sets would leave scr_coro.c referencing a ScrPromise window that was
    // compiled out, i.e. undefined symbols at archive time.
    ...(LIB_RUNTIME_SOURCES_ORDERED(opts.url || opts.searchParams || false)
      .includes("scr_coro.c")
      ? ["-DSCR_CORO_LANE"]
      : []),
    "-I", rtDir,
    ...(regex ? ["-I", vendorEngineDir()] : []),
    ...(opts.zlib ? ["-I", vendorZlibDir()] : []),
  ];
  const arArgv = driver.argv[0] === "zig" ? [driver.argv[0]!, "ar"] : ["ar"];
  const buildDir = await mkdtemp(join(tmpdir(), "scriptc-lib-"));
  try {
    const objects: string[] = [];
    const compileOne = async (src: string, objName: string): Promise<void> => {
      const obj = join(buildDir, objName);
      const args = [
        ...driver.argv.slice(1),
        ...cflags,
        ...(src.endsWith(".ll") ? ["-Wno-override-module"] : []),
        "-c", src,
        "-o", obj,
      ];
      try {
        await execFileAsync(driver.argv[0] ?? "clang", args);
      } catch (err) {
        const stderr = (err as { stderr?: string }).stderr ?? String(err);
        throw new Error(
          `${driver.argv.join(" ")} failed compiling ${src} for the library archive.\n` +
            `This is a scriptc bug (generated/runtime C should always compile) unless the compiler itself is missing/broken.\n\n${stderr}`,
        );
      }
      objects.push(obj);
    };
    const stem = basename(opts.cPath).replace(/\.(c|ll)$/, "");
    await compileOne(opts.cPath, `${stem}.program.o`);
    const width = Math.min(4, availableParallelism());
    for (let i = 0; i < sources.length; i += width) {
      await Promise.all(sources.slice(i, i + width).map((f) => compileOne(join(rtDir, f), f.replace(/\.c$/, ".o"))));
    }
    objects.push(...lreObjects, ...zlibObjects);
    await rm(opts.outPath, { force: true }); // `ar r` would append into a stale archive
    await mkdir(dirname(opts.outPath), { recursive: true });
    await execFileAsync(arArgv[0] ?? "ar", [...arArgv.slice(1), "rcs", opts.outPath, ...objects]);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

/* ------------------- build cache (opt-in via SCRIPTC_CACHE_DIR) ----------------
 * Content-addressed caches that let repeat builds of unchanged programs skip
 * clang entirely — the test lanes' dominant cost. Two keyspaces under the
 * cache root:
 *
 *   bin/<key>       — whole program binaries. key = sha256(clang version,
 *                     runtime fingerprint (every .c/.h in the runtime src dir
 *                     plus the vendor pin QJS_COMMIT), the FULL normalized
 *                     command line, the emitted C bytes). Emitted C is
 *                     byte-stable by project invariant, so unchanged programs
 *                     hit; any flag difference — e.g. the sanitized lane's
 *                     -O1/-fsanitize=address/-DSCR_RC_AUDIT — lands in a
 *                     naturally distinct key. On a hit the cached binary is
 *                     copied and atomically renamed onto outPath (never an
 *                     in-place overwrite — see the hit path) and clang never
 *                     runs; the binary is still EXECUTED live by whoever
 *                     asked for it, so no comparison or sanitizer coverage
 *                     is ever skipped.
 *
 *   obj/<set>/<f>.o — per-flavor runtime objects for cache-miss builds. The
 *                     historical single invocation recompiles every runtime
 *                     TU per program (~1.3s at -O2); with cached objects a
 *                     miss compiles ONLY the program's C and links (~0.15s).
 *                     The clang driver hands every input the same option set,
 *                     so per-TU `-c` compiles with those options plus a final
 *                     link reproduce the single invocation exactly. Object
 *                     compiles go through ccache when it is installed (silent
 *                     fallback when not).
 *
 * Escape hatches, honored in BOTH directions (no reads, no writes): leave
 * SCRIPTC_CACHE_DIR unset (the production default — the CLI never caches unless
 * asked; vitest.config.ts sets it for the test lanes) or set SCRIPTC_NO_CACHE=1.
 * Either way compileC issues the exact historical command line.
 *
 * Eviction: size-capped LRU over the whole cache root (SCRIPTC_CACHE_MAX_MB,
 * default 4096) swept at most once per process after a write; reads bump
 * mtimes. The harness's oracle cache lives under the same root and is swept
 * by the same pass. Cache trouble is never a build failure — every cache
 * error falls back to a real compile. */

export function cacheRootDir(): string | null {
  if (process.env["SCRIPTC_NO_CACHE"] === "1") return null;
  // SCRIPTC_NO_BIN_CACHE=1: every program is compiled LIVE (no early frontend cache, no cached binary, nothing published),
  // but the runtime OBJECTS stay cached - see objectCacheRootDir. For a lane whose verdict must come from a live compile of
  // the program and which would otherwise recompile the runtime's ~60 sources for every one.
  if (process.env["SCRIPTC_NO_BIN_CACHE"] === "1") return null;
  const dir = process.env["SCRIPTC_CACHE_DIR"];
  return dir !== undefined && dir !== "" ? dir : null;
}

/** The root of the runtime-object cache: the cache root unless SCRIPTC_NO_CACHE=1 turns every cache off. A cached object is
 * keyed by the driver, its version, the content hash of every runtime and vendored C source and header, and the whole
 * flag set (ensureRuntimeObjects), so a stale object cannot be served; it holds no program code. */
export function objectCacheRootDir(): string | null {
  if (process.env["SCRIPTC_NO_CACHE"] === "1") return null;
  const dir = process.env["SCRIPTC_CACHE_DIR"];
  return dir !== undefined && dir !== "" ? dir : null;
}

const ccVersionMemos = new Map<string, Promise<string>>();
function ccVersionOnce(argv: string[]): Promise<string> {
  const key = argv.join("\x1f");
  let memo = ccVersionMemos.get(key);
  if (memo === undefined) {
    // cwd: the version probe must not touch the caller's directory —
    // `zig cc --version` (zig 0.16) drops an empty a.o wherever it runs.
    // `zig cc --version` reports the clang zig embeds, not zig itself: two zig
    // releases that embed the same clang (and so print the same first line)
    // ship different libc/CRT objects. A zig driver therefore adds its own
    // version to the identity, so a zig upgrade can never serve an old binary.
    const driverVersion = execFileAsync(argv[0] ?? "clang", [...argv.slice(1), "--version"], { cwd: tmpdir() }).then(
      (r) => r.stdout.split("\n", 1)[0] ?? "",
    );
    const zigVersion = (basename(argv[0] ?? "") === "zig" || basename(argv[0] ?? "") === "zig.exe")
      ? execFileAsync(argv[0] ?? "zig", ["version"], { cwd: tmpdir() }).then((r) => `zig ${r.stdout.trim()}`)
      : Promise.resolve("");
    memo = Promise.all([driverVersion, zigVersion]).then(([d, z]) => (z === "" ? d : `${d}\n${z}`));
    ccVersionMemos.set(key, memo);
  }
  return memo;
}

let ccacheMemo: Promise<boolean> | null = null;
function ccacheAvailable(): Promise<boolean> {
  ccacheMemo ??= execFileAsync("ccache", ["--version"]).then(
    () => true,
    () => false,
  );
  return ccacheMemo;
}

/** Every .c/.h the compiler can feed a compile, relative to the runtime
 * package root: the runtime src dir AND the vendored tree beside it. Sorted,
 * so the fingerprint below is order-stable.
 *
 * `.cache` is excluded because it is build OUTPUT living inside the vendored
 * tree (libqjs.a, the lre/zlib/sqlite object sets); hashing it would make the
 * fingerprint depend on its own products. */
async function fingerprintInputs(dir: string, rel: string, out: [string, string][]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // a vendored tree that is not checked out contributes nothing
  }
  for (const ent of entries) {
    if (ent.name === ".cache" || ent.name === "node_modules") continue;
    const child = `${rel}/${ent.name}`;
    if (ent.isDirectory()) await fingerprintInputs(join(dir, ent.name), child, out);
    else if (ent.isFile() && (ent.name.endsWith(".c") || ent.name.endsWith(".h"))) out.push([child, join(dir, ent.name)]);
  }
}

/** Content hash of every C source and header a build can compile: the runtime
 * src dir AND the vendored sources beside it, plus the vendor version pins.
 *
 * The vendored half is not decoration. `scr_number.c` textually `#include`s
 * `../vendor/ryu/d2s.c`, and monocypher's two TUs are handed to `rt()` like
 * any runtime source — so both land in the object cache under a key that,
 * before this covered them, moved for a `src/` edit and NOT for theirs. The
 * result was the worst failure a cache can have: a stale object under a live
 * key, linked into a binary that built clean, ran, and printed wrong numbers.
 * A key that cannot see one of its inputs must not be trusted to be a hit.
 *
 * The version pins stay because they cover what content hashing here cannot:
 * the CMake-configured engine archive and the per-target vendor object sets,
 * whose own caches key on the same strings.
 *
 * Cost: the stat signature (~440 files) is a few ms and runs per build; the
 * ~26 MB content hash behind it runs once per process and again only when a
 * source actually changes. */
let rtFingerprintMemo: { sig: string; hash: string } | null = null;
export async function runtimeFingerprint(rtDir: string): Promise<string> {
  const inputs: [string, string][] = [];
  await fingerprintInputs(rtDir, "src", inputs);
  await fingerprintInputs(join(rtDir, "..", "vendor"), "vendor", inputs);
  inputs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const stats = await Promise.all(inputs.map(([, p]) => stat(p)));
  // rtDir leads the signature: the per-file entries are RELATIVE names, so
  // two different runtime trees of the same shape would otherwise share one
  // memo slot. Production only ever sees one rtDir per process; a test that
  // builds two of them would have read the first one's hash for the second.
  const sig =
    `${rtDir}\0` + stats.map((s, i) => `${inputs[i]?.[0] ?? ""}:${s.size}:${s.mtimeMs}`).join("|");
  if (rtFingerprintMemo !== null && rtFingerprintMemo.sig === sig) return rtFingerprintMemo.hash;
  const h = createHash("sha256").update(QJS_COMMIT).update(QJS_LOCAL_PATCH).update(MBEDTLS_VERSION).update(ZLIB_VERSION).update(SQLITE_VERSION);
  for (const [name, path] of inputs) h.update(name).update("\0").update(await readFile(path)).update("\0");
  const hash = h.digest("hex");
  rtFingerprintMemo = { sig, hash };
  return hash;
}

/** Staging for in-progress object compiles. Deliberately NOT under `obj/`:
 * pruneCache walks the whole cache root, and a staging directory inside the
 * swept tree means a sweep can delete an object out of a compile that is
 * still running. `obj/` now holds published objects only. */
function objStagingRoot(root: string): string {
  return join(root, "staging");
}

/** How many compile jobs one build may run at once: SCRIPTC_CC_JOBS, else the CPU count. */
function ccJobCount(): number {
  const raw = process.env["SCRIPTC_CC_JOBS"];
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : availableParallelism();
}

/** The cached .o set for one flag flavor, compiled on first need. Concurrent
 * first builds (parallel test workers on a cold cache) may duplicate work;
 * per-file atomic renames make every winner equivalent. */
async function ensureRuntimeObjects(
  root: string,
  ccArgv: string[],
  cflags: string[],
  sources: string[],
  keyPrefix: string,
  post?: (obj: string) => Promise<void>,
  /** The key prefix of the same set WITHOUT `post`: a missing object is derived from that set's object (copy + post) instead of recompiled. */
  derivePrefix?: string,
): Promise<Map<string, string>> {
  const setKey = createHash("sha256")
    .update(keyPrefix)
    .update(cflags.join("\x1f"))
    .digest("hex")
    .slice(0, 24);
  const objDir = join(root, "obj", setKey);
  const objOf = (src: string): string => join(objDir, `${basename(src, ".c")}.o`);
  const deriveFrom = derivePrefix === undefined ? null : join(root, "obj", createHash("sha256").update(derivePrefix).update(cflags.join("\x1f")).digest("hex").slice(0, 24));
  const present = await Promise.all(sources.map((s) => fileExists(objOf(s))));
  const missing = sources.filter((_, i) => !present[i]);
  // An object HIT bumps its mtime, exactly as a binary hit does. Without this
  // the LRU sweep read "oldest" as "coldest" and evicted the hottest objects
  // in the tree first — they are written once and then only ever read, so
  // their mtime never moved again no matter how many builds depended on them.
  const now = new Date();
  await Promise.all(
    sources.filter((_, i) => present[i]).map((s) => utimes(objOf(s), now, now).catch(() => undefined)),
  );
  if (missing.length > 0) {
    // ccache wraps only the default clang driver — multi-word drivers
    // (`zig cc`) run bare; their object sets are keyed apart anyway.
    const useCcache = ccArgv.length === 1 && ccArgv[0] === "clang" && (await ccacheAvailable());
    await mkdir(objDir, { recursive: true });
    await mkdir(objStagingRoot(root), { recursive: true });
    const tmpDir = await mkdtemp(join(objStagingRoot(root), "build-"));
    try {
      // Modest parallelism: a flavor's objects build once, but several cold
      // workers can race here — keep each build's CPU footprint small.
      const width = 4;
      for (let i = 0; i < missing.length; i += width) {
        await Promise.all(
          missing.slice(i, i + width).map(async (src) => {
            const tmpObj = join(tmpDir, `${basename(src, ".c")}.o`);
            if (post !== undefined && deriveFrom !== null) {
              const from = join(deriveFrom, `${basename(src, ".c")}.o`);
              if (await fileExists(from)) {
                await copyFile(from, tmpObj);
                await post(tmpObj);
                await rename(tmpObj, objOf(src));
                return;
              }
            }
            const argv = [...(useCcache ? ["ccache"] : []), ...ccArgv, ...cflags, "-c", src, "-o", tmpObj];
            await execFileAsync(argv[0] ?? "clang", argv.slice(1));
            if (post !== undefined) await post(tmpObj);
            await rename(tmpObj, objOf(src));
          }),
        );
      }
    } catch (err) {
      // A compile that threw leaves behind the key directory it pre-created.
      // An empty key is already a MISS — the presence check is per FILE, not
      // per directory — but an empty directory is what a reader of this cache
      // sees first, and 61 of them once read as a code regression. Take it
      // back out, but only on this path: a concurrent first build may be
      // renaming its objects into the very same directory, and an
      // unconditional rmdir in `finally` would pull it out from under that
      // build's rename. rmdir is a no-op the moment anything is in there.
      await rmdir(objDir).catch(() => undefined);
      throw err;
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }
  return new Map(sources.map((s) => [s, objOf(s)]));
}

/** Every cached object the link is about to open, still there?
 *
 * ensureRuntimeObjects checks existence and then RETURNS paths; the linker
 * opens them some hundreds of milliseconds later. Any concurrent sweep — or
 * a hand `rm` — in that window turned into `lld-link: error: could not open
 * '…/scr_number.o'`, a wall of link errors carrying no assertion text that
 * reads exactly like a code regression. Re-checking immediately before the
 * link closes the window: a missing object becomes a recompile (below), and
 * in the worst case a slower but CORRECT build. */
async function objectsStillPresent(objects: Map<string, string>): Promise<boolean> {
  const paths = [...new Set(objects.values())];
  return (await Promise.all(paths.map(fileExists))).every(Boolean);
}

/** Size-capped LRU sweep of the whole cache root, at most once per process
 * and only after a write. Oldest-mtime files go first until the tree is back
 * under 75% of the cap; read hits bump mtimes so hot entries survive.
 *
 * Two things this sweep must not touch, both learned the hard way:
 *
 *   staging/  — in-progress compiles. A sweep that deletes a half-written
 *               object out from under the compiler is a build failure with
 *               no cause visible anywhere near it.
 *
 *   obj/      — the runtime object sets. They are the expensive half to
 *               rebuild (a cold set is ~40 s; the binaries it protects are
 *               ~1 s each to relink) and the cheap half to keep: on the host
 *               that reported this, obj/ was 69 MB in 601 objects of a
 *               3,995 MB tree, while bin/ was 3,897 MB in 5,198 entries —
 *               56x the bytes, in entries averaging 768 KB against the
 *               objects' 118 KB. Evicting from bin/ first frees 6.5x more
 *               per entry and leaves alone the objects that every concurrent
 *               build is CURRENTLY holding open by path. Their bytes still
 *               count toward `total`, so bin/ is trimmed enough to bring the
 *               whole tree under the cap.
 *
 * If bin/ alone cannot reach the target the sweep stops there rather than
 * reaching into obj/: a cache that is merely too big is a tuning problem,
 * and a cache that deletes what a running link is about to open is not. */
let pruneDone = false;
async function pruneCache(root: string): Promise<void> {
  if (pruneDone) return;
  pruneDone = true;
  await pruneCacheOnce(root);
}

/** The sweep itself, without the once-per-process latch — the latch is a
 * cost control, and a test that could only ever run it once could not show
 * that it both spares obj/ AND still evicts from bin/. A sweep that evicted
 * nothing would make every race test pass for the wrong reason. */
export async function pruneCacheOnce(root: string): Promise<void> {
  const capBytes = Number(process.env["SCRIPTC_CACHE_MAX_MB"] ?? "4096") * 1024 * 1024;
  if (!Number.isFinite(capBytes) || capBytes <= 0) return;
  const objRoot = join(root, "obj");
  const stagingRoot = objStagingRoot(root);
  const files: { path: string; size: number; mtimeMs: number; evictable: boolean }[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (dir === stagingRoot) return; // live compiles: never walked, never swept
    const evictable = dir !== objRoot && !dir.startsWith(`${objRoot}${sep}`);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) await walk(p);
      else if (ent.isFile()) {
        const s = await stat(p).catch(() => null);
        if (s !== null) files.push({ path: p, size: s.size, mtimeMs: s.mtimeMs, evictable });
      }
    }
  };
  await walk(root);
  let total = files.reduce((n, f) => n + f.size, 0);
  const recent = Date.now() - 60 * 60 * 1000; // never evict anything a live run may be using
  if (total > capBytes) {
    const candidates = files.filter((f) => f.evictable).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const f of candidates) {
      if (total <= capBytes * 0.75 || f.mtimeMs > recent) break;
      await unlink(f.path).catch(() => undefined);
      total -= f.size;
    }
  }
  await reclaimDeadObjectKeys(objRoot, files);
  await sweepAbandonedStaging(stagingRoot);
}

/** Staging directories left by builds that died before their `finally` ran.
 *
 * Moving staging out of the swept tree is what stops a sweep from deleting an
 * object out of a running compile — but it also means nothing reclaims a
 * staging directory whose process was killed, and processes here are killed
 * routinely. So it is swept on its own terms: whole directories, and only
 * those nothing has written to in six hours. No compile runs for six hours;
 * a directory that old has no process behind it. */
async function sweepAbandonedStaging(stagingRoot: string): Promise<void> {
  const entries = await readdir(stagingRoot, { withFileTypes: true }).catch(() => []);
  const abandoned = Date.now() - 6 * 60 * 60 * 1000;
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = join(stagingRoot, ent.name);
    const s = await stat(dir).catch(() => null);
    if (s !== null && s.mtimeMs < abandoned) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** obj/ is spared by the sweep above, which on its own would let it grow
 * without bound: every runtime or vendor edit mints a fresh fingerprint and
 * so a fresh key directory, and the old one is never revisited. Trading a
 * wrong answer for a disk leak is not a fix either.
 *
 * So obj/ gets its own, much more careful reclamation:
 *
 *   - whole KEY DIRECTORIES, never individual objects. A key is all-or-
 *     nothing, so no build can ever meet a half-populated one;
 *   - only keys whose NEWEST file is more than a day old. Object hits bump
 *     mtimes now, so that timestamp is a true last-used time: a day-old key
 *     is one that no build has wanted since yesterday, not merely one that
 *     was written long ago — which is exactly the distinction the old sweep
 *     could not make, and why it ate the hottest objects in the tree;
 *   - and only above obj/'s own budget, so the common case does nothing.
 *
 * Even if this did race a build that had already resolved such a key, the
 * pre-link re-check turns it into a recompile rather than a link error. */
async function reclaimDeadObjectKeys(
  objRoot: string,
  files: { path: string; size: number; mtimeMs: number }[],
): Promise<void> {
  const capBytes = Number(process.env["SCRIPTC_OBJ_CACHE_MAX_MB"] ?? "512") * 1024 * 1024;
  if (!Number.isFinite(capBytes) || capBytes <= 0) return;
  const keys = new Map<string, { size: number; newestMs: number }>();
  const prefix = `${objRoot}${sep}`;
  for (const f of files) {
    if (!f.path.startsWith(prefix)) continue;
    const rest = f.path.slice(prefix.length);
    const cut = rest.indexOf(sep);
    if (cut <= 0) continue; // a stray file directly under obj/, not a key
    const dir = join(objRoot, rest.slice(0, cut));
    const prev = keys.get(dir) ?? { size: 0, newestMs: 0 };
    keys.set(dir, { size: prev.size + f.size, newestMs: Math.max(prev.newestMs, f.mtimeMs) });
  }
  let total = [...keys.values()].reduce((n, k) => n + k.size, 0);
  if (total <= capBytes) return;
  const dead = Date.now() - 24 * 60 * 60 * 1000;
  const oldestFirst = [...keys.entries()].sort((a, b) => a[1].newestMs - b[1].newestMs);
  for (const [dir, info] of oldestFirst) {
    if (total <= capBytes * 0.75 || info.newestMs > dead) break;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    total -= info.size;
  }
}

/** Compiles one C program together with the runtime sources.
 * Without a cache dir (the production default), the runtime (a dozen small
 * files) is recompiled on every build in one historical clang invocation —
 * no cached-archive staleness bugs. --dynamic additionally compiles
 * scr_island.c under SCR_DYNAMIC and links the cached engine archive (built
 * lazily, see above); regex-using programs additionally compile scr_regex.c
 * and link libregexp (the cached objects, or the archive's own copy under
 * --dynamic). Without either, the command line is exactly the historical
 * one — regex-free static builds must stay byte-identical.
 *
 * With SCRIPTC_CACHE_DIR set (the test lanes; see the cache block above),
 * unchanged programs skip clang via the binary cache, and misses link the
 * program's own TU against cached per-flavor runtime objects. */
function icuUseFromOptions(opts: CcOptions): IcuUse | null {
  if (!opts.icuNf && !opts.icuDate) return null;
  const langs: string[] = [];
  for (const k of Object.keys(opts)) if (k.startsWith("icuLang.") && (opts as unknown as Record<string, unknown>)[k] === true) langs.push(k.slice(8));
  return { nf: opts.icuNf === true, curr: opts.icuCurr === true, unit: opts.icuUnit === true, zone: opts.icuZone === true, date: opts.icuDate === true, langs: opts.icuAll === true ? null : langs.sort() };
}

export async function compileC(opts: CcOptions): Promise<void> {
  // scr_node_sqlite.c calls into these units whatever else the program does.
  if (opts.nodeSqlite) opts = { ...opts, symbol: true, dynInvoke: true, dynAsync: true, bigint: true };
  layoutProfileActive = opts.layoutProfile ?? false;
  const rtDir = runtimeSrcDir();
  // The ICU locale data unit: generated beside the program, compiled with it (never through the runtime object cache).
  let icuFile: string | undefined;
  const icu = icuUseFromOptions(opts);
  if (icu !== null) {
    icuFile = join(dirname(opts.outPath), `${basename(opts.cPath).replace(/\.(c|ll)$/, "")}.icu.c`);
    await writeFile(icuFile, icuDataSource(rtDir, icu));
  }
  const dynamic = opts.dynamic ?? false;
  const coro = opts.coro ?? false;
  const dynArr = opts.dynArr ?? false;
  const frozenArr = opts.frozenArr ?? false;
  const regex = opts.regex ?? false;
  // fetch's implementation switch: the default is the NATIVE bridge
  // (scr_fetch.c over scr_net + scr_tls + scr_http's client parser +
  // zlib — no libcurl anywhere), which implies the socket units into the
  // link. SCRIPTC_FETCH_CURL=1 keeps the retired curl reference
  // (scr_fetch_curl.c + system libcurl / the linux soname stub)
  // compilable for one release as the flip's reference.
  const fetchOn = opts.fetch ?? false;
  const curlFetch = fetchOn && process.env["SCRIPTC_FETCH_CURL"] === "1";
  const nativeFetch = fetchOn && !curlFetch;
  // The island's node:http/https client bridge: embedded graphs that
  // import those builtins get working clients over the same socket units
  // (native-fetch builds always carry it — scr_fetch_install registers it).
  const netIsland = dynamic && ((opts.netIsland ?? false) || nativeFetch);
  // globalThis.WebSocket pulls the same net/http/tls triple the native
  // fetch bridge does: the frame codec dials over scr_net, wss:// rides
  // scr_tls.c's client wrap, and scr_tls.c's https half calls into
  // scr_http.c unconditionally (measured -- the link fails on
  // scr_http_request_ex without it).
  const wsDispatch = opts.wsDispatch ?? false;
  const wsGlobal = (opts.wsGlobal ?? false) || wsDispatch;
  // The server-family gates CLOSE over each other here, not only in the IR
  // detectors that happen to call this (ir/nodes.ts makes moduleUsesNet
  // answer true for every http/tls/https/http2 spelling). Measured edges:
  // scr_http.c and scr_tls.c both call into scr_net.c; scr_tls.c calls into
  // scr_http.c; scr_http2.c calls into all three. Every combination the
  // detectors can produce today already carried the implied units, so no
  // currently-linking binary changes by a byte — this is what stops a
  // FUTURE detector edge (http2Session/http2Stream reaching the IR with no
  // http2.* libCall beside it) from becoming an lld-link error.
  const http2 = opts.http2 ?? false;
  // The STATIC fetch. It stands on exactly the units the island fetch
  // does, and closes over them for the same reason every gate here does:
  // a `false` that should be `true` is an undefined symbol at the very
  // end of the build, naming no gate. It also drags the abort seam
  // whenever a signal is in the program, because the seam names
  // scr_http_client_signal, which lives behind the abortHttp gate.
  const fetchStatic = (opts.fetchStatic ?? false) && !dynamic;
  /* better-sqlite3. Static-lane only, like fetchStatic: under --dynamic
   * the package's own JS is what an import reaches (the island path), and
   * two implementations of one specifier in one binary would be a
   * question with no right answer. */
  const sqlite = (opts.sqlite ?? false) && !dynamic;
  const nodeSqlite = (opts.nodeSqlite ?? false) && !dynamic;
  const wrtc = opts.wrtc ?? false;
  // crypto.publicEncrypt's one lowered shape (RSA-OAEP/SHA-1,
  // scr_rsa_pubenc.c) needs the same vendored mbedTLS archive as tls/wrtc
  // but neither of those units -- see the tlsArchive gate below.
  const rsaPubEnc = opts.rsaPubEnc ?? false;
  const dateUnit = opts.date ?? false;
  const dateDynUnit = (opts.dateDyn ?? false) && dateUnit;
  const dateFmtUnit = ((opts.dateFmt ?? false) || dateDynUnit) && dateUnit;
  const dateIntlUnit = ((opts.dateIntl ?? false) || dateDynUnit) && dateUnit;
  const dateTzUnit = ((opts.dateTz ?? false) || dateFmtUnit || dateIntlUnit) && dateUnit;
  const opaqueUnit = opts.opaque ?? false;
  const dynProtoUnit = opts.dynProto ?? false;
  const dynGopdUnit = opts.dynGopd ?? false;
  const dynGopdAnyUnit = opts.dynGopdAny ?? false;
  const fetchAbort = fetchStatic && (opts.abortSignal ?? false);
  const fetchDispatch = (opts.fetchDispatch ?? false) && fetchStatic;
  const fetchBody = (opts.fetchBody ?? false) && fetchStatic;
  const abortHttp = (opts.abortHttp ?? false) || fetchAbort;
  const tls = (opts.tls ?? false) || http2 || nativeFetch || netIsland || wsGlobal || fetchStatic;
  /* The body view implies BOTH halves it bridges, for the abortHttp
   * reason: the two detectors answer independently and one of them can be
   * false at a site that needs the unit. */
  /* an IncomingMessage reached through an untyped value is iterated through its body view */
  const aiterHttp = (opts.dynAiter ?? false) && (opts.http ?? false);
  const httpBody = (opts.httpBody ?? false) || aiterHttp;
  const stream = (opts.stream ?? false) || httpBody;
  /* The seam implies its two halves: a wrong `false` here would be an
   * undefined symbol at the very end of the build naming no gate. */
  const tpValue = opts.tpValue ?? false;
  const abortSignal = (opts.abortSignal ?? false) || abortHttp || tpValue || (opts.event ?? false);
  const http = (opts.http ?? false) || tls || http2 || nativeFetch || netIsland || wsGlobal || abortHttp || httpBody || fetchStatic;
  const net = (opts.net ?? false) || http || tls || http2 || nativeFetch || netIsland || wsGlobal || fetchStatic;
  /* scr_url.c's gate closes over every unit that calls into it, the `net`
   * discipline one line up. Measured edges (objects paired U-against-T,
   * the RUNTIME_UNIT_DEPS recipe): scr_http.c, scr_url_params.c,
   * scr_ws_client.c and scr_ws_global.c in both modes; scr_fetch.c and
   * scr_island.c under SCR_DYNAMIC — those two need the vendored engine
   * headers to compile, so their edges were read off the source
   * (scr_fetch.c:304, scr_island.c:3169) rather than off an object.
   * `dynamic` stands in for the island's own gate (engineArchive, derived
   * further down) because every --dynamic build links scr_island.c and
   * such a build already carries the ~620KB engine — spending a
   * conservative 16KB there costs nothing anyone measures. */
  const url = (opts.url ?? false) || http || (opts.searchParams ?? false) || wsGlobal || fetchOn || dynamic || (opts.engine ?? false) || fetchStatic;
  const driver = resolveCc();
  if (driver.target !== null) {
    // See the resolveCc block: these inputs are built on and for the HOST
    // (vendored archives, system libs). Regex, zlib, and the engine archive
    // are NOT here: their vendored sources are plain C that ensureLreObjects
    // / ensureZlibObjects / buildEngineArchiveCross compile per target with
    // the driver itself — win32 included (the Windows lane runs the
    // @dynamic corpus and the zlib program against the box's Node). The
    // NATIVE fetch rides the socket units and cross-compiles with them —
    // no gate; only the retired curl REFERENCE (SCRIPTC_FETCH_CURL=1)
    // keeps a linux-only arm (the vendored curl headers + the generated
    // soname stub, ensureCurlStub — win32 has no system libcurl contract
    // to bind at load time). The event-loop units, tls, and dgram cross-compile to Linux
    // AND Windows (scr_platform.h poller + per-target mbedTLS; the
    // loop's win32 arm is WSAPoll, scr_loop_wsapoll.c, and the socket
    // units' win32 arms respell winsock behind POSIX-errno wrappers —
    // scr_net.c/scr_dgram.c/scr_tls.c). The events unit cross-compiles
    // everywhere: its win32 arm is CRT signal() +
    // PeekNamedPipe/WaitForSingleObject probes (scr_events.c), served by
    // the loop's capped win32 idle sleep (scr_async.c).
    const unsupported = (
      [
        // The NATIVE fetch cross-compiles wherever the socket units do
        // (linux and win32 both); only the retired curl reference keeps
        // its linux-only soname-stub arm.
        ["fetch (SCRIPTC_FETCH_CURL)", curlFetch && targetPlatform(driver) !== "linux"],
      ] as const
    )
      .filter(([, on]) => on)
      .map(([name]) => name);
    if (unsupported.length > 0) {
      throw new Error(
        `SCRIPTC_TARGET=${driver.target}: ${unsupported.join(", ")} not supported for this cross target ` +
          `(the retired curl reference keeps a LINUX-ONLY cross arm: vendored curl headers plus the generated libcurl.so.4 soname stub, ensureCurlStub — unset SCRIPTC_FETCH_CURL for the native fetch, which rides the socket units and has no linux-only arm).`,
      );
    }
  }
  // SCR_ENGINE: a program with a non-foldable Function site links the same
  // vendored engine without the --dynamic lane (see the options doc).
  const engineOnly = !dynamic && (opts.engine ?? false);
  /* The engine marshals a class instance by running its members (scr_island.c isl_inst_*): the dispatch units link with it. */
  const engineAny = (engineOnly || dynamic) && (opts.islInst ?? false);
  const engineArchive = dynamic || engineOnly ? await ensureEngineArchive(opts.sanitize ?? false, driver) : null;
  /* The WebRTC path needs the SAME vendored mbedTLS archive (DTLS 1.2,
   * ECDSA P-256, SHA-256) but NOT scr_tls.c, which is the TLS-over-TCP
   * client; crypto.publicEncrypt's RSA-OAEP lowering (scr_rsa_pubenc.c)
   * needs it too but is neither. Gating the archive on `tls || wrtc ||
   * rsaPubEnc` and scr_tls.c on `tls` alone keeps every existing TLS and
   * WebRTC program's link line byte-identical -- for them `rsaPubEnc` is
   * false and the extra arm never fires. */
  const tlsArchive = tls || wrtc || rsaPubEnc ? await ensureTlsArchive(opts.sanitize ?? false, driver) : null;
  // --dynamic + regex shares the archive's libregexp (its host hooks and
  // ours would collide; see scr_regex.c) — the standalone objects are for
  // static builds only.
  // The engine-only build (SCR_ENGINE) links the same archive, so it shares the archive's libregexp and hooks too.
  const lreObjects = regex && !dynamic && !engineOnly ? await ensureLreObjects(opts.sanitize ?? false, driver) : [];
  // Vendored zlib is for cross builds and for zig cc, which finds no libz on a
  // Windows host; other host builds keep the historical `-lz` system link (see
  // CcOptions.zlib). The native fetch's gzip decoder rides the same objects/link.
  const vendorZlib = driver.target !== null || driver.argv[0] === "zig";
  const zlibObjects =
    ((opts.zlib ?? false) || nativeFetch || (opts.fetchStatic ?? false)) && vendorZlib
      ? await ensureZlibObjects(opts.sanitize ?? false, driver)
      : [];
  // The vendored database engine — one object, both host and cross (the
  // amalgamation is plain C with no system dependency to substitute).
  const sqliteObjects =
    sqlite || nodeSqlite
      ? await ensureSqliteObjects(opts.sanitize ?? false, driver, !nodeSqlite ? "better" : sqlite ? "dual" : "node")
      : [];
  // The libcurl import stub is likewise CROSS-only — host builds keep the
  // exact historical system `-lcurl` link (see CcOptions.fetch). Curl
  // reference builds only.
  const curlStubDir =
    curlFetch && driver.target !== null ? await ensureCurlStub(driver) : null;
  const layoutLink = await layoutLinkArgs(driver, opts.layoutOrder, opts.outPath, [opts.cPath, ...(opts.programUnits ?? [])]);
  // The lld lane (an ordered build linked by ld.lld): the objects it links carry no merge flag, so lld keeps their strings in input order.
  const stripTool = layoutLink.args.includes("-fuse-ld=lld") && process.env["SCRIPTC_KEEP_STRING_MERGE"] !== "1" ? await objcopyTool() : null;
  // rt() maps each runtime source's path on the command line: identity for
  // the historical single invocation, cached-.o substitution on cache misses.
  const buildArgs = (rt: (path: string) => string, pu: (path: string) => string = (p) => p): string[] => [
    "-std=c11",
    ...(engineOnly ? ["-DSCR_ENGINE"] : []),
    ...driver.targetArgs,
    ...optAuditArgs(opts.sanitize ?? false),
    ...(opts.wrapWatch ? ["-DSCR_WRAP_WATCH"] : []),
    ...(opts.callReuse ? ["-DSCR_CALLREUSE"] : []),
    ...(opts.eeShared ? ["-DSCR_EE_SHARED"] : []),
    // The wrapper-object / prototype-link code of the always-linked dyn core compiles in only for a program that links scr_dyn_proto.c.
    ...(aiterHttp ? ["-DSCR_AITER_HTTP"] : []), // scr_dyn_aiter.c: IncomingMessage is iterable
    ...(opts.dynProto ? ["-DSCR_DYN_PROTO"] : []),
    ...(opts.inspColors ? ["-DSCR_INSP_COLORS"] : []),
    ...(opts.symbol ? ["-DSCR_SYMTAB"] : []), // see the library archive's cflags
    ...(opts.event ? ["-DSCR_ABORT_EV"] : []), // see the library archive's cflags
    "-fno-math-errno",
    // The emitted object model is deliberately type-punned C: a hierarchy
    // upcast is a raw pointer cast, so one object's header (rc, vt) and
    // fields are read and written through BOTH the base and derived struct
    // types (sc_retain_Derived vs sc_release_Base on the same object).
    // C's effective-type rule calls that UB, and clang's TBAA at -O2
    // reorders/elides the rc updates once everything inlines — an upcast
    // identity compare frees the object while a global still owns it.
    // The LLVM backend emits no TBAA metadata, so this flag is also what
    // keeps the two backends' memory semantics identical. Mirrored in the
    // cache-miss cflags below and compileLibArchive — the three option
    // sets must stay in lockstep.
    "-fno-strict-aliasing",
    ...gcSectionsCompileArgs(),
    "-Wno-deprecated-declarations", // ucontext fibers (scr_async.c)
    "-I", rtDir,
    // SCR_CORO_LANE is DERIVED FROM THE SOURCE LIST, not from a second read
    // of opts.coro. scr_async.c carries the coro-support block (the ScrPromise
    // window scr_coro.c needs) and that block is always-linked code: ungated,
    // it cost every knob-off binary 400 bytes of .text, which the file-size
    // anchor could not resolve and the new .text anchor caught. The rule it
    // encodes is "defined exactly when scr_coro.c is in this link", and taking
    // it off the list itself means the two cannot disagree even if the gate
    // moves later. Two sources for one fact is what made the four faces.
    ...(coreRuntimeSources(url, coro, dynArr, frozenArr).includes("scr_coro.c") ? ["-DSCR_CORO_LANE"] : []),
    // The dyn String methods that need the regex unit (scr_regex.c's hook) have a caller only in scr_dyn_invoke.c: defined exactly when that unit is in
    // this link, so a regex program with no dynamic method call does not carry the hook's code, the locale-case tables or the normalization data.
    ...(opts.dynInvoke || opts.dynAsync || opts.dc || tpValue || engineAny ? ["-DSCR_DYN_STREXT"] : []),
    ...coreRuntimeSources(url, coro, dynArr, frozenArr).map((f) => rt(join(rtDir, f))),
    // --layout-profile: the profiler unit that owns the coverage callbacks (compiled uninstrumented: its functions carry no_sanitize).
    ...(opts.layoutProfile ? [rt(join(rtDir, "scr_layout_prof.c"))] : []),
    ...(opts.copying ? [rt(join(rtDir, "scr_copying.c"))] : []),
    // win32 targets compile the libc-shim TU (stpcpy, arc4random_buf,
    // gmtime_r, strcasestr — the _WIN32 block in scr_runtime.h declares
    // them) and link advapi32 (the CSPRNG RtlGenRandom/SystemFunction036,
    // GetUserNameA), iphlpapi (GetAdaptersAddresses behind
    // os.networkInterfaces), and ws2_32 (inet_ntop there; the socket
    // units ride the same import). Never present on the default path, so
    // the historical line cannot change.
    ...(targetPlatform(driver) === "win32"
      ? [rt(join(rtDir, "scr_win.c")), "-ladvapi32", "-liphlpapi", "-lws2_32"]
      : []),
    ...(regex
      ? ["-I", vendorEngineDir(), rt(join(rtDir, "scr_regex.c")), ...(opts.collate ? [rt(join(rtDir, "scr_collate.c"))] : []), ...lreObjects]
      : []),
    ...(opts.bigint || sqlite ? [rt(join(rtDir, "scr_bigint.c"))] : []),
    ...(opts.bigint && opts.inspect ? [rt(join(rtDir, "scr_bigint_inspect.c"))] : []),
    // The database engine: the interception unit plus the vendored
    // amalgamation's cached object. Both ride the one gate.
    ...(sqlite || nodeSqlite
      ? [
          "-I", vendorSqliteDir(),
          ...(sqlite ? [rt(join(rtDir, "scr_sqlite.c"))] : []),
          ...(opts.sqliteValue ? [rt(join(rtDir, "scr_sqlite_value.c"))] : []),
          ...(nodeSqlite ? [rt(join(rtDir, "scr_node_sqlite.c"))] : []),
          ...sqliteObjects,
        ]
      : []),
    ...(opts.asym
      ? [
          "-I", vendorMonocypherDir(),
          rt(join(rtDir, "scr_asym.c")),
          rt(join(rtDir, opts.mlkem ? "scr_mlkem.c" : "scr_mlkem_none.c")),
          rt(join(vendorMonocypherDir(), "monocypher.c")),
          rt(join(vendorMonocypherDir(), "monocypher-ed25519.c")),
        ]
      : []),
    ...(opts.cipher
      ? [rt(join(rtDir, "scr_cipher.c")), rt(join(rtDir, "scr_cipher_value.c"))]
      : []),
    // The keyobj ↔ cipher bridge (createCipheriv over a KeyObject): the one
    // TU referencing BOTH optional crypto halves, linked exactly when both
    // are — the scr_inspect_island.c pattern. The emitted call needs a
    // keyobj argument AND produces a cipher value, so it cannot appear
    // under only one gate.
    ...(opts.asym && opts.cipher ? [rt(join(rtDir, "scr_cipher_key.c"))] : []),
    ...(opts.assert || regex || opts.symbol ? [rt(join(rtDir, "scr_assert.c"))] : []),
    // scr_webcrypto.c stamps its CryptoKey with scr_inspect.c's name constant,
    // so a WebCrypto program links the inspect unit too.
    ...(opts.inspect || opts.webCrypto ? [rt(join(rtDir, "scr_inspect.c"))] : []),
    // scr_async_dyn.c calls the dispatch unit (a thenable's then is invoked
    // with this = the thenable: scr_dyn_invoke_key, the proxy and class
    // instance [[Get]]), so every binary that links the async unit links it.
    ...(opts.dynInvoke || opts.dynAsync || opts.dc || tpValue || engineAny || fetchDispatch ? [rt(join(rtDir, "scr_dyn_invoke.c"))] : []),
    ...(opts.dynClass ? [rt(join(rtDir, "scr_dyn_class.c"))] : []),
    ...(opts.dynExt ? [rt(join(rtDir, "scr_dyn_ext.c"))] : []),
    ...(opts.dynOim ? [rt(join(rtDir, "scr_dyn_oim.c"))] : []),
    ...(opts.callReuse ? [rt(join(rtDir, "scr_callreuse.c"))] : []),
    ...(opts.byteCopy ? [rt(join(rtDir, "scr_bytecopy.c"))] : []),
    ...(opts.bufferVal ? [rt(join(rtDir, "scr_buffer_val.c"))] : []),
    ...(opts.bytesOwn ? [rt(join(rtDir, "scr_bytes_own.c"))] : []),
    ...(opts.dc ? [rt(join(rtDir, "scr_dc.c"))] : []),
    ...(opts.dynAsync || opts.dynInvoke || opts.dc || tpValue || engineAny || fetchDispatch ? [rt(join(rtDir, "scr_async_dyn.c"))] : []),
    ...((opts.dynAsync || opts.dynInvoke || opts.dc || tpValue || engineAny) && (opts.promiseStatics ?? false) ? [rt(join(rtDir, "scr_promise_static.c"))] : []),
    ...(opts.webCrypto ? [rt(join(rtDir, "scr_webcrypto.c"))] : []),
    // The zlib UNIT (scr_zlib.c) gates on zlib.* IR use; the LINK (system
    // libz on hosts, the vendored per-target objects on cross builds)
    // also serves the native fetch's gzip decoder — spread exactly once.
    ...(opts.zlib
      ? vendorZlib
        ? ["-I", vendorZlibDir(), rt(join(rtDir, "scr_zlib.c")), ...zlibObjects]
        : [rt(join(rtDir, "scr_zlib.c")), "-lz"]
      : nativeFetch || fetchStatic
        ? vendorZlib
          ? ["-I", vendorZlibDir(), ...zlibObjects]
          : ["-lz"]
        : []),
    // The zlib ↔ stream bridge (createUnzip and friends). The -I/-lz it
    // needs already rode the zlib arm above, which this gate implies.
    ...(opts.zlibStream ? [rt(join(rtDir, "scr_zlib_stream.c"))] : []),
    ...(opts.textMb ? [rt(join(rtDir, "scr_text_mb.c"))] : []),
    ...(opts.streamDyn || opts.httpDyn ? [rt(join(rtDir, "scr_stream_dyn.c"))] : []),
    ...(opts.httpDyn ? [rt(join(rtDir, "scr_http_dyn.c"))] : []),
    // The zlib ↔ island bridge: only when BOTH halves are in the build
    // (the scr_inspect_island.c pattern) — the emitted main calls its
    // installer exactly then.
    ...(opts.zlib && opts.dynamic ? [rt(join(rtDir, "scr_zlib_island.c"))] : []),
    ...(opts.events ? [rt(join(rtDir, "scr_events.c")), rt(join(rtDir, "scr_readline.c"))] : []),
    // scr_stream.c is an EventEmitter subclass in C — it calls
    // scr_emitter_on/emit/release directly — so the stream gate implies
    // this one. ir/nodes.ts already guarantees it (a stream class def
    // drags %EventEmitter in through its base chain, so moduleUsesEmitter
    // answers true whenever moduleUsesStream does) and no binary changes;
    // the implication belongs where the link line is decided too.
    ...(opts.emitter || stream || (opts.agentLike ?? false) ? [rt(join(rtDir, "scr_events_emitter.c"))] : []),
    // The checked-dynamic HANDLE support unit (listener gate + runtime
    // adapter closures): every referencing unit is one of the emitter or
    // net families (http implies net), so handle-free binaries keep
    // their exact size class.
    ...(opts.emitter || stream || net || opts.childStream
      ? [rt(join(rtDir, "scr_dyn_handle.c"))]
      : []),
    ...(opts.symbol ? [rt(join(rtDir, "scr_symbol.c"))] : []),
    ...(opts.fntext ? [rt(join(rtDir, "scr_fntext.c"))] : []),
    ...(opts.weak ? [rt(join(rtDir, "scr_weak.c"))] : []),
    ...(opts.searchParams || opts.urlDyn ? [rt(join(rtDir, "scr_url_params.c"))] : []),
    // node:querystring's own escape/unescape live in scr_qs.c: the unit
    // names NO scr_url_ symbol (measured — the only mentions in it are
    // comments), so qs does not imply the url gate.
    ...(opts.qs ? [rt(join(rtDir, "scr_qs.c"))] : []),
    ...(abortSignal ? [rt(join(rtDir, "scr_abort.c"))] : []),
    ...((opts.event ?? false) ? [rt(join(rtDir, "scr_event.c"))] : []),
    ...(tpValue ? [rt(join(rtDir, "scr_tp_value.c"))] : []),
    ...(tpValue ? [rt(join(rtDir, "scr_tp_interval.c"))] : []),
    ...(abortHttp ? [rt(join(rtDir, "scr_abort_http.c"))] : []),
    ...((opts.agentLike ?? false) ? [rt(join(rtDir, "scr_http_agentlike.c")), rt(join(rtDir, "scr_http_ownreq.c"))] : []),
    // The static fetch and the conjunction seam that gives it `signal`.
    // The seam is the scr_cipher_key.c / scr_abort_http.c shape: it links
    // only when BOTH halves do, and the emitted main calls its installer
    // exactly then.
    ...(fetchStatic ? [rt(join(rtDir, "scr_fetch_static.c"))] : []),
    ...(fetchAbort ? [rt(join(rtDir, "scr_fetch_abort.c"))] : []),
    ...(fetchDispatch ? [rt(join(rtDir, "scr_fetch_dispatch.c"))] : []),
    ...(fetchBody ? [rt(join(rtDir, "scr_fetch_body.c"))] : []),
    ...(stream ? [rt(join(rtDir, "scr_stream.c"))] : []),
    // The Date handle. Ownership pairs only: nothing constructs one, but a
    // program that declares the shape still emits its release calls.
    ...(dateUnit ? [rt(join(rtDir, "scr_date.c"))] : []),
    ...(dateDynUnit ? [rt(join(rtDir, "scr_date_dyn.c"))] : []),
    ...((opts.procDyn ?? false) ? [rt(join(rtDir, "scr_proc_dyn.c"))] : []),
    ...((opts.urlDyn ?? false) ? [rt(join(rtDir, "scr_url_dyn.c"))] : []),
    ...((opts.dynView ?? false) ? [rt(join(rtDir, "scr_dyn_view.c"))] : []),
    ...(dateFmtUnit ? [rt(join(rtDir, "scr_date_fmt.c")), rt(join(rtDir, "scr_date_zones.c"))] : []),
    ...(dateIntlUnit
      ? [
          rt(join(rtDir, "scr_date_intl.c")),
          rt(join(rtDir, "scr_dtf.c")),
          rt(join(rtDir, "scr_dtfmt.c")),
          rt(join(rtDir, "scr_dtpg.c")),
          rt(join(rtDir, "scr_dtloc.c")),
          rt(join(rtDir, "scr_cal.c")),
          rt(join(rtDir, "scr_dtz.c")),
          rt(join(rtDir, "scr_zone.c")),
          rt(join(rtDir, "scr_rbnf.c")),
        ]
      : []),
    ...(icuFile !== undefined
      ? [
          rt(join(rtDir, "scr_ures.c")),
          rt(join(rtDir, "scr_locale.c")),
          ...(opts.icuNf ? [rt(join(rtDir, "scr_nf.c"))] : []),
          pu(icuFile),
        ]
      : []),
    ...(dateUnit
      ? dateTzUnit
        ? [rt(join(rtDir, "scr_date_tz.c")), rt(join(rtDir, "scr_date_tzdb.c"))]
        : [rt(join(rtDir, "scr_date_tz_stub.c"))]
      : []),
    ...(opaqueUnit ? [rt(join(rtDir, "scr_opaque.c"))] : []),
    ...(dynProtoUnit ? [rt(join(rtDir, "scr_dyn_proto.c"))] : []),
    ...((opts.urjReason ?? false) || (engineArchive && (engineOnly || dynamic)) ? [rt(join(rtDir, "scr_urj_reason.c"))] : []),
    ...(dynGopdUnit ? [rt(join(rtDir, "scr_dyn_gopd.c"))] : []),
    ...(dynGopdAnyUnit ? [rt(join(rtDir, "scr_dyn_gopd_any.c"))] : []),
    // The WebRTC data-channel handles. Ownership pairs only for now; the
    // handles are never constructed, but a program that declares the
    // shapes still emits their release calls.
    // The WebRTC data channel, joined: the JS-visible handles
    // (scr_wrtc.c), the transport that backs them (scr_wrtc_conn.c), the
    // DTLS identity and RFC 8122 fingerprint check, and the SCTP wire
    // format plus association. One gate, because they are one feature:
    // a peer connection with no association behind it is the thing this
    // clause set out to stop shipping.
    ...(wrtc
      ? [
          rt(join(rtDir, "scr_wrtc.c")),
          rt(join(rtDir, "scr_wrtc_conn.c")),
          rt(join(rtDir, "scr_wrtc_cert.c")),
          rt(join(rtDir, "scr_wrtc_fp.c")),
          rt(join(rtDir, "scr_sctp.c")),
          rt(join(rtDir, "scr_sctp_assoc.c")),
        ]
      : []),
    // The readiness-poller backends (scr_platform.h): kqueue on macOS/BSD,
    // epoll on Linux, WSAPoll on Windows — each TU is empty off its
    // platform, so all three link whenever a poller-using unit does and
    // the others cost nothing (ws2_32 rides the unconditional win32 libs
    // above).
    ...(net || opts.dgram
      ? [
          rt(join(rtDir, "scr_loop_kqueue.c")),
          rt(join(rtDir, "scr_loop_epoll.c")),
          rt(join(rtDir, "scr_loop_wsapoll.c")),
        ]
      : []),
    ...(net ? [rt(join(rtDir, "scr_net.c"))] : []),
    // A socket where a ReadableStream is expected (net.Socket is a Duplex is a Readable): the view unit names both sides, so it
    // links exactly when the program holds a socket AND a ReadableStream-typed slot (scr_stream_view.c, the scr_cipher_key.c pattern).
    ...(net && (opts.childStream ?? false) ? [rt(join(rtDir, "scr_stream_view.c"))] : []),
    ...(http ? [rt(join(rtDir, "scr_http.c"))] : []),
    ...(http2 ? [rt(join(rtDir, "scr_http2.c"))] : []),
    // The WebSocket client family. Three units, one gate: the codec is
    // transport-free (its own C test proves it), the client bolts it onto
    // scr_net, and the global unit is the only one that knows there is a
    // compiled program on the other side.
    ...(wsGlobal
      ? [
          rt(join(rtDir, "scr_websocket.c")),
          rt(join(rtDir, "scr_ws_client.c")),
          rt(join(rtDir, "scr_ws_global.c")),
        ]
      : []),
    // The DELEGATED transport, on its own gate beside the three above.
    ...(wsDispatch ? [rt(join(rtDir, "scr_ws_dispatch.c"))] : []),
    ...(opts.dgram ? [rt(join(rtDir, "scr_dgram.c"))] : []),
    ...(opts.watch ? [rt(join(rtDir, "scr_watch.c"))] : []),
    ...(opts.fileHandle ? [rt(join(rtDir, "scr_filehandle.c"))] : []),
    ...(opts.httpPipe ? [rt(join(rtDir, "scr_http_pipe.c"))] : []),
    ...(httpBody ? [rt(join(rtDir, "scr_http_body.c"))] : []),
    ...(opts.dynAiter ? [rt(join(rtDir, "scr_dyn_aiter.c"))] : []),
    ...(opts.nodeTest ? [rt(join(rtDir, "scr_test.c"))] : []),
    // The CA-store unit rides its own gate OR the tls one: scr_tls.c
    // references its default-set override unconditionally.
    // crypt32 rides this gate too, not only the tls one: on win32 the
    // OS ROOT store IS the host bundle scr_tls_ca.c reads, so a
    // getCACertificates-only binary needs the import even with no
    // mbedTLS linked. Never present off win32.
    ...(opts.tlsCa || tls
      ? [
          rt(join(rtDir, "scr_tls_ca.c")),
          ...(targetPlatform(driver) === "win32" ? ["-lcrypt32"] : []),
        ]
      : []),
    ...(tlsArchive
      ? [
          ...mbedtlsCompileArgs(),
          ...(tls ? [rt(join(rtDir, "scr_tls.c"))] : []),
          ...(rsaPubEnc ? [rt(join(rtDir, "scr_rsa_pubenc.c"))] : []),
          tlsArchive,
          // mbedTLS's win32 entropy poll is BCryptGenRandom (bcrypt.h) —
          // an import the unconditional win32 libs above don't carry.
          // crypt32 joins it for the OS ROOT store scr_tls_system_ca
          // reads there (CertOpenSystemStoreW/CertEnumCertificatesInStore
          // — the win32 arm of the /etc/ssl bundle probe). Never present
          // on the default path, so the historical TLS link line cannot
          // change.
          ...(targetPlatform(driver) === "win32" ? ["-lbcrypt", "-lcrypt32"] : []),
        ]
      : []),
    ...(engineArchive && engineOnly
      ? [
          "-I", vendorEngineDir(),
          rt(join(rtDir, "scr_island.c")),
          engineArchive,
          ...(driver.linkArgs.includes("-lm") ? [] : ["-lm"]),
          ...gcSectionsLinkArgs(driver),
        ]
      : []),
    ...(engineArchive && dynamic
      ? [
          "-DSCR_DYNAMIC",
          "-I", vendorEngineDir(),
          rt(join(rtDir, "scr_island.c")),
          rt(join(rtDir, "scr_web.c")),
          // The one unit referencing BOTH the island and the inspect
          // engine (insp.jsval): linked exactly when both halves are.
          ...(opts.inspect ? [rt(join(rtDir, "scr_inspect_island.c"))] : []),
          // fetch: the NATIVE bridge by default (its socket/tls/zlib
          // dependencies joined the link above); the curl REFERENCE
          // (SCRIPTC_FETCH_CURL=1) keeps the historical system -lcurl /
          // linux soname-stub arms for one release.
          ...(nativeFetch ? [rt(join(rtDir, "scr_fetch.c"))] : []),
          // The island's node:http/https CLIENT bridge (scr_net_island.c):
          // the one TU referencing both the socket units and the engine —
          // compiled beside the native fetch (scr_fetch_install registers
          // it) and whenever the embedded graph imports node:http/https
          // (the emitted main calls scr_net_island_install exactly then).
          ...(netIsland ? [rt(join(rtDir, "scr_net_island.c"))] : []),
          ...(curlFetch
            ? curlStubDir !== null
              ? ["-I", join(vendorCurlDir(), "include"), rt(join(rtDir, "scr_fetch_curl.c")), `-L${curlStubDir}`, "-lcurl"]
              : [rt(join(rtDir, "scr_fetch_curl.c")), "-lcurl"]
            : []),
          engineArchive,
          // Linux's libm is appended after every input below for GNU ld's
          // left-to-right archive resolution. Other dynamic targets keep
          // the historical engine-adjacent spelling.
          ...(driver.linkArgs.includes("-lm") ? [] : ["-lm"]),
          // ld64 dead-stripping (the engine archive's reason for it) is now
          // part of every link: gcSectionsLinkArgs.
          // The PE stack reserve, pinned to the 8MB POSIX main-stack
          // geometry ISL_MAIN_STACK_BUDGET is sized against (4MB engine
          // budget + 4MB excursion margin) — quickjs-ng's own CMake makes
          // the same 8MB choice on Windows. Not left to the driver:
          // classic mingw ld defaults to 2MB (which the budget would blow
          // straight past); zig's lld happens to default to 16MB today,
          // but that is nobody's contract.
          ...(targetPlatform(driver) === "win32" ? ["-Wl,--stack,8388608"] : []),
        ]
      : []),
    // A .ll program TU (the LLVM backend) deliberately carries no target
    // triple (byte-stable output; clang supplies the host/SCRIPTC_TARGET
    // triple exactly as it does for .c) — silence the -Woverride-module
    // note about that. Never present for .c inputs, so the historical C
    // command line cannot change by a byte.
    ...(opts.cPath.endsWith(".ll") ? ["-Wno-override-module"] : []),
    pu(opts.cPath),
    // The rest of a SPLIT program. Empty for every program under the
    // emitter's threshold, so their command line is unchanged element for
    // element.
    ...(opts.programUnits ?? []).map(pu),
    ...(opts.linkInputs ?? []),
    ...(opts.systemLibraries ?? []).map((name) => `-l${name}`),
    ...gcSectionsLinkArgs(driver),
    ...layoutLink.args,
    // glibc keeps libm separate from libc. This must trail the generated
    // program and every native FFI input because GNU ld resolves archives
    // from left to right.
    ...driver.linkArgs,
    "-o", opts.outPath,
  ];
  const ccName = driver.argv.join(" ");
  /* SCRIPTC_CC_ARGV=<path>: append the EXACT argv of every cc invocation
   * this build makes, with its wall time. A build-time measurement that
   * reads the conditionals above instead of the command line they produce
   * is measuring a second copy of the logic; this is the command line.
   * Unset (the default) costs one env read per build. */
  const argvTrace = process.env["SCRIPTC_CC_ARGV"];
  const runClang = async (args: string[]): Promise<void> => {
    const started = Date.now();
    try {
      await execFileAsync(driver.argv[0] ?? "clang", [...driver.argv.slice(1), ...args]);
      if (argvTrace !== undefined && argvTrace !== "") {
        await appendFile(
          argvTrace,
          `${JSON.stringify({ ms: Date.now() - started, argv: [...driver.argv, ...args] })}\n`,
        ).catch(() => undefined);
      }
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? String(err);
      const guidance =
        (opts.linkInputs?.length ?? 0) > 0 ||
        (opts.systemLibraries?.length ?? 0) > 0
          ? "This build includes native FFI link inputs. Check that every symbol and system library exists, " +
            "that archive/object ordering is correct, and that each input matches the selected target."
          : `This is a scriptc bug (generated C should always compile) unless ` +
            `${ccName} itself is missing/broken.`;
      throw new CcCompileError(
        ccName,
        stderr,
        `${ccName} failed compiling ${opts.cPath}.\n` +
          `${guidance}\n\n${stderr}`,
      );
    }
  };

  // The gates above decide the link set; check it is CLOSED before spending a
  // clang invocation on it. Reading the real command line (rather than a
  // second copy of the conditionals) is what keeps the check from drifting
  // away from the build it is checking.
  assertRuntimeUnitsClosed(buildArgs((p) => p), dynamic, basename(opts.cPath));

  const root = objectCacheRootDir();
  const binRoot = cacheRootDir();
  const rtInputs: string[] = [];
  const cmdLine = buildArgs((p) => {
    rtInputs.push(p);
    return p;
  });
  const includeArgs: string[] = [];
  const seenInclude = new Set<string>();
  for (let i = 0; i < cmdLine.length; i++) {
    if (cmdLine[i] !== "-I") continue;
    const dir = cmdLine[++i];
    if (dir === undefined || seenInclude.has(dir)) continue;
    seenInclude.add(dir);
    includeArgs.push("-I", dir);
  }
  const cflags = [
    "-std=c11",
    ...driver.targetArgs,
    ...optAuditArgs(opts.sanitize ?? false),
    ...(opts.layoutProfile ? ["-DSCR_LAYOUT_PROFILE", ...layoutCovFlags()] : []),
    ...(opts.wrapWatch ? ["-DSCR_WRAP_WATCH"] : []),
    ...(opts.callReuse ? ["-DSCR_CALLREUSE"] : []),
    ...(opts.eeShared ? ["-DSCR_EE_SHARED"] : []),
    // The wrapper-object / prototype-link code of the always-linked dyn core compiles in only for a program that links scr_dyn_proto.c.
    ...(aiterHttp ? ["-DSCR_AITER_HTTP"] : []),
    ...(opts.dynProto ? ["-DSCR_DYN_PROTO"] : []),
    ...(opts.inspColors ? ["-DSCR_INSP_COLORS"] : []),
    ...(opts.symbol ? ["-DSCR_SYMTAB"] : []), // see the library archive's cflags
    ...(opts.event ? ["-DSCR_ABORT_EV"] : []), // see the library archive's cflags
    "-fno-math-errno",
    "-fno-strict-aliasing", // the emitted object model type-puns — see buildArgs
    ...gcSectionsCompileArgs(),
    "-Wno-deprecated-declarations",
    ...includeArgs,
    ...cmdLine.filter((a) => a.startsWith("-DMBEDTLS_") || a.startsWith("-DSCR_MBEDTLS_")), // see mbedtlsCompileArgs
    ...(dynamic ? ["-DSCR_DYNAMIC"] : []),
    ...(engineOnly ? ["-DSCR_ENGINE"] : []),
    ...(engineAny ? ["-DSCR_ISL_INST"] : []),
    // Off the REAL command line, like the -I above and for the same reason the
    // comment there gives: a restated copy drifts invisibly. rtInputs is what
    // buildArgs actually emitted, so if scr_coro.c is in this link the define
    // is in these cflags, and the cached object flavour matches the binary.
    ...(rtInputs.some((f) => basename(f) === "scr_coro.c") ? ["-DSCR_CORO_LANE"] : []),
    ...(rtInputs.some((f) => basename(f) === "scr_dyn_invoke.c") ? ["-DSCR_DYN_STREXT"] : []), // see buildArgs
  ];

  // Compile `sources` as parallel `-c` jobs with the option set every unit sees (cflags), largest first so the pool's wall
  // time is bounded by its biggest unit, into `dir`. A unit that fails throws the build's own compile error. Keys are the
  // source paths as the command line spells them.
  const compileParallel = async (sources: string[], dir: string, jobs: number): Promise<Map<string, string>> => {
    const done = new Map<string, string>();
    const sizes = await Promise.all(sources.map(async (u) => (await stat(u)).size));
    const order = sources.map((_, i) => i).sort((x, y) => sizes[y]! - sizes[x]!);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const k = next++;
        if (k >= order.length) return;
        const i = order[k]!;
        const unit = sources[i]!;
        const out = join(dir, `u${i}-${basename(unit).replace(/\.[^.]+$/, "")}.o`);
        const store = opts.unitStore !== undefined && programUnitSet.has(unit) ? opts.unitStore : null;
        const keep = store === null ? null : join(store.dir, `${await unitKey(unit)}.o`);
        if (keep !== null && (await stat(keep).then(() => true, () => false))) {
          await copyFile(keep, out);
          store!.reused++;
        } else {
          await runClang([...cflags, ...(unit.endsWith(".ll") ? ["-Wno-override-module"] : []), "-c", unit, "-o", out]);
          if (keep !== null) {
            await copyFile(out, keep);
            store!.compiled++;
          }
        }
        if (stripTool !== null) await clearStringMerge(stripTool, out);
        done.set(unit, out);
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, sources.length) }, worker));
    return done;
  };
  const programUnitPaths = [opts.cPath, ...(opts.programUnits ?? []), ...(icuFile !== undefined ? [icuFile] : [])];
  const programUnitSet = new Set(programUnitPaths);
  if (opts.unitStore !== undefined) await mkdir(opts.unitStore.dir, { recursive: true });
  // The unit's object in the store: the flags, the header every unit includes and its own bytes.
  const unitKey = async (unit: string): Promise<string> => {
    const h = createHash("sha256").update(cflags.join("\0"));
    if (opts.programHeader !== undefined) h.update("\0").update(await readFile(opts.programHeader));
    return h.update("\0").update(await readFile(unit)).digest("hex");
  };

  if (root === null) {
    tapPhase("cc.nocache", 0);
    const jobs = ccJobCount();
    const all = [...new Set([...rtInputs, ...programUnitPaths])];
    if ((jobs > 1 && all.length > 1) || opts.layoutProfile || stripTool !== null || opts.unitStore !== undefined) {
      // One clang driver compiles its inputs one after another: the runtime's sources and the program's units are
      // independent translation units, so they build as parallel jobs and the objects link in command-line order.
      const dir = await mkdtemp(join(dirname(opts.outPath), ".scr-cc-"));
      try {
        const objs = await compileParallel(all, dir, jobs);
        await runClang(buildArgs((p) => objs.get(p) ?? p, (p) => objs.get(p) ?? p));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      return;
    }
    // The exact historical command line, byte for byte.
    await runClang(buildArgs((p) => p));
    return;
  }

  const [cv, fingerprint, cBytes, unitBytes, linkBytes] = await Promise.all([
    ccVersionOnce(driver.argv),
    runtimeFingerprint(rtDir),
    readFile(opts.cPath),
    Promise.all(
      [...(opts.programHeader !== undefined ? [opts.programHeader] : []), ...(opts.programUnits ?? []), ...(icuFile !== undefined ? [icuFile] : [])]
        .map((path) => readFile(path)),
    ),
    Promise.all((opts.linkInputs ?? []).map((path) => readFile(path))),
  ]);
  // The key sees the full command line with the two program-specific paths
  // normalized out (their CONTENT is what matters: the C bytes are hashed,
  // the out path is where the result lands). Runtime and vendor paths stay
  // verbatim — their contents are covered by the fingerprint and the pin.
  const unitSet = new Set(opts.programUnits ?? []);
  const identityArgs = buildArgs((p) => p).map((a) =>
    a === opts.cPath ? "<program.c>"
    : a === opts.outPath ? "<out>"
    : unitSet.has(a) ? "<program.part.c>"
    : a === icuFile ? "<icu.c>"
    : layoutLink.file !== null && a.endsWith(layoutLink.file) ? a.slice(0, -layoutLink.file.length) + "<layout>"
    : a,
  );
  const layoutBytes = layoutLink.file === null ? null : await readFile(layoutLink.file);
  const key = createHash("sha256")
    .update("bin-v1\0")
    // The driver spelling joins the version string: `zig cc --version`
    // reports the clang underneath and could otherwise collide with a
    // same-version host clang.
    .update(ccName).update("\0")
    .update(cv).update("\0")
    .update(fingerprint).update("\0")
    .update(identityArgs.join("\x1f")).update("\0")
    .update(cBytes);
  // THE FORCED INCLUDES' CONTENTS, and this cache is where that mattered
  // most. `identityArgs` above carries `-include <path>` — the NAME of an
  // instrument header — while `fingerprint` covers only the runtime src and
  // vendor trees, and an instrument lives in tests/perf/. So editing a
  // census header left every input of this key byte-identical: the build
  // hit, copied the PREVIOUS binary onto outPath, and the run reported the
  // previous instrument's numbers with no diagnostic anywhere. Measured, not
  // supposed: a deliberately broken page census rebuilt to a byte-identical
  // exe (same sha256) and printed its pre-break answer, and the harness test
  // that exists to catch exactly that passed in 1.3 s.
  //
  // profFlavor() already folds those bytes and was already used by the five
  // vendored caches for this same reason; it was simply never wired into the
  // two keyspaces here. It returns "" when SCRIPTC_PROF_CFLAGS is unset, and
  // the guard keeps an ordinary build's key byte-for-byte historical.
  if (profFlavor() !== "") key.update("\0prof\0").update(profFlavor());
  if (stripTool !== null) key.update("\0strmerge\0");
  if (layoutBytes !== null) key.update("\0layout-file\0").update(layoutBytes);
  // The coverage flag is a compile-only flag the command line above does not spell.
  if (opts.layoutProfile) key.update("\0layoutcov\0");
  // The shared header and the other units of a split program. Every byte
  // the compiler will read has to be in the key, or an edit that lands in
  // one part alone is served the previous binary out of the cache.
  for (const bytes of unitBytes) key.update("\0program-unit\0").update(bytes);
  for (const bytes of linkBytes) key.update("\0ffi-link\0").update(bytes);
  const keyHex = key
    .digest("hex");
  const binDir = join(binRoot ?? root, "bin");
  const cachedBin = join(binDir, keyHex);
  if (binRoot !== null && opts.unitStore === undefined) try {
    // NEVER copy over outPath in place: overwriting an already-executed
    // signed binary invalidates the kernel's per-vnode code-signature cache
    // on macOS and the next exec dies with SIGKILL. Copy to a fresh inode
    // and rename it into place instead.
    const tmpOut = `${opts.outPath}.hit-${process.pid}-${Math.random().toString(36).slice(2)}`;
    await copyFile(cachedBin, tmpOut);
    await chmod(tmpOut, 0o755);
    await rename(tmpOut, opts.outPath);
    const now = new Date();
    await utimes(cachedBin, now, now).catch(() => undefined); // LRU bump
    tapPhase("cc.hit", 0);
    return; // hit: clang skipped entirely
  } catch {
    /* miss — build below, then publish */
  }

  tapPhase(binRoot !== null ? "cc.miss" : "cc.objonly", 0);
  // Miss: link the program's own TU against cached per-flavor runtime
  // objects. cflags reproduces exactly the option set every TU sees in the
  // single invocation (the clang driver applies all options to all inputs).
  //
  // The header search path is READ OFF THE REAL COMMAND LINE, not restated
  // here. A restated copy drifts, and the drift is invisible: it was missing
  // the monocypher `-I` that buildArgs spells beside scr_asym.c, so on every
  // asym-using program `zig cc -c scr_asym.c` died with
  // `fatal error: 'monocypher.h' file not found`, ensureRuntimeObjects threw,
  // the catch below turned that into `objects = null`, and the build fell
  // back to compiling ALL ~59 runtime sources from source. Forever, on every
  // build, reported by nothing — the fallback IS the historical command
  // line, so the binary is correct and only the clock is wrong.
  // One pass over the real command line serves both readers: the header
  // search path above and the runtime sources this build actually compiles.

  let objects: Map<string, string> | null = null;
  // profFlavor() for the same reason as the binary key above: `cflags` names
  // a forced include, the fingerprint cannot see it, and a stale runtime
  // object under a live key is the worst failure a cache has. Empty when
  // SCRIPTC_PROF_CFLAGS is unset, so an ordinary build's prefix is unchanged.
  const objKeyPrefix = `obj-v2\0${ccName}\0${cv}\0${fingerprint}\0${profFlavor()}${stripTool !== null ? "\0strmerge-v1" : ""}`;
  const objKeyPrefixPlain = `obj-v2\0${ccName}\0${cv}\0${fingerprint}\0${profFlavor()}`;
  const stripPost = stripTool !== null ? (o: string): Promise<void> => clearStringMerge(stripTool, o) : undefined;
  try {
    objects = await ensureRuntimeObjects(root, driver.argv, cflags, rtInputs, objKeyPrefix, stripPost, stripTool !== null ? objKeyPrefixPlain : undefined);
    // Between the presence check inside ensureRuntimeObjects and the link
    // below there is a window of a few hundred milliseconds. A concurrent
    // sweep in that window used to surface as a screenful of `lld-link:
    // error: could not open '…/scr_number.o'` — no assertion text, no named
    // cause, and indistinguishable from a code regression. Re-check, and
    // give the set exactly one chance to be recompiled.
    if (!(await objectsStillPresent(objects))) {
      objects = await ensureRuntimeObjects(root, driver.argv, cflags, rtInputs, objKeyPrefix, stripPost, stripTool !== null ? objKeyPrefixPlain : undefined);
      // Still gone: something is actively deleting this cache. Drop the
      // substitution entirely and compile the historical way — slower, and
      // right, which is the trade this whole file is about.
      if (!(await objectsStillPresent(objects))) objects = null;
    }
  } catch {
    objects = null; // cache trouble is never a build failure
  }
  // A program of several translation units (a split program, or one carrying the ICU table) compiles them as parallel
  // jobs, one `-c` per unit with the option set every unit sees, and links the objects in the order the single command
  // line gave them. One clang driver compiles its inputs one after another, so the split bought nothing on its own.
  // A single-unit program keeps the historical one-invocation command line.
  const units = programUnitPaths;
  let unitObjects: Map<string, string> | null = null;
  let unitDir: string | null = null;
  const jobs = ccJobCount();
  // A profiled build compiles its units on their own too: only `cflags` carries the coverage flag, so a program compiled inside the
  // link command records none of its functions.
  if (opts.layoutProfile || opts.unitStore !== undefined || (objects !== null && ((units.length > 1 && jobs > 1) || stripTool !== null))) {
    await mkdir(objStagingRoot(root), { recursive: true });
    unitDir = await mkdtemp(join(objStagingRoot(root), "units-"));
    try {
      unitObjects = await compileParallel(units, unitDir, jobs);
    } catch (err) {
      await rm(unitDir, { recursive: true, force: true });
      throw err;
    }
  }
  try {
    await runClang(buildArgs((p) => objects?.get(p) ?? p, (p) => unitObjects?.get(p) ?? p));
  } finally {
    if (unitDir !== null) await rm(unitDir, { recursive: true, force: true });
  }
  if (binRoot === null) return;
  try {
    await mkdir(binDir, { recursive: true });
    const tmp = join(binDir, `.tmp-${keyHex.slice(0, 8)}-${process.pid}-${Math.random().toString(36).slice(2)}`);
    await copyFile(opts.outPath, tmp);
    await chmod(tmp, 0o755);
    await rename(tmp, cachedBin);
    await pruneCache(root);
  } catch {
    /* publishing is best-effort */
  }
}
