/* fetch() for the STATIC lane — no embedded engine anywhere.
 *
 * scr_fetch.c is the same feature for the --dynamic island: its JS half
 * defines globalThis.fetch and its C half drives scr_http's client. This
 * unit is the OTHER delivery end of that same client: the fetch semantics
 * layer, delivering into a static ScrPromise and a static ScrResponse
 * handle rather than into engine values. The two units are independently
 * link-gated (a static binary never links QuickJS; a --dynamic binary
 * never needs this one), and neither names a symbol of the other.
 *
 * Why it is not a refactor of scr_fetch.c into a shared core: that unit's
 * hot path is written against JSValue at every delivery point, and the
 * island lane is the one lane in this repo with no static differential
 * harness. A shared core would have put the working lane at risk to save
 * duplication in a layer that is, in the end, a header table and a
 * redirect rule. The duplication is deliberate; scr_fetch.c's own header
 * carries the matching note, and a change to any semantics rule below
 * belongs in BOTH files.
 *
 * What it inherits, and therefore does not reimplement:
 *   - the HTTP/1.1 client, its parser, chunked/content-length/read-to-EOF
 *     body framing and keep-alive: scr_http.c (scr_http_request_ex).
 *   - TLS with SNI and REAL certificate verification against the URL
 *     hostname: scr_tls.c (scr_tls_fetch_client_ctx/_wrap, the same pair
 *     the WebSocket dial and scr_fetch.c use, reject_unauthorized = true).
 *   - DNS, the family race, and the socket: scr_net.c
 *     (scr_net_connect_host, reached through the http client).
 *   - the event loop and the promise: scr_async.c. This unit registers NO
 *     loop hook: the net unit's poller already sleeps on socket readiness.
 *   - WHATWG URL parsing: scr_url.c.
 *
 * fetch SEMANTICS, matched to Node/undici and measured against Node
 * v25.9.0 (tests/harness/fetch-static.test.ts):
 *   - HTTP errors RESOLVE. Only a network failure rejects, with a
 *     TypeError whose message is exactly "fetch failed". A non-2xx is
 *     NEVER swallowed: it arrives as a resolved Response with .ok false
 *     and .status set.
 *   - redirects are followed here (20 hops, fetch's limit). 303 — and
 *     301/302 for POST — rewrite to GET and drop the body and its
 *     content-* headers. authorization/cookie are stripped on a
 *     cross-origin hop. response.url is the FINAL url without its
 *     fragment and .redirected is set. A redirect hop's own body never
 *     reaches the caller. A 3xx with no Location is a final response
 *     with its own body, which is what Node answers.
 *   - the request head carries undici's default header set in undici's
 *     order: host, connection, the user headers, accept,
 *     accept-language, sec-fetch-mode, user-agent, accept-encoding.
 *   - gzip/x-gzip/deflate response bodies arrive DECOMPRESSED (zlib's
 *     15+32 auto-detect). br and zstd are never offered, so they never
 *     arrive.
 *   - header names are case-INSENSITIVE on read and are stored
 *     lowercased; repeated headers join with ", ", set-cookie included
 *     (Node's own answer — see scr_fetch_headers_get).
 *   - a TLS failure, a refused connection and an unresolvable name all
 *     REJECT. None of them can answer a Response.
 *
 * KNOWN DIVERGENCES, stated rather than hidden:
 *   - Node attaches the underlying network error to the TypeError as
 *     `cause`. ScrError has no cause slot (scr_abort_http.c records the
 *     same omission), so the classified detail rides the error's `code`
 *     instead and `cause` is absent. Loud, not silent: the rejection
 *     still happens, with Node's message.
 *   - Headers.getSetCookie() is absent (the compiler refuses it by
 *     name). get('set-cookie') answers Node's joined value.
 *   - no connection pooling: one dialed connection per hop, which is
 *     scr_http.c's stance for every client in this runtime.
 *   - https-over-CONNECT proxying is out of the slice, as it is for
 *     scr_fetch.c.
 */
#include "scr_runtime.h"
#include "scr_fetch_internal.h"
#include "scr_url_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <zlib.h>

static void fs_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

/* ── small helpers (ScrStr is not NUL-guaranteed: everything is
 * length-aware and ASCII-case-folded) ─────────────────────────────── */

static bool fs_eq_ci(const char *a, size_t alen, const char *b, size_t blen) {
  if (alen != blen) return false;
  for (size_t i = 0; i < alen; i++) {
    char c = a[i], d = b[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    if (d >= 'A' && d <= 'Z') d = (char)(d - 'A' + 'a');
    if (c != d) return false;
  }
  return true;
}

static bool fs_lit_ci(const char *a, size_t alen, const char *lit) {
  return fs_eq_ci(a, alen, lit, strlen(lit));
}

static bool fs_str_is(const ScrStr *s, const char *lit) { return fs_lit_ci(s->data, s->len, lit); }

static ScrStr *fs_lower(const ScrStr *s) {
  char stackbuf[128];
  char *b = s->len <= sizeof stackbuf ? stackbuf : malloc(s->len);
  if (b == NULL) fs_oom();
  for (size_t i = 0; i < s->len; i++) {
    char c = s->data[i];
    b[i] = (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
  }
  ScrStr *out = scr_str_new(b, s->len);
  if (b != stackbuf) free(b);
  return out;
}

static bool fs_pairs_have(ScrArr *pairs, const char *name) {
  size_t n = (size_t)scr_arr_len(pairs);
  bool found = false;
  for (size_t i = 0; i + 1 < n && !found; i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    found = fs_lit_ci(nm->data, nm->len, name);
    scr_str_release(nm);
  }
  return found;
}

static void fs_pairs_push(ScrArr *pairs, const char *name, const char *value, size_t vlen) {
  scr_arr_push_ref(pairs, scr_str_new(name, strlen(name)));
  scr_arr_push_ref(pairs, scr_str_new(value, vlen));
}

/* ── Headers ─────────────────────────────────────────────────────────
 * A flat [name, value, ...] array with LOWERCASED names, in arrival
 * order. No cycle header: every edge is an ScrStr, which cannot reach
 * back. */

struct ScrFetchHeaders {
  size_t rc;
  ScrArr *pairs; /* SCR_ELEM_STR, [lowercased name, value, ...] */
};

static ScrFetchHeaders *fs_headers_new_owned(ScrArr *pairs /*moves*/) {
  ScrFetchHeaders *h = malloc(sizeof *h);
  if (h == NULL) fs_oom();
  h->rc = 1;
  h->pairs = pairs;
  return h;
}

ScrFetchHeaders *scr_fetch_headers_retain(ScrFetchHeaders *h) {
  if (h != NULL && h->rc != SIZE_MAX) h->rc++;
  return h;
}

void scr_fetch_headers_release(ScrFetchHeaders *h) {
  if (h == NULL || h->rc == SIZE_MAX) return;
  if (--h->rc > 0) return;
  scr_arr_release(h->pairs);
  free(h);
}

void *scr_fetch_headers_retain_v(void *p) { return scr_fetch_headers_retain((ScrFetchHeaders *)p); }
void scr_fetch_headers_release_v(void *p) { scr_fetch_headers_release((ScrFetchHeaders *)p); }

/* headers.get(name): the JOINED value of every matching field, ", "
 * separated — the Headers spec's rule, and Node's answer. NULL (the null
 * arm) when the name is absent.
 *
 * set-cookie is NOT excepted here, and that is measured rather than
 * assumed: Node v25.9.0 answers "a=1, b=2" for a `get('set-cookie')`
 * over two appended cookies. The spec's exception is `getSetCookie()`,
 * which answers the UNJOINED list and which this slice does not have —
 * so the missing surface is getSetCookie, not a different join rule, and
 * inventing one here would have made `get` disagree with Node on a
 * header real servers repeat. */
ScrStr *scr_fetch_headers_get(ScrFetchHeaders *h, ScrStr *name /*borrowed*/) {
  size_t n = (size_t)scr_arr_len(h->pairs);
  ScrStr *acc = NULL;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(h->pairs, (double)i);
    bool hit = fs_eq_ci(nm->data, nm->len, name->data, name->len);
    scr_str_release(nm);
    if (!hit) continue;
    ScrStr *v = (ScrStr *)scr_arr_get_ref(h->pairs, (double)(i + 1));
    if (acc == NULL) {
      acc = v;
    } else {
      size_t len = acc->len + 2 + v->len;
      char *b = malloc(len);
      if (b == NULL) fs_oom();
      memcpy(b, acc->data, acc->len);
      b[acc->len] = ',';
      b[acc->len + 1] = ' ';
      memcpy(b + acc->len + 2, v->data, v->len);
      scr_str_release(acc);
      scr_str_release(v);
      acc = scr_str_new(b, len);
      free(b);
    }
  }
  return acc;
}

bool scr_fetch_headers_has(ScrFetchHeaders *h, ScrStr *name /*borrowed*/) {
  size_t n = (size_t)scr_arr_len(h->pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(h->pairs, (double)i);
    bool hit = fs_eq_ci(nm->data, nm->len, name->data, name->len);
    scr_str_release(nm);
    if (hit) return true;
  }
  return false;
}

/* The flat [name, value, ...] snapshot, +1 — the surface Object.fromEntries
 * and the emitted for-of both read. Names are already lowercased. */
ScrArr *scr_fetch_headers_pairs(ScrFetchHeaders *h) { return scr_arr_retain(h->pairs); }

/* ── Response ────────────────────────────────────────────────────────
 * Holds one traced edge — the parked body-consumer promise — so a
 * program that awaits .text() and drops the response mid-flight is still
 * collectable. Every other edge is a string, a byte array or an error,
 * none of which can reach a Response back. */

enum { FS_BODY_TEXT = 0, FS_BODY_JSON = 1, FS_BODY_BUFFER = 2, FS_BODY_BYTES = 3 };

static const FsBodyHooks *fs_body_hooks = NULL;
void scr_fetch_body_hooks(const FsBodyHooks *hooks) { fs_body_hooks = hooks; }

static void fs_response_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrResponse *r = (ScrResponse *)obj;
  if (r->waiter != NULL) visit(r->waiter, ctx);
  if (r->web != NULL) fs_body_hooks->trace(r->web, visit, ctx);
}

/* The collector's teardown: the complement of the trace. The waiter edge
 * was already accounted by markGray, so it is NOT released here; every
 * untraced edge is. */
static void fs_response_gcfree(void *obj) {
  ScrResponse *r = (ScrResponse *)obj;
  if (r->web != NULL) fs_body_hooks->free(r, true);
  scr_str_release(r->status_text);
  scr_str_release(r->url);
  scr_fetch_headers_release(r->headers);
  scr_arr_release(r->chunks);
  if (r->err != NULL) scr_error_release(r->err);
  scr_cyc_free(r);
}

static ScrResponse *fs_response_new(void) {
  ScrResponse *r = SCR_CYC_ALLOC(sizeof *r, &fs_response_trace, &fs_response_gcfree);
  r->rc = 1;
  r->status = 0;
  r->status_text = scr_str_new("", 0);
  r->url = scr_str_new("", 0);
  r->redirected = false;
  r->headers = NULL;
  r->chunks = scr_arr_new_ref(&scr_bytes_retain_v, &scr_bytes_release_v, NULL, 4);
  r->ended = false;
  r->used = false;
  r->err = NULL;
  r->waiter = NULL;
  r->waiter_kind = 0;
  r->null_body = false;
  r->locked = false;
  r->web = NULL;
  r->xfer = NULL;
  return r;
}

ScrResponse *scr_response_retain(ScrResponse *r) {
  if (r != NULL && r->rc != SIZE_MAX) {
    r->rc++;
    scr_cyc_mark_live(r);
  }
  return r;
}

void scr_response_release(ScrResponse *r) {
  if (r == NULL || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) {
    scr_cyc_on_dead(r);
    if (r->web != NULL) fs_body_hooks->free(r, false);
    scr_str_release(r->status_text);
    scr_str_release(r->url);
    scr_fetch_headers_release(r->headers);
    scr_arr_release(r->chunks);
    if (r->err != NULL) scr_error_release(r->err);
    if (r->waiter != NULL) scr_promise_release(r->waiter);
    scr_cyc_free(r);
  } else {
    scr_cyc_on_release(r);
    if (r->rc == 1 && r->web != NULL && r->xfer != NULL) fs_body_hooks->unreferenced(r);
  }
}

void *scr_response_retain_v(void *p) { return scr_response_retain((ScrResponse *)p); }
void scr_response_release_v(void *p) { scr_response_release((ScrResponse *)p); }
void scr_response_trace_v(void *p, ScrTraceVisit visit, void *ctx) { fs_response_trace(p, visit, ctx); }

double scr_response_status(ScrResponse *r) { return (double)r->status; }
/* fetch's `ok`: 200-299 inclusive, and NOTHING else. A 3xx that reached
 * the caller (a redirect with no Location, or a hop limit) is not ok. */
bool scr_response_ok(ScrResponse *r) { return r->status >= 200 && r->status <= 299; }
ScrStr *scr_response_status_text(ScrResponse *r) { return scr_str_retain(r->status_text); }
ScrStr *scr_response_url(ScrResponse *r) { return scr_str_retain(r->url); }
bool scr_response_redirected(ScrResponse *r) { return r->redirected; }
bool scr_response_body_used(ScrResponse *r) { return r->used; }
ScrFetchHeaders *scr_response_headers(ScrResponse *r) { return scr_fetch_headers_retain(r->headers); }

/* ── body consumption ────────────────────────────────────────────── */

static ScrBytes *fs_body_bytes(ScrResponse *r) { return scr_bytes_concat(r->chunks); }

/* Turns the accumulated body into the requested payload and settles `p`.
 * A JSON parse failure rejects with the SyntaxError JSON.parse itself
 * raises — the same channel scr_stream.c's consumers use. */
static void fs_settle_body(ScrPromise *p, ScrResponse *r, int kind) {
  if (r->web != NULL && fs_body_hooks->reject_reason(r, p)) return;
  if (r->err != NULL) {
    /* scr_throw_obj TAKES OWNERSHIP (scr_runtime.h), so the Response's
     * own reference must not be the one thrown — handing it over stole
     * the error out from under a second read. */
    scr_throw_obj(scr_error_retain(r->err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return;
  }
  ScrBytes *all = fs_body_bytes(r);
  if (kind == FS_BODY_BUFFER || kind == FS_BODY_BYTES) {
    /* fulfill_ref MOVES the +1 in (scr_async.c: it releases the value
     * itself on an already-settled promise), so `all` is not released
     * here. Releasing it too was a double free. */
    scr_promise_fulfill_ref(p, all, &scr_bytes_retain_v, &scr_bytes_release_v, NULL);
    return;
  }
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrStr *text = scr_bytes_to_str(all, enc);
  scr_str_release(enc);
  scr_bytes_release(all);
  if (kind == FS_BODY_TEXT) {
    scr_promise_fulfill_str(p, text); /* moves */
    return;
  }
  ScrDyn *doc = scr_json_parse(text);
  scr_str_release(text);
  if (doc == NULL) {
    scr_promise_reject_pending(p);
    return;
  }
  scr_promise_fulfill_ref(p, doc, &scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
}

/* The body-ended (or body-failed) edge: settle whatever is parked. */
static void fs_wake_waiter(ScrResponse *r) {
  if (r->waiter == NULL) return;
  ScrPromise *p = r->waiter;
  int kind = r->waiter_kind;
  r->waiter = NULL;
  fs_settle_body(p, r, kind);
  scr_promise_release(p);
}

void scr_fetch_wake_waiter(ScrResponse *r) { fs_wake_waiter(r); }

/* The shared entry behind text()/json()/arrayBuffer()/bytes().
 *
 * Node's rule, and ours: a SECOND read of a body, or a read while a reader
 * holds it, REJECTS with a TypeError "Body is unusable: Body has already
 * been read". A null body (HEAD, 204, 304 ...) is never used up: every
 * read answers the empty payload. */
static ScrPromise *fs_consume(ScrResponse *r, int kind) {
  ScrPromise *p = scr_promise_new();
  if (r->null_body) {
    if (r->ended || r->err != NULL) {
      fs_settle_body(p, r, kind);
      return p;
    }
  } else if (r->used || r->locked) {
    scr_throw_error_msg(SCR_ERR_TYPE, "Body is unusable: Body has already been read", 44);
    scr_promise_reject_pending(p);
    return p;
  } else {
    r->used = true;
    r->locked = true;
    if (r->web != NULL) fs_body_hooks->consume(r);
    if (r->ended || r->err != NULL) {
      fs_settle_body(p, r, kind);
      return p;
    }
  }
  /* a null body still arriving: one consumer parks, a second one before the
   * (empty) end takes over and the first is answered now */
  if (r->waiter != NULL) {
    fs_settle_body(p, r, kind);
    return p;
  }
  r->waiter = scr_promise_retain(p);
  r->waiter_kind = kind;
  return p;
}

ScrPromise *scr_response_text(ScrResponse *r) { return fs_consume(r, FS_BODY_TEXT); }
ScrPromise *scr_response_json(ScrResponse *r) { return fs_consume(r, FS_BODY_JSON); }
ScrPromise *scr_response_array_buffer(ScrResponse *r) { return fs_consume(r, FS_BODY_BUFFER); }
ScrPromise *scr_response_bytes(ScrResponse *r) { return fs_consume(r, FS_BODY_BYTES); }

/* ── transfers ───────────────────────────────────────────────────────
 * One per fetch() call, living across every redirect hop. The live
 * registry holds +1 and every minted listener closure's box holds one,
 * exactly scr_fetch.c's ownership. */

/* init.redirect. */
enum { FS_REDIRECT_FOLLOW = 0, FS_REDIRECT_MANUAL = 1, FS_REDIRECT_ERROR = 2, FS_REDIRECT_BOGUS = -1 };

typedef struct FsTransfer {
  size_t rc;
  ScrPromise *promise; /* owned until the head settles it, then NULL */
  ScrResponse *resp;   /* owned once the head arrived, else NULL */
  ScrStr *method;      /* owned */
  ScrArr *headers;     /* owned, flat [name, value, ...] user pairs */
  ScrBytes *body;      /* owned, or NULL */
  /* The body was written as a STRING. fetch derives `content-type:
   * text/plain;charset=UTF-8` from a string BodyInit and derives NOTHING
   * from a BufferSource, so the distinction has to survive the encoding
   * to bytes. */
  bool body_text;
  ScrUrl *url;         /* owned — the CURRENT hop */
  int hops;
  bool redirected;
  ScrHttpClientReq *client; /* +1, NULL between hops and after settle */
  void *signal;             /* an ScrAbortSignal, +1, or NULL — see the seam below */
  bool responded;
  bool done;
  bool inflating;
  /* The hop is DELEGATED: nothing was dialled and no client exists, so
   * every byte and every failure arrives through the handler this transfer
   * handed the program (scr_fetch_dispatch.c). */
  bool delegated;
  /* The dispatcher unit's own per-hop state, OPAQUE and refcounted by that
   * unit. It exists here for exactly one thing: an abort has to reach the
   * `abort` the dispatcher handed us through onConnect, and the signal
   * listener has only the transfer. */
  void *disp_hop;
  void (*disp_hop_release)(void *);
  ScrClosure *dispatch; /* owned, or NULL — undici's `dispatcher.dispatch` */
  ScrDyn *dyn_dispatch; /* owned, or NULL — the dispatcher VALUE, its `dispatch` called dynamically */
  int call_kind;
  int ret_kind;
  int redirect; /* init.redirect, FS_REDIRECT_* */
  ScrNetSocket *sock; /* +1, the body's connection; only with the stream unit */
  z_stream zs;
  struct FsTransfer *next;
} FsTransfer;

/* ── the dispatcher SEAM ─────────────────────────────────────────────
 * scr_fetch_dispatch.c builds undici's request-options record and its
 * ten-member handler as checked-dynamic values and calls the program's
 * `dispatch`. It is gated separately (cc.ts's `fetchDispatch`) for exactly
 * the reason scr_ws_dispatch.c is: the delegation drags the whole
 * checked-dynamic object surface, and a fetch program with no dispatcher
 * must not pay for it. Unset, no program can reach it — the compiler emits
 * scr_fetch_init_set_dispatch only when the gate is on. */
static void (*fs_disp_hop)(FsTransfer *t, ScrStr *origin, ScrStr *path, ScrStr *method,
                           ScrArr *header_pairs, ScrClosure *dispatch, int call_kind,
                           int ret_kind, ScrDyn *dyn) = NULL;

/* The other direction: telling the DISPATCHER to stop. undici hands fetch
 * an `abort` through `handler.onConnect(abort)` and calls it when the
 * signal fires; this forwards that. NULL until the dispatcher unit links,
 * and a hop that never saw onConnect has nothing to call either way. */
static void (*fs_disp_abort)(void *hop) = NULL;

void scr_fetch_dispatch_seam(void (*hop)(FsTransfer *, ScrStr *, ScrStr *, ScrStr *, ScrArr *,
                                         ScrClosure *, int, int, ScrDyn *)) {
  fs_disp_hop = hop;
}

static FsTransfer *fs_live = NULL;
static size_t fs_nlive = 0;

/* ── the abort SEAM ──────────────────────────────────────────────────
 * scr_abort.c and this unit are independently link-gated (a program can
 * fetch without an AbortSignal and hold a signal without fetching), so
 * neither may name the other's symbols. scr_fetch_abort.c is gated on
 * the conjunction and fills these in at startup — the scr_abort_http.c
 * pattern, one level up. Unset, a `signal` never reaches the wire and
 * the compiler refuses the option rather than dropping it. */
static void *(*fs_signal_retain)(void *) = NULL;
static void (*fs_signal_release)(void *) = NULL;
static void (*fs_signal_attach)(void *sig, ScrHttpClientReq *c) = NULL;
static bool (*fs_signal_aborted)(void *sig) = NULL;
static ScrError *(*fs_signal_error)(void *sig) = NULL;
/* The NATIVE listener pair, for a hop with no client to tear down. The
 * dialled path never needs it — scr_http_client_signal owns the whole
 * teardown — but a DELEGATED hop has no socket and no client, so without
 * a listener an aborted fetch would simply hang where Node rejects. That
 * is a divergence a poll cannot close: nothing polls while the dispatcher
 * is thinking. */
static void (*fs_signal_on)(void *sig, void (*fn)(void *), void *ctx) = NULL;
static void (*fs_signal_off)(void *sig, void (*fn)(void *), void *ctx) = NULL;
static ScrDyn *(*fs_signal_reason)(void *sig) = NULL;

void scr_fetch_abort_reason_seam(ScrDyn *(*reason)(void *)) { fs_signal_reason = reason; }

void *scr_fetch_signal_listen(void *signal, void (*fn)(void *), void *ctx) {
  if (signal == NULL || fs_signal_on == NULL || fs_signal_retain == NULL) return NULL;
  void *held = fs_signal_retain(signal);
  fs_signal_on(held, fn, ctx);
  return held;
}

void scr_fetch_signal_unlisten(void *signal, void (*fn)(void *), void *ctx) {
  if (signal == NULL) return;
  fs_signal_off(signal, fn, ctx);
  fs_signal_release(signal);
}

ScrDyn *scr_fetch_signal_reason(void *signal) {
  return fs_signal_reason != NULL ? fs_signal_reason(signal) : NULL;
}

ScrError *scr_fetch_signal_failure(void *signal) { return fs_signal_error(signal); }

void scr_fetch_abort_seam(void *(*retain)(void *), void (*release)(void *),
                          void (*attach)(void *, ScrHttpClientReq *),
                          bool (*aborted)(void *), ScrError *(*error)(void *),
                          void (*on)(void *, void (*)(void *), void *),
                          void (*off)(void *, void (*)(void *), void *)) {
  fs_signal_retain = retain;
  fs_signal_release = release;
  fs_signal_attach = attach;
  fs_signal_aborted = aborted;
  fs_signal_error = error;
  fs_signal_on = on;
  fs_signal_off = off;
}

/* ── RequestInit, held as a VALUE ────────────────────────────────────
 * `const init: RequestInit = { … }` and `fetch(url, init)` with the init
 * in a variable rather than written at the call.
 *
 * It carries EXACTLY scr_fetch_start's argument list and nothing else.
 * That is the whole design constraint: a RequestInit able to hold a key
 * this transfer does not act on would be an option silently dropped, and
 * the compiler refuses every such key at the literal instead (see
 * lower-fetch.ts's FETCH_INIT_DOCUMENTED_OPTIONS). What is stored is the
 * FOLDED form — header names already lowercased and flattened into the
 * wire list, a string body already utf8-encoded with its provenance in
 * `body_text` — which is why the compiler answers no member READ off one
 * of these: the value here is not what the program wrote.
 *
 * Cycle-headered, one traced edge: the signal. An AbortSignal owns a
 * listener vector, a listener closure can capture the init that holds the
 * signal, and that closes the loop — the same reasoning that puts a trace
 * on the abort pair itself. Everything else it owns (a string, a string
 * array, a byte array) cannot reach back. */

struct ScrFetchInit {
  size_t rc;
  ScrStr *method;  /* owned, never NULL */
  ScrArr *headers; /* owned, SCR_ELEM_STR, flat [name, value, ...] */
  ScrBytes *body;  /* owned, or NULL — an omitted body is not an empty one */
  bool body_text;
  void *signal; /* owned through the seam, or NULL */
  /* undici's `dispatcher`, OWNED, or NULL for the direct dial. It is the
   * program's own `dispatch` closure rather than the dispatcher record:
   * the compiler reads the member and proves the C signature
   * (fetchDispatcherPlan), because a closure called through the wrong
   * signature is undefined behaviour rather than a diagnosable failure. */
  ScrClosure *dispatch;
  int call_kind;
  int ret_kind;
  int redirect; /* FS_REDIRECT_*; FS_REDIRECT_BOGUS rejects the call */
  ScrStr *bogus; /* owned: the refused spelling, or NULL */
  /* A dispatcher whose shape the compiler could not prove (`unknown`, a union, a class instance): the VALUE, or NULL.
   * NOT traced, like an AbortSignal's reason; released by both teardowns. */
  ScrDyn *dyn_dispatch;
};

/* The traced edges. The SIGNAL was always one; the DISPATCH closure is the
 * second and it is not optional: a dispatcher is a program object that
 * outlives the call, its closure can capture the record that holds this
 * init, and an untraced edge into a node trial deletion is walking leaves
 * an un-decremented reference and an uncollectable ring. Measured on this
 * repo once already, at 1,015 live objects. */
static void fs_init_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrFetchInit *i = (ScrFetchInit *)obj;
  if (i->signal != NULL) visit(i->signal, ctx);
  if (i->dispatch != NULL) visit(i->dispatch, ctx);
}

/* The collector's teardown: the complement of the trace. The signal edge
 * was already accounted by markGray, so it is NOT released here; every
 * untraced edge is. fs_response_gcfree's contract, one object over. */
static void fs_init_gcfree(void *obj) {
  ScrFetchInit *i = (ScrFetchInit *)obj;
  scr_str_release(i->method);
  scr_arr_release(i->headers);
  if (i->body != NULL) scr_bytes_release(i->body);
  if (i->bogus != NULL) scr_str_release(i->bogus);
  scr_dyn_release(i->dyn_dispatch);
  /* NOT the signal and NOT the dispatch closure: both are traced, so
   * markGray already accounted for them. */
  scr_cyc_free(i);
}

ScrFetchInit *scr_fetch_init_new(ScrStr *method /*borrowed, nullable*/,
                                 ScrArr *header_pairs /*borrowed, nullable*/,
                                 ScrBytes *body /*borrowed, nullable*/, bool body_text,
                                 void *signal /*borrowed, nullable*/) {
  ScrFetchInit *i = SCR_CYC_ALLOC(sizeof *i, &fs_init_trace, &fs_init_gcfree);
  i->rc = 1;
  i->method = method != NULL && method->len > 0 ? scr_str_retain(method) : scr_str_new("GET", 3);
  i->headers = header_pairs != NULL ? scr_arr_retain(header_pairs) : scr_arr_new(SCR_ELEM_STR, 0);
  i->body = body != NULL ? scr_bytes_retain(body) : NULL;
  i->body_text = body_text;
  i->signal = signal != NULL && fs_signal_retain != NULL ? fs_signal_retain(signal) : NULL;
  i->dispatch = NULL;
  i->call_kind = 0;
  i->ret_kind = 0;
  i->redirect = FS_REDIRECT_FOLLOW;
  i->bogus = NULL;
  i->dyn_dispatch = NULL;
  return i;
}

/* `init.dispatcher = d` — the one member of a RequestInit that is written
 * rather than read, and the only one a program can set after the literal
 * was walked. A NULL closure CLEARS it, which is the `undefined` arm of a
 * `Dispatcher | undefined` slot: that arm is an ABSENT dispatcher and Node
 * agrees (measured — `fetch(url, { dispatcher: undefined })` dials
 * direct). It is never a truthiness test: every other falsy dispatcher is
 * an error in Node, and the compiler refuses those arms by tag rather than
 * dialling direct on them. */
void scr_fetch_init_set_dispatch(ScrFetchInit *i, ScrClosure *dispatch /*borrowed, nullable*/,
                                 int call_kind, int ret_kind) {
  if (i == NULL) return;
  ScrClosure *old = i->dispatch;
  i->dispatch = dispatch != NULL ? scr_closure_retain(dispatch) : NULL;
  i->call_kind = call_kind;
  i->ret_kind = ret_kind;
  if (old != NULL) scr_closure_release(old);
  scr_dyn_release(i->dyn_dispatch);
  i->dyn_dispatch = NULL;
  if (i->dispatch != NULL) scr_cyc_mark_live(i);
}

/* The lowering's one WRITE, answering the init so the same row serves both
 * spellings: `const i: RequestInit = { ..., dispatcher: d }` chains it onto
 * the value it just built, and `(i as { dispatcher?: unknown }).dispatcher
 * = d` discards the answer. Borrowed in, +1 out. */
ScrFetchInit *scr_fetch_init_with_dispatch(ScrFetchInit *i /*borrowed*/,
                                           ScrClosure *dispatch /*borrowed, nullable*/,
                                           int call_kind, int ret_kind) {
  scr_fetch_init_set_dispatch(i, dispatch, call_kind, ret_kind);
  return scr_fetch_init_retain(i);
}

/* `init.dispatcher = d` for a `d` only known at run time. `undefined` is Node's absent dispatcher; every other value is kept
 * and decides at fetch() as undici does -- it never falls through to a direct dial. +1 out, the same handle. */
ScrFetchInit *scr_fetch_init_with_dyn_dispatch(ScrFetchInit *i /*borrowed*/, ScrDyn *dispatcher /*borrowed*/) {
  scr_fetch_init_set_dispatch(i, NULL, 0, 0);
  if (dispatcher != NULL && dispatcher->kind != SCR_DYN_UNDEF) i->dyn_dispatch = scr_dyn_retain(dispatcher);
  return scr_fetch_init_retain(i);
}

/* `init.redirect`, written onto the value. A string outside the three is kept and rejects the fetch() that uses the init,
 * with Node's message. +1 out, the same handle. */
ScrFetchInit *scr_fetch_init_with_redirect(ScrFetchInit *i /*borrowed*/, ScrStr *mode /*borrowed*/) {
  if (fs_str_is(mode, "follow")) i->redirect = FS_REDIRECT_FOLLOW;
  else if (fs_str_is(mode, "manual")) i->redirect = FS_REDIRECT_MANUAL;
  else if (fs_str_is(mode, "error")) i->redirect = FS_REDIRECT_ERROR;
  else {
    i->redirect = FS_REDIRECT_BOGUS;
    if (i->bogus != NULL) scr_str_release(i->bogus);
    i->bogus = scr_str_retain(mode);
  }
  return scr_fetch_init_retain(i);
}

ScrFetchInit *scr_fetch_init_retain(ScrFetchInit *i) {
  if (i != NULL && i->rc != SIZE_MAX) {
    i->rc++;
    scr_cyc_mark_live(i);
  }
  return i;
}

void scr_fetch_init_release(ScrFetchInit *i) {
  if (i == NULL || i->rc == SIZE_MAX) return;
  if (--i->rc == 0) {
    scr_cyc_on_dead(i);
    scr_str_release(i->method);
    scr_arr_release(i->headers);
    if (i->body != NULL) scr_bytes_release(i->body);
    if (i->signal != NULL && fs_signal_release != NULL) fs_signal_release(i->signal);
    if (i->dispatch != NULL) scr_closure_release(i->dispatch);
    if (i->bogus != NULL) scr_str_release(i->bogus);
    scr_dyn_release(i->dyn_dispatch);
    scr_cyc_free(i);
  } else {
    scr_cyc_on_release(i);
  }
}

void *scr_fetch_init_retain_v(void *p) { return scr_fetch_init_retain((ScrFetchInit *)p); }
void scr_fetch_init_release_v(void *p) { scr_fetch_init_release((ScrFetchInit *)p); }
void scr_fetch_init_trace_v(void *p, ScrTraceVisit visit, void *ctx) { fs_init_trace(p, visit, ctx); }

/* ── Request ─────────────────────────────────────────────────────────
 * A TYPE with no values. `Request` is an arm of the ambient fetch
 * signature's input union, and mapping it is what lets a record carrying
 * `typeof fetch` compile; NOTHING constructs one — `new Request(...)` is
 * a compile refusal and no entry point here answers a ScrRequest *. These
 * two functions exist so the ownership machinery (union arms, capture
 * boxes, array elements) stays uniform for the kind, and they are dead
 * code in every program that links this file. Deliberately NOT a
 * cycle-headered allocation: there is nothing to allocate. */

struct ScrRequest {
  size_t rc;
};

ScrRequest *scr_request_retain(ScrRequest *r) {
  if (r != NULL && r->rc != SIZE_MAX) r->rc++;
  return r;
}

void scr_request_release(ScrRequest *r) {
  if (r == NULL || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) free(r);
}

void *scr_request_retain_v(void *p) { return scr_request_retain((ScrRequest *)p); }
void scr_request_release_v(void *p) { scr_request_release((ScrRequest *)p); }

static FsTransfer *fs_retain(FsTransfer *t) {
  t->rc++;
  return t;
}

static void fs_release(FsTransfer *t) {
  if (--t->rc > 0) return;
  scr_str_release(t->method);
  scr_arr_release(t->headers);
  if (t->body != NULL) scr_bytes_release(t->body);
  if (t->url != NULL) scr_url_release(t->url);
  if (t->client != NULL) scr_http_client_release(t->client);
  if (t->promise != NULL) scr_promise_release(t->promise);
  if (t->resp != NULL) scr_response_release(t->resp);
  if (t->signal != NULL && fs_signal_release != NULL) fs_signal_release(t->signal);
  if (t->dispatch != NULL) scr_closure_release(t->dispatch);
  scr_dyn_release(t->dyn_dispatch);
  if (t->disp_hop != NULL && t->disp_hop_release != NULL) t->disp_hop_release(t->disp_hop);
  if (t->inflating) inflateEnd(&t->zs);
  if (t->sock != NULL) scr_net_sock_release(t->sock);
  free(t);
}

static void *fs_retain_v(void *p) { return fs_retain((FsTransfer *)p); }
static void fs_release_v(void *p) { fs_release((FsTransfer *)p); }

/* The transfer is over. Idempotent; leaves the registry, which drops the
 * registry's +1 and with it (usually) the last reference. */
static void fs_disp_abort_cb(void *p);

static void fs_settle(FsTransfer *t) {
  if (t->done) return;
  t->done = true;
  if (t->resp != NULL) t->resp->xfer = NULL;
  if (t->delegated && t->signal != NULL && fs_signal_off != NULL) {
    fs_signal_off(t->signal, &fs_disp_abort_cb, t);
  }
  if (t->disp_hop != NULL) {
    void *hop = t->disp_hop;
    void (*rel)(void *) = t->disp_hop_release;
    t->disp_hop = NULL;
    t->disp_hop_release = NULL;
    if (rel != NULL) rel(hop);
  }
  if (t->client != NULL) {
    scr_http_client_release(t->client);
    t->client = NULL;
  }
  for (FsTransfer **link = &fs_live; *link != NULL; link = &(*link)->next) {
    if (*link == t) {
      *link = t->next;
      fs_nlive--;
      fs_release(t);
      return;
    }
  }
}

static ScrClosure *fs_closure(FsTransfer *t, void *fn) {
  ScrClosure *cb = scr_closure_new(fn, 1);
  ScrBox *box = scr_box_new_obj(&fs_retain_v, &fs_release_v, NULL);
  scr_box_set_ref(box, fs_retain(t));
  cb->caps[0] = box;
  return cb;
}

static FsTransfer *fs_from(ScrClosure *cb) { return (FsTransfer *)scr_box_get_ref(cb->caps[0]); }

/* Node's network-failure shape: a TypeError whose message is exactly
 * "fetch failed". The classified detail rides `code` (Node puts it on
 * `cause`, which no ScrError slot can hold — the documented divergence at
 * the head of this file). */
static ScrError *fs_failure_with_cause(ScrError *cause /*borrowed, nullable*/);
static ScrError *fs_failure(const char *code) {
  ScrStr *m = scr_str_new("fetch failed", 12);
  ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
  scr_str_release(m);
  if (code != NULL) {
    if (e->code != NULL) scr_str_release(e->code);
    e->code = scr_str_new(code, strlen(code));
  }
  return e;
}

/* Node's network-failure shape: TypeError "fetch failed" whose own non-enumerable `cause` is the underlying error (connect ECONNREFUSED,
 * getaddrinfo ENOTFOUND, ERR_TLS_CERT_ALTNAME_INVALID, undici's SocketError). The TypeError carries NO code of its own. */
static ScrError *fs_failure_with_cause(ScrError *cause) {
  ScrError *e = fs_failure(NULL);
  ScrDyn *cd = scr_dyn_from_error(cause);
  scr_error_set_cause(e, cd);
  scr_dyn_release(cd);
  return e;
}

/* A failure BEFORE the head: the fetch() promise rejects and no Response
 * is ever minted. A failure AFTER it: the body errors, and the rejection
 * lands on whatever consumer is parked (or on the next one to ask). */
static void fs_error_c(FsTransfer *t, const char *code, ScrError *cause /*borrowed, nullable*/);
static void fs_error(FsTransfer *t, const char *code) { fs_error_c(t, code, NULL); }
static void fs_error_c(FsTransfer *t, const char *code, ScrError *cause) {
  if (t->done) return;
  /* An abort is not a network failure. Node rejects an aborted fetch with
   * the AbortError, never with "fetch failed", and the two are told apart
   * by asking the signal — the http client's teardown looks identical on
   * the wire either way. */
  bool aborted = t->signal != NULL && fs_signal_aborted != NULL && fs_signal_aborted(t->signal);
  if (!t->responded) {
    ScrPromise *p = t->promise;
    t->promise = NULL;
    if (p != NULL) {
      /* +1 in, and scr_throw_obj keeps it: no release here. */
      ScrError *e = aborted ? fs_signal_error(t->signal) : (cause != NULL ? fs_failure_with_cause(cause) : fs_failure(code));
      scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
      scr_promise_reject_pending(p);
      scr_promise_release(p);
    }
  } else if (t->resp != NULL && t->resp->err == NULL && !t->resp->ended) {
    /* mid-body death: undici's shape is a TypeError "terminated"; an
     * abort mid-body carries the AbortError, as it does at the head. */
    if (aborted) {
      t->resp->err = fs_signal_error(t->signal);
    } else {
      ScrStr *m = scr_str_new("terminated", 10);
      t->resp->err = scr_error_new(SCR_ERR_TYPE, m);
      scr_str_release(m);
      /* undici's cause for a connection lost inside the body */
      ScrStr *cm = scr_str_new("other side closed", 17);
      ScrError *sock = scr_error_new(SCR_ERR_ERROR, cm);
      scr_str_release(cm);
      scr_str_release(sock->name);
      sock->name = scr_str_new("SocketError", 11);
      scr_error_set_code(sock, "UND_ERR_SOCKET");
      ScrDyn *cd = scr_dyn_from_error(sock);
      scr_error_set_cause(t->resp->err, cd);
      scr_dyn_release(cd);
      scr_error_release(sock);
    }
    if (t->resp->web != NULL) fs_body_hooks->error(t->resp);
    fs_wake_waiter(t->resp);
  }
  fs_settle(t);
}

void scr_fetch_xfer_flow(ScrResponse *r, bool on) {
  FsTransfer *t = r->xfer;
  if (t == NULL || t->sock == NULL) return;
  /* A connection nobody reads must not hold the loop: Node exits with an
   * unread body still on the wire. */
  if (on) {
    scr_net_sock_release(scr_net_sock_ref(t->sock));
    scr_net_sock_release(scr_net_sock_resume(t->sock));
  } else {
    scr_net_sock_release(scr_net_sock_pause(t->sock));
    scr_net_sock_release(scr_net_sock_unref(t->sock));
  }
}

void scr_fetch_xfer_stop(ScrResponse *r) {
  FsTransfer *t = r->xfer;
  if (t == NULL) return;
  fs_retain(t);
  if (t->delegated && t->disp_hop != NULL && fs_disp_abort != NULL) fs_disp_abort(t->disp_hop);
  if (t->sock != NULL) scr_net_sock_release(scr_net_sock_ref(t->sock));
  if (t->client != NULL) scr_http_client_destroy(t->client);
  fs_settle(t);
  fs_release(t);
}

/* ── URL helpers (the same rules as scr_fetch.c) ────────────────────── */

static ScrStr *fs_url_serialize(const ScrUrl *u) {
  size_t cap = u->scheme->len + u->userinfo->len + u->host->len + u->port->len +
               u->path->len + u->query->len + 8;
  char *b = malloc(cap);
  if (b == NULL) fs_oom();
  size_t n = 0;
  memcpy(b + n, u->scheme->data, u->scheme->len);
  n += u->scheme->len;
  b[n++] = ':';
  if (u->has_authority) {
    b[n++] = '/';
    b[n++] = '/';
    if (u->userinfo->len > 0) {
      memcpy(b + n, u->userinfo->data, u->userinfo->len);
      n += u->userinfo->len;
      b[n++] = '@';
    }
    memcpy(b + n, u->host->data, u->host->len);
    n += u->host->len;
    if (u->port->len > 0) {
      b[n++] = ':';
      memcpy(b + n, u->port->data, u->port->len);
      n += u->port->len;
    }
  }
  memcpy(b + n, u->path->data, u->path->len);
  n += u->path->len;
  memcpy(b + n, u->query->data, u->query->len);
  n += u->query->len;
  ScrStr *out = scr_str_new(b, n);
  free(b);
  return out;
}

/* Parses without throwing: NULL when the input is not a URL. */
static ScrUrl *fs_url_parse(ScrStr *s) {
  ScrUrl *u = scr_url_new(s);
  if (u == NULL) scr_exc_clear();
  return u;
}

/* Resolve a Location against the current hop. The absolute form parses
 * directly; the relative shapes real servers send (//authority, /rooted,
 * ?query, plain relative) are assembled and REPARSED through the WHATWG
 * parser so dot segments and encoding normalize the same way in both
 * arms. scr_url_new_rel is not used: it takes an ScrUrl base and would
 * re-serialize the same string this already holds. */
static ScrUrl *fs_resolve(const ScrUrl *base, const ScrStr *loc) {
  ScrStr *abs_try = scr_str_new(loc->data, loc->len);
  ScrUrl *u = fs_url_parse(abs_try);
  scr_str_release(abs_try);
  if (u != NULL) return u;
  size_t cap = base->scheme->len + base->userinfo->len + base->host->len + base->port->len +
               base->path->len + base->query->len + loc->len + 16;
  char *buf = malloc(cap);
  if (buf == NULL) fs_oom();
  size_t n = 0;
  memcpy(buf + n, base->scheme->data, base->scheme->len);
  n += base->scheme->len;
  buf[n++] = ':';
  if (loc->len >= 2 && loc->data[0] == '/' && loc->data[1] == '/') {
    memcpy(buf + n, loc->data, loc->len);
    n += loc->len;
  } else {
    buf[n++] = '/';
    buf[n++] = '/';
    if (base->userinfo->len > 0) {
      memcpy(buf + n, base->userinfo->data, base->userinfo->len);
      n += base->userinfo->len;
      buf[n++] = '@';
    }
    memcpy(buf + n, base->host->data, base->host->len);
    n += base->host->len;
    if (base->port->len > 0) {
      buf[n++] = ':';
      memcpy(buf + n, base->port->data, base->port->len);
      n += base->port->len;
    }
    if (loc->len > 0 && loc->data[0] == '/') {
      memcpy(buf + n, loc->data, loc->len);
      n += loc->len;
    } else if (loc->len > 0 && loc->data[0] == '?') {
      memcpy(buf + n, base->path->data, base->path->len);
      n += base->path->len;
      memcpy(buf + n, loc->data, loc->len);
      n += loc->len;
    } else {
      size_t keep = 0;
      for (size_t i = 0; i < base->path->len; i++) {
        if (base->path->data[i] == '/') keep = i + 1;
      }
      memcpy(buf + n, base->path->data, keep);
      n += keep;
      if (keep == 0) buf[n++] = '/';
      memcpy(buf + n, loc->data, loc->len);
      n += loc->len;
    }
  }
  ScrStr *s = scr_str_new(buf, n);
  free(buf);
  ScrUrl *out = fs_url_parse(s);
  scr_str_release(s);
  return out;
}

/* IPv6 literals arrive bracketed from the parser; the dial and the SNI
 * name both want them bare. */
static ScrStr *fs_bare_host(const ScrStr *host) {
  if (host->len >= 2 && host->data[0] == '[' && host->data[host->len - 1] == ']') {
    return scr_str_new(host->data + 1, host->len - 2);
  }
  return scr_str_retain((ScrStr *)host);
}

static int fs_url_port(const ScrUrl *u, int deflt) {
  if (u->port->len == 0) return deflt;
  int p = 0;
  for (size_t i = 0; i < u->port->len; i++) p = p * 10 + (u->port->data[i] - '0');
  return p;
}

/* ── the hop ─────────────────────────────────────────────────────── */

static void fs_on_response(ScrClosure *cb, ScrHttpReq *res /*+1*/);
static void fs_on_client_error_obj(ScrClosure *cb, ScrError *err /*+1*/);

static void fs_start_hop(FsTransfer *t) {
  ScrUrl *u = t->url;
  bool https = fs_str_is(u->scheme, "https");
  int default_port = https ? 443 : 80;
  int port = fs_url_port(u, default_port);

  /* undici's request head, in undici's order.
   *
   * A DELEGATED hop omits `host` and `connection`: they are the dialled
   * connection's own fields, and undici's `opts.headers` carries neither
   * (measured against Node v25.9.0 — the dispatcher is handed the user
   * headers followed by accept, accept-language, sec-fetch-mode,
   * user-agent and accept-encoding, and nothing else). The origin is a
   * separate key, so a dispatcher that needs a Host builds it from there
   * exactly as undici's ProxyAgent does. */
  bool deleg = t->dispatch != NULL || t->dyn_dispatch != NULL;
  /* A dispatcher that cannot be delegated to fails the fetch: it never falls through to a direct dial. */
  if (deleg && fs_disp_hop == NULL) {
    fs_error(t, "UND_ERR_DISPATCH");
    return;
  }
  size_t nuser = (size_t)scr_arr_len(t->headers);
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, nuser + 16);
  if (!deleg && !fs_pairs_have(t->headers, "host")) {
    char authority[300];
    int alen;
    if (port != default_port) {
      alen = snprintf(authority, sizeof authority, "%.*s:%d", (int)u->host->len, u->host->data, port);
    } else {
      alen = snprintf(authority, sizeof authority, "%.*s", (int)u->host->len, u->host->data);
    }
    if (alen < 0) alen = 0;
    fs_pairs_push(pairs, "host", authority, (size_t)alen);
  }
  if (!deleg && !fs_pairs_have(t->headers, "connection")) {
    fs_pairs_push(pairs, "connection", "keep-alive", 10);
  }
  for (size_t i = 0; i + 1 < nuser; i += 2) {
    scr_arr_push_ref(pairs, scr_arr_get_ref(t->headers, (double)i));
    scr_arr_push_ref(pairs, scr_arr_get_ref(t->headers, (double)(i + 1)));
  }
  /* The BodyInit-derived content-type, beside the user headers where
   * undici puts it. A string body gets text/plain;charset=UTF-8; a
   * BufferSource gets nothing, which is also what Node does. A user
   * content-type always wins. A redirect that rewrites to GET drops the
   * body, so this never survives one. */
  if (t->body != NULL && t->body_text && !fs_pairs_have(t->headers, "content-type")) {
    fs_pairs_push(pairs, "content-type", "text/plain;charset=UTF-8", 24);
  }
  if (!fs_pairs_have(t->headers, "accept")) fs_pairs_push(pairs, "accept", "*/*", 3);
  if (!fs_pairs_have(t->headers, "accept-language")) fs_pairs_push(pairs, "accept-language", "*", 1);
  /* WHATWG fetch step: "if request's body is null and request's method is
   * POST or PUT, append `Content-Length: 0`". The DIALLED path never had to
   * spell it -- scr_http computes a content-length from the body it is
   * handed -- but a delegated hop's `opts.headers` IS the header list, and
   * a dispatcher that never sees it sends a bodyless POST with no length
   * at all. MEASURED on Node v25.9.0 across seven methods: POST and PUT
   * carry it and GET, HEAD, DELETE, PATCH and OPTIONS do not, and it sits
   * exactly here, between accept-language and sec-fetch-mode. */
  if (deleg && t->body == NULL && !fs_pairs_have(t->headers, "content-length") &&
      (fs_str_is(t->method, "POST") || fs_str_is(t->method, "PUT"))) {
    fs_pairs_push(pairs, "content-length", "0", 1);
  }
  if (!fs_pairs_have(t->headers, "sec-fetch-mode")) fs_pairs_push(pairs, "sec-fetch-mode", "cors", 4);
  if (!fs_pairs_have(t->headers, "user-agent")) fs_pairs_push(pairs, "user-agent", "node", 4);
  if (!fs_pairs_have(t->headers, "accept-encoding")) {
    fs_pairs_push(pairs, "accept-encoding", "gzip, deflate", 13);
  }

  ScrStr *path;
  if (u->query->len > 0) {
    size_t plen = (u->path->len > 0 ? u->path->len : 1) + u->query->len;
    char *pb = malloc(plen);
    if (pb == NULL) fs_oom();
    size_t n = 0;
    if (u->path->len > 0) {
      memcpy(pb, u->path->data, u->path->len);
      n = u->path->len;
    } else {
      pb[n++] = '/';
    }
    memcpy(pb + n, u->query->data, u->query->len);
    n += u->query->len;
    path = scr_str_new(pb, n);
    free(pb);
  } else {
    path = u->path->len > 0 ? scr_str_retain(u->path) : scr_str_new("/", 1);
  }
  if (deleg) {
    /* `origin` is scheme://host[:port] with the scheme's DEFAULT port
     * dropped — undici's own rule, measured. */
    char origin[400];
    int on = snprintf(origin, sizeof origin, "%s://%.*s", https ? "https" : "http",
                      (int)u->host->len, u->host->data);
    if (on > 0 && port != default_port) {
      int more = snprintf(origin + on, sizeof origin - (size_t)on, ":%d", port);
      if (more > 0) on += more;
    }
    ScrStr *org = scr_str_new(origin, on > 0 ? (size_t)on : 0);
    t->delegated = true;
    /* The abort LISTENER, registered per hop the way the dialled path
     * attaches the signal to each hop's client. Without it an aborted
     * delegated fetch hangs: there is no socket whose teardown could
     * surface the abort. */
    if (t->signal != NULL && fs_signal_on != NULL && fs_signal_aborted != NULL &&
        !fs_signal_aborted(t->signal)) {
      fs_signal_on(t->signal, &fs_disp_abort_cb, t);
    }
    fs_disp_hop(t, org, path, t->method, pairs, t->dispatch, t->call_kind, t->ret_kind, t->dyn_dispatch);
    scr_str_release(org);
    scr_str_release(path);
    scr_arr_release(pairs);
    return;
  }

  ScrStr *dial = fs_bare_host(u->host);

  ScrHttpClientReq *c;
  if (https) {
    void *cli = scr_tls_fetch_client_ctx(dial, true);
    c = scr_http_request_ex(dial, port, path, t->method, 0, pairs, false, NULL, NULL, 443,
                            &scr_tls_fetch_client_wrap, cli);
  } else {
    c = scr_http_request_ex(dial, port, path, t->method, 0, pairs, false, NULL, NULL, 80, NULL, NULL);
  }
  scr_str_release(dial);
  scr_str_release(path);
  scr_arr_release(pairs);

  t->client = c;
  if (t->signal != NULL && fs_signal_attach != NULL) fs_signal_attach(t->signal, c);
  scr_http_client_on_response(c, fs_closure(t, (void *)&fs_on_response), &fs_on_response, true);
  /* the OBJECT listener (scr_child_err_thunk_error is the net layer's marker for it): a transport that produced an Error hands it over whole, a
   * message-only failure is wrapped by the thunk, so the cause below always has a code and a message */
  scr_http_client_on_error(c, fs_closure(t, (void *)&fs_on_client_error_obj), &scr_child_err_thunk_error, false);
  if (t->body != NULL) scr_http_client_end_bytes(c, t->body);
  else scr_http_client_end(c);
}

static bool fs_is_redirect(int status) { return status == 301 || status == 302 || status == 303 || status == 307 || status == 308; }

/* redirect: "error" -- undici rejects with TypeError "fetch failed" whose cause says so, Location header or not. */
static void fs_redirect_refused(FsTransfer *t) {
  ScrStr *m = scr_str_new("unexpected redirect", 19);
  ScrError *cause = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  fs_error_c(t, NULL, cause);
  scr_error_release(cause);
}

/* ── redirects ───────────────────────────────────────────────────── */

static void fs_strip_header(ScrArr **headers, const char *name) {
  ScrArr *old = *headers;
  size_t n = (size_t)scr_arr_len(old);
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, n);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(old, (double)i);
    if (fs_lit_ci(nm->data, nm->len, name)) {
      scr_str_release(nm);
      continue;
    }
    scr_arr_push_ref(out, nm);
    scr_arr_push_ref(out, scr_arr_get_ref(old, (double)(i + 1)));
  }
  scr_arr_release(old);
  *headers = out;
}

static bool fs_redirect(FsTransfer *t, int status, const ScrStr *loc) {
  if (t->hops >= 20) {
    fs_error(t, "UND_ERR_REDIRECT");
    return false;
  }
  t->hops++;
  t->redirected = true;
  ScrUrl *next = fs_resolve(t->url, loc);
  if (next == NULL || !(fs_str_is(next->scheme, "http") || fs_str_is(next->scheme, "https"))) {
    if (next != NULL) scr_url_release(next);
    fs_error(t, "UND_ERR_REDIRECT");
    return false;
  }
  bool is_get = fs_str_is(t->method, "GET");
  bool is_head = fs_str_is(t->method, "HEAD");
  if ((status == 303 && !is_get && !is_head) ||
      ((status == 301 || status == 302) && fs_str_is(t->method, "POST"))) {
    scr_str_release(t->method);
    t->method = scr_str_new("GET", 3);
    if (t->body != NULL) {
      scr_bytes_release(t->body);
      t->body = NULL;
    }
    fs_strip_header(&t->headers, "content-type");
    fs_strip_header(&t->headers, "content-length");
    fs_strip_header(&t->headers, "content-encoding");
    fs_strip_header(&t->headers, "content-language");
    fs_strip_header(&t->headers, "content-location");
  }
  bool same_origin = t->url->host->len == next->host->len &&
                     memcmp(t->url->host->data, next->host->data, next->host->len) == 0 &&
                     fs_url_port(t->url, 0) == fs_url_port(next, 0) &&
                     t->url->scheme->len == next->scheme->len &&
                     memcmp(t->url->scheme->data, next->scheme->data, next->scheme->len) == 0;
  if (!same_origin) {
    fs_strip_header(&t->headers, "authorization");
    fs_strip_header(&t->headers, "proxy-authorization");
    fs_strip_header(&t->headers, "cookie");
  }
  scr_url_release(t->url);
  t->url = next;
  return true;
}

/* ── body delivery ───────────────────────────────────────────────── */

static void fs_push_chunk(FsTransfer *t, const uint8_t *data, size_t len) {
  if (len == 0 || t->resp == NULL) return;
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  memcpy(b->data, data, len);
  scr_bytes_stamp_plain(b); /* Node: a body chunk is a Uint8Array */
  if (t->resp->web != NULL && fs_body_hooks->data(t->resp, b)) return;
  scr_arr_push_ref(t->resp->chunks, b);
}

/* One arrival of body bytes, from EITHER delivery end. Factored so a
 * delegated hop's content-encoding is decoded by the same inflate as a
 * dialled one's: two decoders would be two chances to diverge, and the
 * oracle decompresses a proxy's gzip exactly as it decompresses an
 * origin's (measured). */
static void fs_feed(FsTransfer *t, const uint8_t *data, size_t len) {
  if (t->done || !t->responded) return;
  if (!t->inflating) {
    fs_push_chunk(t, data, len);
    return;
  }
  t->zs.next_in = (Bytef *)data;
  t->zs.avail_in = (uInt)len;
  unsigned char out[16384];
  while (t->zs.avail_in > 0 && !t->done) {
    t->zs.next_out = out;
    t->zs.avail_out = sizeof out;
    int rc = inflate(&t->zs, Z_NO_FLUSH);
    size_t produced = sizeof out - t->zs.avail_out;
    if (produced > 0) fs_push_chunk(t, out, produced);
    if (rc == Z_STREAM_END) break;
    if (rc != Z_OK && rc != Z_BUF_ERROR) {
      /* a corrupt content-encoding is a TRUNCATED body if we delivered
       * what we had — the one silent failure this feature must not have.
       * It errors instead. */
      if (t->client != NULL) scr_http_client_destroy(t->client);
      fs_error(t, "UND_ERR_DECODE");
      break;
    }
    if (rc == Z_BUF_ERROR && produced == 0) break;
  }
}

static void fs_on_data(ScrClosure *cb, ScrBytes *chunk /*borrowed*/) {
  FsTransfer *t = fs_from(cb);
  if (t == NULL) return;
  fs_feed(t, chunk->data, chunk->len);
  fs_release(t);
}

/* THE HEAD, from either delivery end: a dialled hop's parsed response or
 * a dispatcher's `onHeaders(status, headers, resume, statusText)`. Both
 * MOVE their two arguments in (a +1 status text, nullable, and a +1 flat
 * wire-cased [name, value, ...] array), because the two callers build them
 * from different sources and neither wants the release threaded back out.
 *
 * Factored rather than duplicated because every rule here is a fetch
 * SEMANTIC that must not fork: the content-encoding decision, the
 * lowercasing of header names, `response.url` being the hop's own URL
 * without its fragment, `redirected`, and the promise taking its OWN
 * reference. A second copy is how the delegated lane and the dialled lane
 * start answering different Responses for the same bytes. */
static void fs_head(FsTransfer *t, int status, ScrStr *status_text /*+1, nullable*/,
                    ScrArr *raw /*+1*/) {
  t->responded = true;

  for (size_t i = 0; i + 1 < (size_t)scr_arr_len(raw); i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(raw, (double)i);
    bool is_ce = fs_lit_ci(nm->data, nm->len, "content-encoding");
    scr_str_release(nm);
    if (!is_ce) continue;
    ScrStr *ce = (ScrStr *)scr_arr_get_ref(raw, (double)(i + 1));
    if (fs_str_is(ce, "gzip") || fs_str_is(ce, "x-gzip") || fs_str_is(ce, "deflate")) {
      memset(&t->zs, 0, sizeof t->zs);
      if (inflateInit2(&t->zs, 15 + 32) == Z_OK) t->inflating = true;
    }
    scr_str_release(ce);
    break;
  }

  ScrResponse *r = fs_response_new();
  r->status = status;
  if (status_text != NULL) {
    scr_str_release(r->status_text);
    r->status_text = status_text;
  }
  scr_str_release(r->url);
  r->url = fs_url_serialize(t->url);
  r->redirected = t->redirected;
  {
    /* Header names arrive in wire case; the Headers object stores them
     * lowercased so `.get('Content-Type')` and `.get('content-type')`
     * cannot disagree. */
    size_t nraw = (size_t)scr_arr_len(raw);
    ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, nraw);
    for (size_t i = 0; i + 1 < nraw; i += 2) {
      ScrStr *nm = (ScrStr *)scr_arr_get_ref(raw, (double)i);
      ScrStr *lo = fs_lower(nm);
      scr_str_release(nm);
      scr_arr_push_ref(pairs, lo);
      scr_arr_push_ref(pairs, scr_arr_get_ref(raw, (double)(i + 1)));
    }
    r->headers = fs_headers_new_owned(pairs);
  }
  scr_arr_release(raw);

  r->null_body = status == 101 || status == 103 || status == 204 || status == 205 ||
                 status == 304 || fs_str_is(t->method, "HEAD") || fs_str_is(t->method, "CONNECT");
  r->xfer = t;
  t->resp = r; /* the constructor's +1 */
  if (fs_body_hooks != NULL && !r->null_body) fs_body_hooks->head(r, t->signal);
  ScrPromise *p = t->promise;
  t->promise = NULL;
  if (p != NULL) {
    /* The promise gets its OWN reference: fulfill_ref MOVES a +1 in, and
     * `t->resp` keeps the constructor's. Handing the constructor's +1 to
     * both was a use-after-free at teardown — the transfer released a
     * Response the program had already dropped to zero. */
    scr_promise_fulfill_ref(p, scr_response_retain(r), &scr_response_retain_v,
                            &scr_response_release_v, &scr_response_trace_v);
    scr_promise_release(p);
  }
}

static void fs_end(FsTransfer *t) {
  if (t->done) return;
  if (t->resp != NULL) {
    t->resp->ended = true;
    if (t->resp->web != NULL) fs_body_hooks->end(t->resp);
    fs_wake_waiter(t->resp);
  }
  fs_settle(t);
}

static void fs_on_end(ScrClosure *cb) {
  FsTransfer *t = fs_from(cb);
  if (t == NULL) return;
  fs_end(t);
  fs_release(t);
}

static void fs_on_res_error(ScrClosure *cb, ScrStr *msg /*borrowed*/) {
  (void)msg;
  FsTransfer *t = fs_from(cb);
  if (t == NULL) return;
  if (t->done) {
    fs_release(t);
    return;
  }
  fs_error(t, "UND_ERR_SOCKET");
  fs_release(t);
}

static void fs_on_response(ScrClosure *cb, ScrHttpReq *res /*+1*/) {
  FsTransfer *t = fs_from(cb);
  if (t == NULL) {
    scr_http_req_release(res);
    return;
  }
  if (t->done) {
    scr_http_req_release(res);
    fs_release(t);
    return;
  }
  int status = (int)scr_http_req_status(res);

  if (t->redirect == FS_REDIRECT_ERROR && fs_is_redirect(status)) {
    fs_redirect_refused(t);
    scr_http_req_release(res);
    fs_release(t);
    return;
  }
  if (t->redirect == FS_REDIRECT_FOLLOW && fs_is_redirect(status)) {
    ScrStr *locname = scr_str_new("location", 8);
    ScrStr *loc = scr_http_req_header(res, locname);
    scr_str_release(locname);
    if (loc != NULL) {
      ScrHttpClientReq *old = t->client;
      t->client = NULL;
      bool go = fs_redirect(t, status, loc);
      scr_str_release(loc);
      if (old != NULL) {
        scr_http_client_destroy(old);
        scr_http_client_release(old);
      }
      if (go) fs_start_hop(t);
      scr_http_req_release(res);
      fs_release(t);
      return;
    }
    /* a 3xx with no Location is a FINAL response carrying its own body,
     * which is what Node answers. Fall through. */
  }

  if (fs_body_hooks != NULL) t->sock = scr_http_req_socket(res);
  fs_head(t, status, scr_http_req_status_message(res), scr_http_req_raw_headers(res));

  scr_http_req_on_data(res, fs_closure(t, (void *)&fs_on_data), &fs_on_data, false);
  scr_http_req_on_end(res, fs_closure(t, (void *)&fs_on_end), false);
  scr_http_req_on_error(res, fs_closure(t, (void *)&fs_on_res_error), &fs_on_res_error, false);

  scr_http_req_release(res);
  fs_release(t);
}

/* Pre-response failure: classify into Node's codes exactly as
 * scr_fetch.c does, then reject. */
static void fs_on_client_error_obj(ScrClosure *cb, ScrError *err /*+1*/) {
  FsTransfer *t = fs_from(cb);
  if (t == NULL) {
    scr_error_release(err);
    return;
  }
  if (t->done || t->responded) {
    fs_release(t);
    scr_error_release(err);
    return;
  }
  ScrStr *msg = err->message;
  const char *detail = msg->data;
  /* A name-resolution failure arrives as its message alone: Node's error also carries errno, syscall and hostname as own properties. */
  if (msg->len > 13 && memcmp(detail, "getaddrinfo E", 13) == 0 && scr_error_ext_hostname(err) == NULL) {
    const char *codep = detail + 12;
    size_t cl = 0;
    while (codep[cl] != '\0' && codep[cl] != ' ') cl++;
    const char *host = codep + cl;
    while (*host == ' ') host++;
    double eno = (cl == 9 && memcmp(codep, "EAI_AGAIN", 9) == 0) ? -3001.0 : -3008.0;
    scr_error_set_ext_dns(err, eno, "getaddrinfo", host);
  }
  if (fs_lit_ci(detail, msg->len, "socket hang up")) {
    /* undici's cause for a server that died before the response head: SocketError "other side closed", code UND_ERR_SOCKET */
    ScrStr *m = scr_str_new("other side closed", 17);
    ScrError *sock = scr_error_new(SCR_ERR_ERROR, m);
    scr_str_release(m);
    scr_str_release(sock->name);
    sock->name = scr_str_new("SocketError", 11);
    scr_error_set_code(sock, "UND_ERR_SOCKET");
    fs_error_c(t, NULL, sock);
    scr_error_release(sock);
  } else {
    fs_error_c(t, NULL, err);
  }
  fs_release(t);
  scr_error_release(err);
}

/* ── the entry point ─────────────────────────────────────────────────
 * url/method borrowed; header_pairs borrowed (a flat [name, value, ...]
 * string array, already lowercased by the caller); body borrowed or
 * NULL; signal borrowed or NULL.
 *
 * An unparsable URL, an unsupported scheme, and an ALREADY-ABORTED
 * signal all answer an already-REJECTED promise rather than throwing:
 * that is where Node puts every one of them (fetch never throws
 * synchronously). */
static ScrPromise *fs_start_full(ScrStr *url, ScrStr *method, ScrArr *header_pairs, ScrBytes *body,
                                 bool body_text, void *signal, ScrClosure *dispatch, int call_kind,
                                 int ret_kind, int redirect,
                                 const ScrStr *bogus, ScrDyn *dyn_dispatch);

ScrPromise *scr_fetch_start(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                            ScrArr *header_pairs /*borrowed*/, ScrBytes *body /*borrowed, nullable*/,
                            bool body_text, void *signal /*borrowed, nullable*/) {
  return fs_start_full(url, method, header_pairs, body, body_text, signal, NULL, 0, 0, FS_REDIRECT_FOLLOW, NULL, NULL);
}

static ScrPromise *fs_start_full(ScrStr *url, ScrStr *method, ScrArr *header_pairs, ScrBytes *body,
                                 bool body_text, void *signal, ScrClosure *dispatch, int call_kind,
                                 int ret_kind, int redirect,
                                 const ScrStr *bogus, ScrDyn *dyn_dispatch) {
  ScrPromise *p = scr_promise_new();

  if (redirect == FS_REDIRECT_BOGUS) {
    static const char head[] = "undefined: ", tail[] = " is not an accepted type. Expected one of follow, manual, error.";
    size_t n = sizeof head - 1 + bogus->len + sizeof tail - 1;
    char *msg = malloc(n);
    if (msg == NULL) fs_oom();
    memcpy(msg, head, sizeof head - 1);
    memcpy(msg + sizeof head - 1, bogus->data, bogus->len);
    memcpy(msg + sizeof head - 1 + bogus->len, tail, sizeof tail - 1);
    ScrStr *m = scr_str_new(msg, n);
    free(msg);
    ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
    scr_str_release(m);
    scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return p;
  }

  if (signal != NULL && fs_signal_aborted != NULL && fs_signal_aborted(signal)) {
    scr_throw_obj(fs_signal_error(signal), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return p;
  }

  ScrUrl *u = fs_url_parse(url);
  if (u == NULL || !(fs_str_is(u->scheme, "http") || fs_str_is(u->scheme, "https"))) {
    if (u != NULL) scr_url_release(u);
    scr_throw_obj(fs_failure(u == NULL ? "ERR_INVALID_URL" : "ERR_UNSUPPORTED_PROTOCOL"),
                  &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return p;
  }

  /* undici asserts the dispatcher before it does anything with it: `null`, `0`, `false`, `''` and NaN reject. */
  if (dyn_dispatch != NULL && !scr_dyn_truthy(dyn_dispatch)) {
    static const char msg[] = "The expression evaluated to a falsy value:\n\n  assert(dispatcher)\n";
    scr_url_release(u);
    ScrStr *m = scr_str_new(msg, sizeof msg - 1);
    ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
    scr_str_release(m);
    scr_str_release(e->name);
    e->name = scr_str_new("AssertionError", 14);
    scr_error_set_code(e, "ERR_ASSERTION");
    scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return p;
  }

  /* A REQUEST BODY THROUGH A DISPATCHER, refused LOUDLY rather than sent
   * in a shape the dispatcher cannot read.
   *
   * Measured on Node v25.9.0: `opts.body` is `null` for a bodyless request
   * and an ASYNC GENERATOR for every other kind — not a string, not a
   * Buffer. This runtime has no dyn async iterable to put there, and every
   * substitute is a silent corruption rather than a missing feature: hand
   * a dispatcher a Uint8Array where it expects an async iterable and
   * `for await` yields the bytes one NUMBER at a time, so the request goes
   * out with a body of decimal digits and nobody is told. So the request
   * is refused, at the call, naming what is missing. zapo's version fetch
   * is a GET and is unaffected. */
  if ((dispatch != NULL || dyn_dispatch != NULL) && body != NULL) {
    static const char msg[] =
        "fetch with both a body and a dispatcher is not supported yet: undici hands the "
        "dispatcher an async-iterable opts.body and this runtime has no value of that shape, "
        "and handing it anything else would send a body the dispatcher misreads";
    scr_url_release(u);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "SC2020");
    scr_promise_reject_pending(p);
    return p;
  }

  FsTransfer *t = calloc(1, sizeof *t);
  if (t == NULL) fs_oom();
  t->rc = 1; /* the registry's */
  t->promise = scr_promise_retain(p);
  t->method = method != NULL && method->len > 0 ? scr_str_retain(method) : scr_str_new("GET", 3);
  t->headers = scr_arr_retain(header_pairs);
  t->body = body != NULL ? scr_bytes_retain(body) : NULL;
  t->body_text = body_text;
  t->url = u;
  t->signal = signal != NULL && fs_signal_retain != NULL ? fs_signal_retain(signal) : NULL;
  t->dispatch = dispatch != NULL ? scr_closure_retain(dispatch) : NULL;
  t->call_kind = call_kind;
  t->ret_kind = ret_kind;
  t->redirect = redirect;
  t->dyn_dispatch = dyn_dispatch != NULL ? scr_dyn_retain(dyn_dispatch) : NULL;
  t->next = fs_live;
  fs_live = t;
  fs_nlive++;

  fs_start_hop(t);
  return p;
}

/* fetch(url, init) with the init held as a VALUE. One line of unpacking
 * over the same scr_fetch_start every other spelling reaches, so the two
 * forms cannot diverge: an init written at the call site and the same
 * init stored in a variable produce the identical transfer.
 *
 * A NULL init is `fetch(url, undefined)`, which is fetch(url): Node treats
 * an absent init and an undefined one identically. */
ScrPromise *scr_fetch_start_init(ScrStr *url /*borrowed*/,
                                 ScrFetchInit *init /*borrowed, nullable*/) {
  if (init != NULL) {
    return fs_start_full(url, init->method, init->headers, init->body, init->body_text,
                         init->signal, init->dispatch, init->call_kind, init->ret_kind,
                         init->redirect, init->bogus, init->dyn_dispatch);
  }
  ScrArr *empty = scr_arr_new(SCR_ELEM_STR, 0);
  ScrPromise *p = scr_fetch_start(url, NULL, empty, NULL, false, NULL);
  scr_arr_release(empty);
  return p;
}

/* fetch(url, init) where `init` is `RequestInit | undefined` — a call
 * through a parameter, or through a `??`-defaulted slot, rather than a
 * literal. The undefined arm is an ABSENT init, which is not an empty
 * one: `fetch(url, undefined)` is `fetch(url)`, and Node agrees. */
ScrPromise *scr_fetch_start_init_opt(ScrStr *url /*borrowed*/, ScrUnion *init /*borrowed*/,
                                     int init_tag) {
  ScrFetchInit *iv = NULL;
  if (init != NULL && init_tag >= 0 && init->tag == (uint32_t)init_tag) {
    iv = (ScrFetchInit *)scr_union_peek(init);
  }
  return scr_fetch_start_init(url, iv);
}

/* fetch as a VALUE — `const f = options.fetch ?? fetch; f(url, init)`.
 *
 * The interned closure's body reaches exactly one entry point, and its two
 * arguments are the ambient signature's own unions (`string | Request |
 * URL` and `RequestInit | undefined`), so the ARM TAGS are program
 * specific and arrive as constants the backends read off the union
 * definition. A tag argument below zero means the program's union has no
 * such arm.
 *
 * The `Request` arm cannot be inhabited: nothing in this compiler
 * constructs one (see the ScrRequest note above). The branch is kept and
 * throws rather than being assumed away, because "unreachable" is a claim
 * about the whole compiler and this is the one place a wrong answer would
 * be a wild pointer. */
ScrPromise *scr_fetch_start_union(ScrUnion *input, int str_tag, int url_tag,
                                  ScrFetchInit *init /*borrowed, nullable*/) {
  ScrStr *url = NULL;
  ScrStr *owned = NULL;
  if (input != NULL && str_tag >= 0 && input->tag == (uint32_t)str_tag) {
    url = (ScrStr *)scr_union_peek(input);
  } else if (input != NULL && url_tag >= 0 && input->tag == (uint32_t)url_tag) {
    owned = scr_url_href((ScrUrl *)scr_union_peek(input));
    url = owned;
  } else {
    /* The Request arm, or a tag no arm claims. fetch never throws
     * synchronously, so this is an already-rejected promise carrying the
     * error Node gives an unusable input. */
    ScrPromise *p = scr_promise_new();
    scr_throw_obj(fs_failure("ERR_INVALID_URL"), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(p);
    return p;
  }
  ScrPromise *p = scr_fetch_start_init(url, init);
  if (owned != NULL) scr_str_release(owned);
  return p;
}

ScrPromise *scr_fetch_start_value(ScrUnion *input, int str_tag, int url_tag,
                                  ScrUnion *init, int init_tag) {
  ScrFetchInit *iv = NULL;
  if (init != NULL && init_tag >= 0 && init->tag == (uint32_t)init_tag) {
    iv = (ScrFetchInit *)scr_union_peek(init);
  }
  return scr_fetch_start_union(input, str_tag, url_tag, iv);
}

/* Build the wire header list from a checked-dynamic record/object: every
 * own key, lowercased, with its value stringified. NULL is an empty list.
 * Non-object values are the caller's fence, not ours. */
/* ── the DELEGATED hop's delivery end ────────────────────────────────
 * scr_fetch_dispatch.c drives a whole HTTP response back through these
 * four entries, which are the same three internal steps a dialled hop
 * takes (fs_head / fs_feed / fs_end) plus its failure. The transfer is
 * opaque to that unit and its lifetime is refcounted here, because the
 * handler this runtime hands the program can outlive everything: a
 * dispatcher is free to keep it and answer three turns later. */

/* The dispatcher unit hands its per-hop state over so an abort can reach
 * it. MOVES a reference in and drops whatever the previous hop left — a
 * redirect starts a new hop and the old one can no longer be aborted. */
void scr_fetch_xfer_set_hop(ScrFetchXfer *t, void *hop, void (*release)(void *)) {
  if (t == NULL) {
    if (hop != NULL && release != NULL) release(hop);
    return;
  }
  void *old = t->disp_hop;
  void (*oldrel)(void *) = t->disp_hop_release;
  t->disp_hop = hop;
  t->disp_hop_release = release;
  if (old != NULL && oldrel != NULL) oldrel(old);
}

ScrFetchXfer *scr_fetch_xfer_retain(ScrFetchXfer *t) {
  if (t != NULL) fs_retain(t);
  return t;
}

void scr_fetch_xfer_release(ScrFetchXfer *t) {
  if (t != NULL) fs_release(t);
}

bool scr_fetch_xfer_live(const ScrFetchXfer *t) { return t != NULL && !t->done; }

bool scr_fetch_xfer_responded(const ScrFetchXfer *t) { return t != NULL && t->responded; }

/* `onHeaders(statusCode, headers, resume, statusText)`. `raw` is a +1 flat
 * [name, value, ...] array in WIRE case and `status_text` a +1 string or
 * NULL — both move in.
 *
 * A 3xx WITH a Location is a redirect and fetch follows it ITSELF, through
 * the dispatcher again: measured on Node v25.9.0, a dispatcher answering
 * 302 is called a second time with the resolved path and the same headers,
 * and a chain of them ends in "redirect count exceeded" at the 20th hop.
 * So this takes fs_redirect's decision exactly as the dialled path does
 * and re-enters fs_start_hop, which re-delegates because t->dispatch is
 * still set. */
void scr_fetch_xfer_head(ScrFetchXfer *t, int status, ScrStr *status_text /*+1, nullable*/,
                         ScrArr *raw /*+1*/) {
  if (t == NULL) return;
  if (t->done || t->responded) {
    scr_str_release(status_text);
    scr_arr_release(raw);
    return;
  }
  if (t->redirect == FS_REDIRECT_ERROR && fs_is_redirect(status)) {
    scr_str_release(status_text);
    scr_arr_release(raw);
    fs_redirect_refused(t);
    return;
  }
  if (t->redirect == FS_REDIRECT_FOLLOW && fs_is_redirect(status)) {
    ScrStr *loc = NULL;
    for (size_t i = 0; i + 1 < (size_t)scr_arr_len(raw); i += 2) {
      ScrStr *nm = (ScrStr *)scr_arr_get_ref(raw, (double)i);
      bool is_loc = fs_lit_ci(nm->data, nm->len, "location");
      scr_str_release(nm);
      if (!is_loc) continue;
      loc = (ScrStr *)scr_arr_get_ref(raw, (double)(i + 1));
      break;
    }
    if (loc != NULL) {
      /* The listener belongs to the hop that is ending; the next hop
       * registers its own. */
      if (t->signal != NULL && fs_signal_off != NULL) {
        fs_signal_off(t->signal, &fs_disp_abort_cb, t);
      }
      bool go = fs_redirect(t, status, loc);
      scr_str_release(loc);
      scr_str_release(status_text);
      scr_arr_release(raw);
      if (go) fs_start_hop(t);
      return;
    }
    /* a 3xx with no Location is a FINAL response carrying its own body,
     * which is what Node answers. Fall through. */
  }
  fs_head(t, status, status_text, raw);
}

void scr_fetch_xfer_data(ScrFetchXfer *t, const uint8_t *data, size_t len) {
  if (t != NULL) fs_feed(t, data, len);
}

void scr_fetch_xfer_end(ScrFetchXfer *t) {
  if (t != NULL) fs_end(t);
}

/* `onError(err)`, a throw out of `dispatch` itself, and the abort. Node's
 * shape for all three is the network-failure shape — a TypeError whose
 * message is exactly "fetch failed" — measured against v25.9.0 for a
 * dispatcher that throws and for one that calls onError. The thrown
 * error rides Node's `cause`, which no ScrError slot can hold; that is the
 * divergence this whole unit already documents for a dialled failure. */
/* The dispatcher threw, or answered onError: TypeError "fetch failed" with that value as `cause`. */
void scr_fetch_xfer_fail_cause(ScrFetchXfer *t, ScrDyn *cause /*borrowed*/) {
  if (t == NULL || t->done) return;
  if (t->responded || (t->signal != NULL && fs_signal_aborted != NULL && fs_signal_aborted(t->signal))) {
    fs_error(t, "UND_ERR_DISPATCH");
    return;
  }
  ScrPromise *p = t->promise;
  t->promise = NULL;
  if (p != NULL) {
    ScrError *e = fs_failure(NULL);
    scr_error_set_cause(e, cause);
    scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
    scr_promise_reject_pending(p);
    scr_promise_release(p);
  }
  fs_settle(t);
}

void scr_fetch_xfer_fail(ScrFetchXfer *t, const char *code) {
  if (t != NULL) fs_error(t, code);
}

/* NOBODY CAN ANSWER ANY MORE. The program released every handler member
 * without settling, so no onHeaders, onComplete or onError can arrive.
 *
 * Node's answer, measured: the fetch promise NEVER settles and the process
 * exits 0 anyway — a delegated request keeps nothing alive, and undici
 * fires nothing. So this leaves the registry silently rather than
 * inventing a rejection the oracle does not produce. The alternative is
 * worse in both directions: keeping the transfer would leave an object the
 * RC audit counts at exit and a rejection would be an answer Node never
 * gives. */
bool scr_fetch_xfer_orphan(ScrFetchXfer *t) {
  if (t == NULL || t->done || t->responded) return false;
  /* A SIGNAL IS A SECOND WAY TO ANSWER, and forgetting that turned this
   * function from a leak fix into a hang.
   *
   * "The program dropped every handler member" is only "nobody can
   * answer" when the handler was the ONLY channel. A transfer with an
   * un-aborted signal attached can still be settled -- by the abort --
   * and the oracle settles it there too: a dispatcher that drops the
   * handler and never answers still gives the AbortError when the signal
   * fires, measured. Orphaning here instead removed the abort listener
   * (fs_settle does) and the fetch then never settled at all: the
   * differential's `abort` cell stopped running, on both lanes, and the
   * RC fixture stopped at the cell before it.
   *
   * So a live signal keeps the transfer. If the program drops its
   * controller as well the transfer does outlive the request -- which is
   * what Node does too, since its promise never settles either. */
  if (t->signal != NULL && fs_signal_aborted != NULL && !fs_signal_aborted(t->signal)) {
    return false;
  }
  if (t->promise != NULL) {
    scr_promise_release(t->promise);
    t->promise = NULL;
  }
  fs_settle(t);
  return true;
}

/* The signal fired on a hop with no client. The dispatcher unit's own
 * listener (registered through this ctx) calls the `abort` the program
 * handed us through onConnect, then fails the transfer; this is the
 * fetch-side half, and it runs whether or not the dispatcher ever called
 * onConnect. fs_error asks the signal and produces the AbortError rather
 * than "fetch failed", exactly as it does for a dialled hop. */
static void fs_disp_abort_cb(void *p) {
  FsTransfer *t = (FsTransfer *)p;
  if (t == NULL || t->done) return;
  if (t->disp_hop != NULL && fs_disp_abort != NULL) fs_disp_abort(t->disp_hop);
  fs_error(t, NULL);
}

void scr_fetch_dispatch_abort_seam(void (*abort)(void *hop)) { fs_disp_abort = abort; }

ScrArr *scr_fetch_headers_from_dyn(const ScrDyn *d /*borrowed, nullable*/) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 8);
  if (d == NULL) return out;
  ScrDyn *keys = scr_dyn_obj_keys(d);
  if (keys == NULL) return out;
  double n = scr_dyn_arr_len(keys);
  ScrStr *enc = scr_str_new("utf8", 4);
  for (double i = 0; i < n; i += 1) {
    /* scr_dyn_arr_at is +1 (scr_runtime.h says so), and this loop used to
     * drop that reference on every path: one leaked ScrDyn per header key,
     * each holding its own ScrStr. It is only visible under
     * SCRIPTC_RC_AUDIT and only on the RECORD-VALUE header form -- an
     * object LITERAL never reaches this function -- which is why it
     * survived the slice's own differential. `v` is borrowed. */
    ScrDyn *k = scr_dyn_arr_at(keys, i);
    if (k == NULL) continue;
    if (k->kind != SCR_DYN_STR) {
      scr_dyn_release(k);
      continue;
    }
    ScrDyn *v = scr_dyn_obj_get(d, k->v.str->data, k->v.str->len);
    if (v == NULL || v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) {
      scr_dyn_release(k);
      continue;
    }
    ScrStr *lo = fs_lower(k->v.str);
    ScrStr *vs = scr_dyn_to_string(v, enc);
    scr_arr_push_ref(out, lo);
    scr_arr_push_ref(out, vs);
    scr_dyn_release(k);
  }
  scr_str_release(enc);
  scr_dyn_release(keys);
  return out;
}

/* Lowercases a caller-built flat pairs array in place of a copy (+1). The
 * object-literal lowering builds names as written; the wire and the
 * Headers view both want them folded. */
ScrArr *scr_fetch_headers_normalize(ScrArr *pairs /*borrowed*/) {
  size_t n = (size_t)scr_arr_len(pairs);
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, n);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *lo = fs_lower(nm);
    scr_str_release(nm);
    scr_arr_push_ref(out, lo);
    scr_arr_push_ref(out, scr_arr_get_ref(pairs, (double)(i + 1)));
  }
  return out;
}

size_t scr_fetch_live_count(void) { return fs_nlive; }
